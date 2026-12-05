'use strict';
// Zhitiao Viewer gateway, persistent SQLite archive, and unified SPA server
// Zero external dependencies (Node >= 22 built-in node:sqlite, crypto, zlib, http/https)

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { URL } = require('url');

const { Vault, DATA_DIR, BOOTSTRAP_FILE, normalizeAdminPath } = require('./lib/vault');
const { ZhitiaoClient, buildAndroidWebViewUA, encodeUserId, decodeUserId, setThrottle, throttleInfo, coalesce, KEEP_ALIVE_AGENT } = require('./lib/zt');
const { NativeClient } = require('./lib/zt-native');
const { createAuth } = require('./lib/auth');
const { Store, EXPOSURE_PRESETS } = require('./lib/store');
const { sanitizePublicData, sanitizeError, isAllowedMediaUrl, normalizeZhitiaoHttps } = require('./lib/sanitizer');
const { SecurityGuard, getClientIp } = require('./lib/security');
const {
  htmlToText,
  stripEssayAnnotations,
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

const PUBLIC_DIR = path.join(__dirname, 'public');
const MEDIA_CACHE_DIR = path.join(DATA_DIR, 'media-cache');
const INLINE_MEDIA_DIR = path.join(DATA_DIR, 'inline-media');
const TMP_ZIP_DIR = path.join(DATA_DIR, 'tmp-zips');
for (const d of [DATA_DIR, MEDIA_CACHE_DIR, INLINE_MEDIA_DIR, TMP_ZIP_DIR]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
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
  manufactures: dp.manufactures || 'Xiaomi',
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

function fetchUrlBuffer(urlStr, maxBytes = 8 * 1024 * 1024) {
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
        timeout: 15000,
      },
      (resp) => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location && isAllowedMediaUrl(resp.headers.location)) {
          resp.resume();
          return fetchUrlBuffer(resp.headers.location, maxBytes).then(resolve, reject);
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

function getLocalCachedMediaSync(rawUrl) {
  const urlStr = normalizeZhitiaoHttps(String(rawUrl || '').trim());
  if (!isAllowedMediaUrl(urlStr)) return null;
  const hash = crypto.createHash('sha1').update(urlStr).digest('hex');
  const binFile = path.join(MEDIA_CACHE_DIR, hash + '.bin');
  const metaFile = path.join(MEDIA_CACHE_DIR, hash + '.json');
  if (fs.existsSync(binFile) && fs.existsSync(metaFile)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      return { buffer: fs.readFileSync(binFile), contentType: meta.contentType || 'image/jpeg', etag: `"${hash}"` };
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
        if (!mediaHotLru.has(lruKey)) {
          mediaHotSet(lruKey, { buffer: buf, contentType: info.mime, etag: `"inl-${sha1}"` });
        }
        if (!fs.existsSync(filePath)) {
          fs.promises.writeFile(filePath, buf).catch(() => {});
        }
        return `/api/v1/media/inline/${filename}`;
      } catch {
        return full;
      }
    }
  );
}

