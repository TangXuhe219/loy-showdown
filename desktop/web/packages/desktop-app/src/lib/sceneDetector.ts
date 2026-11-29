/**
 * 场景自动识别器（W34/6F-2，对齐参考端 scene_detector.dart / ADR-0023；W51/9A-2 结算探针）。
 *
 * 判别信号（OCR 互斥，不依赖头像模板匹配——避免每次截图的高成本全量匹配）：
 * 0. **首发锚点**（2026-09-17 新增）：底部「确认首发」按钮区域 OCR 出该文本 → lineup_selection，
 *    优先级最高（见下方「判据次序」依据）。
 * 1. **双方精灵名同时命中**（`ally_pet_name` + `enemy_pet_name`）→ 对战家族；再测
 *    `battle7_skill_5_name`（仅 7 技能标定存在）区分 battle / battle_7skills。
 *    2026-10-28：命中 ≠ 区域有字——两侧须**像名字**（≥2 字、无数字/ASCII）且图鉴闭集就绪时
 *    至少一侧是**已知精灵名**（见 `isBattlePetNameSignal`；实锤 `敌=三` 根因）。
 * 2. `skill_1_name` 区域有文字 → 对战家族（旧判据，保留为补充信号）。
 * 3. `skill_1_name` 无文字但 `battle7_skill_1_name` 有文字 → battle_7skills
 *    （4/7 技能技能栏布局错位时的兜底通道）。
 * 4. **结算图标** `battle_result_aux_1` 采样出感叹号（高饱和暖色）且**有对局上下文** →
 *    battle_result（2026-09-18 判据单条件化，与 Rust 核心同源，见下方「判据次序」依据）。
 * 5. **均无信号 → `unknown`**（2026-09-18 修订，对齐 Rust `SceneType::Unknown`，见下方依据），
 *    并顺带探针 `left/right_player_name`（玩家名是独立探针，不依赖场景判定）。
 *
 * ⚠️ 判据次序与主信号选取依据（2026-09-16 实机一局实测，勿凭直觉改回）：
 * - **首发锚点必须置于判据①之前**（2026-09-17 用户实测）：首发选择界面同样能 OCR 出双方
 *   精灵名（判据①在首发帧同时成立）⇒ 点球/热键后首发帧被判 battle，走战场链把「识别中」
 *   首发面板收起并推战斗镜像（症状：点球即冒战斗窗、首发面板仅存活约 1s）。Android
 *   `scene_detector.rs` 同款处理：`确认首发` 关键词判据优先级高于「60级」对战判据。
 * - `skill_1_name` **不可作对战主判据**：技能名标签仅在我方回合的技能选择阶段显示，
 *   动画/敌方回合为空白。实测真对战帧双方精灵名与 HP 全部命中、`skill_1_name` 为空 ⇒
 *   仅凭技能名判分会整局漏判对战（症状：`turns` 恒 0、无「回合边界」日志）。
 * - `winner_player_name` **不触发结算**（2026-09-18 修订，对齐 Rust 核心）：该区域在**对局中会被
 *   顶部对局 UI 文本污染**（实测首发读出 `ooor`、对战帧读出 `#0`），非空即判曾导致**对战帧被
 *   截胡成 battle_result** ⇒ `settleBattle` ⇒ `running=false; poller.stop()` ⇒ 球中途自行退出
 *   对局（2026-09-18 用户实测「对局到一半悬浮球自动退出了对局」）。Rust 核心已同因弃用该判据。
 *   本文件随之把 winner 降为**仅提供胜利方名字**（结算胜负匹配数据源）。
 * - **结算判据单条件化**（2026-09-18 用户裁定，与 Rust 核心同源）：旧判据 `battle_result_aux_2`
 *   「我方战况」标题**不可靠**——游戏有时并不显示该元素 ⇒ 退出判定（标定区域保留采集，
 *   本文件不再探针）。**唯一判据 = `battle_result_aux_1` 感叹号图标**（高饱和暖色，
 *   经 Tauri `sample_region_color` 采样判定；算法与 Android
 *   `RegionConfigLoader.matchAux1Icon` 逐条同源）。
 * - 图标是暖色图形、**可能被暖色动画误触发** ⇒ 必须在对局上下文内采信
 *   （`hasBattleContext`，对应 Rust `is_result_screen` 的 `in_battle` 门禁）。
 * - 结算判据必须置于对战家族判据**之后**。
 * - **无信号必须回 `unknown`，禁止回退 lineup_selection（2026-09-18 用户实测复盘）**：
 *   旧口径把「全无文字」一律当首发（0.6）⇒ 任意未识别帧（含对局结算/入场过渡帧）都被判首发，
 *   连续 3 帧经 `SceneVoter` 凑满阈值即稳定输出 `lineup_selection` ⇒ 自动链反复弹首发面板，
 *   且此时**已过首发窗口期**，12 槽头像匹配全为低置信误猜（实测左 6 槽全猜「圣水守护」0.64）
 *   ⇒ 用户看到「又弹一次首发面板，精灵全错」。Rust `scene_detector.rs` 同语义：三判据全不命中
 *   即 `SceneType::Unknown`，**不存在「回退首发」**（L1-012 跨端同源）。
 *   `unknown` 在会话层是安全 no-op（`AssistantBattleSession.onSceneDetected` 无该分支），
 *   不会打断在飞对局。
 * OCR 失败/无路径不阻断：视为无文字（best-effort），误判可经调试卡排查。
 * 注意：PC 标定档已播种 winner/player_name/random_mark/alive_indicator 等 44 个语义键，
 * 其中本文件探针的 9 个键（ally/enemy_pet_name、skill_1_name、battle7_skill_1/5_name、
 * winner_player_name、battle_result_aux_1、left/right_player_name）**经 2026-09-16 实测
 * ratio 全非零 = 已标定**（`battle_result_aux_1` 全区 PC 档非零，2026-09-18 核实；
 * 该键走颜色采样、非 OCR）；
 * 其余未标定键（如 ally_pet_alive_indicator）仍为**零面积占位**（top/left/width/height = 0）。
 * `probe` 对零面积占位直接返回 null（视同「区域未标定」）⇒ 未标定键安全失效、回退既有出口，
 * 不会因占位框命中而假阳性；用户标定某一档后，该档探针立即生效。
 *
 * 分层：lib 识别产出层，无 UI/Riverpod 依赖；纯函数可单测部分见 battleFieldRecognition.ts。
 */
