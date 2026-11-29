"""处理 24 个无 Bwiki 链接的首领形态精灵：从基础形态继承种族值。

这些精灵都是 form_name='首领形态' 的 leader 变体，
在 pak-public-kit 中是 4xxx 占位符（种族值全 0）。
首领化不改变种族值，应使用基础形态（default 形态）的种族值。

策略：
1. 找出种族值全 0 且 form_name='首领形态' 的精灵
2. 通过 (pokedex_no, pet_name) 找到同精灵的 default 形态
3. 从 default 形态继承种族值
"""
import os
import sqlite3
import logging

DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
)
log = logging.getLogger(__name__)


def main():
    log.info('=' * 60)
    log.info('首领形态种族值继承（从基础形态）')
    log.info('=' * 60)

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 找出种族值全 0 的首领形态
    cur.execute('''
        SELECT form_uid, pokedex_no, pet_name, form_name, form_type
        FROM pet_forms 
        WHERE hp = 0 AND attack = 0 AND magic_attack = 0 
           AND defense = 0 AND magic_defense = 0 AND speed = 0
        ORDER BY pokedex_no
    ''')
    zero_stats = cur.fetchall()
    log.info('种族值全 0 的精灵: %d', len(zero_stats))

    updated = 0
    not_found = 0

    try:
        conn.execute('BEGIN')

        for form_uid, pokedex_no, pet_name, form_name, form_type in zero_stats:
            # 策略 1：通过 (pokedex_no, pet_name) 找同精灵的 default 形态
            # default 形态的 form_name 为空或 'default'
            cur.execute('''
                SELECT hp, attack, magic_attack, defense, magic_defense, speed
                FROM pet_forms 
                WHERE pokedex_no = ? AND pet_name = ? 
                  AND (form_name = '' OR form_name = 'default' OR form_name IS NULL)
                  AND (hp > 0 OR attack > 0 OR magic_attack > 0)
                LIMIT 1
            ''', (pokedex_no, pet_name))
            row = cur.fetchone()

            if not row:
                # 策略 2：通过 evolves_from_uid 找基础形态
                cur.execute('''
                    SELECT hp, attack, magic_attack, defense, magic_defense, speed
                    FROM pet_forms 
                    WHERE form_uid = (
                        SELECT evolves_from_uid FROM pet_forms WHERE form_uid = ?
                    )
                      AND (hp > 0 OR attack > 0 OR magic_attack > 0)
                ''', (form_uid,))
                row = cur.fetchone()

            if not row:
                # 策略 3：找同 pokedex_no 下任何有种族值的形态
                cur.execute('''
                    SELECT hp, attack, magic_attack, defense, magic_defense, speed
                    FROM pet_forms 
                    WHERE pokedex_no = ? 
                      AND (hp > 0 OR attack > 0 OR magic_attack > 0)
                    LIMIT 1
                ''', (pokedex_no,))
                row = cur.fetchone()

            if row:
                hp, atk, mag, def_, magdef, spd = row
                total = hp + atk + mag + def_ + magdef + spd
                cur.execute('''
                    UPDATE pet_forms 
                    SET hp = ?, attack = ?, magic_attack = ?, 
                        defense = ?, magic_defense = ?, speed = ?,
                        stat_total = ?
                    WHERE form_uid = ?
                ''', (hp, atk, mag, def_, magdef, spd, total, form_uid))
                updated += 1
                log.info('  #%d %s (form=%s): 继承种族值 %d/%d/%d/%d/%d/%d (total=%d)',
                         pokedex_no, pet_name, form_name or 'default',
                         hp, atk, mag, def_, magdef, spd, total)
            else:
                not_found += 1
                log.warning('  #%d %s (form=%s): 未找到可继承的基础形态',
                            pokedex_no, pet_name, form_name or 'default')

        conn.commit()
        log.info('更新: %d, 未找到: %d', updated, not_found)

    except Exception as e:
        conn.rollback()
        log.error('失败，已回滚: %s', e)
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()
