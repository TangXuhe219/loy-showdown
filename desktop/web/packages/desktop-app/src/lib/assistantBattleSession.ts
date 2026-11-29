/**
 * 悬浮助手对局会话状态机（W51/9A-2，对齐 Android FloatingBattleSession.kt:88-143 五态语义移植）。
 *
 * 状态流转（场景驱动，sceneType 来自 sceneDetector）：
 * ```
 * IDLE ──starter_select──▶ STARTER_SELECT ──battle_*──▶ BATTLE ──battle_result──▶ RESULT ──▶ ENDED
 * IDLE / ENDED ──battle_*──▶ BATTLE  （录制启动自动识别直接截到战斗帧时；Android 2026-08-30 修复同源）
 * ```
 * - IDLE：无对局；识别到首发 → 开始对局；先识别到 battle_*（游戏已在对局中）→ 直接进 BATTLE；
 * - STARTER_SELECT：首发选择；识别到 battle_* → 进入对局；
 * - BATTLE：对局中；识别到结算界面 → RESULT；
 * - RESULT：结算判定（胜负=胜利方名字与首发记录的我方/敌方玩家名匹配，onResultScene）→ ENDED 写历史。
 *
 * 结算判据（对齐 FloatingBattleSession.kt:157-166）：游戏结算界面无「胜负」字样，
 * 唯一区别是呈现胜利方名字；胜负 = 结算名字 与 首发记录的 myPlayerName/enemyPlayerName 匹配；
 * 无法判定一律 "unknown"（**未判定**，不硬造——游戏无平局，ADR-252）。
 *
 * ENDED 收尾（Android finish 语义）：写对局历史（matchType 桌面归 assistant_sim 桶 +
 * assistantGuided=1）、镜像 finished、释放对局中抑制（inBattle 归 false）。写历史经注入的
 * onFinished 回调由调用方落库（桌面 = battleRecordStore.saveBattleRecord），本模块保持纯逻辑
 * 零 Tauri 依赖，可 node 冒烟。Android 无「15s 收尾」定时器口径（第八轮分派笔误已销案），
 * 会话生命周期完全由场景驱动。
 */

/** 会话阶段（对齐 FloatingBattleSessionContract.Phase）。 */
export type AssistantSessionPhase = 'idle' | 'starter_select' | 'battle' | 'result' | 'ended';

/** 对局结算判定结果（ADR-252）：`win`/`loss` = 已判定；`unknown` = **未判定**（判定失败/中断，
 *  不是「平局」——游戏无平局，未判定不进统计池）。 */
export type AssistantBattleResult = 'win' | 'loss' | 'unknown';

/** 随机精灵槽位记录（桌面识别链暂无槽级判定来源，契约先行；对齐 RandomSlotRecord 形状子集）。 */
export interface AssistantRandomSlot {
  slot: number;
  /** 随机类型占位（桌面暂恒 'unknown'，Android 端为识别产物）。 */
  randomType: string;
}

/** 横幅解析反查用精灵引用（对齐 BattleBannerParserContract.PetRef 形状子集）。 */
export interface AssistantPetRef {
  /** 自定义/识别展示名。 */
  displayName: string;
  /** 官方精灵名。 */
  petName: string;
  formId?: string;
}

/** 对局累积数据（对齐 FloatingBattleSessionContract.SessionData 字段）。 */
export interface AssistantSessionData {
  startedAt: number;
  endedAt: number | null;
  myPlayerName: string;
  enemyPlayerName: string;
  myScore: string;
  enemyScore: string;
  myTeamName: string;
  enemyTeamName: string;
  /** 回合事件流（每项 = 一回合的事件列表；ENDED 写历史 turns 数据源）。 */
  turns: string[][];
  /** 引擎回合镜像（onTurnBoundary 写入；totalTurns 仍以 turns.size 为准，Android 同口径）。 */
  currentTurn: number;
  myRandomSlots: AssistantRandomSlot[];
  enemyHasRandom: boolean;
  starterCalibrated: boolean;
}

function emptySessionData(): AssistantSessionData {
  return {
    startedAt: 0,
    endedAt: null,
    myPlayerName: '',
    enemyPlayerName: '',
    myScore: '',
    enemyScore: '',
    myTeamName: '',
    enemyTeamName: '',
    turns: [],
    currentTurn: 0,
    myRandomSlots: [],
    enemyHasRandom: false,
    starterCalibrated: false,
  };
}

