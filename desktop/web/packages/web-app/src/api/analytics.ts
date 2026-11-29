/**
 * 数据分析 API
 *
 * 对齐 battle_server analytics_routes.dart 的只读统计端点：
 * - GET /analytics/seasons — 赛季列表
 * - GET /analytics/pets — 精灵使用率/胜率（梯度与表格数据源）
 * - GET /analytics/teams — 热门阵容统计
 *
 * ✅ 符合 L1-002（API 层收口于 services/api）
 * ✅ 符合 L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 赛季信息 */
export interface SeasonEntry {
  id: number;
  name: string;
  start_at: string | null;
  end_at: string | null;
  is_active: boolean;
}

/** 精灵使用率条目（对齐 PetUsageEntry） */
export interface PetUsageEntry {
  pet_name: string;
  /** ADR-247：形态身份（`uploaded` 统计键；ADR-305 起公开面走 `pvp_frames` ⇒ 恒 null）。 */
  form_uid?: string | null;
  /** ADR-305：协议 confId（`pvp_frames` 的统计键；`uploaded` 行恒 null）。
   *  展示名由服务端读取时经内嵌 conf 映射解析——不要用本字段反查名字（L1-016 单源）。 */
  conf_id?: number | null;
  /** ADR-247：形态名（同物种多形态展示 `pet_name（form_name）`）。 */
  form_name?: string | null;
  usage_count: number;
  win_count: number;
  loss_count: number;
  /** 胜率 0-1 小数 */
  win_rate: number;
  total_matches: number;
  uploaded_match_count: number;
  uploaded_win_rate: number | null;
  online_win_rate: number | null;
  share_usage_count: number;
  weighted_usage_rate: number | null;
  battle_usage_rate: number | null;
  share_usage_rate: number | null;
  /** 首发次数（服务端 `lead_count`）。ADR-305 DBT-STATS-034：公开面切 `pvp_frames` 后
   *  结算帧无首发观测 ⇒ 服务端恒返回 0（消费端按「无首发计数」处理，收敛路径 = P2 回流）；
   *  缺省 = 旧服务端未返回，不猜。 */
  lead_count?: number;
  /** ADR-176 玩家口径：窗口内携带过该精灵的去重账号数（每账号每窗口 1 票）。 */
  unique_users?: number;
  /** ADR-176：窗口内活跃账号数（玩家口径分母）。 */
  active_users?: number;
  /** ADR-176：玩家普及率 0-1（分母为 0 → null）。排名以该值为准。 */
  pick_rate_player?: number | null;
  /** ADR-176：样本是否充分（活跃账号 ≥ 10 且计入场次 ≥ 30）；false 时不展示排名/百分比。 */
  sample_sufficient?: boolean;
  /** ADR-176 修订：已判定局数（win+loss；胜率分母）。缺省 = 旧服务端，不猜。 */
  win_rate_decided?: number;
  /** ADR-176 修订：玩家口径胜率（每账号收缩胜率等权平均；每账号 1 票）。 */
  win_rate_player?: number | null;
  /** ADR-176 修订：已判定账号数（玩家口径胜率分母）。 */
  unique_decided_users?: number;
  /** ADR-176 修订：胜率是否可展示（数据集充分 + 判定局数 ≥ 20 + 判定账号 ≥ 3）；false → 显示「—」。 */
  win_rate_sufficient?: boolean;
}

/** ADR-176：使用率响应的口径元信息（与 entries 同源，禁止跨总体合并展示）。 */
export interface PetUsageMeta {
  dataset: string;
  active_users: number;
  sample_sufficient: boolean;
  /** 玩家口径数据起点（YYYY-MM-DD）；null = 尚无数据。 */
  player_metric_since: string | null;
  min_players: number;
  min_games: number;
  /** ADR-303 D2：窗口元数据（信息条呈现用；null = 无界兜底）。 */
  window_since?: string | null;
  window_until?: string | null;
  counted_games?: number | null;
}

