import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Check,
  Sparkles,
  ChevronRight,
  ChevronLeft,
  Flame,
  BookOpen,
  Loader2,
  CalendarDays,
  X,
  RotateCcw,
} from 'lucide-react';
import type { ExposureMap, ReaderTarget } from '../types';
import { api } from '../lib/api';
import { asText } from '../lib/safeText';
import {
  filterAndRankByGrade,
  GRADE_META,
  normalizeGrade,
  parseChinaDateParts,
  toChinaDateString,
} from '../lib/gradeFilter';
import { handleImgError, mediaThumbSrc } from '../lib/mediaUrl';
import { formatQuoteMultiline, parseZhitiaoTitle } from '../lib/quoteFormat';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';

interface Props {
  exposure: ExposureMap;
  grade: string;
  activeTarget: ReaderTarget | null;
  isInBasket: (kind: ReaderTarget['kind'], id: string) => boolean;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => void;
  onBatchAddBasket?: (items: Array<{ kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }>, label?: string) => void;
  onOpenTarget: (t: ReaderTarget) => void;
  onJumpSearch: (word?: string) => void;
  onJumpMonthly: (monthlyId: string) => void;
  initialSubTab?: 'daily' | 'fanwen';
  onFeedHealthChange?: (health: { loadedLiveInfo: boolean; unconfiguredOrFailed: boolean }) => void;
  metered?: boolean;
  unlockedKeys?: Set<string>;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
const MONTHS_ZH = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

function fmtCount(n?: number | string) {
  const num = Number(n || 0);
  if (!num) return '';
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
  return String(num);
}

function shiftYearMonth(ym: string, delta: number, maxYm: string): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1 + delta, 1));
  const next = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
  if (next > maxYm) return maxYm;
  if (next < '2018-01') return '2018-01';
  return next;
}

function buildMonthGrid(ym: string): Array<string | null> {
  const [y, m] = ym.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return cells;
}

