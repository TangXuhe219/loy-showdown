# -*- coding: utf-8 -*-
"""经典 pcap 的小工具（尾修复 / 客户端 IP 推断）——`m1_verify_game.py` 的支撑模块。

拆分理由（L2-008 行数预算 + 职责单一）：本模块只做「在原始 pcap 字节层面取事实」，
不含任何判定与报告逻辑（那些在清点脚本里）。

两条口径（皆实测，禁猜，L1-019）
------------------------------
- **尾修复**：采集流程为尽快收工会强停流量采集进程，Windows 上缓冲的尾部可能只写了一半 ⇒
  `--replay` 直接拒收整份文件（实测报「pcap 文件在第 380314 包处截断（数据不足 1322 字节）」）。
  修复只裁掉**不完整的那一条**，完整包一个不丢；无法识别为经典 pcap ⇒ 返回 None 不猜。
- **客户端 IP**：`--replay` 在「pcap 内无 0x1002（长连接场景：该局期间客户端没重连）」时
  必须显式给 `--local-ip`（工具不猜方向）。判定规则 = **与战斗服端口 8195 成对的私网端点是客户端**
  ——沿用 Stage C 那轮纠正过的口径（「小端口=server」启发式失效，RFC1918 私网端点才是客户端）。
"""

from __future__ import annotations

import struct
from pathlib import Path

#: 经典 pcap 魔数（大小端两种）
PCAP_MAGICS = (bytes.fromhex("d4c3b2a1"), bytes.fromhex("a1b2c3d4"))
#: 战斗服端口（实测归纳，见 M1 清单）
BATTLE_PORT = 8195


def repair_pcap_tail(path: Path) -> tuple[int, int] | None:
    """裁掉末尾半条记录；返回 (完整包数, 裁掉字节数)。无需修返回 (n, 0)；非经典 pcap 返回 None。"""
    raw = path.read_bytes()
    if raw[:4] not in PCAP_MAGICS:
        return None
    off, n = 24, 0
    while off + 16 <= len(raw):
        incl = int.from_bytes(raw[off + 8:off + 12], "little")
        if off + 16 + incl > len(raw):
            break
        off += 16 + incl
        n += 1
    if off < len(raw):
        path.write_bytes(raw[:off])
        return n, len(raw) - off
    return n, 0


def _is_private(ip: str) -> bool:
    a, b = (int(x) for x in ip.split(".")[:2])
    return a == 10 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168)


def client_ip_from_pcap(path: Path, max_packets: int = 400_000) -> str | None:
    """从 pcap 推断客户端 IP：与端口 8195 成对的**私网**端点；找不到返回 None。"""
    try:
        raw = path.read_bytes()
    except Exception:
        return None
    if raw[:4] not in PCAP_MAGICS:
        return None
    off, seen = 24, 0
    while off + 16 <= len(raw) and seen < max_packets:
        incl = int.from_bytes(raw[off + 8:off + 12], "little")
        pkt = raw[off + 16: off + 16 + incl]
        off += 16 + incl
        seen += 1
        if len(pkt) < 34 or int.from_bytes(pkt[12:14], "big") != 0x0800:
            continue                      # 非 IPv4（以太网头之后）
        ihl = (pkt[14] & 0x0F) * 4
        if pkt[23] != 6 or len(pkt) < 14 + ihl + 4:
            continue                      # 非 TCP / 头被截
        src = ".".join(str(b) for b in pkt[26:30])
        dst = ".".join(str(b) for b in pkt[30:34])
        tcp = 14 + ihl
        sport = int.from_bytes(pkt[tcp:tcp + 2], "big")
        dport = int.from_bytes(pkt[tcp + 2:tcp + 4], "big")
        if BATTLE_PORT in (sport, dport):
            peer = dst if sport == BATTLE_PORT else src
            if _is_private(peer):
                return peer
    return None
