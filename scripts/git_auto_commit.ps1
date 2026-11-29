# ─────────────────────────────────────────────────────────────────────────────
# git_auto_commit.ps1 — loy_showdown 安全自动提交脚本
#
# 目标：定期为当前工作区建立本地 git checkpoint，防止「未跟踪源码被批量脚本改写
#       后无历史可回滚」的事故（参考 2026-08 的 84 个 Web 源文件 GBK 双向编码损坏）。
#
# 特性：
#   1. 只做本地 commit，绝不同步到远程（绝不 git push）。
#   2. 提交前「应忽略」检查：扫描疑似构建/系统产物（*.map、*.log、.DS_Store、
#      Thumbs.db、desktop.ini、*.apk/aab/jar/aar/class/dex、*.o/obj/pyc/pyo、
#      临时/备份文件、*~ 编辑器备份等），默认跳过并给出 .gitignore 建议。
#      传 -KeepArtifacts 则不排除。
#      **尊重 .gitignore 白名单**：若某文件虽命中产物规则、但被 .gitignore 的 `!`
#      反选显式放行（如 tools/protocol/state/campaign_*/*_supervisor.log），
#      则按「文本证据」保留入库，不再排除（判定手段 = git check-ignore）。
#   3. 机密文件（.env / temp_deploy_key / *.sqlite / 私钥）命中即整体中止（安全红线）。
#   4. 编码损坏（U+FFFD mojibake）文件默认跳过（不入本批次），仅提交干净部分。
#   5. 分批提交：按顶层目录/模块分组，每组一个 commit，避免无关改动耦合进同一批次。
#      传 -NoBatch 则合并为单个 commit。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/git_auto_commit.ps1 [message] [-NoBatch] [-KeepArtifacts]
#   未传 message 时自动按批次生成 checkpoint(<分类>): ... 消息。
# ─────────────────────────────────────────────────────────────────────────────
param(
    [string]$Message = "",
    [switch]$KeepArtifacts,
    [switch]$NoBatch,
    # L1-020 闸的显式旁路（仅用于误报；每次使用都应在交付说明里写理由）。
    [switch]$SkipVisionGuard,
    # L1-020 存量审计的显式旁路（RM-REC-001；同样只在误报时用，并写理由）。
    [switch]$SkipTruthAudit,
    # 架构依赖闸（L1-001/L1-012 · RM-ARCH-001）的显式旁路（只在误报时用，并写理由）。
    [switch]$SkipArchGate,
    # Android UI 基座闸（B54 / RM-AND-006 W3）的显式旁路（只在误报时用，并写理由）。
    [switch]$SkipUiLint,
    # 呈现层推导守卫闸（ADR-351 D5① · RM-ARCH-016）的显式旁路（只在误报时用，并写理由）。
    [switch]$SkipPresentationGuard,
    # 上述旁路的理由（写入 tools/guards/bypass_log.jsonl 留痕；不写则记为「checkpoint 显式跳过」）。
    [string]$BypassReason = ""
)

$ErrorActionPreference = "Stop"

# 控制台/管道统一 UTF-8：git 输出（含中文文件名）按 UTF-8 解码，传给 git 的参数亦按 UTF-8 编码
# （PowerShell 5.1 默认 ANSI/GBK 会双重错乱中文文件名；脚本本体需 UTF-8 BOM）
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

# 定位仓库根（本脚本位于 <repo>/scripts/ 下）
$RepoRoot = (Split-Path -Parent $PSScriptRoot)
if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot ".git"))) {
    Write-Host "未在 $RepoRoot 找到 .git，请确认脚本位于仓库 scripts/ 目录内。" -ForegroundColor Red
    exit 2
}
Set-Location -LiteralPath $RepoRoot

# ── 阻断闸钩子自检（RM-ARCH-011）：闸挂在 .githooks/pre-commit 上，任何提交路径都经过它 ──
# 钩子没装上 ⇒ 本脚本的每批 commit 都不会跑闸 ⇒ 必须在这里失败，而不是「看起来提交成功」。
$gateRunner = Join-Path $RepoRoot "tools\guards\run_gates.py"
if (Test-Path -LiteralPath $gateRunner) {
    $hooksOut = & python -I -X utf8 $gateRunner --ensure-hooks 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host "阻断闸钩子未生效（core.hooksPath），已中止本次 checkpoint：" -ForegroundColor Red
        $hooksOut | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
        Write-Host "  处置：python -I tools/guards/run_gates.py --install-hooks --force" -ForegroundColor Yellow
        exit 5
    }
}

Write-Host "[1/4] 检查远程同步：自动提交仅本地，绝不 push。" -ForegroundColor Cyan

# 无变更则直接退出
$porcelain = git status --porcelain 2>$null
if (-not $porcelain) {
    Write-Host "工作区干净，无变更可提交。" -ForegroundColor Green
    exit 0
}

# ── 暂存 ────────────────────────────────────────────────────────────────
Write-Host "[2/4] 暂存变更（git add -A，尊重 .gitignore）。" -ForegroundColor Cyan
git add -A
$staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
if ($staged.Count -eq 0) {
    Write-Host "暂存后无文件，跳过提交。" -ForegroundColor Green
    exit 0
}

