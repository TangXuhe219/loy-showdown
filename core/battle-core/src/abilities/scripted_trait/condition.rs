//! 受限表达式 DSL 求值器（对齐 Dart scripted_trait/condition_evaluator.dart）。
//!
//! 语法（优先级从低到高）：
//! ```text
//! expr       := or_expr
//! or_expr    := and_expr ('or' and_expr)*
//! and_expr   := not_expr ('and' not_expr)*
//! not_expr   := 'not' not_expr | comparison
//! comparison := primary (('=='|'!='|'>'|'<'|'>='|'<=') primary)?
//! primary    := NUMBER | STRING | BOOL | PATH | '(' expr ')'
//! PATH       := IDENT ('.' IDENT)*
//! ```
//! 能力：点分字段访问、数值/字符串/布尔字面量、六种比较、and/or/not（短路）。
//! 空/空白条件恒为 true。求值异常（字段缺失、类型不符）返回 [EvalError]，
//! 由调用方容错为 false（不 panic，保证战斗不因特性配置错误中断）。

use serde_json::Value as Json;

/// 求值错误（调用方应容错处理）。
#[derive(Debug)]
pub struct EvalError(pub String);

// ───────────────────────── Token ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Str(String),
    Bool(bool),
    Path(Vec<String>),
    And,
    Or,
    Not,
    Eq,
    Ne,
    Gt,
    Lt,
    Ge,
    Le,
    LParen,
    RParen,
}

/// 词法分析。
fn lex(input: &str) -> Result<Vec<Token>, EvalError> {
    let chars: Vec<char> = input.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            ' ' | '\t' | '\n' | '\r' => i += 1,
            '(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            '=' => {
                if chars.get(i + 1) == Some(&'=') {
                    tokens.push(Token::Eq);
                    i += 2;
                } else {
                    return Err(EvalError(format!("意外的 '='，位置 {i}")));
                }
            }
            '!' => {
                if chars.get(i + 1) == Some(&'=') {
                    tokens.push(Token::Ne);
                    i += 2;
                } else {
                    return Err(EvalError(format!("意外的 '!'，位置 {i}")));
                }
            }
            '>' => {
                if chars.get(i + 1) == Some(&'=') {
                    tokens.push(Token::Ge);
                    i += 2;
                } else {
                    tokens.push(Token::Gt);
                    i += 1;
                }
            }
            '<' => {
                if chars.get(i + 1) == Some(&'=') {
                    tokens.push(Token::Le);
                    i += 2;
                } else {
                    tokens.push(Token::Lt);
                    i += 1;
                }
            }
            '\'' => {
                // 单引号字符串。
                let mut s = String::new();
                i += 1;
                while i < chars.len() && chars[i] != '\'' {
                    s.push(chars[i]);
                    i += 1;
                }
                if i >= chars.len() {
                    return Err(EvalError("字符串未闭合".into()));
                }
                i += 1;
                tokens.push(Token::Str(s));
            }
            c if c.is_ascii_digit() || (c == '.' && chars.get(i + 1).is_some_and(|d| d.is_ascii_digit())) => {
                // 数字。
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                let text: String = chars[start..i].iter().collect();
                let n: f64 = text.parse().map_err(|_| EvalError(format!("非法数字 {text}")))?;
                tokens.push(Token::Number(n));
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                // 关键字 / 路径标识符。
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '.') {
                    i += 1;
                }
                let text: String = chars[start..i].iter().collect();
                match text.as_str() {
                    "and" => tokens.push(Token::And),
                    "or" => tokens.push(Token::Or),
                    "not" => tokens.push(Token::Not),
                    "true" => tokens.push(Token::Bool(true)),
                    "false" => tokens.push(Token::Bool(false)),
                    _ => {
                        // 点分路径。
                        let segments: Vec<String> = text.split('.').map(|s| s.to_string()).collect();
                        if segments.iter().any(|s| s.is_empty()) {
                            return Err(EvalError(format!("非法路径 {text}")));
                        }
                        tokens.push(Token::Path(segments));
                    }
                }
            }
            _ => return Err(EvalError(format!("意外的字符 '{c}'，位置 {i}"))),
        }
    }
    Ok(tokens)
}

