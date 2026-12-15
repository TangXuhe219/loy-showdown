//! SQLite 种子库读取层（`.dev_data/loy_showdown.sqlite`，与 `tools/ml` embedding 脚本同源）。
//!
//! 只读不写。所有查询在 [GameData::load] 一次性预载为纯数据（线程间共享），
//! 并行分片运行期零 DB 访问。

use anyhow::{Context, Result};
#[cfg(feature = "sqlite")]
use rusqlite::Connection;
use std::collections::HashMap;

use crate::convert;

/// `pet_forms` 行（六维种族值 + 身份/形态字段）。
#[derive(Debug, Clone)]
pub struct FormRow {
    pub form_uid: String,
    pub pet_name: String,
    pub form_name: String,
    pub pokedex_no: i64,
    pub form_type: String,
    pub evolution_stage: Option<i64>,
    pub primary_type: Option<String>,
    pub secondary_type: Option<String>,
    pub trait_name: Option<String>,
    pub hp: i64,
    pub attack: i64,
    pub magic_attack: i64,
    pub defense: i64,
    pub magic_defense: i64,
    pub speed: i64,
}

/// `skills` 行（判定字段 + 展示字段；可空列读为 Option，转换层兜底）。
#[derive(Debug, Clone)]
pub struct SkillRow {
    pub name: String,
    pub type_name: Option<String>,
    pub category: Option<String>,
    pub cost_base: Option<i64>,
    pub power_value: Option<i64>,
    pub priority: Option<i64>,
    pub max_hits: Option<i64>,
    pub has_effects: Option<i64>,
    pub transmission: Option<i64>,
    pub has_burst: Option<i64>,
    pub counter_type: Option<String>,
    pub is_combo: Option<i64>,
    pub is_interrupt: Option<i64>,
    pub is_charge_skill: Option<i64>,
    pub is_swift: Option<i64>,
    pub is_common: Option<i64>,
    pub qiao_bian_scope: Option<String>,
    /// 技能自带冷却（面板回合数；0/NULL = 无自带冷却；2026-09-25 新增）。
    pub self_cooldown: Option<i64>,
}

/// 种子库连接（薄封装）。
#[cfg(feature = "sqlite")]
pub struct Db {
    conn: Connection,
}

#[cfg(feature = "sqlite")]
impl Db {
    pub fn open(path: &std::path::Path) -> Result<Self> {
        let conn = Connection::open(path)
            .with_context(|| format!("打开种子库失败: {}", path.display()))?;
        Ok(Self { conn })
    }

