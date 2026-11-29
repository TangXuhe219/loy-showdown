#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Bwiki 字段覆盖率诊断脚本

扫描 tools/cache/bwiki/pages/pets/ 下全部缓存的 .html + .raw.txt 文件，
对每个字段输出提取成功率，并生成 HTML 报告供人工排查。

用法:
    python tools/bwiki_field_coverage.py
    python tools/bwiki_field_coverage.py --html report.html
    python tools/bwiki_field_coverage.py --json parsed_data.json

输出:
    1. 控制台摘要表（字段 → 成功/失败计数 + 失败样本）
    2. HTML 报告（可浏览器打开，逐字段查看失败页面 + HTML 片段）
    3. JSON 文件（全部 594 页面的解析结果，供后续分析）
"""
import argparse
import json
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

# 添加 tools 目录到 path，复用现有解析器
TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TOOLS_DIR)

from bwiki_common import (
    parse_raw_template,
    parse_basic_info_from_html,
    parse_skills_from_html,
    parse_range_value,
    find_pet_head_icon,
    TYPE_CN_TO_EN,
    convert_bwiki_hw_to_db,
    extract_hw_from_petdata,
    is_valid_hw,
)

# ══════════════════════════════════════════════════════════════
# 常量
# ══════════════════════════════════════════════════════════════

CACHE_DIR = os.path.join(TOOLS_DIR, 'cache', 'bwiki', 'pages', 'pets')

# Bwiki 可获取的字段列表（排除 DB 生成字段）
# 格式: (db_field_name, display_name, category, is_red_line)
# category: 'basic'=基础信息, 'stat'=种族值, 'ecology'=生态, 'hw'=身高体重, 'extra'=备用字段
BWKI_FIELDS = [
    # ── 基础信息 ──
    ('primary_type',        '主属性',       'basic',  True),
    ('secondary_type',      '副属性',       'basic',  True),
    ('description',         '精灵描述',     'basic',  False),
    ('trait_name',          '特性名称',     'basic',  False),
    ('trait_description',   '特性描述',     'basic',  False),
    ('has_shiny',           '是否有异色',   'basic',  False),
    ('pet_type_label',      '精灵类型',     'basic',  False),
    ('distribution',        '分布地区',     'basic',  False),
    ('first_stage_name',    '初阶名称',     'basic',  False),
    ('pet_stage',           '精灵阶段',     'basic',  False),
    ('evolution_condition', '进化条件',     'basic',  False),
    # ── 种族值 ──
    ('hp',                  '生命',         'stat',   False),
    ('attack',              '物攻',         'stat',   False),
    ('magic_attack',        '魔攻',         'stat',   False),
    ('defense',             '物防',         'stat',   False),
    ('magic_defense',       '魔防',         'stat',   False),
    ('speed',               '速度',         'stat',   False),
    ('stat_total',          '种族资质总和', 'stat',   False),
    # ── 身高/体重 ──
    ('height_min',          '身高下限',     'hw',     False),
    ('height_max',          '身高上限',     'hw',     False),
    ('weight_min',          '体重下限',     'hw',     False),
    ('weight_max',          '体重上限',     'hw',     False),
    # ── 备用字段 ──
    ('star_value',          '星光值',       'extra',  False),
    ('review_price',        '洛克贝回顾',   'extra',  False),
    ('gender_ratio',        '性别比例',     'extra',  False),
    ('egg_group',           '蛋组',         'extra',  False),
    ('talent_list',         '特长概率表',   'extra',  False),
    ('topic_list',          '课题任务',     'extra',  False),
    # ── 资源 ──
    ('icon_url',            '头像URL',      'extra',  False),
    ('skills_count',        '技能数量',     'extra',  False),
]

# raw 模板中存在但当前 parse_raw_template 未解析的字段
# 用于审计 raw 模板字段覆盖
RAW_TEMPLATE_AUDIT_FIELDS = [
    ('体型',       'height_weight'),  # 对应 height/weight，当前被忽略
    ('重量',       'height_weight'),  # 对应 height/weight，当前被忽略
    ('图鉴课题',   'topic'),          # 课题任务，当前未从 raw 解析
    ('课题技能石', 'topic'),          # 课题技能石，当前未从 raw 解析
    ('更新版本',   'meta'),           # 更新版本，不需要写入 DB
    ('宠物立绘形态', 'meta'),         # 立绘形态，不需要写入 DB
    ('地区形态名称', 'meta'),         # 地区形态名称
    ('精灵形态',   'meta'),           # 精灵形态
]


def load_cached_pages(cache_dir):
    """加载全部缓存的 HTML + raw 文件，返回 {page_name: {html, raw}}

    自动排除非精灵页面（如「精灵筛选」列表页），这些页面不是精灵详情页，
    会导致字段覆盖率统计出现假性缺失。
    """
    # 非精灵详情页的黑名单（列表/筛选/索引页等）
    NON_PET_PAGES = {'精灵筛选'}
    pages = {}
    html_files = sorted(Path(cache_dir).glob('*.html'))
    for html_path in html_files:
        name = html_path.stem  # 如 "迪莫"
        if name in NON_PET_PAGES:
            continue
        raw_path = html_path.with_suffix('.raw.txt')
        html_text = html_path.read_text(encoding='utf-8', errors='replace')
        raw_text = ''
        if raw_path.exists():
            raw_text = raw_path.read_text(encoding='utf-8', errors='replace')
        pages[name] = {'html': html_text, 'raw': raw_text}
    return pages


def parse_page(page_name, html_text, raw_text):
    """解析单个页面，返回 merged pet_data + field_sources + raw_audit"""
    # 1. 解析 raw 模板
    raw_parsed = {}
    raw_error = None
    if raw_text:
        try:
            raw_parsed = parse_raw_template(raw_text)
        except Exception as e:
            raw_error = str(e)

    # 2. 解析 HTML
    html_parsed = {}
    html_error = None
    try:
        html_parsed = parse_basic_info_from_html(html_text, page_name)
    except Exception as e:
        html_error = str(e)

    # 3. 合并（与 scrape_pet_page 逻辑一致：raw 优先，HTML 补充）
    parsed = {}
    field_sources = {}
    html_sources = html_parsed.pop('_field_sources', {}) if html_parsed else {}

    if raw_parsed and not html_parsed:
        parsed = raw_parsed
        for k in raw_parsed:
            field_sources[k] = 'bwiki_raw'
    elif html_parsed and not raw_parsed:
        parsed = html_parsed
        for k in html_parsed:
            field_sources[k] = html_sources.get(k, 'bwiki_html')
    else:
        parsed = dict(raw_parsed)
        for k in raw_parsed:
            field_sources[k] = 'bwiki_raw'
        for k, v in html_parsed.items():
            raw_val = raw_parsed.get(k)
            if not raw_val and v:
                parsed[k] = v
                field_sources[k] = html_sources.get(k, 'bwiki_html')

    # 4. 身高/体重转换（与 scrape_pet_page 一致）
    bwiki_hw_raw = extract_hw_from_petdata(parsed)
    bwiki_hw_db = convert_bwiki_hw_to_db(bwiki_hw_raw)
    if is_valid_hw(bwiki_hw_db):
        parsed['height_min'] = bwiki_hw_db['height_min']
        parsed['height_max'] = bwiki_hw_db['height_max']
        parsed['weight_min'] = bwiki_hw_db['weight_min']
        parsed['weight_max'] = bwiki_hw_db['weight_max']
        for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
            field_sources[k] = 'bwiki_html'
    else:
        for k in ('height_min', 'height_max', 'weight_min', 'weight_max'):
            parsed[k] = None
            field_sources[k] = 'unavailable'

    # 5. 头像 URL
    icon_url = find_pet_head_icon(html_text) if html_text else None
    parsed['icon_url'] = icon_url
    field_sources['icon_url'] = 'bwiki_html' if icon_url else 'unavailable'

    # 6. 技能数量
    skills = parse_skills_from_html(html_text) if html_text else []
    parsed['skills_count'] = len(skills)

    # 7. 转换种族值 key 为 DB 列名
    parsed['hp'] = parsed.get('生命', 0)
    parsed['attack'] = parsed.get('物攻', 0)
    parsed['magic_attack'] = parsed.get('魔攻', 0)
    parsed['defense'] = parsed.get('物防', 0)
    parsed['magic_defense'] = parsed.get('魔防', 0)
    parsed['speed'] = parsed.get('速度', 0)

    # 8. raw 模板审计：检查 raw 中存在但未被解析的字段
    raw_audit = {}
    if raw_text:
        for field_name, category in RAW_TEMPLATE_AUDIT_FIELDS:
            m = re.search(rf'^\|{field_name}=(.*)$', raw_text, re.MULTILINE)
            if m:
                val = m.group(1).strip()
                raw_audit[field_name] = val  # 空字符串也算"存在"

    return parsed, field_sources, raw_audit, raw_error, html_error


def check_field_value(parsed, field_name):
    """检查字段值是否有效（非 None、非空字符串、非 0 值的种族值）"""
    val = parsed.get(field_name)
    if val is None:
        return False, 'None'
    if isinstance(val, str) and val.strip() == '':
        return False, 'empty_string'
    if isinstance(val, (int, float)) and val == 0 and field_name in (
        'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'
    ):
        return False, 'zero'
    # has_shiny=0 是有效值（表示没有异色）
    if field_name == 'has_shiny':
        return True, str(val)
    return True, str(val)[:100]


def extract_html_snippet(html_text, keyword, context=200):
    """从 HTML 中提取包含关键词的片段"""
    idx = html_text.find(keyword)
    if idx == -1:
        return None
    start = max(0, idx - context)
    end = min(len(html_text), idx + len(keyword) + context)
    snippet = html_text[start:end]
    # 清理多余的空白
    snippet = re.sub(r'\s+', ' ', snippet)
    return snippet


def generate_console_report(field_results, total_pages, raw_audit_summary):
    """生成控制台摘要报告"""
    print('\n' + '=' * 80)
    print(f'Bwiki 字段覆盖率诊断报告（共 {total_pages} 个缓存页面）')
    print('=' * 80)

    # 按类别分组
    categories = defaultdict(list)
    for field_name, display, category, is_red in BWKI_FIELDS:
        categories[category].append((field_name, display, is_red))

    category_names = {
        'basic':  '基础信息',
        'stat':   '种族值',
        'hw':     '身高/体重',
        'extra':  '备用字段',
    }

    for cat in ['basic', 'stat', 'hw', 'extra']:
        if cat not in categories:
            continue
        print(f'\n── {category_names[cat]} ──')
        print(f'{"字段":<20} {"成功":>6} {"失败":>6} {"成功率":>8}  失败样本(前5)')
        print('-' * 80)
        for field_name, display, is_red in categories[cat]:
            results = field_results[field_name]
            success = sum(1 for r in results if r[1])
            fail = total_pages - success
            rate = success / total_pages * 100 if total_pages > 0 else 0
            fail_samples = [r[0] for r in results if not r[1]][:5]
            red_mark = ' [红线]' if is_red else ''
            fail_str = ', '.join(fail_samples) if fail_samples else ''
            # 截断过长的失败样本
            if len(fail_str) > 60:
                fail_str = fail_str[:57] + '...'
            print(f'{display:<18}{red_mark:<6} {success:>6} {fail:>6} {rate:>7.1f}%  {fail_str}')

    # raw 模板审计
    print(f'\n── Raw 模板字段审计（未被 parse_raw_template 解析的字段）──')
    print(f'{"字段":<20} {"存在":>6} {"非空":>6} {"空值":>6} {"覆盖率":>8}  样本(前5)')
    print('-' * 80)
    for field_name, category in RAW_TEMPLATE_AUDIT_FIELDS:
        stats = raw_audit_summary[field_name]
        exist = stats['exist']
        non_empty = stats['non_empty']
        empty = stats['empty']
        rate = exist / total_pages * 100 if total_pages > 0 else 0
        samples = non_empty[:5]
        sample_str = ', '.join(f'{s[0]}={s[1]}' for s in samples)
        if len(sample_str) > 60:
            sample_str = sample_str[:57] + '...'
        print(f'{field_name:<18} {exist:>6} {len(non_empty):>6} {len(empty):>6} {rate:>7.1f}%  {sample_str}')


def generate_html_report(field_results, raw_audit_summary, page_details,
                         total_pages, output_path):
    """生成 HTML 报告"""
    # 按类别分组
    categories = {}
    for field_name, display, category, is_red in BWKI_FIELDS:
        if category not in categories:
            categories[category] = []
        categories[category].append((field_name, display, is_red))

    category_names = {
        'basic':  '基础信息',
        'stat':   '种族值',
        'hw':     '身高/体重',
        'extra':  '备用字段',
    }

    html_parts = []
    html_parts.append(f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>Bwiki 字段覆盖率诊断报告</title>
<style>
body {{ font-family: "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif; margin: 20px; background: #f5f5f5; }}
h1 {{ color: #333; }}
h2 {{ color: #4B3FE3; border-bottom: 2px solid #4B3FE3; padding-bottom: 5px; margin-top: 30px; }}
h3 {{ color: #555; }}
table {{ border-collapse: collapse; width: 100%; margin: 10px 0; background: white; }}
th, td {{ border: 1px solid #ddd; padding: 8px 12px; text-align: left; }}
th {{ background: #4B3FE3; color: white; }}
tr:nth-child(even) {{ background: #f9f9f9; }}
.red {{ color: #e8463a; font-weight: bold; }}
.yellow {{ color: #efaa17; }}
.green {{ color: #1dc981; }}
.fail-list {{ margin: 5px 0; }}
.fail-item {{ background: #fff3f3; border-left: 3px solid #e8463a; padding: 8px 12px; margin: 4px 0; font-size: 13px; }}
.fail-item .name {{ font-weight: bold; color: #333; }}
.fail-item .reason {{ color: #999; margin-left: 8px; }}
.snippet {{ background: #f5f5f5; padding: 6px; margin: 4px 0; font-family: monospace; font-size: 12px; word-break: break-all; max-height: 100px; overflow-y: auto; border: 1px solid #ddd; }}
.summary {{ display: inline-block; padding: 4px 12px; border-radius: 4px; margin: 2px; }}
.summary.good {{ background: #e8f5e9; color: #2e7d32; }}
.summary.warn {{ background: #fff8e1; color: #f57f17; }}
.summary.bad {{ background: #ffebee; color: #c62828; }}
</style>
</head>
<body>
<h1>Bwiki 字段覆盖率诊断报告</h1>
<p>共扫描 <strong>{total_pages}</strong> 个缓存页面</p>
''')

    # 摘要表
    html_parts.append('<h2>覆盖率摘要</h2>')
    html_parts.append('<table><tr><th>类别</th><th>字段</th><th>成功</th><th>失败</th><th>成功率</th></tr>')
    for cat in ['basic', 'stat', 'hw', 'extra']:
        for field_name, display, is_red in categories.get(cat, []):
            results = field_results[field_name]
            success = sum(1 for r in results if r[1])
            fail = total_pages - success
            rate = success / total_pages * 100 if total_pages > 0 else 0
            css = 'good' if rate >= 95 else ('warn' if rate >= 80 else 'bad')
            red_mark = ' <span class="red">[红线]</span>' if is_red else ''
            html_parts.append(
                f'<tr><td>{category_names[cat]}</td>'
                f'<td>{display}{red_mark}</td>'
                f'<td>{success}</td><td>{fail}</td>'
                f'<td><span class="summary {css}">{rate:.1f}%</span></td></tr>'
            )
    html_parts.append('</table>')

    # raw 模板审计
    html_parts.append('<h2>Raw 模板字段审计</h2>')
    html_parts.append('<p>以下字段存在于 Bwiki raw 模板中，但当前 <code>parse_raw_template()</code> 未解析或忽略了它们。</p>')
    html_parts.append('<table><tr><th>字段</th><th>存在</th><th>非空</th><th>空值</th><th>覆盖率</th><th>非空样本</th></tr>')
    for field_name, category in RAW_TEMPLATE_AUDIT_FIELDS:
        stats = raw_audit_summary[field_name]
        exist = stats['exist']
        non_empty = stats['non_empty']
        empty = stats['empty']
        rate = exist / total_pages * 100 if total_pages > 0 else 0
        css = 'good' if rate >= 95 else ('warn' if rate >= 50 else 'bad')
        samples_html = '<br>'.join(f'{s[0]} = <code>{s[1]}</code>' for s in non_empty[:5])
        html_parts.append(
            f'<tr><td>{field_name}</td><td>{exist}</td>'
            f'<td>{len(non_empty)}</td><td>{len(empty)}</td>'
            f'<td><span class="summary {css}">{rate:.1f}%</span></td>'
            f'<td>{samples_html}</td></tr>'
        )
    html_parts.append('</table>')

    # 逐字段失败详情
    html_parts.append('<h2>失败详情（逐字段）</h2>')
    for cat in ['basic', 'stat', 'hw', 'extra']:
        cat_fields = categories.get(cat, [])
        if not cat_fields:
            continue
        html_parts.append(f'<h3>{category_names[cat]}</h3>')
        for field_name, display, is_red in cat_fields:
            results = field_results[field_name]
            fail_entries = [(name, reason, detail) for name, ok, reason, detail in results if not ok]
            if not fail_entries:
                html_parts.append(
                    f'<p><strong>{display}</strong>: <span class="green">全部成功 ✓</span></p>'
                )
                continue
            red_mark = ' <span class="red">[红线]</span>' if is_red else ''
            html_parts.append(
                f'<div class="fail-list"><strong>{display}</strong>{red_mark} '
                f'— {len(fail_entries)} 个失败:'
            )
            for name, reason, detail in fail_entries[:30]:
                html_parts.append(f'<div class="fail-item">')
                html_parts.append(f'<span class="name">{name}</span>')
                html_parts.append(f'<span class="reason">({reason})</span>')
                if detail:
                    html_parts.append(f'<div class="snippet">{detail}</div>')
                html_parts.append(f'</div>')
            if len(fail_entries) > 30:
                html_parts.append(f'<p>...还有 {len(fail_entries) - 30} 个</p>')
            html_parts.append('</div>')

    html_parts.append('</body></html>')

    with open(output_path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(html_parts))


def main():
    parser = argparse.ArgumentParser(description='Bwiki 字段覆盖率诊断')
    parser.add_argument('--cache-dir', default=CACHE_DIR,
                        help='缓存目录 (默认: tools/cache/bwiki/pages/pets)')
    parser.add_argument('--html', default=None,
                        help='HTML 报告输出路径')
    parser.add_argument('--json', default=None,
                        help='JSON 解析结果输出路径')
    parser.add_argument('--verbose', '-v', action='store_true',
                        help='显示详细日志')
    args = parser.parse_args()

    # 默认输出路径
    if args.html is None:
        args.html = os.path.join(TOOLS_DIR, 'reports', 'bwiki_field_coverage.html')
    if args.json is None:
        args.json = os.path.join(TOOLS_DIR, 'reports', 'bwiki_field_coverage.json')

    # 确保输出目录存在
    os.makedirs(os.path.dirname(args.html), exist_ok=True)
    os.makedirs(os.path.dirname(args.json), exist_ok=True)

    # 加载缓存页面
    print(f'扫描缓存目录: {args.cache_dir}')
    pages = load_cached_pages(args.cache_dir)
    total = len(pages)
    print(f'共找到 {total} 个缓存页面')

    if total == 0:
        print('错误: 未找到缓存页面，请先运行 update_bwiki_data.py --dry-run')
        sys.exit(1)

    # 初始化结果容器
    field_results = {f[0]: [] for f in BWKI_FIELDS}
    raw_audit_summary = {f[0]: {'exist': 0, 'non_empty': [], 'empty': []}
                         for f in RAW_TEMPLATE_AUDIT_FIELDS}
    all_parsed = {}

    # 逐页面解析
    for i, (page_name, page_data) in enumerate(sorted(pages.items()), 1):
        if args.verbose:
            print(f'[{i}/{total}] {page_name}')

        parsed, field_sources, raw_audit, raw_err, html_err = parse_page(
            page_name, page_data['html'], page_data['raw']
        )

        all_parsed[page_name] = {
            'parsed': {k: v for k, v in parsed.items()},
            'field_sources': field_sources,
            'raw_audit': raw_audit,
            'raw_error': raw_err,
            'html_error': html_err,
        }

        # 检查每个字段
        for field_name, display, category, is_red in BWKI_FIELDS:
            ok, reason = check_field_value(parsed, field_name)
            detail = None
            if not ok:
                # 为失败字段生成诊断信息
                if field_name in ('height_min', 'height_max', 'weight_min', 'weight_max'):
                    # 身高/体重：检查 raw 模板和 HTML
                    raw_val = raw_audit.get('体型', '') if field_name.startswith('height') else raw_audit.get('重量', '')
                    kw = '身高' if field_name.startswith('height') else '体重'
                    snippet = extract_html_snippet(page_data['html'], f'信息图标 {kw}')
                    parts = []
                    if raw_val:
                        parts.append(f'raw模板有值: {raw_val}')
                    if snippet:
                        parts.append(f'HTML片段: {snippet[:200]}')
                    if not parts:
                        parts.append('raw模板和HTML均未找到数据')
                    detail = ' | '.join(parts)
                elif field_name == 'description':
                    snippet = extract_html_snippet(page_data['html'], 'sprite-info-desc')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                    raw_val = page_data['raw']
                    m = re.search(r'^\|精灵描述=(.*)$', raw_val, re.MULTILINE)
                    if m:
                        detail = (detail or '') + f' | raw值: {m.group(1).strip()[:100]}'
                elif field_name in ('trait_name', 'trait_description'):
                    snippet = extract_html_snippet(page_data['html'], 'sprite-info-trait')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'gender_ratio':
                    snippet = extract_html_snippet(page_data['html'], '性别')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'egg_group':
                    snippet = extract_html_snippet(page_data['html'], '蛋组')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'stat_total':
                    snippet = extract_html_snippet(page_data['html'], 'sprite-info-attrsum')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'star_value':
                    snippet = extract_html_snippet(page_data['html'], '星光')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'review_price':
                    snippet = extract_html_snippet(page_data['html'], '洛克贝')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'talent_list':
                    snippet = extract_html_snippet(page_data['html'], 'sprite-nature-talent')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'topic_list':
                    snippet = extract_html_snippet(page_data['html'], 'sprite-topic-item')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name == 'icon_url':
                    snippet = extract_html_snippet(page_data['html'], 'Head')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                elif field_name in ('primary_type', 'secondary_type'):
                    snippet = extract_html_snippet(page_data['html'], '属性克制')
                    if snippet:
                        detail = f'HTML片段: {snippet[:200]}'
                    raw_m = re.search(r'^\|主属性=(.*)$', page_data['raw'], re.MULTILINE)
                    if raw_m:
                        detail = (detail or '') + f' | raw主属性: {raw_m.group(1).strip()}'

            field_results[field_name].append((page_name, ok, reason, detail))

        # raw 模板审计
        for field_name, category in RAW_TEMPLATE_AUDIT_FIELDS:
            val = raw_audit.get(field_name)
            if val is not None:
                raw_audit_summary[field_name]['exist'] += 1
                if val.strip():
                    raw_audit_summary[field_name]['non_empty'].append((page_name, val))
                else:
                    raw_audit_summary[field_name]['empty'].append(page_name)

    # 控制台报告
    generate_console_report(field_results, total, raw_audit_summary)

    # HTML 报告
    generate_html_report(field_results, raw_audit_summary, all_parsed, total, args.html)
    print(f'\nHTML 报告已生成: {args.html}')

    # JSON 报告
    # 序列化时处理 None 和非 JSON 原生类型
    def _safe_json(obj):
        if isinstance(obj, (str, int, float, bool, type(None))):
            return obj
        if isinstance(obj, dict):
            return {k: _safe_json(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [_safe_json(v) for v in obj]
        return str(obj)

    with open(args.json, 'w', encoding='utf-8') as f:
        json.dump(_safe_json(all_parsed), f, ensure_ascii=False, indent=2)
    print(f'JSON 数据已生成: {args.json}')


if __name__ == '__main__':
    main()
