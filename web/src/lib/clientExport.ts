import type { ArticleDetail, ExcerptItem, PostDetail, TopicDetail } from '../types';
import { getVisitorToken } from './api';

export type ExportEntry =
  | { kind: 'article'; data: ArticleDetail }
  | { kind: 'post'; data: PostDetail }
  | { kind: 'topic'; data: TopicDetail };

function safeFileName(name: string) {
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

function htmlToSimpleMd(html: string): string {
  let s = stripEssayAnnotations(html);
  s = s.replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, (_, src) => (/^data:/i.test(src) ? '' : `\n\n![](${src})\n\n`));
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
  return entry.data.title || '无标题';
}

export function buildClientMarkdown(entries: ExportEntry[], bundleTitle?: string): string {
  const sections = entries.map((entry) => {
    if (entry.kind === 'post') {
      const p = entry.data;
      const lines = [`# ${entryTitle(entry)}`, ''];
      if (p.author) lines.push(`- **作者**：${p.author}`);
      if (p.circle?.name) lines.push(`- **圈子**：${p.circle.name}`);
      if (p.createTime) lines.push(`- **日期**：${fmtDate(p.createTime)}`);
      lines.push('', '---', '', p.text || htmlToSimpleMd(p.html), '');
      if (p.images?.length) {
        lines.push('## 配图', '');
        p.images.forEach((im, i) => lines.push(`![配图 ${i + 1}](${im.picPath})`, ''));
      }
      return lines.join('\n');
    }
    if (entry.kind === 'topic') {
      const t = entry.data;
      const lines = [`# ${entryTitle(entry)}`, '', '## 题目材料', '', t.topic || '', ''];
      if (t.aiAnalysis) lines.push('## 智能解析', '', htmlToSimpleMd(t.aiAnalysis), '');
      if (t.aiExample?.example) lines.push(`## 示例范文：${t.aiExample.title || ''}`, '', htmlToSimpleMd(t.aiExample.example), '');
      return lines.join('\n');
    }
    const a = entry.data;
    const cats = [...(a.categories?.primary || []), ...(a.categories?.secondary || [])].join(' / ');
    const lines = [`# ${a.title}`, ''];
    if (a.subtitle) lines.push(`> ${a.subtitle}`, '');
    if (a.author) lines.push(`- **作者**：${a.author}`);
    if (cats) lines.push(`- **分类**：${cats}`);
    if (a.date) lines.push(`- **日期**：${fmtDate(a.date)}`);
    if (a.coverPic) lines.push('', `![封面](${a.coverPic})`);
    lines.push('', '---', '', htmlToSimpleMd(a.contentHtml || a.text), '');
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
      const cleanBody = entry.data.contentHtml ? htmlToPlainTxt(entry.data.contentHtml) : entry.data.text;
      return `${title}\n${entry.data.subtitle || ''}\n${'='.repeat(36)}\n\n${cleanBody}`;
    })
    .join('\n\n' + '#'.repeat(48) + '\n\n');
}