// ───────────────────────── AST ─────────────────────────

#[derive(Debug, Clone)]
enum Lit {
    Num(f64),
    Str(String),
    Bool(bool),
}

#[derive(Debug, Clone)]
enum Value {
    Lit(Lit),
    Path(Vec<String>),
    /// 括号子表达式（完整布尔表达式），求值时展开为布尔字面量。
    /// 对齐 Dart `_parsePrimary` 的 `lparen` 分支：内层 AST 延迟到求值期、用真实上下文求值。
    Expr(Box<Expr>),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum CmpOp {
    Eq,
    Ne,
    Gt,
    Lt,
    Ge,
    Le,
}

#[derive(Debug, Clone)]
enum Expr {
    Or(Vec<Expr>),
    And(Vec<Expr>),
    Not(Box<Expr>),
    Cmp(CmpOp, Value, Value),
    Bool(bool),
    /// 裸字段路径作为布尔值（如 `not self.fainted`、`a.x or b.y`）。
    /// 对齐 Dart `_parseComparison` 返回单 primary、由 `_Not`/顶层求值做运行时 bool 校验。
    Path(Vec<String>),
}

// ───────────────────────── Parser ─────────────────────────

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn parse(mut self) -> Result<Expr, EvalError> {
        let expr = self.parse_or()?;
        if let Some(t) = self.peek() {
            return Err(EvalError(format!("多余 token: {t:?}")));
        }
        Ok(expr)
    }

    fn parse_or(&mut self) -> Result<Expr, EvalError> {
        let mut exprs = vec![self.parse_and()?];
        while self.peek() == Some(&Token::Or) {
            self.next();
            exprs.push(self.parse_and()?);
        }
        Ok(if exprs.len() == 1 {
            exprs.pop().unwrap()
        } else {
            Expr::Or(exprs)
        })
    }

    fn parse_and(&mut self) -> Result<Expr, EvalError> {
        let mut exprs = vec![self.parse_not()?];
        while self.peek() == Some(&Token::And) {
            self.next();
            exprs.push(self.parse_not()?);
        }
        Ok(if exprs.len() == 1 {
            exprs.pop().unwrap()
        } else {
            Expr::And(exprs)
        })
    }

    fn parse_not(&mut self) -> Result<Expr, EvalError> {
        if self.peek() == Some(&Token::Not) {
            self.next();
            let inner = self.parse_not()?;
            return Ok(Expr::Not(Box::new(inner)));
        }
        self.parse_comparison()
    }

    fn parse_comparison(&mut self) -> Result<Expr, EvalError> {
        let lhs = self.parse_primary()?;
        let op = match self.peek() {
            Some(Token::Eq) => Some(CmpOp::Eq),
            Some(Token::Ne) => Some(CmpOp::Ne),
            Some(Token::Gt) => Some(CmpOp::Gt),
            Some(Token::Lt) => Some(CmpOp::Lt),
            Some(Token::Ge) => Some(CmpOp::Ge),
            Some(Token::Le) => Some(CmpOp::Le),
            _ => None,
        };
        if let Some(op) = op {
            self.next();
            let rhs = self.parse_primary()?;
            Ok(Expr::Cmp(op, lhs, rhs))
        } else {
            // 无比较：字面量 bool / 裸路径可直接作为布尔结果；括号子表达式展开为自身 AST。
            match lhs {
                Value::Lit(Lit::Bool(b)) => Ok(Expr::Bool(b)),
                Value::Path(seg) => Ok(Expr::Path(seg)),
                Value::Expr(inner) => Ok(*inner),
                other => Err(EvalError(format!(
                    "条件片段需为布尔或比较表达式（无法对 {other:?} 求布尔）"
                ))),
            }
        }
    }

