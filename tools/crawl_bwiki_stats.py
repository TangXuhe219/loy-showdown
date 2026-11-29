"""Bwiki 种族值爬取脚本：爬取缺失种族值的精灵页面。

目标：94 个有 Bwiki 链接但种族值全 0 的精灵
策略：
1. 从数据库读取需爬取的精灵列表（有 bwiki_link 且种族值全 0）
2. 复用 bwiki_common.py 的 fetch_page + parse_basic_info_from_html
3. 只提取种族值（hp/attack/magic_attack/defense/magic_defense/speed）
4. 单事务写入数据库

设计原则：
- 复用现有 bwiki_common.py 模块（网络请求/HTML解析/反爬策略）
- 请求间隔 2-4 秒随机抖动，567/5xx 自动重试
- 单事务执行，异常自动回滚
- 红线字段不修改
"""
import json
import logging
import os
import sqlite3
import sys
import time

# 添加 tools 目录到 path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bwiki_common import (
    setup_logging,
    create_session,
    fetch_page,
    parse_basic_info_from_html,
    STAT_CN_TO_KEY,
)

DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

logger = setup_logging(verbose=False, logger_name='crawl_bwiki_stats')


def main():
    start_time = time.time()
    logger.info('=' * 60)
    logger.info('Bwiki 种族值爬取脚本')
    logger.info('=' * 60)

    # ── 1. 从数据库读取需爬取的精灵 ──
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    cur.execute('''
        SELECT pf.form_uid, pf.pokedex_no, pf.pet_name, pf.form_name, 
               pf.form_type, pmo.bwiki_link
        FROM pet_forms pf
        LEFT JOIN pet_form_manual_overrides pmo ON pf.form_uid = pmo.form_uid
        WHERE pf.hp = 0 AND pf.attack = 0 AND pf.magic_attack = 0 
           AND pf.defense = 0 AND pf.magic_defense = 0 AND pf.speed = 0
           AND pmo.bwiki_link IS NOT NULL AND pmo.bwiki_link != ''
        ORDER BY pf.pokedex_no
    ''')
    to_crawl = cur.fetchall()
    logger.info('需爬取的精灵数: %d', len(to_crawl))

    if not to_crawl:
        logger.info('无需爬取，退出')
        conn.close()
        return

    # ── 2. 创建 session 并爬取 ──
    session = create_session()
    results = []  # [(form_uid, stats_dict), ...]
    errors = []

    for i, (form_uid, pokedex_no, pet_name, form_name, form_type, bwiki_link) in enumerate(to_crawl):
        logger.info('[%d/%d] #%d %s (form=%s) - %s',
                    i + 1, len(to_crawl), pokedex_no, pet_name,
                    form_name or 'default', bwiki_link)

        try:
            html = fetch_page(session, bwiki_link, logger, cache=None)
            if not html:
                errors.append((form_uid, pet_name, '页面抓取失败'))
                continue

            # 解析基础信息
            parsed = parse_basic_info_from_html(html, pet_name)

            hp = parsed.get('生命', 0)
            atk = parsed.get('物攻', 0)
            mag = parsed.get('魔攻', 0)
            def_ = parsed.get('物防', 0)
            magdef = parsed.get('魔防', 0)
            spd = parsed.get('速度', 0)

            if hp == 0 and atk == 0 and mag == 0:
                errors.append((form_uid, pet_name, '种族值解析全 0'))
                logger.warning('  种族值解析全 0，可能页面结构异常')
                continue

            stats = {
                'hp': hp, 'attack': atk, 'magic_attack': mag,
                'defense': def_, 'magic_defense': magdef, 'speed': spd,
            }
            results.append((form_uid, stats))
            logger.info('  种族值: %d/%d/%d/%d/%d/%d (total=%d)',
                        hp, atk, mag, def_, magdef, spd,
                        hp + atk + mag + def_ + magdef + spd)

        except Exception as e:
            errors.append((form_uid, pet_name, str(e)))
            logger.error('  抓取异常: %s', e)

    # ── 3. 写入数据库 ──
    logger.info('=' * 40)
    logger.info('写入数据库')
    logger.info('成功抓取: %d, 失败: %d', len(results), len(errors))

    try:
        conn.execute('BEGIN')
        for form_uid, stats in results:
            total = (stats['hp'] + stats['attack'] + stats['magic_attack'] +
                     stats['defense'] + stats['magic_defense'] + stats['speed'])
            cur.execute('''
                UPDATE pet_forms 
                SET hp = ?, attack = ?, magic_attack = ?, 
                    defense = ?, magic_defense = ?, speed = ?,
                    stat_total = ?
                WHERE form_uid = ?
            ''', (stats['hp'], stats['attack'], stats['magic_attack'],
                  stats['defense'], stats['magic_defense'], stats['speed'],
                  total, form_uid))
        conn.commit()
        logger.info('已提交事务，更新 %d 条', len(results))
    except Exception as e:
        conn.rollback()
        logger.error('写入失败，已回滚: %s', e)
        raise
    finally:
        conn.close()

    # 输出错误汇总
    if errors:
        logger.info('=' * 40)
        logger.info('错误汇总 (%d 个):', len(errors))
        for form_uid, pet_name, err in errors[:20]:
            logger.info('  %s: %s', pet_name, err)

    elapsed = time.time() - start_time
    logger.info('=' * 60)
    logger.info('完成，总耗时: %.1f 秒 (%.1f 分钟)', elapsed, elapsed / 60)
    logger.info('=' * 60)


if __name__ == '__main__':
    main()
