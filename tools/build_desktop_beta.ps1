# ============================================================
# Loy Showdown — Windows 桌面 beta 一键构建（应用内更新签名）
# ============================================================
#
# 创建日期：2026-10-21（beta 改为 Tauri 应用内更新）
#
# 实际实现效果：
# 1. 校验签名私钥/密码文件存在（**仓库外**：%USERPROFILE%\.loy\updater.key / updater.password）
# 2. 构建前端（pnpm --filter desktop-app build）+ `tauri build --bundles nsis`
#    —— createUpdaterArtifacts=true 会额外产出 `<安装器>.exe.sig`
# 3. 调用 tools/publish_desktop_beta.py 生成 latest.json + 版本化安装器副本
# 4. 打印上传顺序（安装器 → latest-setup.exe → latest.json）
#
# 版本号：构建前先改四处（同版本）：
#   desktop/src-tauri/tauri.conf.json
#   desktop/src-tauri/Cargo.toml
#   desktop/web/packages/desktop-app/package.json
#   desktop/web/packages/desktop-app/src/lib/appVersion.ts
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File tools/build_desktop_beta.ps1
#   powershell -ExecutionPolicy Bypass -File tools/build_desktop_beta.ps1 -NotesFile deploy\notes.md
#
# 注意：
# - 私钥/密码**禁止入库**；丢失私钥或密码 = 老客户端无法验证新包（只能让用户重装）。
# - 首次接入 updater 的 1.0.19 必须手动发给测试者安装一次；之后的 1.0.20+ 走应用内更新。
# ============================================================

param(
    [string]$NotesFile = "",
    [string]$Notes = "",
    [switch]$SkipFrontendBuild,
    [switch]$SkipVersionCheck
)

$ErrorActionPreference = "Stop"

# 控制台 UTF-8：Python/tauri 的中文输出在 PowerShell 5.1 默认 GBK 下会变乱码（仅显示层）。
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONIOENCODING = "utf-8"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$KeyPath = Join-Path $env:USERPROFILE ".loy\updater.key"
$PasswordPath = Join-Path $env:USERPROFILE ".loy\updater.password"
$TauriDir = Join-Path $RepoRoot "desktop\src-tauri"
$NodeBin = Join-Path $RepoRoot "desktop\web\packages\desktop-app\node_modules\.bin"

if (-not (Test-Path $KeyPath)) { throw "缺少签名私钥：$KeyPath（npx tauri signer generate 生成，放仓库外）" }
if (-not (Test-Path $PasswordPath)) { throw "缺少私钥密码文件：$PasswordPath" }

$Version = (Get-Content (Join-Path $TauriDir "tauri.conf.json") -Raw | ConvertFrom-Json).version
Write-Host "[build-desktop-beta] 版本：$Version" -ForegroundColor Cyan

# 2026-10-21：版本占用预检——并行会话可能选了同一个下一版本；已发布的版本化安装器
# 不可覆盖（immutable），线上 latest 也不得回退。检查失败即停，避免白构建/冲突发布。
if (-not $SkipVersionCheck) {
    Write-Host "[build-desktop-beta] 版本占用预检…" -ForegroundColor Cyan
    & python (Join-Path $RepoRoot "tools\check_desktop_beta_version.py") --version $Version
    if ($LASTEXITCODE -ne 0) {
        throw "版本号 $Version 已被占用或预检失败——请先改四处版本号（-SkipVersionCheck 仅限离线构建）"
    }
}

# ── onnxruntime.dll 供给（R-20261102-003，2026-11-09 固化）─────────────────
# 实际实现效果：保证 $RepoRoot\assets\third_party\onnxruntime.dll 存在且主次版本 ≥ 1.31，
# 否则从「仓库外单点」或本机既有副本补上；都找不到则**显式失败**并打印获取命令。
#
# 为什么需要：ort rc.15 走 libloading 按名加载 exe 同目录的 onnxruntime.dll；`*.dll` 被
# .gitignore 排除 ⇒ 干净克隆 / 新 worktree 的 assets\third_party 为空，tauri build 会因
# bundle.resources 缺文件直接失败；若机器上退回到 System32 的 1.17 版本，OCR / 头像匹配 /
# 仲裁会全部静默不可用（2026-11-05 实测事故）。
#
# 来源单点（仓库外，与 updater.key 同策略）：%USERPROFILE%\.loy\onnxruntime\onnxruntime.dll
# 权威获取（须与 ort rc.15 匹配，≥1.31）：
#   pip download onnxruntime==1.31.0 --only-binary=:all: --platform win_amd64 --python-version 311 -d %TEMP%\ortdl
#   然后从 wheel 内 onnxruntime/capi/onnxruntime.dll 解出，放到上面的单点目录。
$OrtMinMajor = 1
$OrtMinMinor = 31
$OrtDst = Join-Path $RepoRoot "assets\third_party\onnxruntime.dll"

