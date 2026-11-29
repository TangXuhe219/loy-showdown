//! # content-render — 文章正文渲染器（Quill Delta → 安全 HTML 片段）
//!
//! 用途：battle-server SSR 端点（ADR-191）把 `articles.content` 列渲染为服务端 HTML，
//! 供 AI 爬虫（GPTBot / ClaudeBot 等）抓取正文（GEO 基建）。
//!
//! ## 与 TS 的关系（单一真相源约定）
//! Web 互动渲染权威 = `desktop/web/packages/web-app/src/utils/deltaToHtml.ts`；
//! 本 crate **逐语义镜像**该文件（行分组算法、XSS 白名单、聚合规则全一致），
//! 双端共享 fixtures 对拍：`core/content-render/fixtures/cases.json` 由
//! Rust `tests/parity_test.rs` 与 TS `tests/content-render-parity.test.ts`
//! 消费同一份（parity 漂移以双端跑 fixtures 为门禁）。
//! 语义变更须先改 TS（权威）再同步此处并更新 fixtures。
//!
//! ## 实现效果（对齐 deltaToHtml.ts 头注释）
//! - 行分组按 `\n` 切分（非「按 op 成行」）：兼容三种产物形态——Web 编辑器
//!   （文本 op 与行尾 `\n` op 分离）、Android 编辑器（单 op「文本+换行+块属性」）、
//!   单 op 多行代码块；空行（无内容且无块属性）不产生块；
//! - 代码块（code-block）连续行聚合单个 `<pre><code>`（首尾空行剔除、内部空行保留）；
//! - 列表（bullet/ordered）连续行聚合 `<ul>/<ol>`（同类型才串块）；
//! - 表格（table row/separator）连续行聚合 `<table>`：分隔行（type=separator
//!   或内容全为 `-` 串）剔除并推断表头（首个数据行提升 `<thead>`，仅当表头
//!   存在非空单元格）；无分隔行则全部进 `<tbody>`；
//! - 分隔线（divider）→ `<hr>`；图片 embed → `<img loading="lazy">`；
//! - 游戏资源引用（insert 为 `{"game":{...}}`）→ **行内** `article-game-embed` 占位 span
//!   （2026-11-28 embed 行内化：不截行独立成行，对齐 Android parseBlocks 行内追加；
//!   data-* 携带原始字段）——SSR 页无水合脚本，浏览器端展示为名称文本
//!   （降级形态，v1 有意为之，见 ADR-191 D2）；
//! - 行内格式：code/strike/underline/italic/bold 逐层嵌套（加粗最外），
//!   安全 color/background（#RGB/#RRGGBB/命名色白名单），链接仅 http/https
//!   （最外层 `<a target="_blank" rel="noopener noreferrer">`）；
//! - 严格 HTML 转义（文本 & < >；属性 & < > " '）+ URL/图片/颜色白名单（XSS 防护）。
//!
//! ## 与 TS 的已知差异（有意偏离，登记于 ADR-191）
//! - `header` 属性为非整数数值（如 2.5）：TS 会产出非法标签 `<h2.5>`，本实现
//!   降级为普通段落（不产出非法 HTML）。生产编辑器只产出整数 header，
//!   fixtures 不覆盖该形态，差异由下方单测钉住。
//!
//! ## 纯文本兜底（render_article_html）
//! content 列为 Delta JSON（对象含 `ops` 数组或裸数组，判定对齐 battle-server
//! `detect_delta_content_json`）→ 富文本渲染；否则按纯文本处理：转义后包一层
//! `white-space:pre-wrap` 容器（对齐 Web 详情页纯文本渲染路径）。
//!
//! ✅ 符合 L1-003（纯函数、无业务/IO）、L2-004（脱离平台可单测）、L1-016（镜像隔离变化点）

use serde_json::Value;

// ===== 数据结构 =====

/// 游戏资源引用（Quill embed insert 为 `{"game":{...}}`）。
/// 字段契约对齐 TS `GameEmbedData`（gameEmbed.ts 单一真相源，此处仅镜像消费）。
#[derive(Debug, Clone, PartialEq)]
pub struct GameEmbedData {
    pub kind: String,
    pub name: String,
    pub form_name: String,
    pub form_type: String,
    pub form_uid: String,
    pub element: String,
    pub bloodline_type: String,
    pub display_name: String,
}

/// 行内格式（作用于文本片段）。
#[derive(Debug, Default, Clone)]
struct Inline {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    code: bool,
    link: Option<String>,
    color: Option<String>,
    background: Option<String>,
}

/// 列表类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListKind {
    Ordered,
    Bullet,
}

/// 块级属性（作用于整行，Quill 惯例挂在行尾换行 op 上）。
#[derive(Debug, Default, Clone, PartialEq)]
struct Block {
    header: Option<u8>,
    list: Option<ListKind>,
    blockquote: bool,
    code_block: bool,
    table: Option<String>,
    divider: bool,
}

