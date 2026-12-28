//! 对局参数。宿主解析版本及来源，Core 只在装载时解析键名，结算时按类型索引。
//! 布局号用于解释输入，不把进程内下标写进快照。

use crate::models::battle_state::Weather;

#[derive(Clone, Copy)]
#[repr(usize)]
enum IntSlot {
    SnowFreezeStacks,
}

const INT_COUNT: usize = IntSlot::SnowFreezeStacks as usize + 1;

/// 已校验的不可变战斗参数。第一版只接入雪天基础冻结层数，单位为层。
#[derive(Debug)]
pub struct BattleRules {
    version: Option<String>,
    ints: [i32; INT_COUNT],
}

impl BattleRules {
    pub const LAYOUT: u32 = 1;
    pub const SNOW_KEY: &'static str = "weather.snow.freeze_stacks";

    // 只有未请求外部版本的原版入口使用原规则。load 出错不会选择该值。
    pub(crate) const UPSTREAM: Self = Self {
        version: None,
        ints: [Weather::SNOW_FREEZE_STACKS],
    };

    /// 宿主负责将版本标识绑定到唯一内容。拒绝部分覆盖，整数类型由签名约束。
    pub fn load(
        version: &str,
        layout: u32,
        values: &[(&str, i32)],
    ) -> Result<Self, &'static str> {
        if version.is_empty() || version.trim() != version {
            return Err("参数版本为空或带首尾空白");
        }
        if layout != Self::LAYOUT {
            return Err("参数布局不匹配");
        }
        let mut ints = [0; INT_COUNT];
        let mut seen = [false; INT_COUNT];
        for &(key, value) in values {
            let slot = match key {
                Self::SNOW_KEY => IntSlot::SnowFreezeStacks,
                _ => return Err("未知整数参数"),
            };
            let i = slot as usize;
            if seen[i] {
                return Err("整数参数重复");
            }
            match slot {
                IntSlot::SnowFreezeStacks if !(1..=10_000).contains(&value) => {
                    return Err("雪天冻结层数越界");
                }
                _ => {}
            }
            ints[i] = value;
            seen[i] = true;
        }
        if seen.contains(&false) {
            return Err("整数参数缺项");
        }
        Ok(Self { version: Some(version.to_owned()), ints })
    }

    /// 原版入口没有宿主提供的版本标识。
    pub fn version(&self) -> Option<&str> {
        self.version.as_deref()
    }

    #[inline]
    pub fn snow_freeze_stacks(&self) -> i32 {
        self.ints[IntSlot::SnowFreezeStacks as usize]
    }
}

#[cfg(test)]
mod tests {
    use super::BattleRules;

    #[test]
    fn snow_rules_reject_invalid_input() {
        let key = BattleRules::SNOW_KEY;
        let layout = BattleRules::LAYOUT;
        let one = [(key, 1)];
        assert!(BattleRules::load(" ", layout, &one).is_err());
        assert!(BattleRules::load("v", layout + 1, &one).is_err());
        assert!(BattleRules::load("v", layout, &[]).is_err());
        assert!(BattleRules::load("v", layout, &[("unknown", 1)]).is_err());
        assert!(BattleRules::load("v", layout, &[(key, 1), (key, 1)]).is_err());
        for bad in [-1, 0, 10_001] {
            assert!(BattleRules::load("v", layout, &[(key, bad)]).is_err());
        }
        for valid in [1, 10_000] {
            let rules = BattleRules::load("v", layout, &[(key, valid)]).unwrap();
            assert_eq!(rules.snow_freeze_stacks(), valid);
        }
    }
}
