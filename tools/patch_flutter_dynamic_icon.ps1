# 本地补丁脚本：为 flutter_dynamic_icon 2.1.0 创建 third_party 补丁副本
# 背景：flutter_dynamic_icon 2.1.0 使用 v1 embedding API（PluginRegistry.Registrar），
#       Flutter 3.44 已移除该类，导致 Android 编译失败（cannot find symbol）。
#       上游无修复版本，故采用本地补丁副本（pubspec.yaml dependency_overrides path 指向）。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\patch_flutter_dynamic_icon.ps1

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$targetDir = Join-Path $repoRoot 'third_party\flutter_dynamic_icon'

# 1. 定位 pub cache 中 flutter_dynamic_icon-2.1.0 源码
$sourceDir = $null
foreach ($hosted in @("$env:LOCALAPPDATA\Pub\Cache\hosted\pub.flutter-io.cn",
                      "$env:LOCALAPPDATA\Pub\Cache\hosted\pub.dev")) {
    $candidate = Join-Path $hosted 'flutter_dynamic_icon-2.1.0'
    if (Test-Path $candidate) {
        $sourceDir = $candidate
        break
    }
}
if (-not $sourceDir) {
    # 兼容 PUB_CACHE 自定义路径
    $envPubCache = $env:PUB_CACHE
    if ($envPubCache) {
        $candidate = Join-Path $envPubCache 'hosted\pub.flutter-io.cn\flutter_dynamic_icon-2.1.0'
        if (Test-Path $candidate) { $sourceDir = $candidate }
    }
}
if (-not $sourceDir) {
    Write-Error '未找到 flutter_dynamic_icon-2.1.0 源码，请先运行 flutter pub get'
    exit 1
}

# 2. 复制到 third_party（已存在则跳过复制）
if (-not (Test-Path $targetDir)) {
    Copy-Item $sourceDir $targetDir -Recurse
    Write-Output "copied $sourceDir -> $targetDir"
} else {
    Write-Output "third_party\flutter_dynamic_icon 已存在，跳过复制"
}

# 3. 应用 v1 embedding 移除补丁（幂等）
$javaFile = Join-Path $targetDir 'android\src\main\java\io\github\tastelessjolt\flutterdynamicicon\FlutterDynamicIconPlugin.java'
$content = [System.IO.File]::ReadAllText($javaFile)

$v1Method = @'
  @SuppressWarnings("deprecation")
  public static void registerWith(io.flutter.plugin.common.PluginRegistry.Registrar registrar) {
    final FlutterDynamicIconPlugin plugin = new FlutterDynamicIconPlugin();
    plugin.setupChannel(registrar.messenger(), registrar.context());
  }

'@
if ($content.Contains($v1Method)) {
    $content = $content.Replace($v1Method, @'
  // 2026-08-07 本地补丁：移除 v1 embedding 的 registerWith(Registrar) 方法。
  // 根因：Flutter 3.44 已移除 io.flutter.plugin.common.PluginRegistry.Registrar（v1 API），
  // 该方法导致 "cannot find symbol" 编译错误。
  // 影响面：v1 注册入口在当前 Flutter 版本不再被调用（GeneratedPluginRegistrant 走 v2），
  // 删除后插件功能完全不受影响（onAttachedToEngine 为 v2 注册入口）。

'@)
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($javaFile, $content, $utf8NoBom)
    Write-Output "patched: removed v1 registerWith(Registrar)"
} elseif ($content.Contains('onAttachedToEngine(FlutterPlugin.FlutterPluginBinding binding)')) {
    Write-Output "already patched (v2 onAttachedToEngine present)"
} else {
    Write-Error '补丁目标未命中，请检查插件源码结构'
    exit 1
}

Write-Output 'flutter_dynamic_icon 补丁副本就绪'
