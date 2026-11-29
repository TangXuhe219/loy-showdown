//! 通用 AI 助手 · 确定性核验规则（ADR-421 P1「核验单源」）。
//!
//! 本 crate 只含**纯函数**（零 IO / 零 DB 依赖），供 battle-server 与 wasm 共用同一份实现：
//! - [`check_groundedness`]：接地校验（ADR-036）——名录内实体 / 数字是否出自白名单文本；
//! - [`check_fabrication`]：编造名硬拦截（ADR-123 层3）——名单形态候选三重放行后仍无出处；
//! - [`EntityLexicon`]：项目实体名录（图鉴精灵 / 形态 + 技能 + 特性 + 术语）。
//!
//! 口径与已知局限（ADR-036 §2.2 / ADR-123 / CORR-AI-005）：
//! - 编造名抽取遵循**宁漏勿误**：漏检只少一道闸覆盖，误检会撤回合法回答；
//!   只覆盖**顿号名单**（引号通道因产品名/口语短语精确率不足已停用，2026-11-28），
//!   「，」/ 空格 / 项目符号名单不抽取；
//! - 未接地实体 / 数字为 R1 观测态（软告警）；数字派生误报已知；
//! - 名录加载（权威库 SELECT）在调用方，本 crate 不依赖 rusqlite。

use std::collections::HashSet;

/// 名录收录的最小字符数：单字名在中文正文必然误命中，不参与扫描
/// （同 `ai_tools/pokedex.rs::MIN_SCAN_KEY_CHARS` 口径）。
const MIN_NAME_CHARS: usize = 2;

/// 无 `%` 后缀的个位数 ≤ 6 视为噪音（「6 只」「近 7 天」中的 7 由白名单兜住、「T0」的 0），
/// 不参与数字校验。
const MAX_TRIVIAL_NUMBER: u64 = 6;

/// 接地校验报告（纯数据，便于单测与日志结构化）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GroundednessReport {
    /// 回答中出现、但白名单文本中不存在的项目实体名。
    pub ungrounded_entities: Vec<String>,
    /// 回答中出现、但白名单文本中不存在的数字 token（含 `%` 形态）。
    pub ungrounded_numbers: Vec<String>,
}

impl GroundednessReport {
    /// 是否全部接地（无未接地实体、无未观数字）。
    pub fn is_grounded(&self) -> bool {
        self.ungrounded_entities.is_empty() && self.ungrounded_numbers.is_empty()
    }
}

/// 项目实体名录（去重、剔除单字名；图鉴数据运行期不变）。
#[derive(Debug, Clone, Default)]
pub struct EntityLexicon {
    names: Vec<String>,
}

impl EntityLexicon {
    /// 由名字列表直接构造（去重 + trim + 剔除单字名；测试与集成评测用）。
    pub fn from_names<I: IntoIterator<Item = String>>(names: I) -> Self {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for n in names {
            let n = n.trim().to_string();
            if n.chars().count() >= MIN_NAME_CHARS && seen.insert(n.clone()) {
                out.push(n);
            }
        }
        Self { names: out }
    }

    /// 名录条数。
    pub fn len(&self) -> usize {
        self.names.len()
    }

    /// 名录是否收录该名字（精确匹配；供编造名检测 [`check_fabrication`] 复用）。
    pub fn contains(&self, name: &str) -> bool {
        self.names.iter().any(|n| n == name)
    }

    /// 名录是否为空（加载失败的降级形态：仅校验数字）。
    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }
}

/// 校验入口（纯函数，便于单测）。
///
/// - `answer`：本轮回答全文；
/// - `allowed_texts`：白名单文本（D6）——本轮 block、会话内用户消息与历史回答。
///   任一文本**子串包含**抽取物即视为已接地（容忍 block 内既有格式如「胜率 58.3%」）；
/// - `lexicon`：项目实体名录。
pub fn check_groundedness(
    answer: &str,
    allowed_texts: &[String],
    lexicon: &EntityLexicon,
) -> GroundednessReport {
    let allowed_contains = |needle: &str| allowed_texts.iter().any(|t| t.contains(needle));

    let mut report = GroundednessReport::default();
    for name in &lexicon.names {
        if answer.contains(name.as_str()) && !allowed_contains(name) {
            report.ungrounded_entities.push(name.clone());
        }
    }
    for token in extract_number_tokens(answer) {
        if !allowed_contains(&token) {
            report.ungrounded_numbers.push(token);
        }
    }
    report
}

