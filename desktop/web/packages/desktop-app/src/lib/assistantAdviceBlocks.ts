/**
 * 浮窗④ AI 军师五区块适配层（M2 2-2 · ADR-044 D2）。
 *
 * 职责单一：把 wasm `session_advice()`（与 FFI 同名同义，core/wasm）返回的
 * 五区块 JSON（snake_case，契约 = battle-ai `BattleAdviceOut`）映射为浮窗
 * DTO 的 `OverlayAdvice` 展示字段。**只做字段映射与展示拼接，不做语义组装**
 * ——局面总结/胜率/敌方预测/倾向/风险一律以 Rust 输出为准（设计方案 C.4.3：
 * 弃 TS 自组装，经用户 2026-09-17 授权裁定）。
 *
 * 兜底默认与 Android `BattleViewModel.parseAdvice` 逐字段同口径（L1-012）：
 * enemy prediction 缺省 `{}`、threat_level 缺省 "low"、tendency.confidence
 * 缺省 "low"、confidence_label 缺省 "低"，禁止两端各造默认值。
 *
 * 纯函数、零外部依赖（供 smoke 直测，不拖 wasm/Tauri/i18n）；展示文本在本层
 * 拼接完成（镜像 DTO 承载字符串，浮窗 AdvicePanel 为纯展示）。
 *
 * ✅ 符合 L1-003（语义单源 battle-ai）、L1-012（三端同名同义契约）、L2-011（解析不复刻）
 * ADR-460 D4：动作可展示性 / 平局裁决 / 样本充分性均由 Rust（advisor_presentation.rs）
 * 判定，本层只做字段映射，不再自判。
 */

