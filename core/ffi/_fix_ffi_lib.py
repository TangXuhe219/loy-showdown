# -*- coding: utf-8 -*-
# 修复 core/ffi/src/lib.rs 编译错误（dd7dc5ff 引入，P1-6 run_guarded_engine 改造不完整）：
#   A) 恢复顶部误删的 uniffi::setup_scaffolding!() 与 use std::sync::{Mutex, OnceLock}
#   B) auto_resolve_ai_pending -> Result<bool, String>（内部 return 补 Ok(..)，调用点补 ?）
#   C) resume_from_pause       -> Result<(), String>（内部 return 补 Ok(..)，调用点补 ?）
# 读取/写入均显式 UTF-8（保留 BOM 状态），避免编码损坏（git-safety 三）。
path = r"d:\VScodeWorkspace\loy_showdown\core\ffi\src\lib.rs"

with open(path, "rb") as f:
    raw = f.read()

has_bom = raw.startswith(b"\xef\xbb\xbf")
text = raw.decode("utf-8-sig") if has_bom else raw.decode("utf-8")
lines = text.split("\n")

def find_line(substr, start=0):
    for i in range(start, len(lines)):
        if substr in lines[i]:
            return i
    return -1

def region_replace(lines, start_sub, end_sub, edits):
    """区域（不含 end）内逐条 (整行old,new,期望数) 替换；断言失败即中止不写盘。"""
    s = find_line(start_sub)
    assert s != -1, f"start not found: {start_sub}"
    e = find_line(end_sub, s + 1)
    assert e != -1, f"end not found: {end_sub}"
    seg = lines[s:e]
    for old, new, want in edits:
        n = seg.count(old)
        assert n == want, f"region[{s}:{e}] whole-line '{old}' found {n}, want {want}"
        seg = [new if x == old else x for x in seg]
    lines[s:e] = seg

def print_hits(hits):
    for h in hits:
        print("   ", h)

# ---------- A) 恢复 scaffolding + imports（插到 run_guarded_engine doc 注释块前） ----------
fn_line = find_line("pub(crate) fn run_guarded_engine<T>")
assert fn_line != -1
doc_start = fn_line
while doc_start > 0 and (lines[doc_start].strip() == "" or lines[doc_start].lstrip().startswith("///")):
    doc_start -= 1
doc_start += 1
head_text = "\n".join(lines[:doc_start])
assert "setup_scaffolding" not in head_text, "A: already has setup_scaffolding"
assert "use std::sync" not in head_text, "A: already has std::sync import"
lines[doc_start:doc_start] = ["uniffi::setup_scaffolding!();", "", "use std::sync::{Mutex, OnceLock};", ""]
print("A ok: scaffolding+imports restored before line", doc_start + 1)

# ---------- B) auto_resolve_ai_pending ----------
assert lines.count("    fn auto_resolve_ai_pending(sess: &mut SessionState) -> bool {") == 1
lines = [("    fn auto_resolve_ai_pending(sess: &mut SessionState) -> Result<bool, String> {"
          if x == "    fn auto_resolve_ai_pending(sess: &mut SessionState) -> bool {" else x) for x in lines]
print("B sig ok")
region_replace(lines, "fn auto_resolve_ai_pending", "fn resume_from_pause", [
    ("                return true; // 已分胜负", "                return Ok(true); // 已分胜负", 1),
    ("                return true;", "                return Ok(true);", 1),
    ("                return false;", "                return Ok(false);", 1),
    ("        true", "        Ok(true)", 1),
])
print("B body ok")
# B-3 调用点：12 空格 x2（1574 在 step、1964 在 resume_from_pause），8 空格 x1（1646 在 step）
n = lines.count("            if !auto_resolve_ai_pending(sess) {")
assert n == 2, f"B3 12sp callers found {n}"
lines = [x.replace("            if !auto_resolve_ai_pending(sess) {",
                   "            if !auto_resolve_ai_pending(sess)? {") for x in lines]
n = lines.count("        if !auto_resolve_ai_pending(sess) {")
assert n == 1, f"B3 8sp caller found {n}"
lines = [x.replace("        if !auto_resolve_ai_pending(sess) {",
                   "        if !auto_resolve_ai_pending(sess)? {") for x in lines]
print("B callers ok")

# ---------- C) resume_from_pause ----------
assert lines.count("    fn resume_from_pause(sess: &mut SessionState) {") == 1
lines = [("    fn resume_from_pause(sess: &mut SessionState) -> Result<(), String> {"
          if x == "    fn resume_from_pause(sess: &mut SessionState) {" else x) for x in lines]
s = find_line("fn resume_from_pause")
e = find_line("fn collect_logs", s + 1)
seg = lines[s:e]
bare_ret = [f"L{i}: {x!r}" for i, x in zip(range(s + 1, e + 1), seg) if x.strip() == "return;"]
print("C bare return; hits:", len(bare_ret))
for b in bare_ret:
    print("   ", b)
assert len(bare_ret) == 5, "C: expected 5 bare return;"
seg = ["return Ok(());" if x.strip() == "return;" else x for x in seg]
# C-2 在 for 循环闭合（8 空格 "}"）后补尾表达式 Ok(())
close8 = [i for i, x in enumerate(seg) if x.strip() == "}" and x.startswith("        ") and x != "        }".lstrip() + "}" and x == "        }"]
last_for_close = None
for i in range(len(seg) - 1, -1, -1):
    if seg[i] == "        }":
        last_for_close = i
        break
assert last_for_close is not None, "C: for-loop close not found"
seg.insert(last_for_close + 1, "        Ok(())")
lines[s:e] = seg
print("C body ok")
# C-3 调用点
n = lines.count("            resume_from_pause(sess);")
assert n == 2, f"C3 callers found {n}"
lines = [x.replace("            resume_from_pause(sess);", "            resume_from_pause(sess)?;") for x in lines]
print("C callers ok")

# ---------- 写回 ----------
out = "\n".join(lines)
data = out.encode("utf-8-sig" if has_bom else "utf-8")
assert b"\xef\xbf\xbd" not in data, "mojibake guard failed"
with open(path, "wb") as f:
    f.write(data)
print("OK written. total lines", len(lines))
