"""
综合修复进化链字段（evolves_from_id + evolution_stage）。

修复规则（用户确认 2026-07-16）：
1. default/variant 的 evolves_from_id：
   - 根节点（同 family 内 pno 最小）：from_id = NULL
   - 非根节点：from_id 指向同 family 内前一阶形态（pno < 当前 pno 的最大 pno）
   - 优先 form_name 匹配，其次 form_type='default'，最后 id 最小
   - 验证现有 from_id 是否正确（指向同 family 的形态，且 pno < 当前 pno）

2. default/variant 的 evolution_stage：
   - 根节点：stage = 1
   - 非根节点：stage = parent stage + 1（根据 evolves_from_id 链递归）

3. leader 的 evolves_from_id（用户补充规则 2026-07-16）：
   - from_id 指向同 pokedex_no 的最高级 default/variant 形态
   - 多形态首领参照 form_name 匹配
   - 如果同 pno 没有 default/variant，from_id = NULL

4. leader 的 evolution_stage：
   - stage = max(同 family 的 default/variant stage) + 1（首领化算一个进化阶级）

5. 红线字段保护：不修改 pokedex_no / pet_name / form_name

6. 事务安全：单事务执行，异常 ROLLBACK，备份

用法：
  python fix_evo_chain_comprehensive.py --dry-run   # 预览
  python fix_evo_chain_comprehensive.py              # 执行
"""

import sqlite3
import os
import sys
import shutil
import argparse
from datetime import datetime
from collections import defaultdict

DB = r'D:\VScodeWorkspace\loy_showdown\loy_showdown.sqlite'


def load_forms(conn):
    """读取所有启用的形态，返回 {id: form_dict}。"""
    cur = conn.cursor()
    cur.execute('''
        SELECT id, pokedex_no, pet_name, form_name, form_type,
               family_id, evolution_stage, evolves_from_id
        FROM pet_forms
        WHERE is_used = 1
        ORDER BY pokedex_no, id
    ''')
    forms = {}
    for row in cur.fetchall():
        forms[row[0]] = {
            'id': row[0],
            'pokedex_no': row[1],
            'pet_name': row[2],
            'form_name': row[3],
            'form_type': row[4],
            'family_id': row[5],
            'evolution_stage': row[6],
            'evolves_from_id': row[7],
            'new_evolution_stage': row[6],      # 修复后的 stage
            'new_evolves_from_id': row[7],      # 修复后的 from_id
        }
    return forms


def find_prev_pno(family_forms, current_pno):
    """找同 family 内 pno < current_pno 的最大 pno（前一阶）。"""
    prev_pnos = [f['pokedex_no'] for f in family_forms
                 if f['pokedex_no'] < current_pno]
    return max(prev_pnos) if prev_pnos else None


def find_matching_form_id(prev_forms, form_name, form_type):
    """在前一阶形态集合中找匹配的 from_id。
    优先级：
    1. form_name 完全匹配
    2. form_type='default'（适用于 form_name=NULL 的形态）
    3. id 最小
    """
    if not prev_forms:
        return None
    # 优先 form_name 匹配
    if form_name:
        for f in prev_forms:
            if f['form_name'] == form_name:
                return f['id']
    # 其次 form_type='default'
    for f in prev_forms:
        if f['form_type'] == 'default':
            return f['id']
    # 最后 id 最小
    return min(prev_forms, key=lambda x: x['id'])['id']


def validate_from_id(forms, form, family_forms):
    """验证现有 from_id 是否正确（基本验证，不强制要求"前一阶"）。
    规则：
    1. from_id = NULL：可能是根节点，正确
    2. from_id != NULL：
       a. 必须指向同 family 的形态
       b. 不能指向 leader
       c. from_id.pno 必须 <= 当前 pno（不能大于）
       d. 如果 from_id.pno == 当前 pno：必须是 default（variant → default 的情况）
    注意：不检查 from_id.pno 是否等于 find_prev_pno，因为 pno 递增不等于进化递进
    （如棋契陛下家族：棋齐垒 pno=190 从棋棋 pno=188 进化，而不是从棋骑士 pno=189 进化）
    """
    from_id = form['new_evolves_from_id']
    if from_id is None:
        return True  # NULL 可能是根节点
    if from_id not in forms:
        return False
    from_form = forms[from_id]
    if from_form['family_id'] != form['family_id']:
        return False
    if from_form['form_type'] == 'leader':
        return False
    if from_form['pokedex_no'] > form['pokedex_no']:
        return False  # from_id.pno > 当前 pno，错误
    if from_form['pokedex_no'] == form['pokedex_no']:
        # 同 pno，必须是 default（variant → default）
        return from_form['form_type'] == 'default'
    # from_id.pno < 当前 pno：合理（不强制要求是"前一阶"）
    return True