/// 带格式的文本片段 / 行内游戏资源引用（镜像 TS `Segment`）。
///
/// 2026-11-28 embed 行内化：资源引用作为行内片段追加进当前行（`Span::Game`），
/// 不再截行独立成行——旧实现会把「倾泻；乌拉塔的冰爪可以换成驭念」这类
/// 一句夹多个引用拆成逐片段换行（对齐 Android `parseBlocks` 行内追加语义）。
#[derive(Debug, Clone)]
enum Span {
    Text { text: String, inline: Inline },
    Game { data: GameEmbedData },
}

/// 解析后的逻辑行（文本行 / 图片行）。图片保持独立块（对齐 Android flush 语义）。
enum Line {
    Text { spans: Vec<Span>, block: Block },
    Image { url: String },
}

// ===== 转义与安全白名单（XSS 防护） =====

/// HTML 文本节点转义（镜像 escapeHtml：仅 & < >，引号在文本节点无需转义）。
/// 对 battle-server SSR 页面装配公开复用（ADR-191 D3）。
pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// HTML 属性值转义（镜像 escapeAttr：& < > " '，& 最先避免二次转义）。
/// 对 battle-server SSR 页面装配公开复用（ADR-191 D3）。
pub fn escape_attr(s: &str) -> String {
    escape_html(s).replace('"', "&quot;").replace('\'', "&#39;")
}

/// URL_SCHEME_RE 镜像：`^[a-z][a-z0-9+.-]*:`（/i 大小写不敏感）——判断「是否带 scheme」。
fn has_url_scheme(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() => {}
        _ => return false,
    }
    for c in chars {
        if c == ':' {
            return true;
        }
        if !(c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) {
            return false;
        }
    }
    false
}

