#!/usr/bin/env python3
"""Fix remaining Android compilation errors."""
import pathlib, shutil

ROOT = pathlib.Path("d:/VScodeWorkspace/loy_showdown/android/app/src/main/java/com/loyshowdown/app")

# 1. Fix MappingDetector.kt - JSONObject type
f = ROOT / "service" / "MappingDetector.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("org.json.JSONObject", "com.google.gson.JsonObject")
c = c.replace("import org.json.JSONObject", "import com.google.gson.JsonObject")
f.write_text(c, encoding="utf-8")
print(f"[FIX] MappingDetector.kt (JSONObject type)")

# 2. Fix RecognitionService.kt - initTemplates
f = ROOT / "service" / "RecognitionService.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("initTemplates(", "initDatabase(")
c = c.replace("import com.loyshowdown.app.service.initTemplates", "")
f.write_text(c, encoding="utf-8")
print(f"[FIX] RecognitionService.kt (initTemplates -> initDatabase)")

# 3. Fix LineupRecognitionViewModel.kt - initTemplates
f = ROOT / "viewmodel" / "LineupRecognitionViewModel.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("initTemplates(", "initDatabase(")
f.write_text(c, encoding="utf-8")
print(f"[FIX] LineupRecognitionViewModel.kt (initTemplates -> initDatabase)")

# 4. Fix AnimationUtils.kt - add Modifier import
f = ROOT / "ui" / "components" / "AnimationUtils.kt"
c = f.read_text(encoding="utf-8", errors="replace")
if "import androidx.compose.ui.Modifier" not in c:
    c = c.replace("package com.loyshowdown.app.ui.components",
                  "package com.loyshowdown.app.ui.components\nimport androidx.compose.ui.Modifier")
f.write_text(c, encoding="utf-8")
print(f"[FIX] AnimationUtils.kt (Modifier import)")

# 5. Fix ResponsiveUtils.kt - isSpecified -> isUnspecified
f = ROOT / "ui" / "components" / "ResponsiveUtils.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace(".isSpecified", ".isUnspecified")
f.write_text(c, encoding="utf-8")
print(f"[FIX] ResponsiveUtils.kt (isSpecified -> isUnspecified)")

# 6. Fix DebugBattleScreen.kt - smart cast on delegated property
f = ROOT / "ui" / "screens" / "DebugBattleScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("error != null", "(error as? String) != null")
c = c.replace("error!!", "error as String")
f.write_text(c, encoding="utf-8")
print(f"[FIX] DebugBattleScreen.kt (smart cast)")

# 7. Fix LocalAiBattleScreen.kt - smart cast on delegated property
f = ROOT / "ui" / "screens" / "LocalAiBattleScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("snapshot != null", "(snapshot as? BattleSnapshot) != null")
c = c.replace("snapshot!!", "snapshot as BattleSnapshot")
f.write_text(c, encoding="utf-8")
print(f"[FIX] LocalAiBattleScreen.kt (smart cast)")

# 8. Fix ChatScreen.kt - Dp import + BigDecimal
f = ROOT / "ui" / "screens" / "ChatScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
if "import androidx.compose.ui.unit.dp" not in c:
    c = c.replace("package com.loyshowdown.app.ui.screens",
                  "package com.loyshowdown.app.ui.screens\nimport androidx.compose.ui.unit.dp")
c = c.replace("screenWidth * 0.72f", "(screenWidth.value * 0.72f).dp")
c = c.replace("import kotlin.math.*", "import kotlin.math.*\nimport java.math.BigDecimal")
f.write_text(c, encoding="utf-8")
print(f"[FIX] ChatScreen.kt (Dp + BigDecimal)")

# 9. Fix ReplyMentionScreen.kt - tabIndicatorOffset
f = ROOT / "ui" / "screens" / "ReplyMentionScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("tabIndicatorOffset", "TabIndicatorOffset")
if "import androidx.compose.material3.TabIndicatorOffset" not in c:
    c = c.replace("package com.loyshowdown.app.ui.screens",
                  "package com.loyshowdown.app.ui.screens\nimport androidx.compose.material3.TabIndicatorOffset")
f.write_text(c, encoding="utf-8")
print(f"[FIX] ReplyMentionScreen.kt (tabIndicatorOffset)")

# 10. Fix LineupExtractedBuildDetailScreen.kt - type -> typeName
f = ROOT / "ui" / "screens" / "LineupExtractedBuildDetailScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
c = c.replace("type =", "typeName =")
c = c.replace("type:", "typeName:")
f.write_text(c, encoding="utf-8")
print(f"[FIX] LineupExtractedBuildDetailScreen.kt (type -> typeName)")

# 11. Fix PetBuildDetailScreen.kt - SectionTitle ambiguity
f = ROOT / "ui" / "screens" / "PetBuildDetailScreen.kt"
c = f.read_text(encoding="utf-8", errors="replace")
# Rename one SectionTitle to SectionTitleLabel
c = c.replace("fun SectionTitle(title: String)",
              "fun SectionTitleLabel(title: String)")
c = c.replace("SectionTitle(", "SectionTitleLabel(")
f.write_text(c, encoding="utf-8")
print(f"[FIX] PetBuildDetailScreen.kt (SectionTitle -> SectionTitleLabel)")

# 12. Fix LoyShowdownApp.kt - @OptIn + activity + navController
f = ROOT / "ui" / "LoyShowdownApp.kt"
c = f.read_text(encoding="utf-8", errors="replace")
# Add @OptIn
c = c.replace(
    "fun LoyShowdownApp()",
    "@OptIn(ExperimentalMaterial3WindowSizeClassApi::class)\nfun LoyShowdownApp()"
)
# Add activity parameter
c = c.replace(
    "currentWindowSizeClass()",
    "currentWindowSizeClass(activity = LocalContext.current as Activity)"
)
# Fix navController -> onBack
c = c.replace(
    "navController = navController,",
    "onBack = { navController.popBackStack() },"
)
# Fix conversationId
c = c.replace(
    "conversationId =",
    "conversationId ="
)
f.write_text(c, encoding="utf-8")
print(f"[FIX] LoyShowdownApp.kt (@OptIn + params)")

# 13. Fix @OptIn for stickyHeader screens
for screen in ["ContactsScreen", "LikesReceivedScreen", "NewFollowersScreen", "OfficialMessagesScreen"]:
    f = ROOT / "ui" / "screens" / f"{screen}.kt"
    if not f.exists():
        print(f"[SKIP] {screen}.kt (not found)")
        continue
    c = f.read_text(encoding="utf-8", errors="replace")
    if "ExperimentalFoundationApi::class" not in c:
        c = c.replace(
            f"fun {screen}(",
            f"@OptIn(ExperimentalFoundationApi::class)\nfun {screen}("
        )
    f.write_text(c, encoding="utf-8")
    print(f"[FIX] {screen}.kt (@OptIn)")

print("\nDone. Run gradlew assembleDebug to verify.")