#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布影响推导（ADR-232）。

回答：自上次发版以来，每个平台还差哪些构建/部署动作。

用法：
  python tools/release/impact.py                     # 默认：最新 full 快照 -> HEAD
  python tools/release/impact.py --since <ref>       # 手工指定统一基线
  python tools/release/impact.py --release 20261026  # 指定发版锚点
  python tools/release/impact.py --format summary    # 一屏摘要（给 checkpoint 用）
  python tools/release/impact.py --format json       # 机器可读（给生成器用）
  python tools/release/impact.py --explain <path>    # 查某路径命中哪些规则
  python tools/release/impact.py --validate          # 只校验快照/规则表
  python tools/release/impact.py --check             # CI 用：未归类/缺 trailer 非零退出

退出码：
  0 正常
  2 存在未归类路径
  3 存在部署相关提交但缺 Deploy trailer（仅 enforce_since 之后）
  4 配置 / git 错误
  5 快照或规则表校验失败
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover
    print("ERROR: 需要 PyYAML（python -m pip install pyyaml）", file=sys.stderr)
    raise SystemExit(4)

ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "deploy" / "release_impact.yaml"
DEFAULT_MAX_COMMITS = 15
DEFAULT_MAX_FILES = 30


class ConfigError(RuntimeError):
    pass


class GitError(RuntimeError):
    pass


# ────────────────────────────── git ──────────────────────────────


