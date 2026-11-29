/**
 * 未知映射上报 API（对齐 Android MappingReportApi / UnknownMappingReport · Flutter unknown_mapping_reporter）
 *
 * 服务端契约（core/battle-server/src/routes/mapping_report.rs · POST /api/mapping/report）：
 * - 匿名可选认证（OptionalAuthUser；无 token 按匿名落库 reporter_account_id=null）
 * - 请求体 JSON 原样落库 mapping_reports（type ∈ skill/pet，否则 400；payload 结构与 Android
 *   UnknownMappingReport.toJson 同名同义，管理端「映射修复上报」页消费）
 * - 响应 {"received": true}
 *
 * 上报完全静默（fire-and-forget）：失败仅 console.warn，不影响导入（对齐 Flutter
 * unknown_mapping_reporter「未知映射上报失败（静默，不影响导入）」）。
 * 会话内按 dedupKey 去重（对齐 Flutter _enqueue 内存去重 / Android TeamEditViewModel dedupKey；
 * 不落盘——跨会话重复由管理端人工判读兜底）。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络统一经 API 层）
 */
import client from './client';

/** 上报类型（type 字段；服务端校验仅接受 skill / pet） */
export type UnknownMappingType = 'skill' | 'pet';

/**
 * 上报分类（ADR-066 D5）：
 * - `unknown`（缺省）：id 未命中（旧语义，向后兼容）；
 * - `wrong_target`：id 命中但目标名与备注名不符，**且备注名在本地库存在另一个目标**（错配候选）；
 * - `name_stale`：id 命中、名字不符但**备注名在本地库中不存在** ⇒ 判为「本地名过时 / 游戏改名」，
 *   映射本身没错——保持映射结果、**只留线索不动映射**，消灭改名场景的假「错误映射」噪音。
 */
export type MappingReportKind = 'unknown' | 'wrong_target' | 'name_stale';

/** 未知/错误映射上报（对齐 Android UnknownMappingReport；可空字段不下发） */
export interface UnknownMappingReport {
  type: UnknownMappingType;
  /** game_skill_id 或 game_base_conf_id（阵容码原文 ID，未经映射补丁改写） */
  gameId: number;
  /** 备注期望技能名（type=skill 时尽力携带） */
  skillName?: string | null;
  /** 当前错误映射到的技能名（null=未知映射，非空=错误映射） */
  mappedSkillName?: string | null;
  /** 备注精灵名 */
  petName?: string | null;
  /** 图鉴编号（按名兜底命中时携带） */
  pokedexNo?: number | null;
  /** 上报来源（默认 'lineup_code'） */
  source?: string;
  /** 阵容码短哈希（DJB2，对齐 Android hashLineupCode） */
  lineupHash?: string | null;
  /** ADR-066 D5 上报分类（缺省 unknown；旧服务端原样落库不受影响）。 */
  reportKind?: MappingReportKind;
  /** ADR-066 D5：当前命中目标的**业务键 uid**（改名识别的关键证据：uid 稳定、名字可变）。 */
  mappedUid?: string | null;
}

/**
 * 本地会话去重键（对齐 Android dedupKey：type:gameId:name:mappedName）。
 *
 * 注意：**不含 `reportKind`** —— 键形状与 Android 逐字一致是跨端契约（同一条上报在两端
 * 必须折叠成同一键）；`unknown` / `wrong_target` / `name_stale` 由同一输入决定，不会互撞。
 */
export function mappingReportDedupKey(r: UnknownMappingReport): string {
  const name = r.type === 'skill' ? r.skillName : r.petName;
  return `${r.type}:${r.gameId}:${name ?? ''}:${r.mappedSkillName ?? ''}`;
}

/** 会话内已上报集合（模块级；页面刷新自然重置，对齐 Flutter 内存去重） */
const reportedKeys = new Set<string>();

/** 组装服务端 payload（snake_case，对齐 Android UnknownMappingReport.toJson；可空字段省略） */
function toPayload(r: UnknownMappingReport): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: r.type,
    game_id: r.gameId,
    source: r.source ?? 'lineup_code',
  };
  if (r.skillName) payload.skill_name = r.skillName;
  if (r.mappedSkillName) payload.mapped_skill_name = r.mappedSkillName;
  if (r.petName) payload.pet_name = r.petName;
  if (r.pokedexNo != null) payload.pokedex_no = r.pokedexNo;
  if (r.lineupHash) payload.lineup_hash = r.lineupHash;
  // ADR-066 D5：上报分类与命中目标 uid（改名识别的关键证据；旧服务端原样落库）。
  if (r.reportKind) payload.report_kind = r.reportKind;
  if (r.mappedUid) payload.mapped_uid = r.mappedUid;
  return payload;
}

/** 静默上报单条映射问题（fire-and-forget；10s 超时对齐 Flutter，失败不打断调用方） */
export function reportMapping(report: UnknownMappingReport): void {
  const key = mappingReportDedupKey(report);
  if (reportedKeys.has(key)) return;
  reportedKeys.add(key);
  void client
    .post('/mapping/report', toPayload(report), { timeout: 10000 })
    .then(() => undefined)
    .catch((err: unknown) => {
      console.warn('[mappingReport] 未知映射上报失败（静默，不影响导入）', err);
    });
}
