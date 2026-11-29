/**
 * Web 构建前置脚本：生成 .env.local（构建版本号注入）
 *
 * 实际效果：
 * - 计算 build_id（env 优先 → git-sha+日期+时刻 → dev），写入 web-app/.env.local
 * - vite build 自动加载 .env.local → import.meta.env.VITE_APP_BUILD_ID
 * - postbuild.mjs 读取同一 .env.local，保证 version.json 与运行时 build_id 一致
 *
 * ✅ 符合 L1-007/008（build_id 经构建期注入，无硬编码）、ADR-Web-017（版本探针）
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBuildId } from './utils.mjs';

const ENV_LOCAL = resolve(fileURLToPath(new URL('..', import.meta.url)), '.env.local');

const buildId = getBuildId();
writeFileSync(ENV_LOCAL, `VITE_APP_BUILD_ID=${buildId}\n`);
console.log(`[prebuild] build_id=${buildId} 已写入 .env.local`);