/** ENDED 写历史产物（调用方落库为 BattleRecord 的中间形状）。 */
export interface AssistantBattleRecordDraft {
  result: AssistantBattleResult;
  totalTurns: number;
  startedAt: number;
  endedAt: number;
  myPlayerName: string;
  enemyPlayerName: string;
  myTeamName: string;
  enemyTeamName: string;
  myScore: string;
  enemyScore: string;
  turns: string[][];
  myRandomSlots: AssistantRandomSlot[];
  enemyHasRandom: boolean;
}

export class AssistantBattleSession {
  phase: AssistantSessionPhase = 'idle';
  data: AssistantSessionData = emptySessionData();

  /** 我方精灵映射（首发界面建立，供横幅解析反查精灵）。 */
  myPets: AssistantPetRef[] = [];
  /** 敌方精灵映射。 */
  enemyPets: AssistantPetRef[] = [];
  /** 战斗横幅事件流（按发生顺序累积，供浮窗展示）。 */
  bannerEvents: Array<Record<string, unknown>> = [];

  /** ENDED 写历史回调（注入式 sink；桌面调用方接 battleRecordStore，测试注入 spy）。 */
  private readonly onFinished: ((record: AssistantBattleRecordDraft) => void) | null;

  /**
   * 名字归一化（注入式；默认恒等）。
   *
   * 美术字体渲染出的繁体字形会被 OCR 原样输出（真机实证：结算「無敵戰神DQ」），
   * 而本会话持有的是简体玩家名，严格 `===` 会静默落 draw。归一化实现由调用方注入
   * （桌面 = Rust 单一真相源经 WASM 下发的 normalizeTradToSimp），本模块保持
   * **纯逻辑零外部依赖**、可 node 冒烟。
   */
  private readonly normalizeName: (name: string) => string;

  /** 上一帧已记录的横幅原始文本快照（同一横幅连续帧不重复累积，Android 2026-08-28 修复）。 */
  private lastBannerRaw: Set<string> = new Set();

  /** V59：协议回合数观测（0x132c rounds；finish 取 max(turns, 此值)——权威回合口径）。 */
  private protocolRounds = 0;

  constructor(opts?: {
    onFinished?: (record: AssistantBattleRecordDraft) => void;
    normalizeName?: (name: string) => string;
  }) {
    this.onFinished = opts?.onFinished ?? null;
    this.normalizeName = opts?.normalizeName ?? ((name: string) => name);
  }

  /** 是否已在对局中（STARTER_SELECT / BATTLE / RESULT；对局中抑制信号，9B 消费）。 */
  get inBattle(): boolean {
    return (
      this.phase === 'starter_select' ||
      this.phase === 'battle' ||
      this.phase === 'result'
    );
  }

  /**
   * 场景驱动流转（每次投票产出稳定场景后调用；Android onSceneDetected 全语义移植）。
   *
   * @param sceneType starter_select / battle_4skills / battle_7skills / battle_result / unknown
   */
  onSceneDetected(sceneType: string): void {
    if (sceneType === 'starter_select') {
      // 新对局开始：IDLE / ENDED → 重置并开始新对局；已在首发/对局/结算中不重置
      //（防中途误触「确认首发」打断对局）。
      if (
        this.phase !== 'starter_select' &&
        this.phase !== 'battle' &&
        this.phase !== 'result'
      ) {
        this.phase = 'starter_select';
        this.data = { ...emptySessionData(), startedAt: Date.now() };
        this.myPets = [];
        this.enemyPets = [];
        this.bannerEvents = [];
        this.lastBannerRaw = new Set();
        this.protocolRounds = 0;
      }
      return;
    }
    if (sceneType === 'battle_4skills' || sceneType === 'battle_7skills') {
      if (this.phase === 'starter_select') {
        this.phase = 'battle';
        return;
      }
      // IDLE / ENDED 也允许直接进 BATTLE（录制启动时已在对局中）；新对局重置累计数据。
      if (this.phase === 'idle' || this.phase === 'ended') {
        this.data = { ...emptySessionData(), startedAt: Date.now() };
        this.myPets = [];
        this.enemyPets = [];
        this.bannerEvents = [];
        this.lastBannerRaw = new Set();
        this.protocolRounds = 0;
        this.phase = 'battle';
      }
      // 已在对局中 / 结算中不打断（防战斗中途误触）。
      return;
    }
    if (sceneType === 'battle_result') {
      if (this.phase === 'battle') {
        this.phase = 'result';
      }
    }
  }

