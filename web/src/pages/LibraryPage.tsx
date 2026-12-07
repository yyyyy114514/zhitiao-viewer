import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  FolderArchive,
  Layers,
  BookOpen,
  Compass,
  Zap,
  Plus,
  Check,
  Loader2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  FileText,
} from 'lucide-react';
import type { BasketFormat, ExposureMap, ReaderPrefs, ReaderTarget } from '../types';
import { api } from '../lib/api';
import type { ClientBundleRequest } from '../lib/clientBundler';
import { asText } from '../lib/safeText';
import { filterAndRankByGrade, filterPlansByGrade, normalizeGrade, toChinaDateString } from '../lib/gradeFilter';
import { handleImgError, mediaSrc, mediaThumbSrc } from '../lib/mediaUrl';
import { formatZhitiaoInlineTitle } from '../lib/quoteFormat';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';

interface Props {
  exposure: ExposureMap;
  grade?: string;
  prefs: ReaderPrefs;
  onUpdatePrefs: (next: ReaderPrefs) => void;
  initialTab?: 'collections' | 'monthly' | 'plans' | 'flashcards';
  initialCollectionId?: string | null;
  initialMonthlyId?: string | null;
  activeTarget: ReaderTarget | null;
  isInBasket: (kind: ReaderTarget['kind'], id: string) => boolean;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => void;
  onOpenTarget: (t: ReaderTarget) => void;
  onStartClientBundle: (req: ClientBundleRequest) => void;
  metered?: boolean;
  unlockedKeys?: Set<string>;
}

function shiftGuideMonth(ym: string, delta: number, maxYm: string): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1 + delta, 1));
  const next = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
  if (next > maxYm) return maxYm;
  if (next < '2019-01') return '2019-01';
  return next;
}

