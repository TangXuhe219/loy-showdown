/**
 * 阵容快照解析（lineup_extracted_build_detail 能力支撑，P1 对齐）。
 *
 * 数据源：PlazaLineup.team_snapshot_json（服务端原样 JSON 字符串）。
 * 2026-10-27 起兼容**双写侧契约**（历史存量两种形态都在生产库中，读侧归一，禁止丢任何一侧）：
 * - Flutter/Android 契约：nature_name / iv_boosted_stats（中文键）/ iv_values /
 *   bloodline_type / bloodline_element / skill_names / skill_types / ball_type / types；
 * - Web 写侧（teamSync.buildTeamSnapshotJson）：nature（性格名前缀）/ iv（六维英文键 0/60 对象）/
 *   skills（技能名字符串数组）/ bloodline（规格串 'leader' | 'type:<element>'）。
 * 字段对齐 Flutter SharedLineupMember.fromJson（pet_form_uid / pet_name / form_name /
 * nature_name / iv_boosted_stats / bloodline_type / bloodline_element /
 * skill_uids / skill_names / skill_types / ball_type / sprite_url / types）。
 *
 * 已知债（写侧分叉，待收敛）：Web 写侧不产 iv_values（服务端 match-pet-config 逐值聚合降级）、
 * Android 解析器不认 Web 形态——读侧归一只解 Web 消费面，写侧收敛另行登记。
 *
 * 用于：
 * - PlazaLineupDetailPage 成员配置面板（compact 点击展开 / 大屏全展开）
 * - 精灵图鉴 ConfigTab 阵容子 Tab → 阵容详情 → 拆分配置（能力闭环）
 *
 * 字段均可空/缺失，解析失败返回空数组（L1-005 兜底，禁止裸访问）。
 */

/** 阵容成员快照（对齐 Flutter SharedLineupMember）。 */
export interface LineupSnapshotMember {
  /** 原槽位下标（0..5）；旧快照缺省 → 按数组顺序。 */
  slot_index?: number;
  pet_form_uid?: string | null;
  pet_name?: string;
  /**
   * 形态名（快照 `form_name`；仅变体/首领形态携带，默认形态省略键）。
   *
   * ADR-064 AD-3：跨端 uid 不同源时按 `(petName, formName)` 做 **form 级**反查
   * （CORR-RECOG-003），缺此字段会退化为默认形态（形态信息丢失）。
   */
  form_name?: string;
  nature_name?: string;
  /** IV 加点项（六维中文键集合，如 ["attack","speed"]）。 */
  iv_boosted_stats?: string[];
  bloodline_type?: string | null;
  bloodline_element?: string | null;
  skill_uids?: Array<string | null>;
  skill_names?: Array<string | null>;
  skill_types?: Array<string | null>;
  ball_type?: string | null;
  sprite_url?: string | null;
  /** 属性（主/副，可空）。 */
  types?: string[];
}

export interface LineupSnapshot {
  members: LineupSnapshotMember[];
  /** 2026-10-27：随机槽（按 slot_index 落位）。 */
  random_slots?: Array<{ slot_index: number; random_type: string | null }>;
  /**
   * ADR-464 S2：队伍剧本（`team_gamescript/v1`）**原样透传**（解析/降级归渲染层
   * `data/teamGamescript.ts::parseTeamGamescript`，S3 广场详情消费）；缺失 = 无剧本区。
   */
  game_script?: unknown;
}

/** 六维中文键 → 展示标签（与 IV 加点项一致；hp 中文正名 =「生命」，用户口径 2026-10-27，禁止写「体力」）。 */
export const STAT_LABELS: Record<string, string> = {
  hp: '生命',
  attack: '攻击',
  defense: '防御',
  magic_attack: '魔攻',
  magic_defense: '魔抗',
  speed: '速度',
};

