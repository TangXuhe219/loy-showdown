# -*- coding: utf-8 -*-
"""Bwiki 补齐 head_big 缺失的 3 个首领形态高清头像（用户 2026-10-14 指路）。

下载 256 显示宽的 PNG 直链 → Pillow 转 webp → 落源资产目录 + web public 目录
（文件名对齐 normal 值的 headicon_256_ 前缀推导规则，重跑 sync_web_assets.py
后映射自动补入）。

SSRF 防护（Mimosa 约束）：协议白名单 https、域名白名单 patchwiki.biligame.com、
解析后 IP 校验阻断私网/环回/链路本地地址、禁重定向。"""
import io
import ipaddress
import os
import socket
import urllib.parse
import urllib.request
from PIL import Image

ALLOWED_HOSTS = {'patchwiki.biligame.com'}


def _assert_public_https(url: str) -> None:
    p = urllib.parse.urlparse(url)
    assert p.scheme == 'https', f'仅允许 https: {url}'
    assert p.hostname in ALLOWED_HOSTS, f'域名不在白名单: {p.hostname}'
    infos = socket.getaddrinfo(p.hostname, 443, proto=socket.IPPROTO_TCP)
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        assert not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved), f'解析到非公网地址: {ip}'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError(f'重定向被拒绝: {newurl}')


ROOT = r'D:\VScodeWorkspace\loy_showdown'
SRC_BIG = os.path.join(ROOT, 'assets', 'images', 'icons', 'pets', 'head_big')
DST_BIG = os.path.join(ROOT, 'desktop', 'web', 'packages', 'web-app', 'public', 'assets', 'images', 'icons', 'pets', 'head_big')

JOBS = [
    ('https://patchwiki.biligame.com/images/nrc/4/43/f3qsso92gj4gz74o87i6m97e8j6bxkk.png',
     'headicon_256_manyuetuo_f626.webp'),   # 满月砣·上弦的样子
    ('https://patchwiki.biligame.com/images/nrc/0/01/dmhzugvhocptf48w7q6w8ll8ix70skp.png',
     'headicon_256_manyuetuo_f627.webp'),   # 满月砣·下弦的样子
    ('https://patchwiki.biligame.com/images/nrc/b/b0/rvu2cj2j8gx6edmovf8gj9ap89ov224.png',
     'headicon_256_lieyankuangzhanshi.webp'),  # 烈焰狂战士（首领化）
]

os.makedirs(SRC_BIG, exist_ok=True)
os.makedirs(DST_BIG, exist_ok=True)
for url, name in JOBS:
    _assert_public_https(url)
    # 禁重定向（白名单域直链不应发生跳转）
    opener = urllib.request.build_opener(NoRedirect())
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    raw = opener.open(req, timeout=30).read()
    img = Image.open(io.BytesIO(raw)).convert('RGBA')
    for d in (SRC_BIG, DST_BIG):
        img.save(os.path.join(d, name), 'WEBP', quality=90)
    print(f'{name}  {img.size[0]}x{img.size[1]}')
print('done')
