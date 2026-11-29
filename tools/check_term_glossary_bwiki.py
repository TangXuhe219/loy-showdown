"""术语表 vs Bwiki 现行词条 漂移校验器（CORR-BATTLE-012 续，2026-09-24 固化）。

背景：官方词条文本是移动靶（寄生 8%→6%→2%、龙噬 +30%→+40%、雷鸣改引电制、
减益补引电列举均由此法发现）。本脚本经 Bwiki MediaWiki API 取权威术语数据
（Module:Pets/data/Terms，即「游戏描述图鉴」页数据源），与
assets/seed_data/term_glossaries.json 全量机械比对。

判定口径：条目 official_desc_id 命中 Bwiki id 且 term 同名，且
词库描述（剥离 <desc_id=N> 标记后）== Bwiki 文本，或以其为前缀
（允许「注意：」细化尾注，用户拍板口径保留形态）。

用法：
  python tools/check_term_glossary_bwiki.py            # 联网校验，漂移非零退出
  python tools/check_term_glossary_bwiki.py --report   # 只打印明细不设退出码

退出码：0=全部一致；1=有漂移/缺失（供 checkpoint / CI 接入）。
"""
import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[1]
JSON_PATH = PROJECT_ROOT / 'assets' / 'seed_data' / 'term_glossaries.json'
WIKI_API = ('https://wiki.biligame.com/nrc/api.php?action=parse'
            '&page=Module%3APets%2Fdata%2FTerms&prop=wikitext'
            '&format=json&formatversion=2')
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) loy_showdown-term-check/1.0 '
      '(seed-data drift guard; contact: repo maintainer)')
# SSRF 护栏：协议与主机白名单（Mimosa 要求；仅允许 Bwiki 官方 API 域）
ALLOWED_SCHEMES = {'https'}
ALLOWED_HOSTS = {'wiki.biligame.com'}


def check_path(p: Path) -> Path:
    resolved = Path(p).resolve()
    if not resolved.is_relative_to(PROJECT_ROOT):
        raise SystemExit(f'路径越界，拒绝访问: {p}')
    return resolved


def validate_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ALLOWED_SCHEMES or parsed.hostname not in ALLOWED_HOSTS:
        raise SystemExit(f'URL 不在白名单内，拒绝请求: {parsed.scheme}://{parsed.hostname}')


def fetch_bwiki_terms() -> dict[int, tuple[str, str]]:
    """Bwiki id → (note, desc)。单次 API 调用，带 UA 与超时。"""
    import requests
    validate_url(WIKI_API)
    resp = requests.get(WIKI_API, headers={'User-Agent': UA}, timeout=30,
                        allow_redirects=False)
    resp.raise_for_status()
    wikitext = resp.json().get('parse', {}).get('wikitext', '')
    out: dict[int, tuple[str, str]] = {}
    for m in re.finditer(r'\[(\d+)\]=\{desc="(.*?)",note="(.*?)"\}', wikitext, re.S):
        out[int(m.group(1))] = (m.group(3).replace('\\"', '"'),
                                m.group(2).replace('\\"', '"'))
    return out


def clean(text: str) -> str:
    text = re.sub(r'<desc_id=\d+>', '', text or '')
    text = re.sub(r'</>', '', text)
    return re.sub(r'<[^>]+>', '', text).strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', action='store_true', help='只打印明细，退出码恒 0')
    args = parser.parse_args()

    terms = json.loads(check_path(JSON_PATH).read_text(encoding='utf-8'))['terms']
    by_oid = {}
    for t in terms:
        oid = t.get('official_desc_id')
        if isinstance(oid, int):
            by_oid[oid] = t

    bwiki = fetch_bwiki_terms()
    drift, ok = [], 0
    for tid, (note, desc) in sorted(bwiki.items()):
        t = by_oid.get(tid)
        if t is None:
            drift.append(f'desc_{tid} [{note}] 词库缺失（官方新词条？跑定点导入）')
            continue
        c = clean(t.get('description', ''))
        if t.get('term', '').strip() != note.strip():
            drift.append(f'desc_{tid} 词库名[{t.get("term")}] ≠ Bwiki名[{note}]')
        elif c != desc.strip() and not c.startswith(desc.strip()):
            drift.append(f'desc_{tid} [{note}] 描述漂移\n    词库 : {c}\n    Bwiki: {desc}')
        else:
            ok += 1

    print(f'Bwiki 词条 {len(bwiki)} 条：一致 {ok} / 漂移或缺失 {len(drift)}')
    for d in drift:
        print('  -', d)
    if drift and not args.report:
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