# ── (a) 应忽略检查：疑似构建/系统产物 ──────────────────────────────────
$artifactRules = @(
    @{ Re = '\.map$';                  Note = '*.map' },
    @{ Re = '\.log$';                  Note = '*.log' },
    @{ Re = '(^|/)\.DS_Store$';        Note = '.DS_Store' },
    @{ Re = '(^|/)Thumbs\.db$';        Note = 'Thumbs.db' },
    @{ Re = '(^|/)desktop\.ini$';      Note = 'desktop.ini' },
    @{ Re = '\.(apk|aab|jar|aar|class|dex)$'; Note = '*.apk / *.aab / *.jar / *.aar / *.class / *.dex' },
    @{ Re = '\.(o|obj|pyc|pyo)$';      Note = '*.o / *.obj / *.pyc / *.pyo' },
    @{ Re = '\.(tmp|temp|swp|bak)$';   Note = '*.tmp / *.temp / *.swp / *.bak' },
    @{ Re = '(^|/)tsc_errors.*\.txt$'; Note = 'tsc_errors*.txt（TypeScript 编译错误转存）' },
    @{ Re = '\.tsbuildinfo$';          Note = '*.tsbuildinfo' },
    @{ Re = '(^|/)~[^/]*$';            Note = '*~' }
)
$artifacts = @()
$artifactNotes = @{}
$whitelisted = @()
foreach ($f in $staged) {
    foreach ($rule in $artifactRules) {
        if ($f -match $rule.Re) {
            # 尊重 .gitignore 显式白名单（`!` 反选）：git check-ignore 退出码 0 = 确被忽略
            # （真产物）；非 0 = 未被忽略（白名单放行，如 campaign_*/*_supervisor.log）。
            git check-ignore -q -- $f
            if ($LASTEXITCODE -eq 0) {
                $artifacts += $f
                $artifactNotes[$f] = $rule.Note
            } else {
                $whitelisted += $f
            }
            break
        }
    }
}
if ($whitelisted.Count -gt 0) {
    Write-Host "以下文件命中产物规则但被 .gitignore 白名单放行，按文本证据保留入库：" -ForegroundColor Green
    $whitelisted | ForEach-Object { Write-Host "  - $_" -ForegroundColor Green }
}
if ($artifacts.Count -gt 0) {
    if (-not $KeepArtifacts) {
        Write-Host "检测到疑似产物（应被 .gitignore 忽略），默认已排除、不入历史：" -ForegroundColor Yellow
        $artifacts | ForEach-Object { Write-Host "  - $_  (建议加入 .gitignore：$($artifactNotes[$_]))" -ForegroundColor Yellow }
        git reset -q -- $artifacts
        $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
        Write-Host "  已排除 $($artifacts.Count) 个产物文件。" -ForegroundColor Yellow
    } else {
        Write-Host "检测到 $($artifacts.Count) 个疑似产物，但已传 -KeepArtifacts，将一并提交：" -ForegroundColor Yellow
        $artifacts | ForEach-Object { Write-Host "  - $_  (建议加入 .gitignore：$($artifactNotes[$_]))" -ForegroundColor Yellow }
    }
}

# ── (b) 机密文件：命中即整体中止（安全红线） ───────────────────────────
$secretPatterns = @(
    '(^|/)(\.env|\.env\.local)$',
    'temp_deploy_key',
    '\.(sqlite|sqlite3|db3)$',
    '(^|/)(id_rsa|id_ed25519)$',
    '\.(pem|key|p12|pfx)$'
)
$secrets = @($staged | Where-Object { $_ -match ($secretPatterns -join '|') })
if ($secrets.Count -gt 0) {
    Write-Host "检测到疑似机密文件，已中止提交：" -ForegroundColor Red
    $secrets | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    git reset -q
    exit 3
}

# ── (c) 编码检查：区分「真损坏」与「非 UTF-8 但可解（GBK）」─────────────
# 2026-10-31 修正：原实现用 ReadAllText(UTF8) 解码后找 U+FFFD —— 这会把**任何 GBK 文件**
# 判成 mojibake（GBK 字节解不出来就变替换符），于是 GBK 文件被永久静默跳过、改动永远
# 提交不进去。实证：tools/npcap_repair.bat（生成器写 GBK，cmd 代码页 936 需要）与
# temp_references/pet_forms.csv（归档原样 GBK）长期躺在工作区，还曾误判成「文件被写坏」。
# 现行为：
#   1) 严格 UTF-8 解码成功 ⇒ 干净，正常提交；
#   2) 严格 UTF-8 失败但 GBK 可解 ⇒ 非 UTF-8（不是损坏）：在 $gbkKnown 白名单内的按原样
#      提交（并打印提示），白名单外的仍跳过并提示（避免把新引入的 GBK 静默入库）；
#   3) 两者都解不出 / 解出含 U+FFFD ⇒ 真损坏，跳过。
$corrupt = @()
$gbkFiles = @()
$strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
$gbkEnc = [System.Text.Encoding]::GetEncoding(936)
foreach ($f in $staged) {
    $p = Join-Path $RepoRoot $f
    if (-not (Test-Path -LiteralPath $p)) { continue }
    $bytes = [System.IO.File]::ReadAllBytes($p)
    if ($bytes.Length -eq 0) { continue }
    if ($bytes -contains 0) { continue }   # 视为二进制，跳过文本校验
    try {
        $txt = $strictUtf8.GetString($bytes)
        if (([regex]::Matches($txt, [char]0xFFFD)).Count -gt 0) { $corrupt += $f }
        continue
    } catch {
        # 非 UTF-8：再看是否 GBK 可解（GBK 解出替换符同样视为损坏）
        try {
            $gtxt = $gbkEnc.GetString($bytes)
            if (([regex]::Matches($gtxt, [char]0xFFFD)).Count -gt 0) { $corrupt += $f }
            else { $gbkFiles += ($f -replace '\\', '/') }
        } catch {
            $corrupt += $f
        }
    }
}
# 已知、且是「有意保留为 GBK」的文件（按仓库相对路径，正斜杠）——允许按原样提交。
# 新增条目必须先确认「该文件必须 GBK」（如 cmd 代码页依赖 / 归档数据原样保留），
# 并在此写明理由，禁止为了绕过检查而登记源码文件。
$gbkKnown = @(
    'tools/npcap_repair.bat',          # 由 tools/build_npcap_repair_bat.py 生成，cmd 936 代码页需要
    'temp_references/pet_forms.csv'    # 归档数据原样（corrections_governance 已登记 GBK 原样）
)
if ($gbkFiles.Count -gt 0) {
    $gbkAllowed = @($gbkFiles | Where-Object { $gbkKnown -contains $_ })
    $gbkBlocked = @($gbkFiles | Where-Object { $gbkKnown -notcontains $_ })
    if ($gbkAllowed.Count -gt 0) {
        Write-Host "非 UTF-8 但可解（GBK，非损坏；白名单内按原样提交）：" -ForegroundColor Yellow
        $gbkAllowed | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
    }
    if ($gbkBlocked.Count -gt 0) {
        $corrupt += $gbkBlocked
        Write-Host "非 UTF-8（GBK 可解，但未登记白名单）→ 本次跳过，确认编码后登记或转 UTF-8：" -ForegroundColor Red
        $gbkBlocked | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    }
}
if ($corrupt.Count -gt 0) {
    Write-Host "检测到编码损坏文件（真损坏 / 未登记的 GBK），已跳过、不入本批次：" -ForegroundColor Red
    $corrupt | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    git reset -q -- $corrupt
    $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
    Write-Host "  处置：真损坏按 git 历史恢复（严禁 Get-Content / Set-Content 批量改写含中文文件）；GBK 文件见上条。" -ForegroundColor Yellow
}

