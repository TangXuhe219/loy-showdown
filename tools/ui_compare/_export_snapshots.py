# -*- coding: utf-8 -*-
"""从真机导出 USS 快照到 snapshots/android/（二进制安全，逐文件覆盖）。"""
import subprocess

ROUTES = ["showdown", "query", "config", "profile", "battle", "pets", "teams", "damage",
          "advisor", "settings", "speed_ranking", "transmission", "type_chart", "data_hub",
          "skills", "tools", "terms", "pet_builds", "plaza_lineup", "article_zone",
          "message_center", "team_list", "analytics", "pokedex_hub", "leaderboard", "about",
          # 批次 6c：消息/账户/编辑/杂项类
          "chat_settings", "message_settings", "reply_mention", "official_messages",
          "anti_harassment", "proposal_submit", "my_proposals", "my_submissions",
          "article_editor", "conversations", "contacts", "new_followers",
          "likes_received", "lineup_scan", "pet_version_adjustments",
          "region_calibration", "battle_assistant_scan", "debug_battle",
          "floating_battle_test", "pet_compare_select", "edit_profile",
          "battle_list", "feedback", "invitation", "announcements",
          "support_author", "splash",
          # 批次 6e：带参详情页（route.replace("/","_") 生成的文件名）
          "pets_f1bf332da2ec2cc3", "skill_7000090", "pet_data_f1bf332da2ec2cc3",
          "article_detail_1", "plaza_lineup_team_mock_1"]

out_dir = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
ok = fail = 0
for r in ROUTES:
    proc = subprocess.run(
        ["adb", "exec-out", "run-as", "com.loyshowdown.app", "cat", "files/ui_snapshots/%s.uss.json" % r],
        capture_output=True,
    )
    path = "%s\\%s.uss.json" % (out_dir, r)
    if proc.returncode == 0 and len(proc.stdout) > 100:
        with open(path, "wb") as f:
            f.write(proc.stdout)
        ok += 1
    else:
        fail += 1
        print("FAIL", r, "rc=%s len=%s err=%s" % (proc.returncode, len(proc.stdout), proc.stderr[:120]))
print("exported ok=%d fail=%d" % (ok, fail))
