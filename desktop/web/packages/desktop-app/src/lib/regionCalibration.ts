/**
 * 区域标定 — 类型 + 几何 + 序列化（纯函数，可独立单测）
 *
 * 对标 Flutter 参考端 `region_calibration_page.dart` / `region_config.dart` / `region_calibrator.dart`。
 * 产出格式与 `assets/config/regions_<宽高比>.json` 完全兼容：
 *   { version, coordinate_mode, screen_orientation, regions: { id: { name, description, scene,
 *     [overlay_layer], top_ratio, left_ratio, width_ratio, height_ratio, [rotation] } } }
 *
 * 双维度说明：`scene` = 场景切分（时间边界，用于两遍 ROI / 场景判定）；
 * `overlay_layer` = 叠层门控（与 scene 正交，标注「叠在战斗主背景之上的横幅类元素」，
 * 该区域非空即认为该叠层出现）。缺省 overlay_layer = 普通场景区域。
 *
 * ✅ 符合 L1-003（UI 不写业务，几何/序列化下沉）、L2-004（可脱离平台单测）、L2-015（无 unwrap）
 * ✅ 符合 L1-012（跨端契约：字段名与 Flutter 对齐，禁止自造分叉）
 */

/** 场景枚举（与 Flutter `RegionScene` 的 json 值完全一致）。
 *
 * `lobby`（2026-10-13 新增，自动对战编排前置）：局外流程桶——大厅排队按钮、结算
 * 返回后的导航、领奖界面入口等对局外 UI 的标定区域。战斗内动作栏（聚能/共鸣/换人）
 * 不落此场景，仍标在 battle/battle_7skills 下。 */
export type RegionScene =
  | 'lineup_selection'
  | 'battle'
  | 'battle_7skills'
  | 'lineup_image'
  | 'battle_result'
  | 'lobby';

export const REGION_SCENES: RegionScene[] = [
  'lineup_selection',
  'battle',
  'battle_7skills',
  'lineup_image',
  'battle_result',
  'lobby',
];

/** 场景中文标签（对齐 Flutter `_sceneTabLabel`）。 */
export const SCENE_LABELS: Record<RegionScene, string> = {
  lineup_selection: '首发',
  battle: '对战（4技能）',
  battle_7skills: '对战（7技能）',
  lineup_image: '阵容图',
  battle_result: '结算',
  lobby: '局外（大厅/排队/领奖）',
};

/**
 * 叠层标签（与 `scene` 正交的第二维度）。
 *
 * - `scene` 回答「这个区域属于哪段流程」，用于**场景切分 / ROI 裁剪**（时间边界）。
 * - `overlay_layer` 回答「这个区域是不是叠在战斗主背景之上的横幅类元素」，
 *   用于**按出现时机门控**（该区域非空即认为该叠层出现），不参与场景切分。
 *
 * 缺省（不写该字段）= 普通场景区域，走原有 scene 切分逻辑。
 *
 * 字段名用 `overlay_layer` 而非 `overlay`：`desktop-app/src/overlay/` 已被桌面悬浮窗
 * （OverlayRoot / overlayMain 等）占用，避免同名歧义。
 */
export type RegionOverlayLayer = 'fainted_notice' | 'trait_tooltip';

export const REGION_OVERLAY_LAYERS: RegionOverlayLayer[] = ['fainted_notice', 'trait_tooltip'];

/** 叠层中文标签。 */
export const OVERLAY_LAYER_LABELS: Record<RegionOverlayLayer, string> = {
  fainted_notice: '居中通知横幅',
  trait_tooltip: '特性说明浮层',
};

/** 区域比例坐标 — 相对屏幕宽高的比例值（0.0 ~ 1.0）。 */
export interface RegionRatio {
  top_ratio: number;
  left_ratio: number;
  width_ratio: number;
  height_ratio: number;
  /** 旋转角度（度，顺时针）。0 = 水平。非零才写入 JSON。 */
  rotation: number;
}

/** 单区域定义。 */
export interface RegionDefinition {
  id: string;
  name: string;
  description: string;
  scene: RegionScene;
  ratio: RegionRatio;
  /** 叠层标签（与 scene 正交）。缺省 = 普通场景区域（走 scene 切分）。 */
  overlay_layer?: RegionOverlayLayer;
}

