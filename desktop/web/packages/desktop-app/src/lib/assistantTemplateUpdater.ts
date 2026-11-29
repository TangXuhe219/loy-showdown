/**
 * 远端识别模板热更消费端（8B-3，TS 移植 Android RemoteTemplateUpdater / ADR-013 S1-1，2026-09-10）。
 *
 * 闭环位置：服务端 /phash 通道（latest → packages/{version}/{filename} 下载）→
 * 本模块下载校验 → 落盘 assets/config（save_regions Tauri 命令，`.bin` 以 `.b64`
 * 文本形态落盘规避 String 通道字节损坏）→ digitTemplates.loadDigitMatcher override
 * 优先加载即生效（桌面加载链不缓存 override，**下一局/下次识别生效**，无需重启）。
 *
 * 行为约定（对齐 Android）：
 * - 静默容错：任一步失败仅返回 reason，不抛出、不阻断主链路（识别回退内置模板）；
 * - 节流：CHECK_INTERVAL_MS（12h）内不重复检查（页面挂载触发点共用）；
 * - 完整性：逐文件 sha256 + size 校验，任一失败全部放弃（不落半套模板）；
 * - 已应用版本记录在 localStorage：同版本跳过下载（Android 侧另有磁盘 size 复核，
 *   桌面 override 落盘为 b64 文本，size 复核改为「应用清单 manifest 比对」，语义等价）；
 * - 服务端版本回退（activate 到旧版）同样走「版本号变化 → 重下」。
 *
 * regions_override 热更语义（Android RegionConfigLoader §4.1-2 对齐）：
 * loadRegionConfigWithOverride 优先读 assets/config/regions_override/{同名文件}
 * （每次直读磁盘不缓存，手动放置/热更即生效），回退 assets/config/{文件}；
 * family 一致性由「同名文件 = 同家族」天然保证。
 *
 * URL 安全：仅允许 http/https；目标 host 为用户在设置页显式配置的网关基地址
 * （gatewayConfig 归一化存储，与离线闸门/健康探针同一信任来源），非不可信输入。
 */
import { invoke } from '@tauri-apps/api/core';
import { getAccessToken } from '@web/stores/authStore';
// 批9C-1：节流/版本/清单三键读写收敛 safeStorage（原本地 try-catch 壳同语义）
import { safeGetItem, safeRemoveItem, safeSetItem } from '@web/utils/safeStorage';
import { getGatewayApiBase } from './gatewayConfig';
// V42o：模板热更落盘后重载宿主识别引擎（前端侧仅需清状态缓存 + 记录留痕）。
import { resetRecognitionEngine } from './assistantRecognitionEngine';
import { diagLog } from './assistantCapture';

/** 检查节流：12 小时内不重复（Android CHECK_INTERVAL_MS 同值）。 */
const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** localStorage 键（节流时间戳 / 已应用版本 / 已应用文件清单）。 */
const KEY_LAST_CHECK_MS = 'remote_template.last_check_ms';
const KEY_APPLIED_VERSION = 'remote_template.applied_version';
const KEY_APPLIED_MANIFEST = 'remote_template.applied_manifest';

/**
 * 远端热更目标文件（与服务端 /phash 包白名单、digitTemplates override 消费名一致；
 * Android RemoteTemplateUpdater.TEMPLATE_FILES 同集）。
 */
const TEMPLATE_FILES = new Set([
  'head_template_index.json',
  'head_templates.bin',
  'head-templates_template_index.json',
  'head-templates_templates.bin',
  // 识别域训练闭环 M3：**附加样本索引**（`tools/recognition_train/run_pipeline.py` 产物）。
  // 命名含版本号 ⇒ 用前缀匹配放行（见 `isAllowedTemplateFile`），基础索引语义不变。
  'head-templates_template_extra_v',
]);

