//! `0x3bc`（starter_screen / ZonePlayerPkInfoNotify）首发界面数据推送 → 我方阵容抽取
//! （「开局前阵容真值」链的协议侧来源；缺口台账 L-6 定论落地）。
//!
//! 语义锚点（2026-09-21 定论分析，五局时序 + g1 字节级走查，候选表 `s2c_03bc` all3）：
//! - 五局时序全一致：`0x3bc` 恒在 `0x1316`（确认首发）之前成簇出现——首帧 = 首发界面
//!   **打开时刻**（早于确认 ~29s，即早于用户点悬浮球的典型时刻），末帧与 0x1316 同秒；
//! - 字段路径（g1 六块逐一验证）：`f1 → f7(重复 ×6) → f2 → f3`（bytes/UTF-8）= 我方 6 只
//!   **精灵名**，与 0x1316 我方名单精确交集；
//! - f29×6 / f2 玩家块语义未定（敌侧归因待大师以上带钥样本）——本模块**不取**（L1-019 不猜）。
//!
//! 交付口径 = **原始观测量**：我方精灵名列表，供 E-20 白名单注入在**首发识别阶段**预筛候选
//! （此前首发识别永远吃不到协议白名单——0x1316 时序在确认之后，L-6）。`form_name` 恒留空
//! （与 0x1316 同口径：白名单 form 空 = 放行该精灵全部形态，不丢召回）。
//!
//! 纪律（与 `lineup` 同款）：只认已实测锚点；**不猜不兜底**——名字空串 / 非 UTF-8 / 含控制
//! 字符一律丢弃并计数（`note`）；复用 `wire_walk::walk_proto` 唯一走查实现与 lineup 的
//! 取名/JSON 助手（L2-011）；生产路径零 `unwrap`。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层零平台依赖）、L1-016 / L2-011（唯一走查实现 + 助手复用）、
//! L1-019（不猜 / 不静默）、L2-015（零 panic、零新增依赖）。

use crate::lineup::{children, printable_name, whitelist_json};
use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x3bc`（十进制 956，s2c）——首发界面数据推送（ZonePlayerPkInfoNotify）的 `msg_type`。
pub const STARTER_MSG_TYPE: u16 = 0x03bc;

/// 顶层根块字段号（`f1`，length-delimited，全载荷主体）。
const STARTER_FIELD_ROOT: u32 = 1;
/// 我方精灵块字段号（`f1.f7`，length-delimited，重复 ×6）。
const STARTER_FIELD_MEMBER: u32 = 7;
/// 精灵块内 pet 子块字段号（`f7.f2`，length-delimited）。
const STARTER_FIELD_PET: u32 = 2;
/// pet 子块内精灵名字段号（`f7.f2.f3`，bytes/UTF-8；六块逐一实测一致）。
const STARTER_FIELD_NAME: u32 = 3;
/// pet 子块内**形态级 conf**（`f7.f2.f2`，varint；= `0x1316` `BattleInsidePetInfo.f21 conf_id`
/// 同空间，ADR-454 P0 槽序交叉审计用）。
const STARTER_FIELD_FORM_CONF: u32 = 2;
/// pet 子块内**图鉴 conf id**（`f7.f2.f15`，varint）。
///
/// **2026-11-08 实机定案（随机精灵首发不可见问题根因）**：随机位成员块的 `f3` 名字
/// **长度为 0**（`f2.f2 = 20000000` 随机位占位），但 `f15` 恒带图鉴 conf id。
/// 同一局交叉核对：首发帧 6 块 `(entity, f15)` = `(5,3004) (2197815515,3735)
/// (2197815417,3451) (2197815474,3080) (2197815432,3420) (2197815418,3210)`，
/// 与结算帧 `0x132c` 的 `(f4 entity, f12 conf)` 六行**逐一相等** ⇒ `f15` 就是
/// 「图鉴映射名字的唯一键」。旧实现只读 `f3`，名字为空即整块丢弃 ⇒ 首发面板只剩 1 只
/// （用户实机报障「随机精灵一个都识别不到」的真因；不是协议没给）。
const STARTER_FIELD_CONF: u32 = 15;
/// 敌方精灵块字段号（`f1.f29`，length-delimited）。
/// **V22（2026-09-23 真实帧定案）**：语料只见"16 个中文名"未定位；落盘真实帧走查确认
/// `f1.f29.f29` 重复恰 6 次 = **敌方 6 只名单**（实测：帅帅魔偶/布灵布灵/泥吼牙/
/// 画间沉铁兽/爆焰喷喷 + 一只同名）——开局即可得双方 12 只（0x1316 敌方仅 1 只、
/// 0x132c 要到对局后段，本字段是**开局敌方名单的唯一来源**）。
const STARTER_FIELD_ENEMY_ROOT: u32 = 29;
/// 敌方精灵名字段号（`f1.f29.f29`，bytes/UTF-8，重复 ×6）。
const STARTER_FIELD_ENEMY_NAME: u32 = 29;
/// 敌方精灵块内**图鉴 conf id**（`f1.f29.f12`，varint）。
///
/// **2026-12-02 实机帧定案**：敌块 6 个，名字 `f29` 可能为空（隐藏槽）或是玩家昵称；
/// `f12` 恒是该槽图鉴 conf（3350/3547/3004/3005/3798/3168 → 红绒十字/帕帕斯卡/迪莫/
/// 水灵/冥古龙/阿布）。旧实现只读 f29 ⇒ 空名块丢弃、昵称无法映射形态（面板 3/6）。
const STARTER_FIELD_ENEMY_CONF: u32 = 12;
/// 敌方段位星（`f1.f21`；2026-11-10 alt 实帧 119/15；与同局 `0x132c` 敌方 f5 连续）。
const STARTER_FIELD_ENEMY_RANK_STAR: u32 = 21;
/// 敌方全服名次（`f1.f28`；低段 0，大师段非零）。
const STARTER_FIELD_ENEMY_RANK_ORDER: u32 = 28;
/// 玩家资料块字段号（`f1.f2`，length-delimited）——V56（ADR-081③）对手资料链入口。
/// **V59 修正（2026-10-03 用户金标准「对手昵称=小帆船」钉死）**：昵称 = **`f1.f2.f3`**
/// （玩家块顶层；与 参考口径 0x0102 metadata 玩家块同构：f2=id 串、f3=nickname、f20=名片）。
/// 旧取的 `f92.f3.f5` 实为**个性签名/在线状态串**（三局实证：「小帆船局」=「365天前
/// 最后登录」离线状态，前两局「火神就是帅」「我不想开学」=签名——恰像昵称属巧合，
/// 金标准一局即证伪）；f92.f22 疑平台昵称（'rob'/'乘风破浪'/'小帆船'）语义未定**不取**；
/// f92.f11 令牌类字段**禁止落盘**（隐私红线——只取昵称 / uin / role id，ADR-135）。
const STARTER_FIELD_PLAYER: u32 = 2;
/// 玩家块内昵称文本字段号（`f1.f2.f3`，bytes/UTF-8）。
const STARTER_FIELD_NICK_TEXT: u32 = 3;
/// 对手资料子块字段号（`f1.f2.f92`）——uin 来源（`f92.f18` 文本数字）。
const STARTER_FIELD_OPPONENT_PROFILE: u32 = 92;
/// 资料块内 uin 文本字段号（`f92.f18`）。
const STARTER_FIELD_OPPONENT_UIN: u32 = 18;
/// 玩家块内 **role id** 字段号（`f1.f2.f1`，varint）——局内玩家 UID（游戏内右下角
/// 显示的不变 ID）。**ADR-135/F-104 取证（2026-10-16 同局双帧实证）**：与 `0x132c`
/// 名单帧 `f13 player_id` 同值（该局我方 6 只 f13 = 604988215 = ADR-080 锚点；敌方
/// 6 只 f13 = 907128850 = 本字段实测值）⇒ 备战期即可用它查对手画像库。
/// 缺失 / 非 varint ⇒ `None`（不猜，L1-019）。
const STARTER_FIELD_PLAYER_ROLE_ID: u32 = 1;
/// `0x3bc` 载荷内**令牌 / 密钥类 leaf** 路径清单（V59 红线：令牌类字段禁止落盘）——供桌面采集层
/// 在写 `%TEMP%` 转储前遮蔽（`wire_walk::redact_paths`：值清零，tag / 长度 / 字段号保留，
/// 离线走查能力不受影响）。`f92.f11` = 既有实测令牌容器（starter.rs V59 注释点名）；
/// `f92.f30` / `f92.f31` = 16B 疑密钥 / 哈希（2026-10-16 F-105 走查）。新增路径须附实测依据。
pub const STARTER_REDACT_PATHS: &[&[u32]] = &[&[1, 2, 92, 11], &[1, 2, 92, 30], &[1, 2, 92, 31]];

