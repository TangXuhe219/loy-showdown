# -*- coding: utf-8 -*-
"""临时：通过 adb exec-out 二进制安全拉取 uiautomator dump 并解析可点击节点。
解决 PowerShell 重定向把 XML 写成 UTF-16 导致 python 解析失败的问题。"""
import re, subprocess, sys

def sh(*args):
    r = subprocess.run(args, capture_output=True)
    if r.returncode != 0:
        print('ERR:', r.stderr.decode('utf-8', errors='replace'))
        return ''
    return r.stdout.decode('utf-8', errors='replace')

# 先 dump 到设备（无 shell 重定向问题）
sh('adb', '-s', 'd0e9e790', 'shell', 'uiautomator', 'dump', '/sdcard/uss_py.xml')
# 二进制安全 cat 拉取
r = subprocess.run(['adb', '-s', 'd0e9e790', 'exec-out', 'cat', '/sdcard/uss_py.xml'], capture_output=True)
s = r.stdout.decode('utf-8', errors='replace')

out = []
for m in re.finditer(r'<node[^>]*/?>', s):
    n = m.group(0)
    bounds = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n)
    if not bounds:
        continue
    x1, y1, x2, y2 = map(int, bounds.groups())
    if x2 - x1 <= 0 or y2 - y1 <= 0:
        continue
    text = re.search(r'text="([^"]*)"', n)
    desc = re.search(r'content-desc="([^"]*)"', n)
    clickable = bool(re.search(r'clickable="true"', n))
    label = (text.group(1) if text and text.group(1) else '') or (desc.group(1) if desc and desc.group(1) else '')
    flag = 'CLICK' if clickable else '    '
    if flag == 'CLICK' or label:
        out.append('%s [%s,%s][%s,%s] %s' % (flag, x1, y1, x2, y2, label[:32]))

with open(r'd:\VScodeWorkspace\loy_showdown\reports\uss_py_nodes.txt', 'w', encoding='utf-8') as f:
    f.write('\n'.join(out))
print('nodes:', len(out))
for line in out:
    print(line)
