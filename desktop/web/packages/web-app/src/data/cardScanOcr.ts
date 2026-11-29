/**
 * 阵容卡扫图识别（2026-11-20 Windows 扫图批 · A 路线「布局模板」）。
 *
 * 链路：选图 → 平台桥落临时文件 → canvas 解 RGBA → ①det 全图文本检测（主通道，
 * 名字等主文字）→ ②S5 布局模板（wasm `lineup_scan_template`，几何真源 = battle-ai
 * card_scan_template，横排 4 槽标签条）产出 24 条技能标签条 ROI → 逐条放大精扫
 * （rec-only 桥 OCR，同帧缓存 + native_ocr 内紧裁/放大）→ ①②证据拼接（精扫在后）
 * → **同一个 Rust 识别器**（wasm，Android FFI 同源）执行「名称锚点反推卡片 +
 * 标签条几何定槽 + 图标 pHash/OCR 双投票」→ 按名反查目录转 `LineupImportResult`
 * → 复用扫码页现有确认 UI 落槽。
 *
 * 边界（诚实标注）：
 * - 仅 Tauri 宿主可用（桥未注册 = 浏览器，调用方隐藏入口）；Web 浏览器版扫图
 *   仍 QR-only；
 * - det 主通道对任意截图可用；S5 标签条精扫是**增量**（旧 wasm 无导出时自动跳过，
 *   纯 det 照旧）；布局模板只对**游戏导出卡 S5 布局**生效，任意截图 ROI 切到空白
 *   处 rec 出空块自然无贡献；本 App 自产分享图自带二维码走快路径；
 * - 名字→目录反查失败不猜：精灵缺位进 warnings（用户手动补），技能缺位留空槽并
 *   点名（对齐阵容码导入的缺失语义，L1-019）。
 *
 * ✅ 符合 L1-003（识别逻辑下沉 Rust）/ L1-012（平台能力经桥隔离）/ L1-016（识别器
 *    单一实现三端同源；布局常量真源 = battle-ai card_scan_template）。
 */
import { getScanImageBridge, type ScanOcrBlock } from './scanImageBridge';
import { loadBundledSeedJsonOptional } from './seedDataSource';
import { loadWasmModule } from '../wasm/loader';
import { NATURE_ID_TO_NAME, NATURE_ID_TO_MODIFIER } from '../core/lineupTables.generated';
import { loadPetCatalog, petAvatarUrl, type PetFamily } from './petCatalog';
import { loadSkillCatalog } from './skillCatalog';
import type { LineupImportResult } from './lineupCodeService';
import type { TeamSlotPet } from './teamStore';

// ── wasm 导出签名（core/wasm 同 crate 双产物；对齐 teamAdvisor 的 damage-core 消费）──
interface ScanWasmExports {
  lineup_recognizer_ensure?: (
    pets: string, skills: string, natures: string, resonance: string,
    sprite: string, bloodline: string, skillIcon: string,
  ) => void;
  lineup_recognizer_ready?: () => boolean;
  lineup_scan_template?: (width: number, height: number) => unknown;
  lineup_recognizer_scan?: (width: number, height: number, rgba: Uint8Array, blocksJson: string) => unknown;
}

/** 识别结果（LineupScanResult 的 TS 投影；字段命名 = Rust serde 输出 snake_case）。 */
export interface CardScanSlot {
  slot_index: number;
  recognized_pet_name: string | null;
  form: { pet_name: string; form_name: string; form_type: string } | null;
  nature: { name: string; modifier?: string | null } | null;
  ivs: Record<string, number> | null;
  bloodline: { label: string; element_type: string | null } | null;
  skills: Array<{ slot_index: number; recognized_name: string | null; match_confidence: number; match_source?: string }>;
  status: string;
  warnings: string[];
}

export interface CardScanResult {
  team_name: string | null;
  resonance_magic: { name: string } | null;
  slots: CardScanSlot[];
  overall_status: string;
  warnings: string[];
}

export type CardScanOutcome =
  | { kind: 'ok'; result: CardScanResult; import: LineupImportResult }
  | { kind: 'unsupported' }
  | { kind: 'engine-unavailable'; reason: string }
  | { kind: 'failed'; reason: string };

// ── 引擎装配（惰性一次；装配材料 = public/data 种子 + wasm）──

let ensurePromise: Promise<boolean> | null = null;

