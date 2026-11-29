/**
 * 批次 ZIP 读取器（零依赖纯函数，可独立单测）
 *
 * 消费场景：识别对照页「服务端拉取」模式——服务端 /api/floating/samples/export/{id} 返回
 * Android 悬浮助手上传的批次 ZIP（batch_schema v2），需要在前端解出
 * `shots/<shot_id>/{screenshot.jpg, labels.json, meta.json, regions_used.json}` 与 `batch_meta.json`。
 *
 * 为什么必须走「中央目录（EOCD + central directory）」而不是顺序读本地文件头：
 * Android 侧用 Java `ZipOutputStream` 打包，其写出的**本地文件头**（local file header）中
 * compressed size / uncompressed size 为 0，并置通用位 bit 3（data descriptor）——真实大小写在
 * 数据块之后、且格式对 STORED（方法 0）与 DEFLATE（方法 8）不同（Java 对 STORED 不写 data
 * descriptor，对 DEFLATE 写）。若只读本地头，会得到 size=0，解不出任何内容。
 * 中央目录（EOCD 指向）里每条记录的压缩大小、偏移是**最终可靠值**，因此本实现：
 *   尾部回扫定位 EOCD → 读中央目录偏移/条目数 → 逐条读中央目录项拿「压缩方法 + 压缩大小 +
 *   本地头偏移 + 文件名」→ 用本地头偏移处的**本地文件名长度/扩展字段长度**算出数据起点 →
 *   取压缩数据 → STORED 原样返回 / DEFLATE 交给 DecompressionStream('deflate-raw') 解压。
 *
 * 约束（按工作包要求，不引入任何 npm 依赖）：
 * - 仅用 WebView2/Chromium/Node 原生 `DecompressionStream('deflate-raw')` 解压；
 * - 不支持 ZIP64（批次不会超过 4GB）：命中 0xFFFFFFFF / 0xFFFF 哨兵即抛明确错误；
 * - 文件名按 UTF-8 解码；解析失败抛含原因的 Error（调用方直接展示）。
 *
 * ✅ 符合 L2-004（可脱离平台单测）、F4/L1-012（消费跨端契约但不改写）
 */

/** 中央目录结束记录（EOCD）签名："PK\x05\x06"。 */
const EOCD_SIG = 0x06054b50;
/** 中央目录项签名："PK\x01\x02"。 */
const CENTRAL_SIG = 0x02014b50;
/** 本地文件头签名："PK\x03\x04"。 */
const LOCAL_SIG = 0x04034b50;
/** ZIP64 32 位哨兵（压缩大小/偏移/条目数溢出占位）。 */
const ZIP64_SENTINEL32 = 0xffffffff;
/** ZIP64 16 位哨兵（中央目录条目数溢出占位）。 */
const ZIP64_SENTINEL16 = 0xffff;
/** EOCD 固定长度（不含可变长注释）。 */
const EOCD_MIN_LEN = 22;
/** 本地文件头固定长度。 */
const LOCAL_HEADER_LEN = 30;
/** 中央目录项固定长度。 */
const CENTRAL_HEADER_LEN = 46;

/** 单个 ZIP 成员（仅文件；目录项已过滤）。 */
export interface ZipEntry {
  /** 成员路径（正斜杠分隔，如 `shots/1725000000_1/screenshot.jpg`）。 */
  name: string;
  /** 成员解压后的原始字节（STORED 为原缓冲区视图，DEFLATE 为新分配缓冲区）。 */
  bytes: Uint8Array;
}

function readU16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

/**
 * 从文件尾部回扫定位 EOCD 签名。
 * EOCD 后最多可跟 65535 字节注释，故回扫窗口 = min(文件长-22, 65535)。
 */
function findEocd(view: DataView, length: number): number {
  if (length < EOCD_MIN_LEN) {
    throw new Error(`ZIP 读取失败：文件仅 ${length} 字节，小于 EOCD 最小长度（22 字节）`);
  }
  const lastPossible = length - EOCD_MIN_LEN;
  const windowStart = Math.max(0, lastPossible - 0xffff);
  for (let i = lastPossible; i >= windowStart; i--) {
    if (readU32(view, i) === EOCD_SIG) return i;
  }
  throw new Error('ZIP 读取失败：未找到 EOCD 中央目录结束记录（文件可能损坏或被截断）');
}

/**
 * DEFLATE raw 解压（无 zlib 头，ZIP 方法 8）。
 * 用 Blob 流转 ReadableStream 再 pipeThrough，天然处理背压（直接 writer.write 大块可能死锁）。
 */
