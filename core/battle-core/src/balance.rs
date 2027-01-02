//! Versioned status parameters. Each layout requires a complete set of named rows.
use crate::models::battle_state::Weather;

use damage_core::{ElementType, type_chart::TypeMatrix};
use sha2::{Digest, Sha256};

macro_rules! slots {
    ($kind:ident, $keys:ident, $meta:ident, $t:ty, $($variant:ident => ($name:literal, $unit:literal, $min:expr, $max:expr)),+ $(,)?) => {
        #[repr(usize)]
        enum $kind { $($variant),+ }
        const $keys: [&str; [$($name),+].len()] = [$($name),+];
        const $meta: [(&str, $t, $t); $keys.len()] = [$(($unit, $min, $max)),+];
    };
}

slots!(IntSlot, INT_KEYS, INTS, i32,
    FreezeStacks => ("weather.snow.freeze_stacks", "stacks", 1, 10_000),
    BurnDecayDivisor => ("status.burn_decay_divisor", "divisor", 1, 10_000),
    PoisonBaseTicks => ("status.poison_base_ticks", "ticks", 1, 99),
);
slots!(RateSlot, RATE_KEYS, RATES, f64,
    ParasiteTickDamage => ("status.parasite_tick_damage", "hp_fraction", 0.0, 1.0),
    BurnTickDamage => ("status.burn_tick_damage", "hp_fraction", 0.0, 1.0),
    PoisonTickDamage => ("status.poison_tick_damage", "hp_fraction", 0.0, 1.0),
);

#[derive(Clone, Copy)]
#[repr(usize)]
pub(crate) enum StatusAmount {
    IcePoint,
    IcePointCounter,
    Ignite,
    PoisonSpore,
    Sneeze,
    Spore,
    IceSeal,
}

pub const STATUS_FIELDS: [&str; 7] = [
    "skill.ice_point.freeze",
    "skill.ice_point.freeze_counter",
    "skill.ignite.burn",
    "skill.poison_spore.poison",
    "skill.sneeze.freeze",
    "skill.spore.parasite",
    "trait.ice_seal.freeze",
];

const ORIGINAL_AMOUNTS: [i32; STATUS_FIELDS.len()] = [5, 5, 10, 5, 1, 3, 1];

/// Portable identity. The human-readable version is checked separately.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RulesIdentity {
    pub layout: [u8; 32],
    pub content: [u8; 32],
}

fn field(hash: &mut Sha256, bytes: &[u8]) {
    hash.update((bytes.len() as u64).to_le_bytes());
    hash.update(bytes);
}

fn canonical(v: f64) -> [u8; 8] {
    if v == 0.0 { 0.0_f64.to_le_bytes() } else { v.to_le_bytes() }
}

#[derive(Debug)]
pub struct BattleRules {
    version: Option<String>,
    pub(crate) catalog_digest: Option<[u8; 32]>,
    parameters: Option<Box<crate::parameters::Parameters>>,
    pub(crate) season6: Option<std::sync::Arc<crate::season6::Season>>,
    matrix: Option<Box<TypeMatrix>>,
    amounts: Option<[i32; STATUS_FIELDS.len()]>,
    ints: [i32; INT_KEYS.len()],
    rates: [f64; RATE_KEYS.len()],
}

fn collect<T: Copy, const N: usize>(
    keys: &[&str; N],
    rows: &[(&str, T)],
    valid: impl Fn(usize, T) -> bool,
) -> Result<[T; N], &'static str> {
    let mut slots = [None; N];
    for &(key, value) in rows {
        let i = keys.iter().position(|&k| k == key).ok_or("unknown key or wrong type")?;
        if !valid(i, value) {
            return Err("out of range");
        }
        if slots[i].replace(value).is_some() {
            return Err("duplicate key");
        }
    }
    if slots.iter().any(Option::is_none) {
        return Err("missing key");
    }
    Ok(slots.map(Option::unwrap))
}

impl BattleRules {
    pub const LAYOUT: u32 = 4;
    pub const SNOW_KEY: &'static str = INT_KEYS[0];
    // Used only by the original, unversioned constructor.
    pub(crate) const UPSTREAM: Self = Self {
        version: None,
        catalog_digest: None,
        parameters: None,
        season6: None,
        amounts: None, matrix: None,
        ints: [Weather::SNOW_FREEZE_STACKS, 2, 1],
        rates: [0.02, 0.02, 0.03],
    };

