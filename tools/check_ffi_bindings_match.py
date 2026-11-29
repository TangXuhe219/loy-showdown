#!/usr/bin/env python3
"""校验 UniFFI 绑定与原生库是否同一批产物（构建期闸）。

背景（2026-11-28 事故，1.0.30 vc47 装机即闪退）：
  `android/app/libs/uniffi/` 与 `android/core/data/.../uniffi/` 各有一份生成绑定，
  spectate-core 把前者当源码目录直接编译。改完 FFI 只重生成/回滚了其中一份，
  另一份留在旧版本 ⇒ dex 要求 `checksum_method_ffiandroidcapture_key_diag_json`，
  而 jniLibs 的 .so 是更早一批、没导出该符号 ⇒ UniFFI 初始化时
  `uniffiCheckApiChecksums` 逐项 JNA 查找，缺一个就 UnsatisfiedLinkError，
  表现为「应用点开闪退」，且构建全程全绿、装到手机才发现。

  UniFFI 的 checksum 校验是**全量**的（任一漂移都会在 INSTANCE 初始化时炸），
  所以判据 = 「每份绑定的全部 checksum 符号 ⊆ .so 导出符号」+「各份绑定彼此一致」。

用法：
  # 构建期 A：符号级（快，不需要生成器）
  python -I tools/check_ffi_bindings_match.py --so <libloy_showdown_ffi.so> [--repo <root>]
  # 构建期 B：校验值级（权威，需要 uniffi-bindgen 在 PATH；用出货 .so 重生成再比值）
  python -I tools/check_ffi_bindings_match.py --regen-so <libloy_showdown_ffi.so> [--repo <root>]
  # 产物期：直接查 APK（读 classes*.dex 的实际引用 vs 各 ABI 的 .so）
  python -I tools/check_ffi_bindings_match.py <apk> [<apk> ...]
退出码：0 全通过；1 有不匹配；2 参数/文件问题
"""
from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path

# 2026-11-29 第三层事故：原模式写的是 `function`，而 UniFFI 导出的实际符号是
# `checksum_func_<name>`（无 -tion）⇒ 符号级闸只覆盖 method/constructor（81 个），
# 198 个函数级 checksum 从未被检查。1.0.31/vc49 装机闪退正是缺 `checksum_func_quick_damage`：
# 值级闸（--regen-so）能查到，但「只跑符号级/只查 APK」的路径全绿放行。
CHECKSUM_RE = re.compile(rb"uniffi_loy_showdown_ffi_checksum_(?:method|constructor|func)_[A-Za-z0-9_]+")
ANY_SYM_RE = re.compile(rb"uniffi_loy_showdown_ffi_(?:checksum|fn)_[A-Za-z0-9_]+")

ABIS = ("arm64-v8a", "armeabi-v7a", "x86_64")
# 只校验**会被编进 dex 的那几份**（gradle sourceSets 实际消费点）：
#   :core:data 与 :spectate-core 现在同指第一份；第二份是 2026-11-28 事故里的历史副本
#   （restore_core_artifacts.ps1 旧版会写它），一旦重新出现必须与 .so 同批。
# 不用目录 glob：仓库里还有 .uniffi_out/、core/artifacts/_staging_*/、嵌套 worktree 等
# 生成或旁挂产物，glob 会把它们当消费点误报。
BINDING_PATHS = (
    "android/core/data/src/main/java/com/loyshowdown/core/data/uniffi/loy_showdown_ffi/loy_showdown_ffi.kt",
    "android/app/libs/uniffi/loy_showdown_ffi/loy_showdown_ffi.kt",
)


def checksums(blob: bytes) -> set[str]:
    return {m.group(0).decode() for m in CHECKSUM_RE.finditer(blob)}


def symbols(blob: bytes) -> set[str]:
    return {m.group(0).decode() for m in ANY_SYM_RE.finditer(blob)}


def find_bindings(repo: Path) -> list[Path]:
    return [p for p in (repo / rel for rel in BINDING_PATHS) if p.is_file()]