export interface PetUsageDetailed {
  entries: PetUsageEntry[];
  meta: PetUsageMeta;
}

/** 热门阵容条目 */
export interface TeamCompositionEntry {
  team_identity: string;
  pet_names: string[];
  /** 服务端字段为 resonance_magic_name（此前前端读错键，徽标从未显示——ADR-303 D1 顺手修）。 */
  resonance_magic_name?: string | null;
  usage_count: number;
  win_count: number;
  loss_count: number;
  win_rate: number;
  /** ADR-176 修订：玩家口径 + 展示闸。 */
  unique_users?: number;
  active_users?: number;
  pick_rate_player?: number | null;
  sample_sufficient?: boolean;
  win_rate_decided?: number;
  win_rate_player?: number | null;
  unique_decided_users?: number;
  win_rate_sufficient?: boolean;
  /** ADR-228：平均对局回合（null = 无数据；pvp_frames=协议 rounds，uploaded=自报 total_turns）。 */
  avg_rounds?: number | null;
  /** ADR-228：计入时长统计的局数。 */
  rounds_games?: number;
  /** ADR-228 AD-8：分回合段胜率（速攻判据完整形态；空数组 = 无数据）。 */
  round_buckets?: TeamRoundBucketEntry[];
  /** ADR-302 D5：随机位数量（>0 = 含随机位的行，服务端已滤出主列表；0 = 全固定）。 */
  random_slots?: number;
  /** ADR-251：形态级组成键（null = 含未识别槽/非完整 6 只，不参与广场来源匹配）。 */
  composition_key?: string | null;
  /** ADR-251：是否存在公开来源阵容（false ⇒ 弹层出隐私占位）。 */
  has_public_source?: boolean;
  /** ADR-251：公开来源阵容（仅 `include_sources=true` 时返回）。 */
  source_lineups?: LineupSourceItem[];
  /** ADR-251：逐槽权威 form_uid（与 `pet_names` 同序；空数组 = 有槽解析不出）。 */
  form_uids?: string[];
}

/** ADR-251：广场公开来源阵容（弹层「来源阵容」）。 */
export interface LineupSourceItem {
  id: string;
  title: string;
  author_account_id: string;
  author_name?: string | null;
  author_avatar_url?: string | null;
  like_count: number;
  copy_count: number;
}

/** 阵容榜口径元信息（ADR-241：数据集级样本闸 + 活跃玩家数，供名次接闸与说明文案）。 */
export interface TeamCompositionMeta {
  dataset: string;
  active_users: number;
  /** 数据集级闸（活跃账号 ≥10 且计入场次 ≥30）；false ⇒ 榜单不排名次。 */
  sample_sufficient: boolean;
  min_players: number;
  min_games: number;
  /** ADR-303 D2：窗口元数据（信息条呈现用；null = 无界兜底）。 */
  window_since?: string | null;
  window_until?: string | null;
  counted_games?: number | null;
}

/** 阵容×回合分桶胜率（玩家口径；前端 decided ≥ 5 才渲染，小样本不出假精确） */
export interface TeamRoundBucketEntry {
  bucket: string;
  decided: number;
  win_rate: number;
  win_rate_player?: number | null;
}

/**
 * ADR-233：含随机位的阵容骨架条目（`subject_kind='lineup_skeleton'`）。
 * 随机槽每局抽到不同精灵 ⇒ 完整阵容键每局都是新键；骨架键 = 固定位 + 随机属性集合，
 * 槽序无关（服务端排序后拼键），是「2 定 + 4 随」类阵容唯一的跨局累计口径。
 */
