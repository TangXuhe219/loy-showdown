#!/usr/bin/env python3
"""Fix missing imports in Android Kotlin files."""
import pathlib

ROOT = pathlib.Path("d:/VScodeWorkspace/loy_showdown/android/app/src/main/java/com/loyshowdown/app")

FIXES = {
    "ui/screens/AboutScreen.kt": ["import androidx.compose.ui.unit.dp"],
    "ui/screens/SupportAuthorScreen.kt": ["import androidx.compose.ui.unit.dp", "import androidx.compose.ui.graphics.graphicsLayer"],
    "ui/screens/AntiHarassmentScreen.kt": ["import androidx.compose.ui.unit.sp"],
    "ui/screens/ChatScreen.kt": ["import androidx.compose.ui.unit.dp"],
    "ui/screens/TeamEditScreen.kt": ["import androidx.compose.ui.graphics.Color"],
    "ui/screens/ReplyMentionScreen.kt": ["import androidx.compose.material3.tabIndicatorOffset"],
    "ui/components/AnimationUtils.kt": ["import androidx.compose.animation.core.animateFloatAsState", "import androidx.compose.animation.core.tween", "import androidx.compose.runtime.Composable", "import androidx.compose.runtime.getValue"],
    "ui/screens/BattleScreen.kt": ["import com.loyshowdown.app.viewmodel.BattleViewModel", "import com.loyshowdown.app.ui.components.TypeChip"],
    "ui/screens/AnalyticsScreen.kt": ["import com.loyshowdown.app.ui.components.caption"],
    "ui/screens/AiBattleMatchmakingScreen.kt": ["import com.loyshowdown.app.ui.components.caption"],
    "ui/screens/EditProfileScreen.kt": ["import com.loyshowdown.app.ui.components.caption"],
    "ui/screens/LineupScanResultScreen.kt": ["import com.loyshowdown.app.data.model.LineupPetInfo"],
    "ui/LoyShowdownApp.kt": ["import com.loyshowdown.app.ui.screens.ProposalSubmitScreen", "import com.loyshowdown.app.ui.screens.MyProposalsScreen", "import com.loyshowdown.app.ui.screens.ArticleContentEditorScreen"],
}

for rel_path, imports in FIXES.items():
    full_path = ROOT / rel_path
    if not full_path.exists():
        print(f"[SKIP] {rel_path} (not found)")
        continue
    content = full_path.read_text(encoding="utf-8", errors="replace")
    existing = {line.strip() for line in content.split(chr(10)) if line.startswith("import ")}
    new_imports = [imp for imp in imports if imp not in existing]
    if not new_imports:
        print(f"[OK] {rel_path}")
        continue
    lines = content.split(chr(10))
    insert_pos = 1
    for i, line in enumerate(lines):
        if line.startswith("package "):
            insert_pos = i + 1
            break
    for imp in reversed(new_imports):
        lines.insert(insert_pos, imp)
    full_path.write_text(chr(10).join(lines), encoding="utf-8")
    print(f"[FIX] {rel_path} (+{len(new_imports)})")

print("Done.")