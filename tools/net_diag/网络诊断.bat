@echo off
setlocal
title Loy Showdown - Network Diagnostic (read only)
cd /d "%~dp0."

echo.
echo  ==============================================================
echo    Loy Showdown - Website Access Diagnostic
echo  ==============================================================
echo.
echo    This tool ONLY READS network information.
echo    It does NOT change any system setting.
echo    It takes about 60 seconds.
echo.

if not exist "%~dp0net_diag.ps1" goto NOFILE

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0net_diag.ps1" %*
if errorlevel 1 goto PSRUNFAIL

echo.
echo  --------------------------------------------------------------
echo    Done. The log file has been saved to your Desktop:
echo    loy_net_diag_^<your-pc-name^>_^<time^>.txt
echo    Please send that .txt file back to the admin.
echo  --------------------------------------------------------------
echo.
pause
exit /b 0

:NOFILE
echo  [ERROR] net_diag.ps1 was not found in this folder.
echo  Please unzip the WHOLE folder, then run this file again.
echo.
pause
exit /b 1

:PSRUNFAIL
echo.
echo  [ERROR] PowerShell failed to run the diagnostic.
echo  Possible reason: PowerShell is restricted by company policy,
echo  or the file was blocked after downloading (right click the zip,
echo  Properties, tick "Unblock", then unzip again).
echo  Please send a screenshot of this window to the admin.
echo.
pause
exit /b 1
