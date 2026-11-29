//! 队伍核心包识别（ADR-368 批 2 · P2）。
//!
//! 目标：先把「队伍靠什么赢」识别出来，再让优化器在**不拆核心包**的前提下改剩余槽位。
//! 识别依据只用输入里已有的事实：精灵名、特性名、技能名、属性；证据优先取
//! `rules::trait_caps` / `rules::skill_caps`（引擎实际实现），没有能力描述时显式说明。
//!
//! 识别是**可解释的规则**，不是黑盒：每个包输出核心成员、锁定槽位、锁定的定义技能、
//! 胜负手、缺件。未命中名字/技能时宁可不识别，也不猜近似包（L1-019）。
//!
//! ✅ 符合 L1-016（单一识别实现）/ L1-019（近似显式）/ L1-003（纯逻辑）

use crate::model::{PackageMemberOut, PackageSkillLock, TeamPackageOut};
use crate::profile::ResolvedPet;
use crate::rules;

const POISON: &str = "poison";
const BUG_DEVOTION: &str = "bug_devotion";
const WOLF_FROST: &str = "wolf_frost";
const DREAMLAND: &str = "dreamland";
const BUFF_TRANSFER: &str = "buff_transfer";
const DRAGON_MIGHT: &str = "dragon_might";
const SNOW_WEATHER: &str = "snow_weather";
const ELECTRIC_DEER: &str = "electric_deer";
const WATER_CORE: &str = "water_core";
const WING_ROTATION: &str = "wing_rotation";
const GIANT_LIZARD: &str = "giant_lizard";

/// 识别全部核心包（按 id 稳定排序，保证输出确定性）。
pub fn detect(team: &[ResolvedPet]) -> Vec<TeamPackageOut> {
    let mut out = Vec::new();
    if let Some(pkg) = poison(team) {
        out.push(pkg);
    }
    if let Some(pkg) = bug_devotion(team) {
        out.push(pkg);
    }
    if let Some(pkg) = wolf_frost(team) {
        out.push(pkg);
    }
    if let Some(pkg) = dreamland(team) {
        out.push(pkg);
    }
    if let Some(pkg) = buff_transfer(team) {
        out.push(pkg);
    }
    if let Some(pkg) = dragon_might(team) {
        out.push(pkg);
    }
    if let Some(pkg) = snow_weather(team) {
        out.push(pkg);
    }
    if let Some(pkg) = electric_deer(team) {
        out.push(pkg);
    }
    if let Some(pkg) = water_core(team) {
        out.push(pkg);
    }
    if let Some(pkg) = wing_rotation(team) {
        out.push(pkg);
    }
    if let Some(pkg) = giant_lizard(team) {
        out.push(pkg);
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn active(team: &[ResolvedPet]) -> impl Iterator<Item = &ResolvedPet> {
    team.iter().filter(|p| !p.input.is_empty_slot())
}

fn name(p: &ResolvedPet) -> &str {
    p.input.pet_name.as_str()
}

fn has_skill(p: &ResolvedPet, skill: &str) -> bool {
    p.input.skills.iter().any(|s| s.name == skill)
}

fn has_trait(p: &ResolvedPet, trait_name: &str) -> bool {
    p.input.trait_name.as_deref() == Some(trait_name)
}

fn find<'a>(team: &'a [ResolvedPet], pred: impl Fn(&ResolvedPet) -> bool) -> Option<&'a ResolvedPet> {
    active(team).find(|p| pred(p))
}

fn member(p: &ResolvedPet, role: &str, evidence: Vec<String>) -> PackageMemberOut {
    PackageMemberOut {
        slot: p.input.slot,
        pet: p.input.pet_name.clone(),
        role: role.to_string(),
        evidence,
    }
}

fn rule_evidence(_p: &ResolvedPet, source: &str, name: &str) -> Vec<String> {
    let caps: &[crate::rules::RuleCapability] = if source == "trait" {
        rules::trait_caps(name)
    } else {
        rules::skill_caps(name)
    };
    if caps.is_empty() {
        vec![format!("{source}「{name}」命中（引擎未导出规则能力）")]
    } else {
        caps.iter()
            .map(|cap| format!("{source}「{name}」：{}", rules::detail(cap)))
            .collect()
    }
}

fn lock_skill(p: &ResolvedPet, skill: &str, reason: &str) -> PackageSkillLock {
    PackageSkillLock {
        slot: p.input.slot,
        pet: p.input.pet_name.clone(),
        skill: skill.to_string(),
        reason: reason.to_string(),
    }
}