/**
 * 白名单判定：基础四件精确匹配；训练闭环产物以 `head-templates_template_extra_v` 前缀放行
 * （文件名形如 `head-templates_template_extra_v20260925-1.json|.bin`）；
 * 2026-10-18 标定热更：`regions_*.json` 严格字符集放行（拒路径分隔符/`..`）。
 * 只允许 .json / .bin 两种扩展名，其余一律拒绝（与既有白名单纪律一致）。
 */
function isAllowedTemplateFile(name: string): boolean {
  if (TEMPLATE_FILES.has(name)) return true;
  if (/^head-templates_template_extra_v[0-9A-Za-z._-]+\.(json|bin)$/.test(name)) return true;
  if (/^regions_[A-Za-z0-9_.()-]+\.json$/.test(name) && !name.includes('..')) return true;
  return false;
}

/** /phash/latest 清单条目（服务端 routes/phash.rs 契约）。 */
interface PhashFileMeta {
  path: string;
  sha256: string;
  size: number;
}

/** 热更检查结果（供调用方提示/诊断）。 */
export interface TemplateUpdateResult {
  applied: boolean;
  version: string;
  /** 未应用原因（applied=false 时人读；诊断用）。 */
  reason?: string;
}

/** 请求 URL 校验：仅允许 http/https（Mimosa 约束；网关基地址已归一化，双保险）。 */
function assertHttpUrl(url: string): void {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`仅允许 http/https: ${u.protocol}`);
  }
}

async function fetchWithAuth(url: string, token: string): Promise<Response> {
  assertHttpUrl(url);
  return fetch(url, { headers: { Authorization: `Bearer ${token}` } });
}

/** sha256 hex（WebCrypto；非安全上下文抛错由上层静默兜底）。 */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function base64FromBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function readLocal(key: string): string | null {
  return safeGetItem(key);
}

function writeLocal(key: string, value: string | null): void {
  if (value === null) safeRemoveItem(key);
  else safeSetItem(key, value);
}

/** 重置节流窗（诊断/手动触发用）。 */
export function resetTemplateUpdateThrottle(): void {
  writeLocal(KEY_LAST_CHECK_MS, null);
}

/**
 * 检查并应用远端模板包（静默容错，任何失败返回 applied=false + reason）。
 *
 * 流程：节流 → 网关/登录态 → GET {api}/phash/latest（Bearer）→ 需下载文件过滤 →
 * 同版本跳过 → 逐文件下载 + sha256/size 校验 → 全部就绪后统一落盘
 * （JSON 直写；`.bin` 以 `.b64` 文本落盘）→ 记版本号。
 */
