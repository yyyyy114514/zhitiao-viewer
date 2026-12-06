import { stripEssayAnnotations, entryTitle, type ExportEntry } from './clientExport';
import { ensureCloudFontGlyphs, getCloudFontSpec, type CloudFontId } from './cloudFonts';
import { isZhitiaoMediaUrl, toMediaProxyUrl, upgradeZhitiaoHttps } from './mediaUrl';
import { ensureStructuredArticleHtml, parseZhitiaoTitle } from './quoteFormat';

export type ImageExportTheme = 'paper' | 'parchment' | 'crimson' | 'ink';
export type ImageExportPadding = 'compact' | 'normal' | 'wide';
export type ImageExportDensity = 'high' | 'normal' | 'loose';
export type ImageExportImageMode = 'compact' | 'normal' | 'none';
export type ImageExportFormat = 'png' | 'jpg';
export type ImageExportColumns = 1 | 2 | 3 | 4;
export type ImageExportWrapOverflow = 'screens' | 'slides' | 'horizontal';
export type ImageExportPresetId = 'board' | 'slides' | 'uhd' | 'scroll_h' | 'pc' | 'mobile' | 'custom';

export interface ImageExportOptions {
  preset: ImageExportPresetId;
  theme: ImageExportTheme;
  fontId: CloudFontId;
  width: number; // 480 - 3840
  columns: ImageExportColumns;
  wrapHeight: number; // 0 = balanced uncut; 540 - 3000 = height-wrapped columns
  wrapOverflow: ImageExportWrapOverflow;
  density: ImageExportDensity;
  imageMode: ImageExportImageMode;
  fontSize: number; // 16 - 36
  lineHeight: number; // e.g. 1.5 | 1.58 | 1.68 | 1.85
  padding: ImageExportPadding;
  showMeta: boolean;
  showFooter: boolean;
  footerNote: string;
  format: ImageExportFormat;
}

export interface ImageExportPreset {
  id: Exclude<ImageExportPresetId, 'custom'>;
  label: string;
  shortDesc: string;
  patch: Partial<ImageExportOptions>;
}

export const IMAGE_EXPORT_PRESETS: ImageExportPreset[] = [
  {
    id: 'board',
    label: '教室大屏 1080P',
    shortDesc: '1920×1080 三栏分屏讲义',
    patch: {
      preset: 'board',
      width: 1920,
      columns: 3,
      wrapHeight: 1080,
      wrapOverflow: 'screens',
      density: 'high',
      imageMode: 'compact',
      fontSize: 21,
      lineHeight: 1.58,
      padding: 'compact',
    },
  },
  {
    id: 'slides',
    label: '大屏翻页课件',
    shortDesc: '1920×1080 独立课件多图',
    patch: {
      preset: 'slides',
      width: 1920,
      columns: 3,
      wrapHeight: 1080,
      wrapOverflow: 'slides',
      density: 'high',
      imageMode: 'compact',
      fontSize: 21,
      lineHeight: 1.58,
      padding: 'compact',
    },
  },
  {
    id: 'uhd',
    label: '4K 超清大屏',
    shortDesc: '2560×1440 四栏超清分屏',
    patch: {
      preset: 'uhd',
      width: 2560,
      columns: 4,
      wrapHeight: 1440,
      wrapOverflow: 'screens',
      density: 'high',
      imageMode: 'compact',
      fontSize: 22,
      lineHeight: 1.5,
      padding: 'compact',
    },
  },
  {
    id: 'scroll_h',
    label: '定高横卷长屏',
    shortDesc: '1080 定高横向扩展分栏',
    patch: {
      preset: 'scroll_h',
      width: 1920,
      columns: 3,
      wrapHeight: 1080,
      wrapOverflow: 'horizontal',
      density: 'high',
      imageMode: 'compact',
      fontSize: 21,
      lineHeight: 1.58,
      padding: 'compact',
    },
  },
  {
    id: 'pc',
    label: 'PC 宽屏双栏',
    shortDesc: '1440×960 宽屏双栏分屏',
    patch: {
      preset: 'pc',
      width: 1440,
      columns: 2,
      wrapHeight: 960,
      wrapOverflow: 'screens',
      density: 'high',
      imageMode: 'compact',
      fontSize: 21,
      lineHeight: 1.58,
      padding: 'compact',
    },
  },
  {
    id: 'mobile',
    label: '手机竖屏长图',
    shortDesc: '750 单栏竖版长图',
    patch: {
      preset: 'mobile',
      width: 750,
      columns: 1,
      wrapHeight: 0,
      wrapOverflow: 'screens',
      density: 'normal',
      imageMode: 'normal',
      fontSize: 24,
      lineHeight: 1.68,
      padding: 'normal',
    },
  },
];

interface TextRun {
  text: string;
  bold?: boolean;
  highlight?: 'red' | 'gold' | 'green';
}

type RenderBlock =
  | { type: 'heading'; text: string; pill?: boolean }
  | { type: 'paragraph'; runs: TextRun[]; centered?: boolean }
  | { type: 'quote'; runs: TextRun[]; title?: string }
  | { type: 'image'; url: string; widthPct?: number }
  | { type: 'divider' };

export interface ParsedImageDoc {
  title: string;
  subtitle: string;
  badges: string[];
  metaLine: string;
  coverUrl: string;
  blocks: RenderBlock[];
  imageUrls: string[];
}

export interface CanvasRenderMetrics {
  pixelWidth: number;
  pixelHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
  imageCount: number;
  columns: number;
  totalColumns: number;
  screenCount: number;
  pageCount: number;
  wrapHeight: number;
  wrapOverflow: ImageExportWrapOverflow;
}

export interface GeneratedImagePage {
  index: number;
  dataUrl: string;
  blob: Blob | null;
  blobUrl: string;
  safeImgSrc: string;
  pixelWidth: number;
  pixelHeight: number;
}

// Chromium enforces url::kMaxURLChars = 2,097,152 (2 MB) across renderer->browser IPC for context menus / long-press save.
// Keep data: URLs safely below 1.85M chars; automatically use short ~55-char blob: URL when larger!
const SAFE_DATA_URL_MAX_CHARS = 1_850_000;

interface ThemePalette {
  outerBg: string;
  cardBg: string;
  border: string;
  ink: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  gold: string;
  green: string;
  quoteBg: string;
  quoteBorder: string;
  badgeBg: string;
  badgeText: string;
}

const PALETTES: Record<ImageExportTheme, ThemePalette> = {
  paper: {
    outerBg: '#F4F1EA',
    cardBg: '#FFFFFF',
    border: '#E8E2D5',
    ink: '#1F1E1B',
    muted: '#746F65',
    accent: '#C3241E',
    accentSoft: '#FCEAEA',
    accentText: '#FFFFFF',
    gold: '#A97319',
    green: '#167D38',
    quoteBg: '#FAF7F0',
    quoteBorder: '#D3AF66',
    badgeBg: '#FCEAEA',
    badgeText: '#B8211C',
  },
  parchment: {
    outerBg: '#EAE0C8',
    cardBg: '#F8F1E1',
    border: '#DFCFAF',
    ink: '#2E261B',
    muted: '#736550',
    accent: '#A9201B',
    accentSoft: '#F1DEC8',
    accentText: '#FFFDF8',
    gold: '#8D5E12',
    green: '#1C6C36',
    quoteBg: '#F1E7D2',
    quoteBorder: '#B98D3E',
    badgeBg: '#EFE0C6',
    badgeText: '#8C1F1A',
  },
  crimson: {
    outerBg: '#240E0D',
    cardBg: '#321413',
    border: '#542321',
    ink: '#F8F1E4',
    muted: '#C7AFA3',
    accent: '#E4B76E',
    accentSoft: '#4A1F1D',
    accentText: '#2A1110',
    gold: '#F0CA82',
    green: '#79D99B',
    quoteBg: '#3F1A18',
    quoteBorder: '#E4B76E',
    badgeBg: '#4E211F',
    badgeText: '#F4D59B',
  },
  ink: {
    outerBg: '#121316',
    cardBg: '#1B1D22',
    border: '#2D3038',
    ink: '#EAE6DD',
    muted: '#9B9890',
    accent: '#D3AF66',
    accentSoft: '#272930',
    accentText: '#16171A',
    gold: '#E7C57E',
    green: '#70D996',
    quoteBg: '#23262D',
    quoteBorder: '#D3AF66',
    badgeBg: '#2A2D35',
    badgeText: '#E7C57E',
  },
};

