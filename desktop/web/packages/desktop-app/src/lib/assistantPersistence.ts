/**
 * 悬浮助手配置 Tauri 文件镜像（批9C-1，2026-09-10；对齐 teams.json/gateway.json 模式）
 *
 * 职责（仅 main.tsx 启动接线调用）：
 * - 镜像文件：app_data_dir/assistant.json，形状 {targetProcess, hotkey, onboarded, closeBehavior}
 *   （ADR-118 起由 9C-1 三键扩为四键；旧文件缺 closeBehavior 按 `tray` 归一，向后兼容）。
 *   动机：WebView2「清理缓存」会连 localStorage 一起丢（历史坑：清缓存后热键回落默认
 *   Ctrl+Shift+F9、引导位丢失误跳引导页），文件为持久真相源；localStorage 仍为会话
 *   真相源（assistantCapture 读路径同步零改动）。
 * - 启动播种：initAssistantPersistence 读镜像 → 镜像值与当前生效值不同才写回
 *   localStorage（文件优先，对齐 tauriGatewayPersistence）→ 完成后调
 *   syncAssistantConfigToRust()。调用方必须把本函数放进 render 门（main.tsx
 *   Promise.all）：播种晚于 React 挂载会误跳引导页（App.tsx 挂载即同步读 isOnboarded），
 *   且 Rust 会按默认热键注册（9C-2 两坑）。
 * - 变更镜像：registerAssistantMirror 把写盘钩子挂到 assistantCapture 三 setter 的
 *   变更通知上，fire-and-forget 写（失败仅告警，设置流程不感知）。
 *
 * 文件 IO：复用通用命令 save_regions/load_region_config（rootDir + 纯文件名，防穿越
 * 校验在 Rust 侧），不新增专用 lib.rs 命令（9C-1 约束）；load 失败（不存在/损坏）
 * 视为无镜像，本次会话维持 localStorage 兜底。
 */
import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { safeSetItem } from '@web/utils/safeStorage';
import {
  HOTKEY_KEY,
  ONBOARDED_KEY,
  TARGET_PROCESS_KEY,
  CLOSE_BEHAVIOR_KEY,
  getCloseBehavior,
  getTargetProcessName,
  isOnboarded,
  isTauri,
  loadHotkeySettings,
  registerAssistantConfigChanged,
  syncAssistantConfigToRust,
  type CloseBehavior,
  type HotkeySettings,
} from './assistantCapture';

const MIRROR_FILE_NAME = 'assistant.json';

/** 镜像文件形状（assistant.json 顶层四键；ADR-118 起三键 + closeBehavior） */
interface AssistantMirror {
  targetProcess: string;
  hotkey: HotkeySettings;
  onboarded: boolean;
  /** ADR-118 D6：关闭主窗行为；旧文件缺键视为 `tray`（向后兼容，缺省即拍板口径） */
  closeBehavior: CloseBehavior;
}

/** 解析镜像内容（形状损坏/字段缺失视为无镜像，语义对齐 assistantCapture 读路径容错） */
function parseMirror(raw: string): AssistantMirror | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AssistantMirror>;
    const hk = parsed.hotkey;
    if (typeof parsed.targetProcess !== 'string' || typeof parsed.onboarded !== 'boolean') return null;
    if (!hk || typeof hk !== 'object' || !Array.isArray(hk.modifiers) || typeof hk.key !== 'string' || !hk.key) {
      return null;
    }
    return {
      targetProcess: parsed.targetProcess,
      hotkey: {
        enabled: hk.enabled !== false,
        modifiers: hk.modifiers.filter((m) => typeof m === 'string'),
        key: hk.key,
      },
      onboarded: parsed.onboarded,
      // ADR-118：旧镜像（9C-1 三键）无此键 ⇒ 回落 tray（默认即拍板口径；非法值同归一）。
      closeBehavior: parsed.closeBehavior === 'exit' ? 'exit' : 'tray',
    };
  } catch {
    return null;
  }
}

/** 读镜像（任一步失败 = 无镜像；不缓存，调用点仅启动播种一处） */
async function readMirror(): Promise<AssistantMirror | null> {
  try {
    const dir = await appDataDir();
    const raw = await invoke<string>('load_region_config', { rootDir: dir, fileName: MIRROR_FILE_NAME });
    return parseMirror(raw);
  } catch {
    return null;
  }
}

/** 把当前内存三值写盘（fire-and-forget；失败仅告警——localStorage 会话态不受影响） */
function writeMirror(): void {
  void (async () => {
    try {
      const dir = await appDataDir();
      const mirror: AssistantMirror = {
        targetProcess: getTargetProcessName(),
        hotkey: loadHotkeySettings(),
        onboarded: isOnboarded(),
        closeBehavior: getCloseBehavior(),
      };
      await invoke('save_regions', { rootDir: dir, fileName: MIRROR_FILE_NAME, content: JSON.stringify(mirror) });
    } catch (e) {
      console.warn('[assistantPersistence] assistant.json 写入失败（localStorage 已兜底）:', e);
    }
  })();
}

/** 启动初始化：读镜像播种 → 注册变更镜像 → 播种后同步 Rust。全路径不抛（调用方 render 门安全） */
export async function initAssistantPersistence(): Promise<void> {
  if (!isTauri()) return;

  const mirror = await readMirror();
  if (mirror) {
    // 文件优先播种：镜像值与当前生效值不同才写（直接写 localStorage，不经 setter——
    // 播种不应触发镜像回写/Rust 同步，后者统一在下方链尾做一次）
    try {
      const target = mirror.targetProcess.trim();
      if (target && target !== getTargetProcessName()) safeSetItem(TARGET_PROCESS_KEY, target);
      if (JSON.stringify(mirror.hotkey) !== JSON.stringify(loadHotkeySettings())) {
        safeSetItem(HOTKEY_KEY, JSON.stringify(mirror.hotkey));
      }
      if (mirror.onboarded && !isOnboarded()) safeSetItem(ONBOARDED_KEY, '1');
      // ADR-118：关闭行为镜像播种（文件优先；缺键解析已归一为 tray，与默认一致时零写入）。
      if (mirror.closeBehavior !== getCloseBehavior()) {
        safeSetItem(CLOSE_BEHAVIOR_KEY, mirror.closeBehavior);
      }
    } catch (e) {
      console.warn('[assistantPersistence] 镜像播种失败，本次会话维持 localStorage:', e);
    }
  }

  // 此后三 setter 变更即镜像（清缓存前留下的最近配置可恢复）
  registerAssistantConfigChanged(writeMirror);

  // 播种完成后再同步 Rust：清缓存后注册的才是恢复出的热键（否则默认热键先占位）
  await syncAssistantConfigToRust();
}
