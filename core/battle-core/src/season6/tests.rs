use super::*;

fn rows() -> (Vec<(&'static str, i32)>, Vec<(&'static str, f64)>) {
    (
        INTEGERS.iter().map(|&(key, min, _)| (key, min)).collect(),
        RATES.iter().map(|&(key, min, _)| (key, min)).collect(),
    )
}

fn rules() -> BattleRules {
    crate::balance::sample("synthetic", 2, "", 0., 0)
}

#[test]
fn isolated_by_layout_and_content() {
    let (mut integers, mut rates) = rows();
    let a = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_ne!(rules().identity(), a.identity());
    integers.reverse();
    rates.reverse();
    let b = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_eq!(a.identity(), b.identity());
    integers
        .iter_mut()
        .find(|row| row.0 == "s6.鲸涛.whale")
        .unwrap()
        .1 = 11;
    let c = rules()
        .with_season6(Season::load(&integers, &rates).unwrap())
        .unwrap();
    assert_ne!(a.identity(), c.identity());
    assert!(c
        .with_season6(Season::load(&integers, &rates).unwrap())
        .is_err());
    assert!(BattleRules::UPSTREAM
        .with_season6(Season::load(&integers, &rates).unwrap())
        .is_err());
}

#[test]
fn reject_partial_and_invalid_versions() {
    let (mut i, mut f) = rows();
    assert!(Season::load(&i[1..], &f).is_err());
    assert!(Season::load(&i, &f[1..]).is_err());
    i[I::StarPowerMin as usize].1 = 42;
    assert!(Season::load(&i, &f).is_err());
    i[I::StarPowerMax as usize].1 = 42;
    assert!(Season::load(&i, &f).is_ok());
    i[I::StarStep as usize].1 = 0;
    assert!(Season::load(&i, &f).is_err());
    let (mut i, _) = rows();
    i[0] = i[1];
    assert!(Season::load(&i, &f).is_err());
    i[0].0 = "unknown";
    assert!(Season::load(&i, &f).is_err());
    f[0].1 = f64::NAN;
    assert!(Season::load(&rows().0, &f).is_err());
}