export const HomePage: React.FC<Props> = ({
  exposure,
  grade,
  activeTarget,
  isInBasket,
  onToggleBasket,
  onBatchAddBasket,
  onOpenTarget,
  onJumpSearch,
  onJumpMonthly,
  initialSubTab = 'daily',
  onFeedHealthChange,
  metered = false,
  unlockedKeys,
}) => {
  const [subTab, setSubTab] = useState<'daily' | 'fanwen'>(
    initialSubTab === 'fanwen' && exposure.fanwen ? 'fanwen' : exposure.home_daily ? 'daily' : 'fanwen'
  );
  const normGrade = normalizeGrade(grade);
  const [todayStr, setTodayStr] = useState(() => toChinaDateString(Date.now()));
  const todayYm = todayStr.slice(0, 7);

  // Zero-RTT hydration from SSR-inlined window.__ZT_HOME_INIT__ when available and not cross-day stale
  const ssrHome = typeof window !== 'undefined' ? (window as any).__ZT_HOME_INIT__ : null;
  const validSsrHome = useMemo(() => {
    if (!ssrHome?.daily) return null;
    const list = Array.isArray(ssrHome.daily.scheduleList) ? ssrHome.daily.scheduleList : [];
    const latestDs = list.reduce((mx: string, d: any) => {
      const ds = toChinaDateString(d?.scheduleDate);
      return ds > mx ? ds : mx;
    }, '');
    if (latestDs && latestDs < todayStr) return null;
    return ssrHome;
  }, [ssrHome, todayStr]);

  // Daily state + seamless infinite continuation stream
  const [dailyData, setDailyData] = useState<any>(() => validSsrHome?.daily || null);
  const [dayIdx, setDayIdx] = useState(0);
  const [dailyHot, setDailyHot] = useState<any[]>(() => validSsrHome?.hot?.list || []);
  const [dailyExtracts, setDailyExtracts] = useState<any[]>(() => (Array.isArray(validSsrHome?.extracts) ? validSsrHome.extracts : []));
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyErr, setDailyErr] = useState('');
  const [todayPendingTip, setTodayPendingTip] = useState('');
  const lastCrossDayFetchTsRef = useRef(0);
  const [streamItems, setStreamItems] = useState<any[]>([]);
  const [streamPage, setStreamPage] = useState(1);
  const [streamHasMore, setStreamHasMore] = useState(true);
  const [streamLoading, setStreamLoading] = useState(false);

  // Past-Date Calendar Picker state
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(todayYm);
  const [guideDays, setGuideDays] = useState<Record<string, number>>({});
  const [guideLoading, setGuideLoading] = useState(false);
  const [customDate, setCustomDate] = useState<string | null>(null);
  const [customDayData, setCustomDayData] = useState<any>(null);
  const [customDayLoading, setCustomDayLoading] = useState(false);
  const [customDayErr, setCustomDayErr] = useState('');

  // Fanwen state
  const [fwTab, setFwTab] = useState<'all' | 'topic' | 'theme' | 'year' | 'monthly'>('all');
  const [fwFilter, setFwFilter] = useState<'2' | '1' | '3'>('2');
  const [fwPage, setFwPage] = useState(1);
  const [fwList, setFwList] = useState<any[]>([]);
  const [fwHasMore, setFwHasMore] = useState(true);
  const [fwLoading, setFwLoading] = useState(false);
  const [fwKeyword, setFwKeyword] = useState('');
  const [monthlyBooks, setMonthlyBooks] = useState<any[]>([]);

  // Keep todayStr fresh across midnight or overnight open tabs
  useEffect(() => {
    const syncToday = () => {
      const nowDs = toChinaDateString(Date.now());
      setTodayStr((prev) => (prev === nowDs ? prev : nowDs));
    };
    const timer = window.setInterval(syncToday, 30_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') syncToday();
    };
    window.addEventListener('focus', syncToday);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncToday);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    if (!calendarOpen && calMonth < todayYm) {
      setCalMonth(todayYm);
    }
  }, [todayYm, calendarOpen, calMonth]);

  const latestLoadedDayStr = useMemo(() => {
    const list = dailyData?.scheduleList;
    if (!Array.isArray(list) || !list.length) return '';
    return list.reduce((mx: string, d: any) => {
      const ds = toChinaDateString(d?.scheduleDate);
      return ds > mx ? ds : mx;
    }, '');
  }, [dailyData]);

  useEffect(() => {
    if (subTab !== 'daily' || !exposure.home_daily) return;
    const isCrossDayStale = Boolean(
      dailyData && !dailyData._localFallback && latestLoadedDayStr && latestLoadedDayStr < todayStr
    );
    if (dailyData && !isCrossDayStale) return;
    if (isCrossDayStale && Date.now() - lastCrossDayFetchTsRef.current < 45_000) return;
    if (isCrossDayStale) lastCrossDayFetchTsRef.current = Date.now();
    let alive = true;
    setDailyLoading(true);
    setDailyErr('');
    api
      .homeInit(Boolean(dailyData))
      .then((res) => {
        if (!alive) return;
        if (res?.daily) {
          setDailyData(res.daily);
          const hasToday = (res.daily.scheduleList || []).some(
            (d: any) => toChinaDateString(d?.scheduleDate) === todayStr
          );
          if (hasToday) setTodayPendingTip('');
          if (isCrossDayStale && !customDate) setDayIdx(0);
        } else if (!dailyData) {
          setDailyErr('日推数据暂未缓存，可前往搜索或文库阅读本地归档');
        }
        if (res?.hot?.list) setDailyHot(res.hot.list);
        if (Array.isArray(res?.extracts)) setDailyExtracts(res.extracts);
      })
      .catch(() => {
        if (!alive) return;
        if (!dailyData) setDailyErr('日推数据暂未缓存，可前往搜索或文库阅读本地归档');
      })
      .finally(() => {
        if (alive) setDailyLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [subTab, exposure.home_daily, dailyData, latestLoadedDayStr, todayStr, customDate]);

  // Report whether real live upstream data loaded (gates onboarding tour vs account-setup prompt)
  useEffect(() => {
    if (!exposure.home_daily) return;
    if (dailyData && !dailyData._localFallback) {
      onFeedHealthChange?.({ loadedLiveInfo: true, unconfiguredOrFailed: false });
    } else if (dailyData?._localFallback || dailyErr) {
      onFeedHealthChange?.({ loadedLiveInfo: false, unconfiguredOrFailed: true });
    }
  }, [dailyData, dailyErr, exposure.home_daily, onFeedHealthChange]);

  const loadMoreDailyStream = useCallback(async () => {
    if (streamLoading || !streamHasMore) return;
    setStreamLoading(true);
    try {
      const next = streamPage + 1;
      const res = await api.dailyStream(next, 12);
      const raw = Array.isArray(res?.list) ? res.list : [];
      const rankedBatch = filterAndRankByGrade(raw, normGrade, (h: any) => {
        const a = h?.article || h;
        return `${a?.title || ''} ${a?.subtitle || ''} ${a?.cardTitle || ''}`;
      });
      if (rankedBatch.length > 0) {
        setStreamItems((prev) => [...prev, ...rankedBatch]);
      }
      setStreamPage(next);
      setStreamHasMore(Boolean(res?.hasMore) && next < 24);
    } catch {
      setStreamHasMore(false);
    } finally {
      setStreamLoading(false);
    }
  }, [streamLoading, streamHasMore, streamPage, normGrade]);

  const dailySentinelRef = useInfiniteScroll({
    enabled: subTab === 'daily' && !customDate && Boolean(dailyData) && streamHasMore,
    loading: dailyLoading || streamLoading,
    onLoadMore: loadMoreDailyStream,
    rootMargin: '520px',
  });

  useEffect(() => {
    if (!calendarOpen) return;
    let alive = true;
    setGuideLoading(true);
    api
      .learningGuide(calMonth)
      .then((res) => {
        if (!alive) return;
        const map: Record<string, number> = {};
        for (const row of res?.dateList || []) {
          const ds = toChinaDateString(row?.date);
          if (ds) map[ds] = (row?.articleList || []).length;
        }
        setGuideDays(map);
      })
      .catch(() => {
        if (alive) setGuideDays({});
      })
      .finally(() => {
        if (alive) setGuideLoading(false);
      });
    return () => { alive = false; };
  }, [calendarOpen, calMonth]);

  useEffect(() => {
    if (subTab !== 'fanwen' || !exposure.fanwen) return;
    if (fwTab === 'monthly') {
      setFwLoading(true);
      const monGrade = normGrade === '3' ? '1' : normGrade;
      api
        .monthlyList(monGrade)
        .then((r) => setMonthlyBooks(r?.list || []))
        .catch(() => setMonthlyBooks([]))
        .finally(() => setFwLoading(false));
      return;
    }
    setFwLoading(true);
    api
      .fanwen(fwFilter, 1, '-1', normGrade)
      .then((r) => {
        setFwList(r?.pageData?.list || []);
        setFwHasMore(Boolean(r?.pageData?.hasMore));
        setFwPage(1);
      })
      .catch(() => setFwList([]))
      .finally(() => setFwLoading(false));
  }, [subTab, fwFilter, fwTab, normGrade, exposure.fanwen]);

  const loadMoreFanwen = useCallback(async () => {
    if (fwLoading || !fwHasMore) return;
    setFwLoading(true);
    try {
      const next = fwPage + 1;
      const r = await api.fanwen(fwFilter, next, '-1', normGrade);
      setFwList((prev) => [...prev, ...(r?.pageData?.list || [])]);
      setFwHasMore(Boolean(r?.pageData?.hasMore));
      setFwPage(next);
    } catch {
      setFwHasMore(false);
    } finally {
      setFwLoading(false);
    }
  }, [fwLoading, fwHasMore, fwPage, fwFilter, normGrade]);

  const fwSentinelRef = useInfiniteScroll({
    enabled: subTab === 'fanwen' && fwTab !== 'monthly' && fwHasMore && fwList.length > 0,
    loading: fwLoading,
    onLoadMore: loadMoreFanwen,
    rootMargin: '480px',
  });

  const scheduleList: any[] = dailyData?.scheduleList || [];
  const activeDay = customDate ? customDayData : scheduleList[dayIdx] || scheduleList[0];

  const selectCalendarDate = async (dateStr: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || dateStr > todayStr) return;
    setCalendarOpen(false);
    setTodayPendingTip('');
    const matchIdx = scheduleList.findIndex((d) => toChinaDateString(d?.scheduleDate) === dateStr);
    if (matchIdx >= 0) {
      setCustomDate(null);
      setCustomDayData(null);
      setCustomDayErr('');
      setDayIdx(matchIdx);
      return;
    }
    if (dateStr === todayStr) {
      setCustomDate(null);
      setCustomDayData(null);
      setCustomDayErr('');
      setDailyLoading(true);
      try {
        lastCrossDayFetchTsRef.current = Date.now();
        const fresh = await api.homeInit(true);
        if (fresh?.daily) setDailyData(fresh.daily);
        if (fresh?.hot?.list) setDailyHot(fresh.hot.list);
        if (Array.isArray(fresh?.extracts)) setDailyExtracts(fresh.extracts);
        const freshList: any[] = fresh?.daily?.scheduleList || [];
        const freshIdx = freshList.findIndex((d) => toChinaDateString(d?.scheduleDate) === dateStr);
        if (freshIdx >= 0) {
          setDayIdx(freshIdx);
          return;
        }
        const byDate = await api.dailyByDate(dateStr).catch(() => null);
        if (byDate && (byDate.themeArticle || (Array.isArray(byDate.hotArticleList) && byDate.hotArticleList.length > 0))) {
          setCustomDate(dateStr);
          setCustomDayData(byDate);
          return;
        }
        setDayIdx(0);
        setTodayPendingTip(`今日（${dateStr}）官方新一期暂未发布，当前展示最新一期`);
      } catch {
        setDayIdx(0);
        setTodayPendingTip(`今日（${dateStr}）最新一期拉取失败，请稍后重试`);
      } finally {
        setDailyLoading(false);
      }
      return;
    }
    setCustomDate(dateStr);
    setCustomDayLoading(true);
    setCustomDayErr('');
    setCustomDayData(null);
    try {
      const res = await api.dailyByDate(dateStr);
      setCustomDayData(res);
    } catch (e: any) {
      setCustomDayErr(e?.message || '该日期暂无日新记录或暂不可用');
    } finally {
      setCustomDayLoading(false);
    }
  };

  const continuousStream = useMemo(() => {
    const seen = new Set<string>();
    const mark = (a: any) => {
      if (a?.id) seen.add(String(a.id));
    };
    mark(activeDay?.themeArticle);
    (activeDay?.hotArticleList || []).forEach(mark);
    mark(activeDay?.sentenceArticle);

    const merged: any[] = [];
    const pushItem = (raw: any, streamDate?: string) => {
      const a = raw?.article || raw;
      if (!a?.id) return;
      const key = String(a.id);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(streamDate && !a._streamDate ? { ...a, _streamDate: streamDate } : a);
    };

    // 1. First page hot recommendations ranked by active grade
    const rankedHot = filterAndRankByGrade(dailyHot, normGrade, (h: any) => {
      const a = h?.article || h;
      return `${a?.title || ''} ${a?.subtitle || ''} ${a?.cardTitle || ''}`;
    });
    rankedHot.forEach((h) => pushItem(h));

    // 2. Seamlessly stitch remaining days from the 6-day daily schedule right underneath
    if (!customDate && scheduleList.length > 1) {
      scheduleList.forEach((day, idx) => {
        if (idx === dayIdx) return;
        const ds = toChinaDateString(day?.scheduleDate);
        if (day?.themeArticle) pushItem(day.themeArticle, ds);
        (day?.hotArticleList || []).forEach((a: any) => pushItem(a, ds));
      });
    }

    // 3. Infinite-scroll historical stream items (daily/stream page 2..N)
    streamItems.forEach((item) => pushItem(item));
    return merged;
  }, [activeDay, dailyHot, scheduleList, dayIdx, customDate, streamItems, normGrade]);

  const calCells = useMemo(() => buildMonthGrid(calMonth), [calMonth]);

  // Filtered fanwen list for sub-tabs
  const visibleFwItems = useMemo(() => {
    if (fwTab === 'topic') return fwList.filter((x) => x.topic);
    if (fwTab === 'theme' || fwTab === 'year') return fwList.filter((x) => x.article);
    return fwList;
  }, [fwList, fwTab]);

  // Group monthly books by year
  const monthlyByYear = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const m of monthlyBooks) {
      const yr = String(m.year || '精选');
      if (!map.has(yr)) map.set(yr, []);
      map.get(yr)!.push(m);
    }
    return [...map.entries()];
  }, [monthlyBooks]);

  let firstTourCardMarked = false;

  const renderArticleDailyCard = (art: any, featured = false) => {
    if (!art?.id) return null;
    const isFirstTourCard = !firstTourCardMarked;
    if (isFirstTourCard) firstTourCardMarked = true;
    const active = activeTarget?.kind === 'article' && activeTarget.id === String(art.id);
    const inBasket = isInBasket('article', String(art.id));
    const parsedDisplay = parseZhitiaoTitle(asText(art.dailyTitle || art.title), { coverPic: art.coverPic });
    const cleanInlineTitle = parseZhitiaoTitle(asText(art.title), { coverPic: art.coverPic }).inlineText || parsedDisplay.inlineText;
    const isQuoteCard = Boolean(art._freeQuote || (!art.coverPic && parsedDisplay.isQuote));
    const isUnlocked = Boolean(metered && !isQuoteCard && (art._unlocked || unlockedKeys?.has(`article:${art.id}`)));
    return (
      <div
        key={art.id}
        data-tour={isFirstTourCard ? 'first-feed-card' : undefined}
        onMouseEnter={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
        onTouchStart={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
        onClick={() => onOpenTarget({ kind: 'article', id: String(art.id), title: cleanInlineTitle, subtitle: art.subtitle, coverPic: art.coverPic, isQuote: isQuoteCard })}
        className={`bg-white rounded-2xl p-4 border transition cursor-pointer group ${
          active ? 'border-[#C3241E] ring-1 ring-[#C3241E]/20 shadow-sm' : 'border-[#EBE8E0] hover:border-[#D5CFC0] hover:shadow-sm'
        }`}
      >
        <div className="flex gap-3.5 items-stretch">
          <div className="flex-1 min-w-0 flex flex-col">
            {asText(art.cardTitle) ? (
              <div className="mb-2 flex items-center gap-1.5 flex-wrap">
                <span
                  className={`zt-ribbon whitespace-nowrap px-3 py-0.5 text-[11px] font-medium ${
                    featured ? 'bg-[#B52324] text-white' : 'bg-[#F3F1EC] text-[#6E6A61]'
                  }`}
                >
                  {asText(art.cardTitle)}
                </span>
                {isUnlocked && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap">
                    已解锁
                  </span>
                )}
              </div>
            ) : isQuoteCard ? (
              <div className="mb-2">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FAF5E8] text-[#9A6E1C] text-[10px] font-medium">
                  <Sparkles className="w-3 h-3 text-[#D3AF66]" /> 名言金句
                </span>
              </div>
            ) : isUnlocked ? (
              <div className="mb-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium">
                  已解锁
                </span>
              </div>
            ) : null}
            {isQuoteCard ? (
              <h3 className="font-serif-zt font-bold text-[17px] leading-relaxed text-[#1F1E1B] whitespace-pre-line group-hover:text-[#C3241E] transition">
                {parsedDisplay.multilineText}
              </h3>
            ) : (
              <h3 className="font-serif-zt font-bold text-[17px] leading-snug text-[#1F1E1B] line-clamp-3 group-hover:text-[#C3241E] transition">
                {parsedDisplay.inlineText}
              </h3>
            )}
            {asText(art.briefIntroduction || art.subtitle) && (
              <div className="mt-2.5 p-2.5 rounded-xl bg-[#F8F7F4]">
                <p className="text-xs text-[#6E6B64] leading-relaxed line-clamp-3">
                  {asText(art.briefIntroduction || art.subtitle)}
                </p>
              </div>
            )}
            <div className="mt-auto pt-3 flex items-center justify-between gap-2 text-[11px] text-[#9A968C]">
              <span className="truncate min-w-0">
                {art._streamDate ? `${art._streamDate} · ` : ''}
                {isQuoteCard && asText(art.author) && asText(art.author) !== '纸条君'
                  ? `—— ${asText(art.author)}${art.concernCount ? ` · ${fmtCount(art.concernCount)}人收藏` : ''}`
                  : art.concernCount
                  ? `${fmtCount(art.concernCount)}人收藏`
                  : asText(art.author, '纸条精选')}
              </span>
              <button
                data-tour={isFirstTourCard ? 'first-card-basket-btn' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleBasket({ kind: 'article', id: String(art.id), title: cleanInlineTitle, subtitle: art.subtitle, coverPic: art.coverPic, isQuote: isQuoteCard });
                }}
                className={`shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] flex items-center gap-1 cursor-pointer transition ${
                  inBasket ? 'bg-[#1F1E1B] text-white' : 'bg-[#F2F0EA] text-[#55524B] hover:bg-[#FCEAEA] hover:text-[#C3241E]'
                }`}
              >
                {inBasket ? <Check className="w-3 h-3 text-[#D3AF66]" /> : <Plus className="w-3 h-3" />}
                {inBasket ? '已加入' : '下载篮'}
              </button>
            </div>
          </div>

          {art.coverPic && (
            <div className="w-[122px] sm:w-[144px] shrink-0 rounded-xl overflow-hidden bg-[#F2F0EA] self-center aspect-[4/5]">
              <img
                src={mediaThumbSrc(art.coverPic, 360)}
                onError={(e) => handleImgError(e, art.coverPic)}
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                alt=""
                className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
              />
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="pb-20 md:pb-8">
      {/* Top Sticky Tab Header */}
      <div className="sticky top-0 z-20 bg-[#F7F6F2]/95 backdrop-blur-sm border-b border-[#EBE8E0] px-4 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-5">
          {exposure.home_daily && (
            <button
              onClick={() => setSubTab('daily')}
              className={`relative pb-1 font-serif-zt text-lg cursor-pointer transition ${
                subTab === 'daily' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'
              }`}
            >
              日新
              {subTab === 'daily' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-[#C3241E]" />}
            </button>
          )}
          {exposure.fanwen && (
            <button
              onClick={() => setSubTab('fanwen')}
              className={`relative pb-1 font-serif-zt text-lg cursor-pointer transition ${
                subTab === 'fanwen' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'
              }`}
            >
              范文
              {subTab === 'fanwen' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-[#C3241E]" />}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {exposure.search && (
            <button
              onClick={() => onJumpSearch()}
              className="p-2 rounded-full hover:bg-black/5 text-[#4A4842] cursor-pointer"
              title="搜索"
            >
              <Search className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>

      {/* ==================== 日新 FEED ==================== */}
      {subTab === 'daily' && (
        <div className="px-4 pt-3 space-y-4">
          {/* Interactive Calendar Strip (Clickable 日历 & Month -> Any Historical Date) */}
          {(scheduleList.length > 0 || customDate) && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              <button
                onClick={() => {
                  const baseDate = customDate || toChinaDateString(scheduleList[dayIdx]?.scheduleDate || Date.now());
                  if (baseDate) setCalMonth(baseDate.slice(0, 7));
                  setCalendarOpen((v) => !v);
                }}
                className={`shrink-0 whitespace-nowrap px-2.5 py-2 rounded-xl border text-[11px] font-medium flex flex-col items-center justify-center gap-0.5 cursor-pointer transition ${
                  calendarOpen || customDate
                    ? 'bg-[#FCEAEA] border-[#C3241E] text-[#C3241E]'
                    : 'bg-white border-[#EBE8E0] text-[#5E5B54] hover:border-[#C3241E]/50'
                }`}
                title="点击打开日历，选择任意历史日期"
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>日历</span>
              </button>
              {scheduleList.map((day, idx) => {
                const ds = toChinaDateString(day.scheduleDate || Date.now());
                const parts = parseChinaDateParts(ds || todayStr);
                const isSelected = !customDate && idx === dayIdx;
                return (
                  <button
                    key={ds || idx}
                    onClick={() => {
                      setCustomDate(null);
                      setCustomDayData(null);
                      setCustomDayErr('');
                      setDayIdx(idx);
                    }}
                    className={`shrink-0 w-12 py-1.5 rounded-xl flex flex-col items-center relative cursor-pointer transition ${
                      isSelected ? 'bg-white shadow-xs border border-[#EBE8E0] text-[#1F1E1B]' : 'text-[#8C887E] hover:bg-white/60'
                    }`}
                  >
                    <span className="text-[10px] whitespace-nowrap">{WEEKDAYS[parts.weekday]}</span>
                    <span className={`text-base font-serif-zt ${isSelected ? 'font-bold' : 'font-medium'}`}>{parts.day}</span>
                    {isSelected && <span className="w-3 h-0.5 rounded-full bg-[#C3241E] mt-0.5" />}
                  </button>
                );
              })}
              {scheduleList[0] && (
                <button
                  onClick={() => {
                    const baseDate = customDate || toChinaDateString(scheduleList[0].scheduleDate || Date.now());
                    if (baseDate) setCalMonth(baseDate.slice(0, 7));
                    setCalendarOpen((v) => !v);
                  }}
                  className="shrink-0 whitespace-nowrap px-2 py-1.5 rounded-xl text-[11px] text-[#76736B] hover:text-[#C3241E] hover:bg-white/80 font-serif-zt cursor-pointer transition"
                  title="切换月份查看更早日期"
                >
                  {MONTHS_ZH[(parseChinaDateParts(customDate || toChinaDateString(scheduleList[0].scheduleDate || Date.now()) || todayStr).month || 1) - 1]} ▾
                </button>
              )}
            </div>
          )}

          {/* Historical Calendar Month Picker Modal / Panel */}
          {calendarOpen && (
            <div className="bg-white rounded-2xl p-4 border border-[#E5DFD3] shadow-lg space-y-3 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setCalMonth((m) => shiftYearMonth(m, -1, todayYm))}
                    className="p-1.5 rounded-lg bg-[#F7F6F2] hover:bg-[#EFECE4] cursor-pointer"
                    aria-label="上个月"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-serif-zt font-bold text-sm px-2 whitespace-nowrap">
                    {calMonth.replace('-', '年')}月
                  </span>
                  <button
                    onClick={() => setCalMonth((m) => shiftYearMonth(m, 1, todayYm))}
                    disabled={calMonth >= todayYm}
                    className="p-1.5 rounded-lg bg-[#F7F6F2] hover:bg-[#EFECE4] disabled:opacity-35 cursor-pointer"
                    aria-label="下个月"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    type="date"
                    max={todayStr}
                    min="2018-01-01"
                    value={customDate || toChinaDateString(scheduleList[dayIdx]?.scheduleDate || Date.now()) || todayStr}
                    onChange={(e) => {
                      if (e.target.value) selectCalendarDate(e.target.value);
                    }}
                    className="min-w-0 max-w-[138px] text-xs px-2 py-1 rounded-lg bg-[#F7F6F2] border border-[#E5E1D6] focus:outline-none focus:border-[#C3241E]"
                    title="直接输入任意历史日期"
                  />
                  <button
                    onClick={() => setCalendarOpen(false)}
                    className="p-1.5 rounded-lg hover:bg-black/5 text-[#76736B] cursor-pointer"
                    aria-label="关闭日历"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-[#9A968C]">
                {WEEKDAYS_SHORT.map((w) => (
                  <div key={w} className="py-1 font-medium">{w}</div>
                ))}
                {calCells.map((ds, idx) => {
                  if (!ds) return <div key={`empty-${idx}`} />;
                  const isFuture = ds > todayStr;
                  const isActive = ds === (customDate || toChinaDateString(scheduleList[dayIdx]?.scheduleDate || 0));
                  const hasDot = Boolean(guideDays[ds]) || scheduleList.some((s) => toChinaDateString(s?.scheduleDate) === ds);
                  const dayNum = Number(ds.slice(8, 10));
                  return (
                    <button
                      key={ds}
                      disabled={isFuture}
                      onClick={() => selectCalendarDate(ds)}
                      className={`py-1.5 rounded-xl text-xs font-medium flex flex-col items-center justify-center relative transition ${
                        isFuture
                          ? 'text-[#D3CFC6] cursor-not-allowed'
                          : isActive
                          ? 'bg-[#C3241E] text-white cursor-pointer shadow-xs'
                          : 'text-[#1F1E1B] hover:bg-[#FCEAEA] hover:text-[#C3241E] cursor-pointer'
                      }`}
                    >
                      <span>{dayNum}</span>
                      {hasDot && (
                        <span className={`w-1 h-1 rounded-full mt-0.5 ${isActive ? 'bg-white' : 'bg-[#C3241E]'}`} />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-[11px] text-[#8C887E] pt-1 border-t border-[#F2F0EA]">
                <span>{guideLoading ? '正在标记本月精选日期...' : '点击任意过去日期即可查阅往期日新文章'}</span>
                {customDate && (
                  <button
                    onClick={() => {
                      setCustomDate(null);
                      setCustomDayData(null);
                      setCalendarOpen(false);
                    }}
                    className="text-[#C3241E] font-medium hover:underline cursor-pointer whitespace-nowrap shrink-0"
                  >
                    回到最新
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Active Date Banner */}
          {customDate && (
            <div className="bg-[#FCEAEA]/70 border border-[#F3D1D0] rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-[#8D1B17] font-medium min-w-0">
                <CalendarDays className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap">
                  {customDate === todayStr ? '今日日新' : '历史日新'} · {customDate}
                </span>
                {customDayData?.totalCount != null && (
                  <span className="text-[11px] opacity-75 whitespace-nowrap">（共 {customDayData.totalCount} 篇）</span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {customDayData && (customDayData.themeArticle || (customDayData.hotArticleList || []).length > 0) && (
                  <button
                    onClick={() => {
                      const all = [customDayData.themeArticle, ...(customDayData.hotArticleList || [])].filter((a) => a && a.id);
                      const batchItems = all
                        .filter((a) => !isInBasket('article', String(a.id)))
                        .map((a) => {
                          const p = parseZhitiaoTitle(a.title, { coverPic: a.coverPic });
                          return {
                            kind: 'article' as const,
                            id: String(a.id),
                            title: p.inlineText || a.title,
                            subtitle: a.subtitle,
                            coverPic: a.coverPic,
                            isQuote: Boolean(a._freeQuote || (!a.coverPic && p.isQuote)),
                          };
                        });
                      if (!batchItems.length) return;
                      if (onBatchAddBasket) {
                        onBatchAddBasket(batchItems, `历史日新 · ${customDate}`);
                      } else {
                        for (const it of batchItems) onToggleBasket(it);
                      }
                    }}
                    className="px-2.5 py-1 rounded-full bg-white text-[#C3241E] border border-[#EFC6C4] text-[11px] font-medium hover:bg-[#C3241E] hover:text-white cursor-pointer transition whitespace-nowrap"
                  >
                    整日加下载篮
                  </button>
                )}
                <button
                  onClick={() => {
                    setCustomDate(null);
                    setCustomDayData(null);
                    setCustomDayErr('');
                  }}
                  className="px-2.5 py-1 rounded-full bg-[#1F1E1B] text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" /> 返回最新
                </button>
              </div>
            </div>
          )}

          {!customDate && todayPendingTip && (
            <div className="bg-[#FDF8EC] border border-[#EFE1BE] rounded-2xl px-3.5 py-2 flex items-center justify-between gap-2 text-xs text-[#7B5D1C]">
              <span>{todayPendingTip}</span>
              <button
                type="button"
                onClick={() => setTodayPendingTip('')}
                className="p-1 rounded-lg hover:bg-black/5 text-[#7B5D1C] cursor-pointer shrink-0"
                aria-label="关闭提示"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {dailyLoading || customDayLoading ? (
            <div className="py-16 flex justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" />
            </div>
          ) : customDate && customDayErr ? (
            <div className="bg-white rounded-2xl p-6 text-center text-sm text-[#76736B] border border-[#EBE8E0]">{customDayErr}</div>
          ) : dailyErr && !customDate ? (
            <div className="bg-white rounded-2xl p-6 text-center text-sm text-[#76736B] border border-[#EBE8E0]">{dailyErr}</div>
          ) : (
            <>
              <div className="space-y-3.5">
                {customDate && !activeDay?.themeArticle && !(activeDay?.hotArticleList || []).length && (
                  <div className="bg-white rounded-2xl p-8 text-center text-xs text-[#8C887E] border border-[#EBE8E0]">
                    {customDate} 暂无日新文章收录，请尝试点击日历中带红点标记的日期。
                  </div>
                )}
                {activeDay?.themeArticle && renderArticleDailyCard(activeDay.themeArticle, true)}
                {(activeDay?.hotArticleList || []).map((a: any) => renderArticleDailyCard(a, false))}

                {/* Daily Quote Card */}
                {activeDay?.sentenceArticle && (() => {
                  const sq = parseZhitiaoTitle(activeDay.sentenceArticle.title, { forceQuote: true });
                  return (
                    <div
                      onClick={() =>
                        onOpenTarget({
                          kind: 'article',
                          id: String(activeDay.sentenceArticle.id),
                          title: sq.inlineText,
                          isQuote: true,
                        })
                      }
                      className="bg-white rounded-2xl p-5 border border-[#EBE8E0] hover:border-[#D5CFC0] cursor-pointer transition"
                    >
                      <p className="text-xs text-[#8C887E] mb-3 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-[#D3AF66]" /> 每日一句
                      </p>
                      <p className="font-serif-zt text-lg sm:text-xl font-bold leading-relaxed text-[#1F1E1B] whitespace-pre-line">
                        {sq.multilineText}
                      </p>
                      <div className="mt-4 flex items-center justify-between text-xs text-[#8C887E]">
                        <span>{activeDay.sentenceArticle.concernCount ? `${fmtCount(activeDay.sentenceArticle.concernCount)}人收藏` : ''}</span>
                        <span className="font-serif-zt">—— {activeDay.sentenceArticle.author || '佚名'}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* 每日摘抄 */}
              {dailyExtracts.length > 0 && (
                <section className="pt-2">
                  <div className="flex items-center justify-between mb-2.5">
                    <h2 className="font-serif-zt font-bold text-base flex items-center gap-1.5">
                      <BookOpen className="w-4 h-4 text-[#C3241E]" /> 每日摘抄金句
                    </h2>
                    <span className="text-xs text-[#8C887E]">共 {dailyExtracts.length} 条</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {dailyExtracts.slice(0, 6).map((ex: any, idx: number) => {
                      const inner = ex && typeof ex.content === 'object' && ex.content !== null ? ex.content : ex;
                      const quoteText = formatQuoteMultiline(asText(inner?.content || inner?.title));
                      const credit = parseZhitiaoTitle(asText(inner?.author || inner?.source || inner?.title, '纸条摘抄')).inlineText;
                      const targetId = inner?.targetId || ex?.articleId;
                      const isExtractQuote = Number(inner?.targetType) === 3 && !inner?.coverPic;
                      const isUnlockedExtract = !isExtractQuote && Boolean(targetId && unlockedKeys?.has(`article:${targetId}`));
                      if (!quoteText) return null;
                      return (
                        <div
                          key={asText(inner?.id) || idx}
                          onClick={() =>
                            targetId &&
                            onOpenTarget({
                              kind: 'article',
                              id: String(targetId),
                              title:
                                parseZhitiaoTitle(asText(inner?.title), { coverPic: inner?.coverPic, forceQuote: isExtractQuote }).inlineText ||
                                parseZhitiaoTitle(quoteText, { forceQuote: true }).inlineText.slice(0, 36),
                              coverPic: inner?.coverPic || undefined,
                              isQuote: isExtractQuote,
                            })
                          }
                          className="bg-white rounded-2xl p-4 border border-[#EBE8E0] hover:border-[#C3241E]/40 cursor-pointer transition flex flex-col justify-between"
                        >
                          <p className="font-serif-zt text-sm leading-relaxed text-[#2C2A26] line-clamp-4 whitespace-pre-line">
                            {quoteText}
                          </p>
                          <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-[#8C887E]">
                            <span className="truncate">{credit}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {metered && isUnlockedExtract && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[10px] font-medium">
                                  已解锁
                                </span>
                              )}
                              {inner?.praiseCount ? <span>★ {fmtCount(inner.praiseCount)}</span> : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* 热门与往期无缝无限滚动信息流 */}
              {!customDate && continuousStream.length > 0 && (
                <section className="pt-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-serif-zt font-bold text-base flex items-center gap-1.5">
                      <Flame className="w-4 h-4 text-[#C3241E]" /> 近期热门与往期日新
                    </h2>
                    {normGrade !== 'all' && (
                      <span className="text-[11px] text-[#8C887E] whitespace-nowrap">优先：{GRADE_META[normGrade].label}</span>
                    )}
                  </div>
                  {continuousStream.map((a: any) => renderArticleDailyCard(a, false))}
                </section>
              )}

              {/* Home Infinite Scroll Sentinel */}
              {!customDate && (
                <div ref={dailySentinelRef} className="py-3 flex flex-col items-center justify-center gap-2">
                  {streamLoading && (
                    <div className="flex items-center gap-2 text-xs text-[#8C887E]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#C3241E]" />
                      <span>正在无缝加载往期精选信息流...</span>
                    </div>
                  )}
                  {!streamLoading && streamHasMore && (
                    <button
                      onClick={loadMoreDailyStream}
                      className="px-4 py-1.5 rounded-full bg-white border border-[#EBE8E0] text-xs text-[#76736B] hover:border-[#C3241E] hover:text-[#C3241E] cursor-pointer"
                    >
                      继续下滑自动加载往期内容
                    </button>
                  )}
                  {!streamLoading && !streamHasMore && continuousStream.length > 0 && (
                    <span className="text-[11px] text-[#A8A399]">— 已无缝浏览全部历史推荐 —</span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ==================== Model Essay Feed ==================== */}
      {subTab === 'fanwen' && (
        <div className="px-4 pt-3 space-y-3.5">
          {/* Search Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (fwKeyword.trim()) onJumpSearch(fwKeyword.trim());
            }}
            className="flex items-center gap-2 bg-white rounded-full px-4 py-2 border border-[#EBE8E0] shadow-2xs"
          >
            <input
              value={fwKeyword}
              onChange={(e) => setFwKeyword(e.target.value)}
              placeholder="可输入作文题地区/主题关键词"
              className="flex-1 text-sm bg-transparent focus:outline-none placeholder:text-[#A5A196]"
            />
            <button type="submit" className="text-[#76736B] hover:text-[#C3241E] cursor-pointer">
              <Search className="w-4 h-4" />
            </button>
          </form>

          {/* Filter Tabs */}
          <div className="flex items-center gap-4 overflow-x-auto no-scrollbar pb-1 text-sm">
            <select
              value={fwFilter}
              onChange={(e) => setFwFilter(e.target.value as '1' | '2' | '3')}
              className="text-xs font-medium bg-white border border-[#EBE8E0] rounded-full px-2.5 py-1 focus:outline-none cursor-pointer"
            >
              <option value="2">最热</option>
              <option value="1">综合</option>
              <option value="3">最新</option>
            </select>
            {([
              ['all', '综合'],
              ['topic', '作文题'],
              ['theme', '按主题'],
              ['year', '按年份'],
              ['monthly', '按期刊'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setFwTab(k)}
                className={`shrink-0 pb-1 relative cursor-pointer transition ${
                  fwTab === k ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'
                }`}
              >
                {label}
                {fwTab === k && <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-[#C3241E]" />}
              </button>
            ))}
          </div>

          {/* Monthly Bookshelf */}
          {fwTab === 'monthly' ? (
            fwLoading ? (
              <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" /></div>
            ) : (
              <div className="space-y-6">
                {monthlyByYear.map(([yr, books]) => (
                  <div key={yr}>
                    <h3 className="font-serif-zt text-xl font-bold text-[#C8C3B6] mb-3">{yr}</h3>
                    <div className="grid grid-cols-3 gap-x-3 gap-y-5">
                      {books.map((book) => (
                        <div
                          key={book.id}
                          onClick={() => onJumpMonthly(String(book.id))}
                          className="cursor-pointer group flex flex-col"
                        >
                          <div className="relative rounded-lg overflow-hidden aspect-[3/4] bg-[#ECEAE3] shadow-md group-hover:-translate-y-1 transition">
                            {book.picUrl && (
                              <img
                                src={mediaThumbSrc(book.picUrl, 320)}
                                onError={(e) => handleImgError(e, book.picUrl)}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                decoding="async"
                                alt={book.name}
                                className="w-full h-full object-cover"
                              />
                            )}
                          </div>
                          <div className="h-2.5 rounded-b-md zt-shelf-lip -mx-1" />
                          <p className="mt-1.5 text-xs font-medium text-[#2C2A26] line-clamp-1">{book.name}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            /* Composite Fanwen + Exam Topics List */
            <div className="space-y-3">
              {visibleFwItems.map((entry, i) => {
                if (entry.topic) {
                  const t = entry.topic;
                  const inBasket = isInBasket('topic', String(t.id));
                  return (
                    <div
                      key={`t-${t.id}-${i}`}
                      onMouseEnter={() => api.prefetchTarget({ kind: 'topic', id: String(t.id) })}
                      onTouchStart={() => api.prefetchTarget({ kind: 'topic', id: String(t.id) })}
                      onClick={() => onOpenTarget({ kind: 'topic', id: String(t.id), title: `作文题 · ${t.tags || t.id}` })}
                      className="bg-white rounded-2xl p-4 border border-[#EBE8E0] hover:border-[#1D7FA8]/50 relative overflow-hidden cursor-pointer transition"
                    >
                      {t.showHotTag && (
                        <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FBF1D6] text-[#B87D14] whitespace-nowrap">
                          HOT
                        </span>
                      )}
                      <div className="flex items-center gap-2 flex-wrap mb-2.5 pr-12">
                        <span className="px-2.5 py-0.5 rounded-md text-xs font-medium bg-[#E8F4FA] text-[#1D7FA8] whitespace-nowrap shrink-0">
                          {t.tags || '真题作文'}
                        </span>
                        {metered && (t._unlocked || unlockedKeys?.has(`topic:${t.id}`)) && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap">
                            已解锁
                          </span>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBasket({ kind: 'topic', id: String(t.id), title: `作文题 · ${t.tags || t.id}`, subtitle: String(t.topic || '').slice(0, 60) });
                          }}
                          className={`text-[11px] px-2 py-0.5 rounded-full cursor-pointer whitespace-nowrap shrink-0 ${
                            inBasket ? 'bg-[#1F1E1B] text-white' : 'bg-[#F2F0EA] text-[#666]'
                          }`}
                        >
                          {inBasket ? '✓ 已加篮' : '+ 下载篮'}
                        </button>
                      </div>
                      <p className="font-serif-zt text-sm leading-relaxed text-[#2C2A26] line-clamp-4 whitespace-pre-line">
                        {t.topic}
                      </p>
                      <div className="mt-3 py-2 rounded-full bg-[#F5F4F0] text-center text-xs font-medium text-[#4A4842] flex items-center justify-center gap-1">
                        内有 {t.exampleNum || 1} 篇范文 + AI解析 <ChevronRight className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  );
                }
                if (entry.article) {
                  const a = entry.article;
                  const isFirstFanwenCard = !firstTourCardMarked;
                  if (isFirstFanwenCard) firstTourCardMarked = true;
                  const inBasket = isInBasket('article', String(a.id));
                  const cleanTitle = parseZhitiaoTitle(a.title, { coverPic: a.coverPic }).inlineText || a.title;
                  return (
                    <div
                      key={`a-${a.id}-${i}`}
                      data-tour={isFirstFanwenCard ? 'first-feed-card' : undefined}
                      onMouseEnter={() => api.prefetchTarget({ kind: 'article', id: String(a.id) })}
                      onTouchStart={() => api.prefetchTarget({ kind: 'article', id: String(a.id) })}
                      onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle })}
                      className="bg-white rounded-2xl p-4 border border-[#EBE8E0] hover:border-[#C3241E]/40 cursor-pointer transition"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="font-serif-zt font-bold text-base text-[#1F1E1B]">{cleanTitle}</h3>
                          {metered && (a._unlocked || unlockedKeys?.has(`article:${a.id}`)) && (
                            <span className="inline-block mt-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium">
                              已解锁
                            </span>
                          )}
                        </div>
                        <button
                          data-tour={isFirstFanwenCard ? 'first-card-basket-btn' : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBasket({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle });
                          }}
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] cursor-pointer ${
                            inBasket ? 'bg-[#1F1E1B] text-white' : 'bg-[#F2F0EA] text-[#666]'
                          }`}
                        >
                          {inBasket ? '✓' : '+'}
                        </button>
                      </div>
                      {a.subtitle && <p className="text-xs text-[#76736B] mt-1">{a.subtitle}</p>}
                      <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
                        {(a.tags || []).map((tg: any, idx: number) => (
                          <span key={idx} className="px-2 py-0.5 rounded bg-[#F5F3EE] text-[11px] text-[#6E6B64]">
                            {asText(tg?.tagName || tg)}
                          </span>
                        ))}
                        {a.readNum && <span className="ml-auto text-[11px] text-[#9A968C]">{fmtCount(a.readNum)}人阅读</span>}
                      </div>
                    </div>
                  );
                }
                return null;
              })}

              <div ref={fwSentinelRef} className="py-2 flex flex-col items-center justify-center gap-2">
                {fwLoading && (
                  <div className="flex items-center gap-2 text-xs text-[#8C887E]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#C3241E]" />
                    <span>正在加载更多范文与真题...</span>
                  </div>
                )}
                {!fwLoading && fwHasMore && (
                  <button
                    onClick={loadMoreFanwen}
                    className="w-full py-2.5 rounded-xl bg-white border border-[#EBE8E0] text-xs font-medium text-[#5E5B54] hover:border-[#C3241E] cursor-pointer"
                  >
                    加载更多范文与真题
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
