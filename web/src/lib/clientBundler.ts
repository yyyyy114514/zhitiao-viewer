// 100% Client-Side Multi-Format Bundle Engine (Basket, Collections, Monthly).
// Zero server temp storage: fetches JSON & images directly into browser memory,
// renders ultra-fast 1:1 A4 PDFs + MD/HTML/TXT, and packs PKZIP locally.

import type { BasketFormat, CloudFontId, ContentKind } from '../types';
import { api, getVisitorToken } from './api';
import {
  buildClientMarkdown,
  buildClientStandaloneHtml,
  buildClientTxt,
  entryTitle,
  fetchClientAudioBytes,
  safeFileName,
  stripEssayAnnotations,
  type ExportEntry,
} from './clientExport';
import { renderEntriesToClientPdfBytes } from './clientPdf';
import { buildClientZip, type ZipInputEntry } from './clientZip';
import { isZhitiaoMediaUrl, toMediaProxyUrl, upgradeZhitiaoHttps } from './mediaUrl';
import { ensureStructuredArticleHtml, parseZhitiaoTitle } from './quoteFormat';

export interface ClientBundleRequest {
  scope: 'basket' | 'collection' | 'monthly';
  title: string;
  output: 'zip' | 'pdf';
  formats: BasketFormat[];
  includeImages: boolean;
  items?: Array<{ kind: ContentKind; id: string }>;
  collectionId?: string;
  monthlyId?: string;
  fontId?: CloudFontId;
}

export interface ClientBundleProgress {
  phase: 'resolving' | 'fetching' | 'images' | 'audio' | 'pdf' | 'zip' | 'done' | 'error';
  total: number;
  done: number;
  message: string;
}

export interface ClientBundleResult {
  blob: Blob;
  filename: string;
  sizeBytes: number;
  output: 'zip' | 'pdf';
  count: number;
  tookMs: number;
}

function hashStr(s: string): string {
  let h1 = 0xdeadbeef ^ s.length;
  let h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function extFromMimeOrUrl(ct: string, urlStr: string): string {
  const c = String(ct || '').toLowerCase();
  if (c.includes('png')) return '.png';
  if (c.includes('webp')) return '.webp';
  if (c.includes('gif')) return '.gif';
  if (c.includes('jpeg') || c.includes('jpg')) return '.jpg';
  const m = String(urlStr || '').match(/\.(png|jpe?g|webp|gif)(\?|\/|$)/i);
  return m ? '.' + m[1].toLowerCase().replace('jpeg', 'jpg') : '.jpg';
}

function optimizeBundleImageUrl(rawUrl: string): string {
  try {
    const u = new URL(upgradeZhitiaoHttps(rawUrl));
    if (u.hostname.toLowerCase() === 'zt-cdn.zuowenzhitiao.com' && !u.search && /\.(png|jpe?g|webp)$/i.test(u.pathname)) {
      return `${u.origin}${u.pathname}?imageView2/2/w/960/format/jpg/q/84`;
    }
  } catch {}
  return upgradeZhitiaoHttps(rawUrl);
}

function collectEntryImageUrls(entries: ExportEntry[]): string[] {
  const urls = new Set<string>();
  const addUrl = (u?: string) => {
    let clean = String(u || '').trim();
    if (!clean || /^data:/i.test(clean) || /pic_article_notes_/i.test(clean)) return;
    if (clean.startsWith('//')) clean = upgradeZhitiaoHttps(clean);
    if (/^https?:\/\//i.test(clean) || /^\/api\/v1\/media\/inline\//i.test(clean)) urls.add(clean);
  };
  const scanHtml = (h?: string) => {
    if (!h) return;
    const cleaned = stripEssayAnnotations(ensureStructuredArticleHtml(h));
    const re = /<img[^>]*\b(?:data-)?src=["']([^"']+)["'][^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned))) addUrl(m[1]);
  };
  for (const e of entries) {
    if (e.kind === 'article') {
      addUrl(e.data.coverPic);
      scanHtml(e.data.contentHtml || '');
    } else if (e.kind === 'post') {
      scanHtml(e.data.html || '');
      for (const im of e.data.images || []) addUrl(im?.picPath);
    } else if (e.kind === 'topic') {
      scanHtml(e.data.aiAnalysis);
      scanHtml(e.data.aiExample?.example);
    }
  }
  return [...urls];
}