# ── 校验值级判据（2026-11-29 第二层事故）──────────────────────────────
# 符号名齐 ≠ 契约一致：UniFFI 还比对每个方法的**签名哈希值**（`!= NNN.toShort()`）。
# FFI 改了签名 / 新增函数但 Kotlin 绑定没重生成时，符号一个不缺、值全漂，
# 运行期抛 `UniFFI API checksum mismatch`（vc48 真机采集启动失败即此）。
# 唯一可靠判据 = 用**出货的那个 .so** 重新跑 uniffi-bindgen，与仓库绑定逐条比值。
CHECKSUM_ASSERT_RE = re.compile(
    r"lib\.(uniffi_loy_showdown_ffi_checksum_[a-z0-9_]+)\(\)\s*!=\s*(-?\d+)\.toShort\(\)"
)
KOTLIN_DECL_RE = re.compile(r"fun (uniffi_loy_showdown_ffi_[a-z0-9_]+)\(")


def checksum_map(path: Path) -> dict[str, int]:
    text = path.read_text(encoding="utf-8", errors="replace")
    return {name: int(value) for name, value in CHECKSUM_ASSERT_RE.findall(text)}


def kotlin_decls(path: Path) -> set[str]:
    return set(KOTLIN_DECL_RE.findall(path.read_text(encoding="utf-8", errors="replace")))


def check_regen(so_path: Path, repo: Path, bindgen: str = "uniffi-bindgen") -> int:
    """用出货 .so 重新生成绑定，与仓库被消费的绑定逐条比校验值/接口集合。"""
    import subprocess
    import tempfile

    print(f".so（出货产物）: {so_path}")
    if not so_path.is_file():
        print("      .so 不存在")
        return 2
    bindings = find_bindings(repo)
    if not bindings:
        print("✗ 没有找到被消费的绑定文件")
        return 2
    with tempfile.TemporaryDirectory(prefix="loy_uniffi_") as tmp:
        # uniffi-bindgen 内部会跑 `cargo metadata` 定位 crate，必须在 FFI crate 目录里执行
        crate = repo / "core" / "ffi"
        proc = subprocess.run(
            [bindgen, "generate", "--library", str(so_path.resolve()),
             "--language", "kotlin", "--out-dir", tmp],
            capture_output=True, text=True,
            encoding="utf-8", errors="replace",
            cwd=str(crate if (crate / "Cargo.toml").is_file() else repo),
        )
        if proc.returncode != 0:
            print("✗ uniffi-bindgen 生成失败（需要把 uniffi-bindgen 放进 PATH）：")
            print((proc.stderr or proc.stdout)[-800:])
            return 2
        gen_files = list(Path(tmp).glob("**/loy_showdown_ffi.kt"))
        if not gen_files:
            print("✗ 生成目录里没有 loy_showdown_ffi.kt")
            return 2
        gen = gen_files[0]
        want_cs, want_decl = checksum_map(gen), kotlin_decls(gen)
    print(f"生成器基准: {len(want_cs)} 条 checksum / {len(want_decl)} 个接口声明")
    ok = True
    for b in bindings:
        rel = b.relative_to(repo).as_posix()
        have_cs, have_decl = checksum_map(b), kotlin_decls(b)
        print(f"绑定: {rel}（{len(have_cs)} 条 / {len(have_decl)} 个）")
        missing = sorted(set(want_cs) - set(have_cs))
        extra = sorted(set(have_cs) - set(want_cs))
        changed = sorted((k, have_cs[k], want_cs[k]) for k in set(want_cs) & set(have_cs) if want_cs[k] != have_cs[k])
        decl_gap = sorted(want_decl - have_decl) + sorted(have_decl - want_decl)
        if missing or extra or changed or decl_gap:
            ok = False
            if missing:
                print(f"  ✗ 绑定缺函数（FFI 新增但没重生成）: {', '.join(missing[:6])}")
            if extra:
                print(f"  ✗ 绑定多出已被删除的函数: {', '.join(extra[:6])}")
            for k, hv, wv in changed[:8]:
                print(f"  ✗ 校验值漂移 {k}: 绑定={hv} 实际={wv}")
            if decl_gap:
                print(f"  ✗ 接口声明差异 {len(decl_gap)} 项: {', '.join(decl_gap[:6])}")
        else:
            print("  ✓ 校验值与接口集合逐条一致")
    return 0 if ok else 1



