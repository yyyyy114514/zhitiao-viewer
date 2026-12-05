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

function extractImageUrls(html, extraImages = []) {
  const urls = new Set();
  const str = stripEssayAnnotations(html);
  const re = /<img[^>]*src=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(str))) {
    if (m[1] && /^https?:\/\//i.test(m[1]) && !/pic_article_notes_/i.test(m[1])) urls.add(m[1]);
  }
  for (const img of extraImages || []) {
    const u = typeof img === 'string' ? img : img && (img.picPath || img.url);
    if (u && /^https?:\/\//i.test(u) && !/pic_article_notes_/i.test(u)) urls.add(u);
  }
  return [...urls];
}

function rewriteHtmlImages(html, imageMap) {
  if (!html) return '';
  let out = stripEssayAnnotations(html).replace(/<script[\s\S]*?<\/script>/gi, '');
  if (imageMap && imageMap.size > 0) {
    out = out.replace(/(<img[^>]*src=["'])([^"']+)(["'][^>]*>)/gi, (m, pre, src, suf) => {
      const mapped = imageMap.get(src);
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
  const lines = [`# ${meta.title || '(无标题)'}`, ''];
  const cats = []
    .concat(
      meta.categories && meta.categories.primary ? meta.categories.primary : meta.articlePrimaryCategory || [],
      meta.categories && meta.categories.secondary ? meta.categories.secondary : meta.articleSecondaryCategory || []
    )
    .filter(Boolean)
    .join(' / ');
  const kv = [
    ['副标题', meta.subtitle],
    ['分类', cats],
    ['作者', meta.author],
    ['日期', formatDate(meta.date || meta.createTime)],
  ];
  for (const [k, v] of kv) if (v) lines.push(`- **${k}**：${v}`);
  if (meta.coverPic) {
    const cSrc = (imageMap && imageMap.get(meta.coverPic)) || meta.coverPic;
    lines.push('', `![封面](${cSrc})`);
  }
  lines.push('', '---', '', htmlToText(contentHtml, { markdown: true, imageMap }), '');
  return lines.join('\n');
}

function buildTxt(meta, contentHtml) {
  const head = [
    meta.title || '(无标题)',
    meta.subtitle || '',
    meta.author ? `作者：${meta.author}` : '',
    formatDate(meta.date || meta.createTime),
    '='.repeat(40),
  ].filter(Boolean);
  return head.join('\n') + '\n\n' + htmlToText(contentHtml, { markdown: false }) + '\n';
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
  :root { --bg: #f7f6f2; --card: #ffffff; --ink: #222222; --muted: #6e6c66; --red: #c3241e; --gold: #d3af66; --border: #e8e5dd; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px 64px; background: var(--bg); color: var(--ink); font-family: "PingFang SC", "Microsoft YaHei", -apple-system, sans-serif; line-height: 1.85; font-size: 16px; }
  .wrap { max-width: 820px; margin: 0 auto; }
  .toc { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px 24px; margin-bottom: 24px; }
  .toc h2 { margin: 0 0 12px; font-family: "Noto Serif SC", "Songti SC", "STSong", serif; font-size: 20px; color: var(--red); }
  .toc ol { margin: 0; padding-left: 20px; }
  .toc li { margin: 6px 0; }
  .toc a { color: var(--ink); text-decoration: none; border-bottom: 1px dashed #ccc; }
  .toc a:hover { color: var(--red); }
  article.entry { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 32px 28px; margin-bottom: 28px; box-shadow: 0 2px 10px rgba(0,0,0,0.03); }
  .entry-head { text-align: center; padding-bottom: 20px; margin-bottom: 24px; border-bottom: 1px solid var(--border); }
  .entry-badge { display: inline-block; padding: 2px 10px; border-radius: 999px; background: #fceaea; color: var(--red); font-size: 12px; font-weight: 600; margin-bottom: 10px; }
  .entry-title { margin: 0 0 10px; font-family: "Noto Serif SC", "Songti SC", "STSong", serif; font-size: 24px; line-height: 1.4; color: #1a1a1a; }
  .entry-sub { margin: 0 0 10px; color: var(--muted); font-size: 14px; }
  .entry-meta { font-size: 12px; color: #908d84; }
  .entry-cover { width: 100%; max-height: 360px; object-fit: cover; border-radius: 12px; margin-bottom: 20px; }
  .entry-body img { max-width: 100%; height: auto; border-radius: 8px; display: block; margin: 14px auto; }
  .entry-body blockquote { margin: 14px 0; padding: 12px 16px; background: #faf7f0; border-left: 3px solid var(--gold); border-radius: 0 8px 8px 0; color: #444; }
  .entry-body p { margin: 12px 0; }
  .topic-box { background: #f2f8fc; border-left: 4px solid #1d7fa8; padding: 16px 18px; border-radius: 0 10px 10px 0; white-space: pre-wrap; margin-bottom: 20px; }
  .section-tag { display: inline-block; background: var(--red); color: #fff; font-weight: 700; font-size: 14px; padding: 4px 12px; border-radius: 6px; margin: 20px 0 10px; }
  .post-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin-top: 18px; }
  .post-gallery img { width: 100%; border-radius: 10px; border: 1px solid var(--border); }
  .footer { text-align: center; color: #9a968c; font-size: 12px; margin-top: 32px; }
  @media print {
    body { background: #fff; padding: 0; font-size: 11pt; }
    article.entry { box-shadow: none; border: none; border-radius: 0; padding: 0; page-break-after: always; }
    article.entry:last-of-type { page-break-after: auto; }
  }
`;

function renderEntryHtml(entry, idx, imageMap) {
  const anchor = `item-${idx + 1}`;
  if (entry.kind === 'post') {
    const p = entry.data;
    const title = p.conception || `${p.author || '练笔'} · 帖子`;
    const body = rewriteHtmlImages(p.html || `<p>${escapeHtml(p.text || p.content || '').replace(/\n/g, '<br>')}</p>`, imageMap);
    const gallery = (p.images || [])
      .map((im) => {
        const u = typeof im === 'string' ? im : im && im.picPath;
        if (!u) return '';
        const src = (imageMap && imageMap.get(u)) || u;
        return `<img referrerpolicy="no-referrer" src="${escapeHtml(src)}" alt="配图" />`;
      })
      .join('');
    return `<article class="entry" id="${anchor}">
      <div class="entry-head">
        <div class="entry-badge">${escapeHtml((p.circle && p.circle.name) || '练笔帖子')}</div>
        <h1 class="entry-title">${escapeHtml(title)}</h1>
        <div class="entry-meta">${escapeHtml(p.author || '匿名')} · ${escapeHtml(formatDate(p.createTime))} · 赞 ${p.praiseCount || 0}</div>
      </div>
      <div class="entry-body">${body}</div>
      ${gallery ? `<div class="post-gallery">${gallery}</div>` : ''}
    </article>`;
  }

  if (entry.kind === 'topic') {
    const t = entry.data;
    const analysis = t.aiAnalysis ? `<div class="section-tag">智能解析</div><div class="entry-body">${rewriteHtmlImages(t.aiAnalysis, imageMap)}</div>` : '';
    const example =
      t.aiExample && t.aiExample.example
        ? `<div class="section-tag">示例范文 · ${escapeHtml(t.aiExample.title || '')}</div><div class="entry-body">${rewriteHtmlImages(t.aiExample.example, imageMap)}</div>`
        : '';
    return `<article class="entry" id="${anchor}">
      <div class="entry-head">
        <div class="entry-badge">${escapeHtml(t.tags || '作文真题')}</div>
        <h1 class="entry-title">作文题 · ${escapeHtml(t.tags || t.id)}</h1>
        ${t.grades ? `<div class="entry-meta">适用学段：${escapeHtml(t.grades)}</div>` : ''}
      </div>
      <div class="topic-box">${escapeHtml(t.topic || '')}</div>
      ${analysis}
      ${example}
    </article>`;
  }

  // Default: article
  const a = entry.data;
  const cats = []
    .concat(a.categories && a.categories.primary ? a.categories.primary : [], a.categories && a.categories.secondary ? a.categories.secondary : [])
    .filter(Boolean)
    .join(' · ');
  const cover = a.coverPic ? (imageMap && imageMap.get(a.coverPic)) || a.coverPic : '';
  const body = rewriteHtmlImages(a.contentHtml || a.content || `<p>${escapeHtml(a.text || '').replace(/\n/g, '<br>')}</p>`, imageMap);
  return `<article class="entry" id="${anchor}">
    <div class="entry-head">
      ${cats ? `<div class="entry-badge">${escapeHtml(cats)}</div>` : ''}
      <h1 class="entry-title">${escapeHtml(a.title || '(无标题)')}</h1>
      ${a.subtitle ? `<p class="entry-sub">${escapeHtml(a.subtitle)}</p>` : ''}
      <div class="entry-meta">${escapeHtml(a.author || '纸条君')}${a.date ? ' · ' + escapeHtml(formatDate(a.date)) : ''}</div>
    </div>
    ${cover ? `<img class="entry-cover" referrerpolicy="no-referrer" src="${escapeHtml(cover)}" alt="封面" />` : ''}
    <div class="entry-body">${body}</div>
  </article>`;
}

function buildStandaloneHtml(entries, { title = '纸条文库离线合辑', imageMap = null } = {}) {
  const list = Array.isArray(entries) ? entries : [entries];
  const toc =
    list.length > 1
      ? `<nav class="toc"><h2>目录（共 ${list.length} 篇）</h2><ol>${list
          .map((e, i) => {
            const label =
              e.kind === 'post'
                ? e.data.conception || `${e.data.author || '练笔'} · 帖子`
                : e.kind === 'topic'
                ? `作文题 · ${e.data.tags || e.data.id}`
                : e.data.title || '(无标题)';
            return `<li><a href="#item-${i + 1}">${escapeHtml(label)}</a></li>`;
          })
          .join('')}</ol></nav>`
      : '';
  const articlesHtml = list.map((e, i) => renderEntryHtml(e, i, imageMap)).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(title)}</title>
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