    pub fn load(
        version: &str,
        layout: u32,
        values: &[(&str, i32)],
        rates: &[(&str, f64)],
    ) -> Result<Self, &'static str> {
        if version.is_empty() || version.trim() != version {
            return Err("invalid version");
        }
        if layout != Self::LAYOUT {
            return Err("layout mismatch");
        }
        let ints = collect(&INT_KEYS, values, |j, v| {
            let (_, min, max) = INTS[j];
            (min..=max).contains(&v)
        })?;
        let rates = collect(&RATE_KEYS, rates, |j, v| {
            let (_, min, max) = RATES[j];
            v.is_finite() && (min..=max).contains(&v)
        })?;
        Ok(Self { version: Some(version.to_owned()), catalog_digest: None, parameters: None, season6: None, ints, rates, amounts: None, matrix: None })
    }

    pub const MATRIX_LAYOUT: u32 = 5;

    /// Layout 5 requires all named status rows and all ordered type pairs.
    /// A failed matrix load never yields a status-only rules object.
    pub fn load_with_matrix(
        version: &str,
        layout: u32,
        values: &[(&str, i32)],
        rates: &[(&str, f64)],
        rows: &[(ElementType, ElementType, f64)],
    ) -> Result<Self, &'static str> {
        if layout != Self::MATRIX_LAYOUT {
            return Err("matrix layout mismatch");
        }
        let mut rules = Self::load(version, Self::LAYOUT, values, rates)?;
        rules.matrix = Some(Box::new(TypeMatrix::load(rows)?));
        Ok(rules)
    }

    pub fn type_matrix(&self) -> Option<&TypeMatrix> {
        self.matrix.as_deref()
    }

    pub fn layout(&self) -> u32 {
        if self.matrix.is_some() { Self::MATRIX_LAYOUT } else { Self::LAYOUT }
    }

    /// Bind the complete status extension before sharing this object.
    /// Versioned callers requesting the extension must supply every named row.
    pub fn with_status_amounts(mut self, rows: &[(&str, i32)]) -> Result<Self, &'static str> {
        if self.version.is_none() || self.amounts.is_some() {
            return Err("invalid status binding");
        }
        self.amounts = Some(collect(&STATUS_FIELDS, rows, |_, n| (1..=10_000).contains(&n))?);
        Ok(self)
    }

    pub(crate) fn status_amount(&self, slot: StatusAmount) -> i32 {
        match &self.amounts {
            Some(rows) => rows[slot as usize],
            None => ORIGINAL_AMOUNTS[slot as usize],
        }
    }

    /// Compute on the host boundary only, never inside a tick.
    pub fn identity(&self) -> RulesIdentity {
        let mut layout = Sha256::new();
        field(&mut layout, b"loy.rules.layout.v1");
        layout.update(self.layout().to_le_bytes());
        let mut rows = Vec::with_capacity(INT_KEYS.len() + RATE_KEYS.len());
        for (j, &key) in INT_KEYS.iter().enumerate() {
            let (unit, min, max) = INTS[j];
            rows.push((key, "i32", unit, min.to_le_bytes().to_vec(),
                max.to_le_bytes().to_vec(), self.ints[j].to_le_bytes().to_vec()));
        }
        for (j, &key) in RATE_KEYS.iter().enumerate() {
            let (unit, min, max) = RATES[j];
            rows.push((key, "f64", unit, canonical(min).to_vec(),
                canonical(max).to_vec(), canonical(self.rates[j]).to_vec()));
        }
        rows.sort_unstable_by_key(|row| row.0);
        for (key, kind, unit, min, max, _) in &rows {
            field(&mut layout, key.as_bytes());
            field(&mut layout, kind.as_bytes());
            field(&mut layout, unit.as_bytes());
            field(&mut layout, min);
            field(&mut layout, max);
        }
        if self.matrix.is_some() {
            field(&mut layout, b"type_matrix.attack_then_defend.f64.v1");
            field(&mut layout, &canonical(0.0));
            field(&mut layout, &canonical(100.0));
            for element in ElementType::ALL {
                field(&mut layout, element.name().as_bytes());
            }
        }
        if self.amounts.is_some() {
            field(&mut layout, b"status.stacks.i32.v1");
            field(&mut layout, &1_i32.to_le_bytes());
            field(&mut layout, &10_000_i32.to_le_bytes());
            for key in STATUS_FIELDS {
                field(&mut layout, key.as_bytes());
            }
        }
        if self.parameters.is_some() {
            field(&mut layout, crate::parameters::SCHEMA.as_bytes());
        }
        if self.season6.is_some() {
            field(&mut layout, b"battle.season6.v1.i32");
            for &(key, lo, hi) in crate::season6::INTEGERS {
                field(&mut layout, key.as_bytes());
                field(&mut layout, &lo.to_le_bytes());
                field(&mut layout, &hi.to_le_bytes());
            }
            field(&mut layout, b"battle.season6.v1.f64");
            for &(key, lo, hi) in crate::season6::RATES {
                field(&mut layout, key.as_bytes());
                field(&mut layout, &canonical(lo));
                field(&mut layout, &canonical(hi));
            }
        }
        if self.catalog_digest.is_some() { field(&mut layout, b"battle.catalog.v1"); }
        let layout: [u8; 32] = layout.finalize().into();
        let mut content = Sha256::new();
        field(&mut content, b"loy.rules.content.v1");
        content.update(layout);
        for (_, _, _, _, _, value) in rows {
            field(&mut content, &value);
        }
        if let Some(matrix) = self.type_matrix() {
            for attack in ElementType::ALL {
                for defend in ElementType::ALL {
                    field(&mut content, &canonical(matrix.get(attack, defend)));
                }
            }
        }
        if let Some(amounts) = self.amounts {
            for value in amounts {
                field(&mut content, &value.to_le_bytes());
            }
        }
        if let Some(values) = &self.parameters {
            for value in &values.ints { content.update(value.to_le_bytes()); }
            for &value in &values.rates { content.update(canonical(value)); }
        }
        if let Some(season) = &self.season6 {
            for value in &season.ints { content.update(value.to_le_bytes()); }
            for &value in &season.rates { content.update(canonical(value)); }
        }
        if let Some(digest) = self.catalog_digest { content.update(digest); }
        RulesIdentity { layout, content: content.finalize().into() }
    }

    /// Fail closed when the host cannot reconstruct an explicitly pinned version.
    pub fn verify(&self, version: &str, expected: RulesIdentity) -> Result<(), &'static str> {
        if self.version() != Some(version) {
            return Err("version mismatch");
        }
        let actual = self.identity();
        if actual.layout != expected.layout {
            return Err("layout identity mismatch");
        }
        if actual.content != expected.content {
            return Err("content identity mismatch");
        }
        Ok(())
    }

    pub fn version(&self) -> Option<&str> {
        self.version.as_deref()
    }

    #[inline]
    pub fn snow_freeze_stacks(&self) -> i32 {
        self.ints[IntSlot::FreezeStacks as usize]
    }

    #[inline]
    pub fn burn_decay_divisor(&self) -> i32 {
        self.ints[IntSlot::BurnDecayDivisor as usize]
    }

    #[inline]
    pub fn poison_base_ticks(&self) -> i32 {
        self.ints[IntSlot::PoisonBaseTicks as usize]
    }

    #[inline]
    pub fn parasite_tick_damage(&self) -> f64 {
        self.rates[RateSlot::ParasiteTickDamage as usize]
    }

    #[inline]
    pub fn burn_tick_damage(&self) -> f64 {
        self.rates[RateSlot::BurnTickDamage as usize]
    }

    #[inline]
    pub fn poison_tick_damage(&self) -> f64 {
        self.rates[RateSlot::PoisonTickDamage as usize]
    }
}

