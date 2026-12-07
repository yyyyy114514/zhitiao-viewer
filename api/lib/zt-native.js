'use strict';
// Native API protocol client for app1.zuowenzhitiao.com
// Integrates shared global throttling, retry backoff, and dynamic credentials.

const crypto = require('crypto');
const { throttle, reportResult, sendHttp2OrHttps, ANDROID_DEVICE_PRESETS } = require('./zt');

const NATIVE_DEV = '9Ql.S6g)`9?Rl2P7';
const NATIVE_KEY = '7018427170aa6d3581ba5a23e0546289';
const NATIVE_IV = '0102030405060708';
const NATIVE_BASE = 'https://app1.zuowenzhitiao.com';

function md5(s) {
  return crypto.createHash('md5').update(s, 'utf8').digest('hex');
}

function aesCbcEncrypt(plain) {
  const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(NATIVE_KEY, 'utf8'), Buffer.from(NATIVE_IV, 'utf8'));
  c.setAutoPadding(true);
  const b64 = Buffer.concat([c.update(Buffer.from(plain, 'utf8')), c.final()]).toString('base64');
  return b64.replace(/.{1,76}/g, '$&\n');
}

function aesCbcDecrypt(b64) {
  const s = String(b64).replace(/[\r\n]/g, '');
  const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(NATIVE_KEY, 'utf8'), Buffer.from(NATIVE_IV, 'utf8'));
  d.setAutoPadding(true);
  return Buffer.concat([d.update(Buffer.from(s, 'base64')), d.final()]).toString('utf8');
}

function nativeSign({ userid, noteVersion, path, timestamp, encryptData }) {
  return md5(String(userid) + noteVersion + 'android' + NATIVE_DEV + path + timestamp + (encryptData || ''));
}

class NativeClient {
  constructor(opt = {}) {
    const def = ANDROID_DEVICE_PRESETS[0];
    this.userid = opt.userid || '';
    this.token = opt.token || '';
    this.imei = opt.imei || crypto.randomBytes(8).toString('hex');
    this.noteVersion = opt.noteVersion || '6.4.9';
    this.version = opt.version || '0x26040940';
    this.manufactures = opt.manufactures || def.manufactures;
    this.phonetype = opt.phonetype || def.phonetype;
    this.systemVersion = opt.systemVersion || def.systemVersion;
    this.channel = opt.channel || def.channel;
    this.teVer = opt.teVer || '1';
    this.base = (opt.base || NATIVE_BASE).replace(/\/$/, '');
    this.timeout = opt.timeout || 20000;
    this.minInterval = opt.minInterval == null ? 0 : opt.minInterval;
  }

  updateCredentials({ userid, token } = {}) {
    if (userid !== undefined) this.userid = String(userid || '');
    if (token !== undefined) this.token = token || '';
  }

  updateDeviceProfile(profile = {}) {
    if (!profile || typeof profile !== 'object') return;
    if (profile.manufactures) this.manufactures = String(profile.manufactures).trim();
    if (profile.phonetype) this.phonetype = String(profile.phonetype).trim();
    if (profile.systemVersion) this.systemVersion = String(profile.systemVersion).trim();
    if (profile.imei) this.imei = String(profile.imei).trim();
    if (profile.channel) this.channel = String(profile.channel).trim();
    if (profile.specialVersion || profile.version) this.version = String(profile.specialVersion || profile.version).trim();
    if (profile.noteVersion) this.noteVersion = String(profile.noteVersion).trim();
  }

  _headers(reqPath, ts, sign, extra) {
    const h = {
      platform: 'android',
    };
    if (this.token) h.token = this.token;
    Object.assign(h, {
      userid: String(this.userid),
      manufactures: this.manufactures,
      phonetype: this.phonetype,
      imei: this.imei,
      system_version: this.systemVersion,
      version: this.version,
      note_version: this.noteVersion,
      channel: this.channel,
      te_ver: this.teVer,
      sign,
      timestamp: String(ts),
      'accept-encoding': 'gzip',
      'user-agent': 'okhttp/4.12.0',
    });
    return Object.assign(h, extra || {});
  }

  async request(reqPath, o = {}) {
    if (!this.userid || !this.token) {
      return { httpStatus: 401, ok: false, code: 401, error: 'no_credentials' };
    }
    const method = o.body ? 'POST' : 'GET';
    const payload = o.body || o.params || null;
    let encryptData = '';
    if (payload && Object.keys(payload).length) {
      encryptData = aesCbcEncrypt(JSON.stringify(payload));
    }

    const retries = o.retries == null ? 2 : o.retries;
    const priority = Boolean(o.priority);
    let lastErr;
    for (let i = 0; i <= retries; i++) {
      await throttle(this.minInterval, { priority });
      const ts = o.ts ? String(o.ts) : String(Date.now());
      const sign = nativeSign({ userid: this.userid, noteVersion: this.noteVersion, path: reqPath, timestamp: ts, encryptData });
      let url = this.base + reqPath;
      let bodyBuf = null;
      const headers = this._headers(reqPath, ts, sign, o.headers);
      if (method === 'GET') {
        if (encryptData) url += (url.includes('?') ? '&' : '?') + 'encryptData=' + encodeURIComponent(encryptData);
      } else {
        headers['content-type'] = 'application/json; charset=UTF-8';
        bodyBuf = Buffer.from(JSON.stringify({ encryptData }), 'utf8');
        headers['content-length'] = bodyBuf.length;
      }

      try {
        const res = await this._send(url, method, headers, bodyBuf);
        const text = res.buffer.toString('utf8').trim();
        if (res.status === 200 && text.length > 0) {
          reportResult(true);
          return this._decode(res);
        }
        if (res.status === 401 || res.status === 403) {
          return { httpStatus: res.status, ok: false, code: res.status, msg: text.slice(0, 200), headers: res.headers };
        }
        reportResult(false);
        lastErr = new Error(text.length ? 'native_http_' + res.status : 'native_empty_body');
      } catch (e) {
        reportResult(false);
        lastErr = e;
      }
      if (i < retries) await new Promise((r) => setTimeout(r, 400 + 600 * i));
    }
    throw lastErr;
  }

  _send(url, method, headers, body) {
    return sendHttp2OrHttps(url, method, headers, body, { timeoutMs: this.timeout });
  }

  _decode(res) {
    const text = res.buffer.toString('utf8');
    const h = res.headers;
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { httpStatus: res.status, ok: false, error: 'not_json', snippet: text.slice(0, 300), headers: h };
    }
    const encrypted = String(h.encrypted || '0');
    const base = { httpStatus: res.status, headers: h, code: json.status, msg: json.msg };
    if (encrypted === '1' && typeof json.data === 'string') {
      try {
        const plain = aesCbcDecrypt(json.data);
        let data;
        try { data = JSON.parse(plain); } catch { data = plain; }
        return Object.assign(base, { ok: true, encrypted: true, data });
      } catch (e) {
        return Object.assign(base, { ok: false, error: 'decrypt_failed', detail: String(e) });
      }
    }
    if (json.data !== undefined) return Object.assign(base, { ok: true, encrypted: false, data: json.data });
    return Object.assign(base, { ok: json.status === 200, encrypted: false, data: json });
  }
}

module.exports = { NativeClient, nativeSign, md5, aesCbcEncrypt, aesCbcDecrypt, NATIVE_DEV, NATIVE_KEY, NATIVE_IV, NATIVE_BASE };