async function getCachedMedia(rawUrl) {
  const urlStr = normalizeZhitiaoHttps(String(rawUrl || '').trim());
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
    const nowMs = Date.now();
    if (nowMs - (mediaUtimeMark.get(hash) || 0) > 3600000) {
      mediaUtimeMark.set(hash, nowMs);
      const now = new Date(nowMs);
      fs.promises.utimes(binFile, now, now).catch(() => {});
    }
    const resObj = { buffer: buf, contentType: meta.contentType || 'image/jpeg', etag: `"${hash}"` };
    mediaHotSet(hash, resObj);
    return resObj;
  } catch {}

  return coalesce('media:' + hash, async () => {
    const r = await fetchUrlBuffer(urlStr);
    const resObj = { ...r, etag: `"${hash}"` };
    mediaHotSet(hash, resObj);
    Promise.all([
      fs.promises.writeFile(binFile, r.buffer),
      fs.promises.writeFile(metaFile, JSON.stringify({ contentType: r.contentType, ts: Date.now() })),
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

async function getFeedWithCache(cacheKey, fetcher, { ttlSec, offlineOnly } = {}) {
  const settings = store.getSettings();
  const isOffline = offlineOnly !== undefined ? offlineOnly : Boolean(settings.offlineOnly);
  const ttl = Math.max(Number(ttlSec || settings.cacheTtlSec || 1800), 600);

  // True Stale-While-Revalidate (SWR): serve warm/stale SQLite cache in <2ms and refresh silently in background!
  const hit = store.getFeedCache(cacheKey, true);
  if (hit.hit) {
    if (hit.stale && !isOffline) {
      coalesce('swr:' + cacheKey, async () => {
        const fresh = await fetcher();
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

  const fresh = await coalesce('feed:' + cacheKey, fetcher);
  const clean = sanitizePublicData(fresh, ownerUid(), ownerSalt());
  store.setFeedCache(cacheKey, clean, ttl);
  return store.filterBlacklisted(clean);
}

function normalizeArticle(raw, encodedId) {
  const contentHtml = extractInlineImagesFromHtml(raw.content || raw.contentHtml || '');
  const text = htmlToText(contentHtml, { markdown: false });
  return {
    id: String(raw.id),
    encodedId: encodedId || encodeUserId(String(raw.id)),
    title: raw.title || '',
    subtitle: raw.subtitle || '',
    author: raw.author || '纸条君',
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
      if (store.isTextBlacklisted(`${cachedDoc.title} ${cachedDoc.subtitle}`)) {
        const err = new Error('blacklisted');
        err.code = 404;
        throw err;
      }
      if (cachedDoc.contentHtml && cachedDoc.contentHtml.includes('data:image/')) {
        const slimHtml = extractInlineImagesFromHtml(cachedDoc.contentHtml);
        if (slimHtml !== cachedDoc.contentHtml) {
          cachedDoc.contentHtml = slimHtml;
          cachedDoc.contentLength = slimHtml.length;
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
          refererPath: `/web/shortPaper?articleId=${encodeURIComponent(encoded)}`,
          priority: true,
          retries: 1,
        });
        if (sRaw && (sRaw.id || sRaw.title || sRaw.content)) {
          raw = {
            ...sRaw,
            id: sRaw.id || numeric,
            title: String(sRaw.title || '').replace(/\|/g, ' '),
            author: sRaw.author || sRaw.provenanceName || '纸条君',
            content:
              sRaw.content ||
              `<p>${String(sRaw.title || '').replace(/\|/g, '<br>')}</p>${sRaw.subtitle ? `<p>${sRaw.subtitle}</p>` : ''}`,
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
  return store.filterBlacklisted(doc);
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
    if (cachedDoc) return sanitizeOut(cachedDoc);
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
  return store.filterBlacklisted(doc);
}

async function getTopic(topicId, { forceRefresh = false, offlineOnly } = {}) {
  const cleanId = String(topicId || '').trim();
  if (!forceRefresh) {
    const cachedDoc = store.getArchiveDoc('topic', cleanId);
    if (cachedDoc) return sanitizeOut(cachedDoc);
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
  return store.filterBlacklisted(doc);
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

// ---------- Async Batch Download Jobs (CF Tunnel 524-safe) ----------
const downloadJobs = new Map();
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
  const tmpZips = scanDirStats(TMP_ZIP_DIR);
  let dbBytes = 0;
  for (const fname of ['archive.sqlite', 'archive.sqlite-wal', 'archive.sqlite-shm']) {
    const full = path.join(DATA_DIR, fname);
    try {
      if (fs.existsSync(full)) dbBytes += fs.statSync(full).size;
    } catch {}
  }
  const feed = store.feedCacheStats();
  const settings = store.getSettings();
  return {
    mediaCacheBytes: media.bytes,
    mediaCacheFiles: Math.ceil(media.files / 2), // .bin + .json pairs
    tmpZipBytes: tmpZips.bytes,
    tmpZipFiles: tmpZips.files,
    dbBytes,
    totalCacheBytes: media.bytes + tmpZips.bytes,
    feedCacheTotal: feed.total,
    feedCacheExpired: feed.expired,
    autoCleanupEnabled: Boolean(settings.autoCleanupEnabled),
    cleanupIntervalHours: Number(settings.cleanupIntervalHours || 6),
    mediaCacheMaxMb: Number(settings.mediaCacheMaxMb || 300),
    mediaCacheMaxAgeDays: Number(settings.mediaCacheMaxAgeDays || 14),
    tempZipMaxAgeMin: Number(settings.tempZipMaxAgeMin || 30),
    lastCleanupAt: cleanupState.lastCleanupAt,
    lastReason: cleanupState.lastReason,
    lastFreedBytes: cleanupState.lastFreedBytes,
    lastSummary: cleanupState.lastSummary,
  };
}

function sweepTempZips(maxAgeMin = 30) {
  const cutoff = Date.now() - Math.max(5, Number(maxAgeMin || 30)) * 60 * 1000;
  let freedBytes = 0;
  let deletedTempZips = 0;
  for (const mapRef of [downloadJobs, adminExportJobs]) {
    for (const [id, job] of mapRef) {
      if (job.createdAt < cutoff) {
        if (job.zipPath && fs.existsSync(job.zipPath)) {
          try {
            freedBytes += fs.statSync(job.zipPath).size;
            fs.unlinkSync(job.zipPath);
            deletedTempZips++;
          } catch {}
        }
        mapRef.delete(id);
      }
    }
  }
  // Also sweep any orphaned zip files on disk from previous process runs
  try {
    for (const name of fs.readdirSync(TMP_ZIP_DIR)) {
      const full = path.join(TMP_ZIP_DIR, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs < cutoff) {
          freedBytes += st.size;
          fs.unlinkSync(full);
          deletedTempZips++;
        }
      } catch {}
    }
  } catch {}
  return { freedBytes, deletedTempZips };
}

function runCacheCleanup({ purgeAllMedia = false, purgeAllFeed = false, reason = 'scheduled' } = {}) {
  const settings = store.getSettings();
  const now = Date.now();
  let freedBytes = 0;
  let deletedMediaFiles = 0;

  // 1. Sweep expired temporary ZIP bundles
  const zipRes = sweepTempZips(settings.tempZipMaxAgeMin || 30);
  freedBytes += zipRes.freedBytes;

  // 2. Sweep media-cache by age & total size cap (LRU by mtime)
  const maxAgeMs = Math.max(1, Number(settings.mediaCacheMaxAgeDays || 14)) * 86400 * 1000;
  const maxBytes = Math.max(20, Number(settings.mediaCacheMaxMb || 300)) * 1024 * 1024;
  const entries = new Map(); // hash -> { bin, meta, size, mtimeMs }
  try {
    for (const name of fs.readdirSync(MEDIA_CACHE_DIR)) {
      const full = path.join(MEDIA_CACHE_DIR, name);
      const m = name.match(/^([a-f0-9]{40})\.(bin|json)$/);
      if (!m) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      const hash = m[1];
      const ext = m[2];
      let item = entries.get(hash);
      if (!item) {
        item = { hash, bin: '', meta: '', size: 0, mtimeMs: st.mtimeMs };
        entries.set(hash, item);
      }
      if (ext === 'bin') {
        item.bin = full;
        item.mtimeMs = st.mtimeMs;
      } else {
        item.meta = full;
      }
      item.size += st.size;
    }
  } catch {}

  const deletePair = (item) => {
    for (const f of [item.bin, item.meta]) {
      if (!f) continue;
      try {
        const s = fs.statSync(f).size;
        fs.unlinkSync(f);
        freedBytes += s;
      } catch {}
    }
    deletedMediaFiles++;
  };

  const survivors = [];
  let survivorBytes = 0;
  for (const item of entries.values()) {
    if (purgeAllMedia || now - item.mtimeMs > maxAgeMs || !item.bin) {
      deletePair(item);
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
      deletePair(item);
      survivorBytes -= item.size;
    }
  }

  // 3. Prune expired feed_cache, ip_bans & excess audit_logs (archive_docs untouched!)
  const dbRes = store.pruneMaintenance({
    auditLogMaxRows: settings.auditLogMaxRows || 2000,
    purgeAllFeed,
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

// Unified maintenance timer (every 5 min: sweep temp zips + run scheduled cache cleanup if due)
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
      htmlEntries.push({ kind: doc.kind, data, title });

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
    const readme = [
      `# ${bundleTitle}`,
      '',
      `- 导出时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
      `- 收录总数：${docs.length} 篇`,
      `- 包含格式：${fmts.join(', ')}`,
      `- 本地图片内嵌：${packedImgs.size ? `${imageMap.size} 张` : '未启用或暂无缓存'}`,
      '',
      '## 目录清单',
      '',
      ...htmlEntries.map((e, i) => `${i + 1}. [${e.kind}] ${e.title}`),
      '',
    ].join('\n');
    zipEntries.unshift({ name: '00_README_归档总目.md', data: readme });

    if (fmts.includes('html')) {
      const htmlSubset = htmlEntries.slice(0, 250);
      zipEntries.unshift({
        name: '00_全库离线合辑.html',
        data: buildStandaloneHtml(htmlSubset, { title: bundleTitle, imageMap }),
      });
    }
    if (fmts.includes('jsonl')) {
      zipEntries.push({ name: 'backup/archive_docs.jsonl', data: jsonlLines.join('\n') + '\n' });
      zipEntries.push({
        name: 'backup/manifest.json',
        data: JSON.stringify({ exportedAt: Date.now(), total: docs.length, formats: fmts, images: imageMap.size }, null, 2),
      });
    }

    const zipBuf = buildZip(zipEntries);
    const filename = `${bundleTitle}_${docs.length}篇.zip`;
    const zipPath = path.join(TMP_ZIP_DIR, `admin_${job.id}.zip`);
    fs.writeFileSync(zipPath, zipBuf);
    job.zipPath = zipPath;
    job.filename = filename;
    job.sizeBytes = zipBuf.length;
    job.status = 'done';
  } catch (e) {
    job.status = 'error';
    job.error = (e && e.message) || 'export_failed';
  }
}

async function runDownloadJob(job) {
  job.status = 'running';
  try {
    let targetItems = [];
    let bundleTitle = job.title || '纸条文库精选打包';

    if (job.scope === 'collection' && job.targetId) {
      const { numeric } = resolveNumericId(job.targetId);
      const detail = await getFeedWithCache(`col:d:${numeric}`, () =>
        auth.callUpstreamH5('/api/content/seminar/getSeminarDetailNoContentList', { method: 'GET', params: { seminarId: numeric } })
      );
      bundleTitle = (detail && detail.name) || `合集_${numeric}`;
      let pageNo = 1;
      let pages = 1;
      while (pageNo <= pages && pageNo <= 15) {
        const listData = await getFeedWithCache(`col:c:${numeric}:${pageNo}`, () =>
          auth.callUpstreamH5('/api/content/seminar/getSeminarContentList', { method: 'GET', params: { seminarId: numeric, pageNo: String(pageNo) } })
        );
        pages = Number((listData && listData.pages) || 1);
        for (const row of (listData && listData.list) || []) {
          const aid = (row.article && row.article.id) || row.id;
          if (aid) targetItems.push({ kind: 'article', id: String(aid) });
        }
        pageNo++;
      }
    } else if (job.scope === 'monthly' && job.targetId) {
      const info = await getFeedWithCache(`mon:info:${job.targetId}`, () =>
        auth.callUpstreamH5('/api/content/monthly/monthlyInfo', { method: 'GET', params: { monthlyId: Number(job.targetId) } })
      );
      bundleTitle = (info && info.name) || `月刊_${job.targetId}`;
      for (const a of (info && info.contentList) || []) {
        if (a && a.id) targetItems.push({ kind: 'article', id: String(a.id) });
      }
    } else if (Array.isArray(job.items)) {
      targetItems = job.items
        .filter((it) => it && it.id)
        .map((it) => ({ kind: ['article', 'post', 'topic'].includes(it.kind) ? it.kind : 'article', id: String(it.id) }));
    }

    // Deduplicate & cap at 60 items per job
    const seen = new Set();
    targetItems = targetItems
      .filter((it) => {
        const k = `${it.kind}:${it.id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 60);

    job.total = targetItems.length;
    if (!targetItems.length) throw new Error('empty_download_items');

    const fetchedEntries = [];
    const zipEntries = [];
    const imageMap = new Map(); // url -> relative path in zip (images/xxx.jpg)
    const downloadedImgUrls = new Set();

    for (let i = 0; i < targetItems.length; i++) {
      const it = targetItems[i];
      try {
        let data;
        if (it.kind === 'post') data = await getPost(it.id);
        else if (it.kind === 'topic') data = await getTopic(it.id);
        else data = await getArticle(it.id);

        const title =
          it.kind === 'post'
            ? data.conception || `${data.author || '练笔'}_${data.id}`
            : it.kind === 'topic'
            ? `作文题_${data.tags || data.id}`
            : data.title || `文章_${data.id}`;

        job.currentTitle = title;

        // Optionally bundle images into ./images/
        if (job.includeImages) {
          const urls = extractImageUrls(
            data.contentHtml || data.html || data.aiAnalysis || '',
            [data.coverPic, ...(data.images || [])].filter(Boolean)
          );
          for (const u of urls) {
            if (downloadedImgUrls.has(u) || !isAllowedMediaUrl(u)) continue;
            downloadedImgUrls.add(u);
            try {
              const media = await getCachedMedia(u);
              const h = crypto.createHash('sha1').update(u).digest('hex').slice(0, 12);
              const ext = extFromContentType(media.contentType, u);
              const rel = `images/${h}${ext}`;
              imageMap.set(u, rel);
              zipEntries.push({ name: rel, data: media.buffer });
            } catch {}
          }
        }

        const idxPrefix = String(i + 1).padStart(2, '0');
        const baseFile = `${idxPrefix}_${safeName(title)}`;
        fetchedEntries.push({ kind: it.kind, data, title, baseFile });

        const fmts = job.formats && job.formats.length ? job.formats : ['md', 'html'];
        if (fmts.includes('md')) {
          const md =
            it.kind === 'post'
              ? buildPostMarkdown(data, { imageMap })
              : it.kind === 'topic'
              ? buildTopicMarkdown(data, { imageMap })
              : buildMarkdown(data, data.contentHtml || '', { imageMap });
          zipEntries.push({ name: `${baseFile}.md`, data: md });
        }
        if (fmts.includes('txt')) {
          const txt =
            it.kind === 'post'
              ? buildPostTxt(data)
              : it.kind === 'topic'
              ? buildTopicTxt(data)
              : buildTxt(data, data.contentHtml || '');
          zipEntries.push({ name: `${baseFile}.txt`, data: txt });
        }
        if (fmts.includes('html')) {
          const singleHtml = buildStandaloneHtml([{ kind: it.kind, data }], { title, imageMap });
          zipEntries.push({ name: `${baseFile}.html`, data: singleHtml });
        }
      } catch {
        job.failed++;
      }
      job.done = i + 1;
    }

    // Add combined Anthology HTML & README index
    const readmeLines = [
      `# ${bundleTitle}`,
      '',
      `- 导出时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
      `- 收录篇数：${fetchedEntries.length} 篇`,
      '',
      '## 目录',
      '',
      ...fetchedEntries.map((e, i) => `${i + 1}. ${e.title}`),
      '',
    ];
    zipEntries.unshift({ name: '00_README.md', data: readmeLines.join('\n') });
    zipEntries.unshift({
      name: '00_合辑全文阅读.html',
      data: buildStandaloneHtml(fetchedEntries, { title: bundleTitle, imageMap }),
    });

    const zipBuf = buildZip(zipEntries);
    const filename = `${safeName(bundleTitle)}_${fetchedEntries.length}篇.zip`;
    const zipPath = path.join(TMP_ZIP_DIR, `${job.id}.zip`);
    fs.writeFileSync(zipPath, zipBuf);

    job.zipPath = zipPath;
    job.filename = filename;
    job.sizeBytes = zipBuf.length;
    job.status = 'done';
  } catch (e) {
    job.status = 'error';
    job.error = (e && e.message) || 'pack_failed';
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

function sendCompressed(req, res, code, buf, contentType, extraHeaders = {}) {
  const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || ''), 'utf8');
  const headers = {
    'content-type': contentType,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, X-Admin-Token, X-Visitor-Token',
    ...extraHeaders,
  };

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

function serveSpaHtml(req, res, { adminBase = '' } = {}) {
  let html = readIndexHtmlTemplate();
  if (!html) {
    return sendCompressed(
      req,
      res,
      200,
      '<!doctype html><meta charset="utf-8"><title>纸条文库</title><body style="font-family:sans-serif;padding:40px"><h2>前端尚未构建</h2><p>请在 <code>web/</code> 目录运行 <code>npm run build</code>。</p></body>',
      'text/html; charset=utf-8',
      { 'cache-control': 'no-store' }
    );
  }
  if (adminBase) {
    const script = `<script>window.__ZT_ADMIN_BASE__=${safeInlineJson(adminBase)};</script>`;
    html = html.replace('</head>', script + '</head>');
  } else {
    // Zero-RTT bootstrap & cached Home hydration directly in index.html over CF Tunnel!
    const settings = store.getSettings();
    const gateCheck = security.verifyVisitorRequest(req, settings);
    const bootObj = {
      gateMode: settings.gateMode,
      unlocked: gateCheck.ok,
      defaultGrade: settings.defaultGrade,
      offlineOnly: Boolean(settings.offlineOnly),
      mediaProxyDefault: Boolean(settings.mediaProxyDefault),
      siteTitle: settings.siteTitle,
      siteSubtitle: settings.siteSubtitle,
      exposure: settings.exposure,
    };
    let inject = `<script>window.__ZT_BOOTSTRAP__=${safeInlineJson(bootObj)};`;
    if (gateCheck.ok && settings.exposure && settings.exposure.home_daily) {
      const dHit = store.getFeedCache('daily', true);
      if (dHit.hit && dHit.data) {
        const exHit = store.getFeedCache('daily:extracts', true);
        const hHit = store.getFeedCache('daily:hot:1:12', true);
        const homeInit = {
          daily: sanitizeOut(dHit.data),
          extracts: exHit.hit && Array.isArray(exHit.data) ? sanitizeOut(exHit.data) : [],
          hot: hHit.hit && hHit.data ? sanitizeOut(hHit.data) : { hasMore: true, list: [] },
        };
        inject += `window.__ZT_HOME_INIT__=${safeInlineJson(homeInit)};`;
      }
    }
    inject += '</script>';
    html = html.replace('</head>', inject + '</head>');
  }
  return sendCompressed(req, res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store' });
}

function serveStaticFile(req, res, relPath) {
  const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, safeRel);
  if (!full.startsWith(PUBLIC_DIR)) return false;
  const isHashedAsset = safeRel.startsWith('assets' + path.sep) || safeRel.startsWith('assets/');
  let cached = isHashedAsset ? staticMemCache.get(full) : null;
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
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = u.pathname.replace(/\/+$/, '') || '/';
  const q = u.searchParams;
  const ip = getClientIp(req);

  try {
    if (req.method === 'OPTIONS') {
      return sendCompressed(req, res, 204, '', 'text/plain', {});
    }

    // Check IP ban first (except admin login from genuine localhost so admin cannot lock themselves out locally)
    if (store.isIpBanned(ip) && !p.startsWith('/api/admin')) {
      return sendJson(req, res, 403, { error: 'ip_banned', message: '访问受限' });
    }

    // ==================== 1. ADMIN ENTRY & ADMIN API ====================
    const activeAdminPath = vault.get().adminPath;
    if (p === activeAdminPath || p.startsWith(activeAdminPath + '/')) {
      if (!security.canAccessAdminEndpoint(req)) {
        return sendJson(req, res, 404, { error: 'not_found' });
      }
      return serveSpaHtml(req, res, { adminBase: activeAdminPath });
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
        if (!vault.verifyAdminPassword(b.password || '')) {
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
          const updated = store.updateSettings(b);
          const vPatch = {};
          let newAdminPath = vault.get().adminPath;
          if (b.adminAccessMode === 'public_stealth' || b.adminAccessMode === 'localhost_only') {
            vPatch.adminAccessMode = b.adminAccessMode;
          }
          if (typeof b.visitorPasscode === 'string' && b.visitorPasscode.trim().length >= 4) {
            vPatch.visitorPasscode = b.visitorPasscode.trim();
          }
          if (b.adminPath && b.adminPath !== vault.get().adminPath) {
            const clean = normalizeAdminPath(b.adminPath);
            if (!clean) return sendJson(req, res, 400, { error: 'bad_admin_path', message: '后台路径需为 4~64 位字母、数字、横线或下划线' });
            vPatch.adminPath = clean;
            newAdminPath = clean;
          }
          if (Object.keys(vPatch).length) vault.update(vPatch);
          if (typeof b.newAdminPassword === 'string' && b.newAdminPassword.length >= 8) {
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
        const saved = auth.saveProfile({
          mobile: b.mobile,
          password: b.password,
          clearPassword: Boolean(b.clearPassword),
          token: b.token,
          uidOrEncoded: b.uidOrEncoded !== undefined ? b.uidOrEncoded : (b.encryptUserId || b.uid),
          version: b.version,
          specialVersion: b.specialVersion,
          deviceProfile: b.deviceProfile,
        });
        store.logAudit({ ip, actor: 'admin', event: 'zt_profile_saved', path: p, status: 200 });
        const probe = b.probe !== false && saved.state.hasToken ? await auth.probe() : null;
        return sendJson(req, res, 200, {
          ok: true,
          probe,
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
        return sendJson(req, res, r.ok ? 200 : 502, r.ok ? r : { ...r, message: (r.tries && r.tries[0] && r.tries[0].msg) || '短信验证码登录失败' });
      }
      if (p === '/api/admin/zt-auth/password-login' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = await auth.passwordLogin(String(b.mobile || '').trim(), String(b.password || ''));
        store.logAudit({ ip, actor: 'admin', event: 'zt_pwd_login', path: p, status: r.ok ? 200 : 502 });
        return sendJson(req, res, r.ok ? 200 : 502, r.ok ? r : { ...r, message: r.msg || r.error || '账密登录失败，请核对手机号与密码' });
      }
      if (p === '/api/admin/zt-auth/password-set' && req.method === 'POST') {
        const b = await readJsonBody(req);
        const r = await auth.passwordSet(String(b.mobile || '').trim(), String(b.code || '').trim(), String(b.newPassword || ''));
        store.logAudit({ ip, actor: 'admin', event: 'zt_pwd_set', path: p, status: r.ok ? 200 : 502 });
        return sendJson(req, res, r.ok ? 200 : 502, r);
      }
      if (p === '/api/admin/zt-auth/refresh' && req.method === 'POST') {
        const r = await auth.refresh();
        return sendJson(req, res, r.ok ? 200 : 400, r);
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

      // Invites CRUD
      if (p === '/api/admin/invites') {
        if (req.method === 'GET') return sendJson(req, res, 200, { list: store.listInvites() });
        if (req.method === 'POST') {
          const b = await readJsonBody(req);
          const created = store.createInvite({
            code: b.code || crypto.randomBytes(4).toString('hex').toUpperCase(),
            note: b.note || '',
            maxUses: Number(b.maxUses || 0),
            expiresAt: b.expiresInDays ? Date.now() + Number(b.expiresInDays) * 86400000 : Number(b.expiresAt || 0),
          });
          store.logAudit({ ip, actor: 'admin', event: 'invite_created', path: p, status: 200, detail: created.code });
          return sendJson(req, res, 200, { ok: true, invite: created });
        }
      }
      const mInv = p.match(/^\/api\/admin\/invites\/([^/]+)$/);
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
          zipPath: '',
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
          if (job.status !== 'done' || !job.zipPath || !fs.existsSync(job.zipPath)) {
            return sendJson(req, res, 409, { error: 'job_not_ready', status: job.status });
          }
          const stat = fs.statSync(job.zipPath);
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': stat.size,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.filename || 'zhitiao_archive.zip')}`,
            'referrer-policy': 'no-referrer',
          });
          return fs.createReadStream(job.zipPath).pipe(res);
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
        const extra = { 'cache-control': 'no-store' };
        // Sync HttpOnly cookie when authenticated via header so <img>/<audio> media-proxy requests always authenticate over CF Tunnel
        const hdrTok = String(req.headers['x-visitor-token'] || '').trim();
        if (settings.gateMode !== 'open' && gateCheck.ok && hdrTok && !String(req.headers.cookie || '').includes('zt_visitor_token=')) {
          extra['set-cookie'] = `zt_visitor_token=${encodeURIComponent(hdrTok)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${86400 * 14}`;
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
        }, extra);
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
          const code = String(b.inviteCode || b.code || '').trim();
          const resInv = store.consumeInvite(code);
          if (!resInv.ok) {
            const msgMap = { invalid_code: '邀请码无效或已停用', expired_code: '邀请码已过期', quota_exceeded: '邀请码使用次数已达上限' };
            store.logAudit({ ip, actor: 'visitor', event: 'gate_invite_fail', path: p, status: 401, detail: resInv.reason });
            return sendJson(req, res, 401, { error: resInv.reason, message: msgMap[resInv.reason] || '邀请码无效' });
          }
          const token = vault.signToken({ gm: 'invite', ic: resInv.code }, 'visitor', 86400 * 30);
          store.logAudit({ ip, actor: 'visitor', event: 'gate_invite_ok', path: p, status: 200, detail: resInv.code });
          return sendJson(req, res, 200, { ok: true, token }, {
            'set-cookie': `zt_visitor_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${86400 * 30}`,
          });
        }
      }

      // Per-IP rate limiting + Visitor Gate enforcement
      const rl = security.checkRateLimit(`api:${ip}`, Number(settings.rateLimitPerMin || 120), 60 * 1000);
      if (!rl.ok) {
        return sendJson(req, res, 429, { error: 'rate_limited', message: '请求过于频繁，请稍后再试' }, { 'retry-after': String(rl.retryAfterSec) });
      }
      const gate = security.verifyVisitorRequest(req, settings);
      if (!gate.ok) {
        return sendJson(req, res, 401, { error: 'gate_required', gateMode: settings.gateMode, message: '请先输入访问口令或邀请码' });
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
        const [daily, extracts, hot] = await Promise.all([
          getFeedWithCache('daily', () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }), { ttlSec: 900 }).catch(() => null),
          getFeedWithCache('daily:extracts', () => auth.callUpstreamH5('/api/content/dailyExtracts/list', { method: 'POST', body: {} }), { ttlSec: 1800 }).catch(() => []),
          getFeedWithCache('daily:hot:1:12', () => auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: 1, pageSize: 12 } }), { ttlSec: 1200 }).catch(() => ({ hasMore: false, list: [] })),
        ]);
        return sendJson(req, res, 200, { daily, extracts: Array.isArray(extracts) ? extracts : [], hot }, apiCacheHeaders(settings, 120, 300));
      }
      if (p === '/api/v1/daily/stream') {
        requireFeature('home_daily');
        const pageNum = Math.max(1, Number(q.get('page') || 1));
        const pageSize = Math.min(Math.max(6, Number(q.get('size') || 12)), 24);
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
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 600));
      }
      if (p === '/api/v1/daily') {
        requireFeature('home_daily');
        const data = await getFeedWithCache('daily', () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }), { ttlSec: 900 });
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 120, 300));
      }
      if (p === '/api/v1/daily/by-date') {
        requireFeature('home_daily');
        const date = String(q.get('date') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return sendJson(req, res, 400, { error: 'bad_param', message: '日期格式应为 YYYY-MM-DD' });
        }
        // Check 6-day cached schedule first (matching Asia/Shanghai UTC+8 calendar day!)
        const dailyHit = store.getFeedCache('daily', true);
        if (dailyHit.hit && dailyHit.data && Array.isArray(dailyHit.data.scheduleList)) {
          const matched = dailyHit.data.scheduleList.find((d) => toChinaDateStr(d.scheduleDate) === date);
          if (matched) {
            return sendJson(req, res, 200, sanitizeOut({ ...matched, date, source: 'daily' }), apiCacheHeaders(settings, 300, 600));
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
          { ttlSec: 86400 }
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 1800));
      }
      if (p === '/api/v1/daily/hot') {
        requireFeature('home_daily');
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 10), 40);
        const data = await getFeedWithCache(`daily:hot:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum, pageSize } })
        );
        return sendJson(req, res, 200, data);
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
        const page = Math.max(1, Number(q.get('page') || 1));
        const size = Math.min(Math.max(6, Number(q.get('size') || 18)), 30);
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
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 600));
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
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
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
          return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
        }
        const params = { tabId, filter, pageNo };
        if (grade === '1' || grade === '2') params.grade = grade;
        const cacheKey = `fw:${tabId}:${filter}:${pageNo}:g${grade || 'def'}`;
        const data = await getFeedWithCache(cacheKey, () =>
          auth.callUpstreamNative('/content/modelSource/compositeQuery', { params, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }
      if (p === '/api/v1/fanwen/tabs') {
        requireFeature('fanwen');
        const data = await getFeedWithCache('fw:tabs', () => auth.callUpstreamH5('/api/content/kingkong/materialTabs', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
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
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }
      if (p === '/api/v1/fanwen/material') {
        requireFeature('discover');
        const requestCode = String(q.get('requestCode') || 'classicShortSentence');
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 12), 40);
        const data = await getFeedWithCache(`fw:mat:${requestCode}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/kingkong/materialArticleContentList', { method: 'GET', params: { requestCode, pageNum, pageSize } })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }
      if (p === '/api/v1/fanwen/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 12), 40);
        const data = await getFeedWithCache(`fw:s:${word}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/modelSource/searchV2', { method: 'GET', params: { word, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 900));
      }

      // --- Search (Upstream + Local Archive Instant Search) ---
      if (p === '/api/v1/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const type = Number(q.get('type') || 2);
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 12), 40);
        const data = await getFeedWithCache(`s:${word}:${type}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/article/search', { method: 'POST', body: { word, type, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 900));
      }
      if (p === '/api/v1/search3') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const type = Number(q.get('type') || 2);
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 12), 40);
        const data = await getFeedWithCache(`s3:${word}:${type}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/composite/search3', { method: 'GET', params: { word, type, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 900));
      }
      if (p === '/api/v1/posts/search') {
        requireFeature('search');
        const word = String(q.get('word') || q.get('q') || '').trim();
        if (!word) return sendJson(req, res, 400, { error: 'missing_param' });
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 12), 40);
        const data = await getFeedWithCache(`ps:${word}:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/paragraph/search3', { method: 'GET', params: { word, pageNum, pageSize }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 900));
      }
      if (p === '/api/v1/archive/search') {
        requireFeature('local_archive_search');
        const kw = String(q.get('q') || q.get('word') || '').trim();
        const kind = String(q.get('kind') || '').trim();
        if (!kw) return sendJson(req, res, 200, store.listArchive({ kind, limit: q.get('limit') || 20, offset: q.get('offset') || 0 }));
        const out = store.searchArchive(kw, { kind, limit: q.get('limit') || 20, offset: q.get('offset') || 0 });
        return sendJson(req, res, 200, { ok: true, ...out });
      }
      if (p === '/api/v1/archive/recent') {
        requireFeature('local_archive_search');
        return sendJson(req, res, 200, store.listArchive({ kind: q.get('kind') || '', limit: q.get('limit') || 24, offset: q.get('offset') || 0 }));
      }

      // --- Articles, Audio, Download ---
      const mArt = p.match(/^\/api\/v1\/article\/([^/]+)(\/(audio|download))?$/);
      if (mArt) {
        requireFeature('article_detail');
        const id = decodeURIComponent(mArt[1]);
        const sub = mArt[3];
        if (sub === 'audio') {
          requireFeature('audio_tts');
          return sendJson(req, res, 200, await getArticleAudio(id), apiCacheHeaders(settings, 600, 3600));
        }
        const detail = await getArticle(id);
        if (sub === 'download') {
          requireFeature('single_download');
          const fmt = String(q.get('format') || 'md').toLowerCase();
          const baseName = safeName(detail.title || `article_${detail.id}`);
          if (fmt === 'html') {
            const html = buildStandaloneHtml([{ kind: 'article', data: detail }], { title: detail.title });
            return sendCompressed(req, res, 200, html, 'text/html; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.html')}`,
            });
          }
          if (fmt === 'txt') {
            return sendCompressed(req, res, 200, buildTxt(detail, detail.contentHtml), 'text/plain; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.txt')}`,
            });
          }
          return sendCompressed(req, res, 200, buildMarkdown(detail, detail.contentHtml), 'text/markdown; charset=utf-8', {
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.md')}`,
          });
        }
        return sendJson(req, res, 200, detail, apiCacheHeaders(settings, 300, 900));
      }

      // --- Community Posts, Comments (Read-Only), Download ---
      const mPost = p.match(/^\/api\/v1\/post\/([^/]+)(\/(comments|download))?$/);
      if (mPost) {
        requireFeature('post_detail');
        const pid = decodeURIComponent(mPost[1]);
        const sub = mPost[3];
        if (sub === 'comments') {
          requireFeature('comments_readonly');
          const pageNum = Number(q.get('page') || 1);
          const data = await getFeedWithCache(`post:cmt:${pid}:${pageNum}`, () =>
            auth.callUpstreamH5('/api/behavior/comment/list', { method: 'POST', body: { paragraphId: Number(pid), pageNum, pageSize: 20 } })
          );
          return sendJson(req, res, 200, data, apiCacheHeaders(settings, 180, 900));
        }
        const post = await getPost(pid);
        if (sub === 'download') {
          requireFeature('single_download');
          const fmt = String(q.get('format') || 'md').toLowerCase();
          const baseName = safeName(post.conception || `${post.author}_${post.id}`);
          if (fmt === 'html') {
            return sendCompressed(req, res, 200, buildStandaloneHtml([{ kind: 'post', data: post }], { title: baseName }), 'text/html; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.html')}`,
            });
          }
          if (fmt === 'txt') {
            return sendCompressed(req, res, 200, buildPostTxt(post), 'text/plain; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.txt')}`,
            });
          }
          return sendCompressed(req, res, 200, buildPostMarkdown(post), 'text/markdown; charset=utf-8', {
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.md')}`,
          });
        }
        return sendJson(req, res, 200, post, apiCacheHeaders(settings, 300, 900));
      }

      // --- Exam Topics & Download ---
      const mTop = p.match(/^\/api\/v1\/topic\/(\d+)(\/download)?$/);
      if (mTop) {
        requireFeature('topic_detail');
        const topic = await getTopic(mTop[1]);
        if (mTop[2]) {
          requireFeature('single_download');
          const fmt = String(q.get('format') || 'md').toLowerCase();
          const baseName = safeName(`作文题_${topic.tags || topic.id}`);
          if (fmt === 'html') {
            return sendCompressed(req, res, 200, buildStandaloneHtml([{ kind: 'topic', data: topic }], { title: baseName }), 'text/html; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.html')}`,
            });
          }
          if (fmt === 'txt') {
            return sendCompressed(req, res, 200, buildTopicTxt(topic), 'text/plain; charset=utf-8', {
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.txt')}`,
            });
          }
          return sendCompressed(req, res, 200, buildTopicMarkdown(topic), 'text/markdown; charset=utf-8', {
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.md')}`,
          });
        }
        return sendJson(req, res, 200, topic, apiCacheHeaders(settings, 300, 900));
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
          return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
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
            const [g2, g1] = await Promise.all([fetchFlatGrade(2, '高中').catch(() => []), fetchFlatGrade(1, '初中').catch(() => [])]);
            const seen = new Set();
            const merged = [...g2, ...g1].filter((m) => {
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
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
      }

      if (p === '/api/v1/plans') {
        requireFeature('plans');
        const data = await getFeedWithCache('plans', () => auth.callUpstreamH5('/api/content/stagePlan/getStagePlanList', { method: 'GET', params: {} }));
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
      }
      if (p === '/api/v1/learning-guide') {
        if (!exp.home_daily && !exp.plans) requireFeature('home_daily');
        const month = String(q.get('month') || toChinaDateStr(Date.now()).slice(0, 7));
        const endDate = String(q.get('endDate') || '').trim();
        const params = endDate ? { month, endDate } : { month };
        const data = await getFeedWithCache(`lg:${month}:${endDate || 'head'}`, () =>
          auth.callUpstreamH5('/api/content/learningGuide/list', { method: 'GET', params })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 300, 1800));
      }

      if (p === '/api/v1/flashcards') {
        requireFeature('flashcards');
        const data = await getFeedWithCache('fc:list', () =>
          auth.callUpstreamH5('/api/content/flashCard/collection/list', { method: 'GET', params: { pageNo: 1, pageSize: 30 } })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
      }
      const mFc = p.match(/^\/api\/v1\/flashcards\/(\d+)$/);
      if (mFc) {
        requireFeature('flashcards');
        const id = Number(mFc[1]);
        const data = await getFeedWithCache(`fc:${id}`, () =>
          auth.callUpstreamH5('/api/content/flashCard/collection', { method: 'POST', body: { id }, priority: true })
        );
        return sendJson(req, res, 200, data, apiCacheHeaders(settings, 600, 3600));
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
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { etag, 'cache-control': cacheControl, 'access-control-allow-origin': '*', 'referrer-policy': 'no-referrer' });
          return res.end();
        }
        let item = mediaHotGet(lruKey);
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
        const binFile = path.join(MEDIA_CACHE_DIR, hash + '.bin');
        if (req.headers['if-none-match'] === etag && fs.existsSync(binFile)) {
          res.writeHead(304, {
            etag,
            'cache-control': cacheControl,
            'access-control-allow-origin': '*',
            'referrer-policy': 'no-referrer',
          });
          return res.end();
        }
        const media = await getCachedMedia(target);
        res.writeHead(200, {
          'content-type': media.contentType,
          'content-length': media.buffer.length,
          etag: media.etag || etag,
          'cache-control': cacheControl,
          'access-control-allow-origin': '*',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') return res.end();
        return res.end(media.buffer);
      }

      // --- Async Batch ZIP Download Jobs ---
      if (p === '/api/v1/download-jobs' && req.method === 'POST') {
        requireFeature('batch_download');
        const bRl = security.checkRateLimit(`zip:${ip}`, Number(settings.batchZipPerHour || 10), 60 * 60 * 1000);
        if (!bRl.ok) {
          return sendJson(req, res, 429, { error: 'rate_limited', message: '批量打包下载频率超限，请稍后再试' });
        }
        const b = await readJsonBody(req);
        const jobId = crypto.randomBytes(8).toString('hex');
        const job = {
          id: jobId,
          scope: b.scope || 'basket',
          targetId: b.id ? String(b.id) : '',
          title: b.title ? String(b.title).slice(0, 80) : '',
          items: Array.isArray(b.items) ? b.items : [],
          formats: Array.isArray(b.formats) && b.formats.length ? b.formats : ['md', 'html'],
          includeImages: Boolean(b.includeImages),
          status: 'queued',
          total: 0,
          done: 0,
          failed: 0,
          currentTitle: '',
          filename: '',
          sizeBytes: 0,
          zipPath: '',
          error: '',
          createdAt: Date.now(),
        };
        downloadJobs.set(jobId, job);
        runDownloadJob(job); // run async
        store.logAudit({ ip, actor: 'visitor', event: 'download_job_created', path: p, status: 202, detail: `${job.scope}:${job.targetId || job.items.length}` });
        return sendJson(req, res, 202, { ok: true, jobId, status: job.status });
      }

      const mJob = p.match(/^\/api\/v1\/download-jobs\/([a-f0-9]+)(\/file)?$/);
      if (mJob && req.method === 'GET') {
        requireFeature('batch_download');
        const job = downloadJobs.get(mJob[1]);
        if (!job) return sendJson(req, res, 404, { error: 'job_not_found' });
        if (mJob[2]) {
          if (job.status !== 'done' || !job.zipPath || !fs.existsSync(job.zipPath)) {
            return sendJson(req, res, 409, { error: 'job_not_ready', status: job.status });
          }
          const stat = fs.statSync(job.zipPath);
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': stat.size,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.filename || 'zhitiao_bundle.zip')}`,
            'access-control-allow-origin': '*',
            'referrer-policy': 'no-referrer',
          });
          return fs.createReadStream(job.zipPath).pipe(res);
        }
        return sendJson(req, res, 200, {
          id: job.id,
          status: job.status,
          total: job.total,
          done: job.done,
          failed: job.failed,
          currentTitle: job.currentTitle,
          filename: job.filename,
          sizeBytes: job.sizeBytes,
          error: job.error,
        }, { 'cache-control': 'no-store' });
      }

      // --- Self-Use Only Routes (Physically 403 when disabled in Exposure Surface) ---
      if (p === '/api/v1/self/favorites') {
        requireFeature('owner_cloud_favorites');
        const pageNum = Number(q.get('page') || 1);
        const pageSize = Math.min(Number(q.get('size') || 20), 50);
        const data = await getFeedWithCache(`self:fav:${pageNum}:${pageSize}`, () =>
          auth.callUpstreamH5('/api/content/defaultFolder/content', { method: 'GET', params: { pageNum, pageSize } })
        );
        return sendJson(req, res, 200, data);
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
    try {
      return sendJson(req, res, safe.status, safe.body);
    } catch {
      res.writeHead(500);
      res.end();
    }
  }
});