/** 浮窗④ AI 军师展示字段（镜像 DTO 契约；`degraded` 为 M2 2-3 新增）。 */
export interface OverlayAdvice {
  /** 分析计算中（thinking 态先行推送，结果就绪后二次推送覆盖）。 */
  thinking: boolean;
  /** 局面总结一句话（= situation_summary，Rust 生成）。 */
  summary: string;
  /** 推荐动作展示名（= my_recommendation.best_action，技能名/换上XX/仅共鸣）。 */
  bestAction: string;
  /**
   * 我方推荐动作估算胜率（0~1；= 推荐动作行的 `actions[].display_win_rate`）。
   * **null = Rust 判定样本不足 / 不可展示**（`recommendation_ready === false` 或旧载荷缺值）
   * ——不再兜底成 0（L1-019）。可展示性由 Rust 单点判定，TS 不自判。
   */
  myWinRate: number | null;
  /**
   * 推荐动作优势 Δ（ADR-083）= myWinRate − baseline_win_rate（局面基线 V_root，
   * 单位 = 胜率小数，如 0.032 = +3.2pp）：正值 = 推荐动作相对「按搜索策略走棋」
   * 基线赚到的胜率。null = 引擎未跑真实 MCTS（止损短路/规则兜底）或基线缺失。
   */
  myWinRateDelta: number | null;
  /** 备选动作价值表（2026-10-14 用户口径「任何时候都给操作建议，包括每个操作的价值」——
   *  my_recommendation.alternatives 直取，对齐老 Flutter 悬浮助手呈现）。 */
  alternatives: Array<{ name: string; winRate: number | null }>;
  /** 2026-10-14「item3 做完整」：**全量**动作价值表（action_win_rates + 优势 Δ 联立；
   *  无搜索证据时为空——不编值）。新载荷（Rust `actions`）保持 Q 降序原样，TS 不重排。 */
  actionValues: Array<{
    name: string;
    winRate: number | null;
    delta: number | null;
    actionId: string | null;
    visits: number | null;
    sufficiency: 'insufficient' | 'normal' | 'high_confidence' | null;
  }>;
  /** ADR-460 D4：以下均为 Rust 判定结果的映射，TS 不自判。 */
  bestActionId: string | null;
  bestActionLabel: string;
  /**
   * 2026-12-23 深度档直接接管：最终推荐动作的来源。`'llm'` = 深度档 LLM 选招经
   * `deep_decision_validate` 校验通过后写回主卡（兑现设置页「LLM 在引擎合法动作集内
   * 选招，非法自动回落引擎」文案）；缺省/`'engine'` = 引擎（既有行为，其余两档不变）。
   * 写回仅替换「推荐是哪个动作」；胜率/动作价值表仍为引擎产物（LLM 不产数值）。
   */
  pickedBy?: 'engine' | 'llm';
  /** `pickedBy='llm'` 时的引擎原建议（并列呈现，不丢弃——两源对照）。 */
  engineBestAction?: string | null;
  engineBestActionId?: string | null;
  /**
   * 2026-12-23（用户预览反馈）：军师档位随行（与设置页联动、对局中只展示不可改）——
   * 主卡顶部小字标「当前呈现结果怎么来的」。缺省 = 旧载荷（不显示档位标）。
   */
  advisorMode?: 'local' | 'explain' | 'deep';
  searchStatus: 'running' | 'finished';
  sufficiency: 'insufficient' | 'sufficient' | 'converged' | null;
  recommendationReady: boolean;
  /**
   * ADR-474 D2：载荷是否带 `recommendation_ready` 键（= 新载荷有就绪判定）。
   * 旧载荷没有该键 ⇒ false：保持旧行为（未就绪也发布动作名），不做「永远推演中」误判。
   */
  readinessKnown: boolean;
  simulations: number | null;
  rootVisits: number | null;
  tieBreakApplied: boolean;
  tieBreakNote: string | null;
  minVisitsForRate: number | null;
  sufficientSims: number | null;
  /** 展示名 → 动作主键（`action_id_for`）。ADR-206 D4：军师页主键必须用 action_id
   *  （明/暗分支与共鸣组合的展示名会撞名）；空/缺省 = 旧引擎产物（回落 `name:` 前缀）。 */
  actionIds: Record<string, string>;
  /** 长期期望胜率（混合策略频率加权；null = 未计算——短路/兜底路径）。 */
  longTermWinRate: number | null;
  /** 军师数据状态（2026-10-14 诚实口径）：`ok` = 引擎有输出（三规则短路或 MCTS 全量）；
   *  `unavailable` = `session_advice()` 为 null（引擎无活动会话/已判定终局）——旧实现把
   *  此态伪装成「三规则未触发」+ 胜率 0%（误导；实机 2026-10-14 反馈 item3 根因之一）。 */
  state: 'ok' | 'unavailable';
  /**
   * ADR-263：引擎侧停发理由（机读）。`skill_face_uncalibrated` = 我方出战宠技能面仍是
   * 推测面（图鉴/使用率）——此态**禁止**回落 `localFallbackAdvice`（它会按同一推测面
   * 挑最高威力技，等于绕过引擎硬闸）。null = 无引擎侧停发。
   */
  unavailableReason:
    | 'skill_face_uncalibrated'
    | 'engine_desync'
    /** ★ ADR-459 D3：坐标可对，但决策依赖字段缺失（冷却/蓄力等）——不补齐不推荐。 */
    | 'state_incomplete'
    | 'decision_point_mismatch'
    /**
     * ★ issue #187 裁定 (b)：同一决策点（身份层一致）但**推荐动作已不在当前合法集**
     * （能量被修订拉低 ⇒ 技能非法；或引擎侧技能面更新）——身份层判「同一决策点」，
     * 合法性单独判，与 mismatch 分开记因。
     */
    | 'best_action_illegal'
    /**
     * ★ ADR-450 D4：建议或合法动作集**缺决策点坐标**（不可比）——旧建议同样停发，
     * 与 mismatch 同档但原因不同（不是「已推进」，而是「无法校验」）。
     */
    | 'decision_point_unknown'
    /** ★ ADR-423 D2：能力矩阵判定该模式/该场景不支持军师（如本地模拟无回合流）。 */
    | 'capability_unsupported'
    | null;
  /** ADR-459 P2-1：`state_incomplete` 的机读缺失字段（`missingFields`；其它原因/旧载荷为空）。 */
  unavailableMissingFields: string[];
  /**
   * ADR-298 D4-1：本建议对应的**决策点坐标**（= `my_recommendation.turn` /
   * `state_fingerprint`）。装配端必须与 `battleLegalActionsEnvelope` 比对；
   * 不一致 = 建议与合法集不是同一决策点 ⇒ 停发（`decision_point_mismatch`）。
   * null = 旧引擎产物（无坐标，无法校验——按"未知"处理，不冒充一致）。
   */
  decisionTurn: number | null;
  decisionFingerprint: string | null;
  /**
   * 身份层坐标（issue #187 / ADR-474 §6.2）：= `my_recommendation.identity_fingerprint`
   * （谁在场/谁活着/谁阵亡；hp/energy/冷却校正不改它），旧引擎产物回落 `state_fingerprint`。
   * LLM 管线等「跨决策点生命周期」消费方用本字段判 superseded——修订层变化不再中止在飞
   * 请求。镜像层的 staleness 审计继续用 `decisionFingerprint`（全对全比对，语义正确）。
   */
  decisionIdentityFingerprint: string | null;
  /** ADR-460 D1.5/D7：产出本建议时的决策点事件序号（镜像层装配 DTO 时写入；缺省 = 未知）。 */
  decisionSeq?: number;
  /** 敌方动作预测拼接文本（Top 预测按概率降序，"XX 40% / YY 25%"）。 */
  enemyPrediction: string;
  /**
   * 2026-12-23 命中素材批：敌方预测**结构化保留**（action_id 不再被展示串压缩丢弃）——
   * `enemyPredictionRows.ts` 据此落 predict 行，供「预测 vs 实际」对账（观测素材）。
   * 缺省 = 旧载荷无预测（不落行）。
   */
  enemyPredictions?: Array<{ actionId: string; name: string; probability: number }>;
  /** 博弈倾向拼接文本（"强攻型 40%（置信 低）"）。 */
  tendency: string;
  /**
   * ADR-590：对手倾向有界剥削块（`bounded_exploit/v1`；会话默认开，旧载荷缺省）。
   * 三轴 = EnemyModel 5 风格后验的派生投影（激进=强攻+推队、保守=消耗+干扰、
   * 换人习惯=轮转+换人占比）；gate=open 表示根层针对偏移已生效（λ>0）。
   */
  boundedExploit?: {
    lambda: number;
    budget: number;
    confidence: number;
    nSamples: number;
    gateStatus: 'gate_open' | 'gate_closed';
    gateReason: string;
    aggressiveAxis: number;
    conservativeAxis: number;
    pivotAxis: number;
    switchRate: number;
    observedTurns: number;
  };
  /**
   * ADR-584 P1 后段：均衡安全底展示块（`equity_floor/v1`；默认关，旧载荷缺省）。
   * 纯展示、无决策权；gate=open 表示均衡底偏移读数生效（λ>0）。
   */
  equityFloor?: {
    topClass: string;
    lambda: number;
    confidence: number;
    gateStatus: 'gate_open' | 'gate_closed';
    gateReason: string;
  };
  /** 风险提示（= risk_alert，null → 空串）。 */
  risk: string;
  /** 决策标注（ADR-122 标注层，2026-10-15）= my_recommendation.annotations：
   *  引擎实算的事实提示（击杀威胁/死切机制/禁足/对位），只解释不决策——
   *  取代旧「止损规则清单」三条写死文案（规则短路已废）。 */
  annotations: string[];
  /** 本局数据降级（引擎错位降级中）→ 军师停发，面板显式提示（2-3）。 */
  degraded: boolean;
  /**
   * 降级理由（2026-11-01，报障 #53）：`misalign` = 引擎与识别错位；`skill_sync` = 协议携带面
   * 已拿到但引擎面未落地（军师此刻按图鉴/带入面算，实机 best 推出未携带技）⇒ 停发并区分文案，
   * 避免用户把「技能面没同步」误读成「引擎错位」。null = 未降级。
   */
  degradedReason: 'misalign' | 'skill_sync' | 'skill_uncalibrated' | null;
  /**
   * ADR-460 D4：Rust 判定样本不足（`recommendation_ready === false`）⇒ 胜率不可展示。
   * TS 不再自判「饱和 / 各动作胜率相同」，只映射该判定结果。
   */
  winRateUncalibrated: boolean;
}