#[cfg(test)]
pub(crate) fn sample(
    version: &str,
    snow: i32,
    changed: &str,
    rate: f64,
    amount: i32,
) -> BattleRules {
    let mut ints = std::array::from_fn::<_, { INT_KEYS.len() }, _>(|j| {
        (INT_KEYS[j], BattleRules::UPSTREAM.ints[j])
    });
    ints[IntSlot::FreezeStacks as usize].1 = snow;
    let mut rates = std::array::from_fn::<_, { RATE_KEYS.len() }, _>(|j| {
        (RATE_KEYS[j], BattleRules::UPSTREAM.rates[j])
    });
    if !changed.is_empty() {
        rates.iter_mut().find(|r| r.0 == changed).unwrap().1 = rate;
        if amount > 0 {
            let slot = match changed {
                "status.burn_tick_damage" => IntSlot::BurnDecayDivisor,
                "status.poison_tick_damage" => IntSlot::PoisonBaseTicks,
                _ => panic!("no paired integer for {changed}"),
            };
            ints[slot as usize].1 = amount;
        }
    }
    BattleRules::load(version, BattleRules::LAYOUT, &ints, &rates).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_require_complete_typed_rows() {
        let l = BattleRules::LAYOUT;
        let mut ints = INT_KEYS.map(|k| (k, 1));
        let mut rates = RATE_KEYS.map(|k| (k, 0.5));
        let load = BattleRules::load;
        for version in ["", " ", " v"] {
            assert!(load(version, l, &ints, &rates).is_err());
        }
        assert!(load("v", l - 1, &ints, &rates).is_err());
        assert!(load("v", l, &ints[1..], &rates).is_err());
        assert!(load("v", l, &ints, &rates[1..]).is_err());
        assert!(load("v", l, &ints, &rates.repeat(2)).is_err());
        assert!(load("v", l, &ints.repeat(2), &rates).is_err());
        assert!(load("v", l, &[(RATE_KEYS[0], 1)], &rates).is_err());
        for j in 0..ints.len() {
            for bad in [-1, 0, 10_001] {
                ints[j].1 = bad;
                assert!(load("v", l, &ints, &rates).is_err());
            }
            ints[j].1 = 1;
        }
        for j in 0..rates.len() {
            for bad in [f64::NAN, f64::INFINITY, -0.1, 1.1] {
                rates[j].1 = bad;
                assert!(load("v", l, &ints, &rates).is_err());
            }
            rates[j].1 = 1.0;
        }
        rates.reverse();
        assert!(load("v", l, &ints, &rates).is_ok());
    }

    #[test]
    fn identity_checks_version_and_canonical_named_values() {
        let mut ints = INT_KEYS.map(|k| (k, 1));
        let mut rates = RATE_KEYS.map(|k| (k, 0.0));
        rates[1].1 = 0.25;
        let load = |i: &[(&str, i32)], r: &[(&str, f64)]| {
            BattleRules::load("v", BattleRules::LAYOUT, i, r).unwrap()
        };
        let original = load(&ints, &rates);
        let id = original.identity();
        rates[0].1 = -0.0;
        ints.reverse();
        rates.reverse();
        assert_eq!(load(&ints, &rates).identity(), id);
        assert_eq!(original.verify("v", id), Ok(()));
        assert_eq!(original.verify("other", id), Err("version mismatch"));
        let mut wrong = id;
        wrong.layout[0] ^= 1;
        assert_eq!(original.verify("v", wrong), Err("layout identity mismatch"));
        ints[0].1 = 2;
        let other = load(&ints, &rates);
        assert_eq!(other.identity().layout, id.layout);
        assert_eq!(other.verify("v", id), Err("content identity mismatch"));
        assert!(BattleRules::UPSTREAM.verify("v", id).is_err());
        assert_eq!(original.identity(), id);
    }


    const I: [(&str, i32); 3] = [
        ("status.poison_base_ticks", 99),
        (BattleRules::SNOW_KEY, 10_000),
        ("status.burn_decay_divisor", 7),
    ];
    const F: [(&str, f64); 3] = [
        ("status.burn_tick_damage", 0.125),
        ("status.poison_tick_damage", 1.0),
        ("status.parasite_tick_damage", 0.0),
    ];

    #[test]
    fn named_rows_permute_without_crossing_slots() {
        for a in 0..3 {
            for b in 0..3 {
                let (mut i, mut f) = (I, F);
                i.rotate_left(a);
                f.rotate_right(b);
                let rules = BattleRules::load("synthetic", BattleRules::LAYOUT, &i, &f).unwrap();
                // Independent little-endian reference vector for layout 4.
                assert_eq!(rules.identity().layout, [216, 68, 26, 226, 229, 235, 72, 165, 86, 222, 177, 92, 132, 176, 96, 141, 73, 122, 185, 18, 49, 184, 145, 48, 112, 11, 100, 175, 16, 31, 88, 199]);
                assert_eq!(rules.identity().content, [254, 84, 139, 76, 202, 31, 195, 214, 176, 47, 23, 57, 235, 219, 233, 223, 53, 90, 15, 92, 92, 239, 115, 100, 245, 222, 167, 16, 39, 144, 123, 254]);
                assert_eq!(rules.version(), Some("synthetic"));
                assert_eq!(rules.snow_freeze_stacks(), 10_000);
                assert_eq!(rules.poison_base_ticks(), 99);
                assert_eq!(rules.burn_decay_divisor(), 7);
                assert_eq!(rules.burn_tick_damage(), 0.125);
                assert_eq!(rules.poison_tick_damage(), 1.0);
                assert_eq!(rules.parasite_tick_damage(), 0.0);
            }
        }
    }

    #[test]
    fn invalid_partial_and_wrong_column_inputs_are_atomic() {
        let load = |i: &[(&str, i32)], f: &[(&str, f64)]| BattleRules::load("v", BattleRules::LAYOUT, i, f);
        let live = load(&I, &F).unwrap();
        for j in 0..3 {
            let (mut i, mut f) = (I, F);
            i[j].0 = F[j].0;
            f[j].0 = I[j].0;
            assert!(load(&i, &F).is_err());
            assert!(load(&I, &f).is_err());
            i[j] = I[(j + 1) % 3];
            f[j] = F[(j + 1) % 3];
            assert!(load(&i, &F).is_err());
            assert!(load(&I, &f).is_err());
            assert!(load(&I[..j], &F).is_err());
            assert!(load(&I, &F[..j]).is_err());
        }
        let mut i = I;
        i[0].1 = 100;
        assert!(load(&i, &F).is_err());
        assert_eq!(live.poison_base_ticks(), 99);
        assert_eq!(live.burn_decay_divisor(), 7);
    }

}

