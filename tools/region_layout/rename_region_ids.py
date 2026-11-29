#!/usr/bin/env python3
"""区域 id 契约化重命名工具（v1.1.6 固定识别项契约）。

背景：识别层按**固定契约 id** 消费区域（region_config 的 regions map key）：
- lineup_selection：left_pet_N_avatar / right_pet_N_avatar / left_player_rank / right_player_rank
- battle（4技能）：ally_pet_name / enemy_pet_name / ally_hp_percent / enemy_hp_percent / skill_N_name / skill_N_damage
- battle_7skills：battle7_* 前缀（未来 SceneRecognizer 分辨后消费，避免与 battle 场景 key 冲突）
- lineup_image：识别用 LineupRegionLayout 代码常量，不按 id 消费 → 原 id 保留

标定页自动命名（region_1..N / _mirror）不满足契约 → 本工具按「scene + 中文 name」规则表批量重命名，
并断言：每个区域要么命中规则，要么显式保留。

用法：
    python rename_region_ids.py --input regions_1_60.json --output regions_1_60.json
"""
import argparse
import json
import re

# (scene, name 正则, id 模板；{n} 为捕获组 1)
RULES = [
    # ── 首发选择 ──
    ('lineup_selection', r'左侧精灵头像(\d)', 'left_pet_{n}_avatar'),
    ('lineup_selection', r'右侧精灵头像(\d)', 'right_pet_{n}_avatar'),
    ('lineup_selection', r'左侧玩家游戏内分数', 'left_player_rank'),
    ('lineup_selection', r'右侧玩家游戏内分数', 'right_player_rank'),
    ('lineup_selection', r'玩家游戏内ID', 'player_id'),
    # ── 对战（4 技能，现有识别契约）──
    ('battle', r'左侧场上精灵头像', 'ally_pet_avatar'),
    ('battle', r'右侧场上精灵头像', 'enemy_pet_avatar'),
    ('battle', r'左侧场上精灵名称', 'ally_pet_name'),
    ('battle', r'右侧场上精灵名称', 'enemy_pet_name'),
    ('battle', r'左侧场上精灵HP.*', 'ally_hp_percent'),
    ('battle', r'右侧场上精灵HP.*', 'enemy_hp_percent'),
    # 用户镜像生成时 name 未改名（"左侧…（镜像）"实为右侧）→ 显式映射
    ('battle', r'左侧场上精灵能量（镜像）', 'enemy_pet_energy'),
    ('battle', r'左侧场上精灵能量.*', 'ally_pet_energy'),
    ('battle', r'右侧场上精灵能量.*', 'enemy_pet_energy'),
    ('battle', r'技能(\d)名称', 'skill_{n}_name'),
    ('battle', r'技能(\d)显示伤害', 'skill_{n}_damage'),
    # ── 对战（7 技能，battle7_ 前缀避免与 battle 场景 key 冲突）──
    ('battle_7skills', r'左侧场上精灵头像', 'battle7_ally_pet_avatar'),
    ('battle_7skills', r'右侧场上精灵头像', 'battle7_enemy_pet_avatar'),
    ('battle_7skills', r'左侧场上精灵名称', 'battle7_ally_pet_name'),
    ('battle_7skills', r'右侧场上精灵名称', 'battle7_enemy_pet_name'),
    ('battle_7skills', r'左侧场上精灵HP.*', 'battle7_ally_hp_percent'),
    ('battle_7skills', r'右侧场上精灵HP.*', 'battle7_enemy_hp_percent'),
    ('battle_7skills', r'左侧精灵能量.*', 'battle7_ally_pet_energy'),
    ('battle_7skills', r'右侧精灵能量.*', 'battle7_enemy_pet_energy'),
    ('battle_7skills', r'技能(\d)名称', 'battle7_skill_{n}_name'),
    ('battle_7skills', r'技能(\d)显示伤害', 'battle7_skill_{n}_damage'),
]


def map_id(scene, name):
    """命中规则返回 (新 id, 匹配方式)；未命中返回 None。"""
    for s, pattern, template in RULES:
        if s != scene:
            continue
        m = re.fullmatch(pattern, name.strip())
        if m:
            n = m.group(1) if m.lastindex else ''
            return template.format(n=n)
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--input', required=True)
    ap.add_argument('--output', required=True)
    args = ap.parse_args()

    with open(args.input, encoding='utf-8') as f:
        data = json.load(f)

    renamed = {}
    kept = []
    unmatched = []
    for rid, region in data.get('regions', {}).items():
        scene = region.get('scene', '')
        if scene == 'lineup_image':
            # 阵容图识别不按 id 消费，保留原 id
            renamed[rid] = region
            kept.append((rid, scene, region.get('name', '')))
            continue
        new_id = map_id(scene, region.get('name', ''))
        if new_id is None:
            unmatched.append((rid, scene, region.get('name', '')))
            renamed[rid] = region  # 保留，待人工处理
            continue
        if new_id in renamed:
            raise SystemExit(f'id 冲突: {new_id}（{scene} / {region.get("name")}）')
        region = dict(region)
        region['id'] = new_id  # 记录契约 id（与 JSON key 一致）
        renamed[new_id] = region

    if unmatched:
        print(f'[警告] {len(unmatched)} 个区域未匹配规则，保留原 id:')
        for rid, scene, name in unmatched:
            print(f'  - {scene} | {rid} | {name}')

    data = dict(data)
    data['regions'] = renamed
    with open(args.output, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f'已写 {args.output}: {len(renamed)} 区域'
          f'（契约化 {len(renamed) - len(kept) - len(unmatched)}，保留 {len(kept) + len(unmatched)}）')


if __name__ == '__main__':
    main()
