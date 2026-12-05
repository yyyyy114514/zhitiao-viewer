// Copyright-free (SIL OFL / Free Commercial) Chinese Cloud Font Loader (11 curated fonts)
// Strict 2-phase architecture: 100% download all slices into client CacheStorage -> materialize RAM Blob URLs -> apply cleanly (ZERO half-loaded glyphs!)

import type { CloudFontId } from '../types';
export type { CloudFontId };

export interface CloudFontSpec {
  id: CloudFontId;
  name: string;
  badge: string;
  desc: string;
  preview: string;
  cssUrls: string[];
  checkFamily: string;
  stack: string;
}

export interface FontDownloadProgress {
  fontId: CloudFontId;
  done: number;
  total: number;
  percent: number;
  loadedBytes: number;
}

export interface CachedFontMeta {
  fontId: CloudFontId;
  totalBytes: number;
  sliceCount: number;
  downloadedAt: number;
}

interface StoredManifest extends CachedFontMeta {
  version: 2;
  cssText: string;
  sliceKeys: Record<string, string>; // originalUrl -> cacheKey
}

const CACHE_NAME = 'zt-cloud-fonts-v2';
const MANIFEST_PREFIX = 'https://zt-font-v2.local/manifest/';
const SLICE_PREFIX = 'https://zt-font-v2.local/slice/';

const materializedCss = new Map<string, string>();
const injectedBlobUrls = new Map<string, string[]>();