/** 性格英文 statKey → 中文（与 Android modifierToZh 同口径；hp 中文正名「生命」）。 */
const STAT_ZH: Record<string, string> = {
  hp: '生命', attack: '物攻', magicAttack: '魔攻', defense: '物防', magicDefense: '魔防', speed: '速度',
};

function buildNaturesJson(): string {
  const natures = Object.entries(NATURE_ID_TO_NAME).map(([id, name]) => {
    const mod = NATURE_ID_TO_MODIFIER[Number(id)];
    const modifier = mod
      ? `${STAT_ZH[mod[0]] ?? mod[0]}+ ${STAT_ZH[mod[1]] ?? mod[1]}-`
      : undefined;
    return modifier ? { name, modifier } : { name };
  });
  return JSON.stringify({ natures });
}

/**
 * 装配 wasm 识别引擎（幂等）。skills 名字按 `skills_game_conf.json`（pak 权威）正名，
 * 图鉴旧名（如 7130330=虫蛊）不得进 Rust 名字面（CORR-RECOG-063，Android 侧同口径）。
 */
async function ensureRecognizer(): Promise<boolean> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      try {
        const [petsFile, skillsFile, gameConf, resonance, sprite, bloodline, skillIcon, wasm] =
          await Promise.all([
            loadBundledSeedJsonOptional<{ pets: Array<{ forms: Array<Record<string, unknown>> }> }>('pets.json'),
            loadBundledSeedJsonOptional<{ skills: Array<{ id: number; skill_uid: string; name: string; type?: string }> }>('skills.json'),
            loadBundledSeedJsonOptional<{ skills?: Record<string, { name?: string }> }>('skills_game_conf.json'),
            loadBundledSeedJsonOptional<unknown>('resonance_magics.json'),
            loadBundledSeedJsonOptional<unknown>('sprite_phash.json'),
            loadBundledSeedJsonOptional<unknown>('bloodline_phash.json'),
            loadBundledSeedJsonOptional<unknown>('skill_icon_phash.json'),
            loadWasmModule('damage-core'),
          ]);
        if (!petsFile || !skillsFile || !resonance || !sprite || !bloodline || !skillIcon) {
          return false;
        }
        const exports = wasm as ScanWasmExports;
        if (typeof exports.lineup_recognizer_ensure !== 'function') return false;

        // pets 展平（形态级目录，对齐 Android buildPetsCatalog）
        const flat: Array<Record<string, unknown>> = [];
        for (const family of petsFile.pets ?? []) {
          for (const form of family.forms ?? []) {
            const e: Record<string, unknown> = {
              pet_name: String(form.pet_name ?? ''),
              form_name: String(form.form_name ?? ''),
              form_type: String(form.form_type ?? 'default'),
              primary_type: String(form.primary_type ?? ''),
            };
            const secondary = String(form.secondary_type ?? '');
            if (secondary) e.secondary_type = secondary;
            flat.push(e);
          }
        }

        // skills 目录 + pak 正名（缺 gameConf 或 pak 无该 id 时保留图鉴名——正名是
        // 「权威覆盖」不是「权威缺失即丢弃」）
        const conf = gameConf?.skills ?? {};
        const skillEntries = (skillsFile.skills ?? []).map((s) => {
          const e: Record<string, unknown> = {
            skill_uid: s.skill_uid,
            skill_name: conf[String(s.id)]?.name || s.name,
          };
          if (s.type) e.element_type = s.type;
          return e;
        });

        exports.lineup_recognizer_ensure(
          JSON.stringify({ pets: flat }),
          JSON.stringify({ skills: skillEntries }),
          buildNaturesJson(),
          JSON.stringify(resonance),
          JSON.stringify(sprite),
          JSON.stringify(bloodline),
          JSON.stringify(skillIcon),
        );
        return true;
      } catch {
        return false;
      }
    })();
  }
  return ensurePromise;
}

// ── 图片解码（canvas → RGBA）──

async function decodeRgba(file: File): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const bitmap = await createImageBitmap(file);
  // 先存宽高再 close：close() 后 ImageBitmap 宽高归零（Chrome 实测），此前在 close 后
  // 读 bitmap.width ⇒ 高度 0 传入布局模板 ⇒ 所有 ROI 高度 0 ⇒ OCR 报「区域为空」
  //（2026-11-21 实机报错根因）。
  const { width, height } = bitmap;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('canvas 2d 不可用');
  ctx.drawImage(bitmap, 0, 0);
  const data = ctx.getImageData(0, 0, width, height);
  bitmap.close();
  return { width, height, rgba: new Uint8Array(data.data) };
}