// CJK Kinsoku: characters that should not start a wrapped line
const NO_LINE_START = new Set('，。！？；：、）】》」』”’.,!?;:)]}%~·…—');

const IMG_CACHE_MAX = 120;
const imgCache = new Map<string, HTMLImageElement>();

function loadBlobAsImage(blob: Blob): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img.naturalWidth > 0 ? img : null);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(null);
    };
    img.src = objUrl;
  });
}

function loadDataUrlAsImage(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

async function fetchImageBlob(url: string, credentials: RequestCredentials, timeoutMs = 6000): Promise<Blob | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      mode: url.startsWith('/') ? 'same-origin' : 'cors',
      credentials,
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) return null;
    return await res.blob();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadSafeCanvasImage(rawUrl: string): Promise<HTMLImageElement | null> {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;
  if (imgCache.has(clean)) return imgCache.get(clean) || null;

  let loaded: HTMLImageElement | null = null;
  if (clean.startsWith('data:image/')) {
    loaded = await loadDataUrlAsImage(clean);
  } else if (clean.startsWith('/api/v1/media/') || clean.startsWith('/api/v1/media?')) {
    const sameOriginBlob = await fetchImageBlob(clean, 'same-origin', 7000);
    if (sameOriginBlob) loaded = await loadBlobAsImage(sameOriginBlob);
  } else {
    const upgraded = upgradeZhitiaoHttps(clean);
    if (isZhitiaoMediaUrl(upgraded)) {
      const proxyBlob = await fetchImageBlob(toMediaProxyUrl(upgraded), 'same-origin', 7000);
      if (proxyBlob) loaded = await loadBlobAsImage(proxyBlob);
    }
    if (!loaded && /^https?:\/\//i.test(upgraded)) {
      const directBlob = await fetchImageBlob(upgraded, 'omit', 5000);
      if (directBlob) loaded = await loadBlobAsImage(directBlob);
    }
  }

  if (loaded) {
    if (imgCache.size >= IMG_CACHE_MAX) {
      const oldest = imgCache.keys().next().value;
      if (oldest !== undefined) imgCache.delete(oldest);
    }
    imgCache.set(clean, loaded);
  }
  return loaded;
}

export async function preloadDocImages(urls: string[]): Promise<Map<string, HTMLImageElement>> {
  const out = new Map<string, HTMLImageElement>();
  const uniq = [...new Set(urls.filter(Boolean))].slice(0, 24);
  await Promise.all(
    uniq.map(async (u) => {
      const img = await loadSafeCanvasImage(u);
      if (img) out.set(u, img);
    })
  );
  return out;
}

function detectHighlight(style: string): TextRun['highlight'] {
  const low = style.toLowerCase().replace(/\s+/g, '');
  if (low.includes('color:rgb(195') || low.includes('color:#c3241e') || low.includes('color:#b52324')) return 'red';
  if (low.includes('color:rgb(21,132,21)') || low.includes('color:#158415')) return 'green';
  if (low.includes('color:rgb(211,175,102)') || low.includes('color:rgb(184,125,20)')) return 'gold';
  return undefined;
}

function parseImgWidthPct(el: Element): number | undefined {
  const st = el.getAttribute('style') || '';
  const m = st.match(/width\s*:\s*(\d+(?:\.\d+)?)%/i);
  if (m) {
    const v = Number(m[1]);
    if (v >= 10 && v <= 100) return v;
  }
  return undefined;
}

function extractRuns(node: Node, inherited: { bold?: boolean; highlight?: TextRun['highlight'] } = {}): TextRun[] {
  const runs: TextRun[] = [];
  const walk = (n: Node, cur: { bold?: boolean; highlight?: TextRun['highlight'] }) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const txt = (n.textContent || '').replace(/\r/g, '');
      if (txt) runs.push({ text: txt, bold: cur.bold, highlight: cur.highlight });
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as HTMLElement;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IMG') return;
    if (el.getAttribute('style')?.replace(/\s+/g, '').includes('display:none')) return;
    if (el.classList.contains('zt-note-badge') || el.classList.contains('zt-quote-cta')) return;
    if (tag === 'BR') {
      runs.push({ text: '\n' });
      return;
    }
    const st = el.getAttribute('style') || '';
    const isBold = cur.bold || tag === 'STRONG' || tag === 'B' || /font-weight\s*:\s*(bold|[6-9]00)/i.test(st);
    const hl = detectHighlight(st) || cur.highlight;
    el.childNodes.forEach((child) => walk(child, { bold: isBold, highlight: hl }));
  };
  walk(node, inherited);

  const merged: TextRun[] = [];
  for (const r of runs) {
    const clean = r.text.replace(/[ \t\u00a0]+/g, ' ');
    if (!clean) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.bold === r.bold && prev.highlight === r.highlight && clean !== '\n' && prev.text !== '\n') {
      prev.text += clean;
    } else {
      merged.push({ ...r, text: clean });
    }
  }
  return merged;
}

function runsPlainText(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('').trim();
}

function parseHtmlToBlocks(rawHtml: string, imageUrls: string[]): RenderBlock[] {
  const rawBlocks: RenderBlock[] = [];
  const cleanHtml = stripEssayAnnotations(rawHtml);
  if (!cleanHtml.trim()) return rawBlocks;

  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanHtml, 'text/html');
  doc.querySelectorAll('script, style, iframe, object, embed').forEach((n) => n.remove());
  doc.querySelectorAll('[style*="display:none"], [style*="display: none"]').forEach((n) => n.remove());

  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV',
    'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'HR', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE',
  ]);

  const visitContainerNodes = (container: HTMLElement) => {
    let inlineBuf: TextRun[] = [];
    const flushInline = () => {
      if (runsPlainText(inlineBuf)) {
        rawBlocks.push({ type: 'paragraph', runs: inlineBuf });
      }
      inlineBuf = [];
    };
    for (const node of Array.from(container.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = (node.textContent || '').replace(/\r/g, '');
        if (t) inlineBuf.push({ text: t });
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const childEl = node as HTMLElement;
      const cTag = childEl.tagName;
      if (cTag === 'BR') {
        flushInline();
        continue;
      }
      if (cTag === 'IMG' || BLOCK_TAGS.has(cTag) || childEl.classList.contains('quote_block')) {
        flushInline();
        visitElement(childEl);
        continue;
      }
      const subRuns = extractRuns(childEl);
      if (subRuns.length) inlineBuf.push(...subRuns);
    }
    flushInline();
  };

  const visitElement = (el: HTMLElement) => {
    const tag = el.tagName;

    if (el.classList.contains('quote_block') || tag === 'FIGURE') {
      const qTitle = el.querySelector('.quote_title')?.textContent?.trim() || '';
      const qBody = el.querySelector('.quote_contents, .quote_content')?.textContent?.trim() || '';
      if (el.classList.contains('quote_block') || qTitle || qBody) {
        if (qTitle || qBody) {
          rawBlocks.push({
            type: 'quote',
            title: qTitle || undefined,
            runs: [{ text: qBody || qTitle }],
          });
        }
        return;
      }
      // Regular <figure> without quote metadata: fall through to visit child <img> / <figcaption>
    }

    if (tag === 'BLOCKQUOTE') {
      const runs = extractRuns(el);
      if (runsPlainText(runs)) rawBlocks.push({ type: 'quote', runs });
      return;
    }

    if (tag === 'HR') {
      rawBlocks.push({ type: 'divider' });
      return;
    }

    if (tag === 'IMG') {
      const cls = el.className || '';
      const link = (el.getAttribute('link') || '').toLowerCase();
      if (/wxJump|coureJump|TextRemarks/i.test(cls) || /openvip|vipmember|shop|course/i.test(link)) return;
      const src = (el.getAttribute('src') || el.getAttribute('data-src') || '').trim();
      if (src && !/pic_article_notes_/i.test(src)) {
        imageUrls.push(src);
        rawBlocks.push({ type: 'image', url: src, widthPct: parseImgWidthPct(el) });
      }
      return;
    }

    if (/^H[1-4]$/.test(tag)) {
      const txt = (el.textContent || '').trim();
      if (txt) rawBlocks.push({ type: 'heading', text: txt, pill: true });
      return;
    }

    if (tag === 'P' || tag === 'LI') {
      const imgs = Array.from(el.querySelectorAll('img'));
      for (const img of imgs) {
        const cls = img.className || '';
        const link = (img.getAttribute('link') || '').toLowerCase();
        if (/wxJump|coureJump|TextRemarks/i.test(cls) || /openvip|vipmember|shop|course/i.test(link)) continue;
        const src = (img.getAttribute('src') || img.getAttribute('data-src') || '').trim();
        if (src && !/pic_article_notes_/i.test(src)) {
          imageUrls.push(src);
          rawBlocks.push({ type: 'image', url: src, widthPct: parseImgWidthPct(img) });
        }
      }

      const runs = extractRuns(el);
      const plain = runsPlainText(runs);
      if (!plain) return;

      const style = (el.getAttribute('style') || '').replace(/\s+/g, '').toLowerCase();
      const firstSpanStyle = (el.querySelector('span')?.getAttribute('style') || '').replace(/\s+/g, '').toLowerCase();
      const isCrimsonPill =
        firstSpanStyle.includes('background-color:rgb(195') || firstSpanStyle.includes('background-color:#c3241e');
      const isCenteredHeading = style.includes('text-align:center') && plain.length <= 36;

      if (isCrimsonPill && plain.length <= 44) {
        rawBlocks.push({ type: 'heading', text: plain, pill: true });
      } else if (/^([一二三四五六七八九十]+、|【.+】|[①②③④⑤⑥⑦⑧⑨⑩])/.test(plain) && plain.length <= 42) {
        rawBlocks.push({ type: 'heading', text: plain, pill: false });
      } else {
        rawBlocks.push({ type: 'paragraph', runs, centered: isCenteredHeading });
      }
      return;
    }

    const hasChildBlock = Array.from(el.children).some((c) => {
      const ct = c.tagName;
      return ct === 'IMG' || BLOCK_TAGS.has(ct) || c.classList.contains('quote_block');
    });
    if (!el.children.length && !hasChildBlock) {
      const runs = extractRuns(el);
      if (runsPlainText(runs)) rawBlocks.push({ type: 'paragraph', runs });
      return;
    }
    visitContainerNodes(el);
  };

  visitContainerNodes(doc.body);

  if (!rawBlocks.length) {
    const fallbackText = (doc.body.textContent || '').trim();
    if (fallbackText) {
      fallbackText.split(/\n+/).forEach((line) => {
        if (line.trim()) rawBlocks.push({ type: 'paragraph', runs: [{ text: line.trim() }] });
      });
    }
  }

  // Density pass: merge standalone numeric section badges ("1", "02") with immediately following heading
  const compactBlocks: RenderBlock[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const cur = rawBlocks[i];
    const next = rawBlocks[i + 1];
    if (
      cur.type === 'heading' &&
      /^(?:0?\d|[一二三四五六七八九十]+)$/.test(cur.text.trim()) &&
      next &&
      next.type === 'heading'
    ) {
      compactBlocks.push({
        type: 'heading',
        text: `${cur.text.trim()} · ${next.text.trim()}`,
        pill: true,
      });
      i++;
      continue;
    }
    compactBlocks.push(cur);
  }
  return compactBlocks;
}

