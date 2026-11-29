# -*- coding: utf-8 -*-
"""从 Bwiki 精灵页抓取缺失的异色头像（`alt="{精灵名}异色头像"` 语义标注，128x128 补充素材）。

输入：ml_avatar_pack_v2_1/audit/shiny_declaration_diff.csv 中 verdict=declared_but_no_image 的 form
      + assets/seed_data/pets.json 的 bwiki_link / pet_name。
产出：exports/bwiki_shiny_cache/{form_id}.png + fetch_report.json。

约束（Mimosa）：仅 http/https；请求前校验 host 白名单（wiki.biligame.com / patchwiki.biligame.com），
拒绝内网/环回地址；限速 0.8s；单页重试上限 2 次；连续失败 ≥3 中止（F9 错误上限）。
"""
import csv
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

REPO = Path(__file__).resolve().parents[2]
PETS_JSON = REPO / "assets/seed_data/pets.json"
DIFF_CSV = REPO / "exports/ml_avatar_pack_v2_1/audit/shiny_declaration_diff.csv"
CACHE = REPO / "exports/bwiki_shiny_cache"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) loy-showdown-asset-fetch/1.0"
ALLOWED_HOSTS = {"wiki.biligame.com", "patchwiki.biligame.com"}


def safe_url(url: str) -> str:
    p = urlparse(url)
    if p.scheme not in ("http", "https") or p.hostname not in ALLOWED_HOSTS:
        raise ValueError(f"blocked url: {url}")
    if re.search(r"^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)", p.hostname or ""):
        raise ValueError(f"private host: {url}")
    return url


def curl(url: str, out: Path, timeout: int = 30) -> bool:
    safe_url(url)
    r = subprocess.run(["curl", "-s", "--max-time", str(timeout), "-H", f"User-Agent: {UA}",
                        "-o", str(out), url], capture_output=True)
    return r.returncode == 0 and out.exists() and out.stat().st_size > 0


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    pets = json.loads(PETS_JSON.read_text(encoding="utf-8"))["pets"]
    info = {}
    for fam in pets:
        for f in fam["forms"]:
            info[f["id"]] = {"pet_name": f["pet_name"], "form_name": f.get("form_name") or "",
                             "bwiki_link": f.get("bwiki_link")}
    rows = [r for r in csv.DictReader(open(DIFF_CSV, encoding="utf-8-sig"))
            if r["verdict"] == "declared_but_no_image"]
    print(f"targets: {len(rows)}")

    report = {"ok": [], "no_alt_match": [], "fetch_fail": []}
    consec_fail = 0
    tmp_html = CACHE / "_page.html"
    for r in rows:
        fid = int(r["form_id"])
        meta = info[fid]
        dest = CACHE / f"{fid}.png"
        if dest.exists():
            report["ok"].append({"form_id": fid, "pet_name": meta["pet_name"], "cached": True})
            continue
        if not meta.get("bwiki_link"):
            report["no_alt_match"].append({"form_id": fid, "pet_name": meta["pet_name"], "reason": "no_link"})
            continue
        got = False
        for attempt in range(3):
            if curl(meta["bwiki_link"], tmp_html):
                html = tmp_html.read_text(encoding="utf-8", errors="replace")
                # 精确匹配页面主精灵名的异色头像（排除"异色蛋"；相关精灵推荐区其他名字不匹配）
                pat = re.compile(r'<img[^>]*alt="' + re.escape(meta["pet_name"]) +
                                 r'异色头像"[^>]*src="(https://[^"]+)"')
                m = pat.search(html)
                if not m:  # img 标签里 src 在 alt 前的变体
                    pat2 = re.compile(r'src="(https://[^"]+)"[^>]*alt="' + re.escape(meta["pet_name"]) +
                                      r'异色头像"')
                    m = pat2.search(html)
                if m:
                    if curl(m.group(1), dest):
                        report["ok"].append({"form_id": fid, "pet_name": meta["pet_name"],
                                             "form_name": meta["form_name"], "url": m.group(1)})
                        got = True
                        break
                    else:
                        time.sleep(2 * (attempt + 1))
                        continue
                else:
                    report["no_alt_match"].append({"form_id": fid, "pet_name": meta["pet_name"],
                                                   "form_name": meta["form_name"],
                                                   "reason": "alt_not_found"})
                    got = True  # 页面到了但没有该标注，不重试
                    break
            else:
                time.sleep(2 * (attempt + 1))
        if not got and fid not in {x["form_id"] for x in report["no_alt_match"]}:
            report["fetch_fail"].append({"form_id": fid, "pet_name": meta["pet_name"]})
            consec_fail += 1
            if consec_fail >= 3:
                print("连续 3 个失败，中止（F9）")
                break
        else:
            consec_fail = 0
        time.sleep(0.8)

    tmp_html.unlink(missing_ok=True)
    (CACHE / "fetch_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1),
                                             encoding="utf-8")
    print(f"ok={len(report['ok'])} no_alt_match={len(report['no_alt_match'])} "
          f"fetch_fail={len(report['fetch_fail'])}")


if __name__ == "__main__":
    sys.exit(main())
