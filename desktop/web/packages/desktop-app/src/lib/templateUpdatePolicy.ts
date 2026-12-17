/**
 * 远端识别模板 / 区域标定热更的「本地落盘完整性」纯逻辑（ADR-500）。
 *
 * 背景（2026-12-17 实机）：Windows 换候选包后 `assets/config/regions_override/` 随
 * 构建目录一起丢失，而 WebView2 localStorage 的 `applied_version`/`applied_manifest`
 * 跨构建共享 ⇒ 热更检查判「已是最新版本」跳过下载，1280×768 标定档永久失配。
 *
 * 本模块零依赖、可单测：
 * - manifest 编解码（兼容旧的两元组 `[path, size]` 与新的 `[path, size, sha256]`）；
 * - `manifestMatchesLatest`：版本记录是否仍代表服务端最新包；
 * - `verifyAppliedFiles`：按本地文件实际内容（存在 + size + sha256）复核，缺失/损坏
 *   必须触发重新下载，而不是被版本号蒙骗。
 */
export interface PhashFileMeta {
  path: string;
  sha256: string;
  size: number;
}

export interface AppliedManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

/** 读取本地配置文件的种类：稳定 override 目录 / 旧 exe 旁 override 目录 / 内置配置目录。 */
export type ConfigFileKind = 'stable_override' | 'legacy_override' | 'config';

/** 读取配置文本；不存在/不可读返回 null（不抛错）。 */
export type ConfigTextReader = (kind: ConfigFileKind, fileName: string) => Promise<string | null>;

/** sha256 hex 计算函数（运行时=WebCrypto；单测可注入伪实现）。 */
export type Sha256Fn = (bytes: Uint8Array) => Promise<string>;

export function isRegionsCalibrationPath(path: string): boolean {
  return path.startsWith('regions_') && path.endsWith('.json');
}

/** 磁盘上的消费文件名：`.bin` 以 `.b64` 文本形态落盘（String IPC 通道安全），其余同名。 */
export function storedConfigFileName(path: string): string {
  return path.endsWith('.bin') ? `${path}.b64` : path;
}

/** 记录已应用清单（包含 sha256；旧版本只有 [path, size]，解析侧兼容）。 */
export function buildAppliedManifest(files: readonly PhashFileMeta[]): string {
  return JSON.stringify(files.map((f) => [f.path, f.size, f.sha256]));
}

export function parseAppliedManifest(raw: string | null): AppliedManifestEntry[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const out: AppliedManifestEntry[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length < 2) return null;
      const path = item[0];
      const size = item[1];
      const sha256 = item.length >= 3 ? item[2] : '';
      if (typeof path !== 'string' || typeof size !== 'number' || !Number.isFinite(size)) {
        return null;
      }
      out.push({ path, size, sha256: typeof sha256 === 'string' ? sha256 : '' });
    }
    return out;
  } catch {
    return null;
  }
}

/** 已记录的清单是否与服务端 latest 清单一致（路径集合 + size；双方都有 sha 时也比对 sha）。 */
export function manifestMatchesLatest(
  applied: AppliedManifestEntry[] | null,
  files: readonly PhashFileMeta[],
): boolean {
  if (!applied || applied.length !== files.length) return false;
  const byPath = new Map(applied.map((e) => [e.path, e] as const));
  return files.every((f) => {
    const a = byPath.get(f.path);
    if (!a || a.size !== f.size) return false;
    if (a.sha256 && f.sha256) return a.sha256.toLowerCase() === f.sha256.toLowerCase();
    return true;
  });
}

function decodeStoredContent(path: string, content: string): Uint8Array {
  if (!path.endsWith('.bin')) return new TextEncoder().encode(content);
  const bin = atob(content.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 按本地实际内容复核「已应用」清单。
 *
 * - `regions_*.json`：先读稳定 override 目录，再回退旧 exe 旁 override 目录；
 * - 其他模板：读内置配置目录下的落盘名（`.bin` → `.b64`）；
 * - 任一文件缺失、size 不符或 sha256 不符 ⇒ `ok=false`（调用方必须重新下载）。
 */
export async function verifyAppliedFiles(
  files: ReadonlyArray<{ path: string; size: number; sha256?: string }>,
  readText: ConfigTextReader,
  hash: Sha256Fn,
): Promise<{ ok: boolean; mismatched: string[] }> {
  const mismatched: string[] = [];
  for (const f of files) {
    try {
      let content: string | null;
      if (isRegionsCalibrationPath(f.path)) {
        content = await readText('stable_override', f.path);
        if (content == null) content = await readText('legacy_override', f.path);
      } else {
        content = await readText('config', storedConfigFileName(f.path));
      }
      if (content == null) {
        mismatched.push(f.path);
        continue;
      }
      const bytes = decodeStoredContent(f.path, content);
      if (typeof f.size === 'number' && f.size >= 0 && bytes.length !== f.size) {
        mismatched.push(f.path);
        continue;
      }
      if (f.sha256) {
        const actual = await hash(bytes);
        if (actual.toLowerCase() !== f.sha256.toLowerCase()) mismatched.push(f.path);
      }
    } catch {
      mismatched.push(f.path);
    }
  }
  return { ok: mismatched.length === 0, mismatched };
}