export function parseEntryToImageDoc(entry: ExportEntry): ParsedImageDoc {
  const title = entryTitle(entry);
  const imageUrls: string[] = [];

  if (entry.kind === 'post') {
    const p = entry.data;
    const badges = p.circle?.name ? [p.circle.name] : ['社区练笔'];
    const metaParts = [p.author || '纸条读者'];
    if (p.praiseCount) metaParts.push(`${p.praiseCount} 赞`);
    if (p.collectCount) metaParts.push(`${p.collectCount} 收藏`);
    const blocks: RenderBlock[] = [];
    const text = (p.text || '').trim();
    text.split(/\n+/).forEach((para) => {
      if (para.trim()) blocks.push({ type: 'paragraph', runs: [{ text: para.trim() }] });
    });
    for (const im of p.images || []) {
      if (im?.picPath) {
        imageUrls.push(im.picPath);
        blocks.push({ type: 'image', url: im.picPath });
      }
    }
    return { title, subtitle: '', badges, metaLine: metaParts.join(' · '), coverUrl: '', blocks, imageUrls };
  }

  if (entry.kind === 'topic') {
    const t = entry.data;
    const badges = t.tags ? [t.tags] : ['作文真题'];
    const blocks: RenderBlock[] = [];
    if (t.topic) {
      blocks.push({ type: 'heading', text: '作文题目', pill: true });
      blocks.push({ type: 'quote', runs: [{ text: t.topic.trim() }] });
    }
    if (t.aiAnalysis) {
      blocks.push({ type: 'heading', text: '智能解析思路', pill: true });
      blocks.push(...parseHtmlToBlocks(t.aiAnalysis, imageUrls));
    }
    if (t.aiExample?.example) {
      blocks.push({ type: 'heading', text: t.aiExample.title || '参考范文', pill: true });
      blocks.push(...parseHtmlToBlocks(t.aiExample.example, imageUrls));
    }
    return {
      title,
      subtitle: '',
      badges,
      metaLine: t.grades ? `适用学段：${t.grades}` : '纸条真题库',
      coverUrl: '',
      blocks,
      imageUrls,
    };
  }

  const a = entry.data;
  const parsedTitle = parseZhitiaoTitle(a.title, { coverPic: a.coverPic, wordCount: a.wordCount });
  const badges = [...(a.categories?.primary || []), ...(a.categories?.secondary || []).slice(0, 2)].slice(0, 4);
  const metaParts: string[] = [a.author || '纸条君'];
  if (a.wordCount) metaParts.push(`约 ${a.wordCount} 字`);
  const structuredHtml = ensureStructuredArticleHtml(a.contentHtml || a.text || '');
  const blocks = parseHtmlToBlocks(structuredHtml, imageUrls);
  const coverUrl = a.coverPic && !imageUrls.includes(a.coverPic) ? a.coverPic : '';
  if (coverUrl) imageUrls.unshift(coverUrl);

  return {
    title: parsedTitle.isQuote ? parsedTitle.multilineText : title,
    subtitle: a.subtitle ? parseZhitiaoTitle(a.subtitle, { forceQuote: parsedTitle.isQuote }).multilineText : '',
    badges,
    metaLine: metaParts.join(' · '),
    coverUrl,
    blocks,
    imageUrls,
  };
}

interface StyledSegment {
  text: string;
  bold?: boolean;
  highlight?: TextRun['highlight'];
  width: number;
}

type WrappedLine = StyledSegment[];

function wrapPlainText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) {
      lines.push('');
      continue;
    }
    let cur = '';
    for (const ch of para) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxWidth && cur) {
        if (NO_LINE_START.has(ch) && cur.length > 1) {
          lines.push(test);
          cur = '';
          continue;
        }
        lines.push(cur);
        cur = ch;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function wrapRuns(
  ctx: CanvasRenderingContext2D,
  runs: TextRun[],
  maxWidth: number,
  fontSize: number,
  fontStack: string
): WrappedLine[] {
  const lines: WrappedLine[] = [];
  let curLine: StyledSegment[] = [];
  let curX = 0;

  const pushSegment = (text: string, bold: boolean | undefined, highlight: TextRun['highlight'], width: number) => {
    const prev = curLine[curLine.length - 1];
    if (prev && prev.bold === bold && prev.highlight === highlight) {
      prev.text += text;
      prev.width += width;
    } else {
      curLine.push({ text, bold, highlight, width });
    }
    curX += width;
  };

  const flush = () => {
    lines.push(curLine);
    curLine = [];
    curX = 0;
  };

  for (const run of runs) {
    ctx.font = `${run.bold ? 700 : 400} ${fontSize}px ${fontStack}`;
    for (const ch of run.text) {
      if (ch === '\n') {
        flush();
        continue;
      }
      const w = ctx.measureText(ch).width;
      if (curX + w > maxWidth && curLine.length > 0) {
        if (NO_LINE_START.has(ch)) {
          pushSegment(ch, run.bold, run.highlight, w);
          flush();
          continue;
        }
        flush();
      }
      pushSegment(ch, run.bold, run.highlight, w);
    }
  }
  if (curLine.length) flush();
  return lines;
}

function drawRoundedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  ctx.drawImage(img, x, y, w, h);
  ctx.restore();
}

type FlowItem =
  | {
      kind: 'heading';
      lines: string[];
      pill?: boolean;
      h: number;
      gapAfter: number;
      keepWithNext: boolean;
    }
  | {
      kind: 'line';
      line: WrappedLine;
      centered?: boolean;
      h: number;
      gapAfter: number;
    }
  | {
      kind: 'quote';
      titleLines: string[];
      lines: WrappedLine[];
      boxH: number;
      padX: number;
      padY: number;
      h: number;
      gapAfter: number;
    }
  | {
      kind: 'image';
      img: HTMLImageElement;
      drawW: number;
      drawH: number;
      h: number;
      gapAfter: number;
    }
  | {
      kind: 'divider';
      h: number;
      gapAfter: number;
    };

