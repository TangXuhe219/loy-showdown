use super::saved_pet_build_spec::SavedPetBuildEntry;

/// 用户配置阵容同步 DTO（队伍级）。
pub struct SavedTeamSpec {
    pub team_uid: String,
    pub team_name: String,
    pub purpose: String,
    pub resonance_magic: Option<String>,
    pub pets: Vec<SavedPetBuildEntry>,
    pub pack_family_id: String,
    pub pack_version: String,
    pub team_identity: String,
}

#[allow(dead_code)]
fn default_purpose() -> String {
    "selfUse".to_string()
}