// Startup background warmer so first visitor over CF Tunnel hits warm SQLite cache in <2ms
function warmupHotFeeds() {
  const settings = store.getSettings();
  if (settings.offlineOnly || !client.token) return;
  const tasks = [
    ['daily', () => auth.callUpstreamH5('/api/content/dailyRecommend/recommend', { method: 'GET', params: {} }), 900],
    ['daily:extracts', () => auth.callUpstreamH5('/api/content/dailyExtracts/list', { method: 'POST', body: {} }), 1800],
    ['daily:hot:1:12', () => auth.callUpstreamH5('/api/content/dailyRecommend/getHots', { method: 'GET', params: { pageNum: 1, pageSize: 12 } }), 1200],
    ['col:discover', () => auth.callUpstreamH5('/api/content/collection/discoveryCollectionList', { method: 'GET', params: {} }), 3600],
    ['fw:list:realQuestion', () => auth.callUpstreamH5('/api/content/kingkong/realQuestion', { method: 'GET', params: {} }), 3600],
    ['fw:list:skill', () => auth.callUpstreamH5('/api/content/kingkong/skill', { method: 'GET', params: {} }), 3600],
  ];
  (async () => {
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
      child = execFile('cmd.exe', ['/c', 'start', '', targetUrl], { windowsHide: true });
    } else if (process.platform === 'darwin') {
      child = execFile('open', [targetUrl]);
    } else {
      child = execFile('xdg-open', [targetUrl]);
    }
    if (child && typeof child.unref === 'function') child.unref();
  } catch {}
}