impl BattleRules {
    /// Attach a complete, validated extension. Calling twice is an error.
    pub fn with_parameters(mut self, parameters: crate::parameters::Parameters) -> Result<Self, &'static str> {
        if self.version.is_none() || self.parameters.is_some() {
            return Err("invalid parameter binding");
        }
        // #652 permits only the explicit S2 poison-fang variant. Keep the
        // pre-S2 proposal (mode 2) and the other #588 variants disabled.
        if !matches!(parameters.ints[920], 0 | 1)
            || [910, 923, 924].iter().any(|&i| parameters.ints[i] != 0)
        {
            return Err("unsupported mechanism variant");
        }
        self.parameters = Some(Box::new(parameters));
        Ok(self)
    }

    pub(crate) fn poison_fang_debuff(&self) -> Option<(i32, i32)> {
        let params = self.parameters.as_ref()?;
        (params.ints[920] == 1).then(|| (params.ints[921], params.ints[922]))
    }

    pub(crate) fn has_parameters(&self) -> bool { self.parameters.is_some() }

    #[inline]
    pub(crate) fn param_i32(&self, slot: usize, legacy: i32) -> i32 {
        self.parameters.as_ref().map_or(legacy, |p| p.ints[slot])
    }

    #[inline]
    pub(crate) fn param_f64(&self, slot: usize, legacy: f64) -> f64 {
        self.parameters.as_ref().map_or(legacy, |p| p.rates[slot])
    }
}