/// 泛称词表（ADR-123 层3）：名单 / 引号形态中出现这些**非实体泛称**不视为编造——
/// 通用经验层的合法概念枚举（如「物攻、魔攻、速度」）须放行，只拦精灵 / 技能 / 特性级实体名。
/// 维护口径：只收**系统名 / 战斗概念 / 元话语**，禁止收录任何具体实体名；漏收导致误拦时
/// 由「带反馈重试一次」兜底（模型改写措辞即可通过），净误拦代价 = 一次额外上游调用。
const GENERIC_TERMS: &[&str] = &[
    // 攻防与六维泛称
    "物攻", "魔攻", "攻击", "防御", "魔防", "特防", "速度", "血量", "生命值", "物理攻击",
    "魔法攻击", "耐久", "属性", "数值", "六维", "种族值", "个体值", "性格", "加点",
    // 战斗机制泛称
    "先手", "后手", "先手权", "克制", "被克", "双克", "抗性", "克制面", "打击面", "防守面",
    "克制链", "回合", "冷却", "威力", "能耗", "能量", "怒气", "连击", "吸血", "护盾", "治疗",
    "回复", "增益", "减益", "强化", "弱化", "能力等级", "印记", "状态", "异常", "中毒",
    "麻痹", "睡眠", "冰冻", "烧伤", "害怕", "命中", "闪避", "暴击", "固定伤害", "持续伤害",
    "反伤", "免疫", "净化", "驱散", "嘲讽", "束缚", "换人", "换宠", "上场", "下场", "退场",
    "首发", "替补", "迅捷", "共鸣", "共鸣魔法",
    // 阵容 / 玩法泛称
    "输出", "坦克", "辅助", "控制", "消耗", "爆发", "续航", "站场", "启动", "节奏", "开局",
    "残局", "收尾", "点杀", "群攻", "单体", "核心", "主力", "工具人", "针对", "泛用", "阵容",
    "队伍", "配队", "配招", "搭配", "组合", "携带", "技能格", "天敌", "内战", "镜像", "对位",
    // 图鉴 / 站内元话语
    "图鉴", "梯度", "赛季", "段位", "排名", "胜率", "使用率", "出场率", "携带率", "星级",
    "技能", "技能石", "血脉", "特性", "形态", "物种", "精灵", "术语", "机制", "机制术语",
    "名单", "交集", "学习面", "站内数据", "项目数据", "通用经验", "数据", "推断", "口径",
    // 站名 / 产品名（2026-11-28 实机：模型引用「洛奕对战」被误判为未收录实体）
    "洛奕", "洛奕对战", "洛克王国", "站内", "本项目", "站",
    // 战报 / 复盘元话语（ADR-143 replay-v2，2026-10-19）：模型在赛后分析中会用顿号串起
    // 「伤害、阵亡、换人」这类过程描述，或引用「真值/影子/偏差」——均非项目实体，误拦会
    // 导致整段复盘被撤回（用户实机所见「回答已撤回」）。
    "伤害", "阵亡", "击杀", "击败", "胜负", "胜利", "失败", "平局", "回合数", "总回合",
    "效果", "附加", "触发", "真值", "影子", "复盘", "赛后", "如果重来", "关键回合",
    "行动行", "回合末", "协议", "观测", "推演", "偏差", "操作选择", "可改进", "双方",
    "我方", "敌方",
];

/// 名字候选长度下限（单字名在中文正文必误命中，同 [`MIN_NAME_CHARS`]）。
const MIN_CANDIDATE_CHARS: usize = 2;
/// 名字候选长度上限（技能 / 精灵名普遍 ≤6 字；7~8 字多为「幽影树带草系补点」这类散文短语）。
///
/// ADR-421 P1 实机回归（2026-11-28）：上限 8 时散文短语整体通过并被硬闸误判撤回；
/// 收到 6（事故 fixture 的编造名最长 6 字，仍全数命中）。
const MAX_CANDIDATE_CHARS: usize = 6;
/// 顿号链认定的最少成员数（≥3 才视作「名单」；两词并列在中文正文太常见）。
const MIN_CHAIN_ITEMS: usize = 3;

