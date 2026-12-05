'use strict';
// Recursive response sanitizer, media host allowlist, and safe error formatter

const crypto = require('crypto');
const { URL } = require('url');

// Keys carrying account identity, auth secrets, or personalized user state
const SENSITIVE_KEYS = new Set([
  'uid',
  'encryptUserId',
  'encryptuserid',
  'zwzt_code',
  'token',
  'zwztToken',
  'accessToken',
  'access_token',
  'mobile',
  'phone',
  'savedMobile',
  'password',
  'newPassword',
  'isRead',
  'readStatus',
  'completeReadJob',
  'upStatus',
  'isPraise',
  'praiseStatus',
  'isCollect',
  'collectStatus',
  'memoryCardV2CollectionStatus',
  'collectNote',
  'isConcern',
  'concernStatus',
  'isFocus',
  'isChosen',
  'isAttend',
  'purchased',
  'unlockStatus',
  'assistanceStatus',
  'hasPlan',
  'studyRate',
  'finishStatus',
  'contributeStatus',
  'isSelf',
  'isMine',
  'canDelete',
  'canEdit',
  'adminId',
  'foldIds',
]);

const ALLOWED_MEDIA_HOSTS = new Set([
  'zt-cdn.zuowenzhitiao.com',
  'music-bscdn.zuowenzhitiao.com',
  'wx-oss.zuowenzhitiao.com',
  'zwzt-h5.zuowenzhitiao.com',
]);

const HTTP_ZT_URL_RE = /http:\/\/((?:[a-z0-9-]+\.)*zuowenzhitiao\.com)(?=\/|$)/gi;

function normalizeZhitiaoHttps(str) {
  if (typeof str !== 'string' || !str.includes('http://')) return str;
  return str.replace(HTTP_ZT_URL_RE, 'https://$1');
}

function anonOwnerId(uid, salt) {
  return 'u_' + crypto.createHmac('sha256', String(salt || 'zt')).update(String(uid)).digest('hex').slice(0, 10);
}

function sanitizePublicData(val, ownerUid = '', salt = 'zt', depth = 0) {
  if (val === null || val === undefined || depth > 24) return val;
  if (typeof val === 'string') return normalizeZhitiaoHttps(val);
  if (Array.isArray(val)) {
    return val.map((item) => sanitizePublicData(item, ownerUid, salt, depth + 1));
  }
  if (typeof val !== 'object') return val;

  const ownerStr = ownerUid ? String(ownerUid) : '';
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (SENSITIVE_KEYS.has(k)) continue;
    // Mask userId only if it matches the backend owner's account uid
    if ((k === 'userId' || k === 'authorId') && ownerStr && String(v) === ownerStr) {
      out[k] = anonOwnerId(ownerStr, salt);
      continue;
    }
    out[k] = sanitizePublicData(v, ownerStr, salt, depth + 1);
  }
  return out;
}

function sanitizeError(err) {
  const code = Number(err && err.code);
  const msg = String((err && err.message) || '');
  if (code === 400 || /missing_param|bad_param|invalid/i.test(msg)) {
    return { status: 400, body: { error: 'bad_request', message: '请求参数有误' } };
  }
  if (code === 401) {
    return { status: 401, body: { error: 'unauthorized', message: '未授权或凭证无效' } };
  }
  if (code === 403) {
    return { status: 403, body: { error: 'forbidden', message: '当前功能未开放或无权访问' } };
  }
  if (code === 404 || code === 402 || /不存在|未取到/.test(msg)) {
    return { status: 404, body: { error: 'not_found', message: '内容不存在或已下线' } };
  }
  if (code === 429) {
    return { status: 429, body: { error: 'rate_limited', message: '请求过于频繁，请稍后再试' } };
  }
  if (code === 503 || /offline_cache_miss|paused/i.test(msg)) {
    return { status: 503, body: { error: 'service_unavailable', message: '当前处于离线归档模式或上游暂不可用' } };
  }
  return { status: 502, body: { error: 'upstream_unavailable', message: '上游数据暂时不可用，请稍后重试' } };
}

function isAllowedMediaUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.port || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (ALLOWED_MEDIA_HOSTS.has(host)) return true;
    // Allow additional Zhitiao CDN/OSS subdomains while blocking private/API hosts
    if (host.endsWith('.zuowenzhitiao.com') && host !== 'app1.zuowenzhitiao.com' && !/^\/(api|longApi)\//i.test(u.pathname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = {
  SENSITIVE_KEYS,
  ALLOWED_MEDIA_HOSTS,
  normalizeZhitiaoHttps,
  sanitizePublicData,
  sanitizeError,
  isAllowedMediaUrl,
};
