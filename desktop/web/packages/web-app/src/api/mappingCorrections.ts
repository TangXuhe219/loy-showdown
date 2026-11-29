/**
 * 阵容码映射手动更正 API（ADR-057 · 对齐服务端 core/battle-server/src/routes/mapping_correction.rs）
 *
 * 双通道：
 * - `submitMappingCorrection`：用户手动补选后保存队伍时批量上报（fire-and-forget 幂等，
 *   服务端按 (correction_type, game_id, owner) upsert；同一 game_id 被 ≥3 个不同登录账号
 *   指认同目标 → 服务端自动晋升 global 并广播 `mapping_correction` WS 消息）
 * - `fetchMappingCorrections`：启动拉取 global+active 清单（battlePatch 合并层灌入，
 *   补上 mapping_patch 仅在线广播、冷启动拿不到的缺口；对齐 counter-skills 快照模式）
 *
 * 匿名请求服务端照常接收但不计晋升票（防刷票）——提交失败完全静默，不影响保存。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络统一经 API 层）
 */
import client from './client';

/** 更正类型：pet = 阵容码 baseConfId → 本地形态；skill = 阵容码 game_skill_id → 本地技能 */
export type MappingCorrectionType = 'pet' | 'skill';

/**
 * 证据分档（ADR-066 D2）：
 * - `remark_exact`：id 未命中而**备注名精确命中**本地库时的自动票（用户拍板的「第一次默认
 *   纳入修复」；无备注 / 备注名未命中一律**不落票**，只能走人工补选）；
 * - `human_pick`（缺省）：用户在补选 / 冲突询问中手动指认。
 *
 * `id_exact`（自明真值）与 `admin`（管理端工作台直写）不接受客户端提交。
 */
export type MappingEvidenceKind = 'remark_exact' | 'human_pick';

/** 手动更正上报 payload（camelCase 本地形态；toPayload 转 snake_case 契约） */
export interface MappingCorrection {
  type: MappingCorrectionType;
  /** 阵容码原始 game id（baseConfId / game_skill_id） */
  gameId: number;
  /** pet 目标：权威库 pet_forms.form_uid（type=pet 必填） */
  targetFormUid?: string;
  /** skill 目标：权威库 skills.skill_uid（type=skill 必填） */
  targetSkillUid?: string;
  /** 目标展示名（客户端选中时的本地名） */
  targetName: string;
  /** 来源阵容码短哈希（DJB2） */
  lineupHash?: string | null;
  /** ADR-066 D2 证据分档（缺省 human_pick）。 */
  evidenceKind?: MappingEvidenceKind;
}

/** 组装服务端 payload（snake_case 契约，对齐 SubmitCorrectionReq） */
function toPayload(c: MappingCorrection): Record<string, unknown> {
  return {
    correction_type: c.type,
    game_id: c.gameId,
    ...(c.type === 'pet' && c.targetFormUid ? { target_form_uid: c.targetFormUid } : {}),
    ...(c.type === 'skill' && c.targetSkillUid ? { target_skill_uid: c.targetSkillUid } : {}),
    target_name: c.targetName,
    ...(c.lineupHash ? { source_lineup_hash: c.lineupHash } : {}),
    ...(c.evidenceKind ? { evidence_kind: c.evidenceKind } : {}),
  };
}

/** 批量静默上报手动更正（保存队伍后调用；单条失败不打断其余，也不打断保存流程） */
export function submitMappingCorrections(corrections: MappingCorrection[]): void {
  for (const c of corrections) {
    void client
      .post('/mapping/correction', toPayload(c), { timeout: 10000 })
      .then(() => undefined)
      .catch((err: unknown) => {
        console.warn('[mappingCorrections] 手动更正上报失败（静默，不影响保存）', err);
      });
  }
}

/**
 * 单条更正上报并返回**服务端行 id**（ADR-066 D1/D2/D4）。
 *
 * 与批量版差异：本次导入自动落的票需要行 id 才能提供「撤销本次映射上报」入口，故返回 Promise；
 * 失败静默返回 null（不影响导入主流程，与既有 fire-and-forget 口径一致）。
 */
export async function submitMappingCorrectionWithId(c: MappingCorrection): Promise<number | null> {
  try {
    const resp = await client.post('/mapping/correction', toPayload(c), { timeout: 10000 });
    const id = resp.data?.correction_id;
    return typeof id === 'number' && id > 0 ? id : null;
  } catch (err) {
    console.warn('[mappingCorrections] 更正上报失败（静默，不影响导入）', err);
    return null;
  }
}

