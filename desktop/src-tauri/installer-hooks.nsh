; ============================================================================
; NSIS 安装钩子（Tauri v2 bundle.windows.nsis.installerHooks）
;
; 目的：让**安装器自己**预检数据组件（Npcap）并在检测到同类故障时引导用户，
; 不需要用户自己去找 bat / 命令行。
;
; 当前实际行为（2026-10-30）：
;   1) 应用文件装完后调用 npcap_preinstall.ps1（随包资源）；
;   2) 脚本做能力预检（服务 RUNNING + 能枚举物理网卡），健康则直接跳过；
;   3) 检测到「旧 netcfg 组件残留 / 待重启删除残留 / 服务损坏」时：
;      - 交互式安装（用户双击 setup）：弹确认框，用户同意后自动 netcfg -u 清理
;        并拉起官方 Npcap 安装器向导，装完复检；
;      - 无人值守安装（/S 或 /P，应用内更新走 /P）：**不弹窗**，只写结果 JSON，
;        由应用首次运行引导，避免把更新流程挂死。
;   4) 退出码：0 健康/已完成 · 2 需用户操作 · 3 需先重启 · 4 用户取消
;
; 硬约束（实机取证，ADR-219）：公开版 Npcap 安装器不支持 /S
;   （"Silent installation is only supported in Npcap OEM"），
;   所以最后一步向导点击省不掉；真正零点击需 Npcap OEM。
; ============================================================================

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "正在预检数据组件（Npcap）..."
  ExecWait 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\assets\third_party\npcap_preinstall.ps1" -Installer "$INSTDIR\assets\third_party\npcap-installer.exe"' $0
  ${If} $0 == 0
    DetailPrint "数据组件正常，无需处理。"
  ${ElseIf} $0 == 3
    DetailPrint "数据组件驱动处于停止中状态：请重启电脑后重新运行本安装程序。"
  ${ElseIf} $0 == 4
    DetailPrint "已跳过数据组件修复（可在应用内「环境预检」随时重试）。"
  ${Else}
    DetailPrint "数据组件需要处理：可在应用内「环境预检 → 自动修复数据组件」完成，安装不受影响。"
  ${EndIf}
!macroend
