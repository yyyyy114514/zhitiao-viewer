'use strict';
// H5 API protocol client — zero external dependencies
// Supports dynamic credential sync, global serial throttling, request coalescing, and circuit pause.

const crypto = require('crypto');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const SALT = 'kOe&ac%YD5grq4Tk';
const IDENTITY = 'h5';
const DEFAULT_VERSION = '6.4.9';

// Shared persistent IPv4 keep-alive agent: eliminates repeated DNS+TCP+TLS handshakes and IPv6 AAAA stalls
const KEEP_ALIVE_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 32,
  maxFreeSockets: 16,
  timeout: 60000,
  family: 4,
});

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
      const floor = Math.max(50, Number(minIntervalMs || 0));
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
  const sysVer = String(profile.systemVersion || '15').trim() || '15';
  const model = String(profile.phonetype || 'Pixel 8').trim() || 'Pixel 8';
  return `Mozilla/5.0 (Linux; Android ${sysVer}; ${model} Build/V417IR; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.5481.154 Safari/537.36`;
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
    this.deviceProfile = {
      manufactures: 'Google',
      phonetype: 'Pixel 8',
      systemVersion: '15',
      channel: 'official',
      ...(opt.deviceProfile || {}),
    };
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

  updateDeviceProfile(profile = {}) {
    if (!profile || typeof profile !== 'object') return;
    if (profile.manufactures) this.deviceProfile.manufactures = String(profile.manufactures).trim();
    if (profile.phonetype) this.deviceProfile.phonetype = String(profile.phonetype).trim();
    if (profile.systemVersion) this.deviceProfile.systemVersion = String(profile.systemVersion).trim();
    if (profile.channel) this.deviceProfile.channel = String(profile.channel).trim();
    if (profile.specialVersion) this.specialVersion = String(profile.specialVersion).trim();
    if (profile.version && String(profile.version).trim() !== this.version) {
      this.version = String(profile.version).trim();
      this.secret = md5(this.encryptUserId + this.version + this.identity + this.salt);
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
    this.secret = md5(this.encryptUserId + this.version + this.identity + this.salt);
  }

  cookie() {
    const brandRaw = String(this.deviceProfile.manufactures || 'Google').split('-')[0].toLowerCase() || 'google';
    const model = String(this.deviceProfile.phonetype || 'Pixel 8');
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
    const payload = method === 'GET' ? params : body;
    let encryptData = '';
    if (payload && Object.keys(payload).length > 0) {
      encryptData = aesEcbEncrypt(JSON.stringify(payload), this.secret);
    }
    const sign = encryptData
      ? md5(encryptData + this.salt)
      : md5(this.version + this.encryptUserId + this.identity + this.salt);

    let url = this.base + reqPath;
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate',
      'Cache-Control': 'no-cache',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
      Referer: refererPath ? this.base + refererPath : this.base + '/',
      'User-Agent': buildAndroidWebViewUA(this.deviceProfile),
      identity: this.identity,
      timestamp: String(Date.now()),
      sign,
      note_version: this.version,
      'x-requested-with': 'zwzt.fangqiu.edu.com.zwzt',
      cookie: this.cookie(),
    };
    if (method !== 'GET') headers.Origin = this.base;
    if (this.specialVersion) headers.version = this.specialVersion;
    if (this.encryptUserId) headers.encryptuserid = this.encryptUserId;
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
      if (res.status === 200 && text.length === 0 && priority) {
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
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const req = https.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method,
          headers,
          agent: KEEP_ALIVE_AGENT,
          timeout: 30000,
        },
        (resp) => {
          const chunks = [];
          resp.on('data', (c) => chunks.push(c));
          resp.on('end', () => {
            let buf = Buffer.concat(chunks);
            const enc = String(resp.headers['content-encoding'] || '').toLowerCase().trim();
            if (enc && enc !== 'identity' && buf.length) {
              try {
                if (enc === 'gzip' || enc === 'x-gzip') buf = zlib.gunzipSync(buf);
                else if (enc === 'deflate') {
                  try { buf = zlib.inflateSync(buf); } catch { buf = zlib.inflateRawSync(buf); }
                } else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
              } catch {}
            }
            resolve({ status: resp.statusCode, headers: resp.headers, buffer: buf, raw });
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('timeout')));
      if (body) req.write(body);
      req.end();
    });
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
