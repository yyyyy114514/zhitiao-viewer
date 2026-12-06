import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  X,
  Headphones,
  Download,
  Volume2,
  Minimize2,
  GripHorizontal,
  ChevronDown,
  RotateCcw,
  RotateCw,
  Timer,
  BookOpen,
  Loader2,
} from 'lucide-react';
import type { AudioTrack } from '../../types';
import { WebSpeechController } from '../../lib/tts';
import { fetchClientAudioBytes, saveFilename, triggerDownload } from '../../lib/clientExport';
import { formatZhitiaoInlineTitle } from '../../lib/quoteFormat';
import { handleImgError, mediaSrc } from '../../lib/mediaUrl';

interface Props {
  track: AudioTrack | null;
  peekSec?: number;
  forceOrbPeek?: boolean;
  onClose: () => void;
  onActiveParagraphChange: (idx: number) => void;
  onReopenTarget?: (t: AudioTrack['target']) => void;
}

const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];
const SLEEP_OPTIONS: Array<{ val: number; label: string }> = [
  { val: 0, label: '不定时' },
  { val: 10, label: '10分钟' },
  { val: 20, label: '20分钟' },
  { val: 30, label: '30分钟' },
  { val: -1, label: '播完本篇' },
];
const ORB_SIZE = 50;
const CARD_EST_H = 74;

function readAudioViewport(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1280, h: 800 };
  return {
    w: document.documentElement?.clientWidth || window.innerWidth,
    h: document.documentElement?.clientHeight || window.innerHeight,
  };
}