/// 抽取回答中「名单形态」的名字候选（ADR-123 层3，纯函数便于单测）。
///
/// **只保留顿号链**（ADR-421 P2，2026-11-28）：以「、」分隔的连续 ≥3 个成员、链起点带
/// 名单类标签（精灵/技能/特性/名单/候选…），每个成员为 2..=6 字。
///
/// 引号通道已**停用**：实机证明精确率不足——模型引用「洛奕对战」「悬浮助手」「战前推荐」
/// 等站名/产品功能名会被判成未收录实体并替换成占位，代价远大于收益。孤立引号名不再检
///（已知漏检，登记于 CORR-AI-005；宁漏勿误）。
pub fn extract_name_candidates(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();

    // 顿号链（边界模型）：名单成员必贴「、」边缘——对每个「、」边界取**左段右缘片段**
    //    （最后一个分隔符之后 / 无分隔符即整段）与**右段左缘片段**（第一个分隔符之前 /
    //    无分隔符即整段）；连续 ≥2 个合法边界（≈ ≥3 成员）才认定为名单并整段收候选。
    //    边缘约束保证 label 前缀（「……名单：」）与链尾粘连的后续句子不进候选。
    let segments: Vec<&str> = text.split('、').collect();
    let mut boundary_run: Vec<(String, String)> = Vec::new();
    for pair in segments.windows(2) {
        let (left_frag, left_delim, left_label) = right_edge_fragment(pair[0]);
        let left = trim_candidate(left_frag);
        let right = trim_candidate(left_edge_fragment(pair[1]));
        if is_candidate_shape(&left) && is_candidate_shape(&right) {
            // ADR-421 P1：链起点必须是**名单类标签 + 列表引入符**——
            // 句中散文（「）被水」「，不抗；…」）与功能描述（「可用功能：属性克制查询、
            // 战绩查询等、队伍模拟器」）不得成链，防散文短语被误当名单。
            if boundary_run.is_empty()
                && (!is_list_opener(left_delim) || !has_name_list_label(left_label))
            {
                continue;
            }
            boundary_run.push((left, right));
        } else {
            flush_boundaries(&mut boundary_run, &mut out);
        }
    }
    flush_boundaries(&mut boundary_run, &mut out);
    out
}

/// 名单类标签词（链起点左侧文本必须命中其一才认定为「名字名单」）。
///
/// 宁漏勿误：散文/功能列表（「补位建议」「可用功能」）不命中即整链跳过——
/// 漏检只少一道闸覆盖，误检会撤回合法回答（CORR-AI-005）。
const NAME_LIST_LABEL_WORDS: &[&str] = &[
    "精灵", "技能", "特性", "血脉", "形态", "名单", "候选", "梯队", "可学", "图鉴", "推荐",
    "术语",
];

fn has_name_list_label(label: &str) -> bool {
    NAME_LIST_LABEL_WORDS.iter().any(|k| label.contains(k))
}

/// 列表引入符：冒号 / 左括号 / 段首（无分隔符）。其余分隔符（。，；等）后的顿号链按散文处理。
fn is_list_opener(delim: Option<char>) -> bool {
    matches!(delim, None | Some('：') | Some(':') | Some('（') | Some('('))
}

/// 顿号边界滑窗段收尾：≥2 个连续合法边界（≈ ≥3 成员，[`MIN_CHAIN_ITEMS`]）才逐对收录。
fn flush_boundaries(run: &mut Vec<(String, String)>, out: &mut Vec<String>) {
    if run.len() + 1 >= MIN_CHAIN_ITEMS {
        for (l, r) in run.drain(..) {
            if !out.iter().any(|x| x == &l) {
                out.push(l);
            }
            if !out.iter().any(|x| x == &r) {
                out.push(r);
            }
        }
    } else {
        run.clear();
    }
}