/** 解析阵容快照 JSON（失败 → { members: [] }）。 */
export function parseLineupSnapshot(json: string | null | undefined): LineupSnapshot {
  if (!json) return { members: [] };
  try {
    const parsed = JSON.parse(json) as { members?: unknown[]; random_slots?: unknown[]; game_script?: unknown };
    if (!Array.isArray(parsed?.members)) return { members: [] };
    return {
      // ADR-464 S2：原样透传（渲染层解析降级；禁在此重整形/丢弃——通道保真）。
      game_script: parsed.game_script ?? undefined,
      random_slots: Array.isArray(parsed.random_slots)
        ? parsed.random_slots.flatMap((r) => {
            if (typeof r !== 'object' || r === null) return [];
            const o = r as Record<string, unknown>;
            const idx = typeof o.slot_index === 'number' ? o.slot_index : Number(o.slot_index);
            if (!Number.isFinite(idx)) return [];
            return [{ slot_index: idx, random_type: typeof o.random_type === 'string' ? o.random_type : null }];
          })
        : [],
      members: parsed.members.map((m) => {
        if (typeof m !== 'object' || m === null) return {};
        const obj = m as Record<string, unknown>;
        return {
          slot_index: typeof obj.slot_index === 'number' ? obj.slot_index : undefined,
          pet_form_uid: typeof obj.pet_form_uid === 'string' ? obj.pet_form_uid : undefined,
          pet_name: typeof obj.pet_name === 'string' ? obj.pet_name : undefined,
          form_name: typeof obj.form_name === 'string' ? obj.form_name : undefined,
          nature_name: natureNameOf(obj),
          iv_boosted_stats: ivBoostedStatsOf(obj),
          ...bloodlineOf(obj),
          skill_uids: Array.isArray(obj.skill_uids)
            ? obj.skill_uids.map((s) => (typeof s === 'string' ? s : null))
            : undefined,
          skill_names: skillNamesOf(obj),
          skill_types: Array.isArray(obj.skill_types)
            ? obj.skill_types.map((s) => (typeof s === 'string' ? s : null))
            : undefined,
          ball_type: typeof obj.ball_type === 'string' ? obj.ball_type : undefined,
          sprite_url: typeof obj.sprite_url === 'string' ? obj.sprite_url : undefined,
          types: Array.isArray(obj.types) ? obj.types.filter((t): t is string => typeof t === 'string') : undefined,
        };
      }),
    };
  } catch {
    return { members: [] };
  }
}

/** 性格名归一：Flutter/Android 契约 `nature_name` 优先，缺失回退 Web 写侧 `nature`（性格名前缀）。 */
function natureNameOf(obj: Record<string, unknown>): string | undefined {
  for (const key of ['nature_name', 'nature'] as const) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim() !== '') return v;
  }
  return undefined;
}

/**
 * IV 加点归一：Flutter/Android 契约 `iv_boosted_stats`（字符串数组）优先；
 * 缺失回退 Web 写侧 `iv`（六维英文键 → 数值 0/60 对象），取值 > 0 的键为加点项。
 */
function ivBoostedStatsOf(obj: Record<string, unknown>): string[] | undefined {
  if (Array.isArray(obj.iv_boosted_stats)) {
    return obj.iv_boosted_stats.filter((s): s is string => typeof s === 'string');
  }
  const iv = obj.iv;
  if (iv && typeof iv === 'object' && !Array.isArray(iv)) {
    const keys = Object.entries(iv as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'number' && v > 0)
      .map(([k]) => k);
    return keys.length > 0 ? keys : undefined;
  }
  return undefined;
}

/** 技能名归一：契约 `skill_names` 优先，缺失回退 Web 写侧 `skills`（技能名字符串数组）。 */
function skillNamesOf(obj: Record<string, unknown>): Array<string | null> | undefined {
  if (Array.isArray(obj.skill_names)) {
    return obj.skill_names.map((s) => (typeof s === 'string' ? s : null));
  }
  if (Array.isArray(obj.skills)) {
    const names = obj.skills.map((s) => (typeof s === 'string' && s !== '' ? s : null));
    return names.some((s) => s !== null) ? names : undefined;
  }
  return undefined;
}

/**
 * 血脉归一：契约 `bloodline_type`(+`bloodline_element`) 优先；
 * 缺失回退 Web 写侧 `bloodline` 规格串——'leader' → leader 血脉，'type:<element>' → 属性系血脉。
 */
function bloodlineOf(obj: Record<string, unknown>): Pick<LineupSnapshotMember, 'bloodline_type' | 'bloodline_element'> {
  if (typeof obj.bloodline_type === 'string' && obj.bloodline_type !== '') {
    return {
      bloodline_type: obj.bloodline_type,
      bloodline_element: typeof obj.bloodline_element === 'string' ? obj.bloodline_element : undefined,
    };
  }
  const spec = obj.bloodline;
  if (typeof spec === 'string' && spec !== '') {
    if (spec === 'leader') return { bloodline_type: 'leader', bloodline_element: undefined };
    if (spec.startsWith('type:')) {
      return { bloodline_type: 'type', bloodline_element: spec.slice(5) || undefined };
    }
  }
  return { bloodline_type: undefined, bloodline_element: undefined };
}

/** 便捷：快照成员的 IV 加点展示（如「攻+速」；无加点返回空串）。 */
export function ivBoostedSummary(member: LineupSnapshotMember): string {
  const stats = member.iv_boosted_stats ?? [];
  if (stats.length === 0) return '';
  return stats.map((s) => STAT_LABELS[s] ?? s).join('+');
}

/** 便捷：成员技能名称列表（空槽 → null；无数据返回空数组）。 */
export function memberSkillNames(member: LineupSnapshotMember): Array<string | null> {
  const names = member.skill_names;
  if (!Array.isArray(names) || names.length === 0) return [];
  return names.slice(0, 4);
}
