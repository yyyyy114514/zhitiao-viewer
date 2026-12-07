import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Plus, Check, Star, Loader2, BookMarked, Compass, Sparkles } from 'lucide-react';
import type { ExposureMap, ReaderTarget } from '../types';
import { api } from '../lib/api';
import { asText } from '../lib/safeText';
import { filterAndRankByGrade, GRADE_META, normalizeGrade } from '../lib/gradeFilter';
import { handleImgError, mediaThumbSrc } from '../lib/mediaUrl';
import { parseZhitiaoTitle } from '../lib/quoteFormat';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';

interface Props {
  exposure: ExposureMap;
  grade: string;
  activeTarget: ReaderTarget | null;
  isInBasket: (kind: ReaderTarget['kind'], id: string) => boolean;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => void;
  onOpenTarget: (t: ReaderTarget) => void;
  onJumpSearch: (word?: string) => void;
  onJumpTab: (tab: 'home-fanwen' | 'library-plans' | 'library-collections', collectionId?: string) => void;
  metered?: boolean;
  unlockedKeys?: Set<string>;
}

const CHANNELS = [
  { code: 'featured', label: '精选' },
  { code: 'quote', label: '句子' },
  { code: 'fanwen', label: '范文' },
  { code: 'character', label: '人物' },
  { code: 'currentAffairs', label: '时事' },
  { code: 'media', label: '名著影视' },
  { code: 'realQuestion', label: '真题' },
  { code: 'skill', label: '技法' },
] as const;

const COVER_PALETTES = [
  { bg: 'from-[#8C1D18] via-[#B42822] to-[#5E120E]', accent: 'text-[#FADBD8]' },
  { bg: 'from-[#16425B] via-[#1D6387] to-[#0E2A3A]', accent: 'text-[#D6EEFA]' },
  { bg: 'from-[#224B3B] via-[#2F6A53] to-[#163328]', accent: 'text-[#D3F2E5]' },
  { bg: 'from-[#6D4C1D] via-[#8F6526] to-[#463010]', accent: 'text-[#F8E7C2]' },
];

function fmtCount(n?: number) {
  if (!n) return '';
  return n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n);
}

function hashIdx(id: string | number): number {
  const s = String(id || '0');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % COVER_PALETTES.length;
}

