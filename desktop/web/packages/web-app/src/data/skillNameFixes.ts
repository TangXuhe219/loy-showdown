/**
 * 技能名权威修正（2026-11-20 · 用户第 N 次报「振翅显示成虫蛊」）。
 *
 * 背景：`skills.json`（图鉴导出）与当前版本游戏 `SKILL_CONF.json` 存在 **id 错位**：
 * 同一批 id 在图鉴里还是旧技能名，游戏内已是另一个技能。例：
 *   7130330 图鉴「虫蛊」/ 游戏「振翅」（真虫蛊 = 7130280）
 *   7070290 图鉴「相位移动」/ 游戏「过山车」（真相位移动 = 7070270）
 *   7120270 图鉴「腐化」/ 游戏「溶解」
 *   7200001 图鉴「大爆炸」/ 游戏「水刃」
 *
 * 为什么在客户端兜底：技能名被**阵容码、协议面板、队伍编辑、搜索**多路消费，
 * 任何一路直接读旧 data pack 的 `skills.json` 都会把旧名上屏；等 data pack 重发
 * 无法解释「十个版本还在犯」。此表是**当前版本已知错位**的最小修正集，
 * 权威源仍是 `assets/seed_data/skills_game_conf.json`（由 pak SKILL_CONF 生成）。
 *
 * 纪律：
 * - 只列**已确认错位**的 id（不是把所有图鉴名都换成游戏名；7999xxx 研发代号段不在此表）；
 * - 新增条目必须有 `skills_game_conf.json` 与图鉴双证据，禁止凭印象；
 * - Android 同表：`SkillNameFixes.kt`（L1-012 同名同义）。
 */
export const SKILL_NAME_FIXES: Record<number, string> = {
  7070250: '减压阀',
  7070280: '微型斥候',
  7070290: '过山车',
  7120270: '溶解',
  7130330: '振翅',
  7190280: '超维投射',
  7200001: '水刃',
};

/** id 命中修正表则返回权威名，否则保留调用方原名（不猜、不兜底成空）。 */
export function canonicalSkillName(id: number | null | undefined, fallback: string): string {
  if (id == null) return fallback;
  return SKILL_NAME_FIXES[id] ?? fallback;
}

/**
 * 旧本地 id → 协议 id（**同一技能两套 id**，2026-12-03 · DBT-DATA-086 / issue #50）。
 *
 * 背景：`7999xxx` 是旧图鉴/内测 id 段（pak `SKILL_CONF` 里多数不存在），但旧队伍、
 * `pets.json` 学习面、历史阵容码仍在用它。逐字段核对确认它们与当前协议 id 的同名行
 * **内容完全等价**（name/type/category/power/cost 全等），可单向收敛。
 *
 * 用法（L1-016 单点）：
 * - 阵容码导入/导出：`canonicalSkillGameId(gid)` 后查表/编码（导出禁写旧 id）；
 * - 队伍加载/引擎播种：`skills` / `gameSkillIds` 列表过一遍归一；
 * - 学习面/picker：归一后按 id 去重（同一技能不再出现两个「振翅」）。
 *
 * 纪律：只列**已逐字段核对等价**的映射；新增条目必须有 `skills_game_conf.json` 与旧行双证据。
 * Android 同表：`SkillNameFixes.kt`（L1-012 同名同义）。
 */
export const SKILL_ID_REMAP: Record<number, number> = {
  7999108: 7180160, // 贪婪
  7999109: 7150370, // 超声波
  7999110: 7140340, // 驱赶
  7999111: 7180390, // 纺纱
  7999112: 7050490, // 沉溺
  7999113: 7170290, // 撞鬼
  7999114: 7030560, // 养分回流
  7999115: 7120300, // 毒肽
  7999116: 7120270, // 溶解
  7999117: 7080460, // 沙石阵
  7999123: 7090430, // 冷凝
  7999125: 7040630, // 花火
  7999126: 7170300, // 入梦
  7999134: 7160380, // 加油
  7999148: 7130330, // 振翅
  7999155: 7090440, // 寒潮
  7999158: 7090470, // 打喷嚏
  7999160: 7070280, // 微型斥候
  7999164: 7070250, // 减压阀
  7999166: 7110450, // 通电
  7999184: 7070290, // 过山车
};

/** 旧本地技能 id → 协议 id（未命中原样返回；0/null 保持 0）。 */
export function canonicalSkillGameId(id: number | null | undefined): number {
  if (id == null || id <= 0) return 0;
  return SKILL_ID_REMAP[id] ?? id;
}

/**
 * 协议 id → 旧本地 id（服务端/历史数据键空间兜底；无旧 id 时原样返回）。
 *
 * 2026-12-25 补：客户端技能目录/队伍/评分统一收敛到协议 id，但服务端 `skill_scores.json`
 * 与 `skill_feedback` 记录仍按旧 id 建键（DBT-DATA-086 B2 数据迁移待落）——
 * 调服务端技能反馈接口时用本函数映回旧 id，避免撞鬼/冷凝等 9 个技能综合分缺分或票分叉。
 * 输入本身是旧 id 时原样返回（每日推题条目即服务端旧 id）。
 */
const SKILL_ID_LEGACY: Record<number, number> = (() => {
  const m: Record<number, number> = {};
  for (const [oldId, newId] of Object.entries(SKILL_ID_REMAP)) {
    const oldNum = Number(oldId);
    if (m[newId] == null) m[newId] = oldNum;
  }
  return m;
})();

export function legacySkillGameId(id: number | null | undefined): number {
  if (id == null || id <= 0) return 0;
  return SKILL_ID_LEGACY[id] ?? id;
}

/** 技能 id 列表归一 + 按归一后 id 去重（保序；用于队伍/学习面/picker）。 */
export function canonicalSkillGameIdList(ids: Array<number | null | undefined>): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const raw of ids) {
    const id = canonicalSkillGameId(raw);
    if (id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
