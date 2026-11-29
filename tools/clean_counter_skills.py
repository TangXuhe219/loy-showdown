"""清洗 counter_skill_ids.json：移除被误标为应对技能的真实技能。

依据：verify_lineup_complete.py 端到端验证确认，下列 3 个 ID 在 counter_skill_ids.json
中被静态标为应对技能，但实际是游戏可学技能（阵容码备注证明）：
- 7070290 "相位移动" → 阵容码 1 中实际对应"过山车"
- 7130330 "虫蛊" → 阵容码 2 中实际对应"振翅"
- 7150360 "羽化加速" → 阵容码 2 中实际对应"试飞"

设计原则（用户确认 2026-07-31）：
- 阵容码备注是唯一真相源，counter_skill_ids.json 静态分类不可靠
- 真实技能不应出现在 counter_skill_ids.json 中，避免误导阵容码导入逻辑
- 服务端将通过 Bwiki 动态校验 counter_skill_ids（阶段 4）

执行效果：
- 读取 counter_skill_ids.json → 过滤 3 个 ID → 写回
- 输出 before/after 计数，便于人工核对

事务安全：
- JSON 文件操作非数据库事务，但脚本幂等（多次执行结果一致）
- 异常时文件不写回，保持原状
"""
from __future__ import annotations
import json
import sys
from pathlib import Path

COUNTER_SKILLS_PATH = Path(__file__).resolve().parent.parent / 'assets' / 'seed_data' / 'counter_skill_ids.json'

# 误标为应对技能的真实技能清单（依据 verify_lineup_complete.py 输出）
REMOVE_IDS = {7070290, 7130330, 7150360}


def main() -> int:
    if not COUNTER_SKILLS_PATH.exists():
        print(f'❌ 文件不存在: {COUNTER_SKILLS_PATH}', file=sys.stderr)
        return 1

    # 读取
    with open(COUNTER_SKILLS_PATH, 'r', encoding='utf-8') as f:
        data = json.load(f)

    before = len(data)

    # 过滤 + 记录被移除的条目（便于人工核对）
    removed = [item for item in data if item.get('id') in REMOVE_IDS]
    filtered = [item for item in data if item.get('id') not in REMOVE_IDS]
    after = len(filtered)

    # 输出移除详情
    print(f'清洗 counter_skill_ids.json')
    print(f'  原始条目数: {before}')
    print(f'  移除条目数: {len(removed)}')
    for item in removed:
        print(f'    - id={item["id"]} name="{item.get("name")}"')
    print(f'  清洗后条目数: {after}')

    # 校验：必须移除全部 3 个 ID
    missing = REMOVE_IDS - {item['id'] for item in removed}
    if missing:
        print(f'⚠️  期望移除但未找到的 ID: {missing}', file=sys.stderr)
        return 2

    # 写回（保持原格式：UTF-8 + 缩进 2 + 不转义中文）
    with open(COUNTER_SKILLS_PATH, 'w', encoding='utf-8') as f:
        json.dump(filtered, f, ensure_ascii=False, indent=2)
        f.write('\n')  # 文件末尾换行（与原文件一致）

    print(f'✅ 清洗完成，已写回 {COUNTER_SKILLS_PATH}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
