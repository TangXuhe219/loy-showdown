/**
 * 桌面端队伍文件持久化适配层（C1 迁移，ADR-005 §3.4；对齐检查表 P1-C1）
 *
 * 职责（仅桌面壳调用，见 main.tsx 启动接线）：
 * - 检测 Tauri 运行环境（`__TAURI_INTERNALS__`）：浏览器 dev / 纯 Web 构建不注入，
 *   teamStore 保持纯 localStorage，行为完全不变
 * - 启动合并：load_teams（app_data_dir/teams.json，持久真相源）与 localStorage 镜像
 *   按 id 并集、file 优先（防 WebView2「清理缓存」误删队伍），有差异回写两侧
 * - 注入 TeamFileBackend：save_teams / delete_team 命令优先；写失败仅告警——
 *   localStorage 镜像在 teamStore 侧已同步落盘兜底
 *
 * 时序红线：本迁移先于「清理缓存」类功能存在（A15），清理实现不得触碰 teams.json。
 *
 * ✅ 符合 L1-001（数据层独立、合并纯函数下沉 teamStore）、L1-013（文件 IO 收口 Tauri command）
 */
import { invoke } from '@tauri-apps/api/core';
import {
  mergeTeamsById,
  readTeamsMirrorJson,
  registerTeamFileBackend,
  writeTeamsMirrorJson,
} from '@web/data/teamStore';

/** Tauri v2 运行环境检测（WebView2 内核由 Tauri 注入该全局；浏览器无） */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// 写命令串行化：Tauri 命令在 async runtime 并发执行，teams.json 为整包写，
// 用 promise 链保证 save_teams / delete_team 到达顺序 = 发起顺序（全量快照 + 幂等删除，任一顺序收敛）
let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite(run: () => Promise<unknown>, what: string): void {
  writeChain = writeChain
    .then(run)
    .then(() => undefined)
    .catch((e) => console.warn(`[tauriTeamPersistence] ${what} 失败（localStorage 镜像已兜底）:`, e));
}

/**
 * 启动初始化：检测 Tauri → load_teams 合并播种 → 注册后端。
 * 必须在 React 挂载前 await 完成（TeamList/TeamEdit 首帧同步读镜像，需已播种）。
 * 任何异常不向上抛（调用方 .finally 渲染），失败时本次会话维持 localStorage 兜底。
 */
export async function initTeamPersistence(): Promise<void> {
  if (!isTauriRuntime()) return;

  let fileJson: string | null = null;
  try {
    fileJson = await invoke<string>('load_teams');
  } catch (e) {
    // load 失败：不注册后端（防止用镜像覆写可能更新的文件），维持纯 localStorage 会话
    console.warn('[tauriTeamPersistence] load_teams 失败，本次会话回退 localStorage:', e);
    return;
  }

  const mergedJson = mergeTeamsById(fileJson, readTeamsMirrorJson());
  const mirrorChanged = mergedJson !== (readTeamsMirrorJson() ?? '[]');
  const fileChanged = mergedJson !== (fileJson ?? '[]');
  if (mirrorChanged) writeTeamsMirrorJson(mergedJson);
  if (fileChanged) enqueueWrite(() => invoke('save_teams', { teamsJson: mergedJson }), 'save_teams(启动合并)');

  registerTeamFileBackend({
    saveAll: (teamsJson) => {
      enqueueWrite(() => invoke('save_teams', { teamsJson }), 'save_teams');
      return Promise.resolve();
    },
    deleteById: (teamId) => {
      enqueueWrite(() => invoke('delete_team', { teamId }), 'delete_team');
      return Promise.resolve();
    },
  });
}