/// 段的**右缘**片段（贴右侧「、」的成员）：最后一个分隔符之后；无分隔符即整段。
/// 同时回传该分隔符与**片段之前的标签文本**（名单类标签判决用）。
/// （分隔符多为 3 字节中文标点，须按字符边界推进，不能按 1 字节算。）
fn right_edge_fragment(seg: &str) -> (&str, Option<char>, &str) {
    match seg
        .char_indices()
        .rev()
        .find(|(_, c)| is_chain_delimiter(*c))
    {
        Some((pos, c)) => (&seg[pos + c.len_utf8()..], Some(c), &seg[..pos]),
        None => (seg, None, ""),
    }
}

/// 段的**左缘**片段（贴左侧「、」的成员）：第一个分隔符之前；无分隔符即整段。
fn left_edge_fragment(seg: &str) -> &str {
    match seg.char_indices().find(|(_, c)| is_chain_delimiter(*c)) {
        Some((pos, _)) => &seg[..pos],
        None => seg,
    }
}

/// 链内分隔符（句界 / 冒号 / 逗号 / 括号——label 与粘连句的切断依据）。
///
/// 括号入列（ADR-421 P1 · 2026-11-27 实机误杀根修）：markdown 名单常写成
/// 「火系（火花、焰火、…）」，首/末成员会粘上括号与标签前缀；只按句读切分会产出
/// 「火系（火花」「岚鸟）只抵抗草」这类非实体候选，进而被编造名硬闸误判撤回。
fn is_chain_delimiter(c: char) -> bool {
    "。！？!?\n；;，,：:（）()【】「」『』《》".contains(c)
}

/// 候选整形：掐头去尾的标点 / 加粗标记 / 空白（内部字符不动——「极地·雷格尔」的·保留）。
fn trim_candidate(raw: &str) -> String {
    raw.trim_matches(|c: char| {
        matches!(
            c,
            '*' | ' ' | '\u{a0}' | '。' | '，' | '、' | '（' | '）' | '(' | ')' | '：' | ':'
                | '；' | ';' | '！' | '？' | '?' | '”' | '」' | '』' | '《' | '》' | '.'
        )
    })
    .to_string()
}

/// 候选形状：2..=8 字、含 CJK、无空白 / 换行（多词短语与整句元话语出局）。
///
/// ADR-421 P1（2026-11-27 实机误杀根修）两项收紧：
/// - **字符白名单**：只允许 CJK / ASCII 字母数字 / `·`——任何标点、括号、引号在候选内部
///   都判非名字。此前只掐头去尾，`火系（火花` 这类粘连片段会整体通过，被硬闸误判撤回。
/// - **虚词/代词过滤**：含「的了吗呢吧啊呀么你我他她它谁啥怎能会要是这那」的片段判非名字
///   （如引号里的「能不能打」）。宁可漏拦（少一道闸覆盖），不可误拦（撤回合法回答）。
fn is_candidate_shape(core: &str) -> bool {
    let n = core.chars().count();
    if n < MIN_CANDIDATE_CHARS || n > MAX_CANDIDATE_CHARS {
        return false;
    }
    if !core.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
        return false;
    }
    if core.chars().any(char::is_whitespace) {
        return false;
    }
    if core.chars().any(|c| "的了吗呢吧啊呀么你我他她它谁啥怎能会要是这那等例查询问模拟器规则".contains(c)) {
        return false;
    }
    core.chars().all(|c| {
        ('\u{4e00}'..='\u{9fff}').contains(&c) || c.is_ascii_alphanumeric() || c == '·'
    })
}

/// 编造名检测（ADR-123 层3）：回答中「名单形态」的名字候选若既不出现在白名单文本
/// （本轮 block / 【用户上下文】/ 用户提问与历史——回声豁免），也不在站内实体名录
/// （图鉴精灵 / 形态 / 技能 / 特性 / 术语闭集），也不属于泛称词表 → 判为**编造名**。
///
/// 与 [`check_groundedness`] 的分工（严重度分层的依据）：
/// - 编造名 = 站内**根本不存在**的名字，按构造几乎不可能误报（抽取形态保守 +
///   三重放行），ADR-123 起升级为**硬拦截**（空数据路径缓冲重试 / 流式路径撤回）；
/// - 未接地实体 = 名录内的真实名但无数据支撑（可能是改写 / 指代），误报代价高，
///   维持 R1 观察态 + `grounded_warning` 软告警（2026-10-06 拍板口径不变）；
/// - 数字 = 派生数值误报已知（ADR-036 §2.2 ②），维持观测。
///
/// 名录为空（加载失败降级）时**不判编造**（降级不阻断，与 R1 同纪律）。
pub fn check_fabrication(
    answer: &str,
    allowed_texts: &[String],
    lexicon: &EntityLexicon,
) -> Vec<String> {
    if lexicon.is_empty() {
        return Vec::new();
    }
    let allowed_contains = |needle: &str| allowed_texts.iter().any(|t| t.contains(needle));
    extract_name_candidates(answer)
        .into_iter()
        .filter(|c| {
            !allowed_contains(c) && !lexicon.contains(c) && !GENERIC_TERMS.contains(&c.as_str())
        })
        .collect()
}

