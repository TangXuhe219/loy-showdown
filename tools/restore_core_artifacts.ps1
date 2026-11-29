# tools/restore_core_artifacts.ps1
#
# Loy Showdown · Rust Core 产物还原脚本（主 App 产物依赖切换 · 开发期）
#
# 实际实现效果：
# - 从 core/artifacts/ 读取指定版本的产物包（loy-core-<artifact>-<ver>.zip）
# - 数据提取后按包内 SHA256SUMS 逐文件校验（防篡改 / 防缺件）
# - 还原到主 App 消费位置：
#     android：jniLibs/{arm64-v8a,armeabi-v7a}/libloy_showdown_ffi.so
#              + src/main/java/uniffi/.../loy_showdown_ffi.kt（绑定，唯一副本）
#              + app/libs/loy_showdown_ffi.dll（host dll，JVM 单测加载）
#     wasm：   desktop/web/packages/web-app/public/wasm/（damage-core + battle-core）
#   ★2026-11-28：不再写 app/libs/uniffi/ 绑定副本（spectate-core 已改引用 :core:data 那一份）。
#     双副本 + 产物包版本不齐曾导致「dex 要的 checksum 方法 .so 没导出」⇒ 装机闪退
#     （1.0.30 vc47 事故）；构建期由 tools/check_ffi_bindings_match.py 硬闸兜底。
# - 还原后功能验证：
#     Android 运行 :app:compileDebugKotlin 回归
#     Web 运行 core/wasm/verify_wasm.mjs（数值断言）或前端 vite build
#
# 临时依赖方案（ADR-009 §九风险行）：若产物链路未就绪，feature 可临时依赖本地 core/
# 直接编译（tools/run_binding_gen.py + core/wasm/build.ps1），仅限开发期，发版前必须切回产物。
#
# 用法：
#   .\tools\restore_core_artifacts.ps1 -Artifact android -Version 0.1.0
#   .\tools\restore_core_artifacts.ps1 -Artifact wasm               # 省略 -Version = 取最新
#   .\tools\restore_core_artifacts.ps1 -Artifact all
#
# ✅ 符合 L1-012（跨语言边界经产物收敛，禁止源码跨仓直连）、L2-011（产物依赖避免复制）、
#    ADR-008 S3（core 产物按 tag 消费）

param(
    [ValidateSet("android", "wasm", "all")]
    [string]$Artifact = "all",

    # 产物版本；空 = 自动取 core/artifacts/ 下最新版本
    [string]$Version = "",

    # Android 目标工程根目录（ADR-008：loy-assistant 独立仓亦可还原）；
    # 空 = 默认主 App（<repo>/android）。设置为 loy-assistant 根目录时，
    # Android jniLibs/绑定/host dll 将还原到该工程的 app/ 下。
    [string]$AndroidProjectRoot = ""
)

# ⚠️ 不用 $ErrorActionPreference='Stop'：PowerShell 5.1 会把 native 命令 stderr 包装为
# NativeCommandError（与 tools/build_core_artifacts.ps1 同因）。改用 Continue + 关键
# cmdlet 显式 -ErrorAction Stop。
$ErrorActionPreference = "Continue"

$Root        = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ArtifactDir = Join-Path $Root "core\artifacts"
# Android 目标工程根：优先使用 -AndroidProjectRoot（ADR-008 loy-assistant），否则主 App。
$AndroidRoot = if ($AndroidProjectRoot) { $AndroidProjectRoot } else { Join-Path $Root "android" }
$AndroidJni  = Join-Path $AndroidRoot "app\src\main\jniLibs"
# 2026-11-23：绑定唯一归属 = :core:data 模块（ADR-385 模块化后）。
# 旧落点 app/src/main/java/uniffi 与模块内绑定**重复定义**，R8 报
# 「CaptureActivityListener$Companion is defined multiple times」导致整包构建失败。
$AndroidBind = Join-Path $AndroidRoot "core\data\src\main\java\com\loyshowdown\core\data\uniffi\loy_showdown_ffi"
$AndroidLibs = Join-Path $AndroidRoot "app\libs"
$WebWasmDir  = Join-Path $Root "desktop\web\packages\web-app\public\wasm"

