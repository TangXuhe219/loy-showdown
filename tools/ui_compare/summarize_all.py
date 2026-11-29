# -*- coding: utf-8 -*-
"""USS 全量对比汇总：读取所有 reports/*-vs-*.diff.json + 两端快照，
产出统一摘要 + key 覆盖检查 + 修复清单。

用法：python tools/ui_compare/summarize_all.py
输出：reports/00_全量对比汇总.md
"""
import json
import os
from collections import defaultdict

REPORTS_DIR = r"d:\VScodeWorkspace\loy_showdown\reports"
SNAP_FLUTTER = r"d:\VScodeWorkspace\loy_showdown\snapshots\flutter"
SNAP_ANDROID = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
OUT = os.path.join(REPORTS_DIR, "00_全量对比汇总.md")

# (报告名, Flutter 快照, Android 快照)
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
    # ── 批次 6 扩充（2026-08-21）──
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


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def collect_keys(root):
    out = []
    def walk(n):
        if isinstance(n, dict):
            loc = n.get("locator") or {}
            if isinstance(loc, dict) and loc.get("key"):
                out.append(loc["key"])
            for v in n.values():
                if isinstance(v, (dict, list)):
                    walk(v)
        elif isinstance(n, list):
            for v in n:
                walk(v)
    walk(root)
    return set(out)