// Preserve the existing value constructor for standalone handlers.
macro_rules! bound_handler {
    ($vis:vis $name:ident) => {
        #[allow(non_upper_case_globals)]
        $vis const $name: $name = $name { bound: None };
        impl $name {
            fn bound_rules(&self) -> &crate::balance::BattleRules {
                static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
                self.bound.as_deref().unwrap_or(&ORIGINAL)
            }
        }
    };
}
pub(crate) use bound_handler;

macro_rules! bind_handler {
    () => {
        fn bind_parameters(&mut self, rules: &std::sync::Arc<crate::balance::BattleRules>) {
            self.bound = rules.has_parameters().then(|| rules.clone());
        }
    };
}
pub(crate) use bind_handler;

impl BattleRules {
    pub(crate) fn freeze_line(&self, max_hp: i32, stacks: i32) -> i32 {
        let percent = self.param_i32(812, 5);
        let line = i128::from(max_hp) * i128::from(stacks) * i128::from(percent) / 100;
        line.clamp(0, i128::from(i32::MAX)) as i32
    }
}

impl BattleRules {
    pub fn damage_formula(&self) -> damage_core::DamageFormula {
        damage_core::DamageFormula::new(
            self.param_f64(259, 45.0), self.param_f64(258, 10.0),
            self.param_f64(257, 41.0), self.param_i32(861, 24),
        ).expect("validated damage coefficient schema")
    }
}