/** 区域配置根。 */
export interface RegionConfig {
  version: number;
  coordinate_mode: string;
  screen_orientation: string;
  regions: Record<
    string,
    {
      name: string;
      description: string;
      scene: RegionScene;
      ratio: RegionRatio;
      /** 叠层标签（与 scene 正交）。缺省 = 普通场景区域。 */
      overlay_layer?: RegionOverlayLayer;
    }
  >;
}

// ── JSON 序列化（保持固定 4 位小数，对齐 Flutter toJson） ──────────

const f4 = (v: number) => Number(v.toFixed(4));
const f2 = (v: number) => Number(v.toFixed(2));

/** RegionRatio → 扁平 JSON 字段（仅非零 rotation 写入，兼容旧数据）。 */
export function ratioToJson(r: RegionRatio): Record<string, number> {
  return {
    top_ratio: f4(r.top_ratio),
    left_ratio: f4(r.left_ratio),
    width_ratio: f4(r.width_ratio),
    height_ratio: f4(r.height_ratio),
    ...(r.rotation !== 0 ? { rotation: f2(r.rotation) } : {}),
  };
}

/** 解析 RegionRatio（缺省兜底 0）。 */
export function ratioFromJson(j: Record<string, unknown>): RegionRatio {
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  return {
    top_ratio: n(j.top_ratio),
    left_ratio: n(j.left_ratio),
    width_ratio: n(j.width_ratio),
    height_ratio: n(j.height_ratio),
    rotation: n(j.rotation),
  };
}

/** 导出完整配置为可读 JSON 字符串（开发机标定产物，放 assets/config/）。 */
export function exportJson(config: RegionConfig): string {
  const out = {
    version: config.version,
    coordinate_mode: config.coordinate_mode,
    screen_orientation: config.screen_orientation,
    regions: Object.fromEntries(
      Object.entries(config.regions).map(([id, r]) => [
        id,
        {
          name: r.name,
          description: r.description,
          scene: r.scene,
          // overlay_layer 非空才写入（对齐 rotation 的「零值不落库」口径）
          ...(r.overlay_layer ? { overlay_layer: r.overlay_layer } : {}),
          ...ratioToJson(r.ratio),
        },
      ]),
    ),
  };
  return JSON.stringify(out, null, 2);
}

/** 解析导入的配置（容错：缺字段兜底）。 */
export function parseConfig(json: string): RegionConfig {
  const raw = JSON.parse(json) as {
    version?: number;
    coordinate_mode?: string;
    screen_orientation?: string;
    regions?: Record<string, unknown>;
  };
  const regions: RegionConfig['regions'] = {};
  for (const [id, v] of Object.entries(raw.regions ?? {})) {
    const o = (v ?? {}) as Record<string, unknown>;
    const scene = REGION_SCENES.includes(o.scene as RegionScene) ? (o.scene as RegionScene) : 'lineup_selection';
    regions[id] = {
      name: typeof o.name === 'string' ? o.name : '',
      description: typeof o.description === 'string' ? o.description : '',
      scene,
      ratio: ratioFromJson(o),
      // 未识别 / 缺省的叠层标签一律降级为「无叠层」，不阻断解析
      ...(REGION_OVERLAY_LAYERS.includes(o.overlay_layer as RegionOverlayLayer)
        ? { overlay_layer: o.overlay_layer as RegionOverlayLayer }
        : {}),
    };
  }
  return {
    version: raw.version ?? 1,
    coordinate_mode: raw.coordinate_mode ?? 'relative_to_screen',
    screen_orientation: raw.screen_orientation ?? 'landscape',
    regions,
  };
}

/** 该区域是否为叠层区域（带 overlay_layer 标签，不参与场景切分，按出现时机门控）。 */
export function isOverlayRegion(r: { overlay_layer?: RegionOverlayLayer }): boolean {
  return r.overlay_layer !== undefined;
}

// ── 几何 ────────────────────────────────────────────────────

/** 数值裁剪到 [lo, hi]。 */
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 比例值裁剪到 [0,1]。 */
export const clamp01 = (v: number) => clamp(v, 0, 1);

