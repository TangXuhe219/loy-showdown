# -*- coding: utf-8 -*-
"""检查 Kotlin 编译产物数量与关键 class 时间戳。"""
import os

out = []
base = r"d:\VScodeWorkspace\loy_showdown\android\app\build\tmp\kotlin-classes\debug"
count = 0
if os.path.isdir(base):
    for root, _, files in os.walk(base):
        count += len(files)
out.append("kotlin_classes_count: %d" % count)
key = os.path.join(base, "com", "loyshowdown", "app", "ui", "screens", "TransmissionScreenKt.class")
out.append("TransmissionScreenKt exists: %s" % os.path.exists(key))
if os.path.exists(key):
    import time
    out.append("mtime: %s" % time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(os.path.getmtime(key))))
apk = r"d:\VScodeWorkspace\loy_showdown\android\app\build\outputs\apk\debug\app-debug.apk"
out.append("APK exists: %s" % os.path.exists(apk))
with open(r"d:\VScodeWorkspace\loy_showdown\reports\build_check.txt", "w", encoding="utf-8") as f:
    f.write("\n".join(out))
print("written")