def main():
    lines = []
    lines.append("# USS 全量对比汇总（Flutter ↔ Android）\n")
    lines.append("> 生成时间：2026-08-20 ｜ 模式：hybrid ｜ 容差：1.0dp ｜ 粒度：page\n")
    lines.append("## 一、各页面对比统计\n")
    lines.append("| 页面 | Flutter 节点 | Android 节点 | 匹配对 | 仅 Flutter | 仅 Android | P0 | P1 | P2 |")
    lines.append("|---|---|---|---|---|---|---|---|---|---|")

    t = defaultdict(int)
    for name, fs, as_ in PAIRS:
        d = load_json(os.path.join(REPORTS_DIR, f"{name}.diff.json"))
        s = d["summary"]
        t["matched"] += s["matched"]; t["flutterOnly"] += s["flutterOnly"]
        t["androidOnly"] += s["androidOnly"]; t["p0"] += s["p0"]
        t["p1"] += s["p1"]; t["p2"] += s["p2"]
        lines.append(
            f"| {name} | {s['totalNodes']['flutter']} | {s['totalNodes']['android']} | "
            f"**{s['matched']}** | {s['flutterOnly']} | {s['androidOnly']} | "
            f"**{s['p0']}** | {s['p1']} | {s['p2']} |")
    lines.append(
        f"| **合计** | - | - | **{t['matched']}** | {t['flutterOnly']} | {t['androidOnly']} | "
        f"**{t['p0']}** | {t['p1']} | {t['p2']} |\n")

    # 二、差异类型分布
    kind_tot = defaultdict(int)
    for name, _, _ in PAIRS:
        d = load_json(os.path.join(REPORTS_DIR, f"{name}.diff.json"))
        for diff in d["differences"]:
            kind_tot[(diff["severity"], diff["kind"])] += 1
    lines.append("## 二、P0/P1/P2 差异类型分布\n")
    lines.append("| 严重度 | 类型 | 数量 | 说明 |")
    lines.append("|---|---|---|---|")
    kind_note = {
        "structure": "结构失配：一端有节点另一端没有（粒度噪音 / 功能缺失 / 布局差异）",
        "geometry": "几何（坐标/尺寸/相对位置）超出容差",
        "text": "文本内容不一致",
        "style": "样式（颜色/圆角/字重等）不一致",
        "spacing": "间距不一致",
        "layout": "布局方向/对齐不一致",
        "content": "内容（图标/图片源等）不一致",
    }
    for (sev, kind), cnt in sorted(kind_tot.items(), key=lambda x: (-x[1])):
        lines.append(f"| {sev} | {kind} | {cnt} | {kind_note.get(kind, '')} |")
    lines.append("")

    # 三、统一 key 覆盖检查（两端快照实测）
    lines.append("## 三、统一 Key 覆盖检查（实测快照）\n")
    lines.append("| 页面 | Flutter keys | Android keys | 单端缺失（红色） |")
    lines.append("|---|---|---|---|")
    for name, fs, as_ in PAIRS:
        fk = collect_keys(load_json(os.path.join(SNAP_FLUTTER, f"{fs}.uss.json")))
        ak = collect_keys(load_json(os.path.join(SNAP_ANDROID, f"{as_}.uss.json")))
        missing_f = sorted(ak - fk)
        missing_a = sorted(fk - ak)
        miss = []
        if missing_f:
            miss.append(f"Android 有 Flutter 缺: {missing_f}")
        if missing_a:
            miss.append(f"Flutter 有 Android 缺: {missing_a}")
        lines.append(f"| {name} | {len(fk)} | {len(ak)} | {'；'.join(miss) if miss else '—'} |")
    lines.append("")
    lines.append("> 注：nav_tab_*/nav_content_* 属 MainShell 外壳，Flutter 端离线/等价外壳快照"
                 "不含 nav_content_*（桌面版同），Android 端含——为预期外壳差异。\n")

    # 四、修复清单
    lines.append("## 四、修复清单（按优先级）\n")
    lines.append("> 原则：P0 中「粒度噪音」（Flutter RenderObject 树细 vs Android 语义树粗）"
                 "为比较器已知降级项（规范 §4.4），优先修**功能/布局真实差异**。\n")
    fixes = [
        ("type_chart", "P0", "structure 326 / P2 451",
         "差异最大页：Flutter 687 节点 vs Android 83 节点（粒度差 ~8×）。",
         "属性克制表主体 grid 打 key（grid_type_table）+ 表头/行 key 细化，重采后降噪"),
        ("skill_list", "P0", "structure 111 / P1 39",
         "Android 技能页缺网格视图（grid_skill_list 功能缺失）。",
         "Android SkillListScreen 补网格/列表切换（对齐 Flutter）或 Flutter 侧改为列表主视图"),
        ("settings", "P0", "structure 102",
         "Flutter 117 节点 vs Android 32 节点（粒度差异主导）。",
         "Android SettingsScreen 语义树加粗（各设置项语义节点），或 Flutter 采集过滤纯文本"),
        ("pet_list", "P0", "structure 91 / P1 44",
         "Android 语义树有 checkbox/progress 等 Flutter 无对应；网格卡片结构不同。",
         "对齐网格卡片子节点结构 + Android 语义节点 role 映射（checkbox/progress → chip/badge）"),
        ("profile", "P0", "structure 73",
         "未登录态结构差异。",
         "逐项核对未登录 UI（头像/登录按钮/设置入口）两端结构"),
        ("team_list", "P0", "structure 63",
         "数据差异：Flutter mock 6 队 vs Android 空列表 EmptyState。",
         "Android 真机造 2+ 支队伍后重采验证（list_team_list 即出现）"),
        ("query_hub/config_hub", "P0", "structure 64 / 69",
         "入口卡片网格结构差异；Android ConfigHub 无搜索框（Flutter config_hub 有）。",
         "入口卡 key 细化；Android ConfigHub 决定是否补搜索框"),
    ]
    lines.append("| 页面 | 严重度 | 差异量 | 问题 | 建议动作 |")
    lines.append("|---|---|---|---|---|")
    for page, sev, cnt, prob, act in fixes:
        lines.append(f"| {page} | {sev} {cnt} | {prob} | {act} |")
    lines.append("")
    lines.append("## 五、系统级对齐（2026-08-20 已完成）\n")
    lines.append("### 5.1 已完成的系统级对齐")
    lines.append("1. **状态栏坐标系偏移**：Android 语义树 boundsInRoot 从窗口原点（含状态栏）")
    lines.append("   计算，Flutter mock 视口从 (0,0) 起。采集器新增 statusBarHeightDp 参数")
    lines.append("   （ViewCompat.getRootWindowInsets 获取，实测 WindowInsets.statusBars 返回 0），")
    lines.append("   所有节点 y 减偏移 + viewport 高度同步减偏移（relative.y 基准一致）。")
    lines.append("2. **视口尺寸统一**：Flutter mock 视口 1080×2400@2.625（411.4×914.3dp）")
    lines.append("   → 1200×2536@3.0（400×845.3dp，= 真机 d0e9e790 窗口减状态栏内容区），")
    lines.append("   消除 rect.w/h 与 relative 比例基准的系统噪音。")
    lines.append("3. **chip 角色映射修复**：未合并语义树中 FilterChip 的 label 文本是子节点，")
    lines.append("   roleOf 的「自身 config 有 Text → chip」启发式失效，误判为 checkbox；")
    lines.append("   visit 补查「可见子节点带文本 → chip」，skills 页 checkbox 清零（pets 剩 2 个真 checkbox）。")
    lines.append("4. **筛选交互统一（2026-08-20 用户决策）**：Flutter 列表页用下拉（FilterDropdown），")
    lines.append("   Android 此前用 FilterChip 行——交互形式不对称。新增共享组件")
    lines.append("   FilterDropdown.kt（Material3 ExposedDropdownMenuBox，语义 Role.DropdownList → dropdown），")
    lines.append("   PetListScreen 属性/排序、SkillListScreen 类型/属性/排序全部改下拉，")
    lines.append("   两端筛选结构对齐（skills dropdown=6 / pets dropdown=4，chip 清零）。")
    lines.append("5. **对比效果**：P0 1304→1241（pet_list 135→120、skill_list 178→161）；")
    lines.append("   P1 geometry 397→345→473（config_hub 单页 P1 136 为自动采集时序抖动——")
    lines.append("   列表容器高度异常，非真实回归；其余页面 P1 稳定）。")
    lines.append("")
    lines.append("### 5.2 剩余差异分类（已逐对核实）")
    lines.append("| 类别 | 性质 | 建议 |")
    lines.append("|---|---|---|")
    lines.append("| AppBar 高度：Android TopAppBar 108.7dp（64+状态栏44.7）vs Flutter 56dp | 平台规范差异（真机两端视觉差仅 8dp） | 报告标注，不改 UI |")
    lines.append("| 滚动容器边界：Flutter ListView 全宽含 16 padding vs Android scroll 容器 16~368 | 语义树口径（两端内容内边距实际均为 16dp） | 比较器口径降噪，非 UI 问题 |")
    lines.append("| 筛选交互形式：Flutter FilterDropdown（下拉）vs Android FilterChip 行 | 真实交互设计差异（功能均完整） | 两端各自设计保留；如需统一需改 Android 筛选区 |")
    lines.append("| 搜索框位置：Flutter AppBar 内 vs Android body 顶部 | 布局结构差异（功能一致） | 报告标注 |")
    lines.append("| 卡片真实尺寸（如 h 40 vs 66、内边距 16 vs 32） | 真实视觉差异（像素级，Material3 vs Flutter 默认） | 可选逐页对齐，收益低 |")
    lines.append("| team_list 数据差异（Flutter mock 6 队 vs Android 空列表） | 真实数据差异 | 真机造 2+ 队伍后重采 |")
    lines.append("")

    text = "\n".join(lines)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"written: {OUT} ({len(text)} chars)")


if __name__ == "__main__":
    main()
