//! Explicit envelope around an existing snapshot. Bare legacy snapshots are unchanged.
//! Hosts must resolve the historical version first. Digests identify rules without authenticating the sender.
use crate::balance::{BattleRules, RulesIdentity};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RulesPin {
    pub version: String,
    pub layout: u32,
    pub schema_sha256: [u8; 32],
    pub content_sha256: [u8; 32],
}

impl RulesPin {
    pub fn capture(rules: &BattleRules) -> Result<Self, &'static str> {
        let version = rules.version().ok_or("unversioned battle")?;
        let identity = rules.identity();
        Ok(Self {
            version: version.to_owned(),
            layout: rules.layout(),
            schema_sha256: identity.layout,
            content_sha256: identity.content,
        })
    }

    pub fn verify(&self, rules: &BattleRules) -> Result<(), &'static str> {
        if self.layout != rules.layout() {
            return Err("unsupported rules layout");
        }
        rules.verify(&self.version, RulesIdentity {
            layout: self.schema_sha256,
            content: self.content_sha256,
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PinnedSnapshot {
    format: u32,
    rules: RulesPin,
    payload: Vec<u8>,
}

impl PinnedSnapshot {
    pub fn capture(rules: &BattleRules, payload: Vec<u8>) -> Result<Self, &'static str> {
        Ok(Self { format: 1, rules: RulesPin::capture(rules)?, payload })
    }

    pub fn pin(&self) -> &RulesPin {
        &self.rules
    }

    /// Only release bytes to the legacy decoder after checking the complete pin.
    pub fn restore(self, rules: &BattleRules) -> Result<Vec<u8>, &'static str> {
        if self.format != 1 {
            return Err("unsupported snapshot envelope");
        }
        self.rules.verify(rules)?;
        Ok(self.payload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::balance::sample;

    #[test]
    fn old_payload_is_byte_exact_only_for_the_bound_rules() {
        let original = sample("one", 2, "", 0.0, 0);
        let old_bytes = vec![0, 1, 128, 254, 255];
        let envelope = PinnedSnapshot::capture(&original, old_bytes.clone()).unwrap();
        let data = serde_json::to_vec(&envelope).unwrap();
        let decode = || serde_json::from_slice::<PinnedSnapshot>(&data).unwrap();
        assert_eq!(decode().pin().version, "one");
        assert!(decode().restore(&sample("two", 2, "", 0.0, 0)).is_err());
        assert!(decode().restore(&sample("one", 3, "", 0.0, 0)).is_err());
        assert!(decode().restore(&BattleRules::UPSTREAM).is_err());
        assert_eq!(decode().restore(&original).unwrap(), old_bytes);
    }

    #[test]
    fn legacy_and_unknown_formats_never_auto_upgrade() {
        let rules = sample("one", 2, "", 0.0, 0);
        assert!(PinnedSnapshot::capture(&BattleRules::UPSTREAM, vec![]).is_err());
        assert!(serde_json::from_str::<PinnedSnapshot>("[1,2,3]").is_err());
        for change in 0..4 {
            let mut envelope = PinnedSnapshot::capture(&rules, vec![1]).unwrap();
            match change {
                0 => envelope.format += 1,
                1 => envelope.rules.layout += 1,
                2 => envelope.rules.schema_sha256[0] ^= 1,
                _ => envelope.rules.content_sha256[0] ^= 1,
            }
            assert!(envelope.restore(&rules).is_err());
        }
    }
}