/// 毒队：水母铺毒 → 裘卡转毒印 → 厉毒修萝按毒层吃连击。
fn poison(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let qiu = find(team, |p| name(p).contains("裘卡"));
    let jelly = find(team, |p| {
        name(p).contains("水母")
            || has_trait(p, "扩散侵蚀")
            || has_trait(p, "深层侵蚀")
    });
    let xiu = find(team, |p| name(p).contains("厉毒修萝"));

    let found: Vec<&ResolvedPet> = [qiu, jelly, xiu].into_iter().flatten().collect();
    if found.len() < 2 {
        return None;
    }

    let mut core = Vec::new();
    let mut missing = Vec::new();
    let mut locked_slots = Vec::new();
    let mut notes = Vec::new();

    if let Some(p) = qiu {
        core.push(member(
            p,
            "carrier",
            rule_evidence(p, "trait", "蚀刻"),
        ));
        locked_slots.push(p.input.slot);
    } else {
        missing.push("缺裘卡（毒→毒印转化）".to_string());
    }
    if let Some(p) = jelly {
        let trait_name = p.input.trait_name.as_deref().unwrap_or("");
        core.push(member(
            p,
            "enabler",
            if trait_name.is_empty() {
                vec!["水母：水技铺毒（特性未解析）".to_string()]
            } else {
                rule_evidence(p, "trait", trait_name)
            },
        ));
        locked_slots.push(p.input.slot);
    } else {
        missing.push("缺水母（翡翠/琉璃，水技→中毒/毒印）".to_string());
    }
    if let Some(p) = xiu {
        core.push(member(p, "payoff", rule_evidence(p, "trait", "侵蚀")));
        locked_slots.push(p.input.slot);
    } else {
        missing.push("缺厉毒修萝（毒层→连击收尾）".to_string());
    }

    notes.push("核心成员不建议换精灵；剩余槽位只补盲/速度/联防".to_string());
    notes.push("毒层与毒印的转化按引擎实现，未把描述文本当数值".to_string());

    Some(TeamPackageOut {
        id: POISON.to_string(),
        name: "毒队".to_string(),
        confidence: if found.len() == 3 { 0.92 } else { 0.68 },
        core,
        locked_slots,
        locked_skills: Vec::new(),
        win_condition:
            "水母铺毒 → 裘卡把中毒转成毒印 → 厉毒修萝按敌方毒层吃连击收尾".to_string(),
        notes,
        missing,
    })
}

/// 虫/奉献：花魁蜂后 + 虫系数量；伤害来自奉献层数。
fn bug_devotion(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let queen = find(team, |p| {
        name(p) == "花魁蜂后" || has_trait(p, "虫群突袭")
    })?;
    let bug_count = active(team)
        .filter(|p| p.input.types.iter().any(|t| t == "bug"))
        .count();

    let mut notes = vec![
        format!("当前虫系 {bug_count} 只（花魁蜂后按虫系数量获得入场属性）"),
        "奉献层数是虫队伤害的直接来源；协议/引擎值缺失时不得用估算冒充真值".to_string(),
    ];
    let mut missing = Vec::new();
    if bug_count < 3 {
        missing.push(format!("虫系不足 3 只（当前 {bug_count} 只），花魁蜂后收益偏低"));
        notes.push("补虫系会挤占补盲槽位，属于包的机会成本".to_string());
    }

    Some(TeamPackageOut {
        id: BUG_DEVOTION.to_string(),
        name: "虫/奉献".to_string(),
        confidence: if bug_count >= 3 { 0.9 } else { 0.55 },
        core: vec![member(
            queen,
            "enabler",
            rule_evidence(queen, "trait", "虫群突袭"),
        )],
        locked_slots: vec![queen.input.slot],
        locked_skills: Vec::new(),
        win_condition:
            "虫系数量撑起花魁蜂后入场属性，靠奉献层数滚雪球；虫系越纯，补盲槽位越少"
                .to_string(),
        notes,
        missing,
    })
}

