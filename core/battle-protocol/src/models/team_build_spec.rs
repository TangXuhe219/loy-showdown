/// 客户端上传的队伍构建配置（仅含引用 ID + 玩家配置项）。
pub struct TeamBuildSpec {
    pub pack_family_id: String,
    pub pack_version: String,
    pub team_name: String,
    pub pets: Vec<PetBuildEntry>,
    pub resonance_magic: Option<String>,
}

/// 单只精灵的构建配置（仅引用 + 玩家可配置项）。
pub struct PetBuildEntry {
    pub form_id: String,
    pub skill_ids: Vec<String>,
    pub nature_name: Option<String>,
    pub bloodline: Option<String>,
}