/// V56（ADR-081③）：对手资料块（`f1.f2.f92` 两局实证 = 对手；开局即可得，
/// 填补「结算落库敌方名空串」与侧别判定第三源）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OpponentProfile {
    /// 对手昵称（`f1.f2.f3` 玩家块顶层；非空可打印才算命中——资料块存在性判据。
    /// **勿改回 `f92.f3.f5`**：那是签名/状态串，V59 金标准证伪的旧 bug 位，见常量注释）。
    pub nickname: String,
    /// 对手 uin（`f92.f18`，文本数字；可缺省）。
    pub uin: Option<String>,
    /// 对手 role id（`f1.f2.f1`，varint）——局内不变 UID，与 `0x132c` 名单帧
    /// `f13 player_id` 同值（ADR-135/F-104 同局双帧实证）。**画像库关联键**
    /// （昵称会改，不作键）；缺失 = `None`（不猜）。
    pub role_id: Option<u64>,
}

impl OpponentProfile {
    /// 消费端 JSON（camelCase；只含昵称 / uin / role id——令牌/头像等字段不出协议层，隐私红线）。
    pub fn profile_json(&self) -> String {
        serde_json::json!({ "nickname": self.nickname, "uin": self.uin, "roleId": self.role_id })
            .to_string()
    }
}

/// 敌方单槽解析事实（2026-12-02）：`f29` 原名（可能是昵称/空）+ `f12` 图鉴 conf + 入名单名。
///
/// 仅诊断/日志消费，不参与白名单（白名单只吃 [`StarterLineup::enemy_pets`]）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StarterEnemySlot {
    /// `f1.f29.f29` 原始文本；空串 = 协议未给名字（实测随机位/隐藏槽）。
    pub raw_name: String,
    /// `f1.f29.f12` 图鉴 conf（缺失 = `None`，不猜）。
    pub conf: Option<u64>,
    /// 入名单的解析名：conf → 图鉴物种名优先；conf 缺失才回落 `raw_name`。
    pub resolved_name: String,
}