/// 狼王 + 速冻：速冻 2 层 = -20 速度，让满速狼王越过 280 以下。
fn wolf_frost(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let wolf = find(team, |p| name(p).contains("狼王"))?;
    let frost = find(team, |p| has_skill(p, "速冻"))?;
    let kawa = find(team, |p| name(p).contains("卡瓦重"));

    let wolf_speed = wolf.speed.unwrap_or(wolf.input.base_stats.speed);
    let mut core = vec![
        member(
            frost,
            "enabler",
            rule_evidence(frost, "skill", "速冻"),
        ),
        member(
            wolf,
            "payoff",
            vec![format!("狼王当前速度 {wolf_speed}；速冻命中后敌方 -20，可越过 280 以下")],
        ),
    ];
    let mut locked_slots = vec![frost.input.slot, wolf.input.slot];
    if let Some(p) = kawa {
        if p.input.slot != frost.input.slot && p.input.slot != wolf.input.slot {
            core.push(member(p, "support", vec!["卡瓦重：速冻常见携带者".to_string()]));
            locked_slots.push(p.input.slot);
        }
    }
    locked_slots.sort_unstable();
    locked_slots.dedup();

    let mut notes = vec![
        "速冻是 2 层减速印记（每层 -10），命中后才把 -20 算进先手".to_string(),
        "速度顺序仍按实际出手判断；不要把未命中的减速预支进首发".to_string(),
    ];
    if wolf_speed < 250 {
        notes.push(format!(
            "狼王当前速度 {wolf_speed} 偏低：即使 -20 也未必越过 280 档，先核对个体/性格"
        ));
    }

    Some(TeamPackageOut {
        id: WOLF_FROST.to_string(),
        name: "狼王速冻".to_string(),
        confidence: 0.9,
        core,
        locked_slots,
        locked_skills: vec![lock_skill(
            frost,
            "速冻",
            "狼王队的定义技能：移除后 -20 速度前提消失",
        )],
        win_condition: format!(
            "卡瓦重/携带者先手速冻叠 2 层减速，狼王（速度 {wolf_speed}）越过 280 以下后收尾"
        ),
        notes,
        missing: Vec::new(),
    })
}

/// 霞光梦境：筑梦开 8 回合天气，速度层反转；慢者先手。
fn dreamland(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let dream = find(team, |p| has_skill(p, "筑梦"))?;
    let slow = active(team)
        .filter(|p| p.input.slot != dream.input.slot)
        .filter(|p| p.speed.unwrap_or(p.input.base_stats.speed) <= 150)
        .min_by_key(|p| p.speed.unwrap_or(p.input.base_stats.speed));

    let mut core = vec![member(
        dream,
        "weather",
        rule_evidence(dream, "skill", "筑梦"),
    )];
    let mut notes = vec![
        "霞光梦境只反转速度层；priority/应对分支不反转".to_string(),
        "天气持续 8 回合：要在窗口内完成收人头，不要拖到天气结束".to_string(),
    ];
    let mut missing = Vec::new();
    if let Some(p) = slow {
        let speed = p.speed.unwrap_or(p.input.base_stats.speed);
        core.push(member(
            p,
            "payoff",
            vec![format!("低速打手（速度 {speed}）：反转期先手")],
        ));
        notes.push(format!("反转期低速打手：{}（速度 {speed}）", p.input.pet_name));
    } else {
        missing.push("缺低速打手（速度 ≤150）：反转后没有收益位".to_string());
    }

    Some(TeamPackageOut {
        id: DREAMLAND.to_string(),
        name: "霞光梦境".to_string(),
        confidence: if slow.is_some() { 0.85 } else { 0.6 },
        core,
        locked_slots: vec![dream.input.slot],
        locked_skills: vec![lock_skill(
            dream,
            "筑梦",
            "霞光梦境的唯一来源：移除后速度反转消失",
        )],
        win_condition:
            "筑梦开霞光梦境 8 回合：慢者先手，用低速打手在反转窗口内收人头".to_string(),
        notes,
        missing,
    })
}

