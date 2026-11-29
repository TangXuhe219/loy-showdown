#!/usr/bin/env python3
import pathlib

p = pathlib.Path("d:/VScodeWorkspace/loy_showdown/android/app/src/main/java/com/loyshowdown/app/data/api/MappingReportApi.kt")
b = p.read_bytes()

print(f"Size: {len(b)} bytes")
crlf = b.count(b"\r\n")
lf = b.count(b"\n") - crlf
cr = b.count(b"\r") - crlf
print(f"CRLF: {crlf}, LF: {lf}, CR: {cr}")

lines = b.split(b"\n")
print(f"Lines: {len(lines)}")
for i, l in enumerate(lines[:5]):
    print(f"  Line {i+1}: {len(l)} bytes, starts with: {l[:20]}")

# Check for BOM
if b[:3] == b"\xef\xbb\xbf":
    print("Has BOM (UTF-8)")
elif b[:2] == b"\xff\xfe":
    print("Has BOM (UTF-16 LE)")
elif b[:2] == b"\xfe\xff":
    print("Has BOM (UTF-16 BE)")
else:
    print("No BOM")

# Check first line content
first_line = lines[0]
print(f"\nFirst line ({len(first_line)} bytes):")
print(repr(first_line[:100]))