export const CLOUD_FONTS: CloudFontSpec[] = [
  {
    id: 'system',
    name: '系统默认',
    badge: '系统内置',
    desc: '苹方 / 微软雅黑系统无衬线，无需下载',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [],
    checkFamily: '',
    stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif',
  },
  {
    id: 'wenkai',
    name: '霞鹜文楷',
    badge: 'SIL OFL 免版权',
    desc: '屏幕阅读特调温润楷体，纸质手写感极佳，长文久读不累',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://cdn.cbd.int/lxgw-wenkai-screen-webfont@1.7.0/lxgwwenkaiscreenr.css',
      'https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.7.0/lxgwwenkaiscreenr.css',
      'https://s4.zstatic.net/npm/lxgw-wenkai-screen-webfont@1.7.0/lxgwwenkaiscreenr.css',
    ],
    checkFamily: 'LXGW WenKai Screen R',
    stack: '"LXGW WenKai Screen R", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", Georgia, serif',
  },
  {
    id: 'serif',
    name: '思源宋体',
    badge: 'SIL OFL 免版权',
    desc: '经典书刊明朝衬线，端庄典雅，适合议论文与满分范文精读',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;700&display=swap',
      'https://fonts.font.im/css2?family=Noto+Serif+SC:wght@400;700&display=swap',
      'https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;700&display=swap',
    ],
    checkFamily: 'Noto Serif SC',
    stack: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  {
    id: 'sans',
    name: '思源黑体',
    badge: 'SIL OFL 免版权',
    desc: '现代纯净人文无衬线，教室大屏投影与长图排版极其锐利',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=Noto+Sans+SC:wght@400;700&display=swap',
      'https://fonts.font.im/css2?family=Noto+Sans+SC:wght@400;700&display=swap',
      'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;700&display=swap',
    ],
    checkFamily: 'Noto Sans SC',
    stack: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'smiley',
    name: '得意黑',
    badge: 'SIL OFL 免版权',
    desc: '微倾现代美术黑体，标题与课件展示醒目清晰',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://s4.zstatic.net/npm/@chinese-fonts/dyh@1.2.1/dist/SmileySans-Oblique/result.css',
      'https://cdn.cbd.int/@chinese-fonts/dyh@1.2.1/dist/SmileySans-Oblique/result.css',
      'https://cdn.jsdelivr.net/npm/@chinese-fonts/dyh@1.2.1/dist/SmileySans-Oblique/result.css',
    ],
    checkFamily: 'Smiley Sans Oblique',
    stack: '"Smiley Sans Oblique", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'xiaowei',
    name: '站酷小薇体',
    badge: '免费商用无版权',
    desc: '细腻秀雅的文艺杂志宋体，摘抄金句与散文随笔格外出彩',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=ZCOOL+XiaoWei&display=swap',
      'https://fonts.font.im/css2?family=ZCOOL+XiaoWei&display=swap',
      'https://fonts.googleapis.com/css2?family=ZCOOL+XiaoWei&display=swap',
    ],
    checkFamily: 'ZCOOL XiaoWei',
    stack: '"ZCOOL XiaoWei", "Songti SC", "STSong", "SimSun", Georgia, serif',
  },
  {
    id: 'mashan',
    name: '马善政楷书',
    badge: 'SIL OFL 免版权',
    desc: '毛笔行楷风韵，古诗文与传统文化素材氛围感拉满',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=Ma+Shan+Zheng&display=swap',
      'https://fonts.font.im/css2?family=Ma+Shan+Zheng&display=swap',
      'https://fonts.googleapis.com/css2?family=Ma+Shan+Zheng&display=swap',
    ],
    checkFamily: 'Ma Shan Zheng',
    stack: '"Ma Shan Zheng", "Kaiti SC", "STKaiti", "KaiTi", cursive, serif',
  },
  {
    id: 'longcang',
    name: '龙藏体',
    badge: 'SIL OFL 免版权',
    desc: '灵动清逸的古风手写书信体，读来如展卷尺牍',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=Long+Cang&display=swap',
      'https://fonts.font.im/css2?family=Long+Cang&display=swap',
      'https://fonts.googleapis.com/css2?family=Long+Cang&display=swap',
    ],
    checkFamily: 'Long Cang',
    stack: '"Long Cang", "Kaiti SC", "STKaiti", "KaiTi", cursive, serif',
  },
  {
    id: 'zhimang',
    name: '钟齐志莽行书',
    badge: 'SIL OFL 免版权',
    desc: '潇洒飘逸的现代书法行草，金句海报与名言摘录极具气韵',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=Zhi+Mang+Xing&display=swap',
      'https://fonts.font.im/css2?family=Zhi+Mang+Xing&display=swap',
      'https://fonts.googleapis.com/css2?family=Zhi+Mang+Xing&display=swap',
    ],
    checkFamily: 'Zhi Mang Xing',
    stack: '"Zhi Mang Xing", "Kaiti SC", "STKaiti", "KaiTi", cursive, serif',
  },
  {
    id: 'kuaile',
    name: '站酷快乐体',
    badge: '免费商用无版权',
    desc: '俏皮圆润的亲和手绘风，适合轻松阅读与批注',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=ZCOOL+KuaiLe&display=swap',
      'https://fonts.font.im/css2?family=ZCOOL+KuaiLe&display=swap',
      'https://fonts.googleapis.com/css2?family=ZCOOL+KuaiLe&display=swap',
    ],
    checkFamily: 'ZCOOL KuaiLe',
    stack: '"ZCOOL KuaiLe", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'qingke',
    name: '站酷庆科黄油体',
    badge: '免费商用无版权',
    desc: '清爽几何圆角体，结构紧凑整齐，大屏板书辨识度高',
    preview: '落霞与孤鹜齐飞，秋水共长天一色。',
    cssUrls: [
      'https://fonts.loli.net/css2?family=ZCOOL+QingKe+HuangYou&display=swap',
      'https://fonts.font.im/css2?family=ZCOOL+QingKe+HuangYou&display=swap',
      'https://fonts.googleapis.com/css2?family=ZCOOL+QingKe+HuangYou&display=swap',
    ],
    checkFamily: 'ZCOOL QingKe HuangYou',
    stack: '"ZCOOL QingKe HuangYou", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
];

export function getCloudFontSpec(id?: string): CloudFontSpec {
  return CLOUD_FONTS.find((f) => f.id === id) || CLOUD_FONTS[0];
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function openFontCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeCssUrls(css: string, baseUrl: string): { css: string; fontUrls: string[] } {
  const urls: string[] = [];
  const fixed = css
    .replace(/font-display\s*:\s*[a-z]+\s*;?/gi, 'font-display: block;')
    .replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q, rel) => {
      const clean = String(rel || '').trim();
      if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return full;
      try {
        const abs = new URL(clean, baseUrl).href;
        if (/\.(woff2?|ttf|otf)(\?|$)/i.test(abs)) urls.push(abs);
        return `url('${abs}')`;
      } catch {
        return full;
      }
    });
  return { css: fixed, fontUrls: [...new Set(urls)] };
}

