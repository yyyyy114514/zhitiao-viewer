'use strict';
// Zhitiao Viewer gateway, persistent SQLite archive, and unified SPA server
// Zero external dependencies (Node >= 22 built-in node:sqlite, crypto, zlib, http/https)

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile, spawn } = require('child_process');
const { URL } = require('url');

const { Vault, DATA_DIR, BOOTSTRAP_FILE, normalizeAdminPath, isSeaRuntime } = require('./lib/vault');
const { ZhitiaoClient, buildAndroidWebViewUA, encodeUserId, decodeUserId, setThrottle, throttleInfo, coalesce, KEEP_ALIVE_AGENT } = require('./lib/zt');
const { NativeClient } = require('./lib/zt-native');
const { createAuth } = require('./lib/auth');
const {
  Store,
  EXPOSURE_PRESETS,
  isFreeShortQuoteObj,
  parseInviteCodesInput,
  splitInviteCodesRaw,
  extractTagsList,
  normalizeAdvancedSpec,
  evaluateAdvancedFilter,
  sortSearchHits,
} = require('./lib/store');
const { sanitizePublicData, sanitizeError, isAllowedMediaUrl, isAllowedAudioUrl, normalizeZhitiaoHttps } = require('./lib/sanitizer');
const { SecurityGuard, getClientIp, isGenuineLocalhost, parseCookies } = require('./lib/security');
const {
  htmlToText,
  stripEssayAnnotations,
  parseQuoteTitle,
  ensureArticleHtml,
  extractImageUrls,
  buildMarkdown,
  buildTxt,
  buildPostMarkdown,
  buildPostTxt,
  buildTopicMarkdown,
  buildTopicTxt,
  buildStandaloneHtml,
} = require('./lib/html2text');
const { buildZip } = require('./lib/zip');
const { CrawlWorker } = require('./lib/crawler');

const IS_SEA = isSeaRuntime();
const SEA_MOD = IS_SEA ? require('node:sea') : null;
const SEA_ASSET_KEYS = IS_SEA && SEA_MOD ? new Set(SEA_MOD.getAssetKeys()) : null;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MEDIA_CACHE_DIR = path.join(DATA_DIR, 'media-cache');
const INLINE_MEDIA_DIR = path.join(DATA_DIR, 'inline-media');
for (const d of [DATA_DIR, MEDIA_CACHE_DIR, INLINE_MEDIA_DIR]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}
// Ensure server never retains legacy temporary download bundles or headless PDF profiles on disk
for (const legacyDir of [path.join(DATA_DIR, 'tmp-zips'), path.join(DATA_DIR, 'pdf-browser-profile')]) {
  try {
    if (fs.existsSync(legacyDir)) fs.rmSync(legacyDir, { recursive: true, force: true });
  } catch {}
}

// ---------- Core Instances ----------
const vault = new Vault();
const vState = vault.get();
const PORT = Number(process.env.PORT || vState.port || 8787);

const client = new ZhitiaoClient({
  token: vState.token,
  encryptUserId: vState.encryptUserId,
  visitorId: vState.visitorId,
  version: vState.version,
  specialVersion: vState.specialVersion,
  base: vState.base,
  deviceProfile: vState.deviceProfile,
});

let initialUid = '';
try { initialUid = vState.encryptUserId ? decodeUserId(vState.encryptUserId) : ''; } catch {}
const dp = vState.deviceProfile || {};
const nativeClient = new NativeClient({
  userid: initialUid,
  token: vState.token,
  noteVersion: vState.version,
  version: vState.specialVersion || dp.specialVersion || '0x26040940',
  manufactures: dp.manufactures || 'Xiaomi-Xiaomi',
  phonetype: dp.phonetype || '23127PN0CC',
  systemVersion: dp.systemVersion || '14',
  channel: dp.channel || 'xiaomi',
  imei: process.env.ZT_IMEI || dp.imei || '',
});

const auth = createAuth({ client, nativeClient, vault });
const store = new Store();
const security = new SecurityGuard({ vault, store });

function ownerUid() {
  return client.userIdPlain || '';
}

function ownerSalt() {
  return vault.get().ownerAnonSalt || 'zt';
}

function sanitizeOut(data) {
  return sanitizePublicData(store.filterBlacklisted(data), ownerUid(), ownerSalt());
}

// ---------- Media Download & Cache (Strict Android App Headers Only) ----------
function optimizeUpstreamMediaUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.toLowerCase() === 'zt-cdn.zuowenzhitiao.com' && !u.search && /\.(png|jpe?g)$/i.test(u.pathname)) {
      return `${u.origin}${u.pathname}?imageView2/2/w/1080/format/webp/q/82`;
    }
  } catch {}
  return rawUrl;
}

function clampInt(val, def, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function fetchUrlBuffer(urlStr, maxBytes = 8 * 1024 * 1024, timeoutMs = 15000, redirectsLeft = 3) {
  const fetchTarget = optimizeUpstreamMediaUrl(urlStr);
  return new Promise((resolve, reject) => {
    const u = new URL(fetchTarget);
    const mod = u.protocol === 'https:' ? https : http;
    const isAudioHost = u.hostname.toLowerCase().includes('music-bscdn');
    const ua = isAudioHost ? 'okhttp/4.12.0' : buildAndroidWebViewUA(vault.get().deviceProfile);
    const req = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: 'GET',
        agent: u.protocol === 'https:' ? KEEP_ALIVE_AGENT : undefined,
        headers: {
          'user-agent': ua,
          accept: isAudioHost ? '*/*' : 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          'accept-encoding': 'gzip, deflate',
          'accept-language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        timeout: timeoutMs,
      },
      (resp) => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
          resp.resume();
          if (redirectsLeft <= 0) return reject(new Error('media_too_many_redirects'));
          let resolvedLoc = '';
          try { resolvedLoc = new URL(resp.headers.location, u).toString(); } catch { return reject(new Error('media_bad_redirect')); }
          if (!isAllowedMediaUrl(resolvedLoc)) return reject(new Error('media_redirect_blocked'));
          return fetchUrlBuffer(resolvedLoc, maxBytes, timeoutMs, redirectsLeft - 1).then(resolve, reject);
        }
        if (resp.statusCode !== 200) {
          resp.resume();
          return reject(new Error('media_http_' + resp.statusCode));
        }
        const chunks = [];
        let size = 0;
        resp.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new Error('media_too_large'));
            return;
          }
          chunks.push(c);
        });
        resp.on('end', () => {
          let buf = Buffer.concat(chunks);
          const enc = String(resp.headers['content-encoding'] || '').toLowerCase().trim();
          try {
            if (enc === 'gzip' || enc === 'x-gzip') buf = zlib.gunzipSync(buf);
            else if (enc === 'deflate') buf = zlib.inflateSync(buf);
            else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
          } catch {}
          resolve({
            buffer: buf,
            contentType: String(resp.headers['content-type'] || 'application/octet-stream'),
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('media_timeout')));
    req.end();
  });
}

// Stateless zero-disk, zero-buffer streaming pass-through for official Zhitiao MP3 audio
function streamAudioPipe(req, res, targetUrl, { redirectsLeft = 2, maxBytes = 90 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(targetUrl);
    } catch {
      if (!res.headersSent) sendJson(req, res, 400, { error: 'bad_audio_url' });
      return resolve();
    }
    const mod = u.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
    const upHeaders = {
      'user-agent': 'okhttp/4.12.0',
      accept: '*/*',
    };
    if (req.headers.range) {
      upHeaders.range = String(req.headers.range);
    }
    const upReq = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        agent: u.protocol === 'https:' ? KEEP_ALIVE_AGENT : undefined,
        headers: upHeaders,
        timeout: 30000,
      },
      (upResp) => {
        if (upResp.statusCode >= 300 && upResp.statusCode < 400 && upResp.headers.location) {
          upResp.resume();
          req.off('close', onClientClose);
          if (redirectsLeft <= 0) {
            if (!res.headersSent) sendJson(req, res, 502, { error: 'audio_too_many_redirects' });
            return finish();
          }
          let nextUrl = '';
          try { nextUrl = new URL(upResp.headers.location, u).toString(); } catch {}
          if (!nextUrl || !isAllowedAudioUrl(nextUrl)) {
            if (!res.headersSent) sendJson(req, res, 403, { error: 'audio_redirect_blocked' });
            return finish();
          }
          return streamAudioPipe(req, res, nextUrl, { redirectsLeft: redirectsLeft - 1, maxBytes }).then(finish);
        }
        if (upResp.statusCode !== 200 && upResp.statusCode !== 206) {
          upResp.resume();
          req.off('close', onClientClose);
          const code = upResp.statusCode === 404 ? 404 : 502;
          if (!res.headersSent) sendJson(req, res, code, { error: 'audio_upstream_' + upResp.statusCode });
          return finish();
        }
        const lenHdr = String(upResp.headers['content-length'] || '').trim();
        const rawLen = /^\d+$/.test(lenHdr) ? Number(lenHdr) : NaN;
        if (Number.isFinite(rawLen) && rawLen > maxBytes) {
          upResp.resume();
          req.off('close', onClientClose);
          if (!res.headersSent) sendJson(req, res, 413, { error: 'audio_too_large' });
          return finish();
        }
        const outHeaders = {
          'content-type': String(upResp.headers['content-type'] || 'audio/mpeg'),
          'cache-control': 'no-store',
          'accept-ranges': String(upResp.headers['accept-ranges'] || 'bytes'),
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        };
        if (Number.isFinite(rawLen) && rawLen >= 0) {
          outHeaders['content-length'] = String(rawLen);
        }
        if (upResp.headers['content-range']) {
          outHeaders['content-range'] = String(upResp.headers['content-range']);
        }
        res.writeHead(upResp.statusCode, outHeaders);
        if (method === 'HEAD') {
          upResp.resume();
          req.off('close', onClientClose);
          res.end();
          return finish();
        }
        let transferred = 0;
        upResp.on('data', (chunk) => {
          transferred += chunk.length;
          if (transferred > maxBytes) {
            upReq.destroy(new Error('audio_too_large'));
            try { res.destroy(); } catch {}
          }
        });
        upResp.on('end', () => {
          req.off('close', onClientClose);
          finish();
        });
        upResp.on('error', () => {
          req.off('close', onClientClose);
          try { res.destroy(); } catch {}
          finish();
        });
        upResp.pipe(res);
      }
    );
    const onClientClose = () => {
      if (!res.writableEnded) {
        try { upReq.destroy(); } catch {}
      }
      finish();
    };
    req.on('close', onClientClose);
    upReq.on('timeout', () => {
      try { upReq.destroy(new Error('audio_timeout')); } catch {}
    });
    upReq.on('error', () => {
      req.off('close', onClientClose);
      if (!res.headersSent) {
        try { sendJson(req, res, 502, { error: 'audio_stream_failed' }); } catch {}
      } else {
        try { res.destroy(); } catch {}
      }
      finish();
    });
    upReq.end();
  });
}

const SAFE_RASTER_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

function detectRasterMimeFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return '';
}

function resolveSafeRasterMime(rawContentType, buf) {
  const sniffed = detectRasterMimeFromBuffer(buf);
  if (sniffed && SAFE_RASTER_IMAGE_MIMES.has(sniffed)) return sniffed;
  let base = String(rawContentType || '').split(';')[0].trim().toLowerCase();
  if (base === 'image/jpg') base = 'image/jpeg';
  if (SAFE_RASTER_IMAGE_MIMES.has(base)) {
    // Reject HTML/SVG payloads masquerading with an image Content-Type
    const head = Buffer.isBuffer(buf) ? buf.subarray(0, 128).toString('utf8').trimStart().toLowerCase() : '';
    if (head.startsWith('<svg') || head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml') || head.startsWith('<script')) {
      return '';
    }
    return base;
  }
  return '';
}

async function writeFileAtomicAsync(targetPath, data) {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.promises.writeFile(tmpPath, data);
    await fs.promises.rename(tmpPath, targetPath);
  } catch (err) {
    try { await fs.promises.unlink(tmpPath); } catch {}
    throw err;
  }
}

const pendingInlineWrites = new Map();

function getLocalCachedMediaSync(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  const mInl = trimmed.match(/^\/api\/v1\/media\/inline\/([a-f0-9]{40})\.(jpg|png|webp|gif)$/i);
  if (mInl) {
    const fname = `${mInl[1]}.${mInl[2].toLowerCase()}`;
    const hot = mediaHotGet(`inl:${fname}`);
    if (hot) return hot;
    const pending = pendingInlineWrites.get(fname);
    if (pending) return { buffer: pending.buffer, contentType: pending.contentType, etag: pending.etag };
    const fpath = path.join(INLINE_MEDIA_DIR, fname);
    if (fs.existsSync(fpath)) {
      try {
        const mime = (INLINE_MIME_MAP[mInl[2].toLowerCase()] && INLINE_MIME_MAP[mInl[2].toLowerCase()].mime) || 'image/jpeg';
        return { buffer: fs.readFileSync(fpath), contentType: mime, etag: `"inl-${mInl[1]}"` };
      } catch {}
    }
    return null;
  }
  const urlStr = normalizeZhitiaoHttps(trimmed);
  if (!isAllowedMediaUrl(urlStr)) return null;
  const hash = crypto.createHash('sha1').update(urlStr).digest('hex');
  const binFile = path.join(MEDIA_CACHE_DIR, hash + '.bin');
  const metaFile = path.join(MEDIA_CACHE_DIR, hash + '.json');
  if (fs.existsSync(binFile) && fs.existsSync(metaFile)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const buf = fs.readFileSync(binFile);
      const safeMime = resolveSafeRasterMime(meta.contentType, buf);
      if (!safeMime) return null;
      return { buffer: buf, contentType: safeMime, etag: `"${hash}"` };
    } catch {}
  }
  return null;
}

