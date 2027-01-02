//! Optional S6 extension. All numbers come from the host at the same boundary as
//! the existing versioned rules. Skill fields and leader panels remain catalogue inputs.
use crate::balance::BattleRules;
use std::sync::Arc;
pub(crate) mod leaders;

macro_rules! slots {
    ($idx:ident, $schema:ident, $field:ident, $ty:ty, $($id:ident => ($name:literal, $min:expr, $max:expr)),+ $(,)?) => {
        #[repr(usize)]
        #[derive(Clone, Copy, Debug)]
        pub(crate) enum $idx { $($id),+ }
        pub const $schema: &[(&str, $ty, $ty)] = &[$(($name, $min, $max)),+];
        impl std::ops::Index<$idx> for Season {
            type Output = $ty;
            fn index(&self, key: $idx) -> &$ty { &self.$field[key as usize] }
        }
    }
}

slots!(I, INTEGERS, ints, i32,
    Swarm => ("s6.网布窥天.swarm", 1, 10000),
    Front => ("s6.向心加速度.front", 1, 32),
    Transmission => ("s6.向心加速度.transmission", 1, 10000),
    Spin => ("s6.向心加速度.spin", 1, 10000),
    Discount => ("s6.向心加速度.discount", 1, 10000),
    Whale => ("s6.鲸涛.whale", 1, 10000),
    Short => ("s6.共鸣拟态.short", 1, 10000),
    Long => ("s6.同调拟态.long", 1, 10000),
    Reference => ("s6.孤岛放逐.reference", 1, 10000),
    Photo => ("s6.菌丝领主.photo", 1, 10000),
    Spirit => ("s6.亡灵头纱.spirit", 1, 10000),
    Powder => ("s6.花羽粉.powder", 1, 10000),
    Burn => ("s6.血与火之诗.burn", 1, 10000),
    Meal => ("s6.霸王餐.meal", 0, 10000),
    MealTurns => ("s6.霸王餐.meal_turns", 1, 10000),
    Flash => ("s6.灵光一闪.flash", 1, 32),
    Cap => ("s6.伏击.cap", 1, 10000),
    Cheap => ("s6.伏击.cheap", 0, 10000),
    Repeat => ("s6.伏击.repeat", 1, 32),
    Roar => ("s6.虎啸.roar", 1, 10000),
    RoarHits => ("s6.虎啸.roar_hits", 1, 32),
    OathHits => ("s6.骑士誓言.oath_hits", 1, 32),
    Oath => ("s6.骑士誓言.oath", 1, 10000),
    Wing => ("s6.段折翼.wing", 1, 10000),
    Fin => ("s6.反折鳍.fin", 1, 10000),
    Loss => ("s6.饮鸩止渴.loss", 1, 10000),
    DeathPoison => ("s6.饮鸩止渴.death_poison", 1, 10000),
    Memory => ("s6.诞生时的记忆.memory", 1, 10000),
    Drain => ("s6.致：未来.drain", 1, 10000),
    Delay => ("s6.致：未来.delay", 1, 10000),
    Restore => ("s6.致：未来.restore", 1, 10000),
    Kite => ("s6.纸鸢乘风.kite", 1, 10000),
    Puff => ("s6.膨化.puff", 1, 10000),
    Steps => ("s6.交叉步法.steps", 1, 32),
    Skate => ("s6.交叉步法.skate", 1, 10000),
    Wool => ("s6.团毛球.wool", 1, 10000),
    Knit => ("s6.理毛线.knit", 1, 10000),
    KnitBonus => ("s6.理毛线.knit_bonus", 1, 10000),
    Threshold => ("s6.甜味信息素.threshold", 1, 10000),
    Reward => ("s6.甜味信息素.reward", 1, 10000),
    Prison => ("s6.画地为牢.prison", 1, 10000),
    Thorn => ("s6.蜷缩.thorn", 1, 10000),
    Crash => ("s6.全力撞击.crash", 1, 10000),
    Shake => ("s6.摇晃.shake", 1, 10000),
    Lantern => ("s6.灯笼果.lantern", 1, 10000),
    Sugar => ("s6.糖酵解.sugar", 1, 10000),
    Spread => ("s6.自体传播.spread", 1, 10000),
    Tornado => ("s6.火龙卷.tornado", 1, 10000),
    Hot => ("s6.热失控.hot", 1, 10000),
    Reignite => ("s6.复燃.reignite", 1, 10000),
    Dive => ("s6.跳水.dive", 1, 10000),
    Pulse => ("s6.高能脉冲.pulse", 1, 10000),
    Scan => ("s6.扫描.scan", 1, 10000),
    Grating => ("s6.感光.grating", 1, 10000),
    FieldCd => ("s6.力场护盾.field_cd", 1, 10000),
    Stone => ("s6.投石.stone", 1, 10000),
    Mud => ("s6.土壤液化.mud", 1, 10000),
    Snow => ("s6.雪迷.snow", 1, 10000),
    HeavySnow => ("s6.雪迷.heavy_snow", 1, 10000),
    Dragon => ("s6.龙之传承.dragon", 1, 10000),
    Induce => ("s6.感应起电.induce", 1, 10000),
    Necrosis => ("s6.坏死.necrosis", 1, 10000),
    Venom => ("s6.绝情蛊.venom", 1, 10000),
    VenomMark => ("s6.绝情蛊.venom_mark", 1, 10000),
    PerPoison => ("s6.万毒鸩羽.per_poison", 1, 10000),
    PerMark => ("s6.万毒鸩羽.per_mark", 1, 10000),
    Mist => ("s6.花香瘴.mist", 1, 10000),
    MistMark => ("s6.花香瘴.mist_mark", 1, 10000),
    Erode => ("s6.破溃.erode", 1, 32),
    SniffLimit => ("s6.嗅迹.sniff_limit", 0, 10000),
    Sniff => ("s6.嗅迹.sniff", 1, 10000),
    Fixed => ("s6.捕捉足.fixed", 1, 10000),
    Rerolls => ("s6.群飞.rerolls", 1, 32),
    Unite => ("s6.合劲.unite", 1, 10000),
    UniteEnergy => ("s6.合劲.unite_energy", 1, 10000),
    Chop => ("s6.下劈.chop", 1, 10000),
    Rose => ("s6.玫瑰斩.rose", 1, 32),
    Salute => ("s6.敬礼.salute", 1, 10000),
    Success => ("s6.敬礼.success", 1, 10000),
    Wind => ("s6.御风.wind", 1, 10000),
    WindCounter => ("s6.御风.wind_counter", 1, 10000),
    Cold => ("s6.风寒.cold", 1, 10000),
    Child => ("s6.梦回童年.child", 1, 10000),
    Slap => ("s6.巴掌.slap", 1, 10000),
    SlapMoe => ("s6.巴掌.slap_moe", 1, 10000),
    Yarn => ("s6.毛线团.yarn", 1, 10000),
    YarnMoe => ("s6.毛线团.yarn_moe", 1, 10000),
    Eager => ("s6.跃跃欲试.eager", 1, 10000),
    EagerCounter => ("s6.跃跃欲试.eager_counter", 1, 10000),
    EagerMoe => ("s6.跃跃欲试.eager_moe", 1, 10000),
    Flame => ("s6.墓地鬼火.flame", 1, 10000),
    FlameLoss => ("s6.墓地鬼火.flame_loss", 1, 10000),
    Unfinished => ("s6.未竟之念.unfinished", 1, 10000),
    Below => ("s6.未竟之念.below", 1, 10000),
    Wraith => ("s6.怨灵.wraith", 1, 10000),
    Compound => ("s6.复利.compound", 1, 10000),
    Debt => ("s6.追债.debt", 1, 10000),
    Uncertain => ("s6.测不准原理.uncertain", 1, 32),
    StarCostMin => ("s6.占星术.star_cost_min", 0, 10000),
    StarCostMax => ("s6.占星术.star_cost_max", 1, 10000),
    StarPowerMin => ("s6.占星术.star_power_min", 0, 10000),
    StarPowerMax => ("s6.占星术.star_power_max", 1, 10000),
    StarStep => ("s6.占星术.star_step", 1, 10000),
    Cancel => ("s6.光栅印记.cancel", 1, 10000),
    Charge => ("s6.共鸣.charge", 1, 32),
    Single => ("s6.散射.single", 1, 10000),
    Ghost => ("s6.魂飞魄散.ghost", 1, 10000),
);

