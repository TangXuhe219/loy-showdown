/**
 * battle-core WASM 桥接（Rust Core 战斗引擎 WASM 通道）
 *
 * 封装 core/wasm crate（wasm-bindgen）的 battle 会话导出，接口契约与
 * core/ffi battle_session（UniFFI → Kotlin）完全一致，三端共用同一引擎。
 *
 * 会话模式（复用 FFI 设计）：
 * - Rust 侧持有 BattleState 会话（OnceLock<Mutex<Option<SessionState>>>）
 * - 前端提交简化战斗快照 JSON（双方精灵/技能/六维）→ battleStart 组装状态
 * - 逐回合提交动作 JSON → battleStep（AI 决策）或 battleStepBoth（手动互搏）
 * - 返回回合结果 JSON：{ turn, sides, winner, log, finished }
 *
 * 动作 JSON 契约（与 FFI battle_action_to_json 对称）：
 * - {"type":"use_skill","skill_index":0,"use_resonance":false}
 * - {"type":"switch_pet","pet_index":1,"use_resonance":false}
 * - {"type":"resonance_only"}
 * - {"type":"wait"}（眩晕时的空动作：0 能耗、无效果）
 *
 * 双兜底：WASM 未就绪/加载失败时抛错，由调用页降级（空态或 TS 模拟），不阻塞 UI。
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-012（WASM 边界隔离）、L1-015（轻量 JSON 传参）
 */
import { getCachedWasmModule, loadWasmModule } from './loader';
import type { LoadCallbacks } from './loader';
import type { TruthOrigin } from '../lib/truthOrigin';
import { loadBundledPriorJson } from '../core/bundledPrior';
import { advisorNetUrl, opponentNetUrl } from './assetPaths';
import { loadNetBytes } from './netBytes';

// ── WASM 导出函数签名（与 core/wasm/src/lib.rs 对齐） ──
interface BattleWasmExports {
  battle_start?: (snapJson: string, aiGrade: string, ghostJson?: string) => unknown;
  /** 免会话 1v1 伤害预览（对位分析；引擎全通道含特性，审计 P1 收敛） */
  battle_preview_damage_between?: (snapJson: string) => string;
  /** 听桥/硬门反击伤害预览（防御技能应对成功后的独立伤害；2026-10-19） */
  battle_preview_counter_damage?: (sideIdx: number, power: number) => string;
  /** E1（ADR-206 D6）：假设技能三场景预览（normal/after_defense[]/counter）。 */
  battle_preview_skill_variants?: (
    attackerSide: number,
    skillJson: string,
    defenseCandidatesJson: string,
  ) => string;
  /** E2（ADR-206 D6）：敌方候选技能威胁排序（threat 降序）。 */
  battle_rank_enemy_skill_candidates?: (sideIdx: number, candidatesJson: string) => string;
  /** E8（ADR-206 D3/D8）：速度线数据（理论区间 + 信念收窄） */
  battle_speed_line?: (sideIdx: number) => string;
  /** E4（ADR-206 D4）：敌方动作价值表（我方视角胜率 + 最优应对） */
  battle_enemy_action_values?: () => string;
  /** ADR-107：KO 回合数（含聚能补偿；roco-sandbox MIT 移植；null = 无法 KO） */
  ko_turns_with_focus?: (bestDamage: number, defenderHp: number, energyCost: number) => number | null;
  /** V53：协议真值注入引擎会话（core/wasm lib.rs:2209；名单/HP/阵亡/出战名） */
  battle_apply_protocol_truth?: (payloadJson: string) => string;
  /** ADR-094：回合状态机——动作上报（去重通过后；不产生决策） */
  round_assembly_action?: (json: string) => string;
  /** ADR-094：回合状态机——轮询（返回 decisions+state；TS 执行器按序机械执行） */
  round_assembly_poll?: (json: string) => string;
  /** ADR-094：回合状态机——边界判定（TS poll ⑤ 位置，动作推入之前） */
  round_assembly_boundary?: (json: string) => string;
  /** ADR-094：回合状态机——只读快照（归属层收敛判据/诊断） */
  round_assembly_state?: () => string;
  /** ADR-094：回合状态机——跨局重置（挂 applyGameBoundaryCommon 漏斗链） */
  round_assembly_reset?: () => string;
  battle_step?: (playerActionJson: string) => unknown;
  battle_step_both?: (side0ActionJson: string, side1ActionJson: string) => unknown;
  /** **ADR-306 W2**：引擎↔协议失同步对账（每回合收束点调用一次）。
   *  返回结论 JSON：`{level, reason, engineTurn, protocolRound, delta, healAttempts, degraded}`。 */
  battle_desync_observe?: (protocolRound: number, nowUsec: number) => string;
  /** **ADR-306 W2**：失同步守卫快照（含最近 16 条留痕；诊断/sessionTrace）。 */
  battle_desync_json?: () => string;
  /** ADR-179：AI 对手 MCTS 叶评估价值网（bytes 加载；仅 side 1 决策生效，玩家供建议不挂） */
  opponent_value_net_load_bytes?: (bytes: Uint8Array) => boolean;
  opponent_value_net_clear?: () => boolean;
  opponent_value_net_loaded?: () => boolean;
  /** ADR-179 A+B：军师两岗两网（均 observed 口径，红线合规）——格子岗 cell-net / 叶岗 student */
  advisor_cell_net_load_bytes?: (bytes: Uint8Array) => boolean;
  advisor_cell_net_clear?: () => boolean;
  advisor_cell_net_loaded?: () => boolean;
  advisor_leaf_net_load_bytes?: (bytes: Uint8Array) => boolean;
  advisor_leaf_net_clear?: () => boolean;
  advisor_leaf_net_loaded?: () => boolean;
  /** 2026-10-20（F-145）：回合准备（1.5–1.9：复活/变形/传动前特性/技能传动/伤害预计算）。 */
  battle_prepare_turn?: () => unknown;
  /** ADR-082：当前会话快照（truth 注入后刷新视图；无会话 → null/undefined） */
  battle_current_snapshot?: () => string | null | undefined;
  battle_resolve_switch?: (petIndex: number) => unknown;
  battle_resolve_skill_reselect?: (sideIdx: number, skillIndex: number) => unknown;
  battle_resolve_evolution?: (sideIdx: number, choice: number) => unknown;
  battle_end?: () => boolean;
  /** P0-6 对手建模：导入玩家行为历史（对齐 FFI load_experience_records） */
  load_experience_records?: (recordsJson: string) => boolean;
  /** P1-16：合并全局先验（decay_factor 冷启动口径 0.3） */
  merge_experience_records?: (recordsJson: string, decayFactor: number) => boolean;
  /** 对局结束导出本局新增记录（take 语义；空 = 无新增） */
  export_experience_records?: () => string;
  is_choice_skill?: (skillName: string) => boolean;
  /** 会话W（2026-09-08）：明/暗分支效果描述（null = 无实现/无描述，前端兜底） */
  get_choice_description?: (skillName: string, choice: string) => string | null | undefined;
  search_best_action?: (stateJson: string, sideIdx: number, aiGrade: string) => unknown;
  /** P1-15：基于当前会话状态搜索（保留运行时能量/HP 全量，非快照重播种） */
  search_best_action_on_session?: (sideIdx: number, aiGrade: string) => unknown;
  /** 军师：当前会话各动作统计（{action,visits,win_rate}[] JSON 字符串；无可用搜索时空串） */
  search_action_stats_on_session?: (sideIdx: number, aiGrade: string) => string;
  /** M4 军师「博弈倾向」：本局敌手模型汇总 JSON 字符串（无会话/未观测 → 空串） */
  battle_enemy_model_summary?: () => string;
  /** M4 军师「敌方预测」：敌侧 MCTS Top-3 动作+威胁+置信 JSON 字符串（无可用 → 空串） */
  battle_enemy_prediction_summary?: (aiGrade: string) => string;
  /** M2 2-2（ADR-044）：会话态 AI 军师五区块 JSON（与 FFI session_advice 同名同义；无会话/已分胜负 → null） */
  session_advice?: () => string | null | undefined;
  /** ADR-460 D3（P2-2a 读操作）：`session_advice` 只读当前作业的装配（里程碑缓存）；
   *  搜索推进经下面的作业对由宿主切片驱动。返回 `{job_id, stop_payload}` JSON 字符串。 */
  advisor_job_start?: () => string;
  /** 推进作业；返回进度 JSON 或 null（作业不存在）。 */
  advisor_job_step?: (jobId: number, maxIters: number) => string | null | undefined;
  /** 置位停止令牌（装配转 finished）。 */
  advisor_job_stop?: (jobId: number) => boolean;
  /** 丢弃作业、释放树内存。 */
  advisor_job_drop?: (jobId: number) => boolean;
  /** ADR-347 构建标记（P2-2b Worker 握手比对用；旧产物缺席 ⇒ 门面返回 null）。 */
  build_canary?: () => string;
  /** ADR-460 P2：导出当前决策点无损快照（postcard 字节；无会话/不可搜索 ⇒ null）。 */
  advisor_session_snapshot_export?: () => Uint8Array | null | undefined;
  /** ADR-257 D3：本回合合法动作全集（与 FFI battle_legal_actions_json 同名同义；无会话 → "[]"） */
  battle_legal_actions_json?: (sideIdx: number) => string;
  /** 监督台 C 段：引擎场面字段状态 JSON（weather/freeze/energy/marks；无会话 → null） */
  battle_read_field_state?: () => string | null | undefined;
  /** ADR-452 D10：无状态先手规则查询（天气键 → normal/reversed/unknown；不依赖会话） */
  battle_rule_first_move?: (weatherKey: string) => string;
  /** ADR-264 D3：契约指纹（FFI/WASM 同源；旧产物无此导出 ⇒ undefined）。 */
  contract_hash?: () => string;
  /** ADR-141 / ADR-264 D4：安装先验包（`prior_bundle/v1`）；返回安装序号。 */
  install_prior_bundle?: (json: string) => number;
  /** ADR-141：当前先验包安装序号（0 = 未安装 / 旧产物无导出 ⇒ undefined）。 */
  prior_bundle_generation?: () => number;
  /** ADR-487：安装信念世界合法域（`belief_domain/v1`）；返回安装序号（旧产物无导出 ⇒ undefined）。 */
  install_belief_world_domain?: (json: string) => number;
  /** ADR-487：当前合法域安装序号（0 = 未安装）。 */
  belief_world_domain_generation?: () => number;
  /** ADR-487：设置军师信念多世界配置（`advisor_belief_config/v1` JSON）；返回配置序号。 */
  set_advisor_belief_config?: (json: string) => number;
  /** ADR-487：当前军师信念配置 JSON（诊断用）。 */
  advisor_belief_config_json?: () => string;
  /** 2026-10-19：回合末毒伤 → 毒层反推探针（引擎公式；无会话 → null） */
  battle_poison_probe?: (side: string, damage: number) => string | null | undefined;
  /** ADR-456：本回合末状态结算预览（只读；无会话/旧产物 → null） */
  battle_status_settlement?: (side: string, stacksJson?: string) => string | null | undefined;
  /** 2026-10-19：传动/号位面板探针（含替补；无会话 → null） */
  battle_skill_board?: (side: string, petIdx: number) => string | null | undefined;
  /** ADR-383：替补入场预估（只读克隆；无会话/旧产物 → undefined） */
  battle_bench_entry_preview?: (side: string, petIdx: number, assumeEvolution: boolean) => string;
  /** ADR-335（2026-11-10）：传动模拟单点（工具页用；无导出 → 由门面返回 null 显式降级） */
  battle_transmission_simulate?: (inputJson: string) => string;
  /** 2026-11-11：确认即变形（首领化）入口；旧产物缺导出 ⇒ 门面返回 false */
  battle_activate_evolution_power?: (sideIdx: number) => boolean;
  /** ADR-316 D3（2026-11-08）：受击威胁表（与 FFI `threat_ko_rows_json` 同名同义） */
  battle_threat_ko_rows?: (itemsJson: string, myHp?: number | null) => string;
  /** ADR-316 §7（2026-11-08）：防御候选解析单点（Rust `panel_content::resolve_defense_candidates`） */
  battle_resolve_defense_candidates?: (inputJson: string) => string;
  /** 监督台 D 段：人工修正写回（部分更新 JSON；返回新状态 JSON，失败 → Err） */
  battle_override_state?: (json: string) => string | undefined;
  /** ADR-071 S1：LLM 军师讲解上下文文档（advisor_context 同名；无会话 → Err/undefined） */
  advisor_context?: (input: unknown) => Record<string, unknown> | null | undefined;
  /** ADR-071 S3：深度决策校验/回落 + 偏好记录（deep_decision_validate 同名；无会话 → Err） */
  deep_decision_validate?: (
    llmOutput: string,
    enginePick: string | null | undefined,
    enemyConfigSource: string,
  ) => Record<string, unknown> | null | undefined;
  /** E-8：对局中原位补槽（G4 敌方替补增量补全 / 我方改错注入；与 FFI upsert_side_pet 同名同义） */
  upsert_side_pet?: (sideIdx: number, petIdx: number, petJson: string) => string | null | undefined;
  /** E-8：回写技能槽（与 FFI replace_runtime_skill 同名同义） */
  replace_runtime_skill?: (
    sideIdx: number,
    petIdx: number,
    slotIdx: number,
    skillJson: string,
  ) => string | null | undefined;
  /** 2026-11-01：**整面**写入携带技能面（与 FFI set_carried_skills 同名同义）——
   *  面级重建，多余槽截断（图鉴学习面 / 进化追加尾巴不残留） */
  set_carried_skills?: (
    sideIdx: number,
    petIdx: number,
    skillsJson: string,
  ) => string | null | undefined;
  /** ADR-027：312 维特征编码（state_snapshot，base64 f64 LE） */
  encode_state_features?: (sideIdx: number) => string;
  /** 实战模式对位「截断模拟」：快照 JSON → 估算结果 JSON（失败抛错） */
  battle_simulate_matchup?: (snapJson: string) => string;
  /** 名字类 OCR 文本繁→简归一化（单一真相源 = Rust battle_ai::text_normalize） */
  normalize_trad_to_simp?: (text: string) => string;
  /** L1-018：初始生命格（命格）规则查询（唯一真源 battle-core；目标端禁止硬编码） */
  initial_lives?: () => number;
  /** ADR-404 D：奉献相关的技能 / 特性名单（唯一真源 battle-core 规则能力声明） */
  devotion_related_names?: () => unknown;
  /** ADR-404 G+H：「若该侧第 N 只精灵对对方第 M 只精灵使用这些技能」的预估（skillsJson = [SnapSkill]） */
  battle_preview_skills_against?: (
    side: string,
    attackerPetIdx: number,
    defenderPetIdx: number,
    skillsJson: string,
  ) => string;
  /** ADR-404 G+H：敌方愿力冲击「威胁最高」（全部属性取应对成功伤害最大者） */
  battle_preview_wish_threat?: (side: string, attackerPetIdx: number, defenderPetIdx: number) => string;
  /** ★ ADR-423 P0.5：薄预估（不依赖引擎会话；只读展示） */
  battle_quick_damage?: (json: string) => string;
  /**
   * 批1 呈现层闭环（2026-09-22）：会话伤害预览（与 FFI `preview_skill_damages_v2`
   * 同语义）——视角方当前出战逐技能打对侧当前的 damage + hp_percent（最可能）+
   * hp_percent_min/max（受击方配置未知时 Rust 全枚举聚合；**信念存在时消费信念两极**
   * ，ADR-097 P3）。无活动会话 → `[]`。
   */
  battle_preview_skill_damages?: (sideIdx: number) => string;
  /** ADR-457：逐技预览 v2（带回合末结算入参；新增星陨构成/所需层数字段）。 */
  battle_preview_skill_damages_v2?: (
    sideIdx: number,
    settlementDamage: number,
    starfallLayers: number,
  ) => string;
  /**
   * ADR-097 P2：敌方配置信念观测事件（damage/totals/speed 三通道合一）。
   * 返回 `{ status, reason, belief }`；无活动会话 → rejected/no session。
   */
  battle_observe_enemy_event?: (eventJson: string) => string;
  /**
   * ADR-097 P2：敌方配置信念读取（解集计数 + 逐维两极 + 对账计数）。
   * 无会话 / 无该精灵 → `{}`。
   */
  battle_enemy_belief_summary?: (sideIdx: number, petSlot: number) => string;
  /**
   * ADR-097 P2：敌方配置信念整体撤回（观测台账重放前置）——清空全部敌方信念
   * （解集+计数归零），会话其余状态不动。无会话 → false。
   */
  battle_reset_enemy_beliefs?: () => boolean;
  /**
   * ADR-514 D2：注入敌方培养预设（单解 seed）。严格校验失败时 wasm 抛错
   * （`Result<String, JsValue>`）；成功返回 `{"status":"seeded",...}`。
   */
  battle_seed_enemy_belief?: (
    side: number,
    petSlot: number,
    nature: string,
    ivHp: number,
    ivAttack: number,
    ivMagicAttack: number,
    ivDefense: number,
    ivMagicDefense: number,
    ivSpeed: number,
    source: string,
  ) => string;
  /**
   * ADR-351 P3 Batch A（2026-11-17）：面板呈现快照（`panel_snapshot/v2`，与 FFI
   * `panel_snapshot_json` 同名同义）。入参 = PanelInput 契约 JSON（camelCase，
   * v2 新增输入全部可选带默认）；出参 = PanelSnapshot JSON。解析失败 ⇒ `{"error":…}`
   * （调用端按快照缺席降级）。旧产物无此导出 ⇒ 门面返回 null。
   */
  battle_panel_snapshot?: (inputJson: string) => string;
}