/// 抽取文本中的数字 token（无 `regex` 依赖，手写扫描）。
///
/// 规则（ADR-036 §2.2）：
/// - token 形态：整数或小数（`58` / `58.3`），可带尾随 `%`（半角 / 全角归一为半角）；
/// - 噪音丢弃：日期形态 `YYYY-MM-DD` 整体跳过；无 `%` 且数值 ≤ 6 的个位数丢弃
///   （「6 只」「T0」类；「近 7 天」的 7 保留，由白名单中的口径文本兜住）。
fn extract_number_tokens(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // 日期形态整体跳过（YYYY-MM-DD）
        if is_date_at(&chars, i) {
            i += 10;
            continue;
        }
        let start = i;
        let mut end = i;
        while end < chars.len() && chars[end].is_ascii_digit() {
            end += 1;
        }
        let mut token: String = chars[start..end].iter().collect();
        // 一位小数段并入 token（多位小数整体收下，与白名单做子串互含由调用方判定）
        if end < chars.len() && chars[end] == '.' && chars.get(end + 1).is_some_and(|c| c.is_ascii_digit()) {
            let mut frac_end = end + 1;
            while frac_end < chars.len() && chars[frac_end].is_ascii_digit() {
                frac_end += 1;
            }
            token.push('.');
            token.extend(chars[end + 1..frac_end].iter());
            end = frac_end;
        }
        let has_percent = matches!(chars.get(end), Some('%') | Some('％'));
        if has_percent {
            token.push('%');
            end += 1;
        }
        i = end;
        // 噪音过滤：无 % 的个位数 ≤ 6（「6 只」「T0」）
        if !has_percent && token.len() == 1 {
            let v: u64 = token.parse().unwrap_or(u64::MAX);
            if v <= MAX_TRIVIAL_NUMBER {
                continue;
            }
        }
        out.push(token);
    }
    out
}