export interface TeamSkeletonEntry {
  /** `{固定位 conf 升序 '-'}|{随机属性升序 ','}`；属性未知记 `?`。 */
  skeleton_key: string;
  /** 固定位精灵名（不含抽到的随机精灵）。 */
  fixed_pet_names: string[];
  /** 随机位数量。 */
  random_slots: number;
  /** 随机属性 unit_type（升序；null = 属性未知，历史记录无 pet_type）。 */
  random_units: Array<number | null>;
  usage_count: number;
  win_count: number;
  loss_count: number;
  win_rate: number;
  unique_users: number;
  active_users: number;
  pick_rate_player?: number | null;
  sample_sufficient: boolean;
  win_rate_decided: number;
  win_rate_player?: number | null;
  unique_decided_users: number;
  win_rate_sufficient: boolean;
  /** ADR-303 D3/D4：骨架组成键（`{固定 uid 升序}|{属性码升序}`；null = 无固定位/未识别）。 */
  composition_key?: string | null;
  /** ADR-303 D4：固定位组成键（与全固定阵容同键 ⇒ 前端合并成一张卡；null = 不可分组）。 */
  fixed_composition_key?: string | null;
  /** ADR-303 D3：是否存在广场公开来源阵容。 */
  has_public_source?: boolean;
  /** ADR-303 D3：公开来源阵容（含点赞/复制）。 */
  source_lineups?: LineupSourceItem[];
  /** ADR-303 D3：固定位权威 form_uid（与 fixed_pet_names 同序）。 */
  form_uids?: string[];
}

/** 总览统计（对齐服务端 AnalyticsOverview：/analytics/overview） */
export interface AnalyticsOverview {
  season_id: number;
  total_matches: number;
  unique_players: number;
  avg_rating: number;
  avg_turns: number;
  time_range: string;
}

/** 时间范围（对齐 Flutter DataHubFilterState） */
export type TimeRange = 'season' | '7d' | '30d';

/** 排行榜条目（对齐服务端 LeaderboardEntry；is_ai / avatar_url 均已由服务端回传） */
export interface LeaderboardEntry {
  rank: number;
  user_id: string;
  username: string;
  rating: number;
  wins: number;
  losses: number;
  win_rate: number;
  streak: number;
  /** 是否 AI 玩家（UI 黄色标签区分；服务端 players.is_ai，恒回该键） */
  is_ai?: boolean;
  /** 头像 URL（ADR-049 AD-4：经 players.account_id → users.avatar_url 解析）。
   *  **可空**：人类玩家未设置头像 = null；AI 玩家无账号亦恒为 null（合法状态，禁止前端伪造）。 */
  avatar_url?: string | null;
}

/** 我的排名响应（对齐服务端 MyRankResponse；rank 为 null = 未上榜） */
export interface MyRankResponse {
  rank: number | null;
  user_id: string;
  username: string;
  rating: number;
  wins: number;
  losses: number;
  win_rate: number;
}

/** 精灵对位胜率条目（对齐服务端 MatchupEntry：/analytics/matchups） */
export interface MatchupEntry {
  opponent_name: string;
  win_count: number;
  loss_count: number;
  total_matches: number;
  /** 胜率 0-1 小数 */
  win_rate: number;
  /** 上传（战斗助手/手动）对局数；分组小字用，旧版服务端缺失时为 null/缺省（migration025） */
  uploaded_match_count?: number;
  /** 上传口径胜率 0-1（无样本为 null） */
  uploaded_win_rate?: number | null;
  /** 在线口径胜率 0-1（无样本为 null） */
  online_win_rate?: number | null;
  /** ADR-176 修订：玩家口径（本侧精灵 vs 对方精灵）+ 展示闸。 */
  unique_users?: number;
  active_users?: number;
  sample_sufficient?: boolean;
  win_rate_decided?: number;
  win_rate_player?: number | null;
  unique_decided_users?: number;
  win_rate_sufficient?: boolean;
}