function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement | null> {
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

async function fetchMediaBytesOnce(origUrl: string, timeoutMs = 6000): Promise<{ bytes: Uint8Array; blob: Blob; contentType: string } | null> {
  const token = getVisitorToken();
  const isInline = /^\/api\/v1\/media\/inline\//i.test(origUrl);
  const fetchCandidate = async (targetUrl: string, sameOrigin: boolean): Promise<{ bytes: Uint8Array; blob: Blob; contentType: string } | null> => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(targetUrl, {
        mode: sameOrigin ? 'same-origin' : 'cors',
        credentials: sameOrigin ? 'same-origin' : 'omit',
        headers: sameOrigin && token ? { 'X-Visitor-Token': token } : {},
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') || 'image/jpeg';
      if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) return null;
      const blob = await res.blob();
      if (!blob.size) return null;
      const ab = await blob.arrayBuffer();
      return { bytes: new Uint8Array(ab), blob, contentType: ct };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  };

  if (isInline) {
    return fetchCandidate(origUrl, true);
  }
  const optUrl = optimizeBundleImageUrl(origUrl);
  if (isZhitiaoMediaUrl(optUrl)) {
    const hit = await fetchCandidate(toMediaProxyUrl(optUrl), true);
    if (hit) return hit;
    if (optUrl !== upgradeZhitiaoHttps(origUrl)) {
      const fallback = await fetchCandidate(toMediaProxyUrl(upgradeZhitiaoHttps(origUrl)), true);
      if (fallback) return fallback;
    }
  }
  return fetchCandidate(optUrl, false);
}

export interface ResolvedBundleTarget {
  kind: ContentKind;
  id: string;
  title?: string;
  coverPic?: string;
  isQuote?: boolean;
  unlockedHint?: boolean;
}

export async function resolveBundleTargetList(
  req: ClientBundleRequest,
  onProgress?: (p: ClientBundleProgress) => void
): Promise<{ bundleTitle: string; items: ResolvedBundleTarget[] }> {
  let bundleTitle = req.title || '纸条文库合辑';
  const targetItems: ResolvedBundleTarget[] = [];

  if (req.scope === 'collection' && req.collectionId) {
    onProgress?.({ phase: 'resolving', total: 0, done: 0, message: '正在读取合集目录...' });
    const [detail, firstPage] = await Promise.all([
      api.collectionDetail(req.collectionId).catch(() => null),
      api.collectionContents(req.collectionId, 1),
    ]);
    if (detail?.name) bundleTitle = detail.name;
    const allRows: any[] = [...(firstPage?.list || [])];
    const pages = Math.min(Number(firstPage?.pages || 1), 15);
    if (pages > 1) {
      const rest = await Promise.all(
        Array.from({ length: pages - 1 }, (_, idx) => api.collectionContents(req.collectionId!, idx + 2).catch(() => null))
      );
      for (const pageObj of rest) {
        if (pageObj?.list?.length) allRows.push(...pageObj.list);
      }
    }
    const seen = new Set<string>();
    for (const row of allRows) {
      const art = (row && row.article) || row;
      const aid = art?.id;
      if (!aid) continue;
      const idStr = String(aid);
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      const parsedT = parseZhitiaoTitle(art?.title || '', { coverPic: art?.coverPic });
      targetItems.push({
        kind: 'article',
        id: idStr,
        title: parsedT.inlineText || String(art?.title || `文章 #${idStr}`),
        coverPic: art?.coverPic || '',
        isQuote: Boolean(art?._freeQuote || (!art?.coverPic && parsedT.isQuote)),
        unlockedHint: Boolean(art?._unlocked),
      });
    }
  } else if (req.scope === 'monthly' && req.monthlyId) {
    onProgress?.({ phase: 'resolving', total: 0, done: 0, message: '正在读取月刊目录...' });
    const detail = await api.monthlyDetail(req.monthlyId);
    if (detail?.name) bundleTitle = detail.name;
    const seen = new Set<string>();
    for (const row of detail?.contentList || []) {
      const art = (row && row.article) || row;
      const aid = art?.id;
      if (!aid) continue;
      const idStr = String(aid);
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      const parsedT = parseZhitiaoTitle(art?.title || '', { coverPic: art?.coverPic });
      targetItems.push({
        kind: 'article',
        id: idStr,
        title: parsedT.inlineText || String(art?.title || `文章 #${idStr}`),
        coverPic: art?.coverPic || '',
        isQuote: Boolean(art?._freeQuote || (!art?.coverPic && parsedT.isQuote)),
        unlockedHint: Boolean(art?._unlocked),
      });
    }
  } else {
    for (const it of (req.items || []).slice(0, 80)) {
      if (it?.id) targetItems.push({ kind: it.kind, id: String(it.id) });
    }
  }

  return { bundleTitle, items: targetItems.slice(0, 80) };
}

export async function runClientBundle(
  req: ClientBundleRequest,
  onProgress?: (p: ClientBundleProgress) => void
): Promise<ClientBundleResult> {
  const t0 = performance.now();
  const report = (p: ClientBundleProgress) => onProgress?.(p);

  // 1. Resolve target items completely on the client
  const resolvedList = await resolveBundleTargetList(req, report);
  const bundleTitle = resolvedList.bundleTitle;
  const targetItems: Array<{ kind: ContentKind; id: string }> = resolvedList.items.map((x) => ({
    kind: x.kind,
    id: x.id,
  }));

  if (!targetItems.length) {
    throw new Error('没有找到可导出的文章内容');
  }

  // 2. Fetch full item contents 4-way concurrently preserving original order
  const totalItems = targetItems.length;
  const resolved: Array<ExportEntry | null> = new Array(totalItems).fill(null);
  let cursor = 0;
  let fetchedDone = 0;
  report({ phase: 'fetching', total: totalItems, done: 0, message: `正在并发拉取正文 (0/${totalItems})...` });

  const fetchWorkers = Array.from({ length: Math.min(4, totalItems) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= totalItems) break;
      const it = targetItems[idx];
      try {
        if (it.kind === 'post') resolved[idx] = { kind: 'post', data: await api.post(it.id) };
        else if (it.kind === 'topic') resolved[idx] = { kind: 'topic', data: await api.topic(it.id) };
        else resolved[idx] = { kind: 'article', data: await api.article(it.id) };
      } catch {}
      fetchedDone++;
      report({ phase: 'fetching', total: totalItems, done: fetchedDone, message: `正在并发拉取正文 (${fetchedDone}/${totalItems})...` });
    }
  });
  await Promise.all(fetchWorkers);

  const entries = resolved.filter((e): e is ExportEntry => e !== null);
  if (!entries.length) {
    throw new Error('正文加载失败，请检查网络连接后重试');
  }

  const cleanBundleTitle = parseZhitiaoTitle(bundleTitle).inlineText || bundleTitle;
  const allowedFmts = new Set<BasketFormat>(['pdf', 'mp3', 'md', 'html', 'txt']);
  const fmts: BasketFormat[] =
    req.output === 'pdf'
      ? ['pdf']
      : (req.formats || []).filter((f) => allowedFmts.has(f)).length > 0
      ? (req.formats || []).filter((f) => allowedFmts.has(f))
      : ['pdf', 'md', 'html'];

  const wantPdf = req.output === 'pdf' || fmts.includes('pdf');
  const wantMp3 = req.output === 'zip' && fmts.includes('mp3');
  const wantZipImgEntries = req.output === 'zip' && req.includeImages && (fmts.includes('html') || fmts.includes('md'));
  const needImageLoad = req.includeImages && (wantPdf || wantZipImgEntries);

  // 3. Single-pass 6-way concurrent image prefetch (shared across PDF + HTML + MD + ZIP!)
  const decodedImgMap = new Map<string, HTMLImageElement>();
  const zipRelImgMap = new Map<string, string>();
  const zipImgEntries: ZipInputEntry[] = [];

  if (needImageLoad) {
    const imgUrls = collectEntryImageUrls(entries).slice(0, 120);
    if (imgUrls.length > 0) {
      let imgCursor = 0;
      let imgDone = 0;
      report({ phase: 'images', total: imgUrls.length, done: 0, message: `正在并发加载配图 (0/${imgUrls.length})...` });
      const imgWorkers = Array.from({ length: Math.min(6, imgUrls.length) }, async () => {
        while (true) {
          const idx = imgCursor++;
          if (idx >= imgUrls.length) break;
          const origUrl = imgUrls[idx];
          const fetched = await fetchMediaBytesOnce(origUrl, 6000);
          if (fetched) {
            if (wantZipImgEntries) {
              const rel = `images/${hashStr(origUrl)}${extFromMimeOrUrl(fetched.contentType, origUrl)}`;
              zipRelImgMap.set(origUrl, rel);
              if (/^http:\/\//i.test(origUrl)) {
                zipRelImgMap.set(origUrl.replace(/^http:\/\//i, 'https://'), rel);
              }
              zipImgEntries.push({ name: rel, data: fetched.bytes });
            }
            if (wantPdf) {
              const decoded = await decodeBlobToImage(fetched.blob);
              if (decoded) {
                decodedImgMap.set(origUrl, decoded);
                if (/^http:\/\//i.test(origUrl)) {
                  decodedImgMap.set(origUrl.replace(/^http:\/\//i, 'https://'), decoded);
                }
              }
            }
          }
          imgDone++;
          report({ phase: 'images', total: imgUrls.length, done: imgDone, message: `正在并发加载配图 (${imgDone}/${imgUrls.length})...` });
        }
      });
      await Promise.all(imgWorkers);
    }
  }

  // 3B. Concurrent client-side MP3 audio download (stateless zero-disk stream)
  const audioBytesMap = new Map<string, Uint8Array>();
  const articleEntries = entries.filter((e): e is Extract<ExportEntry, { kind: 'article' }> => e.kind === 'article');
  if (wantMp3) {
    const mp3Only = fmts.length === 1 && fmts[0] === 'mp3';
    if (mp3Only && articleEntries.length === 0) {
      throw new Error('当前所选内容不含文章（练笔/作文题无独立听书 MP3 音频）');
    }
    if (articleEntries.length > 0) {
      let audCursor = 0;
      let audDone = 0;
      report({
        phase: 'audio',
        total: articleEntries.length,
        done: 0,
        message: `正在拉取官方听书原声 MP3 (0/${articleEntries.length})...`,
      });
      const audWorkers = Array.from({ length: Math.min(3, articleEntries.length) }, async () => {
        while (true) {
          const idx = audCursor++;
          if (idx >= articleEntries.length) break;
          const art = articleEntries[idx].data;
          try {
            const info = await api.articleAudio(art.id);
            if (info?.available && info.url) {
              const res = await fetchClientAudioBytes(info.url, { timeoutMs: 90000 });
              if (res.bytes.byteLength > 0) {
                audioBytesMap.set(art.id, res.bytes);
              }
            }
          } catch {}
          audDone++;
          report({
            phase: 'audio',
            total: articleEntries.length,
            done: audDone,
            message: `正在拉取官方听书原声 MP3 (${audDone}/${articleEntries.length}) · 已获取 ${audioBytesMap.size} 首`,
          });
        }
      });
      await Promise.all(audWorkers);
    }
    if (mp3Only && audioBytesMap.size === 0) {
      throw new Error('所选文章暂无官方真人精读 MP3 音频（普通文章仅支持浏览器实时合成朗读，无独立音频文件）');
    }
  }

  // 4A. Direct Single-File Merged PDF Output (output: 'pdf')
  if (req.output === 'pdf') {
    report({ phase: 'pdf', total: entries.length, done: 0, message: '正在客户端极速排版生成 PDF...' });
    const pdfBytes = await renderEntriesToClientPdfBytes(entries, {
      title: cleanBundleTitle,
      includeImages: req.includeImages,
      preloadedImages: decodedImgMap,
      fontId: req.fontId,
      onProgress: (d, t) => {
        report({ phase: 'pdf', total: t, done: d, message: `正在客户端渲染 PDF 第 ${d}/${t} 页...` });
      },
    });
    const ab = pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer;
    const blob = new Blob([ab], { type: 'application/pdf' });
    const filename = `${safeFileName(cleanBundleTitle)}_${entries.length}篇.pdf`;
    report({ phase: 'done', total: entries.length, done: entries.length, message: 'PDF 生成完成' });
    return {
      blob,
      filename,
      sizeBytes: blob.size,
      output: 'pdf',
      count: entries.length,
      tookMs: Math.round(performance.now() - t0),
    };
  }

  // 4B. Client-Side Multi-Format ZIP Packaging (output: 'zip')
  const zipEntries: ZipInputEntry[] = [];
  const totalPdfJobs = wantPdf ? entries.length + (entries.length > 1 ? 1 : 0) : 0;
  let pdfJobsDone = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const title = entryTitle(entry);
    const baseFile = `${String(i + 1).padStart(2, '0')}_${safeFileName(title)}`;

    if (fmts.includes('md')) {
      const md = buildClientMarkdown([entry], title, {
        imageMap: wantZipImgEntries ? zipRelImgMap : undefined,
      });
      zipEntries.push({ name: `${baseFile}.md`, data: md });
    }
    if (fmts.includes('txt')) {
      zipEntries.push({ name: `${baseFile}.txt`, data: buildClientTxt([entry]) });
    }
    if (wantMp3 && entry.kind === 'article') {
      const mp3Bytes = audioBytesMap.get(entry.data.id);
      if (mp3Bytes) {
        zipEntries.push({ name: `${baseFile}.mp3`, data: mp3Bytes });
      }
    }
    if (fmts.includes('html')) {
      const html = await buildClientStandaloneHtml([entry], {
        title,
        embedImages: false,
        preloadedImageMap: wantZipImgEntries ? zipRelImgMap : undefined,
      });
      zipEntries.push({ name: `${baseFile}.html`, data: html });
    }
    if (wantPdf) {
      report({
        phase: 'pdf',
        total: totalPdfJobs,
        done: pdfJobsDone,
        message: `正在客户端渲染单篇 PDF (${pdfJobsDone + 1}/${totalPdfJobs})：${title.slice(0, 16)}`,
      });
      const pdfBytes = await renderEntriesToClientPdfBytes([entry], {
        title,
        includeImages: req.includeImages,
        preloadedImages: decodedImgMap,
        fontId: req.fontId,
        scale: entries.length > 5 ? 1.65 : 1.9,
        quality: entries.length > 5 ? 0.84 : 0.86,
      });
      zipEntries.push({ name: `${baseFile}.pdf`, data: pdfBytes });
      pdfJobsDone++;
    }
  }

  // Add combined Anthology files ONLY for selected formats + README index
  if (fmts.includes('html') && entries.length > 1) {
    const mergedHtml = await buildClientStandaloneHtml(entries, {
      title: cleanBundleTitle,
      embedImages: false,
      preloadedImageMap: wantZipImgEntries ? zipRelImgMap : undefined,
    });
    zipEntries.unshift({ name: '00_合辑全文阅读.html', data: mergedHtml });
  }
  if (wantPdf && entries.length > 1) {
    report({
      phase: 'pdf',
      total: totalPdfJobs,
      done: pdfJobsDone,
      message: `正在客户端渲染合辑总览 PDF (${pdfJobsDone + 1}/${totalPdfJobs})...`,
    });
    const mergedPdfBytes = await renderEntriesToClientPdfBytes(entries, {
      title: cleanBundleTitle,
      includeImages: req.includeImages,
      preloadedImages: decodedImgMap,
      fontId: req.fontId,
      scale: entries.length > 5 ? 1.65 : 1.9,
      quality: entries.length > 5 ? 0.84 : 0.86,
    });
    zipEntries.unshift({ name: '00_合辑全文阅读.pdf', data: mergedPdfBytes });
    pdfJobsDone++;
  }

  const readmeLines = [
    `# ${cleanBundleTitle}`,
    '',
    `- 导出时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    `- 导出方式：纯客户端本地生成（服务器零留存）`,
    `- 收录篇数：${entries.length} 篇`,
    `- 包含格式：${fmts.map((f) => (f === 'mp3' ? '听书MP3' : f.toUpperCase())).join(' / ')}`,
    ...(wantMp3 ? [`- 官方听书音频：已收录 ${audioBytesMap.size} / ${articleEntries.length} 篇 MP3（未附带官方录音的篇目已自动跳过）`] : []),
    '',
    '## 目录',
    '',
    ...entries.map((e, i) => `${i + 1}. ${entryTitle(e)}`),
    '',
  ];
  zipEntries.unshift({ name: '00_README.md', data: readmeLines.join('\n') });
  for (const im of zipImgEntries) zipEntries.push(im);

  report({ phase: 'zip', total: zipEntries.length, done: zipEntries.length, message: `正在本地封装 ZIP (${zipEntries.length} 个文件)...` });
  const zipBlob = await buildClientZip(zipEntries);
  const filename = `${safeFileName(cleanBundleTitle)}_${entries.length}篇.zip`;
  report({ phase: 'done', total: entries.length, done: entries.length, message: '本地打包完成！' });

  return {
    blob: zipBlob,
    filename,
    sizeBytes: zipBlob.size,
    output: 'zip',
    count: entries.length,
    tookMs: Math.round(performance.now() - t0),
  };
}