def fix_default_variant_from_id(forms):
    """修复 default/variant 的 evolves_from_id。返回变更列表。"""
    changes = []
    # 按 family_id 分组（只含 default/variant）
    families = defaultdict(list)
    for f in forms.values():
        if f['form_type'] != 'leader':
            families[f['family_id']].append(f)

    for family_id, family_forms in families.items():
        # 按 pno, id 排序
        family_forms.sort(key=lambda x: (x['pokedex_no'], x['id']))
        # 根节点 pno（同 family 内最小 pno）
        root_pno = family_forms[0]['pokedex_no']

        for form in family_forms:
            # 严格验证现有 from_id
            if validate_from_id(forms, form, family_forms):
                continue  # 现有 from_id 正确，保持不变

            # 现有 from_id 错误或 NULL，重新推导
            if form['pokedex_no'] == root_pno:
                # 根节点 pno：default 的 from_id=NULL；variant 可指向同 pno 的 default 或 NULL
                if form['form_type'] == 'default':
                    new_from_id = None
                    reason = f'根节点 default(pno={root_pno}) from_id 应为 NULL'
                else:
                    # variant：找同 pno 的 default
                    same_pno_default = [f for f in family_forms
                                        if f['pokedex_no'] == form['pokedex_no']
                                        and f['form_type'] == 'default']
                    if same_pno_default:
                        new_from_id = same_pno_default[0]['id']
                        reason = f'根节点 variant(pno={root_pno}) 指向同 pno default'
                    else:
                        new_from_id = None
                        reason = f'根节点 variant(pno={root_pno}) 无同 pno default，from_id=NULL'
            else:
                # 非根节点：找前一阶形态
                prev_pno = find_prev_pno(family_forms, form['pokedex_no'])
                if prev_pno is None:
                    continue
                prev_forms = [f for f in family_forms if f['pokedex_no'] == prev_pno]
                new_from_id = find_matching_form_id(prev_forms, form['form_name'], form['form_type'])
                if new_from_id is None:
                    continue
                reason = f'非根节点(pno={form["pokedex_no"]}) 前一阶 pno={prev_pno}'

            old_val = form['new_evolves_from_id']
            if old_val != new_from_id:
                changes.append({
                    'id': form['id'],
                    'field': 'evolves_from_id',
                    'old': old_val,
                    'new': new_from_id,
                    'reason': reason,
                })
                form['new_evolves_from_id'] = new_from_id

    return changes


def calc_normal_stage(form_id, forms_by_id, cache, visiting=None):
    """递归计算 default/variant 的 stage。
    根节点（from_id=NULL）：stage=1
    非根节点：stage = parent stage + 1
    带环检测，防止无限递归。
    """
    if form_id in cache:
        return cache[form_id]
    if visiting is None:
        visiting = set()
    if form_id in visiting:
        # 检测到环，返回 1 避免无限递归
        return 1
    visiting.add(form_id)

    form = forms_by_id[form_id]
    from_id = form['new_evolves_from_id']
    if from_id is None:
        cache[form_id] = 1
        return 1
    if from_id not in forms_by_id:
        cache[form_id] = 1
        return 1
    parent_stage = calc_normal_stage(from_id, forms_by_id, cache, visiting)
    result = parent_stage + 1
    cache[form_id] = result
    return result


def fix_default_variant_stage(forms):
    """重新计算 default/variant 的 evolution_stage。返回变更列表。"""
    changes = []
    cache = {}
    forms_by_id = forms

    for form_id, form in forms.items():
        if form['form_type'] == 'leader':
            continue
        new_stage = calc_normal_stage(form_id, forms_by_id, cache)
        if form['new_evolution_stage'] != new_stage:
            changes.append({
                'id': form_id,
                'field': 'evolution_stage',
                'old': form['new_evolution_stage'],
                'new': new_stage,
                'reason': f'default/variant stage 重新计算',
            })
            form['new_evolution_stage'] = new_stage

    return changes