export const LibraryPage: React.FC<Props> = ({
  exposure,
  grade,
  prefs,
  onUpdatePrefs,
  initialTab = 'collections',
  initialCollectionId,
  initialMonthlyId,
  activeTarget,
  isInBasket,
  onToggleBasket,
  onOpenTarget,
  onStartClientBundle,
  metered = false,
  unlockedKeys,
}) => {
  const activeGrade = normalizeGrade(grade || 'all');
  const todayYm = useMemo(() => toChinaDateString(Date.now()).slice(0, 7), []);
  const [tab, setTab] = useState<'collections' | 'monthly' | 'plans' | 'flashcards'>(initialTab);
  const [monFilter, setMonFilter] = useState<'all' | '2' | '1' | '3'>(() => activeGrade);

  // Collections
  const [categories, setCategories] = useState<any[]>([]);
  const [catId, setCatId] = useState<string>('1');
  const [collections, setCollections] = useState<any[]>([]);
  const [selectedColId, setSelectedColId] = useState<string | null>(initialCollectionId || null);
  const [colDetail, setColDetail] = useState<any>(null);
  const [colContents, setColContents] = useState<any[]>([]);
  const [colPage, setColPage] = useState(1);
  const [colPages, setColPages] = useState(1);
  const [colReverse, setColReverse] = useState(false);

  // Monthly
  const [monthlies, setMonthlies] = useState<any[]>([]);
  const [selectedMonId, setSelectedMonId] = useState<string | null>(initialMonthlyId || null);
  const [monDetail, setMonDetail] = useState<any>(null);

  // Plans & Learning Calendar
  const [plans, setPlans] = useState<any[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<any>(null);
  const [guideMonth, setGuideMonth] = useState<string>(todayYm);
  const [calendarDays, setCalendarDays] = useState<any[]>([]);

  // Flashcards
  const [flashcards, setFlashcards] = useState<any[]>([]);
  const [selectedFc, setSelectedFc] = useState<any>(null);

  const [loading, setLoading] = useState(false);
  const [packPanelKey, setPackPanelKey] = useState<string>('');
  const [bundleIncludeImages, setBundleIncludeImages] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(window.location.hostname);
  });

  const selectedFormats: BasketFormat[] =
    prefs.basketFormats && prefs.basketFormats.length > 0 ? prefs.basketFormats : ['pdf', 'md', 'html'];

  const toggleBundleFormat = (fmt: BasketFormat) => {
    const exists = selectedFormats.includes(fmt);
    if (exists && selectedFormats.length === 1) return;
    const next = exists ? selectedFormats.filter((f) => f !== fmt) : [...selectedFormats, fmt];
    onUpdatePrefs({ ...prefs, basketFormats: next });
  };

  useEffect(() => {
    if (initialCollectionId) {
      setTab('collections');
      setSelectedColId(initialCollectionId);
    }
  }, [initialCollectionId]);

  useEffect(() => {
    if (initialMonthlyId) {
      setTab('monthly');
      setSelectedMonId(initialMonthlyId);
    }
  }, [initialMonthlyId]);

  useEffect(() => {
    setMonFilter(activeGrade);
  }, [activeGrade]);

  useEffect(() => {
    if (tab === 'collections' && exposure.collections) {
      api
        .collectionCategories(activeGrade === 'all' ? undefined : activeGrade)
        .then((r) => {
          const list = Array.isArray(r) ? r : [];
          setCategories(list);
        })
        .catch(() => {});
    }
  }, [tab, exposure.collections, activeGrade]);

  useEffect(() => {
    if (tab !== 'collections' || !exposure.collections || selectedColId) return;
    setLoading(true);
    api.collections(catId).then((r) => setCollections(Array.isArray(r) ? r : [])).catch(() => setCollections([])).finally(() => setLoading(false));
  }, [tab, catId, selectedColId, exposure.collections]);

  useEffect(() => {
    setPackPanelKey('');
    if (!selectedColId) return;
    let alive = true;
    setLoading(true);
    setColDetail(null);
    setColContents([]);
    Promise.all([
      api.collectionDetail(selectedColId).catch(() => null),
      api.collectionContents(selectedColId, 1).catch(() => null),
    ])
      .then(([d, c]) => {
        if (!alive) return;
        setColDetail(d);
        setColContents(c?.list || []);
        setColPage(1);
        setColPages(Number(c?.pages || 1));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedColId]);

  useEffect(() => {
    setPackPanelKey('');
    if (tab !== 'monthly' || !exposure.monthly) return;
    let alive = true;
    if (selectedMonId) {
      setLoading(true);
      api
        .monthlyDetail(selectedMonId)
        .then((d) => {
          if (alive) setMonDetail(d);
        })
        .catch(() => {
          if (alive) setMonDetail(null);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    } else {
      setLoading(true);
      api
        .monthlyList(monFilter)
        .then((r) => {
          if (alive) setMonthlies(r?.list || []);
        })
        .catch(() => {
          if (alive) setMonthlies([]);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }
    return () => {
      alive = false;
    };
  }, [tab, monFilter, selectedMonId, exposure.monthly]);

  useEffect(() => {
    if (tab !== 'plans' || !exposure.plans) return;
    setLoading(true);
    Promise.all([
      api.plans().catch(() => null),
      api.learningGuide(guideMonth).catch(() => null),
    ])
      .then(([p, lg]) => {
        setPlans(p?.stagePlanList || []);
        setCalendarDays(lg?.dateList || []);
      })
      .finally(() => setLoading(false));
  }, [tab, guideMonth, exposure.plans]);

  useEffect(() => {
    if (tab !== 'flashcards' || !exposure.flashcards) return;
    setLoading(true);
    api.flashcards().then((r) => setFlashcards(Array.isArray(r) ? r : [])).catch(() => setFlashcards([])).finally(() => setLoading(false));
  }, [tab, exposure.flashcards]);

  const loadMoreCol = useCallback(async () => {
    if (!selectedColId || colPage >= colPages || loading) return;
    setLoading(true);
    try {
      const next = colPage + 1;
      const c = await api.collectionContents(selectedColId, next);
      setColContents((prev) => [...prev, ...(c?.list || [])]);
      setColPage(next);
    } finally {
      setLoading(false);
    }
  }, [selectedColId, colPage, colPages, loading]);

  const colSentinelRef = useInfiniteScroll({
    enabled: tab === 'collections' && Boolean(selectedColId) && colPage < colPages && colContents.length > 0,
    loading,
    onLoadMore: loadMoreCol,
    rootMargin: '420px',
  });

  const triggerClientBundle = (scope: 'collection' | 'monthly', id: string, title: string, output: 'zip' | 'pdf') => {
    setPackPanelKey('');
    onStartClientBundle({
      scope,
      ...(scope === 'collection' ? { collectionId: id } : { monthlyId: id }),
      title,
      output,
      formats: output === 'pdf' ? ['pdf'] : selectedFormats,
      includeImages: bundleIncludeImages,
      fontId: prefs.fontFamily,
    });
  };

  const renderFormatPickerPanel = (scope: 'collection' | 'monthly', id: string, title: string) => (
    <div data-tour="collection-pack-panel" className="mt-3 pt-3 border-t border-[#F0EDE6] space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <span className="font-semibold text-[#3A3832]">先选择需要打包的格式（纯客户端生成，服务器不保存）</span>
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
              onClick={() => toggleBundleFormat(fmt)}
              className={`py-1.5 px-1.5 rounded-lg text-[11px] font-medium border cursor-pointer transition whitespace-nowrap ${
                active
                  ? fmt === 'mp3'
                    ? 'bg-[#FAF5E8] border-[#B87D14] text-[#8A6118]'
                    : 'bg-[#FCEAEA] border-[#C3241E] text-[#C3241E]'
                  : 'bg-[#FAF9F6] border-[#E5E1D6] text-[#6E6B64] hover:border-[#C3241E]/40'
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
          已勾选听书音频：将自动打包附带官方真人精读 MP3 的文章（无官方录音篇目自动跳过）。
        </p>
      )}
      <label className="flex items-center gap-2 text-[11px] text-[#5E5B54] cursor-pointer select-none">
        <input
          type="checkbox"
          checked={bundleIncludeImages}
          onChange={(e) => setBundleIncludeImages(e.target.checked)}
          className="accent-[#C3241E] rounded"
        />
        <span>包含文章配图（关闭可极速纯享排版）</span>
      </label>
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => triggerClientBundle(scope, id, title, 'zip')}
          className="px-3.5 py-2 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap"
        >
          <FolderArchive className="w-3.5 h-3.5" />
          打包 ZIP（{selectedFormats.map((f) => (f === 'mp3' ? 'MP3' : f.toUpperCase())).join(' + ')}）
        </button>
        <button
          type="button"
          onClick={() => triggerClientBundle(scope, id, title, 'pdf')}
          className="px-3.5 py-2 rounded-full bg-[#FCEAEA] hover:bg-[#F7D4D3] text-[#C3241E] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap"
        >
          <FileText className="w-3.5 h-3.5" />
          合并为单个 PDF
        </button>
      </div>
    </div>
  );

  const orderedColItems = useMemo(() => (colReverse ? [...colContents].reverse() : colContents), [colContents, colReverse]);
  const visibleCollections = useMemo(
    () => filterAndRankByGrade(collections, activeGrade, (c: any) => `${c?.name || ''} ${c?.subtitle || ''} ${c?.description || ''}`),
    [collections, activeGrade]
  );
  const visiblePlans = useMemo(() => filterPlansByGrade(plans, activeGrade), [plans, activeGrade]);

  const monthlyByYear = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const m of monthlies) {
      const yr = String(m.year || '精选');
      if (!map.has(yr)) map.set(yr, []);
      map.get(yr)!.push(m);
    }
    return [...map.entries()];
  }, [monthlies]);

  return (
    <div className="pb-20 md:pb-8">
      {/* Sub-navigation Tabs */}
      <div data-tour="library-tabs" className="sticky top-0 z-20 bg-[#F7F6F2]/95 backdrop-blur-sm border-b border-[#EBE8E0] px-4 py-2.5 flex items-center gap-4 overflow-x-auto no-scrollbar">
        {exposure.collections && (
          <button
            onClick={() => { setTab('collections'); setSelectedColId(null); }}
            className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'collections' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}
          >
            <Layers className="w-4 h-4" /> 精选合集
            {tab === 'collections' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        {exposure.monthly && (
          <button
            onClick={() => { setTab('monthly'); setSelectedMonId(null); }}
            className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'monthly' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}
          >
            <BookOpen className="w-4 h-4" /> 范文月刊
            {tab === 'monthly' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        {exposure.plans && (
          <button
            onClick={() => { setTab('plans'); setSelectedPlan(null); }}
            className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'plans' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}
          >
            <Compass className="w-4 h-4" /> 学习计划
            {tab === 'plans' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        {exposure.flashcards && (
          <button
            onClick={() => { setTab('flashcards'); setSelectedFc(null); }}
            className={`shrink-0 whitespace-nowrap flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'flashcards' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}
          >
            <Zap className="w-4 h-4" /> 速记闪卡
            {tab === 'flashcards' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
      </div>

      <div className="px-4 pt-3">
        {/* ==================== 精选合集 ==================== */}
        {tab === 'collections' && (
          selectedColId ? (
            <div className="space-y-4">
              <button
                onClick={() => setSelectedColId(null)}
                className="flex items-center gap-1 text-xs text-[#76736B] hover:text-[#1F1E1B] cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" /> 返回全部合集
              </button>

              {colDetail && (
                <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                  <div className="flex gap-4">
                    <div className="w-24 sm:w-28 aspect-[3/4] rounded-xl overflow-hidden bg-[#ECEAE3] shrink-0 shadow-sm">
                      {colDetail.picUrl && (
                        <img
                          src={mediaSrc(colDetail.picUrl)}
                          onError={(e) => handleImgError(e, colDetail.picUrl)}
                          referrerPolicy="no-referrer"
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      )}
                    </div>
                    <div className="flex-1 min-w-0 flex flex-col">
                      <h2 className="font-serif-zt font-bold text-lg leading-snug">{colDetail.name}</h2>
                      <p className="text-xs text-[#8C887E] mt-1">
                        共 {colDetail.itemCount || colContents.length} 篇 {colDetail.contentUpdateStatus === 1 ? '· 连载中' : '· 已完结'}
                      </p>
                      {colDetail.subtitle && <p className="text-xs text-[#6E6B64] mt-2 line-clamp-2">{colDetail.subtitle}</p>}
                      <div className="mt-auto pt-3 flex items-center gap-2 flex-wrap">
                        {exposure.batch_download && (
                          <button
                            type="button"
                            data-tour="collection-pack-btn"
                            onClick={() =>
                              setPackPanelKey((k) => (k === `col:${colDetail.id}` ? '' : `col:${colDetail.id}`))
                            }
                            className="px-3.5 py-2 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer transition"
                          >
                            <FolderArchive className="w-3.5 h-3.5" />
                            <span>一键打包整本合集</span>
                            {packPanelKey === `col:${colDetail.id}` ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {packPanelKey === `col:${colDetail.id}` &&
                    renderFormatPickerPanel('collection', String(colDetail.id), colDetail.name)}
                </div>
              )}

              <div className="bg-white rounded-2xl border border-[#EBE8E0] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#EBE8E0] flex items-center justify-between">
                  <span className="font-serif-zt font-bold text-sm">目录 ({colContents.length})</span>
                  <button
                    onClick={() => setColReverse((v) => !v)}
                    className="flex items-center gap-1 text-xs text-[#76736B] hover:text-[#1F1E1B] cursor-pointer"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" /> {colReverse ? '倒序' : '正序'}
                  </button>
                </div>

                {loading && colContents.length === 0 ? (
                  <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-[#C3241E]" /></div>
                ) : orderedColItems.length === 0 ? (
                  <p className="py-12 text-center text-xs text-[#8C887E]">～这里空空如也～</p>
                ) : (
                  <div className="divide-y divide-[#F2F0EA]">
                    {orderedColItems.map((row: any, idx: number) => {
                      const a = row.article || row;
                      if (!a?.id) return null;
                      const active = activeTarget?.kind === 'article' && activeTarget.id === String(a.id);
                      const inB = isInBasket('article', String(a.id));
                      const cleanTitle = formatZhitiaoInlineTitle(asText(a.title), { coverPic: a.coverPic });
                      const isUnlocked = Boolean(metered && (a._unlocked || unlockedKeys?.has(`article:${a.id}`)));
                      return (
                        <div
                          key={`${a.id}-${idx}`}
                          onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle, coverPic: a.coverPic, isQuote: Boolean(a._freeQuote) })}
                          className={`px-4 py-3 flex items-center gap-3 cursor-pointer transition ${
                            active ? 'bg-[#FCEAEA]/50' : 'hover:bg-[#FAF9F6]'
                          }`}
                        >
                          <span className="text-xs font-mono text-[#9A968C] w-6 shrink-0">{String(idx + 1).padStart(2, '0')}</span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <p className="text-sm font-medium text-[#1F1E1B] line-clamp-1">{cleanTitle}</p>
                              {isUnlocked && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap">
                                  已解锁
                                </span>
                              )}
                            </div>
                            {asText(a.subtitle) && <p className="text-xs text-[#76736B] line-clamp-1 mt-0.5">{asText(a.subtitle)}</p>}
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBasket({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle, coverPic: a.coverPic });
                            }}
                            className={`p-1.5 rounded-full cursor-pointer shrink-0 ${inB ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666]'}`}
                          >
                            {inB ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {colPage < colPages && (
                  <div ref={colSentinelRef}>
                    <button
                      onClick={loadMoreCol}
                      disabled={loading}
                      className="w-full py-3 text-xs text-[#C3241E] font-medium border-t border-[#F2F0EA] hover:bg-[#FAF9F6] cursor-pointer"
                    >
                      {loading ? '加载中...' : `加载下一页 (${colPage}/${colPages})`}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {categories.length > 0 && (
                <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                  {categories.map((cat: any) => (
                    <button
                      key={cat.id}
                      onClick={() => setCatId(String(cat.id))}
                      className={`shrink-0 px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition ${
                        String(cat.id) === catId ? 'bg-[#FCEAEA] text-[#C3241E]' : 'bg-white border border-[#EBE8E0] text-[#6E6B64]'
                      }`}
                    >
                      {String(cat.id) === '1' ? '全部' : asText(cat.name || cat.categoryName)}
                    </button>
                  ))}
                </div>
              )}

              {loading ? (
                <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" /></div>
              ) : (
                <div className="grid grid-cols-3 gap-x-3 gap-y-4">
                  {visibleCollections.map((c: any, idx: number) => (
                    <div
                      key={c.id}
                      data-tour={idx === 0 ? 'first-collection-card' : undefined}
                      onClick={() => setSelectedColId(String(c.id))}
                      className="cursor-pointer group"
                    >
                      <div className="aspect-[3/4] rounded-xl overflow-hidden bg-[#ECEAE3] border border-[#EBE8E0] shadow-xs">
                        {c.picUrl && (
                          <img
                            src={mediaThumbSrc(c.picUrl, 320)}
                            onError={(e) => handleImgError(e, c.picUrl)}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            alt={c.name}
                            className="w-full h-full object-cover group-hover:scale-105 transition"
                          />
                        )}
                      </div>
                      <p className="mt-1.5 text-xs font-medium text-[#1F1E1B] line-clamp-2 leading-snug">{c.name}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        )}

        {/* ==================== 范文月刊书架 ==================== */}
        {tab === 'monthly' && (
          selectedMonId ? (
            <div className="space-y-4">
              <button onClick={() => setSelectedMonId(null)} className="flex items-center gap-1 text-xs text-[#76736B] hover:text-[#1F1E1B] cursor-pointer">
                <ArrowLeft className="w-4 h-4" /> 返回月刊书架
              </button>
              {monDetail && (
                <>
                  <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                    <div className="flex gap-4">
                      <div className="w-24 aspect-[3/4] rounded-xl overflow-hidden bg-[#ECEAE3] shrink-0 shadow-sm">
                        {monDetail.picUrl && (
                          <img
                            src={mediaSrc(monDetail.picUrl)}
                            onError={(e) => handleImgError(e, monDetail.picUrl)}
                            referrerPolicy="no-referrer"
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col">
                        <h2 className="font-serif-zt font-bold text-lg">{monDetail.name}</h2>
                        <p className="text-xs text-[#76736B] mt-1 leading-relaxed whitespace-pre-line">{monDetail.description}</p>
                        <div className="mt-auto pt-3">
                          {exposure.batch_download && (
                            <button
                              type="button"
                              onClick={() =>
                                setPackPanelKey((k) => (k === `mon:${monDetail.id}` ? '' : `mon:${monDetail.id}`))
                              }
                              className="px-3.5 py-2 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                            >
                              <FolderArchive className="w-3.5 h-3.5" />
                              <span>一键打包整期月刊 ({(monDetail.contentList || []).length} 篇)</span>
                              {packPanelKey === `mon:${monDetail.id}` ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    {packPanelKey === `mon:${monDetail.id}` &&
                      renderFormatPickerPanel('monthly', String(monDetail.id), monDetail.name)}
                  </div>
                  <div className="bg-white rounded-2xl border border-[#EBE8E0] divide-y divide-[#F2F0EA]">
                    {(monDetail.contentList || []).map((a: any, i: number) => {
                      const cleanTitle = formatZhitiaoInlineTitle(asText(a.title), { coverPic: a.coverPic });
                      const isUnlocked = Boolean(metered && (a._unlocked || unlockedKeys?.has(`article:${a.id}`)));
                      return (
                        <div
                          key={a.id}
                          onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle, coverPic: a.coverPic, isQuote: Boolean(a._freeQuote) })}
                          className="px-4 py-3 flex items-center gap-3 hover:bg-[#FAF9F6] cursor-pointer"
                        >
                          <span className="text-xs font-mono text-[#9A968C] w-6 shrink-0">{String(i + 1).padStart(2, '0')}</span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <p className="text-sm font-medium line-clamp-1">{cleanTitle}</p>
                              {isUnlocked && (
                                <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap">
                                  已解锁
                                </span>
                              )}
                            </div>
                            {a.subtitle && <p className="text-xs text-[#76736B] line-clamp-1">{a.subtitle}</p>}
                          </div>
                          {a.mediaEntityFile && <span className="shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-[#FCEAEA] text-[#C3241E]">有声</span>}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex items-center gap-2">
                {([
                  ['all', '全部'],
                  ['2', '高中'],
                  ['1', '初中'],
                  ['3', '小学'],
                ] as const).map(([code, label]) => (
                  <button
                    key={code}
                    onClick={() => setMonFilter(code)}
                    className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition ${
                      monFilter === code ? 'bg-[#FCEAEA] text-[#C3241E]' : 'bg-white border border-[#EBE8E0] text-[#6E6B64]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {monthlyByYear.map(([yr, books]) => (
                <div key={yr}>
                  <h3 className="font-serif-zt text-xl font-bold text-[#C8C3B6] mb-3">{yr}</h3>
                  <div className="grid grid-cols-3 gap-x-3 gap-y-5">
                    {books.map((book: any) => (
                      <div key={book.id} onClick={() => setSelectedMonId(String(book.id))} className="cursor-pointer group">
                        <div className="aspect-[3/4] rounded-lg overflow-hidden bg-[#ECEAE3] shadow-md group-hover:-translate-y-1 transition relative">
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
                          {monFilter === 'all' && book.gradeTag && (
                            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/55 text-white text-[10px] whitespace-nowrap">
                              {book.gradeTag}
                            </span>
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
        )}

        {/* ==================== 学习计划 & 日历 ==================== */}
        {tab === 'plans' && (
          selectedPlan ? (
            <div className="space-y-4">
              <button onClick={() => setSelectedPlan(null)} className="flex items-center gap-1 text-xs text-[#76736B] hover:text-[#1F1E1B] cursor-pointer">
                <ArrowLeft className="w-4 h-4" /> 返回全部学习计划
              </button>
              <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
                <h2 className="font-serif-zt font-bold text-xl">{selectedPlan.name}</h2>
                <p className="text-xs text-[#76736B] leading-relaxed">{selectedPlan.planIntroduction}</p>
                {selectedPlan.panoramaUrl && (
                  <img
                    src={mediaSrc(selectedPlan.panoramaUrl)}
                    onError={(e) => handleImgError(e, selectedPlan.panoramaUrl)}
                    referrerPolicy="no-referrer"
                    alt="学习路径图"
                    className="w-full rounded-xl border border-[#EBE8E0]"
                  />
                )}
                {selectedPlan.articleIds && (
                  <div className="pt-2">
                    <p className="text-xs font-bold text-[#5E5B54] mb-2">关联精讲文章：</p>
                    <div className="flex flex-wrap gap-2">
                      {String(selectedPlan.articleIds).split(',').filter(Boolean).map((aid: string, idx: number) => (
                        <button
                          key={aid}
                          onClick={() => onOpenTarget({ kind: 'article', id: aid.trim(), title: `${selectedPlan.name} · 第 ${idx + 1} 课` })}
                          className="px-3 py-1.5 rounded-xl bg-[#FCEAEA] text-[#C3241E] text-xs font-medium hover:bg-[#F7D4D3] cursor-pointer"
                        >
                          阅读第 {idx + 1} 篇 (#{aid.trim()})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {visiblePlans.map((pl: any) => (
                  <div
                    key={pl.id}
                    onClick={() => setSelectedPlan(pl)}
                    className="bg-white rounded-2xl p-4 border border-[#EBE8E0] hover:border-[#C3241E]/40 flex gap-3.5 cursor-pointer transition"
                  >
                    {pl.picUrl && (
                      <img
                        src={mediaThumbSrc(pl.picUrl, 240)}
                        onError={(e) => handleImgError(e, pl.picUrl)}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        decoding="async"
                        alt=""
                        className="w-16 h-20 rounded-xl object-cover shrink-0 bg-[#F2F0EA]"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <h3 className="font-serif-zt font-bold text-sm text-[#1F1E1B]">{pl.name}</h3>
                      <p className="text-xs text-[#76736B] mt-1 line-clamp-2">{pl.suggestions || pl.planIntroduction}</p>
                      <p className="text-[11px] text-[#9A968C] mt-2">{Math.round((pl.studyCount || 0) / 10000)}万人学过</p>
                    </div>
                  </div>
                ))}
              </div>

              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-serif-zt font-bold text-sm flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-[#C3241E]" /> 学习日历精选
                  </h3>
                  <div className="flex items-center gap-1 text-xs">
                    <button
                      onClick={() => setGuideMonth((m) => shiftGuideMonth(m, -1, todayYm))}
                      className="p-1 rounded-lg bg-white border border-[#EBE8E0] hover:border-[#C3241E] cursor-pointer"
                      aria-label="上个月"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2 font-mono text-[11px] whitespace-nowrap">{guideMonth}</span>
                    <button
                      onClick={() => setGuideMonth((m) => shiftGuideMonth(m, 1, todayYm))}
                      disabled={guideMonth >= todayYm}
                      className="p-1 rounded-lg bg-white border border-[#EBE8E0] hover:border-[#C3241E] disabled:opacity-35 cursor-pointer"
                      aria-label="下个月"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {calendarDays.length === 0 ? (
                  <div className="bg-white rounded-2xl p-5 text-center text-xs text-[#8C887E] border border-[#EBE8E0]">
                    {guideMonth} 暂无日历精选记录
                  </div>
                ) : (
                  calendarDays.map((day: any, idx: number) => (
                    <div key={idx} className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] space-y-2">
                      <p className="text-xs font-bold text-[#C3241E]">{toChinaDateString(day.date)}</p>
                      {(day.articleList || []).map((a: any) => {
                        const cleanTitle = formatZhitiaoInlineTitle(asText(a.title), { coverPic: a.coverPic });
                        return (
                          <div
                            key={a.id}
                            onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: cleanTitle, subtitle: a.subtitle })}
                            className="p-2.5 rounded-xl bg-[#F8F7F4] hover:bg-[#FCEAEA]/40 cursor-pointer transition"
                          >
                            <p className="text-xs font-semibold text-[#1F1E1B]">{cleanTitle}</p>
                            {a.subtitle && <p className="text-[11px] text-[#76736B] mt-0.5 line-clamp-1">{a.subtitle}</p>}
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </section>
            </div>
          )
        )}

        {/* ==================== 速记闪卡 ==================== */}
        {tab === 'flashcards' && (
          <div className="space-y-4">
            {flashcards.map((fc: any) => (
              <div key={fc.id} className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
                <div className="flex gap-3.5">
                  {fc.coverPic && (
                    <img
                      src={mediaSrc(fc.coverPic)}
                      onError={(e) => handleImgError(e, fc.coverPic)}
                      referrerPolicy="no-referrer"
                      alt=""
                      className="w-20 h-24 rounded-xl object-cover shrink-0"
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <h3 className="font-serif-zt font-bold text-base">{fc.title}</h3>
                    <p className="text-xs text-[#76736B] mt-1 leading-relaxed">{fc.briefIntroduction}</p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {(fc.featuresList || []).map((f: any, i: number) => (
                        <span key={i} className="text-[11px] px-2 py-0.5 rounded-full bg-[#FBF5E6] text-[#8F6518]">
                          {f.quantity}{f.details}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 pt-2">
                  {(fc.flashCardSubjectList || []).map((sub: any) => (
                    <div
                      key={sub.id}
                      onClick={() => setSelectedFc(selectedFc?.id === sub.id ? null : sub)}
                      className="rounded-xl overflow-hidden border border-[#EBE8E0] cursor-pointer hover:border-[#C3241E] transition"
                    >
                      {sub.coverPic && (
                        <img
                          src={mediaThumbSrc(sub.coverPic, 240)}
                          onError={(e) => handleImgError(e, sub.coverPic)}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          alt={sub.name}
                          className="w-full aspect-square object-cover"
                        />
                      )}
                      <p className="text-center text-[11px] font-medium py-1.5 bg-[#FAF9F6]">{sub.name}</p>
                    </div>
                  ))}
                </div>
                {selectedFc && (fc.flashCardSubjectList || []).some((s: any) => s.id === selectedFc.id) && (
                  <div className="p-3 rounded-xl bg-[#FBF8F1] border border-[#EFE7D5] text-xs text-[#6E6759] flex items-center justify-between">
                    <span>已选科目：<strong>{selectedFc.name}</strong> — 点击右侧直接按该专题搜全库素材</span>
                    <button
                      onClick={() => onOpenTarget({ kind: 'article', id: '24793', title: selectedFc.name })}
                      className="px-2.5 py-1 rounded-lg bg-[#C3241E] text-white text-[11px] cursor-pointer shrink-0"
                    >
                      看精选技法
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
