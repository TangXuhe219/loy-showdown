/**
 * 待选界面检测器 + ②a 小头像族训练素材采集（ADR-110 · CORR-RECOG-024 口径）。
 *
 * **标定区域四类角色（用户 2026-10-13 定案，素材采集唯一依据）**：
 * - ① 横幅（skill_banner / fainted_notice）= **轮询识别推进回合**——只服务回合推断，
 *   非素材；其 OCR 工作图走临时工作目录，**禁止入素材目录/训练批**（大量空帧污染源）。
 * - ② 下游消费（识别后给下游用）分两种：
 *   - ②a **小头像族 = 实际训练素材**（本模块采集目标）：首发 `left/right_pet_N_avatar`
 *     （12）、战斗 `ally/enemy_pet_avatar`（+battle7_ 变体）、换人待选卡
 *     `jini_to_be_deployed_*`（replace 选中态才可见）、共鸣魔法图标 `Resonant_Magic_*`
 *     （backpack 选中态才可见）；
 *   - ②b 数字文字（血量/能量/名字等）= OCR/数字识别消费，非本轮素材。
 * - ③ 按钮（replace/Skill/Backpack/escape 等）= **辅助判定场景 + 后续自动操作**——
 *   只做亮态采样判定（Rust sample_button_states 不落盘），**禁止作为素材落盘**。
 *
 * 判定链（保留 v2）：右下角按钮亮态 = 待选面板在场判据（中心区双门限 + 唯一胜者，
 * Rust `selection_button.rs` 单点）；连续 2 次确认防抖。按钮亮态只回答「哪个面板开着」，
 * 素材采集按上表角色执行。
 *
 * 采集清单**配置驱动**（id 模式匹配）：用户后续标定新增 `Resonant_Magic_2` 等区域
 * 自动纳入，无需改代码（映射 L1-016）。本模块零运行时依赖（DI），单测见
 * web-app/tests/selection-ui-detector.test.ts。
 */

/** 待选面板模式（= 亮着的那个按钮；skill 面板无②a素材，只判定）。 */
export type SelectionUiMode = 'replace' | 'skill' | 'backpack';

/** 有按钮判定的战斗场景族（按钮 id 带 battle7_ 前缀差异）。 */
export type BattleFamilyScene = 'battle' | 'battle_7skills';

/** 有②a素材的场景（首发 + 战斗族）。 */
export type MaterialScene = BattleFamilyScene | 'lineup_selection';

/** 亮态候选按钮（顺序 = 传给 Rust 的候选顺序；逃跑按钮作暗态参照不参选）。 */
const CANDIDATE_BUTTONS: ReadonlyArray<{
  mode: SelectionUiMode;
  ids: Record<BattleFamilyScene, string>;
}> = [
  { mode: 'replace', ids: { battle: 'replace_button', battle_7skills: 'battle7_replace_button' } },
  { mode: 'skill', ids: { battle: 'Skill_button', battle_7skills: 'battle7_Skill_button' } },
  {
    mode: 'backpack',
    ids: {
      battle: 'Backpack(Resonant_Magic)_button',
      battle_7skills: 'battle7_Backpack(Resonant_Magic)_button',
    },
  },
];

/** 暗态参照按钮（不参与亮态判定，指标仅可观测、永不落盘）。 */
const REFERENCE_BUTTONS: ReadonlyArray<{ ids: Record<BattleFamilyScene, string> }> = [
  { ids: { battle: 'escape_button', battle_7skills: 'battle7_escape_button' } },
];

/** ②a 素材·场景驱动：小头像族（该场景内全部 avatar 区域）。 */
const AVATAR_MATERIAL_PATTERN = /avatar/i;

/** ②a 素材·状态驱动：面板打开才可见的选项（按钮 id 含 button 一律排除）。 */
const STATE_MATERIAL_PATTERNS: ReadonlyArray<{ mode: SelectionUiMode; pattern: RegExp | null }> = [
  { mode: 'replace', pattern: /jini_to_be_deployed/i },
  { mode: 'backpack', pattern: /resonant_magic/i },
  // skill 面板（默认聚能+4/7技界面）无②a素材——只判定不采集。
  { mode: 'skill', pattern: null },
];

