@echo off
rem ===========================================================================
rem  Loy Showdown - Quick Diagnostic (cmd only, double-click to run)
rem  ---------------------------------------------------------------------------
rem  Design notes (rewritten 2026-11-01 after field runs):
rem  1) The screen must keep printing. A silent window makes users think it hung
rem     and press Ctrl+C / close it (observed twice in the field).
rem  2) Order steps by importance, not by narrative. Most-brittle step
rem     (nslookup) goes LAST so its hang cannot destroy the earlier evidence.
rem  3) The four probes below separate every realistic cause:
rem        [2] DNS bypassed via --resolve   (real domain name, no DNS)
rem        [3] normal request                (needs DNS)
rem        [4] bare IP handshake             (SNI omitted -> domain-block test)
rem        [5] plain HTTP to the IP          (L7 reachable without TLS)
rem  4) If the system proxy is ON, step 6 replays the browser's real path:
rem     direct OK + via-proxy fails == the proxy is the culprit.
rem  5) The script prints an AUTO VERDICT at the end, so the user only needs to
rem     send the .txt file; no command line knowledge required.
rem  6) This file MUST stay pure ASCII: in a GBK console the second byte of a
rem     Chinese character can be swallowed as a command character.
rem ===========================================================================
setlocal
chcp 936 >nul 2>&1
title Loy Showdown - Quick Diagnostic
cd /d "%~dp0."

set "OUT=%USERPROFILE%\Desktop\loy_quick_diag_%COMPUTERNAME%.txt"
if not exist "%USERPROFILE%\Desktop" set "OUT=%TEMP%\loy_quick_diag_%COMPUTERNAME%.txt"
set "TMP=%TEMP%\loy_step.tmp"
set "S2=?" & set "S3=?" & set "S4=?" & set "S5=?" & set "S6=skip"

echo.
echo  ==============================================================
echo    Loy Showdown - Quick Diagnostic ^(read only^)
echo  ==============================================================
echo.
echo    This runs 9 checks and prints each result as it goes.
echo    It does NOT change any setting. Takes about 60 seconds.
echo    Do NOT close this window; you will see progress below.
echo.

echo ==== quick diag %DATE% %TIME% machine=%COMPUTERNAME% ==== > "%OUT%"
echo. >> "%OUT%"

rem ---------------------------------------------------------------- 1
echo  [1/9] Proxy / hosts settings ... (instant)
echo [1/9] proxy + hosts >> "%OUT%"
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyEnable >> "%OUT%" 2>nul
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer >> "%OUT%" 2>nul
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v AutoConfigURL >> "%OUT%" 2>nul
findstr /i "loyshowdown" "%SystemRoot%\System32\drivers\etc\hosts" >> "%OUT%" 2>nul
if errorlevel 1 echo (no hosts entry) >> "%OUT%"

for /f "tokens=3" %%a in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyEnable 2^>nul ^| findstr /i ProxyEnable') do set "PEN=%%a"
for /f "tokens=3" %%a in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer 2^>nul ^| findstr /i ProxyServer') do set "PSRV=%%a"
echo      system proxy : enabled=%PEN%  server=%PSRV%
echo      (enabled=0x1 means the browser is going through that proxy)
echo      proxy_enabled=%PEN% proxy_server=%PSRV% >> "%OUT%"

rem ---------------------------------------------------------------- 2
echo.
echo  [2/9] HTTPS to origin IP, DNS bypassed via --resolve ...
echo [2/9] https via --resolve (real domain name, no DNS) >> "%OUT%"
curl -sS -o NUL -w "%%{http_code}|connect=%%{time_connect}s tls=%%{time_appconnect}s total=%%{time_total}s remote_ip=%%{remote_ip}" --resolve loyshowdown.com:443:<server-ip> --connect-timeout 8 --max-time 15 https://loyshowdown.com/zh/ > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"
call :grab
set "S2=%CODE%"
echo. >> "%OUT%"

rem ---------------------------------------------------------------- 3
echo.
echo  [3/9] Normal HTTPS request (this one needs DNS) ...
echo [3/9] https normal (needs DNS) >> "%OUT%"
curl -sS -o NUL -w "%%{http_code}|connect=%%{time_connect}s tls=%%{time_appconnect}s total=%%{time_total}s remote_ip=%%{remote_ip}" --connect-timeout 8 --max-time 15 https://loyshowdown.com/zh/ > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"
call :grab
set "S3=%CODE%"
echo. >> "%OUT%"

rem ---------------------------------------------------------------- 4
echo.
echo  [4/9] HTTPS to the bare IP, no domain name in the handshake ...
echo [4/9] https to bare IP (SNI omitted: separates domain-block from IP-block) >> "%OUT%"
curl -k -sS -o NUL -w "%%{http_code}|tls=%%{time_appconnect}s" --connect-timeout 8 --max-time 15 https://<server-ip>/zh/ -H "Host: loyshowdown.com" > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"
call :grab
set "S4=%CODE%"
echo. >> "%OUT%"

rem ---------------------------------------------------------------- 5
echo.
echo  [5/9] Plain HTTP to the same IP (no TLS at all) ...
echo [5/9] plain http to IP, no domain anywhere in the request (L7 only) >> "%OUT%"
curl -sS -o NUL -w "%%{http_code}|connect=%%{time_connect}s" --connect-timeout 6 --max-time 10 http://<server-ip>/zh/ > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"
call :grab
set "S5=%CODE%"
echo. >> "%OUT%"

