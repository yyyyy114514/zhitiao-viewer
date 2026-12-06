import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Download,
  Image as ImageIcon,
  Loader2,
  SlidersHorizontal,
  ArrowLeft,
  CheckCircle2,
  Smartphone,
  Monitor,
  ZoomIn,
  ZoomOut,
  Share2,
  CornerRightDown,
} from 'lucide-react';
import type { PaperTheme } from '../../types';
import { saveFilename, triggerDownload, type ExportEntry } from '../../lib/clientExport';
import {
  applyCloudFont,
  CLOUD_FONTS,
  getCachedFontsMap,
  type CachedFontMeta,
  type CloudFontId,
  type FontDownloadProgress,
} from '../../lib/cloudFonts';
import {
  generateImagePages,
  IMAGE_EXPORT_PRESETS,
  parseEntryToImageDoc,
  preloadDocImages,
  renderEntryToCanvas,
  type CanvasRenderMetrics,
  type GeneratedImagePage,
  type ImageExportColumns,
  type ImageExportDensity,
  type ImageExportFormat,
  type ImageExportImageMode,
  type ImageExportOptions,
  type ImageExportPadding,
  type ImageExportTheme,
  type ImageExportWrapOverflow,
} from '../../lib/imageExport';

interface Props {
  open: boolean;
  entry: ExportEntry | null;
  initialTheme: PaperTheme;
  initialFontId: CloudFontId;
  cachedFonts?: Record<string, CachedFontMeta>;
  onFontsUpdated?: () => void;
  onClose: () => void;
}

function mapPaperTheme(th: PaperTheme): ImageExportTheme {
  if (th === 'dark') return 'ink';
  if (th === 'parchment') return 'parchment';
  return 'paper';
}

function fmtSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function clampWidth(val: number): number {
  if (!Number.isFinite(val)) return 1920;
  return Math.max(480, Math.min(3840, Math.round(val)));
}

function clampWrapHeight(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.max(540, Math.min(3000, Math.round(val)));
}

function revokePages(pages: GeneratedImagePage[]) {
  pages.forEach((p) => {
    if (p.blobUrl) {
      try {
        URL.revokeObjectURL(p.blobUrl);
      } catch {}
    }
  });
}