/** 水平镜像区域：newLeft = 1 - (left + width)，top/宽/高不变，rotation 取反。 */
export function mirrorRatio(r: RegionRatio): RegionRatio {
  return {
    left_ratio: clamp01(1 - (r.left_ratio + r.width_ratio)),
    top_ratio: r.top_ratio,
    width_ratio: r.width_ratio,
    height_ratio: r.height_ratio,
    rotation: -r.rotation,
  };
}

/** 判断区域 id 是否为「源侧」（左侧/己方），只有源侧参与镜像对齐（对齐 Flutter `_isSourceId`）。 */
export function isSourceId(id: string): boolean {
  return id.startsWith('left_') || id.startsWith('ally_') || id.startsWith('battle7_ally_');
}

/** 计算区域的镜像配对 id（左侧/己方 → 右侧/敌方）。无配对返回 null（对齐 Flutter `_mirrorPairId`）。 */
export function mirrorPairId(id: string): string | null {
  const patterns: Array<[string, string]> = [
    ['battle7_ally_', 'battle7_enemy_'],
    ['left_', 'right_'],
    ['ally_', 'enemy_'],
  ];
  for (const [src, dst] of patterns) {
    if (id.startsWith(src)) return `${dst}${id.slice(src.length)}`;
  }
  return null;
}

/**
 * 一键镜像对齐：遍历当前场景成对区域，用「左侧/己方」坐标的**水平镜像覆盖**「右侧/敌方」对应区域
 * （不新建、不复制，镜像轴 = 屏幕垂直中线）。无成对区域时原样返回（paired = 0）。
 */
export function mirrorAlignRegions(
  config: RegionConfig,
  scene: RegionScene,
): { config: RegionConfig; paired: number } {
  const byId = new Map<string, { name: string; description: string }>();
  for (const [id, r] of Object.entries(config.regions)) if (r.scene === scene) byId.set(id, r);
  const updated = new Map<string, { ratio: RegionRatio; from: string }>();
  for (const [id, r] of Object.entries(config.regions)) {
    if (r.scene !== scene) continue;
    if (!isSourceId(id)) continue;
    const target = mirrorPairId(id);
    if (!target || updated.has(target)) continue;
    if (!byId.has(target)) continue;
    updated.set(target, { ratio: mirrorRatio(r.ratio), from: id });
  }
  if (updated.size === 0) return { config, paired: 0 };
  const regions: RegionConfig['regions'] = { ...config.regions };
  for (const [targetId, info] of updated) {
    const entry = regions[targetId];
    regions[targetId] = { ...entry, description: `镜像对齐自 ${info.from}`, ratio: info.ratio };
  }
  return { config: { ...config, regions }, paired: updated.size };
}

// ── 跨场景复制（battle ↔ battle_7skills，2026-10-13 用户口径） ────────────────
// 用户语义：把 4 技能 battle 场景标好的区域同步到 battle7 场景（反向同）。
// 规则：目标 id 不存在 → 新增（id 按场景前缀约定映射，名称不变）；
// 目标已存在 → **不覆盖**，加标号副本（`_2`/`_3`…，对齐 onMirror 防重名惯例），
// 副本 description 注明来源，肉眼核对后自行取舍——防静默覆盖丢已微调的 battle7 值。

/** 计算战斗双场景互复制的目标 id（battle→battle7 加 `battle7_` 前缀；battle7→battle 剥前缀）。
 *  无法映射返回 null：7→4 无 `battle7_` 前缀（自定义 id 剥不出目标，须先按约定改名）；
 *  4→7 已带 `battle7_` 前缀（再拼会成 battle7_battle7_ 双前缀脏 id）。 */
export function battleScenePeerId(id: string, from: RegionScene, to: RegionScene): string | null {
  if (from === 'battle' && to === 'battle_7skills') {
    return id.startsWith('battle7_') ? null : `battle7_${id}`;
  }
  if (from === 'battle_7skills' && to === 'battle') {
    return id.startsWith('battle7_') ? id.slice('battle7_'.length) : null;
  }
  return null;
}