export const analyticsApi = {
  /** 赛季列表 */
  listSeasons: async (): Promise<SeasonEntry[]> => {
    const { data } = await client.get('/analytics/seasons');
    return (data.entries ?? []) as SeasonEntry[];
  },

  /** 总览统计（总对局数/独立玩家/平均评分/平均回合数） */
  getOverview: async (seasonId: number, timeRange: TimeRange = 'season'): Promise<AnalyticsOverview> => {
    const { data } = await client.get('/analytics/overview', {
      params: { season_id: seasonId, time_range: timeRange },
    });
    return data as AnalyticsOverview;
  },

  /** 精灵使用率/胜率（limit=0 全量，供梯度百分位计算） */
  listPetUsage: async (seasonId: number, timeRange: TimeRange = 'season', limit = 0): Promise<PetUsageEntry[]> => {
    const { data } = await client.get('/analytics/pets', {
      params: { season_id: seasonId, time_range: timeRange, limit },
    });
    return (data.entries ?? []) as PetUsageEntry[];
  },

  /**
   * ADR-176：精灵使用率 + **口径元信息**（玩家口径排名 / 样本闸）。
   * 消费方必须读 `meta.sample_sufficient` 再决定是否展示排名/百分比；
   * `sort='player'`（默认）按去重账号数排序，`'battles'` 按曝光场次。
   */
  listPetUsageDetailed: async (
    seasonId: number,
    timeRange: TimeRange = 'season',
    limit = 0,
    sort: 'player' | 'battles' = 'player',
  ): Promise<PetUsageDetailed> => {
    const { data } = await client.get('/analytics/pets', {
      params: { season_id: seasonId, time_range: timeRange, limit, sort },
    });
    return {
      entries: (data.entries ?? []) as PetUsageEntry[],
      meta: {
        dataset: (data.dataset as string) ?? 'uploaded',
        active_users: (data.active_users as number) ?? 0,
        // 旧服务端无该字段 → 视为不充分（不得把未归一数据当权威，L1-019）。
        sample_sufficient: data.sample_sufficient === true,
        player_metric_since: (data.player_metric_since as string | null) ?? null,
        min_players: (data.min_players as number) ?? 10,
        min_games: (data.min_games as number) ?? 30,
        window_since: (data.window_since as string | null) ?? null,
        window_until: (data.window_until as string | null) ?? null,
        counted_games: (data.counted_games as number | null) ?? null,
      },
    };
  },

  /** 热门阵容统计（limit=0 全量，供阵容梯度百分位计算）。
   *  ADR-305 AD-1：公开面主口径 = `pvp_frames`（真实对局）；`dataset` 参数已退役
   *  （仍保留形参以兼容调用方，服务端一律按真实对局返回——自报已撤出公开页）。 */
  listTeamCompositions: async (
    seasonId: number,
    timeRange: TimeRange = 'season',
    limit = 0,
  ): Promise<TeamCompositionEntry[]> => {
    const groups = await analyticsApi.listTeamCompositionGroups(seasonId, timeRange, limit);
    return groups.entries;
  },

  /**
   * ADR-233：完整阵容 + 含随机位骨架（同一次请求两个口径）。
   * `skeletons` 只随真实对局（`pvp_frames`）有数据（随机位判据来自协议名单帧）。
   *
   * ADR-241：额外返回顶层口径元信息——阵容榜的「名次接闸」（数据集级样本不足不排名次）
   * 与精灵表同口径；旧服务端缺字段时按**不充分**处理（不得把未归一数据当权威，L1-019）。
   *
   * ADR-305 AD-1/AD-2：`dataset` 参数已退役（自报撤出公开页），服务端恒按真实对局返回。
   */
  listTeamCompositionGroups: async (
    seasonId: number,
    timeRange: TimeRange = 'season',
    limit = 0,
    _dataset?: 'uploaded' | 'pvp_frames',
    includeSources = false,
  ): Promise<{ entries: TeamCompositionEntry[]; skeletons: TeamSkeletonEntry[]; meta: TeamCompositionMeta }> => {
    const { data } = await client.get('/analytics/teams', {
      params: {
        season_id: seasonId,
        time_range: timeRange,
        limit,
        ...(includeSources ? { include_sources: true } : {}),
      },
    });
    return {
      entries: (data.entries ?? []) as TeamCompositionEntry[],
      skeletons: (data.skeletons ?? []) as TeamSkeletonEntry[],
      meta: {
        dataset: (data.dataset as string) ?? 'pvp_frames',
        active_users: (data.active_users as number) ?? 0,
        sample_sufficient: data.sample_sufficient === true,
        min_players: (data.min_players as number) ?? 10,
        min_games: (data.min_games as number) ?? 30,
        window_since: (data.window_since as string | null) ?? null,
        window_until: (data.window_until as string | null) ?? null,
        counted_games: (data.counted_games as number | null) ?? null,
      },
    };
  },

  /** 排行榜（登录；page/page_size 分页，默认 20/页） */
  getLeaderboard: async (params: { page?: number; pageSize?: number } = {}): Promise<LeaderboardEntry[]> => {
    const { data } = await client.get('/leaderboard', {
      params: { page: params.page ?? 1, page_size: params.pageSize ?? 20 },
    });
    return data as LeaderboardEntry[];
  },

  /** 我的排名（登录；rank 为 null 表示未上榜） */
  getMyRank: async (): Promise<MyRankResponse> => {
    const { data } = await client.get('/leaderboard/me');
    return data as MyRankResponse;
  },

  /**
   * 精灵对位胜率（登录；pet_name 为基础精灵名；order 默认胜率降序）。
   * ADR-303 D2：接时间轴（time_range 随数据页筛选；缺省 season 兼容旧行为）+ 回窗口元数据。
   */
  getMatchups: async (
    petName: string,
    params: { seasonId?: number; timeRange?: TimeRange; limit?: number; minSamples?: number } = {},
  ): Promise<{ entries: MatchupEntry[]; meta: PetUsageMeta }> => {
    const { data } = await client.get('/analytics/matchups', {
      params: {
        pet_name: petName,
        season_id: params.seasonId,
        time_range: params.timeRange,
        limit: params.limit ?? 20,
        min_samples: params.minSamples ?? 5,
        order: 'win_rate_desc',
      },
    });
    return {
      entries: (data.entries ?? []) as MatchupEntry[],
      meta: {
        dataset: (data.dataset as string) ?? 'pvp_frames',
        active_users: (data.active_users as number) ?? 0,
        sample_sufficient: data.sample_sufficient === true,
        player_metric_since: (data.player_metric_since as string | null) ?? null,
        min_players: (data.min_players as number) ?? 10,
        min_games: (data.min_games as number) ?? 30,
        window_since: (data.window_since as string | null) ?? null,
        window_until: (data.window_until as string | null) ?? null,
        counted_games: (data.counted_games as number | null) ?? null,
      },
    };
  },
};

