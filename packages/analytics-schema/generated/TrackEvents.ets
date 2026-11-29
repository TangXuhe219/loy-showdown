/**
 * 运营埋点事件名常量（此文件由 tools/gen_analytics_schema.py 自动生成，勿手改；改 packages/analytics-schema/events.json 后重跑生成器。）
 *
 * schema_version = 1.2
 * 鸿蒙 ArkTS 产物：鸿蒙工程落地后随包取用（ADR-048 §4.5 登记为 [PENDING]）。
 */
export class TrackEvents {
  static readonly APP_LAUNCH: string = 'app_launch';
  static readonly SESSION_START: string = 'session_start';
  static readonly SESSION_END: string = 'session_end';
  static readonly APP_BACKGROUND: string = 'app_background';
  static readonly APP_FOREGROUND: string = 'app_foreground';
  static readonly USER_REGISTER: string = 'user_register';
  static readonly USER_LOGIN: string = 'user_login';
  static readonly PRIVACY_CONSENT_CHANGED: string = 'privacy_consent_changed';
  static readonly PAGE_VIEW: string = 'page_view';
  static readonly PAGE_LEAVE: string = 'page_leave';
  static readonly PET_DETAIL_VIEW: string = 'pet_detail_view';
  static readonly SKILL_DETAIL_VIEW: string = 'skill_detail_view';
  static readonly TYPE_CHART_VIEW: string = 'type_chart_view';
  static readonly TERM_GLOSSARY_VIEW: string = 'term_glossary_view';
  static readonly DAMAGE_CALC_USE: string = 'damage_calc_use';
  static readonly SPEED_RANKING_VIEW: string = 'speed_ranking_view';
  static readonly PET_COMPARE_USE: string = 'pet_compare_use';
  static readonly DATA_HUB_VIEW: string = 'data_hub_view';
  static readonly TEAM_CREATE: string = 'team_create';
  static readonly TEAM_EDIT_SAVE: string = 'team_edit_save';
  static readonly LINEUP_SCAN_USE: string = 'lineup_scan_use';
  static readonly LINEUP_SHARE: string = 'lineup_share';
  static readonly TEAM_PUBLISH_PLAZA: string = 'team_publish_plaza';
  static readonly TEAM_SYNC_UPLOAD: string = 'team_sync_upload';
  static readonly MATCHMAKING_ENTER: string = 'matchmaking_enter';
  static readonly BATTLE_START: string = 'battle_start';
  static readonly BATTLE_END: string = 'battle_end';
  static readonly BATTLE_REPLAY_VIEW: string = 'battle_replay_view';
  static readonly ASSISTANT_ENABLE: string = 'assistant_enable';
  static readonly ASSISTANT_ENTRY_VIEW: string = 'assistant_entry_view';
  static readonly ASSISTANT_SETUP_COMPLETE: string = 'assistant_setup_complete';
  static readonly ASSISTANT_ADVICE_FOLLOWED: string = 'assistant_advice_followed';
  static readonly ASSISTANT_PAYWALL_VIEW: string = 'assistant_paywall_view';
  static readonly ASSISTANT_PAYWALL_CLICK: string = 'assistant_paywall_click';
  static readonly ASSISTANT_COIN_INSUFFICIENT: string = 'assistant_coin_insufficient';
  static readonly ASSISTANT_SCAN_TRIGGER: string = 'assistant_scan_trigger';
  static readonly OVERLAY_PAGE: string = 'overlay_page';
  static readonly ASSISTANT_ADVICE_SHOWN: string = 'assistant_advice_shown';
  static readonly ARTICLE_PUBLISH: string = 'article_publish';
  static readonly DEX_COMMENT_POST: string = 'dex_comment_post';
  static readonly SUPPORT_AUTHOR_CLICK: string = 'support_author_click';
  static readonly INVITATION_USE: string = 'invitation_use';
  static readonly FEATURE_ERROR: string = 'feature_error';
  static readonly SEARCH_NO_RESULT: string = 'search_no_result';
  static readonly API_ERROR: string = 'api_error';
  static readonly ASSISTANT_RANK_VISION: string = 'assistant_rank_vision';
  static readonly UPLOAD_QUEUE: string = 'upload_queue';

  /** 全部已声明事件名（上报前合法性自检用）。 */
  static readonly ALL: string[] = [
    TrackEvents.APP_LAUNCH,
    TrackEvents.SESSION_START,
    TrackEvents.SESSION_END,
    TrackEvents.APP_BACKGROUND,
    TrackEvents.APP_FOREGROUND,
    TrackEvents.USER_REGISTER,
    TrackEvents.USER_LOGIN,
    TrackEvents.PRIVACY_CONSENT_CHANGED,
    TrackEvents.PAGE_VIEW,
    TrackEvents.PAGE_LEAVE,
    TrackEvents.PET_DETAIL_VIEW,
    TrackEvents.SKILL_DETAIL_VIEW,
    TrackEvents.TYPE_CHART_VIEW,
    TrackEvents.TERM_GLOSSARY_VIEW,
    TrackEvents.DAMAGE_CALC_USE,
    TrackEvents.SPEED_RANKING_VIEW,
    TrackEvents.PET_COMPARE_USE,
    TrackEvents.DATA_HUB_VIEW,
    TrackEvents.TEAM_CREATE,
    TrackEvents.TEAM_EDIT_SAVE,
    TrackEvents.LINEUP_SCAN_USE,
    TrackEvents.LINEUP_SHARE,
    TrackEvents.TEAM_PUBLISH_PLAZA,
    TrackEvents.TEAM_SYNC_UPLOAD,
    TrackEvents.MATCHMAKING_ENTER,
    TrackEvents.BATTLE_START,
    TrackEvents.BATTLE_END,
    TrackEvents.BATTLE_REPLAY_VIEW,
    TrackEvents.ASSISTANT_ENABLE,
    TrackEvents.ASSISTANT_ENTRY_VIEW,
    TrackEvents.ASSISTANT_SETUP_COMPLETE,
    TrackEvents.ASSISTANT_ADVICE_FOLLOWED,
    TrackEvents.ASSISTANT_PAYWALL_VIEW,
    TrackEvents.ASSISTANT_PAYWALL_CLICK,
    TrackEvents.ASSISTANT_COIN_INSUFFICIENT,
    TrackEvents.ASSISTANT_SCAN_TRIGGER,
    TrackEvents.OVERLAY_PAGE,
    TrackEvents.ASSISTANT_ADVICE_SHOWN,
    TrackEvents.ARTICLE_PUBLISH,
    TrackEvents.DEX_COMMENT_POST,
    TrackEvents.SUPPORT_AUTHOR_CLICK,
    TrackEvents.INVITATION_USE,
    TrackEvents.FEATURE_ERROR,
    TrackEvents.SEARCH_NO_RESULT,
    TrackEvents.API_ERROR,
    TrackEvents.ASSISTANT_RANK_VISION,
    TrackEvents.UPLOAD_QUEUE,
  ];
}
