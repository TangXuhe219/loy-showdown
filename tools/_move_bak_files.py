"""将 skills/traits 目录中的 _bak 文件移动到临时备份目录。"""
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def move_bak_files(src_dir_rel: str, dst_dir_rel: str) -> int:
    src_dir = PROJECT_ROOT / src_dir_rel
    dst_dir = PROJECT_ROOT / 'temp_references' / 'icon_identification' / dst_dir_rel
    dst_dir.mkdir(parents=True, exist_ok=True)

    count = 0
    for p in src_dir.iterdir():
        if p.is_dir():
            continue
        if '_bak' not in p.stem:
            continue
        dst = dst_dir / p.name
        shutil.move(str(p), str(dst))
        count += 1

    print(f'[INFO] 已移动 {count} 个 _bak 文件到 {dst_dir}')
    return count


if __name__ == '__main__':
    move_bak_files('assets/icons/skills', 'skills_bak_after_process')
    move_bak_files('assets/images/icons/traits', 'traits_bak_after_process')
