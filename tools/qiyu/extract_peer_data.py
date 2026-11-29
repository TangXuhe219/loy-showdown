"""从同行工具里导出内嵌资料表 `RocoData`（gzip TSV），供 verify_peer_engine.py 复算。

用法：
    python -I tools/qiyu/extract_peer_data.py <性格推算器.exe> <输出 RocoData.tsv>

**只读静态资源，不执行该二进制。** 依赖 `dnfile`。
"""

import gzip
import io
import sys

import dnfile


def main():
    exe, dest = sys.argv[1], sys.argv[2]
    pe = dnfile.dnPE(exe)
    for r in pe.net.resources:
        if str(r.name.value) != "RocoData":
            continue
        raw = bytes(r.data)
        if raw[:2] != b"\x1f\x8b":
            raise SystemExit("RocoData 不是 gzip，格式与预期不符")
        text = gzip.decompress(raw).decode("utf-8")
        with open(dest, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        kinds = {}
        for line in text.splitlines():
            if line:
                k = line.split("\t")[0]
                kinds[k] = kinds.get(k, 0) + 1
        print(f"写入 {dest}：{len(text.splitlines())} 行 {kinds}")
        return
    raise SystemExit("未找到资源 RocoData")


if __name__ == "__main__":
    main()