import { invoke } from '@tauri-apps/api/core';
import { parseOcrText, regionAbsRect } from './recognitionPreview';
import type { RegionDefinition, RegionScene } from './regionCalibration';
import { isBattlePetNameSignal } from './visionNameGate';

/** 场景识别结果（scene + 置信度 + 调试备注 + 探针文本；对齐参考端 SceneDetection 扩展）。 */
export interface SceneDetection {
  /**
   * 识别到的场景；`'unknown'` = 三判据全不命中（对齐 Rust `SceneType::Unknown`，2026-09-18）。
   *
   * 仅**加宽识别结果类型**，不动 `regionCalibration.RegionScene`（标定资产枚举，加 `unknown`
   * 会让标定页多出无意义页签）；跨端契约层 value 域本含 `unknown`（见
   * [desktopSceneToSessionScene] 与 Rust `SceneType`），故此为纯对齐、非新增语义。
   * `'vs_intro'`（批1 2026-09-22）= VS 出场页鉴别（蓝橙对角分割、双方立绘+玩家名，
   * 被首发锚点误命中的前置排除出口）——消费层面与 unknown 同为 no-op
   * （`desktopSceneToSessionScene` 幂等透传，会话层无该分支）。
   */
  scene: RegionScene | 'unknown' | 'vs_intro';
  /** 0.0-1.0（参考端口径：首发锚点/技能栏/结算命中 0.9；无信号 unknown 不带置信度语义）。 */
  confidence: number;
  /** 调试备注（误判排查用，如 OCR 失败原因）。 */
  note?: string;
  /** 本帧探针区域 OCR 文本（winner_player_name / left_player_name / right_player_name；
   * W51 结算胜负匹配与玩家名数据源；区域未标定/OCR 失败的键不出现）。 */
  texts: Record<string, string>;
}

