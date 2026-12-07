import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Headphones,
  Star,
  Plus,
  Check,
  PanelRightClose,
  PanelRightOpen,
  Type,
  MessageSquare,
  Sparkles,
  Copy,
  Image as ImageIcon,
  BookmarkPlus,
  BookOpen,
  List,
  Loader2,
  FileText,
  FileCode,
  Printer,
  X,
  Lock,
  KeyRound,
  RefreshCw,
} from 'lucide-react';
import type {
  ArticleDetail,
  AudioTrack,
  ExposureMap,
  InviteQuotaInfo,
  PaperTheme,
  PostDetail,
  ReaderPrefs,
  ReaderTarget,
  TopicDetail,
} from '../../types';
import { api, ApiError } from '../../lib/api';
import {
  buildClientMarkdown,
  buildClientStandaloneHtml,
  buildClientTxt,
  exportPrintPdf,
  fetchClientAudioBytes,
  saveFilename,
  triggerDownload,
  type ExportEntry,
} from '../../lib/clientExport';
import { renderEntriesToClientPdfBlob } from '../../lib/clientPdf';
import {
  handleImgError,
  isZhitiaoMediaUrl,
  mediaSrc,
  toMediaProxyUrl,
  upgradeZhitiaoHttps,
} from '../../lib/mediaUrl';
import {
  CLOUD_FONTS,
  type CachedFontMeta,
  type CloudFontId,
  type FontDownloadProgress,
} from '../../lib/cloudFonts';
import {
  ensureStructuredArticleHtml,
  formatQuoteMultiline,
  parseZhitiaoTitle,
} from '../../lib/quoteFormat';

interface Props {
  target: ReaderTarget;
  exposure: ExposureMap;
  prefs: ReaderPrefs;
  onUpdatePrefs: (p: ReaderPrefs) => void;
  cachedFonts?: Record<string, CachedFontMeta>;
  fontProgress?: FontDownloadProgress | null;
  onSelectFont?: (id: CloudFontId) => void;
  isBookmarked: boolean;
  isInBasket: boolean;
  onToggleBookmark: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string }) => void;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string }) => void;
  onAddExcerpt: (quote: string, sourceTitle: string, sourceAuthor?: string) => void;
  onOpenPoster: (quote: string, sourceTitle: string, sourceAuthor?: string) => void;
  onOpenImageExport?: (entry: ExportEntry) => void;
  onPlayAudio: (track: AudioTrack) => void;
  activeTtsPara: number;
  onOpenTarget: (t: ReaderTarget) => void;
  canGoBack?: boolean;
  onGoBack?: () => void;
  onJumpCollection?: (id: string) => void;
  onJumpMonthly?: (id: string) => void;
  onClose?: () => void;
  onCloseRightPane?: () => void;
  onCollapseSplit?: () => void;
  onOpenSplit?: () => void;
  isMobileModal?: boolean;
  inviteQuota?: InviteQuotaInfo | null;
  onUnlockSingleTarget?: (target: ReaderTarget) => Promise<boolean>;
  onRefreshQuota?: () => Promise<void>;
  onOpenSwitchInvite?: () => void;
}

interface TocItem {
  id: string;
  text: string;
}

interface EssayNote {
  id: string;
  title: string;
  color: string;
  content: string;
  quote: string;
}

function safeDecodeNote(raw: string): string {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function extractRouterParam(rawParams: string | null): string {
  if (!rawParams) return '';
  try {
    const parsed = JSON.parse(rawParams);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim()) return item.trim();
        if (item && typeof item === 'object') {
          const v = item.val ?? item.value ?? item.id ?? item.articleId ?? item.topicId ?? item.pid;
          if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      const v =
        parsed.articleId ??
        parsed.noteId ??
        parsed.topicId ??
        parsed.pid ??
        parsed.paragraphId ??
        parsed.id ??
        parsed.mId ??
        parsed.monthlyId ??
        parsed.val;
      if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
    }
  } catch {
    const m = rawParams.match(/([A-Za-z0-9_=-]{2,})/);
    if (m) return m[1];
  }
  return '';
}

