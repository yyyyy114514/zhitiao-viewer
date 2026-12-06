// Zero-dependency Browser PKZIP Builder (UTF-8 filenames + CRC-32 + native CompressionStream deflate-raw).
// Already-compressed files (.pdf, .jpg, .png, .webp, .gif) use STORE (0ms overhead);
// text assets (.md, .html, .txt, .json) deflate via native browser C++ zlib when available.

export interface ZipInputEntry {
  name: string;
  data: string | Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosTimeDate(d = new Date()): { time: number; date: number } {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const date = ((year & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

function isAlreadyCompressedName(name: string): boolean {
  return /\.(?:pdf|jpe?g|png|webp|gif|zip|mp3|mp4|woff2?)$/i.test(name);
}

async function deflateRawBytes(raw: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    // Write a standalone ArrayBuffer slice so TypeScript 5.8 BufferSource typing stays strictly ArrayBuffer-backed
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const readPromise = new Response(cs.readable).arrayBuffer();
    const writePromise = writer.write(copy).then(() => writer.close());
    const [outBuf] = await Promise.all([readPromise, writePromise]);
    return new Uint8Array(outBuf);
  } catch {
    return null;
  }
}

function sanitizeZipPath(rawName: string, usedNames: Set<string>): string {
  const normalized = String(rawName || 'file.txt')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/') || 'file.txt';
  if (!usedNames.has(normalized)) {
    usedNames.add(normalized);
    return normalized;
  }
  const dotIdx = normalized.lastIndexOf('.');
  const slashIdx = normalized.lastIndexOf('/');
  const hasExt = dotIdx > slashIdx + 1;
  const stem = hasExt ? normalized.slice(0, dotIdx) : normalized;
  const ext = hasExt ? normalized.slice(dotIdx) : '';
  let n = 2;
  let candidate = `${stem}_${n}${ext}`;
  while (usedNames.has(candidate)) {
    n++;
    candidate = `${stem}_${n}${ext}`;
  }
  usedNames.add(candidate);
  return candidate;
}

export async function buildClientZip(entries: ZipInputEntry[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const MAX_ZIP32_ENTRIES = 0xffff;
  const MAX_ZIP32_BYTES = 0xffffffff;
  if (entries.length > MAX_ZIP32_ENTRIES) {
    throw new Error(`打包条目数超过标准 ZIP 上限 (${MAX_ZIP32_ENTRIES})，请分批导出`);
  }

  const { time, date } = dosTimeDate(new Date());
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const usedNames = new Set<string>();
  let offset = 0;

  for (const ent of entries) {
    const cleanName = sanitizeZipPath(ent.name, usedNames);
    const nameBytes = encoder.encode(cleanName);
    const rawBytes = typeof ent.data === 'string' ? encoder.encode(ent.data) : ent.data;
    if (rawBytes.byteLength > MAX_ZIP32_BYTES) {
      throw new Error('单个文件体积超过标准 ZIP 4 GiB 上限');
    }
    const crc = crc32(rawBytes);

    let compMethod = 0; // STORE
    let payload = rawBytes;
    if (!isAlreadyCompressedName(cleanName) && rawBytes.byteLength >= 128) {
      const deflated = await deflateRawBytes(rawBytes);
      if (deflated && deflated.byteLength < rawBytes.byteLength) {
        compMethod = 8; // DEFLATE
        payload = deflated;
      }
    }
    if (payload.byteLength > MAX_ZIP32_BYTES || offset > MAX_ZIP32_BYTES) {
      throw new Error('打包总体积超过标准 ZIP 4 GiB 上限，请分批导出');
    }

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.byteLength);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true); // version needed 2.0
    lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhv.setUint16(8, compMethod, true);
    lhv.setUint16(10, time, true);
    lhv.setUint16(12, date, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, payload.byteLength, true);
    lhv.setUint32(22, rawBytes.byteLength, true);
    lhv.setUint16(26, nameBytes.byteLength, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.byteLength);
    const chv = new DataView(ch.buffer);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true);
    chv.setUint16(10, compMethod, true);
    chv.setUint16(12, time, true);
    chv.setUint16(14, date, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, payload.byteLength, true);
    chv.setUint32(24, rawBytes.byteLength, true);
    chv.setUint16(28, nameBytes.byteLength, true);
    chv.setUint16(30, 0, true);
    chv.setUint16(32, 0, true);
    chv.setUint16(34, 0, true);
    chv.setUint16(36, 0, true);
    chv.setUint32(38, 0, true);
    chv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, payload);
    centralParts.push(ch);
    offset += lh.byteLength + payload.byteLength;
  }

  let cdSize = 0;
  for (const cp of centralParts) cdSize += cp.byteLength;
  if (offset > MAX_ZIP32_BYTES || cdSize > MAX_ZIP32_BYTES) {
    throw new Error('打包总体积超过标准 ZIP 4 GiB 上限，请分批导出');
  }

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const toArrayBufferPart = (p: Uint8Array): ArrayBuffer => {
    if (p.buffer instanceof ArrayBuffer && p.byteOffset === 0 && p.byteLength === p.buffer.byteLength) {
      return p.buffer;
    }
    return p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer;
  };
  const blobParts: BlobPart[] = [];
  for (const p of localParts) blobParts.push(toArrayBufferPart(p));
  for (const p of centralParts) blobParts.push(toArrayBufferPart(p));
  blobParts.push(toArrayBufferPart(eocd));

  return new Blob(blobParts, { type: 'application/zip' });
}
