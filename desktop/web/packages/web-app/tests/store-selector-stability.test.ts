/**
 * 状态选择器稳定性回归门（2026-10-06 新增，修复 React #185 后立规）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/store-selector-stability.test.ts
 *
 * 背景（生产事故 2026-10-06）：ADR-076 v2.0 把「隔离消息过滤」写成
 *   useAiAssistantStore((s) => s.messages.filter((m) => m.isolated))
 * zustand v5 已**移除内建浅比较**，选择器每次返回新数组 ⇒ useSyncExternalStore 快照恒不稳定
 * ⇒ 「Maximum update depth exceeded」(React error #185) ⇒ 路由 ErrorBoundary 兜底白屏。
 * 命中页面：/team-edit（AdvisorFloatBall）与 /ai-assistant（AiAssistantPage），线上全量用户可见。
 *
 * 规约：**订阅原始值，派生放 useMemo**（或 zustand 的 useShallow）。
 * 本测试用静态扫描把该类写法挡在提交前——它不需要渲染，因此比 e2e 更快更稳。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = fileURLToPath(new URL('../src', import.meta.url));

/** 递归收集 src 下的 ts/tsx 源码 */
function collectSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collectSources(full, acc);
    } else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) {
      acc.push(full);
    }
  }
  return acc;
}

/** 不稳定选择器特征（每条都实测可触发 #185） */
const UNSAFE_PATTERNS: { name: string; re: RegExp; fix: string }[] = [
  {
    name: '选择器内调用数组方法（filter/map/slice/sort…）返回新引用',
    re: /Store\(\s*\(s\)\s*=>\s*s\.[A-Za-z0-9_]+\.(filter|map|slice|concat|sort|flatMap|reverse)\(/,
    fix: '改为 const raw = useXStore((s) => s.field); const derived = useMemo(() => raw.filter(...), [raw]);',
  },
  {
    name: '选择器返回对象字面量（每次新引用）',
    re: /Store\(\s*\(s\)\s*=>\s*\(\{/,
    fix: '改为逐个字段订阅，或使用 zustand 的 useShallow 包裹选择器。',
  },
];

test('store 选择器不得返回新引用（zustand v5 ⇒ React #185）', () => {
  const violations: string[] = [];

  for (const file of collectSources(SRC_DIR)) {
    const rel = relative(SRC_DIR, file).replaceAll('\\', '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      // 跳过注释行，避免文档里举例被误判
      const code = line.trim();
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
      for (const { name, re, fix } of UNSAFE_PATTERNS) {
        if (re.test(line)) {
          violations.push(`  ${rel}:${i + 1}\n    命中：${name}\n    代码：${code}\n    改法：${fix}`);
        }
      }
    });
  }

  assert.equal(
    violations.length,
    0,
    `发现 ${violations.length} 处不稳定 store 选择器（会触发 React #185 无限更新）：\n${violations.join('\n')}`,
  );
});
