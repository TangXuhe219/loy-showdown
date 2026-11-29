/// 阵容模板 DTO（跨用户共享）。
pub struct FormationTemplateSpec {
    pub formation_template_uid: String,
    pub form_uids: Vec<String>,
    pub team_snapshot: (),
    pub strategic_profile: (),
    pub pack_family_id: String,
    pub pack_version: String,
}

/// 阵容模板匹配请求 DTO。
pub struct FormationTemplateMatchRequest {
    pub form_uids: Vec<String>,
    pub pack_family_id: String,
}

/// 阵容模板关联阵容查询请求 DTO。
pub struct FormationTemplateRelatedLineupsRequest {
    pub pet_identity_key: String,
}