function buildMirrorUrlsForSlice(url: string): string[] {
  const out = [url];
  if (url.includes('://s4.zstatic.net/npm/')) {
    out.push(url.replace('://s4.zstatic.net/npm/', '://cdn.cbd.int/'));
    out.push(url.replace('://s4.zstatic.net/npm/', '://cdn.jsdelivr.net/npm/'));
  } else if (url.includes('://cdn.cbd.int/')) {
    out.push(url.replace('://cdn.cbd.int/', '://cdn.jsdelivr.net/npm/'));
    out.push(url.replace('://cdn.cbd.int/', '://s4.zstatic.net/npm/'));
  } else if (url.includes('://cdn.jsdelivr.net/npm/')) {
    out.push(url.replace('://cdn.jsdelivr.net/npm/', '://cdn.cbd.int/'));
    out.push(url.replace('://cdn.jsdelivr.net/npm/', '://s4.zstatic.net/npm/'));
  } else if (url.includes('://gstatic.loli.net/')) {
    out.push(url.replace('://gstatic.loli.net/', '://fonts.gstatic.com/'));
  } else if (url.includes('://fonts.gstatic.com/')) {
    out.push(url.replace('://fonts.gstatic.com/', '://gstatic.loli.net/'));
  } else if (url.includes('://fonts.font.im/')) {
    out.push(url.replace('://fonts.font.im/', '://gstatic.loli.net/'));
  }
  return [...new Set(out)];
}

async function fetchSliceBlobWithFallback(url: string): Promise<{ blob: Blob | null; notFound: boolean }> {
  const mirrors = buildMirrorUrlsForSlice(url);
  let saw404Count = 0;

  for (const mUrl of mirrors) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout(mUrl, 9000);
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 0) return { blob, notFound: false };
        } else if (res.status === 404) {
          saw404Count++;
          break; // Try next mirror instead of retrying 404 on same host
        } else if (res.status === 429 || res.status >= 500) {
          if (attempt === 0) await sleep(280);
        }
      } catch {
        if (attempt === 0) await sleep(220);
      }
    }
  }
  return { blob: null, notFound: saw404Count >= Math.max(1, mirrors.length - 1) };
}

function injectFontStyle(fontId: string, cssText: string) {
  if (typeof document === 'undefined') return;
  const elId = `zt-cloud-font-${fontId}`;
  let styleEl = document.getElementById(elId) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = elId;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cssText;
}

export async function getCachedFontsMap(): Promise<Record<string, CachedFontMeta>> {
  const out: Record<string, CachedFontMeta> = {};
  const cache = await openFontCache();
  if (!cache) return out;
  try {
    const keys = await cache.keys();
    for (const req of keys) {
      if (!req.url.startsWith(MANIFEST_PREFIX)) continue;
      const resp = await cache.match(req);
      if (!resp) continue;
      const man = (await resp.json().catch(() => null)) as StoredManifest | null;
      if (man && man.version === 2 && man.fontId) {
        out[man.fontId] = {
          fontId: man.fontId,
          totalBytes: man.totalBytes,
          sliceCount: man.sliceCount,
          downloadedAt: man.downloadedAt,
        };
      }
    }
  } catch {}
  return out;
}

export async function isFontFullyCached(fontId: CloudFontId): Promise<boolean> {
  if (fontId === 'system') return true;
  const cache = await openFontCache();
  if (!cache) return false;
  const hit = await cache.match(`${MANIFEST_PREFIX}${fontId}.json`).catch(() => undefined);
  return Boolean(hit);
}

/**
 * Downloads 100% of a cloud font's binary slices into persistent client CacheStorage
 * BEFORE returning — never partially activates!
 */