/// 一帧 `0x3bc` 的我方阵容抽取结果（**如实承载事实**：不适用 / 走查未得均显式记录，不静默吞掉）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StarterLineup {
    /// 载荷是否为 `0x3bc`；`false` 时 `my_pets` 恒空（见 `note`）。
    pub applicable: bool,
    /// 我方精灵名，按帧内出现顺序（**不去重、不排序**；实测 ×6 与首发位一一对应）。
    pub my_pets: Vec<String>,
    /// ADR-454 P0：与 [`Self::my_pets`] **逐下标对齐**的逐槽 `form_conf`（`PetData.f2`）。
    ///
    /// 只用于 `0x1316` 到达时的「`0x3bc` 顺序 = 槽序」交叉审计（`form_conf` 为主，
    /// 名字差异只计数）：`0x1316 f21 conf_id` 与本字段同空间（本局 6/6 相同）。
    /// 缺字段 ⇒ `None`（不猜）；数组长度恒等于 `my_pets`。
    pub my_form_confs: Vec<Option<u64>>,
    /// 敌方精灵名（V22：`f1.f29.f29` ×6 实测定案；开局即可得对手阵容）。
    ///
    /// 2026-12-02：名字为空/为昵称时用 `f1.f29.f12` 图鉴 conf 回填**物种名**
    /// （与 `0x132c`/ADR-364 口径一致）；原始昵称见 [`Self::enemy_slots`]。
    pub enemy_pets: Vec<String>,
    /// 敌方逐槽解析事实（与 `enemy_pets` 同序；干扰块/空块不占位）。
    pub enemy_slots: Vec<StarterEnemySlot>,
    /// 敌方段位星（`f1.f21`；2026-11-10 alt 实帧 119/15；与同局 `0x132c` 敌方 f5 连续）。
    pub enemy_rank_star: Option<u64>,
    /// 敌方全服名次（`f1.f28`；低段 0，大师段非零）。
    pub enemy_rank_order: Option<u64>,
    /// V56（ADR-081③）：对手资料块（`f1.f2.f92`；`None` = 本帧无昵称——不猜）。
    pub opponent: Option<OpponentProfile>,
    /// 载荷走查是否恰好消费完区间；`false` 表示尾部有停点（见 `note`），已抽到的名字仍然有效。
    pub walk_exact: bool,
    /// 机械说明：不适用原因 / 走查停点 / 丢弃条数；一切正常时为空串。
    pub note: String,
    /// **首发帧每只的完整 creature 明细**（2026-11-08 实机定案：`f1.f7[]` 与
    /// `0x1316/0x131a` 的 `BattleInsidePetInfo` 同构 ⇒ 性格 / 个体种子 / 特性 / 技能表 /
    /// 六维 / 血脉 **首发界面即可读**）。解析失败的块不占位（`note` 里计数）。
    pub creatures: Vec<crate::battle_creatures::BattleCreature>,
}

impl StarterLineup {
    /// **首发帧完整明细 JSON**（`starter_detail/v1`，2026-11-08）。
    ///
    /// 逐只输出：图鉴 conf → 名字/形态、等级、性格(f7)、个体种子(f22)、血脉(f47)、
    /// 特性存在性(f13)、**携带技能 id（f12 `is_equipped`）**、六维（base/calc/talent）。
    /// 供面板/引擎在**首发界面**直接吃协议真值，不必等 0x132c 或视觉。
    ///
    /// 字段缺失一律 `null`（不猜，L1-019）；名字走 `pet_conf_name`（与 0x132c 同一张表）。
    pub fn starter_detail_json(&self) -> String {
        let rows: Vec<serde_json::Value> = self
            .creatures
            .iter()
            .map(|c| {
                let conf = c.conf_id.unwrap_or(0);
                let (pet_name, form_name) = match crate::battle_creatures::pet_conf_name(conf) {
                    Some((p, f, _)) => (serde_json::Value::String(p), f.map(serde_json::Value::String)),
                    None => (serde_json::Value::Null, None),
                };
                serde_json::json!({
                    "entityId": c.entity_id,
                    "confId": c.conf_id,
                    "formConf": c.form_conf,
                    "name": c.name,
                    "petName": pet_name,
                    "formName": form_name.unwrap_or(serde_json::Value::Null),
                    "level": c.level,
                    "types": c.types,
                    "nature": c.nature,
                    // 2026-12-14：性格修改覆盖 ±（f56/f57，只己侧带）+ 有效性格
                    // （三字段齐才给值；敌侧缺 f56/f57 ⇒ null，不拿原始 nature 冒充）。
                    "naturePosAttr": c.nature_pos_attr,
                    "natureNegAttr": c.nature_neg_attr,
                    "effectiveNature": c.effective_nature_id(),
                    "seed": c.seed,
                    "bloodId": c.blood_id,
                    "hasAbility": c.has_ability,
                    "carriedSkillIds": c.carried_skill_ids,
                    "skillPoolIds": c.skill_pool_ids,
                    "stats": c.stats.as_ref().map(|dims| dims.iter().map(|d| serde_json::json!({
                        "base": d.base, "calc": d.calc, "bonus": d.bonus, "total": d.total,
                        "talent": d.talent, "talentAdd": d.talent_add,
                    })).collect::<Vec<_>>()),
                    "onField": c.on_field,
                })
            })
            .collect();
        serde_json::json!({
            "schema": "starter_detail/v1",
            "enemyRankStar": self.enemy_rank_star,
            "enemyRankOrder": self.enemy_rank_order,
            // 2026-11-10（用户口径）：开局 AI 提示——对手资料块随首发帧导出；`uin` 缺席
            // ⇒ 面板可标「疑似 AI 对手（结算确认）」。缺块 = null（不猜）。
            "opponent": self.opponent.as_ref().map(|o| serde_json::json!({
                "nickname": &o.nickname,
                "uin": o.uin.as_deref(),
                "roleId": o.role_id,
            })),
            "pets": rows,
        })
        .to_string()
    }

    /// 我方阵容 → `set_recognition_whitelist` 的 `my_json`（form 恒空串，与 0x1316 同口径）。
    pub fn my_whitelist_json(&self) -> String {
        whitelist_json(&self.my_pets)
    }

    /// 敌方阵容 → `enemy_json`（V22：开局即得，记录窗/识别白名单双用）。
    pub fn enemy_whitelist_json(&self) -> String {
        whitelist_json(&self.enemy_pets)
    }
}