/// 链接白名单（镜像 safeUrl）：仅 http/https；`url` crate 与 JS `new URL` 同为
/// WHATWG 语义（如 `http:foo` 会被规范化为 `http://foo/`），解析失败拒绝。
fn safe_url(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if !has_url_scheme(trimmed) {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if matches!(parsed.scheme(), "http" | "https") {
        Some(trimmed)
    } else {
        None
    }
}

/// data:image MIME 白名单（镜像 SAFE_DATA_IMG_RE：png/jpeg/jpg/gif/webp/avif/bmp/svg+xml，
/// MIME 后必须紧跟 `;` 或 `,`）。
fn is_safe_data_image(lower: &str) -> bool {
    let Some(rest) = lower.strip_prefix("data:image/") else {
        return false;
    };
    let Some(end) = rest.find([';', ',']) else {
        return false;
    };
    let mime = &rest[..end];
    matches!(
        mime,
        "png" | "jpeg" | "jpg" | "gif" | "webp" | "avif" | "bmp" | "svg+xml"
    )
}

/// 图片 URL 白名单（镜像 safeImageUrl）：拒绝 javascript:/vbscript:；
/// data: 仅放行受限图片 MIME；协议相对（//…）与相对路径放行；其余仅 http/https。
fn safe_image_url(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("vbscript:") {
        return None;
    }
    if lower.starts_with("data:") {
        return if is_safe_data_image(&lower) {
            Some(trimmed)
        } else {
            None
        };
    }
    if lower.starts_with("//") {
        return Some(trimmed);
    }
    if !has_url_scheme(trimmed) {
        return Some(trimmed);
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if matches!(parsed.scheme(), "http" | "https") {
        Some(trimmed)
    } else {
        None
    }
}

/// 命名色白名单（镜像 SAFE_COLOR_NAMES）。
const SAFE_COLOR_NAMES: [&str; 11] = [
    "red", "green", "blue", "yellow", "orange", "purple", "gray", "grey", "black", "white",
    "transparent",
];

/// 安全色值（镜像 safeColor）：#RGB/#RRGGBB 或命名色白名单。
fn safe_color(raw: &str) -> Option<&str> {
    let v = raw.trim();
    let is_hex = match v.strip_prefix('#') {
        Some(hex) => matches!(hex.len(), 3 | 6) && hex.chars().all(|c| c.is_ascii_hexdigit()),
        None => false,
    };
    if is_hex || SAFE_COLOR_NAMES.contains(&v.to_ascii_lowercase().as_str()) {
        Some(v)
    } else {
        None
    }
}

// ===== attrs 解析 =====

/// header 属性 → 1..=6 等级。
/// 数值必须为整数（TS 对 2.5 会产出非法 `<h2.5>`，本实现有意降级为段落，
/// 见模块文档「已知差异」）；字符串镜像 `Number.parseInt(s, 10)` 前缀解析
/// （"3"→3、"3.5"→3、"abc"→None）。
fn header_level(v: &Value) -> Option<u8> {
    let n: i64 = match v {
        Value::Number(n) => {
            let f = n.as_f64()?;
            if f.fract() != 0.0 {
                return None;
            }
            f as i64
        }
        Value::String(s) => parse_int_prefix(s)?,
        _ => return None,
    };
    if (1..=6).contains(&n) {
        Some(n as u8)
    } else {
        None
    }
}

/// `Number.parseInt(s, 10)` 前缀语义：跳过前导空白，可选正负号，取最长 ASCII 数字前缀。
fn parse_int_prefix(s: &str) -> Option<i64> {
    let t = s.trim_start();
    let (sign, t) = if let Some(r) = t.strip_prefix('-') {
        (-1i64, r)
    } else if let Some(r) = t.strip_prefix('+') {
        (1i64, r)
    } else {
        (1i64, t)
    };
    let digits: String = t.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    sign.checked_mul(digits.parse::<i64>().ok()?)
}

/// 解析 op attributes → 行内格式 + 块级属性（未识别 key 忽略降级，
/// 镜像 parseAttrs / Android parseInlineFormat）。
fn parse_attrs(attrs: Option<&serde_json::Map<String, Value>>) -> (Inline, Block) {
    let mut inline = Inline::default();
    let mut block = Block::default();
    let Some(a) = attrs else {
        return (inline, block);
    };
    let flag = |k: &str| a.get(k) == Some(&Value::Bool(true));
    inline.bold = flag("bold");
    inline.italic = flag("italic");
    inline.underline = flag("underline");
    inline.strike = flag("strike");
    inline.code = flag("code");
    inline.link = a.get("link").and_then(Value::as_str).map(str::to_owned);
    inline.color = a.get("color").and_then(Value::as_str).map(str::to_owned);
    inline.background = a.get("background").and_then(Value::as_str).map(str::to_owned);
    if let Some(h) = a.get("header") {
        block.header = header_level(h);
    }
    block.list = match a.get("list") {
        Some(Value::String(s)) if s == "ordered" => Some(ListKind::Ordered),
        Some(Value::String(s)) if s == "bullet" => Some(ListKind::Bullet),
        _ => None,
    };
    block.blockquote = flag("blockquote");
    block.code_block = flag("code-block");
    if let Some(Value::String(s)) = a.get("table") {
        if !s.is_empty() {
            block.table = Some(s.clone());
        }
    }
    block.divider = flag("divider");
    (inline, block)
}

// ===== 游戏资源引用 =====

/// 展示文本：displayName 非空优先，否则 name（镜像 gameEmbedDisplayText）。
fn game_embed_display_text(data: &GameEmbedData) -> &str {
    if !data.display_name.is_empty() {
        &data.display_name
    } else {
        &data.name
    }
}

/// 解析 insert 为 `{"game":{...}}` 的资源引用（镜像 parseGameEmbed）：
/// 兼容扁平字段与 `game.data` 嵌套回退双形态；kind/name/displayName 全空 → None。
/// 数组形态 game（typeof object 通过、字段全空）两端一致地解析失败跳过。
fn parse_game_embed(game: &serde_json::Map<String, Value>) -> Option<GameEmbedData> {
    let data = game.get("data").and_then(Value::as_object);
    let get = |k: &str| -> String {
        if let Some(s) = game.get(k).and_then(Value::as_str) {
            return s.to_owned();
        }
        if let Some(s) = data.and_then(|m| m.get(k)).and_then(Value::as_str) {
            return s.to_owned();
        }
        String::new()
    };
    let kind = get("kind");
    let name = get("n");
    let display_name = get("d");
    if kind.is_empty() && name.is_empty() && display_name.is_empty() {
        return None;
    }
    Some(GameEmbedData {
        kind,
        name,
        display_name,
        form_name: get("f"),
        form_type: get("ft"),
        form_uid: get("uid"),
        element: get("e"),
        bloodline_type: get("t"),
    })
}

// ===== ops 归一化与行分组 =====

/// 已解码 JSON 值 → op 列表（镜像 normalizeOps 去掉「字符串再解析」层）：
/// 对象须含 `ops` 数组；裸数组即 op 列表；其余（标量/null/缺 ops）→ 空。
/// 过滤：仅保留对象与数组元素（标量 op 在 toLines 中因无 insert 被跳过，此处对齐）。
fn ops_from_decoded<'a>(v: &'a Value) -> Vec<&'a Value> {
    let collect = |ops: &'a Vec<Value>| -> Vec<&'a Value> {
        ops.iter()
            .filter(|e| !e.is_null() && (e.is_object() || e.is_array()))
            .collect()
    };
    match v {
        Value::Object(m) => match m.get("ops") {
            Some(Value::Array(ops)) => collect(ops),
            _ => Vec::new(),
        },
        Value::Array(ops) => collect(ops),
        _ => Vec::new(),
    }
}

