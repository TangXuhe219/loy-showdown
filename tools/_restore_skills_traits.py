"""紧急还原技能和特性图标到处理前状态。

注意：
- 技能图标（skills/）和特性图标（traits/）应当保持原样，不应用 remove_icon_background.py 处理。
- 背景去除只应用于血脉（bloodline/）、buff（buffs/）等明确需要透明背景的图标。
"""
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def restore_skills_from_bak(src_dir: Path, dst_dir: Path) -> int:
    """把 src_dir 中的 JN_xxx_bak.png 还原为 dst_dir 中的 JN_xxx.png。"""
    if not src_dir.exists():
        print(f'[WARN] 技能备份目录不存在: {src_dir}')
        return 0

    restored = 0
    for src in src_dir.iterdir():
        if src.is_dir():
            continue
        if src.suffix.lower() != '.png':
            continue
        if '_bak' not in src.stem:
            continue

        # 去掉 _bak 后缀得到原始文件名
        original_stem = src.stem.replace('_bak', '')
        dst = dst_dir / (original_stem + src.suffix)
        shutil.copy2(str(src), str(dst))
        restored += 1

    return restored


def restore_traits(src_dir: Path, dst_dir: Path) -> int:
    """把 src_dir 中的特性图标直接覆盖到 dst_dir（保持同名）。"""
    if not src_dir.exists():
        print(f'[WARN] 特性备份目录不存在: {src_dir}')
        return 0

    restored = 0
    for src in src_dir.iterdir():
        if src.is_dir():
            continue
        if src.suffix.lower() not in ('.png', '.webp'):
            continue
        dst = dst_dir / src.name
        shutil.copy2(str(src), str(dst))
        restored += 1

    return restored


def remove_bak_files(dst_dir: Path) -> int:
    """清理目标目录中残留的 _bak 文件，避免混淆。"""
    removed = 0
    for p in dst_dir.iterdir():
        if p.is_file() and '_bak' in p.stem and p.suffix.lower() in ('.png', '.webp'):
            p.unlink()
            removed += 1
    return removed


def main():
    skill_backup = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'skills_bak_after_process'
    skill_dir = PROJECT_ROOT / 'assets' / 'icons' / 'skills'
    skill_dir.mkdir(parents=True, exist_ok=True)

    skill_restored = restore_skills_from_bak(skill_backup, skill_dir)
    print(f'[INFO] 技能图标已还原: {skill_restored} 个 → {skill_dir}')

    # 清理技能目录中可能残留的 _bak 文件
    skill_bak_removed = remove_bak_files(skill_dir)
    if skill_bak_removed:
        print(f'[INFO] 已清理技能目录中 {skill_bak_removed} 个 _bak 文件')

    # 特性：优先从处理前手动完整备份还原
    trait_backup_primary = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'traits_pre_bg_backup'
    trait_backup_secondary = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'traits_bak_after_process'
    trait_dir = PROJECT_ROOT / 'assets' / 'images' / 'icons' / 'traits'
    trait_dir.mkdir(parents=True, exist_ok=True)

    trait_restored = 0
    if trait_backup_primary.exists():
        trait_restored = restore_traits(trait_backup_primary, trait_dir)
        print(f'[INFO] 特性图标已从完整备份还原: {trait_restored} 个 → {trait_dir}')
    elif trait_backup_secondary.exists():
        trait_restored = restore_traits(trait_backup_secondary, trait_dir)
        print(f'[INFO] 特性图标已从部分备份还原: {trait_restored} 个 → {trait_dir}')
    else:
        print('[ERROR] 找不到特性图标备份！')

    trait_bak_removed = remove_bak_files(trait_dir)
    if trait_bak_removed:
        print(f'[INFO] 已清理特性目录中 {trait_bak_removed} 个 _bak 文件')

    # 统计当前文件数供人工核对
    skill_current = sum(
        1 for p in skill_dir.iterdir()
        if p.suffix.lower() == '.png' and '_bak' not in p.stem
    )
    trait_current = sum(
        1 for p in trait_dir.iterdir()
        if p.suffix.lower() in ('.png', '.webp') and '_bak' not in p.stem
    )
    print(f'[INFO] 当前技能目录文件数: {skill_current}（期望 554）')
    print(f'[INFO] 当前特性目录文件数: {trait_current}（期望 190）')


if __name__ == '__main__':
    main()
