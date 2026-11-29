#!/bin/bash
# Android Rust 原生库构建（WSL / Linux 侧）——ADR-181
#
# 为什么不在 Windows 侧跑 `cargo ndk`：
#   `tun` 与 `tun2proxy` 的 build.rs 带 `#[cfg(target_os = "windows")]` 分支，而 build.rs 是按
#   **宿主** 编译的；在 Windows 宿主上即使目标是 Android，该分支仍会执行并调用
#   `cargo metadata` 去定位 wintun-bindings ⇒ 交叉编译必然失败。
#   Linux 宿主不走该分支（ADR-046 Stage B / ADR-181 §五）。
#
# 前置（一次性）：
#   - WSL 内安装 Rust + `cargo install cargo-ndk`
#   - `rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android`
#   - Linux 版 NDK（本机：$HOME/ndk/android-ndk-r27c）
#
# 用法：
#   bash scripts/build_android_rust_wsl.sh              # 三个 ABI 全建
#   bash scripts/build_android_rust_wsl.sh arm64-v8a    # 只建一个
#   ANDROID_NDK_HOME=/path/to/ndk bash scripts/build_android_rust_wsl.sh
#
# 可选环境变量：
#   CARGO_HOME           复用已有 registry（默认沿用 WSL 的 ~/.cargo）
#   CARGO_TARGET_DIR     默认 $HOME/loy_target（WSL 原生盘更快）
#   CARGO_NET_OFFLINE=true  离线构建（依赖已缓存时）

set -o pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) || exit 2
PROJECT_ROOT=$(cd "$SCRIPT_DIR/.." && pwd) || exit 2
CORE_DIR="$PROJECT_ROOT/core"
JNI_DIR="$PROJECT_ROOT/android/app/src/main/jniLibs"

# ── NDK 定位 ──
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
    for candidate in "$HOME/ndk/android-ndk-r27c" "$HOME/Android/Sdk/ndk/"*; do
        if [ -d "$candidate" ] && [ -d "$candidate/toolchains/llvm/prebuilt" ]; then
            ANDROID_NDK_HOME="$candidate"
        fi
    done
fi
if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "$ANDROID_NDK_HOME" ]; then
    echo "✗ 未找到 Linux 版 Android NDK；请设置 ANDROID_NDK_HOME" >&2
    echo "  提示：Windows 的 NDK 目录不可用（只有 windows-x86_64 预编译工具链）" >&2
    exit 2
fi
export ANDROID_NDK_HOME

export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$HOME/loy_target}

if ! command -v cargo-ndk >/dev/null 2>&1; then
    echo "✗ 未安装 cargo-ndk；请先执行：cargo install cargo-ndk" >&2
    exit 2
fi

