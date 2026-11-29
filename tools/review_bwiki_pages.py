#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核 Bwiki 样本页面结构与解析器命中情况。"""
import os
import sqlite3
import sys
import time
import random

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bwiki_common import (
    create_session, fetch_page, parse_basic_info_from_html,
    parse_raw_template, find_pet_head_icon, convert_bwiki_hw_to_db,
    is_valid_hw, extract_hw_from_petdata
)

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       '.dev_data',
                       'loy_showdown.sqlite')

SAMPLE_NOS = (1, 4, 44, 118, 120, 381, 382, 383)


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cur.execute(
        'SELECT p.pokedex_no, p.pet_name, p.form_name, m.bwiki_link '
        'FROM pet_forms p '
        'LEFT JOIN pet_form_manual_overrides m ON p.form_uid=m.form_uid '
        'WHERE p.pokedex_no IN ({}) '
        'ORDER BY p.pokedex_no, p.form_name'.format(','.join('?' * len(SAMPLE_NOS))),
        SAMPLE_NOS
    )
    rows = cur.fetchall()
    conn.close()

    session = create_session()
    for r in rows:
        pno, pname, fname, link = r['pokedex_no'], r['pet_name'], r['form_name'], r['bwiki_link']
        print(f'\n=== NO.{pno} {pname} ({fname or "默认"}) ===')
        if not link:
            print('  [SKIP] 无 bwiki_link')
            continue
        html = fetch_page(session, link, logging.getLogger('review'), retry=2, cache=None)
        raw_text = fetch_page(session, link + '?action=raw', logging.getLogger('review'), retry=2, cache=None)
        if not html:
            print('  [FETCH FAILED]')
            continue

        if '此页面目前没有内容' in html or len(html) < 2000:
            print('  [EMPTY PAGE]')
            continue

        html_parsed = parse_basic_info_from_html(html, pname)
        raw_parsed = parse_raw_template(raw_text) if raw_text else {}

        hw = extract_hw_from_petdata(html_parsed)
        hw_db = convert_bwiki_hw_to_db(hw)
        print(f"  description: {(html_parsed.get('description') or '')[:60]}...")
        print(f"  primary_type(raw/html): {raw_parsed.get('primary_type')} / {html_parsed.get('primary_type')}")
        print(f"  secondary_type(raw/html): {raw_parsed.get('secondary_type')} / {html_parsed.get('secondary_type')}")
        print(f"  H/W html(m/kg): {hw}")
        print(f"  H/W db(cm/g): {hw_db} valid={is_valid_hw(hw_db)}")
        print(f"  stat_total={html_parsed.get('stat_total')} star={html_parsed.get('star_value')} price={html_parsed.get('review_price')}")
        print(f"  gender={html_parsed.get('gender_ratio')} egg={html_parsed.get('egg_group')}")
        print(f"  talents={len(html_parsed.get('talent_list') or '')} topics={len(html_parsed.get('topic_list') or '')}")
        print(f"  icon_url={find_pet_head_icon(html)}")
        print(f"  has_shiny={html_parsed.get('has_shiny')} evolution_text={html_parsed.get('first_stage_name')}")
        time.sleep(random.uniform(2, 4))


if __name__ == '__main__':
    import logging
    logging.basicConfig(level=logging.INFO)
    main()
