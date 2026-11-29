/**
 * 随机位哨兵（ADR-233 / ADR-293）——TS 侧唯一常量，禁止再写字面量。
 *
 * 协议事实：
 * - `0x1316` 有 `PetData.pet_type.type == 3`（第一判据）+ `conf_id == 20000000`（第二判据）；
 * - `0x132c` 结算名单没有 `pet_type`，随机位 `formConfId`(f11) 恒为 20000000，
 *   但同槽 `confId`(f12) 是**抽到的精灵真实形态级 id**（不是占位）。
 *
 * 采集侧（`assistantAutoPoller.fetchRandomSlots`）与展示侧（本地快照 random_slots）
 * 共用本模块，避免两处判据漂移。
 */
export const RANDOM_FORM_CONF_ID = 20_000_000;

/** `formConfId`/`confId` 是否为随机位哨兵（类型不合法一律 false，不猜）。 */
export function isRandomFormConf(value: unknown): boolean {
  return typeof value === 'number' && value === RANDOM_FORM_CONF_ID;
}