/** 结算胜负匹配候选区域（结算界面胜利方名字；**仅提供名字，不触发结算**，见文件头依据）。 */
const WINNER_REGION_ID = 'winner_player_name';
/**
 * 结算图标区域（**结算唯一判据**，2026-09-18 单条件化）：`battle_result_aux_1` 感叹号图标。
 *
 * 判定通道是**颜色采样**而非 OCR（见 Tauri `sample_region_color`，算法与 Android
 * `RegionConfigLoader.matchAux1Icon` 逐条同源）。旧判据 `battle_result_aux_2`「我方战况」
 * 标题**不可靠**（游戏有时并不显示该元素），已退出判定（标定区域仍保留采集）。
 */
const RESULT_AUX1_REGION_ID = 'battle_result_aux_1';

/** aux_1 颜色采样结果（Tauri `sample_region_color` 返回体，Rust 侧 `rename_all = "camelCase"`）。 */
interface RegionColorSample {
  /** 是否判定感叹号图标在场（高饱和暖色像素占比 ≥ 阈值）。 */
  hit: boolean;
  /** 高饱和暖色像素占比（0..1，调试用）。 */
  ratio: number;
  /** 采样区平均 RGB（调色板校验用）。 */
  avg: [number, number, number];
  /** 采样区最大饱和度（max-min，0..255，调试用）。 */
  maxSat: number;
  /** 实际采样像素数（0 = 区域越界/空）。 */
  sampled: number;
}
/** 首发玩家名区域（left=我方 / right=敌方，结算胜负匹配对侧数据源）。 */
const PLAYER_NAME_REGION_IDS = ['left_player_name', 'right_player_name'] as const;
/**
 * 对战家族主信号：双方精灵名区域（对战全程常驻，不随回合归属/技能栏显隐变化）。
 * 两者必须**同时**命中才判对战——单侧命中不足以排除首发/结算等界面。
 */
const BATTLE_PET_NAME_IDS = ['ally_pet_name', 'enemy_pet_name'] as const;

/** 首发锚点区域（首发选择界面底部「确认首发」按钮；全区 PC/mobile 标定档 ratio 均非零）。 */
const STARTER_CONFIRM_REGION_ID = 'start_lineup_confirme';
/**
 * 首发锚点关键词（对齐 Android `scene_detector::STARTER_SELECT_KEYWORD = "确认首发"`）。
 *
 * 只认「首发 / 首發」这一区分度最高的词元：该区域本身就是「确认首发」按钮，取整串会在
 * OCR 只读出部分字形（如漏首字）时漏判，而「确认」过于通用（对战界面亦可能出现）。
 * 并列繁体形态而非引入第二套繁→简归一化：本文件无归一化依赖，仅做关键词枚举判定。
 */
const STARTER_ANCHOR_KEYWORDS = ['首发', '首發'] as const;

/** 去空白后判定是否含首发锚点关键词（OCR 常在字间插入空白，故先压缩空白再比对）。 */
function hasStarterAnchor(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  return STARTER_ANCHOR_KEYWORDS.some((kw) => compact.includes(kw));
}

// ── VS 出场页鉴别（批1 2026-09-22：场景误报根治） ──────────────────────

