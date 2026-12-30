//! Resolve skill fields at import time, before a skill enters a battle slot.
use std::collections::BTreeMap;
use std::sync::Arc;

use crate::balance::{BattleRules, RulesIdentity};
use crate::models::battle_skill_spec::BattleSkillSpec;

/// An absent field explicitly preserves the authorized source spec.
/// An absent *row* is invalid, even when the spec would be unchanged.
#[derive(Default, Clone, Copy, Debug, serde::Serialize)]
pub struct SkillFields {
    pub priority: Option<i32>,
    pub max_hits: Option<i32>,
    pub transmission: Option<i32>,
    pub self_cooldown: Option<i32>,
}

impl SkillFields {
    fn validate(self) -> Result<(), &'static str> {
        if self.priority.is_some_and(|v| !(-99..=99).contains(&v)) {
            return Err("priority out of range");
        }
        for v in [self.max_hits, self.transmission, self.self_cooldown].into_iter().flatten() {
            if !(0..=99).contains(&v) {
                return Err("skill field out of range");
            }
        }
        Ok(())
    }

    fn apply(self, spec: &mut BattleSkillSpec) {
        if let Some(value) = self.priority {
            spec.priority = value;
        }
        if let Some(value) = self.max_hits {
            spec.is_combo = value > 0;
            spec.max_hits = (value > 0).then_some(value);
        }
        if let Some(value) = self.transmission {
            spec.transmission = value;
        }
        if let Some(value) = self.self_cooldown {
            spec.self_cooldown = value;
        }
    }
}

/// The numeric catalog ID is authoritative. A name is only a lookup alias.
pub struct SkillCatalog {
    rules: Arc<BattleRules>,
    rows: BTreeMap<u64, (BattleSkillSpec, SkillFields)>,
    names: BTreeMap<String, Option<u64>>,
}

