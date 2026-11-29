/**
 * 阵容扫描页（T6 Web MVP，对齐 Flutter LineupScanPage QR 快速路径）
 *
 * 流程（对齐 Flutter _pickImage QR 命中路径，2026-08-05）：
 * 上传/选择图片 → Canvas 像素解码（jsQR，含反色重试 + 放大重试）→ 提取阵容码
 * （原始文本 / URL shareData 参数兜底）与队名（URL name 参数，乱码防护）→
 * importLineupCode 解码 → 结果确认 → sessionStorage 交接 → /teams/new 预填建队
 * （TeamEditPage 静默填充）。
 *
 * 平台差异（对齐清单 T6/T7 口径）：
 * - Flutter 移动端含 OCR + pHash 慢速路径（T7，可裁二期）；桌面端仅 QR。
 *   Web MVP 对齐桌面端口径：仅 QR 识别，未命中直接提示（无 OCR 兜底）。
 * - 相册/拍照双入口：Web 单文件上传 + 剪贴板粘贴双入口（移动端浏览器文件选择器
 *   原生提供拍照选项；截图场景粘贴比选图更短路径），行为等价、能力齐全。
 * - 相机拍摄：可选能力（桌面无摄像头为合法形态），未单独提供。
 *
 * 确认卡呈现改造（B1 · P3-1~3，2026-11-21，规划 docs/规划_扫图识别提升_v1_20261121.md）：
 * 槽位行从「名 + N 技能 + 假 100%」升级为「名 + 形态名 + 性格·血脉 + 4 技能名横排
 * （命中=蓝底 / 存疑=黄底 / 未识别=灰 ?）+ 名/技双置信度」，警告区加「去编辑页手动
 * 补选」入口（复用 confirmImport 交接流，编辑页修正向导按 slotViews 定位缺失项）。
 * 数据源双路径：QR = LineupImportResult.slotViews（确定性解码）；扫图 = CardScanResult
 * （Rust serde 富字段，含 match_confidence/match_source/form）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，解码在 jsqr + core/lineupCodeCore WASM 门面）
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ScanLine, Image as ImageIcon, RefreshCw, TriangleAlert, Pencil } from 'lucide-react';
import jsQR from 'jsqr';
import { colors, spacing, tint, typography, HarmonyCard, getTypeColor, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { importLineupCode, buildSlotsFromImportResult, type LineupImportResult } from '../data/lineupCodeService';
import { decodeLineupCode, MAGIC_NAME_TO_ID } from '../core/lineupCodeCore';
import { saveScanHandoff } from '../data/teamStore';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';
import { petAvatarUrlByPetName } from '../data/petCatalog';
import { scanLineupImageFile, type CardScanResult, type CardScanSlot } from '../data/cardScanOcr';
import { getScanImageBridge } from '../data/scanImageBridge';

/**
 * B1 本地类型扩展：Rust serde 对 `form_match_confidence`（形态立绘 pHash 匹配置信度）
 * 恒序列化，但 `CardScanSlot` 接口（cardScanOcr.ts 属 B2 写域）未声明该字段——
 * 扩展声明留在本页（仅渲染层读值），避免与并行 B2 会话在共享接口上冲突。
 */
type CardScanSlotWithFormConf = CardScanSlot & { form_match_confidence?: number };

/**
 * 技能槽 chip 视图：name=null = 未识别（灰 ?）；doubtful = 置信度未满（黄，建议核对）；
 * empty = 码内该槽本来就未携带技能（QR slotViews 契约「未知槽 null / 码内空槽 ''」，
 * 显「—」不算未识别——扫图路径无法区分 OCR 漏检与卡上空槽，统一按未识别处理）。
 */
interface SkillChipView {
  name: string | null;
  doubtful: boolean;
  empty?: boolean;
}