// ── 扫图主链 ──

/** 扫一张无二维码阵容卡图（A 路线布局模板）。 */
export async function scanLineupImageFile(file: File): Promise<CardScanOutcome> {
  const bridge = getScanImageBridge();
  if (!bridge) return { kind: 'unsupported' };
  if (!(await ensureRecognizer())) {
    return { kind: 'engine-unavailable', reason: '识别引擎装配失败（种子数据或 wasm 缺失）' };
  }
  const wasm = (await loadWasmModule('damage-core')) as ScanWasmExports;
  if (typeof wasm.lineup_scan_template !== 'function' || typeof wasm.lineup_recognizer_scan !== 'function') {
    return { kind: 'engine-unavailable', reason: 'wasm 导出缺失（需重建 wasm 产物）' };
  }

  let path: string;
  let decoded: { width: number; height: number; rgba: Uint8Array };
  try {
    const ext = (file.name.split('.').pop() ?? 'png').toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    path = await bridge.saveScanImage(bytes, ext);
    decoded = await decodeRgba(file);
  } catch (e) {
    return { kind: 'failed', reason: `图片读取失败：${e instanceof Error ? e.message : String(e)}` };
  }

  // ── 主路径 = B 路线（det 全图文本检测 → 逐框 rec）──
  // 2026-11-21 实测定案：S5 游戏导出卡与旧 A 布局模板（参考端布局）不匹配，det 全图
  // 检测无布局依赖，为名字等主文字的主通道。det 对 14px 级**黑底白字技能标签**召回/
  // 读准不足（真实「空间队」图 det-only 技能 9/24）。
  let scanBlocks: ScanOcrBlock[] = [];
  try {
    const det = await bridge.detOcr(path);
    scanBlocks = (det.blocks ?? []).filter((b) => b.text && b.text.trim());
  } catch (e) {
    return { kind: 'failed', reason: `全图 OCR 失败：${e instanceof Error ? e.message : String(e)}` };
  }

  // ── 技能标签条放大精扫（B2 · A 路线按 S5 网格重标后回归）──
  // S5 模板（wasm lineup_scan_template，几何真源 = battle-ai card_scan_template）给出
  // 24 条技能标签条 ROI（横排 4 槽、两列起点不同），逐条走 rec-only 桥 OCR
  // （native_ocr 内 tight_gray + 小字放大 ≥40px，ADR-356——放大后小字质量显著提升，
  // 离线回放 9/24 → 18/24）。结果**追加在 det 块之后**喂识别器：识别器按标签条几何
  // 定槽位（最近条中心），同槽后到覆盖先到 = 精扫证据优先修正 det 误读；det 命中且
  // 文本匹配目录者被同文本去重保留。「合并去重」在识别器单实现内裁定（L1-016），
  // 本层只做证据拼接。旧 wasm（无导出/旧 kind）⇒ 跳过精扫，纯 det 照旧可用（增量降级）。
  if (typeof wasm.lineup_scan_template === 'function') {
    const regions = wasm.lineup_scan_template(decoded.width, decoded.height) as Array<{
      left: number; top: number; width: number; height: number; kind: string; slot: number | null;
    }>;
    const bars = (regions ?? []).filter((r) => r.kind === 'skill_bar');
    for (const bar of bars) {
      try {
        const r = await bridge.ocrRegion(
          path,
          Math.round(bar.left), Math.round(bar.top),
          Math.round(bar.width), Math.round(bar.height),
        );
        for (const b of r.blocks ?? []) {
          if (b.text && b.text.trim()) scanBlocks.push(b);
        }
      } catch {
        // 单条精扫失败不阻断：det 块仍在，该槽按缺证据处理（不猜，L1-019）
      }
    }
  }
  if (scanBlocks.length === 0) {
    return { kind: 'failed', reason: '未在图中检测到文字（图片过小/过糊或非阵容卡）' };
  }

  const result = wasm.lineup_recognizer_scan(
    decoded.width, decoded.height, decoded.rgba, JSON.stringify(scanBlocks),
  ) as CardScanResult;
  if (!result || result.overall_status === 'failed') {
    return { kind: 'failed', reason: (result?.warnings ?? ['识别失败']).join('；') };
  }

  const importResult = await scanResultToImportResult(result);
  return { kind: 'ok', result, import: importResult };
}

