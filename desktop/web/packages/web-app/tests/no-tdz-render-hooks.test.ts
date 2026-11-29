/**
 * 渲染期 TDZ 回归门（2026-10-17 新增，修复「选精灵带入页面出错」后立规）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/no-tdz-render-hooks.test.ts
 *
 * 事故（2026-10-17 用户反馈）：队伍编辑里选精灵带入 → 路由 ErrorBoundary 白屏，
 * 报 "Cannot access 'he' before initialization"（`he` = 打包后 `trainingRef` 的压缩名）。
 * 根因：队友推荐 useMemo 的工厂函数在**渲染期同步执行**，却引用了声明在其后 160 行的
 * `trainingRef`（useState）——工厂执行时该 const 绑定仍在 TDZ（暂时性死区）。
 * 仅当队伍 1~5 只（穿过 memo 的早退守卫）才真正计算推荐，故「导入满 6 只队伍」不触发。
 *
 * 为什么 tsc 拦不住：闭包引用后声明是合法语法（执行时机由调用方决定），
 * TypeScript 不会报错；ESLint no-use-before-define 也未在项目中启用。
 *
 * 规约：**渲染期立即执行**的闭包——`useMemo` 工厂、`useState` 惰性初始化——
 * 禁止引用同一组件函数体内声明在后面的 const/let 绑定。
 * （function 声明与 import 有提升语义，不在此列；嵌套在工厂内的函数体不立即执行，跳过。）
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
  name: string;
  hook: string;
  declLine: number;
}

/** 收集绑定模式里的名字（数组/对象解构都展开） */
function collectBindingNames(name: ts.BindingName, out: (n: ts.Identifier) => void): void {
  if (ts.isIdentifier(name)) {
    out(name);
  } else {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, out);
    }
  }
}

/** 最近的外层函数（组件本体；hook 按规则不在函数内嵌套调用） */
function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isFunctionLike(cur)) return cur;
    cur = cur.parent;
  }
  return undefined;
}

/** 过滤「非引用位」的标识符（属性名/声明名/参数名/JSX 属性名等） */
function isReferenceIdentifier(node: ts.Identifier): boolean {
  const p = node.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === node) return false;
  if (ts.isQualifiedName(p) && p.right === node) return false;
  if (ts.isPropertyAssignment(p) && p.name === node) return false;
  if (ts.isVariableDeclaration(p) && p.name === node) return false;
  if (ts.isParameter(p) && p.name === node) return false;
  if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) && p.name === node) return false;
  if (ts.isClassDeclaration(p) && p.name === node) return false;
  if (ts.isBindingElement(p) && p.name === node) return false;
  if (ts.isJsxAttribute(p) && p.name === node) return false;
  return true;
}

/**
 * 收集工厂函数体里「渲染期即执行」的标识符引用 + 本地声明名。
 * 不进入嵌套函数体：其中引用只在之后被调用时才执行，不属于 TDZ 崩溃面。
 */
function collectFactoryRefs(fn: ts.ArrowFunction | ts.FunctionExpression): {
  refs: ts.Identifier[];
  local: Set<string>;
} {
  const refs: ts.Identifier[] = [];
  const local = new Set<string>();
  for (const param of fn.parameters) collectBindingNames(param.name, (n) => local.add(n.text));

  const walk = (node: ts.Node): void => {
    // 跳过嵌套函数（含箭头）——它们的函数体不随工厂同步执行
    if (node !== fn && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
    if (ts.isVariableDeclaration(node)) {
      collectBindingNames(node.name, (n) => local.add(n.text));
    }
    if (ts.isIdentifier(node) && node !== fn.name && isReferenceIdentifier(node)) {
      refs.push(node);
    }
    ts.forEachChild(node, walk);
  };
  walk(fn.body);
  return { refs, local };
}

function scanFile(file: string): Hit[] {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: Hit[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const hookName = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : '';
      if ((hookName === 'useMemo' || hookName === 'useState') && node.arguments.length > 0) {
        const factory = node.arguments[0];
        if (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory)) {
          const host = enclosingFunction(node);
          const body = host?.body;
          // 收集宿主函数体内的 const/let 声明位置（组件顶层的 state / 派生 const）
          const declPos = new Map<string, number>();
          if (body && ts.isBlock(body)) {
            for (const stmt of body.statements) {
              if (!ts.isVariableStatement(stmt)) continue;
              if (!(stmt.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) continue;
              for (const decl of stmt.declarationList.declarations) {
                collectBindingNames(decl.name, (n) => {
                  if (!declPos.has(n.text)) declPos.set(n.text, n.getStart(sf));
                });
              }
            }
          }
          if (declPos.size > 0) {
            const { refs, local } = collectFactoryRefs(factory);
            const hookPos = node.getStart(sf);
            for (const ref of refs) {
              if (local.has(ref.text)) continue;
              const decl = declPos.get(ref.text);
              if (decl != null && decl > hookPos) {
                hits.push({
                  file,
                  line: sf.getLineAndCharacterOfPosition(ref.getStart(sf)).line + 1,
                  name: ref.text,
                  hook: hookName,
                  declLine: sf.getLineAndCharacterOfPosition(decl).line + 1,
                });
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

test('useMemo / useState 惰性初始化不得引用后声明的 const（渲染期 TDZ）', () => {
  const all: Hit[] = [];
  for (const dir of SRC_DIRS) {
    for (const file of collectSources(dir)) all.push(...scanFile(file));
  }
  // 同一引用可能被多次收集（嵌套调用），按 文件+行+名字 去重
  const seen = new Set<string>();
  const unique = all.filter((h) => {
    const key = `${h.file}:${h.line}:${h.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const detail = unique
    .map(
      (h) =>
        `${relative(PKG_ROOT, h.file).replaceAll('\\', '/')}:${h.line} ` +
        `—— ${h.hook} 工厂引用了 "${h.name}"，但其声明在第 ${h.declLine} 行（在 hook 之后）`,
    )
    .join('\n');
  assert.equal(
    unique.length,
    0,
    `发现 ${unique.length} 处渲染期 TDZ 引用（打包后报 "Cannot access 'xx' before initialization"）：\n${detail}\n` +
      '修复：把该 const/let 声明上移到对应 useMemo/useState 之前。',
  );
});