/** 连续相同原始读数达此次数才翻转确认态（200ms 轮询 ⇒ ~400ms 防抖窗）。 */
export const SELECTION_CONFIRM_N = 2;

/** 素材驻留再采集间隔（ms）：头像随换人变化、面板选项随面板开合，8s 节流足够。 */
export const SELECTION_STEADY_INTERVAL_MS = 8000;

/** 区域最小定义（与 RegionDefinition 的 id/scene/ratio 字段同构）。 */
export interface RegionLike {
  id: string;
  scene: string;
  ratio: {
    top_ratio: number;
    left_ratio: number;
    width_ratio: number;
    height_ratio: number;
    /** 标定角度（度，顺时针，绕区域中心；0 可省）。倾斜区域裁剪须按此转正。 */
    rotation?: number;
  };
}

export interface RatioRect {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 标定角度（度，顺时针）——Rust 侧按此转正裁剪（2026-10-14 用户纠：轴对齐裁倾斜区域会缺角）。 */
  rotation?: number;
}

/** `sample_button_states` 返回体（Rust ButtonStatesOut 的 TS 镜像，字段裁剪到消费面）。 */
export interface ButtonStatesLike {
  activeIndex: number | null;
  tookMs: number;
  buttons: ReadonlyArray<{
    id: string;
    meanLuma: number;
    sampled: boolean;
    /** 判定特征（中心区；选中 = 双低，反转对比）。缺省 = 旧版返回体兜底不展示。 */
    centerMeanLuma?: number;
    centerWhiteFrac?: number;
  }>;
}

/** 采集落盘返回（计数即可，路径由 Rust 侧命名）。 */
export interface CaptureResultLike {
  count: number;
}

export interface SelectionUiDeps {
  /** Rust sample_button_states 封装（rects/ids 顺序一致，candidateCount = 候选数）。 */
  sampleButtons(args: {
    processName: string;
    rects: RatioRect[];
    ids: string[];
    candidateCount: number;
  }): Promise<ButtonStatesLike>;
  /** capture_window_regions 封装（素材通道：scene 段进文件名 = 场景名）。 */
  captureRegions(args: {
    processName: string;
    rects: RatioRect[];
    ids: string[];
    scene: string;
  }): Promise<CaptureResultLike>;
  now(): number;
  log(msg: string): void;
}

const ratioRect = (r: RegionLike): RatioRect => ({
  left: r.ratio.left_ratio,
  top: r.ratio.top_ratio,
  width: r.ratio.width_ratio,
  height: r.ratio.height_ratio,
  rotation: r.ratio.rotation ?? 0,
});

/**
 * 组装按钮采样清单（③辅助判定，**不落盘**）：候选（场景专属 id，缺者剔除，保持
 * CANDIDATE_BUTTONS 顺序）+ 参照。返回候选数与 (id, rect) 列表；无候选 → null。
 */
export function buttonSampleList(
  regions: ReadonlyArray<RegionLike>,
  scene: BattleFamilyScene,
): { candidateCount: number; items: Array<{ id: string; rect: RatioRect }> } | null {
  const byId = (id: string) => regions.find((r) => r.id === id && r.scene === scene);
  const items: Array<{ id: string; rect: RatioRect }> = [];
  let candidateCount = 0;
  for (const c of CANDIDATE_BUTTONS) {
    const r = byId(c.ids[scene]);
    if (r) {
      items.push({ id: r.id, rect: ratioRect(r) });
      candidateCount += 1;
    }
  }
  if (candidateCount === 0) return null;
  for (const ref of REFERENCE_BUTTONS) {
    const r = byId(ref.ids[scene]);
    if (r) items.push({ id: r.id, rect: ratioRect(r) });
  }
  return { candidateCount, items };
}

/**
 * ②a 素材·场景驱动清单（纯函数）：该场景的全部小头像区域（首发 12 / 战斗 2）。
 * id 模式 = /avatar/i（配置驱动，新标定头像区域自动纳入）。
 */
export function avatarMaterialList(
  regions: ReadonlyArray<RegionLike>,
  scene: MaterialScene,
): Array<{ id: string; rect: RatioRect }> {
  return regions
    .filter((r) => r.scene === scene && AVATAR_MATERIAL_PATTERN.test(r.id))
    .map((r) => ({ id: r.id, rect: ratioRect(r) }));
}