if ($staged.Count -eq 0) {
    Write-Host "剩余可提交文件为空（仅存在产物/损坏文件），未提交。" -ForegroundColor Yellow
    exit 0
}

# ── (c2) KB 知识库自动保鲜：重生成 generated 层 + 双链 linter（只告警，不阻断 checkpoint）──
# 依据 AGENTS.md「规则：知识库治理」B.6：生成层全自动，任何人不需手动更新；
# linter 断链仅告警（checkpoint 的安全使命优先，不得因知识库问题失败）。
$kbTools = Join-Path $RepoRoot "tools\kb"
if (Test-Path -LiteralPath $kbTools) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] KB 知识库保鲜：重生成 docs/kb/generated/ ..." -ForegroundColor Cyan
            $genOut = & python (Join-Path $kbTools "generate_web_routes.py") 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  KB 生成器失败（不阻断 checkpoint）：$genOut" -ForegroundColor Yellow
            } else {
                git add -A -- "docs/kb/generated" 2>$null
                $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
                Write-Host "  KB 生成器：$($genOut | Select-Object -Last 1)" -ForegroundColor Green
            }
            $lintOut = & python (Join-Path $kbTools "lint_kb_links.py") 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  KB linter 发现断链/错误（请尽快修复，不阻断本次 checkpoint）：" -ForegroundColor Yellow
                $lintOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
            } else {
                Write-Host "  KB linter 通过：$($lintOut | Select-Object -First 1)" -ForegroundColor Green
            }
        } catch {
            Write-Host "  KB 保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c2.4) 路线图触点提示（RM-ARCH-005：工具已迁 roadmap-kit）──
# 依据「交付流程与验证队列」规约 C：改动文件 ∩ 条目 write_scope ⇒ 本次触及哪些条目、
# 其中哪些「有新提交但 updated 更旧」。**只提示，不阻断**（checkpoint 的安全使命优先）。
# 旧路径 tools/roadmap/touch.py 已在迁移时删除；这里必须跟随 roadmap-kit，否则每次空跑。
$roadmapKit = if ($env:ROADMAP_KIT_DIR) { $env:ROADMAP_KIT_DIR } else { "D:\VScodeWorkspace\roadmap-kit" }
$roadmapTouch = Join-Path $roadmapKit "roadmap\touch.py"
if (Test-Path -LiteralPath $roadmapTouch) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 路线图触点（本次改动触及哪些条目）..." -ForegroundColor Cyan
            $touchOut = & python -I -X utf8 $roadmapTouch 2>&1
            $touchOut | Select-Object -First 8 | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  触点工具异常（不阻断 checkpoint）" -ForegroundColor Yellow
            }
        } catch {
            Write-Host "  触点步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "  路线图触点：未找到 roadmap-kit（$roadmapTouch），跳过（不阻断）" -ForegroundColor DarkGray
}

