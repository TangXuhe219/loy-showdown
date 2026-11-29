# -*- coding: utf-8 -*-
"""把 npcap_repair_engine.ps1 内嵌进 npcap_repair.bat（唯一交付给用户的文件）。

用法：python tools/build_npcap_repair_bat.py
产物：tools/npcap_repair.bat（GBK + CRLF，中文 Windows 原生可解析）
说明：bat 只做启动器——参数解析、管理员自提升、base64 解码引擎到 %TEMP% 再调用；
      所有检测/清理逻辑在 npcap_repair_engine.ps1 里，改逻辑只改 ps1 后重跑本脚本。
"""
import base64
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
PS1 = HERE / "npcap_repair_engine.ps1"
BAT = HERE / "npcap_repair.bat"

ps = PS1.read_bytes().decode("utf-8-sig")
# 关键：解码产物必须是 UTF-8 with BOM，否则 Windows PowerShell 5.1 会按 GBK 读 ps1，中文全乱
b64 = base64.b64encode(b"\xef\xbb\xbf" + ps.encode("utf-8")).decode("ascii")
chunks = [b64[i:i + 200] for i in range(0, len(b64), 200)]

head = r"""@echo off
chcp 936 >nul 2>&1
title Npcap Repair Tool
setlocal EnableExtensions

REM ==================================================================
REM Npcap 残留检测与修复（support 工具）
REM
REM ★本文件由 tools/build_npcap_repair_bat.py 生成：引擎源码是
REM   tools/npcap_repair_engine.ps1，改逻辑请改 ps1 后重跑生成器。
REM ★编码：GBK + CRLF（中文 Windows cmd 原生解析；禁止转存 UTF-8）。
REM
REM 用法：
REM   双击运行                      菜单（默认「只检测」，不改动任何东西）
REM   npcap_repair.bat /repair [安装包.exe]
REM                                 一键修复：清理阻塞安装的旧网络组件 → 拉起安装器
REM                                 → 验证能力（服务 + 物理网卡）。没有安装器会拒绝清理。
REM   npcap_repair.bat /check        只检测（把日志发回排查用）
REM   npcap_repair.bat /diag         收集诊断证据到桌面（发回排查用）
REM   npcap_repair.bat /fixacl       只修注册表权限（NetworkSetup2 + npcap 服务键）
REM   npcap_repair.bat /clean 安装包.exe
REM                                 彻底清理（专家）：健康机器拒绝；必须绑定安装器
REM   npcap_repair.bat /stitch       安装器失败但文件已在位时，手动补建 npcap 服务
REM
REM 检测范围：npcap、npcap_wifi、npcap_wfp、npf(WinPcap) 服务；
REM   npcap.sys / wpcap.dll / Packet.dll / Npcap 目录；驱动仓库 npcap 驱动包；
REM   Npcap/WinPcap 卸载项；旧版 netcfg 网络组件（INSECURE_NPCAP / nmap_npcap）；
REM   雷神加速器（自带魔改 npcap，服务名同为 npcap）。
REM 日志：%TEMP%\npcap_repair_log.txt
REM ==================================================================

set "MODE=check"
set "INSTALLER="
set "HAS_ARGS=0"
REM 必须在任何 shift 之前存自身路径：shift 会把参数 0 一并移走，
REM 之后用当前脚本路径（百分号 f0 形式）会变成第一个参数本身，提权就再也打不开自己。
set "SELF=%~f0"
:parse_args
if "%~1"=="" goto args_done
set "HAS_ARGS=1"
if /i "%~1"=="/check"  set "MODE=check"
if /i "%~1"=="/repair" set "MODE=repair"
if /i "%~1"=="/clean"  set "MODE=clean"
if /i "%~1"=="/fixacl" set "MODE=fixacl"
if /i "%~1"=="/diag"   set "MODE=diag"
if /i "%~1"=="/stitch" set "MODE=stitch"
if /i not "%~1"=="/check" if /i not "%~1"=="/repair" if /i not "%~1"=="/clean" if /i not "%~1"=="/fixacl" if /i not "%~1"=="/diag" if /i not "%~1"=="/stitch" set "INSTALLER=%~1"
shift
goto parse_args
:args_done

REM ---- 自动找安装器（与本工具同目录，或仓库内 assets\third_party）----
if "%INSTALLER%"=="" (
    if exist "%~dp0npcap-installer.exe" set "INSTALLER=%~dp0npcap-installer.exe"
    if exist "%~dp0assets\third_party\npcap-installer.exe" set "INSTALLER=%~dp0assets\third_party\npcap-installer.exe"
    if exist "%~dp0..\assets\third_party\npcap-installer.exe" set "INSTALLER=%~dp0..\assets\third_party\npcap-installer.exe"
)

REM ---- 双击菜单（带参数运行时不出现）----
if "%HAS_ARGS%"=="0" (
    echo.
    echo ================================================
    echo    Npcap 修复工具
    echo ================================================
    echo    1. 一键修复（推荐：装不上 Npcap / 装完抓不到包时用）
    echo    2. 只检测，不改动任何东西（默认）
    echo    3. 收集诊断报告（把桌面生成的 txt 发回）
    echo    4. 只修复注册表权限（网络配置被锁时用）
    echo    5. 彻底清理（专家：健康机器会拒绝，且必须提供安装器）
    echo.
    choice /C 12345 /N /M "请选择 1-5（直接关窗口=不执行）："
    REM 注意：if errorlevel N 的语义是 >=N，必须用 else if 串起来
    if errorlevel 5 (
        set "MODE=clean"
    ) else if errorlevel 4 (
        set "MODE=fixacl"
    ) else if errorlevel 3 (
        set "MODE=diag"
    ) else if errorlevel 2 (
        set "MODE=check"
    ) else (
        set "MODE=repair"
    )
    echo.
)

REM ---- 管理员自提升（只读检测/诊断不需要）----
REM ★坑（2026-10-30 实机：用户选 1 后窗口直接消失）：不能在括号块里 set 之后
REM   再用 %VAR% —— 块内变量在解析阶段就展开，此时还是空值，导致
REM   Start-Process -ArgumentList '' 报错、紧随的 exit /b 直接关窗。
REM   所以这里改成 goto 顺序结构，并给提权失败留可见提示 + pause。
if /i "%MODE%"=="check" goto skip_elevate
if /i "%MODE%"=="diag" goto skip_elevate
net session >nul 2>&1
if "%errorlevel%"=="0" goto skip_elevate
echo [提示] 需要管理员权限，正在请求提升...
set "ELEV_ARGS=/%MODE%"
if not "%INSTALLER%"=="" set ELEV_ARGS=/%MODE% "%INSTALLER%"
echo [提示] 如果屏幕出现 UAC 询问框，请点「是」；本窗口随后会关闭，新版窗口继续执行。
powershell -NoProfile -Command "Start-Process -FilePath '%SELF%' -ArgumentList '%ELEV_ARGS%' -Verb RunAs"
if errorlevel 1 (
    echo.
    echo [错误] 提权启动失败：通常是点了「否」，或系统策略禁止提权。
    echo        请改为：右键本文件 →「以管理员身份运行」。
    echo.
    pause
)
exit /b
:skip_elevate

set "PS1=%TEMP%\npcap_repair_engine.ps1"
set "B64=%TEMP%\npcap_repair_engine.b64"
if exist "%B64%" del /f /q "%B64%"
REM certutil -decode 不覆盖已存在文件（ERROR_FILE_EXISTS），必须先删旧引擎
if exist "%PS1%" del /f /q "%PS1%"
"""

tail = r"""
certutil -decode "%B64%" "%PS1%" >nul 2>&1
if not "%errorlevel%"=="0" (
    echo [错误] 内置引擎解码失败，请重新下载本工具。
    pause
    exit /b 1
)
if exist "%B64%" del /f /q "%B64%"

powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -Mode %MODE% -Installer "%INSTALLER%"
echo.
pause
exit /b 0
"""

lines = [head.rstrip("\n")]
for c in chunks:
    lines.append('>> "%B64%" echo ' + c)
lines.append(tail.rstrip("\n"))
bat_text = "\n".join(lines) + "\n"

BAT.write_bytes(bat_text.encode("gbk", errors="strict").replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
print(f"engine {len(ps)} chars, b64 {len(b64)} chars, {len(chunks)} lines -> {BAT.name}")