export const DiscoverPage: React.FC<Props> = ({
  exposure,
  grade,
  activeTarget,
  isInBasket,
  onToggleBasket,
  onOpenTarget,
  onJumpSearch,
  onJumpTab,
  metered = false,
  unlockedKeys,
}) => {
  const normGrade = normalizeGrade(grade);
  const [channelIdx, setChannelIdx] = useState(0);
  const [items, setItems] = useState<any[]>([]);
  const [collections, setCollections] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const reqSeqRef = useRef(0);

  const curChannel = CHANNELS[channelIdx];

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setPage(1);
    setHasMore(true);
    api
      .discoverFeed(curChannel.code, 1, 18, normGrade)
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        const list = Array.isArray(res?.list) ? res.list : [];
        const ranked = filterAndRankByGrade(list, normGrade, (row: any) => {
          const art = row?.article || row;
          return `${art?.title || ''} ${art?.subtitle || ''} ${art?.categoryName || ''}`;
        });
        setItems(ranked);
        setHasMore(Boolean(res?.hasMore));
        if (Array.isArray(res?.topCollections) && res.topCollections.length > 0) {
          setCollections(res.topCollections);
        }
      })
      .catch(() => {
        if (seq === reqSeqRef.current) {
          setItems([]);
          setHasMore(false);
        }
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setLoading(false);
      });
  }, [channelIdx, normGrade]);

  useEffect(() => {
    if (!exposure.collections || collections.length > 0 || loading) return;
    api
      .collectionsDiscover()
      .then((d) => {
        const list = (d?.discoveryCollection || []).slice(0, 14);
        if (list.length) setCollections((prev) => (prev.length ? prev : list));
      })
      .catch(() => {});
  }, [exposure.collections, collections.length, loading]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore) return;
    const seq = reqSeqRef.current;
    setLoadingMore(true);
    try {
      const next = page + 1;
      const res = await api.discoverFeed(curChannel.code, next, 18, normGrade);
      if (seq !== reqSeqRef.current) return;
      const incoming = Array.isArray(res?.list) ? res.list : [];
      setItems((prev) => {
        const seen = new Set(prev.map((r) => String((r?.article || r)?.id || '')));
        const fresh = incoming.filter((r) => {
          const id = String((r?.article || r)?.id || '');
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        return fresh.length ? [...prev, ...fresh] : prev;
      });
      setPage(next);
      setHasMore(Boolean(res?.hasMore) && incoming.length > 0);
    } catch {
      if (seq === reqSeqRef.current) setHasMore(false);
    } finally {
      if (seq === reqSeqRef.current) setLoadingMore(false);
    }
  }, [loading, loadingMore, hasMore, page, curChannel.code, normGrade]);

  const sentinelRef = useInfiniteScroll({
    enabled: hasMore && items.length > 0,
    loading: loading || loadingMore,
    onLoadMore: loadMore,
    rootMargin: '520px',
  });

  const visibleCollections = useMemo(
    () => filterAndRankByGrade(collections, normGrade, (c: any) => `${c?.name || ''} ${c?.subtitle || ''}`),
    [collections, normGrade]
  );

  return (
    <div className="px-4 pt-3 pb-20 md:pb-8 space-y-4">
      {/* Top Search Bar */}
      {exposure.search && (
        <div className="flex items-center gap-2">
          <button
            onClick={() => onJumpSearch()}
            className="flex-1 min-w-0 flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-white border border-[#EBE8E0] text-sm text-[#9A968C] hover:border-[#C3241E]/40 cursor-pointer transition"
          >
            <Search className="w-4 h-4 text-[#76736B] shrink-0" />
            <span className="truncate">
              {normGrade === 'all' ? '搜索高考 / 中考真题、人物素材、名言金句...' : `搜索${GRADE_META[normGrade].label}真题、人物素材、名言金句...`}
            </span>
          </button>
        </div>
      )}

      {/* Quick Entry Tiles */}
      <div className="grid grid-cols-3 gap-2.5">
        {exposure.fanwen && (
          <button
            onClick={() => onJumpTab('home-fanwen')}
            className="p-3 rounded-2xl bg-gradient-to-br from-[#EDF5FC] to-[#DCECF9] border border-[#D4E6F5] text-left cursor-pointer hover:shadow-xs transition"
          >
            <BookMarked className="w-5 h-5 text-[#1D7FA8] mb-1.5" />
            <p className="font-serif-zt font-bold text-sm text-[#173A52]">范文题库</p>
            <p className="text-[10px] text-[#4C7391]">真题与高分范文</p>
          </button>
        )}
        {exposure.plans && (
          <button
            onClick={() => onJumpTab('library-plans')}
            className="p-3 rounded-2xl bg-gradient-to-br from-[#FDF6E7] to-[#F7E7C6] border border-[#EFE0BC] text-left cursor-pointer hover:shadow-xs transition"
          >
            <Compass className="w-5 h-5 text-[#A46B11] mb-1.5" />
            <p className="font-serif-zt font-bold text-sm text-[#4F350C]">专项计划</p>
            <p className="text-[10px] text-[#8A672F]">20套系统路径</p>
          </button>
        )}
        {exposure.collections && (
          <button
            onClick={() => onJumpTab('library-collections')}
            className="p-3 rounded-2xl bg-gradient-to-br from-[#FCEEEA] to-[#F8DDD6] border border-[#F0CFC6] text-left cursor-pointer hover:shadow-xs transition"
          >
            <Sparkles className="w-5 h-5 text-[#C3241E] mb-1.5" />
            <p className="font-serif-zt font-bold text-sm text-[#5B1815]">精选合集</p>
            <p className="text-[10px] text-[#9A4945]">87+专题整本读</p>
          </button>
        )}
      </div>

      {/* Horizontal Channel Strip */}
      <div className="flex items-center gap-4 overflow-x-auto no-scrollbar border-b border-[#EBE8E0] pb-2">
        {CHANNELS.map((ch, idx) => (
          <button
            key={ch.code}
            onClick={() => setChannelIdx(idx)}
            className={`shrink-0 text-sm relative pb-1 cursor-pointer transition ${
              idx === channelIdx ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E] hover:text-[#1F1E1B]'
            }`}
          >
            {ch.label}
            {idx === channelIdx && <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        ))}
      </div>

      {/* Horizontal Collection Shelf */}
      {visibleCollections.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-serif-zt font-bold text-sm text-[#1F1E1B]">推荐合集</h2>
            <button
              onClick={() => onJumpTab('library-collections')}
              className="text-xs text-[#8C887E] hover:text-[#C3241E] cursor-pointer whitespace-nowrap"
            >
              全部合集 →
            </button>
          </div>
          <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {visibleCollections.map((c: any) => (
              <div
                key={c.id}
                onClick={() => onJumpTab('library-collections', String(c.id))}
                className="shrink-0 w-24 cursor-pointer group"
              >
                <div className="aspect-[3/4] rounded-xl overflow-hidden bg-[#ECEAE3] border border-[#EBE8E0]">
                  {c.picUrl && (
                    <img
                      src={mediaThumbSrc(c.picUrl, 280)}
                      onError={(e) => handleImgError(e, c.picUrl)}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      decoding="async"
                      alt={c.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                  )}
                </div>
                <p className="mt-1 text-[11px] font-medium line-clamp-2 text-[#2C2A26] leading-tight">{c.name}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3-Column Illustrated Grid Cards + Infinite Scroll */}
      {loading && items.length === 0 ? (
        <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" /></div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {items.map((row: any, idx: number) => {
            const art = row.article || row;
            if (!art?.id) return null;
            const active = activeTarget?.kind === 'article' && activeTarget.id === String(art.id);
            const inBasket = isInBasket('article', String(art.id));
            const rawTitle = asText(art.title);
            const parsedTitle = parseZhitiaoTitle(rawTitle, {
              coverPic: art.coverPic,
              forceQuote: !art.coverPic && curChannel.code === 'quote' && !rawTitle.includes('｜'),
            });
            const naturalQuote = parseZhitiaoTitle(rawTitle, {
              coverPic: art.coverPic,
              wordCount: Number(art.wordCount || 0) || undefined,
            });
            // Free-quote permission: trust server _freeQuote when present; never forceQuote long non-pipe articles into free access
            const isFreeQuote =
              art._freeQuote !== undefined
                ? Boolean(art._freeQuote)
                : Boolean(
                    !art.coverPic &&
                      !rawTitle.includes('｜') &&
                      naturalQuote.isQuote &&
                      (!art.wordCount || Number(art.wordCount) <= 700)
                  );
            const isQuoteOnly = Boolean(art._freeQuote || (!art.coverPic && parsedTitle.isQuote));
            const isUnlocked = Boolean(metered && !isFreeQuote && (art._unlocked || unlockedKeys?.has(`article:${art.id}`)));
            const palette = COVER_PALETTES[hashIdx(art.id)];

            if (isQuoteOnly) {
              const firstLine = parsedTitle.lines[0] || parsedTitle.inlineText;
              const restLines = parsedTitle.lines.slice(1).join('\n');
              return (
                <div
                  key={`${art.id}-${idx}`}
                  onMouseEnter={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
                  onTouchStart={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
                  onClick={() =>
                    onOpenTarget({
                      kind: 'article',
                      id: String(art.id),
                      title: parsedTitle.inlineText,
                      subtitle: art.subtitle,
                      coverPic: art.coverPic,
                      isQuote: isFreeQuote,
                    })
                  }
                  className={`bg-white rounded-2xl overflow-hidden border flex flex-col cursor-pointer group transition ${
                    active ? 'border-[#C3241E] ring-1 ring-[#C3241E]/25' : 'border-[#EBE8E0] hover:border-[#D5CFC0] hover:shadow-xs'
                  }`}
                >
                  <div className="flex-1 p-3.5 sm:p-4 flex flex-col justify-between bg-gradient-to-b from-[#FCFBF7] via-white to-white relative overflow-hidden">
                    <span
                      aria-hidden="true"
                      className="font-serif-zt text-4xl leading-none text-[#C3241E]/18 select-none absolute top-1.5 left-2.5 pointer-events-none"
                    >
                      “
                    </span>
                    <div className="relative z-10 pt-3.5 space-y-2">
                      <p className="font-serif-zt font-bold text-[14px] leading-snug text-[#1F1E1B] group-hover:text-[#C3241E] transition line-clamp-3">
                        {firstLine}
                      </p>
                      {restLines && (
                        <p className="font-serif-zt text-[12.5px] leading-relaxed text-[#524E46] whitespace-pre-line line-clamp-5">
                          {restLines}
                        </p>
                      )}
                    </div>
                    <p className="relative z-10 mt-4 text-right font-serif-zt text-[11px] text-[#8B7E6A] truncate">
                      —— {asText(art.author, '纸条金句')}
                    </p>
                  </div>

                  <div className="px-3.5 py-2.5 border-t border-[#F4F1EA] flex items-center justify-between gap-1.5 text-[11px] text-[#9A968C] bg-[#FDFCFA]">
                    <span className="flex items-center gap-0.5 min-w-0 truncate">
                      <Star className="w-3 h-3 text-[#D3AF66] shrink-0" />
                      <span className="truncate">{fmtCount(art.concernCount || art.readCount) || '金句'}</span>
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleBasket({
                          kind: 'article',
                          id: String(art.id),
                          title: parsedTitle.inlineText,
                          subtitle: art.subtitle,
                          coverPic: art.coverPic,
                          isQuote: isFreeQuote,
                        });
                      }}
                      className={`p-1 rounded-full cursor-pointer shrink-0 ${
                        inBasket ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666] hover:bg-[#FCEAEA] hover:text-[#C3241E]'
                      }`}
                      title="加入下载篮"
                    >
                      {inBasket ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={`${art.id}-${idx}`}
                onMouseEnter={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
                onTouchStart={() => api.prefetchTarget({ kind: 'article', id: String(art.id) })}
                onClick={() => onOpenTarget({ kind: 'article', id: String(art.id), title: parsedTitle.inlineText, subtitle: art.subtitle, coverPic: art.coverPic })}
                className={`bg-white rounded-2xl overflow-hidden border flex flex-col cursor-pointer group transition ${
                  active ? 'border-[#C3241E] ring-1 ring-[#C3241E]/25' : 'border-[#EBE8E0] hover:border-[#D5CFC0] hover:shadow-xs'
                }`}
              >
                {art.coverPic ? (
                  <div className="aspect-[4/3] bg-[#F2F0EA] overflow-hidden relative">
                    <img
                      src={mediaThumbSrc(art.coverPic, 420)}
                      onError={(e) => handleImgError(e, art.coverPic)}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      decoding="async"
                      alt=""
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                    {art.payTag === 1 && (
                      <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/55 text-[#F4D996] text-[10px] font-bold whitespace-nowrap">VIP</span>
                    )}
                    {isUnlocked && (
                      <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded-full bg-emerald-600/90 text-white text-[10px] font-medium whitespace-nowrap">
                        已解锁
                      </span>
                    )}
                  </div>
                ) : (
                  <div className={`aspect-[4/3] bg-gradient-to-br ${palette.bg} p-3.5 flex flex-col justify-between relative overflow-hidden text-white`}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-mono tracking-widest uppercase opacity-75">
                        {isUnlocked ? '已解锁' : 'ZTFW'}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/15 backdrop-blur-xs whitespace-nowrap">
                        {asText(art.primaryHomeContentCategory || art.categoryName || curChannel.label)}
                      </span>
                    </div>
                    <p className="font-serif-zt font-bold text-[13px] leading-snug line-clamp-2 drop-shadow-xs">
                      {parsedTitle.inlineText}
                    </p>
                    <span className={`text-[10px] truncate ${palette.accent}`}>
                      {asText(art.author, '纸条编辑部精选')}
                    </span>
                  </div>
                )}

                <div className="p-3 flex-1 flex flex-col">
                  <h3 className="font-serif-zt font-bold text-[13px] leading-snug text-[#1F1E1B] line-clamp-2 group-hover:text-[#C3241E] transition">
                    {parsedTitle.inlineText}
                  </h3>
                  {asText(art.subtitle) && (
                    <p className="mt-1 text-[11px] text-[#76736B] line-clamp-2 leading-relaxed">{asText(art.subtitle)}</p>
                  )}
                  <div className="mt-auto pt-2.5 flex items-center justify-between gap-1.5 text-[11px] text-[#9A968C]">
                    <span className="flex items-center gap-0.5 min-w-0 truncate">
                      <Star className="w-3 h-3 text-[#D3AF66] shrink-0" />
                      <span className="truncate">{fmtCount(art.concernCount || art.readCount) || asText(art.author, '精选')}</span>
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleBasket({ kind: 'article', id: String(art.id), title: parsedTitle.inlineText, subtitle: art.subtitle, coverPic: art.coverPic });
                      }}
                      className={`p-1 rounded-full cursor-pointer shrink-0 ${
                        inBasket ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666] hover:bg-[#FCEAEA] hover:text-[#C3241E]'
                      }`}
                      title="加入下载篮"
                    >
                      {inBasket ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Infinite Scroll Sentinel */}
      <div ref={sentinelRef} className="py-3 flex flex-col items-center justify-center gap-2">
        {loadingMore && (
          <div className="flex items-center gap-2 text-xs text-[#8C887E]">
            <Loader2 className="w-4 h-4 animate-spin text-[#C3241E]" />
            <span>正在为你加载更多精彩内容...</span>
          </div>
        )}
        {!loading && !loadingMore && hasMore && items.length > 0 && (
          <button
            onClick={loadMore}
            className="px-4 py-1.5 rounded-full bg-white border border-[#EBE8E0] text-xs text-[#76736B] hover:border-[#C3241E] hover:text-[#C3241E] cursor-pointer"
          >
            点击或继续下滑加载更多
          </button>
        )}
        {!loading && !loadingMore && !hasMore && items.length > 0 && (
          <span className="text-[11px] text-[#A8A399]">— 已加载全部 {items.length} 条精选内容 —</span>
        )}
      </div>
    </div>
  );
};
