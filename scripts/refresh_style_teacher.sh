#!/usr/bin/env bash
# ADR-505 风格 teacher 数据链一键刷新管线（可复跑）
#
# 用法：
#   PYTHON=/path/to/python-with-torch-numpy scripts/refresh_style_teacher.sh [options]
#   scripts/refresh_style_teacher.sh --dry-run          # 只打印命令计划
#   scripts/refresh_style_teacher.sh --steps build,trajectories,merge,check
#   scripts/refresh_style_teacher.sh --skip-existing    # 按产物续跑
#
# 步骤（--steps 默认全部）：build,trajectories,merge,train,onnx,gate,
# calibration-data,calibration,game-sanity,check
# - 子进程编排在本脚本；纯数据操作在 tools/ml/style_teacher_refresh_ops.py /
#   tools/ml/calibrate_style_weights.py（避免 Python 源码内 subprocess 动态 argv）。
# - 首尾校验 engine 指纹：所有 teacher/student/ONNX/advisor_eval manifest 必须一致且
#   等于当前 self-play 二进制 `--print-engine-rule-hash`（可加 --expect-engine-hash）。
# - 需要私有评估资产：--db/.dev_data、--pool 队伍池、--prior 使用率先验包（公开仓不含）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PY="${PYTHON:-python}"
OUT_DIR=".local/style_probe_large/style_refresh_v1"
POOL="docs/evals/ai-bench/pool_v1.json"
DB=".dev_data/loy_showdown.sqlite"
PRIOR="docs/evals/advisor/usage_prior_dual_train_v2_slot_order.json"
TRAJ_SEEDS="20261219,20261220"
GATE_SEEDS="20261219,20261220"
CALIB_SEEDS="20261221,20261222"
EXTERNAL_SEED="20261223"
GAMES_PER_TEAM_PAIR=8
TRAJ_K=3
ITERATIONS=30
ROLLOUT_TURNS=20
GATE_GAMES=32
GATE_MCTS_GAMES=4
CALIB_GAMES=24
CALIB_DECISIONS=300
PROBE_K=5
PROBE_ITERATIONS=500
ORACLE_THREADS=8
EPOCHS=60
BATCH=32
VAL_RATIO=0.25
STUDENT_SEED=42
WEIGHTS=""
EXPECT_HASH=""
STEPS="build,trajectories,merge,train,onnx,gate,calibration-data,calibration,game-sanity,check"
JOBS=2
DRY_RUN=0
SKIP_EXISTING=0

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --out-dir DIR                 default .local/style_probe_large/style_refresh_v1
  --pool FILE --db FILE --prior FILE
  --traj-seeds LIST --gate-seeds LIST --calib-seeds LIST --external-seed N
  --games-per-team-pair N       default 8 (轨迹导出)
  --traj-k N --iterations N --rollout-turns N
  --gate-games-per-team-pair N  default 32 (行为闸)
  --gate-mcts-games-per-team-pair N default 4
  --calib-games N --calib-decisions N  default 24/300 (oracle)
  --probe-k N --probe-iterations N    default 5/500 (style_probe)
  --oracle-threads N            default 8
  --epochs N --batch N --val-ratio R --student-seed N
  --weights FILE                可选注入轨迹导出权重（默认代码默认 v3）
  --expect-engine-hash HASH     可选：要求当前引擎指纹等于 HASH
  --steps LIST                  逗号分隔步骤子集
  --jobs N                      并行子进程数（默认 2）
  --skip-existing               产物已存在则跳过对应命令
  --dry-run                     只打印命令，不执行/不写产物
  --python PATH                 使用带 torch+numpy 的 Python（默认 $PYTHON 或 python）
  -h, --help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --out-dir) OUT_DIR="$2"; shift 2;;
    --pool) POOL="$2"; shift 2;;
    --db) DB="$2"; shift 2;;
    --prior) PRIOR="$2"; shift 2;;
    --traj-seeds) TRAJ_SEEDS="$2"; shift 2;;
    --gate-seeds) GATE_SEEDS="$2"; shift 2;;
    --calib-seeds) CALIB_SEEDS="$2"; shift 2;;
    --external-seed) EXTERNAL_SEED="$2"; shift 2;;
    --games-per-team-pair) GAMES_PER_TEAM_PAIR="$2"; shift 2;;
    --traj-k) TRAJ_K="$2"; shift 2;;
    --iterations) ITERATIONS="$2"; shift 2;;
    --rollout-turns) ROLLOUT_TURNS="$2"; shift 2;;
    --gate-games-per-team-pair) GATE_GAMES="$2"; shift 2;;
    --gate-mcts-games-per-team-pair) GATE_MCTS_GAMES="$2"; shift 2;;
    --calib-games) CALIB_GAMES="$2"; shift 2;;
    --calib-decisions) CALIB_DECISIONS="$2"; shift 2;;
    --probe-k) PROBE_K="$2"; shift 2;;
    --probe-iterations) PROBE_ITERATIONS="$2"; shift 2;;
    --oracle-threads) ORACLE_THREADS="$2"; shift 2;;
    --epochs) EPOCHS="$2"; shift 2;;
    --batch) BATCH="$2"; shift 2;;
    --val-ratio) VAL_RATIO="$2"; shift 2;;
    --student-seed) STUDENT_SEED="$2"; shift 2;;
    --weights) WEIGHTS="$2"; shift 2;;
    --expect-engine-hash) EXPECT_HASH="$2"; shift 2;;
    --steps) STEPS="$2"; shift 2;;
    --jobs) JOBS="$2"; shift 2;;
    --skip-existing) SKIP_EXISTING=1; shift;;
    --dry-run) DRY_RUN=1; shift;;
    --python) PY="$2"; shift 2;;
    -h|--help) usage; exit 0;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2;;
  esac