/** 空态建议（未就绪 / 无会话 / 解析失败的统一兜底形状）。 */
export function emptyAdvice(degraded = false): OverlayAdvice {
  return {
    thinking: false,
    summary: '',
    bestAction: '',
    myWinRate: null,
    myWinRateDelta: null,
    alternatives: [],
    actionValues: [],
    bestActionId: null,
    bestActionLabel: '',
    searchStatus: 'finished',
    sufficiency: null,
    recommendationReady: false,
    readinessKnown: false,
    simulations: null,
    rootVisits: null,
    tieBreakApplied: false,
    tieBreakNote: null,
    minVisitsForRate: null,
    sufficientSims: null,
    actionIds: {},
    longTermWinRate: null,
    state: 'unavailable',
    unavailableReason: null,
    unavailableMissingFields: [],
    decisionTurn: null,
    decisionFingerprint: null,
    decisionIdentityFingerprint: null,
    enemyPrediction: '',
    tendency: '',
    risk: '',
    annotations: [],
    degraded,
    degradedReason: degraded ? 'misalign' : null,
    winRateUncalibrated: false,
  };
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asNumber(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function asPercent(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.round(n * 100);
}

/**
 * wasm `session_advice()` 原始 JSON → 浮窗展示字段。
 *
 * @param raw 五区块 JSON 字符串；null/空串/非法 JSON → 空态（degraded 透传由
 *        调用方（镜像）合并，本函数恒返回 degraded=false 的纯映射结果）。
 */
export function mapSessionAdviceJson(raw: string | null | undefined): OverlayAdvice {
  const out = emptyAdvice();
  if (!raw) return out;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return out;
  }
  out.summary = asString(j.situation_summary);
  // ADR-263：引擎侧停发理由（机读）——消费端据此**禁止**回落本地启发式建议。
  out.unavailableReason =
    j.reason === 'skill_face_uncalibrated'
      ? 'skill_face_uncalibrated'
      : j.reason === 'engine_desync'
        ? 'engine_desync'
        : j.reason === 'state_incomplete'
          ? 'state_incomplete'
          : null;
  out.unavailableMissingFields = Array.isArray(j.missingFields)
    ? j.missingFields.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];
  const my = (j.my_recommendation ?? {}) as Record<string, unknown>;
  // ADR-298 D4-1：决策点坐标随建议透出（装配端与合法集信封比对）。
  out.decisionTurn = typeof my.turn === 'number' ? my.turn : null;
  out.decisionFingerprint =
    typeof my.state_fingerprint === 'string' ? my.state_fingerprint : null;
  // issue #187：身份层坐标——旧引擎产物无 identity_fingerprint 键 ⇒ 回落全指纹（回落态 =
  // 原行为）。LLM 管线判 superseded 用本字段，hp/energy 校正不再中止在飞请求。
  out.decisionIdentityFingerprint =
    typeof my.identity_fingerprint === 'string'
      ? my.identity_fingerprint
      : out.decisionFingerprint;
  out.bestAction = asString(my.best_action);
  // ADR-460 D4：以下均为 Rust 判定结果的映射，TS 不自判（可展示性 / 平局 / 样本充分性）。
  out.bestActionLabel = asString(my.best_action_label);
  out.bestActionId =
    typeof my.action_id === 'string' && my.action_id ? my.action_id : null;
  out.searchStatus = my.search_status === 'running' ? 'running' : 'finished';
  out.sufficiency =
    my.sufficiency === 'insufficient' ||
    my.sufficiency === 'sufficient' ||
    my.sufficiency === 'converged'
      ? my.sufficiency
      : null;
  // ADR-460 D4 / ADR-474 D2：`recommendation_ready` 是 Rust 的充分性判定，新载荷恒带该键；
  // 旧载荷没有这项判定 ⇒ `readinessKnown=false`（保持旧行为，不误判「永远推演中」）。
  const hasReadiness = typeof my.recommendation_ready === 'boolean';
  out.readinessKnown = hasReadiness;
  out.recommendationReady = my.recommendation_ready === true;
  out.simulations =
    typeof my.simulations === 'number' && Number.isFinite(my.simulations)
      ? my.simulations
      : null;
  out.rootVisits =
    typeof my.root_visits === 'number' && Number.isFinite(my.root_visits)
      ? my.root_visits
      : null;
  out.tieBreakApplied = my.tie_break_applied === true;
  out.tieBreakNote = typeof my.tie_break_note === 'string' ? my.tie_break_note : null;
  out.minVisitsForRate =
    typeof my.min_visits_for_rate === 'number' && Number.isFinite(my.min_visits_for_rate)
      ? my.min_visits_for_rate
      : null;
  out.sufficientSims =
    typeof my.sufficient_sims === 'number' && Number.isFinite(my.sufficient_sims)
      ? my.sufficient_sims
      : null;
  out.myWinRate = typeof my.win_rate === 'number' && Number.isFinite(my.win_rate) ? my.win_rate : 0;
  // ADR-083 优势口径：Δ 表按动作名索引，推荐动作的 Δ = 表[best_action]；
  // 表缺失 / 键缺失 / 非数值 → null（浮窗不显示 Δ 标注）。
  const deltas = my.action_win_rate_deltas;
  const bestDelta =
    deltas && typeof deltas === 'object' && !Array.isArray(deltas)
      ? (deltas as Record<string, unknown>)[out.bestAction]
      : undefined;
  out.myWinRateDelta =
    typeof bestDelta === 'number' && Number.isFinite(bestDelta) ? bestDelta : null;
  // 2026-10-14：备选动作价值直取（每回合 MCTS 产物——此前只取 summary/bestAction，
  // 「每个操作的价值」全被丢弃 ⇒ 军师没存在感，用户口径对齐老 Flutter 呈现）。
  if (Array.isArray(my.alternatives)) {
    out.alternatives = (my.alternatives as Array<Record<string, unknown>>)
      .map((a) => ({
        name: asString(a.name),
        winRate: typeof a.win_rate === 'number' && Number.isFinite(a.win_rate) ? a.win_rate : 0,
      }))
      .filter((a) => a.name);
  }
  // ADR-206 D4：展示名 → action_id（军师页主键；旧引擎产物缺表 → 空对象，消费端回落 name 前缀）。
  const ids = my.action_ids;
  if (ids && typeof ids === 'object' && !Array.isArray(ids)) {
    out.actionIds = Object.fromEntries(
      Object.entries(ids as Record<string, unknown>).filter(
        ([, v]) => typeof v === 'string' && (v as string).length > 0,
      ) as Array<[string, string]>,
    );
  }
  // ADR-460 D4：Rust `actions` 非空 = 走搜索，逐动作判定已由 Rust 完成——直接映射，
  // 保持 Rust 给的 Q 降序，不排序、不过滤；胜率只取 `display_win_rate`（可展示才非 null）。
  const rawActions = my.actions;
  const actionsPresent = Array.isArray(rawActions) && rawActions.length > 0;
  if (actionsPresent) {
    out.actionValues = (rawActions as Array<Record<string, unknown>>).map((row) => ({
      name: asString(row.label),
      actionId:
        typeof row.action_id === 'string' && row.action_id ? row.action_id : null,
      winRate:
        typeof row.display_win_rate === 'number' && Number.isFinite(row.display_win_rate)
          ? row.display_win_rate
          : null,
      delta: typeof row.delta === 'number' && Number.isFinite(row.delta) ? row.delta : null,
      visits: typeof row.visits === 'number' && Number.isFinite(row.visits) ? row.visits : null,
      sufficiency:
        row.sufficiency === 'insufficient' ||
        row.sufficiency === 'normal' ||
        row.sufficiency === 'high_confidence'
          ? row.sufficiency
          : null,
    }));
    out.state = 'ok';
    // 推荐行的胜率 / Δ 同源（action_id 命中）；找不到推荐行 ⇒ null（不编值）。
    const bestRow = out.actionValues.find(
      (row) => row.actionId != null && row.actionId === out.bestActionId,
    );
    out.myWinRate = bestRow?.winRate ?? null;
    out.myWinRateDelta = bestRow?.delta ?? null;
  } else {
    // 旧引擎产物 / 规则兜底：沿用 action_win_rates 映射（行补三个 null 字段）。
    const awr = my.action_win_rates;
    if (awr && typeof awr === 'object' && !Array.isArray(awr)) {
      const deltaMap =
        deltas && typeof deltas === 'object' && !Array.isArray(deltas)
          ? (deltas as Record<string, unknown>)
          : null;
      out.actionValues = Object.entries(awr as Record<string, unknown>)
        .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
        .map(([name, v]) => {
          const d = deltaMap?.[name];
          return {
            name,
            winRate: v as number,
            delta: typeof d === 'number' && Number.isFinite(d) ? d : null,
            actionId: null,
            visits: null,
            sufficiency: null,
          };
        })
        .sort((a, b) => b.winRate - a.winRate);
      out.state = 'ok';
    } else if (out.bestAction) {
      out.state = 'ok';
    }
  }
  // ADR-460 D4：`recommendation_ready` 是 Rust 的充分性判定，新载荷恒带该键；旧载荷没有
  // 这项判定 ⇒ `winRateUncalibrated` 恒 false（保持旧行为）。readinessKnown 已在上方赋值。
  // 规则兜底不跑搜索：Rust 给的 `win_rate` 是占位值而非搜索结论 ⇒ 不可展示，不编百分比。
  if (hasReadiness && !out.recommendationReady) {
    out.myWinRate = null;
    out.myWinRateDelta = null;
  }
  out.winRateUncalibrated = hasReadiness && out.state === 'ok' && !out.recommendationReady;
  const lt = my.long_term_win_rate;
  out.longTermWinRate = typeof lt === 'number' && Number.isFinite(lt) ? lt : null;
  const ep = (j.enemy_prediction ?? {}) as Record<string, unknown>;
  if (Array.isArray(ep.predictions)) {
    out.enemyPrediction = (ep.predictions as Array<Record<string, unknown>>)
      .map((p) => `${asString(p.name)} ${asPercent(p.probability)}%`)
      .join(' / ');
    // 2026-12-23 命中素材批：结构化保留（action_id + 概率原值；观测落盘消费）。
    const structured = (ep.predictions as Array<Record<string, unknown>>)
      .filter((p) => typeof p.action_id === 'string' && (p.action_id as string).length > 0)
      .map((p) => ({
        actionId: p.action_id as string,
        name: asString(p.name),
        probability: typeof p.probability === 'number' && Number.isFinite(p.probability)
          ? (p.probability as number)
          : 0,
      }));
    if (structured.length > 0) out.enemyPredictions = structured;
  }
  const td = (j.tendency ?? {}) as Record<string, unknown>;
  if (td.primary_label || td.primary_probability != null) {
    const confLabel = asString(td.confidence_label) || '低';
    out.tendency = `${asString(td.primary_label)} ${asPercent(td.primary_probability)}%（置信 ${confLabel}）`;
  }
  // ADR-590：对手倾向有界剥削块（bounded_exploit/v1；结构化保留，UI 只在门控放行时提行）。
  const be = (j.bounded_exploit ?? null) as Record<string, unknown> | null;
  if (be && typeof be.schema === 'string' && be.schema === 'bounded_exploit/v1') {
    const gate = be.gate as Record<string, unknown> | undefined;
    const gateStatus = asString(gate?.status);
    const bet = (be.tendency ?? {}) as Record<string, unknown>;
    out.boundedExploit = {
      lambda: asNumber(be.lambda),
      budget: asNumber(be.budget),
      confidence: asNumber(be.confidence),
      nSamples: asNumber(be.n_samples),
      gateStatus: gateStatus === 'gate_open' ? 'gate_open' : 'gate_closed',
      gateReason: asString(gate?.reason),
      aggressiveAxis: asNumber(bet.aggressive_axis),
      conservativeAxis: asNumber(bet.conservative_axis),
      pivotAxis: asNumber(bet.pivot_axis),
      switchRate: asNumber(bet.switch_rate),
      observedTurns: asNumber(bet.observed_turns),
    };
  }
  // ADR-584 P1 后段：均衡安全底展示块（equity_floor/v1；结构化保留）。
  const ef = (j.equity_floor ?? null) as Record<string, unknown> | null;
  if (ef && typeof ef.schema === 'string' && ef.schema === 'equity_floor/v1') {
    const gate = ef.gate as Record<string, unknown> | undefined;
    const gateStatus = asString(gate?.status);
    out.equityFloor = {
      topClass: asString(ef.top_class),
      lambda: asNumber(ef.lambda),
      confidence: asNumber(ef.confidence),
      gateStatus: gateStatus === 'gate_open' ? 'gate_open' : 'gate_closed',
      gateReason: asString(gate?.reason),
    };
  }
  out.risk = asString(j.risk_alert);
  // ADR-122 标注层：my_recommendation.annotations（Rust 直出中文事实提示）。
  if (Array.isArray(my.annotations)) {
    out.annotations = (my.annotations as unknown[])
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
  }
  return out;
}

