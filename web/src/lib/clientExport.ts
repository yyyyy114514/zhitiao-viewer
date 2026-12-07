import type { ArticleDetail, ExcerptItem, PostDetail, TopicDetail } from '../types';
import { getVisitorToken } from './api';
import { upgradeZhitiaoHttps } from './mediaUrl';
import { ensureStructuredArticleHtml, formatQuoteMultiline, parseZhitiaoTitle } from './quoteFormat';

export type ExportEntry =
  | { kind: 'article'; data: ArticleDetail }
  | { kind: 'post'; data: PostDetail }
  | { kind: 'topic'; data: TopicDetail };

export function safeFileName(name: string) {
  return String(name || '纸条文库').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 72) || 'export';
}

function fmtDate(ts?: number) {
  if (!ts) return '';
  try { return new Date(Number(ts)).toISOString().slice(0, 10); } catch { return ''; }
}

function escapeHtml(s: string) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function triggerDownload(content: string | Blob, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function fetchClientAudioBytes(
  mp3Url: string,
  opts: { onProgress?: (loadedBytes: number, totalBytes: number) => void; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ bytes: Uint8Array; blob: Blob }> {
  const cleanUrl = mp3Url.startsWith('/api/') ? mp3Url : upgradeZhitiaoHttps(mp3Url);
  if (!cleanUrl) throw new Error('无效的音频地址');
  const streamUrl = cleanUrl.startsWith('/api/') ? cleanUrl : `/api/v1/audio-stream?url=${encodeURIComponent(cleanUrl)}`;
  const tk = getVisitorToken();
  const headers: Record<string, string> = {};
  if (tk) headers['X-Visitor-Token'] = tk;

  const ctrl = new AbortController();
  const onExtAbort = () => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onExtAbort, { once: true });
  }
  const timer = window.setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 90000);
  try {
    const res = await fetch(streamUrl, {
      method: 'GET',
      credentials: 'same-origin',
      headers,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`音频拉取失败 (HTTP ${res.status})`);
    }
    const totalBytes = Number(res.headers.get('content-length') || 0);
    const reader = res.body?.getReader();
    if (!reader) {
      const ab = await res.arrayBuffer();
      const bytes = new Uint8Array(ab);
      if (!bytes.byteLength) throw new Error('音频数据为空');
      opts.onProgress?.(bytes.byteLength, totalBytes || bytes.byteLength);
      return { bytes, blob: new Blob([ab], { type: 'audio/mpeg' }) };
    }
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        chunks.push(value);
        loaded += value.byteLength;
        opts.onProgress?.(loaded, totalBytes);
      }
    }
    if (!loaded) throw new Error('音频数据为空');
    const bytes = new Uint8Array(loaded);
    let pos = 0;
    for (const c of chunks) {
      bytes.set(c, pos);
      pos += c.byteLength;
    }
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/mpeg' });
    return { bytes, blob };
  } finally {
    window.clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExtAbort);
  }
}

