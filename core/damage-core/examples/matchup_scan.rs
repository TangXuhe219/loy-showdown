//! 对阵扫描：给定双方阵容，列出「招式 × 目标」的克制倍率与显示威力取整候选，
//! 找出能把「中间取整规则」区分开的组合（本文件只做诊断输出，不进生产链路）。
//!
//! 用法：cargo run -p damage-core --example matchup_scan

use damage_core::element_type::ElementType;
use damage_core::type_chart::full_type_chart;

struct Pet {
    name: &'static str,
    elements: &'static [&'static str],
    skills: &'static [(&'static str, i32, &'static str, bool)], // 名称, 威力, 属性, 是否物理
}

const SMALL: &[Pet] = &[
    Pet { name: "魔力猫", elements: &["grass"], skills: &[("藤绞",80,"grass",true),("仙人掌刺击",150,"grass",true)] },
    Pet { name: "帕帕斯卡", elements: &["machine","flying"], skills: &[("传感器",20,"machine",true),("齿轮扭矩",70,"machine",true),("鹰爪",60,"flying",true)] },
    Pet { name: "罗隐", elements: &["ground","dark"], skills: &[("蝙蝠",65,"dark",true),("地刺",90,"ground",true),("彼岸之手",150,"dark",true)] },
    Pet { name: "火神", elements: &["fire"], skills: &[("吹火",50,"fire",true),("火焰切割",100,"fire",true),("火云车",140,"fire",true)] },
    Pet { name: "绒仙子", elements: &["light","bug"], skills: &[("虫网",30,"bug",false),("脉冲光线",40,"light",false)] },
    Pet { name: "龙鱼", elements: &["water","dragon"], skills: &[("龙炮",100,"dragon",true),("天洪",150,"water",false)] },
];

const MAIN: &[Pet] = &[
    Pet { name: "迪莫", elements: &["light"], skills: &[("棘突",100,"grass",false),("火焰箭",80,"fire",true),("潮涌",80,"water",true),("冰爪",80,"ice",true)] },
    Pet { name: "罗隐", elements: &["ground","dark"], skills: &[("先发制人",55,"normal",true),("地陷",80,"ground",true),("地刺",90,"ground",true),("蝙蝠",65,"dark",true)] },
    Pet { name: "石石", elements: &["ground"], skills: &[("鬼火",30,"ghost",false)] },
    Pet { name: "晶石蜗", elements: &["light","ground"], skills: &[("闪光冲击",100,"light",true)] },
    Pet { name: "蝎子王", elements: &["dark","ground"], skills: &[("扬尘",80,"ground",true)] },
    Pet { name: "酷拉", elements: &["electric"], skills: &[("闪击折返",45,"electric",true),("阻断",75,"normal",false),("电弧",80,"electric",true)] },
];

fn elems(list: &[&str]) -> Vec<ElementType> {
    list.iter().map(|s| ElementType::from_name(s).expect("属性名合法")).collect()
}

fn scan(attackers: &[Pet], defenders: &[Pet], label: &str) {
    let chart = full_type_chart();
    println!("\n===== {label} =====");
    let mut rows: Vec<(f64, String)> = Vec::new();
    for a in attackers {
        let a_el = elems(a.elements);
        for d in defenders {
            let d_el = elems(d.elements);
            for (sk, power, el, phys) in a.skills {
                let se = ElementType::from_name(el).expect("技能属性合法");
                let stab = if a_el.contains(&se) { 1.25 } else { 1.0 };
                let tm = chart.multiplier_against(se, &d_el);
                let exact = *power as f64 * stab * tm;
                let frac = exact - exact.floor();
                // 只有 .5 才能区分 round / floor
                let discriminating = (frac - 0.5).abs() < 1e-9;
                let tag = if discriminating { "★判别" } else { "" };
                rows.push((
                    if discriminating { 0.0 } else { 1.0 },
                    format!(
                        "{tag} {}({}) {} ×{} STAB{} 克{:.2} => 精确 {:.2} | round {} / floor {} | 目标 {}",
                        a.name, if *phys {"物"} else {"魔"}, sk, power, stab, tm, exact,
                        (exact + 0.5).floor(), exact.floor(), d.name
                    ),
                ));
            }
        }
    }
    rows.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
    for (_, line) in rows { println!("{line}"); }
}

fn main() {
    scan(SMALL, MAIN, "小号 → 大号");
    scan(MAIN, SMALL, "大号 → 小号");
}
