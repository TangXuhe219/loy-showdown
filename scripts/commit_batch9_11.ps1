# 悬浮助手批 9-11 提交脚本（2026-09-22）
# 在宿主终端执行（ZCode 的 Mimosa hook 只拦 Agent 会话内的 git commit；本脚本按
# pathspec 限定提交范围，并行会话的暂存与工作区改动不受影响）。
# 用法：powershell -ExecutionPolicy Bypass -File scripts\commit_batch9_11.ps1

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# 新文件先暂存（pathspec commit 对未跟踪文件不生效；幂等）
git add -- `
  core/protocol-wire/src/faint.rs `
  desktop/src-tauri/src/assistant_input.rs `
  desktop/web/packages/desktop-app/src/lib/lineupTeamMatch.ts `
  desktop/web/packages/desktop-app/src/lib/assistantStarterInspect.ts `
  desktop/web/packages/desktop-app/smoke_batch9_team_match.ts `
  desktop/web/packages/desktop-app/smoke_batch10_faint.ts `
  scripts/commit_batch9_11.ps1

$msg = @'
feat(assistant): 批9-11 队伍自动匹配/协议阵亡真值链/首发取证点击+实机验证准备 [desktop]

批9 队伍匹配默认选中（设计契约 v2 §二步1）
- lineupTeamMatch.ts：识别名x本地队伍匹配（对齐 Android TeamMatcher——名集合交集/
  位置无关/confidence=max(识别数,队伍槽数)），myDisplayNames 与 SlotChip 显示口径同源
- LineupPanel：自动匹配->默认选中最高置信度+自动带入（一次性闸门按 payload 引用判定，
  用户编辑/手动改选不覆盖）+ 命中徽标 + 自动取证配置入口（批11）

批10 阵亡链路（协议真值实锤 + 横幅视觉交叉）
- 查证：0x1324 表演流 f1->f2[]->f9 dead_info 五局语料 27 条（caster/target 成对异簇，
  f3 恒 0）；假设语义登记 DBT-PROTO-011（id 簇<->侧别，deathIdFlip 运行时翻转开关收敛）
- core/protocol-wire faint.rs（真实帧 fixture 单测4例）+ pipeline pet_faint 载荷
- TS：seam 观测缓存+增量读面 / mirror 阵亡覆盖层+appendTurnEchoAction / poller
  前置消费+logFaintSummary 三面汇总（结算与停止收尾，裁决证据单点）
- 横幅侧：battleBannerParser 力竭双族句式（主语 roster 反查归属）+ fainted_notice
  区域入高频通道（crop 键 side->id 防互串）+ 力竭 side 反查修正

批11 首发取证点击（第一阶段）
- assistant_input.rs：SendInput 点击/Esc/dry_run（客户区比例->屏幕物理像素）
- assistantStarterInspect.ts：逐槽点击->弹窗截图取证落盘->Esc；弹窗识别回填
  [PENDING]（用户口径：弹窗需点击tab+滑动，非单帧；二阶段待取证帧标定）

实机验证准备
- 助手链版本 V10（启动日志指纹一行验新代码）；deathIdFlip 运行时翻转开关；
  logFaintSummary 结算/停止双收尾三面对账（协议链/横幅链/覆盖层终态）

债与验证
- DBT-PROTO-011/012 登记；locales 3 新键双语；附批4/批8 工作区遗留同域入库
- tsc 0错 / protocol-wire 89 绿 / 壳 cargo build 绿 / 9a 66+10b 164+批9 16+批10 12
- replay 对账 2100 系全过；2235/2309_live 红 = DBT-PROTO-012 既有债
'@

git commit -m $msg -- `
  core/protocol-wire/src/faint.rs core/protocol-wire/src/lib.rs `
  desktop/src-tauri/Cargo.toml desktop/src-tauri/src/lib.rs `
  desktop/src-tauri/src/assistant_input.rs `
  desktop/src-tauri/src/assistant_protocol_capture.rs `
  desktop/src-tauri/src/assistant_protocol_capture/pipeline.rs `
  desktop/web/packages/desktop-app/src/lib/assistantAutoPoller.ts `
  desktop/web/packages/desktop-app/src/lib/assistantBackgroundBoot.ts `
  desktop/web/packages/desktop-app/src/lib/assistantBannerWatch.ts `
  desktop/web/packages/desktop-app/src/lib/assistantBattleMirror.ts `
  desktop/web/packages/desktop-app/src/lib/assistantCapture.ts `
  desktop/web/packages/desktop-app/src/lib/assistantProtocolSeam.ts `
  desktop/web/packages/desktop-app/src/lib/battleBannerParser.ts `
  desktop/web/packages/desktop-app/src/lib/lineupTeamMatch.ts `
  desktop/web/packages/desktop-app/src/lib/assistantStarterInspect.ts `
  desktop/web/packages/desktop-app/src/overlay/LineupPanel.tsx `
  desktop/web/packages/desktop-app/src/overlay/OverlayRoot.tsx `
  desktop/web/packages/desktop-app/smoke_9a_stubs/assistantBattleMirror.mjs `
  desktop/web/packages/desktop-app/smoke_9a.out.mjs `
  desktop/web/packages/desktop-app/smoke_10b.out.mjs `
  desktop/web/packages/desktop-app/smoke_batch9_team_match.ts `
  desktop/web/packages/desktop-app/smoke_batch10_faint.ts `
  desktop/web/packages/web-app/src/i18n/locales/zh-CN.json `
  desktop/web/packages/web-app/src/i18n/locales/en-US.json `
  docs/数据债台账.md `
  scripts/commit_batch9_11.ps1

Write-Host ''
Write-Host '完成。git log -1 核对：' -ForegroundColor Green
git log --oneline -1