    fn parse_primary(&mut self) -> Result<Value, EvalError> {
        match self.next() {
            Some(Token::Number(n)) => Ok(Value::Lit(Lit::Num(n))),
            Some(Token::Str(s)) => Ok(Value::Lit(Lit::Str(s))),
            Some(Token::Bool(b)) => Ok(Value::Lit(Lit::Bool(b))),
            Some(Token::Path(seg)) => Ok(Value::Path(seg)),
            Some(Token::LParen) => {
                // 括号：解析为子表达式 AST（延迟到求值期，用真实上下文求值）。
                let inner = self.parse_or()?;
                if self.next() != Some(Token::RParen) {
                    return Err(EvalError("缺少右括号".into()));
                }
                Ok(Value::Expr(Box::new(inner)))
            }
            other => Err(EvalError(format!("意外的 token: {other:?}"))),
        }
    }
}

// ───────────────────────── 求值 ─────────────────────────

/// 解析并求值条件表达式；空白视为恒真。
pub fn evaluate(condition: &str, context: &Json) -> Result<bool, EvalError> {
    if condition.trim().is_empty() {
        return Ok(true);
    }
    let tokens = lex(condition)?;
    let expr = Parser { tokens, pos: 0 }.parse()?;
    eval_expr(&expr, context)
}

