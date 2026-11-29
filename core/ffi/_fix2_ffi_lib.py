# -*- coding: utf-8 -*-
# 修正：把误插入 run_guarded_engine 函数体内的 scaffolding/imports 搬到 crate 根级（头部注释之后）。
path = r"d:\VScodeWorkspace\loy_showdown\core\ffi\src\lib.rs"
with open(path, "rb") as f:
    raw = f.read()
has_bom = raw.startswith(b"\xef\xbb\xbf")
lines = raw.decode("utf-8-sig" if has_bom else "utf-8").split("\n")

# 1) 定位误插位置：run_guarded_engine fn 签名行与其后 catch_unwind 之间
sig_i = None
for i, x in enumerate(lines):
    if x.startswith("pub(crate) fn run_guarded_engine<T>") and x.rstrip().endswith("{"):
        sig_i = i
        break
assert sig_i is not None, "run_guarded_engine sig not found"
# 找该 fn 的收尾 '}'（从 sig_i 起，跟踪大括号深度）
depth = 0
fn_end = None
for j in range(sig_i, len(lines)):
    depth += lines[j].count("{") - lines[j].count("}")
    if depth == 0 and j > sig_i:
        fn_end = j
        break
assert fn_end is not None, "fn end not found"
body = lines[sig_i + 1:fn_end]
# 断言误插内容确实在函数体内
assert any("setup_scaffolding" in x for x in body), "scaffolding not inside fn body?"
assert any("use std::sync::{Mutex, OnceLock};" in x for x in body), "import not inside fn body?"
# 移除函数体内的这 4 行（setup / 空 / use / 空）
keep = [x for x in body if x.strip() not in ("uniffi::setup_scaffolding!();", "use std::sync::{Mutex, OnceLock};")]
# 压缩多余连续空行（函数体内不应有多余空行）
out_body = []
prev_blank = False
for x in keep:
    if x.strip() == "":
        if not prev_blank:
            out_body.append(x)
        prev_blank = True
    else:
        out_body.append(x)
        prev_blank = False
lines[sig_i + 1:fn_end] = out_body

# 2) 在头部注释末行（// ✅ 符合 L2-015…）之后插入根级 scaffolding + imports
hdr_i = None
for i, x in enumerate(lines):
    if x.startswith("// \u2705 \u7b26\u5408 L2-015"):
        hdr_i = i
        break
assert hdr_i is not None, "header L2-015 line not found"
block = ["uniffi::setup_scaffolding!();", "", "use std::sync::{Mutex, OnceLock};", ""]
lines[hdr_i + 1:hdr_i + 1] = block

# 3) 抽查 B/C 修复是否在文件里
joined = "\n".join(lines)
assert "fn auto_resolve_ai_pending(sess: &mut SessionState) -> Result<bool, String> {" in joined
assert "fn resume_from_pause(sess: &mut SessionState) -> Result<(), String> {" in joined
assert "resume_from_pause(sess)?;" in joined
assert joined.count("if !auto_resolve_ai_pending(sess)? {") == 3
print("B/C sanity ok")

# 4) 写回
out = "\n".join(lines)
data = out.encode("utf-8-sig" if has_bom else "utf-8")
assert b"\xef\xbf\xbd" not in data
with open(path, "wb") as f:
    f.write(data)
print("OK written, lines", len(lines))
