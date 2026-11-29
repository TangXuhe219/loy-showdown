# ============================================================
# 仅用于本地开发调试的快速 APK 构建（非 Docker，非发版）
# ============================================================
# ⚠️ 注意：本脚本直接调用 flutter build apk --release，不经 Docker 黄金标准。
#   - 产出的 APK 签名取决于本地 android/keystore.properties 是否就位
#   - 正式发版必须用 tools/build_release_apk.ps1（走 Docker 流程 + 签名验证）
#   - 本脚本仅用于开发期快速验证功能，不应用于发布
# ============================================================
$ErrorActionPreference = 'Continue'
Set-Location D:\VScodeWorkspace\loy_showdown
# 清理无用资源文件（_bak.webp 等），避免打包进 APK
python tools/clean_unused_assets.py
flutter build apk --release 2>&1 | Out-String