async function inflateRaw(compressed: Uint8Array, name: string): Promise<Uint8Array> {
  const g = globalThis as unknown as { DecompressionStream?: typeof DecompressionStream };
  const Ctor = g.DecompressionStream;
  if (typeof Ctor !== 'function') {
    throw new Error('ZIP 读取失败：当前运行环境不支持 DecompressionStream，无法解压 DEFLATE 成员');
  }
  try {
    const source = new Blob([compressed as unknown as BlobPart]).stream();
    const stream = source.pipeThrough(new Ctor('deflate-raw'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch (e) {
    throw new Error(`ZIP 读取失败：成员 ${name} 的 DEFLATE 解压失败（${e instanceof Error ? e.message : String(e)}）`);
  }
}

/**
 * 读取 ZIP 全部文件成员。
 * @param data 批次 ZIP 字节（服务端 export 接口返回的 arraybuffer）
 * @returns 成员数组（保持中央目录顺序；目录项 `xxx/` 已剔除）
 */
export async function readZipEntries(data: Uint8Array): Promise<ZipEntry[]> {
  if (data.length === 0) throw new Error('ZIP 读取失败：输入字节为空');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const length = data.length;

  const eocd = findEocd(view, length);
  const totalEntries = readU16(view, eocd + 10);
  const centralSize = readU32(view, eocd + 12);
  const centralOffset = readU32(view, eocd + 16);

  if (
    centralOffset === ZIP64_SENTINEL32 ||
    centralSize === ZIP64_SENTINEL32 ||
    totalEntries === ZIP64_SENTINEL16
  ) {
    throw new Error('ZIP 读取失败：检测到 ZIP64 哨兵值，本读取器不支持 ZIP64（批次不应超过 4GB）');
  }
  if (centralOffset + centralSize > length) {
    throw new Error(
      `ZIP 读取失败：中央目录越界（offset=${centralOffset} size=${centralSize} 文件长=${length}）`,
    );
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipEntry[] = [];
  let p = centralOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (p + CENTRAL_HEADER_LEN > length) {
      throw new Error(`ZIP 读取失败：中央目录第 ${i + 1} 项越界（文件被截断）`);
    }
    if (readU32(view, p) !== CENTRAL_SIG) {
      throw new Error(`ZIP 读取失败：中央目录第 ${i + 1} 项签名不匹配（偏移 ${p}）`);
    }
    const method = readU16(view, p + 10);
    const compressedSize = readU32(view, p + 20);
    const uncompressedSize = readU32(view, p + 24);
    const nameLen = readU16(view, p + 28);
    const extraLen = readU16(view, p + 30);
    const commentLen = readU16(view, p + 32);
    const localOffset = readU32(view, p + 42);
    const nameEnd = p + CENTRAL_HEADER_LEN + nameLen;
    if (nameEnd > length) {
      throw new Error(`ZIP 读取失败：中央目录第 ${i + 1} 项文件名越界`);
    }
    const name = decoder.decode(data.subarray(p + CENTRAL_HEADER_LEN, nameEnd));

    if (
      compressedSize === ZIP64_SENTINEL32 ||
      uncompressedSize === ZIP64_SENTINEL32 ||
      localOffset === ZIP64_SENTINEL32
    ) {
      throw new Error(
        `ZIP 读取失败：成员 ${name} 命中 ZIP64 哨兵值，本读取器不支持 ZIP64`,
      );
    }

    // 目录项（以 / 结尾，多为 0 字节 STORED）跳过——只返回文件
    if (name.endsWith('/')) {
      p = nameEnd + extraLen + commentLen;
      continue;
    }

    // 本地头：仅取「本地文件名长度 / 扩展字段长度」以定位数据起点
    // （本地头的 size 字段在 Java ZipOutputStream 产物中为 0，不可用）
    if (localOffset + LOCAL_HEADER_LEN > length) {
      throw new Error(`ZIP 读取失败：成员 ${name} 的本地头越界（offset=${localOffset}）`);
    }
    if (readU32(view, localOffset) !== LOCAL_SIG) {
      throw new Error(`ZIP 读取失败：成员 ${name} 的本地头签名不匹配（offset=${localOffset}）`);
    }
    const localNameLen = readU16(view, localOffset + 26);
    const localExtraLen = readU16(view, localOffset + 28);
    const dataStart = localOffset + LOCAL_HEADER_LEN + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > length) {
      throw new Error(
        `ZIP 读取失败：成员 ${name} 的压缩数据越界（start=${dataStart} end=${dataEnd} 文件长=${length}）`,
      );
    }
    const compressed = data.subarray(dataStart, dataEnd);

    let bytes: Uint8Array;
    if (method === 0) {
      bytes = compressed; // STORED：原样返回（视图，零拷贝）
    } else if (method === 8) {
      bytes = await inflateRaw(compressed, name);
    } else {
      throw new Error(`ZIP 读取失败：成员 ${name} 使用了不支持的压缩方法 ${method}（仅支持 0=STORED / 8=DEFLATE）`);
    }

    entries.push({ name, bytes });
    p = nameEnd + extraLen + commentLen;
  }

  return entries;
}