/// 从 `0x3bc` 帧体（已解密业务载荷的 proto 区）抽取我方精灵名。
///
/// `msg_type` 非 `0x3bc` ⇒ 返回 `applicable = false` 的空结果（**不报错**：不适用是事实，
/// 不是失败）。载荷走查未收尾 ⇒ `walk_exact = false` + `note`，但停点**之前**已抽到的名字照常返回。
pub fn extract_starter_lineup(payload: &[u8], msg_type: Option<u16>) -> StarterLineup {
    if msg_type != Some(STARTER_MSG_TYPE) {
        return StarterLineup {
            applicable: false,
            my_pets: Vec::new(),
            my_form_confs: Vec::new(),
            enemy_pets: Vec::new(),
            enemy_slots: Vec::new(),
            enemy_rank_star: None,
            enemy_rank_order: None,
            opponent: None,
            walk_exact: false,
            note: format!("非 0x3bc（msg_type={msg_type:?}）⇒ 不适用"),
            creatures: Vec::new(),
        };
    }
    let mut lineup = StarterLineup {
        applicable: true,
        my_pets: Vec::new(),
        my_form_confs: Vec::new(),
        enemy_pets: Vec::new(),
        enemy_slots: Vec::new(),
        enemy_rank_star: None,
        enemy_rank_order: None,
        opponent: None,
        walk_exact: false,
        note: String::new(),
        creatures: Vec::new(),
    };

    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        // 区间恒为 `0..len`，此分支不可达；零 panic 纪律显式承载（不 `unwrap`）。
        Err(err) => {
            lineup.note = format!("载荷走查失败: {err}");
            return lineup;
        }
    };
    lineup.walk_exact = walk.exact();
    if !lineup.walk_exact {
        lineup.note = format!("载荷走查未收尾: {}", walk.reason);
    }

    // f1 根块：取最后一个（同号重复时后写覆盖 = 最新快照语义）。
    let mut root: Option<&[u8]> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == STARTER_FIELD_ROOT && field.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(bytes) = value {
                root = Some(bytes);
            }
        }
    }
    let Some(root) = root else {
        append_note(&mut lineup.note, "顶层 f1 未命中");
        return lineup;
    };

    // ADR-320 Phase 0c（2026-11-10）：敌方段位星/名次（f1.f21 / f1.f28）。
    if let Ok(root_walk) = walk_proto(root, 0, root.len()) {
        for (field, value) in root_walk.fields.iter().zip(root_walk.values.iter()) {
            if field.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = value else {
                continue;
            };
            let n = u64::try_from(*n).unwrap_or(0);
            match field.0 {
                STARTER_FIELD_ENEMY_RANK_STAR => lineup.enemy_rank_star = Some(n),
                STARTER_FIELD_ENEMY_RANK_ORDER => lineup.enemy_rank_order = Some(n),
                _ => {}
            }
        }
    }

    let mut dropped = 0usize;
    /// `f3` 名字空的槽数（随机位；无 conf 可查时为「名字未知」计数）。
    let mut note_missing_names = 0usize;
    /// 经 `f15` conf 反查补到名字的槽数（诊断）。
    let mut conf_resolved = 0usize;
    let member_blocks = children(root, STARTER_FIELD_MEMBER);
    // 2026-11-08：同一批成员块顺带解析完整 creature 明细（性格/个体/特性/技能/六维）。
    let (creatures, creature_dropped) =
        crate::battle_creatures::extract_creatures_from_members(&member_blocks);
    lineup.creatures = creatures;
    if creature_dropped > 0 {
        append_note(&mut lineup.note, &format!("{creature_dropped} 个成员块 creature 解析失败"));
    }
    for member in member_blocks {
        // f7 → f2（pet 子块）：取该 member 内第一个 f2。
        let Some(pet) = children(&member, STARTER_FIELD_PET).into_iter().next() else {
            dropped += 1;
            continue;
        };
        // f2 → f3：精灵名（实测每块恰一个；多个时全收，去重交由调用方）。
        let before = lineup.my_pets.len();
        // ADR-454：同块取形态级 conf（f2）——与名字逐下标对齐，供槽序交叉审计。
        let form_conf = walk_proto(&pet, 0, pet.len()).ok().and_then(|w| {
            w.fields
                .iter()
                .zip(w.values.iter())
                .find_map(|(field, value)| {
                    if field.0 == STARTER_FIELD_FORM_CONF && field.1 == WIRE_VARINT {
                        if let WireValue::Varint(n) = value {
                            return u64::try_from(*n).ok();
                        }
                    }
                    None
                })
        });
        // 「名字字段为空」与「名字字段有字节但解不出」是两件事：
        // 前者 = 随机位占位（走 conf 兜底）；后者 = 脏数据（丢弃并计数，不猜）。
        let mut name_missing = false;
        for raw in children(&pet, STARTER_FIELD_NAME) {
            if raw.is_empty() {
                name_missing = true;
                continue;
            }
            match printable_name(&raw) {
                Some(name) => {
                    lineup.my_pets.push(name);
                    lineup.my_form_confs.push(form_conf);
                }
                None => dropped += 1,
            }
        }
        // **随机位兜底（2026-11-08 实机）**：`f3` 名字为空 ⇒ 用 `f15` 图鉴 conf 反查名。
        // 白名单 = 识别约束 + 面板名单源（`assistant_protocol_seed`），两者都吃这份 ⇒
        // 首发界面即可得 6 只真名（旧实现名字空就整块丢，只剩 1 只）。
        // 查不到（表外 conf）⇒ 留空并计数，不猜名字（L1-019）。
        if name_missing && lineup.my_pets.len() == before {
            let mut conf: Option<u64> = None;
            if let Ok(pet_walk) = walk_proto(&pet, 0, pet.len()) {
                for (field, value) in pet_walk.fields.iter().zip(pet_walk.values.iter()) {
                    if field.0 == STARTER_FIELD_CONF && field.1 == WIRE_VARINT {
                        if let WireValue::Varint(n) = value {
                            conf = u64::try_from(*n).ok();
                        }
                    }
                }
            }
            match conf.and_then(|c| crate::battle_creatures::pet_conf_name(c)) {
                Some((pet_name, _form_name, _)) => {
                    // 只取精灵名；形态列恒留空（白名单 form 空 = 放行该精灵全部形态）。
                    lineup.my_pets.push(pet_name);
                    lineup.my_form_confs.push(form_conf);
                    conf_resolved += 1;
                }
                None => {
                    note_missing_names += 1;
                }
            }
        }
    }
    // V22：敌方 6 只（`f1.f29` 重复 ×6；真实帧落盘走查定案）。
    // 2026-12-02：块内 `f12` = 图鉴 conf；名字空/为昵称时用 conf 回填**物种名**
    //（与 0x132c/ADR-364 口径一致；原始昵称留在 `enemy_slots` 供日志）。
    let mut enemy_conf_resolved = 0usize;
    let mut enemy_nick_diff = 0usize;
    let mut enemy_missing = 0usize;
    for enemy_root in children(root, STARTER_FIELD_ENEMY_ROOT) {
        let raw_name = children(&enemy_root, STARTER_FIELD_ENEMY_NAME)
            .into_iter()
            .find_map(|raw| printable_name(&raw))
            .unwrap_or_default();
        let conf = walk_proto(&enemy_root, 0, enemy_root.len())
            .ok()
            .and_then(|walk| {
                walk.fields
                    .iter()
                    .zip(walk.values.iter())
                    .find_map(|(field, value)| {
                        if field.0 == STARTER_FIELD_ENEMY_CONF && field.1 == WIRE_VARINT {
                            if let WireValue::Varint(n) = value {
                                return u64::try_from(*n).ok();
                            }
                        }
                        None
                    })
            });
        // 干扰块（既无名字也无 conf）不占槽——旧语料 `f29` 里混有非名单块。
        if raw_name.is_empty() && conf.is_none() {
            continue;
        }
        let from_conf = conf
            .and_then(crate::battle_creatures::pet_conf_name)
            .map(|(pet_name, _form, _ft)| pet_name);
        let resolved_name = from_conf.clone().unwrap_or_else(|| raw_name.clone());
        if from_conf.is_some() {
            enemy_conf_resolved += 1;
            if !raw_name.is_empty() && raw_name != resolved_name {
                enemy_nick_diff += 1;
            }
        }
        if resolved_name.is_empty() {
            enemy_missing += 1;
        } else {
            lineup.enemy_pets.push(resolved_name.clone());
        }
        lineup.enemy_slots.push(StarterEnemySlot {
            raw_name,
            conf,
            resolved_name,
        });
    }
    if enemy_conf_resolved > 0 {
        append_note(
            &mut lineup.note,
            &format!("敌方 {enemy_conf_resolved} 槽经 f12 conf 解析"),
        );
    }
    if enemy_nick_diff > 0 {
        append_note(
            &mut lineup.note,
            &format!("{enemy_nick_diff} 槽 f29 昵称≠物种名"),
        );
    }
    if enemy_missing > 0 {
        append_note(
            &mut lineup.note,
            &format!("敌方 {enemy_missing} 槽名字/图鉴均缺"),
        );
    }
    // V59（ADR-081③ + 金标准修正）：对手昵称 = `f1.f2.f3`（玩家块顶层，参考口径 0x0102
    // 同构）；uin = `f1.f2.f92.f18`。f92.f3.f5=签名/状态串不取（见常量注释）。
    if let Some(player) = children(root, STARTER_FIELD_PLAYER).into_iter().next() {
        let mut nickname = String::new();
        for raw in children(&player, STARTER_FIELD_NICK_TEXT) {
            if let Some(name) = printable_name(&raw) {
                nickname = name;
            }
        }
        let mut uin: Option<String> = None;
        if let Some(profile) = children(&player, STARTER_FIELD_OPPONENT_PROFILE).into_iter().next() {
            for raw in children(&profile, STARTER_FIELD_OPPONENT_UIN) {
                if let Some(text) = printable_name(&raw) {
                    uin = Some(text);
                }
            }
        }
        // ADR-135/F-104：role id = 玩家块 f1（varint）——复用唯一走查实现（L2-011），不另写解码。
        let mut role_id: Option<u64> = None;
        if let Ok(player_walk) = walk_proto(&player, 0, player.len()) {
            for (field, value) in player_walk.fields.iter().zip(player_walk.values.iter()) {
                if field.0 == STARTER_FIELD_PLAYER_ROLE_ID && field.1 == WIRE_VARINT {
                    if let WireValue::Varint(n) = value {
                        // varint 走查值为 u128；超 u64 值域 ⇒ None（不猜，不 panic）。
                        role_id = u64::try_from(*n).ok();
                    }
                }
            }
        }
        if !nickname.is_empty() {
            lineup.opponent = Some(OpponentProfile { nickname, uin, role_id });
        }
    }
    if conf_resolved > 0 {
        append_note(&mut lineup.note, &format!("{conf_resolved} 个随机位按图鉴 conf 补名"));
    }
    if note_missing_names > 0 {
        append_note(
            &mut lineup.note,
            &format!("{note_missing_names} 个随机位名字未知（conf 不可反查）"),
        );
    }
    if dropped > 0 {
        append_note(&mut lineup.note, &format!("丢弃 {dropped} 条不可用名字（空串 / 非 UTF-8 / 含控制字符）"));
    }
    lineup
}

