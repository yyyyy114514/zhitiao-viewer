import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, X, Flame, Database, Plus, Check, Star, Loader2, Trash2 } from 'lucide-react';
import type { ExposureMap, ReaderTarget } from '../types';
import { api } from '../lib/api';
import { asText } from '../lib/safeText';
import { clearRecentSearches, loadRecentSearches, pushRecentSearch } from '../lib/localStore';
import { filterAndRankByGrade, GRADE_META, normalizeGrade } from '../lib/gradeFilter';
import { handleImgError, mediaThumbSrc } from '../lib/mediaUrl';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';

interface Props {
  exposure: ExposureMap;
  grade: string;
  initialWord?: string;
  activeTarget: ReaderTarget | null;
  isInBasket: (kind: ReaderTarget['kind'], id: string) => boolean;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string }) => void;
  onOpenTarget: (t: ReaderTarget) => void;
}

type SearchTab = 'composite' | 'quote' | 'material' | 'fanwen' | 'post' | 'local';

const MATERIAL_CATS = [
  { label: '古今人物', word: '人物', bg: 'from-[#FDF2F2] to-[#FCE4E4]' },
  { label: '时事热点', word: '时事', bg: 'from-[#FEF8EC] to-[#FCECD2]' },
  { label: '名著影视', word: '名著', bg: 'from-[#EEF7FC] to-[#DCEEF9]' },
  { label: '名言金句', word: '金句', bg: 'from-[#F4F2FC] to-[#E8E2FA]' },
];

