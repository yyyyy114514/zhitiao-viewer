'use strict';
// H5 API protocol client — zero external dependencies
// Supports dynamic credential sync, global serial throttling, request coalescing, and circuit pause.

const crypto = require('crypto');
const dns = require('dns');
const http2 = require('http2');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const SALT = 'kOe&ac%YD5grq4Tk';
const IDENTITY = 'h5';
const DEFAULT_VERSION = '6.4.9';

// Android Conscrypt / BoringSSL cipher & curve preference order
const ANDROID_TLS_OPTS = {
  ciphers: [
    'TLS_AES_128_GCM_SHA256',
    'TLS_AES_256_GCM_SHA384',
    'TLS_CHACHA20_POLY1305_SHA256',
    'ECDHE-ECDSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305',
    'ECDHE-RSA-CHACHA20-POLY1305',
    'ECDHE-RSA-AES128-SHA',
    'ECDHE-RSA-AES256-SHA',
    'AES128-GCM-SHA256',
    'AES256-GCM-SHA384',
    'AES128-SHA',
    'AES256-SHA',
  ].join(':'),
  ecdhCurve: 'X25519:P-256:P-384',
  minVersion: 'TLSv1.2',
};

// Mainstream domestic Android 14 device presets (zero emulator Build IDs)
const ANDROID_DEVICE_PRESETS = [
  { label: '小米 14', manufactures: 'Xiaomi', phonetype: '23127PN0CC', systemVersion: '14', buildId: 'UKQ1.230804.001', chromeMajor: '126', chromeFull: '126.0.6478.122', channel: 'xiaomi' },
  { label: '荣耀 100', manufactures: 'HONOR', phonetype: 'MAA-AN00', systemVersion: '14', buildId: 'HONORMAA-AN00', chromeMajor: '124', chromeFull: '124.0.6367.179', channel: 'huawei' },
  { label: 'vivo S18', manufactures: 'vivo', phonetype: 'V2302A', systemVersion: '14', buildId: 'UP1A.231005.007', chromeMajor: '125', chromeFull: '125.0.6422.165', channel: 'vivo' },
  { label: 'OPPO Reno11', manufactures: 'OPPO', phonetype: 'PJH110', systemVersion: '14', buildId: 'UP1A.231005.007', chromeMajor: '124', chromeFull: '124.0.6367.179', channel: 'oppo' },
  { label: 'Redmi K70', manufactures: 'Xiaomi', phonetype: '23113RKC6C', systemVersion: '14', buildId: 'UKQ1.230804.001', chromeMajor: '126', chromeFull: '126.0.6478.122', channel: 'xiaomi' },
];

function pickDevicePreset(seed) {
  const idx = seed != null
    ? Math.abs(Number(seed)) % ANDROID_DEVICE_PRESETS.length
    : crypto.randomBytes(1)[0] % ANDROID_DEVICE_PRESETS.length;
  return { ...ANDROID_DEVICE_PRESETS[idx] };
}

function resolveDeviceMeta(profile = {}) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const byModel = p.phonetype
    ? ANDROID_DEVICE_PRESETS.find((d) => d.phonetype.toLowerCase() === String(p.phonetype).trim().toLowerCase())
    : null;
  const byBrand = !byModel && p.manufactures
    ? ANDROID_DEVICE_PRESETS.find((d) => d.manufactures.toLowerCase() === String(p.manufactures).split('-')[0].trim().toLowerCase())
    : null;
  const base = byModel || byBrand || ANDROID_DEVICE_PRESETS[0];
  return {
    manufactures: String(p.manufactures || base.manufactures).trim() || base.manufactures,
    phonetype: String(p.phonetype || base.phonetype).trim() || base.phonetype,
    systemVersion: String(p.systemVersion || base.systemVersion).trim() || base.systemVersion,
    buildId: String(p.buildId || base.buildId).trim() || 'UP1A.231005.007',
    chromeMajor: String(p.chromeMajor || base.chromeMajor).trim() || '126',
    chromeFull: String(p.chromeFull || base.chromeFull).trim() || '126.0.6478.122',
    channel: String(p.channel || base.channel).trim() || base.channel,
  };
}

// Shared persistent IPv4 keep-alive agent with Android TLS parameters (HTTP/1.1 fallback & CDN)
const KEEP_ALIVE_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 32,
  maxFreeSockets: 16,
  timeout: 60000,
  family: 4,
  ...ANDROID_TLS_OPTS,
});