/** 确认卡槽位行视图（双路径统一投影，仅渲染映射、无业务逻辑） */
interface SlotRowView {
  kind: 'pet' | 'ghost' | 'random';
  avatarUrl: string | null;
  name: string | null;
  /** 形态名（扫图路径 pHash 命中才有；'' = 形态未识别/同图不可分，留空不猜 CORR-RECOG-004） */
  formName: string | null;
  natureLabel: string | null;
  bloodlineLabel: string | null;
  /** 4 技能槽（pet 行才有；ghost/random 行为空数组） */
  skills: SkillChipView[];
  /** 名字置信度 0..1（QR=确定性 1；扫图=形态立绘 pHash 匹配值） */
  nameConf: number | null;
  /** 技能置信度 0..1 = 4 槽 match_confidence 均值（未识别槽按 0 计） */
  skillConf: number | null;
  /** random 行的占位文案 */
  randomLabel: string | null;
}

/** 置信度均值：未识别（null）槽按 0 计——既反映置信也反映完整度；空数组 = 无数据 */
function meanSkillConf(confs: number[]): number | null {
  if (confs.length === 0) return null;
  return confs.reduce((a, b) => a + b, 0) / confs.length;
}

/** 0..1 → 百分比文案；null → 「—」 */
function confPct(v: number | null): string {
  return v == null ? '—' : `${Math.round(v * 100)}%`;
}

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** 血脉 → 展示名（'' / null = 无；leader = 首领血脉；type:xxx = 属性中文名系血脉） */
function bloodlineLabelOf(bloodline: string | null | undefined, t: Translate): string | null {
  if (!bloodline) return null;
  if (bloodline === 'leader') return t('pet_config_bloodline_leader');
  if (bloodline.startsWith('type:')) {
    return t('pet_config_bloodline_type', { element: getTypeColor(bloodline.slice(5)).label });
  }
  return bloodline;
}

/** ghost 行（未识别槽）：显式留空不猜（L1-019） */
function ghostRow(): SlotRowView {
  return {
    kind: 'ghost', avatarUrl: null, name: null, formName: null,
    natureLabel: null, bloodlineLabel: null, skills: [],
    nameConf: null, skillConf: null, randomLabel: null,
  };
}

/**
 * QR 路径行视图：按 `slotViews`（解码顺序）游标消费 pets/randomSlots——
 * 与 `buildSlotsFromImportResult`（落槽唯一实现）同一游标口径，确认卡看到的
 * 行序 = 交接落槽后的槽位序。QR 为确定性解码：名恒 100%；技能 chip 全部视为
 * 确定命中（slotViews.skills 里 null = 码内有 id 但目录未映射，属缺失项 → 灰 ?）。
 */
function buildQrRows(result: LineupImportResult, t: Translate): SlotRowView[] {
  const rows: SlotRowView[] = [];
  let petCursor = 0;
  let randomCursor = 0;
  for (const view of result.slotViews) {
    if (view.kind === 'pet') {
      const pet = result.pets[petCursor++];
      if (!pet) {
        // 防御：slotViews 与 pets 计数不一致（不应发生）时不崩渲染，显式空槽
        rows.push(ghostRow());
        continue;
      }
      const skillConfs = view.skills.map((n) => (n ? 1 : 0));
      rows.push({
        kind: 'pet',
        avatarUrl: pet.iconUrl ?? null,
        name: pet.name,
        // QR 路径无形态名视图（形态已按 formId 随交接落槽，编辑页可见）
        formName: null,
        natureLabel: pet.nature?.trim() || null,
        bloodlineLabel: bloodlineLabelOf(pet.bloodline, t),
        skills: view.skills.map((n) => ({ name: n || null, doubtful: false, empty: n === '' })),
        nameConf: 1,
        skillConf: meanSkillConf(skillConfs),
        randomLabel: null,
      });
    } else if (view.kind === 'random') {
      const r = result.randomSlots[randomCursor++];
      rows.push({
        ...ghostRow(),
        kind: 'random',
        randomLabel: r ? `? ${r.randomType ? t('team_scan_random_with_type', { type: getTypeColor(r.randomType).label }) : t('team_scan_random')}` : null,
      });
    } else {
      // missing_pet（码内 id 未命中映射）：占位空行，与落槽空槽对齐
      rows.push(ghostRow());
    }
  }
  return rows;
}

