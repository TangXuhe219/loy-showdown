/// 选技能请求。
pub struct ReqChooseSkill {
    pub message_type: String,
    pub skill_id: String,
    pub use_resonance: bool,
    pub skill_choice: Option<String>,
}

impl ReqChooseSkill {
    pub fn new(skill_id: String) -> Self {
        Self {
            message_type: "req_choose_skill".to_string(),
            skill_id,
            use_resonance: false,
            skill_choice: None,
        }
    }
}