# ── (c2.5) 契约指纹保鲜（ADR-264 D3）：生成物 + wasm 产物陈旧检测（只告警，不阻断）──
# 契约面（uniffi/wasm-bindgen 导出）变了但没重生成 ⇒ 指纹失真；wasm 重建早于变更 ⇒
# 「陈旧产物静默跑」历史事故类型。两者都只告警：checkpoint 的安全使命优先。
$contractGen = Join-Path $RepoRoot "tools\gen_contract_hash.py"
if (Test-Path -LiteralPath $contractGen) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            $chkOut = & python -I $contractGen --check 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[2/4] 契约指纹过期（契约面变更未重生成）：" -ForegroundColor Yellow
                $chkOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
                Write-Host "    fix: python tools/gen_contract_hash.py --write" -ForegroundColor Yellow
            } else {
                Write-Host "  契约指纹：$($chkOut | Select-Object -First 1)" -ForegroundColor Green
            }
            $artOut = & python -I $contractGen --check-artifact 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  wasm 产物陈旧（构建早于契约变更，发版前必须重建）：" -ForegroundColor Yellow
                $artOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
            }
        } catch {
            Write-Host "  契约指纹校验异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c2.7) 路线图保鲜（ADR-307）：重生成 docs/roadmap/generated/ + 条目校验（只告警，不阻断 checkpoint）──
# 依据：ADR-307 §5。与 KB 保鲜同构：生成层自动，条目校验失败只告警——
# checkpoint 的安全使命优先，不得因路线图问题失败。
# 2026-11-20：工具已迁 roadmap-kit（RM-ARCH-005），旧 tools/roadmap/*.py 不再存在；
# 仍用旧路径会「每次打印 can't open file」地空跑（有输出像在干活，实际什么都没做）。
$roadmapKit = if ($env:ROADMAP_KIT_DIR) { $env:ROADMAP_KIT_DIR } else { "D:\VScodeWorkspace\roadmap-kit" }
$roadmapTools = Join-Path $roadmapKit "roadmap"
if (Test-Path -LiteralPath (Join-Path $roadmapTools "gen.py")) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 路线图保鲜：重生成 docs/roadmap/generated/ ..." -ForegroundColor Cyan
            # 先刷会话索引（只读会话库；不可用时自己降级为空表，不会卡这里），再生成视图
            $rmSessOut = & python -I -X utf8 (Join-Path $roadmapTools "link_sessions.py") 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  会话关联失败（不阻断 checkpoint）：$rmSessOut" -ForegroundColor Yellow
            }
            # 验证队列也要一起刷新：看板上的 ✓ 徽标读的是它的产物，不刷就会停在旧状态
            $vqGen = Join-Path $RepoRoot "tools\verify\plan.py"
            if (Test-Path -LiteralPath $vqGen) {
                $vqOut = & python -I -X utf8 $vqGen --gen 2>&1
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "  验证队列生成失败（不阻断 checkpoint）：$vqOut" -ForegroundColor Yellow
                } else {
                    git add -A -- "docs/verify/generated" 2>$null
                }
            }
            $rmGenOut = & python -I -X utf8 (Join-Path $roadmapTools "gen.py") 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  路线图生成器失败（不阻断 checkpoint）：$rmGenOut" -ForegroundColor Yellow
            } else {
                git add -A -- "docs/roadmap/generated" 2>$null
                Write-Host "  $($rmGenOut | Select-Object -Last 1)" -ForegroundColor Green
            }
            $rmChkOut = & python -I -X utf8 (Join-Path $roadmapTools "check.py") 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  路线图校验发现 error（请尽快修复，不阻断本次 checkpoint）：" -ForegroundColor Yellow
                $rmChkOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
            } else {
                Write-Host "  路线图校验通过：$($rmChkOut | Select-Object -First 1)" -ForegroundColor Green
            }
        } catch {
            Write-Host "  路线图保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c2.6) 阻断闸统一入口（RM-ARCH-011，**阻断**）──
# 2026-11-14 体检 M3：5 个闸只活在本脚本里，而本脚本 2026-10-30 后未执行 ⇒ 闸全部断环。
# 2026-11-20 起：闸的**调度**统一到 tools/guards/run_gates.py（按暂存文件选闸，一个入口）；
# **判定逻辑**仍在各闸脚本（单一真相源不搬家）。scoped 直达提交由 .githooks/pre-commit 覆盖，
# 本脚本这里的预检保证「一次失败 = 一个批次都不提交」（钩子按批次跑，预检先全量拦一次）。
# 误报处置：-SkipVisionGuard / -SkipTruthAudit / -SkipArchGate / -SkipUiLint /
#           -SkipPresentationGuard + -BypassReason "理由"（映射为 LOY_GATE_ALLOW，
#           由统一入口写 tools/guards/bypass_log.jsonl 留痕：谁/何时/理由/闸名）。
$gateRunner = Join-Path $RepoRoot "tools\guards\run_gates.py"
if (Test-Path -LiteralPath $gateRunner) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        $bypassReason = if ($BypassReason) { $BypassReason } else { "checkpoint 显式跳过（未写理由）" }
        $bypasses = @()
        if ($SkipVisionGuard) { $bypasses += "vision_write_guard=$bypassReason" }
        if ($SkipTruthAudit) { $bypasses += "vision_truth_audit=$bypassReason" }
        if ($SkipArchGate) { $bypasses += "arch_dep_gate=$bypassReason" }
        if ($SkipUiLint) { $bypasses += "android_ui_lint=$bypassReason" }
        if ($SkipPresentationGuard) { $bypasses += "presentation_derivation_guard=$bypassReason" }
        if ($bypasses.Count -gt 0) {
            $env:LOY_GATE_ALLOW = ($bypasses -join ';')
            Write-Host "  阻断闸绕过（会写入 tools/guards/bypass_log.jsonl）：" -ForegroundColor Yellow
            $bypasses | ForEach-Object { Write-Host "    - $_" -ForegroundColor Yellow }
        }
        try {
            Write-Host "[2/4] 阻断闸预检（按暂存文件选闸）..." -ForegroundColor Cyan
            $gateOut = & python -I -X utf8 $gateRunner --staged 2>&1
            $gateCode = $LASTEXITCODE
            $gateOut | ForEach-Object { Write-Host "  $_" }
            if ($gateCode -ne 0) {
                Write-Host "  阻断闸未通过（退出码 $gateCode）：本次 checkpoint 未提交任何文件。" -ForegroundColor Red
                Write-Host "  处置：按上面各闸提示修复；确属误报用对应 -SkipXxx 开关 + -BypassReason 写明理由。" -ForegroundColor Yellow
                git reset -q 2>$null
                exit 2
            }
        } catch {
            Write-Host "  阻断闸预检异常：$_" -ForegroundColor Red
            Write-Host "  （闸无法执行时不允许静默放行；确需继续请显式修好钩子环境）" -ForegroundColor Yellow
            git reset -q 2>$null
            exit 2
        }
    }
}

# ── (c2.7b) 探针发现老化闸（RM-ARCH-007，**只告警**）：open/triaged 超期即提示 ──
# 动机：检测机制最大的失败形态不是「测不出」，而是「测出来没人管」（同行案例：
# client_error_reports 表无处置状态字段 ⇒ 采集越多越像黑洞）。本步骤只提醒不阻断
# ——发现不处理不该拦住开发提交，但必须每次都叮一下。
$probeIngest = Join-Path $RepoRoot "tools\probe\ingest.py"
if (Test-Path -LiteralPath $probeIngest) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            $probeOut = & python -I $probeIngest --check --max-age-days 14 2>&1
            $probeCode = $LASTEXITCODE
            if ($probeCode -eq 1) {
                Write-Host "  探针账本：存在超期未处置发现（黑洞风险，不阻断提交）：" -ForegroundColor Yellow
                $probeOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
            } elseif ($probeCode -eq 0) {
                Write-Host "  $(($probeOut | Select-Object -First 1))" -ForegroundColor DarkGray
            }
        } catch {
            Write-Host "  探针老化闸异常（已跳过）：$_" -ForegroundColor DarkYellow
        }
    }
}