interface PlacedItem {
  band: number;
  col: number;
  x: number;
  y: number;
  item: FlowItem;
}

interface ScreenBand {
  index: number;
  topY: number;
  height: number;
  bodyTop: number;
  bodyEndY: number;
  colCount: number;
  runningHeaderY: number | null;
  foldDividerY: number | null;
  footerTopY: number | null;
}

interface ComputedLayout {
  W: number;
  H: number;
  outerPad: number;
  innerPadX: number;
  innerPadY: number;
  contentX: number;
  contentW: number;
  columns: number;
  totalColumns: number;
  colGap: number;
  colW: number;
  wrapHeight: number;
  wrapOverflow: ImageExportWrapOverflow;
  bodySize: number;
  lineH: number;
  titleSize: number;
  titleLineH: number;
  subSize: number;
  subLineH: number;
  pal: ThemePalette;
  fontStack: string;
  uiFont: string;
  showBadges: boolean;
  titleLines: string[];
  subLines: string[];
  headerCover: { img: HTMLImageElement; x: number; y: number; w: number; h: number } | null;
  bannerCover: { img: HTMLImageElement; x: number; y: number; w: number; h: number } | null;
  headerBottomY: number;
  bodyStartY: number;
  bodyEndY: number;
  bands: ScreenBand[];
  placed: PlacedItem[];
  imageCount: number;
  footerTopY: number | null;
}