impl SkillCatalog {
    pub fn load(
        rules: Arc<BattleRules>,
        version: &str,
        expected: RulesIdentity,
        source: &BTreeMap<u64, BattleSkillSpec>,
        rows: &[(u64, SkillFields)],
    ) -> Result<Self, &'static str> {
        rules.verify(version, expected)?;
        if rows.is_empty() || rows.len() != source.len() {
            return Err("incomplete skill catalog");
        }
        let mut result = BTreeMap::new();
        let mut names = BTreeMap::new();
        for &(id, fields) in rows {
            fields.validate()?;
            let spec = source.get(&id).ok_or("unknown skill id")?;
            if spec.name.trim().is_empty() {
                return Err("empty skill name");
            }
            if result.insert(id, (spec.clone(), fields)).is_some() {
                return Err("duplicate skill id");
            }
            names.entry(spec.name.clone()).and_modify(|v| *v = None).or_insert(Some(id));
        }
        Ok(Self { rules, rows: result, names })
    }

    pub fn rules(&self) -> &Arc<BattleRules> {
        &self.rules
    }

    pub fn id_for_name(&self, name: &str) -> Result<u64, &'static str> {
        self.names.get(name).ok_or("unknown skill name")?.ok_or("ambiguous skill name")
    }

    /// Install the selected rows atomically. This is an initial import operation,
    /// not a transform for in-battle skill copies or cooldowns.
    pub fn import_loadout(
        &self,
        pet: &mut crate::models::battle_pet_spec::BattlePetSpec,
        ids: &[u64],
    ) -> Result<(), &'static str> {
        let skills = ids.iter()
            .map(|&id| self.for_pet(id, pet.stats.attack, pet.stats.magic_attack))
            .collect::<Result<Vec<_>, _>>()?;
        pet.skills = skills;
        Ok(())
    }

    /// Hydrate adaptive skills first. Each call starts from an unmodified source row.
    pub fn for_pet(&self, id: u64, attack: i32, magic_attack: i32) -> Result<BattleSkillSpec, &'static str> {
        let (base, fields) = self.rows.get(&id).ok_or("unknown skill id")?;
        let mut spec = if BattleSkillSpec::is_willpower_strike_display_name(&base.name) {
            base.hydrate_willpower_strike(attack, magic_attack).ok_or("missing adaptive skill type")?
        } else {
            base.clone()
        };
        if BattleSkillSpec::is_willpower_strike_display_name(&base.name) {
            self.rules.apply_wish_fields(&mut spec);
        }
        fields.apply(&mut spec);
        Ok(spec)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> Arc<BattleRules> {
        Arc::new(crate::balance::sample("a", 2, "", 0.0, 0))
    }

    fn base(id: u64) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("skill_{id}"), name: format!("test-{id}"), priority: 3,
            max_hits: Some(2), is_combo: true, self_cooldown: 3, transmission: 4,
            ..Default::default()
        }
    }

    #[test]
    fn import_requires_one_valid_row_per_id_and_exact_rules() {
        let r = rules();
        let source = BTreeMap::from([(1, base(1)), (2, base(2))]);
        let load = |rows: &[(u64, SkillFields)]|
            SkillCatalog::load(r.clone(), "a", r.identity(), &source, rows);
        let f = SkillFields::default();
        assert!(load(&[(1, f)]).is_err());
        assert!(load(&[(1, f), (1, f)]).is_err());
        assert!(load(&[(1, f), (3, f)]).is_err());
        for bad in [
            SkillFields { priority: Some(-100), ..f },
            SkillFields { self_cooldown: Some(-1), ..f },
            SkillFields { max_hits: Some(100), ..f },
            SkillFields { transmission: Some(-1), ..f },
        ] {
            assert!(load(&[(1, f), (2, bad)]).is_err());
        }
        let rows = [(1, f), (2, f)];
        assert!(SkillCatalog::load(r.clone(), "b", r.identity(), &source, &rows).is_err());
        assert!(SkillCatalog::load(r.clone(), "a",
            crate::balance::sample("a", 3, "", 0.0, 0).identity(), &source, &rows).is_err());
        assert_eq!(source[&1].max_hits, Some(2));
    }

    #[test]
    fn explicit_zero_clears_fields_without_mutating_other_rows() {
        let r = rules();
        let mut source = BTreeMap::from([(1, base(1)), (2, base(2))]);
        source.get_mut(&2).unwrap().name = "test-1".into();
        let cleared = SkillFields { priority: Some(0), max_hits: Some(0),
            self_cooldown: Some(0), transmission: Some(0) };
        let catalog = SkillCatalog::load(r.clone(), "a", r.identity(), &source,
            &[(2, cleared), (1, SkillFields::default())]).unwrap();
        assert!(catalog.id_for_name("test-1").is_err());
        assert!(catalog.for_pet(3, 1, 1).is_err());
        let a = catalog.for_pet(1, 1, 1).unwrap();
        let b = catalog.for_pet(2, 1, 1).unwrap();
        assert_eq!((a.priority, a.max_hits, a.is_combo, a.self_cooldown, a.transmission),
            (3, Some(2), true, 3, 4));
        assert_eq!((b.priority, b.max_hits, b.is_combo, b.self_cooldown, b.transmission),
            (0, None, false, 0, 0));
        assert_eq!(source[&2].priority, 3);
    }

    #[test]
    fn shuffled_catalog_is_independent_of_import_order() {
        let r = rules();
        let source = (1..=608).map(|id| (id, base(id))).collect();
        let rows: Vec<_> = (1..=608).rev().map(|id| (id, SkillFields {
            priority: Some((id % 199) as i32 - 99), max_hits: Some((id % 100) as i32),
            self_cooldown: Some((id % 8) as i32), transmission: Some((id % 7) as i32),
        })).collect();
        let catalog = SkillCatalog::load(r.clone(), "a", r.identity(), &source, &rows).unwrap();
        for (id, fields) in rows {
            let mut spec = catalog.for_pet(id, 1, 1).unwrap();
            assert_eq!(catalog.id_for_name(&spec.name), Ok(id));
            assert_eq!(Some(spec.priority), fields.priority);
            assert_eq!(spec.max_hits, fields.max_hits.filter(|&hits| hits > 0));
            assert_eq!(spec.is_combo, spec.max_hits.is_some());
            assert_eq!(Some(spec.transmission), fields.transmission);
            assert_eq!(Some(spec.self_cooldown), fields.self_cooldown);
            spec.priority = 1000;
            assert_eq!(Some(catalog.for_pet(id, 1, 1).unwrap().priority), fields.priority);
        }
    }

    #[test]
    fn loadout_applies_after_adaptive_hydration_and_never_partially_commits() {
        use crate::models::battle_pet_spec::BattlePetSpec;
        let r = rules();
        let mut wish = base(7_700_003);
        wish.name = "愿力冲击".into();
        let src = BTreeMap::from([(1, base(1)), (7_700_003, wish)]);
        let row = SkillFields {
            priority: Some(-2), max_hits: Some(3),
            self_cooldown: Some(4), transmission: Some(5),
        };
        let catalog = SkillCatalog::load(r.clone(), "a", r.identity(), &src,
            &[(7_700_003, row), (1, SkillFields::default())]).unwrap();
        let mut pet = BattlePetSpec::default();
        pet.stats.attack = 5;
        pet.stats.magic_attack = 5;
        catalog.import_loadout(&mut pet, &[7_700_003, 1]).unwrap();
        let skill = &pet.skills[0];
        assert_eq!(skill.category, "magical");
        assert_eq!(skill.r#type, "fire");
        assert_eq!((skill.priority, skill.max_hits, skill.self_cooldown, skill.transmission),
            (-2, Some(3), 4, 5));
        assert!(catalog.import_loadout(&mut pet, &[1, 99]).is_err());
        assert_eq!(pet.skills[0].name, "愿力冲击");
        assert_eq!(pet.skills[1].name, "test-1");
        pet.stats.attack = 6;
        catalog.import_loadout(&mut pet, &[1, 7_700_003]).unwrap();
        assert_eq!(pet.skills[1].category, "physical");
        assert_eq!(pet.skills[1].max_hits, Some(3));
    }
}
