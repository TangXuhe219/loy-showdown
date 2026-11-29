import zipfile, json, sys

path = sys.argv[1] if len(sys.argv) > 1 else r'D:\VScodeWorkspace\loy_pack_workspace\releases\loy_showdown_v1_1.0.1.zip'
try:
    with zipfile.ZipFile(path) as z:
        data = z.read('manifest.json')
        obj = json.loads(data)
        print(json.dumps(obj, indent=2, ensure_ascii=False))
except Exception as e:
    print(f'Error: {e}', file=sys.stderr)
    sys.exit(1)