def fix_leader_from_id(forms):
    """推导 leader 的 evolves_from_id。
    规则（用户确认 2026-07-16）：
    - 指向同 pokedex_no 的最高级 default/variant 形态
    - 多形态首领参照 form_name 匹配
    - 如果同 pno 没有 default/variant，from_id = NULL
    """
    changes = []
    leaders = [f for f in forms.values() if f['form_type'] == 'leader']

    for leader in leaders:
        # 找同 pno 的所有 default/variant 形态
        same_pno_forms = [f for f in forms.values()
                          if f['pokedex_no'] == leader['pokedex_no']
                          and f['form_type'] != 'leader']
        if not same_pno_forms:
            # 同 pno 没有 default/variant，from_id = NULL
            if leader['new_evolves_from_id'] is not None:
                changes.append({
                    'id': leader['id'],
                    'field': 'evolves_from_id',
                    'old': leader['new_evolves_from_id'],
                    'new': None,
                    'reason': f'leader 同 pno={leader["pokedex_no"]} 无 default/variant',
                })
                leader['new_evolves_from_id'] = None
            continue

        # 找 stage 最大的（最高级）— 使用修复后的 new_evolution_stage
        max_stage = max(f['new_evolution_stage'] for f in same_pno_forms)
        max_stage_forms = [f for f in same_pno_forms if f['new_evolution_stage'] == max_stage]

        # 优先级 1：form_name 完全匹配
        new_from_id = None
        if leader['form_name']:
            for f in max_stage_forms:
                if f['form_name'] == leader['form_name']:
                    new_from_id = f['id']
                    break

        # 优先级 2：form_name 含"白"/"黑"关键字匹配（如棋契陛下白棋 → 白子）
        if new_from_id is None and leader['form_name']:
            leader_fn = leader['form_name']
            for f in max_stage_forms:
                if f['form_name']:
                    # leader form_name 含"白"→ variant form_name 含"白"
                    if '白' in leader_fn and '白' in f['form_name']:
                        new_from_id = f['id']
                        break
                    # leader form_name 含"黑"→ variant form_name 含"黑"
                    if '黑' in leader_fn and '黑' in f['form_name']:
                        new_from_id = f['id']
                        break

        # 优先级 3：form_type='default'
        if new_from_id is None:
            for f in max_stage_forms:
                if f['form_type'] == 'default':
                    new_from_id = f['id']
                    break

        # 优先级 4：id 最小
        if new_from_id is None and max_stage_forms:
            new_from_id = min(max_stage_forms, key=lambda x: x['id'])['id']

        if leader['new_evolves_from_id'] != new_from_id:
            changes.append({
                'id': leader['id'],
                'field': 'evolves_from_id',
                'old': leader['new_evolves_from_id'],
                'new': new_from_id,
                'reason': f'leader 同 pno={leader["pokedex_no"]} 最高级 stage={max_stage}',
            })
            leader['new_evolves_from_id'] = new_from_id

    return changes


def fix_leader_stage(forms):
    """重新计算 leader 的 evolution_stage。
    规则：stage = max(同 family 的 default/variant stage) + 1（首领化算一个进化阶级）
    """
    changes = []
    # 按 family_id 分组
    families = defaultdict(list)
    for f in forms.values():
        families[f['family_id']].append(f)

    for family_id, family_forms in families.items():
        # 找同 family 内 default/variant 的最大 stage
        normal_forms = [f for f in family_forms if f['form_type'] != 'leader']
        if not normal_forms:
            continue
        max_normal_stage = max(f['new_evolution_stage'] for f in normal_forms)
        expected_leader_stage = max_normal_stage + 1

        # 更新所有 leader
        for form in family_forms:
            if form['form_type'] != 'leader':
                continue
            if form['new_evolution_stage'] != expected_leader_stage:
                changes.append({
                    'id': form['id'],
                    'field': 'evolution_stage',
                    'old': form['new_evolution_stage'],
                    'new': expected_leader_stage,
                    'reason': f'leader stage = max_normal({max_normal_stage}) + 1',
                })
                form['new_evolution_stage'] = expected_leader_stage

    return changes


def apply_changes(conn, all_changes):
    """提交事务，应用所有变更。"""
    cur = conn.cursor()
    try:
        cur.execute('BEGIN')
        for change in all_changes:
            if change['field'] == 'evolves_from_id':
                cur.execute('UPDATE pet_forms SET evolves_from_id = ? WHERE id = ?',
                            (change['new'], change['id']))
            elif change['field'] == 'evolution_stage':
                cur.execute('UPDATE pet_forms SET evolution_stage = ? WHERE id = ?',
                            (change['new'], change['id']))
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        print(f'❌ 事务失败，已回滚: {e}')
        return False


