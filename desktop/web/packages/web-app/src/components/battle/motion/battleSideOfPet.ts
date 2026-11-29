/**
 * 精灵 id → 侧别（ADR-336）——**唯一的解析单点**。
 *
 * ## 为什么必须集中在这里
 *
 * 引擎里同一个精灵有**两套标识**，混用会静默失效：
 * - 事件里的 `attacker_id` / `pet_id` / `new_pet_id`：`spec.id`，形如 `雷伊_0`
 *   （`boundary-common/src/snapshot.rs` 的 `format!("{}_{}", name, i)`）；
 * - 状态视图里的 `instance_id`：数字（`state_json`），UI 侧常拿它当 `id` 用。
 *
 * 2026-11-10 实机事故：本地 AI 对战页只按 `String(instance_id)` 建表，
 * 而事件带的是 `名字_槽位` ⇒ 每条事件都判不出侧别 ⇒ **整场零动效**（用户报「完全没看到动效」）。
 * 修法 = 两种口径都登记（同侧），并把这张表做成单点，禁止各页再各写一套。
 *
 * ## 镜像冲突（2026-11-11 收紧）
 *
 * 左右互搏/镜像对局里，双方可能出现**同名同槽位**（两边都有 `雷伊_0`）。
 * 旧实现「后写覆盖先写」⇒ 这类事件全部被划到后登记的一侧 = 按猜的演，动效方向会错。
 * 现收紧为：同键跨侧冲突 ⇒ **判不出（null），该条不出动作**（与「不猜」条款一致）。
 *
 * ## 玩家 id 消歧（可选第三参）
 *
 * `skill_used` / `faint` / `revive` / `switch` 等事件**自带 `player_id`**——它是无歧义的
 * 侧别证据，优先级高于 id 表（镜像局也能判对）。`playerSides` 由页面提供：
 * - wasm 本地局：`build_state` 固定 `p1` = side0 / `p2` = side1（snapshot.rs 硬编码）；
 * - 在线局：`state.sides[].player_id`（本机一侧 = my）。
 * `damage` / `status_tick` 不带 `player_id`，镜像局仍判不出 ⇒ 不出动作（诚实降级，
 * 彻底消歧需要引擎侧给事件带侧别 = core 域，另行立项）。
 *
 * ## 边界
 *
 * 判不出返回 `null`（不猜）；调用方据此跳过该条动效，绝不按「敌方」兜底。
 */

export type BattleSide = 'my' | 'opp';

/** 最小精灵信息（两种口径都可能只给一部分）。 */
export interface SidePetLike {
  /** 状态视图 id（通常是 `String(instance_id)`）。 */
  id: string;
  name: string;
}

export interface BuildSideOfPetOptions {
  /** 玩家 id → 侧别（事件带 `player_id` 时优先按它判，镜像局消歧）。 */
  playerSides?: Record<string, BattleSide>;
}

/** id 表值：null = 同键跨侧冲突（镜像局），判不出。 */
type SideEntry = BattleSide | null;

/**
 * 建立 `petId → 侧别` 查表。
 *
 * 同时登记：
 * - `pet.id`（UI/状态视图口径）
 * - `${name}_${index}`（引擎事件口径 `spec.id`）
 *
 * 同键登记到不同侧 ⇒ 记为冲突（null），**不是后写覆盖**。
 */
export function buildSideOfPet(
  myPets: SidePetLike[],
  oppPets: SidePetLike[],
  opts?: BuildSideOfPetOptions,
): ((petId: string, playerId?: string) => BattleSide | null) | undefined {
  if (myPets.length === 0 && oppPets.length === 0 && !opts?.playerSides) return undefined;
  const map = new Map<string, SideEntry>();
  const add = (side: BattleSide, pets: SidePetLike[]): void => {
    pets.forEach((p, i) => {
      // 三种口径都登记：状态视图 id / 引擎 `名字_槽位` / **纯名字**（回放真值舞台兜底）。
      for (const key of [p.id, p.name ? `${p.name}_${i}` : '', p.name]) {
        if (!key) continue;
        const prev = map.get(key);
        if (prev === undefined) map.set(key, side);
        else if (prev !== side) map.set(key, null);
      }
    });
  };
  add('my', myPets);
  add('opp', oppPets);
  return (petId: string, playerId?: string): BattleSide | null => {
    // 玩家 id 是事件自带的无歧义证据，优先于 id 表。
    if (playerId) {
      const byPlayer = opts?.playerSides?.[playerId];
      if (byPlayer) return byPlayer;
    }
    const direct = map.get(petId);
    if (direct !== undefined) return direct;
    // 回放「真值舞台」没有真实槽位（数组下标 ≠ 协议槽位），事件 id 可能是
    // `名字_3` 而舞台只注册了 `名字_0` ⇒ 退而按名字查。同名跨侧在建表时已标
    // null（镜像冲突），fallback 同样不会猜侧。
    const base = petId.replace(/_\d+$/, '');
    return base !== petId ? (map.get(base) ?? null) : null;
  };
}
