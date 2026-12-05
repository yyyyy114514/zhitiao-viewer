import type React from 'react';

let globalForceProxy = false;

export function setGlobalMediaProxy(on: boolean) {
  globalForceProxy = Boolean(on);
}

export function getGlobalMediaProxy(): boolean {
  return globalForceProxy;
}

const HTTP_ZT_RE = /^http:\/\/((?:[a-z0-9-]+\.)*zuowenzhitiao\.com)(?=\/|$)/i;
const ZT_HOST_RE = /^https?:\/\/(?:[a-z0-9-]+\.)*zuowenzhitiao\.com\//i;

export function upgradeZhitiaoHttps(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return 'https:' + s;
  return s.replace(HTTP_ZT_RE, 'https://$1');
}

export function isZhitiaoMediaUrl(raw?: string | null): boolean {
  const u = upgradeZhitiaoHttps(raw);
  if (!ZT_HOST_RE.test(u)) return false;
  return !/^https:\/\/app1\.zuowenzhitiao\.com\//i.test(u);
}

export function toMediaProxyUrl(raw?: string | null): string {
  const u = upgradeZhitiaoHttps(raw);
  if (!u) return '';
  if (u.startsWith('/api/v1/media')) return u;
  return isZhitiaoMediaUrl(u) ? `/api/v1/media-proxy/img.webp?url=${encodeURIComponent(u)}` : u;
}

export function mediaSrc(raw?: string | null, force?: boolean): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('data:') || s.startsWith('blob:') || s.startsWith('/api/v1/media')) return s;
  let u = upgradeZhitiaoHttps(s);
  if (
    /^https:\/\/zt-cdn\.zuowenzhitiao\.com\//i.test(u) &&
    !u.includes('?') &&
    /\.(png|jpe?g)$/i.test(u)
  ) {
    u = `${u}?imageView2/2/w/1080/format/webp/q/82`;
  }
  const useProxy = force !== undefined ? force : globalForceProxy;
  return useProxy && isZhitiaoMediaUrl(u) ? toMediaProxyUrl(u) : u;
}

// Fast WebP thumbnail compression via Tencent COS CI on zt-cdn.zuowenzhitiao.com (-80%~95% bytes over CF Tunnel!)
export function mediaThumbSrc(raw?: string | null, width = 420, force?: boolean): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('data:') || s.startsWith('blob:') || s.startsWith('/api/v1/media')) return s;
  let u = upgradeZhitiaoHttps(s);
  if (
    /^https:\/\/zt-cdn\.zuowenzhitiao\.com\//i.test(u) &&
    !u.includes('?') &&
    /\.(png|jpe?g|webp)$/i.test(u)
  ) {
    u = `${u}?imageView2/2/w/${width}/format/webp/q/82`;
  }
  const useProxy = force !== undefined ? force : globalForceProxy;
  return useProxy && isZhitiaoMediaUrl(u) ? toMediaProxyUrl(u) : u;
}

export function handleImgError(e: React.SyntheticEvent<HTMLImageElement>, rawUrl?: string | null) {
  const img = e.currentTarget;
  const orig = upgradeZhitiaoHttps(rawUrl || img.dataset.rawSrc || img.currentSrc || img.src);
  if (img.dataset.ztProxyTried !== '1' && orig && !orig.includes('/api/v1/media') && isZhitiaoMediaUrl(orig)) {
    img.dataset.ztProxyTried = '1';
    img.src = toMediaProxyUrl(orig);
    return;
  }
  img.style.visibility = 'hidden';
}
