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

const HTTP_ZT_URL_RE = /http:\/\/((?:[a-z0-9-]+\.)*zuowenzhitiao\.com)(?=[/?#]|$)/gi;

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
  const errCodeStr = String((err && err.code) || '');
  const msg = String((err && err.message) || '');
  if (code === 400 || errCodeStr === 'ZIP_LIMIT_EXCEEDED' || /missing_param|bad_|invalid|zip_too_many|zip_size/i.test(msg)) {
    return { status: 400, body: { error: 'bad_request', message: '请求参数有误' } };
  }
  if (code === 401) {
    return { status: 401, body: { error: 'unauthorized', message: '未授权或凭证无效' } };
  }
  if (code === 403) {
    return { status: 403, body: { error: 'forbidden', message: '当前功能未开放或无权访问' } };
  }
  if (errCodeStr === 'post_locked' || errCodeStr === 'invite_quota_exceeded') {
    return {
      status: 402,
      body: {
        error: errCodeStr,
        message: errCodeStr === 'invite_quota_exceeded' ? '浏览额度不足' : '请先购买本帖访问权后查看',
      },
    };
  }
  if (code === 404 || code === 402 || errCodeStr === 'ENOENT' || /ENOENT|不存在|未取到|下架/.test(msg)) {
    return { status: 404, body: { error: 'not_found', message: '内容不存在或已下线' } };
  }
  if (code === 409 || errCodeStr === 'SQLITE_CONSTRAINT' || /UNIQUE constraint|SQLITE_CONSTRAINT/i.test(msg)) {
    return { status: 409, body: { error: 'conflict', message: '数据已存在或约束冲突' } };
  }
  if (code === 413) {
    return { status: 413, body: { error: 'payload_too_large', message: '请求体过大' } };
  }
  if (code === 415 || /unsupported_media_type/i.test(msg)) {
    return { status: 415, body: { error: 'unsupported_media_type', message: '不支持的媒体类型' } };
  }
  if (code === 429) {
    return { status: 429, body: { error: 'rate_limited', message: '请求过于频繁，请稍后再试' } };
  }
  if (code === 503 || /offline_cache_miss|paused/i.test(msg)) {
    return { status: 503, body: { error: 'service_unavailable', message: '当前处于离线归档模式或上游暂不可用' } };
  }
  return { status: 502, body: { error: 'upstream_unavailable', message: '上游数据暂时不可用，请稍后重试' } };
}

const SAFE_ZT_MEDIA_HOST_RE = /^(?:zt-cdn|music-bscdn|wx-oss|img|oss|cdn|static)[a-z0-9-]*\.zuowenzhitiao\.com$/i;

function isAllowedMediaUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.port || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    const cleanPath = u.pathname.replace(/\/{2,}/g, '/');
    if (/^\/(?:api|longApi)(?:\/|$)/i.test(cleanPath)) return false;
    if (ALLOWED_MEDIA_HOSTS.has(host)) return true;
    if (SAFE_ZT_MEDIA_HOST_RE.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

function isAllowedAudioUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.port || u.username || u.password) return false;
    const cleanPath = u.pathname.replace(/\/{2,}/g, '/');
    if (/^\/(?:api|longApi)(?:\/|$)/i.test(cleanPath)) return false;
    const host = u.hostname.toLowerCase();
    if (host === 'music-bscdn.zuowenzhitiao.com') return true;
    if (isAllowedMediaUrl(rawUrl) && /\.(mp3|m4a|aac|ogg|wav)$/i.test(cleanPath)) {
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
  isAllowedAudioUrl,
};