export const ArticleImageModal: React.FC<Props> = ({
  open,
  entry,
  initialTheme,
  initialFontId,
  cachedFonts,
  onFontsUpdated,
  onClose,
}) => {
  // Default to Classroom 1080P Height-Wrapped 3-Column + High-Quality JPG (always mobile long-press safe!)
  const [opts, setOpts] = useState<ImageExportOptions>(() => ({
    preset: 'board',
    theme: mapPaperTheme(initialTheme),
    fontId: initialFontId || 'system',
    width: 1920,
    columns: 3,
    wrapHeight: 1080,
    wrapOverflow: 'screens',
    density: 'high',
    imageMode: 'compact',
    fontSize: 21,
    lineHeight: 1.58,
    padding: 'compact',
    showMeta: true,
    showFooter: true,
    footerNote: '纸条阅览器 · 沉浸阅读与摘录',
    format: 'jpg',
  }));

  const [widthInput, setWidthInput] = useState('1920');
  const [wrapInput, setWrapInput] = useState('1080');
  const [zoomFull, setZoomFull] = useState(false);

  const [mode, setMode] = useState<'preview' | 'result'>('preview');
  const [loadingImgs, setLoadingImgs] = useState(false);
  const [loadedMap, setLoadedMap] = useState<Map<string, HTMLImageElement>>(() => new Map());
  const [localCached, setLocalCached] = useState<Record<string, CachedFontMeta>>(() => cachedFonts || {});
  const [fontTick, setFontTick] = useState(0);
  const [fontProgress, setFontProgress] = useState<FontDownloadProgress | null>(null);
  const [metrics, setMetrics] = useState<CanvasRenderMetrics | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generatedPages, setGeneratedPages] = useState<GeneratedImagePage[]>([]);
  const [errMsg, setErrMsg] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pagesRef = useRef<GeneratedImagePage[]>([]);

  const parsedDoc = useMemo(() => (entry ? parseEntryToImageDoc(entry) : null), [entry]);

  useEffect(() => {
    pagesRef.current = generatedPages;
  }, [generatedPages]);

  const dlTimersRef = useRef<number[]>([]);

  const clearDownloadTimers = () => {
    for (const id of dlTimersRef.current) window.clearTimeout(id);
    dlTimersRef.current = [];
  };

  useEffect(() => {
    return () => {
      clearDownloadTimers();
      revokePages(pagesRef.current);
    };
  }, []);

  useEffect(() => {
    if (cachedFonts) setLocalCached(cachedFonts);
  }, [cachedFonts]);

  useEffect(() => {
    setWidthInput(String(opts.width));
  }, [opts.width]);

  useEffect(() => {
    setWrapInput(opts.wrapHeight > 0 ? String(opts.wrapHeight) : '');
  }, [opts.wrapHeight]);

  // Reset modal state whenever opened with a new entry
  useEffect(() => {
    if (!open || !entry) {
      clearDownloadTimers();
      return;
    }
    setMode('preview');
    setGeneratedPages((prev) => {
      revokePages(prev);
      return [];
    });
    setErrMsg('');
    setZoomFull(false);
    setLoadingImgs(false);
    setLoadedMap(new Map());
    setOpts((prev) => ({
      ...prev,
      theme: mapPaperTheme(initialTheme),
      fontId: initialFontId || 'system',
    }));
    getCachedFontsMap().then(setLocalCached).catch(() => {});
  }, [open, entry, initialTheme, initialFontId]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Preload safe CORS-clean images for canvas whenever entry or imageMode changes
  useEffect(() => {
    if (!open || !parsedDoc || opts.imageMode === 'none' || !parsedDoc.imageUrls.length) {
      setLoadingImgs(false);
      setLoadedMap(new Map());
      return;
    }
    let alive = true;
    setLoadingImgs(true);
    preloadDocImages(parsedDoc.imageUrls)
      .then((map) => {
        if (alive) setLoadedMap(map);
      })
      .finally(() => {
        if (alive) setLoadingImgs(false);
      });
    return () => {
      alive = false;
    };
  }, [open, parsedDoc, opts.imageMode]);

  // Ensure selected cloud font is 100% downloaded & cached before live redraw
  useEffect(() => {
    if (!open) return;
    let alive = true;
    if (opts.fontId === 'system') {
      setFontProgress(null);
      setFontTick((t) => t + 1);
      return;
    }
    applyCloudFont(opts.fontId, (p) => {
      if (alive) setFontProgress(p);
    })
      .then((res) => {
        if (!alive) return;
        if (res.ok) {
          getCachedFontsMap().then((m) => {
            if (alive) setLocalCached(m);
          });
          onFontsUpdated?.();
        } else {
          setErrMsg(res.message);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) {
          setFontProgress(null);
          setFontTick((t) => t + 1);
        }
      });
    return () => {
      alive = false;
    };
  }, [open, opts.fontId]);

  // Live real-time Canvas redraw whenever any parameter changes
  useEffect(() => {
    if (!open || mode !== 'preview' || !parsedDoc || !canvasRef.current) return;
    const id = requestAnimationFrame(() => {
      if (!canvasRef.current) return;
      try {
        const m = renderEntryToCanvas(canvasRef.current, parsedDoc, opts, loadedMap);
        setMetrics(m);
        setErrMsg('');
      } catch (e: any) {
        setErrMsg(e?.message || '画布渲染失败');
      }
    });
    return () => cancelAnimationFrame(id);
  }, [open, mode, parsedDoc, opts, loadedMap, fontTick]);

  if (!open || !parsedDoc) return null;

  const commitWidthInput = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      setWidthInput(String(opts.width));
      return;
    }
    const clamped = clampWidth(n);
    setWidthInput(String(clamped));
    setOpts((p) => ({ ...p, preset: 'custom', width: clamped }));
  };

  const commitWrapInput = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '0') {
      setWrapInput('');
      setOpts((p) => ({ ...p, preset: 'custom', wrapHeight: 0 }));
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setWrapInput(opts.wrapHeight > 0 ? String(opts.wrapHeight) : '');
      return;
    }
    const clamped = clampWrapHeight(n);
    setWrapInput(clamped > 0 ? String(clamped) : '');
    setOpts((p) => ({ ...p, preset: 'custom', wrapHeight: clamped }));
  };

  const handleGenerate = async () => {
    if (generating || Boolean(fontProgress)) return;
    setGenerating(true);
    setErrMsg('');
    try {
      const { pages, metrics: m } = await generateImagePages(parsedDoc, opts, loadedMap);
      if (!pages.length || !pages[0].safeImgSrc) {
        throw new Error('图片编码失败，请尝试切换 JPG 格式后重试');
      }
      setGeneratedPages((prev) => {
        revokePages(prev);
        return pages;
      });
      setMetrics(m);
      setMode('result');
    } catch (e: any) {
      setErrMsg(e?.message || '生成图片失败，请重试');
    } finally {
      setGenerating(false);
    }
  };

  const downloadPage = (page: GeneratedImagePage, total: number) => {
    const ext = opts.format === 'jpg' ? 'jpg' : 'png';
    const mime = opts.format === 'jpg' ? 'image/jpeg' : 'image/png';
    const baseName = total > 1 ? `${parsedDoc.title}_第${page.index}屏` : parsedDoc.title;
    const filename = saveFilename(baseName, ext);
    if (page.blob) {
      triggerDownload(page.blob, filename, mime);
    } else if (page.dataUrl) {
      const a = document.createElement('a');
      a.href = page.dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  };

  const handleDownloadAll = () => {
    clearDownloadTimers();
    const total = generatedPages.length;
    generatedPages.forEach((pg, idx) => {
      const tid = window.setTimeout(() => {
        downloadPage(pg, total);
      }, idx * 220);
      dlTimersRef.current.push(tid);
    });
  };

  const canNativeShareFiles = (() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || !generatedPages.length) return false;
    const first = generatedPages[0];
    if (!first.blob || typeof File === 'undefined') return false;
    try {
      const mime = opts.format === 'jpg' ? 'image/jpeg' : 'image/png';
      const f = new File([first.blob], 'preview.' + opts.format, { type: mime });
      return typeof (navigator as any).canShare === 'function' ? Boolean((navigator as any).canShare({ files: [f] })) : false;
    } catch {
      return false;
    }
  })();

  const handleNativeShare = async () => {
    if (!generatedPages.length) return;
    const ext = opts.format === 'jpg' ? 'jpg' : 'png';
    const mime = opts.format === 'jpg' ? 'image/jpeg' : 'image/png';
    const files = generatedPages
      .filter((p) => Boolean(p.blob))
      .map((p) => {
        const baseName = generatedPages.length > 1 ? `${parsedDoc.title}_第${p.index}屏` : parsedDoc.title;
        return new File([p.blob!], saveFilename(baseName, ext), { type: mime });
      });
    if (!files.length) return;
    try {
      await (navigator as any).share({ files, title: parsedDoc.title });
    } catch {
      // User dismissed share sheet
    }
  };

  const totalBytes = generatedPages.reduce((sum, p) => sum + (p.blob?.size || 0), 0);

  return (
    <div
      onClick={onClose}
      className="no-print fixed inset-0 z-[65] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#FAF9F6] text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl w-full max-w-6xl h-[93dvh] sm:max-h-[92vh] overflow-hidden flex flex-col shadow-2xl border border-[#EBE8E0]"
      >
        {/* Top Modal Header */}
        <div className="px-5 py-3 bg-white border-b border-[#EBE8E0] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {mode === 'result' && (
              <button
                onClick={() => setMode('preview')}
                className="px-2.5 py-1 rounded-full bg-[#F2F0EA] hover:bg-[#E7E3D9] text-xs font-medium flex items-center gap-1 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 调参
              </button>
            )}
            <ImageIcon className="w-4 h-4 text-[#C3241E] shrink-0" />
            <span className="font-serif-zt font-bold text-base truncate">
              {mode === 'result' ? '图片已生成' : '导出为图片'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setZoomFull((v) => !v)}
              className="hidden sm:flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F2F0EA] hover:bg-[#E7E3D9] text-[11px] font-medium text-[#4A4842] cursor-pointer"
              title="切换预览缩放比例"
            >
              {zoomFull ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
              {zoomFull ? '适应窗口' : '原大查看'}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-[#F2F0EA] text-[#6E6B64] cursor-pointer shrink-0"
              aria-label="关闭图片导出"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* ==================== MODE A: LIVE PREVIEW + PARAMETER TUNING ==================== */}
        {mode === 'preview' ? (
          <div className="flex-1 min-h-0 flex flex-col md:grid md:grid-cols-[1fr_372px] overflow-hidden">
            {/* Left / Top: Scrollable Real-Time Canvas Preview */}
            <div className="bg-[#EAE6DC] relative flex flex-col min-h-0 max-h-[38dvh] md:max-h-none border-b md:border-b-0 md:border-r border-[#DFD9CC]">
              <div className="px-4 py-2 bg-[#F2EFE8]/95 border-b border-[#E2DDD0] flex items-center justify-between gap-2 text-[11px] text-[#6E6B64] shrink-0">
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <span className="truncate">
                    {metrics
                      ? metrics.wrapHeight > 0 && metrics.wrapOverflow === 'slides'
                        ? `${metrics.columns}栏 · 定高 ${metrics.wrapHeight}px · 分 ${metrics.pageCount} 屏课件`
                        : metrics.wrapHeight > 0 && metrics.wrapOverflow === 'horizontal'
                        ? `高 ${metrics.logicalHeight}px 横卷 · 自动扩至 ${metrics.totalColumns} 栏`
                        : metrics.wrapHeight > 0
                        ? `${metrics.columns}栏 · 限高 ${metrics.wrapHeight}px · 共 ${metrics.screenCount} 屏`
                        : `不限高均分 · ${metrics.columns}栏`
                      : '实时预览'}
                  </span>
                </span>
                <span className="font-mono whitespace-nowrap shrink-0">
                  {fontProgress
                    ? `下载字体 ${fontProgress.percent}%`
                    : loadingImgs
                    ? '加载配图...'
                    : metrics
                    ? `${metrics.pixelWidth} × ${metrics.pixelHeight}${metrics.pageCount > 1 ? ` × ${metrics.pageCount}张` : ''}`
                    : ''}
                </span>
              </div>

              <div className={`flex-1 overflow-auto p-3 sm:p-5 flex ${zoomFull || opts.wrapOverflow === 'horizontal' ? 'justify-start' : 'justify-center'} items-start`}>
                <canvas
                  ref={canvasRef}
                  className={
                    zoomFull
                      ? 'h-auto rounded-xl shadow-lg block bg-white shrink-0'
                      : opts.wrapOverflow === 'horizontal' && metrics && metrics.logicalWidth > 2200
                      ? 'h-auto rounded-xl shadow-lg block bg-white shrink-0'
                      : 'max-w-full w-full h-auto rounded-xl shadow-lg block bg-white'
                  }
                  style={
                    zoomFull && metrics
                      ? { width: `${metrics.logicalWidth}px` }
                      : opts.wrapOverflow === 'horizontal' && metrics && metrics.logicalWidth > 2200
                      ? { height: '540px', width: 'auto' }
                      : undefined
                  }
                />
              </div>
            </div>

            {/* Right / Bottom: Parameter Controls */}
            <div className="flex-1 md:flex-none flex flex-col min-h-0 bg-white">
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                {/* 1. Device / Scenario Presets (6 Updated Presets) */}
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
                    <Monitor className="w-3.5 h-3.5 text-[#C3241E]" />
                    <span>教室大屏 / PC / 手机预设</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {IMAGE_EXPORT_PRESETS.map((pr) => {
                      const active = opts.preset === pr.id;
                      return (
                        <button
                          key={pr.id}
                          onClick={() => setOpts((p) => ({ ...p, ...pr.patch }))}
                          className={`p-2 rounded-xl border text-left cursor-pointer transition ${
                            active
                              ? 'bg-[#FCEAEA]/70 border-[#C3241E] text-[#9C1E19]'
                              : 'bg-[#FAF9F6] border-[#EBE8E0] text-[#3A3833] hover:border-[#D5CFC0]'
                          }`}
                        >
                          <p className="text-[11px] font-bold leading-tight">{pr.label}</p>
                          <p className="text-[10px] opacity-70 mt-0.5 truncate">{pr.shortDesc}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Height-Driven Multi-Column Wrap */}
                <div className="space-y-2 pt-2 border-t border-[#F0EDE6] bg-[#FAF8F3] -mx-1 px-3 py-2.5 rounded-2xl border border-[#EFE7D8]">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-[#9C1E19] flex items-center gap-1">
                      <CornerRightDown className="w-3.5 h-3.5 text-[#C3241E]" /> 分栏折行限高
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={3000}
                        step={20}
                        value={wrapInput}
                        placeholder="不限"
                        onChange={(e) => {
                          const v = e.target.value;
                          setWrapInput(v);
                          if (!v.trim() || v.trim() === '0') {
                            setOpts((p) => ({ ...p, preset: 'custom', wrapHeight: 0 }));
                            return;
                          }
                          const n = Number(v);
                          if (Number.isFinite(n) && n >= 540 && n <= 3000) {
                            setOpts((p) => ({ ...p, preset: 'custom', wrapHeight: Math.round(n) }));
                          }
                        }}
                        onBlur={() => commitWrapInput(wrapInput)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitWrapInput(wrapInput);
                        }}
                        aria-label="分栏折行限高像素"
                        className="w-18 px-2 py-0.5 rounded-lg bg-white border border-[#E5DEC9] text-xs font-mono text-right focus:outline-none focus:border-[#C3241E]"
                      />
                      <span className="text-[10px] text-[#76736B]">px</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1">
                    {([
                      [1080, '1080P'],
                      [1440, '2K屏'],
                      [960, 'PC屏'],
                      [0, '不限高'],
                    ] as Array<[number, string]>).map(([hVal, lb]) => (
                      <button
                        key={hVal}
                        onClick={() => setOpts((p) => ({ ...p, preset: 'custom', wrapHeight: hVal }))}
                        className={`py-1 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                          opts.wrapHeight === hVal
                            ? 'bg-[#C3241E] text-white'
                            : 'bg-white border border-[#E7E1D3] text-[#5E5B54] hover:border-[#C3241E]/40'
                        }`}
                      >
                        {lb}
                      </button>
                    ))}
                  </div>

                  {opts.wrapHeight > 0 && (
                    <div className="space-y-1 pt-1">
                      <span className="text-[10px] text-[#7A7165] block">超限续排方式</span>
                      <div className="grid grid-cols-3 gap-1">
                        {([
                          ['screens', '向下分屏续排'],
                          ['slides', '16:9 课件多图'],
                          ['horizontal', '向右横向扩栏'],
                        ] as Array<[ImageExportWrapOverflow, string]>).map(([ov, lb]) => (
                          <button
                            key={ov}
                            onClick={() => setOpts((p) => ({ ...p, preset: 'custom', wrapOverflow: ov }))}
                            className={`py-1 px-1 rounded-lg text-[10px] font-medium cursor-pointer transition whitespace-nowrap ${
                              opts.wrapOverflow === ov
                                ? 'bg-[#1F1E1B] text-white'
                                : 'bg-white border border-[#E7E1D3] text-[#4E4C46]'
                            }`}
                          >
                            {lb}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. Custom Canvas Width (Slider + Direct Numeric Input) */}
                <div className="space-y-1.5 pt-2 border-t border-[#F0EDE6]">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-[#4A4842] flex items-center gap-1">
                      <SlidersHorizontal className="w-3 h-3 text-[#C3241E]" /> 自定义图片宽度
                    </label>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={480}
                        max={3840}
                        step={10}
                        value={widthInput}
                        onChange={(e) => {
                          const v = e.target.value;
                          setWidthInput(v);
                          const n = Number(v);
                          if (Number.isFinite(n) && n >= 480 && n <= 3840) {
                            setOpts((p) => ({ ...p, preset: 'custom', width: Math.round(n) }));
                          }
                        }}
                        onBlur={() => commitWidthInput(widthInput)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitWidthInput(widthInput);
                        }}
                        aria-label="自定义图片宽度像素"
                        className="w-20 px-2 py-1 rounded-lg bg-[#F7F6F2] border border-[#E5E1D6] text-xs font-mono text-right focus:outline-none focus:border-[#C3241E]"
                      />
                      <span className="text-[11px] text-[#76736B]">px</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={480}
                    max={3840}
                    step={20}
                    value={opts.width}
                    onChange={(e) => setOpts((p) => ({ ...p, preset: 'custom', width: Number(e.target.value) }))}
                    className="w-full accent-[#C3241E] cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-[#9A968C] font-mono">
                    <span>480</span>
                    <span>1080</span>
                    <span>1920</span>
                    <span>2560</span>
                    <span>3840</span>
                  </div>
                </div>

                {/* 4. Columns (1-4) & Information Density */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[#76736B] block">排版分栏</label>
                    <div className="flex gap-1">
                      {([1, 2, 3, 4] as ImageExportColumns[]).map((col) => (
                        <button
                          key={col}
                          onClick={() => setOpts((p) => ({ ...p, preset: 'custom', columns: col }))}
                          className={`flex-1 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                            opts.columns === col ? 'bg-[#1F1E1B] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                          }`}
                        >
                          {col}栏
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[#76736B] block">信息密度</label>
                    <div className="flex gap-1">
                      {([
                        ['high', '高密'],
                        ['normal', '标准'],
                        ['loose', '宽松'],
                      ] as Array<[ImageExportDensity, string]>).map(([d, lb]) => (
                        <button
                          key={d}
                          onClick={() => setOpts((p) => ({ ...p, preset: 'custom', density: d }))}
                          className={`flex-1 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                            opts.density === d ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                          }`}
                        >
                          {lb}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 5. Inline Images Mode */}
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-[#76736B] block">文章配图策略</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {([
                      ['compact', '紧凑缩略'],
                      ['normal', '标准配图'],
                      ['none', '纯文字无图'],
                    ] as Array<[ImageExportImageMode, string]>).map(([im, lb]) => (
                      <button
                        key={im}
                        onClick={() => setOpts((p) => ({ ...p, imageMode: im }))}
                        className={`py-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition ${
                          opts.imageMode === im ? 'bg-[#FCEAEA] text-[#C3241E] border border-[#C3241E]/40' : 'bg-[#F2F0EA] text-[#5E5B54]'
                        }`}
                      >
                        {lb}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 6. Theme & Font (11 Curated Fonts with Full Pre-Download) */}
                <div className="space-y-1.5 pt-2 border-t border-[#F0EDE6]">
                  <label className="text-[11px] font-medium text-[#76736B] block">纸张主题</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['paper', '暖白宣纸', 'bg-[#FBF8F1] text-[#1F1E1B] border-[#E5DEC9]'],
                      ['parchment', '护眼羊皮', 'bg-[#F3E9D2] text-[#2E261B] border-[#DCCBA6]'],
                      ['crimson', '朱砂藏红', 'bg-[#321413] text-[#F8F1E4] border-[#542321]'],
                      ['ink', '墨夜鎏金', 'bg-[#1B1D22] text-[#EAE6DD] border-[#343842]'],
                    ] as Array<[ImageExportTheme, string, string]>).map(([k, label, cls]) => (
                      <button
                        key={k}
                        onClick={() => setOpts((p) => ({ ...p, theme: k }))}
                        className={`py-1.5 px-2.5 rounded-xl text-xs font-medium border cursor-pointer transition ${cls} ${
                          opts.theme === k ? 'ring-2 ring-[#C3241E] ring-offset-1' : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <label className="font-medium text-[#76736B]">排版字体</label>
                    {fontProgress && (
                      <span className="text-[#C3241E] font-mono">{fontProgress.percent}%</span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-0.5">
                    {CLOUD_FONTS.map((f) => {
                      const ready = f.id === 'system' || Boolean(localCached[f.id]);
                      const isDl = fontProgress?.fontId === f.id;
                      return (
                        <button
                          key={f.id}
                          disabled={Boolean(fontProgress && !isDl)}
                          onClick={() => setOpts((p) => ({ ...p, fontId: f.id }))}
                          className={`px-2 py-1 rounded-lg text-[11px] cursor-pointer transition flex items-center gap-1 disabled:opacity-45 ${
                            opts.fontId === f.id
                              ? 'bg-[#C3241E] text-white font-medium'
                              : 'bg-[#F2F0EA] text-[#4E4C46] hover:bg-[#E7E3D9]'
                          }`}
                        >
                          {isDl ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <span className="opacity-70 text-[10px]">{ready ? '✓' : '⬇'}</span>
                          )}
                          <span>{f.name}</span>
                        </button>
                      );
                    })}
                  </div>
                  {fontProgress && (
                    <div className="h-1.5 rounded-full bg-[#F2F0EA] overflow-hidden">
                      <div
                        className="h-full bg-[#C3241E] transition-all duration-150"
                        style={{ width: `${fontProgress.percent}%` }}
                      />
                    </div>
                  )}
                </div>

                {/* 7. Font Size, Line Height & Padding */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[#76736B]">正文字号</span>
                    <span className="font-mono text-[#1F1E1B]">{opts.fontSize} px</span>
                  </div>
                  <input
                    type="range"
                    min={16}
                    max={36}
                    step={1}
                    value={opts.fontSize}
                    onChange={(e) => setOpts((p) => ({ ...p, preset: 'custom', fontSize: Number(e.target.value) }))}
                    className="w-full accent-[#C3241E] cursor-pointer"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[#76736B] block">段落行距</label>
                    <div className="flex gap-1">
                      {([
                        [1.5, '紧'],
                        [1.58, '大屏'],
                        [1.68, '适'],
                        [1.85, '宽'],
                      ] as Array<[number, string]>).map(([lh, lb]) => (
                        <button
                          key={lh}
                          onClick={() => setOpts((p) => ({ ...p, lineHeight: lh }))}
                          className={`flex-1 py-1 rounded-lg text-[10px] cursor-pointer ${
                            Math.abs(opts.lineHeight - lh) < 0.03
                              ? 'bg-[#C3241E] text-white font-medium'
                              : 'bg-[#F2F0EA] text-[#5E5B54]'
                          }`}
                        >
                          {lb}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-[#76736B] block">四周留白</label>
                    <div className="flex gap-1">
                      {([
                        ['compact', '紧'],
                        ['normal', '中'],
                        ['wide', '大'],
                      ] as Array<[ImageExportPadding, string]>).map(([pd, lb]) => (
                        <button
                          key={pd}
                          onClick={() => setOpts((p) => ({ ...p, padding: pd }))}
                          className={`flex-1 py-1 rounded-lg text-[11px] cursor-pointer ${
                            opts.padding === pd ? 'bg-[#C3241E] text-white font-medium' : 'bg-[#F2F0EA] text-[#5E5B54]'
                          }`}
                        >
                          {lb}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 8. Element Toggles & Format */}
                <div className="space-y-2 pt-2 border-t border-[#F0EDE6] text-xs">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-[#4A4842]">显示分类标签与作者信息</span>
                    <input
                      type="checkbox"
                      checked={opts.showMeta}
                      onChange={(e) => setOpts((p) => ({ ...p, showMeta: e.target.checked }))}
                      className="accent-[#C3241E] w-4 h-4 cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-[#4A4842]">显示底部署名与纸条印章</span>
                    <input
                      type="checkbox"
                      checked={opts.showFooter}
                      onChange={(e) => setOpts((p) => ({ ...p, showFooter: e.target.checked }))}
                      className="accent-[#C3241E] w-4 h-4 cursor-pointer"
                    />
                  </label>
                </div>

                {opts.showFooter && (
                  <input
                    value={opts.footerNote}
                    onChange={(e) => setOpts((p) => ({ ...p, footerNote: e.target.value }))}
                    placeholder="纸条阅览器 · 沉浸阅读与摘录"
                    className="w-full px-3 py-1.5 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs focus:outline-none focus:border-[#C3241E]"
                  />
                )}

                <div className="grid grid-cols-2 gap-2">
                  {([
                    ['jpg', '高清 JPG'],
                    ['png', '无损 PNG'],
                  ] as Array<[ImageExportFormat, string]>).map(([fmt, label]) => (
                    <button
                      key={fmt}
                      onClick={() => setOpts((p) => ({ ...p, format: fmt }))}
                      className={`py-1.5 px-2 rounded-xl text-[11px] font-medium cursor-pointer transition ${
                        opts.format === fmt ? 'bg-[#FCEAEA] text-[#C3241E] border border-[#C3241E]/40' : 'bg-[#F2F0EA] text-[#5E5B54]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {errMsg && <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-2 rounded-xl">{errMsg}</p>}
              </div>

              {/* Sticky Generate Button */}
              <div className="p-4 border-t border-[#EBE8E0] bg-white pb-safe shrink-0">
                <button
                  onClick={handleGenerate}
                  disabled={generating || loadingImgs || Boolean(fontProgress)}
                  className="w-full py-2.5 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-60 text-white text-sm font-medium flex items-center justify-center gap-2 shadow-sm cursor-pointer transition"
                >
                  {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                  {generating
                    ? '正在客户端生成...'
                    : fontProgress
                    ? `等待字体完整下载 (${fontProgress.percent}%)`
                    : opts.wrapHeight > 0 && opts.wrapOverflow === 'slides' && metrics && metrics.pageCount > 1
                    ? `生成全部 ${metrics.pageCount} 张 16:9 课件图`
                    : '生成图片'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* ==================== MODE B: GENERATED IMAGE RESULT + MOBILE LONG-PRESS SAVE ==================== */
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#EAE6DC]">
            <div className="px-4 py-2.5 bg-emerald-50 border-b border-emerald-200/80 flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-2 text-xs text-emerald-800 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="font-medium">
                  已在本机完整生成
                  {generatedPages.length > 1 ? `（共 ${generatedPages.length} 屏）` : ''}
                  {metrics ? ` · ${metrics.pixelWidth} × ${metrics.pixelHeight} px` : ''}
                  {totalBytes ? ` · ${fmtSize(totalBytes)}` : ''}
                </span>
              </div>
              <span className="text-[11px] text-emerald-700 flex items-center gap-1 whitespace-nowrap">
                <Smartphone className="w-3.5 h-3.5 shrink-0" />
                手机端可直接长按下方图片保存至相册
              </span>
            </div>

            <div className={`flex-1 overflow-auto p-4 sm:p-6 flex flex-col ${zoomFull ? 'items-start' : 'items-center'} gap-4`}>
              {generatedPages.map((pg) => (
                <div key={pg.index} className={zoomFull ? 'shrink-0' : 'w-full flex flex-col items-center gap-2'}>
                  {generatedPages.length > 1 && (
                    <div className="flex items-center justify-between w-full max-w-5xl text-xs text-[#6E6B64] px-1">
                      <span>
                        第 {pg.index} / {generatedPages.length} 屏（{pg.pixelWidth} × {pg.pixelHeight} px · {fmtSize(pg.blob?.size || 0)}）
                      </span>
                      <button
                        onClick={() => downloadPage(pg, generatedPages.length)}
                        className="text-[#C3241E] font-medium hover:underline cursor-pointer"
                      >
                        单独下载此屏
                      </button>
                    </div>
                  )}
                  <img
                    src={pg.safeImgSrc}
                    alt={`${parsedDoc.title}${generatedPages.length > 1 ? ` - 第 ${pg.index} 屏` : ''}`}
                    draggable
                    style={{
                      WebkitTouchCallout: 'default',
                      WebkitUserSelect: 'auto',
                      touchAction: 'manipulation',
                      ...(zoomFull ? { width: `${metrics?.logicalWidth || opts.width}px` } : {}),
                    }}
                    className={
                      zoomFull
                        ? 'h-auto rounded-xl shadow-xl block bg-white select-auto'
                        : 'max-w-full w-full h-auto rounded-xl shadow-xl block bg-white select-auto'
                    }
                  />
                </div>
              ))}
            </div>

            <div className="px-4 py-3 bg-white border-t border-[#EBE8E0] flex items-center justify-between gap-2.5 pb-safe shrink-0 flex-wrap">
              <button
                onClick={() => setMode('preview')}
                className="px-4 py-2.5 rounded-xl bg-[#F2F0EA] hover:bg-[#E7E3D9] text-xs font-medium text-[#3A3833] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> 返回调参
              </button>
              <div className="flex items-center gap-2 flex-1 sm:flex-none justify-end">
                {canNativeShareFiles && (
                  <button
                    onClick={handleNativeShare}
                    className="px-4 py-2.5 rounded-xl bg-[#FCEAEA] hover:bg-[#F8D6D5] text-[#C3241E] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Share2 className="w-4 h-4" /> 存入相册 / 分享
                  </button>
                )}
                <button
                  onClick={handleDownloadAll}
                  className="flex-1 sm:flex-none sm:px-6 py-2.5 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white text-sm font-medium flex items-center justify-center gap-2 shadow-sm cursor-pointer transition whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  {generatedPages.length > 1 ? `下载全部 ${generatedPages.length} 张 (.${opts.format})` : `下载图片 (.${opts.format})`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
