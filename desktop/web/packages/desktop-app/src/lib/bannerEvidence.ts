/**
 * 横幅施放证据留存（ADR-210 · 2026-10-28）。
 *
 * 背景（实机 2026-10-09 05:29:32 铁证）：未收录技能 id 的**唯一名字来源**是横幅原文
 * （`先距的加油蟹使出了會4加油！`），但旧实现只在尾段后缀匹配到**图鉴在册名**时才留
 * 观察，未匹配直接 return ⇒ 证据只剩一行 diag 日志，且 `assistant_vision_trace.jsonl`
 * 是会话级尾缓存（轮转后 10-09 的原文已不存在）——事后无法复核。
 *
 * 本模块的定位：把「横幅读到的那一瞬间」原样留存，**不做名字猜测**（视觉只做辅助，
 * CORR-RECOG-020「人工裁决唯一真值」不变）。消费方：
 * - `protocolTruthFeed.recentBannerSkillName`：只有匹配到在册名（`name !== ''`）才供
 *   F-43① 显示仲裁使用——未匹配名永不直填；
 * - `protocolTruthFeed` 推未收录技能行时把未匹配证据冻结到 `ProtocolActionLine.bannerEvidence`；
 * - 修正落盘时随载荷交给 Rust（`manual_correction_set_skill_name` 的 evidence 面），
 *   由 `skill_name_evidence_match` 派生 tier（evidence / manual）。
 *
 * 纯状态 + 纯函数（无 IO / 无 Tauri / 无 wasm 依赖），可独立 smoke。
 *
 * ✅ 符合 L1-003（UI 只渲染，判定落 Rust）、L2-004（可脱离平台单测）、
 *    L2-011（证据提取单点，禁第二份实现）
 */

/** 一条横幅施放证据（原文留存，非"已认定的名字"）。 */
export interface BannerCastEvidence {
  /** 与图鉴在册名后缀匹配到的名字；`''` = 未匹配（未收录 id 的名字候选面）。 */
  name: string;
  /** 「使出了」之后的尾段原文（去尾部标点/空白；保留 OCR 噪声，不改写）。 */
  tail: string;
  /** 整条横幅原文（对账时人能读到的完整上下文）。 */
  raw: string;
  /** 观测时刻（ms epoch）。 */
  at: number;
  /**
   * 横幅所在侧别（ADR-276 D4/T3）：`ally_skill_banner` → my、`enemy_skill_banner` → enemy。
   * 缺席 = 旧调用方未传（按 unknown 处理，不参与按侧仲裁）。
   */
  side?: 'my' | 'enemy';
}

/** 尾段长度上限：技能名规范上限 14 字（生成器 MAX_NAME_LEN），留 OCR 噪声余量。 */
const TAIL_MAX = 24;

/** 尾段需要剥掉的收尾符号（OCR 常把「。」「！」读进名字段）。 */
const TRAILING_JUNK = new Set(['！', '!', '。', '，', ',', '、', ' ', '\u3000', '~', '～', '…']);

/**
 * 从横幅原文提取施放尾段（纯函数）：取**最后一个**「使出了」之后的文本，剥尾部标点。
 * 提取失败（无锚点 / 空尾段）返回 null——调用方据此跳过，不猜。
 */
export function extractCastTail(text: string): string | null {
  const t = (text ?? '').trim();
  const marker = t.lastIndexOf('使出了');
  if (marker < 0) return null;
  let tail = t.slice(marker + 3).trim();
  while (tail.length > 0 && TRAILING_JUNK.has(tail[tail.length - 1])) {
    tail = tail.slice(0, -1);
  }
  if (tail.length === 0) return null;
  return tail.slice(0, TAIL_MAX);
}

/**
 * 当前证据（**按侧**单槽：每侧只保留最近一条）。
 *
 * ADR-276 T3（2026-11-04）：旧实现是**全局单值** ⇒ 双方同回合各出一招时，后到的横幅
 * 覆盖先到的（实机 `会13飞` 与敌方横幅交替刷新），归属仲裁只能靠「≥2 施放就弃配」兜底，
 * 结果每回合都弃配。按侧分槽后，我方行取我方横幅、敌方行取敌方横幅，互不覆盖。
 */
const currentBySide: Record<'my' | 'enemy' | 'unknown', BannerCastEvidence | null> = {
  my: null,
  enemy: null,
  unknown: null,
};

/**
 * 记录一条横幅施放文本。`matchedName` = 调用方经在册名表匹配到的名字（空串 = 未匹配）。
 * **未匹配也记录**——这正是未收录 id 的唯一证据来源（ADR-210 §3.1）。
 * `side` = 横幅区域侧别（ADR-276 T3：按侧仲裁，双方同回合各出一招不再互相污染）。
 */
export function noteBannerEvidence(
  raw: string,
  matchedName: string,
  side?: 'my' | 'enemy',
  now = Date.now(),
): BannerCastEvidence | null {
  const tail = extractCastTail(raw);
  if (tail === null) return null;
  const rec: BannerCastEvidence = {
    name: matchedName ?? '',
    tail,
    raw: (raw ?? '').trim(),
    at: now,
    ...(side ? { side } : {}),
  };
  currentBySide[side ?? 'unknown'] = rec;
  return rec;
}

/** 最近一条证据（不分侧；诊断/兼容用途）。 */
function latestEvidence(): BannerCastEvidence | null {
  let best: BannerCastEvidence | null = null;
  for (const ev of Object.values(currentBySide)) {
    if (ev && (!best || ev.at > best.at)) best = ev;
  }
  return best;
}

/** 近窗证据（默认 6s，与 F-43① 仲裁同窗）；过期返回 null。
 *  `side` 给出时只读该侧槽（无该侧证据 = null，**不回落另一侧**——回落就是归属错源）。 */
export function getBannerEvidence(
  ttlMs = 6000,
  now = Date.now(),
  side?: 'my' | 'enemy',
): BannerCastEvidence | null {
  const ev = side ? currentBySide[side] : latestEvidence();
  if (!ev) return null;
  if (now - ev.at > ttlMs) return null;
  return ev;
}

/**
 * 近窗**未匹配**证据（未收录 id 的名字候选面）：已匹配到在册名时返回 null——
 * 那条文本既能显示又能定案，不需要"候选"语义。
 */
export function getUnmatchedBannerEvidence(
  ttlMs = 6000,
  now = Date.now(),
  side?: 'my' | 'enemy',
): BannerCastEvidence | null {
  const ev = getBannerEvidence(ttlMs, now, side);
  return ev !== null && ev.name === '' ? ev : null;
}

/** 新局/停止时清空（证据只对本局有意义，跨局复用会把上一局横幅挂到新局行上）。 */
export function resetBannerEvidence(): void {
  currentBySide.my = null;
  currentBySide.enemy = null;
  currentBySide.unknown = null;
}

/** 测试/诊断用：读原始状态（不做 TTL 过滤；`side` 缺省 = 最近一条）。 */
export function peekBannerEvidence(side?: 'my' | 'enemy'): BannerCastEvidence | null {
  return side ? currentBySide[side] : latestEvidence();
}