function computeLayout(
  measureCtx: CanvasRenderingContext2D,
  doc: ParsedImageDoc,
  opts: ImageExportOptions,
  images: Map<string, HTMLImageElement>
): ComputedLayout {
  const pal = PALETTES[opts.theme] || PALETTES.paper;
  const fontStack = getCloudFontSpec(opts.fontId).stack;
  const uiFont = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif';

  const baseW = Math.max(480, Math.min(3840, Math.round(Number(opts.width) || 1920)));
  const columns =
    baseW < 860
      ? 1
      : baseW < 1260
      ? Math.min(2, opts.columns)
      : baseW < 1760
      ? Math.min(3, opts.columns)
      : Math.min(4, opts.columns);

  const wrapHeight = opts.wrapHeight > 0 ? Math.max(540, Math.min(3000, Math.round(opts.wrapHeight))) : 0;
  const wrapOverflow: ImageExportWrapOverflow = wrapHeight > 0 ? opts.wrapOverflow || 'screens' : 'screens';

  const densityScale = opts.density === 'high' ? 0.72 : opts.density === 'loose' ? 1.22 : 1.0;
  const padMult = opts.padding === 'compact' ? 0.68 : opts.padding === 'wide' ? 1.3 : 1.0;
  const basePad = baseW >= 1600 ? 30 : baseW >= 1100 ? 26 : 20;

  const outerPad = Math.max(10, Math.round(basePad * padMult));
  const innerPadX = Math.max(20, Math.round((baseW >= 1600 ? 44 : baseW >= 1100 ? 36 : 30) * padMult));
  const innerPadY = Math.max(18, Math.round((baseW >= 1600 ? 32 : 28) * padMult));
  const baseContentW = baseW - outerPad * 2 - innerPadX * 2;
  const contentX = outerPad + innerPadX;

  const colGap = columns > 1 ? Math.round((opts.density === 'high' ? 28 : 38) * (baseW >= 2200 ? 1.15 : 1)) : 0;
  const colW = Math.floor((baseContentW - colGap * (columns - 1)) / columns);

  const bodySize = Math.max(16, Math.min(36, Math.round(opts.fontSize)));
  const lineH = Math.round(bodySize * (opts.lineHeight || 1.58));
  const paraGap = Math.max(5, Math.round(bodySize * 0.44 * densityScale));
  const titleSize = Math.round(bodySize * (baseW >= 1400 ? 1.44 : 1.32));
  const titleLineH = Math.round(titleSize * 1.28);
  const subSize = Math.round(bodySize * 0.84);
  const subLineH = Math.round(subSize * 1.42);
  const footerH = opts.showFooter ? Math.round(48 * (baseW >= 1400 ? 1 : 0.92)) : 6;

  // 1. Measure Header (Band 0)
  let y = outerPad + innerPadY;
  const headerStartY = y;

  let headerCover: ComputedLayout['headerCover'] = null;
  let bannerCover: ComputedLayout['bannerCover'] = null;
  let renderedImgCount = 0;

  const coverImg = opts.imageMode !== 'none' && doc.coverUrl ? images.get(doc.coverUrl) || null : null;
  const useSideCover = Boolean(coverImg && (baseW >= 1000 || opts.density === 'high' || wrapHeight > 0));
  let headerTextW = baseContentW;

  if (coverImg && useSideCover) {
    const thumbW = Math.min(Math.round(baseContentW * 0.18), opts.imageMode === 'compact' ? 184 : 240);
    const ratio = coverImg.naturalHeight / coverImg.naturalWidth;
    const thumbH = Math.min(Math.round(thumbW * ratio), opts.imageMode === 'compact' ? 124 : 172);
    headerCover = {
      img: coverImg,
      x: contentX + baseContentW - thumbW,
      y: headerStartY,
      w: thumbW,
      h: thumbH,
    };
    headerTextW = baseContentW - thumbW - 22;
    renderedImgCount++;
  }

  const showBadges = opts.showMeta && doc.badges.length > 0;
  y += showBadges ? Math.round(bodySize * 1.18) + 8 : 12;

  measureCtx.font = `700 ${titleSize}px ${fontStack}`;
  const titleLines = wrapPlainText(measureCtx, doc.title, headerTextW);
  y += titleLines.length * titleLineH + 4;

  let subLines: string[] = [];
  if (doc.subtitle) {
    measureCtx.font = `400 ${subSize}px ${fontStack}`;
    subLines = wrapPlainText(measureCtx, doc.subtitle, headerTextW);
    y += subLines.length * subLineH + 4;
  }

  if (opts.showMeta && doc.metaLine) {
    y += Math.round(bodySize * 0.78) + 6;
  }

  if (headerCover) {
    y = Math.max(y, headerCover.y + headerCover.h + 8);
  }

  const headerBottomY = y + 4;
  y = headerBottomY + Math.round(14 * densityScale);

  if (coverImg && !useSideCover) {
    const ratio = coverImg.naturalHeight / coverImg.naturalWidth;
    const drawW = baseContentW;
    const drawH = Math.min(Math.round(drawW * ratio), Math.round(baseW * 0.56));
    bannerCover = { img: coverImg, x: contentX, y, w: drawW, h: drawH };
    y += drawH + Math.round(paraGap * 1.15);
    renderedImgCount++;
  }

  const bodyStartY = y;

  // Estimate per-band usable column height when wrapHeight > 0 so inline images / tall quotes fit cleanly!
  const estBand0MaxH =
    wrapHeight > 0 ? Math.max(220, wrapHeight - bodyStartY - outerPad - innerPadY - footerH - 12) : 0;
  const estNextBandMaxH =
    wrapHeight > 0 ? Math.max(260, wrapHeight - outerPad * 2 - innerPadY * 2 - footerH - 54) : 0;
  const safeWrapColH = wrapHeight > 0 ? Math.min(estBand0MaxH, estNextBandMaxH) : 0;

  // 2. Build Flow Items for 100% of doc.blocks (NEVER truncate a single sentence!)
  const flowItems: FlowItem[] = [];
  const rawCompactImgMaxH = Math.round(opts.density === 'high' ? 195 : 265);
  const rawNormalImgMaxH = Math.round(Math.min(colW * 0.92, 540));
  const compactImgMaxH = safeWrapColH > 0 ? Math.min(rawCompactImgMaxH, Math.max(120, Math.floor(safeWrapColH * 0.48))) : rawCompactImgMaxH;
  const normalImgMaxH = safeWrapColH > 0 ? Math.min(rawNormalImgMaxH, Math.max(140, Math.floor(safeWrapColH * 0.58))) : rawNormalImgMaxH;

  for (const blk of doc.blocks) {
    if (blk.type === 'divider') {
      flowItems.push({ kind: 'divider', h: 12, gapAfter: Math.round(paraGap * 0.55) });
      continue;
    }

    if (blk.type === 'image') {
      if (opts.imageMode === 'none') continue;
      const im = images.get(blk.url);
      if (!im || im.naturalWidth < 36 || im.naturalHeight < 36) continue;

      const pct = blk.widthPct ? Math.max(22, Math.min(100, blk.widthPct)) / 100 : undefined;
      const maxH = opts.imageMode === 'compact' ? compactImgMaxH : normalImgMaxH;
      let targetW = pct
        ? Math.min(colW, Math.round(colW * Math.min(pct * 1.15, 0.75)))
        : opts.imageMode === 'compact'
        ? Math.min(colW, Math.round(colW * 0.8))
        : colW;

      const ratio = im.naturalHeight / im.naturalWidth;
      let drawH = Math.round(targetW * ratio);
      if (drawH > maxH) {
        drawH = maxH;
        targetW = Math.min(colW, Math.max(76, Math.round(drawH / ratio)));
      }
      flowItems.push({
        kind: 'image',
        img: im,
        drawW: targetW,
        drawH,
        h: drawH,
        gapAfter: Math.round(paraGap * 0.85),
      });
      renderedImgCount++;
      continue;
    }

    if (blk.type === 'heading') {
      const hSize = Math.round(bodySize * 1.05);
      const hLineH = Math.round(hSize * 1.34);
      measureCtx.font = `700 ${hSize}px ${fontStack}`;
      const hLines = wrapPlainText(measureCtx, blk.text, colW - 26);
      const h = hLines.length * hLineH + (blk.pill ? 12 : 6);
      flowItems.push({
        kind: 'heading',
        lines: hLines,
        pill: blk.pill,
        h,
        gapAfter: Math.round(paraGap * 0.8),
        keepWithNext: true,
      });
      continue;
    }

    if (blk.type === 'quote') {
      const qPadX = Math.round(14 * densityScale + 4);
      const qPadY = Math.round(10 * densityScale + 3);
      const qSize = Math.round(bodySize * 0.92);
      const qLineH = Math.round(qSize * (opts.lineHeight || 1.58));
      const innerW = Math.max(96, colW - qPadX * 2 - 6);
      let tLines: string[] = [];
      if (blk.title) {
        measureCtx.font = `700 ${Math.round(qSize * 1.03)}px ${fontStack}`;
        tLines = wrapPlainText(measureCtx, blk.title, innerW);
      }
      const qLines = wrapRuns(measureCtx, blk.runs, innerW, qSize, fontStack);
      const titleH = tLines.length ? tLines.length * Math.round(qSize * 1.38) + 5 : 0;

      // In height-wrapped mode, split ultra-long quotes cleanly across column turns so nothing overflows!
      const maxQuoteH = safeWrapColH > 0 ? Math.max(160, Math.floor(safeWrapColH * 0.72)) : Infinity;
      const fullBoxH = qPadY * 2 + titleH + Math.max(1, qLines.length) * qLineH;

      if (fullBoxH <= maxQuoteH || qLines.length <= 3) {
        flowItems.push({
          kind: 'quote',
          titleLines: tLines,
          lines: qLines,
          boxH: fullBoxH,
          padX: qPadX,
          padY: qPadY,
          h: fullBoxH,
          gapAfter: Math.round(paraGap * 0.85),
        });
      } else {
        let idx = 0;
        let part = 0;
        while (idx < qLines.length) {
          const curTitle = part === 0 ? tLines : [];
          const curTitleH = part === 0 ? titleH : 0;
          const availLines = Math.max(2, Math.floor((maxQuoteH - qPadY * 2 - curTitleH) / qLineH));
          const chunk = qLines.slice(idx, idx + availLines);
          const chunkH = qPadY * 2 + curTitleH + chunk.length * qLineH;
          flowItems.push({
            kind: 'quote',
            titleLines: curTitle,
            lines: chunk,
            boxH: chunkH,
            padX: qPadX,
            padY: qPadY,
            h: chunkH,
            gapAfter: idx + availLines >= qLines.length ? Math.round(paraGap * 0.85) : 6,
          });
          idx += availLines;
          part++;
        }
      }
      continue;
    }

    // Paragraph -> line-by-line flow items for razor-clean column turns
    const lines = wrapRuns(measureCtx, blk.runs, colW, bodySize, fontStack);
    lines.forEach((line, idx) => {
      flowItems.push({
        kind: 'line',
        line,
        centered: blk.centered,
        h: lineH,
        gapAfter: idx === lines.length - 1 ? paraGap : 0,
      });
    });
  }

  // 3. Placement Engine:
  //    Mode A: wrapHeight === 0 (classic balanced multi-column or single long mobile scroll)
  //    Mode B: wrapHeight > 0 && wrapOverflow === 'horizontal' (locked height, infinite right-hand column turns!)
  //    Mode C: wrapHeight > 0 && (wrapOverflow === 'screens' | 'slides') (fixed-height screen bands!)
  const placed: PlacedItem[] = [];
  const bands: ScreenBand[] = [];
  let finalW = baseW;
  let finalContentW = baseContentW;
  let totalColumns = columns;
  let finalH = 420;
  let bodyEndY = bodyStartY;
  let footerTopY: number | null = null;

  if (wrapHeight === 0) {
    // --- MODE A: Balanced uncut layout ---
    const totalFlowH = flowItems.reduce((sum, it) => sum + it.h + it.gapAfter, 0);
    let maxColBottom = bodyStartY;

    if (columns === 1) {
      let cy = bodyStartY;
      for (const it of flowItems) {
        placed.push({ band: 0, col: 0, x: contentX, y: cy, item: it });
        cy += it.h + it.gapAfter;
      }
      maxColBottom = cy;
    } else {
      const targetColH = Math.ceil(totalFlowH / columns) + lineH * 1.5;
      let col = 0;
      let cy = bodyStartY;

      for (let i = 0; i < flowItems.length; i++) {
        const it = flowItems[i];
        const usedInCol = cy - bodyStartY;
        const next = flowItems[i + 1];
        const lookaheadH = it.kind === 'heading' && it.keepWithNext && next ? it.h + it.gapAfter + next.h : it.h;

        if (col < columns - 1 && usedInCol > 0 && usedInCol + lookaheadH > targetColH) {
          maxColBottom = Math.max(maxColBottom, cy);
          col++;
          cy = bodyStartY;
        }
        const colX = contentX + col * (colW + colGap);
        placed.push({ band: 0, col, x: colX, y: cy, item: it });
        cy += it.h + it.gapAfter;
        maxColBottom = Math.max(maxColBottom, cy);
      }
    }

    bodyEndY = maxColBottom;
    footerTopY = bodyEndY + Math.round(12 * densityScale);
    finalH = Math.max(420, footerTopY + footerH + innerPadY + outerPad);
    bands.push({
      index: 0,
      topY: 0,
      height: finalH,
      bodyTop: bodyStartY,
      bodyEndY,
      colCount: columns,
      runningHeaderY: null,
      foldDividerY: null,
      footerTopY,
    });
  } else if (wrapOverflow === 'horizontal') {
    // --- MODE B: Fixed height (wrapHeight), turn corner horizontally to the right forever ---
    const minNeededH = bodyStartY + lineH * 5 + footerH + innerPadY + outerPad + 20;
    finalH = Math.max(wrapHeight, minNeededH);
    footerTopY = finalH - outerPad - innerPadY - footerH;
    const colMaxY = footerTopY - 12;

    let col = 0;
    let cy = bodyStartY;
    let maxColBottom = bodyStartY;

    for (let i = 0; i < flowItems.length; i++) {
      const it = flowItems[i];
      const usedInCol = cy - bodyStartY;
      const next = flowItems[i + 1];
      const lookaheadH = it.kind === 'heading' && it.keepWithNext && next ? it.h + it.gapAfter + next.h : it.h;

      if (usedInCol > 0 && cy + lookaheadH > colMaxY) {
        maxColBottom = Math.max(maxColBottom, cy);
        col++;
        cy = bodyStartY;
      }

      const colX = contentX + col * (colW + colGap);
      placed.push({ band: 0, col, x: colX, y: cy, item: it });
      cy += it.h + it.gapAfter;
      maxColBottom = Math.max(maxColBottom, cy);
    }

    totalColumns = Math.max(columns, col + 1);
    finalContentW = totalColumns * colW + (totalColumns - 1) * colGap;
    finalW = finalContentW + outerPad * 2 + innerPadX * 2;
    if (headerCover) {
      headerCover = { ...headerCover, x: contentX + finalContentW - headerCover.w };
    }
    bodyEndY = Math.min(colMaxY, maxColBottom);
    bands.push({
      index: 0,
      topY: 0,
      height: finalH,
      bodyTop: bodyStartY,
      bodyEndY,
      colCount: totalColumns,
      runningHeaderY: null,
      foldDividerY: null,
      footerTopY,
    });
  } else {
    // --- MODE C: Fixed-height Screen Bands ('screens' framed cards with bold gutter OR 'slides' exact 16:9 multi-image) ---
    const isSlides = wrapOverflow === 'slides';
    const runningHdrH = 38;
    const screenGap = isSlides ? 0 : 28;
    const effWrapHeight = Math.max(wrapHeight, bodyStartY + Math.round(lineH * 4) + footerH + innerPadY + outerPad + 16);

    const getBandMetrics = (bIdx: number) => {
      const topY = bIdx * (effWrapHeight + screenGap);
      if (isSlides) {
        const bFooterTop = topY + effWrapHeight - outerPad - innerPadY - footerH;
        const bRunningHdrY = bIdx === 0 ? null : topY + outerPad + innerPadY;
        const bBodyTop = bIdx === 0 ? bodyStartY : topY + outerPad + innerPadY + runningHdrH;
        const bMaxY = bFooterTop - 10;
        return { topY, bBodyTop, bMaxY, bRunningHdrY, bFoldY: null as number | null, bFooterTop };
      } else {
        // Each screen band is its own distinct framed card separated by a prominent contrasting gutter
        const bFoldY = bIdx === 0 ? null : topY - Math.round(screenGap / 2);
        const bRunningHdrY = bIdx === 0 ? null : topY + outerPad + innerPadY;
        const bBodyTop = bIdx === 0 ? bodyStartY : topY + outerPad + innerPadY + runningHdrH;
        const bMaxY = topY + effWrapHeight - outerPad - innerPadY - 10;
        return { topY, bBodyTop, bMaxY, bRunningHdrY, bFoldY, bFooterTop: null as number | null };
      }
    };

    let bandIdx = 0;
    let col = 0;
    let bm = getBandMetrics(0);
    let cy = bm.bBodyTop;
    let curBandMaxY = bm.bBodyTop;

    const commitBand = (idx: number, m: ReturnType<typeof getBandMetrics>, maxY: number, isFinal: boolean) => {
      bands.push({
        index: idx,
        topY: m.topY,
        height: effWrapHeight,
        bodyTop: m.bBodyTop,
        bodyEndY: maxY,
        colCount: columns,
        runningHeaderY: m.bRunningHdrY,
        foldDividerY: m.bFoldY,
        footerTopY: isSlides ? m.bFooterTop : isFinal ? maxY + Math.round(12 * densityScale) : null,
      });
    };

    for (let i = 0; i < flowItems.length; i++) {
      const it = flowItems[i];
      const usedInCol = cy - bm.bBodyTop;
      const next = flowItems[i + 1];
      const lookaheadH = it.kind === 'heading' && it.keepWithNext && next ? it.h + it.gapAfter + next.h : it.h;

      if (usedInCol > 0 && cy + lookaheadH > bm.bMaxY) {
        curBandMaxY = Math.max(curBandMaxY, cy);
        if (col < columns - 1) {
          // Turn corner to the next column inside the same screen!
          col++;
          cy = bm.bBodyTop;
        } else {
          // All columns in this screen are full -> advance to next screen band!
          commitBand(bandIdx, bm, curBandMaxY, false);
          bandIdx++;
          col = 0;
          bm = getBandMetrics(bandIdx);
          cy = bm.bBodyTop;
          curBandMaxY = bm.bBodyTop;
        }
      }

      const colX = contentX + col * (colW + colGap);
      placed.push({ band: bandIdx, col, x: colX, y: cy, item: it });
      cy += it.h + it.gapAfter;
      curBandMaxY = Math.max(curBandMaxY, cy);
    }

    commitBand(bandIdx, bm, curBandMaxY, true);

    if (isSlides) {
      finalH = bands.length * effWrapHeight;
      bodyEndY = curBandMaxY;
      footerTopY = null; // Painted per-slide via band.footerTopY
    } else {
      const lastBand = bands[bands.length - 1];
      footerTopY = lastBand.footerTopY!;
      bodyEndY = lastBand.bodyEndY;
      const naturalEnd = footerTopY + footerH + innerPadY + outerPad;
      lastBand.height = Math.max(260, naturalEnd - lastBand.topY);
      finalH = Math.max(420, lastBand.topY + lastBand.height);
    }
  }

  return {
    W: finalW,
    H: finalH,
    outerPad,
    innerPadX,
    innerPadY,
    contentX,
    contentW: finalContentW,
    columns,
    totalColumns,
    colGap,
    colW,
    wrapHeight,
    wrapOverflow,
    bodySize,
    lineH,
    titleSize,
    titleLineH,
    subSize,
    subLineH,
    pal,
    fontStack,
    uiFont,
    showBadges,
    titleLines,
    subLines,
    headerCover,
    bannerCover,
    headerBottomY,
    bodyStartY,
    bodyEndY,
    bands,
    placed,
    imageCount: renderedImgCount,
    footerTopY,
  };
}

