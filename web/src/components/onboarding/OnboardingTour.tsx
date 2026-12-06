import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  X,
  SlidersHorizontal,
  FolderArchive,
  Headphones,
  Package,
  Settings,
  BookOpen,
  Download,
  CheckCircle2,
  MousePointerClick,
  Hand,
} from 'lucide-react';
import type { ExposureMap } from '../../types';

export type TourNavKey = 'home' | 'discover' | 'library' | 'search' | 'study';
type StepId =
  | 'open-article'
  | 'reader-download'
  | 'audio-orb'
  | 'basket-drawer'
  | 'advanced-search'
  | 'library-pack'
  | 'settings-finish';

interface Props {
  open: boolean;
  restartSeq?: number;
  isDesktop: boolean;
  exposure: ExposureMap;
  nav: TourNavKey;
  hasOpenArticle: boolean;
  hasAudioTrack: boolean;
  basketCount: number;
  settingsOpen: boolean;
  subModalOpen?: boolean;
  onNeedOrbPeekChange?: (kind: 'audio' | 'basket' | null) => void;
  onSwitchNav: (nav: TourNavKey) => void;
  onEnsureCollectionsRoot?: () => void;
  onEnsureSidebarVisible?: () => void;
  onCloseReader?: () => void;
  onStopAudio?: () => void;
  onOpenSettings?: () => void;
  onCloseSettings?: () => void;
  onClose: () => void;
}

interface ViewportBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SpotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DomFlags {
  readerDownloadBtn: boolean;
  readerDownloadReady: boolean;
  downloadMenuOpen: boolean;
  readerListenBtn: boolean;
  readerBasketBtn: boolean;
  audioOrbVisible: boolean;
  audioDesktopBarVisible: boolean;
  audioMobileFullOpen: boolean;
  basketDrawerOpen: boolean;
  advPanelOpen: boolean;
  colPackBtnVisible: boolean;
  colPackPanelOpen: boolean;
}

interface StageView {
  subKey: string;
  target: string;
  badge: string;
  title: string;
  desc: string;
  actionHint: string;
  mode: 'action' | 'inspect' | 'finish';
  continueLabel?: string;
  peekKind?: 'audio' | 'basket' | null;
  icon: React.ComponentType<{ className?: string }>;
}

const EMPTY_DOM: DomFlags = {
  readerDownloadBtn: false,
  readerDownloadReady: false,
  downloadMenuOpen: false,
  readerListenBtn: false,
  readerBasketBtn: false,
  audioOrbVisible: false,
  audioDesktopBarVisible: false,
  audioMobileFullOpen: false,
  basketDrawerOpen: false,
  advPanelOpen: false,
  colPackBtnVisible: false,
  colPackPanelOpen: false,
};

function readViewportBox(): ViewportBox {
  if (typeof window === 'undefined') return { x: 0, y: 0, w: 1280, h: 800 };
  return {
    x: 0,
    y: 0,
    w: document.documentElement?.clientWidth || window.innerWidth,
    h: document.documentElement?.clientHeight || window.innerHeight,
  };
}

function queryVisibleTourEl(selector: string): HTMLElement | null {
  if (!selector || typeof document === 'undefined') return null;
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 8 && r.height >= 8) return el;
  }
  return null;
}

function readDomFlags(): DomFlags {
  const dlBtn = queryVisibleTourEl('[data-tour="reader-download-btn"]') as HTMLButtonElement | null;
  return {
    readerDownloadBtn: Boolean(dlBtn),
    readerDownloadReady: Boolean(dlBtn && !dlBtn.disabled),
    downloadMenuOpen: Boolean(queryVisibleTourEl('[data-tour="reader-download-menu"]')),
    readerListenBtn: Boolean(queryVisibleTourEl('[data-tour="reader-listen-btn"]')),
    readerBasketBtn: Boolean(queryVisibleTourEl('[data-tour="reader-basket-btn"]')),
    audioOrbVisible: Boolean(queryVisibleTourEl('[data-tour="audio-floating-orb"]')),
    audioDesktopBarVisible: Boolean(queryVisibleTourEl('[data-tour="audio-desktop-bar"]')),
    audioMobileFullOpen: Boolean(queryVisibleTourEl('[data-tour="audio-mobile-fullscreen"]')),
    basketDrawerOpen: Boolean(queryVisibleTourEl('[data-tour="basket-drawer-panel"]')),
    advPanelOpen: Boolean(queryVisibleTourEl('[data-tour="search-advanced-panel"]')),
    colPackBtnVisible: Boolean(queryVisibleTourEl('[data-tour="collection-pack-btn"]')),
    colPackPanelOpen: Boolean(queryVisibleTourEl('[data-tour="collection-pack-panel"]')),
  };
}

function sameDomFlags(a: DomFlags, b: DomFlags): boolean {
  return (
    a.readerDownloadBtn === b.readerDownloadBtn &&
    a.readerDownloadReady === b.readerDownloadReady &&
    a.downloadMenuOpen === b.downloadMenuOpen &&
    a.readerListenBtn === b.readerListenBtn &&
    a.readerBasketBtn === b.readerBasketBtn &&
    a.audioOrbVisible === b.audioOrbVisible &&
    a.audioDesktopBarVisible === b.audioDesktopBarVisible &&
    a.audioMobileFullOpen === b.audioMobileFullOpen &&
    a.basketDrawerOpen === b.basketDrawerOpen &&
    a.advPanelOpen === b.advPanelOpen &&
    a.colPackBtnVisible === b.colPackBtnVisible &&
    a.colPackPanelOpen === b.colPackPanelOpen
  );
}

function sameRect(a: SpotRect | null, b: SpotRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.left - b.left) < 0.6 &&
    Math.abs(a.top - b.top) < 0.6 &&
    Math.abs(a.width - b.width) < 0.6 &&
    Math.abs(a.height - b.height) < 0.6
  );
}

function sameVp(a: ViewportBox, b: ViewportBox): boolean {
  return (
    Math.abs(a.x - b.x) < 0.6 &&
    Math.abs(a.y - b.y) < 0.6 &&
    Math.abs(a.w - b.w) < 0.6 &&
    Math.abs(a.h - b.h) < 0.6
  );
}