/// 传增益：白发路路/翠顶夫人叠增益，击鼓传花/洁癖交给下一只。
fn buff_transfer(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let source = find(team, |p| {
        name(p).contains("白发路路") || name(p).contains("翠顶夫人") || has_trait(p, "洁癖")
    })?;
    let carrier = find(team, |p| has_skill(p, "击鼓传花") || has_trait(p, "洁癖"))?;

    let mut core = vec![member(
        source,
        "enabler",
        if has_trait(source, "洁癖") {
            rule_evidence(source, "trait", "洁癖")
        } else {
            vec!["白发路路/翠顶夫人：先叠增益".to_string()]
        },
    )];
    let mut locked_slots = vec![source.input.slot];
    let mut locked_skills = Vec::new();
    let mut notes = vec![
        "增益继承按引擎 BuffTransfer；不可继承的增益以引擎为准".to_string(),
    ];
    if carrier.input.slot != source.input.slot {
        core.push(member(
            carrier,
            "carrier",
            if has_skill(carrier, "击鼓传花") {
                rule_evidence(carrier, "skill", "击鼓传花")
            } else {
                rule_evidence(carrier, "trait", "洁癖")
            },
        ));
        locked_slots.push(carrier.input.slot);
    }
    if has_skill(carrier, "击鼓传花") {
        locked_skills.push(lock_skill(
            carrier,
            "击鼓传花",
            "传增益的定义技能：移除后增益交接消失",
        ));
    }
    locked_slots.sort_unstable();
    locked_slots.dedup();
    if carrier.input.slot == source.input.slot {
        notes.push("叠增益与交接在同一只：先叠后传，不要让它在交接前阵亡".to_string());
    }

    Some(TeamPackageOut {
        id: BUFF_TRANSFER.to_string(),
        name: "传增益".to_string(),
        confidence: 0.85,
        core,
        locked_slots,
        locked_skills,
        win_condition:
            "先叠增益 → 击鼓传花/洁癖把增益交给下一只/换上来的精灵，形成滚雪球"
                .to_string(),
        notes,
        missing: Vec::new(),
    })
}

fn has_high_power_attack(p: &ResolvedPet) -> bool {
    p.input.skills.iter().any(|s| {
        if s.power >= 90 {
            return true;
        }
        let tags = if s.uid.is_empty() {
            crate::tags::skill_tags_by_name(&s.name)
        } else {
            crate::tags::skill_tags(&s.uid)
        };
        tags.iter()
            .any(|t| t == "high_power" || t == "high_damage_bucket")
    })
}

fn skill_has_tag(p: &ResolvedPet, tag: &str) -> bool {
    p.input.skills.iter().any(|s| {
        let tags = if s.uid.is_empty() {
            crate::tags::skill_tags_by_name(&s.name)
        } else {
            crate::tags::skill_tags(&s.uid)
        };
        tags.iter().any(|t| t == tag)
    })
}

fn dedup_slots(mut slots: Vec<usize>) -> Vec<usize> {
    slots.sort_unstable();
    slots.dedup();
    slots
}

/// 龙威：寂灭骨龙开龙噬印记 → 3 费高威力单卡连续压制。
fn dragon_might(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let setter = find(team, |p| has_skill(p, "龙威"))?;
    let attackers: Vec<&ResolvedPet> = active(team)
        .filter(|p| p.input.slot != setter.input.slot && has_high_power_attack(p))
        .take(4)
        .collect();
    if attackers.len() < 2 {
        return None;
    }

    let mut core = vec![member(
        setter,
        "enabler",
        rule_evidence(setter, "skill", "龙威"),
    )];
    let mut notes = vec![
        "龙威只让 3 费技能吃到龙噬双攻增益（引擎 skill_phase_resolver 判定），低费技能不吃增益"
            .to_string(),
        "增益是「连续压制」而不是一次性爆发：开威后要尽快把对手打进换人/阵亡节奏".to_string(),
    ];
    for p in &attackers {
        core.push(member(
            p,
            "payoff",
            vec![format!(
                "3 费高威力打手（{}）：龙噬增益的直接收益位",
                p.input
                    .skills
                    .iter()
                    .filter(|s| s.is_attack())
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join("/")
            )],
        ));
    }
    if !active(team).any(|p| skill_has_tag(p, "hazard_clear")) {
        notes.push(
            "全队没有倾泻/清印记：打星陨、毒队等印记队要抢在负面层数堆高前结束，不能拖"
                .to_string(),
        );
    }

    Some(TeamPackageOut {
        id: DRAGON_MIGHT.to_string(),
        name: "龙威压制".to_string(),
        confidence: if attackers.len() >= 3 { 0.88 } else { 0.75 },
        core,
        locked_slots: vec![setter.input.slot],
        locked_skills: {
            let mut locks = vec![lock_skill(
                setter,
                "龙威",
                "龙威队的定义技能：移除后 3 费打手失去龙噬增益",
            )];
            if has_skill(setter, "咒火") {
                locks.push(lock_skill(
                    setter,
                    "咒火",
                    "咒火也是龙噬印记来源：移除后开威速度与容错下降",
                ));
            }
            locks
        },
        win_condition:
            "寂灭骨龙先开龙威叠龙噬印记，再让 3 费高威力打手连续上场；靠单卡质量与增益滚雪球，不靠单次爆发"
                .to_string(),
        notes,
        missing: Vec::new(),
    })
}