/**
 * 扫图路径行视图：直接投影 CardScanResult 富字段（Rust serde 输出）。
 * 置信度口径（P3-2）：名 = form_match_confidence（形态立绘 pHash 匹配置信度，引擎
 * 导出的唯一名字级置信度——det 名字本身是 OCR 文本精确目录命中，引擎未单独导出
 * 置信度；当前立绘索引对卡风格立绘全 miss ⇒ 该值恒 0%，形态识别提升批 P1/B3 落地
 * 后自动有意义，非渲染层造假）；技 = 4 槽 match_confidence 均值（未识别槽按 0 计）。
 */
function buildScanRows(scan: CardScanResult): SlotRowView[] {
  return (scan.slots as CardScanSlotWithFormConf[]).map((slot) => {
    if (!slot.recognized_pet_name) return ghostRow();
    const skills = slot.skills ?? [];
    return {
      kind: 'pet' as const,
      avatarUrl: petAvatarUrlByPetName(slot.recognized_pet_name),
      name: slot.recognized_pet_name,
      formName: slot.form?.form_name || null,
      natureLabel: slot.nature
        ? [slot.nature.name, slot.nature.modifier].filter((v): v is string => Boolean(v)).join(' ') || null
        : null,
      bloodlineLabel: slot.bloodline?.label || null,
      skills: skills.map((s) => ({
        name: s.recognized_name ?? null,
        // 存疑 = 有名字但置信度未满（当前仅图标 pHash 单证据仲裁会产生 <1；OCR
        // 精确/受限模糊命中均为 1.0；B4 双投票恢复后该态会常态化出现）
        doubtful: s.recognized_name != null && s.match_confidence < 1,
      })),
      nameConf: slot.form_match_confidence ?? null,
      skillConf: meanSkillConf(skills.map((s) => (s.recognized_name ? s.match_confidence : 0))),
      randomLabel: null,
    };
  });
}

/** 解码画布最大边长（性能保护：超长截图等比缩小，QR 仍可识别） */
const MAX_CANVAS_EDGE = 1600;

/** URL 参数名候选（分享链接阵容码提取，对齐 Flutter QrScanService shareData 口径） */
const QR_PARAM_KEYS = ['shareData', 'code', 'lineup', 'data'];

/** 从解码文本提取阵容码：原始文本优先，URL shareData/code 参数兜底（解码经 WASM 门面 → async） */
async function extractLineupCode(text: string): Promise<string | null> {
  const raw = text.trim();
  if (raw && (await decodeLineupCode(raw))) return raw;
  try {
    const url = new URL(raw);
    for (const key of QR_PARAM_KEYS) {
      const v = url.searchParams.get(key);
      if (v && (await decodeLineupCode(v))) return v;
    }
  } catch {
    // 非 URL：忽略，走参数匹配兜底
  }
  const m = raw.match(/(?:shareData|code)=([A-Za-z0-9+/=_-]+)/);
  if (m && (await decodeLineupCode(m[1]))) return m[1];
  return null;
}

/**
 * 从解码文本提取队名：URL name 参数（生成侧 lineupShareCanvas 分享链接带 &name=）。
 * 对齐 Flutter QrScanService._extractName（qr_scan_service.dart:319-335）：
 * URL 解析优先、正则兜底；缺失/空/含 U+FFFD 替换符（跨端解码乱码）返回 null，
 * 此时只放弃队名，核心阵容码（纯 ASCII shareData）不受影响。
 */
function extractQrTeamName(text: string): string | null {
  const raw = text.trim();
  let name: string | null = null;
  try {
    const url = new URL(raw);
    if (url.searchParams.has('name')) name = url.searchParams.get('name');
  } catch {
    // 非 URL：走参数匹配兜底
  }
  if (name == null) {
    const m = raw.match(/[?&]name=([^&]+)/);
    if (m) {
      try {
        name = decodeURIComponent(m[1]);
      } catch {
        return null; // 百分号序列非法：放弃队名，不阻断阵容码导入
      }
    }
  }
  if (!name) return null;
  // 乱码防护：解码失败产生的替换符视为无效名称
  if (name.includes('\uFFFD')) return null;
  return name;
}