/**
 * ②a 素材·状态驱动清单（纯函数）：面板打开才可见的选项（换人卡 / 共鸣魔法图标）。
 * 按钮 id（含 button）一律排除——按钮是③判定区域，永不作素材。
 */
export function stateMaterialList(
  regions: ReadonlyArray<RegionLike>,
  scene: BattleFamilyScene,
  mode: SelectionUiMode,
): Array<{ id: string; rect: RatioRect }> {
  const pat = STATE_MATERIAL_PATTERNS.find((p) => p.mode === mode)?.pattern;
  if (!pat) return [];
  return regions
    .filter((r) => r.scene === scene && pat.test(r.id) && !/button/i.test(r.id))
    .map((r) => ({ id: r.id, rect: ratioRect(r) }));
}

/** 素材落盘的 scene 段（= 场景名，进文件名 `region_{场景}_{区域id}_{ms}.jpg`）。 */
export function captureSceneSegment(scene: MaterialScene): string {
  return scene;
}

/**
 * 待选面板追踪器 + ②a 素材采集：连续确认 + 边沿/驻留节流。
 *
 * 生命周期：`trackFrame` 由主轮询对首发/战斗族帧调用；对局结束/停止调 `reset`。
 * 全链不抛错（采样失败只留痕，不动确认态——瞬时窗口丢失靠后续样本自愈）。
 */
export class SelectionUiTracker {
  private confirmed: SelectionUiMode | null = null;
  private pending: SelectionUiMode | null = null;
  private pendingCount = 0;
  private lastStateCaptureAt = 0;
  private lastAvatarCaptureAt = 0;
  private lastAvatarScene: string | null = null;
  private missingLogged = false;
  private failState = '';

  // 显式字段赋值（非 constructor 参数属性）：Node 原生 strip-only 不支持参数属性，
  // 本模块须保持零运行时依赖可被 web-app tests 直载。
  private readonly deps: SelectionUiDeps;

  constructor(deps: SelectionUiDeps) {
    this.deps = deps;
  }

  get currentMode(): SelectionUiMode | null {
    return this.confirmed;
  }

  reset(): void {
    this.confirmed = null;
    this.pending = null;
    this.pendingCount = 0;
    this.lastStateCaptureAt = 0;
    this.lastAvatarCaptureAt = 0;
    this.lastAvatarScene = null;
    this.missingLogged = false;
    this.failState = '';
  }

  /** 主入口：首发/战斗族帧皆可调（按钮判定仅战斗族；②a素材采集全场景）。 */
  async trackFrame(
    processName: string,
    scene: MaterialScene,
    regions: ReadonlyArray<RegionLike>,
  ): Promise<void> {
    if (scene === 'battle' || scene === 'battle_7skills') {
      await this.trackButtonsAndState(processName, scene, regions);
    }
    this.captureAvatars(processName, scene, regions);
  }

  /** ③按钮亮态判定 + ②a 状态驱动素材（换人卡/共鸣魔法）。 */
  private async trackButtonsAndState(
    processName: string,
    scene: BattleFamilyScene,
    regions: ReadonlyArray<RegionLike>,
  ): Promise<void> {
    try {
      const sample = buttonSampleList(regions, scene);
      if (!sample) {
        if (!this.missingLogged) {
          this.missingLogged = true;
          this.deps.log(`[待选] 场景 ${scene} 无按钮标定区域，跳过按钮态检测`);
        }
        return;
      }
      this.missingLogged = false;
      const res = await this.deps.sampleButtons({
        processName,
        rects: sample.items.map((i) => i.rect),
        ids: sample.items.map((i) => i.id),
        candidateCount: sample.candidateCount,
      });
      const activeIdx = res.activeIndex;
      // 候选在 items 中保持 CANDIDATE_BUTTONS 顺序（缺者剔除不重排），activeIndex
      // 直接落到「实际在场的候选序列」上——与 Rust 侧「前 candidateCount 个参选」同口径。
      const presentCandidates = CANDIDATE_BUTTONS.filter((c) =>
        sample.items.some((i) => i.id === c.ids[scene]),
      );
      const raw: SelectionUiMode | null =
        activeIdx != null && activeIdx < presentCandidates.length
          ? (presentCandidates[activeIdx]?.mode ?? null)
          : null;
      this.confirmAndCaptureState(raw, res, processName, scene, regions);
    } catch (e) {
      const state = String(e);
      if (state !== this.failState) {
        this.failState = state;
        this.deps.log(`[待选] 按钮态采样失败（确认态保持 ${this.confirmed ?? '无'}）：${state}`);
      }
    }
  }

