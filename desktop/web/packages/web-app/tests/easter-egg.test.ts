/**
 * 彩蛋（隐藏界面）客户端配置单测 —— 全部是「结构性约束」的回归门。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/easter-egg.test.ts
 *
 * 本文件守的是**三条不许回退的设计口径**（ADR-088 §六/§七），任何一条被无意破坏都会红：
 * 1. **口令不得进客户端**：口令只存在服务端环境变量，客户端 bundle 内不得出现该字符串；
 * 2. **彩蛋不得有地址**：界面是覆盖层不是路由，模块不得导出路由常量；
 * 3. **下载走服务端鉴权**：客户端只声明槽位，且服务端素材目录里对应文件必须真实存在
 *    （防「服务端换了文件名 / 删了素材而客户端不知道」）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';

import * as easterEgg from '../src/config/easterEgg.ts';
import { EASTER_EGG_DOWNLOADS } from '../src/config/easterEgg.ts';
import { resolveBackdropSpec } from '../src/config/appBackdrop.ts';

/** web-app 包根目录（tests/ 的上级） */
const ROOT = path.resolve(import.meta.dirname, '..');
/** 仓库根（web-app → packages → web → desktop → 仓库根） */
const REPO = path.resolve(ROOT, '../../../..');
/** 服务端彩蛋素材目录（deploy/rust/easter_egg/，随镜像烤入 /app/easter_egg） */
const SERVER_ASSET_DIR = path.join(REPO, 'deploy', 'rust', 'easter_egg');

test('结构闸：口令不得进客户端（bundle 内不得存在口令字符串）', () => {
  // 口令已搬到服务端（EASTER_EGG_PASSCODE 环境变量），客户端只提交用户输入。
  // 若有人图省事把口令再抄回客户端做本地比对，本断言会立刻拦下。
  assert.equal(
    'EASTER_EGG_PASSCODE' in easterEgg,
    false,
    '口令必须只存在于服务端：客户端不得导出 EASTER_EGG_PASSCODE',
  );
  assert.equal(
    'matchesEasterEggPasscode' in easterEgg,
    false,
    '客户端不得自行比对口令：必须交由 POST /easter-egg/unlock 裁定',
  );
});

test('结构闸：彩蛋不得有地址（不得导出路由常量）', () => {
  // 有路由就必然有可直入的 URL、也必然进浏览器历史（可后退回来）。
  assert.equal(
    'EASTER_EGG_ROUTE' in easterEgg,
    false,
    '彩蛋界面必须保持「无地址」：覆盖层由关于页就地渲染，不注册路由',
  );
});

test('下载项：恰好两个、槽位唯一且为 1/2、服务端素材真实存在', () => {
  assert.equal(EASTER_EGG_DOWNLOADS.length, 2);
  const ids = EASTER_EGG_DOWNLOADS.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, '下载项 id 必须唯一');
  const slots = EASTER_EGG_DOWNLOADS.map((d) => d.slot).sort();
  assert.deepEqual(slots, [1, 2], '槽位必须与服务端 SLOTS 白名单一致（1 / 2）');

  for (const item of EASTER_EGG_DOWNLOADS) {
    const file = path.join(SERVER_ASSET_DIR, item.fileName);
    assert.ok(
      existsSync(file),
      `服务端素材缺失：${file}（客户端声明的文件名必须与服务端 deploy/rust/easter_egg/ 下的实际文件一致）`,
    );
  }
});

test('下载项不得携带静态素材路径（素材已无公开地址）', () => {
  // 若有人把 path 加回来，就等于又开了一条「知道路径即可直接下载」的绕过鉴权通道。
  for (const item of EASTER_EGG_DOWNLOADS) {
    assert.equal('path' in item, false, `${item.id} 不得携带静态 path：素材只能经鉴权端点下发`);
  }
});

test('彩蛋形态与常规形态立绘不同', () => {
  assert.notEqual(resolveBackdropSpec('default').image, resolveBackdropSpec('easter').image);
  assert.match(resolveBackdropSpec('easter').image, /JL_heihuajiaer\.webp$/);
  assert.match(resolveBackdropSpec('default').image, /JL_jiayi\.webp$/);
});