def update_seed_version(conn):
    """更新 seed_data_version 触发 App 自动同步。"""
    try:
        cur = conn.cursor()
        timestamp = datetime.now().strftime('%Y%m%d%H%M%S')
        # 生成简单哈希
        import hashlib
        cur.execute('SELECT COUNT(*) FROM pet_forms')
        cnt = cur.fetchone()[0]
        cur.execute('SELECT COALESCE(MAX(evolution_stage),0), COUNT(*) FROM pet_forms WHERE evolves_from_id IS NOT NULL')
        max_stage, from_cnt = cur.fetchone()
        hash_src = f'{timestamp}_{cnt}_{max_stage}_{from_cnt}'
        hash_val = hashlib.md5(hash_src.encode()).hexdigest()[:16]
        cur.execute('INSERT OR REPLACE INTO seed_data_version (key, value, hash, updated_at) VALUES (?, ?, ?, ?)',
                    ('pet_forms_evo_chain', timestamp, hash_val, timestamp))
        conn.commit()
        print(f'[OK] seed_data_version 已更新为: {timestamp}')
        print(f'   数据哈希: {hash_val}...')
    except Exception as e:
        print(f'[WARN] seed_data_version 更新失败: {e}')


def main():
    parser = argparse.ArgumentParser(description='综合修复进化链字段')
    parser.add_argument('--dry-run', action='store_true', help='只预览不执行')
    args = parser.parse_args()

    print('=' * 80)
    print('进化链综合修复任务', datetime.now().isoformat())
    print('规则：')
    print('  default/variant: from_id 指向同 family 前一阶(pno<当前) + form_name 匹配')
    print('  leader: from_id 指向同 pno 最高级 variant + form_name 匹配')
    print('  stage: default/variant 按 from_id 链递归; leader = max_normal + 1')
    print('=' * 80)
    print(f'数据库: {DB}')

    conn = sqlite3.connect(DB, timeout=30)
    forms = load_forms(conn)
    print(f'加载 {len(forms)} 个形态')

    all_changes = []

    # 步骤 1: 修复 default/variant 的 evolves_from_id
    print('\n--- 步骤 1: 修复 default/variant 的 evolves_from_id ---')
    changes1 = fix_default_variant_from_id(forms)
    all_changes.extend(changes1)
    print(f'  变更: {len(changes1)} 个')

    # 步骤 2: 重新计算 default/variant 的 evolution_stage
    print('\n--- 步骤 2: 重新计算 default/variant 的 evolution_stage ---')
    changes2 = fix_default_variant_stage(forms)
    all_changes.extend(changes2)
    print(f'  变更: {len(changes2)} 个')

    # 步骤 3: 推导 leader 的 evolves_from_id（基于修复后的 stage）
    print('\n--- 步骤 3: 推导 leader 的 evolves_from_id ---')
    changes3 = fix_leader_from_id(forms)
    all_changes.extend(changes3)
    print(f'  变更: {len(changes3)} 个')

    # 步骤 4: 重新计算 leader 的 evolution_stage
    print('\n--- 步骤 4: 重新计算 leader 的 evolution_stage ---')
    changes4 = fix_leader_stage(forms)
    all_changes.extend(changes4)
    print(f'  变更: {len(changes4)} 个')

    # 打印变更详情
    print('\n' + '=' * 80)
    print(f'总变更: {len(all_changes)} 个')
    print('=' * 80)
    # 按 id 排序
    all_changes.sort(key=lambda x: (x['id'], 0 if x['field'] == 'evolves_from_id' else 1))
    for c in all_changes:
        print(f'  id={c["id"]:>4} | {c["field"]:<18} | {str(c["old"]):>8} → {str(c["new"]):>8} | {c["reason"]}')

    if args.dry_run:
        print('\n[dry-run] 未写入数据库')
        conn.close()
        return

    if not all_changes:
        print('\n无变更需要')
        conn.close()
        return

    # 备份
    backup_path = DB + f'.bak_evo_chain_{datetime.now().strftime("%Y%m%d%H%M%S")}'
    shutil.copy2(DB, backup_path)
    print(f'\n备份: {backup_path}')

    # 提交事务
    if apply_changes(conn, all_changes):
        print(f'\n✅ 数据库已更新 {len(all_changes)} 行')
        update_seed_version(conn)
    else:
        print('\n❌ 修复失败')

    conn.close()
    print('\n完成')


if __name__ == '__main__':
    main()
