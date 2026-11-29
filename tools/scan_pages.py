import os, re, json

ROOT = "D:/VScodeWorkspace/loy_showdown"
DIRS = [
    "lib/pages",
    "lib/pages/message",
    "lib/pages/ai_battle",
    "lib/pages/web",
    "lib/pages/debug",
    "packages/battle_feature/lib/src/ui",
]

files = []
for d in DIRS:
    base = os.path.join(ROOT, d)
    if not os.path.isdir(base):
        continue
    for f in sorted(os.listdir(base)):
        if f.endswith(".dart"):
            files.append(os.path.join(base, f))

# match class XxxPage / XxxScreen ... extends ...
class_re = re.compile(r"class\s+(\w*(?:Page|Screen|Hub|View|Window|Shell))\s*(?:<[^>]*>)?\s*extends\s+(\w+)")
# constructor: const Xxx(...); or Xxx(...)
ctor_re = re.compile(r"(?:const\s+)?(\w*(?:Page|Screen|Hub|View|Window|Shell))\s*\((.*?)\)", re.S)

results = []
for fp in files:
    with open(fp, encoding="utf-8", errors="ignore") as fh:
        src = fh.read()
    for m in class_re.finditer(src):
        name = m.group(1)
        parent = m.group(2)
        # find constructor for this class
        cm = re.search(r"(?:const\s+)?" + re.escape(name) + r"\s*\((.*?)\)\s*(?:[:;{])", src, re.S)
        args = cm.group(1).strip() if cm else ""
        # strip leading "this." and whitespace
        # detect required / non-trivial args
        has_required = bool(re.search(r"required\b", args))
        # count named params that are not `super.key` or `Key? key`
        params = re.findall(r"(\w+)\??\s+(\w+)", args)
        # filter out super.key / Key? key / covariant
        real = [p for p in params if p[1] not in ("key",) and p[0] not in ("super", "Key")]
        # also detect positional required (no ? and not optional)
        positional_required = bool(re.search(r"\)\s*\(", "()"+args+"()"))  # naive
        entry = {
            "name": name,
            "parent": parent,
            "file": fp.replace(ROOT + "/", ""),
            "args": args[:200],
            "has_required": has_required,
            "param_count": len(real),
            "params": [f"{a}:{b}" for a,b in real][:8],
        }
        results.append(entry)

# Print zero-arg (easy) pages
easy = [r for r in results if not r["has_required"] and r["param_count"] == 0]
print(f"TOTAL classes: {len(results)}  EASY(zero-arg): {len(easy)}")
print("\n=== EASY (directly instantiable, still may need router/provider) ===")
for r in easy:
    print(f"{r['name']:42s} {r['parent']:22s} {r['file']}")
print("\n=== HAS REQUIRED / PARAMS ===")
for r in results:
    if r not in easy:
        print(f"{r['name']:42s} req={r['has_required']} n={r['param_count']} {r['file']} :: {r['args'][:120]}")
