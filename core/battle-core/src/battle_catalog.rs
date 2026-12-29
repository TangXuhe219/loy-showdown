//! Bind form, trait and skill data to a single rules identity before creating a battle.
//! The host owns the data source. No database or default data is embedded.
use std::collections::BTreeMap;
use std::sync::Arc;

use crate::abilities::trait_registry::TraitRegistry;
use crate::balance::BattleRules;
use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::rules_snapshot::RulesPin;
use crate::skill_catalog::{SkillCatalog, SkillFields};
use sha2::{Digest, Sha256};

/// Six values in HP, attack, magic attack, defense, magic defense, speed order.
pub type FormRow = (String, Option<String>, [i32; 6]);

pub struct BattleCatalog {
    forms: BTreeMap<(String, Option<String>), [i32; 6]>,
    traits: BTreeMap<String, String>,
    skills: SkillCatalog,
}

impl BattleCatalog {
    pub fn load(
        mut rules: BattleRules,
        version: &str,
        forms: Vec<FormRow>,
        traits: Vec<(String, String)>,
        source: &BTreeMap<u64, BattleSkillSpec>,
        fields: &[(u64, SkillFields)],
    ) -> Result<Self, &'static str> {
        if rules.version() != Some(version) || forms.is_empty() {
            return Err("missing forms or mismatched version");
        }
        let mut by_form = BTreeMap::new();
        for (id, form, stats) in forms {
            if id.trim().is_empty() || form.as_deref().is_some_and(|f| f.trim().is_empty())
                || stats.iter().any(|v| !(1..=10_000).contains(v))
                || by_form.insert((id, form), stats).is_some() {
                return Err("invalid or duplicate form");
            }
        }
        let registry = TraitRegistry::default_registry();
        let mut by_trait = BTreeMap::new();
        for (uid, name) in traits {
            if uid.trim().is_empty() || registry.resolve(&name).is_none()
                || by_trait.insert(uid, name).is_some() {
                return Err("unknown or duplicate trait");
            }
        }
        let mut sorted = fields.to_vec();
        sorted.sort_unstable_by_key(|entry| entry.0);
        let bytes = serde_json::to_vec(&(by_form.iter().collect::<Vec<_>>(), &by_trait, source, &sorted))
            .map_err(|_| "invalid catalog encoding")?;
        rules.catalog_digest = Some(Sha256::digest(bytes).into());
        let expected = rules.identity();
        let skills = SkillCatalog::load(Arc::new(rules), version, expected, source, &sorted)?;
        Ok(Self { forms: by_form, traits: by_trait, skills })
    }

    pub fn rules(&self) -> &Arc<BattleRules> { self.skills.rules() }

    pub fn pin(&self) -> Result<RulesPin, &'static str> { RulesPin::capture(self.rules()) }

    /// Explicit species key avoids treating the instance ID as a species identifier.
    /// The input remains unchanged on failure. The panel uses the bound PVP growth profile.
    pub fn prepare_pet(
        &self, species: &str, template: &BattlePetSpec, skills: &[u64],
    ) -> Result<BattlePetSpec, &'static str> {
        let &[hp, attack, magic_attack, defense, magic_defense, speed] =
            self.forms.get(&(species.to_owned(), template.form_uid.clone())).ok_or("unknown form")?;
        let mut pet = template.clone();
        pet.trait_name = match &pet.trait_uid {
            Some(uid) => Some(self.traits.get(uid).ok_or("unknown trait id")?.clone()),
            None if pet.trait_name.is_some() => return Err("missing trait id"),
            None => None,
        };
        pet.base_stats = PetStatsSpec { hp, attack, magic_attack, defense, magic_defense, speed };
        rebuild_panel(self.rules(), &mut pet)?;
        self.skills.import_loadout(&mut pet, skills)?;
        Ok(pet)
    }
}

// Import and in-battle form changes must use the same growth profile.
pub(crate) fn rebuild_panel(rules: &BattleRules, pet: &mut BattlePetSpec) -> Result<(), &'static str> {
    let PetStatsSpec { hp, attack, magic_attack, defense, magic_defense, speed } = pet.base_stats;
    if [hp, attack, magic_attack, defense, magic_defense, speed].iter().any(|&n| n <= 0) {
        return Err("missing form stats");
    }
    let iv = pet.ivs.as_ref().ok_or("missing individual values")?;
    if [iv.hp, iv.attack, iv.magic_attack, iv.defense, iv.magic_defense, iv.speed]
        .iter().any(|v| !(0..=10_000).contains(v)) {
        return Err("invalid individual values");
    }
    let mut cultivation = rules.pvp_cultivation();
    if pet.level == 0 { pet.level = cultivation.level; }
    if !(1..=damage_core::cultivation::MAX_LEVEL).contains(&pet.level) {
        return Err("invalid level");
    }
    cultivation.level = pet.level;
    let base = damage_core::PetBaseStats { hp, attack, magic_attack, defense, magic_defense, speed };
    let ivs = damage_core::IndividualValues {
        hp: iv.hp, attack: iv.attack, magic_attack: iv.magic_attack,
        defense: iv.defense, magic_defense: iv.magic_defense, speed: iv.speed,
    };
    let nature = damage_core::parse_nature_modifier(pet.nature_name.as_deref());
    let stats = damage_core::calculate_pet_stats_with_formula(
        rules.stat_formula(), &base, &ivs, &nature, cultivation, damage_core::RoundingMode::Normal);
    pet.stats = PetStatsSpec {
        hp: stats.hp, attack: stats.attack, magic_attack: stats.magic_attack,
        defense: stats.defense, magic_defense: stats.magic_defense, speed: stats.speed,
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(hp: i32, power: i32, reversed: bool) -> BattleCatalog {
        let mut forms = vec![("a".into(), None, [hp, 10, 11, 12, 13, 14]),
            ("a".into(), Some("b".into()), [20; 6])];
        if reversed { forms.reverse(); }
        let source = BTreeMap::from([(1, BattleSkillSpec {
            name: "sample".into(), power, ..Default::default()
        })]);
        BattleCatalog::load(crate::balance::sample("test", 3, "", 0.0, 0), "test",
            forms, vec![("known".into(), "安眠".into())], &source,
            &[(1, SkillFields::default())]).unwrap()
    }

    #[test]
    fn pin_covers_skill_and_form_content_independently_of_order() {
        let first = catalog(10, 20, false);
        let pin = first.pin().unwrap();
        assert_eq!(pin, catalog(10, 20, true).pin().unwrap());
        assert!(pin.verify(catalog(11, 20, true).rules()).is_err());
        assert!(pin.verify(catalog(10, 21, true).rules()).is_err());
    }

    #[test]
    fn unknown_forms_and_traits_fail_before_loadout_mutation() {
        let data = catalog(10, 20, false);
        let mut pet = BattlePetSpec { ivs: Some(Default::default()), ..Default::default() };
        let base = data.prepare_pet("a", &pet, &[1]).unwrap();
        assert_eq!(base.trait_name, None);
        pet.form_uid = Some("b".into());
        pet.trait_uid = Some("known".into());
        let form = data.prepare_pet("a", &pet, &[1]).unwrap();
        assert_eq!(form.trait_name.as_deref(), Some("安眠"));
        assert!(form.stats.hp > base.stats.hp);
        pet.trait_uid = Some("absent".into());
        assert!(data.prepare_pet("a", &pet, &[1]).is_err());
        pet.form_uid = Some("absent".into());
        pet.trait_uid = None;
        assert!(data.prepare_pet("a", &pet, &[1]).is_err());
        assert!(pet.skills.is_empty());
    }
}