/// 行分组冲刷：空行（无内容且无块属性）不产生块（镜像 toLines.flush 丢弃语义）；
/// 有块属性无内容的行保留（如空列表项/独立分隔线行，下游聚合语义依赖此行为）。
fn flush_text_line(lines: &mut Vec<Line>, spans: &mut Vec<Span>, block: &Block) {
    if spans.is_empty() && *block == Block::default() {
        return;
    }
    lines.push(Line::Text {
        spans: std::mem::take(spans),
        block: block.clone(),
    });
}

/// ops → 逻辑行列表（镜像 toLines）。语义：
/// - image insert → 先以「空块属性」冲刷已累积文本，再作为独立块（对齐 Android flush）；
/// - game insert → 行内片段追加进当前行，**不冲刷**（2026-11-28 embed 行内化，
///   对齐 Android parseBlocks 行内追加；行只按 `\n` 结束）；
/// - 未知 embed（对象/数组）→ 跳过（不冲刷，镜像 Android）；
/// - 字符串 insert 按 `\n` 切分，非空片段累积为 span，每个 `\n` 处以**当前 op**
///   的块属性结束一行（兼容 Web 分离换行 op 与 Android 单 op 两种形态）；
/// - 数值/布尔/null insert → 跳过（不冲刷）。
fn to_lines(ops: &[&Value]) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    let mut spans: Vec<Span> = Vec::new();
    for op in ops {
        let (inline, block) = parse_attrs(op.get("attributes").and_then(Value::as_object));
        let insert = op.get("insert");
        match insert {
            None => {}
            Some(v) if v.is_object() || v.is_array() => {
                if let Some(obj) = v.as_object() {
                    if let Some(Value::String(url)) = obj.get("image") {
                        flush_text_line(&mut lines, &mut spans, &Block::default());
                        if let Some(url) = safe_image_url(url) {
                            lines.push(Line::Image { url: url.to_owned() });
                        }
                    } else if let Some(game) = obj.get("game").and_then(Value::as_object) {
                        if let Some(data) = parse_game_embed(game) {
                            spans.push(Span::Game { data });
                        }
                    }
                }
            }
            Some(Value::String(text)) => {
                let parts: Vec<&str> = text.split('\n').collect();
                let last = parts.len() - 1;
                for (i, part) in parts.iter().enumerate() {
                    if !part.is_empty() {
                        spans.push(Span::Text {
                            text: (*part).to_string(),
                            inline: inline.clone(),
                        });
                    }
                    if i < last {
                        flush_text_line(&mut lines, &mut spans, &block);
                    }
                }
            }
            Some(_) => {}
        }
    }
    flush_text_line(&mut lines, &mut spans, &Block::default());
    lines
}

// ===== 行内渲染 =====

/// 渲染单个行内片段（镜像 renderSpan 嵌套序：code → strike → underline → italic →
/// bold → color → background → link 最外层；资源引用 → 占位节点行内输出）。
fn render_span(span: &Span) -> String {
    let (text, i) = match span {
        Span::Text { text, inline } => (text, inline),
        Span::Game { data } => return render_game_embed(data),
    };
    let mut out = escape_html(text);
    if i.code {
        out = format!("<code>{out}</code>");
    }
    if i.strike {
        out = format!("<s>{out}</s>");
    }
    if i.underline {
        out = format!("<u>{out}</u>");
    }
    if i.italic {
        out = format!("<em>{out}</em>");
    }
    if i.bold {
        out = format!("<strong>{out}</strong>");
    }
    if let Some(color) = i.color.as_deref().and_then(safe_color) {
        out = format!("<span style=\"color:{}\">{out}</span>", escape_attr(color));
    }
    if let Some(bg) = i.background.as_deref().and_then(safe_color) {
        out = format!("<span style=\"background-color:{}\">{out}</span>", escape_attr(bg));
    }
    if let Some(link) = i.link.as_deref().and_then(safe_url) {
        out = format!(
            "<a href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{out}</a>",
            escape_attr(link)
        );
    }
    out
}

/// 渲染行内内容（多 span 拼接）。
fn render_spans(spans: &[Span]) -> String {
    spans.iter().map(render_span).collect()
}

/// 行纯文本（表格/代码块聚合用）：资源引用取展示文本（displayName 优先），按字面保留。
fn span_text(spans: &[Span]) -> String {
    spans
        .iter()
        .map(|s| match s {
            Span::Text { text, .. } => text.as_str(),
            Span::Game { data } => game_embed_display_text(data),
        })
        .collect()
}

// ===== 表格单元格行内 Markdown（镜像 TS inlineMarkdown.ts 的单元格子集） =====