function paintFooterBar(
  ctx: CanvasRenderingContext2D,
  L: ComputedLayout,
  opts: ImageExportOptions,
  footerY: number,
  slideLabel?: string
) {
  const { pal, contentX, contentW, fontStack } = L;
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(contentX, footerY);
  ctx.lineTo(contentX + contentW, footerY);
  ctx.stroke();

  const fSize = Math.max(12, Math.round(L.bodySize * 0.68));
  ctx.fillStyle = pal.muted;
  ctx.font = `500 ${fSize}px ${fontStack}`;
  const note = (opts.footerNote || '纸条阅览器 · 沉浸阅读与摘录').trim();
  ctx.fillText(note, contentX, footerY + 14);

  const badgeTxt = slideLabel ? `${slideLabel} · 纸条阅览` : '纸条阅览';
  const bFont = Math.max(12, Math.round(L.bodySize * 0.65));
  ctx.font = `700 ${bFont}px ${fontStack}`;
  const bw = ctx.measureText(badgeTxt).width + 18;
  const bh = Math.round(bFont * 1.62);
  const bx = contentX + contentW - bw;
  const by = footerY + 10;
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 6);
  ctx.stroke();
  ctx.fillStyle = pal.accent;
  ctx.fillText(badgeTxt, bx + 9, by + Math.round((bh - bFont) / 2));
}

