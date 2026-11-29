"""把 `奇遇数据收集.xlsx` 抽取成可版本化的 JSON 夹具（一次性，避免手抄出错）。

用法（xlsx 路径作为参数，不写死在脚本里）：
    python -I tools/qiyu/extract_samples.py <xlsx 路径> tools/qiyu/shell_calibration.json

口径说明：
- 只做**逐格搬运**，不做任何换算/推断——换算全部留给 `calibrate.py`，
  这样夹具本身可以被人工逐格核对。
- 「我方个体1/2/3」「敌方个体1/2/3」是玩家只填了 3 维的稀疏记录，
  缺失维**保持缺失**（`None`），不得补 0 或补 10（L1-019：禁止静默兜底）。
- 伤害里的「281（精准打击）」这类带括号标注的，拆分出 `damage` 与 `crit` 标记。
"""

import json
import re
import sys


def load_rows(xlsx_path):
    import openpyxl

    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(min_row=1, values_only=True))
    header = [str(c).strip() if c is not None else "" for c in rows[0]]
    body = [r for r in rows[1:] if any(c is not None for c in r)]
    return header, body


def parse_iv(text):
    """'生命10' -> {'hp': 10}；未填 -> {}。"""
    if text is None:
        return {}
    t = str(text).strip()
    if not t:
        return {}
    m = re.match(r"^(生命|物攻|魔攻|物防|魔防|速度)\s*(\d+)$", t)
    if not m:
        raise ValueError(f"无法解析个体栏: {text!r}")
    key = {
        "生命": "hp",
        "物攻": "attack",
        "魔攻": "magic_attack",
        "物防": "defense",
        "魔防": "magic_defense",
        "速度": "speed",
    }[m.group(1)]
    return {key: int(m.group(2))}


def parse_damage(value):
    """'281（精准打击）' -> (281, True)；纯数字 -> (n, False)。"""
    if value is None:
        return 0, False
    t = str(value).strip()
    if not t:
        return 0, False
    crit = "精准打击" in t
    m = re.search(r"(\d+)", t)
    return (int(m.group(1)) if m else 0), crit


def parse_effects(text):
    if text is None:
        return []
    return [p.strip() for p in str(text).split("、") if p.strip()]


def parse_nature_side(up, down):
    """把中文维名映射成六维键；'无' -> None。"""
    keys = {
        "生命": "hp",
        "物攻": "attack",
        "魔攻": "magic_attack",
        "物防": "defense",
        "魔防": "magic_defense",
        "速度": "speed",
        "无": None,
    }
    return keys.get(str(up).strip()), keys.get(str(down).strip())


def build(header, body):
    # 表头里「我方实际造成伤害」等列名**每回合重复一次**，必须按出现次序取值：
    # 第 1 回合 = 第 0 次出现，第 2 回合 = 第 1 次出现（用名字查字典会全部取到第 2 回合）。
    positions = {}
    for i, name in enumerate(header):
        positions.setdefault(name, []).append(i)

    def cell(r, name, occ=0):
        idxs = positions.get(name)
        if not idxs or occ >= len(idxs):
            return None
        i = idxs[occ]
        return r[i] if i < len(r) else None

    per_round = (
        "我方实际造成伤害",
        "敌方实际造成伤害",
        "敌方剩余血量（%）",
        "我方实际剩余血量（值）",
    )

    out = []
    for n, r in enumerate(body, start=1):
        our_iv = {}
        for k in ("我方个体1", "我方个体2", "我方个体3"):
            our_iv.update(parse_iv(cell(r, k)))
        enemy_iv = {}
        for k in ("敌方个体1", "敌方个体2", "敌方个体3"):
            enemy_iv.update(parse_iv(cell(r, k)))
        our_up, our_down = parse_nature_side(cell(r, "我方性格+"), cell(r, "我方性格-"))
        en_up, en_down = parse_nature_side(cell(r, "敌方性格+"), cell(r, "敌方性格-"))

        rounds = []
        for rn in (1, 2):
            occ = rn - 1
            dmg, crit = parse_damage(cell(r, per_round[0], occ))
            edmg, _ = parse_damage(cell(r, per_round[1], occ))
            remaining = cell(r, per_round[2], occ)
            our_hp = cell(r, per_round[3], occ)
            rounds.append(
                {
                    "round": rn,
                    "first": cell(r, f"回合{rn}先手"),
                    "our_skill": cell(r, f"我方回合{rn}使用技能"),
                    "enemy_skill": cell(r, f"敌方回合{rn}使用技能"),
                    "our_damage": dmg,
                    "our_damage_crit": crit,
                    "enemy_damage": edmg,
                    "enemy_remaining_percent": int(remaining) if remaining not in (None, "") else None,
                    "our_remaining_hp": int(our_hp) if our_hp not in (None, "") else None,
                }
            )

        out.append(
            {
                "id": n,
                "our": {
                    "name": cell(r, "我方精灵"),
                    "level": int(cell(r, "我方精灵等级")),
                    "star": int(cell(r, "我方精灵星级")),
                    "awaken": int(cell(r, "我方精灵觉醒层数")),
                    "growth": int(cell(r, "我方精灵成长等级")),
                    "nature_up": our_up,
                    "nature_down": our_down,
                    "raw_ivs": our_iv,
                    "effects": parse_effects(cell(r, "我方效果")),
                },
                "enemy": {
                    "name": cell(r, "敌方精灵"),
                    "form": cell(r, "敌方精灵类型"),
                    "level": int(cell(r, "敌方精灵等级")),
                    "nature_up": en_up,
                    "nature_down": en_down,
                    "raw_ivs": enemy_iv,
                    "effects": parse_effects(cell(r, "敌方效果")),
                },
                "rounds": rounds,
            }
        )
    return out


def main():
    xlsx, dest = sys.argv[1], sys.argv[2]
    header, body = load_rows(xlsx)
    data = build(header, body)
    payload = {
        "source": "奇遇数据收集.xlsx / 工作表1（用户实机记录）",
        "notes": [
            "原始个体只记录了 3 维，缺失维保持缺失（None），禁止补默认值",
            "我方效果/敌方效果是**效果骰名称**，数值口径未在表内记录",
            "敌方性格+/− 是玩家填写的标签（答案），不是观测量",
        ],
        "samples": data,
    }
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"写入 {dest}：{len(data)} 行样本")


if __name__ == "__main__":
    main()
