'use strict';
// Security middleware helpers: CF Tunnel real IP extraction, genuine localhost detection
// (immune to cloudflared loopback spoofing), sliding-window per-IP rate limiting,
// admin brute-force lockout, and visitor gate / admin session verification.

const net = require('net');

function normalizeIp(raw) {
  const s = String(raw || '').trim().replace(/^::ffff:/i, '');
  if (!s) return 'unknown';
  if (s.includes(':')) {
    try {
      const u = new URL(`http://[${s}]`);
      return u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
      return s.toLowerCase();
    }
  }
  return s;
}

function isLoopbackIp(ip) {
  if (!ip) return false;
  const s = String(ip).trim();
  return s === '127.0.0.1' || s === '::1' || s === '::ffff:127.0.0.1' || s.startsWith('127.');
}

// Extract real visitor IP safely:
// Only trust CF-Connecting-IP when explicitly opted-in (ZT_TRUST_CF_HEADERS=1 or opts.trustCfHeaders=true),
// peer socket is local loopback, a valid CF-Ray header is present, and CF-Connecting-IP is a valid IPv4/IPv6 literal.
function getClientIp(req, opts = {}) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  const trustCf = process.env.ZT_TRUST_CF_HEADERS === '1' || Boolean(opts && opts.trustCfHeaders);
  if (isLoopbackIp(remote) && trustCf) {
    const cfRay = req.headers && typeof req.headers['cf-ray'] === 'string' ? req.headers['cf-ray'].trim() : '';
    const cfIp = req.headers && typeof req.headers['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'].trim() : '';
    if (cfRay && /^[0-9a-f]{8,}-[a-z]{3}$/i.test(cfRay) && cfIp && cfIp.length <= 64 && net.isIP(cfIp) !== 0) {
      return normalizeIp(cfIp);
    }
  }
  return normalizeIp(remote);
}

// Strictly detect genuine local machine browser access vs Cloudflare Tunnel traffic.
// cloudflared connects from 127.0.0.1, so we MUST reject any Cloudflare proxy headers
// and require Host to be localhost / 127.0.0.1 / [::1].
function isGenuineLocalhost(req) {
  const remote = (req.socket && req.socket.remoteAddress) || '';
  if (!isLoopbackIp(remote)) return false;
  if (
    req.headers['cf-connecting-ip'] ||
    req.headers['cf-ray'] ||
    req.headers['cf-visitor'] ||
    req.headers['cf-ipcountry'] ||
    req.headers['cdn-loop']
  ) {
    return false;
  }
  if (
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['x-forwarded-proto'] ||
    req.headers['x-real-ip'] ||
    req.headers['forwarded'] ||
    req.headers['via']
  ) {
    return false;
  }
  const host = String(req.headers.host || '').trim();
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return false;
  const origin = String(req.headers.origin || '').trim();
  if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) return false;
  return true;
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

function getBearerOrCookie(req, headerName, cookieName) {
  const auth = req.headers[headerName] || '';
  if (typeof auth === 'string') {
    if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
    if (auth.trim()) return auth.trim();
  }
  const cookies = parseCookies(req);
  return cookies[cookieName] || '';
}

class SecurityGuard {
  constructor({ vault, store }) {
    this.vault = vault;
    this.store = store;
    this.rateBuckets = new Map(); // key -> number[] timestamps
    this.adminFails = new Map(); // ip -> { count, firstAt, lockedUntil }
  }

  checkRateLimit(bucketKey, maxCount, windowMs) {
    if (!maxCount || maxCount <= 0) return { ok: true, remaining: 999 };
    const now = Date.now();
    let arr = this.rateBuckets.get(bucketKey);
    if (!arr) {
      arr = [];
      this.rateBuckets.set(bucketKey, arr);
    }
    const cutoff = now - windowMs;
    while (arr.length && arr[0] < cutoff) arr.shift();
    if (arr.length >= maxCount) {
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
      return { ok: false, remaining: 0, retryAfterSec };
    }
    arr.push(now);
    // Prune map occasionally
    if (this.rateBuckets.size > 5000) {
      for (const [k, v] of this.rateBuckets) {
        if (!v.length || v[v.length - 1] < cutoff) this.rateBuckets.delete(k);
      }
    }
    return { ok: true, remaining: maxCount - arr.length };
  }

  // Admin brute-force lockout: 5 failures in 10 minutes -> 15 min lock
  isAdminLocked(ip) {
    const rec = this.adminFails.get(ip);
    if (!rec) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (rec.lockedUntil && rec.lockedUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
    }
    if (now - rec.firstAt > 10 * 60 * 1000) {
      this.adminFails.delete(ip);
    }
    return { locked: false, retryAfterSec: 0 };
  }