rem ---------------------------------------------------------------- 6
echo.
if /i "%PEN%"=="0x1" goto TESTPROXY
echo  [6/9] System proxy is OFF, nothing to test here.
echo [6/9] system proxy off, skipped >> "%OUT%"
echo. >> "%OUT%"
goto AFTERPROXY

:TESTPROXY
echo  [6/9] Same request THROUGH your system proxy %PSRV% ...
echo [6/9] https through system proxy %PSRV% >> "%OUT%"
curl -sS -o NUL -w "%%{http_code}|connect=%%{time_connect}s total=%%{time_total}s" --proxy "http://%PSRV%" --connect-timeout 8 --max-time 15 https://loyshowdown.com/zh/ > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"
call :grab
set "S6=%CODE%"
echo. >> "%OUT%"
echo      If step 2/3 succeeded but this one failed, the proxy IS the problem.

:AFTERPROXY

rem ---------------------------------------------------------------- 7
echo.
echo  [7/9] ICMP ping to origin (a few seconds) ...
echo [7/9] ping <server-ip> >> "%OUT%"
ping -n 3 -w 1000 <server-ip> > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"

rem ---------------------------------------------------------------- 8
echo.
echo  [8/9] Route trace, max 10 hops (up to ~30s, this is the slow one) ...
echo [8/9] tracert >> "%OUT%"
tracert -d -h 10 -w 800 <server-ip> > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"

rem ---------------------------------------------------------------- 9
echo.
echo  [9/9] nslookup (may take up to 30s if DNS is broken; it is the last step) ...
echo [9/9] nslookup >> "%OUT%"
nslookup loyshowdown.com > "%TMP%" 2>&1
type "%TMP%"
type "%TMP%" >> "%OUT%"

rem ---------------------------------------------------------------- verdict
set "VCLASS=UNKNOWN"
set "VTEXT=see the raw output above"

if "%S2%"=="200" goto V_S2_OK
rem --- domain-level request failed ---
rem [4] uses the bare IP: if THAT works, the server is fine and only the
rem domain name was blocked (2026-11-01 field case: plaintext Host was reset
rem too, so [5] failing here does NOT mean the path is dead any more).
if "%S4%"=="200" goto V_DOMAIN
if "%S5%"=="301" goto V_TLS
if "%S5%"=="200" goto V_TLS
set "VCLASS=PATH_BLOCKED"
set "VTEXT=no TCP/TLS/HTTP response at all from this IP: the whole path is blocked"
goto V_DONE

:V_S2_OK
if not "%S3%"=="200" goto V_DNS
if /i "%PEN%"=="0x1" if not "%S6%"=="200" goto V_PROXY
set "VCLASS=OK"
set "VTEXT=the site is reachable from this machine right now, HTTPS fully OK"
goto V_DONE

:V_DNS
set "VCLASS=DNS_PROBLEM"
set "VTEXT=direct-by-IP works but the normal request failed: DNS is the problem"
goto V_DONE

:V_DOMAIN
set "VCLASS=DOMAIN_BLOCKED"
set "VTEXT=real domain failed but the bare-IP handshake worked: only the DOMAIN is being reset, the server IP itself is fine. A different domain name is the cheapest fix, but verify it on the same carrier first"
goto V_DONE

:V_PROXY
set "VCLASS=PROXY_BLOCKED"
set "VTEXT=direct connection works but going through the system proxy failed: the proxy or accelerator is the culprit"
goto V_DONE

:V_TLS
set "VCLASS=TLS_INTERFERED"
set "VTEXT=plain HTTP works but every TLS handshake is cut: the path is alive, TLS is being interrupted, needs another IP or CDN"
goto V_DONE

:V_DONE
echo.
echo  ==============================================================
echo    AUTO VERDICT : %VCLASS%
echo    %VTEXT%
echo  ==============================================================
echo. >> "%OUT%"
echo ==== AUTO VERDICT ==== >> "%OUT%"
echo class=%VCLASS% >> "%OUT%"
echo meaning=%VTEXT% >> "%OUT%"
echo RESULT=quick;class:%VCLASS%;s2:%S2%;s3:%S3%;s4:%S4%;s5:%S5%;s6:%S6%;proxy:%PEN% >> "%OUT%"
echo RESULT=quick;class:%VCLASS%;s2:%S2%;s3:%S3%;s4:%S4%;s5:%S5%;s6:%S6%;proxy:%PEN%

echo.
echo  ==============================================================
echo    Done. Result saved to:
echo      %OUT%
echo    Please send that .txt file back to the admin.
echo  ==============================================================
echo. >> "%OUT%"
echo ==== end %DATE% %TIME% ==== >> "%OUT%"

rem -noopen : used by the admin for automated testing
if /i not "%~1"=="-noopen" notepad "%OUT%"
goto :eof

rem ---------------------------------------------------------------- helpers
rem  Read the http code out of "%TMP%". curl -w prints "NNN|connect=..." so the
rem  code is the first token before the pipe. Do NOT try "http_code=%VAR:http_code=%":
rem  cmd splits the replacement on the FIRST "=", so it would leave a stray "=".
rem  Any non-numeric result (curl error text) becomes FAIL.
:grab
set "CODE=FAIL"
set "C="
set "LINE="
set /p LINE=<"%TMP%"
if not defined LINE goto :eof
for /f "tokens=1 delims=|" %%a in ("%LINE%") do set "C=%%a"
if not defined C goto :eof
for /f "delims=0123456789" %%x in ("%C%") do goto :eof
set "CODE=%C%"
goto :eof
