import subprocess
import json
import hashlib
import os
import re
import sys

def read_pubspec_version():
    with open('pubspec.yaml', 'r', encoding='utf-8') as f:
        content = f.read()
    match = re.search(r'^version:\s*(\d+\.\d+\.\d+)\+(\d+)', content, re.MULTILINE)
    if match:
        return match.group(1), int(match.group(2))
    match = re.search(r'^version:\s*(\d+\.\d+\.\d+)', content, re.MULTILINE)
    if match:
        version = match.group(1)
        parts = version.split('.')
        code = int(parts[0]) * 10000 + int(parts[1]) * 100 + int(parts[2])
        return version, code
    raise ValueError('Cannot parse version from pubspec.yaml')

def get_sha256(filepath):
    h = hashlib.sha256()
    with open(filepath, 'rb') as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()

def upload_to_r2(filepath, r2_key, access_key, secret_key, endpoint, bucket):
    env = os.environ.copy()
    env['AWS_ACCESS_KEY_ID'] = access_key
    env['AWS_SECRET_ACCESS_KEY'] = secret_key
    env['AWS_ENDPOINT_URL_S3'] = endpoint
    env['AWS_DEFAULT_REGION'] = 'auto'
    for k in ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']:
        env.pop(k, None)
    
    cmd = [
        'aws', 's3', 'cp', filepath, f's3://{bucket}/{r2_key}',
        '--cache-control', 'public, max-age=31536000, immutable',
        '--content-type', 'application/vnd.android.package-archive',
        '--endpoint-url', endpoint,
        '--no-cli-pager'
    ]
    print(f'Uploading to R2: s3://{bucket}/{r2_key}')
    result = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if result.returncode != 0:
        print(f'STDOUT: {result.stdout}')
        print(f'STDERR: {result.stderr}')
        raise RuntimeError(f'R2 upload failed')
    print('R2 upload successful')

def register_release(server_url, jwt, version, version_code, apk_url, sha256, file_size, notes):
    import urllib.request
    import urllib.error
    data = json.dumps({
        'version': version,
        'version_code': version_code,
        'apk_url': apk_url,
        'apk_sha256': sha256,
        'apk_size': file_size,
        'release_notes': notes,
        'rollout_percentage': 100
    }).encode('utf-8')
    
    req = urllib.request.Request(
        f'{server_url}/admin/app-release',
        data=data,
        headers={
            'Authorization': f'Bearer {jwt}',
            'Content-Type': 'application/json; charset=utf-8'
        },
        method='POST'
    )
    
    try:
        with urllib.request.urlopen(req) as resp:
            result = json.loads(resp.read().decode('utf-8'))
            print(f'Release registered: {result}')
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8')
        raise RuntimeError(f'API error {e.code}: {body}')

if __name__ == '__main__':
    apk_path = sys.argv[1] if len(sys.argv) > 1 else 'build/app/outputs/flutter-apk/app-release.apk'
    
    version, version_code = read_pubspec_version()
    print(f'Version: {version} ({version_code})')
    
    sha256 = get_sha256(apk_path)
    file_size = os.path.getsize(apk_path)
    print(f'SHA256: {sha256}')
    print(f'File size: {file_size} bytes')
    
    jwt = os.environ.get('LOY_RELEASE_JWT')
    server_url = os.environ.get('LOY_SERVER_URL', 'https://www.loyshowdown.com')
    access_key = os.environ.get('LOY_R2_DIST_ACCESS_KEY')
    secret_key = os.environ.get('LOY_R2_DIST_SECRET_KEY')
    endpoint = os.environ.get('LOY_R2_DIST_ENDPOINT')
    bucket = os.environ.get('LOY_R2_DIST_BUCKET', 'loy-showdown-dist')
    public_base_url = os.environ.get('LOY_R2_DIST_PUBLIC_BASE_URL', 'https://dist.loyshowdown.com')
    
    r2_key = f'apks/loy_showdown_{version}.apk'
    apk_url = f'{public_base_url}/{r2_key}'
    
    print(f'JWT: {jwt[:20]}...' if jwt else 'JWT not set')
    print(f'Server URL: {server_url}')
    print(f'APK URL: {apk_url}')
    
    upload_to_r2(apk_path, r2_key, access_key, secret_key, endpoint, bucket)
    register_release(server_url, jwt, version, version_code, apk_url, sha256, file_size, 'Phase 1 migration: ZIP -> API+R2')
