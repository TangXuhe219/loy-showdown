#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""B3 走查结果汇总（契约级 PASS/FAIL 报告）。

依据：temp_references/docs/Android_Flutter_功能对齐差距矩阵.md 第五章。
读取 reports/walkthrough_{flutter,android}_<contractId>.json（双端 runner 输出），
按契约 ID 合并为「契约级验收报告」，同时输出 Markdown 报告文件
reports/walkthrough_summary.md。

用法：
  python tools/walkthrough/summarize_walkthrough.py [--out reports/walkthrough_summary.md]

实际实现效果：
- 每个契约输出：双端 passed（Flutter/Android）→ 契约结论（PASS=双端通过，
  PARTIAL=单端通过，FAIL=双端失败）
- 失败契约列出两端各自 FAIL 的步骤 desc + reason，便于定位
- 与 UI 汇总（tools/ui_compare/summarize_all.py）互补：USS 验外观，本脚本验交互
"""

import argparse
import json
import os
import sys

REPORTS_DIR = os.path.join(os.path.dirname(__file__), '..', '..', 'reports')


def load_results(reports_dir: str) -> dict:
    """扫描 reports/walkthrough_*.json，按契约 ID 聚合双端结果。"""
    results: dict[str, dict] = {}
    if not os.path.isdir(reports_dir):
        return results
    for name in sorted(os.listdir(reports_dir)):
        if not (name.startswith('walkthrough_') and name.endswith('.json')):
            continue
        path = os.path.join(reports_dir, name)
        with open(path, encoding='utf-8-sig') as f:
            data = json.load(f)
        contract_id = data.get('contractId', name)
        platform = data.get('platform', 'unknown')
        results.setdefault(contract_id, {})[platform] = data
    return results


def _fail_steps(data: dict) -> list[tuple[str, str]]:
    """提取失败的步骤 (desc, reason)。"""
    out = []
    for step in data.get('steps', []):
        if not step.get('pass'):
            out.append((step.get('desc', ''), step.get('reason', '')))
    return out


def summarize(results: dict) -> str:
    """生成 Markdown 契约级验收报告。"""
    lines = [
        '# B3 行为契约走查报告',
        '',
        f'> 生成时间：由 tools/walkthrough/summarize_walkthrough.py 生成',
        '> 依据：temp_references/docs/Android_Flutter_功能对齐差距矩阵.md 第五章',
        '> 说明：USS（tools/ui_compare）验证外观结构，本报告验证交互功能完整性。',
        '',
        '| 契约 ID | Flutter | Android | 结论 |',
        '|---|---|---|---|',
    ]
    for contract_id in sorted(results.keys()):
        platforms = results[contract_id]
        flutter = platforms.get('flutter')
        android = platforms.get('android')
        f_pass = flutter.get('passed') if flutter else None
        a_pass = android.get('passed') if android else None
        if f_pass is True and a_pass is True:
            verdict = '✅ PASS'
        elif f_pass is False and a_pass is False:
            verdict = '❌ FAIL'
        elif f_pass is None or a_pass is None:
            verdict = '⚠️ 单端缺失'
        else:
            verdict = '🟡 PARTIAL'
        f_mark = '✅' if f_pass else ('—' if f_pass is None else '❌')
        a_mark = '✅' if a_pass else ('—' if a_pass is None else '❌')
        lines.append(
            f'| {contract_id} | {f_mark} | {a_mark} | {verdict} |'
        )

    # 失败明细
    lines += ['', '## 失败明细', '']
    any_fail = False
    for contract_id in sorted(results.keys()):
        platforms = results[contract_id]
        for platform in ('flutter', 'android'):
            data = platforms.get(platform)
            if data is None or data.get('passed'):
                continue
            fails = _fail_steps(data)
            if not fails:
                continue
            any_fail = True
            lines.append(f'### {contract_id} · {platform}')
            lines.append('')
            for desc, reason in fails:
                lines.append(f'- **{desc}**：{reason}')
            lines.append('')
    if not any_fail:
        lines += ['（无失败契约）', '']

    # 汇总统计
    lines += ['## 统计', '']
    total = len(results)
    pass_cnt = sum(
        1 for c in results.values()
        if c.get('flutter', {}).get('passed') and c.get('android', {}).get('passed')
    )
    partial = sum(
        1 for c in results.values()
        if (c.get('flutter', {}).get('passed') or c.get('android', {}).get('passed'))
        and not (c.get('flutter', {}).get('passed') and c.get('android', {}).get('passed'))
    )
    lines += [
        f'- 契约总数：{total}',
        f'- 双端全 PASS：{pass_cnt}',
        f'- PARTIAL：{partial}',
        f'- FAIL/缺失：{total - pass_cnt - partial}',
        '',
    ]
    return '\n'.join(lines)


def main() -> None:
    # Windows 控制台默认 GBK，报告含 emoji（✅❌）会触发 UnicodeEncodeError。
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')

    parser = argparse.ArgumentParser(description='B3 走查结果汇总')
    parser.add_argument(
        '--reports', default=REPORTS_DIR,
        help=f'reports 目录（默认 {REPORTS_DIR}）',
    )
    parser.add_argument(
        '--out', default=os.path.join(REPORTS_DIR, 'walkthrough_summary.md'),
        help='输出报告路径',
    )
    args = parser.parse_args()

    results = load_results(args.reports)
    if not results:
        print('未找到任何 walkthrough_*.json 结果（先运行双端 runner）。')
        sys.exit(1)

    report = summarize(results)
    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(report)

    # stdout 摘要
    print(report)
    print(f'\n报告已写入: {out_path}')


if __name__ == '__main__':
    main()
