import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Home,
  Compass,
  BookOpen,
  Search,
  Bookmark,
  WifiOff,
  BookText,
  Sparkles,
  Loader2,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  GripVertical,
} from 'lucide-react';
import type { AudioTrack, BasketItem, BootstrapConfig, ExcerptItem, HistoryItem, ReaderPrefs, ReaderTarget } from './types';
import { api } from './lib/api';
import { GRADE_META, normalizeGrade } from './lib/gradeFilter';
import { setGlobalMediaProxy } from './lib/mediaUrl';
import {
  activateCachedCloudFont,
  clearCloudFontCache,
  deleteCachedFont,
  downloadCloudFont,
  getCachedFontsMap,
  getCloudFontSpec,
  type CachedFontMeta,
  type CloudFontId,
  type FontDownloadProgress,
} from './lib/cloudFonts';
import type { ExportEntry } from './lib/clientExport';
import {
  addExcerpt,
  clearBasket,
  clearHistory,
  loadBasket,
  loadBookmarks,
  loadExcerpts,
  loadHistory,
  loadPrefs,
  pushHistory,
  removeExcerpt,
  savePrefs,
  toggleBasketItem,
  toggleBookmark,
} from './lib/localStore';
import { VisitorGateScreen } from './components/gate/VisitorGateScreen';
import type { FontNotice } from './components/settings/SiteSettingsModal';
import { HomePage } from './pages/HomePage';
import { ErrorBoundary } from './components/ErrorBoundary';