function ipv4Lookup(host, opts, cb) {
  if (typeof opts === 'function') return dns.lookup(host, { family: 4 }, opts);
  return dns.lookup(host, { ...(opts || {}), family: 4 }, cb);
}

function decompressBuffer(buf, contentEncoding) {
  const enc = String(contentEncoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity' || !buf || !buf.length) return buf;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') {
      try { return zlib.inflateSync(buf); } catch { return zlib.inflateRawSync(buf); }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch {}
  return buf;
}

const H2_FORBIDDEN_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host']);
const _h2Pool = new Map();
const _h1OnlyOrigins = new Set();

function sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs = 30000, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        headers,
        agent: KEEP_ALIVE_AGENT,
        timeout: timeoutMs,
      },
      (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => {
          const buf = decompressBuffer(Buffer.concat(chunks), resp.headers['content-encoding']);
          resolve({ status: resp.statusCode, headers: resp.headers, buffer: buf, raw, alpn: 'http/1.1' });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function getH2Session(origin) {
  const existing = _h2Pool.get(origin);
  if (existing && !existing.closed && existing.session && !existing.session.closed && !existing.session.destroyed) {
    return existing.readyPromise;
  }
  const entry = { session: null, readyPromise: null, activeStreams: 0, closed: false };
  const drop = () => {
    entry.closed = true;
    if (_h2Pool.get(origin) === entry) _h2Pool.delete(origin);
  };
  entry.readyPromise = new Promise((resolve, reject) => {
    const session = http2.connect(origin, {
      ...ANDROID_TLS_OPTS,
      ALPNProtocols: ['h2', 'http/1.1'],
      lookup: ipv4Lookup,
    });
    entry.session = session;
    let settled = false;

    const cleanupOnError = (err) => {
      drop();
      if (!settled) {
        settled = true;
        reject(err || new Error('h2_connect_failed'));
      }
    };

    session.on('error', cleanupOnError);
    session.on('frameError', () => { drop(); try { session.destroy(); } catch {} });
    session.on('goaway', () => { drop(); });
    session.on('close', () => { drop(); });
    session.setTimeout(55000, () => {
      if (entry.activeStreams === 0) {
        drop();
        try { session.close(); } catch {}
      }
    });

    session.on('connect', () => {
      if (settled) return;
      settled = true;
      if (session.alpnProtocol !== 'h2') {
        _h1OnlyOrigins.add(origin);
        drop();
        try { session.destroy(); } catch {}
        resolve({ fallbackH1: true });
        return;
      }
      // Keep event loop unblocked when idle (crucial for CLI scripts/selftest)
      try { session.unref(); } catch {}
      resolve({ fallbackH1: false, entry });
    });
  });

  _h2Pool.set(origin, entry);
  return entry.readyPromise;
}

async function sendHttp2OrHttps(urlStr, method, headers, bodyBuf, opt = {}) {
  const timeoutMs = opt.timeoutMs || 30000;
  const raw = Boolean(opt.raw);
  const u = new URL(urlStr);
  if (u.protocol !== 'https:' || _h1OnlyOrigins.has(u.origin)) {
    return sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs, raw });
  }

  let conn;
  try {
    conn = await getH2Session(u.origin);
  } catch {
    return sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs, raw });
  }
  if (conn.fallbackH1) {
    return sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs, raw });
  }

  const { entry } = conn;
  const { session } = entry;
  if (entry.closed || session.closed || session.destroyed) {
    if (!opt._retried) return sendHttp2OrHttps(urlStr, method, headers, bodyBuf, { ...opt, _retried: true });
    return sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs, raw });
  }

  const reqHeaders = { ':method': method, ':path': u.pathname + u.search };
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined || v === null) continue;
    const lk = k.toLowerCase();
    if (H2_FORBIDDEN_HEADERS.has(lk)) continue;
    reqHeaders[lk] = String(v);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let gotResponse = false;
    let req;
    try {
      entry.activeStreams++;
      try { session.ref(); } catch {}
      req = session.request(reqHeaders);
    } catch (e) {
      entry.activeStreams = Math.max(0, entry.activeStreams - 1);
      if (entry.activeStreams === 0) try { session.unref(); } catch {}
      entry.closed = true;
      if (_h2Pool.get(u.origin) === entry) _h2Pool.delete(u.origin);
      if (!opt._retried) {
        sendHttp2OrHttps(urlStr, method, headers, bodyBuf, { ...opt, _retried: true }).then(resolve, reject);
        return;
      }
      sendHttps1(urlStr, method, headers, bodyBuf, { timeoutMs, raw }).then(resolve, reject);
      return;
    }

    const releaseStream = () => {
      entry.activeStreams = Math.max(0, entry.activeStreams - 1);
      if (entry.activeStreams === 0 && !session.closed && !session.destroyed) {
        try { session.unref(); } catch {}
      }
    };

    const plainHeaders = {};
    let status = 0;
    const chunks = [];

    req.setTimeout(timeoutMs, () => {
      if (settled) return;
      settled = true;
      releaseStream();
      try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {}
      reject(new Error('timeout'));
    });

    req.on('response', (h) => {
      gotResponse = true;
      status = Number(h[':status'] || 0);
      for (const [k, v] of Object.entries(h)) {
        if (!k.startsWith(':')) plainHeaders[k.toLowerCase()] = v;
      }
    });

    req.on('data', (c) => chunks.push(c));

    req.on('end', () => {
      if (settled) return;
      settled = true;
      releaseStream();
      const buf = decompressBuffer(Buffer.concat(chunks), plainHeaders['content-encoding']);
      resolve({ status, headers: plainHeaders, buffer: buf, raw, alpn: 'h2' });
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      releaseStream();
      if (!gotResponse && !opt._retried) {
        entry.closed = true;
        if (_h2Pool.get(u.origin) === entry) _h2Pool.delete(u.origin);
        sendHttp2OrHttps(urlStr, method, headers, bodyBuf, { ...opt, _retried: true }).then(resolve, reject);
        return;
      }
      reject(err);
    });

    req.on('close', () => {
      if (settled) return;
      settled = true;
      releaseStream();
      reject(new Error('h2_stream_closed'));
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// Global adaptive serial rate limiter with separate fast lane for interactive user reads
const LIMITER = {
  base: 320,
  cur: 320,
  max: 2500,
  jitter: 0.25,
  nightFactor: 2.5,
  nightFrom: 2,
  nightTo: 6,
  paused: false,
  okStreak: 0,
  penalty: 0,
  total: 0,
  todayCount: 0,
  todayDay: new Date().toISOString().slice(0, 10),
  lastErrorAt: 0,
  lastWaitMs: 0,
};
let _gate = Promise.resolve();
let _lastAt = 0;
let _prioGate = Promise.resolve();
let _lastPrioAt = 0;

function syncDayCounter() {
  const day = new Date().toISOString().slice(0, 10);
  if (LIMITER.todayDay !== day) {
    LIMITER.todayDay = day;
    LIMITER.todayCount = 0;
  }
}

function nightFactorAt(d) {
  const h = (d || new Date()).getHours();
  return h >= LIMITER.nightFrom && h < LIMITER.nightTo ? LIMITER.nightFactor : 1;
}

function effectiveInterval(floor) {
  const nf = nightFactorAt();
  const v = Math.max(LIMITER.cur, floor || 0) * nf;
  return Math.min(v, LIMITER.max * nf);
}

function reportResult(ok) {
  syncDayCounter();
  LIMITER.total++;
  LIMITER.todayCount++;
  if (ok) {
    LIMITER.okStreak++;
    if (LIMITER.okStreak >= 3 && LIMITER.cur > LIMITER.base) {
      LIMITER.cur = Math.max(LIMITER.base, Math.round(LIMITER.cur * 0.8));
      LIMITER.okStreak = 0;
    }
  } else {
    LIMITER.okStreak = 0;
    LIMITER.penalty++;
    LIMITER.lastErrorAt = Date.now();
    LIMITER.cur = Math.min(LIMITER.max, Math.round(LIMITER.cur * 1.4) + 80);
  }
  return LIMITER.cur;
}

function throttle(minIntervalMs, opt = {}) {
  const isPriority = Boolean(opt && opt.priority);
  if (isPriority) {
    const runPrio = async () => {
      if (LIMITER.paused) {
        const err = new Error('upstream_paused');
        err.code = 503;
        throw err;
      }
      const adaptiveBackoff = LIMITER.cur > LIMITER.base ? Math.min(900, Math.round((LIMITER.cur - LIMITER.base) * 0.35)) : 0;
      const floor = Math.round(Math.max(50, Number(minIntervalMs || 0), adaptiveBackoff) * (nightFactorAt() > 1 ? 1.25 : 1));
      const wait = _lastPrioAt + floor - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      _lastPrioAt = Date.now();
    };
    const next = _prioGate.then(runPrio, runPrio);
    _prioGate = next.catch(() => {});
    return next;
  }
  const run = async () => {
    if (LIMITER.paused) {
      const err = new Error('upstream_paused');
      err.code = 503;
      throw err;
    }
    const iv = effectiveInterval(minIntervalMs);
    const jit = Math.round(iv * (1 + (Math.random() * 2 - 1) * LIMITER.jitter));
    const wait = _lastAt + jit - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    LIMITER.lastWaitMs = Math.max(0, wait);
    _lastAt = Date.now();
  };
  const next = _gate.then(run, run);
  _gate = next.catch(() => {});
  return next;
}

function setThrottle(opt) {
  const o = opt || {};
  for (const k of ['base', 'max', 'jitter', 'nightFactor', 'nightFrom', 'nightTo']) {
    if (o[k] !== undefined && o[k] !== null && !Number.isNaN(Number(o[k]))) LIMITER[k] = Number(o[k]);
  }
  if (typeof o.paused === 'boolean') LIMITER.paused = o.paused;
  if (o.reset) LIMITER.cur = LIMITER.base;
  if (LIMITER.cur < LIMITER.base) LIMITER.cur = LIMITER.base;
  return throttleInfo();
}

function throttleInfo() {
  syncDayCounter();
  const nf = nightFactorAt();
  return {
    baseMs: LIMITER.base,
    currentMs: LIMITER.cur,
    effectiveMs: Math.round(effectiveInterval(0)),
    nightFactor: nf,
    nightWindow: `${LIMITER.nightFrom}:00-${LIMITER.nightTo}:00`,
    jitter: LIMITER.jitter,
    maxMs: LIMITER.max,
    paused: LIMITER.paused,
    okStreak: LIMITER.okStreak,
    penaltyCount: LIMITER.penalty,
    totalRequests: LIMITER.total,
    todayRequests: LIMITER.todayCount,
    lastWaitMs: LIMITER.lastWaitMs,
    lastErrorAt: LIMITER.lastErrorAt || null,
  };
}

// In-flight request coalescing to avoid duplicate upstream fetches
const _inflight = new Map();
function coalesce(key, fn) {
  if (_inflight.has(key)) return _inflight.get(key);
  const p = Promise.resolve()
    .then(fn)
    .finally(() => _inflight.delete(key));
  _inflight.set(key, p);
  return p;
}

function md5(s) {
  return crypto.createHash('md5').update(s, 'utf8').digest('hex');
}

function aesEcbEncrypt(plain, keyStr) {
  const c = crypto.createCipheriv('aes-256-ecb', Buffer.from(keyStr, 'utf8'), null);
  c.setAutoPadding(true);
  return Buffer.concat([c.update(Buffer.from(plain, 'utf8')), c.final()]).toString('base64');
}

function aesEcbDecrypt(b64, keyStr) {
  const d = crypto.createDecipheriv('aes-256-ecb', Buffer.from(keyStr, 'utf8'), null);
  d.setAutoPadding(true);
  return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8');
}

function b64(s) {
  return Buffer.from(s, 'utf8').toString('base64');
}
function strip(s) {
  return s.replace(/=+$/, '');
}
function encodeUserId(uid) {
  return strip(b64(strip(b64(String(uid)))));
}
function decodeUserId(enc) {
  const d = (s) => Buffer.from(s + '='.repeat((4 - (s.length % 4)) % 4), 'base64').toString('utf8');
  return d(d(enc));
}

function buildAndroidWebViewUA(profile = {}) {
  const meta = resolveDeviceMeta(profile);
  return `Mozilla/5.0 (Linux; Android ${meta.systemVersion}; ${meta.phonetype} Build/${meta.buildId}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${meta.chromeFull} Mobile Safari/537.36`;
}

function buildWebViewClientHints(profile = {}) {
  const meta = resolveDeviceMeta(profile);
  return {
    'sec-ch-ua': `"Not/A)Brand";v="8", "Chromium";v="${meta.chromeMajor}", "Android WebView";v="${meta.chromeMajor}"`,
    'sec-ch-ua-mobile': '?1',
    'sec-ch-ua-platform': '"Android"',
  };
}

function inferH5RefererPath(reqPath) {
  const p = String(reqPath || '');
  if (/\/(seminar|collection)\//i.test(p)) return '/web/collection';
  if (/\/monthly\//i.test(p)) return '/web/monthly';
  if (/\/easyTopic\//i.test(p)) return '/web/topicDetail';
  if (/\/paragraph\//i.test(p)) return '/web/postDetail';
  if (/\/(learningGuide|plan)\//i.test(p)) return '/web/plan';
  if (/\/(dailyRecommend|dailyExtracts)\//i.test(p)) return '/web/daily';
  if (/\/search/i.test(p)) return '/web/search';
  return '/';
}

class ZhitiaoClient {
  constructor(opt = {}) {
    this.version = opt.version || DEFAULT_VERSION;
    this.specialVersion = opt.specialVersion || (opt.deviceProfile && opt.deviceProfile.specialVersion) || '0x26040940';
    this.base = (opt.base || 'https://zwzt-h5.zuowenzhitiao.com').replace(/\/$/, '');
    this.visitorId = opt.visitorId || '';
    this.identity = IDENTITY;
    this.salt = SALT;
    this.minInterval = opt.minInterval == null ? 0 : opt.minInterval;
    this.retries = opt.retries == null ? 3 : opt.retries;
    this.deviceProfile = resolveDeviceMeta(opt.deviceProfile || ANDROID_DEVICE_PRESETS[0]);
    this.token = '';
    this.encryptUserId = '';
    this.userIdPlain = '';
    this.secret = '';
    this.updateCredentials({
      token: opt.token || '',
      encryptUserId: opt.encryptUserId || (opt.userId ? encodeUserId(opt.userId) : ''),
      userId: opt.userId || '',
    });
  }

  _effectiveEncUid() {
    return this.encryptUserId || '0';
  }

  updateDeviceProfile(profile = {}) {
    if (!profile || typeof profile !== 'object') return;
    if (profile.visitorId) this.visitorId = String(profile.visitorId).trim();
    const merged = { ...this.deviceProfile };
    for (const k of ['manufactures', 'phonetype', 'systemVersion', 'buildId', 'chromeMajor', 'chromeFull', 'channel']) {
      if (profile[k]) merged[k] = String(profile[k]).trim();
    }
    this.deviceProfile = resolveDeviceMeta(merged);
    if (profile.specialVersion) this.specialVersion = String(profile.specialVersion).trim();
    if (profile.version && String(profile.version).trim() !== this.version) {
      this.version = String(profile.version).trim();
      this.secret = md5(this._effectiveEncUid() + this.version + this.identity + this.salt);
    }
  }

  updateCredentials({ token, encryptUserId, userId } = {}) {
    if (token !== undefined) this.token = token || '';
    if (encryptUserId !== undefined) {
      this.encryptUserId = encryptUserId || '';
      try {
        this.userIdPlain = this.encryptUserId ? decodeUserId(this.encryptUserId) : '';
      } catch {
        this.userIdPlain = '';
      }
    } else if (userId) {
      this.userIdPlain = String(userId);
      this.encryptUserId = encodeUserId(userId);
    }
    this.secret = md5(this._effectiveEncUid() + this.version + this.identity + this.salt);
  }

  cookie() {
    const meta = resolveDeviceMeta(this.deviceProfile);
    const brandRaw = String(meta.manufactures || 'Xiaomi').split('-')[0].toLowerCase() || 'xiaomi';
    const model = String(meta.phonetype || '23127PN0CC');
    const parts = [
      `zwzt_version=${this.version}`,
      'zwzt_night=0',
      'zwzt_article_font=1',
      'zwzt_platform=android',
      `zwzt_deviceBrand=${brandRaw}_${model}`,
    ];
    if (this.specialVersion) parts.push(`zwzt_specialVersion=${this.specialVersion}`);
    if (this.encryptUserId) parts.push(`zwzt_code=${this.encryptUserId}`);
    if (this.token) parts.push(`zwzt_token=${this.token}`);
    if (this.visitorId) parts.push(`zwzt_visitor_code=${this.visitorId}`);
    return parts.join('; ');
  }

  request(reqPath, { method = 'GET', params = null, body = null, extraHeaders = {}, refererPath = '', priority = false, retries = null } = {}) {
    const effUid = this._effectiveEncUid();
    const payload = method === 'GET' ? params : body;
    let encryptData = '';
    if (payload && Object.keys(payload).length > 0) {
      encryptData = aesEcbEncrypt(JSON.stringify(payload), this.secret);
    }
    const sign = encryptData
      ? md5(encryptData + this.salt)
      : md5(this.version + effUid + this.identity + this.salt);

    let url = this.base + reqPath;
    const effectiveReferer = refererPath || inferH5RefererPath(reqPath);
    const ch = buildWebViewClientHints(this.deviceProfile);
    const headers = {
      ...ch,
      Accept: 'application/json, text/plain, */*',
      'User-Agent': buildAndroidWebViewUA(this.deviceProfile),
      'x-requested-with': 'zwzt.fangqiu.edu.com.zwzt',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
      Referer: this.base + effectiveReferer,
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
      identity: this.identity,
      timestamp: String(Date.now()),
      sign,
      note_version: this.version,
      cookie: this.cookie(),
    };
    if (method !== 'GET') headers.Origin = this.base;
    if (this.specialVersion) headers.version = this.specialVersion;
    headers.encryptuserid = effUid;
    if (this.token) headers.token = this.token;
    if (this.visitorId) headers.encryptvisitoruserid = this.visitorId;
    Object.assign(headers, extraHeaders);

    let bodyBuf = null;
    if (method === 'GET') {
      if (encryptData) url += (url.includes('?') ? '&' : '?') + 'encryptData=' + encodeURIComponent(encryptData);
    } else {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      bodyBuf = Buffer.from('encryptData=' + encodeURIComponent(encryptData), 'utf8');
      headers['content-length'] = bodyBuf.length;
    }

    return this._sendWithRetry(url, method, headers, bodyBuf, { priority, retries }).then((res) => this._decode(res));
  }

  async _sendWithRetry(url, method, headers, bodyBuf, { priority = false, retries = null } = {}) {
    const maxRetries = retries == null ? this.retries : Math.max(0, Number(retries));
    let last = null;
    for (let i = 0; i <= maxRetries; i++) {
      await throttle(this.minInterval, { priority });
      let res;
      try {
        res = await this._https(url, method, headers, bodyBuf);
      } catch (e) {
        last = { error: 'net', detail: String(e && e.message) };
        if (i < maxRetries) await new Promise((r) => setTimeout(r, 300 * (i + 1)));
        continue;
      }
      const text = res.buffer.toString('utf8').trim();
      if (res.status === 200 && text.length > 0) {
        reportResult(true);
        return res;
      }
      if (res.status === 401 || res.status === 403 || (res.status >= 400 && res.status < 500 && text.startsWith('{'))) {
        return res;
      }
      if (res.status === 200 && text.length === 0 && priority) {
        reportResult(false);
        last = { error: 'empty_body', status: 200, snippet: '' };
        if (i < maxRetries) await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      reportResult(false);
      last = { error: text.length ? 'http_' + res.status : 'empty_body', status: res.status, snippet: text.slice(0, 120) };
      if (i < maxRetries) await new Promise((r) => setTimeout(r, 350 + 450 * i));
    }
    const err = new Error('upstream_unavailable:' + (last && (last.error + (last.detail ? '/' + last.detail : ''))));
    err.detail = last;
    err.code = 502;
    throw err;
  }

  fetchRaw(url) {
    return this._https(url, 'GET', { 'user-agent': 'okhttp/4.12.0', 'accept-encoding': 'gzip, deflate' }, null, true);
  }

  _https(url, method, headers, body, raw = false) {
    return sendHttp2OrHttps(url, method, headers, body, { timeoutMs: 30000, raw });
  }

  _decode(res) {
    const text = res.buffer.toString('utf8');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { status: res.status, raw: text, headers: res.headers };
    }
    const encStatus = String(res.headers['encrypt-status'] || '0');
    const respSign = res.headers.sign || '';
    if (encStatus !== '0' && json && typeof json.data === 'string') {
      const expect = md5(json.data + this.salt);
      if (respSign && respSign !== expect) {
        return { status: 400, error: 'sign_mismatch', got: respSign, expect, headers: res.headers };
      }
      try {
        const plain = aesEcbDecrypt(json.data, this.secret);
        return { status: json.status || 200, data: JSON.parse(plain), headers: res.headers };
      } catch (e) {
        return { status: 400, error: 'decrypt_failed', detail: String(e), headers: res.headers };
      }
    }
    return { status: json.status || res.status, data: json, headers: res.headers };
  }
}

module.exports = {
  ZhitiaoClient,
  buildAndroidWebViewUA,
  buildWebViewClientHints,
  inferH5RefererPath,
  ANDROID_TLS_OPTS,
  ANDROID_DEVICE_PRESETS,
  pickDevicePreset,
  resolveDeviceMeta,
  sendHttp2OrHttps,
  md5,
  aesEcbEncrypt,
  aesEcbDecrypt,
  encodeUserId,
  decodeUserId,
  SALT,
  throttle,
  reportResult,
  setThrottle,
  throttleInfo,
  coalesce,
  LIMITER,
  KEEP_ALIVE_AGENT,
};