// ── ADR-060 v2.1: 技能组(build)携带率 ──

/** 主流技能组条目（组合整体使用率,不拆单技能） */
export interface PetBuildEntry {
  skills: string[];
  nature_name: string | null;
  usage_count: number;
  win_count: number;
  loss_count: number;
  /** 携带率 0~1（该 build / 该精灵全部 build） */
  share: number;
  win_rate: number;
  /** ADR-176 修订：玩家口径 + 展示闸。 */
  unique_users?: number;
  active_users?: number;
  sample_sufficient?: boolean;
  win_rate_decided?: number;
  win_rate_player?: number | null;
  unique_decided_users?: number;
  win_rate_sufficient?: boolean;
}

/** 精灵主流 build（实战携带口径;空 entries = 无实战数据,消费方回退图鉴） */
// ── ADR-206 D7/E10：单精灵技能携带率（悬浮助手敌方候选排序 + 展示） ──

/** 单技能携带率条目（服务端按账号归一，ADR-176；`share` = 携带该技账号 / 有效账号）。 */
export interface PetSkillUsageEntry {
  skill_name: string;
  carried_users: number;
  /** 0~1。 */
  share: number;
  /** 参与统计的账号数（该精灵）。 */
  decided?: number;
}

/**
 * 单精灵技能携带率（ADR-206 D7 第一级：真实本服数据）。
 *
 * **闸门语义**：`sample_sufficient=false` 时 `entries` 仍可能有序但调用方**不得展示百分比**
 * （阈值以下样本的百分比会比「没有」更误导，L1-019）；此时降级到 BWIKI 参考 / 学习面。
 */