// ── 状态快照类型（对应 Rust state_to_json 输出） ──

/** 技能视图（引擎快照导出）。 */
export interface BattleSkillView {
  name: string;
  power: number;
  type: string;
  category: string;
  priority: number;
  energy_cost: number;
  /** 有效能耗（引擎权威单点预览；旧 wasm 产物缺省 undefined → 消费方回退 energy_cost） */
  effective_cost?: number;
  /** 本回合是否可负担（ADR-294：有效总能耗 ≤ 剩余能量；旧产物缺省 undefined → 视为可用） */
  usable?: boolean;
  /** 本回合槽位变形来源（复写/取念/借用；null = 未变形） */
  morph_from?: string | null;
  /**
   * 明/暗分支集合（ADR-371：引擎按精灵实际特性两级判定——固有 + 特性授予——下发；
   * `["light","dark"]` 或空数组）。**弹明暗面板的唯一判据**（非空 ⇒ 弹），禁止再按
   * 技能名静态判定（`isChoiceSkill` 只覆盖固有，查不到「长久保存制法给聚能加暗分支」
   * 这类授予场景）。旧 wasm 产物缺省 undefined → 消费方回退 `is_choice_skill`。
   */
  choices?: string[];
  /** 明分支效果描述（随快照下发；无分支/无文案 = null） */
  light_description?: string | null;
  /** 暗分支效果描述（随快照下发；无分支/无文案 = null） */
  dark_description?: string | null;
  /** 固有或授予任一命中（ADR-371 语义升级；= choices 非空） */
  is_choice_skill?: boolean;
}

