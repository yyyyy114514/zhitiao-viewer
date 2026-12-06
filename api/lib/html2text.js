'use strict';
// Upgraded multi-format content exporter:
// Plain text, rich Markdown, standalone 1:1 Zhitiao-styled offline HTML (single item or multi-item Anthology booklet)
// Supports rewriting image URLs to local ZIP paths or inline Base64 data URIs.

const ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–', middot: '·',
};

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, n) => (ENT[n] !== undefined ? ENT[n] : m));
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const COLUMN_TAG_SUFFIX_RE =
  /(?:素材|时事|范文|真题|特辑|合集|联考|期中|期末|月考|模考|高考|中考|作文|赏析|好句|札记|导读|活动|征集|话题|专栏|盘点|汇总|解读|热点|精选)$/;
const SECTION_LABEL_ONLY_RE = /^(适用主题|出处|赏析|解析|示例|用法|解读|点拨|立意|话题)\s*[：:]\s*$/;
const SECTION_LABEL_INLINE_RE = /^(适用主题|出处|赏析|解析|示例|用法|解读|点拨|立意|话题)([：:])\s*(.+)$/;

function isColumnPrefixPipe(left, meta = {}) {
  if (meta.forceQuote) return false;
  if (!left || left.length > 16 || /[，。！？；：、…—]/.test(left)) return false;
  if (meta.coverPic) return true;
  if (Number(meta.wordCount || 0) > 600) return true;
  const stripped = left.replace(/[①②③④⑤⑥⑦⑧⑨⑩0-9]+$/, '');
  return COLUMN_TAG_SUFFIX_RE.test(stripped);
}

function joinQuoteSegmentsInline(lines) {
  let out = '';
  for (const raw of lines) {
    const seg = String(raw || '').trim();
    if (!seg) continue;
    if (!out) {
      out = seg;
      continue;
    }
    const prevEndsPunc = /[，。！？；：、…—）》」』”’]$/.test(out);
    const nextStartsPunc = /^[，。！？；：、…—（《「『“‘]/.test(seg);
    out += prevEndsPunc || nextStartsPunc ? seg : ` ${seg}`;
  }
  return out;
}

function parseQuoteTitle(rawTitle, meta = {}) {
  const raw = String(rawTitle == null ? '' : rawTitle).trim();
  if (!raw) {
    return { isQuote: Boolean(meta.forceQuote), lines: [], inlineText: '', multilineText: '' };
  }
  if (!raw.includes('|')) {
    if (meta.forceQuote) {
      const lines = raw.split(/\r?\n+/).map((s) => s.trim()).filter(Boolean);
      const safeLines = lines.length ? lines : [raw];
      return {
        isQuote: true,
        lines: safeLines,
        inlineText: joinQuoteSegmentsInline(safeLines),
        multilineText: safeLines.join('\n'),
      };
    }
    return { isQuote: false, lines: [raw], inlineText: raw, multilineText: raw };
  }
  const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) {
    return { isQuote: false, lines: [], inlineText: '', multilineText: '' };
  }
  if (parts.length === 2 && isColumnPrefixPipe(parts[0], meta)) {
    const inline = `${parts[0]} ｜ ${parts[1]}`;
    return {
      isQuote: false,
      lines: [inline],
      columnTag: parts[0],
      mainTitle: parts[1],
      inlineText: inline,
      multilineText: inline,
    };
  }
  return {
    isQuote: true,
    lines: parts,
    inlineText: joinQuoteSegmentsInline(parts),
    multilineText: parts.join('\n'),
  };
}