/// 雪天：冬至开暴风雪 → 雪天输出/冻结收割，卡瓦重兜底再开天气。
fn snow_weather(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let setters: Vec<&ResolvedPet> = active(team)
        .filter(|p| has_skill(p, "冬至"))
        .collect();
    if setters.is_empty() {
        return None;
    }
    let snow_pets: Vec<&ResolvedPet> = active(team)
        .filter(|p| {
            matches!(
                name(p),
                "尖嘴狐仙" | "雪影娃娃" | "饮雪狂兽" | "月牙雪熊" | "卡瓦重"
            ) || matches!(
                p.input.trait_name.as_deref(),
                Some("冰雪魂魄" | "捉迷藏" | "月牙雪糕" | "灵魂灼伤")
            )
        })
        .collect();
    if snow_pets.len() < 2 {
        return None;
    }

    let mut core = Vec::new();
    let mut locked_slots = Vec::new();
    let mut locked_skills = Vec::new();
    for p in &setters {
        core.push(member(p, "weather", rule_evidence(p, "skill", "冬至")));
        locked_slots.push(p.input.slot);
        locked_skills.push(lock_skill(
            p,
            "冬至",
            "雪天的定义技能：移除后暴风雪天气与雪天收益消失",
        ));
    }
    for p in snow_pets.iter().take(4) {
        if locked_slots.contains(&p.input.slot) {
            continue;
        }
        core.push(member(
            p,
            "payoff",
            vec![format!(
                "雪天收益位（{}）",
                p.input.trait_name.as_deref().unwrap_or("雪天输出/冻结")
            )],
        ));
    }

    let mut notes = vec![
        "冬至是 8 回合暴风雪天气；天气被落雨/沙涌/霞光顶掉后雪天收益立即归零".to_string(),
        "冰墙只提供冻结与减伤，不是开天气；不要把它当成第二天气源".to_string(),
    ];
    if active(team).any(|p| has_skill(p, "冰墙")) {
        notes.push("队内有冰墙：冻结层数可被雪天输出兑现，但要注意对手清状态".to_string());
    }
    if setters.len() == 1 {
        notes.push("只有一个冬至：被击杀/被逼换后没有第二天气源，卡瓦重兜底要留血".to_string());
    }

    Some(TeamPackageOut {
        id: SNOW_WEATHER.to_string(),
        name: "雪天".to_string(),
        confidence: if setters.len() >= 2 { 0.9 } else { 0.8 },
        core,
        locked_slots: dedup_slots(locked_slots),
        locked_skills,
        win_condition:
            "冬至开暴风雪 → 雪影娃娃/饮雪狂兽/月牙雪熊在天气窗口内压血线；卡瓦重残局再开天气给雪熊收尾"
                .to_string(),
        notes,
        missing: Vec::new(),
    })
}