/// 单元格行内 token。图片与资源引用标记按字面保留（与 Web/Android 单元格能力集一致）。
enum CellInlineToken {
    Bold(String),
    Italic(String),
    Code(String),
    Strike(String),
    Underline(String),
    Link { text: String, url: String },
    Literal(String),
}

fn find_sub_from(text: &str, pat: &str, from: usize) -> Option<usize> {
    if from > text.len() {
        return None;
    }
    text[from..].find(pat).map(|i| from + i)
}

fn find_char_from(text: &str, ch: char, from: usize) -> Option<usize> {
    if from > text.len() {
        return None;
    }
    text[from..].find(ch).map(|i| from + i)
}

/// 在 `start` 处按 TS 正则的备选顺序匹配一个行内 token。
/// 返回 `(end_exclusive, token)`；`None` 表示该位置没有匹配，调用方前进一个字符。
fn match_cell_inline(text: &str, start: usize) -> Option<(usize, CellInlineToken)> {
    let rest = &text[start..];

    // 1) **bold**（内部不允许再出现 `*`，对齐 [^*]+）
    if rest.starts_with("**") {
        if let Some(close) = find_sub_from(text, "**", start + 2) {
            let inner = &text[start + 2..close];
            if !inner.is_empty() && !inner.contains('*') {
                return Some((close + 2, CellInlineToken::Bold(inner.to_string())));
            }
        }
        return None;
    }

    // 2) *italic*
    if rest.starts_with('*') {
        if let Some(close) = find_char_from(text, '*', start + 1) {
            let inner = &text[start + 1..close];
            if !inner.is_empty() && !inner.contains('*') {
                return Some((close + 1, CellInlineToken::Italic(inner.to_string())));
            }
        }
        return None;
    }

    // 3) `code`
    if rest.starts_with('`') {
        if let Some(close) = find_char_from(text, '`', start + 1) {
            let inner = &text[start + 1..close];
            if !inner.is_empty() {
                return Some((close + 1, CellInlineToken::Code(inner.to_string())));
            }
        }
        return None;
    }

    // 4) ![alt](img) —— 字面保留（单元格不渲染图片，对齐 Android）
    if rest.starts_with("![") {
        if let Some(close_bracket) = find_char_from(text, ']', start + 2) {
            if text[close_bracket + 1..].starts_with('(') {
                if let Some(close_paren) = find_char_from(text, ')', close_bracket + 2) {
                    let end = close_paren + 1;
                    return Some((end, CellInlineToken::Literal(text[start..end].to_string())));
                }
            }
        }
        return None;
    }

    // 5) [text](url)
    if rest.starts_with('[') {
        if let Some(close_bracket) = find_char_from(text, ']', start + 1) {
            let label = &text[start + 1..close_bracket];
            if !label.is_empty() && text[close_bracket + 1..].starts_with('(') {
                if let Some(close_paren) = find_char_from(text, ')', close_bracket + 2) {
                    let url = &text[close_bracket + 2..close_paren];
                    if !url.is_empty() {
                        return Some((
                            close_paren + 1,
                            CellInlineToken::Link { text: label.to_string(), url: url.to_string() },
                        ));
                    }
                }
            }
        }
        return None;
    }

    // 6) 【类型:payload】—— 字面保留（单元格不解析资源引用，对齐 Android）
    if rest.starts_with('【') {
        if let Some(colon) = find_char_from(text, ':', start + 1) {
            let zh = &text[start + 1..colon];
            if !zh.is_empty() && !zh.contains('】') {
                if let Some(close) = find_char_from(text, '】', colon + 1) {
                    let payload = &text[colon + 1..close];
                    if !payload.is_empty() && !payload.contains('】') {
                        let end = close + '】'.len_utf8();
                        return Some((end, CellInlineToken::Literal(text[start..end].to_string())));
                    }
                }
            }
        }
        return None;
    }

    // 7) ~~strike~~
    if rest.starts_with("~~") {
        if let Some(close) = find_sub_from(text, "~~", start + 2) {
            let inner = &text[start + 2..close];
            if !inner.is_empty() && !inner.contains('~') {
                return Some((close + 2, CellInlineToken::Strike(inner.to_string())));
            }
        }
        return None;
    }

    // 8) ++underline++
    if rest.starts_with("++") {
        if let Some(close) = find_sub_from(text, "++", start + 2) {
            let inner = &text[start + 2..close];
            if !inner.is_empty() && !inner.contains('+') {
                return Some((close + 2, CellInlineToken::Underline(inner.to_string())));
            }
        }
        return None;
    }

    None
}

