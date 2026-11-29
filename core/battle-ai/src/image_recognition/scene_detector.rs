use std::collections::HashMap;

const STARTER_SELECT_KEYWORD: &str = "确认首发";
const BATTLE_LEVEL_KEYWORD: &str = "60级";
/// 首发锚点模糊匹配的最大编辑距离（2026-08-27 误判修复）。
///
/// 「确认首发」为 4 字锚点，容错 1 个字的替换/缺失/插入（如 OCR 把「发」错识为
/// 「见」）。取 2 会放宽到半词丢失，误吸「确认成品」类无关文本的风险不可控，不取。
const STARTER_FUZZY_MAX_EDITS: usize = 1;
const SKILL_5_REGION_ID: &str = "skill_5_name";
/// battle_7skills 标定场景的 5 技能键（2026-08-29：此前 Rust 只读 "skill_5_name"，
/// 而 mobile 标定文件 7 技能场景的实际键是 battle7_skill_5_name → classify 恒判 4 技能）。
const SKILL_5_REGION_ID_BATTLE7: &str = "battle7_skill_5_name";
/// 结算界面胜利方玩家名区域 id（§4.1，2026-08-23）。
///
/// 2026-08-29 角色降级：不再用于结算场景判定（对局中该框会套到顶部对局 UI 文本，
/// 非空即判 BattleResult 曾导致对局误判锁定识别链路）；仅作为 region_texts 供
/// VM 提取胜利方玩家名做胜负匹配。
const RESULT_WINNER_REGION_ID: &str = "winner_player_name";
/// 结算页感叹号图标区域 id（结算场景**唯一判据**，2026-09-18 用户裁定；图标为图形
/// 非文字，由客户端做颜色匹配后以 "!" 标记写入 region_texts）。
///
/// 历史：2026-08-30 曾以「aux_2『我方战况』标题命中 且 本图标命中」为双条件；
/// 2026-09-18 用户指出 aux_2 标题**有时游戏并不显示**，故只能以本图标为准，
/// aux_2 降为佐证（不再参与判定，常量随之移除）。
const RESULT_AUX1_ICON_REGION_ID: &str = "battle_result_aux_1_icon";

/// 繁体字形 → 简体锚点字形的单字映射。
///
/// 实际实现效果：委托 [crate::text_normalize::trad_to_simp_char]（OCR 文本
/// 繁→简归一化单一真相源，L1-018），其余字符原样穿透。
///
/// 背景（真机 shot.png 实证）：首发按钮美术字体把「确认」渲染为繁体
/// 「確認」（「首发」仍为简体），ML Kit 按**字形**输出「確認首发」——
/// 与简体锚点「确认首发」的编辑距离 = 2（確→确、認→认各计 1），超出
/// fuzzy 容错上限 1，归一化+fuzzy 双双失配；该帧随即被左侧列表 6 处
/// 「60级」抢判为 battle_4skills。
/// 2026-09-17：原为 4 字内联映射（確/認/發/級），真机误识「無敵戰神DQ」
/// 暴露名字类文本同样会输出繁体，内联表无法覆盖 ⇒ 收敛到单一真相源。
#[inline]
fn normalize_trad_glyph(c: char) -> char {
    crate::text_normalize::trad_to_simp_char(c)
}