/// 电鹿轮转：爵士鹿靠轮转叠层，三层后起爆；队友负责抢回合与补盲。
fn electric_deer(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let deer = find(team, |p| name(p).contains("爵士鹿") || name(p).contains("波普路"))?;
    let charge = deer
        .input
        .skills
        .iter()
        .find(|s| matches!(s.name.as_str(), "过充电" | "电弧" | "下注"))?;
    let rotation: Vec<&ResolvedPet> = active(team)
        .filter(|p| p.input.slot != deer.input.slot)
        .filter(|p| skill_has_tag(p, "switch_self") || skill_has_tag(p, "priority"))
        .collect();
    if rotation.is_empty() {
        return None;
    }

    let mut core = vec![member(
        deer,
        "payoff",
        vec![format!(
            "爵士鹿轮转叠层后起爆（核心攻击技：{}；引擎未导出层数阈值，按静态伤害口径）",
            charge.name
        )],
    )];
    for p in rotation.iter().take(3) {
        core.push(member(
            p,
            "support",
            vec![format!(
                "轮转/抢回合（{}）",
                p.input
                    .skills
                    .iter()
                    .filter(|s| {
                        let key = if s.uid.is_empty() { s.name.as_str() } else { s.uid.as_str() };
                        crate::tags::skill_tags(key)
                            .iter()
                            .any(|t| t == "switch_self" || t == "priority")
                    })
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join("/")
            )],
        ));
    }

    let mut notes = vec![
        "电鹿的层数是引擎状态，不是静态面板：报告只按当前速度/伤害给建议，不推算未发生的层数"
            .to_string(),
        "轮转期怕能量被压：不要在没拿到聚能窗口时强行起爆".to_string(),
    ];
    if rotation.len() < 2 {
        notes.push("轮转位只有 1 只：被针对换人后电鹿很难再拿到安全上场回合".to_string());
    }
    if !active(team).any(|p| skill_has_tag(p, "hazard_clear")) {
        notes.push("全队没有倾泻/清印记：打星陨/毒队要抢在印记堆高前解决".to_string());
    }

    Some(TeamPackageOut {
        id: ELECTRIC_DEER.to_string(),
        name: "电鹿轮转".to_string(),
        confidence: if rotation.len() >= 2 { 0.85 } else { 0.7 },
        core,
        locked_slots: vec![deer.input.slot],
        locked_skills: vec![lock_skill(
            deer,
            &charge.name,
            "电鹿的叠层/起爆核心技能：移除后轮转收益失去兑现手段",
        )],
        win_condition:
            "靠队友轮转抢安全回合，让爵士鹿反复上场叠层；层数起来后用高威力电系技能起爆，把轮转优势兑现成减员"
                .to_string(),
        notes,
        missing: Vec::new(),
    })
}

/// 水核：水灵润泽 → 彩蝶鲨贮藏/天洪；水系双核 + 联防摔炮。
fn water_core(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let ling = find(team, |p| name(p).contains("水灵"))?;
    let shark = find(team, |p| name(p).contains("彩蝶鲨"))?;
    if ling.input.slot == shark.input.slot {
        return None;
    }
    let mut core = vec![
        member(
            ling,
            "enabler",
            if has_skill(ling, "润泽") {
                rule_evidence(ling, "skill", "润泽")
            } else {
                vec!["水灵：水系铺场/润泽位".to_string()]
            },
        ),
        member(
            shark,
            "payoff",
            vec!["彩蝶鲨：贮藏/天洪收尾（水系高威力位）".to_string()],
        ),
    ];
    let mut locked_skills = Vec::new();
    if has_skill(ling, "润泽") {
        locked_skills.push(lock_skill(
            ling,
            "润泽",
            "水核的铺场技能：移除后彩蝶鲨的高威力窗口变窄",
        ));
    }
    if let Some(support) = active(team)
        .filter(|p| p.input.slot != ling.input.slot && p.input.slot != shark.input.slot)
        .find(|p| skill_has_tag(p, "switch_self") || skill_has_tag(p, "hazard_clear"))
    {
        core.push(member(
            support,
            "support",
            vec!["水系轮转/清印记位".to_string()],
        ));
    }

    Some(TeamPackageOut {
        id: WATER_CORE.to_string(),
        name: "水核".to_string(),
        confidence: 0.82,
        core,
        locked_slots: vec![ling.input.slot, shark.input.slot],
        locked_skills,
        win_condition:
            "水灵先铺润泽/水系压制，彩蝶鲨用贮藏叠威力后以天洪收尾；中间靠联防摔炮换状态"
                .to_string(),
        notes: vec![
            "水核怕草/电系高速压制：不要把水灵和彩蝶鲨同时暴露给同一只克制手".to_string(),
        ],
        missing: Vec::new(),
    })
}

/// 翼王轮转：霹雳迪迪 + 圣羽翼王，双迅捷抢回合。
fn wing_rotation(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let didi = find(team, |p| name(p).contains("霹雳迪迪"))?;
    let wing = find(team, |p| name(p).contains("圣羽翼王"))?;
    if didi.input.slot == wing.input.slot {
        return None;
    }
    let mut locked_skills = Vec::new();
    if has_skill(wing, "伺机而动") {
        locked_skills.push(lock_skill(
            wing,
            "伺机而动",
            "翼王迅捷启动件：移除后抢占回合的节奏断档",
        ));
    }
    Some(TeamPackageOut {
        id: WING_ROTATION.to_string(),
        name: "翼王轮转".to_string(),
        confidence: 0.8,
        core: vec![
            member(
                didi,
                "support",
                vec!["霹雳迪迪：轮转/落雷压制，给翼王创造入场窗口".to_string()],
            ),
            member(
                wing,
                "payoff",
                vec!["圣羽翼王：迅捷入场后靠疾风连袭/水花四溅收尾".to_string()],
            ),
        ],
        locked_slots: vec![didi.input.slot, wing.input.slot],
        locked_skills,
        win_condition:
            "用迪迪与翼王的迅捷/轮转反复抢回合，避开不利对位；长线运营把对手的联防资源磨掉后由翼王收尾"
                .to_string(),
        notes: vec![
            "这套是轮转运营，不是单核强化：不要把翼王当唯一终端，迪迪的落雷/色散同样要吃回合"
                .to_string(),
        ],
        missing: Vec::new(),
    })
}

