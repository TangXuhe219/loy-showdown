/**
 * 精简 store-ZIP 打包器（2026-10-13 从 assistantSampleContributor.packBatchZip 抽出共享：
 * ADR-109 训练 ROI 贡献器与头像样本贡献器消费同一写入实现，L2-011 单点）。
 *
 * 只支持 store（不压缩）——JPEG/PNG 已压缩，二次压缩无益；文件名全 ASCII。
 * 布局：[本地文件头+数据]*n + [中央目录]*n + EOCD。
 */

/** CRC32（IEEE 802.3，ZIP 标准；查表法）。 */
export function crc32(data: Uint8Array): number {
  const table = crc32Table();
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

let crcTableCache: Int32Array | null = null;
function crc32Table(): Int32Array {
  if (crcTableCache) return crcTableCache;
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  crcTableCache = table;
  return table;
}

/** DOS 时间（本地时区；ZIP 入口时间戳，精度 2s，仅元数据）。 */
function dosDateTime(ms: number): { time: number; date: number } {
  const d = new Date(ms);
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function u16le(arr: Uint8Array, offset: number, v: number): void {
  arr[offset] = v & 0xff;
  arr[offset + 1] = (v >>> 8) & 0xff;
}

function u32le(arr: Uint8Array, offset: number, v: number): void {
  arr[offset] = v & 0xff;
  arr[offset + 1] = (v >>> 8) & 0xff;
  arr[offset + 2] = (v >>> 16) & 0xff;
  arr[offset + 3] = (v >>> 24) & 0xff;
}

/** ZIP 成员（name 全 ASCII；data 为原始字节）。 */
export interface ZipMember {
  name: string;
  data: Uint8Array;
}

/** 按 members 顺序打包 store-ZIP（无压缩；条目写出序=members 序）。 */
export function packStoreZip(members: ZipMember[], nowMs: number): Uint8Array {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(nowMs);

  let localSize = 0;
  for (const m of members) localSize += 30 + m.name.length + m.data.length;
  let centralSize = 0;
  for (const m of members) centralSize += 46 + m.name.length;

  const out = new Uint8Array(localSize + centralSize + 22);
  let offset = 0;
  const central: Array<{ nameLen: number; crc: number; size: number; offset: number }> = [];
  for (const m of members) {
    const crc = crc32(m.data);
    central.push({ nameLen: m.name.length, crc, size: m.data.length, offset });
    u32le(out, offset, 0x04034b50);
    u16le(out, offset + 4, 20); // version needed
    u16le(out, offset + 6, 0); // flags（文件名全 ASCII，无需 UTF-8 位）
    u16le(out, offset + 8, 0); // method = store
    u16le(out, offset + 10, time);
    u16le(out, offset + 12, date);
    u32le(out, offset + 14, crc);
    u32le(out, offset + 18, m.data.length);
    u32le(out, offset + 22, m.data.length);
    u16le(out, offset + 26, m.name.length);
    u16le(out, offset + 28, 0); // extra len
    out.set(encoder.encode(m.name), offset + 30);
    out.set(m.data, offset + 30 + m.name.length);
    offset += 30 + m.name.length + m.data.length;
  }
  const cdStart = offset;
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const c = central[i];
    u32le(out, offset, 0x02014b50);
    u16le(out, offset + 4, 20); // version made by
    u16le(out, offset + 6, 20); // version needed
    u16le(out, offset + 8, 0);
    u16le(out, offset + 10, 0);
    u16le(out, offset + 12, time);
    u16le(out, offset + 14, date);
    u32le(out, offset + 16, c.crc);
    u32le(out, offset + 20, c.size);
    u32le(out, offset + 24, c.size);
    u16le(out, offset + 28, c.nameLen);
    u16le(out, offset + 30, 0);
    u16le(out, offset + 32, 0);
    u16le(out, offset + 34, 0);
    u16le(out, offset + 36, 0);
    u32le(out, offset + 38, 0);
    u32le(out, offset + 42, c.offset);
    out.set(encoder.encode(m.name), offset + 46);
    offset += 46 + c.nameLen;
  }
  const cdSize = offset - cdStart;
  u32le(out, offset, 0x06054b50);
  u16le(out, offset + 4, 0);
  u16le(out, offset + 6, 0);
  u16le(out, offset + 8, members.length);
  u16le(out, offset + 10, members.length);
  u32le(out, offset + 12, cdSize);
  u32le(out, offset + 16, cdStart);
  u16le(out, offset + 20, 0);
  return out;
}
