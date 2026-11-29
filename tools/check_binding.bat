@echo off
cd /d "d:\VScodeWorkspace\loy_showdown"
echo === 检查绑定文件 ===
python -c "
import os, sys
from pathlib import Path

root = Path('d:/VScodeWorkspace/loy_showdown')
checks = {
    '`recognizeScene`(`ocrText`: kotlin.String, `inBattle`: kotlin.Boolean)': '场景检测 recognizeScene(ocrText, inBattle)',
    '`recognizeSceneV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)': '场景检测 recognizeSceneV2(..., inBattle)',
    '`recognizeSceneWithRegions`(`ocrText`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)': '场景检测 recognizeSceneWithRegions(..., inBattle)',
    '`recognizeLineup`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt, `ocrText`: kotlin.String, `regionsJson`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)': '阵容识别 recognizeLineup(..., inBattle)',
    '`recognizeLineupV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)': '阵容识别 recognizeLineupV2(..., inBattle)',
    '`computeColorFingerprint`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)': '颜色指纹 computeColorFingerprint',
    '`computePhash`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)': 'pHash computePhash',
}

# 2026-09-18：原子串未含生成器的反引号包裹（实际形如 `recognizeScene`(`ocrText`），一直误报 ✗；
# 同批为五个 FFI 入口补 in_battle 断言（结算判据单条件化 + 「仅对局中采信」门禁）。
for name in ['loy_showdown_ffi.kt']:
    # 绑定唯一存放于 :core:data 模块（2026-08-27 修复 UniFFI checksum 崩溃：
    # 双份同包名类会导致 dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）
    for base in [root / 'android/core/data/src/main/java/com/loyshowdown/core/data/uniffi/loy_showdown_ffi',
                 root / 'android/app/libs/uniffi/loy_showdown_ffi']:
        path = base / name
        if not path.exists():
            continue
        print(f'\n{path.name} ({path.stat().st_size} bytes):')
        content = path.read_text(encoding='utf-8')
        for sig, desc in checks.items():
            found = sig in content
            print(f'  {\"✓\" if found else \"✗\"} {desc}')
"
echo.
echo === 重新生成绑定 ===
cd /d "d:\VScodeWorkspace\loy_showdown\core\ffi"
python -c "
import subprocess, sys
from pathlib import Path

root = Path('d:/VScodeWorkspace/loy_showdown')
lib = root / 'core/target/release/loy_showdown_ffi.dll'
if not lib.exists():
    lib = root / 'core/target/release/libloy_showdown_ffi.dll'
if not lib.exists():
    print('错误: 未找到库')
    sys.exit(1)

print(f'使用库: {lib} ({lib.stat().st_size} bytes)')

out = root / 'android/app/libs'
out.mkdir(parents=True, exist_ok=True)

r = subprocess.run(['uniffi-bindgen', 'generate', '--library', str(lib),
    '--language', 'kotlin', '--out-dir', str(out)],
    capture_output=True, text=True)
if r.returncode != 0:
    print(f'失败: {r.stderr}')
    sys.exit(1)
print('成功')

# 复制到源码目录
# 唯一存放于 :core:data 模块（2026-08-27 修复 UniFFI checksum 崩溃：双份同包名类会
# 导致 dex 合并后运行期解析到旧绑定 → checksum 与 .so 不匹配崩溃）
src = out / 'uniffi/loy_showdown_ffi/loy_showdown_ffi.kt'
dst = root / 'android/core/data/src/main/java/com/loyshowdown/core/data/uniffi/loy_showdown_ffi/loy_showdown_ffi.kt'
dst.parent.mkdir(parents=True, exist_ok=True)
import shutil
shutil.copy2(src, dst)
print(f'已复制: {dst} ({dst.stat().st_size} bytes)')

# 验证
content = dst.read_text(encoding='utf-8')
checks = {
    '`recognizeScene`(`ocrText`: kotlin.String, `inBattle`: kotlin.Boolean)': '场景检测 recognizeScene(ocrText, inBattle)',
    '`recognizeSceneV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)': '场景检测 recognizeSceneV2(..., inBattle)',
    '`recognizeSceneWithRegions`(`ocrText`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)': '场景检测 recognizeSceneWithRegions(..., inBattle)',
    '`recognizeLineup`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt, `ocrText`: kotlin.String, `regionsJson`: kotlin.String, `regionTextsJson`: kotlin.String, `inBattle`: kotlin.Boolean)': '阵容识别 recognizeLineup(..., inBattle)',
    '`recognizeLineupV2`(`ocrText`: kotlin.String, `roiRegions`: List<FfiRoiRegionInput>, `inBattle`: kotlin.Boolean)': '阵容识别 recognizeLineupV2(..., inBattle)',
    '`computeColorFingerprint`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)': '颜色指纹 computeColorFingerprint',
    '`computePhash`(`rgbaBytes`: kotlin.ByteArray, `width`: kotlin.UInt, `height`: kotlin.UInt)': 'pHash computePhash',
}
all_ok = True
for sig, desc in checks.items():
    found = sig in content
    if not found: all_ok = False
    print(f'  {\"✓\" if found else \"✗\"} {desc}')
sys.exit(0 if all_ok else 1)
"
echo.
echo === 完成 ===
pause