def report(missing: list[str], extra_note: str = "") -> bool:
    if missing:
        print(f"  ✗ 缺 {len(missing)} 个 checksum 符号{extra_note}")
        for m in missing[:12]:
            print(f"      {m}")
        if len(missing) > 12:
            print(f"      … 另有 {len(missing) - 12} 个")
        return False
    print(f"  ✓ 全部齐备{extra_note}")
    return True


def check_repo(so_path: Path, repo: Path) -> int:
    print(f".so : {so_path}")
    if not so_path.is_file():
        print("      .so 不存在")
        return 1
    have = symbols(so_path.read_bytes())
    bindings = find_bindings(repo)
    if not bindings:
        print(f"✗ 在 {repo} 下没找到被消费的绑定文件（{' 或 '.join(BINDING_PATHS)}）")
        return 2
    ok = True
    for b in bindings:
        want = checksums(b.read_bytes())
        rel = b.relative_to(repo).as_posix()
        print(f"绑定: {rel}（要求 {len(want)} 个）")
        if not report(sorted(want - have)):
            ok = False
    # 各副本必须彼此一致（同一源生成的产物；漂移即两份不同批）
    uniq = {frozenset(checksums(b.read_bytes())) for b in bindings}
    if len(uniq) > 1:
        ok = False
        print("✗ 绑定副本彼此不一致（两份不同批的生成产物）：")
        for b in bindings:
            print(f"      {b.relative_to(repo).as_posix()}: {len(checksums(b.read_bytes()))} 个")
    else:
        print(f"✓ {len(bindings)} 份绑定副本一致")
    return 0 if ok else 1


def check_apk(apk: Path) -> bool:
    with zipfile.ZipFile(apk) as zf:
        names = zf.namelist()
        dex = b"".join(zf.read(n) for n in names if re.fullmatch(r"classes\d*\.dex", n))
        if not dex:
            print(f"{apk.name}: 没有 classes*.dex")
            return False
        want = checksums(dex)
        print(f"{apk.name}: 绑定要求 {len(want)} 个 checksum 符号")
        ok = True
        checked = 0
        for abi in ABIS:
            entry = f"lib/{abi}/libloy_showdown_ffi.so"
            if entry not in names:
                print(f"  - {abi}: 无 .so（该 ABI 未覆盖，跳过）")
                continue
            checked += 1
            print(f"    {abi}:", end="")
            if not report(sorted(want - symbols(zf.read(entry)))):
                ok = False
        if checked == 0:
            print("  ✗ 包里没有任何 ABI 的 libloy_showdown_ffi.so")
            ok = False
        return ok


def main(argv: list[str]) -> int:
    args = argv[1:]
    if "--regen-so" in args:
        so = Path(args[args.index("--regen-so") + 1])
        repo = Path(args[args.index("--repo") + 1]) if "--repo" in args else Path.cwd()
        bindgen = args[args.index("--bindgen") + 1] if "--bindgen" in args else "uniffi-bindgen"
        return check_regen(so, repo, bindgen)
    if "--so" in args:
        so = Path(args[args.index("--so") + 1])
        repo = Path(args[args.index("--repo") + 1]) if "--repo" in args else Path.cwd()
        return check_repo(so, repo)
    apks = [Path(a) for a in args if not a.startswith("--")]
    if not apks:
        print(__doc__)
        return 2
    ok = True
    for apk in apks:
        if not apk.exists():
            print(f"{apk}: 不存在")
            ok = False
            continue
        ok = check_apk(apk) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.exit(main(sys.argv))
