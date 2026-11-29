/**
 * 战前军师分析留存（ADR-369，2026-11-20 用户拍板：「开局生成，然后可以在军师的 tab
 * 加一个区域常驻呈现，可以随时查看分析的结果，甚至对局结束之后生成的也可以保留」）。
 *
 * 定位：**分析与复盘资料**，不是真值——分析里的敌方性格/个体/技能全部是先验假设
 *（L1-019），留存只用于回看/复盘/反馈哪部分没做好；任何计算链路禁止把它当真值消费
 *（L1-020 同族纪律）。
 *
 * 存储：localStorage `loyshowdown_desktop_assistant.starterAnalysis.v1`（最多 20 条，
 * 新的在前；写失败静默——纯展示副产物，不影响对局）。H5/浮窗经 DTO 读快照（浮窗模块态
 * 与主窗不互通——ADR-095 D4 口径）。
 */
const STORAGE_KEY = 'loyshowdown_desktop_assistant.starterAnalysis.v1';
const MAX_ENTRIES = 20;

export interface StarterAnalysisSectionView {
  /** 分区标题（如「首发建议」「敌方先验」）。 */
  title: string;
  /** 分区正文行（自有格式器的成品文案；不再二次加工）。 */
  lines: string[];
}

export interface StarterAnalysisRecord {
  /** 采集时刻（ms）。 */
  at: number;
  /** 我方阵容摘要（如「方舟毒变种1 · 6/6」）。 */
  mySummary: string;
  /** 敌方摘要（如「敌方 0/6（不可见）」。 */
  enemySummary: string;
  /** 建议首发槽（0 基；null = 无建议）。 */
  recommendedSlot: number | null;
  /** 分析正文（自有格式器成品）。 */
  text: string;
  /** 数据来源/降级说明（必须随附——分析可信度）。 */
  dataNotes: string[];
  /** 分区结构（军师 tab 常驻区渲染用）。 */
  sections: StarterAnalysisSectionView[];
}

/** 纯函数：把新记录并入历史（新的在前、截断到上限；幂等不去重——同刻重复生成就记两条）。 */
export function mergeAnalysisHistory(
  history: readonly StarterAnalysisRecord[],
  entry: StarterAnalysisRecord,
  max = MAX_ENTRIES,
): StarterAnalysisRecord[] {
  return [entry, ...history].slice(0, max);
}

/** 内存缓存（DTO 每拍读取：避免每帧同步 localStorage IO；record 同步维护）。 */
let memoryCache: StarterAnalysisRecord[] | null = null;

function loadHistory(): StarterAnalysisRecord[] {
  if (memoryCache) return memoryCache;
  if (typeof window === 'undefined' || !window.localStorage) {
    memoryCache = [];
    return memoryCache;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    memoryCache = Array.isArray(parsed)
      ? parsed.filter(
          (x): x is StarterAnalysisRecord =>
            !!x && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string',
        )
      : [];
  } catch {
    memoryCache = [];
  }
  return memoryCache;
}

function saveHistory(history: StarterAnalysisRecord[]): void {
  memoryCache = history;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
  } catch {
    /* 配额/隐私模式失败：静默（纯展示副产物，不影响对局） */
  }
}

/** 记一条战前分析（开局生成后调用；失败静默）。 */
export function recordStarterAnalysis(entry: Omit<StarterAnalysisRecord, 'at'> & { at?: number }): void {
  try {
    const record: StarterAnalysisRecord = {
      at: entry.at ?? Date.now(),
      mySummary: entry.mySummary,
      enemySummary: entry.enemySummary,
      recommendedSlot: entry.recommendedSlot,
      text: entry.text,
      dataNotes: [...entry.dataNotes],
      sections: entry.sections.map((s) => ({ title: s.title, lines: [...s.lines] })),
    };
    saveHistory(mergeAnalysisHistory(loadHistory(), record));
  } catch {
    /* 留存是展示副产物：任何异常静默（不影响对局；调用点已有首发分析日志） */
  }
}

/** 最近一条战前分析（军师 tab 常驻区消费；null = 尚无）。 */
export function getLatestStarterAnalysis(): StarterAnalysisRecord | null {
  return loadHistory()[0] ?? null;
}

/** 历史（新的在前；军师 tab 列表消费）。 */
export function getStarterAnalysisHistory(): StarterAnalysisRecord[] {
  return loadHistory();
}
