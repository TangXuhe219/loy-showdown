#!/usr/bin/env python3
"""洛奕盒子便携包组装（ADR-426 D）。

把 loy-box.exe + Npcap 安装器 + 启动脚本 + 使用说明打成一个文件夹，
数据目录固定在包内 data/（不写 %APPDATA%，便于整包拷走/卸载）。

用法：
    python tools/box/package_portable.py --exe core/target/release/loy-box.exe
    python tools/box/package_portable.py --exe ... --out dist/loy_box --npcap assets/third_party/npcap-installer.exe
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

README = """洛奕盒子（便携版）
==================

这是什么
--------
独立运行的采集盒子：抓游戏客户端的 TCP 流量，解析成账号精灵盒子数据，
在局域网里用浏览器查看。与主应用 loy_showdown 完全隔离（独立进程/独立数据目录/独立端口）。

第一次使用（约 3 步）
---------------------
1. 右键「启动盒子.bat」→ 以管理员身份运行（Npcap 采集需要管理员权限）。
   若提示缺少 Npcap：双击包内 npcap-*.exe 安装，勾选 "WinPcap API-compatible Mode"。
2. 浏览器会自动打开 http://127.0.0.1:49777/ ；第一次要配对：
   - 页面点「请求配对」
   - 看盒子窗口里打印的 6 位确认码，填到页面
   - 确认后这台设备就记住了
3. 页面「采集」里选网卡 → 开始采集 → 再从游戏登录界面进入游戏。

让手机/别的电脑也能看
----------------------
- 盒子默认允许局域网访问（data/loy-box.json 的 allow_lan=true），不需要开热点；
- 手机/平板和这台电脑连同一个 Wi-Fi，浏览器打开 http://这台电脑的局域网IP:49777/ ；
- 同一个网络下的设备可以同时看（各自配对一次即可）。

第二屏 · 对战面板（推荐用法）
------------------------------
1. 手机装好 App，进入「设置 → 助手与权限 → 第二屏（盒子）」；
2. 填电脑地址（如 192.168.0.104:49777）→「请求配对」→ 把盒子窗口显示的 6 位确认码填进去 →「确认」；
3. 打开开关并保存；
4. 电脑浏览器打开 http://127.0.0.1:49777/battle （或在盒子页点「第二屏」），
   打对战时这里会实时显示回合、双方、伤害预估、性格/配置、速度线、军师与缺口。

盒子中继模式 · 抓同 Wi-Fi 手机的数据（ADR-587）
------------------------------------------------
前提：手机和这台电脑连同一个路由器 Wi-Fi（**不开热点**）；电脑不用接有线。
1. 页面「盒子中继模式」卡：选网卡（一般是 Wi-Fi 那张）→ 从「局域网设备」候选里选手机 IP
   （或手填，手机 IP 在手机的 Wi-Fi 详情里能看到）；
2. 点「布防」→ 在弹出的管理员授权窗口选「是」（只授权这一次）；
3. **先布防再进游戏**（登录密钥只在游戏连接建立时出现；游戏已经在线就重登一次）；
4. 手机正常打一局，盒子页会出现这个账号的会话与精灵盒子数据；
5. 用完点「撤防」，手机网络立即恢复；电脑死机/关机也会自动恢复，不留断网。

注意：部分路由器开了 ARP 防护 / IP-MAC 绑定会拦截转发——页面会明确提示
（relay_gateway_blocking），这类环境用不了本模式，改用「热点采集」或接有线 / 软路由。

数据与隐私
----------
- 数据只在本目录 data/ 下，不向任何服务器上传；
- 盒子本身没有账号体系；要同步到云端必须在主应用/Web 里显式点「上传」。

常见问题
--------
- 页面打不开：确认盒子窗口还在；端口被占用会在窗口里提示。
- 选了网卡但 box_frames 一直是 0：多为没以管理员运行，或热点/网卡选错。
- 盒子关掉不影响游戏；它只是旁路采集，不改包、不注入。
"""

BAT = """@echo off
chcp 65001 >nul
setlocal
set "LOY_BOX_DATA_DIR=%~dp0data"
if not exist "%~dp0data" mkdir "%~dp0data"
"%~dp0loy-box.exe" %*
if errorlevel 1 pause
endlocal
"""


def main() -> int:
    parser = argparse.ArgumentParser(description="组装洛奕盒子便携包")
    parser.add_argument("--exe", required=True, help="loy-box.exe 路径")
    parser.add_argument("--out", default="dist/loy_box", help="输出目录")
    parser.add_argument("--npcap", default="assets/third_party/npcap-installer.exe", help="Npcap 安装器路径（可缺省）")
    args = parser.parse_args()

    exe = Path(args.exe)
    if not exe.is_file():
        print(f"[box] 找不到 exe：{exe}", file=sys.stderr)
        return 2
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    shutil.copy2(exe, out / "loy-box.exe")
    written = ["loy-box.exe"]

    npcap = Path(args.npcap)
    if npcap.is_file():
        shutil.copy2(npcap, out / npcap.name)
        written.append(npcap.name)
    else:
        print(f"[box] 未找到 Npcap 安装器（{npcap}）：包里不含它，用户需自行安装")

    # 随包默认允许局域网（第二屏的用法：手机推、别的设备浏览器看）；配对仍然是门槛。
    data_dir = out / "data"
    data_dir.mkdir(exist_ok=True)
    config = (
        '{\n'
        '  "version": 1,\n'
        '  "port": 49777,\n'
        '  "bind": "127.0.0.1",\n'
        '  "allow_lan": true,\n'
        '  "open_browser": true,\n'
        '  "capture_iface": null\n'
        '}\n'
    )
    (data_dir / "loy-box.json").write_text(config, encoding="utf-8")
    written.append("data/loy-box.json（allow_lan=true）")

    (out / "启动盒子.bat").write_text(BAT, encoding="utf-8")
    (out / "README.txt").write_text(README, encoding="utf-8")
    written += ["启动盒子.bat", "README.txt"]

    print(f"[box] 已生成：{out.resolve()}")
    for name in written:
        print(f"  - {name}")
    print("[box] 用法：右键「启动盒子.bat」→ 以管理员身份运行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())