/** 单区域复制到对侧战斗场景。skipped = 源不存在 / 无 id 映射（非战斗双场景）。 */
export function copyRegionToScene(
  config: RegionConfig,
  sourceId: string,
  targetScene: RegionScene,
): { config: RegionConfig; targetId: string | null; mode: 'created' | 'suffixed' | 'skipped' } {
  const src = config.regions[sourceId];
  if (!src) return { config, targetId: null, mode: 'skipped' };
  const base = battleScenePeerId(sourceId, src.scene, targetScene);
  if (!base) return { config, targetId: null, mode: 'skipped' };
  let targetId = base;
  let mode: 'created' | 'suffixed' = 'created';
  let seq = 2;
  while (config.regions[targetId]) {
    targetId = `${base}_${seq}`; // 有重复加标号
    mode = 'suffixed';
    seq++;
  }
  const regions: RegionConfig['regions'] = {
    ...config.regions,
    [targetId]: {
      name: src.name,
      description: `复制自 ${src.scene} 场景 ${sourceId}${mode === 'suffixed' ? '（目标重名，加标号副本）' : ''}`,
      scene: targetScene,
      ratio: { ...src.ratio },
      ...(src.overlay_layer ? { overlay_layer: src.overlay_layer } : {}),
    },
  };
  return { config: { ...config, regions }, targetId, mode };
}

/** battle7 → battle 批量跳过判据：5~7 槽在 4 技能界面无对应 UI（识别链 maxSlot=4 不消费），防死键。 */
const NO_COUNTERPART_IN_BATTLE = /^battle7_skill_([5-9]|\d{2})_/;

/** 整场景批量复制（battle ↔ battle_7skills）：逐区域走 copyRegionToScene，返回新增/加标号/跳过计数。
 *  7→4 方向自动跳过无对应 UI 的 5~7 槽；单区域复制不受限（用户显式指定，id 见提示语）。 */
export function copyAllRegionsToScene(
  config: RegionConfig,
  from: RegionScene,
  to: RegionScene,
): { config: RegionConfig; created: number; suffixed: number; skipped: number } {
  let next = config;
  let created = 0;
  let suffixed = 0;
  let skipped = 0;
  for (const [id, r] of Object.entries(config.regions)) {
    if (r.scene !== from) continue;
    if (to === 'battle' && NO_COUNTERPART_IN_BATTLE.test(id)) {
      skipped += 1;
      continue;
    }
    const res = copyRegionToScene(next, id, to);
    if (res.mode === 'created') created += 1;
    else if (res.mode === 'suffixed') suffixed += 1;
    next = res.config;
  }
  return { config: next, created, suffixed, skipped };
}

/** 计算包围盒：将 4 角（含旋转）转回 AABB（用于绘制辅助虚线 / 命中）。 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 图片（标定）坐标系下的手柄位置（align Flutter `_handleScreenPositions`）。返回 5 点，第 5 个为旋转手柄。
 *
 * `rotHandleDist` = 旋转手柄到**上边线**的距离（非到中心）：从上边线再往外偏移该值。
 * 若按中心偏移，小区域时旋转柄会落进框体中部，遮挡拖动并让「移动」被误判为「旋转」。
 */
export function handleScreenPositions(
  rect: Rect,
  rotationDeg: number,
  rotHandleDist: number,
): Array<{ x: number; y: number }> {
  const theta = (rotationDeg * Math.PI) / 180;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const hw = rect.w / 2;
  const hh = rect.h / 2;
  const rot = (vx: number, vy: number) => ({
    x: cx + vx * Math.cos(theta) - vy * Math.sin(theta),
    y: cy + vx * Math.sin(theta) + vy * Math.cos(theta),
  });
  const corners = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
  // 第 5 点：旋转柄从上边线（-hh）再往外偏移 rotHandleDist（不按中心偏移，见函数头注释）
  return [...corners.map((c) => rot(c.x, c.y)), rot(0, -hh - rotHandleDist)];
}

/** 点到点距离。 */
export const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/** 判断点是否在矩形内（含旋转：先按中心反旋转回轴对齐系）。inflatePx 命中膨胀（图空间 px，对齐 Flutter `_hitTest` 的 `inflate(_screenToChild(6))`）。 */
export function pointInRotatedRect(
  p: { x: number; y: number },
  rect: Rect,
  rotationDeg: number,
  inflatePx = 0,
): boolean {
  const theta = (-rotationDeg * Math.PI) / 180;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  const lx = dx * Math.cos(theta) - dy * Math.sin(theta);
  const ly = dx * Math.sin(theta) + dy * Math.cos(theta);
  const halfW = rect.w / 2 + inflatePx;
  const halfH = rect.h / 2 + inflatePx;
  return Math.abs(lx) <= halfW && Math.abs(ly) <= halfH;
}

