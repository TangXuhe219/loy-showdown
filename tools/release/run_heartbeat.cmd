@echo off
rem RM-OPS-007 heartbeat runner. Called by Task Scheduler task "loy-heartbeat" (daily 09:10).
rem ASCII-only: cmd.exe parses batch files in the system codepage (GBK on zh-CN);
rem UTF-8 Chinese comments get mojibake'd.
rem Exit codes: 0 = healthy / 1 = alert(s) active (also pops a desktop MessageBox).
cd /d D:\VScodeWorkspace\loy_showdown
python -I -X utf8 tools\release\heartbeat.py >> tools\heartbeat.log 2>&1
if errorlevel 1 (
  echo === ALERT %date% %time% === >> tools\heartbeat.log
  powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show('Loy heartbeat ALERT: bwiki/error-digest trace stale, or builds stuck unreleased. See tools\heartbeat.log', 'loy-heartbeat ALERT')"
  exit /b 1
)
exit /b 0