async function fetchImageAsDataUrl(url: string): Promise<string | null> {
  try {
    const token = getVisitorToken();
    const res = await fetch(`/api/v1/media-proxy?url=${encodeURIComponent(url)}`, {
      headers: token ? { 'X-Visitor-Token': token } : {},
      credentials: 'same-origin',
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
  }
}

export async function buildClientStandaloneHtml(
  entries: ExportEntry[],
  { title = '纸条文库离线合辑', embedImages = false }: { title?: string; embedImages?: boolean } = {}
): Promise<string> {
  const imageMap = new Map<string, string>();
  if (embedImages) {
    const urls = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'article') {
        if (e.data.coverPic) urls.add(e.data.coverPic);
        const cleaned = stripEssayAnnotations(e.data.contentHtml || '');
        const re = /<img[^>]*src=["'](https?:\/\/[^"']+)["']/gi;
        let m;
        while ((m = re.exec(cleaned))) urls.add(m[1]);
      } else if (e.kind === 'post') {
        for (const im of e.data.images || []) if (im.picPath) urls.add(im.picPath);
      }
    }
    for (const u of [...urls].slice(0, 35)) {
      const dataUri = await fetchImageAsDataUrl(u);
      if (dataUri) imageMap.set(u, dataUri);
    }
  }

  const mapSrc = (u: string) => imageMap.get(u) || u;
  const rewriteHtml = (h: string) =>
    stripEssayAnnotations(h)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/(<img[^>]*src=["'])(https?:\/\/[^"']+)(["'][^>]*>)/gi, (_, pre, src, suf) => `${pre}${mapSrc(src)}${suf}`)
      .replace(/<img(?![^>]*referrerpolicy)/gi, '<img referrerpolicy="no-referrer"');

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
        const gallery = (p.images || [])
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
      const cats = [...(a.categories?.primary || []), ...(a.categories?.secondary || [])].join(' · ');
      return `<article class="entry" id="item-${idx + 1}">
        <div class="head">${cats ? `<span class="badge">${escapeHtml(cats)}</span>` : ''}<h1>${escapeHtml(a.title)}</h1>${a.subtitle ? `<p class="sub">${escapeHtml(a.subtitle)}</p>` : ''}<div class="meta">${escapeHtml(a.author || '纸条君')} ${a.date ? '· ' + fmtDate(a.date) : ''}</div></div>
        ${a.coverPic ? `<img class="cover" referrerpolicy="no-referrer" src="${escapeHtml(mapSrc(a.coverPic))}" />` : ''}
        <div class="body">${rewriteHtml(a.contentHtml)}</div>
      </article>`;
    })
    .join('\n');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="referrer" content="no-referrer"/><title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;padding:24px 16px 64px;background:#f7f6f2;color:#222;font-family:"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.9;font-size:16px}
    .wrap{max-width:820px;margin:0 auto}
    .toc{background:#fff;border:1px solid #ebe8e0;border-radius:14px;padding:20px 24px;margin-bottom:24px}
    .toc h2{margin:0 0 10px;color:#c3241e;font-family:"Noto Serif SC","Songti SC",serif}
    .toc a{color:#222;text-decoration:none}
    article.entry{background:#fff;border:1px solid #ebe8e0;border-radius:16px;padding:30px 26px;margin-bottom:28px}
    .head{text-align:center;border-bottom:1px solid #ebe8e0;padding-bottom:18px;margin-bottom:22px}
    .badge{display:inline-block;padding:2px 10px;border-radius:999px;background:#fceaea;color:#c3241e;font-size:12px;font-weight:600;margin-bottom:8px}
    h1{margin:0 0 8px;font-family:"Noto Serif SC","Songti SC",serif;font-size:24px;line-height:1.4}
    .sub{color:#76736b;font-size:14px;margin:0 0 8px}
    .meta{font-size:12px;color:#999}
    .cover{width:100%;max-height:360px;object-fit:cover;border-radius:12px;margin-bottom:18px}
    .body img{max-width:100%;height:auto;border-radius:8px;display:block;margin:14px auto}
    .body blockquote{margin:14px 0;padding:12px 16px;background:#faf7f0;border-left:3px solid #d3af66;border-radius:0 8px 8px 0}
    .topic-box{background:#e8f4fa;border-left:4px solid #1d7fa8;padding:16px;border-radius:0 10px 10px 0;white-space:pre-wrap;margin-bottom:20px}
    .sec-tag{display:inline-block;background:#c3241e;color:#fff;font-weight:700;padding:4px 12px;border-radius:6px;margin:18px 0 10px;font-size:14px}
    .gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-top:18px}
    .gallery img{width:100%;border-radius:10px}
    @media print{body{background:#fff;padding:0}article.entry{border:none;padding:0;page-break-after:always}article.entry:last-of-type{page-break-after:auto}}
  </style></head><body><div class="wrap">${toc}${blocks}</div></body></html>`;
}

export async function exportPrintPdf(entries: ExportEntry[], title?: string) {
  const html = await buildClientStandaloneHtml(entries, { title: title || entryTitle(entries[0]), embedImages: false });
  const win = window.open('', '_blank', 'width=900,height=900');
  if (!win) {
    // Fallback to downloading printable HTML
    triggerDownload(html, `${safeFileName(title || entryTitle(entries[0]))}_可打印.html`, 'text/html;charset=utf-8');
    return;
  }
  win.document.open();
  win.document.write(html.replace('</body>', '<script>window.onload=function(){setTimeout(function(){window.print();},350);};</script></body>'));
  win.document.close();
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
    lines.push(`> ${ex.text.replace(/\n/g, '\n> ')}`, '', `—— 《${ex.sourceTitle}》${ex.sourceAuthor ? ' · ' + ex.sourceAuthor : ''}`, '', '---', '');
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

  const palettes = {
    paper: { bg: '#FBF8F1', card: '#FFFFFF', ink: '#1E1D1A', accent: '#C3241E', muted: '#7A756A', border: '#E7DFCE' },
    crimson: { bg: '#2B1110', card: '#381615', ink: '#F9F3E8', accent: '#E4B76E', muted: '#C6B0A4', border: '#5A2523' },
    ink: { bg: '#16171A', card: '#1E2025', ink: '#F2EFE9', accent: '#D3AF66', muted: '#999790', border: '#2E3138' },
  };
  const pal = palettes[style];

  // Wrap Chinese/English text into lines
  const maxWidth = W - 180;
  const fontSize = quote.length > 140 ? 32 : quote.length > 70 ? 38 : 44;
  const lineHeight = Math.round(fontSize * 1.75);

  ctx.font = `600 ${fontSize}px "Noto Serif SC", "Songti SC", "STSong", Georgia, serif`;
  const rawParas = quote.trim().split(/\n+/);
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
  let credit = `—— 《${sourceTitle}》${sourceAuthor ? ' · ' + sourceAuthor : ''}`;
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