/** 旋转角手柄（含角手柄）在屏幕坐标的命中半径。 align Flutter `_screenToChild(24)` 由调用方传 px。 */
export const HANDLE_HIT_RADIUS = 12;
export const ROT_HANDLE_DIST = 24; // 旋转手柄到中心距离（屏幕 px，恒定）

// ── 场景级合并与资产文件名（对照页导出/回写用，纯函数可单测） ──────

/**
 * 按场景整体替换标定区域到既有配置（其他场景原样保留）。
 *
 * 用途（2026-09-10 开发机对照页）：对照页一次只能对照一张截图 = 一个场景，
 * 编辑结果只覆盖该场景区域；导出/回写档位文件时必须保留其他场景区域，否则
 * 用「单场景片段」覆盖整份资产会丢掉其他场景的标定。
 *
 * @param base 既有完整配置（可为空配置）
 * @param scene 目标场景（替换范围）
 * @param regions 该场景的新区域（键 = 区域 id；值 = name/description/ratio/[overlay_layer]）
 */
export function replaceSceneRegions(
  base: RegionConfig,
  scene: RegionScene,
  regions: Record<
    string,
    { name: string; description: string; ratio: RegionRatio; overlay_layer?: RegionOverlayLayer }
  >,
): RegionConfig {
  // 叠层区域（overlay_layer）不属于管线帧区域列表（调用方通常只提交本帧区域），
  // 若与目标 scene 相同会被整体替换清除 → 未在本次提交集合中的叠层区域按 id 原样保留。
  const kept = Object.fromEntries(
    Object.entries(base.regions).filter(
      ([id, v]) => v.scene !== scene || (isOverlayRegion(v) && !(id in regions)),
    ),
  );
  const merged: RegionConfig['regions'] = { ...kept };
  for (const [id, r] of Object.entries(regions)) {
    merged[id] = {
      name: r.name,
      description: r.description,
      scene,
      ratio: r.ratio,
      // 叠层标签随区域一起搬运，漏传即静默丢失（叠层维度靠它门控）
      ...(r.overlay_layer ? { overlay_layer: r.overlay_layer } : {}),
    };
  }
  return { ...base, regions: merged };
}

/**
 * 由平台标记 + 家族 token 推导标定资产文件名（与 Android / Flutter 资产命名一致）。
 *
 * 例：`('mobile', '2_33(2670x1200)')` → `regions_mobile_2_33(2670x1200).json`；
 * 平台标记缺失（老样本）→ `regions_2_33(2670x1200).json`。
 */
export function regionsFilenameFor(platformFamily: string, familyId: string): string {
  const id = (familyId || '').trim() || 'new';
  const platform = (platformFamily || '').trim();
  return platform ? `regions_${platform}_${id}.json` : `regions_${id}.json`;
}

// ── 标定文件命名（对齐 Flutter `kCalibrationFiles` / `kFamilyTrueAspect`） ──────

/** 已知标定档位（资源路径 → 宽/高），源自 Flutter `kCalibrationFiles`（只读标定清单）。 */
export const CALIB_FILES: Array<{ w: number; h: number; file: string; family: string }> = [
  { w: 1280, h: 960, file: 'regions_pc_1_33(1280x960).json', family: 'pc_1.33' },
  { w: 2048, h: 1536, file: 'regions_pc_1_33(2048x1536).json', family: 'pc_1.33' },
  { w: 1680, h: 1050, file: 'regions_pc_1_60(1680x1050).json', family: 'pc_1.60' },
  { w: 1920, h: 1200, file: 'regions_pc_1_60(1920x1200).json', family: 'pc_1.60' },
  { w: 2560, h: 1600, file: 'regions_pc_1_60(2560x1600).json', family: 'pc_1.60' },
  { w: 1360, h: 768, file: 'regions_pc_1_77(1360x768).json', family: 'pc_1.77' },
  { w: 1920, h: 1080, file: 'regions_pc_1_78(1920x1080).json', family: 'pc_1.78' },
  { w: 2048, h: 1152, file: 'regions_pc_1_78(2048x1152).json', family: 'pc_1.78' },
  { w: 2560, h: 1440, file: 'regions_pc_1_78(2560x1440).json', family: 'pc_1.78' },
  { w: 3840, h: 2160, file: 'regions_pc_1_78(3840x2160).json', family: 'pc_1.78' },
  { w: 2560, h: 1080, file: 'regions_pc_2_37(2560x1080).json', family: 'pc_2.37' },
  { w: 3440, h: 1440, file: 'regions_pc_2_39(3440x1440).json', family: 'pc_2.39' },
  { w: 2340, h: 1080, file: 'regions_mobile_2_17(2340x1080).json', family: 'mobile_2.17' },
  // 家族名对齐文件名/安卓端约定 2_33（2670/1200≈2.225，历史命名非四舍五入值）
  { w: 2670, h: 1200, file: 'regions_mobile_2_33(2670x1200).json', family: 'mobile_2.33' },
];