function Get-OrtMajorMinor([string]$Path) {
    if (-not (Test-Path $Path)) { return $null }
    $pv = (Get-Item $Path).VersionInfo.ProductVersion
    if (-not $pv) { return $null }
    $m = [regex]::Match($pv, '^(\d+)\.(\d+)')
    if (-not $m.Success) { return $null }
    return @{ Major = [int]$m.Groups[1].Value; Minor = [int]$m.Groups[2].Value; Raw = $pv }
}

function Test-OrtOk([string]$Path) {
    $v = Get-OrtMajorMinor $Path
    if ($null -eq $v) { return $false }
    return ($v.Major -gt $OrtMinMajor) -or (($v.Major -eq $OrtMinMajor) -and ($v.Minor -ge $OrtMinMinor))
}

Write-Host "[build-desktop-beta] 校验 onnxruntime.dll（≥ $OrtMinMajor.$OrtMinMinor）…" -ForegroundColor Cyan
if (-not (Test-OrtOk $OrtDst)) {
    $candidates = New-Object System.Collections.Generic.List[string]
    $candidates.Add((Join-Path $env:USERPROFILE ".loy\onnxruntime\onnxruntime.dll"))
    $ortCache = Join-Path $env:LOCALAPPDATA "ort.pyke.io\dfbin"
    if (Test-Path $ortCache) {
        Get-ChildItem -Path $ortCache -Filter "onnxruntime.dll" -Recurse -ErrorAction SilentlyContinue |
            ForEach-Object { $candidates.Add($_.FullName) }
    }
    $parent = Split-Path -Parent $RepoRoot
    Get-ChildItem -Path $parent -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Join-Path $_.FullName "assets\third_party\onnxruntime.dll"
        if (Test-Path $p) { $candidates.Add($p) }
    }
    $picked = $null
    foreach ($c in $candidates) {
        if (Test-OrtOk $c) { $picked = $c; break }
    }
    if (-not $picked) {
        throw ("缺少 onnxruntime.dll（需 ≥ $OrtMinMajor.$OrtMinMinor）且本机未找到可用副本。" +
               "请按脚本注释里的 pip 命令导出 onnxruntime 1.31 的 capi\onnxruntime.dll 到 " +
               "$env:USERPROFILE\.loy\onnxruntime\onnxruntime.dll 后重跑")
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OrtDst) | Out-Null
    Copy-Item $picked $OrtDst -Force
    Write-Host "[build-desktop-beta] 已从 $picked 复制 onnxruntime.dll" -ForegroundColor Yellow
}
$OrtVersion = (Get-OrtMajorMinor $OrtDst).Raw
$OrtSha = (Get-FileHash $OrtDst -Algorithm SHA256).Hash.ToLower()
Write-Host "[build-desktop-beta] onnxruntime.dll OK：$OrtVersion  sha256=$($OrtSha.Substring(0,12))…" -ForegroundColor Cyan

# ── WASM 产物完整性闸门（ADR-322，2026-11-09 事故固化）─────────────────────
# 实际实现效果：构建前校验 web-app\public\wasm 的 8 个文件（胶水 *.js + *_bg.wasm 成对），
# 构建后再校验桌面 dist\wasm 镜像结果；任一不满足即中止，不产出「半套 wasm」的安装包。
#
# 为什么需要：1.0.28 重打包时的干净 worktree 只拷了两个 *_bg.wasm、漏了 wasm-bindgen 胶水
# *.js ⇒ 打包态 import('/wasm/damage-core.js') 404 ⇒ 阵容码 / 战斗引擎 / 伤害计算 / 军师
# 全部不可用（且页面把错误吞成「阵容码解析失败」）。public\wasm 是 gitignore 的构建产物，
# 没有闸门就只剩人工小心。
Write-Host "[build-desktop-beta] 校验 wasm 产物（8 文件成对）…" -ForegroundColor Cyan
& python (Join-Path $RepoRoot "tools\check_wasm_artifacts.py")
if ($LASTEXITCODE -ne 0) {
    throw "wasm 产物不完整（见上方 check-wasm 输出）——先跑 core\wasm\build.ps1，禁止只拷 *_bg.wasm"
}

