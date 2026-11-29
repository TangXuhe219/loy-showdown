use crate::abilities::r#trait::Trait;

/// 吟游之弦 — 印记共存机制（种子库：赋予的印记不会替换其他印记，而是同时生效）。
///
/// 实现位置不在特性钩子，而在集中化印记入口
/// [`crate::models::battle_state::BattleState::apply_mark`]：
/// - 在场时：同类型叠加层数，异类型追加到 `extra_pos_marks`/`extra_neg_marks` 共存，
///   **只施加给目标方**（2026-10-17 用户裁定：「同时生效」=与已有印记共存，
///   不镜像给对手方；旧「双方同加」已废）；
/// - 不在场时：同类型叠加，异类型**替换**主印记（常规模式）；
/// - 在场期间产生的 extras **不因其下场而回收**（2026-10-17 裁定）。
///
/// 对齐 Dart `BattleState.hasMinstrelString` / `applyMark` /
/// `_addCoexistingMark` / `_replaceOrStackMark`；特性类本身不覆写任何钩子
/// （Dart `219_yinyouzhixian_trait.dart` 同此形态）。
pub struct YinYouZhiXianTrait;

impl Trait for YinYouZhiXianTrait {}