  /** 连续确认 → 翻转 + 状态驱动素材边沿/驻留采集。 */
  private confirmAndCaptureState(
    raw: SelectionUiMode | null,
    res: ButtonStatesLike,
    processName: string,
    scene: BattleFamilyScene,
    regions: ReadonlyArray<RegionLike>,
  ): void {
    this.failState = '';
    if (raw !== this.pending) {
      this.pending = raw;
      this.pendingCount = 1;
    } else {
      this.pendingCount += 1;
    }
    if (this.pendingCount < SELECTION_CONFIRM_N) return;

    const prev = this.confirmed;
    if (raw !== prev) {
      this.confirmed = raw;
      const lumas = res.buttons
        .map((b) => {
          const center =
            b.centerMeanLuma != null && b.centerWhiteFrac != null
              ? `心${b.centerMeanLuma.toFixed(0)}/${b.centerWhiteFrac.toFixed(2)}`
              : `全${b.meanLuma.toFixed(0)}`;
          return `${b.id}=${center}`;
        })
        .join(' ');
      this.deps.log(`[待选] 面板态 ${prev ?? '无'} → ${raw ?? '无'}（${lumas}，${res.tookMs}ms）`);
    }
    if (raw == null) return;
    this.captureStateMaterial(processName, scene, regions, raw, prev);
  }

  /** ②a 状态驱动素材采集：边沿必采 + 驻留节流（skill 无素材模式恒空）。 */
  private captureStateMaterial(
    processName: string,
    scene: BattleFamilyScene,
    regions: ReadonlyArray<RegionLike>,
    mode: SelectionUiMode,
    prev: SelectionUiMode | null,
  ): void {
    const list = stateMaterialList(regions, scene, mode);
    if (list.length === 0) return;
    const now = this.deps.now();
    const isEdge = prev !== mode;
    if (!isEdge && now - this.lastStateCaptureAt < SELECTION_STEADY_INTERVAL_MS) return;
    this.lastStateCaptureAt = now;
    const seg = captureSceneSegment(scene);
    this.deps
      .captureRegions({
        processName,
        rects: list.map((i) => i.rect),
        ids: list.map((i) => i.id),
        scene: seg,
      })
      .then((r) => {
        if (r.count > 0) {
          this.deps.log(`[素材] ${seg}/${mode} 采集 ${r.count} 张（${list.map((i) => i.id).join(',')}）`);
        }
      })
      .catch((e) => this.deps.log(`[素材] 采集失败：${String(e)}`));
  }

  /** ②a 场景驱动素材采集（小头像族）：场景切换边沿必采 + 驻留节流。 */
  private captureAvatars(
    processName: string,
    scene: MaterialScene,
    regions: ReadonlyArray<RegionLike>,
  ): void {
    const now = this.deps.now();
    const isEdge = scene !== this.lastAvatarScene;
    if (!isEdge && now - this.lastAvatarCaptureAt < SELECTION_STEADY_INTERVAL_MS) return;
    const list = avatarMaterialList(regions, scene);
    if (list.length === 0) return;
    this.lastAvatarScene = scene;
    this.lastAvatarCaptureAt = now;
    const seg = captureSceneSegment(scene);
    this.deps
      .captureRegions({
        processName,
        rects: list.map((i) => i.rect),
        ids: list.map((i) => i.id),
        scene: seg,
      })
      .then((r) => {
        if (r.count > 0) {
          this.deps.log(`[素材] ${seg}/avatar 采集 ${r.count} 张`);
        }
      })
      .catch((e) => this.deps.log(`[素材] 采集失败：${String(e)}`));
  }
}