function paintLayoutSlice(
  ctx: CanvasRenderingContext2D,
  L: ComputedLayout,
  doc: ParsedImageDoc,
  opts: ImageExportOptions,
  sliceTop: number,
  sliceBottom: number,
  scale: number
) {
  const { pal, W, H, outerPad, contentX, contentW, fontStack, uiFont } = L;
  const isSlides = L.wrapHeight > 0 && L.wrapOverflow === 'slides';

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(0, -sliceTop);
  ctx.textBaseline = 'top';

  // Background fill (always opaque so JPG & PNG both render crisp)
  ctx.fillStyle = pal.outerBg;
  ctx.fillRect(0, sliceTop, W, sliceBottom - sliceTop);

  // Paper Card(s): draw distinct framed card per screen in both 'slides' and multi-screen 'screens' modes
  const separateCards = isSlides || (L.wrapHeight > 0 && L.wrapOverflow === 'screens' && L.bands.length > 1);
  if (separateCards) {
    for (const band of L.bands) {
      if (band.topY + band.height < sliceTop - 20 || band.topY - 20 > sliceBottom) continue;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.08)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = pal.cardBg;
      ctx.beginPath();
      ctx.roundRect(outerPad, band.topY + outerPad, W - outerPad * 2, band.height - outerPad * 2, 18);
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(outerPad, band.topY + outerPad, W - outerPad * 2, band.height - outerPad * 2, 18);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = pal.cardBg;
    ctx.beginPath();
    ctx.roundRect(outerPad, outerPad, W - outerPad * 2, H - outerPad * 2, 20);
    ctx.fill();

    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(outerPad, outerPad, W - outerPad * 2, H - outerPad * 2, 20);
    ctx.stroke();
  }

  // Band 0 Full Header
  if (sliceTop < L.bodyStartY + 40) {
    let drawY = outerPad + L.innerPadY;

    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.roundRect(contentX, drawY + 6, 32, 4, 2);
    ctx.fill();

    if (L.showBadges) {
      const bFontSize = Math.max(12, Math.round(L.bodySize * 0.62));
      ctx.font = `600 ${bFontSize}px ${uiFont}`;
      let bx = contentX + 42;
      const pillH = Math.round(bFontSize * 1.58);
      const maxBadgeX = L.headerCover ? L.headerCover.x - 16 : contentX + contentW;
      for (const badge of doc.badges) {
        const tw = ctx.measureText(badge).width;
        const pw = tw + 16;
        if (bx + pw > maxBadgeX) break;
        ctx.fillStyle = pal.badgeBg;
        ctx.beginPath();
        ctx.roundRect(bx, drawY, pw, pillH, pillH / 2);
        ctx.fill();
        ctx.fillStyle = pal.badgeText;
        ctx.fillText(badge, bx + 8, drawY + Math.round((pillH - bFontSize) / 2));
        bx += pw + 8;
      }
      drawY += Math.round(L.bodySize * 1.18) + 8;
    } else {
      drawY += 12;
    }

    if (L.headerCover) {
      drawRoundedImage(ctx, L.headerCover.img, L.headerCover.x, L.headerCover.y, L.headerCover.w, L.headerCover.h, 12);
    }

    ctx.fillStyle = pal.ink;
    ctx.font = `700 ${L.titleSize}px ${fontStack}`;
    for (const tl of L.titleLines) {
      ctx.fillText(tl, contentX, drawY);
      drawY += L.titleLineH;
    }
    drawY += 4;

    if (L.subLines.length) {
      ctx.fillStyle = pal.muted;
      ctx.font = `400 ${L.subSize}px ${fontStack}`;
      for (const sl of L.subLines) {
        ctx.fillText(sl, contentX, drawY);
        drawY += L.subLineH;
      }
      drawY += 4;
    }

    if (opts.showMeta && doc.metaLine) {
      const mSize = Math.max(12, Math.round(L.bodySize * 0.68));
      ctx.fillStyle = pal.muted;
      ctx.font = `500 ${mSize}px ${uiFont}`;
      ctx.fillText(doc.metaLine, contentX, drawY);
    }

    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(contentX, L.headerBottomY);
    ctx.lineTo(contentX + contentW, L.headerBottomY);
    ctx.stroke();

    if (L.bannerCover) {
      drawRoundedImage(ctx, L.bannerCover.img, L.bannerCover.x, L.bannerCover.y, L.bannerCover.w, L.bannerCover.h, 14);
    }
  }

  // Band decorations: running headers, bold inter-screen gutter dividers, vertical column rules
  for (const band of L.bands) {
    if (band.topY + band.height < sliceTop - 40 || band.topY - 70 > sliceBottom) continue;

    // Running header for Screen 2, 3...
    if (band.runningHeaderY !== null) {
      const ry = band.runningHeaderY;
      const rSize = Math.max(13, Math.round(L.bodySize * 0.72));
      ctx.fillStyle = pal.muted;
      ctx.font = `600 ${rSize}px ${fontStack}`;
      const shortTitle = doc.title.length > 36 ? `${doc.title.slice(0, 36)}…` : doc.title;
      ctx.fillText(`《${shortTitle}》`, contentX, ry + 3);

      const pageTag = `第 ${band.index + 1} / ${L.bands.length} 屏`;
      ctx.font = `600 ${Math.max(12, rSize - 1)}px ${uiFont}`;
      const tw = ctx.measureText(pageTag).width + 16;
      const th = Math.round(rSize * 1.55);
      ctx.fillStyle = pal.badgeBg;
      ctx.beginPath();
      ctx.roundRect(contentX + contentW - tw, ry, tw, th, th / 2);
      ctx.fill();
      ctx.fillStyle = pal.badgeText;
      ctx.fillText(pageTag, contentX + contentW - tw + 8, ry + Math.round((th - (rSize - 1)) / 2));

      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(contentX, ry + 29);
      ctx.lineTo(contentX + contentW, ry + 29);
      ctx.stroke();
    }

    // High-contrast Inter-Screen Gutter Divider in 'screens' mode (between separate Screen cards)
    if (band.foldDividerY !== null) {
      const fy = band.foldDividerY;
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(outerPad + 6, fy);
      ctx.lineTo(W - outerPad - 6, fy);
      ctx.stroke();
      ctx.restore();

      const foldTxt = `▼  第 ${band.index + 1} / ${L.bands.length} 屏  ▼`;
      const fSize = Math.max(13, Math.round(L.bodySize * 0.66));
      ctx.font = `700 ${fSize}px ${uiFont}`;
      const fw = ctx.measureText(foldTxt).width + 32;
      const fh = Math.round(fSize * 1.9);
      const fx = Math.round((W - fw) / 2);
      const fTop = fy - Math.round(fh / 2);

      ctx.fillStyle = pal.outerBg;
      ctx.fillRect(fx - 10, fTop - 2, fw + 20, fh + 4);

      ctx.fillStyle = pal.accent;
      ctx.beginPath();
      ctx.roundRect(fx, fTop, fw, fh, fh / 2);
      ctx.fill();

      ctx.fillStyle = pal.accentText;
      ctx.fillText(foldTxt, fx + 16, fTop + Math.round((fh - fSize) / 2));
    }

    // Subtle vertical column dividers within this band
    if (band.colCount > 1 && band.bodyEndY > band.bodyTop) {
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      const ruleTop = Math.max(band.bodyTop, sliceTop);
      const ruleBot = Math.min(band.bodyEndY - 4, sliceBottom);
      if (ruleBot > ruleTop) {
        for (let c = 1; c < band.colCount; c++) {
          const rx = contentX + c * L.colW + (c - 0.5) * L.colGap;
          ctx.beginPath();
          ctx.moveTo(rx, ruleTop);
          ctx.lineTo(rx, ruleBot);
          ctx.stroke();
        }
      }
    }

    // Per-slide footer in 'slides' mode
    if (isSlides && opts.showFooter && band.footerTopY !== null && band.footerTopY >= sliceTop - 20 && band.footerTopY <= sliceBottom + 20) {
      paintFooterBar(ctx, L, opts, band.footerTopY, `${band.index + 1}/${L.bands.length}`);
    }
  }

  // Paint placed body items intersecting this slice
  for (const p of L.placed) {
    const it = p.item;
    if (p.y + it.h < sliceTop - 20 || p.y > sliceBottom + 20) continue;

    if (it.kind === 'divider') {
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x + L.colW * 0.12, p.y + 6);
      ctx.lineTo(p.x + L.colW * 0.88, p.y + 6);
      ctx.stroke();
      continue;
    }

    if (it.kind === 'image') {
      const ix = p.x + Math.round((L.colW - it.drawW) / 2);
      drawRoundedImage(ctx, it.img, ix, p.y, it.drawW, it.drawH, 10);
      continue;
    }

    if (it.kind === 'heading') {
      const hSize = Math.round(L.bodySize * 1.05);
      const hLineH = Math.round(hSize * 1.34);
      ctx.font = `700 ${hSize}px ${fontStack}`;
      if (it.pill) {
        const longest = Math.max(...it.lines.map((l) => ctx.measureText(l).width), 40);
        const pillW = Math.min(L.colW, longest + 26);
        ctx.fillStyle = pal.accent;
        ctx.beginPath();
        ctx.roundRect(p.x, p.y, pillW, it.h, 8);
        ctx.fill();
        ctx.fillStyle = pal.accentText;
        let hy = p.y + 6;
        for (const hl of it.lines) {
          ctx.fillText(hl, p.x + 13, hy);
          hy += hLineH;
        }
      } else {
        ctx.fillStyle = pal.accent;
        ctx.fillRect(p.x, p.y + 4, 4, Math.max(hSize, it.h - 6));
        let hy = p.y + 2;
        for (const hl of it.lines) {
          ctx.fillText(hl, p.x + 12, hy);
          hy += hLineH;
        }
      }
      continue;
    }

    if (it.kind === 'quote') {
      const qSize = Math.round(L.bodySize * 0.92);
      const qLineH = Math.round(qSize * (opts.lineHeight || 1.58));
      ctx.fillStyle = pal.quoteBg;
      ctx.beginPath();
      ctx.roundRect(p.x, p.y, L.colW, it.boxH, 10);
      ctx.fill();

      ctx.fillStyle = pal.quoteBorder;
      ctx.beginPath();
      ctx.roundRect(p.x, p.y, 4, it.boxH, [10, 0, 0, 10]);
      ctx.fill();

      let qy = p.y + it.padY;
      const qx = p.x + it.padX + 4;
      if (it.titleLines.length) {
        ctx.fillStyle = pal.ink;
        ctx.font = `700 ${Math.round(qSize * 1.03)}px ${fontStack}`;
        for (const tl of it.titleLines) {
          ctx.fillText(tl, qx, qy);
          qy += Math.round(qSize * 1.38);
        }
        qy += 5;
      }

      for (const line of it.lines) {
        let sx = qx;
        for (const seg of line) {
          ctx.font = `${seg.bold ? 700 : 400} ${qSize}px ${fontStack}`;
          ctx.fillStyle =
            seg.highlight === 'red'
              ? pal.accent
              : seg.highlight === 'gold'
              ? pal.gold
              : seg.highlight === 'green'
              ? pal.green
              : pal.muted;
          ctx.fillText(seg.text, sx, qy);
          sx += seg.width;
        }
        qy += qLineH;
      }
      continue;
    }

    // Styled paragraph line
    const totalW = it.line.reduce((acc, s) => acc + s.width, 0);
    let sx = it.centered ? p.x + Math.round((L.colW - totalW) / 2) : p.x;
    for (const seg of it.line) {
      ctx.font = `${seg.bold ? 700 : 400} ${L.bodySize}px ${fontStack}`;
      ctx.fillStyle =
        seg.highlight === 'red'
          ? pal.accent
          : seg.highlight === 'gold'
          ? pal.gold
          : seg.highlight === 'green'
          ? pal.green
          : pal.ink;
      ctx.fillText(seg.text, sx, p.y);
      sx += seg.width;
    }
  }

  // Single-card footer (non-slides modes)
  if (!isSlides && opts.showFooter && L.footerTopY !== null && sliceBottom >= L.footerTopY) {
    paintFooterBar(
      ctx,
      L,
      opts,
      L.footerTopY,
      L.bands.length > 1 ? `共 ${L.bands.length} 屏` : undefined
    );
  }

  ctx.restore();
}