function ensureArticleHtml(rawHtmlOrText) {
  const s = String(rawHtmlOrText || '').trim();
  if (!s) return '';
  if (/<(?:p|div|br|blockquote|h[1-6]|ul|ol|li|figure|table|section|article)\b/i.test(s)) {
    return s;
  }
  const blocks = s
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const htmlParts = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines.length >= 2 && SECTION_LABEL_ONLY_RE.test(lines[0])) {
      const m = lines[0].match(SECTION_LABEL_ONLY_RE);
      const label = m ? m[1] : lines[0].replace(/[：:]\s*$/, '');
      const rest = lines.slice(1).map(escapeHtml).join('<br />');
      htmlParts.push(`<p><strong>${escapeHtml(label)}：</strong></p><p>${rest}</p>`);
      continue;
    }
    for (const line of lines) {
      const labelOnly = line.match(SECTION_LABEL_ONLY_RE);
      if (labelOnly) {
        htmlParts.push(`<p><strong>${escapeHtml(labelOnly[1])}：</strong></p>`);
        continue;
      }
      const inlineMatch = line.match(SECTION_LABEL_INLINE_RE);
      if (inlineMatch) {
        htmlParts.push(
          `<p><strong>${escapeHtml(inlineMatch[1])}${inlineMatch[2]}</strong>${escapeHtml(inlineMatch[3])}</p>`
        );
        continue;
      }
      htmlParts.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  return htmlParts.join('\n');
}

