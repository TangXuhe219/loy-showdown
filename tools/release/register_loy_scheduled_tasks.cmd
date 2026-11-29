@echo off
rem RM-OPS-007: (re)register loy scheduled tasks. Idempotent (/F overwrites).
rem
rem 1) loy-bwiki-training-ref - ADR-093 weekly Monday 04:30.
rem    Was silently MISSING from this machine (2026-11-14 audit: 17 days silent, nobody noticed).
rem    Re-registering it here restores the automation; heartbeat.py watches its trace.
rem
rem 2) loy-heartbeat - RM-OPS-007 daily 09:10 heartbeat check.
rem    Runs tools\release\run_heartbeat.cmd -> heartbeat.py; pops a MessageBox on alert.
rem
rem ASCII-only comments (cmd.exe parses batch files in the system codepage, GBK on zh-CN).
rem
rem Self-elevation: this machine denies task creation to the non-elevated token
rem (verified 2026-11-21: Register-ScheduledTask fails with access denied).
rem Double-click this file and accept the UAC prompt once.

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Requesting elevation (UAC prompt)...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b %errorlevel%
)

schtasks /Create /F /TN "loy-bwiki-training-ref" /SC WEEKLY /D MON /ST 04:30 /TR "D:\VScodeWorkspace\loy_showdown\tools\scheduled_bwiki_training_ref.cmd"
if errorlevel 1 echo [FAIL] loy-bwiki-training-ref not registered & exit /b 1
echo [ok] loy-bwiki-training-ref registered (weekly Mon 04:30, ADR-093)

schtasks /Create /F /TN "loy-heartbeat" /SC DAILY /ST 09:10 /TR "D:\VScodeWorkspace\loy_showdown\tools\release\run_heartbeat.cmd"
if errorlevel 1 echo [FAIL] loy-heartbeat not registered & exit /b 1
echo [ok] loy-heartbeat registered (daily 09:10, RM-OPS-007)

schtasks /Query /TN "loy-bwiki-training-ref" /FO LIST | findstr /C:"TaskName" /C:"Status" /C:"Next Run"
schtasks /Query /TN "loy-heartbeat" /FO LIST | findstr /C:"TaskName" /C:"Status" /C:"Next Run"
exit /b 0