done

IFS=',' read -r -a TRAJ_ARR <<< "$TRAJ_SEEDS"
IFS=',' read -r -a GATE_ARR <<< "$GATE_SEEDS"
IFS=',' read -r -a CALIB_ARR <<< "$CALIB_SEEDS"
ALL_CALIB=("${CALIB_ARR[@]}" "$EXTERNAL_SEED")

WORK="$OUT_DIR"
case "$WORK" in /*) ;; *) WORK="$ROOT/$WORK";; esac
LOGS="$WORK/logs"
BIN="$ROOT/core/target/release"
if [ -x "$BIN/self-play.exe" ]; then
  SELF_PLAY="$BIN/self-play.exe"
  ADVISOR_EVAL="$BIN/advisor_eval.exe"
  STYLE_PROBE="$BIN/examples/style_probe.exe"
  STYLE_CROSS="$BIN/examples/style_cross_play.exe"
else
  SELF_PLAY="$BIN/self-play"
  ADVISOR_EVAL="$BIN/advisor_eval"
  STYLE_PROBE="$BIN/examples/style_probe"
  STYLE_CROSS="$BIN/examples/style_cross_play"
fi
OPS="$ROOT/tools/ml/style_teacher_refresh_ops.py"
CALIB_SCRIPT="$ROOT/tools/ml/calibrate_style_weights.py"

PIDS=()
P_LOGS=()
P_CMDS=()

log() { printf '[refresh] %s\n' "$*"; }
has_step() { case ",$STEPS," in *",$1,"*) return 0;; esac; return 1; }
skip_existing() { [ "$SKIP_EXISTING" = 1 ] && [ -s "$1" ]; }

run_task() {
  local logf="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then log "[dry-run] $*"; return 0; fi
  log "run: $*"
  mkdir -p "$(dirname "$logf")"
  if ! "$@" > "$logf" 2>&1; then
    log "FAILED: $*"
    tail -n 30 "$logf" || true
    exit 1
  fi
}

wait_group() {
  if [ "${#PIDS[@]}" -eq 0 ]; then return 0; fi
  local fail=0
  local i
  for i in "${!PIDS[@]}"; do
    if ! wait "${PIDS[$i]}"; then
      log "FAILED: ${P_CMDS[$i]}"
      tail -n 25 "${P_LOGS[$i]}" || true
      fail=1
    fi
  done
  PIDS=(); P_LOGS=(); P_CMDS=()
  [ "$fail" -eq 0 ] || exit 1
}

spawn_task() {
  local logf="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then log "[dry-run] $*"; return 0; fi
  if [ "$JOBS" -le 1 ]; then run_task "$logf" "$@"; return 0; fi
  log "spawn: $*"
  mkdir -p "$(dirname "$logf")"
  "$@" > "$logf" 2>&1 &
  PIDS+=("$!")
  P_LOGS+=("$logf")
  P_CMDS+=("$*")
  if [ "${#PIDS[@]}" -ge "$JOBS" ]; then wait_group; fi
}

if [ "$DRY_RUN" = 0 ]; then mkdir -p "$LOGS"; fi
log "out_dir=$WORK steps=$STEPS dry_run=$DRY_RUN jobs=$JOBS"

CURRENT_HASH=""
if has_step build; then
  run_task "$LOGS/build.log" cargo build --release --manifest-path "$ROOT/core/Cargo.toml" \
    -p self-play --bin advisor_eval --bin self-play \
    --example style_probe --example style_cross_play
fi
if [ "$DRY_RUN" = 0 ]; then
  [ -x "$SELF_PLAY" ] || { echo "missing binary: $SELF_PLAY（先 --steps build 或构建 release）" >&2; exit 1; }
  CURRENT_HASH="$("$SELF_PLAY" --print-engine-rule-hash | tail -n 1 | tr -d '\r\n')"
  log "current engine hash: $CURRENT_HASH"
  if [ -n "$EXPECT_HASH" ] && [ "$CURRENT_HASH" != "$EXPECT_HASH" ]; then
    echo "当前引擎指纹 $CURRENT_HASH != --expect-engine-hash $EXPECT_HASH" >&2
    exit 1
  fi
fi

# 1) trajectories
if has_step trajectories; then
  for seed in "${TRAJ_ARR[@]}"; do
    export_dir="$WORK/teacher_traj_v1/s$seed"
    out_json="$WORK/trajectory/cross_play_traj_seed$seed.json"
    if skip_existing "$export_dir/balanced/teacher_batch_manifest.json"; then
      log "skip (exists): $export_dir"; continue
    fi
    cmd=("$STYLE_CROSS"
      --pairings "balanced:rule,conservative:rule,aggressive:rule,balanced:conservative,balanced:aggressive,conservative:aggressive"
      --games-per-team-pair "$GAMES_PER_TEAM_PAIR"
      --belief-k "$TRAJ_K" --iterations "$ITERATIONS" --rollout-turns "$ROLLOUT_TURNS"
      --prior "$PRIOR"
      --export-teacher-dir "$export_dir"
      --seed "$seed" --out "$out_json")
    if [ -n "$WEIGHTS" ]; then cmd+=(--weights "$WEIGHTS"); fi
    spawn_task "$LOGS/trajectories_seed$seed.log" "${cmd[@]}"
  done
  wait_group
fi

MERGED="$WORK/teacher_traj_v1/merged"

# 2) merge
if has_step merge; then
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] $PY $OPS merge --out-dir $MERGED ${TRAJ_ARR[*]/#/$WORK/teacher_traj_v1/s}"
  else
    merge_dirs=()
    for seed in "${TRAJ_ARR[@]}"; do merge_dirs+=("$WORK/teacher_traj_v1/s$seed"); done
    run_task "$LOGS/merge.log" "$PY" "$OPS" merge --out-dir "$MERGED" "${merge_dirs[@]}"
    tail -n 3 "$LOGS/merge.log" || true
  fi
fi

# 3) train
if has_step train; then
  for style in balanced conservative aggressive; do
    sdir="$WORK/students_v1/$style/observed"
    if skip_existing "$sdir/metrics.json"; then log "skip (exists): $sdir"; continue; fi
    spawn_task "$LOGS/train_${style}.log" "$PY" "$ROOT/tools/ml/train_teacher_student.py" \
      --data-dir "$MERGED/$style" --features-field features_observed \
      --output-dir "$sdir" --epochs "$EPOCHS" --batch "$BATCH" \
      --val-ratio "$VAL_RATIO" --seed "$STUDENT_SEED"
  done
  wait_group
fi

# 4) onnx
if has_step onnx; then
  for style in balanced conservative aggressive; do
    sdir="$WORK/students_v1/$style/observed"
    if skip_existing "$sdir/policy_net.onnx"; then log "skip (exists): $sdir/policy_net.onnx"; continue; fi
    spawn_task "$LOGS/onnx_${style}.log" "$PY" "$ROOT/tools/ml/export_student_policy_onnx.py" \
      --model "$sdir/student.pt" --output "$sdir/policy_net.onnx" \
      --train-manifest "$MERGED/$style/teacher_batch_manifest.json" --mask-policy all_legal
  done
  wait_group
fi

STUDENT_DIR="$WORK/students_v1"
GATE_DIR="$WORK/gate_v1"

# 5) gate
if has_step gate; then
  gate_pairings="student_balanced:uniform,student_conservative:uniform,student_aggressive:uniform,student_balanced:rule,student_conservative:rule,student_aggressive:rule,student_balanced:student_conservative,student_balanced:student_aggressive,student_conservative:student_aggressive"
  mirror_pairings="student_balanced:uniform,student_conservative:uniform,student_aggressive:uniform,student_balanced:rule,student_conservative:rule,student_aggressive:rule"
  for seed in "${GATE_ARR[@]}"; do
    out="$GATE_DIR/gate_s$seed.json"
    if ! skip_existing "$out"; then
      cmd=("$STYLE_CROSS" --pairings "$gate_pairings" --games-per-team-pair "$GATE_GAMES"
        --belief-k 0 --student-dir "$STUDENT_DIR" --seed "$seed" --out "$out")
      spawn_task "$LOGS/gate_seed$seed.log" "${cmd[@]}"
    fi
    out_m="$GATE_DIR/mirror/mirror_gate_s$seed.json"
    if ! skip_existing "$out_m"; then
      cmd=("$STYLE_CROSS" --pairings "$mirror_pairings" --games-per-team-pair "$GATE_GAMES"
        --belief-k 0 --mirror-teams --student-dir "$STUDENT_DIR" --seed "$seed" --out "$out_m")
      spawn_task "$LOGS/gate_mirror_seed$seed.log" "${cmd[@]}"
    fi
    out_mcts="$GATE_DIR/mcts_gate_s$seed.json"
    if ! skip_existing "$out_mcts"; then
      cmd=("$STYLE_CROSS" --pairings "student_balanced:mcts,student_conservative:mcts,student_aggressive:mcts"
        --games-per-team-pair "$GATE_MCTS_GAMES" --belief-k "$TRAJ_K"
        --iterations "$ITERATIONS" --rollout-turns "$ROLLOUT_TURNS" --prior "$PRIOR"
        --student-dir "$STUDENT_DIR" --seed "$seed" --out "$out_mcts")
      spawn_task "$LOGS/gate_mcts_seed$seed.log" "${cmd[@]}"
    fi
  done
  wait_group
  if [ "$DRY_RUN" = 0 ]; then
    run_task "$LOGS/gate_summary.log" "$PY" "$OPS" gate-summary \
      --gate-dir "$GATE_DIR" --student-dir "$STUDENT_DIR" --merged-dir "$MERGED" \
      --val-ratio "$VAL_RATIO" --student-seed "$STUDENT_SEED"
    cat "$LOGS/gate_summary.log" || true
  fi
fi

CALIB_DIR="$WORK/calibration_v1"

# 6) calibration-data
if has_step calibration-data; then
  for seed in "${ALL_CALIB[@]}"; do
    sub="$CALIB_DIR/seed$seed"
    tag="refresh$seed"
    report="$sub/advisor_eval_${tag}_seed${seed}.json"
    if skip_existing "$report"; then log "skip (exists): $report"; continue; fi
    if [ "$DRY_RUN" = 0 ]; then mkdir -p "$sub"; fi
    cmd=("$ADVISOR_EVAL" --pool "$POOL" --db "$DB" --out "$sub"
      --games "$CALIB_GAMES" --decisions "$CALIB_DECISIONS" --seed "$seed"
      --oracle-iters 500 --rollout-turns "$ROLLOUT_TURNS" --arms rule
      --threads "$ORACLE_THREADS" --tag "$tag")
    spawn_task "$LOGS/oracle_seed$seed.log" "${cmd[@]}"
  done
  wait_group
  for seed in "${ALL_CALIB[@]}"; do
    sub="$CALIB_DIR/seed$seed"
    tag="refresh$seed"
    frozen="$sub/advisor_frozen_${tag}_v1.json"
    report="$sub/advisor_eval_${tag}_seed${seed}.json"
    out="$CALIB_DIR/style_probe_k${PROBE_K}_i${PROBE_ITERATIONS}_calib_seed${seed}.json"
    if skip_existing "$out"; then log "skip (exists): $out"; continue; fi
    cmd=("$STYLE_PROBE" --frozen "$frozen" --oracle-report "$report"
      --db "$DB" --prior "$PRIOR"
      --k "$PROBE_K" --iterations "$PROBE_ITERATIONS" --rollout-turns "$ROLLOUT_TURNS"
      --seed "$seed" --out "$out")
    spawn_task "$LOGS/probe_seed$seed.log" "${cmd[@]}"
  done
  wait_group
  if [ "$DRY_RUN" = 0 ]; then
    probes=()
    for seed in "${ALL_CALIB[@]}"; do probes+=("$CALIB_DIR/style_probe_k${PROBE_K}_i${PROBE_ITERATIONS}_calib_seed${seed}.json"); done
    run_task "$LOGS/probe_check.log" "$PY" "$OPS" probe-check --probe "${probes[@]}"
    cat "$LOGS/probe_check.log" || true
  fi
fi

CALIB_OUT="$CALIB_DIR/weights"

# 7) calibration
if has_step calibration; then
  if skip_existing "$CALIB_OUT/style_weights_calibrated.json"; then
    log "skip (exists): $CALIB_OUT/style_weights_calibrated.json"
  else
    train_probes=()
    for seed in "${CALIB_ARR[@]}"; do
      train_probes+=("$CALIB_DIR/style_probe_k${PROBE_K}_i${PROBE_ITERATIONS}_calib_seed${seed}.json")
    done
    ext_probe="$CALIB_DIR/style_probe_k${PROBE_K}_i${PROBE_ITERATIONS}_calib_seed${EXTERNAL_SEED}.json"
    run_task "$LOGS/calibrate.log" "$PY" "$CALIB_SCRIPT" \
      --out-dir "$CALIB_OUT" --train "${train_probes[@]}" --external "$ext_probe"
    if [ "$DRY_RUN" = 0 ]; then cat "$LOGS/calibrate.log" || true; fi
  fi
fi

# 8) game-sanity
GAME_DIR="$WORK/game_sanity_v1"
LEGACY_JSON="$CALIB_OUT/style_weights_legacy_prototype.json"
if has_step game-sanity; then
  if [ "$DRY_RUN" = 0 ]; then
    run_task "$LOGS/write_legacy.log" "$PY" "$OPS" write-legacy-weights --out "$LEGACY_JSON"
  fi
  for arm in default legacy; do
    for seed in "${TRAJ_ARR[@]}"; do
      out="$GAME_DIR/$arm/seed$seed.json"
      if skip_existing "$out"; then log "skip (exists): $out"; continue; fi
      cmd=("$STYLE_CROSS" --pairings "balanced:rule,conservative:rule,aggressive:rule"
        --games-per-team-pair 8 --belief-k "$TRAJ_K"
        --iterations "$ITERATIONS" --rollout-turns "$ROLLOUT_TURNS" --prior "$PRIOR"
        --seed "$seed" --out "$out")
      if [ "$arm" = legacy ]; then cmd+=(--weights "$LEGACY_JSON"); fi
      spawn_task "$LOGS/game_sanity_${arm}_seed$seed.log" "${cmd[@]}"
    done
  done
  wait_group
  if [ "$DRY_RUN" = 0 ]; then
    run_task "$LOGS/game_sanity_summary.log" "$PY" "$OPS" game-sanity-summary \
      --game-dir "$GAME_DIR" --seeds "$TRAJ_SEEDS"
    cat "$LOGS/game_sanity_summary.log" || true
  fi
fi

# 9) engine hash binding
if has_step check; then
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] verify-engine --work-dir $WORK --expected <current engine hash>"
  else
    expected="${EXPECT_HASH:-$CURRENT_HASH}"
    if [ -z "$expected" ]; then echo "缺少 engine hash（build/check 前置失败）" >&2; exit 1; fi
    run_task "$LOGS/verify_engine.log" "$PY" "$OPS" verify-engine --work-dir "$WORK" --expected "$expected"
    cat "$LOGS/verify_engine.log" || true
  fi
fi

log "DONE"