declare -A TARGETS=(
    [arm64-v8a]="aarch64-linux-android"
    [armeabi-v7a]="armv7-linux-androideabi"
    [x86_64]="x86_64-linux-android"
)
if [ $# -gt 0 ]; then
    SELECTED=("$@")
else
    SELECTED=(arm64-v8a armeabi-v7a x86_64)
fi

# ── 每个 ABI 必须含有的导出符号（跨端契约面）──
#
# 判据为什么是 **ELF 动态符号表**而不是 strings/字节检索：
#   字符串字面量会合并/去重，实测 arm64 里连代码中确实存在的 "heightCm" 都检不到
#   （假阴性）；曾经据此误判「三 ABI 产物不一致」。符号表是唯一可靠判据。
# 新增 FFI 导出时**必须**把符号加进这张表——否则产物与源码脱节的缺陷会静默流出。
REQUIRED_SYMBOLS=(
    uniffi_loy_showdown_ffi_fn_func_acceptance_score_json
    uniffi_loy_showdown_ffi_fn_func_threat_ko_rows_json
    uniffi_loy_showdown_ffi_fn_func_defense_candidates_json
    uniffi_loy_showdown_ffi_fn_func_skill_board_json
    uniffi_loy_showdown_ffi_fn_func_wish_strike_fact_json
    # ADR-383（2026-11-22）：战斗内状态规则预览 + 替补入场预估
    uniffi_loy_showdown_ffi_fn_func_wish_guardian_preview
    uniffi_loy_showdown_ffi_fn_func_bench_entry_preview
    uniffi_loy_showdown_ffi_fn_method_ffiandroidcapture_capture_health_json
    uniffi_loy_showdown_ffi_fn_method_ffiandroidcapture_capture_health_scene
    uniffi_loy_showdown_ffi_fn_method_ffiandroidcapture_protocol_wild_units_json
    uniffi_loy_showdown_ffi_fn_method_ffiflowcollector_protocol_wild_units_json
)

cd "$CORE_DIR" || exit 2
for abi in "${SELECTED[@]}"; do
    target=${TARGETS[$abi]:-}
    if [ -z "$target" ]; then
        echo "✗ 未知 ABI：$abi（可选：arm64-v8a / armeabi-v7a / x86_64）" >&2
        exit 2
    fi
    echo "=== Building $abi ($target) ==="
    cargo ndk --target "$target" --platform 26 -- build --release --features android -p loy-showdown-ffi 2>&1 | tail -25
    rc=${PIPESTATUS[0]}
    if [ "$rc" -ne 0 ]; then
        echo "✗ $abi 构建失败 (rc=$rc)" >&2
        exit "$rc"
    fi
    # 逐 ABI 符号断言：产物缺任一契约导出 ⇒ 该 ABI 上对应功能运行时必然
    # "Unresolved"/checksum mismatch，必须在构建期拦下（而不是装到手机才发现）。
    #
    # **断言对象是 ext4 上的构建产物**（`$CARGO_TARGET_DIR/...`），不是拷贝到
    # `/mnt/d` 的那份：drvfs/9p 上刚写完 42MB 的 `.so` 立刻被 `nm` 读取时结果不稳定
    # （实测同一文件连续几次读取，缺的符号集合都不同 ⇒ 误报"产物不一致"）。
    # 校验通过后再拷贝，避免用不可靠的读取结果判定。
    if command -v nm >/dev/null 2>&1; then
        BUILT="$CARGO_TARGET_DIR/$target/release/libloy_showdown_ffi.so"
        missing=""
        for attempt in 1 2 3; do
            missing=""
            # 逐符号直接 grep（不经 awk/printf 中转：那层管道实测会漏判个别符号，
            # 明明 `nm | grep` 能命中，脚本却报缺失）。
            for sym in "${REQUIRED_SYMBOLS[@]}"; do
                if ! nm -D --defined-only "$BUILT" 2>/dev/null \
                    | grep -qE "[[:space:]]${sym}\$"; then
                    missing="$missing $sym"
                fi
            done
            [ -z "$missing" ] && break
            sleep 1
        done
        if [ -n "$missing" ]; then
            echo "✗ $abi 构建产物缺少契约符号:$missing" >&2
            echo "  产物: $BUILT" >&2
            echo "  常见原因：增量缓存未失效（清 \$CARGO_TARGET_DIR/$target 后重跑）" >&2
            exit 3
        fi
    fi

    mkdir -p "$JNI_DIR/$abi" || exit 2
    cp "$CARGO_TARGET_DIR/$target/release/libloy_showdown_ffi.so" "$JNI_DIR/$abi/libloy_showdown_ffi.so" || exit 2
    sync
    # 拷贝后只校验**文件大小一致**（drvfs 上不重读符号，避免 9p 读取不稳定造成误报）。
    src_size=$(stat -c %s "$BUILT")
    dst_size=$(stat -c %s "$JNI_DIR/$abi/libloy_showdown_ffi.so")
    if [ "$src_size" != "$dst_size" ]; then
        echo "✗ $abi 拷贝不完整（src=$src_size dst=$dst_size）" >&2
        exit 4
    fi
    echo "✓ $abi -> $JNI_DIR/$abi/libloy_showdown_ffi.so（符号断言通过 ${#REQUIRED_SYMBOLS[@]} 项，${dst_size} 字节）"

    # 绑定 ↔ .so 同批校验（2026-11-28 事故闸）：上面那张**手维护符号表**拦不住真正的
    # 炸点——「dex 里引用的 checksum 方法 .so 没导出」。仓库里有两份生成绑定
    # （core/data 与 app/libs，后者被 spectate-core 直接当源码目录），只回滚/重生成其中
    # 一份时构建会全绿、装机即 UnsatisfiedLinkError（1.0.30 vc47 闪退事故）。
    # 判据：「每份绑定副本的全部 checksum 符号 ⊆ .so 导出」+「各副本彼此一致」。
    if command -v python3 >/dev/null 2>&1; then
        echo "--- 绑定↔.so 同批校验（$abi）---"
        if ! python3 "$PROJECT_ROOT/tools/check_ffi_bindings_match.py" \
            --so "$BUILT" --repo "$PROJECT_ROOT"; then
            echo "✗ $abi 绑定与原生库不同批：装机后 UniFFI 初始化必崩（应用点开闪退）" >&2
            echo "  修法：用同一次 uniffi-bindgen 产物覆盖**全部**绑定副本，禁止只手改/回滚其中一份。" >&2
            exit 5
        fi
    else
        echo "… 跳过绑定↔.so 校验（WSL 内无 python3）" >&2
    fi

    # 校验值级闸（权威）：符号齐 ≠ 契约一致——FFI 改签名/新增函数而绑定没重生成时，
    # 符号一个不缺、checksum 值全漂，运行期抛 `UniFFI API checksum mismatch`
    # （2026-11-29 vc48 真机采集启动失败即此）。需要 uniffi-bindgen（本级环境不一定有）。
    if command -v uniffi-bindgen >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
        echo "--- 校验值级闸（$abi）---"
        if ! python3 "$PROJECT_ROOT/tools/check_ffi_bindings_match.py" \
            --regen-so "$BUILT" --repo "$PROJECT_ROOT"; then
            echo "✗ $abi 绑定校验值与出货 .so 不一致：FFI 改了但 Kotlin 绑定没重生成" >&2
            echo "  修法：cd core/ffi && uniffi-bindgen generate --library <该 .so> --language kotlin --out-dir <tmp>" >&2
            echo "        再把生成的 loy_showdown_ffi.kt 覆盖 android/core/data/.../uniffi/ 那一份并提交。" >&2
            exit 6
        fi
    else
        echo "⚠ 未跑校验值级闸（WSL 无 uniffi-bindgen）——打包前请在 Windows 上执行：" >&2
        echo "    python -I tools/check_ffi_bindings_match.py --regen-so <该 ABI 的 .so> --repo ." >&2
    fi
done
echo "=== Native libs 就绪：$JNI_DIR ==="