fn render_cell_token(token: CellInlineToken) -> String {
    match token {
        CellInlineToken::Bold(s) => format!("<strong>{}</strong>", escape_html(&s)),
        CellInlineToken::Italic(s) => format!("<em>{}</em>", escape_html(&s)),
        CellInlineToken::Code(s) => format!("<code>{}</code>", escape_html(&s)),
        CellInlineToken::Strike(s) => format!("<s>{}</s>", escape_html(&s)),
        CellInlineToken::Underline(s) => format!("<u>{}</u>", escape_html(&s)),
        CellInlineToken::Link { text, url } => match safe_url(&url) {
            Some(safe) => format!(
                "<a href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{}</a>",
                escape_attr(safe),
                escape_html(&text)
            ),
            None => escape_html(&text),
        },
        CellInlineToken::Literal(s) => escape_html(&s),
    }
}

/// 表格单元格行内 Markdown → 安全 HTML（镜像 TS `renderInlineMarkup`）。
fn render_cell_inline(text: &str) -> String {
    let mut out = String::new();
    let mut last = 0;
    let mut index = 0;
    while index < text.len() {
        if let Some((end, token)) = match_cell_inline(text, index) {
            if index > last {
                out.push_str(&escape_html(&text[last..index]));
            }
            out.push_str(&render_cell_token(token));
            last = end;
            index = end;
        } else {
            index += text[index..].chars().next().map(char::len_utf8).unwrap_or(1);
        }
    }
    if last < text.len() {
        out.push_str(&escape_html(&text[last..]));
    }
    out
}

// ===== 表格 =====

/// 表格行按 `|` 切分单元格（镜像 rowCells：行首尾 `|` 是边界符不产生单元格，
/// 中间空 cell 保留）。
fn row_cells(text: &str) -> Vec<String> {
    let t = text.trim();
    let t = t.strip_prefix('|').unwrap_or(t);
    let t = t.strip_suffix('|').unwrap_or(t);
    t.split('|').map(|s| s.trim().to_string()).collect()
}

/// 分隔行判定（镜像 isSeparatorRow：所有单元格为 `-` 串，允许 GFM 对齐冒号 `:---:`）。
fn is_separator_row(text: &str) -> bool {
    let cells = row_cells(text);
    !cells.is_empty() && cells.iter().all(|c| is_separator_cell(c))
}

fn is_separator_cell(cell: &str) -> bool {
    let c = cell.strip_prefix(':').unwrap_or(cell);
    let c = c.strip_suffix(':').unwrap_or(c);
    !c.is_empty() && c.chars().all(|ch| ch == '-')
}

/// 渲染聚合表格（镜像 renderTable）：type=separator 行与内容分隔行剔除；
/// 存在分隔行时首个数据行提升表头（仅当表头存在非空单元格）；否则全表 tbody。
/// 外层包 `.article-table-scroll`（窄屏横向滚动，镜像 Web/Android 2026-10-26 改造）。
fn render_table(text_rows: &[(String, String)]) -> String {
    let data: Vec<&(String, String)> = text_rows
        .iter()
        .filter(|(ty, text)| ty != "separator" && !is_separator_row(text))
        .collect();
    if data.is_empty() {
        return String::new();
    }
    let has_separator = text_rows
        .iter()
        .any(|(ty, text)| ty == "separator" || is_separator_row(text));

    let mut out = String::from("<div class=\"article-table-scroll\" tabindex=\"0\"><table>");
    if has_separator {
        let header_cells = row_cells(&data[0].1);
        if header_cells.iter().any(|c| !c.is_empty()) {
            out.push_str("<thead><tr>");
            for c in &header_cells {
                out.push_str(&format!("<th>{}</th>", render_cell_inline(c)));
            }
            out.push_str("</tr></thead>");
        }
    }
    let body_rows: Vec<&(String, String)> = if has_separator {
        data[1..].to_vec()
    } else {
        data.clone()
    };
    if !body_rows.is_empty() {
        out.push_str("<tbody>");
        for (_, text) in &body_rows {
            out.push_str("<tr>");
            for c in row_cells(text) {
                out.push_str(&format!("<td>{}</td>", render_cell_inline(&c)));
            }
            out.push_str("</tr>");
        }
        out.push_str("</tbody>");
    }
    out.push_str("</table></div>");
    out
}

// ===== game embed 占位节点 =====

/// 序列化为占位节点（镜像 renderGameEmbed，data-* 携带原始字段）。
/// SSR 页无水合脚本：浏览器端呈现为名称文本（降级形态，v1）。
fn render_game_embed(data: &GameEmbedData) -> String {
    let label = escape_html(game_embed_display_text(data));
    format!(
        "<span class=\"article-game-embed\" data-kind=\"{}\" data-name=\"{}\" data-form-name=\"{}\" \
         data-form-type=\"{}\" data-form-uid=\"{}\" data-element=\"{}\" data-bloodline-type=\"{}\" \
         data-display-name=\"{}\" role=\"button\" tabindex=\"0\">\
         <span class=\"article-game-embed-name\">{label}</span></span>",
        escape_attr(&data.kind),
        escape_attr(&data.name),
        escape_attr(&data.form_name),
        escape_attr(&data.form_type),
        escape_attr(&data.form_uid),
        escape_attr(&data.element),
        escape_attr(&data.bloodline_type),
        escape_attr(&data.display_name),
    )
}

