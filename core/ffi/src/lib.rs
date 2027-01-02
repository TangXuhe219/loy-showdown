// json! 大对象字面量（state_to_json / finish_json）展开深度大，默认 128 不够
#![recursion_limit = "512"]
// Loy Showdown · UniFFI 接口实现
//
// 本 crate 是 Rust Core → Android (Kotlin) 的 FFI 边界层。
// 所有跨语言调用经此 crate 收敛，禁止散落式跨语言调用。
//
// 设计原则：
// - 简单类型直接映射为 UniFFI record（通过 #[derive(uniffi::Record)]）
// - 复杂类型序列化为 JSON string 传递
// - 数据库连接通过 OnceLock 全局单例管理
// - 所有公开函数标注 #[uniffi::export] 供 UniFFI 生成绑定
//
// ✅ 符合 L1-001~003（Rust Core 纯逻辑层，FFI 隔离）
// ✅ 符合 L1-012（FFI 边界显式隔离，集中于本 crate）
// ✅ 符合 L1-013（前端禁止直接访问数据库，经本 crate 接口）
// ✅ 符合 L2-015（错误处理统一，模块可见性最小化）
uniffi::setup_scaffolding!();

use std::sync::{Arc, Mutex, OnceLock};

/// ADR-293 P0-2：决策快照边界层（军师建议 → 契约评估行 join、契约校验、影子对拍）。
mod decision_record;
/// 对局回放事实构建（ADR-333 P2b；2026-11-22 供 Android 采集侧复用单一实现）。
mod replay_facts_build;

/// ADR-264 D3：跨语言契约指纹（FFI/WASM 导出面合并哈希）。
///
/// 客户端启动时与本地上次成功运行的指纹比对：不一致 ⇒「引擎契约已变更，建议重启」
/// （降级警告，不阻断）。解决「.so / wasm 与消费面错配运行时不可判定」的问题
/// （历史事故类型：wasm 构建失败、桌面静默跑陈旧产物）。
///
/// 值来自 `boundary_common::contract_hash_generated`（生成物，两侧同源）。
#[uniffi::export]
pub fn contract_hash() -> String {
    boundary_common::contract_hash_generated::CONTRACT_HASH.to_string()
}

/// ADR-320 §6.1：协议段位星 → 段位显示视图（段位名唯一真相源）。
///
/// `star` = 累计星（`0x132c` f22 old/new、`0x3bc` f21、`MatchSuccInfo` f5 三者同空间）；
/// `0` ⇒ `None`（无段位 / 未定级，**不得**渲染成「见习决斗家I」）。
/// 返回 JSON：`{"star":12,"name":"见习决斗家IV","starNum":3,"starTotal":3,"beyondTable":false}`
/// （`beyondTable` = 星 > 117，配置无名字，按大师决斗家近似，DBT-LADDER-007）。
/// 实现单点 = `boundary_common::rank_view`（与 WASM 同源；三端禁止自造映射，L1-016）。
#[uniffi::export]
pub fn pvp_rank_view_json(star: u64) -> Option<String> {
    boundary_common::rank_view::pvp_rank_view_json(star)
}

// ADR-047 O-1：共享边界层（FFI/WASM 单点实现）
// - parse：元素/属性名解析 + 克制倍率（原 ffi 本地副本删除，统一取本侧 to_lowercase 语义）
// - snapshot as ai_bridge：快照 DTO 超集 + 组装逻辑（原 ai_bridge 模块删除；
//   battle_action_to_json 第二参 = ffi 契约形态：恒输出 skill_choice 键，None → null）
// - agent：MCTS Agent 构造（原本地 build_mcts_agent 删除）
use boundary_common::agent::build_mcts_agent;
use boundary_common::parse::{parse_element_type, type_multiplier};
use boundary_common::snapshot as ai_bridge;
// ADR-064 D1/D2：阵容码协议单一实现（`core/lineup-code`）。本边界层只做「owned 形态转换」，
// 禁止在此重写协议语义（L1-016 隔离变化点 / L1-018 单一真相源）。
use loy_showdown_lineup_code as lineup_code;

/// ADR-141：安装/热替换动态先验包（`prior_bundle/v1`），返回安装序号。
///
/// 失败语义：解析/校验失败时返回 None（错误细节走 Rust 日志），
/// **当前先验包保持不变**（旧包继续服务）。
/// 端上只需在收到新赛季先验包时调用一次；下一回合的对手采样/军师标注即生效。
/// 口径：`Option<T>` 而非 `Result<T, String>`——后者 uniffi-bindgen 0.28 抛
/// 「unknown throw type」（String 非法错误类型），会把整条绑定生成链卡死
/// （2026-10-22 修复：该导出曾于生成链外新增，绑定停更于其之前）。
#[uniffi::export]
pub fn install_prior_bundle(json: String) -> Option<u32> {
    match battle_ai::perception::belief::PriorStore::global().install_json(&json, "ffi") {
        Ok(generation) => Some(generation as u32),
        Err(e) => {
            eprintln!("[install_prior_bundle] 失败（先验包保持不变）: {e}");
            None
        }
    }
}

/// 当前先验包安装序号（0 = 从未安装，消费方回退内嵌 wiki 快照）。
#[uniffi::export]
pub fn prior_bundle_generation() -> u32 {
    battle_ai::perception::belief::PriorStore::global().generation() as u32
}

// ══════════════════════════════════════════════════
//  ADR-487：信念多世界宿主通道（合法域 / 配置；wasm 同名同义）
// ══════════════════════════════════════════════════

/// ADR-487：安装/热替换信念世界合法域（`belief_domain/v1` JSON），返回安装序号。
///
/// 失败语义同 [`install_prior_bundle`]：解析/校验/构建失败返回 None 且旧域保持不变。
/// 合法域只含宿主数据；引擎规则推导值（初始能量 / 上限 / 生命%）由 Rust 单点计算。
#[uniffi::export]
pub fn install_belief_world_domain(json: String) -> Option<u32> {
    match battle_ai::perception::belief::BeliefDomainStore::global().install_json(&json) {
        Ok(generation) => Some(generation as u32),
        Err(e) => {
            eprintln!("[install_belief_world_domain] 失败（旧域保持不变）: {e}");
            None
        }
    }
}

/// 当前信念世界合法域安装序号（0 = 从未安装；作业按 `domain_missing` 显式回退单世界）。
#[uniffi::export]
pub fn belief_world_domain_generation() -> u32 {
    battle_ai::perception::belief::BeliefDomainStore::global().generation() as u32
}

/// ADR-487：从已初始化的种子库（`init_database` 打开）构建并安装信念世界合法域。
///
/// 单点映射：`pet_forms` → 形态域（种族值/属性/特性/学习面）；`skills` → 完整技能规格
/// （含 is_common/巧变范围/自带冷却）；初始能量/上限/生命% 由域构建期 `TraitRegistry`
/// 求得（L1-018）。DB 未初始化 / 查询失败 / 域构建失败 ⇒ None（旧域保持不变）。
#[uniffi::export]
pub fn install_belief_world_domain_from_db(version: String) -> Option<u32> {
    let domain = build_belief_domain_from_db(&version).ok()?;
    Some(
        battle_ai::perception::belief::BeliefDomainStore::global()
            .install_domain(domain) as u32,
    )
}

/// 设置军师信念多世界配置（`advisor_belief_config/v1` JSON；缺省 `enabled=false`）。
///
/// 返回配置序号；解析/校验失败返回 None 且旧配置保持不变。
#[uniffi::export]
pub fn set_advisor_belief_config(json: String) -> Option<u32> {
    match boundary_common::advisor::set_advisor_belief_host_config(&json) {
        Ok(generation) => Some(generation),
        Err(e) => {
            eprintln!("[set_advisor_belief_config] 失败（旧配置保持不变）: {e}");
            None
        }
    }
}

/// 当前军师信念配置 JSON（`{generation, config}`；诊断/日志用）。
#[uniffi::export]
pub fn advisor_belief_config_json() -> String {
    boundary_common::advisor::advisor_belief_host_config_json()
}

/// ADR-487 审计锚：FFI 构建身份（crate 版本 + 跨语言契约指纹；与 wasm
/// `advisor_engine_rev()` 同角色）。advice 与 LLM 上下文共用同一值（不再一处
/// `contract_hash()`、一处版本串）。
fn advisor_engine_rev() -> String {
    format!(
        "loy-showdown-ffi/{}+{}",
        env!("CARGO_PKG_VERSION"),
        boundary_common::contract_hash_generated::CONTRACT_HASH
    )
}

/// ADR-487 审计锚：种子库静态数据表逻辑内容指纹（FNV-1a64 十六进制）。
///
/// 口径：对迁移后的种子库里静态数据表逐行按 SQLite 存储类型序列化（表名 + 值标签 +
/// 小端/长度前缀），行字节排序后做 FNV-1a64 —— 与文件字节 / WAL / 迁移加列解耦
/// （同一逻辑数据首次/二次启动稳定：`migrate_i18n_columns` 改文件字节不影响本锚）。
/// 缺表记 `"<table>:missing"` 占位；行读取失败返回 None（显式空锚，不伪造）。
/// 与 self-play `db_hash`（整库文件内容哈希）语义不同：仅覆盖静态数据表，不含 `app_meta`。
static SEED_DB_HASH: Mutex<Option<String>> = Mutex::new(None);

const SEED_DB_ANCHOR_TABLES: &[&str] = &[
    "pet_forms",
    "skills",
    "pet_form_skills",
    "traits",
    "type_chart",
    "resonance_magics",
    "skill_effects",
    "trait_effects",
];

fn seed_db_content_hash(conn: &rusqlite::Connection) -> Option<String> {
    use rusqlite::types::ValueRef;
    let mut row_bytes: Vec<Vec<u8>> = Vec::new();
    for table in SEED_DB_ANCHOR_TABLES {
        let mut stmt = match conn.prepare(&format!("SELECT * FROM {table}")) {
            Ok(s) => s,
            Err(_) => {
                row_bytes.push(format!("{table}\u{0}missing").into_bytes());
                continue;
            }
        };
        let col_count = stmt.column_count();
        let mut rows = match stmt.query([]) {
            Ok(r) => r,
            Err(_) => return None,
        };
        loop {
            let row = match rows.next() {
                Ok(Some(r)) => r,
                Ok(None) => break,
                Err(_) => return None,
            };
            let mut buf = Vec::new();
            buf.extend_from_slice(table.as_bytes());
            buf.push(0);
            for i in 0..col_count {
                match row.get_ref(i) {
                    Ok(ValueRef::Null) => buf.push(0),
                    Ok(ValueRef::Integer(v)) => {
                        buf.push(1);
                        buf.extend_from_slice(&v.to_le_bytes());
                    }
                    Ok(ValueRef::Real(v)) => {
                        buf.push(2);
                        buf.extend_from_slice(&v.to_le_bytes());
                    }
                    Ok(ValueRef::Text(v)) => {
                        buf.push(3);
                        buf.extend_from_slice(&(v.len() as u64).to_le_bytes());
                        buf.extend_from_slice(v);
                    }
                    Ok(ValueRef::Blob(v)) => {
                        buf.push(4);
                        buf.extend_from_slice(&(v.len() as u64).to_le_bytes());
                        buf.extend_from_slice(v);
                    }
                    Err(_) => return None,
                }
            }
            row_bytes.push(buf);
        }
    }
    row_bytes.sort();
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in row_bytes.iter().flatten() {
        h ^= u64::from(*byte);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    Some(format!("{h:016x}"))
}

fn seed_db_hash() -> Option<String> {
    SEED_DB_HASH
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// FFI 侧信念域构建：种子库行 → `belief_domain/v1` 原始输入 → 引擎规则单点补全。
fn build_belief_domain_from_db(
    version: &str,
) -> Result<battle_ai::perception::belief::world_sampler::BeliefWorldDomain, String> {
    use battle_ai::perception::belief::world_domain::{
        BeliefDomainFormInput, BeliefDomainInput, BELIEF_DOMAIN_SCHEMA,
    };
    // 文档口径：DB 未初始化 / 查询失败 ⇒ Err（调用方转 None），不 panic。
    if try_db_conn().is_none() {
        return Err("belief_domain_db_not_initialized".to_string());
    }
    let learnable = query_all_form_skill_names()?;
    // 与 self-play / Web 域构建同口径：剔除首领形态（非基础物种），主形态优先 + form_uid 升序
    // （`by_species` 首形态 = 主形态，三端一致）。
    let mut form_rows = query_all_pet_forms();
    form_rows.retain(|f| f.form_type != "leader");
    form_rows.sort_by(|a, b| {
        b.is_primary_form
            .cmp(&a.is_primary_form)
            .then_with(|| a.id.cmp(&b.id))
    });
    let forms: Vec<BeliefDomainFormInput> = form_rows
        .into_iter()
        .map(|f| {
            let mut types = Vec::new();
            if !f.primary_type.trim().is_empty() {
                types.push(f.primary_type.clone());
            }
            if let Some(secondary) = f.secondary_type.clone().filter(|s| !s.trim().is_empty()) {
                types.push(secondary);
            }
            BeliefDomainFormInput {
                learnable_skills: learnable.get(&f.id).cloned().unwrap_or_default(),
                form_uid: f.id.clone(),
                species: f.pet_name.clone(),
                base_stats: [
                    f.hp,
                    f.attack,
                    f.magic_attack,
                    f.defense,
                    f.magic_defense,
                    f.speed,
                ],
                types,
                trait_name: f.trait_name.clone().filter(|s| !s.trim().is_empty()),
                trait_candidates: Vec::new(),
            }
        })
        .collect();
    let skills = query_all_skills_for_belief_domain()?;
    let input = BeliefDomainInput {
        schema: BELIEF_DOMAIN_SCHEMA.to_string(),
        version: version.to_string(),
        forms,
        skills,
    };
    battle_ai::perception::belief::world_sampler::BeliefWorldDomain::from_input(&input)
}

/// 学习面全量查询（`pet_forms.form_uid → 有序去重技能名`；同名连续块保 id 大者，
/// 与 self-play 域构建同口径）。
fn query_all_form_skill_names(
) -> Result<std::collections::HashMap<String, Vec<String>>, String> {
    let Some(conn) = try_db_conn() else {
        return Err("belief_domain_db_not_initialized".to_string());
    };
    let mut stmt = conn
        .prepare(
            "SELECT pf.form_uid, s.name FROM pet_form_skills pfs \
             JOIN pet_forms pf ON pf.id = pfs.form_id \
             JOIN skills s ON s.id = pfs.skill_id \
             ORDER BY pf.form_uid ASC, s.name ASC, s.id ASC",
        )
        .map_err(|e| format!("belief_domain_form_skills_prepare_failed: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("belief_domain_form_skills_query_failed: {e}"))?;
    let mut out: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    for r in rows {
        let (form_uid, name) =
            r.map_err(|e| format!("belief_domain_form_skills_row_failed: {e}"))?;
        let list = out.entry(form_uid).or_default();
        if list.last().map(|s| s == &name).unwrap_or(false) {
            list.pop();
        }
        list.push(name);
    }
    Ok(out)
}

/// 技能全表 → `BattleSkillSpec`（信念域专用；不改既有导出 Record `SkillRow`，防绑定校验和漂移）。
fn query_all_skills_for_belief_domain(
) -> Result<Vec<battle_core::models::battle_skill_spec::BattleSkillSpec>, String> {
    let Some(conn) = try_db_conn() else {
        return Err("belief_domain_db_not_initialized".to_string());
    };
    let mut stmt = conn
        .prepare(
            "SELECT name, power, type, category, priority, cost, max_hits, \
             COALESCE(has_additional_effects, 0), COALESCE(transmission, 0), COALESCE(has_burst, 0), \
             COALESCE(counter_type, 'none'), COALESCE(is_combo, 0), COALESCE(is_interrupt, 0), \
             COALESCE(is_charge_skill, 0), COALESCE(is_swift, 0), COALESCE(is_common, 0), \
             COALESCE(qiao_bian_scope, ''), COALESCE(self_cooldown, 0) \
             FROM skills ORDER BY name ASC, id ASC",
        )
        .map_err(|e| format!("belief_domain_skills_prepare_failed: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            let name: String = row.get(0)?;
            let qiao: String = row.get(16)?;
            let qiao_bian_scope = if qiao.trim().is_empty() {
                None
            } else {
                serde_json::from_str(&qiao).ok()
            };
            Ok(battle_core::models::battle_skill_spec::BattleSkillSpec {
                id: name.clone(),
                name,
                power: row.get(1)?,
                r#type: row.get(2)?,
                category: row.get(3)?,
                priority: row.get(4)?,
                energy_cost: row.get(5)?,
                max_hits: row.get::<_, Option<i32>>(6)?,
                has_additional_effects: row.get::<_, i32>(7)? != 0,
                transmission: row.get(8)?,
                has_burst: row.get::<_, i32>(9)? != 0,
                counter_type: row.get(10)?,
                is_combo: row.get::<_, i32>(11)? != 0,
                is_interrupt: row.get::<_, i32>(12)? != 0,
                is_charge_skill: row.get::<_, i32>(13)? != 0,
                is_swift: row.get::<_, i32>(14)? != 0,
                is_common: row.get::<_, i32>(15)? != 0,
                qiao_bian_scope,
                self_cooldown: row.get(17)?,
                dynamic_neighbors: false,
                legendary_exclusive: false,
            })
        })
        .map_err(|e| format!("belief_domain_skills_query_failed: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("belief_domain_skills_row_failed: {e}"))?);
    }
    Ok(out)
}

/// P1-6：隔离引擎 panic（对齐 wasm 侧 catch_unwind 兜底）。
/// 在会话锁持有期间执行引擎调用；panic 被捕获前不会越过 MutexGuard Drop，
/// 因此不会毒化会话锁（毒化后本局 step/start/end 全部失败且无法重置）。
/// 调用形如 run_guarded_engine(|| engine.execute_turn(...))?;。
pub(crate) fn run_guarded_engine<T>(f: impl FnOnce() -> T) -> Result<T, String> {

    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .map_err(|_| "引擎执行异常（已隔离，会话未中断）".to_string())
}

// ── 数据库连接（全局单例，Mutex 保证线程安全） ──
// rusqlite::Connection 是 Send 但非 Sync，需 Mutex 包装以兼容 OnceLock。
// 内层 Option 允许 init_database() 在测试中重新打开连接（删除并重建数据库文件后，
// 旧连接的文件描述符指向已删除文件，必须替换为新连接）。
static DB: OnceLock<Mutex<Option<rusqlite::Connection>>> = OnceLock::new();

/// 种子库连接守卫：持有 Mutex 锁 + 引用内部 Connection。
/// 实现 Deref<Target = Connection>，所有调用方可直接当 &Connection 使用，无需改动。
struct DbGuard {
    _lock: std::sync::MutexGuard<'static, Option<rusqlite::Connection>>,
    conn: *const rusqlite::Connection,
}

impl std::ops::Deref for DbGuard {
    type Target = rusqlite::Connection;
    fn deref(&self) -> &Self::Target {
        // SAFETY: conn 指向 _lock 内部的 Some(Connection)，生命周期与 _lock 绑定
        unsafe { &*self.conn }
    }
}

/// 获取种子库连接守卫（自动恢复毒化 Mutex + 数据提取 Option）。
///
/// 背景（历史教训）：skills 表 schema 不匹配时，锁内 `.expect()` panic
/// 会毒化全局 Mutex，导致后续所有查询抛 PoisonError。这里对毒化锁
/// 直接取回内部值恢复，保证单次查询失败不影响后续查询。
fn db_conn() -> DbGuard {
    let mutex = DB.get().expect("Database not initialized. Call init_database() first.");
    let mut lock = mutex.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        panic!("Database not initialized. Call init_database() first.");
    }
    // SAFETY: lock 已确认为 Some，裸指针指向 Option 内部的 Connection，
    // 随后 lock 被移入 DbGuard，指针在 DbGuard 生命周期内有效。
    let conn_ptr = lock.as_mut().unwrap() as *mut rusqlite::Connection as *const _;
    DbGuard { _lock: lock, conn: conn_ptr }
}

/// 安全版种子库连接：未初始化 / 未打开返回 `None`（**不 panic**）。
///
/// 采集线程（`0x132c` roster 名字解析）不能因为图鉴库尚未初始化就 panic。
fn try_db_conn() -> Option<DbGuard> {
    let mutex = DB.get()?;
    let mut lock = mutex.lock().unwrap_or_else(|e| e.into_inner());
    if lock.is_none() {
        return None;
    }
    let conn_ptr = lock.as_mut().unwrap() as *mut rusqlite::Connection as *const _;
    Some(DbGuard { _lock: lock, conn: conn_ptr })
}

// ── 队伍库连接（全局单例，可写，独立于只读种子库） ──
// 队伍数据属用户可写数据，与权威种子库（只读）分离，避免污染权威数据源。
/// 队伍库全局连接（`None` = 未初始化）。
///
/// **为什么不是 `OnceLock`**（2026-10-24 ADR-186 随行修）：`OnceLock` 只允许安装一次，
/// 而 `init_team_db(path)` 在测试/多账户切库场景需要**重新指向**新 DB；只装一次会让
/// 后续调用静默复用旧连接（单测里表现为「新库应无队伍」随机失败，生产里则是切库不生效）。
static TEAM_DB: Mutex<Option<rusqlite::Connection>> = Mutex::new(None);

/// 队伍库连接守卫：对 `Connection` 透明解引用（调用方照旧 `conn.execute(...)`）。
struct TeamDbGuard(std::sync::MutexGuard<'static, Option<rusqlite::Connection>>);

impl std::ops::Deref for TeamDbGuard {
    type Target = rusqlite::Connection;
    fn deref(&self) -> &Self::Target {
        self.0
            .as_ref()
            .expect("Team database not initialized. Call init_team_db() first.")
    }
}

impl std::ops::DerefMut for TeamDbGuard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.0
            .as_mut()
            .expect("Team database not initialized. Call init_team_db() first.")
    }
}

/// 获取队伍库连接锁（自动恢复毒化 Mutex，语义同 [db_conn]）。
fn team_db_conn() -> TeamDbGuard {
    TeamDbGuard(TEAM_DB.lock().unwrap_or_else(|e| e.into_inner()))
}

// ── 识别管线（全局单例，Mutex 保证线程安全） ──
// RecognitionPipeline 是 Send 但非 Sync，需 Mutex 包装以兼容 OnceLock。
// 模板数据通过 init_templates() 加载，加载后所有 recognize_lineup() 调用共享同一管线实例。
// 未初始化时 recognize_lineup() 自动创建临时管线（空模板列表，仅做场景检测）。
static PIPELINE: OnceLock<Mutex<battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline>> =
    OnceLock::new();

// 本局识别候选白名单（悬浮助手 §5.3）。由 App 侧开局时经 set_recognition_whitelist() 下传，
// recognize_lineup_v2() 消费；分区隔离（我方 left_/my_、敌方 right_/enemy_）。
// 独立于 PIPELINE 存储：PIPELINE 为只读借用（with_pipeline），白名单需可写；且未 init_templates
// 时 with_pipeline 会建临时管线，独立存储可避免白名单随临时管线丢失。空 = 全量匹配（向后兼容）。
static RECOGNITION_WHITELIST: OnceLock<
    Mutex<battle_ai::image_recognition::recognition_pipeline::RecognitionWhitelist>,
> = OnceLock::new();

// 数字模板（BattleCD 位图字体）匹配器，独立于头像管线：由 init_digit_templates()
// 加载，供 recognize_digits() 使用。与 PIPELINE 同构（OnceLock<Mutex<Option>> 语义）。
static DIGIT_MATCHER: OnceLock<Mutex<Option<battle_ai::image_recognition::digit_matcher::DigitMatcher>>> =
    OnceLock::new();

// ── 对手价值网（ADR-179：AI 对手 MCTS 叶评估） ──
//
// 仅挂 **AI 对手侧（side 1）** 搜索机体；玩家供建议路径（search_best_action* /
// search_current_state）**禁止**挂全知网——隐藏信息穿透玩家侧是 ADR-140 红线，
// 玩家侧启用需 observed 口径网（待训，见 ADR-179）。与 PIPELINE 同构。
static OPPONENT_VALUE_NET: OnceLock<Mutex<Option<battle_ai::value_network::StateValueEvaluator>>> =
    OnceLock::new();

fn opponent_value_net_guard()
-> std::sync::MutexGuard<'static, Option<battle_ai::value_network::StateValueEvaluator>> {
    let m = OPPONENT_VALUE_NET.get_or_init(|| Mutex::new(None));
    // 毒化恢复语义同 [db_conn]：unwrap_or_else 会 panic，显式 into_inner。
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// 克隆当前对手价值网（无网 = None；AI 搜索机体按需挂载）。
pub(crate) fn clone_opponent_value_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    opponent_value_net_guard().clone()
}

/// 加载 AI 对手 MCTS 叶评估价值网（ADR-179）。
///
/// 实际实现效果：从 [path] 载入单文件 ONNX（`TractValueNetClient::load_checked`，
/// 3008 维全零试跑锁契约；特征口径恒 omniscient / 类型占位，与训练同源），
/// 全局持有；此后对局 AI（side 1）的 MCTS 叶评估 / 截断自举走该网
/// （对弈闸配对验证：p=0.0015，side1 边 p=0.0003）。重复调用 = 覆盖旧网。
/// 返回 true = 挂载成功（false = 加载失败，Rust 侧日志含原因；AI 回退纯 rollout）。
/// **玩家供建议路径不受影响**（全知网不进玩家侧，ADR-140 红线）。
#[uniffi::export]
pub fn opponent_value_net_load(path: String) -> bool {
    let client = match battle_ai::value_network::TractValueNetClient::load_checked(
        &path,
        battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
    ) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[opponent_value_net] 加载失败 {path}: {e}");
            return false;
        }
    };
    let ve = battle_ai::value_network::StateValueEvaluator::new(Box::new(client), None)
        .with_features_mode(battle_ai::value_network::ValueNetFeatureMode::Omniscient);
    *opponent_value_net_guard() = Some(ve);
    true
}

/// 卸载对手价值网（对局 AI 回退纯 rollout 叶评估）。返回 true = 已卸载。
#[uniffi::export]
pub fn opponent_value_net_clear() -> bool {
    *opponent_value_net_guard() = None;
    true
}

/// 当前是否已挂对手价值网（供 UI 呈现 AI 增强状态）。
#[uniffi::export]
pub fn opponent_value_net_loaded() -> bool {
    opponent_value_net_guard().is_some()
}

// ── 军师价值网（ADR-179 §八/A+B：玩家侧建议——**observed 口径**，红线合规） ──
//
// 两岗两网（ADR-175 岗位分离）：格子岗 = post-action cell-net（nash 覆盖层）；
// 叶岗 = decision-point student（我方建议/敌方预测 MCTS 叶估值）。均为 observed 口径。
static ADVISOR_CELL_NET: OnceLock<Mutex<Option<battle_ai::value_network::StateValueEvaluator>>> =
    OnceLock::new();
static ADVISOR_LEAF_NET: OnceLock<Mutex<Option<battle_ai::value_network::StateValueEvaluator>>> =
    OnceLock::new();

fn advisor_net_slot(
    slot: &'static OnceLock<Mutex<Option<battle_ai::value_network::StateValueEvaluator>>>,
) -> std::sync::MutexGuard<'static, Option<battle_ai::value_network::StateValueEvaluator>> {
    let m = slot.get_or_init(|| Mutex::new(None));
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

pub(crate) fn clone_advisor_cell_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    advisor_net_slot(&ADVISOR_CELL_NET).clone()
}

pub(crate) fn clone_advisor_leaf_net() -> Option<battle_ai::value_network::StateValueEvaluator> {
    advisor_net_slot(&ADVISOR_LEAF_NET).clone()
}

fn load_advisor_net_into(
    slot: &'static OnceLock<Mutex<Option<battle_ai::value_network::StateValueEvaluator>>>,
    path: &str,
) -> bool {
    let client = match battle_ai::value_network::TractValueNetClient::load_checked(
        path,
        battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
    ) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[advisor_net] 加载失败 {path}: {e}");
            return false;
        }
    };
    let ve = battle_ai::value_network::StateValueEvaluator::new(Box::new(client), None)
        .with_features_mode(battle_ai::value_network::ValueNetFeatureMode::Observed);
    *advisor_net_slot(slot) = Some(ve);
    true
}

/// 加载军师**格子岗** observed cell-net（ADR-179 A：post-action MC 回报语义，治换人虚高）。
/// 返回 true = 挂载成功；失败 = 覆盖层回退 rollout 格子。
#[uniffi::export]
pub fn advisor_cell_net_load(path: String) -> bool {
    load_advisor_net_into(&ADVISOR_CELL_NET, &path)
}

/// 卸载军师格子网。
#[uniffi::export]
pub fn advisor_cell_net_clear() -> bool {
    *advisor_net_slot(&ADVISOR_CELL_NET) = None;
    true
}

/// 军师格子网是否已挂载。
#[uniffi::export]
pub fn advisor_cell_net_loaded() -> bool {
    advisor_net_slot(&ADVISOR_CELL_NET).is_some()
}

/// 加载军师**叶岗** observed student（ADR-179 B：decision-point 语义，治随机 rollout
/// 换人 artifact）。返回 true = 挂载成功；失败 = 搜索回退随机 rollout 叶。
#[uniffi::export]
pub fn advisor_leaf_net_load(path: String) -> bool {
    load_advisor_net_into(&ADVISOR_LEAF_NET, &path)
}

/// 卸载军师叶网。
#[uniffi::export]
pub fn advisor_leaf_net_clear() -> bool {
    *advisor_net_slot(&ADVISOR_LEAF_NET) = None;
    true
}

/// 军师叶网是否已挂载。
#[uniffi::export]
pub fn advisor_leaf_net_loaded() -> bool {
    advisor_net_slot(&ADVISOR_LEAF_NET).is_some()
}

// ══════════════════════════════════════════════
//  FFI Wrapper 类型（ADR-047 O-1：字段单点定义于 boundary-common，宏实例化）
// ══════════════════════════════════════════════
//
// damage_core 的类型无法直接添加 #[derive(uniffi::Record)]，且 UniFFI 宏无法跨
// crate 复用（Kotlin 绑定命名空间必须保持在本 crate），故由 boundary-common 的
// def_*_binding! 宏在本 crate 内实例化绑定结构：字段表与 core/DTO 互转为单点
// 定义，结构名 / 字段名 / 文档注释与既有 Kotlin 绑定逐字节一致（AD-4.1）。

boundary_common::def_six_stats_binding!(
    /// FFI 可传输的精灵实际属性。
    #[derive(uniffi::Record)]
    pub struct FfiPetStats <=> PetStatsDto, damage_core::PetStats;
);

/// FFI 可传输的技能分类枚举。
#[derive(uniffi::Enum)]
pub enum FfiSkillCategory {
    Physical,
    Magical,
}

boundary_common::def_six_stats_binding!(
    /// FFI 可传输的种族值。
    #[derive(uniffi::Record)]
    pub struct FfiPetBaseStats <=> PetBaseStatsDto, damage_core::PetBaseStats;
);

boundary_common::def_six_stats_binding!(
    /// FFI 可传输的个体值。
    #[derive(uniffi::Record)]
    pub struct FfiIndividualValues <=> IndividualValuesDto, damage_core::IndividualValues;
);

/// FFI 可传输的技能信息。
#[derive(uniffi::Record)]
pub struct FfiSkill {
    pub name: String,
    pub base_power: i32,
    pub category: FfiSkillCategory,
}

/// FFI 可传输的取整模式枚举。
#[derive(uniffi::Enum)]
pub enum FfiRoundingMode {
    Normal,
    Floor,
    Ceil,
}

boundary_common::def_battle_context_binding!(
    /// FFI 可传输的战斗上下文。
    #[derive(uniffi::Record)]
    pub struct FfiBattleContext <=> FfiRoundingMode;
);

impl From<boundary_common::RoundingModeDto> for FfiRoundingMode {
    fn from(m: boundary_common::RoundingModeDto) -> Self {
        match m {
            boundary_common::RoundingModeDto::Normal => Self::Normal,
            boundary_common::RoundingModeDto::Floor => Self::Floor,
            boundary_common::RoundingModeDto::Ceil => Self::Ceil,
        }
    }
}

impl From<FfiRoundingMode> for boundary_common::RoundingModeDto {
    fn from(m: FfiRoundingMode) -> Self {
        match m {
            FfiRoundingMode::Normal => boundary_common::RoundingModeDto::Normal,
            FfiRoundingMode::Floor => boundary_common::RoundingModeDto::Floor,
            FfiRoundingMode::Ceil => boundary_common::RoundingModeDto::Ceil,
        }
    }
}

boundary_common::def_damage_breakdown_binding!(
    /// FFI 可传输的伤害分步结果。
    #[derive(uniffi::Record)]
    pub struct FfiDamageBreakdown;
);

boundary_common::def_damage_result_binding!(
    /// FFI 可传输的伤害结果。
    #[derive(uniffi::Record)]
    pub struct FfiDamageResult <=> FfiDamageBreakdown;
);

boundary_common::def_starfall_breakdown_binding!(
    /// FFI 可传输的星陨印记引爆分步结果（对齐 damage_core::StarfallMarkBreakdown）。
    #[derive(uniffi::Record)]
    pub struct FfiStarfallMarkBreakdown;
);

boundary_common::def_starfall_result_binding!(
    /// FFI 可传输的星陨印记引爆结果（对齐 damage_core::StarfallMarkResult）。
    #[derive(uniffi::Record)]
    pub struct FfiStarfallMarkResult <=> FfiStarfallMarkBreakdown;
);

// ── FFI ↔ damage_core 类型转换（宏生成部分见上；枚举 / Skill 为手写小类型） ──

impl From<damage_core::SkillCategory> for FfiSkillCategory {
    fn from(c: damage_core::SkillCategory) -> Self {
        match c {
            damage_core::SkillCategory::Physical => Self::Physical,
            damage_core::SkillCategory::Magical => Self::Magical,
        }
    }
}

impl From<FfiSkillCategory> for damage_core::SkillCategory {
    fn from(c: FfiSkillCategory) -> Self {
        match c {
            FfiSkillCategory::Physical => damage_core::SkillCategory::Physical,
            FfiSkillCategory::Magical => damage_core::SkillCategory::Magical,
        }
    }
}

impl From<damage_core::Skill> for FfiSkill {
    fn from(s: damage_core::Skill) -> Self {
        Self {
            name: s.name,
            base_power: s.base_power,
            category: s.category.into(),
        }
    }
}

impl From<FfiSkill> for damage_core::Skill {
    fn from(s: FfiSkill) -> Self {
        damage_core::Skill::new(&s.name, s.base_power, s.category.into())
    }
}

impl From<damage_core::RoundingMode> for FfiRoundingMode {
    fn from(m: damage_core::RoundingMode) -> Self {
        match m {
            damage_core::RoundingMode::Normal => Self::Normal,
            damage_core::RoundingMode::Floor => Self::Floor,
            damage_core::RoundingMode::Ceil => Self::Ceil,
        }
    }
}

impl From<FfiRoundingMode> for damage_core::RoundingMode {
    fn from(m: FfiRoundingMode) -> Self {
        match m {
            FfiRoundingMode::Normal => damage_core::RoundingMode::Normal,
            FfiRoundingMode::Floor => damage_core::RoundingMode::Floor,
            FfiRoundingMode::Ceil => damage_core::RoundingMode::Ceil,
        }
    }
}

// ══════════════════════════════════════════════
//  数据库初始化
// ══════════════════════════════════════════════

/// 队伍编辑建议（ADR-040）：委托 team_advisor::suggest_edit（EditProposal 确定性大脑）。
///
/// JSON 字符串契约（D5）：入参 = `AdvisorInput` JSON（members/candidates 属性摘要 +
/// exclude/rotate 排除集 + intent，属性名 = 引擎英文小写）；出参 = `EditProposal` JSON
/// （version/intent/basis/uncovered/ops）。纯本地计算、零 IO、零计费。
/// 输入解析失败 → 空 ops 降级提案（绝不 panic 跨界——UniFFI 跨界 panic 即 abort）。
#[uniffi::export]
fn suggest_team_edit_json(input_json: String) -> String {
    let degraded = || {
        serde_json::json!({
            "version": 1, "intent": "unknown",
            "basis": "输入解析失败", "uncovered": [], "ops": []
        })
        .to_string()
    };
    let parsed: team_advisor::AdvisorInput = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    serde_json::to_string(&team_advisor::suggest_edit(&parsed)).unwrap_or_else(|_| degraded())
}

/// 反制推荐（ADR-060 v1.4 M3/M4 · AD-6/AD-10）：委托 team_advisor::suggest_counter_pick
/// 四维打分（克热门/抗热门/六维端针对/补打击面），针对热门威胁精灵清单。
///
/// JSON 字符串契约（与 suggest_team_edit_json 同风格）：入参 = `CounterPickInput` JSON
/// （members 摘要 + offenders 威胁清单〔V0 curated / V1 usage / V2 usage×winrate，
/// source 字段即口径戳〕 + candidates 候选池 + exclude/top_n）；出参 = `CounterPickProposal`
/// JSON（分维得分 + 克制链理由 + beats）。纯本地计算、零 IO、零计费。
/// 输入解析失败 → 空候选降级提案（绝不 panic 跨界）。
#[uniffi::export]
fn derive_threats_json(input_json: String) -> String {
    /// 阵容感知威胁推导（ADR-060 v2.0 · AD-11「综合」）：全图鉴池 × 我方阵容克制路径
    /// → Top-N 威胁（随阵容变化，废除固定清单主位）。解析失败 → 空数组降级。
    let parsed: team_advisor::DeriveThreatsInput = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => return "[]".to_string(),
    };
    serde_json::to_string(&team_advisor::derive_threats(&parsed)).unwrap_or_else(|_| "[]".to_string())
}

#[uniffi::export]
fn suggest_counter_pick_v2_json(input_json: String) -> String {
    /// 伤害实证反制推荐 v2（ADR-060 v2.0 · AD-12）：技能池配装 + damage_core 双向伤害
    /// 实证（确1/确2/接N发）→ Top-N（缺省 1）。解析失败 → 空候选降级提案。
    let degraded = || {
        serde_json::json!({ "version": 2, "basis": "输入解析失败", "candidates": [] })
            .to_string()
    };
    let parsed: team_advisor::CounterPickV2Input = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    serde_json::to_string(&team_advisor::suggest_counter_pick_v2(&parsed))
        .unwrap_or_else(|_| degraded())
}

#[uniffi::export]
fn suggest_counter_pick_json(input_json: String) -> String {
    let degraded = || {
        serde_json::json!({
            "version": 1, "basis": "输入解析失败", "offenders_source": "unknown", "candidates": []
        })
        .to_string()
    };
    let parsed: team_advisor::CounterPickInput = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    serde_json::to_string(&team_advisor::suggest_counter_pick(&parsed))
        .unwrap_or_else(|_| degraded())
}

/// 弱点 × 热门威胁交叉视图数据（ADR-060 AD-10 落地面 1，Android 端消费）。
///
/// 入参 JSON = `{ "members": [{defensive_types, attack_skill_types}],
/// "offenders": OffenderInput[] }`；出参 = `{ "cross": [{ offender, threatens:
/// [{typeLabel, multiplier}], beatenByLabels }] }`——threatens = 该威胁精灵攻击面对
/// 我方全队的最大克制倍率（>1 才列，按倍率降序）；beatenByLabels = 我方全队攻击面
/// 可 2x 克它的属性中文标签。与 wasm `threat_cross_view` 同一 Rust 实现（L1-016 单实现）。
/// 配队分析（ADR-368）：入参 = `LineupAnalysisInput` JSON，出参 = `LineupAnalysis` JSON。
///
/// 纯本地计算、零 IO、零计费；解析失败返回 `degraded:true` 的空报告（不 panic 跨界）。
#[uniffi::export]
fn lineup_analyze_json(input_json: String) -> String {
    let parsed: lineup_analysis::LineupAnalysisInput = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => {
            return serde_json::to_string(&lineup_analysis::degraded("输入解析失败", "unknown"))
                .unwrap_or_else(|_| "{\"degraded\":true}".to_string())
        }
    };
    let source = parsed.source.as_str().to_string();
    match serde_json::to_string(&lineup_analysis::analyze(&parsed)) {
        Ok(json) => json,
        Err(_) => serde_json::to_string(&lineup_analysis::degraded("输出序列化失败", &source))
            .unwrap_or_else(|_| "{\"degraded\":true}".to_string()),
    }
}

/// 单条 patch 的引擎复算（ADR-368 D3 / LLM 补充建议校验）。
#[uniffi::export]
fn lineup_evaluate_patch_json(input_json: String, patch_json: String) -> String {
    let degraded = || {
        serde_json::json!({
            "accepted": false, "improved": false, "reason": "输入解析失败"
        })
        .to_string()
    };
    let input: lineup_analysis::LineupAnalysisInput = match serde_json::from_str(&input_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    let patch: serde_json::Value = match serde_json::from_str(&patch_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    serde_json::to_string(&lineup_analysis::evaluate_patch(&input, &patch))
        .unwrap_or_else(|_| degraded())
}

#[uniffi::export]
fn threat_cross_view_json(members_json: String, offenders_json: String) -> String {
    #[derive(serde::Serialize)]
    struct ThreatEntry {
        #[serde(rename = "typeLabel")]
        type_label: String,
        multiplier: f64,
    }
    #[derive(serde::Serialize)]
    struct OffenderCross {
        offender: String,
        threatens: Vec<ThreatEntry>,
        #[serde(rename = "beatenByLabels")]
        beaten_by_labels: Vec<String>,
    }
    #[derive(serde::Serialize)]
    struct CrossView {
        cross: Vec<OffenderCross>,
    }
    let degraded = || serde_json::json!({ "cross": [] }).to_string();
    let members: Vec<team_advisor::MemberInput> = match serde_json::from_str(&members_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    let offenders: Vec<team_advisor::OffenderInput> = match serde_json::from_str(&offenders_json) {
        Ok(v) => v,
        Err(_) => return degraded(),
    };
    let chart = damage_core::type_chart::full_type_chart();
    let parse = |n: &str| {
        damage_core::element_type::ElementType::from_name(n.trim().to_lowercase().as_str())
    };
    let label =
        |et: damage_core::element_type::ElementType| et.label().to_string();

    let mut cross = Vec::with_capacity(offenders.len());
    for off in &offenders {
        let off_defs: Vec<_> = off.defensive_types.iter().filter_map(|n| parse(n)).collect();
        let off_atks: Vec<_> = off.attack_types.iter().filter_map(|n| parse(n)).collect();
        let mut per_type: std::collections::BTreeMap<String, f64> = std::collections::BTreeMap::new();
        for atk in &off_atks {
            let mut best = 1.0f64;
            for m in &members {
                let defs: Vec<_> = m.defensive_types.iter().filter_map(|n| parse(n)).collect();
                if defs.is_empty() {
                    continue;
                }
                best = best.max(chart.multiplier_against(*atk, &defs));
            }
            let e = per_type.entry(label(*atk)).or_insert(1.0);
            *e = e.max(best);
        }
        let mut threatens: Vec<ThreatEntry> = per_type
            .into_iter()
            .filter(|(_, m)| *m > 1.0)
            .map(|(k, m)| ThreatEntry { type_label: k, multiplier: m })
            .collect();
        threatens.sort_by(|a, b| {
            b.multiplier
                .partial_cmp(&a.multiplier)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut beaten: Vec<String> = Vec::new();
        for m in &members {
            for atk_name in &m.attack_skill_types {
                let Some(atk) = parse(atk_name) else { continue };
                if off_defs.is_empty() || chart.multiplier_against(atk, &off_defs) < 2.0 {
                    continue;
                }
                let l = label(atk);
                if !beaten.contains(&l) {
                    beaten.push(l);
                }
            }
        }
        cross.push(OffenderCross {
            offender: off.pet_name.clone(),
            threatens,
            beaten_by_labels: beaten,
        });
    }
    serde_json::to_string(&CrossView { cross }).unwrap_or_else(|_| degraded())
}

/// 引擎规则素材（总纲 §12 方案 E-2 · CORR-BATTLE-005）：效果词汇表 + 流程事实 +
/// 状态/天气表的 JSON 导出（客户端军师/分析消费，同一真相源）。
#[uniffi::export]
fn rule_facts_json() -> String {
    serde_json::to_string(&battle_core::rule_export::rule_facts())
        .unwrap_or_else(|_| "{\"vocabulary\":[],\"flow\":[],\"statuses\":[],\"weathers\":[]}".to_string())
}

/// 已实现特性名单（总纲 §12 方案 E-3 首期）：引擎特性注册表运行时枚举（零漂移）——
/// 客户端据此区分「描述有但引擎不生效」的空壳特性。
#[uniffi::export]
fn implemented_traits_json() -> String {
    serde_json::to_string(&battle_core::rule_export::implemented_trait_names())
        .unwrap_or_else(|_| "[]".to_string())
}

/// 初始化 SQLite 数据库连接。
///
/// [seed_data_path]：SQLite 数据库文件的绝对路径。
/// 必须在其他查询函数之前调用。测试中可多次调用以重新打开新复制的数据库文件。
#[uniffi::export]
fn init_database(seed_data_path: String) {
    let conn = rusqlite::Connection::open(&seed_data_path)
        .expect("Failed to open database");
    // 显式关闭外键检查：seed_rust.db 的 pet_form_skills 定义了 FK 约束，
    // 但 FFI 层的 update_skill_game_id 需要跨表原子修改 skills.id，
    // 外键检查会导致 UPDATE 被拒。数据完整性由应用层保证。
    conn.execute_batch("PRAGMA foreign_keys = OFF;").ok();
    // 启用 WAL 模式提升并发读取性能
    conn.execute_batch("PRAGMA journal_mode=WAL;").ok();
    // i18n 增量迁移（ADR-010）：assets 内旧种子库可能缺 _en 列，
    // 查询 SELECT _en 列会报 no such column → 打开即自愈补列。
    migrate_i18n_columns(&conn);
    // ADR-487 审计锚：迁移完成后按静态表逻辑内容哈希（跨重启稳定；不随迁移/WAL
    // 改文件字节漂移）。计算失败 ⇒ None（db_hash 显式留空或回退域版本，不伪造）。
    let seed_hash = seed_db_content_hash(&conn);
    *SEED_DB_HASH
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = seed_hash;
    // 首次调用：初始化 OnceLock；后续调用：替换 Option 内的连接。
    // 测试中 init_tmp_db() 会删除并重建数据库文件，
    // 旧连接的文件描述符指向已删除文件，必须替换为指向新文件的连接。
    let mutex = DB.get_or_init(|| Mutex::new(None));
    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(conn);
}

/// 增量列迁移：为若干表补缺列（列已存在则跳过，幂等）。
///
/// 背景：Android 端 seed_rust.db 直接由 assets 复制，不走 data-pipeline 的
/// schema 迁移（CREATE TABLE 只对新库生效）。旧库缺列 → FFI 查询
/// SELECT COALESCE(x, ...) 报 no such column。这里按需 ALTER TABLE。
///
/// 清单为 (表, 列名, DDL 类型片段) 三元组：
/// - `_en` 系列为 `TEXT DEFAULT ''`（ADR-010 i18n）
/// - 判定类整型列为 `INTEGER DEFAULT 0`（ADR-035）
fn migrate_i18n_columns(conn: &rusqlite::Connection) {
    // 与 data-pipeline/schema/mod.rs 保持一致
    let columns: &[(&str, &str, &str)] = &[
        ("pet_forms", "pet_name_en", "TEXT DEFAULT ''"),
        ("pet_forms", "form_name_en", "TEXT DEFAULT ''"),
        ("pet_forms", "trait_name_en", "TEXT DEFAULT ''"),
        ("pet_forms", "leader_trait_name_en", "TEXT DEFAULT ''"),
        ("pet_forms", "description_en", "TEXT DEFAULT ''"),
        ("skills", "name_en", "TEXT DEFAULT ''"),
        ("skills", "description_en", "TEXT DEFAULT ''"),
        ("traits", "name_en", "TEXT DEFAULT ''"),
        ("traits", "description_en", "TEXT DEFAULT ''"),
        ("resonance_magics", "name_en", "TEXT DEFAULT ''"),
        ("resonance_magics", "description_en", "TEXT DEFAULT ''"),
        ("term_glossaries", "term_en", "TEXT DEFAULT ''"),
        ("term_glossaries", "definition_en", "TEXT DEFAULT ''"),
        ("term_glossaries", "alias_en", "TEXT DEFAULT ''"),
        // 术语官方编号（2026-09-14）：正文标记 `<desc_id=N>` 按该列反查术语，
        // 旧 seed_rust.db 缺列 → 客户端所有名词点击均弹不出解释，此处补齐兜底。
        ("term_glossaries", "official_desc_id", "INTEGER"),
        // ADR-035（2026-08-31）：多效果容器特性判定列（旧 seed_rust.db 缺列兜底）
        ("traits", "is_effect_container", "INTEGER DEFAULT 0"),
        // 2026-11-02（实机/模拟器共同暴露）：`skills.self_cooldown`（技能自带冷却，面板回合数）
        // 已进 `query_all_skills` 的 SELECT（本文件 5589/6069/6388 三处），但随包
        // `assets/seed_data/seed_rust.db` 缺该列 ⇒ 初始化直接
        // `SqlInputError: no such column: self_cooldown`，`PetRepository` **静默回退 mock**，
        // 技能查名 / 学习面 / 特性解析整链失效（L1-019：不能静默降级）。
        // 与 schema 侧同名同义；幂等（存在即跳过）。
        ("skills", "self_cooldown", "INTEGER DEFAULT 0"),
    ];
    for (table, column, ddl_type) in columns {
        // 幂等：先查 PRAGMA table_info 确认列不存在，存在则跳过
        let exists: bool = conn
            .prepare(&format!("PRAGMA table_info({})", table))
            .ok()
            .and_then(|mut stmt| {
                let names = stmt
                    .query_map([], |row| row.get::<_, String>(1))
                    .ok()?
                    .filter_map(|r| r.ok())
                    .collect::<Vec<_>>();
                Some(names.iter().any(|n| n == column))
            })
            .unwrap_or(false);
        if !exists {
            let sql = format!(
                "ALTER TABLE {} ADD COLUMN {} {}",
                table, column, ddl_type
            );
            let _ = conn.execute_batch(&sql);
        }
    }
}

// ══════════════════════════════════════════════
//  伤害计算（委托 damage-core）
// ══════════════════════════════════════════════

/// 计算一次技能伤害。
///
/// 委托 damage_core::calculate_damage，返回完整的分步计算结果。
#[uniffi::export]
fn calculate_damage(
    attacker: FfiPetStats,
    defender: FfiPetStats,
    skill: FfiSkill,
    context: FfiBattleContext,
) -> FfiDamageResult {
    let result = damage_core::calculate_damage(
        &attacker.into(),
        &defender.into(),
        &skill.into(),
        &context.into(),
    );
    result.into()
}

/// 计算星陨印记引爆伤害（幻系二次伤害）。
///
/// 委托 damage_core::calculate_starfall_mark_explosion。
/// [trigger_category]：引爆触发类型（取攻击方更高攻击项）；
/// [attacker_level]：攻击方战斗内有效等级，用于等级系数 (0.45L+10)/41
/// （60 级 = 37/41；2026-11-14 CORR-BATTLE-072 前写死 0.9）；
/// 攻防增减比率须非负（0 表示无增减），[type_modifier] 为幻系克制倍率，
/// [damage_reduce] 为减伤比例（0.0~1.0，静态计算器传 0）。
#[uniffi::export]
fn calculate_starfall_mark_explosion(
    attacker: FfiPetStats,
    defender: FfiPetStats,
    trigger_category: FfiSkillCategory,
    stacks: i32,
    attacker_level: i32,
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    defense_increase_rate: f64,
    attack_decrease_rate: f64,
    type_modifier: f64,
    damage_reduce: f64,
) -> FfiStarfallMarkResult {
    let result = damage_core::calculate_starfall_mark_explosion(
        &attacker.into(),
        &defender.into(),
        trigger_category.into(),
        stacks,
        attacker_level,
        attack_increase_rate,
        defense_decrease_rate,
        defense_increase_rate,
        attack_decrease_rate,
        type_modifier,
        damage_reduce,
    );
    result.into()
}

/// 根据种族值、个体值、性格名计算实际六项属性。
///
/// [nature_name]：性格名，格式如 "胆小 速度+ 物攻-"。
/// null / 空字符串 / "无修正" 视为中性性格。
#[uniffi::export]
fn calculate_pet_stats(
    base_stats: FfiPetBaseStats,
    individual_values: FfiIndividualValues,
    nature_name: Option<String>,
) -> FfiPetStats {
    let nature = match nature_name {
        Some(ref name) => damage_core::parse_nature_modifier(Some(name.as_str())),
        None => damage_core::NatureModifier::neutral(),
    };
    damage_core::calculate_pet_stats(
        &base_stats.into(),
        &individual_values.into(),
        &nature,
        damage_core::RoundingMode::Normal,
    )
    .into()
}

/// 培养参数化属性计算（公式 v2，原始个体口径 0~10；与 wasm `calculate_pet_stats_at`
/// 同名同义契约）。
///
/// [raw_individual_values]：原始个体（游戏个体条真源域 {0,7,8,9,10}，内部按
/// ×(星级+1) 换算公式个体）；[level] 1~60；[breakthrough_stage] 0~5。
#[uniffi::export]
fn calculate_pet_stats_at(
    base_stats: FfiPetBaseStats,
    raw_individual_values: FfiIndividualValues,
    nature_name: Option<String>,
    level: i32,
    breakthrough_stage: i32,
) -> FfiPetStats {
    let nature = match nature_name {
        Some(ref name) => damage_core::parse_nature_modifier(Some(name.as_str())),
        None => damage_core::NatureModifier::neutral(),
    };
    damage_core::calculate_pet_stats_from_raw(
        &base_stats.into(),
        &raw_individual_values.into(),
        &nature,
        damage_core::cultivation::Cultivation::new(level, breakthrough_stage),
        damage_core::RoundingMode::Normal,
    )
    .into()
}

/// 培养参数化属性计算（三自由度版：等级 + 星级 + 成长等级；与 wasm
/// `calculate_pet_stats_at_growth` 同名同义）。
///
/// [growth_level]：游戏内成长等级，默认 = 10×星级，可微调（如 4 星 +3 → 43）；
/// 成长值 = 成长等级 × 2（HP）/ × 1（其他）。
#[uniffi::export]
fn calculate_pet_stats_with_growth(
    base_stats: FfiPetBaseStats,
    raw_individual_values: FfiIndividualValues,
    nature_name: Option<String>,
    level: i32,
    breakthrough_stage: i32,
    growth_level: i32,
) -> FfiPetStats {
    let nature = match nature_name {
        Some(ref name) => damage_core::parse_nature_modifier(Some(name.as_str())),
        None => damage_core::NatureModifier::neutral(),
    };
    damage_core::calculate_pet_stats_from_raw(
        &base_stats.into(),
        &raw_individual_values.into(),
        &nature,
        damage_core::cultivation::Cultivation::with_growth_level(
            level,
            breakthrough_stage,
            growth_level,
        ),
        damage_core::RoundingMode::Normal,
    )
    .into()
}

/// 培养域规则常量（L1-018：目标端禁止硬编码；与 wasm `cultivation_rules` 同一真源）。
///
/// 返回 JSON：`{pvp_level, max_breakthrough_stage, max_growth_level, growth_level_per_stage,
/// pvp_standard_stage, raw_iv_values, raw_iv_max,
/// stage_requirements: [{stage, min_grow_times}…],
/// growth_per_stage: {hp, other}, pvp_effective_iv_candidates}`。
///
/// 注：星级与等级完全解耦，`stage_requirements` **不含等级字段**（1 级也能升到最高星）。
#[uniffi::export]
fn cultivation_rules_json() -> String {
    use damage_core::cultivation::{
        BREAKTHROUGH_STAGE_REQUIREMENTS, GROWTH_PER_STAGE, MAX_BREAKTHROUGH_STAGE,
        MAX_GROWTH_LEVEL, PVP_EFFECTIVE_IV_CANDIDATES, PVP_LEVEL, PVP_STANDARD_STAGE, RAW_IV_MAX,
        RAW_IV_VALUES,
    };
    let stage_requirements: Vec<serde_json::Value> = BREAKTHROUGH_STAGE_REQUIREMENTS
        .iter()
        .map(|&(stage, min_grow_times)| {
            serde_json::json!({
                "stage": stage,
                "min_grow_times": min_grow_times,
            })
        })
        .collect();
    serde_json::json!({
        "pvp_level": PVP_LEVEL,
        "max_breakthrough_stage": MAX_BREAKTHROUGH_STAGE,
        "max_growth_level": MAX_GROWTH_LEVEL,
        "growth_level_per_stage": GROWTH_PER_STAGE,
        "pvp_standard_stage": PVP_STANDARD_STAGE,
        "raw_iv_values": RAW_IV_VALUES,
        "raw_iv_max": RAW_IV_MAX,
        "stage_requirements": stage_requirements,
        "growth_per_stage": { "hp": 20, "other": 10 },
        "pvp_effective_iv_candidates": PVP_EFFECTIVE_IV_CANDIDATES,
    })
    .to_string()
}

/// 公式个体 → 原始个体**纯查表反查**（ADR-351 P2 B4 双源仲裁批 · 装配侧映射；
/// damage-core `cultivation::raw_iv_from_effective` 同名真源直转）。
///
/// 用途：B4 配置推断行显示恒**原始档 {0,7,8,9,10}**（ADR-327 + 2026-11-17 用户
/// 裁定），而装配侧两源输入都是公式档——①广场 `iv_values`（0-60 内部计算值，见
/// `PetForm.TeamSlot.ivHp` 契约）；② stat_reverse 反解产出（恒钉 5 星 = 原始×6，
/// 5 星 PVP 域 [0,42,48,54,60]）——入 `PanelInput` 前先经本函数映射回原始档。
/// **值域外（如 25/31 等非法档位）⇒ `None`：调用方必须丢弃留痕**（该维按未解出
/// 处理），禁止就近取整/外推（L1-019：近似值不得以「看起来正确」形态流入下游）。
/// 倍率 ≥1 且原始档互异 ⇒ 域内反查唯一，无歧义。
#[uniffi::export]
fn raw_iv_from_effective(effective: i32, stage: i32) -> Option<i32> {
    damage_core::cultivation::raw_iv_from_effective(effective, stage)
}

/// PVE 野怪性格推算（公式 v2 · 专业版计算器消费；与 wasm `infer_wild_nature`
/// 同一逻辑真源 damage_core::pve_nature_inference）。
///
/// [input_json]：`{wild_base: {hp,attack,magic_attack,defense,magic_defense,speed},
/// wild_level, wild_hp_multiplier（奇遇 1.5，缺省 1.0）, observations: [{kind: "our_skill_damage"|"wild_skill_damage"|
/// "speed_ordering"|"wild_hp_total"|"wild_hp_percent", …}]}`（字段与 wasm
/// PveInferenceInputDto 一致；wild_hp_percent = {our_damage_cumulative,
/// remaining_percent}，整数百分比×累计伤害，2026-11-05 新增，Android 待 B11 消费）。
/// 返回 JSON：`{verdicts: [{nature: {increased, decreased}, compatible,
/// excluded_by, per_stat_raw_ivs}], observation_diagnostics, unconstrained_stats}`。
#[uniffi::export]
fn infer_wild_nature(input_json: String) -> String {
    let Ok(parsed) = serde_json::from_str::<boundary_common::PveInferenceInputDto>(&input_json)
    else {
        return serde_json::json!({
            "error": "bad input json",
        })
        .to_string();
    };
    let output = damage_core::pve_nature_inference::infer_wild_nature(&parsed.into());
    serde_json::to_string(&boundary_common::PveInferenceOutputDto::from(output))
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// 奇遇壳子性格推算（ADR-310/311；与 wasm `infer_shell_nature` 同一逻辑真源
/// `damage_core::shell_inference`）。
///
/// [input_json]：`{wild_base: {hp,attack,magic_attack,defense,magic_defense,speed},
/// final_base?（缺省=wild_base）, wild_level, shell_kind（常规/污染/奇异/异色/破盒）,
/// observations: [{kind: "our_skill_damage"|"wild_skill_damage"|"wild_hp_total"|
/// "wild_hp_percent", …}]}`（观测形状与 wasm `PveInferenceInputDto` 一致）。
///
/// 返回 JSON：`{verdicts: [{nature, compatible, excluded_by}], observation_diagnostics,
/// unconstrained_stats, unsupported, input_error, consistent_observation_count}`。
///
/// 与普通野怪路径的差异：**没有 `per_stat_raw_ivs`**（壳子无个体）、
/// **不吃 `wild_hp_multiplier`**（生命由 `shell_kind` 决定）、
/// 🔴 **不含任何预测伤害**（避免预测值冒充实测）。
#[uniffi::export]
fn infer_shell_nature(input_json: String) -> String {
    let Ok(parsed) = serde_json::from_str::<boundary_common::ShellInferenceInputDto>(&input_json)
    else {
        return serde_json::json!({
            "error": "bad input json",
        })
        .to_string();
    };
    let output = damage_core::shell_inference::infer_shell_nature(&parsed.into());
    serde_json::to_string(&boundary_common::ShellInferenceOutputDto::from(output))
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// PVE 验证规划器（B11 / ADR-195 前置，2026-11-02；与 wasm `plan_nature_verification`
/// **同名同义**——Android 消费端对齐 Web 时 FFI 缺该导出是 B11 的唯一前置阻塞）。
///
/// 用户 2026-10-26 口径：先选目标性格 + 野怪，再推荐我方验证精灵。
///
/// [input_json]：`NatureVerificationInputDto`（`wild_base` / `wild_level` / `target_nature`
/// / `candidates[]`；候选 = 形态种族值 + 等级/星级/成长等级 + 性格 + 原始个体 + 攻击技能），
/// 字段与 wasm 完全一致（`boundary_common` 共享 DTO，L1-012 / L1-016）。
/// 返回 JSON：`NatureVerificationOutputDto`（`wild_ranges[]` 野怪六维三方向区间 +
/// `recommendations[]` 候选推荐排序〔已按 score 降序〕，含速度判定窗口、伤害/生命可达值
/// 集合、无法预先规划的攻击维标记）。解析失败 → `{"error":"bad input json"}`。
#[uniffi::export]
fn plan_nature_verification(input_json: String) -> String {
    let Ok(parsed) =
        serde_json::from_str::<boundary_common::NatureVerificationInputDto>(&input_json)
    else {
        return serde_json::json!({
            "error": "bad input json",
        })
        .to_string();
    };
    let output = damage_core::pve_nature_inference::plan_nature_verification(&parsed.into());
    serde_json::to_string(&boundary_common::NatureVerificationOutputDto::from(output))
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// 特性速度加成预览（引擎侧单点表；速度线排行工具消费，与 wasm 同名同义契约）。
///
/// [trait_name]：特性名（中文）；未知特性 → `[]`。
/// 返回 JSON 数组：`[{trait_name, kind: "flat"|"multiplier", stacks,
/// flat_value?, multiplier?, description}]`（字段与 wasm `trait_speed_bonus_preview`
/// 完全一致；数值真源 = `battle_core::abilities::trait_speed_preview`，禁止客户端另建静态表）。
#[uniffi::export]
fn trait_speed_bonus_preview(trait_name: String) -> String {
    serde_json::to_string(
        &battle_core::abilities::trait_speed_preview::trait_speed_bonus_preview(&trait_name),
    )
    .unwrap_or_else(|_| "[]".to_string())
}

/// ★ ADR-423 P0.5：**薄预估**（不依赖引擎会话的只读伤害估算；与 wasm
/// `battle_quick_damage` 同名同义契约）。
///
/// 输入 = 攻/防有效六维（含能力等级）+ 技能威力/系别/分类/段数；输出 =
/// `{ok,damage,totalDamage,hpPercent,assumptions}`。**只读展示**：禁止回灌引擎/军师/合法动作。
#[uniffi::export]
fn quick_damage(json: String) -> String {
    boundary_common::quick_estimate::estimate_json(&json)
}

/// 特性威力加成查询（ADR-315：计算器/对位分析的特性威力单一真相源，
/// 与 wasm `trait_power_preview` 同名同义契约）。
///
/// [request_json]：`battle_core::abilities::trait_power_query::TraitPowerQuery`
/// 的 camelCase JSON（`traitName` 必填，其余按特性补齐上下文）。
/// 返回 `TraitPowerResult` JSON：`{traitName, known, determinate, missing[],
/// powerPercent, powerPercentDelta, fixedPower}`。
///
/// **消费契约**：`determinate=false` 表示上下文不足无法判定，此时三通道恒 0——
/// 禁止把这种 0 当成「特性不生效」（L1-019），必须转手动填写或提示补充条件。
#[uniffi::export]
fn trait_power_preview(request_json: String) -> String {
    let parsed = serde_json::from_str::<
        battle_core::abilities::trait_power_query::TraitPowerQuery,
    >(&request_json);
    let Ok(query) = parsed else {
        return r#"{"error":"invalid_input"}"#.to_string();
    };
    let result =
        battle_core::abilities::trait_power_query::query_trait_power(&query);
    serde_json::to_string(&result)
        .unwrap_or_else(|_| r#"{"error":"serialize failed"}"#.to_string())
}

/// 获取完整属性克制表（JSON 格式）。
///
/// 通过 public API 遍历所有属性组合构建 JSON，避免访问私有字段。
/// 返回格式：{ "attack_type": { "defend_type": "Weak|Resist|Normal" } }
#[uniffi::export]
fn get_full_type_chart() -> String {
    use damage_core::ElementType;
    use damage_core::TypeEffectiveness;

    let chart = damage_core::type_chart::full_type_chart();
    let mut map = serde_json::Map::new();

    for attack_type in ElementType::all() {
        let attack_name = format!("{attack_type:?}").to_lowercase();
        let mut inner = serde_json::Map::new();

        for defend_type in ElementType::all() {
            let defend_name = format!("{defend_type:?}").to_lowercase();
            let effect = chart.effectiveness_of(*attack_type, *defend_type);
            let effect_str = match effect {
                TypeEffectiveness::Weak => "Weak",
                TypeEffectiveness::Resist => "Resist",
                TypeEffectiveness::Normal => "Normal",
            };
            inner.insert(defend_name, serde_json::Value::String(effect_str.to_string()));
        }

        map.insert(attack_name, serde_json::Value::Object(inner));
    }

    serde_json::Value::Object(map).to_string()
}

/// 查询单个攻击属性对单个防守属性的克制倍率。
///
/// [attack_type] / [defend_type]：属性英文名（如 "fire"、"grass"）。
/// 返回克制倍率（2.0 = 克制，0.5 = 抵抗，1.0 = 普通）。
#[uniffi::export]
fn get_type_effectiveness(attack_type: String, defend_type: String) -> f64 {
    let attack = parse_element_type(&attack_type);
    let defend = parse_element_type(&defend_type);

    match (attack, defend) {
        (Some(a), Some(d)) => {
            let chart = damage_core::type_chart::full_type_chart();
            let effect = chart.effectiveness_of(a, d);
            match effect {
                damage_core::TypeEffectiveness::Weak => 2.0,
                damage_core::TypeEffectiveness::Resist => 0.5,
                damage_core::TypeEffectiveness::Normal => 1.0,
            }
        }
        _ => 1.0, // 未知属性默认普通
    }
}

// 属性克制解析器 / parse_element_type：单点实现移至 boundary_common::parse
// （根部 use 导入；原 ffi 本地副本删除——wasm 侧同名实现与本侧存在 to_lowercase
// 漂移，收敛后全端统一本侧超集语义，L1-016 / L2-011）。
// starter 分析的 fn 指针注入消费点同步改指共享 type_multiplier。

// ══════════════════════════════════════════════
//  AI 军师：简化快照 JSON → battle_core 最小状态 → MCTS（battle-ai）
// ══════════════════════════════════════════════
//
// ADR-047 O-1：原 ai_bridge 模块（快照 DTO + 组装 + 动作/档位工具）整体上移至
// boundary_common::snapshot（根部 `use ... as ai_bridge` 保持调用点路径不变）。
// 快照 DTO 为 ffi/wasm 两方言的**字段超集**（serde default 兜底，两端口径解析
// 结果逐字段不变）；组装逻辑单点实现（L1-018 能量规则派生只此一处）。
// 本地 build_mcts_agent 一并上移至 boundary_common::agent。

// ══════════════════════════════════════════════
//  对战 AI（委托 battle-ai）
// ══════════════════════════════════════════════

// ══════════════════════════════════════════════
//  对战 AI（委托 battle-ai）
// ══════════════════════════════════════════════

// build_mcts_agent：单点实现移至 boundary_common::agent（根部 use 导入，
// 原 ffi 本地副本删除）。

/// 搜索当前状态下的最佳动作。
///
/// [state_json]：简化战斗快照 JSON（见 [ai_bridge] 模块），由调用方（Kotlin）
/// 从真实种子数据组装；Rust 内组装 battle_core 最小 [BattleState] 后跑真实
/// MCTS（[MctsAgent::search]）。
/// [side_idx]：己方索引（0 或 1）。
/// [ai_grade]：AI 等级（"Free" / "Standard" / "Elite"，决定算力预算）。
///
/// 返回 BattleAction 的 JSON 序列化（`use_skill` / `switch_pet` / `resonance_only` / `wait`），
/// 无合法动作或无状态时返回 null。
#[uniffi::export]
fn search_best_action(state_json: String, side_idx: u8, ai_grade: String) -> Option<String> {
    let snap = serde_json::from_str::<ai_bridge::SnapBattle>(state_json.as_str()).ok()?;
    let state = ai_bridge::build_state(&snap);
    let mut agent = build_mcts_agent(ai_grade.as_str());
    let action = agent.search(&state, usize::from(side_idx.min(1)))?;
    Some(ai_bridge::battle_action_to_json(&action, true).to_string())
}

/// 搜索当前状态下的 Top-N 动作（含统计），供「军师推荐 Top-3」类 UI 使用。
///
/// 与 [search_best_action] 同快照/同算力，内部改用 [MctsAgent::search_with_stats]
/// 拿到根节点各动作的 visits 与 total_reward，按访问次数降序（与单动作选型
/// 「最稳健 = 访问最多」一致）取前 [top_n]。
///
/// 返回 JSON：
/// ```json
/// {"entries": [{"action": {"type": "use_skill", "skill_index": 0, "use_resonance": false},
///               "visits": 120, "average_reward": 0.82,
///               "probability": 0.31}]}
/// ```
/// `probability` = 该动作访问次数 / 总访问次数（非胜率，仅指示搜索分配权重）。
/// 无合法动作或无状态时返回 null。
#[uniffi::export]
fn search_best_actions_top_n(
    state_json: String,
    side_idx: u8,
    ai_grade: String,
    top_n: u32,
) -> Option<String> {
    let snap = serde_json::from_str::<ai_bridge::SnapBattle>(state_json.as_str()).ok()?;
    let state = ai_bridge::build_state(&snap);
    let mut agent = build_mcts_agent(ai_grade.as_str());
    let stats = agent.search_with_stats(&state, usize::from(side_idx.min(1)))?;

    let mut items: Vec<(&battle_core::models::battle_action::BattleAction, &battle_ai::ActionStats)> =
        stats.iter().collect();
    // 访问次数降序（主），平均奖励降序（次）——与 search()「访问最多最稳健」同口径。
    items.sort_by(|a, b| {
        b.1.visits
            .cmp(&a.1.visits)
            .then_with(|| {
                let ar = a.1.total_reward / a.1.visits as f64;
                let br = b.1.total_reward / b.1.visits as f64;
                br.partial_cmp(&ar).unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let total_visits: u64 = stats.values().map(|s| u64::from(s.visits)).sum();
    let entries: Vec<serde_json::Value> = items
        .iter()
        .take(top_n.max(1) as usize)
        .map(|(action, s)| {
            serde_json::json!({
                "action": ai_bridge::battle_action_to_json(action, true),
                "visits": s.visits,
                "average_reward": s.total_reward / s.visits as f64,
                "probability": if total_visits > 0 {
                    s.visits as f64 / total_visits as f64
                } else {
                    0.0
                },
            })
        })
        .collect();
    serde_json::to_string(&serde_json::json!({ "entries": entries })).ok()
}

// ══════════════════════════════════════════════
//  本地对战全流程（Rust 会话模式）
// ══════════════════════════════════════════════
//
// 承接 Android Battle 页：Rust 侧持有 BattleState 会话（battle-core 引擎），
// Kotlin 提交玩家动作 JSON → Rust 用 MCTS 生成 AI 动作 → execute_turn 执行整回合
//
// → 返回回合结果 JSON（状态快照 + 日志 + 胜负）。状态不跨层全量同步，
// 与 battle-server 裁判循环（execute_pre_action → 动作 → execute_turn）同构。
//
// 单会话：同一时间仅一局（OnceLock 保存），next 调用覆盖上一局。

/// 显式会话句柄（**ADR-329 1b-2**）的 crate 级出口：闸 1 引擎比对
/// 与后续平台接入都从这里取，避免调用方知道它住在私有子模块里。
pub use battle_session::FfiBattleSessionHandle;

mod battle_session {
    use battle_core::abilities::TraitRegistry;
    use battle_core::engine::battle_engine::BattleEngine;
    use battle_core::engine::faint_handler::FaintHandler;
    use battle_core::models::battle_action::BattleAction;
    use battle_core::models::battle_event::BattleEvent;
    use battle_core::models::battle_state::{BattleState, TurnPhase};
    use battle_core::models::skill_choice::SkillChoice;
    use std::sync::{Mutex, OnceLock};
    use base64::Engine;
    // ADR-047 O-1：兜底动作 / 暂停等待判定单点实现（原本地副本删除，与 WASM 侧逐字一致）。
    use boundary_common::snapshot::{generate_fallback_action, paused_awaiting_input};

    /// 曝光账更新（ADR-139/179）：**execute_turn 前**调用（捕获施放时在场宠槽）。
    /// 语义同 self-play `TurnRecorder::mark_revealed`：技能一经施放即公开；幂等。
    ///
    /// ADR-487：同时把「携带面原槽位且非变形」的公开施放写入 `observed_skill_slots`
    /// （号位保留，供信念快照 `ObservedVisibility` 构建；守卫单点在 boundary-common）。
    pub(crate) fn mark_action_reveals(
        sess: &mut SessionState,
        a0: &BattleAction,
        a1: &BattleAction,
    ) {
        let slot0 = sess.state.sides[0].current_idx;
        let slot1 = sess.state.sides[1].current_idx;
        let mut observed: Vec<(usize, usize, usize, String)> = Vec::new();
        for (side, slot, action) in [(0usize, slot0, a0), (1usize, slot1, a1)] {
            if let BattleAction::UseSkill { skill_index, .. } = action {
                if let Some((face, name)) = boundary_common::advisor::observed_cast_record(
                    &sess.state,
                    side,
                    slot,
                    *skill_index,
                ) {
                    observed.push((side, slot, face, name));
                }
            }
        }
        if let BattleAction::UseSkill { skill_index, .. } = a0 {
            if slot0 < 9 && *skill_index < 4 {
                sess.reveals[0][slot0][*skill_index] = true;
            }
        }
        if let BattleAction::UseSkill { skill_index, .. } = a1 {
            if slot1 < 9 && *skill_index < 4 {
                sess.reveals[1][slot1][*skill_index] = true;
            }
        }
        for (side, slot, face, name) in observed {
            sess.observed_skill_slots[side]
                .entry(slot)
                .or_default()
                .insert(face, name);
        }
    }

    /// 一局对战的会话状态。
    pub struct SessionState {
        pub state: BattleState,
        pub engine: BattleEngine,
        /// 规则注册表（特性 / 数值规则单一真相源，L1-018）：开局构建一次、整场复用
        /// （L1-015）。对局中补槽 [upsert_side_pet] 用它派生新精灵的初始能量 /
        /// 能量上限 / 初始生命百分比，与开局初始化完全同源。
        pub registry: TraitRegistry,
        pub ai_grade: String,
        /// 已积累的回合结果日志（跨回合保留，供 UI 全程展示）。
        pub battle_log: Vec<String>,
        /// 暂停-恢复：触发暂停的回合动作（side 0，原始动作）。
        ///
        /// 回合内暂停（2.1~2.5 阶段）恢复时复用，避免重新生成/重复决策
        /// （AI 动作由 MCTS 决策，重新生成可能不同）。
        pub pending_action0: Option<BattleAction>,
        /// 暂停-恢复：触发暂停的回合动作（side 1，AI 动作或 step_both 手动动作）。
        pub pending_action1: Option<BattleAction>,
        /// 已执行过回合前准备（execute_pre_action）的回合号。
        ///
        /// 用于防止"preTurn 阵亡暂停恢复后，玩家提交正式动作时重复执行
        /// execute_pre_action"（同回合 preAction 只跑一次）。
        pub last_preaction_turn: i32,
        /// 观测口径曝光账（ADR-139/179）：`[侧][宠槽][技能槽]`——本回合实际施放的
        /// 技能置位（语义同 self-play `TurnRecorder::mark_revealed`）。军师 observed
        /// 网 `set_reveal` 快照来源；新对局随会话重建归零。
        pub reveals: [[[bool; 4]; 9]; 2],
        /// ADR-487：公开施放观测账（与 wasm 同名同义；`[侧] → 宠槽 → 号位 → 技能名`）。
        /// 只记携带面原槽位且非本回合变形的施放（`observed_cast_face_index` 守卫）；
        /// 信念快照 `ObservedVisibility.enemy_revealed_skill_slots` 由此构建。
        pub observed_skill_slots: [std::collections::BTreeMap<usize, std::collections::BTreeMap<usize, String>>; 2],
        /// ADR-474 D1：决策点修订号跟踪器（同纪元内观测序状态修订计数；身份层变化
        /// 归零）。会话锁独占访问，`RefCell` 供只读入口在 `&SessionState` 上观测推进；
        /// 新局自动复位。
        pub decision_revision: std::cell::RefCell<battle_ai::decision_revision::DecisionRevisionTracker>,
        /// 对手行为建模库（P0-6 · AC-02）：对局内每回合 record 玩家真实动作，
        /// AI 搜索时按档位用 MixedOpponentSampler 采样（Standard 0.7 / Elite 0.85）。
        /// Free 档不采样建模（AiConfig.use_opponent_model=false），但 record 仍累积
        ///（供后续对局冷启动数据）。对局结束经 take 导出由 Kotlin 持久化。
        pub experience: battle_ai::ExperienceDB,
        /// 敌方（side 1）战术风格倾向模型（P0-8 · AC-06）：每回合敌方实际动作后
        /// observe（贝叶斯 5 风格后验），`session_advice` 军师「博弈倾向」区块读取。
        /// 对齐 Flutter MctsBattleAdvisor.recordEnemyAction 的会话内状态。
        pub enemy_model: battle_ai::EnemyModel,
        /// 敌方精灵配置变体（2026-09-03 · 悬浮助手伤害范围）：pet_idx → 候选六维集合。
        ///
        /// 敌方真实个体值/性格未知，Kotlin 侧由「广场匹配配置 ± 个体值极值」推导出
        /// 若干套六维变体传入；`preview_skill_damages_v2` 对每个变体分别演算伤害，
        /// 聚合出最可能值 / 最小 / 最大。新对局 `start` 时清空。
        pub enemy_variants: std::collections::HashMap<usize, Vec<EnemyVariantStats>>,
        /// 敌方配置信念（ADR-097 P2，wasm 同名同义镜像）：按（side, 槽位）逐精灵
        /// 维护观测序贯收窄的解集。随会话创建而空、随会话结束而弃（新局自动复位）；
        /// `preview_skill_damages_v2` 的 min/max 在信念存在时消费其两极（P3 D4）。
        pub enemy_beliefs: std::collections::HashMap<(usize, usize), EnemyBelief>,
        /// ADR-459 P2-1：技能回合态（冷却/蓄力）真值覆盖表；随会话创建而空。
        pub skill_runtime_truth: battle_core::protocol_apply::RuntimeTruthTable,
        /// ADR-588（军师敌方能力等级增益注入）：敌方能力等级净层数暂存账本。
        /// 协议真值注入时敌方能力等级**不写** `sess.state`（防双计红线），暂存于此；
        /// 仅军师搜索前在 state **克隆**上种子（`seed_enemy_stat_stages`）。
        /// 随会话创建而空，新局自动复位。
        pub enemy_stat_stages: battle_core::calibration::EnemyStatStageLedger,
    }

    /// 单精灵敌方配置信念（ADR-097 P2 · D3 序贯收窄；wasm 同名同义镜像）。
    ///
    /// - `solutions = None` ⇒ 尚无有效观测；`Some(空)` 不会出现（矛盾时保留旧解）。
    /// - 矛盾 ⇒ **保留上一非空信念** + 计数留痕（L1-019：禁静默清空/兜底）。
    #[derive(Default)]
    pub struct EnemyBelief {
        pub solutions: Option<Vec<damage_core::stat_reverse::NatureSolution>>,
        pub applied: u32,
        pub contradictions: u32,
        pub rejected: u32,
        pub last_reason: String,
        /// ADR-401 批A：乘区证据账本（矛盾观测的 obs/模型 比值；**不参与属性解**，
        /// 与 wasm 同名同义单点实现 `damage_core::damage_reverse::MultiplierEvidence`）。
        pub multiplier_evidence: damage_core::damage_reverse::MultiplierEvidence,
        /// ADR-445 D5：不可比观测分原因计数 + 等级门影子计数（与 wasm 同名同义）。
        pub not_comparable_by_reason: std::collections::BTreeMap<&'static str, u32>,
        pub shadow_applied: u32,
        pub shadow_contradictions: u32,
        pub shadow_last_range: Option<(i32, i32)>,
        /// ADR-514 D2：预设 seed 来源标记（None=纯观测；Some=预设注入，留痕审计）。
        pub seed_source: Option<String>,
        /// ADR-514 D3：seed 与观测矛盾计数（≥2 弃置；弃置后保留作终局留痕，不参与逻辑）。
        pub seed_contradictions: u32,
    }

    impl SessionState {
        /// ADR-478 I2 / ADR-504：把会话观测到的敌方配置信念解集投影为六维候选约束
        /// （按槽，仅公开观测推导；只读、不改信念状态）。供信念快照收窄面板合法区间。
        pub fn observed_stat_candidates(
            &self,
            opp_side: usize,
        ) -> Vec<battle_ai::perception::belief::ObservedSlotStatCandidates> {
            battle_ai::perception::belief::observed_stat_candidates_from_solutions(
                opp_side,
                self.enemy_beliefs
                    .iter()
                    .map(|((side, slot), belief)| (*side, *slot, belief.solutions.as_deref())),
            )
        }
    }

    #[cfg(test)]
    pub(crate) fn observed_stat_candidates_for_test(
        opp_side: usize,
    ) -> Vec<battle_ai::perception::belief::ObservedSlotStatCandidates> {
        let guard = session().lock().unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .map(|sess| sess.observed_stat_candidates(opp_side))
            .unwrap_or_default()
    }

    /// 敌方精灵单套六维变体（配置不确定性枚举之一，非引擎规则值，L1-018）。
    ///
    /// 由 Kotlin 用 `calculate_pet_stats`（种族值 + 个体值 + 性格）算出的**最终六维**；
    /// 预览时整体替换敌方精灵的 `spec.stats`（防御端变体同时替换 `max_hp` 作为
    /// 血量百分比分母），与 `build_snapshot_json` 的六维入参契约一致。
    #[derive(Debug, Clone, serde::Deserialize)]
    pub struct EnemyVariantStats {
        #[serde(default)]
        pub hp: i32,
        #[serde(default)]
        pub attack: i32,
        #[serde(default)]
        pub magic_attack: i32,
        #[serde(default)]
        pub defense: i32,
        #[serde(default)]
        pub magic_defense: i32,
        #[serde(default)]
        pub speed: i32,
    }

    static SESSION: OnceLock<Mutex<Option<SessionState>>> = OnceLock::new();

    fn session() -> &'static Mutex<Option<SessionState>> {
        SESSION.get_or_init(|| Mutex::new(None))
    }

    /// 会话锁获取（毒化自动恢复，语义同 [db_conn] 的历史教训修复）：
    /// 某次锁内 panic 毒化 Mutex 后直接取回内部值继续，单次失败不再放大为
    /// 后续所有调用的 PoisonError。
    ///
    /// pub(crate)：`advisor_context` / `deep_decision_validate` 导出消费
    /// （ADR-071 FFI 能力层补齐，2026-10-04）。
    pub(crate) fn session_lock() -> std::sync::MutexGuard<'static, Option<SessionState>> {
        session().lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 组装引擎（注入真实克制表解析器：克制 2.0 / 抵抗 0.5 / 普通 1.0，
    /// 单点实现 = boundary_common::parse::type_multiplier）。
    ///
    /// 交互对战路径：FaintHandler.auto_switch = false（阵亡/脱离换人**暂停**
    /// 等待玩家选择，对齐 Flutter 只对玩家侧暂停的语义）。MCTS/服务端裁判
    /// 路径使用 BattleEngine::new 默认（auto_switch = true，自动换人）。
    fn build_engine() -> BattleEngine {
        let handler = FaintHandler {
            auto_switch: false,
            ..Default::default()
        };
        BattleEngine::new(None, Some(handler), crate::type_multiplier)
    }

    /// 动作 JSON 解析结果：正常回合动作 或 暂停恢复指令。
    pub enum ParsedAction {
        /// 正常回合动作（use_skill / switch_pet / resonance_only / wait）。
        Turn(BattleAction),
        /// 强制换人暂停恢复（`{"type":"complete_switch","pet_index":N}`）。
        CompleteSwitch(usize),
        /// 进化方向暂停恢复（`{"type":"choose_evolution","direction":N}`）。
        ChooseEvolution(usize),
        /// 夺目技能重选暂停恢复（`{"type":"rechoose_skill","side_idx":0|1,"skill_index":N}`，
        /// 对齐 WASM resolve_skill_reselect；skill_index 可指向额外技能 4~6）。
        RechooseSkill { side_idx: usize, skill_index: usize },
    }

    /// 动作 JSON → 回合动作或暂停恢复指令（与 `battle_action_to_json` 双向对称）。
    ///
    /// 暂停-恢复协议（2026-08-23）：新增 `complete_switch` / `choose_evolution`
    /// 两种**恢复指令**类型，仅在引擎处于暂停（pending choice=None）时合法，
    /// 由 [Self::step] / [Self::step_both] 开头检测后消费。
    pub fn action_from_json(v: &str) -> Option<ParsedAction> {
        let j = serde_json::from_str::<serde_json::Value>(v).ok()?;
        let action_type = j.get("type")?.as_str()?;
        match action_type {
            "use_skill" => Some(ParsedAction::Turn(BattleAction::UseSkill {
                skill_index: j.get("skill_index")?.as_u64()? as usize,
                use_resonance: j.get("use_resonance").and_then(|x| x.as_bool()).unwrap_or(false),
                // 明暗分支（E8）：`{"skill_choice":"light"|"dark"}`，缺省 Light（对齐 WASM action_from_json）。
                skill_choice: j
                    .get("skill_choice")
                    .and_then(|x| x.as_str())
                    .map(|s| SkillChoice::parse(s)),
            })),
            "switch_pet" => Some(ParsedAction::Turn(BattleAction::SwitchPet {
                pet_index: j.get("pet_index")?.as_u64()? as usize,
                use_resonance: j.get("use_resonance").and_then(|x| x.as_bool()).unwrap_or(false),
            })),
            "resonance_only" => Some(ParsedAction::Turn(BattleAction::ResonanceOnly)),
            // 等待（眩晕时的空动作）：`{"type":"wait"}`，无附加字段。
            "wait" => Some(ParsedAction::Turn(BattleAction::Wait)),
            "complete_switch" => Some(ParsedAction::CompleteSwitch(
                j.get("pet_index")?.as_u64()? as usize,
            )),
            "choose_evolution" => Some(ParsedAction::ChooseEvolution(
                j.get("direction")?.as_u64()? as usize,
            )),
            "rechoose_skill" => Some(ParsedAction::RechooseSkill {
                side_idx: j.get("side_idx")?.as_u64()? as usize,
                skill_index: j.get("skill_index")?.as_u64()? as usize,
            }),
            _ => None,
        }
    }

    /// 技能是否为「明暗分支选择」技能：单点实现移至 boundary_common::snapshot
    /// （模块内 re-export，与 WASM 侧实现逐字一致）。
    pub use boundary_common::snapshot::is_choice_skill;

    /// 技能明/暗分支描述（E8）。
    ///
    /// 返回 `[明分支描述, 暗分支描述]`（各可能为空）；非选择技能返回空数组。
    /// 供前端明暗选择弹窗展示（对齐 Flutter SkillEffect.getChoiceDescription）。
    pub fn choice_skill_descriptions(skill_name: &str) -> Vec<String> {
        // match 守卫持有临时注册表的借用（E0716：不能跨 let-else 借用临时值）。
        match battle_core::abilities::SkillEffectRegistry::default_registry().resolve(skill_name) {
            Some(effect) if effect.is_choice_skill() => vec![
                effect.get_choice_description(SkillChoice::Light).unwrap_or_default(),
                effect.get_choice_description(SkillChoice::Dark).unwrap_or_default(),
            ],
            _ => Vec::new(),
        }
    }

    /// 双方状态 → 描述快照 JSON（Kotlin 渲染用）。
    ///
    /// 富字段对齐（2026-08-24 · 战斗链路 P0 修复）：补全 WASM / battle-server 同款字段，
    /// 解决 Android 战斗页「有代码无数据」：
    /// - 状态效果/增益减益走 battle-server wire 契约（`status_effects[].status_type`、
    ///   `stat_buffs[].label/stacks/kind`，Kotlin 已按此解析）
    /// - 天气 / 主场 / 六维 / 特性 / 萌化 / 先制 / 印记 / 奉献 / 共鸣与 WASM 快照对齐
    ///
    /// 暂停-恢复协议（2026-08-23）：额外输出 `pending_switch` 与
    /// `pending_evolution_direction` 两个可选字段：
    /// - 无暂停 → null
    /// - 暂停中 → `{ side_idx, alive_indices, is_faint, choice: null }` /
    ///   `{ side_idx, pet_id, directions, choice: null }`（Kotlin 据此弹选择框）
    /// - 暂停已恢复（choice 已填）→ choice 输出实际值
    pub fn state_to_json(state: &BattleState) -> serde_json::Value {
        // ADR-078 P0 单源化：战斗状态视图 JSON 收敛至 boundary_common::state_json
        // （超集双发，两端现行键全保留；skill_overrides 数组形态分键为
        // skill_overrides_list）。本函数降级为薄壳委托，禁止再手写字段。
        boundary_common::state_json::state_to_json(state)
    }

    /// 开启新对局：快照 JSON → BattleState + 真实引擎。
    /// 构造一局会话（**ADR-329 1b-1**）：`SessionHandle` 与默认全局共用同一份构造。
    ///
    /// 不写全局、无 IO——调用方决定把结果存到哪里（默认全局 / 句柄）。
    /// 抽出来的目的：句柄 API（1b-2）必须复用它，否则又会出现「两份构造」。
    fn build_session(
        snap: &crate::ai_bridge::SnapBattle,
        ai_grade: &str,
    ) -> (SessionState, serde_json::Value) {
        // [L1-015] 规则注册表整场构建一次：建state 与后续补槽（upsert_side_pet）共用。
        let registry = TraitRegistry::default_registry();
        let mut state = crate::ai_bridge::build_state_with_registry(snap, &registry);
        let engine = build_engine();
        // 开局回合前传动（2026-11-11 用户口径：第 1 回合选技能前就应有传动阶段；
        // 首次 execute_pre_action 跳过两段传动防双传）。与 wasm build_session 同口径。
        engine.apply_opening_transmission(&mut state);
        let battle_log = Vec::new();
        let init_json = {
            let mut s = state_to_json(&state).as_object().cloned().unwrap_or_default();
            s.insert("log".to_string(), serde_json::Value::Array(battle_log.clone().into_iter().map(serde_json::Value::String).collect()));
            serde_json::Value::Object(s)
        };
        let session = SessionState {
            state,
            engine,
            registry,
            ai_grade: ai_grade.to_string(),
            battle_log,
            // 新对局：暂停字段默认 None（BattleState::default/new 已处理），
            // 暂存动作与 preAction 回合标记清空
            pending_action0: None,
            pending_action1: None,
            last_preaction_turn: 0,
            reveals: [[[false; 4]; 9]; 2],
            observed_skill_slots: Default::default(),
            decision_revision: std::cell::RefCell::new(
                battle_ai::decision_revision::DecisionRevisionTracker::new(),
            ),
            // P0-6 对手建模：新对局空库（Kotlin 对局前可先 load_experience 注入历史）
            experience: battle_ai::ExperienceDB::new(),
            // P0-8 军师博弈倾向：新对局重置敌方风格后验（均匀先验 0.2）
            enemy_model: battle_ai::EnemyModel::new(),
            // 敌方配置变体：新对局清空（由 Kotlin 开局后按匹配结果重新注入）
            enemy_variants: std::collections::HashMap::new(),
            // ADR-097 P2：信念随会话创建而空（新局自动复位）
            enemy_beliefs: std::collections::HashMap::new(),
            // ADR-459 P2-1：技能回合态覆盖表随会话创建而空
            skill_runtime_truth: Default::default(),
            // ADR-588：敌方能力等级暂存账本随会话创建而空（新局自动复位）
            enemy_stat_stages: Default::default(),
        };
        (session, init_json)
    }

    pub fn start(snap_json: &str, ai_grade: &str) -> Result<String, String> {
        let snap = serde_json::from_str::<crate::ai_bridge::SnapBattle>(snap_json)
            .map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
        let (session, init_json) = build_session(&snap, ai_grade);
        let mut guard = session_lock();
        *guard = Some(session);
        Ok(init_json.to_string())
    }

    /// 显式会话句柄（**ADR-329 1b-2**）：会话状态归调用方，不再依赖进程级全局。
    ///
    /// **为什么需要**：闸 1 要在线上采集仍在跑时回放语料 ⇒ 两个会话并存；
    /// 而 `session()` 是 `Mutex<Option<SessionState>>`，结构上只允许一个。
    /// 句柄把所有权交回调用方，平台状态容器（Service / Store）持有它。
    ///
    /// **当前边界**：Rust 侧对象 + 双句柄隔离单测；UniFFI 导出与平台接入在 1b-3。
    /// 构造复用 [`build_session`]，与默认全局**同一份**开局逻辑（不另写）。
    pub struct FfiBattleSessionHandle {
        inner: std::sync::Mutex<SessionState>,
    }

    impl FfiBattleSessionHandle {
        /// 以快照开局。
        pub fn create(snap_json: &str, ai_grade: &str) -> Result<Self, String> {
            let snap = serde_json::from_str::<crate::ai_bridge::SnapBattle>(snap_json)
                .map_err(|e| format!("Invalid snapshot JSON: {e}"))?;
            let (session, _init) = build_session(&snap, ai_grade);
            Ok(Self {
                inner: std::sync::Mutex::new(session),
            })
        }

        /// 应用一次协议真值（复用显式实现，**不碰全局**）。
        pub fn apply_protocol_truth(&self, json: &str) -> Option<String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            apply_protocol_truth_in(&mut guard, json)
        }

        /// 只读快照（与默认全局同口径：`finish_json`）。
        pub fn snapshot_json(&self) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            finish_json(&guard)
        }

        // ── ADR-329 1b-2：老导出同名方法（全部转调显式实现，不碰进程级全局）──
        // 命名 / 入参 / 返回与老导出一致；差异只有「会话从哪来」：`&self` 而非全局。
        // `end` 不提供句柄版：句柄持有会话所有权，「结束」= 释放句柄（drop）。

        /// 提交玩家动作，执行一回合（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn step(&self, player_action_json: &str) -> Result<String, String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            step_in(&mut guard, player_action_json)
        }

        /// 双方手动互搏一回合（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn step_both(
            &self,
            side0_action_json: &str,
            side1_action_json: &str,
        ) -> Result<String, String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            step_both_in(&mut guard, side0_action_json, side1_action_json)
        }

        /// 导入历史行为记录（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn load_experience(&self, records_json: &str) -> bool {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            load_experience_in(&mut guard, records_json)
        }

        /// 合并全局先验经验库（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn merge_experience_prior(&self, records_json: &str, decay_factor: f64) -> bool {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            merge_experience_prior_in(&mut guard, records_json, decay_factor)
        }

        /// 导出本局新增行为记录（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn export_experience(&self) -> String {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            export_experience_in(&mut guard)
        }

        /// 军师五区块建议（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn advice(&self) -> Option<String> {
            // 锁只在取快照期间持有：MCTS 期间同句柄的协议注入不被阻塞。
            let out = {
                let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                advisor_snapshot(&guard, true)
            };
            advice_from_snapshot(out)
        }

        /// 敌方动作价值表（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn enemy_action_values(&self) -> Option<String> {
            let out = {
                let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                advisor_snapshot(&guard, false)
            };
            enemy_action_values_from_snapshot(out)
        }

        /// 号位与传动面板（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn skill_board(&self, side_idx: usize, pet_idx: usize) -> Option<String> {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            skill_board_in(&guard, side_idx, pet_idx)
        }

        /// 阵亡/脱离补位候选（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn switch_options(&self) -> Option<String> {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            switch_options_in(&guard)
        }

        /// 312 维特征（base64）（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn encode_state_features(&self, side_idx: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            encode_state_features_in(&guard, side_idx)
        }

        /// 312 维特征（原始向量）（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn encode_state_features_raw(&self, side_idx: usize) -> Vec<f64> {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            encode_state_features_raw_in(&guard, side_idx)
        }

        /// 预计伤害预览（单值）（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn preview_skill_damages(&self) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_skill_damages_in(&guard)
        }

        /// 写入敌方配置变体（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn set_enemy_variants(&self, pet_idx: usize, variants_json: &str) -> bool {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            set_enemy_variants_in(&mut guard, pet_idx, variants_json)
        }

        /// 逐槽回写技能（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn replace_runtime_skill(
            &self,
            side_idx: usize,
            pet_idx: usize,
            slot_idx: usize,
            skill_json: &str,
        ) -> Option<String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            replace_runtime_skill_in(&mut guard, side_idx, pet_idx, slot_idx, skill_json)
        }

        /// 整面写入携带技能（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn set_carried_skills(
            &self,
            side_idx: usize,
            pet_idx: usize,
            skills_json: &str,
        ) -> Option<String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            set_carried_skills_in(&mut guard, side_idx, pet_idx, skills_json)
        }

        /// 对局中原位补槽（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn upsert_side_pet(
            &self,
            side_idx: usize,
            pet_idx: usize,
            pet_json: &str,
        ) -> Option<String> {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            upsert_side_pet_in(&mut guard, side_idx, pet_idx, pet_json)
        }

        /// 预计伤害预览 v2（范围）（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn preview_skill_damages_v2(&self, side_idx: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_skill_damages_v2_in(&guard, side_idx)
        }

        /// 替补入场预估（句柄版：不碰全局；ADR-383）。
        pub fn bench_entry_preview(
            &self,
            side_idx: usize,
            pet_idx: usize,
            assume_evolution: bool,
        ) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            bench_entry_preview_in(&guard, side_idx, pet_idx, assume_evolution)
        }

        /// 愿力冲击呈现视图（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn wish_strike_view(
            &self,
            side_idx: usize,
            confirmed: bool,
            inputs_json: &str,
        ) -> String {
            let parsed: serde_json::Value = match serde_json::from_str(inputs_json) {
                Ok(v) => v,
                // 载荷坏 = 显式失败（与老导出同文案），不伪造空视图。
                Err(_) => return r#"{"available":false,"reason":"invalid_input"}"#.to_string(),
            };
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            wish_strike_view_in(&guard, side_idx, confirmed, &parsed)
        }

        /// 敌方候选技能威胁排序（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn rank_enemy_skill_candidates(&self, side_idx: usize, candidates_json: &str) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            rank_enemy_skill_candidates_in(&guard, side_idx, candidates_json)
        }

        /// 假设技能三场景预览（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn preview_skill_variants(
            &self,
            attacker_side: usize,
            skill_json: &str,
            defense_candidates_json: &str,
        ) -> String {
            let Ok(skill_snap) = serde_json::from_str::<crate::ai_bridge::SnapSkill>(skill_json)
            else {
                return serde_json::json!({"ok": false, "reason": "invalid skill_json"})
                    .to_string();
            };
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            preview_skill_variants_in(&guard, attacker_side, skill_snap, defense_candidates_json)
        }

        /// 敌方配置信念观测事件（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn observe_enemy_event(&self, event_json: &str) -> String {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(event_json) else {
                return observe_result_json("rejected", "bad json", None);
            };
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            observe_enemy_event_in(&mut guard, &v)
        }

        /// 敌方配置信念摘要（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn enemy_belief_summary(&self, side_idx: usize, pet_slot: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            enemy_belief_summary_in(&guard, side_idx, pet_slot)
        }

        /// 速度线数据（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn speed_line(&self, side_idx: usize) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            speed_line_in(&guard, side_idx)
        }

        /// 撤回全部敌方配置信念（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn reset_enemy_beliefs(&self) -> bool {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            reset_enemy_beliefs_in(&mut guard)
        }

        /// 屏显单次伤害换算（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn resolve_displayed_damage(
            &self,
            side_idx: usize,
            skill_index: usize,
            displayed_single: i32,
        ) -> String {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            resolve_displayed_damage_in(&guard, side_idx, skill_index, displayed_single)
        }

        /// 基于会话当前状态搜索最佳动作（句柄版：不碰全局；ADR-329 1b-2）。
        pub fn search_current_state(&self, side_idx: usize, ai_grade: &str) -> Option<String> {
            // 锁只在取快照期间持有：MCTS 期间同句柄的协议注入不被阻塞。
            let out = {
                let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                search_snapshot(&guard, side_idx)
            };
            search_from_snapshot(out, side_idx, ai_grade)
        }
    }

    /// 提交玩家动作，执行一回合（AI 用 MCTS 决策），返回回合结果 JSON。
    ///
    /// 返回结构：`{ state: <state_to_json>, log: [..], finished: bool }`
    ///
    /// 暂停-恢复协议（2026-08-23，对齐 Flutter「只对玩家侧暂停」）：
    /// - 引擎处于暂停（玩家侧 pending choice=None）时，本次调用必须携带恢复指令
    ///   （`complete_switch` / `choose_evolution`）：
    ///   - 恢复指令 → 填 choice → 恢复执行（preTurn 暂停走 execute_pre_action，
    ///     回合内暂停走 execute_turn 复用暂存动作）→ 返回结果
    ///   - 普通回合动作 → **不推进回合**，返回当前状态（含 pending 字段）
    /// - AI（side 1）侧阵亡/进化暂停：驱动层自动填 choice（选第一只存活/方向 0）
    ///   继续，不打扰玩家
    pub fn step(player_action_json: &str) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        step_in(guard.as_mut().ok_or("No battle started")?, player_action_json)
    }

    /// [step] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn step_in(sess: &mut SessionState, player_action_json: &str) -> Result<String, String> {
        // 已分胜负则直接返回当前状态
        if sess.state.winner.is_some() {
            return Ok(finish_json(&sess));
        }

        // ── 暂停-恢复协议：玩家侧暂停中，本次调用必须是恢复指令 ──
        if player_pending(&sess.state) {
            let parsed = action_from_json(player_action_json).ok_or(
                "Invalid action JSON, expect type=use_skill/switch_pet/resonance_only/wait/complete_switch/choose_evolution/rechoose_skill",
            )?;
            match parsed {
                ParsedAction::CompleteSwitch(pet_index) => {
                    if let Some(req) = &mut sess.state.pending_switch {
                        // 校验：选择索引必须在可选列表内（防越界/选阵亡精灵）
                        if !req.alive_indices.contains(&pet_index) {
                            return Err(format!(
                                "complete_switch: pet_index={pet_index} 不在可选列表 {:?} 中",
                                req.alive_indices
                            ));
                        }
                        req.choice = Some(pet_index);
                    }
                }
                ParsedAction::ChooseEvolution(direction) => {
                    if let Some(req) = &mut sess.state.pending_evolution_direction {
                        req.choice = Some(direction);
                    }
                }
                ParsedAction::RechooseSkill { side_idx, skill_index } => {
                    // 夺目技能重选（玩家侧）：校验暂停方与传入 side 一致且为玩家侧
                    if side_idx != 0
                        || !sess.state.needs_skill_reselection
                        || !sess.state.sides[0].current_pet().has_granted_extra_skills()
                    {
                        return Err(format!("rechoose_skill: side_idx={side_idx} 非技能重选暂停方"));
                    }
                    reapply_skill_index(&mut sess.pending_action0, skill_index);
                    sess.state.needs_skill_reselection = false;
                    sess.state.phase_context.selected_skill_indices_this_turn[0] = Some(skill_index);
                }
                ParsedAction::Turn(_) => {
                    // 暂停中提交普通回合动作：不推进回合，返回当前状态（含 pending）
                    collect_logs(sess);
                    return Ok(finish_json(&sess));
                }
            }
            // 填好 choice 后恢复执行（可能再次暂停/分胜负，内部循环处理）
            resume_from_pause(sess)?;
            collect_logs(sess);
            return Ok(finish_json(&sess));
        }

        // ── 正常回合流程 ──
        // 0. 回合前准备（execute_pre_action）：同回合只执行一次
        //（preTurn 阵亡暂停恢复后，玩家提交正式动作时跳过，避免重复执行 1.5~1.9）
        if sess.state.turn != sess.last_preaction_turn {
            sess.last_preaction_turn = sess.state.turn;
            if crate::run_guarded_engine(|| sess.engine.execute_pre_action(&mut sess.state))? {
                return Ok(finish_json(&sess));
            }
            // 1.5 AI 侧暂停自动恢复；玩家侧暂停 → 返回等待玩家选择
            if !auto_resolve_ai_pending(sess)? {
                collect_logs(sess);
                return Ok(finish_json(&sess));
            }
        }

        // 2. 玩家动作（side 0）
        let parsed = action_from_json(player_action_json)
            .ok_or("Invalid player action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;
        let ParsedAction::Turn(player_action) = parsed else {
            return Err("当前无暂停，不接受 complete_switch/choose_evolution 动作".to_string());
        };

        // 共鸣魔法暂停请求（P1-4/BC-7 补齐单人路径，协议与 step_both 同名同义）：
        // 动作 JSON 顶层带 `"pause_after_resonance": true` 时，本回合 2.1 共鸣生效后
        // 暂停（current_turn_phase=SwitchPhase、标志保留在 state JSON），供 UI 分步
        // 展示愿力强化替换/首领化效果；玩家确认后提交不带该标志的动作即恢复
        //（引擎 is_phase_resuming 清标志从 SwitchPhase 续跑，跳过已执行的 2.1）。
        let pause_requested = serde_json::from_str::<serde_json::Value>(player_action_json)
            .ok()
            .and_then(|v| v.get("pause_after_resonance").and_then(|x| x.as_bool()))
            .unwrap_or(false);
        if pause_requested {
            sess.state.pause_after_resonance = true;
        }

        // 2.1 P0-6 对手建模：记录玩家真实动作（side 0，动作执行前状态上下文）。
        // 对齐 Flutter submitPlayerAction → recordPlayerAction(state, playerSideIdx, action)
        // 的时机（在 AI 决策与回合推进前记录；恢复指令不重复记录，避免噪声）。
        sess.experience.record(&sess.state, 0, &player_action);

        // 3. AI 动作（side 1）：MCTS 真实推理（search 内部深拷贝，不改动会话状态）。
        // P0-6 对手建模：Standard/Elite 档用 MixedOpponentSampler 采样玩家行为
        //（modelProbability 0.7/0.85，对齐 AiConfig），Free 档保持纯随机。
        let (time_ms, max_turns) = crate::ai_bridge::grade_config(sess.ai_grade.as_str());
        // 克制解析器单点实现（原内联闭包删除，语义逐字一致）。
        let type_resolver = |attack: &str, defend_types: &[String]| {
            crate::type_multiplier(attack, defend_types)
        };
        // wiki 先验转正（ADR-093 五批→2026-10-14 用户拍板默认开，对齐 wasm step）：
        // rollout 对手模型「数据不足」档 = wiki 携带率先验（玩家历史 → wiki 兜底；
        // Free = wiki，内嵌表缺失退化均匀）。先验进程级缓存，不随回合重复解析。
        let wiki_prior: Box<dyn battle_ai::OpponentSampler> =
            battle_ai::WikiPriorOpponentSampler::cached()
                .map(|s| Box::new(s) as Box<dyn battle_ai::OpponentSampler>)
                .unwrap_or_else(|| Box::new(battle_ai::RandomOpponentSampler));
        let sampler: Box<dyn battle_ai::OpponentSampler> = match sess.ai_grade.as_str() {
            "Standard" => Box::new(battle_ai::MixedOpponentSampler::with_fallback(
                sess.experience.clone(),
                0.7,
                wiki_prior.box_clone(),
            )),
            "Elite" => Box::new(battle_ai::MixedOpponentSampler::with_fallback(
                sess.experience.clone(),
                0.85,
                wiki_prior.box_clone(),
            )),
            _ => wiki_prior,
        };
        let mut agent = battle_ai::MctsAgent::new(
            sampler,
            None,
            time_ms,
            max_turns,
            type_resolver,
        );
        // ADR-179：AI 对手（side 1）挂价值网叶评估（对弈闸配对 p=0.0015，side1 边
        // p=0.0003）；无网 = 纯 rollout 叶（向后兼容）。玩家供建议路径不挂（红线）。
        if let Some(ev) = crate::clone_opponent_value_net() {
            agent = agent.with_value_evaluator(ev);
        }
        let ai_action = agent.search(&sess.state, 1).unwrap_or_else(|| {
            generate_fallback_action(&sess.state, 1)
        });

        // P0-8 军师博弈倾向：记录敌方（side 1）实际动作到 EnemyModel（贝叶斯后验更新）。
        // 时机 = AI 决策后、执行前（对齐 Flutter recordEnemyAction：每回合敌方动作后更新）；
        // 暂停恢复路径不重新决策 → 不重复记录（与 experience 的「恢复不重复」同语义）。
        // ADR-122 P2：同帧喂局内习惯统计（身份计数 + 残血分桶，口径③局内动态观测）。
        sess.enemy_model
            .observe_with_habit(ai_action.clone(), String::new(), &sess.state, 1);

        // 4. 执行整回合（玩家 side 0 → action0，AI side 1 → action1）。
        // 暂存动作供暂停-恢复复用（AI 动作由 MCTS 决策，恢复时不能重新生成）
        sess.pending_action0 = Some(player_action.clone());
        sess.pending_action1 = Some(ai_action.clone());
        let actions = [player_action, ai_action];
        mark_action_reveals(sess, &actions[0], &actions[1]);
        crate::run_guarded_engine(|| sess.engine.execute_turn(&mut sess.state, actions[0].clone(), actions[1].clone()))?;

        // 5. AI 侧暂停自动恢复；玩家侧暂停 → 返回等待玩家选择
        if !auto_resolve_ai_pending(sess)? {
            collect_logs(sess);
            return Ok(finish_json(&sess));
        }

        // 6. 收集本回合日志并返回
        collect_logs(sess);
        Ok(finish_json(&sess))
    }

    /// 双方手动互搏：提交双方动作并执行一回合（DebugBattle 左右互搏用）。
    ///
    /// 与 [step] 的区别：side 1 不再由 MCTS 自动决策，而是从 JSON 解析
    /// 手动动作（对齐 Flutter DebugBattlePage 双栏手动操作语义：用户在同一台
    /// 设备上替对战双方各选一次动作，点「执行回合」结算一次）。
    ///
    /// 暂停-恢复协议：**双方都保持暂停**（不自动解决任何一侧），
    /// 任一方的恢复指令（complete_switch / choose_evolution）填 choice 后恢复执行；
    /// 无恢复指令时返回当前状态（含 pending 字段）。
    pub fn step_both(side0_action_json: &str, side1_action_json: &str) -> Result<String, String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        step_both_in(
            guard.as_mut().ok_or("No battle started")?,
            side0_action_json,
            side1_action_json,
        )
    }

    /// [step_both] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn step_both_in(
        sess: &mut SessionState,
        side0_action_json: &str,
        side1_action_json: &str,
    ) -> Result<String, String> {
        // 已分胜负则直接返回当前状态
        if sess.state.winner.is_some() {
            return Ok(finish_json(&sess));
        }

        // ── 暂停-恢复协议：双方任意一侧暂停中，本次调用需携带恢复指令 ──
        let any_pending = {
            let ps = sess.state.pending_switch.as_ref();
            let pe = sess.state.pending_evolution_direction.as_ref();
            (ps.is_some() && ps.unwrap().choice.is_none())
                || (pe.is_some() && pe.unwrap().choice.is_none())
                || sess.state.needs_skill_reselection
        };
        if any_pending {
            let parsed0 = action_from_json(side0_action_json);
            let parsed1 = action_from_json(side1_action_json);
            // 两侧都解析失败或都不是恢复指令 → 不推进回合，返回当前状态
            let mut resumed = false;
            if let Some(p0) = parsed0 {
                match p0 {
                    ParsedAction::CompleteSwitch(pet_index) => {
                        if let Some(req) = &mut sess.state.pending_switch {
                            if req.side_idx == 0 && req.alive_indices.contains(&pet_index) {
                                req.choice = Some(pet_index);
                                resumed = true;
                            }
                        }
                    }
                    ParsedAction::ChooseEvolution(direction) => {
                        if let Some(req) = &mut sess.state.pending_evolution_direction {
                            if req.side_idx == 0 {
                                req.choice = Some(direction);
                                resumed = true;
                            }
                        }
                    }
                    ParsedAction::RechooseSkill { side_idx, skill_index } => {
                        // 夺目技能重选（side 0）：校验该侧当前确有重选暂停
                        if side_idx == 0
                            && sess.state.needs_skill_reselection
                            && sess.state.sides[0].current_pet().has_granted_extra_skills()
                        {
                            reapply_skill_index(&mut sess.pending_action0, skill_index);
                            sess.state.needs_skill_reselection = false;
                            sess.state.phase_context.selected_skill_indices_this_turn[0] =
                                Some(skill_index);
                            resumed = true;
                        }
                    }
                    ParsedAction::Turn(_) => {}
                }
            }
            if let Some(p1) = parsed1 {
                match p1 {
                    ParsedAction::CompleteSwitch(pet_index) => {
                        if let Some(req) = &mut sess.state.pending_switch {
                            if req.side_idx == 1 && req.alive_indices.contains(&pet_index) {
                                req.choice = Some(pet_index);
                                resumed = true;
                            }
                        }
                    }
                    ParsedAction::ChooseEvolution(direction) => {
                        if let Some(req) = &mut sess.state.pending_evolution_direction {
                            if req.side_idx == 1 {
                                req.choice = Some(direction);
                                resumed = true;
                            }
                        }
                    }
                    ParsedAction::RechooseSkill { side_idx, skill_index } => {
                        // 夺目技能重选（side 1）：校验该侧当前确有重选暂停
                        if side_idx == 1
                            && sess.state.needs_skill_reselection
                            && sess.state.sides[1].current_pet().has_granted_extra_skills()
                        {
                            reapply_skill_index(&mut sess.pending_action1, skill_index);
                            sess.state.needs_skill_reselection = false;
                            sess.state.phase_context.selected_skill_indices_this_turn[1] =
                                Some(skill_index);
                            resumed = true;
                        }
                    }
                    ParsedAction::Turn(_) => {}
                }
            }
            if !resumed {
                collect_logs(sess);
                return Ok(finish_json(&sess));
            }
            // 填好 choice 后恢复执行（互搏：双方都可能再次暂停，循环处理）
            resume_from_pause(sess)?;
            collect_logs(sess);
            return Ok(finish_json(&sess));
        }

        // ── 正常回合流程 ──
        // 0. 回合前准备（同回合只执行一次）
        if sess.state.turn != sess.last_preaction_turn {
            sess.last_preaction_turn = sess.state.turn;
            if crate::run_guarded_engine(|| sess.engine.execute_pre_action(&mut sess.state))? {
                return Ok(finish_json(&sess));
            }
            // 互搏：双方阵亡都暂停（不自动解决）
            if player_pending(&sess.state) {
                collect_logs(sess);
                return Ok(finish_json(&sess));
            }
        }

        // 1. 双方手动动作（side 0 / side 1 均从 JSON 解析，不做 AI 决策）
        let parsed0 = action_from_json(side0_action_json)
            .ok_or("Invalid side0 action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;
        let parsed1 = action_from_json(side1_action_json)
            .ok_or("Invalid side1 action JSON, expect type=use_skill/switch_pet/resonance_only/wait")?;
        let (ParsedAction::Turn(side0_action), ParsedAction::Turn(side1_action)) = (parsed0, parsed1)
        else {
            return Err("当前无暂停，不接受 complete_switch/choose_evolution 动作".to_string());
        };

        // 共鸣魔法暂停请求（对齐 Dart debug_battle_page 共鸣 toggle 确认后
        // 置 state.pauseAfterResonance=true 的语义）：动作 JSON 顶层带
        // `"pause_after_resonance": true` 时，本次执行回合若任一方实际使用共鸣
        // 魔法，引擎在 2.1 共鸣效果生效后暂停（current_turn_phase=SwitchPhase、
        // 返回非 finished 状态），供 UI 分步展示共鸣效果并让玩家重选本回合技能；
        // 玩家重选技能后再提交普通动作即恢复（引擎从 switchPhase 继续）。
        let pause_requested = [side0_action_json, side1_action_json].iter().any(|s| {
            serde_json::from_str::<serde_json::Value>(s)
                .ok()
                .and_then(|v| v.get("pause_after_resonance").and_then(|x| x.as_bool()))
                .unwrap_or(false)
        });
        if pause_requested {
            sess.state.pause_after_resonance = true;
        }

        // 2. 执行整回合（双方 action 原样传入；暂存供暂停-恢复复用）
        // P0-8：互搏手动模式同样把 side 1 动作喂给 EnemyModel（互搏军师「敌方预测/倾向」对 side 1）
        // ADR-122 P2：同帧喂局内习惯统计（身份计数 + 残血分桶）。
        sess.enemy_model
            .observe_with_habit(side1_action.clone(), String::new(), &sess.state, 1);
        sess.pending_action0 = Some(side0_action.clone());
        sess.pending_action1 = Some(side1_action.clone());
        mark_action_reveals(sess, &side0_action, &side1_action);
        crate::run_guarded_engine(|| sess.engine.execute_turn(&mut sess.state, side0_action, side1_action))?;

        // 3. 任一侧暂停 → 返回等待玩家选择（互搏不自动解决）
        //（含夺目技能重选：engine 在技能阶段前暂停并设置 needs_skill_reselection；
        //   含共鸣魔法暂停：current_turn_phase=SwitchPhase 且无 pending/重选标志）
        if player_pending(&sess.state)
            || (sess.state.pending_evolution_direction.is_some()
                && sess.state.pending_evolution_direction.as_ref().unwrap().choice.is_none())
            || sess.state.needs_skill_reselection
        {
            collect_logs(sess);
            return Ok(finish_json(&sess));
        }

        // 4. 收集本回合日志并返回
        collect_logs(sess);
        Ok(finish_json(&sess))
    }

    /// 玩家侧（side 0）是否处于暂停（强制换人 / 进化方向 / 夺目技能重选，choice=None）。
    fn player_pending(state: &BattleState) -> bool {
        if let Some(ps) = state.pending_switch.as_ref() {
            if ps.choice.is_none() && ps.side_idx == 0 {
                return true;
            }
        }
        if let Some(pe) = state.pending_evolution_direction.as_ref() {
            if pe.choice.is_none() && pe.side_idx == 0 {
                return true;
            }
        }
        // 夺目技能重选：玩家侧（side 0）当前出战精灵持有额外技能 → 暂停等待重选
        if state.needs_skill_reselection && state.sides[0].current_pet().has_granted_extra_skills() {
            return true;
        }
        false
    }

    /// 自动解决 AI（side 1）侧的暂停（阵亡换人 / 分支进化方向 / 夺目技能重选）。
    ///
    /// - AI 阵亡暂停 → 自动填 choice = 第一只存活替补，并恢复执行
    /// - AI 进化方向暂停 → 自动填 choice = 0
    /// - AI 夺目技能重选 → 自动确认当前已选技能索引（无则 0），不清除 extra_skills
    /// - 玩家侧（side 0）暂停 → 返回 false，调用方应返回状态等待玩家选择
    /// - 无暂停 → 返回 true
    ///
    /// 循环处理：一次恢复可能再次触发暂停（如恢复后后手方又阵亡）。
    fn auto_resolve_ai_pending(sess: &mut SessionState) -> Result<bool, String> {
        for _ in 0..6 {
            // 玩家侧暂停 → 停止（等待玩家）
            if player_pending(&sess.state) {
                return Ok(false);
            }
            let ai_switch_paused = sess.state.pending_switch.is_some()
                && sess.state.pending_switch.as_ref().unwrap().choice.is_none()
                && sess.state.pending_switch.as_ref().unwrap().side_idx == 1;
            // 2026-11-10（报错 61）：候选为空 = 「阵容未揭示」挂起，不是换人请求。
            // 旧实现直接取 `alive_indices[0]` 会越界 panic；且不得据此判负——保持挂起，
            // 由引擎在协议揭示后（execute_pre_action 恢复点）自动续推。
            if ai_switch_paused
                && sess
                    .state
                    .pending_switch
                    .as_ref()
                    .map(|r| r.alive_indices.is_empty())
                    .unwrap_or(false)
            {
                return Ok(false);
            }
            let ai_evo_paused = sess.state.pending_evolution_direction.is_some()
                && sess.state.pending_evolution_direction.as_ref().unwrap().choice.is_none()
                && sess.state.pending_evolution_direction.as_ref().unwrap().side_idx == 1;
            // AI 夺目技能重选：AI 侧当前出战精灵持有额外技能且引擎标记需重选
            let ai_reselect_paused = sess.state.needs_skill_reselection
                && sess.state.sides[0].current_pet().has_granted_extra_skills()
                && sess.state.sides[1].current_pet().has_granted_extra_skills();
            if !ai_switch_paused && !ai_evo_paused && !ai_reselect_paused {
                return Ok(true);
            }
            // AI 侧暂停：自动填 choice 并恢复执行
            if ai_switch_paused {
                let idx = sess.state.pending_switch.as_ref().unwrap().alive_indices[0];
                sess.state.pending_switch.as_mut().unwrap().choice = Some(idx);
            } else if ai_evo_paused {
                sess.state.pending_evolution_direction.as_mut().unwrap().choice = Some(0);
            } else {
                // AI 技能重选：保留当前 UseSkill 的技能索引（对齐 WASM 自动确认语义）
                let idx = sess
                    .pending_action1
                    .as_ref()
                    .and_then(|a| match a {
                        BattleAction::UseSkill { skill_index, .. } => Some(*skill_index),
                        _ => None,
                    })
                    .unwrap_or(0);
                sess.state.needs_skill_reselection = false;
                sess.state.phase_context.selected_skill_indices_this_turn[1] = Some(idx);
            }
            if sess.state.current_turn_phase == TurnPhase::PreTurn {
                // preTurn 阵亡暂停：execute_pre_action 恢复（isPreTurnResuming）
                crate::run_guarded_engine(|| sess.engine.execute_pre_action(&mut sess.state))?;
            } else {
                // 回合内暂停：execute_turn 恢复（复用暂存动作；clone 保留原动作，
                // 供恢复过程中再次暂停时继续复用）
                let a0 = sess
                    .pending_action0
                    .clone()
                    .unwrap_or(BattleAction::ResonanceOnly);
                let a1 = sess
                    .pending_action1
                    .clone()
                    .unwrap_or(BattleAction::ResonanceOnly);
                mark_action_reveals(sess, &a0, &a1);
                crate::run_guarded_engine(|| sess.engine.execute_turn(&mut sess.state, a0, a1))?;
            }
            collect_logs(sess);
            if sess.state.winner.is_some() {
                return Ok(true); // 已分胜负
            }
        }
        Ok(true)
    }

    /// 暂停恢复执行（choice 已填）。
    ///
    /// 根据 current_turn_phase 决定恢复路径：
    /// - PreTurn：调用 execute_pre_action（isPreTurnResuming 恢复模式）
    /// - 其他（Resonance/SwitchPhase/Skill/TurnEnd）：调用 execute_turn
    ///   （复用暂存动作，从 current_turn_phase 对应阶段继续）
    ///
    /// 恢复后循环处理：AI 侧暂停自动解决；玩家侧再次暂停则停止
    ///（返回时状态含新的 pending，等待玩家下一次恢复指令）。
    fn resume_from_pause(sess: &mut SessionState) -> Result<(), String> {
        for _ in 0..8 {
            // 已分胜负 → 完成
            if sess.state.winner.is_some() {
return Ok(());
            }
            if sess.state.current_turn_phase == TurnPhase::PreTurn {
                // preTurn 阵亡暂停恢复：execute_pre_action 完成换人并跳过 1.5~1.9。
                // 恢复过程不会再次暂停（skip_turn_start 路径无 process_faints），
                // 完成（或分胜负）后立即返回——本回合的正式动作由客户端在
                // 下一次 step() 提交（step 内 last_preaction_turn 守卫跳过
                // 重复的 execute_pre_action）。
                crate::run_guarded_engine(|| sess.engine.execute_pre_action(&mut sess.state))?;
                collect_logs(sess);
return Ok(());
            }
            // 回合内暂停恢复：execute_turn 复用暂存动作（clone 保留，
            // 供恢复过程中再次暂停时继续复用）
            let a0 = sess
                .pending_action0
                .clone()
                .unwrap_or(BattleAction::ResonanceOnly);
            let a1 = sess
                .pending_action1
                .clone()
                .unwrap_or(BattleAction::ResonanceOnly);
            mark_action_reveals(sess, &a0, &a1);
            crate::run_guarded_engine(|| sess.engine.execute_turn(&mut sess.state, a0, a1))?;
            collect_logs(sess);
            if sess.state.winner.is_some() {
return Ok(());
            }
            // 玩家侧再次暂停（恢复后可能又触发一次阵亡）→ 停止，等待下一次恢复指令
            if player_pending(&sess.state) {
return Ok(());
            }
            // AI 侧暂停 → 自动解决后继续循环
            if !auto_resolve_ai_pending(sess)? {
return Ok(());
            }
        }
        Ok(())
    }

    /// 收集引擎日志增量（引擎 log → 会话 battle_log）。
    fn collect_logs(sess: &mut SessionState) {
        let new_log = sess.state.log.clone();
        if new_log.len() > sess.battle_log.len() {
            sess.battle_log = new_log;
        }
    }

    /// 夺目技能重选恢复：将暂存动作（UseSkill）的技能索引替换为重选后的索引。
    ///
    /// 引擎技能重选暂停点位于技能阶段之前（execute_turn 步骤 2.2，不设置
    /// turn_resume_step），恢复时技能阶段 is_resume=false、从 actions 重新推导
    /// 技能行动——因此必须把新技能索引写回对应方的 UseSkill action。
    /// 非 UseSkill（换人/共鸣）或暂存动作缺失时保持原样（引擎对非法选择兜底）。
    fn reapply_skill_index(pending: &mut Option<BattleAction>, skill_index: usize) {
        if let Some(BattleAction::UseSkill { skill_index: idx, .. }) = pending.as_mut() {
            *idx = skill_index;
        }
    }

    /// 组装回合结果 JSON（状态 + 全量日志 + 结构化事件 + 是否结束）。
    ///
    /// P0-1（2026-09-02）：新增 `events` 数组（engine 结构化事件，含本回合
    /// PhaseStart 阶段头；Kotlin 据此渲染结构化回合报告，替代纯文本行着色）。
    /// 事件与 battle-server wire 契约同源命名（kind 为 snake_case 字符串）。
    fn finish_json(sess: &SessionState) -> String {
        let mut state = state_to_json(&sess.state);
        let obj = state.as_object_mut().expect("state object");
        obj.insert(
            "log".to_string(),
            serde_json::Value::Array(
                sess.battle_log.iter().cloned().map(serde_json::Value::String).collect(),
            ),
        );
        obj.insert(
            "events".to_string(),
            serde_json::Value::Array(
                sess.state
                    .events
                    .iter()
                    .enumerate()
                    .map(|(idx, e)| {
                        let mut v = battle_event_to_json(e);
                        if let Some(ph) = sess.state.event_phases.get(idx) {
                            v["phase"] = serde_json::Value::String(ph.clone());
                        }
                        v
                    })
                    .collect(),
            ),
        );
        obj.insert("finished".to_string(), serde_json::Value::Bool(sess.state.winner.is_some()));
        // P1-10 battle_turns 结构化：导出本回合双方实际执行动作（玩家=action0，AI/手动=action1）。
        // 数据源 = 会话暂存动作（execute_turn 前设置，暂停恢复回合复用 → 同一回合多次响应
        // 携带同动作，Kotlin 侧按 turn 变化采集防重）。无动作（start/终局等）不输出字段。
        if let Some(a0) = &sess.pending_action0 {
            obj.insert("action0".to_string(), crate::ai_bridge::battle_action_to_json(a0, true));
        }
        if let Some(a1) = &sess.pending_action1 {
            obj.insert("action1".to_string(), crate::ai_bridge::battle_action_to_json(a1, true));
        }
        state.to_string()
    }

    /// BattleEvent → JSON（委托 boundary_common 单点实现，与 wasm 同源；L2-011）。
    fn battle_event_to_json(e: &BattleEvent) -> serde_json::Value {
        boundary_common::snapshot::battle_event_to_json(e)
    }

    // generate_fallback_action：单点实现移至 boundary_common::snapshot（模块 use 导入）。

    /// 结束当前对局（清空会话）。
    ///
    /// **句柄模式（ADR-329 1b-2）下没有对应入口**：句柄持有会话所有权，
    /// 「结束」= 释放句柄（drop），不走本导出（本函数只清默认全局）。
    pub fn end() -> bool {
        let mut guard = session_lock();
        *guard = None;
        true
    }

    /// 对局开始前导入历史行为记录（P0-6 · AC-02，Kotlin 从本地持久化读出）。
    ///
    /// [records_json]：`[{context_key, action_key, timestamp}, ...]`（ExperienceDB
    /// 持久化契约）；为空串/空数组则仅重建空库。加载后每个 [step] 内继续累积
    /// 本局玩家动作，AI 按档位用 MixedOpponentSampler 采样。
    /// 无活动会话时静默忽略（返回 false）。
    pub fn load_experience(records_json: &str) -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        match guard.as_mut() {
            Some(sess) => load_experience_in(sess, records_json),
            None => false,
        }
    }

    /// [load_experience] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn load_experience_in(sess: &mut SessionState, records_json: &str) -> bool {
        sess.experience = battle_ai::ExperienceDB::new();
        if records_json.trim().is_empty() {
            return true;
        }
        let records: Vec<battle_ai::OpponentActionRecord> =
            match serde_json::from_str(records_json) {
                Ok(r) => r,
                Err(_) => return false,
            };
        sess.experience.load_records(&records);
        true
    }

    /// 合并全局先验经验库（P1-16 · BC-2，对齐参考端 ExperienceDB.mergeFrom(decayFactor: 0.3)）。
    ///
    /// [records_json]：全局聚合记录（同 [Self::load_experience] 契约，通常 = 本地全量
    /// 历史行为记录）；[decay_factor]：衰减权重（参考端冷启动口径 0.3，段位数据优先）。
    /// 在 [Self::load_experience]（段位/账号分组记录）之后调用：聚合计数按
    /// `round(count × decay_factor)` 并入当前会话库，实现「分组数据为主、全局先验兜底」。
    /// 无活动会话 / 解析失败返回 false（冷启动缺先验不阻塞对局）。
    pub fn merge_experience_prior(records_json: &str, decay_factor: f64) -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        match guard.as_mut() {
            Some(sess) => merge_experience_prior_in(sess, records_json, decay_factor),
            None => false,
        }
    }

    /// [merge_experience_prior] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn merge_experience_prior_in(
        sess: &mut SessionState,
        records_json: &str,
        decay_factor: f64,
    ) -> bool {
        if records_json.trim().is_empty() {
            return true;
        }
        let records: Vec<battle_ai::OpponentActionRecord> =
            match serde_json::from_str(records_json) {
                Ok(r) => r,
                Err(_) => return false,
            };
        let mut prior = battle_ai::ExperienceDB::new();
        prior.load_records(&records);
        sess.experience.merge_from(&prior, decay_factor);
        true
    }

    /// 对局结束导出本局新增行为记录（P0-6 · AC-02，Kotlin 对局结束落本地持久化）。
    ///
    /// 返回 `[{context_key, action_key, timestamp}, ...]` JSON；无活动会话或
    /// 无新增记录返回空串。注意：本方法消费记录（take_records 语义），应在
    /// [end] 前调用一次。
    pub fn export_experience() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        match guard.as_mut() {
            Some(sess) => export_experience_in(sess),
            None => String::new(),
        }
    }

    /// [export_experience] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn export_experience_in(sess: &mut SessionState) -> String {
        let records = sess.experience.take_records();
        if records.is_empty() {
            return String::new();
        }
        serde_json::to_string(&records).unwrap_or_default()
    }

    /// 生成当前会话的 AI 军师五区块建议（P0-8 · AC-06，对齐 Flutter
    /// `MctsBattleAdvisor.analyze`：局面总结 / 风险提示 / 我方建议(mixedStrategy
    /// 折叠) / 敌方预测 / 博弈倾向）。
    ///
    /// 数据源 = 会话当前 BattleState（全保真，P1-15 会话态语义，非外部快照重播种）
    /// + 会话内 EnemyModel 后验（每回合 step 已 observe 敌方动作）。
    /// 两次 MCTS 搜索预算按会话 ai_grade 折算（AC-07 grade_config 为 Android 基准；
    /// 参考端桌面 5s/3s 不适用移动端）：我方 = grade 全预算，敌方 = max(60ms, grade/4)。
    ///
    /// 返回 BattleAdviceOut JSON（字段 snake_case，见 battle_ai::BattleAdviceOut）；
    /// 无活动会话 / 已分胜负 → null（调用方仅在对局进行中请求）。
    pub fn advice() -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照 → 放锁计算」（1b-4 删除）。
        // **锁只在克隆期间持有**：MCTS 要跑数百毫秒，持锁会阻塞采集侧的协议注入
        // （ADR-298 会话下沉后，注入与建议共用同一会话）。
        let out = {
            let guard = session().lock().ok()?;
            advisor_snapshot(guard.as_ref()?, true)
        };
        advice_from_snapshot(out)
    }

    /// ADR-474 D1：在读取边界观测会话决策修订号（同纪元状态变化 +1，身份层变化归零；
    /// 重复读取幂等）。advice / LLM 上下文共用同一观测口径。
    pub(crate) fn observe_decision_revision(sess: &SessionState) -> u32 {
        sess.decision_revision.borrow_mut().observe(&sess.state)
    }

    /// 军师类只读入口的会话快照（克隆完即可放锁；MCTS / rollout 一律不在锁内跑）。
    struct AdvisorSnap {
        state: BattleState,
        enemy_model: battle_ai::EnemyModel,
        ai_grade: String,
        reveals: [[[bool; 4]; 9]; 2],
        /// ADR-487：信念多世界启用时的公开观测可见性（未启用为 None；快照期构建）。
        visibility: Option<battle_ai::perception::belief::ObservedVisibility>,
        /// ADR-504：会话观测到的敌方六维候选约束（仅信念模式启用时非空）。
        observed_stat_candidates: Vec<battle_ai::perception::belief::ObservedSlotStatCandidates>,
        /// ADR-474 D1：读取边界观测到的同纪元修订号（写入 setup / 快照 identity）。
        revision: u32,
    }

    /// 快照结果：`Done` = 已有结论（终局 `None` / 硬闸降级载荷），无需再计算。
    enum SnapshotOutcome<S> {
        Ready(S),
        Done(Option<String>),
    }

    /// 取军师快照（`gate_skill_face` = 是否走 ADR-263 技能面可信度硬闸）。
    fn advisor_snapshot(sess: &SessionState, gate_skill_face: bool) -> SnapshotOutcome<AdvisorSnap> {
        if sess.state.winner.is_some() {
            return SnapshotOutcome::Done(None);
        }
        if gate_skill_face {
            // ADR-263：技能面可信度硬闸（与 wasm 同源单点）——推测面（图鉴/使用率）
            // 不得进入决策；返回机读停发载荷而非 None（None 会被前端本地兜底接住）。
            if let Some(payload) =
                boundary_common::advisor::skill_face_uncalibrated_payload(&sess.state)
            {
                return SnapshotOutcome::Done(Some(payload));
            }
            // ADR-459 P2-1：技能回合态真值缺口逐决策点降级（不随回合号追平清除）。
            if let Some(payload) = boundary_common::advisor::state_incomplete_payload(
                &sess.state,
                &sess.skill_runtime_truth,
            ) {
                return SnapshotOutcome::Done(Some(payload));
            }
        }
        let revision = observe_decision_revision(sess);
        let belief_cfg = boundary_common::advisor::advisor_belief_host_config();
        let visibility = if belief_cfg.enabled {
            let empty = std::collections::BTreeMap::new();
            let slots = sess.observed_skill_slots.get(1).unwrap_or(&empty);
            Some(boundary_common::advisor::belief_visibility_from_observations(
                &sess.state,
                0,
                belief_cfg.visibility_policy,
                slots,
            ))
        } else {
            None
        };
        let observed_stat_candidates = if belief_cfg.enabled {
            sess.observed_stat_candidates(1)
        } else {
            Vec::new()
        };
        // ADR-588：交给军师/搜索的克隆先种子敌方能力等级（会话态 sess.state 保持恒空）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        SnapshotOutcome::Ready(AdvisorSnap {
            state,
            enemy_model: sess.enemy_model.clone(),
            ai_grade: sess.ai_grade.clone(),
            reveals: sess.reveals,
            visibility,
            observed_stat_candidates,
            revision,
        })
    }

    /// 由快照计算军师建议（不碰会话、不持锁）。
    fn advice_from_snapshot(out: SnapshotOutcome<AdvisorSnap>) -> Option<String> {
        let AdvisorSnap {
            state,
            enemy_model,
            ai_grade,
            reveals,
            visibility,
            observed_stat_candidates,
            revision,
        } = match out {
            SnapshotOutcome::Done(v) => return v,
            SnapshotOutcome::Ready(s) => s,
        };
        let (my_ms, max_turns) = crate::ai_bridge::grade_config(&ai_grade);
        let cfg = battle_ai::AdvisorTimeConfig {
            my_time_ms: my_ms,
            enemy_time_ms: (my_ms / 4).max(60),
            max_turns,
            // ADR-298 D5：Standard/Elite 挂启发式 rollout（Free 保持随机）。
            use_heuristic_rollout: crate::ai_bridge::grade_uses_heuristic_rollout(&ai_grade),
        };
        let mut advisor = battle_ai::BattleAdvisor::new(
            cfg,
            crate::type_multiplier,
            &enemy_model,
            0,
            1,
        );
        // ADR-179 A+B：格子岗（cell-net，治换人虚高）+ 叶岗（student，治随机 rollout
        // artifact）双挂，各 set_reveal 同一曝光快照；任一缺网 = 该岗回退旧行为。
        if let Some(ve) = crate::clone_advisor_cell_net() {
            ve.set_reveal(reveals);
            advisor = advisor
                .with_mixing(battle_ai::AdvisorMixingMode::NashValueNet)
                .with_value_evaluator(ve);
        }
        if let Some(ve) = crate::clone_advisor_leaf_net() {
            ve.set_reveal(reveals);
            advisor = advisor.with_leaf_evaluator(ve);
        }
        // ADR-487：信念多世界（宿主配置开启时；未启用 ⇒ belief=None 旧行为不变）。
        let belief_cfg = boundary_common::advisor::advisor_belief_host_config();
        let belief = if belief_cfg.enabled {
            let visibility = visibility.unwrap_or_else(|| {
                boundary_common::advisor::belief_visibility_from_state(
                    &state,
                    0,
                    belief_cfg.visibility_policy,
                )
            });
            boundary_common::advisor::advisor_belief_setup(
                &state,
                0,
                &enemy_model,
                visibility,
                &observed_stat_candidates,
                &belief_cfg,
                &crate::advisor_engine_rev(),
                revision,
                crate::seed_db_hash().as_deref(),
            )
        } else {
            None
        };
        let out = advisor.analyze_with_belief(&state, belief.as_ref());
        serde_json::to_string(&out).ok()
    }

    /// E4（ADR-206 D4 · B5 前置）：**敌方动作价值表**（双列同视角 = 我方胜率）。
    ///
    /// 与 wasm `battle_enemy_action_values` 同源（`BattleAdvisor::analyze_enemy_actions`
    /// → `boundary_common::advisor::enemy_action_values_json`，L1-016）。
    /// 每行 = 敌方一个合法动作：若它这么做、我方按最优应对回手时的我方胜率
    /// （升序，最危险在上）+ 我方最优应对动作。无活动会话 / 已分胜负 / 矩阵不可
    /// 构建 → null（调用方标「暂无价值估算」，**禁止**用我方动作表反推冒充）。
    pub fn enemy_action_values() -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照 → 放锁计算」（1b-4 删除）。
        // 锁只在克隆期间持有：建矩阵会跑 rollout，不可持锁（与 [advice] 同序）。
        let out = {
            let guard = session().lock().ok()?;
            advisor_snapshot(guard.as_ref()?, false)
        };
        enemy_action_values_from_snapshot(out)
    }

    /// 由快照计算敌方动作价值表（不碰会话、不持锁）。
    fn enemy_action_values_from_snapshot(out: SnapshotOutcome<AdvisorSnap>) -> Option<String> {
        let AdvisorSnap {
            state,
            enemy_model,
            ai_grade,
            reveals,
            visibility: _,
            observed_stat_candidates: _,
            revision: _,
        } = match out {
            SnapshotOutcome::Done(v) => return v,
            SnapshotOutcome::Ready(s) => s,
        };
        let (my_ms, max_turns) = crate::ai_bridge::grade_config(&ai_grade);
        let cfg = battle_ai::AdvisorTimeConfig {
            my_time_ms: my_ms,
            enemy_time_ms: (my_ms / 4).max(60),
            max_turns,
            // ADR-298 D5：Standard/Elite 挂启发式 rollout（Free 保持随机）。
            use_heuristic_rollout: crate::ai_bridge::grade_uses_heuristic_rollout(&ai_grade),
        };
        let mut advisor = battle_ai::BattleAdvisor::new(cfg, crate::type_multiplier, &enemy_model, 0, 1);
        if let Some(ve) = crate::clone_advisor_cell_net() {
            ve.set_reveal(reveals);
            advisor = advisor
                .with_mixing(battle_ai::AdvisorMixingMode::NashValueNet)
                .with_value_evaluator(ve);
        }
        if let Some(ve) = crate::clone_advisor_leaf_net() {
            ve.set_reveal(reveals);
            advisor = advisor.with_leaf_evaluator(ve);
        }
        boundary_common::advisor::enemy_action_values_json(&advisor, &state)
    }

    /// ADR-244 D2（P0 · Android 批）：**阵亡/脱离补位候选**——「换谁上」的建议数据源。
    ///
    /// 与 wasm `switch_options` 同名同义（L1-012 / L1-016；JSON 键逐个对齐，两端共用
    /// 同一份消费契约）。分工：`advice` 回答「本回合做什么」，本函数回答「阵亡之后上谁」。
    ///
    /// 候选 = 引擎 `pending_switch.alive_indices`（已排除阵亡/占位/当前出战，含随机精灵
    /// 持有者过滤）；估值 = 会话内已装载的价值网（叶岗优先、格子岗次之）对**补位后局面**
    /// 的 `evaluate_state`——**不跑 MCTS**（规划层是 P1），故 `note` 明示「补位后估值」，
    /// 禁止冒充全局胜率（L1-019）。
    ///
    /// 无价值网 ⇒ `winRate=null` 且 `source="unranked"`（只给 HP/速度等客观事实）。
    /// `None` = 无活动会话（与 [`enemy_action_values`] 同约定）。
    /// 号位与传动面板（与 wasm `battle_skill_board` 同名同义）。
    ///
    /// 实现单点 = `boundary_common::skill_board::skill_board`：此前该能力**只在
    /// wasm 边界实现**，Android 面板因此完全没有「号位/传动」这一块内容。
    /// 返回 `None` = 无会话 / 槽越界 / 该宠无技能（不造空面板）。
    pub fn skill_board(side_idx: usize, pet_idx: usize) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session().lock().ok()?;
        skill_board_in(guard.as_ref()?, side_idx, pet_idx)
    }

    /// **触发进化之力（首领化）**——默认全局会话版（用户 2026-11-11「确认即变形」）。
    ///
    /// 返回 `true` = 分支进化（已挂 `pending_evolution_direction`，需再选方向）；
    /// `false` = 已直接变形或失败（引擎日志已记）。逻辑单点 =
    /// `BattleEngine::activate_evolution_power`（与共鸣阶段同源）。
    pub fn activate_evolution_power(side_idx: usize) -> bool {
        let Ok(mut guard) = session().lock() else {
            return false;
        };
        let Some(sess) = guard.as_mut() else {
            return false;
        };
        let side = side_idx.min(1);
        sess.engine.activate_evolution_power(&mut sess.state, side)
    }

    /// [skill_board] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn skill_board_in(sess: &SessionState, side_idx: usize, pet_idx: usize) -> Option<String> {
        let view = boundary_common::skill_board::skill_board(
            &sess.state,
            &sess.engine,
            side_idx.min(1),
            pet_idx,
        )?;
        serde_json::to_string(&view).ok()
    }

    pub fn switch_options() -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session().lock().ok()?;
        switch_options_in(guard.as_ref()?)
    }

    /// [switch_options] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    ///
    /// 改造前本函数**二次取全局锁**（逐候选再取一次引擎做补位）；显式会话入参后
    /// 合并为一次借用：两次取锁之间只有克隆与估值器准备（无会话副作用），
    /// 合一不改变候选估值结果。
    fn switch_options_in(sess: &SessionState) -> Option<String> {
        let (state, reveals, dead_pet, alive) = {
            if sess.state.winner.is_some() {
                return Some(r#"{"available":false,"reason":"finished"}"#.to_string());
            }
            // 我方补位窗口：`pending_switch` 已设且未选择。
            let Some(req) = sess
                .state
                .pending_switch
                .as_ref()
                .filter(|r| r.choice.is_none() && r.side_idx == 0)
            else {
                return Some(r#"{"available":false,"reason":"no-pending-switch"}"#.to_string());
            };
            let dead_pet = sess
                .state
                .sides
                .get(0)
                .map(|s| s.current_pet().spec.name.clone())
                .unwrap_or_default();
            (sess.state.clone(), sess.reveals, dead_pet, req.alive_indices.clone())
        };
        // 逐候选克隆状态 + 估值（与 wasm 同序）：不再二次取锁（会话借用由调用方持有）。
        let evaluator = crate::clone_advisor_leaf_net().or_else(crate::clone_advisor_cell_net);
        if let Some(ev) = evaluator.as_ref() {
            ev.set_reveal(reveals);
        }
        let mut rows: Vec<serde_json::Value> = Vec::new();
        for idx in alive {
            let Some(pet) = state.sides.get(0).and_then(|s| s.pets.get(idx)) else {
                continue;
            };
            let name = pet.spec.name.clone();
            let hp_pct = if pet.max_hp > 0 {
                (pet.current_hp as f64 / pet.max_hp as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let speed = pet.spec.stats.speed;
            let faint = pet.fainted;
            let placeholder = pet.is_placeholder;
            // 逐候选：克隆状态 → 完成补位 → 估值（引擎真值，禁止前端复写规则）。
            // ADR-329 1b：改造前此处再取一次全局锁（会话在估值过程中消失 ⇒ 跳过该
            // 候选）；显式会话入参后会话必然存活整段调用，故直接复用引擎补位处理器
            //（与真实换人同一实现，不另写一份规则），候选集不会中途少项。
            let win_rate = if let Some(ev) = evaluator.as_ref() {
                let mut st = state.clone();
                sess.engine.faint_handler.complete_faint_switch(&mut st, 0, idx);
                Some(ev.evaluate_state(&st, 0))
            } else {
                None
            };
            rows.push(serde_json::json!({
                "pet": name,
                "petIndex": idx,
                "hpPct": (hp_pct * 1000.0).round() / 1000.0,
                "speed": speed,
                "fainted": faint,
                "placeholder": placeholder,
                "winRate": win_rate.map(|v| (v * 1000.0).round() / 1000.0),
            }));
        }
        // 排序：有估值按胜率降序；无估值按 HP% 降序（客观事实，不叫胜率）。
        if evaluator.is_some() {
            rows.sort_by(|a, b| {
                let av = a["winRate"].as_f64().unwrap_or(-1.0);
                let bv = b["winRate"].as_f64().unwrap_or(-1.0);
                bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
            });
        } else {
            rows.sort_by(|a, b| {
                let av = a["hpPct"].as_f64().unwrap_or(-1.0);
                let bv = b["hpPct"].as_f64().unwrap_or(-1.0);
                bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
            });
        }
        Some(
            serde_json::json!({
                "available": true,
                "side": "my",
                "deadPet": dead_pet,
                "source": if evaluator.is_some() { "value_net" } else { "unranked" },
                "note": "补位后估值（不含补位后的回合演化）",
                "candidates": rows,
            })
            .to_string(),
        )
    }

    /// 编码当前会话战斗状态为 312 维特征（ADR-027，state_snapshot）。
    ///
    /// [side_idx]：视角方索引（0/1，Android 本地对局玩家恒为 0），该方信息编码在前
    /// 121 维（对齐 Flutter/TFLite StateEncoder 契约）。返回 `base64(f64 LE 字节序,
    /// 312×8 字节)`，与训练侧 state_snapshot 解码格式完全一致（字节序封闭）。
    /// 无活动会话或非法 side_idx → 空串（调用方应仅在对局进行中调用）。
    pub fn encode_state_features(side_idx: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let Ok(guard) = session().lock() else {
            return String::new();
        };
        let Some(sess) = guard.as_ref() else {
            return String::new();
        };
        encode_state_features_in(sess, side_idx)
    }

    /// [encode_state_features] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn encode_state_features_in(sess: &SessionState, side_idx: usize) -> String {
        if side_idx > 1 {
            return String::new();
        }
        // v5 冻结口径（ADR-070 R2：悬浮助手观测契约未跨端升级前保持 312）
        let features = battle_ai::state_encoder::StateEncoder.encode_snapshot_v5(&sess.state, side_idx);
        let mut bytes = Vec::with_capacity(features.len() * 8);
        for v in features {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    }

    /// 当前会话状态的 312 维特征（原始 f64 向量）。
    ///
    /// [encode_state_features] 的非 base64 版本，供根级 `encode_battle_state`
    /// 导出复用；无活动会话或非法 side_idx → 空向量。
    pub fn encode_state_features_raw(side_idx: usize) -> Vec<f64> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let Ok(guard) = session().lock() else {
            return Vec::new();
        };
        let Some(sess) = guard.as_ref() else {
            return Vec::new();
        };
        encode_state_features_raw_in(sess, side_idx)
    }

    /// [encode_state_features_raw] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn encode_state_features_raw_in(sess: &SessionState, side_idx: usize) -> Vec<f64> {
        if side_idx > 1 {
            return Vec::new();
        }
        battle_ai::state_encoder::StateEncoder.encode_snapshot_v5(&sess.state, side_idx)
    }

    /// 预计伤害预览（自动悬浮助手核心 · 打通全链路）。
    ///
    /// 遍历视角方（我方）当前出战精灵的每个技能，依据敌方当前出战精灵计算预计伤害。
    /// **复用 [BattleEngine::calculate_skill_damage]**（真实伤害链路：`effective_stats`
    /// 实时属性 + damage-core 全量公式 + 注入克制表），保证预览与实际结算一致。
    ///
    /// 视角方：`state.home_side_idx`（未设置默认 0）。返回 JSON 数组字符串：
    /// `[{ "index", "name", "power", "type", "category", "damage", "hp_percent",
    ///   "is_choice_skill", "hit_count" }, ...]`（index 对应技能槽，状态/防御技能
    /// damage=0）。`damage`/`hp_percent` = **单次伤害 × 连击段数**（2026-10-11
    /// 统一口径，段数单一真相源 [battle_core::SkillPhaseResolver::derive_hit_count]，
    /// 非连击技能恒 1）。无活动会话 / 视角方未在局 / 当前出战索引越界 → `[]`。
    pub fn preview_skill_damages() -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let Ok(guard) = session().lock() else {
            return "[]".to_string();
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        preview_skill_damages_in(sess)
    }

    /// [preview_skill_damages] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn preview_skill_damages_in(sess: &SessionState) -> String {
        // ADR-588 §4：正向预览族不种子敌方能力等级（与 belief 反解同源公式，等级由
        // 显式 enemy_stages / TS 等级账承担；种子只覆盖搜索/矩阵族）。
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = state.home_side_idx.unwrap_or(0);
        let defender_side = state.opponent_index(attacker_side);
        // 双方当前出战精灵（越界/未开战 → 无预览）
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return "[]".to_string();
        };
        // ★ 2026-11-20（局26 实机实证：方舟死后引擎 current 仍指亡宠，预估/派生全用死宠算）：
        // 任一侧 current 不可战（阵亡/占位）⇒ 空预览（待换人窗口没有有意义的预估；
        // 与 wasm 同口径，L1-016/L2-010）。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return "[]".to_string();
        }
        // 条件被动加成查询（特性通道）：预览复用引擎 ability_hooks（对齐引擎主路径）
        let hooks = &engine.ability_hooks;
        let cond = |side_idx: usize, stat: &str| -> f64 {
            hooks.get_conditional_stat_bonus(state, side_idx, stat)
        };

        // 技能面 = 行动技能面（含共鸣「愿力强化」授予的愿力冲击；2026-10-31 与
        // `preview_skill_damages_v2` 同口径，L1-016 单点）。
        let skills = battle_core::engine::runtime_skills_for_side(state, attacker_side);
        let result: Vec<serde_json::Value> = skills
            .iter()
            .enumerate()
            .map(|(idx, skill)| {
                // 预计伤害：复用真实引擎公式。特性/技能覆写以当前场上状态为准
                //（power_percent_delta/incoming_damage_modifier 预览态设默认值，
                //  烙印/应对等回合内瞬时状态不影响开场/回合间预览）。
                let single = engine.calculate_skill_damage(
                    attacker,
                    defender,
                    skill,
                    attacker_side,
                    defender_side,
                    &cond,
                    0.0,                                  // power_percent_delta
                    hooks.get_power_modifier(state, attacker_side, skill), // trait_power_delta
                    None,                                 // type_modifier_override（走克制表）
                    1.0,                                  // incoming_damage_modifier（预览默认无减伤）
                    attacker.power_flat_delta(skill) + attacker.skill_power_delta(skill),
                    attacker.skill_power_multiplier(skill),
                    // ADR-334：旧版单值预览不采集推演（带推演的是
                    // `preview_skill_damages_v2` → `boundary_common::preview::one_skill`）。
                    None,
                );
                // 连击段数 × 单次伤害 = 总伤害（2026-10-11 与 v2/实时结算统一口径，
                // 段数派生单一真相源 derive_hit_count，禁止客户端旁路乘算）。
                let hit_count = battle_core::SkillPhaseResolver::derive_hit_count(
                    state, engine, attacker_side, skill,
                )
                .max(1);
                let damage = single.saturating_mul(hit_count);
                let hp_percent = if defender.max_hp > 0 {
                    damage as f64 / defender.max_hp as f64 * 100.0
                } else {
                    0.0
                };
                serde_json::json!({
                    "index": idx,
                    "name": skill.name,
                    "power": skill.power,
                    "type": skill.r#type,
                    "category": skill.category,
                    "damage": damage,
                    "hp_percent": (hp_percent * 10.0).round() / 10.0, // 1 位小数
                    "is_choice_skill": is_choice_skill(&skill.name),
                    "hit_count": hit_count,
                })
            })
            .collect();
        serde_json::Value::Array(result).to_string()
    }

    // ── 悬浮助手伤害范围 + 技能槽回写（2026-09-03 连锁修复）──────────────

    /// 写入敌方精灵配置变体（伤害范围数据源）。
    ///
    /// 实际实现效果：按 `pet_idx`（引擎侧敌方队伍顺序索引）整体**覆盖**该精灵的
    /// 变体集合；重复调用以最后一次为准。变体不改变引擎演算状态（战斗推进仍用
    /// 开局注入的最可能配置），仅供 [preview_skill_damages_v2] 枚举不确定性。
    ///
    /// 返回 false = 无活动会话 / JSON 解析失败（静默降级：预览无范围，min=max=most）。
    pub fn set_enemy_variants(pet_idx: usize, variants_json: &str) -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 锁获取失败（毒化）仍按改造前口径返回 false（不经 session_lock 自动恢复）。
        let mut guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        match guard.as_mut() {
            Some(sess) => set_enemy_variants_in(sess, pet_idx, variants_json),
            None => false,
        }
    }

    /// [set_enemy_variants] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn set_enemy_variants_in(sess: &mut SessionState, pet_idx: usize, variants_json: &str) -> bool {
        let variants: Vec<EnemyVariantStats> =
            match serde_json::from_str(variants_json) {
                Ok(v) => v,
                Err(_) => return false,
            };
        sess.enemy_variants.insert(pet_idx, variants);
        true
    }

    /// 回写技能槽：把横幅/技能面板确认的**真实技能**替换进引擎某侧某精灵的技能槽。
    ///
    /// 实际实现效果（连锁修复「引擎永不推进」根因之一）：
    /// - `slot_idx < 当前技能数` → 原位替换；`slot_idx == 当前技能数` 且 < 7 → 追加；
    /// - 同时写 `spec.skills`（`state_to_json` 导出源）与 `carried_skills_override`
    ///   （`runtime_skills` 演算源），保证展示与战斗演算同步看到真实技能；
    /// - 能量消耗沿引擎既有规则（威力 > 0 时至少 1，与 `build_skills_json` 对齐）；
    /// - 成功返回替换后的完整状态 JSON（Kotlin 直接刷新浮窗），失败返回 None。
    pub fn replace_runtime_skill(
        side_idx: usize,
        pet_idx: usize,
        slot_idx: usize,
        skill_json: &str,
    ) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session().lock().ok()?;
        replace_runtime_skill_in(guard.as_mut()?, side_idx, pet_idx, slot_idx, skill_json)
    }

    /// [replace_runtime_skill] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn replace_runtime_skill_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        slot_idx: usize,
        skill_json: &str,
    ) -> Option<String> {
        // 复用快照技能入参契约（name/power/type/category/priority/energy_cost）
        let s: crate::ai_bridge::SnapSkill = serde_json::from_str(skill_json).ok()?;
        let spec = battle_core::models::battle_skill_spec::BattleSkillSpec {
            id: s.name.clone(),
            name: s.name.clone(),
            power: s.power,
            r#type: s.type_.clone(),
            category: s.category.clone(),
            priority: s.priority,
            energy_cost: if s.power > 0 { s.energy_cost.max(1) } else { s.energy_cost },
            // 技能自带冷却（2026-09-25）：替换入场的技能同样携带自带冷却。
            self_cooldown: s.self_cooldown,
            ..Default::default()
        };
        let side = sess.state.sides.get_mut(side_idx)?;
        let pet = side.pets.get_mut(pet_idx)?;
        // 回写目标 = **携带技能**（不含通用的聚能与授予技能）：槽位索引空间与调用方
        // 一致（0..n，追加最多到 7 槽），且不会把聚能写进 spec.skills（那会污染传动槽位）。
        let mut skills = pet.carried_skills();
        if slot_idx < skills.len() {
            skills[slot_idx] = spec;
        } else if slot_idx == skills.len() && skills.len() < 7 {
            skills.push(spec);
        } else {
            return None; // 越界（追加超 7 槽 / 空档）：拒绝，交由调用方日志
        }
        pet.spec.skills = skills.clone();
        pet.carried_skills_override = Some(skills);
        Some(state_to_json(&sess.state).to_string())
    }

    /// **整面写入**某侧某宠的携带技能面（槽 0..n 全量覆盖，多余槽丢弃）。
    ///
    /// 与 [`Self::replace_runtime_skill`] 的差异 = **面级语义**：后者逐槽替换/追加，
    /// 引擎原有更长的技能面（图鉴学习面 / 进化追加）会留下尾巴；本函数按入参长度重建
    /// 整面（长度 = 数组长度，≤7），**不残留旧槽**。
    ///
    /// 实际实现效果（2026-11-01 实机「场上精灵没变但技能变成图鉴兜底」根因收口）：
    /// - `skills_json` = `SnapSkill` 数组（1..=7 条）；空数组 / 超 7 条 / 解析失败 /
    ///   无活动会话 / 下标越界 → None（**不写半面**，调用方保持旧面不变）；
    /// - `spec.skills`（导出源）与 `carried_skills_override`（`runtime_skills` 演算源）
    ///   写同一份，展示与演算不分叉；
    /// - `skill_slot_order` 同步到新长度（**截断时一并收缩**，防传动越界）；
    /// - 能量消耗沿引擎既有规则（威力 > 0 时至少 1）。
    ///
    /// 契约与 WASM `set_carried_skills` 同名同义（L1-012 / L1-018）。
    pub fn set_carried_skills(
        side_idx: usize,
        pet_idx: usize,
        skills_json: &str,
    ) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session().lock().ok()?;
        set_carried_skills_in(guard.as_mut()?, side_idx, pet_idx, skills_json)
    }

    /// [set_carried_skills] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn set_carried_skills_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        skills_json: &str,
    ) -> Option<String> {
        let arr: Vec<crate::ai_bridge::SnapSkill> = serde_json::from_str(skills_json).ok()?;
        if arr.is_empty() || arr.len() > 7 {
            return None;
        }
        let specs: Vec<battle_core::models::battle_skill_spec::BattleSkillSpec> = arr
            .iter()
            .map(|s| {
                let mut spec = boundary_common::snapshot::to_skill_spec(s);
                if spec.power > 0 {
                    spec.energy_cost = spec.energy_cost.max(1);
                }
                spec
            })
            .collect();
        let side = sess.state.sides.get_mut(side_idx)?;
        let pet = side.pets.get_mut(pet_idx)?;
        // ★ 2026-11-13 局7 P1-3（与 wasm 侧同构）：技能集合变化 ⇒ 号位序必须重建。
        // 旧实现只按长度 retain+补齐，集合换了而长度不变时旧排列被原样继承
        // ⇒ 用户看到「没有传动，技能位置却变了」。
        let before: Vec<String> = pet.spec.skills.iter().map(|s| s.name.clone()).collect();
        let after: Vec<String> = specs.iter().map(|s| s.name.clone()).collect();
        let face_changed = before != after;
        pet.spec.skills = specs.clone();
        pet.carried_skills_override = Some(specs.clone());
        // ADR-263：整面真值写入才升级可信度（逐槽写入不升级）——军师硬闸据此放行。
        pet.skill_face_source = battle_core::models::SkillFaceSource::Carried;
        // 单点实现（与 wasm 同构）：集合变化 ⇒ 复位自然序。
        pet.skill_slot_order = battle_core::models::pet_battle_state::PetBattleState::rebuilt_slot_order(
            &pet.skill_slot_order,
            &before,
            specs.len(),
            &after,
        );
        Some(state_to_json(&sess.state).to_string())
    }

    /// 对局中「原位补槽」：把某侧某槽的精灵整体替换为识别 / 修正出的确定精灵。
    ///
    /// 实际实现效果（2026-09-10 悬浮助手对局补槽）：
    /// - `pet_idx` 必须是该侧**已存在的槽位下标**（占位保位：面板按 6 槽开局下发，
    ///   引擎数组长度与槽序恒定；补槽 = 原位替换，不做追加）。越界返回 None；
    /// - 用快照 `SnapPet` 契约重建该槽的 `BattlePetSpec` + `PetBattleState`：满血、
    ///   初始能量 / 能量上限 / 生命百分比由会话内 `TraitRegistry` 派生（L1-018，
    ///   与开局初始化同源）；`is_placeholder` 置 false 后该槽恢复正常参战；
    /// - 该槽原有运行时状态（增益 / 能量 / 冷却）随重建清空——占位槽本无有效运行时
    ///   状态；对已确定精灵的「改错」覆盖同样按初始态重建（语义 = 以修正真值为准）；
    /// - 同步刷新 `state.skill_pools`（键 = spec.id，旧键移除）与 `state.global_skill_pool`，
    ///   保证展示（`state_to_json`）与演算（`runtime_skills`）一致；
    /// - 槽位身份稳定：沿用原 `instance_id`，数组下标不变（队友 / current_idx 语义不受影响）；
    /// - 返回替换后的完整状态 JSON；无活动会话 / 下标越界 / JSON 解析失败 → None。
    pub fn upsert_side_pet(side_idx: usize, pet_idx: usize, pet_json: &str) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session().lock().ok()?;
        upsert_side_pet_in(guard.as_mut()?, side_idx, pet_idx, pet_json)
    }

    /// [upsert_side_pet] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn upsert_side_pet_in(
        sess: &mut SessionState,
        side_idx: usize,
        pet_idx: usize,
        pet_json: &str,
    ) -> Option<String> {
        // 复用快照精灵入参契约（name/types/hp/skills/六维/特性/命格/base_stats…）
        let p: crate::ai_bridge::SnapPet = serde_json::from_str(pet_json).ok()?;
        // 占位保位：仅替换已存在的槽位（不追加、不改数组长度），并沿用原 instance_id。
        let (instance_id, old_spec_id) = {
            let pet = sess.state.sides.get(side_idx)?.pets.get(pet_idx)?;
            (pet.instance_id, pet.spec.id.clone())
        };
        let (spec, mut state) = crate::ai_bridge::build_pet(&p, pet_idx, &sess.registry);
        state.is_placeholder = p.is_placeholder;
        state.instance_id = instance_id;
        let new_spec_id = spec.id.clone();
        // 技能池同步：skill_pools 以 spec.id 为键，名称变化 → 旧键移除、新键写入。
        sess.state.skill_pools.remove(&old_spec_id);
        sess.state
            .skill_pools
            .insert(new_spec_id, spec.skills.clone());
        for s in &spec.skills {
            sess.state.global_skill_pool.insert(s.name.clone(), s.clone());
        }
        let side = sess.state.sides.get_mut(side_idx)?;
        // team_spec.pets（静态规格）与 pets（运行时态）双写，避免两处规格不一致。
        if let Some(slot) = side.team_spec.pets.get_mut(pet_idx) {
            *slot = spec;
        }
        side.pets[pet_idx] = state;
        Some(state_to_json(&sess.state).to_string())
    }

    /// 协议实时真值注入（ADR-183 批5 **窄口径**）：HP / 最大 HP / 能量 / 阵亡 / 名字。
    ///
    /// 与 wasm `battle_apply_protocol_truth` 的关系（L1-016，不复制其 576 行）：
    /// - **覆盖**展示与判负口径的标量：`current_hp` / `max_hp` / `energy` / `fainted` /
    ///   `spec.name`；阵亡的命格扣减**复用引擎规则源**
    ///   [`battle_core::abilities::trait_registry::lives_loss_on_faint_by_traits`]，
    ///   并置 `faint_accounted`（与引擎 `process_faints` 的单一计账点对齐，防命格双扣）。
    /// - **未覆盖**（批5 剩余，登记 DBT-PROTO-025）：改名台账 / 实例锚 / 生效吸血 buff /
    ///   效果→buff 映射 / 出战位切换。缺口只影响「同侧同名区分」与「状态图标」，不影响
    ///   HP/阵亡/能量真值。
    ///
    /// 入参 JSON（`side` 之外字段缺项一律不覆盖，L1-019）：
    /// `{"myIndex":0,"sides":{"my":[{"slot":1,"name":"水灵","hp":231,"hpMax":261,"energy":4,"fainted":false}],"enemy":[...]}}`
    /// - `slot` = 1..=6（名单槽序 = 引擎 pets 下标 + 1，与 `battle_upsert_side_pet` 同口径）；
    /// - 占位槽（`is_placeholder`）跳过：真身未定，不参与判负/展示真值。
    ///
    /// 返回回执 JSON：`{"applied","faintsAccounted","nameChanged","revived","winnerCleared"}`；
    /// 无活动会话 / JSON 非法 ⇒ `None`（不构造空回执兜底）。
    pub fn apply_protocol_live(json: &str) -> Option<String> {
        // ADR-329 1b-1：老导出退化为「取默认全局 → 调显式实现」，行为不变。
        // 新调用方应改用 SessionHandle（1b-2），本条最终会被删除（1b-4）。
        let mut guard = session().lock().ok()?;
        apply_protocol_truth_in(guard.as_mut()?, json)
    }

    /// 真值应用本体：**显式会话入参**，不碰全局（ADR-329 1b 的接缝）。
    ///
    /// **ADR-329 1b（2026-11-11）**：写入语义已收敛到
    /// `battle_core::protocol_apply::apply_truth_wire`（A 桶单一实现）——
    /// 槽位 1-based、占位跳过、阵亡按特性扣命并计账、hp/hpMax/energy/level/name、
    /// 胜负三态回正、出战位守卫全部在该函数内，本函数只剩「解析 + 转调 + 原回执契约」。
    /// 禁止在此重新长回第二份写入逻辑（L1-016）。
    fn apply_protocol_truth_in(sess: &mut SessionState, json: &str) -> Option<String> {
        let v: serde_json::Value = serde_json::from_str(json).ok()?;
        let receipt = battle_core::protocol_apply::apply_truth_wire(&mut sess.state, &v);
        // ADR-459 P2-1：技能回合态（冷却/蓄力）覆盖标记写回会话表。
        for (side, pet_idx, rt) in &receipt.skill_runtime_updates {
            if let Some(table) = sess.skill_runtime_truth.get_mut(*side) {
                table.insert(*pet_idx, *rt);
            }
        }
        // ADR-588：敌方能力等级暂存落会话账本（与 wasm 同一账本类型/同一单点；不写 sess.state）。
        for (side, pet_idx, stash) in &receipt.enemy_stage_updates {
            sess.enemy_stat_stages.record_pet(*side, *pet_idx, *stash);
        }
        // ADR-298 D4-4（RM-OVL-006 / 1.1.0 执行单 P0-4）：真值应用后刷新
        // pending_switch 补位候选快照（V-WIN-008/009 R2 簇根修；重算留痕走
        // state.log，1b 回执 7 键冻结不加新键）。
        let _pending_switch_refresh = sess.state.refresh_pending_switch_alive_indices();
        // ADR-474 D1：真值注入即状态改写事件——在执行点主动观测修订号，使 revision 由
        // 改写序列决定（不随读取节奏变化）；读取边界仍保留幂等 observe 兜底其它写入路径。
        let _decision_revision = observe_decision_revision(sess);
        Some(receipt.to_legacy_json())
    }

    /// 替补入场预估（ADR-383）：若现在把 side/pet_idx 的替补换上，触发入场特性、
    /// 必要时假设进化之力，用引擎真实公式逐技能预估。只读，不改真实对局。
    pub fn bench_entry_preview(side_idx: usize, pet_idx: usize, assume_evolution: bool) -> String {
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return bench_preview_unsupported("session lock"),
        };
        let Some(sess) = guard.as_ref() else {
            return bench_preview_unsupported("no session");
        };
        bench_entry_preview_in(sess, side_idx, pet_idx, assume_evolution)
    }

    fn bench_entry_preview_in(
        sess: &SessionState,
        side_idx: usize,
        pet_idx: usize,
        assume_evolution: bool,
    ) -> String {
        let preview = boundary_common::preview::bench_entry_preview(
            &sess.state,
            &sess.engine,
            side_idx,
            pet_idx,
            assume_evolution,
        );
        serde_json::to_string(&preview).unwrap_or_else(|_| bench_preview_unsupported("serialize"))
    }

    fn bench_preview_unsupported(reason: &str) -> String {
        serde_json::json!({
            "supported": false,
            "reason": reason,
            "projected_level": 0,
            "base_level": 0,
            "trait_name": null,
            "original_trait_name": null,
            "changed": false,
            "assumed_evolution": false,
            "branch_pending": false,
            "incoming_multiplier": 1.0,
            "rows": []
        })
        .to_string()
    }

    /// 预计伤害预览 v2（双侧视角 + 配置不确定性范围）。
    ///
    /// 与 [preview_skill_damages]（仅 home 方、单值）的差异：
    /// - **视角方由入参指定**：`side_idx=0` 我方技能打敌方当前出战（我方技能区），
    ///   `side_idx=1` 敌方技能打我方当前出战（敌方技能区威胁预览）；
    /// - **范围输出（2026-09-10 改造）**：`side_idx == 0`（受击方 = 敌方，真实
    ///   IV×性格 未知）时，变体来源由「Kotlin 经 [set_enemy_variants] 注入的两极」
    ///   改为 **Rust 内部全枚举**——受击方 生命/物防/魔防 IV `{0,42,48,54,60}` ×
    ///   30 档性格 = 3750 组合/技能（见
    ///   [battle_core::engine::battle_engine::enumerate_defender_stat_variants]），
    ///   逐变体替换受击方三项属性与 `max_hp`（血量百分比分母），聚合
    ///   `hp_percent_min` / `hp_percent_max`。`side_idx == 1`（受击方 = 我方真值，
    ///   配置确定）**不做枚举**，min = max = most；「敌方打我方」的范围留待后续批次
    ///   （浮窗本批只显示我方技能）。
    /// - **降级**：快照未注入种族值（`base_stats` 全 0）→ 全枚举返回空，回退旧
    ///   [set_enemy_variants] 注入通道（旧客户端兼容）；两者皆空时 min = max = most。
    ///   最可能值 `hp_percent` 仍取当前会话状态（开局注入的最佳匹配配置），
    ///   且保证 most ∈ [min, max]。
    ///
    /// 返回项：`{ index, name, power, type, category, damage, hp_percent,
    /// hp_percent_min, hp_percent_max, is_choice_skill, hit_count }`；状态/防御类技能
    /// damage=0 时 min=max=0。无活动会话 / 越界 → `[]`。
    ///
    /// 2026-10-11 连击总量口径：`damage`/`hp_percent*` = **单次伤害 × 连击段数**
    /// （段数单一真相源 [battle_core::SkillPhaseResolver::derive_hit_count]，与实时
    /// 结算/屏显换算 `resolve_displayed_damage` 同源；撕咬等条件段数随当前状态生效）。
    pub fn preview_skill_damages_v2(side_idx: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return "[]".to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        preview_skill_damages_v2_in(sess, side_idx)
    }

    /// [preview_skill_damages_v2] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn preview_skill_damages_v2_in(sess: &SessionState, side_idx: usize) -> String {
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = side_idx.min(1);
        let defender_side = state.opponent_index(attacker_side);
        // 变体只作用于「敌方端」精灵（home 方对立侧）；变体替换的是哪一端由视角决定
        let enemy_side = state.opponent_index(state.home_side_idx.unwrap_or(0));
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return "[]".to_string();
        };
        // ★ 2026-11-20：任一侧 current 不可战 ⇒ 空预览（与 wasm 同口径）。
        if !attacker.is_active_combatant() || !defender.is_active_combatant() {
            return "[]".to_string();
        }
        let cond = |sidx: usize, stat: &str| -> f64 {
            engine
                .ability_hooks
                .get_conditional_stat_bonus(state, sidx, stat)
        };
        let _ = cond; // E7：通道已收敛到 boundary_common::preview（下），保留占位避免噪声。
        // E7（ADR-206 D6）：单技能演算下沉 boundary_common::preview::one_skill 单点
        // （与 wasm 逐位同源：特性威力%/固定、天气、印记、buff、下次攻击、防御减伤、
        // 应对场景、连击段数、有效威力）。旧实现只查 3 个通道 ⇒ Android 与 Web 数值分叉。
        let compute = |attacker: &battle_core::models::pet_battle_state::PetBattleState,
                       defender: &battle_core::models::pet_battle_state::PetBattleState|
         -> Vec<(String, i32, String, String, i32, f64, bool, i32, i32, f64, i32, i32)> {
            // (name, power, type, category, damage, hp_percent, is_choice, hit_count,
            //  counter_damage, counter_hp_percent, effective_power, power_delta)
            // 技能面 = 行动技能面（含共鸣「愿力强化」授予的愿力冲击，2026-10-31：
            // 此前只遍历 `runtime_skills` ⇒ 愿力冲击在伤害预估里恒缺席）。
            battle_core::engine::runtime_skills_for_side(state, attacker_side)
                .iter()
                .map(|skill| {
                    let o = boundary_common::preview::one_skill(
                        state, engine, attacker_side, attacker, defender, skill, None,
                    );
                    (
                        skill.name.clone(),
                        skill.power,
                        skill.r#type.clone(),
                        skill.category.clone(),
                        o.damage,
                        o.hp_percent,
                        is_choice_skill(&skill.name),
                        o.hit_count,
                        o.counter_damage,
                        o.counter_hp_percent,
                        o.effective_power,
                        attacker.skill_power_delta(skill),
                    )
                })
                .collect()
        };

        // 最可能：当前会话状态（广场最佳匹配配置已注入引擎）
        let most = compute(attacker, defender);
        if most.is_empty() {
            return "[]".to_string();
        }

        // 范围来源（D7 / D10 / D12，2026-09-10）：
        // - `side_idx == 0`（受击方 = 敌方，真实 IV×性格 未知）→ Rust 内部**全枚举**
        //   （生命/物防/魔防 IV × 30 档性格 = 3750 组合；特性为独立维度，本批只透传
        //   当前会话假设的单个特性）。受击方三项属性 + 生命分母逐变体替换。
        // - `side_idx == 1`（受击方 = 我方真值，配置确定）→ 不做枚举，min = max = most
        //   （浮窗本批只显示我方技能，敌方视角不在目标内）。
        // - 全枚举不可用（快照未注入种族值）→ 回退旧「两极变体」通道
        //   （`battle_set_enemy_variants` 注入，旧客户端兼容）。
        // - **信念收窄（ADR-097 P3 · D4，2026-10-11）**：受击方存在信念解集 ⇒ 信念两极
        //   替代全枚举/变体回退（区间随观测单调收窄，most 维持现状口径）。
        let mut samples: Vec<Vec<f64>> = Vec::new(); // 每变体一行 hp_percent 序列
        if attacker_side == 0 {
            let defender_slot = state.sides[defender_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(defender_side, defender_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            defender.spec.base_stats.hp,
                            defender.spec.base_stats.attack,
                            defender.spec.base_stats.magic_attack,
                            defender.spec.base_stats.defense,
                            defender.spec.base_stats.magic_defense,
                            defender.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min_stats, max_stats)) => {
                    for stats in [min_stats, max_stats] {
                        let (a, mut d) = (attacker.clone(), defender.clone());
                        d.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        d.max_hp = stats.hp.max(1);
                        samples.push(compute(&a, &d).into_iter().map(|e| e.5).collect());
                    }
                }
                None => {
            let enumerated = battle_core::engine::battle_engine::dedupe_stat_variants(
                battle_core::engine::battle_engine::enumerate_defender_stat_variants(
                    &damage_core::PetBaseStats::new(
                        defender.spec.base_stats.hp,
                        defender.spec.base_stats.attack,
                        defender.spec.base_stats.magic_attack,
                        defender.spec.base_stats.defense,
                        defender.spec.base_stats.magic_defense,
                        defender.spec.base_stats.speed,
                    ),
                    &defender.spec.stats,
                    std::slice::from_ref(&defender.spec.trait_name),
                    // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                    defender.battle_level(),
                ),
            );
            if !enumerated.is_empty() {
                // ADR-470 批1：attacker 恒定 ⇒ 克隆提到循环外（守方枚举只改 d）。
                let a = attacker.clone();
                let mut d = defender.clone();
                for v in enumerated {
                    d.spec.stats = v.stats;
                    d.max_hp = v.stats.hp.max(1);
                    samples.push(compute(&a, &d).into_iter().map(|e| e.5).collect());
                }
            } else if let Some(variants) = state
                .sides
                .get(enemy_side)
                .map(|s| s.current_idx)
                .and_then(|idx| sess.enemy_variants.get(&idx))
            {
                for v in variants {
                    let (mut a, mut d) = (attacker.clone(), defender.clone());
                    let enemy_pet = if attacker_side == enemy_side { &mut a } else { &mut d };
                    enemy_pet.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                        hp: v.hp,
                        attack: v.attack,
                        magic_attack: v.magic_attack,
                        defense: v.defense,
                        magic_defense: v.magic_defense,
                        speed: v.speed,
                    };
                    if attacker_side != enemy_side {
                        d.max_hp = v.hp.max(1);
                    }
                    samples.push(compute(&a, &d).into_iter().map(|e| e.5).collect());
                }
            }
                }
            }
        } else {
            // E7 对齐（wasm 同口径，2026-10-13 用户口径）：敌方视角（受击方 = 我方
            // 真值确定，攻击方 = 敌方未知）⇒ 攻击方 IV×性格枚举 / 信念两极。
            let attacker_slot = state.sides[attacker_side].current_idx;
            let belief_extremes = sess
                .enemy_beliefs
                .get(&(attacker_side, attacker_slot))
                .and_then(|b| b.solutions.as_ref())
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &damage_core::PetBaseStats::new(
                            attacker.spec.base_stats.hp,
                            attacker.spec.base_stats.attack,
                            attacker.spec.base_stats.magic_attack,
                            attacker.spec.base_stats.defense,
                            attacker.spec.base_stats.magic_defense,
                            attacker.spec.base_stats.speed,
                        ),
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                });
            match belief_extremes {
                Some((min_stats, max_stats)) => {
                    for stats in [min_stats, max_stats] {
                        let (mut a, d) = (attacker.clone(), defender.clone());
                        a.spec.stats = battle_core::models::battle_pet_spec::PetStatsSpec {
                            hp: stats.hp,
                            attack: stats.attack,
                            magic_attack: stats.magic_attack,
                            defense: stats.defense,
                            magic_defense: stats.magic_defense,
                            speed: stats.speed,
                        };
                        samples.push(compute(&a, &d).into_iter().map(|e| e.5).collect());
                    }
                }
                None => {
                    let enumerated = battle_core::engine::battle_engine::dedupe_stat_variants(
                        battle_core::engine::battle_engine::enumerate_attacker_stat_variants(
                            &damage_core::PetBaseStats::new(
                                attacker.spec.base_stats.hp,
                                attacker.spec.base_stats.attack,
                                attacker.spec.base_stats.magic_attack,
                                attacker.spec.base_stats.defense,
                                attacker.spec.base_stats.magic_defense,
                                attacker.spec.base_stats.speed,
                            ),
                            &attacker.spec.stats,
                            std::slice::from_ref(&attacker.spec.trait_name),
                            // ADR-341：候选面板按**实战等级**（协议 f91 / 引擎三通道），此前恒 60 级。
                            attacker.battle_level(),
                        ),
                    );
                    // ADR-470 批1：defender 恒定 ⇒ 克隆提到循环外（攻方枚举只改 a）。
                    let mut a = attacker.clone();
                    let d = defender.clone();
                    for v in enumerated {
                        a.spec.stats = v.stats;
                        samples.push(compute(&a, &d).into_iter().map(|e| e.5).collect());
                    }
                }
            }
        }

        let result: Vec<serde_json::Value> = most
            .into_iter()
            .enumerate()
            .map(
                |(idx, (name, power, ty, category, damage, hp_percent, choice, hit_count, counter_damage, counter_hp_percent, effective_power, power_delta))| {
                    let mut mn = hp_percent;
                    let mut mx = hp_percent;
                    if hp_percent > 0.0 {
                        for s in &samples {
                            let v = s.get(idx).copied().unwrap_or(hp_percent);
                            mn = mn.min(v);
                            mx = mx.max(v);
                        }
                    }
                    serde_json::json!({
                        "index": idx,
                        "name": name,
                        "power": power,
                        "type": ty,
                        "category": category,
                        "damage": damage,
                        "hp_percent": hp_percent,
                        "hp_percent_min": mn,
                        "hp_percent_max": mx,
                        "is_choice_skill": choice,
                        "hit_count": hit_count,
                        // E7 新增（对齐 wasm）：应对场景 + 有效威力 + 永久威力增量。
                        "counter_damage": counter_damage,
                        "counter_hp_percent": counter_hp_percent,
                        "counter_hp_percent_min": counter_hp_percent,
                        "counter_hp_percent_max": counter_hp_percent,
                        "counter_capable": counter_damage > 0,
                        "effective_power": effective_power,
                        "power_delta": power_delta,
                    })
                },
            )
            .collect();
        serde_json::Value::Array(result).to_string()
    }

    /// 愿力冲击呈现视图（ADR-313 D1~D4；wasm `battle_wish_strike_view` 同名同义）。
    ///
    /// [confirmed]：true = 我方确证通道（引擎/协议已确认携带愿力强化 + 系别血脉），
    /// false = 敌方威胁投影（不读敌方血脉，D5）。
    ///
    /// [inputs_json] 只承载**客户端观测事实**（判定全在 Rust）：
    /// `{"bloodElement":..,"resonance":..,"evolutionObserved":bool,"healObserved":bool,
    ///   "observedElement":..,"tieSeed":u64}`；未知键/缺键一律按缺省（不猜）。
    pub fn wish_strike_view(side_idx: usize, confirmed: bool, inputs_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 入参解析先于取锁（与改造前同序：坏载荷 ⇒ invalid_input，不会因无会话变成
        // no_session）。
        let parsed: serde_json::Value = match serde_json::from_str(inputs_json) {
            Ok(v) => v,
            // 载荷坏 = 显式失败，不伪造一份「无该技」的空视图。
            Err(_) => return r#"{"available":false,"reason":"invalid_input"}"#.to_string(),
        };
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return r#"{"available":false,"reason":"locked"}"#.to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return r#"{"available":false,"reason":"no_session"}"#.to_string();
        };
        wish_strike_view_in(sess, side_idx, confirmed, &parsed)
    }

    /// [wish_strike_view] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    ///
    /// `parsed` = 已解析的客户端观测事实（解析留 [wish_strike_view]，保持原错误序）。
    fn wish_strike_view_in(
        sess: &SessionState,
        side_idx: usize,
        confirmed: bool,
        parsed: &serde_json::Value,
    ) -> String {
        let text = |key: &str| -> Option<String> {
            parsed
                .get(key)
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
        };
        let flag = |key: &str| -> bool {
            parsed.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
        };
        let inputs = boundary_common::wish_strike::WishStrikeInputs {
            blood_element: text("bloodElement"),
            resonance: text("resonance"),
            evolution_observed: flag("evolutionObserved"),
            heal_observed: flag("healObserved"),
            observed_element: text("observedElement"),
            tie_seed: parsed.get("tieSeed").and_then(|v| v.as_u64()).unwrap_or(0),
        };
        serde_json::to_string(&boundary_common::wish_strike::view(
            &sess.state,
            &sess.engine,
            side_idx,
            confirmed,
            &inputs,
        ))
        .unwrap_or_else(|_| r#"{"available":false,"reason":"serialize_failed"}"#.to_string())
    }

    // ── ADR-097 P2 · 敌方配置信念观测链（2026-10-11；wasm 同名同义镜像）──
    //
    // 三通道观测事件（D2）→ damage-core 反推原语 → 序贯收窄（D3）。
    // context 装配与 [preview_skill_damages_v2] 完全同源——保证「预览总量」与
    // 「观测总量」在同一正向模型下可比。隐变量按当前会话已知单口径近似
    // （D5 第一步，L1-019 已登记，P4 边缘化）。

    /// E2（ADR-206 D6）：敌方候选技能威胁排序（boundary_common::preview::rank_threat
    /// 单点；wasm 同名同义镜像，L1-012）。候选池由数据层传入（E3 闭集 − 已观测）。
    pub fn rank_enemy_skill_candidates(side_idx: usize, candidates_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // 三处降级（解析失败 / 锁毒化 / 无会话）改造前后均为 "[]"，顺序不可观测。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return "[]".to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        rank_enemy_skill_candidates_in(sess, side_idx, candidates_json)
    }

    /// [rank_enemy_skill_candidates] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn rank_enemy_skill_candidates_in(
        sess: &SessionState,
        side_idx: usize,
        candidates_json: &str,
    ) -> String {
        let Ok(cands) = serde_json::from_str::<Vec<crate::ai_bridge::SnapSkill>>(candidates_json)
        else {
            return "[]".to_string();
        };
        let specs: Vec<battle_core::models::battle_skill_spec::BattleSkillSpec> =
            cands.iter().map(boundary_common::snapshot::to_skill_spec).collect();
        // ADR-588 §4：E2 候选威胁排序与 E1/E4/预测同属搜索/矩阵族——克隆后种子敌方
        // 能力等级（会话态 sess.state 保持恒空，防双计；wasm 同名同义镜像）。
        let mut seeded_state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut seeded_state,
            &sess.enemy_stat_stages,
        );
        let rows = boundary_common::preview::rank_threat(
            &seeded_state,
            &sess.engine,
            side_idx,
            &specs,
        );
        let out: Vec<serde_json::Value> = rows
            .into_iter()
            .map(|r| {
                serde_json::json!({
                    "index": r.index,
                    "name": r.name,
                    "category": r.category,
                    "power": r.power,
                    "energy_cost": r.energy_cost,
                    "damage": r.damage,
                    "hp_percent": r.hp_percent,
                    "counter_capable": r.counter_capable,
                    "threat_score": r.threat_score,
                    "threat_reasons": r.threat_reasons,
                })
            })
            .collect();
        serde_json::Value::Array(out).to_string()
    }

    /// E1（ADR-206 D6 · P0）：假设技能三场景预览（直接命中 / 被候选防御技挡下 /
    /// 应对成功）。与 wasm `battle_preview_skill_variants` **同一切面**：变体来源、
    /// 三场景演算与 JSON 形状全部来自 `boundary_common::preview`（L1-016）。
    ///
    /// 入参：
    /// - `attacker_side`：0/1 视角方；
    /// - `skill_json`：SnapSkill 形状（name/power/type/category/energy_cost/…），
    ///   技能不必属于 `runtime_skills`（敌方候选 / 随机假设都要能预览）；
    /// - `defense_candidates_json`：`[{"name":"硬化","reduction":0.35}]`。
    ///
    /// 返回 `{ok, range_source, normal{...}, counter{...}|null, after_defense:[...]}`；
    /// 无会话/解析失败 → `{"ok":false,"reason":...}`。
    pub fn preview_skill_variants(
        attacker_side: usize,
        skill_json: &str,
        defense_candidates_json: &str,
    ) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // skill_json 解析先于取锁（与改造前同序：坏技能载荷 ⇒ invalid skill_json，
        // 不会因无会话变成 "no session"）。
        let Ok(skill_snap) =
            serde_json::from_str::<crate::ai_bridge::SnapSkill>(skill_json)
        else {
            return serde_json::json!({"ok": false, "reason": "invalid skill_json"}).to_string();
        };
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => {
                return serde_json::json!({"ok": false, "reason": "no session lock"}).to_string()
            }
        };
        let Some(sess) = guard.as_ref() else {
            return serde_json::json!({"ok": false, "reason": "no session"}).to_string();
        };
        preview_skill_variants_in(sess, attacker_side, skill_snap, defense_candidates_json)
    }

    /// [preview_skill_variants] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn preview_skill_variants_in(
        sess: &SessionState,
        attacker_side: usize,
        skill_snap: crate::ai_bridge::SnapSkill,
        defense_candidates_json: &str,
    ) -> String {
        #[derive(serde::Deserialize)]
        struct DefenseCandidate {
            name: String,
            reduction: f64,
        }
        let defense: Vec<DefenseCandidate> =
            serde_json::from_str(defense_candidates_json).unwrap_or_default();
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = attacker_side.min(1);
        let defender_side = state.opponent_index(attacker_side);
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let defender = state
            .sides
            .get(defender_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let (Some(attacker), Some(defender)) = (attacker, defender) else {
            return serde_json::json!({"ok": false, "reason": "no active pet"}).to_string();
        };
        let skill = boundary_common::snapshot::to_skill_spec(&skill_snap);

        // 配置未知侧 = home 对立侧；信念两极优先，其次 IV×性格枚举，最后旧变体通道。
        let unknown_side = state.opponent_index(state.home_side_idx.unwrap_or(0));
        let slot = state
            .sides
            .get(unknown_side)
            .map(|s| s.current_idx)
            .unwrap_or(0);
        let solutions = sess
            .enemy_beliefs
            .get(&(unknown_side, slot))
            .and_then(|b| b.solutions.as_ref())
            .map(|v| v.as_slice());
        let legacy: Vec<battle_core::models::battle_pet_spec::PetStatsSpec> = sess
            .enemy_variants
            .get(&slot)
            .map(|rows| {
                rows.iter()
                    .map(|v| battle_core::models::battle_pet_spec::PetStatsSpec {
                        hp: v.hp,
                        attack: v.attack,
                        magic_attack: v.magic_attack,
                        defense: v.defense,
                        magic_defense: v.magic_defense,
                        speed: v.speed,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let variants = boundary_common::preview::unknown_stat_variants(
            state,
            unknown_side,
            solutions,
            &legacy,
        );
        let defense_rows: Vec<(String, f64)> =
            defense.into_iter().map(|d| (d.name, d.reduction)).collect();
        boundary_common::preview::skill_variants(
            state,
            engine,
            attacker_side,
            attacker,
            defender,
            &skill,
            &defense_rows,
            &variants,
        )
        .to_json()
        .to_string()
    }

    /// 观测事件结果 JSON（含观测后信念快照，Kotlin 对账直接消费）。
    fn observe_result_json(
        status: &str,
        reason: &str,
        belief: Option<(&EnemyBelief, Option<serde_json::Value>)>,
    ) -> String {
        let belief_json = match belief {
            Some((b, extremes)) => serde_json::json!({
                "solution_count": b.solutions.as_ref().map_or(0, |s| s.len()),
                "applied": b.applied,
                "contradictions": b.contradictions,
                "rejected": b.rejected,
                "last_reason": b.last_reason,
                "extremes": extremes,
                // ADR-401 批A：乘区证据样本数（0 = 无；比值明细走 enemy_belief_summary）。
                "multiplier_samples": b.multiplier_evidence.len(),
            }),
            None => serde_json::Value::Null,
        };
        serde_json::json!({ "status": status, "reason": reason, "belief": belief_json }).to_string()
    }

    /// 信念两极区间 JSON（敌精灵 base_stats 缺失 → null，禁兜底值）。
    fn belief_extremes_json(
        base: &battle_core::models::battle_pet_spec::PetStatsSpec,
        sols: &[damage_core::stat_reverse::NatureSolution],
    ) -> Option<serde_json::Value> {
        let core_base = damage_core::PetBaseStats::new(
            base.hp, base.attack, base.magic_attack, base.defense, base.magic_defense, base.speed,
        );
        damage_core::stat_reverse::belief_stat_extremes(
            &core_base,
            sols,
            damage_core::RoundingMode::Normal,
        )
        .map(|(min, max)| {
            serde_json::json!({
                "min": boundary_common::PetStatsDto::from(min),
                "max": boundary_common::PetStatsDto::from(max),
            })
        })
    }

    /// 加点配置摘要（ADR-112 批 · 与 wasm `belief_configs_json` 同名同义）：
    /// 信念解集 → 性格候选列表（去重）+ 逐维个体值 [min,max] 包络（STAT_ORDER 同序六键）。
    fn belief_configs_json(
        sols: &[damage_core::stat_reverse::NatureSolution],
    ) -> Option<serde_json::Value> {
        if sols.is_empty() {
            return None;
        }
        const KEYS: [&str; 6] = ["hp", "attack", "magic_attack", "defense", "magic_defense", "speed"];
        let stat_key = |s: damage_core::StatType| -> &str {
            match s {
                damage_core::StatType::Hp => "hp",
                damage_core::StatType::Attack => "attack",
                damage_core::StatType::MagicAttack => "magic_attack",
                damage_core::StatType::Defense => "defense",
                damage_core::StatType::MagicDefense => "magic_defense",
                damage_core::StatType::Speed => "speed",
            }
        };
        let mut natures: Vec<serde_json::Value> = Vec::new();
        for sol in sols {
            let inc = sol.nature.increased_stat.map(stat_key);
            let dec = sol.nature.decreased_stat.map(stat_key);
            let dup = natures.iter().any(|n| {
                n.get("increased").and_then(|x| x.as_str()) == inc
                    && n.get("decreased").and_then(|x| x.as_str()) == dec
            });
            if !dup {
                natures.push(serde_json::json!({ "increased": inc, "decreased": dec }));
            }
        }
        let mut iv_ranges = serde_json::Map::new();
        for (i, key) in KEYS.iter().enumerate() {
            let lo = sols.iter().filter_map(|s| s.per_stat_ivs[i].iter().min().copied()).min();
            let hi = sols.iter().filter_map(|s| s.per_stat_ivs[i].iter().max().copied()).max();
            if let (Some(lo), Some(hi)) = (lo, hi) {
                iv_ranges.insert((*key).to_string(), serde_json::json!([lo, hi]));
            }
        }
        Some(serde_json::json!({ "natures": natures, "iv_ranges": iv_ranges }))
    }

    /// 伤害观测通道：敌攻我（attacker）/ 我攻敌（defender）→ 敌方对应维候选。
    ///
    /// **单点实现在** `battle_core::belief_observation`（ADR-404，与 wasm 共用一份）。
    /// 此前 ffi 自带一份简化装配（能力等级 / 减伤恒 1.0、无技能效果注册表通道，见
    /// DBT-PROTO-079），同一观测在 Android 比 Windows 更易判矛盾；现两端逐位同模型。
    /// 只读会话，信念变更由 [observe_enemy_event] 统一落账。
    fn observe_damage_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<
        (
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            String,
            damage_core::damage_reverse::DamageObservation,
            Option<&'static str>,
        ),
        String,
    > {
        battle_core::belief_observation::observe_damage_candidates(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
        .map(|r| (r.stat, r.candidates, r.diag, r.observation, r.not_comparable))
    }

    /// ADR-445 D5：影子评估用——只放宽等级门（与 wasm 同名同义）。
    fn observe_damage_candidates_shadow(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<
        (
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            String,
            damage_core::damage_reverse::DamageObservation,
            Option<&'static str>,
        ),
        String,
    > {
        battle_core::belief_observation::observe_damage_candidates_ignoring_level_gate(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
        .map(|r| (r.stat, r.candidates, r.diag, r.observation, r.not_comparable))
    }

    /// 六维 total 观测通道（0x0102 素材）→ 逐维候选序列。
    /// 单点实现在 `battle_core::belief_observation`（ADR-404，wasm / ffi 共用）；这里只做会话字段拆包。
    fn observe_totals_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<Vec<(damage_core::StatType, Vec<damage_core::stat_reverse::StatCandidate>)>, String>
    {
        battle_core::belief_observation::observe_totals_candidates(&sess.state, side, pet_slot, v, iv_max)
    }

    /// 先手观测通道（闭区间语义）→ 敌方速度维候选。
    /// 单点实现在 `battle_core::belief_observation`（ADR-404，wasm / ffi 共用）——含霞光梦境
    /// 速度序翻转与未知侧速度特性加成（ffi 旧实现缺这两段，随共享实现 ADR-404 一并补齐）。
    fn observe_speed_candidates(
        sess: &SessionState,
        side: usize,
        pet_slot: usize,
        v: &serde_json::Value,
        iv_max: i32,
    ) -> Result<(damage_core::StatType, Vec<damage_core::stat_reverse::StatCandidate>), String>
    {
        battle_core::belief_observation::observe_speed_candidates(
            &sess.state,
            &sess.engine,
            side,
            pet_slot,
            v,
            iv_max,
        )
    }

    /// 观测事件入口（D2 三通道合一；与 wasm `battle_observe_enemy_event` 同名同义）。
    /// 返回事件结果 JSON（含观测后信念快照）。
    pub fn observe_enemy_event(event_json: &str) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        // event_json 解析先于取锁（与改造前同序：坏载荷 ⇒ bad json，不会因无会话
        // 变成 no session）。
        let Ok(v) = serde_json::from_str::<serde_json::Value>(event_json) else {
            return observe_result_json("rejected", "bad json", None);
        };
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return observe_result_json("rejected", "no session", None);
        };
        observe_enemy_event_in(sess, &v)
    }

    /// [observe_enemy_event] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn observe_enemy_event_in(sess: &mut SessionState, v: &serde_json::Value) -> String {
        let event_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        let side = (v.get("side").and_then(|x| x.as_u64()).unwrap_or(1) as usize).min(1);
        let pet_slot = v.get("pet_slot").and_then(|x| x.as_u64()).unwrap_or(u64::MAX) as usize;
        let iv_max = v.get("iv_max").and_then(|x| x.as_i64()).unwrap_or(60).max(0) as i32;

        // 精灵存在性 + base_stats 可用性（反解前提）
        let Some(pet) = sess.state.sides.get(side).and_then(|s| s.pets.get(pet_slot)) else {
            return observe_result_json(
                "rejected",
                &format!("pet not found: side {side} slot {pet_slot}"),
                None,
            );
        };
        let base = pet.spec.base_stats;
        if base.hp <= 0 && base.attack <= 0 && base.speed <= 0 {
            return observe_result_json("rejected", "enemy pet has no base_stats（快照未注入种族值）", None);
        }

        // 候选计算（不可变借用）→ 落账（可变借用），避免同持
        // ADR-401 批A：正向模型无候选时携模型区间（乘区证据载体，仅矛盾落账用）。
        // ADR-404：矛盾原因带「具体维度 + 模型可达区间 + 应对标记」自解释文案（与 wasm 同口径，
        // 此前 ffi 只有一句笼统的「不一致」，Android 日志无法对账是量级错还是乘区缺）。
        let mut damage_diag = String::new();
        // ADR-444 D4.3：不可比原因（非矛盾；不冻结属性解）。
        let mut damage_not_comparable: Option<&'static str> = None;
        let mut damage_observation: Option<damage_core::damage_reverse::DamageObservation> = None;
        let candidates_result: Result<Vec<(damage_core::StatType, Vec<_>)>, String> =
            match event_type {
                "damage" => observe_damage_candidates(sess, side, pet_slot, &v, iv_max)
                    .map(|(stat, cands, diag, obs, nc)| {
                        damage_diag = diag;
                        damage_not_comparable = nc;
                        if cands.is_empty() {
                            damage_observation = Some(obs);
                        }
                        vec![(stat, cands)]
                    }),
                "totals" => observe_totals_candidates(sess, side, pet_slot, &v, iv_max),
                "speed" => observe_speed_candidates(sess, side, pet_slot, &v, iv_max)
                    .map(|(stat, cands)| vec![(stat, cands)]),
                other => Err(format!("unknown type: {other}")),
            };

        // ADR-445 D5：等级门被拒时先算影子候选（借用 sess 不可变；落账另起可变借用）。
        let shadow_cands: Option<(
            damage_core::StatType,
            Vec<damage_core::stat_reverse::StatCandidate>,
            damage_core::damage_reverse::DamageObservation,
        )> = if damage_not_comparable == Some("level_stale") {
            observe_damage_candidates_shadow(sess, side, pet_slot, &v, iv_max)
                .ok()
                .map(|(stat, cands, _diag, obs, _nc)| (stat, cands, obs))
        } else {
            None
        };
        let belief = sess.enemy_beliefs.entry((side, pet_slot)).or_default();
        let extremes_now =
            |b: &EnemyBelief| b.solutions.as_ref().and_then(|s| belief_extremes_json(&base, s));
        match candidates_result {
            Ok(mut dims) => {
                // ADR-444 D4.3：不可比观测 —— 不判矛盾、不冻结属性解，只回原因码。
                if let Some(reason) = damage_not_comparable {
                    *belief.not_comparable_by_reason.entry(reason).or_insert(0) += 1;
                    // ADR-445 D5 影子：只回答「若等级门放行会怎样」，不写主解集。
                    if let Some((stat, cands, obs)) = shadow_cands {
                        if cands.is_empty() {
                            belief.shadow_contradictions += 1;
                            if let Some(range) = obs.model_range {
                                belief.shadow_last_range = Some(range);
                            }
                        } else {
                            let staged = match &belief.solutions {
                                None => Some(
                                    damage_core::damage_reverse::solutions_from_partial_observation(
                                        stat, &cands, iv_max,
                                    ),
                                ),
                                Some(sols) => Some(
                                    damage_core::damage_reverse::filter_solutions_by_stat_candidates(
                                        sols, stat, &cands,
                                    ),
                                ),
                            };
                            match staged {
                                Some(s) if !s.is_empty() => belief.shadow_applied += 1,
                                _ => belief.shadow_contradictions += 1,
                            }
                        }
                    }
                    belief.last_reason = format!("not_comparable({reason})");
                    return observe_result_json("not_comparable", reason, Some((belief, extremes_now(belief))));
                }
                // 原子落账：任一维矛盾则整事件计矛盾（保留旧信念），不留半套
                let mut staged = belief.solutions.clone();
                let mut all_applied = true;
                let mut fail_detail = String::new();
                for (stat, cands) in dims.drain(..) {
                    if cands.is_empty() {
                        all_applied = false;
                        fail_detail = if damage_diag.is_empty() {
                            format!("{stat:?} 正向模型无候选（技能/攻防输入不可复现该伤害）")
                        } else {
                            damage_diag.clone()
                        };
                        break;
                    }
                    let next = match &staged {
                        None => Some(damage_core::damage_reverse::solutions_from_partial_observation(
                            stat, &cands, iv_max,
                        )),
                        Some(sols) => {
                            Some(damage_core::damage_reverse::filter_solutions_by_stat_candidates(
                                sols, stat, &cands,
                            ))
                        }
                    };
                    match next {
                        Some(filtered) if !filtered.is_empty() => staged = Some(filtered),
                        _ => {
                            all_applied = false;
                            fail_detail = format!(
                                "{stat:?} 与现存解集无交集（候选 {} 个，现存解 {}）",
                                cands.len(),
                                staged.as_ref().map_or(0, |s| s.len())
                            );
                            break;
                        }
                    }
                }
                if all_applied {
                    belief.solutions = staged;
                    belief.applied += 1;
                    belief.last_reason.clear();
                    observe_result_json("applied", "", Some((belief, extremes_now(belief))))
                } else {
                    belief.contradictions += 1;
                    // ADR-401 批A（乘区证据）：观测超出模型可达区间 ⇒ 记一条 obs/模型 比值
                    // 证据（属性信念保留旧解，证据与结论分离，L1-019）。
                    if let Some(obs) = damage_observation {
                        if let Some(range) = obs.model_range {
                            let skill_name =
                                v.get("skill_name").and_then(|x| x.as_str()).unwrap_or("");
                            belief.multiplier_evidence.record(skill_name, obs.observed, range);
                        }
                    }
                    belief.last_reason = format!("contradiction（{fail_detail}；保留旧信念）");
                    // ADR-514 D3：预设与观测矛盾计数；连续 ≥2 次弃 seed——清解集与标记，
                    // 下条观测从 None 路径重新生成（与 wasm 同名同义）。
                    if belief.seed_source.is_some() {
                        belief.seed_contradictions += 1;
                        if belief.seed_contradictions >= 2 {
                            let evicted_source = belief.seed_source.take().unwrap_or_default();
                            belief.solutions = None;
                            belief.last_reason = format!(
                                "belief seed evicted（source={evicted_source}，矛盾 {} 次；弃置预设，待观测重建）",
                                belief.seed_contradictions
                            );
                            let reason = belief.last_reason.clone();
                            return observe_result_json(
                                "contradiction",
                                &reason,
                                Some((belief, extremes_now(belief))),
                            );
                        }
                    }
                    let reason = belief.last_reason.clone();
                    observe_result_json("contradiction", &reason, Some((belief, extremes_now(belief))))
                }
            }
            Err(reason) => {
                belief.rejected += 1;
                belief.last_reason = reason.clone();
                observe_result_json("rejected", &reason, Some((belief, extremes_now(belief))))
            }
        }
    }

    /// 信念读取（D6；与 wasm `battle_enemy_belief_summary` 同名同义）。
    /// 无会话/无精灵 → `{}`。
    pub fn enemy_belief_summary(side_idx: usize, pet_slot: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = session_lock();
        let Some(sess) = guard.as_ref() else {
            return "{}".to_string();
        };
        enemy_belief_summary_in(sess, side_idx, pet_slot)
    }

    /// [enemy_belief_summary] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn enemy_belief_summary_in(sess: &SessionState, side_idx: usize, pet_slot: usize) -> String {
        let side = side_idx.min(1);
        let Some(pet) = sess.state.sides.get(side).and_then(|s| s.pets.get(pet_slot)) else {
            return "{}".to_string();
        };
        let belief = sess.enemy_beliefs.get(&(side, pet_slot));
        let (
            solutions,
            applied,
            contradictions,
            rejected,
            last_reason,
            evidence,
            nc_counts,
            shadow,
            seed_source,
            seed_contradictions,
        ) = match belief {
            Some(b) => (
                b.solutions.as_ref(),
                b.applied,
                b.contradictions,
                b.rejected,
                b.last_reason.clone(),
                Some(&b.multiplier_evidence),
                Some(&b.not_comparable_by_reason),
                Some((b.shadow_applied, b.shadow_contradictions, b.shadow_last_range)),
                b.seed_source.clone(),
                b.seed_contradictions,
            ),
            None => (None, 0, 0, 0, String::new(), None, None, None, None, 0),
        };
        let extremes = solutions.and_then(|s| belief_extremes_json(&pet.spec.base_stats, s));
        // ADR-112 批：加点配置摘要（性格候选 + 逐维个体区间）随 summary 透出。
        let configs = solutions.and_then(|s| belief_configs_json(s));
        let mut out = serde_json::json!({
            "side": side,
            "pet_slot": pet_slot,
            "pet_name": pet.spec.name,
            "has_belief": solutions.is_some(),
            "solution_count": solutions.map_or(0, |s| s.len()),
            "applied": applied,
            "contradictions": contradictions,
            "rejected": rejected,
            "last_reason": last_reason,
            "extremes": extremes,
            "configs": configs,
            // ADR-514 D2/D3：预设 seed 来源留痕 + 与观测矛盾计数（加法字段）。
            "seed_source": seed_source,
            "seed_contradictions": seed_contradictions,
            // ADR-445 D5：与 wasm 同形（不可比分原因计数 + 等级门影子）。
            "not_comparable": nc_counts.cloned().unwrap_or_default(),
            "shadow": shadow
                .map(|(a, c, r)| serde_json::json!({
                    "would_apply": a,
                    "would_contradict": c,
                    "last_range": r,
                }))
                .unwrap_or_else(|| serde_json::json!({})),
        });
        // ADR-401 批A：乘区证据（与 wasm `enemy_belief_summary_in` 同形）。空 ⇒ 不补键。
        if let Some(ev) = evidence.filter(|e| !e.is_empty()) {
            out.as_object_mut().expect("json object").insert(
                "multiplier_evidence".into(),
                serde_json::json!({
                    "samples": ev.len(),
                    "over": ev.over_count(),
                    "under": ev.under_count(),
                    "over_median_ratio": ev.over_median_ratio(),
                    "under_median_ratio": ev.under_median_ratio(),
                    "items": ev
                        .samples()
                        .iter()
                        .map(|s| serde_json::json!({
                            "skill": s.skill,
                            "observed": s.observed,
                            "model_min": s.model_min,
                            "model_max": s.model_max,
                            "over": s.over,
                            "ratio": s.ratio(),
                        }))
                        .collect::<Vec<_>>(),
                }),
            );
        }
        out.to_string()
    }

    /// E8（ADR-206 D3/D8）：速度线数据（某侧 6 槽；与 wasm `battle_speed_line`
    /// 同名同义）。已知侧出精确 `speed`；未知侧出 `theory_min/max` 与
    /// `belief_min/max`（观测收窄）。客户端禁自算（L1-018）。
    pub fn speed_line(side_idx: usize) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return "[]".to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return "[]".to_string();
        };
        speed_line_in(sess, side_idx)
    }

    /// [speed_line] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn speed_line_in(sess: &SessionState, side_idx: usize) -> String {
        let side = side_idx.min(1);
        let solutions_for = |slot: usize| -> Option<&[damage_core::stat_reverse::NatureSolution]> {
            sess.enemy_beliefs
                .get(&(side, slot))
                .and_then(|b| b.solutions.as_ref())
                .map(|v| v.as_slice())
        };
        let points = boundary_common::speed::speed_points(&sess.state, side, &solutions_for);
        boundary_common::speed::speed_points_json(&points)
    }

    /// 敌方配置信念整体撤回（ADR-112 防线4 · 与 wasm `battle_reset_enemy_beliefs`
    /// 同名同义）：清空全部 `enemy_beliefs`（解集 + 对账计数归零），会话其余状态不动。
    /// 撤回 = 删观测台账条目 → 本函数 → 存活观测按序重放。无会话 → false。
    pub fn reset_enemy_beliefs() -> bool {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let mut guard = session_lock();
        match guard.as_mut() {
            Some(sess) => reset_enemy_beliefs_in(sess),
            None => false,
        }
    }

    /// [reset_enemy_beliefs] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn reset_enemy_beliefs_in(sess: &mut SessionState) -> bool {
        sess.enemy_beliefs.clear();
        true
    }

    /// ADR-514 D2：注入敌方培养预设（单解 seed；与 wasm 同名同义镜像）。
    /// 同槽重复注入 = 更新预设（覆盖解集并清零 seed_contradictions）；矛盾 ≥2 次弃置。
    /// 越界即拒：`side ∈ 0..=1`（0=我方 1=敌方）、`pet_slot` 须在该侧队伍内
    /// （判据与 `enemy_belief_summary_in` 的 `sides[side].pets.get(slot)` 同界）。
    pub fn battle_seed_enemy_belief(
        side: usize,
        pet_slot: usize,
        nature: String,
        iv_hp: i32,
        iv_attack: i32,
        iv_magic_attack: i32,
        iv_defense: i32,
        iv_magic_defense: i32,
        iv_speed: i32,
        source: String,
    ) -> Result<String, String> {
        let parsed_nature = damage_core::try_parse_nature_modifier_strict(&nature)
            .ok_or_else(|| format!("nature 无法解析: {nature}"))?;
        for (field, value) in [
            ("iv_hp", iv_hp),
            ("iv_attack", iv_attack),
            ("iv_magic_attack", iv_magic_attack),
            ("iv_defense", iv_defense),
            ("iv_magic_defense", iv_magic_defense),
            ("iv_speed", iv_speed),
        ] {
            if !(0..=60).contains(&value) {
                return Err(format!("{field} 越界: {value}（合法范围 0..=60）"));
            }
        }
        if source.trim().is_empty() {
            return Err("source 不能为空".to_string());
        }
        // 越界校验①：side 仅 0=我方 / 1=敌方。写入路径不静默钳制（区别于
        // enemy_belief_summary_in 的 `side.min(1)` 读取口径），越界直接拒绝。
        if side > 1 {
            return Err(format!("side 越界: {side}（合法 0..=1）"));
        }
        let mut guard = session_lock();
        let Some(sess) = guard.as_mut() else {
            return Err("no session".to_string());
        };
        // 越界校验②：pet_slot 判据与 `enemy_belief_summary_in` 同界——该侧队伍
        // `pets` 内须存在（summary 对越界槽返回 `{}`，seed 写入路径改为显式拒绝，
        // 不给不存在的槽建信念）。
        let pet_count = sess.state.sides.get(side).map(|s| s.pets.len()).unwrap_or(0);
        if pet_slot >= pet_count {
            return Err(if pet_count == 0 {
                format!("pet_slot 越界: {pet_slot}（该侧无精灵，无合法槽位）")
            } else {
                format!(
                    "pet_slot 越界: {pet_slot}（该侧队伍 {pet_count} 只，合法 0..={max}）",
                    max = pet_count - 1
                )
            });
        }
        let response_source = source.clone();
        let belief = sess.enemy_beliefs.entry((side, pet_slot)).or_default();
        belief.solutions = Some(vec![damage_core::stat_reverse::NatureSolution {
            nature: parsed_nature,
            per_stat_ivs: [
                vec![iv_hp],
                vec![iv_attack],
                vec![iv_magic_attack],
                vec![iv_defense],
                vec![iv_magic_defense],
                vec![iv_speed],
            ],
        }]);
        belief.seed_source = Some(source);
        belief.seed_contradictions = 0;
        Ok(serde_json::json!({
            "status": "seeded",
            "seed_source": response_source,
            "solutions": 1,
        })
        .to_string())
    }

    /// 屏显单次伤害 → 完整伤害换算（值①，含连击数）。
    ///
    /// **当前实际实现效果**（L1-018：换算落 Rust，Android 只传屏显原值）：
    /// - 连击数与实时结算**同源**：调 [battle_core::SkillPhaseResolver::derive_hit_count]
    ///   （已抽取的连击规则单一真相源，实时结算路径与预览路径共用），禁止旁路复制规则；
    /// - `total_damage = displayed_single × hit_count`；非连击技能 hit_count = 1 →
    ///   `total_damage == displayed_single`（屏显本身即单次伤害，见 D8）；
    /// - `hp_percent = total_damage / defender.max_hp × 100`（受击方取当前会话状态，
    ///   与 [preview_skill_damages_v2] 的 `defender.max_hp` 同源），保留一位小数。
    ///
    /// 返回 JSON：`{ "hit_count": u32, "total_damage": i32, "hp_percent": f64 }`。
    /// 无活动会话 / `side_idx` 越界 / 技能下标越界 / 技能为状态或防御类（无屏显伤害）
    /// → `"{}"`（调用方按「无实测值」处理，不报错）。
    pub fn resolve_displayed_damage(
        side_idx: usize,
        skill_index: usize,
        displayed_single: i32,
    ) -> String {
        // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
        let guard = match session().lock() {
            Ok(g) => g,
            Err(_) => return "{}".to_string(),
        };
        let Some(sess) = guard.as_ref() else {
            return "{}".to_string();
        };
        resolve_displayed_damage_in(sess, side_idx, skill_index, displayed_single)
    }

    /// [resolve_displayed_damage] 的显式会话实现（不碰全局；老导出与句柄版共用同一份逻辑）。
    fn resolve_displayed_damage_in(
        sess: &SessionState,
        side_idx: usize,
        skill_index: usize,
        displayed_single: i32,
    ) -> String {
        let state = &sess.state;
        let engine = &sess.engine;
        let attacker_side = side_idx.min(1);
        let attacker = state
            .sides
            .get(attacker_side)
            .and_then(|s| s.pets.get(s.current_idx));
        let Some(attacker) = attacker else {
            return "{}".to_string();
        };
        // 状态 / 防御类技能无屏显伤害，换算无意义（对齐 calculate_skill_damage 早退口径）。
        // 索引空间 = 行动技能面（含共鸣授予的愿力冲击，与合法动作 / 预览同源）。
        let skills = battle_core::engine::runtime_skills_for_side(state, attacker_side);
        let Some(skill) = skills.get(skill_index) else {
            return "{}".to_string();
        };
        if skill.is_status() || skill.is_defense() {
            return "{}".to_string();
        }
        let defender_side = state.opponent_index(attacker_side);
        let defender_max_hp = state
            .sides
            .get(defender_side)
            .map(|s| s.current_pet().max_hp)
            .unwrap_or(0);
        let hit_count =
            battle_core::SkillPhaseResolver::derive_hit_count(state, engine, attacker_side, skill)
                .max(1);
        let total_damage = displayed_single.saturating_mul(hit_count);
        let hp_percent = if defender_max_hp > 0 {
            (total_damage as f64 / defender_max_hp as f64 * 1000.0).round() / 10.0
        } else {
            0.0
        };
        serde_json::json!({
            "hit_count": hit_count,
            "total_damage": total_damage,
            "hp_percent": hp_percent,
        })
        .to_string()
    }

    // paused_awaiting_input：单点实现移至 boundary_common::snapshot（模块 use 导入）。

    /// 基于**当前会话状态**搜索最佳动作（P1-15 · 全保真入口）。
    ///
    /// 与 [crate::search_best_action]（外部快照重播种，r4 后只能按特性初始能量
    /// 规划）不同：直接在当前进行中会话的 [BattleState] 上跑 MCTS，**保留运行时
    /// 能量 / HP / 增益减益 / 状态效果全量信息**，供「对战中军师建议」等需要
    /// 当前回合实际状态的场景使用。
    ///
    /// 实现要点（L1-015）：先克隆状态再做 MCTS，不在借用上反复读状态。
    /// **锁粒度（ADR-329 1b）**：锁只在克隆期间持有——MCTS 会跑数百毫秒，持锁会
    /// 阻塞采集侧的协议注入；句柄版同理（取快照即放锁）。
    /// 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入 → None。
    pub fn search_current_state(side_idx: usize, ai_grade: &str) -> Option<String> {
        // ADR-329 1b：老导出退化为「取默认全局 → 取快照 → 放锁搜索」（1b-4 删除）。
        let out = {
            let guard = session().lock().ok()?;
            search_snapshot(guard.as_ref()?, side_idx)
        };
        search_from_snapshot(out, side_idx, ai_grade)
    }

    /// 取「当前局面搜索」的快照（暂停/技能面未标定 ⇒ `Done(None)`）。
    fn search_snapshot(sess: &SessionState, side_idx: usize) -> SnapshotOutcome<BattleState> {
        if paused_awaiting_input(&sess.state) {
            return SnapshotOutcome::Done(None);
        }
        // ADR-263：推测面不得进入决策（Android 浮窗单动作主卡入口）。
        if !boundary_common::advisor::side_skill_face_calibrated(&sess.state, side_idx.min(1)) {
            return SnapshotOutcome::Done(None);
        }
        // ADR-588：把暂存的敌方能力等级种子进搜索克隆（会话态 sess.state 保持恒空）。
        let mut state = sess.state.clone();
        battle_core::protocol_effects::seed_enemy_stat_stages(
            &mut state,
            &sess.enemy_stat_stages,
        );
        SnapshotOutcome::Ready(state)
    }

    /// 由快照跑 MCTS（不碰会话、不持锁）。
    fn search_from_snapshot(
        out: SnapshotOutcome<BattleState>,
        side_idx: usize,
        ai_grade: &str,
    ) -> Option<String> {
        let state = match out {
            SnapshotOutcome::Done(v) => return v,
            SnapshotOutcome::Ready(s) => s,
        };
        // ADR-122 P3-2（E-11 收敛）：单动作主卡是**军师建议**语义——关前置启发式
        // （击杀优先/紧急换人），与五区块（battle_advisor 纯估值）同源同义；
        // AI 对手/自博弈机体仍走 build_mcts_agent 默认（启发式开），强度口径不变。
        let mut agent = crate::build_mcts_agent(ai_grade).without_frontier_heuristics();
        let action = agent.search(&state, side_idx.min(1))?;
        Some(crate::ai_bridge::battle_action_to_json(&action, true).to_string())
    }
}

/// 开启一局本地对战。
///
/// [snap_json]：简化战斗快照 JSON（双方各 6 槽，含六项属性/技能）。
/// [ai_grade]：AI 等级（"Free"/"Standard"/"Elite"）。
/// 返回初始状态 JSON（双方全量宠物 + 日志）；失败返回 null（异常信息抛到 Kotlin）。
#[uniffi::export]
fn battle_start(snap_json: String, ai_grade: String) -> Option<String> {
    // ADR-459 D4：新局复位失同步守卫（与 wasm `battle_start` 对齐；降级不跨局）。
    // 旧实现只在 `begin_new_game_epoch` 复位 ⇒ 本地对战/训练局会带着上一局的降级态。
    desync_reset();
    battle_session::start(&snap_json, &ai_grade).ok()
}

/// 提交玩家动作并执行一回合。
///
/// [action_json]：`{"type":"use_skill","skill_index":0}` / `{"type":"switch_pet","pet_index":1}`
/// / `{"type":"resonance_only"}`。AI 动作由 Rust 内 MCTS 决策。
/// 返回回合结果 JSON：`{ turn, sides, winner, log, finished }`；失败返回 null。
#[uniffi::export]
fn battle_step(action_json: String) -> Option<String> {
    battle_session::step(&action_json).ok()
}

/// 左右互搏：提交双方手动动作并执行一回合（DebugBattle 手动双操作）。
///
/// [side0_action_json] / [side1_action_json]：双方动作 JSON
/// （`use_skill` / `switch_pet` / `resonance_only` / `wait`），两侧均不做 AI 决策，
/// 对齐 Flutter DebugBattlePage 双栏手动操作语义。
/// 返回回合结果 JSON：`{ turn, sides, winner, log, finished }`；失败返回 null。
#[uniffi::export]
fn battle_step_both(side0_action_json: String, side1_action_json: String) -> Option<String> {
    battle_session::step_both(&side0_action_json, &side1_action_json).ok()
}

/// 结束当前对局（清空 Rust 会话）。
#[uniffi::export]
fn battle_end() -> bool {
    battle_session::end()
}

/// 对局开始前导入历史对手行为记录（P0-6 · AC-02）。
///
/// [records_json]：`[{context_key, action_key, timestamp}, ...]`（由对局结束
/// `export_experience_records` 导出、Kotlin 持久化的历史记录）。应在 `battle_start`
/// 之后、首个 `battle_step` 之前调用；空串/空数组仅重建空库。无活动会话返回 false。
#[uniffi::export]
fn load_experience_records(records_json: String) -> bool {
    battle_session::load_experience(&records_json)
}

/// 对局结束导出本局新增对手行为记录（P0-6 · AC-02，Kotlin 对局结束落本地持久化）。
///
/// 返回 `[{context_key, action_key, timestamp}, ...]` JSON；无新增返回空串。
/// 消费语义（take_records），应在 `battle_end` 前调用一次。
#[uniffi::export]
fn export_experience_records() -> String {
    battle_session::export_experience()
}

/// 合并全局先验经验库（P1-16 · BC-2，对齐参考端 mergeFrom(0.3) 冷启动口径）。
///
/// 在 `load_experience_records`（分组记录）之后调用：把 [records_json]（全量历史，
/// 同一 JSON 契约）按 [decay_factor]（参考端口径 0.3）衰减并入会话经验库。
/// 无活动会话 / 解析失败返回 false。
#[uniffi::export]
fn merge_experience_records(records_json: String, decay_factor: f64) -> bool {
    battle_session::merge_experience_prior(&records_json, decay_factor)
}

/// 生成当前会话的 AI 军师建议（P0-8 · AC-06，对齐 Flutter MctsBattleAdvisor）。
///
/// 数据源 = 会话当前状态 + 会话内敌方倾向后验（全保真，P1-15 会话态语义）。
/// 返回五区块 JSON（snake_case）：
/// ```json
/// {"turn": 2, "situation_summary": "...", "risk_alert": "..."|null,
///  "my_recommendation": {"best_action": "...", "win_rate": 0.8, "reason": "...",
///    "alternatives": [{"name": "...", "win_rate": 0.6}],
///    "mixed_strategy": {"动作名": 0.3}, "action_win_rates": {...},
///    "long_term_win_rate": 0.75},
///  "enemy_prediction": {"confidence": 0.6,
///    "predictions": [{"name": "...", "probability": 0.5, "threat_level": "high"}]},
///  "tendency": {"primary_style": "aggressive", "primary_label": "强攻型",
///    "primary_probability": 0.4, "secondary_style": "stall", ...,
///    "confidence": "low", "suggestion": "..."}}
/// ```
/// 无活动会话 / 已分胜负 → null（军师仅在战斗中请求）。
///
/// **ADR-306 W2 门禁**：引擎已失同步并耗尽自愈 ⇒ 返回**显式门禁对象**（`gated: true`），
/// 不再输出任何"看起来正常"的建议（禁止静默 null——那是「建议不可用但没人知道」）。
#[uniffi::export]
fn session_advice() -> Option<String> {
    if let Some(gate) = desync_advice_gate() {
        return Some(gate);
    }
    battle_session::advice()
}

// ══════════════════════════════════════════════
//  ADR-306 W2：引擎↔协议失同步守卫（决策单点在 battle-core::desync_guard）
// ══════════════════════════════════════════════

/// 失同步守卫（进程级；新局 `desync_reset()` 复位——降级不跨局）。
fn desync_guard() -> &'static std::sync::Mutex<battle_core::desync_guard::DesyncGuard> {
    static G: std::sync::OnceLock<std::sync::Mutex<battle_core::desync_guard::DesyncGuard>> =
        std::sync::OnceLock::new();
    G.get_or_init(|| std::sync::Mutex::new(battle_core::desync_guard::DesyncGuard::new()))
}

/// 新局复位（由 `begin_new_game_epoch` 单点调用）。
pub(crate) fn desync_reset() {
    let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    g.reset();
}

/// 门禁载荷（仅降级态返回）：**与 ADR-263 技能面停发同一结构**
/// （`state=unavailable` + 机读 `reason`），额外带回合落差，客户端按码呈现。
fn desync_advice_gate() -> Option<String> {
    let g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    if !g.is_degraded() {
        return None;
    }
    let d = g.last();
    Some(boundary_common::advisor::engine_desync_payload(
        d.map(|d| d.engine_turn).unwrap_or(0),
        d.map(|d| d.protocol_round).unwrap_or(0),
        d.map(|d| d.delta).unwrap_or(0),
        d.map(|d| d.heal_attempts).unwrap_or(0),
    ))
}

/// **回合收束点对账**（ADR-306 W2 唯一触发点；由 `ingest_batch` 在回合收束时调用）。
///
/// 锁序：guard → session（与 `session_advice` 门禁一致；禁止反向）。
/// 返回结论 JSON（诊断用；调用方可忽略）。
pub(crate) fn reconcile_desync(protocol_round: u32) -> String {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    // 会话锁只覆盖「取引擎回合」一段并随即释放：锁序必须是 session → 释放 → guard
    // （禁止反向；与 session_advice 门禁同序，否则 ABBA 死锁）。故显式实现收
    // 「已取出的引擎回合」而非会话借用。
    let engine_turn = {
        let sess = battle_session::session_lock();
        match sess.as_ref() {
            Some(s) => s.state.turn as i64,
            // 引擎未起局：不构成「失同步」（没有可对账的对象，L1-019 不猜）。
            None => return "{}".to_string(),
        }
    };
    reconcile_desync_in(engine_turn, protocol_round)
}

/// [reconcile_desync] 的显式实现（不碰会话全局；收引擎回合，避免持会话锁取 guard）。
pub(crate) fn reconcile_desync_in(engine_turn: i64, protocol_round: u32) -> String {
    let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    // 2026-11-10：走「回合收束点」入口——引擎 turn = 下一回合指针、协议 round = 最后
    // 收束回合，两者差 1 是编号口径差、不是失同步（直接相减会让第 4 回合整局误降级）。
    let d = g.observe_round_close(engine_turn, protocol_round as i64, now_usec());
    serde_json::to_string(&d).unwrap_or_else(|_| "{}".to_string())
}

/// 失同步守卫快照（面板 / sessionTrace / 诊断；含最近 16 条留痕）。
#[uniffi::export]
fn session_desync_json() -> String {
    let g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
    g.snapshot_json()
}

/// 手动对账一次（平台在自行确认了回合收束时主动触发；幂等）。
///
/// 正常链路由 `ingest_batch` 自动触发；本导出给「采集与引擎不同进程/不同节拍」的
/// 场景留显式入口，避免平台各自复刻判定（L1-016）。
#[uniffi::export]
fn session_desync_observe(protocol_round: u32) -> String {
    reconcile_desync(protocol_round)
}

/// 技能是否为「明暗分支选择」技能（查询全局技能效果注册表）。
///
/// 供 Android 操作面板决定是否为该技能展示明/暗分支选择（对齐 Flutter
/// SkillEffectRegistry.resolve(name).isChoiceSkill）。
#[uniffi::export]
fn is_choice_skill(skill_name: String) -> bool {
    battle_session::is_choice_skill(&skill_name)
}

/// LLM 军师上下文组装（ADR-071 S1 → 2026-10-04 FFI 能力层补齐，ADR-082 余项收口）。
///
/// 与 wasm `advisor_context` 同源（组装逻辑 = `battle_ai::advisor_context_request`
/// 双端单点，L1-016）；Android 经 **JSON 通道**消费（输入/输出均 JSON 字符串）：
/// - [input_json]：`AdvisorContextRequestInput` 契约（enemy_config_source / mode /
///   include_engine_prior / engine_advice / opponent_prior / revealed_skills /
///   revealed_traits / popular_builds / history_lines / max_history；缺省走 serde default）。
/// - 返回：`LlmContextDocument` JSON（`system_prompt` / `user_prompt` / `stats` /
///   `g_prompt_version` 等，前端直送 BYOK 链）；无活动会话 / 入参解析失败 /
///   我方技能面未校准（ADR-263 硬闸，与 wasm 同源）→ null。
///   （wasm 未校准返回带原因 `Err`；FFI 沿用本导出既有 `Option` 契约返回 `None`。）
///
/// ⚠️ 深度档双侧伤害预览在函数内**先于会话锁**取得（preview 自持锁，不可重入）。
#[uniffi::export]
fn advisor_context(input_json: String) -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let inp: battle_ai::advisor_context_request::AdvisorContextRequestInput =
        serde_json::from_str(&input_json).ok()?;
    // 深度档伤害预览：preview 自持会话锁——必须先于下方锁调用（与 wasm 同序）。
    let deep_preview = if inp.mode == "deep" {
        battle_session::preview_skill_damages_v2(0)
    } else {
        String::new()
    };
    let enemy_preview = if inp.mode == "deep" {
        battle_session::preview_skill_damages_v2(1)
    } else {
        String::new()
    };
    let guard = battle_session::session_lock();
    advisor_context_in(guard.as_ref()?, &inp, &deep_preview, &enemy_preview)
}

/// [advisor_context] 的显式会话实现（不碰全局、不再取锁）。
///
/// 预览串由调用方**先于会话借用**取好传入（preview 自持锁，借用内再取会自锁）。
pub(crate) fn advisor_context_in(
    sess: &battle_session::SessionState,
    inp: &battle_ai::advisor_context_request::AdvisorContextRequestInput,
    deep_preview: &str,
    enemy_preview: &str,
) -> Option<String> {
    // ADR-263 / L2-010：与 wasm 同一硬闸——技能面未校准时停止组装上下文，
    // 避免 LLM 按推测面推荐未携带技能；返回 None（与无会话/解析失败同形）。
    if boundary_common::advisor::skill_face_uncalibrated_payload(&sess.state).is_some() {
        return None;
    }
    // ADR-459 P2-1：技能回合态真值缺口 ⇒ 与 wasm 同源停止组装讲解/深度上下文。
    if boundary_common::advisor::state_incomplete_payload(&sess.state, &sess.skill_runtime_truth)
        .is_some()
    {
        return None;
    }
    // ADR-459 P1-2：与 wasm 同源——失同步降级期停止组装讲解/深度上下文。
    if desync_advice_gate().is_some() {
        return None;
    }
    let mut req = battle_ai::advisor_context_request::build_session_request_with_engine(
        &sess.state,
        &sess.engine,
        &sess.battle_log,
        &sess.enemy_model,
        inp,
        deep_preview,
        enemy_preview,
    );
    // ADR-487 Batch C：附加只读信念快照（公开观测可见性；旧调用方缺省不渲染）。
    let cfg = boundary_common::advisor::advisor_belief_host_config();
    let empty = std::collections::BTreeMap::new();
    let opp_slots = sess.observed_skill_slots.get(1).unwrap_or(&empty);
    let revision = battle_session::observe_decision_revision(sess);
    // ADR-504：与建议同口径——仅信念配置启用时携带观测候选约束（未启用 ⇒ 空）。
    let observed_stat_candidates = if cfg.enabled {
        sess.observed_stat_candidates(1)
    } else {
        Vec::new()
    };
    req.belief_snapshot = Some(boundary_common::advisor::advisor_context_belief_snapshot(
        &sess.state,
        0,
        &sess.enemy_model,
        opp_slots,
        &observed_stat_candidates,
        cfg.visibility_policy,
        &advisor_engine_rev(),
        revision,
        seed_db_hash().as_deref(),
    ));
    let doc = battle_ai::llm_context::build_context(&req);
    serde_json::to_string(&doc).ok()
}

/// 深度参与决策校验（ADR-071 S3 · D2，FFI 能力层补齐）：LLM 原始输出 → action_id
/// 合法性校验 → 合法采纳 / 回落引擎首选，并产出 DPO 偏好记录。
///
/// 与 wasm `deep_decision_validate` 同源（`battle_ai::deep_advisor` 单点）；JSON 通道：
/// 返回 `{ "status": "accepted"|"fallback", "final_action": "..."|null, "record": {...} }`；
/// 无活动会话 → null。[engine_pick]：引擎首选 action_id（`session_advice` 的
/// `my_recommendation.action_id`，2026-10-04 起结构化导出）；None 回退合法集首项。
#[uniffi::export]
fn deep_decision_validate(
    llm_output: String,
    engine_pick: Option<String>,
    enemy_config_source: String,
) -> Option<String> {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    deep_decision_validate_in(
        guard.as_ref()?,
        &llm_output,
        engine_pick.as_deref(),
        &enemy_config_source,
    )
}

/// [deep_decision_validate] 的显式会话实现（不碰全局、不再取锁）。
pub(crate) fn deep_decision_validate_in(
    sess: &battle_session::SessionState,
    llm_output: &str,
    engine_pick: Option<&str>,
    enemy_config_source: &str,
) -> Option<String> {
    let legal = battle_ai::deep_advisor::legal_actions(&sess.state, 0);
    let has_seed_default = enemy_config_source != "protocol";
    // ADR-107：决策时刻状态指纹（DPO 样本可追溯锚，随 record 透出）。
    let fingerprint = battle_ai::deep_advisor::state_fingerprint(&sess.state);
    let (status, record) = battle_ai::deep_advisor::validate_deep_decision(
        llm_output,
        &legal,
        engine_pick,
        has_seed_default,
        Some(&fingerprint),
    );
    let status_str = match status {
        battle_ai::deep_advisor::DecisionStatus::Accepted => "accepted",
        battle_ai::deep_advisor::DecisionStatus::Fallback => "fallback",
    };
    serde_json::to_string(&serde_json::json!({
        "status": status_str,
        "final_action": record.final_action,
        "record": record,
    }))
    .ok()
}

/// KO 回合数（含聚能补偿，ADR-107）：纯函数直通 `damage_core::ko_turns_with_focus`
/// （roco-sandbox MIT 移植，源注记见彼）。`None` = 无法 KO。
#[uniffi::export]
fn ko_turns_with_focus(best_damage: i32, defender_hp: i32, energy_cost: i32) -> Option<u32> {
    damage_core::ko_turns_with_focus(best_damage, defender_hp, energy_cost)
}

/// 技能明/暗分支描述（E8）。
///
/// 返回 `[明分支描述, 暗分支描述]`（各可能为空）；非选择技能返回空数组。
/// 供 Android 明暗选择弹窗展示（对齐 Flutter SkillEffect.getChoiceDescription）。
#[uniffi::export]
fn choice_skill_descriptions(skill_name: String) -> Vec<String> {
    battle_session::choice_skill_descriptions(&skill_name)
}

/// 编码当前会话战斗状态为 312 维特征（ADR-027，state_snapshot）。
///
/// [side_idx]：视角方索引（0/1）。返回 `base64(f64 LE 字节序, 312×8 字节)`，
/// 与 Flutter/TFLite 训练侧 state_snapshot 解码格式一致；无活动会话 → 空串。
/// 应在 battle_start 之后、battle_end 之前逐回合调用（本地对局逐回合特征采集）。
#[uniffi::export]
fn encode_state_features(side_idx: u32) -> String {
    battle_session::encode_state_features(side_idx as usize)
}

/// 预计伤害预览（自动悬浮助手核心接口）。
///
/// 遍历我方（home 方）当前出战精灵的每个技能，依据敌方当前出战精灵计算预计伤害。
/// 复用 Rust 战斗引擎真实公式（effective_stats 实时属性 + damage-core 全量伤害
/// + 注入克制表），保证预览与实际结算一致。返回 JSON 数组字符串；无活动会话 → `[]`。
#[uniffi::export]
fn preview_skill_damages() -> String {
    battle_session::preview_skill_damages()
}

/// 预计伤害预览 v2（双侧视角 + 配置不确定性范围）。
///
/// [side_idx]：视角方（0 = 我方技能打敌方当前出战；1 = 敌方技能打我方当前出战）。
/// 返回 JSON 数组：`[{ index, name, power, type, category, damage, hp_percent,
/// hp_percent_min, hp_percent_max, is_choice_skill, hit_count }, ...]`。
/// `damage` = 单次伤害 × 连击段数（段数引擎派生，非连击恒 1，2026-10-11 统一口径）。
///
/// 实际实现效果（2026-09-10 改造）：
/// - `hp_percent` = 最可能伤害百分比（当前会话状态，敌方按开局注入的最佳匹配配置演算）；
/// - `hp_percent_min/max`：
///   - `side_idx=0` → 受击方（敌方）**未知配置 Rust 内部全枚举**
///     （生命/物防/魔防 IV `{0,42,48,54,60}` × 30 档性格 = 3750 组合/技能）演算的
///     伤害百分比极值；快照未注入种族值（`base_stats`）时回退旧
///     `battle_set_enemy_variants` 注入通道（旧客户端兼容）；
///   - `side_idx=1` → 受击方 = 我方真值，配置确定 → min = max = most（不做枚举）；
/// - 无活动会话 / 视角方未在局 → `[]`。
#[uniffi::export]
fn preview_skill_damages_v2(side_idx: u8) -> String {
    battle_session::preview_skill_damages_v2(usize::from(side_idx))
}

/// 替补入场预估（ADR-383；wasm `battle_bench_entry_preview` 同名同义）。
///
/// 若现在把 `pet_idx` 的替补换上：触发入场特性 → 必要时假设进化之力 →
/// 按引擎真实公式逐技能预估。只读，不改真实对局。
///
/// 返回 `BenchEntryPreview` JSON（snake_case）：`supported/reason/projected_level/
/// base_level/trait_name/original_trait_name/changed/assumed_evolution/
/// branch_pending/incoming_multiplier/rows[]`；无活动会话 → `supported=false`。
#[uniffi::export]
fn bench_entry_preview(side_idx: u32, pet_idx: u32, assume_evolution: bool) -> String {
    battle_session::bench_entry_preview(side_idx as usize, pet_idx as usize, assume_evolution)
}

/// 阿布「心愿入场 → 首领化守护」纯规则预览（计算器用，无需战斗会话）。
///
/// 返回 `{entry_level,gained_levels,attack_multiplier,capped,fragile_below_80}`。
/// 规则常量全部取自引擎特性实现（L1-018），UI 不复制数值。
#[uniffi::export]
fn wish_guardian_preview(base_level: i32, cost3_count: i32, transformed: bool) -> String {
    let preview = boundary_common::preview::wish_guardian_preview(
        base_level,
        cost3_count,
        transformed,
    );
    serde_json::to_string(&preview).unwrap_or_else(|_| "{}".to_string())
}

/// 愿力冲击呈现视图（ADR-313；wasm `battle_wish_strike_view` 同名同义）。
///
/// [side_idx]：0 = 我方 / 1 = 敌方；[confirmed]：true = 我方确证通道（引擎/协议已确认
/// 携带愿力强化 + 系别血脉），false = 敌方威胁投影（**不读敌方血脉**，D5）。
///
/// [inputs_json] 只承载客户端观测事实：`{"bloodElement","resonance",
/// "evolutionObserved","healObserved","observedElement","tieSeed"}`；缺键按缺省（不猜）。
///
/// 返回项：`{side,available,index,name,power,energy_cost,type,category,carried,
/// element_source,excluded_reason,usable,assumed,damage,hp_percent,hp_percent_min,
/// hp_percent_max,counter_damage,counter_hp_percent,counter_hp_percent_min,
/// counter_hp_percent_max,counter_condition}`。
/// `available=false` 时带 `excluded_reason`（`leader_bloodline` / `resonance_unknown` /
/// `resonance_is_evolution_power` / `resonance_is_photosynthesis_heal` / `no_bloodline`）。
#[uniffi::export]
fn wish_strike_view_json(side_idx: u8, confirmed: bool, inputs_json: String) -> String {
    battle_session::wish_strike_view(usize::from(side_idx), confirmed, &inputs_json)
}

/// E2（ADR-206 D6）：敌方候选技能威胁排序（三段威胁分取最大，threat 降序）。
///
/// [candidates_json] = `[SnapSkill 形状]`（候选池由数据层传入：E3 的 7 技闭集 −
/// 已观测 ＋ 常见/威胁/随机分组；引擎不联网）。返回
/// `[{index,name,category,power,energy_cost,damage,hp_percent,counter_capable,
/// threat_score,threat_reasons[]}]`；无会话/无出战 → `[]`。
#[uniffi::export]
fn rank_enemy_skill_candidates(side_idx: u8, candidates_json: String) -> String {
    battle_session::rank_enemy_skill_candidates(usize::from(side_idx), &candidates_json)
}

/// E4（ADR-206 D4）：敌方动作价值表（wasm `battle_enemy_action_values` 同名同义薄壳）。
#[uniffi::export]
fn enemy_action_values_json() -> Option<String> {
    battle_session::enemy_action_values()
}

/// ADR-244 D2：阵亡/脱离**补位候选**（wasm `battle_switch_options` 同名同义薄壳）。
///
/// 返回 `{available, side, deadPet, source, note, candidates[{pet, petIndex, hpPct,
/// speed, fainted, placeholder, winRate}]}`；`available=false` 时带 `reason`。
/// **无价值网时 `winRate` 为 null 且 `source="unranked"`**——消费端必须显示「不排名」，
/// 禁止用其他口径补一个胜率（L1-019）。
#[uniffi::export]
fn battle_switch_options_json() -> Option<String> {
    battle_session::switch_options()
}

/// E8（ADR-206 D3/D8）：速度线数据（wasm `battle_speed_line` 同名同义薄壳）。
#[uniffi::export]
fn speed_line_json(side_idx: u8) -> String {
    battle_session::speed_line(usize::from(side_idx))
}

/// **对局验收 scorecard**（A1~A10，契约 `acceptance_score/v1`）。
///
/// 入参 = 一局证据（`AcceptanceInput` JSON：协议真值 + UI 实际渲染值 + 建议/伤害样本
/// + 终局/通道/稳定性事实）；出参 = scorecard（每指标 `status/value/numerator/
/// denominator/threshold/reason`）。
///
/// 铁律：`denominator == 0` ⇒ `unknown`（或 `not_applicable`），**绝不显示达标**——
/// 「没样本」与「样本全对」是两件事（L1-019）。详见
/// `boundary_common::acceptance` 模块文档与 `docs/契约_对局验收指标_v1.md`。
///
/// 解析失败 ⇒ `{"error":"invalid_input"}`（显式失败，不伪造一份全绿报告）。
#[uniffi::export]
fn acceptance_score_json(input_json: String) -> String {
    match serde_json::from_str::<boundary_common::acceptance::AcceptanceInput>(&input_json) {
        Ok(input) => {
            serde_json::to_string(&boundary_common::acceptance::evaluate(&input))
                .unwrap_or_else(|_| r#"{"error":"serialize_failed"}"#.to_string())
        }
        Err(e) => {
            eprintln!("[acceptance] 输入解析失败: {e}");
            r#"{"error":"invalid_input"}"#.to_string()
        }
    }
}

/// **号位与传动面板**（wasm `battle_skill_board` 同名同义薄壳）。
///
/// [side_idx]：0 = 我方 / 1 = 敌方（home 侧口径）；[pet_idx]：该侧宠物下标（含替补）。
/// 返回 JSON：`{side,petIndex,petName,isActive,slotOrderFrozen,turn,order,skills,
/// previewOrders,previewNames,lastTransmissionChanges,transmissionConsumed,…}`；
/// 无会话 / 越界 / 无技能 ⇒ `None`。
#[uniffi::export]
fn skill_board_json(side_idx: u8, pet_idx: u32) -> Option<String> {
    battle_session::skill_board(usize::from(side_idx), pet_idx as usize)
}

/// **传动（技能槽轮换）模拟**（ADR-335；与 wasm `battle_transmission_simulate` 同名同义）。
///
/// 入参 JSON：`{initialValues:[…], skillNames:[…], maxRounds:5, lockedSlots:[…],
/// overrides:{pos:val}}`；出参 JSON：`{"ok":true,"simulation":{…}}` 或
/// `{"ok":false,"error":"…"}`（不 panic）。
///
/// 无会话依赖（工具页独立计算）。实现单点 = `boundary_common::transmission`，
/// 复用引擎 `transmission_calculator::apply_transmission`；Android 工具页由此获得
/// 与 Web/引擎完全一致的结果（旧本地实现硬编码 4 槽、无锁定/覆写、边界口径分叉）。
#[uniffi::export]
fn transmission_simulate_json(input_json: String) -> String {
    boundary_common::transmission::simulate_json(&input_json)
}

/// **触发进化之力（首领化）**——「确认即变形」入口（用户 2026-11-11 口径；
/// 与 wasm `battle_activate_evolution_power` 同名同义）。
///
/// 与「提交技能时顺带触发」不同：确认后**立即**首领化，之后照常选技能。
/// 返回 `true` = 分支进化（已挂 `pending_evolution_direction`，需再走
/// `resolve_evolution` 选方向）；`false` = 已直接变形或失败（引擎日志已记原因）。
///
/// 逻辑单点 = `BattleEngine::activate_evolution_power`（与共鸣阶段同源，L1-016）。
#[uniffi::export]
fn activate_evolution_power(side_idx: u8) -> bool {
    // 实现单点在 `battle_session::activate_evolution_power`（会话锁与状态访问留在该模块内）
    battle_session::activate_evolution_power(usize::from(side_idx))
}

/// **愿力冲击变体事实**（与 wasm `battle_wish_strike_fact` 同名同义）。
///
/// 口径（`protocol_wire::battle_creatures` 头注释）：**只出事实不出标签**——
/// `dam_type` → 系别名的映射归消费层（各端类型表），核心不产中文（L1-007）。
/// 返回 `{"kind":"core"|"counter","damType":N}`；非变体 ⇒ `None`。
///
/// 此前桌面在 TS 里用 `skillId - 7700001 + 2` **自行重算**同一事实（L1-016 违反），
/// 本导出即其收敛入口。
#[uniffi::export]
fn wish_strike_fact_json(skill_id: u32) -> Option<String> {
    let id = u64::from(skill_id);
    if let Some(dam_type) = protocol_wire::battle_creatures::wish_strike_dam_type(id) {
        return Some(format!(r#"{{"kind":"core","damType":{dam_type}}}"#));
    }
    protocol_wire::battle_creatures::wish_strike_counter_dam_type(id)
        .map(|dam_type| format!(r#"{{"kind":"counter","damType":{dam_type}}}"#))
}

/// E1（ADR-206 D6）：假设技能三场景预览（wasm 同名同义薄壳）。
#[uniffi::export]
fn preview_skill_variants(
    attacker_side: u8,
    skill_json: String,
    defense_candidates_json: String,
) -> String {
    battle_session::preview_skill_variants(
        usize::from(attacker_side),
        &skill_json,
        &defense_candidates_json,
    )
}

/// 屏显单次伤害 → 完整伤害换算（值①，悬浮助手浮窗）。
///
/// [side_idx]：0 = 我方技能区 / 1 = 敌方技能区。
/// [skill_index]：视角方当前出战精灵的技能槽位序号（与 `previewSkillDamagesV2` 的 index 对齐）。
/// [displayed_single]：OCR 屏显的**单次**伤害原始整数（连击数由引擎派生，禁止客户端乘算，L1-018）。
///
/// 返回 JSON：`{ "hit_count", "total_damage", "hp_percent" }`；
/// 无活动会话 / 下标越界 / 状态或防御类技能 → `"{}"`。
#[uniffi::export]
fn resolve_displayed_damage(side_idx: u8, skill_index: u32, displayed_single: i32) -> String {
    battle_session::resolve_displayed_damage(
        usize::from(side_idx),
        skill_index as usize,
        displayed_single,
    )
}

/// 敌方配置信念观测事件（ADR-097 P2 · 与 wasm `battle_observe_enemy_event` 同名同义）。
///
/// 三通道合一（[event_json]）：
/// - 公共：`{ type:"damage"|"totals"|"speed", side, pet_slot, iv_max? }`；
/// - damage：`+ { direction:"attacker"|"defender", skill_name, observed_damage,
///   hit_count?, our_pet_slot?, enemy_stages?: { attack?/magic_attack?/defense?/magic_defense? } }`
///   （observed_damage = 协议/人工观测整数总量）；
/// - totals：`+ { totals:{六维} }`（0x0102 素材）；
/// - speed：`+ { ordering:"enemy_first"|"our_first", our_speed,
///   enemy_stages?: { speed? } }`（闭区间语义；`enemy_stages.speed` 按引擎同源
///   ±10/层折进比较基准，ADR-588 §3，缺键保持旧行为不折算）。
///
/// 返回 `{ status:"applied"|"contradiction"|"rejected", reason, belief:{...} }`
/// （矛盾 = 保留旧信念 + 计数留痕；belief 为观测后快照）。无会话 → rejected。
#[uniffi::export]
fn observe_enemy_event(event_json: String) -> String {
    battle_session::observe_enemy_event(&event_json)
}

/// 敌方配置信念读取（ADR-097 P2 · 与 wasm `battle_enemy_belief_summary` 同名同义）：
/// 解集计数 + 逐维两极 + 对账计数。无会话 / 无该精灵 → `{}`。
/// `previewSkillDamagesV2` 的 min/max 在信念存在时自动消费其两极（P3 D4）。
#[uniffi::export]
fn enemy_belief_summary(side_idx: u8, pet_slot: u32) -> String {
    battle_session::enemy_belief_summary(usize::from(side_idx), pet_slot as usize)
}

/// 敌方配置信念整体撤回（ADR-112 防线4 · 与 wasm `battle_reset_enemy_beliefs` 同名同义）：
/// 清空全部敌方信念（解集+计数归零），会话其余状态不动。撤回 = 删观测台账条目 →
/// 本函数 → 存活观测按序重放。无会话 → false。
#[uniffi::export]
fn reset_enemy_beliefs() -> bool {
    battle_session::reset_enemy_beliefs()
}

/// 敌方信念预设 seed 注入错误（UniFFI 0.28 不支持 `String` 直抛，须用可抛枚举；
/// 与 `FfiLineupError` / `FfiFlowError` 同惯例）。
#[derive(Debug, uniffi::Error)]
pub enum FfiBeliefSeedError {
    /// 性格无法解析 / 个体越界 / source 空白 / 无活动会话（消息透传调用方）。
    Message(String),
}

impl std::fmt::Display for FfiBeliefSeedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FfiBeliefSeedError::Message(m) => write!(f, "{m}"),
        }
    }
}

/// ADR-514 D2：注入敌方培养预设（单解 seed；与 wasm `battle_seed_enemy_belief`
/// 同名同义，严格校验不静默兜底）。
///
/// [nature]：三段式性格名（如 "胆小 速度+ 物攻-"）；六个 iv 各 0..=60；
/// [source]：预设来源留痕（非空白）；[side] ∈ 0..=1（0=我方 1=敌方）；
/// [pet_slot] 须在该侧队伍内（与 `enemy_belief_summary` 同界）。成功返回
/// `{"status":"seeded","seed_source":...,"solutions":1}`。
/// 任一校验失败 / 无会话 → Err（消息与 wasm 侧逐字一致）。
#[uniffi::export]
fn battle_seed_enemy_belief(
    side: u8,
    pet_slot: u32,
    nature: String,
    iv_hp: i32,
    iv_attack: i32,
    iv_magic_attack: i32,
    iv_defense: i32,
    iv_magic_defense: i32,
    iv_speed: i32,
    source: String,
) -> Result<String, FfiBeliefSeedError> {
    battle_session::battle_seed_enemy_belief(
        usize::from(side),
        pet_slot as usize,
        nature,
        iv_hp,
        iv_attack,
        iv_magic_attack,
        iv_defense,
        iv_magic_defense,
        iv_speed,
        source,
    )
    .map_err(FfiBeliefSeedError::Message)
}

/// 写入敌方精灵配置变体（伤害范围数据源）。
///
/// [pet_idx]：引擎侧敌方队伍顺序索引（`startEngine` 后 Kotlin 已按首发置顶重排）。
/// [variants_json]：`[{ hp, attack, magic_attack, defense, magic_defense, speed }, ...]`
/// （Kotlin 用 calculatePetStats 算好的最终六维；个体配置属客户端信息，L1-018）。
/// 返回是否写入成功（无活动会话 / 解析失败 → false，预览自动退化为无范围）。
#[uniffi::export]
fn battle_set_enemy_variants(pet_idx: u32, variants_json: String) -> bool {
    battle_session::set_enemy_variants(pet_idx as usize, &variants_json)
}

/// 技能槽回写（横幅/技能面板确认的真实技能 → 引擎技能槽）。
///
/// 实际实现效果：把 OCR 确认的真实技能替换进 `side_idx` 侧 `pet_idx` 精灵的
/// `slot_idx` 槽（spec.skills 与 carried_skills_override 双写，展示/演算同源），
/// 供「敌方技能槽为猜测种子导致横幅动作无法匹配 → 引擎永不推进」的根治：
/// 回写后横幅动作即可按槽位索引推进，引擎演算也用真实技能。
///
/// [skill_json]：`SnapSkill` 契约（基础字段 name/power/type/category/priority/energy_cost
/// + 判定字段 max_hits/has_additional_effects/transmission/has_burst/counter_type/
/// is_combo/is_interrupt/is_charge_skill/is_swift/is_common；缺键即默认值）。
/// 成功返回替换后的完整状态 JSON（Kotlin 直接刷新浮窗），失败返回 null。
#[uniffi::export]
fn battle_replace_runtime_skill(
    side_idx: u8,
    pet_idx: u32,
    slot_idx: u32,
    skill_json: String,
) -> Option<String> {
    battle_session::replace_runtime_skill(
        usize::from(side_idx),
        pet_idx as usize,
        slot_idx as usize,
        &skill_json,
    )
}

/// **整面**写入某侧某宠的携带技能面（覆盖槽 0..n，多余槽截断）。
///
/// 与 `battle_replace_runtime_skill` 的差异 = 面级重建：不残留引擎原有的图鉴学习面 /
/// 进化追加尾巴（2026-11-01 实机「技能变图鉴兜底」根因）。与 WASM `set_carried_skills`
/// 同名同义（L1-012）。
///
/// **面板呈现真值**（`panel_snapshot/v2`；v1 2026-11-03 P2.1 → v2 = ADR-351 P2
/// 2026-11-17 表B B1~B9/B12 上收 + 中文显示串〔拍板1〕）。
///
/// 入参 = 采集层已抽出的事实（JSON，`PanelInput` 契约，camelCase）：
/// `{epoch, turn, engineActive, my:[{slot,name,formUid,onField,hp,hpMax,skills,skillsKind}], enemy:[...]}`
/// —— **各端适配器负责把本端原始状态折算成事实**（Android 从探针 `roster/creature/liveHp/
/// skillPools` 折算，桌面从 `BattleTruth` 折算），本函数只做归属与缺口标注。
/// v2 新增输入全部可选带默认（speedRows/damageRatioRows/rounds/advisor 等，
/// `core/protocol-wire/src/panel_display.rs`）——**v1 形态的旧调用 JSON 原样可解析**
/// （§6.2 向后兼容，P3 由各端装配方填充）。
///
/// 出参 = `PanelSnapshot` JSON：每字段 `{value, source, reason}` 三态；v2 新增
/// 出战显示下标 / 速度行 / 伤害折算 / 配置五槽 / HP 拼串 / 回合动态文案 / 占位过滤
/// 显示面 / 军师行 / 未揭示阈值 / buff 分桶（v1 字段行为逐字不变）。
/// **UI 只允许渲染本快照，禁止再自行合并各源**（L1-003 / L1-016）。
///
/// 解析失败 ⇒ `{}`（消费端按「模型不可用」显示，不回落裸 OCR）。
#[uniffi::export]
fn panel_snapshot_json(input_json: String) -> String {
    match serde_json::from_str::<protocol_wire::panel_truth::PanelInput>(&input_json) {
        Ok(input) => serde_json::to_string(&protocol_wire::panel_truth::build(&input))
            .unwrap_or_else(|_| "{}".to_string()),
        Err(e) => {
            eprintln!("[panel_truth] 输入解析失败: {e}");
            "{}".to_string()
        }
    }
}

/// **受击威胁表**（面板用 KO 回合表，单点实现 `boundary_common::panel_content`）。
///
/// 入参 `items_json` = 引擎伤害预览行（`[{name,damage,hpPercentMin,hpPercentMax}]`）；
/// `my_hp` = 受击方**当前** HP（`null`/≤0 = 未知 ⇒ 不发明区间与 KO 回合）。
///
/// 出参 = `[{name,damage,min,max,hpPctMin,hpPctMax,koTurns}]`，已按伤害降序截断前 4。
/// **两端禁止再排序/截断/换单位**（L1-016）；与军师用的 `battle_rank_enemy_skill_candidates`
/// （三段威胁分）语义不同，勿混用。
#[uniffi::export]
fn threat_ko_rows_json(items_json: String, my_hp: Option<i32>) -> String {
    match serde_json::from_str::<Vec<boundary_common::panel_content::ThreatPreviewItem>>(
        &items_json,
    ) {
        Ok(items) => serde_json::to_string(&boundary_common::panel_content::threat_ko_rows(
            &items, my_hp,
        ))
        .unwrap_or_else(|_| "[]".to_string()),
        Err(e) => {
            eprintln!("[panel_content] 威胁表输入解析失败: {e}");
            "[]".to_string()
        }
    }
}

/// **防御候选解析**（对侧可能挡下的防御技 + 减伤），单点实现
/// `boundary_common::panel_content::resolve_defense_candidates`。
///
/// 入参：
/// - `source`：技能面来源（`protocol`/`observed`/`engine`/`learnset`/`usage`/`imported`），
///   未知值降级为「无来源」，不报错丢整块；
/// - `actual_json` / `pool_json`：实际携带面 / 携带率候选表（同形状
///   `[{name,category,type,reduction,counter?,count,share}]`）；
/// - `assume_exact`：我方专用——`engine` 来源是否按「实际携带」处理。
///
/// 出参 = `{candidates:[{name,type,reduction,counter?,count,share,observed,prefill}],exact,label}`；
/// `label` 是**机读枚举**（`actual_confirmed` 等），文案由各端资源出（L1-007）。
#[uniffi::export]
fn defense_candidates_json(
    source: String,
    actual_json: String,
    pool_json: String,
    assume_exact: bool,
) -> String {
    let actual: Vec<boundary_common::panel_content::DefenseCandidateInput> =
        serde_json::from_str(&actual_json).unwrap_or_default();
    let pool: Vec<boundary_common::panel_content::DefenseCandidateInput> =
        serde_json::from_str(&pool_json).unwrap_or_default();
    let resolution = boundary_common::panel_content::resolve_defense_candidates(
        boundary_common::panel_content::SkillFaceSource::parse(&source),
        &actual,
        &pool,
        assume_exact,
    );
    serde_json::to_string(&resolution).unwrap_or_else(|_| "{}".to_string())
}

/// [skills_json]：`SnapSkill` 数组 JSON（1..=7 条）。空数组 / 超 7 条 / 解析失败 /
/// 无活动会话 → null。
#[uniffi::export]
fn battle_set_carried_skills(
    side_idx: u8,
    pet_idx: u32,
    skills_json: String,
) -> Option<String> {
    battle_session::set_carried_skills(
        usize::from(side_idx),
        pet_idx as usize,
        &skills_json,
    )
}

/// 对局中「原位补槽」：把某侧某槽的精灵整体替换为识别 / 修正出的确定精灵。
///
/// 实际实现效果（2026-09-10 悬浮助手对局补槽）：
/// - **占位保位**：`battle_start` 时面板按 6 槽下发（未定槽以 `is_placeholder`
///   占位），引擎数组长度与槽序恒定；本接口只做**原位替换**，不追加、不改长度。
///   `pet_idx` 越界 → null；
/// - 用快照 `SnapPet` 契约重建该槽，初始能量 / 能量上限 / 生命百分比由会话内
///   `TraitRegistry` 派生（L1-018，与开局初始化同源）；`is_placeholder` 随入参
///   `pet_json` 落定（通常 false）→ 该槽恢复正常参战、纳入换人候选与 AI 决策；
/// - 该槽原有运行时状态（增益 / 能量 / 冷却）随重建清空；用于「改错」覆盖时
///   同样按初始态重建（语义 = 以修正真值为准）；
/// - 同步刷新技能池，槽位身份（`instance_id` / 数组下标）保持不变。
///
/// [side_idx]：0 = 我方、1 = 敌方（P0-9 敌方增量识别也走本接口真注入）。
/// [pet_idx]：该侧已存在的槽位下标（引擎侧队伍顺序，与 `battle_set_enemy_variants`
/// 同口径）。
/// [pet_json]：`SnapPet` 契约 JSON（含 `is_placeholder`，缺省 false）。
/// 成功返回替换后的完整状态 JSON（Kotlin 直接刷新浮窗），失败返回 null。
#[uniffi::export]
fn battle_upsert_side_pet(side_idx: u8, pet_idx: u32, pet_json: String) -> Option<String> {
    battle_session::upsert_side_pet(usize::from(side_idx), pet_idx as usize, &pet_json)
}

/// 协议实时真值注入（ADR-183 批5 窄口径）：HP / 最大 HP / 能量 / 阵亡 / 名字 / **等级（ADR-338）**。
///
/// 实际实现效果：把协议观测到的**标量真值**写进当前引擎会话，让伤害预估/军师基于真实
/// 血量与存活判定计算。阵亡按引擎规则源扣命格并置 `faint_accounted`（与 `process_faints`
/// 单一计账点对齐，防双扣）。`level`（`0x131a state.f91` 当前有效等级，可选）写
/// `level_truth`，压过引擎等级规则通道——冥古龙降级后伤害预估按实际等级。未覆盖项
/// （改名台账/实例锚/吸血 buff/效果映射/出战位）见
/// [battle_session::apply_protocol_live] 文档，登记 DBT-PROTO-025。
///
/// [json]：`{"myIndex":0,"sides":{"my":[{"slot","name","hp","hpMax","energy","fainted","level"}],"enemy":[...]}}`
/// 返回回执 JSON（`applied/faintsAccounted/nameChanged/revived/winnerCleared/levelTruthSet`）；无会话 ⇒ null。
#[uniffi::export]
fn battle_apply_protocol_live(json: String) -> Option<String> {
    battle_session::apply_protocol_live(&json)
}

/// 当前引擎会话状态 JSON（**只读**；ADR-429 批 1：合成式基座的供数入口）。
///
/// 实际实现效果：返回 [`battle_session::state_to_json`] 的完整状态视图——与
/// `battle_start` / `battle_step_both` 返回值同构（同一单点 `boundary_common::state_json`），
/// 供协议真值注入后（回合收束点）刷新面板与重启军师，替代旧的「step 回放返回值」通道。
/// 无活动会话 ⇒ null（不构造空兜底，L1-019）。持锁只覆盖序列化段，无计算。
#[uniffi::export]
fn battle_state_json() -> Option<String> {
    let guard = battle_session::session_lock();
    let sess = guard.as_ref()?;
    Some(battle_session::state_to_json(&sess.state).to_string())
}

/// 本回合**合法动作全集**（JSON 信封；`actions` 为空 = 无会话）。
///
/// **契约 v2（ADR-298 D4-1）**：返回 `{turn, state_fingerprint, actions:[...]}`，
/// 不再是裸数组。消费端必须把 `turn + state_fingerprint` 与 `advice`
/// （`ActionRecommendationOut.turn/state_fingerprint`）比对——**不一致 = 两者不是
/// 同一决策点，丢弃建议并显示「待重算」**，不得沿用旧快照（DBT-ML-014 / ADR-298 D4）。
///
/// 语义单源 = 引擎 `battle_core::engine::LegalActionGenerator`（经
/// `battle_ai::deep_advisor::legal_actions` 投影）：动作形态含
/// 技能 / 技能＋共鸣 / 换人 / 换人＋共鸣 / 仅共鸣 / 等待（仅眩晕时），合法性闸（冷却、能量门槛、
/// 蓄力锁定、禁足、随机精灵限制、槽位禁用、防御共享锁定等）全部由引擎裁定；
/// 技能索引空间 = `runtime_skills`（携带 → 聚能 → 授予技能），明/暗选择技能展开为
/// 两个变体。此处只做：① JSON 化；② 追加 `affordable`（`当前能量 >= 能耗`，
/// 仅提示用——引擎仍会拒绝不可支付项）。
///
/// `action_id` 词法见 `battle_ai::deep_advisor::action_id_for`
/// （例：`use_skill:3:light+resonance` / `switch_pet:1+resonance`）。
///
/// 与 AI 军师的区别：军师是**搜索结果**（最优动作 + 五段分析），本接口是**全集清单**
/// （玩家自查「这回合我到底能做哪些」）。
#[uniffi::export]
fn battle_legal_actions_json(side_idx: u8) -> String {
    // ADR-329 1b：老导出退化为「取默认全局 → 转调显式实现」（1b-4 删除）。
    let guard = battle_session::session_lock();
    let Some(sess) = guard.as_ref() else {
        return r#"{"turn":null,"state_fingerprint":null,"actions":[]}"#.to_string();
    };
    battle_legal_actions_json_in(sess, side_idx)
}

/// [battle_legal_actions_json] 的显式会话实现（不碰全局、不再取锁）。
pub(crate) fn battle_legal_actions_json_in(
    sess: &battle_session::SessionState,
    side_idx: u8,
) -> String {
    let side = usize::from(side_idx).min(1);
    let decision_turn = Some(sess.state.turn);
    let decision_fp = Some(battle_ai::deep_advisor::state_fingerprint(&sess.state));
    let energy = sess
        .state
        .sides
        .get(side)
        .and_then(|s| s.pets.get(s.current_idx))
        .map(|p| p.energy)
        .unwrap_or(0);
    // ADR-263 D4：技能面可信度随行动下发（未校准 ⇒ 面板标「引擎推演，不代表已携带」）。
    let face_calibrated = sess
        .state
        .sides
        .get(side)
        .and_then(|s| s.pets.get(s.current_idx))
        .map(|p| p.skill_face_calibrated())
        .unwrap_or(false);
    let rows: Vec<serde_json::Value> = battle_ai::deep_advisor::legal_actions(&sess.state, side)
        .into_iter()
        .map(|a| {
            // ★ 2026-11-13 局8：**能耗口径统一到 effective**。
            // 合法性闸（legal_action_generator）用 effective，但动作行此前展示/判定都用
            // 图鉴基础值 ⇒ 减耗到 0 的技能仍被标「能量不足 7」（实机冲撞）。
            // 这里用与闸同源的 `preview_effective_energy_cost` 覆盖，二者从此不可能不一致。
            let eff_cost = a
                .skill_index
                .map(|idx| {
                    battle_core::engine::skill_phase_resolver::SkillPhaseResolver::preview_effective_energy_cost(
                        &sess.state, &sess.engine, side, idx,
                    )
                })
                .unwrap_or(a.energy_cost);
            serde_json::json!({
                "action_id": a.action_id,
                "label": a.label,
                "energy_cost": eff_cost,
                "note": a.note,
                // ADR-244 D1：回合外补位（阵亡/脱离强制换人，不占本回合）
                "is_forced_switch": a.is_forced_switch,
                "affordable": energy >= eff_cost,
                "skill_face_calibrated": face_calibrated,
                // 批 1（ADR-353）：训练槽位（action_slot v1，61 槽）——与 wasm 同名导出
                // 同行同义（L1-012）；None = 不在 v1 槽表（Wait/越界）。
                "slot": a.slot,
            })
        })
        .collect();
    serde_json::to_string(&serde_json::json!({
        "turn": decision_turn,
        "state_fingerprint": decision_fp,
        "actions": rows,
    }))
    .unwrap_or_else(|_| r#"{"turn":null,"state_fingerprint":null,"actions":[]}"#.to_string())
}

/// 搜索**当前会话状态**下的最佳动作（P1-15 · 全保真入口）。
///
/// 与 [search_best_action]（外部快照重播种，r4 后只能按特性初始能量规划）不同：
/// 直接在已进行的本地对战会话（battle_start 建立的会话）当前状态上跑 MCTS，
/// **保留运行时能量 / HP / 增益减益 / 状态效果全量信息**，供「对战中军师建议」
/// 等需要当前回合实际状态的场景使用（Web battleAdvice / Android 悬浮助手同款）。
///
/// [side_idx]：己方索引（0 或 1）。
/// [ai_grade]：AI 等级（"Free" / "Standard" / "Elite"，决定算力预算）。
/// 返回 BattleAction JSON（`use_skill` / `switch_pet` / `resonance_only` / `wait`）；
/// 无活动会话 / 已分胜负 / 引擎暂停等待玩家输入时返回 null。
#[uniffi::export]
fn search_best_action_on_session(side_idx: u8, ai_grade: String) -> Option<String> {
    battle_session::search_current_state(usize::from(side_idx), &ai_grade)
}

/// 将战斗状态编码为定长特征向量（312 维，= StateEncoder::K_TOTAL_DIMENSION）。
///
/// [state_json]：历史入参，已废弃不再解析（BattleState 无 serde derive，
/// 签名保留 ABI 兼容）。实际编码 = **当前 FFI 会话**的实时 BattleState
///（与 `battle_session::encode_state_features` base64 版同源）。
/// [side_idx]：视角方索引（0 或 1）。
///
/// 无活动会话 / 非法 side_idx → 空向量（此前恒返全零 TODO 桩，Kotlin 拿到
/// 全零特征不报错——审计 P1 修复）。
#[uniffi::export]
fn encode_battle_state(state_json: String, side_idx: u8) -> Vec<f64> {
    let _ = state_json;
    battle_session::encode_state_features_raw(usize::from(side_idx))
}

// ══════════════════════════════════════════════
//  图像识别（委托 battle-ai image_recognition）
// ══════════════════════════════════════════════

/// 加载头像模板数据到全局识别管线。
///
/// [index_json] `head_template_index.json` 的完整内容（JSON 字符串）。
/// [bin_data] `head_templates.bin` 的完整内容（48×48 灰度数据连续存储）。
///
/// 返回成功加载的模板数量。仅在首次调用时生效（OnceLock 语义），
/// 后续调用静默忽略。必须在 `recognize_lineup()` 之前调用以启用头像匹配。
///
/// 实际实现效果：
/// - 解析 index_json 中的 entries（petName / form / phash / offset / length）
/// - 按 offset+length 从 bin_data 切片出 48×48 灰度数据
/// - 构建 AvatarTemplate 列表存入全局 RecognitionPipeline.same_source_templates
/// - 验证 templateSize == 48，phash 十六进制解析
///
/// ✅ 符合 L1-012（FFI 边界显式隔离，集中于本 crate）
/// ✅ 符合 L1-013（前端经 FFI 传入数据，不直接访问文件系统）
#[uniffi::export]
fn init_templates(index_json: String, bin_data: Vec<u8>) -> u32 {
    let mut p =
        battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new();
    match p.load_templates_from_bytes(&index_json, &bin_data) {
        Ok(count) => {
            // OnceLock::set 仅首次成功，后续调用静默忽略
            PIPELINE.set(Mutex::new(p)).ok();
            eprintln!(
                "[loy_showdown_ffi::init_templates] 成功加载 {} 个头像模板",
                count
            );
            count as u32
        }
        Err(e) => {
            eprintln!(
                "[loy_showdown_ffi::init_templates] 模板加载失败: {}",
                e
            );
            0
        }
    }
}

/// 加载掩码模板数据到全局识别管线（ADR-033 Phase 2）。
///
/// [index_json] `head-templates_template_index.json` 的完整内容（JSON 字符串）。
/// [bin_data] `head-templates_templates.bin` 的完整内容（每模板 4608 字节 =
/// 2304 字节灰度 + 2304 字节掩码连续存储）。
///
/// 返回成功加载的模板数量；0 表失败（资产损坏 / 版本不符）。
/// 与 [init_templates] 同构，但额外将管线 `use_masked` 置 true，使
/// `recognize_lineup()` 走掩码匹配路径。
///
/// 实际实现效果：
/// - 复用/创建全局 PIPELINE（get-or-init：若曾 init_templates 则在其上增量加载，
///   保留 same_source_templates 供 B10 回落到同源路径；否则新建空管线）
/// - 解析 index_json entries（petName / form / phash / offset / length / colorFingerprint）
/// - 按 offset+length 切片出灰度+掩码，构建 MaskedAvatarTemplate 列表
/// - 加载成功才置 `use_masked=true`；失败保持 false 且不崩溃（B10 回退同源路径）
///
/// ✅ 符合 L1-012（FFI 边界显式隔离，集中于本 crate）
/// ✅ 符合 L1-013（前端经 FFI 传入数据，不直接访问文件系统）
#[uniffi::export]
fn init_masked_templates(index_json: String, bin_data: Vec<u8>) -> u32 {
    let p = PIPELINE.get_or_init(|| {
        Mutex::new(
            battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new(),
        )
    });
    let mut pipeline = p.lock().unwrap_or_else(|e| e.into_inner());
    match pipeline.load_masked_templates_from_bytes(&index_json, &bin_data) {
        Ok(count) => {
            pipeline.set_use_masked(true);
            eprintln!(
                "[loy_showdown_ffi::init_masked_templates] 成功加载 {} 个掩码模板",
                count
            );
            count as u32
        }
        Err(e) => {
            // B10：失败不崩溃，保持 use_masked=false（回到 init_templates 同源路径）。
            eprintln!(
                "[loy_showdown_ffi::init_masked_templates] 掩码模板加载失败: {}",
                e
            );
            0
        }
    }
}

/// **合并附加样本索引**（识别域训练闭环 M3 产物：`head-templates_template_extra_v*.json|bin`）。
///
/// 与 [init_masked_templates] 同构（L1-012：跨语言接口同形），但走**合并**语义：
/// - 基础索引不动，附加条目追加为额外同源模板；
/// - **缺 `colorFingerprint` 的条目跳过**（不拿近似值污染粗筛，L1-019），跳过数经日志留痕；
/// - 失败（JSON/长度/越界）⇒ 返回 0 并保持当前管线不变（安全降级，绝不破坏已加载的基础索引）。
///
/// 返回实际合并条数（0 = 未合并，调用方可据此判断"产物是否生效"）。
#[uniffi::export]
fn init_extra_masked_templates(index_json: String, bin_data: Vec<u8>) -> u32 {
    let p = PIPELINE.get_or_init(|| {
        Mutex::new(
            battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new(),
        )
    });
    let mut pipeline = p.lock().unwrap_or_else(|e| e.into_inner());
    match pipeline.merge_masked_templates_from_bytes(&index_json, &bin_data) {
        Ok((merged, skipped)) => {
            eprintln!(
                "[loy_showdown_ffi::init_extra_masked_templates] 合并 {merged} 条（跳过 {skipped} 条缺 colorFingerprint）"
            );
            merged as u32
        }
        Err(e) => {
            eprintln!(
                "[loy_showdown_ffi::init_extra_masked_templates] 附加索引合并失败（保持基础索引不变）: {e}"
            );
            0
        }
    }
}

/// 场景类型 → 协议字符串（供 [recognize_scene] / [recognize_scene_with_regions] 复用）。
fn scene_type_to_string(scene: battle_ai::image_recognition::scene_detector::SceneType) -> String {
    use battle_ai::image_recognition::scene_detector::SceneType;
    match scene {
        SceneType::StarterSelect => "starter_select".to_string(),
        SceneType::Battle4Skills => "battle_4skills".to_string(),
        SceneType::Battle7Skills => "battle_7skills".to_string(),
        SceneType::BattleResult => "battle_result".to_string(),
        SceneType::Unknown => "unknown".to_string(),
    }
}

/// 识别截图场景类型（不带区域 OCR 结果）。
///
/// [ocr_text] OCR 识别出的完整文本内容。
/// [in_battle] 对局上下文门禁（调用方对局会话状态：首发 / 对战中 / 结算态为真）。
/// 无区域文本时结算分支不可能命中，仅为与带区域版本保持同一契约而透传。
/// 返回场景类型字符串：
/// - "starter_select"：首发选择界面
/// - "battle_4skills"：对战界面（4 技能）
/// - "battle_7skills"：对战界面（7 技能）
/// - "battle_result"：对局结算界面（2026-09-18 起以 `battle_result_aux_1_icon` 为唯一判据）
/// - "unknown"：无法识别
#[uniffi::export]
fn recognize_scene(ocr_text: String, in_battle: bool) -> String {
    let detector = battle_ai::image_recognition::scene_detector::SceneDetector;
    scene_type_to_string(detector.detect(&ocr_text, 0, 0, in_battle))
}

/// 识别截图场景类型（带区域 OCR 结果）。
///
/// 与 [recognize_scene] 的区别：额外传入 [region_texts_json]，使场景检测能消费
/// 区域 OCR 文本，用于：
/// - 区分 4/7 技能（`skill_5_name` / `battle7_skill_5_name` 区域非空 → 7 技能）
/// - 判定结算界面：唯一判据 = `battle_result_aux_1_icon` 感叹号图标标记非空
///   （客户端颜色匹配后以 "!" 写入），且 [in_battle] 为真。aux_2「我方战况」标题
///   有时游戏并不显示、`winner_player_name` 对局中会被顶部 UI 文本污染，
///   二者仅作佐证，不参与判定（2026-09-18 用户裁定）。
///
/// [region_texts_json] 键为区域 ID（如 "skill_5_name"），值为该区域 OCR 文本。
/// 格式：`{"skill_5_name":"魔法增效", ...}`；为空串则退化为 [recognize_scene]。
/// [in_battle] 为对局上下文门禁（非对局画面一律不采信图标信号，防误判锁定识别链路）。
#[uniffi::export]
fn recognize_scene_with_regions(
    ocr_text: String,
    region_texts_json: String,
    in_battle: bool,
) -> String {
    let detector = battle_ai::image_recognition::scene_detector::SceneDetector;
    let region_texts_owned: std::collections::HashMap<String, String> =
        if region_texts_json.is_empty() {
            std::collections::HashMap::new()
        } else {
            serde_json::from_str(&region_texts_json).unwrap_or_default()
        };
    let region_texts: std::collections::HashMap<&str, &str> = region_texts_owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    scene_type_to_string(detector.detect_with_regions(&ocr_text, &region_texts, 0, 0, in_battle))
}

/// OCR 文本繁→简归一化（名字类精确比对兜底）。
///
/// 游戏美术字体常把简体字渲染成繁体字形，OCR 按**字形**输出繁体（真机实证：
/// 「無敵戰神DQ」），而各端持有的玩家名 / 精灵名是简体，直接用 `==` 比对会
/// 静默落 draw（游戏无平局，等价于判定失败）。调用方须**对两侧同时**归一化
/// 后再比对，且仅用于比对、不得覆盖展示原文。
///
/// 单一真相源：`battle_ai::text_normalize`（L1-018）。只做繁→简单字映射，
/// 不做空白 / 标点 / 大小写 / 编辑距离（属调用方口径）。
///
/// [text] 原始 OCR 文本；返回逐字符繁→简后的文本（非繁字原样穿透）。
#[uniffi::export]
fn normalize_trad_to_simp(text: String) -> String {
    battle_ai::text_normalize::normalize_trad_to_simp(&text)
}

// ── 首发分析（ADR-032 S1：首发预测 ≠ 首发选择，纯参考呈现）──────────────

/// 首发分析输入：精灵简化规格（对应 `battle_ai::starter_selector::StarterPetSpec`）。
///
/// 字段缺省容忍（均带默认值）：识别链路给不出种族值/技能时不阻断分析，
/// 无伤害技能时评分自动走属性克制回退口径。
#[derive(serde::Deserialize)]
struct StarterPetSpecInput {
    id: String,
    #[serde(default)]
    speed: i32,
    #[serde(default)]
    attack: i32,
    #[serde(default)]
    magic_attack: i32,
    #[serde(default)]
    defense: i32,
    #[serde(default)]
    magic_defense: i32,
    #[serde(default)]
    max_hp: i32,
    #[serde(default)]
    type1: String,
    #[serde(default)]
    type2: Option<String>,
    #[serde(default)]
    skills: Vec<StarterSkillSpecInput>,
}

/// 首发分析输入：技能简化规格（category 取值 physical/magical/defense/status，默认 physical）。
#[derive(serde::Deserialize)]
struct StarterSkillSpecInput {
    #[serde(default)]
    skill_type: String,
    #[serde(default)]
    power: i32,
    #[serde(default)]
    category: String,
}

/// 首发分析输出条目（score/prob 归一化；reasons 为四维分量，供面板呈现依据）。
#[derive(serde::Serialize)]
struct StarterAnalysisEntry {
    id: String,
    score: f64,
    prob: f64,
    reasons: battle_ai::starter_heuristic::StarterScoreBreakdown,
}

/// softmax 温度：评分已归一化 [0,1]，0.15 使 Top1 概率约 30-60%（呈现层次感）。
const STARTER_SOFTMAX_TEMPERATURE: f64 = 0.15;

/// 属性克制解析（适配 StarterScorer 的 `fn(&str, &[String]) -> f64`）。
///
/// 口径与 [get_type_effectiveness] 一致；防守方多属性按乘积合并（标准克制规则），
/// 空属性串跳过。
fn starter_type_resolver(attack: &str, defends: &[String]) -> f64 {
    defends
        .iter()
        .filter(|d| !d.is_empty())
        .map(|d| get_type_effectiveness(attack.to_string(), d.clone()))
        .product()
}

/// 解析一侧阵容 JSON → StarterPetSpec（id 为空的条目剔除）。
fn parse_starter_team(
    json: &str,
) -> Result<Vec<battle_ai::starter_selector::StarterPetSpec>, String> {
    use battle_ai::starter_selector::{StarterPetSpec, StarterSkillCategory, StarterSkillSpec};
    let inputs: Vec<StarterPetSpecInput> =
        serde_json::from_str(json).map_err(|e| format!("JSON 解析失败: {e}"))?;
    Ok(inputs
        .into_iter()
        .filter(|p| !p.id.is_empty())
        .map(|p| StarterPetSpec {
            id: p.id,
            speed: p.speed,
            attack: p.attack,
            magic_attack: p.magic_attack,
            defense: p.defense,
            magic_defense: p.magic_defense,
            max_hp: p.max_hp,
            type1: p.type1,
            type2: p.type2,
            skills: p
                .skills
                .into_iter()
                .map(|s| StarterSkillSpec {
                    skill_type: s.skill_type,
                    power: s.power,
                    category: match s.category.to_lowercase().as_str() {
                        "magical" | "magic" | "special" => StarterSkillCategory::Magical,
                        "defense" | "defensive" => StarterSkillCategory::Defense,
                        "status" => StarterSkillCategory::Status,
                        _ => StarterSkillCategory::Physical,
                    },
                })
                .collect(),
        })
        .collect())
}

/// 单侧评分 + softmax 概率，按总分降序返回（供我方建议与敌方预测复用）。
fn starter_side_analysis(
    team: &[battle_ai::starter_selector::StarterPetSpec],
    opposing: &[battle_ai::starter_selector::StarterPetSpec],
) -> Vec<StarterAnalysisEntry> {
    use battle_ai::starter_heuristic::{softmax_scores, StarterScorer, StarterScoreWeights};
    let scorer = StarterScorer::new(starter_type_resolver, StarterScoreWeights::default());
    let detailed = scorer.compute_scores_detailed(team, opposing);
    let scores: std::collections::HashMap<String, f64> = detailed
        .iter()
        .map(|(k, (s, _))| (k.clone(), *s))
        .collect();
    let probs = softmax_scores(&scores, STARTER_SOFTMAX_TEMPERATURE);
    let mut entries: Vec<StarterAnalysisEntry> = detailed
        .into_iter()
        .map(|(id, (score, reasons))| StarterAnalysisEntry {
            prob: probs.get(&id).copied().unwrap_or(0.0),
            id,
            score,
            reasons,
        })
        .collect();
    entries.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    entries
}

/// 首发分析（ADR-032 S1）：四维评分 + softmax 概率分布，双方两侧输出。
///
/// 语义：首发预测 ≠ 首发选择——未进入战斗时双方首发均未知，本函数仅给参考；
/// 实际双方首发以进入战斗后场上头像识别为准（ADR-032 S2b 首帧校准）。
///
/// [my_team_json] / [enemy_team_json] 双方阵容简化 JSON 数组（字段见
///   [StarterPetSpecInput]；skills 可整体省略，缺省走属性克制回退评分）。
/// 返回 JSON：`{"myRecommend":[{id,score,prob,reasons:{offensive,defensive,
///   coverage,speed}}...],"enemyPredict":[...同构 Top-3...]}`
/// - myRecommend：我方建议（全量按评分降序，面板取 Top-2 呈现建议+备选）；
/// - enemyPredict：敌方最可能首发 Top-3（假设对手同为理性选择，敌方视角对调评分）；
/// - 任一侧解析失败/为空 → `{"error":"..."}`（Android 侧回退速度线文案，不阻断）。
#[uniffi::export]
fn starter_analysis(my_team_json: String, enemy_team_json: String) -> String {
    let (my_team, enemy_team) = match (
        parse_starter_team(&my_team_json),
        parse_starter_team(&enemy_team_json),
    ) {
        (Ok(m), Ok(e)) if !m.is_empty() && !e.is_empty() => (m, e),
        (Err(msg), _) | (_, Err(msg)) => {
            return serde_json::json!({ "error": msg }).to_string();
        }
        (m, _) => {
            // 到达此分支时两侧必为 Ok 且至少一侧为空（Err 已被上一分支拦截）。
            let side = if m.map(|t| t.is_empty()).unwrap_or(true) {
                "my_team"
            } else {
                "enemy_team"
            };
            return serde_json::json!({ "error": format!("{side} 为空") }).to_string();
        }
    };

    let my_recommend = starter_side_analysis(&my_team, &enemy_team);
    let enemy_predict = starter_side_analysis(&enemy_team, &my_team)
        .into_iter()
        .take(3)
        .collect::<Vec<_>>();

    serde_json::json!({ "myRecommend": my_recommend, "enemyPredict": enemy_predict }).to_string()
}

/// 加载数字模板（BattleCD 位图字体，离线生成器产物）。
///
/// [index_json] `{"templateSize":48,"entries":[{label,w,h,offset,length}]}`
/// [bin_data] 灰度字节拼包。仅首次成功生效（后续调用静默忽略）。
#[uniffi::export]
fn init_digit_templates(index_json: String, bin_data: Vec<u8>) -> u32 {
    let mut m = battle_ai::image_recognition::digit_matcher::DigitMatcher::default();
    match m.load(&index_json, &bin_data) {
        Ok(count) => {
            DIGIT_MATCHER.set(Mutex::new(Some(m))).ok();
            eprintln!("[loy_showdown_ffi::init_digit_templates] 成功加载 {} 个数字模板", count);
            count as u32
        }
        Err(e) => {
            eprintln!("[loy_showdown_ffi::init_digit_templates] 模板加载失败: {}", e);
            0
        }
    }
}

/// 对指定区域批量识别数字串（伤害/CD/HP 等，闭集 0-9 + '/'/'%' 自然过滤）。
///
/// [rgba_bytes] RGBA8888 原始像素。
/// [width]/[height] 截图尺寸。
/// [regions_json] `[{"id":"skill_1_damage","x":..,"y":..,"w":..,"h":..,"rotation":-6.98}]`
///   ——x/y/w/h 为**旋转前**矩形（与标定 JSON 语义一致），rotation 顺时针度（可选）。
/// 返回 `{"skill_1_damage":"379"}`；未含 id 的区域不输出。
#[uniffi::export]
fn recognize_digits(
    rgba_bytes: Vec<u8>,
    width: u32,
    height: u32,
    regions_json: String,
) -> String {
    use battle_ai::image_recognition::digit_matcher::{DigitMatcher, match_digit_line, resize_bilinear};

    let matcher_guard = DIGIT_MATCHER.get_or_init(|| Mutex::new(None));
    let matcher_lock = matcher_guard.lock().unwrap_or_else(|e| e.into_inner());
    let Some(matcher) = matcher_lock.as_ref() else {
        return String::new();
    };
    let (w, h) = (width as usize, height as usize);
    if w == 0 || h == 0 || rgba_bytes.len() < w * h * 4 {
        return String::new();
    }
    #[derive(serde::Deserialize)]
    struct Region {
        id: String,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        #[serde(default)]
        rotation: f64,
    }
    let regions: Vec<Region> = match serde_json::from_str(&regions_json) {
        Ok(r) => r,
        Err(_) => return String::new(),
    };

    let mut out = serde_json::Map::new();
    for r in &regions {
        // 校准区域（旋转前矩形）：取样输出尺寸 = 标定矩形（放大 1.3 倍插值平滑余量）
        let ow = (r.w.max(1.0)) as usize;
        let oh = (r.h.max(1.0)) as usize;
        let cx = r.x + r.w / 2.0;
        let cy = r.y + r.h / 2.0;
        let theta = r.rotation.to_radians();
        let (sin_t, cos_t) = theta.sin_cos();
        // 反旋转：目标像素 (u,v) → 源像素（绕矩形中心顺时针校正）
        let mut gray = vec![0u8; ow * oh];
        for oy in 0..oh {
            let dy0 = oy as f64 - oh as f64 / 2.0;
            for ox in 0..ow {
                let dx0 = ox as f64 - ow as f64 / 2.0;
                // R(-theta)（顺时针旋转 -r=cos、+r 符号按标定页 canvas.rotate 语义）
                let sx = cx + dx0 * cos_t + dy0 * sin_t;
                let sy = cy - dx0 * sin_t + dy0 * cos_t;
                // 双线性采样 + 灰度
                let x0 = sx.floor().clamp(0.0, (w - 1) as f64) as usize;
                let x1 = (x0 + 1).min(w - 1);
                let y0 = sy.floor().clamp(0.0, (h - 1) as f64) as usize;
                let y1 = (y0 + 1).min(h - 1);
                if sx < 0.0 || sy < 0.0 || sx >= w as f64 || sy >= h as f64 {
                    gray[oy * ow + ox] = 0;
                    continue;
                }
                let fx = sx - x0 as f64;
                let fy = sy - y0 as f64;
                let mut acc = [0f64; 3];
                for (px, py, wx, wy) in [
                    (x0, y0, 1.0 - fx, 1.0 - fy),
                    (x1, y0, fx, 1.0 - fy),
                    (x0, y1, 1.0 - fx, fy),
                    (x1, y1, fx, fy),
                ] {
                    let idx = (py * w + px) * 4;
                    acc[0] += rgba_bytes[idx] as f64 * wx * wy;
                    acc[1] += rgba_bytes[idx + 1] as f64 * wx * wy;
                    acc[2] += rgba_bytes[idx + 2] as f64 * wx * wy;
                }
                // 去底色（2026-08-29 HP 条实锤）：高饱和像素是条/O 底色（绿条
                // RGB 差 ~110，灰度化后仍 > fg 阈值，会把整个条混淆为前景），
                // 压为背景 0；白色字形饱和度≈0 保留（与 BattleCD 模板形状一致）。
                let mx = acc[0].max(acc[1]).max(acc[2]);
                let mn = acc[0].min(acc[1]).min(acc[2]);
                let g = if mx - mn > 60.0 && mx < 245.0 {
                    0.0
                } else {
                    0.299 * acc[0] + 0.587 * acc[1] + 0.114 * acc[2]
                };
                gray[oy * ow + ox] = g.round().clamp(0.0, 255.0) as u8;
            }
        }
        let digits = match_digit_line(matcher, &gray, ow, oh);
        if !digits.is_empty() {
            out.insert(r.id.clone(), serde_json::Value::String(digits));
        }
    }
    serde_json::Value::Object(out).to_string()
}

/// 识别截图中的双方阵容。
///
/// [rgba_bytes] RGBA8888 原始像素数据（非 PNG 压缩，每像素 4 字节）。
/// [width] / [height]：截图尺寸。
/// [ocr_text]：OCR 识别出的完整文本内容。
/// [regions_json]：区域定义 JSON 数组（可选，为空则仅做场景检测）。
///   格式：`[{"id":"left_pet_1_avatar","x":50,"y":100,"w":60,"h":60}, ...]`
/// [region_texts_json]：区域 OCR 结果 JSON 对象（可选，键为区域 ID，值为该区域文本）。
///   格式：`{"left_pet_1_name":"拾贝的棒棒糖味猫猫", ...}`
///   用于：① scene_detector 按技能横幅区分 4/7 技能；② 为头像 pet 填充自定义显示名。
/// [in_battle]：对局上下文门禁（调用方对局会话状态：首发 / 对战中 / 结算态为真）；
///   为假时结算分支不采信 `battle_result_aux_1_icon` 图标信号，防非对局画面误判。
///
/// 返回 JSON：
/// ```json
/// {
///   "my_team": [{"form_id":0,"pet_name":"","form_name":"","display_name":null,"skills":[],"hp_percent":null,"confidence":0.0}],
///   "enemy_team": [],
///   "scene_type": "starter_select",
///   "tier": "unknown",
///   "confidence": 0.0
/// }
/// ```
///
/// [tier] 为 §4.2 段位等级（正交维度）：`master_below`（大师以下，敌方头像区纯背景）/
/// `master_above`（大师以上，敌方头像区显示精灵卡片）/ `unknown`（非首发场景或无右侧头像区）。
#[uniffi::export]
fn recognize_lineup(
    rgba_bytes: Vec<u8>,
    width: u32,
    height: u32,
    ocr_text: String,
    regions_json: String,
    region_texts_json: String,
    in_battle: bool,
) -> String {
    // 解析区域定义（可选）
    let regions: Vec<battle_ai::image_recognition::recognition_pipeline::RegionDef> =
        if regions_json.is_empty() {
            vec![]
        } else {
            serde_json::from_str(&regions_json).unwrap_or_default()
        };

    // 解析区域 OCR 结果（可选，键为区域 ID 如 "left_pet_1_name"，值为该区域 OCR 文本）。
    // 供 scene_detector 区分技能数、以及为头像 pet 填充自定义显示名。
    let region_texts_owned: std::collections::HashMap<String, String> =
        if region_texts_json.is_empty() {
            std::collections::HashMap::new()
        } else {
            serde_json::from_str(&region_texts_json).unwrap_or_default()
        };
    let region_texts: std::collections::HashMap<&str, &str> = region_texts_owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    // 使用全局管线（若已通过 init_templates() 加载了头像模板），
    // 否则创建临时管线（空模板列表，仅做场景检测，不做头像匹配）。
    let result = if let Some(p) = PIPELINE.get() {
        let pipeline = p.lock().unwrap_or_else(|e| e.into_inner());
        pipeline.recognize_with_regions(
            &rgba_bytes,
            width,
            height,
            &ocr_text,
            &region_texts,
            &regions,
            in_battle,
        )
    } else {
        let pipeline =
            battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new();
        pipeline.recognize_with_regions(
            &rgba_bytes,
            width,
            height,
            &ocr_text,
            &region_texts,
            &regions,
            in_battle,
        )
    };

    lineup_result_to_json(result)
}

/// 将 [`LineupResult`] 序列化为与 v1 完全一致的 JSON 结构。
///
/// **实现已收敛到 battle-ai**（`recognition_pipeline::lineup_result_to_json`）：FFI（Android）
/// 与 wasm（桌面）共用同一份实现，避免两处各写一份而漂移（L1-016 / L2-011）。
/// 本包装仅为保持既有调用点（v1 `recognize_lineup` / v2 `recognize_lineup_v2`）不变。
fn lineup_result_to_json(
    result: battle_ai::image_recognition::recognition_pipeline::LineupResult,
) -> String {
    battle_ai::image_recognition::recognition_pipeline::lineup_result_to_json(&result)
}

// ── ROI 裁剪 / 预处理（ADR-034 §3.1 · Path A D1/D2/D3）──────────────

/// ROI 子图（FFI 形态，对应 `battle_ai::image_recognition::ocr_roi::RoiImage`）。
///
/// Rust 侧 `RoiImage` 为纯 Rust 类型（无 uniffi derive），此处包装为 uniffi record，
/// 使 Kotlin 直接取像素字节数组（避免 base64 / JSON 大数字数组开销，L1-015）。
#[derive(uniffi::Record)]
pub struct FfiRoiImage {
    /// RGBA8888 像素（长度恒为 `width * height * 4`）。
    pub pixels: Vec<u8>,
    /// 子图宽度（像素）。
    pub width: u32,
    /// 子图高度（像素）。
    pub height: u32,
}

/// 从整屏 RGBA 按 region 裁剪待识别区域（ADR-034 D3：裁剪语义单一真相源）。
///
/// 与 Rust `ocr_roi::crop_roi` 语义一致（边界钳制 / 越界填透明黑 / 取整规则以 Rust 实现为规范），
/// 主要供 recog_verify 重放整屏样本、后端仅能提供整屏 RGBA 的**异常兜底**场景（离线工具）。
/// 主路径（Android 早期裁剪）不调用本函数。
///
/// [rgba_bytes] 整屏 RGBA8888 字节；[screenshot_w]/[screenshot_h] 整屏尺寸；
/// [region_json] 单条 region JSON（`{"id":"left_pet_1_avatar","x":50,"y":100,"w":60,"h":60}`），
/// 为空串返回空图。
#[uniffi::export]
fn crop_roi(
    rgba_bytes: Vec<u8>,
    screenshot_w: u32,
    screenshot_h: u32,
    region_json: String,
) -> FfiRoiImage {
    let region: Option<battle_ai::image_recognition::recognition_pipeline::RegionDef> =
        if region_json.is_empty() {
            None
        } else {
            serde_json::from_str(&region_json).ok()
        };
    match region {
        Some(region) => {
            let out = battle_ai::image_recognition::ocr_roi::crop_roi(
                &rgba_bytes,
                screenshot_w,
                screenshot_h,
                &region,
            );
            FfiRoiImage {
                pixels: out.pixels,
                width: out.width,
                height: out.height,
            }
        }
        None => FfiRoiImage {
            pixels: Vec::new(),
            width: 0,
            height: 0,
        },
    }
}

/// 对 ROI 子图执行预处理（ADR-034 D2/D3；纯函数）。
///
/// [profile] 档位字符串：`none`（默认，原样返回）/ `autocontrast` / `autocontrast_binarize`；
/// 未知取值回退 `none`（防反伤 ML Kit，见 ADR D2）。档位为 Android 单点决策，Rust 不读 flag。
#[uniffi::export]
fn preprocess_roi(rgba_bytes: Vec<u8>, width: u32, height: u32, profile: String) -> FfiRoiImage {
    let profile = battle_ai::image_recognition::ocr_roi::PreprocessProfile::from_str(&profile);
    let out =
        battle_ai::image_recognition::ocr_roi::preprocess_roi(&rgba_bytes, width, height, profile);
    FfiRoiImage {
        pixels: out.pixels,
        width: out.width,
        height: out.height,
    }
}

// ── V2 区域识别（ADR-034 §3.1 / D10：region 标签化小图 + 文本 + 置信度）────────

/// V2 区域输入（FFI 形态，对应 `RoiRegionInput`）。
///
/// 与 [crop_roi]/[preprocess_roi] 取整图整屏不同，v2 由 Android 侧完成「早期裁剪 +
/// 区域 OCR」，每区域携带实际子图 RGBA 像素 + OCR 文本 + 置信度，Rust 不再持有
/// 整屏截图（D3：裁剪留在 Android 侧；D10：单帧 FFI 往返载荷均 KB 级）。
#[derive(uniffi::Record)]
pub struct FfiRoiRegionInput {
    /// 区域 ID（如 "left_pet_1_avatar" / "skill_5_name"）。
    pub id: String,
    /// 该区域 RGBA8888 子图像素；文本区域可为空。
    pub rgba: Vec<u8>,
    /// 子图宽度（像素）。
    pub width: u32,
    /// 子图高度（像素）。
    pub height: u32,
    /// 该区域左上角在整屏截图上的 X 坐标（像素）。
    /// 用于随机精灵问号角标剔除：与头像区域屏幕坐标做几何交叠定位问号偏移。
    pub screen_x: u32,
    /// 该区域左上角在整屏截图上的 Y 坐标（像素）。
    pub screen_y: u32,
    /// 该区域 OCR 文本（显示名 / 场景判定用）。
    pub ocr_text: Option<String>,
    /// 该区域 OCR 置信度（0..1）；阶段一不消费，供后续过滤 / 门控。
    pub confidence: Option<f64>,
}

impl From<FfiRoiRegionInput>
    for battle_ai::image_recognition::recognition_pipeline::RoiRegionInput
{
    fn from(input: FfiRoiRegionInput) -> Self {
        battle_ai::image_recognition::recognition_pipeline::RoiRegionInput {
            id: input.id,
            rgba: input.rgba,
            width: input.width,
            height: input.height,
            // 屏幕坐标：由 Android 侧从整屏截图裁剪区域时记录，Rust 端用其与头像
            // 区域做几何交叠，定位随机精灵问号角标在头像本地坐标的剔除矩形。
            screen_x: input.screen_x,
            screen_y: input.screen_y,
            ocr_text: input.ocr_text,
            confidence: input.confidence,
        }
    }
}

/// 复用全局管线（若已 init_templates()），否则创建临时管线。
///
/// v1 `recognize_lineup` 与 v2 函数共用同一「优先全局管线、否则临时」语义，
/// 此处抽取为 helper（L2-011 禁止复制粘贴）。
fn with_pipeline<R>(
    f: impl FnOnce(&battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline) -> R,
) -> R {
    if let Some(p) = PIPELINE.get() {
        let pipeline = p.lock().unwrap_or_else(|e| e.into_inner());
        f(&pipeline)
    } else {
        let pipeline =
            battle_ai::image_recognition::recognition_pipeline::RecognitionPipeline::new();
        f(&pipeline)
    }
}

/// 识别场景类型（V2，ADR-034 §3.1 / D10）。
///
/// 输入为 region 标签化小图 + 文本 + 置信度集合，替代 v1 的整屏 RGBA。
/// 仅做场景检测，输出场景类型字符串（取值与 [recognize_scene_with_regions] 一致）。
/// [in_battle] 为对局上下文门禁（结算分支仅在为真时采信 `battle_result_aux_1_icon`）。
#[uniffi::export]
fn recognize_scene_v2(ocr_text: String, roi_regions: Vec<FfiRoiRegionInput>, in_battle: bool) -> String {
    let regions: Vec<battle_ai::image_recognition::recognition_pipeline::RoiRegionInput> =
        roi_regions.into_iter().map(Into::into).collect();
    with_pipeline(|p| scene_type_to_string(p.recognize_scene_v2(&regions, &ocr_text, in_battle)))
}

/// 从 `0x1316` 阵容快照帧体抽出双方白名单 JSON（线 A 第一段：协议 → 视觉约束，供 E-20 注入）。
///
/// [payload]：**已解密**的 `0x1316` 业务载荷（帧体字节；不含 BE21 / TGCP 帧头）。
/// [msg_type]：该帧的 `msg_type`；非 `0x1316` ⇒ `applicable=false`（不适用是事实，不报错）。
///
/// 返回信封 JSON（字段固定，L1-012）：
/// - `applicable` / `walk_exact` / `note`：事实字段（不适用原因 / 走查停点 / 丢弃条数），
///   `note` 正常时为空串；
/// - `my_json` / `enemy_json`：可直接喂给 [set_recognition_whitelist] 的
///   `[[pet_name, form_name], ...]`；`form_name` 恒空串（不限定形态 ⇒ 保召回），空阵容产 `[]`；
/// - `my_count` / `enemy_count`：上述数组条数（供调用方门控与日志，免二次解析）。
///
/// 消费纪律（实测确定）：`0x1316` 是**逐帧变化的可见阵容快照**，调用方须**只取最新一帧**注入；
/// 累积历史帧会把白名单收紧过头、丢 OCR 召回。`form_name` 留空口径见 `protocol-wire::lineup` 模块头。
///
/// ✅ 符合 L1-012（信封字段固定）/ L1-013（纯逻辑下沉 Rust Core）/ L1-019（不猜不兜底，
/// 停点与丢弃如实上报）/ R-4（只抽协议真值，不消费任何识别产物）
#[uniffi::export]
fn extract_lineup_whitelist_json(payload: Vec<u8>, msg_type: Option<u16>) -> String {
    let snapshot = protocol_wire::extract_lineup_snapshot(&payload, msg_type);
    eprintln!(
        "[loy_showdown_ffi::extract_lineup_whitelist_json] applicable={} 我方={} 敌方={} walk_exact={} note={}",
        snapshot.applicable,
        snapshot.my_pets.len(),
        snapshot.enemy_pets.len(),
        snapshot.walk_exact,
        snapshot.note
    );
    serde_json::to_string(&serde_json::json!({
        "applicable": snapshot.applicable,
        "my_json": snapshot.my_whitelist_json(),
        "enemy_json": snapshot.enemy_whitelist_json(),
        "my_count": snapshot.my_pets.len(),
        "enemy_count": snapshot.enemy_pets.len(),
        "walk_exact": snapshot.walk_exact,
        "note": snapshot.note,
    }))
    .unwrap_or_else(|_| {
        // 信封仅由标量 / String 组成，序列化失败不可达；为零 panic 纪律显式兜底。
        concat!(
            r#"{"applicable":false,"my_json":"[]","enemy_json":"[]","my_count":0,"enemy_count":0,"#,
            r#""walk_exact":false,"note":"信封序列化失败"}"#
        )
        .to_string()
    })
}

/// 设置本局识别候选白名单（悬浮助手 §5.3，修复「混入本局未上场精灵」现象③）。
///
/// [my_json] / [enemy_json]：JSON 数组字符串，元素为 `[pet_name, form_name]` 二元组，例如
/// `[["丢丢","沙地附近的样子"],["乌拉塔",""]]`。空串 / `[]` 表示该分区不设限（回退全量）。
///
/// 语义：
/// - 匹配键为 `(pet_name, form_name)` **两项同时**匹配（纯 pHash 无法区分同精灵多形态）。
/// - **分区隔离**：`my_json` 仅约束 `left_`/`my_` 前缀区域，`enemy_json` 仅约束
///   `right_`/`enemy_` 前缀区域。
/// - 预筛发生在头像候选生成 / NCC 计算**之前**（避免命中非白名单更高分精灵后事后过滤丢精灵）。
/// - 空 = 全量匹配（向后兼容）。
///
/// 返回 true 表示已写入（两侧解析成功）；任一侧 JSON 非法则整体不写入并返回 false。
/// 调用方在开局建白名单、在 `releaseMatchSessionState` 时以空串清空。
///
/// ✅ 符合 L1-012（FFI 边界显式隔离）/ L1-018（识别受限集合由 App 真值下传，引擎侧统一执行）
#[uniffi::export]
fn set_recognition_whitelist(my_json: String, enemy_json: String) -> bool {
    fn parse(s: &str) -> Result<Vec<(String, String)>, String> {
        if s.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<(String, String)>>(s)
            .map_err(|e| format!("白名单 JSON 解析失败: {e}"))
    }
    let my_team = match parse(&my_json) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[loy_showdown_ffi::set_recognition_whitelist] 我方: {e}");
            return false;
        }
    };
    let enemy_team = match parse(&enemy_json) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[loy_showdown_ffi::set_recognition_whitelist] 敌方: {e}");
            return false;
        }
    };
    let store = RECOGNITION_WHITELIST.get_or_init(|| Mutex::new(Default::default()));
    let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
    *guard = battle_ai::image_recognition::recognition_pipeline::RecognitionWhitelist {
        my_team,
        enemy_team,
    };
    eprintln!(
        "[loy_showdown_ffi::set_recognition_whitelist] 已设置白名单 我方={} 敌方={}",
        guard.my_team.len(),
        guard.enemy_team.len()
    );
    true
}

/// 执行完整识别管线（V2，ADR-034 §3.1 / D10：无整屏 RGBA，改用区域子图像素 + 文本）。
///
/// 输出 JSON 与 v1 `recognize_lineup` 完全一致（复用 [lineup_result_to_json]，L2-011）。
/// 段位判定 / 头像匹配 / 显示名派生均与 v1 同源逻辑，见 `recognize_lineup_v2` 注释。
/// 消费 [set_recognition_whitelist] 设置的本局候选白名单（空白名单 → 全量匹配）。
/// [in_battle] 为对局上下文门禁（结算分支仅在为真时采信 `battle_result_aux_1_icon`）。
#[uniffi::export]
fn recognize_lineup_v2(
    ocr_text: String,
    roi_regions: Vec<FfiRoiRegionInput>,
    in_battle: bool,
) -> String {
    let regions: Vec<battle_ai::image_recognition::recognition_pipeline::RoiRegionInput> =
        roi_regions.into_iter().map(Into::into).collect();
    // 读取白名单（读锁仅在本次调用内持有；与 PIPELINE 为不同 Mutex，无嵌套死锁）。
    let guard = RECOGNITION_WHITELIST
        .get()
        .map(|m| m.lock().unwrap_or_else(|e| e.into_inner()));
    let whitelist = guard.as_deref().filter(|w| !w.is_empty());
    with_pipeline(|p| {
        lineup_result_to_json(p.recognize_lineup_v2(&regions, &ocr_text, whitelist, in_battle))
    })
}

// ── 阵容分享卡片识别（P0-4 阶段三 · lineup_recognizer）────────────
// 新造 Rust 阵容卡片识别主管线：与现有「对战画面识别」（scene/avatar/recognition_pipeline）
// 是两套完全不同的问题。本 FFI 桥接 `battle_ai::image_recognition::lineup_recognizer`，
// 负责把 Kotlin 侧整图 RGBA + ML Kit 中文 OCR 文字块传入，输出 JSON 字符串
//（字段对齐参考端 `RecognizedLineup`）。

/// OCR 文字块（FFI 形态，对应 `lineup_recognizer::OcrTextBox`）。
///
/// 与 `FfiRoiRegionInput` 不同：这里带完整 bounding box（left/top/width/height），
/// 供 Rust 侧执行「名称锚点反推卡片区域」+ 「子区域文本裁剪/命中」。
#[derive(uniffi::Record)]
pub struct FfiOcrTextBox {
    /// 文字内容。
    pub text: String,
    /// 块左边界（整图像素坐标）。
    pub left: f64,
    /// 块上边界。
    pub top: f64,
    /// 块宽度。
    pub width: f64,
    /// 块高度。
    pub height: f64,
    /// OCR 置信度（0..1）；供参考，本阶段不参与门控。
    pub confidence: Option<f64>,
}

/// 阵容卡片识别输入（FFI 形态，对应 `lineup_recognizer::LineupScanInput`）。
///
/// Android 侧负责解码图片 + ML Kit 中文 OCR（阶段二），Rust 只做卡片/区域识别；
/// 透传整图 RGBA 而非各区域子图，裁剪语义收敛到 Rust（传整图 + Rust 内裁剪）。
#[derive(uniffi::Record)]
pub struct FfiLineupScanInput {
    /// 整图宽度（像素）。
    pub image_width: u32,
    /// 整图高度（像素）。
    pub image_height: u32,
    /// 整图 RGBA8888 像素（长度恒为 `image_width * image_height * 4`）。
    pub image_rgba: Vec<u8>,
    /// 全图 OCR 文字块（ML Kit 中文 OCR 输出）。
    pub ocr_blocks: Vec<FfiOcrTextBox>,
}

impl From<FfiOcrTextBox> for battle_ai::image_recognition::lineup_recognizer::OcrTextBox {
    fn from(b: FfiOcrTextBox) -> Self {
        battle_ai::image_recognition::lineup_recognizer::OcrTextBox {
            text: b.text,
            left: b.left,
            top: b.top,
            width: b.width,
            height: b.height,
            confidence: b.confidence,
        }
    }
}

impl From<FfiLineupScanInput>
    for battle_ai::image_recognition::lineup_recognizer::LineupScanInput
{
    fn from(input: FfiLineupScanInput) -> Self {
        battle_ai::image_recognition::lineup_recognizer::LineupScanInput {
            image_width: input.image_width,
            image_height: input.image_height,
            image_rgba: input.image_rgba,
            ocr_blocks: input.ocr_blocks.into_iter().map(Into::into).collect(),
        }
    }
}

/// 阵容卡片识别引擎（UniFFI Object，有状态）。
///
/// 构造时一次性注入 7 个 JSON（宠物/技能/性格/共鸣魔法目录 + 立绘/血脉/技能图标
/// pHash 特征库），任一解析失败则整体返回 Err，不留半初始化态；识别时仅传整图 +
/// OCR 文字块（[FfiLineupScanInput]），输出 JSON 字符串。
///
/// # 线程约束
/// `LineupRecognizer` 为 `Send + Sync`，UniFFI Object 以 `Arc` 持有；Kotlin 侧应
/// 复用同一实例（目录/特征库加载成本高，L1-015 避免每次识别重复解析 JSON）。
/// 阵容卡片识别初始化错误（UniFFI 0.28 不支持 `String` 直抛，须用可抛枚举）。
#[derive(Debug, uniffi::Error)]
pub enum FfiLineupError {
    /// 目录 / 特征库 JSON 解析或引擎初始化失败（消息透传给 Kotlin 调用方）。
    Message(String),
}

impl std::fmt::Display for FfiLineupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FfiLineupError::Message(m) => write!(f, "{m}"),
        }
    }
}

#[derive(uniffi::Object)]
pub struct FfiLineupRecognizer {
    inner: battle_ai::image_recognition::lineup_recognizer::LineupRecognizer,
}

#[uniffi::export]
impl FfiLineupRecognizer {
    /// 构造引擎并解析全部 7 个 JSON。
    #[uniffi::constructor]
    pub fn new(
        pets_json: String,
        skills_json: String,
        natures_json: String,
        resonance_json: String,
        sprite_phash_json: String,
        bloodline_phash_json: String,
        skill_icon_phash_json: String,
    ) -> Result<Self, FfiLineupError> {
        let inner = battle_ai::image_recognition::lineup_recognizer::LineupRecognizer::new(
            &pets_json,
            &skills_json,
            &natures_json,
            &resonance_json,
            &sprite_phash_json,
            &bloodline_phash_json,
            &skill_icon_phash_json,
        )
        .map_err(FfiLineupError::Message)?;
        Ok(Self { inner })
    }

    /// 执行阵容卡片识别，返回 JSON 字符串（字段对齐参考端 `RecognizedLineup`）。
    ///
    /// 序列化失败时返回 `overall_status = "failed"` 的兜底 JSON（不 panic）。
    pub fn recognize(&self, input: FfiLineupScanInput) -> String {
        let input: battle_ai::image_recognition::lineup_recognizer::LineupScanInput = input.into();
        let result = self.inner.recognize(&input);
        serde_json::to_string(&result).unwrap_or_else(|_| {
            r#"{"team_name":null,"resonance_magic":null,"slots":[],"overall_status":"failed","warnings":["JSON 序列化失败"]}"#
                .to_string()
        })
    }
}

/// 计算截图区域的颜色指纹（12-bin 色相直方图）。
///
/// [rgba_bytes] RGBA8888 原始像素数据。
/// [width] / [height]：截图尺寸。
/// 返回 12 个 f64 值的数组（L1 归一化直方图，各 bin 和为 1）。
#[uniffi::export]
fn compute_color_fingerprint(rgba_bytes: Vec<u8>, width: u32, height: u32) -> Vec<f64> {
    let fp =
        battle_ai::image_recognition::color_fingerprint::compute_color_fingerprint(
            &rgba_bytes, width, height,
        );
    fp.histogram.to_vec()
}

/// 计算截图区域的 pHash（感知哈希）。
///
/// [rgba_bytes] RGBA8888 原始像素数据。
/// [width] / [height]：截图尺寸。
/// 返回 64 位无符号整数哈希值。
#[uniffi::export]
fn compute_phash(rgba_bytes: Vec<u8>, width: u32, height: u32) -> u64 {
    battle_ai::image_recognition::phash_matcher::compute_phash_from_rgba(
        &rgba_bytes, width, height,
    )
}

/// 判定对局主客场旗子颜色（2026-08-27 新增）。
///
/// 用于主客场判定：对战界面背景红/蓝小旗子，红旗=左侧（我方）主场，
/// 蓝旗=右侧（敌方）主场。本接口仅返回旗子颜色，语义映射在 Android 层完成。
///
/// [rgba_bytes] RGBA8888 原始像素数据。
/// [width] / [height]：截图尺寸。
/// [regions_json] 旗子标定区域 JSON 数组（可选，为空则返回 unknown）。
///   格式：`[{"id":"battle_flag_1","x":1465,"y":74,"w":19,"h":110}, ...]`
///   （Android 侧 `RegionConfigLoader.flagRegionsJsonFor()` 聚合 id 含 `flag` 的标定区域
///   （battle_flag_1/2、battle7_battle_flag_1/2），可混入 battle/battle_7skills 两场景的
///   旗子区域，令「任一满足」兜底飘动/遮挡。）
///
/// 返回 JSON：
/// ```json
/// {
///   "color": "red" | "blue" | "unknown",
///   "red_ratio": 0.0,
///   "blue_ratio": 0.0,
///   "regions_checked": 4
/// }
/// ```
/// - [color] 旗子颜色（red=红旗=我方主场 / blue=蓝旗=敌方主场 / unknown=无法判定）
/// - [red_ratio]/[blue_ratio] 各区域中最大的红/蓝像素占比（[0,1]，供上层调试）
/// - [regions_checked] 实际参与判定的区域数（排除无有效像素区域后）
#[uniffi::export]
fn recognize_flag_color(
    rgba_bytes: Vec<u8>,
    width: u32,
    height: u32,
    regions_json: String,
) -> String {
    use battle_ai::image_recognition::flag_color::{detect_flag_color, FlagColor};

    let regions: Vec<battle_ai::image_recognition::recognition_pipeline::RegionDef> =
        if regions_json.is_empty() {
            vec![]
        } else {
            serde_json::from_str(&regions_json).unwrap_or_default()
        };

    let result = detect_flag_color(&rgba_bytes, width, height, &regions);

    let color_str = match result.color {
        FlagColor::Red => "red",
        FlagColor::Blue => "blue",
        FlagColor::Unknown => "unknown",
    };

    serde_json::json!({
        "color": color_str,
        "red_ratio": result.red_ratio,
        "blue_ratio": result.blue_ratio,
        "regions_checked": result.regions_checked,
    })
    .to_string()
}

// ══════════════════════════════════════════════
//  数据库查询
// ══════════════════════════════════════════════

/// 精灵形态数据库行。
///
/// 对应 SQLite `pet_forms` 表的一行记录。
///
/// ⚠️ 键说明（对齐种子库 v69 schema）：`id` 为 `form_uid`（字符串，全表唯一
/// 非空）；`leader_trait_name` 非物理列读取，而是查询期派生（见字段说明）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct PetFormRow {
    pub id: String,
    pub pokedex_no: u32,
    pub pet_name: String,
    pub form_name: String,
    pub primary_type: String,
    pub secondary_type: Option<String>,
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub trait_name: Option<String>,
    /// 统领特性名（查询期派生，非物理列直读）。
    ///
    /// 2026-09-13（幽灵列修复）：`pet_forms.leader_trait_name` 列在源库/dev 库根本不存在，
    /// seed_rust.db 虽由迁移脚本建列但恒为 NULL（无任何写入方）⇒ Android「统领特性」恒空。
    /// 现改为按参考端口径派生：取本形态的**首领分支**（`evolves_from_uid = 本行 form_uid
    /// 且 form_type 以 leader 结尾`）的 `trait_name`；分支数 ≠ 1 时返回 NULL。
    /// 与 Flutter `isBranchEvolution ? null : leaderForm?.trait?.name`、
    /// battle-server `pack_expander.rs` 单首领分支口径完全一致（L1-016 单一真相源）。
    pub leader_trait_name: Option<String>,
    /// 形态描述（v69 seed.db description 列，可为空）。
    pub description: String,
    /// 进化来源 form_uid（为空 = 无进化来源/基础形态）。
    pub evolves_from_uid: Option<String>,
    /// 家族 ID（同进化链共享）。
    pub family_id: String,
    /// 进化阶段（0 = 基础形态）。
    pub evolution_stage: i32,
    /// 身高范围（厘米，可为空）。
    pub height_min: Option<f64>,
    pub height_max: Option<f64>,
    /// 体重范围（克，可为空）。
    pub weight_min: Option<f64>,
    pub weight_max: Option<f64>,
    /// 是否首领形态（is_leader_form 列，首领化特征筛选用）。
    pub is_leader_form: bool,
    /// 形态类型（default/variant/leader，v69 seed.db form_type 列，2026-08-24 补）。
    /// 权威区分普通/变体/首领形态（is_leader_form 列在源库部分行未填对，见 岚鸟/霜翼领主）。
    pub form_type: String,
    /// 数据包原始形态 ID（v69 seed.db packet_form_id；当前数据源未填，恒 None）。
    pub packet_form_id: Option<i64>,
    /// 游戏内精灵级 ID（pak-public-kit baseConfId；辅助匹配溯源，同 pokedex_no 多形态共享）。
    pub game_pet_id: Option<i64>,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub pet_name_en: String,
    pub form_name_en: String,
    pub trait_name_en: String,
    pub leader_trait_name_en: String,
    pub description_en: String,
    /// 精灵立绘资源路径（seed_rust.db pet_forms.sprite_url，原始值，可为空）。
    ///
    /// 2026-08-28（资源透传契约补齐）：此前 FFI 未选取该列，Android 无法获知权威路径，
    /// 只能依赖硬编码 `PetAssetMap`（名字→拼音）回退重构 `images/sprites/pets/JL_*.webp`。
    /// 现直接透传 DB 原始值（格式多为旧目录 `assets/sprites/pets/JL_{pinyin}.png`），
    /// 由消费端按平台资源布局归一化 + 回退，避免把平台路径约定耦合进 Rust Core（L1-016）。
    pub sprite_url: Option<String>,
    /// 精灵头像远程 URL（seed_rust.db pet_forms.icon_url，可为空）。
    ///
    /// 2026-08-28：透传 DB 原始 patchwiki 远程 URL（以 .png 结尾的图床链接；
    /// 文档示例勿写 glob 斜杠星号形式，Kotlin 侧 KDoc 块注释嵌套会吞代码）。
    /// 与本地小头像（head/head_big）资源体系不同，消费端按需决定是否走网络。
    pub icon_url: Option<String>,
    /// ADR-035（2026-08-31）图鉴扩展字段（seed_rust.db pet_forms 列，旧 seed.db 实拷）：
    /// 分布信息（保持原值，规则「distribution 字段保持原值不被更新」）。
    pub distribution: Option<String>,
    /// 星光值（图鉴升级/评价展示，2026-08-31 补）。
    pub star_value: i32,
    /// 洛克贝（review_price，2026-08-31 补）。
    pub review_price: i32,
    /// 种族值总和（stat_total，2026-08-31 补）。
    pub stat_total: i32,
    /// 性别比（gender_ratio，2026-08-31 补）。
    pub gender_ratio: String,
    /// 蛋组（egg_group，2026-08-31 补）。
    pub egg_group: String,
    /// 天赋列表 JSON（talent_list，2026-08-31 补）。
    pub talent_list: String,
    /// 话题列表 JSON（topic_list，2026-08-31 补）。
    pub topic_list: String,
    /// 是否主形态（is_primary_form，2026-08-31 补）。
    pub is_primary_form: bool,
    /// 进化等级条件（pet_forms.evolve_level，由 pet_evolution_chain 的 is_current 行派生；
    /// 已含 "Lv." 前缀如 "Lv.16"，空 = 无等级条件；2026-09-01 补）。
    pub evolve_level: String,
    /// 进化条件文本（pet_forms.evolve_condition，由 pet_evolution_chain 的 is_current 行派生；
    /// 如 "无法进化"，空 = 无条件文本；2026-09-01 补）。
    pub evolve_condition: String,
    /// 特性身份键（ADR-262，2026-11-03）：指向 `traits.trait_uid`，是精灵↔特性的
    /// **唯一**关联键。同名不同效果的特性（「游戏的本质」1~6 / 1~20）靠它区分；
    /// 展示层取特性描述应优先 `query_trait_by_uid(trait_uid)`，`trait_name` 仅兜底。
    pub trait_uid: String,
}

/// 技能数据库行。
///
/// 对应 SQLite `skills` 表的一行记录。
#[derive(Debug, Clone, uniffi::Record)]
pub struct SkillRow {
    pub id: u32,
    pub name: String,
    pub power: i32,
    pub type_: String,
    pub category: String,
    pub priority: i32,
    pub cost: i32,
    pub max_hits: i32,
    /// 传动值（0=无传动，1/2/3=传动次数）。
    pub transmission: i32,
    /// 技能描述（含 <desc_id=N> 等标记，由客户端渲染时处理）。
    pub description: String,
    /// 应对类型（none / counter_defense / counter_status）。
    pub counter_type: String,
    /// 防御减伤率（0.0~1.0，仅 category=defense 时有意义）。
    pub defense_damage_reduction: f64,
    /// 应对成功伤害倍率（默认 1.0）。
    pub counter_damage_multiplier: f64,
    /// 应对成功威力加成（默认 0）。
    pub counter_power_bonus: i32,
    /// 应对成功连击倍率（默认 1.0）。
    pub counter_hit_multiplier: f64,
    /// 应对成功连击数覆盖（null=不覆盖）。
    pub counter_hit_override: Option<i32>,
    /// 技能稳定标识（v69 seed.db skill_uid，内容哈希；跨库外键引用目标，2026-08-24 补）。
    pub skill_uid: Option<String>,
    /// 威力类型（NULL=无威力（防御/状态） / fixed=固定威力 / variable=可变威力）。
    /// 2026-08-24 补：动态威力技能契约（可变威力基础值在 [Self::power]，描述在 [Self::power_description]）。
    pub power_type: Option<String>,
    /// 可变威力技能描述（power_description 列，如"威力随 X 变化"；固定/无威力技能为空串）。
    pub power_description: String,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub name_en: String,
    pub description_en: String,
    /// 是否有额外效果（skills.has_additional_effects，0/1；对齐 Flutter Skill.hasAdditionalEffects，
    /// 用于「不移」等特性判定：仅无额外效果的攻击技能享受威力加成）。
    pub has_additional_effects: bool,
    /// 是否有迸发效果（skills.has_burst，0/1；对齐 Flutter Skill.hasBurst）。
    pub has_burst: bool,
    /// 是否连击技能（skills.is_combo，0/1；对齐 Flutter Skill.isCombo）。
    pub is_combo: bool,
    /// 是否打断技能（skills.is_interrupt，0/1；对齐 Flutter Skill.isInterrupt）。
    pub is_interrupt: bool,
    /// 是否蓄力技能（skills.is_charge_skill，0/1；对齐 Flutter Skill.isChargeSkill）。
    pub is_charge_skill: bool,
    /// 是否迅捷技能（skills.is_swift，0/1）。
    ///
    /// 2026-09-21 新增：主动换人入场时，引擎自动释放第一个能量足够的迅捷技能
    /// （官方术语 desc_id=1005）。该列此前**从未被任何环节写入**（旧 seed_rust.db
    /// 迁移 INSERT 写死字面量 0），本地对战与联机对战均失效；现由
    /// `tools/backfill_skill_mechanic_flags.py` 按描述文本回填并经本结构体透出。
    pub is_swift: bool,
    /// 巧变范围（skills.qiao_bian_scope，JSON 字符串：`{"type","category","special"}`）。
    ///
    /// 2026-09-21 新增：空串 = 非巧变技能。Android 侧本地/联机构建器把它作为
    /// `qiao_bian_scope` 对象上报（JSON 解析由 Kotlin 侧完成）。
    pub qiao_bian_scope: String,
    /// 技能自带冷却（skills.self_cooldown，面板回合数；0 = 无）。
    ///
    /// 2026-09-25 新增：官方技能表 `cd_round` 存在但大体未填（入梦官方记录 = 0，
    /// 官方文本却写「冷却2回合」），故由自建列承载面板口径数字并透出给两端构建器。
    pub self_cooldown: i32,
    /// ADR-035（2026-08-31）技能判定字段（seed_rust.db skills 列，旧 seed.db 实拷）：
    /// 主动/被动（usage，'active'/'passive'；对齐 Flutter Skill.usage）。
    pub usage: String,
    /// 每回合减耗（cost_turn_reduction，如抛石 -5；对齐 Flutter SkillCost.turnReduction）。
    pub cost_turn_reduction: i32,
    /// 是否真实技能（is_real_skill，0/1；对齐 Flutter Skill.isRealSkill）。
    pub is_real_skill: bool,
    /// 是否多效果容器技能（is_effect_container，0/1；对齐 Flutter Skill.isEffectContainer）。
    pub is_effect_container: bool,
    /// 图标相对路径（icon_path，契约完整备用；Android UI 仍走 SkillAssetMap 拼音映射）。
    pub icon_path: String,
    /// 备注（notes，如特殊技能说明）。
    pub notes: String,
}

/// 查询所有精灵形态。
///
/// 读取 Rust schema 库（seed_rust.db，由 tools/migrate_v69_to_rust.py 生成）：
/// `id` 取 `form_uid`（业务键），`leader_trait_name` 改为查询期派生（见 `PetFormRow` 字段说明）。
#[uniffi::export]
fn query_all_pet_forms() -> Vec<PetFormRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT form_uid AS id, pokedex_no, pet_name, form_name, primary_type, secondary_type, \
             hp, attack, magic_attack, defense, magic_defense, speed, \
             trait_name, \
             (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(l.trait_name) END \
                FROM pet_forms l WHERE l.evolves_from_uid = pet_forms.form_uid \
                  AND l.form_type LIKE '%leader') AS leader_trait_name, \
             COALESCE(description, ''), evolves_from_uid, COALESCE(family_id, ''), \
             COALESCE(evolution_stage, 0), height_min, height_max, weight_min, weight_max, \
             COALESCE(is_leader_form, 0), COALESCE(form_type, 'default'), packet_form_id, \
             game_pet_id, \
             COALESCE(pet_name_en, ''), COALESCE(form_name_en, ''), COALESCE(trait_name_en, ''), \
             COALESCE(leader_trait_name_en, ''), COALESCE(description_en, ''), sprite_url, icon_url, \
             distribution, COALESCE(star_value, 0), COALESCE(review_price, 0), \
             COALESCE(stat_total, 0), COALESCE(gender_ratio, ''), COALESCE(egg_group, ''), \
             COALESCE(talent_list, '[]'), COALESCE(topic_list, '[]'), \
             COALESCE(is_primary_form, 0), \
             COALESCE(evolve_level, ''), COALESCE(evolve_condition, ''), COALESCE(trait_uid, '') \
             FROM pet_forms",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([], |row| {
            Ok(PetFormRow {
                id: row.get(0)?,
                pokedex_no: row.get(1)?,
                pet_name: row.get(2)?,
                form_name: row.get(3)?,
                primary_type: row.get(4)?,
                secondary_type: row.get(5)?,
                hp: row.get(6)?,
                attack: row.get(7)?,
                magic_attack: row.get(8)?,
                defense: row.get(9)?,
                magic_defense: row.get(10)?,
                speed: row.get(11)?,
                trait_name: row.get(12)?,
                leader_trait_name: row.get(13)?,
                description: row.get(14)?,
                evolves_from_uid: row.get(15)?,
                family_id: row.get(16)?,
                evolution_stage: row.get(17)?,
                height_min: row.get(18)?,
                height_max: row.get(19)?,
                weight_min: row.get(20)?,
                weight_max: row.get(21)?,
                is_leader_form: row.get::<usize, i32>(22)? != 0,
                form_type: row.get(23)?,
                packet_form_id: row.get(24)?,
                game_pet_id: row.get(25)?,
                pet_name_en: row.get(26)?,
                form_name_en: row.get(27)?,
                trait_name_en: row.get(28)?,
                leader_trait_name_en: row.get(29)?,
                description_en: row.get(30)?,
                sprite_url: row.get(31)?,
                icon_url: row.get(32)?,
                distribution: row.get(33)?,
                star_value: row.get(34)?,
                review_price: row.get(35)?,
                stat_total: row.get(36)?,
                gender_ratio: row.get(37)?,
                egg_group: row.get(38)?,
                talent_list: row.get(39)?,
                topic_list: row.get(40)?,
                is_primary_form: row.get(41)?,
                evolve_level: row.get(42)?,
                evolve_condition: row.get(43)?,
                trait_uid: row.get(44)?,
            })
        })
        .expect("Failed to query pet forms");

    rows.filter_map(|r| r.ok()).collect()
}

/// 根据 form_uid 查询单个精灵形态。
#[uniffi::export]
fn query_pet_form_by_id(form_id: String) -> Option<PetFormRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT form_uid AS id, pokedex_no, pet_name, form_name, primary_type, secondary_type, \
             hp, attack, magic_attack, defense, magic_defense, speed, \
             trait_name, \
             (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(l.trait_name) END \
                FROM pet_forms l WHERE l.evolves_from_uid = pet_forms.form_uid \
                  AND l.form_type LIKE '%leader') AS leader_trait_name, \
             COALESCE(description, ''), evolves_from_uid, COALESCE(family_id, ''), \
             COALESCE(evolution_stage, 0), height_min, height_max, weight_min, weight_max, \
             COALESCE(is_leader_form, 0), COALESCE(form_type, 'default'), packet_form_id, \
             game_pet_id, \
             COALESCE(pet_name_en, ''), COALESCE(form_name_en, ''), COALESCE(trait_name_en, ''), \
             COALESCE(leader_trait_name_en, ''), COALESCE(description_en, ''), sprite_url, icon_url, \
             distribution, COALESCE(star_value, 0), COALESCE(review_price, 0), \
             COALESCE(stat_total, 0), COALESCE(gender_ratio, ''), COALESCE(egg_group, ''), \
             COALESCE(talent_list, '[]'), COALESCE(topic_list, '[]'), \
             COALESCE(is_primary_form, 0), \
             COALESCE(evolve_level, ''), COALESCE(evolve_condition, ''), COALESCE(trait_uid, '') \
             FROM pet_forms WHERE form_uid = ?1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([form_id], |row| {
            Ok(PetFormRow {
                id: row.get(0)?,
                pokedex_no: row.get(1)?,
                pet_name: row.get(2)?,
                form_name: row.get(3)?,
                primary_type: row.get(4)?,
                secondary_type: row.get(5)?,
                hp: row.get(6)?,
                attack: row.get(7)?,
                magic_attack: row.get(8)?,
                defense: row.get(9)?,
                magic_defense: row.get(10)?,
                speed: row.get(11)?,
                trait_name: row.get(12)?,
                leader_trait_name: row.get(13)?,
                description: row.get(14)?,
                evolves_from_uid: row.get(15)?,
                family_id: row.get(16)?,
                evolution_stage: row.get(17)?,
                height_min: row.get(18)?,
                height_max: row.get(19)?,
                weight_min: row.get(20)?,
                weight_max: row.get(21)?,
                is_leader_form: row.get::<usize, i32>(22)? != 0,
                form_type: row.get(23)?,
                packet_form_id: row.get(24)?,
                game_pet_id: row.get(25)?,
                pet_name_en: row.get(26)?,
                form_name_en: row.get(27)?,
                trait_name_en: row.get(28)?,
                leader_trait_name_en: row.get(29)?,
                description_en: row.get(30)?,
                sprite_url: row.get(31)?,
                icon_url: row.get(32)?,
                distribution: row.get(33)?,
                star_value: row.get(34)?,
                review_price: row.get(35)?,
                stat_total: row.get(36)?,
                gender_ratio: row.get(37)?,
                egg_group: row.get(38)?,
                talent_list: row.get(39)?,
                topic_list: row.get(40)?,
                is_primary_form: row.get(41)?,
                evolve_level: row.get(42)?,
                evolve_condition: row.get(43)?,
                trait_uid: row.get(44)?,
            })
        })
        .expect("Failed to query pet form by id");

    rows.next()?.ok()
}

/// 查询所有技能。
///
/// 读取 Rust schema 库：列名与 FFI 期望直接一致（id/power/cost/max_hits 由
/// 迁移脚本统一 COALESCE 为 0，无 NULL 行，无需再适配）。
#[uniffi::export]
fn query_all_skills() -> Vec<SkillRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, power, type, category, priority, cost, max_hits, \
             COALESCE(transmission, 0), COALESCE(description, ''), \
             COALESCE(counter_type, 'none'), \
             COALESCE(defense_damage_reduction, 0.0), \
             COALESCE(counter_damage_multiplier, 1.0), \
             COALESCE(counter_power_bonus, 0), \
             COALESCE(counter_hit_multiplier, 1.0), \
             counter_hit_override, skill_uid, power_type, \
             COALESCE(power_description, ''), \
             COALESCE(name_en, ''), COALESCE(description_en, ''), \
             COALESCE(has_additional_effects, 0), COALESCE(has_burst, 0), \
             COALESCE(is_combo, 0), COALESCE(is_interrupt, 0), \
             COALESCE(is_charge_skill, 0), \
             COALESCE(usage, 'active'), COALESCE(cost_turn_reduction, 0), \
             COALESCE(is_real_skill, 1), COALESCE(is_effect_container, 0), \
             COALESCE(icon_path, ''), COALESCE(notes, ''), \
             COALESCE(is_swift, 0), COALESCE(qiao_bian_scope, ''), \
             COALESCE(self_cooldown, 0) \
             FROM skills",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([], |row| {
            Ok(SkillRow {
                id: row.get(0)?,
                name: row.get(1)?,
                power: row.get(2)?,
                type_: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                cost: row.get(6)?,
                max_hits: row.get(7)?,
                transmission: row.get(8)?,
                description: row.get(9)?,
                counter_type: row.get(10)?,
                defense_damage_reduction: row.get(11)?,
                counter_damage_multiplier: row.get(12)?,
                counter_power_bonus: row.get(13)?,
                counter_hit_multiplier: row.get(14)?,
                counter_hit_override: row.get(15)?,
                skill_uid: row.get(16)?,
                power_type: row.get(17)?,
                power_description: row.get(18)?,
                name_en: row.get(19)?,
                description_en: row.get(20)?,
                has_additional_effects: row.get(21)?,
                has_burst: row.get(22)?,
                is_combo: row.get(23)?,
                is_interrupt: row.get(24)?,
                is_charge_skill: row.get(25)?,
                usage: row.get(26)?,
                cost_turn_reduction: row.get(27)?,
                is_real_skill: row.get(28)?,
                is_effect_container: row.get(29)?,
                icon_path: row.get(30)?,
                notes: row.get(31)?,
                is_swift: row.get(32)?,
                qiao_bian_scope: row.get(33)?,
                self_cooldown: row.get(34)?,
            })
        })
        .expect("Failed to query skills");

    rows.filter_map(|r| r.ok()).collect()
}

/// 根据 game_skill_id（Rust schema 整数主键）查询单个技能。
#[uniffi::export]
/// 安全版技能名查询（采集线程用）：DB 未初始化 / 锁毒化 / 查询失败一律 `None`，**不 panic**。
///
/// 采集线程不能因为图鉴库尚未初始化就 panic（会静默杀死采集线程）。
/// 技能 id → 显示名（**三段式查表**，S6/D6）。
///
/// ① `skills`（7000090+ 主动技能）；② `traits`（200074..300069 特性段）；
/// ③ **buff/效果配置表**（`protocol_wire::effect_names_generated`，源 = 游戏 BUFF_CONF，
/// 与桌面 `effectNames.generated.ts` 同一次生成）——`0x1324` 的 id 空间混装效果 id
/// （2001001+ 等），此前落到 `技能#id` 占位（实机「技能#编号」）。三表都不命中 ⇒ `None`
/// （调用端显示 `技能#id` 占位，不猜，L1-019）。
fn try_skill_name(skill_id: u32) -> Option<String> {
    if let Some(name) = lookup_skill_name_exact(skill_id) {
        return Some(name);
    }
    // ⑤ **应对通道兜底**（Windows feed:6186-6198 同口径，ADR-187 G16）：游戏里「应对！XX」
    // 是**原技能 id + 1** 的变体，图鉴/习得表通常只收录基名。未收录时用 `id-1` 的基名
    // 拼出「应对！基名」——否则这一行只能显示 `技能#id`，应对标记也丢了。
    let base_id = skill_id.checked_sub(1)?;
    lookup_skill_name_exact(base_id).map(|base| format!("应对！{base}"))
}

/// 精确 id 查名（四表顺序：习得/技能库 → 特性 → 效果(buff)表 → 补充技能表）。
fn lookup_skill_name_exact(skill_id: u32) -> Option<String> {
    let mutex = DB.get()?;
    let guard = mutex.lock().ok()?;
    let conn = guard.as_ref()?;
    let from_skills = conn
        .query_row(
            "SELECT name FROM skills WHERE id = ?1",
            [skill_id],
            |row| row.get::<_, String>(0),
        )
        .ok();
    if from_skills.is_some() {
        return from_skills;
    }
    let from_traits = conn
        .query_row(
            "SELECT name FROM traits WHERE id = ?1",
            [skill_id],
            |row| row.get::<_, String>(0),
        )
        .ok();
    if from_traits.is_some() {
        return from_traits;
    }
    if let Some(name) = protocol_wire::effect_names_generated::effect_name(skill_id) {
        return Some(name.to_string());
    }
    // ④ 补充技能名表（游戏配置配对；应对技等种子库未收录项）。放最后：skills 权威优先。
    protocol_wire::skill_names_extra_generated::skill_name_extra(skill_id).map(str::to_string)
}

/// 回合末结算的特性 id（Windows `END_OF_TURN_TRAIT_IDS` 同值同义，ADR-187 G18）：
/// 这些特性在回合结束后才结算，显示层排到本回合桶尾。
/// 跨语言常量——与桌面 `protocolTruthFeed.ts:279` 保持一致，改动须双端同步。
const END_OF_TURN_TRAIT_IDS: [u32; 3] = [2_017_153, 20_171_530, 200_256];

fn is_end_of_turn_trait(skill_id: u32) -> bool {
    END_OF_TURN_TRAIT_IDS.contains(&skill_id)
}

/// 是否为**特性** id（Windows `isTraitId` 同口径，ADR-187 G17）：200000..299999 段或
/// `traits` 表命中。特性行的文案是「触发特性」而不是「使用了技能」。
fn is_trait_skill_id(skill_id: u32) -> bool {
    if (200_000..=299_999).contains(&skill_id) {
        return true;
    }
    let Some(mutex) = DB.get() else { return false };
    let Ok(guard) = mutex.lock() else { return false };
    let Some(conn) = guard.as_ref() else { return false };
    conn.query_row(
        "SELECT 1 FROM traits WHERE id = ?1",
        [skill_id],
        |_| Ok(()),
    )
    .is_ok()
}

fn is_zero_width_char(c: char) -> bool {
    matches!(c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}')
}

fn catalog_db_ready() -> bool {
    DB.get()
        .and_then(|mutex| mutex.lock().ok().map(|guard| guard.is_some()))
        .unwrap_or(false)
}

/// 修正名是否命中图鉴闭集（ADR-189）：skills / traits / effects / 补充技能表 / 共鸣魔法。
///
/// 目的 = 拒绝任意自由文本，防用户把展示层改成「看起来像新技能」的名字并沿展示链传播。
fn is_known_catalog_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 32 {
        return false;
    }
    if trimmed.chars().any(|c| c.is_control() || is_zero_width_char(c)) {
        return false;
    }
    if let Some(mutex) = DB.get() {
        if let Ok(guard) = mutex.lock() {
            if let Some(conn) = guard.as_ref() {
                let exists =
                    |sql: &str| conn.query_row(sql, [trimmed], |_| Ok(())).is_ok();
                if exists("SELECT 1 FROM skills WHERE name = ?1 LIMIT 1")
                    || exists("SELECT 1 FROM traits WHERE name = ?1 LIMIT 1")
                    || exists("SELECT 1 FROM resonance_magics WHERE name = ?1 LIMIT 1")
                {
                    return true;
                }
            }
        }
    }
    protocol_wire::effect_names_generated::EFFECT_NAMES
        .iter()
        .any(|(_, known)| *known == trimmed)
        || protocol_wire::skill_names_extra_generated::SKILL_NAMES_EXTRA
            .iter()
            .any(|(_, known)| *known == trimmed)
}

/// 修正目标 id 是否为已收录技能/特性/共鸣魔法（未知 id 不许建修正）。
fn correction_target_known(skill_id: u64) -> bool {
    if skill_id > u32::MAX as u64 {
        return false;
    }
    let id = skill_id as u32;
    if query_resonance_magic_name(skill_id).is_some() {
        return true;
    }
    if is_trait_skill_id(id) {
        return true;
    }
    lookup_skill_name_exact(id).is_some()
}

fn correction_audit_path(store: &std::path::Path) -> std::path::PathBuf {
    store.with_file_name("protocol_corrections_audit.jsonl")
}

fn append_correction_audit(
    store: &std::path::Path,
    action: &str,
    skill_id: u64,
    old: Option<&str>,
    new: Option<&str>,
    epoch: u64,
    tier: Option<&str>,
) {
    let audit = correction_audit_path(store);
    if let Ok(meta) = std::fs::metadata(&audit) {
        if meta.len() > 512 * 1024 {
            let _ = std::fs::remove_file(&audit);
        }
    }
    let value = serde_json::json!({
        "ts": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0),
        "action": action,
        "skillId": skill_id,
        "old": old,
        "new": new,
        "epoch": epoch,
        // ADR-211：证据层级（旧行缺该键 = 未记录，不推断）。
        "tier": tier,
    });
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&audit)
    {
        use std::io::Write as _;
        let _ = writeln!(file, "{value}");
    }
}

/// 证据载荷（Kotlin `evidenceJson`：`{"tail":"…","raw":"…","observedAt":<ms>}`）。
#[derive(Default, serde::Deserialize)]
struct SkillNameEvidencePayload {
    #[serde(default)]
    tail: String,
    #[serde(default)]
    raw: String,
    #[serde(default, rename = "observedAt")]
    observed_at_ms: u64,
}

/// 解析客户端证据载荷（容错：非法 JSON/全空 ⇒ None，不阻断修正；长度闸同桌面）。
fn parse_skill_name_evidence(json: &str) -> Option<SkillNameEvidence> {
    let text = json.trim();
    if text.is_empty() {
        return None;
    }
    let mut payload: SkillNameEvidencePayload = serde_json::from_str(text).ok()?;
    payload.tail = payload.tail.trim().chars().take(32).collect();
    payload.raw = payload.raw.trim().chars().take(120).collect();
    if payload.tail.is_empty() && payload.raw.is_empty() {
        return None;
    }
    Some(SkillNameEvidence {
        // tier 由写侧派生（此处占位，`set_skill_name_correction_impl` 会覆盖）。
        tier: String::new(),
        tail: payload.tail,
        raw: payload.raw,
        observed_at_ms: payload.observed_at_ms,
        at: 0,
    })
}

/// 一条跨局展示修正的证据面（ADR-211 · 对齐桌面 ADR-210 的 `skill_evidence`）。
///
/// 只作**显示名的可信层级**与审计留痕；不写协议真值 / 引擎 / 账本 / 导出 / 统计 / 训练。
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, uniffi::Record)]
pub struct SkillNameEvidence {
    /// `evidence`（横幅原文可复核）/ `manual`（无证据手打）。
    pub tier: String,
    /// 「使出了」之后的尾段原文（含 OCR 噪声；空 = 无证据）。
    #[serde(default)]
    pub tail: String,
    /// 整条横幅原文。
    #[serde(default)]
    pub raw: String,
    /// 观测时刻（ms epoch，客户端时钟）。
    #[serde(default)]
    pub observed_at_ms: u64,
    /// 落盘时刻（s epoch）。
    #[serde(default)]
    pub at: u64,
}

/// 修正落盘闸（ADR-211 分级口径 · 取代 ADR-189 的"双侧闭集"）：
///
/// - **已知 id**（技能/特性/共鸣魔法）：名字仍必须在图鉴闭集内——保持原防脏名口径；
/// - **未收录 id**：允许自定义名（ADR-210 桌面同口径），仅作本机显示；tier 决定是否可进候选面；
/// - 图鉴库未就绪：只做形状校验（写入时已过闸，启动早于种子库不能误删）。
fn correction_allowed(skill_id: u64, name: &str) -> bool {
    if !catalog_db_ready() {
        return true;
    }
    if correction_target_known(skill_id) {
        return is_known_catalog_name(name);
    }
    true
}

/// 原子写修正表（tmp + rename；Windows rename 目标存在时先删再换）。
///
/// ADR-211：v2 起并列追加 `evidence` 面（id → 证据/tier），**`skillNames` 结构不变**
/// （旧客户端/旧工具按名表读写照常工作；缺 `evidence` 也能解析）。
fn save_corrections(
    path: &std::path::Path,
    corrections: &std::collections::BTreeMap<u64, String>,
    evidence: &std::collections::BTreeMap<u64, SkillNameEvidence>,
) -> Result<(), FfiFlowError> {
    let names: serde_json::Map<String, serde_json::Value> = corrections
        .iter()
        .map(|(id, name)| (id.to_string(), serde_json::Value::String(name.clone())))
        .collect();
    let evidence_map: serde_json::Map<String, serde_json::Value> = evidence
        .iter()
        .filter(|(id, _)| corrections.contains_key(id))
        .filter_map(|(id, record)| {
            serde_json::to_value(record)
                .ok()
                .map(|value| (id.to_string(), value))
        })
        .collect();
    let value = serde_json::json!({
        "version": 2,
        "updatedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0),
        "skillNames": names,
        "evidence": evidence_map,
    });
    let text = serde_json::to_string_pretty(&value)
        .map_err(|error| FfiFlowError::Message(format!("修正表序列化失败：{error}")))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)
        .map_err(|error| FfiFlowError::Message(format!("修正表写入失败：{error}")))?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path)
            .map_err(|error| FfiFlowError::Message(format!("修正表替换失败：{error}")))?;
    }
    Ok(())
}

/// 读取跨端共享名字表（ADR-212）：`aliases ∪ traits`，跳过 `unresolved`。
///
/// 与桌面消费**同一份** `skill_id_alias.json`（桌面经 ADR-207 单文件热更缓存读它）。
/// 只影响显示名；`unresolved` 内的 id 一律不采纳（V48 表完整性闸）。
fn load_global_skill_names(
    path: &std::path::Path,
) -> std::collections::BTreeMap<u64, String> {
    let mut out = std::collections::BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return out;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return out;
    };
    let blocked: std::collections::HashSet<String> = value
        .get("unresolved")
        .and_then(|value| value.as_object())
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();
    for section in ["aliases", "traits"] {
        let Some(map) = value.get(section).and_then(|value| value.as_object()) else {
            continue;
        };
        for (id_text, name_value) in map {
            if blocked.contains(id_text) {
                continue;
            }
            let Ok(skill_id) = id_text.parse::<u64>() else {
                continue;
            };
            let Some(name) = name_value.as_str() else {
                continue;
            };
            let name = name.trim();
            if name.is_empty() || name.chars().count() > 32 {
                continue;
            }
            if name.chars().any(|c| c.is_control() || is_zero_width_char(c)) {
                continue;
            }
            out.insert(skill_id, name.to_string());
        }
    }
    out
}

/// 读修正表（ADR-211：返回名表 + 证据面）。
///
/// 闸门：形状校验（名字非空/无控制符）恒做；DB 就绪时按 [`correction_allowed`] 复核
/// **未收录 id 的名字保留**（旧实现会整条丢弃 ⇒ 用户重启后自定名消失）。
fn load_corrections_from_file(
    path: &std::path::Path,
) -> (
    std::collections::BTreeMap<u64, String>,
    std::collections::BTreeMap<u64, SkillNameEvidence>,
) {
    let mut corrections = std::collections::BTreeMap::new();
    let mut evidence = std::collections::BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return (corrections, evidence);
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return (corrections, evidence);
    };
    let Some(names) = value.get("skillNames").and_then(|value| value.as_object()) else {
        return (corrections, evidence);
    };
    for (key, value) in names {
        if corrections.len() >= 500 {
            break;
        }
        let Ok(skill_id) = key.parse::<u64>() else {
            continue;
        };
        let Some(name) = value.as_str() else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() || name.chars().any(|c| c.is_control() || is_zero_width_char(c)) {
            continue;
        }
        // ADR-211：未收录 id 的名字保留（仅本机显示）；已知 id 仍须图鉴闭集。
        if !correction_allowed(skill_id, name) {
            continue;
        }
        corrections.insert(skill_id, name.to_string());
    }
    // 证据面只保留与名表同 id 的条目（防脏文件把孤儿证据带进内存）。
    if let Some(map) = value.get("evidence").and_then(|value| value.as_object()) {
        for (key, value) in map {
            let Ok(skill_id) = key.parse::<u64>() else {
                continue;
            };
            if !corrections.contains_key(&skill_id) {
                continue;
            }
            if let Ok(record) = serde_json::from_value::<SkillNameEvidence>(value.clone()) {
                evidence.insert(skill_id, record);
            }
        }
    }
    (corrections, evidence)
}

/// 共鸣魔法名（`resonance_magics`：`id`=道具 104xxx / `skill_id`=7010xxx，两种空间都试）。
fn query_resonance_magic_name(magic_id: u64) -> Option<String> {
    let conn = db_conn();
    conn.query_row(
        "SELECT name FROM resonance_magics WHERE id = ?1 OR skill_id = ?1",
        [magic_id],
        |row| row.get::<_, String>(0),
    )
    .ok()
}

fn query_skill_by_id(skill_id: u32) -> Option<SkillRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, power, type, category, priority, cost, max_hits, \
             COALESCE(transmission, 0), COALESCE(description, ''), \
             COALESCE(counter_type, 'none'), \
             COALESCE(defense_damage_reduction, 0.0), \
             COALESCE(counter_damage_multiplier, 1.0), \
             COALESCE(counter_power_bonus, 0), \
             COALESCE(counter_hit_multiplier, 1.0), \
             counter_hit_override, skill_uid, power_type, \
             COALESCE(power_description, ''), \
             COALESCE(name_en, ''), COALESCE(description_en, ''), \
             COALESCE(has_additional_effects, 0), COALESCE(has_burst, 0), \
             COALESCE(is_combo, 0), COALESCE(is_interrupt, 0), \
             COALESCE(is_charge_skill, 0), \
             COALESCE(usage, 'active'), COALESCE(cost_turn_reduction, 0), \
             COALESCE(is_real_skill, 1), COALESCE(is_effect_container, 0), \
             COALESCE(icon_path, ''), COALESCE(notes, ''), \
             COALESCE(is_swift, 0), COALESCE(qiao_bian_scope, ''), \
             COALESCE(self_cooldown, 0) \
             FROM skills WHERE id = ?1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([skill_id], |row| {
            Ok(SkillRow {
                id: row.get(0)?,
                name: row.get(1)?,
                power: row.get(2)?,
                type_: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                cost: row.get(6)?,
                max_hits: row.get(7)?,
                transmission: row.get(8)?,
                description: row.get(9)?,
                counter_type: row.get(10)?,
                defense_damage_reduction: row.get(11)?,
                counter_damage_multiplier: row.get(12)?,
                counter_power_bonus: row.get(13)?,
                counter_hit_multiplier: row.get(14)?,
                counter_hit_override: row.get(15)?,
                skill_uid: row.get(16)?,
                power_type: row.get(17)?,
                power_description: row.get(18)?,
                name_en: row.get(19)?,
                description_en: row.get(20)?,
                has_additional_effects: row.get(21)?,
                has_burst: row.get(22)?,
                is_combo: row.get(23)?,
                is_interrupt: row.get(24)?,
                is_charge_skill: row.get(25)?,
                usage: row.get(26)?,
                cost_turn_reduction: row.get(27)?,
                is_real_skill: row.get(28)?,
                is_effect_container: row.get(29)?,
                icon_path: row.get(30)?,
                notes: row.get(31)?,
                is_swift: row.get(32)?,
                qiao_bian_scope: row.get(33)?,
                self_cooldown: row.get(34)?,
            })
        })
        .expect("Failed to query skill by id");

    rows.next()?.ok()
}

/// 学习某技能的精灵形态行（技能图鉴详情页用）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct FormLearnRow {
    pub form_uid: String,
    pub pet_name: String,
    pub form_name: String,
    pub primary_type: String,
    /// 学习方式（base/stone/bloodline/legend/level_up 等，源自 v69 learn_method）。
    pub learn_method: String,
    pub learn_level: i32,
}

/// 查询学习某技能的全部精灵形态（按图鉴号排序）。
///
/// 读取 Rust schema 库：`pet_form_skills` 反查（skill_id → form_id），
/// 联 `pet_forms` 取展示字段。
#[uniffi::export]
fn query_forms_by_skill(skill_id: u32) -> Vec<FormLearnRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT pf.form_uid, pf.pet_name, pf.form_name, pf.primary_type, \
             pfs.learn_method, pfs.learn_level \
             FROM pet_form_skills pfs \
             JOIN pet_forms pf ON pf.id = pfs.form_id \
             WHERE pfs.skill_id = ?1 \
             ORDER BY pf.pokedex_no, pf.form_name",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([skill_id], |row| {
            Ok(FormLearnRow {
                form_uid: row.get(0)?,
                pet_name: row.get(1)?,
                form_name: row.get(2)?,
                primary_type: row.get(3)?,
                learn_method: row.get(4)?,
                learn_level: row.get(5)?,
            })
        })
        .expect("Failed to query forms by skill");

    rows.filter_map(|r| r.ok()).collect()
}

/// 特性数据库行。
///
/// 对应 SQLite `traits` 表的一行记录（种子库 v69 schema）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct TraitRow {
    pub trait_id: u32,
    pub name: String,
    pub description: Option<String>,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub name_en: String,
    pub description_en: String,
    /// 是否多效果容器特性（is_effect_container，0/1；对齐 Flutter Trait.isEffectContainer）。
    /// 为真时 description 由多条独立效果组成，客户端应改走 trait_effects 分条展示。
    pub is_effect_container: bool,
}

/// 根据特性名查询特性描述。
///
/// ⚠️ ADR-262（2026-11-03）：`traits.name` **不再唯一** —— 同名可对应多个不同效果的
/// 独立特性实体（实证「游戏的本质」1~6 / 1~20）。本函数 `LIMIT 1` 取行序第一条，
/// 同名时结果**不确定**，仅供无 uid 的旧调用方兜底；展示层应优先用
/// [`query_trait_by_uid`]。
#[uniffi::export]
fn query_trait_by_name(trait_name: String) -> Option<TraitRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, description, \
             COALESCE(name_en, ''), COALESCE(description_en, ''), \
             COALESCE(is_effect_container, 0) \
             FROM traits WHERE name = ?1 LIMIT 1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([trait_name], |row| {
            Ok(TraitRow {
                trait_id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                name_en: row.get(3)?,
                description_en: row.get(4)?,
                is_effect_container: row.get::<_, i64>(5)? != 0,
            })
        })
        .expect("Failed to query trait by name");

    rows.next()?.ok()
}

/// 根据 `trait_uid` 精确查询特性（ADR-262，2026-11-03）。
///
/// `trait_uid` 是精灵↔特性的唯一关联键（`pet_forms.trait_uid`），同名不同效果的
/// 特性靠它区分（如「游戏的本质」1~6 与 1~20 两行）。
/// 展示层的正确取数路径：`pet_forms.trait_uid` → 本函数 → `description`。
#[uniffi::export]
fn query_trait_by_uid(trait_uid: String) -> Option<TraitRow> {
    if trait_uid.trim().is_empty() {
        return None;
    }
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, description, \
             COALESCE(name_en, ''), COALESCE(description_en, ''), \
             COALESCE(is_effect_container, 0) \
             FROM traits WHERE trait_uid = ?1 LIMIT 1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([trait_uid], |row| {
            Ok(TraitRow {
                trait_id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                name_en: row.get(3)?,
                description_en: row.get(4)?,
                is_effect_container: row.get::<_, i64>(5)? != 0,
            })
        })
        .expect("Failed to query trait by uid");

    rows.next()?.ok()
}

/// 术语表数据库行。
///
/// 对应 SQLite `term_glossaries` 表的一行记录。
/// 新增列（2026-08-15）：uid / display_group / is_real_term / alias / related_uids / icon_path。
/// 新增列（2026-09-14）：official_desc_id（官方术语编号，正文标记 `<desc_id=N>` 的 N）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct TermRow {
    pub id: i32,
    /// 术语名称（如"中毒"、"灼烧"）。
    pub term: String,
    /// 术语定义/描述（含 `<desc_id=xxx>` 标记，由客户端渲染）。
    pub definition: String,
    /// 分类（如 "status"、"world"、"mechanic"）。
    pub category: String,
    /// 原始 uid（如 'desc_1001'，用于反向查找关联）。
    pub uid: String,
    /// 展示分组（mark/buff/debuff/weather/other）。
    pub display_group: String,
    /// 是否为 PVP 真实名词（1=真实，0=PVE 专用）。
    pub is_real_term: bool,
    /// 别名 JSON 数组字符串（如 '["毒","poison"]'）。
    pub alias: String,
    /// 相关术语 uid JSON 数组字符串。
    pub related_uids: String,
    /// 图标资源路径。
    pub icon_path: String,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub term_en: String,
    pub definition_en: String,
    pub alias_en: String,
    /// 官方术语编号 = 正文标记 `<desc_id=N>` 中的 N；
    /// 客户端按 desc_id 反查术语必须依赖此字段（旧库/增量包可能为空）。
    pub official_desc_id: Option<i64>,
}

/// 查询所有术语（按 uid 排序）。
#[uniffi::export]
fn query_all_terms() -> Vec<TermRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, term, definition, category, uid, display_group, is_real_term, \
             alias, related_uids, icon_path, \
             COALESCE(term_en, ''), COALESCE(definition_en, ''), COALESCE(alias_en, ''), \
             official_desc_id \
             FROM term_glossaries ORDER BY uid",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([], |row| {
            Ok(TermRow {
                id: row.get(0)?,
                term: row.get(1)?,
                definition: row.get(2)?,
                category: row.get(3)?,
                uid: row.get(4)?,
                display_group: row.get(5)?,
                is_real_term: row.get::<_, i32>(6)? != 0,
                alias: row.get(7)?,
                related_uids: row.get(8)?,
                icon_path: row.get(9)?,
                term_en: row.get(10)?,
                definition_en: row.get(11)?,
                alias_en: row.get(12)?,
                official_desc_id: row.get(13)?,
            })
        })
        .expect("Failed to query terms");

    rows.filter_map(|r| r.ok()).collect()
}

/// 根据 uid 查询单个术语。
#[uniffi::export]
fn query_term_by_uid(uid: String) -> Option<TermRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, term, definition, category, uid, display_group, is_real_term, \
             alias, related_uids, icon_path, \
             COALESCE(term_en, ''), COALESCE(definition_en, ''), COALESCE(alias_en, ''), \
             official_desc_id \
             FROM term_glossaries WHERE uid = ?1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([uid], |row| {
            Ok(TermRow {
                id: row.get(0)?,
                term: row.get(1)?,
                definition: row.get(2)?,
                category: row.get(3)?,
                uid: row.get(4)?,
                display_group: row.get(5)?,
                is_real_term: row.get::<_, i32>(6)? != 0,
                alias: row.get(7)?,
                related_uids: row.get(8)?,
                icon_path: row.get(9)?,
                term_en: row.get(10)?,
                definition_en: row.get(11)?,
                alias_en: row.get(12)?,
                official_desc_id: row.get(13)?,
            })
        })
        .expect("Failed to query term by uid");

    rows.next()?.ok()
}

/// 根据官方术语编号（正文标记 `<desc_id=N>` 的 N）查询单个术语。
///
/// 正文标记 100% 使用 `<desc_id=N>` 形态（而非 `<term_uid=...>`），
/// 客户端按 desc_id 弹解释依赖本接口（Android 术语组件）。
#[uniffi::export]
fn query_term_by_desc_id(desc_id: i64) -> Option<TermRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, term, definition, category, uid, display_group, is_real_term, \
             alias, related_uids, icon_path, \
             COALESCE(term_en, ''), COALESCE(definition_en, ''), COALESCE(alias_en, ''), \
             official_desc_id \
             FROM term_glossaries WHERE official_desc_id = ?1 LIMIT 1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([desc_id], |row| {
            Ok(TermRow {
                id: row.get(0)?,
                term: row.get(1)?,
                definition: row.get(2)?,
                category: row.get(3)?,
                uid: row.get(4)?,
                display_group: row.get(5)?,
                is_real_term: row.get::<_, i32>(6)? != 0,
                alias: row.get(7)?,
                related_uids: row.get(8)?,
                icon_path: row.get(9)?,
                term_en: row.get(10)?,
                definition_en: row.get(11)?,
                alias_en: row.get(12)?,
                official_desc_id: row.get(13)?,
            })
        })
        .expect("Failed to query term by desc id");

    rows.next()?.ok()
}

/// 查询某精灵形态的全部技能（按学习等级排序）。
///
/// 读取 Rust schema 库：`pet_form_skills` 以整数 `form_id`/`skill_id` 关联，
/// 经 `pet_forms.form_uid`（业务键）定位形态。
#[uniffi::export]
fn query_skills_for_form(form_id: String) -> Vec<SkillRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.name, s.power, s.type, s.category, s.priority, s.cost, s.max_hits, \
             COALESCE(s.transmission, 0), COALESCE(s.description, ''), \
             COALESCE(s.counter_type, 'none'), \
             COALESCE(s.defense_damage_reduction, 0.0), \
             COALESCE(s.counter_damage_multiplier, 1.0), \
             COALESCE(s.counter_power_bonus, 0), \
             COALESCE(s.counter_hit_multiplier, 1.0), \
             s.counter_hit_override, s.skill_uid, s.power_type, \
             COALESCE(s.power_description, ''), \
             COALESCE(s.name_en, ''), COALESCE(s.description_en, ''), \
             COALESCE(s.has_additional_effects, 0), COALESCE(s.has_burst, 0), \
             COALESCE(s.is_combo, 0), COALESCE(s.is_interrupt, 0), \
             COALESCE(s.is_charge_skill, 0), \
             COALESCE(s.usage, 'active'), COALESCE(s.cost_turn_reduction, 0), \
             COALESCE(s.is_real_skill, 1), COALESCE(s.is_effect_container, 0), \
             COALESCE(s.icon_path, ''), COALESCE(s.notes, ''), \
             COALESCE(s.is_swift, 0), COALESCE(s.qiao_bian_scope, ''), \
             COALESCE(s.self_cooldown, 0) \
             FROM pet_form_skills pfs \
             JOIN skills s ON s.id = pfs.skill_id \
             JOIN pet_forms pf ON pf.id = pfs.form_id \
             WHERE pf.form_uid = ?1 \
             ORDER BY pfs.learn_level",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([form_id], |row| {
            Ok(SkillRow {
                id: row.get(0)?,
                name: row.get(1)?,
                power: row.get(2)?,
                type_: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                cost: row.get(6)?,
                max_hits: row.get(7)?,
                transmission: row.get(8)?,
                description: row.get(9)?,
                counter_type: row.get(10)?,
                defense_damage_reduction: row.get(11)?,
                counter_damage_multiplier: row.get(12)?,
                counter_power_bonus: row.get(13)?,
                counter_hit_multiplier: row.get(14)?,
                counter_hit_override: row.get(15)?,
                skill_uid: row.get(16)?,
                power_type: row.get(17)?,
                power_description: row.get(18)?,
                name_en: row.get(19)?,
                description_en: row.get(20)?,
                has_additional_effects: row.get(21)?,
                has_burst: row.get(22)?,
                is_combo: row.get(23)?,
                is_interrupt: row.get(24)?,
                is_charge_skill: row.get(25)?,
                usage: row.get(26)?,
                cost_turn_reduction: row.get(27)?,
                is_real_skill: row.get(28)?,
                is_effect_container: row.get(29)?,
                icon_path: row.get(30)?,
                notes: row.get(31)?,
                is_swift: row.get(32)?,
                qiao_bian_scope: row.get(33)?,
                self_cooldown: row.get(34)?,
            })
        })
        .expect("Failed to query skills for form");

    rows.filter_map(|r| r.ok()).collect()
}

/// 带学习方式的技能行（精灵技能池分组用）。
///
/// 对齐 Flutter `pet_form_skills.learn_method`（base/stone/bloodline/legend/level_up）：
/// 技能 Tab「全部/基础/技能石/血脉」分组与队伍编辑技能池筛选的数据源。
#[derive(Debug, Clone, uniffi::Record)]
pub struct SkillWithMethodRow {
    pub id: u32,
    pub name: String,
    pub power: i32,
    pub type_: String,
    pub category: String,
    pub priority: i32,
    pub cost: i32,
    pub max_hits: i32,
    /// 传动值（0=无传动，1/2/3=传动次数）。
    pub transmission: i32,
    /// 技能描述（含 <desc_id=N> 等标记，由客户端渲染时处理）。
    pub description: String,
    /// 应对类型（none / counter_defense / counter_status）。
    pub counter_type: String,
    /// 防御减伤率（0.0~1.0，仅 category=defense 时有意义）。
    pub defense_damage_reduction: f64,
    /// 应对成功伤害倍率（默认 1.0）。
    pub counter_damage_multiplier: f64,
    /// 应对成功威力加成（默认 0）。
    pub counter_power_bonus: i32,
    /// 应对成功连击倍率（默认 1.0）。
    pub counter_hit_multiplier: f64,
    /// 应对成功连击数覆盖（null=不覆盖）。
    pub counter_hit_override: Option<i32>,
    /// 学习方式（base / stone / bloodline / legend / level_up，源自 pet_form_skills.learn_method）。
    pub learn_method: String,
    /// 学习等级（0=无等级，源自 pet_form_skills.learn_level）。
    pub learn_level: i32,
    /// 技能稳定标识（v69 seed.db skill_uid，内容哈希；跨库外键引用目标，2026-08-24 补）。
    pub skill_uid: Option<String>,
    /// 威力类型（NULL=无威力 / fixed=固定威力 / variable=可变威力，2026-08-24 补）。
    pub power_type: Option<String>,
    /// 可变威力技能描述（power_description 列）。
    pub power_description: String,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub name_en: String,
    pub description_en: String,
}

/// 查询某精灵形态的全部技能（含学习方式，技能池分组用）。
///
/// 与 [query_skills_for_form] 同源（pet_form_skills 联 skills），额外返回
/// `learn_method` / `learn_level` 供客户端按「基础/技能石/血脉」分组。
#[uniffi::export]
fn query_skills_for_form_with_method(form_id: String) -> Vec<SkillWithMethodRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.name, s.power, s.type, s.category, s.priority, s.cost, s.max_hits, \
             COALESCE(s.transmission, 0), COALESCE(s.description, ''), \
             COALESCE(s.counter_type, 'none'), \
             COALESCE(s.defense_damage_reduction, 0.0), \
             COALESCE(s.counter_damage_multiplier, 1.0), \
             COALESCE(s.counter_power_bonus, 0), \
             COALESCE(s.counter_hit_multiplier, 1.0), \
             s.counter_hit_override, s.skill_uid, s.power_type, \
             COALESCE(s.power_description, ''), \
             COALESCE(s.name_en, ''), COALESCE(s.description_en, ''), \
             COALESCE(pfs.learn_method, 'level_up'), COALESCE(pfs.learn_level, 0) \
             FROM pet_form_skills pfs \
             JOIN skills s ON s.id = pfs.skill_id \
             JOIN pet_forms pf ON pf.id = pfs.form_id \
             WHERE pf.form_uid = ?1 \
             ORDER BY pfs.learn_level",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([form_id], |row| {
            Ok(SkillWithMethodRow {
                id: row.get(0)?,
                name: row.get(1)?,
                power: row.get(2)?,
                type_: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                cost: row.get(6)?,
                max_hits: row.get(7)?,
                transmission: row.get(8)?,
                description: row.get(9)?,
                counter_type: row.get(10)?,
                defense_damage_reduction: row.get(11)?,
                counter_damage_multiplier: row.get(12)?,
                counter_power_bonus: row.get(13)?,
                counter_hit_multiplier: row.get(14)?,
                counter_hit_override: row.get(15)?,
                skill_uid: row.get(16)?,
                power_type: row.get(17)?,
                power_description: row.get(18)?,
                name_en: row.get(19)?,
                description_en: row.get(20)?,
                learn_method: row.get(21)?,
                learn_level: row.get(22)?,
            })
        })
        .expect("Failed to query skills for form");

    rows.filter_map(|r| r.ok()).collect()
}

// ══════════════════════════════════════════════
//  共鸣魔法 / 技能效果 / 特性效果（2026-08-24 P0 数据源闭环）
// ══════════════════════════════════════════════

/// 共鸣魔法图鉴行。
///
/// 对应 SQLite `resonance_magics` 表（id 即游戏道具 item_id，104001~104007）。
/// 2026-08-24 补全字段：player_magic_id / skill_id / is_released / sort_order /
/// target_blood_limit / icon_local_path / notes（对齐 Flutter v69 schema）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct ResonanceMagicRow {
    /// 道具 ID（BAG_ITEM_CONF.id；阵容码 magicId 引用此值）。
    pub item_id: i64,
    pub name: String,
    /// 效果描述（以最新版为准）。
    pub description: String,
    /// 每场战斗可使用次数（默认 1）。
    pub max_uses: i32,
    /// 使用后冷却回合数（0=无冷却）。
    pub cooldown: i32,
    /// 玩家魔法 ID（PLAYER_MAGIC_CONF.id，100001~100007）。
    pub player_magic_id: Option<i64>,
    /// 技能 ID（7010010~7010070；共鸣魔法技能不入 skills 表）。
    pub skill_id: Option<i64>,
    /// 是否已上线（0=未上线，1=已上线；UI 仅展示已上线）。
    pub is_released: bool,
    /// 排序序号（BAG_ITEM_CONF.sort_id，301001~301008）。
    pub sort_order: i32,
    /// 血脉限制 JSON 数组字符串（null=不限制，如 "[3]"=火血脉）。
    pub target_blood_limit: Option<String>,
    /// 图标本地相对路径（如 "icons/resonance_magics/7010010.webp"）。
    pub icon_local_path: Option<String>,
    /// 备注（如遁逃术"PVP 不生效"）。
    pub notes: Option<String>,
    /// i18n 英文列（ADR-010，为空则回退中文）。
    pub name_en: String,
    pub description_en: String,
}

/// 查询全部共鸣魔法（按 sort_order 升序，UI 直接消费）。
#[uniffi::export]
fn query_resonance_magics() -> Vec<ResonanceMagicRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, COALESCE(description, ''), COALESCE(max_uses, 1), \
             COALESCE(cooldown, 0), player_magic_id, skill_id, COALESCE(is_released, 0), \
             COALESCE(sort_order, 0), target_blood_limit, icon_local_path, notes, \
             COALESCE(name_en, ''), COALESCE(description_en, '') \
             FROM resonance_magics ORDER BY COALESCE(sort_order, 0)",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([], |row| {
            Ok(ResonanceMagicRow {
                item_id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                max_uses: row.get(3)?,
                cooldown: row.get(4)?,
                player_magic_id: row.get(5)?,
                skill_id: row.get(6)?,
                is_released: row.get::<_, i32>(7)? != 0,
                sort_order: row.get(8)?,
                target_blood_limit: row.get(9)?,
                icon_local_path: row.get(10)?,
                notes: row.get(11)?,
                name_en: row.get(12)?,
                description_en: row.get(13)?,
            })
        })
        .expect("Failed to query resonance magics");

    rows.filter_map(|r| r.ok()).collect()
}

/// 按道具 ID 查询单个共鸣魔法（阵容码 magicId 反查，未找到返回 None）。
#[uniffi::export]
fn query_resonance_magic_by_item_id(item_id: i64) -> Option<ResonanceMagicRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, COALESCE(description, ''), COALESCE(max_uses, 1), \
             COALESCE(cooldown, 0), player_magic_id, skill_id, COALESCE(is_released, 0), \
             COALESCE(sort_order, 0), target_blood_limit, icon_local_path, notes, \
             COALESCE(name_en, ''), COALESCE(description_en, '') \
             FROM resonance_magics WHERE id = ?1",
        )
        .expect("Failed to prepare query");

    let mut rows = stmt
        .query_map([item_id], |row| {
            Ok(ResonanceMagicRow {
                item_id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                max_uses: row.get(3)?,
                cooldown: row.get(4)?,
                player_magic_id: row.get(5)?,
                skill_id: row.get(6)?,
                is_released: row.get::<_, i32>(7)? != 0,
                sort_order: row.get(8)?,
                target_blood_limit: row.get(9)?,
                icon_local_path: row.get(10)?,
                notes: row.get(11)?,
                name_en: row.get(12)?,
                description_en: row.get(13)?,
            })
        })
        .expect("Failed to query resonance magic by item id");

    rows.next()?.ok()
}

/// 技能效果条目行。
///
/// 对应 SQLite `skill_effects` 表（按 skill_uid 关联 skills.skill_uid）。
/// 2026-08-24 P0 数据源闭环：Flutter v51 结构化技能效果迁移入 Rust 种子库。
#[derive(Debug, Clone, uniffi::Record)]
pub struct SkillEffectRow {
    /// 效果序号（同技能内从 0 递增）。
    pub effect_index: i32,
    /// 效果标签（如"光系"、"应对"）。
    pub effect_label: String,
    /// 效果文本（如"光系：30%魔攻"）。
    pub effect_text: String,
    /// 效果类型 JSON 数组字符串（如 `["buff"]`，客户端解析）。
    pub effect_types: String,
}

/// 查询某技能的全部结构化效果（按 effect_index 升序；无效果返回空列表）。
#[uniffi::export]
fn query_skill_effects(skill_uid: String) -> Vec<SkillEffectRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT effect_index, COALESCE(effect_label, ''), effect_text, COALESCE(effect_types, '[]') \
             FROM skill_effects WHERE skill_uid = ?1 ORDER BY effect_index",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([skill_uid], |row| {
            Ok(SkillEffectRow {
                effect_index: row.get(0)?,
                effect_label: row.get(1)?,
                effect_text: row.get(2)?,
                effect_types: row.get(3)?,
            })
        })
        .expect("Failed to query skill effects");

    rows.filter_map(|r| r.ok()).collect()
}

/// 特性效果条目行。
///
/// 对应 SQLite `trait_effects` 表（按 trait_uid 关联 traits.trait_uid）。
/// 2026-08-24 P0 数据源闭环：Flutter v51 结构化特性效果迁移入 Rust 种子库。
#[derive(Debug, Clone, uniffi::Record)]
pub struct TraitEffectRow {
    /// 效果序号（同特性内从 0 递增）。
    pub effect_index: i32,
    /// 效果标签（如"电"、"普通球"）。
    pub effect_label: String,
    /// 效果文本（如"电：自身+100点速度"）。
    pub effect_text: String,
    /// 效果类型 JSON 数组字符串（如 `["buff"]`，客户端解析）。
    pub effect_types: String,
}

/// 查询某特性的全部结构化效果（按 effect_index 升序；无效果返回空列表）。
#[uniffi::export]
fn query_trait_effects(trait_uid: String) -> Vec<TraitEffectRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT effect_index, COALESCE(effect_label, ''), effect_text, COALESCE(effect_types, '[]') \
             FROM trait_effects WHERE trait_uid = ?1 ORDER BY effect_index",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([trait_uid], |row| {
            Ok(TraitEffectRow {
                effect_index: row.get(0)?,
                effect_label: row.get(1)?,
                effect_text: row.get(2)?,
                effect_types: row.get(3)?,
            })
        })
        .expect("Failed to query trait effects");

    rows.filter_map(|r| r.ok()).collect()
}

/// 按特性名查询结构化效果（join traits.name → trait_uid；traits.name UNIQUE）。
///
/// 2026-08-25 P0 数据源闭环：Android PetForm 无 trait_uid 字段，详情页直接以
/// traitName 拉取效果条目（对齐 Flutter trait_effects 按 trait_uid 关联语义）。
#[uniffi::export]
fn query_trait_effects_by_name(trait_name: String) -> Vec<TraitEffectRow> {
    let conn = db_conn();
    let mut stmt = conn
        .prepare(
            "SELECT te.effect_index, COALESCE(te.effect_label, ''), te.effect_text, COALESCE(te.effect_types, '[]') \
             FROM trait_effects te JOIN traits t ON t.trait_uid = te.trait_uid \
             WHERE t.name = ?1 ORDER BY te.effect_index",
        )
        .expect("Failed to prepare query");

    let rows = stmt
        .query_map([trait_name], |row| {
            Ok(TraitEffectRow {
                effect_index: row.get(0)?,
                effect_label: row.get(1)?,
                effect_text: row.get(2)?,
                effect_types: row.get(3)?,
            })
        })
        .expect("Failed to query trait effects by name");

    rows.filter_map(|r| r.ok()).collect()
}

// ══════════════════════════════════════════════
//  队伍持久化（可写 teams.db，替代 SharedPreferences）
// ══════════════════════════════════════════════
//
// 数据写入 Rust Core 管理的 SQLite（独立性：与只读种子库 TEAM_DB 分离），
// 前端（Kotlin）不再直接操作 SharedPreferences —— 符合 L1-013。
// 表结构：
//   teams(id TEXT PK, name TEXT NOT NULL, created_at INTEGER, updated_at INTEGER)
//   team_slots(team_id TEXT, slot_index INTEGER 0..5, pet_form_uid TEXT NULL,
//              skills_json TEXT, nature TEXT NULL, bloodline TEXT NULL,
//              canonical_json TEXT NULL,
//              PRIMARY KEY(team_id, slot_index))
// skills 以 JSON 数组字符串存储（如 "[101,102]"），避免多次 join。

/// 队伍槽位记录（UniFFI 可传输）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiTeamSlot {
    /// 对应精灵 form_uid（空槽为 None）。
    pub pet_form_uid: Option<String>,
    /// 已选技能 ID（skill_id，最多 4 个）。
    pub skills: Vec<i64>,
    /// 性格名（30 选 1，游戏内格式）。
    pub nature: Option<String>,
    /// 血脉名（自由文本）。
    pub bloodline: Option<String>,
    /// TeamCanonical 格式的完整槽位 JSON（优先使用，回退旧字段）。
    pub canonical_json: Option<String>,
    /// 槽位类型：`normal`（常规精灵）/ `random`（随机精灵位）。
    /// 大师以下对局可选择随机精灵；随机槽位不绑定具体精灵（pet_form_uid 为空），
    /// 每局由游戏随机抽取。旧数据缺省为 normal（幂等 ALTER 补列默认值）。
    pub slot_type: String,
    /// 随机精灵指定属性（英文枚举名，如 "grass"/"fire"/"ground"；非随机槽位为 None）。
    /// 游戏内随机精灵可指定属性（阵容码 baseConfId=10000+unit_type 编码；见 LineupCode.kt）。
    pub random_type: Option<String>,
}

/// 精灵养成配置记录（UniFFI 可传输）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiPetBuild {
    pub id: String,
    pub pet_form_uid: String,
    pub pet_name: String,
    pub form_name: String,
    pub primary_type: String,
    pub secondary_type: Option<String>,
    pub nature: String,
    pub bloodline: String,
    /// 技能 ID 列表 JSON 字符串（如 "[101,102,103,104]"）
    pub skill_ids: String,
    /// 技能名称列表 JSON 字符串
    pub skill_names: String,
    pub iv_hp: i64,
    pub iv_attack: i64,
    pub iv_magic_attack: i64,
    pub iv_defense: i64,
    pub iv_magic_defense: i64,
    pub iv_speed: i64,
    /// 标签列表 JSON 字符串
    pub tags: String,
    pub description: String,
    pub created_at: i64,
    /// 本地最后修改时间（Unix **秒**；0 = 未知/旧数据）。
    ///
    /// ADR-186 v1.1：与队伍同义——跨端合并的版本令牌。旧实现该列只写不读，
    /// 客户端无法判断本地与云端谁更新，只能全量覆盖或只推不拉。
    pub updated_at: i64,
    /// 云同步脏标记：本地有改动待上传为 true；云端恢复写入为 false（对齐 FfiTeam.is_dirty）。
    pub is_dirty: bool,
    /// 归属账号 ID（null = 离线 / 旧数据；对齐 Flutter pet_builds.account_id，账号隔离字段）。
    pub account_id: Option<String>,
    /// 捕捉球类型（空串 = 未指定；对齐 Flutter pet_builds.ball_type，入主存储替代 prefs 双写）。
    pub ball_type: String,
    /// 是否已发布到配置广场（pet_builds.is_shared；ADR-035 D8 投稿契约，分享链路单独立项）。
    pub is_shared: bool,
    /// 分享业务 ID（pet_builds.shared_build_id；null = 未分享，取消分享时清空）。
    pub shared_build_id: Option<String>,
    /// 发布标题（pet_builds.publish_title；空串 = 未发布，UI 默认「精灵名+形态名」）。
    pub publish_title: String,
    /// 发布描述（pet_builds.publish_description；空串 = 未填写）。
    pub publish_description: String,
}

/// 队伍记录（UniFFI 可传输）。
#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiTeam {
    pub id: String,
    pub name: String,
    /// 6 槽位（可能不足 6 项，缺省视为空槽）。
    pub slots: Vec<FfiTeamSlot>,
    /// 云同步脏标记：本地有改动待上传为 true；云端恢复写入为 false。
    pub is_dirty: bool,
    /// 本地最后修改时间（Unix **秒**；0 = 未知/旧数据）。
    ///
    /// 为什么需要（ADR-186 队伍跨端同步）：跨端合并按「谁更新」裁决——
    /// 旧实现该列只存不读，客户端无法判断本地与云端哪份更新，只能全量覆盖
    /// （会把别端刚改的配置冲掉）。`save_team` 写当前时刻；`save_team_synced`
    /// 保留调用方给的云端时间（见 `save_team_internal`）。
    pub updated_at: i64,
    /// 共鸣魔法道具 ID（null = 未携带；对齐 Flutter teams.resonance_magic_item_id，
    /// 引用 resonance_magics.item_id）。ADR-028 入主存储，替代 prefs 兜底。
    pub resonance_magic_item_id: Option<i64>,
    /// 队伍标签 JSON 数组字符串（如 "[\"速攻\",\"控场\"]"，对齐 Flutter tags_cache；
    /// 存储格式对齐 pet_builds.tags 先例）。
    pub tags: String,
    /// 队伍描述（空串 = 无描述；对齐 Flutter teams.publish_description）。
    pub description: String,
    /// 是否公开阵容（false = 私有；对齐 Flutter teams.is_shared）。
    pub is_shared: bool,
    /// 归属账号 ID（null = 离线 / 旧数据；对齐 Flutter teams.account_id，账号隔离字段）。
    pub account_id: Option<String>,
    /// 队伍用途：`selfUse`（自用）/ `sharing`（分享）；公开阵容为 sharing。
    /// 对齐 Flutter TeamPurpose（上传 SavedTeamSpec.purpose 消费）。
    pub purpose: String,
    /// 分享阵容 ID（PG shared_lineups.id UUID；发布成功后回写，取消分享保留。
    /// 对齐 Flutter teams.shared_lineup_id）。
    pub shared_lineup_id: Option<String>,
    /// 发布状态（B23 二批 · ADR-234，2026-11-02；与 Web `teamStore.publishState` 同名同义）：
    /// `none` = 从未尝试 / `ok` = 最近一次发布成功 / `failed` = 最近一次失败（原因见
    /// [`last_publish_error`]）。旧库缺列 ⇒ 读为 `none`（迁移 DEFAULT）。
    ///
    /// 为什么要落库而不是派生：旧徽标按 `is_shared && shared_lineup_id == null` 推断
    /// 「发布失败」，**失败原因与时间不可见**（Web/Windows 有，Android 无）。
    pub publish_state: String,
    /// 最近一次发布失败原因（`publish_state == "failed"` 时有值；成功 / 未尝试为 null）。
    pub last_publish_error: Option<String>,
    /// 最近一次发布尝试时刻（Unix **毫秒**；null = 从未尝试）。
    pub last_publish_at_ms: Option<i64>,
}

/// 初始化队伍库（可写 SQLite）。
///
/// [db_path]：teams.db 的绝对路径（Android 传 filesDir/teams.db）。
/// 首次调用建表；幂等，重复调用仅复用已有连接。
///
/// schema 迁移（2026-08-14 云同步）：
/// - teams 增加 is_dirty 列（旧库 ALTER 补列，失败即已有该列则忽略）
/// - 新增 deleted_team_uids 表（记录本地删除的队伍 UID，供增量同步上报）
#[uniffi::export]
fn init_team_db(db_path: String) {
    let conn = rusqlite::Connection::open(&db_path).expect("Failed to open team database");
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS teams (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            is_dirty INTEGER NOT NULL DEFAULT 1,
            resonance_magic_item_id INTEGER,
            tags TEXT NOT NULL DEFAULT '[]',
            description TEXT NOT NULL DEFAULT '',
            is_shared INTEGER NOT NULL DEFAULT 0,
            account_id TEXT,
            purpose TEXT NOT NULL DEFAULT 'selfUse',
            shared_lineup_id TEXT,
            publish_state TEXT NOT NULL DEFAULT 'none',
            last_publish_error TEXT,
            last_publish_at_ms INTEGER
        );
        CREATE TABLE IF NOT EXISTS team_slots (
            team_id TEXT NOT NULL,
            slot_index INTEGER NOT NULL,
            pet_form_uid TEXT,
            skills_json TEXT NOT NULL,
            nature TEXT,
            bloodline TEXT,
            canonical_json TEXT,
            slot_type TEXT NOT NULL DEFAULT 'normal',
            random_type TEXT,
            PRIMARY KEY (team_id, slot_index)
        );
        CREATE TABLE IF NOT EXISTS deleted_team_uids (
            uid TEXT PRIMARY KEY,
            deleted_at INTEGER NOT NULL
        );
        -- ADR-186 v1.1：精灵配置删除墓碑（与队伍同语义；旧实现硬删无追踪 ⇒ 删除永不传播）
        CREATE TABLE IF NOT EXISTS deleted_pet_build_uids (
            uid TEXT PRIMARY KEY,
            deleted_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS game_skill_id_maps (
            game_skill_id INTEGER PRIMARY KEY,
            local_skill_uid INTEGER NOT NULL,
            is_player_version INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS game_pet_id_maps (
            game_base_conf_id INTEGER PRIMARY KEY,
            local_form_uid TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pet_builds (
            id TEXT PRIMARY KEY,
            pet_form_uid TEXT NOT NULL,
            pet_name TEXT NOT NULL,
            form_name TEXT NOT NULL,
            primary_type TEXT NOT NULL,
            secondary_type TEXT,
            nature TEXT NOT NULL DEFAULT '无修正',
            bloodline TEXT NOT NULL DEFAULT '',
            skill_ids TEXT NOT NULL DEFAULT '[]',
            skill_names TEXT NOT NULL DEFAULT '[]',
            iv_hp INTEGER NOT NULL DEFAULT 0,
            iv_attack INTEGER NOT NULL DEFAULT 0,
            iv_magic_attack INTEGER NOT NULL DEFAULT 0,
            iv_defense INTEGER NOT NULL DEFAULT 0,
            iv_magic_defense INTEGER NOT NULL DEFAULT 0,
            iv_speed INTEGER NOT NULL DEFAULT 0,
            tags TEXT NOT NULL DEFAULT '[]',
            description TEXT NOT NULL DEFAULT '',
            is_dirty INTEGER NOT NULL DEFAULT 1,
            account_id TEXT,
            ball_type TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            -- ADR-035 D8（2026-08-31）投稿契约字段（可空/带默认，分享功能链路单独立项）
            is_shared INTEGER NOT NULL DEFAULT 0,
            shared_build_id TEXT,
            publish_title TEXT DEFAULT '',
            publish_description TEXT DEFAULT ''
        );
        PRAGMA journal_mode=WAL;",
    )
    .expect("Failed to init team schema");
    // 旧库迁移：补 is_dirty 列（已有该列时报错则忽略）
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN is_dirty INTEGER NOT NULL DEFAULT 1;");
    // 旧库迁移：补 canonical_json 列（已有该列时报错则忽略）
    let _ = conn.execute_batch("ALTER TABLE team_slots ADD COLUMN canonical_json TEXT;");
    // 旧库迁移：补 slot_type 列（2026-08-22 随机精灵位支持）。
    // 幂等：旧库无该列 → 补列默认 'normal'，历史队伍全部按常规精灵处理，数据不受影响；
    // 新库建表已含该列 → ALTER 报错被忽略。符合既有「ALTER 补列」迁移先例（is_dirty/canonical_json）。
    let _ = conn.execute_batch(
        "ALTER TABLE team_slots ADD COLUMN slot_type TEXT NOT NULL DEFAULT 'normal';",
    );
    // 旧库迁移：补 random_type 列（2026-08-22 随机精灵指定属性）。
    // 可空列无需默认值：旧数据全为 NULL（=未指定属性），读取兼容。
    let _ = conn.execute_batch("ALTER TABLE team_slots ADD COLUMN random_type TEXT;");
    // 旧库迁移：补队伍元数据 5 列（2026-08-25 ADR-028：共鸣魔法/标签/描述/公开/账号入主存储）。
    // 幂等：旧库无该列 → 补列（可空列无默认 / 文本列带默认值）；新库建表已含 → ALTER 报错忽略。
    // 旧数据元数据为空，由 Android TeamRepository.migrateMetaOnce 从 teams_meta prefs 一次性回填。
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN resonance_magic_item_id INTEGER;");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN description TEXT NOT NULL DEFAULT '';");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN account_id TEXT;");
    // 旧库迁移：补 purpose / shared_lineup_id 列（2026-08-25 ADR-028 第二部分：
    // 完整契约对齐——队伍用途 + 分享阵容关联；新库建表已含 → ALTER 报错忽略）。
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN purpose TEXT NOT NULL DEFAULT 'selfUse';");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN shared_lineup_id TEXT;");
    // 旧库迁移：补发布状态三列（B23 二批 · ADR-234，2026-11-02；新库建表已含 → ALTER 报错忽略）。
    // 旧数据 publish_state 默认 'none'（未尝试），徽标在消费端按显式状态渲染，不再派生推断。
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN publish_state TEXT NOT NULL DEFAULT 'none';");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN last_publish_error TEXT;");
    let _ = conn.execute_batch("ALTER TABLE teams ADD COLUMN last_publish_at_ms INTEGER;");
    // 旧库迁移：补 pet_builds 三列（2026-08-25 ADR-028 第三部分：云同步脏标记 + 账号隔离 +
    // 捕捉球类型入主存储；新库建表已含 → ALTER 报错忽略）。
    // 旧数据 is_dirty 默认 1（视为待上传，由 Android 增量上传兜底）、account_id 为空（离线数据）。
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN is_dirty INTEGER NOT NULL DEFAULT 1;");
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN account_id TEXT;");
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN ball_type TEXT NOT NULL DEFAULT '';");
    // ADR-035 D8（2026-08-31）：投稿契约字段幂等 ALTER（新库建表已含 → 报错忽略）
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;");
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN shared_build_id TEXT;");
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN publish_title TEXT DEFAULT '';");
    let _ = conn.execute_batch("ALTER TABLE pet_builds ADD COLUMN publish_description TEXT DEFAULT '';");
    // 重新指向（幂等）：旧连接随赋值释放（WAL 落盘由 SQLite 保证）。
    *TEAM_DB.lock().unwrap_or_else(|e| e.into_inner()) = Some(conn);
}

/// 保存队伍（单事务：upsert 队伍 + 重写槽位；任一失败整体回滚，不产生半写状态）。
///
/// 本地保存默认标记 is_dirty=1（待上传）；云端恢复写入请用 [save_team_synced]。
#[uniffi::export]
fn save_team(team: FfiTeam) -> bool {
    save_team_internal(team, true, None)
}

/// 保存队伍且不标脏（云端写入专用，is_dirty=0）。
///
/// **时间戳语义**（ADR-186）：`team.updated_at > 0` 时沿用该时间（云端行的真实修改时间），
/// 否则写当前时刻。合并拉取时必须保留云端时间——否则「别端旧版本」会被盖上本地新时间，
/// 下一次比较就永远判不出谁更新（旧实现整列恒写 now，正是跨端同步无法收敛的根因）。
#[uniffi::export]
fn save_team_synced(team: FfiTeam) -> bool {
    let explicit = if team.updated_at > 0 {
        Some(team.updated_at)
    } else {
        None
    };
    save_team_internal(team, false, explicit)
}

/// save_team / save_team_synced 的公共实现（[dirty] 决定是否标脏）。
fn save_team_internal(team: FfiTeam, dirty: bool, updated_at_override: Option<i64>) -> bool {
    let conn = team_db_conn();
    let tx = match conn.unchecked_transaction() {
        Ok(tx) => tx,
        Err(_) => return false,
    };
    let now = updated_at_override.unwrap_or_else(chrono_now_unix);
    let dirty_flag = i64::from(dirty);
    let shared_flag = i64::from(team.is_shared);
    let result = tx.execute(
        "INSERT INTO teams (id, name, created_at, updated_at, is_dirty,
            resonance_magic_item_id, tags, description, is_shared, account_id,
            purpose, shared_lineup_id, publish_state, last_publish_error, last_publish_at_ms)
         VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           updated_at = excluded.updated_at,
           is_dirty = excluded.is_dirty,
           resonance_magic_item_id = excluded.resonance_magic_item_id,
           tags = excluded.tags,
           description = excluded.description,
           is_shared = excluded.is_shared,
           account_id = excluded.account_id,
           purpose = excluded.purpose,
           shared_lineup_id = excluded.shared_lineup_id,
           publish_state = excluded.publish_state,
           last_publish_error = excluded.last_publish_error,
           last_publish_at_ms = excluded.last_publish_at_ms",
        rusqlite::params![
            team.id,
            team.name,
            now,
            dirty_flag,
            team.resonance_magic_item_id,
            team.tags,
            team.description,
            shared_flag,
            team.account_id,
            team.purpose,
            team.shared_lineup_id,
            team.publish_state,
            team.last_publish_error,
            team.last_publish_at_ms,
        ],
    );
    if result.is_err() {
        return false; // tx Drop 时自动回滚
    }
    // 槽位整表重写前先清旧数据（保持 id 幂等）
    if tx
        .execute("DELETE FROM team_slots WHERE team_id = ?1", &[&team.id])
        .is_err()
    {
        return false;
    }
    for (idx, slot) in team.slots.iter().enumerate() {
        let skills_json = serde_json::to_string(&slot.skills).unwrap_or_else(|_| "[]".to_string());
        let inserted = tx.execute(
            "INSERT INTO team_slots (team_id, slot_index, pet_form_uid, skills_json, nature, bloodline, canonical_json, slot_type, random_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                team.id,
                idx as i64,
                slot.pet_form_uid,
                skills_json,
                slot.nature,
                slot.bloodline,
                slot.canonical_json,
                slot.slot_type,
                slot.random_type,
            ],
        );
        if inserted.is_err() {
            return false;
        }
    }
    tx.commit().is_ok()
}

/// 按 ID 加载队伍（不存在返回 None）。
#[uniffi::export]
fn load_team(id: String) -> Option<FfiTeam> {
    let conn = team_db_conn();
    let row_result = conn.query_row(
        "SELECT name, is_dirty, resonance_magic_item_id, tags, description, is_shared, account_id,
                purpose, shared_lineup_id, updated_at,
                publish_state, last_publish_error, last_publish_at_ms
         FROM teams WHERE id = ?1",
        &[&id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i32>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, i64>(9)?,
                // B23 二批：旧库迁移前已建的库 ALTER 后三列恒有（DEFAULT 'none'）；
                // Option 读兼容极端半迁移态（列在但值为 NULL 的 error/at）。
                row.get::<_, Option<String>>(10)?.unwrap_or_else(|| "none".to_string()),
                row.get::<_, Option<String>>(11)?,
                row.get::<_, Option<i64>>(12)?,
            ))
        },
    );
    let (name, is_dirty, resonance_magic_item_id, tags, description, is_shared, account_id, purpose, shared_lineup_id, updated_at, publish_state, last_publish_error, last_publish_at_ms) =
        match row_result {
            Ok(v) => v,
            Err(_) => return None,
        };
    let mut stmt = conn
        .prepare(
            "SELECT pet_form_uid, skills_json, nature, bloodline, canonical_json, slot_type, random_type
             FROM team_slots WHERE team_id = ?1 ORDER BY slot_index",
        )
        .ok()?;
    let rows = stmt
        .query_map([&id], |row| {
            let skills_json: String = row.get(1)?;
            let skills: Vec<i64> = serde_json::from_str(&skills_json).unwrap_or_default();
            Ok(FfiTeamSlot {
                pet_form_uid: row.get(0)?,
                skills,
                nature: row.get(2)?,
                bloodline: row.get(3)?,
                canonical_json: row.get(4)?,
                // 旧库缺列时 SQLite row.get 返回 null → 兜底为 normal（读取兼容旧数据）
                slot_type: row.get::<_, Option<String>>(5)?.unwrap_or_else(|| "normal".to_string()),
                random_type: row.get(6)?,
            })
        })
        .ok()?;
    Some(FfiTeam {
        id,
        name,
        slots: rows.filter_map(|r| r.ok()).collect(),
        is_dirty: is_dirty != 0,
        updated_at,
        resonance_magic_item_id,
        tags,
        description,
        is_shared: is_shared != 0,
        account_id,
        purpose,
        shared_lineup_id,
        publish_state,
        last_publish_error,
        last_publish_at_ms,
    })
}

/// 获取全部队伍（按更新时间倒序，最新在前）。
#[uniffi::export]
fn list_teams() -> Vec<FfiTeam> {
    let conn = team_db_conn();
    let mut stmt = match conn.prepare("SELECT id FROM teams ORDER BY updated_at DESC") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let ids = match stmt.query_map([], |row| row.get::<_, String>(0)) {
        Ok(rows) => rows.filter_map(|r| r.ok()).collect::<Vec<_>>(),
        Err(_) => return Vec::new(),
    };
    // 释放 stmt（不可变借用）后逐个 load_team 会再次加锁——死锁风险，
    // 故在此锁内内联查询槽位。
    let mut teams = Vec::with_capacity(ids.len());
    for id in ids {
        // 查询队伍名 + 脏标记 + 元数据 + 槽位（同一连接内顺序查询，不递归加锁）
        let (name, is_dirty, resonance_magic_item_id, tags, description, is_shared, account_id, purpose, shared_lineup_id, updated_at, publish_state, last_publish_error, last_publish_at_ms) =
            conn.query_row(
                "SELECT name, is_dirty, resonance_magic_item_id, tags, description, is_shared, account_id,
                        purpose, shared_lineup_id, updated_at,
                        publish_state, last_publish_error, last_publish_at_ms
                 FROM teams WHERE id = ?1",
                &[&id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, i32>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, Option<String>>(8)?,
                        row.get::<_, i64>(9)?,
                        // B23 二批：与 load_team 同源（列映射单点语义，禁止两处分叉）。
                        row.get::<_, Option<String>>(10)?.unwrap_or_else(|| "none".to_string()),
                        row.get::<_, Option<String>>(11)?,
                        row.get::<_, Option<i64>>(12)?,
                    ))
                },
            )
            // 队伍行不存在时回退缺省元组（原 10 元组依赖 Default；扩列后 13 元组手写
            // 同语义缺省——publish_state='none'，其余 None/0，禁止派生宏省略）。
            .unwrap_or((
                String::new(),
                1i64,
                None,
                "[]".to_string(),
                String::new(),
                0i32,
                None,
                "selfUse".to_string(),
                None,
                0i64,
                "none".to_string(),
                None,
                None,
            ));
        let mut stmt = conn
            .prepare(
                "SELECT pet_form_uid, skills_json, nature, bloodline, canonical_json, slot_type, random_type\n                 FROM team_slots WHERE team_id = ?1 ORDER BY slot_index",
            )
            .ok();
        let slots = match stmt.as_mut() {
            Some(s) => s
                .query_map([&id], |row| {
                    let skills_json: String = row.get(1)?;
                    let skills: Vec<i64> = serde_json::from_str(&skills_json).unwrap_or_default();
                    Ok(FfiTeamSlot {
                        pet_form_uid: row.get(0)?,
                        skills,
                        nature: row.get(2)?,
                        bloodline: row.get(3)?,
                        canonical_json: row.get(4)?,
                        slot_type: row
                            .get::<_, Option<String>>(5)?
                            .unwrap_or_else(|| "normal".to_string()),
                        random_type: row.get(6)?,
                    })
                })
                .ok()
                .map(|rows| rows.filter_map(|r| r.ok()).collect::<Vec<_>>())
                .unwrap_or_default(),
            None => Vec::new(),
        };
        teams.push(FfiTeam {
            id,
            name,
            slots,
            is_dirty: is_dirty != 0,
            updated_at,
            resonance_magic_item_id,
            tags,
            description,
            is_shared: is_shared != 0,
            account_id,
            purpose,
            shared_lineup_id,
            publish_state,
            last_publish_error,
            last_publish_at_ms,
        });
    }
    teams
}

/// 删除队伍（级联删除槽位数据），并把 UID 记入 deleted_team_uids 供增量同步上报。
///
/// 说明：仅本地新建队伍（时间戳 id）也会记录——服务端删除不存在的 UID 为无害 no-op，
/// 与 Flutter 端 deleted_team_uids 语义一致（宁多报不漏报）。
#[uniffi::export]
fn delete_team(id: String) -> bool {
    let conn = team_db_conn();
    // 先记录删除 UID（幂等：ON CONFLICT 覆盖时间）
    let _ = conn.execute(
        "INSERT INTO deleted_team_uids (uid, deleted_at) VALUES (?1, ?2)
         ON CONFLICT(uid) DO UPDATE SET deleted_at = excluded.deleted_at",
        rusqlite::params![id, chrono_now_unix()],
    );
    conn.execute("DELETE FROM team_slots WHERE team_id = ?1", &[&id]).is_ok()
        && conn.execute("DELETE FROM teams WHERE id = ?1", &[&id]).is_ok()
}

/// **应用云端删除**：本地删队但**不记删除上报**（`deleted_team_uids` 不写）。
///
/// 场景（ADR-186）：拉取合并时发现「云端已无此队、本地自上次同步后未改过」⇒ 本地删除
/// 只是**跟随**云端，不能再往云端报一次删除（否则另一端刚恢复的同名 UID 会被再次删掉）。
/// 用户主动删除请用 [delete_team]（会记 tombstone 供上报）。
#[uniffi::export]
fn delete_team_local(id: String) -> bool {
    let conn = team_db_conn();
    conn.execute("DELETE FROM team_slots WHERE team_id = ?1", &[&id]).is_ok()
        && conn.execute("DELETE FROM teams WHERE id = ?1", &[&id]).is_ok()
}

/// 保存精灵养成配置（upsert，本地编辑路径：强制标脏 is_dirty=1 待上传）。
///
/// 云端恢复写入请用 [save_pet_build_synced]（is_dirty=0）。account_id / ball_type
/// 取自 [FfiPetBuild]（账号隔离 + 捕捉球入主存储，2026-08-25）。
#[uniffi::export]
fn save_pet_build(build: FfiPetBuild) -> bool {
    save_pet_build_internal(build, true)
}

/// 保存精灵养成配置且不标脏（云端恢复写入专用，is_dirty=0）。
#[uniffi::export]
fn save_pet_build_synced(build: FfiPetBuild) -> bool {
    // ADR-186 v1.1：保留云端时间戳（合并比较的版本令牌）；0 = 未知则写当前时刻。
    let explicit = if build.updated_at > 0 {
        Some(build.updated_at)
    } else {
        None
    };
    save_pet_build_internal_at(build, false, explicit)
}

/// save_pet_build / save_pet_build_synced 的公共实现（[dirty] 决定是否标脏，对齐 teams 先例）。
fn save_pet_build_internal(build: FfiPetBuild, dirty: bool) -> bool {
    save_pet_build_internal_at(build, dirty, None)
}

fn save_pet_build_internal_at(
    build: FfiPetBuild,
    dirty: bool,
    updated_at_override: Option<i64>,
) -> bool {
    let conn = team_db_conn();
    let now = updated_at_override.unwrap_or_else(chrono_now_unix);
    let dirty_flag = i64::from(dirty);
    conn.execute(
        "INSERT INTO pet_builds (id, pet_form_uid, pet_name, form_name, primary_type, secondary_type,
         nature, bloodline, skill_ids, skill_names, iv_hp, iv_attack, iv_magic_attack, iv_defense,
         iv_magic_defense, iv_speed, tags, description, is_dirty, account_id, ball_type,
         is_shared, shared_build_id, publish_title, publish_description,
         created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
                 ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27)
         ON CONFLICT(id) DO UPDATE SET
           pet_form_uid = excluded.pet_form_uid,
           pet_name = excluded.pet_name,
           form_name = excluded.form_name,
           primary_type = excluded.primary_type,
           secondary_type = excluded.secondary_type,
           nature = excluded.nature,
           bloodline = excluded.bloodline,
           skill_ids = excluded.skill_ids,
           skill_names = excluded.skill_names,
           iv_hp = excluded.iv_hp,
           iv_attack = excluded.iv_attack,
           iv_magic_attack = excluded.iv_magic_attack,
           iv_defense = excluded.iv_defense,
           iv_magic_defense = excluded.iv_magic_defense,
           iv_speed = excluded.iv_speed,
           tags = excluded.tags,
           description = excluded.description,
           is_dirty = excluded.is_dirty,
           account_id = excluded.account_id,
           ball_type = excluded.ball_type,
           is_shared = excluded.is_shared,
           shared_build_id = excluded.shared_build_id,
           publish_title = excluded.publish_title,
           publish_description = excluded.publish_description,
           updated_at = excluded.updated_at",
        rusqlite::params![
            build.id, build.pet_form_uid, build.pet_name, build.form_name,
            build.primary_type, build.secondary_type, build.nature, build.bloodline,
            build.skill_ids, build.skill_names,
            build.iv_hp, build.iv_attack, build.iv_magic_attack,
            build.iv_defense, build.iv_magic_defense, build.iv_speed,
            build.tags, build.description, dirty_flag, build.account_id, build.ball_type,
            build.is_shared, build.shared_build_id, build.publish_title, build.publish_description,
            build.created_at, now,
        ],
    )
    .is_ok()
}

/// 按 ID 加载精灵养成配置（不存在返回 None）。
#[uniffi::export]
fn load_pet_build(id: String) -> Option<FfiPetBuild> {
    let conn = team_db_conn();
    conn.query_row(
        "SELECT id, pet_form_uid, pet_name, form_name, primary_type, secondary_type,
         nature, bloodline, skill_ids, skill_names,
         iv_hp, iv_attack, iv_magic_attack, iv_defense, iv_magic_defense, iv_speed,
         tags, description, created_at, updated_at, is_dirty, account_id, ball_type,
         is_shared, shared_build_id, publish_title, publish_description
         FROM pet_builds WHERE id = ?1",
        &[&id],
        |row| {
            Ok(FfiPetBuild {
                id: row.get(0)?,
                pet_form_uid: row.get(1)?,
                pet_name: row.get(2)?,
                form_name: row.get(3)?,
                primary_type: row.get(4)?,
                secondary_type: row.get(5)?,
                nature: row.get(6)?,
                bloodline: row.get(7)?,
                skill_ids: row.get(8)?,
                skill_names: row.get(9)?,
                iv_hp: row.get(10)?,
                iv_attack: row.get(11)?,
                iv_magic_attack: row.get(12)?,
                iv_defense: row.get(13)?,
                iv_magic_defense: row.get(14)?,
                iv_speed: row.get(15)?,
                tags: row.get(16)?,
                description: row.get(17)?,
                created_at: row.get(18)?,
                updated_at: row.get(19)?,
                is_dirty: row.get::<_, i64>(20)? != 0,
                account_id: row.get(21)?,
                ball_type: row.get(22)?,
                is_shared: row.get::<_, i64>(23)? != 0,
                shared_build_id: row.get(24)?,
                publish_title: row.get(25)?,
                publish_description: row.get(26)?,
            })
        },
    )
    .ok()
}

/// 获取全部精灵养成配置（按创建时间倒序）。
#[uniffi::export]
fn list_pet_builds() -> Vec<FfiPetBuild> {
    let conn = team_db_conn();
    let mut stmt = match conn.prepare(
        "SELECT id, pet_form_uid, pet_name, form_name, primary_type, secondary_type,
         nature, bloodline, skill_ids, skill_names,
         iv_hp, iv_attack, iv_magic_attack, iv_defense, iv_magic_defense, iv_speed,
         tags, description, created_at, updated_at, is_dirty, account_id, ball_type,
         is_shared, shared_build_id, publish_title, publish_description
         FROM pet_builds ORDER BY updated_at DESC, created_at DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let result = stmt.query_map([], |row| {
        Ok(FfiPetBuild {
            id: row.get(0)?,
            pet_form_uid: row.get(1)?,
            pet_name: row.get(2)?,
            form_name: row.get(3)?,
            primary_type: row.get(4)?,
            secondary_type: row.get(5)?,
            nature: row.get(6)?,
            bloodline: row.get(7)?,
            skill_ids: row.get(8)?,
            skill_names: row.get(9)?,
            iv_hp: row.get(10)?,
            iv_attack: row.get(11)?,
            iv_magic_attack: row.get(12)?,
            iv_defense: row.get(13)?,
            iv_magic_defense: row.get(14)?,
            iv_speed: row.get(15)?,
            tags: row.get(16)?,
            description: row.get(17)?,
            created_at: row.get(18)?,
            updated_at: row.get(19)?,
            is_dirty: row.get::<_, i64>(20)? != 0,
            account_id: row.get(21)?,
            ball_type: row.get(22)?,
            is_shared: row.get::<_, i64>(23)? != 0,
            shared_build_id: row.get(24)?,
            publish_title: row.get(25)?,
            publish_description: row.get(26)?,
        })
    });
    match result {
        Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
        Err(_) => Vec::new(),
    }
}

/// 删除精灵养成配置，并把 UID 记入 `deleted_pet_build_uids`（增量同步上报删除）。
///
/// ADR-186 v1.1：旧实现硬删且无追踪 ⇒ 别端永远不知道这条配置被删了
/// （「删了又回来」）。用户主动删除走本函数；应用云端删除走 [delete_pet_build_local]。
#[uniffi::export]
fn delete_pet_build(id: String) -> bool {
    let conn = team_db_conn();
    let _ = conn.execute(
        "INSERT INTO deleted_pet_build_uids (uid, deleted_at) VALUES (?1, ?2)
         ON CONFLICT(uid) DO UPDATE SET deleted_at = excluded.deleted_at",
        rusqlite::params![id, chrono_now_unix()],
    );
    conn.execute("DELETE FROM pet_builds WHERE id = ?1", &[&id])
        .is_ok()
}

/// **应用云端删除**：本地删配置但不记删除上报（拉取合并时跟随云端）。
#[uniffi::export]
fn delete_pet_build_local(id: String) -> bool {
    let conn = team_db_conn();
    conn.execute("DELETE FROM pet_builds WHERE id = ?1", &[&id])
        .is_ok()
}

/// 待上报的已删除精灵配置 UID 列表。
#[uniffi::export]
fn list_deleted_pet_build_uids() -> Vec<String> {
    let conn = team_db_conn();
    let mut stmt = match conn.prepare("SELECT uid FROM deleted_pet_build_uids") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |row| row.get::<_, String>(0))
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
}

/// 清空已删除精灵配置 UID 记录（增量上传成功后调用）。
#[uniffi::export]
fn clear_deleted_pet_build_uids() -> bool {
    let conn = team_db_conn();
    conn.execute("DELETE FROM deleted_pet_build_uids", []).is_ok()
}

/// 单条精灵配置标脏（合并「本地更新胜」时使用；本地保存路径本就强制标脏）。
#[uniffi::export]
fn mark_pet_build_dirty(id: String) -> bool {
    let conn = team_db_conn();
    conn.execute("UPDATE pet_builds SET is_dirty = 1 WHERE id = ?1", &[&id])
        .is_ok()
}

/// 清除全部精灵配置脏标记（增量上传成功后调用，替代逐条 saveSynced 重写）。
#[uniffi::export]
fn clear_all_pet_build_dirty() -> bool {
    let conn = team_db_conn();
    conn.execute("UPDATE pet_builds SET is_dirty = 0", []).is_ok()
}

/// 清除全部队伍的脏标记（增量上传成功后调用）。
#[uniffi::export]
fn clear_all_dirty() -> bool {
    let conn = team_db_conn();
    conn.execute("UPDATE teams SET is_dirty = 0", []).is_ok()
}

/// 获取待上报的已删除队伍 UID 列表。
#[uniffi::export]
fn list_deleted_uids() -> Vec<String> {
    let conn = team_db_conn();
    let mut stmt = match conn.prepare("SELECT uid FROM deleted_team_uids") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |row| row.get::<_, String>(0))
        .map(|rows| rows.filter_map(|r| r.ok()).collect())
        .unwrap_or_default()
}

/// 清空已删除队伍 UID 记录（增量上传成功后调用）。
#[uniffi::export]
fn clear_deleted_uids() -> bool {
    let conn = team_db_conn();
    conn.execute("DELETE FROM deleted_team_uids", []).is_ok()
}

// ══════════════════════════════════════════════
//  映射补丁写入（阵容码自动修复闭环）
// ══════════════════════════════════════════════
//
// 2026-08-24 重构：Rust schema 中技能/精灵映射已内嵌（skills.id 即 game_skill_id、
// pet_forms.game_pet_id 即游戏 baseConfId），team_db 的 game_skill_id_maps /
// game_pet_id_maps 映射表在 Android 端从未初始化（恒空），旧实现经映射表查询
// 导致阵容码技能/精灵解析全部判为「未知映射」。现改为直接读写种子库
// （seed_rust.db，Android 端为 filesDir 拷贝，可写；热更新全量重导时覆盖，
// 与 Flutter 端「补丁会被热更覆盖」语义一致）。

/// 更新技能 game_skill_id 映射（未知映射场景）。
///
/// Rust schema：skills.id 即 game_skill_id。未知映射修复 = 把 id=old_id 的
/// 技能行 id 改为 new_id，并同步 pet_form_skills 外键引用（事务内原子）。
/// 若 new_id 已被占用（UNIQUE 冲突）则整体失败返回 false。
#[uniffi::export]
fn update_skill_game_id(old_id: u32, new_id: u32) -> bool {
    let conn = db_conn();
    let tx = match conn.unchecked_transaction() {
        Ok(tx) => tx,
        Err(_) => return false,
    };
    if tx
        .execute(
            "UPDATE skills SET id = ?2 WHERE id = ?1",
            rusqlite::params![old_id, new_id],
        )
        .is_err()
    {
        return false;
    }
    // 同步学习表外键引用，避免 id 变更后 pet_form_skills 产生悬空引用
    if tx
        .execute(
            "UPDATE pet_form_skills SET skill_id = ?2 WHERE skill_id = ?1",
            rusqlite::params![old_id, new_id],
        )
        .is_err()
    {
        return false;
    }
    tx.commit().is_ok()
}

/// 应用错误映射双向调整（错误映射场景，事务内原子执行）。
///
/// Rust schema 语义（skills.id 即 game_skill_id，映射已内嵌）：
/// 错误映射 = 种子库中 id=new_game_id 的技能行被错误命名为 [mapped_name]，
/// 实际应为 [target_name]（服务端经 Bwiki 核实后推送补丁）。
/// 修复 = 将该行数据纠正为 target 技能的权威数据（效果字段取自库内
/// name=target_name 的权威行；id=new_game_id 行不存在则用权威数据插入新行）。
/// [cleared_game_id] 在 Rust 架构下无需「释放」：不同 id 天然隔离，若
/// id=cleared_game_id 行的 name=mapped_name，其本身就是 mapped_name 技能，保持原样。
#[uniffi::export]
fn apply_wrong_mapping_fix(
    target_name: String,
    _mapped_name: String,
    new_game_id: u32,
    _cleared_game_id: u32,
) -> bool {
    let conn = db_conn();
    // 1. 查 target 技能权威行（name=target_name 首行）→ SkillRow
    let target: Option<SkillRow> = conn
        .query_row(
            "SELECT id, name, power, type, category, priority, cost, max_hits, \
             COALESCE(transmission, 0), COALESCE(description, ''), \
             COALESCE(counter_type, 'none'), \
             COALESCE(defense_damage_reduction, 0.0), \
             COALESCE(counter_damage_multiplier, 1.0), \
             COALESCE(counter_power_bonus, 0), \
             COALESCE(counter_hit_multiplier, 1.0), \
             counter_hit_override, skill_uid, power_type, \
             COALESCE(power_description, ''), \
             COALESCE(name_en, ''), COALESCE(description_en, ''), \
             COALESCE(has_additional_effects, 0), COALESCE(has_burst, 0), \
             COALESCE(is_combo, 0), COALESCE(is_interrupt, 0), \
             COALESCE(is_charge_skill, 0), \
             COALESCE(usage, 'active'), COALESCE(cost_turn_reduction, 0), \
             COALESCE(is_real_skill, 1), COALESCE(is_effect_container, 0), \
             COALESCE(icon_path, ''), COALESCE(notes, ''), \
             COALESCE(is_swift, 0), COALESCE(qiao_bian_scope, ''), \
             COALESCE(self_cooldown, 0) \
             FROM skills WHERE name = ?1 LIMIT 1",
            &[&target_name],
            |row| {
                Ok(SkillRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    power: row.get(2)?,
                    type_: row.get(3)?,
                    category: row.get(4)?,
                    priority: row.get(5)?,
                    cost: row.get(6)?,
                    max_hits: row.get(7)?,
                    transmission: row.get(8)?,
                    description: row.get(9)?,
                    counter_type: row.get(10)?,
                    defense_damage_reduction: row.get(11)?,
                    counter_damage_multiplier: row.get(12)?,
                    counter_power_bonus: row.get(13)?,
                    counter_hit_multiplier: row.get(14)?,
                    counter_hit_override: row.get(15)?,
                    skill_uid: row.get(16)?,
                    power_type: row.get(17)?,
                    power_description: row.get(18)?,
                    name_en: row.get(19)?,
                    description_en: row.get(20)?,
                    has_additional_effects: row.get(21)?,
                    has_burst: row.get(22)?,
                    is_combo: row.get(23)?,
                    is_interrupt: row.get(24)?,
                    is_charge_skill: row.get(25)?,
                    usage: row.get(26)?,
                    cost_turn_reduction: row.get(27)?,
                    is_real_skill: row.get(28)?,
                    is_effect_container: row.get(29)?,
                    icon_path: row.get(30)?,
                    notes: row.get(31)?,
                    is_swift: row.get(32)?,
                    qiao_bian_scope: row.get(33)?,
                self_cooldown: row.get(34)?,
                })
            },
        )
        .ok();
    let Some(t) = target else { return false; };

    // 2. 事务内：更新 id=new_game_id 行为 target 权威数据（不存在则插入）
    let tx = match conn.unchecked_transaction() {
        Ok(tx) => tx,
        Err(_) => return false,
    };
    let affected = match tx.execute(
        "UPDATE skills SET name = ?1, power = ?2, type = ?3, category = ?4, \
         priority = ?5, cost = ?6, max_hits = ?7, transmission = ?8, \
         description = ?9, counter_type = ?10, defense_damage_reduction = ?11, \
         counter_damage_multiplier = ?12, counter_power_bonus = ?13, \
         counter_hit_multiplier = ?14, counter_hit_override = ?15, \
         skill_uid = ?16, power_type = ?17, power_description = ?18 \
         WHERE id = ?19",
        rusqlite::params![
            t.name, t.power, t.type_, t.category, t.priority, t.cost,
            t.max_hits, t.transmission, t.description, t.counter_type,
            t.defense_damage_reduction, t.counter_damage_multiplier,
            t.counter_power_bonus, t.counter_hit_multiplier,
            t.counter_hit_override, t.skill_uid, t.power_type,
            t.power_description, new_game_id
        ],
    ) {
        Ok(n) => n,
        Err(_) => return false,
    };
    if affected == 0 {
        // id=new_game_id 行不存在 → 用权威数据插入新技能行（其余列走 DEFAULT）
        if tx
            .execute(
                "INSERT INTO skills (id, name, power, type, category, priority, cost, \
                 max_hits, transmission, description, counter_type, \
                 defense_damage_reduction, counter_damage_multiplier, \
                 counter_power_bonus, counter_hit_multiplier, counter_hit_override, \
                 skill_uid, power_type, power_description) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, \
                 ?15, ?16, ?17, ?18, ?19)",
                rusqlite::params![
                    new_game_id, t.name, t.power, t.type_, t.category, t.priority,
                    t.cost, t.max_hits, t.transmission, t.description, t.counter_type,
                    t.defense_damage_reduction, t.counter_damage_multiplier,
                    t.counter_power_bonus, t.counter_hit_multiplier,
                    t.counter_hit_override, t.skill_uid, t.power_type,
                    t.power_description
                ],
            )
            .is_err()
        {
            return false;
        }
    }
    tx.commit().is_ok()
}

/// 更新精灵 game_base_conf_id 映射（未知映射场景）。
///
/// Rust schema：pet_forms.game_pet_id 即游戏 baseConfId。未知映射修复 =
/// 直接更新该列（无独立映射表）。
#[uniffi::export]
fn update_pet_game_id(old_id: u32, new_id: u32) -> bool {
    let conn = db_conn();
    conn.execute(
        "UPDATE pet_forms SET game_pet_id = ?2 WHERE game_pet_id = ?1",
        rusqlite::params![old_id, new_id],
    )
    .is_ok()
}

/// 按 game_skill_id 查询本地技能。
///
/// Rust schema：skills.id 即 game_skill_id，映射已内嵌，直接查种子库即可。
/// 历史教训：旧实现先查 team_db.game_skill_id_maps 再回查种子库，而 Android
/// 端从未初始化映射表 → 恒空 → 所有阵容码技能解析判为「未知映射」（2026-08-24 修复）。
#[uniffi::export]
fn query_skill_by_game_id(game_skill_id: u32) -> Option<SkillRow> {
    let seed = db_conn();
    seed.query_row(
        "SELECT id, name, power, type, category, priority, cost, max_hits, \
         COALESCE(transmission, 0), COALESCE(description, ''), \
         COALESCE(counter_type, 'none'), \
         COALESCE(defense_damage_reduction, 0.0), \
         COALESCE(counter_damage_multiplier, 1.0), \
         COALESCE(counter_power_bonus, 0), \
         COALESCE(counter_hit_multiplier, 1.0), \
         counter_hit_override, skill_uid, power_type, \
         COALESCE(power_description, ''), \
         COALESCE(name_en, ''), COALESCE(description_en, ''), \
         COALESCE(has_additional_effects, 0), COALESCE(has_burst, 0), \
         COALESCE(is_combo, 0), COALESCE(is_interrupt, 0), \
         COALESCE(is_charge_skill, 0), \
         COALESCE(usage, 'active'), COALESCE(cost_turn_reduction, 0), \
         COALESCE(is_real_skill, 1), COALESCE(is_effect_container, 0), \
         COALESCE(icon_path, ''), COALESCE(notes, ''), \
         COALESCE(is_swift, 0), COALESCE(qiao_bian_scope, ''), \
         COALESCE(self_cooldown, 0) \
         FROM skills WHERE id = ?1",
        &[&game_skill_id],
        |row| {
            Ok(SkillRow {
                id: row.get(0)?,
                name: row.get(1)?,
                power: row.get(2)?,
                type_: row.get(3)?,
                category: row.get(4)?,
                priority: row.get(5)?,
                cost: row.get(6)?,
                max_hits: row.get(7)?,
                transmission: row.get(8)?,
                description: row.get(9)?,
                counter_type: row.get(10)?,
                defense_damage_reduction: row.get(11)?,
                counter_damage_multiplier: row.get(12)?,
                counter_power_bonus: row.get(13)?,
                counter_hit_multiplier: row.get(14)?,
                counter_hit_override: row.get(15)?,
                skill_uid: row.get(16)?,
                power_type: row.get(17)?,
                power_description: row.get(18)?,
                name_en: row.get(19)?,
                description_en: row.get(20)?,
                has_additional_effects: row.get(21)?,
                has_burst: row.get(22)?,
                is_combo: row.get(23)?,
                is_interrupt: row.get(24)?,
                is_charge_skill: row.get(25)?,
                usage: row.get(26)?,
                cost_turn_reduction: row.get(27)?,
                is_real_skill: row.get(28)?,
                is_effect_container: row.get(29)?,
                icon_path: row.get(30)?,
                notes: row.get(31)?,
                is_swift: row.get(32)?,
                qiao_bian_scope: row.get(33)?,
                self_cooldown: row.get(34)?,
            })
        },
    )
    .ok()
}

/// 按 game_base_conf_id 查询本地精灵。
///
/// 2026-08-27（系统级映射修复）：不再直查 pet_forms.game_pet_id（该列为
/// pak baseConfId，部分形态与阵容码 baseConfId 不同命名空间，真实阵容码
/// 导入时精灵全部判「未知映射」），改为经 `game_pet_id_maps` 表
/// （game_base_conf_id → local_pet_form_uid，对齐 Flutter
/// findLocalPetFormUidByGameId：同一游戏 ID 取首行）。
/// 种子库无映射表时（旧 filesDir 副本）回退旧列查询，保证兼容。
#[uniffi::export]
fn query_pet_by_game_id(game_base_conf_id: u32) -> Option<PetFormRow> {
    // 采集线程可能早于图鉴初始化：未就绪返回 None（不 panic）。
    let seed = try_db_conn()?;
    let form_uid: Option<String> = seed
        .query_row(
            "SELECT local_pet_form_uid FROM game_pet_id_maps \
             WHERE game_base_conf_id = ?1 LIMIT 1",
            &[&game_base_conf_id],
            |row| row.get(0),
        )
        .ok();
    let sql = "SELECT form_uid AS id, pokedex_no, pet_name, form_name, primary_type, secondary_type, \
             hp, attack, magic_attack, defense, magic_defense, speed, \
             trait_name, \
             (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(l.trait_name) END \
                FROM pet_forms l WHERE l.evolves_from_uid = pet_forms.form_uid \
                  AND l.form_type LIKE '%leader') AS leader_trait_name, \
             COALESCE(description, ''), evolves_from_uid, COALESCE(family_id, ''), \
             COALESCE(evolution_stage, 0), height_min, height_max, weight_min, weight_max, \
             COALESCE(is_leader_form, 0), COALESCE(form_type, 'default'), packet_form_id, \
             game_pet_id, \
             COALESCE(pet_name_en, ''), COALESCE(form_name_en, ''), COALESCE(trait_name_en, ''), \
             COALESCE(leader_trait_name_en, ''), COALESCE(description_en, ''), sprite_url, icon_url, \
             distribution, COALESCE(star_value, 0), COALESCE(review_price, 0), \
             COALESCE(stat_total, 0), COALESCE(gender_ratio, ''), COALESCE(egg_group, ''), \
             COALESCE(talent_list, '[]'), COALESCE(topic_list, '[]'), \
             COALESCE(is_primary_form, 0), \
             COALESCE(evolve_level, ''), COALESCE(evolve_condition, ''), COALESCE(trait_uid, '') \
             FROM pet_forms WHERE form_uid = ?1 LIMIT 1";
    match form_uid {
        Some(uid) => seed
            .query_row(sql, &[&uid], |row| {
                Ok(PetFormRow {
                    id: row.get(0)?,
                    pokedex_no: row.get(1)?,
                    pet_name: row.get(2)?,
                    form_name: row.get(3)?,
                    primary_type: row.get(4)?,
                    secondary_type: row.get(5)?,
                    hp: row.get(6)?,
                    attack: row.get(7)?,
                    magic_attack: row.get(8)?,
                    defense: row.get(9)?,
                    magic_defense: row.get(10)?,
                    speed: row.get(11)?,
                    trait_name: row.get(12)?,
                    leader_trait_name: row.get(13)?,
                    description: row.get(14)?,
                    evolves_from_uid: row.get(15)?,
                    family_id: row.get(16)?,
                    evolution_stage: row.get(17)?,
                    height_min: row.get(18)?,
                    height_max: row.get(19)?,
                    weight_min: row.get(20)?,
                    weight_max: row.get(21)?,
                    is_leader_form: row.get::<usize, i32>(22)? != 0,
                    form_type: row.get(23)?,
                    packet_form_id: row.get(24)?,
                    game_pet_id: row.get(25)?,
                    pet_name_en: row.get(26)?,
                    form_name_en: row.get(27)?,
                    trait_name_en: row.get(28)?,
                    leader_trait_name_en: row.get(29)?,
                    description_en: row.get(30)?,
                    sprite_url: row.get(31)?,
                    icon_url: row.get(32)?,
                    distribution: row.get(33)?,
                    star_value: row.get(34)?,
                    review_price: row.get(35)?,
                    stat_total: row.get(36)?,
                    gender_ratio: row.get(37)?,
                    egg_group: row.get(38)?,
                    talent_list: row.get(39)?,
                    topic_list: row.get(40)?,
                    is_primary_form: row.get(41)?,
                    evolve_level: row.get(42)?,
                    evolve_condition: row.get(43)?,
                    trait_uid: row.get(44)?,
                })
            })
            .ok(),
        // 旧库无映射表兜底：直查 game_pet_id 列
        None => seed
            .query_row(
                "SELECT form_uid AS id, pokedex_no, pet_name, form_name, primary_type, secondary_type, \
                 hp, attack, magic_attack, defense, magic_defense, speed, \
                 trait_name, \
                 (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(l.trait_name) END \
                    FROM pet_forms l WHERE l.evolves_from_uid = pet_forms.form_uid \
                      AND l.form_type LIKE '%leader') AS leader_trait_name, \
                 COALESCE(description, ''), evolves_from_uid, COALESCE(family_id, ''), \
                 COALESCE(evolution_stage, 0), height_min, height_max, weight_min, weight_max, \
                 COALESCE(is_leader_form, 0), COALESCE(form_type, 'default'), packet_form_id, \
                 game_pet_id, \
                 COALESCE(pet_name_en, ''), COALESCE(form_name_en, ''), COALESCE(trait_name_en, ''), \
                 COALESCE(leader_trait_name_en, ''), COALESCE(description_en, ''), sprite_url, icon_url, \
                 distribution, COALESCE(star_value, 0), COALESCE(review_price, 0), \
                 COALESCE(stat_total, 0), COALESCE(gender_ratio, ''), COALESCE(egg_group, ''), \
                 COALESCE(talent_list, '[]'), COALESCE(topic_list, '[]'), \
                 COALESCE(is_primary_form, 0), \
                 COALESCE(evolve_level, ''), COALESCE(evolve_condition, ''), COALESCE(trait_uid, '') \
                 FROM pet_forms WHERE game_pet_id = ?1 LIMIT 1",
                &[&game_base_conf_id],
                |row| {
                    Ok(PetFormRow {
                        id: row.get(0)?,
                        pokedex_no: row.get(1)?,
                        pet_name: row.get(2)?,
                        form_name: row.get(3)?,
                        primary_type: row.get(4)?,
                        secondary_type: row.get(5)?,
                        hp: row.get(6)?,
                        attack: row.get(7)?,
                        magic_attack: row.get(8)?,
                        defense: row.get(9)?,
                        magic_defense: row.get(10)?,
                        speed: row.get(11)?,
                        trait_name: row.get(12)?,
                        leader_trait_name: row.get(13)?,
                        description: row.get(14)?,
                        evolves_from_uid: row.get(15)?,
                        family_id: row.get(16)?,
                        evolution_stage: row.get(17)?,
                        height_min: row.get(18)?,
                        height_max: row.get(19)?,
                        weight_min: row.get(20)?,
                        weight_max: row.get(21)?,
                        is_leader_form: row.get::<usize, i32>(22)? != 0,
                        form_type: row.get(23)?,
                        packet_form_id: row.get(24)?,
                        game_pet_id: row.get(25)?,
                        pet_name_en: row.get(26)?,
                        form_name_en: row.get(27)?,
                        trait_name_en: row.get(28)?,
                        leader_trait_name_en: row.get(29)?,
                        description_en: row.get(30)?,
                        sprite_url: row.get(31)?,
                        icon_url: row.get(32)?,
                        distribution: row.get(33)?,
                        star_value: row.get(34)?,
                        review_price: row.get(35)?,
                        stat_total: row.get(36)?,
                        gender_ratio: row.get(37)?,
                        egg_group: row.get(38)?,
                        talent_list: row.get(39)?,
                        topic_list: row.get(40)?,
                        is_primary_form: row.get(41)?,
                        evolve_level: row.get(42)?,
                        evolve_condition: row.get(43)?,
                        trait_uid: row.get(44)?,
                    })
                },
            )
            .ok(),
    }
}

/// 按本地 form_uid 反查游戏 baseConfId（阵容码导出用）。
///
/// 排序规则对齐 Flutter findGameBaseConfIdByLocal：优先 is_player_version=1
/// （玩家版本，游戏能识别），再按 game_base_conf_id 降序取最大；无玩家版本时
/// fallback 任意版本降序。返回 None 表示本地无该精灵的映射。
#[uniffi::export]
fn query_game_base_conf_id_by_local(form_uid: String) -> Option<u32> {
    let seed = db_conn();
    let sql = "SELECT game_base_conf_id FROM game_pet_id_maps \
               WHERE local_pet_form_uid = ?1 \
               ORDER BY is_player_version DESC, game_base_conf_id DESC LIMIT 1";
    seed.query_row(sql, &[&form_uid], |row| row.get(0)).ok()
}

/// 读取 app_meta 值。
#[uniffi::export]
fn get_app_meta(key: String) -> Option<String> {
    let conn = team_db_conn();
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = ?1",
        &[&key],
        |row| row.get(0),
    )
    .ok()
}

/// 写入 app_meta 值（UPSERT）。
#[uniffi::export]
fn set_app_meta(key: String, value: String) -> bool {
    let conn = team_db_conn();
    conn.execute(
        "INSERT INTO app_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![key, value],
    )
    .is_ok()
}

/// 当前 Unix 时间戳（**微秒**；通道健康 / 失同步守卫的时间基准）。
///
/// 只要求单调可用：平台喂给 Rust 的时刻与这里同源（`SystemTime::now`），
/// 不做跨设备对齐（跨设备时间不可比，L1-019）。
fn now_usec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

/// 当前 Unix 时间戳（秒）。
/// 不引入 chrono 依赖，用 std::time 实现。
fn chrono_now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

// ══════════════════════════════════════════════
//  Android 自取流（ADR-040 §3.3 / §3.4 / §4.3）：按批 ingest 裸 IP 包 → 会话事件
// ══════════════════════════════════════════════
//
// 职责边界（R-2a / R-2b）：VpnService + TUN 取流属**平台取流适配**，留在 Android 侧；
// 本层只提供「平台无关的批入口」——把一批裸 IP 包交给 `protocol-wire` 完成
// 流归属 / TCP 重组 / BE21 切分 / `0x4013` 解密 / 事件产出。**禁止逐包跨 FFI**
// （ADR-040 §3.4）：调用方按批（如每 64 包 / 每 50ms）传入，一次调用返回本批新增事件。
//
// 增量口径：采集器**累积**已喂入的裸包，每次 ingest 对累积集做一次全量重放，只返回
// 「上次之后新增」的事件。依据的不变量：实时采集下到达时刻单调不减 ⇒ 全量重放的事件
// 列表**前缀稳定**（旧事件不因新包而改变；`collect_session_events` 按 `t_wall` 稳定排序）。
// 若该不变量被破坏（重放条数少于已发出条数），如实返回错误，**不做静默截断**（L1-019）。
//
// 会话密钥：`0x1002` ACK 帧自带 16 字节密钥（`protocol_wire::session_key`），采集器自动
// 采纳首见值；也可经 `set_session_key` 显式覆盖。密钥未就绪期间**不解密**、返回空事件并在
// `batch.key_ready=false` 中如实标注——已累积的包不丢弃，密钥就绪后下批重放即补出。
//
// 首期 `LayoutTable::default()` + 空 `kind` 表（首期一律 `unmodeled` / `kind="unknown"`，
// 合规；模板表与 E-13 映射表由后续步骤接入，接入点即本函数的两个局部量）。

/// 一批裸 IP 包中的一帧（TUN 读到什么就带什么，不做任何改写）。
#[derive(uniffi::Record)]
pub struct FfiWireFrame {
    /// 到达时刻（微秒）。ADR-040 §4.4：TUN 读循环须逐包登记
    /// （`SystemClock.elapsedRealtimeNanos() / 1000`），**禁止用流级首末包时刻近似**（L1-019）。
    pub ts_usec: u64,
    /// 裸 IP 包字节（TUN 出口，链路类型 = `DLT_RAW`，ADR-040 §4.3）。
    pub data: Vec<u8>,
}

/// 自取流采集器错误（UniFFI 0.28 不支持 `String` 直抛，须用可抛枚举）。
#[derive(Debug, uniffi::Error)]
pub enum FfiFlowError {
    /// 入参非法 / 会话事件产出失败 / 前缀稳定性被破坏（消息透传给调用方）。
    Message(String),
}

impl std::fmt::Display for FfiFlowError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FfiFlowError::Message(m) => write!(f, "{m}"),
        }
    }
}

/// 最新一帧 `0x1316` 的抽取结果（**只留最新，禁累积**——同既有
/// `extract_lineup_whitelist_json` 的「只注最新帧、禁累积历史帧」语义）。
#[derive(Clone)]
struct LatestLineup {
    /// 我方白名单 JSON（`[["pet_name","form_name"], ...]`，与 `set_recognition_whitelist` 入参同形）。
    my_whitelist_json: String,
    /// 敌方白名单 JSON，同上。
    enemy_whitelist_json: String,
    /// 该帧的帧级墙钟（微秒；逐段反查，ADR-040 §4.4）。
    t_wall_usec: u64,
    /// 会话事件层可得的回合号；core 无引擎快照 ⇒ 恒 `None`（禁猜，L1-019）。
    turn_hint: Option<u32>,
    /// 载荷走查是否恰好消费完区间（`false` ⇒ 尾部有停点，已抽到的名字仍然有效）。
    walk_exact: bool,
    /// 机械说明（不适用原因 / 走查停点 / 丢弃条数）；一切正常时为空串。
    note: String,
    /// 我方名字原样（**不去重、不排序**，供对齐证据原始量使用）。
    my_pets: Vec<String>,
    /// 敌方名字原样。
    enemy_pets: Vec<String>,
    /// 对手昵称（`0x3bc` `f1.f2.f3`，V59 金标准）。
    ///
    /// **不是唯一来源**：`0x1316` 的 `f6.6.1.2` 同帧即可得（2026-11-25 复测、
    /// `c79e715ab` 更正早期「0x1316 恒空」的错误结论）；本字段只承载 0x3bc 来源，
    /// 0x1316 侧走 [`protocol_wire::enter_lineup::BattlePlayers`]（ADR-476）。
    opponent_nickname: Option<String>,
    /// 对手 role id（`0x3bc` `f1.f2.f1`；与 `0x132c` 名单 `f13 player_id` 同空间）。
    opponent_role_id: Option<u64>,
}

/// 一条协议动作行（`0x130b` 选择 / `0x1322` 宣告；ADR-181 P1「回合动态」）。
///
/// 只承载协议事实：帧类型、回合（可得时）、技能 id 与名字、特殊动作（换人/愿力/能量瓶）。
/// `skill_name` 依赖种子库（未初始化 ⇒ `None`，不猜名字）。
#[derive(Debug, Clone, serde::Serialize)]
struct ProtocolActionRecord {
    /// 所属回合（最近一帧 `0x131a` 的回合号；未拿到 ⇒ `None`）。
    turn: Option<u32>,
    /// 帧级墙钟（微秒）。
    t_wall_usec: u64,
    /// 方向（`c2s`/`s2c`；契约取值同 `Direction::code`）。
    direction: String,
    /// `0x130b` / `0x1322`。
    msg_type: u16,
    /// 行类型：`select`（0x130b/0x1322 动作选择/宣告）/ `cast`（0x1324 技能施放）/
    /// `switch`（0x1324 换人）/ `death`（0x1324 阵亡）。
    kind: String,
    /// 施放者槽位（`1..=6`；`cast`/`damage` 可得；消费端按名单槽序映射名字）。
    slot: Option<u64>,
    /// 施放者/施伤者**原始簇编码**（`0x1324` 的 `f3.f1` / `f6.f1` 首值原样：1..6 我方槽、
    /// 401..406 敌方槽；消费端可经 roster 的 `cluster_id` 直接映射名字——S5）。
    actor_cluster: Option<u64>,
    /// 技能 id（`f2.f2.f1` ÷100 归一）；非技能动作 ⇒ `None`。
    skill_id: Option<u64>,
    /// 技能名（种子库解析；不可得 ⇒ `None`）。
    skill_name: Option<String>,
    /// 特殊动作（换人 / 愿力强化 / 能量瓶）。
    special: Option<String>,
    /// 摘要文案（`技能名` / `换人` / `技能#id`）。
    describe: String,
    /// 事件目标簇（伤害/阵亡；消费端经 roster 映射名字）。
    target_cluster: Option<u64>,
    /// 伤害值（et=4 未截断真伤害）。
    damage: Option<u64>,
    /// 伤害后 HP（et=4 权威绝对值）。
    hp_after: Option<u64>,
    /// 换人：换下 / 换上簇（et=13）。
    from_cluster: Option<u64>,
    to_cluster: Option<u64>,
    /// 目标（受害者）侧别：`my`/`enemy`/`unknown`——按**段基**解析，不依赖名单是否到达
    /// （Windows 伤害行按受害者侧着色，名单缺席时仍需正确侧别）。
    target_side: Option<String>,
    /// **人工修正后的整行文案**（ADR-187 G20）：非空则显示层原样使用，不再由字段拼装。
    /// 只影响显示（与导出/账本无关），随「新局」清空。
    override_text: Option<String>,
}

/// 一个**已收束**回合的行动桶（Windows `roundBuckets` → `roundHistory` 同口径，ADR-187 G1/G3）。
///
/// 行动作先入 `round_current`（不带回合号）；`RoundAssembler` 产出 `Finalize` 时整桶打上
/// `round_no_after_increment` 后移入历史。这样「回合归属」只由收束事件决定，**不在插入时
/// 猜测**——Windows 侧的回合号同样只在收束时冻结（feed:1226-1284）。
#[derive(Debug, Clone, serde::Serialize)]
struct RoundBucketRecord {
    /// 回合号（= 收束后的计数；首回合为 1）。
    round: u32,
    /// 该回合的动作行（到达序；显示层按 kind 归并）。
    rows: Vec<ProtocolActionRecord>,
}

/// 一条 `0x132c` 名单条目（**协议身份层**：簇/confId → 物种名；ADR-181 P1）。
///
/// 帧内**前 6 = 敌方、后 6 = 我方**（PC 实测「恰 12 条、顺序 = 槽位顺序」，ADR-091）。
/// 名字经 confId → `game_pet_id_maps` → `pet_forms` 解析；图鉴未就绪时为空串（不猜）。
#[derive(Debug, Clone, serde::Serialize)]
struct RosterEntryRecord {
    /// `enemy` / `my`。
    side: String,
    /// 槽位 `1..=6`。
    slot: u64,
    cluster_id: u64,
    entity_id: u64,
    conf_id: u64,
    /// 形态 conf id（`0x132c f11` 原值；随机位哨兵 `20000000` 由服务端判定，ADR-233）。
    form_conf_id: u64,
    /// 物种名（不可得为空串）。
    name: String,
    /// 形态名（不可得为空串）。
    form: String,
    /// 属性（confId→图鉴；主属性在前，副属性可选；不可得为空）。
    types: Vec<String>,
    hp: u64,
    hp_max: u64,
    state: u64,
    battled: bool,
    player_id: u64,
    /// ADR-405 D1/D6：每只使用汇总（`0x132c f30` 原值；空 = 本场未使用任何东西）。
    used_skills: Vec<RosterUsedSkillRecord>,
}

/// 单条使用汇总（ADR-405 D1；`id` 空间混合：技能 7xxxxxx / 特性效果 20xxxx / 愿力 77xxxxx）。
#[derive(Debug, Clone, serde::Serialize)]
struct RosterUsedSkillRecord {
    id: u64,
    count: u64,
}

/// ADR-225 S-P2：身份判定的持锁上下文辅助（`RosterEntryRecord` 是模块私有类型，
/// 故为模块级自由函数而非 impl 方法——UniFFI 不支持 associated function）。
fn judge_identity_for_roster(roster: &[RosterEntryRecord], anchor_player_id: u64) -> String {
    use protocol_wire::identity_verdict::{
        identity_feed_json, judge_frame_identity, valid_side_ids, FrameIdentity,
    };
    let anchor = (anchor_player_id > 0).then_some(anchor_player_id);
    let sides_raw: Vec<u64> = roster.iter().map(|r| r.player_id).collect();
    let sides = valid_side_ids(&sides_raw);
    let identity = judge_frame_identity(anchor, &sides);
    let needs_badge_probe = matches!(identity, FrameIdentity::Unresolved { .. });
    identity_feed_json(identity, anchor, &sides, needs_badge_probe)
}

    /// 一只精灵的**协议真实技能池**（`0x131a` `f3.f2[].f44`；ADR-181 P1 技能面）。
    ///
    /// `equipped_ids` 为携带技能槽（1..=4），空则回落 `skill_ids` 全量；名字经种子库解析，
    /// 不可得为空（不猜）。`slot`/`side`/`name` 由 `0x132c` roster 的簇映射给出。
    #[derive(Debug, Clone, serde::Serialize)]
    struct SkillPoolRecord {
        /// 槽位 1..=6（roster 映射；未命中 = 0）。
        slot: u64,
        /// `enemy` / `my`（未命中为空串）。
        side: String,
        cluster_id: u64,
        /// 物种名（roster confId 解析；未命中为空串）。
        name: String,
        /// 形态名。
        form: String,
        player_id: u64,
        /// 携带技能 id（槽 1..=4；空 = 帧无槽位信息）。
        equipped_ids: Vec<u64>,
        /// 携带技能名（与 `equipped_ids` 同序；解析不到的名字缺失）。
        equipped_names: Vec<String>,
        /// E3（ADR-206 D6）：7 技闭集全量 id（含携带槽与特性/聚能/通用动作槽；
        /// 协议帧 `f25` 槽位语义 1..=4=携带、12=特性、13=聚能、0=其他）。
        /// 旧客户端可忽略；推断页候选池以本字段为准（equipped 只是子集）。
        skill_ids: Option<Vec<u64>>,
    }

    /// 本局「施放者簇 → 侧别」校准表（ADR-181 P1 · 动作行敌我校准）。
    ///
    /// 背景：`actor_slot` 的 `<400 我方 / ≥400 敌方` 是硬编码启发，实机出现敌我错位。
    /// 校准源 = `0x131a` 技能池的 `player_id`（每侧恒定）× roster `player_id`：
    /// 技能池条目经簇匹配 roster 得到 `(side, player_id)`，两侧各取一个代表 player_id，
    /// 之后 `0x1324` 的施放簇按「簇 → roster 行 → player_id」判侧。未校准前沿用启发。
    #[derive(Debug, Clone, Copy, Default)]
    struct SideCalibration {
        my_player_id: Option<u64>,
        enemy_player_id: Option<u64>,
        /// 我方簇段基（1 或 401；0 = 未知）——由 roster 行反推（Windows `myClusterBase` 同口径）。
        my_cluster_base: u64,
    }

/// creature 形态级名单条目（Windows 名单链第 2 优先级；`0x1316`/`0x131a` 的
/// `BattleCreature` 精简面）。**只承载名字与身份锚**：`form_conf` 语义未定案（ADR-091 §3 债1），
/// 不做形态名解析（不猜，L1-019）。
#[derive(Debug, Clone)]
struct CreatureSlot {
    /// 物种/显示名（协议原始名，不清洗——清洗在协议层 `printable_name` 已做）。
    name: String,
    /// 实例稳定锚（跨 1316/131a/132c/1324 同值）。
    entity_id: u64,
    /// 形态级配置 id（原值透传，未定案）。
    form_conf: u64,
    /// ADR-217：图鉴 conf（creature `.15` = 132c `f12` 空间 = pets.json `game_base_conf_id`）。
    /// 0 = 帧内无该字段。
    conf_id: u64,
    /// ADR-217：conf 反查图鉴名（`conf_id → pet_forms`；`None` = 图鉴未就绪/未命中）。
    /// 消费端优先取它——改名只改 `name`（昵称），改不掉 conf。
    pet_name: Option<String>,
    /// **该宠自己的携带技能 id**（协议 `state.f12 PetSkillInfo.skill_data`：
    /// 仅 `is_equipped=true`，按 `pos` 升序；空 = 帧内无该字段或无可装备项）。
    ///
    /// ADR-255 D1：这是「按这一只」的技能面真值，消费端优先取它，
    /// 不再用簇/名字推断（旧路会串宠：B 的技能被算到 A 头上）。
    carried_skill_ids: Vec<u64>,
}

/// creature 抽取结果 → 名单槽（ADR-217：conf → 图鉴名单点在此完成）。
fn creature_slot(c: &protocol_wire::BattleCreature, index: usize) -> CreatureSlot {
    let conf_id = c.conf_id.unwrap_or(0);
    // 0 = 帧内无 `.15`（不查图鉴，避免无意义查询）；未就绪/未命中 ⇒ None，消费端回落。
    let pet_name = if conf_id == 0 {
        None
    } else {
        u32::try_from(conf_id)
            .ok()
            .and_then(query_pet_by_game_id)
            .map(|row| row.pet_name)
            .filter(|n| !n.is_empty())
    }
    // ADR-255 D2（桌面 `d9cc02c26` 同口径）：图鉴链未命中时用协议层 575 条形态表兜底——
    // 首领化/进化改的是 `conf_id`（如爵士鹿 3359→5020），`form_conf_seed` 里没有这些行。
    // 仍不猜：静态表也没有 ⇒ None（保持旧行为，L1-019）。
    .or_else(|| protocol_wire::pet_conf_name(conf_id).map(|(pet, _, _)| pet))
    .filter(|n| !n.is_empty());
    CreatureSlot {
        name: if c.name.is_empty() { format!("槽{}", index + 1) } else { c.name.clone() },
        entity_id: c.entity_id,
        form_conf: c.form_conf,
        conf_id,
        pet_name,
        carried_skill_ids: c.carried_skill_ids.clone(),
    }
}

/// 名单槽的图鉴名（ADR-217；`None` = conf 未命中/图鉴未就绪 ⇒ 调用方回落）。
fn creature_slot_name(slot: Option<&CreatureSlot>) -> Option<String> {
    slot.and_then(|c| c.pet_name.clone()).filter(|n| !n.is_empty())
}

/// 名单槽的帧内名（昵称——可能是玩家改的名字，只能作末位兜底）。
fn creature_frame_name(slot: Option<&CreatureSlot>) -> Option<String> {
    slot.map(|c| c.name.clone()).filter(|n| !n.is_empty())
}

/// 一局结算 `0x132c` 的名单记录（**形态真值校准：只记录不呈现**，用户 2026-10-23 口径）。///
/// 为什么必须与实时 `roster` 分开存：结算帧常在**新局首发帧之前**的同一批里到达
/// （客户端轮询 1s，两帧可能同批），逐局复位会把「上一局刚结算的 12 只」连同旧局状态一起清掉；
/// 而这份名单恰恰是下一批记录面（账本 / 对局回放）唯一可用的形态真值。
#[derive(Debug, Clone)]
struct SettleRecord {
    /// 结算帧墙钟（微秒）。
    t_wall_usec: u64,
    /// 结算帧名单（展示位已排除；通常 12 = 敌 6 + 我 6）。
    roster: Vec<RosterEntryRecord>,
    /// ADR-246 D14：结算块原文（`protocol_wire::settle_json`；resultCode/battleId/
    /// realPvp/rankStars/使用汇总）。`None` = 该帧无结算块（不猜）。
    settle_json: Option<String>,
    /// 结算时的对局纪元（用于 Android 每局只上传一次）。
    epoch: u64,
    /// 结算时的本机身份锚（`0x132c` 缺席时定侧的唯一依据；None = 未判定）。
    my_player_id: Option<u64>,
    /// ADR-293：本局 `0x1316` 逐槽元数据（`slots_json` 原文；None = 本局未收到该帧）。
    /// 由 Android `PvpRecordUploader` 折算成上报契约的 `randomSlots`（`{slot, unitType}`）。
    init_slots_json: Option<String>,
    /// ADR-405 D6：队伍共鸣魔法（`0x132c f35` 原文；None = 本局未观测）。
    resonance_json: Option<String>,
    /// ADR-405 D6：结算时点的 creature 全量快照（`{lineup,round}` 原文；None = 本局未采到）。
    /// 供 Android 上传 `adversaryObserved`（血脉/性格/技能面）——与 Windows D3 同口径。
    creature_json: Option<String>,
}

/// 「同一首发界面的重复推送」与「新对局」的时间分界（微秒）。
///
/// 与 Windows `pipeline.rs::NEW_BATTLE_STARTER_MIN_GAP_US` **同值同义**（跨语言常量，改动须双端
/// 同步）：`0x3bc` 只在对局开始时发送；首发界面打开/刷新/确认各推一帧，名单可能完全一致
/// （同队连打），仅靠内容无法区分 ⇒ 必须叠加时间间隔。间隔 ≥ 阈值 = 新对局边界（ADR-173）。
const NEW_BATTLE_STARTER_MIN_GAP_US: u64 = 20_000_000;

/// `0x3bc` 首发帧去重判定（Windows `pipeline::process_starter` 同口径）。
///
/// 返回 `true` = 同一首发界面的重复推送（不触发新局边界）；`false` = 新对局（含本会话首帧）。
/// 判据 = 名单签名相同 **且** 距上一帧 < [`NEW_BATTLE_STARTER_MIN_GAP_US`]。
fn is_duplicate_starter(
    prev_sig: Option<&str>,
    prev_at: Option<u64>,
    sig: &str,
    at: u64,
) -> bool {
    match (prev_sig, prev_at) {
        (Some(prev_sig), Some(prev_at)) => {
            prev_sig == sig && at.saturating_sub(prev_at) < NEW_BATTLE_STARTER_MIN_GAP_US
        }
        // 无上一帧（会话首帧）⇒ 新局，不猜。
        _ => false,
    }
}

/// 最新一帧 `0x1316` 的白名单信封（`poll_lineup_whitelist` 出参）。
///
/// 字段名对齐线 B1 跨线契约 `ProtocolFeedPayload` 的 `lineup_whitelist` 分支（L1-012 同名同义）。
#[derive(uniffi::Record)]
pub struct WhitelistEnvelope {
    /// 我方白名单 JSON（空数组 = 读到空阵容，合法；与 `set_recognition_whitelist` 入参同形）。
    pub my_whitelist_json: String,
    /// 敌方白名单 JSON，同上。
    pub enemy_whitelist_json: String,
    /// 协议帧墙钟（微秒）。
    pub t_wall_usec: u64,
    /// 会话事件层可得的回合号；不可得 = `None`（禁止从字节数 / 序号猜）。
    pub turn_hint: Option<u32>,
    /// 载荷走查是否恰好消费完区间。
    pub walk_exact: bool,
    /// 机械说明（原因 / 停点）；一切正常时为空串。
    pub note: String,
    /// 对手昵称（`0x3bc f1.f2.f3`，V59 金标准）。
    ///
    /// `0x1316` 的 `f6.6.1.2` 同样可得（ADR-476 落 `BattlePlayers`）；本字段保留
    /// 0x3bc 口径与「换名单不丢」语义。空串 = 未获得（不猜，L1-019）。
    pub opponent_nickname: String,
    /// 对手 role id（`0x3bc f1.f2.f1`，与 `0x132c` 名单 `f13` 同空间）——对手画像库关联键。
    pub opponent_role_id: Option<u64>,
}

/// 协议侧对齐证据**原始量**（形态对齐线 B1 契约 `ProtocolMisalignEvidenceInput`，L1-012）。
///
/// 本层**只承载原始量、不输出三态字符串**：视觉三态由调用端 `judgeFieldAlignment` 的
/// `FieldAlignmentVerdict` 派生，协议侧同口径（可比 ⇒ `poll_misalign_evidence` 返回 `Some`；
/// 不可比 ⇒ `None`），失配判别由调用端拿引擎快照对账。core 无引擎快照 ⇒ 不可得一律 `None`（L1-019）。
#[derive(uniffi::Record)]
pub struct ProtocolMisalignEvidenceInput {
    /// 协议帧墙钟（微秒）。
    pub t_wall_usec: u64,
    /// 会话事件层可得的回合号；不可得 = `None`（禁止从字节数 / 序号猜）。
    pub turn_hint: Option<u32>,
    /// 协议侧读到的我方名字原样（不去重、不排序）。
    pub observed_my_pets: Vec<String>,
    /// 协议侧读到的敌方名字原样。
    pub observed_enemy_pets: Vec<String>,
    /// 载荷走查是否恰好消费完区间。
    pub walk_exact: bool,
}

/// 采集状态机（`degraded_status` 出参；取值对齐线 B1 契约 `ProtocolFeedPayload.status`）。
#[derive(uniffi::Record)]
pub struct CaptureStatus {
    /// `running` / `idle` / `degraded`（字面量与线 B1 契约一致）。
    pub status: String,
    /// 降级原因（`key_missing` / `decrypt_fail`）；未降级 = `None`。
    pub degraded_reason: Option<String>,
}

/// 增量采集的待处理包（已切分、已定位流与墙钟；密钥就绪后转 `SessionFrame`）。
#[derive(Debug, Clone)]
struct PreparedPacket {
    flow_index: usize,
    direction: protocol_wire::Direction,
    packet: protocol_wire::Be21Packet,
    /// 固定时钟适配（`SessionFrame.clock` 契约）：ts 在扫描时刻由 run 快照解出，恒同值。
    clock: FixedClock,
}

/// `FrameClock` 的固定值实现：包的墙钟在扫描时刻由 run 快照解出，后续查询恒同值。
#[derive(Debug, Clone, Copy)]
struct FixedClock(Option<u64>);

impl protocol_wire::session::FrameClock for FixedClock {
    fn ts_at(&self, _run_index: usize, _stream_offset: usize) -> Option<u64> {
        self.0
    }
}

/// ADR-308 D7：一局已封存的语料录制。
///
/// 单槽缓冲的语义 = 「平台可能漏取，但最多丢一局」：新局开始时若上一局还没被取走，
/// 直接覆盖（不无限堆积，也不阻断采集）。
#[derive(Debug, Clone)]
struct ReplayArchive {
    frames: Vec<protocol_wire::battle_replay::Frame>,
    dropped: u64,
}

/// 跨批采集态（累积裸包 + 已发出事件数 + 归档开关）。
struct FlowCollectorState {
    /// 本机锚 IPv4（方向判定用；**显式给定，不从帧内容反推**）。
    local_ip: std::net::IpAddr,
    /// 本机锚 IPv6（VPN TUN 的 IPv6 地址；`None` = 未启用 IPv6 采集）。
    local_ipv6: Option<std::net::IpAddr>,
    /// 会话密钥（`0x1002` ACK 首见自动采纳，可被 `set_session_key` 覆盖）。
    key: Option<[u8; 16]>,
    /// **按流分键**（2026-11-20）：同一局可能并存多条长连接，各自 `0x1002` 一把密钥。
    /// 键 = `flow_index`；该流未采到自己的 0x1002 时回落 [`Self::key`]。
    flow_keys: std::collections::HashMap<usize, [u8; 16]>,
    /// ── 零事件看门狗（2026-11-08 用户报障后补）──
    ///
    /// 旧口径只在 `key.is_none()` 时尝试采纳 ⇒ **一旦采到错误/过期密钥，整局再也解不出
    /// 事件，且没有任何自救路径**（实机表现：协议零帧、视觉却正常）。
    /// 现记「本次密钥采纳后处理过多少包 / 解出过多少事件」：
    /// (a) `key_events == 0` 时又见到**不同的** `0x1002` ⇒ 改采新值；
    /// (b) `key_events == 0` 且累计包数超阈值 ⇒ 清空密钥，等下一次握手重新采纳。
    key_packets: u64,
    key_events: u64,
    /// 密钥被重置/改采次数（诊断：>0 表示本局曾发生「采错密钥」）。
    key_resets: u64,
    /// 排行榜列表响应（`0x0492`）累计条数。
    ///
    /// 用途：开发者模式「羁绊排行采集」的**事件驱动节拍**——点一下等这一计数 +1 再点下一个，
    /// 替代固定延时（漏点可当场判超时）。单调累计，不随语料 drain 复位。
    rank_responses: u64,
    /// ── 增量采集（Windows pipeline 同构，2026-10-24 根治「越用越慢」）──
    ///
    /// 旧实现每批对**全部累积帧**做全量 `scan_frames` + `reassemble`（O(会话总字节)），
    /// 对局越久每批解析越慢、消费线程越落越后——实机「0x3bc 迟到 / 战斗面板 4~5 回合才出」
    /// 的根因（DBT-PROTO-021 延迟半收敛；内存半仍见该债条）。
    /// 新结构对齐 Windows（P:295-330）：持久 `FlowReassembler` 增量收段、每流每 run
    /// 扫描游标只扫未消费后缀；密钥未就绪的包进**有界 pending**（Windows `pending_key_frames`
    /// 同构），就绪后先冲 pending 再处理本批。
    /// 累计喂入帧数（诊断；不再保存裸帧本体）。
    frames_total: usize,
    /// 持久流重组器（增量收段；跨批、跨局保留——传输层基础设施）。
    flows_map: std::collections::HashMap<protocol_wire::FlowKey, protocol_wire::flows::FlowReassembler>,
    /// 流首次出现序（稳定 `flow_index`；会话事件/方向判定沿用）。
    flow_order: Vec<protocol_wire::FlowKey>,
    /// `FlowKey → flow_index`（`flow_order` 的反查）。
    flow_index: std::collections::HashMap<protocol_wire::FlowKey, usize>,
    /// 每流每 run 的 BE21 扫描游标（已消费到 run 内的字节偏移；不完整尾部留原地续扫）。
    flow_scan_cursor: std::collections::HashMap<protocol_wire::FlowKey, Vec<usize>>,
    /// 每流累计重组字节数（envelope top-N 流列表用）。
    flow_bytes: std::collections::HashMap<protocol_wire::FlowKey, u64>,
    /// 密钥未就绪时暂存的已切分包（有界；就绪后按序冲回处理）。
    pending_key_packets: Vec<PreparedPacket>,
    /// pending 超限丢弃的累计包数（如实计数，L1-019）。
    pending_dropped_total: usize,
    /// ── ADR-308 D7：语料层 B（`battle_replay/v1`）录制 ──
    ///
    /// 只存「解密后的协议明文 + 方向 + 到达时刻」（见 `protocol_wire::battle_replay`）。
    /// **只留内存**：落盘由平台侧取走后自行写入（L1-013：core 不做 IO）。
    /// 容量有界，溢出丢最旧并计数（计数进 `meta.dropped`）。
    replay: protocol_wire::battle_replay::Recorder,
    /// 上一局的封存（单槽）。触发点二选一：平台结算时显式 `battle_replay_close_game`，
    /// 或核心侧 `begin_new_game_epoch`（平台漏取时的兜底）。平台 `take` 后清空。
    replay_archive: Option<ReplayArchive>,
    /// 累计 TCP 段数（envelope `segments_total`）。
    segments_total: usize,
    // ── 累计扫描统计（envelope `scan`/`be21` 的同义累计；旧全量重扫天然等于累计值）──
    stat_ipv4: usize,
    stat_ipv6: usize,
    stat_other_link: usize,
    stat_ip_fragments: usize,
    stat_non_tcp: usize,
    stat_tcp_frames: usize,
    stat_tcp_with_payload: usize,
    stat_parse_errors: usize,
    be21_scanned_bytes: usize,
    be21_packets_total: usize,
    be21_resync_total: usize,
    be21_header_rejects_total: usize,
    /// 已通过 `ingest_batch` 返回过的事件条数（前缀稳定 ⇒ 增量切片起点）。
    emitted: usize,
    /// 已产出的全部会话事件（供 `poll_session_events` 按游标取增量）。
    events: Vec<protocol_wire::SessionEvent>,
    /// `poll_session_events` 的读取游标（与喂入侧 `emitted` 解耦）。
    poll_cursor: usize,
    /// 最新一帧 `0x1316` 抽取结果（只留最新，禁累积）。
    latest_lineup: Option<LatestLineup>,
    /// ADR-476：最新一帧 `0x1316` 的**双方玩家身份**（uin/昵称/被观战者/观战标志）。
    ///
    /// 只留最新、新局边界清空。与 `latest_lineup`（阵容名）分工：本字段只承载玩家身份，
    /// 供观战端在**对局中**拿到对手 uin（旧实现只能等 `0x132c` 结算名单）。
    /// `is_observer` 缺字段 = `None`（不猜，L1-019）。
    battle_players: Option<protocol_wire::enter_lineup::BattlePlayers>,
    /// 协议动作行（`0x130b`/`0x1322`，去重后按到达序；ADR-181 P1）。
    actions: Vec<ProtocolActionRecord>,
    /// 未收束回合的行动桶（ADR-187 G1）：收束时整桶冻结进 `round_history`。
    round_current: Vec<ProtocolActionRecord>,
    /// 已收束回合历史（最近 40，新在末尾；ADR-187 G3 显示源）。
    round_history: Vec<RoundBucketRecord>,
    /// 动作去重键（重放时同一帧每批都会再解一次，必须按键去重）。
    action_keys: std::collections::HashSet<String>,
    /// 最新一帧 `0x132c` 名单（协议身份层；只留最新，禁累积）。
    roster: Vec<RosterEntryRecord>,
    /// 本局 `0x1316` 逐槽元数据（ADR-233：随机位 `pet_type` / 随机属性 `unit_type`）。
    ///
    /// 只留最新、新局边界清空；用途 = Android `pvp-battle-records` 上传的 `randomSlots`
    /// （服务端骨架键 `{固定位 conf}|{随机属性}` 的属性和唯一来源）。`0x132c` 没有
    /// `pet_type`，只有 `formConfId` 哨兵 ⇒ 属性只能从本帧取（L1-019：缺帧 = None）。
    battle_init_slots: Option<protocol_wire::battle_init_slots::BattleInitSlots>,
    /// 最新 `0x131a` 双方技能池（协议真实携带技能；只留最新）。
    skill_pools: Vec<SkillPoolRecord>,
    /// ADR-288 §八 / B44：PVE 野怪展示字段（当前一只）。
    ///
    /// 与 `skill_pools` 同源于 `0x131a` 数据提取区，但语义是**账号级观察**：清空只认
    /// 开局/结算/新局（与桌面 `apply_wild_units` 同口径），普通无野怪帧**不清空**
    /// （PVP 间歇帧不会把卡刷掉）。空 = 本局没有野怪（PVP）。
    wild_units: Vec<protocol_wire::wild_encounter::WildUnit>,
    /// 上一只野怪（清空时从 `wild_units` 转存，供卡片核对；新局才真正丢）。
    wild_prev: Vec<protocol_wire::wild_encounter::WildUnit>,
    /// 实时 HP 真值（簇 id → `0x1324 et=4` 的权威 `hp_after`；ADR-181 P1 血能）。
    live_hp: std::collections::HashMap<u64, u64>,
    /// 实时能量真值（簇 id → `0x1324` 同步块的 `energy_after`；ADR-181 P1 血能）。
    live_energy: std::collections::HashMap<u64, u64>,
    /// 协议等级真值（ADR-338：**entity_id** → `0x131a/0x1316 state.f91` 当前有效等级）。
    /// creature 帧到达即刷新；经 roster 行的 entity 联表随 `protocol_hp_json` 的
    /// `level` 键下发（roster 缺席 ⇒ 不下发，不猜簇↔实体对应，L1-019）。
    live_level: std::collections::HashMap<u64, u64>,
    /// 本局侧别校准（技能池 player_id × roster；动作行敌我校准，ADR-181 P1）。
    side_calibration: SideCalibration,
    /// 对局纪元：`0` = 本采集会话尚未见到任何一局首发帧；每个新局边界 +1（ADR-183 批1）。
    ///
    /// 语义对齐 Windows `SEED_EPOCH`（`reset_seed_cache_for_new_battle`）：纪元是**显示侧
    /// 作废旧载荷**的令牌，也是「上一局数据已作废」的唯一机械判据（禁止按时间/条数推断）。
    game_epoch: u64,
    /// 上一帧 `0x3bc` 的名单签名（`my_json|enemy_json`；与时间间隔共同判定「同局重复推送」）。
    starter_last_sig: Option<String>,
    /// 上一帧 `0x3bc` 的墙钟（微秒；去重时间判据）。
    starter_last_at_usec: Option<u64>,
    /// 本局首个 `0x3bc` 墙钟（微秒；显示会话 STARTER 态的事实来源）。
    starter_first_usec: Option<u64>,
    /// 本局首个战斗帧（`0x131a` / `0x1324`）墙钟（微秒；BATTLE 态事实来源）。
    battle_first_usec: Option<u64>,
    /// 本局结算帧（`0x132c` 且含 `f6` 结算块）墙钟（微秒；SETTLE 态唯一事实来源）。
    settle_usec: Option<u64>,
    /// 结算 `0x132c` 名单历史（**只记录不呈现**：12 头像形态真值校准；用户 2026-10-23 口径）。
    ///
    /// 与 `roster` 的区别：`roster` 是当前局的实时身份层（会被下一局边界清空）；本队列
    /// 跨局保留（有界），供记录面（ADR-183 批7 / S8）消费，任何面板/浮窗不得因它重开。
    settle_records: Vec<SettleRecord>,
    /// 本局出战位真值（ADR-183 批5）：`[我方槽, 敌方槽]`，槽号 1..=6。
    ///
    /// 来源 = `0x131a` 在场 creature（`on_field`）经 `entity_id` 直查 `0x132c` roster
    /// （实体锚，不做名字匹配）。`None` = 本局尚未观测到（不猜，L1-019）。
    active_slots: [Option<u64>; 2],
    /// 双方**当前出战精灵**的血脉系别（`0x131a` creature `f47` → 元素名；ADR-313 P1）。
    ///
    /// ⚠ **可观测 ≠ 可呈现（ADR-313 D5）**：敌方项只允许进统计/语料与「威胁投影的
    /// 排除判定」，**禁止**写入任何呈现字段（面板/军师建议）。
    active_blood: [Option<&'static str>; 2],
    /// `0x132c` 帧统计（诊断）：`(帧数, 最近一帧条目数)`——用于区分「帧没到」与「帧到了但
    /// 条目不足被丢弃」（2026-10-23 实机：整局 roster 为空，但 0x1316/0x131a 正常）。
    roster_frames: u64,
    roster_last_len: usize,
    /// 我方「已声明技能」窗口（`0x130b` **c2s** ← 本机客户端自己选的动作；身份自证锚）。
    ///
    /// 用途（2026-10-24 侧别根治）：`0x131a` 的技能池给出 `(簇, player_id)`，但**哪个
    /// player_id 是我**在 `0x132c` 缺席时无从得知（Windows 有 localStorage 持久化的
    /// account 级 playerId，Android 此前没有任何身份锚 ⇒ 整局回落到 `<400=我方` 硬编码，
    /// 后手局两侧翻转）。本机声明的技能随后必然出现在 `0x1324` 施放里——唯一匹配即
    /// **实证**该施放簇属于我 ⇒ 段基/簇归属定案（不猜，多候选则丢弃）。
    my_declared_skills: Vec<(u64, Option<u64>, u64)>,
    /// 侧别未定的动作（延迟队列，Windows `pendingPerformRows` 同口径）：身份到齐后重试入桶，
    /// 保证回合机只吃「已定侧」动作（否则 acted_* 永不置位 ⇒ 回合永不收束）。
    pending_perform: Vec<(ProtocolActionRecord, bool, bool)>,
    /// 每侧最近一次换人 `(from, to, at_usec)`——反向回摆 90s / 同向重复 20s 抑制窗
    /// （Windows feed:288/2175 同口径，ADR-187 G7）。
    last_switch: [(Option<u64>, Option<u64>, u64); 2],
    /// 每侧最近一次**阵亡**`(死者簇, 死者槽, 回合号)`——用于合成「换人·阵亡强制」补行
    /// （Windows `ensureForcedSwitchRow` 同口径，ADR-187 G6）。
    ///
    /// 语义：阵亡后该侧的**下一次行动来自不同簇** ⇒ 发生了一次服务端没发 `et=13` 的强制换人。
    /// 合成行 `counts_as_action=false`（Windows F-170：换人不额外占本回合行动），
    /// 并在显示序上插在该次行动之前。一次性消费（合成后清空）。
    last_faint: [(Option<u64>, Option<u64>, u32); 2],
    /// 每侧最近一次**非特性施放者**簇/槽号（Windows `lastCastPetBySide` 同口径）。
    ///
    /// 用途 = 观察派生换人（ADR-187 G7 补齐）：服务端有时不发 `et=13`，只在新宠首次施放
    /// 时才能看出「施放者槽位变了」。旧实现只有 et=13 + 阵亡强换两条通道 ⇒ 这类主动换人
    /// 整行缺失（用户 2026-10-25「小部分主动换人没显示」）。特性事件不进账本（Windows
    /// 2026-10-13 口径：特性可在其他精灵回合触发、可被偷，触发者 ≠ 出战位）。
    last_cast_cluster: [Option<u64>; 2],
    /// **跨局展示修正**（ADR-189）：技能/特性 id → 经闭集校验的显示名。
    ///
    /// 只影响 `action_row_json` 的 `describe/skill_name`（显示投影）；**不写**协议真值、
    /// 引擎、账本、导出、统计、训练。随探针重启从 `correction_store_path` 恢复，不随新局清空。
    skill_name_corrections: std::collections::BTreeMap<u64, String>,
    /// 跨局展示修正的**证据/tier 面**（ADR-211；与 `skill_name_corrections` 同生命周期，
    /// 随探针重启从 `correction_store_path` 的 `evidence` 键恢复）。
    skill_name_evidence: std::collections::BTreeMap<u64, SkillNameEvidence>,
    /// **跨端共享名字表**（ADR-212）：`skill_id_alias.json` 的 `aliases ∪ traits`
    /// （pak 基线 ∪ 人工 overrides；`unresolved` 内的 id 不采纳）。
    ///
    /// 与桌面读**同一份文件**（桌面走 ADR-207 热更缓存，Android 经 `/api/seed/` 下载）。
    /// 优先级：用户修正 `skill_name_corrections` > 本表 > 协议/种子库原名。
    /// 只影响显示名，不写协议真值/引擎/账本/统计/训练。
    global_skill_names: std::collections::BTreeMap<u64, String>,
    /// 修正表持久化路径（应用私有；`None` = 仅内存）。
    correction_store_path: Option<std::path::PathBuf>,
    /// 本局已上屏的共鸣魔法 `(侧, magic_id)`——每局每侧每种只出一行（ADR-187 G19）。
    magic_seen: std::collections::HashSet<(u8, u64)>,
    /// 簇 → 是否我方（本局实证；来源同 `my_declared_skills` 的唯一匹配）。
    cluster_mine: std::collections::HashMap<u64, bool>,
    /// 身份判定来源（诊断：`roster` / `player_id` / `declared` / `pool` / `name` / `heuristic`）。
    identity_rule: String,
    /// 回合状态机（**决策单源**，ADR-094；与 Windows `round_assembly_*` 同一实现）。
    ///
    /// 为什么必须有（2026-10-23 实机定案）：`0x131a` 的 hint 是**动作序号**（每回合动作数
    /// 可变），ADR-094 已永久禁止 hint→回合号映射；回合号只能由「收束事件」计数推进。
    /// 此前 FFI 无此状态机 ⇒ Android 把动作序号当回合号显示（0/2/3/6/8…跳号）。
    round_asm: protocol_wire::round_assembly::RoundAssembler,
    /// **通道健康状态机（ADR-306 W1 唯一实现）**：本机只喂事实（帧数 / 消息号 / 场景提示），
    /// 判定全在 `protocol_wire::capture_health`，Kotlin 只按 `state/reason` 渲染。
    capture_health: protocol_wire::capture_health::CaptureHealth,
    /// 最近一次 0x131a 的 hint（**动作序号**；仅诊断，不参与回合号计算）。
    last_turn_hint: Option<u32>,
    /// 回合事件流去重锚：上一次喂给 `boundary` 的 hint 值（Windows `castTurn` 同构）。
    round_last_hint_event: Option<u32>,
    /// 回合机上次运行的帧钟（**节奏门控**；Windows = 3s poll tick，见下方常量注释）。
    round_machine_run_usec: Option<u64>,
    /// 上次 `ingest_batch` 耗时（毫秒；envelope `batch.ingest_ms`——端到端延迟预算的
    /// 第一段，配合 Kotlin 上屏时间可定位「慢」在哪一段，不再靠体感）。
    last_ingest_ms: u64,
    /// 最近一批动作诊断（ADR-189 晚到批拆分）：动作数 / 墙钟跨度(ms) / 触发 3s 窗口拆分次数。
    last_batch_action_count: usize,
    last_batch_action_span_ms: u64,
    last_batch_window_splits: u32,
    /// 生效效果账（ADR-104 精简版）：簇 id → 生效效果 id 集合。
    ///
    /// 语义来源 = `0x1324` `et=2`（f4：1=ADD/2=CHANGE/3=REMOVE）；阵亡/换人/新局卸下
    /// （Windows `activeEffectsByPet` 同口径）。**层数未知**：协议层 `PerformEffect` 未带
    /// 层数字段（f16 未解析）⇒ 本账只记「生效与否」，层数固定 1（近似已登记 DBT-PROTO-026）。
    active_effects: std::collections::HashMap<u64, std::collections::BTreeSet<u64>>,
    /// 协议 buff 状态账（ADR-198）：快照（`battle_inside_pet_info.buffs`）+ 增量
    /// （`buff_change`）+ 特性 id —— **协议 = 真值**，Windows / Android 共用
    /// `protocol_wire::buff_state::BuffLedger`（单一实现，L1-016）。
    ///
    /// 与 `active_effects` 的关系：后者是 ADR-104 精简版（只有 id、层数恒 1，
    /// DBT-PROTO-026）；本账有层数 / 剩余回合 / 分类（buff_type） / 隐藏位 / 特性，
    /// 消费端应以本账为准，旧账待 B2 切走后退役。
    buff_ledger: protocol_wire::buff_state::BuffLedger,
    /// ADR-423 D1：伤害账（跨帧累积，`latest_by_skill` 取最新一行）。
    damage_ledger: protocol_wire::damage_ledger::DamageLedger,
    /// ADR-423 D2：能力矩阵事实采集（`capability::evaluate` 的输入）。
    cap_turn_frames: u32,
    cap_perform_frames: u32,
    cap_settle_seen: bool,
    cap_supply_present: bool,
    /// creature 形态级名单（Windows 名单链第 2 优先级，P:810-828 / P:921-926）：
    /// `0x1316` 全量替换 / `0x131a` 的 enemy 完整 6 只与 my_on_field 各自非空才替换。
    /// 用途 = roster 物种名缺席时补槽名（名单链：roster > creature > 0x3bc 昵称）。
    creature_my: Vec<CreatureSlot>,
    creature_enemy: Vec<CreatureSlot>,
    /// ADR-405 D6：creature 全量 JSON 原文（Android 读面唯一入口——`CreatureSlot` record
    /// 不扩字段，改它必须同批重生成 UniFFI 绑定与 `.so`；JSON 面只增不改）。
    /// `lineup` = 最近一帧 0x1316；`round` = 最近一帧 0x131a。
    creature_lineup_json: String,
    creature_round_json: String,
    /// ADR-405 D6：我方队伍共鸣魔法（`0x132c f35` 原文 JSON；`None` = 本局未观测）。
    resonance_json: Option<String>,
    /// ADR-405 D6：共鸣**使用**动作（`0x130c magic_op`；去重后按出现序，上限 64）。
    /// 与携带（f35）严格分开：这里只回答「这一回合真的用了共鸣」。
    resonance_ops: Vec<protocol_wire::resonance::ResonanceOp>,
    /// 本次重放中 `0x4013` 长度不符、无法解密的帧数
    /// （口径同 `protocol_verify` 的 `undecryptable` / `SkeletonTally.shape_rejected`）。
    decrypt_fail: usize,
    keep_tail_bytes: bool,
    keep_frame_headers: bool,
    keep_unmodeled_wire: bool,
    /// ADR-295：账号级精灵盒子累积器（**跨局保留**——盒子不是对局数据）。
    pet_box: protocol_wire::PetBoxAccumulator,
    /// 盒子数据最后一次变化（微秒墙钟）。
    pet_box_last_usec: Option<u64>,
}

/// ADR-288 §八 / B44：野怪卡粘性合并（与桌面 `pipeline::apply_wild_units` 同口径）。
///
/// 只在**有野怪**时调用（`next` 非空）：合并后与当前相同 ⇒ 不动；否则覆盖当前。
/// 「清空」不在这里做——清空只认新局边界（[`FlowCollectorState::begin_new_game_epoch`]），
/// 否则 PVP 的间歇无野怪帧会把卡片刷掉。
///
/// 返回是否发生变化（供调用方决定要不要唤醒轮询）。
fn merge_wild_units_into(
    current: &mut Vec<protocol_wire::wild_encounter::WildUnit>,
    next: Vec<protocol_wire::wild_encounter::WildUnit>,
) -> bool {
    let merged = protocol_wire::wild_encounter::merge_wild_units(current, next);
    if merged.is_empty() || merged == *current {
        return false;
    }
    *current = merged;
    true
}

impl FlowCollectorState {
    /// ADR-183 批1 · S1：新局边界**逐局语义态复位**（只清语义态，不动传输层）。
    ///
    /// 清空范围 = 所有以「本局簇 id / 本局去重键 / 本局侧别校准 / 本局名单」为语义的字段。
    /// **不清** `frames` / `processed_offsets` / `events` / `poll_cursor`：它们是跨局增量
    /// 重放基础设施，清掉会让下一批重放全部历史帧 ⇒ 重复产出事件；内存上界归
    /// DBT-PROTO-021（S9）债务，不在此处假装解决。
    /// ADR-308 D7：把当前录制封存到单槽并复位录制器。
    ///
    /// 两处调用：①平台结算时显式 `battle_replay_close_game`（正常路径）；
    /// ②`begin_new_game_epoch`（平台漏取时的兜底，最多丢一局——覆盖而非堆积）。
    fn close_replay_game(&mut self) {
        if self.replay.is_empty() {
            return;
        }
        self.replay_archive = Some(ReplayArchive {
            frames: self.replay.frames(),
            dropped: self.replay.dropped(),
        });
        self.replay.reset();
    }

    fn begin_new_game_epoch(&mut self) {
        // ADR-308 D7：新局边界先封存上一局录制（否则帧会被新局挤掉）。
        self.close_replay_game();
        self.game_epoch += 1;
        // **ADR-306**：新局边界 = 通道健康「对局中」成立 + 失同步守卫复位（降级不跨局）。
        self.capture_health.set_battle_active(true);
        crate::desync_reset();
        self.actions.clear();
        self.round_current.clear();
        self.round_history.clear();
        self.action_keys.clear();
        self.roster.clear();
        // ADR-233 / ADR-293：0x1316 逐槽随机位/属性按局隔离（簇 id 与抽签结果都不跨局复用）。
        self.battle_init_slots = None;
        self.skill_pools.clear();
        // ADR-288 §八：野怪卡按局隔离（新局=「上一只」也不留，避免跨局幽灵卡）。
        self.wild_units.clear();
        self.wild_prev.clear();
        // ADR-313：出战血脉按局隔离（跨局复用会把上一局对手血脉带进新局投影）。
        self.active_blood = [None, None];
        self.live_hp.clear();
        self.live_energy.clear();
        // ADR-338：协议等级真值表按局隔离（跨局残留会把上一局等级带进新局）。
        self.live_level.clear();
        // 账号级身份跨局保留（Windows `myPlayerId` localStorage 同口径）：player_id 是
        // 本机账号稳定值，不是本局簇号语义；清掉会让每局重新从零学身份（后手局必翻侧）。
        // 敌方 player_id / 簇段基**必须**清（每局随机/换对手）。
        let keep_my_player_id = self.side_calibration.my_player_id;
        self.side_calibration = SideCalibration {
            my_player_id: keep_my_player_id,
            enemy_player_id: None,
            my_cluster_base: 0,
        };
        self.my_declared_skills.clear();
        self.pending_perform.clear();
        self.last_switch = [(None, None, 0); 2];
        self.last_faint = [(None, None, 0); 2];
        self.last_cast_cluster = [None, None];
        self.magic_seen.clear();
        self.cluster_mine.clear();
        self.identity_rule.clear();
        self.latest_lineup = None;
        // ADR-476：玩家身份按局隔离（跨局残留会把上一局对手 uin 带进新局）。
        self.battle_players = None;
        self.starter_first_usec = None;
        self.battle_first_usec = None;
        self.settle_usec = None;
        self.active_slots = [None, None];
        self.roster_frames = 0;
        self.roster_last_len = 0;
        // 回合状态机跨局全清（ADR-094：守卫/桶/hint 追踪一律归零，防上一局末值压制新局）
        self.round_asm.reset();
        self.last_turn_hint = None;
        self.round_last_hint_event = None;
        self.round_machine_run_usec = None;
        self.active_effects.clear();
        // ADR-459 D4：能力矩阵事实按局复位。`cap_turn_frames` 当「本局回合帧数」用
        // （`capability_json` 的 `waiting`/`TurnStreamActive` 判据），跨局不清会让新局
        // 开局即被上一局帧数判成「回合流正常」，或按上一局 stall 窗口误停军师。
        self.cap_turn_frames = 0;
        self.cap_perform_frames = 0;
        self.cap_settle_seen = false;
        self.cap_supply_present = false;
        // ADR-198：buff 账本按局隔离（键 = 本局簇 id，簇 id 跨局不复用 ⇒ 新局必须清）。
        self.buff_ledger.reset();
        self.creature_my.clear();
        self.creature_enemy.clear();
        // ADR-405 D6：全量 JSON 与共鸣同样按局隔离（簇/魔法跨局不复用）。
        self.creature_lineup_json.clear();
        self.creature_round_json.clear();
        self.resonance_json = None;
        self.resonance_ops.clear();
    }
}

/// 出战位真值（ADR-183 批5）：`0x131a` 的在場 creature → 名单槽位。
///
/// `RoundCreatures` 的 `on_field` 来自 wrapper state `f2`（场上 = 1 / 场下 = u64::MAX，
/// F-185 实测），其 `entity_id` 与 `0x132c` roster 的 `entity_id` 同空间（ADR-114 实测
/// 簇绑定 100%）⇒ 实体锚直查槽位，**不做名字匹配**（名字是显示层属性，会因昵称/形态变）。
/// 未命中 ⇒ `None`（不猜，L1-019）。
fn active_slot_of(
    entity_id: Option<u64>,
    roster: &[RosterEntryRecord],
    side: &str,
) -> Option<u64> {
    let entity_id = entity_id?;
    roster
        .iter()
        .find(|row| row.entity_id == entity_id && row.side == side)
        .map(|row| row.slot)
}

/// 出战位兜底：**按名字**在 creature 名单（槽序）里唯一定位（roster 缺席时）。
///
/// 只用于「我方出战」这一只：`0x131a` 的 `my_on_field` 明确是**我**的在场宠（客户端
/// 自述），其名字与 `0x1316` 全量 6 只同源；名字唯一命中即得槽位。重名（同名两只）⇒
/// 不猜（L1-019）。
fn slot_by_creature_name(name: &str, list: &[CreatureSlot]) -> Option<u64> {
    if name.is_empty() {
        return None;
    }
    // **必须已拿到完整 6 只**（2026-10-24 修）：0x131a 只带出战 1 只时列表长度 = 1，
    // 唯一命中会把「出战」错当成槽 1（实机「场下变场上」的另一半根因）。宁可留空。
    if list.len() < 6 {
        return None;
    }
    let hits: Vec<usize> = list
        .iter()
        .enumerate()
        .filter(|(_, slot)| slot.name == name)
        .map(|(index, _)| index)
        .collect();
    if hits.len() == 1 {
        Some(hits[0] as u64 + 1)
    } else {
        None
    }
}

/// 表演事件（`0x1324`）的「施放者/施伤者」编码 → 侧别 + 槽位（ADR-181 P1 · S5 单一实现）。
///
/// 判定阶梯（自高到低，`cast` / `damage` / `switch` / `death` **共用同一实现**，L2-011）：
/// ① roster 簇直查（`0x132c` 行，原始值 == `cluster_id` ⇒ 直接得侧别与槽位）；
/// ② **本局实证簇归属**（`cluster_mine`：`0x130b` 我方声明技能 × `0x1324` 施放唯一匹配）；
/// ③ 校准表（原始值 == 技能池观测到的玩家 id）；
/// ④ 段基感知（`my_cluster_base`：roster 侧别 / 技能池 player_id×declared 反推）；
/// ⑤ 旧启发（`<400` 我方 / `≥400` 敌方；**仅在前四级全无证据时**使用，且如实留痕）。
///
/// 返回 `(side, slot)`：`side` ∈ `"my"` / `"enemy"` / `""`（未知，不猜），`slot` 为 `1..=6` 或 `None`。
fn resolve_actor_side(
    raw_slot: Option<u64>,
    roster: &[RosterEntryRecord],
    calibration: SideCalibration,
    cluster_mine: &std::collections::HashMap<u64, bool>,
) -> (String, Option<u64>) {
    if let Some(row) = roster.iter().find(|row| Some(row.cluster_id) == raw_slot) {
        return (row.side.clone(), Some(row.slot));
    }
    // ② 本局实证簇归属（最高可信的「非 roster」证据：我机自己声明的技能落在哪个簇）。
    // 段基未知时也能单簇定侧，且 slot 由段内偏移给出（段基随该簇落段推导）。
    if let Some(raw) = raw_slot {
        if let Some(&is_mine) = cluster_mine.get(&raw) {
            let base = if is_mine {
                if raw >= 400 { 401 } else { 1 }
            } else if raw >= 400 {
                1
            } else {
                401
            };
            let slot = if raw >= base {
                Some(raw - base + 1)
            } else {
                None
            };
            return (
                if is_mine { "my" } else { "enemy" }.to_string(),
                slot.filter(|s| (1..=6).contains(s)),
            );
        }
    }
    // **段基感知**（Windows `myClusterBase()` 同口径，feed:3969）：簇号 1..6 / 401..406
    // 哪一段属于我方**每局随机**（谁先手谁占低段）；写死「<400=我方」在后手局会把两侧
    // 整排反掉（实机「敌我精灵与技能全乱」的根因）。
    // 段基来源 = roster 的侧别（`my_cluster_base` 由名单行反推，0 = 未知）。
    let my_base = calibration.my_cluster_base;
    match raw_slot {
        Some(raw) if Some(raw) == calibration.my_player_id => ("my".to_string(), None),
        Some(raw) if Some(raw) == calibration.enemy_player_id => ("enemy".to_string(), None),
        Some(raw) if my_base != 0 => {
            let enemy_base = if my_base == 1 { 401 } else { 1 };
            if raw >= my_base && raw < my_base + 6 {
                ("my".to_string(), Some(raw - my_base + 1))
            } else if raw >= enemy_base && raw < enemy_base + 6 {
                ("enemy".to_string(), Some(raw - enemy_base + 1))
            } else {
                (String::new(), None)
            }
        }
        // ADR-453 D2：段基未知 ⇒ fail-closed（空侧别 + None），不再按「<400=我」硬猜。
        // 旧回退会在后手局把两侧整排反掉；未知不是可猜状态（L1-019）。
        Some(_) => (String::new(), None),
        None => (String::new(), None),
    }
}

/// 未定侧动作延迟队列上限（Windows `pendingPerformRows` 上限 200 同值）。
const MAX_PENDING_PERFORM: usize = 200;

/// 未定侧动作入延迟队列（超限丢最旧；不静默——调用方可在诊断里看到条数）。
fn push_pending_perform(
    queue: &mut Vec<(ProtocolActionRecord, bool, bool)>,
    record: ProtocolActionRecord,
    counts_as_action: bool,
    counter: bool,
) {
    if queue.len() >= MAX_PENDING_PERFORM {
        queue.remove(0);
    }
    queue.push((record, counts_as_action, counter));
}

/// 侧别 → FFI 契约方向字面量（沿用 `c2s`/`s2c`；空 = 未知）。
fn side_to_direction(side: &str) -> &'static str {
    match side {
        "my" => "c2s",
        "enemy" => "s2c",
        _ => "unknown",
    }
}

/// 侧别 → 状态数组下标（沿用 `last_switch`/`last_faint`/`last_cast_cluster` 的 0/1 约定）。
fn side_idx(side: &str) -> Option<usize> {
    match side {
        "my" => Some(0),
        "enemy" => Some(1),
        _ => None,
    }
}

/// 行内原始簇 → 侧别（与 `action_row_json` 的读取时重投影同口径；未知返回空串）。
fn row_actor_side(record: &ProtocolActionRecord, state: &FlowCollectorState) -> String {
    let raw = match record.kind.as_str() {
        "switch" => record.from_cluster,
        "death" => record.target_cluster,
        _ => record.actor_cluster,
    };
    resolve_actor_side(
        raw,
        &state.roster,
        state.side_calibration,
        &state.cluster_mine,
    )
    .0
}

/// 阵亡行是否对应该死者簇（target_cluster 可能是簇号或实体 id，双解析）。
fn death_row_matches(
    record: &ProtocolActionRecord,
    dead_cluster: u64,
    roster: &[RosterEntryRecord],
) -> bool {
    if record.kind != "death" {
        return false;
    }
    let Some(raw) = record.target_cluster else {
        return false;
    };
    let cluster = roster
        .iter()
        .find(|row| row.cluster_id == raw)
        .or_else(|| roster.iter().find(|row| row.entity_id == raw))
        .map(|row| row.cluster_id)
        .unwrap_or(raw);
    cluster == dead_cluster
}

/// 把阵亡强换行插到最近含该死者 `death` 行的已冻结回合、阵亡行之后。
/// 返回 false = 历史里找不到（阵亡回合尚未收束/已被裁剪），调用方落当前桶兜底。
fn insert_forced_switch_into_history(
    history: &mut [RoundBucketRecord],
    dead_cluster: u64,
    roster: &[RosterEntryRecord],
    row: ProtocolActionRecord,
) -> bool {
    let target = history.iter().enumerate().rev().find_map(|(bucket_index, bucket)| {
        bucket
            .rows
            .iter()
            .position(|record| death_row_matches(record, dead_cluster, roster))
            .map(|row_index| (bucket_index, row_index))
    });
    let Some((bucket_index, row_index)) = target else {
        return false;
    };
    let round = history[bucket_index].round;
    let mut row = row;
    row.turn = Some(round);
    history[bucket_index].rows.insert(row_index + 1, row);
    true
}

/// 轮转退场换人回填（ADR-255 D5；桌面 `protocolTruthFeed.ts:6545-6553` 同判据）。
///
/// 场景：带退场换人的技能（闪击折返 / 高温回火）的换人帧常晚于回合边界到达，且换下者
/// （`from_cluster`）缺失 ⇒ 默认路径会把换人归进**下一回合的开头**。
/// 弱判据：**无换下者 + 本回合桶尚空 + 上一收束回合末行动是技能/魔法 + 6s 新鲜度**
/// ⇒ 回填上一回合末（叙事序：技能 → 换人）。
///
/// 不命中 ⇒ 返回 false，调用方按默认路径入当前桶（**不猜、不丢行**）。
fn backfill_rotation_switch(
    history: &mut [RoundBucketRecord],
    current_empty: bool,
    record: &ProtocolActionRecord,
) -> bool {
    // 2026-11-04（用户实机）：**删除 6s 硬编码窗口**——换人是明确的协议动作，
    // 归属应由协议顺序决定，不由墙钟猜。旧窗口的两个后果：
    // ① 刚好超窗的换人行被丢进新回合（「换人 + 技能」同回合、上回合凭空出技能）；
    // ② 阈值两端各写一份（FFI 6s / TS 15s），必然漂移。
    // 现在只认结构条件：上一已收束回合尾是施放/共鸣，且当前桶为空（= 该换人是上一回合的收尾）。
    if record.kind != "switch" || record.from_cluster.is_some() {
        return false;
    }
    if !current_empty {
        return false;
    }
    let Some(last) = history.last_mut() else {
        return false;
    };
    let Some(tail) = last.rows.last() else {
        return false;
    };
    if tail.kind != "cast" && tail.kind != "magic" {
        return false;
    }
    let round = last.round;
    let mut row = record.clone();
    row.turn = Some(round);
    last.rows.push(row);
    true
}

fn row_is_switch_to(
    record: &ProtocolActionRecord,
    state: &FlowCollectorState,
    side: &str,
    target: u64,
    now_usec: u64,
) -> bool {
    record.kind == "switch"
        && record.to_cluster == Some(target)
        && now_usec.saturating_sub(record.t_wall_usec) <= 20_000_000
        && row_actor_side(record, state) == side
}

/// 同侧 20s 内是否已有「换到 target」的换人行（Windows `hasSwitchRowTo` 同口径）。
fn has_switch_row_to(
    state: &FlowCollectorState,
    extra: &[ProtocolActionRecord],
    side: &str,
    target: u64,
    now_usec: u64,
) -> bool {
    state
        .round_current
        .iter()
        .any(|record| row_is_switch_to(record, state, side, target, now_usec))
        || state.round_history.iter().any(|bucket| {
            bucket
                .rows
                .iter()
                .any(|record| row_is_switch_to(record, state, side, target, now_usec))
        })
        || extra
            .iter()
            .any(|record| row_is_switch_to(record, state, side, target, now_usec))
}

fn row_is_side_cast(record: &ProtocolActionRecord, state: &FlowCollectorState, side: &str) -> bool {
    record.kind == "cast" && row_actor_side(record, state) == side
}

/// 同一未收束回合内该侧是否已有技能/特性行（Windows 规则⑩：同回合换人+施放不可能，
/// 阵亡强制换人例外由调用方先处理）。
fn same_round_side_cast(
    state: &FlowCollectorState,
    extra: &[ProtocolActionRecord],
    side: &str,
) -> bool {
    state
        .round_current
        .iter()
        .any(|record| row_is_side_cast(record, state, side))
        || extra
            .iter()
            .any(|record| row_is_side_cast(record, state, side))
}

/// `et=13` 换人行是否应丢弃（Windows 口径）：
/// - `from == to` = 无意义换人；
/// - 同侧 20s 内已有换到同一目标的换人行（重放/重复帧）；
/// - 同向重复（A→B 后 20s 内再来一次 A→B）。
///
/// **反向回摆 90s 抑制只作用于观察派生路径**（Windows `recentSwitchAt` 只在观察/出战位/
/// 阵亡强换三处写入）；协议 et=13 是权威事件，A→B→A 可能是真实战术，不得抑制。
fn et13_switch_is_duplicate(
    state: &FlowCollectorState,
    extra: &[ProtocolActionRecord],
    side: &str,
    from: u64,
    to: u64,
    now_usec: u64,
) -> bool {
    if from == to {
        return true;
    }
    if has_switch_row_to(state, extra, side, to, now_usec) {
        return true;
    }
    let Some(idx) = side_idx(side) else {
        return false;
    };
    let (prev_from, prev_to, at) = state.last_switch[idx];
    prev_from == Some(from)
        && prev_to == Some(to)
        && now_usec.saturating_sub(at) < 20_000_000
}

/// 观察派生换人是否允许产行（Windows feed:6076-6165 / 499-535 同口径）：
/// 同回合该侧已有技能/特性 ⇒ 规则⑩抑制；20s 内已换到同一目标 ⇒ 去重；
/// 反向回摆 90s 内 ⇒ 来源抖动抑制。
fn observer_switch_allowed(
    state: &FlowCollectorState,
    extra: &[ProtocolActionRecord],
    side: &str,
    prev: u64,
    actor: u64,
    now_usec: u64,
) -> bool {
    if prev == actor {
        return false;
    }
    if same_round_side_cast(state, extra, side) {
        return false;
    }
    if has_switch_row_to(state, extra, side, actor, now_usec) {
        return false;
    }
    let Some(idx) = side_idx(side) else {
        return false;
    };
    let (prev_from, prev_to, at) = state.last_switch[idx];
    let reverse = prev_from == Some(actor)
        && prev_to == Some(prev)
        && now_usec.saturating_sub(at) < 90_000_000;
    !reverse
}

/// 回合内显示拼序（Windows `mergeRoundBuckets` 同口径）：
/// 共鸣魔法 → 换人 → 特性 → 技能/伤害 → 阵亡；回合末特性排到最后。
/// 稳定排序保留同组内的到达序；人工修正按显示下标定位（ADR-187 G20）。
fn action_display_order(record: &ProtocolActionRecord) -> u8 {
    if record.kind == "cast"
        && record.special.as_deref() == Some("trait")
        && record
            .skill_id
            .map(|id| is_end_of_turn_trait(id as u32))
            .unwrap_or(false)
    {
        return 9;
    }
    match record.kind.as_str() {
        "magic" => 0,
        // 阵亡强换要显示在阵亡行之后（Windows `ensureForcedSwitchRow` 插在 faint 后）。
        "switch" if record.special.as_deref() == Some("forced") => 5,
        "switch" => 1,
        "cast" if record.special.as_deref() == Some("trait") => 2,
        "cast" | "damage" => 3,
        "death" => 4,
        _ => 6,
    }
}

/// 收束冻结一桶（ADR-187 G1/G3 + ADR-189）：排序 → 盖回合号 → 入历史 → 40 回合上限。
/// 空桶不落历史（避免收束守卫/空批产生 `R{n}` 空卡）。
fn freeze_round_bucket(state: &mut FlowCollectorState, round: u32) {
    if state.round_current.is_empty() {
        return;
    }
    let mut rows = std::mem::take(&mut state.round_current);
    // 冻结时排序（Windows `mergeRoundBuckets` + endOfTurn 尾）；历史桶此后保持存储序，
    // 阵亡强换回溯插入到阵亡行之后才不会被读时重排。
    rows.sort_by_key(|row| action_display_order(row));
    for row in rows.iter_mut() {
        row.turn = Some(round);
    }
    state.round_history.push(RoundBucketRecord { round, rows });
    const MAX_ROUNDS: usize = 40;
    if state.round_history.len() > MAX_ROUNDS {
        let drop_count = state.round_history.len() - MAX_ROUNDS;
        state.round_history.drain(0..drop_count);
    }
}

/// 玩家身份推断（Windows `judgeMyPlayerId` 步骤③ 同口径）：用 `0x3bc` 首发名单的
/// 我方/敌方名字集合去命中 `0x132c` 的 `player_id` 分组——**与帧序无关**。
///
/// 为什么必须补（2026-10-24 实机）：整局 `0x132c` 只在结算帧到达，且条数可能 <12；
/// 旧实现「≥12 条按帧序前 6 敌后 6 我」既可能丢帧，也可能在帧序反转时把**错误身份
/// 持久化**（下一次对局开局即全错）。名字是玩家自己队伍的真值 → 交集 ≥3 才认，
/// 昵称对不上（交集不足）⇒ 不推断（L1-019，宁缺勿错）。
fn infer_my_player_id_by_names(
    pets: &[protocol_wire::battle_roster::RosterPet],
    my_names: &[String],
    enemy_names: &[String],
) -> Option<(u64, &'static str)> {
    use std::collections::HashMap;
    let norm = |s: &str| -> String {
        s.chars()
            .filter(|c| !matches!(*c, '\u{200b}'..='\u{200d}' | '\u{feff}') && !c.is_whitespace())
            .collect()
    };
    let mut groups: HashMap<u64, Vec<String>> = HashMap::new();
    for pet in pets {
        if pet.player_id == 0 {
            continue;
        }
        let name = query_pet_by_game_id(pet.conf_id as u32)
            .map(|row| row.pet_name)
            .unwrap_or_default();
        let name = norm(&name);
        if name.is_empty() {
            continue;
        }
        groups.entry(pet.player_id).or_default().push(name);
    }
    if groups.len() < 2 {
        return None;
    }
    let my_set: std::collections::HashSet<String> =
        my_names.iter().map(|n| norm(n)).filter(|n| !n.is_empty()).collect();
    if let Some((pid, hit)) = groups
        .iter()
        .map(|(pid, names)| (*pid, names.iter().filter(|n| my_set.contains(*n)).count()))
        .max_by_key(|(_, hit)| *hit)
    {
        if hit >= 3 {
            return Some((pid, "name_my"));
        }
    }
    let enemy_set: std::collections::HashSet<String> = enemy_names
        .iter()
        .map(|n| norm(n))
        .filter(|n| !n.is_empty())
        .collect();
    if let Some((enemy_pid, hit)) = groups
        .iter()
        .map(|(pid, names)| (*pid, names.iter().filter(|n| enemy_set.contains(*n)).count()))
        .max_by_key(|(_, hit)| *hit)
    {
        if hit >= 3 {
            if let Some(other) = groups.keys().copied().find(|pid| *pid != enemy_pid) {
                return Some((other, "name_enemy"));
            }
        }
    }
    None
}

/// 名单行的「侧别 + 槽序」分派（Windows `judgeMyPlayerId` / `playerRoster` 同口径）。
///
/// 阶梯：
/// ① 账号 `player_id` 已知且本帧确有该 id 的行 ⇒ **按 player_id 分侧**（最权威，且与帧序无关）；
/// ② 否则 ≥12 条 ⇒ PC 实测帧序口径（前 6 敌、后 6 我）；
/// ③ 否则 `None` = 无法定侧（整帧弃用，不猜 — L1-019）。
///
/// 槽序 = **同侧簇升序**（簇段每局随机 1..6 / 401..406，各自升序即槽位序）。
/// 返回 `(is_my, slot 1..=6, pets 下标)`，按簇升序排列。
fn assign_roster_sides(
    pets: &[protocol_wire::battle_roster::RosterPet],
    my_player_id: Option<u64>,
) -> Option<Vec<(bool, u64, usize)>> {
    let split_by_player = my_player_id
        .map(|pid| pets.iter().any(|p| p.player_id == pid))
        .unwrap_or(false);
    if !split_by_player && pets.len() < 12 {
        return None;
    }
    let mut staged: Vec<(bool, u64, usize)> = Vec::new();
    for (index, pet) in pets.iter().enumerate() {
        // ADR-091 §1.2：展示位合成实体（机幕方舟类变身候选）不是战斗位——呈现与记录一律排除。
        if pet.is_display_only() {
            continue;
        }
        let is_my = if split_by_player {
            Some(pet.player_id) == my_player_id
        } else {
            index >= 6
        };
        staged.push((is_my, pet.cluster_id, index));
    }
    staged.sort_by_key(|(_, cluster, _)| *cluster);
    let (mut my_rank, mut enemy_rank) = (0u64, 0u64);
    Some(
        staged
            .into_iter()
            .map(|(is_my, _cluster, index)| {
                let slot = if is_my {
                    my_rank += 1;
                    my_rank
                } else {
                    enemy_rank += 1;
                    enemy_rank
                };
                (is_my, slot, index)
            })
            .collect(),
    )
}

/// 单条动作行 → 契约 JSON（**读取时重投影**；`protocol_actions_json` 与 `protocol_rounds_json`
/// 共用同一实现，L2-011）。
///
/// 为什么在读取时算：行是写入时刻的产物，身份（段基/player_id/roster）往往之后才到齐。
/// 行里保留原始簇号 = 不可变证据，侧别/槽位只是它的投影 ⇒ 每次序列化用当前
/// `resolve_actor_side` 重投影，身份晚到会**回溯纠正整局**（实机「敌我颠倒」根因）。
fn action_row_json(
    record: &ProtocolActionRecord,
    state: &FlowCollectorState,
) -> serde_json::Value {
    let roster: &[RosterEntryRecord] = &state.roster;
    let calib = state.side_calibration;
    let mine = &state.cluster_mine;
    // 死者 id 可能是**簇号**也可能是**实体 id**（0x132c 行两列都有）——显示前统一归一到簇。
    let dead_ref = record.target_cluster.map(|raw| {
        roster
            .iter()
            .find(|row| row.cluster_id == raw)
            .or_else(|| roster.iter().find(|row| row.entity_id == raw))
            .map(|row| row.cluster_id)
            .unwrap_or(raw)
    });
    let mut direction = record.direction.clone();
    let mut slot = record.slot;
    let mut target_side = record.target_side.clone();
    let (side, resolved_slot) = match record.kind.as_str() {
        "death" => resolve_actor_side(dead_ref, roster, calib, mine),
        "switch" => resolve_actor_side(record.from_cluster, roster, calib, mine),
        _ => resolve_actor_side(record.actor_cluster, roster, calib, mine),
    };
    if !side.is_empty() {
        direction = side_to_direction(&side).to_string();
    }
    if resolved_slot.is_some() {
        slot = resolved_slot;
    }
    match record.kind.as_str() {
        "damage" => {
            let (victim_side, _) = resolve_actor_side(record.target_cluster, roster, calib, mine);
            if !victim_side.is_empty() {
                target_side = Some(victim_side);
            }
        }
        // 阵亡行的「目标侧」= 死者侧，必须与 direction 同源重投影（旧实现冻结写入值，
        // 身份晚到时会出现 direction 已纠正、文案前缀仍错的割裂；ADR-187 G13）。
        "death" => {
            if !side.is_empty() {
                target_side = Some(side.clone());
            }
        }
        _ => {}
    }
    let display_target = if record.kind == "death" {
        dead_ref
    } else {
        record.target_cluster
    };
    // **跨局展示修正**（ADR-189 / ADR-211）：只改 cast 行的显示名，不改 record 本体；
    // 引擎/账本/导出/统计/训练读取的是 record，不读这个 JSON 投影。
    // 优先级（ADR-212）：用户修正 > 跨端共享名字表 > 协议/种子库原名。
    let corrected_name = if record.kind == "cast" {
        record.skill_id.and_then(|skill_id| {
            state
                .skill_name_corrections
                .get(&skill_id)
                .or_else(|| state.global_skill_names.get(&skill_id))
        })
    } else {
        None
    };
    let corrected_name = corrected_name.map(String::as_str);
    let describe = corrected_name.unwrap_or(record.describe.as_str());
    let skill_name = corrected_name
        .map(str::to_string)
        .or_else(|| record.skill_name.clone());
    serde_json::json!({
        "turn": record.turn,
        "t_wall_usec": record.t_wall_usec,
        "direction": direction,
        "msg_type": record.msg_type,
        "kind": record.kind,
        "slot": slot,
        "actor_cluster": record.actor_cluster,
        "skill_id": record.skill_id,
        "skill_name": skill_name,
        "special": record.special,
        "describe": describe,
        "target_cluster": display_target,
        "damage": record.damage,
        "hp_after": record.hp_after,
        "from_cluster": record.from_cluster,
        "to_cluster": record.to_cluster,
        "target_side": target_side,
        // 人工修正后的整行文案（ADR-187 G20）：非空则显示层原样使用。
        "text": record.override_text,
    })
}

/// 身份自证②（2026-10-24）：`0x131a` **我方在场宠的技能栏** × 各玩家技能池的**唯一匹配**。
///
/// 为什么需要第二条：① `0x132c` roster 可能整局不到（实机）；② `0x130b` 声明帧若字段
/// 布局不符（解析不到 skill_id）就没有锚。而 `0x131a` 每帧同时给出「我方在场宠的技能栏」
/// （wrapper state 的 f8/f73 动态技能）与**每个玩家各自**的技能池——我方那只的技能栏
/// 必然与我的池高度重合、与敌方池基本不重合。唯一最高分（≥2 且严格领先）⇒ 该池的
/// `player_id` 就是我，簇段基随之定案。
///
/// 不猜：并列/分差 0/池不足 2 条 ⇒ 放弃（等声明确证或 roster）。
fn learn_my_cluster_from_round_pool(
    round: &protocol_wire::battle_creatures::RoundCreatures,
    pools: &[protocol_wire::turn::PetSkillPool],
    calibration: &mut SideCalibration,
    cluster_mine: &mut std::collections::HashMap<u64, bool>,
) -> bool {
    if calibration.my_cluster_base != 0 || pools.len() < 2 {
        return false;
    }
    let mut bar: Vec<u64> = Vec::new();
    for creature in &round.my_on_field {
        for entry in &creature.dynamic_skills {
            if entry.skill_id > 0 && !bar.contains(&entry.skill_id) {
                bar.push(entry.skill_id);
            }
        }
    }
    if bar.is_empty() {
        return false;
    }
    let mut scored: Vec<(u64, u64, usize)> = Vec::new(); // (player_id, cluster, score)
    for pool in pools {
        if pool.player_id == 0 {
            continue;
        }
        let ids = if pool.equipped_ids.is_empty() {
            &pool.skill_ids
        } else {
            &pool.equipped_ids
        };
        let score = ids.iter().filter(|id| bar.contains(id)).count();
        if score > 0 {
            scored.push((pool.player_id, pool.cluster_id, score));
        }
    }
    scored.sort_by(|a, b| b.2.cmp(&a.2));
    if scored.len() < 2 {
        return false;
    }
    if scored[0].2 < 2 || scored[0].2 <= scored[1].2 {
        return false;
    }
    let base = if scored[0].1 >= 400 { 401 } else { 1 };
    calibration.my_player_id = Some(scored[0].0);
    calibration.my_cluster_base = base;
    for slot in 1..=6u64 {
        cluster_mine.insert(base + slot - 1, true);
    }
    true
}

/// 身份自证（2026-10-24 侧别根治）：`0x130b` 我方声明技能 × `0x1324` 施放**唯一匹配**
/// ⇒ 该施放簇实证属于我方，据此定段基。
///
/// 为什么必须存在（Windows `myClusterBase()` 的等价物）：`0x1324` 的施放簇 `1..6` /
/// `401..406` 哪段属于我方**每局随机**（谁先手谁占低段）；Android 此前唯一身份源是
/// `0x132c` roster，roster 缺席（实测整局为空）⇒ 回落到写死 `<400=我方`，后手局整排翻转
/// （用户「敌我错位 / 精灵判断错 / 技能归属错」的根因）。而 `0x130b` 是**本机客户端
/// 自己发出**的技能选择帧（c2s）——它承载的动作随后必然出现在 `0x1324` 的施放里：
/// 本帧内唯一匹配该技能 id 的簇，只能是我方簇（多候选 = 归属不明 ⇒ 不猜，L1-019）。
///
/// 时段窗 30s：跨回合的同名技能不得互相认领（声明在回合动作期、表演流紧随其后）。
///
/// 返回 `true` = 本帧见过施放（调用方据此清空声明缓冲，防下一回合复用旧声明）；
/// 未学到身份不等于失败（下一帧/下一回合继续）。
fn learn_my_cluster_from_casts(
    events: &[protocol_wire::faint::PerformEvent],
    declared: &[(u64, Option<u64>, u64)],
    now_usec: u64,
    calibration: &mut SideCalibration,
    cluster_mine: &mut std::collections::HashMap<u64, bool>,
) -> bool {
    const DECLARED_WINDOW_USEC: u64 = 30_000_000;
    if calibration.my_cluster_base != 0 {
        return false;
    }
    // 本帧全部施放（簇, 技能）。声明可跨帧：`0x130b`（我选）与 `0x1324`（服务端广播）
    // 常在不同帧/不同批到达，故**不在未命中时清空**，只按 30s 窗口失效。
    let mut casts: Vec<(u64, u64)> = Vec::new();
    for event in events {
        if event.event_type != 1 {
            continue;
        }
        if let (Some(cluster), Some(skill)) = (event.actor_slot, event.skill_id) {
            if !casts.iter().any(|(c, s)| *c == cluster && *s == skill) {
                casts.push((cluster, skill));
            }
        }
    }
    if casts.is_empty() {
        return false;
    }
    // **主力锚：`0x130b` 的 command_slot（我这一手是第几只出场）**。
    // (簇, 槽) 唯一确定段基：base = cluster - slot + 1 ∈ {1, 401}。这比「技能 id 唯一
    // 匹配」强得多——即使双方用了同一技能也能判（槽位来自我自己的指令）。
    // 多个候选给出不同 base ⇒ 归属不明，不猜。
    let mut base_candidates: Vec<u64> = Vec::new();
    let mut slot_anchored = false;
    for (cluster, skill) in &casts {
        for (declared_skill, declared_slot, at) in declared {
            if declared_skill != skill || now_usec.saturating_sub(*at) > DECLARED_WINDOW_USEC {
                continue;
            }
            let Some(slot) = declared_slot.filter(|s| (1..=6).contains(s)) else {
                continue;
            };
            if *cluster < slot {
                continue;
            }
            let base = cluster - slot + 1;
            if base == 1 || base == 401 {
                slot_anchored = true;
                if !base_candidates.contains(&base) {
                    base_candidates.push(base);
                }
            }
        }
    }
    if !slot_anchored {
        // 兜底：无槽位信息时退回「技能 id 唯一匹配簇」。
        for (cluster, skill) in &casts {
            let hit = declared.iter().any(|(ds, _, dt)| {
                *ds == *skill && now_usec.saturating_sub(*dt) <= DECLARED_WINDOW_USEC
            });
            if hit {
                let base = if *cluster >= 400 { 401 } else { 1 };
                if !base_candidates.contains(&base) {
                    base_candidates.push(base);
                }
            }
        }
    }
    if base_candidates.len() != 1 {
        return false;
    }
    let base = base_candidates[0];
    calibration.my_cluster_base = base;
    for slot in 1..=6u64 {
        cluster_mine.insert(base + slot - 1, true);
    }
    true
}

/// 名单归并（0x3bc 首发帧 × 0x1316 战斗帧 → 单一最新视图）：
/// **名字总数多者胜**（0x3bc 开局 12 只 > 0x1316 开局敌 1 只），同数取 t_wall 新者。
/// 同批重放内多帧依序归并，天然单调。
/// 回合机节奏（微秒）＝Windows TS poll tick（3s；feed:4441 定时器）。
/// 语义：一个窗口内的 hint 变化折叠为一次 boundary 观测——强收「第 2 次变化」的
/// 计数以窗口为单位，不以帧为单位（逐帧判会切碎回合，2026-10-24 实机教训）。
const ROUND_MACHINE_TICK_USEC: u64 = 3_000_000;

/// 动作是否跨入下一个 3s 窗口（ADR-189：窗口之间必须 poll，否则晚到批会把两回合合并）。
/// `None`（无墙钟）⇒ 不切窗口（不猜）。
fn round_window_gap_reached(previous: Option<u64>, now: Option<u64>) -> bool {
    match (previous, now) {
        (Some(previous), Some(now)) => {
            now.saturating_sub(previous) >= ROUND_MACHINE_TICK_USEC
        }
        _ => false,
    }
}

fn merge_lineup(slot: &mut Option<LatestLineup>, candidate: LatestLineup) {
    match slot {
        None => *slot = Some(candidate),
        Some(prev) => {
            // 2026-11-14（ADR-345 批 · L2-010 三端核查命中）：**我方名单集合变化 = 新局证据**
            //（同局队伍组成不变；换队只发生在局间）。0x3bc 漏采时（VPN 晚挂/切网，
            // `begin_new_game_epoch` 不触发），下方「总条数多者胜」会让新局部分名单
            //（敌方常仅揭示 1 只 = 1+6）压不过上一局整份（6+6）⇒ `poll_lineup_whitelist`
            // 整局供应**上一局**名单（敌方面板串局）。桌面 `store_seed_cache` 同款缺陷
            // 同日已修（65c1bba2d）；本处为 FFI/Android 对应物。已登记假设同桌面：
            // 0x1316 同局重发同内容，不存在「局中我方名单单名变化」帧。
            let my_changed = {
                let a: std::collections::BTreeSet<&str> =
                    prev.my_pets.iter().map(|s| s.as_str()).collect();
                let b: std::collections::BTreeSet<&str> =
                    candidate.my_pets.iter().map(|s| s.as_str()).collect();
                a != b
            };
            let prev_total = prev.my_pets.len() + prev.enemy_pets.len();
            let cand_total = candidate.my_pets.len() + candidate.enemy_pets.len();
            if my_changed || cand_total > prev_total ||
                (cand_total == prev_total && candidate.t_wall_usec >= prev.t_wall_usec)
            {
                // 对手资料 0x3bc 与 0x1316 都可给（前者 f1.f2.f3，后者 f6.6.1.2）：
                // 换名单时不得把已得的对手信息丢掉（ADR-476 更正「0x1316 恒空」旧注释）。
                let prev_nickname = prev.opponent_nickname.clone();
                let prev_role_id = prev.opponent_role_id;
                let mut merged = candidate;
                if merged.opponent_nickname.is_none() {
                    merged.opponent_nickname = prev_nickname;
                }
                if merged.opponent_role_id.is_none() {
                    merged.opponent_role_id = prev_role_id;
                }
                *prev = merged;
            }
        }
    }
}

/// 方向判定（同构 `tools/protocol/__main__.py::_direction_of`）。
/// 锚 IP 显式给定；两侧都不匹配 ⇒ `Unknown`（由调用方决定如何处理，本层不猜）。
fn direction_of(
    key: &protocol_wire::FlowKey,
    local_ip: std::net::IpAddr,
    local_ipv6: Option<std::net::IpAddr>,
) -> protocol_wire::Direction {
    let is_local = |addr: &std::net::IpAddr| {
        *addr == local_ip || local_ipv6.is_some_and(|anchor| *addr == anchor)
    };
    if is_local(&key.src) {
        protocol_wire::Direction::C2s
    } else if is_local(&key.dst) {
        protocol_wire::Direction::S2c
    } else {
        protocol_wire::Direction::Unknown
    }
}

/// 自取流采集器：按批喂入裸 IP 包，按批取回会话事件（`SessionEvent` JSON）。
#[derive(uniffi::Object)]
pub struct FfiFlowCollector {
    inner: Mutex<FlowCollectorState>,
}

#[uniffi::export]
impl FfiFlowCollector {
    /// 构造采集器。
    ///
    /// `local_ip` = 本机锚 IP 的 4 个裸字节（如 `192.168.1.7` → `[192,168,1,7]`）；
    /// 长度不为 4 即 `Err`（**不猜测、不兜底**）。
    /// 三个归档开关独立，语义同 `protocol_wire::collect_session_events`（默认建议全关）。
    #[uniffi::constructor]
    pub fn new(
        local_ip: Vec<u8>,
        keep_tail_bytes: bool,
        keep_frame_headers: bool,
        keep_unmodeled_wire: bool,
    ) -> Result<Self, FfiFlowError> {
        if local_ip.len() != 4 {
            return Err(FfiFlowError::Message(format!(
                "本机锚 IP 必须是 4 字节，收到 {} 字节",
                local_ip.len()
            )));
        }
        let anchor = std::net::IpAddr::V4(std::net::Ipv4Addr::new(
            local_ip[0],
            local_ip[1],
            local_ip[2],
            local_ip[3],
        ));
        Ok(Self {
            inner: Mutex::new(FlowCollectorState {
                local_ip: anchor,
                local_ipv6: None,
                key: None,
                flow_keys: std::collections::HashMap::new(),
                key_packets: 0,
                key_events: 0,
                key_resets: 0,
                rank_responses: 0,
                frames_total: 0,
                flows_map: std::collections::HashMap::new(),
                flow_order: Vec::new(),
                flow_index: std::collections::HashMap::new(),
                flow_scan_cursor: std::collections::HashMap::new(),
                flow_bytes: std::collections::HashMap::new(),
                pending_key_packets: Vec::new(),
                pending_dropped_total: 0,
                replay: protocol_wire::battle_replay::Recorder::with_default_capacity(),
                replay_archive: None,
                segments_total: 0,
                stat_ipv4: 0,
                stat_ipv6: 0,
                stat_other_link: 0,
                stat_ip_fragments: 0,
                stat_non_tcp: 0,
                stat_tcp_frames: 0,
                stat_tcp_with_payload: 0,
                stat_parse_errors: 0,
                be21_scanned_bytes: 0,
                be21_packets_total: 0,
                be21_resync_total: 0,
                be21_header_rejects_total: 0,
                emitted: 0,
                events: Vec::new(),
                poll_cursor: 0,
                latest_lineup: None,
                battle_players: None,
                actions: Vec::new(),
                round_current: Vec::new(),
                round_history: Vec::new(),
                action_keys: std::collections::HashSet::new(),
                roster: Vec::new(),
                battle_init_slots: None,
                skill_pools: Vec::new(),
                wild_units: Vec::new(),
                active_blood: [None, None],
                wild_prev: Vec::new(),
                live_hp: std::collections::HashMap::new(),
                live_energy: std::collections::HashMap::new(),
                live_level: std::collections::HashMap::new(),
                side_calibration: SideCalibration::default(),
                game_epoch: 0,
                starter_last_sig: None,
                starter_last_at_usec: None,
                starter_first_usec: None,
                battle_first_usec: None,
                settle_usec: None,
                settle_records: Vec::new(),
                active_slots: [None, None],
                roster_frames: 0,
                roster_last_len: 0,
                my_declared_skills: Vec::new(),
                pending_perform: Vec::new(),
                last_switch: [(None, None, 0); 2],
                last_faint: [(None, None, 0); 2],
                last_cast_cluster: [None, None],
                skill_name_corrections: std::collections::BTreeMap::new(),
                skill_name_evidence: std::collections::BTreeMap::new(),
                global_skill_names: std::collections::BTreeMap::new(),
                correction_store_path: None,
                magic_seen: std::collections::HashSet::new(),
                cluster_mine: std::collections::HashMap::new(),
                identity_rule: String::new(),
                round_asm: protocol_wire::round_assembly::RoundAssembler::new(),
                capture_health: {
                    // 采集器构造 = 采集会话开始（平台起采即建本对象）；起采前的
                    // 「未在采」由平台不建本对象表达，不在此处再引入一个未用状态。
                    let mut h = protocol_wire::capture_health::CaptureHealth::new();
                    h.set_started(true, now_usec());
                    h
                },
                last_turn_hint: None,
                round_last_hint_event: None,
                round_machine_run_usec: None,
                last_ingest_ms: 0,
                last_batch_action_count: 0,
                last_batch_action_span_ms: 0,
                last_batch_window_splits: 0,
                active_effects: std::collections::HashMap::new(),
                buff_ledger: protocol_wire::buff_state::BuffLedger::new(),
                damage_ledger: protocol_wire::damage_ledger::DamageLedger::new(),
                cap_turn_frames: 0,
                cap_perform_frames: 0,
                cap_settle_seen: false,
                cap_supply_present: false,
                creature_my: Vec::new(),
                creature_enemy: Vec::new(),
                creature_lineup_json: String::new(),
                creature_round_json: String::new(),
                resonance_json: None,
                resonance_ops: Vec::new(),
                decrypt_fail: 0,
                keep_tail_bytes,
                keep_frame_headers,
                keep_unmodeled_wire,
                pet_box: protocol_wire::PetBoxAccumulator::new(),
                pet_box_last_usec: None,
            }),
        })
    }

    /// 设置本机 IPv6 方向锚（VPN TUN 的 IPv6 地址 16 个裸字节）。
    ///
    /// IPv4 锚由 [`Self::new`] 给定；双栈场景须再调用本方法，否则 IPv6 流方向恒为
    /// `Unknown`（被跳过并计数，不猜方向）。传空数组 = 清除 IPv6 锚。
    pub fn set_local_ipv6(&self, local_ipv6: Vec<u8>) -> Result<(), FfiFlowError> {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if local_ipv6.is_empty() {
            state.local_ipv6 = None;
            return Ok(());
        }
        if local_ipv6.len() != 16 {
            return Err(FfiFlowError::Message(format!(
                "本机 IPv6 锚必须是 16 字节，收到 {} 字节",
                local_ipv6.len()
            )));
        }
        let mut anchor = [0u8; 16];
        anchor.copy_from_slice(&local_ipv6);
        state.local_ipv6 = Some(std::net::IpAddr::V6(std::net::Ipv6Addr::from(anchor)));
        Ok(())
    }

    /// 显式设置会话密钥（解析口径同 `protocol_wire::parse_key`：32 位 hex 或 16 字节 ASCII）。
    pub fn set_session_key(&self, key_text: String) -> Result<(), FfiFlowError> {
        let key = protocol_wire::parse_key(&key_text)
            .map_err(|e| FfiFlowError::Message(format!("会话密钥解析失败：{e}")))?;
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.key = Some(key);
        Ok(())
    }

    /// 设置/清除本机账号 `player_id`（**跨局持久身份锚**；`0` = 清除）。
    ///
    /// 与 Windows `localStorage['loyshowdown_desktop_assistant.myPlayerId']` 同义：
    /// player_id 是账号级稳定值，不是本局簇号语义——整局 `0x132c` 缺席时，它 + `0x131a`
    /// 技能池的 `(簇, player_id)` 就足以定段基（哪个玩家的簇落在哪一段），不必回落到
    /// 写死 `<400=我方`（后手局整排翻转的根因）。持久化在后端（Kotlin SharedPreferences /
    /// 桌面 localStorage），Rust 侧只做消费者，不写盘（L1-013）。
    pub fn protocol_set_my_identity(&self, player_id: u64) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if player_id == 0 {
            state.side_calibration.my_player_id = None;
            if state.identity_rule == "persisted" {
                state.identity_rule.clear();
            }
        } else {
            state.side_calibration.my_player_id = Some(player_id);
            if state.identity_rule.is_empty() {
                state.identity_rule = "persisted".to_string();
            }
        }
    }

    /// 喂入一批裸 IP 包，返回**本批新增**的会话事件（JSON）。
    ///
    /// 出参 JSON：
    /// - `events`：新增 `SessionEvent` 数组（字段与 `tools/protocol/schemas/session.schema.json`
    ///   同名同义，L1-012）；
    /// - `batch`：计数（本批帧数 / 累计帧数 / 流数 / 事件总数 / 本批新增 / 方向未定帧数 / 密钥是否就绪）；
    /// - `scan`：L2 传输级逐帧扫描统计；`be21`：L3 协议级切分统计（含假头与头校验失败数，
    ///   口径同 PC `be21.py`，ADR-040 §4.2）。
    /// ADR-295：精灵盒子快照 JSON（账号级；Android 端单点出口）。
    pub fn protocol_pet_box_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        let captured_at = guard
            .pet_box_last_usec
            .and_then(|usec| {
                chrono::DateTime::from_timestamp((usec / 1_000_000) as i64, 0)
                    .map(|dt| dt.to_rfc3339())
            })
            .unwrap_or_default();
        guard
            .pet_box
            .finalize(&protocol_wire::SnapshotMeta {
                captured_at,
                platform: "android".to_string(),
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                parser_rev: protocol_wire::CRATE_VERSION.to_string(),
            })
            .to_string()
    }

    /// ADR-295：清空精灵盒子累积器（不影响对局域状态）。
    pub fn protocol_pet_box_reset(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        guard.pet_box.clear();
        guard.pet_box_last_usec = None;
    }

    /// ADR-288 §八 / B44：**PVE 野怪卡快照**（Android 端单点出口）。
    ///
    /// 与桌面 `capture_wild_snapshot` 同契约（`wild_units_payload_json`）：
    /// `{"current":[...],"previous":[...]}`，空数组 = 本局没有野怪（PVP）或尚未采到。
    ///
    /// 数据源 = `0x131a` 数据提取区的 `extract_wild_units`（与桌面同一函数）；
    /// 新局边界清空，普通无野怪帧不清空（粘性）。**这里不做开关判断**——开关属
    /// 产品设置，由平台侧决定是否调用/渲染（Rust 只出事实）。
    pub fn protocol_wild_units_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        protocol_wire::wild_encounter::wild_units_payload_json(&guard.wild_units, &guard.wild_prev)
    }

    /// 双方**当前出战精灵**的血脉系别（`0x131a` creature `f47` → 元素英文名；ADR-313 P1）。
    ///
    /// 返回 `{"my":"fire"|null,"enemy":"ice"|null}`；`null` = 本局尚未观测（不猜）。
    /// ⚠ **可观测 ≠ 可呈现**（ADR-313 D5）：`enemy` 只允许进统计/语料与排除判定，
    /// **禁止**写入任何呈现字段。
    pub fn protocol_active_blood_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        serde_json::json!({
            "my": guard.active_blood[0],
            "enemy": guard.active_blood[1],
        })
        .to_string()
    }

    /// 密钥与 pending 诊断（2026-11-28）。
    ///
    /// 真机「进对局无面板」排查到采集侧的最后盲区：协议解不出战斗帧，是「没拿到会话密钥
    /// （0x1002 握手错过）」还是「解出了但类型不匹配」。此前 key_ready 只在 ingest_batch
    /// 的返回信封里，Kotlin 拿不到。本方法暴露三项：key_ready / pending_key_packets /
    /// pending_dropped_total。
    pub fn key_diag_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::json!({
            "key_ready": guard.key.is_some(),
            "pending_key_packets": guard.pending_key_packets.len(),
            "pending_dropped_total": guard.pending_dropped_total,
        })
        .to_string()
    }

    /// ADR-423 D1：伤害账 JSON（`DamageLedger::to_json` = `{total,rows,latest}`）。
    pub fn damage_ledger_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.damage_ledger.to_json()
    }

    /// ADR-423 D2：能力矩阵 JSON（`CapabilityMatrix::to_json`）。
    pub fn capability_json(&self) -> String {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let facts = protocol_wire::capability::CapabilityFacts {
            battle_conf_id: None,
            spectate: false,
            key_ready: guard.key.is_some(),
            supply_present: guard.cap_supply_present,
            wild_present: false,
            turn_frames: guard.cap_turn_frames,
            perform_frames: guard.cap_perform_frames,
            settle_seen: guard.cap_settle_seen,
            elapsed_ms: guard.battle_first_usec.map(|t| {
                (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_micros() as u64)
                    .saturating_sub(t)
                    / 1000
            }),
            since_last_turn_ms: None,
        };
        let matrix = protocol_wire::capability::evaluate(&facts);
        matrix.to_json(&facts)
    }

    pub fn ingest_batch(&self, frames: Vec<FfiWireFrame>) -> Result<String, FfiFlowError> {
        let ingest_started = std::time::Instant::now();
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // 解引用出 &mut FlowCollectorState：字段级拆分借用（flows_map 只读 × 游标/计数
        // 可变）需要直接字段访问，经 MutexGuard 的 Deref 会整体借用。
        let state = &mut *guard;
        let frames_in = frames.len();
        state.frames_total += frames_in;
        // **ADR-306 W1**：通道健康喂送——帧在流 ⇒ 采集在采 + 原始帧心跳。
        // 判定全在 `protocol_wire::capture_health`（唯一实现），此处只喂事实。
        let ingest_now_usec = now_usec();
        state.capture_health.set_started(true, ingest_now_usec);
        state.capture_health.on_wire_frames(frames_in as u64, ingest_now_usec);

        // ── 增量采集（Windows pipeline P:295-330 同构；2026-10-24 根治「越用越慢」）──
        // 旧实现每批全量 scan_frames+reassemble 全部累积帧（O(会话总字节)）⇒ 对局越久
        // 每批越慢、消费越落越后（0x3bc 迟到 / 战斗面板 4~5 回合才出的根因）。
        // 新：只解析本批新帧 → 持久重组器增量收段 → 每流每 run 只扫「游标之后的后缀」；
        // 密钥未就绪的包进有界 pending（Windows pending_key_frames 同构），就绪后先冲。
        let batch: Vec<protocol_wire::RawFrame> = frames
            .into_iter()
            .map(|frame| protocol_wire::RawFrame {
                ts_usec: frame.ts_usec,
                data: frame.data,
            })
            .collect();
        // L2/L3/L4 解析（仅本批；O(批大小)）
        let (segments, scan) = protocol_wire::scan_frames(&batch, protocol_wire::DLT_RAW);
        state.segments_total += segments.len();
        state.stat_ipv4 += scan.ipv4 as usize;
        state.stat_ipv6 += scan.ipv6 as usize;
        state.stat_other_link += scan.other_link as usize;
        state.stat_ip_fragments += scan.ip_fragments as usize;
        state.stat_non_tcp += scan.non_tcp as usize;
        state.stat_tcp_frames += scan.tcp_frames as usize;
        state.stat_tcp_with_payload += scan.tcp_with_payload as usize;
        state.stat_parse_errors += scan.parse_errors as usize;

        // 持久重组器增量收段；记录本批有新数据的流（touched，按 flow_index 升序处理）
        let mut touched: Vec<usize> = Vec::new();
        let mut touched_seen: std::collections::HashSet<usize> = std::collections::HashSet::new();
        for seg in &segments {
            let key = seg.key();
            let idx = match state.flow_index.get(&key) {
                Some(&i) => i,
                None => {
                    let i = state.flow_order.len();
                    state.flow_order.push(key);
                    state.flow_index.insert(key, i);
                    state
                        .flows_map
                        .insert(key, protocol_wire::flows::FlowReassembler::new(key));
                    state.flow_scan_cursor.insert(key, Vec::new());
                    state.flow_bytes.insert(key, 0);
                    i
                }
            };
            let order_key = state.flow_order[idx].clone();
            state
                .flows_map
                .get_mut(&order_key)
                .expect("flow_order/flows_map 同建")
                .add(seg);
            if let Some(bytes) = state.flow_bytes.get_mut(&order_key) {
                *bytes += seg.payload.len() as u64;
            }
            if touched_seen.insert(idx) {
                touched.push(idx);
            }
        }

        // 在线流缺口超时重同步（与 Windows pipeline 同口径，常量单点）：通道丢帧造成永久
        // 缺口时 pending 永滞留 ⇒ 超时另起 run 续扫（不跨缺口拼接；BE21 自带 magic 重同步）。
        for &idx in &touched {
            let key = state.flow_order[idx].clone();
            let gaps = match state.flows_map.get_mut(&key) {
                Some(reas) => {
                    let now_ts = reas.last_ts_usec;
                    reas.resync_stale_gaps(
                        now_ts,
                        protocol_wire::flows::ONLINE_GAP_RESYNC_WAIT_USEC,
                    )
                }
                None => 0,
            };
            if gaps > 0 {
                eprintln!(
                    "[ffi-flow] 流缺口重同步 flow={:?} 新缺口={}（pending 超 {}us 未补齐 ⇒ 另起 run 续扫）",
                    key,
                    gaps,
                    protocol_wire::flows::ONLINE_GAP_RESYNC_WAIT_USEC
                );
            }
        }

        // BE21 切分：逐 touched 流快照 → 只扫每 run 游标后的未消费后缀（不完整尾部留原地）
        let mut arena: Vec<PreparedPacket> = Vec::new();
        // 本批最新帧钟（回合机节奏门控的时钟；队列处理时顺带取 max）
        let mut batch_clock_usec: Option<u64> = None;
        for &idx in &touched {
            let key = state.flow_order[idx].clone();
            // 字段级拆分借用：flows_map 只读（快照）+ flow_scan_cursor 可变（游标推进）+
            // 四个累计标量可变（计数）——互不相交字段，直接分借成立。
            let flows_map = &state.flows_map;
            let flow_scan_cursor = &mut state.flow_scan_cursor;
            let (st_bytes, st_pkts, st_resync, st_rejects) = (
                &mut state.be21_scanned_bytes,
                &mut state.be21_packets_total,
                &mut state.be21_resync_total,
                &mut state.be21_header_rejects_total,
            );
            let Some(reas) = flows_map.get(&key) else { continue };
            let snapshot = reas.snapshot();
            let Some(cursors) = flow_scan_cursor.get_mut(&key) else { continue };
            for (run_index, run) in snapshot.runs.iter().enumerate() {
                let cursor = cursors.get(run_index).copied().unwrap_or(0);
                if run.data.len() <= cursor {
                    continue; // 该 run 无新字节
                }
                let suffix_start = cursor;
                let (packets, stats) = protocol_wire::be21::scan_run(
                    &run.data[suffix_start..],
                    0,
                    run_index,
                );
                *st_bytes += stats.scanned_bytes;
                *st_pkts += stats.packets;
                *st_resync += stats.resync_events;
                *st_rejects += stats.header_rejects;
                let advance = suffix_start + stats.stopped_at;
                if run_index < cursors.len() {
                    cursors[run_index] = advance;
                } else {
                    debug_assert_eq!(run_index, cursors.len());
                    cursors.push(advance);
                }
                for mut packet in packets {
                    // 切片相对偏移 → run 内绝对偏移（Windows `abs_offset` 同口径）
                    let abs = suffix_start + packet.stream_offset;
                    packet.stream_offset = abs;
                    let ts_usec = run.ts_at(abs);
                    arena.push(PreparedPacket {
                        flow_index: idx,
                        direction: protocol_wire::Direction::Unknown,
                        packet,
                        clock: FixedClock(ts_usec),
                    });
                }
            }
        }

        // 密钥时序：先冲历史 pending（更早），再处理本批；仍无钥的回有界 pending（丢最旧计数）。
        let mut queue: Vec<PreparedPacket> = std::mem::take(&mut state.pending_key_packets);
        queue.extend(arena);
        let mut processed: Vec<PreparedPacket> = Vec::new();
        let mut requeue: Vec<PreparedPacket> = Vec::new();
        let mut direction_undetermined = 0usize;
        for mut entry in queue {
            // **按流分键**：任何流上出现 0x1002 都记下「本流的密钥」（首见为准，不覆盖）。
            // 与下面的全局采纳互相独立——全局键只用于兜底，不再挤掉第二条连接的键。
            if let Some(raw) = protocol_wire::session_key(&entry.packet) {
                if let Ok(candidate) = <[u8; 16]>::try_from(raw) {
                    state.flow_keys.entry(entry.flow_index).or_insert(candidate);
                }
            }
            if state.key.is_none() {
                // 首见 ACK 密钥即采纳；长度不符则不采纳（不猜）
                let adopted: Option<[u8; 16]> = protocol_wire::session_key(&entry.packet)
                    .and_then(|raw| raw.try_into().ok());
                if adopted.is_some() {
                    state.key = adopted;
                    state.key_packets = 0;
                    state.key_events = 0;
                    eprintln!("[capture] 会话密钥已采纳（首见 0x1002）");
                }
            } else if state.key_events == 0 {
                // 零事件看门狗 (a)：密钥已设但**至今解不出任何事件**，此时若又见到一条
                // 不同的 0x1002，说明先前那条是错的/过期的（例如采到上一连接的握手），
                // 改采新值。旧实现没有这条 ⇒ 一次采错 = 整局零事件且无自救。
                if let Some(raw) = protocol_wire::session_key(&entry.packet) {
                    if let Ok(candidate) = <[u8; 16]>::try_from(raw) {
                        if Some(candidate) != state.key {
                            state.key = Some(candidate);
                            state.key_packets = 0;
                            state.key_events = 0;
                            state.key_resets += 1;
                            eprintln!("[capture] 零事件看门狗：检测到新 0x1002，重新采纳密钥");
                        }
                    }
                }
            }
            if state.key.is_none() {
                requeue.push(entry);
                continue;
            }
            state.key_packets += 1;
            let direction = direction_of(
                &state.flow_order[entry.flow_index],
                state.local_ip,
                state.local_ipv6,
            );
            if direction == protocol_wire::Direction::Unknown {
                // 方向未定 ⇒ 如实计数后跳过（不猜方向，也不因此丢弃其余帧）
                direction_undetermined += 1;
                continue;
            }
            entry.direction = direction;
            if let Some(ts) = entry.clock.0 {
                batch_clock_usec = Some(batch_clock_usec.map_or(ts, |prev: u64| prev.max(ts)));
            }
            processed.push(entry);
        }
        // 零事件看门狗 (b)：密钥在、包在涨、事件恒 0 ⇒ 判定该密钥不可用，清空等新握手。
        // 阈值 5000 包：正常对局每批几十~几百包，5000 足够覆盖"确实没数据"的偶发情况，
        // 又能在采错密钥时于几秒内自愈（旧实现是整局报废）。
        if state.key.is_some() && state.key_events == 0 && state.key_packets >= 5000 {
            state.key = None;
            // 按流分键一并清空：否则旧键仍会命中过期连接，把「重新握手」挡在门外
            state.flow_keys.clear();
            state.key_packets = 0;
            state.key_resets += 1;
            eprintln!("[capture] 零事件看门狗：累计 5000 包仍零事件，清空密钥等待重新握手");
        }

        const MAX_PENDING_PACKETS: usize = 4096;
        if requeue.len() > MAX_PENDING_PACKETS {
            let drop_n = requeue.len() - MAX_PENDING_PACKETS;
            requeue.drain(0..drop_n);
            state.pending_dropped_total += drop_n;
        }
        state.pending_key_packets = requeue;

        let key_ready = state.key.is_some();
        let session_frames: Vec<protocol_wire::SessionFrame<'_>> = processed
            .iter()
            .map(|entry| protocol_wire::SessionFrame {
                flow_index: entry.flow_index,
                direction: entry.direction,
                packet: &entry.packet,
                clock: &entry.clock,
            })
            .collect();


        // ADR-295：精灵盒子形状扫描（账号级数据；**不随对局边界清空**）。
        // 判断在 core 内完成（解密/定界复用同一套原语），这里只做投喂与时间戳记账。
        if let Some(key) = state.key {
            let (scan, ts) = protocol_wire::pet_box::scan_pet_box_frames(&session_frames, &key);
            if !scan.is_empty() && state.pet_box.apply_scan(scan) {
                state.pet_box_last_usec = ts.or(state.pet_box_last_usec);
            }
        }
        // ---- 增量产出会话事件（只处理本批新帧；seq 在写回时按全局基准续编）----
        // 借用纪律：本段已持有 `state.frames` 的不可变借用链
        // （`segments` → `flows` → `session_frames`），故一律先落**局部量**，
        // 待下方借用全部结束后再统一写回 `state`（避免与 `state` 的可变借用重叠）。
        let mut new_events: Vec<protocol_wire::SessionEvent> = Vec::new();
        if let Some(key) = state.key {
            let table = protocol_wire::LayoutTable::default();
            let kinds: std::collections::HashMap<(protocol_wire::Direction, u16), String> =
                std::collections::HashMap::new();
            new_events = protocol_wire::collect_session_events(
                &session_frames,
                &key,
                &table,
                &kinds,
                state.keep_tail_bytes,
                state.keep_frame_headers,
                state.keep_unmodeled_wire,
            )
            .map_err(|e| FfiFlowError::Message(format!("会话事件产出失败：{e}")))?;
        }

        // ---- 抽取最新一帧 `0x1316`（只留最新，禁累积；`latest_lineup` 覆盖式写入）----
        // 口径与 `tools/protocol_verify` 逐行同源（帧体 `inspect_body` → TGCP 定界 →
        // `trailer_ok` 裁剪 proto 区 → `extract_lineup_snapshot`）；
        // 抽取步**只读** `flows` / `session_frames`，结果落局部量。
        let mut latest_lineup: Option<LatestLineup> = None;
        let mut decrypt_fail: usize = 0;
        // ADR-181 P1：协议动作行（0x130b/0x1322）与最近回合（0x131a）。
        // 借用纪律同名单：本段只读 `flows`/`session_frames`，结果落局部量，借用结束后写回 state。
        let mut new_actions: Vec<ProtocolActionRecord> = Vec::new();
        let mut new_action_keys: Vec<String> = Vec::new();
        // **未定侧动作的延迟队列**（Windows `pendingPerformRows` 同口径，ADR-187 G8）：
        // 施放/换人/阵亡在写入时侧别未知 ⇒ **先不入回合机、不入桶**，下一批身份到齐后重试。
        // 旧实现直接成行：侧别空 ⇒ `note_action(Unknown)` 不置 acted_* ⇒ 回合永不收束 ⇒
        // 整局动作全挤在「本回合」里（用户 2026-10-25「大量动作混在同一回合」的机制）。
        let mut resolved_pending: Vec<(ProtocolActionRecord, bool, bool)> = Vec::new();
        let mut deferred_events: Vec<(
            ProtocolActionRecord,
            protocol_wire::round_assembly::RoundSide,
            bool,
            bool,
        )> = Vec::new();
        {
            let mut kept: Vec<(ProtocolActionRecord, bool, bool)> =
                Vec::with_capacity(state.pending_perform.len());
            for (record, counts, counter) in std::mem::take(&mut state.pending_perform) {
                let (side, slot) = match record.kind.as_str() {
                    "death" => resolve_actor_side(
                        record.target_cluster,
                        &state.roster,
                        state.side_calibration,
                        &state.cluster_mine,
                    ),
                    "switch" => resolve_actor_side(
                        record.from_cluster,
                        &state.roster,
                        state.side_calibration,
                        &state.cluster_mine,
                    ),
                    _ => resolve_actor_side(
                        record.actor_cluster,
                        &state.roster,
                        state.side_calibration,
                        &state.cluster_mine,
                    ),
                };
                if side.is_empty() {
                    kept.push((record, counts, counter));
                } else {
                    let mut record = record;
                    record.direction = side_to_direction(&side).to_string();
                    if let Some(slot) = slot {
                        record.slot = Some(slot);
                    }
                    resolved_pending.push((record, counts, counter));
                }
            }
            state.pending_perform = kept;
        }
        for (record, counts, counter) in resolved_pending {
            // ADR-218 D5.1：侧别映射单源（`side_of_token` 同时接受 c2s/s2c 与 my/enemy）。
            let side = protocol_wire::round_assembly::side_of_token(&record.direction);
            // 身份晚到后补记施放者账本（观察派生换人的基准）：重试行按原时间序插入，
            // 若不补记，新宠随后的施放会把「已换人」再派生一次（重复换人行）。
            if let Some(idx) = side_idx(match record.direction.as_str() {
                "c2s" => "my",
                "s2c" => "enemy",
                _ => "",
            }) {
                match record.kind.as_str() {
                    "cast" if record.special.as_deref() != Some("trait") => {
                        if let Some(actor) = record.actor_cluster {
                            state.last_cast_cluster[idx] = Some(actor);
                        }
                    }
                    "switch" => {
                        if let Some(to) = record.to_cluster {
                            state.last_cast_cluster[idx] = Some(to);
                        }
                    }
                    _ => {}
                }
            }
            // 延迟队列的重试结果统一放进 `deferred_events`，等 `round_events` 声明后再合并
            // （声明位置在后；Rust 无前向引用）。
            deferred_events.push((record, side, counts, counter));
        }
        let mut latest_turn: Option<u32> = None;
        // 协议身份层：最新 0x132c 名单（借用结束后写回）
        let mut new_roster: Option<Vec<RosterEntryRecord>> = None;
        // 协议技能池：最新 0x131a 双方真实携带技能（借用结束后写回）
        let mut new_skill_pools: Option<Vec<SkillPoolRecord>> = None;
        // 实时 HP 真值更新（et=4 hp_after；借用结束后写回）
        let mut hp_updates: Vec<(u64, u64)> = Vec::new();
        // 实时能量真值更新（同步块 energy_after；借用结束后写回）
        let mut energy_updates: Vec<(u64, u64)> = Vec::new();
        // 侧别校准更新（技能池 player_id × roster side；借用结束后写回）
        let mut calibration_update: Option<SideCalibration> = None;
        // ── ADR-183 批1：对局边界事实（借用结束后写回 state）──
        // 新局边界（0x3bc 内容+时间判据命中）：本批内该帧**之前**累积的数据属于上一局，
        // 整份丢弃（跨批的旧局数据在写回段统一清空）。
        let mut new_game_boundary = false;
        // 本批内 0x3bc 去重锚（同批多帧依序比较；无则沿用 state）
        let mut pending_starter_sig: Option<String> = state.starter_last_sig.clone();
        let mut pending_starter_at_usec: Option<u64> = state.starter_last_at_usec;
        // 本局首个 0x3bc / 战斗帧 / 结算帧的墙钟（仅在 state 尚无值或越过边界后落值）
        let mut starter_first_update: Option<u64> = None;
        let mut battle_first_update: Option<u64> = None;
        let mut settle_update: Option<u64> = None;
        // 本批结算名单（**不随边界丢弃**：它属于刚结束的那一局，写回段进有界队列）
        let mut new_settle_records: Vec<SettleRecord> = Vec::new();
        // 本批出战位真值更新（0x131a on_field → roster 槽位；ADR-183 批5）
        let mut active_slot_update: Option<[Option<u64>; 2]> = None;
        // ADR-313 P1：本帧出战血脉（`f47`）——与 active_slot_update 同一条写回通道。
        let mut active_blood_update: [Option<&'static str>; 2] = [None, None];
        // 回合状态机输入（ADR-094，与 Windows `round_assembly_*` 同口径）：
        // 回合事件流（**有序**，Windows feed:5748-5757 同构）：hint 变化点先切回合、
        // 其后动作落新桶——旧实现把一整批压成「开头一次 boundary」，批内
        // 「上回合末动作 → 新 hint → 新回合动作」的交错被打乱 ⇒ 回合归属差一拍。
        // `row` = new_actions 下标（note 时盖「进行中回合号 = round_no+1」，收束后正好对齐）。
        enum RoundEvent {
            Hint(u32),
            Action {
                side: protocol_wire::round_assembly::RoundSide,
                counts_as_action: bool,
                counter: bool,
                row: usize,
            },
        }
        let mut round_events: Vec<RoundEvent> = Vec::new();
        // 延迟队列重试成功的事件先入流（保持它们在时间上早于本批新事件）。
        for (record, side, counts, counter) in std::mem::take(&mut deferred_events) {
            round_events.push(RoundEvent::Action {
                side,
                counts_as_action: counts,
                counter,
                row: new_actions.len(),
            });
            new_actions.push(record);
        }
        let mut round_final_hint: Option<u32> = None;
        // creature 形态级名单更新（Windows P:810-828 / P:921-926 同口径：
        // 0x1316 全量替换；0x131a 的 enemy 完整列表与 my_on_field **各自非空才替换**）
        let mut creature_my_update: Option<Vec<CreatureSlot>> = None;
        let mut creature_enemy_update: Option<Vec<CreatureSlot>> = None;
        // ADR-405 D6：本批 creature 全量 JSON（Android JSON 读面；帧末写回最近一帧）。
        let mut creature_lineup_json_update: Option<String> = None;
        let mut creature_round_json_update: Option<String> = None;
        // ADR-405 D6：本批 0x132c 共鸣魔法原文（f35；帧末写回）。
        let mut resonance_json_update: Option<String> = None;
        // ADR-405 D6：本批 0x130c 共鸣使用动作（帧末去重合并）。
        let mut resonance_ops_update: Vec<protocol_wire::resonance::ResonanceOp> = Vec::new();
        // ADR-338：本批协议等级真值（entity_id → state.f91 当前有效等级；帧末写回）。
        let mut live_level_updates: Vec<(u64, u64)> = Vec::new();
        // 效果账增量（et=2 ADD/CHANGE/REMOVE；写回段按序应用）
        let mut effect_adds: Vec<(u64, u64)> = Vec::new();
        let mut effect_removals: Vec<(u64, u64)> = Vec::new();
        // ADR-198：本批 buff 快照（`battle_inside_pet_info.buffs` / 特性行）。
        // **帧末统一应用**（在 buff_change 增量之后）——快照是帧末状态，必须最后覆盖。
        let mut buff_snapshots: Vec<protocol_wire::buff_state::PetBuffSnapshot> = Vec::new();
        // ADR-199：本批天气初始化（0x1316 f13/f19；变化帧走 perform f29）。
        let mut buff_weather: Option<protocol_wire::buff_state::WeatherState> = None;
        // 本批 0x132c 诊断（帧数 / 最近条目数）
        let mut roster_frames_seen: u64 = 0;
        let mut roster_last_len_seen: usize = 0;
        /// 本批身份是否由**名字交集**推断（决定能否把 player_id 落账持久化）。
        let mut roster_identity_by_name = false;
        if let Some(global_key) = state.key {
            for frame in &session_frames {
                let packet = frame.packet;
                if packet.cmd != protocol_wire::be21::CMD_DATA {
                    continue;
                }
                // **多连接分键**（2026-11-20）：游戏常同时开两条 8195 长连接，各自
                // `0x1002` 一把不同密钥。旧实现全局单钥 ⇒ 另一半连接整段解成乱码
                // （实测羁绊排行采集：623 帧正常 / 573 帧乱码，排行榜响应就在坏的那半）。
                // 口径：本流若已采到自己的 0x1002 就用本流的键，否则回落全局键。
                let key = state
                    .flow_keys
                    .get(&frame.flow_index)
                    .copied()
                    .unwrap_or(global_key);
                let skeleton = match protocol_wire::inspect_body(&packet.body, &key) {
                    Ok(Some(skeleton)) => skeleton,
                    // 长度不符 ⇒ 结构层判定「非密文」：计数上报，不当错误
                    // （口径同 `protocol_verify::undecryptable` / `SkeletonTally.shape_rejected`）。
                    Ok(None) => {
                        // ADR-308 D7：解不开也是「协议来了」的事实——进语料，
                        // 否则闸 1 会把「解不开」误判成「协议没来」。
                        state.replay.push_undecodable(
                            frame
                                .clock
                                .ts_at(packet.run_index, packet.stream_offset)
                                .unwrap_or(ingest_now_usec),
                            frame.direction,
                            protocol_wire::battle_replay::Decrypt::ShapeRejected,
                        );
                        decrypt_fail += 1;
                        continue;
                    }
                    Err(e) => {
                        return Err(FfiFlowError::Message(format!("帧体解密调用失败：{e}")));
                    }
                };
                let (header, raw_payload) =
                    protocol_wire::parse_tgcp_header(&skeleton.plaintext, frame.direction);
                // ADR-308 D7：语料层 B 录制（解密后的明文 + 方向 + 到达时刻）。
                // 放在 `is_parsed` 判定**之前**：头解析失败也是必须被记录的事实。
                state.replay.push_msg_ex(
                    frame
                        .clock
                        .ts_at(packet.run_index, packet.stream_offset)
                        .unwrap_or(ingest_now_usec),
                    frame.direction,
                    header.msg_type,
                    &skeleton.plaintext,
                    // 采集时的尾部判定：回放要按同一口径裁 proto 区（ADR-308 S2）。
                    Some(skeleton.trailer_ok),
                );
                if !header.is_parsed() {
                    continue;
                }
                // **ADR-306 W1**：解出的消息号喂给通道健康（对战族判定在 Rust 单点）。
                if let Some(mt) = header.msg_type {
                    state.capture_health.on_protocol_message(mt, ingest_now_usec);
                    // 开发者模式「排行采集」事件驱动节拍用：`0x0492`=排行榜列表响应。
                    // **单调累计、不随语料 drain 复位**——App 侧轮询它判断「这一击有没有回包」。
                    if mt == 0x0492 {
                        state.rank_responses += 1;
                    }
                }
                // proto 区裁剪口径与 `session.rs::build_event` / `protocol_verify` 同源：
                // trailer 命中才采信末端；否则整段。
                let proto_end = if skeleton.trailer_ok {
                    raw_payload
                        .len()
                        .saturating_sub(protocol_wire::crypto::TRAILER_TAIL_LEN)
                } else {
                    raw_payload.len()
                };
                let proto_region = &raw_payload[..proto_end];

                // ── ADR-198：协议 buff 快照（0x1316/0x131a/0x1324；结构定位、不猜）──
                // 与逐动作增量互补：快照 = 权威当前集合（含卸下/驱散后的真值），增量 = 过程。
                // 快照先收进本批，帧末统一应用（保证「增量先、快照后」的合并语义）。
                // ADR-199：同扫描顺带取天气初始化（0x1316 f13/f19）。
                let buff_scan = protocol_wire::buff_state::extract_pet_buffs(
                    proto_region,
                    header.msg_type,
                );
                if let Some(weather) = buff_scan.weather {
                    buff_weather = Some(weather);
                }
                if !buff_scan.pets.is_empty() {
                    buff_snapshots.extend(buff_scan.pets);
                }

                // ── 战斗帧事实（ADR-183 批1）：`0x131a` 回合观测 / `0x1324` 表演流 =
                //    对局真实开始（双方已确认首发）。只记**首个**帧钟，不参与任何数据解析。
                // ADR-423 D1：表演族（0x1324/0x13f3/0x13fc）统一走 is_perform_family
                if header.msg_type == Some(protocol_wire::turn::TURN_MSG_TYPE)
                    || protocol_wire::faint::is_perform_family(header.msg_type)
                {
                    if state.battle_first_usec.is_none() && battle_first_update.is_none() {
                        if let Some(usec) =
                            frame.clock.ts_at(packet.run_index, packet.stream_offset)
                        {
                            battle_first_update = Some(usec);
                        }
                    }
                }

                // ── 0x131a：回合 + 双方技能池（真实携带技能；ADR-181 P1 技能面） ──
                if header.msg_type == Some(protocol_wire::turn::TURN_MSG_TYPE) {
                    let observation = protocol_wire::turn::extract_turn_observation(
                        proto_region,
                        header.msg_type,
                    );
                    if let Some(hint) = observation.turn {
                        latest_turn = Some(hint);
                        state.cap_turn_frames = state.cap_turn_frames.saturating_add(1);
                        // ADR-094：hint 只作回合状态机的 boundary/poll 输入（**不是回合号**；
                        // 「hint→回合号映射永久禁止」为用户第 5 次纠正后的裁定）。
                        // 进**有序事件流**：变化点在写回段触发 boundary（Windows castTurn 同构）。
                        round_events.push(RoundEvent::Hint(hint));
                        round_final_hint = Some(hint);
                    }
                    // 出战位真值（ADR-183 批5）：0x131a 在场 creature → entity_id → roster 槽位。
                    // **ADR-258（2026-11-02 实机）**：`my_on_field` 可能是整队列表，禁止
                    // `find(on_field).or_else(first())` 用首条兜底（会把队伍首发位当场上）。
                    // 只认 on_field；旧帧（无 f70 且恰好一只）才允许 first()。
                    // 敌方在完整 6 只里筛 `on_field`（其余为 u64::MAX 场下）。
                    // 同时作为**身份自证②**的输入：我方在场宠的技能栏 × 技能池（见 pools 段）。
                    let round_creatures = protocol_wire::battle_creatures::extract_round_creatures(
                        proto_region,
                        header.msg_type,
                    );
                    // ADR-405 D6：全量 JSON 留档（含血脉/性格/种子/技能池/动态回合态——
                    // `CreatureSlot` record 不带这些字段，JSON 面是 Android 的唯一读入口）。
                    if round_creatures.applicable
                        && (!round_creatures.enemy.is_empty()
                            || !round_creatures.my_on_field.is_empty())
                    {
                        creature_round_json_update = Some(
                            protocol_wire::battle_creatures::round_creatures_json(
                                &round_creatures,
                            ),
                        );
                    }
                    // ADR-338：当前有效等级（state.f91）逐只缓存（entity 键；0x131a 每帧带
                    // 我方出战 + 敌方完整 6 只）——真值注入经 roster entity 联表下发。
                    for c in round_creatures
                        .my_on_field
                        .iter()
                        .chain(round_creatures.enemy.iter())
                    {
                        if let Some(lv) = c.live_level {
                            live_level_updates.push((c.entity_id, lv));
                        }
                    }
                    {
                        let round = &round_creatures;
                        if round.applicable {
                            let roster_ref: &[RosterEntryRecord] =
                                new_roster.as_deref().unwrap_or(&state.roster);
                            let my_on = round
                                .my_on_field
                                .iter()
                                .find(|c| c.on_field)
                                .or_else(|| {
                                    // 旧帧（无 is_entered 字段且恰好一只）：旧解析语义
                                    // my_on_field 本身即场上集合，才允许 first()。
                                    if round.my_on_field.len() == 1
                                        && round.my_on_field.iter().all(|c| !c.is_entered_known)
                                    {
                                        round.my_on_field.first()
                                    } else {
                                        None
                                    }
                                });
                            let my_entity = my_on.map(|c| c.entity_id);
                            let enemy_entity = round
                                .enemy
                                .iter()
                                .find(|c| c.on_field)
                                .map(|c| c.entity_id);
                            let my_slot = active_slot_of(my_entity, roster_ref, "my").or_else(|| {
                                // roster 缺席兜底：把我方在场宠的名字对到 0x1316 的槽序名单
                                // （name 唯一才认；`creature_my_update` 优先，其次现存表）。
                                let name = my_on.map(|c| c.name.as_str()).unwrap_or("");
                                let list = creature_my_update
                                    .as_deref()
                                    .unwrap_or(&state.creature_my);
                                slot_by_creature_name(name, list)
                            });
                            // 敌方出战位：**只用实体锚**（entity_id 直查 roster）。
                            // 旧实现在 roster 缺席时用「完整列表里 on_field 的下标」兜底——
                            // 那个列表的顺序只是弱证据（文档标注 3 局一致），一旦顺序不同，
                            // 面板就会把**场下精灵**标成出战（实机「场下变场上」）。
                            // 无证据 ⇒ 不标（L1-019），好过标错。
                            let enemy_slot = active_slot_of(enemy_entity, roster_ref, "enemy");
                            // creature 名单链（Windows P:921-926）：enemy 完整 6 只与
                            // my_on_field **各自非空才替换**（空 = 本帧没带该侧，保留旧值）。
                            if !round.enemy.is_empty() {
                                creature_enemy_update = Some(
                                    round
                                        .enemy
                                        .iter()
                                        .enumerate()
                                        .map(|(i, c)| creature_slot(c, i))
                                        .collect(),
                                );
                            }
                            if !round.my_on_field.is_empty() {
                                // **合并而非整表替换**（2026-10-24 根修）：`0x131a` 只带「我方
                                // **出战**」1 只，旧实现整表替换 ⇒ 我方另外 5 只的形态名被抹掉，
                                // 名字链退化到「名单昵称槽序」（顺序≠簇序）⇒ 回合动态精灵名大面积
                                // 错位/错只。正确语义：0x1316 给全量 6 只（帧序=槽序），0x131a 只
                                // 刷新在场那只（按 entity 锚原位更新；列表未建时追加，待 0x1316 全量）。
                                let mut merged: Vec<CreatureSlot> = creature_my_update
                                    .clone()
                                    .unwrap_or_else(|| state.creature_my.clone());
                                for c in &round.my_on_field {
                                    let name = if c.name.is_empty() {
                                        String::new()
                                    } else {
                                        c.name.clone()
                                    };
                                    if let Some(slot) = merged
                                        .iter_mut()
                                        .find(|m| m.entity_id == c.entity_id && c.entity_id > 0)
                                    {
                                        if !name.is_empty() {
                                            slot.name = name;
                                        }
                                        slot.form_conf = c.form_conf;
                                        // ADR-217：形态变更（进化/退化）时 conf 与图鉴名同步刷新。
                                        let fresh = creature_slot(c, 0);
                                        slot.conf_id = fresh.conf_id;
                                        slot.pet_name = fresh.pet_name;
                                    } else {
                                        merged.push(creature_slot(c, merged.len()));
                                    }
                                }
                                creature_my_update = Some(merged);
                            }
                            if my_slot.is_some() || enemy_slot.is_some() {
                                active_slot_update = Some([my_slot, enemy_slot]);
                            }
                            // ADR-313 P1：逐只血脉随「当前出战」写回（本帧有才覆盖）。
                            if let Some(el) = my_on.and_then(|c| c.blood_element) {
                                active_blood_update[0] = Some(el);
                            }
                            if let Some(el) = round
                                .enemy
                                .iter()
                                .find(|c| c.on_field)
                                .and_then(|c| c.blood_element)
                            {
                                active_blood_update[1] = Some(el);
                            }
                        }
                    }
                    // ADR-288 §八 / B44：同一 `0x131a` 数据提取区抽 PVE 野怪展示字段。
                    // 与桌面 pipeline 同一函数、同一口径（L1-016）；空 = 本帧没野怪 ⇒ 不清空。
                    let wild_next = protocol_wire::wild_encounter::extract_wild_units(
                        proto_region,
                        header.msg_type,
                    );
                    if !wild_next.is_empty() {
                        merge_wild_units_into(&mut state.wild_units, wild_next);
                    }
                    let pools = protocol_wire::turn::extract_turn_skill_pools(
                        proto_region,
                        header.msg_type,
                    );
                    if !pools.is_empty() {
                        let roster_ref: &[RosterEntryRecord] =
                            new_roster.as_deref().unwrap_or(&state.roster);
                        let mut records = Vec::with_capacity(pools.len());
                        // 顺带更新侧别校准：技能池 player_id × roster side 的双向印证。
                        let mut calibration = state.side_calibration;
                        // 身份自证②（先于逐条解析）：我方在场宠技能栏 × 技能池唯一匹配。
                        if learn_my_cluster_from_round_pool(
                            &round_creatures,
                            &pools,
                            &mut calibration,
                            &mut state.cluster_mine,
                        ) && state.identity_rule.is_empty()
                        {
                            state.identity_rule = "pool".to_string();
                        }
                        for pool in pools {
                            let entry = roster_ref
                                .iter()
                                .find(|row| row.cluster_id == pool.cluster_id);
                            if let Some(row) = entry {
                                match row.side.as_str() {
                                    "my" if calibration.my_player_id.is_none() => {
                                        calibration.my_player_id = Some(pool.player_id);
                                    }
                                    "enemy" if calibration.enemy_player_id.is_none() => {
                                        calibration.enemy_player_id = Some(pool.player_id);
                                    }
                                    _ => {}
                                }
                            }
                            // 携带技能（槽 1..=4）优先；帧无槽位信息 ⇒ 回落全量（不猜）。
                            let equipped_ids = if pool.equipped_ids.is_empty() {
                                pool.skill_ids.clone()
                            } else {
                                pool.equipped_ids.clone()
                            };
                            // **保位对齐**（2026-10-23 修）：逐 id 一一映射，解析不到留空串。
                            // 旧实现用 filter_map 丢弃无名项 ⇒ 名字数组相对 id 左移，
                            // 消费端按下标取名字会整体错位（「技能归属/名称错」的显示层来源）。
                            let equipped_names = equipped_ids
                                .iter()
                                .map(|id| try_skill_name(*id as u32).unwrap_or_default())
                                .collect::<Vec<_>>();
                            // 技能池归属（2026-10-24 根修）：旧实现只认 roster 行 ⇒ 整局
                            // `0x132c` 缺席时 `side=""`/`slot=0`，消费端（面板技能面 + 引擎
                            // 技能回写）**整批丢弃**，显示/引擎只能回退到图鉴前 4 技
                            //（用户「技能像使用率兜底」的根因）。现走同一 `resolve_actor_side`
                            // 实证阶梯（roster > 簇归属 > player_id > 段基），无 roster 也能定侧。
                            let (pool_side, pool_slot) = match entry {
                                Some(row) => (row.side.clone(), row.slot),
                                None => {
                                    let (side, slot) = resolve_actor_side(
                                        Some(pool.cluster_id),
                                        roster_ref,
                                        calibration,
                                        &state.cluster_mine,
                                    );
                                    (side, slot.unwrap_or(0))
                                }
                            };
                            records.push(SkillPoolRecord {
                                slot: pool_slot,
                                side: pool_side,
                                cluster_id: pool.cluster_id,
                                name: entry.map(|row| row.name.clone()).unwrap_or_default(),
                                form: entry.map(|row| row.form.clone()).unwrap_or_default(),
                                player_id: pool.player_id,
                                equipped_ids,
                                equipped_names,
                                // E3：闭集全量透出（原实现只留 equipped ⇒ 推断页
                                // 候选池只能退化为图鉴学习面，准确率最大单点损失）。
                                skill_ids: Some(pool.skill_ids.clone()),
                            });
                        }
                        // 身份反推（2026-10-24，Windows `myClusterBase()` 同口径）：
                        // - 段基已知 ⇒ 段内 pool 的 player_id 就是我方账号 id（下一局直接可
                        //   用，跨局持久在 Kotlin 侧）；
                        // - 账号 id 已知（跨局持久 / roster）⇒ 该 id 的簇段即我方段基。
                        // 两者互为闭包：首局靠 `0x130b×0x1324` 实证段基（见
                        // `learn_my_cluster_from_casts`），之后整局零猜测。
                        if calibration.my_cluster_base != 0 {
                            if calibration.my_player_id.is_none() {
                                let base = calibration.my_cluster_base;
                                if let Some(rec) = records.iter().find(|r| {
                                    r.player_id > 0
                                        && r.cluster_id >= base
                                        && r.cluster_id < base + 6
                                }) {
                                    calibration.my_player_id = Some(rec.player_id);
                                }
                            }
                        } else if let Some(my_pid) = calibration.my_player_id {
                            if let Some(rec) =
                                records.iter().find(|r| r.player_id == my_pid && r.cluster_id > 0)
                            {
                                calibration.my_cluster_base = if rec.cluster_id >= 400 { 401 } else { 1 };
                            }
                        }
                        new_skill_pools = Some(records);
                        calibration_update = Some(calibration);
                    }
                    // ── 共鸣魔法使用（`0x131a` f11；ADR-187 G19）──
                    // Windows 同口径：每侧每种魔法只出一行「携带共鸣魔法：X」，不计行动
                    // （feed:5718-5740 的 `counts_as_action=false`）。名字取 `resonance_magics`
                    // （道具 id / 技能 id 两种空间都试）；解不出名字 ⇒ 不出行（不猜）。
                    for usage in
                        protocol_wire::turn::extract_turn_magic_usage(proto_region, header.msg_type)
                    {
                        let side_idx = if Some(usage.player_id)
                            == state.side_calibration.my_player_id
                        {
                            Some(0u8)
                        } else if Some(usage.player_id)
                            == state.side_calibration.enemy_player_id
                        {
                            Some(1u8)
                        } else {
                            None
                        };
                        let Some(side_idx) = side_idx else { continue };
                        if !state.magic_seen.insert((side_idx, usage.magic_id)) {
                            continue;
                        }
                        let Some(name) = query_resonance_magic_name(usage.magic_id) else {
                            continue;
                        };
                        let Some(t) = frame.clock.ts_at(packet.run_index, packet.stream_offset)
                        else {
                            continue;
                        };
                        let side = if side_idx == 0 { "my" } else { "enemy" };
                        // ADR-218 D5.1：入参单源（magic 行 = 不计行动、无应对）。
                        let (round_side, counts_as_action, counter) =
                            protocol_wire::round_assembly::derive_round_action_input(
                                side,
                                protocol_wire::round_assembly::RoundActionKind::Magic,
                                false,
                                &format!("携带共鸣魔法：{name}"),
                            );
                        round_events.push(RoundEvent::Action {
                            side: round_side,
                            counts_as_action,
                            counter,
                            row: new_actions.len(),
                        });
                        new_actions.push(ProtocolActionRecord {
                            turn: None,
                            t_wall_usec: t,
                            direction: side_to_direction(side).to_string(),
                            msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                            kind: "magic".to_string(),
                            slot: None,
                            actor_cluster: None,
                            skill_id: Some(usage.magic_id),
                            skill_name: Some(name.clone()),
                            special: None,
                            describe: format!("携带共鸣魔法：{name}"),
                            target_cluster: None,
                            damage: None,
                            hp_after: None,
                            from_cluster: None,
                            to_cluster: None,
                            target_side: None,
                            override_text: None,
                        });
                    }
                }

                // ── 0x130b / 0x1322：动作行（技能/特殊动作） ──
                if header.msg_type == Some(protocol_wire::battle_action::ACTION_SELECT_MSG_TYPE)
                    || header.msg_type
                        == Some(protocol_wire::battle_action::ACTION_DECLARE_MSG_TYPE)
                {
                    if let Some(action) = protocol_wire::battle_action::extract_battle_action(
                        proto_region,
                        header.msg_type,
                    ) {
                        let Some(t_wall_usec) =
                            frame.clock.ts_at(packet.run_index, packet.stream_offset)
                        else {
                            continue;
                        };
                        let dedup_key = format!(
                            "{}|{:?}|{:?}|{:?}|{:?}",
                            action.msg_type,
                            action.command_flag,
                            action.command_slot,
                            action.skill_id,
                            action.special
                        );
                        if !state.action_keys.contains(&dedup_key)
                            && !new_action_keys.contains(&dedup_key)
                        {
                            // **对齐 Windows：0x130b/0x1322 不产出显示行**。
                            // Windows TS 的动作行唯一来源 = 0x1324 表演流（protocolTruthFeed:6279
                            // et=1 / :3206 et=4 / :6310 et=7 / :5945 et=13）；旧实现把 0x130b
                            // 也推成行，和随后的施放行重复（用户「回合动态有重复/归属乱」）。
                            // 仍记去重键：重放/多帧不会反复解析。
                            let _ = (
                                &action.skill_id,
                                &action.special,
                                &t_wall_usec,
                                frame.direction,
                            );
                            // 身份自证锚（2026-10-24 侧别根治）：`0x130b` 是**本机 c2s** 的技能
                            // 选择帧——它承载「我这一回合选了什么」。随后 `0x1324` 的施放里
                            // 唯一匹配该技能 id 的簇 ⇒ 实证是我方簇（见文件下方 cast 观测收尾）。
                            // 只收技能选择（特殊动作/换人无技能 id，不参与）。
                            if header.msg_type
                                == Some(protocol_wire::battle_action::ACTION_SELECT_MSG_TYPE)
                            {
                                if let Some(skill_id) = action.skill_id {
                                    // 带 `command_slot`（f5，我这一手是哪只出场）——
                                    // (簇, 槽) 可唯一反推段基，见 `learn_my_cluster_from_casts`。
                                    state.my_declared_skills.retain(|(_, _, at)| {
                                        t_wall_usec.saturating_sub(*at) <= 60_000_000
                                    });
                                    state.my_declared_skills.push((
                                        skill_id,
                                        action.command_slot,
                                        t_wall_usec,
                                    ));
                                    const MAX_DECLARED: usize = 24;
                                    if state.my_declared_skills.len() > MAX_DECLARED {
                                        let drop = state.my_declared_skills.len() - MAX_DECLARED;
                                        state.my_declared_skills.drain(0..drop);
                                    }
                                }
                            }
                            new_action_keys.push(dedup_key);
                        }
                    }
                }

                // ── 表演族（0x1324/0x13f3/0x13fc）：服务端表演流（双端施放 / 伤害 / 换人 / 阵亡）→ 回合动态 ──
                // ADR-423 D1：13f3（预演）/ 13fc（PVP 表演）与 0x1324 容器同构，统一入口。
                if protocol_wire::faint::is_perform_family(header.msg_type) {
                    let Some(t_wall_usec) =
                        frame.clock.ts_at(packet.run_index, packet.stream_offset)
                    else {
                        continue;
                    };
                    let perform_events = protocol_wire::faint::extract_perform_events(
                        proto_region,
                        header.msg_type,
                    );
                    // ADR-198：`et=2 buff_change` 增量入账（ADD/CHANGE/REMOVE，含层数 /
                    // 剩余回合 / 分类）。快照在本帧末统一覆盖，故此处按帧序先记增量即可。
                    state.buff_ledger.apply_perform(&perform_events);
                    // ADR-423 D1：伤害账——从表演族帧抽取实际伤害并跨帧累积。
                    let damage_records =
                        protocol_wire::damage_ledger::frame_damage_records(
                            &perform_events,
                            latest_turn,
                            Some(t_wall_usec / 1000),
                        );
                    if !damage_records.is_empty() {
                        state.damage_ledger.apply(damage_records);
                    }
                    state.cap_perform_frames = state.cap_perform_frames.saturating_add(1);
                    // 身份自证预扫（**先于行构建**）：本帧施放唯一匹配我方声明技能 ⇒ 段基定案，
                    // 本帧的行即按正确侧别产出（无需等下一帧）。
                    if learn_my_cluster_from_casts(
                        &perform_events,
                        &state.my_declared_skills,
                        t_wall_usec,
                        &mut state.side_calibration,
                        &mut state.cluster_mine,
                    ) {
                        // 见过施放 ⇒ 本回合声明已被消费（防跨回合同名技能误认领）。
                        state.my_declared_skills.clear();
                        if state.identity_rule.is_empty() {
                            state.identity_rule = "declared".to_string();
                        }
                    }
                    // 致命伤害目标（`hp_after == 0`）——阵亡行的**第一优先身份锚**：
                    // 0x1324 里「打死它」的 et=4 与随后的 et=7 在同一帧、同序到达；死者簇
                    // 从致死伤害行直接读，比在 f1/f2 之间二选一可靠（见阵亡行注释）。
                    let mut lethal_targets: Vec<u64> = Vec::new();
                    for event in perform_events {
                        let event_key = format!(
                            "perform|{}|{}|{}",
                            event.packet_index, event.event_type, event.ordinal
                        );
                        // 能量真值：任何表演事件的同步块都可能带 energy_after（施法/伤害同构）。
                        for sync in event.sync.iter() {
                            if let (Some(target), Some(energy)) = (sync.target, sync.energy_after)
                            {
                                energy_updates.push((target, energy));
                            }
                        }
                        match event.event_type {
                            // et=1 技能施放——侧别判定三级（ADR-181 P1 · 敌我校准）：
                            // ① roster 簇直查（施放簇→roster 行→side）；
                            // ② 校准表（actor_slot 首值 = player_id，对照 my/enemy player_id）；
                            // ③ 启发兜底（<400 我方 / ≥400 敌方；旧口径，可能错位）。
                            1 => {
                                let roster_ref: &[RosterEntryRecord] =
                                    new_roster.as_deref().unwrap_or(&state.roster);
                                // S5 统一实现（cast / damage 同口径，见 `resolve_actor_side`）。
                                // 注（ADR-187 G9）：Windows 的「技能池唯一边」推断依赖
                                // `clusterOwner × myPlayerId`——身份未知时池自身的 side 也是
                                // 启发式产物，用它反推会自证循环，故**不在这里加**；
                                // 身份由声明确证 / roster 名字交集 / 跨局持久三条路建立。
                                let (side, slot) = resolve_actor_side(
                                    event.actor_slot,
                                    roster_ref,
                                    state.side_calibration,
                                    &state.cluster_mine,
                                );
                                let direction = side_to_direction(&side);
                                let skill_name =
                                    event.skill_id.and_then(|id| try_skill_name(id as u32));
                                let describe = skill_name.clone().unwrap_or_else(|| {
                                    format!("技能#{}", event.skill_id.unwrap_or(0))
                                });
                                let key = format!(
                                    "{event_key}|cast|{:?}|{:?}",
                                    event.skill_id, event.actor_slot
                                );
                                if state.action_keys.contains(&key)
                                    || new_action_keys.contains(&key)
                                {
                                    continue;
                                }
                                new_action_keys.push(key);
                                // ADR-094 动作上报（Windows protocolTruthFeed:6279 同口径）：
                                // 施放 = 计行动；`counter` 由技能名含「应对」判定（同 TS 文本判据）。
                                // 特性 id（200000..299999 / traits 表命中）走「触发特性」文案
                                // （ADR-187 G17；旧实现一律当技能 ⇒ 特性行措辞错、且特性
                                // 被当技能参与应对判定）。
                                let is_trait = event
                                    .skill_id
                                    .map(|id| is_trait_skill_id(id as u32))
                                    .unwrap_or(false);
                                // ADR-218 D5.1：入参单源（side 映射 / 计行动表 / counter 规则
                                // 收敛 protocol-wire round_assembly；golden 向量锁定）。
                                let (round_side, counts_as_action, counter) =
                                    protocol_wire::round_assembly::derive_round_action_input(
                                        &side,
                                        protocol_wire::round_assembly::RoundActionKind::Cast,
                                        is_trait,
                                        &describe,
                                    );
                                // **阵亡强制换人合成**（Windows `ensureForcedSwitchRow`，ADR-187 G6）：
                                // 阵亡后该侧下一次行动若来自**不同簇** ⇒ 服务端没发 et=13 的强制换人。
                                // 补一条 switch 行（`counts_as_action=false`，Windows F-170：换人不占
                                // 本回合行动），并在显示序上排在该次行动之前。
                                let mut forced_switch_added = false;
                                if let (Some(idx), Some(actor)) = (side_idx(&side), event.actor_slot) {
                                    if let (Some(dead_cluster), dead_slot, at_round) =
                                        state.last_faint[idx]
                                    {
                                        let cur_round =
                                            state.round_asm.state_snapshot().round_no + 1;
                                        if actor != dead_cluster && cur_round <= at_round + 1 {
                                            state.last_faint[idx] = (None, None, 0);
                                            state.last_switch[idx] =
                                                (Some(dead_cluster), Some(actor), t_wall_usec);
                                            state.last_cast_cluster[idx] = Some(actor);
                                            forced_switch_added = true;
                                            if has_switch_row_to(
                                                &state,
                                                &new_actions,
                                                &side,
                                                actor,
                                                t_wall_usec,
                                            ) {
                                                // et=13 / 观察派生已出过同一换人 ⇒ 不重复。
                                            } else {
                                                let mut forced_row = ProtocolActionRecord {
                                                    turn: None,
                                                    t_wall_usec,
                                                    direction: direction.to_string(),
                                                    msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                                    kind: "switch".to_string(),
                                                    slot: dead_slot,
                                                    actor_cluster: None,
                                                    skill_id: None,
                                                    skill_name: None,
                                                    special: Some("forced".to_string()),
                                                    describe: "换人（阵亡强制）".to_string(),
                                                    target_cluster: None,
                                                    damage: None,
                                                    hp_after: None,
                                                    from_cluster: Some(dead_cluster),
                                                    to_cluster: Some(actor),
                                                    target_side: None,
                                                    override_text: None,
                                                };
                                                // **回溯插入已冻结阵亡回合**（Windows
                                                // `ensureForcedSwitchRow`）：阵亡行已在历史桶里时，
                                                // 换人行插到它后面，而不是落到当前回合。
                                                // 历史桶顺序 = 收束时冻结序（读取不再排序），
                                                // 因此插入位置稳定。
                                                if !insert_forced_switch_into_history(
                                                    &mut state.round_history,
                                                    dead_cluster,
                                                    &state.roster,
                                                    forced_row.clone(),
                                                ) {
                                                    // 阵亡回合尚未收束（罕见）⇒ 落当前桶兜底。
                                                    // ADR-218 D5.1：入参单源（强制换人 = 不计行动）。
                                                    let (round_side, counts_as_action, counter) =
                                                        protocol_wire::round_assembly::derive_round_action_input(
                                                            &side,
                                                            protocol_wire::round_assembly::RoundActionKind::ForcedSwitch,
                                                            false,
                                                            "换人（阵亡强制）",
                                                        );
                                                    round_events.push(RoundEvent::Action {
                                                        side: round_side,
                                                        counts_as_action,
                                                        counter,
                                                        row: new_actions.len(),
                                                    });
                                                    new_actions.push(forced_row);
                                                }
                                            }
                                        }
                                    }
                                }
                                // **观察派生换人**（Windows feed:6076-6165 / 499-535 同口径，
                                // ADR-187 G7 补齐）：服务端有时不发 et=13，只在新宠首次施放
                                // 时才能看出「施放者槽位变了」。旧实现只有 et=13 + 阵亡强换
                                // 两条通道 ⇒ 这类主动换人整行缺失（用户 2026-10-25
                                // 「小部分主动换人没显示」的第二条根因）。
                                if !forced_switch_added && !is_trait {
                                    if let (Some(idx), Some(actor)) =
                                        (side_idx(&side), event.actor_slot)
                                    {
                                        if let Some(prev) = state.last_cast_cluster[idx] {
                                            if observer_switch_allowed(
                                                &state,
                                                &new_actions,
                                                &side,
                                                prev,
                                                actor,
                                                t_wall_usec,
                                            ) {
                                                state.last_switch[idx] =
                                                    (Some(prev), Some(actor), t_wall_usec);
                                                // ADR-218 D5.1：入参单源（观察派生换人 = 计行动）。
                                                let (round_side, counts_as_action, counter) =
                                                    protocol_wire::round_assembly::derive_round_action_input(
                                                        &side,
                                                        protocol_wire::round_assembly::RoundActionKind::Switch,
                                                        false,
                                                        "换人",
                                                    );
                                                round_events.push(RoundEvent::Action {
                                                    side: round_side,
                                                    counts_as_action,
                                                    counter,
                                                    row: new_actions.len(),
                                                });
                                                new_actions.push(ProtocolActionRecord {
                                                    turn: None,
                                                    t_wall_usec,
                                                    direction: direction.to_string(),
                                                    msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                                    kind: "switch".to_string(),
                                                    slot: Some(actor),
                                                    actor_cluster: None,
                                                    skill_id: None,
                                                    skill_name: None,
                                                    special: None,
                                                    describe: "换人".to_string(),
                                                    target_cluster: None,
                                                    damage: None,
                                                    hp_after: None,
                                                    from_cluster: Some(prev),
                                                    to_cluster: Some(actor),
                                                    target_side: None,
                                                    override_text: None,
                                                });
                                            }
                                        }
                                        state.last_cast_cluster[idx] = Some(actor);
                                    }
                                }
                                let record = ProtocolActionRecord {
                                    turn: None, // 收束时整桶冻结（ADR-187 G1）
                                    t_wall_usec,
                                    direction: direction.to_string(),
                                    msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                    kind: "cast".to_string(),
                                    slot,
                                    actor_cluster: event.actor_slot,
                                    skill_id: event.skill_id,
                                    skill_name,
                                    special: if is_trait { Some("trait".to_string()) } else { None },
                                    describe,
                                    target_cluster: None,
                                    damage: None,
                                    hp_after: None,
                                    from_cluster: None,
                                    to_cluster: None,
                                    target_side: None,
                                    override_text: None,
                                };
                                // 侧别未定 ⇒ 延迟到身份到齐（Windows `pendingPerformRows` 同口径；
                                // 直接入桶会让回合机收不到「该侧已行动」⇒ 整局挤在同一回合）。
                                if side.is_empty() {
                                    push_pending_perform(
                                        &mut state.pending_perform,
                                        record,
                                        counts_as_action,
                                        counter,
                                    );
                                } else {
                                    round_events.push(RoundEvent::Action {
                                        side: round_side,
                                        counts_as_action,
                                        counter,
                                        row: new_actions.len(),
                                    });
                                    new_actions.push(record);
                                }
                            }
                            // et=4 伤害块：目标簇 + 未截断真伤害 + 权威 hp_after
                            //
                            // S5（2026-10-23）：伤害行补**施伤者归属**——`f6.f1` 与 et=1 同构
                            // （原始簇编码），走同一 `resolve_actor_side`；`f6.f3` 还带技能 id，
                            // 故伤害行可直接说「谁用哪个技能打了谁」，不再只有「谁受到 N 伤害」。
                            4 => {
                                let roster_ref: &[RosterEntryRecord] =
                                    new_roster.as_deref().unwrap_or(&state.roster);
                                let (side, slot) = resolve_actor_side(
                                    event.actor_slot,
                                    roster_ref,
                                    state.side_calibration,
                                    &state.cluster_mine,
                                );
                                let direction = side_to_direction(&side);
                                let skill_name =
                                    event.skill_id.and_then(|id| try_skill_name(id as u32));
                                for (index, sync) in event.sync.iter().enumerate() {
                                    // 实时 HP 真值：et=4 的 hp_after 是权威绝对值（伤害/治疗/换血都覆盖）。
                                    if let (Some(target), Some(hp_after)) =
                                        (sync.target, sync.hp_after)
                                    {
                                        hp_updates.push((target, hp_after));
                                        // 致死伤害 ⇒ 记下受害者簇（紧随其后的 et=7 用它命名死者）。
                                        if hp_after == 0 {
                                            lethal_targets.push(target);
                                        }
                                    }
                                    let Some(damage) = sync.damage else { continue };
                                    if damage == 0 {
                                        continue;
                                    }
                                    let key = format!(
                                        "{event_key}|dmg|{index}|{:?}|{:?}",
                                        sync.target, sync.hp_after
                                    );
                                    if state.action_keys.contains(&key)
                                        || new_action_keys.contains(&key)
                                    {
                                        continue;
                                    }
                                    new_action_keys.push(key);
                                    let describe = match &skill_name {
                                        Some(name) => format!("{name} 伤害 {damage}"),
                                        None => format!("伤害 {damage}"),
                                    };
                                    // 伤害行计条数但**不计行动**（Windows feed:3206-3213
                                    // `countsAsAction=false`——防动作数翻倍导致回合提前收束）。
                                    // ADR-218 D5.1：入参单源。
                                    let (round_side, counts_as_action, counter) =
                                        protocol_wire::round_assembly::derive_round_action_input(
                                            &side,
                                            protocol_wire::round_assembly::RoundActionKind::Damage,
                                            false,
                                            &describe,
                                        );
                                    let row = new_actions.len();
                                    round_events.push(RoundEvent::Action {
                                        side: round_side,
                                        counts_as_action,
                                        counter,
                                        row,
                                    });
                                    new_actions.push(ProtocolActionRecord {
                                        turn: None, // 写回段按收束回合号填充（ADR-094：hint 不是回合号）
                                        t_wall_usec,
                                        direction: direction.to_string(),
                                        msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                        kind: "damage".to_string(),
                                        slot,
                                        actor_cluster: event.actor_slot,
                                        skill_id: event.skill_id,
                                        skill_name: skill_name.clone(),
                                        special: None,
                                        describe,
                                        target_cluster: sync.target,
                                        damage: Some(damage),
                                        hp_after: sync.hp_after,
                                        from_cluster: None,
                                        to_cluster: None,
                                        // 受害者侧别按段基解析（Windows 伤害行按受害者侧着色）
                                        target_side: {
                                            let (victim_side, _) = resolve_actor_side(
                                                sync.target,
                                                roster_ref,
                                                state.side_calibration,
                                                &state.cluster_mine,
                                            );
                                            Some(victim_side)
                                        },
                                        override_text: None,
                                    });
                                }
                            }
                            // et=13 换人：from/to 簇（消费端经 roster 映射名字）
                            13 => {
                                let (from, to) = event
                                    .change
                                    .as_ref()
                                    .map(|change| (change.from_cluster, change.to_cluster))
                                    .unwrap_or((None, None));
                                let key = format!("{event_key}|switch|{from:?}|{to:?}");
                                if state.action_keys.contains(&key)
                                    || new_action_keys.contains(&key)
                                {
                                    continue;
                                }
                                new_action_keys.push(key);
                                // 换人归属（Windows feed:5945）：按**换下簇**解侧别与槽位，
                                // 行文本因此有侧别（旧实现恒 unknown ⇒ 无着色、名字靠猜）。
                                let roster_ref: &[RosterEntryRecord] =
                                    new_roster.as_deref().unwrap_or(&state.roster);
                                let (switch_side, switch_slot) = resolve_actor_side(
                                    from,
                                    roster_ref,
                                    state.side_calibration,
                                    &state.cluster_mine,
                                );
                                // 显式 et=13 = 服务端自己给了换人 ⇒ 清掉该侧的「待合成」标记。
                                if let Some(idx) = side_idx(&switch_side) {
                                    state.last_faint[idx] = (None, None, 0);
                                }
                                // **换人抑制窗**（Windows feed:2160-2188 / 5941-5944 同口径，
                                // ADR-187 G7）：协议 et=13 是权威事件，只做「同侧 20s 内已换到
                                // 同一目标 / 同向重复」去重；反向回摆 90s 只用于观察派生路径
                                // （旧实现把 90s 也套在 et=13 上 ⇒ 真实 A→B→A 被误吞，用户
                                // 2026-10-25「小部分主动换人没显示」的确定根因之一）。
                                if let (Some(from_c), Some(to_c)) = (from, to) {
                                    if et13_switch_is_duplicate(
                                        &state,
                                        &new_actions,
                                        &switch_side,
                                        from_c,
                                        to_c,
                                        t_wall_usec,
                                    ) {
                                        continue;
                                    }
                                    if let Some(idx) = side_idx(&switch_side) {
                                        state.last_switch[idx] =
                                            (Some(from_c), Some(to_c), t_wall_usec);
                                        state.last_cast_cluster[idx] = Some(to_c);
                                    }
                                }
                                let record = ProtocolActionRecord {
                                    turn: None, // 收束时整桶冻结（ADR-187 G1）
                                    t_wall_usec,
                                    direction: side_to_direction(&switch_side).to_string(),
                                    msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                    kind: "switch".to_string(),
                                    slot: switch_slot,
                                    actor_cluster: None,
                                    skill_id: None,
                                    skill_name: None,
                                    special: None,
                                    describe: "换人".to_string(),
                                    target_cluster: None,
                                    damage: None,
                                    hp_after: None,
                                    from_cluster: from,
                                    to_cluster: to,
                                    target_side: None,
                                    override_text: None,
                                };
                                if switch_side.is_empty() {
                                    push_pending_perform(
                                        &mut state.pending_perform,
                                        record,
                                        true,
                                        false,
                                    );
                                } else {
                                    // ADR-218 D5.1：入参单源（et=6 换人 = 计行动）。
                                    let (round_side, counts_as_action, counter) =
                                        protocol_wire::round_assembly::derive_round_action_input(
                                            &switch_side,
                                            protocol_wire::round_assembly::RoundActionKind::Switch,
                                            false,
                                            "换人",
                                        );
                                    round_events.push(RoundEvent::Action {
                                        side: round_side,
                                        counts_as_action,
                                        counter,
                                        row: new_actions.len(),
                                    });
                                    new_actions.push(record);
                                }
                            }
                            // et=7 阵亡（Windows feed:6289-6315 同口径 + 本仓实证修正）。
                            //
                            // **死者身份锚优先级**（2026-10-24 v2 根修）：
                            // ① 同帧**致死伤害**（et=4 `hp_after==0` 的 target 簇）——最可靠：
                            //    0x1324 同帧同序先伤害后死讯；
                            // ② `owner_id`（f12.f1.f1 = 阵亡者归属玩家 id）× `my_player_id`
                            //    ——模块文档定案的判别器：是我 ⇒ 取 f2 首值(`my_id`)，
                            //    不是我 ⇒ 取 f1 首值(`enemy_id`)；
                            // ③ `target_side` 枚举（1 ⇒ my_id / 401 ⇒ enemy_id）；
                            // ④ 都没有 ⇒ 不猜 id（侧别仍可由枚举给出，名字留空）。
                            //
                            // 旧实现两种都错过：按 `target_side==401` 二选一（real fixture
                            // target_side=None ⇒ 蒙对；有枚举的帧半数取到击杀方），以及一律取
                            // f1（f1 首值常是侧别枚举 1/401 ⇒ 死者名恒空/错只）。
                            7 => {
                                let roster_ref: &[RosterEntryRecord] =
                                    new_roster.as_deref().unwrap_or(&state.roster);
                                let dead_info = event.dead.as_ref();
                                let owner_is_me = match (
                                    dead_info.and_then(|d| d.owner_id),
                                    state.side_calibration.my_player_id,
                                ) {
                                    (Some(owner), Some(mine)) => Some(owner == mine),
                                    _ => None,
                                };
                                let lethal = lethal_targets.last().copied();
                                // ADR-453 D4：死者恒为 f2(dead_id)；f1(killer) 永不作为死者。
                                let raw_dead = lethal.or_else(|| {
                                    dead_info.map(|d| d.dead_id).filter(|v| *v != 0)
                                });
                                // **枚举值不是宠物 id**（ADR-187 G12）：f1/f2 首值常是侧别枚举
                                // 1/401——若名单里没有该簇/实体，它就不是宠物，宁可不给 id
                                // （侧别仍由枚举/owner 给出），否则会显示成「槽1 阵亡」。
                                let dead_cluster = raw_dead.and_then(|raw| {
                                    if lethal == Some(raw) {
                                        return Some(raw); // 致死伤害的 target 一定是宠物簇
                                    }
                                    let known = roster_ref
                                        .iter()
                                        .any(|r| r.cluster_id == raw || r.entity_id == raw);
                                    if !known && (raw == 1 || raw == 401) {
                                        None
                                    } else {
                                        Some(raw)
                                    }
                                });
                                if dead_cluster.is_some() {
                                    lethal_targets.pop();
                                }
                                let key = format!("{event_key}|death|{dead_cluster:?}");
                                if state.action_keys.contains(&key)
                                    || new_action_keys.contains(&key)
                                {
                                    continue;
                                }
                                new_action_keys.push(key);
                                let (resolved_side, resolved_slot) = resolve_actor_side(
                                    dead_cluster,
                                    roster_ref,
                                    state.side_calibration,
                                    &state.cluster_mine,
                                );
                                // target_side 是「低/高簇段枚举」，不是侧别；没有 roster 段表
                                // 时不得把它映射成 my/enemy（ADR-453 D2，旧映射 1=my 是错的）。
                                let dead_side = match owner_is_me {
                                    Some(true) => "my".to_string(),
                                    Some(false) => "enemy".to_string(),
                                    None if !resolved_side.is_empty() => resolved_side,
                                    None => String::new(),
                                };
                                let dead_slot = resolved_slot;
                                // 阵亡 = 计行动（Windows feed:6310 `pushAction(dt:, faint, true)`）。
                                let record = ProtocolActionRecord {
                                    turn: None, // 收束时整桶冻结（ADR-187 G1）
                                    t_wall_usec,
                                    direction: side_to_direction(&dead_side).to_string(),
                                    msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
                                    kind: "death".to_string(),
                                    // 死者槽位（段内偏移）：显示层名字链可直取名单昵称，
                                    // 不依赖 roster 是否到达。
                                    slot: dead_slot,
                                    actor_cluster: None,
                                    skill_id: None,
                                    skill_name: None,
                                    special: None,
                                    describe: "阵亡".to_string(),
                                    target_cluster: dead_cluster,
                                    damage: None,
                                    hp_after: None,
                                    from_cluster: None,
                                    to_cluster: None,
                                    target_side: Some(dead_side.clone()),
                                    override_text: None,
                                };
                                if let (Some(idx), Some(dead_c)) = (
                                    match dead_side.as_str() {
                                        "my" => Some(0usize),
                                        "enemy" => Some(1usize),
                                        _ => None,
                                    },
                                    dead_cluster,
                                ) {
                                    // 记「等待强制换人」的死者（G6 合成依据）。
                                    state.last_faint[idx] = (
                                        Some(dead_c),
                                        dead_slot,
                                        state.round_asm.state_snapshot().round_no + 1,
                                    );
                                }
                                if dead_side.is_empty() {
                                    push_pending_perform(
                                        &mut state.pending_perform,
                                        record,
                                        true,
                                        false,
                                    );
                                } else {
                                    // ADR-218 D5.1：入参单源（et=7 阵亡 = 计行动）。
                                    let (round_side, counts_as_action, counter) =
                                        protocol_wire::round_assembly::derive_round_action_input(
                                            &dead_side,
                                            protocol_wire::round_assembly::RoundActionKind::Faint,
                                            false,
                                            "阵亡",
                                        );
                                    round_events.push(RoundEvent::Action {
                                        side: round_side,
                                        counts_as_action,
                                        counter,
                                        row: new_actions.len(),
                                    });
                                    new_actions.push(record);
                                }
                            }
                            // et=2 效果增删（ADR-104 精简版）：change_type 1=ADD / 2=CHANGE /
                            // 3=REMOVE。层数未解析（DBT-PROTO-026）⇒ 只记生效与否。
                            // et=3（buff tick / 家族变体）不改状态、不入账。
                            2 => {
                                if let Some(effect) = event.effect.as_ref() {
                                    if let Some(target) = effect.target {
                                        match effect.change_type {
                                            Some(3) => effect_removals.push((target, effect.effect_id)),
                                            Some(1) | Some(2) => {
                                                effect_adds.push((target, effect.effect_id))
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }

                // ── 0x1316：进入战斗 → 双方逐槽元数据（ADR-233 随机位 / 随机属性） ──
                // 只留最新一帧；`0x132c` 没有 `pet_type`，属性只能从本帧取 ⇒ 结算上传的
                // `randomSlots.unitType` 唯一来源（缺帧 = 不上报，服务端骨架键记 `?`）。
                if header.msg_type == Some(protocol_wire::battle_init_slots::ENTER_MSG_TYPE) {
                    let slots = protocol_wire::battle_init_slots::extract_battle_init_slots(
                        proto_region,
                        header.msg_type,
                    );
                    if slots.applicable && (!slots.my.is_empty() || !slots.enemy.is_empty()) {
                        state.battle_init_slots = Some(slots);
                    }
                    // ADR-476：双方玩家身份（观战端「对局中」拿对手 uin 的唯一协议来源）。
                    // 2026-11-25 实测 + 群友工具同口径：f6.5.1.1 / f6.6.1.1 双侧 uin，
                    // f6.24 battler_uin = 被观战者；f6.20.1 / f17 为残缺兜底。
                    let players = protocol_wire::enter_lineup::extract_battle_players(
                        proto_region,
                        header.msg_type,
                    );
                    if players.applicable {
                        // 对手 id 与视角无关（另一侧恒为对手）⇒ 可安全补校准。
                        if state.side_calibration.enemy_player_id.is_none() {
                            state.side_calibration.enemy_player_id = players.enemy_team.uin;
                        }
                        // 本机账号 id **只在明确参战**时采信：观战帧 f5 = 被观战方，
                        // 写进账号身份会污染跨局锚（ADR-454 D7）；is_observer 缺字段时
                        // 不猜（None ≠ false）。
                        if state.side_calibration.my_player_id.is_none()
                            && players.is_observer == Some(false)
                        {
                            state.side_calibration.my_player_id = players.player_team.uin;
                        }
                        state.battle_players = Some(players);
                    }
                }

                // ── 0x130c：共鸣**使用**动作（magic_op / magic_op_info；ADR-405 D6） ──
                // 与携带（0x132c f35）严格分开；去重键 = (pet, skill, state, upPet)。
                if header.msg_type == Some(protocol_wire::resonance::PUSHBACK_MSG_TYPE) {
                    let ops = protocol_wire::resonance::extract_resonance_ops(
                        proto_region,
                        header.msg_type,
                    );
                    if !ops.is_empty() {
                        resonance_ops_update.extend(ops);
                    }
                }

                // ── 0x132c：名单（协议身份层：簇/confId → 物种名；前 6 敌、后 6 我） ──
                if header.msg_type == Some(protocol_wire::battle_roster::ROSTER_MSG_TYPE) {
                    let roster = protocol_wire::extract_battle_roster(proto_region, header.msg_type);
                    // 诊断计数（2026-10-23 实机：整局 roster 为空却 0x1316/0x131a 正常）：
                    // 区分「帧没到」与「帧到了但条目不足/解析失败被丢弃」。
                    roster_frames_seen += 1;
                    roster_last_len_seen = roster.pets.len();
                    // ADR-405 D6：共鸣魔法（f35 单块无 uin = 客户端玩家我方）——原文留档，
                    // 随会话/结算 JSON 下发（Kotlin 引擎播种在未导入队伍时的回退源）。
                    if roster.resonance_magic_skill_id.is_some() || roster.resonance_magic_id.is_some() {
                        resonance_json_update = Some(roster.resonance_magic_json());
                    }
                    // 结算事实（`f6` 结算块）与名单条数**解耦**：结算块本身就是「本局结束」的
                    // 充分证据，名单残缺（<12 条）也不得漏收场——收场优先级高于记录。
                    let settle_usec_here = if roster.applicable && roster.settle.is_some() {
                        frame.clock.ts_at(packet.run_index, packet.stream_offset)
                    } else {
                        None
                    };
                    if let Some(usec) = settle_usec_here {
                        settle_update = Some(usec);
                    }
                    // 条数门槛**对齐 Windows**（P:1297-1311：`pets.is_empty()` 才弃，≥1 条即写缓存）。
                    // 旧实现要 ≥12 才收 ⇒ 中途/残缺帧（实机两整局 roster 恒空）全被丢弃，
                    // 连带物种名/HP上限/出战位三链全断。
                    //
                    // 分侧阶梯（**2026-10-24 对齐 Windows `judgeMyPlayerId`/`playerRoster`**）：
                    // ① 账号 `player_id` 已知且本帧确有该 id 的行 ⇒ 按 player_id 分侧
                    //    （最权威，且**不依赖帧序**——旧实现只认「前 6 敌后 6 我」，帧序一变即整排翻）；
                    // ② 否则 ≥12 条 ⇒ PC 实测口径（前 6 敌、后 6 我）；
                    // ③ 否则不猜（整帧弃用，保留上一份，L1-019）。
                    // 槽序 = **同侧簇升序**（簇段每局随机 1..6 / 401..406，各自升序即槽位序）。
                    if roster.applicable && !roster.pets.is_empty() {
                        let calib = state.side_calibration;
                        // 身份推断（先于分侧）：用 0x3bc 首发表名单的名字集合命中 player_id 分组。
                        // 这一步让「<12 条 roster」与「帧序反转」都不再致命，且推断来源明确
                        // 可持久化（帧序兜底不持久化，防把错误身份带进下一局）。
                        let lineup_ref = latest_lineup
                            .as_ref()
                            .or(state.latest_lineup.as_ref());
                        let (my_lineup_names, enemy_lineup_names) = lineup_ref
                            .map(|l| (l.my_pets.clone(), l.enemy_pets.clone()))
                            .unwrap_or_default();
                        let inferred_pid = infer_my_player_id_by_names(
                            &roster.pets,
                            &my_lineup_names,
                            &enemy_lineup_names,
                        );
                        if let Some((pid, source)) = inferred_pid {
                            roster_identity_by_name = true;
                            // 与已有身份冲突（例如早前由声明/技能池锚定的 id 与本局名字证据不符）：
                            // **名字证据优先**并改写（`name_override`），同时把段基清 0 让下面的
                            // 写回段按本帧 roster 重推——读面（动作行/技能池/HP）是读取时重投影，
                            // 因此整局的侧别会随这次改写**一起纠正**（不再有「错到结算」）。
                            let overridden = calib
                                .my_player_id
                                .map(|prev| prev != pid)
                                .unwrap_or(false);
                            if overridden {
                                state.identity_rule = "name_override".to_string();
                                state.side_calibration.my_cluster_base = 0;
                                state.cluster_mine.clear();
                            } else if state.identity_rule.is_empty() {
                                state.identity_rule = source.to_string();
                            }
                            // 先落候选：`effective_pid` 立即参与本帧分侧；写回段再持久化。
                            state.side_calibration.my_player_id = Some(pid);
                        }
                        let effective_pid = inferred_pid
                            .map(|(pid, _)| pid)
                            .or(calib.my_player_id);
                        if let Some(assigned) = assign_roster_sides(&roster.pets, effective_pid)
                        {
                            let mut entries = Vec::with_capacity(assigned.len());
                            for (is_my, slot, index) in assigned {
                                let pet = &roster.pets[index];
                                let resolved = query_pet_by_game_id(pet.conf_id as u32);
                                entries.push(RosterEntryRecord {
                                    side: if is_my { "my" } else { "enemy" }.to_string(),
                                    slot,
                                    cluster_id: pet.cluster_id,
                                    entity_id: pet.entity_id,
                                    conf_id: pet.conf_id,
                                    form_conf_id: pet.form_conf_id,
                                    name: resolved
                                        .as_ref()
                                        .map(|row| row.pet_name.clone())
                                        .unwrap_or_default(),
                                    form: resolved
                                        .as_ref()
                                        .map(|row| row.form_name.clone())
                                        .unwrap_or_default(),
                                    types: resolved
                                        .as_ref()
                                        .map(|row| {
                                            let mut types = vec![row.primary_type.clone()];
                                            if let Some(secondary) = row.secondary_type.clone() {
                                                if !secondary.is_empty() {
                                                    types.push(secondary);
                                                }
                                            }
                                            types
                                        })
                                        .unwrap_or_default(),
                                    hp: pet.hp,
                                    hp_max: pet.hp_max,
                                    state: pet.state,
                                    battled: pet.battled,
                                    player_id: pet.player_id,
                                    // ADR-405 D1/D6：每只使用汇总（f30 原值；空 = 未使用）。
                                    used_skills: pet
                                        .used_skills
                                        .iter()
                                        .map(|u| RosterUsedSkillRecord {
                                            id: u.id,
                                            count: u.count,
                                        })
                                        .collect(),
                                });
                            }
                            // 结算名单记录（`f6` 结算块命中）= 形态真值校准原料。
                            // **只记录不呈现**（用户 2026-10-23 口径）：`roster` 照常覆盖（保留既有
                            // 实时身份层语义），另存独立记录——跨局保留，不随下一局 0x3bc 边界丢失
                            // （结算帧常与新局首发帧同批到达，同批内先结算后边界是正常时序）。
                            if let Some(usec) = settle_usec_here {
                                if !entries.is_empty() {
                                    new_settle_records.push(SettleRecord {
                                        t_wall_usec: usec,
                                        roster: entries.clone(),
                                        // ADR-246 D14：结算块原文随记录落队（Android 上传用）。
                                        settle_json: Some(roster.settle_json()),
                                        epoch: state.game_epoch,
                                        my_player_id: state.side_calibration.my_player_id,
                                        // ADR-293：本局随机位/属性（结算帧自身没有 pet_type）。
                                        init_slots_json: state
                                            .battle_init_slots
                                            .as_ref()
                                            .map(protocol_wire::battle_init_slots::slots_json),
                                        // ADR-405 D6：共鸣魔法随结算记录落队（上传原料）。
                                        resonance_json: resonance_json_update
                                            .clone()
                                            .or_else(|| state.resonance_json.clone()),
                                        // ADR-405 D6：creature 全量快照（血脉/性格/技能面）。
                                        creature_json: {
                                            let lineup = serde_json::from_str::<serde_json::Value>(
                                                &state.creature_lineup_json,
                                            )
                                            .unwrap_or(serde_json::Value::Null);
                                            let round = serde_json::from_str::<serde_json::Value>(
                                                &state.creature_round_json,
                                            )
                                            .unwrap_or(serde_json::Value::Null);
                                            if lineup.is_null() && round.is_null() {
                                                None
                                            } else {
                                                Some(
                                                    serde_json::json!({
                                                        "lineup": lineup,
                                                        "round": round,
                                                    })
                                                    .to_string(),
                                                )
                                            }
                                        },
                                    });
                                }
                            }
                            new_roster = Some(entries);
                        }
                    }
                }

                // ── 0x3bc：首发名单（匹配握手期下发；开局即得双方 12 只，V22 定案：
                //    敌方 6 只此帧是**选人期唯一来源**——0x1316 敌方仅 1 只且要到战斗开局、
                //    0x132c 更晚。Android 此前只等 0x1316 ⇒ 名单恒晚于视觉 30s+ 的根因）──
                if header.msg_type == Some(protocol_wire::starter::STARTER_MSG_TYPE) {
                    let starter = protocol_wire::starter::extract_starter_lineup(
                        proto_region,
                        header.msg_type,
                    );
                    if starter.applicable &&
                        (!starter.my_pets.is_empty() || !starter.enemy_pets.is_empty())
                    {
                        if let Some(t_wall_usec) =
                            frame.clock.ts_at(packet.run_index, packet.stream_offset)
                        {
                            let my_json = starter.my_whitelist_json();
                            let enemy_json = starter.enemy_whitelist_json();
                            // ADR-183 批1 · S1：0x3bc = **新对局硬信号**（Windows
                            // `pipeline::process_starter` 同口径）——同名单签名且间隔 < 20s 的
                            // 重复推送（打开/刷新/确认各一帧）去重；否则 = 新局边界。
                            let sig = format!("{my_json}|{enemy_json}");
                            let duplicate = is_duplicate_starter(
                                pending_starter_sig.as_deref(),
                                pending_starter_at_usec,
                                &sig,
                                t_wall_usec,
                            );
                            if !duplicate {
                                // 本批内 0x3bc **之前**累积的数据属于上一局：整份丢弃。
                                // （跨批旧局数据由写回段的 `new_game_boundary` 统一清空。）
                                // 结算名单例外——它属于刚结束的那一局，保留进记录队列。
                                new_actions.clear();
                                new_action_keys.clear();
                                // ADR-189：旧局已收集的回合事件（含 deferred 重试）必须一并
                                // 丢弃；否则 `begin_new_game_epoch` reset 后旧事件会再次喂给
                                // 新局回合机（跨局串回合）。
                                round_events.clear();
                                hp_updates.clear();
                                energy_updates.clear();
                                new_roster = None;
                                new_skill_pools = None;
                                calibration_update = None;
                                latest_turn = None;
                                latest_lineup = None;
                                battle_first_update = None;
                                settle_update = None;
                                new_game_boundary = true;
                                starter_first_update = Some(t_wall_usec);
                            }
                            pending_starter_sig = Some(sig);
                            pending_starter_at_usec = Some(t_wall_usec);
                            if starter_first_update.is_none() && state.starter_first_usec.is_none()
                            {
                                starter_first_update = Some(t_wall_usec);
                            }
                            let opponent_nickname = starter
                                .opponent
                                .as_ref()
                                .map(|o| o.nickname.clone())
                                .filter(|n| !n.is_empty());
                            let opponent_role_id =
                                starter.opponent.as_ref().and_then(|o| o.role_id);
                            let candidate = LatestLineup {
                                my_whitelist_json: my_json,
                                enemy_whitelist_json: enemy_json,
                                t_wall_usec,
                                turn_hint: None,
                                walk_exact: starter.walk_exact,
                                note: format!("[0x3bc] {}", starter.note),
                                my_pets: starter.my_pets,
                                enemy_pets: starter.enemy_pets,
                                opponent_nickname,
                                opponent_role_id,
                            };
                            merge_lineup(&mut latest_lineup, candidate);
                        }
                    }
                    continue;
                }

                // ── 0x1316：名单（战斗开局帧；敌方渐进揭示） ──
                if header.msg_type != Some(protocol_wire::LINEUP_MSG_TYPE) {
                    continue;
                }
                let snapshot = protocol_wire::extract_lineup_snapshot(
                    proto_region,
                    header.msg_type,
                );
                // creature 形态级名单（Windows P:810-828）：0x1316 的 lineup creatures
                // **全量替换**两侧（含 entity 锚）；抽取失败/两侧皆空 ⇒ 不动旧值。
                {
                    let creatures = protocol_wire::battle_creatures::extract_lineup_creatures(
                        proto_region,
                        header.msg_type,
                    );
                    if creatures.applicable
                        && (!creatures.my.is_empty() || !creatures.enemy.is_empty())
                    {
                        // ADR-405 D6：阵容全量 JSON 留档（Android JSON 读面入口）。
                        creature_lineup_json_update = Some(
                            protocol_wire::battle_creatures::lineup_creatures_json(&creatures),
                        );
                        // ADR-338：开局阵容快照同样带 state.f91（特性未挂时 = 基础等级）。
                        for c in creatures.my.iter().chain(creatures.enemy.iter()) {
                            if let Some(lv) = c.live_level {
                                live_level_updates.push((c.entity_id, lv));
                            }
                        }
                        creature_my_update = Some(
                            creatures
                                .my
                                .iter()
                                .enumerate()
                                .map(|(i, c)| creature_slot(c, i))
                                .collect(),
                        );
                        creature_enemy_update = Some(
                            creatures
                                .enemy
                                .iter()
                                .enumerate()
                                .map(|(i, c)| creature_slot(c, i))
                                .collect(),
                        );
                        // ADR-255 D4（桌面 `f6026eb4f` 同口径）：`0x1316` 的 creature 块同样带
                        // `state.f2` 在场位（与 `0x131a` 同一 wrapper）。本帧有 `on_field=true`
                        // 的我方 creature ⇒ 立即确立出战位，**0 回合即可用**，不必等首帧
                        // `0x131a`（实机 20~30s，期间面板只能显示「待判定」）。
                        // 槽序 = 帧序（0x1316 全量 6 只，帧序=槽序）；敌方仍只认 roster 实体锚
                        // （`0x1316` 的敌方列表由 f6.6+f6.20 镜像合并，顺序不是槽序证据）。
                        if let Some(index) = creatures.my.iter().position(|c| c.on_field) {
                            let mut next = active_slot_update.unwrap_or([None, None]);
                            if next[0].is_none() {
                                next[0] = u64::try_from(index + 1).ok();
                                active_slot_update = Some(next);
                            }
                        }
                    }
                }
                // 帧级墙钟逐包反查（ADR-040 §4.4）；反查不到不猜、不填 0 ——
                // 该帧同时会被 `collect_session_events` 显式报错，故此处必然可得。
                let Some(t_wall_usec) =
                    frame.clock.ts_at(packet.run_index, packet.stream_offset)
                else {
                    continue;
                };
                merge_lineup(
                    &mut latest_lineup,
                    LatestLineup {
                        my_whitelist_json: snapshot.my_whitelist_json(),
                        enemy_whitelist_json: snapshot.enemy_whitelist_json(),
                        t_wall_usec,
                        // core 无引擎快照 ⇒ 回合号不可得（禁猜，L1-019）。
                        turn_hint: None,
                        walk_exact: snapshot.walk_exact,
                        note: snapshot.note,
                        my_pets: snapshot.my_pets,
                        enemy_pets: snapshot.enemy_pets,
                        // 对手资料只在 0x3bc 帧可得（见 `STARTER_FIELD_PLAYER` 注释）；
                        // 0x1316 不带，交由 `merge_lineup` 保留已得值。
                        opponent_nickname: None,
                        opponent_role_id: None,
                    },
                );
            }
        }

        // ---- 借用结束：物化 + 写回 state ----
        let frames_total = state.frames_total;
        let segments_total = state.segments_total;
        let flows_total = state.flow_order.len();
        let events_before = state.events.len();
        let events_emitted = new_events.len();
        let events_total = events_before + events_emitted;
        // 先序列化本批事件到 envelope（json! 立即序列化），之后可安全移动 new_events。
        let events_value = serde_json::to_value(&new_events)
            .unwrap_or_else(|_| serde_json::Value::Array(Vec::new()));
        // 全局 seq 续编（跨批单调；批内已按 t_wall 排序）。
        for (offset, event) in new_events.iter_mut().enumerate() {
            event.seq = (events_before + offset) as u64;
        }
        // 看门狗计数：本批解出的事件数（供 `key_events == 0` 判定）。
        state.key_events += events_emitted as u64;
        state.events.extend(new_events);
        state.emitted = events_total;
        if key_ready {
            // ── ADR-183 批1 · S1：新局边界 = **逐局语义态整份复位** ──
            // 这一处是「跨局串数据」的唯一复位点：动作去重键残留会让新局同技能施放被吞，
            // live_hp/live_energy 按簇 id（每局随机 1..6 / 401..406）跨局命中旧局精灵，
            // roster/skill_pools/side_calibration 会把上一局身份带进新局。
            // **不清传输层**（frames / processed_offsets / events / poll_cursor）：它们是跨局
            // 增量重放基础设施，清掉会导致重复产出事件；内存上界归 DBT-PROTO-021（S9）债务。
            if new_game_boundary {
                state.begin_new_game_epoch();
            }
            // 0x3bc 去重锚（同批多帧已依序更新到局部量）
            if let Some(sig) = pending_starter_sig {
                state.starter_last_sig = Some(sig);
            }
            if let Some(at) = pending_starter_at_usec {
                state.starter_last_at_usec = Some(at);
            }
            // 边界事实（首个帧钟；只落一次）
            if let Some(usec) = starter_first_update {
                state.starter_first_usec.get_or_insert(usec);
            }
            if let Some(usec) = battle_first_update {
                state.battle_first_usec.get_or_insert(usec);
            }
            if let Some(usec) = settle_update {
                state.settle_usec = Some(usec);
                state.cap_settle_seen = true;
                // ADR-306 W1：结算 = 对局结束（心跳转「非对局中」；下一局 0x3bc 重新起算）。
                state.capture_health.on_battle_boundary(usec);
            }
            // 出战位真值（只看已解析出的那一侧；另一侧保留原值，避免半帧覆盖成全 None）
            if let Some([my_slot, enemy_slot]) = active_slot_update {                if my_slot.is_some() {
                    state.active_slots[0] = my_slot;
                }
                if enemy_slot.is_some() {
                    state.active_slots[1] = enemy_slot;
                }
            }
            // ADR-313 P1：出战血脉写回（只覆盖本帧观测到的一侧）。
            if active_blood_update[0].is_some() {
                state.active_blood[0] = active_blood_update[0];
            }
            if active_blood_update[1].is_some() {
                state.active_blood[1] = active_blood_update[1];
            }
            // 结算名单记录（有界队列：只保留最近 4 局；跨局不清）
            if !new_settle_records.is_empty() {
                state.settle_records.extend(new_settle_records);
                const MAX_SETTLE_RECORDS: usize = 4;
                if state.settle_records.len() > MAX_SETTLE_RECORDS {
                    let drop_count = state.settle_records.len() - MAX_SETTLE_RECORDS;
                    state.settle_records.drain(0..drop_count);
                }
            }
            // 效果账：先删后加（同批内 REMOVE 后 ADD 是换 buff 的常见序列）
            for (cluster_id, effect_id) in effect_removals {
                if let Some(set) = state.active_effects.get_mut(&cluster_id) {
                    set.remove(&effect_id);
                    if set.is_empty() {
                        state.active_effects.remove(&cluster_id);
                    }
                }
            }
            for (cluster_id, effect_id) in effect_adds {
                state
                    .active_effects
                    .entry(cluster_id)
                    .or_default()
                    .insert(effect_id);
            }
            // ADR-198：本批 buff 快照统一应用（**在增量之后**：快照是帧末权威集合，
            // 卸下/驱散/偷取后的真实状态以它为准）。
            if let Some(weather) = buff_weather.take() {
                state.buff_ledger.apply_weather(weather);
            }
            for snapshot in &buff_snapshots {
                state.buff_ledger.apply_snapshot(snapshot);
            }
            // creature 形态级名单覆盖（0x1316 全量 / 0x131a 单侧非空才替换）
            if let Some(my) = creature_my_update {
                state.creature_my = my;
            }
            if let Some(enemy) = creature_enemy_update {
                state.creature_enemy = enemy;
            }
            // ADR-405 D6：全量 JSON / 共鸣原文（最近一帧覆盖；空批不动旧值）。
            if let Some(json) = creature_lineup_json_update {
                state.creature_lineup_json = json;
            }
            if let Some(json) = creature_round_json_update {
                state.creature_round_json = json;
            }
            if let Some(json) = resonance_json_update {
                state.resonance_json = Some(json);
            }
            // ADR-405 D6：共鸣使用动作去重合并（同 (pet,skill,state,upPet) 只留一条；上限 64）。
            for op in resonance_ops_update {
                let key = (op.skill_id, op.pet_id, op.state, op.up_pet_id);
                let dup = state.resonance_ops.iter().any(|e| {
                    (e.skill_id, e.pet_id, e.state, e.up_pet_id) == key
                });
                if !dup {
                    state.resonance_ops.push(op);
                }
            }
            if state.resonance_ops.len() > 64 {
                let drop_count = state.resonance_ops.len() - 64;
                state.resonance_ops.drain(0..drop_count);
            }
            // ADR-338：协议等级真值写回（entity 键；后到覆盖）。
            for (entity, lv) in live_level_updates {
                state.live_level.insert(entity, lv);
            }
            // 0x132c 诊断计数（本批累加；最近条目数取最后命中帧）
            if roster_frames_seen > 0 {
                state.roster_frames += roster_frames_seen;
                state.roster_last_len = roster_last_len_seen;
            }
            // 本批未读到新的 `0x1316` ⇒ 保留上一批的最新值（禁累积，也不清空）。
            if latest_lineup.is_some() {
                state.latest_lineup = latest_lineup;
            }
            // 计数口径：本批新帧的解密失败累加（增量后不再全量重算）。
            state.decrypt_fail += decrypt_fail;
            // 动作行：去重键落库 + 追加（上限 128，保最近；重放不会重复入列）。
            for dedup_key in new_action_keys {
                state.action_keys.insert(dedup_key);
            }
            // ── 回合状态机（ADR-094；**节奏门控** = Windows 3s poll tick 语义）──
            // 动作实时入桶并盖「进行中回合号 = round_no+1」（Windows「进行中回合」口径，
            // feed:1143）；boundary/poll 只在两种情况运行：距上次运行 ≥ 3s（ROUND_MACHINE_
            // TICK_US，Windows poll 每 3s 一拍——窗口内 hint 变化被折叠，强收条件
            // 「第 2 次变化」不会被逐帧喂爆），或结算/新局强制冲账。
            // 【教训登记】2026-10-24：曾改为逐帧 boundary ⇒ 观察粒度毫秒级，一回合内
            // hint 两次 +1 直接触发强收 ⇒ 回合被切碎（实机「错误又多起来」）。
            // Windows 的「变化点切回合」是 3s 窗口观察到的变化，不是帧级变化。
            if let Some(hint) = latest_turn {
                // 2026-11-14（ADR-345 批）：回合**回退** = 新局强信号（局内单调；0x3bc 与
                // 0x1316 均漏采时的最早可用信号）——清上一局名单缓存，敌方面板回到
                //「占位槽 + 逐回合揭示」正轨（桌面 note_turn_regression_new_game 同款；
                // `begin_new_game_epoch` 已清 last_turn_hint ⇒ 正常新局首帧不会误触发）。
                if state.last_turn_hint.is_some_and(|prev| hint < prev) {
                    state.latest_lineup = None;
                }
                state.last_turn_hint = Some(hint);
            }
            // ── 回合状态机（ADR-094 + ADR-189）──
            // 3s 窗口内折叠 hint 变化（防逐帧切碎）；**但窗口之间必须 poll**：
            // 旧实现整批只 poll 一次 ⇒ 协议晚到时一批含第 1/2 回合动作，全被冻结进
            // 同一个回合（用户 2026-10-25 实机「打完 2 回合面板才到、动作合并」的根因）。
            // 现在按动作墙钟每跨一个 3s 窗口就 boundary(上一窗口 hint)+poll；
            // 两个回合相隔 >3s 时会在下一回合首动作前收束上一回合。
            let tick_due = match (state.round_machine_run_usec, batch_clock_usec) {
                (Some(last), Some(now)) => now.saturating_sub(last) >= ROUND_MACHINE_TICK_USEC,
                (None, _) => true, // 首次见到帧即运行
                (_, None) => false,
            };
            let mut last_action_at: Option<u64> = None;
            let mut window_hint: Option<u32> = state.round_last_hint_event;
            let mut placed_rows = vec![false; new_actions.len()];
            let batch_action_count = new_actions.len();
            let batch_action_span_ms = match (new_actions.first(), new_actions.last()) {
                (Some(first), Some(last)) => {
                    last.t_wall_usec.saturating_sub(first.t_wall_usec) / 1000
                }
                _ => 0,
            };
            let mut window_splits = 0u32;
            if tick_due || settle_update.is_some() || new_game_boundary {
                if let Some(hint) = window_hint {
                    for decision in state.round_asm.boundary(Some(hint)) {
                        if let protocol_wire::round_assembly::Decision::Finalize {
                            round_no_after_increment,
                            ..
                        } = decision
                        {
                            freeze_round_bucket(&mut *state, round_no_after_increment);
                        }
                    }
                }
                if let Some(now) = batch_clock_usec {
                    state.round_machine_run_usec = Some(now);
                }
            }
            for event in round_events {
                match event {
                    RoundEvent::Hint(v) => {
                        // ADR-243 直落（2026-11-03 实机修复）：`0x131a.turn` 是**回合号**，
                        // 推进即上一回合结束 ⇒ 见到 Hint 立刻 boundary，不等 3s 窗口。
                        //
                        // 为什么必须当场判（根因）：旧实现只在「距上次 round_machine_run_usec
                        // ≥3s」或「同批两动作间隔 ≥3s」时才调 boundary，而 round_machine_run_usec
                        // 在**每批末尾无条件刷新**（批间隔 ~100-400ms）⇒ tick_due 几乎永不成立，
                        // Hint 变化只能靠 poll 的自然收束捎带，observed_hint 长期停在旧值。
                        // 实机（23127PN0CC 2026-11-03 20:33-20:37）：turn 已到 8 而收束回合数仍为
                        // 1——「回合动态全堆在回合 2」即此。
                        //
                        // 安全性：`RoundAssembler::boundary` 单调且幂等（同值/回退不产出决策、
                        // 已收束回合跳过），逐帧喂不会切碎回合——旧「3s 折叠」是为「hint 可能是
                        // 动作序号」设的防线，ADR-243 证明该前提不成立。
                        state.round_last_hint_event = Some(v);
                        window_hint = Some(v);
                        for decision in state.round_asm.boundary(Some(v)) {
                            if let protocol_wire::round_assembly::Decision::Finalize {
                                round_no_after_increment,
                                reason,
                            } = decision
                            {
                                let rows = state.round_current.len();
                                freeze_round_bucket(&mut *state, round_no_after_increment);
                                eprintln!(
                                    "[protocol-capture] 回合收束 → 回合 {}（{:?}·Hint 事件，桶内 {} 行；hint {}）",
                                    round_no_after_increment,
                                    reason,
                                    rows,
                                    v,
                                );
                            }
                        }
                    }
                    RoundEvent::Action {
                        side,
                        counts_as_action,
                        counter,
                        row,
                    } => {
                        let action_at = new_actions.get(row).map(|record| record.t_wall_usec);
                        if round_window_gap_reached(last_action_at, action_at) {
                            if let Some(now) = action_at {
                                window_splits = window_splits.saturating_add(1);
                                // 新 3s 窗口：先 boundary（Windows ⑤），再 poll 上一窗口动作
                                //（Windows ⑦）；两者都可能产出 Finalize。
                                if let Some(hint) = window_hint {
                                    for decision in state.round_asm.boundary(Some(hint)) {
                                        if let protocol_wire::round_assembly::Decision::Finalize {
                                            round_no_after_increment,
                                            ..
                                        } = decision
                                        {
                                            freeze_round_bucket(
                                                &mut *state,
                                                round_no_after_increment,
                                            );
                                        }
                                    }
                                }
                                for decision in state.round_asm.poll(window_hint) {
                                    if let protocol_wire::round_assembly::Decision::Finalize {
                                        round_no_after_increment,
                                        ..
                                    } = decision
                                    {
                                        freeze_round_bucket(
                                            &mut *state,
                                            round_no_after_increment,
                                        );
                                    }
                                }
                                state.round_machine_run_usec = Some(now);
                            }
                        }
                        // 行入未收束桶（收束时冻结为 round_no_after_increment；ADR-187 G1）。
                        // ADR-255 D5：轮转退场换人先试回填上一收束回合末；命中则**不计本回合行动**
                        // （桌面 `roundBridgeAction(side,false,false)` 同口径），避免污染本回合桥接判定。
                        let backfilled = match new_actions.get(row) {
                            Some(record) => {
                                if row < placed_rows.len() {
                                    placed_rows[row] = true;
                                }
                                // 脱离类回溯（2026-11-04 用户口径）：技能显式脱离（遁地/掩护/
                                // 泡沫幻影/恶意逃离/击鼓传花…）的换人行在回合末甚至下一帧才到，
                                // 必须归到**该技能所在回合**。判据 = 上一已收束回合内同侧存在
                                // 「脱离类施放」；**不设时间窗口**（换人是明确协议动作，不由墙钟猜）。
                                // 迅捷类（先换人后技能）不会命中：其上一回合末是同侧普通技能。
                                let detach_backfill = {
                                    let actor_side = row_actor_side(record, &state);
                                    record.kind == "switch"
                                        && record.from_cluster.is_some()
                                        && state.round_history.last().map(|bucket| {
                                            bucket.rows.iter().rev()
                                                .find(|r| {
                                                    r.kind == "cast"
                                                        && row_actor_side(r, &state) == actor_side
                                                })
                                                .and_then(|r| r.skill_name.as_deref())
                                                .map(protocol_wire::skill_classes_generated::is_detach_skill)
                                                .unwrap_or(false)
                                        }).unwrap_or(false)
                                };
                                let done = if detach_backfill {
                                    match state.round_history.last_mut() {
                                        Some(last) => {
                                            let mut row2 = record.clone();
                                            row2.turn = Some(last.round);
                                            last.rows.push(row2);
                                            true
                                        }
                                        None => false,
                                    }
                                } else {
                                    let current_empty = state.round_current.is_empty();
                                    backfill_rotation_switch(
                                        &mut state.round_history,
                                        current_empty,
                                        record,
                                    )
                                };
                                if !done {
                                    state.round_current.push(record.clone());
                                }
                                done
                            }
                            None => false,
                        };
                        if !backfilled {
                            state.round_asm.note_action(side, counts_as_action, counter);
                        }
                        last_action_at = action_at.or(last_action_at);
                    }
                }
            }
            // 本批最后一窗：poll 收束（双方均已行动）。
            for decision in state.round_asm.poll(window_hint) {
                if let protocol_wire::round_assembly::Decision::Finalize {
                    round_no_after_increment,
                    ..
                } = decision
                {
                    freeze_round_bucket(&mut *state, round_no_after_increment);
                }
            }
            // **批末兜底收束**（2026-11-03 实机二次修复）：无论 Hint 事件是否到达本批的
            // 事件流，只要本批见过的新回合号还没被判过边界，就按它收束一次。
            //
            // 为什么需要（第一版修复实测仍失效：turn=14 而 rounds=1）：`boundary` 在
            // `RoundEvent::Hint` 分支已改为当场调用，但实机仍未收束 ⇒ 说明该分支不是
            // 唯一入口（事件流可能被新局边界清空 / 该批未产出 Hint 事件）。批末兜底
            // 用本批**最终** `latest_turn` 再判一次，把「hint 到了但没人判」这条路彻底堵死。
            // 幂等：同值不再产出决策；已收束回合跳过。
            if let Some(hint) = latest_turn.or(state.round_last_hint_event) {
                let before = state.round_asm.state_snapshot();
                for decision in state.round_asm.boundary(Some(hint)) {
                    if let protocol_wire::round_assembly::Decision::Finalize {
                        round_no_after_increment,
                        reason,
                    } = decision
                    {
                        let rows = state.round_current.len();
                        freeze_round_bucket(&mut *state, round_no_after_increment);
                        eprintln!(
                            "[protocol-capture] 回合收束 → 回合 {}（{:?}·批末兜底，桶内 {} 行；hint {}）",
                            round_no_after_increment,
                            reason,
                            rows,
                            hint,
                        );
                    }
                }
                let after = state.round_asm.state_snapshot();
                if before.observed_hint != after.observed_hint
                    || before.round_no != after.round_no
                {
                    eprintln!(
                        "[protocol-capture] 回合机锚点 {} → {}（round_no {} → {}，本批 Hint 前值 {:?}）",
                        before.observed_hint.map(|v| v as i64).unwrap_or(-1),
                        after.observed_hint.map(|v| v as i64).unwrap_or(-1),
                        before.round_no,
                        after.round_no,
                        state.round_last_hint_event,
                    );
                }
            }
            if let Some(now) = batch_clock_usec {
                state.round_machine_run_usec = Some(now);
            }
            state.last_batch_action_count = batch_action_count;
            state.last_batch_action_span_ms = batch_action_span_ms;
            state.last_batch_window_splits = window_splits;
            // **ADR-306 W2 对账触发点不在这里**（2026-11-07 实机验收发现顺序缺陷）：
            // `ingest_batch` 结束时引擎**尚未**为本回合 step（平台是先收批、再调
            // `battle_step_both`）⇒ 此处对账恒得 Δ=-1，连续两回合就会误判失同步并降级。
            // 正确触发点 = 平台在引擎推进成功后显式调用 `session_desync_observe(round)`
            // （与 Windows `stepEngineBoth` 内调用同序）。判定仍在 Rust 单点。
            // 结算帧到达：延迟队列里的未定侧动作**全部放出**（不计行动，只补显示）。
            // 对局结束时身份仍未知也不该把动作丢掉——用户至少要看到「发生过什么」。
            if settle_update.is_some() && !state.pending_perform.is_empty() {
                for (record, _, _) in std::mem::take(&mut state.pending_perform) {
                    new_actions.push(record);
                }
            }
            if !new_actions.is_empty() {
                state.actions.extend(new_actions.iter().cloned());
                const MAX_PROTOCOL_ACTIONS: usize = 128;
                if state.actions.len() > MAX_PROTOCOL_ACTIONS {
                    let drop_count = state.actions.len() - MAX_PROTOCOL_ACTIONS;
                    state.actions.drain(0..drop_count);
                }
                // 结算放出的 pending 行没有对应 Action 事件（不计行动）⇒ 只补显示到
                // 当前桶；循环内已入桶的行不重复。
                for (index, record) in new_actions.iter().enumerate() {
                    if placed_rows.get(index).copied().unwrap_or(false) {
                        continue;
                    }
                    state.round_current.push(record.clone());
                }
            }
            // 协议身份层：最新 0x132c 名单覆盖（只留最新，禁累积）。
            if let Some(roster) = new_roster {
                // 段基反推（Windows feed:5388 同口径）：我方行簇号落在哪个段，那段就是我方基。
                if let Some(row) = roster.iter().find(|row| row.side == "my") {
                    state.side_calibration.my_cluster_base =
                        if row.cluster_id >= 400 { 401 } else { 1 };
                    // 账号 id 顺带落账（跨局持久由 Kotlin 侧负责；本进程内先立即可用）。
                    // **只接受名字交集推断出的身份**：帧序兜底（前 6 敌后 6 我）不代表身份真值，
                    // 写持久化会让下一局开局就带着错误身份（L1-019 + 防污染）。
                    if roster_identity_by_name
                        && state.side_calibration.my_player_id.is_none()
                        && row.player_id > 0
                    {
                        state.side_calibration.my_player_id = Some(row.player_id);
                    }
                    if state.identity_rule.is_empty() {
                        state.identity_rule = "roster".to_string();
                    }
                }
                if let Some(row) = roster.iter().find(|row| row.side == "enemy") {
                    if state.side_calibration.enemy_player_id.is_none() && row.player_id > 0 {
                        state.side_calibration.enemy_player_id = Some(row.player_id);
                    }
                }
                // ★ ADR-423 D3 / B68 段 1：供给位 conf 硬否决——供给簇（7-9/407-409）中
                // conf_id 与名单六槽（enter_lineup）conf 集重复的条目剔除，防「名单宠被登记
                // 成供给 / 7 号位重复」。供给位自身 7-9/407-409 不算名单行（不参与否决源）。
                let roster_conf_set: std::collections::HashSet<u64> = roster
                    .iter()
                    .filter(|r| {
                        // 名单行 = 非供给簇（簇号 1-6 / 401-406）
                        let c = r.cluster_id;
                        !((7..=9).contains(&c) || (407..=409).contains(&c))
                    })
                    .map(|r| r.conf_id)
                    .filter(|&id| id > 0)
                    .collect();
                let roster: Vec<_> = roster
                    .into_iter()
                    .filter(|r| {
                        let c = r.cluster_id;
                        let is_supply = (7..=9).contains(&c) || (407..=409).contains(&c);
                        if !is_supply {
                            return true;
                        }
                        // 供给位：conf 与名单重复 ⇒ 否决（剔除）
                        let vetoed = r.conf_id > 0 && roster_conf_set.contains(&r.conf_id);
                        if vetoed {
                            eprintln!(
                                "B68 供给 conf 否决：cluster={} conf={}",
                                r.cluster_id,
                                r.conf_id
                            );
                        }
                        !vetoed
                    })
                    .collect();
                state.roster = roster;
            }
            // 协议技能池：最新 0x131a 覆盖（只留最新，禁累积）。
            if let Some(pools) = new_skill_pools {
                state.skill_pools = pools;
            }
            // 实时 HP 真值覆盖（簇 → hp_after；只增不减地按最新观测）。
            for (cluster, hp) in hp_updates {
                state.live_hp.insert(cluster, hp);
            }
            // 实时能量真值覆盖（簇 → energy_after）。
            for (cluster, energy) in energy_updates {
                state.live_energy.insert(cluster, energy);
            }
            // 侧别校准覆盖（技能池 player_id × roster side）。
            //
            // **并集而非替换**（2026-10-24 修）：calibration_update 是「解析时而当时状态」的
            // 快照，若本批更早的 roster 段刚反推出段基（或声明确证了簇归属），整块覆盖会把
            // 新证据抹回 0（实机「明明名单到了却整局无侧别」的隐蔽根因）。
            if let Some(mut calibration) = calibration_update {
                if calibration.my_cluster_base == 0 {
                    calibration.my_cluster_base = state.side_calibration.my_cluster_base;
                }
                if calibration.my_player_id.is_none() {
                    calibration.my_player_id = state.side_calibration.my_player_id;
                }
                if calibration.enemy_player_id.is_none() {
                    calibration.enemy_player_id = state.side_calibration.enemy_player_id;
                }
                state.side_calibration = calibration;
            }
        }

        // Top-8 流诊断（按累计字节降序；gap = 快照含缺口）——先在宏外算好（json! 宏内
        // 不能携带泛型注解/复杂语句）。
        let mut flow_rows: Vec<(protocol_wire::FlowKey, u64, bool)> = state
            .flow_order
            .iter()
            .map(|key| {
                let bytes = state.flow_bytes.get(key).copied().unwrap_or(0);
                let gap = state
                    .flows_map
                    .get(key)
                    .map(|reas| !reas.snapshot().gaps.is_empty())
                    .unwrap_or(false);
                (key.clone(), bytes, gap)
            })
            .collect();
        flow_rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.dst.cmp(&b.0.dst)));
        let flows_top_rows: Vec<serde_json::Value> = flow_rows
            .iter()
            .take(8)
            .map(|(key, bytes, gap)| {
                serde_json::json!({
                    "dst": key.dst.to_string(),
                    "dport": key.dst_port,
                    "bytes": bytes,
                    "gap": gap,
                })
            })
            .collect();

        state.last_ingest_ms = ingest_started.elapsed().as_millis() as u64;
        let envelope = serde_json::json!({
            "events": events_value,
            "batch": {
                "frames_in": frames_in,
                "frames_total": frames_total,
                "segments_total": segments_total,
                "flows_total": flows_total,
                "events_total": events_total,
                "events_emitted": events_emitted,
                "direction_undetermined": direction_undetermined,
                "key_ready": key_ready,
                "ingest_ms": state.last_ingest_ms,
            },
            // 累计口径（增量采集后 = 全会话累计；旧全量重扫天然等于累计值，语义不变）
            "scan": {
                "frames": state.frames_total,
                "ipv4": state.stat_ipv4,
                "ipv6": state.stat_ipv6,
                "other_link": state.stat_other_link,
                "non_tcp": state.stat_non_tcp,
                "ip_fragments": state.stat_ip_fragments,
                "tcp_frames": state.stat_tcp_frames,
                "tcp_with_payload": state.stat_tcp_with_payload,
                "parse_errors": state.stat_parse_errors,
            },
            "be21": {
                "scanned_bytes": state.be21_scanned_bytes,
                "packets": state.be21_packets_total,
                "resync_events": state.be21_resync_total,
                "header_rejects": state.be21_header_rejects_total,
            },
            "pending_key_packets": state.pending_key_packets.len(),
            "pending_dropped": state.pending_dropped_total,
            // ADR-181 P1 流级诊断：抓到的是哪些流（端点/字节/缺口），用于判定
            // 「战斗服务器连接到底在不在 VPN 里」（不是名单帧丢失，而是流没进采集面）。
            "flows": flows_top_rows,
        });
        Ok(serde_json::to_string(&envelope).unwrap_or_else(|_| {
            concat!(
                r#"{"events":[],"batch":{"events_emitted":0,"key_ready":false},"#,
                r#""scan":{},"be21":{}}"#
            )
            .to_string()
        }))
    }

    /// 取回**最新一帧** `0x1316` 的白名单信封（**只含最新，禁累积**——同既有
    /// `extract_lineup_whitelist_json` 的「只注最新帧」语义）。
    ///
    /// 未读到过 `0x1316` ⇒ `None`（**不构造空信封兜底**：缺席即缺席，L1-019）。
    /// 空数组是合法值（协议侧读到空阵容），与 `None` 语义不同。
    pub fn poll_lineup_whitelist(&self) -> Option<WhitelistEnvelope> {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.latest_lineup.as_ref().map(|latest| WhitelistEnvelope {
            my_whitelist_json: latest.my_whitelist_json.clone(),
            enemy_whitelist_json: latest.enemy_whitelist_json.clone(),
            t_wall_usec: latest.t_wall_usec,
            turn_hint: latest.turn_hint,
            walk_exact: latest.walk_exact,
            note: latest.note.clone(),
            opponent_nickname: latest.opponent_nickname.clone().unwrap_or_default(),
            opponent_role_id: latest.opponent_role_id,
        })
    }

    /// 协议侧对齐证据**原始量**（形态对齐线 B1 契约 `ProtocolMisalignEvidenceInput`，L1-012）。
    ///
    /// 与 `poll_lineup_whitelist` 同源（同一帧），但**只输出原始量、不判三态**：
    /// 是否可比 / 是否失配由调用端拿引擎快照对账（协议 = 观测，引擎 = 规则，禁互替）。
    /// 未读到过 `0x1316` ⇒ `None`（不可比 ⇒ 调用端按 `incomparable` 处理）。
    pub fn poll_misalign_evidence(&self) -> Option<ProtocolMisalignEvidenceInput> {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state
            .latest_lineup
            .as_ref()
            .map(|latest| ProtocolMisalignEvidenceInput {
                t_wall_usec: latest.t_wall_usec,
                turn_hint: latest.turn_hint,
                observed_my_pets: latest.my_pets.clone(),
                observed_enemy_pets: latest.enemy_pets.clone(),
                walk_exact: latest.walk_exact,
            })
    }

    /// 取回**上次调用之后**新增的会话事件（JSON 数组；字段口径与 `ingest_batch` 的
    /// `events` 完全同源）。
    ///
    /// 游标与喂入侧的 `emitted` **解耦**：`ingest_batch` 已取走的事件不影响本游标。
    pub fn poll_session_events(&self) -> String {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let cursor = state.poll_cursor.min(state.events.len());
        let fresh: Vec<protocol_wire::SessionEvent> = state.events[cursor..].to_vec();
        state.poll_cursor = state.events.len();
        serde_json::to_string(&fresh).unwrap_or_else(|_| "[]".to_string())
    }

    /// 取回协议动作行（`0x130b` 选择 / `0x1322` 宣告；ADR-181 P1「回合动态」）。
    ///
    /// 出参 JSON 数组（字段名即 `ProtocolActionRecord`）：`turn` / `t_wall_usec` / `msg_type` /
    /// `skill_id` / `skill_name` / `special` / `describe`。去重后按到达序，容量上限 128。
    /// 名字依赖种子库；库未初始化时 `skill_name = null`（不猜）。
    pub fn protocol_actions_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let rows: Vec<serde_json::Value> = state
            .actions
            .iter()
            .map(|record| action_row_json(record, &state))
            .collect();
        serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
    }

    /// 取回**按回合分组的动作**（ADR-187 G1/G3 显示源；JSON 对象）。
    ///
    /// 契约（L1-012，Android `ProtocolCaptureProbe` 同名同义消费）：
    /// - `closed`：已收束回合数组（旧→新，最多 40），元素 `{round, rows:[行]}`；行结构与
    ///   `protocol_actions_json` 完全一致（含簇号 + 读取时重投影的 `direction/slot`）。
    /// - `current`：本回合（**未收束**）行数组——显示层单独成区，不混入已收束回合。
    /// - `round_no`：当前收束计数（= 已收束回合数）。
    ///
    /// 为什么必须按回合分组：Windows 的「回合动态」是**回合卡**（新在上 + `R{n}` 卡头），
    /// 平铺动作串无法表达「哪几条属于同一回合」（ADR-187 差距 G3）。
    pub fn protocol_rounds_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let render = |rows: &[ProtocolActionRecord], sort: bool| -> Vec<serde_json::Value> {
            // **已收束桶不再读时排序**（ADR-189）：桶在 finalize 冻结时已按 Windows
            // `mergeRoundBuckets` 排好；此后保持存储顺序，阵亡强换回溯插入到阵亡行之后
            // 才不会被重排。`current` 仍排序（诊断/未来显示扩展用）。
            let mut ordered: Vec<&ProtocolActionRecord> = rows.iter().collect();
            if sort {
                ordered.sort_by_key(|record| action_display_order(record));
            }
            ordered
                .into_iter()
                .enumerate()
                .map(|(index, record)| {
                    let mut value = action_row_json(record, &state);
                    // 行下标 = 人工修正的定位键（删除/移动/改名按它操作）。
                    value["index"] = serde_json::json!(index);
                    value
                })
                .collect()
        };
        let closed: Vec<serde_json::Value> = state
            .round_history
            .iter()
            .map(|bucket| {
                serde_json::json!({
                    "round": bucket.round,
                    "rows": render(&bucket.rows, false),
                })
            })
            .collect();
        // 诊断（2026-11-03）：回合机内部锚点随 JSON 下发——「回合动态堆在一个回合」时必须
        // 能一眼分清是「协议 turn 没到」（observedHint 不动）还是「到了但没触发收束」
        // （observedHint 前进而 roundNo 不动）。
        let asm = state.round_asm.state_snapshot();
        serde_json::to_string(&serde_json::json!({
            "closed": closed,
            "current": render(&state.round_current, true),
            "round_no": asm.round_no,
            "asm": {
                "roundNo": asm.round_no,
                "observedHint": asm.observed_hint,
                "lastFinalized": asm.last_finalized_round,
                "pendingActions": asm.pending_actions,
                "actedMy": asm.acted_my,
                "actedEnemy": asm.acted_enemy,
            },
        }))
        .unwrap_or_else(|_| "{}".to_string())
    }

    /// **人工修正一行回合动态**（ADR-187 G20）。
    ///
    /// 参数：`epoch`（对局纪元，来自 `protocol_session_json`/显示层；跨局过期对话框必须
    /// 拒绝，旧实现无纪元 ⇒ 新局同号回合可被误改）、`round`（0 = 本回合未收束桶；
    /// >0 = 已收束回合号）、`index`（**显示下标**，来自 `protocol_rounds_json` 的
    /// `index` 字段，已按 Windows 桶序排序）、`op` ∈ `delete` / `prev` / `next` /
    /// `set_text`、`text`（`set_text` 的新文案；空白 = 恢复自动文案；其余忽略）。
    ///
    /// 语义边界（必须与用户口径一致）：修正**只影响显示**（回合桶的行内容/归属），
    /// 不回写协议真值、不影响引擎、不写导出/账本；随新局清空。返回 `true` = 已应用。
    pub fn protocol_round_edit(
        &self,
        epoch: u64,
        round: u32,
        index: u32,
        op: String,
        text: Option<String>,
    ) -> bool {
        fn bucket_mut<'a>(
            state: &'a mut FlowCollectorState,
            round: u32,
        ) -> Option<&'a mut Vec<ProtocolActionRecord>> {
            if round == 0 {
                return Some(&mut state.round_current);
            }
            state
                .round_history
                .iter_mut()
                .find(|bucket| bucket.round == round)
                .map(|bucket| &mut bucket.rows)
        }
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if epoch != state.game_epoch {
            return false;
        }
        if round != 0
            && !state
                .round_history
                .iter()
                .any(|bucket| bucket.round == round)
        {
            return false;
        }
        let current_round = state.round_asm.state_snapshot().round_no + 1;
        let idx = index as usize;
        let record = {
            let Some(rows) = bucket_mut(&mut state, round) else {
                return false;
            };
            // 已收束桶的顺序 = finalize 冻结序（含阵亡强换回溯插入位置），**不得再排序**；
            // 只有当前未收束桶（round==0）按显示拼序排。旧实现按原始桶下标操作且全局重排
            // ⇒ 含回合末特性/回溯插入时删/移错行（ADR-187 G20 / ADR-189 定案）。
            if round == 0 {
                rows.sort_by_key(|record| action_display_order(record));
            }
            if idx >= rows.len() {
                return false;
            }
            match op.as_str() {
                "delete" => {
                    rows.remove(idx);
                    return true;
                }
                "set_text" => {
                    rows[idx].override_text = text.filter(|t| !t.trim().is_empty());
                    return true;
                }
                "prev" | "next" => rows.remove(idx),
                _ => return false,
            }
        };
        let target: Option<u32> = if op == "prev" {
            if round == 0 {
                state.round_history.last().map(|bucket| bucket.round)
            } else if round > 1 {
                Some(round - 1)
            } else {
                None // R1 没有上一回合（旧实现 saturating_sub 落到 0=当前桶，方向反了）
            }
        } else if round == 0 {
            None // 本回合不能「下移」到未来回合（旧实现只是原地追加桶尾）
        } else {
            let next = round + 1;
            if next == current_round {
                Some(0) // 0 = 当前未收束桶
            } else if state.round_history.iter().any(|bucket| bucket.round == next) {
                Some(next)
            } else {
                None
            }
        };
        let Some(target) = target else {
            // 目标回合不存在 ⇒ **原下标还原**（旧实现回填源桶尾：返回 false 但顺序已变）。
            if let Some(rows) = bucket_mut(&mut state, round) {
                let at = idx.min(rows.len());
                rows.insert(at, record);
            }
            return false;
        };
        let bucket_round = target;
        let Some(rows) = bucket_mut(&mut state, bucket_round) else {
            if let Some(rows) = bucket_mut(&mut state, round) {
                let at = idx.min(rows.len());
                rows.insert(at, record);
            }
            return false;
        };
        let mut record = record;
        record.turn = if bucket_round == 0 { None } else { Some(bucket_round) };
        rows.push(record);
        true
    }

    /// **加载跨端共享名字表**（ADR-212）：读取 `skill_id_alias.json`（与桌面同一份）。
    ///
    /// 采纳 `aliases ∪ traits`（`traits` 覆盖同 id），跳过 `unresolved` 内的 id；
    /// 只影响显示名（优先级低于用户修正）。返回条数；文件缺失/损坏 = 0（fail-open）。
    pub fn protocol_load_skill_names(&self, path: String) -> u32 {
        let names = load_global_skill_names(std::path::Path::new(&path));
        let count = names.len() as u32;
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.global_skill_names = names;
        count
    }

    /// **加载跨局展示修正**（ADR-189 / ADR-211）；返回有效条数。
    ///
    /// 文件由 App 私有目录提供；DB 就绪时按分级闸复核（已知 id 须图鉴名、未收录 id 保留
    /// 自定义名），未就绪时只做形状校验（写入时已过闸，启动早于种子库不能误删有效条目）。
    pub fn protocol_load_skill_name_corrections(&self, path: String) -> u32 {
        let path_buf = std::path::PathBuf::from(path);
        let (corrections, evidence) = load_corrections_from_file(&path_buf);
        let count = corrections.len() as u32;
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.skill_name_corrections = corrections;
        state.skill_name_evidence = evidence;
        state.correction_store_path = Some(path_buf);
        count
    }

    /// **保存一条跨局展示修正**（ADR-189）：闭集校验 + 持久化 + 审计（无证据面）。
    ///
    /// 只影响 `action_row_json` 的显示名；不写协议真值/引擎/账本/导出/统计/训练。
    pub fn protocol_set_skill_name_correction(
        &self,
        skill_id: u64,
        name: String,
    ) -> Result<bool, FfiFlowError> {
        self.set_skill_name_correction_impl(skill_id, name, None)?;
        Ok(true)
    }

    /// **保存一条跨局展示修正（带横幅证据）**（ADR-211 · 对齐桌面 ADR-210）。
    ///
    /// 返回 tier（`evidence` / `manual`）——由**写侧**用共享规则
    /// `battle_protocol::banner_evidence::derive_skill_name_tier` 派生，
    /// 客户端不能自称 evidence。
    ///
    /// 分级闸（取代 ADR-189 的"id 已知 + 名字在图鉴"双闭集）：
    /// - 已知 id ⇒ 名字仍须在图鉴闭集（防脏名）；
    /// - **未收录 id ⇒ 允许自定义名**（未收录技能的唯一修复路径），仅本机显示。
    pub fn protocol_set_skill_name_correction_with_evidence(
        &self,
        skill_id: u64,
        name: String,
        evidence_json: String,
    ) -> Result<String, FfiFlowError> {
        let evidence = parse_skill_name_evidence(&evidence_json);
        self.set_skill_name_correction_impl(skill_id, name, evidence)
    }

    /// 统一写入口（旧接口/新接口共用；`evidence=None` ⇒ tier=manual）。
    fn set_skill_name_correction_impl(
        &self,
        skill_id: u64,
        name: String,
        evidence: Option<SkillNameEvidence>,
    ) -> Result<String, FfiFlowError> {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() {
            return Err(FfiFlowError::Message(
                "修正名不能为空；清除请用清除接口".to_string(),
            ));
        }
        if trimmed.chars().count() > 32 {
            return Err(FfiFlowError::Message("修正名超过 32 字".to_string()));
        }
        if trimmed
            .chars()
            .any(|c| c.is_control() || is_zero_width_char(c))
        {
            return Err(FfiFlowError::Message(
                "修正名含控制/零宽字符".to_string(),
            ));
        }
        // ADR-211 分级闸：已知 id 须图鉴名；未收录 id 放开本机定名。
        if !correction_allowed(skill_id, &trimmed) {
            if !correction_target_known(skill_id) {
                return Err(FfiFlowError::Message(format!(
                    "未知技能/特性/共鸣魔法 id：{skill_id}"
                )));
            }
            return Err(FfiFlowError::Message(
                "修正名不在图鉴闭集（skills/traits/effects/extra/共鸣魔法）；未收录技能可自定名"
                    .to_string(),
            ));
        }
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let tier = battle_protocol::banner_evidence::derive_skill_name_tier(
            evidence.as_ref().map(|record| record.tail.as_str()),
            &trimmed,
        )
        .to_string();
        let record = SkillNameEvidence {
            tier: tier.clone(),
            tail: evidence.as_ref().map(|e| e.tail.clone()).unwrap_or_default(),
            raw: evidence.as_ref().map(|e| e.raw.clone()).unwrap_or_default(),
            observed_at_ms: evidence.as_ref().map(|e| e.observed_at_ms).unwrap_or(0),
            at: now_secs,
        };
        let (old_name, old_evidence, path, epoch, name_snapshot, evidence_snapshot) = {
            let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !state.skill_name_corrections.contains_key(&skill_id)
                && state.skill_name_corrections.len() >= 500
            {
                return Err(FfiFlowError::Message("修正表已满（500 条）".to_string()));
            }
            let old_name = state.skill_name_corrections.insert(skill_id, trimmed.clone());
            let old_evidence = state.skill_name_evidence.insert(skill_id, record);
            let path = state.correction_store_path.clone();
            let epoch = state.game_epoch;
            let name_snapshot = state.skill_name_corrections.clone();
            let evidence_snapshot = state.skill_name_evidence.clone();
            (
                old_name,
                old_evidence,
                path,
                epoch,
                name_snapshot,
                evidence_snapshot,
            )
        };
        if let Some(path) = path {
            if let Err(error) = save_corrections(&path, &name_snapshot, &evidence_snapshot) {
                // 持久化失败 ⇒ 回滚内存（名表 + 证据面），避免「本次会话生效、重启丢失」的静默分叉。
                let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                match old_name.clone() {
                    Some(previous) => {
                        state.skill_name_corrections.insert(skill_id, previous);
                    }
                    None => {
                        state.skill_name_corrections.remove(&skill_id);
                    }
                }
                match old_evidence {
                    Some(previous) => {
                        state.skill_name_evidence.insert(skill_id, previous);
                    }
                    None => {
                        state.skill_name_evidence.remove(&skill_id);
                    }
                }
                return Err(error);
            }
            append_correction_audit(
                &path,
                "set",
                skill_id,
                old_name.as_deref(),
                Some(trimmed.as_str()),
                epoch,
                Some(tier.as_str()),
            );
        }
        Ok(tier)
    }

    /// **清除一条跨局展示修正**（ADR-189 / ADR-211：连证据面一起清）；返回是否确有条目被清除。
    pub fn protocol_clear_skill_name_correction(&self, skill_id: u64) -> bool {
        let (old, old_evidence, path, epoch, name_snapshot, evidence_snapshot) = {
            let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let old = state.skill_name_corrections.remove(&skill_id);
            let old_evidence = state.skill_name_evidence.remove(&skill_id);
            let path = state.correction_store_path.clone();
            let epoch = state.game_epoch;
            let name_snapshot = state.skill_name_corrections.clone();
            let evidence_snapshot = state.skill_name_evidence.clone();
            (
                old,
                old_evidence,
                path,
                epoch,
                name_snapshot,
                evidence_snapshot,
            )
        };
        let Some(old) = old else {
            return false;
        };
        if let Some(path) = path {
            if save_corrections(&path, &name_snapshot, &evidence_snapshot).is_err() {
                // 持久化失败 ⇒ 恢复内存条目（避免 UI 显示已清除、重启后复活）。
                let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                state.skill_name_corrections.insert(skill_id, old);
                if let Some(evidence) = old_evidence {
                    state.skill_name_evidence.insert(skill_id, evidence);
                }
                return false;
            }
            append_correction_audit(
                &path,
                "clear",
                skill_id,
                Some(old.as_str()),
                None,
                epoch,
                None,
            );
        }
        true
    }

    /// 当前跨局修正表（JSON 对象 id→name；诊断/管理用）。
    pub fn protocol_skill_name_corrections_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::to_string(&state.skill_name_corrections)
            .unwrap_or_else(|_| "{}".to_string())
    }

    /// 取回最新 `0x132c` 名单（**协议身份层**：簇/confId → 物种名；JSON 数组）。
    ///
    /// 字段：`side`（`enemy`/`my`）/ `slot`(1..6) / `cluster_id` / `entity_id` / `conf_id` /
    /// `name` / `form` / `hp` / `hp_max` / `state` / `battled` / `player_id`。
    /// 名字依赖图鉴库；库未就绪时 `name`/`form` 为空串（不猜）。
    pub fn protocol_roster_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::to_string(&state.roster).unwrap_or_else(|_| "[]".to_string())
    }

    /// ADR-225 S-P2（2026-10-29）：**每局身份判定**（锚点 × roster）。
    ///
    /// 判定实现 = `protocol_wire::identity_verdict::judge_frame_identity` —— 与 Windows
    /// 桌面端、采集 Agent **同一份代码**（L1-003 / L1-016，禁各端复制判定）。
    ///
    /// - `anchor_player_id`：**Kotlin 侧持久化的游戏账号锚点**（0 = 未配置）。Android 没有
    ///   桌面那种 `assistant_own_identity.json`，锚点存 SharedPreferences，由 `:core:data`
    ///   读写；FFI 不落盘（平台差异，边界清晰）。
    /// - roster 取自内部 `0x132c` 缓存（`player_id` 去重、`>0`）。
    ///
    /// 返回 `identity_feed_json` 形状（camelCase，与 Windows 事件载荷同构）：
    /// 键 `mode`（participate/spectate/unknown）、`myPlayerId`、`anchor`、
    /// `needsBadgeProbe`、`sidePlayerIds` 数组；后三者为诊断/裁决输入，前两者为消费面。
    /// 注意：此段刻意不写**跨行**的反引号代码块——uniffi 会把本文档搬进 Kotlin KDoc，
    /// 而 KDoc 不接受跨行反引号（会报 `Closing bracket expected`，2026-10-30 实测）。
    ///
    /// 调用时机：`0x132c` 名单到达后一次（每局）；`needsBadgeProbe=true` 时由 Kotlin 侧
    /// 触发角标探测（ADR-225 AD-2），结果回灌 [`Self::protocol_judge_badge`]。
    pub fn protocol_judge_identity(&self, anchor_player_id: u64) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        judge_identity_for_roster(&state.roster, anchor_player_id)
    }

    /// ADR-225 AD-2（2026-10-29）：**角标裁决**（二义局用「角标 OCR 原文」定案）。
    ///
    /// - `anchor_player_id`：同 [`Self::protocol_judge_identity`]（用于回传 `anchor` 字段）；
    /// - `badge_text`：角标 OCR 原文。ADR-433 D1 容错口径：全角归一 + 保留字母，
    ///   剥字母精确 / 同位数编辑距离 1 / 连续注册号平局不判（`match_badge_to_sides`）。
    ///   角标**不在场不再直接判观战**——返回 unknown（观战由负向置信判定，见
    ///   `protocol_wire::identity_verdict::judge_identity`）。
    ///
    /// 返回形状同上（`mode` 为终态）。**本函数不写锚点**——「换号参战要不要把锚点改成
    /// 角标值」是产品决策（Windows 侧有 manual/badge 优先级规则），由 Kotlin 侧按
    /// 返回的 `mode=participate` + 原锚点差异自行决定是否持久化（保持 FFI 无副作用，L1-012）。
    pub fn protocol_judge_badge(&self, anchor_player_id: u64, badge_text: String) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        use protocol_wire::identity_verdict::{
            identity_feed_json, judge_badge_verdict, match_badge_to_sides, valid_side_ids,
        };
        let anchor = (anchor_player_id > 0).then_some(anchor_player_id);
        let sides_raw: Vec<u64> = state.roster.iter().map(|r| r.player_id).collect();
        let sides = valid_side_ids(&sides_raw);
        let badge = match_badge_to_sides(&badge_text, &sides);
        let verdict = judge_badge_verdict(badge.hit(), &sides);
        // 裁决是终态：`needsBadgeProbe` 恒 false（避免消费端再次触发探测循环）。
        identity_feed_json(verdict.identity, anchor, &sides, false)
    }

    /// 取回最新 `0x131a` 双方技能池（**协议真实携带技能**；JSON 数组）。
    ///
    /// 字段：`slot` / `side` / `cluster_id` / `name` / `form` / `player_id` /
    /// `equipped_ids` / `equipped_names`（名字缺失时数组可能短于 id）。
    pub fn protocol_skill_pools_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // **side/slot 读取时重算**（同动作行，2026-10-24）：技能池是逐帧存储的，而身份
        // （段基/player_id）可能之后才到——旧实现把写入时刻的 side/slot 固化进记录，
        // 身份后到也不会更新 ⇒ 面板技能面与引擎技能回写整场按错侧挂（实机「技能归属错」）。
        let rows: Vec<serde_json::Value> = state
            .skill_pools
            .iter()
            .map(|pool| {
                let (side, slot) = resolve_actor_side(
                    Some(pool.cluster_id),
                    &state.roster,
                    state.side_calibration,
                    &state.cluster_mine,
                );
                serde_json::json!({
                    "slot": slot.unwrap_or(pool.slot),
                    "side": if side.is_empty() { pool.side.clone() } else { side },
                    "cluster_id": pool.cluster_id,
                    "name": pool.name,
                    "form": pool.form,
                    "player_id": pool.player_id,
                    "equipped_ids": pool.equipped_ids,
                    "equipped_names": pool.equipped_names,
                })
            })
            .collect();
        serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
    }

    /// 取回**协议 buff 状态账**（ADR-198；JSON 契约见 `buff_state::BuffLedger::to_json`）。
    ///
    /// 协议 = 真值：每只精灵的 buff（层数 / 剩余回合 / 分类 / 隐藏）+ 特性 id/名 + 状态位。
    /// 前端消费优先级 = 本方法 > 旧 `active_effects`（层数恒 1）> 引擎 fieldState。
    /// 空账返回 `{"rev":1,"pets":[]}`（不是 null：前端无需分支）。
    pub fn protocol_buffs_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.buff_ledger.to_json()
    }

    /// 取回实时 HP 真值（`0x1324 et=4` 的权威 `hp_after`；JSON 数组）。
    ///
    /// 只输出**已有 live 更新**的条目（roster 的 hp 是结算帧快照，不能当战斗中血量）；
    /// `hp_max` 取 roster（真实上限）。字段：`side` / `slot` / `cluster_id` / `name` / `hp` / `hp_max` /
    /// `level`（ADR-338 当前有效等级 state.f91，roster entity 联表可得时才有值）。
    pub fn protocol_hp_json(&self) -> String {        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // **不依赖 roster**（2026-10-24 根修）：旧实现只遍历 `0x132c` 行 ⇒ 整局 roster 缺席时
        // 实时血/能一条都不产出，引擎真值注入（HP/出战位/阵亡）整链失效——用户看到的
        // 「场上精灵血量/出战位不对」有一半来自这里。现直接遍历观测到的簇，用与动作行
        // 同一侧别阶梯（roster > 实证簇归属 > player_id > 段基）定 (side, slot)；
        // 名字/hp_max 仍只有 roster 能给（缺席则留空，不猜）。
        let mut clusters: std::collections::BTreeSet<u64> = std::collections::BTreeSet::new();
        clusters.extend(state.live_hp.keys().copied());
        clusters.extend(state.live_energy.keys().copied());
        let entries: Vec<serde_json::Value> = clusters
            .into_iter()
            .filter_map(|cluster_id| {
                let hp = state.live_hp.get(&cluster_id).copied();
                let energy = state.live_energy.get(&cluster_id).copied();
                if hp.is_none() && energy.is_none() {
                    return None;
                }
                let (side, slot) = resolve_actor_side(
                    Some(cluster_id),
                    &state.roster,
                    state.side_calibration,
                    &state.cluster_mine,
                );
                let slot = slot?;
                if side.is_empty() {
                    return None;
                }
                let row = state.roster.iter().find(|row| row.cluster_id == cluster_id);
                Some(serde_json::json!({
                    "side": side,
                    "slot": slot,
                    "cluster_id": cluster_id,
                    "name": row.map(|r| r.name.clone()).unwrap_or_default(),
                    "hp": hp,
                    "hp_max": row.map(|r| r.hp_max).unwrap_or(0),
                    "energy": energy,
                    // ADR-338：当前有效等级（state.f91；经 roster 行 entity 联表——
                    // roster 缺席/该只未观测 ⇒ null，不猜簇↔实体对应）。
                    "level": row.and_then(|r| state.live_level.get(&r.entity_id).copied()),
                }))
            })
            .collect();
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".to_string())
    }

    /// 取回**对局边界事实**（显示生命周期状态机的唯一事实源；ADR-183 批1）。
    ///
    /// 出参 JSON 字段（全部为协议事实，Kotlin 只做状态迁移，不重新推导）：
    /// - `epoch`：对局纪元（0 = 本采集会话尚无对局；每个新局边界 +1，对齐 Windows `SEED_EPOCH`）；
    /// - `starter_usec`：本局首个 `0x3bc` 墙钟（微秒；`null` = 未收到）；
    /// - `battle_usec`：本局首个战斗帧（`0x131a` / `0x1324`）墙钟（微秒；`null` = 未开始）；
    /// - `settle_usec`：本局结算帧（`0x132c` 含 `f6` 结算块）墙钟（微秒；`null` = 未结算）；
    /// - `actions` / `roster` / `skill_pools` / `live_hp`：当前局各层条数（诊断用）。
    ///
    /// 显示侧不变量：`settle_usec` 非空 ⇒ 本局已结束，任何面板/浮窗都必须走 hide 通道收场
    /// （`0x132c` 是唯一结束源，视觉结算帧不作数——Windows F-55/F-84 同口径）。
    pub fn protocol_session_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // **簇 → 名字单源**（ADR-187 G10，先算好再进 json! 宏）：
        // roster 物种名 > creature 图鉴名（ADR-217 conf 反查）> 0x3bc 名单（按段槽数学）>
        // creature 帧内名（可能是玩家昵称——改名解不掉，故排最后）。
        let cluster_names: std::collections::BTreeMap<u64, String> = {
            let mut map: std::collections::BTreeMap<u64, String> =
                std::collections::BTreeMap::new();
            for row in &state.roster {
                if row.cluster_id > 0 && !row.name.is_empty() {
                    map.insert(row.cluster_id, row.name.clone());
                }
            }
            let base = state.side_calibration.my_cluster_base;
            if base != 0 {
                let enemy_base = if base == 1 { 401 } else { 1 };
                let lineup = state.latest_lineup.as_ref();
                for slot in 0..6usize {
                    let my_cluster = base + slot as u64;
                    if !map.contains_key(&my_cluster) {
                        let name = creature_slot_name(state.creature_my.get(slot))
                            .or_else(|| {
                                lineup
                                    .and_then(|l| l.my_pets.get(slot))
                                    .filter(|n| !n.is_empty())
                                    .cloned()
                            })
                            .or_else(|| creature_frame_name(state.creature_my.get(slot)));
                        if let Some(name) = name {
                            map.insert(my_cluster, name);
                        }
                    }
                    let enemy_cluster = enemy_base + slot as u64;
                    if !map.contains_key(&enemy_cluster) {
                        let name = creature_slot_name(state.creature_enemy.get(slot))
                            .or_else(|| {
                                lineup
                                    .and_then(|l| l.enemy_pets.get(slot))
                                    .filter(|n| !n.is_empty())
                                    .cloned()
                            })
                            .or_else(|| creature_frame_name(state.creature_enemy.get(slot)));
                        if let Some(name) = name {
                            map.insert(enemy_cluster, name);
                        }
                    }
                }
            }
            map
        };
        serde_json::json!({
            "epoch": state.game_epoch,
            "starter_usec": state.starter_first_usec,
            "battle_usec": state.battle_first_usec,
            "settle_usec": state.settle_usec,
            "my_active_slot": state.active_slots[0],
            "enemy_active_slot": state.active_slots[1],
            // **回合号（权威）= 收束计数**（ADR-094；hint 是动作序号，永不作回合号）
            "round_no": state.round_asm.state_snapshot().round_no,
            "round_acted_my": state.round_asm.state_snapshot().acted_my,
            "round_acted_enemy": state.round_asm.state_snapshot().acted_enemy,
            // hint 原值只作诊断（动作序号）
            "turn_hint": state.last_turn_hint,
            // **簇 → 名字单源**（ADR-187 G10）：roster 物种名 > 0x3bc 名单（按段槽数学）>
            // creature 槽序名。roster 整局缺席时，显示层靠这张表把簇翻译成名字；
            // 旧实现只有 Kotlin 侧「roster > creature 槽序 > 名单昵称」链，且 unknown 侧
            // 会错取敌方列表。
            "cluster_names": cluster_names,
            // creature 形态级名单（名单链第 2 优先级：roster 物种名缺席时补槽名）
            // creature 形态级名单（ADR-217：`conf_id` = creature `.15` 图鉴 conf，`pet_name` =
            // conf 反查名——改名解不掉的形态级身份；`name` 保留帧内昵称供视觉校准）。
            "creature_my": state.creature_my.iter().map(|c| serde_json::json!({
                "name": c.name, "entity_id": c.entity_id,
                "conf_id": c.conf_id, "pet_name": c.pet_name,
                // ADR-255 D1：技能面按「这一只」直读（空 = 帧内无该字段，消费端回落簇面）。
                "carried_skill_ids": c.carried_skill_ids,
            })).collect::<Vec<_>>(),
            "creature_enemy": state.creature_enemy.iter().map(|c| serde_json::json!({
                "name": c.name, "entity_id": c.entity_id,
                "conf_id": c.conf_id, "pet_name": c.pet_name,
                "carried_skill_ids": c.carried_skill_ids,
            })).collect::<Vec<_>>(),
            // ADR-405 D6：creature 全量配置面（血脉/性格/种子/六维/技能池/动态回合态）。
            // `CreatureSlot` record 不扩（避免绑定与 .so 同批重生成）⇒ JSON 面是唯一入口；
            // 消费方需按 `sources`/缺键自行降级（L1-019）。
            "creatureFull": {
                "lineup": serde_json::from_str::<serde_json::Value>(&state.creature_lineup_json)
                    .unwrap_or(serde_json::Value::Null),
                "round": serde_json::from_str::<serde_json::Value>(&state.creature_round_json)
                    .unwrap_or(serde_json::Value::Null),
            },
            // ADR-405 D6：队伍共鸣魔法（f35；None = 本局未观测）。
            "resonance": state
                .resonance_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok()),
            // ADR-405 D6：共鸣使用动作（0x130c magic_op；去重后按出现序）。
            "resonanceOps": serde_json::from_str::<serde_json::Value>(
                &protocol_wire::resonance::resonance_ops_json(&state.resonance_ops),
            )
            .unwrap_or(serde_json::Value::Null),
            // 生效效果账（簇 → 效果名；层数未解析 = 恒 1，DBT-PROTO-026）
            // 生效效果账（簇 → 效果名；层数未解析 = 恒 1，DBT-PROTO-026）。
            // `side`/`slot` 由同一侧别阶梯给出（2026-10-24）：roster 缺席时仍可挂到槽位，
            // 旧契约只带 cluster_id ⇒ 消费端只能靠 roster 反查，整局无 roster = 状态栏空。
            "effects": state.active_effects.iter().flat_map(|(cluster_id, ids)| {
                let (side, slot) = resolve_actor_side(
                    Some(*cluster_id),
                    &state.roster,
                    state.side_calibration,
                    &state.cluster_mine,
                );
                ids.iter().map(move |id| serde_json::json!({
                    "cluster_id": cluster_id,
                    "side": side,
                    "slot": slot,
                    "effect_id": id,
                    "name": protocol_wire::effect_names_generated::effect_name(*id as u32).unwrap_or(""),
                    "stacks": 1,
                }))
            }).collect::<Vec<_>>(),
            // 0x132c 诊断：帧数 + 最近一帧条目数（0 帧 = 帧没进来；有帧但 <12 = 被条数门槛丢弃）
            "roster_frames": state.roster_frames,
            "roster_last_len": state.roster_last_len,
            // 身份/侧别（2026-10-24）：账号 player_id（跨局持久由 Kotlin 负责）+ 段基 +
            // 判定来源（roster / declared / pool / heuristic）——「敌我错位」类问题一眼定位。
            "my_player_id": state.side_calibration.my_player_id,
            "enemy_player_id": state.side_calibration.enemy_player_id,
            "my_cluster_base": state.side_calibration.my_cluster_base,
            "identity_rule": state.identity_rule,
            // ADR-476：`0x1316` 双方玩家身份（只读观测面）。观战端对局中取对手 uin 的来源；
            // `is_observer` = null 表示帧内无该字段（不猜）；`*_source` 如实标注回退路径。
            "battle_players": state
                .battle_players
                .as_ref()
                .and_then(|p| serde_json::from_str::<serde_json::Value>(&p.to_json()).ok()),
            // 身份锚可观测性（2026-10-24）：声明缓冲条数（0 = 0x130b 没解出技能 id 或没收到；
            // >0 但 rule 仍空 = 声明与施放没对上/双方同技能无法判别）。
            "declared_buf": state.my_declared_skills.len(),
            // 未定侧延迟队列条数（>0 = 身份还没到、动作在等；结算时全部放出）
            "pending_perform": state.pending_perform.len(),
            "actions": state.actions.len(),
            // 晚到批诊断（ADR-189）：最近一批动作数 / 墙钟跨度 / 触发 3s 窗口拆分次数。
            // span 大 + 动作多 = 协议晚到；window_splits>0 = 本次批内已拆回合。
            "batch_actions": state.last_batch_action_count,
            "batch_span_ms": state.last_batch_action_span_ms,
            "window_splits": state.last_batch_window_splits,
            "roster": state.roster.len(),
            "skill_pools": state.skill_pools.len(),
            "live_hp": state.live_hp.len(),
        })
        .to_string()
    }

    /// **通道健康快照**（ADR-306 W1；三态 + 原因码，唯一实现在 `protocol_wire::capture_health`）。
    ///
    /// 消费纪律（L1-019）：`dead` 态下**禁止**渲染「对账：无差异」这类两边全空的平凡真；
    /// `degraded` 态必须显式标注通道降级，不得让面板看起来一切正常。
    pub fn capture_health_json(&self) -> String {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.capture_health.snapshot_json(now_usec())
    }

    /// **对局场景提示喂送**（ADR-306 W1）：平台信号（视觉战斗帧 / 进程前台 / 阶段机）。
    ///
    /// **不是真值**（L1-020）：只用于「该不该报警」，不写任何游戏字段。
    /// `false` = 平台确认已离开对局界面 ⇒ 立即退出判定（不等过期，避免误挂横幅）。
    pub fn capture_health_scene(&self, scene_battle: bool) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let now = now_usec();
        if scene_battle {
            state.capture_health.on_scene_battle(now);
        } else {
            state.capture_health.clear_scene(now);
        }
    }

    /// 取回**结算名单记录**（`0x132c` 含结算块的 12 只；JSON 数组，形态真值校准）。
    ///
    /// **只记录不呈现**（用户 2026-10-23 口径）：消费方是记录面（对局账本/回放），
    /// 任何面板/浮窗不得因它重开。有界队列（最近 4 局），跨局边界不清。
    /// 字段：`t_wall_usec` + `roster`（同 `protocol_roster_json` 条目结构，展示位已排除）。
    pub fn protocol_settle_roster_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let records: Vec<serde_json::Value> = state
            .settle_records
            .iter()
            .map(|record| {
                serde_json::json!({
                    "t_wall_usec": record.t_wall_usec,
                    "roster": record.roster,
                })
            })
            .collect();
        serde_json::to_string(&records).unwrap_or_else(|_| "[]".to_string())
    }

    /// ADR-246 D14：结算记录**含结算块原文**（Android `pvp-battle-records` 上传原料）。
    ///
    /// 每条 = `{t_wall_usec, epoch, my_player_id, settle, roster}`：
    /// - `settle` = `0x132c f6` 结算块（resultCode/battleId/realPvp/rankStars/使用汇总）；
    /// - `roster` = 该帧 12 只（展示位已排除）。
    /// 有界队列（最近 4 局）与 `protocol_settle_roster_json` 同源；只读不呈现。
    pub fn protocol_settle_json(&self) -> String {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let records: Vec<serde_json::Value> = state
            .settle_records
            .iter()
            .map(|record| {
                let settle = record
                    .settle_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
                // ADR-293：本局 0x1316 逐槽元数据（随机位/属性；None = 缺帧不猜）。
                let init_slots = record
                    .init_slots_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
                serde_json::json!({
                    "t_wall_usec": record.t_wall_usec,
                    "epoch": record.epoch,
                    "my_player_id": record.my_player_id,
                    "settle": settle,
                    "roster": record.roster,
                    "init_slots": init_slots,
                    // ADR-405 D6：队伍共鸣魔法（f35 原文解析；None = 未观测）。
                    "resonance": record
                        .resonance_json
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok()),
                    // ADR-405 D6：creature 全量快照（`{lineup,round}`；None = 本局未采到）。
                    "creatures": record
                        .creature_json
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok()),
                })
            })
            .collect();
        serde_json::to_string(&records).unwrap_or_else(|_| "[]".to_string())
    }

    /// 采集状态机（字面量对齐线 B1 契约 `ProtocolFeedPayload.status`）。
    ///
    /// 判定顺序（全为**事实判定**，无猜测）：
    /// 1. 尚未喂入任何帧 ⇒ `idle`（未开工，不是降级）；
    /// 2. 有帧但会话密钥不可得 ⇒ `degraded` / `key_missing`（无法解密 ⇒ 协议流不可用）；
    /// 3. 有帧体长度不符（结构层判定非密文）⇒ `degraded` / `decrypt_fail`；
    /// 4. 其余 ⇒ `running`。
    ///
    /// 降级不代表视觉流受影响（双流解耦，ADR-040 §7.4 第 5 条）：调用端据本值
    /// **不注入**白名单即可，行为回退全量匹配。
    pub fn degraded_status(&self) -> CaptureStatus {
        let state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if state.frames_total == 0 {
            return CaptureStatus {
                status: "idle".to_string(),
                degraded_reason: None,
            };
        }
        if state.key.is_none() {
            return CaptureStatus {
                status: "degraded".to_string(),
                degraded_reason: Some("key_missing".to_string()),
            };
        }
        if state.decrypt_fail > 0 {
            return CaptureStatus {
                status: "degraded".to_string(),
                degraded_reason: Some("decrypt_fail".to_string()),
            };
        }
        CaptureStatus {
            status: "running".to_string(),
            degraded_reason: None,
        }
    }
}

// ══════════════════════════════════════════════
//  阵容码编解码契约（ADR-064 D2：Android 经 UniFFI 运行时消费）
// ══════════════════════════════════════════════
//
// 协议单一实现 = `core/lineup-code`（ADR-064 D1：填充式 Base64 / 精灵段与整码编解码 /
// DJB2 哈希 / 备注解析 / 性格·血脉·属性·共鸣魔法·随机槽枚举表）。本区**只做形态转换**：
//
// - UniFFI 不支持借用返回（`&'static str` / `&'static [..]`）与 tuple 切片，故一律转 owned
//   形态（`String` / `Vec<Record>`）；枚举表用显式 `#[derive(uniffi::Record)]` 结构体导出，
//   端侧一次性懒加载为 Map（禁止端侧硬编码表，L1-018）。
// - Kotlin `LineupCode.kt` 随之降级为薄壳：仅做 record ↔ data class 映射（ADR-064 D2）。
// - 命名统一 `lineup_` 前缀（生成 Kotlin 名 = `lineupXxx`，与识别域 `recognizeLineup` 区分）。

/// 阵容码单只精灵（FFI 形态，ADR-064 D2）。
#[derive(uniffi::Record)]
pub struct FfiLineupPet {
    /// 游戏精灵基础配置 ID（对应本地 `pokedex_no`；随机精灵为 `10000 + unit_type` 哨兵）。
    pub base_conf_id: i32,
    /// 游戏血脉 ID。
    pub blood_id: i32,
    /// 游戏性格 ID。
    pub nature_id: i32,
    /// 个体值加点属性类型列表（**PERCENT 枚举 79..=84**；空 = 无加点）。
    pub iv_attributes: Vec<i32>,
    /// 技能 ID 列表（4 个，`0` = 空槽位；随机精灵为 4 个随机技能哨兵）。
    pub skill_ids: Vec<i32>,
    /// 性格正面属性类型（**非 PERCENT 枚举 1..=6**；码内 `"0000"` 段解码为 `3380`）。
    pub pos_attr_type: i32,
    /// 性格负面属性类型（**非 PERCENT 枚举 1..=6**；码内 `"0000"` 段解码为 `3380`）。
    pub neg_attr_type: i32,
}

impl From<lineup_code::DecodedPetInfo> for FfiLineupPet {
    fn from(pet: lineup_code::DecodedPetInfo) -> Self {
        Self {
            base_conf_id: pet.base_conf_id,
            blood_id: pet.blood_id,
            nature_id: pet.nature_id,
            iv_attributes: pet.iv_attributes,
            skill_ids: pet.skill_ids,
            pos_attr_type: pet.pos_attr_type,
            neg_attr_type: pet.neg_attr_type,
        }
    }
}

impl From<FfiLineupPet> for lineup_code::DecodedPetInfo {
    fn from(pet: FfiLineupPet) -> Self {
        Self {
            base_conf_id: pet.base_conf_id,
            blood_id: pet.blood_id,
            nature_id: pet.nature_id,
            iv_attributes: pet.iv_attributes,
            skill_ids: pet.skill_ids,
            pos_attr_type: pet.pos_attr_type,
            neg_attr_type: pet.neg_attr_type,
        }
    }
}

/// 解码后的阵容（FFI 形态，ADR-064 D2）。
#[derive(uniffi::Record)]
pub struct FfiLineupDecoded {
    /// 阵容码版本号。
    pub version: i32,
    /// 码内宠物数量（含空槽位；3v3 长度变体下仍为**码内 petNum 字符值**）。
    pub pet_num: i32,
    /// 解码后的宠物列表（**已跳过空槽位**，故长度可能小于 `pet_num`）。
    pub pets: Vec<FfiLineupPet>,
    /// 共鸣魔法道具 ID（`None` = 不携带；码内 `"0000"` 段）。
    pub magic_id: Option<i32>,
    /// 队伍类型。
    pub team_type: i32,
}

impl From<lineup_code::DecodedLineup> for FfiLineupDecoded {
    fn from(lineup: lineup_code::DecodedLineup) -> Self {
        Self {
            version: lineup.version,
            pet_num: lineup.pet_num,
            pets: lineup.pets.into_iter().map(Into::into).collect(),
            magic_id: lineup.magic_id,
            team_type: lineup.team_type,
        }
    }
}

impl From<FfiLineupDecoded> for lineup_code::DecodedLineup {
    fn from(lineup: FfiLineupDecoded) -> Self {
        Self {
            version: lineup.version,
            pet_num: lineup.pet_num,
            pets: lineup.pets.into_iter().map(Into::into).collect(),
            magic_id: lineup.magic_id,
            team_type: lineup.team_type,
        }
    }
}

/// 编码输入（FFI 形态；允许**显式空槽位**，含中间槽位）。
#[derive(uniffi::Record)]
pub struct FfiLineupToEncode {
    /// 阵容码版本号。
    pub version: i32,
    /// 待编码槽位数（编码时钳制到 `1..=6`）。
    pub pet_num: i32,
    /// 各槽位宠物（`None` = 空槽 → 精灵段 35 个 `0`、属性段 `"0000"`）。
    pub pets: Vec<Option<FfiLineupPet>>,
    /// 共鸣魔法道具 ID（`None` → `"0000"`）。
    pub magic_id: Option<i32>,
    /// 队伍类型。
    pub team_type: i32,
}

/// 阵容码备注行条目（精灵名 + 备注技能名列表）。
#[derive(uniffi::Record)]
pub struct FfiLineupCommentEntry {
    /// 精灵名（备注行 `# 精灵名：…` 的精灵名，已 trim）。
    pub pet_name: String,
    /// 备注中 `{…}` 内的技能名列表（按 `、` / `,` 切分并 trim，空项剔除）。
    pub skill_names: Vec<String>,
}

impl From<lineup_code::PetCommentEntry> for FfiLineupCommentEntry {
    fn from(entry: lineup_code::PetCommentEntry) -> Self {
        Self {
            pet_name: entry.pet_name,
            skill_names: entry.skill_names,
        }
    }
}

/// 性格的增益 / 减益属性对（FFI 形态；tuple 不可作 FFI 返回，故显式成 record）。
#[derive(uniffi::Record)]
pub struct FfiLineupNatureModifier {
    /// 增益属性 stat key（如 `attack`）。
    pub increase: String,
    /// 减益属性 stat key（如 `magicAttack`）。
    pub decrease: String,
}

/// 性格表行：`(id, 中文名, 增益 stat key, 减益 stat key)`，`id ∈ 1..=30`。
#[derive(uniffi::Record)]
pub struct FfiLineupNatureRow {
    /// 游戏性格 ID。
    pub id: i32,
    /// 性格中文名（如「固执」）。
    pub name: String,
    /// 增益属性 stat key。
    pub increase: String,
    /// 减益属性 stat key。
    pub decrease: String,
}

/// 血脉表行：`(id, 中文血脉名, 属性英文枚举名 / leader)`，`id ∈ 2..=19`。
#[derive(uniffi::Record)]
pub struct FfiLineupBloodRow {
    /// 游戏血脉 ID（`0`/`1` = 无血脉，不在表内）。
    pub id: i32,
    /// 中文血脉名（如「地系血脉」；CORR-LINEUP-001：= 属性中文名 +「系血脉」）。
    pub name: String,
    /// 属性英文枚举名（`leader` = 首领血脉）。
    pub element: String,
}

/// 属性编码空间表行：`(游戏属性类型, 本地属性 stat key)`。
///
/// 两套表**不可混用**：PERCENT（79..=84）用于 `natureData` 段（IV 加点），
/// 非 PERCENT（1..=6）用于 `posAttr`/`negAttr` 段（性格 ±属性）。
#[derive(uniffi::Record)]
pub struct FfiLineupAttrRow {
    /// 游戏属性类型 ID。
    pub attr_type: i32,
    /// 本地属性 stat key（如 `magicAttack`）。
    pub stat: String,
}

/// 共鸣魔法表行：`(本地枚举名, 道具 itemId)`。
#[derive(uniffi::Record)]
pub struct FfiLineupMagicRow {
    /// 本地枚举名（如 `photosynthesisHeal`）。
    pub name: String,
    /// 道具 itemId（即阵容码 `magicId` 段引用的值）。
    pub item_id: i32,
}

/// 游戏 `unit_type` 表行：`(unit_type, 属性英文枚举名)`，随机精灵槽位解码用。
#[derive(uniffi::Record)]
pub struct FfiLineupUnitTypeRow {
    /// 游戏 `unit_type`（占位值 0/1/7/21/22 无属性语义，不在表内）。
    pub unit_type: i32,
    /// 属性英文枚举名（如 `grass`）。
    pub element: String,
}

/// 阵容码分段 API 错误（ADR-063 D7 严格化口径）。
///
/// 消息体 = `LineupCodeError` 的 Display 文案，与 Kotlin / TS 两端异常文案**逐字一致**
/// （非法字符：`阵容码含非法字符: 'x'`；段长不足：`阵容码段长度不足: …`）。
/// 整码 API [`lineup_decode_code`] 不抛错，一切非法折叠为 `None`（两端「格式无效」链路）。
#[derive(Debug, uniffi::Error)]
pub enum FfiLineupCodeError {
    /// 非法字符 / 段长度不足（消息透传调用方）。
    Message(String),
}

impl std::fmt::Display for FfiLineupCodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FfiLineupCodeError::Message(m) => write!(f, "{m}"),
        }
    }
}

/// `LineupCodeError` → FFI 错误（消息取 Display 文案，端侧重建同文案异常）。
fn ffi_lineup_code_error(err: lineup_code::LineupCodeError) -> FfiLineupCodeError {
    FfiLineupCodeError::Message(err.to_string())
}

/// 解码阵容码（支持纯码 / 游戏复制的含 `#` 备注全文；任何非法 → `None`，零 panic）。
#[uniffi::export]
fn lineup_decode_code(encoded_str: String) -> Option<FfiLineupDecoded> {
    lineup_code::decode_lineup_code(&encoded_str).map(Into::into)
}

/// 编码阵容信息为阵容码字符串（与 [`lineup_decode_code`] 互为逆操作；空槽位只落在尾部）。
#[uniffi::export]
fn lineup_encode_code(lineup: FfiLineupDecoded) -> String {
    lineup_code::encode_lineup_code(&lineup.into())
}

/// 编码阵容信息为阵容码字符串（支持**显式空槽位**，含中间槽位）。
#[uniffi::export]
fn lineup_encode_code_with_slots(lineup: FfiLineupToEncode) -> String {
    let pets: Vec<Option<lineup_code::DecodedPetInfo>> = lineup
        .pets
        .into_iter()
        .map(|slot| slot.map(Into::into))
        .collect();
    lineup_code::encode_lineup_code_with_slots(&lineup_code::LineupToEncode {
        version: lineup.version,
        pet_num: lineup.pet_num,
        pets,
        magic_id: lineup.magic_id,
        team_type: lineup.team_type,
    })
}

/// 解码单只精灵（35 字符精灵段 + 4 字符属性段）；段长不足 → 错误（不 panic）。
#[uniffi::export]
fn lineup_decode_pet_info(pet: String, attr: String) -> Result<FfiLineupPet, FfiLineupCodeError> {
    lineup_code::decode_pet_info(&pet, &attr)
        .map(Into::into)
        .map_err(ffi_lineup_code_error)
}

/// 编码单只精灵（35 字符）；`None` 或 `baseConfId == 0` → 35 个 `0`（空槽位）。
#[uniffi::export]
fn lineup_encode_pet_info(pet: Option<FfiLineupPet>) -> String {
    lineup_code::encode_pet_info(pet.map(Into::into).as_ref())
}

/// 数字 → 指定长度的填充式 Base64 字符串（负数钳 0）。
#[uniffi::export]
fn lineup_encode_filled_base64(num: i32, required_bits: i32) -> String {
    lineup_code::encode_filled_base64(num, required_bits.max(0) as usize)
}

/// 填充式 Base64 字符串 → 数字；字母表外字符 → 错误（ADR-063 D7，不再静默返回 0）。
#[uniffi::export]
fn lineup_decode_filled_base64(encoded_str: String) -> Result<i32, FfiLineupCodeError> {
    lineup_code::decode_filled_base64(&encoded_str).map_err(ffi_lineup_code_error)
}

/// 阵容码短哈希（DJB2 32 位，i32 溢出语义；空 / 全空白 → `empty` 哨兵）。
#[uniffi::export]
fn lineup_hash_code(code: String) -> String {
    lineup_code::hash_lineup_code(&code)
}

/// 解析阵容码备注条目（按出场顺序，**不按名去重**；好友对战 4×同精灵依赖位序对齐）。
#[uniffi::export]
fn lineup_parse_comment_entries(full_code: String) -> Vec<FfiLineupCommentEntry> {
    lineup_code::parse_pet_comment_entries(&full_code)
        .into_iter()
        .map(Into::into)
        .collect()
}

/// 解析 `精灵名 → 技能名列表` 索引（同名后者覆盖前者）。
///
/// 返回**键序稳定**（字典序）的条目列表：Kotlin `LineupCode.kt` 的口面按
/// [`lineup_parse_comment_entries`] 的出场序自行折叠，以保持其既有 `LinkedHashMap` 迭代序；
/// 本函数与 WASM 侧共用同一 crate 实现（ADR-064 D1），语义（按名索引、后者覆盖）一致。
#[uniffi::export]
fn lineup_parse_skill_names_from_comment(full_code: String) -> Vec<FfiLineupCommentEntry> {
    lineup_code::parse_skill_names_from_comment(&full_code)
        .into_iter()
        .map(|(pet_name, skill_names)| FfiLineupCommentEntry {
            pet_name,
            skill_names,
        })
        .collect()
}

/// 解析阵容码备注中的精灵名（按出场顺序，**首现去重**）。
#[uniffi::export]
fn lineup_parse_pet_names_from_comment(full_code: String) -> Vec<String> {
    lineup_code::parse_pet_names_from_comment(&full_code)
}

/// 游戏性格 ID → 性格中文名；表外 → `None`。
#[uniffi::export]
fn lineup_nature_id_to_name(id: i32) -> Option<String> {
    lineup_code::nature_id_to_name(id)
}

/// 游戏性格 ID → `(增益, 减益)` stat key 对；表外 → `None`。
#[uniffi::export]
fn lineup_nature_id_to_modifier(id: i32) -> Option<FfiLineupNatureModifier> {
    lineup_code::nature_id_to_modifier(id).map(|(increase, decrease)| {
        FfiLineupNatureModifier {
            increase,
            decrease,
        }
    })
}

/// 性格中文名 → 游戏性格 ID；表外 → `None`。
#[uniffi::export]
fn lineup_nature_name_to_id(name: String) -> Option<i32> {
    lineup_code::nature_name_to_id(&name)
}

/// 性格名（含加减项完整名）→ 游戏性格 ID；未知兜底 `1`。
#[uniffi::export]
fn lineup_parse_nature_id(nature: String) -> i32 {
    lineup_code::parse_nature_id(&nature)
}

/// `natureId` + `posAttr`/`negAttr` → **实际生效**性格 ID（性格道具可单独改一侧）；
/// 无法组合出合法性格 → `None`。
#[uniffi::export]
fn lineup_resolve_effective_nature_id(
    nature_id: i32,
    pos_attr_type: i32,
    neg_attr_type: i32,
) -> Option<i32> {
    lineup_code::resolve_effective_nature_id(nature_id, pos_attr_type, neg_attr_type)
}

/// 游戏血脉 ID → 中文血脉名；`0`/`1` 与表外 → `None`。
#[uniffi::export]
fn lineup_blood_id_to_name(blood_id: i32) -> Option<String> {
    lineup_code::blood_id_to_bloodline_name(blood_id)
}

/// 游戏血脉 ID → 属性英文枚举名（`leader` = 首领血脉）；`0`/`1` 与表外 → `None`。
#[uniffi::export]
fn lineup_blood_id_to_element(blood_id: i32) -> Option<String> {
    lineup_code::blood_id_to_element(blood_id).map(str::to_string)
}

/// 血脉中文名 → 游戏血脉 ID（`contains()` 反查；含「石/幽灵/恶魔」历史兼容）；
/// 未知兜底 `1`（无血脉）。
#[uniffi::export]
fn lineup_parse_bloodline_id(bloodline: String) -> i32 {
    lineup_code::parse_bloodline_id(&bloodline)
}

/// 游戏属性类型（PERCENT 79..=84）→ stat key；表外 → `None`。
#[uniffi::export]
fn lineup_percent_attr_to_stat(attr_type: i32) -> Option<String> {
    lineup_code::percent_attr_to_stat(attr_type).map(str::to_string)
}

/// 游戏属性类型（非 PERCENT 1..=6）→ stat key；表外 → `None`。
#[uniffi::export]
fn lineup_non_percent_attr_to_stat(attr_type: i32) -> Option<String> {
    lineup_code::non_percent_attr_to_stat(attr_type).map(str::to_string)
}

/// stat key → 游戏属性类型（PERCENT，`natureData` 段编码用）；表外 → `None`。
#[uniffi::export]
fn lineup_stat_to_percent_attr(stat: String) -> Option<i32> {
    lineup_code::stat_to_percent_attr(&stat)
}

/// stat key → 游戏属性类型（非 PERCENT，`posAttr`/`negAttr` 段编码用）；表外 → `None`。
#[uniffi::export]
fn lineup_stat_to_non_percent_attr(stat: String) -> Option<i32> {
    lineup_code::stat_to_non_percent_attr(&stat)
}

/// 共鸣魔法道具 id → 本地枚举名；表外 → `None`。
#[uniffi::export]
fn lineup_magic_id_to_name(magic_id: i32) -> Option<String> {
    lineup_code::magic_id_to_name(magic_id).map(str::to_string)
}

/// 共鸣魔法本地枚举名 → 道具 id；表外 → `None`。
#[uniffi::export]
fn lineup_magic_id_by_name(name: String) -> Option<i32> {
    lineup_code::magic_id_by_name(&name)
}

/// 是否表内共鸣魔法（`magicId` 是否可被游戏识别）。
#[uniffi::export]
fn lineup_is_known_magic_id(magic_id: i32) -> bool {
    lineup_code::is_known_magic_id(magic_id)
}

/// 游戏 `unit_type` → 属性英文枚举名；占位 / 表外 → `None`。
#[uniffi::export]
fn lineup_game_unit_type_to_element(unit_type: i32) -> Option<String> {
    lineup_code::game_unit_type_to_element(unit_type).map(str::to_string)
}

/// 属性英文枚举名 → 游戏 `unit_type`；表外 → `None`。
#[uniffi::export]
fn lineup_element_to_game_unit_type(element: String) -> Option<i32> {
    lineup_code::element_to_game_unit_type(&element)
}

/// 是否随机精灵位（`baseConfId ∈ [10000, 10100)` 哨兵区）。
#[uniffi::export]
fn lineup_is_random_pet(base_conf_id: i32) -> bool {
    lineup_code::is_random_pet(base_conf_id)
}

/// 随机精灵指定属性（英文枚举名）；非随机位或占位 `unit_type` → `None`。
#[uniffi::export]
fn lineup_random_pet_random_type(base_conf_id: i32) -> Option<String> {
    lineup_code::random_pet_random_type(base_conf_id)
}

/// 随机精灵 `baseConfId` 基准（`RANDOM_PET_BASE`，实际值 = `10000 + unit_type`）。
#[uniffi::export]
fn lineup_random_pet_base() -> i32 {
    lineup_code::RANDOM_PET_BASE
}

/// 随机技能哨兵 `game_skill_id`（随机精灵 4 个技能槽均为该值）。
#[uniffi::export]
fn lineup_random_skill_game_id() -> i32 {
    lineup_code::RANDOM_SKILL_GAME_ID
}

/// 随机精灵个体资质哨兵值（`natureData` 段 / 空属性段 `"0000"` 解码值，UI 展示 `???`）。
#[uniffi::export]
fn lineup_random_iv_sentinel() -> i32 {
    lineup_code::RANDOM_IV_SENTINEL
}

/// 性格表全量（`id ∈ 1..=30`；端侧一次性懒加载为 Map，禁止硬编码表，L1-018）。
#[uniffi::export]
fn lineup_nature_table() -> Vec<FfiLineupNatureRow> {
    lineup_code::nature_table()
        .iter()
        .map(|(id, name, increase, decrease)| FfiLineupNatureRow {
            id: *id,
            name: (*name).to_string(),
            increase: (*increase).to_string(),
            decrease: (*decrease).to_string(),
        })
        .collect()
}

/// 血脉表全量（`id ∈ 2..=19`；`0`/`1` = 无血脉，不在表内）。
#[uniffi::export]
fn lineup_blood_table() -> Vec<FfiLineupBloodRow> {
    lineup_code::bloodline_table()
        .iter()
        .map(|(id, name, element)| FfiLineupBloodRow {
            id: *id,
            name: (*name).to_string(),
            element: (*element).to_string(),
        })
        .collect()
}

/// PERCENT 属性表全量（`natureData` 段 / IV 加点空间，79..=84）。
#[uniffi::export]
fn lineup_percent_attr_table() -> Vec<FfiLineupAttrRow> {
    lineup_code::percent_attr_table()
        .iter()
        .map(|(attr_type, stat)| FfiLineupAttrRow {
            attr_type: *attr_type,
            stat: (*stat).to_string(),
        })
        .collect()
}

/// 非 PERCENT 属性表全量（`posAttr`/`negAttr` 段 / 性格 ±属性空间，1..=6）。
#[uniffi::export]
fn lineup_non_percent_attr_table() -> Vec<FfiLineupAttrRow> {
    lineup_code::non_percent_attr_table()
        .iter()
        .map(|(attr_type, stat)| FfiLineupAttrRow {
            attr_type: *attr_type,
            stat: (*stat).to_string(),
        })
        .collect()
}

/// 共鸣魔法表全量（`(本地枚举名, itemId)`；`magicId` 段引用空间）。
#[uniffi::export]
fn lineup_magic_table() -> Vec<FfiLineupMagicRow> {
    lineup_code::magic_name_to_id()
        .iter()
        .map(|(name, item_id)| FfiLineupMagicRow {
            name: (*name).to_string(),
            item_id: *item_id,
        })
        .collect()
}

/// 游戏 `unit_type` 表全量（随机精灵指定属性空间）。
#[uniffi::export]
fn lineup_game_unit_type_table() -> Vec<FfiLineupUnitTypeRow> {
    lineup_code::game_unit_type_table()
        .iter()
        .map(|(unit_type, element)| FfiLineupUnitTypeRow {
            unit_type: *unit_type,
            element: (*element).to_string(),
        })
        .collect()
}

// ══════════════════════════════════════════════
//  Android VpnService 捕获段（ADR-181）
// ══════════════════════════════════════════════

/// 批次队列深度（批 × 每批 ≤512 包）。满即丢并记账，**绝不阻塞 TUN 转发**（ADR-181 AD-5）。
#[cfg(target_os = "android")]
// 2026-11-28：64 → 512。真机实测「跑一段后 totalFrames 冻结、dropped 暴涨、
// batch age 493ms」= 消费线程被读路径抢锁饿死，64 批的缓冲在 1s 级抖动下瞬间打满。
// 缓冲加大只是冗余，真正修法是减少 ingest 次数（见 drain 合并批）。
const ANDROID_CAPTURE_QUEUE_DEPTH: usize = 512;

/// 首包样例 → `"a.b.c.d:port -> [fd00::2]:port"`（方向锚诊断，不参与判定）。
#[cfg(target_os = "android")]
fn format_packet_sample(
    (src, dst, sport, dport): (std::net::IpAddr, std::net::IpAddr, u16, u16),
) -> String {
    format!("{src}:{sport} -> {dst}:{dport}")
}

/// Android 协议采集句柄：内部持有采集线程 + 一个 `FfiFlowCollector`。
///
/// Kotlin 侧只需本对象：`start(...)` → 轮询 [`stats_json`](Self::stats_json) /
/// [`poll_session_events`](Self::poll_session_events) → `stop()`。
/// 事件 / 白名单 / 降级语义与既有 `FfiFlowCollector` **完全同源**（不是第二套口径）。
/// 采集活动回调（Android **推送通道**）。
///
/// 为什么存在（2026-10-23 用户口径「一步到位，别轮询」）：Windows 是「Rust 解出即经事件
/// 总线推前端」，Android 的 UniFFI 原本只有同步查询接口 ⇒ Kotlin 只能轮询（旧实现 1s/次，
/// 在「事件→探针状态→观察者→窗口」多级流水上叠加成十几秒延迟）。本回调让 Rust 侧每消费
/// 一批就通知 Kotlin，Kotlin 立即取数上屏；轮询退化为 1s 兜底心跳（停滞检测/结算落盘/
/// 心跳日志仍按拍走）。
///
/// 线程语义：**在采集消费线程（Rust）回调**，实现方必须自行切到自己的协程/线程，且实现
/// 必须非阻塞（只做 trySend 之类的投递）。
#[uniffi::export(callback_interface)]
pub trait CaptureActivityListener: Send + Sync {
    /// 有新批次被消费（不代表一定有新事件；实现方直接重新取数即可，取数幂等）。
    fn on_capture_activity(&self);
}

#[derive(uniffi::Object)]
pub struct FfiAndroidCapture {
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    collector: Arc<FfiFlowCollector>,
    #[cfg(target_os = "android")]
    handle: Mutex<Option<loy_android_capture::CaptureHandle>>,
    /// 与采集线程共享的统计；`stop()` 之后仍可读（用于收尾对账）。
    #[cfg(target_os = "android")]
    status: loy_android_capture::SharedStatus,
    /// 消费线程调用 `ingest_batch` 的最近一次错误（只留最新，不累积）。
    ingest_error: Arc<Mutex<Option<String>>>,
    /// 最近一批的流级诊断摘要（非 TCP/be21/流端点；ADR-181 P1 判定「战斗流在不在 VPN 里」）。
    #[cfg(target_os = "android")]
    last_batch: Arc<Mutex<Option<String>>>,
    /// 采集活动回调（**推送通道**；`None` = 未设置，调用端仍可轮询兜底）。
    listener: Arc<Mutex<Option<Box<dyn CaptureActivityListener>>>>,
}

/// 把 `ingest_batch` 的响应压成一行诊断摘要（只保留判定需要的计数与 top 流端点）。
#[cfg(target_os = "android")]
fn summarize_batch(response: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(response) else {
        return "batch_parse_failed".to_string();
    };
    // 端到端延迟分段（心跳一眼可见）：ingest=解析毫秒；pending=密钥暂存包。
    let ingest_ms = value["batch"]["ingest_ms"].as_u64().unwrap_or(0);
    let flows = value["flows"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|row| {
                    format!(
                        "{}:{}({}B{})",
                        row["dst"].as_str().unwrap_or("?"),
                        row["dport"].as_u64().unwrap_or(0),
                        row["bytes"].as_u64().unwrap_or(0),
                        if row["gap"].as_bool().unwrap_or(false) {
                            ",gap"
                        } else {
                            ""
                        },
                    )
                })
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();
    format!(
        "ingest={ingest_ms}ms key={} pend={} non_tcp={} be21={} events={} flows={} top=[{}]",
        value["batch"]["key_ready"].as_bool().unwrap_or(false),
        value["pending_key_packets"].as_u64().unwrap_or(0),
        value["scan"]["non_tcp"].as_u64().unwrap_or(0),
        value["be21"]["packets"].as_u64().unwrap_or(0),
        value["batch"]["events_emitted"].as_u64().unwrap_or(0),
        value["batch"]["flows_total"].as_u64().unwrap_or(0),
        flows,
    )
}

#[uniffi::export]
impl FfiAndroidCapture {
    /// 启动捕获。
    ///
    /// - `tun_fd`：`VpnService.Builder.establish()` 的 fd（建议 `detachFd()` 后传 `i32`）；
    /// - `close_fd_on_drop`：fd 所有权是否交给采集器（Kotlin 仍要关闭 PFD 时传 `false`）；
    /// - `local_ip`：**当前活动网络的 IPv4** 4 个裸字节（方向锚，ADR-181 AD-4）；
    /// - `session_key`：可选 32 位 hex / 16 字节 ASCII（`0x1002` 首帧会自动采纳，通常传 `None`）。
    ///
    /// 非 Android 平台恒 `Err`——签名保持一致，保证宿主机构建能生成 UniFFI 绑定。
    #[uniffi::constructor]
    pub fn start(
        tun_fd: i32,
        mtu: u16,
        close_fd_on_drop: bool,
        local_ip: Vec<u8>,
        session_key: Option<String>,
    ) -> Result<Arc<Self>, FfiFlowError> {
        if local_ip.len() != 4 {
            return Err(FfiFlowError::Message(format!(
                "本机锚 IP 必须是 4 字节，收到 {} 字节",
                local_ip.len()
            )));
        }
        let collector = Arc::new(FfiFlowCollector::new(local_ip, false, false, false)?);
        if let Some(key_text) = session_key {
            collector.set_session_key(key_text)?;
        }

        #[cfg(target_os = "android")]
        {
            let (sender, receiver) =
                std::sync::mpsc::sync_channel::<(Vec<protocol_wire::RawFrame>, u64)>(
                    ANDROID_CAPTURE_QUEUE_DEPTH,
                );
            let sink: loy_android_capture::Sink = Box::new(move |batch| {
                // 采集侧压批时长（首包→交出），单位 ms；放进 last_batch 诊断行。
                let age_ms = batch
                    .flushed_at_usec
                    .saturating_sub(batch.first_ts_usec)
                    / 1_000;
                sender.try_send((batch.frames, age_ms)).is_ok()
            });
            let handle = loy_android_capture::start(
                tun_fd,
                mtu,
                close_fd_on_drop,
                sink,
                loy_android_capture::TapConfig::default(),
            )
            .map_err(FfiFlowError::Message)?;
            let status = handle.status();

            let ingest_error = Arc::new(Mutex::new(None));
            let last_batch: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
            let listener: Arc<Mutex<Option<Box<dyn CaptureActivityListener>>>> =
                Arc::new(Mutex::new(None));
            let drain_listener = listener.clone();
            let drain_collector = collector.clone();
            let drain_error = ingest_error.clone();
            let drain_last = last_batch.clone();
            std::thread::Builder::new()
                .name("loy-vpn-drain".to_string())
                .spawn(move || {
                    // 2026-11-28：合并已到达的多批再一次 ingest——读路径抢锁时 drain 更容易
                    // 掉队，逐批 ingest 会放大锁竞争窗口（真机 batch age 493ms 的直接后果是
                    // 通道打满→try_send 全丢→totalFrames 冻结）。合并上限 4096 帧，防单批过大。
                    while let Ok((first, first_age)) = receiver.recv() {
                        let mut frames = first;
                        let mut age_ms = first_age;
                        while let Ok((more, more_age)) = receiver.try_recv() {
                            frames.extend(more);
                            age_ms = age_ms.max(more_age);
                            if frames.len() >= 4096 {
                                break;
                            }
                        }
                        let batch: Vec<FfiWireFrame> = frames
                            .into_iter()
                            .map(|frame| FfiWireFrame {
                                ts_usec: frame.ts_usec,
                                data: frame.data,
                            })
                            .collect();
                        let ingest_started = std::time::Instant::now();
                        match drain_collector.ingest_batch(batch) {
                            Ok(response) => {
                                // 2026-11-28 看门狗：ingest 总耗时（含锁等待）落 last_batch，
                                // 「面板/采集冻结」时一眼看出是不是被读路径饿死（>500ms 可疑）。
                                let ingest_ms = ingest_started.elapsed().as_millis();
                                if let Ok(mut slot) = drain_last.lock() {
                                    *slot = Some(format!(
                                        "age={age_ms}ms ingest={ingest_ms}ms {}",
                                        summarize_batch(&response)
                                    ));
                                }
                                if ingest_ms > 2000 {
                                    if let Ok(mut slot) = drain_error.lock() {
                                        *slot = Some(format!(
                                            "slow ingest {ingest_ms}ms（锁竞争/解析过慢）"
                                        ));
                                    }
                                }
                                // 推送：本批已消费 ⇒ 立即通知 Kotlin 取数（不再等轮询）。
                                // 回调在锁内执行：实现方必须非阻塞（Kotlin 侧只 trySend）。
                                if let Ok(guard) = drain_listener.lock() {
                                    if let Some(cb) = guard.as_ref() {
                                        cb.on_capture_activity();
                                    }
                                }
                            }
                            Err(err) => {
                                if let Ok(mut slot) = drain_error.lock() {
                                    *slot = Some(format!("{err}"));
                                }
                            }
                        }
                    }
                })
                .map_err(|err| {
                    FfiFlowError::Message(format!("采集消费线程创建失败：{err}"))
                })?;

            return Ok(Arc::new(Self {
                collector,
                handle: Mutex::new(Some(handle)),
                status,
                ingest_error,
                last_batch,
                listener,
            }));
        }

        #[cfg(not(target_os = "android"))]
        {
            let _ = (tun_fd, mtu, close_fd_on_drop, collector);
            Err(FfiFlowError::Message(
                "Android VpnService 捕获仅在 target_os=android 可用".to_string(),
            ))
        }
    }

    /// 停止采集并等待采集线程退出；重复调用安全。已产生的事件仍可继续轮询。
    pub fn stop(&self) {
        #[cfg(target_os = "android")]
        {
            let handle = {
                let mut guard = self.handle.lock().unwrap_or_else(|e| e.into_inner());
                guard.take()
            };
            if let Some(handle) = handle {
                handle.stop();
            }
        }
    }

    /// 覆盖会话密钥（`0x1002` 首帧尚未到达时可预先设置）。
    pub fn set_session_key(&self, key_text: String) -> Result<(), FfiFlowError> {
        self.collector.set_session_key(key_text)
    }

    /// 设置本机 IPv6 方向锚（双栈 VpnService 必调；16 字节 TUN IPv6 地址）。
    pub fn set_local_ipv6(&self, local_ipv6: Vec<u8>) -> Result<(), FfiFlowError> {
        self.collector.set_local_ipv6(local_ipv6)
    }

    /// **ADR-308 D7**：结算时封存本局语料录制（平台随后用 `take` 取走并落盘）。
    ///
    /// 为什么需要平台显式调用：核心侧只在「新局开始」兜底封存，一局打完若不再开局，
    /// 该局会一直留在当前缓冲里。结算点主动 `close` 保证最后一局不丢。
    pub fn battle_replay_close_game(&self) {
        let mut guard = self
            .collector
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.close_replay_game();
    }

    /// **ADR-308 D7**：取走已封存语料的 JSONL（`battle_replay/v1`，一行一帧）。
    ///
    /// 取走后槽位清空；无封存返回空串（**不返回 `null`**，调用方据空串判「本局无录制」）。
    pub fn battle_replay_take_archive_jsonl(&self) -> String {
        let mut guard = self
            .collector
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(archive) = guard.replay_archive.take() else {
            return String::new();
        };
        protocol_wire::battle_replay::frames_to_jsonl(&archive.frames)
    }

    /// **ADR-308 D7**：当前（未封存）录制的 JSONL 快照，用于长局中途取证。
    pub fn battle_replay_jsonl(&self) -> String {
        let guard = self
            .collector
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.replay.to_jsonl()
    }

    /// **ADR-308 D7**：录制统计（诊断用）。
    ///
    /// 返回 `{"frames":n,"dropped":n,"archived_frames":n,"archived_dropped":n}`。
    /// `dropped>0` ⇒ 语料已截断，必须如实写进 `meta.dropped`（L1-019）。
    pub fn battle_replay_stats_json(&self) -> String {
        let guard = self
            .collector
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (archived_frames, archived_dropped) = guard
            .replay_archive
            .as_ref()
            .map(|a| (a.frames.len(), a.dropped))
            .unwrap_or((0, 0));
        format!(
            "{{\"frames\":{},\"dropped\":{},\"archived_frames\":{},\"archived_dropped\":{},\"rank_responses\":{}}}",
            guard.replay.len(),
            guard.replay.dropped(),
            archived_frames,
            archived_dropped,
            guard.rank_responses
        )
    }

    /// 自上次调用以来新增的会话事件（JSON 数组，与 `FfiFlowCollector` 同源）。
    pub fn poll_session_events(&self) -> String {
        self.collector.poll_session_events()
    }

    /// 协议动作行（JSON 数组，与 `FfiFlowCollector::protocol_actions_json` 同源）。
    /// ADR-295：精灵盒子快照 JSON（与 Windows `assistant_protocol_pet_box` 同契约）。
    pub fn protocol_pet_box_json(&self) -> String {
        self.collector.protocol_pet_box_json()
    }

    /// ADR-295：清空精灵盒子累积器（重采前调用）。
    pub fn protocol_pet_box_reset(&self) {
        self.collector.protocol_pet_box_reset();
    }

    /// ADR-288 §八 / B44：PVE 野怪卡快照（与 Windows `capture_wild_snapshot` 同契约）。
    ///
    /// 返回 `{"current":[...],"previous":[...]}`；空数组 = 本局无野怪/尚未采到。
    pub fn protocol_wild_units_json(&self) -> String {
        self.collector.protocol_wild_units_json()
    }

    /// 双方出战血脉（ADR-313 P1；FFI 口径见 `FfiFlowCollector::protocol_active_blood_json`）。
    pub fn protocol_active_blood_json(&self) -> String {
        self.collector.protocol_active_blood_json()
    }

    pub fn protocol_actions_json(&self) -> String {
        self.collector.protocol_actions_json()
    }


    /// 按回合分组的动作（JSON 对象，与 `FfiFlowCollector::protocol_rounds_json` 同源）。
    pub fn protocol_rounds_json(&self) -> String {
        self.collector.protocol_rounds_json()
    }

    /// 人工修正一行回合动态（见 `FfiFlowCollector::protocol_round_edit`）。
    pub fn protocol_round_edit(
        &self,
        epoch: u64,
        round: u32,
        index: u32,
        op: String,
        text: Option<String>,
    ) -> bool {
        self.collector
            .protocol_round_edit(epoch, round, index, op, text)
    }

    /// **通道健康快照**（ADR-306 W1；见 `FfiFlowCollector::capture_health_json`）。
    ///
    /// 三态 + 原因码；`dead` 态下 UI **禁止**渲染「对账：无差异」这类平凡真。
    pub fn capture_health_json(&self) -> String {
        self.collector.capture_health_json()
    }

    /// **对局场景提示喂送**（ADR-306 W1；平台信号，**不是真值**，L1-020）。
    ///
    /// `true` = 识别到对局场景（首发/对战/结算）；`false` = 确认离开对局界面。
    pub fn capture_health_scene(&self, scene_battle: bool) {
        self.collector.capture_health_scene(scene_battle)
    }

    /// 加载跨局展示修正（见 `FfiFlowCollector::protocol_load_skill_name_corrections`）。
    pub fn protocol_load_skill_name_corrections(&self, path: String) -> u32 {
        self.collector
            .protocol_load_skill_name_corrections(path)
    }

    /// 加载跨端共享名字表（见 `FfiFlowCollector::protocol_load_skill_names`；ADR-212）。
    pub fn protocol_load_skill_names(&self, path: String) -> u32 {
        self.collector.protocol_load_skill_names(path)
    }

    /// 保存一条跨局展示修正（见 `FfiFlowCollector::protocol_set_skill_name_correction`）。
    pub fn protocol_set_skill_name_correction(
        &self,
        skill_id: u64,
        name: String,
    ) -> Result<bool, FfiFlowError> {
        self.collector
            .protocol_set_skill_name_correction(skill_id, name)
    }

    /// 保存一条跨局展示修正（带横幅证据；ADR-211）。返回 tier（`evidence` / `manual`）。
    pub fn protocol_set_skill_name_correction_with_evidence(
        &self,
        skill_id: u64,
        name: String,
        evidence_json: String,
    ) -> Result<String, FfiFlowError> {
        self.collector
            .protocol_set_skill_name_correction_with_evidence(skill_id, name, evidence_json)
    }

    /// 清除一条跨局展示修正（见 `FfiFlowCollector::protocol_clear_skill_name_correction`）。
    pub fn protocol_clear_skill_name_correction(&self, skill_id: u64) -> bool {
        self.collector
            .protocol_clear_skill_name_correction(skill_id)
    }

    /// 当前跨局修正表（JSON 对象 id→name）。
    pub fn protocol_skill_name_corrections_json(&self) -> String {
        self.collector.protocol_skill_name_corrections_json()
    }

    /// 协议身份层名单（JSON 数组，与 `FfiFlowCollector::protocol_roster_json` 同源）。
    pub fn protocol_roster_json(&self) -> String {
        self.collector.protocol_roster_json()
    }

    /// ADR-225 S-P2：每局身份判定（锚点 × roster；与 `FfiFlowCollector` 同一实现，零复制）。
    ///
    /// 为什么在 `FfiAndroidCapture` 也导出：Android 采集端只持有一个 `FfiAndroidCapture` 句柄，
    /// 不导出就得在 Kotlin 侧再建 collector 并与采集线程抢同一份 roster 状态。
    pub fn protocol_judge_identity(&self, anchor_player_id: u64) -> String {
        self.collector.protocol_judge_identity(anchor_player_id)
    }

    /// ADR-225 S-P2：角标裁决（`needsBadgeProbe=true` 后由 Kotlin 侧用角标 OCR 原文调用）。
    pub fn protocol_judge_badge(&self, anchor_player_id: u64, badge_text: String) -> String {
        self.collector.protocol_judge_badge(anchor_player_id, badge_text)
    }

    /// ADR-225 AD-2（2026-10-29）：**角标 ROI**（相对客户区比例；单源 =
    /// `tools/badge_calibration/badge_roi.json`，与 Windows 桌面端同文件）。
    ///
    /// 返回 `{"left":f64,"top":f64,"width":f64,"height":f64,"padX":f64,"padY":f64}`；
    /// 平台缺失/JSON 异常 ⇒ `"{}"`（调用方按「无标定」处理，**不回落硬编码坐标**——
    /// 用错坐标会把别处文字当 id，污染锚点）。
    ///
    /// 为什么经 FFI 而不是安卓 assets：标定文件在仓库 `tools/` 下，三端必须读**同一份**；
    /// 复制进 assets 会出现第二份真相源（改标定忘同步 ⇒ 一端读错）。
    pub fn protocol_badge_roi_json(&self, platform: String) -> String {
        const ROI_JSON: &str = include_str!("../../../tools/badge_calibration/badge_roi.json");
        let Ok(v) = serde_json::from_str::<serde_json::Value>(ROI_JSON) else {
            return "{}".to_string();
        };
        let num = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_f64());
        let Some(cal) = v
            .get("calibrations")
            .and_then(|c| c.as_array())
            .and_then(|arr| {
                arr.iter().find(|c| {
                    c.get("platform").and_then(|p| p.as_str()) == Some(platform.as_str())
                })
            })
        else {
            return "{}".to_string();
        };
        let (Some(screen), Some(roi)) = (cal.get("screen"), cal.get("roi")) else {
            return "{}".to_string();
        };
        let (Some(sw), Some(sh)) = (num(screen, "width"), num(screen, "height")) else {
            return "{}".to_string();
        };
        if sw <= 0.0 || sh <= 0.0 {
            return "{}".to_string();
        }
        let (Some(x0), Some(y0), Some(x1), Some(y1)) = (
            num(roi, "x0"),
            num(roi, "y0"),
            num(roi, "x1"),
            num(roi, "y1"),
        ) else {
            return "{}".to_string();
        };
        if x1 <= x0 || y1 <= y0 {
            return "{}".to_string();
        }
        let pad = v.get("padding");
        let pad_x = pad.and_then(|p| num(p, "pad_x")).unwrap_or(0.006);
        let pad_y = pad.and_then(|p| num(p, "pad_y")).unwrap_or(0.003);
        serde_json::json!({
            "left": x0 / sw,
            "top": y0 / sh,
            "width": (x1 - x0) / sw,
            "height": (y1 - y0) / sh,
            "padX": pad_x,
            "padY": pad_y,
        })
        .to_string()
    }

    /// 协议真实技能池（JSON 数组，与 `FfiFlowCollector::protocol_skill_pools_json` 同源）。
    pub fn protocol_skill_pools_json(&self) -> String {
        self.collector.protocol_skill_pools_json()
    }

    /// 实时 HP 真值（JSON 数组，与 `FfiFlowCollector::protocol_hp_json` 同源）。
    pub fn protocol_hp_json(&self) -> String {
        self.collector.protocol_hp_json()
    }

    /// 协议 buff 状态账（JSON，与 `FfiFlowCollector::protocol_buffs_json` 同源；ADR-198）。
    pub fn protocol_buffs_json(&self) -> String {
        self.collector.protocol_buffs_json()
    }

    /// 对局边界事实（JSON，与 `FfiFlowCollector::protocol_session_json` 同源）。
    pub fn protocol_session_json(&self) -> String {
        self.collector.protocol_session_json()
    }

    /// 设置本机账号 `player_id`（跨局持久身份锚；`0` = 清除）。
    ///
    /// 与 `FfiFlowCollector::protocol_set_my_identity` 同源（转发；Kotlin 在探针启动时
    /// 从 SharedPreferences 恢复）。身份锚 = 整局 `0x132c` 缺席时定侧的唯一依据。
    pub fn protocol_set_my_identity(&self, player_id: u64) {
        self.collector.protocol_set_my_identity(player_id);
    }

    /// 结算名单记录（JSON 数组，与 `FfiFlowCollector::protocol_settle_roster_json` 同源；只记录不呈现）。
    pub fn protocol_settle_roster_json(&self) -> String {
        self.collector.protocol_settle_roster_json()
    }

    /// ADR-246 D14：结算记录含结算块原文（Android `pvp-battle-records` 上传原料）。
    pub fn protocol_settle_json(&self) -> String {
        self.collector.protocol_settle_json()
    }

    /// 最新一帧 `0x1316` 白名单信封（未读到 ⇒ `None`，不构造空信封兜底）。
    pub fn poll_lineup_whitelist(&self) -> Option<WhitelistEnvelope> {
        self.collector.poll_lineup_whitelist()
    }

    /// 采集状态机（`idle` / `running` / `degraded`，与 `FfiFlowCollector` 同源）。
    pub fn degraded_status(&self) -> CaptureStatus {
        self.collector.degraded_status()
    }

    /// 设置采集活动回调（**推送通道**；可重复设置，后者覆盖前者）。
    ///
    /// 实际实现效果：Rust 消费线程每消费一批就回调一次；Kotlin 侧应立即取数并上屏，
    /// 不再依赖轮询间隔。传入 `None` 等价于退回纯轮询。
    pub fn set_listener(&self, listener: Option<Box<dyn CaptureActivityListener>>) {
        if let Ok(mut slot) = self.listener.lock() {
            *slot = listener;
        }
    }

    /// 采集计数与退出原因（JSON）。
    ///
    /// 关键字段：`rejected_total > 0` ⇒ 有包被拒（非 IPv4/IPv6 / 截断 / 超长）；
    /// `dropped_packets > 0` ⇒ 消费跟不上（通道满），此时**不得**把「没采到」读成「协议里没有」；
    /// `clock_regressions` 应恒为 0。
    /// ADR-423 D1：伤害账 JSON 转发。
    pub fn damage_ledger_json(&self) -> String {
        self.collector.damage_ledger_json()
    }

    /// ADR-423 D2：能力矩阵 JSON 转发。
    pub fn capability_json(&self) -> String {
        self.collector.capability_json()
    }

    pub fn stats_json(&self) -> String {
        let ingest_error = self
            .ingest_error
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or(None);
        // 2026-11-28：密钥诊断直接内联进 stats（不走单独 UniFFI 方法——
        // uniffi-bindgen 对 doc comment 交叉敏感，独立方法导出失败）。
        let key_diag = self.collector.key_diag_json();

        #[cfg(not(target_os = "android"))]
        {
            return serde_json::json!({
                "supported": false,
                "exit": "非 Android 平台：未启动",
                "ingest_error": ingest_error,
            "key_diag": serde_json::from_str::<serde_json::Value>(&key_diag).unwrap_or_default(),
            })
            .to_string();
        }

        #[cfg(target_os = "android")]
        {
            let (stats, exit) = self.status.snapshot();
            // 停止诊断（2026-11-25）：回答「采集线程到底退没退、等了多久」。
            // 没有这块，关闭链路的失败只能靠 Kotlin 侧四连日志推断（实测已出现
            // 「tun 已关闭 + onDestroy，但系统 VPN 钥匙仍在」的缺口）。
            let stop = self.status.stop_snapshot();
            let last_batch = self
                .last_batch
                .lock()
                .map(|slot| slot.clone())
                .unwrap_or(None);
            serde_json::json!({
                "supported": true,
                "read_packets": stats.read_packets,
                "write_packets": stats.write_packets,
                "read_bytes": stats.read_bytes,
                "write_bytes": stats.write_bytes,
                "ipv6": stats.ipv6,
                "non_ipv4": stats.non_ipv4,
                "runts": stats.runts,
                "oversize": stats.oversize,
                "queued_packets": stats.queued_packets,
                "batches": stats.batches,
                "delivered_packets": stats.delivered_packets,
                "dropped_packets": stats.dropped_packets,
                "clock_regressions": stats.clock_regressions,
                "rejected_total": stats.rejected_total(),
                "sample_c2s": stats.sample_c2s.map(format_packet_sample),
                "sample_s2c": stats.sample_s2c.map(format_packet_sample),
                "last_batch": last_batch,
                "exit": exit,
                "exit_at_ms": stop.exited_ms,
                // 停止链路诊断：requested=是否请求过停止；joined=取消后线程是否在界内退出；
                // wait_ms=有界等待耗时；thread_exited/exited_ms=线程最终是否退出、何时退出。
                "stop": {
                    "requested": stop.requested,
                    "requested_ms": stop.requested_ms,
                    "joined": stop.joined,
                    "wait_ms": stop.wait_ms,
                    "thread_exited": stop.thread_exited,
                },
                "ingest_error": ingest_error,
            })
            .to_string()
        }
    }
}

// ══════════════════════════════════════════════
//  回归测试（对齐 Rust schema 种子库）
// ══════════════════════════════════════════════
//
// 数据源：仓库根 `assets/seed_data/seed_rust.db`（由 tools/migrate_v69_to_rust.py
// 从 v69 生成；整数主键 + form_uid 业务键 + pet_form_skills 学习表）。
// 测试前复制到系统临时目录（避免污染仓库权威产物），
// 依赖 DB 单例的断言收敛在单个 test fn（OnceLock + 测试并行）的串行规则中。
//
// 运行：cd core/ffi && cargo test

#[cfg(test)]
mod tests {
    use super::*;

    /// 会话级测试串行锁：FFI 会话是进程内全局单例（SESSION），多个
    /// 「start→step→查询」测试若并行执行会互相踩状态（基线实证
    /// c257f842：并行 17~18 个会话测试随机失败；串行全绿）。
    /// wasm 侧同款锁 `SESSION_TEST_LOCK` 早已存在，此处补齐同构隔离；
    /// 涉及会话的测试统一先取此锁，非会话测试（DB / 识别 / 协议）不受影响。
    static SESSION_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 种子库测试串行锁：`init_tmp_db` 使用固定临时路径 + 全局 DB 连接替换语义，
    /// 并行测试会争抢文件拷贝（"另一个程序正在使用此文件"）或互踩全局连接，
    /// 调用 `init_tmp_db` 的测试统一先取此锁串行隔离。
    static DB_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    // ── ADR-211：跨局展示修正的证据面（载荷容错 / 落盘往返 / 旧格式兼容） ──

    /// 客户端载荷解析：camelCase `observedAt`、长度闸、非法 JSON/全空 ⇒ None。
    #[test]
    fn skill_name_evidence_payload_is_tolerant() {
        let record = parse_skill_name_evidence(
            r#"{"tail":"會4加油！","raw":"先距的加油蟹使出了會4加油！","observedAt":1759980572000}"#,
        )
        .expect("合法载荷");
        assert_eq!(record.tail, "會4加油！");
        assert_eq!(record.raw, "先距的加油蟹使出了會4加油！");
        assert_eq!(record.observed_at_ms, 1_759_980_572_000);
        assert!(parse_skill_name_evidence("not-json").is_none());
        assert!(parse_skill_name_evidence("").is_none());
        assert!(parse_skill_name_evidence("{}").is_none());
        assert!(parse_skill_name_evidence(r#"{"raw":"x 使出了 y"}"#).is_some());
        // 超长截断（tail 32 / raw 120，防脏帧写爆表）。
        let long_tail = format!(r#"{{"tail":"{}"}}"#, "长".repeat(80));
        assert_eq!(
            parse_skill_name_evidence(&long_tail).unwrap().tail.chars().count(),
            32
        );
    }

    /// 落盘 v2（名表 + 证据面）往返；未收录 id 的自定名必须**保留**（旧实现会在加载时整条丢弃）。
    #[test]
    fn corrections_store_roundtrip_v2_keeps_unrecorded_ids() {
        let dir = std::env::temp_dir().join(format!("loy_ffi_corr_{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("protocol_skill_name_corrections.json");
        let mut names = std::collections::BTreeMap::new();
        names.insert(7_160_380u64, "加油".to_string());
        let mut evidence = std::collections::BTreeMap::new();
        evidence.insert(
            7_160_380u64,
            SkillNameEvidence {
                tier: "evidence".to_string(),
                tail: "有4加油".to_string(),
                raw: "先证的加油蟹使出了有4加油".to_string(),
                observed_at_ms: 1,
                at: 2,
            },
        );
        save_corrections(&path, &names, &evidence).expect("落盘成功");
        let (loaded_names, loaded_evidence) = load_corrections_from_file(&path);
        assert_eq!(loaded_names.get(&7_160_380).map(String::as_str), Some("加油"));
        let record = loaded_evidence.get(&7_160_380).expect("证据面往返");
        assert_eq!(record.tier, "evidence");
        assert_eq!(record.tail, "有4加油");
        // 孤儿证据（名表里没有该 id）不加载。
        let mut names2 = std::collections::BTreeMap::new();
        names2.insert(7_160_381u64, "另一名".to_string());
        save_corrections(&path, &names2, &evidence).expect("落盘成功");
        let (loaded_names2, loaded_evidence2) = load_corrections_from_file(&path);
        assert!(loaded_names2.contains_key(&7_160_381));
        assert!(loaded_evidence2.is_empty());
        let _ = std::fs::remove_file(&path);
    }

    /// 共享名字表（ADR-212）：`unresolved` 内的 id 不采纳；`traits` 覆盖同 id；
    /// 越界/控制符/超长条目丢弃。
    #[test]
    fn shared_skill_names_respects_unresolved_and_traits_override() {
        let dir = std::env::temp_dir().join(format!("loy_ffi_alias_{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("skill_id_alias.json");
        std::fs::write(
            &path,
            r#"{
                "aliases": {"7160380":"加油","200300":"上锁","7000010":"聚能","7123456":"  "},
                "traits": {"200300":"上锁（特性）"},
                "unresolved": {"7000010":"待人工认定"}
            }"#,
        )
        .expect("write alias");
        let names = load_global_skill_names(&path);
        assert_eq!(names.get(&7_160_380).map(String::as_str), Some("加油"));
        // traits 段覆盖 aliases 同名 id
        assert_eq!(names.get(&200_300).map(String::as_str), Some("上锁（特性）"));
        // unresolved 内的 id 一律不采纳（V48 表完整性闸）
        assert!(!names.contains_key(&7_000_010));
        // 空白名丢弃
        assert!(!names.contains_key(&7_123_456));
        let _ = std::fs::remove_file(&path);
    }

    /// 旧 v1 文件（只有 `skillNames`、无 `evidence`）可解析且不丢条目。
    #[test]
    fn corrections_store_legacy_v1_is_compatible() {
        let dir = std::env::temp_dir().join(format!("loy_ffi_corr_v1_{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("legacy.json");
        std::fs::write(
            &path,
            r#"{"version":1,"updatedAt":1,"skillNames":{"7160380":"加油","200300":"上锁"}}"#,
        )
        .expect("write legacy");
        let (names, evidence) = load_corrections_from_file(&path);
        assert_eq!(names.get(&7_160_380).map(String::as_str), Some("加油"));
        assert!(evidence.is_empty());
        let _ = std::fs::remove_file(&path);
    }


    /// 从仓库根复制 seed_rust.db 到临时目录并初始化。
    ///
    /// 幂等防漂移：源库（assets/seed_data/seed_rust.db）与临时库的
    /// 大小或修改时间不一致时重新复制。历史教训：早期实现只在临时库
    /// 「不存在或空」时复制，种子库 schema 演进（批次 6 扩展
    /// description/family_id/evolution_stage 等列）后旧临时库永不清新，
    /// 导致 query_*_seed_db 测试用旧 schema 库断言失败（no such column）。
    fn init_tmp_db() {
        let src = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/seed_data/seed_rust.db"
        );
        let dir = std::env::temp_dir().join("loy_ffi_test");
        std::fs::create_dir_all(&dir).expect("create tmp dir");
        let dst = dir.join("seed_rust_test.db");
        // 每次都强制覆盖拷贝：源库只读不变，覆盖拷贝确保无残留 WAL/SHM 污染。
        // 旧实现按 size/mtime 判断跳过，但 WAL 文件不参与比较，导致
        // 上次测试写入的 WAL 日志残留 → SQLite 打开后应用旧 WAL →
        // "database disk image is malformed"。
        let _ = std::fs::remove_file(&dst);
        for ext in &["-wal", "-shm", "-journal"] {
            let _ = std::fs::remove_file(format!("{}{}", dst.display(), ext));
        }
        std::fs::copy(src, &dst).expect("copy seed_rust.db to tmp");
        init_database(dst.to_string_lossy().into_owned());
    }

    /// 迁移产物完整性（不依赖 FFI 单例，独立连接直读）。
    #[test]
    fn rust_seed_db_integrity() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/seed_data/seed_rust.db"
        );
        let conn = rusqlite::Connection::open(path).expect("open rust seed");
        let count = |t: &str| -> i64 {
            conn.query_row(
                &format!("SELECT COUNT(*) FROM {t}"),
                [],
                |r| r.get(0),
            ).expect("count")
        };
        // 计数基线随种子库数据刷新同步（2026-09-13 数据管线重建：
        // pet_forms 594→621 / skills 558→584 / pet_form_skills 28842→30709 /
        // traits 228→243 / type_chart 113→114）。断言口径 = 仓库权威产物
        // `assets/seed_data/seed_rust.db` 实测值（本轮 2026-09-14 复核）。
        // 2026-11-10：大表总量改为**下界**，精确总数交给数据管线清单。
        // 原因：种子库由数据批次持续写入（本次实测 pet_forms 621→662、skills 584→685），
        // 测试里的硬编码总数每次都被动过期，实际只起到「防截断/空表」的作用。
        // 小表（type_chart / resonance_magics）稳定，保留精确断言。
        assert!(count("pet_forms") >= 600, "pet_forms 被截断: {}", count("pet_forms"));
        assert!(count("skills") >= 550, "skills 被截断: {}", count("skills"));
        assert!(
            count("pet_form_skills") >= 30000,
            "pet_form_skills 被截断: {}",
            count("pet_form_skills")
        );
        assert!(count("traits") >= 240, "traits 被截断: {}", count("traits"));
        assert_eq!(count("type_chart"), 114, "type_chart");
        assert_eq!(count("resonance_magics"), 7, "resonance_magics");
        // 术语表：源库 221 行，产物库 218 行 —— 3 组同名术语（皮卡服装店/吸血/先手）
        // 被 `term UNIQUE` 去重；实测这三组被去重的 official_desc_id（1020/1029/2093）
        // 未被任何正文标记引用，故不影响名词点击链路。
        assert!(count("term_glossaries") >= 218, "term_glossaries 被截断");
    }

    #[test]
    fn query_real_seed_db_alignment() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();

        // ① 全量精灵：数据批次持续新增，断言只防「截断/空表」（下界），
        //    精确总数由数据管线清单负责（2026-11-10 实测 662）。
        let forms = query_all_pet_forms();
        assert!(forms.len() >= 600, "pet_forms 疑似被截断: {}", forms.len());

        // id 均为非空 form_uid，pokedex_no 有效
        assert!(forms.iter().all(|f| !f.id.is_empty() && f.pokedex_no > 0));
        // 属性不为空（红线字段真实性）
        assert!(forms.iter().all(|f| !f.primary_type.is_empty()));

        // ② 全量技能：同上（2026-11-10 实测 685）
        let skills = query_all_skills();
        assert!(skills.len() >= 550, "skills 疑似被截断: {}", skills.len());
        assert!(skills.iter().all(|s| !s.name.is_empty()));

        // ③ 单查回环：取第一只精灵按 form_uid 再查，可命中且一致
        let first = &forms[0];
        let by_id = query_pet_form_by_id(first.id.clone());
        assert!(by_id.is_some(), "form_uid 回环查询应命中");
        assert_eq!(by_id.unwrap().pet_name, first.pet_name);

        // ④ 技能单查回环
        let first_skill = &skills[0];
        assert!(query_skill_by_id(first_skill.id).is_some());

        // ⑤ 技能学习表：全 621 形态均可查（含空技能形态）
        for f in &forms {
            query_skills_for_form(f.id.clone());
        }

        // ⑥ 特性描述：按名查询命中且描述非空
        let trait_row = query_trait_by_name("氧循环".to_string());
        assert!(trait_row.is_some());
        assert!(!trait_row.unwrap().description.unwrap_or_default().is_empty());

        // ⑦ 不存在的特性名 → None
        assert!(query_trait_by_name("不存在的特性_xyz".to_string()).is_none());

        // ⑧ 术语表：字段非空 + 下界（2026-11-10 实测 223；精确总数随数据批次变化，
        //    本断言只防截断/空表）
        let terms = query_all_terms();
        assert!(terms.len() >= 218, "term_glossaries 疑似被截断: {}", terms.len());
        assert!(terms.iter().all(|t| !t.term.is_empty()));
        assert!(terms.iter().all(|t| !t.uid.is_empty()));
        assert!(terms.iter().all(|t| !t.display_group.is_empty()));
        // 至少部分术语有别名
        assert!(terms.iter().any(|t| !t.alias.is_empty()), "应有术语含别名");
        // 官方术语编号（正文标记 <desc_id=N> 反查用）：产物库 218/218 全填充，
        // 缺列 / 空值会导致客户端所有名词点击弹不出解释
        assert!(
            terms.iter().all(|t| t.official_desc_id.is_some()),
            "term_glossaries.official_desc_id 应全量非空"
        );

        // ⑧-b 按 desc_id 反查术语（正文标记 100% 为 <desc_id=N> 形态）
        let by_desc = query_term_by_desc_id(1033);
        assert!(by_desc.is_some(), "desc_id=1033 应命中「传动」");
        assert_eq!(by_desc.unwrap().term, "传动");
        // 不存在的 desc_id → None
        assert!(query_term_by_desc_id(999999).is_none());

        // ⑨ 术语单查回环：取第一个术语按 uid 再查，可命中且一致
        let first_term = &terms[0];
        let by_uid = query_term_by_uid(first_term.uid.clone());
        assert!(by_uid.is_some(), "uid 回环查询应命中");
        assert_eq!(by_uid.unwrap().term, first_term.term);

        // ⑩ 不存在的 uid → None
        assert!(query_term_by_uid("不存在的_uid_xyz".to_string()).is_none());
    }

    #[test]
    fn query_all_pet_forms_shape() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        // 字段取值一致性：主属性必须落入 18 系英文枚举
        let valid_types = [
            "normal", "grass", "fire", "water", "light", "ground", "ice", "dragon",
            "electric", "poison", "bug", "fighting", "flying", "cute", "ghost",
            "dark", "machine", "phantom",
        ];
        for f in query_all_pet_forms() {
            assert!(
                valid_types.contains(&f.primary_type.as_str()),
                "非法主属性: {} (form_uid={})",
                f.primary_type,
                f.id
            );
        }
    }

    /// ADR-183 批2 · S6：技能名两段式查表——主动技能走 `skills`，特性段（200xxx/300xxx）
    /// 回落 `traits`（`0x1324` 施放 id 空间混装，用户实机「技能#200xxx」的直接原因）。
    #[test]
    fn skill_name_two_stage_lookup() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        // ① 主动技能段：背袭 7000090（真实种子数据）
        assert_eq!(try_skill_name(7000090).as_deref(), Some("背袭"));
        // ② 特性段：偏振 200074（`0x1324` 里特性触发同样以「技能施放」形态出现）
        assert_eq!(try_skill_name(200074).as_deref(), Some("偏振"));
        // ④ 补充技能名表（应对技等种子库未收录项；7050261 = 应对！泡沫幻影）
        assert_eq!(
            protocol_wire::skill_names_extra_generated::skill_name_extra(7050261),
            Some("应对！泡沫幻影"),
            "补充表应覆盖种子库缺失的应对技"
        );
        // ③ buff/效果配置表（生成的 Rust 查表；2001001 级别 id 的命名来源）
        assert_eq!(
            protocol_wire::effect_names_generated::effect_name(200074).as_deref(),
            Some("偏振"),
            "生成的 buff 表（与桌面同源）应能解析 200074"
        );
        // 通用技（7000010「聚能」）由补充表兜底（此前落到 `技能#7000010` 占位）
        assert_eq!(try_skill_name(7000010).as_deref(), Some("聚能"));
        // 四表都不命中 ⇒ None（调用端显示 `技能#id` 占位，不猜名字）
        assert_eq!(try_skill_name(999_999_999), None);
    }

    /// ADR-183 批2 · S5：表演事件施伤者三级判定（roster 簇直查 > 玩家 id 校准 > 启发兜底）。
    ///
    /// 语义锚点：实机「技能归属错」的一半根因是伤害行无施放者；et=4 的 `f6.f1` 与 et=1
    /// 同构，走同一实现后伤害行可归属到具体精灵。
    #[test]
    fn actor_side_three_tier_resolution() {
        let roster = vec![RosterEntryRecord {
            side: "enemy".to_string(),
            slot: 3,
            cluster_id: 403,
            entity_id: 11,
            conf_id: 22,
            form_conf_id: 0,
            name: "水灵".to_string(),
            form: String::new(),
            types: Vec::new(),
            hp: 100,
            hp_max: 120,
            state: 3,
            battled: true,
            player_id: 907128850,
            used_skills: Vec::new(),
        }];
        let calibration = SideCalibration {
            my_player_id: Some(604988215),
            enemy_player_id: Some(907128850),
            // 段基未知（走旧启发分支的用例）：base=0 ⇒ 保持 <400 我 / ≥400 敌 的旧口径
            my_cluster_base: 0,
        };
        let no_mine = std::collections::HashMap::new();
        // ① roster 簇直查（簇 id 命中 ⇒ 侧别与槽位都由 roster 给出）
        assert_eq!(
            resolve_actor_side(Some(403), &roster, calibration, &no_mine),
            ("enemy".to_string(), Some(3))
        );
        // ② 校准表：原始值 = 玩家 id
        assert_eq!(
            resolve_actor_side(Some(604988215), &roster, calibration, &no_mine),
            ("my".to_string(), None)
        );
        // ③ ADR-453 D2：段基未知 ⇒ fail-closed（不再按 <400=我 硬猜）
        assert_eq!(
            resolve_actor_side(Some(2), &roster, calibration, &no_mine),
            (String::new(), None)
        );
        assert_eq!(
            resolve_actor_side(Some(405), &roster, calibration, &no_mine),
            (String::new(), None)
        );
        // 无观测 ⇒ 空侧别（不猜）
        assert_eq!(
            resolve_actor_side(None, &roster, calibration, &no_mine),
            (String::new(), None)
        );
        // 方向字面量映射（FFI 契约）
        assert_eq!(side_to_direction("my"), "c2s");
        assert_eq!(side_to_direction("enemy"), "s2c");
        assert_eq!(side_to_direction(""), "unknown");
    }

    fn cast_event(cluster: u64, skill: u64) -> protocol_wire::faint::PerformEvent {
        protocol_wire::faint::PerformEvent {
            event_type: 1,
            index: 0,
            ordinal: 0,
            packet_index: 0,
            skill_id: Some(skill),
            actor_slot: Some(cluster),
            // 2026-11-14 补（ADR-345 批）：`actor_player_id` 字段加入时本夹具漏跟
            //（cargo check 不编译 cfg(test) 未暴露；回放闸批以 cargo test 编译时抓到）。
            // 取 None = 该夹具只测 slot 通道，playerId 通道另有用例。
            actor_player_id: None,
            actor_side: None,
            target_side: None,
            target_cluster: None,
            dead: None,
            sync: Vec::new(),
            effect: None,
            change: None,
            pet_id: None,
            skill_bar: Vec::new(),
            // 协议直读批新增字段（属主会话 87c8e71ac）：测试桩不涉复活/补给/共鸣。
            revive: None,
            supply: None,
            resonance: None,
            // S5 批新增字段（并行改动）：测试桩不涉天气，缺省 None。
            weather: None,
        }
    }

    /// 2026-10-24 侧别根治：`0x130b`（本机 c2s 声明技能 + `command_slot`）× `0x1324` 施放
    /// ⇒ (簇, 槽) 唯一反推段基；多候选 ⇒ 不猜。
    #[test]
    fn declared_skill_proves_my_cluster_segment() {
        // 后手局：我方占高段 401..406，敌方低段 1..6；`0x132c` 整局缺席。
        let mut calib = SideCalibration::default();
        let mut mine = std::collections::HashMap::new();
        // 敌方 403 先施放，我方 401 后施放；我声明 7002 且 command_slot=1
        // ⇒ base = 401 - 1 + 1 = 401（槽位来自我自己的指令，双方同技能也能判）。
        let events = vec![cast_event(403, 7001), cast_event(401, 7002)];
        assert!(learn_my_cluster_from_casts(
            &events,
            &[(7002, Some(1), 5_000_000)],
            5_400_000,
            &mut calib,
            &mut mine,
        ));
        assert_eq!(calib.my_cluster_base, 401);
        // 段结构：我方 = 401..406（含本帧未施放的 403），敌方 = 1..6。
        assert_eq!(
            resolve_actor_side(Some(3), &[], calib, &mine),
            ("enemy".to_string(), Some(3)),
            "敌方簇一律判敌（旧启发 <400=我方 正是翻转根因）"
        );
        assert_eq!(
            resolve_actor_side(Some(402), &[], calib, &mine),
            ("my".to_string(), Some(2))
        );
        // 无槽位信息 ⇒ 退回「技能 id 唯一匹配簇」口径
        let mut calib_slotless = SideCalibration::default();
        let mut mine_slotless = std::collections::HashMap::new();
        assert!(learn_my_cluster_from_casts(
            &events,
            &[(7002, None, 5_000_000)],
            5_400_000,
            &mut calib_slotless,
            &mut mine_slotless,
        ));
        assert_eq!(calib_slotless.my_cluster_base, 401);
        // 声明超出 30s 窗口 ⇒ 不认领（防跨回合同名技能误判）
        let mut calib2 = SideCalibration::default();
        let mut mine2 = std::collections::HashMap::new();
        learn_my_cluster_from_casts(
            &events,
            &[(7002, Some(1), 0)],
            60_000_000,
            &mut calib2,
            &mut mine2,
        );
        assert_eq!(calib2.my_cluster_base, 0);
        // 双方同技能且无槽位信息（两个候选簇）⇒ 归属不明，不猜
        let mut calib3 = SideCalibration::default();
        let mut mine3 = std::collections::HashMap::new();
        let ambiguous = vec![cast_event(2, 7001), cast_event(402, 7001)];
        learn_my_cluster_from_casts(
            &ambiguous,
            &[(7001, None, 1_000_000)],
            1_100_000,
            &mut calib3,
            &mut mine3,
        );
        assert_eq!(calib3.my_cluster_base, 0);
        assert!(mine3.is_empty());
    }

    /// 2026-10-24：`0x132c` 分侧按 **player_id**（不是帧序），槽序 = 同侧簇升序。
    /// 帧序一变（前 6 敌后 6 我 不成立）时旧实现整排翻转；本测锁「身份优先」语义。
    #[test]
    fn roster_split_by_player_id_not_frame_order() {
        use protocol_wire::battle_roster::RosterPet;
        let pet = |cluster: u64, pid: u64| RosterPet {
            cluster_id: cluster,
            entity_id: cluster + 1000,
            conf_id: cluster + 2000,
            form_conf_id: 0,
            player_id: pid,
            level: 60,
            state: 3,
            battled: true,
            hp: 100,
            hp_max: 100,
            used_skills: Vec::new(),
        };
        let my_pid = 604988215u64;
        // 模拟帧序：我方 6 只在**前**、敌方 6 只在后（与 PC 实测帧序相反）。
        let mut pets = Vec::new();
        for i in 0..6u64 {
            pets.push(pet(401 + i, my_pid));
        }
        for i in 0..6u64 {
            pets.push(pet(1 + i, 907128850));
        }
        let assigned = assign_roster_sides(&pets, Some(my_pid)).expect("player_id 分侧");
        assert_eq!(assigned.len(), 12);
        // 我方 401..406 ⇒ 槽 1..6；敌方 1..6 ⇒ 槽 1..6（与帧序无关）
        for (is_my, slot, index) in &assigned {
            if *is_my {
                assert_eq!(*slot, pets[*index].cluster_id - 400);
            } else {
                assert_eq!(*slot, pets[*index].cluster_id);
            }
        }
        // 身份未知 + 12 条 ⇒ PC 帧序口径（前 6 敌、后 6 我）。输出按簇升序，
        // 故按簇断言：本假数据我方在前 ⇒ 401..406 被帧序判为「敌」、1..6 判为「我」。
        let by_index = assign_roster_sides(&pets, None).expect("帧序口径");
        for (is_my, slot, index) in &by_index {
            let cluster = pets[*index].cluster_id;
            assert_eq!(*is_my, cluster < 400, "帧序口径下 is_my = 帧序后半");
            assert_eq!(*slot, if cluster >= 400 { cluster - 400 } else { cluster });
        }
        // 身份未知 + 不足 12 条 ⇒ 不猜
        assert!(assign_roster_sides(&pets[..4], None).is_none());
    }

    /// ADR-183 批5 窄口径注入：HP / 最大 HP / 能量 / 名字 / 阵亡（含命格单一计账）。
    ///
    /// 语义锚点：Android 悬浮助手在协议模式下需要引擎血量=真实血量，否则伤害预估/军师
    /// 基于影子仿真的假状态。本测断言：标量写入、占位槽跳过、阵亡扣命格一次且置
    /// `faint_accounted`（与 `process_faints` 单一计账点对齐，防双扣）。
    /// ADR-329 1b-2 验收：两个句柄互不干扰——这是「闸 1 回放 + 线上采集并发」的结构前提。
    #[test]
    fn session_handles_are_isolated() {
        let _guard = SESSION_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let snap = |hp: i32| {
            format!(
                r#"{{"my":{{"pets":[{{"name":"甲","types":["light"],"hp":{hp},
                    "attack":100,"magic_attack":100,"defense":100,"magic_defense":100,"speed":100,
                    "skills":[{{"name":"光刃","power":80,"type":"light","category":"physical","energy_cost":3}}]}}]}},
                   "enemy":{{"pets":[{{"name":"乙","types":["water"],"hp":{hp},
                    "attack":100,"magic_attack":100,"defense":100,"magic_defense":100,"speed":100,
                    "skills":[{{"name":"水刃","power":80,"type":"water","category":"physical","energy_cost":3}}]}}]}}}}"#
            )
        };
        use crate::battle_session::FfiBattleSessionHandle;
        let a = FfiBattleSessionHandle::create(&snap(300), "Free").expect("句柄 A 开局");
        let b = FfiBattleSessionHandle::create(&snap(400), "Free").expect("句柄 B 开局");
        assert_ne!(
            a.snapshot_json(),
            b.snapshot_json(),
            "两个句柄的快照应各自独立（不同 hp 开局）"
        );
        let b_before = b.snapshot_json();
        // 只推进 A：写入一次协议真值（hp 变化）
        let _ = a.apply_protocol_truth(r#"{"myIndex":0,"sides":{"my":[{"slot":1,"hp":10}]}}"#);
        assert_eq!(
            b.snapshot_json(),
            b_before,
            "推进 A 不得影响 B —— 全局单例做不到这一点"
        );
    }

    /// ADR-329 1b-2：句柄版「推进 → 注入 → 读回」往返（全程不依赖进程级全局）。
    #[test]
    fn handle_step_and_truth_roundtrip() {
        let _guard = SESSION_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let snap = |hp: i32| {
            format!(
                r#"{{"my":{{"pets":[{{"name":"甲","types":["light"],"hp":{hp},
                    "attack":100,"magic_attack":100,"defense":100,"magic_defense":100,"speed":100,
                    "skills":[{{"name":"光刃","power":80,"type":"light","category":"physical","energy_cost":3}}]}}]}},
                   "enemy":{{"pets":[{{"name":"乙","types":["water"],"hp":{hp},
                    "attack":100,"magic_attack":100,"defense":100,"magic_defense":100,"speed":100,
                    "skills":[{{"name":"水刃","power":80,"type":"water","category":"physical","energy_cost":3}}]}}]}}}}"#
            )
        };
        use crate::battle_session::FfiBattleSessionHandle;
        let h = FfiBattleSessionHandle::create(&snap(300), "Free").expect("句柄开局");
        let other = FfiBattleSessionHandle::create(&snap(500), "Free").expect("另一句柄开局");
        let other_before = other.snapshot_json();

        // ① 句柄推进回合（不经全局 battle_step）
        let turn_before = serde_json::from_str::<serde_json::Value>(&h.snapshot_json())
            .expect("快照是 JSON")["turn"]
            .as_i64()
            .unwrap_or(0);
        h.step(r#"{"type":"use_skill","skill_index":0}"#)
            .expect("句柄 step 应成功");
        let after_step: serde_json::Value =
            serde_json::from_str(&h.snapshot_json()).expect("快照是 JSON");
        assert!(
            after_step["turn"].as_i64().unwrap_or(0) > turn_before,
            "回合应推进（before={turn_before}, after={}）",
            after_step["turn"]
        );

        // ② 注入真值 → 读回（正文走 battle-core::protocol_apply 单点）
        h.apply_protocol_truth(r#"{"myIndex":0,"sides":{"my":[{"slot":1,"hp":7}]}}"#)
            .expect("句柄注入应成功");
        let after_truth: serde_json::Value =
            serde_json::from_str(&h.snapshot_json()).expect("快照是 JSON");
        assert_eq!(
            after_truth["sides"][0]["pets"][0]["hp"].as_i64(),
            Some(7),
            "协议 HP 真值必须回读到快照"
        );

        // ③ 另一句柄逐字节不变（并发回放的结构前提）
        assert_eq!(
            other.snapshot_json(),
            other_before,
            "推进 A 不得影响 B —— 全局单例做不到这一点"
        );
    }

    #[test]
    fn apply_protocol_live_writes_scalars_and_accounts_faint_once() {
        let _guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(
            r#"{
                "my": {"pets": [
                    {"name": "甲", "types": ["dark"], "hp": 300,
                     "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                     "skills": [{"name": "撕咬", "power": 40, "type": "dark", "category": "physical", "energy_cost": 3}]},
                    {"name": "乙", "types": ["dark"], "hp": 250,
                     "attack": 100, "magic_attack": 60, "defense": 90, "magic_defense": 80, "speed": 80,
                     "skills": [{"name": "撕咬", "power": 40, "type": "dark", "category": "physical", "energy_cost": 3}]}
                ]},
                "enemy": {"pets": [
                    {"name": "丙", "types": ["water"], "hp": 320,
                     "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                     "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
                ]}
            }"#
                .to_string(),
            "Free".to_string(),
        )
        .expect("开局成功");

        let lives_before = {
            let guard = crate::battle_session::session_lock();
            guard.as_ref().expect("会话存在").state.sides[0].lives
        };

        let receipt = battle_apply_protocol_live(
            r#"{"myIndex":0,"sides":{
                "my":[
                    {"slot":1,"name":"甲改","hp":120,"hpMax":260,"energy":3,"fainted":false},
                    {"slot":2,"fainted":true}
                ],
                "enemy":[{"slot":1,"hp":200,"energy":5}]
            }}"#
                .to_string(),
        )
        .expect("有活动会话 ⇒ 必有回执");
        let receipt: serde_json::Value = serde_json::from_str(&receipt).expect("合法 JSON");
        assert_eq!(receipt["applied"].as_u64(), Some(3), "三行都写入");
        assert_eq!(receipt["nameChanged"].as_u64(), Some(1), "只有第一行改名");
        assert_eq!(receipt["faintsAccounted"].as_u64(), Some(1), "只扣一次命格");

        {
            let guard = crate::battle_session::session_lock();
            let sess = guard.as_ref().expect("会话存在");
            let side = &sess.state.sides[0];
            assert_eq!(side.pets[0].current_hp, 120, "HP 真值写入");
            assert_eq!(side.pets[0].max_hp, 260, "HP 上限写入");
            assert_eq!(side.pets[0].energy, 3, "能量写入");
            assert_eq!(side.pets[0].spec.name, "甲改", "协议名写入");
            assert!(side.pets[1].fainted, "阵亡标记写入");
            assert_eq!(side.pets[1].current_hp, 0, "阵亡即 0 血");
            assert!(side.pets[1].faint_accounted, "命格单一计账标记置位");
            assert_eq!(
                side.lives,
                lives_before - 1,
                "基性命格扣减 = 1（无特性时），且只扣一次"
            );
            assert_eq!(sess.state.sides[1].pets[0].current_hp, 200, "敌方 HP 写入");
        }

        // 幂等：同一载荷再注入，阵亡行不得二次扣命格。
        let lives_after_first = {
            let guard = crate::battle_session::session_lock();
            guard.as_ref().expect("会话存在").state.sides[0].lives
        };
        let receipt = battle_apply_protocol_live(
            r#"{"myIndex":0,"sides":{"my":[{"slot":2,"fainted":true}]}}"#.to_string(),
        )
        .expect("回执");
        let receipt: serde_json::Value = serde_json::from_str(&receipt).expect("合法 JSON");
        assert_eq!(receipt["faintsAccounted"].as_u64(), Some(0), "同状态重复注入不重复记账");
        {
            let guard = crate::battle_session::session_lock();
            assert_eq!(
                guard.as_ref().expect("会话存在").state.sides[0].lives,
                lives_after_first,
                "命格不得二次扣减（ADR-132 双杀根修）"
            );
        }
        let _ = battle_end();
    }

    /// ADR-183 批5 窄口径注入：无活动会话 ⇒ `None`（不构造空回执兜底，L1-019）。
    #[test]
    fn apply_protocol_live_degrades_without_session() {
        let _guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        assert_eq!(
            battle_apply_protocol_live(r#"{"sides":{"my":[{"slot":1,"hp":1}]}}"#.to_string()),
            None
        );
        assert_eq!(battle_apply_protocol_live("not json".to_string()), None);
    }

    /// ADR-183 批6 · S11：名单归并不丢对手资料（只有 0x3bc 帧带昵称/role id）。
    #[test]
    fn merge_lineup_preserves_opponent_profile() {
        let mk = |my: Vec<&str>, enemy: Vec<&str>, at: u64| LatestLineup {
            my_whitelist_json: "[]".to_string(),
            enemy_whitelist_json: "[]".to_string(),
            t_wall_usec: at,
            turn_hint: None,
            walk_exact: true,
            note: String::new(),
            my_pets: my.into_iter().map(str::to_string).collect(),
            enemy_pets: enemy.into_iter().map(str::to_string).collect(),
            opponent_nickname: None,
            opponent_role_id: None,
        };
        let mut base = mk(vec!["甲"], vec!["乙", "丙"], 1);
        base.opponent_nickname = Some("小帆船".to_string());
        base.opponent_role_id = Some(907128850);
        let mut slot = Some(base);
        // 0x1316 后续帧名单更少（敌方仅 1 只）：不夺权，对手资料天然保留。
        merge_lineup(&mut slot, mk(vec!["甲"], vec!["乙"], 9));
        assert_eq!(
            slot.as_ref().and_then(|l| l.opponent_nickname.as_deref()),
            Some("小帆船")
        );
        // 同数量 + 更新时钟 ⇒ 夺权，但新帧不带对手资料，必须沿用旧值。
        merge_lineup(&mut slot, mk(vec!["甲"], vec!["乙", "丁"], 10));
        assert_eq!(
            slot.as_ref().and_then(|l| l.opponent_nickname.as_deref()),
            Some("小帆船"),
            "换名单不得丢掉 0x3bc 已得的对手昵称"
        );
        assert_eq!(
            slot.as_ref().and_then(|l| l.opponent_role_id),
            Some(907128850),
            "role id 同口径保留"
        );
    }

    /// ADR-345 批（2026-11-14 · L2-010 三端核查）：**我方名单集合变化 ⇒ 无条件夺权**——
    /// 0x3bc 漏采时（`begin_new_game_epoch` 不触发），旧「总条数多者胜」会让新局部分名单
    /// （敌方仅揭示 1 只）压不过上一局整份 ⇒ `poll_lineup_whitelist` 整局供应上一局名单。
    /// 变异验证：去掉 merge_lineup 的 `my_changed ||` 即本测试失败。
    #[test]
    fn merge_lineup_replaces_when_my_set_changes_even_if_smaller() {
        let mk = |my: Vec<&str>, enemy: Vec<&str>, at: u64| LatestLineup {
            my_whitelist_json: "[]".to_string(),
            enemy_whitelist_json: "[]".to_string(),
            t_wall_usec: at,
            turn_hint: None,
            walk_exact: true,
            note: String::new(),
            my_pets: my.into_iter().map(str::to_string).collect(),
            enemy_pets: enemy.into_iter().map(str::to_string).collect(),
            opponent_nickname: None,
            opponent_role_id: None,
        };
        // 上一局：我 6 敌 6（总 12）；新局：我方换了一只（集合变化）+ 敌方仅揭示 1（总 7）。
        let mut base = mk(vec!["甲", "乙", "丙", "丁", "戊", "己"], vec!["A", "B", "C", "D", "E", "F"], 100);
        base.opponent_nickname = Some("旧对手".to_string());
        let mut slot = Some(base);
        merge_lineup(
            &mut slot,
            mk(vec!["甲", "乙", "丙", "丁", "戊", "庚"], vec!["新揭示"], 200),
        );
        let latest = slot.as_ref().expect("新局帧必须夺权");
        assert_eq!(latest.enemy_pets, vec!["新揭示".to_string()], "敌方不得残留上一局名单");
        assert_eq!(
            latest.opponent_nickname.as_deref(),
            Some("旧对手"),
            "0x1316 的 f6.6.1.2 同帧可得，但本用例只验证 0x3bc 来源的沿用"
        );
    }

    /// ADR-345 批：同一局内的 V23 语义不回归——我方名单未变时，更全的敌方名单仍胜
    /// （0x3bc 给 6 只、0x1316 对局中只给 1 只，不得用 1 只盖掉 6 只）。
    #[test]
    fn merge_lineup_keeps_larger_enemy_within_same_my() {
        let mk = |my: Vec<&str>, enemy: Vec<&str>, at: u64| LatestLineup {
            my_whitelist_json: "[]".to_string(),
            enemy_whitelist_json: "[]".to_string(),
            t_wall_usec: at,
            turn_hint: None,
            walk_exact: true,
            note: String::new(),
            my_pets: my.into_iter().map(str::to_string).collect(),
            enemy_pets: enemy.into_iter().map(str::to_string).collect(),
            opponent_nickname: None,
            opponent_role_id: None,
        };
        let mut slot = Some(mk(vec!["甲", "乙"], vec!["A", "B", "C", "D", "E", "F"], 100));
        merge_lineup(&mut slot, mk(vec!["甲", "乙"], vec!["A"], 200));
        let latest = slot.as_ref().expect("slot 恒有值");
        assert_eq!(
            latest.enemy_pets.len(),
            6,
            "同局更全名单（0x3bc 6 只）不被部分名单（0x1316 1 只）覆盖"
        );
    }

    /// ADR-183 批5：出战位实体锚映射（`0x131a on_field` → roster 槽位）——按实体不按名字。
    #[test]
    fn active_slot_maps_by_entity_not_name() {
        let row = |side: &str, slot: u64, entity: u64, name: &str| RosterEntryRecord {
            side: side.to_string(),
            slot,
            cluster_id: slot,
            entity_id: entity,
            conf_id: 1,
            form_conf_id: 0,
            name: name.to_string(),
            form: String::new(),
            types: Vec::new(),
            hp: 100,
            hp_max: 100,
            state: 3,
            battled: true,
            player_id: 1,
            used_skills: Vec::new(),
        };
        // 同侧同名两只：实体锚必须能区分（名字匹配在此场景必错，L1-019）。
        let roster = vec![row("my", 1, 111, "水灵"), row("my", 2, 222, "水灵")];
        assert_eq!(active_slot_of(Some(222), &roster, "my"), Some(2));
        assert_eq!(active_slot_of(Some(111), &roster, "my"), Some(1));
        // 侧别不符 / 未观测 ⇒ None（不猜）
        assert_eq!(active_slot_of(Some(111), &roster, "enemy"), None);
        assert_eq!(active_slot_of(None, &roster, "my"), None);
        assert_eq!(active_slot_of(Some(999), &roster, "my"), None);
    }

    /// ADR-183 批5：出战位注入只切「合法且存活」的槽（阵亡/占位槽不切）。
    #[test]
    fn apply_protocol_live_sets_active_slot_skipping_fainted() {
        let _guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(
            r#"{
                "my": {"pets": [
                    {"name": "甲", "types": ["dark"], "hp": 300,
                     "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                     "skills": [{"name": "撕咬", "power": 40, "type": "dark", "category": "physical", "energy_cost": 3}]},
                    {"name": "乙", "types": ["dark"], "hp": 250,
                     "attack": 100, "magic_attack": 60, "defense": 90, "magic_defense": 80, "speed": 80,
                     "skills": [{"name": "撕咬", "power": 40, "type": "dark", "category": "physical", "energy_cost": 3}]}
                ]},
                "enemy": {"pets": [
                    {"name": "丙", "types": ["water"], "hp": 320,
                     "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                     "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
                ]}
            }"#
                .to_string(),
            "Free".to_string(),
        )
        .expect("开局成功");

        // 协议出战位 = 我方第 2 槽 ⇒ 引擎 current_idx 切到 1。
        let receipt = battle_apply_protocol_live(
            r#"{"myIndex":0,"activeSlots":{"my":2},"sides":{}}"#.to_string(),
        )
        .expect("回执");
        let receipt: serde_json::Value = serde_json::from_str(&receipt).expect("合法 JSON");
        assert_eq!(receipt["activeSet"].as_u64(), Some(1), "出战位切换计数");
        {
            let guard = crate::battle_session::session_lock();
            assert_eq!(
                guard.as_ref().expect("会话").state.sides[0].current_idx,
                1,
                "协议出战位（第 2 槽）生效"
            );
        }

        // 第 2 槽阵亡后再下发同一出战位 ⇒ 不得切到阵亡槽。
        battle_apply_protocol_live(
            r#"{"myIndex":0,"sides":{"my":[{"slot":2,"fainted":true}]}}"#.to_string(),
        )
        .expect("回执");
        let receipt = battle_apply_protocol_live(
            r#"{"myIndex":0,"activeSlots":{"my":2},"sides":{}}"#.to_string(),
        )
        .expect("回执");
        let receipt: serde_json::Value = serde_json::from_str(&receipt).expect("合法 JSON");
        assert_eq!(receipt["activeSet"].as_u64(), Some(0), "阵亡槽不切出战位");
        let _ = battle_end();
    }

    /// ADR-243（2026-10-31 协议实证，取代 ADR-094「hint 为动作序号」）：回合号 =
    /// `0x131a.turn`，推进即收束。锁定「boundary → 动作 → poll」顺序与判据（FFI 口径）。
    #[test]
    fn round_assembly_wiring_advances_by_protocol_turn() {
        use protocol_wire::round_assembly::{RoundAssembler, RoundSide};
        let mut asm = RoundAssembler::new();
        assert_eq!(asm.state_snapshot().round_no, 0, "开局回合号 = 0");
        // 第 1 回合：双方各施放一次 ⇒ poll 收束 ⇒ 回合 1（= 协议 turn）
        asm.boundary(Some(1));
        asm.note_action(RoundSide::My, true, false);
        asm.note_action(RoundSide::Enemy, true, false);
        asm.poll(Some(1));
        assert_eq!(asm.state_snapshot().round_no, 1);
        // hint 跳到 5：协议已走过 2/3/4（漏帧）⇒ 补 3 个空回合，回合号连续不跳号
        asm.boundary(Some(5));
        assert_eq!(
            asm.state_snapshot().round_no,
            4,
            "漏帧补空回合（ADR-243：不静默吞回合、不跳号）"
        );
        // 本回合只有我方行动 ⇒ 不收束
        asm.note_action(RoundSide::My, true, false);
        asm.poll(Some(5));
        assert_eq!(asm.state_snapshot().round_no, 4, "单侧行动不收束");
        // 敌方行动后再次 poll ⇒ 收束 ⇒ 回合 5
        asm.note_action(RoundSide::Enemy, true, false);
        asm.poll(Some(5));
        assert_eq!(asm.state_snapshot().round_no, 5);
        // 伤害行（counts_as_action=false）不计行动：即使双方都「有动作」也不收束
        asm.note_action(RoundSide::My, true, false);
        asm.note_action(RoundSide::My, false, false);
        asm.note_action(RoundSide::Enemy, false, false);
        asm.poll(Some(5));
        assert_eq!(
            asm.state_snapshot().round_no,
            5,
            "伤害行不计行动（Windows countsAsAction=false 同口径）"
        );
        // 新局全清
        asm.reset();
        assert_eq!(asm.state_snapshot().round_no, 0);
    }

    /// ADR-094 交错时序（2026-10-24 实机「下一回合动作归上一回合」根修的语义锁定）：
    /// - hint 变化点先 boundary，其后动作落**新桶**（进行中回合 = round_no+1）；
    /// - 收束时 round_no +1 恰等于进行中号 ⇒ 行归属前后一致，不再差一拍。
    #[test]
    fn round_events_interleaved_hint_change_splits_rounds() {
        use protocol_wire::round_assembly::{RoundAssembler, RoundSide};
        let mut asm = RoundAssembler::new();
        // R1：hint=1，双方行动 ⇒ poll 收束 → round_no=1
        asm.boundary(Some(1));
        asm.note_action(RoundSide::My, true, false);
        asm.note_action(RoundSide::Enemy, true, false);
        asm.poll(Some(1));
        assert_eq!(asm.state_snapshot().round_no, 1);
        // R2 开始：hint=2（变化点 boundary——第 1 次变化不强收）→ 我方动作
        // **归属 = round_no+1 = 2**（Windows「进行中回合」口径，不再标 1）
        asm.boundary(Some(2));
        asm.note_action(RoundSide::My, true, false);
        let in_progress = asm.state_snapshot().round_no + 1;
        assert_eq!(in_progress, 2, "进行中回合 = 已收束 +1（差一拍修复的锚点）");
        // 敌方行动 → poll 自然收束 → round_no=2：与行归属一致
        asm.note_action(RoundSide::Enemy, true, false);
        asm.poll(Some(2));
        assert_eq!(
            asm.state_snapshot().round_no,
            in_progress,
            "收束后 round_no == 行盖的进行中号（前后一致）"
        );
    }

    /// 映射链路直查种子库（2026-08-24 重构回归）：
    /// query_skill_by_game_id / query_pet_by_game_id 不再经 team_db 映射表，
    /// 直接查 seed_rust.db（skills.id 即 game_skill_id；pet_forms.game_pet_id 即 baseConfId）。
    /// 测试样例取真实数据（背袭 id=7000090；迪莫 game_pet_id=3004）。
    /// 注：迪莫的 game_pet_id 曾为 16000007，2026-09-13 数据刷新后官方编号变更
    /// 为 3004（seed.db / .dev_data/loy_showdown.sqlite / seed_rust.db 三库一致，
    /// 全表 game_pet_id 最大值 5028），故断言以当前权威产物实测值为准。
    #[test]
    fn game_id_mapping_direct_query() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        // 技能：真实 game_skill_id 命中
        let s = query_skill_by_game_id(7000090);
        assert!(s.is_some(), "skills.id=7000090 应命中（背袭）");
        assert_eq!(s.as_ref().unwrap().name, "背袭");
        // 技能：不存在的 id → None（Rust schema id 即 game_id，无映射表可兜底）
        assert!(query_skill_by_game_id(1).is_none(), "id=1 不存在应返回 None");
        // 精灵：真实 game_pet_id 命中（2026-09-13 数据刷新后迪莫为 3004）
        let p = query_pet_by_game_id(3004);
        assert!(p.is_some(), "pet_forms.game_pet_id=3004 应命中（迪莫）");
        assert_eq!(p.as_ref().unwrap().pet_name, "迪莫");
        // 精灵：不存在的 baseConfId → None
        assert!(query_pet_by_game_id(99_999_999).is_none(), "不存在的 baseConfId 应返回 None");
    }

    /// 未知映射修复回环（2026-08-24 重构）：update_skill_game_id 直接改
    /// seed_rust.db skills.id（=game_skill_id）并同步 pet_form_skills 外键。
    #[test]
    fn skill_game_id_remap_roundtrip() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        let old_id = 7000090u32; // 背袭
        let new_id = 100_000_000u32; // 远超出 game_skill_id 范围，保证不存在
        assert!(query_skill_by_game_id(new_id).is_none(), "前置：new_id 不存在");
        // 外键同步验证辅助：统计学习表中的引用数
        let cnt = |sid: u32| -> i64 {
            db_conn()
                .query_row(
                    "SELECT COUNT(1) FROM pet_form_skills WHERE skill_id = ?1",
                    &[&sid],
                    |r| r.get(0),
                )
                .unwrap_or(-1)
        };
        let cnt_old_before = cnt(old_id);
        // 未知映射修复：old → new
        assert!(update_skill_game_id(old_id, new_id), "重映射应成功");
        // 验证：new 命中且数据为背袭；old 无
        let s = query_skill_by_game_id(new_id).expect("重映射后 new_id 应命中");
        assert_eq!(s.name, "背袭");
        assert!(query_skill_by_game_id(old_id).is_none(), "old_id 重映射后应无技能");
        // 外键同步：学习表引用从 old 迁移到 new（数量守恒）
        assert_eq!(cnt(new_id), cnt_old_before, "学习表外键应同步迁移");
        assert_eq!(cnt(old_id), 0, "旧 id 不应残留学习引用");
        // 改回原状（共享临时库，防污染后续测试）
        assert!(update_skill_game_id(new_id, old_id), "还原应成功");
        assert!(query_skill_by_game_id(old_id).is_some(), "还原后 old_id 应恢复");
        assert_eq!(cnt(old_id), cnt_old_before, "还原后学习引用应恢复");
    }

    /// 错误映射修复回环（2026-08-24 重构）：apply_wrong_mapping_fix 将
    /// id=new_game_id 行纠正为 target 技能权威数据（含效果字段复制）。
    #[test]
    fn wrong_mapping_fix_roundtrip() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        let new_id = 100_000_002u32; // 不存在的 game_id，触发插入分支
        assert!(query_skill_by_game_id(new_id).is_none(), "前置：new_id 不存在");
        // 错误映射修复：new_id 应变为"主场优势"（权威行 id=7001000）
        assert!(apply_wrong_mapping_fix(
            "主场优势".to_string(),
            "棘刺".to_string(),
            new_id,
            7000100,
        ), "错误映射修复应成功");
        let s = query_skill_by_game_id(new_id).expect("修复后 new_id 应命中");
        assert_eq!(s.name, "主场优势", "技能名应纠正为 target");
        // 效果字段复制验证：与权威行（id=7001000 主场优势）一致
        let orig = query_skill_by_game_id(7001000).expect("权威行应存在");
        assert_eq!(s.power, orig.power, "威力应复制权威数据");
        assert_eq!(s.type_, orig.type_, "属性应复制权威数据");
        assert_eq!(s.category, orig.category, "类别应复制权威数据");
        // 清理：删除插入的新行，防污染共享临时库
        // 注意：db_conn() 返回的 DbGuard 持有全局 DB Mutex（非可重入），
        // 必须在块内提前释放，否则随后调用 query_skill_by_game_id →
        // db_conn() 会自死锁（历史问题：整个 FFI 测试套件跑到此处永久挂起）。
        {
            let conn = db_conn();
            conn.execute("DELETE FROM skills WHERE id = ?1", &[&new_id])
                .expect("清理新行");
        }
        assert!(query_skill_by_game_id(new_id).is_none(), "清理后应恢复 None");
    }

    /// AI 军师端到端：简化快照 → battle_core 最小状态 → MCTS → 动作 JSON。
    #[test]
    fn search_best_action_returns_action() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let json = r#"{
            "my": {
                "pets": [{
                    "name": "迪莫A", "types": ["light"], "hp": 150,
                    "skills": [
                        {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "priority": 1, "energy_cost": 5},
                        {"name": "光速踢", "power": 85, "type": "fighting", "category": "physical", "priority": 0, "energy_cost": 4},
                        {"name": "聚能", "power": 0, "type": "normal", "category": "status", "priority": 0, "energy_cost": 0}
                    ]
                }]
            },
            "enemy": {
                "pets": [{
                    "name": "水灵B", "types": ["water"], "hp": 160,
                    "skills": [
                        {"name": "水炮", "power": 110, "type": "water", "category": "magical", "priority": 0, "energy_cost": 7},
                        {"name": "寒冰", "power": 90, "type": "ice", "category": "magical", "priority": 0, "energy_cost": 5}
                    ]
                }]
            }
        }"#;
        let out = search_best_action(json.to_string(), 0, "Standard".to_string());
        assert!(out.is_some(), "应有合法动作（能源充足时至少可选技能）");
        let v: serde_json::Value =
            serde_json::from_str(out.as_deref().unwrap()).expect("合法 JSON");
        assert!(
            v["type"] == "use_skill" || v["type"] == "switch_pet" || v["type"] == "resonance_only",
            "动作类型非法: {}",
            v
        );
    }

    // ai_bridge_energy_rules_from_trait_registry /
    // ai_bridge_current_idx_sets_starter_without_reordering：随 ai_bridge 模块上移，
    // 已迁入 boundary-common（snapshot.rs 测试模块，断言逐字保留）。

    /// [P1-15] 会话态搜索入口（search_best_action_on_session）：在 battle_start
    /// 建立的**当前会话状态**上直接搜索（保留运行时能量/HP/增益减益全量，
    /// 非快照重播种），与快照搜索（search_best_action）互为补充。
    ///
    /// 验证：无会话 → null；活跃会话 → 合法动作 JSON；搜索只读（不推进回合）；
    /// 结束会话 → null。
    #[test]
    fn session_search_best_action_uses_current_session() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        // 清空可能残留的旧会话（单会话全局共享，保证本测试从空会话开始）
        let _ = battle_end();
        // 无会话 → null（与会话态搜索语义一致：依赖已建立的本地对战会话）
        assert!(
            search_best_action_on_session(0, "Free".to_string()).is_none(),
            "无活动会话时应返回 null"
        );
        let init = battle_start(json.to_string(), "Free".to_string()).expect("开局成功");
        let iv: serde_json::Value = serde_json::from_str(&init).expect("初始状态合法 JSON");
        // 初始能量由引擎按特性派生（无特性默认 10），非客户端传入
        assert_eq!(iv["sides"][0]["pets"][0]["energy"], 10, "初始能量应为引擎派生默认 10");
        // 活跃会话 → 合法动作
        let out = search_best_action_on_session(0, "Free".to_string());
        let v: serde_json::Value =
            serde_json::from_str(out.as_deref().expect("活跃会话应能搜出动作")).expect("合法 JSON");
        assert!(
            v["type"] == "use_skill" || v["type"] == "switch_pet" || v["type"] == "resonance_only",
            "动作类型非法: {v}"
        );
        // 会话态搜索只读：二次搜索应成功（搜索基于克隆状态，不推进会话）
        assert!(
            search_best_action_on_session(0, "Free".to_string()).is_some(),
            "会话态搜索为只读，二次搜索应成功"
        );
        // 结束会话后 → null
        let _ = battle_end();
        assert!(
            search_best_action_on_session(0, "Free".to_string()).is_none(),
            "会话结束后应返回 null"
        );
    }

    /// [P0-1] 回合结构化事件导出：battle_step_both 返回 JSON 含 `events` 数组，
    /// 且引擎各阶段头已产出 phase_start 事件（对齐 Dart setPhase 事件层）。
    #[test]
    fn step_both_exports_structured_events() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }, {
                "name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_end();
        battle_start(json.to_string(), "Free".to_string()).expect("开局成功");
        // 双方都出普攻（step_both 手动双操作）
        let a0 = r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#;
        let a1 = r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#;
        let out = battle_step_both(a0.to_string(), a1.to_string()).expect("回合执行成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("回合结果合法 JSON");
        let events = v["events"].as_array().expect("应含 events 数组");
        assert!(!events.is_empty(), "本回合应产出结构化事件");
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|e| e["kind"].as_str())
            .collect();
        assert!(
            kinds.contains(&"phase_start"),
            "应含 phase_start 阶段头事件，实际 kinds={kinds:?}"
        );
        // phase 标记非空（对齐 event_phases 契约）
        assert!(
            events.iter().all(|e| e["phase"].as_str().map_or(false, |p| !p.is_empty())),
            "事件应携带 phase 阶段标记"
        );
        let _ = battle_end();
    }

    /// [P0-6 · AC-02] 对手建模 ExperienceDB 会话内 roundtrip：
    /// 开局导入历史 → battle_step 记录玩家动作 → 导出本局新增记录（Kotlin 落库契约）。
    #[test]
    fn experience_records_load_record_export_roundtrip() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_end();

        // ① 无活动会话时 load → false
        assert!(
            !load_experience_records(r#"[]"#.to_string()),
            "无活动会话时应返回 false"
        );

        battle_start(json.to_string(), "Standard".to_string()).expect("开局成功");
        // ② 非法 JSON → false（load 内部先重建空库再解析，失败不中断会话）
        assert!(
            !load_experience_records("{bad".to_string()),
            "非法 JSON 应返回 false"
        );
        // ③ 导入历史记录（Kotlin 持久化契约：{context_key, action_key, timestamp}）
        let history = r#"[
            {"context_key":"pet1|pet2|high|mid","action_key":"skill:0:光之冲击","timestamp":1700000000000},
            {"context_key":"pet1|pet2|high|mid","action_key":"switch:1","timestamp":1700000001000}
        ]"#;
        assert!(
            load_experience_records(history.to_string()),
            "活动会话应能导入历史记录"
        );

        // ④ 执行一回合：玩家提交 use_skill；step 2.1 在 AI 决策前把玩家动作
        //    record 进 ExperienceDB（对齐 Flutter submitPlayerAction 采集时机）。
        let out = battle_step(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        );
        assert!(out.is_some(), "回合应执行成功");

        // ⑤ 导出本局新增记录：仅含本局 step 记录的玩家动作（历史导入只进聚合表，不重复导出）
        let exported = export_experience_records();
        assert!(!exported.is_empty(), "本局应有新增行为记录");
        let records: Vec<serde_json::Value> =
            serde_json::from_str(&exported).expect("导出应为合法 JSON 数组");
        assert_eq!(records.len(), 1, "一回合应恰记录 1 条玩家动作");
        let r0 = &records[0];
        for key in ["context_key", "action_key", "timestamp"] {
            assert!(
                r0.get(key).map_or(false, |v| !v.is_null()),
                "记录应含 {key} 字段: {r0}"
            );
        }
        // 上下文键 = {myPetId}|{oppPetId}|{hpTier}|{hpTier} 四段签名
        let ctx = r0["context_key"].as_str().expect("context_key 字符串");
        assert_eq!(ctx.split('|').count(), 4, "context_key 应为四段签名: {ctx}");
        assert!(
            r0["action_key"].as_str().unwrap_or_default().starts_with("skill:"),
            "本局玩家动作为 use_skill"
        );

        // ⑥ take_records 消费语义：二次导出为空串（Kotlin 每次 battle_end 前只取一次）
        assert!(
            export_experience_records().is_empty(),
            "take_records 语义：二次导出应为空"
        );

        let _ = battle_end();
    }

    /// [P0-8 · AC-06] 军师五区块（会话态）：battle_start → battle_step（step 内
    /// EnemyModel 记录敌方动作）→ session_advice 返回 局面总结/风险提示/我方建议/
    /// 敌方预测/博弈倾向 全区块 JSON（对齐 Flutter MctsBattleAdvisor.analyze 输出契约）。
    #[test]
    fn session_advice_exports_five_blocks() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_end();

        // ① 无会话 → null
        assert!(session_advice().is_none(), "无活动会话时应返回 null");

        battle_start(json.to_string(), "Standard".to_string()).expect("开局成功");
        // ② 执行一回合：step 内 EnemyModel 记录敌方（side1 AI）动作；
        //    P1-10 响应应带本回合双方动作（action0=玩家 use_skill / action1=AI 动作）
        let r = battle_step(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        );
        assert!(r.is_some(), "回合应执行成功");
        let step_v: serde_json::Value = serde_json::from_str(r.as_deref().unwrap()).expect("回合 JSON");
        assert_eq!(step_v["action0"]["type"], "use_skill", "应导出玩家动作 action0");
        assert_eq!(step_v["action0"]["skill_index"], 0, "action0 skill_index");
        assert!(
            step_v["action1"]["type"].as_str().map_or(false, |t| t == "use_skill" || t == "switch_pet" || t == "resonance_only"),
            "应导出 AI 动作 action1，实际 {:?}",
            step_v["action1"]["type"]
        );

        // ③ 五区块建议（会话当前状态全保真）
        let advice = session_advice().expect("会话中应能生成军师建议");
        let v: serde_json::Value =
            serde_json::from_str(&advice).expect("建议应为合法 JSON");
        assert!(
            v["turn"].as_i64().unwrap_or(0) >= 1,
            "turn 应为已推进的回合号"
        );
        assert!(!v["situation_summary"].as_str().unwrap_or_default().is_empty());
        assert!(v.get("risk_alert").is_some(), "risk_alert 键应存在（可为 null）");
        // 我方建议
        let my = &v["my_recommendation"];
        assert!(!my["best_action"].as_str().unwrap_or_default().is_empty());
        assert!(my["win_rate"].as_f64().unwrap_or(0.0) >= 0.0);
        assert!(!my["reason"].as_str().unwrap_or_default().is_empty());
        assert!(my.get("alternatives").is_some());
        // mixed_strategy 可为 null（止损短路/单动作）；action_win_rates 同
        // 敌方预测
        let pred = &v["enemy_prediction"];
        assert!(pred["confidence"].as_f64().unwrap_or(-1.0) >= 0.0);
        assert!(pred.get("predictions").is_some());
        // 博弈倾向（至少一次敌方动作观测后应有后验主风格）
        let tend = &v["tendency"];
        assert!(!tend["primary_style"].as_str().unwrap_or_default().is_empty());
        assert!(!tend["primary_label"].as_str().unwrap_or_default().is_empty());
        assert!(tend["primary_probability"].as_f64().unwrap_or(0.0) > 0.0);
        assert!(tend.get("confidence").is_some());
        assert!(tend.get("suggestion").is_some());

        let _ = battle_end();
    }

    /// [ADR-122 P0 · 标注链路] 会话态击杀威胁**标注**（旧三规则止损短路已废）：
    /// 敌方引擎实算可击杀当前精灵 ⇒ `my_recommendation.annotations` 出
    /// 「击杀威胁 + 死切机制」事实提示；建议本体**恒出搜索**（action_win_rates
    /// 非 null），不再返回固定假胜率 0.35、不再短路 MCTS。
    ///
    /// 场景（口径②「威胁判定必须引擎实算」）：
    /// - 敌方 magic_attack=120 显式注入（快照缺省 0，魔攻技伤害会归 0 不构成威胁），
    ///   水炮 110（magical）引擎实算远 ≥ 我方当前 HP 100 ⇒ 击杀威胁成立；
    /// - 我方当前精灵仅 status 技能 + 健康后备（保留换人动作在搜索动作空间内，
    ///   但是否换人由 MCTS 定，不再由规则短路）。
    #[test]
    fn session_advice_kill_threat_annotation_on_session() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        // ① 无会话 → null
        assert!(session_advice().is_none(), "无活动会话时应返回 null");

        let json = r#"{
            "my": {"pets": [
                {
                    "name": "平平A", "types": ["normal"], "hp": 100,
                    "skills": [{"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}]
                },
                {
                    "name": "草草B", "types": ["grass"], "hp": 120,
                    "skills": [
                        {"name": "撞击", "power": 40, "type": "normal", "category": "physical", "energy_cost": 5},
                        {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                    ]
                }
            ]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160, "attack": 120, "magic_attack": 120,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        battle_start(json.to_string(), "Free".to_string()).expect("开局成功");

        // ② 不推进回合：标注依赖当前会话态（引擎实算），建议来自搜索
        let advice = session_advice().expect("击杀威胁场景应产出军师建议");
        let v: serde_json::Value = serde_json::from_str(&advice).expect("建议应为合法 JSON");
        let my = &v["my_recommendation"];
        let notes = my["annotations"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect::<Vec<_>>();
        assert!(
            notes.iter().any(|n| n.contains("击杀威胁")),
            "应有击杀威胁标注（引擎实算），实际 {notes:?}"
        );
        assert!(
            notes.iter().any(|n| n.contains("死切机制")),
            "有击杀威胁时应摆死切机制账，实际 {notes:?}"
        );
        assert!(
            !my["reason"].as_str().unwrap_or_default().contains("紧急止损"),
            "旧止损短路文案不得复活"
        );
        assert!(
            my["action_win_rates"].is_object(),
            "建议必须来自搜索（短路已废，action_win_rates 应非 null），实际 {}",
            my["action_win_rates"]
        );

        let _ = battle_end();
    }

    /// P0-2 效果总览数据导出：pet JSON 携带 skill_overrides（非平凡覆写）与一次性修正
    /// next_skill_cost_delta / next_attack_cost_delta / next_attack_power_flat_bonus。
    #[test]
    fn state_exports_effect_override_fields() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 复用 battle_start 建立会话，验证 state_to_json 的 pet 字段。
        let json = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        let _ = battle_end();
        battle_start(json.to_string(), "Free".to_string()).expect("开局成功");
        let out = battle_step_both(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        )
        .expect("回合执行成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        // 每只 pet 均应含技能覆写数组（可为空）与一次性修正字段（可为 null）。
        for side in 0..2 {
            let pets = v["sides"][side]["pets"].as_array().expect("pets 数组");
            for p in pets {
                assert!(p.get("skill_overrides").is_some(), "pet 应含 skill_overrides 键");
                assert!(
                    p.get("next_skill_cost_delta").is_some(),
                    "pet 应含 next_skill_cost_delta 键"
                );
                assert!(
                    p.get("next_attack_cost_delta").is_some(),
                    "pet 应含 next_attack_cost_delta 键"
                );
                assert!(
                    p.get("next_attack_power_flat_bonus").is_some(),
                    "pet 应含 next_attack_power_flat_bonus 键"
                );
            }
        }
        let _ = battle_end();
    }

    /// 悬浮助手连锁修复（2026-09-03）测试用公共开局快照：
    /// 双方各 1 只显式六维精灵（我方物理输出 / 敌方法系输出），保证伤害公式
    /// 有非零攻防可演算。
    fn overlay_fixtures_snap() -> String {
        r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 300,
                "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                "skills": [
                    {"name": "光刃", "power": 90, "type": "light", "category": "physical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 320,
                "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#.to_string()
    }

    /// 敌方未知配置全枚举（2026-09-10）测试用开局快照：
    /// 在 [overlay_fixtures_snap] 基础上为**双方**注入 `base_stats`（六项种族值）
    /// 与 `nature_name`，驱动 `preview_skill_damages_v2` 的 `side_idx == 0`
    /// 内部全枚举分支（受击方 = 敌方，真实 IV×性格 未知）。
    fn overlay_fixtures_snap_with_base_stats() -> String {
        r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 300,
                "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                "nature_name": "固执 物攻+ 魔攻-",
                "base_stats": {"hp": 100, "attack": 120, "magic_attack": 100, "defense": 100, "magic_defense": 100, "speed": 100},
                "skills": [
                    {"name": "光刃", "power": 90, "type": "light", "category": "physical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 320,
                "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                "nature_name": "胆小 速度+ 物攻-",
                "base_stats": {"hp": 100, "attack": 100, "magic_attack": 130, "defense": 100, "magic_defense": 100, "speed": 120},
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#.to_string()
    }

    /// 技能槽回写（battle_replace_runtime_skill）：
    /// - 原位替换后 spec.skills 与 runtime 演算同步看到新技能；
    /// - 返回的状态 JSON 携带替换后的技能列表（Kotlin 直接刷新浮窗）；
    /// - 越界槽位拒绝（None）。
    #[test]
    fn replace_runtime_skill_replaces_slot_and_state() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(overlay_fixtures_snap(), "Free".to_string()).expect("开局成功");

        // 原位替换我方 0 号槽为「圣光斩」
        let out = battle_replace_runtime_skill(
            0, 0, 0,
            r#"{"name":"圣光斩","power":120,"type":"light","category":"physical","priority":0,"energy_cost":6}"#.to_string(),
        )
        .expect("回写成功应返回状态 JSON");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert_eq!(
            v["sides"][0]["pets"][0]["skills"][0]["name"].as_str().unwrap(),
            "圣光斩",
            "状态导出应看到回写后的技能"
        );
        // runtime 演算源（preview v2）同样取到新技能
        let preview = preview_skill_damages_v2(0);
        let pv: serde_json::Value = serde_json::from_str(&preview).expect("合法 JSON");
        assert_eq!(pv[0]["name"].as_str().unwrap(), "圣光斩", "预览应取回写后的技能");

        // 追加槽（slot_idx == 当前技能数）合法
        assert!(
            battle_replace_runtime_skill(
                1, 0, 1,
                r#"{"name":"涌泉","power":80,"type":"water","category":"magical","priority":0,"energy_cost":4}"#.to_string(),
            )
            .is_some(),
            "追加第 2 槽应成功"
        );

        // 越界（跳档 / 超 7 槽）拒绝
        assert!(
            battle_replace_runtime_skill(
                0, 0, 9,
                r#"{"name":"越界","power":1,"type":"normal","category":"physical","priority":0,"energy_cost":1}"#.to_string(),
            )
            .is_none(),
            "越界槽位应返回 None"
        );

        // 回写后的技能可被 battle_step_both 引用（横幅动作 → 引擎推进根因修复验证）
        let step = battle_step_both(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        );
        assert!(step.is_some(), "回写后的技能槽应可推进回合");
        let _ = battle_end();
    }

    /// PVE 验证规划器 FFI 导出（B11 前置，2026-11-02）：与 wasm `plan_nature_verification`
    /// 同名同义——JSON 往返走 `boundary_common` 共享 DTO，输出必含六维区间与按 score
    /// 降序的候选推荐；非法 JSON → `{"error":"bad input json"}` 不 panic。
    #[test]
    fn plan_nature_verification_ffi_roundtrips_shared_dto() {
        let input = serde_json::json!({
            "wild_base": {"hp":95,"attack":110,"magic_attack":70,"defense":90,"magic_defense":88,"speed":100},
            "wild_level": 30,
            "target_nature": {"increased":"speed","decreased":"attack"},
            "candidates": [
                {
                    "id":"in-window","name":"候选A",
                    "base": {"hp":95,"attack":110,"magic_attack":70,"defense":90,"magic_defense":88,"speed":11},
                    "level":60,"breakthrough_stage":0,"growth_level":0,
                    "nature": {"increased":null,"decreased":null},
                    "raw_ivs": {"hp":0,"attack":0,"magic_attack":0,"defense":0,"magic_defense":0,"speed":10},
                    "skills": []
                },
                {
                    "id":"too-fast","name":"候选B",
                    "base": {"hp":95,"attack":110,"magic_attack":70,"defense":90,"magic_defense":88,"speed":200},
                    "level":60,"breakthrough_stage":0,"growth_level":0,
                    "nature": {"increased":null,"decreased":null},
                    "raw_ivs": {"hp":0,"attack":0,"magic_attack":0,"defense":0,"magic_defense":0,"speed":10},
                    "skills": []
                }
            ]
        })
        .to_string();
        let raw = plan_nature_verification(input);
        let out: serde_json::Value = serde_json::from_str(&raw).expect("输出应为合法 JSON");
        assert!(out.get("error").is_none(), "不应报错: {raw}");
        let ranges = out["wild_ranges"].as_array().expect("wild_ranges 数组");
        assert_eq!(ranges.len(), 6, "六维区间");
        let recs = out["recommendations"].as_array().expect("recommendations 数组");
        assert_eq!(recs.len(), 2, "两条候选都应回传");
        // 已按 score 降序（与 wasm / damage-core 口径一致）。
        let s0 = recs[0]["score"].as_i64().unwrap();
        let s1 = recs[1]["score"].as_i64().unwrap();
        assert!(s0 >= s1, "score 应降序: {s0} >= {s1}");
        // 非法 JSON 诚实报错，不 panic。
        let bad = plan_nature_verification("not-json".to_string());
        assert!(bad.contains("bad input json"));
    }

    /// 技能面**整面写入**（battle_set_carried_skills，2026-11-01）：
    /// - 面级重建：长度 = 入参数组长度，**多余槽截断**（图鉴/进化尾巴不再残留）；
    /// - 状态导出与 runtime 演算同源（preview 取到同一个面）；
    /// - 空数组 / 超 7 条 / 非法 JSON → None（不写半面）。
    #[test]
    fn set_carried_skills_replaces_whole_face_and_truncates() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(overlay_fixtures_snap(), "Free".to_string()).expect("开局成功");

        let four = r#"[
            {"name":"火云车","power":90,"type":"fire","category":"physical","priority":0,"energy_cost":3},
            {"name":"闪燃","power":80,"type":"fire","category":"magical","priority":0,"energy_cost":3},
            {"name":"晒太阳","power":0,"type":"grass","category":"status","priority":0,"energy_cost":0},
            {"name":"贪婪","power":60,"type":"dark","category":"physical","priority":0,"energy_cost":2}
        ]"#;
        let out = battle_set_carried_skills(0, 0, four.to_string()).expect("整面写入应成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        let names: Vec<&str> = v["sides"][0]["pets"][0]["skills"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["name"].as_str().unwrap())
            // 导出面包含引擎通用技「聚能」（extra_skills），不属于携带槽位
            .filter(|n| *n != "聚能")
            .collect();
        assert_eq!(names.len(), 4, "面长度应等于入参条数：{names:?}");
        assert_eq!(names[0], "火云车");

        // 截断：写 2 条 ⇒ 面收缩到 2，旧的第 3/4 槽不得残留
        let two = r#"[
            {"name":"火云车","power":90,"type":"fire","category":"physical","priority":0,"energy_cost":3},
            {"name":"闪燃","power":80,"type":"fire","category":"magical","priority":0,"energy_cost":3}
        ]"#;
        let out2 = battle_set_carried_skills(0, 0, two.to_string()).expect("截断写入应成功");
        let v2: serde_json::Value = serde_json::from_str(&out2).expect("合法 JSON");
        let names2: Vec<&str> = v2["sides"][0]["pets"][0]["skills"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["name"].as_str().unwrap())
            .filter(|n| *n != "聚能")
            .collect();
        assert_eq!(names2, vec!["火云车", "闪燃"], "多余槽必须被截断：{names2:?}");

        // 演算源同源：preview 的携带技同样只剩 2 条（通用技「聚能」不计入携带面）
        let preview = preview_skill_damages_v2(0);
        let pv: serde_json::Value = serde_json::from_str(&preview).expect("合法 JSON");
        let preview_names: Vec<&str> = pv
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["name"].as_str().unwrap_or(""))
            .filter(|n| *n != "聚能")
            .collect();
        assert_eq!(
            preview_names,
            vec!["火云车", "闪燃"],
            "预览应与整面写入同源"
        );

        // 非法入参一律拒绝，不改动现有面
        assert!(battle_set_carried_skills(0, 0, "[]".to_string()).is_none(), "空数组应拒绝");
        assert!(
            battle_set_carried_skills(0, 0, "not-json".to_string()).is_none(),
            "非法 JSON 应拒绝"
        );
        let eight = format!("[{}]", vec![r#"{"name":"x","power":1,"type":"normal","category":"physical","priority":0,"energy_cost":1}"#; 8].join(","));
        assert!(battle_set_carried_skills(0, 0, eight).is_none(), "超 7 条应拒绝");
        let _ = battle_end();
    }

    /// ADR-263：播种声明 `assumed` ⇒ 军师停发（机读 reason，不是 None——否则前端本地
    /// 兜底会按同一推测面挑最高威力技）；整面真值写入后升级为 `carried`。
    #[test]
    fn assumed_skill_face_blocks_advice_until_whole_face_write() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let snap = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 300,
                "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                "skill_face_source": "assumed",
                "skills": [{"name": "花香", "power": 60, "type": "grass", "category": "physical", "energy_cost": 3}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "types": ["water"], "hp": 320,
                "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");

        let raw = battle_session::advice().expect("推测面必须返回停发载荷（不得为 None）");
        let v: serde_json::Value = serde_json::from_str(&raw).expect("合法 JSON");
        assert_eq!(v["state"], "unavailable");
        assert_eq!(v["reason"], "skill_face_uncalibrated");
        assert!(
            v["my_recommendation"].get("best_action").is_none(),
            "推测面不得产出 best_action：{v}"
        );

        // 协议/带入真值整面写入 ⇒ 升级为 carried（军师硬闸放行）。
        let four = r#"[
            {"name":"光刃","power":90,"type":"light","category":"physical","priority":0,"energy_cost":5},
            {"name":"潮涌","power":80,"type":"water","category":"magical","priority":0,"energy_cost":4},
            {"name":"折射","power":0,"type":"light","category":"status","priority":0,"energy_cost":2},
            {"name":"借用","power":60,"type":"normal","category":"physical","priority":0,"energy_cost":3}
        ]"#;
        let out = battle_set_carried_skills(0, 0, four.to_string()).expect("整面写入应成功");
        let v2: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert_eq!(
            v2["sides"][0]["pets"][0]["skill_face_source"], "carried",
            "整面真值写入必须升级可信度"
        );
        let _ = battle_end();
    }

    /// 2026-10-31 用户报障（恶血脉迪莫）：携带共鸣「愿力强化」+ 系别血脉 ⇒ 愿力冲击必须
    /// 同时出现在 ① 合法动作全集（「技能＋共鸣」形态）② 技能伤害预估（伤害非空）。
    #[test]
    fn wish_strike_appears_in_legal_actions_and_damage_preview() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let snap = r#"{
            "my": {"resonance_magic": "愿力强化", "pets": [{
                "name": "迪莫", "types": ["dark"], "hp": 300,
                "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                "bloodline_type": "type", "bloodline_element": "dark",
                "skills": [
                    {"name": "夜袭", "power": 60, "type": "dark", "category": "physical", "energy_cost": 2},
                    {"name": "光刃", "power": 80, "type": "light", "category": "physical", "energy_cost": 3}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵", "types": ["water"], "hp": 320,
                "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 3}]
            }]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");

        // ① 合法动作全集：愿力冲击只以「技能＋共鸣」出现（裸形态不得存在）
        // 契约 v2（ADR-298 D4-1）：信封 `{turn,state_fingerprint,actions}`。
        let legal: serde_json::Value =
            serde_json::from_str(&battle_legal_actions_json(0)).expect("合法 JSON");
        assert!(
            legal["turn"].as_i64().is_some(),
            "信封必须带决策回合: {legal}"
        );
        assert!(
            legal["state_fingerprint"].as_str().is_some_and(|s| !s.is_empty()),
            "信封必须带状态指纹: {legal}"
        );
        let rows = legal["actions"].as_array().expect("actions 数组");
        let wish = rows
            .iter()
            .find(|r| r["label"].as_str().unwrap_or("").contains("愿力冲击"))
            .expect("合法动作应含愿力冲击");
        assert!(
            wish["action_id"].as_str().unwrap_or("").ends_with("+resonance"),
            "愿力冲击必须是「技能＋共鸣」形态: {}",
            wish["action_id"]
        );
        assert_eq!(wish["energy_cost"].as_i64(), Some(2), "愿力冲击能耗 2");
        let wish_id = wish["action_id"].as_str().unwrap_or("");
        let bare_id = wish_id.trim_end_matches("+resonance");
        assert!(
            !rows.iter().any(|r| r["action_id"].as_str() == Some(bare_id)),
            "愿力冲击不得有裸 use_skill 形态（会绕过共鸣次数/冷却）: {bare_id}"
        );

        // ② 伤害预估：愿力冲击条目存在、恶系、威力 80、伤害非空
        let pv: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(0)).expect("合法 JSON");
        let row = pv
            .as_array()
            .expect("数组")
            .iter()
            .find(|r| r["name"] == "愿力冲击")
            .expect("伤害预估应含愿力冲击");
        assert_eq!(row["type"].as_str(), Some("dark"), "恶血脉 ⇒ 恶系变体: {row}");
        assert_eq!(row["power"].as_i64(), Some(80), "核心版威力 80: {row}");
        assert!(
            row["damage"].as_i64().unwrap_or(0) > 0,
            "愿力冲击伤害预估不得为空: {row}"
        );
        // 应对版 = 同一条目的应对通道（counterStatus + 威力 +150%），不是独立技能：
        // 应对成功伤害必须高于常态（80 → 应对后 ≈200 威力口径）。
        assert_eq!(row["counter_capable"].as_bool(), Some(true), "应对通道应可用: {row}");
        assert!(
            row["counter_damage"].as_i64().unwrap_or(0) > row["damage"].as_i64().unwrap_or(0),
            "应对成功伤害应高于常态（+150% 威力）: {row}"
        );

        // ③ 闭环：按「技能＋共鸣」推进一回合 ⇒ 引擎消耗共鸣、实际施放愿力冲击
        let wish_index = bare_id
            .rsplit(':')
            .next()
            .and_then(|s| s.parse::<usize>().ok())
            .expect("action_id 含技能索引");
        let out = battle_step_both(
            serde_json::json!({
                "type": "use_skill", "skill_index": wish_index, "use_resonance": true,
            })
            .to_string(),
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        )
        .expect("回合执行成功");
        assert!(
            out.contains("愿力冲击"),
            "回合日志应记录愿力冲击（共鸣→愿力冲击链路）: {out}"
        );
        let _ = battle_end();
    }

    /// 伤害预览 v2 + 敌方配置变体（**旧通道 = 回退路径**，2026-09-10 语义更新）：
    /// - 快照**未**注入 `base_stats` → `side_idx == 0` 的内部全枚举为空，回退旧
    ///   `battle_set_enemy_variants` 通道：无变体时 min = max = most，注入防御极值
    ///   变体后 min < max 且 most 落在区间内；
    /// - `side_idx == 1`（受击方 = 我方真值，配置确定）**不做任何范围展开**（既不全枚举，
    ///   也不消费变体）→ min = max = most（浮窗本批只显示我方技能，敌方视角不在目标内）。
    #[test]
    fn preview_v2_range_spans_enemy_variants() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(overlay_fixtures_snap(), "Free".to_string()).expect("开局成功");

        // 无变体：min == max == most
        let pv: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(0)).expect("合法 JSON");
        let skill0 = &pv[0];
        assert!(skill0["hp_percent"].as_f64().unwrap() > 0.0, "攻击技能应有伤害");
        assert_eq!(
            skill0["hp_percent_min"].as_f64().unwrap(),
            skill0["hp_percent"].as_f64().unwrap(),
            "无变体时 min = most"
        );

        // 注入敌方两极变体（铁壁低攻 vs 玻璃大炮：防/双攻/HP 同时两极）。本测试快照
        // 未注入 base_stats，故内部全枚举为空，此处验证的是**回退通道**仍能拉开范围。
        let ok = battle_set_enemy_variants(
            0,
            r#"[
                {"hp": 380, "attack": 40, "magic_attack": 45, "defense": 99999, "magic_defense": 99999, "speed": 80},
                {"hp": 260, "attack": 99999, "magic_attack": 99999, "defense": 1, "magic_defense": 1, "speed": 80}
            ]"#
            .to_string(),
        );
        assert!(ok, "变体写入应成功");

        let pv: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(0)).expect("合法 JSON");
        let skill0 = &pv[0];
        let mn = skill0["hp_percent_min"].as_f64().unwrap();
        let mx = skill0["hp_percent_max"].as_f64().unwrap();
        let most = skill0["hp_percent"].as_f64().unwrap();
        assert!(mn < mx, "防御两极变体应拉开范围: min={mn} max={mx}");
        assert!(
            mn <= most && most <= mx,
            "最可能值应落在区间内: most={most} [{mn},{mx}]"
        );

        // 敌方视角：受击方 = 我方真值（配置确定）→ 不做范围展开，min = max = most
        let pv1: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(1)).expect("合法 JSON");
        let eskill = &pv1[0];
        assert_eq!(
            eskill["name"].as_str().unwrap(),
            "水炮",
            "敌方视角应遍历敌方技能"
        );
        assert_eq!(
            eskill["hp_percent_min"].as_f64().unwrap(),
            eskill["hp_percent_max"].as_f64().unwrap(),
            "敌方视角不做范围展开 → min = max"
        );
        assert_eq!(
            eskill["hp_percent_min"].as_f64().unwrap(),
            eskill["hp_percent"].as_f64().unwrap(),
            "敌方视角 min = most"
        );
        let _ = battle_end();
    }

    /// 变体写入容错：无会话 / 非法 JSON → false（预览自动退化为无范围，不 panic）。
    #[test]
    fn set_enemy_variants_degrades_gracefully() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        assert!(!battle_set_enemy_variants(0, "[]".to_string()), "无会话应 false");
        battle_start(overlay_fixtures_snap(), "Free".to_string()).expect("开局成功");
        assert!(
            !battle_set_enemy_variants(0, "not-json".to_string()),
            "非法 JSON 应 false"
        );
        // 合法空数组 = 显式清空变体，返回 true
        assert!(battle_set_enemy_variants(0, "[]".to_string()));
        let _ = battle_end();
    }

    /// 伤害预览 v2 · 敌方未知配置**内部全枚举**（2026-09-10）：
    /// - 快照注入 `base_stats` 后，`side_idx == 0`（受击方 = 敌方）走 Rust 内部全枚举，
    ///   **无需** `set_enemy_variants` 即可让 `min < max`，且 most 落在区间内；
    /// - `side_idx == 1`（受击方 = 我方真值，配置确定）**不做枚举** → `min == max == most`
    ///   （浮窗本批只显示我方技能，敌方视角不在目标内）。
    #[test]
    fn preview_v2_side0_enumerates_unknown_defender() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(overlay_fixtures_snap_with_base_stats(), "Free".to_string())
            .expect("开局成功");

        // 我方视角：未注入任何变体，仅靠 base_stats 全枚举拉开范围
        let pv: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(0)).expect("合法 JSON");
        let skill0 = &pv[0];
        let mn = skill0["hp_percent_min"].as_f64().unwrap();
        let mx = skill0["hp_percent_max"].as_f64().unwrap();
        let most = skill0["hp_percent"].as_f64().unwrap();
        assert!(most > 0.0, "攻击技能应有伤害");
        assert!(mn < mx, "内部全枚举应拉开范围: min={mn} max={mx}");
        assert!(
            mn <= most && most <= mx,
            "most 应落在枚举区间内: most={most} [{mn},{mx}]"
        );

        // 敌方视角（E7 · ADR-206 D6 对齐 wasm / 2026-10-13 用户口径）：受击方 = 我方
        // 真值确定，攻击方 = 敌方未知 ⇒ 攻击方 IV×性格枚举拉开范围（旧契约「不做枚举
        // min=max」已废止——敌方技能伤害预估必须有范围）。
        let pv1: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(1)).expect("合法 JSON");
        let eskill = &pv1[0];
        assert_eq!(eskill["name"].as_str().unwrap(), "水炮", "敌方视角遍历敌方技能");
        let emn = eskill["hp_percent_min"].as_f64().unwrap();
        let emx = eskill["hp_percent_max"].as_f64().unwrap();
        assert!(emn <= emx, "敌方视角攻击方枚举 ⇒ 区间合法: [{emn},{emx}]");
        let emost = eskill["hp_percent"].as_f64().unwrap();
        assert!(
            emn <= emost && emost <= emx,
            "敌方视角 most 落在区间内: most={emost} [{emn},{emx}]"
        );
        // E7 新增字段透出：应对场景 + 有效威力 + 永久威力增量。
        assert!(
            eskill.get("counter_damage").is_some()
                && eskill.get("effective_power").is_some()
                && eskill.get("power_delta").is_some(),
            "v2 行应含 counter/effective_power/power_delta: {eskill}"
        );
        let _ = battle_end();
    }

    /// ADR-504：ffi 会话观测解集投影为六维候选约束（与 wasm 同源单点；只读、不改信念）。
    #[test]
    fn observed_stat_candidates_project_from_enemy_beliefs() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let base = damage_core::PetBaseStats::new(100, 120, 100, 100, 100, 100);
        let ivs = damage_core::IndividualValues::new(60, 60, 48, 60, 48, 60);
        let nature = damage_core::NatureModifier::new(
            Some(damage_core::StatType::Attack),
            Some(damage_core::StatType::Defense),
        );
        let truth =
            damage_core::calculate_pet_stats(&base, &ivs, &nature, damage_core::RoundingMode::Normal);
        let snap = format!(
            r#"{{
                "my": {{"pets": [{{
                    "name": "迪莫A", "types": ["light"], "hp": 350,
                    "attack": 160, "magic_attack": 140, "defense": 130, "magic_defense": 120, "speed": 180,
                    "skills": [{{"name": "光刃", "power": 110, "type": "light", "category": "physical", "energy_cost": 5}}]
                }}]}},
                "enemy": {{"pets": [{{
                    "name": "敌T", "types": ["water"], "hp": {hp},
                    "attack": {attack}, "magic_attack": {magic_attack},
                    "defense": {defense}, "magic_defense": {magic_defense}, "speed": {speed},
                    "base_stats": {{"hp": 100, "attack": 120, "magic_attack": 100, "defense": 100, "magic_defense": 100, "speed": 100}},
                    "skills": [{{"name": "水刃", "power": 90, "type": "water", "category": "physical", "energy_cost": 7}}]
                }}]}}
            }}"#,
            hp = truth.hp,
            attack = truth.attack,
            magic_attack = truth.magic_attack,
            defense = truth.defense,
            magic_defense = truth.magic_defense,
            speed = truth.speed,
        );
        battle_start(snap, "Free".to_string()).expect("开局成功");
        let enemy_pv: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(1)).unwrap();
        let observed = enemy_pv[0]["damage"].as_i64().unwrap();
        let r: serde_json::Value = serde_json::from_str(&observe_enemy_event(format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{observed}}}"#
        )))
        .unwrap();
        assert_eq!(r["status"], "applied", "观测应落入解集: {r}");
        let cands = battle_session::observed_stat_candidates_for_test(1);
        assert_eq!(cands.len(), 1, "仅观测到槽 0 的候选");
        assert_eq!(cands[0].slot, 0);
        assert!(!cands[0].by_stat.is_empty());
        assert!(cands[0]
            .to_damage_candidates()
            .iter()
            .any(|(stat, _)| *stat == damage_core::StatType::Attack));
        assert!(
            battle_session::observed_stat_candidates_for_test(0).is_empty(),
            "对侧（side 0）无候选"
        );
        let _ = battle_end();
    }

    /// ADR-097 P2+P3 镜像回归（wasm 同款语义锁）：两正交伤害观测 → 敌方性格唯一
    /// 钉死；预览区间随信念收窄；totals 后六维全钉死 ⇒ hp_percent 单点。
    #[test]
    fn belief_two_observations_pin_enemy_and_narrow_preview() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let base = damage_core::PetBaseStats::new(100, 120, 100, 100, 100, 100);
        // 合法个体域是离散 5 档（`cultivation::RAW_IV_VALUES` × (星级+1)），
        // 5 星下 = [0,42,48,54,60]。原夹具用连续值 (20,31,10,17,12,25)，
        // 不在合法域内 ⇒ 反解器必然返回 contradiction（是正确行为，不是缺陷）。
        let ivs = damage_core::IndividualValues::new(42, 54, 48, 60, 42, 48);
        let nature = damage_core::NatureModifier::new(
            Some(damage_core::StatType::Attack),
            Some(damage_core::StatType::Defense),
        );
        let truth =
            damage_core::calculate_pet_stats(&base, &ivs, &nature, damage_core::RoundingMode::Normal);
        let snap = format!(
            r#"{{
                "my": {{"pets": [{{
                    "name": "迪莫A", "types": ["light"], "hp": 350,
                    "attack": 160, "magic_attack": 140, "defense": 130, "magic_defense": 120, "speed": 180,
                    "skills": [{{"name": "光刃", "power": 110, "type": "light", "category": "physical", "energy_cost": 5}}]
                }}]}},
                "enemy": {{"pets": [{{
                    "name": "敌T", "types": ["water"], "hp": {hp},
                    "attack": {attack}, "magic_attack": {magic_attack},
                    "defense": {defense}, "magic_defense": {magic_defense}, "speed": {speed},
                    "base_stats": {{"hp": 100, "attack": 120, "magic_attack": 100, "defense": 100, "magic_defense": 100, "speed": 100}},
                    "skills": [{{"name": "水刃", "power": 90, "type": "water", "category": "physical", "energy_cost": 7}}]
                }}]}}
            }}"#,
            hp = truth.hp,
            attack = truth.attack,
            magic_attack = truth.magic_attack,
            defense = truth.defense,
            magic_defense = truth.magic_defense,
            speed = truth.speed,
        );
        battle_start(snap, "Free".to_string()).expect("开局成功");

        // 观测前：全枚举拉开区间
        let pv0: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(0)).unwrap();
        let row0 = &pv0[0];
        assert!(
            row0["hp_percent_min"].as_f64().unwrap() < row0["hp_percent_max"].as_f64().unwrap(),
            "观测前全枚举应拉开区间"
        );

        // 观测①：敌攻我（物攻维）
        let epv: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(1)).unwrap();
        let obs1 = epv[0]["damage"].as_i64().unwrap();
        let r1: serde_json::Value = serde_json::from_str(&observe_enemy_event(format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"attacker","skill_name":"水刃","observed_damage":{obs1}}}"#
        )))
        .unwrap();
        assert_eq!(r1["status"], "applied", "{r1}");
        assert!(r1["belief"]["solution_count"].as_i64().unwrap() > 1);

        // 观测②：我攻敌（防御维）⇒ 唯一性格
        let mpv: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(0)).unwrap();
        let obs2 = mpv[0]["damage"].as_i64().unwrap();
        let r2: serde_json::Value = serde_json::from_str(&observe_enemy_event(format!(
            r#"{{"type":"damage","side":1,"pet_slot":0,"direction":"defender","skill_name":"光刃","observed_damage":{obs2}}}"#
        )))
        .unwrap();
        assert_eq!(r2["status"], "applied", "{r2}");
        assert_eq!(r2["belief"]["solution_count"].as_i64().unwrap(), 1, "两正交观测唯一钉死");

        // 区间收窄（攻/防钉死 ⇒ 伤害定，hp_percent 仍受 HP 维影响 → 收窄非单点）
        let pv2: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(0)).unwrap();
        let row2 = &pv2[0];
        let width0 = row0["hp_percent_max"].as_f64().unwrap() - row0["hp_percent_min"].as_f64().unwrap();
        let width2 = row2["hp_percent_max"].as_f64().unwrap() - row2["hp_percent_min"].as_f64().unwrap();
        assert!(width2 < width0, "区间应收窄（{width0} → {width2}）");

        // 观测③：totals ⇒ 六维全钉死 ⇒ hp_percent 单点 = most
        let r3: serde_json::Value = serde_json::from_str(&observe_enemy_event(format!(
            r#"{{"type":"totals","side":1,"pet_slot":0,"totals":{{"hp":{},"attack":{},"magic_attack":{},"defense":{},"magic_defense":{},"speed":{}}}}}"#,
            truth.hp, truth.attack, truth.magic_attack, truth.defense, truth.magic_defense, truth.speed
        )))
        .unwrap();
        assert_eq!(r3["status"], "applied", "{r3}");
        let pv3: serde_json::Value = serde_json::from_str(&preview_skill_damages_v2(0)).unwrap();
        let row3 = &pv3[0];
        assert_eq!(
            row3["hp_percent_min"].as_f64().unwrap(),
            row3["hp_percent_max"].as_f64().unwrap(),
            "六维全钉死后单点"
        );
        assert_eq!(row3["hp_percent_min"].as_f64().unwrap(), row3["hp_percent"].as_f64().unwrap());

        // 信念读取对账
        let s: serde_json::Value = serde_json::from_str(&enemy_belief_summary(1, 0)).unwrap();
        assert_eq!(s["has_belief"], true);
        assert_eq!(s["applied"].as_i64().unwrap(), 3);
        let _ = battle_end();
    }

    /// 预览连击总量口径（2026-10-11 统一修复回归锁）：
    /// - 连击技能（撕咬，`is_combo` + `max_hits=3`，满血无条件加段）预览
    ///   `damage` = **单次 × 段数**，`hit_count` 透出段数；
    /// - 段数与 [resolve_displayed_damage]（屏显换算）**同源**——两条路径必须
    ///   报出同一 `hit_count`（连击规则单一真相源 `derive_hit_count`）；
    /// - 非连击技能 `hit_count == 1`，总量与单次一致（口径不变）。
    #[test]
    fn preview_v2_combo_damage_multiplies_hit_count() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        battle_start(
            r#"{
                "my": {"pets": [{
                    "name": "朔夜伊芙T", "types": ["dark"], "hp": 300,
                    "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                    "skills": [
                        {"name": "撕咬", "power": 40, "type": "dark", "category": "physical",
                         "energy_cost": 5, "is_combo": true, "max_hits": 3},
                        {"name": "光刃", "power": 90, "type": "light", "category": "physical", "energy_cost": 5}
                    ]
                }]},
                "enemy": {"pets": [{
                    "name": "水灵C", "types": ["water"], "hp": 320,
                    "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                    "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
                }]}
            }"#
            .to_string(),
            "Free".to_string(),
        )
        .expect("开局成功");

        let pv: serde_json::Value =
            serde_json::from_str(&preview_skill_damages_v2(0)).expect("合法 JSON");
        let siyao = &pv[0];
        assert_eq!(siyao["name"].as_str().unwrap(), "撕咬");
        assert_eq!(siyao["hit_count"].as_i64().unwrap(), 3, "满血撕咬应为 3 段");
        let total = siyao["damage"].as_i64().unwrap();
        assert!(total > 0, "撕咬应有伤害");
        // 段数同源校验：屏显换算（单次=1）报出的 total_damage 必须等于预览段数
        let conv: serde_json::Value =
            serde_json::from_str(&resolve_displayed_damage(0, 0, 1)).expect("合法 JSON");
        assert_eq!(
            conv["total_damage"].as_i64().unwrap(),
            siyao["hit_count"].as_i64().unwrap(),
            "预览与屏显换算的段数必须同源"
        );
        // 非连击技能恒 1 段
        let blade = &pv[1];
        assert_eq!(blade["name"].as_str().unwrap(), "光刃");
        assert_eq!(blade["hit_count"].as_i64().unwrap(), 1, "非连击技能恒 1 段");
        assert!(
            siyao["hp_percent"].as_f64().unwrap()
                > siyao["hp_percent"].as_f64().unwrap() / 3.0 + 1.0,
            "撕咬总量占比应显著高于单段占比（乘段数生效）"
        );
        let _ = battle_end();
    }

    /// 屏显单次伤害 → 完整伤害换算（值①，2026-09-10）：
    /// - 非连击技能 `hit_count == 1` → `total_damage == 屏显值`；
    /// - `hp_percent` 以受击方（敌方）当前 `max_hp` 为分母，保留一位小数；
    /// - 无会话 / 越界槽位 / 状态类技能（无屏显伤害）→ `"{}"`（降级，不 panic）。
    #[test]
    fn resolve_displayed_damage_converts_single_hit() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        // 无活动会话 → 空对象（调用方按「无实测值」处理）
        assert_eq!(resolve_displayed_damage(0, 0, 50), "{}");

        battle_start(overlay_fixtures_snap_with_base_stats(), "Free".to_string())
            .expect("开局成功");

        // 我方 0 号槽「光刃」为物理攻击技能；受击方（敌方）max_hp = 320
        let out = resolve_displayed_damage(0, 0, 64);
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert_eq!(v["hit_count"].as_i64().unwrap(), 1, "非连击技能段数为 1");
        assert_eq!(v["total_damage"].as_i64().unwrap(), 64, "单次 = 屏显值");
        assert_eq!(v["hp_percent"].as_f64().unwrap(), 20.0, "64 / 320 = 20.0%");

        // 我方 1 号槽「聚能」为状态技能 → 无屏显伤害 → 降级为空对象
        assert_eq!(
            resolve_displayed_damage(0, 1, 64),
            "{}",
            "状态类技能应降级"
        );
        // 越界槽位 → 降级
        assert_eq!(resolve_displayed_damage(0, 99, 64), "{}", "越界槽位应降级");
        let _ = battle_end();
    }

    /// r3：开局占位落地（2026-09-10 悬浮助手对局补槽）——首发面板按 6 槽下发，
    /// 未定槽（随机/空）以 `is_placeholder` 占位下发；引擎数组长度与槽序恒定，
    /// 状态 JSON 透出占位标记，且含占位的对局仍可正常推进（占位不参与战斗）。
    #[test]
    fn placeholder_slots_reserved_and_exported() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let snap = r#"{
            "my": {"pets": [
                {"name": "迪莫A", "types": ["light"], "hp": 300,
                 "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                 "skills": [{"name": "光刃", "power": 90, "type": "light", "category": "physical", "energy_cost": 5}]},
                {"name": "随机占位", "types": [], "hp": 1, "is_placeholder": true},
                {"name": "空占位", "types": [], "hp": 1, "is_placeholder": true}
            ]},
            "enemy": {"pets": [
                {"name": "水灵C", "types": ["water"], "hp": 320,
                 "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                 "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
            ]}
        }"#;
        let out = battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        let my = v["sides"][0]["pets"].as_array().expect("pets 数组");
        assert_eq!(my.len(), 3, "占位保位：数组长度 = 面板下发槽数，不压缩");
        assert_eq!(my[0]["is_placeholder"], serde_json::json!(false), "真实精灵非占位");
        assert_eq!(my[1]["is_placeholder"], serde_json::json!(true), "未定槽 1 应占位");
        assert_eq!(my[2]["is_placeholder"], serde_json::json!(true), "未定槽 2 应占位");

        // 含占位槽的对局仍可正常推进回合（占位不会被选为行动者 / 不崩溃）。
        let step = battle_step_both(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        );
        assert!(step.is_some(), "含占位槽的对局应可正常推进回合");
        let sv: serde_json::Value = serde_json::from_str(step.as_deref().unwrap()).expect("合法 JSON");
        assert_eq!(
            sv["sides"][0]["current_idx"].as_i64().unwrap_or(-1),
            0,
            "占位槽不应被引擎选为当前出战"
        );
        let _ = battle_end();
    }

    /// r4：对局中「原位补槽」（battle_upsert_side_pet）——占位槽原位替换为确定精灵：
    /// 槽数不变、instance_id 稳定、`is_placeholder` 置 false、技能池刷新，且补齐后的
    /// 槽可正常参战（换人）。
    #[test]
    fn upsert_side_pet_replaces_placeholder_in_place() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        let snap = r#"{
            "my": {"pets": [
                {"name": "迪莫A", "types": ["light"], "hp": 300,
                 "attack": 120, "magic_attack": 60, "defense": 100, "magic_defense": 90, "speed": 95,
                 "skills": [{"name": "光刃", "power": 90, "type": "light", "category": "physical", "energy_cost": 5}]},
                {"name": "随机占位", "types": [], "hp": 1, "is_placeholder": true}
            ]},
            "enemy": {"pets": [
                {"name": "水灵C", "types": ["water"], "hp": 320,
                 "attack": 70, "magic_attack": 130, "defense": 105, "magic_defense": 85, "speed": 80,
                 "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]}
            ]}
        }"#;
        let start: serde_json::Value = serde_json::from_str(
            &battle_start(snap.to_string(), "Free".to_string()).expect("开局成功"),
        )
        .expect("合法 JSON");
        let old_instance = start["sides"][0]["pets"][1]["instance_id"].clone();

        // 识别到我方随机槽真实精灵「迪莫B」→ 原位补槽（is_placeholder 缺省 false）
        let out = battle_upsert_side_pet(
            0,
            1,
            r#"{"name":"迪莫B","types":["light"],"hp":280,
                "attack":110,"magic_attack":80,"defense":95,"magic_defense":85,"speed":90,
                "skills":[{"name":"光刃","power":90,"type":"light","category":"physical","energy_cost":5}]}"#
                .to_string(),
        )
        .expect("补槽成功应返回状态 JSON");
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        let my = v["sides"][0]["pets"].as_array().expect("pets 数组");
        assert_eq!(my.len(), 2, "占位保位：补槽 = 原位替换，不追加");
        assert_eq!(my[1]["name"].as_str().unwrap(), "迪莫B", "槽 1 应为补齐后的真实精灵");
        assert_eq!(my[1]["is_placeholder"], serde_json::json!(false), "补齐后非占位");
        assert_eq!(my[1]["instance_id"], old_instance, "槽位身份稳定（沿用原 instance_id）");
        assert_eq!(
            my[1]["skills"][0]["name"].as_str().unwrap(),
            "光刃",
            "技能池同步刷新"
        );

        // 补齐后该槽正常参战：换人至槽 1 生效（占位时不可选，见 legal_action_generator 闸门）。
        let step = battle_step(r#"{"type":"switch_pet","pet_index":1}"#.to_string())
            .expect("换人回合应执行成功");
        let sv: serde_json::Value = serde_json::from_str(&step).expect("合法 JSON");
        assert_eq!(
            sv["sides"][0]["current_idx"].as_i64().unwrap_or(-1),
            1,
            "补齐后的槽 1 应可被选为出战"
        );
        let _ = battle_end();
    }

    /// r4 容错：无会话 / 非法 JSON / 越界下标 → None（补齐失败不影响主链路，
    /// 占位保位语义下不做追加）。
    #[test]
    fn upsert_side_pet_degrades_gracefully() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_end();
        assert!(
            battle_upsert_side_pet(0, 0, r#"{"name":"X","hp":100}"#.to_string()).is_none(),
            "无会话应返回 None"
        );
        battle_start(overlay_fixtures_snap(), "Free".to_string()).expect("开局成功");
        assert!(
            battle_upsert_side_pet(0, 0, "not-json".to_string()).is_none(),
            "非法 JSON 应返回 None"
        );
        assert!(
            battle_upsert_side_pet(0, 9, r#"{"name":"X","hp":100}"#.to_string()).is_none(),
            "越界槽位应返回 None（占位保位：不追加）"
        );
        assert!(
            battle_upsert_side_pet(9, 0, r#"{"name":"X","hp":100}"#.to_string()).is_none(),
            "越界侧应返回 None"
        );
        let _ = battle_end();
    }

    /// 特性速度加成预览（引擎单点 FFI 导出）：JSON 形状 + 先知补录 + 变形活画速度档。
    #[test]
    fn trait_speed_bonus_preview_json_shape() {
        let sentry = super::trait_speed_bonus_preview("哨兵".to_string());
        assert!(
            sentry.contains("\"trait_name\":\"哨兵\"") && sentry.contains("\"flat_value\":50"),
            "{sentry}"
        );
        // 预警单档 +50/层（可叠加）：#659 起无两档枚举（层数无上限）；先知 2026-09-28 补录（黑猫密探）
        assert!(super::trait_speed_bonus_preview("预警".to_string()).contains("\"stacks\":1"));
        assert!(super::trait_speed_bonus_preview("预警".to_string()).contains("/层（可叠加）"));
        assert!(super::trait_speed_bonus_preview("先知".to_string()).contains("\"flat_value\":50"));
        // 变形活画：2026-11-10 修正——官方文本含「速度+5/层」，引擎已有生产写入方
        // （BianXingHuoHuaTrait::on_turn_start）⇒ 入表，+5/层
        assert!(super::trait_speed_bonus_preview("变形活画".to_string()).contains("\"flat_value\":5"));
        assert_eq!(super::trait_speed_bonus_preview("不存在的特性".to_string()), "[]");
    }

    /// ADR-315 特性威力查询导出：热成像 +100% / 缺上下文不可判定 / 非法入参。
    ///
    /// 钉住「计算器 235 vs 实战 471」的修复契约：同一特性在
    /// 「上回合有火系」与「未知是否上回合有火系」下必须给出**不同**结果，
    /// 后者 `determinate=false` 且三通道为 0（禁止静默按 0 当不生效）。
    #[test]
    fn trait_power_preview_json_shape() {
        let hit = super::trait_power_preview(
            r#"{"traitName":"热成像","skillType":"bug","skillIsAttack":true,
                "lastTurnUsedSkillTypes":["fire"]}"#
                .to_string(),
        );
        assert!(hit.contains("\"traitName\":\"热成像\""), "{hit}");
        assert!(hit.contains("\"determinate\":true"), "{hit}");
        assert!(hit.contains("\"powerPercent\":1.0"), "{hit}");

        let unknown_ctx = super::trait_power_preview(
            r#"{"traitName":"热成像","skillType":"bug","skillIsAttack":true}"#.to_string(),
        );
        assert!(unknown_ctx.contains("\"determinate\":false"), "{unknown_ctx}");
        assert!(
            unknown_ctx.contains("lastTurnUsedSkillTypes"),
            "{unknown_ctx}"
        );
        assert!(unknown_ctx.contains("\"powerPercent\":0.0"), "{unknown_ctx}");

        assert_eq!(
            super::trait_power_preview("not json".to_string()),
            r#"{"error":"invalid_input"}"#
        );
    }

    /// 首发分析（ADR-032 S1 · V1）：输出结构、softmax 概率收敛、降序排序、四维分量。
    #[test]
    fn starter_analysis_basic() {
        let my = r#"[
            {"id":"a1","speed":100,"attack":110,"magic_attack":50,"defense":80,"magic_defense":75,"max_hp":150,
             "type1":"fire","skills":[{"skill_type":"fire","power":90,"category":"physical"},{"skill_type":"grass","power":80}]},
            {"id":"a2","speed":70,"attack":60,"magic_attack":120,"defense":95,"magic_defense":90,"max_hp":170,
             "type1":"water","skills":[{"skill_type":"water","power":100,"category":"magical"}]}
        ]"#;
        let enemy = r#"[
            {"id":"b1","speed":90,"attack":100,"magic_attack":60,"defense":85,"magic_defense":80,"max_hp":160,
             "type1":"grass","skills":[{"skill_type":"grass","power":85}]},
            {"id":"b2","speed":60,"attack":55,"magic_attack":105,"defense":90,"magic_defense":95,"max_hp":180,
             "type1":"electric","skills":[{"skill_type":"electric","power":95,"category":"magical"}]}
        ]"#;
        let out = starter_analysis(my.to_string(), enemy.to_string());
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert!(v.get("error").is_none(), "正常阵容不应出错: {v}");
        let rec = v["myRecommend"].as_array().expect("myRecommend 数组");
        assert_eq!(rec.len(), 2, "我方建议应全量输出");
        // 按评分降序
        assert!(
            rec[0]["score"].as_f64().unwrap() >= rec[1]["score"].as_f64().unwrap(),
            "应按评分降序"
        );
        // softmax 概率收敛到 1
        let sum: f64 = rec.iter().map(|e| e["prob"].as_f64().unwrap()).sum();
        assert!((sum - 1.0).abs() < 1e-9, "概率和应为 1: {sum}");
        // 四维分量存在
        let r = &rec[0]["reasons"];
        for k in ["offensive", "defensive", "coverage", "speed"] {
            assert!(r[k].is_number(), "缺少分量 {k}");
        }
        // 敌方预测（不足 3 只全量）
        let pred = v["enemyPredict"].as_array().expect("enemyPredict 数组");
        assert_eq!(pred.len(), 2, "敌方不足 3 只时全量");
        assert!(pred[0]["prob"].as_f64().unwrap() > 0.0);
    }

    /// 首发分析（ADR-032 S1 · V2）：对称阵容评分镜像——同一阵容两侧输出同 id 同分
    /// （enemyPredict 即敌方视角对调的同一计算，口径单源）。
    #[test]
    fn starter_analysis_symmetric_team() {
        let team = r#"[
            {"id":"x1","speed":100,"attack":110,"magic_attack":50,"defense":80,"magic_defense":75,"max_hp":150,
             "type1":"fire","skills":[{"skill_type":"fire","power":90}]},
            {"id":"x2","speed":70,"attack":60,"magic_attack":120,"defense":95,"magic_defense":90,"max_hp":170,
             "type1":"water","skills":[{"skill_type":"water","power":100,"category":"magical"}]},
            {"id":"x3","speed":85,"attack":95,"magic_attack":60,"defense":88,"magic_defense":82,"max_hp":160,
             "type1":"grass","type2":"poison","skills":[{"skill_type":"grass","power":85}]}
        ]"#;
        let out = starter_analysis(team.to_string(), team.to_string());
        let v: serde_json::Value = serde_json::from_str(&out).expect("合法 JSON");
        assert!(v.get("error").is_none(), "对称阵容不应出错: {v}");
        let rec = v["myRecommend"].as_array().unwrap();
        let pred = v["enemyPredict"].as_array().unwrap();
        assert_eq!(rec.len(), pred.len(), "同一阵容两侧输出长度一致");
        for (r, p) in rec.iter().zip(pred.iter()) {
            assert_eq!(r["id"], p["id"], "对称阵容同 id");
            assert_eq!(
                r["score"].as_f64().unwrap(),
                p["score"].as_f64().unwrap(),
                "镜像评分一致"
            );
        }
    }

    /// 首发分析（ADR-032 S1 · V5 前置）：容错路径——非法 JSON / 空阵容返回 error，
    /// 极简字段（全缺省、无技能）不报错走属性克制回退评分。
    #[test]
    fn starter_analysis_errors_and_defaults() {
        // 非法 JSON
        let out = starter_analysis("not json".to_string(), "[]".to_string());
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("error").is_some(), "非法 JSON 应返回 error: {v}");
        // 单侧为空
        let out = starter_analysis(r#"[{"id":"a1"}]"#.to_string(), "[]".to_string());
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("error").is_some(), "空敌方应返回 error: {v}");
        // 极简字段（仅 id + 属性，无种族值/技能）→ 回退评分不报错
        let out = starter_analysis(
            r#"[{"id":"a1","type1":"fire"}]"#.to_string(),
            r#"[{"id":"b1","type1":"grass"}]"#.to_string(),
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert!(v.get("error").is_none(), "缺省字段不应出错: {v}");
        assert_eq!(v["myRecommend"][0]["id"], "a1");
        // 单只队伍 softmax → 概率 1
        assert!((v["myRecommend"][0]["prob"].as_f64().unwrap() - 1.0).abs() < 1e-9);
    }

    /// 队伍库 roundtrip：存取、幂等覆盖、list 排序、删除。
    /// 使用独立临时 teams.db 文件（与种子库测试隔离，可并行）。
    #[test]
    fn team_db_roundtrip() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join("loy_ffi_test");
        std::fs::create_dir_all(&dir).expect("create tmp dir");
        let dst = dir.join("teams_ffi_test.db");
        // 每次测试从干净文件开始（删旧建新），避免单例连接指向旧文件
        let _ = std::fs::remove_file(&dst);
        init_team_db(dst.to_string_lossy().into_owned());

        // 初始为空
        assert!(list_teams().is_empty(), "新库应无队伍");

        // 保存一只队伍：2 槽已填 + 1 槽带技能/性格
        let team = FfiTeam {
            id: "team-1".to_string(),
            name: "测试队".to_string(),
            slots: vec![
                FfiTeamSlot {
                    pet_form_uid: Some("p001".to_string()),
                    skills: vec![101, 102, 103],
                    nature: Some("胆小 速度+ 物攻-".to_string()),
                    bloodline: None,
                    canonical_json: Some(r#"{"pet_form_uid":"p001","skills":[101,102,103],"nature":"胆小 速度+ 物攻-"}"#.to_string()),
                    slot_type: "normal".to_string(),
                    random_type: None,
                },
                FfiTeamSlot {
                    pet_form_uid: None,
                    skills: vec![],
                    nature: None,
                    bloodline: None,
                    canonical_json: None,
                    slot_type: "random".to_string(),
                    random_type: Some("ground".to_string()),
                },
                FfiTeamSlot {
                    pet_form_uid: Some("p002".to_string()),
                    skills: vec![201],
                    nature: None,
                    bloodline: Some("传说血脉".to_string()),
                    canonical_json: None,
                    slot_type: "normal".to_string(),
                    random_type: None,
                },
            ],
            is_dirty: true,
            updated_at: 0,
            // ADR-028 元数据：共鸣魔法/标签/描述/公开/账号/用途/分享关联（roundtrip 验证）
            resonance_magic_item_id: Some(104001),
            tags: r#"["速攻","控场"]"#.to_string(),
            description: "测试用队伍".to_string(),
            is_shared: true,
            account_id: Some("account-1".to_string()),
            purpose: "sharing".to_string(),
            shared_lineup_id: Some("lineup-1".to_string()),
            // B23 二批：发布状态三列回环（failed + 原因 + 时刻）。
            publish_state: "failed".to_string(),
            last_publish_error: Some("服务器 503".to_string()),
            last_publish_at_ms: Some(1_730_000_000_000),
        };
        assert!(save_team(team.clone()), "保存应成功");

        // 读取回环
        let loaded = load_team("team-1".to_string()).expect("应能加载");
        assert_eq!(loaded.name, "测试队");
        assert!(loaded.is_dirty, "save_team 应标脏");
        assert_eq!(loaded.publish_state, "failed", "发布状态应回环");
        assert_eq!(loaded.last_publish_error.as_deref(), Some("服务器 503"), "失败原因应回环");
        assert_eq!(loaded.last_publish_at_ms, Some(1_730_000_000_000), "发布时刻应回环");
        // list_teams 内联 SELECT 与 load_team 必须同源（两处列映射不得分叉）。
        let listed = list_teams();
        assert_eq!(listed[0].publish_state, "failed");
        assert_eq!(listed[0].last_publish_error.as_deref(), Some("服务器 503"));
        assert_eq!(loaded.slots.len(), 3);
        assert_eq!(loaded.slots[0].pet_form_uid.as_deref(), Some("p001"));
        assert_eq!(loaded.slots[0].skills, vec![101, 102, 103]);
        assert_eq!(loaded.slots[0].nature.as_deref(), Some("胆小 速度+ 物攻-"));
        assert_eq!(
            loaded.slots[0].canonical_json.as_deref(),
            Some(r#"{"pet_form_uid":"p001","skills":[101,102,103],"nature":"胆小 速度+ 物攻-"}"#),
            "canonical_json 应完整回环"
        );
        assert!(loaded.slots[1].pet_form_uid.is_none(), "空槽应保持空");
        assert!(loaded.slots[1].canonical_json.is_none(), "空槽 canonical_json 应为 None");
        assert_eq!(loaded.slots[2].bloodline.as_deref(), Some("传说血脉"));
        assert!(loaded.slots[2].canonical_json.is_none(), "无 canonical_json 的槽位应为 None");
        // slot_type 回环：常规/随机槽位类型应完整存取
        assert_eq!(loaded.slots[0].slot_type, "normal", "常规槽位类型回环");
        assert_eq!(loaded.slots[1].slot_type, "random", "随机槽位类型回环（空槽位也保留类型）");
        assert_eq!(loaded.slots[2].slot_type, "normal", "常规槽位类型回环");
        // random_type 回环：随机槽位指定属性应完整存取；常规槽位为 None
        assert_eq!(loaded.slots[0].random_type, None, "常规槽位无指定属性");
        assert_eq!(
            loaded.slots[1].random_type.as_deref(),
            Some("ground"),
            "随机槽位指定属性回环"
        );
        // ADR-028 元数据回环
        assert_eq!(loaded.resonance_magic_item_id, Some(104001), "共鸣魔法 itemId 回环");
        assert_eq!(loaded.tags, r#"["速攻","控场"]"#, "标签 JSON 回环");
        assert_eq!(loaded.description, "测试用队伍", "描述回环");
        assert!(loaded.is_shared, "公开标记回环");
        assert_eq!(loaded.account_id.as_deref(), Some("account-1"), "账号 ID 回环");
        assert_eq!(loaded.purpose, "sharing", "队伍用途回环");
        assert_eq!(loaded.shared_lineup_id.as_deref(), Some("lineup-1"), "分享阵容 ID 回环");

        // 幂等覆盖：同 id 改名
        let renamed = FfiTeam { name: "改名队".to_string(), ..team.clone() };
        assert!(save_team(renamed.clone()));
        let reloaded = load_team("team-1".to_string()).expect("覆盖后仍可加载");
        assert_eq!(reloaded.name, "改名队");
        assert_eq!(reloaded.slots.len(), 3, "覆盖不应丢槽位");

        // list 含该队伍
        let teams = list_teams();
        assert_eq!(teams.len(), 1);
        assert_eq!(teams[0].name, "改名队");

        // 删除后为空
        assert!(delete_team("team-1".to_string()));
        assert!(load_team("team-1".to_string()).is_none());
        assert!(list_teams().is_empty());

        // ── 空槽压缩语义：Kotlin 侧固定 6 槽，空槽不落库，加载后由 UI 补齐为空 ──
        let sparse = FfiTeam {
            id: "t2".to_string(),
            name: "单精灵队".to_string(),
            slots: vec![FfiTeamSlot {
                pet_form_uid: Some("p010".to_string()),
                skills: vec![7],
                nature: None,
                bloodline: None,
                canonical_json: None,
                slot_type: "random".to_string(),
                random_type: Some("fire".to_string()),
            }],
            is_dirty: true,
            updated_at: 0,
            // ADR-028 默认值：未携带元数据 → null/空串/false/selfUse
            resonance_magic_item_id: None,
            tags: "[]".to_string(),
            description: String::new(),
            is_shared: false,
            account_id: None,
            purpose: "selfUse".to_string(),
            shared_lineup_id: None,
            // B23 二批：缺省 = 从未尝试发布。
            publish_state: "none".to_string(),
            last_publish_error: None,
            last_publish_at_ms: None,
        };
        assert!(save_team(sparse.clone()));
        let loaded_sparse = load_team("t2".to_string()).expect("加载");
        assert_eq!(loaded_sparse.publish_state, "none", "缺省发布状态应为 none");
        assert!(loaded_sparse.last_publish_error.is_none());
        assert_eq!(loaded_sparse.slots.len(), 1);
        // Rust 仅保证索引顺序无损，缺省槽位留给 Kotlin 展开回 6 槽
        assert_eq!(loaded_sparse.slots[0].pet_form_uid.as_deref(), Some("p010"));
        assert_eq!(loaded_sparse.slots[0].skills, vec![7]);
        assert_eq!(loaded_sparse.slots[0].slot_type, "random", "稀疏槽位类型回环");
        assert_eq!(
            loaded_sparse.slots[0].random_type.as_deref(),
            Some("fire"),
            "稀疏槽位指定属性回环"
        );
        // ADR-028 默认值回环（未携带 → 全默认）
        assert_eq!(loaded_sparse.resonance_magic_item_id, None, "无魔法默认 None");
        assert_eq!(loaded_sparse.tags, "[]", "无标签默认空数组");
        assert!(loaded_sparse.description.is_empty(), "无描述默认空串");
        assert!(!loaded_sparse.is_shared, "默认私有");
        assert_eq!(loaded_sparse.account_id, None, "无账号默认 None");
        assert_eq!(loaded_sparse.purpose, "selfUse", "默认用途 selfUse");
        assert_eq!(loaded_sparse.shared_lineup_id, None, "默认无分享关联");

        // 列表含一只队伍（删除后仅剩 t2）
        let all = list_teams();
        assert_eq!(all.len(), 1, "删除后应只剩 t2");
        assert_eq!(all[0].id, "t2");

        // ── 云同步追踪语义（is_dirty + deleted_team_uids） ──
        // save_team 标脏 / save_team_synced 不标脏
        assert!(all[0].is_dirty, "save_team 写入应标脏");
        let synced = FfiTeam { name: "云端恢复队".to_string(), ..sparse.clone() };
        // ADR-186：云端时间戳必须原样保留（跨端合并的版本令牌）；本地保存写当前时刻。
        let synced = FfiTeam {
            id: "t3".to_string(),
            updated_at: 1_700_000_000,
            ..synced
        };
        assert!(save_team_synced(synced));
        let loaded_synced = load_team("t3".to_string()).expect("加载 t3");
        assert!(!loaded_synced.is_dirty, "save_team_synced 不应标脏");
        assert_eq!(
            loaded_synced.updated_at, 1_700_000_000,
            "save_team_synced 必须保留云端 updated_at（否则跨端永远判不出哪份更新）"
        );
        assert!(
            load_team("t2".to_string()).unwrap().updated_at > 1_700_000_000,
            "save_team 应写当前时刻"
        );

        // clear_all_dirty 清除全部脏标记
        assert!(clear_all_dirty());
        assert!(!load_team("t2".to_string()).unwrap().is_dirty);

        // 删除追踪：team-1 已删 → uid 应在待上报列表
        let deleted = list_deleted_uids();
        assert!(deleted.contains(&"team-1".to_string()), "删除 UID 应被记录");
        assert!(clear_deleted_uids());
        assert!(list_deleted_uids().is_empty(), "清空后应为空");

        // 清理 t3
        assert!(delete_team("t3".to_string()));
    }

    /// B23 二批（ADR-234，2026-11-02）：**旧库迁移**——用户机上已存在的 `teams.db`
    /// 没有发布状态三列；`init_team_db` 的幂等 ALTER 必须补列，旧行读为 `none`，
    /// 之后写入 `failed` 可回环。此前该路径无测试，缺列会让 `load_team` 的 SELECT 直接报错
    /// ⇒ 全部队伍消失（比"徽标不显示"严重得多）。
    #[test]
    fn team_db_migrates_legacy_schema_without_publish_columns() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join("loy_ffi_test");
        std::fs::create_dir_all(&dir).expect("create tmp dir");
        let dst = dir.join("teams_legacy_publish.db");
        let _ = std::fs::remove_file(&dst);
        // 手工造一份「迁移前」schema（与 2026-08-25 ADR-028 后、B23 前的线上库同形）。
        {
            let conn = rusqlite::Connection::open(&dst).expect("open legacy db");
            conn.execute_batch(
                "CREATE TABLE teams (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                    is_dirty INTEGER NOT NULL DEFAULT 1,
                    resonance_magic_item_id INTEGER,
                    tags TEXT NOT NULL DEFAULT '[]',
                    description TEXT NOT NULL DEFAULT '',
                    is_shared INTEGER NOT NULL DEFAULT 0,
                    account_id TEXT,
                    purpose TEXT NOT NULL DEFAULT 'selfUse',
                    shared_lineup_id TEXT
                );
                CREATE TABLE team_slots (
                    team_id TEXT NOT NULL, slot_index INTEGER NOT NULL,
                    pet_form_uid TEXT, skills_json TEXT NOT NULL DEFAULT '[]',
                    nature TEXT, bloodline TEXT, canonical_json TEXT,
                    slot_type TEXT NOT NULL DEFAULT 'normal', random_type TEXT,
                    PRIMARY KEY (team_id, slot_index)
                );
                INSERT INTO teams (id, name, created_at, updated_at, is_shared, shared_lineup_id)
                VALUES ('legacy-1', '旧队', 1, 1, 1, NULL);",
            )
            .expect("seed legacy schema");
        }
        // 走正式入口：ALTER 补列。
        init_team_db(dst.to_string_lossy().into_owned());
        let legacy = load_team("legacy-1".to_string()).expect("旧行迁移后必须可读");
        assert_eq!(legacy.publish_state, "none", "旧行发布状态应按 DEFAULT 读为 none");
        assert!(legacy.last_publish_error.is_none());
        assert!(legacy.last_publish_at_ms.is_none());
        assert!(legacy.is_shared, "原有列值不得被迁移改写");
        // 迁移后可写新状态并回环。
        let failed = FfiTeam {
            publish_state: "failed".to_string(),
            last_publish_error: Some("网络超时".to_string()),
            last_publish_at_ms: Some(42),
            ..legacy
        };
        assert!(save_team(failed));
        let re = load_team("legacy-1".to_string()).expect("重读");
        assert_eq!(re.publish_state, "failed");
        assert_eq!(re.last_publish_error.as_deref(), Some("网络超时"));
        assert_eq!(re.last_publish_at_ms, Some(42));
        assert!(delete_team("legacy-1".to_string()));
    }

    #[test]
    fn pet_build_roundtrip() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir();
        let dst = dir.join("pet_build_ffi_test.db");
        let _ = std::fs::remove_file(&dst);
        init_team_db(dst.to_string_lossy().to_string());

        // 新建（本地编辑路径：save_pet_build 强制标脏）
        let build = FfiPetBuild {
            id: "pb_test_001".into(),
            pet_form_uid: "form_001".into(),
            pet_name: "迪莫".into(),
            form_name: "普通形态".into(),
            primary_type: "light".into(),
            secondary_type: None,
            nature: "胆小 速度+ 物攻-".into(),
            bloodline: "".into(),
            skill_ids: "[101,102,103]".into(),
            skill_names: "[\"光合作用\",\"刺目\",\"聚能\"]".into(),
            iv_hp: 0, iv_attack: 0, iv_magic_attack: 10,
            iv_defense: 0, iv_magic_defense: 0, iv_speed: 10,
            tags: "[\"速攻\",\"原创\"]".into(),
            description: "高速特攻手".into(),
            created_at: 1000,
            updated_at: 0,
            is_dirty: false, // save_pet_build 忽略该值，强制标脏=1
            account_id: Some("acc_001".into()),
            ball_type: "超级球".into(),
            is_shared: false,
            shared_build_id: None,
            publish_title: String::new(),
            publish_description: String::new(),
        };
        assert!(save_pet_build(build.clone()));

        // 回环：本地编辑 → is_dirty=1、account_id/ball_type 落库
        let loaded = load_pet_build("pb_test_001".into());
        assert!(loaded.is_some());
        let loaded = loaded.unwrap();
        assert_eq!(loaded.pet_name, "迪莫");
        assert_eq!(loaded.nature, "胆小 速度+ 物攻-");
        assert_eq!(loaded.iv_magic_attack, 10);
        assert!(loaded.is_dirty, "本地编辑应标脏待上传");
        assert_eq!(loaded.account_id.as_deref(), Some("acc_001"));
        assert_eq!(loaded.ball_type, "超级球");

        // 列表
        let all = list_pet_builds();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, "pb_test_001");

        // 云端恢复写入：save_pet_build_synced → is_dirty=0，且**保留云端时间戳**（ADR-186 v1.1）
        let mut synced = build.clone();
        synced.account_id = Some("acc_001".into());
        synced.updated_at = 1_700_000_123;
        assert!(save_pet_build_synced(synced));
        let loaded = load_pet_build("pb_test_001".into()).unwrap();
        assert!(!loaded.is_dirty, "云端恢复写入不应标脏");
        assert_eq!(loaded.ball_type, "超级球");
        assert_eq!(
            loaded.updated_at, 1_700_000_123,
            "save_pet_build_synced 必须保留云端 updated_at（合并版本令牌）"
        );

        // 删除：记墓碑（供增量上传 deletes）
        assert!(delete_pet_build("pb_test_001".into()));
        assert!(load_pet_build("pb_test_001".into()).is_none());
        assert!(list_pet_builds().is_empty());
        assert!(
            list_deleted_pet_build_uids().contains(&"pb_test_001".to_string()),
            "删除应记入 deleted_pet_build_uids"
        );
        assert!(clear_deleted_pet_build_uids());
        assert!(list_deleted_pet_build_uids().is_empty());

        // 应用云端删除：delete_pet_build_local 不记墓碑
        assert!(save_pet_build(build.clone()));
        assert!(delete_pet_build_local("pb_test_001".into()));
        assert!(
            !list_deleted_pet_build_uids().contains(&"pb_test_001".to_string()),
            "delete_pet_build_local 不应记删除上报"
        );

        let _ = std::fs::remove_file(&dst);
    }

    /// 本地对战全流程：battle_start → battle_step（一回合）→ 状态/日志/胜负链路。
    ///
    /// 使用带六项属性的完整快照（真实种子数据形态），验证伤害结算真实链路
    /// （stats 注入 → damage-core 公式，而非骨架 0）。
    #[test]
    fn battle_session_full_turn() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 结束可能残留的对局，保证会话干净
        battle_end();

        let snap = r#"{
            "my": {
                "pets": [{
                    "name": "迪莫A", "types": ["light"], "hp": 150,
                    "attack": 120, "magic_attack": 100,
                    "defense": 90, "magic_defense": 80, "speed": 110,
                    "skills": [
                        {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "priority": 1, "energy_cost": 5},
                        {"name": "聚能", "power": 0, "type": "normal", "category": "status", "priority": 0, "energy_cost": 0}
                    ]
                }]
            },
            "enemy": {
                "pets": [{
                    "name": "水灵B", "types": ["water"], "hp": 160,
                    "attack": 80, "magic_attack": 110,
                    "defense": 100, "magic_defense": 95, "speed": 90,
                    "skills": [
                        {"name": "水炮", "power": 110, "type": "water", "category": "magical", "priority": 0, "energy_cost": 7}
                    ]
                }]
            }
        }"#;

        // 开局
        let init_json = battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");
        let init_v: serde_json::Value =
            serde_json::from_str(&init_json).expect("初始状态合法 JSON");
        assert_eq!(init_v["sides"].as_array().map(|a| a.len()), Some(2));
        assert_eq!(init_v["sides"][0]["pets"][0]["hp"], 150);
        assert_eq!(init_v["sides"][1]["pets"][0]["name"], "水灵B");

        // 玩家使用技能（skill_index 0 = 光之冲击），执行一回合
        let turn_json = battle_step(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        )
        .expect("执行回合成功");
        let turn_v: serde_json::Value = serde_json::from_str(&turn_json).expect("回合结果合法 JSON");

        // 回合后：至少一方 HP 变化（真实伤害链路生效，不再是骨架 0）
        let my_hp_after = turn_v["sides"][0]["pets"][0]["hp"].as_i64().unwrap_or(150);
        let enemy_hp_after = turn_v["sides"][1]["pets"][0]["hp"].as_i64().unwrap_or(160);
        assert!(
            my_hp_after < 150 || enemy_hp_after < 160,
            "真实伤害应使至少一方 HP 降低 (my={my_hp_after}, enemy={enemy_hp_after})"
        );
        // 日志非空
        let log = turn_v["log"].as_array().map(|a| a.len()).unwrap_or(0);
        assert!(log > 0, "回合日志应非空");
        // 胜负标志存在（布尔或 null）
        assert!(turn_v["finished"].is_boolean(), "finished 字段应存在");

        // 结束对局清理
        assert!(battle_end());
        // 未开局时 step 应返回 null
        assert!(battle_step(r#"{"type":"resonance_only"}"#.to_string()).is_none());
    }

    /// 共鸣确认后状态面（P1-4/BC-7）：愿力强化 + pause_after_resonance 暂停时，
    /// state JSON 的技能数组应导出替换后的「愿力冲击」（skill_replacements 覆盖导出），
    /// 客户端确认后无需二次推导即可见替换结果。
    #[test]
    fn resonance_pause_exports_replaced_first_skill() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        battle_end();
        let snap = r#"{
            "my": {
                "resonance_magic": "愿力强化",
                "pets": [{
                    "name": "草苗C", "types": ["grass"], "hp": 150,
                    "attack": 120, "magic_attack": 100,
                    "defense": 90, "magic_defense": 80, "speed": 110,
                    "bloodline_type": "type", "bloodline_element": "grass",
                    "skills": [
                        {"name": "飞叶快刀", "power": 55, "type": "grass", "category": "physical", "priority": 0, "energy_cost": 2},
                        {"name": "聚能", "power": 0, "type": "normal", "category": "status", "priority": 0, "energy_cost": 0}
                    ]
                }]
            },
            "enemy": {
                "pets": [{
                    "name": "水灵B", "types": ["water"], "hp": 160,
                    "attack": 80, "magic_attack": 110,
                    "defense": 100, "magic_defense": 95, "speed": 90,
                    "skills": [
                        {"name": "水炮", "power": 110, "type": "water", "category": "magical", "priority": 0, "energy_cost": 7}
                    ]
                }]
            }
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");

        // 携带共鸣 + 暂停请求：引擎在 2.1 共鸣阶段结算愿力强化后停在 SwitchPhase
        let paused_json = battle_step(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":true,"pause_after_resonance":true}"#
                .to_string(),
        )
        .expect("共鸣暂停回合执行成功");
        let paused: serde_json::Value = serde_json::from_str(&paused_json).expect("合法 JSON");

        assert_eq!(
            paused["pause_after_resonance"].as_bool(),
            Some(true),
            "引擎应停在共鸣暂停（标志保留）"
        );
        assert_eq!(
            paused["finished"].as_bool(),
            Some(false),
            "暂停回合不应结算出胜负"
        );
        // 暂停点在 2.1 之后：替换已生效，覆盖导出后状态面立即可见愿力冲击
        let paused_skill = paused["sides"][0]["pets"][0]["skills"][0]["name"]
            .as_str()
            .unwrap_or("");
        assert_eq!(
            paused_skill, "愿力冲击",
            "确认后（暂停态）状态面应可见替换后的首技能"
        );

        // 恢复：提交不带 pause 标志的动作，引擎 is_phase_resuming 清标志从
        // SwitchPhase 续跑（跳过已执行的 2.1，不重复触发共鸣）。
        let resumed_json = battle_step(
            r#"{"type":"use_skill","skill_index":0,"use_resonance":false}"#.to_string(),
        )
        .expect("恢复回合执行成功");
        let resumed: serde_json::Value = serde_json::from_str(&resumed_json).expect("合法 JSON");
        assert_eq!(
            resumed["pause_after_resonance"].as_bool(),
            Some(false),
            "恢复结算后暂停标志应被清除"
        );
        // Rust 现状：skill_replacements 无回合末清空，替换持续到场次结束
        //（官方文本「本回合替换」的语义分歧已登记引擎批次裁决，此处断言锚定现状）
        let resumed_skill = resumed["sides"][0]["pets"][0]["skills"][0]["name"]
            .as_str()
            .unwrap_or("");
        assert_eq!(
            resumed_skill, "愿力冲击",
            "恢复结算后状态面仍应可见替换后的首技能"
        );

        battle_end();
    }

    /// merge_experience_records（P1-16）：无活动会话返回 false；会话内存活时并入
    /// 先验记录成功且不影响导出消费语义。
    #[test]
    fn merge_experience_prior_requires_session() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        battle_end();
        let records = r#"[{"context_key":"1|2|high|high","action_key":"resonance_skill:0:撞击:normal","timestamp":1}]"#;
        // 无会话 → false（冷启动缺先验不 panic）
        assert!(!merge_experience_records(records.to_string(), 0.3));

        // 开局后合并成功
        let snap = r#"{
            "my": {"pets": [{"name": "迪莫A", "types": ["light"], "hp": 150, "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical"}]}]},
            "enemy": {"pets": [{"name": "水灵B", "types": ["water"], "hp": 160, "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical"}]}]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");
        assert!(load_experience_records("[]".to_string()));
        assert!(merge_experience_records(records.to_string(), 0.3));
        // 非法 JSON → false 且不 panic
        assert!(!merge_experience_records("not-json".to_string(), 0.3));
        battle_end();
    }

    /// 旧 AI 军师快照兼容：无六项属性（stats 全 0）时 battle_start 也应成功，
    /// 引擎走兜底公式不崩溃（search_best_action 链路不变）。
    #[test]
    fn battle_session_legacy_snapshot_compat() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        battle_end();
        let snap = r#"{
            "my": {"pets": [{"name": "迪莫", "types": ["light"], "hp": 150, "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical"}]}]},
            "enemy": {"pets": [{"name": "水灵", "types": ["water"], "hp": 160, "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical"}]}]}
        }"#;
        let init_json = battle_start(snap.to_string(), "Free".to_string()).expect("旧快照兼容");
        assert!(!init_json.is_empty());
        // 打一回合不应崩溃（兜底伤害公式）
        let _ = battle_step(r#"{"type":"use_skill","skill_index":0}"#.to_string())
            .expect("旧快照回合可执行");
        battle_end();
    }

    // ── 线 A 第一段：`0x1316` 帧体 → 白名单信封（纯逻辑，不依赖 DB / 识别管线）──

    /// protobuf tag = `(field_no << 3) | wire_type`（本测试字段号 ≤ 6 ⇒ 单字节）。
    fn tag(field_no: u32, wire_type: u8) -> u8 {
        ((field_no << 3) | wire_type as u32) as u8
    }

    /// length-delimited 字段（本测试各段体长 < 128 ⇒ 长度前缀恒单字节）。
    fn bytes_field(field_no: u32, body: &[u8]) -> Vec<u8> {
        assert!(body.len() < 128, "本测试构造器只支持短字段体");
        let mut out = vec![tag(field_no, 2), body.len() as u8];
        out.extend_from_slice(body);
        out
    }

    /// `f6.<side>.2.2.3` 单只精灵块（只含名字，其余字段对抽名无影响）。
    fn lineup_member(name: &str) -> Vec<u8> {
        bytes_field(3, name.as_bytes())
    }

    /// `f6.<side>` 一侧：`.2` 精灵块列表容器。
    fn lineup_side(names: &[&str]) -> Vec<u8> {
        let mut list = Vec::new();
        for name in names {
            list.extend(bytes_field(2, &lineup_member(name)));
        }
        bytes_field(2, &list)
    }

    /// 完整 `0x1316` 帧体：`f6` 实体块（`f6.5` 我方 / `f6.6` 敌方）。
    fn lineup_payload(my: &[&str], enemy: &[&str]) -> Vec<u8> {
        let mut entity = bytes_field(5, &lineup_side(my));
        entity.extend(bytes_field(6, &lineup_side(enemy)));
        bytes_field(6, &entity)
    }

    /// 信封产物必须与 `set_recognition_whitelist` 入参契约同形（L1-012），可直接贯通。
    #[test]
    fn extract_lineup_whitelist_json_feeds_set_recognition_whitelist() {
        let payload = lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]);
        let envelope: serde_json::Value =
            serde_json::from_str(&extract_lineup_whitelist_json(payload, Some(0x1316)))
                .expect("信封为合法 JSON");
        assert_eq!(envelope["applicable"], serde_json::json!(true));
        assert_eq!(envelope["walk_exact"], serde_json::json!(true));
        assert_eq!(envelope["note"], serde_json::json!(""));
        assert_eq!(envelope["my_count"], serde_json::json!(1));
        assert_eq!(envelope["enemy_count"], serde_json::json!(1));
        assert_eq!(envelope["my_json"], serde_json::json!(r#"[["寂灭骨龙",""]]"#));
        assert_eq!(envelope["enemy_json"], serde_json::json!(r#"[["冰钻布鲁斯",""]]"#));

        let my = envelope["my_json"].as_str().unwrap_or_default().to_string();
        let enemy = envelope["enemy_json"].as_str().unwrap_or_default().to_string();
        assert!(set_recognition_whitelist(my, enemy), "信封产物应可直接注入");
        // 复位静态白名单（本测试是唯一写入方），避免跨测试残留。
        assert!(set_recognition_whitelist(String::new(), String::new()));
    }

    /// 非 `0x1316` ⇒ 不适用信封：不报错、名字为空、调用方据此跳过注入。
    #[test]
    fn extract_lineup_whitelist_json_not_applicable_for_other_frames() {
        let payload = lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]);
        let envelope: serde_json::Value =
            serde_json::from_str(&extract_lineup_whitelist_json(payload, Some(0x1314)))
                .expect("信封为合法 JSON");
        assert_eq!(envelope["applicable"], serde_json::json!(false));
        assert_eq!(envelope["my_json"], serde_json::json!("[]"));
        assert_eq!(envelope["enemy_json"], serde_json::json!("[]"));
        assert_eq!(envelope["my_count"], serde_json::json!(0));
        assert!(envelope["note"].as_str().is_some_and(|n| !n.is_empty()));
    }

    // ── Android 自取流：按批 ingest 裸 IP 包 → 会话事件 → 白名单注入
    //    （ADR-040 §3.3 路线 B / §3.4 按批禁逐包 / §4.3 DLT_RAW / §4.4 逐包时刻）──

    /// 本机锚 IP（方向判定基准）与对端 IP。
    const VPC_LOCAL_IP: [u8; 4] = [10, 66, 0, 2];
    const SERVER_IP: [u8; 4] = [203, 0, 113, 9];

    /// 造一个裸 IPv4/TCP 包（校验和填 0，本层不校验和；同 `flows.rs` 测试助手口径）。
    fn ipv4_tcp(
        src: [u8; 4],
        dst: [u8; 4],
        sport: u16,
        dport: u16,
        seq: u32,
        payload: &[u8],
    ) -> Vec<u8> {
        let total = 20 + 20 + payload.len();
        let mut pkt = vec![0u8; 40];
        pkt[0] = 0x45;
        pkt[2..4].copy_from_slice(&(total as u16).to_be_bytes());
        pkt[8] = 64;
        pkt[9] = 6; // IPPROTO_TCP
        pkt[12..16].copy_from_slice(&src);
        pkt[16..20].copy_from_slice(&dst);
        pkt[20..22].copy_from_slice(&sport.to_be_bytes());
        pkt[22..24].copy_from_slice(&dport.to_be_bytes());
        pkt[24..28].copy_from_slice(&seq.to_be_bytes());
        pkt[32] = 0x50; // data offset 5
        pkt[33] = 0x18; // PSH | ACK
        pkt.extend_from_slice(payload);
        pkt
    }

    /// 造一帧 BE21（21 字节固定头 + `header_extra` + body；同 `be21.rs` 测试助手口径）。
    fn be21_frame(cmd: u16, seq: u32, header_extra: &[u8], body: &[u8]) -> Vec<u8> {
        let hdr_len = 21 + header_extra.len();
        let mut frame = Vec::new();
        frame.extend_from_slice(b"\x33\x66");
        frame.extend_from_slice(&[0x00, 0x0b, 0x00, 0x0b]);
        frame.extend_from_slice(&cmd.to_be_bytes());
        frame.push(0x00);
        frame.extend_from_slice(&seq.to_be_bytes());
        frame.extend_from_slice(&(hdr_len as u32).to_be_bytes());
        frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
        frame.extend_from_slice(header_extra);
        frame.extend_from_slice(body);
        frame
    }

    /// 测试专用反向加密：`protocol-wire` 只实现 E-04 解密，端到端用例须按同口径造密文。
    /// 口径：`body = IV(16B) || AES-CBC-encrypt(plaintext)`，IV 内嵌正文，反馈量为**密文块**。
    fn encrypt_body(plaintext: &[u8], key: &[u8; 16], iv: [u8; 16]) -> Vec<u8> {
        use cipher::{Block, BlockEncrypt, KeyInit};
        assert_eq!(plaintext.len() % 16, 0, "测试构造的明文须为 16 字节整数倍");
        let cipher = aes::Aes128::new_from_slice(key).expect("AES-128 key 固定 16 字节");
        let mut out = Vec::with_capacity(16 + plaintext.len());
        out.extend_from_slice(&iv);
        let mut prev = iv;
        for chunk in plaintext.chunks_exact(16) {
            let mut block = Block::<aes::Aes128>::default();
            block.copy_from_slice(chunk);
            for (byte, mask) in block.iter_mut().zip(prev.iter()) {
                *byte ^= *mask;
            }
            cipher.encrypt_block(&mut block);
            out.extend_from_slice(&block);
            prev.copy_from_slice(&block);
        }
        out
    }

    /// 造合法 s2c `0x4013` 明文（目标 msg_type = `0x1316` 阵容帧）。
    fn s2c_plaintext(proto: &[u8]) -> Vec<u8> {
        s2c_plaintext_for(0x1316, proto)
    }

    /// 造合法 s2c `0x4013` 明文：10B TGCP 头（`msg_type` 可指定）+ proto 区 + `tsf4g` trailer，
    /// 并补足到 16 字节整数倍（补齐用**合法 protobuf 字段**承载，与走查口径相容）。
    fn s2c_plaintext_for(msg_type: u16, proto: &[u8]) -> Vec<u8> {
        let mut plaintext = vec![0x00, 0x00];
        plaintext.extend_from_slice(&msg_type.to_be_bytes());
        plaintext.extend_from_slice(&[0x55, 0xaa, 0x00, 0x00, 0x00, 0x01]);
        plaintext.extend_from_slice(proto);
        let pad = (16 - (10 + proto.len() + 6) % 16) % 16;
        if pad > 0 {
            assert!(pad >= 2, "补齐量须容得下一个长度前缀字段");
            plaintext.extend(bytes_field(7, &vec![0u8; pad - 2]));
        }
        plaintext.extend_from_slice(b"tsf4g");
        plaintext.push(0x00);
        plaintext
    }

    /// hex（小写）→ 字节；用于回读 L1 档 `unmodeled_bytes` 归档。
    fn hex_decode(text: &str) -> Vec<u8> {
        assert_eq!(text.len() % 2, 0, "hex 长度须为偶数");
        text.as_bytes()
            .chunks_exact(2)
            .map(|pair| {
                let hi = (pair[0] as char).to_digit(16).expect("hex 高位");
                let lo = (pair[1] as char).to_digit(16).expect("hex 低位");
                ((hi << 4) | lo) as u8
            })
            .collect()
    }

    /// 本机锚 IP 长度不为 4 ⇒ `Err`（**不猜测、不兜底**）。
    #[test]
    fn flow_collector_rejects_bad_anchor_ip() {
        assert!(
            FfiFlowCollector::new(vec![10, 66, 0], false, false, false).is_err(),
            "3 字节锚 IP 应报错"
        );
        assert!(
            FfiFlowCollector::new(vec![10, 66, 0, 2, 9], false, false, false).is_err(),
            "5 字节锚 IP 应报错"
        );
    }

    /// 端到端：`0x1002` ACK 自动采纳密钥 → `0x4013` 解密 + 定界 → 事件携带 proto 原字节
    /// → `0x1316` 抽名 → `set_recognition_whitelist` 闭环；且分批喂入只返增量（前缀稳定）。
    #[test]
    fn flow_collector_replays_incrementally_and_feeds_whitelist() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let proto = lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]);
        let plaintext = s2c_plaintext(&proto);
        let body = encrypt_body(&plaintext, &key, [0x11; 16]);

        // 同一 s2c 单向流（服务端 → 本机）：ACK 帧在前，数据帧 seq 紧接其后。
        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(&key);
        let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);
        let data_frame = be21_frame(0x4013, 2, &[], &body);

        let (sport, dport) = (40_000u16, 12_345u16);
        let ack_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, 1_000, &ack_frame);
        let data_pkt = ipv4_tcp(
            SERVER_IP,
            VPC_LOCAL_IP,
            sport,
            dport,
            1_000 + ack_frame.len() as u32,
            &data_frame,
        );

        // keep_tail_bytes = true ⇒ 保留未解释 proto 区原字节（抽名所需的输入）。
        let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), true, false, false)
            .expect("4 字节锚 IP 可构造");

        // ── 第一批：仅 ACK 帧 ⇒ 密钥就绪；ACK 非 `0x4013` ⇒ not_applicable 事件 ──
        let first: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![FfiWireFrame { ts_usec: 1_000_000, data: ack_pkt }])
                .expect("第一批 ingest"),
        )
        .expect("信封为合法 JSON");
        assert_eq!(first["batch"]["key_ready"], serde_json::json!(true));
        assert_eq!(first["batch"]["frames_total"], serde_json::json!(1));
        assert_eq!(first["batch"]["be21_placeholder_absent"], serde_json::json!(null));
        assert_eq!(first["batch"]["events_total"], serde_json::json!(1));
        assert_eq!(first["batch"]["events_emitted"], serde_json::json!(1));
        assert_eq!(first["be21"]["packets"], serde_json::json!(1));
        assert_eq!(first["events"][0]["op"], serde_json::json!(0x1002));
        assert_eq!(first["events"][0]["status"], serde_json::json!("not_applicable"));
        assert_eq!(
            first["events"][0]["decode_path"],
            serde_json::json!("not_applicable")
        );
        assert!(first["events"][0]["msg_type"].is_null(), "非数据帧不定界 msg_type");

        // ── 第二批：数据帧 ⇒ 全量重放但只返增量（旧事件不重发） ──
        let second: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![FfiWireFrame { ts_usec: 1_001_000, data: data_pkt }])
                .expect("第二批 ingest"),
        )
        .expect("信封为合法 JSON");
        assert_eq!(second["batch"]["frames_in"], serde_json::json!(1));
        assert_eq!(second["batch"]["frames_total"], serde_json::json!(2));
        assert_eq!(second["batch"]["flows_total"], serde_json::json!(1));
        assert_eq!(second["batch"]["direction_undetermined"], serde_json::json!(0));
        assert_eq!(second["scan"]["ipv4"], serde_json::json!(2));
        assert_eq!(second["scan"]["tcp_frames"], serde_json::json!(2));
        assert_eq!(second["be21"]["packets"], serde_json::json!(2));
        assert_eq!(second["batch"]["events_total"], serde_json::json!(2));
        assert_eq!(second["batch"]["events_emitted"], serde_json::json!(1));

        let event = &second["events"][0];
        assert_eq!(event["msg_type"], serde_json::json!(0x1316));
        assert_eq!(event["dir"], serde_json::json!("s2c"));
        assert_eq!(event["op"], serde_json::json!(0x4013));
        assert_eq!(event["status"], serde_json::json!("unmodeled"));
        assert_eq!(event["decode_path"], serde_json::json!("failed"));
        assert_eq!(event["kind"], serde_json::json!("unknown"));
        // ADR-040 §4.4：事件时刻须反查承载该消息的 TCP 段到达时刻（第二批的时刻）。
        assert_eq!(event["t_wall"], serde_json::json!(1_001_000));

        // ── 闭环：事件归档的 proto 区原字节 → `0x1316` 抽名 → 白名单注入 ──
        let proto_bytes = hex_decode(event["unmodeled_bytes"].as_str().expect("L1 档须留原字节"));
        let envelope: serde_json::Value = serde_json::from_str(&extract_lineup_whitelist_json(
            proto_bytes,
            event["msg_type"].as_u64().map(|value| value as u16),
        ))
        .expect("信封为合法 JSON");
        assert_eq!(envelope["applicable"], serde_json::json!(true));
        assert_eq!(envelope["walk_exact"], serde_json::json!(true));
        assert_eq!(envelope["my_json"], serde_json::json!(r#"[["寂灭骨龙",""]]"#));
        assert_eq!(envelope["enemy_json"], serde_json::json!(r#"[["冰钻布鲁斯",""]]"#));

        let my = envelope["my_json"].as_str().unwrap_or_default().to_string();
        let enemy = envelope["enemy_json"].as_str().unwrap_or_default().to_string();
        assert!(set_recognition_whitelist(my, enemy), "自取流事件应可直接注入白名单");
        assert!(set_recognition_whitelist(String::new(), String::new()));
    }

    /// 密钥未就绪 ⇒ 不解密、零事件且**已累积的包不丢弃**；`set_session_key` 后重放即补出。
    #[test]
    fn flow_collector_holds_packets_until_key_ready() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let first_plain = s2c_plaintext(&lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]));
        let first_body = encrypt_body(&first_plain, &key, [0x22; 16]);
        let first_frame = be21_frame(0x4013, 1, &[], &first_body);

        let second_plain = s2c_plaintext(&lineup_payload(&["水灵"], &["火神"]));
        let second_body = encrypt_body(&second_plain, &key, [0x33; 16]);
        let second_frame = be21_frame(0x4013, 2, &[], &second_body);

        let (sport, dport) = (41_000u16, 12_345u16);
        let first_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, 7_000, &first_frame);
        let second_pkt = ipv4_tcp(
            SERVER_IP,
            VPC_LOCAL_IP,
            sport,
            dport,
            7_000 + first_frame.len() as u32,
            &second_frame,
        );

        let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
            .expect("构造采集器");

        // 无密钥：不解密 ⇒ 零事件，但如实标注 `key_ready=false`（不猜、不静默丢包）
        let before: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![FfiWireFrame { ts_usec: 2_000_000, data: first_pkt }])
                .expect("无密钥 ingest"),
        )
        .expect("信封为合法 JSON");
        assert_eq!(before["batch"]["key_ready"], serde_json::json!(false));
        assert_eq!(before["batch"]["frames_total"], serde_json::json!(1));
        assert_eq!(before["batch"]["events_total"], serde_json::json!(0));
        assert_eq!(before["events"], serde_json::json!([]));

        // 显式注入密钥后喂入新包：全量重放把先前累积的包一并补出（2 条事件）
        collector
            .set_session_key(std::str::from_utf8(&key).expect("ASCII key").to_string())
            .expect("设置会话密钥");
        let after: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![FfiWireFrame { ts_usec: 2_001_000, data: second_pkt }])
                .expect("有密钥 ingest"),
        )
        .expect("信封为合法 JSON");
        assert_eq!(after["batch"]["key_ready"], serde_json::json!(true));
        assert_eq!(after["batch"]["events_total"], serde_json::json!(2));
        assert_eq!(after["batch"]["events_emitted"], serde_json::json!(2));
        assert_eq!(after["events"][0]["msg_type"], serde_json::json!(0x1316));
        assert_eq!(after["events"][1]["msg_type"], serde_json::json!(0x1316));
        assert_eq!(after["events"][0]["t_wall"], serde_json::json!(2_000_000));
        assert_eq!(after["events"][1]["t_wall"], serde_json::json!(2_001_000));
    }

    /// 方向未定（锚 IP 两侧都不匹配）⇒ 如实计数并跳过，**不猜方向、不产出事件**。
    #[test]
    fn flow_collector_counts_undetermined_direction_without_guessing() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(&key);
        let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);
        let plaintext = s2c_plaintext(&lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]));
        let data_frame = be21_frame(0x4013, 2, &[], &encrypt_body(&plaintext, &key, [0x44; 16]));

        let (foreign_a, foreign_b) = ([198, 51, 100, 7], [192, 0, 2, 9]);
        let ack_pkt = ipv4_tcp(foreign_a, foreign_b, 42_000, 12_345, 1_000, &ack_frame);
        let data_pkt = ipv4_tcp(
            foreign_a,
            foreign_b,
            42_000,
            12_345,
            1_000 + ack_frame.len() as u32,
            &data_frame,
        );

        let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
            .expect("构造采集器");
        let envelope: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![
                    FfiWireFrame { ts_usec: 3_000_000, data: ack_pkt },
                    FfiWireFrame { ts_usec: 3_001_000, data: data_pkt },
                ])
                .expect("ingest"),
        )
        .expect("信封为合法 JSON");

        assert_eq!(envelope["batch"]["frames_total"], serde_json::json!(2));
        assert_eq!(envelope["batch"]["direction_undetermined"], serde_json::json!(2));
        // 密钥仍按 `0x1002` 采纳（密钥通道与方向判定解耦）
        assert_eq!(envelope["batch"]["key_ready"], serde_json::json!(true));
        assert_eq!(envelope["batch"]["events_total"], serde_json::json!(0));
        assert_eq!(envelope["events"], serde_json::json!([]));
    }

    /// 拉取接口：`poll_lineup_whitelist` **只留最新**（后批覆盖前批，禁累积）、
    /// `poll_misalign_evidence` 同源原始量、`poll_session_events` 游标独立于 `ingest_batch`、
    /// `degraded_status` 全为事实判定。归档开关全关 ⇒ 本路径不依赖 `keep_tail_bytes`。
    #[test]
    fn flow_collector_polls_latest_lineup_and_status() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let (sport, dport) = (40_000u16, 12_345u16);

        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(&key);
        let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);
        let first_frame = be21_frame(
            0x4013,
            2,
            &[],
            &encrypt_body(
                &s2c_plaintext(&lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"])),
                &key,
                [0x11; 16],
            ),
        );
        let second_frame = be21_frame(
            0x4013,
            3,
            &[],
            &encrypt_body(
                &s2c_plaintext(&lineup_payload(
                    &["寂灭骨龙", "幽影魔"],
                    &["冰钻布鲁斯", "赤炎飞龙"],
                )),
                &key,
                [0x33; 16],
            ),
        );

        let ack_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, 1_000, &ack_frame);
        let first_seq = 1_000 + ack_frame.len() as u32;
        let first_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, first_seq, &first_frame);
        let second_seq = first_seq + first_frame.len() as u32;
        let second_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, second_seq, &second_frame);

        let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
            .expect("4 字节锚 IP 可构造");

        // ── 未喂入任何帧 ⇒ `idle`，且三个拉取面均无内容（缺席即缺席，不构造兜底）──
        let idle = collector.degraded_status();
        assert_eq!(idle.status, "idle");
        assert_eq!(idle.degraded_reason, None);
        assert!(collector.poll_lineup_whitelist().is_none());
        assert!(collector.poll_misalign_evidence().is_none());
        assert_eq!(collector.poll_session_events(), "[]");

        // ── 第一批：ACK + 首个 `0x1316` ⇒ 白名单就位；`poll_session_events` 取到 2 条 ──
        collector
            .ingest_batch(vec![
                FfiWireFrame {
                    ts_usec: 1_000_000,
                    data: ack_pkt,
                },
                FfiWireFrame {
                    ts_usec: 1_000_500,
                    data: first_pkt,
                },
            ])
            .expect("第一批 ingest");
        let first = collector.poll_lineup_whitelist().expect("首批应产出白名单");
        assert_eq!(first.my_whitelist_json, r#"[["寂灭骨龙",""]]"#);
        assert_eq!(first.enemy_whitelist_json, r#"[["冰钻布鲁斯",""]]"#);
        assert_eq!(first.t_wall_usec, 1_000_500, "帧级墙钟逐包反查（ADR-040 §4.4）");
        assert_eq!(first.turn_hint, None, "core 无引擎快照 ⇒ 回合号不可得");
        assert!(first.walk_exact);
        assert_eq!(first.note, "");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&collector.poll_session_events())
                .expect("事件数组")
                .as_array()
                .map(Vec::len),
            Some(2)
        );

        // ── 第二批：新的 `0x1316` **覆盖**前值（只留最新，禁累积）──
        let second: serde_json::Value = serde_json::from_str(
            &collector
                .ingest_batch(vec![FfiWireFrame {
                    ts_usec: 1_001_000,
                    data: second_pkt,
                }])
                .expect("第二批 ingest"),
        )
        .expect("信封为合法 JSON");
        assert_eq!(
            second["batch"]["events_emitted"],
            serde_json::json!(1),
            "前缀稳定 ⇒ 只返增量"
        );
        let latest = collector.poll_lineup_whitelist().expect("最新白名单");
        assert_eq!(latest.my_whitelist_json, r#"[["寂灭骨龙",""],["幽影魔",""]]"#);
        assert_eq!(
            latest.enemy_whitelist_json,
            r#"[["冰钻布鲁斯",""],["赤炎飞龙",""]]"#
        );
        assert_eq!(latest.t_wall_usec, 1_001_000, "最新帧而非首帧");
        // 空 = 全量匹配（既有口径）：信封产物可直接注入。
        assert!(set_recognition_whitelist(
            latest.my_whitelist_json.clone(),
            latest.enemy_whitelist_json.clone()
        ));
        assert!(set_recognition_whitelist(String::new(), String::new()));

        // ── 对齐证据：与白名单同源（同一帧）+ 名字原样（不去重、不排序）──
        let evidence = collector.poll_misalign_evidence().expect("协议侧原始量");
        assert_eq!(evidence.t_wall_usec, 1_001_000);
        assert_eq!(evidence.turn_hint, None);
        assert_eq!(evidence.observed_my_pets, vec!["寂灭骨龙", "幽影魔"]);
        assert_eq!(evidence.observed_enemy_pets, vec!["冰钻布鲁斯", "赤炎飞龙"]);
        assert!(evidence.walk_exact);

        // ── 会话事件游标与 `ingest_batch` 的增量互不干扰 ──
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&collector.poll_session_events())
                .expect("事件数组")
                .as_array()
                .map(Vec::len),
            Some(1)
        );
        assert_eq!(collector.poll_session_events(), "[]", "游标已耗尽");

        // ── 状态机：密钥就绪且无长度不符 ⇒ `running` ──
        let running = collector.degraded_status();
        assert_eq!(running.status, "running");
        assert_eq!(running.degraded_reason, None);

        // ── 有帧但密钥不可得 ⇒ `degraded` / `key_missing`（且不外吐白名单）──
        let keyless = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
            .expect("4 字节锚 IP 可构造");
        keyless
            .ingest_batch(vec![FfiWireFrame {
                ts_usec: 2_000_000,
                data: ipv4_tcp(
                    SERVER_IP,
                    VPC_LOCAL_IP,
                    sport,
                    dport,
                    1_000,
                    &second_frame,
                ),
            }])
            .expect("无密钥 ingest 不报错（包不丢弃）");
        let missing = keyless.degraded_status();
        assert_eq!(missing.status, "degraded");
        assert_eq!(missing.degraded_reason.as_deref(), Some("key_missing"));
        assert!(
            keyless.poll_lineup_whitelist().is_none(),
            "密钥未就绪 ⇒ 不产出白名单（调用端回退全量匹配）"
        );

        // ── 帧体长度不符（结构层判定非密文）⇒ `degraded` / `decrypt_fail` ──
        // 口径同 `protocol_verify::undecryptable` / `SkeletonTally.shape_rejected`：计数上报，不当错误。
        let short_body = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
            .expect("4 字节锚 IP 可构造");
        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(&key);
        let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);
        let short_frame = be21_frame(0x4013, 2, &[], &[0u8; 5]);
        short_body
            .ingest_batch(vec![
                FfiWireFrame {
                    ts_usec: 3_000_000,
                    data: ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, 1_000, &ack_frame),
                },
                FfiWireFrame {
                    ts_usec: 3_000_500,
                    data: ipv4_tcp(
                        SERVER_IP,
                        VPC_LOCAL_IP,
                        sport,
                        dport,
                        1_000 + ack_frame.len() as u32,
                        &short_frame,
                    ),
                },
            ])
            .expect("长度不符帧不应中断 ingest");
        let downgraded = short_body.degraded_status();
        assert_eq!(downgraded.status, "degraded");
        assert_eq!(downgraded.degraded_reason.as_deref(), Some("decrypt_fail"));
    }

    /// ADR-476：`0x1316` 双方玩家身份 → `protocol_session_json.battle_players`；
    /// 观战帧（`is_observer=true`）**不得**把 f5 当本机账号写进 `my_player_id`。
    #[test]
    fn session_json_exposes_battle_players_without_polluting_spectator_identity() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let (sport, dport) = (40_000u16, 12_345u16);

        // 通用 protobuf 造帧（字段号可达 24；本测试体长均 < 128）。
        fn vtag(field: u32, wire: u8) -> Vec<u8> {
            let mut v = ((field << 3) | u32::from(wire)) as u64;
            let mut out = Vec::new();
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out
        }
        fn vfield(field: u32, value: u64) -> Vec<u8> {
            let mut out = vtag(field, 0);
            let mut v = value;
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out
        }
        fn bfield(field: u32, body: &[u8]) -> Vec<u8> {
            let mut out = vtag(field, 2);
            let mut v = body.len() as u64;
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out.extend_from_slice(body);
            out
        }
        fn side(uin: u64, name: &str) -> Vec<u8> {
            let mut base = vfield(1, uin);
            base.extend(bfield(2, name.as_bytes()));
            bfield(1, &base)
        }
        fn payload(observe: Option<bool>) -> Vec<u8> {
            let mut init = bfield(5, &side(111, "阿尔法"));
            init.extend(bfield(6, &side(222, "风")));
            if let Some(v) = observe {
                init.extend(bfield(17, &vfield(1, u64::from(v))));
            }
            init.extend(vfield(24, 111));
            let mut frame = bfield(6, &init);
            frame.extend(vfield(17, 111));
            frame
        }

        fn run(
            observe: Option<bool>,
            key: &[u8; 16],
            sport: u16,
            dport: u16,
        ) -> serde_json::Value {
            let mut ack_extra = vec![0x00, 0x00];
            ack_extra.extend_from_slice(key);
            let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);
            let data_frame = be21_frame(
                0x4013,
                2,
                &[],
                &encrypt_body(&s2c_plaintext(&payload(observe)), key, [0x55; 16]),
            );
            let ack_pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, 1_000, &ack_frame);
            let data_pkt = ipv4_tcp(
                SERVER_IP,
                VPC_LOCAL_IP,
                sport,
                dport,
                1_000 + ack_frame.len() as u32,
                &data_frame,
            );
            let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false)
                .expect("构造采集器");
            collector
                .ingest_batch(vec![
                    FfiWireFrame {
                        ts_usec: 1_000_000,
                        data: ack_pkt,
                    },
                    FfiWireFrame {
                        ts_usec: 1_000_500,
                        data: data_pkt,
                    },
                ])
                .expect("ingest");
            serde_json::from_str(&collector.protocol_session_json()).expect("session json")
        }

        // ── 观战帧：双方 uin/昵称同帧可得；f5 不写成本机账号 ──
        let spectator = run(Some(true), &key, sport, dport);
        let bp = &spectator["battle_players"];
        assert_eq!(bp["player_team"]["uin"], serde_json::json!(111));
        assert_eq!(bp["player_team"]["name"], serde_json::json!("阿尔法"));
        assert_eq!(bp["enemy_team"]["uin"], serde_json::json!(222));
        assert_eq!(bp["enemy_team"]["name"], serde_json::json!("风"), "单字名放行");
        assert_eq!(bp["player_team_source"], serde_json::json!("role_base"));
        assert_eq!(bp["enemy_team_source"], serde_json::json!("role_base"));
        assert_eq!(bp["is_observer"], serde_json::json!(true));
        assert_eq!(bp["battler_uin"], serde_json::json!(111));
        // 对手 id 与视角无关 ⇒ 可补；本机账号 id 不得被观战帧污染（ADR-454 D7）。
        assert_eq!(spectator["enemy_player_id"], serde_json::json!(222));
        assert_eq!(spectator["my_player_id"], serde_json::Value::Null);

        // ── 参战帧（显式 false）：允许补本机账号 id ──
        let participant = run(Some(false), &key, sport, dport);
        assert_eq!(
            participant["battle_players"]["is_observer"],
            serde_json::json!(false)
        );
        assert_eq!(participant["my_player_id"], serde_json::json!(111));
        assert_eq!(participant["enemy_player_id"], serde_json::json!(222));

        // ── 缺 observe_battle（None）：不猜，不写 my；对手仍可补 ──
        let unknown = run(None, &key, sport, dport);
        assert_eq!(
            unknown["battle_players"]["is_observer"],
            serde_json::Value::Null
        );
        assert_eq!(unknown["my_player_id"], serde_json::Value::Null);
        assert_eq!(unknown["enemy_player_id"], serde_json::json!(222));
    }

    /// C-A5 回放一致性：同一批裸 IP 帧，分别走
    /// ①`tools/protocol_verify::run_one` 口径（离线一次性重放：`scan_frames → reassemble →
    ///   scan_flows` → 逐帧 `inspect_body → parse_tgcp_header → 目标 msg_type 过滤 → proto 区裁剪 →
    ///   抽名`），②`FfiFlowCollector` 增量按批喂入；
    /// 断言白名单 / 会话事件**逐条一致**（帧级墙钟、方向、proto 区字节、最新覆盖语义、未解密计数）。
    ///
    /// campaign pcap 未入库（`.gitignore` 命中）⇒ 按 CI 口径程序化构造帧（同既有端到端用例）。
    #[test]
    fn flow_collector_replay_matches_protocol_verify_semantics() {
        let key: [u8; 16] = *b"LoyShowdownKey42";
        let (sport, dport) = (40_000u16, 12_345u16);

        // ── 造帧：ACK（密钥源）+ 两个 `0x1316`（后者覆盖前者）+ 一个非目标 msg_type + 一个长度不符体 ──
        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(&key);
        let ack_frame = be21_frame(0x1002, 1, &ack_extra, &[]);

        let lineup_first = lineup_payload(&["寂灭骨龙"], &["冰钻布鲁斯"]);
        let first_frame = be21_frame(
            0x4013,
            2,
            &[],
            &encrypt_body(&s2c_plaintext(&lineup_first), &key, [0x11; 16]),
        );

        // 非目标 msg_type（`0x1314`）：事件流保留，白名单路径按目标 msg_type 过滤（同 `run_one`）。
        let other_frame = be21_frame(
            0x4013,
            3,
            &[],
            &encrypt_body(&s2c_plaintext_for(0x1314, &lineup_first), &key, [0x22; 16]),
        );

        let lineup_latest = lineup_payload(&["寂灭骨龙", "幽影魔"], &["冰钻布鲁斯", "赤炎飞龙"]);
        let latest_frame = be21_frame(
            0x4013,
            4,
            &[],
            &encrypt_body(&s2c_plaintext(&lineup_latest), &key, [0x33; 16]),
        );

        // 帧体长度不符 ⇒ `undecryptable` / `decrypt_fail`（结构层判非密文：计数上报，不当错误）。
        let short_frame = be21_frame(0x4013, 5, &[], &[0u8; 5]);

        // 单一 s2c 流、seq 顺序紧接（与流量采集形态一致）。
        let mut frames: Vec<FfiWireFrame> = Vec::new();
        let mut seq = 1_000u32;
        for (ts_usec, frame) in [
            (10_000_000u64, ack_frame),
            (10_001_000, first_frame),
            (10_002_000, other_frame),
            (10_003_000, latest_frame),
            (10_004_000, short_frame),
        ] {
            frames.push(FfiWireFrame {
                ts_usec,
                data: ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, sport, dport, seq, &frame),
            });
            seq += frame.len() as u32;
        }

        // ── 参照口径：`protocol_verify::run_one`（离线一次性重放，逐行同源）──
        struct RefHit {
            dir: &'static str,
            op: u16,
            t_wall: u64,
            proto_bytes: Vec<u8>,
        }
        let raw: Vec<protocol_wire::RawFrame> = frames
            .iter()
            .map(|frame| protocol_wire::RawFrame {
                ts_usec: frame.ts_usec,
                data: frame.data.clone(),
            })
            .collect();
        let (segments, _) = protocol_wire::scan_frames(&raw, protocol_wire::DLT_RAW);
        let flows = protocol_wire::reassemble(&segments);
        let wire_runs = flows.iter().map(|flow| flow.wire_runs()).collect::<Vec<_>>();
        let (packets, per_flow) = protocol_wire::be21::scan_flows(&wire_runs);

        // 帧 → 流归属展开（照抄 `run_one` 的 `owner[]`）。
        let mut owner: Vec<usize> = Vec::new();
        for (flow_index, scans) in per_flow.iter().enumerate() {
            for scan in scans {
                owner.extend(std::iter::repeat(flow_index).take(scan.packets.len()));
            }
        }
        assert_eq!(owner.len(), packets.len(), "帧归属数须与切出帧数一致");
        owner.truncate(packets.len());

        // key 与 c2s 锚：流量采集内首个命中 `session_key` 的 `0x1002`（`run_one` 同口径）。
        let mut ref_key: Option<Vec<u8>> = None;
        let mut ref_c2s: Option<std::net::IpAddr> = None;
        for (index, packet) in packets.iter().enumerate() {
            if packet.cmd != protocol_wire::be21::CMD_ACK {
                continue;
            }
            if let Some(candidate) = protocol_wire::be21::session_key(packet) {
                ref_key = Some(candidate);
                ref_c2s = Some(flows[owner[index]].key.dst);
                break;
            }
        }
        assert_eq!(
            ref_key.as_deref(),
            Some(key.as_slice()),
            "流量采集内须能采纳 `0x1002` 密钥"
        );
        assert_eq!(
            ref_c2s,
            Some(protocol_wire::ipv4_addr(VPC_LOCAL_IP)),
            "c2s 锚由 `0x1002` 接收侧反推"
        );

        let mut ref_undecryptable = 0usize;
        let mut ref_hits: Vec<RefHit> = Vec::new();
        for (index, packet) in packets.iter().enumerate() {
            if packet.cmd != protocol_wire::be21::CMD_DATA {
                continue;
            }
            let skeleton = match protocol_wire::crypto::inspect_body(
                &packet.body,
                ref_key.as_deref().expect("密钥已得"),
            ) {
                Ok(Some(skeleton)) => skeleton,
                Ok(None) => {
                    ref_undecryptable += 1;
                    continue;
                }
                Err(exc) => panic!("解密调用失败：{exc}"),
            };
            let flow = &flows[owner[index]];
            let direction = match ref_c2s {
                Some(ip) if flow.key.src == ip => protocol_wire::Direction::C2s,
                Some(_) => protocol_wire::Direction::S2c,
                None => protocol_wire::Direction::Unknown,
            };
            let (header, payload) = protocol_wire::parse_tgcp_header(&skeleton.plaintext, direction);
            if !header.is_parsed() {
                continue;
            }
            let Some(msg_type) = header.msg_type else {
                continue;
            };
            // `run_one` 默认 `msg_types = [0x1316]`：非目标 msg_type 不成行（但仍进事件流）。
            if msg_type != protocol_wire::LINEUP_MSG_TYPE {
                continue;
            }
            let proto_len = if skeleton.trailer_ok {
                payload
                    .len()
                    .saturating_sub(protocol_wire::crypto::TRAILER_TAIL_LEN)
            } else {
                payload.len()
            };
            let Some(t_wall) = flow.ts_at(packet.run_index, packet.stream_offset) else {
                continue;
            };
            ref_hits.push(RefHit {
                dir: direction.code(),
                op: packet.cmd,
                t_wall,
                proto_bytes: payload[..proto_len].to_vec(),
            });
        }
        assert_eq!(ref_undecryptable, 1, "长度不符体计 1（不当错误）");
        assert_eq!(ref_hits.len(), 2, "目标 msg_type 命中 2 帧（最新覆盖）");
        assert_eq!(ref_hits[0].t_wall, 10_001_000);
        assert_eq!(ref_hits[1].t_wall, 10_003_000);
        assert_eq!(ref_hits[0].dir, "s2c");

        // ── 实测口径：`FfiFlowCollector` 增量按批喂入（跨批前缀稳定 ⇒ 只返增量）──
        let collector = FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), true, false, false)
            .expect("4 字节锚 IP 可构造");
        let mut emitted: Vec<serde_json::Value> = Vec::new();
        let mut last_report = serde_json::Value::Null;
        for indices in [vec![0usize], vec![1, 2, 3], vec![4usize]] {
            let batch: Vec<FfiWireFrame> = indices
                .iter()
                .map(|index| FfiWireFrame {
                    ts_usec: frames[*index].ts_usec,
                    data: frames[*index].data.clone(),
                })
                .collect();
            let report: serde_json::Value =
                serde_json::from_str(&collector.ingest_batch(batch).expect("按批 ingest"))
                    .expect("信封为合法 JSON");
            assert_eq!(
                report["batch"]["key_ready"],
                serde_json::json!(true),
                "首帧 ACK 起密钥即就绪"
            );
            emitted.extend(report["events"].as_array().expect("事件数组").iter().cloned());
            last_report = report;
        }
        // 切出帧数与参照一致（`scan_flow` 逐流 ≡ `scan_flows` 全量）。
        assert_eq!(last_report["be21"]["packets"], serde_json::json!(packets.len()));
        assert_eq!(last_report["batch"]["frames_total"], serde_json::json!(5));
        // 事件流不做 msg_type 过滤（与 `run_one` 的「只看目标 msg_type」互补）：5 帧方向皆可定 ⇒ 5 条。
        assert_eq!(emitted.len(), 5);

        // ── 逐条一致：事件流中目标 msg_type 的每一条 ⇄ 参照命中行 ──
        let lineup_events: Vec<&serde_json::Value> = emitted
            .iter()
            .filter(|event| event["msg_type"] == serde_json::json!(protocol_wire::LINEUP_MSG_TYPE))
            .collect();
        assert_eq!(lineup_events.len(), ref_hits.len(), "目标 msg_type 事件数须一致");
        for (event, hit) in lineup_events.iter().zip(ref_hits.iter()) {
            assert_eq!(event["dir"], serde_json::json!(hit.dir));
            assert_eq!(event["op"], serde_json::json!(hit.op));
            assert_eq!(event["t_wall"], serde_json::json!(hit.t_wall), "帧级墙钟逐包反查");
            // proto 区裁剪口径同源：离线 `payload[..proto_len]` ⇄ FFI 归档 `unmodeled_bytes` 逐字节一致。
            let archived = hex_decode(
                event["unmodeled_bytes"]
                    .as_str()
                    .expect("L1 档须留 proto 区原字节"),
            );
            assert_eq!(archived, hit.proto_bytes, "proto 区字节须逐字节一致");
        }

        // ── 白名单：只留最新一帧 `0x1316`，且与参照快照同值（禁累积 / 不构造兜底）──
        let envelope = collector.poll_lineup_whitelist().expect("协议侧白名单");
        assert_eq!(envelope.t_wall_usec, ref_hits[1].t_wall, "最新帧而非首帧");
        assert_eq!(envelope.turn_hint, None, "core 无引擎快照 ⇒ 回合号不可得");
        let reference = protocol_wire::extract_lineup_snapshot(
            &ref_hits[1].proto_bytes,
            Some(protocol_wire::LINEUP_MSG_TYPE),
        );
        assert_eq!(envelope.my_whitelist_json, reference.my_whitelist_json());
        assert_eq!(envelope.enemy_whitelist_json, reference.enemy_whitelist_json());
        assert_eq!(envelope.my_whitelist_json, r#"[["寂灭骨龙",""],["幽影魔",""]]"#);

        // ── 对齐证据与状态：同源原始量 + 长度不符如实降级 ──
        let evidence = collector.poll_misalign_evidence().expect("协议侧原始量");
        assert_eq!(evidence.t_wall_usec, envelope.t_wall_usec);
        assert_eq!(
            evidence.observed_my_pets,
            vec!["寂灭骨龙", "幽影魔"],
            "协议真值名原样（不去重、不排序）"
        );
        let status = collector.degraded_status();
        assert_eq!(status.status, "degraded");
        assert_eq!(status.degraded_reason.as_deref(), Some("decrypt_fail"));

        // `poll_session_events` 独立游标：一次性取全量 5 条后耗尽。
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&collector.poll_session_events())
                .expect("事件数组")
                .as_array()
                .map(Vec::len),
            Some(5)
        );
        assert_eq!(collector.poll_session_events(), "[]", "游标已耗尽");

        // 闭环：白名单可直接注入（空 = 全量匹配的反面），随后复位。
        assert!(set_recognition_whitelist(
            envelope.my_whitelist_json.clone(),
            envelope.enemy_whitelist_json.clone()
        ));
        assert!(set_recognition_whitelist(String::new(), String::new()));
    }

    /// ADR-183 批1 · `0x3bc` 去重判据（Windows `process_starter` 同口径）：
    /// 同名单签名 + 间隔 < 20s = 同局重复推送；否则 = 新局边界（含会话首帧）。
    #[test]
    fn starter_boundary_dedupe_rules() {
        let sig = r#"[["甲",""],["乙",""]]|[["丙",""]]"#;
        let other = r#"[["甲",""],["乙",""]]|[["丁",""]]"#;
        // 会话首帧：无上一帧 ⇒ 新局（不猜「可能是上局的重复」）。
        assert!(!is_duplicate_starter(None, None, sig, 1_000_000));
        // 同签名 + 间隔 5s < 20s ⇒ 同一首发界面的重复推送（打开/刷新/确认）。
        assert!(is_duplicate_starter(
            Some(sig),
            Some(1_000_000),
            sig,
            6_000_000
        ));
        // 同签名但间隔恰 20s ⇒ 新局（同队连打：内容无法区分，只能靠时间）。
        assert!(!is_duplicate_starter(
            Some(sig),
            Some(1_000_000),
            sig,
            1_000_000 + NEW_BATTLE_STARTER_MIN_GAP_US
        ));
        // 签名变化 ⇒ 新局（即使间隔极短：换队/换对手）。
        assert!(!is_duplicate_starter(Some(sig), Some(1_000_000), other, 1_000_001));
        // 时钟回退（跨流乱序）：saturating_sub = 0 < 阈值 ⇒ 判重复（不清真值，误判代价更小）。
        assert!(is_duplicate_starter(
            Some(sig),
            Some(9_000_000),
            sig,
            1_000_000
        ));
    }

    /// ADR-183 批1 · S1：新局边界只清「本局语义态」，不清传输层与结算记录。
    ///
    /// 语义锚点：动作去重键 / live_hp / roster 跨局保留 ⇒ 第二局同技能施放被吞、
    /// 血量显示上一局精灵（用户 2026-10-23「跨局串数据」根因）；而 `frames` /
    /// `processed_offsets` 清空会让增量重放重复产出事件，`settle_records` 则是刚结束
    /// 那一局的形态真值（必须跨局保留）。
    #[test]
    fn new_game_epoch_resets_semantic_state_only() {
        let collector = FfiFlowCollector::new(vec![10, 10, 0, 2], false, false, false)
            .expect("构造采集器");
        let roster_row = RosterEntryRecord {
            side: "my".to_string(),
            slot: 1,
            cluster_id: 1,
            entity_id: 11,
            conf_id: 22,
            form_conf_id: 0,
            name: "水灵".to_string(),
            form: "水灵".to_string(),
            types: vec!["水".to_string()],
            hp: 100,
            hp_max: 120,
            state: 3,
            battled: true,
            player_id: 604988215,
            used_skills: Vec::new(),
        };
        {
            let mut state = collector.inner.lock().expect("锁");
            // 模拟上一局累积的全部语义态
            state.actions.push(ProtocolActionRecord {
                turn: Some(3),
                t_wall_usec: 1,
                direction: "c2s".to_string(),
                msg_type: 0x130b,
                kind: "select".to_string(),
                slot: None,
                actor_cluster: None,
                skill_id: Some(7000010),
                skill_name: Some("火焰喷发".to_string()),
                special: None,
                describe: "火焰喷发".to_string(),
                target_cluster: None,
                damage: None,
                hp_after: None,
                from_cluster: None,
                to_cluster: None,
                target_side: None,
                override_text: None,
            });
            state.action_keys.insert("上一局去重键".to_string());
            state.roster.push(roster_row.clone());
            state.live_hp.insert(1, 55);
            state.live_energy.insert(1, 4);
            state.side_calibration = SideCalibration {
                my_player_id: Some(604988215),
                enemy_player_id: Some(907128850),
                my_cluster_base: 1,
            };
            state.latest_lineup = Some(LatestLineup {
                my_whitelist_json: "[]".to_string(),
                enemy_whitelist_json: "[]".to_string(),
                t_wall_usec: 1,
                turn_hint: None,
                walk_exact: true,
                note: String::new(),
                my_pets: vec!["水灵".to_string()],
                enemy_pets: Vec::new(),
                opponent_nickname: Some("对手甲".to_string()),
                opponent_role_id: Some(907128850),
            });
            state.starter_first_usec = Some(1);
            state.battle_first_usec = Some(2);
            state.settle_usec = Some(3);
            // 传输层（增量重组器/游标/pending）与结算记录（必须保留）
            let transport_key = protocol_wire::FlowKey {
                src: protocol_wire::ipv4_addr([10, 10, 0, 2]),
                dst: protocol_wire::ipv4_addr([1, 2, 3, 4]),
                src_port: 1111,
                dst_port: 2222,
            };
            state.flows_map.insert(
                transport_key,
                protocol_wire::flows::FlowReassembler::new(transport_key),
            );
            state.flow_order.push(transport_key);
            state.flow_index.insert(transport_key, 0);
            state.flow_scan_cursor.insert(transport_key, vec![42]);
            state.flow_bytes.insert(transport_key, 100);
            state.pending_key_packets.push(PreparedPacket {
                flow_index: 0,
                direction: protocol_wire::Direction::C2s,
                packet: protocol_wire::Be21Packet {
                    run_index: 0,
                    stream_offset: 0,
                    cmd: 0,
                    seq: 0,
                    hdr_len: 0,
                    body_len: 0,
                    fixed_header: Vec::new(),
                    header_extra: Vec::new(),
                    body: Vec::new(),
                },
                clock: FixedClock(None),
            });
            state.settle_records.push(SettleRecord {
                t_wall_usec: 3,
                roster: vec![roster_row],
                settle_json: None,
                epoch: 1,
                my_player_id: None,
                init_slots_json: None,
                resonance_json: None,
                creature_json: None,
            });

            state.begin_new_game_epoch();

            assert_eq!(state.game_epoch, 1, "新局边界推进纪元");
            assert!(state.actions.is_empty(), "动作行跨局必须清（去重键残留会吞新局施放）");
            assert!(state.action_keys.is_empty());
            assert!(state.roster.is_empty(), "本局身份层跨局清空");
            assert!(state.skill_pools.is_empty());
            assert!(state.live_hp.is_empty(), "live_hp 按簇 id（每局随机）不得跨局");
            assert!(state.live_energy.is_empty());
            // 账号级身份**跨局保留**（2026-10-24，Windows localStorage `myPlayerId` 同口径）：
            // player_id 是本机账号稳定值，不是本局簇号语义——清掉会让每局重新从零学身份，
            // 后手局在 roster 缺席时必翻侧。敌方 id / 簇段基仍必须清（每局随机/换对手）。
            assert_eq!(
                state.side_calibration.my_player_id,
                Some(604988215),
                "我方 player_id 账号级稳定，跨局保留"
            );
            assert_eq!(
                state.side_calibration.enemy_player_id, None,
                "敌方 player_id 换对手即失效，必须清"
            );
            assert_eq!(
                state.side_calibration.my_cluster_base, 0,
                "簇段基每局随机，必须清"
            );
            assert!(state.latest_lineup.is_none());
            assert_eq!(state.starter_first_usec, None);
            assert_eq!(state.battle_first_usec, None);
            assert_eq!(state.settle_usec, None);
            // 传输层保留：清掉会重复产出历史事件
            assert_eq!(state.flows_map.len(), 1);
            assert_eq!(state.flow_scan_cursor.len(), 1);
            assert_eq!(
                state.flow_scan_cursor[&state.flow_order[0]],
                vec![42],
                "扫描游标不得被新局边界清零（历史字节不得重扫）"
            );
            assert_eq!(state.pending_key_packets.len(), 1);
            // 结算记录保留：属于刚结束的那一局（形态真值）
            assert_eq!(state.settle_records.len(), 1);
        }
    }

    fn mk_protocol_row(
        kind: &str,
        special: Option<&str>,
        skill_id: Option<u64>,
        actor: u64,
        from: Option<u64>,
        to: Option<u64>,
        at: u64,
    ) -> ProtocolActionRecord {
        ProtocolActionRecord {
            turn: None,
            t_wall_usec: at,
            direction: "c2s".to_string(),
            msg_type: protocol_wire::faint::PERFORM_MSG_TYPE,
            kind: kind.to_string(),
            slot: Some(actor),
            actor_cluster: Some(actor),
            skill_id,
            skill_name: None,
            special: special.map(str::to_string),
            describe: kind.to_string(),
            target_cluster: None,
            damage: None,
            hp_after: None,
            from_cluster: from,
            to_cluster: to,
            target_side: None,
            override_text: None,
        }
    }

    /// 回合内拼序（Windows `mergeRoundBuckets` 同口径）：魔法 → 换人 → 特性 →
    /// 技能/伤害 → 阵亡；回合末特性最后。
    #[test]
    fn action_display_order_matches_windows_buckets() {
        let magic = action_display_order(&mk_protocol_row("magic", None, None, 1, None, None, 0));
        let switch =
            action_display_order(&mk_protocol_row("switch", None, None, 1, Some(1), Some(2), 0));
        let trait_row = action_display_order(&mk_protocol_row(
            "cast",
            Some("trait"),
            Some(200_001),
            1,
            None,
            None,
            0,
        ));
        let skill = action_display_order(&mk_protocol_row(
            "cast",
            None,
            Some(7_000_001),
            1,
            None,
            None,
            0,
        ));
        let damage = action_display_order(&mk_protocol_row(
            "damage",
            None,
            Some(7_000_001),
            1,
            None,
            None,
            0,
        ));
        let death = action_display_order(&mk_protocol_row("death", None, None, 1, None, None, 0));
        let forced = action_display_order(&mk_protocol_row(
            "switch",
            Some("forced"),
            None,
            1,
            Some(1),
            Some(2),
            0,
        ));
        let end_of_turn = action_display_order(&mk_protocol_row(
            "cast",
            Some("trait"),
            Some(2_017_153),
            1,
            None,
            None,
            0,
        ));
        assert!(magic < switch, "共鸣魔法在换人前");
        assert!(switch < trait_row, "换人在特性前");
        assert!(trait_row < skill, "特性在技能前");
        assert_eq!(skill, damage, "伤害与技能同桶（保持到达序）");
        assert!(skill < death, "阵亡在普通行之后");
        assert!(death < forced, "阵亡强换显示在阵亡行之后");
        assert_eq!(end_of_turn, 9, "回合末特性排尾");
    }

    /// et=13 抑制窗口径：反向回摆不得抑制协议换人；同向 20s 重复才抑制。
    #[test]
    fn et13_switch_suppression_matches_windows() {
        let collector = FfiFlowCollector::new(vec![10, 0, 0, 2], false, false, false)
            .expect("collector");
        let mut state = collector.inner.lock().unwrap();
        let now = 200_000_000;
        state.last_switch[0] = (Some(2), Some(1), now - 10_000_000);
        assert!(
            !et13_switch_is_duplicate(&state, &[], "my", 1, 2, now),
            "A→B 后 B→A（反向回摆）是真实战术，协议 et=13 不得被 90s 抑制"
        );
        state.last_switch[0] = (Some(1), Some(2), now - 10_000_000);
        assert!(
            et13_switch_is_duplicate(&state, &[], "my", 1, 2, now),
            "同向 20s 重复（A→B 再来一次）应抑制"
        );
        assert!(
            et13_switch_is_duplicate(&state, &[], "my", 1, 1, now),
            "from == to 无意义换人应丢弃"
        );
    }

    /// 观察派生换人：同回合该侧已有技能/特性 ⇒ 规则⑩抑制；反向回摆 90s 抑制。
    #[test]
    fn observer_switch_guards_match_windows() {
        let collector = FfiFlowCollector::new(vec![10, 0, 0, 2], false, false, false)
            .expect("collector");
        let mut state = collector.inner.lock().unwrap();
        let now = 500_000_000;
        assert!(
            observer_switch_allowed(&state, &[], "my", 1, 2, now),
            "无同回合施放/无去重 ⇒ 允许观察派生换人"
        );
        let same_round_cast = mk_protocol_row(
            "cast",
            None,
            Some(7_000_001),
            1,
            None,
            None,
            now - 1_000_000,
        );
        assert!(
            !observer_switch_allowed(&state, &[same_round_cast], "my", 1, 2, now),
            "规则⑩：同回合该侧已有技能/特性 ⇒ 抑制"
        );
        state.last_switch[0] = (Some(2), Some(1), now - 10_000_000);
        assert!(
            !observer_switch_allowed(&state, &[], "my", 1, 2, now),
            "反向回摆 90s 内 ⇒ 来源抖动抑制（观察派生路径）"
        );
    }

    /// 人工修正：显示下标（= finalize 冻结序）与纪元闸；prev 边界失败不丢行。
    #[test]
    fn round_edit_uses_display_index_and_epoch() {
        let collector = FfiFlowCollector::new(vec![10, 0, 0, 2], false, false, false)
            .expect("collector");
        {
            let mut state = collector.inner.lock().unwrap();
            state.game_epoch = 7;
            // ADR-189：已收束桶在 finalize 时排序并保持存储序；测试手工构造时同样先排序。
            let mut rows = vec![
                mk_protocol_row("death", None, None, 1, None, None, 0),
                mk_protocol_row("magic", None, None, 1, None, None, 0),
                mk_protocol_row("cast", Some("trait"), Some(2_017_153), 1, None, None, 0),
            ];
            rows.sort_by_key(action_display_order);
            state.round_history.push(RoundBucketRecord { round: 1, rows });
        }
        assert!(
            collector.protocol_round_edit(7, 1, 0, "set_text".to_string(), Some("改".to_string())),
            "显示第 0 行应是 magic（finalize 冻结序）"
        );
        {
            let state = collector.inner.lock().unwrap();
            let rows = &state.round_history[0].rows;
            let magic = rows.iter().find(|row| row.kind == "magic").expect("magic");
            assert_eq!(magic.override_text.as_deref(), Some("改"));
            let death = rows.iter().find(|row| row.kind == "death").expect("death");
            assert!(death.override_text.is_none(), "不得错改阵亡行");
        }
        assert!(
            !collector.protocol_round_edit(6, 1, 0, "delete".to_string(), None),
            "纪元不符必须拒绝（跨局过期对话框）"
        );
        assert!(
            !collector.protocol_round_edit(7, 1, 0, "prev".to_string(), None),
            "R1 没有上一回合，prev 必须失败并保留行"
        );
        let state = collector.inner.lock().unwrap();
        assert_eq!(state.round_history[0].rows.len(), 3, "失败不得丢行");
    }

    /// 阵亡强换回溯：插入最近含该死者 death 的已冻结回合、阵亡行之后，不落到当前桶。
    #[test]
    fn forced_switch_back_inserts_after_faint_in_frozen_round() {
        let mut death = mk_protocol_row("death", None, None, 2, None, None, 0);
        death.target_cluster = Some(2);
        let first = mk_protocol_row("cast", None, Some(7_000_001), 1, None, None, 0);
        let third = mk_protocol_row("cast", None, Some(7_000_002), 3, None, None, 0);
        let mut history = vec![RoundBucketRecord {
            round: 3,
            rows: vec![first, death, third],
        }];
        let row = mk_protocol_row("switch", Some("forced"), None, 3, Some(2), Some(3), 0);
        assert!(
            insert_forced_switch_into_history(&mut history, 2, &[], row),
            "历史含该死者阵亡行 ⇒ 应回溯插入"
        );
        let rows = &history[0].rows;
        assert_eq!(rows.len(), 4, "不得丢行");
        assert_eq!(rows[0].kind, "cast");
        assert_eq!(rows[1].kind, "death");
        assert_eq!(rows[2].kind, "switch", "换人行紧跟在阵亡行之后");
        assert_eq!(rows[2].turn, Some(3), "归属阵亡回合");
        assert_eq!(rows[3].kind, "cast", "阵亡行之后的其他行不被挤掉");
    }

    /// 跨局修正闭集校验：已知名通过；任意文本/控制字符/超长拒绝。
    #[test]
    fn correction_catalog_validation_rejects_arbitrary_text() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        assert!(is_known_catalog_name("背袭"), "种子库技能名应命中闭集");
        assert!(!is_known_catalog_name("随便乱改"), "任意文本必须拒绝");
        assert!(!is_known_catalog_name("背\n袭"), "控制字符必须拒绝");
        assert!(!is_known_catalog_name(&"长".repeat(33)), "超长必须拒绝");
    }

    /// 跨局修正：闭集保存→落盘→重载→显示生效；record 本体不变（展示隔离）。
    #[test]
    fn skill_name_correction_persists_and_only_changes_display() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        let dir = std::env::temp_dir().join(format!(
            "loy_corrections_{}_{}",
            std::process::id(),
            1
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("protocol_corrections.json");
        let collector = FfiFlowCollector::new(vec![10, 0, 0, 2], false, false, false)
            .expect("collector");
        assert_eq!(
            collector.protocol_load_skill_name_corrections(path.to_string_lossy().into_owned()),
            0
        );
        assert!(
            collector
                .protocol_set_skill_name_correction(7_000_090, "背袭".to_string())
                .expect("已知技能名应通过"),
            "保存应成功"
        );
        let text = std::fs::read_to_string(&path).expect("read corrections");
        let value: serde_json::Value = serde_json::from_str(&text).expect("json");
        assert_eq!(value["skillNames"]["7000090"], "背袭");
        assert!(
            dir.join("protocol_corrections_audit.jsonl").exists(),
            "审计行应落盘"
        );

        let mut row = mk_protocol_row("cast", None, Some(7_000_090), 1, None, None, 0);
        row.describe = "错名".to_string();
        let json = {
            let state = collector.inner.lock().unwrap();
            action_row_json(&row, &state)
        };
        assert_eq!(json["describe"], "背袭", "显示投影应用跨局修正");
        assert_eq!(row.describe, "错名", "record 本体不变（不写协议真值）");

        assert!(
            collector
                .protocol_set_skill_name_correction(7_000_090, "随便乱改".to_string())
                .is_err(),
            "任意文本必须拒绝"
        );
        // ADR-211 分级闸（取代 ADR-189 双闭集）：**未收录 id 允许自定义名**
        // ——这是未收录技能的唯一修复路径，仅本机显示。此处曾断言 is_err()，属过期口径。
        assert!(
            collector
                .protocol_set_skill_name_correction(999_999_999, "背袭".to_string())
                .is_ok(),
            "未收录 id 应允许自定义名（ADR-211）"
        );

        assert!(collector.protocol_clear_skill_name_correction(7_000_090));
        assert_eq!(
            collector.protocol_load_skill_name_corrections(path.to_string_lossy().into_owned()),
            1,
            "只清已知 id 时，未收录 id 的条目应仍在（ADR-211 未收录 id 也持久化）"
        );
        assert!(collector.protocol_clear_skill_name_correction(999_999_999));
        assert_eq!(
            collector.protocol_load_skill_name_corrections(path.to_string_lossy().into_owned()),
            0,
            "全部清除后重载应为空"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 加载时逐条复核（**ADR-211 分级闸**，取代 ADR-189 的「id 已知 + 名字在图鉴」双闭集）：
    /// - 已知 id ⇒ 名字仍须是图鉴里的技能名（防脏名）；
    /// - **未收录 id ⇒ 允许自定义名**（未收录技能的唯一修复路径，仅本机显示）；
    /// - 空白 / 控制字符 / 零宽字符 ⇒ 丢弃。
    ///
    /// 2026-11-10 修正：本测试原断言「只保留 1 条」是 ADR-189 口径，
    /// ADR-211 落地后行为按设计改变（未收录 id 放行），断言未同步 ⇒ 过期。
    #[test]
    fn correction_load_applies_adr211_tiered_gate() {
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        let dir = std::env::temp_dir().join(format!(
            "loy_corrections_{}_{}",
            std::process::id(),
            2
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("protocol_corrections.json");
        std::fs::write(
            &path,
            r#"{"version":1,"skillNames":{
                "7000090":"背袭",
                "7000320":"随便乱改",
                "999999999":"随便乱改",
                "999999998":"   "
            }}"#,
        )
        .expect("write fixture");
        let collector = FfiFlowCollector::new(vec![10, 0, 0, 2], false, false, false)
            .expect("collector");
        assert_eq!(
            collector.protocol_load_skill_name_corrections(path.to_string_lossy().into_owned()),
            2,
            "已知 id+真名 保留；已知 id+脏名 丢弃；未收录 id 放行；空白丢弃"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 晚到批的回合拆分窗口：只有跨 ≥3s 才在下一动作前 poll；无墙钟不猜。
    #[test]
    fn round_window_gap_uses_three_second_tick() {
        assert!(!round_window_gap_reached(Some(1_000_000), Some(3_999_999)));
        assert!(round_window_gap_reached(Some(1_000_000), Some(4_000_000)));
        assert!(!round_window_gap_reached(None, Some(4_000_000)));
        assert!(!round_window_gap_reached(Some(1_000_000), None));
    }

    /// 双栈方向锚：IPv4 / IPv6 任一命中即可定侧（TUN 源地址 = VPN 接口地址）。
    #[test]
    fn direction_of_supports_dual_stack_anchors() {
        let v4 = protocol_wire::ipv4_addr([10, 10, 0, 2]);
        let v6 = protocol_wire::ipv6_addr([
            0xfd, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2,
        ]);
        let global6 = protocol_wire::ipv6_addr([
            0x24, 0x08, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
        ]);
        let c2s6 = protocol_wire::FlowKey {
            src: v6,
            dst: global6,
            src_port: 1000,
            dst_port: 2000,
        };
        assert_eq!(
            direction_of(&c2s6, v4, Some(v6)),
            protocol_wire::Direction::C2s
        );
        let s2c6 = c2s6.reverse();
        assert_eq!(
            direction_of(&s2c6, v4, Some(v6)),
            protocol_wire::Direction::S2c
        );
        let unrelated = protocol_wire::FlowKey {
            src: protocol_wire::ipv4_addr([1, 2, 3, 4]),
            dst: protocol_wire::ipv4_addr([5, 6, 7, 8]),
            src_port: 1,
            dst_port: 2,
        };
        assert_eq!(
            direction_of(&unrelated, v4, Some(v6)),
            protocol_wire::Direction::Unknown
        );
        let c2s4 = protocol_wire::FlowKey {
            src: v4,
            dst: protocol_wire::ipv4_addr([1, 2, 3, 4]),
            src_port: 1,
            dst_port: 2,
        };
        assert_eq!(
            direction_of(&c2s4, v4, Some(v6)),
            protocol_wire::Direction::C2s
        );
    }

    /// ADR-244 D2（Android 批）：补位候选的**诚实降级契约**。
    ///
    /// 真实候选估值依赖「阵亡 + 替补」的完整局面（与 wasm 同一算法），单测只锁两端：
    /// ①无会话 ⇒ `None`；②有会话但无待补位 ⇒ `available=false` + reason（UI 据此不显示面板）。
    #[test]
    fn switch_options_degrades_honestly_without_pending_switch() {
        let _session_guard = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        battle_end();
        assert!(battle_session::switch_options().is_none(), "无会话必须返回 None");

        let snap = r#"{
            "my": {"pets": [{
                "name": "甲", "types": ["light"], "hp": 100,
                "attack": 100, "magic_attack": 100,
                "defense": 100, "magic_defense": 100, "speed": 100,
                "skills": [{"name": "撞击", "power": 50, "type": "normal", "category": "physical", "priority": 0, "energy_cost": 3}]
            }]},
            "enemy": {"pets": [{
                "name": "乙", "types": ["water"], "hp": 100,
                "attack": 100, "magic_attack": 100,
                "defense": 100, "magic_defense": 100, "speed": 90,
                "skills": [{"name": "水枪", "power": 50, "type": "water", "category": "magical", "priority": 0, "energy_cost": 3}]
            }]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");
        let raw = battle_session::switch_options().expect("有会话时返回 JSON");
        let v: serde_json::Value = serde_json::from_str(&raw).expect("合法 JSON");
        assert_eq!(v["available"], false);
        assert_eq!(v["reason"], "no-pending-switch");
        battle_end();
    }

    /// 构造一只最小 creature（只填本批关心的字段）。
    fn mk_creature(conf_id: u64, carried: Vec<u64>) -> protocol_wire::BattleCreature {
        protocol_wire::BattleCreature {
            entity_id: 7,
            form_conf: 0,
            conf_id: Some(conf_id),
            name: "昵称".to_string(),
            level: None,
            types: Vec::new(),
            stats: None,
            dynamic_skills: Vec::new(),
            charging_skill_id: None,
            on_field: true,
            pos: Some(1),
            is_entered: true,
            is_entered_known: true,
            enter_index: None,
            // ADR-338 新增 state.f91 当前有效等级；本夹具不关心，None = 帧内无。
            live_level: None,
            // RM-ARCH-007 新增 state.f1 簇号（buff 账本连接键）；夹具不关心。
            cluster_id: None,
            nature: None,
            // 2026-12-14：f56/f57 性格覆盖字段；本夹具不关心，None = 帧内无。
            nature_pos_attr: None,
            nature_neg_attr: None,
            seed: None,
            has_ability: false,
            ability_raw: None,
            has_skill: !carried.is_empty(),
            // ADR-313 新增逐只血脉字段；本夹具不关心，None = 帧内无。
            blood_id: None,
            blood_element: None,
            // c2287aa5b 新增字段（协议直读六维）；本夹具不关心，空 = 帧内无。
            battle_attr: Vec::new(),
            // 2026-11-10：`BattleCreature` 新增 skill_pool_ids（0x1316 f23 全量习得面）；
            // 本夹具只验证携带面透传，池子留空。
            skill_pool_ids: Vec::new(),
            carried_skill_ids: carried,
        }
    }

    /// ADR-255 D1/D2：携带技能按只透传；图鉴链未命中时用协议静态形态表兜底取名。
    #[test]
    fn creature_slot_carries_per_pet_skills_and_falls_back_to_conf_names() {
        let slot = creature_slot(&mk_creature(5_020, vec![70_000_001, 70_000_002]), 0);
        assert_eq!(
            slot.carried_skill_ids,
            vec![70_000_001, 70_000_002],
            "技能面必须按「这一只」透传，不得被槽位池覆盖"
        );
        // 5020 = 爵士鹿首领化形态（d9cc02c26 台账实证）——不在 form_conf_seed 里，
        // 必须由 575 条静态表兜底出名字（图鉴库在单测里未初始化 ⇒ 走兜底支）。
        assert_eq!(slot.pet_name.as_deref(), Some("波普鹿"));

        let empty = creature_slot(&mk_creature(5_020, Vec::new()), 0);
        assert!(empty.carried_skill_ids.is_empty(), "无 f12 ⇒ 空，消费端回落簇面");
    }

    /// ADR-255 D5：轮转退场换人弱判据——桶空 + 上回合末为技能 + 6s 内 ⇒ 回填上一回合。
    #[test]
    fn rotation_switch_backfills_previous_round_when_weak_criteria_hold() {
        let mut history = vec![RoundBucketRecord {
            round: 4,
            rows: vec![mk_protocol_row("cast", None, Some(7_000_001), 1, None, None, 1_000_000)],
        }];
        // 无换下者（from=None）：来自出战位派生通道的轮转换人。
        let switch = mk_protocol_row("switch", None, None, 1, None, Some(2), 2_000_000);
        assert!(
            backfill_rotation_switch(&mut history, true, &switch),
            "弱判据应命中"
        );
        let rows = &history[0].rows;
        assert_eq!(rows.len(), 2, "不得丢行");
        assert_eq!(rows[1].kind, "switch", "叙事序：技能 → 换人");
        assert_eq!(rows[1].turn, Some(4), "归属上一收束回合");
    }

    #[test]
    fn rotation_switch_does_not_backfill_outside_weak_criteria() {
        let tail_cast = || RoundBucketRecord {
            round: 4,
            rows: vec![mk_protocol_row("cast", None, Some(7_000_001), 1, None, None, 1_000_000)],
        };

        // ① 当前桶已有行 ⇒ 不是「本回合第一条」，按默认路径。
        assert!(
            !backfill_rotation_switch(
                &mut [tail_cast()],
                false,
                &mk_protocol_row("switch", None, None, 1, None, Some(2), 2_000_000)
            ),
            "本回合桶非空 ⇒ 不回溯"
        );

        // ② 有换下者 ⇒ 属 et=13 主动换人或阵亡锚，走各自既有通道。
        assert!(
            !backfill_rotation_switch(
                &mut [tail_cast()],
                true,
                &mk_protocol_row("switch", None, None, 1, Some(1), Some(2), 2_000_000)
            ),
            "带换下者 ⇒ 不适用弱判据"
        );

        // ③ 墙钟不再参与判定（2026-11-04 用户口径：删除 6s 硬编码窗口）。
        //    只要结构条件成立（上一收束回合尾是施放/共鸣 + 当前桶为空 + 无换下者），
        //    8s 之后到达的换人同样回填——归属由协议顺序决定，不由墙钟猜。
        assert!(
            backfill_rotation_switch(
                &mut [tail_cast()],
                true,
                &mk_protocol_row("switch", None, None, 1, None, Some(2), 8_000_000)
            ),
            "超新鲜度窗 ⇒ 不回填"
        );

        // ④ 上回合末不是技能/魔法 ⇒ 不回填。
        let mut select_tail = vec![RoundBucketRecord {
            round: 4,
            rows: vec![mk_protocol_row("select", None, None, 1, None, None, 1_000_000)],
        }];
        assert!(
            !backfill_rotation_switch(
                &mut select_tail,
                true,
                &mk_protocol_row("switch", None, None, 1, None, Some(2), 2_000_000)
            ),
            "上回合末非技能 ⇒ 不回填"
        );

        // ⑤ 无已收束回合 ⇒ 不回溯（首回合无锚，不猜）。
        let mut no_history: Vec<RoundBucketRecord> = Vec::new();
        assert!(
            !backfill_rotation_switch(
                &mut no_history,
                true,
                &mk_protocol_row("switch", None, None, 1, None, Some(2), 2_000_000)
            ),
            "无历史回合 ⇒ 不回溯"
        );
    }

    // ══════════════════════════════════════════════
    //  ADR-306：通道健康（W1）与失同步守卫（W2）接线级验证
    // ══════════════════════════════════════════════

    /// **W1**：`ingest_batch` 必须把帧数喂给通道健康（判定不再散落在平台层）。
    #[test]
    fn capture_health_counts_ingested_frames() {
        let collector =
            FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false).expect("构造采集器");
        let mut ack_extra = vec![0x00, 0x00];
        ack_extra.extend_from_slice(b"LoyShowdownKey42");
        let ack = be21_frame(0x1002, 1, &ack_extra, &[]);
        let pkt = ipv4_tcp(SERVER_IP, VPC_LOCAL_IP, 40_000, 12_345, 1_000, &ack);
        collector
            .ingest_batch(vec![FfiWireFrame { ts_usec: 1_000_000, data: pkt }])
            .expect("ingest");
        let health: serde_json::Value =
            serde_json::from_str(&collector.capture_health_json()).expect("健康快照为 JSON");
        assert_eq!(health["started"], serde_json::json!(true));
        assert_eq!(health["totalFrames"], serde_json::json!(1));
        // 无场景提示（平台没喂）⇒ 不判死：诚实降级只在场景成立时触发。
        assert_eq!(health["state"], serde_json::json!("healthy"));
        assert_eq!(health["sceneBattle"], serde_json::json!(false));
    }

    /// **W1**：场景提示喂送/撤销——离开对局界面立即退出判定（不等 60s 过期）。
    #[test]
    fn capture_health_scene_toggle_clears_judgement() {
        let collector =
            FfiFlowCollector::new(VPC_LOCAL_IP.to_vec(), false, false, false).expect("构造采集器");
        collector.capture_health_scene(true);
        let health: serde_json::Value =
            serde_json::from_str(&collector.capture_health_json()).expect("JSON");
        assert_eq!(health["sceneBattle"], serde_json::json!(true));
        collector.capture_health_scene(false);
        let health: serde_json::Value =
            serde_json::from_str(&collector.capture_health_json()).expect("JSON");
        assert_eq!(health["sceneBattle"], serde_json::json!(false));
        assert_eq!(health["state"], serde_json::json!("healthy"));
    }

    /// **W2**：无引擎会话 ⇒ 不对账（不构造空结论）、不门禁（无建议可发）。
    #[test]
    fn desync_guard_is_inert_without_engine_session() {
        let _serial = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *battle_session::session_lock() = None;
        desync_reset();
        assert!(session_advice().is_none(), "无会话 = 无建议");
        let snap: serde_json::Value =
            serde_json::from_str(&session_desync_json()).expect("守卫快照为 JSON");
        assert_eq!(snap["degraded"], serde_json::json!(false));
        assert_eq!(session_desync_observe(3), "{}", "无引擎会话 ⇒ 不构造对账结论");
        assert!(session_advice().is_none(), "未降级 ⇒ 不门禁");
    }

    /// **W2**：失同步守卫降级 ⇒ `session_advice` 返回显式门禁对象（禁止静默 null）。
    #[test]
    fn desync_guard_gate_surfaces_explicit_object() {
        let _serial = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *battle_session::session_lock() = None;
        desync_reset();
        {
            let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
            for round in [20u32, 21, 22] {
                let _ = g.observe(11, round as i64, now_usec());
            }
            assert!(g.is_degraded(), "连续自愈耗尽 ⇒ 降级");
        }
        let gate: serde_json::Value =
            serde_json::from_str(&session_advice().expect("降级态必须给出门禁对象"))
                .expect("门禁为 JSON");
        // 与 ADR-263 技能面停发同一结构：state=unavailable + 机读 reason。
        assert_eq!(gate["state"], serde_json::json!("unavailable"));
        assert_eq!(gate["reason"], serde_json::json!("engine_desync"));
        assert_eq!(gate["engineTurn"], serde_json::json!(11));
        assert_eq!(gate["protocolRound"], serde_json::json!(22));
        desync_reset();
        assert!(session_advice().is_none());
    }

    /// ADR-459 D4：FFI `battle_start` 必须复位失同步守卫（与 wasm 对齐；降级不跨局）。
    /// 旧实现只在 `begin_new_game_epoch` 复位 ⇒ 本地对战/训练局会带着上一局的降级态。
    #[test]
    fn adr459_battle_start_resets_desync_guard() {
        let _serial = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *battle_session::session_lock() = None;
        desync_reset();
        {
            let mut g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
            for round in [20u32, 21, 22] {
                let _ = g.observe(11, round as i64, now_usec());
            }
            assert!(g.is_degraded(), "前置：守卫已进入降级");
        }
        let snap = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "types": ["light"], "hp": 150,
                "skills": [{"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5}]
            }]},
            "enemy": {"pets": [{
                "name": "水灵B", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");
        {
            let g = desync_guard().lock().unwrap_or_else(|e| e.into_inner());
            assert!(!g.is_degraded(), "新局 battle_start 后守卫必须为初始态");
            assert!(g.last().is_none(), "reset 应清空最近结论");
        }
        let _ = battle_end();
    }

    /// ADR-404：Android（ffi）信念通道与 wasm 共用同一份正向模型（`battle_core::belief_observation`）。
    ///
    /// 实机向量（2026-11-24 敌方音速犬）：应对版「应对！闪燃」= 4 倍威力。旧 ffi 自带一份
    /// 简化装配（DBT-PROTO-079）且只认瞬时相位 ⇒ 事后观测按基础威力给区间 ⇒ 必判矛盾。
    /// 本测试锁住两件事：① ffi 入口确实走到共享模型（应对通道生效）；② 矛盾原因带自解释
    /// 文案（Android 日志可对账）。
    #[test]
    fn belief_counter_channel_reaches_shared_model_via_ffi() {
        let _serial = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = battle_session::end();
        *battle_session::session_lock() = None;
        battle_session::start(
            r#"{
                "my": {"pets": [{
                    "name": "我方靶", "types": ["grass"], "hp": 350,
                    "attack": 160, "magic_attack": 140, "defense": 130, "magic_defense": 120, "speed": 180,
                    "skills": [{"name": "光刃", "power": 110, "type": "light", "category": "physical", "energy_cost": 5}]
                }]},
                "enemy": {"pets": [{
                    "name": "敌手", "types": ["fire"], "hp": 300,
                    "attack": 150, "magic_attack": 100,
                    "defense": 100, "magic_defense": 100, "speed": 100,
                    "base_stats": {"hp": 100, "attack": 120, "magic_attack": 100, "defense": 100, "magic_defense": 100, "speed": 100},
                    "skills": [{"name": "闪燃", "power": 40, "type": "fire", "category": "physical", "energy_cost": 1}]
                }]}
            }"#,
            "Free",
        )
        .expect("开局成功");

        // 观测 1 点 = 必然低于模型下沿 ⇒ 逼出「模型可达区间」自解释文案。
        let range_of = |skill: &str, counter: Option<bool>| -> ((i32, i32), String) {
            let mut ev = serde_json::json!({
                "type": "damage", "side": 1, "pet_slot": 0, "direction": "attacker",
                "skill_name": skill, "observed_damage": 1,
            });
            if let Some(c) = counter {
                ev["counter_success"] = serde_json::Value::Bool(c);
            }
            let receipt: serde_json::Value =
                serde_json::from_str(&battle_session::observe_enemy_event(&ev.to_string()))
                    .expect("回执为 JSON");
            assert_eq!(receipt["status"], serde_json::json!("contradiction"), "{receipt}");
            let reason = receipt["reason"].as_str().unwrap_or_default().to_string();
            let (_, tail) = reason.split_once("模型可达 ").expect("矛盾原因必须带模型区间");
            let (lo, rest) = tail.split_once('~').expect("区间下沿");
            let hi: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            ((lo.parse().unwrap(), hi.parse().unwrap()), reason)
        };

        let (plain, plain_reason) = range_of("闪燃", None);
        assert!(!plain_reason.contains("应对成功"), "基础施放不带应对标记：{plain_reason}");
        assert!(plain_reason.contains("正向模型无候选"), "{plain_reason}");

        // ① 协议原名带「应对！」前缀（Android 喂入器直送原始名）。
        let (by_name, name_reason) = range_of("应对！闪燃", None);
        assert!(name_reason.contains("｜应对成功"), "应对版观测必须标注：{name_reason}");
        // ② 显式标记（调用方已归一掉前缀时）等价。
        let (by_flag, _) = range_of("闪燃", Some(true));
        assert_eq!(by_flag, by_name, "显式标记与名字前缀等价");
        for (p, c) in [(plain.0, by_name.0), (plain.1, by_name.1)] {
            assert!((c - 4 * p).abs() <= 2, "应对区间应为 4 倍：{plain:?} vs {by_name:?}");
        }

        let _ = battle_session::end();
        *battle_session::session_lock() = None;
    }

    /// ADR-487：FFI 从种子库构建并安装信念世界合法域（`pet_forms` + `skills` + 学习面），
    /// 规则推导值（初始能量/上限/生命%）经引擎 `TraitRegistry` 单点求得。
    #[test]
    fn belief_domain_from_db_builds_and_installs() {
        let _guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        init_tmp_db();
        // ADR-487 审计锚：init_database 必须缓存种子库文件内容哈希（FNV-1a64 hex）。
        let seed_hash = seed_db_hash().expect("init_tmp_db 后应有种子库哈希");
        assert_eq!(seed_hash.len(), 16, "seed_db_hash={seed_hash}");
        assert!(
            seed_hash.chars().all(|c| c.is_ascii_hexdigit()),
            "种子库哈希必须十六进制: {seed_hash}"
        );
        // 跨重启稳定（M1 回归）：同一已迁移库再次 init_database（迁移幂等/WAL 已存在、
        // 文件字节与首次不同）必须得到同一逻辑内容锚，不得在二次启动翻转。
        let dst = std::env::temp_dir()
            .join("loy_ffi_test")
            .join("seed_rust_test.db");
        init_database(dst.to_string_lossy().into_owned());
        assert_eq!(
            seed_db_hash().as_deref(),
            Some(seed_hash.as_str()),
            "同一库二次启动 db_hash 必须稳定（文件字节/WAL/迁移列不得影响逻辑内容锚）"
        );
        let generation =
            install_belief_world_domain_from_db("ffi-test-db".to_string()).expect("域构建成功");
        assert!(generation > 0);
        let domain = battle_ai::perception::belief::BeliefDomainStore::global()
            .snapshot()
            .expect("域已安装");
        assert!(domain.forms.len() >= 500, "forms={}", domain.forms.len());
        assert!(domain.skills.len() >= 500, "skills={}", domain.skills.len());
        assert_eq!(domain.version, "ffi-test-db");
        assert!(domain.by_species.contains_key("迪莫"), "主形态索引含迪莫");
        let form = domain
            .forms
            .get(domain.by_species.get("迪莫").unwrap())
            .expect("迪莫形态在域内");
        assert!(!form.learnable_skills.is_empty(), "学习面非空");
        let registry = battle_core::abilities::TraitRegistry::default_registry();
        assert_eq!(form.initial_energy, registry.initial_energy_for(form.trait_name.as_deref()));
        assert_eq!(form.energy_cap, registry.energy_cap_for(form.trait_name.as_deref()));
        // 首领形态不进入基础物种域（与 self-play/Web 同口径）。
        assert!(
            domain.forms.values().all(|f| !f.form_uid.is_empty()),
            "形态 uid 非空"
        );
        battle_ai::perception::belief::BeliefDomainStore::global().clear();
    }

    /// ADR-487 审计锚 / DBT-AI-003 ② / DBT-AI-004 ④（FFI 端到端）：
    /// ① LLM 上下文信念快照 identity 携带 revision + engine_rev/rules_hash/db_hash；
    /// ② 同纪元 hp 真值改写 ⇒ revision+1（提示词渲染同值）；
    /// ③ advice 的 belief 进度块透出同源 decision_revision + anchors。
    #[test]
    fn advisor_context_and_advice_expose_revision_and_anchors() {
        // 串行 DB 锁：固定 `SEED_DB_HASH`（并行 DB 测试会重新 init_database 改写它）。
        let _db_guard = DB_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _serial = SESSION_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = set_advisor_belief_config(r#"{"enabled":false}"#.to_string());
                battle_ai::perception::belief::BeliefDomainStore::global().clear();
                let _ = battle_session::end();
            }
        }
        let _ = battle_session::end();
        let _ = set_advisor_belief_config(r#"{"enabled":false}"#.to_string());
        battle_ai::perception::belief::BeliefDomainStore::global().clear();
        let _guard = Guard;
        let skill = |name: &str, power: i32, category: &str, energy_cost: i32| {
            serde_json::json!({
                "id": name, "name": name, "power": power, "type": "normal",
                "category": category, "priority": 0, "energy_cost": energy_cost,
                "max_hits": null, "has_additional_effects": false, "transmission": 0,
                "has_burst": false, "counter_type": "none", "is_combo": false,
                "is_interrupt": false, "is_charge_skill": false, "is_swift": false,
                "is_common": false, "qiao_bian_scope": null, "self_cooldown": 0
            })
        };
        let domain_json = serde_json::json!({
            "schema": "belief_domain/v1",
            "version": "ffi-anchor-test-v1",
            "forms": [
                {"form_uid":"uid-dimo-ffi","species":"迪莫A","base_stats":[60,60,60,60,60,60],"types":["light"],"trait_name":null,"learnable_skills":["光之冲击","聚能"]},
                {"form_uid":"uid-shuiling-ffi","species":"水灵C","base_stats":[60,60,60,60,60,60],"types":["water"],"trait_name":null,"learnable_skills":["水炮"]}
            ],
            "skills": [
                skill("光之冲击", 90, "magical", 5),
                skill("聚能", 0, "status", 0),
                skill("水炮", 110, "magical", 7)
            ]
        })
        .to_string();
        assert!(install_belief_world_domain(domain_json).is_some(), "域安装成功");
        assert!(
            set_advisor_belief_config(r#"{"enabled":true,"k":3}"#.to_string()).is_some(),
            "配置成功"
        );
        let snap = r#"{
            "my": {"pets": [{
                "name": "迪莫A", "form_uid": "uid-dimo-ffi", "types": ["light"], "hp": 150,
                "skills": [
                    {"name": "光之冲击", "power": 90, "type": "light", "category": "magical", "energy_cost": 5},
                    {"name": "聚能", "power": 0, "type": "normal", "category": "status", "energy_cost": 0}
                ]
            }]},
            "enemy": {"pets": [{
                "name": "水灵C", "form_uid": "uid-shuiling-ffi", "types": ["water"], "hp": 160,
                "skills": [{"name": "水炮", "power": 110, "type": "water", "category": "magical", "energy_cost": 7}]
            }]}
        }"#;
        battle_start(snap.to_string(), "Free".to_string()).expect("开局成功");

        let input = r#"{"enemy_config_source":"seed_default","mode":"explain"}"#;
        let context = || -> serde_json::Value {
            serde_json::from_str(&advisor_context(input.to_string()).expect("上下文可组装"))
                .expect("上下文 JSON")
        };
        let rules_hash = battle_core::rules_hash::rules_hash();
        let engine_rev = advisor_engine_rev();
        // 并行/前序测试可能已 init_database ⇒ 宿主种子库哈希优先于域版本回退（钉死口径）。
        let expected_db_hash =
            crate::seed_db_hash().unwrap_or_else(|| "ffi-anchor-test-v1".to_string());
        let doc0 = context();
        let id0 = &doc0["blocks"]["belief"]["identity"];
        assert_eq!(id0["revision"], 0, "初始纪元修订 0: {id0}");
        assert_eq!(id0["engine_rev"], engine_rev);
        assert_eq!(id0["rules_hash"], rules_hash);
        assert_eq!(id0["db_hash"], expected_db_hash.as_str());
        assert_eq!(
            doc0["blocks"]["belief"]["degradations"]
                .as_array()
                .map(|a| a.iter().any(|d| d.as_str().unwrap_or("").starts_with("anchors:"))),
            Some(false),
            "锚齐全不得报 anchors 缺失: {}",
            doc0["blocks"]["belief"]["degradations"]
        );

        // 同纪元 hp 真值改写（slot 1 行 hp 120；turn/active 不变）⇒ revision 1。
        assert!(
            battle_apply_protocol_live(
                r#"{"myIndex":0,"sides":{"my":[{"slot":1,"hp":120}]}}"#.to_string()
            )
            .is_some(),
            "协议注入成功"
        );
        let doc1 = context();
        let id1 = &doc1["blocks"]["belief"]["identity"];
        assert_eq!(id1["revision"], 1, "同纪元 hp 改写 = 修订 1: {id1}");
        assert_eq!(id1["rules_hash"], rules_hash);
        assert_eq!(id1["db_hash"], expected_db_hash.as_str());
        assert!(
            doc1["user_prompt"]
                .as_str()
                .unwrap_or("")
                .contains("revision=1"),
            "提示词应渲染 revision=1"
        );

        // advice（同步分析）的 belief 进度块透出同源 revision + anchors。
        let advice_json = session_advice().expect("会话中应能生成军师建议");
        let advice: serde_json::Value =
            serde_json::from_str(&advice_json).expect("建议 JSON");
        let belief = &advice["belief"];
        assert!(
            belief.is_object(),
            "belief 配置开启时 advice 应透出 belief 块: {advice}"
        );
        assert_eq!(belief["decision_revision"], 1, "advice belief 块透出修订号");
        assert_eq!(belief["anchors"]["engine_rev"], engine_rev);
        assert_eq!(belief["anchors"]["rules_hash"], rules_hash);
        assert_eq!(belief["anchors"]["db_hash"], expected_db_hash.as_str());
        let _ = battle_end();
    }
}
