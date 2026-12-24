#!/usr/bin/env python3
"""Whole-game LLM harness worker (A1 P-G2 feasibility; Rust live game ↔ Python LLM).

Spawned by `core/self-play/src/bin/llm_harness_game.rs` (one process per game/thread).
Rust sends `{"type":"decision", ...}`; this worker runs the same teacher prompt/tool loop
as `runner.py` and talks to the live Rust agent over JSONL:
  worker -> Rust: {"type":"tool","id":N,"tool":"evaluate_actions","args":{...}}
  Rust -> worker: {"type":"tool_result","id":N,"ok":true,"result":...}
  worker -> Rust: {"type":"choose","action_id":"..."}
Trajectory rows are appended to `--log` (`harness_trajectory/v1` compatible).

BYOK config is read only from environment variables; no credentials are logged or stored.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from runner import (  # noqa: E402
    ALLOWED_TOOLS,
    SCHEMA,
    TOOL_ARG_KEYS,
    chat_completion,
    derive_belief_seed,
    estimate_cost,
    parse_json_object,
    sha256_json,
    validate_endpoint,
)

FINAL_MSG = '工具轮次已达上限。现在只输出最终 JSON：{"action_id":"...","reason":"..."}，不要再调用工具。'
RETRY_MSG = "回复必须是单个 JSON 对象：工具调用或最终 action_id。"
ONLY_MSG = "只允许白名单工具或最终 action_id；请重试。"
BUDGET_MSG = "工具预算已用尽，请直接输出最终 JSON action_id。"


class Worker:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.prompt_path = Path(args.prompt)
        self.system_prompt = self.prompt_path.read_text(encoding="utf-8")
        self.prompt_version = self.prompt_path.stem
        self.prompt_sha256 = hashlib.sha256(self.system_prompt.encode("utf-8")).hexdigest()
        self.endpoint = os.environ.get(
            "LLM_HARNESS_ENDPOINT", "https://api.openai.com/v1/chat/completions"
        )
        self.model = os.environ.get("LLM_HARNESS_MODEL", "")
        if not self.model:
            raise SystemExit("缺少 LLM_HARNESS_MODEL 环境变量")
        self.api_key = os.environ.get(args.api_key_env, "")
        if not self.api_key:
            raise SystemExit(f"缺少 API key 环境变量 {args.api_key_env}")
        validate_endpoint(self.endpoint)
        self.thinking = os.environ.get("LLM_HARNESS_THINKING", "off")
        self.max_tokens_field = os.environ.get(
            "LLM_HARNESS_MAX_TOKENS_FIELD", "max_tokens"
        )
        self.usd_in = float(os.environ.get("LLM_HARNESS_USD_PER_1K_IN", "0.00014"))
        self.usd_out = float(os.environ.get("LLM_HARNESS_USD_PER_1K_OUT", "0.00028"))
        self.timeout_s = float(os.environ.get("LLM_HARNESS_TIMEOUT_S", "180"))
        self.log_path = Path(args.log)
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self.seq = 0
        self.conn_id: int | None = None
        self.decision_id: str | None = None
        self.base_seed: int | None = None
        self.tool_calls: list[dict[str, Any]] = []
        self.simulate_calls = 0

    def write_line(self, value: dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")
        sys.stdout.flush()

    def read_line(self) -> dict[str, Any]:
        line = sys.stdin.readline()
        if not line:
            raise RuntimeError("Rust agent closed stdin")
        return json.loads(line)

    def call_tool(self, tool: str, targs: dict[str, Any]) -> dict[str, Any]:
        self.seq += 1
        before = sha256_json(targs)
        args2: dict[str, Any] = {"decision_id": self.decision_id}
        if tool == "belief_worlds":
            args2["k"] = int(targs.get("k", 3))
            args2["seed"] = (
                derive_belief_seed(self.base_seed, self.decision_id or "", 500, args2["k"])
                if self.base_seed is not None
                else int(targs.get("seed", 42))
            )
        elif tool == "state_projection":
            pass
        elif tool in ("evaluate_actions", "engine_simulate", "evaluation"):
            tool = "evaluate_actions"
            self.simulate_calls += 1
            args2["iterations"] = int(targs.get("iterations", 100))
            args2["rollout_turns"] = int(targs.get("rollout_turns", 20))
            args2["k"] = int(targs.get("k", 1))
            args2["seed"] = (
                derive_belief_seed(
                    self.base_seed, self.decision_id or "", args2["iterations"], args2["k"]
                )
                if self.base_seed is not None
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
        st = time.time()
        self.conn_id = self.seq
        self.write_line({"type": "tool", "id": self.seq, "tool": tool, "args": args2})
        resp = self.read_line()
        if resp.get("type") != "tool_result" or resp.get("id") != self.seq:
            raise RuntimeError(f"unexpected tool response: {resp}")
        ok = bool(resp.get("ok"))
        result = resp.get("result")
        self.tool_calls.append(
            {
                "tool": tool,
                "args": targs,
                "bridge_args": args2,
                "args_sha256": before,
                "result_sha256": sha256_json(result),
                "latency_ms": round((time.time() - st) * 1000, 2),
                "ok": ok,
            }
        )
        if not ok:
            raise RuntimeError(str(resp.get("error") or "tool failed"))
        return result

    def run_decision(self, msg: dict[str, Any]) -> dict[str, Any]:
        t0 = time.time()
        self.decision_id = str(msg.get("decision_id") or "")
        self.base_seed = int(msg["base_seed"]) if msg.get("base_seed") is not None else None
        self.tool_calls = []
        self.simulate_calls = 0
        errors: list[str] = []
        retries = 0
        raw_responses: list[str] = []
        usage_totals = {"prompt_tokens": 0, "completion_tokens": 0}
        budget_exceeded = False
        chosen: str | None = None
        reason = ""
        invalid = False
        messages: list[dict[str, str]] = [{"role": "system", "content": self.system_prompt}]
        proj = self.call_tool("state_projection", {})
        legal_ids = [a.get("action_id") for a in (proj.get("legal_actions") or []) if a.get("action_id")]
        if not legal_ids:
            legal_ids = [str(x) for x in (msg.get("legal_actions") or [])]
        messages.append(
            {
                "role": "user",
                "content": (
                    f"decision_id={self.decision_id}\n"
                    f"state_projection (observed only):\n"
                    f"{json.dumps(proj, ensure_ascii=False)}\n\n"
                    "请先用工具（如需）再给出最终 JSON 选择；不要输出额外文字。"
                ),
            }
        )
        max_rounds = max(0, self.args.max_tool_rounds)
        for round_idx in range(max_rounds + 1):
            if round_idx == max_rounds and not budget_exceeded:
                messages.append({"role": "user", "content": FINAL_MSG})
            content = ""
            for attempt in range(3):
                try:
                    content, usage = chat_completion(
                        self.endpoint,
                        self.api_key,
                        self.model,
                        messages,
                        self.args.temperature,
                        self.args.max_tokens,
                        self.timeout_s,
                        max_tokens_field=self.max_tokens_field,
                        thinking=self.thinking,
                    )
                    usage_totals["prompt_tokens"] += int(
                        usage.get("prompt_tokens") or usage.get("input_tokens") or 0
                    )
                    usage_totals["completion_tokens"] += int(
                        usage.get("completion_tokens") or usage.get("output_tokens") or 0
                    )
                    if self.args.budget_usd is not None:
                        if estimate_cost(usage_totals, self.usd_in, self.usd_out) > self.args.budget_usd:
                            budget_exceeded = True
                    break
                except Exception as e:  # noqa: BLE001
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
                messages.append({"role": "user", "content": RETRY_MSG})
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
                    if self.simulate_calls >= self.args.max_simulate_calls or budget_exceeded:
                        budget_exceeded = True
                        messages.append({"role": "assistant", "content": content})
                        messages.append({"role": "user", "content": BUDGET_MSG})
                        continue
                try:
                    result = self.call_tool(tool, targs)
                    messages.append({"role": "assistant", "content": content})
                    payload = json.dumps(result, ensure_ascii=False)
                    if len(payload) > self.args.max_tool_result_chars:
                        payload = payload[: self.args.max_tool_result_chars] + "...(truncated)"
                    messages.append({"role": "user", "content": f"tool_result({tool}):\n{payload}"})
                except Exception as e:  # noqa: BLE001
                    errors.append(f"tool {tool}: {e}")
                    messages.append({"role": "assistant", "content": content})
                    messages.append({"role": "user", "content": f"tool_error: {e}"})
                continue
            messages.append({"role": "assistant", "content": content})
            messages.append({"role": "user", "content": ONLY_MSG})
            if round_idx == max_rounds:
                invalid = True
                break

        if chosen is not None and chosen not in legal_ids:
            errors.append(f"chosen action_id not in legal_actions: {chosen}")
            invalid = True
        if chosen is None:
            invalid = True
        valid = bool(chosen in legal_ids) and not invalid
        snap = (proj.get("snapshot") or {}) if isinstance(proj, dict) else {}
        ident = snap.get("identity") or {}
        row = {
            "schema": SCHEMA,
            "decision_id": self.decision_id,
            "decision_kind": msg.get("decision_kind") or ident.get("decision_kind"),
            "turn": proj.get("turn") if isinstance(proj, dict) else None,
            "side": proj.get("side") if isinstance(proj, dict) else None,
            "state_projection_sha256": sha256_json(proj),
            "snapshot_hash": snap.get("snapshot_hash"),
            "legal_actions_count": len(legal_ids),
            "legal_actions": legal_ids,
            "model": self.model,
            "prompt_version": self.prompt_version,
            "prompt_sha256": self.prompt_sha256,
            "temperature": self.args.temperature,
            "thinking": self.thinking,
            "tool_calls": self.tool_calls,
            "tool_calls_count": len(self.tool_calls),
            "raw_responses": raw_responses,
            "parsed": {"action_id": chosen, "reason": reason} if chosen is not None else None,
            "valid": valid,
            "invalid": invalid,
            "budget_exceeded": budget_exceeded,
            "errors": errors,
            "retries": retries,
            "tokens": {
                "prompt_tokens": usage_totals["prompt_tokens"],
                "completion_tokens": usage_totals["completion_tokens"],
            },
            "cost_usd_estimate": estimate_cost(usage_totals, self.usd_in, self.usd_out),
            "latency_ms": round((time.time() - t0) * 1000, 2),
            "mock": False,
        }
        with self.log_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            f.flush()
        return row

    def serve(self) -> int:
        while True:
            line = sys.stdin.readline()
            if not line:
                break
            msg = json.loads(line)
            if msg.get("type") == "shutdown":
                break
            if msg.get("type") != "decision":
                raise RuntimeError(f"unexpected message: {msg}")
            row = self.run_decision(msg)
            self.write_line(
                {
                    "type": "choose",
                    "action_id": (row.get("parsed") or {}).get("action_id"),
                    "valid": row.get("valid"),
                }
            )
        return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--log", required=True)
    ap.add_argument("--api-key-env", default="OPENAI_API_KEY")
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--max-tokens", type=int, default=1024)
    ap.add_argument("--max-tool-rounds", type=int, default=6)
    ap.add_argument("--max-simulate-calls", type=int, default=2)
    ap.add_argument("--max-tool-result-chars", type=int, default=12000)
    ap.add_argument("--budget-usd", type=float, default=None)
    args = ap.parse_args()
    return Worker(args).serve()


if __name__ == "__main__":
    raise SystemExit(main())