function parseInternalHref(href: string): { attr: string; id: string } | null {
  if (!href) return null;
  const h = href.trim();
  const isZt =
    /zuowenzhitiao\.com|zhitiao:\/\//i.test(h) ||
    /^(?:\/|\?|#)/.test(h) ||
    /(?:articleId|noteId|topicId|essayId|paragraphId|collectionId|monthlyId|seminarId)=/i.test(h);
  if (!isZt) return null;

  let m: RegExpMatchArray | null;
  if ((m = h.match(/(?:articleId|noteId)=([^&#]+)/i)) || (m = h.match(/\/(?:article|longArticleDetail|shortNoteDetail|audioArticleDetail)\/([^/?#]+)/i))) {
    return { attr: 'data-zt-article', id: decodeURIComponent(m[1]) };
  }
  if ((m = h.match(/(?:topicId|essayId)=([^&#]+)/i)) || (m = h.match(/\/(?:topic|easyTopic)\/([^/?#]+)/i))) {
    return { attr: 'data-zt-topic', id: decodeURIComponent(m[1]) };
  }
  if ((m = h.match(/(?:paragraphId|pid)=([^&#]+)/i)) || (m = h.match(/\/(?:post|paragraph)\/([^/?#]+)/i))) {
    return { attr: 'data-zt-post', id: decodeURIComponent(m[1]) };
  }
  if ((m = h.match(/collectionDetails\?[^#]*\bid=([^&#]+)/i)) || (m = h.match(/collectionId=([^&#]+)/i))) {
    return { attr: 'data-zt-collection', id: decodeURIComponent(m[1]) };
  }
  if ((m = h.match(/(?:monthlyId|seminarId|mId)=([^&#]+)/i)) || (m = h.match(/\/(?:monthly|seminar)\/([^/?#]+)/i))) {
    return { attr: 'data-zt-monthly', id: decodeURIComponent(m[1]) };
  }
  return null;
}

const SAFE_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'text-align',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-indent',
  'line-height',
]);

function sanitizeInlineStyle(raw: string): string {
  if (!raw) return '';
  const kept: string[] = [];
  for (const decl of String(raw).split(';')) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!SAFE_STYLE_PROPS.has(prop) || !val) continue;
    if (/url\s*\(|expression\s*\(|@import|javascript:|vbscript:|behavior\s*:|-moz-binding/i.test(val)) continue;
    if (!/^[#a-zA-Z0-9(),.\s%+-]{1,80}$/.test(val)) continue;
    kept.push(`${prop}: ${val}`);
  }
  return kept.join('; ');
}

function sanitizeSrcset(raw: string): string {
  if (!raw) return '';
  const parts: string[] = [];
  for (const item of String(raw).split(',')) {
    const seg = item.trim();
    if (!seg) continue;
    const tokens = seg.split(/\s+/);
    const urlPart = tokens[0].replace(/[\u0000-\u0020\u007f]/g, '');
    const desc = tokens.slice(1).join(' ');
    if (/^https?:\/\//i.test(urlPart) || urlPart.startsWith('/')) {
      const proxied = mediaSrc(upgradeZhitiaoHttps(urlPart));
      parts.push(desc ? `${proxied} ${desc}` : proxied);
    }
  }
  return parts.join(', ');
}

function sanitizeHtmlForRender(rawHtml: string): {
  html: string;
  toc: TocItem[];
  paragraphs: string[];
  notes: Record<string, EssayNote>;
  noteList: EssayNote[];
} {
  const toc: TocItem[] = [];
  const paragraphs: string[] = [];
  const notes: Record<string, EssayNote> = {};
  const noteOrder: string[] = [];
  if (!rawHtml) return { html: '', toc, paragraphs, notes, noteList: [] };

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  doc
    .querySelectorAll('script, iframe, object, embed, svg, math, style, link, meta, base, form, frame, frameset, template')
    .forEach((n) => n.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        el.removeAttribute(attr.name);
      } else if (name === 'style') {
        const cleanStyle = sanitizeInlineStyle(attr.value);
        if (cleanStyle) el.setAttribute('style', cleanStyle);
        else el.removeAttribute('style');
      } else if (name === 'srcset') {
        const cleanSrcset = sanitizeSrcset(attr.value);
        if (cleanSrcset) el.setAttribute('srcset', cleanSrcset);
        else el.removeAttribute('srcset');
      }
    }
  });

  // 1. Handle App router banners: remove VIP/WeChat/Course promos, wire content banners to native Reader/Library
  doc.querySelectorAll('img.wxJump-by_img, img.coureJump-by_img').forEach((el) => {
    const p = el.parentElement;
    el.remove();
    if (p && p.tagName === 'P' && !p.textContent?.trim() && !p.querySelector('img')) p.remove();
  });

  doc.querySelectorAll('img.router-by_img').forEach((img) => {
    const link = (img.getAttribute('link') || '').trim();
    const linkLow = link.toLowerCase();
    const val = extractRouterParam(img.getAttribute('params'));

    if (/openvip|vipmember|shop|course|buy|pay|mall/i.test(linkLow)) {
      const p = img.parentElement;
      img.remove();
      if (p && p.tagName === 'P' && !p.textContent?.trim() && !p.querySelector('img')) p.remove();
      return;
    }

    if (val) {
      if (linkLow.includes('article') || linkLow.includes('shortnote')) {
        img.setAttribute('data-zt-article', val);
      } else if (linkLow.includes('topic') || linkLow.includes('question')) {
        img.setAttribute('data-zt-topic', val);
      } else if (linkLow.includes('paragraph') || linkLow.includes('post')) {
        img.setAttribute('data-zt-post', val);
      } else if (linkLow.includes('collection')) {
        img.setAttribute('data-zt-collection', val);
      } else if (linkLow.includes('monthly') || linkLow.includes('seminar')) {
        img.setAttribute('data-zt-monthly', val);
      }
      if (
        img.hasAttribute('data-zt-article') ||
        img.hasAttribute('data-zt-topic') ||
        img.hasAttribute('data-zt-post') ||
        img.hasAttribute('data-zt-collection') ||
        img.hasAttribute('data-zt-monthly')
      ) {
        img.classList.add('zt-clickable-banner');
        img.setAttribute('role', 'button');
        img.setAttribute('title', '点击打开关联内容');
      }
    }
  });

  // 2. Transform Zhitiao App model-essay "TextRemarks" ("注") into interactive inline badges + highlighted passages
  const allI = Array.from(doc.querySelectorAll('i'));
  const remarkImgs = Array.from(doc.querySelectorAll('img.TextRemarks, img[src*="pic_article_notes_"]'));
  remarkImgs.forEach((img, idx) => {
    const rawId = (img.getAttribute('data-notesid') || img.parentElement?.getAttribute('id') || `note_${idx}`).trim();
    const noteType = (img.getAttribute('data-notetype') || '作文点评').trim() || '作文点评';
    const color = (img.getAttribute('data-color') || '1').trim() || '1';
    const content = safeDecodeNote(img.getAttribute('data-content') || '');

    // Match all <i> tags sharing this notesId (some annotations span across multiple <p> blocks)
    const matchedSegs = allI.filter((el) => el.getAttribute('id') === rawId);
    if (!matchedSegs.length && img.parentElement?.tagName === 'I') {
      matchedSegs.push(img.parentElement);
    }

    const quoteParts: string[] = [];
    matchedSegs.forEach((seg) => {
      seg.classList.add('zt-annotated-seg');
      seg.setAttribute('data-zt-note', rawId);
      seg.setAttribute('data-zt-color', color);
      // Strip ugly inline grey background so our themed highlight styles apply cleanly
      const st = seg.getAttribute('style') || '';
      const cleanedStyle = st
        .replace(/background(?:-color)?\s*:[^;]+;?/gi, '')
        .replace(/border-bottom\s*:[^;]+;?/gi, '')
        .trim();
      if (cleanedStyle) seg.setAttribute('style', cleanedStyle);
      else seg.removeAttribute('style');
      const txt = (seg.textContent || '').trim();
      if (txt) quoteParts.push(txt);
    });

    const badge = doc.createElement('span');
    badge.setAttribute('role', 'button');
    badge.setAttribute('tabindex', '0');
    badge.className = 'zt-note-badge';
    badge.setAttribute('data-zt-note', rawId);
    badge.setAttribute('data-zt-color', color);
    badge.setAttribute('title', `点击查看「${noteType}」`);
    badge.textContent = '注';
    img.replaceWith(badge);

    if (!notes[rawId]) noteOrder.push(rawId);
    if (content || !notes[rawId]) {
      notes[rawId] = {
        id: rawId,
        title: noteType,
        color,
        content: content || '暂无详细解析文字',
        quote: quoteParts.join('\n').trim(),
      };
    }
  });

  // 3. Wire internal Zhitiao reference cards (.quote_block), essay-topic buttons, and <a href> links
  doc.querySelectorAll('.quote_block').forEach((block) => {
    const router = block.querySelector('a.quote_block-router, [articleid]') as HTMLElement | null;
    let targetId =
      (router?.getAttribute('articleid') ||
        router?.getAttribute('data-article-id') ||
        router?.getAttribute('pid') ||
        router?.getAttribute('topicid') ||
        '').trim();
    const routerType = (router?.getAttribute('type') || '').toLowerCase();

    if (!targetId) {
      const comp = block.closest('[data-layout-component]');
      const prev = comp?.previousElementSibling;
      if (prev && prev.getAttribute('data-layout-directive') === 'reference') {
        targetId = (prev.textContent || '').trim();
      }
    }

    if (targetId) {
      if (routerType === 'paragraph' || routerType === 'post' || router?.hasAttribute('pid')) {
        block.setAttribute('data-zt-post', targetId);
      } else if (routerType === 'topic' || router?.hasAttribute('topicid')) {
        block.setAttribute('data-zt-topic', targetId);
      } else {
        block.setAttribute('data-zt-article', targetId);
      }
      block.setAttribute('role', 'button');
      block.setAttribute('tabindex', '0');
      if (!block.querySelector('.zt-quote-cta')) {
        const textWrap = block.querySelector('.quote_flex-space > div, .quote_left') || block;
        const cta = doc.createElement('span');
        cta.className = 'zt-quote-cta';
        cta.textContent = '阅读全文 →';
        textWrap.appendChild(cta);
      }
    }

    // Empty 0x0 <a class="quote_block-router"></a> sibling interferes with semantics; remove if empty
    if (router && router.tagName === 'A' && !router.textContent?.trim() && !router.querySelector('img')) {
      router.remove();
    } else if (router) {
      router.removeAttribute('href');
    }
  });

  doc.querySelectorAll('a.quote_block-router[articleid]').forEach((a) => {
    const aid = (a.getAttribute('articleid') || '').trim();
    if (aid) {
      a.setAttribute('data-zt-article', aid);
      a.removeAttribute('href');
    }
  });

  doc.querySelectorAll('.essay-topic-reference-button[data-essay-id]').forEach((el) => {
    const tid = (el.getAttribute('data-essay-id') || '').trim();
    if (tid) {
      el.setAttribute('data-zt-topic', tid);
      el.setAttribute('role', 'button');
    }
  });

  doc.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') || '').trim();
    const directAid = (a.getAttribute('articleid') || a.getAttribute('data-article-id') || '').trim();
    const directPid = (a.getAttribute('pid') || a.getAttribute('data-post-id') || '').trim();
    const directTid = (a.getAttribute('topicid') || a.getAttribute('data-essay-id') || '').trim();

    if (directAid) {
      a.setAttribute('data-zt-article', directAid);
      a.removeAttribute('href');
      a.classList.add('zt-internal-link');
      a.setAttribute('role', 'button');
      return;
    }
    if (directPid) {
      a.setAttribute('data-zt-post', directPid);
      a.removeAttribute('href');
      a.classList.add('zt-internal-link');
      a.setAttribute('role', 'button');
      return;
    }
    if (directTid) {
      a.setAttribute('data-zt-topic', directTid);
      a.removeAttribute('href');
      a.classList.add('zt-internal-link');
      a.setAttribute('role', 'button');
      return;
    }

    const internal = parseInternalHref(href);
    if (internal) {
      a.setAttribute(internal.attr, internal.id);
      a.removeAttribute('href');
      a.classList.add('zt-internal-link');
      a.setAttribute('role', 'button');
    } else if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } else {
      a.removeAttribute('href');
    }
  });

  // 4. Upgrade http:// Zhitiao images to https:// and honor Tunnel media proxy / lazy loading
  doc.querySelectorAll('img').forEach((img) => {
    const rawSrc = (img.getAttribute('src') || img.getAttribute('data-src') || '').replace(/[\u0000-\u0020\u007f]/g, '').trim();
    const isSafeImg =
      /^https?:\/\//i.test(rawSrc) ||
      rawSrc.startsWith('/') ||
      /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(rawSrc);
    if (rawSrc && isSafeImg) {
      const upgraded = upgradeZhitiaoHttps(rawSrc);
      img.setAttribute('data-raw-src', upgraded);
      img.setAttribute('src', mediaSrc(upgraded));
    } else if (rawSrc) {
      img.removeAttribute('src');
      img.removeAttribute('data-src');
    }
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  });

  // 4b. Validate video/audio/source media attributes (src & poster) against safe protocols/proxy
  doc.querySelectorAll('video, audio, source').forEach((mediaEl) => {
    const rawMediaSrc = (mediaEl.getAttribute('src') || '').replace(/[\u0000-\u0020\u007f]/g, '').trim();
    if (rawMediaSrc) {
      if (/^https?:\/\//i.test(rawMediaSrc) || rawMediaSrc.startsWith('/')) {
        mediaEl.setAttribute('src', upgradeZhitiaoHttps(rawMediaSrc));
      } else {
        mediaEl.removeAttribute('src');
      }
    }
    const rawPoster = (mediaEl.getAttribute('poster') || '').replace(/[\u0000-\u0020\u007f]/g, '').trim();
    if (rawPoster) {
      if (/^https?:\/\//i.test(rawPoster) || rawPoster.startsWith('/')) {
        mediaEl.setAttribute('poster', mediaSrc(upgradeZhitiaoHttps(rawPoster)));
      } else {
        mediaEl.removeAttribute('poster');
      }
    }
  });

  let paraIdx = 0;
  doc.querySelectorAll('p, blockquote, h1, h2, h3, h4').forEach((el) => {
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.zt-note-badge').forEach((b) => b.remove());
    const txt = (clone.textContent || '').trim();
    if (!txt) return;
    el.setAttribute('data-tts-idx', String(paraIdx));
    paragraphs.push(txt);
    // Extract section headings (crimson banner pills, numbered sections, or 【exam titles】)
    const style = el.getAttribute('style') || '';
    const innerSpan = el.querySelector('span');
    const spanStyle = innerSpan?.getAttribute('style') || '';
    const isBanner =
      spanStyle.includes('background-color:rgb(195') ||
      spanStyle.includes('background-color: rgb(195') ||
      /^([一二三四五六七八九十]+、|【.+】|[①②③④⑤⑥⑦⑧⑨⑩]|Part\s*\d)/i.test(txt) ||
      /^H[1-4]$/.test(el.tagName) ||
      (style.includes('text-align:center') && txt.length >= 4 && txt.length <= 36);
    if (isBanner && txt.length <= 44 && toc.length < 18) {
      const anchor = `sec-${paraIdx}`;
      el.setAttribute('id', anchor);
      toc.push({ id: anchor, text: txt });
    }
    paraIdx++;
  });

  const noteList = noteOrder.map((id) => notes[id]).filter(Boolean);
  return { html: doc.body.innerHTML, toc, paragraphs, notes, noteList };
}

export const ReaderPane: React.FC<Props> = ({
  target,
  exposure,
  prefs,
  onUpdatePrefs,
  cachedFonts,
  fontProgress,
  onSelectFont,
  isBookmarked,
  isInBasket,
  onToggleBookmark,
  onToggleBasket,
  onAddExcerpt,
  onOpenPoster,
  onOpenImageExport,
  onPlayAudio,
  activeTtsPara,
  onOpenTarget,
  canGoBack,
  onGoBack,
  onJumpCollection,
  onJumpMonthly,
  onClose,
  onCloseRightPane,
  onCollapseSplit,
  onOpenSplit,
  isMobileModal,
  inviteQuota,
  onUnlockSingleTarget,
  onRefreshQuota,
  onOpenSwitchInvite,
}) => {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [lockedInfo, setLockedInfo] = useState<{ kind: ReaderTarget['kind']; id: string; meta: any; quota: any } | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [article, setArticle] = useState<ArticleDetail | null>(null);
  const [post, setPost] = useState<PostDetail | null>(null);
  const [topic, setTopic] = useState<TopicDetail | null>(null);
  const [topicTab, setTopicTab] = useState<'example' | 'analysis'>('analysis');

  const [showPrefs, setShowPrefs] = useState(false);
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);
  const [toast, setToast] = useState('');

  // Comments (read-only for posts)
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<any[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);

  // Lightbox for post/article images
  const [lightboxUrl, setLightboxUrl] = useState('');
  // Interactive model-essay annotation popup ("注" / 名师点评) + inline panel controls
  const [activeNote, setActiveNote] = useState<EssayNote | null>(null);
  const [inlineNotesOpen, setInlineNotesOpen] = useState(false);
  const [lastNoteIdx, setLastNoteIdx] = useState(-1);

  const showNotes = prefs.showNotes !== false;

  // Text selection floating toolbar
  const [selPopup, setSelPopup] = useState<{ text: string; x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast('');
    }, 2400);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr('');
    setLockedInfo(null);
    setArticle(null);
    setPost(null);
    setTopic(null);
    setCommentsOpen(false);
    setComments([]);
    setSelPopup(null);
    setActiveNote(null);
    setInlineNotesOpen(false);
    setLastNoteIdx(-1);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setShowToc(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;

    (async () => {
      try {
        if (target.kind === 'post') {
          const d = await api.post(target.id);
          if (alive) setPost(d);
        } else if (target.kind === 'topic') {
          const d = await api.topic(target.id);
          if (alive) setTopic(d);
        } else {
          const d = await api.article(target.id);
          if (alive) setArticle(d);
        }
      } catch (e: any) {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 402 && e.code === 'post_locked') {
          setLockedInfo({
            kind: target.kind,
            id: String(e.data?.id || target.id),
            meta: e.data?.meta || {},
            quota: e.data?.quota || inviteQuota || null,
          });
        } else {
          setErr(e?.message || '内容加载失败');
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [target.kind, target.id, reloadSeq]);

  const parsedArticle = useMemo(() => {
    if (!article) return { html: '', toc: [], paragraphs: [], notes: {} as Record<string, EssayNote>, noteList: [] as EssayNote[] };
    const structured = ensureStructuredArticleHtml(article.contentHtml || article.text || '');
    return sanitizeHtmlForRender(structured);
  }, [article, prefs.mediaProxy]);

  const parsedArticleTitle = useMemo(
    () =>
      article
        ? parseZhitiaoTitle(article.title, { coverPic: article.coverPic, wordCount: article.wordCount })
        : null,
    [article]
  );

  const parsedPost = useMemo(() => {
    if (!post) return { html: '', toc: [], paragraphs: [], notes: {} as Record<string, EssayNote>, noteList: [] as EssayNote[] };
    if (post.html && post.html.trim()) {
      const parsed = sanitizeHtmlForRender(ensureStructuredArticleHtml(post.html));
      if (parsed.html.trim()) return parsed;
    }
    const fallbackParas = (post.text || '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
    return { html: '', toc: [], paragraphs: fallbackParas, notes: {} as Record<string, EssayNote>, noteList: [] as EssayNote[] };
  }, [post, prefs.mediaProxy]);

  const parsedTopicAnalysis = useMemo(() => {
    if (!topic?.aiAnalysis) return { html: '', toc: [], paragraphs: [], notes: {} as Record<string, EssayNote>, noteList: [] as EssayNote[] };
    return sanitizeHtmlForRender(topic.aiAnalysis);
  }, [topic, prefs.mediaProxy]);

  const parsedTopicExample = useMemo(() => {
    if (!topic?.aiExample?.example) return { html: '', toc: [], paragraphs: [], notes: {} as Record<string, EssayNote>, noteList: [] as EssayNote[] };
    return sanitizeHtmlForRender(topic.aiExample.example);
  }, [topic, prefs.mediaProxy]);

  const allNotes = useMemo(
    () => ({ ...parsedArticle.notes, ...parsedTopicAnalysis.notes, ...parsedTopicExample.notes }),
    [parsedArticle.notes, parsedTopicAnalysis.notes, parsedTopicExample.notes]
  );

  const currentNoteList = useMemo(() => {
    if (article) return parsedArticle.noteList;
    if (topic) return topicTab === 'analysis' ? parsedTopicAnalysis.noteList : parsedTopicExample.noteList;
    return [] as EssayNote[];
  }, [article, topic, topicTab, parsedArticle.noteList, parsedTopicAnalysis.noteList, parsedTopicExample.noteList]);

  const activeNoteIdx = useMemo(() => {
    if (!activeNote) return lastNoteIdx;
    return currentNoteList.findIndex((n) => n.id === activeNote.id);
  }, [activeNote, currentNoteList, lastNoteIdx]);

  const scrollToNoteInBody = (noteId: string) => {
    const root = bodyRef.current;
    if (!root) return;
    const targetEl = root.querySelector(`[data-zt-note="${CSS.escape(noteId)}"]`) as HTMLElement | null;
    if (!targetEl) return;
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    targetEl.classList.remove('zt-note-flash');
    void targetEl.offsetWidth;
    targetEl.classList.add('zt-note-flash');
    setTimeout(() => targetEl.classList.remove('zt-note-flash'), 1200);
  };

  const jumpToNoteByIndex = (nextIdx: number, openModal = true) => {
    if (!currentNoteList.length) return;
    const wrapped = ((nextIdx % currentNoteList.length) + currentNoteList.length) % currentNoteList.length;
    const note = currentNoteList[wrapped];
    setLastNoteIdx(wrapped);
    if (!showNotes) onUpdatePrefs({ ...prefs, showNotes: true });
    scrollToNoteInBody(note.id);
    if (openModal) setActiveNote(note);
  };

  // Capture-phase image error fallback for dangerouslySetInnerHTML images over CF Tunnel
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    const onErr = (ev: Event) => {
      const targetEl = ev.target as HTMLImageElement | null;
      if (!targetEl || targetEl.tagName !== 'IMG') return;
      const orig = upgradeZhitiaoHttps(targetEl.getAttribute('data-raw-src') || targetEl.currentSrc || targetEl.src);
      if (targetEl.dataset.ztProxyTried !== '1' && orig && !orig.includes('/api/v1/media-proxy') && isZhitiaoMediaUrl(orig)) {
        targetEl.dataset.ztProxyTried = '1';
        targetEl.src = toMediaProxyUrl(orig);
      }
    };
    root.addEventListener('error', onErr, true);
    return () => root.removeEventListener('error', onErr, true);
  }, [parsedArticle.html, parsedTopicAnalysis.html, parsedTopicExample.html]);

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null;
    if (!el) return;

    const noteEl = el.closest('[data-zt-note]') as HTMLElement | null;
    if (noteEl && showNotes) {
      // Allow drag-selecting text inside an annotated passage without accidentally firing popup
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) return;
      const nid = noteEl.getAttribute('data-zt-note') || '';
      if (nid && allNotes[nid]) {
        e.stopPropagation();
        const foundIdx = currentNoteList.findIndex((n) => n.id === nid);
        if (foundIdx >= 0) setLastNoteIdx(foundIdx);
        setActiveNote(allNotes[nid]);
        return;
      }
    }

    const artEl = el.closest('[data-zt-article]') as HTMLElement | null;
    if (artEl) {
      const aid = (artEl.getAttribute('data-zt-article') || '').trim();
      if (aid) {
        e.preventDefault();
        e.stopPropagation();
        const refTitle =
          artEl.querySelector('.quote_title')?.textContent?.trim() ||
          artEl.textContent?.replace(/阅读全文\s*→?/, '').trim().slice(0, 40) ||
          '关联文章';
        onOpenTarget({ kind: 'article', id: aid, title: refTitle });
        return;
      }
    }

    const postEl = el.closest('[data-zt-post]') as HTMLElement | null;
    if (postEl) {
      const pid = (postEl.getAttribute('data-zt-post') || '').trim();
      if (pid) {
        e.preventDefault();
        e.stopPropagation();
        const refTitle =
          postEl.querySelector('.quote_title')?.textContent?.trim() ||
          postEl.textContent?.trim().slice(0, 40) ||
          '关联社区练笔';
        onOpenTarget({ kind: 'post', id: pid, title: refTitle });
        return;
      }
    }

    const topEl = el.closest('[data-zt-topic]') as HTMLElement | null;
    if (topEl) {
      const tid = (topEl.getAttribute('data-zt-topic') || '').trim();
      if (tid) {
        e.preventDefault();
        e.stopPropagation();
        onOpenTarget({ kind: 'topic', id: tid, title: '关联作文真题' });
        return;
      }
    }

    const colEl = el.closest('[data-zt-collection]') as HTMLElement | null;
    if (colEl) {
      const cid = (colEl.getAttribute('data-zt-collection') || '').trim();
      if (cid) {
        e.preventDefault();
        e.stopPropagation();
        if (onJumpCollection) onJumpCollection(cid);
        else flashToast('请在书架查看专题合集');
        return;
      }
    }

    const monEl = el.closest('[data-zt-monthly]') as HTMLElement | null;
    if (monEl) {
      const mid = (monEl.getAttribute('data-zt-monthly') || '').trim();
      if (mid) {
        e.preventDefault();
        e.stopPropagation();
        if (onJumpMonthly) onJumpMonthly(mid);
        else flashToast('请在书架查看月刊杂志');
        return;
      }
    }

    if (el.tagName === 'IMG' && !el.classList.contains('quote_img')) {
      const img = el as HTMLImageElement;
      const src = img.currentSrc || img.src;
      if (src) setLightboxUrl(src);
    }
  };

  // Highlight active TTS paragraph
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    root.querySelectorAll('.zt-tts-active').forEach((n) => n.classList.remove('zt-tts-active'));
    if (activeTtsPara >= 0) {
      const activeEl = root.querySelector(`[data-tts-idx="${activeTtsPara}"]`);
      if (activeEl) {
        activeEl.classList.add('zt-tts-active');
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activeTtsPara]);

  // Detect text selection for floating action pill
  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      setSelPopup(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 4 || text.length > 600) {
      setSelPopup(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    setSelPopup({
      text,
      x: Math.min(window.innerWidth - 150, Math.max(150, rect.left + rect.width / 2)),
      y: Math.max(64, rect.top - 12),
    });
  };

  const displayTitle =
    (parsedArticleTitle ? parsedArticleTitle.inlineText : '') ||
    post?.conception ||
    (post ? `${post.author} · 练笔` : topic ? `作文题 · ${topic.tags || topic.id}` : parseZhitiaoTitle(target.title).inlineText || '加载中...');
  const displaySubtitle = article?.subtitle || post?.circle?.name || (topic ? topic.grades : target.subtitle);
  const displayAuthor = article?.author || post?.author || '纸条君';
  const displayCover = article?.coverPic || post?.images?.[0]?.picPath || target.coverPic || '';

  const currentExportEntry = (): ExportEntry | null => {
    if (article) return { kind: 'article', data: article };
    if (post) return { kind: 'post', data: post };
    if (topic) return { kind: 'topic', data: topic };
    return null;
  };

  const handleDownload = async (mode: 'md' | 'txt' | 'html' | 'html_embed' | 'pdf' | 'pdf_file' | 'mp3') => {
    const entry = currentExportEntry();
    if (!entry) return;
    setShowDownloadMenu(false);
    setExportBusy(true);
    try {
      if (mode === 'md') {
        triggerDownload(buildClientMarkdown([entry]), saveFilename(displayTitle, 'md'), 'text/markdown;charset=utf-8');
        flashToast('已导出 Markdown');
      } else if (mode === 'txt') {
        triggerDownload(buildClientTxt([entry]), saveFilename(displayTitle, 'txt'), 'text/plain;charset=utf-8');
        flashToast('已导出纯文本 TXT');
      } else if (mode === 'html' || mode === 'html_embed') {
        if (mode === 'html_embed') flashToast('正在内嵌配图生成离线网页...');
        const html = await buildClientStandaloneHtml([entry], { title: displayTitle, embedImages: mode === 'html_embed' });
        triggerDownload(html, saveFilename(displayTitle, 'html'), 'text/html;charset=utf-8');
        flashToast('已导出 1:1 离线 HTML');
      } else if (mode === 'pdf_file') {
        flashToast('正在本地极速生成真实排版 PDF...');
        const t0 = performance.now();
        const blob = await renderEntriesToClientPdfBlob([entry], {
          title: displayTitle,
          includeImages: true,
          fontId: prefs.fontFamily,
        });
        triggerDownload(blob, saveFilename(displayTitle, 'pdf'), 'application/pdf');
        const sec = ((performance.now() - t0) / 1000).toFixed(2);
        flashToast(`PDF 本地生成完成 (${sec}s)`);
      } else if (mode === 'mp3') {
        if (!article) {
          flashToast('仅文章类内容支持下载官方听书原声 MP3');
          return;
        }
        flashToast('正在检测官方听书原声...');
        const info = await api.articleAudio(article.id);
        if (!info?.available || !info.url) {
          flashToast('本文暂无官方原声 MP3（仅真人精读文章附带独立音频）');
          return;
        }
        let lastToastAt = 0;
        const { blob } = await fetchClientAudioBytes(info.url, {
          onProgress: (loaded, total) => {
            const now = Date.now();
            if (now - lastToastAt < 350) return;
            lastToastAt = now;
            const mb = (loaded / 1048576).toFixed(1);
            const totStr = total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB';
            flashToast(`正在本地下载听书 MP3 (${mb}${totStr})...`);
          },
        });
        triggerDownload(blob, saveFilename(displayTitle, 'mp3'), 'audio/mpeg');
        flashToast(`听书 MP3 下载完成 (${(blob.size / 1048576).toFixed(1)} MB)`);
      } else if (mode === 'pdf') {
        await exportPrintPdf([entry], displayTitle);
      }
    } catch {
      flashToast(mode === 'mp3' ? '听书音频下载失败，请稍后重试' : '导出失败，请重试');
    } finally {
      setExportBusy(false);
    }
  };

  const handleListen = async () => {
    if (audioLoading) return;
    setAudioLoading(true);
    const enrichedTarget: ReaderTarget = {
      ...target,
      title: displayTitle,
      subtitle: displaySubtitle,
      coverPic: displayCover,
    };
    try {
      if (article) {
        const res = await api.articleAudio(article.id);
        if (res.available && res.url) {
          onPlayAudio({
            target: enrichedTarget,
            title: displayTitle,
            mode: 'mp3',
            mp3Url: res.url,
            duration: res.duration,
          });
          flashToast('已加载官方原声听书');
          return;
        }
        const paras = parsedArticle.paragraphs.length ? parsedArticle.paragraphs : article.text.split(/\n+/).filter(Boolean);
        onPlayAudio({ target: enrichedTarget, title: displayTitle, mode: 'tts', paragraphs: paras });
        flashToast('已启动浏览器语音朗读');
      } else if (post) {
        const paras = parsedPost.paragraphs.length ? parsedPost.paragraphs : (post.text || '').split(/\n+/).filter(Boolean);
        onPlayAudio({ target: enrichedTarget, title: displayTitle, mode: 'tts', paragraphs: paras });
      } else if (topic) {
        const paras = [topic.topic, ...(parsedTopicAnalysis.paragraphs || [])].filter(Boolean);
        onPlayAudio({ target: enrichedTarget, title: displayTitle, mode: 'tts', paragraphs: paras });
      }
    } catch {
      const fallback = (article?.text || post?.text || topic?.topic || '').split(/\n+/).filter(Boolean);
      if (fallback.length) onPlayAudio({ target: enrichedTarget, title: displayTitle, mode: 'tts', paragraphs: fallback });
    } finally {
      setAudioLoading(false);
    }
  };

  const loadPostComments = async () => {
    if (!post) return;
    setCommentsOpen((v) => !v);
    if (comments.length || commentsLoading) return;
    setCommentsLoading(true);
    try {
      const res = await api.postComments(post.id, 1);
      setComments(res?.list || []);
    } catch {
      setComments([]);
    } finally {
      setCommentsLoading(false);
    }
  };

  // Close dropdowns on Escape key & navigate notes with ArrowLeft / ArrowRight
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowDownloadMenu(false);
        setShowPrefs(false);
        setActiveNote(null);
      } else if (activeNote && currentNoteList.length > 1) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          jumpToNoteByIndex((activeNoteIdx < 0 ? 0 : activeNoteIdx) - 1, true);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          jumpToNoteByIndex((activeNoteIdx < 0 ? -1 : activeNoteIdx) + 1, true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeNote, activeNoteIdx, currentNoteList]);

  const themeClass =
    prefs.theme === 'dark'
      ? 'zt-reader-dark bg-[#161618] text-[#E5E3DC]'
      : prefs.theme === 'parchment'
      ? 'zt-reader-parchment bg-[#F4ECD8] text-[#2E261B]'
      : 'bg-white text-[#1F1E1B]';

  const tocList = article ? parsedArticle.toc : topic ? parsedTopicAnalysis.toc : [];

  const scrollToTocAnchor = (anchorId: string, closeSheet = false) => {
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(anchorId) : anchorId;
    const el = scrollRef.current?.querySelector(`#${escaped}`) || document.getElementById(anchorId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (closeSheet) setShowToc(false);
  };

  return (
    <div
      onClick={() => {
        if (showDownloadMenu) setShowDownloadMenu(false);
        if (showPrefs) setShowPrefs(false);
      }}
      className={`flex flex-col ${isMobileModal ? 'fixed inset-0 z-50 h-[100dvh] w-full zt-reader-modal-enter' : 'relative h-full'} ${themeClass}`}
    >
      {/* Top Reader Toolbar */}
      <div
        className={`no-print sticky top-0 z-20 flex items-center justify-between px-4 py-2.5 border-b ${
          prefs.theme === 'dark' ? 'bg-[#161618]/95 border-white/10' : prefs.theme === 'parchment' ? 'bg-[#F4ECD8]/95 border-[#E2D6BA]' : 'bg-white/95 border-[#EBE8E0]'
        } backdrop-blur-sm`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {canGoBack && onGoBack && (
            <button
              onClick={onGoBack}
              className="px-2.5 py-1 rounded-full bg-black/5 hover:bg-black/10 text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              title="返回上一篇文章"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>返回上篇</span>
            </button>
          )}
          {onClose && !(canGoBack && onGoBack && isMobileModal) && (
            <button onClick={onClose} className="p-1.5 rounded-full hover:bg-black/5 cursor-pointer shrink-0" title="关闭阅读器">
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <span className="text-xs font-medium truncate opacity-75 max-w-[160px] sm:max-w-[260px]">{displayTitle}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {currentNoteList.length > 0 && (
            <button
              onClick={() => onUpdatePrefs({ ...prefs, showNotes: !showNotes })}
              className={`px-2 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1 cursor-pointer transition whitespace-nowrap shrink-0 ${
                showNotes ? 'bg-[#FCEAEA] text-[#C3241E]' : 'bg-black/5 opacity-70 hover:opacity-100'
              }`}
              title={showNotes ? '隐藏文中批注' : '显示文中批注'}
            >
              <span className={`inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-bold ${showNotes ? 'bg-[#C3241E] text-white' : 'bg-black/20 text-current'}`}>
                注
              </span>
              <span className="hidden sm:inline">{showNotes ? `${currentNoteList.length}处` : '已隐'}</span>
            </button>
          )}

          {tocList.length > 0 && (
            <button
              type="button"
              data-tour="reader-toc-btn"
              onClick={(e) => {
                e.stopPropagation();
                setShowPrefs(false);
                setShowDownloadMenu(false);
                setShowToc((v) => !v);
              }}
              className={`p-2 rounded-xl text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition ${
                showToc ? 'bg-[#FCEAEA] text-[#C3241E]' : 'hover:bg-black/5'
              }`}
              title="文章大纲"
              aria-label="文章大纲"
              aria-expanded={showToc}
            >
              <List className="w-4 h-4 shrink-0" />
              <span className="hidden xl:inline">大纲</span>
            </button>
          )}

          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowDownloadMenu(false);
              if (typeof window !== 'undefined' && window.innerWidth < 1024) setShowToc(false);
              setShowPrefs((v) => !v);
            }}
            className="p-2 rounded-xl hover:bg-black/5 cursor-pointer shrink-0"
            title="排版与主题"
          >
            <Type className="w-4 h-4" />
          </button>

          {exposure.single_download && (
            <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
              <button
                data-tour="reader-download-btn"
                onClick={() => {
                  setShowPrefs(false);
                  if (typeof window !== 'undefined' && window.innerWidth < 1024) setShowToc(false);
                  setShowDownloadMenu((v) => !v);
                }}
                disabled={exportBusy || loading}
                className="px-2.5 py-1.5 rounded-xl bg-[#FCEAEA] text-[#C3241E] hover:bg-[#F9D6D5] text-xs font-medium flex items-center gap-1 cursor-pointer transition whitespace-nowrap"
              >
                {exportBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
                <span>下载</span>
              </button>
              {showDownloadMenu && (
                <div data-tour="reader-download-menu" className="absolute right-0 mt-2 w-56 bg-white text-[#1F1E1B] rounded-2xl shadow-xl border border-[#EBE8E0] py-1.5 z-30">
                  {onOpenImageExport && (
                    <button
                      onClick={() => {
                        const entry = currentExportEntry();
                        setShowDownloadMenu(false);
                        if (entry) onOpenImageExport(entry);
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#FCEAEA]/60 flex items-center justify-between gap-2 cursor-pointer font-medium text-[#C3241E]"
                    >
                      <span className="flex items-center gap-2">
                        <ImageIcon className="w-3.5 h-3.5 text-[#C3241E]" /> 导出为图片
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FCEAEA] text-[#C3241E]">预览</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDownload('pdf_file')}
                    className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#FCEAEA]/50 flex items-center justify-between gap-2 cursor-pointer font-medium text-[#8D1B17]"
                  >
                    <span className="flex items-center gap-2">
                      <FileText className="w-3.5 h-3.5 text-[#C3241E]" /> 仅下载 PDF (.pdf)
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FCEAEA] text-[#C3241E]">本地秒出</span>
                  </button>
                  {target.kind === 'article' && exposure.audio_tts && (
                    <button
                      type="button"
                      onClick={() => handleDownload('mp3')}
                      className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#FAF5E8] flex items-center justify-between gap-2 cursor-pointer font-medium text-[#8A6118]"
                    >
                      <span className="flex items-center gap-2">
                        <Headphones className="w-3.5 h-3.5 text-[#B87D14]" /> 下载听书音频 (.mp3)
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FAF5E8] text-[#9A6E1C]">官方原声</span>
                    </button>
                  )}
                  <button onClick={() => handleDownload('md')} className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#F7F6F2] flex items-center gap-2 cursor-pointer">
                    <FileText className="w-3.5 h-3.5 text-[#1D7FA8]" /> Markdown (.md)
                  </button>
                  <button onClick={() => handleDownload('txt')} className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#F7F6F2] flex items-center gap-2 cursor-pointer">
                    <FileText className="w-3.5 h-3.5 text-[#76736B]" /> 纯文本 (.txt)
                  </button>
                  <button onClick={() => handleDownload('html')} className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#F7F6F2] flex items-center gap-2 cursor-pointer">
                    <FileCode className="w-3.5 h-3.5 text-[#C3241E]" /> 1:1 原排版 HTML
                  </button>
                  <button onClick={() => handleDownload('html_embed')} className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#F7F6F2] flex items-center gap-2 cursor-pointer">
                    <ImageIcon className="w-3.5 h-3.5 text-emerald-600" /> 离线内嵌配图 HTML
                  </button>
                  <button onClick={() => handleDownload('pdf')} className="w-full px-3.5 py-2 text-left text-xs hover:bg-[#F7F6F2] flex items-center gap-2 cursor-pointer">
                    <Printer className="w-3.5 h-3.5 text-[#8A6118]" /> 打印排版视图
                  </button>
                </div>
              )}
            </div>
          )}

          {!isMobileModal && onCollapseSplit && (
            <button
              onClick={onCollapseSplit}
              className="hidden md:flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-black/[0.04] hover:bg-[#FCEAEA] hover:text-[#C3241E] text-xs font-medium cursor-pointer transition whitespace-nowrap shrink-0"
              title="收起横屏分栏"
            >
              <PanelRightClose className="w-4 h-4 shrink-0 text-[#C3241E]" />
              <span className="hidden lg:inline">收起分栏</span>
            </button>
          )}

          {!isMobileModal && onCloseRightPane && (
            <button
              onClick={onCloseRightPane}
              className="hidden md:flex p-1.5 rounded-xl hover:bg-black/5 hover:text-[#C3241E] cursor-pointer transition shrink-0"
              title="关闭右边栏（点击任意新帖自动重新展开）"
              aria-label="关闭右边栏"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          {!isMobileModal && !onCollapseSplit && onOpenSplit && (
            <button
              onClick={onOpenSplit}
              className="hidden md:flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-black/[0.04] hover:bg-[#FCEAEA] hover:text-[#C3241E] text-xs font-medium cursor-pointer transition whitespace-nowrap shrink-0"
              title="开启横屏分栏"
            >
              <PanelRightOpen className="w-4 h-4 shrink-0 text-[#C3241E]" />
              <span className="hidden lg:inline">开启分栏</span>
            </button>
          )}
        </div>
      </div>

      {/* Typography & Theme Settings Popover */}
      {showPrefs && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="no-print absolute right-4 top-13 z-30 w-72 bg-white text-[#1F1E1B] rounded-2xl shadow-xl border border-[#EBE8E0] p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#76736B]">字号 ({prefs.fontSize}px)</span>
            <div className="flex items-center gap-2">
              <button onClick={() => onUpdatePrefs({ ...prefs, fontSize: Math.max(14, prefs.fontSize - 1) })} className="px-2.5 py-1 rounded-lg bg-[#F2F0EA] cursor-pointer">A-</button>
              <button onClick={() => onUpdatePrefs({ ...prefs, fontSize: Math.min(23, prefs.fontSize + 1) })} className="px-2.5 py-1 rounded-lg bg-[#F2F0EA] cursor-pointer">A+</button>
            </div>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#76736B]">行距 ({prefs.lineHeight.toFixed(1)})</span>
            <div className="flex items-center gap-1.5">
              {[1.6, 1.9, 2.2].map((lh) => (
                <button
                  key={lh}
                  onClick={() => onUpdatePrefs({ ...prefs, lineHeight: lh })}
                  className={`px-2 py-1 rounded-lg cursor-pointer ${prefs.lineHeight === lh ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA]'}`}
                >
                  {lh === 1.6 ? '紧凑' : lh === 1.9 ? '舒适' : '宽松'}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1">
            {([
              ['light', '原版暖白', 'bg-white border-[#DDD] text-[#222]'],
              ['parchment', '护眼羊皮', 'bg-[#F4ECD8] border-[#DFCFA8] text-[#2E261B]'],
              ['dark', '深色夜间', 'bg-[#161618] border-[#333] text-white'],
            ] as Array<[PaperTheme, string, string]>).map(([th, label, cls]) => (
              <button
                key={th}
                onClick={() => onUpdatePrefs({ ...prefs, theme: th })}
                className={`py-2 rounded-xl text-xs border cursor-pointer ${cls} ${prefs.theme === th ? 'ring-2 ring-[#C3241E]' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="pt-2 border-t border-[#F0EDE6] space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[#76736B]">
              <span>阅读字体</span>
              <span className="text-[10px] opacity-75">本地缓存</span>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-0.5">
              {CLOUD_FONTS.map((f) => {
                const active = (prefs.fontFamily || 'system') === f.id;
                const isReady = f.id === 'system' || Boolean(cachedFonts?.[f.id]);
                const isDl = fontProgress?.fontId === f.id;
                const busyOther = Boolean(fontProgress && !isDl);
                return (
                  <button
                    key={f.id}
                    disabled={busyOther}
                    onClick={() => {
                      if (onSelectFont) onSelectFont(f.id);
                      else onUpdatePrefs({ ...prefs, fontFamily: f.id as CloudFontId });
                    }}
                    className={`px-2 py-1 rounded-lg text-[11px] cursor-pointer transition flex items-center gap-1 disabled:opacity-45 ${
                      active
                        ? 'bg-[#C3241E] text-white font-medium'
                        : isDl
                        ? 'bg-[#FCEAEA] text-[#C3241E] font-medium'
                        : 'bg-[#F2F0EA] text-[#4E4C46] hover:bg-[#E7E3D9]'
                    }`}
                    title={isReady ? '已就绪，点击应用' : '点击完整下载至本机后自动应用'}
                  >
                    {isDl ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        <span>{f.name} {fontProgress.percent}%</span>
                      </>
                    ) : (
                      <>
                        <span className="opacity-75 text-[10px]">{isReady ? '✓' : '⬇'}</span>
                        <span>{f.name}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
            {fontProgress && (
              <div className="pt-1 space-y-1">
                <div className="flex items-center justify-between text-[10px] text-[#C3241E]">
                  <span>正在下载字库 {fontProgress.done}/{fontProgress.total}</span>
                  <span className="font-mono">{fontProgress.percent}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#F2F0EA] overflow-hidden">
                  <div
                    className="h-full bg-[#C3241E] transition-all duration-150"
                    style={{ width: `${fontProgress.percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="no-print absolute top-14 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-full bg-[#1F1E1B]/90 text-white text-xs shadow-lg">
          {toast}
        </div>
      )}

      {/* Selection Floating Popover */}
      {selPopup && (
        <div
          className="no-print fixed z-50 -translate-x-1/2 -translate-y-full bg-[#1F1E1B] text-white rounded-full shadow-xl px-2 py-1 flex items-center gap-1 text-xs"
          style={{ left: selPopup.x, top: selPopup.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            onClick={() => {
              navigator.clipboard?.writeText(selPopup.text);
              setSelPopup(null);
              flashToast('已复制选中金句');
            }}
            className="px-2.5 py-1 rounded-full hover:bg-white/15 flex items-center gap-1 cursor-pointer"
          >
            <Copy className="w-3 h-3" /> 复制
          </button>
          <button
            onClick={() => {
              onOpenPoster(selPopup.text, displayTitle, displayAuthor);
              setSelPopup(null);
            }}
            className="px-2.5 py-1 rounded-full hover:bg-white/15 flex items-center gap-1 text-[#F2D59B] cursor-pointer"
          >
            <Sparkles className="w-3 h-3" /> 制海报
          </button>
          <button
            onClick={() => {
              onAddExcerpt(selPopup.text, displayTitle, displayAuthor);
              setSelPopup(null);
              flashToast('已收入本地摘抄本');
            }}
            className="px-2.5 py-1 rounded-full hover:bg-white/15 flex items-center gap-1 cursor-pointer"
          >
            <BookmarkPlus className="w-3 h-3" /> 摘抄
          </button>
        </div>
      )}

      {/* Scrollable Body + Optional Desktop Inline TOC */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div
          ref={scrollRef}
          onMouseUp={handleMouseUp}
          className="flex-1 overflow-y-auto px-5 sm:px-8 py-6 pb-36"
        >
          {loading ? (
            <div key={`skel-${target.kind}-${target.id}`} className="max-w-[740px] mx-auto py-8 space-y-6 zt-post-header-enter">
              <div className="space-y-3 flex flex-col items-center">
                <div className="h-5 w-24 rounded-full zt-post-skeleton-bar" />
                <div className="h-7 w-4/5 rounded-xl zt-post-skeleton-bar" />
                <div className="h-4 w-44 rounded-lg zt-post-skeleton-bar" />
              </div>
              <div className="h-px bg-current/10" />
              <div className="space-y-3.5 pt-2">
                <div className="h-4 w-full rounded-lg zt-post-skeleton-bar" />
                <div className="h-4 w-11/12 rounded-lg zt-post-skeleton-bar" />
                <div className="h-4 w-4/5 rounded-lg zt-post-skeleton-bar" />
                <div className="h-4 w-full rounded-lg zt-post-skeleton-bar mt-5" />
                <div className="h-4 w-10/12 rounded-lg zt-post-skeleton-bar" />
                <div className="h-4 w-3/4 rounded-lg zt-post-skeleton-bar" />
              </div>
              <div className="pt-2 flex items-center justify-center gap-2 text-xs opacity-55">
                <Loader2 className="w-4 h-4 animate-spin text-[#C3241E]" />
                <span>正在展卷加载正文...</span>
              </div>
            </div>
          ) : lockedInfo ? (
            (() => {
              const liveQ = inviteQuota?.metered ? inviteQuota : lockedInfo.quota;
              const remaining = Math.max(0, Number(liveQ?.remaining ?? 0));
              const total = Math.max(0, Number(liveQ?.total ?? 0));
              const metaTitle =
                lockedInfo.meta?.title ||
                lockedInfo.meta?.conception ||
                (lockedInfo.meta?.tags ? `作文题 · ${lockedInfo.meta.tags}` : '') ||
                target.title ||
                '待解锁内容';
              const metaSub = lockedInfo.meta?.subtitle || lockedInfo.meta?.topic || target.subtitle || '';
              return (
                <div className="max-w-md mx-auto py-12 px-4 zt-post-header-enter">
                  <div className="rounded-3xl bg-[#FAF9F6] text-[#1F1E1B] border border-[#EBE8E0] p-6 shadow-sm space-y-4">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl bg-[#FCEAEA] text-[#C3241E] flex items-center justify-center shrink-0">
                        <Lock className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-serif-zt font-bold text-base leading-tight">需购买访问权后浏览</p>
                        <p className="text-[11px] text-[#76736B] mt-0.5">购买后永久解锁，可随时无限次回看与导出</p>
                      </div>
                    </div>

                    <div className="rounded-2xl bg-white border border-[#EBE8E0] p-4 space-y-1.5">
                      <p className="font-serif-zt font-bold text-sm text-[#1F1E1B] leading-snug">{metaTitle}</p>
                      {metaSub && <p className="text-xs text-[#6E6B64] line-clamp-3 leading-relaxed">{metaSub}</p>}
                      <div className="flex items-center gap-2 text-[11px] text-[#8C887E] pt-1 flex-wrap">
                        {lockedInfo.meta?.author && <span>作者：{lockedInfo.meta.author}</span>}
                        {Number(lockedInfo.meta?.wordCount || 0) > 0 && <span>· 约 {lockedInfo.meta.wordCount} 字</span>}
                      </div>
                    </div>

                    <div className="rounded-2xl bg-[#FBF8F1] border border-[#EFE5CE] p-3.5 flex items-center justify-between gap-2">
                      <span className="text-xs text-[#6E6759] font-medium">当前邀请码剩余额度</span>
                      <span className="font-mono font-bold text-base text-[#C3241E]">
                        {remaining}
                        <span className="text-xs font-normal text-[#8C887E]"> / {total} 篇</span>
                      </span>
                    </div>

                    {err && <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-2 rounded-xl">{err}</p>}

                    {remaining > 0 ? (
                      <button
                        type="button"
                        disabled={unlockBusy}
                        onClick={async () => {
                          if (!onUnlockSingleTarget || unlockBusy) return;
                          setUnlockBusy(true);
                          setErr('');
                          try {
                            const ok = await onUnlockSingleTarget({ ...target, id: lockedInfo.id, title: metaTitle });
                            if (ok) {
                              setLockedInfo(null);
                              setReloadSeq((n) => n + 1);
                            }
                          } catch (e: any) {
                            setErr(e?.message || '购买访问权失败');
                          } finally {
                            setUnlockBusy(false);
                          }
                        }}
                        className="w-full py-3 rounded-2xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
                      >
                        {unlockBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                        <span>{unlockBusy ? '正在解锁...' : `确认购买并阅读（消耗 1 额 · 购后剩 ${remaining - 1} 额）`}</span>
                      </button>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        {onRefreshQuota && (
                          <button
                            type="button"
                            onClick={async () => {
                              await onRefreshQuota();
                              setReloadSeq((n) => n + 1);
                            }}
                            className="py-2.5 px-3 rounded-xl bg-white border border-[#E5E1D6] hover:border-[#C3241E] text-xs font-medium text-[#1F1E1B] flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" /> 刷新额度
                          </button>
                        )}
                        {onOpenSwitchInvite && (
                          <button
                            type="button"
                            onClick={onOpenSwitchInvite}
                            className="py-2.5 px-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" /> 导入 / 管理邀请码
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()
          ) : err ? (
            <div className="max-w-md mx-auto py-20 text-center space-y-2 zt-post-header-enter">
              <p className="text-sm text-[#C3241E] font-medium">{err}</p>
              <p className="text-xs opacity-60">若后台开启了「纯离线归档模式」，仅可阅读已归档到本地 SQLite 的内容。</p>
            </div>
          ) : (
            <div key={`${target.kind}:${target.id}`} className="max-w-[740px] mx-auto" ref={bodyRef} onClick={handleBodyClick}>
              {/* ARTICLE VIEW */}
              {article && (
                <>
                  {parsedArticleTitle?.isQuote ? (
                    <header
                      className={`zt-post-header-enter relative rounded-3xl p-6 sm:p-8 mb-7 border overflow-hidden ${
                        prefs.theme === 'dark'
                          ? 'bg-white/[0.04] border-white/10'
                          : prefs.theme === 'parchment'
                          ? 'bg-[#EFE4CA]/75 border-[#DFCFAF]'
                          : 'bg-gradient-to-br from-[#FAF7F0] via-[#FCFBF7] to-[#F4EDE0] border-[#EAE0CE]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="pointer-events-none select-none font-serif-zt text-7xl leading-none text-[#C3241E]/15 absolute top-2 left-4"
                      >
                        “
                      </span>
                      <div className="relative z-10">
                        <div className="flex items-center justify-between gap-2 flex-wrap mb-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#C3241E] text-white whitespace-nowrap">
                              名言金句
                            </span>
                            {article.categories?.primary?.map((c) => (
                              <span key={c} className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FCEAEA] text-[#C3241E] whitespace-nowrap">
                                {c}
                              </span>
                            ))}
                            {article.categories?.secondary?.slice(0, 3).map((c) => (
                              <span key={c} className="px-2 py-0.5 rounded-full text-[11px] bg-black/5 opacity-75 whitespace-nowrap">
                                {c}
                              </span>
                            ))}
                          </div>
                          {article.archivedAt ? (
                            <span className="text-emerald-600 text-[11px] font-medium whitespace-nowrap">● 已本地归档</span>
                          ) : null}
                        </div>

                        <h1 className="font-serif-zt text-xl sm:text-2xl font-bold leading-relaxed tracking-wide space-y-1.5 py-1">
                          {parsedArticleTitle.lines.map((line, i) => (
                            <span key={i} className="block">
                              {line}
                            </span>
                          ))}
                        </h1>

                        {article.subtitle && (
                          <p className="mt-3 text-sm opacity-70 leading-relaxed whitespace-pre-line">
                            {formatQuoteMultiline(article.subtitle)}
                          </p>
                        )}

                        <div className="mt-5 pt-3.5 border-t border-current/10 flex items-center justify-between gap-3 flex-wrap">
                          <span className="font-serif-zt text-sm opacity-75">
                            —— {article.author || '纸条金句'}
                          </span>
                          <div className="no-print flex items-center gap-1.5 flex-wrap">
                            <button
                              onClick={() => {
                                navigator.clipboard?.writeText(parsedArticleTitle.multilineText);
                                flashToast('已复制排版金句');
                              }}
                              className="px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/10 text-[11px] font-medium flex items-center gap-1 cursor-pointer transition"
                            >
                              <Copy className="w-3 h-3" /> 复制金句
                            </button>
                            <button
                              onClick={() =>
                                onOpenPoster(parsedArticleTitle.multilineText, displayTitle, displayAuthor)
                              }
                              className="px-2.5 py-1 rounded-full bg-[#FCEAEA] text-[#C3241E] hover:bg-[#F7D4D3] text-[11px] font-medium flex items-center gap-1 cursor-pointer transition"
                            >
                              <Sparkles className="w-3 h-3" /> 制海报
                            </button>
                            <button
                              onClick={() => {
                                onAddExcerpt(parsedArticleTitle.multilineText, displayTitle, displayAuthor);
                                flashToast('已收入本地摘抄本');
                              }}
                              className="px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/10 text-[11px] font-medium flex items-center gap-1 cursor-pointer transition"
                            >
                              <BookmarkPlus className="w-3 h-3" /> 摘抄
                            </button>
                          </div>
                        </div>
                      </div>
                    </header>
                  ) : (
                    <header className="zt-post-header-enter text-center pb-5 mb-6 border-b border-current/10">
                      <div className="flex items-center justify-center gap-2 flex-wrap mb-3">
                        {article.categories?.primary?.map((c) => (
                          <span key={c} className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#FCEAEA] text-[#C3241E] whitespace-nowrap">
                            {c}
                          </span>
                        ))}
                        {article.categories?.secondary?.slice(0, 3).map((c) => (
                          <span key={c} className="px-2 py-0.5 rounded-full text-[11px] bg-black/5 opacity-75 whitespace-nowrap">
                            {c}
                          </span>
                        ))}
                      </div>
                      <h1 className="font-serif-zt text-xl sm:text-2xl font-bold leading-snug">
                        {parsedArticleTitle?.inlineText || article.title}
                      </h1>
                      {article.subtitle && (
                        <p className="mt-2.5 text-sm opacity-65 leading-relaxed whitespace-pre-line">
                          {parseZhitiaoTitle(article.subtitle).inlineText}
                        </p>
                      )}
                      <div className="mt-3 flex items-center justify-center flex-wrap gap-x-3 gap-y-1 text-xs opacity-60">
                        <span className="whitespace-nowrap shrink-0">{article.author || '纸条君'}</span>
                        {article.wordCount ? <span className="whitespace-nowrap shrink-0">约 {article.wordCount} 字</span> : null}
                        {article.archivedAt ? (
                          <span className="text-emerald-600 opacity-100 font-medium whitespace-nowrap shrink-0">● 已本地归档</span>
                        ) : null}
                      </div>
                      {parsedArticle.noteList.length > 0 && (
                        <div className="no-print zt-note-controls mt-4 p-2.5 rounded-2xl bg-[#FAF6F0] text-[#3A352E] border border-[#EFE3D2] flex flex-wrap items-center justify-between gap-2 text-left">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-[#C3241E] text-white text-[11px] font-bold shrink-0">
                              注
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#9C1E19] truncate">
                                名师旁批 · 共 {parsedArticle.noteList.length} 处
                              </p>
                              <p className="text-[10px] text-[#7A7165]">网页端可交互浏览，下载导出与打印自动过滤</p>
                            </div>
                          </div>

                          <div className="flex items-center flex-wrap gap-1.5">
                            <button
                              onClick={() => onUpdatePrefs({ ...prefs, showNotes: !showNotes })}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer transition whitespace-nowrap ${
                                showNotes
                                  ? 'bg-white border border-[#E5D9C7] text-[#3A352E] hover:border-[#C3241E]'
                                  : 'bg-[#C3241E] text-white'
                              }`}
                            >
                              {showNotes ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                              {showNotes ? '隐藏批注' : '显示批注'}
                            </button>

                            <div className="inline-flex items-center rounded-full bg-white border border-[#E5D9C7] overflow-hidden text-[11px]">
                              <button
                                onClick={() => jumpToNoteByIndex((activeNoteIdx <= 0 ? parsedArticle.noteList.length : activeNoteIdx) - 1, true)}
                                className="px-2 py-1 hover:bg-[#FCEAEA] hover:text-[#C3241E] flex items-center cursor-pointer"
                                title="上一处旁批"
                              >
                                <ChevronLeft className="w-3.5 h-3.5" />
                              </button>
                              <span className="px-1.5 text-[10px] font-medium text-[#76736B] tabular-nums">
                                {activeNoteIdx >= 0 ? `${activeNoteIdx + 1}/${parsedArticle.noteList.length}` : `0/${parsedArticle.noteList.length}`}
                              </span>
                              <button
                                onClick={() => jumpToNoteByIndex(activeNoteIdx + 1, true)}
                                className="px-2 py-1 hover:bg-[#FCEAEA] hover:text-[#C3241E] flex items-center cursor-pointer"
                                title="下一处旁批"
                              >
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <button
                              onClick={() => setInlineNotesOpen((v) => !v)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer transition whitespace-nowrap ${
                                inlineNotesOpen
                                  ? 'bg-[#1F1E1B] text-white'
                                  : 'bg-[#FCEAEA] text-[#C3241E] hover:bg-[#F8D6D5]'
                              }`}
                            >
                              <BookOpen className="w-3 h-3" />
                              {inlineNotesOpen ? '收起旁批列表' : '展开全部旁批'}
                            </button>
                          </div>
                        </div>
                      )}
                    </header>
                  )}

                  {parsedArticle.noteList.length > 0 && inlineNotesOpen && (
                    <section className="no-print zt-inline-note-card mb-6 p-4 rounded-2xl bg-[#FAF8F3] text-[#1F1E1B] border border-[#EAE2D3] space-y-2.5">
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#EFE8DB]">
                        <span className="text-xs font-bold text-[#9C1E19]">全文名师旁批对照（{parsedArticle.noteList.length} 处）</span>
                        <button
                          onClick={() => setInlineNotesOpen(false)}
                          className="text-[11px] text-[#76736B] hover:text-[#C3241E] cursor-pointer"
                        >
                          收起
                        </button>
                      </div>
                      <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                        {parsedArticle.noteList.map((note, idx) => (
                          <div
                            key={note.id}
                            className="p-3 rounded-xl bg-white border border-[#EEE8DC] hover:border-[#C3241E]/40 transition space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[10px] font-bold text-white shrink-0 ${
                                    note.color === '2' ? 'bg-[#1D7FA8]' : note.color === '3' ? 'bg-[#B87D14]' : 'bg-[#C3241E]'
                                  }`}
                                >
                                  注 {idx + 1}
                                </span>
                                <span className="text-xs font-bold truncate">{note.title}</span>
                              </div>
                              <button
                                onClick={() => jumpToNoteByIndex(idx, false)}
                                className="text-[11px] text-[#C3241E] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                              >
                                定位原文 →
                              </button>
                            </div>
                            {note.quote && (
                              <div className="bg-[#FAF8F3] px-2.5 py-1.5 rounded-lg border-l-2 border-[#C3241E]/50">
                                <p className="text-[11px] text-[#76736B] line-clamp-2 font-serif-zt">
                                  “{note.quote}”
                                </p>
                              </div>
                            )}
                            <p className="text-xs text-[#2B2925] leading-relaxed whitespace-pre-line font-serif-zt">
                              {note.content}
                            </p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <div
                    className={`zt-article-body zt-post-body-enter ${showNotes ? '' : 'zt-notes-hidden'}`}
                    style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
                    dangerouslySetInnerHTML={{ __html: parsedArticle.html }}
                  />
                </>
              )}

              {/* POST VIEW */}
              {post && (
                <>
                  <header className="zt-post-header-enter pb-4 mb-5 border-b border-current/10">
                    <div className="flex items-center gap-3 mb-3">
                      {post.avatar ? (
                        <img
                          src={mediaSrc(post.avatar)}
                          onError={(e) => handleImgError(e, post.avatar)}
                          referrerPolicy="no-referrer"
                          alt=""
                          className="w-10 h-10 rounded-full object-cover bg-black/5 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-[#FCEAEA] text-[#C3241E] flex items-center justify-center font-bold text-sm shrink-0">
                          {(post.author || '纸')[0]}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{post.author}</p>
                        <p className="text-xs opacity-55">
                          {post.circle?.name || '社区练笔'} · 赞 {post.praiseCount} · 藏 {post.collectCount}
                        </p>
                      </div>
                    </div>
                    {post.conception && <h1 className="font-serif-zt text-xl font-bold leading-snug">{post.conception}</h1>}
                  </header>

                  {parsedPost.html ? (
                    <div
                      className="zt-article-body zt-post-body-enter"
                      style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
                      dangerouslySetInnerHTML={{ __html: parsedPost.html }}
                    />
                  ) : (
                    <div
                      className="zt-article-body zt-post-body-enter whitespace-pre-wrap"
                      style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
                    >
                      {parsedPost.paragraphs.map((para, i) => (
                        <p key={i} data-tts-idx={i}>{para}</p>
                      ))}
                    </div>
                  )}

                  {post.images?.length > 0 && (
                    <div className="mt-6 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {post.images.map((im, idx) => (
                        <button
                          key={idx}
                          onClick={() => setLightboxUrl(mediaSrc(im.picPath))}
                          className="rounded-xl overflow-hidden border border-black/10 bg-black/5 aspect-square cursor-zoom-in"
                        >
                          <img
                            src={mediaSrc(im.picPath)}
                            onError={(e) => handleImgError(e, im.picPath)}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}

                  {exposure.comments_readonly && (
                    <div className="mt-8 pt-5 border-t border-current/10">
                      <button
                        onClick={loadPostComments}
                        className="flex items-center gap-2 text-xs font-medium opacity-75 hover:opacity-100 cursor-pointer"
                      >
                        <MessageSquare className="w-4 h-4 text-[#C3241E]" />
                        <span>查看只读评论 ({post.commentCount})</span>
                      </button>
                      {commentsOpen && (
                        <div className="mt-3 space-y-2.5">
                          {commentsLoading ? (
                            <p className="text-xs opacity-55">正在加载评论...</p>
                          ) : comments.length === 0 ? (
                            <p className="text-xs opacity-55">暂无可展示的公开评论</p>
                          ) : (
                            comments.map((c: any, idx: number) => (
                              <div key={idx} className="p-3 rounded-xl bg-black/5 text-xs space-y-1">
                                <p className="font-medium opacity-80">{c.showName || c.nickName || '纸条读者'}</p>
                                <p className="leading-relaxed opacity-90">{c.content}</p>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* TOPIC (EXAM QUESTION) VIEW */}
              {topic && (
                <>
                  <header className="zt-post-header-enter mb-5">
                    {topic.tags && (
                      <span className="inline-block px-2.5 py-1 rounded-md text-xs font-medium bg-[#E8F4FA] text-[#1D7FA8] mb-3">
                        {topic.tags}
                      </span>
                    )}
                    <div className="p-4 sm:p-5 rounded-2xl bg-[#FBF9F4] text-[#1F1E1B] border border-[#EBE4D4] font-serif-zt text-base leading-relaxed whitespace-pre-wrap">
                      {topic.topic}
                    </div>
                  </header>

                  <div className="flex items-center gap-6 border-b border-current/10 mb-5">
                    <button
                      onClick={() => setTopicTab('example')}
                      className={`pb-2.5 text-sm font-medium relative cursor-pointer ${topicTab === 'example' ? 'font-bold' : 'opacity-55'}`}
                    >
                      范文 ({(topic.linkArticles?.length || 0) + (topic.aiExample?.example ? 1 : 0)})
                      {topicTab === 'example' && <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
                    </button>
                    <button
                      onClick={() => setTopicTab('analysis')}
                      className={`pb-2.5 text-sm font-medium relative flex items-center gap-1 cursor-pointer ${topicTab === 'analysis' ? 'font-bold' : 'opacity-55'}`}
                    >
                      智能解析
                      {topicTab === 'analysis' && <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
                    </button>
                  </div>

                  {topicTab === 'analysis' ? (
                    <div className="rounded-2xl overflow-hidden border border-purple-200/60">
                      <div className="px-4 py-2.5 bg-gradient-to-r from-purple-50 to-indigo-50/40 flex items-center justify-between gap-2 text-[#2D2546]">
                        <span className="font-bold text-sm">解析思路</span>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/80 text-purple-600 font-medium whitespace-nowrap shrink-0">✨ AI生成</span>
                      </div>
                      <div
                        className={`p-4 sm:p-5 zt-article-body ${showNotes ? '' : 'zt-notes-hidden'}`}
                        style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
                        dangerouslySetInnerHTML={{ __html: parsedTopicAnalysis.html || '<p>暂无解析</p>' }}
                      />
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {topic.linkArticles?.map((la) => (
                        <div
                          key={la.id}
                          onClick={() => onOpenTarget({ kind: 'article', id: String(la.id), title: la.title, subtitle: la.subtitle })}
                          className="p-4 rounded-2xl border border-current/10 hover:border-[#C3241E]/50 cursor-pointer transition"
                        >
                          <h3 className="font-serif-zt font-bold text-base mb-1">{la.title}</h3>
                          {la.subtitle && <p className="text-xs opacity-65 mb-2">{la.subtitle}</p>}
                          <div className="flex items-center gap-2 flex-wrap">
                            {la.tags?.map((tg, i) => (
                              <span key={i} className="text-[11px] px-2 py-0.5 rounded bg-black/5 opacity-75 whitespace-nowrap">{tg.tagName}</span>
                            ))}
                            {la.readNum && <span className="text-[11px] opacity-50 ml-auto whitespace-nowrap">{la.readNum} 人阅读</span>}
                          </div>
                        </div>
                      ))}
                      {topic.aiExample?.example && (
                        <div className="p-5 rounded-2xl border border-current/10">
                          <div className="flex items-center justify-between gap-2 mb-3">
                            <h3 className="font-serif-zt font-bold text-lg min-w-0">{topic.aiExample.title || '示例范文'}</h3>
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#FCEAEA] text-[#C3241E] whitespace-nowrap shrink-0">参考范文</span>
                          </div>
                          <div
                            className={`zt-article-body ${showNotes ? '' : 'zt-notes-hidden'}`}
                            style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
                            dangerouslySetInnerHTML={{ __html: parsedTopicExample.html }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Desktop Inline Chapter Outline (TOC) */}
        {tocList.length > 0 && showToc && (
          <aside className="no-print hidden lg:block w-56 shrink-0 border-l border-current/10 overflow-y-auto p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-bold opacity-60">文章大纲 ({tocList.length})</p>
              <button
                type="button"
                onClick={() => setShowToc(false)}
                className="p-1 rounded-lg hover:bg-black/5 opacity-60 hover:opacity-100 cursor-pointer"
                aria-label="关闭文章大纲"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <ul className="space-y-2">
              {tocList.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => scrollToTocAnchor(item.id, false)}
                    className="text-left text-xs opacity-75 hover:opacity-100 hover:text-[#C3241E] leading-snug line-clamp-2 cursor-pointer"
                  >
                    {item.text}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>

      {/* Mobile & Tablet Chapter Outline (TOC) Bottom Sheet */}
      {tocList.length > 0 && showToc && (
        <div
          data-tour="reader-toc-sheet"
          onClick={() => setShowToc(false)}
          className="no-print lg:hidden absolute inset-0 z-30 bg-black/35 backdrop-blur-[1px] flex flex-col justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="文章大纲"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-h-[62%] rounded-t-3xl border-t shadow-2xl flex flex-col overflow-hidden pb-safe ${
              prefs.theme === 'dark'
                ? 'bg-[#1D1D21] border-white/10 text-white'
                : prefs.theme === 'parchment'
                ? 'bg-[#F8F1DE] border-[#E2D6BA] text-[#2B2419]'
                : 'bg-white border-[#EBE8E0] text-[#1F1E1B]'
            }`}
          >
            <div className="px-5 py-3.5 border-b border-current/10 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <List className="w-4 h-4 text-[#C3241E]" />
                <span className="text-sm font-bold">文章大纲</span>
                <span className="text-[11px] opacity-55">({tocList.length})</span>
              </div>
              <button
                type="button"
                onClick={() => setShowToc(false)}
                className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
                aria-label="关闭文章大纲"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ul className="overflow-y-auto px-3 py-2.5 space-y-1">
              {tocList.map((item, idx) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => scrollToTocAnchor(item.id, true)}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs sm:text-[13px] hover:bg-[#FCEAEA]/60 active:bg-[#FCEAEA] hover:text-[#C3241E] flex items-start gap-2.5 leading-snug cursor-pointer transition"
                  >
                    <span className="text-[10px] font-mono opacity-45 mt-0.5 shrink-0">{String(idx + 1).padStart(2, '0')}</span>
                    <span className="line-clamp-2">{item.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Bottom Action Bar (Matching Original App Detail Bar + Download/Basket) */}
      {!loading && !err && (
        <div
          className={`no-print sticky bottom-0 z-20 px-4 py-2.5 border-t flex items-center justify-between gap-2 pb-safe ${
            prefs.theme === 'dark' ? 'bg-[#161618]/95 border-white/10' : prefs.theme === 'parchment' ? 'bg-[#F4ECD8]/95 border-[#E2D6BA]' : 'bg-white/95 border-[#EBE8E0]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              data-tour="reader-basket-btn"
              onClick={() =>
                onToggleBasket({ kind: target.kind, id: target.id, title: displayTitle, subtitle: displaySubtitle, coverPic: displayCover })
              }
              className={`px-3 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap shrink-0 ${
                isInBasket ? 'bg-[#1F1E1B] text-white' : 'bg-black/5 hover:bg-black/10'
              }`}
            >
              {isInBasket ? <Check className="w-3.5 h-3.5 text-[#D3AF66] shrink-0" /> : <Plus className="w-3.5 h-3.5 shrink-0" />}
              {isInBasket ? '已在下载篮' : '下载篮'}
            </button>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <button
              onClick={() => {
                onToggleBookmark({ kind: target.kind, id: target.id, title: displayTitle, subtitle: displaySubtitle, coverPic: displayCover });
                flashToast(isBookmarked ? '已移出本地收藏' : '已加入本地收藏');
              }}
              className="flex flex-col items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <Star className={`w-5 h-5 ${isBookmarked ? 'fill-[#D3AF66] text-[#D3AF66]' : 'opacity-70'}`} />
              <span className="text-[10px] opacity-65">{isBookmarked ? '已收藏' : '收藏'}</span>
            </button>

            {exposure.audio_tts && (
              <button
                data-tour="reader-listen-btn"
                onClick={handleListen}
                disabled={audioLoading}
                className="flex flex-col items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                {audioLoading ? <Loader2 className="w-5 h-5 animate-spin text-[#C3241E]" /> : <Headphones className="w-5 h-5 text-[#C3241E]" />}
                <span className="text-[10px] font-medium text-[#C3241E]">听书</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* App-Faithful Essay Commentary Modal ("注" 旁批解析) — portaled to body to escape will-change stacking contexts */}
      {activeNote &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setActiveNote(null)}
            className="no-print fixed inset-0 z-[65] bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg bg-white text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#EBE8E0] overflow-hidden max-h-[82dvh] flex flex-col"
            >
              <div className="px-5 py-3.5 border-b border-[#F0EDE6] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex items-center justify-center px-2 py-0.5 rounded-md text-xs font-bold text-white shrink-0 whitespace-nowrap ${
                      activeNote.color === '2'
                        ? 'bg-[#1D7FA8]'
                        : activeNote.color === '3'
                        ? 'bg-[#B87D14]'
                        : 'bg-[#C3241E]'
                    }`}
                  >
                    注
                  </span>
                  <h3 className="font-serif-zt font-bold text-base truncate">{activeNote.title}</h3>
                  {currentNoteList.length > 1 && activeNoteIdx >= 0 && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#F2F0EA] text-[#76736B] font-medium tabular-nums shrink-0">
                      {activeNoteIdx + 1} / {currentNoteList.length}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => setActiveNote(null)}
                  className="p-1.5 rounded-full hover:bg-black/5 text-[#76736B] cursor-pointer shrink-0"
                  aria-label="关闭解析"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 overflow-y-auto space-y-4">
                {activeNote.quote && (
                  <div className="p-3.5 rounded-2xl bg-[#FAF8F3] border-l-3 border-[#C3241E]/60">
                    <p className="text-xs text-[#5E5B54] leading-relaxed font-serif-zt line-clamp-4">
                      “{activeNote.quote}”
                    </p>
                  </div>
                )}
                <div className="text-sm leading-relaxed text-[#1F1E1B] whitespace-pre-line font-serif-zt">
                  {activeNote.content}
                </div>
              </div>

              <div className="px-5 py-3 bg-[#FAF9F6] border-t border-[#F0EDE6] flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {currentNoteList.length > 1 && (
                    <div className="inline-flex items-center rounded-full bg-white border border-[#E5E1D6] overflow-hidden text-xs mr-1">
                      <button
                        onClick={() => jumpToNoteByIndex((activeNoteIdx <= 0 ? currentNoteList.length : activeNoteIdx) - 1, true)}
                        className="px-2.5 py-1.5 hover:bg-[#FCEAEA] hover:text-[#C3241E] flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> 上一处
                      </button>
                      <span className="w-px h-3.5 bg-[#E5E1D6]" />
                      <button
                        onClick={() => jumpToNoteByIndex(activeNoteIdx + 1, true)}
                        className="px-2.5 py-1.5 hover:bg-[#FCEAEA] hover:text-[#C3241E] flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                      >
                        下一处 <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(activeNote.content);
                      flashToast('已复制旁批解析');
                    }}
                    className="px-3 py-1.5 rounded-full bg-white border border-[#E5E1D6] hover:border-[#C3241E] text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" /> 复制解析
                  </button>
                  <button
                    onClick={() => {
                      const combined = activeNote.quote
                        ? `${activeNote.quote}\n【${activeNote.title}】${activeNote.content}`
                        : `【${activeNote.title}】${activeNote.content}`;
                      onAddExcerpt(combined, displayTitle, displayAuthor);
                      setActiveNote(null);
                      flashToast('已连同原文收入摘抄本');
                    }}
                    className="px-3 py-1.5 rounded-full bg-[#FCEAEA] text-[#C3241E] hover:bg-[#F7D4D3] text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" /> 收入摘抄
                  </button>
                </div>
                <button
                  onClick={() => setActiveNote(null)}
                  className="px-4 py-1.5 rounded-full bg-[#1F1E1B] text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  知道了
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Image Lightbox — portaled to body */}
      {lightboxUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setLightboxUrl('')}
            className="fixed inset-0 z-[65] bg-black/85 flex items-center justify-center p-4 cursor-zoom-out"
          >
            <button onClick={() => setLightboxUrl('')} className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white cursor-pointer">
              <X className="w-5 h-5" />
            </button>
            <img
              src={mediaSrc(lightboxUrl)}
              onError={(e) => handleImgError(e, lightboxUrl)}
              referrerPolicy="no-referrer"
              alt=""
              className="max-w-full max-h-[90vh] object-contain rounded-xl"
            />
          </div>,
          document.body
        )}
    </div>
  );
};