// ===== 主渲染循环 =====

/// 聚合循环用：取当前位置的文本行（越界或图片行返回 None，镜像 textLineAt）。
fn text_line_at(lines: &[Line], idx: usize) -> Option<(&[Span], &Block)> {
    match lines.get(idx) {
        Some(Line::Text { spans, block }) => Some((spans, block)),
        _ => None,
    }
}

/// 逻辑行列表 → HTML 片段（镜像 deltaToHtml 主循环：
/// divider → list → table → codeBlock → 单行 header/blockquote/p 的判定顺序）。
fn render_lines(lines: &[Line]) -> String {
    let mut buffer = String::new();
    let mut i = 0usize;
    while i < lines.len() {
        let (spans, block) = match &lines[i] {
            Line::Image { url } => {
                buffer.push_str(&format!(
                    "<img src=\"{}\" alt=\"\" loading=\"lazy\">",
                    escape_attr(url)
                ));
                i += 1;
                continue;
            }
            Line::Text { spans, block } => (spans, block),
        };

        // 分隔线
        if block.divider {
            buffer.push_str("<hr>");
            i += 1;
            continue;
        }

        // 列表聚合（连续同类型行）
        if let Some(list_kind) = &block.list {
            let tag = match list_kind {
                ListKind::Ordered => "ol",
                ListKind::Bullet => "ul",
            };
            let mut items = String::new();
            while let Some((sp, bl)) = text_line_at(lines, i) {
                if bl.list.as_ref() != Some(list_kind) {
                    break;
                }
                items.push_str(&format!("<li>{}</li>", render_spans(sp)));
                i += 1;
            }
            buffer.push_str(&format!("<{tag}>{items}</{tag}>"));
            continue;
        }

        // 表格聚合（连续 table 行）
        if block.table.is_some() {
            let mut text_rows: Vec<(String, String)> = Vec::new();
            while let Some((sp, bl)) = text_line_at(lines, i) {
                let Some(table_type) = &bl.table else {
                    break;
                };
                text_rows.push((table_type.clone(), span_text(sp)));
                i += 1;
            }
            buffer.push_str(&render_table(&text_rows));
            continue;
        }

        // 代码块聚合（连续 code-block 行 → 单个 <pre><code>，保留换行，首尾空行剔除）
        if block.code_block {
            let mut chunks: Vec<String> = Vec::new();
            while let Some((sp, bl)) = text_line_at(lines, i) {
                if !bl.code_block {
                    break;
                }
                chunks.push(span_text(sp));
                i += 1;
            }
            while chunks.first().is_some_and(|c| c.is_empty()) {
                chunks.remove(0);
            }
            while chunks.last().is_some_and(|c| c.is_empty()) {
                chunks.pop();
            }
            if !chunks.is_empty() {
                buffer.push_str(&format!(
                    "<pre><code>{}</code></pre>",
                    escape_html(&chunks.join("\n"))
                ));
            }
            continue;
        }

        // 单行：标题 / 引用 / 段落（空内容丢弃，对齐 Android flushBlock）
        let inner = render_spans(spans);
        if inner.is_empty() {
            i += 1;
            continue;
        }
        match block.header {
            Some(h) => buffer.push_str(&format!("<h{h}>{inner}</h{h}>")),
            None if block.blockquote => {
                buffer.push_str(&format!("<blockquote>{inner}</blockquote>"));
            }
            _ => buffer.push_str(&format!("<p>{inner}</p>")),
        }
        i += 1;
    }
    buffer
}

// ===== 纯文本提取 =====

/// 空白折叠为单空格并去首尾（镜像 `replace(/\s+/g, ' ').trim()`；
/// JS `\s` 含 U+FEFF 而 Rust `is_whitespace` 不含，显式补齐）。
fn collapse_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() || ch == '\u{feff}' {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out.trim().to_string()
}

// ===== 公开 API =====

/// 已解码 JSON 值 → 安全 HTML 片段（镜像 TS `deltaToHtml(contentJson: unknown)`：
/// 字符串入参先 `JSON.parse`（失败 → 空），对象取 `ops` 数组、裸数组即 op 列表）。
pub fn delta_to_html_value(content_json: &Value) -> String {
    match content_json {
        Value::String(s) => match serde_json::from_str::<Value>(s) {
            Ok(decoded) => render_lines(&to_lines(&ops_from_decoded(&decoded))),
            Err(_) => String::new(),
        },
        v => render_lines(&to_lines(&ops_from_decoded(v))),
    }
}