// ── 识别结果 → 既有导入产物（名字反查目录；缺证据不猜，L1-019）──

async function scanResultToImportResult(result: CardScanResult): Promise<LineupImportResult> {
  const [families, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const familyByName = new Map<string, PetFamily>();
  for (const f of families) familyByName.set(f.name, f);
  const skillIdByName = new Map<string, number>();
  for (const s of skills) skillIdByName.set(s.name, s.id);

  const pets: TeamSlotPet[] = [];
  const slotViews: LineupImportResult['slotViews'] = [];
  const warnings: string[] = [...result.warnings];
  for (const slot of result.slots) {
    const name = slot.recognized_pet_name;
    const skillNames = (slot.skills ?? []).map((s) => s.recognized_name ?? null);
    if (!name) {
      if (slot.status !== 'failed' || (slot.warnings ?? []).length > 0) {
        warnings.push(`槽${slot.slot_index + 1}：未识别到精灵${slot.warnings?.length ? `（${slot.warnings.join('、')}）` : ''}`);
      }
      // 缺失槽也按槽位序占位（missing_pet 不消费 pets 游标）：slotViews[i] 与槽位
      // 对齐是 buildSlotsFromImportResult 落槽契约（QR 同构）；只推视图不推 pet 的
      // kind:'pet' 会让游标取到 undefined 并在 confirmImport 崩（B1 勘察移交缺陷）。
      slotViews.push({ kind: 'missing_pet', name: null, iconUrl: null, skills: [] });
      continue;
    }
    const family = familyByName.get(name);
    if (!family) {
      warnings.push(`「${name}」不在图鉴，已留空请手动补选`);
      // 同上：OCR 名不在图鉴时无 TeamSlotPet 可落，占位 missing_pet（契约
      // name/iconUrl=null、skills=[]；名字本身已在 warnings 留痕，L1-019 不造假 id）。
      slotViews.push({ kind: 'missing_pet', name: null, iconUrl: null, skills: [] });
      continue;
    }
    const form = slot.form?.form_name
      ? family.forms.find((f) => f.formName === slot.form!.form_name) ?? family.mainForm
      : family.mainForm;
    const skillIds: number[] = [];
    const missingSkills: string[] = [];
    for (const sk of slot.skills ?? []) {
      if (!sk.recognized_name) continue;
      const id = skillIdByName.get(sk.recognized_name);
      if (id != null) skillIds.push(id);
      else missingSkills.push(sk.recognized_name);
    }
    if (missingSkills.length > 0) {
      warnings.push(`「${name}」技能未收录：${missingSkills.join('、')}（已留空槽）`);
    }
    const iconUrl = petAvatarUrl(form.petName, form);
    pets.push({
      familyId: family.id,
      name: form.petName,
      iconUrl,
      formId: form.formId,
      nature: slot.nature
        ? `${slot.nature.name}${slot.nature.modifier ? ` ${slot.nature.modifier}` : ''}`
        : null,
      ivs: slot.ivs && Object.keys(slot.ivs).length > 0 ? (slot.ivs as TeamSlotPet['ivs']) : undefined,
      bloodline: slot.bloodline?.element_type ? `type:${slot.bloodline.element_type}` : null,
      skills: skillIds.slice(0, 4),
    });
    slotViews.push({ kind: 'pet', name: form.petName, iconUrl, skills: skillNames });
  }

  // 共鸣名 → 既有枚举（MAGIC_NAME_TO_ID 空间：愿力强化/进化之力/光合治愈）
  const resonance = result.resonance_magic?.name ?? null;

  // 结构化缺失/询问/票：扫图路径无 game id 可言（名字识别失败 ≠ 映射缺失），
  // 一律空数组——修正走编辑页正常操作，不走映射更正流（L1-019：不造假 id）。
  return {
    pets,
    randomSlots: [],
    resonanceMagic: resonance,
    warnings,
    missingPets: [],
    missingSkills: [],
    slotViews,
    lineupHash: '',
    asks: [],
    resolutions: [],
    autoVoteKeys: [],
  };
}