/// 锚点匹配前的文本归一化：繁体字形映射 + 移除空白与常见中英标点。
///
/// 实际实现效果：先逐字符做 [normalize_trad_glyph] 繁→简映射，再过滤删除
/// 所有 Unicode 空白（'\n'/' '/'\u{3000}' 等）与常见中英文标点，其余原样
/// 保留。纯函数无副作用。
///
/// 背景（2026-08-27 首发→对战稳定误判事故，两段根因）：
/// 1. **跨行切割**：ML Kit 的 `visionText.text` 按 TextBlock/Line 以 '\n'
///    拼接，按钮「确认首发」四字偶发被切成多个 line/block（圆角底 + 描边
///    字体易触发切割），全局文本变为 `"…\n确认\n首发…"`，`contains`
///    静默失败——由本归一化移除空白解决；
/// 2. **繁体字形**：按钮美术字体实际渲染为「確認首发」（确认二字为繁体，
///    真机截图实证），OCR 按字形输出繁体，与简体锚点编辑距离 = 2 超出
///    fuzzy 容错 1——由 [normalize_trad_glyph] 映射解决。
/// 两段任一失配，该帧即落入「60级」对战分支——首发选择界面左侧出战列表
/// 每只精灵都标注等级（实测每帧多达 6 处「60级」），被抢判为
/// battle_4skills；SceneVoter 五帧三票只要多数帧命中该形态即稳定输出
/// 错误场景。
fn normalize_for_anchor(s: &str) -> String {
    s.chars()
        .map(normalize_trad_glyph)
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(
                    c,
                    '、' | '，' | '。' | '：' | '；' | '！' | '？' | '·' | '・' | '「' | '」'
                        | '『' | '』' | '（' | '）' | '【' | '】' | '—' | '～' | ',' | '.'
                        | ':' | ';' | '!' | '?' | '(' | ')' | '[' | ']' | '-' | '_' | '~'
                )
        })
        .collect()
}

/// 经典 Levenshtein 编辑距离（插入/删除/替换各计 1），栈上滚动数组实现。
///
/// 性能约束（L1-015 热路径）：本函数被 [fuzzy_contains] 以「每帧约 O(全局文本长) 次」
/// 频率调用，[b]（关键字）恒为 4 字锚点，DP 列数恒 ≤ [CAP]，故用固定栈数组而非 Vec，
/// 免除每次调用的两次堆分配。
fn levenshtein(a: &[char], b: &[char]) -> usize {
    const CAP: usize = 16; // 远超关键字长度上限（kw+容错+1），防御性容量
    let cols = b.len() + 1;
    debug_assert!(cols <= CAP, "levenshtein 关键字超长，需扩容 CAP");
    if cols > CAP {
        return usize::MAX; // 容量兜底：视为必然失配（仅超长关键字触发）
    }
    let mut prev = [0usize; CAP];
    let mut curr = [0usize; CAP];
    for (j, slot) in prev.iter_mut().enumerate().take(cols) {
        *slot = j;
    }
    for i in 1..=a.len() {
        curr[0] = i;
        for j in 1..cols {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev[..cols].swap_with_slice(&mut curr[..cols]);
    }
    prev[cols - 1]
}

/// 滑窗模糊包含：[normalized] 中任一长度适配窗口与 [keyword] 的编辑距离
/// ≤ [max_edits] 即命中。
///
/// 实际实现效果：先按字符切分（中文无空格分词），窗口长度在
/// `kw_len ± max_edits` 范围内滑动逐窗计算编辑距离。调用方需保证
/// [normalized] 已经过 [normalize_for_anchor] 归一化（本函数不做二次清洗）。
fn fuzzy_contains(normalized: &str, keyword: &str, max_edits: usize) -> bool {
    let kw: Vec<char> = keyword.chars().collect();
    if kw.is_empty() {
        return true;
    }
    let text: Vec<char> = normalized.chars().collect();
    // 文本连 kw 长度减去容错都不够时必然失配，快速返回。
    if text.len() + max_edits < kw.len() {
        return false;
    }
    let lo = kw.len().saturating_sub(max_edits).max(1);
    let hi = (kw.len() + max_edits).min(text.len());
    for win_len in lo..=hi {
        for start in 0..=(text.len() - win_len) {
            if levenshtein(&text[start..start + win_len], &kw) <= max_edits {
                return true;
            }
        }
    }
    false
}

/// 场景检测器。
///
/// 根据截图内容判断当前处于什么对战阶段：
/// - starter_select: 首发选择界面（6v6 选首发）
/// - battle_4skills: 对战界面（4 个技能槽位）
/// - battle_7skills: 对战界面（7 个技能槽位）
/// - battle_result: 对局结算界面
/// - unknown: 无法识别
///
/// 实际实现效果：
/// - 首发信号：OCR 全局文本**归一化后**命中 "确认首发"（原始 contains 会因 ML Kit
///   按钮文字跨 line/block 切割而静默失败，2026-08-27）；命中失败再走编辑距离 ≤1 的
///   模糊兜底（救单字错识，如「确认首见」）
/// - 对战信号：OCR 全局文本归一化后命中 "60级"（左右上方精灵名称右侧固定显示）；
///   只做归一化 contains 不做模糊——短词 + 编辑距离容错会把「40级/50级/100级」等
///   常见等级文本误吸进对战判定
/// - 4/7 技能区分：优先使用区域 OCR 结果（`skill_5_name` 区域非空 → 7 技能）；
///   无区域结果时默认 4 技能，因为全局文本目前无法可靠推断技能槽位数
/// - 结算信号（§4.1，2026-09-18 用户裁定）：首发/对战关键字均未命中时，**仅在 `in_battle`
///   为真（对局上下文中）**采信 `battle_result_aux_1_icon` 非空 → battle_result
///   （感叹号图标为图形，由客户端颜色匹配后以 "!" 写入 region_texts）。aux_2「我方战况」
///   标题有时游戏不显示、`winner_player_name` 对局中会被顶部 UI 文本污染，二者降为佐证，
///   均不参与判定

/// 检测到的场景类型。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SceneType {
    /// 首发选择界面。
    StarterSelect,
    /// 对战界面（4 个技能槽位）。
    Battle4Skills,
    /// 对战界面（7 个技能槽位）。
    Battle7Skills,
    /// 对局结算界面（2026-08-22 新增，P2b 悬浮助手对局状态机；§4.1 接入真实判定）。
    ///
    /// 判定依赖区域标记：`battle_result_aux_1_icon` 非空（感叹号图标颜色匹配）且
    /// `in_battle` 为真 → BattleResult（见 [detect_with_regions]）。胜负匹配（谁赢）
    /// 由 VM 层完成，Rust 仅报场景。
    BattleResult,
    /// 无法识别。
    Unknown,
}