// ── 采集几何 × 标定档位一致性校验（2026-09-16 新增） ──────────────────────

/**
 * 几何近档容差（取**两维最大相对偏差**与它比，1 = 100%）。
 *
 * 判据依据（2026-09-16，26 帧实拍回放实测）：
 * - 放行基准由**文件名自洽**承担，不靠容差：生产主路 `capture_window` →
 *   `capture_client_area` 实测客户区恒 1920x1200，恰等于标定档 natW/natH，偏差 0.00%
 *   → 走「档位文件名即当前分辨率」放行（见 `loadCaptureRegions`）。
 * - 收紧依据（旧 5% 的教训）：回放中 8 帧误判的几何为 1566x2079（30.78%）/
 *   1284x1027（6.52%）/ **1915x1244（3.54%）**——3.54% 落在旧 5% 内，4 帧误判被静默放行
 *   （`能动的（3` / `特住补全节` 等邻域文本被读出）；5% 幅度还足以放进 2000x1250
 *   （4.17%，125% 缩放窗口化）这类几何。
 * - 位移依据：偏差即 ROI 的 x/y 等比例位移（帧高 1200 时 2% ≈ 24px，约半行文本高；
 *   5% ≈ 60px，跨行 ⇒ 正是「读出邻域文本」这一误判机制本身），故容差须远小于一行高。
 * - 取整余量：2% 覆盖系统对客户区尺寸的取整 / DPI 缩放边界（1px~24px 级）。
 * ⇒ 超容差即判「判定不可信」显式失效，而非静默套用；已知代价：`1924x1247`（DWM 扩展边框）
 *   与 `1915x1244`（GDI `capture_image()`）不再放行，二者均只出自**已弃用**采集路径
 *   （见 `src-tauri/src/lib.rs` 的 `capture_window` 文档），会转为提示用户按当前分辨率标定。
 */
export const CALIB_GEOMETRY_TOLERANCE = 0.02;

/** 截图分辨率 → 最近已知标定档的几何匹配结果。 */
export interface CalibGeometryMatch {
  /** 最近档位（按两维最大相对偏差取最小）；`CALIB_FILES` 命中时为该档自身。 */
  entry: { w: number; h: number; file: string; family: string } | null;
  /** 两维最大相对偏差（0 = 精确命中；无候选 = Infinity）。 */
  deviation: number;
  /** 是否可信（`deviation <= CALIB_GEOMETRY_TOLERANCE`）。 */
  trusted: boolean;
  /**
   * 同宽高比最近档（比率差 ≤ 0.5%）。regions 本就是比率定义，理论上同家族档可迁移
   * （DPI 缩放档如 1536x864 ← 1920x1080）；当前 2% 绝对几何闸**刻意不放行**（2026-09-16
   * 防错档误判），本字段只作可观测性——真实 DPI 机器验证迁移无损后，再评估放开。
   */
  aspectEntry: { w: number; h: number; file: string; family: string } | null;
}

/**
 * 该区域表文件能否用于当前截图尺寸（纯函数；`loadCaptureRegions` 的唯一放行判据）。
 *
 * 三条放行路径：
 * 1. **文件名自洽**：`(${natW}x${natH})` —— 该档就是当前分辨率（含用户 override 自标定档）；
 * 2. **近档容差**：`match.trusted`（两维最大偏差 ≤2%，仅覆盖取整/DPI 边界）；
 * 3. **同宽高比迁移**（2026-11-15 新增）：区域表是**比例**定义，同 aspect 下像素尺寸无关。
 *    实机依据（局16）：用户以 **640×480 客户区**（4:3 小窗，真实分辨率）游玩，表里只有
 *    1280×960 / 2048×1536；旧实现直接硬失败 ⇒ 视觉链整局 dead（横幅/对拍/视觉证据全无）。
 *    迁移只允许 `match.aspectEntry`（比率差 ≤0.5%）那一份，不同 aspect 一律不放行——
 *    这正是 09-16「邻域误读」那批帧（1566×2079 / 1284×1027 等）没有命中 aspect 的情形。
 */
