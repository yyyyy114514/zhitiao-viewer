export interface ParsedZhitiaoTitle {
  isQuote: boolean;
  lines: string[];
  columnTag?: string;
  mainTitle?: string;
  inlineText: string;
  multilineText: string;
}

export interface TitleParseMeta {
  coverPic?: string;
  wordCount?: number;
  forceQuote?: boolean;
}

const COLUMN_TAG_SUFFIX_RE =
  /(?:素材|时事|范文|真题|特辑|合集|联考|期中|期末|月考|模考|高考|中考|作文|赏析|好句|札记|导读|活动|征集|话题|专栏|盘点|汇总|解读|热点|精选)$/;

function isColumnPrefixPipe(left: string, meta?: TitleParseMeta): boolean {
  if (meta?.forceQuote) return false;
  if (!left || left.length > 16 || /[，。！？；：、…—]/.test(left)) return false;
  if (meta?.coverPic) return true;
  if ((meta?.wordCount || 0) > 600) return true;
  const stripped = left.replace(/[①②③④⑤⑥⑦⑧⑨⑩0-9]+$/, '');
  return COLUMN_TAG_SUFFIX_RE.test(stripped);
}

export function joinQuoteSegmentsInline(lines: string[]): string {
  let out = '';
  for (const raw of lines) {
    const seg = raw.trim();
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

export function parseZhitiaoTitle(rawTitle: unknown, meta?: TitleParseMeta): ParsedZhitiaoTitle {
  const raw = String(rawTitle ?? '').trim();
  if (!raw) {
    return { isQuote: Boolean(meta?.forceQuote), lines: [], inlineText: '', multilineText: '' };
  }

  if (!raw.includes('|')) {
    if (meta?.forceQuote) {
      const lines = raw
        .split(/\r?\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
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

  const parts = raw
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) {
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

export function formatZhitiaoInlineTitle(rawTitle: unknown, meta?: TitleParseMeta): string {
  return parseZhitiaoTitle(rawTitle, meta).inlineText;
}

export function formatQuoteMultiline(rawQuote: unknown): string {
  return parseZhitiaoTitle(rawQuote, { forceQuote: true }).multilineText;
}

function escapeBasicHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SECTION_LABEL_ONLY_RE = /^(适用主题|出处|赏析|解析|示例|用法|解读|点拨|立意|话题)\s*[：:]\s*$/;
const SECTION_LABEL_INLINE_RE = /^(适用主题|出处|赏析|解析|示例|用法|解读|点拨|立意|话题)([：:])\s*(.+)$/;

export function ensureStructuredArticleHtml(rawHtmlOrText: string): string {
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

  const htmlParts: string[] = [];
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;

    if (lines.length >= 2 && SECTION_LABEL_ONLY_RE.test(lines[0])) {
      const labelMatch = lines[0].match(SECTION_LABEL_ONLY_RE);
      const label = labelMatch ? labelMatch[1] : lines[0].replace(/[：:]\s*$/, '');
      const rest = lines.slice(1).map(escapeBasicHtml).join('<br />');
      htmlParts.push(`<p><strong>${escapeBasicHtml(label)}：</strong></p><p>${rest}</p>`);
      continue;
    }

    for (const line of lines) {
      const labelOnly = line.match(SECTION_LABEL_ONLY_RE);
      if (labelOnly) {
        htmlParts.push(`<p><strong>${escapeBasicHtml(labelOnly[1])}：</strong></p>`);
        continue;
      }
      const inlineMatch = line.match(SECTION_LABEL_INLINE_RE);
      if (inlineMatch) {
        htmlParts.push(
          `<p><strong>${escapeBasicHtml(inlineMatch[1])}${inlineMatch[2]}</strong>${escapeBasicHtml(inlineMatch[3])}</p>`
        );
        continue;
      }
      htmlParts.push(`<p>${escapeBasicHtml(line)}</p>`);
    }
  }
  return htmlParts.join('\n');
}
