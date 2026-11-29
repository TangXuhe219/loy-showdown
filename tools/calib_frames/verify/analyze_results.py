"""Analyze recog_verify result.json files to understand scene detection sequence."""
import json, os, glob
from datetime import datetime, timezone, timedelta

base = r'd:\VScodeWorkspace\loy_showdown\tools\calib_frames\verify\files\recog_verify\23127PN0CC'
dirs = sorted(glob.glob(os.path.join(base, '*')))
tz = timezone(timedelta(hours=8))

print(f'Total samples: {len(dirs)}')
print()
print(f'{"Time":>15}  {"scene_type":>20}  {"conf":>8}  {"my_pet0":>20}  {"enemy_pet0":>20}  {"my_display0":>25}')
print('-' * 120)

prev_scene = None
for d in dirs:
    rf = os.path.join(d, 'result.json')
    if not os.path.exists(rf):
        continue
    try:
        with open(rf, 'r', encoding='utf-8') as f:
            data = json.load(f)
        ts = int(os.path.basename(d).split('_')[0])
        dt = datetime.fromtimestamp(ts/1000, tz=tz).strftime('%H:%M:%S.%f')[:-3]
        scene = data.get('scene_type', '?')
        conf = data.get('confidence', 0)
        my_team = data.get('my_team', [])
        en_team = data.get('enemy_team', [])
        my0 = my_team[0].get('pet_name', '?') if my_team else '?'
        en0 = en_team[0].get('pet_name', '?') if en_team else '?'
        my_disp0 = my_team[0].get('display_name', '?') if my_team else '?'

        marker = ''
        if scene != prev_scene:
            marker = ' <--- SCENE CHANGE'
            prev_scene = scene

        print(f'{dt:>15}  {scene:>20}  {conf:>8.1f}  {my0:>20}  {en0:>20}  {my_disp0:>25}{marker}')
    except Exception as e:
        ts = int(os.path.basename(d).split('_')[0])
        dt = datetime.fromtimestamp(ts/1000, tz=tz).strftime('%H:%M:%S.%f')[:-3]
        print(f'{dt:>15}  PARSE_ERROR: {e}')

# Also check for ocr_debug.json in the one sample that has it
print('\n\n--- OCR Debug (sample with ocr_debug.json) ---')
ocr_dir = os.path.join(base, '1787944503799_000')
ocr_file = os.path.join(ocr_dir, 'ocr_debug.json')
if os.path.exists(ocr_file):
    with open(ocr_file, 'r', encoding='utf-8') as f:
        ocr = json.load(f)
    print(json.dumps(ocr, indent=2, ensure_ascii=False)[:3000])

# Check meta.json from the earliest sample
print('\n\n--- Meta (earliest sample) ---')
meta_file = os.path.join(base, dirs[0].split(os.sep)[-1], 'meta.json') if dirs else None
if meta_file and os.path.exists(meta_file):
    with open(meta_file, 'r', encoding='utf-8') as f:
        meta = json.load(f)
    print(json.dumps(meta, indent=2, ensure_ascii=False))