slots!(F, RATES, rates, f64,
    Double => ("s6.鲸涛.double", 0.0, 10.0),
    Rescue => ("s6.救生员.rescue", 0.0, 1.0),
    Guard => ("s6.定向保护.guard", 0.0, 1.0),
    GuardCap => ("s6.定向保护.guard_cap", 0.0, 1.0),
    Echo => ("s6.共鸣拟态.echo", 0.0, 1.0),
    Echo2 => ("s6.同调拟态.echo2", 0.0, 1.0),
    Keel => ("s6.拖龙骨.keel", 0.0, 10.0),
    KeelMax => ("s6.拖龙骨.keel_max", 0.0, 1.0),
    Isle => ("s6.孤岛放逐.isle", 0.0, 10.0),
    Purge => ("s6.飞身刺.purge", 0.0, 10.0),
    Penalty => ("s6.虎啸.penalty", 0.0, 1.0),
    OathPenalty => ("s6.骑士誓言.oath_penalty", 0.0, 1.0),
    Poison => ("s6.饮鸩止渴.poison", 1e-05, 10.0),
    Pencil => ("s6.魔法彩铅.pencil", 0.0, 10.0),
    WoolHp => ("s6.团毛球.wool_hp", 0.0, 1.0),
    Curl => ("s6.蜷缩.curl", 0.0, 1.0),
    Leaf => ("s6.捕获叶.leaf", 0.0, 10.0),
    Glass => ("s6.玻璃珠.glass", 0.0, 1.0),
    Field => ("s6.力场护盾.field", 0.0, 1.0),
    FieldNext => ("s6.力场护盾.field_next", 0.0, 1.0),
    Sleep => ("s6.短休.sleep", 0.0, 1.0),
    Leech => ("s6.龙之突进.leech", 0.0, 1.0),
    Web => ("s6.结网.web", 0.0, 1.0),
    YarnShield => ("s6.毛线团.yarn_shield", 0.0, 1.0),
);

#[derive(Debug)]
pub struct Season {
    pub(super) ints: Box<[i32]>,
    pub(super) rates: Box<[f64]>,
}

impl Season {
    /// Validate a complete set of named rows before enabling any S6 hooks.
    pub fn load(ints: &[(&str, i32)], rates: &[(&str, f64)]) -> Result<Self, &'static str> {
        let values = Self {
            ints: crate::parameters::collect(INTEGERS, ints)?,
            rates: crate::parameters::collect(RATES, rates)?,
        };
        if values[I::StarCostMin] > values[I::StarCostMax]
            || values[I::StarPowerMin] > values[I::StarPowerMax]
        {
            return Err("inverted random interval");
        }
        Ok(values)
    }
}

impl BattleRules {
    /// Keep the pre-S6 layout, content hash and behaviour unless explicitly enabled.
    pub fn with_season6(mut self, season: Season) -> Result<Self, &'static str> {
        if self.version().is_none() || self.season6.is_some() {
            return Err("S6 requires a single versioned binding");
        }
        self.season6 = Some(Arc::new(season));
        Ok(self)
    }
}

#[cfg(test)]
mod tests;