// Strip Zhitiao App model-essay interactive "注" / TextRemarks badges, commentary payloads,
// and promotional VIP/course banners while keeping every word of the clean essay text intact.
function stripEssayAnnotations(html) {
  if (!html) return '';
  let s = String(html);
  // Remove TextRemarks ("注"/"赞"/"升格") icons and their data-content payloads
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*TextRemarks[^"']*["'][^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*\bsrc=["'][^"']*pic_article_notes_[^"']*["'][^>]*\/?>/gi, '');
  // Remove promotional VIP / WeChat applet / course jump banners
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*(?:wxJump-by_img|coureJump-by_img)[^"']*["'][^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*openVipMember[^>]*\/?>/gi, '');
  s = s.replace(/<img\b[^>]*openVipMember[^>]*\bclass=["'][^"']*router-by_img[^"']*["'][^>]*\/?>/gi, '');
  // Remove any inline remarkBox overlays or essay topic reference buttons
  s = s.replace(/<div\b[^>]*\bclass=["'][^"']*remarkBox[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');
  s = s.replace(/<(?:button|div|span|a)\b[^>]*\bclass=["'][^"']*essay-topic-reference-button[^"']*["'][^>]*>[\s\S]*?<\/(?:button|div|span|a)>/gi, '');
  // Unwrap annotated <i id="...">...</i> segments so essay text flows cleanly without gray highlight boxes
  for (let pass = 0; pass < 3; pass++) {
    const next = s.replace(/<i\b[^>]*\bid=["'][A-Za-z0-9_-]+["'][^>]*>([\s\S]*?)<\/i>/gi, '$1');
    if (next === s) break;
    s = next;
  }
  return s;
}

const INLINE_MEDIA_PATH_RE = /^\/api\/v1\/media\/inline\/[a-f0-9]{40}\.(?:jpg|png|webp|gif)$/i;

function isExtractableImageUrl(u) {
  return Boolean(u && (/^https?:\/\//i.test(u) || INLINE_MEDIA_PATH_RE.test(u)) && !/pic_article_notes_/i.test(u));
}

function extractImageUrls(html, extraImages = []) {
  const urls = new Set();
  const str = stripEssayAnnotations(html);
  const re = /<img[^>]*src=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(str))) {
    if (isExtractableImageUrl(m[1])) urls.add(m[1]);
  }
  for (const img of extraImages || []) {
    const u = typeof img === 'string' ? img : img && (img.picPath || img.url);
    if (isExtractableImageUrl(u)) urls.add(u);
  }
  return [...urls];
}

function sanitizeExportHtml(rawHtml) {
  let out = String(rawHtml || '');
  let prev = '';
  let guard = 0;
  while (out !== prev && guard++ < 8) {
    prev = out;
    out = out
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|iframe|object|embed|svg|math|style|form|applet|template|base|meta|link)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<\/?(?:script|iframe|object|embed|svg|math|style|form|input|button|textarea|select|applet|template|base|meta|link)\b[^>]*\/?>/gi, '')
      // Strip inline event handlers, srcdoc, and formaction even when separated by quotes or '/' without whitespace
      .replace(/(?:\s+|\/+|(?<=["']))on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, ' ')
      .replace(/(?:\s+|\/+|(?<=["']))(?:srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, ' ');
  }
  // Neutralize unsafe URI schemes
  out = out.replace(/\b(href|src|xlink:href)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (m, attr, _full, dq, sq, bare) => {
      const raw = dq !== undefined ? dq : sq !== undefined ? sq : bare || '';
      const compact = raw
        .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(Number(d)))
        .replace(/[\u0000-\u0020\u007f]+/g, '')
        .toLowerCase();
      if (/^(?:javascript|vbscript):/i.test(compact)) return `${attr}="#"`;
      if (compact.startsWith('data:') && !/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(compact)) {
        return `${attr}=""`;
      }
      return m;
    });
  return out;
}

function rewriteHtmlImages(html, imageMap, { stripImages = false } = {}) {
  if (!html) return '';
  let out = sanitizeExportHtml(stripEssayAnnotations(html))
    // Remove empty App router anchor overlays that otherwise disturb .quote_block flex spacing
    .replace(/<a\b[^>]*\bclass=["'][^"']*quote_block-router[^"']*["'][^>]*>\s*<\/a>/gi, '');
  if (stripImages) {
    out = out.replace(/<img\b[^>]*\/?>/gi, '');
    return out;
  }
  if (imageMap && imageMap.size > 0) {
    out = out.replace(/(<img[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi, (m, pre, src, suf) => {
      const mapped = imageMap.get(src) || imageMap.get(src.replace(/^http:\/\//i, 'https://'));
      return mapped ? `${pre}${mapped}${suf}` : m;
    });
  }
  // Ensure no-referrer on external images
  out = out.replace(/<img(?![^>]*referrerpolicy)/gi, '<img referrerpolicy="no-referrer"');
  return out;
}

function htmlToText(html, { markdown = false, imageMap = null } = {}) {
  if (!html) return '';
  let s = stripEssayAnnotations(html);

  s = s.replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, (m, src) => {
    if (/^data:/i.test(src)) return markdown ? '\n*[内嵌图片已省略]*\n' : '';
    const finalSrc = (imageMap && imageMap.get(src)) || src;
    return markdown ? `\n\n![](${finalSrc})\n\n` : '';
  });

  if (markdown) {
    s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
      const clean = htmlToText(inner, { markdown: true, imageMap });
      return '\n\n' + clean.split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
    });
    s = s.replace(/<span[^>]*font-weight\s*:\s*bold[^>]*>([\s\S]*?)<\/span>/gi, '**$1**');
    s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**');
    s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**');
    s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*');
    s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lv, t) => `\n\n${'#'.repeat(+lv)} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`);
  }

  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, markdown ? '- ' : '• ');
  s = s.replace(/<hr\s*\/?>/gi, markdown ? '\n---\n' : '\n' + '-'.repeat(32) + '\n');
  s = s.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);

  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[ \t\u00a0]+/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function formatDate(ts) {
  if (!ts) return '';
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  try { return new Date(n).toISOString().slice(0, 10); } catch { return ''; }
}

function buildMarkdown(meta, contentHtml, { imageMap = null } = {}) {
  const parsedTitle = parseQuoteTitle(meta.title, { coverPic: meta.coverPic, wordCount: meta.wordCount });
  const lines = [`# ${parsedTitle.inlineText || '(无标题)'}`, ''];
  if (parsedTitle.isQuote && parsedTitle.lines.length > 1) {
    lines.push(...parsedTitle.lines.map((l) => `> ${l}`), '');
  }
  const cats = []
    .concat(
      meta.categories && meta.categories.primary ? meta.categories.primary : meta.articlePrimaryCategory || [],
      meta.categories && meta.categories.secondary ? meta.categories.secondary : meta.articleSecondaryCategory || []
    )
    .filter(Boolean)
    .join(' / ');
  const cleanSub = meta.subtitle ? parseQuoteTitle(meta.subtitle, { forceQuote: parsedTitle.isQuote }).inlineText : '';
  const kv = [
    ['副标题', cleanSub],
    ['分类', cats],
    ['作者', meta.author],
    ['日期', formatDate(meta.date || meta.createTime)],
  ];
  for (const [k, v] of kv) if (v) lines.push(`- **${k}**：${v}`);
  if (meta.coverPic) {
    const cSrc = (imageMap && imageMap.get(meta.coverPic)) || meta.coverPic;
    lines.push('', `![封面](${cSrc})`);
  }
  lines.push('', '---', '', htmlToText(ensureArticleHtml(contentHtml), { markdown: true, imageMap }), '');
  return lines.join('\n');
}

function buildTxt(meta, contentHtml) {
  const parsedTitle = parseQuoteTitle(meta.title, { coverPic: meta.coverPic, wordCount: meta.wordCount });
  const cleanSub = meta.subtitle ? parseQuoteTitle(meta.subtitle, { forceQuote: parsedTitle.isQuote }).multilineText : '';
  const head = [
    parsedTitle.isQuote ? parsedTitle.multilineText : parsedTitle.inlineText || '(无标题)',
    cleanSub,
    meta.author ? `作者：${meta.author}` : '',
    formatDate(meta.date || meta.createTime),
    '='.repeat(40),
  ].filter(Boolean);
  return head.join('\n') + '\n\n' + htmlToText(ensureArticleHtml(contentHtml), { markdown: false }) + '\n';
}

function buildPostMarkdown(post, { imageMap = null } = {}) {
  const title = post.conception || `${post.author || '练笔'} · 帖子 ${post.id}`;
  const lines = [`# ${title}`, ''];
  if (post.author) lines.push(`- **作者**：${post.author}`);
  if (post.circle && post.circle.name) lines.push(`- **圈子**：${post.circle.name}`);
  const dt = formatDate(post.createTime);
  if (dt) lines.push(`- **时间**：${dt}`);
  lines.push(`- **互动**：赞 ${post.praiseCount || 0} · 藏 ${post.collectCount || 0} · 评 ${post.commentCount || 0}`);
  lines.push('', '---', '', post.text || htmlToText(post.html || post.content || '', { markdown: true, imageMap }), '');
  const imgs = post.images || [];
  if (imgs.length) {
    lines.push('## 配图', '');
    imgs.forEach((img, idx) => {
      const u = typeof img === 'string' ? img : img && img.picPath;
      if (u) lines.push(`![配图 ${idx + 1}](${(imageMap && imageMap.get(u)) || u})`, '');
    });
  }
  return lines.join('\n');
}

function buildPostTxt(post) {
  const title = post.conception || `${post.author || '练笔'} · 帖子 ${post.id}`;
  const head = [
    title,
    post.author ? `作者：${post.author}` : '',
    post.circle && post.circle.name ? `圈子：${post.circle.name}` : '',
    formatDate(post.createTime),
    '='.repeat(40),
  ].filter(Boolean);
  return head.join('\n') + '\n\n' + (post.text || htmlToText(post.html || post.content || '')) + '\n';
}

function buildTopicMarkdown(topic, { imageMap = null } = {}) {
  const lines = [`# 作文题 · ${topic.tags || topic.id}`, ''];
  if (topic.grades) lines.push(`- **适用学段**：${topic.grades}`);
  lines.push('', '## 题目材料', '', topic.topic || '', '');
  if (topic.aiAnalysis) {
    lines.push('## 智能解析', '', htmlToText(topic.aiAnalysis, { markdown: true, imageMap }), '');
  }
  if (topic.aiExample && topic.aiExample.example) {
    lines.push(`## 示例范文：${topic.aiExample.title || ''}`, '', htmlToText(topic.aiExample.example, { markdown: true, imageMap }), '');
  }
  if (Array.isArray(topic.linkArticles) && topic.linkArticles.length) {
    lines.push('## 关联范文', '');
    for (const a of topic.linkArticles) {
      lines.push(`- **${a.title}**${a.subtitle ? ' — ' + a.subtitle : ''} (ID: ${a.id})`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildTopicTxt(topic) {
  const parts = [
    `作文题 · ${topic.tags || topic.id}`,
    '='.repeat(40),
    '【题目材料】',
    topic.topic || '',
  ];
  if (topic.aiAnalysis) parts.push('', '【智能解析】', htmlToText(topic.aiAnalysis));
  if (topic.aiExample && topic.aiExample.example) {
    parts.push('', `【示例范文：${topic.aiExample.title || ''}】`, htmlToText(topic.aiExample.example));
  }
  return parts.join('\n') + '\n';
}

const EDITORIAL_CSS = `
  :root { --bg: #f7f6f2; --card: #ffffff; --ink: #1f1e1b; --muted: #76736b; --red: #c3241e; --red-soft: #fceaea; --gold: #d3af66; --border: #ebe8e0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  @page { size: A4 portrait; margin: 13mm 12mm; }
  body { margin: 0; padding: 24px 16px 64px; background: var(--bg); color: var(--ink); font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif; line-height: 1.85; font-size: 16px; -webkit-font-smoothing: antialiased; }
  .wrap { max-width: 780px; margin: 0 auto; }
  .toc { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px 24px; margin-bottom: 24px; }
  .toc h2 { margin: 0 0 12px; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif; font-size: 19px; color: var(--red); }
  .toc ol { margin: 0; padding-left: 22px; }
  .toc li { margin: 6px 0; font-size: 14.5px; }
  .toc a { color: var(--ink); text-decoration: none; border-bottom: 1px dashed #ccc; }
  .toc a:hover { color: var(--red); }
  article.entry { background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 32px 30px; margin-bottom: 28px; box-shadow: 0 2px 10px rgba(0,0,0,0.03); }
  .entry-head { text-align: center; padding-bottom: 20px; margin-bottom: 22px; border-bottom: 1px solid var(--border); }
  .entry-badges { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .entry-badge, .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; background: var(--red-soft); color: var(--red); font-size: 11.5px; font-weight: 600; line-height: 1.5; white-space: nowrap; }
  .badge-quote { background: var(--red); color: #ffffff; }
  .badge-sec { background: rgba(31, 30, 27, 0.06); color: #5c5952; font-weight: 500; }
  .entry-title { margin: 0 0 10px; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif; font-size: 23px; font-weight: 700; line-height: 1.42; color: #1a1917; }
  .entry-sub { margin: 0 0 10px; color: var(--muted); font-size: 14px; line-height: 1.65; }
  .entry-meta { font-size: 12px; color: #8c887f; display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 10px; }
  .quote-showcase { position: relative; border-radius: 22px; padding: 26px 28px 22px; margin-bottom: 24px; border: 1px solid #eae0ce; background: linear-gradient(135deg, #faf7f0 0%, #fcfbf7 52%, #f4ede0 100%); overflow: hidden; text-align: left; break-inside: avoid; page-break-inside: avoid; }
  .quote-watermark { position: absolute; top: 4px; left: 16px; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif; font-size: 74px; line-height: 1; color: rgba(195, 36, 30, 0.14); pointer-events: none; user-select: none; }
  .quote-showcase-inner { position: relative; z-index: 1; }
  .quote-showcase .entry-badges { justify-content: flex-start; margin-bottom: 12px; }
  .quote-title { margin: 0; font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif; font-size: 22px; font-weight: 700; line-height: 1.65; letter-spacing: 0.02em; color: #1f1e1b; }
  .quote-line { display: block; margin-bottom: 4px; }
  .quote-line:last-child { margin-bottom: 0; }
  .quote-sub { margin: 10px 0 0; font-size: 14px; color: #6e6a62; line-height: 1.65; }
  .quote-attr { margin-top: 18px; padding-top: 12px; border-top: 1px solid rgba(31, 30, 27, 0.09); font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif; font-size: 14px; color: #5c574e; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .quote-date { font-family: "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 12px; color: #8c887f; }
  .entry-cover { width: 100%; max-height: 300px; object-fit: cover; border-radius: 12px; display: block; margin: 0 0 20px; break-inside: avoid; page-break-inside: avoid; }
  .entry-body { word-break: break-word; }
  .entry-body p { margin: 0.75em 0; }
  .entry-body h1, .entry-body h2, .entry-body h3, .entry-body h4 { font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif; break-after: avoid; page-break-after: avoid; }
  .entry-body img { max-width: 100%; height: auto; border-radius: 10px; display: block; margin: 14px auto; break-inside: avoid; page-break-inside: avoid; }
  .entry-body blockquote { margin: 14px 0; padding: 12px 16px; background: rgba(211, 175, 102, 0.12); border-left: 3px solid var(--gold); border-radius: 0 10px 10px 0; color: #3a352c; break-inside: avoid; page-break-inside: avoid; }
  .entry-body figure.reference { margin: 14px 0; break-inside: avoid; page-break-inside: avoid; }
  .entry-body .quote_block { border: 1px solid #ebe8e0; border-radius: 14px; background: #faf8f3; padding: 12px 14px; break-inside: avoid; page-break-inside: avoid; }
  .entry-body .quote_flex-space, .entry-body .quote_block-router { display: flex; align-items: center; justify-content: space-between; gap: 12px; text-decoration: none !important; color: inherit !important; }
  .entry-body .quote_flex-space > div, .entry-body .quote_left { flex: 1; min-width: 0; }
  .entry-body .quote_title { display: block; font-weight: 700; font-size: 0.94em; line-height: 1.4; margin-bottom: 4px; color: #1f1e1b; }
  .entry-body .quote_content, .entry-body .quote_contents { font-size: 0.82em; color: #6e6a62; line-height: 1.48; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .entry-body img.quote_img { width: 68px !important; height: 68px !important; margin: 0 !important; border-radius: 8px; object-fit: cover; flex-shrink: 0; }
  .entry-body [data-layout-directive="reference"] { display: none !important; }
  .topic-box { background: #e8f4fa; border-left: 4px solid #1d7fa8; padding: 16px 18px; border-radius: 0 10px 10px 0; white-space: pre-wrap; margin-bottom: 20px; break-inside: avoid; page-break-inside: avoid; }
  .section-tag { display: inline-block; background: var(--red); color: #fff; font-weight: 700; font-size: 14px; padding: 4px 12px; border-radius: 6px; margin: 20px 0 10px; break-after: avoid; page-break-after: avoid; }
  .post-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin-top: 18px; }
  .post-gallery img { width: 100%; border-radius: 10px; border: 1px solid var(--border); break-inside: avoid; page-break-inside: avoid; }
  .footer { text-align: center; color: #9a968c; font-size: 12px; margin-top: 28px; padding-top: 12px; border-top: 1px solid var(--border); }
  @media print {
    body { background: #ffffff; padding: 0; font-size: 14.5px; line-height: 1.85; }
    .wrap { max-width: 100%; }
    .toc { box-shadow: none; background: #faf8f3; border: 1px solid #ebe8e0; border-radius: 12px; padding: 16px 20px; margin-bottom: 18px; break-after: page; page-break-after: always; }
    article.entry { background: #ffffff; box-shadow: none; border: none; border-radius: 0; padding: 0; margin: 0; break-after: page; page-break-after: always; }
    article.entry:last-of-type { break-after: auto; page-break-after: auto; }
    .entry-body img:not(.quote_img) { max-height: 225mm; }
  }
`;

function renderEntryHtml(entry, idx, imageMap, { stripImages = false } = {}) {
  const anchor = `item-${idx + 1}`;
  if (entry.kind === 'post') {
    const p = entry.data;
    const title = p.conception || `${p.author || '练笔'} · 帖子`;
    const body = rewriteHtmlImages(
      p.html || `<p>${escapeHtml(p.text || p.content || '').replace(/\n/g, '<br>')}</p>`,
      imageMap,
      { stripImages }
    );
    const gallery = stripImages
      ? ''
      : (p.images || [])
          .map((im) => {
            const u = typeof im === 'string' ? im : im && im.picPath;
            if (!u) return '';
            const src = (imageMap && (imageMap.get(u) || imageMap.get(u.replace(/^http:\/\//i, 'https://')))) || u;
            return `<img referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="配图" />`;
          })
          .join('');
    return `<article class="entry" id="${anchor}">
      <header class="entry-head">
        <div class="entry-badges"><span class="badge">${escapeHtml((p.circle && p.circle.name) || '练笔帖子')}</span></div>
        <h1 class="entry-title">${escapeHtml(title)}</h1>
        <div class="entry-meta"><span>${escapeHtml(p.author || '匿名')}</span><span>${escapeHtml(formatDate(p.createTime))}</span><span>赞 ${p.praiseCount || 0}</span></div>
      </header>
      <div class="entry-body">${body}</div>
      ${gallery ? `<div class="post-gallery">${gallery}</div>` : ''}
    </article>`;
  }

  if (entry.kind === 'topic') {
    const t = entry.data;
    const analysis = t.aiAnalysis
      ? `<div class="section-tag">智能解析</div><div class="entry-body">${rewriteHtmlImages(t.aiAnalysis, imageMap, { stripImages })}</div>`
      : '';
    const example =
      t.aiExample && t.aiExample.example
        ? `<div class="section-tag">示例范文 · ${escapeHtml(t.aiExample.title || '')}</div><div class="entry-body">${rewriteHtmlImages(t.aiExample.example, imageMap, { stripImages })}</div>`
        : '';
    return `<article class="entry" id="${anchor}">
      <header class="entry-head">
        <div class="entry-badges"><span class="badge">${escapeHtml(t.tags || '作文真题')}</span></div>
        <h1 class="entry-title">作文题 · ${escapeHtml(t.tags || t.id)}</h1>
        ${t.grades ? `<div class="entry-meta"><span>适用学段：${escapeHtml(t.grades)}</span></div>` : ''}
      </header>
      <div class="topic-box">${escapeHtml(t.topic || '')}</div>
      ${analysis}
      ${example}
    </article>`;
  }

  // Default: article
  const a = entry.data;
  const parsedTitle = parseQuoteTitle(a.title, { coverPic: a.coverPic, wordCount: a.wordCount });
  const parsedSub = a.subtitle ? parseQuoteTitle(a.subtitle, { forceQuote: parsedTitle.isQuote }) : null;
  const subHtml = parsedSub
    ? parsedSub.isQuote
      ? parsedSub.lines.map(escapeHtml).join('<br />')
      : escapeHtml(parsedSub.inlineText)
    : '';
  const primaryCats = (a.categories && Array.isArray(a.categories.primary) ? a.categories.primary : []).filter(Boolean);
  const secondaryCats = (a.categories && Array.isArray(a.categories.secondary) ? a.categories.secondary : []).filter(Boolean).slice(0, 4);
  const badgesHtml = [
    ...primaryCats.map((c) => `<span class="badge">${escapeHtml(c)}</span>`),
    ...secondaryCats.map((c) => `<span class="badge badge-sec">${escapeHtml(c)}</span>`),
  ].join('');
  const cover =
    !stripImages && a.coverPic
      ? (imageMap && (imageMap.get(a.coverPic) || imageMap.get(a.coverPic.replace(/^http:\/\//i, 'https://')))) || a.coverPic
      : '';
  const rawBody = ensureArticleHtml(a.contentHtml || a.content || a.text || '');
  const body = rewriteHtmlImages(rawBody, imageMap, { stripImages });

  const headerHtml = parsedTitle.isQuote
    ? `<header class="quote-showcase">
      <span class="quote-watermark" aria-hidden="true">“</span>
      <div class="quote-showcase-inner">
        <div class="entry-badges">
          <span class="badge badge-quote">名言金句</span>
          ${badgesHtml}
        </div>
        <h1 class="quote-title">${parsedTitle.lines.map((l) => `<span class="quote-line">${escapeHtml(l)}</span>`).join('')}</h1>
        ${subHtml ? `<p class="quote-sub">${subHtml}</p>` : ''}
        <div class="quote-attr">
          <span>—— ${escapeHtml(a.author || '纸条金句')}</span>
          ${a.date ? `<span class="quote-date">${escapeHtml(formatDate(a.date))}</span>` : ''}
        </div>
      </div>
    </header>`
    : `<header class="entry-head">
      ${badgesHtml ? `<div class="entry-badges">${badgesHtml}</div>` : ''}
      <h1 class="entry-title">${escapeHtml(parsedTitle.inlineText || '(无标题)')}</h1>
      ${subHtml ? `<p class="entry-sub">${subHtml}</p>` : ''}
      <div class="entry-meta">
        <span>${escapeHtml(a.author || '纸条君')}</span>
        ${a.wordCount ? `<span>约 ${Number(a.wordCount)} 字</span>` : ''}
        ${a.date ? `<span>${escapeHtml(formatDate(a.date))}</span>` : ''}
      </div>
    </header>`;

  return `<article class="entry" id="${anchor}">
    ${headerHtml}
    ${cover ? `<img class="entry-cover" referrerpolicy="no-referrer" src="${escapeHtml(cover)}" alt="封面" />` : ''}
    <div class="entry-body">${body}</div>
  </article>`;
}

function buildStandaloneHtml(entries, { title = '纸条文库离线合辑', imageMap = null, stripImages = false } = {}) {
  const list = Array.isArray(entries) ? entries : [entries];
  const cleanDocTitle = parseQuoteTitle(title).inlineText || '纸条文库离线合辑';
  const toc =
    list.length > 1
      ? `<nav class="toc"><h2>目录（共 ${list.length} 篇）</h2><ol>${list
          .map((e, i) => {
            const label =
              e.kind === 'post'
                ? e.data.conception || `${e.data.author || '练笔'} · 帖子`
                : e.kind === 'topic'
                ? `作文题 · ${e.data.tags || e.data.id}`
                : parseQuoteTitle(e.data.title, { coverPic: e.data.coverPic, wordCount: e.data.wordCount }).inlineText || '(无标题)';
            return `<li><a href="#item-${i + 1}">${escapeHtml(label)}</a></li>`;
          })
          .join('')}</ol></nav>`
      : '';
  const articlesHtml = list.map((e, i) => renderEntryHtml(e, i, imageMap, { stripImages })).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="referrer" content="no-referrer" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:;" />
  <title>${escapeHtml(cleanDocTitle)}</title>
  <style>${EDITORIAL_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${toc}
    ${articlesHtml}
    <div class="footer">离线归档导出 · ${new Date().toISOString().slice(0, 10)}</div>
  </div>
</body>
</html>`;
}

module.exports = {
  htmlToText,
  stripEssayAnnotations,
  decodeEntities,
  escapeHtml,
  parseQuoteTitle,
  ensureArticleHtml,
  extractImageUrls,
  rewriteHtmlImages,
  buildMarkdown,
  buildTxt,
  buildPostMarkdown,
  buildPostTxt,
  buildTopicMarkdown,
  buildTopicTxt,
  buildStandaloneHtml,
};
