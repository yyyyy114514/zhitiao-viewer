import React, { useEffect, useRef, useState } from 'react';
import {
  Package,
  X,
  Trash2,
  FileText,
  FileCode,
  Printer,
  FolderArchive,
  CheckCircle2,
  Loader2,
  AlertCircle,
  Download,
  Headphones,
} from 'lucide-react';
import type { BasketFormat, BasketItem, ReaderPrefs, ReaderTarget } from '../../types';
import { api } from '../../lib/api';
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
import {
  runClientBundle,
  type ClientBundleProgress,
  type ClientBundleRequest,
  type ClientBundleResult,
} from '../../lib/clientBundler';
import { formatZhitiaoInlineTitle } from '../../lib/quoteFormat';

interface Props {
  basket: BasketItem[];
  allowBatchZip: boolean;
  prefs: ReaderPrefs;
  onUpdatePrefs: (next: ReaderPrefs) => void;
  onRemove: (item: BasketItem) => void;
  onClear: () => void;
  onOpenItem: (target: ReaderTarget) => void;
  externalBundleReq?: ClientBundleRequest | null;
  onClearExternalBundleReq?: () => void;
  openTrigger?: number;
  forceShowBall?: boolean;
  forceBallPeek?: boolean;
  metered?: boolean;
  isItemUnlockedOrFree?: (item: { kind: BasketItem['kind']; id: string; title?: string; coverPic?: string; isQuote?: boolean }) => boolean;
  onRequireBatchUnlock?: (
    items: BasketItem[],
    title: string,
    onReady: (allowedItems: BasketItem[]) => void
  ) => void;
}

const BALL_SIZE = 50;

function isLocalOrigin(): boolean {
  if (typeof window === 'undefined') return true;
  return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
}

function readLiveViewport(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1280, h: 800 };
  return {
    w: document.documentElement?.clientWidth || window.innerWidth,
    h: document.documentElement?.clientHeight || window.innerHeight,
  };
}

function fmtSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const FloatingBasketDrawer: React.FC<Props> = ({
  basket,
  allowBatchZip,
  prefs,
  onUpdatePrefs,
  onRemove,
  onClear,
  onOpenItem,
  externalBundleReq,
  onClearExternalBundleReq,
  openTrigger,
  forceShowBall = false,
  forceBallPeek = false,
  metered = false,
  isItemUnlockedOrFree,
  onRequireBatchUnlock,
}) => {
  const [open, setOpen] = useState(false);
  const [drawerStage, setDrawerStage] = useState<'closed' | 'entering' | 'open' | 'closing'>('closed');
  const [orbPop, setOrbPop] = useState(false);
  const [includeImages, setIncludeImages] = useState<boolean>(() => isLocalOrigin());
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [bundleProg, setBundleProg] = useState<ClientBundleProgress | null>(null);
  const [bundleErr, setBundleErr] = useState('');
  const [lastResult, setLastResult] = useState<ClientBundleResult | null>(null);

  const prevBasketLenRef = useRef<number>(basket.length);
  const animTimerRef = useRef<number | null>(null);
  const orbPopTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);

  // ==================== Draggable & Edge-Snapping Floating Ball State ====================
  const peekSec = Number(prefs.basketPeekSec) > 0 ? Number(prefs.basketPeekSec) : 1.5;
  const peekMs = Math.max(300, Math.min(15000, Math.round(peekSec * 1000)));
  const side: 'left' | 'right' = prefs.basketBallSide === 'left' ? 'left' : 'right';
  const yRatio =
    typeof prefs.basketBallYRatio === 'number' && Number.isFinite(prefs.basketBallYRatio)
      ? Math.max(0.04, Math.min(0.95, prefs.basketBallYRatio))
      : 0.76;

  const [viewport, setViewport] = useState(() => readLiveViewport());
  const [isResizing, setIsResizing] = useState(false);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [isPeeked, setIsPeeked] = useState(false);

  const ballBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const lastBallCenterRef = useRef<{ x: number; y: number } | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const wasDraggedRef = useRef(false);
  const openedAtRef = useRef(0);
  const hoveringRef = useRef(false);
  const peekTimerRef = useRef<number | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const dragInfoRef = useRef<{
    pointerId: number;
    pointerType: string;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    const onResize = () => {
      lastBallCenterRef.current = null;
      setIsResizing(true);
      setViewport(readLiveViewport());
      if (resizeRafRef.current !== null) window.cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = window.requestAnimationFrame(() => {
        resizeRafRef.current = null;
        setIsResizing(false);
      });
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', onResize);
    vv?.addEventListener('scroll', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      vv?.removeEventListener('resize', onResize);
      vv?.removeEventListener('scroll', onResize);
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
    };
  }, []);

  const clearPeekTimer = () => {
    if (peekTimerRef.current) {
      window.clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
  };

  const scheduleAutoTuck = (delayMs = peekMs) => {
    clearPeekTimer();
    peekTimerRef.current = window.setTimeout(() => {
      peekTimerRef.current = null;
      if (!hoveringRef.current && !dragInfoRef.current) {
        setIsPeeked(false);
      }
    }, delayMs);
  };

  const popOutBriefly = () => {
    setIsPeeked(true);
    if (!hoveringRef.current) scheduleAutoTuck(peekMs);
  };

  const clearAnimTimers = () => {
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    if (raf1Ref.current !== null) {
      window.cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      window.cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
  };

  const openDrawerAnimated = () => {
    if (open && (drawerStage === 'entering' || drawerStage === 'open')) return;
    openedAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const r = ballBtnRef.current?.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) {
      lastBallCenterRef.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    clearAnimTimers();
    clearPeekTimer();
    hoveringRef.current = false;
    setIsPeeked(false);
    setOpen(true);
    setDrawerStage('entering');
    raf1Ref.current = window.requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = window.requestAnimationFrame(() => {
        raf2Ref.current = null;
        setDrawerStage('open');
      });
    });
  };

  const closeDrawerAnimated = () => {
    if (!open || drawerStage === 'closing') return;
    clearAnimTimers();
    setDrawerStage('closing');
    animTimerRef.current = window.setTimeout(() => {
      animTimerRef.current = null;
      setDrawerStage('closed');
      setOpen(false);
      setOrbPop(true);
      if (orbPopTimerRef.current !== null) window.clearTimeout(orbPopTimerRef.current);
      orbPopTimerRef.current = window.setTimeout(() => {
        orbPopTimerRef.current = null;
        setOrbPop(false);
      }, 340);
    }, 280);
  };

  const flashStatusMsg = (msg: string, durationMs = 2500) => {
    setStatusMsg(msg);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    if (durationMs > 0) {
      statusTimerRef.current = window.setTimeout(() => {
        statusTimerRef.current = null;
        setStatusMsg('');
      }, durationMs);
    }
  };

  useEffect(() => {
    return () => {
      clearPeekTimer();
      clearAnimTimers();
      if (orbPopTimerRef.current !== null) window.clearTimeout(orbPopTimerRef.current);
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDrawerAnimated();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, drawerStage]);

  useEffect(() => {
    if (openTrigger && openTrigger > 0) {
      openDrawerAnimated();
    }
  }, [openTrigger]);

  // Warm prefetch basket items in background so local client export is instant
  useEffect(() => {
    if (basket.length > 0) {
      api.prefetchBatch(basket.map((b) => ({ kind: b.kind, id: b.id })));
    }
    if (basket.length > prevBasketLenRef.current && !open) {
      popOutBriefly();
    }
    prevBasketLenRef.current = basket.length;
  }, [basket, open]);

  const executeClientBundle = async (req: ClientBundleRequest) => {
    if (busy) return;
    setBusy(true);
    setBundleErr('');
    setLastResult(null);
    setStatusMsg('');
    setBundleProg({ phase: 'resolving', total: req.items?.length || 0, done: 0, message: '正在准备客户端本地打包...' });
    try {
      const res = await runClientBundle(req, (p) => setBundleProg(p));
      setLastResult(res);
      setBundleProg(null);
      triggerDownload(res.blob, res.filename, res.output === 'pdf' ? 'application/pdf' : 'application/zip');
      if (!open) popOutBriefly();
    } catch (e: any) {
      setBundleErr(e?.message || '本地打包失败，请重试');
      setBundleProg(null);
    } finally {
      setBusy(false);
    }
  };

  // Run Collection / Monthly client bundle requests dispatched from LibraryPage
  useEffect(() => {
    if (!externalBundleReq) return;
    if (busy) {
      openDrawerAnimated();
      setStatusMsg('当前打包任务进行中，完成后将自动开始新任务...');
      return;
    }
    const req = externalBundleReq;
    onClearExternalBundleReq?.();
    openDrawerAnimated();
    executeClientBundle(req);
  }, [externalBundleReq, busy]);

  // Bounded 4-way concurrent fetch preserving exact basket order and tracking failures
  const fetchAllBasketEntries = async (sourceItems: BasketItem[] = basket): Promise<{ entries: ExportEntry[]; failedItems: Array<{ title: string; reason: string }> }> => {
    const ordered: Array<ExportEntry | null> = new Array(sourceItems.length).fill(null);
    const failedItems: Array<{ title: string; reason: string }> = [];
    let cursor = 0;
    let done = 0;
    const total = sourceItems.length;
    setStatusMsg(`正在并发加载正文 (0/${total})...`);
    const workers = Array.from({ length: Math.min(4, total) }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= total) break;
        const it = sourceItems[idx];
        try {
          if (it.kind === 'post') ordered[idx] = { kind: 'post', data: await api.post(it.id) };
          else if (it.kind === 'topic') ordered[idx] = { kind: 'topic', data: await api.topic(it.id) };
          else ordered[idx] = { kind: 'article', data: await api.article(it.id) };
        } catch (err: any) {
          failedItems.push({
            title: it.title || `${it.kind}:${it.id}`,
            reason: (err && err.message) || '加载失败',
          });
        }
        done++;
        setStatusMsg(`正在并发加载正文 (${done}/${total})...`);
      }
    });
    await Promise.all(workers);
    const entries: ExportEntry[] = [];
    for (const item of ordered) {
      if (item !== null) entries.push(item);
    }
    return { entries, failedItems };
  };

  const guardBasketExport = (label: string, proceed: (allowedItems: BasketItem[]) => void) => {
    if (!metered || !isItemUnlockedOrFree || !onRequireBatchUnlock) {
      proceed(basket);
      return;
    }
    const locked = basket.filter((b) => !isItemUnlockedOrFree(b));
    if (locked.length === 0) {
      proceed(basket);
      return;
    }
    onRequireBatchUnlock(basket, label, proceed);
  };

  const runClientAnthology = async (fmt: 'md' | 'html' | 'txt' | 'pdf', sourceItems: BasketItem[]) => {
    if (!sourceItems.length || busy) return;
    setBusy(true);

    let preWin: Window | null = null;
    if (fmt === 'pdf') {
      preWin = window.open('', '_blank', 'width=900,height=900');
      if (preWin) {
        try {
          preWin.document.open();
          preWin.document.write(
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>正在生成打印小册子...</title><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f7f6f2;color:#4a4842}</style></head><body><p>正在排版生成可打印小册子，请稍候...</p></body></html>'
          );
          preWin.document.close();
        } catch {}
      }
    }

    try {
      const { entries, failedItems } = await fetchAllBasketEntries(sourceItems);
      if (!entries.length) {
        if (preWin && !preWin.closed) preWin.close();
        flashStatusMsg(`未能加载到可导出的正文（共 ${failedItems.length} 篇失败）`, 4500);
        return;
      }
      const title = `纸条精选合辑_${entries.length}篇`;
      if (fmt === 'md') {
        const md = buildClientMarkdown(entries, title);
        triggerDownload(md, saveFilename(title, 'md'), 'text/markdown;charset=utf-8');
      } else if (fmt === 'txt') {
        const txt = buildClientTxt(entries);
        triggerDownload(txt, saveFilename(title, 'txt'), 'text/plain;charset=utf-8');
      } else if (fmt === 'html') {
        setStatusMsg(includeImages ? '正在并发内嵌配图生成离线 HTML...' : '正在生成极速合辑 HTML...');
        const html = await buildClientStandaloneHtml(entries, {
          title,
          embedImages: includeImages,
          onProgress: (d, t) => setStatusMsg(`正在并发内嵌配图 (${d}/${t})...`),
        });
        triggerDownload(html, saveFilename(title, 'html'), 'text/html;charset=utf-8');
      } else {
        setStatusMsg('正在排版打印视图...');
        await exportPrintPdf(entries, title, preWin);
      }
      if (failedItems.length > 0) {
        flashStatusMsg(`已导出 ${entries.length} 篇，跳过 ${failedItems.length} 篇加载失败内容`, 5000);
      } else {
        flashStatusMsg('导出完成！', 2500);
      }
    } catch {
      if (preWin && !preWin.closed) preWin.close();
      flashStatusMsg('导出失败，请重试', 3500);
    } finally {
      setBusy(false);
    }
  };

  const handleClientAnthology = (fmt: 'md' | 'html' | 'txt' | 'pdf') => {
    if (!basket.length || busy) return;
    guardBasketExport(`下载篮合辑导出 (${fmt.toUpperCase()})`, (allowed) => {
      void runClientAnthology(fmt, allowed);
    });
  };

  const selectedFormats: BasketFormat[] =
    prefs.basketFormats && prefs.basketFormats.length > 0 ? prefs.basketFormats : ['pdf', 'md', 'html'];

  const toggleFormat = (fmt: BasketFormat) => {
    const exists = selectedFormats.includes(fmt);
    if (exists && selectedFormats.length === 1) return;
    const next = exists ? selectedFormats.filter((f) => f !== fmt) : [...selectedFormats, fmt];
    onUpdatePrefs({ ...prefs, basketFormats: next });
  };

  const handleLocalBundle = (output: 'zip' | 'pdf') => {
    if (!basket.length || busy) return;
    guardBasketExport(output === 'pdf' ? '下载篮合并 PDF' : '下载篮多格式打包', (allowed) => {
      if (!allowed.length) return;
      executeClientBundle({
        scope: 'basket',
        output,
        title: output === 'pdf' ? '纸条精选合辑' : '纸条下载篮',
        items: allowed.map((b) => ({ kind: b.kind, id: b.id })),
        formats: output === 'pdf' ? ['pdf'] : selectedFormats,
        includeImages,
        fontId: prefs.fontFamily,
      });
    });
  };

  const handleOnlyAudio = () => {
    if (!basket.length || busy) return;
    guardBasketExport('下载篮听书 MP3', async (allowed) => {
      if (!allowed.length) return;
      if (allowed.length === 1 && allowed[0].kind === 'article') {
        const it = allowed[0];
        setBusy(true);
        setBundleErr('');
        setLastResult(null);
        setStatusMsg('正在检测官方听书原声 MP3...');
        try {
          const info = await api.articleAudio(it.id);
          if (!info?.available || !info.url) {
            setStatusMsg('该文章暂无官方真人精读 MP3 音频');
            return;
          }
          let lastTs = 0;
          const { blob } = await fetchClientAudioBytes(info.url, {
            onProgress: (loaded, total) => {
              const now = Date.now();
              if (now - lastTs < 300) return;
              lastTs = now;
              const mb = (loaded / 1048576).toFixed(1);
              const totStr = total > 0 ? ` / ${(total / 1048576).toFixed(1)} MB` : ' MB';
              setStatusMsg(`正在本地接收听书 MP3 (${mb}${totStr})...`);
            },
          });
          const cleanTitle = formatZhitiaoInlineTitle(it.title) || it.title;
          triggerDownload(blob, saveFilename(cleanTitle, 'mp3'), 'audio/mpeg');
          flashStatusMsg(`听书 MP3 下载完成 (${(blob.size / 1048576).toFixed(1)} MB)`, 3000);
        } catch (e: any) {
          setStatusMsg(e?.message || '听书音频下载失败，请重试');
        } finally {
          setBusy(false);
        }
        return;
      }
      executeClientBundle({
        scope: 'basket',
        output: 'zip',
        title: '纸条听书音频合辑',
        items: allowed.map((b) => ({ kind: b.kind, id: b.id })),
        formats: ['mp3'],
        includeImages: false,
        fontId: prefs.fontFamily,
      });
    });
  };

  // ==================== Floating Ball Pointer Handlers ====================
  const minBallTop = 56;
  const maxBallTop = Math.max(minBallTop, viewport.h - 96);
  const clampedTop = Math.round(Math.max(minBallTop, Math.min(maxBallTop, viewport.h * yRatio)));
  const isJobRunning = Boolean(bundleProg && bundleProg.phase !== 'done' && bundleProg.phase !== 'error');
  const isJobDone = Boolean(lastResult && !isJobRunning && !bundleErr);

  const handleBallPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    wasDraggedRef.current = false;
    const rect = e.currentTarget.getBoundingClientRect();
    dragInfoRef.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      moved: false,
    };
  };

  const handleBallPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const info = dragInfoRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    const dx = e.clientX - info.startClientX;
    const dy = e.clientY - info.startClientY;
    if (!info.moved && Math.hypot(dx, dy) > 6) {
      info.moved = true;
      wasDraggedRef.current = true;
      clearPeekTimer();
      setIsPeeked(true);
    }
    if (info.moved) {
      const nextX = Math.max(4, Math.min(viewport.w - BALL_SIZE - 4, info.originX + dx));
      const nextY = Math.max(minBallTop, Math.min(maxBallTop, info.originY + dy));
      setDragPos({ x: nextX, y: nextY });
    }
  };

  const handleBallPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const info = dragInfoRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    dragInfoRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    if (info.moved) {
      const dx = e.clientX - info.startClientX;
      const dy = e.clientY - info.startClientY;
      const finalX = Math.max(4, Math.min(viewport.w - BALL_SIZE - 4, info.originX + dx));
      const finalY = Math.max(minBallTop, Math.min(maxBallTop, info.originY + dy));
      const nextSide: 'left' | 'right' = finalX + BALL_SIZE / 2 < viewport.w / 2 ? 'left' : 'right';
      const nextYRatio = Math.max(0.04, Math.min(0.95, Number((finalY / Math.max(1, viewport.h)).toFixed(4))));
      setDragPos(null);
      setIsPeeked(true);
      onUpdatePrefs({ ...prefs, basketBallSide: nextSide, basketBallYRatio: nextYRatio });
      if (!hoveringRef.current) scheduleAutoTuck(peekMs);
      return;
    }
    // Pure tap opens inside onClick (after pointerup) so touch synthetic click never leaks into the newly mounted drawer!
  };

  const handleBallClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (wasDraggedRef.current) {
      wasDraggedRef.current = false;
      return;
    }
    openDrawerAnimated();
  };

  const handleBallPointerCancel = () => {
    dragInfoRef.current = null;
    setDragPos(null);
    if (!hoveringRef.current) scheduleAutoTuck(peekMs);
  };

  const showFab = (forceShowBall || !prefs.basketBallHidden) && (basket.length > 0 || isJobRunning || isJobDone || Boolean(bundleErr));
  const isDraggingBall = dragPos !== null;
  const effectivePeeked = isPeeked || Boolean(forceBallPeek);

  const tuckOffset = Math.round(BALL_SIZE * 0.52);
  const dockedX =
    side === 'left'
      ? effectivePeeked
        ? 12
        : -tuckOffset
      : effectivePeeked
      ? viewport.w - BALL_SIZE - 12
      : viewport.w - BALL_SIZE + tuckOffset;
  const ballX = isDraggingBall ? dragPos.x : dockedX;
  const ballY = isDraggingBall ? dragPos.y : clampedTop;

  const ballStyle: React.CSSProperties = {
    position: 'fixed',
    left: 0,
    top: 0,
    width: BALL_SIZE,
    height: BALL_SIZE,
    transform: `translate3d(${Math.round(ballX)}px, ${Math.round(ballY)}px, 0) scale(${isDraggingBall ? 1.07 : 1})`,
    opacity: isDraggingBall || effectivePeeked ? 1 : 0.86,
    transition:
      isDraggingBall || isResizing
        ? 'none'
        : 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease, box-shadow 220ms ease',
    touchAction: 'none',
    willChange: 'transform',
  };

  const showProgressCard = isJobRunning || Boolean(bundleErr) || Boolean(lastResult);

  // Bidirectional Orb <-> Drawer transform-origin calculation from unscaled layout bounds + captured orb center
  const unscaledPanelW = drawerPanelRef.current?.offsetWidth;
  const panelW = unscaledPanelW && unscaledPanelW > 0 ? unscaledPanelW : Math.min(448, viewport.w);
  const panelLeft = Math.max(0, viewport.w - panelW);
  const fallbackBallCx =
    prefs.basketBallHidden && !forceShowBall
      ? viewport.w - 32
      : side === 'left'
      ? effectivePeeked
        ? 12 + BALL_SIZE / 2
        : BALL_SIZE * 0.24
      : effectivePeeked
      ? viewport.w - 12 - BALL_SIZE / 2
      : viewport.w - BALL_SIZE * 0.24;
  const fallbackBallCy = prefs.basketBallHidden && !forceShowBall ? 52 : clampedTop + BALL_SIZE / 2;
  const useCapturedCenter = showFab && lastBallCenterRef.current !== null;
  if (!showFab && lastBallCenterRef.current) lastBallCenterRef.current = null;
  const ballCx = useCapturedCenter && lastBallCenterRef.current ? lastBallCenterRef.current.x : fallbackBallCx;
  const ballCy = useCapturedCenter && lastBallCenterRef.current ? lastBallCenterRef.current.y : fallbackBallCy;
  const drawerOriginX = Math.round(ballCx - panelLeft);
  const drawerOriginY = Math.round(ballCy);
  const drawerExpanded = drawerStage === 'open';

  return (
    <>
      {/* Draggable Edge-Snapping Download Basket Floating Ball (z-[58] so always visible above mobile ReaderPane z-50!) */}
      {showFab && !open && (
        <button
          ref={ballBtnRef}
          type="button"
          data-tour="floating-basket-ball"
          style={ballStyle}
          onPointerDown={handleBallPointerDown}
          onPointerMove={handleBallPointerMove}
          onPointerUp={handleBallPointerUp}
          onPointerCancel={handleBallPointerCancel}
          onClick={handleBallClick}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') {
              hoveringRef.current = true;
              clearPeekTimer();
              setIsPeeked(true);
            }
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') {
              hoveringRef.current = false;
              if (!dragInfoRef.current) scheduleAutoTuck(peekMs);
            }
          }}
          className="no-print z-[58] rounded-full select-none cursor-grab active:cursor-grabbing bg-transparent p-0 border-0"
          title={`点击展开下载篮（已选 ${basket.length} 篇，可自由拖动吸边）`}
          aria-label={`下载篮（已选 ${basket.length} 篇）`}
        >
          <div
            className={`w-full h-full rounded-full flex items-center justify-center border-2 relative ${
              orbPop ? 'zt-orb-pop-in' : ''
            } ${
              isJobDone
                ? 'bg-emerald-600 border-emerald-200/80 text-white shadow-[0_8px_24px_rgba(5,150,105,0.42)]'
                : 'bg-[#1F1E1B] hover:bg-[#2F2D28] border-[#D3AF66]/55 text-white shadow-[0_8px_24px_rgba(31,30,27,0.34)]'
            }`}
          >
            {isJobRunning ? (
              <Loader2 className="w-5 h-5 animate-spin text-[#D3AF66]" />
            ) : isJobDone ? (
              <CheckCircle2 className="w-5 h-5 text-white" />
            ) : (
              <Package className="w-5 h-5 text-[#D3AF66]" />
            )}

            {/* Count / Progress Badge */}
            <span
              className={`absolute -top-1 ${
                side === 'left' ? '-right-1' : '-left-1'
              } min-w-[20px] h-[20px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center shadow-sm border border-white/80 ${
                isJobDone ? 'bg-white text-emerald-700' : 'bg-[#C3241E] text-white'
              }`}
            >
              {isJobRunning ? `${bundleProg?.done || 0}` : basket.length}
            </span>

            {/* Popped-out side label tooltip */}
            {effectivePeeked && !isDraggingBall && (
              <span
                className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
                  side === 'left' ? 'left-full ml-2' : 'right-full mr-2'
                } px-2.5 py-1 rounded-full bg-[#1F1E1B]/95 text-white text-[11px] font-medium whitespace-nowrap shadow-md border border-white/10`}
              >
                {isJobRunning
                  ? `打包中 ${bundleProg?.done || 0}/${bundleProg?.total || '?'}`
                  : isJobDone
                  ? lastResult?.output === 'pdf'
                    ? 'PDF 已就绪 · 点击保存'
                    : 'ZIP 已就绪 · 点击保存'
                  : `下载篮 (${basket.length})`}
              </span>
            )}
          </div>
        </button>
      )}

      {open && (
        <div
          onClick={() => {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - openedAtRef.current < 280) return;
            closeDrawerAnimated();
          }}
          style={{
            opacity: drawerExpanded ? 1 : 0,
            transition: 'opacity 260ms ease',
            pointerEvents: drawerStage === 'open' ? 'auto' : 'none',
          }}
          className="no-print fixed inset-0 z-[62] bg-black/40 backdrop-blur-[1px] flex justify-end overflow-hidden"
        >
          <div
            ref={drawerPanelRef}
            data-tour="basket-drawer-panel"
            onClick={(e) => e.stopPropagation()}
            onClickCapture={(e) => {
              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              if (now - openedAtRef.current < 280) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            style={{
              transformOrigin: `${drawerOriginX}px ${drawerOriginY}px`,
              transform: drawerExpanded ? 'scale(1)' : 'scale(0.08)',
              opacity: drawerExpanded ? 1 : 0,
              borderRadius: drawerExpanded ? '0px' : '999px',
              transition: drawerExpanded
                ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease, border-radius 320ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'transform 270ms cubic-bezier(0.32, 0, 0.67, 0), opacity 220ms ease, border-radius 270ms cubic-bezier(0.32, 0, 0.67, 0)',
              willChange: 'transform, opacity',
            }}
            className="w-full max-w-md bg-[#F7F6F2] h-full flex flex-col shadow-2xl overflow-hidden"
          >
            <div className="bg-white px-5 py-4 border-b border-[#EBE8E0] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-5 h-5 text-[#C3241E]" />
                <div>
                  <h2 className="font-serif-zt font-bold text-base">下载篮 · 本地极速打包</h2>
                  <p className="text-[11px] text-[#76736B]">已勾选 {basket.length} 篇 · 全程浏览器客户端生成，服务器不留存</p>
                </div>
              </div>
              <button data-tour="basket-drawer-close" onClick={closeDrawerAnimated} className="p-1.5 rounded-full hover:bg-[#F2F0EA] cursor-pointer" aria-label="收起下载篮">
                <X className="w-4 h-4" />
              </button>
            </div>

            {showProgressCard && (
              <div className="mx-4 mt-3 p-3.5 rounded-2xl bg-white border border-[#EBE8E0] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium min-w-0">
                    {isJobDone ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : bundleErr ? (
                      <AlertCircle className="w-4 h-4 text-[#C3241E] shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 animate-spin text-[#C3241E] shrink-0" />
                    )}
                    <span className="truncate">
                      {isJobDone && lastResult
                        ? `本地生成完成：${lastResult.filename}`
                        : bundleErr
                        ? `打包失败：${bundleErr}`
                        : bundleProg?.message || '正在客户端处理...'}
                    </span>
                  </div>
                  {!isJobRunning && (
                    <button
                      onClick={() => {
                        setLastResult(null);
                        setBundleErr('');
                      }}
                      className="text-[11px] text-[#76736B] hover:text-[#1F1E1B] cursor-pointer shrink-0"
                    >
                      关闭
                    </button>
                  )}
                </div>

                {isJobRunning && bundleProg && bundleProg.total > 0 && (
                  <div className="w-full h-1.5 bg-[#F2F0EA] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#C3241E] transition-all duration-150"
                      style={{ width: `${Math.min(100, Math.round((bundleProg.done / bundleProg.total) * 100))}%` }}
                    />
                  </div>
                )}

                {isJobDone && lastResult && (
                  <div className="pt-0.5 space-y-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        triggerDownload(
                          lastResult.blob,
                          lastResult.filename,
                          lastResult.output === 'pdf' ? 'application/pdf' : 'application/zip'
                        )
                      }
                      className="w-full py-2.5 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-xs transition cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        再次保存 {lastResult.output === 'pdf' ? 'PDF' : 'ZIP'} 文件
                        {lastResult.sizeBytes ? ` (${fmtSize(lastResult.sizeBytes)})` : ''}
                      </span>
                    </button>
                    <p className="text-[10px] text-[#8C887E] text-center">
                      已在客户端本地完成（耗时 {(lastResult.tookMs / 1000).toFixed(2)}s · 服务器 0 留存）
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {basket.length === 0 ? (
                <div className="text-center py-16 text-sm text-[#8C887E]">
                  <Package className="w-10 h-10 mx-auto mb-3 opacity-30" />
                  <p>下载篮空空如也</p>
                  <p className="text-xs mt-1">浏览文章、练笔帖或作文题时点击「+ 下载篮」即可本地打包</p>
                </div>
              ) : (
                basket.map((item, idx) => {
                  const cleanTitle = formatZhitiaoInlineTitle(item.title);
                  return (
                    <div
                      key={`${item.kind}:${item.id}`}
                      className="bg-white rounded-2xl p-3 border border-[#EBE8E0] flex items-center gap-3"
                    >
                      <span className="text-xs font-mono text-[#9B978E] w-5 text-center">{String(idx + 1).padStart(2, '0')}</span>
                      <div
                        className="flex-1 min-w-0 cursor-pointer"
                        onClick={() => {
                          onOpenItem({ kind: item.kind, id: item.id, title: cleanTitle });
                          closeDrawerAnimated();
                        }}
                      >
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F2F0EA] text-[#6E6B64] shrink-0">
                            {item.kind === 'post' ? '练笔' : item.kind === 'topic' ? '作文题' : '文章'}
                          </span>
                          <p className="text-sm font-medium truncate">{cleanTitle}</p>
                        </div>
                        {item.subtitle && <p className="text-xs text-[#76736B] truncate">{item.subtitle}</p>}
                      </div>
                      <button
                        onClick={() => onRemove(item)}
                        className="p-1.5 rounded-lg text-[#9B978E] hover:text-[#C3241E] hover:bg-[#FCEAEA] cursor-pointer"
                        title="移出"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {basket.length > 0 && (
              <div data-tour="basket-format-panel" className="bg-white border-t border-[#EBE8E0] p-4 space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label className="flex items-center gap-2 cursor-pointer select-none text-[#4F4D47] font-medium">
                      <input
                        type="checkbox"
                        checked={includeImages}
                        onChange={(e) => setIncludeImages(e.target.checked)}
                        className="accent-[#C3241E] rounded"
                      />
                      包含文章配图（适合完全离线阅读）
                    </label>
                    <button onClick={onClear} className="text-[#8C887E] hover:text-[#C3241E] cursor-pointer">
                      清空篮子
                    </button>
                  </div>
                  <p className="text-[10px] text-[#9A968C] leading-snug pl-5">
                    {includeImages
                      ? '已开启并发内嵌配图，PDF 与 ZIP 离线包均完整包含插图。'
                      : '极速模式：跳过外链图片下载，毫秒级生成纯享排版文档。'}
                  </p>
                </div>

                {statusMsg && <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-1.5 rounded-lg">{statusMsg}</p>}

                {/* Selectable Formats for Client ZIP Bundle */}
                <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] flex-wrap">
                    <span className="font-medium text-[#4F4D47]">选择打包格式（可多选）</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onUpdatePrefs({ ...prefs, basketFormats: ['pdf'] })}
                        className="text-[#C3241E] hover:underline font-medium cursor-pointer"
                      >
                        仅选 PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdatePrefs({ ...prefs, basketFormats: ['mp3'] })}
                        className="text-[#9A6E1C] hover:underline font-medium cursor-pointer"
                      >
                        仅选听书
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdatePrefs({ ...prefs, basketFormats: ['pdf', 'mp3', 'md', 'html', 'txt'] })}
                        className="text-[#76736B] hover:text-[#1F1E1B] cursor-pointer"
                      >
                        全选
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {(
                      [
                        ['pdf', 'PDF'],
                        ['mp3', '听书MP3'],
                        ['md', 'MD'],
                        ['html', 'HTML'],
                        ['txt', 'TXT'],
                      ] as Array<[BasketFormat, string]>
                    ).map(([fmt, label]) => {
                      const active = selectedFormats.includes(fmt);
                      return (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => toggleFormat(fmt)}
                          className={`py-1.5 px-1 rounded-lg text-[11px] font-medium border cursor-pointer transition whitespace-nowrap ${
                            active
                              ? fmt === 'mp3'
                                ? 'bg-[#FAF5E8] border-[#B87D14] text-[#8A6118]'
                                : 'bg-[#FCEAEA] border-[#C3241E] text-[#C3241E]'
                              : 'bg-white border-[#E5E1D6] text-[#6E6B64] hover:border-[#C3241E]/40'
                          }`}
                        >
                          {active ? '✓ ' : ''}
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {selectedFormats.includes('mp3') && (
                    <p className="text-[10px] text-[#8A6118] leading-snug">
                      已含听书音频：自动下载附带官方真人精读 MP3 的文章（无官方录音篇目自动跳过）。
                    </p>
                  )}
                </div>

                {/* Direct Single-File Client Downloads */}
                <div className="grid grid-cols-5 gap-1.5">
                  <button
                    disabled={busy}
                    onClick={() => handleLocalBundle('pdf')}
                    className="py-2.5 px-1 rounded-xl bg-[#FCEAEA] hover:bg-[#F7D4D3] text-[#C3241E] text-[11px] font-semibold flex flex-col items-center gap-1 cursor-pointer transition whitespace-nowrap"
                    title="在浏览器本地将下载篮合并为单个真实排版 .pdf 直接下载"
                  >
                    <FileText className="w-4 h-4 text-[#C3241E]" />
                    仅下 PDF
                  </button>
                  <button
                    disabled={busy}
                    onClick={handleOnlyAudio}
                    className="py-2.5 px-1 rounded-xl bg-[#FAF5E8] hover:bg-[#F3E7C8] text-[#8A6118] text-[11px] font-semibold flex flex-col items-center gap-1 cursor-pointer transition whitespace-nowrap"
                    title="单篇直接保存 MP3，多篇自动客户端打包音频 ZIP"
                  >
                    <Headphones className="w-4 h-4 text-[#B87D14]" />
                    仅下听书
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('html')}
                    className="py-2.5 px-1 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-[11px] font-medium flex flex-col items-center gap-1 cursor-pointer transition whitespace-nowrap"
                  >
                    <FileCode className="w-4 h-4 text-[#C3241E]" />
                    合辑 HTML
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('md')}
                    className="py-2.5 px-1 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-[11px] font-medium flex flex-col items-center gap-1 cursor-pointer transition whitespace-nowrap"
                  >
                    <FileText className="w-4 h-4 text-[#1D7FA8]" />
                    合辑 MD
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('txt')}
                    className="py-2.5 px-1 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-[11px] font-medium flex flex-col items-center gap-1 cursor-pointer transition whitespace-nowrap"
                  >
                    <FileText className="w-4 h-4 text-[#76736B]" />
                    合辑 TXT
                  </button>
                </div>

                {allowBatchZip ? (
                  <button
                    disabled={busy}
                    onClick={() => handleLocalBundle('zip')}
                    className="w-full py-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer transition"
                  >
                    <FolderArchive className="w-4 h-4" />
                    按所选格式本地打包 ZIP（{selectedFormats.map((f) => (f === 'mp3' ? 'MP3' : f.toUpperCase())).join(' + ')}）
                  </button>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('pdf')}
                    className="w-full py-2.5 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-4 h-4 text-[#7C5B19]" />
                    打开浏览器打印小册子
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