  // ── V57（2026-10-03 断点收口）：会话生命周期协议驱动化 ──────────────────────
  // 根因（三局实锤 + 断点围剿批留痕钉死）：inBattle 唯一置位路径 = 视觉场景判定
  // onSceneDetected('starter_select')；分辨率标定失配（如 1024×768）时场景判定恒失败
  // ⇒ 会话恒 idle ⇒ 结算帧被丢 / 每局兜底 draw / 对局中抑制链全死——而战斗卡走协议
  // 引擎镜像照常渲染（「看起来在工作」掩盖了生命周期瘫痪）。
  // 修法 = 协议信号共写同一状态机（先到先迁移；守卫与视觉路径同款防重入语义，
  // 两源互不打断）。返回是否发生了迁移（调用方仅据此留痕，防逐回合刷日志）。

  /**
   * 协议开局信号（`0x3bc` 首发名单事件；Rust 侧已做跨局内容去重 + 新钥重置）。
   * 语义同 `onSceneDetected('starter_select')`：新对局重置；已在首发/对局/结算中
   * 不重置（防对局中 3bc 重复推送打断）。
   */
  onProtocolStarter(): boolean {
    if (
      this.phase === 'starter_select' ||
      this.phase === 'battle' ||
      this.phase === 'result'
    ) {
      return false;
    }
    this.phase = 'starter_select';
    this.data = { ...emptySessionData(), startedAt: Date.now() };
    this.myPets = [];
    this.enemyPets = [];
    this.bannerEvents = [];
    this.lastBannerRaw = new Set();
    this.protocolRounds = 0;
    return true;
  }

  /**
   * 协议回合推进（`0x131a` 回合观测事件）。语义同 battle 场景迁移：
   * starter_select → battle；idle/ended → battle（新对局重置累计数据）。
   */
  onProtocolTurn(): boolean {
    if (this.phase === 'battle') return false;
    if (this.phase === 'idle' || this.phase === 'ended') {
      this.data = { ...emptySessionData(), startedAt: Date.now() };
      this.myPets = [];
      this.enemyPets = [];
      this.bannerEvents = [];
      this.lastBannerRaw = new Set();
      this.protocolRounds = 0;
    }
    // starter_select / result → battle（回合观测到达 = 对局进行中的硬证据）。
    this.phase = 'battle';
    return true;
  }

  /** V59：记录协议回合数（0x132c rounds）。新对局清零见四处新局分支与 reset()
   *  （protocolRounds 是类字段、不在 emptySessionData 内，必须随分支显式清——
   *  24h 审查实证：漏清致第 2 局起 totalTurns 被上一局单调 max 污染落库）。
   *  本方法持 max 仅防同局结算重放，不承担跨局隔离。 */
  recordProtocolRounds(rounds: number): void {
    if (rounds > this.protocolRounds) this.protocolRounds = rounds;
  }

  /**
   * 结算胜负判定（Android onResultScene 全语义移植）。
   *
   * 胜负只能通过名字匹配：结算界面呈现的名字 与 首发记录的 myPlayerName /
   * enemyPlayerName 匹配；未识别到 / 均不匹配 → **"unknown"（未判定）**。
   *
   * 两侧同时经 normalizeName 归一化后比对：OCR 按字形输出繁体（「無敵戰神DQ」）
   * 而记录名是简体，严格比对会静默判失败——判定失败不等于平局（ADR-252）。
   */
  onResultScene(winnerName: string | null): AssistantBattleResult {
    if (winnerName != null && winnerName !== '') {
      const winner = this.normalizeName(winnerName);
      if (
        this.data.myPlayerName !== '' &&
        winner === this.normalizeName(this.data.myPlayerName)
      ) {
        return 'win';
      }
      if (
        this.data.enemyPlayerName !== '' &&
        winner === this.normalizeName(this.data.enemyPlayerName)
      ) {
        return 'loss';
      }
    }
    return 'unknown';
  }

  /** 累积回合事件（events 为一回合的事件列表；ENDED 写历史时作为 turns 落库）。 */
  recordTurn(events: string[]): void {
    if (events.length === 0) return;
    this.data = { ...this.data, turns: [...this.data.turns, events] };
  }

  /** 更新我方玩家名（首发玩家名区域识别填充）。 */
  updateMyPlayerName(name: string): void {
    this.data = { ...this.data, myPlayerName: name };
  }

  /** 更新敌方玩家名。 */
  updateEnemyPlayerName(name: string): void {
    this.data = { ...this.data, enemyPlayerName: name };
  }