export const OnboardingTour: React.FC<Props> = ({
  open,
  restartSeq = 0,
  isDesktop,
  exposure,
  nav,
  hasOpenArticle,
  hasAudioTrack,
  basketCount,
  settingsOpen,
  subModalOpen = false,
  onNeedOrbPeekChange,
  onSwitchNav,
  onEnsureCollectionsRoot,
  onEnsureSidebarVisible,
  onCloseReader,
  onStopAudio,
  onCloseSettings,
  onClose,
}) => {
  const stepOrder = useMemo<StepId[]>(() => {
    const list: StepId[] = ['open-article'];
    if (exposure.single_download) list.push('reader-download');
    if (exposure.audio_tts) list.push('audio-orb');
    if (exposure.batch_download) list.push('basket-drawer');
    if (exposure.search || exposure.local_archive_search) list.push('advanced-search');
    if (exposure.collections && exposure.batch_download) list.push('library-pack');
    list.push('settings-finish');
    return list;
  }, [
    exposure.single_download,
    exposure.audio_tts,
    exposure.batch_download,
    exposure.search,
    exposure.local_archive_search,
    exposure.collections,
  ]);

  const [stepIdx, setStepIdx] = useState(0);
  const [vp, setVp] = useState<ViewportBox>(() => readViewportBox());
  const [spot, setSpot] = useState<SpotRect | null>(null);
  const [dom, setDom] = useState<DomFlags>(EMPTY_DOM);
  const [cardSize, setCardSize] = useState<{ w: number; h: number }>({ w: 340, h: 196 });
  const [drawerSlot, setDrawerSlot] = useState<{ closeBottom: number; fmtTop: number } | null>(null);
  const [nudgePulse, setNudgePulse] = useState(false);

  // Per-step interaction latches (prevent sub-steps from reverting when user clicks a real action inside a panel/menu!)
  const [hadOpenedDownloadMenu, setHadOpenedDownloadMenu] = useState(false);
  const [hadDockedAudio, setHadDockedAudio] = useState(false);
  const [hadOpenedBasket, setHadOpenedBasket] = useState(false);
  const [hadOpenedAdvPanel, setHadOpenedAdvPanel] = useState(false);
  const [hadOpenedColPackPanel, setHadOpenedColPackPanel] = useState(false);
  const [audioReexpandedToast, setAudioReexpandedToast] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const spotRef = useRef<SpotRect | null>(null);
  const vpRef = useRef<ViewportBox>(vp);
  const domRef = useRef<DomFlags>(EMPTY_DOM);
  const cardSizeRef = useRef<{ w: number; h: number }>({ w: 340, h: 196 });
  const drawerSlotRef = useRef<{ closeBottom: number; fmtTop: number } | null>(null);
  const scrolledKeyRef = useRef<string>('');
  const autoTimerRef = useRef<number | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);

  // Latest callback refs to keep effects stable
  const cbRef = useRef({
    onNeedOrbPeekChange,
    onSwitchNav,
    onEnsureCollectionsRoot,
    onEnsureSidebarVisible,
    onCloseReader,
    onStopAudio,
    onCloseSettings,
    onClose,
  });
  cbRef.current = {
    onNeedOrbPeekChange,
    onSwitchNav,
    onEnsureCollectionsRoot,
    onEnsureSidebarVisible,
    onCloseReader,
    onStopAudio,
    onCloseSettings,
    onClose,
  };

  // Reset cleanly whenever tour opens or is explicitly restarted from Settings
  useEffect(() => {
    if (!open) return;
    setStepIdx(0);
    setHadOpenedDownloadMenu(false);
    setHadDockedAudio(false);
    setHadOpenedBasket(false);
    setHadOpenedAdvPanel(false);
    setHadOpenedColPackPanel(false);
    setAudioReexpandedToast(false);
    scrolledKeyRef.current = '';
  }, [open, restartSeq]);

  // Clamp step index safely if exposure changes
  useEffect(() => {
    if (stepIdx >= stepOrder.length) setStepIdx(Math.max(0, stepOrder.length - 1));
  }, [stepIdx, stepOrder.length]);

  const stepId: StepId = stepOrder[Math.min(stepIdx, stepOrder.length - 1)] || 'open-article';
  // Keep synced with layout viewport (md: >= 768px) so targets never diverge from responsive CSS under zoom
  const liveIsDesktop = isDesktop;

  const clearAutoTimer = () => {
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  };

  const closeOpenTourOverlays = () => {
    if (domRef.current.downloadMenuOpen) {
      queryVisibleTourEl('[data-tour="reader-download-btn"]')?.click();
    }
    if (domRef.current.basketDrawerOpen) {
      queryVisibleTourEl('[data-tour="basket-drawer-close"]')?.click();
    }
  };

  const goToStep = useCallback(
    (nextIdx: number) => {
      clearAutoTimer();
      closeOpenTourOverlays();
      const clamped = Math.max(0, Math.min(stepOrder.length - 1, nextIdx));
      setHadOpenedDownloadMenu(false);
      setHadDockedAudio(false);
      setHadOpenedBasket(false);
      setHadOpenedAdvPanel(false);
      setHadOpenedColPackPanel(false);
      setAudioReexpandedToast(false);
      scrolledKeyRef.current = '';
      setStepIdx(clamped);
    },
    [stepOrder.length]
  );

  const handleFinishOrSkip = useCallback(() => {
    clearAutoTimer();
    closeOpenTourOverlays();
    cbRef.current.onNeedOrbPeekChange?.(null);
    cbRef.current.onStopAudio?.();
    cbRef.current.onCloseSettings?.();
    cbRef.current.onClose();
  }, []);

  // Prepare clean stage prerequisites when entering a step (prevents back-button bounces & occluded targets)
  useEffect(() => {
    if (!open) return;
    if (stepId !== 'settings-finish') {
      cbRef.current.onCloseSettings?.();
    }
    if (stepId === 'open-article') {
      cbRef.current.onCloseReader?.();
      cbRef.current.onStopAudio?.();
      if (nav !== 'home') cbRef.current.onSwitchNav('home');
    } else if (stepId === 'reader-download') {
      cbRef.current.onStopAudio?.();
      if (!hasOpenArticle && nav !== 'home') cbRef.current.onSwitchNav('home');
    } else if (stepId === 'audio-orb') {
      if (!hasOpenArticle && !hasAudioTrack && nav !== 'home') cbRef.current.onSwitchNav('home');
    } else if (stepId === 'basket-drawer') {
      cbRef.current.onStopAudio?.();
      if (!hasOpenArticle && basketCount === 0 && nav !== 'home') cbRef.current.onSwitchNav('home');
    } else if (stepId === 'advanced-search') {
      cbRef.current.onStopAudio?.();
      cbRef.current.onCloseReader?.();
      if (liveIsDesktop) cbRef.current.onEnsureSidebarVisible?.();
    } else if (stepId === 'library-pack') {
      cbRef.current.onCloseReader?.();
      cbRef.current.onEnsureCollectionsRoot?.();
      if (liveIsDesktop) cbRef.current.onEnsureSidebarVisible?.();
    } else if (stepId === 'settings-finish') {
      cbRef.current.onCloseReader?.();
      if (liveIsDesktop) cbRef.current.onEnsureSidebarVisible?.();
    }
    // Only run on stepId / open / restartSeq transitions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, stepId, restartSeq]);

  // Latch interactive completion milestones so clicking inside menus/panels never reverts to an earlier sub-step!
  useEffect(() => {
    if (!open) return;
    if (stepId === 'reader-download' && dom.downloadMenuOpen && !hadOpenedDownloadMenu) {
      setHadOpenedDownloadMenu(true);
    }
    if (stepId === 'audio-orb' && hasAudioTrack && dom.audioOrbVisible && !hadDockedAudio) {
      setHadDockedAudio(true);
    }
    if (stepId === 'basket-drawer' && dom.basketDrawerOpen && !hadOpenedBasket) {
      setHadOpenedBasket(true);
    }
    if (stepId === 'advanced-search' && dom.advPanelOpen && !hadOpenedAdvPanel) {
      setHadOpenedAdvPanel(true);
    }
    if (stepId === 'library-pack' && dom.colPackPanelOpen && !hadOpenedColPackPanel) {
      setHadOpenedColPackPanel(true);
    }
  }, [
    open,
    stepId,
    hasAudioTrack,
    dom.downloadMenuOpen,
    dom.audioOrbVisible,
    dom.basketDrawerOpen,
    dom.advPanelOpen,
    dom.colPackPanelOpen,
    hadOpenedDownloadMenu,
    hadDockedAudio,
    hadOpenedBasket,
    hadOpenedAdvPanel,
    hadOpenedColPackPanel,
  ]);

  // Resolve current interactive sub-stage for Desktop PC vs Mobile Touch
  const stage = useMemo<StageView>(() => {
    const stepNo = `${stepIdx + 1}/${stepOrder.length}`;

    if (stepId === 'open-article') {
      return liveIsDesktop
        ? {
            subKey: 'pc-1',
            target: '[data-tour="first-feed-card"]',
            badge: `桌面实操 ${stepNo} · 智能双栏`,
            title: '点击文章，体验平滑滑出双栏阅读',
            desc: '空闲时自动隐藏空白右侧台以全宽浏览；点击文章后右侧平滑滑出阅读台，中间分隔条可自由拖动调宽。',
            actionHint: '点击高亮的日新文章卡片打开阅读',
            mode: 'action',
            icon: BookOpen,
          }
        : {
            subKey: 'm-1',
            target: '[data-tour="first-feed-card"]',
            badge: `手机实操 ${stepNo} · 沉浸阅读`,
            title: '轻点文章，进入全屏沉浸阅读',
            desc: '首页聚合每日日新（支持日历回溯往期）与高分范文，全站 PDF / 听书 MP3 / ZIP 导出均在手机本地完成。',
            actionHint: '轻点高亮的日新文章卡片进入全屏阅读',
            mode: 'action',
            icon: BookOpen,
          };
    }

    if (stepId === 'reader-download') {
      if (!hasOpenArticle) {
        return {
          subKey: '2-reopen',
          target: '[data-tour="first-feed-card"]',
          badge: `实操 ${stepNo} · 本地导出`,
          title: '先打开一篇文章',
          desc: '打开文章后即可在阅读区右上角体验 1:1 真实 PDF 与官方听书 MP3 下载。',
          actionHint: liveIsDesktop ? '点击高亮的文章卡片打开阅读' : '轻点高亮的文章卡片进入阅读',
          mode: 'action',
          icon: Download,
        };
      }
      if (dom.downloadMenuOpen) {
        return {
          subKey: '2b',
          target: '[data-tour="reader-download-menu"]',
          badge: `实操 ${stepNo} · 客户端零留存`,
          title: '真实 A4 PDF、官方 MP3 与大屏讲义图',
          desc: '支持 1:1 还原排版的「仅下载 PDF」、一键保存官方真人「听书音频 (.mp3)」及分享长图，全程本地浏览器生成，服务器零保存。',
          actionHint: '已展开菜单，可点选任一格式试用，或直接进入下一步',
          mode: 'inspect',
          continueLabel: '继续体验听书',
          icon: Download,
        };
      }
      if (hadOpenedDownloadMenu) {
        return {
          subKey: '2c',
          target: '[data-tour="reader-download-btn"]',
          badge: `实操 ${stepNo} · 已完成本地导出体验`,
          title: '已体验单篇本地导出！',
          desc: '所选文件已在浏览器本地处理并保存（服务器零留存）。如需再试其他格式可随时再点「下载」，或直接体验下一项新功能。',
          actionHint: '导出已就绪！点击右下角按钮继续体验听书',
          mode: 'inspect',
          continueLabel: '继续体验听书',
          icon: Download,
        };
      }
      return {
        subKey: '2a',
        target: '[data-tour="reader-download-btn"]',
        badge: `实操 ${stepNo} · PDF & 听书音频`,
        title: '展开单篇本地导出菜单',
        desc: '正文内红/蓝/金「注」字可随时点看名师旁批，划词即可摘抄或制金句海报。先点开「下载」看看新功能！',
        actionHint: liveIsDesktop ? '点击阅读区右上角「下载」按钮' : '轻点右上角「下载」按钮',
        mode: 'action',
        icon: Download,
      };
    }

    if (stepId === 'audio-orb') {
      if (!hasAudioTrack) {
        if (!hasOpenArticle) {
          return {
            subKey: '3-reopen',
            target: '[data-tour="first-feed-card"]',
            badge: `实操 ${stepNo} · 听书与悬浮球`,
            title: '先打开一篇文章体验听书',
            desc: '打开文章后即可开启官方真人精读 MP3 或浏览器智能分段朗读。',
            actionHint: liveIsDesktop ? '点击高亮的文章卡片' : '轻点高亮的文章卡片',
            mode: 'action',
            icon: Headphones,
          };
        }
        return {
          subKey: '3a',
          target: '[data-tour="reader-listen-btn"]',
          badge: `实操 ${stepNo} · 听书体验`,
          title: liveIsDesktop ? '开启桌面悬浮听书条' : '开启音乐级全屏听书播放器',
          desc: liveIsDesktop
            ? '优先播放纸条官方真人精读 MP3，无录音篇目自动切换浏览器分段朗读并同步高亮正文。'
            : '自动匹配官方原声黑胶封面或可点选跳转的同步歌词，支持倍速、定时关闭与直接下载原声 MP3。',
          actionHint: liveIsDesktop ? '点击阅读区右下角的「听书」按钮' : '轻点底栏右下角的「听书」按钮',
          mode: 'action',
          icon: Headphones,
        };
      }

      if (dom.audioOrbVisible) {
        return {
          subKey: '3c',
          target: '[data-tour="audio-floating-orb"]',
          badge: `实操 ${stepNo} · 双向动画展开`,
          title: '听书已缩回边缘悬浮球',
          desc: '后台边听边逛其他文章也不遮挡视线，按住悬浮球还可上下拖动并自动左右吸边。',
          actionHint: liveIsDesktop ? '点击屏幕边缘「听书悬浮球」将其展开回控制条' : '轻点「听书悬浮球」体验双向动画展开回全屏',
          mode: 'action',
          peekKind: 'audio',
          icon: Headphones,
        };
      }

      if (liveIsDesktop) {
        if (audioReexpandedToast || hadDockedAudio) {
          return {
            subKey: '3d-pc',
            target: '[data-tour="audio-desktop-bar"]',
            badge: `实操 ${stepNo} · 已完成双向动画`,
            title: '双向缩放展开成功！',
            desc: '听书条还支持自由拖拽、0.75x–2x 倍速与一键保存官方 MP3，即将进入下载篮实操。',
            actionHint: '已完成悬浮球双向交互，自动进入下一步…',
            mode: 'inspect',
            continueLabel: '继续体验下载篮',
            icon: Headphones,
          };
        }
        return {
          subKey: '3b-pc',
          target: '[data-tour="audio-desktop-bar"]',
          badge: `实操 ${stepNo} · 悬浮球收起动画`,
          title: '内置 MP3 下载与靠边吸边收起',
          desc: '听书条右侧可直接点击下载图标保存原声 MP3，拖动到屏幕边缘或点「收起」图标可缩成吸边悬浮球。',
          actionHint: '点击听书条右侧的「靠边收起」图标（或拖到屏幕边缘）',
          mode: 'action',
          icon: Headphones,
        };
      }

      // Mobile full-screen music player open
      if (hadDockedAudio) {
        return {
          subKey: '3d-m',
          target: '[data-tour="audio-mobile-close-btn"]',
          badge: `实操 ${stepNo} · 已体验双向展开`,
          title: '全屏播放与悬浮球切换丝滑完成！',
          desc: '底部支持 0.75x–2x 倍速、定时关闭与「下载原声 MP3」。现在关闭听书，继续体验阅读页下载篮悬浮球。',
          actionHint: '轻点右上角「×」关闭听书，或直接点下方继续',
          mode: 'inspect',
          continueLabel: '关闭听书并继续',
          icon: Headphones,
        };
      }
      return {
        subKey: '3b-m',
        target: '[data-tour="audio-mobile-minimize-btn"]',
        badge: `实操 ${stepNo} · 手机全屏听书`,
        title: '音乐级全屏播放 & 一键最小化',
        desc: '底部可调节倍速、定时关闭与「下载原声 MP3」，平时在顶部向下滑也可快速最小化。',
        actionHint: '轻点左上角「最小化」，体验缩回边缘悬浮球',
        mode: 'action',
        icon: Headphones,
      };
    }

    if (stepId === 'basket-drawer') {
      if (dom.basketDrawerOpen) {
        return {
          subKey: '4c',
          target: '[data-tour="basket-drawer-panel"]',
          badge: `实操 ${stepNo} · 5 格式含听书混装`,
          title: '多选格式本地打包（支持听书 MP3）',
          desc: '可自由勾选 PDF / 听书MP3 / MD / HTML / TXT 一次打包 ZIP，也可快捷点「仅下听书」或「仅下 PDF」，服务器零留存。',
          actionHint: liveIsDesktop ? '试选格式后，点击抽屉右上角「×」收起回悬浮球' : '试选格式后，轻点右上角「×」收起回悬浮球',
          mode: 'action',
          icon: Package,
        };
      }
      if (basketCount === 0) {
        return {
          subKey: '4a',
          target: dom.readerBasketBtn ? '[data-tour="reader-basket-btn"]' : '[data-tour="first-card-basket-btn"]',
          badge: `实操 ${stepNo} · 跨页攒素材`,
          title: '把喜欢的文章加入下载篮',
          desc: '浏览任意板块都能一键加入下载篮，最后统一本地打包带走。',
          actionHint: liveIsDesktop ? '点击高亮的「下载篮」按钮加入 1 篇文章' : '轻点高亮的「下载篮」按钮加入 1 篇文章',
          mode: 'action',
          icon: Package,
        };
      }
      return {
        subKey: '4b',
        target: '[data-tour="floating-basket-ball"]',
        badge: `实操 ${stepNo} · 悬浮球双向动画`,
        title: '可拖拽吸边下载篮悬浮球',
        desc: liveIsDesktop
          ? '按住悬浮球可任意上下拖动并左右吸边；点开时将从球体位置双向动画展开抽屉。'
          : '打开帖子阅读时悬浮球依然常驻上方可见，按住可拖动吸边，轻点即双向动画展开抽屉。',
        actionHint: liveIsDesktop ? '点击屏幕边缘的「下载篮悬浮球」展开抽屉' : '轻点屏幕边缘的「下载篮悬浮球」展开抽屉',
        mode: 'action',
        peekKind: 'basket',
        icon: Package,
      };
    }

    if (stepId === 'advanced-search') {
      if (nav !== 'search') {
        return liveIsDesktop
          ? {
              subKey: '5a-pc',
              target: '[data-tour="pc-nav-search"]',
              badge: `实操 ${stepNo} · 左侧导航与搜索`,
              title: '切换左侧栏进入「搜索」工作台',
              desc: '左侧栏可切换五大板块，顶部图钉还能开启「鼠标离开自动收起边栏」释放更多宽度。',
              actionHint: '在左侧导航栏点击「搜索」',
              mode: 'action',
              icon: SlidersHorizontal,
            }
          : {
              subKey: '5a-m',
              target: '[data-tour="mobile-nav-search"]',
              badge: `实操 ${stepNo} · 单手底栏导航`,
              title: '通过底部导航栏进入「搜索」',
              desc: '底部单手导航一键直达「首页 · 发现 · 文库 · 搜索 · 书房」与「设置」。',
              actionHint: '轻点底部导航栏的「搜索」图标',
              mode: 'action',
              icon: SlidersHorizontal,
            };
      }
      if (dom.advPanelOpen) {
        return {
          subKey: '5c',
          target: '[data-tour="search-advanced-panel"]',
          badge: `实操 ${stepNo} · 0ms 本地精筛`,
          title: '布尔词、正则、严格学段与搜索预设',
          desc: '支持必含/排除词、正则表达式、严格学段、题材分类、字数区间与 7 种排序，本地归档 0ms 响应并可保存常用预设！',
          actionHint: '已展开高级搜索工作台，可自由试用或直接继续',
          mode: 'inspect',
          continueLabel: '继续体验文库合集',
          icon: SlidersHorizontal,
        };
      }
      if (hadOpenedAdvPanel) {
        return {
          subKey: '5d',
          target: '[data-tour="search-advanced-btn"]',
          badge: `实操 ${stepNo} · 已体验高级检索`,
          title: '高级搜索已上手！',
          desc: '检索结果支持「本页全入下载篮」批量打包，随时点击「高级搜索」或「调整条件」微调筛选。',
          actionHint: '点击右下角按钮继续体验文库合集打包',
          mode: 'inspect',
          continueLabel: '继续体验文库合集',
          icon: SlidersHorizontal,
        };
      }
      return {
        subKey: '5b',
        target: '[data-tour="search-advanced-btn"]',
        badge: `实操 ${stepNo} · 多维高级搜索`,
        title: '打开可视化多维筛选面板',
        desc: '搜索框支持 "短语" -排除词 author:苏轼 tag:思辨 行内语法，也可以展开高级面板精细组合条件。',
        actionHint: liveIsDesktop ? '点击搜索框右侧的「高级搜索」按钮' : '轻点搜索框右侧的「高级搜索」按钮',
        mode: 'action',
        icon: SlidersHorizontal,
      };
    }

    if (stepId === 'library-pack') {
      if (nav !== 'library') {
        return {
          subKey: liveIsDesktop ? '6a-pc' : '6a-m',
          target: liveIsDesktop ? '[data-tour="pc-nav-library"]' : '[data-tour="mobile-nav-library"]',
          badge: `实操 ${stepNo} · 文库合集与月刊`,
          title: '前往「文库」浏览精选合集',
          desc: '「文库」汇总了精选合集、范文月刊、学习计划与速记闪卡，整本合集同样支持先选格式再打包。',
          actionHint: liveIsDesktop ? '点击左侧导航栏的「文库」' : '轻点底部导航栏的「文库」图标',
          mode: 'action',
          icon: FolderArchive,
        };
      }
      if (!dom.colPackBtnVisible) {
        return {
          subKey: '6b',
          target: '[data-tour="first-collection-card"]',
          badge: `实操 ${stepNo} · 进入合集目录`,
          title: '打开一本精选合集',
          desc: '每本合集与范文月刊都支持整本客户端按需选格式打包。',
          actionHint: liveIsDesktop ? '点击高亮的第一本精选合集封面' : '轻点高亮的第一本精选合集封面',
          mode: 'action',
          icon: FolderArchive,
        };
      }
      if (dom.colPackPanelOpen) {
        return {
          subKey: '6d',
          target: '[data-tour="collection-pack-panel"]',
          badge: `实操 ${stepNo} · 5 格式自选 / 合并 PDF`,
          title: '整本自选 PDF / 听书 MP3 / 文本打包',
          desc: '支持「仅选 PDF」「仅选听书」「全选」与任意组合打包 ZIP，也可一键「合并为单个 PDF」，全程本地封装！',
          actionHint: '已展开打包格式面板，可查看后进入最后一站',
          mode: 'inspect',
          continueLabel: '前往最后一站：设置',
          icon: FolderArchive,
        };
      }
      if (hadOpenedColPackPanel) {
        return {
          subKey: '6e',
          target: '[data-tour="collection-pack-btn"]',
          badge: `实操 ${stepNo} · 已体验合集打包`,
          title: '整本合集与月刊打包已掌握！',
          desc: '范文月刊同样支持先选 5 种格式再本地打包，点击下方完成最后一站设置介绍。',
          actionHint: '点击右下角按钮前往最后一站：设置',
          mode: 'inspect',
          continueLabel: '前往最后一站：设置',
          icon: FolderArchive,
        };
      }
      return {
        subKey: '6c',
        target: '[data-tour="collection-pack-btn"]',
        badge: `实操 ${stepNo} · 先选格式再打包`,
        title: '展开整本合集格式面板',
        desc: '不会直接盲目打包，而是先展开格式面板让你自由挑选需要的导出格式。',
        actionHint: liveIsDesktop ? '点击「一键打包整本合集」按钮' : '轻点「一键打包整本合集」按钮',
        mode: 'action',
        icon: FolderArchive,
      };
    }

    // Final step: settings-finish
    if (!settingsOpen) {
      return {
        subKey: liveIsDesktop ? '7a-pc' : '7a-m',
        target: liveIsDesktop ? '[data-tour="pc-settings-btn"]' : '[data-tour="mobile-settings-btn"]',
        badge: `实操 ${stepNo} · 云字体与个性化`,
        title: '打开「设置」完成最后一站',
        desc: '旁边的「书房」离线保存收藏与摘抄本；现在打开「设置」看看 11 款正版云字体与重看引导入口。',
        actionHint: liveIsDesktop ? '点击左下角的「设置」按钮' : '轻点右下角的「设置」图标',
        mode: 'action',
        icon: Settings,
      };
    }
    return {
      subKey: liveIsDesktop ? '7b-pc' : '7b-m',
      target: '[data-tour="settings-modal-card"]',
      badge: `全部上手完成 (${stepNo})`,
      title: '自由定制护眼配色、云字体与悬浮球',
      desc: liveIsDesktop
        ? '可按需缓存霞鹜文楷等 11 款正版云字体、切换羊皮纸/深色主题、开关悬浮球与自动隐藏边栏；随时可点最下方「重新打开」重温本引导。'
        : '可缓存 11 款正版中文字体、切换羊皮纸/深色主题或隐藏下载篮悬浮球；随时可点最下方「重新打开」重温本交互引导。',
      actionHint: '你已亲手体验完所有核心功能，点击下方即可开始使用！',
      mode: 'finish',
      continueLabel: '完成引导',
      icon: Settings,
    };
  }, [
    stepIdx,
    stepOrder.length,
    stepId,
    liveIsDesktop,
    hasOpenArticle,
    hasAudioTrack,
    basketCount,
    nav,
    settingsOpen,
    dom,
    hadOpenedDownloadMenu,
    hadDockedAudio,
    hadOpenedAdvPanel,
    hadOpenedColPackPanel,
    audioReexpandedToast,
  ]);

  // Keep parent informed whether audio or basket floating orb must stay cleanly peeked
  useEffect(() => {
    if (!open) {
      cbRef.current.onNeedOrbPeekChange?.(null);
      return;
    }
    cbRef.current.onNeedOrbPeekChange?.(stage.peekKind || null);
  }, [open, stage.peekKind]);

  // Automatic state-driven progression when the user completes an action!
  useEffect(() => {
    if (!open) return;
    clearAutoTimer();

    if (
      stepId === 'open-article' &&
      hasOpenArticle &&
      (dom.readerDownloadReady || (!exposure.single_download && (dom.readerListenBtn || dom.readerBasketBtn)))
    ) {
      autoTimerRef.current = window.setTimeout(() => {
        autoTimerRef.current = null;
        goToStep(stepIdx + 1);
      }, 320);
      return () => clearAutoTimer();
    }

    if (stepId === 'audio-orb') {
      // Desktop: after minimizing to orb and clicking orb to expand back -> show brief confirmation then advance
      if (liveIsDesktop && hadDockedAudio && hasAudioTrack && !dom.audioOrbVisible) {
        setAudioReexpandedToast(true);
        autoTimerRef.current = window.setTimeout(() => {
          autoTimerRef.current = null;
          goToStep(stepIdx + 1);
        }, 720);
        return () => clearAutoTimer();
      }
      // Mobile: after minimizing -> expanding back -> user tapped top-right × to close audio -> auto-advance
      if (!liveIsDesktop && hadDockedAudio && !hasAudioTrack) {
        autoTimerRef.current = window.setTimeout(() => {
          autoTimerRef.current = null;
          goToStep(stepIdx + 1);
        }, 260);
        return () => clearAutoTimer();
      }
    }

    if (stepId === 'basket-drawer' && hadOpenedBasket && !dom.basketDrawerOpen) {
      autoTimerRef.current = window.setTimeout(() => {
        autoTimerRef.current = null;
        goToStep(stepIdx + 1);
      }, 320);
      return () => clearAutoTimer();
    }
  }, [
    open,
    stepId,
    stepIdx,
    liveIsDesktop,
    hasOpenArticle,
    hasAudioTrack,
    dom.readerDownloadReady,
    dom.readerListenBtn,
    dom.readerBasketBtn,
    dom.audioOrbVisible,
    dom.basketDrawerOpen,
    exposure.single_download,
    hadDockedAudio,
    hadOpenedBasket,
    goToStep,
  ]);

  // Continuous 100% real-bounding-rect tracking (useLayoutEffect + rAF + MutationObserver + scroll/resize + fallback interval)
  const targetSelectorRef = useRef(stage.target);
  targetSelectorRef.current = stage.target;
  const subKeyRef = useRef(stage.subKey);
  subKeyRef.current = stage.subKey;

  const syncGeometryNow = useCallback((overrideTarget?: string) => {
    const curVp = readViewportBox();
    if (!sameVp(vpRef.current, curVp)) {
      vpRef.current = curVp;
      setVp(curVp);
    }

    const nextDom = readDomFlags();
    if (!sameDomFlags(domRef.current, nextDom)) {
      domRef.current = nextDom;
      setDom(nextDom);
    }

    const cardEl = cardRef.current;
    if (cardEl) {
      const cr = cardEl.getBoundingClientRect();
      if (
        cr.width > 0 &&
        cr.height > 0 &&
        (Math.abs(cr.width - cardSizeRef.current.w) > 0.6 || Math.abs(cr.height - cardSizeRef.current.h) > 0.6)
      ) {
        cardSizeRef.current = { w: cr.width, h: cr.height };
        setCardSize({ w: cr.width, h: cr.height });
      }
    }

    if (nextDom.basketDrawerOpen) {
      const closeBtnEl = queryVisibleTourEl('[data-tour="basket-drawer-close"]');
      const fmtPanelEl = queryVisibleTourEl('[data-tour="basket-format-panel"]');
      const nextSlot =
        closeBtnEl && fmtPanelEl
          ? {
              closeBottom: Math.round(closeBtnEl.getBoundingClientRect().bottom),
              fmtTop: Math.round(fmtPanelEl.getBoundingClientRect().top),
            }
          : null;
      const prevSlot = drawerSlotRef.current;
      if (
        (nextSlot === null) !== (prevSlot === null) ||
        (nextSlot &&
          prevSlot &&
          (Math.abs(nextSlot.closeBottom - prevSlot.closeBottom) > 1 || Math.abs(nextSlot.fmtTop - prevSlot.fmtTop) > 1))
      ) {
        drawerSlotRef.current = nextSlot;
        setDrawerSlot(nextSlot);
      }
    } else if (drawerSlotRef.current !== null) {
      drawerSlotRef.current = null;
      setDrawerSlot(null);
    }

    const sel = overrideTarget ?? targetSelectorRef.current;
    const targetEl = queryVisibleTourEl(sel);
    if (!targetEl) {
      if (spotRef.current !== null) {
        spotRef.current = null;
        setSpot(null);
      }
    } else {
      const r = targetEl.getBoundingClientRect();
      // Auto-scroll target into viewport once per sub-stage if partially out of view
      const scrollKey = `${subKeyRef.current}:${sel}`;
      if (
        scrolledKeyRef.current !== scrollKey &&
        (r.top < curVp.y + 8 || r.bottom > curVp.y + curVp.h - 8) &&
        r.height < curVp.h * 0.85
      ) {
        scrolledKeyRef.current = scrollKey;
        try {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch {
          // ignore scroll errors
        }
      }
      const pad = 6;
      const left = Math.max(curVp.x + 2, r.left - pad);
      const top = Math.max(curVp.y + 2, r.top - pad);
      const right = Math.min(curVp.x + curVp.w - 2, r.right + pad);
      const bottom = Math.min(curVp.y + curVp.h - 2, r.bottom + pad);
      const nextSpot: SpotRect | null =
        right - left >= 12 && bottom - top >= 12
          ? { left, top, width: right - left, height: bottom - top }
          : null;
      if (!sameRect(spotRef.current, nextSpot)) {
        spotRef.current = nextSpot;
        setSpot(nextSpot);
      }
    }
  }, []);

  // Synchronous pre-paint measurement whenever active target or viewport state transitions (0ms lag, immune to rAF throttle!)
  useLayoutEffect(() => {
    if (!open || subModalOpen) return;
    syncGeometryNow(stage.target);
  }, [
    open,
    subModalOpen,
    stage.target,
    stage.subKey,
    isDesktop,
    vp.w,
    vp.h,
    settingsOpen,
    hasOpenArticle,
    hasAudioTrack,
    basketCount,
    nav,
    syncGeometryNow,
  ]);

  useEffect(() => {
    if (!open || subModalOpen) return;
    let rafId = 0;
    let alive = true;
    let mutPending = false;

    const rafLoop = () => {
      if (!alive) return;
      syncGeometryNow();
      rafId = window.requestAnimationFrame(rafLoop);
    };
    rafId = window.requestAnimationFrame(rafLoop);

    const onImmediate = () => {
      if (alive) syncGeometryNow();
    };
    const intervalId = window.setInterval(onImmediate, 120);

    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && document.body) {
      mo = new MutationObserver(() => {
        if (!alive || mutPending) return;
        mutPending = true;
        queueMicrotask(() => {
          mutPending = false;
          if (alive) syncGeometryNow();
        });
      });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-tour'] });
    }

    window.addEventListener('resize', onImmediate);
    window.addEventListener('orientationchange', onImmediate);
    window.addEventListener('scroll', onImmediate, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', onImmediate);
    vv?.addEventListener('scroll', onImmediate);

    return () => {
      alive = false;
      window.cancelAnimationFrame(rafId);
      window.clearInterval(intervalId);
      mo?.disconnect();
      window.removeEventListener('resize', onImmediate);
      window.removeEventListener('orientationchange', onImmediate);
      window.removeEventListener('scroll', onImmediate, true);
      vv?.removeEventListener('resize', onImmediate);
      vv?.removeEventListener('scroll', onImmediate);
    };
  }, [open, subModalOpen, syncGeometryNow]);

  // Escape key closes tour cleanly
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleFinishOrSkip();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleFinishOrSkip]);

  useEffect(() => {
    return () => {
      clearAutoTimer();
      if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    };
  }, []);

  const triggerNudge = () => {
    setNudgePulse(true);
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    nudgeTimerRef.current = window.setTimeout(() => {
      nudgeTimerRef.current = null;
      setNudgePulse(false);
    }, 520);
  };

  if (!open || subModalOpen || typeof document === 'undefined') return null;

  const Icon = stage.icon;
  const progressPct = Math.round(((stepIdx + 1) / stepOrder.length) * 100);

  // 100% Real-Geometry Non-Overlapping Coachmark Card Solver
  const computeCardStyle = (): React.CSSProperties => {
    const margin = 12;
    const gap = 14;
    const realCardH = Math.max(132, Math.min(vp.h - margin * 2, Math.round(cardSize.h || 196)));
    const isNarrow = vp.w < 768;
    const cardW = isNarrow
      ? Math.max(240, Math.min(420, Math.round(vp.w - margin * 2)))
      : Math.min(352, Math.max(268, Math.round(vp.w - margin * 2)));

    const clampX = (x: number) => Math.max(vp.x + margin, Math.min(vp.x + vp.w - cardW - margin, x));
    const clampY = (y: number, h = realCardH) => Math.max(vp.y + margin, Math.min(vp.y + vp.h - h - margin, y));

    if (!spot) {
      return {
        position: 'fixed',
        left: Math.round(clampX(vp.x + (vp.w - cardW) / 2)),
        top: Math.round(clampY(vp.y + vp.h - realCardH - margin)),
        width: cardW,
        maxHeight: Math.round(vp.h - margin * 2),
      };
    }

    const spotRight = spot.left + spot.width;
    const spotBottom = spot.top + spot.height;
    const spaceRight = vp.x + vp.w - margin - (spotRight + gap);
    const spaceLeft = spot.left - gap - (vp.x + margin);
    const spaceBelow = vp.y + vp.h - margin - (spotBottom + gap);
    const spaceAbove = spot.top - gap - (vp.y + margin);

    if (!isNarrow) {
      // Desktop: pick the real side where full cardW x realCardH fits with zero overlap
      if (spaceRight >= cardW) {
        return {
          position: 'fixed',
          left: Math.round(spotRight + gap),
          top: Math.round(clampY(spot.top + (spot.height - realCardH) / 2)),
          width: cardW,
          maxHeight: Math.round(vp.h - margin * 2),
        };
      }
      if (spaceLeft >= cardW) {
        return {
          position: 'fixed',
          left: Math.round(spot.left - gap - cardW),
          top: Math.round(clampY(spot.top + (spot.height - realCardH) / 2)),
          width: cardW,
          maxHeight: Math.round(vp.h - margin * 2),
        };
      }
      if (spaceBelow >= realCardH) {
        return {
          position: 'fixed',
          left: Math.round(clampX(spot.left + (spot.width - cardW) / 2)),
          top: Math.round(spotBottom + gap),
          width: cardW,
          maxHeight: Math.round(spaceBelow),
        };
      }
      if (spaceAbove >= realCardH) {
        return {
          position: 'fixed',
          left: Math.round(clampX(spot.left + (spot.width - cardW) / 2)),
          top: Math.round(Math.max(vp.y + margin, spot.top - gap - realCardH)),
          width: cardW,
          maxHeight: Math.round(spaceAbove),
        };
      }
    } else {
      // Mobile / narrow: strictly pick above or below spot using real clearances
      const minFitH = Math.min(realCardH, 168);
      if (spaceBelow >= realCardH || (spaceBelow >= spaceAbove && spaceBelow >= minFitH)) {
        const availH = Math.max(132, Math.round(spaceBelow));
        const placedH = Math.min(realCardH, availH);
        return {
          position: 'fixed',
          left: Math.round(clampX(vp.x + (vp.w - cardW) / 2)),
          top: Math.round(Math.min(vp.y + vp.h - placedH - margin, spotBottom + gap)),
          width: cardW,
          maxHeight: availH,
        };
      }
      if (spaceAbove >= minFitH) {
        const availH = Math.max(132, Math.round(spaceAbove));
        const placedH = Math.min(realCardH, availH);
        return {
          position: 'fixed',
          left: Math.round(clampX(vp.x + (vp.w - cardW) / 2)),
          top: Math.round(Math.max(vp.y + margin, spot.top - gap - placedH)),
          width: cardW,
          maxHeight: availH,
        };
      }
    }

    // Special real-geometry slot for full-height Download Basket drawer (never covers × button or format pills!)
    if (stepId === 'basket-drawer' && dom.basketDrawerOpen && drawerSlot) {
      const slotTop = drawerSlot.closeBottom + 10;
      const slotAvail = drawerSlot.fmtTop - 10 - slotTop;
      if (slotAvail >= 120) {
        return {
          position: 'fixed',
          left: Math.round(clampX(spot.left + (spot.width - cardW) / 2)),
          top: slotTop,
          width: cardW,
          maxHeight: slotAvail,
        };
      }
    }

    // Fallback for tall full-screen/modal targets (e.g. settings-modal-card on small screens):
    // dock cleanly at bottom inside real viewport bounds
    return {
      position: 'fixed',
      left: Math.round(clampX(isNarrow ? vp.x + (vp.w - cardW) / 2 : vp.x + vp.w - cardW - margin)),
      top: Math.round(clampY(vp.y + vp.h - realCardH - margin)),
      width: cardW,
      maxHeight: Math.round(vp.h - margin * 2),
    };
  };

  const handlePrimaryContinue = () => {
    if (stage.mode === 'finish') {
      handleFinishOrSkip();
      return;
    }
    if (stepId === 'audio-orb') {
      cbRef.current.onStopAudio?.();
    }
    goToStep(stepIdx + 1);
  };

  const handleSkipCurrentStep = () => {
    if (stepId === 'audio-orb') {
      cbRef.current.onStopAudio?.();
    }
    if (stepIdx >= stepOrder.length - 1) {
      handleFinishOrSkip();
    } else {
      goToStep(stepIdx + 1);
    }
  };

  const shieldBottomTop = spot ? Math.max(0, spot.top + spot.height) : 0;
  const shieldRightLeft = spot ? Math.max(0, spot.left + spot.width) : 0;

  return createPortal(
    <div
      className="no-print fixed inset-0 z-[75] pointer-events-none"
      role="dialog"
      aria-modal="false"
      aria-label="新手功能交互引导"
    >
      {/* Purely Visual Dimmed Backdrop with Real Rounded Spotlight Cutout (NEVER blocks clicks!) */}
      <svg className="fixed inset-0 w-full h-full pointer-events-none" aria-hidden="true">
        <defs>
          <mask id="zt-tour-spotlight-mask">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {spot && (
              <rect
                x={spot.left}
                y={spot.top}
                width={spot.width}
                height={spot.height}
                rx="16"
                ry="16"
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill={spot ? 'rgba(15, 15, 18, 0.56)' : 'rgba(15, 15, 18, 0.34)'}
          mask="url(#zt-tour-spotlight-mask)"
        />
      </svg>

      {/* 4 Surrounding Click-Shields ONLY Outside Spotlight — Spotlight Interior Is 100% Native Click-Through! */}
      {spot && (
        <>
          <div
            onClick={triggerNudge}
            style={{ position: 'fixed', left: 0, top: 0, right: 0, height: Math.max(0, spot.top) }}
            className="pointer-events-auto"
            aria-hidden="true"
          />
          <div
            onClick={triggerNudge}
            style={{ position: 'fixed', left: 0, top: shieldBottomTop, right: 0, bottom: 0 }}
            className="pointer-events-auto"
            aria-hidden="true"
          />
          <div
            onClick={triggerNudge}
            style={{
              position: 'fixed',
              left: 0,
              top: spot.top,
              width: Math.max(0, spot.left),
              height: spot.height,
            }}
            className="pointer-events-auto"
            aria-hidden="true"
          />
          <div
            onClick={triggerNudge}
            style={{
              position: 'fixed',
              left: shieldRightLeft,
              top: spot.top,
              right: 0,
              height: spot.height,
            }}
            className="pointer-events-auto"
            aria-hidden="true"
          />
        </>
      )}

      {/* Glowing Real-Coordinate Spotlight Ring (Zero Transition Lag on Resize/Scroll!) */}
      {spot && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: spot.left,
            top: spot.top,
            width: spot.width,
            height: spot.height,
          }}
          className={`pointer-events-none rounded-2xl ring-2 transition-shadow duration-200 ${
            nudgePulse
              ? 'ring-[#F5D37E] shadow-[0_0_0_6px_rgba(195,36,30,0.45),0_0_32px_rgba(245,211,126,0.75)]'
              : 'ring-[#D3AF66] shadow-[0_0_0_3px_rgba(195,36,30,0.28),0_0_22px_rgba(211,175,102,0.42)]'
          }`}
        />
      )}

      {/* Compact Real-Position Interactive Coachmark Card */}
      <div
        ref={cardRef}
        data-tour-card="true"
        style={computeCardStyle()}
        className="pointer-events-auto bg-white text-[#1F1E1B] rounded-2xl shadow-[0_18px_52px_rgba(0,0,0,0.34)] border border-[#E7E2D6] overflow-hidden flex flex-col"
      >
        {/* Top Progress Bar */}
        <div className="h-1 bg-[#F2F0EA] w-full shrink-0">
          <div
            className="h-full bg-gradient-to-r from-[#C3241E] to-[#D3AF66] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Header */}
        <div className="px-4 pt-3 pb-1.5 flex items-start justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-xl bg-[#FCEAEA] text-[#C3241E] flex items-center justify-center shrink-0">
              <Icon className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <span className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FAF5E8] text-[#9A6E1C] leading-none mb-1">
                {stage.badge}
              </span>
              <h3 className="font-serif-zt font-bold text-[14px] leading-snug text-[#1F1E1B]">{stage.title}</h3>
            </div>
          </div>

          <button
            type="button"
            onClick={handleFinishOrSkip}
            className="shrink-0 px-2 py-1 rounded-full text-[11px] font-medium text-[#76736B] hover:text-[#1F1E1B] hover:bg-[#F2F0EA] cursor-pointer transition inline-flex items-center gap-0.5"
            aria-label="跳过新手教程"
          >
            <span>跳过</span>
            <X className="w-3 h-3" />
          </button>
        </div>

        {/* Body + Live Action Instruction Pill */}
        <div className="px-4 pb-2.5 overflow-y-auto space-y-2">
          <p className="text-[12px] text-[#4F4D47] leading-relaxed">{stage.desc}</p>

          <div
            className={`px-3 py-2 rounded-xl border flex items-center gap-2 text-[11.5px] font-semibold leading-snug transition ${
              stage.mode === 'action'
                ? nudgePulse
                  ? 'bg-[#FCEAEA] border-[#C3241E] text-[#8D1B17] scale-[1.01]'
                  : 'bg-[#FFF8EB] border-[#E8D09B] text-[#7A5412]'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {stage.mode === 'action' ? (
              liveIsDesktop ? (
                <MousePointerClick className="w-3.5 h-3.5 text-[#C3241E] shrink-0" />
              ) : (
                <Hand className="w-3.5 h-3.5 text-[#C3241E] shrink-0" />
              )
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            )}
            <span>
              {stage.mode === 'action' ? `${liveIsDesktop ? '请操作' : '请轻点'}：${stage.actionHint}` : stage.actionHint}
            </span>
          </div>
        </div>

        {/* Footer Controls */}
        <div className="px-4 py-2.5 bg-[#FAF9F6] border-t border-[#EFECE4] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            {stepIdx > 0 && (
              <button
                type="button"
                onClick={() => goToStep(stepIdx - 1)}
                className="px-2.5 py-1 rounded-full bg-white border border-[#E5E1D6] hover:border-[#C3241E]/50 text-[11px] font-medium text-[#4F4D47] inline-flex items-center gap-0.5 cursor-pointer transition"
              >
                <ChevronLeft className="w-3 h-3" /> 上一步
              </button>
            )}
            <span className="text-[11px] font-mono text-[#8C887E]">
              {stepIdx + 1}/{stepOrder.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {stage.mode === 'finish' ? (
              <button
                type="button"
                onClick={handlePrimaryContinue}
                className="px-3.5 py-1.5 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shadow-xs transition"
              >
                {stage.continueLabel || '完成引导'} <CheckCircle2 className="w-3.5 h-3.5" />
              </button>
            ) : stage.mode === 'inspect' ? (
              <button
                type="button"
                onClick={handlePrimaryContinue}
                className="px-3.5 py-1.5 rounded-full bg-[#1F1E1B] hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-0.5 cursor-pointer shadow-xs transition"
              >
                {stage.continueLabel || '继续下一步'} <ChevronRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSkipCurrentStep}
                className="px-2.5 py-1 rounded-full bg-white border border-[#E5E1D6] hover:border-[#1F1E1B]/40 text-[11px] font-medium text-[#6E6B64] hover:text-[#1F1E1B] inline-flex items-center gap-0.5 cursor-pointer transition"
              >
                跳过此步 <ChevronRight className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