export interface PetSkillUsageResponse {
  pet_name: string;
  season_id: number;
  dataset: string;
  accounts: number;
  sample_sufficient: boolean;
  min_players: number;
  min_games: number;
  entries: PetSkillUsageEntry[];
}

export const petSkillUsageApi = {
  get: async (petName: string, seasonId = 1): Promise<PetSkillUsageResponse | null> => {
    if (!petName) return null;
    const { data } = await client.get('/analytics/pet-skill-usage', {
      params: { pet_name: petName, season_id: seasonId },
    });
    return data && Array.isArray(data.entries) ? (data as PetSkillUsageResponse) : null;
  },
};

export const petBuildsApi = {
  list: async (petName: string, seasonId = 1, limit = 8): Promise<PetBuildEntry[]> => {
    const { data } = await client.get('/analytics/pet-builds', {
      params: { pet_name: petName, season_id: seasonId, limit },
    });
    return (data.entries ?? []) as PetBuildEntry[];
  },
};

// ── ADR-133 属性环境指数 ──

/** 潜力候选（ADR-133 P5：联防 × 低使用；六维门槛在消费端应用）。 */
export interface TypeMetaPotentialEntry {
  conf_id: number;
  name: string;
  form_name: string;
  counter_score: number;
  potential_raw: number;
}

/** 单属性排行行（18 行；双指数 + 使用率代表精灵 + 潜力候选）。 */
export interface TypeMetaTypeEntry {
  type: string;
  pressure_raw: number;
  pressure_score: number;
  counter_raw: number;
  counter_score: number;
  representatives: Array<{ conf_id: number; name: string; form_name: string; count: number }>;
  /** 潜力候选（服务端 top 8；旧响应缺字段 → 消费端按空处理）。 */
  potential?: TypeMetaPotentialEntry[];
}

/** 时间序列分桶（7d/30d=日点、season=周点；粒度随切换而变）。 */
export interface TypeMetaSeriesBucket {
  bucket: string;
  games: number;
  pressure: Record<string, number>;
  counter: Record<string, number>;
}

export interface TypeMetaResponse {
  season_id: number;
  time_range: string;
  band_policy: string;
  sample_games: number;
  sample_pets: number;
  min_games: number;
  /** 样本闸（ADR-133 拍板 4）：false = 消费端整区隐藏，不做灰显参考值。 */
  sufficient: boolean;
  types: TypeMetaTypeEntry[];
  series: TypeMetaSeriesBucket[];
}

export const typeMetaApi = {
  /** seasonId=0 → 服务端用活跃赛季（与 DataHub「0 = 活跃赛季」约定一致）。 */
  get: async (
    seasonId = 0,
    timeRange: TimeRange = 'season',
    bandPolicy: 'high' | 'all' = 'high',
  ): Promise<TypeMetaResponse> => {
    const { data } = await client.get('/analytics/type-meta', {
      params: { season_id: seasonId, time_range: timeRange, band_policy: bandPolicy },
    });
    return data as TypeMetaResponse;
  },
};

// ── ADR-133 P6: 精灵梯度分时间序列 ──