/** 图片 → ImageData（等比缩放到 MAX_CANVAS_EDGE 内；scale 二次放大重试用） */
async function imageToImageData(file: File, scale = 1): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);
  try {
    let w = bitmap.width;
    let h = bitmap.height;
    const longest = Math.max(w, h);
    if (longest > MAX_CANVAS_EDGE) {
      const ratio = MAX_CANVAS_EDGE / longest;
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.drawImage(bitmap, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  } finally {
    bitmap.close();
  }
}

/** jsQR 识别（先原图，再 1.5x 放大重试一次，覆盖小二维码截图） */
async function detectQrText(file: File): Promise<string | null> {
  for (const scale of [1, 1.5]) {
    const imageData = await imageToImageData(file, scale);
    const result = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (result?.data) return result.data;
  }
  return null;
}

/** 原图缩略 dataURL（交接给编辑页做「对照原图逐条修正」；压到 ≤900px + JPEG 0.75 控制 sessionStorage 体积） */
const SNAPSHOT_MAX_EDGE = 900;
async function fileToSnapshotDataUrl(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      const ratio = longest > SNAPSHOT_MAX_EDGE ? SNAPSHOT_MAX_EDGE / longest : 1;
      const w = Math.max(1, Math.round(bitmap.width * ratio));
      const h = Math.max(1, Math.round(bitmap.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.75);
    } finally {
      bitmap.close();
    }
  } catch {
    return null; // 缩略图失败不阻断导入（只是失去对照能力）
  }
}

/** 共鸣魔法枚举名 → 展示名（resonance_magics.json 反查；失败回退枚举名/null） */
async function magicDisplayName(enumName: string | null): Promise<string | null> {
  if (!enumName) return null;
  const itemId = MAGIC_NAME_TO_ID[enumName];
  if (itemId == null) return enumName;
  try {
    const magics = ((await seedDataSource.loadResonanceMagics()).resonance_magics ?? []) as ResonanceMagicData[];
    return magics.find((m) => m.item_id === itemId)?.name ?? enumName;
  } catch {
    return enumName;
  }
}