export async function checkAndApplyRemoteTemplates(): Promise<TemplateUpdateResult> {
  const now = Date.now();
  const last = Number.parseInt(readLocal(KEY_LAST_CHECK_MS) ?? '0', 10) || 0;
  if (now - last < CHECK_INTERVAL_MS) {
    return { applied: false, version: '', reason: '节流窗内（12h）' };
  }
  writeLocal(KEY_LAST_CHECK_MS, String(now));

  try {
    const apiBase = getGatewayApiBase();
    if (!apiBase) return { applied: false, version: '', reason: '网关未配置' };
    const token = getAccessToken();
    if (!token) return { applied: false, version: '', reason: '未登录' };

    const latestRes = await fetchWithAuth(`${apiBase}/phash/latest`, token);
    if (!latestRes.ok) {
      return { applied: false, version: '', reason: `HTTP ${latestRes.status}: /phash/latest` };
    }
    const latest = (await latestRes.json()) as { version?: string; files?: PhashFileMeta[] };
    const version = typeof latest.version === 'string' ? latest.version : '';
    if (!version) return { applied: false, version: '', reason: '响应缺 version' };

    // V42n：白名单改为函数判定（基础四件精确匹配 + 训练闭环产物前缀放行）
    const files = (latest.files ?? []).filter((f) => isAllowedTemplateFile(f.path));
    if (files.length === 0) return { applied: false, version: '', reason: '清单无白名单内文件' };

    // 同版本且清单一致（size 集合相同）→ 无需更新（版本回退会改变清单 → 触发重下）。
    if (readLocal(KEY_APPLIED_VERSION) === version) {
      const appliedManifest = readLocal(KEY_APPLIED_MANIFEST);
      const manifest = JSON.stringify(files.map((f) => [f.path, f.size]));
      if (appliedManifest === manifest) {
        return { applied: false, version, reason: '已是最新版本' };
      }
    }

    const configDir = await invoke<string>('default_assets_config_dir');
    if (!configDir) return { applied: false, version: '', reason: 'assets/config 目录不可用' };

    // 先全部下载到内存并校验（半套模板比旧模板更糟，全部通过才落盘）
    const downloaded: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const meta of files) {
      const res = await fetchWithAuth(`${apiBase}/phash/packages/${encodeURIComponent(version)}/${encodeURIComponent(meta.path)}`, token);
      if (!res.ok) throw new Error(`下载失败: ${meta.path}（HTTP ${res.status}）`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (meta.size >= 0 && bytes.length !== meta.size) {
        throw new Error(`size 不符: ${meta.path}`);
      }
      if (meta.sha256) {
        const actual = await sha256Hex(bytes);
        if (actual.toLowerCase() !== meta.sha256.toLowerCase()) {
          throw new Error(`sha256 不符: ${meta.path}`);
        }
      }
      downloaded.push({ path: meta.path, bytes });
    }

    // 统一落盘：JSON 直写；.bin 以 .b64 文本落盘（String 通道安全），digitTemplates 读取侧同名约定。
    // 区域标定 `regions_*.json` 写 regions_override/（热更优先层，不覆盖内置档）。
    for (const f of downloaded) {
      const isRegionsCalibration = f.path.startsWith('regions_') && f.path.endsWith('.json');
      const fileName = f.path.endsWith('.bin') ? `${f.path}.b64` : f.path;
      const content = f.path.endsWith('.bin') ? base64FromBytes(f.bytes) : new TextDecoder().decode(f.bytes);
      if (isRegionsCalibration) {
        await invoke('save_regions_override', { rootDir: configDir, fileName, content });
      } else {
        await invoke('save_regions', { rootDir: configDir, fileName, content });
      }
    }

    writeLocal(KEY_APPLIED_VERSION, version);
    writeLocal(KEY_APPLIED_MANIFEST, JSON.stringify(files.map((f) => [f.path, f.size])));
    // V42o（2026-09-23）：识别模板已落盘 ⇒ **宿主识别引擎必须重载**，否则新模板（尤其训练闭环
    // 附加索引 `head-templates_template_extra_v*`）要等下次重启才被读取——「热更落盘但引擎仍用旧池」
    // 是静默失效；此处显式重载 + 清前端状态缓存（下一次识别即生效）。
    try {
      await invoke('recognition_engine_reload');
      resetRecognitionEngine();
      diagLog('recognition', `识别模板热更已应用（version=${version}）⇒ 宿主识别引擎已重载`);
    } catch (e) {
      diagLog('recognition', `模板热更后引擎重载失败（下次识别时重探）：${String(e)}`);
    }
    return { applied: true, version };
  } catch (e) {
    return { applied: false, version: '', reason: `热更检查失败（静默）: ${String(e)}` };
  }
}

/**
 * 区域标定加载（regions_override 热更语义，Android RegionConfigLoader.loadFamily 对齐）：
 * 优先 assets/config/regions_override/{同名文件}（直读磁盘不缓存，热更即生效），
 * 回退 assets/config/{文件}；两处都失败抛错由调用方兜底。
 *
 * `fileName` 须为纯文件名（如 `regions_mobile_2_33(2670x1200).json`）。
 */
export async function loadRegionConfigWithOverride(dir: string, fileName: string): Promise<string> {
  try {
    return await invoke<string>('load_region_config', {
      rootDir: dir,
      fileName: `regions_override/${fileName}`,
    });
  } catch {
    return invoke<string>('load_region_config', { rootDir: dir, fileName });
  }
}