/** ADR-460 D4：结论句里括号内的胜率文本（可展示性 / 推演态由 Rust 判定结果驱动）。 */
export function adviceRateText(
  a: Pick<OverlayAdvice, 'myWinRate'> &
    Partial<Pick<OverlayAdvice, 'searchStatus' | 'recommendationReady' | 'simulations' | 'rootVisits'>>,
): string {
  if (typeof a.myWinRate === 'number' && Number.isFinite(a.myWinRate)) {
    return `${Math.round(a.myWinRate * 100)}%`;
  }
  const n = a.simulations ?? a.rootVisits ?? null;
  if (a.searchStatus === 'running' && !a.recommendationReady) {
    return n != null ? `推演中（${n} 次）` : '推演中';
  }
  // 0 次 = 规则兜底（根本没走搜索），与「搜了但样本少」区分开。
  if (n === 0) return '—（未搜索）';
  return `—（样本不足${n != null ? ` ${n} 次` : ''}）`;
}

/** ADR-460 D4：结论句末尾的样本标注（整体充分性由 Rust 判定）。 */
export function adviceSampleLabel(
  sufficiency: OverlayAdvice['sufficiency'] | undefined,
): string {
  switch (sufficiency) {
    case 'converged':
      return '已收敛';
    case 'sufficient':
      return '样本已足';
    case 'insufficient':
      return '样本不足';
    default:
      return '样本未知';
  }
}

