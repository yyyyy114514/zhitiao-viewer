import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Home,
  Compass,
  BookOpen,
  Search,
  Bookmark,
  WifiOff,
  Loader2,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  GripVertical,
  Pin,
  PinOff,
  Package,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import type { AudioTrack, BasketItem, BootstrapConfig, ContentKind, ExcerptItem, HistoryItem, InviteQuotaInfo, ReaderPrefs, ReaderTarget } from './types';
import { api, setPrefetchAccessFilter } from './lib/api';
import { formatZhitiaoInlineTitle, parseZhitiaoTitle } from './lib/quoteFormat';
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
import { resolveBundleTargetList, type ClientBundleRequest } from './lib/clientBundler';
import {
  addExcerpt,
  clearBasket,
  clearHistory,
  hasCompletedOnboarding,
  loadBasket,
  loadBookmarks,
  loadExcerpts,
  loadHistory,
  loadPrefs,
  markOnboardingCompleted,
  pushHistory,
  removeExcerpt,
  savePrefs,
  toggleBasketItem,
  toggleBookmark,
} from './lib/localStore';
import { VisitorGateScreen } from './components/gate/VisitorGateScreen';
import {
  InvitePurchaseModal,
  SwitchInviteModal,
  type PurchasePromptItem,
  type PurchasePromptState,
} from './components/gate/InviteQuotaModals';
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
const OnboardingTour = lazy(() =>
  import('./components/onboarding/OnboardingTour').then((m) => ({ default: m.OnboardingTour }))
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
  const [basketOpenSeq, setBasketOpenSeq] = useState(0);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs(boot?.defaultGrade || '2'));
  const [activeTarget, setActiveTarget] = useState<ReaderTarget | null>(null);
  const [readerStack, setReaderStack] = useState<ReaderTarget[]>([]);
  const [rightPaneClosed, setRightPaneClosed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cachedFonts, setCachedFonts] = useState<Record<string, CachedFontMeta>>({});
  const [fontProgress, setFontProgress] = useState<FontDownloadProgress | null>(null);
  const [fontNotice, setFontNotice] = useState<FontNotice | null>(null);
  const fontBusyRef = useRef(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [splitAnimMode, setSplitAnimMode] = useState<'none' | 'left-curtain' | 'right-drawer'>('none');
  const splitAnimTimerRef = useRef<number | null>(null);
  const closeTargetTimerRef = useRef<number | null>(null);
  const [navPeekOpen, setNavPeekOpen] = useState(false);
  const navHoveringRef = useRef(false);
  const navHideTimerRef = useRef<number | null>(null);
  const dragWidthRef = useRef<number>(prefs.feedWidth || 440);
  const navRailRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(() => (typeof window !== 'undefined' ? Math.max(640, window.innerWidth - 208) : 1072));

  const [bookmarks, setBookmarks] = useState<BasketItem[]>(() => loadBookmarks());
  const [basket, setBasket] = useState<BasketItem[]>(() => loadBasket());
  const [excerpts, setExcerpts] = useState<ExcerptItem[]>(() => loadExcerpts());
  const [history, setHistory] = useState<HistoryItem[]>(() => loadHistory());

  const [audioTrack, setAudioTrack] = useState<AudioTrack | null>(null);
  const [activeTtsPara, setActiveTtsPara] = useState(-1);
  const [externalBundleReq, setExternalBundleReq] = useState<ClientBundleRequest | null>(null);

  const [posterState, setPosterState] = useState<{ open: boolean; quote: string; title: string; author?: string }>({
    open: false,
    quote: '',
    title: '',
  });
  const [imageExportEntry, setImageExportEntry] = useState<ExportEntry | null>(null);
  const [homeHealth, setHomeHealth] = useState<{ loadedLiveInfo: boolean; unconfiguredOrFailed: boolean }>({
    loadedLiveInfo: false,
    unconfiguredOrFailed: false,
  });
  const [tourOpen, setTourOpen] = useState(false);
  const [tourRestartSeq, setTourRestartSeq] = useState(0);
  const [tourPeekKind, setTourPeekKind] = useState<'audio' | 'basket' | null>(null);
  const tourAutoAttemptedRef = useRef(false);

  // Per-invite metered browsing quota & unlock modal state
  const [inviteQuota, setInviteQuota] = useState<InviteQuotaInfo | null>(() => boot?.inviteQuota || null);
  const [quotaRefreshing, setQuotaRefreshing] = useState(false);
  const [purchasePrompt, setPurchasePrompt] = useState<PurchasePromptState | null>(null);
  const [switchInviteOpen, setSwitchInviteOpen] = useState(false);
  const bundleCheckBusyRef = useRef(false);

  const unlockedKeys = useMemo(() => new Set<string>(inviteQuota?.unlockedKeys || []), [inviteQuota]);
  const isMeteredVisitor = Boolean(boot?.gateMode === 'invite' && inviteQuota?.metered);
  const showPurchasedTab = Boolean(
    boot?.gateMode === 'invite' &&
      inviteQuota &&
      (inviteQuota.metered ||
        (inviteQuota.purchasedCount ?? inviteQuota.used ?? 0) > 0 ||
        inviteQuota.invites?.some((inv) => inv.metered || inv.used > 0))
  );
  const purchasedCount = Math.max(
    Number(inviteQuota?.purchasedCount ?? 0),
    unlockedKeys.size
  );
  const purchasedRefreshKey = `${(inviteQuota?.codes || []).join(',')}|${purchasedCount}|${inviteQuota?.remaining ?? ''}`;

  useEffect(() => {
    setInviteQuota(boot?.inviteQuota || null);
  }, [boot?.inviteQuota]);

  useEffect(() => {
    if (!isMeteredVisitor) {
      setPrefetchAccessFilter(null);
      return;
    }
    setPrefetchAccessFilter((t) => unlockedKeys.has(`${t.kind}:${t.id}`));
    return () => setPrefetchAccessFilter(null);
  }, [isMeteredVisitor, unlockedKeys]);

  const handleHomeHealthChange = React.useCallback((h: { loadedLiveInfo: boolean; unconfiguredOrFailed: boolean }) => {
    setHomeHealth((prev) =>
      prev.loadedLiveInfo === h.loadedLiveInfo && prev.unconfiguredOrFailed === h.unconfiguredOrFailed ? prev : h
    );
  }, []);

  // Auto-trigger onboarding tour ONLY once on initial landing when account is configured & valid
  // (never re-trigger after appending/switching invite codes or when modals are open)
  useEffect(() => {
    if (tourAutoAttemptedRef.current) return;
    if (hasCompletedOnboarding()) {
      tourAutoAttemptedRef.current = true;
      return;
    }
    if (!boot || !boot.unlocked) return;
    if (boot.accountConfigured === false) return;
    const infoReady =
      homeHealth.loadedLiveInfo ||
      Boolean(boot.offlineOnly) ||
      (!boot.exposure?.home_daily && boot.accountConfigured === true);
    if (!infoReady) return;
    // Lock auto-attempt immediately so later invite imports/switches never re-trigger the tour mid-session
    tourAutoAttemptedRef.current = true;
    if (boot.inviteQuota?.metered || switchInviteOpen || settingsOpen || Boolean(purchasePrompt)) return;
    const t = window.setTimeout(() => {
      markOnboardingCompleted();
      setTourOpen(true);
    }, 420);
    return () => window.clearTimeout(t);
  }, [boot, homeHealth.loadedLiveInfo, switchInviteOpen, settingsOpen, purchasePrompt]);

  // Detect portrait/mobile vs landscape/desktop (>= 768px)
  const [isWide, setIsWide] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 768 : false));
  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Track exact workspace stage width in pixels for zero-glitch split choreography
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setStageWidth(w);
    };
    sync();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(sync);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, [boot?.unlocked, boot?.gateMode]);

  const navAutoHide = Boolean(prefs.navAutoHide);
  const navAutoHideSec = Number(prefs.navAutoHideSec) > 0 ? Number(prefs.navAutoHideSec) : 1.5;
  const navAutoHideMs = Math.max(200, Math.min(15000, Math.round(navAutoHideSec * 1000)));

  const clearNavHideTimer = () => {
    if (navHideTimerRef.current) {
      window.clearTimeout(navHideTimerRef.current);
      navHideTimerRef.current = null;
    }
  };

  const scheduleNavAutoHide = () => {
    clearNavHideTimer();
    navHideTimerRef.current = window.setTimeout(() => {
      navHideTimerRef.current = null;
      if (!navHoveringRef.current) setNavPeekOpen(false);
    }, navAutoHideMs);
  };

  useEffect(() => {
    clearNavHideTimer();
    if (!navAutoHide) {
      setNavPeekOpen(false);
      return;
    }
    if (!navHoveringRef.current) {
      navHideTimerRef.current = window.setTimeout(() => {
        navHideTimerRef.current = null;
        if (!navHoveringRef.current) setNavPeekOpen(false);
      }, navAutoHideMs);
    }
    return () => clearNavHideTimer();
  }, [navAutoHide, navAutoHideMs]);

  useEffect(() => {
    return () => {
      if (splitAnimTimerRef.current) window.clearTimeout(splitAnimTimerRef.current);
      if (navHideTimerRef.current) window.clearTimeout(navHideTimerRef.current);
      if (closeTargetTimerRef.current) window.clearTimeout(closeTargetTimerRef.current);
    };
  }, []);

  const triggerSplitAnimation = (mode: 'left-curtain' | 'right-drawer') => {
    if (splitAnimTimerRef.current) window.clearTimeout(splitAnimTimerRef.current);
    setSplitAnimMode(mode);
    splitAnimTimerRef.current = window.setTimeout(() => {
      setSplitAnimMode('none');
      splitAnimTimerRef.current = null;
    }, 480);
  };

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
      setInviteQuota(cfg.inviteQuota || null);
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

  const refreshInviteQuota = async () => {
    if (quotaRefreshing) return;
    setQuotaRefreshing(true);
    try {
      const res = await api.inviteStatus();
      setInviteQuota(res.inviteQuota || null);
      setBoot((prev) => (prev ? { ...prev, inviteQuota: res.inviteQuota || null } : prev));
    } catch {
      await loadBootstrap();
    } finally {
      setQuotaRefreshing(false);
    }
  };

  const handleImportInviteCodes = async (codes: string) => {
    tourAutoAttemptedRef.current = true;
    const prevMetered = Boolean(inviteQuota?.metered);
    const res = await api.importInvites(codes);
    try {
      delete (window as any).__ZT_HOME_INIT__;
    } catch {}
    if (res.inviteQuota) {
      setInviteQuota(res.inviteQuota);
      setBoot((prev) => (prev ? { ...prev, unlocked: true, inviteQuota: res.inviteQuota } : prev));
      if (prevMetered !== Boolean(res.inviteQuota.metered)) {
        setHomeJumpKey((k) => k + 1);
        setLibJumpKey((k) => k + 1);
      }
    } else {
      await loadBootstrap();
    }
    setPurchasePrompt(null);
    return res;
  };

  const handleRemoveInviteCode = async (code: string) => {
    tourAutoAttemptedRef.current = true;
    const prevMetered = Boolean(inviteQuota?.metered);
    const res = await api.removeInvite(code);
    try {
      delete (window as any).__ZT_HOME_INIT__;
    } catch {}
    if (res.loggedOut) {
      setActiveTarget(null);
      setReaderStack([]);
      setRightPaneClosed(false);
      setPurchasePrompt(null);
      setInviteQuota(null);
      await loadBootstrap();
      return res;
    }
    if (res.inviteQuota) {
      setInviteQuota(res.inviteQuota);
      setBoot((prev) => (prev ? { ...prev, inviteQuota: res.inviteQuota } : prev));
      if (activeTarget && res.inviteQuota.metered) {
        const nextUnlocked = new Set(res.inviteQuota.unlockedKeys || []);
        const isCurrentFreeQuote =
          activeTarget.kind === 'article' &&
          (Boolean(activeTarget.isQuote) ||
            (!activeTarget.coverPic &&
              Boolean(activeTarget.title) &&
              !activeTarget.title!.includes('｜') &&
              parseZhitiaoTitle(activeTarget.title, { coverPic: activeTarget.coverPic }).isQuote));
        if (!isCurrentFreeQuote && !nextUnlocked.has(`${activeTarget.kind}:${activeTarget.id}`)) {
          setActiveTarget(null);
          setReaderStack([]);
        }
      }
      if (prevMetered !== Boolean(res.inviteQuota.metered)) {
        setHomeJumpKey((k) => k + 1);
        setLibJumpKey((k) => k + 1);
      }
    } else {
      await loadBootstrap();
    }
    return res;
  };

  const handleSwitchInviteCode = async (newCode: string) => {
    tourAutoAttemptedRef.current = true;
    await api.unlockGate(newCode, 'invite');
    try {
      delete (window as any).__ZT_HOME_INIT__;
    } catch {}
    setActiveTarget(null);
    setReaderStack([]);
    setRightPaneClosed(false);
    setPurchasePrompt(null);
    await loadBootstrap();
    setHomeJumpKey((k) => k + 1);
    setLibJumpKey((k) => k + 1);
  };

  const handleLogoutInvite = async () => {
    await api.logoutGate();
    try {
      delete (window as any).__ZT_HOME_INIT__;
    } catch {}
    setActiveTarget(null);
    setReaderStack([]);
    setRightPaneClosed(false);
    setPurchasePrompt(null);
    setInviteQuota(null);
    await loadBootstrap();
  };

  useEffect(() => {
    setVisitedTabs((prev) => (prev[nav] ? prev : { ...prev, [nav]: true }));
  }, [nav]);

  useEffect(() => {
    if (basket.length > 0 || externalBundleReq) {
      setBasketEverActive(true);
    }
  }, [basket.length, externalBundleReq]);

  // Idle-preload ReaderPane, DiscoverPage, SearchPage & LibraryPage chunks right after first paint
  useEffect(() => {
    if (!boot || (!boot.unlocked && boot.gateMode !== 'open')) return;
    const timer = window.setTimeout(() => {
      void import('./components/reader/ReaderPane');
      void import('./pages/DiscoverPage');
      void import('./pages/SearchPage');
      void import('./pages/LibraryPage');
    }, 900);
    return () => window.clearTimeout(timer);
  }, [boot?.unlocked, boot?.gateMode]);

  useEffect(() => {
    if (boot) {
      if (boot.siteTitle) document.title = boot.siteTitle;
      // Verify with API if SSR bootstrap says locked or lacks accountConfigured flag
      if ((!boot.unlocked && boot.gateMode !== 'open') || boot.accountConfigured === undefined) {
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

  const navCollapsed = navAutoHide ? !navPeekOpen : Boolean(prefs.navCollapsed);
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

  const isItemFreeOrUnlocked = (item: {
    kind: ContentKind;
    id: string;
    title?: string;
    coverPic?: string;
    isQuote?: boolean;
    unlockedHint?: boolean;
  }): boolean => {
    if (!isMeteredVisitor) return true;
    if (item.unlockedHint) return true;
    if (unlockedKeys.has(`${item.kind}:${item.id}`)) return true;
    if (item.kind === 'article') {
      if (item.isQuote) return true;
      if (!item.coverPic && item.title) {
        const parsed = parseZhitiaoTitle(item.title, { coverPic: item.coverPic });
        if (parsed.isQuote && !item.title.includes('｜')) return true;
      }
    }
    return false;
  };

  const kindLabelOf = (kind: ContentKind) =>
    kind === 'topic' ? '作文真题 · 解析与范文' : kind === 'post' ? '练笔作品' : '文章 / 范文 / 素材';

  const unlockItemsOnServer = async (items: Array<{ kind: ContentKind; id: string; title?: string }>) => {
    const res = await api.unlockInviteItems(items);
    if (res.inviteQuota) {
      setInviteQuota(res.inviteQuota);
      setBoot((prev) => (prev ? { ...prev, inviteQuota: res.inviteQuota } : prev));
    }
    return res;
  };

  const openFromFeedDirect = (t: ReaderTarget) => {
    if (closeTargetTimerRef.current) {
      window.clearTimeout(closeTargetTimerRef.current);
      closeTargetTimerRef.current = null;
    }
    const cleanTitle = formatZhitiaoInlineTitle(t.title || `${t.kind} #${t.id}`, { coverPic: t.coverPic }) || `${t.kind} #${t.id}`;
    const cleanTarget: ReaderTarget = { ...t, title: cleanTitle };
    if (!splitCollapsed && (!activeTarget || rightPaneClosed)) {
      triggerSplitAnimation('right-drawer');
    }
    setRightPaneClosed(false);
    setReaderStack([]);
    setActiveTarget(cleanTarget);
    setHistory(pushHistory({ kind: cleanTarget.kind, id: cleanTarget.id, title: cleanTitle, subtitle: cleanTarget.subtitle, coverPic: cleanTarget.coverPic, isQuote: cleanTarget.isQuote }));
  };

  const openLinkedTargetDirect = (t: ReaderTarget) => {
    if (closeTargetTimerRef.current) {
      window.clearTimeout(closeTargetTimerRef.current);
      closeTargetTimerRef.current = null;
    }
    const cleanTitle = formatZhitiaoInlineTitle(t.title || `${t.kind} #${t.id}`, { coverPic: t.coverPic }) || `${t.kind} #${t.id}`;
    const cleanTarget: ReaderTarget = { ...t, title: cleanTitle };
    if (!splitCollapsed && (!activeTarget || rightPaneClosed)) {
      triggerSplitAnimation('right-drawer');
    }
    setRightPaneClosed(false);
    setReaderStack((prev) => {
      if (!activeTarget || (activeTarget.kind === cleanTarget.kind && activeTarget.id === cleanTarget.id)) return prev;
      return [...prev.slice(-14), activeTarget];
    });
    setActiveTarget(cleanTarget);
    setHistory(pushHistory({ kind: cleanTarget.kind, id: cleanTarget.id, title: cleanTitle, subtitle: cleanTarget.subtitle, coverPic: cleanTarget.coverPic, isQuote: cleanTarget.isQuote }));
  };

  const openFromFeed = (t: ReaderTarget) => {
    if (isItemFreeOrUnlocked(t)) {
      openFromFeedDirect(t);
      return;
    }
    const cleanTitle = formatZhitiaoInlineTitle(t.title || `${t.kind} #${t.id}`, { coverPic: t.coverPic }) || `${t.kind} #${t.id}`;
    setPurchasePrompt({
      mode: 'read',
      title: cleanTitle,
      subtitle: t.subtitle,
      kindLabel: kindLabelOf(t.kind),
      totalCount: 1,
      accessibleCount: 0,
      lockedItems: [{ kind: t.kind, id: t.id, title: cleanTitle, subtitle: t.subtitle, coverPic: t.coverPic }],
      onConfirmUnlockAll: async () => {
        await unlockItemsOnServer([{ kind: t.kind, id: t.id, title: cleanTitle }]);
        setPurchasePrompt(null);
        openFromFeedDirect(t);
      },
    });
  };

  const openLinkedTarget = (t: ReaderTarget) => {
    if (isItemFreeOrUnlocked(t)) {
      openLinkedTargetDirect(t);
      return;
    }
    const cleanTitle = formatZhitiaoInlineTitle(t.title || `${t.kind} #${t.id}`, { coverPic: t.coverPic }) || `${t.kind} #${t.id}`;
    setPurchasePrompt({
      mode: 'read',
      title: cleanTitle,
      subtitle: t.subtitle,
      kindLabel: kindLabelOf(t.kind),
      totalCount: 1,
      accessibleCount: 0,
      lockedItems: [{ kind: t.kind, id: t.id, title: cleanTitle, subtitle: t.subtitle, coverPic: t.coverPic }],
      onConfirmUnlockAll: async () => {
        await unlockItemsOnServer([{ kind: t.kind, id: t.id, title: cleanTitle }]);
        setPurchasePrompt(null);
        openLinkedTargetDirect(t);
      },
    });
  };

  const handleToggleBasket = (item: { kind: ContentKind; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => {
    const cleanItem = { ...item, title: formatZhitiaoInlineTitle(item.title, { coverPic: item.coverPic }) || item.title };
    // Always allow removing from basket without prompting
    if (isInBasket(cleanItem.kind, cleanItem.id) || isItemFreeOrUnlocked(cleanItem)) {
      setBasket(toggleBasketItem(cleanItem));
      return;
    }
    setPurchasePrompt({
      mode: 'basket',
      title: cleanItem.title,
      subtitle: cleanItem.subtitle,
      kindLabel: kindLabelOf(cleanItem.kind),
      totalCount: 1,
      accessibleCount: 0,
      lockedItems: [cleanItem],
      onConfirmUnlockAll: async () => {
        await unlockItemsOnServer([{ kind: cleanItem.kind, id: cleanItem.id, title: cleanItem.title }]);
        setPurchasePrompt(null);
        setBasket(toggleBasketItem(cleanItem));
      },
    });
  };

  const handleBatchAddBasket = (
    items: Array<{ kind: ContentKind; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }>,
    label = '批量加入下载篮'
  ) => {
    const cleanItems = items
      .filter((it) => it?.id && !isInBasket(it.kind, it.id))
      .map((it) => ({ ...it, title: formatZhitiaoInlineTitle(it.title, { coverPic: it.coverPic }) || it.title }));
    if (!cleanItems.length) return;
    if (!isMeteredVisitor) {
      let next = basket;
      for (const it of cleanItems) next = toggleBasketItem(it);
      setBasket(next);
      return;
    }
    const accessible = cleanItems.filter((it) => isItemFreeOrUnlocked(it));
    const locked = cleanItems.filter((it) => !isItemFreeOrUnlocked(it));
    if (locked.length === 0) {
      let next = basket;
      for (const it of accessible) next = toggleBasketItem(it);
      setBasket(next);
      return;
    }
    setPurchasePrompt({
      mode: 'batch-basket',
      title: label,
      kindLabel: `共 ${cleanItems.length} 篇待入篮`,
      totalCount: cleanItems.length,
      accessibleCount: accessible.length,
      lockedItems: locked,
      onConfirmUnlockAll: async () => {
        await unlockItemsOnServer(locked.map((x) => ({ kind: x.kind, id: x.id, title: x.title })));
        setPurchasePrompt(null);
        let next = basket;
        for (const it of cleanItems) next = toggleBasketItem(it);
        setBasket(next);
      },
      onProceedAccessibleOnly:
        accessible.length > 0
          ? () => {
              setPurchasePrompt(null);
              let next = basket;
              for (const it of accessible) next = toggleBasketItem(it);
              setBasket(next);
            }
          : undefined,
    });
  };

  const handleStartClientBundle = async (req: ClientBundleRequest) => {
    if (!isMeteredVisitor) {
      setBasketEverActive(true);
      setExternalBundleReq(req);
      return;
    }
    if (bundleCheckBusyRef.current) return;
    bundleCheckBusyRef.current = true;
    try {
      const resolved = await resolveBundleTargetList(req);
      const allItems = resolved.items;
      if (!allItems.length) {
        setBasketEverActive(true);
        setExternalBundleReq(req);
        return;
      }
      const accessible = allItems.filter((it) => isItemFreeOrUnlocked(it));
      const locked = allItems.filter((it) => !isItemFreeOrUnlocked(it));
      if (locked.length === 0) {
        setBasketEverActive(true);
        setExternalBundleReq({
          ...req,
          scope: 'basket',
          title: resolved.bundleTitle,
          items: allItems.map((x) => ({ kind: x.kind, id: x.id })),
        });
        return;
      }
      setPurchasePrompt({
        mode: 'bundle',
        title: resolved.bundleTitle || req.title || '整本打包下载',
        kindLabel: req.scope === 'monthly' ? '范文月刊整期打包' : '精选合集整本打包',
        totalCount: allItems.length,
        accessibleCount: accessible.length,
        lockedItems: locked,
        onConfirmUnlockAll: async () => {
          await unlockItemsOnServer(locked.map((x) => ({ kind: x.kind, id: x.id, title: x.title })));
          setPurchasePrompt(null);
          setBasketEverActive(true);
          setExternalBundleReq({
            ...req,
            scope: 'basket',
            title: resolved.bundleTitle,
            items: allItems.map((x) => ({ kind: x.kind, id: x.id })),
          });
        },
        onProceedAccessibleOnly:
          accessible.length > 0
            ? () => {
                setPurchasePrompt(null);
                setBasketEverActive(true);
                setExternalBundleReq({
                  ...req,
                  scope: 'basket',
                  title: `${resolved.bundleTitle}_已购${accessible.length}篇`,
                  items: accessible.map((x) => ({ kind: x.kind, id: x.id })),
                });
              }
            : undefined,
      });
    } catch {
      setBasketEverActive(true);
      setExternalBundleReq(req);
    } finally {
      bundleCheckBusyRef.current = false;
    }
  };

  const handleRequireBasketUnlock = (
    items: BasketItem[],
    title: string,
    onReady: (allowedItems: BasketItem[]) => void
  ) => {
    const accessible = items.filter((it) => isItemFreeOrUnlocked(it));
    const locked = items.filter((it) => !isItemFreeOrUnlocked(it));
    if (locked.length === 0) {
      onReady(items);
      return;
    }
    setPurchasePrompt({
      mode: 'bundle',
      title,
      kindLabel: '下载篮导出前确认',
      totalCount: items.length,
      accessibleCount: accessible.length,
      lockedItems: locked as PurchasePromptItem[],
      onConfirmUnlockAll: async () => {
        await unlockItemsOnServer(locked.map((x) => ({ kind: x.kind, id: x.id, title: x.title })));
        setPurchasePrompt(null);
        onReady(items);
      },
      onProceedAccessibleOnly:
        accessible.length > 0
          ? () => {
              setPurchasePrompt(null);
              onReady(accessible);
            }
          : undefined,
    });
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
    setLibMonId(null);
    setLibJumpKey((k) => k + 1);
    setNav('library');
    if (!isWide) {
      setActiveTarget(null);
      setReaderStack([]);
    }
  };

  const jumpMonthlyFromReader = (mid: string) => {
    setLibTab('monthly');
    setLibMonId(mid);
    setLibColId(null);
    setLibJumpKey((k) => k + 1);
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

  const effectiveActiveTarget = rightPaneClosed ? null : activeTarget;

  const feedContent = (
    <>
      <div className={nav === 'home' ? 'block' : 'hidden'}>
        <HomePage
          key={homeJumpKey}
          exposure={exp}
          grade={prefs.grade}
          initialSubTab={homeSub}
          activeTarget={effectiveActiveTarget}
          isInBasket={isInBasket}
          onToggleBasket={handleToggleBasket}
          onBatchAddBasket={handleBatchAddBasket}
          onOpenTarget={openFromFeed}
          metered={isMeteredVisitor}
          unlockedKeys={unlockedKeys}
          onJumpSearch={(w) => {
            if (w) setSearchWord(w);
            setNav('search');
          }}
          onJumpMonthly={(mid) => {
            setLibTab('monthly');
            setLibMonId(mid);
            setLibColId(null);
            setLibJumpKey((k) => k + 1);
            setNav('library');
          }}
          onFeedHealthChange={handleHomeHealthChange}
        />
      </div>
      {visitedTabs.discover && (
        <div className={nav === 'discover' ? 'block' : 'hidden'}>
          <Suspense fallback={paneFallback}>
            <DiscoverPage
              exposure={exp}
              grade={prefs.grade}
              activeTarget={effectiveActiveTarget}
              isInBasket={isInBasket}
              onToggleBasket={handleToggleBasket}
              onOpenTarget={openFromFeed}
              metered={isMeteredVisitor}
              unlockedKeys={unlockedKeys}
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
                  setLibJumpKey((k) => k + 1);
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
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              initialTab={libTab}
              initialCollectionId={libColId}
              initialMonthlyId={libMonId}
              activeTarget={effectiveActiveTarget}
              isInBasket={isInBasket}
              onToggleBasket={handleToggleBasket}
              onOpenTarget={openFromFeed}
              metered={isMeteredVisitor}
              unlockedKeys={unlockedKeys}
              onStartClientBundle={handleStartClientBundle}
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
              activeTarget={effectiveActiveTarget}
              isInBasket={isInBasket}
              onToggleBasket={handleToggleBasket}
              onBatchAddBasket={handleBatchAddBasket}
              onOpenTarget={openFromFeed}
              metered={isMeteredVisitor}
              unlockedKeys={unlockedKeys}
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
              showPurchasedTab={showPurchasedTab}
              purchasedCount={purchasedCount}
              purchasedRefreshKey={purchasedRefreshKey}
              inviteQuota={inviteQuota}
              isInBasket={isInBasket}
              onToggleBasket={handleToggleBasket}
              onBatchAddBasket={handleBatchAddBasket}
              onOpenSwitchInvite={() => setSwitchInviteOpen(true)}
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

  const isRightVisible = Boolean(activeTarget) && !rightPaneClosed;
  const hideFeedOnDesktop = isWide && splitCollapsed && Boolean(activeTarget) && !rightPaneClosed;
  const hideRightPaneOnDesktop = !isRightVisible;
  const showSplitDivider = isWide && !splitCollapsed && Boolean(activeTarget) && !rightPaneClosed;
  const useLeftCurtainAxis =
    splitAnimMode === 'left-curtain' ||
    (Boolean(activeTarget) && !rightPaneClosed && splitAnimMode !== 'right-drawer');
  const splitEase = 'cubic-bezier(0.16, 1, 0.3, 1)';
  const rightWorkbenchPx = Math.max(320, stageWidth - feedWidth - 10);

  const setSplitMode = (nextCollapsed: boolean) => {
    if (closeTargetTimerRef.current) {
      window.clearTimeout(closeTargetTimerRef.current);
      closeTargetTimerRef.current = null;
    }
    const mode = activeTarget && !rightPaneClosed ? 'left-curtain' : 'right-drawer';
    triggerSplitAnimation(mode);
    if (!nextCollapsed) setRightPaneClosed(false);
    updatePrefs({ ...prefs, splitCollapsed: nextCollapsed });
  };

  const closeRightPane = () => {
    if (closeTargetTimerRef.current) {
      window.clearTimeout(closeTargetTimerRef.current);
      closeTargetTimerRef.current = null;
    }
    triggerSplitAnimation('right-drawer');
    setRightPaneClosed(true);
    if (activeTarget) {
      closeTargetTimerRef.current = window.setTimeout(() => {
        setActiveTarget(null);
        setReaderStack([]);
        setRightPaneClosed(false);
        closeTargetTimerRef.current = null;
      }, 450);
    } else {
      setRightPaneClosed(false);
    }
  };

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden flex flex-col md:flex-row bg-[#F7F6F2] text-[#1F1E1B]">
      {/* ==================== DESKTOP / LANDSCAPE SLIDE-IN / SLIDE-OUT LEFT SIDEBAR ==================== */}
      <div
        data-collapsed={navCollapsed ? 'true' : 'false'}
        style={{
          width: navCollapsed ? 0 : 208,
          minWidth: navCollapsed ? 0 : 208,
          transition: 'width 380ms cubic-bezier(0.32, 0.72, 0, 1), min-width 380ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
        className="no-print hidden md:block zt-sidebar-shell"
      >
        <aside
          ref={navRailRef}
          data-tour="pc-sidebar"
          aria-hidden={navCollapsed}
          data-collapsed={navCollapsed ? 'true' : 'false'}
          onMouseEnter={() => {
            navHoveringRef.current = true;
            clearNavHideTimer();
            if (navAutoHide) setNavPeekOpen(true);
          }}
          onMouseLeave={() => {
            navHoveringRef.current = false;
            if (navAutoHide) scheduleNavAutoHide();
          }}
          style={{
            width: 208,
            transform: navCollapsed ? 'translate3d(-100%, 0, 0)' : 'translate3d(0, 0, 0)',
            opacity: navCollapsed ? 0 : 1,
            transition: 'transform 380ms cubic-bezier(0.32, 0.72, 0, 1), opacity 260ms ease',
            pointerEvents: navCollapsed ? 'none' : 'auto',
          }}
          className="zt-sidebar-rail flex flex-col bg-white border-r border-[#EBE8E0] py-4 px-3.5 justify-between"
        >
          <div className="space-y-5">
            {/* Brand Logo + Auto-Hide Pin & Slide-Out Collapse Buttons */}
            <div className="flex items-center justify-between px-1 gap-1.5">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-[#C3241E] text-white flex items-center justify-center font-serif-zt font-bold text-base shrink-0 shadow-xs">
                  纸
                </div>
                <div className="min-w-0">
                  <p className="font-serif-zt font-bold text-[15px] truncate leading-tight">{boot.siteTitle || '纸条阅览器'}</p>
                  {boot.siteSubtitle && <p className="text-[10px] text-[#8C887E] truncate">{boot.siteSubtitle}</p>}
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  onClick={() => {
                    if (!navAutoHide) {
                      navHoveringRef.current = true;
                      clearNavHideTimer();
                      setNavPeekOpen(true);
                      updatePrefs({ ...prefs, navAutoHide: true, navCollapsed: false });
                    } else {
                      clearNavHideTimer();
                      setNavPeekOpen(false);
                      updatePrefs({ ...prefs, navAutoHide: false, navCollapsed: false });
                    }
                  }}
                  className={`flex p-1.5 rounded-lg cursor-pointer shrink-0 transition ${
                    navAutoHide
                      ? 'bg-[#FCEAEA] text-[#C3241E]'
                      : 'text-[#9A968C] hover:text-[#1F1E1B] hover:bg-[#F7F6F2]'
                  }`}
                  title={navAutoHide ? `已开启自动隐藏（离开 ${navAutoHideSec}s 后收起），点击恢复固定常驻` : `开启左边栏自动隐藏（离开 ${navAutoHideSec}s 后自动收起）`}
                  aria-label="切换左边栏自动隐藏"
                >
                  {navAutoHide ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => {
                    if (navAutoHide) {
                      clearNavHideTimer();
                      navHoveringRef.current = false;
                      setNavPeekOpen(false);
                    } else {
                      updatePrefs({ ...prefs, navCollapsed: true });
                    }
                  }}
                  className="flex p-1.5 rounded-lg text-[#9A968C] hover:text-[#1F1E1B] hover:bg-[#F7F6F2] cursor-pointer shrink-0 transition"
                  title="滑出收起边栏"
                  aria-label="滑出收起边栏"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Primary Nav */}
            <nav className="space-y-1">
              {visibleNav.map(({ key, label, icon: Icon }) => {
                const active = nav === key;
                return (
                  <button
                    key={key}
                    data-tour={`pc-nav-${key}`}
                    onClick={() => {
                      setNav(key);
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

          {/* Bottom Controls: Re-open Split / Right Pane + Exclusive Sidebar Settings + Offline Badge */}
          <div className="space-y-2 px-0.5">
            {splitCollapsed && (
              <button
                onClick={() => setSplitMode(false)}
                className="w-full flex items-center justify-start gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-[#5E5B54] hover:bg-[#F7F6F2] cursor-pointer transition"
                title="开启横屏双栏分屏"
              >
                <PanelRightOpen className="w-4 h-4 shrink-0 text-[#C3241E]" />
                <span className="truncate">开启横屏分栏</span>
              </button>
            )}

            {prefs.basketBallHidden && basket.length > 0 && (
              <button
                onClick={() => {
                  setBasketEverActive(true);
                  setBasketOpenSeq((n) => n + 1);
                }}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FCEAEA]/70 hover:bg-[#FCEAEA] text-xs font-medium text-[#C3241E] cursor-pointer transition"
                title="打开下载篮（当前已关闭页面悬浮球）"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 shrink-0" />
                  <span className="truncate">下载篮</span>
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-white text-[10px] font-bold shrink-0">
                  {basket.length}
                </span>
              </button>
            )}

            <button
              data-tour="pc-settings-btn"
              onClick={() => setSettingsOpen(true)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium text-[#1F1E1B] cursor-pointer transition"
              title="网站设置"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Settings className="w-4 h-4 shrink-0 text-[#C3241E]" />
                <span className="truncate">设置</span>
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {isMeteredVisitor && (
                  <span className="px-1.5 py-0.5 rounded-md bg-[#FCEAEA] border border-[#F3D1D0] text-[10px] font-semibold text-[#C3241E] whitespace-nowrap">
                    余 {Math.max(0, Number(inviteQuota?.remaining ?? 0))} 额
                  </span>
                )}
                <span className="px-1.5 py-0.5 rounded-md bg-white border border-[#E5E1D6] text-[10px] text-[#6E6B64] whitespace-nowrap">
                  {currentGradeLabel}
                </span>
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

      {/* Invisible Full-Height Left Screen Edge Sensor for Auto-Hide Sidebar */}
      {navAutoHide && navCollapsed && (
        <div
          onMouseEnter={() => {
            clearNavHideTimer();
            setNavPeekOpen(true);
          }}
          className="no-print hidden md:block fixed left-0 top-0 bottom-0 w-3.5 z-40"
          aria-hidden="true"
        />
      )}

      {/* Desktop Left-Edge Floating Trigger to Slide Sidebar Back In */}
      <button
        onClick={() => {
          clearNavHideTimer();
          if (navAutoHide) setNavPeekOpen(true);
          else updatePrefs({ ...prefs, navCollapsed: false });
        }}
        onMouseEnter={() => {
          if (navAutoHide) {
            clearNavHideTimer();
            setNavPeekOpen(true);
          }
        }}
        data-visible={navCollapsed ? 'true' : 'false'}
        style={{
          transform: navCollapsed ? 'translate3d(0, -50%, 0)' : 'translate3d(-120%, -50%, 0)',
          opacity: navCollapsed ? 1 : 0,
          pointerEvents: navCollapsed ? 'auto' : 'none',
          transition: 'transform 340ms cubic-bezier(0.32, 0.72, 0, 1) 90ms, opacity 240ms ease 90ms, background-color 150ms ease, color 150ms ease',
        }}
        className="no-print hidden md:flex fixed left-0 top-1/2 z-40 zt-sidebar-trigger flex-col items-center gap-1.5 py-3 px-1.5 rounded-r-2xl bg-white/95 backdrop-blur-xs border border-l-0 border-[#E5DFD3] shadow-md text-[#5E5B54] hover:text-[#C3241E] hover:bg-[#FCEAEA]/60 cursor-pointer"
        title={navAutoHide ? '移至左侧边缘自动滑出边栏' : '滑入展开左侧边栏'}
        aria-label="展开左侧边栏"
      >
        <PanelLeftOpen className="w-4 h-4 text-[#C3241E]" />
        <span className="text-[10px] font-medium [writing-mode:vertical-rl] tracking-widest">边栏</span>
      </button>

      {/* ==================== WORKSPACE STAGE (Feed + Divider + Split Reader/Workbench) ==================== */}
      <div ref={stageRef} className="flex-1 min-w-0 flex flex-col md:flex-row md:h-full md:overflow-hidden relative">
        {/* ==================== CENTER FEED COLUMN ==================== */}
        <section
          data-tour="feed-main"
          aria-hidden={hideFeedOnDesktop}
          style={
            isWide
              ? useLeftCurtainAxis
                ? {
                    // Left-curtain axis (Post open & toggling split mode): pixel-to-pixel 0px <-> feedWidth; right ReaderPane stays flex:1
                    flex: '0 0 auto',
                    width: hideFeedOnDesktop ? 0 : feedWidth,
                    minWidth: 0,
                    overflowX: 'hidden',
                    pointerEvents: hideFeedOnDesktop ? 'none' : 'auto',
                    borderRightWidth: hideFeedOnDesktop ? 0 : 1,
                    transition: isDraggingSplit || splitAnimMode !== 'left-curtain' ? 'none' : `width 440ms ${splitEase}`,
                  }
                : {
                    // Right-drawer axis (closing/re-opening right pane or empty workbench): feed stays flex:1 while <main> animates 0px <-> rightWorkbenchPx
                    flex: '1 1 0%',
                    minWidth: 0,
                    overflowX: 'hidden',
                    borderRightWidth: hideRightPaneOnDesktop ? 0 : 1,
                  }
              : undefined
          }
          className={`flex-1 md:overflow-y-auto ${
            hideRightPaneOnDesktop ? 'bg-[#F7F6F2]' : 'md:border-r border-[#EBE8E0]'
          }`}
        >
          <div
            style={
              isWide
                ? useLeftCurtainAxis
                  ? {
                      // Lock inner width while folding so cards NEVER squish/reflow during curtain animation
                      minWidth: `${feedWidth}px`,
                      width: `${feedWidth}px`,
                      transform: hideFeedOnDesktop ? 'scale(0.95) translate3d(-22px, 0, 0)' : 'scale(1) translate3d(0, 0, 0)',
                      opacity: hideFeedOnDesktop ? 0 : 1,
                      filter: hideFeedOnDesktop ? 'blur(1.5px)' : 'blur(0px)',
                    }
                  : {
                      maxWidth: hideRightPaneOnDesktop ? '56rem' : '100%',
                      marginLeft: 'auto',
                      marginRight: 'auto',
                      width: '100%',
                    }
                : undefined
            }
            className="zt-split-folio-inner w-full"
          >
            {(boot.accountConfigured === false || (!boot.offlineOnly && homeHealth.unconfiguredOrFailed)) && (
              <div className="mx-4 mt-3 mb-1 p-4 rounded-2xl bg-[#FAF5E8] border border-[#E5CE96] text-[#6B4E16] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-5 h-5 text-[#B87D14] shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-xs sm:text-sm font-bold text-[#5A3F0E]">
                      {boot.accountConfigured === false ? '尚未配置纸条账号凭证' : '暂未获取到云端内容（账号未配置或凭证已失效）'}
                    </p>
                    <p className="text-[11px] sm:text-xs text-[#7C5B19] leading-relaxed">
                      {boot.localAdminEntry
                        ? '请前往管理后台完成「纸条账号管理」登录配置；配置生效并成功获取内容后，将自动触发新手功能引导。'
                        : '请联系管理员在服务器本机打开管理后台（入口见 api/data/ADMIN_BOOTSTRAP.txt）完成账号登录配置。'}
                    </p>
                  </div>
                </div>
                {boot.localAdminEntry && (
                  <a
                    href={`${boot.localAdminEntry}?tab=account`}
                    className="shrink-0 inline-flex items-center justify-center gap-1 px-4 py-2 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-semibold shadow-xs transition whitespace-nowrap"
                  >
                    <span>打开后台配置</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}
            <ErrorBoundary label={`feed-${nav}`}>{feedContent}</ErrorBoundary>
          </div>
        </section>

        {/* ==================== INTERACTIVE DRAG RESIZE HANDLE (Animated Seam) ==================== */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-hidden={!showSplitDivider}
          aria-label="拖动调整分栏宽度"
          title="拖动调整分栏宽度"
          onPointerDown={showSplitDivider ? startSplitResize : undefined}
          onDoubleClick={showSplitDivider ? () => updatePrefs({ ...prefs, feedWidth: 440 }) : undefined}
          style={{
            width: showSplitDivider ? 10 : 0,
            opacity: showSplitDivider ? 1 : 0,
            pointerEvents: showSplitDivider ? 'auto' : 'none',
          }}
          className={`no-print hidden md:flex zt-split-divider shrink-0 cursor-col-resize items-center justify-center relative group select-none overflow-hidden ${
            isDraggingSplit ? 'bg-[#C3241E]/20' : 'bg-[#F2F0EA]/60 hover:bg-[#C3241E]/15'
          }`}
        >
          <div
            style={{
              transform: showSplitDivider ? 'scaleY(1)' : 'scaleY(0.35)',
              opacity: showSplitDivider ? 1 : 0,
            }}
            className="zt-split-divider-pill w-1 h-10 rounded-full bg-[#D5CFC0] group-hover:bg-[#C3241E]/70 flex items-center justify-center"
          >
            <GripVertical className="w-3 h-3 text-[#76736B] group-hover:text-[#C3241E] opacity-70" />
          </div>
        </div>

        {/* ==================== LANDSCAPE / DESKTOP SPLIT READER WORKBENCH ==================== */}
        <main
          aria-hidden={hideRightPaneOnDesktop}
          style={
            useLeftCurtainAxis
              ? {
                  // Left-curtain axis: continuously flex:1 so ReaderPane expands/docks smoothly with zero unmount
                  flex: '1 1 0%',
                  minWidth: 0,
                  opacity: 1,
                  pointerEvents: 'auto',
                  boxShadow: !splitCollapsed ? '-10px 0 28px -18px rgba(31, 30, 27, 0.16)' : 'none',
                }
              : {
                  // Right-drawer axis: pixel-to-pixel 0px <-> rightWorkbenchPx slide open/close
                  flex: '0 0 auto',
                  width: hideRightPaneOnDesktop ? 0 : rightWorkbenchPx,
                  minWidth: 0,
                  opacity: hideRightPaneOnDesktop ? 0 : 1,
                  pointerEvents: hideRightPaneOnDesktop ? 'none' : 'auto',
                  boxShadow: !hideRightPaneOnDesktop ? '-10px 0 28px -18px rgba(31, 30, 27, 0.16)' : 'none',
                  transition: isDraggingSplit || splitAnimMode !== 'right-drawer' ? 'none' : `width 440ms ${splitEase}, opacity 280ms ease`,
                }
          }
          className="hidden md:flex zt-split-reader-surface min-w-0 h-full bg-white flex-col overflow-hidden"
        >
          {isWide && activeTarget ? (
            <div
              className="h-full w-full flex flex-col zt-reader-pane-awake"
              style={splitAnimMode === 'right-drawer' ? { minWidth: rightWorkbenchPx } : undefined}
            >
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
                    onToggleBookmark={(item) =>
                      setBookmarks(
                        toggleBookmark({ ...item, title: formatZhitiaoInlineTitle(item.title, { coverPic: item.coverPic }) || item.title })
                      )
                    }
                    onToggleBasket={handleToggleBasket}
                    inviteQuota={inviteQuota}
                    onUnlockSingleTarget={async (t) => {
                      await unlockItemsOnServer([{ kind: t.kind, id: t.id, title: t.title }]);
                      return true;
                    }}
                    onRefreshQuota={refreshInviteQuota}
                    onOpenSwitchInvite={() => setSwitchInviteOpen(true)}
                    onAddExcerpt={(quote, title, author) =>
                      setExcerpts(addExcerpt({ text: quote, sourceTitle: formatZhitiaoInlineTitle(title) || title, sourceAuthor: author, target: activeTarget }))
                    }
                    onOpenPoster={(quote, title, author) => setPosterState({ open: true, quote, title: formatZhitiaoInlineTitle(title) || title, author })}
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
                    onCloseRightPane={!splitCollapsed ? closeRightPane : undefined}
                    onCollapseSplit={!splitCollapsed ? () => setSplitMode(true) : undefined}
                    onOpenSplit={splitCollapsed ? () => setSplitMode(false) : undefined}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          ) : (
            <div className="flex-1 bg-white" />
          )}
        </main>
      </div>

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
            onToggleBasket={handleToggleBasket}
            inviteQuota={inviteQuota}
            onUnlockSingleTarget={async (t) => {
              await unlockItemsOnServer([{ kind: t.kind, id: t.id, title: t.title }]);
              return true;
            }}
            onRefreshQuota={refreshInviteQuota}
            onOpenSwitchInvite={() => setSwitchInviteOpen(true)}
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
      <nav data-tour="mobile-bottom-nav" className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-sm border-t border-[#EBE8E0] flex items-center justify-around pt-1.5 pb-safe">
        {visibleNav.map(({ key, label, icon: Icon }) => {
          const active = nav === key;
          return (
            <button
              key={key}
              data-tour={`mobile-nav-${key}`}
              onClick={() => setNav(key)}
              className={`flex flex-col items-center gap-0.5 px-1.5 py-1 cursor-pointer whitespace-nowrap ${active ? 'text-[#C3241E]' : 'text-[#8C887E]'}`}
            >
              <Icon className="w-5 h-5" />
              <span className={`text-[10px] ${active ? 'font-bold' : ''}`}>{label}</span>
            </button>
          );
        })}
        <button
          data-tour="mobile-settings-btn"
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
      {(tourOpen || basketEverActive || basket.length > 0 || Boolean(externalBundleReq) || basketOpenSeq > 0) && (
        <Suspense fallback={null}>
          <FloatingBasketDrawer
            basket={basket}
            allowBatchZip={exp.batch_download}
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            onRemove={(item) => setBasket(toggleBasketItem(item))}
            onClear={() => setBasket(clearBasket())}
            onOpenItem={openFromFeed}
            externalBundleReq={externalBundleReq}
            onClearExternalBundleReq={() => setExternalBundleReq(null)}
            openTrigger={basketOpenSeq}
            forceShowBall={tourOpen}
            forceBallPeek={tourOpen && tourPeekKind === 'basket'}
            metered={isMeteredVisitor}
            isItemUnlockedOrFree={isItemFreeOrUnlocked}
            onRequireBatchUnlock={handleRequireBasketUnlock}
          />
        </Suspense>
      )}

      {audioTrack && (
        <Suspense fallback={null}>
          <StickyAudioPlayer
            track={audioTrack}
            peekSec={prefs.basketPeekSec}
            forceOrbPeek={tourOpen && tourPeekKind === 'audio'}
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
            gateMode={boot.gateMode}
            inviteQuota={inviteQuota}
            quotaRefreshing={quotaRefreshing}
            onRefreshQuota={refreshInviteQuota}
            onOpenSwitchInvite={() => setSwitchInviteOpen(true)}
            defaultMediaProxy={Boolean(boot.mediaProxyDefault)}
            basketCount={basket.length}
            onOpenBasket={() => {
              setSettingsOpen(false);
              setBasketEverActive(true);
              setBasketOpenSeq((n) => n + 1);
            }}
            cachedFonts={cachedFonts}
            fontProgress={fontProgress}
            fontNotice={fontNotice}
            onSelectOrDownloadFont={handleSelectOrDownloadFont}
            onDeleteCachedFont={handleDeleteCachedFont}
            onClearAllFonts={handleClearAllFonts}
            onUpdatePrefs={updatePrefs}
            onRestartOnboarding={() => {
              setSettingsOpen(false);
              setAudioTrack(null);
              setActiveTtsPara(-1);
              setActiveTarget(null);
              setReaderStack([]);
              setRightPaneClosed(false);
              setLibTab('collections');
              setLibColId(null);
              setLibMonId(null);
              setLibJumpKey((k) => k + 1);
              setNav('home');
              setTourPeekKind(null);
              setTourRestartSeq((n) => n + 1);
              setTourOpen(true);
            }}
            onClose={() => setSettingsOpen(false)}
          />
        </Suspense>
      )}

      <InvitePurchaseModal
        prompt={purchasePrompt}
        quota={inviteQuota}
        refreshing={quotaRefreshing}
        onRefreshQuota={refreshInviteQuota}
        onOpenSwitchInvite={() => setSwitchInviteOpen(true)}
        onClose={() => setPurchasePrompt(null)}
      />

      <SwitchInviteModal
        open={switchInviteOpen}
        quota={inviteQuota}
        onImportCodes={handleImportInviteCodes}
        onSwitchCode={handleSwitchInviteCode}
        onRemoveCode={inviteQuota ? handleRemoveInviteCode : undefined}
        onLogoutInvite={inviteQuota ? handleLogoutInvite : undefined}
        onClose={() => setSwitchInviteOpen(false)}
      />

      {tourOpen && (
        <Suspense fallback={null}>
          <OnboardingTour
            open={tourOpen}
            restartSeq={tourRestartSeq}
            isDesktop={isWide}
            exposure={exp}
            nav={nav}
            hasOpenArticle={Boolean(activeTarget) && !rightPaneClosed}
            hasAudioTrack={Boolean(audioTrack)}
            basketCount={basket.length}
            settingsOpen={settingsOpen}
            subModalOpen={Boolean(imageExportEntry) || posterState.open || switchInviteOpen || Boolean(purchasePrompt)}
            onNeedOrbPeekChange={setTourPeekKind}
            onSwitchNav={(targetNav) => setNav(targetNav)}
            onEnsureCollectionsRoot={() => {
              if (libTab !== 'collections') {
                setLibTab('collections');
                setLibColId(null);
                setLibMonId(null);
                setLibJumpKey((k) => k + 1);
              }
            }}
            onEnsureSidebarVisible={() => {
              if (navAutoHide) setNavPeekOpen(true);
              if (prefs.navCollapsed) updatePrefs({ ...prefs, navCollapsed: false });
            }}
            onCloseReader={() => {
              if (isWide) {
                closeRightPane();
              } else {
                setActiveTarget(null);
                setReaderStack([]);
              }
            }}
            onStopAudio={() => {
              setAudioTrack(null);
              setActiveTtsPara(-1);
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            onCloseSettings={() => setSettingsOpen(false)}
            onClose={() => {
              setTourPeekKind(null);
              markOnboardingCompleted();
              setTourOpen(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export default App;
