/**
 * Web 手动记录模式 · 数据契约（ADR-082 · 2026-10-04 用户定调：
 * 「Web 的手动记录本质就是一个手动记录双方操作的悬浮助手」）。
 *
 * 时间线模型照搬浮窗手动记录窗 V54 真源形态（点击顺序 = 真实时序），
 * 是对局上传的训练素材真源（确定性人工金标准，ADR-059 数据飞轮 SFT/DPO 消费面）。
 * 符合 L1-003（纯数据契约，无 UI 依赖）、L1-019（敌方未揭示项显式近似）。
 */

/** 时间线条目（侧别 + 动作类型 + 施动宠 + 展示文本）。 */
export interface TimelineEntry {
  side: 'my' | 'enemy';
  /** skill=技能（text 可带 ·明/·暗 后缀与 应对！ 前缀） / switch=换人（text=目标名，
   *  from=换下者——摘要「岚鸟→迪莫」与对账需要） /
   *  faint=阵亡（pet=阵亡者） / magic=共鸣（text=魔法名） / evolve=进化（text=名（形态））。 */
  kind: 'skill' | 'switch' | 'faint' | 'magic' | 'evolve';
  pet: string;
  text: string;
  /** 仅 switch：换下者（原出战宠名）。 */
  from?: string;
}

/** 单回合记录草稿（编辑态）。 */
export interface ManualRoundDraft {
  /** 流式时间线（点击顺序 = 真实时序；跨侧交错保真）。 */
  timeline: TimelineEntry[];
  /** 我方血量数值（引擎结算校准用；''=未录）。 */
  myHp: string;
  /** 敌方血量百分比（0~100；''=未录）。 */
  enemyHp: string;
  /** 本回合阵亡标记（点槽标记；与 timeline 的 faint 条目互为冗余校验面）。 */
  deaths: Array<{ side: 'my' | 'enemy'; pet: string }>;
  /**
   * 先后手显式标记（2026-10-05 用户口径：悬浮记录窗 3 按钮回归，替换自由备注——
   * 'my'=我方先手 / 'enemy'=敌方先手 / 'unknown'=同速随机或看不清 / null=未标记
   * （缺省按 timeline 点击顺序推导）。显式值**优先于**点击顺序喂速度推断。
   */
  firstMove: 'my' | 'enemy' | 'unknown' | null;
}

export const emptyDraft = (): ManualRoundDraft => ({
  timeline: [],
  myHp: '',
  enemyHp: '',
  deaths: [],
  firstMove: null,
});

/** 已提交回合（重放回退源 + 训练素材）：记录草稿 + 引擎同步的完整重放步骤。 */
export interface CommittedStep {
  round: number;
  draft: ManualRoundDraft;
  /** 进化形态替换（ADR-082 余项 4 收尾：upsert_side_pet 执行计划，重放时重执行；先于 reveal）。 */
  upserts: Array<{ side: number; petIdx: number; petJson: string }>;
  /** 引擎动作对（reveal 回填后的最终索引）。 */
  a0: Record<string, unknown>;
  a1: Record<string, unknown>;
  /** 揭示回填计划（重放时按序重执行）。 */
  reveals: Array<{ side: number; petIdx: number; slotIdx: number; skillJson: string }>;
  /** 结算后真值注入载荷（null=无录入）。 */
  truth: Record<string, unknown> | null;
  /** pending 解析序列（强制换人/技能重选/进化方向，重放时重执行）。 */
  resolves: Array<{ kind: 'switch' | 'skill_reselect' | 'evolution'; side: number; value: number }>;
}

/** 对局级训练素材载荷（随对局上传，ADR-082 E 项）。 */
export interface ManualRecordTrainingPayload {
  /** 数据源确定性标记：manual_record = 人工金标准（区别于悬浮助手 protocol 双线 / 自对弈模拟）。 */
  data_source: 'manual_record';
  /** 逐回合时间线真源。 */
  rounds: Array<{ round: number; draft: ManualRoundDraft }>;
  /** 敌方技能揭示集（pet → 已揭示技能名，含揭示顺序）。 */
  enemy_revealed_skills: Record<string, string[]>;
}