/**
 * ADR-257 D3 / CORR-UI-020：合法动作**分阶段**（共鸣魔法 / 换人 / 技能 / 等待）。
 *
 * 只做动作 id → 阶段的**纯投影**，不判断合法性（合法性单源 = 引擎
 * `LegalActionGenerator`）；未知/未来动作 id 默认归「技能」阶段，保证不丢行。
 */
export type LegalActionStage = 'resonance' | 'switch' | 'skill' | 'wait';

export interface LegalActionLike {
  action_id: string;
  label: string;
  energy_cost: number;
  note: string | null;
  is_forced_switch: boolean;
  affordable: boolean;
  /** ADR-263：该侧技能面是否真值面（引擎下发；缺键 = 旧引擎，按已校准处理）。 */
  skill_face_calibrated?: boolean;
}

export function legalActionStageOf(actionId: string): LegalActionStage {
  if (actionId === 'wait') return 'wait';
  if (actionId === 'resonance_only' || actionId === 'use_resonance') return 'resonance';
  if (actionId.startsWith('switch_pet')) return 'switch';
  return 'skill';
}

/** 按固定阶段序分组（组内保持引擎原始顺序）。 */
export function groupLegalActions<T extends LegalActionLike>(
  actions: readonly T[],
): Array<{ stage: LegalActionStage; actions: T[] }> {
  const order: LegalActionStage[] = ['resonance', 'switch', 'skill', 'wait'];
  const buckets: Record<LegalActionStage, T[]> = {
    resonance: [],
    switch: [],
    skill: [],
    wait: [],
  };
  for (const action of actions) buckets[legalActionStageOf(action.action_id)].push(action);
  return order.map((stage) => ({ stage, actions: buckets[stage] }));
}

/**
 * 未就绪不发布动作名（ADR-474 D2）：新载荷判未就绪 ⇒ null（调用方显示推演中）；
 * 旧载荷没有就绪键 ⇒ 保持旧行为（返回名字）。
 *
 * 推荐动作名 / 标签在未就绪时只是占位首选，随搜索推进会变——提前发布会被用户读成
 * 「推荐乱跳」（issue #178 ③）。就绪与否由 Rust 判定结果（`recommendation_ready`）驱动，
 * 本层只做分流，不自判。
 */
export function adviceBestActionName(
  a: Pick<OverlayAdvice, 'readinessKnown' | 'recommendationReady' | 'bestAction' | 'bestActionLabel'>,
): string | null {
  // 名字门 = `bestAction` 非空（与旧消费点的门一致）：停发守卫作废建议时清 bestAction、
  // 可能残留 label——label 只作展示名替代，不能单独当推荐发布（复核实证：守卫形状
  // `bestAction:'' + bestActionLabel:'火球'` 会经「label 优先」打穿成「推荐：火球」）。
  if (a.readinessKnown && !a.recommendationReady) return null;
  return a.bestAction ? a.bestActionLabel || a.bestAction : null;
}
