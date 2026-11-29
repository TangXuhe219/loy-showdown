/**
 * Android 断言运行器（纯 Node 编排，替代 ps1，规避 IDE 终端/PowerShell 兼容问题）
 * 流程：重启 App → 导航到精灵详情页 → 设备模式全量断言
 * 日志：nav.log（导航阶段）、run4.log（断言阶段）
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 执行命令并捕获输出落盘（含异常时 stderr） */
function run(label, cmd, args) {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', timeout: 600000 });
    writeFileSync(join(HERE, `${label}.log`), out, 'utf8');
    console.log(`[${label}] exit 0`);
    return true;
  } catch (e) {
    const log = `${e.stdout ?? ''}${e.stderr ?? ''}${e.message}`;
    writeFileSync(join(HERE, `${label}.log`), log, 'utf8');
    console.log(`[${label}] exit ${e.status ?? '?'}`);
    return false;
  }
}

const navOk = run('nav', 'node', [join(HERE, 'nav_to_pet_detail.mjs'), '--reset']);
if (!navOk) { console.log('NAV_FAILED'); process.exit(1); }

const checkOk = run('run4', 'node', [
  join(HERE, 'spec_check_android.mjs'),
  '--spec', 'temp_references/docs/consistency_specs/pet_detail_page.spec.json',
  '--locators', 'tools/consistency/locators/pet_detail_page.android.json',
  '--device',
  '--report', 'tools/consistency/reports/pet_detail.android.json',
]);
console.log(checkOk ? 'CHECK_OK' : 'CHECK_FAILED');
process.exit(checkOk ? 0 : 1);