impl BattleRules {
    pub fn stat_formula(&self) -> damage_core::StatFormula {
        damage_core::StatFormula::new(
            [self.param_f64(245, 25.0) as f32, self.param_f64(246, 50.0) as f32,
             self.param_f64(247, 10.0) as f32],
            [self.param_i32(862, 2), self.param_i32(863, 2)],
            [self.param_f64(260, 100.0) as f32, self.param_f64(261, 100.0) as f32,
             self.param_f64(262, 200.0) as f32, self.param_f64(263, 200.0) as f32],
        ).expect("validated stat coefficient schema")
    }
}

/// Four low bits correspond to the ordered battle slots, independently of skill IDs.
pub(crate) fn matches_slot(position: Option<usize>, mask: i32) -> bool {
    position.is_some_and(|i| i < 4 && mask & (1 << i) != 0)
}

impl BattleRules {
    pub(crate) fn apply_wish_fields(&self, spec: &mut crate::models::battle_skill_spec::BattleSkillSpec) {
        spec.power = self.param_i32(905, spec.power);
        spec.energy_cost = self.param_i32(906, spec.energy_cost);
    }
}

impl BattleRules {
    pub fn reverse_stats(&self, base: &damage_core::PetBaseStats, observed: &damage_core::PetStats,
        rounding: damage_core::RoundingMode, iv_max: i32, cultivation: damage_core::cultivation::Cultivation,
    ) -> Vec<damage_core::stat_reverse::NatureSolution> {
        damage_core::stat_reverse::reverse_pet_stats_at_with_formula(
            self.stat_formula(), self.param_i32(913, 3) as usize,
            base, observed, rounding, iv_max, cultivation)
    }

    pub fn estimate_ko_turns(&self, damage: i32, hp: i32, cost: i32) -> Option<u32> {
        damage_core::ko_turns_with_focus_with_rules(
            self.param_i32(917, 10),
            self.param_f64(276, 5.0), damage, hp, cost)
    }

    pub fn type_effects(&self, effects: &[damage_core::TypeEffectiveness]) -> f64 {
        damage_core::calculate_type_modifier_with_rules(
            self.param_f64(275, 0.5), effects)
    }
}

impl BattleRules {
    /// Use this profile for a new PVP import. An observed level remains authoritative.
    pub fn pvp_cultivation(&self) -> damage_core::cultivation::Cultivation {
        use damage_core::cultivation::Cultivation;
        let original = Cultivation::pvp();
        Cultivation::with_growth_level(
            self.param_i32(914, original.level),
            self.param_i32(918, original.breakthrough_stage),
            self.param_i32(919, original.growth_level),
        )
    }
}

impl BattleRules {
    pub(crate) fn stat_percent(&self, stages: i32) -> i64 {
        (self.param_f64(177, 0.10) * f64::from(stages) * 100.0).round() as i64
    }

    pub(crate) fn in_burst_window(&self, turn: i32, pet: &crate::models::pet_battle_state::PetBattleState) -> bool {
        let start = pet.burst_entry_turn;
        let extra = if pet.trait_buffs.get("连续负荷") == Some(&1) {
            self.param_i32(927, 1)
        } else { 0 };
        start >= 0 && i64::from(turn) <= i64::from(start) + i64::from(self.param_i32(926, 1)) + i64::from(extra)
    }

    pub(crate) fn choice_discount(&self, name: &str) -> i32 {
        match name {
            "超声波" => self.param_i32(578, 1),
            "龙守望" => self.param_i32(650, 1),
            _ => 0,
        }
    }
}