function toChinaDateStr(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// Hot in-memory media LRU (avoids disk I/O on repeat Tunnel image hits)
const mediaHotLru = new Map();
const mediaUtimeMark = new Map();
const MEDIA_HOT_MAX = 256;

function mediaHotGet(key) {
  const hit = mediaHotLru.get(key);
  if (!hit) return null;
  mediaHotLru.delete(key);
  mediaHotLru.set(key, hit);
  return hit;
}

function mediaHotSet(key, val) {
  if (!val || !val.buffer || val.buffer.length > 1536 * 1024) return;
  if (mediaHotLru.has(key)) mediaHotLru.delete(key);
  else if (mediaHotLru.size >= MEDIA_HOT_MAX) {
    const oldest = mediaHotLru.keys().next().value;
    if (oldest !== undefined) mediaHotLru.delete(oldest);
  }
  mediaHotLru.set(key, val);
}

const INLINE_MIME_MAP = {
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  jpg: { ext: 'jpg', mime: 'image/jpeg' },
  png: { ext: 'png', mime: 'image/png' },
  webp: { ext: 'webp', mime: 'image/webp' },
  gif: { ext: 'gif', mime: 'image/gif' },
};

// Extract oversized inline data:image/*;base64 blobs out of article HTML into permanent Edge-cacheable files
function extractInlineImagesFromHtml(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  let html = rawHtml
    .replace(/<img\b[^>]*\bclass=["'][^"']*(?:wxJump-by_img|coureJump-by_img)[^"']*["'][^>]*\/?>/gi, '')
    .replace(/<img\b[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*openVipMember[^>]*\/?>/gi, '')
    .replace(/<img\b[^>]*openVipMember[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*\/?>/gi, '');
  if (!html.includes('data:image/')) return html;

  return html.replace(
    /data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\r\n\s]{2048,})/gi,
    (full, subtype, b64Raw) => {
      const info = INLINE_MIME_MAP[String(subtype || '').toLowerCase()];
      if (!info) return full;
      try {
        const cleanB64 = String(b64Raw).replace(/\s+/g, '');
        const buf = Buffer.from(cleanB64, 'base64');
        if (!buf.length) return full;
        const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
        const filename = `${sha1}.${info.ext}`;
        const filePath = path.join(INLINE_MEDIA_DIR, filename);
        const lruKey = `inl:${filename}`;
        const etag = `"inl-${sha1}"`;
        if (!mediaHotLru.has(lruKey)) {
          mediaHotSet(lruKey, { buffer: buf, contentType: info.mime, etag });
        }
        if (!fs.existsSync(filePath) && !pendingInlineWrites.has(filename)) {
          const writePromise = writeFileAtomicAsync(filePath, buf)
            .catch(() => {})
            .finally(() => {
              const cur = pendingInlineWrites.get(filename);
              if (cur && cur.promise === writePromise) pendingInlineWrites.delete(filename);
            });
          pendingInlineWrites.set(filename, { promise: writePromise, buffer: buf, contentType: info.mime, etag });
        }
        return `/api/v1/media/inline/${filename}`;
      } catch {
        return full;
      }
    }
  );
}

async function getCachedMedia(rawUrl, { timeoutMs = 15000 } = {}) {
  const trimmed = String(rawUrl || '').trim();
  const mInl = trimmed.match(/^\/api\/v1\/media\/inline\/([a-f0-9]{40})\.(jpg|png|webp|gif)$/i);
  if (mInl) {
    const fname = `${mInl[1]}.${mInl[2].toLowerCase()}`;
    const lruKey = `inl:${fname}`;
    const hot = mediaHotGet(lruKey);
    if (hot) return hot;
    const pending = pendingInlineWrites.get(fname);
    if (pending) return { buffer: pending.buffer, contentType: pending.contentType, etag: pending.etag };
    const fpath = path.join(INLINE_MEDIA_DIR, fname);
    const buf = await fs.promises.readFile(fpath);
    const mime = (INLINE_MIME_MAP[mInl[2].toLowerCase()] && INLINE_MIME_MAP[mInl[2].toLowerCase()].mime) || 'image/jpeg';
    const item = { buffer: buf, contentType: mime, etag: `"inl-${mInl[1]}"` };
    mediaHotSet(lruKey, item);
    return item;
  }

  const urlStr = normalizeZhitiaoHttps(trimmed);
  if (!isAllowedMediaUrl(urlStr)) {
    const err = new Error('media_host_not_allowed');
    err.code = 403;
    throw err;
  }
  const hash = crypto.createHash('sha1').update(urlStr).digest('hex');
  const hot = mediaHotGet(hash);
  if (hot) return hot;

  const binFile = path.join(MEDIA_CACHE_DIR, hash + '.bin');
  const metaFile = path.join(MEDIA_CACHE_DIR, hash + '.json');
  try {
    const [metaRaw, buf] = await Promise.all([
      fs.promises.readFile(metaFile, 'utf8'),
      fs.promises.readFile(binFile),
    ]);
    const meta = JSON.parse(metaRaw);
    const safeMime = resolveSafeRasterMime(meta.contentType, buf);
    if (!safeMime) {
      const err = new Error('unsupported_media_type');
      err.code = 415;
      throw err;
    }
    const nowMs = Date.now();
    if (nowMs - (mediaUtimeMark.get(hash) || 0) > 3600000) {
      if (mediaUtimeMark.size > 4096) mediaUtimeMark.clear();
      mediaUtimeMark.set(hash, nowMs);
      const now = new Date(nowMs);
      fs.promises.utimes(binFile, now, now).catch(() => {});
    }
    const resObj = { buffer: buf, contentType: safeMime, etag: `"${hash}"` };
    mediaHotSet(hash, resObj);
    return resObj;
  } catch (e) {
    if (e && e.code === 415) throw e;
  }

  return coalesce('media:' + hash, async () => {
    const r = await fetchUrlBuffer(urlStr, 8 * 1024 * 1024, timeoutMs);
    const safeMime = resolveSafeRasterMime(r.contentType, r.buffer);
    if (!safeMime) {
      const err = new Error('unsupported_media_type');
      err.code = 415;
      throw err;
    }
    const resObj = { buffer: r.buffer, contentType: safeMime, etag: `"${hash}"` };
    mediaHotSet(hash, resObj);
    Promise.all([
      writeFileAtomicAsync(binFile, r.buffer),
      writeFileAtomicAsync(metaFile, JSON.stringify({ contentType: safeMime, ts: Date.now() })),
    ]).catch(() => {});
    return resObj;
  });
}

// ---------- Content Resolvers (Archive-first + Offline-safe + Deep Sanitized) ----------
function resolveNumericId(idOrEncoded) {
  const s = String(idOrEncoded || '').trim();
  if (/^\d+$/.test(s)) return { numeric: s, encoded: encodeUserId(s) };
  try {
    const dec = decodeUserId(s);
    if (/^\d+$/.test(dec)) return { numeric: dec, encoded: s };
  } catch {}
  return { numeric: s, encoded: s };
}

function isCacheableFeedPayload(val) {
  if (val === null || val === undefined) return false;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'object') {
    if (Array.isArray(val.list) && val.list.length === 0) return false;
    if (
      val.source === 'calendar' &&
      !val.themeArticle &&
      (!Array.isArray(val.hotArticleList) || val.hotArticleList.length === 0)
    ) {
      return false;
    }
  }
  return true;
}

async function getFeedWithCache(cacheKey, fetcher, { ttlSec, offlineOnly, forceSyncRefresh = false } = {}) {
  const settings = store.getSettings();
  const isOffline = offlineOnly !== undefined ? offlineOnly : Boolean(settings.offlineOnly);
  const ttl = Math.max(Number(ttlSec || settings.cacheTtlSec || 1800), 600);

  // True Stale-While-Revalidate (SWR): serve warm/stale SQLite cache in <2ms and refresh silently in background!
  const hit = store.getFeedCache(cacheKey, true);
  if (hit.hit && isCacheableFeedPayload(hit.data) && (!forceSyncRefresh || isOffline)) {
    if (hit.stale && !isOffline) {
      coalesce('swr:' + cacheKey, async () => {
        const fresh = await fetcher();
        if (!isCacheableFeedPayload(fresh)) return hit.data;
        const clean = sanitizePublicData(fresh, ownerUid(), ownerSalt());
        store.setFeedCache(cacheKey, clean, ttl);
        return clean;
      }).catch(() => {});
    }
    return sanitizeOut(hit.data);
  }

  if (isOffline) {
    const err = new Error('offline_cache_miss');
    err.code = 503;
    throw err;
  }

  try {
    const fresh = await coalesce('feed:' + cacheKey, fetcher);
    const clean = sanitizePublicData(fresh, ownerUid(), ownerSalt());
    if (isCacheableFeedPayload(fresh)) {
      store.setFeedCache(cacheKey, clean, ttl);
    }
    return store.filterBlacklisted(clean);
  } catch (err) {
    if (hit.hit && isCacheableFeedPayload(hit.data)) {
      return sanitizeOut(hit.data);
    }
    throw err;
  }
}

function getLatestDailyScheduleDateStr(dailyObj) {
  if (!dailyObj || !Array.isArray(dailyObj.scheduleList) || !dailyObj.scheduleList.length) return '';
  let latest = '';
  for (const d of dailyObj.scheduleList) {
    const ds = d && d.scheduleDate ? toChinaDateStr(d.scheduleDate) : '';
    if (ds && ds > latest) latest = ds;
  }
  return latest;
}

function computeDailySyncRefresh(wantFresh = false) {
  const todayCn = toChinaDateStr(Date.now());
  const dHit = store.getFeedCache('daily', true);
  const latestDs = dHit.hit ? getLatestDailyScheduleDateStr(dHit.data) : '';
  const ageMs = Date.now() - Number(dHit.updatedAt || 0);
  const isCrossDayOld = Boolean(latestDs && latestDs < todayCn);
  const forceSync = Boolean(
    !dHit.hit ||
      (isCrossDayOld && ageMs > 45_000) ||
      (wantFresh && (dHit.stale || isCrossDayOld || ageMs > 15_000))
  );
  return { todayCn, latestDs, isCrossDayOld, forceSync };
}

function normalizeArticle(raw, encodedId) {
  const structuredHtml = ensureArticleHtml(raw.content || raw.contentHtml || '');
  const contentHtml = extractInlineImagesFromHtml(structuredHtml);
  const text = htmlToText(contentHtml, { markdown: false });
  return {
    id: String(raw.id),
    encodedId: encodedId || encodeUserId(String(raw.id)),
    title: raw.title || '',
    subtitle: raw.subtitle || '',
    author: raw.author || raw.provenanceName || '纸条君',
    date: raw.date || raw.createTime || 0,
    coverPic: raw.coverPic || '',
    categories: {
      primary: raw.articlePrimaryCategory || (raw.categories && raw.categories.primary) || [],
      secondary: raw.articleSecondaryCategory || (raw.categories && raw.categories.secondary) || [],
    },
    grades: raw.grades || '',
    payStatus: raw.payStatus || 0,
    limitFree: Boolean(raw.limitFree),
    isModelEssay: raw.isModelEssay || 0,
    wordCount: text.length,
    contentLength: contentHtml.length,
    contentHtml,
    text,
  };
}

function normalizePost(raw) {
  const html = raw.htmlContent || raw.html || '';
  const text = htmlToText(html, { markdown: false });
  return {
    id: String(raw.id),
    author: raw.showName || raw.author || '匿名用户',
    userId: raw.userId != null ? String(raw.userId) : '',
    avatar: raw.picUrl || raw.avatar || '',
    conception: raw.conception || '',
    content: text,
    html,
    text,
    praiseCount: Number(raw.praiseCount || 0),
    commentCount: Number(raw.commentCount || 0),
    collectCount: Number(raw.collectCount || 0),
    circle: raw.circle ? { id: raw.circle.id, name: raw.circle.name, description: raw.circle.description } : null,
    createTime: raw.createTime || 0,
    images: (raw.imgList || raw.images || []).map((im) =>
      typeof im === 'string'
        ? { picPath: im }
        : { picPath: im.picPath || im.url || '', width: im.width || 0, height: im.height || 0 }
    ),
  };
}

function assertTextNotBlacklisted(parts) {
  const joined = (Array.isArray(parts) ? parts : [parts]).filter(Boolean).join(' ');
  if (joined && store.isTextBlacklisted(joined)) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
}

async function getArticle(idOrEncoded, { forceRefresh = false, offlineOnly } = {}) {
  const { numeric, encoded } = resolveNumericId(idOrEncoded);
  if (store.isIdBlacklisted('article', numeric)) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
  if (!forceRefresh) {
    const cachedDoc = store.getArchiveDoc('article', numeric);
    if (cachedDoc) {
      assertTextNotBlacklisted([cachedDoc.title, cachedDoc.subtitle, cachedDoc.text]);
      if (cachedDoc.contentHtml) {
        let nextHtml = cachedDoc.contentHtml;
        if (nextHtml.includes('data:image/')) {
          nextHtml = extractInlineImagesFromHtml(nextHtml);
        }
        nextHtml = ensureArticleHtml(nextHtml);
        if (nextHtml !== cachedDoc.contentHtml) {
          cachedDoc.contentHtml = nextHtml;
          cachedDoc.contentLength = nextHtml.length;
          const toSave = { ...cachedDoc };
          setImmediate(() => {
            try {
              store.saveArchiveDoc({
                kind: 'article',
                itemId: String(toSave.id),
                title: toSave.title,
                subtitle: toSave.subtitle,
                author: toSave.author,
                coverPic: toSave.coverPic,
                category: [].concat((toSave.categories && toSave.categories.primary) || [], (toSave.categories && toSave.categories.secondary) || []).join('/'),
                grades: String(toSave.grades || ''),
                plainText: toSave.text || '',
                payload: toSave,
                hasAudio: false,
                sourceTs: Number(toSave.date || 0),
              });
            } catch {}
          });
        }
      }
      return sanitizeOut(cachedDoc);
    }
  }
  const settings = store.getSettings();
  if (offlineOnly !== undefined ? offlineOnly : settings.offlineOnly) {
    const err = new Error('offline_cache_miss');
    err.code = 503;
    throw err;
  }
  const doc = await coalesce('art:' + numeric, async () => {
    let raw = null;
    try {
      raw = await auth.callUpstreamH5('/longApi/content/article/content/detail', {
        method: 'GET',
        params: { articleId: encoded },
        refererPath: `/web/longPaper?articleId=${encodeURIComponent(encoded)}`,
        priority: true,
        retries: 1,
      });
    } catch {}
    // Fallback for Zhitiao short notes
    if (!raw || !raw.id) {
      try {
        const sRaw = await auth.callUpstreamH5('/api/content/article/web/short/detail', {
          method: 'GET',
          params: { articleId: encoded },
          refererPath: `/share/short.html?articleId=${encodeURIComponent(encoded)}`,
          priority: true,
          retries: 1,
        });
        if (sRaw && (sRaw.id || sRaw.title || sRaw.content)) {
          const parsedShortTitle = parseQuoteTitle(sRaw.title || '', { forceQuote: true });
          raw = {
            ...sRaw,
            id: sRaw.id || numeric,
            title: String(sRaw.title || ''),
            author: sRaw.author || sRaw.provenanceName || '纸条君',
            content:
              sRaw.content ||
              `<p>${parsedShortTitle.lines.join('<br>')}</p>${sRaw.subtitle ? `<p>${sRaw.subtitle}</p>` : ''}`,
          };
        }
      } catch {}
    }
    if (!raw || !raw.id) {
      const err = new Error('article_not_found');
      err.code = 404;
      throw err;
    }
    const norm = sanitizePublicData(normalizeArticle(raw, encoded), ownerUid(), ownerSalt());
    const archivedAt = Date.now();
    setImmediate(() => {
      try {
        store.saveArchiveDoc({
          kind: 'article',
          itemId: String(norm.id),
          title: norm.title,
          subtitle: norm.subtitle,
          author: norm.author,
          coverPic: norm.coverPic,
          category: [].concat(norm.categories.primary, norm.categories.secondary).join('/'),
          grades: String(norm.grades || ''),
          plainText: norm.text,
          payload: norm,
          hasAudio: false,
          sourceTs: Number(norm.date || 0),
        });
      } catch {}
    });
    return { ...norm, archivedAt };
  });
  assertTextNotBlacklisted([doc.title, doc.subtitle, doc.text]);
  const out = sanitizeOut(doc);
  if (!out) {
    const err = new Error('not_found');
    err.code = 404;
    throw err;
  }
  return out;
}

async function getPost(pid, { forceRefresh = false, offlineOnly } = {}) {
  const cleanId = String(pid || '').trim();
  if (store.isIdBlacklisted('post', cleanId)) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
  if (!forceRefresh) {
    const cachedDoc = store.getArchiveDoc('post', cleanId);
    if (cachedDoc) {
      if (store.isTextBlacklisted([cachedDoc.conception, cachedDoc.text, cachedDoc.circle && cachedDoc.circle.name].filter(Boolean).join(' '))) {
        const err = new Error('blacklisted');
        err.code = 404;
        throw err;
      }
      return sanitizeOut(cachedDoc);
    }
  }
  const settings = store.getSettings();
  if (offlineOnly !== undefined ? offlineOnly : settings.offlineOnly) {
    const err = new Error('offline_cache_miss');
    err.code = 503;
    throw err;
  }
  const doc = await coalesce('post:' + cleanId, async () => {
    const raw = await auth.callUpstreamH5('/api/behavior/paragraph/details', {
      method: 'GET',
      params: { pid: cleanId },
      priority: true,
      retries: 1,
    });
    if (!raw || !raw.id) {
      const err = new Error('post_not_found');
      err.code = 404;
      throw err;
    }
    const norm = sanitizePublicData(normalizePost(raw), ownerUid(), ownerSalt());
    const archivedAt = Date.now();
    setImmediate(() => {
      try {
        store.saveArchiveDoc({
          kind: 'post',
          itemId: String(norm.id),
          title: norm.conception || `${norm.author} · 练笔`,
          subtitle: norm.circle ? norm.circle.name : '',
          author: norm.author,
          coverPic: norm.images[0] ? norm.images[0].picPath : '',
          category: norm.circle ? norm.circle.name : '练笔',
          grades: '',
          plainText: norm.text,
          payload: norm,
          hasAudio: false,
          sourceTs: Number(norm.createTime || 0),
        });
      } catch {}
    });
    return { ...norm, archivedAt };
  });
  if (store.isTextBlacklisted([doc.conception, doc.text, doc.circle && doc.circle.name].filter(Boolean).join(' '))) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
  const out = sanitizeOut(doc);
  if (!out) {
    const err = new Error('not_found');
    err.code = 404;
    throw err;
  }
  return out;
}

async function getTopic(topicId, { forceRefresh = false, offlineOnly } = {}) {
  const cleanId = String(topicId || '').trim();
  if (store.isIdBlacklisted('topic', cleanId)) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
  if (!forceRefresh) {
    const cachedDoc = store.getArchiveDoc('topic', cleanId);
    if (cachedDoc) {
      if (store.isTextBlacklisted([cachedDoc.tags, cachedDoc.topic, cachedDoc.aiAnalysis, cachedDoc.aiExample && cachedDoc.aiExample.example].filter(Boolean).join(' '))) {
        const err = new Error('blacklisted');
        err.code = 404;
        throw err;
      }
      return sanitizeOut(cachedDoc);
    }
  }
  const settings = store.getSettings();
  if (offlineOnly !== undefined ? offlineOnly : settings.offlineOnly) {
    const err = new Error('offline_cache_miss');
    err.code = 503;
    throw err;
  }
  const doc = await coalesce('topic:' + cleanId, async () => {
    const raw = await auth.callUpstreamH5('/api/content/easyTopic/info', {
      method: 'GET',
      params: { id: Number(cleanId) },
      priority: true,
      retries: 1,
    });
    if (!raw || !raw.topic) {
      const err = new Error('topic_not_found');
      err.code = 404;
      throw err;
    }
    const cleanedRaw = {
      ...raw,
      id: String(raw.id || cleanId),
      aiAnalysis: raw.aiAnalysis ? extractInlineImagesFromHtml(raw.aiAnalysis) : raw.aiAnalysis,
      aiExample: raw.aiExample && raw.aiExample.example
        ? { ...raw.aiExample, example: extractInlineImagesFromHtml(raw.aiExample.example) }
        : raw.aiExample,
    };
    const norm = sanitizePublicData(cleanedRaw, ownerUid(), ownerSalt());
    const plain = [norm.topic, htmlToText(norm.aiAnalysis || ''), htmlToText((norm.aiExample && norm.aiExample.example) || '')]
      .filter(Boolean)
      .join('\n');
    const archivedAt = Date.now();
    setImmediate(() => {
      try {
        store.saveArchiveDoc({
          kind: 'topic',
          itemId: String(norm.id),
          title: norm.tags || `作文题 ${norm.id}`,
          subtitle: String(norm.topic || '').slice(0, 120),
          author: '纸条题库',
          coverPic: '',
          category: norm.tags || '作文题',
          grades: String(norm.grades || ''),
          plainText: plain,
          payload: norm,
          hasAudio: false,
          sourceTs: 0,
        });
      } catch {}
    });
    return { ...norm, archivedAt };
  });
  if (store.isTextBlacklisted([doc.tags, doc.topic, doc.aiAnalysis, doc.aiExample && doc.aiExample.example].filter(Boolean).join(' '))) {
    const err = new Error('blacklisted');
    err.code = 404;
    throw err;
  }
  const out = sanitizeOut(doc);
  if (!out) {
    const err = new Error('not_found');
    err.code = 404;
    throw err;
  }
  return out;
}

async function getArticleAudio(idOrEncoded) {
  const { numeric } = resolveNumericId(idOrEncoded);
  if (!/^\d+$/.test(numeric)) return { available: false };
  const settings = store.getSettings();
  const cacheKey = `audio:${numeric}`;
  const hit = store.getFeedCache(cacheKey, false);
  if (hit.hit) return hit.data;
  if (settings.offlineOnly) return { available: false, reason: 'offline_mode' };

  try {
    const data = await coalesce(cacheKey, async () => {
      const { encoded } = resolveNumericId(numeric);
      const raw = await auth.callUpstreamH5('/api/content/article/oss/audio', {
        method: 'GET',
        params: { articleId: Number(numeric) },
        refererPath: `/web/longPaper?articleId=${encodeURIComponent(encoded)}`,
      });
      if (raw && raw.url) {
        const out = {
          available: true,
          articleId: numeric,
          title: raw.realName || '',
          duration: Number(raw.length || 0),
          url: raw.url,
        };
        store.setFeedCache(cacheKey, out, 3300); // Signed COS URL valid 2h -> cache 55m
        return out;
      }
      return { available: false };
    });
    return data;
  } catch {
    return { available: false };
  }
}

// ---------- Background Warmup Crawler ----------
const crawler = new CrawlWorker({
  store,
  resolvers: {
    async resolveJobItems(jobType, targetId) {
      const items = [];
      if (jobType === 'collection') {
        for (const rawId of String(targetId).split(/[,\s]+/).filter(Boolean)) {
          const { numeric } = resolveNumericId(rawId);
          let pageNo = 1;
          let pages = 1;
          while (pageNo <= pages && pageNo <= 20) {
            const data = await auth.callUpstreamH5('/api/content/seminar/getSeminarContentList', {
              method: 'GET',
              params: { seminarId: numeric, pageNo: String(pageNo) },
            });
            pages = Number((data && data.pages) || 1);
            for (const row of (data && data.list) || []) {
              const aid = (row.article && row.article.id) || row.id;
              if (aid) items.push({ kind: 'article', id: String(aid) });
            }
            pageNo++;
          }
        }
      } else if (jobType === 'all_collections') {
        const catId = /^\d+$/.test(String(targetId)) ? String(targetId) : '1';
        const cols = await auth.callUpstreamH5('/api/content/collection/recommendList', {
          method: 'GET',
          params: { pageNum: 1, pageSize: 60, categoryId: catId },
        });
        const list = Array.isArray(cols) ? cols.slice(0, 15) : [];
        for (const c of list) {
          if (!c || !c.id) continue;
          try {
            const data = await auth.callUpstreamH5('/api/content/seminar/getSeminarContentList', {
              method: 'GET',
              params: { seminarId: String(c.id), pageNo: '1' },
            });
            for (const row of (data && data.list) || []) {
              const aid = (row.article && row.article.id) || row.id;
              if (aid) items.push({ kind: 'article', id: String(aid) });
            }
          } catch {}
        }
      } else if (jobType === 'monthly') {
        for (const rawId of String(targetId).split(/[,\s]+/).filter(Boolean)) {
          if (!/^\d+$/.test(rawId)) continue;
          const data = await auth.callUpstreamH5('/api/content/monthly/monthlyInfo', {
            method: 'GET',
            params: { monthlyId: Number(rawId) },
          });
          for (const a of (data && data.contentList) || []) {
            if (a && a.id) items.push({ kind: 'article', id: String(a.id) });
          }
        }
      } else if (jobType === 'all_monthly') {
        const g = /^[123]$/.test(String(targetId)) ? Number(targetId) : 2;
        const raw = await auth.callUpstreamH5('/api/content/monthly/listByGrade', { method: 'GET', params: { grade: g } });
        const flat = [];
        for (const grp of Array.isArray(raw) ? raw : []) {
          for (const m of (grp && grp.monthlyList) || []) if (m && m.id) flat.push(m.id);
        }
        for (const mid of flat.slice(0, 8)) {
          try {
            const info = await auth.callUpstreamH5('/api/content/monthly/monthlyInfo', {
              method: 'GET',
              params: { monthlyId: Number(mid) },
            });
            for (const a of (info && info.contentList) || []) {
              if (a && a.id) items.push({ kind: 'article', id: String(a.id) });
            }
          } catch {}
        }
      } else if (jobType === 'daily_month') {
        const month = /^\d{4}-\d{2}$/.test(String(targetId)) ? String(targetId) : toChinaDateStr(Date.now()).slice(0, 7);
        let endDate = '';
        for (let pNo = 0; pNo < 5; pNo++) {
          const params = endDate ? { month, endDate } : { month };
          const data = await auth.callUpstreamH5('/api/content/learningGuide/list', { method: 'GET', params });
          for (const day of (data && data.dateList) || []) {
            for (const a of day.articleList || []) if (a && a.id) items.push({ kind: 'article', id: String(a.id) });
          }
          if (!data || !data.hasMore || !data.endDate || data.endDate === endDate) break;
          endDate = String(data.endDate);
        }
      } else if (jobType === 'fanwen') {
        const g = /^[12]$/.test(String(targetId)) ? String(targetId) : '2';
        for (let pageNo = 1; pageNo <= 3; pageNo++) {
          const data = await auth.callUpstreamNative('/content/modelSource/compositeQuery', {
            params: { tabId: '-1', filter: '2', pageNo: String(pageNo), grade: g },
          });
          for (const row of (data && data.pageData && data.pageData.list) || []) {
            if (row.article && row.article.id) items.push({ kind: 'article', id: String(row.article.id) });
            if (row.topic && row.topic.id) items.push({ kind: 'topic', id: String(row.topic.id) });
          }
        }
      } else if (jobType === 'daily') {
        const data = await auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} });
        for (const day of (data && data.scheduleList) || []) {
          if (day.themeArticle && day.themeArticle.id) items.push({ kind: 'article', id: String(day.themeArticle.id) });
          for (const h of day.hotArticleList || []) if (h && h.id) items.push({ kind: 'article', id: String(h.id) });
          if (day.sentenceArticle && day.sentenceArticle.id) items.push({ kind: 'article', id: String(day.sentenceArticle.id) });
        }
      } else if (jobType === 'search') {
        const data = await auth.callUpstreamH5('/api/content/article/search', {
          method: 'POST',
          body: { word: String(targetId), type: 2, pageNum: 1, pageSize: 30 },
        });
        for (const row of (data && data.list) || []) {
          const aid = (row.article && row.article.id) || row.id;
          if (aid) items.push({ kind: 'article', id: String(aid) });
        }
      } else if (jobType === 'ids') {
        for (const token of String(targetId).split(/[,\s]+/).filter(Boolean)) {
          const [k, v] = token.includes(':') ? token.split(':') : ['article', token];
          if (/^\d+$/.test(v)) items.push({ kind: ['article', 'post', 'topic'].includes(k) ? k : 'article', id: v });
        }
      }
      // Deduplicate
      const seen = new Set();
      return items.filter((it) => {
        const key = `${it.kind}:${it.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },
    async fetchAndArchiveItem(kind, id) {
      if (kind === 'post') return getPost(id, { offlineOnly: false });
      if (kind === 'topic') return getTopic(id, { offlineOnly: false });
      return getArticle(id, { offlineOnly: false });
    },
  },
});

// ---------- Transient In-Memory Admin Archive Backup Jobs (Zero Disk Storage) ----------
const adminExportJobs = new Map();

function safeName(s) {
  return String(s || 'export').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 72) || 'export';
}

function extFromContentType(ct, urlStr) {
  const c = String(ct || '').toLowerCase();
  if (c.includes('png')) return '.png';
  if (c.includes('webp')) return '.webp';
  if (c.includes('gif')) return '.gif';
  if (c.includes('jpeg') || c.includes('jpg')) return '.jpg';
  const m = String(urlStr || '').match(/\.(png|jpe?g|webp|gif)(\?|\/|$)/i);
  return m ? '.' + m[1].toLowerCase().replace('jpeg', 'jpg') : '.jpg';
}

// ---------- Scheduled Cache Cleanup & Disk Storage Telemetry ----------
const cleanupState = {
  lastCleanupAt: 0,
  lastReason: '',
  lastFreedBytes: 0,
  lastSummary: '',
};

function scanDirStats(dir) {
  let bytes = 0;
  let files = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) {
          bytes += st.size;
          files++;
        }
      } catch {}
    }
  } catch {}
  return { bytes, files };
}

function getStorageStats() {
  const media = scanDirStats(MEDIA_CACHE_DIR);
  const inlineMedia = scanDirStats(INLINE_MEDIA_DIR);
  let tmpZipBytes = 0;
  let tmpZipFiles = 0;
  for (const job of adminExportJobs.values()) {
    if (job && job.zipBuffer) {
      tmpZipBytes += job.zipBuffer.length;
      tmpZipFiles++;
    }
  }
  let dbBytes = 0;
  for (const fname of ['archive.sqlite', 'archive.sqlite-wal', 'archive.sqlite-shm']) {
    const full = path.join(DATA_DIR, fname);
    try {
      if (fs.existsSync(full)) dbBytes += fs.statSync(full).size;
    } catch {}
  }
  const feed = store.feedCacheStats();
  const settings = store.getSettings();
  const totalMediaBytes = media.bytes + inlineMedia.bytes;
  return {
    mediaCacheBytes: totalMediaBytes,
    mediaCacheFiles: Math.ceil(media.files / 2) + inlineMedia.files,
    inlineMediaBytes: inlineMedia.bytes,
    inlineMediaFiles: inlineMedia.files,
    tmpZipBytes,
    tmpZipFiles,
    dbBytes,
    totalCacheBytes: totalMediaBytes,
    feedCacheTotal: feed.total,
    feedCacheExpired: feed.expired,
    autoCleanupEnabled: Boolean(settings.autoCleanupEnabled),
    cleanupIntervalHours: Number(settings.cleanupIntervalHours || 6),
    mediaCacheMaxMb: Number(settings.mediaCacheMaxMb || 300),
    mediaCacheMaxAgeDays: Number(settings.mediaCacheMaxAgeDays || 14),
    tempZipMaxAgeMin: Math.max(1, Number(settings.tempZipMaxAgeMin || 30)),
    lastCleanupAt: cleanupState.lastCleanupAt,
    lastReason: cleanupState.lastReason,
    lastFreedBytes: cleanupState.lastFreedBytes,
    lastSummary: cleanupState.lastSummary,
  };
}

function sweepTempZips(maxAgeMin) {
  const effectiveMin = maxAgeMin !== undefined ? Number(maxAgeMin) : Number((store.getSettings().tempZipMaxAgeMin) || 30);
  const cutoff = Date.now() - Math.max(1, Number.isFinite(effectiveMin) ? effectiveMin : 30) * 60 * 1000;
  let freedBytes = 0;
  let deletedTempZips = 0;
  for (const [id, job] of adminExportJobs) {
    if (job.createdAt < cutoff) {
      if (job.zipBuffer) {
        freedBytes += job.zipBuffer.length;
        job.zipBuffer = null;
        deletedTempZips++;
      }
      adminExportJobs.delete(id);
    }
  }
  return { freedBytes, deletedTempZips };
}

function runCacheCleanup({ purgeAllMedia = false, purgeAllFeed = false, reason = 'scheduled' } = {}) {
  const settings = store.getSettings();
  const now = Date.now();
  let freedBytes = 0;
  let deletedMediaFiles = 0;

  // 1. Sweep expired transient in-memory admin export buffers using configured tempZipMaxAgeMin
  const zipRes = sweepTempZips(settings.tempZipMaxAgeMin || 30);
  freedBytes += zipRes.freedBytes;

  // 2. Sweep media-cache AND inline-media by age & combined total size cap (LRU by mtime)
  const maxAgeMs = Math.max(1, Number(settings.mediaCacheMaxAgeDays || 14)) * 86400 * 1000;
  const maxBytes = Math.max(20, Number(settings.mediaCacheMaxMb || 300)) * 1024 * 1024;
  const entries = new Map(); // key -> { files: string[], size, mtimeMs, valid: boolean }
  try {
    for (const name of fs.readdirSync(MEDIA_CACHE_DIR)) {
      const full = path.join(MEDIA_CACHE_DIR, name);
      if (name.includes('.tmp.')) {
        try {
          const st = fs.statSync(full);
          if (purgeAllMedia || now - st.mtimeMs > 300000) {
            fs.unlinkSync(full);
            freedBytes += st.size;
          }
        } catch {}
        continue;
      }
      const m = name.match(/^([a-f0-9]{40})\.(bin|json)$/);
      if (!m) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      const hash = m[1];
      const ext = m[2];
      const key = `mc:${hash}`;
      let item = entries.get(key);
      if (!item) {
        item = { key, bin: '', meta: '', files: [], size: 0, mtimeMs: st.mtimeMs, valid: false };
        entries.set(key, item);
      }
      if (ext === 'bin') {
        item.bin = full;
        item.mtimeMs = st.mtimeMs;
        item.valid = true;
      } else {
        item.meta = full;
      }
      item.files.push(full);
      item.size += st.size;
    }
  } catch {}

  try {
    for (const name of fs.readdirSync(INLINE_MEDIA_DIR)) {
      const full = path.join(INLINE_MEDIA_DIR, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      if (name.includes('.tmp.')) {
        if (purgeAllMedia || now - st.mtimeMs > 300000) {
          try {
            fs.unlinkSync(full);
            freedBytes += st.size;
          } catch {}
        }
        continue;
      }
      const key = `inl:${name}`;
      entries.set(key, { key, files: [full], size: st.size, mtimeMs: st.mtimeMs, valid: true });
    }
  } catch {}

  const deleteEntry = (item) => {
    for (const f of item.files) {
      if (!f) continue;
      try {
        const s = fs.statSync(f).size;
        fs.unlinkSync(f);
        freedBytes += s;
      } catch {}
    }
    if (item.key.startsWith('inl:')) mediaHotLru.delete(item.key);
    else if (item.key.startsWith('mc:')) mediaHotLru.delete(item.key.slice(3));
    deletedMediaFiles++;
  };

  const survivors = [];
  let survivorBytes = 0;
  for (const item of entries.values()) {
    if (purgeAllMedia || now - item.mtimeMs > maxAgeMs || !item.valid) {
      deleteEntry(item);
    } else {
      survivors.push(item);
      survivorBytes += item.size;
    }
  }

  if (!purgeAllMedia && survivorBytes > maxBytes) {
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const targetBytes = Math.floor(maxBytes * 0.85);
    for (const item of survivors) {
      if (survivorBytes <= targetBytes) break;
      deleteEntry(item);
      survivorBytes -= item.size;
    }
  }

  if (purgeAllMedia) {
    mediaHotLru.clear();
  }

  // 3. Prune expired feed_cache (keeping 7-day SWR grace window unless manual purgeAllFeed), ip_bans & excess audit_logs
  const dbRes = store.pruneMaintenance({
    auditLogMaxRows: settings.auditLogMaxRows || 2000,
    purgeAllFeed,
    skipFeedPrune: Boolean(settings.offlineOnly) && !purgeAllFeed,
  });

  cleanupState.lastCleanupAt = now;
  cleanupState.lastReason = reason;
  cleanupState.lastFreedBytes = freedBytes;
  cleanupState.lastSummary = `媒体 ${deletedMediaFiles} 项 · 临时ZIP ${zipRes.deletedTempZips} 个 · 列表缓存 ${dbRes.prunedFeedRows} 条`;

  return {
    ok: true,
    reason,
    freedBytes,
    deletedMediaFiles,
    deletedTempZips: zipRes.deletedTempZips,
    prunedFeedRows: dbRes.prunedFeedRows,
    prunedAuditRows: dbRes.prunedAuditRows,
    storage: getStorageStats(),
  };
}

// Unified maintenance timer (every 5 min: sweep temp zips + scheduled cache cleanup + 30-min proactive auth keep-alive)
let lastAuthKeepAliveAt = 0;
setInterval(() => {
  try {
    const settings = store.getSettings();
    sweepTempZips(settings.tempZipMaxAgeMin || 30);
    if (settings.autoCleanupEnabled) {
      const intervalMs = Math.max(1, Number(settings.cleanupIntervalHours || 6)) * 3600 * 1000;
      if (!cleanupState.lastCleanupAt || Date.now() - cleanupState.lastCleanupAt >= intervalMs) {
        runCacheCleanup({ reason: 'auto' });
      }
    }
    if (!settings.offlineOnly && (client.token || auth.canAutoRefresh()) && Date.now() - lastAuthKeepAliveAt >= 30 * 60 * 1000) {
      lastAuthKeepAliveAt = Date.now();
      auth.probe({ autoRefresh: true }).catch(() => {});
    }
  } catch {}
}, 5 * 60 * 1000).unref();

setTimeout(() => {
  try {
    const settings = store.getSettings();
    if (settings.autoCleanupEnabled) runCacheCleanup({ reason: 'boot' });
  } catch {}
}, 15000).unref();

async function runAdminArchiveExport(job) {
  job.status = 'running';
  try {
    const docs = store.getAllArchiveDocs({ kind: job.kind || '', q: job.q || '' });
    job.total = docs.length;
    if (!docs.length) throw new Error('empty_archive');

    const zipEntries = [];
    const imageMap = new Map();
    const packedImgs = new Set();
    const jsonlLines = [];
    const htmlEntries = [];
    const fmts = job.formats && job.formats.length ? job.formats : ['md', 'html', 'txt', 'jsonl'];

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      const data = sanitizePublicData(doc.data, ownerUid(), ownerSalt());
      const title =
        doc.kind === 'post'
          ? data.conception || `${data.author || '练笔'}_${doc.id}`
          : doc.kind === 'topic'
          ? `作文题_${data.tags || doc.id}`
          : data.title || doc.title || `文章_${doc.id}`;
      job.currentTitle = title;

      if (job.includeCachedImages) {
        const urls = extractImageUrls(
          data.contentHtml || data.html || data.aiAnalysis || '',
          [data.coverPic, ...(data.images || [])].filter(Boolean)
        );
        for (const u of urls) {
          if (packedImgs.has(u)) continue;
          packedImgs.add(u);
          const cached = getLocalCachedMediaSync(u);
          if (cached) {
            const h = crypto.createHash('sha1').update(u).digest('hex').slice(0, 12);
            const ext = extFromContentType(cached.contentType, u);
            const rel = `images/${h}${ext}`;
            imageMap.set(u, rel);
            zipEntries.push({ name: rel, data: cached.buffer });
          }
        }
      }

      const idxPrefix = String(i + 1).padStart(3, '0');
      const baseName = `${idxPrefix}_${doc.kind}_${safeName(doc.id)}_${safeName(title)}`;
      htmlEntries.push(fmts.includes('html') ? { kind: doc.kind, data, title } : { kind: doc.kind, title });

      if (fmts.includes('md')) {
        const md =
          doc.kind === 'post'
            ? buildPostMarkdown(data, { imageMap })
            : doc.kind === 'topic'
            ? buildTopicMarkdown(data, { imageMap })
            : buildMarkdown(data, data.contentHtml || '', { imageMap });
        zipEntries.push({ name: `markdown/${baseName}.md`, data: md });
      }
      if (fmts.includes('txt')) {
        const txt =
          doc.kind === 'post'
            ? buildPostTxt(data)
            : doc.kind === 'topic'
            ? buildTopicTxt(data)
            : buildTxt(data, data.contentHtml || '');
        zipEntries.push({ name: `txt/${baseName}.txt`, data: txt });
      }
      if (fmts.includes('jsonl')) {
        jsonlLines.push(JSON.stringify({ kind: doc.kind, id: doc.id, title, archivedAt: doc.archivedAt, data }));
      }
      job.done = i + 1;
    }

    const exportDate = toChinaDateStr(Date.now());
    const bundleTitle = `纸条本地归档全库导出_${exportDate}`;
    const HTML_VOLUME_SIZE = 250;
    const htmlVolumes = fmts.includes('html') ? Math.max(1, Math.ceil(htmlEntries.length / HTML_VOLUME_SIZE)) : 0;
    const htmlTruncated = false;

    const readme = [
      `# ${bundleTitle}`,
      '',
      `- 导出时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
      `- 收录总数：${docs.length} 篇`,
      `- 包含格式：${fmts.join(', ')}`,
      `- 离线 HTML 分卷：${htmlVolumes ? `${htmlVolumes} 卷（每卷最多 ${HTML_VOLUME_SIZE} 篇，全量无截断）` : '未启用'}`,
      `- 本地图片内嵌：${packedImgs.size ? `${imageMap.size} 张` : '未启用或暂无缓存'}`,
      '',
      '## 目录清单',
      '',
      ...htmlEntries.map((e, i) => `${i + 1}. [${e.kind}] ${e.title}`),
      '',
    ].join('\n');
    zipEntries.unshift({ name: '00_README_归档总目.md', data: readme });

    if (fmts.includes('html')) {
      for (let v = htmlVolumes - 1; v >= 0; v--) {
        const start = v * HTML_VOLUME_SIZE;
        const subset = htmlEntries.slice(start, start + HTML_VOLUME_SIZE);
        const volName =
          htmlVolumes === 1
            ? '00_全库离线合辑.html'
            : `00_全库离线合辑_第${String(v + 1).padStart(2, '0')}卷.html`;
        const volTitle = htmlVolumes === 1 ? bundleTitle : `${bundleTitle}（第 ${v + 1}/${htmlVolumes} 卷）`;
        zipEntries.unshift({
          name: volName,
          data: buildStandaloneHtml(subset, { title: volTitle, imageMap }),
        });
      }
    }
    if (fmts.includes('jsonl')) {
      zipEntries.push({ name: 'backup/archive_docs.jsonl', data: jsonlLines.join('\n') + '\n' });
      zipEntries.push({
        name: 'backup/manifest.json',
        data: JSON.stringify(
          {
            exportedAt: Date.now(),
            total: docs.length,
            formats: fmts,
            images: imageMap.size,
            htmlVolumes,
            htmlTruncated,
          },
          null,
          2
        ),
      });
    }

    const zipBuf = buildZip(zipEntries);
    const filename = `${bundleTitle}_${docs.length}篇.zip`;
    // Keep transiently in memory only (zero disk storage); auto-released on download or 5m sweep
    job.zipBuffer = zipBuf;
    job.filename = filename;
    job.sizeBytes = zipBuf.length;
    job.status = 'done';
  } catch (e) {
    job.status = 'error';
    job.error = (e && e.message) || 'export_failed';
  }
}

// ---------- HTTP Helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        const err = new Error('payload_too_large');
        err.code = 413;
        req.destroy(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('invalid_json');
        err.code = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function apiCacheHeaders(settings, pubMaxAge = 120, edgeMaxAge = 300) {
  if (settings && settings.gateMode === 'open') {
    return { 'cache-control': `public, max-age=${pubMaxAge}, s-maxage=${edgeMaxAge}, stale-while-revalidate=300` };
  }
  return { 'cache-control': 'private, no-cache' };
}

function sendJson(req, res, code, obj, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(obj), 'utf8');
  return sendCompressed(req, res, code, raw, 'application/json; charset=utf-8', extraHeaders);
}

function isPublicCorsRoute(req) {
  const rawPath = String((req && req.url) || '').split('?')[0];
  if (!rawPath.startsWith('/api/v1/')) return false;
  if (rawPath.startsWith('/api/v1/self/') || rawPath.startsWith('/api/v1/gate/') || rawPath.startsWith('/api/v1/invite/')) return false;
  return true;
}

// ---------- Per-Invite Metered Browsing Helpers (Authoritative Server-Side Enforcement) ----------
const knownSentenceIds = new Set();
const knownQuoteCandidateIds = new Set();

function rememberBoundedId(set, rawId, maxSize = 2000) {
  if (rawId === undefined || rawId === null || rawId === '') return;
  const id = resolveNumericId(String(rawId)).numeric;
  if (!id || set.has(id)) return;
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(id);
}

function hydrateDailySentenceIdsFromCache() {
  try {
    const dHit = store.getFeedCache('daily', true);
    if (dHit && dHit.hit && dHit.data) {
      if (dHit.data.sentenceArticle && dHit.data.sentenceArticle.id) {
        rememberBoundedId(knownSentenceIds, dHit.data.sentenceArticle.id);
      }
      if (Array.isArray(dHit.data.scheduleList)) {
        for (const day of dHit.data.scheduleList) {
          if (day && day.sentenceArticle && day.sentenceArticle.id) {
            rememberBoundedId(knownSentenceIds, day.sentenceArticle.id);
          }
        }
      }
    }
    const exHit = store.getFeedCache('daily:extracts', true);
    if (exHit && exHit.hit && Array.isArray(exHit.data)) {
      for (const ex of exHit.data) {
        const inner = ex && typeof ex.content === 'object' && ex.content !== null ? ex.content : ex;
        if (!inner) continue;
        const targetId = inner.targetId || (ex && ex.articleId);
        if (targetId && Number(inner.targetType) === 3 && !inner.coverPic) {
          rememberBoundedId(knownSentenceIds, targetId);
        }
      }
    }
  } catch {}
}

function canonicalizeContentTarget(kind, rawId) {
  const k = String(kind || '').trim().toLowerCase();
  if (k !== 'article' && k !== 'post' && k !== 'topic' && k !== 'flashcard') return null;
  const raw = String(rawId || '').trim();
  if (!raw) return null;
  const id = k === 'post' ? raw : k === 'flashcard' ? (/^\d+$/.test(raw) ? raw : '') : resolveNumericId(raw).numeric;
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(id)) return null;
  return { kind: k, id, docKey: `${k}:${id}` };
}

function extractVisitorTokenFromReq(req) {
  const hdr = req.headers['x-visitor-token'] || '';
  if (typeof hdr === 'string') {
    if (hdr.toLowerCase().startsWith('bearer ')) return hdr.slice(7).trim();
    if (hdr.trim()) return hdr.trim();
  }
  const cookies = parseCookies(req);
  return cookies.zt_visitor_token || '';
}

function extractVisitorInviteCodesFromReq(req) {
  const token = extractVisitorTokenFromReq(req);
  if (!token) return [];
  const payload = vault.verifyToken(token, 'visitor');
  if (!payload || payload.gm !== 'invite') return [];
  const raw = Array.isArray(payload.ics) && payload.ics.length ? payload.ics : payload.ic ? [payload.ic] : [];
  return parseInviteCodesInput(raw, 20);
}

function buildVisitorInviteSession(rawCodes) {
  const inviteQuota = store.getInvitePoolStatus(rawCodes, { includeUnlockedKeys: true });
  if (!inviteQuota || !inviteQuota.active) return null;
  const ttlSec = inviteQuota.expiresAt > 0
    ? Math.max(60, Math.ceil((inviteQuota.expiresAt - Date.now()) / 1000))
    : 86400 * 30;
  const token = vault.signToken({ gm: 'invite', ic: inviteQuota.code, ics: inviteQuota.codes }, 'visitor', ttlSec);
  return {
    token,
    ttlSec,
    expiresAt: inviteQuota.expiresAt || 0,
    inviteQuota,
    cookieHeader: `zt_visitor_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttlSec}`,
  };
}

function getMeteredVisitorContext(gate, settings) {
  const activeInvites = Array.isArray(gate && gate.activeInvites)
    ? gate.activeInvites
    : gate && gate.invite
    ? [gate.invite]
    : [];
  const codes = Array.isArray(gate && gate.codes) && gate.codes.length
    ? gate.codes
    : activeInvites.map((x) => x.code);
  const isMetered = Boolean(
    settings &&
      settings.gateMode === 'invite' &&
      gate &&
      gate.ok &&
      gate.mode === 'invite' &&
      activeInvites.length > 0 &&
      activeInvites.every((inv) => Number(inv.metered_enabled || 0) === 1)
  );
  return {
    metered: isMetered,
    code: (activeInvites[0] && activeInvites[0].code) || '',
    codes,
    activeInvites,
    invite: activeInvites[0] || null,
    unlockedSet: isMetered ? store.getInvitePoolUnlockedSet(codes) : null,
  };
}

function buildVisitorInviteQuota(gate, settings, { includeUnlockedKeys = true } = {}) {
  if (!settings || settings.gateMode !== 'invite') return null;
  if (!gate || !gate.ok || gate.mode !== 'invite') return null;
  const codes = Array.isArray(gate.codes) && gate.codes.length
    ? gate.codes
    : gate.invite && gate.invite.code
    ? [gate.invite.code]
    : [];
  if (!codes.length) return null;
  return store.getInvitePoolStatus(codes, { includeUnlockedKeys });
}

function visitorCacheHeaders(settings, mCtx, pubMaxAge = 120, edgeMaxAge = 300) {
  if (mCtx && mCtx.metered) return { 'cache-control': 'private, no-store' };
  return apiCacheHeaders(settings, pubMaxAge, edgeMaxAge);
}

function signAudioAccess(articleId, targetUrl) {
  const secret = String(vault.get().visitorGateSecret || 'zt-audio');
  return crypto
    .createHmac('sha256', secret)
    .update(`aud|${articleId}|${normalizeZhitiaoHttps(targetUrl)}`)
    .digest('hex')
    .slice(0, 28);
}

function verifyAudioAccess(articleId, targetUrl, sig) {
  if (!articleId || !targetUrl || !sig) return false;
  const expected = signAudioAccess(articleId, targetUrl);
  return timingSafeStrEqual(expected, String(sig));
}

function truncPreview(str, maxLen = 48) {
  const clean = String(str || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? clean.slice(0, maxLen) + '…' : clean;
}

// Non-mutating recursive feed/list scrubber for metered invite visitors:
// strips full body HTML/text/AI-analysis/images from unpurchased non-quote items
// while leaving cached feed objects untouched for unmetered users & admins.
function scrubFeedForMeteredVisitor(data, unlockedSet, depth = 0, parentKey = '') {
  if (data === null || data === undefined || !(unlockedSet instanceof Set)) return data;
  if (typeof data !== 'object') return data;
  if (depth > 14) return Array.isArray(data) ? [] : null;
  if (parentKey === 'extracts') return data;

  if (Array.isArray(data)) {
    return data.map((item) => scrubFeedForMeteredVisitor(item, unlockedSet, depth + 1, parentKey));
  }

  // Daily short-quote extract item ({ targetId, targetType, content: short sentence })
  if (data.targetId !== undefined && data.targetType !== undefined && typeof data.content === 'string') {
    return { ...data };
  }

  // Archive hit ({ doc_key, kind, item_id, ... }) or Advanced Search hit ({ uid, kind, id, ... })
  if ((data.doc_key && data.kind && data.item_id) || (data.uid && data.kind && data.id)) {
    const rawId = data.item_id || data.id;
    const canon = canonicalizeContentTarget(data.kind, rawId);
    const unlocked = Boolean(canon && unlockedSet.has(canon.docKey));
    const freeQuote = Boolean(
      data.kind === 'article' && (data.isQuote || data._freeQuote || isFreeShortQuoteObj(data))
    );
    if (freeQuote && canon) {
      rememberBoundedId(knownQuoteCandidateIds, canon.id);
    }
    if (unlocked || freeQuote) {
      return { ...data, _unlocked: unlocked, _freeQuote: freeQuote, _locked: false };
    }
    return {
      ...data,
      snippet: truncPreview(data.snippet || '', 48),
      _unlocked: false,
      _freeQuote: false,
      _locked: true,
    };
  }

  // Exam Topic item
  if (data.id !== undefined && (typeof data.topic === 'string' || data.aiAnalysis !== undefined)) {
    const canon = canonicalizeContentTarget('topic', data.id);
    const unlocked = Boolean(canon && unlockedSet.has(canon.docKey));
    if (unlocked) return { ...data, _unlocked: true, _locked: false };
    const out = { ...data };
    delete out.aiAnalysis;
    delete out.aiExample;
    delete out.linkArticles;
    if (typeof out.topic === 'string') out.topic = truncPreview(out.topic, 140);
    if (typeof out.snippet === 'string') out.snippet = truncPreview(out.snippet, 48);
    out._unlocked = false;
    out._locked = true;
    return out;
  }

  // Community Post / Paragraph item
  if (
    (data.id !== undefined || data.paragraphId !== undefined) &&
    (data.conception !== undefined ||
      data.htmlContent !== undefined ||
      data.paragraphId !== undefined ||
      (data.circle && typeof data.circle === 'object'))
  ) {
    const pid = String(data.id ?? data.paragraphId ?? '').trim();
    const canon = canonicalizeContentTarget('post', pid);
    const unlocked = Boolean(canon && unlockedSet.has(canon.docKey));
    if (unlocked) return { ...data, _unlocked: true, _locked: false };
    const rawBody = String(data.content || data.htmlContent || data.html || data.text || '');
    const plainLen = rawBody.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
    const out = { ...data };
    delete out.htmlContent;
    delete out.html;
    delete out.text;
    delete out.plain_text;
    delete out.imgList;
    delete out.images;
    if (!out.wordCount && plainLen > 0) out.wordCount = plainLen;
    if (out.content !== undefined) out.content = truncPreview(rawBody, 48);
    if (out.snippet !== undefined) out.snippet = truncPreview(out.snippet || rawBody, 48);
    out._unlocked = false;
    out._locked = true;
    return out;
  }

  // Article item (exclude collections/monthly/flashcards/plans which use `name` or `flashCardSubjectList`)
  if (
    data.id !== undefined &&
    data.title !== undefined &&
    data.name === undefined &&
    !data.flashCardSubjectList &&
    !data.monthlyList &&
    !data.scheduleList &&
    !data.dateList
  ) {
    if (parentKey === 'sentenceArticle') {
      rememberBoundedId(knownSentenceIds, data.id);
      return { ...data, _freeQuote: true, _locked: false };
    }
    const canon = canonicalizeContentTarget('article', data.id);
    const unlocked = Boolean(canon && unlockedSet.has(canon.docKey));
    const freeQuote = Boolean(
      (canon && knownSentenceIds.has(canon.id)) || isFreeShortQuoteObj(data)
    );
    if (freeQuote && canon) {
      rememberBoundedId(knownQuoteCandidateIds, canon.id);
    }
    if (unlocked || freeQuote) {
      return { ...data, _unlocked: unlocked, _freeQuote: freeQuote, _locked: false };
    }
    const rawBody = String(data.content || data.contentHtml || data.text || data.plain_text || '');
    const plainLen = rawBody.replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
    const out = { ...data };
    delete out.content;
    delete out.contentHtml;
    delete out.text;
    delete out.plain_text;
    if (!out.wordCount && plainLen > 0) out.wordCount = plainLen;
    if (typeof out.briefIntroduction === 'string') out.briefIntroduction = truncPreview(out.briefIntroduction, 90);
    if (typeof out.snippet === 'string') out.snippet = truncPreview(out.snippet, 48);
    out._unlocked = false;
    out._freeQuote = false;
    out._locked = true;
    return out;
  }

  // Container / wrapper object: recursively clone and scrub children
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === 'sentenceArticle' && v && typeof v === 'object') {
      if (v.id !== undefined) rememberBoundedId(knownSentenceIds, v.id);
      out[k] = { ...v, _freeQuote: true, _locked: false };
    } else if (k === 'extracts') {
      out[k] = v;
    } else if (v && typeof v === 'object') {
      out[k] = scrubFeedForMeteredVisitor(v, unlockedSet, depth + 1, k);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sendCompressed(req, res, code, buf, contentType, extraHeaders = {}) {
  const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || ''), 'utf8');
  const headers = {
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    ...extraHeaders,
  };
  if (contentType) headers['content-type'] = contentType;
  if (isPublicCorsRoute(req)) {
    headers['access-control-allow-origin'] = '*';
    headers['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    headers['access-control-allow-headers'] = 'Content-Type, X-Visitor-Token';
  }

  // RFC 9110: 204 / 304 responses MUST NOT include a Content-Length header or message body
  if (code === 204 || code === 304) {
    delete headers['content-type'];
    delete headers['content-length'];
    res.writeHead(code, headers);
    return res.end();
  }

  // Fast ETag / 304 validation to cut Cloudflare Tunnel egress on repeat reads
  const cc = String(headers['cache-control'] || '').toLowerCase();
  if (code === 200 && (req.method === 'GET' || req.method === 'HEAD') && !cc.includes('no-store') && payload.length > 0) {
    const etag = headers.etag || `W/"${payload.length.toString(16)}-${crypto.createHash('sha1').update(payload).digest('hex').slice(0, 12)}"`;
    headers.etag = etag;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, {
        etag,
        'cache-control': headers['cache-control'] || 'private, no-cache',
        vary: 'Accept-Encoding',
        'referrer-policy': 'no-referrer',
      });
      return res.end();
    }
  }

  const ae = String(req.headers['accept-encoding'] || '');
  const compressible = /json|text|javascript|css|svg|xml/.test(contentType) && payload.length > 1024;
  let out = payload;
  if (compressible && ae.includes('br')) {
    out = zlib.brotliCompressSync(payload, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
    headers['content-encoding'] = 'br';
    headers.vary = 'Accept-Encoding';
  } else if (compressible && ae.includes('gzip')) {
    out = zlib.gzipSync(payload, { level: 6 });
    headers['content-encoding'] = 'gzip';
    headers.vary = 'Accept-Encoding';
  }
  headers['content-length'] = out.length;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end();
  res.end(out);
}

function safeInlineJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

const staticMemCache = new Map();
let cachedIndexHtml = { mtimeMs: 0, text: '' };

function readIndexHtmlTemplate() {
  if (IS_SEA && SEA_MOD && SEA_ASSET_KEYS && SEA_ASSET_KEYS.has('public/index.html')) {
    if (cachedIndexHtml.text) return cachedIndexHtml.text;
    try {
      const text = Buffer.from(SEA_MOD.getRawAsset('public/index.html')).toString('utf8');
      cachedIndexHtml = { mtimeMs: 1, text };
      return text;
    } catch {
      return '';
    }
  }
  const indexFile = path.join(PUBLIC_DIR, 'index.html');
  try {
    const st = fs.statSync(indexFile);
    if (cachedIndexHtml.text && cachedIndexHtml.mtimeMs === st.mtimeMs) return cachedIndexHtml.text;
    const text = fs.readFileSync(indexFile, 'utf8');
    cachedIndexHtml = { mtimeMs: st.mtimeMs, text };
    return text;
  } catch {
    return '';
  }
}

function serveSpaHtml(req, res, { adminBase = '', adminAuthed = false, extraHeaders = {} } = {}) {
  let html = readIndexHtmlTemplate();
  if (!html) {
    return sendCompressed(
      req,
      res,
      200,
      '<!doctype html><meta charset="utf-8"><title>纸条文库</title><body style="font-family:sans-serif;padding:40px"><h2>前端尚未构建</h2><p>请在 <code>web/</code> 目录运行 <code>npm run build</code>。</p></body>',
      'text/html; charset=utf-8',
      { 'cache-control': 'no-store', ...extraHeaders }
    );
  }
  if (adminBase) {
    let script = `<script>window.__ZT_ADMIN_BASE__=${safeInlineJson(adminBase)};`;
    if (adminAuthed) {
      script += 'window.__ZT_ADMIN_AUTOLOGIN__=true;';
    }
    script += 'try{if(window.history&&window.history.replaceState){var u=new URL(window.location.href);if(u.searchParams.has("ticket")||u.searchParams.has("pwd")){u.searchParams.delete("ticket");u.searchParams.delete("pwd");window.history.replaceState(null,"",u.pathname+u.search+u.hash);}}}catch(e){}';
    script += '</script>';
    html = html.replace('</head>', script + '</head>');
  } else {
    // Zero-RTT bootstrap & cached Home hydration directly in index.html over CF Tunnel!
    const settings = store.getSettings();
    const gateCheck = security.verifyVisitorRequest(req, settings);
    const mCtx = getMeteredVisitorContext(gateCheck, settings);
    const inviteQuota = buildVisitorInviteQuota(gateCheck, settings, { includeUnlockedKeys: true });
    const accountConfigured = Boolean(client.token || auth.canAutoRefresh() || settings.offlineOnly);
    const bootObj = {
      gateMode: settings.gateMode,
      unlocked: gateCheck.ok,
      defaultGrade: settings.defaultGrade,
      offlineOnly: Boolean(settings.offlineOnly),
      mediaProxyDefault: Boolean(settings.mediaProxyDefault),
      siteTitle: settings.siteTitle,
      siteSubtitle: settings.siteSubtitle,
      exposure: settings.exposure,
      accountConfigured,
      inviteQuota,
      ...(isGenuineLocalhost(req) ? { localAdminEntry: vault.get().adminPath } : {}),
    };
    let inject = `<script>window.__ZT_BOOTSTRAP__=${safeInlineJson(bootObj)};`;
    if (gateCheck.ok && accountConfigured && settings.exposure && settings.exposure.home_daily) {
      const todayCn = toChinaDateStr(Date.now());
      const dHit = store.getFeedCache('daily', true);
      const latestDailyDs = dHit.hit && dHit.data ? getLatestDailyScheduleDateStr(dHit.data) : '';
      if (dHit.hit && dHit.data && !dHit.stale && (!latestDailyDs || latestDailyDs >= todayCn)) {
        const exHit = store.getFeedCache('daily:extracts', true);
        const hHit = store.getFeedCache('daily:hot:1:12', true);
        const rawHomeInit = {
          daily: sanitizeOut(dHit.data),
          extracts: exHit.hit && Array.isArray(exHit.data) ? sanitizeOut(exHit.data) : [],
          hot: hHit.hit && hHit.data ? sanitizeOut(hHit.data) : { hasMore: true, list: [] },
        };
        const homeInit = mCtx.metered
          ? {
              daily: scrubFeedForMeteredVisitor(rawHomeInit.daily, mCtx.unlockedSet),
              extracts: rawHomeInit.extracts,
              hot: scrubFeedForMeteredVisitor(rawHomeInit.hot, mCtx.unlockedSet),
            }
          : rawHomeInit;
        inject += `window.__ZT_HOME_INIT__=${safeInlineJson(homeInit)};`;
      }
    }
    inject += '</script>';
    html = html.replace('</head>', inject + '</head>');
  }
  return sendCompressed(req, res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', ...extraHeaders });
}

function serveStaticFile(req, res, relPath) {
  let isHashedAsset = false;
  let cached = null;
  if (IS_SEA && SEA_MOD && SEA_ASSET_KEYS) {
    const normPosix = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normPosix || normPosix.includes('..') || normPosix.includes('\0')) return false;
    const assetKey = 'public/' + normPosix;
    isHashedAsset = normPosix.startsWith('assets/');
    cached = staticMemCache.get(assetKey) || null;
    if (!cached) {
      if (!SEA_ASSET_KEYS.has(assetKey)) return false;
      const ext = path.extname(normPosix).toLowerCase();
      const raw = Buffer.from(SEA_MOD.getRawAsset(assetKey));
      const mime = MIME[ext] || 'application/octet-stream';
      const etag = `W/"${raw.length.toString(16)}-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12)}"`;
      const compressible = /json|text|javascript|css|svg|xml/.test(mime) && raw.length > 1024;
      const br = compressible ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : null;
      const gz = compressible ? zlib.gzipSync(raw, { level: 6 }) : null;
      cached = { raw, br, gz, etag, mime };
      if (staticMemCache.size >= 128) staticMemCache.clear();
      staticMemCache.set(assetKey, cached);
    }
  } else {
    const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC_DIR, safeRel);
    if (!full.startsWith(PUBLIC_DIR)) return false;
    isHashedAsset = safeRel.startsWith('assets' + path.sep) || safeRel.startsWith('assets/');
    cached = isHashedAsset ? staticMemCache.get(full) : null;
    if (!cached) {
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
      const ext = path.extname(full).toLowerCase();
      const raw = fs.readFileSync(full);
      const mime = MIME[ext] || 'application/octet-stream';
      const etag = `W/"${raw.length.toString(16)}-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12)}"`;
      const compressible = /json|text|javascript|css|svg|xml/.test(mime) && raw.length > 1024;
      const br = compressible ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : null;
      const gz = compressible ? zlib.gzipSync(raw, { level: 6 }) : null;
      cached = { raw, br, gz, etag, mime };
      if (isHashedAsset) {
        if (staticMemCache.size >= 64) staticMemCache.clear();
        staticMemCache.set(full, cached);
      }
    }
  }
  const cacheControl = isHashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
  if (req.headers['if-none-match'] === cached.etag) {
    res.writeHead(304, {
      etag: cached.etag,
      'cache-control': cacheControl,
      vary: 'Accept-Encoding',
      'referrer-policy': 'no-referrer',
    });
    res.end();
    return true;
  }
  const ae = String(req.headers['accept-encoding'] || '');
  let body = cached.raw;
  const headers = {
    'content-type': cached.mime,
    'cache-control': cacheControl,
    etag: cached.etag,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  };
  if (cached.br && ae.includes('br')) {
    body = cached.br;
    headers['content-encoding'] = 'br';
    headers.vary = 'Accept-Encoding';
  } else if (cached.gz && ae.includes('gzip')) {
    body = cached.gz;
    headers['content-encoding'] = 'gzip';
    headers.vary = 'Accept-Encoding';
  }
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  if (req.method !== 'HEAD') res.end(body);
  else res.end();
  return true;
}

// Legacy bare API routes that MUST return stealth 404 (prevent server fingerprinting)
const STEALTH_LEGACY_RE = /^\/(health|me|p|throttle|capabilities|auth(\/.*)?|index(\/.*)?|ai(\/.*)?|temp(\/.*)?|search3?|posts\/search|fanwen(\/.*)?|daily(\/.*)?|discover|collections(\/.*)?|monthly(\/.*)?|flashcard(\/.*)?|plans|learning-guide)(\/?)$/i;

function timingSafeStrEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------- Main HTTP Handler ----------
const server = http.createServer(async (req, res) => {
  let u;
  try {
    u = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(req, res, 400, { error: 'bad_request', message: '请求地址或 Host 头无效' });
  }
  const p = u.pathname.replace(/\/+$/, '') || '/';
  const q = u.searchParams;
  const ip = getClientIp(req);

  try {
    if (req.method === 'OPTIONS') {
      return sendCompressed(req, res, 204, '', '', {});
    }

    // Check IP ban first (exempt admin/local endpoints ONLY for genuine localhost connections)
    if (store.isIpBanned(ip) && !(isGenuineLocalhost(req) && (p.startsWith('/api/admin') || p.startsWith('/api/local/')))) {
      return sendJson(req, res, 403, { error: 'ip_banned', message: '访问受限' });
    }

    const resolveInviteDurationMs = (input = {}) => {
      if (input.durationMs !== undefined && input.durationMs !== '' && input.durationMs !== null) {
        const ms = Number(input.durationMs);
        if (Number.isFinite(ms) && ms >= 0) return Math.round(ms);
      }
      const hoursRaw =
        input.expiresInHours !== undefined
          ? input.expiresInHours
          : input.hours !== undefined
          ? input.hours
          : input.durationHours;
      if (hoursRaw !== undefined && hoursRaw !== '' && hoursRaw !== null) {
        const h = Number(hoursRaw);
        if (Number.isFinite(h) && h > 0) return Math.round(h * 3600 * 1000);
        if (Number.isFinite(h) && h === 0) return 0;
      }
      const daysRaw =
        input.expiresInDays !== undefined
          ? input.expiresInDays
          : input.days !== undefined
          ? input.days
          : input.durationDays;
      if (daysRaw !== undefined && daysRaw !== '' && daysRaw !== null) {
        const d = Number(daysRaw);
        if (Number.isFinite(d) && d > 0) return Math.round(d * 86400 * 1000);
        if (Number.isFinite(d) && d === 0) return 0;
      }
      return undefined;
    };

    const mergeInviteInput = (body = {}, qParams = q) => {
      const pick = (...keys) => {
        for (const k of keys) {
          if (body && body[k] !== undefined) return body[k];
        }
        for (const k of keys) {
          if (qParams && qParams.has(k)) return qParams.get(k);
        }
        return undefined;
      };
      const merged = {
        code: pick('code'),
        note: pick('note'),
        durationMs: pick('durationMs'),
        expiresInHours: pick('expiresInHours', 'hours', 'durationHours'),
        expiresInDays: pick('expiresInDays', 'days', 'durationDays'),
        expiresAt: pick('expiresAt'),
        activateOnFirstUse: pick('activateOnFirstUse', 'activationMode', 'timerOnFirstUse', 'firstUseTimer'),
        resetActivation: pick('resetActivation'),
        enabled: pick('enabled'),
        enableGate: pick('enableGate', 'enableInviteGate'),
        meteredEnabled: pick('meteredEnabled', 'metered', 'billingEnabled', 'billing'),
        postQuota: pick('postQuota', 'quota'),
        addQuota: pick('addQuota'),
      };
      const resolvedDur = resolveInviteDurationMs(merged);
      if (resolvedDur !== undefined) merged.durationMs = resolvedDur;
      return merged;
    };

    const formatInviteEnvelope = (inv, extra = {}) => ({
      ok: true,
      code: inv.code,
      note: inv.note,
      enabled: Boolean(inv.enabled),
      expiresAt: inv.expires_at,
      expiresAtIso: inv.expires_at > 0 ? new Date(inv.expires_at).toISOString() : null,
      activateOnFirstUse: Boolean(inv.activate_on_first_use),
      durationMs: inv.duration_ms || 0,
      durationHours: inv.duration_ms > 0 ? Number((inv.duration_ms / 3600000).toFixed(4)) : 0,
      activatedAt: inv.activated_at || 0,
      activatedAtIso: inv.activated_at > 0 ? new Date(inv.activated_at).toISOString() : null,
      pendingActivation: Boolean(inv.pending_activation),
      meteredEnabled: Boolean(inv.metered_enabled),
      postQuota: inv.post_quota,
      unlockedCount: inv.unlocked_count,
      remainingQuota: inv.remaining_quota,
      ...extra,
      invite: inv,
    });

    // ==================== 0. LOCALHOST-ONLY UNAUTHENTICATED INVITE API ====================
    if (p === '/api/local/invites' || p.startsWith('/api/local/invites/')) {
      if (!isGenuineLocalhost(req)) {
        store.logAudit({ ip, actor: 'blocked', event: 'local_invite_blocked', path: p, status: 403, detail: 'Rejected non-localhost / tunneled request' });
        return sendJson(req, res, 403, { error: 'localhost_only', message: '该接口仅限本机直连请求' });
      }
      if (p === '/api/local/invites' && req.method === 'GET') {
        return sendJson(req, res, 200, {
          ok: true,
          gateMode: store.getSettings().gateMode,
          list: store.listInvites(),
        });
      }
      if (p === '/api/local/invites' && req.method === 'POST') {
        let body = {};
        try { body = await readJsonBody(req); } catch {}
        const merged = mergeInviteInput(body, q);
        const created = store.createInvite({
          code: String(merged.code || '').trim() || crypto.randomBytes(4).toString('hex').toUpperCase(),
          note: String(merged.note || ''),
          durationMs: merged.durationMs,
          expiresAt: merged.expiresAt !== undefined ? Number(merged.expiresAt || 0) : 0,
          activateOnFirstUse: merged.activateOnFirstUse,
          meteredEnabled: merged.meteredEnabled,
          postQuota: merged.postQuota,
        });
        if (merged.enableGate === true || merged.enableGate === 'true' || merged.enableGate === '1') {
          store.updateSettings({ gateMode: 'invite' });
        }
        store.logAudit({ ip, actor: 'local_api', event: 'local_invite_created', path: p, status: 200, detail: created.code });
        return sendJson(req, res, 200, formatInviteEnvelope(created, { gateMode: store.getSettings().gateMode }));
      }
      const mLocalUnlocked = p.match(/^\/api\/local\/invites\/([^/]+)\/unlocked$/);
      if (mLocalUnlocked && req.method === 'GET') {
        const code = decodeURIComponent(mLocalUnlocked[1]);
        const inv = store.getInvite(code);
        if (!inv) return sendJson(req, res, 404, { ok: false, error: 'not_found', message: '邀请码不存在' });
        return sendJson(req, res, 200, formatInviteEnvelope(inv, { list: store.listInviteUnlockedItems(code, q.get('limit') || 500) }));
      }
      const mLocalInv = p.match(/^\/api\/local\/invites\/([^/]+)$/);
      if (mLocalInv && req.method === 'GET') {
        const code = decodeURIComponent(mLocalInv[1]);
        const inv = store.getInvite(code);
        if (!inv) return sendJson(req, res, 404, { ok: false, error: 'not_found', message: '邀请码不存在' });
        return sendJson(
          req,
          res,
          200,
          formatInviteEnvelope(inv, {
            gateMode: store.getSettings().gateMode,
            unlockedItems: store.listInviteUnlockedItems(code, q.get('limit') || 500),
          })
        );
      }
      if (mLocalInv && (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'POST')) {
        const code = decodeURIComponent(mLocalInv[1]);
        let body = {};
        try { body = await readJsonBody(req); } catch {}
        const merged = mergeInviteInput(body, q);
        const updated = store.updateInvite(code, merged);
        store.logAudit({ ip, actor: 'local_api', event: 'local_invite_updated', path: p, status: updated ? 200 : 404, detail: code });
        return sendJson(
          req,
          res,
          updated ? 200 : 404,
          updated ? formatInviteEnvelope(updated, { gateMode: store.getSettings().gateMode }) : { ok: false, error: 'not_found' }
        );
      }
      if (mLocalInv && req.method === 'DELETE') {
        const code = decodeURIComponent(mLocalInv[1]);
        const ok = store.deleteInvite(code);
        store.logAudit({ ip, actor: 'local_api', event: 'local_invite_deleted', path: p, status: ok ? 200 : 404, detail: code });
        return sendJson(req, res, ok ? 200 : 404, { ok });
      }
      return sendJson(req, res, 405, { error: 'method_not_allowed' });
    }

    // ==================== 1. ADMIN ENTRY & ADMIN API ====================
    const activeAdminPath = vault.get().adminPath;
    if (p === activeAdminPath || p.startsWith(activeAdminPath + '/')) {
      if (!security.canAccessAdminEndpoint(req)) {
        return sendJson(req, res, 404, { error: 'not_found' });
      }
      const bootTicket = q.get('ticket') || '';
      if (bootTicket && isGenuineLocalhost(req)) {
        const lock = security.isAdminLocked(ip);
        if (!lock.locked && vault.consumeBootTicket(bootTicket)) {
          security.clearAdminFail(ip);
          const token = vault.signToken({ role: 'admin' }, 'admin', 86400 * 7);
          store.logAudit({ ip, actor: 'admin', event: 'admin_ticket_login_ok', path: p, status: 200 });
          return serveSpaHtml(req, res, {
            adminBase: activeAdminPath,
            adminAuthed: true,
            extraHeaders: {
              'set-cookie': `zt_admin_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${86400 * 7}`,
            },
          });
        }
        if (!lock.locked) {
          const rec = security.recordAdminFail(ip);
          store.logAudit({ ip, actor: 'admin', event: 'admin_ticket_login_fail', path: p, status: 401, detail: `Fail #${rec.count}` });
        }
      }
      return serveSpaHtml(req, res, { adminBase: activeAdminPath, adminAuthed: security.verifyAdminRequest(req).ok });
    }

    if (p.startsWith('/api/admin')) {
      if (!security.canAccessAdminEndpoint(req)) {
        store.logAudit({ ip, actor: 'blocked', event: 'admin_localhost_block', path: p, status: 403, detail: 'Rejected non-local/CF admin access' });
        return sendJson(req, res, 403, { error: 'admin_localhost_only', message: '管理后台已设为仅限本机访问' });
      }

      // Admin Login
      if (p === '/api/admin/login' && req.method === 'POST') {
        const lock = security.isAdminLocked(ip);
        if (lock.locked) {
          return sendJson(req, res, 429, { error: 'locked', message: `尝试次数过多，请 ${lock.retryAfterSec} 秒后再试`, retryAfterSec: lock.retryAfterSec }, { 'retry-after': String(lock.retryAfterSec) });
        }
        const b = await readJsonBody(req);
        const pwdStr = typeof b.password === 'string' ? b.password : '';
        if (!pwdStr || Buffer.byteLength(pwdStr, 'utf8') > 256 || !(await vault.verifyAdminPasswordAsync(pwdStr))) {
          const rec = security.recordAdminFail(ip);
          store.logAudit({ ip, actor: 'admin', event: 'admin_login_fail', path: p, status: 401, detail: `Fail #${rec.count}` });
          return sendJson(req, res, 401, { error: 'bad_password', message: '管理员密码错误', remainingTries: Math.max(0, 5 - rec.count) });
        }
        security.clearAdminFail(ip);
        const token = vault.signToken({ role: 'admin' }, 'admin', 86400 * 7);
        store.logAudit({ ip, actor: 'admin', event: 'admin_login_ok', path: p, status: 200 });
        return sendJson(req, res, 200, { ok: true, token, adminPath: activeAdminPath }, {
          'set-cookie': `zt_admin_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${86400 * 7}`,
        });
      }

      if (p === '/api/admin/logout' && req.method === 'POST') {
        // Revoke active stateless admin tokens by rotating adminSessionSecret when called by an authenticated admin
        if (security.verifyAdminRequest(req).ok) {
          vault.rotateAdminSessionSecret();
          store.logAudit({ ip, actor: 'admin', event: 'admin_logout', path: p, status: 200, detail: 'adminSessionSecret rotated' });
        }
        return sendJson(req, res, 200, { ok: true }, { 'set-cookie': 'zt_admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }

      // Require valid Admin session for all other /api/admin/*
      const adminAuth = security.verifyAdminRequest(req);
      if (!adminAuth.ok) {
        return sendJson(req, res, 401, { error: 'admin_unauthorized', message: '请先登录管理后台' });
      }

      if (p === '/api/admin/overview' && req.method === 'GET') {
        const st = auth.state();
        const v = vault.get();
        return sendJson(req, res, 200, {
          ok: true,
          uptimeSec: Math.round(process.uptime()),
          nodeVersion: process.version,
          settings: store.getSettings(),
          archive: store.archiveStats(),
          storage: getStorageStats(),
          throttle: throttleInfo(),
          crawler: crawler.status(),
          ztAccount: {
            hasToken: st.hasToken,
            uidPlain: st.uid || '',
            uidMasked: st.uid ? String(st.uid).replace(/^(\d{2})\d+(\d{2})$/, '$1****$2') : '',
            encryptUserId: st.encryptUserId || '',
            mobileMasked: st.mobile ? st.mobile.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
            loginMode: st.mode,
            hasSavedPassword: st.hasSavedPassword,
            version: st.version,
            specialVersion: st.specialVersion,
            deviceProfile: st.deviceProfile || {},
            updatedAt: st.updatedAt,
            lastError: st.lastError,
          },
          security: {
            adminPath: v.adminPath,
            adminAccessMode: v.adminAccessMode,
            visitorPasscode: v.visitorPasscode,
            inviteCount: store.listInvites().length,
            blacklistCount: store.listBlacklist().length,
            banCount: store.listIpBans().length,
          },
          presets: EXPOSURE_PRESETS,
        });
      }

      if (p === '/api/admin/settings') {
        if (req.method === 'GET') {
          const v = vault.get();
          return sendJson(req, res, 200, {
            settings: store.getSettings(),
            presets: EXPOSURE_PRESETS,
            adminPath: v.adminPath,
            adminAccessMode: v.adminAccessMode,
            visitorPasscode: v.visitorPasscode,
          });
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const b = await readJsonBody(req);
          const vPatch = {};
          let newAdminPath = vault.get().adminPath;
          if (b.adminAccessMode === 'public_stealth' || b.adminAccessMode === 'localhost_only') {
            vPatch.adminAccessMode = b.adminAccessMode;
          }
          if (b.visitorPasscode !== undefined) {
            const trimmedPass = typeof b.visitorPasscode === 'string' ? b.visitorPasscode.trim() : '';
            if (trimmedPass.length < 4 || trimmedPass.length > 64) {
              return sendJson(req, res, 400, { error: 'bad_visitor_passcode', message: '访客口令长度需为 4~64 位' });
            }
            if (trimmedPass !== vault.get().visitorPasscode) {
              vPatch.visitorPasscode = trimmedPass;
              vPatch.visitorGateSecret = crypto.randomBytes(32).toString('hex');
            }
          }
          if (b.newAdminPassword !== undefined && b.newAdminPassword !== '') {
            if (typeof b.newAdminPassword !== 'string' || b.newAdminPassword.length < 8 || Buffer.byteLength(b.newAdminPassword, 'utf8') > 256) {
              return sendJson(req, res, 400, { error: 'bad_admin_password', message: '管理员密码长度需为 8~256 字节' });
            }
          }
          if (b.adminPath && b.adminPath !== vault.get().adminPath) {
            const clean = normalizeAdminPath(b.adminPath);
            if (!clean) return sendJson(req, res, 400, { error: 'bad_admin_path', message: '后台路径需为 4~64 位字母、数字、横线或下划线' });
            vPatch.adminPath = clean;
            newAdminPath = clean;
          }
          const updated = store.updateSettings(b);
          if (Object.keys(vPatch).length) vault.update(vPatch);
          if (typeof b.newAdminPassword === 'string' && b.newAdminPassword !== '') {
            vault.setAdminPassword(b.newAdminPassword);
          }
          store.logAudit({ ip, actor: 'admin', event: 'settings_updated', path: p, status: 200, detail: Object.keys(b).join(',') });
          return sendJson(req, res, 200, {
            ok: true,
            settings: updated,
            adminPath: newAdminPath,
            adminAccessMode: vault.get().adminAccessMode,
            visitorPasscode: vault.get().visitorPasscode,
          });
        }
      }

      // Zhitiao Account Auth Management (Admin Only!)
      if (p === '/api/admin/zt-auth/status' && req.method === 'GET') {
        const st = auth.state();
        return sendJson(req, res, 200, {
          hasToken: st.hasToken,
          uid: st.uid,
          uidPlain: st.uid,
          encryptUserId: st.encryptUserId,
          mobileMasked: st.mobile ? st.mobile.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
          loginMode: st.mode,
          hasSavedPassword: st.hasSavedPassword,
          version: st.version,
          specialVersion: st.specialVersion,
          deviceProfile: st.deviceProfile || {},
          updatedAt: st.updatedAt,
          lastError: st.lastError,
        });
      }
      if (p === '/api/admin/zt-auth/save-profile' && req.method === 'POST') {
        const b = await readJsonBody(req);
        let saved = auth.saveProfile({
          mobile: b.mobile,
          password: b.password,
          clearPassword: Boolean(b.clearPassword),
          token: b.token,
          uidOrEncoded: b.uidOrEncoded !== undefined ? b.uidOrEncoded : (b.encryptUserId || b.uid),
          version: b.version,
          specialVersion: b.specialVersion,
          deviceProfile: b.deviceProfile,
        });
        let loginError = '';
        if (!saved.state.hasToken && b.mobile && b.password && !b.token) {
          const loginRes = await auth.passwordLogin(String(b.mobile).trim(), String(b.password));
          saved = { ok: true, state: auth.state() };
          if (!loginRes.ok) loginError = loginRes.msg || loginRes.error || '自动账密登录失败';
        }
        store.logAudit({ ip, actor: 'admin', event: 'zt_profile_saved', path: p, status: 200 });
        const probe = b.probe !== false && saved.state.hasToken ? await auth.probe() : null;
        if (saved.state.hasToken) setTimeout(() => warmupHotFeeds(), 200).unref();
        return sendJson(req, res, 200, {
          ok: true,
          probe,
          ...(loginError ? { loginError } : {}),
          account: {
            hasToken: saved.state.hasToken,
            uidPlain: saved.state.uid,
            encryptUserId: saved.state.encryptUserId,
            mobileMasked: saved.state.mobile ? saved.state.mobile.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '',
            loginMode: saved.state.mode,
            hasSavedPassword: saved.state.hasSavedPassword,
            version: saved.state.version,
            specialVersion: saved.state.specialVersion,
            deviceProfile: saved.state.deviceProfile,
          },
        });
      }
      if (p === '/api/admin/zt-auth/probe' && req.method === 'POST') {
        const live = await auth.probe();
        store.logAudit({ ip, actor: 'admin', event: 'zt_probe', path: p, status: live.ok ? 200 : 503 });
        return sendJson(req, res, 200, live);
      }
      if (p === '/api/admin/zt-auth/token' && req.method === 'POST') {
        const b = await readJsonBody(req);
        if (!b.token) return sendJson(req, res, 400, { error: 'missing_token' });
        auth.setManualToken(b.token, b.encryptUserId || b.uid || '');
        store.logAudit({ ip, actor: 'admin', event: 'zt_token_updated', path: p, status: 200 });
        setTimeout(() => warmupHotFeeds(), 200).unref();
        return sendJson(req, res, 200, { ok: true, probe: await auth.probe() });
      }
      if (p === '/api/admin/zt-auth/sms-send' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const mobile = String(b.mobile || '').trim();
        if (!/^1\d{10}$/.test(mobile)) return sendJson(req, res, 400, { error: 'bad_mobile', message: '请输入 11 位手机号' });
        const r = await auth.smsSend(mobile);
        if (r.ok) return sendJson(req, res, 200, { ok: true, via: r.via });
        const txt = JSON.stringify(r.tries || []);
        if (/累坏|频繁|一分钟|稍后|too many/i.test(txt)) {
          return sendJson(req, res, 429, { error: 'upstream_throttled', retryAfterSec: 60, message: '同一手机号 60 秒内仅可发送一次' }, { 'retry-after': '60' });
        }
        return sendJson(req, res, 502, r);
      }
      if (p === '/api/admin/zt-auth/sms-login' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = await auth.smsLogin(String(b.mobile || '').trim(), String(b.code || '').trim());
        store.logAudit({ ip, actor: 'admin', event: 'zt_sms_login', path: p, status: r.ok ? 200 : 502 });
        if (r.ok) setTimeout(() => warmupHotFeeds(), 200).unref();
        return sendJson(req, res, r.ok ? 200 : 502, r.ok ? r : { ...r, message: (r.tries && r.tries[0] && r.tries[0].msg) || '短信验证码登录失败' });
      }
      if (p === '/api/admin/zt-auth/password-login' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = await auth.passwordLogin(String(b.mobile || '').trim(), String(b.password || ''));
        store.logAudit({ ip, actor: 'admin', event: 'zt_pwd_login', path: p, status: r.ok ? 200 : 502 });
        if (r.ok) setTimeout(() => warmupHotFeeds(), 200).unref();
        return sendJson(req, res, r.ok ? 200 : 502, r.ok ? r : { ...r, message: r.msg || r.error || '账密登录失败，请核对手机号与密码' });
      }
      if (p === '/api/admin/zt-auth/password-set' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = await auth.passwordSet(String(b.mobile || '').trim(), String(b.code || '').trim(), String(b.newPassword || ''));
        store.logAudit({ ip, actor: 'admin', event: 'zt_pwd_set', path: p, status: r.ok ? 200 : 502 });
        return sendJson(req, res, r.ok ? 200 : 502, r);
      }
      if (p === '/api/admin/zt-auth/refresh' && req.method === 'POST') {
        const r = await auth.refresh({ force: true });
        if (r.ok) setTimeout(() => warmupHotFeeds(), 200).unref();
        return sendJson(req, res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/admin/zt-auth/logout' && req.method === 'POST') {
        auth.logout();
        store.logAudit({ ip, actor: 'admin', event: 'zt_logout', path: p, status: 200 });
        return sendJson(req, res, 200, { ok: true });
      }

      // Throttle control
      if (p === '/api/admin/throttle') {
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          store.logAudit({ ip, actor: 'admin', event: 'throttle_updated', path: p, status: 200, detail: JSON.stringify(b).slice(0, 120) });
          return sendJson(req, res, 200, { ok: true, throttle: setThrottle(b) });
        }
        return sendJson(req, res, 200, { ok: true, throttle: throttleInfo() });
      }

      // Invites CRUD (with per-invite metered browsing, quota & first-entry activation controls)
      if (p === '/api/admin/invites') {
        if (req.method === 'GET') return sendJson(req, res, 200, { list: store.listInvites() });
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          const merged = mergeInviteInput(b, q);
          const created = store.createInvite({
            code: String(merged.code || '').trim() || crypto.randomBytes(4).toString('hex').toUpperCase(),
            note: String(merged.note || ''),
            durationMs: merged.durationMs,
            expiresAt: merged.expiresAt !== undefined ? Number(merged.expiresAt || 0) : 0,
            activateOnFirstUse: merged.activateOnFirstUse,
            meteredEnabled: merged.meteredEnabled,
            postQuota: merged.postQuota,
          });
          store.logAudit({
            ip,
            actor: 'admin',
            event: 'invite_created',
            path: p,
            status: 200,
            detail: `${created.code}${created.activate_on_first_use ? ' (activate_on_first_use)' : ''}${created.metered_enabled ? ` (metered=${created.post_quota})` : ''}`,
          });
          return sendJson(req, res, 200, formatInviteEnvelope(created));
        }
      }
      const mInvUnlocked = p.match(/^\/api\/admin\/invites\/([^/]+)\/unlocked$/);
      if (mInvUnlocked && req.method === 'GET') {
        const code = decodeURIComponent(mInvUnlocked[1]);
        const inv = store.getInvite(code);
        if (!inv) return sendJson(req, res, 404, { error: 'not_found', message: '邀请码不存在' });
        return sendJson(req, res, 200, formatInviteEnvelope(inv, { list: store.listInviteUnlockedItems(code, q.get('limit') || 500) }));
      }
      const mInv = p.match(/^\/api\/admin\/invites\/([^/]+)$/);
      if (mInv && req.method === 'GET') {
        const code = decodeURIComponent(mInv[1]);
        const inv = store.getInvite(code);
        if (!inv) return sendJson(req, res, 404, { error: 'not_found', message: '邀请码不存在' });
        return sendJson(req, res, 200, formatInviteEnvelope(inv, { unlockedItems: store.listInviteUnlockedItems(code, q.get('limit') || 500) }));
      }
      if (mInv && (req.method === 'PUT' || req.method === 'PATCH')) {
        const code = decodeURIComponent(mInv[1]);
        const b = await readJsonBody(req);
        const merged = mergeInviteInput(b, q);
        const updated = store.updateInvite(code, merged);
        if (!updated) return sendJson(req, res, 404, { error: 'not_found', message: '邀请码不存在' });
        store.logAudit({
          ip,
          actor: 'admin',
          event: 'invite_updated',
          path: p,
          status: 200,
          detail: `${updated.code} metered=${updated.metered_enabled} quota=${updated.post_quota} act=${updated.activate_on_first_use}`,
        });
        return sendJson(req, res, 200, formatInviteEnvelope(updated));
      }
      if (mInv && req.method === 'DELETE') {
        const ok = store.deleteInvite(decodeURIComponent(mInv[1]));
        return sendJson(req, res, ok ? 200 : 404, { ok });
      }

      // Blacklist CRUD
      if (p === '/api/admin/blacklist') {
        if (req.method === 'GET') return sendJson(req, res, 200, { list: store.listBlacklist() });
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          const rule = store.addBlacklist(b.rule_type || b.ruleType, b.value, b.note || '');
          store.logAudit({ ip, actor: 'admin', event: 'blacklist_added', path: p, status: 200, detail: `${rule.rule_type}:${rule.value}` });
          return sendJson(req, res, 200, { ok: true, rule });
        }
      }
      const mBl = p.match(/^\/api\/admin\/blacklist\/(\d+)$/);
      if (mBl && req.method === 'DELETE') {
        const ok = store.deleteBlacklist(mBl[1]);
        return sendJson(req, res, ok ? 200 : 404, { ok });
      }

      // Archive Management
      if (p === '/api/admin/archive' && req.method === 'GET') {
        const resList = store.listArchive({
          kind: q.get('kind') || '',
          q: q.get('q') || '',
          limit: q.get('limit') || 30,
          offset: q.get('offset') || 0,
        });
        return sendJson(req, res, 200, { ...resList, stats: store.archiveStats() });
      }
      if (p === '/api/admin/archive/clear-feed-cache' && req.method === 'POST') {
        store.clearFeedCache();
        store.logAudit({ ip, actor: 'admin', event: 'feed_cache_cleared', path: p, status: 200 });
        return sendJson(req, res, 200, { ok: true, storage: getStorageStats() });
      }
      if (p === '/api/admin/cache/stats' && req.method === 'GET') {
        return sendJson(req, res, 200, { ok: true, storage: getStorageStats(), settings: store.getSettings() });
      }
      if (p === '/api/admin/cache/cleanup' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = runCacheCleanup({
          purgeAllMedia: Boolean(b.purgeAllMedia),
          purgeAllFeed: Boolean(b.purgeAllFeed),
          reason: 'manual',
        });
        store.logAudit({ ip, actor: 'admin', event: 'cache_cleanup', path: p, status: 200, detail: `freed=${r.freedBytes}` });
        return sendJson(req, res, 200, r);
      }
      if (p === '/api/admin/archive/import-local' && req.method === 'POST') {
        const r = store.importLocalSources({ sanitizeFn: (obj) => sanitizePublicData(obj, ownerUid(), ownerSalt()) });
        store.logAudit({ ip, actor: 'admin', event: 'archive_import_local', path: p, status: 200, detail: `imported=${r.imported}` });
        return sendJson(req, res, 200, r);
      }
      if (p === '/api/admin/archive/import-jsonl' && req.method === 'POST') {
        const b = await readJsonBody(req, 16 * 1024 * 1024);
        const r = store.importJsonl(b.jsonl || '', { sanitizeFn: (obj) => sanitizePublicData(obj, ownerUid(), ownerSalt()) });
        store.logAudit({ ip, actor: 'admin', event: 'archive_import_jsonl', path: p, status: 200, detail: `imported=${r.imported}` });
        return sendJson(req, res, 200, r);
      }
      if (p === '/api/admin/archive/export' && req.method === 'POST') {
        sweepTempZips(5);
        for (const existing of adminExportJobs.values()) {
          if (existing.status === 'queued' || existing.status === 'running') {
            return sendJson(req, res, 409, { error: 'export_in_progress', jobId: existing.id, message: '已有归档导出任务正在进行中' });
          }
        }
        while (adminExportJobs.size >= 3) {
          const oldestKey = adminExportJobs.keys().next().value;
          const oldest = adminExportJobs.get(oldestKey);
          if (oldest) oldest.zipBuffer = null;
          adminExportJobs.delete(oldestKey);
        }
        const b = await readJsonBody(req);
        const jobId = crypto.randomBytes(8).toString('hex');
        const job = {
          id: jobId,
          kind: String(b.kind || '').trim(),
          q: String(b.q || '').trim(),
          formats: Array.isArray(b.formats) && b.formats.length ? b.formats : ['md', 'html', 'txt', 'jsonl'],
          includeCachedImages: b.includeCachedImages !== false,
          status: 'queued',
          total: 0,
          done: 0,
          currentTitle: '',
          filename: '',
          sizeBytes: 0,
          zipBuffer: null,
          error: '',
          createdAt: Date.now(),
        };
        adminExportJobs.set(jobId, job);
        runAdminArchiveExport(job);
        store.logAudit({ ip, actor: 'admin', event: 'archive_export_created', path: p, status: 202, detail: jobId });
        return sendJson(req, res, 202, { ok: true, jobId, status: job.status });
      }
      const mExp = p.match(/^\/api\/admin\/archive\/export\/([a-f0-9]+)(\/file)?$/);
      if (mExp && req.method === 'GET') {
        const job = adminExportJobs.get(mExp[1]);
        if (!job) return sendJson(req, res, 404, { error: 'job_not_found' });
        if (mExp[2]) {
          if (job.status !== 'done' || !Buffer.isBuffer(job.zipBuffer)) {
            return sendJson(req, res, 409, { error: 'job_not_ready', status: job.status });
          }
          const buf = job.zipBuffer;
          job.zipBuffer = null;
          adminExportJobs.delete(job.id);
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': buf.length,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.filename || 'zhitiao_archive.zip')}`,
            'cache-control': 'private, no-store, no-transform',
            'referrer-policy': 'no-referrer',
          });
          return res.end(buf);
        }
        return sendJson(req, res, 200, {
          id: job.id,
          status: job.status,
          total: job.total,
          done: job.done,
          currentTitle: job.currentTitle,
          filename: job.filename,
          sizeBytes: job.sizeBytes,
          error: job.error,
        }, { 'cache-control': 'no-store' });
      }
      const mArc = p.match(/^\/api\/admin\/archive\/(.+)$/);
      if (mArc && req.method === 'DELETE') {
        const ok = store.deleteArchiveDoc(decodeURIComponent(mArc[1]));
        return sendJson(req, res, ok ? 200 : 404, { ok });
      }

      // Crawler Queue
      if (p === '/api/admin/crawler/jobs') {
        if (req.method === 'GET') return sendJson(req, res, 200, crawler.status());
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          if (!['collection', 'all_collections', 'monthly', 'all_monthly', 'daily', 'daily_month', 'fanwen', 'search', 'ids'].includes(b.jobType)) {
            return sendJson(req, res, 400, { error: 'bad_job_type' });
          }
          const job = crawler.enqueue({ jobType: b.jobType, targetId: String(b.targetId || 'today'), label: b.label || '' });
          store.logAudit({ ip, actor: 'admin', event: 'crawler_enqueued', path: p, status: 200, detail: `${b.jobType}:${b.targetId}` });
          return sendJson(req, res, 200, { ok: true, job, status: crawler.status() });
        }
      }
      if (p === '/api/admin/crawler/control' && req.method === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(req, res, 200, { ok: true, ...crawler.control(b.action, b.jobId) });
      }

      // IP Bans & Audit Logs
      if (p === '/api/admin/security/bans') {
        if (req.method === 'GET') return sendJson(req, res, 200, { list: store.listIpBans() });
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          const ban = store.banIp(b.ip, b.reason || '', Number(b.durationSec || 0));
          store.logAudit({ ip, actor: 'admin', event: 'ip_banned', path: p, status: 200, detail: ban.ip });
          return sendJson(req, res, 200, { ok: true, ban });
        }
      }
      const mBan = p.match(/^\/api\/admin\/security\/bans\/(.+)$/);
      if (mBan && req.method === 'DELETE') {
        const ok = store.unbanIp(decodeURIComponent(mBan[1]));
        return sendJson(req, res, ok ? 200 : 404, { ok });
      }
      if (p === '/api/admin/logs' && req.method === 'GET') {
        return sendJson(req, res, 200, { list: store.listAuditLogs(q.get('limit') || 100) });
      }

      return sendJson(req, res, 404, { error: 'not_found' });
    }

    // ==================== 2. STEALTH BLOCK LEGACY BARE ROUTES ====================
    if (STEALTH_LEGACY_RE.test(p)) {
      return sendJson(req, res, 404, { error: 'not_found' });
    }

    // ==================== 3. PUBLIC VISITOR API (/api/v1/*) ====================
    if (p.startsWith('/api/v1')) {
      const settings = store.getSettings();

      // Health ping (zero identity / zero server fingerprint)
      if (p === '/api/v1/ping') {
        return sendJson(req, res, 200, { ok: true });
      }

      // Bootstrap config for frontend (never leaks adminPath, uid, or passcode)
      if (p === '/api/v1/bootstrap') {
        const gateCheck = security.verifyVisitorRequest(req, settings);
        const inviteQuota = buildVisitorInviteQuota(gateCheck, settings, { includeUnlockedKeys: true });
        const extra = { 'cache-control': 'no-store' };
        // Sync HttpOnly cookie when authenticated via header so <img>/<audio> media-proxy requests always authenticate over CF Tunnel
        const hdrTok = String(req.headers['x-visitor-token'] || '').trim();
        if (settings.gateMode !== 'open' && gateCheck.ok && hdrTok && !String(req.headers.cookie || '').includes('zt_visitor_token=')) {
          const syncMaxAge =
            gateCheck.mode === 'invite' && inviteQuota
              ? inviteQuota.expiresAt > 0
                ? Math.max(60, Math.ceil((inviteQuota.expiresAt - Date.now()) / 1000))
                : 86400 * 30
              : 86400 * 14;
          extra['set-cookie'] = `zt_visitor_token=${encodeURIComponent(hdrTok)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${syncMaxAge}`;
        }
        return sendJson(req, res, 200, {
          gateMode: settings.gateMode,
          unlocked: gateCheck.ok,
          defaultGrade: settings.defaultGrade,
          offlineOnly: Boolean(settings.offlineOnly),
          mediaProxyDefault: Boolean(settings.mediaProxyDefault),
          siteTitle: settings.siteTitle,
          siteSubtitle: settings.siteSubtitle,
          exposure: settings.exposure,
          accountConfigured: Boolean(client.token || auth.canAutoRefresh() || settings.offlineOnly),
          inviteQuota,
          ...(isGenuineLocalhost(req) ? { localAdminEntry: vault.get().adminPath } : {}),
        }, extra);
      }

      // Visitor Gate Logout (clear HttpOnly visitor invite/passcode cookie)
      if (p === '/api/v1/gate/logout' && req.method === 'POST') {
        return sendJson(
          req,
          res,
          200,
          { ok: true },
          {
            'cache-control': 'no-store',
            'set-cookie': 'zt_visitor_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
          }
        );
      }

      // Visitor Gate Unlock
      if (p === '/api/v1/gate/unlock' && req.method === 'POST') {
        const rl = security.checkRateLimit(`gate:${ip}`, 12, 60 * 1000);
        if (!rl.ok) return sendJson(req, res, 429, { error: 'rate_limited', message: '验证过于频繁，请稍后再试' });
        const b = await readJsonBody(req);
        if (settings.gateMode === 'open') {
          return sendJson(req, res, 200, { ok: true, mode: 'open' });
        }
        if (settings.gateMode === 'passcode') {
          const code = String(b.passcode || b.code || '').trim();
          if (!timingSafeStrEqual(code, vault.get().visitorPasscode)) {
            store.logAudit({ ip, actor: 'visitor', event: 'gate_passcode_fail', path: p, status: 401 });
            return sendJson(req, res, 401, { error: 'invalid_passcode', message: '访问口令错误' });
          }
          const token = vault.signToken({ gm: 'passcode' }, 'visitor', 86400 * 14);
          store.logAudit({ ip, actor: 'visitor', event: 'gate_passcode_ok', path: p, status: 200 });
          return sendJson(req, res, 200, { ok: true, token }, {
            'set-cookie': `zt_visitor_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${86400 * 14}`,
          });
        }
        if (settings.gateMode === 'invite') {
          const rawInput = b.codes !== undefined ? b.codes : (b.inviteCode || b.code || '');
          const existingCodes = extractVisitorInviteCodesFromReq(req);
          const existingSet = new Set(existingCodes);
          const resInv = store.consumeInviteBatch(rawInput, { skipIncrementSet: existingSet });
          if (!resInv.ok) {
            const label = resInv.failedCode ? `「${resInv.failedCode}」` : '';
            const msgMap = {
              invalid_code: `邀请码${label}无效或已停用`,
              expired_code: `邀请码${label}已过期`,
              too_many_invites: '单次最多同时绑定 20 个邀请码',
            };
            store.logAudit({ ip, actor: 'visitor', event: 'gate_invite_fail', path: p, status: 401, detail: `${resInv.reason}:${resInv.failedCode || ''}` });
            return sendJson(req, res, 401, {
              error: resInv.reason,
              failedCode: resInv.failedCode || '',
              message: msgMap[resInv.reason] || '邀请码无效',
            });
          }
          const sess = buildVisitorInviteSession(resInv.codes);
          if (!sess) {
            return sendJson(req, res, 401, { error: 'invalid_code', message: '邀请码无效或已过期' });
          }
          store.logAudit({ ip, actor: 'visitor', event: 'gate_invite_ok', path: p, status: 200, detail: resInv.codes.join(',') });
          return sendJson(req, res, 200, { ok: true, token: sess.token, expiresAt: sess.expiresAt, inviteQuota: sess.inviteQuota }, {
            'cache-control': 'no-store',
            'set-cookie': sess.cookieHeader,
          });
        }
      }

      // Append / Import additional invite code(s) into the visitor's active invite wallet
      if (p === '/api/v1/invite/import' && req.method === 'POST') {
        const rlImp = security.checkRateLimit(`gate:${ip}`, 12, 60 * 1000);
        if (!rlImp.ok) return sendJson(req, res, 429, { error: 'rate_limited', message: '验证过于频繁，请稍后再试' });
        if (settings.gateMode !== 'invite') {
          return sendJson(req, res, 400, { error: 'not_invite_mode', message: '当前站点未开启邀请码模式' });
        }
        const b = await readJsonBody(req);
        const rawInput = b.codes !== undefined ? b.codes : (b.inviteCode || b.code || '');
        const rawTokens = splitInviteCodesRaw(rawInput, 21);
        if (!rawTokens.length) {
          return sendJson(req, res, 400, { error: 'invalid_code', message: '请输入要导入的邀请码' });
        }
        if (rawTokens.length > 20) {
          return sendJson(req, res, 400, { error: 'too_many_invites', message: '最多同时绑定 20 个邀请码' });
        }
        for (const tok of rawTokens) {
          if (!/^[a-zA-Z0-9_-]{4,32}$/.test(tok)) {
            return sendJson(req, res, 400, { error: 'invalid_code', failedCode: tok.slice(0, 32), message: `邀请码「${tok.slice(0, 32)}」格式无效` });
          }
        }
        const existingCodes = extractVisitorInviteCodesFromReq(req);
        const existingSet = new Set(existingCodes);
        const newOnly = rawTokens.filter((c) => !existingSet.has(c));
        if (newOnly.length > 0) {
          const resBatch = store.consumeInviteBatch(newOnly, { skipIncrementSet: existingSet });
          if (!resBatch.ok) {
            const label = resBatch.failedCode ? `「${resBatch.failedCode}」` : '';
            const msgMap = {
              invalid_code: `邀请码${label}无效或已停用`,
              expired_code: `邀请码${label}已过期`,
              too_many_invites: '最多同时绑定 20 个邀请码',
            };
            store.logAudit({ ip, actor: 'visitor', event: 'invite_import_fail', path: p, status: 401, detail: `${resBatch.reason}:${resBatch.failedCode || ''}` });
            return sendJson(req, res, 401, {
              error: resBatch.reason,
              failedCode: resBatch.failedCode || '',
              message: msgMap[resBatch.reason] || '邀请码无效',
            });
          }
        }
        let merged = [...existingCodes, ...newOnly];
        if (merged.length > 20) {
          // Prune inactive/expired historical codes with 0 unlocked items first, preserving expired codes that still hold purchases
          const activeExisting = [];
          const expiredWithPurchases = [];
          for (const c of existingCodes) {
            if (store.isInviteActive(c)) {
              activeExisting.push(c);
            } else {
              const invRow = store.getInvite(c);
              if (invRow && invRow.enabled && Number(invRow.unlocked_count || 0) > 0) {
                expiredWithPurchases.push({ code: c, unlocked: Number(invRow.unlocked_count || 0) });
              }
            }
          }
          const slotsForExpired = Math.max(0, 20 - activeExisting.length - newOnly.length);
          const keptExpired = expiredWithPurchases
            .sort((a, b) => b.unlocked - a.unlocked)
            .slice(0, slotsForExpired)
            .map((x) => x.code);
          merged = [...activeExisting, ...keptExpired, ...newOnly];
          if (merged.length > 20) {
            return sendJson(req, res, 400, { error: 'too_many_invites', message: '最多同时绑定 20 个有效邀请码，请先移除部分旧码' });
          }
        }
        const sess = buildVisitorInviteSession(merged);
        if (!sess) {
          return sendJson(req, res, 401, { error: 'invalid_code', message: '所提交的邀请码均无效或已过期' });
        }
        store.logAudit({ ip, actor: 'visitor', event: 'invite_imported', path: p, status: 200, detail: `+${newOnly.join(',')} total=${sess.inviteQuota.codes.length}` });
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            importedCount: newOnly.length,
            alreadyBoundCount: rawTokens.length - newOnly.length,
            token: sess.token,
            expiresAt: sess.expiresAt,
            inviteQuota: sess.inviteQuota,
          },
          {
            'cache-control': 'no-store',
            'set-cookie': sess.cookieHeader,
          }
        );
      }

      // Remove a single invite code from the visitor's bound invite wallet
      if (p === '/api/v1/invite/remove' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const targetCode = String(b.code || '').trim();
        const existingCodes = extractVisitorInviteCodesFromReq(req);
        if (!targetCode || !existingCodes.length) {
          return sendJson(req, res, 400, { error: 'bad_param', message: '未找到可移除的邀请码' });
        }
        const remainingCodes = existingCodes.filter((c) => c !== targetCode);
        const sess = remainingCodes.length ? buildVisitorInviteSession(remainingCodes) : null;
        if (!sess) {
          store.logAudit({ ip, actor: 'visitor', event: 'invite_removed_logout', path: p, status: 200, detail: targetCode });
          return sendJson(
            req,
            res,
            200,
            { ok: true, loggedOut: true, inviteQuota: null },
            {
              'cache-control': 'no-store',
              'set-cookie': 'zt_visitor_token=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
            }
          );
        }
        store.logAudit({ ip, actor: 'visitor', event: 'invite_removed', path: p, status: 200, detail: `-${targetCode} left=${sess.inviteQuota.codes.join(',')}` });
        return sendJson(
          req,
          res,
          200,
          { ok: true, loggedOut: false, token: sess.token, expiresAt: sess.expiresAt, inviteQuota: sess.inviteQuota },
          {
            'cache-control': 'no-store',
            'set-cookie': sess.cookieHeader,
          }
        );
      }

      // Per-IP rate limiting + Visitor Gate enforcement (all visitor exports/PDFs/ZIPs execute 100% client-side with zero server storage)
      const rl = security.checkRateLimit(`api:${ip}`, Number(settings.rateLimitPerMin || 120), 60 * 1000);
      if (!rl.ok) {
        return sendJson(req, res, 429, { error: 'rate_limited', message: '请求过于频繁，请稍后再试' }, { 'retry-after': String(rl.retryAfterSec) });
      }
      const gate = security.verifyVisitorRequest(req, settings);
      if (!gate.ok) {
        return sendJson(req, res, 401, { error: 'gate_required', gateMode: settings.gateMode, message: '请先输入访问口令或邀请码' });
      }
      const mCtx = getMeteredVisitorContext(gate, settings);
      const wrapFeed = (payload) => (mCtx.metered ? scrubFeedForMeteredVisitor(payload, mCtx.unlockedSet) : payload);
      const feedHdr = (pubMax = 120, edgeMax = 300) => visitorCacheHeaders(settings, mCtx, pubMax, edgeMax);

      // --- Visitor Invite Quota Status, Purchased Posts List & Atomic Post Purchase Unlock ---
      if (p === '/api/v1/invite/status' && req.method === 'GET') {
        const inviteQuota = buildVisitorInviteQuota(gate, settings, { includeUnlockedKeys: true });
        return sendJson(
          req,
          res,
          200,
          { ok: true, gateMode: settings.gateMode, mode: gate.mode, inviteQuota },
          { 'cache-control': 'private, no-store' }
        );
      }

      if (p === '/api/v1/invite/purchased' && req.method === 'GET') {
        const inviteQuota = buildVisitorInviteQuota(gate, settings, { includeUnlockedKeys: true });
        const list = mCtx.codes && mCtx.codes.length
          ? store.listPoolUnlockedItems(mCtx.codes, q.get('limit') || 500)
          : [];
        return sendJson(
          req,
          res,
          200,
          { ok: true, total: list.length, list, inviteQuota },
          { 'cache-control': 'private, no-store' }
        );
      }

      if (p === '/api/v1/invite/unlock' && req.method === 'POST') {
        const ulRl = security.checkRateLimit(`invite_unlock:${ip}`, 60, 60 * 1000);
        if (!ulRl.ok) {
          return sendJson(req, res, 429, { error: 'rate_limited', message: '解锁操作过于频繁，请稍后再试' });
        }
        const b = await readJsonBody(req);
        const rawItems = Array.isArray(b.items) ? b.items : b.kind && b.id ? [{ kind: b.kind, id: b.id, title: b.title }] : [];
        if (!rawItems.length) {
          return sendJson(req, res, 400, { error: 'bad_param', message: '缺少待解锁帖子参数' });
        }
        if (rawItems.length > 80) {
          return sendJson(req, res, 400, { error: 'too_many_items', message: '单次最多同时解锁 80 篇内容' });
        }
        if (!mCtx.metered) {
          const inviteQuota = buildVisitorInviteQuota(gate, settings, { includeUnlockedKeys: true });
          return sendJson(
            req,
            res,
            200,
            { ok: true, metered: false, charged: 0, newlyUnlockedKeys: [], inviteQuota },
            { 'cache-control': 'private, no-store' }
          );
        }

        const targets = [];
        const seenKeys = new Set();
        for (const it of rawItems) {
          const canon = canonicalizeContentTarget(it && it.kind, it && it.id);
          if (!canon || seenKeys.has(canon.docKey)) continue;
          seenKeys.add(canon.docKey);
          targets.push({ ...canon, fallbackTitle: String((it && it.title) || '').slice(0, 200) });
        }
        if (!targets.length) {
          return sendJson(req, res, 400, { error: 'bad_param', message: '无效的内容标识' });
        }

        // Phase 1 (Zero upstream calls): classify targets purely from local archive, blacklist & known free quotes
        hydrateDailySentenceIdsFromCache();
        const singleMode = targets.length === 1;
        const chargeCandidates = [];
        const freeQuoteKeys = [];
        let singleBlocked = false;
        for (const t of targets) {
          if (mCtx.unlockedSet.has(t.docKey)) continue;
          if (t.kind !== 'flashcard' && store.isIdBlacklisted(t.kind, t.id)) {
            if (singleMode) singleBlocked = true;
            continue;
          }
          const cachedDoc = t.kind === 'flashcard' ? null : store.getArchiveDoc(t.kind, t.id);
          if (cachedDoc) {
            const blText = [cachedDoc.title, cachedDoc.subtitle, cachedDoc.text, cachedDoc.topic].filter(Boolean).join(' ');
            if (blText && store.isTextBlacklisted(blText)) {
              if (singleMode) singleBlocked = true;
              continue;
            }
            if (t.kind === 'article' && (isFreeShortQuoteObj(cachedDoc) || knownSentenceIds.has(t.id))) {
              freeQuoteKeys.push(t.docKey);
              continue;
            }
            const knownTitle =
              t.kind === 'post'
                ? cachedDoc.conception || `${cachedDoc.author || '练笔'}的作品` || t.fallbackTitle
                : t.kind === 'topic'
                ? cachedDoc.tags
                  ? `作文题 · ${cachedDoc.tags}`
                  : t.fallbackTitle || `作文题 #${t.id}`
                : cachedDoc.title || t.fallbackTitle;
            chargeCandidates.push({
              ...t,
              title: String(knownTitle || `${t.kind} #${t.id}`).slice(0, 200),
              isLocalKnown: true,
            });
            continue;
          }
          if (t.kind === 'article' && knownSentenceIds.has(t.id)) {
            freeQuoteKeys.push(t.docKey);
            continue;
          }
          chargeCandidates.push({
            ...t,
            title: String(t.fallbackTitle || (t.kind === 'flashcard' ? `速记闪卡 #${t.id}` : `${t.kind} #${t.id}`)).slice(0, 200),
            isLocalKnown: false,
          });
        }

        if (singleBlocked && chargeCandidates.length === 0 && freeQuoteKeys.length === 0) {
          return sendJson(req, res, 404, { error: 'not_found', message: '内容不存在或已下线' }, { 'cache-control': 'private, no-store' });
        }

        // Phase 2 (Atomic SQLite quota deduction BEFORE any upstream call — 0-quota requests NEVER hit upstream!)
        const resUnlock = store.unlockInviteItemsAcrossPool(mCtx.codes, chargeCandidates);
        if (!resUnlock.ok) {
          if (resUnlock.reason === 'invite_quota_exceeded') {
            return sendJson(
              req,
              res,
              402,
              {
                error: 'invite_quota_exceeded',
                message: `浏览额度不足：本次需消耗 ${resUnlock.needed} 篇，当前仅剩 ${resUnlock.remaining} / ${resUnlock.total} 篇`,
                needed: resUnlock.needed,
                remaining: resUnlock.remaining,
                total: resUnlock.total,
                used: resUnlock.used,
                inviteQuota: store.getInvitePoolStatus(mCtx.codes, { includeUnlockedKeys: true }),
              },
              { 'cache-control': 'private, no-store' }
            );
          }
          return sendJson(req, res, 401, { error: 'gate_required', message: '邀请码已失效或过期' }, { 'cache-control': 'private, no-store' });
        }

        // Phase 3 (Post-payment verification for newly charged uncached items only; auto-refund on 404 / blacklist / free short quote)
        const newlySet = new Set(resUnlock.newlyUnlockedKeys || []);
        const unknownCharged = chargeCandidates.filter((c) => !c.isLocalKnown && newlySet.has(c.docKey));
        const refundedKeys = [];
        let singleVerifyErr = null;
        if (unknownCharged.length > 0) {
          let vCursor = 0;
          const workers = Array.from({ length: Math.min(2, unknownCharged.length) }, async () => {
            while (vCursor < unknownCharged.length) {
              const t = unknownCharged[vCursor++];
              try {
                if (t.kind === 'article') {
                  const doc = await getArticle(t.id);
                  if (isFreeShortQuoteObj(doc)) {
                    rememberBoundedId(knownQuoteCandidateIds, doc.id);
                    refundedKeys.push(t.docKey);
                    freeQuoteKeys.push(t.docKey);
                  } else if (doc && doc.title) {
                    store.updateUnlockedItemTitle(mCtx.codes, t.docKey, doc.title);
                  }
                } else if (t.kind === 'post') {
                  const doc = await getPost(t.id);
                  const realTitle = String(doc.conception || `${doc.author || '练笔'}的作品` || '').trim();
                  if (realTitle) store.updateUnlockedItemTitle(mCtx.codes, t.docKey, realTitle);
                } else if (t.kind === 'topic') {
                  const doc = await getTopic(t.id);
                  const realTitle = String(doc.tags ? `作文题 · ${doc.tags}` : '').trim();
                  if (realTitle) store.updateUnlockedItemTitle(mCtx.codes, t.docKey, realTitle);
                } else if (t.kind === 'flashcard') {
                  const fcId = Number(t.id);
                  if (!Number.isFinite(fcId) || fcId <= 0) {
                    const e404 = new Error('not_found');
                    e404.code = 404;
                    throw e404;
                  }
                  const fc = await getFeedWithCache(`fc:${fcId}`, () =>
                    auth.callUpstreamH5('/api/content/flashCard/collection', {
                      method: 'POST',
                      body: { id: fcId },
                      priority: false,
                    })
                  );
                  const hasCards =
                    fc &&
                    ((Array.isArray(fc) && fc.length > 0) ||
                      (Array.isArray(fc.list) && fc.list.length > 0) ||
                      (Array.isArray(fc.cardList) && fc.cardList.length > 0) ||
                      fc.id ||
                      fc.title ||
                      fc.name);
                  if (!hasCards) {
                    const e404 = new Error('not_found');
                    e404.code = 404;
                    throw e404;
                  }
                  const fcTitle = String(fc.title || fc.name || '').trim();
                  if (fcTitle) store.updateUnlockedItemTitle(mCtx.codes, t.docKey, `速记闪卡 · ${fcTitle}`);
                }
              } catch (err) {
                refundedKeys.push(t.docKey);
                if (singleMode) singleVerifyErr = err;
              }
            }
          });
          await Promise.all(workers);
        }

        let finalCharged = resUnlock.charged;
        let finalNewly = resUnlock.newlyUnlockedKeys || [];
        let finalQuota = resUnlock.quota;
        if (refundedKeys.length > 0) {
          const refundedSet = new Set(refundedKeys);
          store.refundInviteUnlockedItems(mCtx.codes, refundedKeys);
          finalNewly = finalNewly.filter((k) => !refundedSet.has(k));
          finalCharged = Math.max(0, finalCharged - refundedSet.size);
          finalQuota = store.getInvitePoolStatus(mCtx.codes, { includeUnlockedKeys: true });
        }

        if (singleVerifyErr && finalNewly.length === 0 && freeQuoteKeys.length === 0) {
          const safe = sanitizeError(singleVerifyErr);
          return sendJson(req, res, safe.status, safe.body, { 'cache-control': 'private, no-store' });
        }

        if (finalCharged > 0) {
          const allocSummary = (resUnlock.allocations || []).map((a) => `${a.code}:-${a.count}`).join(',');
          store.logAudit({
            ip,
            actor: 'visitor',
            event: 'invite_post_unlocked',
            path: p,
            status: 200,
            detail: `${allocSummary || mCtx.code} [${finalNewly.slice(0, 6).join(',')}]`,
          });
        }
        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            metered: true,
            charged: finalCharged,
            allocations: resUnlock.allocations || [],
            newlyUnlockedKeys: finalNewly,
            freeQuoteKeys,
            inviteQuota: finalQuota,
          },
          { 'cache-control': 'private, no-store' }
        );
      }

      const exp = settings.exposure || {};
      const requireFeature = (key) => {
        if (!exp[key]) {
          const err = new Error('feature_disabled');
          err.code = 403;
          throw err;
        }
      };

      // --- Daily & Home ---
      if (p === '/api/v1/home-init') {
        requireFeature('home_daily');
        const wantFresh = q.get('fresh') === '1';
        const { todayCn, forceSync } = computeDailySyncRefresh(wantFresh);
        const [daily, extracts, hot] = await Promise.all([
          getFeedWithCache(
            'daily',
            () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }),
            { ttlSec: 900, forceSyncRefresh: forceSync }
          ).catch(() => null),
          getFeedWithCache(
            'daily:extracts',
            () => auth.callUpstreamH5('/api/content/dailyExtracts/list', { method: 'POST', body: {} }),
            { ttlSec: 1800, forceSyncRefresh: forceSync }
          ).catch(() => []),
          getFeedWithCache(
            'daily:hot:1:12',
            () => auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: 1, pageSize: 12 } }),
            { ttlSec: 1200, forceSyncRefresh: forceSync }
          ).catch(() => ({ hasMore: false, list: [] })),
        ]);
        hydrateDailySentenceIdsFromCache();
        let finalDaily = daily;
        let isLocalFallback = false;
        if (!finalDaily) {
          const archived = store.listArchive({ kind: 'article', limit: 12 });
          const hits = Array.isArray(archived && archived.hits) ? archived.hits : [];
          if (hits.length > 0) {
            const toCard = (row) => ({
              id: row.item_id,
              title: row.title || '本地归档素材',
              subtitle: row.subtitle || row.snippet || '',
              author: row.author || '纸条归档',
              coverPic: row.cover_pic || '',
              cardTitle: '本地归档',
            });
            const cards = hits.map(toCard);
            finalDaily = sanitizeOut({
              _localFallback: true,
              scheduleList: [
                {
                  scheduleDate: Date.now(),
                  themeArticle: cards[0],
                  hotArticleList: cards.slice(1),
                },
              ],
            });
            isLocalFallback = true;
          }
        }
        const postLatestDs = getLatestDailyScheduleDateStr(finalDaily);
        const cacheHdr =
          isLocalFallback || wantFresh || (postLatestDs && postLatestDs < todayCn)
            ? { 'cache-control': 'private, no-store' }
            : feedHdr(120, 300);
        return sendJson(
          req,
          res,
          200,
          { daily: wrapFeed(finalDaily), extracts: Array.isArray(extracts) ? extracts : [], hot: wrapFeed(hot) },
          cacheHdr
        );
      }
      if (p === '/api/v1/daily/stream') {
        requireFeature('home_daily');
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 6, 24);
        const data = await getFeedWithCache(
          `daily:stream:${pageNum}:${pageSize}`,
          async () => {
            const items = [];
            let hasMore = false;
            // 1. Paginate dailyRecommend/getHots
            try {
              const hot = await auth.callUpstreamH5('/api/content/dailyRecommend/getHots', {
                method: 'GET',
                params: { pageNum, pageSize },
              });
              if (hot && Array.isArray(hot.list)) {
                for (const row of hot.list) {
                  const a = row.article || row;
                  if (a && a.id) items.push(a);
                }
                if (hot.hasMore && hot.list.length > 0) hasMore = true;
              }
            } catch {}

            // 2. From page 2 onward, seamlessly weave in historical monthly learningGuide articles walking backwards
            if (pageNum >= 2) {
              const nowCn = toChinaDateStr(Date.now());
              const [cy, cm] = nowCn.split('-').map(Number);
              const mOffset = pageNum - 2;
              const dt = new Date(Date.UTC(cy || 2026, (cm || 1) - 1 - mOffset, 1));
              const ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
              if (ym >= '2020-01') {
                try {
                  const lg = await auth.callUpstreamH5('/api/content/learningGuide/list', {
                    method: 'GET',
                    params: { month: ym },
                  });
                  for (const day of (lg && lg.dateList) || []) {
                    const ds = toChinaDateStr(day.date);
                    for (const a of day.articleList || []) {
                      if (a && a.id) items.push({ ...a, _streamDate: ds });
                    }
                  }
                  if ((lg && lg.dateList && lg.dateList.length) || ym > '2021-01') hasMore = true;
                } catch {}
              }
            }

            const seen = new Set();
            const dedup = items.filter((a) => {
              const id = String(a.id);
              if (seen.has(id)) return false;
              seen.add(id);
              return true;
            });
            return { page: pageNum, hasMore: hasMore || dedup.length >= 6, list: dedup };
          },
          { ttlSec: 1800 }
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 600));
      }
      if (p === '/api/v1/daily') {
        requireFeature('home_daily');
        const wantFresh = q.get('fresh') === '1';
        const { todayCn, forceSync } = computeDailySyncRefresh(wantFresh);
        const data = await getFeedWithCache(
          'daily',
          () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }),
          { ttlSec: 900, forceSyncRefresh: forceSync }
        );
        hydrateDailySentenceIdsFromCache();
        const postLatestDs = getLatestDailyScheduleDateStr(data);
        const hdr = wantFresh || (postLatestDs && postLatestDs < todayCn) ? { 'cache-control': 'private, no-store' } : feedHdr(120, 300);
        return sendJson(req, res, 200, wrapFeed(data), hdr);
      }
      if (p === '/api/v1/daily/by-date') {
        requireFeature('home_daily');
        const date = String(q.get('date') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return sendJson(req, res, 400, { error: 'bad_param', message: '日期格式应为 YYYY-MM-DD' });
        }
        const todayCn = toChinaDateStr(Date.now());
        if (date === todayCn) {
          const { forceSync } = computeDailySyncRefresh(q.get('fresh') === '1');
          if (forceSync) {
            await getFeedWithCache(
              'daily',
              () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }),
              { ttlSec: 900, forceSyncRefresh: true }
            ).catch(() => null);
            hydrateDailySentenceIdsFromCache();
          }
        }
        // Check 6-day cached schedule first (matching Asia/Shanghai UTC+8 calendar day!)
        const dailyHit = store.getFeedCache('daily', true);
        if (dailyHit.hit && dailyHit.data && Array.isArray(dailyHit.data.scheduleList)) {
          const matched = dailyHit.data.scheduleList.find((d) => toChinaDateStr(d.scheduleDate) === date);
          if (matched) {
            return sendJson(
              req,
              res,
              200,
              wrapFeed(sanitizeOut({ ...matched, date, source: 'daily' })),
              date === todayCn ? { 'cache-control': 'private, no-store' } : feedHdr(300, 600)
            );
          }
        }
        const data = await getFeedWithCache(
          `daily:date:${date}`,
          async () => {
            const raw = await auth.callUpstreamH5('/api/content/learningCalendar/contentList', {
              method: 'POST',
              body: { date },
            });
            let articles = (Array.isArray(raw) ? raw : []).map((row) => row.article || row).filter((a) => a && a.id);
            if (!articles.length) {
              // Fallback: check learningGuide/list for that month
              const month = date.slice(0, 7);
              let endDate = '';
              for (let page = 0; page < 3; page++) {
                const lg = await auth.callUpstreamH5('/api/content/learningGuide/list', {
                  method: 'GET',
                  params: endDate ? { month, endDate } : { month },
                });
                const dayMatch = ((lg && lg.dateList) || []).find((d) => toChinaDateStr(d.date) === date);
                if (dayMatch && Array.isArray(dayMatch.articleList) && dayMatch.articleList.length) {
                  articles = dayMatch.articleList;
                  break;
                }
                if (!lg || !lg.hasMore || !lg.endDate || lg.endDate === endDate || String(lg.endDate) < date) break;
                endDate = String(lg.endDate);
              }
            }
            return {
              date,
              scheduleDate: Date.parse(`${date}T00:00:00+08:00`),
              source: 'calendar',
              themeArticle: articles[0] || null,
              hotArticleList: articles.slice(1),
              sentenceArticle: null,
              totalCount: articles.length,
            };
          },
          { ttlSec: date === todayCn ? 120 : 86400, forceSyncRefresh: date === todayCn }
        );
        return sendJson(req, res, 200, wrapFeed(data), date === todayCn ? { 'cache-control': 'private, no-store' } : feedHdr(600, 1800));
      }
      if (p === '/api/v1/daily/hot') {
        requireFeature('home_daily');
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 10, 1, 40);
        const data = await getFeedWithCache(`daily:hot:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum, pageSize } })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(120, 300));
      }
      if (p === '/api/v1/daily/extracts') {
        requireFeature('home_daily');
        const data = await getFeedWithCache('daily:extracts', () => auth.callUpstreamH5('/api/content/dailyExtracts/list', { method: 'POST', body: {} }));
        return sendJson(req, res, 200, data);
      }

      // --- Discover & Channels ---
      if (p === '/api/v1/discover/feed') {
        requireFeature('discover');
        const channel = String(q.get('channel') || 'featured').trim();
        const page = clampInt(q.get('page'), 1, 1, 200);
        const size = clampInt(q.get('size'), 18, 6, 30);
        const grade = String(q.get('grade') || '2').trim();
        const cacheKey = `disc:feed:${channel}:p${page}:s${size}:g${grade}`;

        const data = await getFeedWithCache(
          cacheKey,
          async () => {
            const rawList = [];
            let topCollections = null;
            let hasMore = false;

            const pushItems = (arr) => {
              for (const row of Array.isArray(arr) ? arr : []) {
                const a = (row && row.article) || row;
                if (a && a.id) rawList.push(a);
              }
            };

            if (channel === 'featured') {
              if (page === 1) {
                const [rq, sk, hot, cols] = await Promise.all([
                  getFeedWithCache('fw:list:realQuestion', () => auth.callUpstreamH5('/api/content/kingkong/realQuestion', { method: 'GET', params: {} }), { ttlSec: 3600 }).catch(() => []),
                  getFeedWithCache('fw:list:skill', () => auth.callUpstreamH5('/api/content/kingkong/skill', { method: 'GET', params: {} }), { ttlSec: 3600 }).catch(() => []),
                  getFeedWithCache('daily:hot:1:16', () => auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: 1, pageSize: 16 } }), { ttlSec: 1200 }).catch(() => null),
                  getFeedWithCache('col:discover', () => auth.callUpstreamH5('/api/content/collection/discoveryCollectionList', { method: 'GET', params: {} }), { ttlSec: 3600 }).catch(() => null),
                ]);
                pushItems(hot && hot.list);
                pushItems(rq);
                pushItems(sk);
                topCollections = ((cols && cols.discoveryCollection) || []).slice(0, 14);
                hasMore = true;
              } else {
                const matCodes = ['currentAffairs', 'character', 'media'];
                const mCode = matCodes[(page - 2) % matCodes.length];
                const mPage = Math.floor((page - 2) / matCodes.length) + 1;
                const [hot, mat] = await Promise.all([
                  auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: page, pageSize: 10 } }).catch(() => null),
                  auth.callUpstreamH5('/api/content/kingkong/materialArticleContentList', { method: 'GET', params: { requestCode: mCode, pageNum: mPage, pageSize: 10 } }).catch(() => []),
                ]);
                pushItems(hot && hot.list);
                pushItems(mat);
                hasMore = rawList.length >= 4;
              }
            } else if (channel === 'character' || channel === 'currentAffairs' || channel === 'media') {
              const mat = await auth.callUpstreamH5('/api/content/kingkong/materialArticleContentList', {
                method: 'GET',
                params: { requestCode: channel, pageNum: page, pageSize: size },
              });
              pushItems(mat);
              hasMore = rawList.length >= 6;
            } else if (channel === 'quote') {
              const [mat, srch] = await Promise.all([
                auth.callUpstreamH5('/api/content/kingkong/materialArticleContentList', { method: 'GET', params: { requestCode: 'classicShortSentence', pageNum: page, pageSize: 10 } }).catch(() => []),
                auth.callUpstreamH5('/api/content/article/search', { method: 'POST', body: { word: '句子素材', type: 2, pageNum: page, pageSize: 8 } }).catch(() => null),
              ]);
              const srchList = (srch && srch.list) || [];
              const matList = Array.isArray(mat) ? mat : [];
              // Interleave illustrated quote-collection articles with classic short quotes
              const maxLen = Math.max(srchList.length, matList.length);
              for (let i = 0; i < maxLen; i++) {
                if (srchList[i]) pushItems([srchList[i]]);
                if (matList[i]) pushItems([matList[i]]);
              }
              hasMore = rawList.length >= 6;
            } else if (channel === 'fanwen') {
              const kw = grade === '1' ? '中考范文' : grade === '3' ? '小学作文' : '高考范文';
              const srch = await auth.callUpstreamH5('/api/content/article/search', {
                method: 'POST',
                body: { word: kw, type: 2, pageNum: page, pageSize: size },
              }).catch(() => null);
              if (page === 1) {
                const comp = await getFeedWithCache('fw:list:composition', () => auth.callUpstreamH5('/api/content/kingkong/composition', { method: 'GET', params: {} }), { ttlSec: 3600 }).catch(() => []);
                // Place illustrated search essays first, then mix in kingkong compositions
                pushItems(srch && srch.list);
                pushItems(comp);
              } else {
                pushItems(srch && srch.list);
              }
              hasMore = Boolean(srch && Array.isArray(srch.list) && srch.list.length >= 6);
            } else if (channel === 'realQuestion' || channel === 'skill') {
              const kw = channel === 'realQuestion' ? (grade === '1' ? '中考真题' : '高考真题') : '写作技法';
              if (page === 1) {
                const [kk, srch] = await Promise.all([
                  getFeedWithCache(`fw:list:${channel}`, () => auth.callUpstreamH5(`/api/content/kingkong/${channel}`, { method: 'GET', params: {} }), { ttlSec: 3600 }).catch(() => []),
                  auth.callUpstreamH5('/api/content/article/search', { method: 'POST', body: { word: kw, type: 2, pageNum: 1, pageSize: 10 } }).catch(() => null),
                ]);
                pushItems(kk);
                pushItems(srch && srch.list);
                hasMore = true;
              } else {
                const srch = await auth.callUpstreamH5('/api/content/article/search', {
                  method: 'POST',
                  body: { word: kw, type: 2, pageNum: page, pageSize: size },
                }).catch(() => null);
                pushItems(srch && srch.list);
                hasMore = Boolean(srch && Array.isArray(srch.list) && srch.list.length >= 6);
              }
            }

            const seen = new Set();
            const list = rawList.filter((a) => {
              const id = String(a.id);
              if (seen.has(id)) return false;
              seen.add(id);
              return true;
            });
            // On featured/fanwen/realQuestion/skill, float illustrated cards above text-only cards
            if (channel !== 'quote') {
              list.sort((a, b) => Number(Boolean(b.coverPic)) - Number(Boolean(a.coverPic)));
            }
            return { channel, page, hasMore, list, ...(topCollections ? { topCollections } : {}) };
          },
          { ttlSec: 1800 }
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 600));
      }
      if (p === '/api/v1/discover') {
        requireFeature('discover');
        const data = await getFeedWithCache('discover', async () => {
          const [channels, searchPage, materialTabs] = await Promise.all([
            auth.callUpstreamH5('/api/content/channel/homePageList', { method: 'GET', params: {} }),
            auth.callUpstreamH5('/api/content/searchPage', { method: 'GET', params: {} }),
            auth.callUpstreamH5('/api/content/kingkong/materialTabs', { method: 'GET', params: {} }),
          ]);
          return { channels: (channels && channels.list) || channels, searchPage, materialTabs };
        });
        return sendJson(req, res, 200, data, feedHdr(300, 1800));
      }

      // --- Fanwen ---
      if (p === '/api/v1/fanwen') {
        requireFeature('fanwen');
        const filter = String(q.get('filter') || '2');
        const pageNo = String(q.get('page') || '1');
        const tabId = String(q.get('tabId') || '-1');
        const grade = String(q.get('grade') || '').trim();
        if (grade === '3') {
          const data = await getFeedWithCache(`fw:g3:${pageNo}`, async () => {
            const resSearch = await auth.callUpstreamH5('/api/content/modelSource/searchV2', {
              method: 'GET',
              params: { word: '小学', pageNum: Number(pageNo), pageSize: 12 },
            });
            const list = (resSearch && resSearch.list) || [];
            const hasMore = Boolean(resSearch && (resSearch.hasMore || Number(resSearch.pageNum || 1) < Number(resSearch.pages || 1)));
            return { tabId, grade: '3', pageData: { hasMore, list } };
          });
          return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
        }
        const params = { tabId, filter, pageNo };
        if (grade === '1' || grade === '2') params.grade = grade;
        const cacheKey = `fw:${tabId}:${filter}:${pageNo}:g${grade || 'def'}`;
        const data = await getFeedWithCache(cacheKey, () =>
          auth.callUpstreamNative('/content/modelSource/compositeQuery', { params, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
      }
      if (p === '/api/v1/fanwen/tabs') {
        requireFeature('fanwen');
        const data = await getFeedWithCache('fw:tabs', () => auth.callUpstreamH5('/api/content/kingkong/materialTabs', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, feedHdr(600, 3600));
      }
      if (p === '/api/v1/fanwen/list') {
        requireFeature('fanwen');
        const source = String(q.get('source') || 'composition');
        const map = {
          composition: '/api/content/kingkong/composition',
          realQuestion: '/api/content/kingkong/realQuestion',
          skill: '/api/content/kingkong/skill',
        };
        const apiPath = map[source];
        if (!apiPath) return sendJson(req, res, 400, { error: 'bad_source' });
        const data = await getFeedWithCache(`fw:list:${source}`, () => auth.callUpstreamH5(apiPath, { method: 'GET', params: {} }));
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
      }
      if (p === '/api/v1/fanwen/material') {
        requireFeature('discover');
        const requestCode = String(q.get('requestCode') || 'classicShortSentence');
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 1, 40);
        const data = await getFeedWithCache(`fw:mat:${requestCode}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/kingkong/materialArticleContentList', { method: 'GET', params: { requestCode, pageNum, pageSize } })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
      }
      if (p === '/api/v1/fanwen/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 1, 40);
        const data = await getFeedWithCache(`fw:s:${word}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/modelSource/searchV2', { method: 'GET', params: { word, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 900));
      }

      // --- Search (Upstream + Local Archive Instant Search) ---
      if (p === '/api/v1/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const type = clampInt(q.get('type'), 2, 0, 20);
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 1, 40);
        const data = await getFeedWithCache(`s:${word}:${type}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/article/search', { method: 'POST', body: { word, type, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 900));
      }
      if (p === '/api/v1/search3') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const type = clampInt(q.get('type'), 2, 0, 20);
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 1, 40);
        const data = await getFeedWithCache(`s3:${word}:${type}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/composite/search3', { method: 'GET', params: { word, type, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 900));
      }
      if (p === '/api/v1/posts/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 12, 1, 40);
        const data = await getFeedWithCache(`ps:${word}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/paragraph/search3', { method: 'GET', params: { word, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(180, 900));
      }
      if (p === '/api/v1/archive/search') {
        requireFeature('local_archive_search');
        const kw = String(q.get('q') || q.get('word') || '').trim();
        const kind = String(q.get('kind') || '').trim();
        if (!kw) {
          const listOut = store.listArchive({
            kind,
            limit: q.get('limit') || 20,
            offset: q.get('offset') || 0,
            meteredUnlockedSet: mCtx.metered ? mCtx.unlockedSet : null,
          });
          return sendJson(req, res, 200, wrapFeed(sanitizeOut(listOut)), feedHdr(60, 180));
        }
        const out = store.searchArchive(kw, {
          kind,
          limit: q.get('limit') || 20,
          offset: q.get('offset') || 0,
          meteredUnlockedSet: mCtx.metered ? mCtx.unlockedSet : null,
        });
        return sendJson(req, res, 200, wrapFeed(sanitizeOut({ ok: true, ...out })), feedHdr(60, 180));
      }
      if (p === '/api/v1/archive/recent') {
        requireFeature('local_archive_search');
        const listOut = store.listArchive({
          kind: q.get('kind') || '',
          limit: q.get('limit') || 24,
          offset: q.get('offset') || 0,
          meteredUnlockedSet: mCtx.metered ? mCtx.unlockedSet : null,
        });
        return sendJson(req, res, 200, wrapFeed(sanitizeOut(listOut)), feedHdr(60, 180));
      }
      if (p === '/api/v1/search/facets' && req.method === 'GET') {
        if (!exp.search && !exp.local_archive_search) requireFeature('search');
        return sendJson(req, res, 200, { ok: true, ...store.getSearchFacets() }, apiCacheHeaders(settings, 60, 300));
      }
      if (p === '/api/v1/search/advanced' && (req.method === 'POST' || req.method === 'GET')) {
        const rawSpec =
          req.method === 'POST'
            ? await readJsonBody(req)
            : {
                q: q.get('q') || q.get('word') || '',
                source: q.get('source') || 'hybrid',
                sort: q.get('sort') || 'relevance',
                page: Number(q.get('page') || 1),
                size: Number(q.get('size') || 24),
              };
        const spec = normalizeAdvancedSpec(rawSpec || {});
        if (spec.regexError) {
          return sendJson(req, res, 400, {
            error: spec.regexError,
            message: spec.regexError === 'regex_unsafe_quantifier' ? '正则表达式包含不安全的嵌套量词，请简化后再试' : '正则表达式语法有误，请检查',
          });
        }

        const t0 = Date.now();
        let effectiveSource = spec.source;
        if (spec.archivedOnly || settings.offlineOnly || !exp.search) {
          effectiveSource = 'local';
        }
        if (effectiveSource === 'local') {
          requireFeature('local_archive_search');
        } else {
          requireFeature('search');
          if (effectiveSource === 'hybrid' && !exp.local_archive_search) {
            effectiveSource = 'online';
          }
        }

        // Synthesize upstream seed word even when user only sets author/region/year/category/genre filters
        const seedParts = [
          ...spec.exactPhrases,
          ...spec.mustWords,
          ...spec.generalWords,
          ...spec.titleWords,
          ...spec.bodyWords,
          ...spec.anyWords.slice(0, 2),
          ...spec.authors.slice(0, 1),
          ...spec.regions.slice(0, 1),
          ...spec.examYears.slice(0, 1),
          ...spec.categories.slice(0, 1),
          ...spec.genres.slice(0, 1),
        ].filter(Boolean);
        const seedWord = [...new Set(seedParts)].slice(0, 3).join(' ').trim();

        if (!seedWord && !spec.ids.length && effectiveSource !== 'local') {
          if (exp.local_archive_search) effectiveSource = 'local';
        }

        const candidateMap = new Map(); // uid -> { item, fullBody }

        const mergeCandidate = (item, fullBody = '') => {
          if (!item || !item.id || !item.kind) return;
          if (store.isIdBlacklisted(item.kind, item.id)) return;
          const uid = `${item.kind}:${item.id}`;
          const prev = candidateMap.get(uid);
          if (!prev) {
            candidateMap.set(uid, { item, fullBody: fullBody || item.snippet || '' });
            return;
          }
          const a = prev.item;
          const cats = [...new Set([...(a.categories || []), ...(item.categories || [])])];
          const merged = {
            ...a,
            title: a.title || item.title,
            subtitle: a.subtitle || item.subtitle,
            author: a.author && a.author !== '纸条君' ? a.author : item.author || a.author,
            coverPic: a.coverPic || item.coverPic,
            categories: cats,
            grades: a.grades || item.grades,
            snippet: (a.snippet || '').length >= (item.snippet || '').length ? a.snippet : item.snippet,
            wordCount: Math.max(a.wordCount || 0, item.wordCount || 0),
            dateTs: a.dateTs || item.dateTs || 0,
            archivedAt: Math.max(a.archivedAt || 0, item.archivedAt || 0),
            isArchived: Boolean(a.isArchived || item.isArchived),
            hasCover: Boolean(a.hasCover || item.hasCover),
            hasImages: Boolean(a.hasImages || item.hasImages),
            hasNotes: Boolean(a.hasNotes || item.hasNotes),
            hasAudio: Boolean(a.hasAudio || item.hasAudio),
            isQuote: Boolean(a.isQuote || item.isQuote),
            isModelEssay: Boolean(a.isModelEssay || item.isModelEssay),
            hotScore: Math.max(a.hotScore || 0, item.hotScore || 0),
            praiseCount: Math.max(a.praiseCount || 0, item.praiseCount || 0),
            collectCount: Math.max(a.collectCount || 0, item.collectCount || 0),
            exampleNum: Math.max(a.exampleNum || 0, item.exampleNum || 0),
            score: Math.max(a.score || 0, item.score || 0),
          };
          const bestBody = (prev.fullBody || '').length >= (fullBody || '').length ? prev.fullBody : fullBody;
          candidateMap.set(uid, { item: merged, fullBody: bestBody });
        };

        const enrichFromLocal = (item, rawBody = '') => {
          const doc = store.docs.get(`${item.kind}:${item.id}`);
          if (!doc) return { item, fullBody: rawBody || item.snippet || '' };
          return {
            item: {
              ...item,
              author: item.author || doc.author,
              coverPic: item.coverPic || doc.cover_pic,
              categories: [...new Set([...(item.categories || []), ...(doc.tags_list || [])])],
              grades: item.grades || doc.grades || '',
              wordCount: Math.max(item.wordCount || 0, doc.word_count || 0),
              dateTs: item.dateTs || doc.source_ts || 0,
              archivedAt: doc.archived_at || 0,
              isArchived: true,
              hasCover: Boolean(item.hasCover || doc.has_cover),
              hasImages: Boolean(item.hasImages || doc.has_images),
              hasNotes: Boolean(item.hasNotes || doc.has_notes),
              hasAudio: Boolean(item.hasAudio || doc.has_audio),
              isQuote: Boolean(doc.is_quote),
              isModelEssay: Boolean(item.isModelEssay || doc.is_model_essay),
              hotScore: Math.max(item.hotScore || 0, doc.hot_score || 0),
              praiseCount: Math.max(item.praiseCount || 0, doc.praise_count || 0),
              collectCount: Math.max(item.collectCount || 0, doc.collect_count || 0),
            },
            fullBody: doc.plain_text || rawBody || item.snippet || '',
          };
        };

        const normalizeUpstreamRow = (row, channel, idx) => {
          const baseScore = Math.max(1, 32 - idx * 0.65);
          if (channel === 'fanwen' && row && row.topic && row.topic.id) {
            const t = row.topic;
            const cats = extractTagsList(t.tags || '作文真题', t);
            const topicText = String(t.topic || '');
            return enrichFromLocal(
              {
                uid: `topic:${t.id}`,
                kind: 'topic',
                subKind: 'topic',
                id: String(t.id),
                title: `作文题 · ${t.tags || t.id}`,
                subtitle: topicText.slice(0, 120),
                author: '纸条题库',
                coverPic: '',
                categories: cats,
                grades: String(t.grades || ''),
                snippet: topicText.slice(0, 180),
                wordCount: topicText.replace(/\s+/g, '').length,
                dateTs: 0,
                archivedAt: 0,
                isArchived: false,
                hasCover: false,
                hasImages: false,
                hasNotes: false,
                hasAudio: false,
                isQuote: false,
                isModelEssay: false,
                hotScore: Number(t.exampleNum || 1) * 100,
                praiseCount: 0,
                collectCount: 0,
                exampleNum: Number(t.exampleNum || 1),
                score: baseScore,
              },
              topicText
            );
          }

          if (channel === 'post' || (row && (row.paragraph || row.conception !== undefined || row.praiseCount !== undefined))) {
            const pObj = (row && row.paragraph) || row;
            if (!pObj || !pObj.id) return null;
            const contentText = String(pObj.content || pObj.htmlContent || '').replace(/<[^>]+>/g, '').trim();
            const title = pObj.conception || pObj.title || `${pObj.showName || pObj.author || '练笔'}的作品`;
            const cats = extractTagsList((pObj.circle && pObj.circle.name) || '练笔', pObj);
            const imgNum = Number(pObj.imgNum || (Array.isArray(pObj.images) ? pObj.images.length : 0)) || 0;
            const praise = Number(pObj.praiseCount || pObj.praise_count || 0) || 0;
            const collect = Number(pObj.collectCount || pObj.collect_count || 0) || 0;
            return enrichFromLocal(
              {
                uid: `post:${pObj.id}`,
                kind: 'post',
                subKind: 'post',
                id: String(pObj.id),
                title,
                subtitle: (pObj.circle && pObj.circle.name) || '',
                author: pObj.showName || pObj.show_name || pObj.author || '匿名',
                coverPic: '',
                categories: cats,
                grades: '',
                snippet: contentText.slice(0, 180),
                wordCount: contentText.replace(/\s+/g, '').length,
                dateTs: Number(pObj.createTime || pObj.fistPublishTime || 0) || 0,
                archivedAt: 0,
                isArchived: false,
                hasCover: false,
                hasImages: imgNum > 0,
                hasNotes: false,
                hasAudio: false,
                isQuote: false,
                isModelEssay: false,
                hotScore: Math.max(praise, collect),
                praiseCount: praise,
                collectCount: collect,
                exampleNum: 0,
                score: baseScore,
              },
              contentText
            );
          }

          const a = (row && row.article) || row;
          if (!a || !a.id) return null;
          const cover = a.coverPic || a.cover_pic || a.impressionPic || '';
          const rawContent = String(a.content || '').replace(/<[^>]+>/g, '').trim();
          const cats = extractTagsList('', a);
          const parsedT = parseQuoteTitle(a.title || '', { coverPic: cover, wordCount: Number(a.wordCount || 0) });
          const looksQuoteCat = Boolean(
            !cover &&
              (parsedT.isQuote ||
                channel === 'quote' ||
                /句子|名言|金句/.test(String(a.primaryHomeContentCategory || a.categoryName || '')))
          );
          const isModel = Boolean(
            channel === 'fanwen' ||
              a.isModelEssay ||
              cats.some((c) => /范文|议论文|记叙文/.test(c))
          );
          const readNum = Number(a.readCount || a.readNum || 0) || 0;
          const concern = Number(a.concernCount || 0) || 0;
          const rawBodyLen = rawContent.replace(/\s+/g, '').length;
          const estWords =
            Number(a.wordCount || 0) ||
            rawBodyLen ||
            (parsedT.isQuote ? (parsedT.inlineText || String(a.title || '')).length : 0);
          const isQuote = Boolean(
            !isModel &&
              isFreeShortQuoteObj({
                ...a,
                coverPic: cover,
                isModelEssay: isModel ? 1 : 0,
                text: rawContent,
                wordCount: estWords,
              })
          );
          const subKind = isQuote || looksQuoteCat ? 'quote' : isModel ? 'fanwen' : 'article';
          return enrichFromLocal(
            {
              uid: `article:${a.id}`,
              kind: 'article',
              subKind,
              id: String(a.id),
              title: String(a.title || ''),
              subtitle: String(a.subtitle || ''),
              author: String(a.author || '纸条君'),
              coverPic: cover,
              categories: cats,
              grades: String(a.grades || a.articleLevel || ''),
              snippet: rawContent.slice(0, 180) || String(a.subtitle || ''),
              wordCount: estWords,
              dateTs: Number(a.date || a.onlineTime || a.createTime || 0) || 0,
              archivedAt: 0,
              isArchived: false,
              hasCover: Boolean(cover),
              hasImages: Boolean(cover),
              hasNotes: false,
              hasAudio: false,
              isQuote,
              isModelEssay: isModel,
              hotScore: Math.max(readNum, concern),
              praiseCount: concern,
              collectCount: concern,
              exampleNum: 0,
              score: baseScore + (channel === 'composite' ? 4 : 0),
            },
            rawContent
          );
        };

        // 1. Local SQLite archive pool (in 'local' or 'hybrid' mode)
        if (effectiveSource === 'local' || effectiveSource === 'hybrid') {
          const localRes = store.advancedSearchArchive(
            { ...spec, page: 1, size: 500 },
            { meteredUnlockedSet: mCtx.metered ? mCtx.unlockedSet : null }
          );
          for (const h of localRes.allHits || localRes.hits || []) {
            const doc = store.docs.get(h.uid);
            mergeCandidate(h, doc ? doc.plain_text : h.snippet);
          }
        }

        // 2. Direct ID fetch when user explicitly queries id:xxxx in online/hybrid mode
        //    (block arbitrary unpurchased upstream ID probing for metered visitors)
        if (spec.ids.length > 0 && effectiveSource !== 'local') {
          await Promise.all(
            spec.ids.slice(0, 5).map(async (targetId) => {
              if (store.docs.has(`article:${targetId}`) || store.docs.has(`post:${targetId}`) || store.docs.has(`topic:${targetId}`)) {
                return;
              }
              if (mCtx.metered && !mCtx.unlockedSet.has(`article:${targetId}`)) {
                return;
              }
              try {
                const art = await getArticle(targetId);
                if (art && art.id) {
                  const enriched = normalizeUpstreamRow(art, 'material', 0);
                  if (enriched) mergeCandidate({ ...enriched.item, score: 100 }, art.text || enriched.fullBody);
                }
              } catch {}
            })
          );
        }

        // 3. Bounded upstream multi-channel fan-out when online/hybrid & seedWord present
        if ((effectiveSource === 'online' || effectiveSource === 'hybrid') && seedWord) {
          let allowOnlineFanout = true;
          if (mCtx.metered) {
            const advRl = security.checkRateLimit(`adv_search:${ip}`, 15, 60 * 1000);
            if (!advRl.ok) allowOnlineFanout = false;
          }
          if (allowOnlineFanout) {
            const wantAll = spec.kinds.length === 0;
            const maxUpPage = mCtx.metered ? 1 : Math.min(Math.max(1, spec.page), 2);
            const upPriority = !mCtx.metered;
            const taskFns = [];
            const fetchPageList = async (ch, fn) => {
              try {
                const resObj = await fn();
                const arr = (resObj && resObj.list) || [];
                arr.forEach((row, idx) => {
                  const norm = normalizeUpstreamRow(row, ch, idx);
                  if (norm) mergeCandidate(norm.item, norm.fullBody);
                });
              } catch {}
            };

            for (let upPage = 1; upPage <= maxUpPage; upPage++) {
              const pNo = upPage;
              if (wantAll || spec.kinds.includes('article') || spec.kinds.includes('quote')) {
                taskFns.push(() =>
                  fetchPageList('composite', () =>
                    getFeedWithCache(`adv:s3:${seedWord}:${pNo}`, () =>
                      auth.callUpstreamH5('/api/content/composite/search3', {
                        method: 'GET',
                        params: { word: seedWord, type: 2, pageNum: pNo, pageSize: 24 },
                        priority: upPriority,
                      })
                    )
                  )
                );
              }
              if (wantAll || spec.kinds.includes('article')) {
                taskFns.push(() =>
                  fetchPageList('material', () =>
                    getFeedWithCache(`adv:mat:${seedWord}:${pNo}`, () =>
                      auth.callUpstreamH5('/api/content/article/search', {
                        method: 'POST',
                        body: { word: seedWord, type: 2, pageNum: pNo, pageSize: 24 },
                        priority: upPriority,
                      })
                    )
                  )
                );
              }
              if (wantAll || spec.kinds.includes('quote')) {
                taskFns.push(() =>
                  fetchPageList('quote', () =>
                    getFeedWithCache(`adv:quo:${seedWord}:${pNo}`, () =>
                      auth.callUpstreamH5('/api/content/article/search', {
                        method: 'POST',
                        body: { word: seedWord, type: 1, pageNum: pNo, pageSize: 20 },
                        priority: upPriority,
                      })
                    )
                  )
                );
              }
              if (wantAll || spec.kinds.includes('fanwen') || spec.kinds.includes('topic')) {
                taskFns.push(() =>
                  fetchPageList('fanwen', () =>
                    getFeedWithCache(`adv:fw:${seedWord}:${pNo}`, () =>
                      auth.callUpstreamH5('/api/content/modelSource/searchV2', {
                        method: 'GET',
                        params: { word: seedWord, pageNum: pNo, pageSize: 24 },
                        priority: upPriority,
                      })
                    )
                  )
                );
              }
              if (wantAll || spec.kinds.includes('post')) {
                taskFns.push(() =>
                  fetchPageList('post', () =>
                    getFeedWithCache(`adv:post:${seedWord}:${pNo}`, () =>
                      auth.callUpstreamH5('/api/content/paragraph/search3', {
                        method: 'GET',
                        params: { word: seedWord, pageNum: pNo, pageSize: 20 },
                        priority: upPriority,
                      })
                    )
                  )
                );
              }
            }
            // Bound upstream fan-out concurrency to prevent burst throttling
            let cursor = 0;
            const workerCount = Math.min(mCtx.metered ? 2 : 3, taskFns.length);
            await Promise.all(
              Array.from({ length: workerCount }, async () => {
                while (cursor < taskFns.length) {
                  const fn = taskFns[cursor++];
                  await fn();
                }
              })
            );
          }
        }

        // 4. Unified complex filter + sort + paginate (block body/regex oracle against unpurchased items in metered mode)
        const matched = [];
        for (const { item, fullBody } of candidateMap.values()) {
          const lockedForMetered =
            mCtx.metered &&
            !(item.kind === 'article' && (item.isQuote || isFreeShortQuoteObj(item))) &&
            !mCtx.unlockedSet.has(item.uid);
          const evalBody = lockedForMetered
            ? `${item.title || ''} ${item.subtitle || ''} ${String(fullBody || '').slice(0, 48)}`
            : fullBody;
          if (!evaluateAdvancedFilter(item, evalBody, spec)) continue;
          matched.push(item);
        }
        const sorted = sortSearchHits(matched, spec.sort);
        const off = (spec.page - 1) * spec.size;
        const pageList = wrapFeed(sanitizeOut(sorted.slice(off, off + spec.size)));

        return sendJson(
          req,
          res,
          200,
          {
            ok: true,
            total: sorted.length,
            page: spec.page,
            size: spec.size,
            hasMore: off + spec.size < sorted.length,
            sourceUsed: effectiveSource,
            seedWord,
            took: Date.now() - t0,
            list: pageList,
          },
          feedHdr(30, 120)
        );
      }

      // --- Articles & Audio (exports run 100% client-side; authoritative metered invite enforcement with zero upstream pre-fetch) ---
      const mArt = p.match(/^\/api\/v1\/article\/([^/]+)(\/(audio))?$/);
      if (mArt) {
        requireFeature('article_detail');
        const id = decodeURIComponent(mArt[1]);
        const sub = mArt[3];
        const { numeric } = resolveNumericId(id);
        if (sub === 'audio') {
          if (!exp.audio_tts && !exp.single_download && !exp.batch_download) {
            requireFeature('audio_tts');
          }
          if (mCtx.metered) {
            if (store.isIdBlacklisted('article', numeric)) {
              return sendJson(req, res, 404, { error: 'not_found', message: '内容不存在或已下线' });
            }
            hydrateDailySentenceIdsFromCache();
            let allowed = mCtx.unlockedSet.has(`article:${numeric}`) || knownSentenceIds.has(numeric);
            if (!allowed) {
              const cachedArt = store.getArchiveDoc('article', numeric);
              if (cachedArt && isFreeShortQuoteObj(cachedArt)) {
                allowed = true;
              }
            }
            if (!allowed) {
              return sendJson(
                req,
                res,
                402,
                {
                  error: 'post_locked',
                  message: '请先购买本帖访问权后再收听或下载官方音频',
                  locked: true,
                  kind: 'article',
                  id: numeric,
                  quota: store.getInvitePoolStatus(mCtx.codes),
                },
                { 'cache-control': 'private, no-store' }
              );
            }
            const audio = await getArticleAudio(numeric);
            if (audio && audio.available && audio.url) {
              const sig = signAudioAccess(numeric, audio.url);
              return sendJson(
                req,
                res,
                200,
                {
                  ...audio,
                  url: `/api/v1/audio-stream?url=${encodeURIComponent(audio.url)}&aid=${encodeURIComponent(numeric)}&sig=${encodeURIComponent(sig)}`,
                },
                { 'cache-control': 'private, no-store' }
              );
            }
            return sendJson(req, res, 200, audio, { 'cache-control': 'private, no-store' });
          }
          return sendJson(req, res, 200, await getArticleAudio(id), apiCacheHeaders(settings, 600, 3600));
        }

        if (mCtx.metered) {
          if (store.isIdBlacklisted('article', numeric)) {
            return sendJson(req, res, 404, { error: 'not_found', message: '内容不存在或已下线' });
          }
          hydrateDailySentenceIdsFromCache();
          const isUnlocked = mCtx.unlockedSet.has(`article:${numeric}`);
          const isDailySentence = knownSentenceIds.has(numeric);
          if (!isUnlocked && !isDailySentence) {
            const cachedDoc = store.getArchiveDoc('article', numeric);
            if (cachedDoc) {
              assertTextNotBlacklisted([cachedDoc.title, cachedDoc.subtitle, cachedDoc.text]);
              if (!isFreeShortQuoteObj(cachedDoc)) {
                return sendJson(
                  req,
                  res,
                  402,
                  {
                    error: 'post_locked',
                    message: '该帖需消耗 1 篇浏览额度购买访问权后查看',
                    locked: true,
                    kind: 'article',
                    id: String(cachedDoc.id || numeric),
                    meta: {
                      id: String(cachedDoc.id || numeric),
                      title: cachedDoc.title || '',
                      subtitle: cachedDoc.subtitle || '',
                      author: cachedDoc.author || '纸条君',
                      date: cachedDoc.date || 0,
                      coverPic: cachedDoc.coverPic || '',
                      categories: cachedDoc.categories || { primary: [], secondary: [] },
                      grades: cachedDoc.grades || '',
                      wordCount: Number(cachedDoc.wordCount || 0),
                    },
                    quota: store.getInvitePoolStatus(mCtx.codes),
                  },
                  { 'cache-control': 'private, no-store' }
                );
              }
            } else if (!knownQuoteCandidateIds.has(numeric)) {
              // Unknown uncached & unpurchased article: reject locally with ZERO upstream VIP requests!
              return sendJson(
                req,
                res,
                402,
                {
                  error: 'post_locked',
                  message: '该帖需消耗 1 篇浏览额度购买访问权后查看',
                  locked: true,
                  kind: 'article',
                  id: String(numeric),
                  meta: {
                    id: String(numeric),
                    title: '',
                    subtitle: '',
                    author: '纸条君',
                    date: 0,
                    coverPic: '',
                    categories: { primary: [], secondary: [] },
                    grades: '',
                    wordCount: 0,
                  },
                  quota: store.getInvitePoolStatus(mCtx.codes),
                },
                { 'cache-control': 'private, no-store' }
              );
            }
          }
          const detail = await getArticle(id);
          const isFree = isDailySentence || isFreeShortQuoteObj(detail);
          if (!isFree && !isUnlocked) {
            knownQuoteCandidateIds.delete(numeric);
            return sendJson(
              req,
              res,
              402,
              {
                error: 'post_locked',
                message: '该帖需消耗 1 篇浏览额度购买访问权后查看',
                locked: true,
                kind: 'article',
                id: String(detail.id),
                meta: {
                  id: String(detail.id),
                  title: detail.title || '',
                  subtitle: detail.subtitle || '',
                  author: detail.author || '纸条君',
                  date: detail.date || 0,
                  coverPic: detail.coverPic || '',
                  categories: detail.categories || { primary: [], secondary: [] },
                  grades: detail.grades || '',
                  wordCount: Number(detail.wordCount || 0),
                },
                quota: store.getInvitePoolStatus(mCtx.codes),
              },
              { 'cache-control': 'private, no-store' }
            );
          }
          return sendJson(
            req,
            res,
            200,
            { ...detail, _access: { unlocked: isUnlocked, freeQuote: isFree } },
            { 'cache-control': 'private, no-store' }
          );
        }
        const detail = await getArticle(id);
        return sendJson(req, res, 200, detail, apiCacheHeaders(settings, 300, 900));
      }

      // --- Community Posts & Comments (Read-Only; zero upstream pre-fetch when locked) ---
      const mPost = p.match(/^\/api\/v1\/post\/([^/]+)(\/(comments))?$/);
      if (mPost) {
        requireFeature('post_detail');
        const pid = decodeURIComponent(mPost[1]);
        const sub = mPost[3];
        if (sub === 'comments') {
          requireFeature('comments_readonly');
          if (mCtx.metered && !mCtx.unlockedSet.has(`post:${pid}`)) {
            return sendJson(
              req,
              res,
              402,
              {
                error: 'post_locked',
                message: '请先购买该练笔帖访问权后再查看评论',
                locked: true,
                kind: 'post',
                id: pid,
                quota: store.getInvitePoolStatus(mCtx.codes),
              },
              { 'cache-control': 'private, no-store' }
            );
          }
          const pageNum = clampInt(q.get('page'), 1, 1, 200);
          const data = await getFeedWithCache(`post:cmt:${pid}:${pageNum}`, () =>
            auth.callUpstreamH5('/api/behavior/comment/list', { method: 'POST', body: { paragraphId: Number(pid), pageNum, pageSize: 20 } })
          );
          return sendJson(req, res, 200, data, feedHdr(180, 900));
        }
        if (mCtx.metered && !mCtx.unlockedSet.has(`post:${pid}`)) {
          if (store.isIdBlacklisted('post', pid)) {
            return sendJson(req, res, 404, { error: 'not_found', message: '内容不存在或已下线' });
          }
          const cachedPost = store.getArchiveDoc('post', pid);
          if (cachedPost) {
            assertTextNotBlacklisted([cachedPost.conception, cachedPost.text, cachedPost.content, cachedPost.author]);
          }
          return sendJson(
            req,
            res,
            402,
            {
              error: 'post_locked',
              message: '该练笔帖需消耗 1 篇浏览额度购买访问权后查看',
              locked: true,
              kind: 'post',
              id: String((cachedPost && cachedPost.id) || pid),
              meta: {
                id: String((cachedPost && cachedPost.id) || pid),
                author: (cachedPost && cachedPost.author) || '纸条社区',
                conception: (cachedPost && cachedPost.conception) || '',
                circle: (cachedPost && cachedPost.circle) || null,
                createTime: (cachedPost && cachedPost.createTime) || 0,
                wordCount: cachedPost ? String(cachedPost.text || '').replace(/\s+/g, '').length : 0,
              },
              quota: store.getInvitePoolStatus(mCtx.codes),
            },
            { 'cache-control': 'private, no-store' }
          );
        }
        const post = await getPost(pid);
        return sendJson(req, res, 200, post, feedHdr(300, 900));
      }

      // --- Exam Topics (zero upstream pre-fetch when locked) ---
      const mTop = p.match(/^\/api\/v1\/topic\/(\d+)$/);
      if (mTop) {
        requireFeature('topic_detail');
        const tid = mTop[1];
        if (mCtx.metered && !mCtx.unlockedSet.has(`topic:${tid}`)) {
          if (store.isIdBlacklisted('topic', tid)) {
            return sendJson(req, res, 404, { error: 'not_found', message: '内容不存在或已下线' });
          }
          const cachedTopic = store.getArchiveDoc('topic', tid);
          if (cachedTopic) {
            assertTextNotBlacklisted([cachedTopic.tags, cachedTopic.topic, cachedTopic.aiAnalysis]);
          }
          return sendJson(
            req,
            res,
            402,
            {
              error: 'post_locked',
              message: '该真题解析与范文需消耗 1 篇浏览额度购买访问权后查看',
              locked: true,
              kind: 'topic',
              id: String((cachedTopic && cachedTopic.id) || tid),
              meta: {
                id: String((cachedTopic && cachedTopic.id) || tid),
                tags: (cachedTopic && cachedTopic.tags) || '',
                grades: (cachedTopic && cachedTopic.grades) || '',
                topic: cachedTopic ? truncPreview(cachedTopic.topic || '', 140) : '',
                exampleNum: cachedTopic
                  ? (Array.isArray(cachedTopic.linkArticles) ? cachedTopic.linkArticles.length : 0) || (cachedTopic.aiExample ? 1 : 0)
                  : 0,
              },
              quota: store.getInvitePoolStatus(mCtx.codes),
            },
            { 'cache-control': 'private, no-store' }
          );
        }
        const topic = await getTopic(tid);
        return sendJson(req, res, 200, topic, feedHdr(300, 900));
      }

      // --- Collections, Monthly, Plans, Learning Guide, Flashcards ---
      if (p === '/api/v1/collections') {
        requireFeature('collections');
        const categoryId = String(q.get('categoryId') || '1');
        const data = await getFeedWithCache(`col:rec:${categoryId}`, () =>
          auth.callUpstreamH5('/api/content/collection/recommendList', { method: 'GET', params: { pageNum: 1, pageSize: 100, categoryId } })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }
      if (p === '/api/v1/collections/categories') {
        requireFeature('collections');
        const grade = q.get('grade');
        if (grade && /^[123]$/.test(grade)) {
          const data = await getFeedWithCache(`col:cat:g:${grade}`, () =>
            auth.callUpstreamH5('/api/content/collection/category', { method: 'GET', params: { grade: Number(grade) } })
          );
          return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
        }
        const data = await getFeedWithCache('col:cat:all', () => auth.callUpstreamH5('/api/content/collection/categoryList', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
      }
      if (p === '/api/v1/collections/discover') {
        requireFeature('collections');
        const data = await getFeedWithCache('col:discover', () => auth.callUpstreamH5('/api/content/collection/discoveryCollectionList', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }
      const mCol = p.match(/^\/api\/v1\/collections\/(\d+|[A-Za-z0-9]{6,})(\/contents)?$/);
      if (mCol) {
        requireFeature('collections');
        const { numeric } = resolveNumericId(mCol[1]);
        if (store.isIdBlacklisted('collection', numeric)) return sendJson(req, res, 404, { error: 'not_found' });
        if (mCol[2]) {
          const pageNo = String(q.get('page') || '1');
          const data = await getFeedWithCache(`col:c:${numeric}:${pageNo}`, () =>
            auth.callUpstreamH5('/api/content/seminar/getSeminarContentList', { method: 'GET', params: { seminarId: numeric, pageNo }, priority: true })
          );
          return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
        }
        const data = await getFeedWithCache(`col:d:${numeric}`, () =>
          auth.callUpstreamH5('/api/content/seminar/getSeminarDetailNoContentList', { method: 'GET', params: { seminarId: numeric }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }

      if (p === '/api/v1/monthly/list') {
        requireFeature('monthly');
        const gParam = String(q.get('grade') || settings.defaultGrade || '2');
        const fetchFlatGrade = async (gNum, gradeTag) => {
          const raw = await auth.callUpstreamH5('/api/content/monthly/listByGrade', { method: 'GET', params: { grade: gNum } });
          const out = [];
          for (const x of Array.isArray(raw) ? raw : [raw]) {
            if (x && Array.isArray(x.monthlyList)) {
              for (const m of x.monthlyList) out.push({ ...m, year: x.year, ...(gradeTag ? { gradeTag } : {}) });
            } else if (x && (x.id || x.name)) {
              out.push({ ...x, ...(gradeTag ? { gradeTag } : {}) });
            }
          }
          return out;
        };
        if (gParam === 'all') {
          const data = await getFeedWithCache('mon:flat:all', async () => {
            const [g2, g1, g3] = await Promise.all([
              fetchFlatGrade(2, '高中').catch(() => []),
              fetchFlatGrade(1, '初中').catch(() => []),
              fetchFlatGrade(3, '小学').catch(() => []),
            ]);
            const seen = new Set();
            const merged = [...g2, ...g1, ...g3].filter((m) => {
              const k = String(m.id);
              if (seen.has(k)) return false;
              seen.add(k);
              return true;
            });
            merged.sort((a, b) => Number(b.updateTime || 0) - Number(a.updateTime || 0));
            return { grade: 'all', total: merged.length, list: merged };
          });
          return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
        }
        const grade = /^[123]$/.test(gParam) ? Number(gParam) : 2;
        const data = await getFeedWithCache(`mon:flat:${grade}`, async () => {
          const list = await fetchFlatGrade(grade, grade === 2 ? '高中' : grade === 1 ? '初中' : '小学');
          return { grade, total: list.length, list };
        });
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
      }
      const mMon = p.match(/^\/api\/v1\/monthly\/(\d+)$/);
      if (mMon) {
        requireFeature('monthly');
        const id = Number(mMon[1]);
        const data = await getFeedWithCache(`mon:info:${id}`, () =>
          auth.callUpstreamH5('/api/content/monthly/monthlyInfo', { method: 'GET', params: { monthlyId: id }, priority: true })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(600, 3600));
      }

      if (p === '/api/v1/plans') {
        requireFeature('plans');
        const data = await getFeedWithCache('plans', () => auth.callUpstreamH5('/api/content/stagePlan/getStagePlanList', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, feedHdr(600, 3600));
      }
      if (p === '/api/v1/learning-guide') {
        if (!exp.home_daily && !exp.plans) requireFeature('home_daily');
        const month = String(q.get('month') || toChinaDateStr(Date.now()).slice(0, 7));
        const endDate = String(q.get('endDate') || '').trim();
        const params = endDate ? { month, endDate } : { month };
        const data = await getFeedWithCache(`lg:${month}:${endDate || 'head'}`, () =>
          auth.callUpstreamH5('/api/content/learningGuide/list', { method: 'GET', params })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(300, 1800));
      }

      if (p === '/api/v1/flashcards') {
        requireFeature('flashcards');
        const data = await getFeedWithCache('fc:list', () =>
          auth.callUpstreamH5('/api/content/flashCard/collection/list', { method: 'GET', params: { pageNo: 1, pageSize: 30 } })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(600, 3600));
      }
      const mFc = p.match(/^\/api\/v1\/flashcards\/(\d+)$/);
      if (mFc) {
        requireFeature('flashcards');
        const id = Number(mFc[1]);
        if (mCtx.metered && !mCtx.unlockedSet.has(`flashcard:${id}`)) {
          return sendJson(
            req,
            res,
            402,
            {
              error: 'post_locked',
              message: '该速记闪卡合集需消耗 1 篇浏览额度购买访问权后查看',
              locked: true,
              kind: 'flashcard',
              id: String(id),
              quota: store.getInvitePoolStatus(mCtx.codes),
            },
            { 'cache-control': 'private, no-store' }
          );
        }
        const data = await getFeedWithCache(`fc:${id}`, () =>
          auth.callUpstreamH5('/api/content/flashCard/collection', { method: 'POST', body: { id }, priority: !mCtx.metered })
        );
        return sendJson(req, res, 200, data, feedHdr(600, 3600));
      }

      // --- Extracted Inline Article Images (Edge-Cacheable Immutable .jpg/.png/.webp) ---
      const mInline = p.match(/^\/api\/v1\/media\/inline\/([a-f0-9]{40})\.(jpg|png|webp|gif)$/);
      if (mInline && (req.method === 'GET' || req.method === 'HEAD')) {
        const fname = `${mInline[1]}.${mInline[2]}`;
        const lruKey = `inl:${fname}`;
        const etag = `"inl-${mInline[1]}"`;
        const cacheControl =
          settings.gateMode === 'open'
            ? 'public, max-age=31536000, s-maxage=31536000, immutable'
            : 'private, max-age=31536000, immutable';
        const mediaCsp = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'none'; script-src 'none'";
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, {
            etag,
            'cache-control': cacheControl,
            'content-security-policy': mediaCsp,
            'access-control-allow-origin': '*',
            'referrer-policy': 'no-referrer',
          });
          return res.end();
        }
        let item = mediaHotGet(lruKey);
        if (!item) {
          const pending = pendingInlineWrites.get(fname);
          if (pending) {
            item = { buffer: pending.buffer, contentType: pending.contentType, etag };
          }
        }
        if (!item) {
          const fpath = path.join(INLINE_MEDIA_DIR, fname);
          try {
            const buf = await fs.promises.readFile(fpath);
            const mime = (INLINE_MIME_MAP[mInline[2]] && INLINE_MIME_MAP[mInline[2]].mime) || 'image/jpeg';
            item = { buffer: buf, contentType: mime, etag };
            mediaHotSet(lruKey, item);
          } catch {
            return sendJson(req, res, 404, { error: 'media_not_found' });
          }
        }
        res.writeHead(200, {
          'content-type': item.contentType,
          'content-length': item.buffer.length,
          etag,
          'cache-control': cacheControl,
          'content-security-policy': mediaCsp,
          'access-control-allow-origin': '*',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') return res.end();
        return res.end(item.buffer);
      }

      // --- Strictly Allowlisted Media Proxy (supports both /media-proxy and Edge-cacheable /media-proxy/img.webp) ---
      if ((p === '/api/v1/media-proxy' || /^\/api\/v1\/media-proxy\/[a-zA-Z0-9._-]+$/.test(p)) && (req.method === 'GET' || req.method === 'HEAD')) {
        const target = normalizeZhitiaoHttps(String(q.get('url') || '').trim());
        if (!isAllowedMediaUrl(target)) {
          return sendJson(req, res, 403, { error: 'media_host_not_allowed', message: '不允许代理该媒体域名' });
        }
        const hash = crypto.createHash('sha1').update(target).digest('hex');
        const etag = `"${hash}"`;
        const cacheControl =
          settings.gateMode === 'open'
            ? 'public, max-age=604800, s-maxage=604800, immutable'
            : 'private, max-age=604800, immutable';
        const mediaCsp = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'none'; script-src 'none'";
        const binFile = path.join(MEDIA_CACHE_DIR, hash + '.bin');
        if (req.headers['if-none-match'] === etag && fs.existsSync(binFile)) {
          res.writeHead(304, {
            etag,
            'cache-control': cacheControl,
            'content-security-policy': mediaCsp,
            'access-control-allow-origin': '*',
            'referrer-policy': 'no-referrer',
          });
          return res.end();
        }
        const media = await getCachedMedia(target);
        const safeMime = resolveSafeRasterMime(media.contentType, media.buffer);
        if (!safeMime || !/^image\/(?:jpeg|png|webp|gif|avif)$/i.test(safeMime)) {
          return sendJson(req, res, 415, { error: 'unsupported_media_type', message: '仅允许代理安全图片格式' });
        }
        res.writeHead(200, {
          'content-type': safeMime,
          'content-length': media.buffer.length,
          etag: media.etag || etag,
          'cache-control': cacheControl,
          'content-security-policy': mediaCsp,
          'access-control-allow-origin': '*',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') return res.end();
        return res.end(media.buffer);
      }

      // --- Stateless Streaming Official Audio Pass-Through (Zero Server Disk / Zero Buffer) ---
      if (p === '/api/v1/audio-stream' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!exp.audio_tts && !exp.single_download && !exp.batch_download) {
          requireFeature('audio_tts');
        }
        const target = normalizeZhitiaoHttps(String(q.get('url') || '').trim());
        if (!isAllowedAudioUrl(target)) {
          return sendJson(req, res, 403, { error: 'audio_host_not_allowed', message: '不允许代理该音频域名' });
        }
        if (mCtx.metered) {
          const aidParam = String(q.get('aid') || '').trim();
          const sigParam = String(q.get('sig') || '').trim();
          let allowedAudio = false;
          if (aidParam && sigParam && verifyAudioAccess(aidParam, target, sigParam)) {
            hydrateDailySentenceIdsFromCache();
            allowedAudio = mCtx.unlockedSet.has(`article:${aidParam}`) || knownSentenceIds.has(aidParam);
            if (!allowedAudio) {
              const cachedArt = store.getArchiveDoc('article', aidParam);
              if (cachedArt && isFreeShortQuoteObj(cachedArt)) allowedAudio = true;
            }
          } else {
            const mPathAid = target.match(/\/zhitiao-audio\/(\d+)\//i);
            if (mPathAid && mCtx.unlockedSet.has(`article:${mPathAid[1]}`)) {
              allowedAudio = true;
            }
          }
          if (!allowedAudio) {
            return sendJson(
              req,
              res,
              402,
              { error: 'post_locked', message: '请先购买该文章访问权后再收听或下载音频' },
              { 'cache-control': 'private, no-store' }
            );
          }
        }
        return await streamAudioPipe(req, res, target);
      }

      // --- Self-Use Only Routes (Physically 403 when disabled in Exposure Surface) ---
      if (p === '/api/v1/self/favorites') {
        requireFeature('owner_cloud_favorites');
        const pageNum = clampInt(q.get('page'), 1, 1, 200);
        const pageSize = clampInt(q.get('size'), 20, 1, 50);
        const data = await getFeedWithCache(`self:fav:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/defaultFolder/content', { method: 'GET', params: { pageNum, pageSize } })
        );
        return sendJson(req, res, 200, wrapFeed(data), feedHdr(60, 180));
      }
      if (p === '/api/v1/self/ai-config') {
        requireFeature('ai_tools');
        const data = await auth.callUpstreamH5('/api/behavior/aid/userConfig', { method: 'GET', params: {} });
        return sendJson(req, res, 200, sanitizePublicData(data, ownerUid(), ownerSalt()));
      }
      if (p === '/api/v1/self/ai-image' && req.method === 'POST') {
        requireFeature('ai_tools');
        const b = await readJsonBody(req);
        const userPrompt = String(b.userPrompt || b.prompt || '').trim();
        if (!userPrompt) return sendJson(req, res, 400, { error: 'missing_prompt' });
        const body = { userPrompt };
        if (b.styleId !== undefined) body.styleId = b.styleId;
        const data = await auth.callUpstreamH5('/api/behavior/aid/gen', { method: 'POST', body });
        return sendJson(req, res, 200, sanitizePublicData(data, ownerUid(), ownerSalt()));
      }

      return sendJson(req, res, 404, { error: 'not_found' });
    }

    // ==================== 4. STATIC ASSETS & SPA FALLBACK ====================
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p !== '/' && serveStaticFile(req, res, p.slice(1))) return;
      // Known SPA client routes serve index.html cleanly
      if (
        p === '/' ||
        /^\/(discover|library|search|study|article|post|topic|collection|monthly)(\/|$)/.test(p)
      ) {
        return serveSpaHtml(req, res);
      }
    }

    return sendJson(req, res, 404, { error: 'not_found' });
  } catch (e) {
    const safe = sanitizeError(e);
    if (safe.status >= 500) {
      console.error('[err]', p, e && e.message);
    }
    if (res.headersSent) {
      try { res.destroy(); } catch {}
      return;
    }
    try {
      return sendJson(req, res, safe.status, safe.body);
    } catch {
      try {
        res.writeHead(500);
        res.end();
      } catch {}
    }
  }
});

// Startup background warmer so first visitor over CF Tunnel hits warm SQLite cache in <2ms
function warmupHotFeeds() {
  const settings = store.getSettings();
  if (settings.offlineOnly || (!client.token && !auth.canAutoRefresh())) return;
  const tasks = [
    ['daily', () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }), 900],
    ['daily:extracts', () => auth.callUpstreamH5('/api/content/dailyExtracts/list', { method: 'POST', body: {} }), 1800],
    ['daily:hot:1:12', () => auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: 1, pageSize: 12 } }), 1200],
    ['col:discover', () => auth.callUpstreamH5('/api/content/collection/discoveryCollectionList', { method: 'GET', params: {} }), 3600],
    ['fw:list:realQuestion', () => auth.callUpstreamH5('/api/content/kingkong/realQuestion', { method: 'GET', params: {} }), 3600],
    ['fw:list:skill', () => auth.callUpstreamH5('/api/content/kingkong/skill', { method: 'GET', params: {} }), 3600],
  ];
  (async () => {
    try {
      const p = await auth.probe({ autoRefresh: true });
      if (!p.ok && !client.token) return;
    } catch {}
    for (const [k, fn, ttl] of tasks) {
      const hit = store.getFeedCache(k, false);
      if (hit.hit) continue;
      try {
        await getFeedWithCache(k, fn, { ttlSec: ttl });
      } catch {}
    }
  })();
}

function openSystemBrowser(targetUrl) {
  if (!/^https?:\/\/127\.0\.0\.1:\d+(?:\/[^\s"']*)?$/i.test(String(targetUrl || ''))) return;
  try {
    let child;
    if (process.platform === 'win32') {
      // Pass URL via stdin (never CLI args) to avoid exposing one-time tickets in process listings
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '$u=[Console]::In.ReadLine(); if ($u) { Start-Process -FilePath $u }'],
        { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }
      );
      if (child.stdin) child.stdin.end(String(targetUrl) + '\n');
    } else if (process.platform === 'darwin') {
      child = execFile('open', [targetUrl]);
    } else {
      child = execFile('xdg-open', [targetUrl]);
    }
    if (child && typeof child.unref === 'function') child.unref();
  } catch {}
}

function startServer() {
  const explicitNoOpen = process.argv.includes('--no-open') || process.env.ZT_AUTO_OPEN === '0';
  const autoOpen = !explicitNoOpen && (IS_SEA || process.argv.includes('--open') || process.env.ZT_AUTO_OPEN === '1');
  const isLauncher = IS_SEA ? !process.argv.includes('--quiet') : process.argv.includes('--launcher');
  if (isLauncher) {
    try { process.stdout.write('\x1b]0;纸条阅览器\x07'); } catch {}
    if (process.env.ZT_LAUNCHER_PRINTED_START !== '1') {
      console.log('  正在启动...');
    }
  }
  // Tune HTTP keep-alive for Cloudflare Tunnel (cloudflared pools persistent connections)
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 120000;

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      const probeReq = http.get(`http://127.0.0.1:${PORT}/api/v1/bootstrap`, { timeout: 2500 }, (resp) => {
        resp.resume();
        if (resp.statusCode === 200) {
          console.log(`  检测到纸条阅览器已在 http://127.0.0.1:${PORT} 运行。`);
          if (autoOpen) {
            console.log('  正在为你打开浏览器窗口...');
            openSystemBrowser(`http://127.0.0.1:${PORT}/`);
          }
          setTimeout(() => process.exit(0), 600);
          return;
        }
        console.error(`  端口 ${PORT} 已被其他程序占用，可通过环境变量 PORT=8788 指定其他端口后重试。`);
        process.exit(1);
      });
      probeReq.on('error', () => {
        console.error(`  端口 ${PORT} 已被其他程序占用，可通过环境变量 PORT=8788 指定其他端口后重试。`);
        process.exit(1);
      });
      return;
    }
    console.error('服务启动失败:', err && err.message ? err.message : err);
    process.exit(1);
  });

  server.listen(PORT, '0.0.0.0', () => {
    setTimeout(() => warmupHotFeeds(), 2500).unref();
    const v = vault.get();
    const st = store.archiveStats();
    const firstLoginUrl = vault.firstBootInfo
      ? `http://127.0.0.1:${PORT}${vault.firstBootInfo.adminPath}${vault.firstBootInfo.bootTicket ? `?ticket=${encodeURIComponent(vault.firstBootInfo.bootTicket)}` : ''}`
      : '';
    if (isLauncher) {
      const dataHint = IS_SEA
        ? `  数据目录: ${DATA_DIR}，请保证目录与该exe在同一目录下，不要删除！`
        : `  数据目录: ${DATA_DIR}，请勿删除此目录！`;
      console.log('  ======================================================');
      console.log(`  纸条阅览器前端已启动: http://127.0.0.1:${PORT} （按住ctrl点左键打开）`);
      console.log('  保持此窗口开启即可持续使用，关闭窗口即停止服务。');
      console.log(dataHint);
      console.log('  ======================================================');
      if (vault.firstBootInfo) {
        console.log(`  [首次启动初始凭据] 已写入: ${BOOTSTRAP_FILE}，后续可查看`);
        console.log(`  管理员入口: ${firstLoginUrl} （按住ctrl点左键打开，已自动开启，请进行设置后访问前端使用）`);
        console.log(`  管理员密码: ${vault.firstBootInfo.adminPassword}`);
        console.log('  ======================================================');
      }
    } else {
      console.log(`纸条文库网关已启动: http://127.0.0.1:${PORT}`);
      console.log(`  数据目录: ${DATA_DIR}`);
      console.log(`  归档库: ${st.total} 篇 / ${st.terms} 词项 (${Math.round(st.dbBytes / 1024)} KB)`);
      console.log(`  暴露面预设: ${store.getSettings().exposureProfile} | 门禁: ${store.getSettings().gateMode} | 离线模式: ${store.getSettings().offlineOnly}`);
      console.log(`  管理后台入口: http://127.0.0.1:${PORT}${v.adminPath} (访问模式: ${v.adminAccessMode})`);
      if (vault.firstBootInfo) {
        console.log('  ======================================================');
        console.log('  [首次启动初始凭据] 已写入:', BOOTSTRAP_FILE);
        console.log('  管理员入口:', firstLoginUrl);
        console.log('  管理员密码:', vault.firstBootInfo.adminPassword);
        console.log('  预设访客口令:', vault.firstBootInfo.visitorPasscode);
        console.log('  ======================================================');
      }
    }
    if (autoOpen) {
      const openUrl = firstLoginUrl || (!v.token ? `http://127.0.0.1:${PORT}${v.adminPath}` : `http://127.0.0.1:${PORT}/`);
      setTimeout(() => openSystemBrowser(openUrl), 400).unref();
    }
  });
}

if (require.main === module || IS_SEA) {
  startServer();
}

function gracefulExit(sig) {
  if (sig) console.log('[exit]', sig);
  try { store.close(); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => gracefulExit('SIGINT'));
process.on('SIGTERM', () => gracefulExit('SIGTERM'));

module.exports = { server, vault, store, auth, security, crawler, startServer };