fn eval_expr(expr: &Expr, ctx: &Json) -> Result<bool, EvalError> {
    match expr {
        Expr::Bool(b) => Ok(*b),
        Expr::Path(seg) => {
            // 裸路径：取值后必须为布尔（对齐 Dart `_Not`/顶层求值的运行时 bool 校验）。
            let v = resolve(&Value::Path(seg.clone()), ctx)?;
            match v {
                Json::Bool(b) => Ok(b),
                other => Err(EvalError(format!("条件片段需为布尔（{other} 非布尔）"))),
            }
        }
        Expr::Or(items) => {
            // 短路：任一为 true 即返回。
            for item in items {
                if eval_expr(item, ctx)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        Expr::And(items) => {
            // 短路：任一为 false 即返回。
            for item in items {
                if !eval_expr(item, ctx)? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        Expr::Not(inner) => Ok(!eval_expr(inner, ctx)?),
        Expr::Cmp(op, lhs, rhs) => {
            let l = resolve(lhs, ctx)?;
            let r = resolve(rhs, ctx)?;
            compare(*op, &l, &r)
        }
    }
}

fn resolve(value: &Value, ctx: &Json) -> Result<Json, EvalError> {
    match value {
        Value::Lit(Lit::Num(n)) => Ok(Json::from(*n)),
        Value::Lit(Lit::Str(s)) => Ok(Json::String(s.clone())),
        Value::Lit(Lit::Bool(b)) => Ok(Json::Bool(*b)),
        Value::Expr(inner) => Ok(Json::Bool(eval_expr(inner, ctx)?)),
        Value::Path(segments) => {
            let mut current = ctx;
            for (idx, seg) in segments.iter().enumerate() {
                current = current
                    .get(seg)
                    .ok_or_else(|| EvalError(format!("字段 {seg} 不存在（路径 {}）", segments.join("."))))?;
                if idx == segments.len() - 1 {
                    return Ok(current.clone());
                }
                if !current.is_object() {
                    return Err(EvalError(format!("路径中间节点非对象: {}", segments.join("."))));
                }
            }
            Err(EvalError("空路径".into()))
        }
    }
}

fn compare(op: CmpOp, l: &Json, r: &Json) -> Result<bool, EvalError> {
    match op {
        CmpOp::Eq => Ok(l == r),
        CmpOp::Ne => Ok(l != r),
        CmpOp::Gt | CmpOp::Lt | CmpOp::Ge | CmpOp::Le => {
            // 数值比较（int/f64 互通；非数值报错）。
            let ln = l.as_f64().ok_or_else(|| EvalError(format!("左操作数非数值: {l}")))?;
            let rn = r.as_f64().ok_or_else(|| EvalError(format!("右操作数非数值: {r}")))?;
            Ok(match op {
                CmpOp::Gt => ln > rn,
                CmpOp::Lt => ln < rn,
                CmpOp::Ge => ln >= rn,
                CmpOp::Le => ln <= rn,
                _ => unreachable!(),
            })
        }
    }
}

// ───────────────────────── 测试 ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ctx() -> Json {
        json!({
            "state": {"turn": 3, "weather": "rain"},
            "self": {"hp": 50, "max_hp": 200, "energy": 5, "fainted": false,
                     "is_leader_transformed": false, "is_evolution_transformed": false,
                     "trait_name": "硬甲", "types": ["grass"], "moe_stacks": 0,
                     "name": "乌拉塔", "is_alive": true},
            "skill": {"name": "巨藤鞭", "type": "grass", "category": "physical",
                      "power": 100, "energy_cost": 3, "priority": 0,
                      "is_combo": false, "is_charge_skill": false},
            "event": {"source": "mainSkill", "incoming_damage": 120, "stat": "defense"}
        })
    }

    #[test]
    fn empty_condition_true() {
        assert!(evaluate("", &ctx()).unwrap());
        assert!(evaluate("   ", &ctx()).unwrap());
    }

    #[test]
    fn simple_comparisons() {
        assert!(evaluate("self.hp <= 100", &ctx()).unwrap());
        assert!(!evaluate("self.hp >= 100", &ctx()).unwrap());
        assert!(evaluate("self.hp > 30 and self.hp < 60", &ctx()).unwrap());
        assert!(evaluate("event.source == 'mainSkill'", &ctx()).unwrap());
        assert!(!evaluate("event.source == 'counterAttack'", &ctx()).unwrap());
        assert!(evaluate("state.turn != 2", &ctx()).unwrap());
        assert!(evaluate("state.weather == 'rain'", &ctx()).unwrap());
    }

    #[test]
    fn logic_short_circuit() {
        // 短路路径覆盖：`or` 首个子式为真（hp=50 < 100）→ 直接返回 true，不再求值右侧。
        assert!(evaluate("self.hp < 100 or state.turn > 100", &ctx()).unwrap());
        // 两侧皆假（hp=50 不 < 10，turn=3 不 > 100）→ `or` 求值完毕返回 false。
        assert!(!evaluate("self.hp < 10 or state.turn > 100", &ctx()).unwrap());
        assert!(!evaluate("self.hp < 10 and state.turn > 100", &ctx()).unwrap());
        assert!(evaluate("not self.fainted", &ctx()).unwrap());
        assert!(evaluate("not (self.hp >= 100)", &ctx()).unwrap());
    }

    #[test]
    fn missing_field_errors() {
        assert!(evaluate("self.unknown_field > 1", &ctx()).is_err());
    }

    #[test]
    fn nested_path_and_types() {
        // `==` 为纯 JSON 值相等：字符串字段可直接比较（数组字段 self.types 与字符串恒不相等，故不作真值断言）。
        assert!(evaluate("skill.type == 'grass'", &ctx()).unwrap());
        assert!(evaluate("skill.category == 'physical'", &ctx()).unwrap());
        assert!(evaluate("self.hp <= 100 and event.source == 'mainSkill'", &ctx()).unwrap());
    }

    #[test]
    fn invalid_syntax() {
        assert!(evaluate("self.hp >", &ctx()).is_err());
        assert!(evaluate("'unclosed", &ctx()).is_err());
        assert!(evaluate("self.hp > 'abc'", &ctx()).is_err()); // 数值比较字符串 → 报错
    }
}