  /** 更新我方分数（非空才覆盖，防识别抖动清空；不参与胜负判定，仅展示）。 */
  updateMyScore(score: string): void {
    if (score.trim() === '' || score === this.data.myScore) return;
    this.data = { ...this.data, myScore: score };
  }

  /** 更新敌方分数（语义同 updateMyScore）。 */
  updateEnemyScore(score: string): void {
    if (score.trim() === '' || score === this.data.enemyScore) return;
    this.data = { ...this.data, enemyScore: score };
  }

  /** 更新我方随机精灵配置。 */
  updateMyRandomSlots(slots: AssistantRandomSlot[]): void {
    this.data = { ...this.data, myRandomSlots: slots };
  }

  /** 更新敌方随机标记（批10B-3① 起证据源 = 首发链 random_mark 问号角标像素探针；
   * battle 场景 indicator OCR 不可读不作置位源）。 */
  updateEnemyHasRandom(hasRandom: boolean): void {
    this.data = { ...this.data, enemyHasRandom: hasRandom };
  }

  /** 标记首发已按场上头像识别校准（幂等；新对局重置后可再次校准）。 */
  markStarterCalibrated(): boolean {
    if (this.data.starterCalibrated) return false;
    this.data = { ...this.data, starterCalibrated: true };
    return true;
  }

  /**
   * 回合边界回调：引擎 turn 镜像到 data.currentTurn（单一真相源镜像，不参与推进判定）。
   */
  onTurnBoundary(turn: number): void {
    this.data = { ...this.data, currentTurn: turn };
  }

  /** 更新首发精灵映射（重置横幅事件流与去重快照，Android 同语义）。 */
  updateLineupPets(myPets: AssistantPetRef[], enemyPets: AssistantPetRef[]): void {
    this.myPets = myPets;
    this.enemyPets = enemyPets;
    this.bannerEvents = [];
    this.lastBannerRaw = new Set();
  }

  /**
   * 累积战斗横幅事件（按发生顺序追加；去重：当帧所有事件 raw 与上一帧相同时跳过）。
   * 事件形状由调用方定义（桌面 = BattleBannerEvent），本模块按 raw 串去重。
   */
  recordBannerEvents(events: Array<{ raw: string } & Record<string, unknown>>): void {
    if (events.length === 0) return;
    const currentRaw = new Set(events.map((e) => e.raw));
    if (setEquals(currentRaw, this.lastBannerRaw)) return;
    this.lastBannerRaw = currentRaw;
    this.bannerEvents = [...this.bannerEvents, ...events];
  }

  /**
   * 结束对局并写历史（RESULT 判定完成 / 手动结束兜底）。
   *
   * 已 ENDED 时幂等返回 null；否则置 ENDED、组记录草稿并交注入回调落库
   * （写历史失败不抛异常——调用方自行兜底，对局数据不阻断悬浮助手使用）。
   *
   * @returns 记录草稿（调用方可再消费；无回调时也返回草稿）
   */
  finish(result: AssistantBattleResult): AssistantBattleRecordDraft | null {
    if (this.phase === 'ended') return null;
    const endedAt = Date.now();
    this.data = { ...this.data, endedAt };
    this.phase = 'ended';
    const record: AssistantBattleRecordDraft = {
      result,
      // V59：协议回合数（0x132c rounds，用户金标准）优先于视觉/横幅 turns——
      // 视觉链缺失时 turns 恒空（实锤 17 回合照常推进却落库回合 0）。
      totalTurns: Math.max(this.data.turns.length, this.protocolRounds),
      startedAt: this.data.startedAt,
      endedAt,
      myPlayerName: this.data.myPlayerName,
      enemyPlayerName: this.data.enemyPlayerName,
      myTeamName: this.data.myTeamName,
      enemyTeamName: this.data.enemyTeamName,
      myScore: this.data.myScore,
      enemyScore: this.data.enemyScore,
      turns: this.data.turns,
      myRandomSlots: this.data.myRandomSlots,
      enemyHasRandom: this.data.enemyHasRandom,
    };
    try {
      this.onFinished?.(record);
    } catch {
      /* 写历史失败不抛异常（Android finish 同语义：记录日志，不阻断悬浮助手） */
    }
    return record;
  }

  /** 重置会话（新对局 / 手动放弃当前对局）。 */
  reset(): void {
    this.phase = 'idle';
    this.data = emptySessionData();
    this.myPets = [];
    this.enemyPets = [];
    this.bannerEvents = [];
    this.lastBannerRaw = new Set();
    this.protocolRounds = 0;
  }
}

/** 集合相等（横幅去重快照比对）。 */
function setEquals(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}