export function regionFileAllowed(
  natW: number,
  natH: number,
  fname: string,
  match: CalibGeometryMatch = matchCalibGeometry(natW, natH),
): boolean {
  if (fname.includes(`(${natW}x${natH})`)) return true;
  if (match.trusted) return true;
  return !!(match.aspectEntry && match.aspectEntry.file === fname);
}

/** 判定截图分辨率与标定档位的几何一致性（纯函数）。
 *
 * 用途：`loadCaptureRegions` / 扫描页档位加载在套用比例前校验「这份比例是否出自
 * 与当前截图同量级的档位」。修复背景：`candidateProfileFiles` 的近档兜底会静默套用
 * 不相符档位（游戏窗口改尺寸 / 切全屏 / 采集到非游戏窗口时），比例错位导致邻域文本
 * 被 OCR 读出并误判场景（2026-09-16 回放：21 帧异构几何中 8 帧误判 battle_7skills）。
 */
export function matchCalibGeometry(natW: number, natH: number): CalibGeometryMatch {
  if (!natW || !natH) {
    return { entry: null, deviation: Infinity, trusted: false, aspectEntry: null };
  }
  let entry: CalibGeometryMatch['entry'] = null;
  let deviation = Infinity;
  let aspectEntry: CalibGeometryMatch['entry'] = null;
  let aspectDelta = Infinity;
  const ratio = natW / natH;
  for (const f of CALIB_FILES) {
    const dev = Math.max(Math.abs(f.w - natW) / natW, Math.abs(f.h - natH) / natH);
    if (dev < deviation) {
      deviation = dev;
      entry = f;
    }
    const delta = Math.abs(f.w / f.h - ratio) / ratio;
    if (delta < aspectDelta) {
      aspectDelta = delta;
      aspectEntry = delta <= 0.005 ? f : null;
    }
  }
  return { entry, deviation, trusted: deviation <= CALIB_GEOMETRY_TOLERANCE, aspectEntry };
}

/**
 * 标定几何失配错误（判定不可信；`Error` 子类供调用方与普通加载失败区分）。
 *
 * 字段随错误携带（`natW` / `natH` / `match`），调用方可自取参数按自身文案渠道重述
 * （如轮询链 `showBriefNote` 走 i18n 插值）；`message` 为兜底中文直显文案。
 */
export class CalibrationGeometryMismatchError extends Error {
  readonly natW: number;
  readonly natH: number;
  readonly match: CalibGeometryMatch;

  // 显式字段 + 构造内赋值（不用构造参数属性）：Node 原生 TS 类型擦除（strip-only）不支持
  // 构造参数属性，而本地回放/冒烟工具链直接以 node 加载本模块（会报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX）。
  constructor(natW: number, natH: number, match: CalibGeometryMatch) {
    super(
      `截图分辨率 ${natW}x${natH} 与标定档位不匹配` +
        `（最近档 ${match.entry?.file ?? '无'}，两维最大偏差 ${(match.deviation * 100).toFixed(1)}%` +
        `，容差 ${(CALIB_GEOMETRY_TOLERANCE * 100).toFixed(0)}%` +
        (match.aspectEntry ? `；同宽高比档 ${match.aspectEntry.file} 存在（比率迁移未启用，待实机验证）` : '') +
        `）：判定不可信，请在标定页按当前分辨率标定，或改用标定清单已收录的分辨率`,
    );
    this.name = 'CalibrationGeometryMismatchError';
    this.natW = natW;
    this.natH = natH;
    this.match = match;
  }
}

/** 各家族代表宽高比（对齐 Flutter `kFamilyTrueAspect`）。 */
export const FAMILY_TRUE_ASPECT: Record<string, number> = {
  'pc_1.33': 4 / 3,
  'pc_1.60': 1.6,
  'pc_1.77': 1360 / 768,
  'pc_1.78': 16 / 9,
  'pc_2.37': 64 / 27,
  'pc_2.39': 43 / 18,
  'mobile_2.17': 2340 / 1080,
  'mobile_2.33': 2670 / 1200,
};