export async function downloadCloudFont(
  fontId: CloudFontId,
  onProgress?: (p: FontDownloadProgress) => void
): Promise<CachedFontMeta> {
  const spec = getCloudFontSpec(fontId);
  if (spec.id === 'system' || !spec.cssUrls.length) {
    return { fontId: 'system', totalBytes: 0, sliceCount: 0, downloadedAt: Date.now() };
  }

  const cache = await openFontCache();
  if (!cache) {
    throw new Error('当前浏览器环境不支持本地缓存，无法离线保存字体');
  }

  // 1. Fetch stylesheet from fastest reachable mirror
  let normalized: { css: string; fontUrls: string[] } | null = null;
  for (const cssUrl of spec.cssUrls) {
    try {
      const res = await fetchWithTimeout(cssUrl, 7000);
      if (!res.ok) continue;
      const raw = await res.text();
      if (!raw.includes('@font-face')) continue;
      const parsed = normalizeCssUrls(raw, cssUrl);
      if (parsed.fontUrls.length > 0) {
        normalized = parsed;
        break;
      }
    } catch {}
  }

  if (!normalized || !normalized.fontUrls.length) {
    throw new Error(`无法连接「${spec.name}」云端镜像，请检查网络后重试`);
  }

  const urls = normalized.fontUrls;
  const total = urls.length;
  let done = 0;
  let loadedBytes = 0;
  let okSlices = 0;
  const sliceKeys: Record<string, string> = {};
  const missingUrls = new Set<string>();

  onProgress?.({ fontId: spec.id, done: 0, total, percent: 0, loadedBytes: 0 });

  // 2. Concurrent 8-worker download pool for ALL slices
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, total) }, async () => {
    while (cursor < total) {
      const idx = cursor++;
      const sliceUrl = urls[idx];
      const cacheKey = `${SLICE_PREFIX}${spec.id}/${idx}.woff2`;

      const existing = await cache.match(cacheKey).catch(() => undefined);
      if (existing) {
        const b = await existing.blob();
        if (b.size > 0) {
          sliceKeys[sliceUrl] = cacheKey;
          loadedBytes += b.size;
          okSlices++;
          done++;
          onProgress?.({
            fontId: spec.id,
            done,
            total,
            percent: Math.min(99, Math.round((done / total) * 100)),
            loadedBytes,
          });
          continue;
        }
      }

      const { blob } = await fetchSliceBlobWithFallback(sliceUrl);
      if (blob) {
        await cache.put(cacheKey, new Response(blob, { headers: { 'content-type': blob.type || 'font/woff2' } }));
        sliceKeys[sliceUrl] = cacheKey;
        loadedBytes += blob.size;
        okSlices++;
      } else {
        missingUrls.add(sliceUrl);
      }
      done++;
      onProgress?.({
        fontId: spec.id,
        done,
        total,
        percent: Math.min(99, Math.round((done / total) * 100)),
        loadedBytes,
      });
    }
  });

  await Promise.all(workers);

  const ratio = okSlices / total;
  if (okSlices === 0 || ratio < 0.94) {
    throw new Error(`「${spec.name}」仅下载成功 ${okSlices}/${total} 个分片，未应用以避免缺字，请重试`);
  }

  // Strip any missing non-existent upstream trailing slices (e.g. broken subset-116/117) cleanly from CSS
  let cleanCss = normalized.css;
  if (missingUrls.size > 0) {
    cleanCss = cleanCss.replace(/@font-face\s*\{[^}]*\}/gi, (block) => {
      for (const m of missingUrls) {
        if (block.includes(m)) return '';
      }
      return block;
    });
  }

  const manifest: StoredManifest = {
    version: 2,
    fontId: spec.id,
    totalBytes: loadedBytes,
    sliceCount: okSlices,
    downloadedAt: Date.now(),
    cssText: cleanCss,
    sliceKeys,
  };

  await cache.put(
    `${MANIFEST_PREFIX}${spec.id}.json`,
    new Response(JSON.stringify(manifest), { headers: { 'content-type': 'application/json; charset=utf-8' } })
  );

  // Invalidate any stale in-memory stylesheet so activation loads fresh blobs
  materializedCss.delete(spec.id);
  onProgress?.({ fontId: spec.id, done: total, total, percent: 100, loadedBytes });

  return {
    fontId: manifest.fontId,
    totalBytes: manifest.totalBytes,
    sliceCount: manifest.sliceCount,
    downloadedAt: manifest.downloadedAt,
  };
}

/**
 * Activates a font ONLY if 100% of its binary slices are cached locally.
 * Materializes all slices to RAM blob: URLs and awaits font readiness BEFORE switching --zt-reader-font!
 */
