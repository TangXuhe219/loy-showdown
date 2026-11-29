#!/usr/bin/env python3
"""一次性脚本（2026-09-25）：给非组合色映射函数/harmonyCardShadow 补 @Composable 注解。
主题感知取色（LoyThemeColors）要求组合期求值。行号基于 migrate2 编译错误清单。"""
from pathlib import Path

REPO = Path(r"D:/VScodeWorkspace/loy_showdown/android")
# (相对路径, 函数签名行号)
TARGETS = [
    ("feature/battle-ui/src/main/java/com/loyshowdown/feature/battleui/DebugBattleScreen.kt", 1689),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/components/SpeedCompareResultView.kt", 156),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/AnalyticsScreen.kt", 971),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/DataHubScreen.kt", 910),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/PetDataDetailScreen.kt", 785),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/PatchEntriesUi.kt", 176),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/SpeedRankingScreen.kt", 790),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/TermGlossaryDetailScreen.kt", 1008),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/TermGlossaryScreen.kt", 486),
    ("feature/battle-ui/src/main/java/com/loyshowdown/feature/battleui/AdvisorScreen.kt", 858),
    ("feature/battle-ui/src/main/java/com/loyshowdown/feature/battleui/BattleListScreen.kt", 274),
    ("feature/battle-ui/src/main/java/com/loyshowdown/feature/battleui/FloatingBattleTestScreen.kt", 529),
    ("feature/tools/src/main/java/com/loyshowdown/feature/tools/ui/screens/DamageCalcScreen.kt", 2229),
]

for rel, lineno in TARGETS:
    p = REPO / rel
    lines = p.read_text(encoding="utf-8").splitlines(keepends=True)
    idx = lineno - 1
    if "@Composable" in lines[idx - 1] if idx > 0 else False:
        print(f"skip (already annotated): {rel}:{lineno}")
        continue
    lines.insert(idx, "@Composable\n")
    text = "".join(lines)
    if rel.endswith("PatchEntriesUi.kt") and "import androidx.compose.runtime" not in text:
        # 补 import：插在首个 import 行前
        for i, line in enumerate(lines):
            if line.startswith("import "):
                lines.insert(i, "import androidx.compose.runtime.Composable\n")
                break
        text = "".join(lines)
    p.write_text(text, encoding="utf-8", newline="")
    print(f"annotated: {rel}:{lineno}")
