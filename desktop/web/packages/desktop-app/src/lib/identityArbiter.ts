/**
 * 身份仲裁纯函数（ADR-393 · 2026-11-23 好友对战连打实锤）。
 *
 * 背景：本机两号（604988215 / 907128850）互打且**双方队伍连打不变**时，新局检测三道
 * 防线同时失效——0x3bc 内容级去重吞掉第二局（`0x3bc命中=3 首发阵容产出=1`）、
 * 0x1316 名单集合不变不判新局、0x132c roster 是结算帧整局不到 ⇒ `starterNames.my` 为空，
 * `currentIdentityStillValid` 的「唯一 owner」分支因 `starterNames.my.length>=2` 不成立
 * 而放行 ⇒ 陈旧锚点/持久化值（另一账号）整局不被复核。
 *
 * 死讯到达时的连锁（ledger_1795414351827）：`owner=604988215`（真我方）≠ `myPid=907128850`
 * ⇒ 死者判 enemy ⇒ `noteSideSegment(killer, dead)` 把 401 段学成敌方 ⇒ 之后 401/403
 * 全部施放归属翻侧（「我方迪莫阵亡变成敌方」的机制性根因）。
 *
 * 两条规则都用**协议结构性事实**，不是启发式：
 * - 规则 A（唯一簇主）：对局中**我方全队**每回合随 0x131a 下发（敌方池结构上不下发，
 *   ADR-369）。因此「簇主只有一组」时该组就是我方——与 starter 名单无关。这条在开局
 *   第一拍池帧到达即可生效，是主修复。
 * - 规则 B（死讯反证）：死讯 `ownerId`（阵亡者归属玩家）与**死者簇的簇主**是两条独立的
 *   协议字段。二者指向同一玩家、且该玩家 ≠ 当前判定 ⇒ 身份判反。**不能拿段基当证据**：
 *   `myClusterBase()` 第一优先就是按当前 `myPlayerId` 给簇主判侧，段基与身份循环依赖。
 *   证据不足（owner 不在已知集合 / 簇主缺席或不吻合）一律不改。
 *
 * ✅ 符合 L1-019（证据不足不猜）、L2-004（纯函数可脱离平台单测）、L1-016（单点决策）
 */

/**
 * 规则 A：唯一簇主 ⇒ 我方 playerId。
 *
 * @param owners 0x131a 池簇主 playerId 集合（已滤 0/负值）
 * @param currentMy 当前已判定的我方 playerId（null = 未判定）
 * @returns 需要写入的我方 playerId；`null` = 证据不足或与现状一致，不改
 */
export function soleOwnerIdentity(owners: readonly number[], currentMy: number | null): number | null {
  const uniq = [...new Set(owners.filter((o) => o > 0))];
  // 两组以上 = 双方都在池里，无法仅凭「唯一」判定（敌我都有 ⇒ 不判）。
  if (uniq.length !== 1) return null;
  const only = uniq[0];
  // 与现状一致 ⇒ 不需要改（返回 null 让调用方零副作用）。
  if (currentMy === only) return null;
  return only;
}

export interface DeathIdentityInput {
  /** 死讯 owner（阵亡者归属玩家）。 */
  ownerId: number | null | undefined;
  /** 死者簇 id（f2）。 */
  deadCluster: number;
  /** 当前已判定的我方 playerId。 */
  currentMy: number | null;
  /**
   * 本局已知玩家集合（roster 两组 ∪ 簇主）。空 = 未知，规则 B 不适用（不猜）。
   */
  knownPlayers: readonly number[];
  /**
   * 死者簇的**簇主**（0x131a 池 `playerId`，协议字段；`undefined` = 该簇无簇主证据）。
   *
   * ★ 不能用「段基」代替：`myClusterBase()` 第一优先就是按当前 `myPlayerId` 给簇主判侧，
   * 段基与身份循环依赖——身份错时段基跟着错，拿它当独立证据等于自证。
   */
  deadClusterOwner: number | undefined;
}

export type DeathIdentityVerdict =
  | { action: 'keep' }
  | { action: 'flip'; myPlayerId: number };

/**
 * 规则 B：死讯反证身份。只在「owner 是已知玩家、≠ 当前判定、且**簇主证据与之吻合**」时翻转。
 *
 * 吻合 = 死者簇的簇主 === owner（协议两处字段互相印证），且簇主 ≠ 当前判定。
 * 簇主缺席时退一步：owner ∈ 已知玩家集合且 ≠ 当前判定仍不足以翻转（可能死者真是
 * 敌方）——此时保持现状，交规则 A 在下一拍轮询纠正。
 */
export function deathIdentityVerdict(input: DeathIdentityInput): DeathIdentityVerdict {
  const { ownerId, currentMy, knownPlayers, deadClusterOwner } = input;
  if (typeof ownerId !== 'number' || !(ownerId > 0)) return { action: 'keep' };
  if (currentMy == null) return { action: 'keep' };
  if (ownerId === currentMy) return { action: 'keep' };
  // owner 必须是本局已知玩家——否则可能是观战局/帧损坏，不据未知 id 翻转身份。
  if (!knownPlayers.includes(ownerId)) return { action: 'keep' };
  // 簇主必须与 owner 互相印证（两条独立协议字段指向同一玩家 = 硬证据）。
  if (deadClusterOwner !== ownerId) return { action: 'keep' };
  return { action: 'flip', myPlayerId: ownerId };
}
