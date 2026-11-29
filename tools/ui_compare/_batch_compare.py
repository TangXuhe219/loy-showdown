# -*- coding: utf-8 -*-
"""批量跑 ui_compare 对全部页面（11 对），输出 reports/*-vs-*.diff.{json,md}。"""
import subprocess
import sys

SNAP_F = r"d:\VScodeWorkspace\loy_showdown\snapshots\flutter"
SNAP_A = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
OUT = r"d:\VScodeWorkspace\loy_showdown\reports"
COMPARER = r"d:\VScodeWorkspace\loy_showdown\tools\ui_compare\ui_compare.py"

PAIRS = [
    ("about-vs-about", "about", "about"),
    ("config_hub-vs-config", "config_hub", "config"),
    ("query_hub-vs-query", "query_hub", "query"),
    ("tools_hub-vs-tools", "tools_hub", "tools"),
    ("profile-vs-profile", "profile", "profile"),
    ("settings-vs-settings", "settings", "settings"),
    ("type_chart-vs-type_chart", "type_chart", "type_chart"),
    ("pet_list-vs-pets", "pet_list", "pets"),
    ("skill_list-vs-skills", "skill_list", "skills"),
    ("team_list-vs-team_list", "team_list", "team_list"),
    ("main_shell-vs-showdown", "main_shell", "showdown"),
    # ── 批次 6 扩充（2026-08-21）：Flutter 采集扩展至 26 页后新增对比对 ──
    ("transmission-vs-transmission", "transmission", "transmission"),
    ("speed_ranking-vs-speed_ranking", "speed_ranking", "speed_ranking"),
    ("data_hub-vs-data_hub", "data_hub", "data_hub"),
    ("analytics-vs-analytics", "analytics", "analytics"),
    ("leaderboard-vs-leaderboard", "leaderboard", "leaderboard"),
    ("terms-vs-terms", "terms", "terms"),
    ("pokedex_hub-vs-pokedex_hub", "pokedex_hub", "pokedex_hub"),
    ("article_zone-vs-article_zone", "article_zone", "article_zone"),
    # ── 批次 6c 扩充（2026-08-21）：覆盖消息/账户/编辑/杂项类页面 ──
    ("chat_settings-vs-chat_settings", "chat_settings", "chat_settings"),
    ("message_settings-vs-message_settings", "message_settings", "message_settings"),
    ("reply_mention-vs-reply_mention", "reply_mention", "reply_mention"),
    ("official_messages-vs-official_messages", "official_messages", "official_messages"),
    ("anti_harassment-vs-anti_harassment", "anti_harassment", "anti_harassment"),
    ("proposal_submit-vs-proposal_submit", "proposal_submit", "proposal_submit"),
    ("my_proposals-vs-my_proposals", "my_proposals", "my_proposals"),
    ("my_submissions-vs-my_submissions", "my_submissions", "my_submissions"),
    ("article_editor-vs-article_editor", "article_editor", "article_editor"),
    ("conversation_list-vs-conversations", "conversation_list", "conversations"),
    ("contacts-vs-contacts", "contacts", "contacts"),
    ("new_followers-vs-new_followers", "new_followers", "new_followers"),
    ("likes_received-vs-likes_received", "likes_received", "likes_received"),
    ("lineup_scan-vs-lineup_scan", "lineup_scan", "lineup_scan"),
    ("pet_version_adjustments-vs-pet_version_adjustments", "pet_version_adjustments", "pet_version_adjustments"),
    ("region_calibration-vs-region_calibration", "region_calibration", "region_calibration"),
    ("battle_assistant_scan-vs-battle_assistant_scan", "battle_assistant_scan", "battle_assistant_scan"),
    ("debug_battle-vs-debug_battle", "debug_battle", "debug_battle"),
    ("pet_compare_select-vs-pet_compare_select", "pet_compare_select", "pet_compare_select"),
    ("edit_profile-vs-edit_profile", "edit_profile", "edit_profile"),
    ("damage_calculator-vs-damage", "damage_calculator", "damage"),
    ("team_edit-vs-teams", "team_edit", "teams"),
    # ── 批次 6e 扩充（2026-08-21）：带参详情页 ──
    ("pet_detail-vs-pets_detail", "pet_detail", "pets_f1bf332da2ec2cc3"),
    ("skill_detail-vs-skill_detail", "skill_detail", "skill_7000090"),
    ("pet_data_detail-vs-pet_data_detail", "pet_data_detail", "pet_data_f1bf332da2ec2cc3"),
    ("article_detail-vs-article_detail", "article_detail", "article_detail_1"),
    ("plaza_lineup_detail-vs-plaza_lineup_detail", "plaza_lineup_detail", "plaza_lineup_team_mock_1"),
    ("battle_list-vs-battle_list", "battle_list", "battle_list"),
    ("feedback-vs-feedback", "feedback", "feedback"),
    ("invitation-vs-invitation", "invitation", "invitation"),
    ("announcements-vs-announcements", "announcements", "announcements"),
    ("support_author-vs-support_author", "support_author", "support_author"),
    ("splash-vs-splash", "splash", "splash"),
]

ok = fail = 0
for name, fs, as_ in PAIRS:
    cmd = [
        sys.executable, COMPARER,
        "--baseline", f"{SNAP_F}\\{fs}.uss.json",
        "--target", f"{SNAP_A}\\{as_}.uss.json",
        "--mode", "hybrid", "--tolerance", "1",
        "--out", f"{OUT}\\{name}.diff.json",
        "--report-md", f"{OUT}\\{name}.diff.md",
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
    if r.returncode == 0:
        ok += 1
        print(f"OK {name}")
    else:
        fail += 1
        print(f"FAIL {name}: {r.stderr[-500:]}")
print(f"\ndone: ok={ok} fail={fail}")
