/// 用户配置阵容同步 DTO（单只精灵级）。
pub struct SavedPetBuildEntry {
    pub form_id: String,
    pub skill_ids: Vec<String>,
    pub build_name: Option<String>,
    pub nature_name: Option<String>,
    pub bloodline: Option<String>,
    /// 咕噜球（BallType canonical key；仅「契约的形状」精灵有值）。
    /// 2026-12-05：与 SavedPetBuildSpec 对齐补字段——队伍级条目此前漏带，
    /// Web 云同步 round-trip 丢失球种。
    pub ball_type: Option<String>,
    pub iv_hp: i32,
    pub iv_attack: i32,
    pub iv_magic_attack: i32,
    pub iv_defense: i32,
    pub iv_magic_defense: i32,
    pub iv_speed: i32,
    pub game_base_conf_id: Option<i32>,
    pub game_skill_ids: Vec<Option<i32>>,
    pub pet_name: Option<String>,
    pub form_name: Option<String>,
}

/// 精灵配置独立同步 DTO（PetBuild 级）。
pub struct SavedPetBuildSpec {
    pub pet_build_uid: String,
    pub form_id: String,
    pub skill_ids: Vec<String>,
    pub build_name: Option<String>,
    pub nature_name: Option<String>,
    pub bloodline: Option<String>,
    pub ball_type: Option<String>,
    pub iv_hp: i32,
    pub iv_attack: i32,
    pub iv_magic_attack: i32,
    pub iv_defense: i32,
    pub iv_magic_defense: i32,
    pub iv_speed: i32,
    pub game_base_conf_id: Option<i32>,
    pub game_skill_ids: Vec<Option<i32>>,
    pub tags: Vec<String>,
    pub pack_family_id: String,
    pub pack_version: String,
    pub pet_name: Option<String>,
    pub form_name: Option<String>,
}