/// 场景检测器。
///
/// 当前为无状态结构，所有判断基于传入的 OCR 文本。
pub struct SceneDetector;

impl SceneDetector {
    /// 检测场景类型（不带区域 OCR 结果）。
    ///
    /// 当调用方只能提供全局 OCR 文本时使用。由于无法获取 `skill_5_name`
    /// 等区域文本，对战场景会默认返回 [SceneType::Battle4Skills]。
    ///
    /// `in_battle` 为对局上下文门禁（调用方对局会话状态：首发/对战中/结算态为真）：
    /// 为假时结算分支直接不采信，防「非对局画面残留图标信号」误判（见 `is_result_screen`）。
    pub fn detect(
        &self,
        ocr_text: &str,
        image_width: u32,
        image_height: u32,
        in_battle: bool,
    ) -> SceneType {
        self.detect_with_regions(ocr_text, &HashMap::new(), image_width, image_height, in_battle)
    }

    /// 检测场景类型（带区域 OCR 结果）。
    ///
    /// [region_texts] 键为区域 ID（如 "skill_5_name"），值为该区域 OCR 文本。
    /// 当前使用 "skill_5_name" / "battle7_skill_5_name" 区分 4/7 技能，
    /// "battle_result_aux_1_icon" 判定结算。
    /// `in_battle` 为对局上下文门禁（见 `detect`）。
    pub fn detect_with_regions(
        &self,
        ocr_text: &str,
        region_texts: &HashMap<&str, &str>,
        _image_width: u32,
        _image_height: u32,
        in_battle: bool,
    ) -> SceneType {
        // 归一化一次供全部关键字匹配复用（2026-08-27 教训：ML Kit 按 block/line
        // 拼接的全局文本含 '\n'，按钮词跨行后 contains 必失败且无任何征兆）。
        let normalized = normalize_for_anchor(ocr_text);

        // 首发优先级最高：底部固定出现"确认首发"；归一化必查 + 模糊兜底。
        if normalized.contains(STARTER_SELECT_KEYWORD)
            || fuzzy_contains(&normalized, STARTER_SELECT_KEYWORD, STARTER_FUZZY_MAX_EDITS)
        {
            return SceneType::StarterSelect;
        }

        // 对战主信号：左右上方精灵名称右侧固定"60级"。仅归一化 contains，
        // 不做模糊容错（避免「40级/50级/100级」等相邻等级词被编辑距离误吸）。
        if normalized.contains(BATTLE_LEVEL_KEYWORD) {
            return self.classify_battle_skill_count(region_texts);
        }

        // 结算界面判定（2026-09-18 用户裁定，单条件）：唯一判据 = battle_result_aux_1_icon
        // 感叹号图标标记非空（客户端颜色匹配后以 "!" 写入），**且**处于对局上下文（in_battle）。
        // aux_2「我方战况」标题有时游戏并不显示，不能作判据（降佐证）；
        // winner_player_name 亦仅作佐证——它对局中会被顶部对局 UI 文本污染，非空即判
        // BattleResult 曾导致对局误判、场景刷新锁死（2026-08-29 真机定位）。
        // 胜负匹配（谁赢）仍不由 Rust 判定——VM 从 region_texts 提取 winner_name
        // 交给对局会话状态机匹配（Java 侧 FloatingBattleSession.onResultScene）。
        if self.is_result_screen(region_texts, in_battle) {
            return SceneType::BattleResult;
        }
        SceneType::Unknown
    }