function fmtTime(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const StickyAudioPlayer: React.FC<Props> = ({
  track,
  peekSec = 1.5,
  forceOrbPeek = false,
  onClose,
  onActiveParagraphChange,
  onReopenTarget,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsRef = useRef<WebSpeechController | null>(null);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [paraIdx, setParaIdx] = useState(0);

  // Sleep timer: 0 = off, >0 = minutes remaining countdown, -1 = stop after current track
  const [sleepMode, setSleepMode] = useState<number>(0);
  const [sleepSecLeft, setSleepSecLeft] = useState<number>(0);

  // ==================== Viewport & Draggable + Edge-Docking ("靠边吸边") State ====================
  const [viewport, setViewport] = useState(() => readAudioViewport());
  const [isResizing, setIsResizing] = useState(false);
  const isMobile = viewport.w < 768;
  const cardW = Math.min(440, Math.max(280, viewport.w - 20));
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    const { w, h } = readAudioViewport();
    const cw = Math.min(440, Math.max(280, w - 20));
    return {
      x: w >= 768 ? Math.max(12, w - cw - 24) : 10,
      y: w >= 768 ? Math.max(52, h - CARD_EST_H - 24) : Math.max(52, h - CARD_EST_H - 72),
    };
  });
  const orbBtnRef = useRef<HTMLButtonElement | null>(null);
  const desktopBarRef = useRef<HTMLDivElement | null>(null);
  const resizeRafRef = useRef<number | null>(null);
  const barSizeRef = useRef<{ w: number; h: number }>({ w: cardW, h: CARD_EST_H });
  const [dockedSide, setDockedSide] = useState<'left' | 'right' | null>(null);
  const lastSideRef = useRef<'left' | 'right'>('right');
  const [orbYRatio, setOrbYRatio] = useState(0.58);
  const [orbDragPos, setOrbDragPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingCard, setIsDraggingCard] = useState(false);
  const [isPeeked, setIsPeeked] = useState(false);

  // Bidirectional Orb <-> Audio Player transition animation state (Mobile & PC)
  const [animStage, setAnimStage] = useState<'idle' | 'expanding-start' | 'expanding' | 'minimizing'>('idle');
  const [animOrigin, setAnimOrigin] = useState<{ x: number; y: number }>({ x: 360, y: 460 });
  const [animDelta, setAnimDelta] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [orbPop, setOrbPop] = useState(false);
  const [dlBusy, setDlBusy] = useState(false);
  const [dlProgressText, setDlProgressText] = useState('');

  const hoveringRef = useRef(false);
  const orbWasDraggedRef = useRef(false);
  const expandedAtRef = useRef(0);
  const peekTimerRef = useRef<number | null>(null);
  const morphTimerRef = useRef<number | null>(null);
  const orbPopTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);
  const dlAbortRef = useRef<AbortController | null>(null);
  const dlResetTimerRef = useRef<number | null>(null);
  const dlGenRef = useRef(0);
  const mobileSwipeRef = useRef<{ startY: number; pointerId: number } | null>(null);
  const cardDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const orbDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const safePeekSec = Number(peekSec) > 0 ? Number(peekSec) : 1.5;
  const peekMs = Math.max(300, Math.min(15000, Math.round(safePeekSec * 1000)));
  const speed = SPEEDS[speedIdx];

  const clearPeekTimer = () => {
    if (peekTimerRef.current) {
      window.clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
  };

  const clearMorphTimers = () => {
    if (morphTimerRef.current !== null) {
      window.clearTimeout(morphTimerRef.current);
      morphTimerRef.current = null;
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

  const scheduleAutoTuck = (delayMs = peekMs) => {
    clearPeekTimer();
    peekTimerRef.current = window.setTimeout(() => {
      peekTimerRef.current = null;
      if (!hoveringRef.current && !orbDragRef.current) {
        setIsPeeked(false);
      }
    }, delayMs);
  };

  useEffect(() => {
    const onResize = () => {
      const { w, h } = readAudioViewport();
      setIsResizing(true);
      setViewport({ w, h });
      if (resizeRafRef.current !== null) window.cancelAnimationFrame(resizeRafRef.current);
      resizeRafRef.current = window.requestAnimationFrame(() => {
        resizeRafRef.current = null;
        setIsResizing(false);
      });
      const barEl = desktopBarRef.current;
      const cw = barEl && barEl.offsetWidth > 0 ? barEl.offsetWidth : Math.min(440, Math.max(280, w - 20));
      const ch = barEl && barEl.offsetHeight > 0 ? barEl.offsetHeight : barSizeRef.current.h;
      barSizeRef.current = { w: cw, h: ch };
      setPos((p) => ({
        x: Math.max(8, Math.min(w - cw - 8, p.x)),
        y: Math.max(48, Math.min(h - ch - 12, p.y)),
      }));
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
      clearPeekTimer();
      clearMorphTimers();
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      if (orbPopTimerRef.current !== null) window.clearTimeout(orbPopTimerRef.current);
      if (dlResetTimerRef.current !== null) window.clearTimeout(dlResetTimerRef.current);
      if (dlAbortRef.current) {
        dlAbortRef.current.abort();
        dlAbortRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (dockedSide || isMobile || animStage !== 'idle') return;
    const el = desktopBarRef.current;
    if (!el) return;
    const syncBarSize = () => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) {
        barSizeRef.current = { w: el.offsetWidth, h: el.offsetHeight };
      }
    };
    syncBarSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncBarSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [dockedSide, isMobile, animStage, track?.mode]);

  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    ttsRef.current = new WebSpeechController({
      onParagraphChange: (i) => {
        setParaIdx(Math.max(0, i));
        onActiveParagraphChange(i);
      },
      onStateChange: (p) => setPlaying(p),
      onEnded: () => {
        setPlaying(false);
        setSleepMode((m) => (m === -1 ? 0 : m));
      },
    });
    return () => {
      ttsRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    ttsRef.current?.stop();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlaying(false);
    setCurTime(0);
    setParaIdx(0);
    clearMorphTimers();
    setAnimStage('idle');
    setDockedSide(null); // open player cleanly when starting a new track
    dlGenRef.current++;
    if (dlAbortRef.current) {
      dlAbortRef.current.abort();
      dlAbortRef.current = null;
    }
    if (dlResetTimerRef.current !== null) {
      window.clearTimeout(dlResetTimerRef.current);
      dlResetTimerRef.current = null;
    }
    setDlBusy(false);
    setDlProgressText('');
    onActiveParagraphChange(-1);

    if (!track) return;

    let playTimer: number | null = null;
    if (track.mode === 'mp3' && track.mp3Url) {
      setDuration(track.duration || 0);
      playTimer = window.setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.playbackRate = speedRef.current;
          audioRef.current.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
        }
      }, 60);
    } else if (track.mode === 'tts' && track.paragraphs?.length) {
      ttsRef.current?.load(track.paragraphs, speedRef.current);
      ttsRef.current?.play(0);
    }
    return () => {
      if (playTimer !== null) window.clearTimeout(playTimer);
    };
  }, [track]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
    ttsRef.current?.setRate(speed);
  }, [speed]);

  // Auto-scroll active paragraph in mobile full-screen TTS lyrics view
  useEffect(() => {
    if (isMobile && !dockedSide && track?.mode === 'tts' && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [paraIdx, isMobile, dockedSide, track?.mode]);

  // Sleep timer countdown (pure state tick; pause side-effect handled cleanly in effect below)
  useEffect(() => {
    if (sleepMode <= 0 || !playing) return;
    const id = window.setInterval(() => {
      setSleepSecLeft((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepMode, playing]);

  useEffect(() => {
    if (sleepMode > 0 && sleepSecLeft === 0) {
      if (audioRef.current) audioRef.current.pause();
      ttsRef.current?.pause();
      setPlaying(false);
      setSleepMode(0);
    }
  }, [sleepMode, sleepSecLeft]);

  if (!track) return null;

  const cleanTrackTitle = formatZhitiaoInlineTitle(track.title) || track.title;
  const totalParas = Math.max(1, track.paragraphs?.length || 1);

  const togglePlay = () => {
    if (track.mode === 'mp3' && audioRef.current) {
      if (playing) {
        audioRef.current.pause();
        setPlaying(false);
      } else {
        audioRef.current.play().then(() => setPlaying(true)).catch(() => {});
      }
    } else if (track.mode === 'tts') {
      if (playing) ttsRef.current?.pause();
      else ttsRef.current?.play(paraIdx);
    }
  };

  const seekBy = (deltaSec: number) => {
    if (track.mode === 'mp3' && audioRef.current) {
      const next = Math.max(0, Math.min(duration || 0, audioRef.current.currentTime + deltaSec));
      audioRef.current.currentTime = next;
      setCurTime(next);
    }
  };

  const selectSleepMode = (val: number) => {
    setSleepMode(val);
    setSleepSecLeft(val > 0 ? val * 60 : 0);
  };

  const handleClose = () => {
    clearPeekTimer();
    clearMorphTimers();
    ttsRef.current?.stop();
    if (audioRef.current) audioRef.current.pause();
    setSleepMode(0);
    setSleepSecLeft(0);
    onActiveParagraphChange(-1);
    onClose();
  };

  const handleDownloadCurrentMp3 = async () => {
    if (!track || track.mode !== 'mp3' || !track.mp3Url || dlBusy) return;
    const gen = ++dlGenRef.current;
    if (dlResetTimerRef.current !== null) {
      window.clearTimeout(dlResetTimerRef.current);
      dlResetTimerRef.current = null;
    }
    if (dlAbortRef.current) dlAbortRef.current.abort();
    const ctrl = new AbortController();
    dlAbortRef.current = ctrl;
    setDlBusy(true);
    setDlProgressText('拉取中...');
    let lastTs = 0;
    try {
      const { blob } = await fetchClientAudioBytes(track.mp3Url, {
        signal: ctrl.signal,
        onProgress: (loaded, total) => {
          if (gen !== dlGenRef.current) return;
          const now = Date.now();
          if (now - lastTs < 220) return;
          lastTs = now;
          if (total > 0) {
            setDlProgressText(`${Math.min(99, Math.round((loaded / total) * 100))}%`);
          } else {
            setDlProgressText(`${(loaded / 1048576).toFixed(1)}MB`);
          }
        },
      });
      if (gen !== dlGenRef.current) return;
      triggerDownload(blob, saveFilename(cleanTrackTitle, 'mp3'), 'audio/mpeg');
      setDlProgressText('已保存');
      dlResetTimerRef.current = window.setTimeout(() => {
        if (gen === dlGenRef.current) setDlProgressText('');
        dlResetTimerRef.current = null;
      }, 1800);
    } catch {
      if (gen !== dlGenRef.current) return;
      setDlProgressText('下载失败');
      dlResetTimerRef.current = window.setTimeout(() => {
        if (gen === dlGenRef.current) setDlProgressText('');
        dlResetTimerRef.current = null;
      }, 2200);
    } finally {
      if (dlAbortRef.current === ctrl) dlAbortRef.current = null;
      if (gen === dlGenRef.current) setDlBusy(false);
    }
  };

  const dockToSide = (side: 'left' | 'right', yPx?: number, immediate = false) => {
    lastSideRef.current = side;
    const liveVp = readAudioViewport();
    const barEl = desktopBarRef.current;
    const realBarW = barEl && barEl.offsetWidth > 0 ? barEl.offsetWidth : barSizeRef.current.w || cardW;
    const realBarH = barEl && barEl.offsetHeight > 0 ? barEl.offsetHeight : barSizeRef.current.h || CARD_EST_H;
    const realBarCx = pos.x + realBarW / 2;
    const realBarCy = pos.y + realBarH / 2;

    const targetY = yPx !== undefined ? yPx : isMobile ? Math.round(liveVp.h * orbYRatio) : pos.y;
    const minOrbTop = 56;
    const maxOrbTop = Math.max(minOrbTop, liveVp.h - 96);
    const clampedTargetY = Math.max(minOrbTop, Math.min(maxOrbTop, targetY));
    const nextRatio = Math.max(0.04, Math.min(0.95, Number((clampedTargetY / Math.max(1, liveVp.h)).toFixed(4))));
    const orbTop = Math.round(Math.max(minOrbTop, Math.min(maxOrbTop, liveVp.h * nextRatio)));
    const orbCx = side === 'left' ? 12 + ORB_SIZE / 2 : liveVp.w - 12 - ORB_SIZE / 2;
    const orbCy = orbTop + ORB_SIZE / 2;

    clearMorphTimers();
    if (immediate || dockedSide) {
      setOrbYRatio(nextRatio);
      setDockedSide(side);
      setAnimStage('idle');
      setIsPeeked(true);
      scheduleAutoTuck(peekMs);
      return;
    }

    setAnimOrigin({ x: Math.round(orbCx), y: Math.round(orbCy) });
    setAnimDelta({
      dx: Math.round(orbCx - realBarCx),
      dy: Math.round(orbCy - realBarCy),
    });
    setAnimStage('minimizing');

    const dur = isMobile ? 280 : 255;
    morphTimerRef.current = window.setTimeout(() => {
      morphTimerRef.current = null;
      setOrbYRatio(nextRatio);
      setDockedSide(side);
      setAnimStage('idle');
      setIsPeeked(true);
      setOrbPop(true);
      if (orbPopTimerRef.current !== null) window.clearTimeout(orbPopTimerRef.current);
      orbPopTimerRef.current = window.setTimeout(() => {
        orbPopTimerRef.current = null;
        setOrbPop(false);
      }, 340);
      scheduleAutoTuck(peekMs);
    }, dur);
  };

  const expandFromOrb = (targetX?: number, targetY?: number) => {
    expandedAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const liveVp = readAudioViewport();
    const orbRect = orbBtnRef.current?.getBoundingClientRect();
    clearPeekTimer();
    clearMorphTimers();
    hoveringRef.current = false;
    setIsPeeked(false);

    const curSide = dockedSide || lastSideRef.current;
    const curOrbTop = Math.round(Math.max(56, Math.min(Math.max(56, liveVp.h - 96), liveVp.h * orbYRatio)));
    const hasCustomDrop = targetX !== undefined && targetY !== undefined;
    const realBarW = barSizeRef.current.w || Math.min(440, Math.max(280, liveVp.w - 20));
    const realBarH = barSizeRef.current.h || CARD_EST_H;
    const orbCx = hasCustomDrop
      ? Math.round(targetX + realBarW / 2)
      : orbRect && orbRect.width > 0
      ? Math.round(orbRect.left + orbRect.width / 2)
      : curSide === 'left'
      ? Math.round(effectivePeeked ? 12 + ORB_SIZE / 2 : ORB_SIZE * 0.24)
      : Math.round(effectivePeeked ? liveVp.w - 12 - ORB_SIZE / 2 : liveVp.w - ORB_SIZE * 0.24);
    const orbCy = hasCustomDrop
      ? Math.round(targetY + ORB_SIZE / 2)
      : orbRect && orbRect.height > 0
      ? Math.round(orbRect.top + orbRect.height / 2)
      : curOrbTop + ORB_SIZE / 2;
    setAnimOrigin({ x: orbCx, y: orbCy });

    if (!isMobile) {
      const orbY = targetY !== undefined ? targetY : orbRect ? Math.round(orbRect.top) : curOrbTop;
      const defaultX =
        targetX !== undefined
          ? targetX
          : curSide === 'left'
          ? 36
          : Math.max(10, liveVp.w - realBarW - 36);
      const nextX = Math.max(10, Math.min(liveVp.w - realBarW - 10, defaultX));
      const nextY = Math.max(48, Math.min(liveVp.h - realBarH - 16, orbY));
      setPos({ x: nextX, y: nextY });
      setAnimDelta({
        dx: Math.round(orbCx - (nextX + realBarW / 2)),
        dy: Math.round(orbCy - (nextY + realBarH / 2)),
      });
    }

    setDockedSide(null);
    setAnimStage('expanding-start');
    raf1Ref.current = window.requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = window.requestAnimationFrame(() => {
        raf2Ref.current = null;
        setAnimStage('expanding');
        morphTimerRef.current = window.setTimeout(() => {
          morphTimerRef.current = null;
          setAnimStage('idle');
        }, 340);
      });
    });
  };

  // ==================== Desktop Expanded Card Drag Handlers ====================
  const onCardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, a, input, [data-no-drag="true"]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    cardDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
  };

  const onCardPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const info = cardDragRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    const dx = e.clientX - info.startX;
    const dy = e.clientY - info.startY;
    if (!info.moved && Math.hypot(dx, dy) > 6) {
      info.moved = true;
      setIsDraggingCard(true);
    }
    if (info.moved) {
      const nextX = Math.max(-28, Math.min(viewport.w - cardW + 28, info.origX + dx));
      const nextY = Math.max(44, Math.min(viewport.h - CARD_EST_H - 8, info.origY + dy));
      setPos({ x: nextX, y: nextY });
    }
  };

  const onCardPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const info = cardDragRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    cardDragRef.current = null;
    setIsDraggingCard(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    if (!info.moved) return;

    const fx = Math.max(-cardW * 0.45, Math.min(viewport.w - cardW * 0.55, info.origX + (e.clientX - info.startX)));
    const fy = Math.max(44, Math.min(viewport.h - CARD_EST_H - 12, info.origY + (e.clientY - info.startY)));
    if (fx <= 28) {
      dockToSide('left', fy);
    } else if (fx + cardW >= viewport.w - 28) {
      dockToSide('right', fy);
    } else {
      setPos({
        x: Math.max(10, Math.min(viewport.w - cardW - 10, fx)),
        y: Math.max(48, Math.min(viewport.h - CARD_EST_H - 12, fy)),
      });
    }
  };

  const onCardPointerCancel = () => {
    cardDragRef.current = null;
    setIsDraggingCard(false);
  };

  // ==================== Edge-Docked Orb Drag & Tap Handlers ====================
  const minOrbTop = 56;
  const maxOrbTop = Math.max(minOrbTop, viewport.h - 96);
  const clampedOrbTop = Math.round(Math.max(minOrbTop, Math.min(maxOrbTop, viewport.h * orbYRatio)));

  const onOrbPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    orbWasDraggedRef.current = false;
    const rect = e.currentTarget.getBoundingClientRect();
    orbDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      moved: false,
    };
  };

  const onOrbPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const info = orbDragRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    const dx = e.clientX - info.startX;
    const dy = e.clientY - info.startY;
    if (!info.moved && Math.hypot(dx, dy) > 6) {
      info.moved = true;
      orbWasDraggedRef.current = true;
      clearPeekTimer();
      setIsPeeked(true);
    }
    if (info.moved) {
      const nextX = Math.max(4, Math.min(viewport.w - ORB_SIZE - 4, info.origX + dx));
      const nextY = Math.max(minOrbTop, Math.min(maxOrbTop, info.origY + dy));
      setOrbDragPos({ x: nextX, y: nextY });
    }
  };

  const onOrbPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const info = orbDragRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    orbDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    if (info.moved) {
      const fx = Math.max(4, Math.min(viewport.w - ORB_SIZE - 4, info.origX + (e.clientX - info.startX)));
      const fy = Math.max(minOrbTop, Math.min(maxOrbTop, info.origY + (e.clientY - info.startY)));
      setOrbDragPos(null);
      // Always slide smoothly back to the nearest left/right edge (unified with download basket on mobile & desktop)
      dockToSide(fx + ORB_SIZE / 2 < viewport.w / 2 ? 'left' : 'right', fy, true);
      return;
    }
    // Pure tap expands inside onClick (after pointerup) so touch synthetic click never leaks into newly mounted player controls!
  };

  const onOrbClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (orbWasDraggedRef.current) {
      orbWasDraggedRef.current = false;
      return;
    }
    expandFromOrb();
  };

  const onOrbPointerCancel = () => {
    orbDragRef.current = null;
    setOrbDragPos(null);
    if (!hoveringRef.current) scheduleAutoTuck(peekMs);
  };

  // Mobile full-screen swipe-down header to minimize back to floating orb
  const onMobileHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, a, input')) return;
    mobileSwipeRef.current = { startY: e.clientY, pointerId: e.pointerId };
  };
  const onMobileHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const info = mobileSwipeRef.current;
    mobileSwipeRef.current = null;
    if (info && info.pointerId === e.pointerId && e.clientY - info.startY > 65) {
      dockToSide(lastSideRef.current);
    }
  };
  const onMobileHeaderPointerCancel = () => {
    mobileSwipeRef.current = null;
  };

  const nearSnapEdge = isDraggingCard && (pos.x <= 28 || pos.x + cardW >= viewport.w - 28);
  const isDraggingOrb = orbDragPos !== null;
  const effectivePeeked = isPeeked || Boolean(forceOrbPeek);

  const orbTuckOffset = Math.round(ORB_SIZE * 0.52);
  const dockedOrbX =
    dockedSide === 'left'
      ? effectivePeeked
        ? 12
        : -orbTuckOffset
      : effectivePeeked
      ? viewport.w - ORB_SIZE - 12
      : viewport.w - ORB_SIZE + orbTuckOffset;
  const orbX = isDraggingOrb ? orbDragPos.x : dockedOrbX;
  const orbY = isDraggingOrb ? orbDragPos.y : clampedOrbTop;

  const orbStyle: React.CSSProperties = {
    position: 'fixed',
    left: 0,
    top: 0,
    width: ORB_SIZE,
    height: ORB_SIZE,
    transform: `translate3d(${Math.round(orbX)}px, ${Math.round(orbY)}px, 0) scale(${isDraggingOrb ? 1.07 : 1})`,
    opacity: isDraggingOrb || effectivePeeked ? 1 : 0.86,
    transition:
      isDraggingOrb || isResizing
        ? 'none'
        : 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease, box-shadow 220ms ease',
    touchAction: 'none',
    willChange: 'transform',
  };

  // Always stream official MP3 through zero-disk /api/v1/audio-stream (Cache-Control: no-store, 206 Range)
  // to avoid Tencent COS / Baishan CDN returning broken 304 Not Modified (ERR_CONTENT_LENGTH_MISMATCH) on Range replays
  const effectiveMp3Src =
    track.mode === 'mp3' && track.mp3Url
      ? track.mp3Url.startsWith('/api/')
        ? track.mp3Url
        : `/api/v1/audio-stream?url=${encodeURIComponent(track.mp3Url)}`
      : '';

  return (
    <>
      {/* Keep <audio> continuously mounted across docked/expanded transitions so playback never interrupts */}
      {track.mode === 'mp3' && effectiveMp3Src && (
        <audio
          ref={audioRef}
          src={effectiveMp3Src}
          // @ts-expect-error referrerPolicy supported on HTMLAudioElement in modern browsers
          referrerPolicy="no-referrer"
          onTimeUpdate={(e) => setCurTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || track.duration || 0)}
          onEnded={() => {
            setPlaying(false);
            if (sleepMode === -1) setSleepMode(0);
          }}
        />
      )}

      {/* ==================== 1. EDGE-DOCKED FLOATING AUDIO ORB (Mobile & Desktop) ==================== */}
      {dockedSide ? (
        <button
          ref={orbBtnRef}
          type="button"
          data-tour="audio-floating-orb"
          style={orbStyle}
          onPointerDown={onOrbPointerDown}
          onPointerMove={onOrbPointerMove}
          onPointerUp={onOrbPointerUp}
          onPointerCancel={onOrbPointerCancel}
          onClick={onOrbClick}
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
              if (!orbDragRef.current) scheduleAutoTuck(peekMs);
            }
          }}
          className="no-print z-[59] rounded-full select-none cursor-grab active:cursor-grabbing bg-transparent p-0 border-0"
          title={
            isMobile
              ? '点击展开全屏听书播放器，拖动可调整位置并自动吸边'
              : isPeeked
              ? '点击展开听书面板，或拖离边缘恢复悬浮条'
              : `听书悬浮球（移入或点击展开，支持拖动吸边）`
          }
          aria-label="展开听书播放器"
        >
          <div
            className={`w-full h-full rounded-full flex items-center justify-center border-2 relative ${
              orbPop ? 'zt-orb-pop-in' : ''
            } ${
              playing
                ? 'bg-[#C3241E] border-[#F4D996]/85 text-white shadow-[0_8px_24px_rgba(195,36,30,0.44)]'
                : 'bg-[#1F1E1B] border-[#D3AF66]/55 text-white shadow-[0_8px_24px_rgba(31,30,27,0.36)]'
            }`}
          >
            {track.mode === 'mp3' ? (
              <Headphones className={`w-5 h-5 ${playing ? 'animate-pulse' : ''}`} />
            ) : (
              <Volume2 className={`w-5 h-5 ${playing ? 'animate-pulse' : ''}`} />
            )}

            {/* Playing / Paused Status Dot */}
            <span
              className={`absolute -top-0.5 ${
                dockedSide === 'left' ? '-right-0.5' : '-left-0.5'
              } w-4 h-4 rounded-full flex items-center justify-center border border-white/90 text-[8px] font-bold shadow-xs ${
                playing ? 'bg-emerald-500 text-white' : 'bg-[#76736B] text-white'
              }`}
            >
              {playing ? '▶' : '❚'}
            </span>

            {/* Side Label Pill When Popped Out */}
            {effectivePeeked && !isDraggingOrb && (
              <span
                className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${
                  dockedSide === 'left' ? 'left-full ml-2' : 'right-full mr-2'
                } px-2.5 py-1 rounded-full bg-[#1F1E1B]/95 text-white text-[11px] font-medium whitespace-nowrap shadow-md border border-white/10 max-w-[180px] truncate`}
              >
                {playing ? '朗读中 · ' : '已暂停 · '}
                {cleanTrackTitle}
              </span>
            )}
          </div>
        </button>
      ) : isMobile ? (
        /* ==================== 2. MOBILE FULL-SCREEN MUSIC-APP AUDIO PLAYER ==================== */
        <div
          data-tour="audio-mobile-fullscreen"
          onClickCapture={(e) => {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - expandedAtRef.current < 280) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          style={
            animStage === 'idle'
              ? undefined
              : {
                  transformOrigin: `${animOrigin.x}px ${animOrigin.y}px`,
                  transform: animStage === 'expanding' ? 'scale(1)' : 'scale(0.08)',
                  opacity: animStage === 'expanding' ? 1 : animStage === 'expanding-start' ? 0.15 : 0,
                  borderRadius: animStage === 'expanding' ? '0px' : '999px',
                  transition:
                    animStage === 'expanding'
                      ? 'transform 330ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease, border-radius 330ms cubic-bezier(0.22, 1, 0.36, 1)'
                      : animStage === 'minimizing'
                      ? 'transform 275ms cubic-bezier(0.32, 0, 0.67, 0), opacity 220ms ease, border-radius 275ms cubic-bezier(0.32, 0, 0.67, 0)'
                      : 'none',
                  willChange: 'transform, opacity',
                  pointerEvents: animStage === 'minimizing' || animStage === 'expanding-start' ? 'none' : 'auto',
                }
          }
          className="no-print fixed inset-0 z-[64] h-[100dvh] w-full flex flex-col bg-gradient-to-b from-[#2A1515] via-[#17171B] to-[#0F0F12] text-white select-none overflow-hidden"
          role="dialog"
          aria-label="听书全屏播放器"
        >
          {/* Ambient radial crimson-gold glow */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[360px] h-[360px] rounded-full bg-[#C3241E]/22 blur-[96px]"
          />

          {/* Top Bar (swipe down or click ChevronDown to minimize to floating orb) */}
          <div
            onPointerDown={onMobileHeaderPointerDown}
            onPointerUp={onMobileHeaderPointerUp}
            onPointerCancel={onMobileHeaderPointerCancel}
            style={{ touchAction: 'none' }}
            className="relative z-10 px-4 pt-3 pb-2 flex items-center justify-between gap-2 shrink-0"
          >
            <button
              type="button"
              data-tour="audio-mobile-minimize-btn"
              onClick={() => dockToSide(lastSideRef.current)}
              className="px-3 py-2 rounded-full bg-white/10 active:bg-white/20 text-white flex items-center gap-1 text-xs font-medium cursor-pointer"
              aria-label="最小化为听书悬浮球"
            >
              <ChevronDown className="w-4 h-4" />
              <span>最小化</span>
            </button>

            <div className="flex flex-col items-center min-w-0">
              <span className="text-[11px] font-medium tracking-wide text-[#F2D59B]">
                {track.mode === 'mp3' ? '纸条原声精读' : '智能语音听书'}
              </span>
              {sleepMode !== 0 && (
                <span className="text-[10px] text-emerald-300 mt-0.5 flex items-center gap-1">
                  <Timer className="w-2.5 h-2.5" />
                  {sleepMode === -1 ? '播完本篇停止' : `${fmtTime(sleepSecLeft)} 后暂停`}
                </span>
              )}
            </div>

            <button
              type="button"
              data-tour="audio-mobile-close-btn"
              onClick={handleClose}
              className="p-2 rounded-full bg-white/10 active:bg-white/20 text-white/80 hover:text-white cursor-pointer"
              aria-label="关闭听书"
              title="停止并关闭听书"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Center Stage: Vinyl/Cover Artwork (MP3) OR Synchronized Scrolling Lyrics (TTS) */}
          <div className="relative z-10 flex-1 min-h-0 flex flex-col px-6 py-3 overflow-hidden">
            {track.mode === 'mp3' ? (
              <div
                onPointerDown={onMobileHeaderPointerDown}
                onPointerUp={onMobileHeaderPointerUp}
                onPointerCancel={onMobileHeaderPointerCancel}
                style={{ touchAction: 'none' }}
                className="flex-1 flex flex-col items-center justify-center text-center gap-6"
              >
                {/* Music-App Vinyl / Cover Disc */}
                <div className="relative w-52 h-52 rounded-full p-2.5 bg-gradient-to-br from-white/12 via-white/5 to-black/40 border border-white/12 shadow-[0_20px_60px_rgba(0,0,0,0.55)] flex items-center justify-center">
                  <div
                    className={`w-full h-full rounded-full overflow-hidden border-4 border-[#1B1A1E] flex items-center justify-center relative ${
                      playing ? 'animate-[spin_18s_linear_infinite]' : ''
                    }`}
                  >
                    {track.target?.coverPic ? (
                      <img
                        src={mediaSrc(track.target.coverPic)}
                        onError={(e) => handleImgError(e, track.target.coverPic || '')}
                        referrerPolicy="no-referrer"
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-[#C3241E] via-[#7E1714] to-[#231010] flex items-center justify-center">
                        <Headphones className="w-16 h-16 text-[#F4D996]/90" />
                      </div>
                    )}
                    <div className="w-9 h-9 rounded-full bg-[#151519] border-2 border-[#D3AF66]/60 absolute" />
                  </div>
                </div>

                <div className="space-y-2 max-w-sm">
                  <h2 className="font-serif-zt text-xl font-bold leading-snug line-clamp-3 text-white">
                    {cleanTrackTitle}
                  </h2>
                  {track.target?.subtitle && (
                    <p className="text-xs text-white/60 line-clamp-2">{track.target.subtitle}</p>
                  )}
                </div>

                {onReopenTarget && track.target && (
                  <button
                    type="button"
                    onClick={() => {
                      dockToSide(lastSideRef.current);
                      onReopenTarget(track.target);
                    }}
                    className="px-4 py-1.5 rounded-full bg-white/10 active:bg-white/20 border border-white/10 text-xs text-[#F2D59B] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    回到正文阅读（后台继续播）
                  </button>
                )}
              </div>
            ) : (
              /* TTS Interactive Scrolling Lyrics / Paragraphs */
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="text-center pb-3 border-b border-white/10 shrink-0">
                  <h2 className="font-serif-zt text-base font-bold line-clamp-2 text-white">{cleanTrackTitle}</h2>
                  <p className="text-[11px] text-white/50 mt-1">点击任意段落可直接跳转朗读</p>
                </div>
                <div className="flex-1 overflow-y-auto py-4 space-y-3 no-scrollbar">
                  {(track.paragraphs || []).map((text, idx) => {
                    const active = idx === paraIdx;
                    return (
                      <button
                        key={idx}
                        ref={active ? activeLyricRef : undefined}
                        type="button"
                        onClick={() => {
                          setParaIdx(idx);
                          ttsRef.current?.play(idx);
                        }}
                        className={`w-full text-left px-3.5 py-2.5 rounded-2xl transition cursor-pointer ${
                          active
                            ? 'bg-white/12 text-white font-serif-zt text-[15.5px] font-bold leading-relaxed shadow-xs border border-[#D3AF66]/35'
                            : 'text-white/48 text-[13.5px] leading-relaxed hover:text-white/75'
                        }`}
                      >
                        {text}
                      </button>
                    );
                  })}
                  {!WebSpeechController.isSupported() && (
                    <p className="text-center text-xs text-amber-300 py-6">当前手机浏览器不支持系统语音合成</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Playback Settings & Controls Deck */}
          <div className="relative z-10 px-6 pt-3 pb-6 pb-safe bg-black/30 backdrop-blur-md border-t border-white/10 space-y-4 shrink-0">
            {/* Scrubber Bar */}
            {track.mode === 'mp3' ? (
              <div className="space-y-1.5">
                <input
                  type="range"
                  min={0}
                  max={duration || 1}
                  value={curTime}
                  onChange={(e) => {
                    const t = Number(e.target.value);
                    setCurTime(t);
                    if (audioRef.current) audioRef.current.currentTime = t;
                  }}
                  className="w-full h-1.5 accent-[#D3AF66] cursor-pointer"
                />
                <div className="flex items-center justify-between text-[11px] text-white/60 font-mono">
                  <span>{fmtTime(curTime)}</span>
                  <span>{fmtTime(duration)}</span>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, totalParas - 1)}
                  value={paraIdx}
                  onChange={(e) => {
                    const nextIdx = Number(e.target.value);
                    setParaIdx(nextIdx);
                    ttsRef.current?.play(nextIdx);
                  }}
                  className="w-full h-1.5 accent-[#D3AF66] cursor-pointer"
                />
                <div className="flex items-center justify-between text-[11px] text-white/60 font-mono">
                  <span>第 {paraIdx + 1} 段</span>
                  <span>共 {totalParas} 段</span>
                </div>
              </div>
            )}

            {/* Main Transport Buttons */}
            <div className="flex items-center justify-between px-2">
              {track.mode === 'mp3' ? (
                <button
                  type="button"
                  onClick={() => seekBy(-15)}
                  className="p-2.5 rounded-full text-white/80 active:bg-white/10 flex flex-col items-center cursor-pointer"
                  aria-label="快退15秒"
                >
                  <RotateCcw className="w-5 h-5" />
                  <span className="text-[9px] mt-0.5 font-mono text-white/55">-15s</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => ttsRef.current?.prev()}
                  className="p-3 rounded-full text-white/85 active:bg-white/10 cursor-pointer"
                  aria-label="上一段"
                >
                  <SkipBack className="w-6 h-6" />
                </button>
              )}

              <button
                type="button"
                onClick={togglePlay}
                className="w-16 h-16 rounded-full bg-white text-[#1A191B] active:scale-95 shadow-[0_10px_30px_rgba(255,255,255,0.22)] flex items-center justify-center transition cursor-pointer"
                aria-label={playing ? '暂停' : '播放'}
              >
                {playing ? <Pause className="w-7 h-7" /> : <Play className="w-7 h-7 ml-1" />}
              </button>

              {track.mode === 'mp3' ? (
                <button
                  type="button"
                  onClick={() => seekBy(15)}
                  className="p-2.5 rounded-full text-white/80 active:bg-white/10 flex flex-col items-center cursor-pointer"
                  aria-label="快进15秒"
                >
                  <RotateCw className="w-5 h-5" />
                  <span className="text-[9px] mt-0.5 font-mono text-white/55">+15s</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => ttsRef.current?.next()}
                  className="p-3 rounded-full text-white/85 active:bg-white/10 cursor-pointer"
                  aria-label="下一段"
                >
                  <SkipForward className="w-6 h-6" />
                </button>
              )}
            </div>

            {/* Playback Speed Pills */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-white/55">
                <span>播放倍速</span>
                <span className="font-mono text-[#F2D59B]">{speed}x</span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {SPEEDS.map((sp, idx) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => setSpeedIdx(idx)}
                    className={`py-1.5 rounded-xl text-xs font-mono transition cursor-pointer ${
                      speedIdx === idx
                        ? 'bg-[#C3241E] text-white font-bold shadow-xs'
                        : 'bg-white/8 text-white/75 active:bg-white/15'
                    }`}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
            </div>

            {/* Sleep Timer Pills + Optional MP3 Download */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-white/55">
                <span>定时关闭</span>
                {track.mode === 'mp3' && track.mp3Url && (
                  <button
                    type="button"
                    disabled={dlBusy}
                    onClick={handleDownloadCurrentMp3}
                    className="inline-flex items-center gap-1 text-[#F2D59B] hover:underline disabled:opacity-60 cursor-pointer"
                  >
                    {dlBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                    <span>{dlProgressText ? `原声 MP3 (${dlProgressText})` : '下载原声 MP3'}</span>
                  </button>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {SLEEP_OPTIONS.map((opt) => (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => selectSleepMode(opt.val)}
                    className={`py-1.5 rounded-xl text-[11px] transition cursor-pointer whitespace-nowrap ${
                      sleepMode === opt.val
                        ? 'bg-[#D3AF66] text-[#1A1815] font-semibold'
                        : 'bg-white/8 text-white/75 active:bg-white/15'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ==================== 3. DESKTOP DRAGGABLE & EDGE-SNAPPING FLOATING BAR ==================== */
        <div
          ref={desktopBarRef}
          data-tour="audio-desktop-bar"
          onPointerDown={onCardPointerDown}
          onPointerMove={onCardPointerMove}
          onPointerUp={onCardPointerUp}
          onPointerCancel={onCardPointerCancel}
          onClickCapture={(e) => {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - expandedAtRef.current < 280) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          style={{
            position: 'fixed',
            left: pos.x,
            top: pos.y,
            width: cardW,
            ...(animStage !== 'idle'
              ? {
                  transform:
                    animStage === 'expanding'
                      ? 'translate3d(0, 0, 0) scale(1)'
                      : `translate3d(${animDelta.dx}px, ${animDelta.dy}px, 0) scale(0.14)`,
                  opacity: animStage === 'expanding' ? 1 : 0,
                  borderRadius: animStage === 'expanding' ? '16px' : '999px',
                  transition:
                    animStage === 'expanding'
                      ? 'transform 310ms cubic-bezier(0.22, 1, 0.36, 1), opacity 230ms ease, border-radius 310ms cubic-bezier(0.22, 1, 0.36, 1)'
                      : animStage === 'minimizing'
                      ? 'transform 250ms cubic-bezier(0.32, 0, 0.67, 0), opacity 200ms ease, border-radius 250ms cubic-bezier(0.32, 0, 0.67, 0)'
                      : 'none',
                  willChange: 'transform, opacity',
                  pointerEvents: animStage === 'minimizing' || animStage === 'expanding-start' ? 'none' : 'auto',
                }
              : {
                  transition: isDraggingCard
                    ? 'none'
                    : 'left 260ms cubic-bezier(0.22, 1, 0.36, 1), top 260ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms ease',
                }),
            touchAction: 'none',
          }}
          className={`no-print z-[59] bg-[#1F1E1B]/96 backdrop-blur-md text-white rounded-2xl shadow-2xl border p-3 sm:p-3.5 select-none cursor-grab active:cursor-grabbing ${
            nearSnapEdge ? 'border-[#D3AF66] ring-2 ring-[#D3AF66]/45' : 'border-white/15'
          }`}
          title="按住空白处可自由拖动，拖至屏幕左/右边缘松手自动吸边"
        >
          {/* Subtle top drag indicator */}
          <div className="flex items-center justify-center -mt-1.5 mb-1 opacity-40 pointer-events-none">
            <GripHorizontal className="w-4 h-3" />
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#C3241E] flex items-center justify-center shrink-0">
              {track.mode === 'mp3' ? <Headphones className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </div>

            <div className="flex-1 min-w-0">
              <div
                data-no-drag="true"
                className="flex items-center gap-1.5 cursor-pointer"
                onClick={() => onReopenTarget && track.target && onReopenTarget(track.target)}
                title="点击回到当前朗读正文"
              >
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/15 text-[#F2D59B] shrink-0">
                  {track.mode === 'mp3' ? '原声精读' : '浏览器朗读'}
                </span>
                <p className="text-xs font-medium truncate">{cleanTrackTitle}</p>
              </div>

              {track.mode === 'mp3' ? (
                <div className="flex items-center gap-2 mt-1.5">
                  <span className="text-[10px] text-white/60 font-mono">{fmtTime(curTime)}</span>
                  <input
                    type="range"
                    min={0}
                    max={duration || 1}
                    value={curTime}
                    onChange={(e) => {
                      const t = Number(e.target.value);
                      setCurTime(t);
                      if (audioRef.current) audioRef.current.currentTime = t;
                    }}
                    className="flex-1 h-1 accent-[#D3AF66] cursor-pointer"
                  />
                  <span className="text-[10px] text-white/60 font-mono">{fmtTime(duration)}</span>
                </div>
              ) : (
                <div className="flex items-center gap-2 mt-1 text-[11px] text-white/65">
                  <span>第 {paraIdx + 1} / {totalParas} 段</span>
                  {!WebSpeechController.isSupported() && <span className="text-amber-300">（当前浏览器不支持语音合成）</span>}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {track.mode === 'tts' && (
                <button onClick={() => ttsRef.current?.prev()} className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" title="上一段">
                  <SkipBack className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={togglePlay}
                className="w-8 h-8 rounded-full bg-white text-[#1F1E1B] flex items-center justify-center hover:bg-[#F2D59B] cursor-pointer transition"
                title={playing ? '暂停' : '播放'}
              >
                {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              {track.mode === 'tts' && (
                <button onClick={() => ttsRef.current?.next()} className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer" title="下一段">
                  <SkipForward className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
                className="px-1.5 py-1 rounded text-[11px] font-mono bg-white/10 hover:bg-white/20 cursor-pointer"
                title="切换倍速"
              >
                {speed}x
              </button>
              {track.mode === 'mp3' && track.mp3Url && (
                <button
                  type="button"
                  disabled={dlBusy}
                  onClick={handleDownloadCurrentMp3}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-white/80 hover:text-[#F2D59B] disabled:opacity-60 cursor-pointer inline-flex items-center gap-1"
                  title={dlProgressText ? `正在下载 MP3 (${dlProgressText})` : '客户端本地下载官方原声 MP3'}
                  aria-label="下载原声 MP3"
                >
                  {dlBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2D59B]" /> : <Download className="w-3.5 h-3.5" />}
                  {dlProgressText && <span className="text-[10px] font-mono text-[#F2D59B]">{dlProgressText}</span>}
                </button>
              )}
              <button
                data-tour="audio-desktop-minimize-btn"
                onClick={() => dockToSide(pos.x + cardW / 2 < viewport.w / 2 ? 'left' : 'right', pos.y)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-white/70 hover:text-[#F2D59B] cursor-pointer"
                title="靠边收起为悬浮球（拖至左右边缘也可自动吸边）"
                aria-label="靠边收起听书"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleClose}
                className="p-1.5 rounded-lg hover:bg-white/10 text-white/60 hover:text-white cursor-pointer"
                title="关闭听书"
                aria-label="关闭听书"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {nearSnapEdge && (
            <p className="mt-1.5 text-center text-[10px] text-[#F2D59B]">松手即可自动吸边收起为听书悬浮球</p>
          )}
        </div>
      )}
    </>
  );
};