# ── (c2.8) NAS 归档候选（ADR-309，只告警）：已入库大文件 + 未跟踪数据 ──
# 判定来自 docs/ops/archive-policy.json（首命中生效）；未命中 = 待定，必须显式补判定。
# 只读扫描，不移动 / 删除 / 上传（破坏性动作须人确认，ADR-309 D6）。
$archiveTools = Join-Path $RepoRoot "tools\archive"
if (Test-Path -LiteralPath $archiveTools) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            $arcOut = & python (Join-Path $archiveTools "candidates.py") --summary 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  NAS 归档候选（扫描返回 $LASTEXITCODE，请人工确认）：" -ForegroundColor Yellow
            }
            $arcOut | ForEach-Object { Write-Host "  $_" -ForegroundColor Cyan }
        } catch {
            Write-Host "  归档候选扫描异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c3) AGENTS.md 自动保鲜：从 .trae/rules 重生成（只告警，不阻断 checkpoint）──
# 单一真相源方案：规则正文唯一手写源 = ../.trae/rules/，AGENTS.md 为生成产物禁止手改；
# 源有变更则本步骤自动重生成并随 checkpoint 入库（与 (c2) KB 生成层同一哲学）。
$agentsGen = Join-Path $RepoRoot "tools\generate_agents_md.py"
$traeRulesDir = Join-Path $RepoRoot "..\.trae\rules"
if ((Test-Path -LiteralPath $agentsGen) -and (Test-Path -LiteralPath $traeRulesDir)) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            & python $agentsGen --check 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[2/4] AGENTS.md 保鲜：检测到 .trae/rules 变更，重新生成 ..." -ForegroundColor Cyan
                $agOut = & python $agentsGen 2>&1
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "  AGENTS.md 生成失败（不阻断 checkpoint）：$agOut" -ForegroundColor Yellow
                } else {
                    git add -A -- "AGENTS.md" 2>$null
                    $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
                    Write-Host "  AGENTS.md 已从 .trae/rules 重新生成并入库。" -ForegroundColor Green
                }
            }
        } catch {
            Write-Host "  AGENTS.md 保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c3c) 面板契约闸：页模型两端字段对拍 + PanelSnapshot 字段消费审计（只告警，不阻断）──
# 依据 docs/契约_PanelSnapshot_v1.md §7：面板显示错误的头号成因是「加字段只改一端」与
# 「产出未消费」。这两项检查必须**零阻力自动跑**（与 (c2) KB linter 同一哲学）：
# 有漂移就打印，checkpoint 照常完成——先让人看见，再谈阻断。
$contractParity = Join-Path $RepoRoot "tools\contract_parity.py"
$panelAudit = Join-Path $RepoRoot "tools\panel_field_audit.py"
if ((Test-Path -LiteralPath $contractParity) -or (Test-Path -LiteralPath $panelAudit)) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            if (Test-Path -LiteralPath $contractParity) {
                $cpOut = & python $contractParity 2>&1
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "  面板契约对拍发现漂移（请同批修两端，不阻断 checkpoint）：" -ForegroundColor Yellow
                    $cpOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
                } else {
                    Write-Host "  面板契约对拍通过：$($cpOut | Select-Object -First 1)" -ForegroundColor Green
                }
            }
            if (Test-Path -LiteralPath $panelAudit) {
                $paOut = & python $panelAudit 2>&1
                $paOut | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
            }
        } catch {
            Write-Host "  面板契约闸异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c3b) 凭据闸：硬编码口令/私钥/内嵌 URL 口令（**阻断**）──
# 依据 2026-11-10 事故：deploy/ssh_deploy.ps1 与 37 个 tools/*.py 曾含明文 SSH 口令，
# 且已入 git 历史 ⇒ 清文件不够，必须轮换。用户口径：「都去掉，每次需要找我要，
# 不许记到任何一个地方」。本闸是唯一**阻断级**检查：命中即中止，不提交任何批次。
$secretsCheck = Join-Path $RepoRoot "tools\check_secrets.py"
if (Test-Path -LiteralPath $secretsCheck) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        $secOut = & python $secretsCheck 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Host "  凭据闸：发现硬编码凭据，**中止本次 checkpoint**（未提交任何文件）：" -ForegroundColor Red
            $secOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
            Write-Host "  处理：口令移入环境变量后删除；确属测试/文档示例的登记 tools/secrets_allowlist.txt" -ForegroundColor Yellow
            git reset -q 2>$null
            exit 2
        } else {
            Write-Host "  凭据闸通过：$($secOut | Select-Object -First 1)" -ForegroundColor Green
        }
    }
}