const ReaderPane = lazy(() => import('./components/reader/ReaderPane').then((m) => ({ default: m.ReaderPane })));
const DiscoverPage = lazy(() => import('./pages/DiscoverPage').then((m) => ({ default: m.DiscoverPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const SearchPage = lazy(() => import('./pages/SearchPage').then((m) => ({ default: m.SearchPage })));
const LocalHubPage = lazy(() => import('./pages/LocalHubPage').then((m) => ({ default: m.LocalHubPage })));
const SiteSettingsModal = lazy(() =>
  import('./components/settings/SiteSettingsModal').then((m) => ({ default: m.SiteSettingsModal }))
);
const FloatingBasketDrawer = lazy(() =>
  import('./components/download/FloatingBasketDrawer').then((m) => ({ default: m.FloatingBasketDrawer }))
);
const StickyAudioPlayer = lazy(() =>
  import('./components/player/StickyAudioPlayer').then((m) => ({ default: m.StickyAudioPlayer }))
);
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const QuotePosterModal = lazy(() =>
  import('./components/download/QuotePosterModal').then((m) => ({ default: m.QuotePosterModal }))
);
const ArticleImageModal = lazy(() =>
  import('./components/download/ArticleImageModal').then((m) => ({ default: m.ArticleImageModal }))
);

declare global {
  interface Window {
    __ZT_ADMIN_BASE__?: string;
    __ZT_BOOTSTRAP__?: BootstrapConfig;
    __ZT_HOME_INIT__?: any;
  }
}

type NavKey = 'home' | 'discover' | 'library' | 'search' | 'study';

export const App: React.FC = () => {
  // Hidden Admin Entry injected exclusively by server when pathname matches secret adminPath
  const adminBase = typeof window !== 'undefined' ? window.__ZT_ADMIN_BASE__ : undefined;
  if (adminBase) {
    return (
      <ErrorBoundary label="admin">
        <Suspense
          fallback={
            <div className="min-h-screen flex items-center justify-center bg-[#F7F6F2]">
              <Loader2 className="w-7 h-7 animate-spin text-[#C3241E]" />
            </div>
          }
        >
          <AdminPage adminBase={adminBase} />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary label="visitor">
      <VisitorApp />
    </ErrorBoundary>
  );
};

const VisitorApp: React.FC = () => {
  const [boot, setBoot] = useState<BootstrapConfig | null>(() => {
    if (typeof window !== 'undefined' && window.__ZT_BOOTSTRAP__) {
      return window.__ZT_BOOTSTRAP__;
    }
    return null;
  });
  const [bootErr, setBootErr] = useState('');

  const [nav, setNav] = useState<NavKey>('home');
  const [visitedTabs, setVisitedTabs] = useState<Record<NavKey, boolean>>({
    home: true,
    discover: false,
    library: false,
    search: false,
    study: false,
  });
  const [homeSub, setHomeSub] = useState<'daily' | 'fanwen'>('daily');
  const [homeJumpKey, setHomeJumpKey] = useState(0);
  const [libTab, setLibTab] = useState<'collections' | 'monthly' | 'plans' | 'flashcards'>('collections');
  const [libJumpKey, setLibJumpKey] = useState(0);
  const [libColId, setLibColId] = useState<string | null>(null);
  const [libMonId, setLibMonId] = useState<string | null>(null);
  const [searchWord, setSearchWord] = useState('');
  const [basketEverActive, setBasketEverActive] = useState(false);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs(boot?.defaultGrade || '2'));
  const [activeTarget, setActiveTarget] = useState<ReaderTarget | null>(null);
  const [readerStack, setReaderStack] = useState<ReaderTarget[]>([]);
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cachedFonts, setCachedFonts] = useState<Record<string, CachedFontMeta>>({});
  const [fontProgress, setFontProgress] = useState<FontDownloadProgress | null>(null);
  const [fontNotice, setFontNotice] = useState<FontNotice | null>(null);
  const fontBusyRef = useRef(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const dragWidthRef = useRef<number>(prefs.feedWidth || 440);
  const navRailRef = useRef<HTMLElement | null>(null);

  const [bookmarks, setBookmarks] = useState<BasketItem[]>(() => loadBookmarks());
  const [basket, setBasket] = useState<BasketItem[]>(() => loadBasket());
  const [excerpts, setExcerpts] = useState<ExcerptItem[]>(() => loadExcerpts());
  const [history, setHistory] = useState<HistoryItem[]>(() => loadHistory());

  const [audioTrack, setAudioTrack] = useState<AudioTrack | null>(null);
  const [activeTtsPara, setActiveTtsPara] = useState(-1);
  const [externalJobId, setExternalJobId] = useState<string | null>(null);

  const [posterState, setPosterState] = useState<{ open: boolean; quote: string; title: string; author?: string }>({
    open: false,
    quote: '',
    title: '',
  });
  const [imageExportEntry, setImageExportEntry] = useState<ExportEntry | null>(null);

  // Detect portrait/mobile vs landscape/desktop (>= 768px)
  const [isWide, setIsWide] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 768 : false));
  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Keyboard shortcut: Ctrl+K -> Search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setNav('search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Initialize locally cached fonts & activate saved font ONLY if 100% downloaded (never half-apply!)
  useEffect(() => {
    let alive = true;
    const initialFontId = (prefs.fontFamily || 'system') as CloudFontId;
    (async () => {
      const map = await getCachedFontsMap().catch(() => ({} as Record<string, CachedFontMeta>));
      if (!alive) return;
      setCachedFonts(map);
      if (initialFontId === 'system') {
        await activateCachedCloudFont('system');
        return;
      }
      const res = await activateCachedCloudFont(initialFontId);
      if (!alive) return;
      if (!res.ok) {
        await activateCachedCloudFont('system');
        setPrefs((prev) => {
          const next: ReaderPrefs = { ...prev, fontFamily: 'system' };
          savePrefs(next);
          return next;
        });
      }
    })();
    return () => { alive = false; };
  }, []);

  const loadBootstrap = async () => {
    try {
      const cfg = await api.bootstrap();
      setBoot(cfg);
      if (cfg.siteTitle) document.title = cfg.siteTitle;
      setPrefs((prev) => {
        const savedRaw = localStorage.getItem('zt_local_prefs_v1');
        if (!savedRaw && cfg.defaultGrade) {
          const next = { ...prev, grade: cfg.defaultGrade };
          savePrefs(next);
          return next;
        }
        return prev;
      });
    } catch (e: any) {
      setBootErr(e?.message || '无法连接到后端服务');
    }
  };

  useEffect(() => {
    setVisitedTabs((prev) => (prev[nav] ? prev : { ...prev, [nav]: true }));
  }, [nav]);

  useEffect(() => {
    if (basket.length > 0 || externalJobId) {
      setBasketEverActive(true);
    }
  }, [basket.length, externalJobId]);

  // Idle-preload ReaderPane & DiscoverPage chunks right after first paint
  useEffect(() => {
    if (!boot || (!boot.unlocked && boot.gateMode !== 'open')) return;
    const timer = window.setTimeout(() => {
      void import('./components/reader/ReaderPane');
      void import('./pages/DiscoverPage');
    }, 900);
    return () => window.clearTimeout(timer);
  }, [boot?.unlocked, boot?.gateMode]);

  useEffect(() => {
    if (boot) {
      if (boot.siteTitle) document.title = boot.siteTitle;
      // If SSR bootstrap says locked (e.g. visitor token stored in localStorage rather than cookie), verify with API
      if (!boot.unlocked && boot.gateMode !== 'open') {
        loadBootstrap();
      }
      return;
    }
    loadBootstrap();
  }, []);

  if (bootErr) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-center">
        <div className="bg-white rounded-2xl p-6 border border-[#EBE8E0] max-w-sm space-y-2">
          <p className="font-serif-zt font-bold text-[#C3241E]">服务连接失败</p>
          <p className="text-xs text-[#76736B]">{bootErr}</p>
          <button onClick={() => { setBootErr(''); loadBootstrap(); }} className="mt-2 px-4 py-1.5 rounded-xl bg-[#C3241E] text-white text-xs cursor-pointer">
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[#C3241E]" />
      </div>
    );
  }

  if (!boot.unlocked && boot.gateMode !== 'open') {
    return (
      <VisitorGateScreen
        mode={boot.gateMode}
        siteTitle={boot.siteTitle}
        siteSubtitle={boot.siteSubtitle}
        onUnlocked={loadBootstrap}
      />
    );
  }

  const exp = boot.exposure;
  const effectiveMediaProxy = prefs.mediaProxy !== undefined ? prefs.mediaProxy : Boolean(boot.mediaProxyDefault);
  setGlobalMediaProxy(effectiveMediaProxy);

  const updatePrefs = (p: ReaderPrefs) => {
    setGlobalMediaProxy(p.mediaProxy !== undefined ? p.mediaProxy : Boolean(boot.mediaProxyDefault));
    setPrefs(p);
    savePrefs(p);
  };

  const refreshCachedFonts = async () => {
    const map = await getCachedFontsMap().catch(() => ({} as Record<string, CachedFontMeta>));
    setCachedFonts(map);
    return map;
  };

  const handleSelectOrDownloadFont = async (fontId: CloudFontId) => {
    if (fontBusyRef.current) return;
    const spec = getCloudFontSpec(fontId);

    if (fontId === 'system') {
      await activateCachedCloudFont('system');
      updatePrefs({ ...prefs, fontFamily: 'system' });
      setFontNotice({ type: 'ok', text: '已切换为系统默认字体' });
      return;
    }

    // Fast path: already 100% cached locally
    if (cachedFonts[fontId]) {
      const act = await activateCachedCloudFont(fontId);
      if (act.ok) {
        updatePrefs({ ...prefs, fontFamily: fontId });
        setFontNotice({ type: 'ok', text: act.message });
        return;
      }
    }

    // Full download path: download 100% of slices first, ONLY apply once completely cached!
    fontBusyRef.current = true;
    setFontNotice(null);
    setFontProgress({ fontId, done: 0, total: 1, percent: 0, loadedBytes: 0 });
    try {
      const meta = await downloadCloudFont(fontId, (p) => setFontProgress(p));
      await refreshCachedFonts();
      const act = await activateCachedCloudFont(fontId);
      if (act.ok) {
        updatePrefs({ ...prefs, fontFamily: fontId });
        const mb = meta.totalBytes >= 1048576 ? `${(meta.totalBytes / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(meta.totalBytes / 1024))} KB`;
        setFontNotice({ type: 'ok', text: `「${spec.name}」已下载 ${mb} 并启用` });
      } else {
        setFontNotice({ type: 'err', text: act.message });
      }
    } catch (e: any) {
      setFontNotice({ type: 'err', text: e?.message || `「${spec.name}」下载失败，已保持原字体不变` });
    } finally {
      fontBusyRef.current = false;
      setFontProgress(null);
    }
  };

  const handleDeleteCachedFont = async (fontId: CloudFontId) => {
    if (fontBusyRef.current) return;
    await deleteCachedFont(fontId);
    await refreshCachedFonts();
    if ((prefs.fontFamily || 'system') === fontId) {
      await activateCachedCloudFont('system');
      updatePrefs({ ...prefs, fontFamily: 'system' });
    }
    setFontNotice({ type: 'ok', text: `已删除「${getCloudFontSpec(fontId).name}」本机缓存` });
  };

  const handleClearAllFonts = async () => {
    if (fontBusyRef.current) return;
    await clearCloudFontCache();
    setCachedFonts({});
    if ((prefs.fontFamily || 'system') !== 'system') {
      await activateCachedCloudFont('system');
      updatePrefs({ ...prefs, fontFamily: 'system' });
    }
    setFontNotice({ type: 'ok', text: '已清空全部本机客户端字体缓存' });
  };

  const navCollapsed = Boolean(prefs.navCollapsed);
  const splitCollapsed = Boolean(prefs.splitCollapsed);
  const feedWidth = Math.max(300, Math.min(820, Number(prefs.feedWidth || 440)));

  const startSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = feedWidth;
    dragWidthRef.current = startW;
    setIsDraggingSplit(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      const railW = navCollapsed ? 0 : (navRailRef.current?.getBoundingClientRect().width || 208);
      const maxW = Math.max(340, Math.min(820, window.innerWidth - railW - 340));
      const nextW = Math.round(Math.max(300, Math.min(maxW, startW + (ev.clientX - startX))));
      dragWidthRef.current = nextW;
      setPrefs((prev) => ({ ...prev, feedWidth: nextW }));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsDraggingSplit(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setPrefs((prev) => {
        const saved = { ...prev, feedWidth: dragWidthRef.current };
        savePrefs(saved);
        return saved;
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const openFromFeed = (t: ReaderTarget) => {
    setReaderStack([]);
    setActiveTarget(t);
    setHistory(pushHistory({ kind: t.kind, id: t.id, title: t.title || `${t.kind} #${t.id}`, subtitle: t.subtitle, coverPic: t.coverPic }));
  };

  const openLinkedTarget = (t: ReaderTarget) => {
    setReaderStack((prev) => {
      if (!activeTarget || (activeTarget.kind === t.kind && activeTarget.id === t.id)) return prev;
      return [...prev.slice(-14), activeTarget];
    });
    setActiveTarget(t);
    setHistory(pushHistory({ kind: t.kind, id: t.id, title: t.title || `${t.kind} #${t.id}`, subtitle: t.subtitle, coverPic: t.coverPic }));
  };

  const goBackReader = () => {
    setReaderStack((prev) => {
      if (!prev.length) return prev;
      const nextTarget = prev[prev.length - 1];
      setActiveTarget(nextTarget);
      return prev.slice(0, -1);
    });
  };

  const jumpCollectionFromReader = (cid: string) => {
    setLibTab('collections');
    setLibColId(cid);
    setNav('library');
    if (!isWide) {
      setActiveTarget(null);
      setReaderStack([]);
    }
  };

  const jumpMonthlyFromReader = (mid: string) => {
    setLibTab('monthly');
    setLibMonId(mid);
    setNav('library');
    if (!isWide) {
      setActiveTarget(null);
      setReaderStack([]);
    }
  };

  const isInBasket = (kind: ReaderTarget['kind'], id: string) => basket.some((b) => b.kind === kind && b.id === id);
  const isBookmarked = (kind: ReaderTarget['kind'], id: string) => bookmarks.some((b) => b.kind === kind && b.id === id);

  const navItems: Array<{ key: NavKey; label: string; icon: any; show: boolean }> = [
    { key: 'home', label: '首页', icon: Home, show: exp.home_daily || exp.fanwen },
    { key: 'discover', label: '发现', icon: Compass, show: exp.discover },
    { key: 'library', label: '文库', icon: BookOpen, show: exp.collections || exp.monthly || exp.plans || exp.flashcards },
    { key: 'search', label: '搜索', icon: Search, show: exp.search || exp.local_archive_search },
    { key: 'study', label: '书房', icon: Bookmark, show: true },
  ];

  const visibleNav = navItems.filter((n) => n.show);
  const currentGradeLabel = GRADE_META[normalizeGrade(prefs.grade)].label;
  const currentFontName = getCloudFontSpec(prefs.fontFamily || 'system').name;

  const paneFallback = (
    <div className="py-16 flex justify-center">
      <Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" />
    </div>
  );

  const feedContent = (
    <>
      <div className={nav === 'home' ? 'block' : 'hidden'}>
        <HomePage
          key={homeJumpKey}
          exposure={exp}
          grade={prefs.grade}
          initialSubTab={homeSub}
          activeTarget={activeTarget}
          isInBasket={isInBasket}
          onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
          onOpenTarget={openFromFeed}
          onJumpSearch={(w) => {
            if (w) setSearchWord(w);
            setNav('search');
          }}
          onJumpMonthly={(mid) => {
            setLibTab('monthly');
            setLibMonId(mid);
            setNav('library');
          }}
        />
      </div>
      {visitedTabs.discover && (
        <div className={nav === 'discover' ? 'block' : 'hidden'}>
          <Suspense fallback={paneFallback}>
            <DiscoverPage
              exposure={exp}
              grade={prefs.grade}
              activeTarget={activeTarget}
              isInBasket={isInBasket}
              onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
              onOpenTarget={openFromFeed}
              onJumpSearch={(w) => {
                if (w) setSearchWord(w);
                setNav('search');
              }}
              onJumpTab={(t, cid) => {
                if (t === 'home-fanwen') {
                  setHomeSub('fanwen');
                  setHomeJumpKey((k) => k + 1);
                  setNav('home');
                } else if (t === 'library-plans') {
                  setLibTab('plans');
                  setLibColId(null);
                  setLibMonId(null);
                  setLibJumpKey((k) => k + 1);
                  setNav('library');
                } else {
                  setLibTab('collections');
                  setLibColId(cid || null);
                  setLibMonId(null);
                  if (!cid) setLibJumpKey((k) => k + 1);
                  setNav('library');
                }
              }}
            />
          </Suspense>
        </div>
      )}
      {visitedTabs.library && (
        <div className={nav === 'library' ? 'block' : 'hidden'}>
          <Suspense fallback={paneFallback}>
            <LibraryPage
              key={libJumpKey}
              exposure={exp}
              grade={prefs.grade}
              initialTab={libTab}
              initialCollectionId={libColId}
              initialMonthlyId={libMonId}
              activeTarget={activeTarget}
              isInBasket={isInBasket}
              onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
              onOpenTarget={openFromFeed}
              onStartBatchJob={(jobId) => setExternalJobId(jobId)}
            />
          </Suspense>
        </div>
      )}
      {visitedTabs.search && (
        <div className={nav === 'search' ? 'block' : 'hidden'}>
          <Suspense fallback={paneFallback}>
            <SearchPage
              exposure={exp}
              grade={prefs.grade}
              initialWord={searchWord}
              activeTarget={activeTarget}
              isInBasket={isInBasket}
              onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
              onOpenTarget={openFromFeed}
            />
          </Suspense>
        </div>
      )}
      {visitedTabs.study && (
        <div className={nav === 'study' ? 'block' : 'hidden'}>
          <Suspense fallback={paneFallback}>
            <LocalHubPage
              exposure={exp}
              bookmarks={bookmarks}
              excerpts={excerpts}
              history={history}
              onRemoveBookmark={(item) => setBookmarks(toggleBookmark(item))}
              onRemoveExcerpt={(id) => setExcerpts(removeExcerpt(id))}
              onClearHistory={() => setHistory(clearHistory())}
              onOpenTarget={openFromFeed}
              onOpenPoster={(quote, title, author) => setPosterState({ open: true, quote, title, author })}
            />
          </Suspense>
        </div>
      )}
    </>
  );

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden flex flex-col md:flex-row bg-[#F7F6F2] text-[#1F1E1B]">
      {/* ==================== DESKTOP / LANDSCAPE SLIDE-IN / SLIDE-OUT LEFT SIDEBAR ==================== */}
      <div
        className={`no-print hidden md:block relative shrink-0 overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          navCollapsed ? 'w-0' : 'w-52'
        }`}
      >
        <aside
          ref={navRailRef}
          aria-hidden={navCollapsed}
          className={`w-52 h-full flex flex-col bg-white border-r border-[#EBE8E0] py-4 px-3.5 justify-between transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
            navCollapsed ? '-translate-x-full opacity-0 pointer-events-none' : 'translate-x-0 opacity-100'
          }`}
        >
          <div className="space-y-5">
            {/* Brand Logo + Slide-Out Collapse Button */}
            <div className="flex items-center justify-between px-1 gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[#C3241E] text-white flex items-center justify-center font-serif-zt font-bold text-lg shrink-0 shadow-xs">
                  纸
                </div>
                <div className="min-w-0">
                  <p className="font-serif-zt font-bold text-base truncate leading-tight">{boot.siteTitle || '纸条阅览器'}</p>
                  {boot.siteSubtitle && <p className="text-[10px] text-[#8C887E] truncate">{boot.siteSubtitle}</p>}
                </div>
              </div>
              <button
                onClick={() => updatePrefs({ ...prefs, navCollapsed: true })}
                className="flex p-1.5 rounded-lg text-[#9A968C] hover:text-[#1F1E1B] hover:bg-[#F7F6F2] cursor-pointer shrink-0 transition"
                title="滑出收起边栏"
                aria-label="滑出收起边栏"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            {/* Primary Nav */}
            <nav className="space-y-1">
              {visibleNav.map(({ key, label, icon: Icon }) => {
                const active = nav === key;
                return (
                  <button
                    key={key}
                    onClick={() => {
                      setNav(key);
                      setReaderExpanded(false);
                      if (splitCollapsed) {
                        setActiveTarget(null);
                        setReaderStack([]);
                      }
                    }}
                    className={`w-full flex items-center justify-start gap-3 px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer transition ${
                      active ? 'bg-[#FCEAEA] text-[#C3241E]' : 'text-[#5E5B54] hover:bg-[#F7F6F2]'
                    }`}
                    title={label}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Bottom Controls: Split Toggle + Exclusive Sidebar Settings + Offline Badge */}
          <div className="space-y-2 px-0.5">
            <button
              onClick={() => {
                const nextCollapsed = !splitCollapsed;
                updatePrefs({ ...prefs, splitCollapsed: nextCollapsed });
                if (!nextCollapsed) setReaderExpanded(false);
              }}
              className="w-full flex items-center justify-start gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-[#5E5B54] hover:bg-[#F7F6F2] cursor-pointer transition"
              title={splitCollapsed ? '开启横屏双栏分屏' : '收起右侧分栏'}
            >
              {splitCollapsed ? <PanelRightOpen className="w-4 h-4 shrink-0 text-[#C3241E]" /> : <PanelRightClose className="w-4 h-4 shrink-0" />}
              <span className="truncate">{splitCollapsed ? '开启横屏分栏' : '收起横屏分栏'}</span>
            </button>

            <button
              onClick={() => setSettingsOpen(true)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium text-[#1F1E1B] cursor-pointer transition"
              title="网站设置"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Settings className="w-4 h-4 shrink-0 text-[#C3241E]" />
                <span className="truncate">设置</span>
              </span>
              <span className="px-1.5 py-0.5 rounded-md bg-white border border-[#E5E1D6] text-[10px] text-[#6E6B64] shrink-0 whitespace-nowrap">
                {currentGradeLabel}
              </span>
            </button>

            {boot.offlineOnly && (
              <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] flex items-center gap-1.5">
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">纯离线归档模式</span>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Desktop Left-Edge Floating Trigger to Slide Sidebar Back In */}
      <button
        onClick={() => updatePrefs({ ...prefs, navCollapsed: false })}
        className={`no-print hidden md:flex fixed left-0 top-1/2 -translate-y-1/2 z-30 flex-col items-center gap-1.5 py-3 px-1.5 rounded-r-2xl bg-white/95 backdrop-blur-xs border border-l-0 border-[#E5DFD3] shadow-md text-[#5E5B54] hover:text-[#C3241E] hover:bg-[#FCEAEA]/60 cursor-pointer transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          navCollapsed ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 pointer-events-none'
        }`}
        title="滑入展开左侧边栏"
        aria-label="展开左侧边栏"
      >
        <PanelLeftOpen className="w-4 h-4 text-[#C3241E]" />
        <span className="text-[10px] font-medium [writing-mode:vertical-rl] tracking-widest">边栏</span>
      </button>

      {/* ==================== CENTER FEED COLUMN ==================== */}
      {!(isWide && readerExpanded && !splitCollapsed) && !(isWide && splitCollapsed && activeTarget) && (
        <section
          style={isWide && !splitCollapsed ? { width: `${feedWidth}px` } : undefined}
          className={`flex-1 md:overflow-y-auto ${
            !isDraggingSplit ? 'transition-[width] duration-150' : ''
          } ${splitCollapsed ? 'md:flex-1 bg-[#F7F6F2]' : 'md:flex-none md:shrink-0 md:border-r border-[#EBE8E0]'}`}
        >
          <div className={splitCollapsed ? 'md:max-w-4xl md:mx-auto w-full' : 'w-full'}>
            <ErrorBoundary label={`feed-${nav}`}>{feedContent}</ErrorBoundary>
          </div>
        </section>
      )}

      {/* ==================== INTERACTIVE DRAG RESIZE HANDLE (Landscape Split Mode) ==================== */}
      {isWide && !splitCollapsed && !readerExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整分栏宽度"
          title="拖动调整分栏宽度"
          onPointerDown={startSplitResize}
          onDoubleClick={() => updatePrefs({ ...prefs, feedWidth: 440 })}
          className={`no-print hidden md:flex w-2.5 shrink-0 cursor-col-resize items-center justify-center relative group select-none transition-colors ${
            isDraggingSplit ? 'bg-[#C3241E]/20' : 'bg-[#F2F0EA]/60 hover:bg-[#C3241E]/15'
          }`}
        >
          <div className="w-1 h-10 rounded-full bg-[#D5CFC0] group-hover:bg-[#C3241E]/70 transition flex items-center justify-center">
            <GripVertical className="w-3 h-3 text-[#76736B] group-hover:text-[#C3241E] opacity-70" />
          </div>
        </div>
      )}

      {/* ==================== LEFT-EDGE RESTORE TAB WHEN FEED LIST COLLAPSED ==================== */}
      {isWide && !splitCollapsed && readerExpanded && (
        <button
          onClick={() => setReaderExpanded(false)}
          className="no-print hidden md:flex flex-col items-center justify-center w-7 shrink-0 bg-[#FAF9F5] hover:bg-[#FCEAEA] border-r border-[#EBE8E0] text-[#76736B] hover:text-[#C3241E] cursor-pointer transition gap-1"
          title="展开左侧内容列表"
        >
          <PanelLeftOpen className="w-4 h-4" />
          <span className="text-[10px] font-medium [writing-mode:vertical-rl]">展开列表</span>
        </button>
      )}

      {/* ==================== LANDSCAPE / DESKTOP SPLIT READER WORKBENCH ==================== */}
      {(!splitCollapsed || Boolean(activeTarget)) && (
        <main className="hidden md:flex flex-1 min-w-0 h-full bg-white flex-col overflow-hidden">
          {activeTarget ? (
            <ErrorBoundary label="reader">
              <Suspense
                fallback={
                  <div className="flex-1 flex items-center justify-center">
                    <Loader2 className="w-7 h-7 animate-spin text-[#C3241E]" />
                  </div>
                }
              >
                <ReaderPane
                  target={activeTarget}
                  exposure={exp}
                  prefs={prefs}
                  onUpdatePrefs={updatePrefs}
                  cachedFonts={cachedFonts}
                  fontProgress={fontProgress}
                  onSelectFont={handleSelectOrDownloadFont}
                  isBookmarked={isBookmarked(activeTarget.kind, activeTarget.id)}
                  isInBasket={isInBasket(activeTarget.kind, activeTarget.id)}
                  onToggleBookmark={(item) => setBookmarks(toggleBookmark(item))}
                  onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
                  onAddExcerpt={(quote, title, author) => setExcerpts(addExcerpt({ text: quote, sourceTitle: title, sourceAuthor: author, target: activeTarget }))}
                  onOpenPoster={(quote, title, author) => setPosterState({ open: true, quote, title, author })}
                  onOpenImageExport={(entry) => setImageExportEntry(entry)}
                  onPlayAudio={(track) => setAudioTrack(track)}
                  activeTtsPara={activeTtsPara}
                  onOpenTarget={openLinkedTarget}
                  canGoBack={readerStack.length > 0}
                  onGoBack={goBackReader}
                  onJumpCollection={jumpCollectionFromReader}
                  onJumpMonthly={jumpMonthlyFromReader}
                  onClose={
                    splitCollapsed
                      ? () => {
                          setActiveTarget(null);
                          setReaderStack([]);
                        }
                      : undefined
                  }
                  expanded={splitCollapsed ? false : readerExpanded}
                  onToggleExpand={
                    splitCollapsed
                      ? () => updatePrefs({ ...prefs, splitCollapsed: false })
                      : () => setReaderExpanded((v) => !v)
                  }
                />
              </Suspense>
            </ErrorBoundary>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center bg-[#FAF9F5]">
              <div className="w-16 h-16 rounded-3xl bg-white border border-[#EBE8E0] shadow-xs flex items-center justify-center mb-4">
                <BookText className="w-8 h-8 text-[#C3241E]" />
              </div>
              <h2 className="font-serif-zt text-xl font-bold text-[#1F1E1B]">横屏分栏阅读工作台</h2>
              <p className="text-xs text-[#76736B] mt-2 max-w-sm leading-relaxed">
                点击左侧任意文章、真题解析或社区练笔，右侧即刻展开沉浸阅读。可拖动中间分隔条自由调节分栏宽度，或一键收起分栏。
              </p>
              <div className="mt-5 flex items-center gap-2.5 flex-wrap justify-center">
                <button
                  onClick={() => updatePrefs({ ...prefs, splitCollapsed: true })}
                  className="px-3.5 py-2 rounded-full bg-white border border-[#E5E1D6] hover:border-[#C3241E] text-xs font-medium text-[#4A4842] flex items-center gap-1.5 cursor-pointer transition"
                >
                  <PanelRightClose className="w-3.5 h-3.5 text-[#C3241E]" /> 收起右侧分栏
                </button>
              </div>
              <div className="mt-5 flex items-center gap-2 text-[11px] text-[#9A968C]">
                <Sparkles className="w-3.5 h-3.5 text-[#D3AF66]" />
                <span>快捷键 Ctrl + K 随时唤起全库检索 · 双击分隔条重置宽度</span>
              </div>
            </div>
          )}
        </main>
      )}

      {/* ==================== MOBILE FULL-SCREEN READER MODAL ==================== */}
      {!isWide && activeTarget && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 bg-white flex items-center justify-center">
              <Loader2 className="w-7 h-7 animate-spin text-[#C3241E]" />
            </div>
          }
        >
          <ReaderPane
            target={activeTarget}
            exposure={exp}
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            cachedFonts={cachedFonts}
            fontProgress={fontProgress}
            onSelectFont={handleSelectOrDownloadFont}
            isBookmarked={isBookmarked(activeTarget.kind, activeTarget.id)}
            isInBasket={isInBasket(activeTarget.kind, activeTarget.id)}
            onToggleBookmark={(item) => setBookmarks(toggleBookmark(item))}
            onToggleBasket={(item) => setBasket(toggleBasketItem(item))}
            onAddExcerpt={(quote, title, author) => setExcerpts(addExcerpt({ text: quote, sourceTitle: title, sourceAuthor: author, target: activeTarget }))}
            onOpenPoster={(quote, title, author) => setPosterState({ open: true, quote, title, author })}
            onOpenImageExport={(entry) => setImageExportEntry(entry)}
            onPlayAudio={(track) => setAudioTrack(track)}
            activeTtsPara={activeTtsPara}
            onOpenTarget={openLinkedTarget}
            canGoBack={readerStack.length > 0}
            onGoBack={goBackReader}
            onJumpCollection={jumpCollectionFromReader}
            onJumpMonthly={jumpMonthlyFromReader}
            onClose={() => {
              setActiveTarget(null);
              setReaderStack([]);
            }}
            isMobileModal
          />
        </Suspense>
      )}

      {/* ==================== MOBILE BOTTOM TAB BAR ==================== */}
      <nav className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-sm border-t border-[#EBE8E0] flex items-center justify-around pt-1.5 pb-safe">
        {visibleNav.map(({ key, label, icon: Icon }) => {
          const active = nav === key;
          return (
            <button
              key={key}
              onClick={() => setNav(key)}
              className={`flex flex-col items-center gap-0.5 px-1.5 py-1 cursor-pointer whitespace-nowrap ${active ? 'text-[#C3241E]' : 'text-[#8C887E]'}`}
            >
              <Icon className="w-5 h-5" />
              <span className={`text-[10px] ${active ? 'font-bold' : ''}`}>{label}</span>
            </button>
          );
        })}
        <button
          onClick={() => setSettingsOpen(true)}
          className={`flex flex-col items-center gap-0.5 px-1.5 py-1 cursor-pointer whitespace-nowrap ${
            settingsOpen ? 'text-[#C3241E]' : 'text-[#8C887E] hover:text-[#C3241E]'
          }`}
          aria-label="网站设置"
        >
          <Settings className="w-5 h-5" />
          <span className={`text-[10px] ${settingsOpen ? 'font-bold' : ''}`}>设置</span>
        </button>
      </nav>

      {/* ==================== GLOBAL FLOATING TOOLS ==================== */}
      {(basketEverActive || basket.length > 0 || Boolean(externalJobId)) && (
        <Suspense fallback={null}>
          <FloatingBasketDrawer
            basket={basket}
            allowBatchZip={exp.batch_download}
            onRemove={(item) => setBasket(toggleBasketItem(item))}
            onClear={() => setBasket(clearBasket())}
            onOpenItem={openFromFeed}
            externalJobId={externalJobId}
            onClearExternalJob={() => setExternalJobId(null)}
          />
        </Suspense>
      )}

      {audioTrack && (
        <Suspense fallback={null}>
          <StickyAudioPlayer
            track={audioTrack}
            onClose={() => {
              setAudioTrack(null);
              setActiveTtsPara(-1);
            }}
            onActiveParagraphChange={setActiveTtsPara}
            onReopenTarget={openFromFeed}
          />
        </Suspense>
      )}

      {posterState.open && (
        <Suspense fallback={null}>
          <QuotePosterModal
            open={posterState.open}
            initialQuote={posterState.quote}
            sourceTitle={posterState.title}
            sourceAuthor={posterState.author}
            onClose={() => setPosterState((s) => ({ ...s, open: false }))}
          />
        </Suspense>
      )}

      {imageExportEntry && (
        <Suspense fallback={null}>
          <ArticleImageModal
            open={Boolean(imageExportEntry)}
            entry={imageExportEntry}
            initialTheme={prefs.theme}
            initialFontId={(prefs.fontFamily || 'system') as CloudFontId}
            cachedFonts={cachedFonts}
            onFontsUpdated={() => { refreshCachedFonts(); }}
            onClose={() => setImageExportEntry(null)}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SiteSettingsModal
            open={settingsOpen}
            prefs={prefs}
            defaultMediaProxy={Boolean(boot.mediaProxyDefault)}
            cachedFonts={cachedFonts}
            fontProgress={fontProgress}
            fontNotice={fontNotice}
            onSelectOrDownloadFont={handleSelectOrDownloadFont}
            onDeleteCachedFont={handleDeleteCachedFont}
            onClearAllFonts={handleClearAllFonts}
            onUpdatePrefs={updatePrefs}
            onClose={() => setSettingsOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default App;