/** 把宽高比吸附到最近家族（对齐 Flutter `snapFamily`，按平台前缀隔离）。 */
export function snapFamily(aspect: number, platform: 'pc' | 'mobile'): string | null {
  const prefix = `${platform}_`;
  let best: string | null = null;
  let bestDev = Infinity;
  for (const [key, value] of Object.entries(FAMILY_TRUE_ASPECT)) {
    if (!key.startsWith(prefix)) continue;
    const dev = Math.abs(aspect - value) / value;
    if (dev < bestDev) {
      bestDev = dev;
      best = key;
    }
  }
  return best;
}

/**
 * 由截图分辨率判定标定平台，对齐 Flutter `platformFromScreenshotSize`。
 * - 先按分辨率精确命中 `CALIB_FILES`：命中 mobile 档位 → 'mobile'，命中 pc 档位 → 'pc'；
 * - 未命中（非已知档位分辨率）→ 回退当前运行平台（Desktop 面向 Windows，固定 'pc'）。
 * 修复背景：曾在 Windows 上标手机截图（如 2340x1080）被粗粒度宽高比启发式误判为 pc，
 * 只吸附 PC 家族、读不到 regions_mobile_*.json —— 与参考端 2026-08-22 修复对齐。
 */
export function platformFromScreenshotSize(natW: number, natH: number): 'pc' | 'mobile' {
  if (natW && natH) {
    const exact = CALIB_FILES.find((f) => f.w === natW && f.h === natH);
    if (exact) return exact.family.startsWith('mobile') ? 'mobile' : 'pc';
  }
  return 'pc';
}

/** 由分辨率解析家族档位标签（用于截图信息横幅「档位」）。 */
export function resolveFamilyLabel(natW: number, natH: number): string {
  if (!natW || !natH) return '-';
  const exact = CALIB_FILES.find((f) => f.w === natW && f.h === natH);
  if (exact) return exact.family;
  const aspect = natW / natH;
  const platform = platformFromScreenshotSize(natW, natH);
  return snapFamily(aspect, platform) ?? '未知';
}

/**
 * 推导「宽高比档位键」，用于判断切换截图时是否保持当前内存编辑（对齐 Flutter `AspectRatioBucket`）。
 * - 命中已知家族 → 返回家族名（如 `mobile_2.33`），同家族不同分辨率视为同档位（保留编辑）
 * - 命中未知家族（吸附失败）→ 返回 `custom:<文件名>`，按分辨率唯一化，避免跨分辨率误用配置
 */
export function familyKeyFor(natW: number, natH: number): string {
  if (!natW || !natH) return 'custom:none';
  const exact = CALIB_FILES.find((f) => f.w === natW && f.h === natH);
  if (exact) return exact.family;
  const aspect = natW / natH;
  const platform = platformFromScreenshotSize(natW, natH);
  const family = snapFamily(aspect, platform);
  if (family) return family;
  return `custom:${suggestRegionsFilename(natW, natH)}`;
}

/**
 * 由分辨率推导建议标定文件名。
 * - 精确命中已知档位 → 返回该文件名（供覆盖现有标定）
 * - 否则按平台吸附家族 → 生成 `regions_<family_下划线>(<W>x<H>).json`
 * - 家族未知（如手机长宽比不在表内）→ 回退 `regions_<平台>_<宽高比下划线>(<W>x<H>).json`
 */
export function suggestRegionsFilename(natW: number, natH: number): string {
  if (!natW || !natH) return 'regions_new.json';
  const exact = CALIB_FILES.find((f) => f.w === natW && f.h === natH);
  if (exact) return exact.file;
  const aspect = natW / natH;
  const platform = platformFromScreenshotSize(natW, natH);
  const family = snapFamily(aspect, platform);
  const aspectLabel = (() => {
    const r = aspect.toFixed(2).replace('.', '_');
    return r.endsWith('_') ? r.slice(0, -1) : r;
  })();
  const familyLabel = family ? family.replace('.', '_') : `${platform}_${aspectLabel}`;
  return `regions_${familyLabel}(${natW}x${natH}).json`;
}
