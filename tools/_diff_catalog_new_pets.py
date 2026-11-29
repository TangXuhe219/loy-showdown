"""临时脚本：diff nrc「模块:Pets/data/Catalog」当前内容 vs 2026-10-10 缓存基线。

找出 10-10 之后 wiki 新增的精灵/形态条目，并抓取 10月15日版本更新公告原文。

用法: python tools/_diff_catalog_new_pets.py
网络层完全复用 fetch_bwiki_training_reference.fetch_wikitext（已过安全审查的
协议/主机白名单实现），本脚本不发起任何自带请求。
输出：tools/_tmp_announce_1015.txt + stdout diff 报告；
基线快照自动备份为 *_baseline_20261010.json，防止 fetch 缓存覆盖。
"""
import json
import re
import shutil
import sys
import time
from pathlib import Path

_TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(_TOOLS))
import fetch_bwiki_training_reference as t  # noqa: E402

CACHE_DIR = _TOOLS / 'cache' / 'bwiki'
CURRENT_CACHE = CACHE_DIR / 'Module_Pets_data_Catalog.json'   # fetch_wikitext 的缓存文件
BASELINE = CACHE_DIR / 'Module_Pets_data_Catalog_baseline_20261010.json'
ANNOUNCE_PAGE = '公告/《洛克王国：世界》10月15日版本更新公告'
ANNOUNCE_OUT = _TOOLS / '_tmp_announce_1015.txt'


def fetch_with_retry(page: str, retries: int = 5) -> str:
    """外层重试：567/429 反爬时等待后整段重试（fetch_wikitext 本身无退避）。"""
    for attempt in range(1, retries + 1):
        try:
            return t.fetch_wikitext(page, offline=False)
        except SystemExit:
            raise
        except Exception as e:  # noqa: BLE001 — 网络层任意失败都按反爬退避处理
            wait = 20
            print(f'  [{attempt}/{retries}] 抓取失败（{type(e).__name__}: {e}），等 {wait}s…')
            time.sleep(wait)
    raise SystemExit(f'抓取失败（{retries} 次）: {page}')


def entry_keys(wikitext: str) -> dict[str, dict]:
    """pet_XXXXXX 条目 → 顶层字段（以条目键为身份，game_id 仅展示）。"""
    out = {}
    for m in re.finditer(r'(pet_\d+)=\{', wikitext):
        body = t.block_at(wikitext, m.end() - 1)
        f = t.top_level_fields(body)
        out[m.group(1)] = {
            'game_id': f.get('game_id', ''),
            'name': t.unquote(f.get('name', '""')),
            'title': t.unquote(f.get('title', '""')),
            'number': t.unquote((f.get('number') or '""').strip('"')),
            'has_shiny': f.get('has_shiny', ''),
        }
    return out


def main():
    # 1) 固定基线：当前缓存文件是 2026-10-10 快照，先备份再让 fetch 覆盖它
    if not BASELINE.exists():
        shutil.copyfile(CURRENT_CACHE, BASELINE)
        print(f'已备份基线 → {BASELINE.name}')
    base_wt = json.loads(BASELINE.read_text(encoding='utf-8'))['parse']['wikitext']
    base = entry_keys(base_wt)
    print(f'基线（2026-10-10）条目数: {len(base)}')

    # 2) 抓当前 Catalog
    print('\n抓取当前 Catalog 模块…')
    fresh_wt = fetch_with_retry('Module:Pets/data/Catalog')
    fresh = entry_keys(fresh_wt)
    print(f'当前条目数: {len(fresh)}')

    base_cat = t.parse_catalog(base_wt)
    fresh_cat = t.parse_catalog(fresh_wt)
    print(f'parse_catalog 口径: 基线 {len(base_cat)} → 当前 {len(fresh_cat)}')

    # 3) diff
    new_keys = sorted(k for k in fresh if k not in base)
    gone_keys = sorted(k for k in base if k not in fresh)
    print(f'\n═══ 新增条目（10-10 后出现）: {len(new_keys)} ═══')
    for k in new_keys:
        v = fresh[k]
        print(f'  [{k}] game_id={v["game_id"]} 编号={v["number"]} '
              f'{v["name"]} 《{v["title"]}》 形态={t.title_desc(v["title"]) or "默认"} '
              f'异色={v["has_shiny"]}')

    if gone_keys:
        print(f'\n═══ 基线有、当前消失: {len(gone_keys)} ═══')
        for k in gone_keys:
            v = base[k]
            print(f'  [{k}] game_id={v["game_id"]} {v["name"]} 《{v["title"]}》')

    renamed = [(k, base[k], fresh[k]) for k in sorted(fresh) if k in base
               and fresh[k]['title'] != base[k]['title']]
    if renamed:
        print(f'\n═══ title 变化: {len(renamed)} ═══')
        for k, b, f in renamed:
            print(f'  [{k}] {b["name"]}: 《{b["title"]}》 → 《{f["title"]}》')

    # 4) 10-15 版本公告原文
    print('\n抓取 10月15日版本更新公告…')
    time.sleep(5)
    ann = fetch_with_retry(ANNOUNCE_PAGE)
    ANNOUNCE_OUT.write_text(ann, encoding='utf-8')
    print(f'公告原文已存 {ANNOUNCE_OUT.name}（{len(ann)} 字符）')
    kw = sorted(set(re.findall(r'[一-鿿]{2,6}（[一-鿿]{2,10}的样子）', ann)))
    if kw:
        print('公告中「XX（…的样子）」形态提及:')
        for w in kw:
            print(f'  {w}')
    for kw2 in ('新精灵', '新增', '形态', '图鉴'):
        hits = [ln.strip() for ln in ann.splitlines() if kw2 in ln]
        for h in hits[:6]:
            print(f'[{kw2}] {h[:120]}')


if __name__ == '__main__':
    main()
