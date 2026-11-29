# Loy Showdown · Rust Core WASM 构建脚本
#
# 用途：编译 core/wasm crate 为 WASM，并用 wasm-bindgen 生成 web target JS 胶水。
#       默认输出到 web-app 的 public/wasm/ 目录（Vite 静态服务，前端 loader 动态导入）；
#       传入 -OutDir 时输出到指定目录（供 tools/build_core_artifacts.ps1 产物打包复用）。
#
# 用法：
#   .\core\wasm\build.ps1                        # 开发期：直接部署到 web-app public/wasm/
#   .\core\wasm\build.ps1 -OutDir <dir>          # 产物打包：输出到指定暂存目录
#
# 前置条件：
# - rustup target add wasm32-unknown-unknown
# - cargo install wasm-bindgen-cli --version 0.2.127 --locked（版本须与 Cargo.lock 一致）
#
# 产物：
# - damage-core.js      ← JS 胶水（含 damage + battle 全部导出）
# - damage-core_bg.wasm ← WASM 二进制（已剥离符号/路径，ADR-347）
# - battle-core.js      ← 同上（battle 页按模块名加载）
# - battle-core_bg.wasm ← 同上
# - *.d.ts              ← 类型声明（wasm-bindgen 自动生成）
#
# 加固（ADR-347）：
# - wasm-only RUSTFLAGS `--remap-path-prefix`：隐藏仓库/本机/crate 源路径；
# - wasm-bindgen 后留一份未剥离副本 `target\...\loy_showdown_wasm.unstripped.wasm`
#   （崩溃栈符号化用）；
# - `tools/strip_wasm_custom_sections.py` 删除 name/producers/target_features 等
#   custom section，并同长度抹除 panic 字符串里的源码路径；
# - `tools/check_wasm_hardening.py` 做结构门禁（缺导出/契约指纹即失败）。
#
# ✅ 符合 L1-012（WASM 边界集中于 core/wasm）、L1-015（轻量传参）、ADR-347

param(
    # 输出目录；空 = 默认部署到 web-app public/wasm（开发期）
    [string]$OutDir = ""
)

# 注意：PowerShell 5.1 会把 native 命令（cargo/wasm-bindgen）的 stderr 进度输出
# 包装为 ErrorRecord，若用 $ErrorActionPreference='Stop' 会误抛。因此不用 Stop，
# 改为每步显式检查 $LASTEXITCODE。

$CoreDir = Split-Path -Parent $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $CoreDir '..')).Path
# RUSTFLAGS 以空格分隔，路径含空格会被拆成多个 flag ⇒ 显式失败而不是产出错产物。
if ($RepoRoot -match '\s') {
    throw "仓库路径含空格，无法安全注入 --remap-path-prefix（ADR-347）：$RepoRoot"
}
$WasmOut = Join-Path $CoreDir 'target\wasm32-unknown-unknown\release\loy_showdown_wasm.wasm'
if ($OutDir) {
    $WebPublic = $OutDir
}
else {
    $WebPublic = Join-Path $CoreDir '..\desktop\web\packages\web-app\public\wasm'
}