def git(*args: str) -> str:
    proc = subprocess.run(
        ["git", "-c", "core.quotepath=false", *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0:
        raise GitError(proc.stderr.strip() or f"git {' '.join(args)} 失败")
    return proc.stdout


def rev(ref: str) -> str:
    return git("rev-parse", "--verify", f"{ref}^{{commit}}").strip()


def resolve_ref(ref: str) -> str:
    """接受 ref / tag / 短 sha，也接受日期（如 2026-10-27）。"""
    try:
        return rev(ref)
    except GitError:
        out = git("rev-list", "-1", f"--before={ref}", "HEAD").strip()
        if out:
            return out
        raise ConfigError(f"无法解析基线：{ref}")


def is_ancestor(a: str, b: str) -> bool:
    proc = subprocess.run(
        ["git", "-c", "core.quotepath=false", "merge-base", "--is-ancestor", a, b],
        cwd=ROOT,
        capture_output=True,
    )
    return proc.returncode == 0


def commit_meta(ref: str) -> dict[str, str]:
    out = git("log", "-1", "--format=%H%x1f%cs%x1f%s", ref)
    parts = out.rstrip("\n").split("\x1f")
    if len(parts) < 3:
        raise GitError(f"无法解析提交元信息：{ref}")
    return {"commit": parts[0], "date": parts[1], "subject": parts[2]}


def short(sha: str) -> str:
    return sha[:9]


# ───────────────────────────── glob ─────────────────────────────


def compile_glob(pattern: str) -> re.Pattern[str]:
    """** 跨目录，* 单层，? 单字符。"""
    i, n = 0, len(pattern)
    out: list[str] = []
    while i < n:
        c = pattern[i]
        if c == "*":
            if i + 1 < n and pattern[i + 1] == "*":
                i += 2
                if i < n and pattern[i] == "/":
                    out.append("(?:.*/)?")
                    i += 1
                else:
                    out.append(".*")
            else:
                out.append("[^/]*")
                i += 1
        elif c == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(c))
            i += 1
    return re.compile("^" + "".join(out) + "$")


@dataclass(frozen=True)
class Rule:
    rid: str
    patterns: tuple[re.Pattern[str], ...]
    actions: dict[str, dict[str, Any]]

    def matches(self, path: str) -> bool:
        return any(p.match(path) for p in self.patterns)


# ─────────────────────────── config ───────────────────────────


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.is_file():
        raise ConfigError(f"缺少规则表：{CONFIG_PATH.relative_to(ROOT)}")
    raw = yaml.safe_load(CONFIG_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ConfigError("规则表根节点必须是 mapping")
    if raw.get("schema_version") != 1:
        raise ConfigError("规则表 schema_version 必须为 1")

    platforms: dict[str, dict[str, Any]] = raw.get("platforms") or {}
    if not platforms:
        raise ConfigError("规则表缺少 platforms")

    ignore = [compile_glob(p) for p in (raw.get("ignore") or [])]

    steps: dict[str, dict[str, Any]] = {}
    for step_key, spec in (raw.get("steps") or {}).items():
        if not isinstance(spec, dict) or not spec.get("label"):
            raise ConfigError(f"steps.{step_key} 必须包含 label")
        steps[str(step_key)] = {
            "label": str(spec["label"]),
            "requires": list(spec.get("requires") or []),
        }

    rules: list[Rule] = []
    seen: set[str] = set()
    for item in raw.get("rules") or []:
        rid = item.get("id")
        if not rid:
            raise ConfigError("存在缺少 id 的规则")
        if rid in seen:
            raise ConfigError(f"规则 id 重复：{rid}")
        seen.add(rid)
        paths = item.get("paths") or []
        if not paths:
            raise ConfigError(f"规则 {rid} 缺少 paths")

        actions_raw: dict[str, Any] = {}
        if item.get("actions"):
            actions_raw = item["actions"]
        else:
            for plat in item.get("platforms") or []:
                actions_raw[plat] = item.get("action", "")
        if not actions_raw:
            raise ConfigError(f"规则 {rid} 没有 actions")

        actions: dict[str, dict[str, Any]] = {}
        for plat, spec in actions_raw.items():
            if plat not in platforms:
                raise ConfigError(f"规则 {rid} 引用了未定义平台：{plat}")
            if isinstance(spec, str):
                step_list = [f"adhoc:{spec}"]
                detail = spec
                requires: list[str] = []
            elif isinstance(spec, dict):
                raw_steps = spec.get("steps")
                if raw_steps is None:
                    if spec.get("step"):
                        raw_steps = [spec["step"]]
                    elif spec.get("action"):
                        raw_steps = [f"adhoc:{spec['action']}"]
                    else:
                        raise ConfigError(f"规则 {rid} / {plat} 缺少 steps 或 action")
                if isinstance(raw_steps, str):
                    raw_steps = [raw_steps]
                step_list = [str(s) for s in raw_steps]
                detail = str(spec.get("detail") or spec.get("action") or "")
                requires = list(spec.get("requires") or [])
            else:
                raise ConfigError(f"规则 {rid} / {plat} 的 action 类型不合法")

            for step in step_list:
                if not step.startswith("adhoc:") and f"{plat}.{step}" not in steps:
                    raise ConfigError(
                        f"规则 {rid} / {plat} 引用了未定义步骤：{plat}.{step}"
                    )

            actions[plat] = {
                "steps": step_list,
                "detail": detail,
                "requires": requires,
            }
        rules.append(Rule(rid, tuple(compile_glob(p) for p in paths), actions))

    for key, meta in platforms.items():
        meta.setdefault("label", key)
        meta.setdefault("order", 999)
        meta.setdefault("verify", [])

    return {
        "platforms": platforms,
        "steps": steps,
        "ignore": ignore,
        "rules": rules,
        "trailer": raw.get("trailer") or {},
        "anchor": raw.get("anchor") or {},
    }


def classify(path: str, cfg: dict[str, Any]) -> list[Rule] | None:
    """None = 被 ignore；[] = 未归类；非空 = 命中的规则。"""
    for pat in cfg["ignore"]:
        if pat.match(path):
            return None
    return [r for r in cfg["rules"] if r.matches(path)]


# ─────────────────────── release snapshots ───────────────────────


SNAPSHOT_REQUIRED = (
    "schema_version",
    "id",
    "kind",
    "deployed_at",
    "title",
    "source",
    "release_commit",
    "components",
)


def snapshots_dir(cfg: dict[str, Any]) -> Path:
    rel = cfg["anchor"].get("releases_dir", "deploy/releases")
    return ROOT / rel


def load_snapshots(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    d = snapshots_dir(cfg)
    if not d.is_dir():
        raise ConfigError(f"缺少快照目录：{d.relative_to(ROOT)}")
    snapshots: list[dict[str, Any]] = []
    for path in sorted(d.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ConfigError(f"{path.name} 不是合法 JSON：{exc}") from exc
        data["_path"] = str(path.relative_to(ROOT))
        data["_filename"] = path.stem
        snapshots.append(data)
    if not snapshots:
        raise ConfigError("deploy/releases/ 下没有任何快照")
    snapshots.sort(key=lambda s: str(s.get("deployed_at", "")))
    return snapshots


def validate_snapshots(
    snapshots: list[dict[str, Any]], cfg: dict[str, Any]
) -> tuple[list[str], list[str]]:
    """校验快照；返回 (errors, warnings)。

    commit_scope == "server-local"（CORR-RELEASE-017 / 1.1.0 执行单 D5）：
    该快照的 release_commit / components.*.commit 是部署现场固化的服务器本地
    commit（本机仓库无此对象属预期），跳过本地可达性检查、降为告警行。
    字段缺失时行为不变；出现其他取值按错误处理（闸保持默认严格，无旁路旗标）。
    """
    errors: list[str] = []
    warnings: list[str] = []
    ids: set[str] = set()
    platforms = set(cfg["platforms"])
    for snap in snapshots:
        name = snap.get("_filename", "?")
        for key in SNAPSHOT_REQUIRED:
            if key not in snap:
                errors.append(f"{name}: 缺少必填字段 {key}")
        if snap.get("schema_version") != 1:
            errors.append(f"{name}: schema_version 必须为 1")
        sid = snap.get("id")
        if sid in ids:
            errors.append(f"{name}: id 重复 {sid}")
        ids.add(sid)
        if sid != name:
            errors.append(f"{name}: id 与文件名不一致（{sid}）")
        if snap.get("kind") not in {"full", "partial", "hotfix"}:
            errors.append(f"{name}: kind 必须为 full/partial/hotfix")
        if snap.get("reconstructed") and not snap.get("reconstructed_at"):
            errors.append(f"{name}: reconstructed=true 时必须给 reconstructed_at")
        scope = snap.get("commit_scope")
        server_local = scope == "server-local"
        if scope is not None and not server_local:
            errors.append(
                f"{name}: commit_scope 只支持 server-local（现值 {scope}）"
            )
        if server_local:
            warnings.append(
                f"{name}: commit_scope=server-local，release_commit "
                f"{snap.get('release_commit')} 为部署现场固化 commit，"
                "本机不可达属预期（防线：应急部署一律本地固化→git archive）"
            )
        else:
            try:
                rev(str(snap.get("release_commit", "")))
            except GitError:
                errors.append(
                    f"{name}: release_commit 不可达 {snap.get('release_commit')}"
                )
        for plat, comp in (snap.get("components") or {}).items():
            if plat not in platforms:
                errors.append(f"{name}: 未定义平台 {plat}")
            if not isinstance(comp, dict):
                errors.append(f"{name}: components.{plat} 必须是对象")
                continue
            if comp.get("deployed") is not False and not comp.get("commit"):
                errors.append(f"{name}: components.{plat} 缺少 commit")
            if comp.get("commit"):
                if server_local:
                    warnings.append(
                        f"{name}: components.{plat}.commit {comp['commit']} "
                        "为部署现场固化 commit，跳过本地可达性检查（server-local）"
                    )
                else:
                    try:
                        rev(str(comp["commit"]))
                    except GitError:
                        errors.append(
                            f"{name}: components.{plat}.commit 不可达 {comp['commit']}"
                        )
    return errors, warnings


def pick_anchor(
    snapshots: list[dict[str, Any]], release_id: str | None, default_kind: str
) -> dict[str, Any]:
    if release_id:
        for snap in snapshots:
            if snap.get("id") == release_id:
                return snap
        available = ", ".join(str(s.get("id")) for s in snapshots)
        raise ConfigError(f"找不到快照 {release_id}；可用：{available}")
    for snap in reversed(snapshots):
        if snap.get("kind") == default_kind:
            return snap
    tags = git("tag", "--list", "release/*", "--sort=-creatordate").splitlines()
    if tags:
        sha = rev(tags[0])
        return {
            "id": tags[0],
            "kind": "tag",
            "deployed_at": "",
            "title": f"git tag {tags[0]}",
            "source": "git tag",
            "release_commit": sha,
            "components": {},
        }
    raise ConfigError(
        f"deploy/releases/ 中没有 kind={default_kind} 的快照，也没有 release/* tag"
    )


def select_bases(
    snapshots: list[dict[str, Any]],
    anchor: dict[str, Any],
    cfg: dict[str, Any],
    since: str | None,
) -> dict[str, dict[str, Any]]:
    if since:
        sha = resolve_ref(since)
        return {
            plat: {
                "commit": sha,
                "snapshot_id": "(手工 --since)",
                "deployed_at": "",
                "fallback": False,
            }
            for plat in cfg["platforms"]
        }

    bases: dict[str, dict[str, Any]] = {}
    for plat in cfg["platforms"]:
        found: tuple[dict[str, Any], dict[str, Any]] | None = None
        for snap in reversed(snapshots):
            comp = (snap.get("components") or {}).get(plat)
            if comp and comp.get("deployed") is not False and comp.get("commit"):
                found = (snap, comp)
                break
        if found:
            snap, comp = found
            bases[plat] = {
                "commit": str(comp["commit"]),
                "snapshot_id": snap.get("id"),
                "deployed_at": snap.get("deployed_at", ""),
                "fallback": False,
            }
        else:
            bases[plat] = {
                "commit": str(anchor["release_commit"]),
                "snapshot_id": anchor.get("id"),
                "deployed_at": anchor.get("deployed_at", ""),
                "fallback": True,
            }
    return bases


# ─────────────────────────── git diff/log ───────────────────────────


@dataclass(frozen=True)
class FileChange:
    status: str
    path: str


def diff_files(base: str, head: str) -> list[FileChange]:
    out = git("diff", "--name-status", "-M", f"{base}..{head}")
    rows: list[FileChange] = []
    for line in out.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        status = parts[0]
        path = parts[-1] if status[:1] in {"R", "C"} else parts[1]
        rows.append(FileChange(status=status, path=path))
    return rows


def log_commits(base: str, head: str) -> list[dict[str, Any]]:
    out = git(
        "log",
        "--no-merges",
        "--name-only",
        "--format=%x1e%H%x1f%cs%x1f%s",
        f"{base}..{head}",
    )
    commits: list[dict[str, Any]] = []
    for chunk in out.split("\x1e"):
        chunk = chunk.strip("\n")
        if not chunk:
            continue
        lines = chunk.split("\n")
        header = lines[0].split("\x1f")
        if len(header) < 3:
            continue
        commits.append(
            {
                "sha": header[0],
                "date": header[1],
                "subject": header[2],
                "files": [ln.strip() for ln in lines[1:] if ln.strip()],
            }
        )
    return commits


def log_trailers(base: str, head: str, key: str) -> dict[str, list[str]]:
    out = git(
        "log",
        "--no-merges",
        f"--format=%H%x1f%(trailers:key={key},valueonly)%x1e",
        f"{base}..{head}",
    )
    result: dict[str, list[str]] = {}
    for chunk in out.split("\x1e"):
        chunk = chunk.strip("\n")
        if not chunk:
            continue
        parts = chunk.split("\x1f", 1)
        sha = parts[0]
        raw = parts[1] if len(parts) > 1 else ""
        values: list[str] = []
        for line in raw.splitlines():
            for value in re.split(r"[,\s]+", line.strip()):
                if value:
                    values.append(value.lower())
        result[sha] = values
    return result


def rev_list(base: str, head: str) -> set[str]:
    return set(git("rev-list", f"{base}..{head}").split())


def dirty_entries() -> list[dict[str, str]]:
    """工作区未提交文件（含 untracked）；rename 取新路径。"""
    out = git("status", "--porcelain=v1", "-z")
    parts = out.split("\0")
    entries: list[dict[str, str]] = []
    i = 0
    while i < len(parts):
        item = parts[i]
        i += 1
        if not item:
            continue
        status = item[:2]
        path = item[3:] if len(item) > 3 else ""
        if status[:1] in {"R", "C"} and i < len(parts):
            path = parts[i]
            i += 1
        entries.append({"status": status.strip() or "??", "path": path})
    return entries


def impacted_steps(path: str, cfg: dict[str, Any]) -> dict[str, list[str]]:
    """路径 -> {平台: [步骤]}；被 ignore / 未归类时返回空。"""
    matches = classify(path, cfg)
    if not matches:
        return {}
    result: dict[str, list[str]] = {}
    for rule in matches:
        for plat, spec in rule.actions.items():
            steps = result.setdefault(plat, [])
            for step in spec["steps"]:
                if step not in steps:
                    steps.append(step)
    return result


# ─────────────────────────── analysis ───────────────────────────


def build_result(args: argparse.Namespace) -> dict[str, Any]:
    cfg = load_config()
    snapshots = load_snapshots(cfg)
    snapshot_errors, _snapshot_warnings = validate_snapshots(snapshots, cfg)
    if snapshot_errors:
        raise ConfigError("快照校验失败：\n  - " + "\n  - ".join(snapshot_errors))

    head_meta = commit_meta(args.head or "HEAD")
    head = head_meta["commit"]
    default_kind = str(cfg["anchor"].get("default_kind", "full"))
    anchor = pick_anchor(snapshots, args.release, default_kind)

    anchor_commit = str(anchor["release_commit"])
    if not is_ancestor(anchor_commit, head):
        raise ConfigError(
            f"锚点 {anchor.get('id')} 的提交 {short(anchor_commit)} 不是 {short(head)} 的祖先"
        )

    bases = select_bases(snapshots, anchor, cfg, args.since)
    for plat, base in bases.items():
        if not is_ancestor(base["commit"], head):
            raise ConfigError(
                f"平台 {plat} 的基线 {short(base['commit'])} 不是 {short(head)} 的祖先"
            )

    # 用最老的基线取一次完整提交流；各平台再用 rev-list 交集裁剪。
    def distance(info: dict[str, Any]) -> int:
        return int(git("rev-list", "--count", f"{info['commit']}..{head}").strip())

    oldest = max(bases.values(), key=distance)
    all_commits = log_commits(oldest["commit"], head)
    trailers = log_trailers(oldest["commit"], head, str(cfg["trailer"].get("key", "Deploy")))
    for commit in all_commits:
        commit["deploy"] = trailers.get(commit["sha"], [])

    window_base = resolve_ref(args.since) if args.since else anchor_commit
    window_files = diff_files(window_base, head)
    window_commits = log_commits(window_base, head)
    # ADR-232 trailer 检查只作用于窗口内提交：窗口流是独立 log_commits 结果，
    # 必须单独补 deploy 键（否则 enforce_since 生效后 build_result 读 commit["deploy"] 直接 KeyError）。
    window_trailers = log_trailers(window_base, head, str(cfg["trailer"].get("key", "Deploy")))
    for commit in window_commits:
        commit["deploy"] = window_trailers.get(commit["sha"], [])

    cache: dict[str, list[Rule] | None] = {}

    def classify_cached(path: str) -> list[Rule] | None:
        if path not in cache:
            cache[path] = classify(path, cfg)
        return cache[path]

    unclassified = [
        row for row in window_files if classify_cached(row.path) == []
    ]

    dirty_matched: list[dict[str, Any]] = []
    dirty_unclassified: list[dict[str, str]] = []
    for entry in dirty_entries():
        steps = impacted_steps(entry["path"], cfg)
        if not steps:
            if classify_cached(entry["path"]) == []:
                dirty_unclassified.append(entry)
            continue
        dirty_matched.append({**entry, "platforms": steps})

    platform_rows: list[dict[str, Any]] = []
    for key, meta in sorted(
        cfg["platforms"].items(), key=lambda kv: kv[1].get("order", 999)
    ):
        base = bases[key]
        files = diff_files(base["commit"], head)
        platform_files: list[FileChange] = []
        actions: "OrderedDict[tuple[str, tuple[str, ...]], dict[str, Any]]" = OrderedDict()
        matched_rules: set[str] = set()

        for row in files:
            matches = classify_cached(row.path)
            if not matches:
                continue
            file_specs: list[tuple[Rule, dict[str, Any]]] = []
            for rule in matches:
                spec = rule.actions.get(key)
                if spec:
                    file_specs.append((rule, spec))
            if not file_specs:
                continue
            platform_files.append(row)
            for rule, spec in file_specs:
                matched_rules.add(rule.rid)
                for step in spec["steps"]:
                    step_cfg = cfg["steps"].get(f"{key}.{step}", {})
                    label = step_cfg.get("label") or spec["detail"] or step
                    requires = list(step_cfg.get("requires") or [])
                    for req in spec.get("requires") or []:
                        if req not in requires:
                            requires.append(req)
                    group = actions.setdefault(
                        step,
                        {
                            "step": step,
                            "label": label,
                            "requires": [],
                            "reasons": [],
                            "rules": [],
                        },
                    )
                    for req in requires:
                        if req not in group["requires"]:
                            group["requires"].append(req)
                    reason = {
                        "rule": rule.rid,
                        "detail": spec.get("detail") or rule.rid,
                    }
                    if reason not in group["reasons"]:
                        group["reasons"].append(reason)
                    if rule.rid not in group["rules"]:
                        group["rules"].append(rule.rid)

        file_set = {row.path for row in platform_files}
        commit_shas = rev_list(base["commit"], head)
        related = [
            commit
            for commit in all_commits
            if commit["sha"] in commit_shas and file_set.intersection(commit["files"])
        ]
        related.sort(key=lambda c: (c["date"], c["sha"]), reverse=True)

        platform_rows.append(
            {
                "key": key,
                "label": meta["label"],
                "order": meta["order"],
                "base": base,
                "files": [
                    {"status": row.status, "path": row.path} for row in platform_files
                ],
                "commits": related,
                "actions": list(actions.values()),
                "rules": sorted(matched_rules),
                "verify": list(meta.get("verify") or []),
            }
        )

    policy_since = cfg["trailer"].get("enforce_since")

    def touches_deploy_path(files: list[str]) -> bool:
        for path in files:
            matches = classify_cached(path)
            if matches:  # 忽略与未归类都不算
                return True
        return False

    trailer_warnings = []
    for commit in window_commits:
        if policy_since and commit["date"] < str(policy_since):
            continue
        if commit["deploy"]:
            continue
        if touches_deploy_path(commit["files"]):
            trailer_warnings.append(commit)

    return {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "snapshot_warnings": _snapshot_warnings,
        "anchor": {
            "id": anchor.get("id"),
            "kind": anchor.get("kind"),
            "deployed_at": anchor.get("deployed_at"),
            "commit": anchor_commit,
            "title": anchor.get("title"),
            "source": anchor.get("source"),
        },
        "head": head_meta,
        "window": {
            "base": window_base,
            "since": args.since,
            "anchored": window_base == anchor_commit,
            "commits": len(window_commits),
            "files": len(window_files),
        },
        "platforms": platform_rows,
        "unclassified": [
            {"status": row.status, "path": row.path} for row in unclassified
        ],
        "dirty": {
            "files": dirty_matched,
            "unclassified": dirty_unclassified,
        },
        "trailer_policy": {
            "key": cfg["trailer"].get("key", "Deploy"),
            "enforce_since": policy_since,
        },
        "trailer_warnings": trailer_warnings,
    }


# ─────────────────────────── rendering ───────────────────────────


def fmt_base(base: dict[str, Any]) -> str:
    if base.get("fallback"):
        return f"回退到锚点 `{short(base['commit'])}`（该端无部署快照）"
    when = str(base.get("deployed_at") or "")
    if when:
        when = when.replace("T", " ")[:16]
        return f"{base['snapshot_id']}（{when}）"
    return str(base["snapshot_id"])


def render_md(
    result: dict[str, Any], max_commits: int, max_files: int, full: bool
) -> str:
    lines: list[str] = []
    anchor = result["anchor"]
    head = result["head"]
    window = result["window"]

    lines.append("# 待部署清单 · 自上次发版")
    lines.append("")
    lines.append(
        "> 生成：`{}` · 工具：`tools/release/impact.py` · 规则：`deploy/release_impact.yaml`".format(
            result["generated_at"]
        )
    )
    lines.append("")
    lines.append(
        f"- 锚点：**{anchor['id']}**（{anchor['kind']}，{anchor['deployed_at']}，"
        f"`{short(anchor['commit'])}`，来源 `{anchor['source']}`）"
    )
    lines.append(
        f"- 目标：`{short(head['commit'])}` {head['date']} {head['subject']}"
    )
    window_note = (
        ""
        if window.get("anchored", True)
        else f"；手工基线 `--since {window.get('since')}`"
    )
    lines.append(
        f"- 窗口：**{window['commits']}** 提交 / **{window['files']}** 文件"
        f"（基线 `{short(window['base'])}`{window_note}）"
    )
    lines.append("")

    lines.append("## 平台基线")
    lines.append("")
    lines.append("| 平台 | 已部署基线 | 基线提交 | 待部署文件 | 相关提交 |")
    lines.append("|---|---|---|---|---|")
    for plat in result["platforms"]:
        lines.append(
            "| {} | {} | `{}` | {} | {} |".format(
                plat["label"],
                fmt_base(plat["base"]),
                short(plat["base"]["commit"]),
                len(plat["files"]),
                len(plat["commits"]),
            )
        )
    lines.append("")
    lines.append(
        "> 「待部署」= 该端基线之后改到、且规则表判定属于该端的路径。"
        "共享 crate 会同时出现在多端，这是有意的扇出，不是重复计数。"
        "顶部窗口统计以完整发版锚点为基准；各端实际待部署以本表基线为准。"
    )
    lines.append("")
    if result["dirty"]["files"]:
        lines.append(
            f"> ⚠️ 工作区另有 **{len(result['dirty']['files'])}** 个部署相关文件未提交，"
            "**未计入上表**；发版前必须先提交或确认丢弃。"
        )
        lines.append("")

    active = [p for p in result["platforms"] if p["files"] or p["actions"]]
    if not active:
        lines.append("## 结论")
        lines.append("")
        lines.append("**各平台均无待部署变更。**")
        lines.append("")

    for plat in active:
        lines.append(f"## {plat['label']}")
        lines.append("")
        lines.append(
            f"待部署文件 **{len(plat['files'])}** · 相关提交 **{len(plat['commits'])}**"
        )
        lines.append("")

        lines.append("### 需要动作")
        lines.append("")
        if not plat["actions"]:
            lines.append("- （无匹配动作；检查规则表是否缺该端映射）")
        else:
            for idx, action in enumerate(plat["actions"], 1):
                lines.append(
                    f"{idx}. **{action['label']}**（步骤 `{plat['key']}.{action['step']}`）"
                )
                if action["requires"]:
                    lines.append("   - 前置：" + " / ".join(action["requires"]))
                details: list[str] = []
                for reason in action["reasons"]:
                    if reason["detail"] not in details:
                        details.append(reason["detail"])
                if details:
                    lines.append("   - 触发：" + "；".join(details))
        lines.append("")

        if plat["verify"]:
            lines.append("### 验证")
            lines.append("")
            for cmd in plat["verify"]:
                lines.append(f"- `{cmd}`")
            lines.append("")

        if plat["commits"]:
            shown = plat["commits"] if full else plat["commits"][:max_commits]
            lines.append(f"### 相关提交（{len(plat['commits'])}）")
            lines.append("")
            for commit in shown:
                deploy = (
                    " · Deploy: " + ",".join(commit["deploy"])
                    if commit.get("deploy")
                    else ""
                )
                lines.append(
                    f"- `{short(commit['sha'])}` {commit['date']} {commit['subject']}{deploy}"
                )
            if not full and len(plat["commits"]) > len(shown):
                lines.append(
                    f"- …另有 {len(plat['commits']) - len(shown)} 条（`--full` 展开）"
                )
            lines.append("")

        if plat["files"]:
            shown_files = plat["files"] if full else plat["files"][:max_files]
            lines.append(f"### 变更文件（{len(plat['files'])}）")
            lines.append("")
            for row in shown_files:
                lines.append(f"- `{row['status']}` `{row['path']}`")
            if not full and len(plat["files"]) > len(shown_files):
                lines.append(
                    f"- …另有 {len(plat['files']) - len(shown_files)} 个（`--full` 展开）"
                )
            lines.append("")

    dirty = result["dirty"]
    if dirty["files"] or dirty["unclassified"]:
        lines.append("## 工作区未提交（未计入上表）")
        lines.append("")
        lines.append(
            "这些文件尚未进入 git 历史；脚本无法判断它们是否会被带进本次构建，"
            "发版前必须归位（提交或确认丢弃）。"
        )
        lines.append("")
        for entry in dirty["files"]:
            targets = "；".join(
                f"{plat}: {', '.join(steps)}"
                for plat, steps in entry["platforms"].items()
            )
            lines.append(f"- `{entry['status']}` `{entry['path']}` → {targets}")
        for entry in dirty["unclassified"]:
            lines.append(
                f"- `{entry['status']}` `{entry['path']}` → **未归类**（补规则或 ignore）"
            )
        lines.append("")

    lines.append("## 未归类路径")
    lines.append("")
    if result["unclassified"]:
        lines.append(
            f"**{len(result['unclassified'])} 条路径没有任何规则命中**——"
            "要么补 `deploy/release_impact.yaml`，要么加入 `ignore`。"
        )
        lines.append("")
        for row in result["unclassified"]:
            lines.append(f"- `{row['status']}` `{row['path']}`")
    else:
        lines.append("无。所有变更路径均已归类或显式忽略。")
    lines.append("")

    lines.append("## Deploy trailer")
    lines.append("")
    policy = result["trailer_policy"]
    lines.append(
        f"强制起点：`{policy['enforce_since']}`（此前的历史提交不追责）；"
        f"声明的 key：`{policy['key']}`。"
    )
    lines.append("")
    if result["trailer_warnings"]:
        lines.append(
            f"**{len(result['trailer_warnings'])} 条提交改了部署相关路径但未声明**："
        )
        lines.append("")
        for commit in result["trailer_warnings"]:
            lines.append(
                f"- `{short(commit['sha'])}` {commit['date']} {commit['subject']}"
            )
    else:
        lines.append("无缺失。")
    lines.append("")

    ordered = [p for p in result["platforms"] if p["files"]]
    if ordered:
        lines.append("## 建议执行顺序")
        lines.append("")
        lines.append(" → ".join(p["label"] for p in ordered))
        lines.append("")
        lines.append(
            "> 服务端含迁移时先备份 + canary；客户端在服务端契约稳定后再发。"
        )
        lines.append("")

    return "\n".join(lines)


def render_summary(result: dict[str, Any]) -> str:
    anchor = result["anchor"]
    window = result["window"]
    if window.get("anchored", True):
        head_line = "自 {}（{}）以来：{} 提交 / {} 文件（各端基线见下表）".format(
            anchor["id"], short(anchor["commit"]), window["commits"], window["files"]
        )
    else:
        head_line = "自基线 `{}`（手工 --since {}）以来：{} 提交 / {} 文件".format(
            short(window["base"]),
            window.get("since"),
            window["commits"],
            window["files"],
        )
    lines = [
        head_line,
        "",
        "| 平台 | 基线 | 待部署文件 | 主要动作 |",
        "|---|---|---|---|",
    ]
    for plat in result["platforms"]:
        labels = "；".join(a["label"] for a in plat["actions"]) or "—"
        if len(labels) > 60:
            labels = labels[:57] + "…"
        lines.append(
            "| {} | `{}` | {} | {} 类：{} |".format(
                plat["label"],
                short(plat["base"]["commit"]),
                len(plat["files"]),
                len(plat["actions"]),
                labels,
            )
        )
    lines.append("")
    lines.append(
        "未归类 {} 条 · Deploy 缺失 {} 条（起点 {}）".format(
            len(result["unclassified"]),
            len(result["trailer_warnings"]),
            result["trailer_policy"]["enforce_since"],
        )
    )
    if result["dirty"]["files"]:
        lines.append(
            "⚠️ 工作区未提交：{} 个部署相关文件（未计入上表）".format(
                len(result["dirty"]["files"])
            )
        )
    return "\n".join(lines)


def explain(path: str, cfg: dict[str, Any]) -> str:
    matches = classify(path, cfg)
    lines = [f"路径：{path}", ""]
    if matches is None:
        lines.append("结果：被 ignore 命中（不参与部署判定）")
        for pat in cfg["ignore"]:
            if pat.match(path):
                lines.append(f"  - {pat.pattern}")
        return "\n".join(lines)
    if not matches:
        lines.append("结果：**未归类**（必须补规则或加入 ignore）")
        return "\n".join(lines)
    lines.append("结果：命中以下规则")
    for rule in matches:
        lines.append(f"- `{rule.rid}`")
        for plat, spec in rule.actions.items():
            for step in spec["steps"]:
                step_cfg = cfg["steps"].get(f"{plat}.{step}", {})
                label = step_cfg.get("label") or spec.get("detail") or step
                req = " / ".join(step_cfg.get("requires") or [])
                suffix = f"（前置：{req}）" if req else ""
                detail = f" · {spec['detail']}" if spec.get("detail") else ""
                lines.append(
                    f"    - {cfg['platforms'][plat]['label']} · {label}"
                    f"（`{plat}.{step}`）{detail}{suffix}"
                )
    return "\n".join(lines)


def validate_output(cfg: dict[str, Any], snapshots: list[dict[str, Any]]) -> int:
    errors, warnings = validate_snapshots(snapshots, cfg)
    if warnings:
        print("快照告警（不阻塞）：")
        for warn in warnings:
            print(f"  ⚠ {warn}")
    if errors:
        print("快照校验失败：")
        for err in errors:
            print(f"  - {err}")
        return 5

    print(f"规则表：{CONFIG_PATH.relative_to(ROOT)}")
    print(
        f"  平台 {len(cfg['platforms'])} 个 · 规则 {len(cfg['rules'])} 条 · "
        f"部署步骤 {len(cfg['steps'])} 个 · ignore {len(cfg['ignore'])} 条"
    )
    print(f"快照：{snapshots_dir(cfg).relative_to(ROOT)}（{len(snapshots)} 条）")
    for snap in snapshots:
        comps = ", ".join(
            f"{k}={short(str(v.get('commit')))}"
            for k, v in (snap.get("components") or {}).items()
            if isinstance(v, dict) and v.get("deployed") is not False
        )
        print(
            "  - {} [{}] {} {} {}".format(
                snap["id"],
                snap["kind"],
                snap["deployed_at"],
                snap["release_commit"][:9],
                f"({comps})" if comps else "",
            )
        )
    print("OK")
    return 0


# ─────────────────────────── main ───────────────────────────


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="推导自上次发版以来各平台的待部署项（ADR-232）"
    )
    parser.add_argument("--since", help="手工指定统一基线（ref / 短 sha / 日期）")
    parser.add_argument("--release", help="指定发版快照 id（默认最新 kind=full）")
    parser.add_argument("--head", default="HEAD", help="目标提交（默认 HEAD）")
    parser.add_argument(
        "--format", choices=["md", "json", "summary"], default="md", help="输出格式"
    )
    parser.add_argument("--full", action="store_true", help="不截断提交/文件列表")
    parser.add_argument(
        "--max-commits", type=int, default=DEFAULT_MAX_COMMITS, help="每端提交数上限"
    )
    parser.add_argument(
        "--max-files", type=int, default=DEFAULT_MAX_FILES, help="每端文件数上限"
    )
    parser.add_argument("--explain", metavar="PATH", help="解释某路径命中哪些规则")
    parser.add_argument("--validate", action="store_true", help="只校验快照与规则表")
    parser.add_argument("--check", action="store_true", help="未归类/缺 trailer 时非零退出")
    return parser


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:
            pass

    args = build_parser().parse_args(argv)

    try:
        cfg = load_config()
        snapshots = load_snapshots(cfg)

        if args.validate:
            return validate_output(cfg, snapshots)

        if args.explain:
            print(explain(args.explain.replace("\\", "/"), cfg))
            return 0

        result = build_result(args)
    except ConfigError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 5 if "快照校验失败" in str(exc) else 4
    except GitError as exc:
        print(f"GIT ERROR: {exc}", file=sys.stderr)
        return 4

    if args.format == "json":
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif args.format == "summary" or args.check:
        if result.get("snapshot_warnings"):
            print("快照告警（不阻塞）：")
            for warn in result["snapshot_warnings"]:
                print(f"  ⚠ {warn}")
            print()
        print(render_summary(result))
    else:
        print(render_md(result, args.max_commits, args.max_files, args.full))

    if args.check:
        if result["unclassified"]:
            print("\n未归类路径：")
            for row in result["unclassified"]:
                print(f"  - {row['path']}")
        if result["trailer_warnings"]:
            print("\n缺 Deploy trailer：")
            for commit in result["trailer_warnings"]:
                print(f"  - {short(commit['sha'])} {commit['subject']}")
        if result["unclassified"]:
            return 2
        if result["trailer_warnings"]:
            return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