function chooseExportScale(W: number, sliceH: number, isSlidesOrHorizontal: boolean): number {
  // Exact 1.0x for 1920/2560 classroom slides & horizontal scrolls so 1920x1080 outputs EXACT 1920x1080!
  // Higher crisp 1.5x/2.0x DPR for narrow mobile portraits (750px).
  const preferred = isSlidesOrHorizontal
    ? W >= 1400
      ? 1.0
      : 1.25
    : W >= 1920
    ? 1.0
    : W >= 1200
    ? 1.2
    : 1.5;
  const maxByW = 14400 / W;
  const maxByH = 15600 / sliceH;
  const maxByArea = Math.sqrt(16_000_000 / (W * sliceH));
  return Math.max(0.75, Math.min(preferred, maxByW, maxByH, maxByArea));
}

export function renderEntryToCanvas(
  canvas: HTMLCanvasElement,
  doc: ParsedImageDoc,
  opts: ImageExportOptions,
  images: Map<string, HTMLImageElement>
): CanvasRenderMetrics {
  const measureCtx = canvas.getContext('2d')!;
  const L = computeLayout(measureCtx, doc, opts, images);

  const isSlides = L.wrapHeight > 0 && L.wrapOverflow === 'slides';
  const isHoriz = L.wrapHeight > 0 && L.wrapOverflow === 'horizontal';
  const pageCount = isSlides ? L.bands.length : L.H > 14500 ? Math.ceil(L.H / 12000) : 1;

  const previewScale = Math.min(
    chooseExportScale(L.W, L.H, isSlides || isHoriz),
    14400 / L.W,
    15600 / L.H,
    Math.sqrt(14_500_000 / (L.W * L.H))
  );
  canvas.width = Math.max(1, Math.round(L.W * previewScale));
  canvas.height = Math.max(1, Math.round(L.H * previewScale));

  const ctx = canvas.getContext('2d')!;
  paintLayoutSlice(ctx, L, doc, opts, 0, L.H, previewScale);

  const perPageH = isSlides ? L.wrapHeight : pageCount > 1 ? Math.ceil(L.H / pageCount) : L.H;
  const exportScale = chooseExportScale(L.W, perPageH, isSlides || isHoriz);

  return {
    pixelWidth: Math.round(L.W * exportScale),
    pixelHeight: Math.round(perPageH * exportScale),
    logicalWidth: L.W,
    logicalHeight: isSlides ? L.wrapHeight : L.H,
    scale: exportScale,
    imageCount: L.imageCount,
    columns: L.columns,
    totalColumns: L.totalColumns,
    screenCount: L.bands.length,
    pageCount,
    wrapHeight: L.wrapHeight,
    wrapOverflow: L.wrapOverflow,
  };
}

export async function generateImagePages(
  doc: ParsedImageDoc,
  opts: ImageExportOptions,
  images: Map<string, HTMLImageElement>
): Promise<{ pages: GeneratedImagePage[]; metrics: CanvasRenderMetrics }> {
  if (opts.fontId && opts.fontId !== 'system') {
    const sampleParts = [doc.title, doc.subtitle, doc.metaLine, ...doc.blocks.map((b) => ('text' in b ? b.text || '' : 'runs' in b && b.runs ? runsPlainText(b.runs) : ''))];
    await ensureCloudFontGlyphs(opts.fontId, sampleParts.join(''));
  }
  const scratch = document.createElement('canvas');
  let L: ComputedLayout;
  try {
    const measureCtx = scratch.getContext('2d')!;
    L = computeLayout(measureCtx, doc, opts, images);
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }

  const isSlides = L.wrapHeight > 0 && L.wrapOverflow === 'slides';
  const isHoriz = L.wrapHeight > 0 && L.wrapOverflow === 'horizontal';

  const slices: Array<{ top: number; bottom: number }> = [];
  if (isSlides) {
    for (const band of L.bands) {
      slices.push({ top: band.topY, bottom: band.topY + band.height });
    }
  } else {
    const SLICE_MAX_H = 12000;
    const count = L.H > 14500 ? Math.ceil(L.H / SLICE_MAX_H) : 1;
    const sliceH = count === 1 ? L.H : Math.ceil(L.H / count);
    for (let i = 0; i < count; i++) {
      slices.push({ top: i * sliceH, bottom: Math.min(L.H, (i + 1) * sliceH) });
    }
  }

  const maxSliceH = Math.max(...slices.map((s) => s.bottom - s.top), 1);
  const scale = chooseExportScale(L.W, maxSliceH, isSlides || isHoriz);

  const mime = opts.format === 'jpg' ? 'image/jpeg' : 'image/png';
  const quality = opts.format === 'jpg' ? 0.94 : undefined;

  const blobToDataUrl = (b: Blob) =>
    new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
      fr.onerror = () => resolve('');
      fr.readAsDataURL(b);
    });

  const pages: GeneratedImagePage[] = [];
  for (let i = 0; i < slices.length; i++) {
    const { top, bottom } = slices[i];
    const curLogicalH = Math.max(1, bottom - top);

    const c = document.createElement('canvas');
    let pixelWidth = 0;
    let pixelHeight = 0;
    let blob: Blob | null = null;
    let dataUrl = '';
    try {
      c.width = Math.max(1, Math.round(L.W * scale));
      c.height = Math.max(1, Math.round(curLogicalH * scale));
      pixelWidth = c.width;
      pixelHeight = c.height;
      const ctx = c.getContext('2d')!;
      paintLayoutSlice(ctx, L, doc, opts, top, bottom, scale);
      blob = await new Promise<Blob | null>((resolve) => c.toBlob((b) => resolve(b), mime, quality));
      if (!blob) {
        dataUrl = c.toDataURL(mime, quality);
      } else if (blob.size <= 1_350_000) {
        dataUrl = await blobToDataUrl(blob);
      }
    } finally {
      c.width = 0;
      c.height = 0;
    }

    const blobUrl = blob ? URL.createObjectURL(blob) : '';
    const safeImgSrc = dataUrl && dataUrl.length <= SAFE_DATA_URL_MAX_CHARS ? dataUrl : blobUrl || dataUrl;

    pages.push({
      index: i + 1,
      dataUrl,
      blob,
      blobUrl,
      safeImgSrc,
      pixelWidth,
      pixelHeight,
    });
  }

  return {
    pages,
    metrics: {
      pixelWidth: pages[0]?.pixelWidth || Math.round(L.W * scale),
      pixelHeight: pages[0]?.pixelHeight || Math.round(L.H * scale),
      logicalWidth: L.W,
      logicalHeight: isSlides ? L.wrapHeight : L.H,
      scale,
      imageCount: L.imageCount,
      columns: L.columns,
      totalColumns: L.totalColumns,
      screenCount: L.bands.length,
      pageCount: pages.length,
      wrapHeight: L.wrapHeight,
      wrapOverflow: L.wrapOverflow,
    },
  };
}