/** 六项实际属性（Rust WasmPetStats → JS）。 */
export interface BattlePetStats {
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

/** 状态效果视图（毒/灼烧/冰冻/寄生/眩晕/麻痹）。 */
export interface BattleStatusEffectView {
  type: string;
  stacks: number;
}

/** 增益/减益视图。key 为紧凑 snake_case 标识（见 Rust buff_key_to_str）。 */
export interface BattleBuffView {
  key: string;
  stacks: number;
  polarity: string;
  /**
   * 展示文本（「物攻+100%」「速度+50」等规范写法，2026-09-21 新增）：
   * 引擎换算（单一真相源），旧 wasm 产物缺省 undefined → UI 回退「key × 层数」。
   */
  display?: string;
}

/** 技能覆写视图（能耗/威力/连击等永久修正；会话W 2026-09-08 新导出）。 */
export interface BattleSkillOverrideView {
  cost_delta: number;
  power_delta: number;
  power_multiplier: number;
  hit_count_delta: number;
  counter_cost_delta: number;
  timed_cost_delta: number;
  duration: number | null;
}

/** 印记视图（正面/负面）。 */
export interface BattleMarkView {
  type: string;
  stacks: number;
}

/**
 * 愿力冲击（决策期技能面，2026-10-31 加法字段）。
 *
 * 引擎 `boundary-common/state_json` 的**可选键** `wish_strike`（仅当前出战精灵、
 * 仅「共鸣愿力强化 + 系别血脉」时下发）：它是「技能＋共鸣」形态的决策期授予技，
 * **不在 `skills` 数组内**（既有技能行数契约不变）。`usable` = 共鸣次数未耗尽且
 * 不在冷却；false 时仍下发（展示「本回合不可用」，避免整行时有时无）。
 * 旧 wasm 产物无该键 ⇒ 消费方必须容忍 undefined。
 */
export interface BattleWishStrikeView {
  /** ADR-313 D1：行动面下标（= `runtime_skills_for_side` 末位；与伤害预览同索引空间）。
   *  旧 wasm 产物无该键 ⇒ 消费方按名匹配兜底。 */
  index?: number;
  name: string;
  type: string;
  power: number;
  category: string;
  energy_cost: number;
  usable: boolean;
}

/** 单只精灵运行时快照。 */
export interface BattlePetView {
  instance_id: number;
  name: string;
  /**
   * 协议实例锚（ADR-178，wasm 会话注入；旧 wasm 产物缺省 undefined）：
   * 0x1316/0x131a creature `f1` = 0x132c roster `entity` 同空间。镜像写路径
   * （技能池回写/带入回写/出战分叉闸）按它精确定位宠物；无锚（中盘启动未回填）
   * 回落全等名字键（唯一命中才写，DBT-PROTO-019）。
   */
  entityId?: number | null;
  types: string[];
  /** 静态/配置等级（快照级；战斗内不变）。 */
  level: number;
  /**
   * **战斗内当前等级**（ADR-338 / ADR-340：协议 `state.f91` 或引擎三通道合成，钳 1..100）。
   * 降级精灵（冥古龙）逐档下移；等级≠基础等级时 UI 应显示它而不是 `level`。
   * 旧 wasm 产物缺省 undefined ⇒ 回退 `level`。
   */
  battleLevel?: number;
  /** 降级层数（恶龙的奢望；0 = 无降级）。可选，旧产物缺省。 */
  levelDownStacks?: number;
  trait_name: string | null;
  nature_name: string | null;
  /** ★ ADR-442：咕噜球引擎键（normal/advanced/king/insulated/…；null = 未配置/未知）。
   *  「契约的形状」速度项按球种取，速度线消费。旧产物缺省。 */
  ball_type?: string | null;
  hp: number;
  max_hp: number;
  energy: number;
  energy_cap: number;
  fainted: boolean;
  stats: BattlePetStats;
  /** 实战六维（含特性条件加成 + buff；ADR-294 面板投影；旧 wasm 产物缺省 undefined） */
  stats_effective?: BattlePetStats;
  status_effects: BattleStatusEffectView[];
  buffs: BattleBuffView[];
  /** 永久增益/减益（换人不清除；会话W 2026-09-08 新导出，旧 wasm 产物缺省 undefined） */
  permanent_buffs?: BattleBuffView[];
  permanent_debuffs?: BattleBuffView[];
  /** 技能覆写（键 = 技能名；会话W 2026-09-08 新导出，旧 wasm 产物缺省 undefined） */
  skill_overrides?: Record<string, BattleSkillOverrideView>;
  trait_buffs: Record<string, number>;
  /**
   * 特性增益展示文本（name → 「物攻+100%」等规范写法，2026-09-21 新增）：
   * 引擎按各特性每层倍率换算（数值单一真相源），未覆盖的键缺省 →
   * UI 回退「名称+层数」原始写法。旧 wasm 产物缺省 undefined（可选，向后兼容）。
   */
  trait_buff_labels?: Record<string, string>;
  is_leader_transformed: boolean;
  is_evolution_transformed: boolean;
  is_concealed: boolean;
  is_disguised: boolean;
  moe_stacks: number;
  priority_delta: number;
  skills: BattleSkillView[];
  /**
   * 当前号位顺序（ADR-335，2026-11-10 新增导出）：槽位 → `skills` 下标。
   * 空/缺省 = 引擎未初始化（按自然序）。技能槽显示必须按它排序，否则传动看不出来。
   */
  skill_slot_order?: number[];
  /** 技能冷却表（键 = 技能名；>0 = 本回合不可用）。引擎提交路径已硬拦截，
   * UI 据此灰显并提示（用户 2026-11-11「防御还能连续使用」——此前 UI 无消费方）。 */
  skill_cooldowns?: Record<string, number> | null;
  /** 血脉（2026-11-11，#2 进化之力门禁用）：`bloodline_element` = 'leader' 即首领血脉
   * （`lineup-code/src/tables.rs`：blood_id 19 → 「首领血脉」/ element 'leader'）。 */
  bloodline_type?: string | null;
  bloodline_element?: string | null;
  /**
   * ADR-263：**携带面名字**（不含授予技/聚能，`carried_skills_override ?? spec.skills`）。
   * 技能面「面相等」校正判据专用于本字段——`skills` 含授予技/聚能，拿来比会恒判「多出尾巴」。
   * 缺键 = 旧 wasm（消费端回退 `skills`）。
   */
  carried_skill_names?: string[];
  /**
   * 技能面可信度（ADR-263）：`carried` = 真携带面；`assumed` = 图鉴/使用率推测面。
   * 缺键 = `carried`（旧快照/训练口径不变）。**是否停发军师由引擎判定**，前端只做标注文案。
   */
  skill_face_source?: 'carried' | 'assumed';
  /**
   * 愿力冲击决策期技能面（2026-10-31 加法字段；缺省 = 该精灵无此授予技）。
   * 不并入 `skills` 数组（行数契约不变）——浮窗技能区单独成行展示。
   */
  wish_strike?: BattleWishStrikeView | null;
}

/** 单方阵营快照。 */
export interface BattleSideView {
  player_name: string;
  lives: number;
  current_idx: number;
  resonance_uses_left: number;
  resonance_cooldown: number;
  pos_mark: BattleMarkView | null;
  neg_mark: BattleMarkView | null;
  extra_pos_marks: BattleMarkView[];
  extra_neg_marks: BattleMarkView[];
  devotions: Record<string, number>;
  pets: BattlePetView[];
}

/** 暂停-恢复请求（阵亡/脱离换人，等待玩家选择替换精灵）。 */
export interface BattlePendingSwitchView {
  type: 'switch';
  side_idx: number;
  is_faint: boolean;
  /** 阵亡/脱离的精灵名 */
  pet_name: string;
  /** 可换替补索引（存活且非当前出战） */
  alive: number[];
  /** ADR-444 D3.2：pending 唯一 id（protocol pending >0；旧载荷缺省 = legacy）。 */
  id?: number;
  /** ADR-444 D3.2：来源（protocol_truth/faint/auto_switch/force_switch/lineup_unrevealed）。 */
  source?: string;
  /** ADR-444 D3.2：创建时引擎 turn（skip_to_end 判定）。 */
  createdTurn?: number;
  /** ADR-444 D3.2：未选择（等待换人）；protocol pending 时驱动层不得自动选 alive[0]。 */
  waiting?: boolean;
}

/** 暂停-恢复请求（夺目首领化授予额外技能，等待玩家重新选择本回合技能）。 */
export interface BattlePendingSkillReselectView {
  type: 'skill_reselect';
  side_idx: number;
  /** 首领化的精灵名 */
  pet_name: string;
  /** 新授予的额外技能名（技能索引在原技能之后 4~6） */
  extra_skills: string[];
}

/** 分支进化方向视图（对齐 Flutter DevolutionStage：形态名 + 特性名 + 属性标签）。 */
export interface BattleLeaderFormView {
  name: string;
  trait_name?: string | null;
  types?: string[];
}

/** 暂停-恢复请求（进化之力 + 多首领形态，等待玩家选择进化方向）。 */
export interface BattlePendingEvolutionView {
  type: 'evolution';
  side_idx: number;
  /** 触发分支进化的精灵名 */
  pet_name: string;
  /** 可选进化方向（多首领形态；退化链数据缺失时仅含 name、trait/types 为空，前端兜底） */
  directions: BattleLeaderFormView[];
}

/** 暂停-恢复请求（引擎等待玩家选择，选择后调用对应 resolve 接口）。 */
export type BattlePendingView =
  | BattlePendingSwitchView
  | BattlePendingSkillReselectView
  | BattlePendingEvolutionView;

/** 回合结果快照（battle_start / battle_step / battle_step_both / battle_resolve_switch 返回值）。 */
export interface BattleSnapshot {
  turn: number;
  natural_round: number;
  /**
   * ★ ADR-444 D5.1：伤害预估上下文内容哈希（Rust `damage_context_hash`）。
   * 旧 wasm 产物缺省 ⇒ 前端回落到对象引用缓存（兼容）。
   */
  damage_context_hash?: number;
  weather: string;
  weather_turns: number;
  home_side_idx: number | null;
  winner: number | null;
  finished: boolean;
  /** 共鸣魔法暂停中（动作 JSON 顶层带 pause_after_resonance 触发；对齐 FFI 契约） */
  pause_after_resonance?: boolean;
  sides: BattleSideView[];
  log: string[];
  /** 结构化事件流（boundary_common battle_event_to_json；V53 后导出，TS 此前未消费）。
   *  ADR-082 记录模式消费 `kind:'damage'` 的 `is_counter_success`（应对成功自动判定）。 */
  events?: Array<Record<string, unknown>>;
  /** 非 null = 引擎暂停，等待玩家选择替换精灵（选择后调用 battleResolveSwitch） */
  pending?: BattlePendingView | null;
}

// ── WASM 实例引用 ──
let wasmExports: BattleWasmExports | null = null;
let battleReady = false;

/**
 * 采纳 loader 已实例化的同一份产物（2026-11-28 修复「传动模拟不可用：当前构建缺少引擎导出」误报）。
 *
 * `battle-core` 与 `damage-core` 是**同一份** wasm-bindgen 产物的两个文件名
 * （`loader.ts` 的 `WASM_ARTIFACT_ALIASES` 归一，ADR-215 D2），但本模块与 `damageCore.ts` /
 * `teamAdvisor.ts` 各自持有就绪标志：队伍检查（damage-core 通道）已把实例载入 loader 缓存时，
 * 本模块仍判「未就绪」⇒ 传动预览等在配队页恒返回 null（被误报成「构建缺导出」）。
 * 这里在自有标志未置位时直接采纳缓存内的同一份导出，零重复下载 / 零重复实例化；
 * 真正未加载时仍返回 null，由调用方显式降级（L1-019，不伪造可用）。
 */
function adoptSharedInstance(): BattleWasmExports | null {
  const shared = getCachedWasmModule('battle-core') as BattleWasmExports | null;
  if (!shared) return null;
  wasmExports = shared;
  battleReady = true;
  return shared;
}

/** WASM 是否已就绪（damage-core 通道已加载同一份产物也算就绪）。 */
export function isBattleWasmReady(): boolean {
  if (!battleReady) adoptSharedInstance();
  return battleReady;
}

/**
 * ADR-264 D3：跨语言契约指纹（`boundary_common::contract_hash_generated`，FFI/WASM 同源）。
 *
 * 用途：客户端启动时与**上次成功运行**的指纹比对，不一致 ⇒ 提示「引擎契约已变更，建议重启」。
 * 返回值 `null` = WASM 未就绪 / 旧产物无该导出（**不伪造**，调用方静默跳过而不是报警）。
 */
export function wasmContractHash(): string | null {
  try {
    const fn = requireWasm().contract_hash;
    if (typeof fn !== 'function') return null;
    const v = fn();
    return typeof v === 'string' && v.length > 0 ? v : null;
  } catch {
    return null;
  }
}

/**
 * 初始化 battle-core WASM（进入对局前调用一次）。
 * 加载失败不抛错，返回 false 由调用页降级。
 */
export async function initBattleWasm(callbacks?: LoadCallbacks): Promise<boolean> {
  if (battleReady) return true;
  try {
    wasmExports = (await loadWasmModule('battle-core', callbacks)) as BattleWasmExports;
    battleReady = true;
    // ADR-179：后台预挂对手价值网（3.2MB fetch + 前向自检，一次）；不阻塞就绪，
    // 失败 = AI 纯 rollout 叶评估（同 FFI 降级语义）。调用方可 await ensureOpponentValueNet()。
    void ensureOpponentValueNet();
    // ADR-179 §七：军师 observed 网同批预挂（失败 = 军师 rollout 格子，降级同上）。
    void ensureAdvisorCellNet();
    void ensureAdvisorLeafNet();
    // ADR-264 D4 / ADR-487（DBT-AI-003 ①）：装载宿主可用的可选先验包（Web 走 data/prior.json；
    // Tauri 走 IPC 读数据包同一文件）；缺失/失败由采样器显式降级，不阻塞对局。
    void installBundledPrior();
    return true;
  } catch {
    wasmExports = null;
    battleReady = false;
    return false;
  }
}

/**
 * 轻量就绪：只确保 wasm **模块实例**可用，不做 `initBattleWasm` 的附带预热
 * （对手价值网 / 军师网 / 先验包——那是进入对局才需要的资源）。
 *
 * 用途（2026-11-28）：配队内嵌传动预览、传动工具页等**纯函数调用**场景——它们只需要
 * `battle_transmission_simulate` 这类同步导出，不该为了画一张表去拉 3.2MB+ 的 AI 网。
 * 与 damage-core 通道共享同一份产物（loader 别名归一 + 单飞），已加载时零重复下载。
 * 失败返回 false，由调用方显式降级（L1-019，不伪造可用）。
 */
export async function ensureBattleWasm(callbacks?: LoadCallbacks): Promise<boolean> {
  if (isBattleWasmReady()) return true;
  try {
    wasmExports = (await loadWasmModule('battle-core', callbacks)) as BattleWasmExports;
    battleReady = true;
    return true;
  } catch {
    wasmExports = null;
    battleReady = false;
    return false;
  }
}

/**
 * ADR-264 D4 / ADR-487（DBT-AI-003 ①）：装载宿主可用的可选先验包（`prior_bundle/v1`）。
 *
 * - 只影响引擎初始信念 prior（敌方性格/个体/技能面先验分布），**不改结算规则**
 *   （规则面编译在 Rust、由 engine_rule_hash 锁定，L1-018）；
 * - 读取单点 = `core/bundledPrior.ts::loadBundledPriorJson`：Web 走 `data/prior.json`，
 *   Tauri 走主进程 IPC `read_prior_bundle`（与原生 `PriorStore` 同一 `resolved_prior_path`
 *   数据包文件）；主窗与 Worker 同源；
 * - 缺失/解析失败/旧产物无导出 ⇒ 跳过（缺失是合法状态；采样器按 `prior=None` 显式降级
 *   `skills:prior_missing_uniform_learnable`，不伪造先验）；
 * - 已有先验包装载（generation > 0）⇒ 跳过，避免与 `ensureAdvisorBeliefInstalled` 重复安装。
 */
async function installBundledPrior(): Promise<void> {
  try {
    if (!installPriorBundleAvailable()) return;
    if (priorBundleGeneration() > 0) return;
    const { json } = await loadBundledPriorJson();
    if (!json) return;
    installPriorBundle(json);
  } catch {
    /* 静默：先验包是可选增强，任何失败都不影响对局（采样器显式降级） */
  }
}

/** 当前 wasm 实例是否提供先验包安装导出（旧产物 ⇒ false）。 */
function installPriorBundleAvailable(): boolean {
  return typeof requireWasm().install_prior_bundle === 'function';
}

/**
 * 安装先验包（`prior_bundle/v1`）到当前 wasm 实例的 `PriorStore`。
 * 旧产物无导出 / 空文本 / 解析校验失败 ⇒ false（旧先验保留，不抛错）。
 */
export function installPriorBundle(json: string): boolean {
  try {
    const fn = requireWasm().install_prior_bundle;
    if (typeof fn !== 'function' || !json.trim()) return false;
    fn(json);
    return true;
  } catch {
    return false;
  }
}

/** 当前 wasm 实例的先验包安装序号（0 = 未安装；旧产物无导出 ⇒ 0）。 */
export function priorBundleGeneration(): number {
  try {
    return requireWasm().prior_bundle_generation?.() ?? 0;
  } catch {
    return 0;
  }
}

// ── ADR-487：信念多世界宿主通道（合法域 / 配置；旧产物缺导出 ⇒ false/null 显式降级）──

/** 安装信念世界合法域（`belief_domain/v1`）。返回安装序号；失败/旧产物 ⇒ null。 */
export function installBeliefWorldDomain(json: string): number | null {
  try {
    const fn = requireWasm().install_belief_world_domain;
    if (typeof fn !== 'function') return null;
    const generation = fn(json);
    return typeof generation === 'number' && generation > 0 ? generation : null;
  } catch {
    return null;
  }
}

/** 当前合法域安装序号（0 = 未安装；旧产物 ⇒ 0）。 */
export function beliefWorldDomainGeneration(): number {
  try {
    return requireWasm().belief_world_domain_generation?.() ?? 0;
  } catch {
    return 0;
  }
}

/** 设置军师信念多世界配置（`advisor_belief_config/v1` JSON 或对象）。失败/旧产物 ⇒ null。 */
export function setAdvisorBeliefConfig(config: string | Record<string, unknown>): number | null {
  try {
    const fn = requireWasm().set_advisor_belief_config;
    if (typeof fn !== 'function') return null;
    const json = typeof config === 'string' ? config : JSON.stringify(config);
    const generation = fn(json);
    return typeof generation === 'number' && generation > 0 ? generation : null;
  } catch {
    return null;
  }
}

/** 当前军师信念配置 JSON（诊断/日志用；旧产物 ⇒ null）。 */
export function advisorBeliefConfigJson(): string | null {
  try {
    const fn = requireWasm().advisor_belief_config_json;
    if (typeof fn !== 'function') return null;
    return fn() ?? null;
  } catch {
    return null;
  }
}

// ADR-179：对手价值网（student v2 value 头，3008 omniscient/类型占位口径）。
// 仅对局 AI（side 1）MCTS 叶评估生效（对弈闸 p=0.0003 边）；玩家供建议/预测
// 路径不挂（ADR-140 红线：全知网不进玩家侧）。加载幂等（进程内缓存 promise）。
const OPPONENT_VALUE_NET_URL = opponentNetUrl();
let opponentValueNetPromise: Promise<boolean> | null = null;

/** 确保对手价值网已挂载（幂等；失败返回 false = AI 回退纯 rollout）。 */
export function ensureOpponentValueNet(): Promise<boolean> {
  if (!opponentValueNetPromise) {
    opponentValueNetPromise = (async () => {
      try {
        if (!battleReady || !wasmExports?.opponent_value_net_load_bytes) return false;
        // issue #149：Tauri 内优先走 IPC 字节（桌面壳 http 静态服务层不含模型目录）；
        // 非 Tauri / IPC 失败 ⇒ 原 http 回退（Web 端路径不变）。
        const ipcBytes = await loadNetBytes('opponent');
        if (ipcBytes) return wasmExports.opponent_value_net_load_bytes(new Uint8Array(ipcBytes));
        const resp = await fetch(OPPONENT_VALUE_NET_URL);
        if (!resp.ok) return false;
        const bytes = new Uint8Array(await resp.arrayBuffer());
        return wasmExports.opponent_value_net_load_bytes(bytes);
      } catch {
        return false;
      }
    })();
  }
  return opponentValueNetPromise;
}

/** 当前对手价值网是否已挂载（供 UI 呈现 AI 增强状态）。 */
export function isOpponentValueNetLoaded(): boolean {
  try {
    return wasmExports?.opponent_value_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}

// ADR-179 A+B：军师两岗两网（`features_observed` 同源训练；红线合规）。
// 格子岗 = post-action cell-net（治换人估值虚高）；叶岗 = decision-point student
// （治随机 rollout 换人 artifact）。无网 = 各岗回退旧行为。
const ADVISOR_CELL_NET_URL = advisorNetUrl('cell');
const ADVISOR_LEAF_NET_URL = advisorNetUrl('leaf');
let advisorCellNetPromise: Promise<boolean> | null = null;
let advisorLeafNetPromise: Promise<boolean> | null = null;

async function loadAdvisorNet(
  url: string,
  loader: ((bytes: Uint8Array) => boolean) | undefined,
  kind: 'cell' | 'leaf',
): Promise<boolean> {
  try {
    if (!battleReady || !loader) return false;
    // issue #149：Tauri 内优先走 IPC 字节；非 Tauri / IPC 失败 ⇒ 原 http 回退。
    const ipcBytes = await loadNetBytes(kind);
    if (ipcBytes) return loader(new Uint8Array(ipcBytes));
    const resp = await fetch(url);
    if (!resp.ok) return false;
    return loader(new Uint8Array(await resp.arrayBuffer()));
  } catch {
    return false;
  }
}

/** 确保军师格子网（cell-net）已挂载（幂等；失败 = 覆盖层回退 rollout 格子）。 */
export function ensureAdvisorCellNet(): Promise<boolean> {
  if (!advisorCellNetPromise) {
    advisorCellNetPromise = loadAdvisorNet(
      ADVISOR_CELL_NET_URL,
      wasmExports?.advisor_cell_net_load_bytes?.bind(wasmExports),
      'cell',
    );
  }
  return advisorCellNetPromise;
}

/** 确保军师叶网（student）已挂载（幂等；失败 = 搜索回退随机 rollout 叶）。 */
export function ensureAdvisorLeafNet(): Promise<boolean> {
  if (!advisorLeafNetPromise) {
    advisorLeafNetPromise = loadAdvisorNet(
      ADVISOR_LEAF_NET_URL,
      wasmExports?.advisor_leaf_net_load_bytes?.bind(wasmExports),
      'leaf',
    );
  }
  return advisorLeafNetPromise;
}

/** 军师格子网是否已挂载。 */
export function isAdvisorCellNetLoaded(): boolean {
  try {
    return wasmExports?.advisor_cell_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}

/** 军师叶网是否已挂载。 */
export function isAdvisorLeafNetLoaded(): boolean {
  try {
    return wasmExports?.advisor_leaf_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}

// ── 内部辅助 ──

/** 确保 WASM 已就绪，否则抛错（调用页捕获后降级）。 */
/**
 * 测试专用：注入伪造 battle WASM 实例（node 测试环境无真实 .wasm）。
 * 生产路径一律走 initBattleWasm 真实加载；仅测试代码可调用。
 */
export function __setBattleWasmForTests(exports: Partial<BattleWasmExports> | null): void {
  if (exports == null) {
    battleReady = false;
    wasmExports = null;
  } else {
    wasmExports = exports as BattleWasmExports;
    battleReady = true;
  }
}

function requireWasm(): BattleWasmExports {
  if (!battleReady || !wasmExports) adoptSharedInstance();
  if (!battleReady || !wasmExports) {
    throw new Error('battle-core WASM not initialized. Call initBattleWasm() first.');
  }
  return wasmExports;
}

/**
 * V53（2026-09-29 实机定案）：协议真值注入引擎会话——V42e 落了 Rust 导出但**门面漏转发**，
 * 悬浮助手 feed 侧动态 import 拿不到该导出 ⇒ 注入从上线起从未执行（实机日志
 * 「引擎真值注入跳过：导出缺失」一锤定音；引擎出战位不跟换人/命格不动的因）。
 * 契约见 core/wasm `battle_apply_protocol_truth`（名单/HP/阵亡/出战名 → 会话）。
 */
export function battleApplyProtocolTruth(payloadJson: string): string {
  return String(requireWasm().battle_apply_protocol_truth!(payloadJson));
}

// ── ADR-094 · 回合状态机（决策单源在 core/protocol-wire；此处只做门面转发）──────
// 桥接纪律（V53 教训同源）：feed 侧经 mirror 注册的桥回调调用（registerRoundAssemblerBridge），
// 不动态 import 本门面（旧动态 import 拿到的门面漏转发导出 ⇒ 注入从未执行的实锤）。

/** ADR-094 决策（Rust → TS 执行器；serde tag=type camelCase）。F-72⑦：turnAdvance
 * 已删除——回合号只由收束事件推进（每次 +1），禁止 hint→回合号数学映射。 */
export type RoundAssemblyDecision =
  | { type: 'finalize'; roundNoAfterIncrement: number; reason: 'bothActed' | 'boundaryForce' }
  | { type: 'skipCounter' };

/** ADR-094 动作上报入参。 */
export interface RoundAssemblyActionInput {
  side: 'my' | 'enemy' | 'unknown';
  countsAsAction: boolean;
  counter: boolean;
}

/** ADR-094 轮询入参（hint=null/缺项 = turnHint 缓存未就绪）。 */
export interface RoundAssemblyPollInput {
  hint: number | null;
}

/** 回合状态机动作上报（TS pushAction 去重通过后调用；返回状态快照 JSON）。 */
export function roundAssemblyAction(input: RoundAssemblyActionInput): string {
  return String(requireWasm().round_assembly_action!(JSON.stringify(input)));
}

/** 回合状态机轮询（TS poll ⑦ 位置；返回 {decisions, state} JSON）。 */
export function roundAssemblyPoll(input: RoundAssemblyPollInput): string {
  return String(requireWasm().round_assembly_poll!(JSON.stringify(input)));
}

/** 回合状态机边界判定（TS poll ⑤ 位置——动作推入之前，旧回合先关门防串轮）。 */
export function roundAssemblyBoundary(input: RoundAssemblyPollInput): string {
  return String(requireWasm().round_assembly_boundary!(JSON.stringify(input)));
}

/** 回合状态机只读快照（{roundNo, actedMy, actedEnemy, …} camelCase JSON）。 */
export function roundAssemblyState(): string {
  return String(requireWasm().round_assembly_state!());
}

/** 回合状态机跨局重置（全清含守卫——跨局残留守卫 = F-72⑤ 结构土壤）。 */
export function roundAssemblyReset(): string {
  return String(requireWasm().round_assembly_reset!());
}

/**
 * ADR-218 D5.1：回合动作「决策入参」单源推导的入参（kind 与 Rust `RoundActionKind::parse`
 * 同词汇）。`forced_switch` = ADR-582 §5 桥级单源化的 derive 桥**显式词汇**（TS 桥
 * `meta.forcedSwitch` 消歧后传入；记录字符串不含该词）——旧 wasm 产物不识别 ⇒ 导出
 * 报错 ⇒ 本函数返回 null ⇒ 调用方回退显式实参（行为不变）。
 */
export interface RoundAssemblyDeriveInput {
  sideOrDirection: string;
  kind: 'cast' | 'switch' | 'damage' | 'faint' | 'magic' | 'forced_switch';
  isTrait: boolean;
  describe: string;
}

/**
 * ADR-218 D5.1：回合动作「决策入参」单源推导（与 FFI/服务端同一 Rust 实现）。
 * 返回 null = wasm 未就绪**或旧产物无该导出 / kind 不识别**——调用方须回退旧文本判据
 * （`describe.includes('应对')`）或调用点显式实参，禁止静默当成 false（L1-019）。
 */
export function roundAssemblyDeriveAction(
  input: RoundAssemblyDeriveInput,
): { side: 'my' | 'enemy' | 'unknown'; countsAsAction: boolean; counter: boolean } | null {
  if (!battleReady) return null;
  const fn = (
    wasmExports as unknown as Record<string, unknown> | null
  )?.['round_assembly_derive_action'];
  if (typeof fn !== 'function') return null;
  try {
    const out = JSON.parse(String((fn as (json: string) => string)(JSON.stringify(input))));
    if (!out || typeof out.counter !== 'boolean' || typeof out.countsAsAction !== 'boolean') {
      return null;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * 初始生命格（命格）规则查询（L1-018：唯一真源 = battle-core
 * `rule_export::initial_lives`，经 wasm `initial_lives` 导出）。
 * WASM 未就绪 / 旧包缺该导出时返回 null——调用方须显式兜底并注明（禁止静默换成硬编码常态）。
 */
export function battleInitialLives(): number | null {
  if (!battleReady) return null;
  const v = wasmExports?.initial_lives?.();
  return typeof v === 'number' ? v : null;
}

/** 受奉献加成技能的每层规则值（ADR-404 R10；单源 = 技能效果实现里的常量经能力声明带出）。 */
export interface DevotionConsumerRule {
  name: string;
  /** 威力奉献每层 +N 威力。 */
  power_per_stack: number;
  /** 连击奉献每层 +N 段。 */
  hits_per_stack: number;
  /** 能耗奉献每层 −N 能耗。 */
  cost_per_stack: number;
}

/** 奉献相关名单的契约形状（与 battle-core `rule_export::DevotionRelatedNames` 逐字段一致）。 */
export interface DevotionRelatedNames {
  /** 授予奉献的技能名（引擎技能名 = 官方名），已排序。 */
  skills: string[];
  /** 授予奉献的特性名，已排序。 */
  traits: string[];
  /** 受奉献加成的技能（消费方，如啃咬 / 虫群）及每层规则值，按名排序。旧 wasm 无此字段 ⇒ `[]`。 */
  consumers: DevotionConsumerRule[];
}

/**
 * 奉献相关的技能 / 特性名单（ADR-404 D）。
 *
 * L1-018：唯一真源 = battle-core `rule_export::devotion_related_names`（引擎里声明了
 * `RuleCapability::Devotion` 的技能 / 特性效果实现），经 wasm `devotion_related_names` 导出。
 * 推断页奉献面板「该侧是否与奉献相关」的判据源——**前端不得自备名单**。
 * WASM 未就绪 / 旧包缺该导出时返回 null（调用方显式降级并留痕，禁止静默换成硬编码名单）。
 */
export function battleDevotionRelatedNames(): DevotionRelatedNames | null {
  if (!battleReady) return null;
  try {
    const v = wasmExports?.devotion_related_names?.();
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const names = (x: unknown): string[] =>
      Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [];
    const consumers: DevotionConsumerRule[] = Array.isArray(o.consumers)
      ? (o.consumers as unknown[]).flatMap((raw) => {
          if (!raw || typeof raw !== 'object') return [];
          const c = raw as Record<string, unknown>;
          const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
          return typeof c.name === 'string' && c.name
            ? [{
                name: c.name,
                power_per_stack: num(c.power_per_stack),
                hits_per_stack: num(c.hits_per_stack),
                cost_per_stack: num(c.cost_per_stack),
              }]
            : [];
        })
      : [];
    return { skills: names(o.skills), traits: names(o.traits), consumers };
  } catch {
    return null;
  }
}

/** 解析回合结果 JSON → BattleSnapshot。 */
function parseSnapshot(raw: unknown): BattleSnapshot {
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return obj as BattleSnapshot;
}

// ── 公开 API（契约与 core/ffi battle_session 一致） ──

/**
 * 开启一局本地对战。
 *
 * [snap]：简化战斗快照 `{ my: { pets: [...] }, enemy: { pets: [...] } }`，
 * 精灵含 name/types/hp/energy/energy_cap/skills 与六维属性。
 * [aiGrade]：AI 等级（"Free"/"Standard"/"Elite"）。
 * [ghostJson]：**训练对手画像负载**（ADR-135 P3；`{"counts":{身份键:计数},"games":N,"lambda":0.4}`）——
 * 缺省 = 普通 AI（未绑定 / 空载荷不传，不降级不自造）。
 */
export function battleStart(
  snap: Record<string, unknown>,
  aiGrade: string = 'Standard',
  ghostJson?: string,
): BattleSnapshot {
  return parseSnapshot(requireWasm().battle_start!(JSON.stringify(snap), aiGrade, ghostJson));
}

/**
 * 提交玩家动作并执行一回合（AI 侧由 Rust MCTS 决策）。
 *
 * [action]：动作对象（use_skill / switch_pet / resonance_only / wait）。
 */
export function battleStep(
  action: Record<string, unknown>,
): BattleSnapshot {
  return parseSnapshot(requireWasm().battle_step!(JSON.stringify(action)));
}

/**
 * 免会话 1v1 伤害预览（对位分析/工具消费）。
 *
 * [snap]：`{my:{pets:[..]}, enemy:{pets:[..]}}` 1v1 快照（stats=实际六维）。
 * 返回逐技能 `[{name, damage, ...}]`——特性威力通道/克制/本系加成全部引擎权威计算。
 */
export function battlePreviewDamageBetween(
  snap: Record<string, unknown>,
): Array<{ name: string; damage: number }> {
  const rows = requireWasm().battle_preview_damage_between!(JSON.stringify(snap));
  return JSON.parse(rows) as Array<{ name: string; damage: number }>;
}

/**
 * 双方手动互搏：提交双方动作并执行一回合（DebugBattle 左右互搏用）。
 *
 * [side0Action] / [side1Action]：动作对象（同上）。
 */
export function battleStepBoth(
  side0Action: Record<string, unknown>,
  side1Action: Record<string, unknown>,
): BattleSnapshot {
  return parseSnapshot(
    requireWasm().battle_step_both!(JSON.stringify(side0Action), JSON.stringify(side1Action)),
  );
}

/**
 * **ADR-306 W2**：引擎↔协议失同步对账（**每回合只调一次**；重复调用会灌水 `lagStreak`）。
 *
 * [protocolRound] = 协议收束回合号；[nowUsec] = 当前时刻（μs，wasm 侧无系统时钟，
 * 由宿主传入）。旧 wasm 产物缺导出 ⇒ 返回 null（诚实降级：没有对账能力 ≠ 对账通过）。
 */
export function battleDesyncObserve(
  protocolRound: number,
  nowUsec: number,
): { level: string; reason: string; engineTurn: number; protocolRound: number; delta: number; healAttempts: number; degraded: boolean } | null {
  const raw = requireWasm().battle_desync_observe?.(protocolRound, nowUsec);
  if (typeof raw !== 'string' || raw === '{}' || raw === '') return null;
  try {
    return JSON.parse(raw) as {
      level: string;
      reason: string;
      engineTurn: number;
      protocolRound: number;
      delta: number;
      healAttempts: number;
      degraded: boolean;
    };
  } catch {
    return null;
  }
}

/** **ADR-306 W2**：失同步守卫快照（诊断面板 / sessionTrace；旧产物 ⇒ null）。 */
export function battleDesyncJson(): string | null {
  const raw = requireWasm().battle_desync_json?.();
  return typeof raw === 'string' ? raw : null;
}

/**
 * 2026-10-20（F-145）：**回合准备**（引擎 1.5–1.9：复活/变形/传动前特性/技能传动/伤害预计算）。
 *
 * 与 [battleStepBoth] 拆分：驱动层在**回合开始**调用本函数，传动结果才能与实战同拍上屏
 *（旧实现只在收束后 step 内执行 ⇒ 传动永远慢一回合）。Rust 侧带幂等标记：同一回合
 * 重复调用返回快照；battleStepBoth 检测到本回合已准备会自动跳过 pre-action。
 * 无会话 / 旧 wasm 产物缺导出 → null（调用方保持旧快照，诚实降级）。
 */
export function battlePrepareTurn(): BattleSnapshot | null {
  try {
    const raw = requireWasm().battle_prepare_turn?.();
    if (!raw) return null;
    return parseSnapshot(raw);
  } catch {
    return null;
  }
}

/**
 * 当前会话快照（ADR-082 手动记录模式）：truth 注入（血量/阵亡/出战位）只改会话
 * 内部态、不产生新快照——注入后调本函数刷新页面快照。无活动会话 / 旧 wasm 产物
 * 缺该导出 → null（调用方保持旧快照，诚实降级）。
 */
export function battleCurrentSnapshot(): BattleSnapshot | null {
  try {
    const raw = requireWasm().battle_current_snapshot?.();
    if (!raw) return null;
    return parseSnapshot(raw);
  } catch {
    return null;
  }
}

/** 结束当前对局（清空 Rust 会话）。 */
/**
 * 对局开始前导入玩家行为历史（对手建模；对齐 FFI load_experience_records）。
 * [recordsJson]：`[{context_key, action_key, timestamp}, ...]`；失败/无 WASM → false。
 */
export function loadExperienceRecords(recordsJson: string): boolean {
  try {
    return requireWasm().load_experience_records!(recordsJson) ?? false;
  } catch {
    return false;
  }
}

/** 合并全局先验经验库（分组记录为主、全量历史按 decayFactor 衰减并入）。 */
export function mergeExperienceRecords(recordsJson: string, decayFactor: number): boolean {
  try {
    return requireWasm().merge_experience_records!(recordsJson, decayFactor) ?? false;
  } catch {
    return false;
  }
}

/** 对局结束导出本局新增行为记录（take 语义，应在 battleEnd 前调用一次）。 */
export function exportExperienceRecords(): string {
  try {
    return requireWasm().export_experience_records!() ?? '';
  } catch {
    return '';
  }
}

export function battleEnd(): boolean {
  try {
    return requireWasm().battle_end!();
  } catch {
    return false;
  }
}

/** 对位「截断模拟」结果（对齐 battle-core estimator::DamageEstimate）。 */
export interface MatchupSimulationEstimate {
  /** 模拟期内防守方（snapshot.enemy）累计损失生命 */
  damage: number;
  /** 实际推演回合数（≤ 3） */
  hitCount: number;
  /** 防守方最大生命 */
  defenderHp: number;
  /** 按每回合平均伤害折算的击杀回合数（无伤害 → null） */
  koHits: number | null;
  /** 累计伤害占防守方最大生命的百分比 */
  damagePercent: number;
}

/**
 * 对位「截断模拟」（实战模式 top-N 关键对位精度升级）。
 *
 * 与 Flutter 参考端 `SimulatedEstimator.simulate` 同语义：用快照（双方各 1 只即可）
 * 交给 Rust 完整引擎真跑最多 3 回合，返回累计伤害与击杀回合数。
 *
 * [snap]：与 [battleStart] 同格式的简化快照（my/enemy 各 1 只）。
 * 返回 null（WASM 未就绪 / 快照非法 / 双方无可用技能）：调用方应保留静态估算结果
 * （对齐参考端 catch → originalResult）。
 */
export function battleSimulateMatchup(
  snap: Record<string, unknown>,
): MatchupSimulationEstimate | null {
  try {
    const fn = requireWasm().battle_simulate_matchup;
    if (!fn) return null;
    const parsed = JSON.parse(fn(JSON.stringify(snap))) as {
      damage: number;
      hit_count: number;
      defender_hp: number;
      ko_hits: number | null;
      damage_percent: number;
    };
    return {
      damage: parsed.damage,
      hitCount: parsed.hit_count,
      defenderHp: parsed.defender_hp,
      koHits: parsed.ko_hits,
      damagePercent: parsed.damage_percent,
    };
  } catch {
    // 模拟不可用不阻断对位分析：调用方回退静态结果
    return null;
  }
}

/**
 * 编码当前会话战斗状态为 312 维特征（ADR-027，state_snapshot）。
 *
 * [sideIdx]：视角方索引（0/1，本地对局玩家恒为 0）。
 * 返回 base64(f64 LE 字节序, 312×8 字节)，与 Flutter/TFLite 训练侧 state_snapshot
 * 解码格式一致。无活动会话 / WASM 未就绪 → 空串（调用方按无特征处理）。
 * 应在 battleStart 之后、battleEnd 之前调用（每回合结束后采集一次）。
 */
export function encodeBattleStateFeatures(sideIdx: number = 0): string {
  try {
    const fn = requireWasm().encode_state_features;
    if (!fn) return '';
    const raw = fn(sideIdx);
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

/**
 * 玩家选择替换精灵后恢复对局（暂停-恢复协议）。
 *
 * 当 [battleStep] / [battleStepBoth] 返回的快照含 `pending`（type:'switch'，阵亡/脱离换人）
 * 时调用：传入玩家选择的替补索引（来自 pending.alive），引擎完成换人并继续执行剩余回合。
 */
export function battleResolveSwitch(petIndex: number): BattleSnapshot {
  return parseSnapshot(requireWasm().battle_resolve_switch!(petIndex));
}

/**
 * 玩家重新选择本回合技能后恢复对局（夺目额外技能重选暂停-恢复）。
 *
 * 当快照含 `pending`（type:'skill_reselect'）时调用：
 * 传入需要重选的一方（sideIdx）与玩家重新选择的技能索引（可指向额外技能 4~6）。
 */
export function battleResolveSkillReselect(sideIdx: number, skillIndex: number): BattleSnapshot {
  return parseSnapshot(requireWasm().battle_resolve_skill_reselect!(sideIdx, skillIndex));
}

/**
 * 玩家选择进化方向后恢复对局（分支进化方向暂停-恢复）。
 *
 * 当快照含 `pending`（type:'evolution'）时调用：
 * 传入需要选择方向的一方（sideIdx）与玩家选择的方向索引（choice 指向 pending.directions）。
 */
/**
 * 触发进化之力（首领化）——「确认即变形」入口（用户 2026-11-11 口径）。
 *
 * 返回 true = 分支进化：已挂 `pending_evolution_direction`，调用方需再走
 * `battleResolveEvolution` 选方向；false = 已直接变形（或失败，日志已记）。
 * 逻辑单点在 Rust `BattleEngine::activate_evolution_power`（与共鸣阶段同源）。
 */
export function battleActivateEvolutionPower(sideIdx = 0): boolean {
  try {
    const fn = requireWasm().battle_activate_evolution_power;
    if (!fn) return false;
    return Boolean(fn(sideIdx));
  } catch {
    return false;
  }
}

export function battleResolveEvolution(sideIdx: number, choice: number): BattleSnapshot {
  return parseSnapshot(requireWasm().battle_resolve_evolution!(sideIdx, choice));
}

/** 判断技能是否为「明暗分支选择」技能（操作面板据此展示明/暗选择）。 */
export function isChoiceSkill(skillName: string): boolean {
  try {
    return requireWasm().is_choice_skill!(skillName);
  } catch {
    return false;
  }
}

/**
 * 技能明/暗分支效果描述（会话W 2026-09-08 新导出，与 isChoiceSkill 同构）。
 *
 * [choice]：'light' | 'dark'。返回 null = 无实现/未提供描述（调用方兜底通用文案，
 * 对齐 Flutter skill_choice_sheet 的 ?? '明分支效果' / ?? '暗分支效果'）。
 */
export function getChoiceDescription(skillName: string, choice: 'light' | 'dark'): string | null {
  try {
    return requireWasm().get_choice_description?.(skillName, choice) ?? null;
  } catch {
    return null;
  }
}

/**
 * 搜索当前状态下的最佳动作（AI 军师）。
 *
 * [snap]：简化战斗快照（同 battleStart）。
 * [sideIdx]：己方索引（0 或 1）。
 * [aiGrade]：AI 等级。
 * 返回动作对象，无合法动作时返回 null。
 */
export function searchBestAction(
  snap: Record<string, unknown>,
  sideIdx: number,
  aiGrade: string = 'Free',
): Record<string, unknown> | null {
  const raw = requireWasm().search_best_action!(JSON.stringify(snap), sideIdx, aiGrade);
  if (raw == null) return null;
  return typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
}

/**
 * 搜索**当前会话状态**下的最佳动作（P1-15 · 全保真入口）。
 *
 * 与 [searchBestAction]（外部快照重播种，引擎按特性初始化能量）不同：
 * 直接在 battleStart 建立的**当前会话状态**上搜索，保留运行时能量 / HP /
 * 增益减益 / 状态效果全量信息，供「对战中军师建议」使用。
 *
 * 注意：返回动作的 `pet_index` 以**引擎队伍原顺序**（sides[i].pets 下标）为索引，
 * 非「当前出战置顶」后的排序（区别于旧快照重播种路径）。
 * [sideIdx]：己方索引（0 或 1）。
 * [aiGrade]：AI 等级。
 * 返回动作对象；无活动会话 / 已分胜负 / 引擎暂停等待玩家输入时返回 null。
 */
export function searchBestActionOnSession(
  sideIdx: number,
  aiGrade: string = 'Free',
): Record<string, unknown> | null {
  const raw = requireWasm().search_best_action_on_session!(sideIdx, aiGrade);
  if (raw == null) return null;
  return typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
}

/** 动作统计行（军师面板显示用；`win_rate` 已由 Rust 按访问数闸门，ADR-460 D4）。 */
export interface BattleActionStat {
  /** 动作 JSON（同 battleStart action 契约） */
  action: Record<string, unknown>;
  /** MCTS 根节点该动作访问次数 */
  visits: number;
  /** 平均回报（0~1）。**访问数不足时为 null**（`visits < min_visits_for_rate`）——判定在 Rust；
   * 消费端显示访问次数与「样本不足」，禁止补 0 或补百分比 */
  win_rate: number | null;
  /** 单动作样本充分性（Rust 判定）：insufficient / normal / high_confidence */
  sufficiency: 'insufficient' | 'normal' | 'high_confidence';
  /** `win_rate` 可显示所需的最少访问次数（Rust 回显，供文案说明） */
  min_visits_for_rate: number;
}

/**
 * 军师：当前会话各动作统计（真实 MCTS 数据；单合法动作照常搜索，不返回写死的占位值）。
 *
 * 返回按 visits 降序的动作列表；`win_rate` 在样本不足时为 null（见 [BattleActionStat]）。
 * WASM 未就绪 / 无可用搜索（暂停/终局/异常）→ []（调用方降级）。
 */
export function searchActionStatsOnSession(
  sideIdx: number = 0,
  aiGrade: string = 'Free',
): BattleActionStat[] {
  try {
    const fn = requireWasm().search_action_stats_on_session;
    if (!fn) return [];
    const raw = fn(sideIdx, aiGrade);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as BattleActionStat[]) : [];
  } catch {
    return [];
  }
}

/**
 * 会话态 AI 军师五区块建议（M2 2-2 · ADR-044 D1）。
 *
 * 与 core/ffi `session_advice` 同名同义（L1-012），军师实现单源
 * battle-ai::BattleAdvisor::analyze。返回 snake_case 五区块 JSON 字符串
 * （契约见 BattleAdviceOut；Android 对战页 parseAdvice 消费同一契约）；
 * WASM 未就绪 / 无活动会话 / 已分胜负 → null（调用方按空态降级）。
 */
/**
 * ADR-244 D4②（2026-11-10）：牺牲计划（换 A 送掉 → 强制阵亡接 B）。
 * `null` = 不适用（已分胜负 / 补位窗口优先 / 无价值网）。
 */
export function sessionSacrificePlans(): string | null {
  try {
    const fn = (requireWasm() as unknown as { session_sacrifice_plans?: () => string })
      .session_sacrifice_plans;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === 'string' && raw.length > 0 && raw !== 'null' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * ADR-244 D2（2026-10-31）：阵亡/脱离补位候选（「换谁上」建议，JSON）。
 * `available=false` = 当前不需要补位；无 wasm/旧壳 ⇒ null（调用方据此不展示）。
 */
export function sessionSwitchOptions(): string | null {
  try {
    const fn = (requireWasm() as unknown as { session_switch_options?: () => string })
      .session_switch_options;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function sessionAdvice(): string | null {
  try {
    const fn = requireWasm().session_advice;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

// ── ADR-460 D3：军师搜索作业（inline 宿主切片驱动；`sessionAdvice` 是其读操作）──

/** `advisorJobStart` 的返回（与 wasm `advisor_job_start` JSON 同构）。 */
export interface AdvisorJobStartOut {
  /** >0 = 打开成功；0 = 不可搜索（第二项为停发载荷或 null）。 */
  jobId: number;
  /** 硬闸停发载荷（技能面未校准等）；仅 `jobId = 0` 时可能出现。 */
  stopPayload: string | null;
}

/**
 * ADR-460 D3（P2-2a）：打开当前会话决策点的搜索作业（只打开不搜索；种子由 Rust
 * 从决策点指纹派生，宿主不传）。作业表单槽：新决策点 open 即覆盖旧作业、旧 id 失效。
 * 宿主按决策点（`turn + state_fingerprint` 变化）调用，**同一决策点重复 open = 丢树**。
 */
export function advisorJobStart(): AdvisorJobStartOut | null {
  try {
    const fn = requireWasm().advisor_job_start;
    if (!fn) return null;
    const raw = fn();
    if (typeof raw !== 'string' || !raw) return null;
    const parsed = JSON.parse(raw) as { job_id?: number; stop_payload?: string | null };
    return {
      jobId: Number(parsed.job_id ?? 0) || 0,
      stopPayload: typeof parsed.stop_payload === 'string' ? parsed.stop_payload : null,
    };
  } catch {
    return null;
  }
}

/**
 * 推进作业至多 `maxIters` 次迭代，返回进度 JSON（`my_simulations` / `my_actions` 等）。
 * `null` = 作业不存在（被新决策点覆盖 / 会话清空）——宿主据此停泵。
 */
export function advisorJobStep(jobId: number, maxIters: number): string | null {
  try {
    const fn = requireWasm().advisor_job_step;
    if (!fn) return null;
    return fn(jobId, maxIters) ?? null;
  } catch {
    return null;
  }
}

/** 置位作业停止令牌（装配状态转 finished）。返回作业是否存在。 */
export function advisorJobStop(jobId: number): boolean {
  try {
    return requireWasm().advisor_job_stop?.(jobId) ?? false;
  } catch {
    return false;
  }
}

/**
 * ADR-347 构建取证标记（形如 `loy-<commit7>-<UTC>`；开发构建 `dev`）。ADR-460 P2-2b
 * 用作 Worker 宿主启动握手的比对值——主窗与 Worker 的 wasm 必须同批。
 */
export function buildCanary(): string | null {
  try {
    const fn = requireWasm().build_canary;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * ADR-460 P2：导出当前决策点的无损快照（postcard 二进制；发给搜索 Worker）。
 * `null` = 无会话 / 当前不可搜索 / 旧产物无此导出（宿主据此降级 inline）。
 * **必定拷贝出一份新 buffer**（复核 #84 [medium]）：wasm-bindgen 某些版本会把
 * `Vec<u8>` 以线性内存视图返回——若原样透传，postMessage transfer 会把主窗 wasm
 * 整块内存 detach（全功能崩溃）。拷贝把所有权契约锁死在门面层（快照量级几十 KB，
 * 拷贝可忽略）。
 */
export function advisorSessionSnapshotExport(): Uint8Array | null {
  try {
    const fn = requireWasm().advisor_session_snapshot_export;
    if (!fn) return null;
    const raw = fn();
    return raw instanceof Uint8Array && raw.byteLength > 0 ? new Uint8Array(raw) : null;
  } catch {
    return null;
  }
}

/**
 * ADR-257 D3：本回合**合法动作全集**（与 FFI `battle_legal_actions_json` 同名同义）。
 *
 * 语义单源 = 引擎 `LegalActionGenerator`（经 `battle_ai::deep_advisor::legal_actions`
 * 投影）；技能索引空间 = `runtime_skills`（携带 → 聚能 → 授予技能）。
 * 只读投影，不裁剪动作空间、不参与决策；浮窗按 CORR-UI-020 分阶段呈现。
 * WASM 未就绪 / 无会话 / 解析失败 → `[]`。
 */
export interface LegalActionView {
  action_id: string;
  label: string;
  energy_cost: number;
  note: string | null;
  is_forced_switch: boolean;
  affordable: boolean;
  /**
   * 训练槽位（`action_slot` v1，61 槽；ADR-137 D-A2 冻结）——引擎单源投影，
   * 消费端禁止从 `action_id` 反解。`null`/缺席 = 不在 v1 槽表（Wait/越界）或
   * 旧 wasm 产物（批 1 ADR-353 之前）。批 1 实时决策样本的 policy 头坐标即此字段。
   */
  slot?: number | null;
}

/**
 * 批 1（ADR-353）· 实时决策样本快照：一次 wasm 调用原子取「特征 + 合法候选集」
 * （两次分开调用之间会话可能被协议帧推进 ⇒ 不是同一决策点，ADR-298 D4 同款问题）。
 * `turn/state_fingerprint` 与 `battleLegalActionsEnvelope` / `sessionAdvice` 同坐标系。
 */
export interface DecisionCaptureView {
  ok: boolean;
  reason?: string;
  turn: number | null;
  state_fingerprint: string | null;
  encoder_version: string | null;
  /** f64 LE 字节序 base64（与 `encode_state_features` 契约一致，字节序封闭）。 */
  features_base64: string | null;
  features_dim: number | null;
  candidates: LegalActionView[];
}

/** 批 1（ADR-353）：当前会话决策点快照。WASM 未就绪 / 无会话 → `null`。 */
export function battleDecisionCapture(sideIdx: number): DecisionCaptureView | null {
  try {
    const fn = (requireWasm() as unknown as {
      battle_decision_capture_json?: (sideIdx: number) => string;
    }).battle_decision_capture_json;
    if (!fn) return null;
    const raw = fn(sideIdx);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed?.ok !== true) return null;
    return {
      ok: true,
      turn: typeof parsed.turn === 'number' ? parsed.turn : null,
      state_fingerprint:
        typeof parsed.state_fingerprint === 'string' ? parsed.state_fingerprint : null,
      encoder_version:
        typeof parsed.encoder_version === 'string' ? parsed.encoder_version : null,
      features_base64:
        typeof parsed.features_base64 === 'string' ? parsed.features_base64 : null,
      features_dim: typeof parsed.features_dim === 'number' ? parsed.features_dim : null,
      candidates: Array.isArray(parsed.candidates) ? (parsed.candidates as LegalActionView[]) : [],
    };
  } catch {
    return null;
  }
}

/**
 * 合法动作信封（ADR-298 D4-1，契约 v2）：决策点坐标 + 动作行。
 *
 * `turn/state_fingerprint` 为 null = 无会话或旧裸数组（兼容期）。消费端必须与
 * 军师建议的 `my_recommendation.turn/state_fingerprint` 比对；不一致 = 两者不是
 * 同一决策点，**丢弃建议**（装配处见 `assistantBattleMirror`）。
 *
 * `identity_fingerprint`（issue #187 / ADR-474 §6.2）= 身份层指纹（谁在场/谁活着/谁阵亡；
 * hp/energy/冷却属修订层不改本值）。决策点身份与建议新鲜度优先用它比对——hp/energy 校正
 * 不再顶掉决策点。旧 wasm 未透出时为 null，消费方回落 `state_fingerprint`。
 */
export interface LegalActionsEnvelope {
  turn: number | null;
  state_fingerprint: string | null;
  identity_fingerprint: string | null;
  actions: LegalActionView[];
}

export function battleLegalActionsEnvelope(sideIdx: number): LegalActionsEnvelope {
  const empty: LegalActionsEnvelope = {
    turn: null,
    state_fingerprint: null,
    identity_fingerprint: null,
    actions: [],
  };
  try {
    const fn = (requireWasm() as unknown as {
      battle_legal_actions_json?: (sideIdx: number) => string;
    }).battle_legal_actions_json;
    if (!fn) return empty;
    const raw = fn(sideIdx);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as unknown;
    // 契约 v2：信封对象
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const actions = Array.isArray(obj.actions) ? (obj.actions as LegalActionView[]) : [];
      return {
        turn: typeof obj.turn === 'number' ? obj.turn : null,
        state_fingerprint:
          typeof obj.state_fingerprint === 'string' ? obj.state_fingerprint : null,
        identity_fingerprint:
          typeof obj.identity_fingerprint === 'string' ? obj.identity_fingerprint : null,
        actions,
      };
    }
    // 兼容期：旧裸数组（未升级的 wasm 产物）——坐标留空，不伪造
    if (Array.isArray(parsed)) {
      return {
        turn: null,
        state_fingerprint: null,
        identity_fingerprint: null,
        actions: parsed as LegalActionView[],
      };
    }
    return empty;
  } catch {
    return empty;
  }
}

export function battleLegalActions(sideIdx: number): LegalActionView[] {
  return battleLegalActionsEnvelope(sideIdx).actions;
}

/** 愿力冲击呈现视图（wasm `wish_strike_view` 的 JSON，字段 snake_case 直出）。 */
export interface WishStrikeView {
  side: number;
  available: boolean;
  reason?: string;
  index?: number;
  name?: string;
  power?: number;
  energy_cost?: number;
  type?: string;
  category?: string;
  carried?: string;
  element_source?: string;
  excluded_reason?: string | null;
  usable?: boolean | null;
  /** ★ ADR-451 修正：共鸣剩余次数/冷却（引擎直出；usable 未知时 null ⇒ 不灰显不隐藏）。 */
  resonance_uses_left?: number | null;
  resonance_cooldown?: number | null;
  assumed?: boolean;
  damage?: number;
  hp_percent?: number;
  hp_percent_min?: number;
  hp_percent_max?: number;
  counter_damage?: number;
  counter_hp_percent?: number;
  counter_hp_percent_min?: number;
  counter_hp_percent_max?: number;
  counter_condition?: string;
}

/**
 * 愿力冲击呈现视图（ADR-313 D1~D4 · ADR-451 D2）。
 *
 * 引擎单一实现：血脉系别 + 共鸣归属 + 两条伤害曲线（未应对/应对成功）全部由
 * `boundary-common::wish_strike::view` 产出；本函数只做 wasm 调用与 JSON 解析。
 * `confirmed=true` = 我方确证通道（传血脉/共鸣）；`false` = 敌方威胁投影（不读敌方血脉）。
 * WASM 未就绪 / 无会话 / 解析失败 ⇒ null（调用方显式降级，不猜）。
 */
export function battleWishStrikeView(
  sideIdx: number,
  confirmed: boolean,
  inputs: {
    bloodElement?: string | null;
    resonance?: string | null;
    evolutionObserved?: boolean;
    healObserved?: boolean;
    observedElement?: string | null;
    tieSeed?: number;
  } = {},
): WishStrikeView | null {
  try {
    const fn = (requireWasm() as unknown as {
      battle_wish_strike_view?: (s: number, c: boolean, j: string) => string;
    }).battle_wish_strike_view;
    if (!fn) return null;
    const payload = JSON.stringify({
      bloodElement: inputs.bloodElement ?? null,
      resonance: inputs.resonance ?? null,
      evolutionObserved: inputs.evolutionObserved === true,
      healObserved: inputs.healObserved === true,
      observedElement: inputs.observedElement ?? null,
      tieSeed: typeof inputs.tieSeed === 'number' ? inputs.tieSeed : 0,
    });
    const raw = fn(sideIdx, confirmed, payload);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WishStrikeView;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * ADR-452 D10：先手规则（天气层）单点查询——`normal` / `reversed` / `unknown`。
 *
 * 纯规则、**不依赖对局会话**（引擎关闭/未播种时仍可判天气反转，记牌器独立性）。
 * 旧 wasm 产物无该导出 ⇒ `unknown`（诚实降级，禁止调用方自行硬编码天气规则）。
 */
export function battleRuleFirstMove(weatherKey: string): 'normal' | 'reversed' | 'unknown' {
  try {
    const fn = requireWasm().battle_rule_first_move;
    if (!fn) return 'unknown';
    const raw = fn(weatherKey ?? '');
    return raw === 'normal' || raw === 'reversed' ? raw : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * 监督台 C 段（设计稿 §2.2 · 2026-10-08）：读引擎推演的场面字段状态 JSON
 * （`{turn, weather, weatherTurns, sides[2]:{currentIdx, marks, pets[]}}`，pets 含
 * hp/hpMax/energy/energyCap/freeze/fainted/placeholder）。与 core/wasm
 * `battle_read_field_state` 同名同义（L1-012）。WASM 未就绪 / 无会话 → null。
 */
export function battleReadFieldState(): string | null {
  try {
    const fn = requireWasm().battle_read_field_state;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 监督台 D 段（设计稿 §2.3）：人工修正写回（部分更新：weather/weatherTurns/pets[] 的
 * hp/energy/freeze）。成功返回与 `battleReadFieldState` 同构的新状态 JSON；
 * WASM 未就绪/无会话/坏参 → null（调用方留痕失败，不静默）。
 *
 * [origin]（RM-REC-001 · L1-020，2026-11-10 收窄）：本条写入的真值来源，必填第一参
 * （`TruthOrigin` = protocol | engine | config，见 `lib/truthOrigin.ts`）。`tsc` 会拒绝
 * 证据通道来源（vision / ocr / manual 字面量或变量）——人工裁决须先落成用户配置
 * （'config'）才可写入。wasm ABI 本身不收来源串，来源约束在 TS 门面层收口。
 */
export function battleOverrideState(origin: TruthOrigin, json: string): string | null {
  void origin; // 纯编译期收窄（TruthOrigin 拒绝证据通道来源）；wasm ABI 不收来源串
  try {
    const fn = requireWasm().battle_override_state;
    if (!fn) return null;
    const raw = fn(json);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 2026-10-19：回合末毒伤 → 毒层反推（引擎公式 = floor(maxHp×3%)×克制×偏振，
 * 印记/状态各自 tick；返回 perLayerDamage/markStacks/statusStacks/inferredLayers）。
 * 无会话/旧产物 → null（不猜）。
 */
export function battlePoisonProbe(side: 'my' | 'enemy', damage: number): string | null {
  try {
    const fn = requireWasm().battle_poison_probe;
    if (!fn) return null;
    const raw = fn(side, damage);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * ADR-456：本回合末状态结算预览（只读；毒印/中毒/寄生/灼烧逐项 + 冻结死线
 * + 雪天 +2 + 免疫来源）。`stacksJson` = 协议真值覆盖（缺省用引擎账）。
 * 无会话/旧产物 → null（界面显示不可用，不编数字）。
 */
export function battleStatusSettlement(
  side: 'my' | 'enemy',
  stacksJson?: string,
): string | null {
  try {
    const fn = requireWasm().battle_status_settlement;
    if (!fn) return null;
    const raw = fn(side, stacksJson);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 2026-10-19：传动/号位面板（当前 4 技号位 + 位置加成 + 后续 3 回合基础传动预览，
 * 含替补）。无会话/旧产物 → null。
 */
export function battleSkillBoard(side: 'my' | 'enemy', petIdx: number): string | null {
  try {
    const fn = requireWasm().battle_skill_board;
    if (!fn) return null;
    const raw = fn(side, petIdx);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/** ADR-383：替补入场预估（引擎内部克隆状态，只读；字段 snake_case 与 Rust 契约一致）。 */
export interface BenchEntrySkillRow {
  index: number;
  name: string;
  power: number;
  type: string;
  category: string;
  energy_cost: number;
  damage: number;
  hp_percent: number;
  hit_count: number;
}

export interface BenchEntryPreview {
  supported: boolean;
  reason: string | null;
  projected_level: number;
  base_level: number;
  trait_name: string | null;
  original_trait_name: string | null;
  changed: boolean;
  assumed_evolution: boolean;
  branch_pending: boolean;
  incoming_multiplier: number;
  rows: BenchEntrySkillRow[];
}

export function battleBenchEntryPreview(
  side: 'my' | 'enemy',
  petIdx: number,
  assumeEvolution: boolean,
): BenchEntryPreview | null {
  try {
    const fn = requireWasm().battle_bench_entry_preview;
    if (!fn) return null;
    const raw = fn(side, petIdx, assumeEvolution);
    if (typeof raw !== 'string' || raw.length === 0) return null;
    return JSON.parse(raw) as BenchEntryPreview;
  } catch {
    return null;
  }
}

/**
 * ADR-335（2026-11-10）：传动（技能槽轮换）模拟单点。
 *
 * 此前本文件旁的 `data/transmissionEngine.ts` 另有一份本地实现（硬编码 4 槽、无锁定槽、
 * 无特性覆写），且边界行为与引擎不一致：4 槽传动值全 > 0 时引擎整体轮换一格，本地实现
 * 判「下方槽有传动值 ⇒ 不动」。用户 2026-11-10 裁定**以引擎为准**，本地实现已删除。
 *
 * 返回形状与旧本地实现一致（`initialState` / `roundStates` / `lastChangedRound`），
 * 页面无需改渲染。**旧产物缺导出或解析失败 ⇒ 返回 null**（不返回空结果冒充「无变化」，
 * 调用方须显式提示不可用，L1-019）。
 */
export interface TransmissionSimulationView {
  initialState: Array<{ skillName: string; transmission: number }>;
  roundStates: Array<Array<{ skillName: string; transmission: number }>>;
  lastChangedRound: number;
}

export function battleTransmissionSimulate(
  initialValues: number[],
  skillNames: string[],
  maxRounds = 5,
): TransmissionSimulationView | null {
  try {
    const fn = requireWasm().battle_transmission_simulate;
    if (!fn) return null;
    const raw = fn(
      JSON.stringify({
        initialValues,
        skillNames,
        maxRounds,
      }),
    );
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const parsed = JSON.parse(raw) as {
      ok?: boolean;
      error?: string;
      simulation?: TransmissionSimulationView;
    };
    if (!parsed?.ok || !parsed.simulation) return null;
    return parsed.simulation;
  } catch {
    return null;
  }
}

/**
 * ADR-316 §7（2026-11-08）：防御候选解析（Rust 单点 `panel_content::resolve_defense_candidates`）。
 *
 * 此前该算法的「合并 / 去重 / 排序 / 截断前 3」在 Windows TS 里另有一份实现。
 * 本薄壳把候选面（actual / pool）当**输入**传下去，结论（含机读 `label`）由 Rust 给。
 *
 * 返回 null = 旧产物无该导出或解析失败 ⇒ 调用方按「无候选」降级（不猜、不补 0）。
 * `label` 是**机读 kind**（`actual_confirmed` 等），中文文案归 UI（L1-007）。
 */
export interface DefenseResolutionView {
  candidates: Array<{
    name: string;
    type: string;
    reduction: number;
    counter?: { kind: 'same_power' | 'fixed'; power?: number };
    count: number;
    share: number;
    observed: boolean;
    prefill: boolean;
  }>;
  exact: boolean;
  label: string;
}

export function battleResolveDefenseCandidates(input: {
  source: string;
  actual: Array<Record<string, unknown>>;
  pool: Array<Record<string, unknown>>;
  assumeExact: boolean;
}): DefenseResolutionView | null {
  try {
    const fn = requireWasm().battle_resolve_defense_candidates;
    if (!fn) return null;
    const raw = fn(JSON.stringify(input));
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const parsed = JSON.parse(raw) as DefenseResolutionView & { error?: string };
    if (!parsed || parsed.error || !Array.isArray(parsed.candidates)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * ADR-316 D3（2026-11-08）：受击威胁表（Rust 单点 `panel_content::threat_ko_rows`）。
 *
 * 与 FFI `threat_ko_rows_json` 同名同义（L1-012/L1-016）：入参 = 引擎逐技伤害预览行
 * （`[{name,damage,hpPercentMin,hpPercentMax}]`）+ 受击方当前 HP；出参 = 已按伤害降序
 * 截断前 4 的渲染行。**调用端禁止再排序/截断/换单位**。
 *
 * 旧产物无该导出 / 解析失败 → 空数组（不补 0、不猜，L1-019）。
 */
export function battleThreatKoRows(
  items: Array<{
    name?: string;
    damage?: number;
    hp_percent_min?: number;
    hp_percent_max?: number;
    hpPercentMin?: number;
    hpPercentMax?: number;
  }>,
  myHp: number | null,
): Array<{
  name: string;
  damage: number;
  min: number;
  max: number;
  hpPctMin: number;
  hpPctMax: number;
  koTurns: number | null;
}> {
  if (!Array.isArray(items) || items.length === 0) return [];
  try {
    const fn = requireWasm().battle_threat_ko_rows;
    if (!fn) return [];
    // 入参归一：wasm 侧按 camelCase 反序列化（`hpPercentMin/Max`），引擎预览行是 snake_case。
    const payload = items.map((it) => ({
      name: typeof it?.name === 'string' ? it.name : '',
      damage: Math.round(Number(it?.damage ?? 0)) || 0,
      hpPercentMin: Number(it?.hpPercentMin ?? it?.hp_percent_min ?? 0) || 0,
      hpPercentMax: Number(it?.hpPercentMax ?? it?.hp_percent_max ?? 0) || 0,
    }));
    const raw = fn(JSON.stringify(payload), myHp);
    if (typeof raw !== 'string' || raw.length === 0) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return []; // {"error":...} 形态 ⇒ 空表降级
    return parsed as ReturnType<typeof battleThreatKoRows>;
  } catch {
    return [];
  }
}

/**
 * 面板呈现快照（ADR-351 P3 · Batch C 消费迁移，2026-11-17）。
 *
 * 与 core/wasm `battle_panel_snapshot` 同名同义（L1-012）：入参 = `PanelInput` 契约
 * JSON（camelCase；v2 新增输入全部可选带默认 ⇒ v1 形态旧调用零改动），出参 =
 * `PanelSnapshot` JSON（每字段 `{value,source,reason}` 三态）。**UI 只允许渲染本
 * 快照，禁止再自行合并各源**（L1-003 / L1-016）。
 *
 * 失败语义（快照缺席，调用端按 unknown 渲染、不崩）：
 * - wasm 未就绪 / 旧产物无该导出 / 内部抛错 → `null`；
 * - Rust 侧解析失败 → `{"error":"invalid_input",…}` 原样透传（调用端识别 `error`
 *   键后按缺席处理，不回落本地推导副本）。
 */
export function battlePanelSnapshot(inputJson: string): string | null {
  try {
    const fn = requireWasm().battle_panel_snapshot;
    if (!fn) return null;
    const raw = fn(inputJson);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * LLM 军师讲解上下文（ADR-071 S1 · ContextBuilder，讲解档）。
 *
 * 与 core/wasm `advisor_context` 同名同义（L1-012）：从引擎会话态提取 A/B/C/D/F
 * 分块 + provenance 四值标注，返回文档 JSON（`system_prompt` / `user_prompt`
 * 开箱即用；前端零拼装）。[input] 只携带同窗口会话外语料（engine_advice /
 * revealed_skills / history_lines / popular_builds）。
 * WASM 未就绪 / 无活动会话 → null（调用方按空态降级）。
 */
export interface AdvisorContextInput {
  enemy_config_source?: 'seed_default' | 'protocol';
  /** S3 深度参与档（opt-in；默认 explain） */
  mode?: 'explain' | 'deep';
  /** D2：先验注入开关（默认 false = MCTS/value_net 不进上下文） */
  include_engine_prior?: boolean;
  engine_advice?: unknown;
  opponent_prior?: unknown;
  revealed_skills?: string[];
  revealed_traits?: string[];
  popular_builds?: Record<string, unknown>;
  history_lines?: string[];
  max_history?: number;
  /** RM-LINEUP-007 B：我方队卡剧本原始 JSON（`team_gamescript/v1`；缺省不渲染计划块） */
  my_gamescript?: string | null;
}

export interface DeepDecisionResult {
  status: 'accepted' | 'fallback';
  final_action: string | null;
  record: Record<string, unknown>;
}

export function deepDecisionValidate(
  llmOutput: string,
  enginePick: string | null,
  enemyConfigSource: string,
): DeepDecisionResult | null {
  try {
    const fn = requireWasm().deep_decision_validate;
    if (!fn) return null;
    const raw = fn(llmOutput, enginePick, enemyConfigSource);
    if (!raw || typeof raw !== 'object') return null;
    return fromWasmValue(raw) as unknown as DeepDecisionResult;
  } catch {
    return null;
  }
}

/** serde_wasm_bindgen 把 map 序列化为 JS Map——递归归一化为普通对象（F4 契约面）。 */
function fromWasmValue(v: unknown): unknown {
  if (v instanceof Map) {
    const o: Record<string, unknown> = {};
    for (const [k, val] of v.entries()) o[k] = fromWasmValue(val);
    return o;
  }
  if (Array.isArray(v)) return v.map(fromWasmValue);
  return v;
}

export function advisorContext(input: AdvisorContextInput): Record<string, unknown> | null {
  try {
    const fn = requireWasm().advisor_context;
    if (!fn) return null;
    const raw = fn(input as Record<string, unknown>);
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── RM-LINEUP-007 B：我方剧本计划线（浮窗展示；纯逻辑在 Rust team_plan） ──

export interface TeamPlanObservedAction {
  kind: string;
  text: string;
  skill_id?: number | null;
  switch_to_name?: string | null;
}

export interface TeamPlanLineStepView {
  index: number;
  label: string;
  state: 'done' | 'current' | 'deviated' | 'todo';
}

export interface TeamPlanLineDeviationView {
  step_index: number;
  expected: string;
  actual: string;
}

export interface TeamPlanLineView {
  status: string;
  total: number;
  current_index: number | null;
  current_label: string | null;
  current_detail: string | null;
  completed: boolean;
  steps: TeamPlanLineStepView[];
  deviation: TeamPlanLineDeviationView | null;
  warnings: string[];
}

export function teamPlanLine(
  myGamescript: string,
  observedActions: TeamPlanObservedAction[],
): TeamPlanLineView | null {
  try {
    const fn = (requireWasm() as unknown as {
      team_plan_line_json?: (script: string, actionsJson: string) => string;
    }).team_plan_line_json;
    if (!fn) return null;
    const raw = fn(myGamescript, JSON.stringify(observedActions));
    if (!raw || raw === 'null') return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as TeamPlanLineView) : null;
  } catch {
    return null;
  }
}

/**
 * RM-LINEUP-007 B：把当前计划步搜索偏置提示写入 wasm 会话。
 *
 * 纯逻辑在 Rust `battle_ai::team_plan::plan_prior_hint`（与计划线共享推进状态机）；
 * 只软偏置搜索根层（不写真值/不限制合法集）。旧 wasm 缺导出 / 异常 ⇒ null（不阻断军师）。
 */
export function advisorSetPlanPrior(
  myGamescript: string,
  observedActions: TeamPlanObservedAction[],
): string | null {
  try {
    const fn = (requireWasm() as unknown as {
      advisor_set_plan_prior?: (script: string, actionsJson: string) => string;
    }).advisor_set_plan_prior;
    if (!fn) return null;
    const raw = fn(myGamescript, JSON.stringify(observedActions));
    return raw && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

// ── G4 注入闭环（E-8 · 与 FFI 同名同义，L1-012） ──

/**
 * 对局中原位补槽：把某侧某槽精灵整体替换为识别 / 修正出的确定精灵。
 *
 * 与 core/ffi `upsert_side_pet` 同名同义（L1-012）：占位保位（仅替换已存在槽位、
 * 沿用 instance_id、不追加）、`is_placeholder` 按入参置位、技能池与 team_spec/pets
 * 双写同步。[petJson] 为 SnapPet 快照契约（battleStart 同款单只精灵 JSON）。
 * 返回替换后的完整状态 JSON 对象；越界 / 无活动会话 / WASM 未就绪 → null（调用方降级）。
 *
 * [origin]（RM-REC-001 · L1-020，2026-11-10 收窄）：本条写入的真值来源，必填第一参
 * （`TruthOrigin` = protocol | engine | config，见 `lib/truthOrigin.ts`）。`tsc` 会拒绝
 * 证据通道来源（vision / ocr / manual）——「识别出的确定精灵」若来自视觉/OCR 取样，
 * 不得经本函数写入（只允许冲突检测与校准提示留痕）。
 */
export function upsertSidePet(
  origin: TruthOrigin,
  sideIdx: number,
  petIdx: number,
  petJson: string,
): Record<string, unknown> | null {
  void origin; // 纯编译期收窄（TruthOrigin 拒绝证据通道来源）；wasm ABI 不收来源串
  try {
    const fn = requireWasm().upsert_side_pet;
    if (!fn) return null;
    const raw = fn(sideIdx, petIdx, petJson);
    if (raw == null) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
  } catch {
    return null;
  }
}

/**
 * 回写技能槽：把横幅 / 技能面板确认的真实技能替换进引擎某侧某精灵的技能槽。
 *
 * 与 core/ffi `replace_runtime_skill` 同名同义（L1-012）：`slotIdx` 原位替换 / 追加
 * （<7 槽），同时写 spec.skills（导出源）与 carried_skills_override（演算源）。
 * 返回替换后的完整状态 JSON 对象；越界（空档 / 超 7 槽）/ 无活动会话 / WASM 未就绪
 * → null（调用方降级）。
 *
 * [origin]（RM-REC-001 · L1-020，2026-11-10 收窄）：本条写入的真值来源，必填第一参
 * （`TruthOrigin` = protocol | engine | config，见 `lib/truthOrigin.ts`）。`tsc` 会拒绝
 * 证据通道来源（vision / ocr / manual）——技能栏 OCR / 横幅视觉取样不得经本函数写入。
 */
export function replaceRuntimeSkill(
  origin: TruthOrigin,
  sideIdx: number,
  petIdx: number,
  slotIdx: number,
  skillJson: string,
): Record<string, unknown> | null {
  void origin; // 纯编译期收窄（TruthOrigin 拒绝证据通道来源）；wasm ABI 不收来源串
  try {
    const fn = requireWasm().replace_runtime_skill;
    if (!fn) return null;
    const raw = fn(sideIdx, petIdx, slotIdx, skillJson);
    if (raw == null) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
  } catch {
    return null;
  }
}

/**
 * **整面**写入某侧某宠的携带技能面（2026-11-01）。
 *
 * 与 {@link replaceRuntimeSkill} 的差异 = 面级重建：后者逐槽替换/追加，引擎原有更长的
 * 技能面（图鉴学习面 / 进化追加）会留下尾巴；本函数按入参长度重建整面，**多余槽截断**
 * ——「场上精灵没变但技能变成图鉴兜底」的根因收口（实机 2026-11-01）。
 *
 * 与 core/ffi `set_carried_skills` 同名同义（L1-012）：同时写 spec.skills（导出源）与
 * carried_skills_override（演算源）。空数组 / 超 7 条 / 无活动会话 / WASM 未就绪 → null。
 *
 * [origin]（RM-REC-001 · L1-020，2026-11-10 收窄）：本条写入的真值来源，必填第一参
 * （`TruthOrigin` = protocol | engine | config，见 `lib/truthOrigin.ts`）。`tsc` 会拒绝
 * 证据通道来源（vision / ocr / manual）——视觉整面确认不得经本函数写入。
 */
export function setCarriedSkills(
  origin: TruthOrigin,
  sideIdx: number,
  petIdx: number,
  skillsJson: string,
): Record<string, unknown> | null {
  void origin; // 纯编译期收窄（TruthOrigin 拒绝证据通道来源）；wasm ABI 不收来源串
  try {
    const fn = requireWasm().set_carried_skills;
    if (!fn) return null;
    const raw = fn(sideIdx, petIdx, skillsJson);
    if (raw == null) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
  } catch {
    return null;
  }
}

// ── M4 对手建模（敌手倾向 / 敌方预测，真实观测 + 敌侧 MCTS） ──

/** 5 战术风格（对齐 Rust TacticalStyle / Flutter TacticalStyle.name+label）。 */
export type EnemyStyleKey =
  | 'aggressive'
  | 'stall'
  | 'disruptive'
  | 'sweeper'
  | 'pivot';

/** 敌方近期动作观测（label=技能名/「换人→精灵名」/「仅共鸣」）。 */
export interface EnemyActionView {
  label: string;
  kind: 'attack' | 'switch' | 'other';
}

/** 敌手倾向汇总（对齐 Flutter TendencyAnalysis：主/次风格 + 概率 + 置信 + 建议）。 */
export interface EnemyTendencyView {
  primary_style: EnemyStyleKey;
  primary_style_label: string;
  primary_probability: number;
  secondary_style: EnemyStyleKey;
  secondary_style_label: string;
  secondary_probability: number;
  confidence: 'low' | 'medium' | 'high';
  confidence_label: string;
  suggestion: string;
}

/** 军师「博弈倾向」数据：本局贝叶斯观测汇总。 */
export interface EnemyModelSummaryView {
  observed_turns: number;
  history: EnemyActionView[];
  tendency: EnemyTendencyView;
  /** ADR-135 P1-c：局内习惯**聚合快照**（随对局按 role id 落库的"博弈习惯画像"原料；
   *  聚合计数非逐回合轨迹；kinds 序 = [攻击, 换人, 其他]）。旧 wasm 产物无此键 ⇒ 缺席。 */
  habit?: {
    schema: string;
    observedTurns: number;
    kinds: [number, number, number];
    lowHpKinds: [number, number, number];
    identitiesDistinct: number;
    topIdentities: Array<{ id: string; count: number }>;
  };
}

/** 敌方预测单条（概率 = 敌侧 MCTS visits 占比）。 */
export interface EnemyPredictionItem {
  name: string;
  probability: number;
  threat_level: 'low' | 'medium' | 'high';
}

/** 军师「敌方预测」数据：Top-3 + 置信度（置信 = topProb×0.7 + min(visits/800,1)×0.3）。 */
export interface EnemyPredictionView {
  predictions: EnemyPredictionItem[];
  confidence: number;
}

/**
 * 军师「博弈倾向」：查询本局敌手模型（5 战术风格贝叶斯后验，真实观测）。
 * WASM 未就绪 / 无活动会话 / 未观测到敌方动作 → null（调用方按「数据不足」渲染）。
 */
export function battleEnemyModelSummary(): EnemyModelSummaryView | null {
  try {
    const fn = requireWasm().battle_enemy_model_summary;
    if (!fn) return null;
    const raw = fn();
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? (obj as EnemyModelSummaryView) : null;
  } catch {
    return null;
  }
}

/**
 * 军师「敌方预测」：对敌侧（side 1）跑 MCTS 得到 Top-3 动作分布。
 * [aiGrade] 空串用会话 AI 等级；WASM 未就绪 / 无可用搜索 → null。
 */
export function battleEnemyPredictionSummary(
  aiGrade: string = 'Free',
): EnemyPredictionView | null {
  try {
    const fn = requireWasm().battle_enemy_prediction_summary;
    if (!fn) return null;
    const raw = fn(aiGrade);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? (obj as EnemyPredictionView) : null;
  } catch {
    return null;
  }
}

/**
 * OCR 文本繁→简归一化（名字类精确比对兜底）。
 *
 * 游戏美术字体把简体字渲染成繁体字形时 OCR 会按**字形**输出繁体（真机实证：
 * 结算界面「無敵戰神DQ」被识别为繁体，而各端持有的玩家名 / 精灵名是简体），
 * 直接用 `===` 比对会静默落 draw——游戏无平局，等价于判定失败。
 *
 * 单一真相源 = Rust `battle_ai::text_normalize`（L1-018），经 WASM 下发；只做
 * 繁→简单字映射，不做空白 / 标点 / 大小写 / 编辑距离。调用方须**对两侧同时**
 * 归一化后再比对，且仅用于比对键，不得覆盖展示原文。
 *
 * WASM 未就绪 / 旧产物缺该导出 → 原样返回（退化为严格比对，不引入新失败面）。
 */
export function normalizeTradToSimp(text: string): string {
  try {
    const fn = requireWasm().normalize_trad_to_simp;
    if (!fn) return text;
    return fn(text);
  } catch {
    return text;
  }
}

// ── 伤害预览（批1 呈现层闭环 2026-09-22 · 与 FFI preview_skill_damages_v2 同语义） ──

/** 单技能伤害预览项（镜像 DTO mostLikely/min/max/hpPct 的数据源）。 */
export interface SkillDamagePreviewItem {
  /** 技能槽下标（与快照 skills 下标对齐） */
  index: number;
  name: string;
  power: number;
  type: string;
  category: string;
  /** 最可能伤害（绝对值，当前会话状态演算） */
  damage: number;
  /** 最可能伤害占受击方 max_hp 百分比（1 位小数） */
  hp_percent: number;
  /** 伤害百分比下界（受击方配置未知时 Rust 全枚举 IV×性格聚合；配置确定时 = hp_percent） */
  hp_percent_min: number;
  /** 伤害百分比上界 */
  hp_percent_max: number;
  /** 2026-10-19：应对成功时本技能伤害（引擎同链路；含应对威力%修正/固定加成）。 */
  counter_damage?: number;
  /** 应对成功伤害占受击方 max_hp 百分比（1 位小数）。 */
  counter_hp_percent?: number;
  counter_hp_percent_min?: number;
  counter_hp_percent_max?: number;
  /** 本技能是否存在应对成功威力加成（false = 无应对条件/无加成）。 */
  counter_capable?: boolean;
  is_choice_skill: boolean;
  /**
   * 连击段数（2026-10-11 连击总量口径）：damage / hp_percent* = **单次伤害 × hit_count**，
   * 段数引擎派生（`derive_hit_count`，与实时结算同源）；非连击技能恒 1。
   * 旧 WASM 产物缺该键 → 调用方按 1 兜底。
   */
  hit_count?: number;
  /**
   * 2026-10-20（ADR-170 / 落雷显示）：**引擎实际参与伤害计算的有效威力**——
   * 基础威力 × 技能威力倍率 + 固定加威 + 永久 power_delta（落雷每离场 +40）。
   * 面板展示「35 → 75」用这个值，不要用图鉴基础威力。
   */
  effective_power?: number;
  /** 永久威力增量累计（落雷/成长类机制；0 = 无累计，旧 WASM 缺键按 0 兜底）。 */
  power_delta?: number;
  /**
   * ADR-457：星陨引爆构成（攻击技 + 非幻系 + 目标有星陨层时才返回；
   * 旧 WASM / 无星陨层 ⇒ null/缺省，UI 不出层数块）。
   * 公式全部在 Rust `starfall_preview` 单点，TS 只消费。
   */
  starfall_damage?: number | null;
  starfall_base_stacks?: number | null;
  starfall_extra_stacks?: number | null;
  starfall_stacks?: number | null;
  starfall_applied?: boolean | null;
  combined_damage?: number | null;
  /** 合计占受击方**当前 HP** 百分比（斩杀口径；与 max_hp 的 hp_percent 分开）。 */
  combined_hp_percent?: number | null;
  required_starfall_layers?: number | null;
  lethal?: boolean | null;
  /** ADR-457：应对成功视图的星陨构成（字段同基线上；缺省 = 无应对分支/旧 wasm）。 */
  counter_starfall_damage?: number | null;
  counter_starfall_stacks?: number | null;
  counter_starfall_applied?: boolean | null;
  counter_combined_damage?: number | null;
  counter_combined_hp_percent?: number | null;
  counter_required_starfall_layers?: number | null;
  counter_lethal?: boolean | null;
}

/**
 * 会话伤害预览：视角方（[sideIdx]）当前出战精灵逐技能打对侧当前出战。
 *
 * 数值单一真相源 = Rust 引擎（`calculate_skill_damage` 真实伤害链路 + 受击方
 * IV×性格 3750 组合全枚举聚合范围），TS 不复制公式（L1-018）。
 * damage / hp_percent* = 单次伤害 × 连击段数（`hit_count`，段数与实时结算同源）。
 * WASM 未就绪 / 无活动会话 / 旧产物缺导出 → []（调用方按「无预览」降级）。
 */
export function battlePreviewSkillDamages(sideIdx: number): SkillDamagePreviewItem[] {
  try {
    const fn = requireWasm().battle_preview_skill_damages;
    if (!fn) return [];
    const raw = fn(sideIdx);
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SkillDamagePreviewItem[]) : [];
  } catch {
    return [];
  }
}

/**
 * ADR-457：带回合末结算的逐技预览。旧 wasm 缺 v2 导出 ⇒ 回落 v1（无星陨字段）。
 * `settlementDamage` = 受击方协议真值覆盖后的 DoT 合计；只参与「合计/所需层数」。
 */
export function battlePreviewSkillDamagesV2(
  sideIdx: number,
  settlementDamage: number,
  starfallLayers = -1,
): SkillDamagePreviewItem[] {
  try {
    const fn = requireWasm().battle_preview_skill_damages_v2;
    if (!fn) return battlePreviewSkillDamages(sideIdx);
    const raw = fn(
      sideIdx,
      Math.max(0, Math.round(settlementDamage)),
      Number.isFinite(starfallLayers) ? Math.round(starfallLayers) : -1,
    );
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SkillDamagePreviewItem[]) : [];
  } catch {
    return [];
  }
}

/** 听桥/硬门反击伤害预览（[sideIdx] = 携带防御技能的一方；威力 = 被应对技能威力）。 */
export interface CounterDamagePreview {
  damage: number;
  damage_min: number;
  damage_max: number;
  hp_percent: number;
  hp_percent_min: number;
  hp_percent_max: number;
}

export function battlePreviewCounterDamage(sideIdx: number, power: number): CounterDamagePreview | null {
  try {
    const fn = requireWasm().battle_preview_counter_damage;
    if (!fn || power <= 0) return null;
    const raw = fn(sideIdx, power);
    if (!raw || raw === 'null') return null;
    return JSON.parse(raw) as CounterDamagePreview;
  } catch {
    return null;
  }
}

// ── E1/E2（ADR-206 D6）：假设技能三场景预览 + 候选威胁排序 ──

/** E1 候选防御技（前端装配层传入，引擎按减伤通道演算）。 */
export interface DefenseCandidateInput {
  name: string;
  reduction: number;
}

/** E1 三场景结果（battle_preview_skill_variants 出参；ok=false 时其余字段缺省）。 */
export interface SkillVariantsPreview {
  ok: boolean;
  reason?: string;
  range_source?: 'none' | 'belief' | 'enumerate';
  normal?: {
    damage: number;
    hp_percent: number;
    hp_percent_min: number;
    hp_percent_max: number;
    hit_count: number;
    effective_power: number;
  };
  counter?: {
    damage: number;
    hp_percent: number;
    hp_percent_min: number;
    hp_percent_max: number;
  } | null;
  after_defense?: Array<{
    name: string;
    reduction: number;
    damage: number;
    hp_percent: number;
    hp_percent_min: number;
    hp_percent_max: number;
  }>;
}

/**
 * ★ 2026-12-02（用户新功能）：防御技能格 → 对方攻击技「被此防御技挡下」的伤害范围。
 *
 * 由主窗用 `battle_preview_skill_variants` 逐条对方攻击技演算（`after_defense` 单条），
 * 前端不做任何乘算。`hp_percent_*` 以**防御方最大 HP** 为分母（引擎口径）。
 * 形状与 `SkillVariantsPreview` 不同 ⇒ 浮窗按 `defense_skill` 键存在与否分流渲染。
 */
export interface DefenseScenarioRow {
  /** 对方攻击技名。 */
  name: string;
  /** 防御技减伤比例 0~1（引擎回执原样）。 */
  reduction: number;
  damage: number;
  hp_percent: number;
  hp_percent_min: number;
  hp_percent_max: number;
}

export interface DefenseScenarioPreview {
  ok: true;
  defense_skill: string;
  reduction: number;
  rows: DefenseScenarioRow[];
}

/**
 * E1：假设技能三场景预览。skillJson 为 SnapSkill 形状
 * （name/power/type/category/energy_cost…），候选技能不必在 runtime_skills 里。
 * wasm 未就绪/解析失败 → null（调用方降级不显示，不编数字）。
 */
/** E1 三场景演算的详细结果（ADR-404 F：把引擎的拒算原因带到调用方，文案才能如实）。 */
export interface SkillVariantsDetailed {
  preview: SkillVariantsPreview | null;
  /**
   * 拒算原因码：引擎 `reason` **原样透传**（如 `active pet not combatant` / `no active pet`）；
   * 链路侧用 `wasm_unavailable` / `empty_response` / `engine_rejected`。有 preview 时为 null。
   */
  reason: string | null;
}

/**
 * E1 三场景演算（带拒算原因，ADR-404 F）。
 *
 * 旧包装在 `ok:false` 时直接返回 null，把引擎给出的 `reason` 丢掉 ⇒ 浮窗弹层只能显示一句
 * 笼统的「wasm 未就绪或无会话」；而实机最常见的拒因是**阵亡换人间隙**（任一侧出战位不可战），
 * 与 wasm 就绪与否无关。原因码由调用方映射成人话，本层不改写、不翻译。
 */
export function battlePreviewSkillVariantsDetailed(
  attackerSide: number,
  skillJson: object,
  defenseCandidates: DefenseCandidateInput[],
): SkillVariantsDetailed {
  try {
    const fn = requireWasm().battle_preview_skill_variants;
    if (!fn) return { preview: null, reason: 'wasm_unavailable' };
    const raw = fn(attackerSide, JSON.stringify(skillJson), JSON.stringify(defenseCandidates ?? []));
    if (!raw) return { preview: null, reason: 'empty_response' };
    const parsed = JSON.parse(raw) as (SkillVariantsPreview & { reason?: unknown }) | null;
    if (parsed && parsed.ok) return { preview: parsed, reason: null };
    return {
      preview: null,
      reason: parsed && typeof parsed.reason === 'string' && parsed.reason ? parsed.reason : 'engine_rejected',
    };
  } catch {
    return { preview: null, reason: 'wasm_unavailable' };
  }
}

export function battlePreviewSkillVariants(
  attackerSide: number,
  skillJson: object,
  defenseCandidates: DefenseCandidateInput[],
): SkillVariantsPreview | null {
  return battlePreviewSkillVariantsDetailed(attackerSide, skillJson, defenseCandidates).preview;
}

/** E2 威胁行（battle_rank_enemy_skill_candidates 出参）。 */
export interface ThreatCandidateRow {
  index: number;
  name: string;
  category: string;
  power: number;
  energy_cost: number;
  damage: number;
  hp_percent: number;
  counter_capable: boolean;
  threat_score: number;
  threat_reasons: string[];
}

/**
 * E2：敌方候选技能威胁排序（三段威胁分取最大，降序）。
 * candidates 为 SnapSkill 形状数组（装配层组池：闭集 − 已观测 ＋ 常见/威胁/随机）。
 * wasm 未就绪 → null（降级：按携带率先验序展示，不标威胁分）。
 */
export function battleRankEnemySkillCandidates(
  sideIdx: number,
  candidates: object[],
): ThreatCandidateRow[] | null {
  try {
    const fn = requireWasm().battle_rank_enemy_skill_candidates;
    if (!fn || !Array.isArray(candidates) || candidates.length === 0) return null;
    const raw = fn(sideIdx, JSON.stringify(candidates));
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as ThreatCandidateRow[]) : null;
  } catch {
    return null;
  }
}

/** ADR-404 G+H：`battle_preview_skills_against` 出参行（与入参同序）。 */
export interface SkillAgainstRow {
  name: string;
  power: number;
  type: string;
  category: string;
  damage: number;
  hp_percent: number;
  counter_damage: number;
  counter_hp_percent: number;
  hit_count: number;
  counter_capable: boolean;
}

/** ADR-404 G+H：预估结果（统一信封；失败带原因码，调用方如实显示不可算）。 */
export interface SkillsAgainstResult {
  ok: boolean;
  /** `wasm_unavailable` / `empty_response` / `engine_rejected`（链路）或引擎原码（如 `pet not combatant`）。 */
  reason?: string;
  rows: SkillAgainstRow[];
}

/** ADR-404 G+H：`battle_preview_wish_threat` 出参（`ok` 时带取得最高威胁的属性）。 */
export interface WishThreatResult {
  ok: boolean;
  reason?: string;
  /** 引擎属性键（如 `fighting`）；界面标注「威胁最高·X系」。 */
  element?: string;
  damage?: number;
  hp_percent?: number;
  counter_damage?: number;
  counter_hp_percent?: number;
}

/**
 * ADR-404 G+H：「若该侧第 `attackerPetIdx` 只精灵对对方第 `defenderPetIdx` 只精灵使用 `skills`
 * （SnapSkill 形状）」。候选技能**不在携带面**、受击方**在场下**都能算——随机技候选按
 * 「对所选精灵的预估伤害」排序用。L1-018：数值全在引擎（`boundary_common::preview::skills_against`）。
 * WASM 未就绪 / 旧包缺导出 ⇒ `ok:false`（`wasm_unavailable`），调用方不编数字。
 */
export function battlePreviewSkillsAgainst(
  side: 'my' | 'enemy',
  attackerPetIdx: number,
  defenderPetIdx: number,
  skills: object[],
): SkillsAgainstResult {
  const unavailable = (reason: string): SkillsAgainstResult => ({ ok: false, reason, rows: [] });
  try {
    const fn = requireWasm().battle_preview_skills_against;
    if (!fn) return unavailable('wasm_unavailable');
    if (!Array.isArray(skills) || skills.length === 0) return unavailable('empty_response');
    const raw = fn(side, attackerPetIdx, defenderPetIdx, JSON.stringify(skills));
    if (!raw) return unavailable('empty_response');
    const parsed = JSON.parse(raw) as (SkillsAgainstResult & { rows?: unknown }) | null;
    if (!parsed || typeof parsed !== 'object') return unavailable('empty_response');
    if (!parsed.ok) {
      return {
        ok: false,
        reason: typeof parsed.reason === 'string' && parsed.reason ? parsed.reason : 'engine_rejected',
        rows: [],
      };
    }
    const rows = Array.isArray(parsed.rows) ? (parsed.rows as SkillAgainstRow[]) : [];
    return { ok: true, rows };
  } catch {
    return unavailable('wasm_unavailable');
  }
}

/**
 * ★ ADR-423 P0.5：**薄预估**（不依赖引擎会话的只读伤害估算）。
 *
 * 输入 = 攻/防有效六维（含能力等级）+ 技能威力/系别/分类/段数；输出带 `assumptions`。
 * **只读展示**：禁止回灌引擎 / 军师 / 合法动作。WASM 未就绪 / 旧包缺导出 ⇒ null。
 */
export interface QuickDamageResult {
  ok: boolean;
  reason?: string;
  damage?: number;
  total_damage?: number;
  hp_percent?: number;
  assumptions?: string[];
}

export function battleQuickDamage(json: string): QuickDamageResult | null {
  try {
    const fn = requireWasm().battle_quick_damage;
    if (!fn) return null;
    const raw = fn(json);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuickDamageResult | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * ADR-404 G+H：敌方愿力冲击「威胁最高」——不读取敌方隐藏血脉（游戏内不可见），对全部属性
 * 各算一遍取应对成功伤害最大者并带回属性。首领血脉 / 不可战 / 无会话 ⇒ `ok:false`。
 */
export function battlePreviewWishThreat(
  side: 'my' | 'enemy',
  attackerPetIdx: number,
  defenderPetIdx: number,
): WishThreatResult {
  try {
    const fn = requireWasm().battle_preview_wish_threat;
    if (!fn) return { ok: false, reason: 'wasm_unavailable' };
    const raw = fn(side, attackerPetIdx, defenderPetIdx);
    if (!raw) return { ok: false, reason: 'empty_response' };
    const parsed = JSON.parse(raw) as (WishThreatResult | null);
    if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'empty_response' };
    return parsed.ok
      ? parsed
      : { ok: false, reason: typeof parsed.reason === 'string' && parsed.reason ? parsed.reason : 'engine_rejected' };
  } catch {
    return { ok: false, reason: 'wasm_unavailable' };
  }
}

/** E8 速度线单槽（`battle_speed_line` 出参；已知侧 speed 有值，未知侧区间有值）。 */
export interface SpeedLineRow {
  slot: number;
  name: string;
  speed: number | null;
  theory_min: number | null;
  theory_max: number | null;
  belief_min: number | null;
  belief_max: number | null;
  /** 是否被观测收窄（信念生效）。 */
  narrowed: boolean;
}

/**
 * E8：速度线数据（某侧 6 槽）。
 *
 * 客户端禁自算区间（L1-018）：理论区间 = 引擎按 IV 0..=60 × 速度性格方向枚举，
 * 收窄区间 = 敌方信念解集极值。wasm 未就绪 → null（调用方降级为「无数据」）。
 */
export function battleSpeedLine(sideIdx: number): SpeedLineRow[] | null {
  try {
    const fn = requireWasm().battle_speed_line;
    if (!fn) return null;
    const raw = fn(sideIdx);
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as SpeedLineRow[]) : null;
  } catch {
    return null;
  }
}

/** E4 敌方动作价值单行（`battle_enemy_action_values` 出参）。 */
export interface EnemyActionValueRow {
  action_id: string;
  label: string;
  /** 若敌方这么做、我方按最优应对回手时的**我方**胜率 [0,1]。 */
  my_win_rate: number;
  best_response_id: string;
  best_response_label: string;
  best_response_win_rate: number;
}

/** E4 输出（双列同视角；两列都是我方胜率，展示端不做 1−x 翻转）。 */
export interface EnemyActionValues {
  ok: boolean;
  source: string;
  build_ms: number;
  my_action_count: number;
  /** 按 my_win_rate 升序（引擎已排序）。 */
  enemy_actions: EnemyActionValueRow[];
}

/**
 * E4：敌方动作价值表（ADR-206 D4）。
 *
 * 引擎用支付矩阵派生（`values[i][j]` 本身就是我方胜率），因此**不需要**镜像
 * `analyze(side=1)` 再翻转。null = 无会话/矩阵不可构建 → UI 标「暂无价值估算」
 * （禁止用我方动作表反推冒充）。建矩阵跑 rollout，调用方须去抖、勿每帧调用。
 */
export function battleEnemyActionValues(): EnemyActionValues | null {
  try {
    const fn = requireWasm().battle_enemy_action_values;
    if (!fn) return null;
    const raw = fn();
    if (!raw || raw === 'null') return null;
    const parsed = JSON.parse(raw) as EnemyActionValues;
    return parsed && parsed.ok ? parsed : null;
  } catch {
    return null;
  }
}

/** ADR-474 D8：决策点指纹投影的一项（`battle_state_projection_json` 出参）。 */
export interface FingerprintFieldView {
  key: string;
  value: string;
}

/** ADR-474 D8：当前决策点的指纹投影（与 `battleLegalActionsEnvelope` 同坐标系）。 */
export interface StateProjectionView {
  turn: number | null;
  state_fingerprint: string;
  fields: FingerprintFieldView[];
  /**
   * 引擎投影 `fields` 里被门面丢弃的非 `{key,value}` 项数（L1-019：收窄必须可观测，
   * 不能让「部分字段坏」静默变成「字段更少的正常投影」——被丢键的差异会显示成 ∅）。
   */
  droppedFields: number;
}

/**
 * ADR-474 D8：当前决策点的指纹投影（只读诊断）。
 * WASM 未就绪 / 旧产物没有这个导出 / 无会话（指纹为 null）⇒ `null`——调用方按
 * 「差异不可用」留痕，不猜（L1-019）。
 */
export function battleStateProjection(): StateProjectionView | null {
  try {
    const fn = (requireWasm() as unknown as {
      battle_state_projection_json?: () => string;
    }).battle_state_projection_json;
    if (!fn) return null;
    const raw = fn();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.state_fingerprint !== 'string') return null;
    const rawFields: unknown[] = Array.isArray(parsed.fields) ? (parsed.fields as unknown[]) : [];
    const fields = rawFields.filter(
      (f): f is FingerprintFieldView =>
        !!f &&
        typeof f === 'object' &&
        typeof (f as { key?: unknown }).key === 'string' &&
        typeof (f as { value?: unknown }).value === 'string',
    );
    return {
      turn: typeof parsed.turn === 'number' ? parsed.turn : null,
      state_fingerprint: parsed.state_fingerprint,
      fields,
      droppedFields: rawFields.length - fields.length,
    };
  } catch {
    return null;
  }
}

/** ADR-474 D8：两份指纹投影的差异结果（`battle_fingerprint_diff_json` 出参）。 */
export interface FingerprintDiffView {
  ok: boolean;
  turn?: number;
  prev_fingerprint?: string;
  state_fingerprint?: string;
  changed?: Array<{ key: string; from: string | null; to: string | null }>;
  error?: string;
}

/**
 * ADR-474 D8：当前会话状态 vs 调用方留存的上一份投影（传 `battleStateProjection()?.fields`）。
 * 旧产物没有这个导出 ⇒ `null`；引擎显式报错（坏入参 / 无会话）原样返回 `ok:false`。
 */
export function battleFingerprintDiff(
  prevFields: readonly FingerprintFieldView[],
): FingerprintDiffView | null {
  try {
    const fn = (requireWasm() as unknown as {
      battle_fingerprint_diff_json?: (prevFieldsJson: string) => string;
    }).battle_fingerprint_diff_json;
    if (!fn) return null;
    const raw = fn(JSON.stringify(prevFields));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    // 形状校验：引擎回 `"null"` / 非对象 ⇒ 显式 bad_response（导出在场但回包异常），
    // 不与「导出缺席」（null）混同；`ok:true` 但 `changed` 不是数组 ⇒ 同样显式报形状。
    if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'bad_response' };
    const v = parsed as FingerprintDiffView;
    if (v.ok === true && !Array.isArray(v.changed)) return { ok: false, error: 'bad_changed_shape' };
    return v;
  } catch {
    return null;
  }
}

/** ADR-097 P2 观测事件结果（Rust `observe_enemy_event` 出参）。 */
export interface ObserveEventResult {
  status: 'applied' | 'contradiction' | 'rejected' | 'not_comparable';
  reason: string;
  belief: {
    solution_count: number;
    applied: number;
    contradictions: number;
    rejected: number;
    last_reason: string;
    extremes: { min: Record<string, number>; max: Record<string, number> } | null;
    /** ADR-401 批A：乘区证据样本数（0/缺省 = 无；比值明细走 battle_enemy_belief_summary）。 */
    multiplier_samples?: number;
  } | null;
}

/**
 * ADR-097 P2：敌方配置信念观测事件（三通道合一，TS 只做转发不做推断，L1-018）。
 * wasm 未就绪 / 旧产物缺导出 → null（调用方按「观测未送达」留痕，不重试）。
 */
export function battleObserveEnemyEvent(eventJson: string): ObserveEventResult | null {
  try {
    const fn = requireWasm().battle_observe_enemy_event;
    if (!fn) return null;
    return JSON.parse(fn(eventJson)) as ObserveEventResult;
  } catch {
    return null;
  }
}

/**
 * ADR-112 防线4：敌方配置信念整体撤回（观测台账重放前置）——清空全部敌方信念，
 * 会话其余状态不动。wasm 未就绪 / 旧产物缺导出 → false（调用方按「撤回未送达」留痕）。
 */
export function battleResetEnemyBeliefs(): boolean {
  try {
    const fn = requireWasm().battle_reset_enemy_beliefs;
    if (!fn) return false;
    return fn();
  } catch {
    return false;
  }
}

/**
 * ADR-514 D2：注入敌方培养预设（单解 seed；严格校验失败引擎返回错误串）。
 * source 为预设来源留痕（如 'formation-l1'/'plaza-l2'），进审计日志。
 *
 * wasm 导出为 `Result<String, JsValue>`：成功返回引擎 JSON 字符串
 * `{"status":"seeded","seed_source":...,"solutions":1}`；失败（校验/无会话/旧产物
 * 缺导出/抛错）统一返回 `{"status":"error","error":...}`——错误显式回传，不静默吞。
 */
export function battleSeedEnemyBelief(
  sideIdx: number, petIdx: number, natureName: string,
  ivHp: number, ivAttack: number, ivMagicAttack: number,
  ivDefense: number, ivMagicDefense: number, ivSpeed: number,
  source: string,
): string {
  try {
    const fn = requireWasm().battle_seed_enemy_belief;
    if (!fn) {
      return JSON.stringify({ status: 'error', error: 'wasm 导出缺失: battle_seed_enemy_belief' });
    }
    return fn(
      sideIdx, petIdx, natureName,
      ivHp, ivAttack, ivMagicAttack, ivDefense, ivMagicDefense, ivSpeed,
      source,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return JSON.stringify({ status: 'error', error: msg || 'battle_seed_enemy_belief 抛出未知错误' });
  }
}

/**
 * ADR-107：KO 回合数（含聚能补偿）——`damage_core::ko_turns_with_focus` 直通
 * （roco-sandbox MIT `calcKoTurns` 移植；语义源注记见 Rust 侧）。
 * 模型假设：初始能量=上限=10，聚能回合 +5。null = 无法 KO / wasm 缺导出。
 */
export function koTurnsWithFocus(
  bestDamage: number,
  defenderHp: number,
  energyCost: number,
): number | null {
  try {
    const fn = requireWasm().ko_turns_with_focus;
    if (!fn) return null;
    return fn(bestDamage, defenderHp, energyCost);
  } catch {
    return null;
  }
}

/** ADR-097 P2 信念读取结果（Rust `enemy_belief_summary` 出参；无会话 → null）。 */
export interface EnemyBeliefSummary {
  side: number;
  pet_slot: number;
  pet_name: string;
  has_belief: boolean;
  solution_count: number;
  applied: number;
  contradictions: number;
  rejected: number;
  last_reason: string;
  extremes: { min: Record<string, number>; max: Record<string, number> } | null;
  /** ADR-514 D2/D3：预设 seed 来源留痕（null = 无预设/已弃置）。 */
  seed_source: string | null;
  /** ADR-514 D3：与观测矛盾计数（≥2 自动弃置预设）。 */
  seed_contradictions: number;
  /**
   * ADR-112 批：加点配置摘要（性格候选 + 逐维个体值区间）——用户口径「呈现实际
   * 加点配置（性格/个体）而非只六维区间」。natures 去重（increased/decreased =
   * 属性键名或 null=中性）；iv_ranges = 全解逐维可行个体值 [min,max] 包络。
   */
  configs: {
    natures: Array<{ increased: string | null; decreased: string | null }>;
    iv_ranges: Record<string, [number, number]>;
  } | null;
  /**
   * ADR-401 批A：乘区证据（矛盾观测的 obs/模型 比值，本端模型 vs 观测的真实差距）。
   * 只读展示/归因用，**不参与**配置解（证据与结论分离，L1-019）；空/旧 wasm 产物
   * 缺字段 ⇒ undefined（消费端按「无乘区证据」降级）。
   */
  multiplier_evidence?: {
    samples: number;
    over: number;
    under: number;
    over_median_ratio: number | null;
    under_median_ratio: number | null;
    items: Array<{
      skill: string;
      observed: number;
      model_min: number;
      model_max: number;
      over: boolean;
      ratio: number;
    }>;
  };
}

/** ADR-097 P2：敌方配置信念读取。wasm 未就绪 / 无会话 → null。 */
export function battleEnemyBeliefSummary(sideIdx: number, petSlot: number): EnemyBeliefSummary | null {
  try {
    const fn = requireWasm().battle_enemy_belief_summary;
    if (!fn) return null;
    const parsed = JSON.parse(fn(sideIdx, petSlot));
    if (!parsed || typeof parsed !== 'object' || !('has_belief' in parsed)) return null;
    // 旧 wasm 产物缺 configs 字段 ⇒ 兜 null（消费端按「无配置摘要」降级）。
    const rec = parsed as Partial<EnemyBeliefSummary> & Record<string, unknown>;
    return {
      ...(rec as EnemyBeliefSummary),
      configs: (rec.configs as EnemyBeliefSummary['configs']) ?? null,
      // 旧 wasm 产物缺 seed 字段 ⇒ 兜 null/0（消费端按「无预设」降级）。
      seed_source: typeof rec.seed_source === 'string' ? rec.seed_source : null,
      seed_contradictions: typeof rec.seed_contradictions === 'number' ? rec.seed_contradictions : 0,
    };
  } catch {
    return null;
  }
}