/**
 * 撤销本人映射上报（ADR-066 D4；仅能停用本人票，越权 id/键服务端静默忽略）。
 *
 * 支持两种寻址：`correctionIds`（服务端返回的行 id）与 `items`（按 `(type, game_id)` 键，
 * 供「本次导入自动落票」的即时撤销——自动票是 fire-and-forget，客户端不等行 id）。
 * 返回实际撤销行数。
 */
export async function revokeMappingCorrections(
  correctionIds: number[],
  items: Array<{ correction_type: MappingCorrectionType; game_id: number }> = [],
): Promise<number> {
  const ids = correctionIds.filter((id) => Number.isFinite(id) && id > 0);
  const keys = items.filter((i) => Number.isFinite(i.game_id) && i.game_id > 0);
  if (ids.length === 0 && keys.length === 0) return 0;
  try {
    const resp = await client.post(
      '/mapping/correction/revoke',
      { correction_ids: ids, items: keys },
      { timeout: 10000 },
    );
    const n = resp.data?.revoked;
    return typeof n === 'number' ? n : 0;
  } catch {
    return 0;
  }
}

/** 验证信号条目（ADR-066 D6：映射命中且备注名一致） */
export interface MappingVerifyItem {
  correction_type: MappingCorrectionType;
  game_id: number;
  target_form_uid?: string | null;
  target_skill_uid?: string | null;
}

/**
 * 批量验证信号（ADR-066 D6；fire-and-forget，单次上限 32 = 客户端节流）。
 *
 * 命中且备注名一致的映射每次被采纳即 +1 `verify_count` 并刷新 `last_verified_at`
 * （管理端据此标 stale），**不影响映射内容与晋升**。
 */
export function submitMappingVerifies(items: MappingVerifyItem[]): void {
  const batch = items.slice(0, 32);
  if (batch.length === 0) return;
  void client
    .post('/mapping/corrections/verify', { items: batch }, { timeout: 10000 })
    .catch(() => undefined);
}

/** 公开清单行（服务端 GET /api/mapping/corrections 响应；snake_case 原样） */
export interface MappingCorrectionTargetDto {
  correction_type: 'pet' | 'skill';
  game_id: number;
  target_form_uid?: string | null;
  target_skill_uid?: string | null;
  target_name: string;
  /** ADR-066 D1：行更新时间（「我的票是否更新更晚」= 冲突是否已裁决；旧服务端缺省空串）。 */
  updated_at?: string | null;
}

/** 本人票行（ADR-066 D1 的 `mine`：登录调用时返回，**含 disputed / disabled**） */
export interface MappingCorrectionMineDto extends MappingCorrectionTargetDto {
  /** 行 id（「撤销本次映射上报」按 id 停用，D4） */
  id: number;
  /** active（生效）| disputed（争议，客户端不采用 → 触发询问）| disabled（已撤销） */
  status: 'active' | 'disputed' | 'disabled';
  evidence_kind?: string | null;
  updated_at: string;
}

/** 清单快照（global + 本人票；ADR-066 D1 分级生效的数据源） */
export interface MappingCorrectionSnapshot {
  corrections: MappingCorrectionTargetDto[];
  mine: MappingCorrectionMineDto[];
}

/** 拉取清单快照（启动/重连；失败静默由客户端保留现状） */
export async function fetchMappingCorrections(): Promise<MappingCorrectionSnapshot | null> {
  try {
    const resp = await client.get('/mapping/corrections', { timeout: 10000 });
    const list = resp.data?.corrections;
    if (!Array.isArray(list)) return null;
    const corrections = list.filter(
      (c: MappingCorrectionTargetDto) =>
        c && typeof c.game_id === 'number' && (c.correction_type === 'pet' || c.correction_type === 'skill'),
    ) as MappingCorrectionTargetDto[];
    // `mine` 仅登录时存在（匿名响应无该字段）⇒ 缺省空数组；旧服务端同样兼容。
    const mineRaw = resp.data?.mine;
    const mine = Array.isArray(mineRaw)
      ? (mineRaw.filter(
          (m: MappingCorrectionMineDto) =>
            m && typeof m.game_id === 'number' && typeof m.id === 'number',
        ) as MappingCorrectionMineDto[])
      : [];
    return { corrections, mine };
  } catch {
    return null;
  }
}