export const SearchPage: React.FC<Props> = ({
  exposure,
  grade,
  initialWord = '',
  activeTarget,
  isInBasket,
  onToggleBasket,
  onOpenTarget,
}) => {
  const normGrade = normalizeGrade(grade);
  const [input, setInput] = useState(initialWord);
  const [word, setWord] = useState(initialWord);
  const [tab, setTab] = useState<SearchTab>('composite');
  const [gradeOnly, setGradeOnly] = useState(false);
  const [hotList, setHotList] = useState<any[]>([]);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());

  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [modelCard, setModelCard] = useState<any>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (initialWord) {
      setInput(initialWord);
      setWord(initialWord);
    }
  }, [initialWord]);

  useEffect(() => {
    api
      .discover()
      .then((d) => setHotList(d?.searchPage?.topSearchList || []))
      .catch(() => {});
  }, []);

  const executeSearch = useCallback(async (kw: string, targetTab: SearchTab, nextPage = 1, append = false) => {
    const clean = kw.trim();
    if (!clean) return;
    setLoading(true);
    setErr('');
    try {
      let list: any[] = [];
      let tot = 0;
      let card = null;

      if (targetTab === 'local') {
        const r = await api.archiveSearch(clean, '', 24, (nextPage - 1) * 24);
        list = (r?.hits || []).map((h: any) => ({ _local: h }));
        tot = Number(r?.total || list.length);
      } else if (targetTab === 'composite') {
        const r = await api.search3(clean, 2, nextPage, 15);
        list = r?.list || [];
        card = r?.modelSourceCard || null;
        tot = Number(r?.total || list.length);
      } else if (targetTab === 'quote') {
        const r = await api.search(clean, 1, nextPage, 15);
        list = (r?.list || []).map((a: any) => ({ article: a }));
        tot = Number(r?.total || list.length);
      } else if (targetTab === 'material') {
        const r = await api.search(clean, 2, nextPage, 15);
        list = (r?.list || []).map((a: any) => ({ article: a }));
        tot = Number(r?.total || list.length);
      } else if (targetTab === 'fanwen') {
        const r = await api.fanwenSearch(clean, nextPage);
        list = r?.list || [];
        tot = Number(r?.total || list.length);
      } else if (targetTab === 'post') {
        const r = await api.postsSearch(clean, nextPage, 15);
        list = (r?.list || []).map((p: any) => ({ _post: p.paragraph || p }));
        tot = Number(r?.total || list.length);
      }

      if (!append) setModelCard(card);
      setResults((prev) => (append ? [...prev, ...list] : list));
      setTotal(tot);
      setPage(nextPage);
    } catch (e: any) {
      setErr(e?.message || '搜索暂不可用，可切换到「⚡本地秒搜」检索已归档内容');
      if (!append) setResults([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const searchSentinelRef = useInfiniteScroll({
    enabled: Boolean(word) && results.length > 0 && results.length < total,
    loading,
    onLoadMore: () => executeSearch(word, tab, page + 1, true),
    rootMargin: '460px',
  });

  useEffect(() => {
    if (word) executeSearch(word, tab, 1, false);
  }, [word, tab]);

  const submitWord = (w: string) => {
    const clean = w.trim();
    if (!clean) return;
    setInput(clean);
    setWord(clean);
    setRecent(pushRecentSearch(clean));
  };

  const visibleResults = useMemo(() => {
    if (!gradeOnly || normGrade === 'all') return results;
    return filterAndRankByGrade(results, normGrade, (item: any) => {
      if (item._local) return `${item._local.title || ''} ${item._local.subtitle || ''} ${item._local.category || ''}`;
      if (item.topic) return `${item.topic.tags || ''} ${item.topic.topic || ''}`;
      if (item._post || item.paragraph) {
        const p = item._post || item.paragraph;
        return `${p?.conception || ''} ${p?.content || ''}`;
      }
      const a = item.article || item;
      return `${a?.title || ''} ${a?.subtitle || ''} ${a?.categoryName || ''}`;
    });
  }, [results, gradeOnly, normGrade]);

  return (
    <div className="px-4 pt-3 pb-20 md:pb-8 space-y-4">
      {/* Search Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitWord(input);
        }}
        className="flex items-center gap-2"
      >
        <div className="flex-1 min-w-0 flex items-center gap-2 bg-white rounded-full px-4 py-2.5 border border-[#EBE8E0] focus-within:border-[#C3241E]">
          <Search className="w-4 h-4 text-[#8C887E] shrink-0" />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="搜真题、人物、时事、名言金句、练笔..."
            className="flex-1 min-w-0 text-sm bg-transparent focus:outline-none"
          />
          {input && (
            <button
              type="button"
              onClick={() => { setInput(''); setWord(''); setResults([]); }}
              className="text-[#9A968C] hover:text-[#1F1E1B] cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <button
          type="submit"
          className="px-4 py-2.5 rounded-full bg-[#C3241E] text-white text-sm font-medium hover:bg-[#A81D18] cursor-pointer shrink-0 whitespace-nowrap"
        >
          搜索
        </button>
      </form>

      {/* Landing State (Grade Quick Words + Hot Search + Material Tiles + Recent) */}
      {!word ? (
        <div className="space-y-5">
          {/* Grade Quick Words */}
          <section>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-bold text-[#76736B]">{GRADE_META[normGrade].label}常用热词</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              {GRADE_META[normGrade].quickWords.map((qw) => (
                <button
                  key={qw}
                  onClick={() => submitWord(qw)}
                  className="px-3 py-1 rounded-full bg-[#FCEAEA]/70 border border-[#F5D6D5] text-xs font-medium text-[#A41E19] hover:bg-[#FCEAEA] cursor-pointer whitespace-nowrap"
                >
                  {qw}
                </button>
              ))}
            </div>
          </section>
          {recent.length > 0 && (
            <section>
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-xs font-bold text-[#76736B]">最近搜索</h2>
                <button
                  onClick={() => setRecent(clearRecentSearches())}
                  className="text-[11px] text-[#9A968C] hover:text-[#C3241E] flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> 清空
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recent.map((w) => (
                  <button
                    key={w}
                    onClick={() => submitWord(w)}
                    className="px-3 py-1 rounded-full bg-white border border-[#EBE8E0] text-xs text-[#4A4842] hover:border-[#C3241E] cursor-pointer"
                  >
                    {w}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Trending Searches */}
          {hotList.length > 0 && (
            <section className="rounded-2xl bg-gradient-to-b from-[#FDF4F3] to-white border border-[#F4E3E1] p-4 space-y-3">
              <div className="flex items-center gap-1.5 font-serif-zt font-bold text-base">
                <Flame className="w-4 h-4 text-[#C3241E]" />
                <span>纸条热搜</span>
              </div>
              <div className="divide-y divide-[#F6ECEA]">
                {hotList.slice(0, 8).map((item: any, idx: number) => (
                  <div
                    key={item.id || idx}
                    onClick={() =>
                      item.id
                        ? onOpenTarget({ kind: 'article', id: String(item.id), title: item.title, subtitle: item.subtitle })
                        : submitWord(item.title)
                    }
                    className="py-2.5 flex items-start gap-3 cursor-pointer group"
                  >
                    <span className={`font-serif-zt font-bold text-sm w-4 text-center mt-0.5 ${idx < 3 ? 'text-[#C3241E]' : 'text-[#9A968C]'}`}>
                      {idx + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-[#1F1E1B] group-hover:text-[#C3241E] line-clamp-1">{item.title}</p>
                      {item.subtitle && <p className="text-xs text-[#8C887E] line-clamp-1 mt-0.5">{item.subtitle}</p>}
                    </div>
                    {item.tag === 2 ? (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#C3241E] text-white shrink-0">新</span>
                    ) : (
                      <Flame className="w-3.5 h-3.5 text-[#E54D42] shrink-0 mt-1" />
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 素材分类 2-Col Visual Tiles */}
          <section>
            <h2 className="font-serif-zt font-bold text-sm mb-2.5">素材分类速查</h2>
            <div className="grid grid-cols-2 gap-2.5">
              {MATERIAL_CATS.map((mc) => (
                <button
                  key={mc.label}
                  onClick={() => submitWord(mc.word)}
                  className={`p-4 rounded-2xl bg-gradient-to-br ${mc.bg} border border-black/5 text-left font-serif-zt font-bold text-base text-[#1F1E1B] hover:shadow-xs cursor-pointer transition`}
                >
                  {mc.label}
                </button>
              ))}
            </div>
          </section>
        </div>
      ) : (
        /* Search Results State */
        <div className="space-y-3.5">
          <div className="flex items-center gap-2 flex-wrap pb-1">
            {([
              ['composite', '综合'],
              ['quote', '短句'],
              ['material', '素材'],
              ['fanwen', '范文'],
              ['post', '练笔'],
              ...(exposure.local_archive_search ? [['local', '⚡本地秒搜'] as const] : []),
            ] as Array<[SearchTab, string]>).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`shrink-0 whitespace-nowrap px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  tab === k ? 'bg-[#FCEAEA] text-[#C3241E]' : 'bg-white border border-[#EBE8E0] text-[#6E6B64]'
                }`}
              >
                {label}
              </button>
            ))}
            {normGrade !== 'all' && (
              <button
                onClick={() => setGradeOnly((v) => !v)}
                className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition border ${
                  gradeOnly ? 'bg-[#1F1E1B] text-white border-[#1F1E1B]' : 'bg-white border-[#EBE8E0] text-[#6E6B64]'
                }`}
              >
                {gradeOnly ? `✓ 仅看${GRADE_META[normGrade].label}优先` : `按${GRADE_META[normGrade].label}优先`}
              </button>
            )}
          </div>

          {err && (
            <div className="bg-white rounded-2xl p-4 border border-[#F4D3D2] text-xs text-[#C3241E] flex items-center justify-between gap-2">
              <span className="min-w-0">{err}</span>
              {tab !== 'local' && exposure.local_archive_search && (
                <button onClick={() => setTab('local')} className="px-3 py-1 rounded-full bg-[#C3241E] text-white shrink-0 whitespace-nowrap cursor-pointer">
                  切换本地秒搜
                </button>
              )}
            </div>
          )}

          {loading && visibleResults.length === 0 ? (
            <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" /></div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {/* Featured Model Source Card */}
              {modelCard && tab === 'composite' && (
                <div
                  onClick={() => setTab('fanwen')}
                  className="rounded-2xl p-4 bg-gradient-to-br from-[#D8EFE8] to-[#B7DFD3] border border-[#A5D4C6] flex flex-col justify-end min-h-[150px] cursor-pointer"
                >
                  <p className="font-serif-zt font-bold text-lg text-[#154A3E]">{asText(modelCard.title, word)}</p>
                  <p className="text-xs text-[#2B6E5E] mt-1">{asText(modelCard.subtitle, '所有范文')} →</p>
                </div>
              )}

              {visibleResults.map((item: any, idx: number) => {
                // Exam Topic card (returned by /api/v1/fanwen/search)
                if (item.topic && item.topic.id) {
                  const t = item.topic;
                  const inB = isInBasket('topic', String(t.id));
                  return (
                    <div
                      key={`top-${t.id}-${idx}`}
                      onClick={() => onOpenTarget({ kind: 'topic', id: String(t.id), title: `作文题 · ${asText(t.tags, String(t.id))}` })}
                      className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#1D7FA8]/50 flex flex-col cursor-pointer transition"
                    >
                      <span className="self-start text-[10px] px-2 py-0.5 rounded bg-[#E8F4FA] text-[#1D7FA8] font-medium mb-2 whitespace-nowrap max-w-full truncate">
                        {asText(t.tags, '作文真题')}
                      </span>
                      <p className="font-serif-zt text-xs leading-relaxed text-[#1F1E1B] line-clamp-5 whitespace-pre-line">
                        {asText(t.topic)}
                      </p>
                      <div className="mt-auto pt-2.5 flex items-center justify-between gap-1 text-[11px] text-[#8C887E]">
                        <span className="truncate">含 {t.exampleNum || 1} 篇范文</span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBasket({ kind: 'topic', id: String(t.id), title: `作文题 · ${asText(t.tags, String(t.id))}`, subtitle: asText(t.topic).slice(0, 60) });
                          }}
                          className={`p-1 rounded-full cursor-pointer shrink-0 ${inB ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666]'}`}
                        >
                          {inB ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        </button>
                      </div>
                    </div>
                  );
                }
                // Local SQLite hit
                if (item._local) {
                  const h = item._local;
                  const kind = (h.kind || 'article') as ReaderTarget['kind'];
                  const inB = isInBasket(kind, String(h.item_id));
                  return (
                    <div
                      key={`loc-${h.doc_key}-${idx}`}
                      onClick={() => onOpenTarget({ kind, id: String(h.item_id), title: h.title, subtitle: h.subtitle, coverPic: h.cover_pic })}
                      className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#C3241E]/50 flex flex-col cursor-pointer transition"
                    >
                      <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
                        <span className="inline-flex items-center gap-0.5 shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">
                          <Database className="w-2.5 h-2.5 shrink-0" /> 本地离线
                        </span>
                        <span className="text-[10px] text-[#8C887E] whitespace-nowrap shrink-0">{kind === 'post' ? '练笔' : kind === 'topic' ? '作文题' : '文章'}</span>
                      </div>
                      <h3 className="font-serif-zt font-bold text-sm leading-snug line-clamp-2">{h.title}</h3>
                      {h.snippet && <p className="text-xs text-[#76736B] mt-1.5 line-clamp-3 leading-relaxed">{h.snippet}</p>}
                      <div className="mt-auto pt-2 flex justify-end">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBasket({ kind, id: String(h.item_id), title: h.title, subtitle: h.subtitle, coverPic: h.cover_pic });
                          }}
                          className={`p-1 rounded-full cursor-pointer ${inB ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666]'}`}
                        >
                          {inB ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        </button>
                      </div>
                    </div>
                  );
                }

                // Community Post card
                if (item._post || item.paragraph) {
                  const p = item._post || item.paragraph;
                  if (!p?.id) return null;
                  const title = p.conception || p.title || `${p.showName || '练笔'}的作品`;
                  const body = String(p.content || p.htmlContent || '').replace(/<[^>]+>/g, '');
                  const inB = isInBasket('post', String(p.id));
                  return (
                    <div
                      key={`post-${p.id}-${idx}`}
                      onClick={() => onOpenTarget({ kind: 'post', id: String(p.id), title })}
                      className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#C3241E]/40 flex flex-col cursor-pointer transition"
                    >
                      <h3 className="font-serif-zt font-bold text-sm leading-snug line-clamp-2 text-[#1F1E1B]">{title}</h3>
                      <p className="mt-1.5 text-xs text-[#76736B] line-clamp-4 leading-relaxed">{body}</p>
                      <div className="mt-auto pt-3 flex items-center justify-between text-[11px] text-[#8C887E]">
                        <span className="truncate max-w-[90px]">{asText(p.showName || p.author, '匿名')}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="flex items-center gap-0.5"><Star className="w-3 h-3 text-[#D3AF66]" /> {p.collectCount || p.praiseCount || 0}</span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBasket({ kind: 'post', id: String(p.id), title, subtitle: p.showName });
                            }}
                            className={`p-1 rounded-full cursor-pointer ${inB ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666]'}`}
                          >
                            {inB ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }

                // Article / Quote card
                const a = item.article || item;
                if (!a?.id) return null;
                const cleanTitle = String(a.title || '').replace(/\|/g, '\n');
                const active = activeTarget?.kind === 'article' && activeTarget.id === String(a.id);
                const inB = isInBasket('article', String(a.id));
                return (
                  <div
                    key={`art-${a.id}-${idx}`}
                    onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: cleanTitle.replace(/\n/g, ' '), subtitle: a.subtitle, coverPic: a.coverPic })}
                    className={`bg-white rounded-2xl overflow-hidden border flex flex-col cursor-pointer transition ${
                      active ? 'border-[#C3241E]' : 'border-[#EBE8E0] hover:border-[#D5CFC0]'
                    }`}
                  >
                    {a.coverPic && (
                      <div className="aspect-[4/3] bg-[#F2F0EA] overflow-hidden">
                        <img
                          src={mediaThumbSrc(a.coverPic, 420)}
                          onError={(e) => handleImgError(e, a.coverPic)}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="p-3 flex-1 flex flex-col">
                      <h3 className="font-serif-zt font-bold text-[13px] leading-snug text-[#1F1E1B] line-clamp-4 whitespace-pre-line">
                        {cleanTitle}
                      </h3>
                      {asText(a.author) && !a.coverPic && <p className="text-[11px] text-[#8C887E] mt-2 text-right font-serif-zt">—— {asText(a.author)}</p>}
                      <div className="mt-auto pt-2.5 flex items-center justify-between gap-1.5 text-[11px] text-[#9A968C]">
                        <span className="px-1.5 py-0.5 rounded bg-[#F4F2EC] text-[#6E6B64] text-[10px] whitespace-nowrap truncate max-w-[88px]">
                          {asText(a.primaryHomeContentCategory || a.categoryName, '素材')}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {a.concernCount ? <span className="whitespace-nowrap">★ {a.concernCount >= 10000 ? (a.concernCount / 10000).toFixed(1) + '万' : a.concernCount}</span> : null}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBasket({ kind: 'article', id: String(a.id), title: cleanTitle.replace(/\n/g, ' '), subtitle: a.subtitle, coverPic: a.coverPic });
                            }}
                            className={`p-1 rounded-full cursor-pointer shrink-0 ${inB ? 'bg-[#1F1E1B] text-[#D3AF66]' : 'bg-[#F2F0EA] text-[#666]'}`}
                          >
                            {inB ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {results.length > 0 && results.length < total && (
            <div ref={searchSentinelRef}>
              <button
                onClick={() => executeSearch(word, tab, page + 1, true)}
                disabled={loading}
                className="w-full py-2.5 rounded-xl bg-white border border-[#EBE8E0] text-xs text-[#5E5B54] hover:border-[#C3241E] cursor-pointer"
              >
                {loading ? '加载中...' : `加载更多（已显示 ${results.length} / ${total}）`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