/// 判断 `chars[i..]` 是否为日期形态 `YYYY-MM-DD`（4 数字-2 数字-2 数字）。
fn is_date_at(chars: &[char], i: usize) -> bool {
    let d = |k: usize| chars.get(k).is_some_and(|c| c.is_ascii_digit());
    i + 10 <= chars.len()
        && (0..4).all(|k| d(i + k))
        && chars[i + 4] == '-'
        && d(i + 5)
        && d(i + 6)
        && chars[i + 7] == '-'
        && d(i + 8)
        && d(i + 9)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lex() -> EntityLexicon {
        EntityLexicon::from_names([
            "皮卡丘".to_string(),
            "炎兔".to_string(),
            "音速犬".to_string(),
            "火之意志".to_string(),
        ])
    }

    /// 接地正例：实体与数字均出自白名单（block 口径文本）。
    #[test]
    fn grounded_when_entities_and_numbers_in_allowed() {
        let l = lex();
        let allowed = vec!["时间窗：近 30 天（整天口径）\n- 炎兔 ｜ 使用 123 次 ｜ 胜率 58.3%".to_string()];
        let r = check_groundedness("炎兔近 30 天使用 123 次，胜率 58.3%。", &allowed, &l);
        assert!(r.is_grounded(), "实体与数字均在 block 中：{r:?}");
    }

    /// 未接地实体：回答提及名录中实体、白名单任何文本都不含它。
    #[test]
    fn ungrounded_entity_not_in_allowed() {
        let l = lex();
        let allowed = vec!["时间窗：本赛季\n- 炎兔 ｜ 使用 123 次".to_string()];
        let r = check_groundedness("皮卡丘的胜率更高。", &allowed, &l);
        assert!(!r.is_grounded());
        assert_eq!(r.ungrounded_entities, vec!["皮卡丘".to_string()]);
    }

    /// 未观数字：胜率数值不在白名单。
    #[test]
    fn ungrounded_number_not_in_allowed() {
        let l = lex();
        let allowed = vec!["时间窗：本赛季\n- 炎兔 ｜ 胜率 58.3%".to_string()];
        let r = check_groundedness("炎兔胜率 88.8%。", &allowed, &l);
        assert!(!r.is_grounded());
        assert_eq!(r.ungrounded_numbers, vec!["88.8%".to_string()]);
    }

    /// D6 回声豁免：实体出自用户提问原文 → 复述不算未接地。
    #[test]
    fn echo_exemption_via_user_question() {
        let l = lex();
        let allowed = vec![
            "皮卡丘的胜率怎么样".to_string(), // 用户提问
            String::new(),                   // 无数据分支 block 为空
        ];
        let r = check_groundedness("当前暂无皮卡丘的相关项目数据。", &allowed, &l);
        assert!(r.is_grounded(), "复述用户提到的实体名应放行：{r:?}");
    }

    /// 噪音过滤：梯度标签 T0、小个位数、日期不参与数字校验。
    #[test]
    fn noise_numbers_are_skipped() {
        let tokens = extract_number_tokens("T0 与 T9 梯度，共 6 只，2026-09-14 更新");
        assert_eq!(tokens, vec!["9".to_string()], "仅 T9 的 9（>6）保留，日期与 ≤6 个位数丢弃");
        // T9 的 9 在含「T9」的白名单文本中被兜住
        let l = lex();
        let allowed = vec!["T0：炎兔\nT9：音速犬".to_string()];
        let r = check_groundedness("T0 与 T9 梯度如上。", &allowed, &l);
        assert!(r.is_grounded());
    }

    /// 已知误报（登记不修）：模型派生数字（胜率差）不在白名单 → ungrounded。
    ///
    /// ADR-036 §2.2 已知漏报/误报第 ② 条：观测期接受；转拦截前须评估此类误报率（Q-A）。
    #[test]
    fn known_false_positive_derived_number() {
        let l = lex();
        let allowed = vec!["- 炎兔 ｜ 胜率 58.3%\n- 音速犬 ｜ 胜率 47.9%".to_string()];
        let r = check_groundedness("两者胜率差 10.4 个百分点。", &allowed, &l);
        assert!(!r.is_grounded(), "派生数字按设计判 ungrounded（观测噪音，已登记）");
        assert_eq!(r.ungrounded_numbers, vec!["10.4".to_string()]);
    }

    /// 全角 ％ 归一为半角 %，且多位小数整体收下。
    #[test]
    fn normalizes_full_width_percent() {
        let tokens = extract_number_tokens("胜率 58.3％、命中 12.34%");
        assert_eq!(
            tokens,
            vec!["58.3%".to_string(), "12.34%".to_string()]
        );
    }

    /// 名录构造：去重 + 剔除单字名与空白名。
    #[test]
    fn lexicon_dedupes_and_drops_short_names() {
        let l = EntityLexicon::from_names([
            "皮卡丘".to_string(),
            "皮卡丘".to_string(),
            "虫".to_string(),
            "  ".to_string(),
        ]);
        assert_eq!(l.len(), 1);
        assert_eq!(l.names, vec!["皮卡丘".to_string()]);
    }

    fn fab_lex() -> EntityLexicon {
        EntityLexicon::from_names([
            "皮卡丘".to_string(),
            "炎兔".to_string(),
            "甲壳虫".to_string(),
            "雪灵".to_string(),
            "应对攻击".to_string(),
            "应对防御".to_string(),
            "应对状态".to_string(),
        ])
    }

    fn incident_question() -> String {
        "有没有能同时学习应对攻击，应对防御和应对状态技能的精灵？".to_string()
    }

    /// 立项事故回归 fixture（2026-10-15 实机幻觉原文节选，结构保真）：
    /// 模型编造 14 只图鉴外精灵名单 + 用授权话术「当前数据中没有这项信息」镀金。
    /// 断言：顿号链被抽出、编造名全部命中、真实名（雪灵 / 应对×3）三重放行不误伤。
    #[test]
    fn incident_fixture_flags_fabricated_names() {
        let answer = "本次数据只返回了其中一个技能的可学名单，无法直接判断交集：\n\n\
            - **「应对状态」可学精灵（共 14 只）**：雪梦夜灵、极地·雷格尔、圣灵·莱因、\
            日光·莱因、雪灵、冰灵、霜寒·灵天使、冰晶少女、雪灵公主。\n\
            - **「应对攻击」「应对防御」的可学精灵名单**：当前数据中没有这项信息。\n\
            判断方法很直接：把「应对攻击」「应对防御」各自的可学名单拿来，与上面求交集（推断）。";
        let allowed = vec![incident_question()];
        let fabricated = check_fabrication(answer, &allowed, &fab_lex());
        assert_eq!(
            fabricated,
            vec![
                "雪梦夜灵".to_string(),
                "极地·雷格尔".to_string(),
                "圣灵·莱因".to_string(),
                "日光·莱因".to_string(),
                "冰灵".to_string(),
                "霜寒·灵天使".to_string(),
                "冰晶少女".to_string(),
                "雪灵公主".to_string(),
            ],
            "8 个图鉴外编造名应全数命中；雪灵（真实名）与应对×3（术语名录）放行"
        );
    }

    /// 通用概念枚举放行：「物攻、魔攻、速度」属泛称词表，不算编造。
    #[test]
    fn generic_concept_enumeration_passes() {
        let answer = "先手权的争夺主要看：物攻、魔攻、速度。（通用经验，非项目数据）";
        assert!(check_fabrication(answer, &[], &fab_lex()).is_empty());
    }

    /// 复盘元话语放行（ADR-143 replay-v2，2026-10-19）：伤害/阵亡/真值/影子等过程描述
    /// 既非项目实体也非编造名；成链或被引号包裹时不得触发整段撤回。
    #[test]
    fn replay_meta_terms_pass() {
        let answer = "复盘要点：伤害、阵亡、换人、真值、影子；「如果重来」应优先保留能量。";
        assert!(
            check_fabrication(answer, &[], &fab_lex()).is_empty(),
            "复盘元话语不应被判为站外实体：{:?}",
            check_fabrication(answer, &[], &fab_lex())
        );
    }

    /// 站内术语 / 真实实体引用放行：引号引用不再抽取（2026-11-28 停用引号通道），
    /// 无论真实名还是产品名都不判编造（名单形态仍走顿号链）。
    #[test]
    fn quoted_real_entities_pass() {
        let answer = "「应对状态」是官方机制术语；「雪灵」也在图鉴里。";
        assert!(check_fabrication(answer, &[], &fab_lex()).is_empty());
    }

    /// 回声豁免：用户提问里的站外名（如实告知未收录时复述）不算编造。
    #[test]
    fn echo_of_user_question_passes() {
        let answer = "图鉴中未收录「雪梦夜灵」，无法查询它的信息。";
        let allowed = vec!["查一下雪梦夜灵".to_string()];
        assert!(check_fabrication(answer, &allowed, &fab_lex()).is_empty());
    }

    /// 名录降级（加载失败空名录）→ 编造名检测关闭（降级不阻断问答）。
    #[test]
    fn empty_lexicon_disables_fabrication_check() {
        let answer = "**「应对状态」可学精灵（共 14 只）**：雪梦夜灵、极地·雷格尔、圣灵·莱因、冰晶少女。";
        assert!(check_fabrication(answer, &[], &EntityLexicon::default()).is_empty());
    }

    /// 形态边界：两词顿号并列不成「名单」（≥3 才算）；单字 / 超长 / 含空白的候选出局。
    #[test]
    fn extraction_shape_boundaries() {
        // 两词并列 + 单字 + 超长引语 → 均不抽取
        assert!(extract_name_candidates("「火」与「水」；甲和乙、丙和丁。").is_empty());
        assert!(extract_name_candidates("这就是「当前数据中没有这项信息」的意思。").is_empty());
        // 顿号链首成员的「label：」前缀被剥掉
        let got = extract_name_candidates("可学精灵（共 3 只）：甲壳虫、炎兔、皮卡丘。");
        assert_eq!(got, vec!["甲壳虫".to_string(), "炎兔".to_string(), "皮卡丘".to_string()]);
        // 句界截断：链尾成员粘着下一句不吞句
        let got = extract_name_candidates("名单：甲壳虫、炎兔、皮卡丘。下一句是别的。");
        assert_eq!(
            got,
            vec!["甲壳虫".to_string(), "炎兔".to_string(), "皮卡丘".to_string()]
        );
    }

    /// ADR-421 P1 实机误杀回归（2026-11-28 · EV-AI-028）：markdown 名单
    /// 「精灵列表：火系（火花、焰火、…）被水、地克制」中，括号粘连与句中散文不得成为候选；
    /// 真实成员照常抽出并放行（链起点带名单类标签「精灵」）。
    #[test]
    fn bracket_labeled_chain_does_not_glue_prose_into_candidates() {
        let answer = "精灵列表：火系（火花、焰火、火神、烈火战神·首领形态）被水、地克制，不抗。";
        let got = extract_name_candidates(answer);
        assert!(
            got.iter().all(|c| !c.contains('（') && !c.contains('）') && !c.contains('，')),
            "候选不得含括号/逗号粘连：{got:?}"
        );
        for name in ["火花", "焰火", "火神"] {
            assert!(
                got.iter().any(|c| c == name),
                "真实成员应被抽出：{name} in {got:?}"
            );
        }
        let l = EntityLexicon::from_names([
            "火花".to_string(),
            "焰火".to_string(),
            "火神".to_string(),
        ]);
        assert!(
            check_fabrication(answer, &[], &l).is_empty(),
            "真实名单不得判编造：{:?}",
            check_fabrication(answer, &[], &l)
        );
    }

    /// ADR-421 P1 实机误杀回归（2026-11-28 · EV-AI-024）：散文 / 功能描述列表
    /// 不是名字名单——无名单类标签（或含「等/查/询/模拟器」）的顿号链整链跳过；
    /// 真正的名字名单（标签含「精灵」）照常抽取。
    #[test]
    fn prose_lists_are_not_candidates() {
        assert!(
            extract_name_candidates("补位建议：幽影树带草系补点、另一只替补、第三只候选。")
                .is_empty(),
            "补位建议类散文链不得成候选"
        );
        assert!(
            extract_name_candidates("可用功能：属性克制查询、战绩查询等、队伍模拟器。").is_empty(),
            "功能描述链不得成候选"
        );
        assert!(
            extract_name_candidates("「洛奕规则」里没有这条。").is_empty(),
            "规则类散文短语不得成候选"
        );
        // 站名/产品名经 GENERIC_TERMS 放行（抽取层不过滤泛称，编造闸过滤）
        let lex = EntityLexicon::from_names(["甲壳虫".to_string()]);
        assert!(
            check_fabrication("「洛奕对战」是对局策略助手。", &[], &lex).is_empty(),
            "站名/产品名不得判编造"
        );
        let got = extract_name_candidates("精灵列表：银月狼王、幽影树、霜翼领主。");
        assert_eq!(
            got,
            vec!["银月狼王".to_string(), "幽影树".to_string(), "霜翼领主".to_string()]
        );
    }

/// ADR-421 P1：引号通道已停用（2026-11-28）——产品功能名/口语短语精确率不足；
/// 顿号名单仍是唯一抽取形态。
#[test]
fn quoted_spans_are_not_extracted() {
    assert!(extract_name_candidates("这类精灵「能不能打」要看配置。").is_empty());
    assert!(extract_name_candidates("「雪梦夜灵」是站外名字。").is_empty());
    assert!(extract_name_candidates("「悬浮助手」「战前推荐」都是功能。").is_empty());
    // 顿号名单仍照常抽取
    let got = extract_name_candidates("可学精灵：甲壳虫、炎兔、皮卡丘。");
    assert_eq!(got, vec!["甲壳虫".to_string(), "炎兔".to_string(), "皮卡丘".to_string()]);
}
}