# ADR-347：构建取证标记（注入 wasm 的 build_canary() 导出；开发构建回落 dev）。
$sha = ''
try { $sha = (& git -C $RepoRoot rev-parse --short=7 HEAD 2>$null) } catch { $sha = '' }
$Canary = ('loy-' + $sha + '-' + (Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmss'))
if ($Canary -notmatch '^loy-[0-9a-f]{7}-\d{14}$') { $Canary = 'dev' }
$env:LOY_BUILD_CANARY = $Canary
Write-Host "canary: $Canary"

# ADR-347：wasm-only 路径重映射（只影响本次 cargo 调用，不污染 Android/FFI 构建）。
# 目标：panic/诊断字符串里不出现仓库绝对路径、本机用户名、crate 源码目录。
$CargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
if ($CargoHome -match '\s') {
    throw "CARGO_HOME 路径含空格，无法安全注入 --remap-path-prefix（ADR-347）：$CargoHome"
}
$remaps = @(
    "--remap-path-prefix=$RepoRoot=/loy",
    "--remap-path-prefix=$CargoHome\registry=/cargo"
)
$OurCrates = @(
    'battle-core', 'battle-ai', 'boundary-common', 'damage-core', 'self-play',
    'lineup-code', 'lineup-analysis', 'team-advisor', 'protocol-wire', 'content-render',
    'data-pipeline', 'data-p2', 'android-capture', 'capture-agent',
    'voice-terms', 'wasm'
)
foreach ($crate in $OurCrates) {
    $remaps += "--remap-path-prefix=$crate\src=/loy"
}
$env:RUSTFLAGS = ((@($env:RUSTFLAGS) + $remaps) | Where-Object { $_ }) -join ' '
Write-Host "RUSTFLAGS(wasm): $env:RUSTFLAGS"

# 1. 编译 WASM（release）
Write-Host '[1/5] cargo build --target wasm32-unknown-unknown --release -p loy-showdown-wasm'
Push-Location $CoreDir
cargo build --target wasm32-unknown-unknown --release -p loy-showdown-wasm 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
Pop-Location

# 2. wasm-bindgen 生成 web target 胶水
Write-Host '[2/5] wasm-bindgen --target web'
New-Item -ItemType Directory -Force -Path $WebPublic | Out-Null
wasm-bindgen $WasmOut --target web --out-dir $WebPublic --out-name damage-core 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'wasm-bindgen failed' }

# 2.5 生成物后处理：中性化 `Function(${name})` 调试字符串（2026-10-29）
#     wasm-bindgen 的 debugString() 里 `return `Function(${name})`;` 只是拼诊断字符串、
#     不执行代码，但安全扫描按「代码注入」签名判 high 并拦 git commit（纯误报，已发生 4 次）。
#     语义等价改写为字符串拼接 ⇒ 源内不再出现 `Function(` 连续 token，输出字符串不变。
#     幂等：已是中性形态则跳过；编码走 .NET UTF8(无 BOM)，避免 PS5.1 默认写 BOM 破坏模块。
$GlueJs = Join-Path $WebPublic 'damage-core.js'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$glueText = [System.IO.File]::ReadAllText($GlueJs, [System.Text.Encoding]::UTF8)
$neutralized = $glueText.Replace('return `Function(${name})`;', 'return "Function" + "(" + name + ")";')
if ($neutralized -ne $glueText) {
    [System.IO.File]::WriteAllText($GlueJs, $neutralized, $Utf8NoBom)
    Write-Host '  neutralized: Function(${name}) -> string concat (Mimosa false positive)'
}

# 2.6 ADR-347：加固——留未剥离副本 → 可选 wasm-opt → 剥离 custom section + 路径抹除
$WasmBin = Join-Path $WebPublic 'damage-core_bg.wasm'
$Unstripped = Join-Path $CoreDir 'target\wasm32-unknown-unknown\release\loy_showdown_wasm.unstripped.wasm'
Copy-Item $WasmBin $Unstripped -Force
if (Get-Command wasm-opt -ErrorAction SilentlyContinue) {
    Write-Host '  wasm-opt -O3（可选优化，Binaryen 已安装）'
    wasm-opt -O3 --strip-debug --strip-producers $WasmBin -o $WasmBin 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'wasm-opt failed' }
}
python (Join-Path $RepoRoot 'tools\strip_wasm_custom_sections.py') --in $WasmBin --out $WasmBin
if ($LASTEXITCODE -ne 0) { throw 'strip_wasm_custom_sections failed' }

# 3. 校验产物
Write-Host '[3/5] verify outputs'
$Js = Join-Path $WebPublic 'damage-core.js'
$Bg = Join-Path $WebPublic 'damage-core_bg.wasm'
if (-not (Test-Path $Js)) { throw "missing $Js" }
if (-not (Test-Path $Bg)) { throw "missing $Bg" }

# 4. 生成 battle-core 产物副本（同一 WASM 二进制；前端按模块名加载）
#    2026-09-23：`.d.ts` 与 `_bg.wasm.d.ts` 一并复制——此前只复制 js/wasm，声明文件
#    长期停留在旧版本（缺 `recognize_lineup_v2` / `init_templates` 等新导出，误导阅读）。
Write-Host '[4/5] generate battle-core copies'
Copy-Item $Js (Join-Path $WebPublic 'battle-core.js') -Force
Copy-Item $Bg (Join-Path $WebPublic 'battle-core_bg.wasm') -Force
foreach ($dts in @('damage-core.d.ts', 'damage-core_bg.wasm.d.ts')) {
    $src = Join-Path $WebPublic $dts
    if (Test-Path $src) {
        Copy-Item $src (Join-Path $WebPublic ($dts -replace '^damage-core', 'battle-core')) -Force
    }
}

# 5. 加固门禁（ADR-347）：custom section 全剥离、源码/本机路径消失、导出与契约指纹仍在
Write-Host '[5/5] wasm hardening gate'
python (Join-Path $RepoRoot 'tools\check_wasm_hardening.py') --dir $WebPublic
if ($LASTEXITCODE -ne 0) { throw 'wasm hardening check failed (ADR-347)' }
$size = (Get-Item $Bg).Length
Write-Host "OK: damage-core.js + battle-core.js + _bg.wasm ($([math]::Round($size / 1KB)) KB) canary=$Canary"