function Write-Step { param([string]$Msg) Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Msg" -ForegroundColor Cyan }
function Write-Ok   { param([string]$Msg) Write-Host "  ✓ $Msg" -ForegroundColor Green }
function Write-Fail { param([string]$Msg) Write-Host "  ✗ $Msg" -ForegroundColor Red }

# ── 校验数据提取目录与 SHA256SUMS 一致 ──
function Test-Sha256Manifest {
    param([string]$Dir, [string]$ManifestPath)
    foreach ($line in Get-Content $ManifestPath) {
        if ($line -notmatch '^([0-9a-f]{64})\s\s(.+)$') { continue }
        $expected = $Matches[1]
        $file = Join-Path $Dir ($Matches[2].Replace('/', '\'))
        if (-not (Test-Path $file)) { throw "校验失败：清单文件缺失 $($Matches[2])" }
        $actual = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
        if ($actual -ne $expected) {
            throw "校验失败：$($Matches[2]) SHA256 不匹配（期望 $expected，实际 $actual）"
        }
    }
    Write-Ok "SHA-256 校验通过（$ManifestPath）"
}

# ── 版本比较（x.y.z 主序；带 -rcN 后缀视为低于同号正式版） ──
function Compare-CoreVersion {
    param([string]$a, [string]$b)
    $pa = if ($a -match '^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$') { @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], $Matches[4]) } else { @(0,0,0,$a) }
    $pb = if ($b -match '^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$') { @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], $Matches[4]) } else { @(0,0,0,$b) }
    for ($i = 0; $i -lt 3; $i++) {
        if ($pa[$i] -ne $pb[$i]) { return $pa[$i] - $pb[$i] }
    }
    # 主版本相等：无后缀 > 有后缀
    if ([string]::IsNullOrEmpty($pa[3]) -and -not [string]::IsNullOrEmpty($pb[3])) { return 1 }
    if (-not [string]::IsNullOrEmpty($pa[3]) -and [string]::IsNullOrEmpty($pb[3])) { return -1 }
    return 0
}

# ── 选定产物包：-Version 指定或取最新 ──
function Select-ArtifactZip {
    param([string]$ArtifactKey)
    $pattern = "loy-core-$ArtifactKey-*.zip"
    $zips = Get-ChildItem $ArtifactDir -Filter $pattern -File -ErrorAction SilentlyContinue
    if (-not $zips) { throw "未找到产物包：$pattern（请先运行 tools\build_core_artifacts.ps1）" }
    if ($Version) {
        $zip = $zips | Where-Object { $_.BaseName -eq "loy-core-$ArtifactKey-$Version" } | Select-Object -First 1
        if (-not $zip) { throw "未找到版本 $Version 的产物包（$pattern）" }
        return $zip
    }
    # 取版本号最大者
    $best = $null; $bestVer = ""
    foreach ($z in $zips) {
        if ($z.BaseName -match "^loy-core-$ArtifactKey-(.+)$") {
            $v = $Matches[1]
            if (-not $bestVer -or (Compare-CoreVersion $v $bestVer) -gt 0) { $best = $z; $bestVer = $v }
        }
    }
    if (-not $best) { throw "产物包版本解析失败（$pattern）" }
    return $best
}

