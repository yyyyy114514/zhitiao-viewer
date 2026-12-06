'use strict';
// Zero-dependency PKZIP builder with UTF-8 filename flag (bit 11 = 0x0800),
// CRC32 checksum, and deflate compression for text / store for pre-compressed media.

const zlib = require('zlib');

// Precompute CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const mins = d.getMinutes();
  const secs = Math.floor(d.getSeconds() / 2);
  return {
    time: (hours << 11) | (mins << 5) | secs,
    date: (year << 9) | (month << 5) | day,
  };
}

function isPreCompressed(name) {
  return /\.(jpg|jpeg|png|webp|gif|mp3|m4a|mp4|zip|gz|pdf)$/i.test(name);
}

function sanitizeZipEntryName(rawName) {
  const parts = String(rawName || 'file')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\\/g, '/')
    .replace(/^[A-Za-z]:+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..');
  return parts.join('/') || 'file';
}

/**
 * Build a ZIP archive Buffer from an array of { name: string, data: Buffer | string }.
 */
function buildZip(entries) {
  if (!Array.isArray(entries)) {
    const err = new Error('invalid_zip_entries');
    err.code = 'ZIP_LIMIT_EXCEEDED';
    throw err;
  }
  if (entries.length > 0xffff) {
    const err = new Error(`zip_too_many_entries:${entries.length}`);
    err.code = 'ZIP_LIMIT_EXCEEDED';
    throw err;
  }
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dt = dosDateTime();

  for (const item of entries) {
    const cleanName = sanitizeZipEntryName(item.name);
    const nameBuf = Buffer.from(cleanName, 'utf8');
    if (nameBuf.length > 0xffff) {
      const err = new Error('zip_filename_too_long');
      err.code = 'ZIP_LIMIT_EXCEEDED';
      throw err;
    }
    const rawBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data || ''), 'utf8');
    if (rawBuf.length > 0xffffffff) {
      const err = new Error('zip_entry_too_large');
      err.code = 'ZIP_LIMIT_EXCEEDED';
      throw err;
    }
    const checksum = crc32(rawBuf);

    let compBuf = rawBuf;
    let method = 0; // Store
    if (rawBuf.length > 64 && !isPreCompressed(cleanName)) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 4 });
      if (deflated.length < rawBuf.length) {
        compBuf = deflated;
        method = 8; // Deflate
      }
    }
    if (offset > 0xffffffff || offset + 30 + nameBuf.length + compBuf.length > 0xffffffff) {
      const err = new Error('zip_size_overflow');
      err.code = 'ZIP_LIMIT_EXCEEDED';
      throw err;
    }

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed 2.0
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dt.time, 10);
    lfh.writeUInt16LE(dt.date, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory Header (46 bytes + filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dt.time, 12);
    cdh.writeUInt16LE(dt.date, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  if (centralBuf.length > 0xffffffff || offset > 0xffffffff) {
    const err = new Error('zip_size_overflow');
    err.code = 'ZIP_LIMIT_EXCEEDED';
    throw err;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function readZipEntries(zipBuf) {
  let eocdPos = -1;
  const minPos = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minPos; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('invalid_zip_eocd');
  const count = zipBuf.readUInt16LE(eocdPos + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
  const out = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) throw new Error('invalid_zip_cdh');
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const lfhOffset = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const lfhNameLen = zipBuf.readUInt16LE(lfhOffset + 26);
    const lfhExtraLen = zipBuf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const rawSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(rawSlice) : Buffer.from(rawSlice);
    out.push({ name, data });
  }
  return out;
}

module.exports = { buildZip, readZipEntries, sanitizeZipEntryName, crc32 };
