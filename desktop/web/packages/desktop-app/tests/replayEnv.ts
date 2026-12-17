/**
 * ADR-498 回放回归（hp_flip_replay / hp_step_dedup_replay）共用的 Node 环境桩。
 * 与 panelTruthReplay.test.ts 同口径：localStorage / window / fetch / Date.now / invoke。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PKG_DIR = path.dirname(__dirname);
// 仓库根 = desktop-app → packages → web → desktop → repo。
export const REPO = path.dirname(path.dirname(path.dirname(path.dirname(PKG_DIR))));
export const WEBAPP_DATA = path.resolve(REPO, 'desktop', 'web', 'packages', 'web-app', 'public', 'data');
export const HP_FLIP_FIXTURE = path.resolve(__dirname, 'fixtures', 'hpFlipReplay', 'ledger_1797453246781_228720_2.jsonl');
const DATA_FILE_ALLOW = /^[\w.-]+\.json$/;

export const REAL_NOW = Date.now;

/** 安装回放环境桩（Date.now 走 __PANEL_REPLAY_NOW，便于 tick 时间对齐）。 */
export function installReplayEnv(): void {
  const storage = new Map<string, string>();
  const localStorageStub = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
    clear: () => storage.clear(),
  };
  (globalThis as any).localStorage = localStorageStub;
  (globalThis as any).window = { localStorage: localStorageStub };
  (globalThis as any).fetch = async (url: any) => {
    const s = String(url);
    const at = s.lastIndexOf('/data/');
    if (at >= 0) {
      const name = s.slice(at + '/data/'.length);
      if (DATA_FILE_ALLOW.test(name)) {
        const base = path.resolve(WEBAPP_DATA);
        const target = path.resolve(base, name);
        if (target.startsWith(base + path.sep) && fs.existsSync(target)) {
          return new Response(fs.readFileSync(target), { headers: { 'content-type': 'application/json' } });
        }
      }
    }
    return new Response('', { status: 404 });
  };
  Date.now = () => (globalThis as any).__PANEL_REPLAY_NOW ?? REAL_NOW();
}

/** tick answers → invoke 桩（非关键命令无答案返回 null，其余抛错 = 与 live 同口径）。 */
export function tickInvoke(
  answers: Record<string, { ok?: string; err?: string }>,
): (cmd: string) => string | null {
  return (cmd: string) => {
    const a = answers[cmd];
    if (a && a.ok !== undefined) return a.ok;
    if (
      cmd === 'assistant_panel_snapshot' ||
      cmd === 'assistant_battle_truth_snapshot' ||
      cmd === 'manual_corrections_get' ||
      cmd === 'load_assistant_own_identity' ||
      cmd === 'assistant_battle_truth_vision_evidence' ||
      cmd === 'assistant_battle_truth_vision_conflict'
    ) {
      return null;
    }
    throw new Error(`panel-replay: ${cmd} 本 tick 无答案`);
  };
}

/** 读回放 fixture 的 tick 列表（跳过 game/header 等非 tick 行）。 */
export function loadReplayTicks(file: string): any[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((l: any) => l.type === 'tick');
}
