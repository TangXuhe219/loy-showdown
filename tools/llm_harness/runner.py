#!/usr/bin/env python3
"""Offline LLM harness teacher runner (ADR-530 A0/A1; `harness_tools/v1`).

- Spawns `llm_harness_bridge` (Rust observed tool bridge); the runner only orchestrates
  prompts / BYOK LLM calls / budget / trajectory accounting. No battle logic here
  (L1-003 / L1-018).
- All model inputs come from observed tool outputs + public prior summary; the runner
  never reads frozen source_games / oracle.
- `--mock` runs a deterministic no-network smoke test (first legal action after one
  `state_projection` and one `belief_worlds` call) to validate the bridge/loop/trajectory.

Trajectory schema: `harness_trajectory/v1` (one JSON object per line).
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import re
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

SCHEMA = "harness_trajectory/v1"
ALLOWED_TOOLS = {
    "state_projection",
    "belief_worlds",
    "evaluate_actions",
    "engine_simulate",
    "evaluation",
    "rule_codex",
    "legal_actions",
}
TOOL_ARG_KEYS = {"k", "seed", "iterations", "rollout_turns", "kind", "name"}
# SSRF guard: only HTTPS + explicit public BYOK hosts (extend here for other providers).
ALLOWED_ENDPOINT_HOSTS = {
    "api.openai.com",
    "api.xiaomimimo.com",
    "api.deepseek.com",
    "dashscope.aliyuncs.com",
    "open.bigmodel.cn",
    "api.moonshot.cn",
    "api.siliconflow.cn",
    "ark.cn-beijing.volces.com",
    "api.minimax.chat",
    "api.stepfun.com",
}


def validate_endpoint(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme != "https":
        raise SystemExit(f"endpoint 必须是 https: {url}")
    host = parsed.hostname or ""
    if host not in ALLOWED_ENDPOINT_HOSTS:
        raise SystemExit(f"endpoint 主机不在 BYOK 白名单内: {host}")
    if parsed.username or parsed.password:
        raise SystemExit("endpoint 不得包含凭证")
    if parsed.port not in (None, 443):
        raise SystemExit(f"endpoint 端口不允许: {parsed.port}")
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise SystemExit(f"endpoint 解析失败: {host} ({exc})")
    if not infos:
        raise SystemExit(f"endpoint 解析为空: {host}")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise SystemExit(f"endpoint 解析到非公网地址: {host} -> {ip}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        raise urllib.error.HTTPError(req.full_url, code, f"redirect blocked: {newurl}", headers, fp)


def sha256_json(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def parse_json_object(text: str) -> dict[str, Any] | None:
    """Extract the first JSON object from a model reply (strip code fences / prose)."""
    if not text:
        return None
    s = text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    try:
        v = json.loads(s)
        return v if isinstance(v, dict) else None
    except Exception:
        pass
    start = s.find("{")
    while start != -1:
        depth = 0
        in_str = False
        esc = False
        for i in range(start, len(s)):
            ch = s[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        v = json.loads(s[start : i + 1])
                        if isinstance(v, dict):
                            return v
                    except Exception:
                        pass
                    break
        start = s.find("{", start + 1)
    return None


class BridgeClient:
    def __init__(self, bridge: str, bundle: str, db: str, prior: str | None) -> None:
        cmd = [bridge, "--bundle", bundle, "--db", db]
        if prior:
            cmd += ["--prior", prior]
        self.proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.seq = 0

    def call(self, tool: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
        args = args or {}
        self.seq += 1
        req: dict[str, Any] = {"id": self.seq, "tool": tool}
        for k, v in args.items():
            if v is not None:
                req[k] = v
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            err = ""
            if self.proc.stderr is not None:
                try:
                    err = self.proc.stderr.read()
                except Exception:
                    err = ""
            raise RuntimeError(f"bridge exited unexpectedly: {err[-800:]}")
        resp = json.loads(line)
        if not resp.get("ok"):
            raise RuntimeError(f"bridge error: {resp.get('error')}")
        return resp

    def close(self) -> None:
        try:
            if self.proc.poll() is None:
                self.call("shutdown", {})
        except Exception:
            pass
        try:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass


def chat_completion(
    endpoint: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float,
    max_tokens: int,
    timeout_s: float,
    *,
    max_tokens_field: str = "max_tokens",
    thinking: str = "off",
) -> tuple[str, dict[str, Any]]:
    validate_endpoint(endpoint)
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        max_tokens_field: max_tokens,
        "stream": False,
    }
    # MiMo v2.6 (and compatible Xiaomi endpoints) use extra_body thinking disabled to
    # avoid reasoning tokens / empty content in JSON-only teacher turns.
    if thinking == "disabled":
        payload["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        method="POST",
    )
    opener = urllib.request.build_opener(_NoRedirect())
    with opener.open(req, timeout=timeout_s) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    content = body["choices"][0]["message"]["content"]
    usage = body.get("usage") or {}
    return str(content), usage


def fnv1a64_bytes(data: bytes) -> int:
    # Mirrors self-play manifest::fnv1a64: non-standard prime ((1<<44)|435),
    # same as build.rs FNV_MUL, not the standard FNV prime (2^40 + 435).
    h = 0xCBF29CE484222325
    prime = (1 << 44) | 435
    for b in data:
        h ^= b
        h = (h * prime) & 0xFFFFFFFFFFFFFFFF
    return h


def derive_belief_seed(base_seed: int, decision_id: str, iterations: int, k: int) -> int:
    """Mirror self-play advisor_eval belief arm seed derivation (`derive_seed("arm", ...)`)."""
    key = f"arm:{base_seed}:belief_{iterations}_k{k}-{decision_id}"
    return fnv1a64_bytes(key.encode("utf-8"))


def estimate_cost(usage: dict[str, Any], usd_in: float, usd_out: float) -> float:
    tokens_in = float(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    tokens_out = float(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    return tokens_in / 1000.0 * usd_in + tokens_out / 1000.0 * usd_out


def load_decision_ids(args: argparse.Namespace) -> list[str]:
    ids: list[str] = []
    if args.decision_ids:
        ids += [x.strip() for x in args.decision_ids.split(",") if x.strip()]
    if args.decision_ids_file:
        ids += [
            line.strip()
            for line in Path(args.decision_ids_file).read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    if not ids:
        raise SystemExit("必须提供 --decision-ids 或 --decision-ids-file")
    return ids


def run_one(
    decision_id: str,
    args: argparse.Namespace,
    bridge: BridgeClient,
    ping: dict[str, Any],
    system_prompt: str,
    base_seed: int | None,
    prompt_version: str,
    prompt_sha256: str,
) -> dict[str, Any]:
    t0 = time.time()
    errors: list[str] = []
    retries = 0
    tool_calls: list[dict[str, Any]] = []
    raw_responses: list[str] = []
    messages: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]
    usage_totals = {"prompt_tokens": 0, "completion_tokens": 0}
    budget_exceeded = False
    simulate_calls = 0

    def call_tool(tool: str, targs: dict[str, Any]) -> dict[str, Any]:
        nonlocal simulate_calls
        st = time.time()
        before = sha256_json(targs)
        args2: dict[str, Any] = {"decision_id": decision_id}
        if tool == "belief_worlds":
            args2["k"] = int(targs.get("k", 3))
            args2["seed"] = (
                derive_belief_seed(base_seed, decision_id, 500, args2["k"])
                if base_seed is not None
                else int(targs.get("seed", 42))
            )
        elif tool == "state_projection":
            pass
        elif tool in ("evaluate_actions", "engine_simulate", "evaluation"):
            tool = "evaluate_actions"
            simulate_calls += 1
            args2["iterations"] = int(targs.get("iterations", 100))
            args2["rollout_turns"] = int(targs.get("rollout_turns", 20))
            args2["k"] = int(targs.get("k", 1))
            args2["seed"] = (
                derive_belief_seed(base_seed, decision_id, args2["iterations"], args2["k"])
                if base_seed is not None
                else int(targs.get("seed", 0))
            )
        elif tool == "rule_codex":
            if targs.get("kind") is not None:
                args2["kind"] = str(targs["kind"])
            if targs.get("name") is not None:
                args2["name"] = str(targs["name"])
        elif tool == "legal_actions":
            pass
        else:
            raise RuntimeError(f"tool not allowed: {tool}")
        resp = bridge.call(tool, args2)
        result = resp.get("result")
        tool_calls.append(
            {
                "tool": tool,
                "args": targs,
                "bridge_args": args2,
                "args_sha256": before,
                "result_sha256": sha256_json(result),
                "latency_ms": round((time.time() - st) * 1000, 2),
                "ok": True,
            }
        )
        return result

    try:
        proj = call_tool("state_projection", {})
    except Exception as e:
        return {
            "schema": SCHEMA,
            "decision_id": decision_id,
            "ok": False,
            "error": f"state_projection failed: {e}",
            "errors": [str(e)],
            "latency_ms": round((time.time() - t0) * 1000, 2),
        }
    legal_ids = [a.get("action_id") for a in (proj.get("legal_actions") or []) if a.get("action_id")]
    messages.append(
        {
            "role": "user",
            "content": (
                f"decision_id={decision_id}\n"
                f"state_projection (observed only):\n{json.dumps(proj, ensure_ascii=False)}\n\n"
                "请先用工具（如需）再给出最终 JSON 选择；不要输出额外文字。"
            ),
        }
    )

    chosen: str | None = None
    reason = ""
    invalid = False
    if args.mock:
        try:
            call_tool("belief_worlds", {"k": 1})
        except Exception as e:
            errors.append(f"mock belief_worlds: {e}")
        chosen = legal_ids[0] if legal_ids else None
        raw_responses.append(json.dumps({"action_id": chosen, "reason": "mock"}, ensure_ascii=False))
    else:
        if not args.api_key:
            errors.append("missing API key")
            invalid = True
            return _trajectory(
                decision_id, proj, legal_ids, tool_calls, raw_responses, None, False, errors,
                retries, usage_totals, time.time() - t0, ping, args, invalid, budget_exceeded,
                prompt_version, prompt_sha256,
            )
        max_rounds = max(0, args.max_tool_rounds)
        for round_idx in range(max_rounds + 1):
            if round_idx == max_rounds and not budget_exceeded:
                messages.append(
                    {
                        "role": "user",
                        "content": "工具轮次已达上限。现在只输出最终 JSON：{\"action_id\":\"...\",\"reason\":\"...\"}，不要再调用工具。",
                    }
                )
            content = ""
            for attempt in range(3):
                try:
                    content, usage = chat_completion(
                        args.endpoint,
                        args.api_key,
                        args.model,
                        messages,
                        args.temperature,
                        args.max_tokens,
                        args.timeout_s,
                        max_tokens_field=args.max_tokens_field,
                        thinking=args.thinking,
                    )
                    usage_totals["prompt_tokens"] += int(
                        usage.get("prompt_tokens") or usage.get("input_tokens") or 0
                    )
                    usage_totals["completion_tokens"] += int(
                        usage.get("completion_tokens") or usage.get("output_tokens") or 0
                    )
                    if args.budget_usd is not None:
                        used = estimate_cost(usage_totals, args.usd_in, args.usd_out)
                        if used > args.budget_usd:
                            budget_exceeded = True
                    break
                except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as e:
                    errors.append(f"llm attempt {attempt + 1}: {e}")
                    retries += 1
                    if attempt == 2:
                        content = ""
                    time.sleep(min(2 * (attempt + 1), 6))
            if not content:
                errors.append("llm returned empty after retries")
                invalid = True
                break
            raw_responses.append(content[:4000])
            obj = parse_json_object(content)
            if obj is None:
                messages.append({"role": "assistant", "content": content})
                messages.append({"role": "user", "content": "回复必须是单个 JSON 对象：工具调用或最终 action_id。"})
                continue
            if obj.get("action_id") is not None:
                chosen = str(obj.get("action_id"))
                reason = str(obj.get("reason") or "")[:300]
                break
            tool = obj.get("tool")
            if isinstance(tool, str) and tool in ALLOWED_TOOLS:
                targs = obj.get("args") if isinstance(obj.get("args"), dict) else {}
                targs = {k: v for k, v in targs.items() if k in TOOL_ARG_KEYS}
                if tool in ("evaluate_actions", "engine_simulate", "evaluation"):
                    if simulate_calls >= args.max_simulate_calls or budget_exceeded:
                        budget_exceeded = True
                        messages.append({"role": "assistant", "content": content})
                        messages.append({"role": "user", "content": "工具预算已用尽，请直接输出最终 JSON action_id。"})
                        continue
                try:
                    result = call_tool(tool, targs)
                    messages.append({"role": "assistant", "content": content})
                    payload = json.dumps(result, ensure_ascii=False)
                    if len(payload) > args.max_tool_result_chars:
                        payload = payload[: args.max_tool_result_chars] + "...(truncated)"
                    messages.append({"role": "user", "content": f"tool_result({tool}):\n{payload}"})
                except Exception as e:
                    errors.append(f"tool {tool}: {e}")
                    messages.append({"role": "assistant", "content": content})
                    messages.append({"role": "user", "content": f"tool_error: {e}"})
                continue
            messages.append({"role": "assistant", "content": content})
            messages.append({"role": "user", "content": "只允许白名单工具或最终 action_id；请重试。"})
            if round_idx == max_rounds:
                invalid = True
                break

    if chosen is not None and chosen not in legal_ids:
        errors.append(f"chosen action_id not in legal_actions: {chosen}")
        invalid = True
    if chosen is None:
        invalid = True
    return _trajectory(
        decision_id,
        proj,
        legal_ids,
        tool_calls,
        raw_responses,
        {"action_id": chosen, "reason": reason} if chosen is not None else None,
        bool(chosen in legal_ids) and not invalid,
        errors,
        retries,
        usage_totals,
        time.time() - t0,
        ping,
        args,
        invalid,
        budget_exceeded,
        prompt_version,
        prompt_sha256,
    )


def _trajectory(
    decision_id: str,
    proj: dict[str, Any],
    legal_ids: list[str],
    tool_calls: list[dict[str, Any]],
    raw_responses: list[str],
    parsed: dict[str, Any] | None,
    valid: bool,
    errors: list[str],
    retries: int,
    usage: dict[str, Any],
    elapsed_s: float,
    ping: dict[str, Any],
    args: argparse.Namespace,
    invalid: bool,
    budget_exceeded: bool,
    prompt_version: str,
    prompt_sha256: str,
) -> dict[str, Any]:
    snap = (proj.get("snapshot") or {}) if isinstance(proj, dict) else {}
    ident = snap.get("identity") or {}
    return {
        "schema": SCHEMA,
        "decision_id": decision_id,
        "decision_kind": ident.get("decision_kind"),
        "turn": proj.get("turn") if isinstance(proj, dict) else None,
        "side": proj.get("side") if isinstance(proj, dict) else None,
        "state_projection_sha256": sha256_json(proj),
        "snapshot_hash": snap.get("snapshot_hash"),
        "legal_actions_count": len(legal_ids),
        "legal_actions": legal_ids,
        "prior_version": ping.get("prior_version"),
        "engine_source_hash": ping.get("engine_source_hash"),
        "binary_engine_source_hash": ping.get("binary_engine_source_hash"),
        "binary_git_rev": ping.get("binary_git_rev"),
        "model": "mock" if args.mock else args.model,
        "prompt_version": prompt_version,
        "prompt_sha256": prompt_sha256,
        "temperature": args.temperature,
        "thinking": args.thinking,
        "tool_calls": tool_calls,
        "tool_calls_count": len(tool_calls),
        "raw_responses": raw_responses,
        "parsed": parsed,
        "valid": valid,
        "invalid": invalid,
        "budget_exceeded": budget_exceeded,
        "errors": errors,
        "retries": retries,
        "tokens": {
            "prompt_tokens": usage.get("prompt_tokens", 0),
            "completion_tokens": usage.get("completion_tokens", 0),
        },
        "cost_usd_estimate": estimate_cost(usage, args.usd_in, args.usd_out),
        "latency_ms": round(elapsed_s * 1000, 2),
        "mock": bool(args.mock),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--bridge", required=True, help="llm_harness_bridge binary path")
    ap.add_argument("--bundle", required=True, help="advisor_frozen/v1 bundle JSON")
    ap.add_argument("--db", required=True, help="seed sqlite DB")
    ap.add_argument("--prior", default=None, help="optional prior bundle JSON (default: none)")
    ap.add_argument("--decision-ids", default="")
    ap.add_argument("--decision-ids-file", default="")
    ap.add_argument("--out", required=True, help="harness_trajectory/v1 JSONL output")
    ap.add_argument("--prompt", default=str(Path(__file__).resolve().parent / "prompts" / "teacher_v1.md"))
    ap.add_argument(
        "--endpoint",
        default=os.environ.get("LLM_HARNESS_ENDPOINT", "https://api.openai.com/v1/chat/completions"),
    )
    ap.add_argument("--model", default=os.environ.get("LLM_HARNESS_MODEL", "mock"))
    ap.add_argument("--api-key-env", default="OPENAI_API_KEY")
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--max-tokens", type=int, default=1024)
    ap.add_argument(
        "--max-tokens-field",
        default=os.environ.get("LLM_HARNESS_MAX_TOKENS_FIELD", "max_tokens"),
        choices=["max_tokens", "max_completion_tokens"],
        help="request field name for output token cap (MiMo uses max_completion_tokens)",
    )
    ap.add_argument("--timeout-s", type=float, default=120.0)
    ap.add_argument("--max-tool-rounds", type=int, default=6)
    ap.add_argument("--max-simulate-calls", type=int, default=2)
    ap.add_argument("--max-tool-result-chars", type=int, default=12000)
    ap.add_argument("--thinking", default="off")
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--budget-usd", type=float, default=None)
    ap.add_argument("--usd-in", type=float, default=float(os.environ.get("LLM_HARNESS_USD_PER_1K_IN", "0")))
    ap.add_argument("--usd-out", type=float, default=float(os.environ.get("LLM_HARNESS_USD_PER_1K_OUT", "0")))
    ap.add_argument("--mock", action="store_true", help="offline deterministic smoke (no network)")
    args = ap.parse_args()
    args.api_key = "" if args.mock else os.environ.get(args.api_key_env, "")
    if not args.mock:
        if not args.api_key:
            raise SystemExit(f"缺少 API key：设置环境变量 {args.api_key_env}（或使用 --mock 做离线 smoke）")
        validate_endpoint(args.endpoint)
    prompt_path = Path(args.prompt)
    if not prompt_path.is_file():
        raise SystemExit(f"prompt file missing: {prompt_path}")
    system_prompt = prompt_path.read_text(encoding="utf-8")
    prompt_version = prompt_path.stem
    prompt_sha256 = hashlib.sha256(system_prompt.encode("utf-8")).hexdigest()
    decision_ids = load_decision_ids(args)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    bridge = BridgeClient(args.bridge, args.bundle, args.db, args.prior)
    try:
        ping = bridge.call("ping", {}).get("result", {})
        with out_path.open("w", encoding="utf-8") as f:
            n_ok = 0
            for did in decision_ids:
                rec = run_one(
                    did, args, bridge, ping, system_prompt, args.seed, prompt_version, prompt_sha256
                )
                f.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
                f.flush()
                if rec.get("valid"):
                    n_ok += 1
            print(
                json.dumps(
                    {"schema": SCHEMA, "decisions": len(decision_ids), "valid": n_ok, "out": str(out_path)},
                    ensure_ascii=False,
                )
            )
    finally:
        bridge.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
