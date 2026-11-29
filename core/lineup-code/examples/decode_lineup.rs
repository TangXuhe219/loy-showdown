//! 解码阵容码为可读结构（诊断用）：宠物/baseConf/技能/个体/性格/血脉/魔法。
use loy_showdown_lineup_code::codec::decode_lineup_code;
use loy_showdown_lineup_code::comment::{parse_pet_names_from_comment, parse_skill_names_from_comment};

fn main() {
    let arg = std::env::args().nth(1).expect("用法: decode_lineup <阵容码 或 文件路径>");
    let code = if std::path::Path::new(&arg).is_file() {
        std::fs::read_to_string(&arg).expect("读文件")
    } else {
        arg
    };
    let names = parse_pet_names_from_comment(&code);
    let skills = parse_skill_names_from_comment(&code);
    let Some(decoded) = decode_lineup_code(&code) else {
        eprintln!("解码失败");
        return;
    };
    println!("{decoded:#?}");
    println!("--- 备注宠物名 ---\n{names:?}");
    println!("--- 备注技能 ---\n{skills:?}");
    // 逐宠物还原
    for (i, pet) in decoded.pets.iter().enumerate() {
        println!("[{i}] {pet:?}");
    }
}
