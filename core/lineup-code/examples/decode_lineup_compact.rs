//! 紧凑解码阵容码：i,base_conf_id,blood_id,nature_id,iv...,skills...
use loy_showdown_lineup_code::codec::decode_lineup_code;

fn main() {
    let arg = std::env::args().nth(1).expect("用法: decode_lineup_compact <文件路径>");
    let code = std::fs::read_to_string(&arg).expect("读文件");
    let Some(d) = decode_lineup_code(&code) else { eprintln!("解码失败"); return; };
    println!("version={} pet_num={} magic={:?} team_type={}", d.version, d.pet_num, d.magic_id, d.team_type);
    for (i, p) in d.pets.iter().enumerate() {
        println!(
            "{i}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            p.base_conf_id, p.blood_id, p.nature_id,
            p.iv_attributes.get(0).copied().unwrap_or(-1),
            p.iv_attributes.get(1).copied().unwrap_or(-1),
            p.iv_attributes.get(2).copied().unwrap_or(-1),
            p.skill_ids.get(0).copied().unwrap_or(0),
            p.skill_ids.get(1).copied().unwrap_or(0),
            p.skill_ids.get(2).copied().unwrap_or(0),
            p.skill_ids.get(3).copied().unwrap_or(0),
            p.pos_attr_type * 100 + p.neg_attr_type,
        );
    }
}