/// 巨灵石 + 咔咔鸟：巨灵石清能量创造启动条件，咔咔鸟羽化加速后音波弹压制。
fn giant_lizard(team: &[ResolvedPet]) -> Option<TeamPackageOut> {
    let rock = find(team, |p| name(p).contains("巨灵石"))?;
    let bird = find(team, |p| name(p).contains("咔咔鸟"))?;
    if rock.input.slot == bird.input.slot {
        return None;
    }
    let mut locked_skills = Vec::new();
    if has_skill(bird, "羽化加速") {
        locked_skills.push(lock_skill(
            bird,
            "羽化加速",
            "咔咔鸟的启动件：移除后迅捷/音波弹节奏断档",
        ));
    }
    Some(TeamPackageOut {
        id: GIANT_LIZARD.to_string(),
        name: "巨灵石启动".to_string(),
        confidence: 0.8,
        core: vec![
            member(
                rock,
                "enabler",
                vec!["巨灵石：大威力技能清空对手能量，制造启动窗口".to_string()],
            ),
            member(
                bird,
                "payoff",
                vec!["咔咔鸟：羽化加速后靠音波弹/飞箭连续压制".to_string()],
            ),
        ],
        locked_slots: vec![rock.input.slot, bird.input.slot],
        locked_skills,
        win_condition:
            "巨灵石先用地震/魔能爆清对手能量，咔咔鸟随即羽化加速启动，靠音波弹把对手压进换人/阵亡节奏；残局由火羽或冠蜥接手"
                .to_string(),
        notes: vec![
            "启动链怕对手先手秒杀咔咔鸟：巨灵石的能量压制没打出来时不要硬切".to_string(),
        ],
        missing: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AnalysisConfig, LineupPetInput, SkillInput};
    use crate::profile::resolve_team;
    use team_advisor::StatsLite;

    fn pet(
        slot: usize,
        name: &str,
        trait_name: &str,
        types: &[&str],
        skills: &[&str],
    ) -> LineupPetInput {
        LineupPetInput {
            slot,
            form_uid: format!("form_{slot}"),
            pet_name: name.to_string(),
            types: types.iter().map(|s| s.to_string()).collect(),
            base_stats: StatsLite {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            trait_name: Some(trait_name.to_string()),
            skills: skills
                .iter()
                .map(|name| SkillInput {
                    name: name.to_string(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    fn detect(team: Vec<LineupPetInput>) -> Vec<TeamPackageOut> {
        let resolved = resolve_team(&team, &AnalysisConfig::default());
        super::detect(&resolved)
    }

    #[test]
    fn detects_full_poison_package_and_locks_three_core_slots() {
        let out = detect(vec![
            pet(0, "裘卡", "蚀刻", &["poison"], &[]),
            pet(1, "翡翠水母", "扩散侵蚀", &["water", "poison"], &[]),
            pet(2, "厉毒修萝", "侵蚀", &["poison"], &[]),
        ]);
        let poison = out.iter().find(|p| p.id == POISON).expect("毒队应识别");
        assert_eq!(poison.confidence, 0.92);
        assert_eq!(poison.locked_slots, vec![0, 1, 2]);
        assert!(poison.missing.is_empty());
        assert!(poison
            .core
            .iter()
            .any(|m| m.pet == "裘卡" && m.role == "carrier"));
        assert!(poison
            .core
            .iter()
            .any(|m| m.pet == "厉毒修萝" && m.role == "payoff"));
        assert!(poison.win_condition.contains("毒印"));
    }

    #[test]
    fn partial_poison_is_not_reported_as_full_package() {
        let out = detect(vec![
            pet(0, "裘卡", "蚀刻", &["poison"], &[]),
            pet(1, "厉毒修萝", "侵蚀", &["poison"], &[]),
        ]);
        let poison = out
            .iter()
            .find(|p| p.id == POISON)
            .expect("2/3 也应给出缺件包");
        assert!(poison.confidence < 0.9);
        assert!(poison.missing.iter().any(|m| m.contains("水母")));
    }

    #[test]
    fn detects_wolf_frost_and_locks_frost_skill() {
        let out = detect(vec![
            pet(0, "卡瓦重", "诈死", &["ground"], &["速冻"]),
            pet(1, "银月狼王", "铭记于月亮", &["dark"], &[]),
        ]);
        let wolf = out
            .iter()
            .find(|p| p.id == WOLF_FROST)
            .expect("狼王速冻应识别");
        assert!(wolf.locked_slots.contains(&0));
        assert!(wolf.locked_slots.contains(&1));
        assert!(wolf
            .locked_skills
            .iter()
            .any(|l| l.slot == 0 && l.skill == "速冻"));
        assert!(wolf.win_condition.contains("-20") || wolf.win_condition.contains("280"));
    }

    #[test]
    fn detects_dragon_might_and_locks_longwei() {
        let out = detect(vec![
            pet(0, "寂灭骨龙", "不朽", &["dragon"], &["龙威"]),
            pet(1, "音速犬", "专注力", &["fire"], &["流星火雨"]),
            pet(2, "圣剑-Ⅹ", "正位宝剑", &["machine"], &["齿轮切开"]),
        ]);
        let pkg = out
            .iter()
            .find(|p| p.id == DRAGON_MIGHT)
            .expect("龙威队应识别");
        assert_eq!(pkg.locked_slots, vec![0]);
        assert!(pkg
            .locked_skills
            .iter()
            .any(|l| l.slot == 0 && l.skill == "龙威"));
        assert!(pkg.core.iter().filter(|m| m.role == "payoff").count() >= 2);
    }

    #[test]
    fn detects_snow_weather_and_locks_dongzhi() {
        let out = detect(vec![
            pet(0, "尖嘴狐仙", "灵魂灼伤", &["ice"], &["冬至"]),
            pet(1, "雪影娃娃", "捉迷藏", &["ice"], &["暴风雪"]),
            pet(2, "卡瓦重", "诈死", &["ground"], &["冬至"]),
        ]);
        let pkg = out
            .iter()
            .find(|p| p.id == SNOW_WEATHER)
            .expect("雪天应识别");
        assert!(pkg.locked_slots.contains(&0));
        assert!(pkg.locked_slots.contains(&2));
        assert_eq!(
            pkg.locked_skills.iter().filter(|l| l.skill == "冬至").count(),
            2
        );
    }

    #[test]
    fn detects_electric_deer_with_rotation_support() {
        let out = detect(vec![
            pet(0, "爵士鹿", "蓄电池", &["electric"], &["过充电", "下注"]),
            pet(1, "绒光优优", "哨兵", &["light"], &["遁地"]),
        ]);
        let pkg = out
            .iter()
            .find(|p| p.id == ELECTRIC_DEER)
            .expect("电鹿轮转应识别");
        assert_eq!(pkg.locked_slots, vec![0]);
        assert!(pkg
            .locked_skills
            .iter()
            .any(|l| l.slot == 0 && l.skill == "过充电"));
    }

    #[test]
    fn detects_water_core_and_wing_rotation_and_giant_lizard() {
        let water = detect(vec![
            pet(0, "水灵", "润泽", &["water"], &["润泽"]),
            pet(1, "彩蝶鲨", "贮藏", &["water"], &["天洪"]),
        ]);
        assert!(water.iter().any(|p| p.id == WATER_CORE));

        let wing = detect(vec![
            pet(0, "霹雳迪迪", "安可", &["electric"], &[]),
            pet(1, "圣羽翼王", "迅捷", &["flying"], &["伺机而动"]),
        ]);
        assert!(wing.iter().any(|p| p.id == WING_ROTATION));

        let giant = detect(vec![
            pet(0, "巨灵石", "石天平", &["rock"], &[]),
            pet(1, "咔咔鸟", "咔咔冲刺", &["flying"], &["羽化加速"]),
        ]);
        assert!(giant.iter().any(|p| p.id == GIANT_LIZARD));
    }

    #[test]
    fn unrelated_team_has_no_package() {
        let out = detect(vec![
            pet(0, "迪莫", "最好的伙伴", &["light"], &[]),
            pet(1, "星光狮", "电流刺激", &["electric"], &[]),
        ]);
        assert!(out.is_empty());
    }
}