/** 阵容扫描页 */
export default function LineupScanPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 识别中（选图 → QR 解码 → 阵容码解析） */
  const [scanning, setScanning] = useState(false);
  /** 解码结果（待确认） */
  const [result, setResult] = useState<LineupImportResult | null>(null);
  /** 结果确认卡的共鸣魔法展示名 */
  const [magicName, setMagicName] = useState<string | null>(null);
  /** 结果确认卡的队名（分享链接 URL name 参数提取；null = 载荷无 name，展示「—」兜底） */
  const [teamName, setTeamName] = useState<string | null>(null);
  /** 失败信息（null = 无；展示重试入口） */
  const [error, setError] = useState<string | null>(null);
  /** 识别原图预览（对齐 Flutter 结果页顶部截图缩略图卡；成功识别才保留，供玩家比对识别结果） */
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  /** 识别原图缩略 dataURL（随交接进编辑页，修正向导里对照原图逐条核对） */
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  /** 扫图路径富结果（B1：确认卡直出形态/技能置信度；QR 路径恒 null，走 slotViews 投影） */
  const [scanResult, setScanResult] = useState<CardScanResult | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  /** 成功识别后记录原图 objectURL（重扫时 revoke 旧 URL 防泄漏） */
  const keepPreview = (file: File) => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const url = URL.createObjectURL(file);
    previewUrlRef.current = url;
    setPreviewUrl(url);
  };

  /** 重扫：释放原图预览 */
  const clearPreview = () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setPreviewUrl(null);
  };

  // 卸载时释放 objectURL
  useEffect(() => clearPreview, []);

  // 剪贴板粘贴入口：Ctrl+V 粘贴截图直接识别（10.2 必须路径之一，选图之外的短路径）
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
      if (file) {
        e.preventDefault();
        void handleFile(file);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 粘贴按钮：主动读取剪贴板图片（权限拒绝/无图片时提示） */
  const handlePasteButton = async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) {
          const blob = await item.getType(type);
          void handleFile(new File([blob], 'clipboard.png', { type }));
          return;
        }
      }
      toast(t('team_scan_paste_empty'), 'warning');
    } catch {
      toast(t('team_scan_paste_empty'), 'warning');
    }
  };

  /** 选择图片并识别（对齐 Flutter _pickImage → _handleQrDetection） */
  const handleFile = async (file: File) => {
    setScanning(true);
    setError(null);
    setResult(null);
    setTeamName(null);
    setScanResult(null);
    try {
      const qrText = await detectQrText(file);
      if (!qrText) {
        // 2026-11-20 Windows 扫图批：二维码快路径未命中 → 慢路径「布局模板扫图识别」
        //（同一 Rust 识别器，Android FFI 同源）。浏览器（无平台桥）保持原提示。
        await tryCardScan(file, t('team_scan_no_qr'));
        return;
      }
      const code = await extractLineupCode(qrText);
      if (!code) {
        await tryCardScan(file, t('team_scan_qr_not_lineup'));
        return;
      }
      setTeamName(extractQrTeamName(qrText));
      const res = await importLineupCode(code);
      if (res.pets.length === 0 && res.randomSlots.length === 0) {
        setError(t('team_scan_qr_not_lineup'));
        return;
      }
      setMagicName(await magicDisplayName(res.resonanceMagic));
      setSnapshotUrl(await fileToSnapshotDataUrl(file));
      setResult(res);
      keepPreview(file);
    } catch (err) {
      // 编解码器（WASM）不可用 → 显式提示「阵容码功能暂不可用」（不静默，ADR-064 §四）；
      // 其余失败保持既有「解码失败」兜底文案。
      // ADR-322：判据走 `messageKey`（服务层把 LineupCodecUnavailableError 翻译成普通 Error，
      // 原来的 instanceof 恒为 false = 死分支，永远只显示兜底文案）。
      const messageKey = (err as { messageKey?: string } | null | undefined)?.messageKey;
      setError(messageKey ? t(messageKey) : t('team_scan_decode_failed'));
    } finally {
      setScanning(false);
    }
  };

  /**
   * 无二维码阵容图扫图慢路径（2026-11-20）：桥未注册（浏览器）回落 `fallbackMsg`
   * 原提示；识别成功进与二维码路径完全相同的确认流（warnings 一并展示）。
   */
  const tryCardScan = async (file: File, fallbackMsg: string) => {
    if (!getScanImageBridge()) {
      setError(fallbackMsg);
      return;
    }
    const outcome = await scanLineupImageFile(file);
    if (outcome.kind === 'ok') {
      if (outcome.import.pets.length === 0) {
        setError(`${t('team_scan_no_qr')}（扫图：${outcome.import.warnings[0] ?? '未识别到精灵'}）`);
        return;
      }
      setTeamName(outcome.result.team_name);
      setMagicName(await magicDisplayName(outcome.import.resonanceMagic));
      setSnapshotUrl(await fileToSnapshotDataUrl(file));
      setScanResult(outcome.result);
      setResult(outcome.import);
      keepPreview(file);
      return;
    }
    if (outcome.kind === 'unsupported') {
      setError(fallbackMsg);
      return;
    }
    setError(outcome.reason);
  };

  /** 确认导入：写入扫描交接 → 新建模式编辑页静默预填（对齐 Flutter pop 结果 → TeamEditPage） */
  const confirmImport = () => {
    if (!result) return;
    saveScanHandoff({
      name: teamName ?? t('team_scan_default_team_name'),
      // 落槽单一实现（buildSlotsFromImportResult）：与粘贴导入预览同口径
      slots: buildSlotsFromImportResult(result),
      magicId: result.resonanceMagic ? MAGIC_NAME_TO_ID[result.resonanceMagic] ?? null : null,
      // 2026-10-27：连同**完整解析结果**一并交接。只交 slots 会让自愈白算——
      // 警告明细 / 缺失补选 / 错配询问 / 撤销自动票只在 applyImportPreview 内发布，
      // 编辑页据此复现与粘贴导入一致的修正闭环（扫码可对照原图逐条核对）。
      importResult: result,
      // 原图缩略（可选）：编辑页修正向导内对照原图逐条核对缺失项
      sourceImage: snapshotUrl ?? undefined,
    });
    toast(t('team_scan_handoff_done'), 'success');
    navigate('/teams/new');
  };

  /** 确认卡槽位行视图（B1）：扫图路径走富字段投影，QR 路径走 slotViews 游标投影 */
  const rows: SlotRowView[] = result
    ? scanResult
      ? buildScanRows(scanResult)
      : buildQrRows(result, t)
    : [];

  return (
    <div style={{ padding: spacing.xl, maxWidth: 640, margin: '0 auto' }}>
      <h1 data-testid="lineup_scan_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.sm }}>
        {t('team_scan_title')}
      </h1>
      <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
        {t('team_scan_desc')}
      </div>

      <HarmonyCard style={{ padding: spacing.lg }}>
        {/* 入口：选择图片（含截图上传；移动端浏览器文件选择器原生提供拍照选项） */}
        {!result && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.md, textAlign: 'center' }}>
            <span style={{ display: 'flex', opacity: 0.75 }}><ScanLine size={64} /></span>
            <input
              ref={fileInputRef}
              data-testid="lineup_scan_input"
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ''; // 允许重复选择同一文件
                if (file) void handleFile(file);
              }}
            />
            <button
              data-testid="lineup_scan_pick"
              disabled={scanning}
              onClick={() => fileInputRef.current?.click()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '12px 28px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: scanning ? colors.surfaceSecondaryStrong : colors.primary,
                color: scanning ? colors.textTertiary : '#FFFFFF',
                fontSize: 15,
                fontWeight: 600,
                cursor: scanning ? 'wait' : 'pointer',
              }}
            >
              <ImageIcon size={16} />
              {scanning ? t('team_scan_scanning') : t('team_scan_pick')}
            </button>
            <button
              data-testid="lineup_scan_paste"
              disabled={scanning}
              onClick={() => void handlePasteButton()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 24px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 14,
                fontWeight: 600,
                cursor: scanning ? 'wait' : 'pointer',
              }}
            >
              {t('team_scan_paste')}
            </button>
            <div style={{ fontSize: 12, color: colors.textTertiary, maxWidth: 380 }}>
              {t('team_scan_hint')}
            </div>
            {/* 失败态：错误信息 + 重试（对齐 Flutter 识别失败提示） */}
            {error && (
              <div data-testid="lineup_scan_error" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm }}>
                <div style={{ fontSize: 13, color: colors.error }}>{error}</div>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 18px',
                    borderRadius: borderRadius.round,
                    border: `1px solid ${colors.border}`,
                    background: colors.surface,
                    color: colors.textSecondary,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  <RefreshCw size={14} /> {t('team_scan_retry')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 结果确认（对齐 Flutter LineupScanResultPage 确认导入语义，MVP 合一页） */}
        {result && (
          <div data-testid="lineup_scan_result">
            {/* 识别原图预览（对齐 Flutter _buildImagePreview：顶部截图缩略图，供玩家比对识别结果） */}
            {previewUrl && (
              <img
                data-testid="lineup_scan_preview"
                src={previewUrl}
                alt={t('team_scan_title')}
                style={{ width: '100%', height: 160, objectFit: 'cover', borderRadius: borderRadius.r10, marginBottom: spacing.md, display: 'block' }}
              />
            )}
            <div style={{ fontSize: 15, fontWeight: 600, color: colors.text, marginBottom: spacing.md }}>
              {t('team_scan_result_title', { count: result.pets.length })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: spacing.md }}>
              {result.pets.map((p, i) => (
                <span
                  key={`pet_${p.familyId}_${i}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: borderRadius.round, background: colors.primarySoft, color: colors.primary, fontSize: 13, fontWeight: 600 }}
                >
                  {petAvatarUrlByPetName(p.name) && <img src={petAvatarUrlByPetName(p.name) ?? undefined} alt={p.name} style={{ width: 20, height: 20, borderRadius: borderRadius.sm, objectFit: 'cover' }} />}
                  {p.name}
                </span>
              ))}
              {result.randomSlots.map((r, i) => (
                <span
                  key={`random_${i}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: borderRadius.round, border: `1px dashed ${colors.borderStrong}`, color: colors.textSecondary, fontSize: 13 }}
                >
                  ? {r.randomType ? t('team_scan_random_with_type', { type: getTypeColor(r.randomType).label }) : t('team_scan_random')}
                </span>
              ))}
            </div>
            {/* 队伍名称行（对齐 Flutter _buildTeamInfoCard 两行并列：队伍名称在前、共鸣魔法在后；
                队名来源 = 分享链接 URL name 参数（对齐 qr_scan_service.dart _extractName，含 U+FFFD 乱码防护）；
                纯阵容码/二进制码载荷无 name 字段，数据源缺时显示「—」兜底，不造协议） */}
            <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.xs }}>
              {t('team_scan_result_team_name', { name: teamName ?? '—' })}
            </div>
            <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md }}>
              {t('team_scan_result_magic', { name: magicName ?? t('team_edit_no_magic') })}
            </div>
            {/* 槽位升级表（B1 P3-1/P3-2，2026-11-21）：行 1 = 序号+头像+名+形态名+性格·血脉+名/技双置信度；
                行 2 = 4 技能名横排（与游戏卡技能格同构：等宽 4 槽；命中=蓝底 / 存疑=黄底 / 缺失=灰 ?）。
                行序口径：扫图 = CardScanResult 槽序（名称锚点识别序）；QR = slotViews 游标序
                （与确认导入 buildSlotsFromImportResult 落槽一致）。 */}
            <div data-testid="lineup_scan_slot_table" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: spacing.md }}>
              {rows.map((row, i) => {
                const detailBits = [row.natureLabel, row.bloodlineLabel].filter((v): v is string => Boolean(v));
                return (
                  <div
                    key={`slot_row_${i}`}
                    style={{
                      padding: '8px 10px',
                      borderRadius: borderRadius.r10,
                      border: `1px solid ${colors.border}`,
                      background: row.kind === 'pet' ? colors.surface : colors.surfaceSecondaryStrong,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          background: colors.primarySoft,
                          color: colors.primary,
                          fontSize: 11,
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {i + 1}
                      </span>
                      {row.kind === 'pet' && row.avatarUrl ? (
                        <img src={row.avatarUrl} alt={row.name ?? ''} style={{ width: 26, height: 26, borderRadius: borderRadius.r6, objectFit: 'cover', flexShrink: 0 }} />
                      ) : (
                        <span
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: borderRadius.r6,
                            background: colors.surfaceSecondaryStrong,
                            color: colors.textTertiary,
                            fontSize: 13,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          ?
                        </span>
                      )}
                      <span style={{ fontSize: 13, fontWeight: 600, color: row.kind === 'pet' ? colors.text : colors.textTertiary, flexShrink: 0 }}>
                        {row.kind === 'pet' ? row.name : row.kind === 'random' ? row.randomLabel : t('team_scan_unrecognized')}
                      </span>
                      {row.formName && (
                        <span
                          title={t('team_scan_form_title')}
                          style={{ fontSize: 11, fontWeight: 600, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.sm, padding: '1px 6px', flexShrink: 0 }}
                        >
                          {row.formName}
                        </span>
                      )}
                      <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {detailBits.length > 0 ? detailBits.join(' · ') : '—'}
                      </span>
                      {row.kind === 'pet' && (
                        <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                          <span
                            title={t('team_scan_conf_name_title')}
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: (row.nameConf ?? 0) >= 0.8 ? colors.success : colors.textTertiary,
                              background: (row.nameConf ?? 0) >= 0.8 ? tint(colors.success, 10) : 'transparent',
                              borderRadius: borderRadius.sm,
                              padding: '1px 6px',
                            }}
                          >
                            {t('team_scan_conf_name', { pct: confPct(row.nameConf) })}
                          </span>
                          <span
                            title={t('team_scan_conf_skill_title')}
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: (row.skillConf ?? 0) >= 0.8 ? colors.success : colors.textTertiary,
                              background: (row.skillConf ?? 0) >= 0.8 ? tint(colors.success, 10) : 'transparent',
                              borderRadius: borderRadius.sm,
                              padding: '1px 6px',
                            }}
                          >
                            {t('team_scan_conf_skill', { pct: confPct(row.skillConf) })}
                          </span>
                        </span>
                      )}
                    </div>
                    {/* 行 2：4 技能槽横排——与游戏卡技能格同构（等宽 4 槽）；长名 ellipsis+title */}
                    {row.skills.length > 0 && (
                      <div data-testid={`lineup_scan_skills_${i}`} style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        {row.skills.map((sk, k) => {
                          if (!sk.name) {
                            if (sk.empty) {
                              // 码内空槽（QR 路径）：宠物本就未携带第 N 技，「—」不算未识别
                              return (
                                <span
                                  key={k}
                                  title={t('team_scan_skill_empty_hint')}
                                  style={{
                                    flex: 1, minWidth: 0, textAlign: 'center', fontSize: 12,
                                    color: colors.textTertiary,
                                    borderRadius: borderRadius.sm, padding: '3px 4px',
                                  }}
                                >
                                  —
                                </span>
                              );
                            }
                            return (
                              <span
                                key={k}
                                title={t('team_scan_skill_missing_hint')}
                                style={{
                                  flex: 1, minWidth: 0, textAlign: 'center', fontSize: 12,
                                  color: colors.textTertiary,
                                  border: `1px dashed ${colors.borderStrong}`,
                                  borderRadius: borderRadius.sm, padding: '3px 4px',
                                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                }}
                              >
                                ?
                              </span>
                            );
                          }
                          return (
                            <span
                              key={k}
                              title={sk.doubtful ? t('team_scan_skill_doubtful_title') : sk.name}
                              style={{
                                flex: 1, minWidth: 0, textAlign: 'center', fontSize: 12,
                                fontWeight: sk.doubtful ? 600 : 500,
                                color: sk.doubtful ? colors.warning : colors.primary,
                                background: sk.doubtful ? tint(colors.warning, 12) : colors.primarySoft,
                                borderRadius: borderRadius.sm, padding: '3px 4px',
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                              }}
                            >
                              {sk.name}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {result.warnings.length > 0 && (
              // 警告卡片（对齐 lineup_scan_result_page.dart _buildWarningsCard：warning 8% 底 + 20% 边框 + 标题「识别警告 (N)」+ 逐条列表）
              <div
                style={{
                  padding: spacing.md,
                  borderRadius: borderRadius.md,
                  background: tint(colors.warning, 8),
                  border: `1px solid ${tint(colors.warning, 20)}`,
                  marginBottom: spacing.md,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, fontSize: 14, fontWeight: 600, color: colors.warning, marginBottom: spacing.sm }}>
                  <TriangleAlert size={16} />
                  {t('team_scan_warnings_title', { num: result.warnings.length })}
                </div>
                {result.warnings.map((w, i) => (
                  <div key={i} style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.4, marginBottom: spacing.xs }}>
                    · {w}
                  </div>
                ))}
                {/* P3-3（B1）：警告区可操作化——缺失项不再只列文字，直接给补选入口。
                    接既有编辑流：与「确认导入」同一 confirmImport 交接（完整解析结果 +
                    原图缩略随行），编辑页修正向导按 slotViews 逐条定位缺失/错配并支持
                    对照原图补选；扫图路径无 game id，结构化补选票为空属预期（不造假 id）。 */}
                <button
                  data-testid="lineup_scan_go_fix"
                  onClick={confirmImport}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: spacing.xs,
                    padding: '7px 16px',
                    borderRadius: borderRadius.round,
                    border: `1px solid ${tint(colors.warning, 30)}`,
                    background: colors.surface,
                    color: colors.warning,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Pencil size={14} />
                  {t('team_scan_go_fix')}
                </button>
              </div>
            )}
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <button
                data-testid="lineup_scan_rescan"
                onClick={() => {
                  setResult(null);
                  setMagicName(null);
                  setTeamName(null);
                  setSnapshotUrl(null);
                  setScanResult(null);
                  clearPreview();
                }}
                style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('team_scan_rescan')}
              </button>
              <button
                data-testid="lineup_scan_confirm"
                onClick={confirmImport}
                style={{ flex: 2, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                {t('team_scan_confirm')}
              </button>
            </div>
          </div>
        )}
      </HarmonyCard>
    </div>
  );
}