# ADR-347：加固门禁（custom section 剥离 / 源码路径消失 / canary / 契约指纹）。
# 发布构建必须来自 core\wasm\build.ps1 的正式产物（canary=loy-<commit7>-<UTC>）。
Write-Host "[build-desktop-beta] 校验 wasm 加固（ADR-347）…" -ForegroundColor Cyan
& python (Join-Path $RepoRoot "tools\check_wasm_hardening.py") --dir (Join-Path $RepoRoot "desktop\web\packages\web-app\public\wasm") --require-canary
if ($LASTEXITCODE -ne 0) {
    throw "wasm 未加固/未正式构建（ADR-347）——先跑 core\wasm\build.ps1"
}
& python (Join-Path $RepoRoot "tools\gen_contract_hash.py") --check-artifact
if ($LASTEXITCODE -ne 0) {
    throw "wasm 契约指纹陈旧（产物与导出面不一致）——重编 wasm"
}

if (-not $SkipFrontendBuild) {
    Write-Host "[build-desktop-beta] 构建前端…" -ForegroundColor Cyan
    Push-Location $RepoRoot
    try { & pnpm --filter desktop-app build; if ($LASTEXITCODE -ne 0) { throw "前端构建失败" } }
    finally { Pop-Location }
}

# 构建后复核：dist\wasm 必须与源同构（防镜像插件/拷贝环节出问题）
$DistWasm = Join-Path $RepoRoot "desktop\web\packages\desktop-app\dist\wasm"
& python (Join-Path $RepoRoot "tools\check_wasm_artifacts.py") --dist $DistWasm
if ($LASTEXITCODE -ne 0) {
    throw "dist\wasm 不完整（见上方 check-wasm 输出）——前端构建未把 wasm 胶水镜像进 dist"
}
& python (Join-Path $RepoRoot "tools\check_wasm_hardening.py") --dir $DistWasm --require-canary
if ($LASTEXITCODE -ne 0) {
    throw "dist\wasm 未保留加固结果（ADR-347）"
}

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $KeyPath -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content $PasswordPath -Raw).Trim()
$env:PATH = "$NodeBin;$env:PATH"

Write-Host "[build-desktop-beta] tauri build（NSIS + updater 签名）…" -ForegroundColor Cyan
Push-Location $TauriDir
try {
    & tauri build --bundles nsis
    if ($LASTEXITCODE -ne 0) { throw "tauri build 失败" }
}
finally { Pop-Location }

$Installer = Join-Path $TauriDir "target\release\bundle\nsis\Loy Showdown_${Version}_x64-setup.exe"
if (-not (Test-Path $Installer)) { throw "未找到安装器：$Installer" }
if (-not (Test-Path "$Installer.sig")) { throw "缺少 updater 签名：$Installer.sig" }

$PublishArgs = @("tools\publish_desktop_beta.py", "--installer", $Installer, "--version", $Version)
if ($NotesFile) { $PublishArgs += @("--notes-file", $NotesFile) }
elseif ($Notes) { $PublishArgs += @("--notes", $Notes) }

Write-Host "[build-desktop-beta] 生成 latest.json…" -ForegroundColor Cyan
Push-Location $RepoRoot
try { & python @PublishArgs; if ($LASTEXITCODE -ne 0) { throw "publish 脚本失败" } }
finally { Pop-Location }

Write-Host ""
Write-Host "[build-desktop-beta] 完成。请按上面的上传顺序更新 R2：" -ForegroundColor Green
Write-Host "  1) 版本化安装器 → windows/beta/loy-showdown-v$Version-beta-setup.exe"
Write-Host "  2) 同一文件      → windows/beta/latest-setup.exe"
Write-Host "  3) latest.json   → windows/beta/latest.json"
Write-Host "已安装 1.0.19+ 的测试者将在下次启动时看到更新横幅。"