export function stripEssayAnnotations(html: string): string {
  if (!html) return '';
  let s = String(html);
  // Strip Zhitiao App model-essay interactive "注" / TextRemarks icons & commentary payloads
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*TextRemarks[^"']*["'][^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*\bsrc=["'][^"']*pic_article_notes_[^"']*["'][^>]*\/?>/gi, '');
  // Strip promotional VIP/course banners and interactive overlays
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*(?:wxJump-by_img|coureJump-by_img)[^"']*["'][^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*openVipMember[^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*openVipMember[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*\/?>/gi, '');
  s = s.replace(/<div\b[^>]*\bclass=["'][^"']*remarkBox[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');
  s = s.replace(/<(?:button|div|span|a)\b[^>]*\bclass=["'][^"']*essay-topic-reference-button[^"']*["'][^>]*>[\s\S]*?<\/(?:button|div|span|a)>/gi, '');
  // Unwrap annotated <i id="...">...</i> segments keeping clean essay text
  for (let pass = 0; pass < 3; pass++) {
    const next = s.replace(/<i\b[^>]*\bid=["'][A-Za-z0-9_-]+["'][^>]*>([\s\S]*?)<\/i>/gi, '$1');
    if (next === s) break;
    s = next;
  }
  return s;
}

function htmlToSimpleMd(html: string, { imageMap, stripImages = false }: { imageMap?: Map<string, string>; stripImages?: boolean } = {}): string {
  let s = stripEssayAnnotations(html);
  s = s.replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, (_, src) => {
    if (stripImages || /^data:/i.test(src)) return '';
    const mapped = imageMap?.get(src) || imageMap?.get(src.replace(/^http:\/\//i, 'https://')) || src;
    return `\n\n![](${mapped})\n\n`;
  });
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const t = inner.replace(/<[^>]+>/g, '').trim();
    return '\n\n' + t.split('\n').map((l: string) => '> ' + l).join('\n') + '\n\n';
  });
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**');
  s = s.replace(/<span[^>]*font-weight\s*:\s*bold[^>]*>([\s\S]*?)<\/span>/gi, '**$1**');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  const el = document.createElement('textarea');
  el.innerHTML = s;
  return el.value.replace(/\n{3,}/g, '\n\n').trim();
}

function htmlToPlainTxt(html: string): string {
  let s = stripEssayAnnotations(html);
  s = s.replace(/<img[^>]*>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<[^>]+>/g, '');
  const el = document.createElement('textarea');
  el.innerHTML = s;
  return el.value.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function entryTitle(entry: ExportEntry): string {
  if (entry.kind === 'post') return entry.data.conception || `${entry.data.author || '练笔'} · 帖子`;
  if (entry.kind === 'topic') return `作文题 · ${entry.data.tags || entry.data.id}`;
  return (
    parseZhitiaoTitle(entry.data.title, { coverPic: entry.data.coverPic, wordCount: entry.data.wordCount }).inlineText ||
    '无标题'
  );
}

export function buildClientMarkdown(
  entries: ExportEntry[],
  bundleTitle?: string,
  opts: { imageMap?: Map<string, string>; stripImages?: boolean } = {}
): string {
  const mapUrl = (u: string) => opts.imageMap?.get(u) || opts.imageMap?.get(u.replace(/^http:\/\//i, 'https://')) || u;
  const sections = entries.map((entry) => {
    if (entry.kind === 'post') {
      const p = entry.data;
      const lines = [`# ${entryTitle(entry)}`, ''];
      if (p.author) lines.push(`- **作者**：${p.author}`);
      if (p.circle?.name) lines.push(`- **圈子**：${p.circle.name}`);
      if (p.createTime) lines.push(`- **日期**：${fmtDate(p.createTime)}`);
      lines.push('', '---', '', p.text || htmlToSimpleMd(p.html, opts), '');
      if (!opts.stripImages && p.images?.length) {
        lines.push('## 配图', '');
        p.images.forEach((im, i) => lines.push(`![配图 ${i + 1}](${mapUrl(im.picPath)})`, ''));
      }
      return lines.join('\n');
    }
    if (entry.kind === 'topic') {
      const t = entry.data;
      const lines = [`# ${entryTitle(entry)}`, '', '## 题目材料', '', t.topic || '', ''];
      if (t.aiAnalysis) lines.push('## 智能解析', '', htmlToSimpleMd(t.aiAnalysis, opts), '');
      if (t.aiExample?.example) lines.push(`## 示例范文：${t.aiExample.title || ''}`, '', htmlToSimpleMd(t.aiExample.example, opts), '');
      return lines.join('\n');
    }
    const a = entry.data;
    const parsedTitle = parseZhitiaoTitle(a.title, { coverPic: a.coverPic, wordCount: a.wordCount });
    const cats = [...(a.categories?.primary || []), ...(a.categories?.secondary || [])].join(' / ');
    const lines = [`# ${parsedTitle.inlineText || '无标题'}`, ''];
    if (parsedTitle.isQuote && parsedTitle.lines.length > 1) {
      lines.push(...parsedTitle.lines.map((l) => `> ${l}`), '');
    }
    if (a.subtitle) lines.push(`> ${parseZhitiaoTitle(a.subtitle, { forceQuote: parsedTitle.isQuote }).inlineText}`, '');
    if (a.author) lines.push(`- **作者**：${a.author}`);
    if (cats) lines.push(`- **分类**：${cats}`);
    if (a.date) lines.push(`- **日期**：${fmtDate(a.date)}`);
    if (!opts.stripImages && a.coverPic) lines.push('', `![封面](${mapUrl(a.coverPic)})`);
    lines.push('', '---', '', htmlToSimpleMd(ensureStructuredArticleHtml(a.contentHtml || a.text), opts), '');
    return lines.join('\n');
  });

  if (entries.length > 1) {
    const header = [
      `# ${bundleTitle || '纸条文库精选合辑'}`,
      '',
      `共收录 ${entries.length} 篇 · 导出日期 ${new Date().toISOString().slice(0, 10)}`,
      '',
      '## 目录',
      ...entries.map((e, i) => `${i + 1}. ${entryTitle(e)}`),
      '',
      '---',
      '',
    ].join('\n');
    return header + sections.join('\n\n---\n\n');
  }
  return sections[0] || '';
}

export function buildClientTxt(entries: ExportEntry[]): string {
  return entries
    .map((entry) => {
      const title = entryTitle(entry);
      if (entry.kind === 'post') {
        return `${title}\n作者：${entry.data.author}\n${'='.repeat(36)}\n\n${entry.data.text}`;
      }
      if (entry.kind === 'topic') {
        const t = entry.data;
        return `${title}\n${'='.repeat(36)}\n\n【题目】\n${t.topic}\n\n【智能解析】\n${htmlToPlainTxt(t.aiAnalysis || '')}\n\n【示例范文】\n${t.aiExample?.title || ''}\n${htmlToPlainTxt(t.aiExample?.example || '')}`;
      }
      const parsedTitle = parseZhitiaoTitle(entry.data.title, { coverPic: entry.data.coverPic, wordCount: entry.data.wordCount });
      const cleanBody = entry.data.contentHtml
        ? htmlToPlainTxt(ensureStructuredArticleHtml(entry.data.contentHtml))
        : entry.data.text;
      const cleanSub = entry.data.subtitle ? parseZhitiaoTitle(entry.data.subtitle, { forceQuote: parsedTitle.isQuote }).multilineText : '';
      return `${parsedTitle.isQuote ? parsedTitle.multilineText : title}\n${cleanSub}\n${'='.repeat(36)}\n\n${cleanBody}`;
    })
    .join('\n\n' + '#'.repeat(48) + '\n\n');
}

async function fetchImageAsDataUrl(url: string, timeoutMs = 5000): Promise<string | null> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? window.setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const token = getVisitorToken();
    const fetchUrl = /^\/api\/v1\/media\/inline\//i.test(url)
      ? url
      : `/api/v1/media-proxy?url=${encodeURIComponent(url)}`;
    const res = await fetch(fetchUrl, {
      headers: token ? { 'X-Visitor-Token': token } : {},
      credentials: 'same-origin',
      signal: ctrl?.signal,
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  } catch {
    return null;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export async function buildClientStandaloneHtml(
  entries: ExportEntry[],
  {
    title = '纸条文库离线合辑',
    embedImages = false,
    preloadedImageMap,
    stripImages = false,
    onProgress,
  }: {
    title?: string;
    embedImages?: boolean;
    preloadedImageMap?: Map<string, string>;
    stripImages?: boolean;
    onProgress?: (done: number, total: number) => void;
  } = {}
): Promise<string> {
  const imageMap = new Map<string, string>(preloadedImageMap || []);
  if (embedImages && !stripImages && !preloadedImageMap) {
    const urls = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'article') {
        if (e.data.coverPic) urls.add(e.data.coverPic);
        const cleaned = stripEssayAnnotations(ensureStructuredArticleHtml(e.data.contentHtml || ''));
        const re = /<img[^>]*src=["']((?:https?:\/\/|\/api\/v1\/media\/inline\/)[^"']+)["']/gi;
        let m;
        while ((m = re.exec(cleaned))) urls.add(m[1]);
      } else if (e.kind === 'post') {
        for (const im of e.data.images || []) if (im.picPath) urls.add(im.picPath);
      } else if (e.kind === 'topic') {
        for (const frag of [e.data.aiAnalysis, e.data.aiExample?.example]) {
          if (!frag) continue;
          const cleaned = stripEssayAnnotations(ensureStructuredArticleHtml(frag));
          const re = /<img[^>]*\b(?:data-)?src=["']((?:https?:\/\/|\/api\/v1\/media\/inline\/)[^"']+)["']/gi;
          let m;
          while ((m = re.exec(cleaned))) urls.add(m[1]);
        }
      }
    }
    const list = [...urls].slice(0, 40);
    if (list.length > 0) {
      let cursor = 0;
      let done = 0;
      const workers = Array.from({ length: Math.min(6, list.length) }, async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= list.length) break;
          const u = list[idx];
          const dataUri = await fetchImageAsDataUrl(u, 5000);
          if (dataUri) imageMap.set(u, dataUri);
          done++;
          onProgress?.(done, list.length);
        }
      });
      await Promise.all(workers);
    }
  }

  const mapSrc = (u: string) => imageMap.get(u) || imageMap.get(u.replace(/^http:\/\//i, 'https://')) || u;
  const isSafeExportUrl = (raw: string, allowDataImg: boolean) => {
    const cleaned = String(raw || '').replace(/[\u0000-\u0020\u007f]/g, '').trim();
    if (!cleaned) return false;
    if (cleaned.startsWith('/') || cleaned.startsWith('#') || cleaned.startsWith('./') || cleaned.startsWith('../')) return true;
    if (/^https?:\/\//i.test(cleaned)) return true;
    if (allowDataImg && /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(cleaned)) return true;
    return false;
  };
  const rewriteHtml = (h: string) => {
    const cleaned = stripEssayAnnotations(ensureStructuredArticleHtml(h));
    if (typeof DOMParser === 'undefined') {
      let out = cleaned;
      let prev = '';
      for (let pass = 0; pass < 6 && out !== prev; pass++) {
        prev = out;
        out = out
          .replace(/<(?:script|iframe|object|embed|svg|math|style|link|meta|base|form|frame|frameset|template)\b[\s\S]*?<\/(?:script|iframe|object|embed|svg|math|style|link|meta|base|form|frame|frameset|template)\s*>/gi, '')
          .replace(/<\/?(?:script|iframe|object|embed|svg|math|style|link|meta|base|form|frame|frameset|template)\b[^>]*\/?>/gi, '')
          .replace(/(?:\s+|\/+|(?<=["']))on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, ' ');
      }
      if (stripImages) out = out.replace(/<img\b[^>]*\/?>/gi, '');
      return out;
    }
    const doc = new DOMParser().parseFromString(cleaned, 'text/html');
    doc
      .querySelectorAll('script, iframe, object, embed, svg, math, style, link, meta, base, form, frame, frameset, template')
      .forEach((n) => n.remove());
    doc.querySelectorAll('a.quote_block-router').forEach((a) => {
      if (!a.textContent?.trim() && !a.querySelector('img')) a.remove();
    });
    doc.body.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'srcset') {
          el.removeAttribute(attr.name);
        } else if (name === 'style') {
          if (/url\s*\(|expression\s*\(|@import|javascript:|position\s*:|z-index\s*:/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        } else if (name === 'href') {
          if (!isSafeExportUrl(attr.value, false)) el.removeAttribute(attr.name);
        } else if (name === 'src' || name === 'data-src' || name === 'poster') {
          if (!isSafeExportUrl(attr.value, true)) el.removeAttribute(attr.name);
        }
      }
    });
    if (stripImages) {
      doc.body.querySelectorAll('img').forEach((img) => img.remove());
    } else {
      doc.body.querySelectorAll('img').forEach((img) => {
        const src = (img.getAttribute('src') || img.getAttribute('data-src') || '').trim();
        if (src && isSafeExportUrl(src, true)) {
          img.setAttribute('src', mapSrc(src));
          img.setAttribute('referrerpolicy', 'no-referrer');
        } else {
          img.remove();
        }
      });
    }
    return doc.body.innerHTML;
  };

  const cleanDocTitle = parseZhitiaoTitle(title).inlineText || '纸条文库离线合辑';
  const toc =
    entries.length > 1
      ? `<nav class="toc"><h2>目录（共 ${entries.length} 篇）</h2><ol>${entries
          .map((e, i) => `<li><a href="#item-${i + 1}">${escapeHtml(entryTitle(e))}</a></li>`)
          .join('')}</ol></nav>`
      : '';

  const blocks = entries
    .map((entry, idx) => {
      if (entry.kind === 'post') {
        const p = entry.data;
        const gallery = stripImages
          ? ''
          : (p.images || [])
              .map((im) => `<img referrerpolicy="no-referrer" src="${escapeHtml(mapSrc(im.picPath))}" />`)
              .join('');
        return `<article class="entry" id="item-${idx + 1}">
          <div class="head"><span class="badge">${escapeHtml(p.circle?.name || '练笔')}</span><h1>${escapeHtml(entryTitle(entry))}</h1><div class="meta">${escapeHtml(p.author)} · ${fmtDate(p.createTime)}</div></div>
          <div class="body">${rewriteHtml(p.html || `<p>${escapeHtml(p.text).replace(/\n/g, '<br>')}</p>`)}</div>
          ${gallery ? `<div class="gallery">${gallery}</div>` : ''}
        </article>`;
      }
      if (entry.kind === 'topic') {
        const t = entry.data;
        return `<article class="entry" id="item-${idx + 1}">
          <div class="head"><span class="badge">${escapeHtml(t.tags || '作文题')}</span><h1>${escapeHtml(entryTitle(entry))}</h1></div>
          <div class="topic-box">${escapeHtml(t.topic)}</div>
          ${t.aiAnalysis ? `<div class="sec-tag">智能解析</div><div class="body">${rewriteHtml(t.aiAnalysis)}</div>` : ''}
          ${t.aiExample?.example ? `<div class="sec-tag">示例范文 · ${escapeHtml(t.aiExample.title || '')}</div><div class="body">${rewriteHtml(t.aiExample.example)}</div>` : ''}
        </article>`;
      }
      const a = entry.data;
      const parsedTitle = parseZhitiaoTitle(a.title, { coverPic: a.coverPic, wordCount: a.wordCount });
      const parsedSub = a.subtitle ? parseZhitiaoTitle(a.subtitle, { forceQuote: parsedTitle.isQuote }) : null;
      const subHtml = parsedSub
        ? parsedSub.isQuote
          ? parsedSub.lines.map(escapeHtml).join('<br />')
          : escapeHtml(parsedSub.inlineText)
        : '';
      const primaryBadges = (a.categories?.primary || [])
        .map((c) => `<span class="badge">${escapeHtml(c)}</span>`)
        .join('');
      const secondaryBadges = (a.categories?.secondary || [])
        .slice(0, 4)
        .map((c) => `<span class="badge badge-sec">${escapeHtml(c)}</span>`)
        .join('');
      const headerHtml = parsedTitle.isQuote
        ? `<header class="quote-showcase">
            <span class="quote-watermark" aria-hidden="true">“</span>
            <div class="quote-showcase-inner">
              <div class="badges"><span class="badge badge-quote">名言金句</span>${primaryBadges}${secondaryBadges}</div>
              <h1 class="quote-title">${parsedTitle.lines.map((l) => `<span class="quote-line">${escapeHtml(l)}</span>`).join('')}</h1>
              ${subHtml ? `<p class="quote-sub">${subHtml}</p>` : ''}
              <div class="quote-attr"><span>—— ${escapeHtml(a.author || '纸条金句')}</span>${a.date ? `<span class="quote-date">${fmtDate(a.date)}</span>` : ''}</div>
            </div>
          </header>`
        : `<header class="head">
            ${primaryBadges || secondaryBadges ? `<div class="badges">${primaryBadges}${secondaryBadges}</div>` : ''}
            <h1>${escapeHtml(parsedTitle.inlineText || '无标题')}</h1>
            ${subHtml ? `<p class="sub">${subHtml}</p>` : ''}
            <div class="meta">${escapeHtml(a.author || '纸条君')}${a.wordCount ? ` · 约 ${a.wordCount} 字` : ''}${a.date ? ' · ' + fmtDate(a.date) : ''}</div>
          </header>`;
      return `<article class="entry" id="item-${idx + 1}">
        ${headerHtml}
        ${!stripImages && a.coverPic ? `<img class="cover" referrerpolicy="no-referrer" src="${escapeHtml(mapSrc(a.coverPic))}" />` : ''}
        <div class="body">${rewriteHtml(a.contentHtml || a.text)}</div>
      </article>`;
    })
    .join('\n');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="referrer" content="no-referrer"/><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http: blob:; style-src 'unsafe-inline'; font-src data: https:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';"/><title>${escapeHtml(cleanDocTitle)}</title>
  <style>
    *{box-sizing:border-box;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
    @page{size:A4 portrait;margin:13mm 12mm}
    body{margin:0;padding:24px 16px 64px;background:#f7f6f2;color:#1f1e1b;font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;line-height:1.85;font-size:16px}
    .wrap{max-width:780px;margin:0 auto}
    .toc{background:#fff;border:1px solid #ebe8e0;border-radius:14px;padding:20px 24px;margin-bottom:24px}
    .toc h2{margin:0 0 10px;color:#c3241e;font-family:"Noto Serif SC","Songti SC",serif;font-size:19px}
    .toc a{color:#1f1e1b;text-decoration:none}
    article.entry{background:#fff;border:1px solid #ebe8e0;border-radius:18px;padding:32px 30px;margin-bottom:28px}
    .head{text-align:center;border-bottom:1px solid #ebe8e0;padding-bottom:20px;margin-bottom:22px}
    .badges{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px;margin-bottom:10px}
    .badge{display:inline-block;padding:2px 10px;border-radius:999px;background:#fceaea;color:#c3241e;font-size:11.5px;font-weight:600;line-height:1.5;white-space:nowrap}
    .badge-quote{background:#c3241e;color:#fff}
    .badge-sec{background:rgba(31,30,27,.06);color:#5c5952;font-weight:500}
    h1{margin:0 0 8px;font-family:"Noto Serif SC","Songti SC","STSong",serif;font-size:23px;line-height:1.42}
    .sub{color:#76736b;font-size:14px;margin:0 0 8px}
    .meta{font-size:12px;color:#8c887f}
    .quote-showcase{position:relative;border-radius:22px;padding:26px 28px 22px;margin-bottom:24px;border:1px solid #eae0ce;background:linear-gradient(135deg,#faf7f0 0%,#fcfbf7 52%,#f4ede0 100%);overflow:hidden;text-align:left;break-inside:avoid}
    .quote-watermark{position:absolute;top:4px;left:16px;font-family:"Noto Serif SC","Songti SC",Georgia,serif;font-size:74px;line-height:1;color:rgba(195,36,30,.14);pointer-events:none}
    .quote-showcase-inner{position:relative;z-index:1}
    .quote-showcase .badges{justify-content:flex-start;margin-bottom:12px}
    .quote-title{margin:0;font-family:"Noto Serif SC","Songti SC","STSong",serif;font-size:22px;font-weight:700;line-height:1.65;letter-spacing:.02em;color:#1f1e1b}
    .quote-line{display:block;margin-bottom:4px}
    .quote-sub{margin:10px 0 0;font-size:14px;color:#6e6a62;line-height:1.65}
    .quote-attr{margin-top:18px;padding-top:12px;border-top:1px solid rgba(31,30,27,.09);font-family:"Noto Serif SC","Songti SC",serif;font-size:14px;color:#5c574e;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
    .quote-date{font-family:"PingFang SC","Microsoft YaHei",sans-serif;font-size:12px;color:#8c887f}
    .cover{width:100%;max-height:300px;object-fit:cover;border-radius:12px;display:block;margin:0 0 20px;break-inside:avoid}
    .body{word-break:break-word}
    .body p{margin:.75em 0}
    .body img{max-width:100%;height:auto;border-radius:10px;display:block;margin:14px auto;break-inside:avoid}
    .body blockquote{margin:14px 0;padding:12px 16px;background:rgba(211,175,102,.12);border-left:3px solid #d3af66;border-radius:0 10px 10px 0;break-inside:avoid}
    .body figure.reference{margin:14px 0;break-inside:avoid}
    .body .quote_block{border:1px solid #ebe8e0;border-radius:14px;background:#faf8f3;padding:12px 14px;break-inside:avoid}
    .body .quote_flex-space,.body .quote_block-router{display:flex;align-items:center;justify-content:space-between;gap:12px;text-decoration:none!important;color:inherit!important}
    .body .quote_flex-space>div,.body .quote_left{flex:1;min-width:0}
    .body .quote_title{display:block;font-weight:700;font-size:.94em;line-height:1.4;margin-bottom:4px;color:#1f1e1b}
    .body .quote_content,.body .quote_contents{font-size:.82em;color:#6e6a62;line-height:1.48;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .body img.quote_img{width:68px!important;height:68px!important;margin:0!important;border-radius:8px;object-fit:cover;flex-shrink:0}
    .body [data-layout-directive="reference"]{display:none!important}
    .topic-box{background:#e8f4fa;border-left:4px solid #1d7fa8;padding:16px;border-radius:0 10px 10px 0;white-space:pre-wrap;margin-bottom:20px;break-inside:avoid}
    .sec-tag{display:inline-block;background:#c3241e;color:#fff;font-weight:700;padding:4px 12px;border-radius:6px;margin:18px 0 10px;font-size:14px;break-after:avoid}
    .gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-top:18px}
    .gallery img{width:100%;border-radius:10px;break-inside:avoid}
    @media print{body{background:#fff;padding:0;font-size:14.5px}.wrap{max-width:100%}.toc{background:#faf8f3;break-after:page}article.entry{border:none;padding:0;margin:0;break-after:page}article.entry:last-of-type{break-after:auto}}
  </style></head><body><div class="wrap">${toc}${blocks}</div></body></html>`;
}

export async function exportPrintPdf(entries: ExportEntry[], title?: string, preOpenedWin?: Window | null) {
  const html = await buildClientStandaloneHtml(entries, { title: title || entryTitle(entries[0]), embedImages: false });
  const win = preOpenedWin && !preOpenedWin.closed ? preOpenedWin : window.open('', '_blank', 'width=900,height=900');
  if (!win) {
    // Fallback to downloading printable HTML
    triggerDownload(html, `${safeFileName(title || entryTitle(entries[0]))}_可打印.html`, 'text/html;charset=utf-8');
    return;
  }
  // Trigger printing from opener window so standalone HTML retains strict script-src 'none' CSP
  let printed = false;
  const invokePrintOnce = () => {
    if (printed) return;
    printed = true;
    window.setTimeout(() => {
      try {
        if (!win.closed) {
          win.focus();
          win.print();
        }
      } catch {}
    }, 350);
  };
  win.document.open();
  win.document.write(html);
  win.document.close();
  try {
    win.addEventListener('load', invokePrintOnce, { once: true });
  } catch {}
  if (win.document.readyState === 'complete') {
    invokePrintOnce();
  } else {
    window.setTimeout(invokePrintOnce, 900);
  }
}

export function exportExcerptsMarkdown(excerpts: ExcerptItem[]) {
  const lines = [
    '# 我的纸条摘抄本',
    '',
    `共 ${excerpts.length} 条 · 导出日期 ${new Date().toISOString().slice(0, 10)}`,
    '',
    '---',
    '',
  ];
  for (const ex of excerpts) {
    const cleanQuote = formatQuoteMultiline(ex.text);
    const cleanSource = parseZhitiaoTitle(ex.sourceTitle).inlineText || ex.sourceTitle;
    lines.push(`> ${cleanQuote.replace(/\n/g, '\n> ')}`, '', `—— 《${cleanSource}》${ex.sourceAuthor ? ' · ' + ex.sourceAuthor : ''}`, '', '---', '');
  }
  triggerDownload(lines.join('\n'), `纸条摘抄本_${new Date().toISOString().slice(0, 10)}.md`, 'text/markdown;charset=utf-8');
}

// High-DPI Literary Quote Poster PNG Generator (100% Client-Side Canvas!)
export function renderQuotePosterToCanvas(
  canvas: HTMLCanvasElement,
  {
    quote,
    sourceTitle,
    sourceAuthor,
    style = 'paper',
  }: { quote: string; sourceTitle: string; sourceAuthor?: string; style?: 'paper' | 'crimson' | 'ink' }
) {
  const W = 900;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const normalizedQuote = formatQuoteMultiline(quote);
  const normalizedTitle = parseZhitiaoTitle(sourceTitle).inlineText || sourceTitle;

  const palettes = {
    paper: { bg: '#FBF8F1', card: '#FFFFFF', ink: '#1E1D1A', accent: '#C3241E', muted: '#7A756A', border: '#E7DFCE' },
    crimson: { bg: '#2B1110', card: '#381615', ink: '#F9F3E8', accent: '#E4B76E', muted: '#C6B0A4', border: '#5A2523' },
    ink: { bg: '#16171A', card: '#1E2025', ink: '#F2EFE9', accent: '#D3AF66', muted: '#999790', border: '#2E3138' },
  };
  const pal = palettes[style];

  // Wrap Chinese/English text into lines
  const maxWidth = W - 180;
  const fontSize = normalizedQuote.length > 140 ? 32 : normalizedQuote.length > 70 ? 38 : 44;
  const lineHeight = Math.round(fontSize * 1.75);

  ctx.font = `600 ${fontSize}px "Noto Serif SC", "Songti SC", "STSong", Georgia, serif`;
  const rawParas = normalizedQuote.trim().split(/\n+/);
  const lines: string[] = [];
  for (const para of rawParas) {
    let cur = '';
    for (const ch of para) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    lines.push('');
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop();

  const H = Math.max(760, 360 + lines.length * lineHeight + 160);
  canvas.width = W;
  canvas.height = H;

  // Outer background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative border card
  const pad = 44;
  ctx.fillStyle = pal.card;
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(pad, pad, W - pad * 2, H - pad * 2, 24);
  ctx.fill();
  ctx.stroke();

  // Top header & crimson seal mark
  ctx.fillStyle = pal.accent;
  ctx.fillRect(90, 96, 48, 5);
  ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('每日摘抄 · 纸条金句', 154, 106);

  // Opening oversized quote mark
  ctx.fillStyle = pal.accent;
  ctx.globalAlpha = 0.22;
  ctx.font = '700 130px Georgia, serif';
  ctx.fillText('“', 82, 224);
  ctx.globalAlpha = 1;

  // Quote body
  ctx.fillStyle = pal.ink;
  ctx.font = `600 ${fontSize}px "Noto Serif SC", "Songti SC", "STSong", Georgia, serif`;
  let y = 248;
  for (const l of lines) {
    if (!l) {
      y += Math.round(lineHeight * 0.45);
      continue;
    }
    ctx.fillText(l, 92, y);
    y += lineHeight;
  }

  // Divider + Source footer
  const footY = H - 150;
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(92, footY);
  ctx.lineTo(W - 92, footY);
  ctx.stroke();

  ctx.fillStyle = pal.muted;
  ctx.font = '500 22px "Noto Serif SC", "Songti SC", serif';
  const maxCreditW = W - 280;
  let credit = `—— 《${normalizedTitle}》${sourceAuthor ? ' · ' + sourceAuthor : ''}`;
  while (ctx.measureText(credit).width > maxCreditW && credit.length > 8) {
    credit = credit.slice(0, -2) + '…';
  }
  ctx.fillText(credit, 92, footY + 54);

  // Red literary seal stamp on bottom-right
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(W - 154, footY + 20, 62, 62);
  ctx.fillStyle = pal.accent;
  ctx.font = '700 24px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText('纸条', W - 147, footY + 48);
  ctx.fillText('摘录', W - 147, footY + 74);
}

export function saveFilename(name: string, ext: string) {
  return `${safeFileName(name)}.${ext}`;
}
