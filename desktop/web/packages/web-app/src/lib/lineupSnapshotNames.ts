/**
 * 阵容快照 JSON 的**纯**读取助手（零依赖，Node 单测可直接 import）。
 *
 * 从 `api/social.ts` 抽出（ADR-234）：广场快照解析被「发布失败自愈」的纯匹配规则复用，
 * 而 api 层会拉起 axios/网关等运行期依赖，纯函数文件不应被其拖累（L2-004 可脱离平台单测）。
 * `api/social.ts` 原样 re-export，既有调用点零改动（L2-011 单一实现）。
 */

/** 从队伍快照 JSON 提取精灵名（对齐 Flutter 服务端 pet_names 提取逻辑）。 */
export function petNamesFromSnapshot(
  snapshotJson: string | null | undefined,
): string[] {
  if (!snapshotJson) return [];
  try {
    const parsed = JSON.parse(snapshotJson) as { members?: Array<{ pet_name?: string }> };
    if (!Array.isArray(parsed?.members)) return [];
    return parsed.members
      .map((m) => m?.pet_name)
      .filter((n): n is string => Boolean(n));
  } catch {
    return [];
  }
}

/**
 * 快照是否声明了随机槽（`random_slots` 非空）。
 *
 * 纯随机队没有固定位精灵名可用于"覆盖"匹配，只能靠该字段判同源（ADR-234 AD-4 M2）。
 * 解析失败 = false（不猜）。
 */
export function snapshotHasRandomSlots(snapshotJson: string | null | undefined): boolean {
  if (!snapshotJson) return false;
  try {
    const parsed = JSON.parse(snapshotJson) as { random_slots?: unknown };
    return Array.isArray(parsed?.random_slots) && parsed.random_slots.length > 0;
  } catch {
    return false;
  }
}

/** 队伍槽位上限（游戏 6 人位） */
const LINEUP_SLOT_COUNT = 6;

/**
 * 小头像槽位（2026-11-01 新增）：按**原槽位序**展开成员与随机槽。
 *
 * 背景：`petNamesFromSnapshot` 只取 `members[].pet_name`，随机位（无 pet_name）被整段丢弃
 * ⇒ 阵容卡小头像行「6 人只看得到固定位那几只」（随机精灵没有小头像层级，用户反馈 P0）。
 * 本函数按 `slot_index` 落位还原，随机槽只落空位（成员优先，与广场详情页
 * `plazaDetailSlots` 口径一致），空槽不产出（与小头像行「只画已配置位」一致）。
 *
 * 形态名（2026-11-06 补齐）：成员槽携带快照 `form_name`（仅变体/首领形态有值，默认形态省略键）。
 * 此前只透出 `pet_name`，卡面按名字查 `{名字}|default|` ⇒ 选中形态被丢弃，
 * 出现「快照里是 卡瓦重·雪山附近的样子，卡面却画草地形态（绿）」的串形态 P0。
 *
 * @param snapshot 快照 JSON 字符串（服务端/本地团队）、已解析对象（模板卡 team_snapshot），或空
 */
export type SnapshotAvatarSlot =
  | { kind: 'member'; name: string; formName?: string }
  | { kind: 'random'; randomType: string | null };

export function lineupAvatarSlots(
  snapshot: string | Record<string, unknown> | null | undefined,
): SnapshotAvatarSlot[] {
  if (!snapshot) return [];
  let parsed: Record<string, unknown>;
  try {
    parsed = typeof snapshot === 'string' ? (JSON.parse(snapshot) as Record<string, unknown>) : snapshot;
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const slots = Array.from({ length: LINEUP_SLOT_COUNT }, () => null as SnapshotAvatarSlot | null);
  const slotIndexOf = (raw: unknown, fallback: number): number => {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(LINEUP_SLOT_COUNT - 1, Math.max(0, Math.trunc(n)));
  };

  const members = Array.isArray(parsed.members) ? parsed.members : [];
  members.forEach((m, seq) => {
    if (typeof m !== 'object' || m === null) return;
    const o = m as Record<string, unknown>;
    const name = typeof o.pet_name === 'string' ? o.pet_name : '';
    if (!name) return;
    const formName = typeof o.form_name === 'string' ? o.form_name.trim() : '';
    const idx = slotIndexOf(o.slot_index, seq);
    if (slots[idx] === null) {
      // 默认形态不写 formName 键（与快照「默认形态省略键」同语义，调用方按缺省回落名字级）
      slots[idx] = formName ? { kind: 'member', name, formName } : { kind: 'member', name };
    }
  });

  const randomSlots = Array.isArray(parsed.random_slots) ? parsed.random_slots : [];
  for (const r of randomSlots) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    const idx = slotIndexOf(o.slot_index, -1);
    if (idx < 0) continue;
    if (slots[idx] === null) {
      slots[idx] = { kind: 'random', randomType: typeof o.random_type === 'string' ? o.random_type : null };
    }
  }
  return slots.filter((s): s is SnapshotAvatarSlot => s !== null);
}
