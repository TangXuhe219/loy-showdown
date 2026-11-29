/**
 * hook-in-effect 回归门（2026-10-25 P0 白屏后立规）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/no-hook-in-effect.test.ts
 *
 * 事故（2026-10-25 用户报「web 打不开」）：`App.tsx` 在 useEffect 回调体内写了
 * `if (!useAuthStore((s) => s.account)) return;`。effect 回调在 commit 阶段执行，
 * 此时 React 没有设置 hook dispatcher → 抛 React #321「Invalid hook call」，
 * 未捕获的 commit 期异常会让整棵 React 树卸载 → 页面纯白、#root 无子节点。
 *
 * 为什么 tsc / 现有门禁拦不住：语法与类型完全合法（useAuthStore 是 zustand 绑定
 * hook，同时带 getState 方法），只有运行时才炸；且 deps 数组里的同一次调用反而
 * 是合法的（deps 在渲染期求值），极易被误认为没问题。
 *
 * 规约：`useEffect / useLayoutEffect / useInsertionEffect / useMemo / useCallback /
 * useState` 的**回调函数体**内禁止调用任何 `useXxx(...)` hook；需要状态请在渲染期
 * 读取（`const x = useStore(...)`）后在回调里使用，或改用 `useXxxStore.getState()`。
 *
 * ✅ 符合 L1-003（UI 层规则一致性）、F9（错误进上下文 + 门禁防复发）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** 扫描面：Web 主体 + Windows(@web 复用) 的 desktop-app 自有源码 + shared-ui */
const SRC_DIRS = [
  join(PKG_ROOT, 'src'),
  join(PKG_ROOT, '..', 'shared-ui', 'src'),
  join(PKG_ROOT, '..', 'desktop-app', 'src'),
].filter((d) => existsSync(d));

/** 这些 hook 的回调在非渲染期（commit / 惰性初始化）执行，回调体里不能有 hook */
const RENDER_CALLBACK_HOOKS = new Set([
  'useEffect',
  'useLayoutEffect',
  'useInsertionEffect',
  'useMemo',
  'useCallback',
  'useState',
]);

const HOOK_NAME = /^use[A-Z0-9]/;

function collectSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collectSources(full, acc);
    else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) acc.push(full);
  }
  return acc;
}

interface Hit {
  file: string;
  line: number;
  outer: string;
  hook: string;
}

function scanFile(file: string, hits: Hit[]): void {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const callName = (expr: ts.Expression): string | null => {
    if (ts.isIdentifier(expr)) return expr.text;
    // useMemo 工厂可能被包成 React.useMemo
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) return expr.name.text;
    return null;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const outer = callName(node.expression);
      if (outer && RENDER_CALLBACK_HOOKS.has(outer)) {
        const cb = node.arguments[0];
        if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
          const walk = (inner: ts.Node): void => {
            if (ts.isCallExpression(inner)) {
              const innerName = callName(inner.expression);
              if (innerName && HOOK_NAME.test(innerName)) {
                const { line } = sf.getLineAndCharacterOfPosition(inner.getStart(sf));
                hits.push({ file: relative(PKG_ROOT, file), line: line + 1, outer, hook: innerName });
              }
            }
            ts.forEachChild(inner, walk);
          };
          cb.body.forEachChild(walk);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
}

test('effect/memo 回调体内不得调用 hook（React #321 白屏门禁）', () => {
  const hits: Hit[] = [];
  for (const dir of SRC_DIRS) {
    for (const file of collectSources(dir)) scanFile(file, hits);
  }

  const detail = hits.map((h) => `${h.file}:${h.line} → ${h.hook}() 出现在 ${h.outer} 回调体内`).join('\n');
  assert.equal(hits.length, 0, `发现 ${hits.length} 处非法 hook 调用：\n${detail}`);
});