/// Delta JSON 字符串（content 列原文）→ 安全 HTML 片段。
/// 非 JSON / 非 Delta（无 ops 对象、非数组）→ 空串（镜像 normalizeOps 兜底语义；
/// 纯文本文章的识别与渲染由 [render_article_html] 承担）。
pub fn delta_to_html(content_json: &str) -> String {
    match serde_json::from_str::<Value>(content_json) {
        Ok(decoded) => render_lines(&to_lines(&ops_from_decoded(&decoded))),
        Err(_) => String::new(),
    }
}

/// 纯文本提取（摘要兜底用）：字符串 insert 直拼 + game embed 展示名
/// （displayName 优先，否则 name），空白折叠为单空格（镜像 deltaToPlainText）。
pub fn delta_to_plain_text(content_json: &str) -> String {
    match serde_json::from_str::<Value>(content_json) {
        Ok(decoded) => plain_text_from_decoded(&decoded),
        Err(_) => String::new(),
    }
}

/// 已解码 Delta → 纯文本（delta_to_plain_text 的内部实现）。
fn plain_text_from_decoded(decoded: &Value) -> String {
    let mut buffer = String::new();
    for op in ops_from_decoded(decoded) {
        match op.get("insert") {
            Some(Value::String(s)) => buffer.push_str(s),
            Some(v) if v.is_object() || v.is_array() => {
                if let Some(game) = v
                    .as_object()
                    .and_then(|o| o.get("game"))
                    .and_then(Value::as_object)
                {
                    if let Some(data) = parse_game_embed(game) {
                        buffer.push_str(game_embed_display_text(&data));
                    }
                }
            }
            _ => {}
        }
    }
    collapse_whitespace(&buffer)
}

/// 文章正文（content 列）→ 纯文本摘要（SSR meta description 兜底 / 展示用，
/// ADR-191 D3）：Delta JSON → 行内文本提取（同 [delta_to_plain_text] 语义）；
/// 纯文本文章 → 原文空白折叠。与 [render_article_html] 使用同一 Delta 判定，
/// 保证「渲染成什么、摘要提什么」口径一致。
pub fn render_article_plain_text(content: &str) -> String {
    let trimmed = content.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(parsed) = serde_json::from_str::<Value>(content) {
            let is_delta = match &parsed {
                Value::Object(m) => m.get("ops").is_some_and(Value::is_array),
                Value::Array(_) => true,
                _ => false,
            };
            if is_delta {
                return plain_text_from_decoded(&parsed);
            }
        }
    }
    collapse_whitespace(content)
}

/// 文章正文（content 列）→ 安全 HTML 片段——**battle-server SSR 唯一入口**（ADR-191 D2/D3）。
/// Delta JSON（对象含 `ops` 数组或裸数组，判定对齐 battle-server
/// `detect_delta_content_json`，兼容历史纯文本文章不误判）→ 富文本渲染；
/// 否则纯文本 → 转义后包 `white-space:pre-wrap` 容器
/// （对齐 Web 详情页 ArticleDetailPage 纯文本渲染路径）。
pub fn render_article_html(content: &str) -> String {
    let trimmed = content.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(parsed) = serde_json::from_str::<Value>(content) {
            let is_delta = match &parsed {
                Value::Object(m) => m.get("ops").is_some_and(Value::is_array),
                Value::Array(_) => true,
                _ => false,
            };
            if is_delta {
                return render_lines(&to_lines(&ops_from_decoded(&parsed)));
            }
        }
    }
    format!("<div style=\"white-space:pre-wrap\">{}</div>", escape_html(content))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 与 TS 的已知差异钉子：header 为非整数数值时降级段落
    /// （TS 产出非法 `<h2.5>`；生产编辑器只产出整数，fixtures 不覆盖该形态）。
    #[test]
    fn header_non_integer_falls_back_to_paragraph() {
        let html = delta_to_html(r#"{"ops":[{"insert":"x\n","attributes":{"header":2.5}}]}"#);
        assert_eq!(html, "<p>x</p>");
    }

    /// 纯文本摘要提取：Delta → 行内文本；纯文本 → 空白折叠（与 render_article_html 同判定）。
    #[test]
    fn render_article_plain_text_matches_render_detection() {
        let delta = r#"{"ops":[{"insert":"第一行\n"},{"insert":{"game":{"kind":"pet","n":"迪莫","d":"圣光迪莫"}}},{"insert":" 尾部  空格\n"}]}"#;
        assert_eq!(render_article_plain_text(delta), "第一行 圣光迪莫 尾部 空格");
        assert_eq!(render_article_plain_text("纯文本  多空格\n第二行"), "纯文本 多空格 第二行");
        // 非 Delta 的 JSON 对象：按纯文本原文折叠（与 render_article_html 的 pre-wrap 兜底同判定）
        assert_eq!(render_article_plain_text("{\"foo\":\"bar\"}"), "{\"foo\":\"bar\"}");
    }
}
