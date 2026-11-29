"""临时脚本（纯本地，无网络）：对比 Catalog 两份快照的全字段差异。

基线 = Module_Pets_data_Catalog_baseline_20261010.json
当前 = Module_Pets_data_Catalog.json（2026-10-16 抓取）
重点看既有条目是否出现 image/has_shiny 等「资源类」字段变化（补图/新增异色）。

用法: python tools/_diff_catalog_fields.py
"""
import json
import re
import sys
from pathlib import Path

_TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(_TOOLS))
import fetch_bwiki_training_reference as t  # noqa: E402

CACHE_DIR = _TOOLS / 'cache' / 'bwiki'
BASELINE = CACHE_DIR / 'Module_Pets_data_Catalog_baseline_20261010.json'
CURRENT = CACHE_DIR / 'Module_Pets_data_Catalog.json'

WATCH = ('image', 'has_shiny', 'head', 'name', 'title', 'game_id', 'number')


def entry_fields(wikitext: str) -> dict[str, dict]:
    out = {}
    for m in re.finditer(r'(pet_\d+)=\{', wikitext):
        body = t.block_at(wikitext, m.end() - 1)
        out[m.group(1)] = t.top_level_fields(body)
    return out


def clean(v: str) -> str:
    return t.unquote(v) if isinstance(v, str) else v


def main():
    base = entry_fields(json.loads(BASELINE.read_text(encoding='utf-8'))['parse']['wikitext'])
    cur = entry_fields(json.loads(CURRENT.read_text(encoding='utf-8'))['parse']['wikitext'])
    print(f'基线 {len(base)} 条 → 当前 {len(cur)} 条')

    changed = 0
    for k in sorted(cur):
        if k not in base:
            continue
        b, c = base[k], cur[k]
        diffs = []
        for f in WATCH:
            bv, cv = clean(b.get(f, '')), clean(c.get(f, ''))
            if bv != cv:
                diffs.append(f'{f}: {bv!r} → {cv!r}')
        # 全字段兜底：不在 WATCH 里的 key 变化也报
        all_keys = set(b) | set(c)
        for f in sorted(all_keys - set(WATCH)):
            bv, cv = clean(b.get(f, '')), clean(c.get(f, ''))
            if bv != cv:
                diffs.append(f'(其他) {f}: {bv!r} → {cv!r}')
        if diffs:
            changed += 1
            name = clean(c.get('name', '')) or clean(b.get('name', ''))
            title = clean(c.get('title', '')) or clean(b.get('title', ''))
            print(f'\n[{k}] {name} 《{title}》')
            for d in diffs[:12]:
                print(f'    {d}')
            if len(diffs) > 12:
                print(f'    …另有 {len(diffs) - 12} 项字段变化')
    print(f'\n既有条目发生变化: {changed} 条')


if __name__ == '__main__':
    main()
