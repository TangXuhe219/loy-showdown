/**
 * 反制推荐 AI 解读——事实构造器（ADR-092 A 批 · LLM 解说层）
 *
 * 分工铁律（F8 / ADR-076 修订口径）：**LLM 只解读，数值全引擎出**。本模块把本地引擎
 * （wasm suggest_counter_pick_v2）的实证产物 + 威胁技能口径戳（B 批）整理为自 contained
 * 的 labelled 块，经 ask 的 `context.kind = 'advisor_explain'`（服务端直答模式：跳意图链、
 * 跳提案链、不落样本库）注入 system；question 为 G 式任务指令，明令「只许引用材料数值」。
 *
 * 纯函数零 IO（L1-003 / F12），可独立单测。
 */
import type { CounterPickV2Op } from '../wasm/teamAdvisor';
import type { AskContextPayload } from '../api/aiAssistant';

/** 威胁技能口径（与 CounterPickCard 徽章同源；ADR-093 三档阶梯：
 *  live 实战主流 build → wiki PVP 使用率参考 → dex 图鉴最高威力假设兜底） */
export interface ThreatBuildSource {
  source: 'live' | 'wiki' | 'dex';
  /** 实战口径时：头名 build 携带率（0~1）与该精灵总出场场数 */
  share?: number;
  usageCount?: number;
}

export interface CounterCommentaryInput {
  op: CounterPickV2Op;
  /** 威胁名 → 技能口径（undefined 视作图鉴假设） */
  threatBuilds?: Record<string, ThreatBuildSource>;
}

/** 击杀判定文案（与引擎 kills_in 语义一一对应，禁止另行推算） */
function killsLabel(killsIn: number): string {
  if (killsIn === 1) return '确1（一发期望伤害 ≥ 其HP）';
  if (killsIn === 2) return '确2（两发期望伤害 ≥ 其HP）';
  return '两发内不确';
}

export interface CounterCommentaryPayload {
  question: string;
  context: AskContextPayload;
}

/**
 * 构造解读请求：context = 引擎实证块 + 口径边界块；question = 任务指令。
 * 服务端 advisor_explain 直答模式消费（数字引用白名单 = 本材料）。
 */
export function buildCounterCommentary(input: CounterCommentaryInput): CounterCommentaryPayload {
  const { op, threatBuilds } = input;
  const dirZh = op.direction === 'magical' ? '魔攻' : '物攻';

  const lines: string[] = [
    `推荐精灵：${op.pet_name}（${dirZh}向｜实证分 ${op.score.toFixed(1)}）`,
    `推荐配装：${op.skills.join('、')}（学习面攻击技优选——参考档按 PVP 使用率排序入池；未消费实战携带率）`,
  ];
  for (const e of op.evidence) {
    const src = threatBuilds?.[e.threat];
    const sourceZh =
      src?.source === 'live'
        ? // ADR-305 AD-2（2026-11-07）：`/analytics/pet-builds` 的数据源 = 工具用户**自报**口径
          // （0x132c 结算帧无技能面）。原文案称「实战主流携带率」= 口径错标；此处如实标注，
          // ADR-305 AD-4（P2 我方配置回流）落地后再改回实战口径并同步本行。
          `工具用户自报主流携带率 ${Math.round((src.share ?? 0) * 100)}%（${src.usageCount ?? 0} 局）`
        : src?.source === 'wiki'
          ? 'PVP 使用率参考（第三方聚合样本，非实战口径）'
          : '图鉴最高威力假设（无实战/参考数据）';
    const surviveZh =
      e.their_damage <= 0 ? '对方无有效攻击技' : e.survives_hits >= 9 ? '可接 9 发以上' : `可接 ${e.survives_hits} 发`;
    lines.push(
      `对 ${e.threat}：我方 ${e.our_skill} 期望伤害 ${e.our_damage} / 其HP ${e.their_hp}（${killsLabel(e.kills_in)}）；` +
        `对方 ${e.their_skill} 期望伤害 ${e.their_damage}（技能口径：${sourceZh}），我方 ${surviveZh}。`,
    );
  }

  return {
    question:
      '请基于【用户上下文】中的实证材料，用 3~5 句话解读这张「AI 反制推荐」卡：' +
      '先说为什么推荐它（引用材料中的具体数值），再点出前提与风险（哪些对方技是「参考/假设」口径、' +
      '速度与先手权未纳入实证），最后给一句实战使用建议。' +
      '只允许引用材料中出现的数值与结论，禁止编造或推算任何新数值；不要输出提案代码块。',
    context: {
      kind: 'advisor_explain',
      blocks: [
        {
          title: '反制推荐实证（本地引擎 damage_core 权威公式，期望伤害。我方=60级/个体0/无性格保守基准；对方=参考档常见配装〔众数性格+天分三维〕，无参考数据回退保守基准）',
          body: lines.join('\n'),
        },
        {
          title: '口径与边界（解读时必须如实声明的前提）',
          body: [
            '「参考」口径 = 该威胁按第三方 PVP 使用率参考取主流配装（技能 + 众数性格 + 天分三维），非实战实证；',
            '「假设」口径 = 该威胁技能按图鉴最高威力取的 worst-case，实战携带率可能很低；',
            '我方为保守基准（个体0/无性格，实际配好后只会更高）；对方按「常见配装」计算，属常见对局而非下限保证；',
            '实证未纳入速度与先手权，也未纳入功能技（控制/强化/回复）价值；',
            '材料中没有的数值一律不得出现在解读里。',
          ].join('\n'),
        },
      ],
    },
  };
}
