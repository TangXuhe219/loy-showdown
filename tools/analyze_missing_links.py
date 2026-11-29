#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分析缺失 bwiki_link 的形态，检测可从精灵筛选页补充的链接。"""
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bwiki_common import create_session, fetch_page, parse_pet_filter_page, PET_FILTER_URL

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       '.dev_data', 'loy_showdown.sqlite')


def _parse_filter_entry(pet):
    """复用 update_bwiki_data.py 中的 _parse_filter_entry 逻辑（简化版）。"""
    from urllib.parse import quote
    pno = pet.get('pokedex_no')
    pname = pet.get('pet_name')
    if not pno or not pname:
        return None
    page_name = pet.get('page_name') or pname
    bwiki_link = f'https://wiki.biligame.com/rocom/{quote(page_name, safe="")}'
    return (pno, pname), {
        'pokedex_no': pno,
        'pet_name': pname,
        'bwiki_link': bwiki_link,
        'page_name': page_name,
    }


def main():
    import logging
    logging.basicConfig(level=logging.INFO)
    logger = logging.getLogger('analyze_links')

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 读取 DB 中缺失 bwiki_link 的形态
    cur.execute(
        'SELECT p.pokedex_no, p.pet_name, p.form_name, p.form_uid '
        'FROM pet_forms p '
        'LEFT JOIN pet_form_manual_overrides m ON p.form_uid=m.form_uid '
        'WHERE m.bwiki_link IS NULL OR m.bwiki_link = "" '
        'ORDER BY p.pokedex_no, p.form_name'
    )
    missing_rows = cur.fetchall()
    print(f'缺失 bwiki_link 的形态数: {len(missing_rows)}')

    # 抓取筛选页
    session = create_session()
    html = fetch_page(session, PET_FILTER_URL, logger, retry=2, cache=None)
    if not html:
        print('无法抓取筛选页')
        return
    pets = parse_pet_filter_page(html)
    print(f'筛选页解析到条目数: {len(pets)}')

    # 建立筛选页索引：按 (pokedex_no, pet_name) 索引
    filter_index = {}
    for pet in pets:
        result = _parse_filter_entry(pet)
        if result:
            key, entry = result
            filter_index[key] = entry

    # 匹配
    fillable = []
    not_fillable = []
    for r in missing_rows:
        key = (r['pokedex_no'], r['pet_name'])
        entry = filter_index.get(key)
        if entry:
            fillable.append({
                'pokedex_no': r['pokedex_no'],
                'pet_name': r['pet_name'],
                'form_name': r['form_name'],
                'form_uid': r['form_uid'],
                'bwiki_link': entry['bwiki_link'],
                'page_name': entry['page_name'],
            })
        else:
            not_fillable.append({
                'pokedex_no': r['pokedex_no'],
                'pet_name': r['pet_name'],
                'form_name': r['form_name'],
                'form_uid': r['form_uid'],
            })

    print(f'\n可从筛选页补充: {len(fillable)}')
    print(f'无法补充: {len(not_fillable)}')

    print('\n--- 可补充清单（前 20） ---')
    for item in fillable[:20]:
        print(item)

    print('\n--- 无法补充清单 ---')
    for item in not_fillable[:50]:
        print(item)

    conn.close()


if __name__ == '__main__':
    main()