    /// 表内容哈希（FNV-1a 64）：逐行序列化后排序再哈希，结果与行序无关。
    ///
    /// 用途（ADR-141 AD-1）：把「规则变化」与「纯内容新增」拆成两个指纹——
    /// 前者必须全量重训，后者只需 warm-start。表不存在返回 Err（调用方降级）。
    pub fn table_hash(&self, tables: &[&str]) -> Result<String> {
        use rusqlite::types::ValueRef;
        let mut rows_bytes: Vec<Vec<u8>> = Vec::new();
        for table in tables {
            let mut stmt = self.conn.prepare(&format!("SELECT * FROM {table}"))?;
            let col_count = stmt.column_count();
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let mut buf = Vec::new();
                buf.extend_from_slice(table.as_bytes());
                buf.push(0);
                for i in 0..col_count {
                    match row.get_ref(i)? {
                        ValueRef::Null => buf.push(0),
                        ValueRef::Integer(v) => {
                            buf.push(1);
                            buf.extend_from_slice(&v.to_le_bytes());
                        }
                        ValueRef::Real(v) => {
                            buf.push(2);
                            buf.extend_from_slice(&v.to_le_bytes());
                        }
                        ValueRef::Text(v) => {
                            buf.push(3);
                            buf.extend_from_slice(&(v.len() as u64).to_le_bytes());
                            buf.extend_from_slice(v);
                        }
                        ValueRef::Blob(v) => {
                            buf.push(4);
                            buf.extend_from_slice(&(v.len() as u64).to_le_bytes());
                            buf.extend_from_slice(v);
                        }
                    }
                }
                rows_bytes.push(buf);
            }
        }
        rows_bytes.sort();
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in rows_bytes.iter().flatten() {
            h ^= *byte as u64;
            h = h.wrapping_mul(0x1000_0000_01b3);
        }
        Ok(format!("{h:016x}"))
    }

    /// `app_meta` 单键读取（不存在/表缺失返回 None）。
    pub fn meta_value(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM app_meta WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .ok()
    }

    /// 规则指纹（ADR-141 AD-1）：引擎源码 + 克制表 + `app_meta.rules_rev`。
    ///
    /// 引擎源码 = `battle-core/src` + `damage-core/src` 全量 `.rs`（内容哈希，不受
    /// 文档/提交噪声影响）；源码树缺失时回退 git HEAD。导入脚本改动既有技能/特性
    /// 规则时须 bump `app_meta.rules_rev`，否则只靠源码哈希无法感知数据层规则变更。
    pub fn rule_hash(&self) -> String {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let mut feed = |bytes: &[u8]| {
            for byte in bytes {
                h ^= *byte as u64;
                h = h.wrapping_mul(0x1000_0000_01b3);
            }
        };
        match crate::manifest::engine_source_hash() {
            Some(src) => feed(src.as_bytes()),
            None => feed(crate::manifest::git_rev().as_bytes()),
        }
        if let Ok(t) = self.table_hash(&["type_matchups"]) {
            feed(t.as_bytes());
        }
        if let Some(rev) = self.meta_value("rules_rev") {
            feed(rev.as_bytes());
        }
        format!("{h:016x}")
    }

    /// 候选形态池：非 leader 形态，`is_primary_form DESC, form_uid ASC` 确定性排序，
    /// 按 pokedex_no 去重保留首遇（= 主形态优先）。
    ///
    /// 对齐 Dart `generateRandomTeam` 的「isUsed + formType != 'leader' + 按 pokedexNo
    /// 去重」语义；Dart 的「首遇」排序未指定，本实现钉死为主形态优先以满足整批可复现。
    pub fn candidate_forms(&self) -> Result<Vec<FormRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT form_uid, pet_name, form_name, pokedex_no, form_type, evolution_stage, \
             primary_type, secondary_type, trait_name, hp, attack, magic_attack, defense, \
             magic_defense, speed FROM pet_forms WHERE form_type != 'leader' \
             ORDER BY is_primary_form DESC, form_uid ASC",
        )?;
        let rows = stmt.query_map([], row_to_form)?;
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for r in rows {
            let f = r?;
            if seen.insert(f.pokedex_no) {
                out.push(f);
            }
        }
        Ok(out)
    }

    /// 按精灵名取主形态（校准件构建用；非 leader、主形态优先确定性排序）。
    pub fn form_by_name(&self, pet_name: &str) -> Result<Option<FormRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT form_uid, pet_name, form_name, pokedex_no, form_type, evolution_stage, \
             primary_type, secondary_type, trait_name, hp, attack, magic_attack, defense, \
             magic_defense, speed FROM pet_forms WHERE pet_name = ?1 AND form_type != 'leader' \
             ORDER BY is_primary_form DESC, form_uid ASC LIMIT 1",
        )?;
        let mut rows = stmt.query_map([pet_name], row_to_form)?;
        Ok(rows.next().transpose()?)
    }

    /// ADR-487 Batch B：全部非 leader 形态（主形态优先、form_uid 升序），供信念世界合法域。
    pub fn all_forms(&self) -> Result<Vec<FormRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT form_uid, pet_name, form_name, pokedex_no, form_type, evolution_stage, \
             primary_type, secondary_type, trait_name, hp, attack, magic_attack, defense, \
             magic_defense, speed FROM pet_forms WHERE form_type != 'leader' \
             ORDER BY is_primary_form DESC, form_uid ASC",
        )?;
        let rows = stmt.query_map([], row_to_form)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    /// ADR-487 Batch B：全部形态的学习面技能名（有序；同名保尾去重，与
    /// `skills_all_for_form` 同裁决）。一次查询批量构建合法域。
    pub fn all_form_skill_names(&self) -> Result<HashMap<String, Vec<String>>> {
        let mut stmt = self.conn.prepare(
            "SELECT l.pet_form_uid, s.name FROM pet_form_skills l \
             JOIN skills s ON s.skill_uid = l.skill_uid \
             ORDER BY l.pet_form_uid ASC, s.name ASC, s.game_skill_id ASC",
        )?;
        let mut rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out: HashMap<String, Vec<String>> = HashMap::new();
        while let Some((form_uid, name)) = rows.next().transpose()? {
            let list = out.entry(form_uid).or_default();
            // 同名连续块保尾（ORDER BY name ⇒ 同名相邻；保留 game_skill_id 大者）
            if list.last().map(|s| s == &name).unwrap_or(false) {
                list.pop();
            }
            list.push(name);
        }
        Ok(out)
    }

    /// 同一图鉴编号的全部非 leader 形态（evolution_stage 升序），退化链构建用。
    pub fn family_forms(&self, pokedex_no: i64) -> Result<Vec<FormRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT form_uid, pet_name, form_name, pokedex_no, form_type, evolution_stage, \
             primary_type, secondary_type, trait_name, hp, attack, magic_attack, defense, \
             magic_defense, speed FROM pet_forms WHERE pokedex_no = ?1 AND form_type != 'leader' \
             ORDER BY evolution_stage ASC, form_uid ASC",
        )?;
        let rows = stmt.query_map([pokedex_no], row_to_form)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    /// 某形态全部可学技能（不过滤 learn_method，对齐 Dart `skillsForFormExpanded`
    /// 的随机技能选择面；按 skill_uid 去重保序）。
    pub fn skills_all_for_form(&self, form_uid: &str) -> Result<Vec<SkillRow>> {
        self.skills_for_form_inner(form_uid, None)
    }

    /// 某形态「夺目」技能池（对齐 Dart `skill_pool_loader`：仅 base/level_up +
    /// stone/skill_stone——首领血脉技能与传说技能不入池，用户 2026-07 口径）。
    pub fn skill_pool_for_form(&self, form_uid: &str) -> Result<Vec<SkillRow>> {
        self.skills_for_form_inner(
            form_uid,
            Some("('base','level_up','stone','skill_stone')"),
        )
    }

    fn skills_for_form_inner(
        &self,
        form_uid: &str,
        learn_filter: Option<&str>,
    ) -> Result<Vec<SkillRow>> {
        let learn_clause = match learn_filter {
            Some(set) => format!(" AND l.learn_method IN {}", set),
            None => String::new(),
        };
        // 同名技能去重的确定性裁决：`ORDER BY name, game_skill_id` + 保尾
        // ⇒ 恒取 game_skill_id 大者（种子库 5 组重名行内容有差异，如「花火」
        // has_effects / 「腐化」power_type；若裁决随 HashMap 顺序漂移会破坏
        // 整批可复现，ADR-058 AD-3）。
        let sql = format!(
            "SELECT s.name, s.type, s.category, s.cost_base, s.power_value, s.priority, \
             s.max_hits, s.has_effects, s.transmission, s.has_burst, s.counter_type, s.is_combo, \
             s.is_interrupt, s.is_charge_skill, s.is_swift, s.is_common, s.qiao_bian_scope, \
             s.self_cooldown \
             FROM pet_form_skills l JOIN skills s ON s.skill_uid = l.skill_uid \
             WHERE l.pet_form_uid = ?1{} ORDER BY s.name ASC, s.game_skill_id ASC",
            learn_clause
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([form_uid], row_to_skill)?;
        let mut ordered = Vec::new();
        for r in rows {
            ordered.push(r?);
        }
        Ok(dedupe_by_name_keep_last(ordered))
    }

    /// 全部技能（「巧变」全局技能池；按名索引）。
    ///
    /// 排序与保尾规则同 [Self::skills_for_form_inner]（同名取 game_skill_id 大者，
    /// 确定性裁决）。
    pub fn all_skills(&self) -> Result<Vec<SkillRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT name, type, category, cost_base, power_value, priority, max_hits, \
             has_effects, transmission, has_burst, counter_type, is_combo, is_interrupt, \
             is_charge_skill, is_swift, is_common, qiao_bian_scope, self_cooldown FROM skills \
             ORDER BY name ASC, game_skill_id ASC",
        )?;
        let rows = stmt.query_map([], row_to_skill)?;
        let mut ordered = Vec::new();
        for r in rows {
            ordered.push(r?);
        }
        Ok(dedupe_by_name_keep_last(ordered))
    }
}