  recordAdminFail(ip) {
    const now = Date.now();
    let rec = this.adminFails.get(ip);
    if (!rec || now - rec.firstAt > 10 * 60 * 1000) {
      rec = { count: 1, firstAt: now, lockedUntil: 0 };
    } else {
      rec.count += 1;
    }
    if (rec.count >= 5) {
      rec.lockedUntil = now + 15 * 60 * 1000;
      this.store.logAudit({ ip, actor: 'admin', event: 'admin_bruteforce_lock', status: 429, detail: `Locked 15m after ${rec.count} failed logins` });
    }
    this.adminFails.set(ip, rec);
    if (this.adminFails.size > 1000) {
      for (const [k, v] of this.adminFails) {
        if ((!v.lockedUntil || v.lockedUntil <= now) && now - v.firstAt > 10 * 60 * 1000) {
          this.adminFails.delete(k);
        }
      }
    }
    return rec;
  }

  clearAdminFail(ip) {
    this.adminFails.delete(ip);
  }

  canAccessAdminEndpoint(req) {
    const mode = this.vault.get().adminAccessMode || 'public_stealth';
    if (mode === 'localhost_only') {
      return isGenuineLocalhost(req);
    }
    return true;
  }

  verifyAdminRequest(req) {
    if (!this.canAccessAdminEndpoint(req)) return { ok: false, reason: 'localhost_only' };
    const token = getBearerOrCookie(req, 'x-admin-token', 'zt_admin_session') || getBearerOrCookie(req, 'authorization', 'zt_admin_session');
    const payload = this.vault.verifyToken(token, 'admin');
    if (!payload) return { ok: false, reason: 'invalid_token' };
    return { ok: true, payload };
  }

  verifyVisitorRequest(req, settings) {
    const mode = (settings && settings.gateMode) || 'open';
    if (mode === 'open') return { ok: true, mode: 'open' };

    const token = getBearerOrCookie(req, 'x-visitor-token', 'zt_visitor_token');
    const payload = token ? this.vault.verifyToken(token, 'visitor') : null;
    if (payload) {
      const rawCodes = Array.isArray(payload.ics) && payload.ics.length
        ? payload.ics
        : payload.ic
        ? [payload.ic]
        : [];
      const seen = new Set();
      const codes = [];
      for (const c of rawCodes) {
        const clean = String(c || '').trim();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          codes.push(clean);
          if (codes.length >= 20) break;
        }
      }
      const now = Date.now();
      const resolveActiveInvites = () => {
        if (!codes.length || !this.store) return [];
        if (typeof this.store.getInvite === 'function') {
          const act = [];
          for (const c of codes) {
            let inv = this.store.getInvite(c);
            if (inv && inv.enabled && inv.pending_activation && typeof this.store.activateInviteIfNeeded === 'function') {
              inv = this.store.activateInviteIfNeeded(c, now) || inv;
            }
            if (inv && inv.enabled && (!inv.expires_at || inv.expires_at >= now)) {
              act.push(inv);
            }
          }
          return act;
        }
        if (typeof this.store.isInviteActive === 'function') {
          return codes.filter((c) => this.store.isInviteActive(c)).map((c) => ({ code: c }));
        }
        return [];
      };
      if (mode === 'passcode' && (payload.gm === 'passcode' || payload.gm === 'invite')) {
        if (payload.gm === 'invite' && codes.length > 0 && this.store) {
          const activeInvites = resolveActiveInvites();
          if (activeInvites.length > 0) {
            return { ok: true, mode, payload, codes, activeInvites, invite: activeInvites[0] };
          }
        } else if (payload.gm === 'passcode') {
          return { ok: true, mode, payload };
        }
      }
      if (mode === 'invite' && payload.gm === 'invite' && codes.length > 0) {
        const activeInvites = resolveActiveInvites();
        if (activeInvites.length > 0) {
          return { ok: true, mode: 'invite', payload, codes, activeInvites, invite: activeInvites[0] };
        }
      }
    }

    // Admin session bypasses visitor gate when no active visitor invite/passcode token is attached
    if (this.verifyAdminRequest(req).ok) return { ok: true, mode: 'admin' };
    return { ok: false, mode };
  }
}

module.exports = {
  isLoopbackIp,
  getClientIp,
  isGenuineLocalhost,
  parseCookies,
  SecurityGuard,
};