/** VS 页左右对角色块几何（非标定区域：画面固定比例 35% 宽 × 中带 50% 高）。 */
const VS_BLOCK = { topRatio: 0.25, widthRatio: 0.35, heightRatio: 0.5 } as const;
/**
 * 蓝块判定阈值：块平均 RGB 的 B−R ≥ 90（取证 full_786 左块 (26,131,169) B−R=+142；
 * 真首发页同位左块 B−R 仅 +49~+83，留 margin 分离——**首发页本身左右也是弱蓝橙对分**，
 * 单看「有分离」会把真首发页误杀，必须看分离强度）。
 */
const VS_BLUE_DELTA = 90;
/** 橙块判定阈值：块平均 RGB 的 R−B ≥ 130（取证 VS 右块 (193,91,14) R−B=+179；首发页右块 +111~+120）。 */
const VS_ORANGE_DELTA = 130;

/**
 * VS 出场页判定：左右大块**强**蓝橙分离（任一方向：左蓝右橙或镜像）⇒ true。
 *
 * 现象（批1 根治）：VS 页（蓝橙对角分割、双方立绘+玩家名）上首发锚点区域被 OCR 误读出
 * 「首发」⇒ 判 lineup_selection ⇒ 自动链在 VS 演出期弹首发面板、12 槽头像全低置信误猜。
 * 取证帧（tools/protocol/state/campaign_20260921_2120_live/_p1d/）：full_786.png（VS 页）
 * / starter_800.png（真首发）/ sel_832.png（过场）。
 * 安全失效：采样失败 / 采样区空（sampled=0）⇒ false（不排除，锚点判定照旧）。
 */
async function isVsIntroFrame(opts: {
  screenshotPath: string;
  natW: number;
  natH: number;
}): Promise<boolean> {
  const blockRect = (leftRatio: number) => ({
    x: Math.round(leftRatio * opts.natW),
    y: Math.round(VS_BLOCK.topRatio * opts.natH),
    width: Math.round(VS_BLOCK.widthRatio * opts.natW),
    height: Math.round(VS_BLOCK.heightRatio * opts.natH),
  });
  const [left, right] = await Promise.all([
    sampleRegionColor(opts.screenshotPath, blockRect(0)),
    sampleRegionColor(opts.screenshotPath, blockRect(0.65)),
  ]);
  if (!left || !right || left.sampled === 0 || right.sampled === 0) return false;
  const blue = (s: RegionColorSample): boolean => s.avg[2] - s.avg[0] >= VS_BLUE_DELTA;
  const orange = (s: RegionColorSample): boolean => s.avg[0] - s.avg[2] >= VS_ORANGE_DELTA;
  return (blue(left) && orange(right)) || (orange(left) && blue(right));
}

/**
 * 采样某区域颜色并返回 full 结果（Tauri `sample_region_color`）。
 *
 * `null` = 区域未标定 / 零面积占位 / 采样失败（视为无信号，与 [detectScene] 内 OCR 探针同口径）；
 * 返回值为采样体，判定取 `hit`（vivid 占比 ≥ 阈值）。区域越界由 Tauri 侧静默返 `hit: false`。
 */
