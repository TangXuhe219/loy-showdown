# tools/llm_harness · A 轨离线 LLM 教师 runner

依据：ADR-530（A 轨离线 harness 教师）、ADR-531（observed 口径）、
`docs/contracts/harness_tool_v1.md`。实现拆两层：

- **Rust 工具桥** `core/self-play/src/bin/llm_harness_bridge.rs`：重放冻结对局，仅暴露
  `harness_tools/v1` observed 工具（`state_projection` / `legal_actions` / `belief_worlds` /
  `evaluate_actions` / `rule_codex`），JSONL stdin/stdout；不输出隐藏真值 / oracle。
- **Python 编排** `tools/llm_harness/runner.py`：提示词加载（`prompts/teacher_v1.md`）、
  BYOK OpenAI-compatible 调用、工具轮次/模拟预算、`harness_trajectory/v1` 轨迹与成本记账。

## 离线 smoke（不联网、不调用模型）

```bash
python tools/llm_harness/runner.py \
  --bridge core/target/debug/llm_harness_bridge.exe \
  --bundle <advisor_frozen/v1.json> --db <seed.sqlite> \
  --decision-ids d0001,d0002 --mock --out /tmp/harness_smoke.jsonl
```

`--mock` 只做 `state_projection` + 一次 `belief_worlds` 并选首个合法动作，用于验证桥/轨迹链路；
结果 `mock=true`，不得当教师读数。

## 真实 BYOK 调用

- 环境变量：`OPENAI_API_KEY`（或 `--api-key-env <ENV>`）、可选 `LLM_HARNESS_ENDPOINT`
  （默认 `https://api.openai.com/v1/chat/completions`）、`LLM_HARNESS_MODEL`。
- **MiMo v2.6 示例**：`--api-key-env MIMO_API_KEY --model mimo-v2.6-flash
  --endpoint https://api.xiaomimimo.com/v1/chat/completions --max-tokens-field
  max_completion_tokens --thinking disabled`（对应请求体 `max_completion_tokens` 与
  `thinking: {"type":"disabled"}`；key 只从环境变量读取，不写入源码/示例/轨迹）。
- endpoint 仅允许 HTTPS + `runner.py::ALLOWED_ENDPOINT_HOSTS` 白名单且 DNS 解析全为公网、
  禁止重定向（SSRF 护栏）；接其他 provider 时显式扩展白名单。
- 预登记预算：`--budget-usd 1000 --usd-in <$/1k> --usd-out <$/1k>`；工具预算默认
  `--max-tool-rounds 6 --max-simulate-calls 2`。
- **A1 主臂默认不注入 prior**（不传 `--prior`）；先验副臂才显式传。
- 提示词版本按 `--prompt` 文件 stem 记录（`teacher_v1` / `teacher_v2`）并写 `prompt_sha256`；
  `--seed <base_seed>` 存在时，`evaluate_actions` / `belief_worlds` 的决策种子按
  `fnv1a64("arm:{base_seed}:belief_{iterations}_k{k}-{decision_id}")` 派生（与 `advisor_eval`
  `belief_<N>_k<K>` 基线完全同源，便于同种子公平比较；忽略模型请求中的 seed 以保持可复现）。
- `teacher_v2`（dev 迭代）：要求 `evaluate_actions` 用 500 迭代、不传 seed；先看 Q 差距/降级码/
  `effective_worlds` 再结合局面判断，不机械照抄 `chosen_action_id`；可辅以 `belief_worlds`/`rule_codex`。

## 整局可行性（A1 P-G2 独立 runner）

- **Rust 整局宿主** `core/self-play/src/bin/llm_harness_game.rs` + `src/llm_harness_agent.rs`：
  从代表池 v3 配置取 `teams`/`bench_teams`，按 `bench_teams` 轮转队伍；两臂
  （`--arm llm_harness` / `--arm mcts_100`）共用同队伍对/派生 seed/阵亡暂停引擎，
  用于 A1 预登记的 20 局/臂整局可行性（仅描述性，不作资格结论）。
- **Python live worker** `tools/llm_harness/game_worker.py`：每局由 Rust 侧 0 启一个 worker
  进程，复用 `runner.py` 的提示词/工具轮次/预算/成本与 BYOK 调用；Rust 向 worker 发
  `decision`，worker 通过 `tool` / `tool_result` 调 observed 工具，最后回 `choose(action_id)`；
  轨迹逐局落 `harness_trajectory/v1` 兼容 JSONL（不写 API key）。
- 用法（仓库根；路径按实际替换）：

```bash
python tools/llm_harness/game_worker.py --help   # 通常由 Rust 宿主拉起，无需手跑
llm_harness_game --pool <pool_v3_meta_student.json> --db <seed.sqlite>   --arm llm_harness --games 20 --opponent-plan rule_based:10,human_clone_v2:10   --seed 20262501 --threads 6 --worker <game_worker.py> --prompt <teacher_v2.md>   --log-dir <logs> --human-clone-model <human_clone_prior_v2.json> --out <summary.json>
```

- BYOK 环境变量由外层加载 `.local` 私密文件注入：`<API_KEY_ENV>`、
  `LLM_HARNESS_ENDPOINT`、`LLM_HARNESS_MODEL`、`LLM_HARNESS_MAX_TOKENS_FIELD`、
  `LLM_HARNESS_THINKING`、`LLM_HARNESS_USD_PER_1K_IN/OUT`；不写入 JSON/日志/代码。
- 仅 P-G2 可行性；不改产品默认路径、不接线上军师。