    /// 结算界面判定（单条件 + 对局上下文门禁，2026-09-18 用户方案）：
    /// ① `in_battle` 为真（对局上下文中才采信）；
    /// ② `battle_result_aux_1_icon` 标记非空（唯一判据）。
    ///
    /// 门禁沿用 2026-08-30 真机事故立论：`battle_result_aux_1` 标定框内的技能/特性动画
    /// 属高饱和暖色，客户端颜色匹配会误读成 "!"；若「60级」OCR 同时漏检，判定就落入
    /// 本分支并误判为 `battle_result`（对战中途识别出结算页）。原先靠 aux_2 标题做第二
    /// 道防线，但 aux_2 有时游戏并不显示（2026-09-18 用户裁定），故防线改为
    /// 「对局上下文门禁」——非对局画面（IDLE / 已结束）一律不采信图标信号。
    fn is_result_screen(&self, region_texts: &HashMap<&str, &str>, in_battle: bool) -> bool {
        if !in_battle {
            return false;
        }
        region_texts
            .get(RESULT_AUX1_ICON_REGION_ID)
            .map_or(false, |icon| !icon.trim().is_empty())
    }

    /// 对战场景下区分 4 技能 / 7 技能。
    ///
    /// 实际实现效果：
    /// - 若区域 OCR 提供 `skill_5_name`（battle）或 `battle7_skill_5_name`
    ///   （battle_7skills 标定键）且非空 → [SceneType::Battle7Skills]
    /// - 否则默认 [SceneType::Battle4Skills]
    fn classify_battle_skill_count(&self, region_texts: &HashMap<&str, &str>) -> SceneType {
        let seven_skills = [SKILL_5_REGION_ID, SKILL_5_REGION_ID_BATTLE7].iter().any(|key| {
            region_texts
                .get(key)
                .map_or(false, |text| !text.trim().is_empty())
        });
        if seven_skills {
            SceneType::Battle7Skills
        } else {
            SceneType::Battle4Skills
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_detect_starter_select() {
        let detector = SceneDetector;
        let scene = detector.detect("确认首发", 1080, 1920, false);
        assert_eq!(scene, SceneType::StarterSelect);
    }

    #[test]
    fn test_detect_battle_4skills_by_default() {
        let detector = SceneDetector;
        let scene = detector.detect("60级 聚能 10/10", 1080, 1920, false);
        assert_eq!(scene, SceneType::Battle4Skills);
    }

    #[test]
    fn test_detect_battle_7skills_via_region() {
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("skill_5_name", "魔法增效");
        let scene = detector.detect_with_regions("60级", &regions, 1080, 1920, false);
        assert_eq!(scene, SceneType::Battle7Skills);
    }

    #[test]
    fn test_detect_battle_7skills_via_battle7_region_key() {
        // 2026-08-29：mobile 标定文件 7 技能场景实际键为 battle7_skill_5_name，
        // 此前 Rust 只认 skill_5_name → 恒判 4 技能。
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle7_skill_5_name", "魔法增效");
        let scene = detector.detect_with_regions("60级", &regions, 1080, 1920, false);
        assert_eq!(scene, SceneType::Battle7Skills);
    }

    #[test]
    fn test_detect_starter_takes_priority_over_battle() {
        let detector = SceneDetector;
        // 同时包含"确认首发"和"60级"时优先判定首发
        let scene = detector.detect("确认首发 60级", 1080, 1920, false);
        assert_eq!(scene, SceneType::StarterSelect);
    }

    #[test]
    fn test_detect_unknown() {
        let detector = SceneDetector;
        let scene = detector.detect("", 1080, 1920, false);
        assert_eq!(scene, SceneType::Unknown);
    }

    #[test]
    fn test_detect_battle_result_via_aux1_icon_in_battle() {
        // 2026-09-18 用户裁定：aux_1 感叹号图标为结算唯一判据（对局上下文中）。
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle_result_aux_1_icon", "!");
        let scene = detector.detect_with_regions("", &regions, 1080, 1920, true);
        assert_eq!(scene, SceneType::BattleResult);
    }

    #[test]
    fn test_detect_battle_result_aux2_title_absent_still_hits() {
        // 2026-09-18 用户裁定：结算页「我方战况」标题有时游戏并不显示，
        // 故 aux_2 缺失（甚至伴随 winner 区域存在）时仍须由 aux_1 图标判为结算。
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle_result_aux_1_icon", "!");
        regions.insert("winner_player_name", "拾贝的棒棒糖味猫猫");
        let scene = detector.detect_with_regions("", &regions, 1080, 1920, true);
        assert_eq!(scene, SceneType::BattleResult);
    }

    #[test]
    fn test_battle_result_aux1_icon_ignored_outside_battle() {
        // 2026-09-18 门禁回归用例：非对局上下文（in_battle=false）一律不采信图标信号，
        // 防对战中 battle_result_aux_1 标定框内高饱和暖色动画被 matchAux1Icon
        // 误读成 "!"、叠加「60级」漏检后误判结算（2026-08-30 真机事故形态）。
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle_result_aux_1_icon", "!");
        let scene = detector.detect_with_regions("", &regions, 1080, 1920, false);
        assert_eq!(scene, SceneType::Unknown);
    }

    #[test]
    fn test_detect_battle_result_requires_non_empty_icon() {
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle_result_aux_2", "我方战况");
        regions.insert("battle_result_aux_1_icon", " ");
        // 图标标记为空白 → 非命中（aux_2 已降佐证，不参与判定）
        let scene = detector.detect_with_regions("", &regions, 1080, 1920, true);
        assert_eq!(scene, SceneType::Unknown);
    }

    #[test]
    fn test_detect_battle_keyword_takes_priority_over_result() {
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("battle_result_aux_1_icon", "!");
        regions.insert("winner_player_name", "拾贝的棒棒糖味猫猫");
        // 对战关键字优先级最高：即使结算图标命中，命中"60级"仍判对战
        let scene = detector.detect_with_regions("60级", &regions, 1080, 1920, true);
        assert_eq!(scene, SceneType::Battle4Skills);
    }

    #[test]
    fn test_detect_battle_result_winner_region_no_longer_triggers() {
        // 2026-08-29：winner 区域文本不再触发结算（对局中会被顶部 UI 文本污染），
        // 2026-09-18 复核：降为胜负佐证，仍不单独触发。
        let detector = SceneDetector;
        let mut regions = HashMap::new();
        regions.insert("winner_player_name", "泡泡糖味猫猫");
        let scene = detector.detect_with_regions("", &regions, 1080, 1920, true);
        assert_eq!(scene, SceneType::Unknown);
    }

    // ---- 2026-08-27 首发→对战误判修复回归用例 ----

    #[test]
    fn test_starter_keyword_split_by_newlines_hits() {
        let detector = SceneDetector;
        // 核心 bug 复现形态：按钮四字被 ML Kit 切成多行（实际事故中含 6 处 60级），
        // 原 contains 必失败导致该帧被抢判为对战。
        let text = "对战倒计时\n左方\n60级 拾贝的棒棒糖味猫猫\n60级 上岸蛙\n确认\n首发\n60级";
        assert_eq!(detector.detect(text, 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_starter_keyword_with_spaces_hits() {
        let detector = SceneDetector;
        assert_eq!(detector.detect("确 认 首 发", 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_starter_keyword_fuzzy_one_edit_hits() {
        let detector = SceneDetector;
        // 单字错识兜底：「发」→「见」（编辑距离 1）
        assert_eq!(detector.detect("确认首见", 1080, 1920, false), SceneType::StarterSelect);
        // 缺一个字的变体同样可容错（距离 1）
        assert_eq!(detector.detect("确认首", 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_unrelated_text_fuzzy_does_not_misfire_starter() {
        let detector = SceneDetector;
        // 与锚点相差 ≥2 字的无关文本不得命中
        assert_eq!(detector.detect("请选择你的对手", 1080, 1920, false), SceneType::Unknown);
    }

    #[test]
    fn test_battle_level_with_inner_space_hits() {
        let detector = SceneDetector;
        // 「60 级」跨字段拼接：归一化后命中对战分支（不上 fuzzy，防误吸其他等级）
        assert_eq!(detector.detect("60 级 聚能", 1080, 1920, false), SceneType::Battle4Skills);
    }

    #[test]
    fn test_adjacent_levels_do_not_fuzzy_count_as_battle_level() {
        let detector = SceneDetector;
        // 设计红线：40/50/100级 等相邻等级词不被吸入对战判定（60级 未出现）
        assert_eq!(detector.detect("50级 请选择出招方式", 1080, 1920, false), SceneType::Unknown);
    }

    // ---- 2026-08-27 二段修复：美术字体繁体字形回归用例 ----

    #[test]
    fn test_starter_keyword_traditional_glyphs_hits() {
        let detector = SceneDetector;
        // 真机实证形态：按钮美术字体渲染「確認首发」（确认二字繁体），
        // ML Kit 按字形输出繁体；编辑距离=2 超 fuzzy 容错，靠归一化映射命中。
        assert_eq!(detector.detect("確認首发", 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_starter_keyword_mixed_trad_simp_hits() {
        let detector = SceneDetector;
        // 繁简混排出字形不确定性：确認首發 / 確认首发 等混合形态均须命中
        assert_eq!(detector.detect("确認首發", 1080, 1920, false), SceneType::StarterSelect);
        assert_eq!(detector.detect("確認首发", 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_starter_traditional_splits_across_lines_and_beats_60level() {
        let detector = SceneDetector;
        // 完整事故帧复现：繁体按钮 + 跨行切割 + 6 处「60级」抢判
        let text = "对战倒计时\n棒棒糖味猫猫\n賽卡 60级 390/390\n白金独角兽 60级\n確認\n首发\n梦想三三 60级";
        assert_eq!(detector.detect(text, 1080, 1920, false), SceneType::StarterSelect);
    }

    #[test]
    fn test_traditional_battle_level_glyph_hits() {
        let detector = SceneDetector;
        // 級→级 同源映射：对战界面美术字体输出「60級」时仍能命中对战分支
        assert_eq!(detector.detect("60級 聚能", 1080, 1920, false), SceneType::Battle4Skills);
    }
}