async function sampleRegionColor(
  screenshotPath: string,
  rect: { x: number; y: number; width: number; height: number },
): Promise<RegionColorSample | null> {
  try {
    return await invoke<RegionColorSample>('sample_region_color', {
      path: screenshotPath,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  } catch {
    return null;
  }
}

/** 判定截图所属界面场景（best-effort；区域缺失/OCR 失败视为无信号 → `unknown`，不抛错）。 */
export async function detectScene(opts: {
  screenshotPath: string;
  /** 全场景区域定义（含 battle / battle_7skills / battle_result；由 RegionConfig.regions 摊平而来）。 */
  regions: RegionDefinition[];
  natW: number;
  natH: number;
  /**
   * 是否已在对局上下文（自动跟局链路传「会话 phase = battle/result」）。
   *
   * `false` 时跳过结算探针（连 OCR 都不发起）：结算判据只在「确实在打这一局」时才有意义，
   * 无对局上下文时即便命中也会把非对局帧改判成 battle_result，导致首发识别被跳过、
   * 对局永不推进。省略（手动单帧扫描等场景）= 采信，保持既有手动链路语义不变。
   */
  hasBattleContext?: boolean;
}): Promise<SceneDetection> {
  const empty: string[] = [];
  const texts: Record<string, string> = {};
  /** OCR 区域并返回去空白文本（区域缺失/零面积占位/OCR 失败 → null 并记调试备注）。 */
  const probe = async (regionId: string): Promise<string | null> => {
    const region = opts.regions.find((r) => r.id === regionId);
    if (!region) {
      empty.push(`${regionId}(区域未标定)`);
      return null;
    }
    // 零面积 = 已播种但用户尚未标定的占位框（见 assets/config 的 seed-placeholder）。
    // 直接视同「区域未标定」返回 null：既不发起 1×1 像素的无意义 OCR 调用，
    // 也避免占位框命中后让 hasText/结算探针误判为「有信号」。
    if (region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) {
      empty.push(`${regionId}(区域未标定:零面积占位)`);
      return null;
    }
    try {
      const rect = regionAbsRect(region, opts.natW, opts.natH);
      const raw = await invoke<string>('ocr_region', {
        path: opts.screenshotPath,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
      const text = parseOcrText(raw).trim();
      // 空文本必须返回 null（而非 ''）：hasText 与结算探针均以 null 判定「无信号」，
      // 返回 '' 会让 `!== null` 恒真 → 技能栏/结算判定全部假阳性。
      if (text.length === 0) return null;
      texts[regionId] = text;
      return text;
    } catch (e) {
      empty.push(`${regionId}(${String(e)})`);
      return null;
    }
  };
  const hasText = async (regionId: string): Promise<boolean> => (await probe(regionId)) !== null;
  /**
   * 颜色采样结算图标区域（aux_1 感叹号）并判定是否在场——**结算唯一判据**。
   *
   * 与 [probe] 同款前置校验：区域缺失 / 零面积占位（已播种未标定）→ `null`，不发起无意义采样。
   * `null` = 无信号（未标定/采样失败/采样区越界），`true` = 命中图标，`false` = 区域有效但无图标。
   */
  const hasAux1Icon = async (regionId: string): Promise<boolean | null> => {
    const region = opts.regions.find((r) => r.id === regionId);
    if (!region) {
      empty.push(`${regionId}(区域未标定)`);
      return null;
    }
    if (region.ratio.width_ratio <= 0 || region.ratio.height_ratio <= 0) {
      empty.push(`${regionId}(区域未标定:零面积占位)`);
      return null;
    }
    const sample = await sampleRegionColor(
      opts.screenshotPath,
      regionAbsRect(region, opts.natW, opts.natH),
    );
    if (sample === null) {
      empty.push(`${regionId}(颜色采样失败)`);
      return null;
    }
    if (sample.sampled === 0) {
      empty.push(`${regionId}(采样区越界/空)`);
      return null;
    }
    return sample.hit;
  };

  // ⓪ 首发锚点（2026-09-17 新增，优先级最高）：底部「确认首发」按钮命中 → 首发选择界面。
  //    必须置于对战家族判据之前——首发界面同样能 OCR 出双方精灵名（判据①同时成立），
  //    否则点球/热键后首发帧被判 battle，首发面板被战斗镜像抢占（见文件头 2026-09-17 依据）。
  //    区域缺失/零面积占位/OCR 失败 → probe 返 null → 安全失效，不改变其他档既有出口。
  //    批1 前置排除（2026-09-22）：VS 出场页强蓝橙分离 ⇒ vs_intro（unknown 家族 no-op），
  //    防演出期误弹首发面板（见 [isVsIntroFrame] 取证依据；仅锚点命中帧 +2 次颜色采样）。
  const starterAnchor = await probe(STARTER_CONFIRM_REGION_ID);
  if (starterAnchor !== null && hasStarterAnchor(starterAnchor)) {
    if (await isVsIntroFrame(opts)) {
      return { scene: 'vs_intro', confidence: 0.9, texts };
    }
    return { scene: 'lineup_selection', confidence: 0.9, texts };
  }
  // ① 对战家族主信号：双方精灵名同时命中（对战全程常驻，最可靠）。
  //    技能名标签仅我方回合可见，曾致整局漏判对战（见文件头 2026-09-16 依据）。
  //    2026-10-28（实锤 v1.0.25 报错 `敌=三`）：**「区域有字」≠「是精灵名」**——无会话
  //    密钥时会话结束后的任意界面（设置页等）也能在这两块框里留下 UI 文本（左「画面」右「三」），
  //    旧判据因此把非对战画面判成 battle，进而把裸 OCR 字当精灵名推上浮窗。现在要求文本
  //    **落进图鉴名闭集**（至少一侧命中）且两侧都像名字（≥2 字、无数字/ASCII），闭集未就绪
  //    时退回结构判据（不误杀真名字，也不放行单字噪声）。
  const petNames: Array<string | null> = [];
  for (const id of BATTLE_PET_NAME_IDS) {
    petNames.push(await probe(id));
  }
  if (petNames.every((t) => t !== null) && isBattlePetNameSignal(petNames as string[])) {
    const is7Skills = await hasText('battle7_skill_5_name');
    return { scene: is7Skills ? 'battle_7skills' : 'battle', confidence: 0.9, texts };
  }
  // ② 技能栏互斥信号 → 对战家族（补充判据：技能栏常驻的客户端即使精灵名区域未标定也命中）。
  if (await hasText('skill_1_name')) {
    const is7Skills = await hasText('battle7_skill_5_name');
    return { scene: is7Skills ? 'battle_7skills' : 'battle', confidence: 0.9, texts };
  }
  if (await hasText('battle7_skill_1_name')) {
    return { scene: 'battle_7skills', confidence: 0.9, texts };
  }
  // ③ 结算探针（W51/9A-2；2026-09-18 判据单条件化，对齐 Rust 核心）：**唯一判据 = `battle_result_aux_1`
  //    感叹号图标**（颜色采样，见 [hasAux1Icon] / Tauri `sample_region_color`）。旧判据
  //    `battle_result_aux_2`「我方战况」标题不可靠（游戏有时并不显示）已退出判定；winner 区域
  //    **不触发**结算（对局中被顶部对局 UI 文本污染，非空即判会把对战帧截胡成 battle_result →
  //    settleBattle → poller.stop() → 球中途自退，见文件头依据），仅在此处补探一次供结算胜负
  //    匹配取名（texts.winner_player_name）。门禁：无对局上下文时不采信（图标为暖色图形，
  //    可能被暖色动画误触发）；手动单帧扫描省略入参 = 采信，语义不变。
  if (opts.hasBattleContext !== false) {
    const aux1Hit = await hasAux1Icon(RESULT_AUX1_REGION_ID);
    if (aux1Hit === true) {
      await probe(WINNER_REGION_ID);
      return { scene: 'battle_result', confidence: 0.9, texts };
    }
  }
  // ④ 无信号 → unknown（对齐 Rust `SceneType::Unknown`；**禁止回退首发**，见文件头 2026-09-18 依据）。
  //    顺带探针双方玩家名：玩家名是**独立探针**（不依赖场景判定，见 assistantAutoPoller.probePlayerNames
  //    的 fix-probe 说明），此处探针仅作 texts 补充，缺信号不影响场景结论。
  for (const id of PLAYER_NAME_REGION_IDS) {
    await probe(id);
  }
  return {
    scene: 'unknown',
    confidence: 0,
    texts,
    note: empty.length > 0 ? `场景探针 OCR 缺信号（${empty.join('；')}）` : undefined,
  };
}
