"""建立/预演版本调整公告批次（ADR-056 批次工作台 + ADR-201 扩展类型）。

流程：登录 → 解析公告全文（服务端新解析器）→ 汇总核对 → 建 draft 批次（可归档条目
pet_uid 按 match_form_uid 落定）→ 回读详情确认条数与匹配状态。

设计口径：
- **默认只建 draft**（未发布、用户不可见、可整批删除）；`--publish` 才上架（需显式指定）。
- 数值/学习面/血脉应用（apply-dex）**不在本脚本内**：须待官方生效日再执行，避免
  计算器/军师提前使用未来数值（数据真实性红线）。
- 赛季归属取当前 is_active 赛季；`--season-id` 可覆盖。
- 凭据仅环境变量：LOY_SSH_PASS / LOY_ADMIN_USER / LOY_ADMIN_PASS。
- `--dry-run` 只解析打印，不建批次。

用法：
  python scripts/create_patch_note_batch.py --dry-run
  python scripts/create_patch_note_batch.py --version 2026.10
  python scripts/create_patch_note_batch.py --version 2026.10 --publish
"""
import argparse
import json
import os
import sys
import time

import paramiko

HOST = os.environ.get("LOY_SSH_HOST", "<server-ip>")
PORT = int(os.environ.get("LOY_SSH_PORT", "29818"))
USER = os.environ.get("LOY_SSH_USER", "root")
PASSWORD = os.environ.get("LOY_SSH_PASS")
ADMIN_USER = os.environ.get("LOY_ADMIN_USER", "admin")
ADMIN_PASS = os.environ.get("LOY_ADMIN_PASS")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_FIXTURE = os.path.join(ROOT, "deploy", "fixtures", "patch_notes_2026_10_balance.txt")
BASE = "http://127.0.0.1:8787"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--text-file", default=DEFAULT_FIXTURE)
    ap.add_argument("--version", default="2026.10", help="批次唯一标识（公告版本号）")
    ap.add_argument("--title", default="2026-10 平衡性调整（精灵特性/种族资质/技能组/技能）")
    ap.add_argument("--effective-date", default="", help="官方生效日 YYYY-MM-DD（未知可留空）")
    ap.add_argument("--season-id", type=int, default=0, help="缺省取 is_active 赛季")
    ap.add_argument("--publish", action="store_true", help="建后立即上架（默认仅草稿）")
    ap.add_argument("--dry-run", action="store_true", help="只解析不建批次")
    args = ap.parse_args()

    if not PASSWORD:
        print("[FAIL] 缺少 LOY_SSH_PASS")
        return 2
    if not args.dry_run and not ADMIN_PASS:
        print("[FAIL] 建批次需要 LOY_ADMIN_PASS")
        return 2
    raw_text = open(args.text_file, encoding="utf-8").read()
    if not raw_text.strip():
        print("[FAIL] 公告文本为空")
        return 2

    client = paramiko.SSHClient()
    client.load_system_host_keys()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(HOST, port=PORT, username=USER, password=PASSWORD, timeout=20,
                   allow_agent=False, look_for_keys=False)
    sftp = client.open_sftp()

    def run(cmd: str, timeout: int = 120) -> str:
        _, out, err = client.exec_command(cmd, timeout=timeout)
        o = out.read().decode("utf-8", "replace")
        e = err.read().decode("utf-8", "replace")
        return (o + (("\n[stderr] " + e) if e.strip() else "")).strip()

    def api_json(method: str, path: str, token: str, body: dict | None = None) -> tuple:
        """走本地临时文件传 JSON（避免引号地狱与密码/token 进 argv）。"""
        if body is None:
            code = run(f"curl -s -w '\\n%{{http_code}}' -X {method} {BASE}{path} "
                       f"-H 'Authorization: Bearer {token}'")
        else:
            tmp = f"/tmp/adr201_api_{int(time.time()*1000)}.json"
            with sftp.open(tmp, "w") as f:
                f.write(json.dumps(body, ensure_ascii=False))
            code = run(f"curl -s -w '\\n%{{http_code}}' -X {method} {BASE}{path} "
                       f"-H 'Content-Type: application/json' -H 'Authorization: Bearer {token}' "
                       f"--data-binary @{tmp}")
            run(f"rm -f {tmp}")
        lines = code.rsplit("\n", 1)
        status = lines[-1].strip() if len(lines) == 2 else "?"
        payload = lines[0] if len(lines) == 2 else code
        try:
            return int(status), json.loads(payload)
        except Exception:
            return -1, {"_raw": payload[:400]}

    # ── 登录 ──
    login_tmp = "/tmp/adr201_login_batch.json"
    with sftp.open(login_tmp, "w") as f:
        f.write(json.dumps({"username": ADMIN_USER, "password": ADMIN_PASS}, ensure_ascii=False))
    run(f"chmod 600 {login_tmp}")
    out = run(f"curl -s -X POST {BASE}/auth/login -H 'Content-Type: application/json' "
              f"--data-binary @{login_tmp}")
    run(f"rm -f {login_tmp}")
    token = ""
    try:
        j = json.loads(out)
        token = j.get("token") or j.get("access_token") or ""
    except Exception:
        pass
    if not token:
        print(f"[FAIL] 登录失败: {out[:200]}")
        sftp.close(); client.close(); return 1
    print("[OK] 登录成功")

    # ── 赛季（归属必填）──
    status, seasons = api_json("GET", "/admin/seasons", token)
    season_id = args.season_id
    if not season_id and status == 200:
        items = seasons if isinstance(seasons, list) else seasons.get("seasons", [])
        for s in items:
            if s.get("is_active") or s.get("isActive"):
                season_id = s.get("id")
                break
    if not season_id:
        season_id = 4  # 兜底：S4 月涌狂想（2026-10-27 预检实测 active）
    print(f"赛季归属 season_id={season_id}")

    # ── 解析 ──
    status, data = api_json("POST", "/admin/patch-notes/parse", token, {"raw_text": raw_text})
    if status != 200:
        print(f"[FAIL] 解析失败 {status}: {str(data)[:300]}")
        sftp.close(); client.close(); return 1
    entries = data.get("entries", [])
    counts = {}
    for e in entries:
        counts[e.get("entry_type")] = counts.get(e.get("entry_type"), 0) + 1
    print(f"解析条目 {len(entries)}：{counts}；unmatched/ambiguous={data.get('unmatched')}")
    problems = [e for e in entries if e.get("match_status") in ("ambiguous", "unmatched")]
    for e in problems:
        print(f"  [{e.get('match_status')}] {e.get('pet_name')}（{e.get('form_name')}）"
              f" {e.get('entry_type')} {e.get('content')[:40]} candidates={e.get('candidates')}")
    if problems:
        print(f"[WARN] {len(problems)} 条未落定形态——建批次时 pet_uid 留空（apply 会跳过）")

    if args.dry_run:
        # 明细打印（人工核对用）
        for e in entries:
            print(f"  - {e.get('entry_type'):9} {e.get('pet_name') or '(全局)':8}"
                  f" {e.get('form_name') or '':10} {e.get('skill_name') or '':10}"
                  f" {e.get('field') or '':12} {e.get('old_value') or '':6}"
                  f"→{e.get('new_value') or '':6} [{e.get('direction')}] "
                  f"{e.get('match_status')}")
        sftp.close(); client.close()
        print("\n[dry-run] 未建批次")
        return 0

    # ── 版本号查重 ──
    status, listing = api_json("GET", "/admin/patch-notes", token)
    if status == 200:
        notes = listing.get("notes", [])
        dup = [n for n in notes if n.get("version") == args.version]
        if dup:
            print(f"[FAIL] 版本 {args.version} 已存在（id={dup[0].get('id')}，"
                  f"status={dup[0].get('status')}）——改 --version 或删除旧批次后重试")
            sftp.close(); client.close(); return 1
        print(f"既有批次 {len(notes)} 个：{[(n.get('version'), n.get('status')) for n in notes]}")

    # ── 建批次（draft 缺省）──
    payload = {
        "title": args.title,
        "version": args.version,
        "effective_date": args.effective_date,
        "raw_text": raw_text,
        "season_id": season_id,
        "status": "published" if args.publish else "draft",
        "entries": [
            {
                "entry_type": e.get("entry_type"),
                "pet_uid": e.get("match_form_uid") or "",
                "pet_name": e.get("pet_name") or "",
                "form_name": e.get("form_name") or "",
                "skill_name": e.get("skill_name") or "",
                "trait_name": e.get("trait_name") or "",
                "field": e.get("field") or "",
                "old_value": e.get("old_value") or "",
                "new_value": e.get("new_value") or "",
                "content": e.get("content") or "",
                "direction": e.get("direction") or "neutral",
                "direction_source": "auto",
                "source_text": e.get("source_text") or "",
                "review_status": "visible",
            }
            for e in entries
        ],
    }
    status, created = api_json("POST", "/admin/patch-notes", token, payload)
    if status != 200:
        print(f"[FAIL] 建批次失败 {status}: {str(created)[:400]}")
        sftp.close(); client.close(); return 1
    note_id = created.get("id", "")
    print(f"[OK] 批次已建 id={note_id} entry_count={created.get('entry_count')} "
          f"status={'published' if args.publish else 'draft'}")

    # ── 回读核对 ──
    status, detail = api_json("GET", f"/admin/patch-notes/{note_id}", token)
    if status == 200:
        rows = detail.get("entries", [])
        rc = {}
        for r in rows:
            rc[r.get("entry_type")] = rc.get(r.get("entry_type"), 0) + 1
        with_uid = sum(1 for r in rows if (r.get("pet_uid") or "").strip())
        print(f"[verify] 落库 {len(rows)} 条 {rc}；已挂形态 {with_uid} 条")
    sftp.close()
    client.close()
    print(f"""
=== 后续（人工确认后执行）===
1. 生效日确认：PUT /admin/patch-notes/{note_id} 补 effective_date，或管理端批次元信息修正。
2. 上架：管理端「发布」或 PUT /admin/patch-notes/{note_id}/status {{"status":"published"}}。
3. 应用数值（**官方生效日当天**）：POST /admin/patch-notes/{note_id}/apply-dex
   → 取 GET /admin/patch-notes/{note_id}/applied-changes 存 JSON
   → python tools/apply_patch_notes_to_seed.py changes.json --dry-run 复核后正式执行。
4. trait/mechanism 文案变更走管理端数据实体页（apply 不覆盖文案）。
5. 引擎语义 7 处（破防/暖气/暖阳/焚毁/异类/滴眼液/换碟）待生效后走 ADR-184 指纹流程。
""")
    return 0


if __name__ == "__main__":
    sys.exit(main())