# ── (c3d) 链路审计：导出零调用 / 落盘零消费 / 双源清单（只告警，不阻断）──
# 依据 2026-11-08 用户口径「做新东西必须与已有能力联动」。三类断裂不会报错，只会在
# 实机表现为「功能看着做了但没数据 / 数字对不上」：①Rust 导出了但消费端没接线
# ②采集持续落盘但全仓没人读 ③同一公式在各端各写一遍。
# 与面板契约闸同一哲学：先让人看见，再谈阻断。基线 = tools/linkage_audit_baseline.json
# （--strict 只在「相对基线回归」或「双源清单腐烂」时退出 1，B 类状态不阻断）。
$linkageAudit = Join-Path $RepoRoot "tools\linkage_audit.py"
if (Test-Path -LiteralPath $linkageAudit) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            $laOut = & python $linkageAudit --strict 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  链路审计发现回归/清单腐烂（请同批接线或登记，不阻断 checkpoint）：" -ForegroundColor Yellow
                $laOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
            } else {
                $laSummary = $laOut | Select-String -Pattern "扫描：" | Select-Object -First 1
                Write-Host "  链路审计通过：$laSummary" -ForegroundColor Green
            }
        } catch {
            Write-Host "  链路审计异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c3e/c3f) 架构依赖闸 / 呈现层推导守卫闸：已并入 (c2.6) 统一入口 ──
# 2026-11-20（RM-ARCH-011）：逐闸内联已收敛到 tools/guards/run_gates.py（按暂存文件选闸）。
# 这里是原先的判定要点，保留作查阅索引，不再是执行点：
#  - 架构依赖闸（L1-001/L1-012 · RM-ARCH-001）：core 内反向依赖 ffi/wasm、path 依赖逃逸进
#    desktop/android、源码出现边界标记；FFI/WASM 导出面相对基线收缩（只增不减）。
#    有意新增导出：python -I tools/guards/arch_dep_gate.py --update-baseline；删除/改名须 ADR。
#  - 呈现层推导守卫闸（ADR-351 D5① · RM-ARCH-016）：渲染层禁止新增语义推导（伤害折算 /
#    速度区间拼串 / 占位名单 / 冻结层拼串 / 推导函数名）；语义应下沉 PanelSnapshot。
#    误报登记 tools/guards/presentation_derivation_allowlist.json（带 reason）。


# ── (c4) 设计令牌产物保鲜：重生成 tokens 五端产物（只告警，不阻断 checkpoint）──# 依据 ADR-046：tokens.json 为单一真相源，tokens.css / tokens.generated.ts / Tokens.kt /
# Tokens.ets / index.html 标记区全部由 tools/gen_tokens.py 生成；任何人不需手动同步产物，
# 改 tokens.json 后本步骤自动刷新（与 (c2) KB / (c3) AGENTS.md 同一哲学）。
$tokensGen = Join-Path $RepoRoot "tools\gen_tokens.py"
if (Test-Path -LiteralPath $tokensGen) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 设计令牌保鲜：重生成 tokens 五端产物 ..." -ForegroundColor Cyan
            $tkOut = & python $tokensGen 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  令牌生成器失败（不阻断 checkpoint）：$tkOut" -ForegroundColor Yellow
            } else {
                git add -A -- "packages/design-tokens" "desktop/web/packages/shared-ui/src/theme" "android/core/ui/src/main/java/com/loyshowdown/core/ui/theme" "desktop/web/packages/web-app/index.html" "desktop/web/packages/desktop-app/index.html" 2>$null
                $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
                Write-Host "  令牌产物已刷新并入库：$($tkOut | Select-Object -Last 1)" -ForegroundColor Green
            }
        } catch {
            Write-Host "  令牌保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c5) 埋点事件字典产物保鲜：重生成事件名四端产物（只告警，不阻断 checkpoint）──
# 依据 ADR-048 AD-2：packages/analytics-schema/events.json 为单一真相源，
# TrackEvents.kt / trackEvents.generated.ts / analytics_events.rs / TrackEvents.ets
# 全部由 tools/gen_analytics_schema.py 生成；改 events.json 后本步骤自动刷新
# （与 (c4) 令牌 / (c2) KB / (c3) AGENTS.md 同一哲学）。
$analyticsGen = Join-Path $RepoRoot "tools\gen_analytics_schema.py"
if (Test-Path -LiteralPath $analyticsGen) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 埋点事件字典保鲜：重生成事件名四端产物 ..." -ForegroundColor Cyan
            $anOut = & python $analyticsGen 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  埋点生成器失败（不阻断 checkpoint）：$anOut" -ForegroundColor Yellow
            } else {
                git add -A -- "packages/analytics-schema" "android/core/data/src/main/java/com/loyshowdown/core/data/analytics" "desktop/web/packages/web-app/src/analytics" "core/battle-server/src/analytics_events.rs" 2>$null
                Write-Host "  埋点产物已刷新并入库：$($anOut | Select-Object -Last 1)" -ForegroundColor Green
            }
        } catch {
            Write-Host "  埋点保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c5b) 阵容码协议表数据保鲜：Rust crate → Web 生成 TS/JSON（ADR-064 D3/D5）──
# 依据 ADR-064：core/lineup-code 为阵容码协议枚举表唯一真相源，
# desktop/web/.../src/core/lineupTables.generated.{ts,json} 由 tools/gen_lineup_tables.py 生成；
# 本步骤自动重生成并入库（保鲜自愈，与 (c4) 令牌 / (c5) 埋点同一哲学）。
# 陈旧校验（人工/CI 用，不在此处）：`python tools/check_lineup_tables_fresh.py --check`。
$lineupTablesGen = Join-Path $RepoRoot "tools\gen_lineup_tables.py"
if (Test-Path -LiteralPath $lineupTablesGen) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 阵容码协议表保鲜：重生成 lineupTables.generated ..." -ForegroundColor Cyan
            $ltOut = & python $lineupTablesGen --write 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  阵容码表生成器失败（不阻断 checkpoint）：$ltOut" -ForegroundColor Yellow
            } else {
                git add -A -- "desktop/web/packages/web-app/src/core" 2>$null
                Write-Host "  阵容码表产物已刷新并入库：$($ltOut | Select-Object -Last 1)" -ForegroundColor Green
            }
        } catch {
            Write-Host "  阵容码表保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c5c) temp_references 唯一副本预警（CORR-GOV-002，只告警，不阻断）──
# 该区被 .gitignore 整体排除 = 无版本历史；2026-09-28 整目录删除事故曾致未入库资料永久丢失
# （2026-10-12 三重防线：残留恢复入库 + tools/backup_temp_refs_nas.py NAS 日备 + 本预警）。
# 扫描 docs/ 与根级「文档型文件」中未入库的唯一副本，提示 git add -f 或迁往 docs/；
# 工具产物区（font_benchmark / avatar_classifier* / github_references）不告警。
$trRoot = Join-Path $RepoRoot "temp_references"
if (Test-Path -LiteralPath $trRoot) {
    # 一次性拉取本区已跟踪清单（ASCII 参数规避 PowerShell→git 中文 argv 编码坑；
    # core.quotepath=false 让中文路径原样输出，否则八进制转义会误判未跟踪），
    # 本地集合判定代替逐文件 git 查询（逐文件查询的 stderr 会触发 $ErrorActionPreference=Stop）。
    $trackedSet = @{}
    foreach ($t in @(git -c core.quotepath=false ls-files -- "temp_references" 2>&1 | Where-Object { $_ -is [string] -and $_ -notmatch '^error' })) {
        $trackedSet[$t.Trim()] = $true
    }
    $docExts = @('*.md', '*.csv', '*.html', '*.ipynb', '*.txt', '*.json')
    $unversioned = @()
    foreach ($dir in @($trRoot, (Join-Path $trRoot "docs"))) {
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        $isRoot = ($dir -eq $trRoot)
        foreach ($ext in $docExts) {
            $found = if ($isRoot) {
                @(Get-ChildItem -LiteralPath $dir -File -Filter $ext -ErrorAction SilentlyContinue)
            } else {
                @(Get-ChildItem -LiteralPath $dir -Recurse -File -Filter $ext -ErrorAction SilentlyContinue)
            }
            foreach ($f in $found) {
                $relPath = $f.FullName.Substring($trRoot.Length).TrimStart('\', '/')
                $rel = 'temp_references/' + ($relPath -replace '\\', '/')
                if (-not $trackedSet.ContainsKey($rel)) { $unversioned += $rel }
            }
        }
    }
    if ($unversioned.Count -gt 0) {
        Write-Host "temp_references 唯一副本预警（CORR-GOV-002）：以下文档型文件未入库（gitignore 区 = 无版本历史，删除即永久丢失）：" -ForegroundColor Yellow
        $unversioned | Select-Object -First 15 | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
        if ($unversioned.Count -gt 15) { Write-Host "  ... 及其余 $($unversioned.Count - 15) 个" -ForegroundColor Yellow }
        Write-Host "  处置：重要资料请 git add -f 入库或迁往受版本控制的 docs/；工具产物可留（已有 NAS 日备 tools/backup_temp_refs_nas.py）。" -ForegroundColor Yellow
    }
}

# ── (c5d) 发布清点视图保鲜：重生成 docs/deploy/generated/（摘要改到提交后打印；只告警，不阻断）──
# 依据 ADR-232 P1：release-ledger + Android 欠账清单 -> 按平台视图；
# 待部署清单由 impact.py 按端基线推导（各端基线可能不同，禁止只用一个发版 HEAD）。
# 生成失败/摘要失败都不阻断 checkpoint（安全使命优先），与 (c2)/(c4)/(c5) 同一哲学。
$releaseImpactTool = $null
$releaseViewGen = Join-Path $RepoRoot "tools/release/gen_release_views.py"
if (Test-Path -LiteralPath $releaseViewGen) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        try {
            Write-Host "[2/4] 发布清点视图保鲜：重生成 docs/deploy/generated/ ..." -ForegroundColor Cyan
            $rvOut = & python $releaseViewGen 2>&1
            if ($LASTEXITCODE -ne 0) {
                Write-Host "  发布清点生成器失败（不阻断 checkpoint）：$rvOut" -ForegroundColor Yellow
            } else {
                git add -A -- "docs/deploy/generated" "docs/deploy/release-ledger" 2>$null
                $staged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
                Write-Host "  发布清点视图已刷新：$($rvOut | Select-Object -Last 1)" -ForegroundColor Green
                $releaseImpactTool = Join-Path $RepoRoot "tools/release/impact.py"
            }
        } catch {
            Write-Host "  发布清点保鲜步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

# ── (c6) 身份锚点硬闸：E（特性）/ F（技能）检查（死注册/重复注册/文件头缺官方名锚点 → 阻断 checkpoint）──
# 依据 CORR-BATTLE-016 勘误与用户口径（2026-09-21）：拼音文件名多对一（sa_tuo_yi_ti 实为
# 「扫拖一体」、yin_you 曾被误读为「音幽之弦」），身份权威 = 种子库官方名 + *_uid；
# 注册名必须存在于种子库且拼音文件头必须写官方名。「未注册」仅告警不阻断（数据先行流程合法）。
# 2026-09-23 增挂 F（技能侧同构平移）：技能死注册先查工具内 SKILL_DEAD_REG_OK 白名单
# （聚能/愿力冲击/富养 = 台账 2209 定性有意保留），勿把白名单项当缺陷删除。
# 退出码 4（与机密中止 3 区分）；工具自身异常时只告警不阻断（checkpoint 安全使命优先）。
$auditTool = Join-Path $RepoRoot "tools\audit_engine_wiring.py"
if (Test-Path -LiteralPath $auditTool) {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCmd) {
        foreach ($gate in @(@{ only = "E"; label = "特性" }, @{ only = "F"; label = "技能" })) {
            try {
                Write-Host "[3/4] $($gate.label)身份锚点硬闸：$($gate.only) 检查 ..." -ForegroundColor Cyan
                $eOut = & python $auditTool --only $gate.only --strict 2>&1
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "  $($gate.only) 检查命中硬缺陷（已阻断本次 checkpoint，退出码 4）：" -ForegroundColor Red
                    $eOut | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
                    Write-Host "  处置：死注册/重复注册 → 改为种子库官方名或删除（技能侧先查 SKILL_DEAD_REG_OK 白名单，勿删有意保留项）；缺锚点 → 文件头前 25 行补 //! 官方名。" -ForegroundColor Yellow
                    git reset -q 2>$null
                    exit 4
                } else {
                    $eSummary = $eOut | Where-Object { $_ -match "注册 \d+" } | Select-Object -First 1
                    Write-Host "  $($gate.only) 检查通过：$eSummary" -ForegroundColor Green
                }
            } catch {
                Write-Host "  $($gate.only) 检查步骤异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
            }
        }
    }
}

# ── (d) 分批提交：按顶层目录/模块分组 ──────────────────────────────────
$isBatch = (-not $NoBatch)
# 计算分组
$groups = @{}
foreach ($f in $staged) {
    if ($f -match '/') {
        $seg = ($f -split '/')[0]
    } else {
        $seg = '_root'
    }
    if (-not $groups.ContainsKey($seg)) { $groups[$seg] = @() }
    $groups[$seg] += $f
}
if ($isBatch) {
    Write-Host "[3/4] 按目录/模块分组，分批提交（避免文件批次耦合），共 $($groups.Count) 组。" -ForegroundColor Cyan
} else {
    Write-Host "[3/4] 已指定 -NoBatch，合并为单个提交。" -ForegroundColor Cyan
}

$total = 0
$commits = 0
$keys = @($groups.Keys | Sort-Object)
$batchCount = $groups.Count
foreach ($seg in $keys) {
    $files = @($groups[$seg])
    $n = $files.Count
    if ($isBatch -and $batchCount -gt 1) {
        $msg = if ($Message) { "$Message [$seg]" } else { "checkpoint($seg): 自动提交 $n 个文件" }
    } else {
        $msg = if ($Message) { $Message } else { "checkpoint: 自动提交安全工作区（$n 个文件）" }
    }
    # 仅暂存本组（含新增/修改/删除），再进行提交，保证每个 commit 只含本组文件
    # -f：允许 gitignore 区内已通过各项检查的文件（如 temp_references 内 git add -f 跟踪件）
    #     重新入暂存；产物/机密/损坏件已在前面阶段剔除，不会被此步误放行。
    git reset -q
    # Windows CreateProcess 命令行上限 32767 字符：单次 git add 传全部路径会在大组
    # （如 desktop 全量）直接 "The filename or extension is too long" 启动失败，
    # 故按 60 路径/片分片暂存（2026-10-22 第三次踩坑后根治）。
    for ($off = 0; $off -lt $files.Count; $off += 60) {
        $end = [Math]::Min($off + 59, $files.Count - 1)
        git add -A -f -- $files[$off..$end]
        if ($LASTEXITCODE -ne 0) {
            Write-Host "批次 [$seg] 分片 git add 失败（offset $off）。" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    }
    $batchStaged = @(git -c core.quotepath=false diff --cached --name-only 2>$null)
    if ($batchStaged.Count -eq 0) { continue }
    if ($isBatch -and $batchCount -gt 1) {
        Write-Host "  提交批次 [$seg]：$($batchStaged.Count) 个文件" -ForegroundColor Cyan
    }
    git commit -q -m $msg
    if ($LASTEXITCODE -ne 0) {
        Write-Host "批次 [$seg] 提交失败。" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    $total += $batchStaged.Count
    $commits += 1
}

# ── 待部署摘要（提交后）：staged 已入库，dirty 列表才是真实的「未提交」──
if ($releaseImpactTool -and (Test-Path -LiteralPath $releaseImpactTool)) {
    Write-Host "── 待部署摘要（impact.py，提交后）──" -ForegroundColor Cyan
    $impactOut = & python $releaseImpactTool --format summary 2>&1
    $impactOut | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
}

# ── (c7) 报错巡检（ADR-319）：限流 6h，只读、非阻断 ──
# 目的：把「攒在库里的客户端报错」在每次 checkpoint 时自然带进 Agent 视野，
# 而不是依赖人去点管理端页面。凭据缺失(2)/网络不通(3) 静默跳过并记时间戳，避免刷屏。
$errorTriage = Join-Path $RepoRoot "tools/errors/triage.py"
if ((Test-Path -LiteralPath $errorTriage) -and (Get-Command python -ErrorAction SilentlyContinue)) {
    $stampDir = Join-Path $RepoRoot "tools/errors/out"
    $stampFile = Join-Path $stampDir ".checkpoint_stamp"
    $nowEpoch = [int]([DateTime]::UtcNow - [DateTime]'1970-01-01').TotalSeconds
    $shouldRun = $true
    if (Test-Path -LiteralPath $stampFile) {
        try {
            $lastRun = [int](Get-Content -LiteralPath $stampFile -ErrorAction Stop | Select-Object -First 1)
            if (($nowEpoch - $lastRun) -lt 21600) { $shouldRun = $false }
        } catch { $shouldRun = $true }
    }
    if ($shouldRun) {
        try {
            Write-Host "── 报错巡检（近 24h，限流 6h；ADR-319）──" -ForegroundColor Cyan
            $triageOut = & python $errorTriage --checkpoint 2>&1
            $triageCode = $LASTEXITCODE
            New-Item -ItemType Directory -Force -Path $stampDir | Out-Null
            Set-Content -LiteralPath $stampFile -Value $nowEpoch -Encoding ascii
            if ($triageCode -eq 1 -or ($triageCode -eq 0 -and $triageOut)) {
                $triageOut | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
            } elseif ($triageCode -ne 0) {
                Write-Host "  巡检跳过（exit $triageCode：缺凭据/不可达）；配置见 deploy/_admin_creds.env.example" -ForegroundColor DarkGray
            }
        } catch {
            Write-Host "  报错巡检异常（已跳过，不阻断 checkpoint）：$_" -ForegroundColor Yellow
        }
    }
}

Write-Host "[4/4] 提交完成：$commits 批 / $total 文件，HEAD=$((git rev-parse --short HEAD)) —— 本地 commit，未 push。" -ForegroundColor Green