# ── 还原（数据提取 → 校验 → 拷贝） ──
function Restore-Zip {
    param([System.IO.FileInfo]$Zip, [string]$Kind)
    Write-Step "还原 $($Zip.BaseName) → $Kind"

    $tmp = Join-Path $ArtifactDir "_restore_tmp"
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction Stop }
    New-Item -ItemType Directory -Force -Path $tmp -ErrorAction Stop | Out-Null
    Expand-Archive -Path $Zip.FullName -DestinationPath $tmp -Force -ErrorAction Stop

    # 1) 包内 SHA-256 校验
    Test-Sha256Manifest -Dir $tmp -ManifestPath (Join-Path $tmp "SHA256SUMS")

    if ($Kind -eq "android") {
        # 2) jniLibs（两 ABI）
        if (Test-Path (Join-Path $tmp "jniLibs")) {
            New-Item -ItemType Directory -Force -Path $AndroidJni -ErrorAction Stop | Out-Null
            Copy-Item (Join-Path $tmp "jniLibs\*") $AndroidJni -Recurse -Force -ErrorAction Stop
            Write-Ok "jniLibs → $AndroidJni"
        }
        else { throw "产物包缺少 jniLibs/ 目录" }

        # 3) UniFFI 绑定（唯一副本 → :core:data）
        if (Test-Path (Join-Path $tmp "libs\uniffi\loy_showdown_ffi\loy_showdown_ffi.kt")) {
            New-Item -ItemType Directory -Force -Path $AndroidBind -ErrorAction Stop | Out-Null
            Copy-Item (Join-Path $tmp "libs\uniffi\loy_showdown_ffi\loy_showdown_ffi.kt") (Join-Path $AndroidBind "loy_showdown_ffi.kt") -Force -ErrorAction Stop
            # 清掉历史遗留的副本目录（2026-11-28 起不再写；留在盘上会被构建期闸判为「两份不同批」）
            $staleLibsBind = Join-Path $AndroidLibs "uniffi\loy_showdown_ffi"
            if (Test-Path $staleLibsBind) { Remove-Item -Recurse -Force $staleLibsBind -ErrorAction SilentlyContinue }
            Write-Ok "绑定 → $AndroidBind（app/libs/uniffi 副本已废弃并清理）"
        }
        else { throw "产物包缺少 UniFFI 绑定" }

        # 4) host dll（JVM 单测）
        if (Test-Path (Join-Path $tmp "libs\loy_showdown_ffi.dll")) {
            New-Item -ItemType Directory -Force -Path $AndroidLibs -ErrorAction Stop | Out-Null
            Copy-Item (Join-Path $tmp "libs\loy_showdown_ffi.dll") (Join-Path $AndroidLibs "loy_showdown_ffi.dll") -Force -ErrorAction Stop
            Write-Ok "host dll → $AndroidLibs\loy_showdown_ffi.dll"
        }
        else { throw "产物包缺少 host dll（libs\loy_showdown_ffi.dll）" }
    }
    elseif ($Kind -eq "wasm") {
        # 2) web-app public/wasm（damage-core + battle-core 全套）
        New-Item -ItemType Directory -Force -Path $WebWasmDir -ErrorAction Stop | Out-Null
        Get-ChildItem $tmp -File | Where-Object { $_.Extension -in @(".js", ".wasm", ".ts") } | ForEach-Object {
            Copy-Item $_.FullName (Join-Path $WebWasmDir $_.Name) -Force -ErrorAction Stop
        }
        Write-Ok "wasm 产物 → $WebWasmDir"
        $wasmBg = Join-Path $WebWasmDir "damage-core_bg.wasm"
        if (Test-Path $wasmBg) {
            Write-Ok "damage-core_bg.wasm $([math]::Round((Get-Item $wasmBg).Length / 1KB)) KB"
        }
    }

    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction Stop }
    Write-Ok "还原完成：$($Zip.Name)"
}

# ══════════════════════════════════════════════════════
#  主流程
# ══════════════════════════════════════════════════════
if (-not (Test-Path $ArtifactDir)) {
    throw "产物目录不存在：$ArtifactDir（请先运行 tools\build_core_artifacts.ps1）"
}

if ($Artifact -in @("all", "android")) {
    $zip = Select-ArtifactZip "android"
    Restore-Zip -Zip $zip -Kind "android"
}
if ($Artifact -in @("all", "wasm")) {
    $zip = Select-ArtifactZip "wasm"
    Restore-Zip -Zip $zip -Kind "wasm"
}

Write-Host ""
Write-Host "════════════════════════════════════════════" -ForegroundColor Green
Write-Host "  还原完成。建议回归验证：" -ForegroundColor Green
Write-Host "  - Android：cd android && .\gradlew :app:compileDebugKotlin" -ForegroundColor Yellow
Write-Host "  - Web：node core\wasm\verify_wasm.mjs（数值断言）" -ForegroundColor Yellow
Write-Host "════════════════════════════════════════════" -ForegroundColor Green