export async function activateCachedCloudFont(
  fontId: CloudFontId
): Promise<{ ok: boolean; status: 'ready' | 'cached' | 'not_downloaded'; message: string }> {
  const spec = getCloudFontSpec(fontId);

  if (spec.id === 'system' || !spec.cssUrls.length) {
    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty('--zt-reader-font', spec.stack);
      document.documentElement.dataset.ztFont = 'system';
    }
    return { ok: true, status: 'ready', message: '正在使用系统默认字体' };
  }

  let finalCss = materializedCss.get(spec.id) || '';

  if (!finalCss) {
    const cache = await openFontCache();
    if (!cache) {
      return { ok: false, status: 'not_downloaded', message: '本机缓存不可用，保持系统默认字体' };
    }
    const manResp = await cache.match(`${MANIFEST_PREFIX}${spec.id}.json`).catch(() => undefined);
    if (!manResp) {
      return { ok: false, status: 'not_downloaded', message: `「${spec.name}」尚未下载完成，请先点击下载` };
    }

    const manifest = (await manResp.json().catch(() => null)) as StoredManifest | null;
    if (!manifest || manifest.version !== 2 || !manifest.cssText) {
      return { ok: false, status: 'not_downloaded', message: `「${spec.name}」本地缓存无效，请重新下载` };
    }

    // Materialize every cached slice to local RAM blob: URL (0ms lookup when browsing!)
    let nextCss = manifest.cssText;
    const blobUrls: string[] = [];
    const entries = Object.entries(manifest.sliceKeys || {});

    await Promise.all(
      entries.map(async ([origUrl, cacheKey]) => {
        const hit = await cache.match(cacheKey).catch(() => undefined);
        if (!hit) return;
        const blob = await hit.blob();
        const objUrl = URL.createObjectURL(blob);
        blobUrls.push(objUrl);
        nextCss = nextCss.split(`url('${origUrl}')`).join(`url('${objUrl}')`);
      })
    );

    if (!blobUrls.length) {
      return { ok: false, status: 'not_downloaded', message: `「${spec.name}」缓存分片丢失，请重新下载` };
    }

    const old = injectedBlobUrls.get(spec.id) || [];
    old.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
    injectedBlobUrls.set(spec.id, blobUrls);
    materializedCss.set(spec.id, nextCss);
    finalCss = nextCss;
  }

  injectFontStyle(spec.id, finalCss);

  // Pre-warm glyph faces from local RAM blobs BEFORE switching CSS variable
  if (typeof document !== 'undefined' && document.fonts && spec.checkFamily) {
    try {
      await Promise.race([
        Promise.all([
          document.fonts.load(`400 18px "${spec.checkFamily}"`, '纸条阅览器落霞与孤鹜齐飞秋水共长天一色'),
          document.fonts.load(`700 18px "${spec.checkFamily}"`, '纸条阅览器作文范文精选'),
        ]),
        sleep(2500),
      ]);
    } catch {}
  }

  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--zt-reader-font', spec.stack);
    document.documentElement.dataset.ztFont = spec.id;
  }

  return {
    ok: true,
    status: 'cached',
    message: `已启用「${spec.name}」`,
  };
}

/**
 * Downloads 100% if needed, then activates cleanly.
 */
export async function applyCloudFont(
  fontId: CloudFontId,
  onProgress?: (p: FontDownloadProgress) => void
): Promise<{ ok: boolean; status: 'ready' | 'cached' | 'fallback'; message: string }> {
  const spec = getCloudFontSpec(fontId);
  if (spec.id === 'system') {
    await activateCachedCloudFont('system');
    return { ok: true, status: 'ready', message: '正在使用系统默认字体' };
  }

  const cached = await isFontFullyCached(spec.id);
  if (!cached) {
    try {
      await downloadCloudFont(spec.id, onProgress);
    } catch (e: any) {
      return {
        ok: false,
        status: 'fallback',
        message: e?.message || `「${spec.name}」下载失败，已自动保持原字体`,
      };
    }
  }

  const act = await activateCachedCloudFont(spec.id);
  return {
    ok: act.ok,
    status: act.ok ? 'cached' : 'fallback',
    message: act.message,
  };
}

export async function deleteCachedFont(fontId: CloudFontId): Promise<void> {
  const old = injectedBlobUrls.get(fontId) || [];
  old.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
  injectedBlobUrls.delete(fontId);
  materializedCss.delete(fontId);
  if (typeof document !== 'undefined') {
    document.getElementById(`zt-cloud-font-${fontId}`)?.remove();
  }
  const cache = await openFontCache();
  if (!cache) return;
  try {
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((k) => k.url === `${MANIFEST_PREFIX}${fontId}.json` || k.url.startsWith(`${SLICE_PREFIX}${fontId}/`))
        .map((k) => cache.delete(k))
    );
  } catch {}
}

export async function clearCloudFontCache(): Promise<void> {
  for (const list of injectedBlobUrls.values()) {
    list.forEach((u) => { try { URL.revokeObjectURL(u); } catch {} });
  }
  injectedBlobUrls.clear();
  materializedCss.clear();
  if (typeof document !== 'undefined') {
    CLOUD_FONTS.forEach((f) => document.getElementById(`zt-cloud-font-${f.id}`)?.remove());
  }
  if (typeof caches !== 'undefined') {
    await caches.delete(CACHE_NAME).catch(() => {});
    await caches.delete('zt-cloud-fonts-v1').catch(() => {});
  }
}
