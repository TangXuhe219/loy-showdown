/**
 * ADR-333 P2：回放事实（`replay_facts/v1`）——客户端构造器与**校验**（纯函数，零 IO）。
 *
 * 契约唯一真相源 = `core/battle-core/src/replay_facts.rs`（Rust；服务端按它二次校验）。
 * 本模块只负责把采集层手头的协议观测**投影**成同一形状，规则逐条对齐：
 * 回合号 > 0、严格递增、同回合幂等、槽位 0..=5、条目上限、回合上限。
 *
 * **不在这里做的事**（避免第二份真相，L1-016）：
 * - 不解析协议字节（解析仍由 Rust `protocol-wire` 负责）；
 * - 不派生任何引擎量（伤害/预测不进事实，映射 ADR-333 D3）；
 * - 不推测未观测字段（`null` = 没看到，回放端显示「未知」）。
 */

/** 与 Rust `MAX_TURNS` 同口径。 */
export const REPLAY_FACTS_MAX_TURNS = 200;
/** 与 Rust `MAX_BYTES` 同口径（服务端 413 闸）。 */
export const REPLAY_FACTS_MAX_BYTES = 64 * 1024;
export const REPLAY_FACTS_MAX_HP_PER_TURN = 24;
export const REPLAY_FACTS_MAX_DEATHS_PER_TURN = 12;
/** 槽位上界（双方各 6 槽，0 基）。 */
export const REPLAY_FACTS_MAX_SLOT = 5;
/** schema 标识（与 Rust `SCHEMA` 逐字相同）。 */
export const REPLAY_FACTS_SCHEMA = 'replay_facts/v1';

/** 侧别（JSON 用 0/1，与 Rust `Side::index` 同口径）。 */
export type ReplaySide = 0 | 1;

/** 一回合的增量事实（未观测 = null，不补默认值）。 */
export interface ReplayTurnFact {
  turn: number;
  myOnField: number | null;
  enemyOnField: number | null;
  /** `[side, slot, hp]`（只含本回合**变化**的槽位）。 */
  hp: Array<[ReplaySide, number, number]>;
  /** `[side, slot]`（本回合新阵亡）。 */
  deaths: Array<[ReplaySide, number]>;
}

/** 拒收原因（与 Rust `IngestError` 一一对应，便于两端日志对齐）。 */
export type ReplayIngestError =
  | 'turn_not_positive'
  | 'turn_regressed'
  | 'duplicate'
  | 'slot_out_of_range'
  | 'overflow';

/** 构造一局回放事实（幂等追加 + 与 Rust 同口径的拒收）。 */
export class ReplayFactsBuilder {
  readonly battleId: string;
  readonly platform: string;
  readonly capturedAt: string;
  private readonly turns: ReplayTurnFact[] = [];
  private droppedCount = 0;

  constructor(battleId: string, platform: string, capturedAt: string) {
    this.battleId = battleId;
    this.platform = platform;
    this.capturedAt = capturedAt;
  }

  /** 追加一回合；失败时返回原因并累加 `dropped`（不静默丢弃）。 */
  ingest(fact: ReplayTurnFact): ReplayIngestError | null {
    if (!Number.isInteger(fact.turn) || fact.turn <= 0) {
      this.droppedCount += 1;
      return 'turn_not_positive';
    }
    const last = this.turns[this.turns.length - 1];
    if (last) {
      if (fact.turn === last.turn) {
        this.droppedCount += 1;
        return 'duplicate';
      }
      if (fact.turn < last.turn) {
        this.droppedCount += 1;
        return 'turn_regressed';
      }
    }
    if (this.turns.length >= REPLAY_FACTS_MAX_TURNS) {
      this.droppedCount += 1;
      return 'overflow';
    }
    if (
      fact.hp.length > REPLAY_FACTS_MAX_HP_PER_TURN ||
      fact.deaths.length > REPLAY_FACTS_MAX_DEATHS_PER_TURN
    ) {
      this.droppedCount += 1;
      return 'overflow';
    }
    const slotOf = (value: number | null): boolean =>
      value === null || (Number.isInteger(value) && value >= 0 && value <= REPLAY_FACTS_MAX_SLOT);
    if (!slotOf(fact.myOnField) || !slotOf(fact.enemyOnField)) {
      this.droppedCount += 1;
      return 'slot_out_of_range';
    }
    for (const [, slot] of fact.hp) {
      if (!Number.isInteger(slot) || slot < 0 || slot > REPLAY_FACTS_MAX_SLOT) {
        this.droppedCount += 1;
        return 'slot_out_of_range';
      }
    }
    for (const [, slot] of fact.deaths) {
      if (!Number.isInteger(slot) || slot < 0 || slot > REPLAY_FACTS_MAX_SLOT) {
        this.droppedCount += 1;
        return 'slot_out_of_range';
      }
    }
    this.turns.push(fact);
    return null;
  }

  get turnCount(): number {
    return this.turns.length;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  /** 没有观测到任何回合 ⇒ 不值得上传（服务端也会 400）。 */
  get isEmpty(): boolean {
    return this.turns.length === 0;
  }

  /** 契约载荷（字段顺序与 Rust `to_json` 一致，便于两端 golden 比对）。 */
  toPayload(): {
    schemaVer: string;
    battleId: string;
    platform: string;
    capturedAt: string;
    dropped: number;
    turns: ReplayTurnFact[];
  } {
    return {
      schemaVer: REPLAY_FACTS_SCHEMA,
      battleId: this.battleId,
      platform: this.platform,
      capturedAt: this.capturedAt,
      dropped: this.droppedCount,
      turns: this.turns,
    };
  }

  /** 序列化后的字节数（上传前自检；与服务端 64KB 闸同口径）。 */
  byteLen(): number {
    return new TextEncoder().encode(JSON.stringify(this.toPayload())).length;
  }
}

/**
 * 从**协议观测**构造一回合事实（投影，不推断）。
 *
 * @param turn   协议回合号（`0x131a` 收束口径）
 * @param observed 本回合已知变化；缺字段 = 未观测 ⇒ 对应位置 null/空数组
 */
export function buildTurnFact(observed: {
  turn: number;
  myOnField?: number | null;
  enemyOnField?: number | null;
  hp?: Array<[ReplaySide, number, number]>;
  deaths?: Array<[ReplaySide, number]>;
}): ReplayTurnFact {
  return {
    turn: observed.turn,
    myOnField: observed.myOnField ?? null,
    enemyOnField: observed.enemyOnField ?? null,
    hp: observed.hp ?? [],
    deaths: observed.deaths ?? [],
  };
}
