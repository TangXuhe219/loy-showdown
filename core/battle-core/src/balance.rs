//! Versioned status parameters. Each layout requires a complete set of named rows.
use crate::models::battle_state::Weather;

#[repr(usize)]
enum IntSlot {
    FreezeStacks,
    BurnDecayDivisor,
    PoisonBaseTicks,
}

const INT_KEYS: [&str; 3] = ["weather.snow.freeze_stacks", "status.burn_decay_divisor", "status.poison_base_ticks"];
#[repr(usize)]
enum RateSlot {
    ParasiteTickDamage,
    BurnTickDamage,
    PoisonTickDamage,
}

const RATE_KEYS: [&str; 3] = ["status.parasite_tick_damage", "status.burn_tick_damage", "status.poison_tick_damage"];

#[derive(Debug)]
pub struct BattleRules {
    version: Option<String>,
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
        let ints = collect(&INT_KEYS, values, |j, v| (1..=(if j == IntSlot::PoisonBaseTicks as usize { 99 } else { 10_000 })).contains(&v))?;
        let rates = collect(&RATE_KEYS, rates, |_, v| v.is_finite() && (0.0..=1.0).contains(&v))?;
        Ok(Self { version: Some(version.to_owned()), ints, rates })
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
    let mut ints = std::array::from_fn::<_, { INT_KEYS.len() }, _>(|j| (INT_KEYS[j], BattleRules::UPSTREAM.ints[j]));
    ints[0].1 = snow;
    let mut rates = std::array::from_fn::<_, { RATE_KEYS.len() }, _>(|j| (RATE_KEYS[j], BattleRules::UPSTREAM.rates[j]));
    if !changed.is_empty() {
        rates.iter_mut().find(|r| r.0 == changed).unwrap().1 = rate;
        if amount > 0 {
            let last = ints.iter_mut().find(|row| row.0.split('.').nth(1).unwrap().split('_').next() == changed.split('.').nth(1).unwrap().split('_').next()).unwrap();
            last.1 = amount;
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
}