if (require.main === module) {
  const autoOpen = process.argv.includes('--open') || process.env.ZT_AUTO_OPEN === '1';
  // Tune HTTP keep-alive for Cloudflare Tunnel (cloudflared pools persistent connections)
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 120000;

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      const probeReq = http.get(`http://127.0.0.1:${PORT}/api/v1/bootstrap`, { timeout: 2500 }, (resp) => {
        resp.resume();
        if (resp.statusCode === 200) {
          console.log(`检测到纸条阅览器已在 http://127.0.0.1:${PORT} 运行。`);
          if (autoOpen) {
            console.log('正在为你打开浏览器窗口...');
            openSystemBrowser(`http://127.0.0.1:${PORT}/`);
          }
          setTimeout(() => process.exit(0), 600);
          return;
        }
        console.error(`端口 ${PORT} 已被其他程序占用，可通过环境变量 PORT=8788 指定其他端口后重试。`);
        process.exit(1);
      });
      probeReq.on('error', () => {
        console.error(`端口 ${PORT} 已被其他程序占用，可通过环境变量 PORT=8788 指定其他端口后重试。`);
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
    console.log(`纸条文库网关已启动: http://127.0.0.1:${PORT}`);
    console.log(`  归档库: ${st.total} 篇 / ${st.terms} 词项 (${Math.round(st.dbBytes / 1024)} KB)`);
    console.log(`  暴露面预设: ${store.getSettings().exposureProfile} | 门禁: ${store.getSettings().gateMode} | 离线模式: ${store.getSettings().offlineOnly}`);
    console.log(`  管理后台入口: http://127.0.0.1:${PORT}${v.adminPath} (访问模式: ${v.adminAccessMode})`);
    if (vault.firstBootInfo) {
      console.log('  ======================================================');
      console.log('  [首次启动初始凭据] 已写入:', BOOTSTRAP_FILE);
      console.log('  管理员入口:', vault.firstBootInfo.adminPath);
      console.log('  管理员密码:', vault.firstBootInfo.adminPassword);
      console.log('  预设访客口令:', vault.firstBootInfo.visitorPasscode);
      console.log('  ======================================================');
    }
    if (autoOpen) {
      const openUrl = vault.firstBootInfo || !v.token
        ? `http://127.0.0.1:${PORT}${v.adminPath}`
        : `http://127.0.0.1:${PORT}/`;
      setTimeout(() => openSystemBrowser(openUrl), 400).unref();
    }
  });
}

function gracefulExit(sig) {
  if (sig) console.log('[exit]', sig);
  try { store.close(); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => gracefulExit('SIGINT'));
process.on('SIGTERM', () => gracefulExit('SIGTERM'));

module.exports = { server, vault, store, auth, security, crawler };