/// 同名保尾去重（输入已按 `(name, game_skill_id)` 升序 ⇒ 同名取 id 大者）。
fn dedupe_by_name_keep_last(ordered: Vec<SkillRow>) -> Vec<SkillRow> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(ordered.len());
    for s in ordered.into_iter().rev() {
        if seen.insert(s.name.clone()) {
            out.push(s);
        }
    }
    out.reverse();
    out
}

#[cfg(feature = "sqlite")]
fn row_to_form(row: &rusqlite::Row<'_>) -> rusqlite::Result<FormRow> {
    Ok(FormRow {
        form_uid: row.get(0)?,
        pet_name: row.get(1)?,
        form_name: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        pokedex_no: row.get(3)?,
        form_type: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
        evolution_stage: row.get(5)?,
        primary_type: row.get(6)?,
        secondary_type: row.get(7)?,
        trait_name: row.get(8)?,
        hp: row.get(9)?,
        attack: row.get(10)?,
        magic_attack: row.get(11)?,
        defense: row.get(12)?,
        magic_defense: row.get(13)?,
        speed: row.get(14)?,
    })
}

#[cfg(feature = "sqlite")]
fn row_to_skill(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillRow> {
    Ok(SkillRow {
        name: row.get(0)?,
        type_name: row.get(1)?,
        category: row.get(2)?,
        cost_base: row.get(3)?,
        power_value: row.get(4)?,
        priority: row.get(5)?,
        max_hits: row.get(6)?,
        has_effects: row.get(7)?,
        transmission: row.get(8)?,
        has_burst: row.get(9)?,
        counter_type: row.get(10)?,
        is_combo: row.get(11)?,
        is_interrupt: row.get(12)?,
        is_charge_skill: row.get(13)?,
        is_swift: row.get(14)?,
        is_common: row.get(15)?,
        qiao_bian_scope: row.get(16)?,
        self_cooldown: row.get(17)?,
    })
}

/// 预载的只读游戏数据（并行分片共享）。
pub struct GameData {
    /// 去重后的候选形态池（随机队伍生成）。
    pub candidates: Vec<FormRow>,
    /// pokedex_no → 全家族非 leader 形态（退化链）。
    pub family_by_pokedex: HashMap<i64, Vec<FormRow>>,
    /// form_uid → 全部可学技能（随机抽 4 技能面）。
    pub skills_all_by_form: HashMap<String, Vec<SkillRow>>,
    /// form_uid → base+stone 学习面（「夺目」技能池）。
    pub pools_by_form: HashMap<String, Vec<SkillRow>>,
    /// 技能名 → 技能规格（「巧变」全局池）。
    pub global_skill_pool: HashMap<String, battle_core::models::battle_skill_spec::BattleSkillSpec>,
}

impl GameData {
    #[cfg(feature = "sqlite")]
    pub fn load(db: &Db) -> Result<Self> {
        let candidates = db.candidate_forms()?;
        let mut family_by_pokedex = HashMap::new();
        let mut skills_all_by_form = HashMap::new();
        let mut pools_by_form = HashMap::new();
        for f in &candidates {
            family_by_pokedex
                .entry(f.pokedex_no)
                .or_insert_with(|| db.family_forms(f.pokedex_no).unwrap_or_default());
            skills_all_by_form
                .entry(f.form_uid.clone())
                .or_insert_with(|| db.skills_all_for_form(&f.form_uid).unwrap_or_default());
            pools_by_form
                .entry(f.form_uid.clone())
                .or_insert_with(|| db.skill_pool_for_form(&f.form_uid).unwrap_or_default());
        }
        let mut global_skill_pool = HashMap::new();
        for s in db.all_skills()? {
            global_skill_pool.insert(s.name.clone(), convert::skill_row_to_spec(&s));
        }
        Ok(Self {
            candidates,
            family_by_pokedex,
            skills_all_by_form,
            pools_by_form,
            global_skill_pool,
        })
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    //! 测试用最小种子库（3 物种 × 2 形态 + 技能表）。
    use super::*;

    /// 把测试库落成临时文件（ADR-486 评估测试需要 `Db::open(path)` 与真实 db_hash）。
    pub fn write_test_db(path: &std::path::Path) {
        let db = test_db();
        db.conn
            .execute("VACUUM INTO ?1", [path.to_string_lossy().to_string()])
            .unwrap();
    }

    pub fn test_db() -> Db {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE pet_forms (
                form_uid TEXT PRIMARY KEY, pet_name TEXT, form_name TEXT, pokedex_no INTEGER,
                form_type TEXT, evolution_stage INTEGER, primary_type TEXT, secondary_type TEXT,
                trait_name TEXT, hp INTEGER, attack INTEGER, magic_attack INTEGER, defense INTEGER,
                magic_defense INTEGER, speed INTEGER, is_primary_form INTEGER
            );
            CREATE TABLE skills (
                skill_uid TEXT, game_skill_id INTEGER, name TEXT, type TEXT, category TEXT,
                cost_base INTEGER, power_value INTEGER, priority INTEGER, max_hits INTEGER,
                has_effects INTEGER, transmission INTEGER, has_burst INTEGER, counter_type TEXT,
                is_combo INTEGER, is_interrupt INTEGER, is_charge_skill INTEGER, is_swift INTEGER,
                is_common INTEGER, qiao_bian_scope TEXT, self_cooldown INTEGER
            );
            CREATE TABLE pet_form_skills (
                pet_form_uid TEXT, skill_uid TEXT, learn_method TEXT, learn_level INTEGER
            );
            -- 显式列名插入（末列 self_cooldown 缺省 NULL = 0；新增列不必改所有行元组）
            INSERT INTO skills (skill_uid, game_skill_id, name, type, category, cost_base,
                power_value, priority, max_hits, has_effects, transmission, has_burst,
                counter_type, is_combo, is_interrupt, is_charge_skill, is_swift, is_common,
                qiao_bian_scope) VALUES
                ('s1',101,'飞叶快刀','grass','physical',20,45,0,NULL,0,0,0,'none',0,0,0,0,0,NULL),
                ('s2',102,'水枪','water','magical',20,45,0,NULL,0,0,0,'none',0,0,0,0,0,NULL),
                ('s3',103,'火花','fire','magical',20,45,0,NULL,0,0,0,'none',0,0,0,0,0,NULL),
                ('s4',104,'撞击','normal','physical',15,40,0,NULL,0,0,0,'none',0,0,0,0,0,NULL),
                ('s5',105,'护盾','normal','defense',15,0,0,NULL,0,0,0,'counter_defense',0,0,0,0,0,NULL),
                ('s6',106,'巧变术','normal','status',10,0,0,NULL,0,0,0,'none',0,0,0,0,0,'{\"type\":\"flying\"}'),
                ('s7',107,'重击','normal','physical',30,60,0,NULL,1,0,0,'none',0,0,0,0,0,NULL),
                ('s8',108,'重击','normal','physical',30,60,0,NULL,0,0,0,'none',0,0,0,0,0,NULL);
            INSERT INTO pet_forms VALUES
                ('f001','草苗','平常的样子',1,'default',1,'grass',NULL,'茂盛',65,66,66,49,91,33,1),
                ('f002','水苗','平常的样子',2,'default',1,'water',NULL,'激流',75,35,76,56,79,51,1),
                ('f003','火苗','平常的样子',3,'default',1,'fire',NULL,'猛火',60,70,50,55,60,80,1),
                ('f004','火苗王','首领的样子',3,'leader',2,'fire',NULL,NULL,80,90,70,75,80,95,0),
                ('f005','双刀','平常的样子',4,'default',1,'ice','flying','冷锋',70,60,60,55,55,90,1);
            INSERT INTO pet_form_skills VALUES
                ('f001','s1','level_up',1),('f001','s4','level_up',5),('f001','s5','stone',NULL),
                ('f002','s2','level_up',1),('f002','s4','level_up',5),
                ('f003','s3','level_up',1),('f003','s4','level_up',5),
                ('f005','s4','base',1),('f005','s6','bloodline',NULL),
                ('f002','s7','level_up',9),('f002','s8','stone',NULL);",
        )
        .unwrap();
        // skill_uid 与 name 的映射补一张关联（测试数据按序号造 uid）
        Db { conn }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::test_db;
    use super::*;

    #[test]
    fn candidate_forms_dedupe_excludes_leader_and_pins_primary() {
        let db = test_db();
        let cands = db.candidate_forms().unwrap();
        // 4 个物种（1/2/3/4），物种 3 的 leader 形态被排除、保留默认形态
        assert_eq!(cands.len(), 4);
        assert!(cands.iter().all(|f| f.form_type != "leader"));
        let fire = cands.iter().find(|f| f.pokedex_no == 3).unwrap();
        assert_eq!(fire.form_uid, "f003");
    }

    #[test]
    fn skill_queries_filter_learn_methods() {
        let db = test_db();
        let all = db.skills_all_for_form("f001").unwrap();
        assert_eq!(all.len(), 3); // level_up ×2 + stone ×1
        let pool = db.skill_pool_for_form("f001").unwrap();
        assert_eq!(pool.len(), 3); // base+stone 面同样 3（bloodline 才排除）
        let pool5 = db.skill_pool_for_form("f005").unwrap();
        assert_eq!(pool5.len(), 1); // bloodline 技能被排除，仅 base
        assert_eq!(pool5[0].name, "撞击");
    }

    #[test]
    fn duplicate_skill_names_keep_max_game_skill_id() {
        let db = test_db();
        // f002 学习面含两条同名「重击」（s7 id=107 has_effects=1 / s8 id=108 has_effects=0）
        let all = db.skills_all_for_form("f002").unwrap();
        let zhongji: Vec<_> = all.iter().filter(|s| s.name == "重击").collect();
        assert_eq!(zhongji.len(), 1, "同名必须去重");
        assert_eq!(zhongji[0].has_effects, Some(0), "恒取 game_skill_id 大者(108)");
        // 全局池同规则
        let data = GameData::load(&db).unwrap();
        let g = &data.global_skill_pool["重击"];
        assert!(!g.has_additional_effects, "全局池同名同样取 id 大者");
    }

    #[test]
    fn family_forms_exclude_leader_sort_by_stage() {
        let db = test_db();
        let fam = db.family_forms(3).unwrap();
        assert_eq!(fam.len(), 1);
        assert_eq!(fam[0].form_uid, "f003");
    }

    /// ADR-141 AD-1：内容指纹必须稳定、且对数值改动敏感（规则/内容拆分的底座）。
    #[test]
    fn table_hash_is_stable_and_content_sensitive() {
        let db = test_db();
        let a = db.table_hash(&["pet_forms"]).unwrap();
        assert_eq!(a, db.table_hash(&["pet_forms"]).unwrap(), "同内容必须同哈希");
        db.conn
            .execute("UPDATE pet_forms SET hp = hp + 1 WHERE rowid = 1", [])
            .unwrap();
        assert_ne!(
            a,
            db.table_hash(&["pet_forms"]).unwrap(),
            "种族值改动必须变哈希"
        );
        assert_eq!(db.rule_hash().len(), 16);
    }
}