/** 梯度系列桶（entries 与 PetUsageEntry 同型；梯度分/档位由端侧计算器逐桶计算）。 */
export interface TierSeriesBucket {
  bucket: string;
  entries: PetUsageEntry[];
}

export interface TierSeriesResponse {
  season_id: number;
  time_range: string;
  buckets: TierSeriesBucket[];
}

export const tierSeriesApi = {
  get: async (timeRange: TimeRange = 'season'): Promise<TierSeriesResponse> => {
    const { data } = await client.get('/analytics/tier-series', {
      params: { season_id: 0, time_range: timeRange },
    });
    return data as TierSeriesResponse;
  },
};

// ── ADR-305：技能使用面 / 我方配置分布（公开只读；真实对局主口径） ──

/** 技能使用条目（`/analytics/skill-usage`）。 */
export interface SkillUsageEntry {
  /** 协议 `f2` 原值（聚合键；名字读取时解析，未命中 `name=null`）。 */
  skillId: string;
  /** 技能名（读取时映射；null = 未识别，DBT-PROTO-019）。 */
  name: string | null;
  /** 类别：`skill` = 技能 / `trait` = 特性·被动（`f11` 混两空间，2xxxxx 段为 trait）。 */
  kind?: 'skill' | 'trait' | null;
  /** 出现局数（每局每技能 1 次、只计上传者本侧）。 */
  battles: number;
  win: number;
  loss: number;
  uniqueUsers: number;
  /** 使用率 0-1（分母 = 活跃账号）。 */
  pickRate: number | null;
  winRate: number | null;
  winRatePlayer: number | null;
  winRateSufficient: boolean;
  /** 名字是否解析出（false = 未识别，原 id 可审计）。 */
  resolved: boolean;
}

export interface SkillUsageResponse {
  time_range: string;
  dataset: string;
  caliber: string;
  countedGames: number;
  activeUsers: number;
  sampleSufficient: boolean;
  playerMetricSince: string | null;
  minPlayers: number;
  minGames: number;
  /** 未识别条目数（映射覆盖披露，DBT-PROTO-019）。 */
  unresolvedEntries: number;
  skillMapSize: number;
  entries: SkillUsageEntry[];
}

export const skillUsageApi = {
  list: async (seasonId: number, timeRange: TimeRange, limit = 0): Promise<SkillUsageResponse> => {
    const { data } = await client.get('/analytics/skill-usage', {
      params: { season_id: seasonId, time_range: timeRange, limit },
    });
    return data as SkillUsageResponse;
  },
};

/** 性格分布条目（`/analytics/pet-config` 的 `natures`）。 */
export interface PetNatureEntry {
  formUid: string;
  /** 形态展示名（读取时映射；null = 形态名缓存缺行）。 */
  petName: string | null;
  nature: string;
  battles: number;
  uniqueUsers: number;
  pickRate: number | null;
  win: number;
  loss: number;
}

/** 技能携带面条目（`/analytics/pet-config` 的 `carriedSkills`）。 */
export interface PetCarriedSkillEntry {
  formUid: string;
  petName: string | null;
  skillId: string;
  skillName: string | null;
  battles: number;
  uniqueUsers: number;
  pickRate: number | null;
  win: number;
  loss: number;
}

export interface PetConfigResponse {
  time_range: string;
  dataset: string;
  caliber: string;
  countedGames: number;
  activeUsers: number;
  sampleSufficient: boolean;
  playerMetricSince: string | null;
  minPlayers: number;
  minGames: number;
  natures: PetNatureEntry[];
  carriedSkills: PetCarriedSkillEntry[];
  totalNatures: number;
  totalCarriedSkills: number;
}

export const petConfigApi = {
  get: async (seasonId: number, timeRange: TimeRange, limit = 0): Promise<PetConfigResponse> => {
    const { data } = await client.get('/analytics/pet-config', {
      params: { season_id: seasonId, time_range: timeRange, limit },
    });
    return data as PetConfigResponse;
  },
};