/// 说明串累加（多处事实用 `；` 连接，避免后写覆盖前写）。
fn append_note(note: &mut String, extra: impl AsRef<str>) {
    if !note.is_empty() {
        note.push('；');
    }
    note.push_str(extra.as_ref());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手造 varint 字段（tag + value）。
    fn varint_field(field_no: u32, value: u64) -> Vec<u8> {
        let mut out = varint(((field_no as u64) << 3) | 0);
        out.extend_from_slice(&varint(value));
        out
    }

    /// 手造 varint。
    fn varint(value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        let mut v = value;
        loop {
            let byte = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(byte);
                break;
            }
            out.push(byte | 0x80);
        }
        out
    }

    /// len-delimited 字段：tag + 长度 + 内容。
    fn field(field_no: u32, bytes: &[u8]) -> Vec<u8> {
        let mut out = varint(((field_no as u64) << 3) | u64::from(WIRE_LENGTH_DELIMITED));
        out.extend_from_slice(&varint(bytes.len() as u64));
        out.extend_from_slice(bytes);
        out
    }

    /// 一个 f7 精灵块：f1 varint 1 + f2 { f3 <name> }。
    fn member_block(name: &str) -> Vec<u8> {
        let mut inner = vec![0x08, 0x01]; // f1 varint 1
        inner.extend_from_slice(&field(STARTER_FIELD_PET, &field(STARTER_FIELD_NAME, name.as_bytes())));
        field(STARTER_FIELD_MEMBER, &inner)
    }

    /// 带形态级 conf 的 f7 精灵块（`f2 { f2 form_conf + f3 name }`，与实帧同构）。
    fn member_block_with_form(name: &str, form_conf: u64) -> Vec<u8> {
        let mut pet = varint_field(STARTER_FIELD_FORM_CONF, form_conf);
        pet.extend_from_slice(&field(STARTER_FIELD_NAME, name.as_bytes()));
        let mut inner = vec![0x08, 0x01];
        inner.extend_from_slice(&field(STARTER_FIELD_PET, &pet));
        field(STARTER_FIELD_MEMBER, &inner)
    }

    /// ADR-454 P0：`my_form_confs` 必须与 `my_pets` 逐下标对齐（槽序审计的前置）。
    #[test]
    fn form_confs_align_with_my_pets() {
        let mut root = Vec::new();
        for (name, conf) in [("花衣蝶", 300134u64), ("铠甲虫", 410013), ("恶魔红钻", 425098)] {
            root.extend_from_slice(&member_block_with_form(name, conf));
        }
        let payload = field(STARTER_FIELD_ROOT, &root);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert_eq!(lineup.my_pets, vec!["花衣蝶", "铠甲虫", "恶魔红钻"]);
        assert_eq!(
            lineup.my_form_confs,
            vec![Some(300134), Some(410013), Some(425098)],
            "逐槽 form_conf 必须与名字同序同长"
        );
    }

    /// `[[name, form]]` 白名单 JSON 不得按 `Vec<String>` 解析（ADR-454 D1 回归锁）。
    #[test]
    fn whitelist_json_is_pair_shaped_not_name_vec() {
        let payload = payload_with(&["水灵", "火神"]);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        let json = lineup.my_whitelist_json();
        let pairs: Vec<(String, String)> = serde_json::from_str(&json).expect("pair shape");
        assert_eq!(pairs[0], ("水灵".to_string(), String::new()));
        assert!(serde_json::from_str::<Vec<String>>(&json).is_err(), "pair 形状不得被当名字数组");
    }

    /// 与实测同构的最小 0x3bc 载荷：f1 { f7×names + f29 干扰块 }。
    fn payload_with(names: &[&str]) -> Vec<u8> {
        let mut root = Vec::new();
        for name in names {
            root.extend_from_slice(&member_block(name));
        }
        // f29 干扰块（语义未定不取）：确证提取器不受其影响
        root.extend_from_slice(&field(29, &field(3, "火族永不燃尽".as_bytes())));
        field(STARTER_FIELD_ROOT, &root)
    }

    #[test]
    fn extracts_my_pets_from_wellformed_payload() {
        let payload = payload_with(&["冰钻布鲁斯", "水灵", "彩蝶鲨", "古卷执政官", "海豹船长", "棋绮后"]);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert!(lineup.applicable);
        assert_eq!(
            lineup.my_pets,
            vec!["冰钻布鲁斯", "水灵", "彩蝶鲨", "古卷执政官", "海豹船长", "棋绮后"]
        );
        assert!(lineup.walk_exact, "note={}", lineup.note);
        assert_eq!(lineup.note, "");
        // 白名单 JSON：form 恒空串
        assert_eq!(
            lineup.my_whitelist_json(),
            r#"[["冰钻布鲁斯",""],["水灵",""],["彩蝶鲨",""],["古卷执政官",""],["海豹船长",""],["棋绮后",""]]"#
        );
    }

    /// 一个 f29 敌块：f29 名字（可空）+ f12 图鉴 conf。
    fn enemy_block(name: &str, conf: u64) -> Vec<u8> {
        let mut inner = Vec::new();
        if !name.is_empty() {
            inner.extend_from_slice(&field(STARTER_FIELD_ENEMY_NAME, name.as_bytes()));
        }
        inner.extend_from_slice(&varint_field(STARTER_FIELD_ENEMY_CONF, conf));
        field(STARTER_FIELD_ENEMY_ROOT, &inner)
    }

    /// 2026-12-02 实机帧回归：敌块 6 个，块 5/6 名字空、块 4 是昵称；
    /// `f12` conf 必须回填物种名，面板/白名单才能 6/6。
    #[test]
    fn enemy_slots_resolve_conf_when_name_missing_or_nickname() {
        let root = [
            enemy_block("红绒十字", 3350),
            enemy_block("帕帕斯卡", 3547),
            enemy_block("迪莫", 3004),
            enemy_block("步微月", 3005),
            enemy_block("", 3798),
            enemy_block("", 3168),
        ]
        .concat();
        let payload = field(STARTER_FIELD_ROOT, &root);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert_eq!(
            lineup.enemy_pets,
            vec!["红绒十字", "帕帕斯卡", "迪莫", "水灵", "冥古龙", "阿布"],
            "note={}",
            lineup.note
        );
        assert_eq!(lineup.enemy_slots.len(), 6);
        // 第 4 槽：f29 昵称「步微月」→ conf 3005 物种名「水灵」。
        assert_eq!(lineup.enemy_slots[3].raw_name, "步微月");
        assert_eq!(lineup.enemy_slots[3].conf, Some(3005));
        assert_eq!(lineup.enemy_slots[3].resolved_name, "水灵");
        // 第 5 槽：名字空 → conf 3798 冥古龙。
        assert_eq!(lineup.enemy_slots[4].raw_name, "");
        assert_eq!(lineup.enemy_slots[4].resolved_name, "冥古龙");
        assert!(lineup.note.contains("f12 conf 解析"), "note={}", lineup.note);
        assert!(lineup.note.contains("昵称≠物种名"), "note={}", lineup.note);
    }

    /// 旧语料 `f29` 里的非名单块（只有 f3）不得占敌槽。
    #[test]
    fn enemy_interference_block_does_not_take_slot() {
        let payload = payload_with(&["冰钻布鲁斯"]);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert!(lineup.enemy_pets.is_empty(), "enemy={:?}", lineup.enemy_pets);
        assert!(lineup.enemy_slots.is_empty());
    }

    /// ADR-320 Phase 0c：0x3bc 根块 f21/f28 = 敌方开局星/名次。
    #[test]
    fn adr320_enemy_rank_fields_from_root() {
        let root = [
            varint_field(STARTER_FIELD_ENEMY_RANK_STAR, 119),
            varint_field(STARTER_FIELD_ENEMY_RANK_ORDER, 86010),
        ]
        .concat();
        let payload = field(STARTER_FIELD_ROOT, &root);
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert!(lineup.applicable);
        assert_eq!(lineup.enemy_rank_star, Some(119));
        assert_eq!(lineup.enemy_rank_order, Some(86010));
        let json = lineup.starter_detail_json();
        assert!(json.contains("\"enemyRankStar\":119"));
        assert!(json.contains("\"enemyRankOrder\":86010"));
    }

    #[test]
    fn msg_type_mismatch_is_not_applicable_not_error() {
        let observation = extract_starter_lineup(&payload_with(&["水灵"]), Some(0x1316));
        assert!(!observation.applicable);
        assert!(observation.my_pets.is_empty());
        assert!(observation.note.contains("不适用"));
    }

    /// V59（ADR-081③ + 金标准修正）：对手资料往返——2026-10-03 用户金标准「对手昵称=
    /// 小帆船」钉死昵称位 `f1.f2.f3`（f2=id 串、f3=nickname，参考口径 0x0102 同构）；
    /// uin = `f1.f2.f92.f18`；f92.f3.f5=签名/状态串必须不被误取（旧 bug 实证位）。
    #[test]
    fn opponent_profile_roundtrip() {
        // f92 块：签名容器（f92.f3{f5 签名}——旧 bug 位，新实现必须无视）+ uin + 令牌块。
        let signature_container = field(5, "365天前最后登录".as_bytes());
        let mut profile = field(3, &signature_container);
        profile.extend_from_slice(&field(STARTER_FIELD_OPPONENT_UIN, "10040714".as_bytes()));
        profile.extend_from_slice(&field(11, &[0xDE, 0xAD, 0xBE, 0xEF]));
        let player = {
            let mut p = field(STARTER_FIELD_NICK_TEXT, "小帆船".as_bytes());
            p.extend_from_slice(&field(2, "5074528838352124208".as_bytes())); // f2=id 串
            p.extend_from_slice(&field(92, &profile));
            p
        };
        let root = {
            let mut root = member_block("花衣蝶");
            root.extend_from_slice(&field(STARTER_FIELD_PLAYER, &player));
            field(STARTER_FIELD_ROOT, &root)
        };
        let lineup = extract_starter_lineup(&root, Some(STARTER_MSG_TYPE));
        let opp = lineup.opponent.as_ref().expect("昵称非空 ⇒ 资料块必命中");
        assert_eq!(opp.nickname, "小帆船");
        assert_eq!(opp.uin.as_deref(), Some("10040714"));
        let json = opp.profile_json();
        assert!(json.contains("\"nickname\":\"小帆船\""));
        assert!(!json.contains("365天前"), "签名/状态串不得被误当昵称");
        assert!(!json.contains("deadbeef"), "令牌字段不得出现在消费端 JSON");
    }

    /// ADR-135/F-104：role id = 玩家块 `f1.f2.f1`（varint）——与 0x132c 名单帧 `f13`
    /// 同值（2026-10-16 同局双帧实证：敌方 f13 = 907128850 = 本字段）。id 串（f2）不入 JSON。
    #[test]
    fn opponent_role_id_extracted_from_player_block() {
        let mut player = field(STARTER_FIELD_NICK_TEXT, "泡泡糖味猫猫".as_bytes());
        // f1 varint = role id
        player.extend_from_slice(&varint((STARTER_FIELD_PLAYER_ROLE_ID as u64) << 3));
        player.extend_from_slice(&varint(907_128_850));
        player.extend_from_slice(&field(2, "18041001384568834547".as_bytes())); // f2=id 串（不取）
        let root = {
            let mut root = member_block("怖哭菇");
            root.extend_from_slice(&field(STARTER_FIELD_PLAYER, &player));
            field(STARTER_FIELD_ROOT, &root)
        };
        let lineup = extract_starter_lineup(&root, Some(STARTER_MSG_TYPE));
        let opp = lineup.opponent.as_ref().expect("昵称非空 ⇒ 资料块必命中");
        assert_eq!(opp.nickname, "泡泡糖味猫猫");
        assert_eq!(opp.role_id, Some(907_128_850));
        let json = opp.profile_json();
        assert!(json.contains("\"roleId\":907128850"), "json={json}");
        assert!(!json.contains("18041001384568834547"), "id 串不入消费端 JSON");
    }

    /// role id 缺省 ⇒ None（不猜；昵称仍在 ⇒ 资料块照常命中）。
    #[test]
    fn opponent_role_id_absent_is_none() {
        let player = field(STARTER_FIELD_NICK_TEXT, "小帆船".as_bytes());
        let root = {
            let mut root = member_block("花衣蝶");
            root.extend_from_slice(&field(STARTER_FIELD_PLAYER, &player));
            field(STARTER_FIELD_ROOT, &root)
        };
        let lineup = extract_starter_lineup(&root, Some(STARTER_MSG_TYPE));
        let opp = lineup.opponent.as_ref().expect("昵称非空 ⇒ 命中");
        assert_eq!(opp.role_id, None);
    }

    /// 玩家块缺昵称（`f1.f2.f3` 空/缺失——本测试只放 f92.f18）⇒ opponent = None（不猜）。
    #[test]
    fn opponent_absent_without_nickname() {
        let profile = field(STARTER_FIELD_OPPONENT_UIN, "10484106".as_bytes());
        let root = {
            let mut root = member_block("花衣蝶");
            root.extend_from_slice(&field(STARTER_FIELD_PLAYER, &field(92, &profile)));
            field(STARTER_FIELD_ROOT, &root)
        };
        let lineup = extract_starter_lineup(&root, Some(STARTER_MSG_TYPE));
        assert!(lineup.opponent.is_none());
    }

    #[test]
    fn undecodable_name_is_dropped_with_note_not_a_guess() {
        // f3 含非法 UTF-8 字节 ⇒ 丢弃该条 + note（不猜不替换）
        let mut inner = vec![0x08, 0x01];
        inner.extend_from_slice(&field(STARTER_FIELD_PET, &field(STARTER_FIELD_NAME, &[0xFF, 0xFE])));
        let payload = field(STARTER_FIELD_ROOT, &{
            let mut root = field(STARTER_FIELD_MEMBER, &inner);
            root.extend_from_slice(&member_block("水灵"));
            root
        });
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert_eq!(lineup.my_pets, vec!["水灵"], "非法名丢弃、合法名保留");
        assert!(lineup.note.contains("丢弃 1 条"), "note={}", lineup.note);
    }

    /// **2026-11-08 实机回归**：随机位成员块 `f3` 名字长度 0，但 `f15` 带图鉴 conf ⇒
    /// 白名单要按 conf 反查补名（首发面板/识别约束都吃这份），且 detail 里同源可读。
    #[test]
    fn empty_name_falls_back_to_conf_id_name() {
        let mut pet = varint_field(STARTER_FIELD_CONF, 3735);
        pet.extend_from_slice(&field(STARTER_FIELD_NAME, b""));
        let inner = {
            let mut v = vec![0x08, 0x01];
            v.extend_from_slice(&field(STARTER_FIELD_PET, &pet));
            v
        };
        let payload = field(STARTER_FIELD_ROOT, &{
            let mut root = field(STARTER_FIELD_MEMBER, &inner);
            root.extend_from_slice(&member_block("迪莫"));
            root
        });
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert_eq!(lineup.my_pets, vec!["机幕方舟", "迪莫"], "note={}", lineup.note);
        assert!(lineup.note.contains("随机位按图鉴 conf 补名"), "note={}", lineup.note);
        assert_eq!(lineup.creatures.len(), 2, "两块都进明细");
        let detail = lineup.starter_detail_json();
        assert!(detail.contains("\"petName\":\"机幕方舟\""), "detail={detail}");
    }

    /// **首发明细**：成员块与 `BattleInsidePetInfo` 同构 ⇒ 性格/个体/特性位/技能池/六维
    /// 在首发帧即可读（2026-11-08 实机结论的回归钉）。
    #[test]
    fn starter_detail_reads_nature_talent_skill_from_members() {
        let mut pet = varint_field(1, 2197815515);
        pet.extend_from_slice(&varint_field(15, 3735));
        pet.extend_from_slice(&varint_field(10, 60));
        pet.extend_from_slice(&varint_field(7, 12));
        pet.extend_from_slice(&varint_field(22, 987654));
        pet.extend_from_slice(&field(13, &[0x08, 0x01]));
        let mut skill_data = varint_field(1, 7060130);
        skill_data.extend_from_slice(&varint_field(4, 1));
        pet.extend_from_slice(&field(12, &field(1, &skill_data)));
        let member = field(STARTER_FIELD_PET, &pet);
        let payload = field(STARTER_FIELD_ROOT, &field(STARTER_FIELD_MEMBER, &member));
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert_eq!(lineup.creatures.len(), 1, "note={}", lineup.note);
        let c = &lineup.creatures[0];
        assert_eq!(c.entity_id, 2197815515);
        assert_eq!(c.conf_id, Some(3735));
        assert_eq!(c.level, Some(60));
        assert_eq!(c.nature, Some(12));
        assert_eq!(c.seed, Some(987654));
        assert!(c.has_ability, "f13 存在 ⇒ 特性位可读");
        // DBT-PROTO-074：块内容未解释，但原始字节必须原样带出（一次实机 dump 即可定字段）。
        assert_eq!(c.ability_raw.as_deref(), Some(&[0x08, 0x01][..]), "f13 原始字节透传");
        assert_eq!(c.carried_skill_ids, vec![7060130], "携带技能按 is_equipped 取");
        assert_eq!(c.skill_pool_ids, vec![7060130], "技能池 = 全部条目");
        let json = lineup.starter_detail_json();
        assert!(json.contains("\"petName\":\"机幕方舟\""), "json={json}");
        assert!(json.contains("\"nature\":12"), "json={json}");
    }

    /// 名字空且无 conf ⇒ 丢弃并计数（不猜名字，L1-019）。
    #[test]
    fn empty_name_without_conf_is_dropped_not_guessed() {
        let inner = {
            let mut v = vec![0x08, 0x01];
            v.extend_from_slice(&field(STARTER_FIELD_PET, &field(STARTER_FIELD_NAME, b"")));
            v
        };
        let payload = field(STARTER_FIELD_ROOT, &field(STARTER_FIELD_MEMBER, &inner));
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert!(lineup.my_pets.is_empty(), "不猜名字");
        // 名字空且无 conf ⇒ 白名单不收该槽（不猜）；明细里该块仍在（conf 缺失但块有效）。
        assert!(lineup.note.contains("1 个随机位名字未知"), "note={}", lineup.note);
    }

    #[test]
    fn missing_root_is_none_with_note_not_a_guess() {
        // 顶层只有无关字段 ⇒ f1 未命中 + note（不猜）
        let payload = field(9, b"whatever");
        let lineup = extract_starter_lineup(&payload, Some(STARTER_MSG_TYPE));
        assert!(lineup.applicable);
        assert!(lineup.my_pets.is_empty());
        assert!(lineup.note.contains("顶层 f1 未命中"));
    }
}
