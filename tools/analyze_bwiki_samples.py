#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Bwiki 样本页面解析分析工具。

抓取指定 pokedex_no 范围的精灵页面，输出属性提取相关 HTML 片段与解析结果，
用于诊断 parse_basic_info_from_html 为何对某些页面失效。
"""
import os
import sqlite3
import sys
import time
import random
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bwiki_common import (
    create_session, fetch_page, parse_basic_info_from_html,
    parse_raw_template, TYPE_CN_TO_EN
)

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       '.dev_data',
                       'loy_showdown.sqlite')

# 代表性样本：覆盖空属性集中的不同页面类型
SAMPLE_NOS = (348, 350, 360, 361, 381, 382, 383, 390, 396)


def _find_attr_panel_titles(soup):
    """查找所有 .sprite-panel-title 及其文本。"""
    return [(div.get_text(strip=True), div) for div in soup.find_all('div', class_='sprite-panel-title')]


def _extract_attr_imgs(div):
    """从指定 div 中提取属性图标 alt 文本。"""
    import re
    imgs = div.find_all('img', alt=re.compile(r'属性'))
    result = []
    for img in imgs:
        alt = img.get('alt', '')
        m = re.search(r'属性\s+(\S+?)\.png', alt)
        if m:
            result.append((alt, m.group(1).strip()))
    return result


def main():
    import logging
    logging.basicConfig(level=logging.INFO)
    logger = logging.getLogger('analyze_samples')

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cur.execute(
        'SELECT p.pokedex_no, p.pet_name, p.form_name, p.primary_type, p.secondary_type, '
        'm.bwiki_link '
        'FROM pet_forms p '
        'LEFT JOIN pet_form_manual_overrides m ON p.form_uid=m.form_uid '
        'WHERE p.pokedex_no IN ({}) '
        'ORDER BY p.pokedex_no, p.form_name'.format(','.join('?' * len(SAMPLE_NOS))),
        SAMPLE_NOS
    )
    rows = cur.fetchall()
    conn.close()

    session = create_session()
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    report_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'reports')
    os.makedirs(report_dir, exist_ok=True)
    report_path = os.path.join(report_dir, f'bwiki_html_samples_{timestamp}.md')

    lines = ['# Bwiki 样本页面解析分析报告\n']
    lines.append(f'- 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f'- 样本编号: {SAMPLE_NOS}\n')

    for r in rows:
        pno, pname, fname = r['pokedex_no'], r['pet_name'], r['form_name']
        link = r['bwiki_link']
        lines.append(f'## NO.{pno} {pname} ({fname or "默认"})')
        lines.append(f'- DB primary_type: `{r["primary_type"]}`')
        lines.append(f'- DB secondary_type: `{r["secondary_type"]}`')
        lines.append(f'- bwiki_link: {link or "**缺失**"}')

        if not link:
            lines.append('- 结果: **无链接，跳过**\n')
            continue

        html = fetch_page(session, link, logger, retry=2, cache=None)
        raw_text = fetch_page(session, link + '?action=raw', logger, retry=2, cache=None)
        if not html:
            lines.append('- 结果: **页面抓取失败**\n')
            continue

        if '此页面目前没有内容' in html or len(html) < 2000:
            lines.append('- 结果: **空白页**\n')
            continue

        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html, 'html.parser')

        # 1. 所有 sprite-panel-title
        lines.append('### .sprite-panel-title 列表')
        for title, div in _find_attr_panel_titles(soup):
            attr_imgs = _extract_attr_imgs(div)
            attr_str = ', '.join(f'{cn}({alt})' for alt, cn in attr_imgs) if attr_imgs else '无属性图标'
            lines.append(f'- `{title}` → {attr_str}')
        lines.append('')

        # 2. 手机端属性
        phone_type = soup.find('div', class_='sprite-phone-type')
        lines.append('### sprite-phone-type')
        if phone_type:
            attr_imgs = _extract_attr_imgs(phone_type)
            lines.append(f'- 存在，属性: ' + ', '.join(f'{cn}({alt})' for alt, cn in attr_imgs))
        else:
            lines.append('- 不存在')
        lines.append('')

        # 3. 页面中所有属性图标（去重）
        import re
        all_attr_imgs = []
        for img in soup.find_all('img', alt=re.compile(r'属性')):
            alt = img.get('alt', '')
            m = re.search(r'属性\s+(\S+?)\.png', alt)
            if m:
                cn = m.group(1).strip()
                if cn in TYPE_CN_TO_EN and cn not in [x[1] for x in all_attr_imgs]:
                    all_attr_imgs.append((alt, cn))
        lines.append('### 页面中所有唯一属性图标')
        lines.append(', '.join(f'{cn}({alt})' for alt, cn in all_attr_imgs) or '无')
        lines.append('')

        # 4. 当前解析器结果
        html_parsed = parse_basic_info_from_html(html, pname)
        raw_parsed = parse_raw_template(raw_text) if raw_text else {}
        lines.append('### 解析器结果')
        lines.append(f'- HTML primary_type: `{html_parsed.get("primary_type")}`')
        lines.append(f'- HTML secondary_type: `{html_parsed.get("secondary_type")}`')
        lines.append(f'- raw primary_type: `{raw_parsed.get("primary_type")}`')
        lines.append(f'- raw secondary_type: `{raw_parsed.get("secondary_type")}`')
        lines.append('')

        # 5. 原始 HTML 属性片段（用于人工复核）
        attr_panel = None
        for title, div in _find_attr_panel_titles(soup):
            if '属性克制' in title:
                attr_panel = div
                break
        if attr_panel:
            lines.append('### 属性克制面板原始片段')
            lines.append('```html')
            lines.append(attr_panel.prettify()[:2000])
            lines.append('```')
        lines.append('')

        time.sleep(random.uniform(2, 4))

    with open(report_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    logger.info(f'报告已保存: {report_path}')


if __name__ == '__main__':
    main()
