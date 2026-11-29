# -*- coding: utf-8 -*-
"""
面板对账工具（F-47 · 2026-10-08）：手动记录（金标准）× 面板自动记录 逐回合对账。

用法：
  python tools/panel_reconcile.py                     # 默认日志路径
  python tools/panel_reconcile.py --log <assistant.log 路径>

口径：
- 手动记录 = [manual-log] header / round 行（记录窗，用户逐回合录入）；
- 自动记录 = 同窗口期内的「回合收束 → 回合 N（上回合动作 X 条：…）」行（面板实际渲染源）；
- 对账项（每回合）：敌方精灵在场？敌方技能出现？我方精灵/技能出现？阵亡名单一致？
  （技能名按子串匹配容忍「应对！/换人→」等前后缀；回合号容忍 ±1 收束时差）。

输出：逐回合 PASS/DIFF 明细 + 汇总。只读，不改任何文件。
"""
import argparse
import io
import json
import re
import sys
from pathlib import Path

DEFAULT_LOG = Path(r"C:/Users/Administrator/AppData/Local/com.loyshowdown.desktop/logs/assistant.log")


def parse_log(path: Path):
    games = []  # [{header: {...}, at: idx, rounds: [{}] }]
    cur = None
    finalize = []  # [(idx, round_no, text)]
    with io.open(path, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if "[manual-log] header " in line:
                try:
                    header = json.loads(line.split("[manual-log] header ", 1)[1])
                except Exception:
                    continue
                cur = {"header": header, "at": i, "rounds": []}
                games.append(cur)
            elif cur is not None and "[manual-log] round " in line:
                try:
                    cur["rounds"].append(json.loads(line.split("[manual-log] round ", 1)[1]))
                except Exception:
                    pass
            m = re.search(r"回合收束 → 回合 (\d+)（上回合动作 \d+ 条：(.*)）", line)
            if m:
                finalize.append((i, int(m.group(1)), m.group(2)))
    return games, finalize


def round_text_near(finalize, hdr_idx, next_idx, round_no):
    """收束回合号与手动回合号 ±1 容差取该局窗口内的动作文本（去重合并）。"""
    texts = []
    for idx, rn, text in finalize:
        if hdr_idx <= idx < next_idx and abs(rn - round_no) <= 1:
            if text not in texts:
                texts.append(text)
    return " / ".join(texts)


def skills_of(s):
    """「速冻 / 速冻 / 换人→银月狼王」→ 标准化片段列表（换人格式对齐面板「→ X（换人）」）。"""
    if not s:
        return []
    out = []
    for p in re.split(r"\s*/\s*", s):
        p = p.strip()
        if not p:
            continue
        m = re.match(r"换人[→>](.+)", p)
        out.append(f"→ {m.group(1)}（换人）" if m else p)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", default=str(DEFAULT_LOG))
    args = ap.parse_args()
    path = Path(args.log)
    if not path.exists():
        print(f"日志不存在：{path}")
        sys.exit(1)
    games, finalize = parse_log(path)
    if not games:
        print("未找到手动记录（[manual-log] header）——先在记录窗录入一局再跑。")
        return
    total_pass = total_diff = 0
    for gi, g in enumerate(games):
        next_idx = games[gi + 1]["at"] if gi + 1 < len(games) else 10**12
        h = g["header"]
        print(f"\n===== 第 {gi + 1} 局（手动 {len(g['rounds'])} 回合）=====")
        print(f"  我方: {','.join(h.get('my', []))}")
        print(f"  敌方: {','.join(h.get('enemy', []))}")
        for r in g["rounds"]:
            rn = r.get("round")
            if rn is None:
                continue
            # 同回合多次录入去重（用户补录同回合时内容级合并）。
            auto = round_text_near(finalize, g["at"], next_idx, rn)
            rkey = f"{rn}|{json.dumps(r, ensure_ascii=False, sort_keys=True)}"
            if rkey in g.setdefault("_seen", set()):
                continue
            g["_seen"].add(rkey)
            checks = []
            ok = True
            for label, needle, present_expect in [
                ("敌宠", r.get("enemyPet"), True),
                ("我宠", r.get("myPet"), True),
                ("敌技", r.get("enemySkill"), True),
                ("我技", r.get("mySkill"), True),
            ]:
                for sk in skills_of(needle) if "技" in label else ([needle] if needle else []):
                    hit = sk in auto
                    if not hit:
                        ok = False
                        checks.append(f"{label}缺[{sk}]")
            for d in r.get("deaths") or []:
                name = d.get("name") if isinstance(d, dict) else str(d)
                if name and name not in auto:
                    ok = False
                    checks.append(f"阵亡缺[{name}]")
            if not auto:
                ok = False
                checks.append("自动收束缺失")
            total_pass += 1 if ok else 0
            total_diff += 0 if ok else 1
            mark = "PASS" if ok else "DIFF"
            detail = ("；".join(checks)) if checks else ""
            print(f"  R{rn:<3} {mark}  {detail}")
            if not ok:
                print(f"        手动: 敌={r.get('enemyPet')}/{r.get('enemySkill')} 我={r.get('myPet')}/{r.get('mySkill')} 亡={[d.get('name') if isinstance(d, dict) else d for d in (r.get('deaths') or [])]}")
                print(f"        自动: {auto[:180] or '（无）'}")
    print(f"\n汇总：{total_pass} 回合 PASS / {total_diff} 回合 DIFF")


if __name__ == "__main__":
    main()
