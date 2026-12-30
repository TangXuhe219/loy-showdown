use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 稀兽花宝 — 根据自身血脉入场触发 18 种不同效果。
///
/// 数值真源 = 官方描述文本（种子库 `traits.description`）。两条走**能力等级 buff**
/// 通道（而非 trait_buffs 标记，否则全引擎无消费方 ⇒ 效果不生效）：
/// - 普通血脉：技能威力 +40 → `Typed{Power}` 4 层（每层 +10 固定威力，
///   消费点 [crate::models::pet_battle_state::PetBattleState::buff_power_flat_delta]）
/// - 恶血脉：吸血 50% → `Typed{Vampirism}` 5 层（每层 +10%，
///   消费点 [crate::models::pet_battle_state::PetBattleState::life_steal_rate]）
/// 与参考端 `TypedBuffKey(BuffType.power/vampirism)` 同键，可与同类来源叠层。
pub struct XiShouHuaBaoTrait;

impl Trait for XiShouHuaBaoTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let element = match ctx.get_bloodline_element(side_idx, _pet_idx) {
            Some(e) => e,
            None => return,
        };
        if ctx.get_bloodline_type(side_idx, _pet_idx).unwrap_or_default() != "type" { return; }
        let opponent = ctx.opponent_index(side_idx);
        match element.as_str() {
            "electric" => ctx.apply_buff(side_idx, "speed", ctx.battle_rules().param_i32(366, 10)),
            "light" => ctx.apply_buff(side_idx, "magicAttack", ctx.battle_rules().param_i32(371, 8)),
            "ice" => ctx.add_status(opponent, StatusType::Freeze, ctx.battle_rules().param_i32(362, 2)),
            "normal" => ctx.apply_buff(side_idx, "power", ctx.battle_rules().param_i32(372, 4)),
            "bug" => ctx.apply_buff(opponent, "defense", -ctx.battle_rules().param_i32(373, 8)),
            "flying" => ctx.add_trait_buff(side_idx, "hitCount", ctx.battle_rules().param_i32(712, 3)),
            "ghost" => ctx.lose_energy(opponent, ctx.battle_rules().param_i32(379, 2)),
            "grass" => { let heal = (ctx.get_max_hp(side_idx) as f64 * ctx.battle_rules().param_f64(97, 0.20)) as i32; ctx.heal(side_idx, heal); }
            "water" => ctx.add_trait_buff(side_idx, "costReduction", ctx.battle_rules().param_i32(365, 2)),
            "cute" => { ctx.apply_buff(opponent, "attack", -ctx.battle_rules().param_i32(374, 6)); ctx.apply_buff(opponent, "magicAttack", -ctx.battle_rules().param_i32(375, 6)); }
            "dragon" => ctx.apply_buff(opponent, "magicDefense", -ctx.battle_rules().param_i32(376, 8)),
            "poison" => ctx.add_status(opponent, StatusType::Poison, ctx.battle_rules().param_i32(363, 2)),
            "ground" => { ctx.apply_buff(opponent, "speed", -ctx.battle_rules().param_i32(377, 6)); ctx.add_trait_buff(opponent, "hitCount", -ctx.battle_rules().param_i32(378, 3)); }
            "phantom" => ctx.add_mark(opponent, MarkType::Meteor, ctx.battle_rules().param_i32(361, 2)),
            "dark" => ctx.apply_buff(side_idx, "vampirism", ctx.battle_rules().param_i32(367, 5)),
            "machine" => { ctx.apply_buff(side_idx, "defense", ctx.battle_rules().param_i32(368, 6)); ctx.apply_buff(side_idx, "magicDefense", ctx.battle_rules().param_i32(369, 6)); }
            "fire" => ctx.add_status(opponent, StatusType::Burn, ctx.battle_rules().param_i32(364, 6)),
            "fighting" => ctx.apply_buff(side_idx, "attack", ctx.battle_rules().param_i32(370, 8)),
            _ => {}
        }
    }
}
