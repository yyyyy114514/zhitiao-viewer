import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  X,
  Flame,
  Database,
  Plus,
  Check,
  Star,
  Loader2,
  Trash2,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Bookmark,
  Sparkles,
  FileText,
  Headphones,
  Image as ImageIcon,
  Layers,
  ShoppingBag,
} from 'lucide-react';
import type {
  AdvancedSearchField,
  AdvancedSearchHit,
  AdvancedSearchKind,
  AdvancedSearchParams,
  AdvancedSearchSort,
  AdvancedSearchSource,
  ExposureMap,
  ReaderTarget,
  SavedSearchPreset,
  SearchFacetsResponse,
} from '../types';
import { api } from '../lib/api';
import { asText } from '../lib/safeText';
import {
  clearRecentSearches,
  deleteSearchPreset,
  loadRecentSearches,
  loadSearchPresets,
  pushRecentSearch,
  saveSearchPreset,
} from '../lib/localStore';
import { filterAndRankByGrade, GRADE_META, normalizeGrade, toChinaDateString } from '../lib/gradeFilter';
import { handleImgError, mediaThumbSrc } from '../lib/mediaUrl';
import { parseZhitiaoTitle } from '../lib/quoteFormat';
import { useInfiniteScroll } from '../lib/useInfiniteScroll';

interface Props {
  exposure: ExposureMap;
  grade: string;
  initialWord?: string;
  activeTarget: ReaderTarget | null;
  isInBasket: (kind: ReaderTarget['kind'], id: string) => boolean;
  onToggleBasket: (item: { kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => void;
  onBatchAddBasket?: (items: Array<{ kind: ReaderTarget['kind']; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }>, label?: string) => void;
  onOpenTarget: (t: ReaderTarget) => void;
  metered?: boolean;
  unlockedKeys?: Set<string>;
}

type SearchTab = 'composite' | 'quote' | 'material' | 'fanwen' | 'post' | 'local';

const MATERIAL_CATS = [
  { label: '古今人物', word: '人物', bg: 'from-[#FDF2F2] to-[#FCE4E4]' },
  { label: '时事热点', word: '时事', bg: 'from-[#FEF8EC] to-[#FCECD2]' },
  { label: '名著影视', word: '名著', bg: 'from-[#EEF7FC] to-[#DCEEF9]' },
  { label: '名言金句', word: '金句', bg: 'from-[#F4F2FC] to-[#E8E2FA]' },
];

const KIND_OPTIONS: Array<{ id: AdvancedSearchKind; label: string }> = [
  { id: 'article', label: '深度长文/素材' },
  { id: 'quote', label: '名言金句' },
  { id: 'fanwen', label: '高分范文' },
  { id: 'topic', label: '历年真题' },
  { id: 'post', label: '练笔佳作' },
];

const FIELD_OPTIONS: Array<{ id: AdvancedSearchField; label: string }> = [
  { id: 'title', label: '标题/金句' },
  { id: 'subtitle', label: '副标题' },
  { id: 'content', label: '正文/解析' },
  { id: 'author', label: '作者/出处' },
  { id: 'category', label: '分类/标签' },
  { id: 'id', label: '内容ID' },
];

const GRADE_OPTIONS: Array<{ id: '2' | '1' | '3'; label: string }> = [
  { id: '2', label: '高中/高考' },
  { id: '1', label: '初中/中考' },
  { id: '3', label: '小学/小升初' },
];

const GENRE_OPTIONS = ['议论文', '记叙文', '散文', '书信', '演讲稿', '材料作文', '命题作文'];

const CORE_CATEGORIES = [
  '素材',
  '技法',
  '真题解析',
  '范文',
  '时事',
  '人物',
  '思辨',
  '成长',
  '文化',
  '青春',
  '家国',
  '科技',
  '自然',
  '名著',
];

const QUICK_YEARS = ['2026', '2025', '2024', '2023', '2022', '2021'];
const QUICK_REGIONS = ['全国', '新课标', '北京', '上海', '广东', '江苏', '浙江', '山东', '四川'];

const WORD_PRESETS: Array<{ label: string; min: number | ''; max: number | '' }> = [
  { label: '不限', min: '', max: '' },
  { label: '<200字 短句', min: '', max: 200 },
  { label: '200~800字', min: 200, max: 800 },
  { label: '800~1200字 考场文', min: 800, max: 1200 },
  { label: '1200字+ 深度', min: 1200, max: '' },
];

const HOT_PRESETS: Array<{ label: string; val: number | '' }> = [
  { label: '不限', val: '' },
  { label: '≥100', val: 100 },
  { label: '≥500', val: 500 },
  { label: '≥2000', val: 2000 },
  { label: '≥1万', val: 10000 },
];

const SORT_OPTIONS: Array<{ id: AdvancedSearchSort; label: string }> = [
  { id: 'relevance', label: '综合相关度' },
  { id: 'newest', label: '最新发布' },
  { id: 'oldest', label: '最早发布' },
  { id: 'hot_desc', label: '热度最高' },
  { id: 'words_desc', label: '字数最多' },
  { id: 'words_asc', label: '字数最少' },
  { id: 'archived_desc', label: '最近归档' },
];

const DEFAULT_ADV: AdvancedSearchParams = {
  q: '',
  logic: 'and',
  mustWords: '',
  anyWords: '',
  exactPhrase: '',
  excludeWords: '',
  regex: '',
  fields: [],
  source: 'hybrid',
  kinds: [],
  grades: [],
  strictGrade: false,
  categories: [],
  genres: [],
  author: '',
  examYear: '',
  region: '',
  dateFrom: '',
  dateTo: '',
  minWords: '',
  maxWords: '',
  minHot: '',
  hasCover: false,
  hasImages: false,
  hasNotes: false,
  hasAudio: false,
  archivedOnly: false,
  quotePipeOnly: false,
  sort: 'relevance',
};

const INLINE_OPERATOR_RE =
  /(?:^|\s)(?:[-!+]\S+|(?:title|标题|body|正文|content|author|作者|tag|cat|分类|year|年份|region|地区|id)[:：]\S+|OR|\|)|["“][^"”]+["”]/i;

function countActiveAdvancedFilters(p: AdvancedSearchParams): number {
  let n = 0;
  if (p.logic === 'or') n++;
  if (p.mustWords?.trim()) n++;
  if (p.anyWords?.trim()) n++;
  if (p.exactPhrase?.trim()) n++;
  if (p.excludeWords?.trim()) n++;
  if (p.regex?.trim()) n++;
  if (p.fields && p.fields.length > 0 && p.fields.length < FIELD_OPTIONS.length) n++;
  if (p.source && p.source !== 'hybrid') n++;
  if (p.kinds && p.kinds.length > 0) n++;
  if (p.grades && p.grades.length > 0) n++;
  if (p.strictGrade) n++;
  if (p.categories && p.categories.length > 0) n++;
  if (p.genres && p.genres.length > 0) n++;
  if (p.author?.trim()) n++;
  if (p.examYear?.trim()) n++;
  if (p.region?.trim()) n++;
  if (p.dateFrom?.trim() || p.dateTo?.trim()) n++;
  if ((p.minWords !== '' && Number(p.minWords) > 0) || (p.maxWords !== '' && Number(p.maxWords) > 0)) n++;
  if (p.minHot !== '' && Number(p.minHot) > 0) n++;
  if (p.hasCover) n++;
  if (p.hasImages) n++;
  if (p.hasNotes) n++;
  if (p.hasAudio) n++;
  if (p.archivedOnly) n++;
  if (p.quotePipeOnly) n++;
  if (p.sort && p.sort !== 'relevance') n++;
  return n;
}

function toggleInArray<T>(arr: T[] | undefined, val: T): T[] {
  const list = arr || [];
  return list.includes(val) ? list.filter((x) => x !== val) : [...list, val];
}

function daysAgoDateStr(days: number): string {
  return toChinaDateString(Date.now() - days * 86400 * 1000);
}

export const SearchPage: React.FC<Props> = ({
  exposure,
  grade,
  initialWord = '',
  activeTarget,
  isInBasket,
  onToggleBasket,
  onBatchAddBasket,
  onOpenTarget,
  metered = false,
  unlockedKeys,
}) => {
  const normGrade = normalizeGrade(grade);
  const [input, setInput] = useState(initialWord);
  const [word, setWord] = useState(initialWord);
  const [tab, setTab] = useState<SearchTab>('composite');
  const [gradeOnly, setGradeOnly] = useState(false);
  const [hotList, setHotList] = useState<any[]>([]);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());

  // Quick search state
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [modelCard, setModelCard] = useState<any>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState('');

  // Advanced Search workbench state
  const [showAdvPanel, setShowAdvPanel] = useState(false);
  const [showRegexRow, setShowRegexRow] = useState(false);
  const [advMode, setAdvMode] = useState(false);
  const [adv, setAdv] = useState<AdvancedSearchParams>({ ...DEFAULT_ADV });
  const [customCatInput, setCustomCatInput] = useState('');
  const [facets, setFacets] = useState<SearchFacetsResponse | null>(null);
  const [presets, setPresets] = useState<SavedSearchPreset[]>(() => loadSearchPresets());
  const [presetName, setPresetName] = useState('');
  const [showSavePreset, setShowSavePreset] = useState(false);

  // Advanced search results state
  const [advLoading, setAdvLoading] = useState(false);
  const [advResults, setAdvResults] = useState<AdvancedSearchHit[]>([]);
  const [advTotal, setAdvTotal] = useState(0);
  const [advPage, setAdvPage] = useState(1);
  const [advHasMore, setAdvHasMore] = useState(false);
  const [advMeta, setAdvMeta] = useState<{ took: number; sourceUsed: AdvancedSearchSource; seedWord: string } | null>(null);
  const [advErr, setAdvErr] = useState('');
  const quickSeqRef = useRef(0);
  const advSeqRef = useRef(0);
  const committedAdvRef = useRef<AdvancedSearchParams>({ ...DEFAULT_ADV });

  const activeFilterCount = useMemo(() => countActiveAdvancedFilters(adv), [adv]);

  useEffect(() => {
    if (initialWord) {
      setInput(initialWord);
      setWord(initialWord);
      setAdvMode(false);
    }
  }, [initialWord]);

  useEffect(() => {
    api
      .discover()
      .then((d) => setHotList(d?.searchPage?.topSearchList || []))
      .catch(() => {});
    api
      .searchFacets()
      .then((f) => setFacets(f))
      .catch(() => {});
  }, []);

  const executeQuickSearch = useCallback(async (kw: string, targetTab: SearchTab, nextPage = 1, append = false) => {
    const clean = kw.trim();
    if (!clean) return;
    const seq = ++quickSeqRef.current;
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

      if (seq !== quickSeqRef.current) return;
      if (!append) setModelCard(card);
      setResults((prev) => (append ? [...prev, ...list] : list));
      setTotal(tot);
      setPage(nextPage);
    } catch (e: any) {
      if (seq !== quickSeqRef.current) return;
      setErr(e?.message || '搜索暂不可用，可切换到「⚡本地秒搜」检索已归档内容');
      if (!append) setResults([]);
    } finally {
      if (seq === quickSeqRef.current) setLoading(false);
    }
  }, []);

  const executeAdvancedSearch = useCallback(
    async (params: AdvancedSearchParams, nextPage = 1, append = false) => {
      const seq = ++advSeqRef.current;
      if (!append) committedAdvRef.current = { ...params };
      setAdvMode(true);
      setAdvLoading(true);
      setAdvErr('');
      try {
        const payload: AdvancedSearchParams = {
          ...params,
          page: nextPage,
          size: 24,
        };
        const r = await api.advancedSearch(payload);
        if (seq !== advSeqRef.current) return;
        setAdvResults((prev) => (append ? [...prev, ...(r.list || [])] : r.list || []));
        setAdvTotal(Number(r.total || 0));
        setAdvPage(nextPage);
        setAdvHasMore(Boolean(r.hasMore));
        setAdvMeta({ took: r.took || 0, sourceUsed: r.sourceUsed, seedWord: r.seedWord || '' });
      } catch (e: any) {
        if (seq !== advSeqRef.current) return;
        setAdvErr(e?.message || '高级搜索失败，请检查筛选条件或切换「仅本地离线归档」重试');
        if (!append) setAdvResults([]);
      } finally {
        if (seq === advSeqRef.current) setAdvLoading(false);
      }
    },
    []
  );

  const searchSentinelRef = useInfiniteScroll({
    enabled: !advMode && Boolean(word) && results.length > 0 && results.length < total,
    loading,
    onLoadMore: () => executeQuickSearch(word, tab, page + 1, true),
    rootMargin: '460px',
  });

  const advSentinelRef = useInfiniteScroll({
    enabled: advMode && advHasMore && advResults.length > 0,
    loading: advLoading,
    onLoadMore: () => executeAdvancedSearch(committedAdvRef.current, advPage + 1, true),
    rootMargin: '460px',
  });

  useEffect(() => {
    if (!advMode && word) executeQuickSearch(word, tab, 1, false);
  }, [advMode, word, tab, executeQuickSearch]);

  const submitWord = (w: string) => {
    const clean = w.trim();
    const useAdv = activeFilterCount > 0 || showAdvPanel || INLINE_OPERATOR_RE.test(clean);
    setInput(clean);
    if (clean) setRecent(pushRecentSearch(clean));
    if (useAdv) {
      const nextParams = { ...adv, q: clean };
      setAdv(nextParams);
      setShowAdvPanel(false);
      executeAdvancedSearch(nextParams, 1, false);
    } else if (clean) {
      setAdvMode(false);
      setWord(clean);
    }
  };

  const resetAllAdvanced = () => {
    const fresh = { ...DEFAULT_ADV };
    setAdv(fresh);
    setAdvMode(false);
    setAdvResults([]);
    setAdvTotal(0);
    setAdvMeta(null);
    setAdvErr('');
    if (!input.trim()) {
      setWord('');
      setResults([]);
    }
  };

  const updateAndRunIfActive = (patch: Partial<AdvancedSearchParams>, rerunNow = false) => {
    const next = { ...adv, ...patch, q: input };
    setAdv(next);
    if (rerunNow || advMode) {
      executeAdvancedSearch(next, 1, false);
    }
  };

  const mergedCategoryChips = useMemo(() => {
    const seen = new Set<string>(CORE_CATEGORIES);
    const dynamic = (facets?.topCategories || [])
      .map((c) => c.name)
      .filter((name) => {
        if (!name || seen.has(name)) return false;
        seen.add(name);
        return true;
      });
    return [...CORE_CATEGORIES, ...dynamic].slice(0, 26);
  }, [facets]);

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (adv.source && adv.source !== 'hybrid') {
      chips.push({
        key: 'source',
        label: adv.source === 'local' ? '仅本地归档' : '仅云端全站',
        clear: () => updateAndRunIfActive({ source: 'hybrid' }, true),
      });
    }
    if (adv.logic === 'or') {
      chips.push({
        key: 'logic',
        label: '逻辑: 任一词(OR)',
        clear: () => updateAndRunIfActive({ logic: 'and' }, true),
      });
    }
    if (adv.mustWords?.trim()) {
      chips.push({
        key: 'must',
        label: `必含: ${adv.mustWords.trim()}`,
        clear: () => updateAndRunIfActive({ mustWords: '' }, true),
      });
    }
    if (adv.anyWords?.trim()) {
      chips.push({
        key: 'any',
        label: `任一: ${adv.anyWords.trim()}`,
        clear: () => updateAndRunIfActive({ anyWords: '' }, true),
      });
    }
    if (adv.exactPhrase?.trim()) {
      chips.push({
        key: 'exact',
        label: `短语: “${adv.exactPhrase.trim()}”`,
        clear: () => updateAndRunIfActive({ exactPhrase: '' }, true),
      });
    }
    if (adv.excludeWords?.trim()) {
      chips.push({
        key: 'excl',
        label: `排除: -${adv.excludeWords.trim()}`,
        clear: () => updateAndRunIfActive({ excludeWords: '' }, true),
      });
    }
    if (adv.regex?.trim()) {
      chips.push({
        key: 'regex',
        label: `正则: /${adv.regex.trim()}/`,
        clear: () => updateAndRunIfActive({ regex: '' }, true),
      });
    }
    if (adv.fields && adv.fields.length > 0 && adv.fields.length < FIELD_OPTIONS.length) {
      const names = adv.fields.map((f) => FIELD_OPTIONS.find((o) => o.id === f)?.label || f).join('+');
      chips.push({
        key: 'fields',
        label: `字段: ${names}`,
        clear: () => updateAndRunIfActive({ fields: [] }, true),
      });
    }
    for (const k of adv.kinds || []) {
      const lbl = KIND_OPTIONS.find((o) => o.id === k)?.label || k;
      chips.push({
        key: `kind-${k}`,
        label: `类型: ${lbl}`,
        clear: () => updateAndRunIfActive({ kinds: (adv.kinds || []).filter((x) => x !== k) }, true),
      });
    }
    for (const g of adv.grades || []) {
      const lbl = GRADE_OPTIONS.find((o) => o.id === g)?.label || g;
      chips.push({
        key: `grade-${g}`,
        label: `学段: ${lbl}`,
        clear: () => updateAndRunIfActive({ grades: (adv.grades || []).filter((x) => x !== g) }, true),
      });
    }
    if (adv.strictGrade) {
      chips.push({
        key: 'strictGrade',
        label: '严格学段',
        clear: () => updateAndRunIfActive({ strictGrade: false }, true),
      });
    }
    for (const c of adv.categories || []) {
      chips.push({
        key: `cat-${c}`,
        label: `分类: ${c}`,
        clear: () => updateAndRunIfActive({ categories: (adv.categories || []).filter((x) => x !== c) }, true),
      });
    }
    for (const g of adv.genres || []) {
      chips.push({
        key: `genre-${g}`,
        label: `文体: ${g}`,
        clear: () => updateAndRunIfActive({ genres: (adv.genres || []).filter((x) => x !== g) }, true),
      });
    }
    if (adv.author?.trim()) {
      chips.push({
        key: 'author',
        label: `作者: ${adv.author.trim()}`,
        clear: () => updateAndRunIfActive({ author: '' }, true),
      });
    }
    if (adv.examYear?.trim()) {
      chips.push({
        key: 'year',
        label: `年份: ${adv.examYear.trim()}`,
        clear: () => updateAndRunIfActive({ examYear: '' }, true),
      });
    }
    if (adv.region?.trim()) {
      chips.push({
        key: 'region',
        label: `地区: ${adv.region.trim()}`,
        clear: () => updateAndRunIfActive({ region: '' }, true),
      });
    }
    if (adv.dateFrom || adv.dateTo) {
      chips.push({
        key: 'date',
        label: `日期: ${adv.dateFrom || '不限'} ~ ${adv.dateTo || '至今'}`,
        clear: () => updateAndRunIfActive({ dateFrom: '', dateTo: '' }, true),
      });
    }
    if ((adv.minWords !== '' && Number(adv.minWords) > 0) || (adv.maxWords !== '' && Number(adv.maxWords) > 0)) {
      chips.push({
        key: 'words',
        label: `字数: ${adv.minWords || 0}~${adv.maxWords || '∞'}`,
        clear: () => updateAndRunIfActive({ minWords: '', maxWords: '' }, true),
      });
    }
    if (adv.minHot !== '' && Number(adv.minHot) > 0) {
      chips.push({
        key: 'hot',
        label: `热度 ≥ ${adv.minHot}`,
        clear: () => updateAndRunIfActive({ minHot: '' }, true),
      });
    }
    if (adv.hasCover) chips.push({ key: 'hasCover', label: '带封面图', clear: () => updateAndRunIfActive({ hasCover: false }, true) });
    if (adv.hasImages) chips.push({ key: 'hasImages', label: '含正文配图', clear: () => updateAndRunIfActive({ hasImages: false }, true) });
    if (adv.hasNotes) chips.push({ key: 'hasNotes', label: '含名师旁批「注」', clear: () => updateAndRunIfActive({ hasNotes: false }, true) });
    if (adv.hasAudio) chips.push({ key: 'hasAudio', label: '含原声朗读', clear: () => updateAndRunIfActive({ hasAudio: false }, true) });
    if (adv.quotePipeOnly) chips.push({ key: 'quotePipe', label: '多行金句', clear: () => updateAndRunIfActive({ quotePipeOnly: false }, true) });
    if (adv.archivedOnly) chips.push({ key: 'archivedOnly', label: '已本地归档', clear: () => updateAndRunIfActive({ archivedOnly: false }, true) });
    if (adv.sort && adv.sort !== 'relevance') {
      const lbl = SORT_OPTIONS.find((s) => s.id === adv.sort)?.label || adv.sort;
      chips.push({ key: 'sort', label: `排序: ${lbl}`, clear: () => updateAndRunIfActive({ sort: 'relevance' }, true) });
    }
    return chips;
  }, [adv, input, advMode]);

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

  const handleBatchAddAdvToBasket = () => {
    const batchItems = advResults
      .filter((h) => !isInBasket(h.kind, h.id))
      .map((h) => {
        const parsedT = parseZhitiaoTitle(h.title, { coverPic: h.coverPic, wordCount: h.wordCount });
        return {
          kind: h.kind,
          id: h.id,
          title: parsedT.inlineText || h.title,
          subtitle: h.subtitle,
          coverPic: h.coverPic,
          isQuote: Boolean(h.isQuote || (!h.coverPic && parsedT.isQuote)),
        };
      });
    if (!batchItems.length) return;
    if (onBatchAddBasket) {
      onBatchAddBasket(batchItems, '当前检索结果批量加篮');
    } else {
      for (const it of batchItems) onToggleBasket(it);
    }
  };

  const handleSavePreset = () => {
    const clean = presetName.trim();
    if (!clean) return;
    setPresets(saveSearchPreset(clean, { ...adv, q: input }));
    setPresetName('');
    setShowSavePreset(false);
  };

  const applyPreset = (p: SavedSearchPreset) => {
    const merged = { ...DEFAULT_ADV, ...p.params };
    setInput(merged.q || '');
    setAdv(merged);
    setShowRegexRow(Boolean(merged.regex));
    setShowAdvPanel(false);
    executeAdvancedSearch(merged, 1, false);
  };

  const showLanding = !advMode && !word;

  return (
    <div className="px-4 pt-3 pb-20 md:pb-8 space-y-4">
      {/* Main Search Bar + Advanced Search Toggle */}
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
            placeholder='搜真题/素材/金句，支持 "短语" -排除 author:苏轼 tag:思辨...'
            className="flex-1 min-w-0 text-sm bg-transparent focus:outline-none"
          />
          {input && (
            <button
              type="button"
              onClick={() => {
                setInput('');
                setWord('');
                setResults([]);
                if (advMode) {
                  if (activeFilterCount === 0) {
                    setAdvMode(false);
                    setAdvResults([]);
                    setAdv({ ...adv, q: '' });
                  } else {
                    const nextAdv = { ...adv, q: '' };
                    setAdv(nextAdv);
                    executeAdvancedSearch(nextAdv, 1, false);
                  }
                }
              }}
              className="text-[#9A968C] hover:text-[#1F1E1B] cursor-pointer shrink-0"
              aria-label="清空搜索框"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          data-tour="search-advanced-btn"
          onClick={() => setShowAdvPanel((v) => !v)}
          className={`px-3.5 py-2.5 rounded-full text-xs font-medium flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap border transition ${
            showAdvPanel || activeFilterCount > 0 || advMode
              ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F4C7C5]'
              : 'bg-white text-[#4A4842] border-[#EBE8E0] hover:border-[#C3241E]/50'
          }`}
          title="展开/收起高级多维复杂限定面板"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span>高级搜索</span>
          {activeFilterCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#C3241E] text-white text-[10px] font-bold">
              {activeFilterCount}
            </span>
          )}
          {showAdvPanel ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
        </button>
        <button
          type="submit"
          className="px-4 py-2.5 rounded-full bg-[#C3241E] text-white text-sm font-medium hover:bg-[#A81D18] cursor-pointer shrink-0 whitespace-nowrap"
        >
          搜索
        </button>
      </form>

      {/* Collapsible Comprehensive Advanced Search Workbench */}
      {showAdvPanel && (
        <section data-tour="search-advanced-panel" className="rounded-2xl bg-white border border-[#E7E2D6] shadow-xs p-4 space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap border-b border-[#F2EFE8] pb-3">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#C3241E] shrink-0" />
              <h2 className="font-serif-zt font-bold text-sm text-[#1F1E1B]">高级多维复杂限定检索</h2>
              {facets && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#F5F3EE] text-[#76736B] whitespace-nowrap">
                  本地归档 {facets.totalDocs} 篇可 0ms 纯条件精筛
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setShowSavePreset((v) => !v)}
                className="px-2.5 py-1 rounded-full bg-[#F5F3EE] hover:bg-[#ECE8DF] text-[#4A4842] flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Bookmark className="w-3 h-3" /> 保存条件预设
              </button>
              <button
                type="button"
                onClick={resetAllAdvanced}
                className="px-2.5 py-1 rounded-full bg-[#F5F3EE] hover:bg-[#FCEAEA] hover:text-[#C3241E] text-[#6E6B64] flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" /> 重置全部
              </button>
            </div>
          </div>

          {/* Save Preset inline bar + existing saved presets */}
          {(showSavePreset || presets.length > 0) && (
            <div className="rounded-xl bg-[#FAF8F3] border border-[#EFEAE0] p-3 space-y-2.5">
              {showSavePreset && (
                <div className="flex items-center gap-2">
                  <input
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSavePreset();
                      }
                    }}
                    placeholder="给当前筛选组合起个名字（如：近两年江苏中考思辨真题）"
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-white border border-[#E5E0D5] text-xs focus:outline-none focus:border-[#C3241E]"
                  />
                  <button
                    type="button"
                    onClick={handleSavePreset}
                    className="px-3 py-1.5 rounded-lg bg-[#C3241E] text-white font-medium cursor-pointer whitespace-nowrap"
                  >
                    保存预设
                  </button>
                </div>
              )}
              {presets.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-semibold text-[#76736B] mr-1">已存预设：</span>
                  {presets.map((p) => (
                    <span
                      key={p.id}
                      className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-full bg-white border border-[#E5E0D5] text-[11px] text-[#3A3832]"
                    >
                      <button
                        type="button"
                        onClick={() => applyPreset(p)}
                        className="hover:text-[#C3241E] cursor-pointer"
                      >
                        {p.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPresets(deleteSearchPreset(p.id))}
                        className="p-0.5 rounded-full text-[#9A968C] hover:text-[#C3241E] cursor-pointer"
                        aria-label="删除预设"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 1. Source & Sort */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-[#6E6B64]">检索范围（支持离线无词纯条件精筛）</label>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ['hybrid', '本地+云端联合'],
                  ['online', '仅云端全站'],
                  ...(exposure.local_archive_search ? [['local', '⚡仅本地离线归档'] as const] : []),
                ] as Array<[AdvancedSearchSource, string]>).map(([src, lbl]) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setAdv((prev) => ({ ...prev, source: src }))}
                    className={`px-2.5 py-1 rounded-full border cursor-pointer transition whitespace-nowrap ${
                      adv.source === src
                        ? 'bg-[#1F1E1B] text-white border-[#1F1E1B]'
                        : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54] hover:border-[#C3241E]/50'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-[#6E6B64]">排序方式</label>
              <div className="flex flex-wrap gap-1.5">
                {SORT_OPTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setAdv((prev) => ({ ...prev, sort: s.id }))}
                    className={`px-2.5 py-1 rounded-full border cursor-pointer transition whitespace-nowrap ${
                      adv.sort === s.id
                        ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F2C3C1] font-semibold'
                        : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54] hover:border-[#C3241E]/50'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2. Boolean Keyword Logic & Field Scope */}
          <div className="space-y-2.5 pt-2 border-t border-[#F4F1EA]">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-[11px] font-bold text-[#6E6B64]">布尔关键词逻辑限定</span>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#8C887E]">主搜索词多词关系：</span>
                {([
                  ['and', '全部包含 (AND)'],
                  ['or', '任一包含 (OR)'],
                ] as const).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAdv((prev) => ({ ...prev, logic: val }))}
                    className={`px-2 py-0.5 rounded-md border text-[11px] cursor-pointer ${
                      adv.logic === val
                        ? 'bg-[#1F1E1B] text-white border-[#1F1E1B]'
                        : 'bg-white border-[#E5E1D6] text-[#6E6B64]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#76736B] mb-1">必须全部包含（空格分隔，AND）</label>
                <input
                  value={adv.mustWords || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, mustWords: e.target.value }))}
                  placeholder="如：思辨 成长 变化"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#76736B] mb-1">包含任一同义词（空格分隔，OR）</label>
                <input
                  value={adv.anyWords || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, anyWords: e.target.value }))}
                  placeholder="如：挫折 逆境 困境 磨砺"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#76736B] mb-1">精确连续短语（原样匹配）</label>
                <input
                  value={adv.exactPhrase || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, exactPhrase: e.target.value }))}
                  placeholder="如：与自己握手言欢"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#76736B] mb-1">必须排除词（含任一即剔除，NOT）</label>
                <input
                  value={adv.excludeWords || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, excludeWords: e.target.value }))}
                  placeholder="如：征集 报到 广告"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
              </div>
            </div>

            {/* Match Fields + Optional Regex */}
            <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-[#76736B]">限定匹配字段（不选=全字段）：</span>
                {FIELD_OPTIONS.map((f) => {
                  const active = (adv.fields || []).includes(f.id);
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, fields: toggleInArray(prev.fields, f.id) }))}
                      className={`px-2 py-0.5 rounded-full border text-[11px] cursor-pointer transition ${
                        active
                          ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F2C3C1] font-medium'
                          : 'bg-white border-[#E8E4DA] text-[#6E6B64]'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setShowRegexRow((v) => !v)}
                className="text-[11px] text-[#1D7FA8] hover:underline cursor-pointer whitespace-nowrap"
              >
                {showRegexRow ? '收起正则' : '+ 正则表达式'}
              </button>
            </div>

            {showRegexRow && (
              <div>
                <input
                  value={adv.regex || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, regex: e.target.value }))}
                  placeholder="安全正则表达式（忽略大小写，如：【202[4-6].*中考】 或 《[^》]{2,8}》）"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] font-mono text-[11px] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* 3. Content Kinds, Grades, Genres, Categories */}
          <div className="space-y-3 pt-2 border-t border-[#F4F1EA]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-[#6E6B64]">内容形态（多选，不选=全部）</label>
                <div className="flex flex-wrap gap-1.5">
                  {KIND_OPTIONS.map((k) => {
                    const active = (adv.kinds || []).includes(k.id);
                    return (
                      <button
                        key={k.id}
                        type="button"
                        onClick={() => setAdv((prev) => ({ ...prev, kinds: toggleInArray(prev.kinds, k.id) }))}
                        className={`px-2.5 py-1 rounded-full border cursor-pointer transition whitespace-nowrap ${
                          active
                            ? 'bg-[#C3241E] text-white border-[#C3241E]'
                            : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54] hover:border-[#C3241E]/50'
                        }`}
                      >
                        {k.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold text-[#6E6B64]">适用学段（多选）</label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-[#76736B] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(adv.strictGrade)}
                      onChange={(e) => setAdv((prev) => ({ ...prev, strictGrade: e.target.checked }))}
                      className="accent-[#C3241E]"
                    />
                    严格限定（剔除未标学段项）
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GRADE_OPTIONS.map((g) => {
                    const active = (adv.grades || []).includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setAdv((prev) => ({ ...prev, grades: toggleInArray(prev.grades, g.id) }))}
                        className={`px-2.5 py-1 rounded-full border cursor-pointer transition whitespace-nowrap ${
                          active
                            ? 'bg-[#1F1E1B] text-white border-[#1F1E1B]'
                            : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54] hover:border-[#C3241E]/50'
                        }`}
                      >
                        {g.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Genres */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-[#6E6B64]">作文文体 / 题型（多选）</label>
              <div className="flex flex-wrap gap-1.5">
                {GENRE_OPTIONS.map((g) => {
                  const active = (adv.genres || []).includes(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, genres: toggleInArray(prev.genres, g) }))}
                      className={`px-2.5 py-1 rounded-full border cursor-pointer transition whitespace-nowrap ${
                        active
                          ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F2C3C1] font-semibold'
                          : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54]'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Categories / Themes */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[11px] font-bold text-[#6E6B64]">分类 / 主题标签（多选或自定义）</label>
                <div className="flex items-center gap-1">
                  <input
                    value={customCatInput}
                    onChange={(e) => setCustomCatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const c = customCatInput.trim();
                        if (c && !(adv.categories || []).includes(c)) {
                          setAdv((prev) => ({ ...prev, categories: [...(prev.categories || []), c] }));
                        }
                        setCustomCatInput('');
                      }
                    }}
                    placeholder="自定义标签回车添加..."
                    className="w-36 px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-[#E8E4DA] text-[11px] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {mergedCategoryChips.map((c) => {
                  const active = (adv.categories || []).includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, categories: toggleInArray(prev.categories, c) }))}
                      className={`px-2.5 py-0.5 rounded-full border text-[11px] cursor-pointer transition whitespace-nowrap ${
                        active
                          ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F2C3C1] font-semibold'
                          : 'bg-white border-[#EBE8E0] text-[#5E5B54] hover:border-[#C3241E]/40'
                      }`}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Author / Exam Year / Region */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-[#6E6B64]">作者 / 人物 / 金句出处</label>
                <input
                  value={adv.author || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, author: e.target.value }))}
                  placeholder="如：纸条君、鲁迅、人民日报"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
                {facets && facets.topAuthors.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {facets.topAuthors.slice(0, 5).map((a) => (
                      <button
                        key={a.name}
                        type="button"
                        onClick={() => setAdv((prev) => ({ ...prev, author: prev.author === a.name ? '' : a.name }))}
                        className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                          adv.author === a.name ? 'bg-[#C3241E] text-white' : 'bg-[#F4F2EC] text-[#76736B] hover:text-[#1F1E1B]'
                        }`}
                      >
                        {a.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-[#6E6B64]">考题 / 发布年份</label>
                <input
                  value={adv.examYear || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, examYear: e.target.value }))}
                  placeholder="如：2026、2025"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {QUICK_YEARS.map((y) => (
                    <button
                      key={y}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, examYear: prev.examYear === y ? '' : y }))}
                      className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                        adv.examYear === y ? 'bg-[#C3241E] text-white' : 'bg-[#F4F2EC] text-[#76736B] hover:text-[#1F1E1B]'
                      }`}
                    >
                      {y}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-[#6E6B64]">真题地区 / 卷别</label>
                <input
                  value={adv.region || ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, region: e.target.value }))}
                  placeholder="如：江苏、上海、新课标"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {QUICK_REGIONS.slice(0, 6).map((reg) => (
                    <button
                      key={reg}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, region: prev.region === reg ? '' : reg }))}
                      className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                        adv.region === reg ? 'bg-[#C3241E] text-white' : 'bg-[#F4F2EC] text-[#76736B] hover:text-[#1F1E1B]'
                      }`}
                    >
                      {reg}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 4. Numeric Intervals (Word Count, Date Range, Hot Score) & Feature Switches */}
          <div className="space-y-3 pt-2 border-t border-[#F4F1EA]">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Word Count */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-[#6E6B64]">字数区间（精确字数）</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    value={adv.minWords ?? ''}
                    onChange={(e) => setAdv((prev) => ({ ...prev, minWords: e.target.value ? Number(e.target.value) : '' }))}
                    placeholder="最少字数"
                    className="w-full px-2.5 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                  />
                  <span className="text-[#9A968C]">~</span>
                  <input
                    type="number"
                    min={0}
                    value={adv.maxWords ?? ''}
                    onChange={(e) => setAdv((prev) => ({ ...prev, maxWords: e.target.value ? Number(e.target.value) : '' }))}
                    placeholder="最多字数"
                    className="w-full px-2.5 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {WORD_PRESETS.map((wp) => {
                    const active = (adv.minWords ?? '') === wp.min && (adv.maxWords ?? '') === wp.max;
                    return (
                      <button
                        key={wp.label}
                        type="button"
                        onClick={() => setAdv((prev) => ({ ...prev, minWords: wp.min, maxWords: wp.max }))}
                        className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                          active ? 'bg-[#1F1E1B] text-white' : 'bg-[#F4F2EC] text-[#6E6B64]'
                        }`}
                      >
                        {wp.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Date Range */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-[#6E6B64]">发布 / 收录日期范围</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={adv.dateFrom || ''}
                    onChange={(e) => setAdv((prev) => ({ ...prev, dateFrom: e.target.value }))}
                    className="w-full px-2 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] text-[11px] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                  />
                  <span className="text-[#9A968C]">~</span>
                  <input
                    type="date"
                    value={adv.dateTo || ''}
                    onChange={(e) => setAdv((prev) => ({ ...prev, dateTo: e.target.value }))}
                    className="w-full px-2 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] text-[11px] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {[
                    { label: '近7天', days: 7 },
                    { label: '近30天', days: 30 },
                    { label: '近半年', days: 180 },
                    { label: '近1年', days: 365 },
                  ].map((r) => (
                    <button
                      key={r.label}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, dateFrom: daysAgoDateStr(r.days), dateTo: toChinaDateString(Date.now()) }))}
                      className="px-1.5 py-0.5 rounded text-[10px] bg-[#F4F2EC] text-[#6E6B64] hover:text-[#C3241E] cursor-pointer"
                    >
                      {r.label}
                    </button>
                  ))}
                  {(adv.dateFrom || adv.dateTo) && (
                    <button
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, dateFrom: '', dateTo: '' }))}
                      className="px-1.5 py-0.5 rounded text-[10px] bg-[#FCEAEA] text-[#C3241E] cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {/* Popularity / Min Hot */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-[#6E6B64]">最低热度（阅读 / 赞藏）</label>
                <input
                  type="number"
                  min={0}
                  value={adv.minHot ?? ''}
                  onChange={(e) => setAdv((prev) => ({ ...prev, minHot: e.target.value ? Number(e.target.value) : '' }))}
                  placeholder="不限（输入数字门槛）"
                  className="w-full px-3 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E8E4DA] focus:bg-white focus:border-[#C3241E] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1">
                  {HOT_PRESETS.map((hp) => {
                    const active = (adv.minHot ?? '') === hp.val;
                    return (
                      <button
                        key={hp.label}
                        type="button"
                        onClick={() => setAdv((prev) => ({ ...prev, minHot: hp.val }))}
                        className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                          active ? 'bg-[#1F1E1B] text-white' : 'bg-[#F4F2EC] text-[#6E6B64]'
                        }`}
                      >
                        {hp.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Feature Flags */}
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-[#6E6B64]">特殊内容特征开关</label>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ['hasCover', '带封面配图', ImageIcon],
                  ['hasImages', '正文含插图/手写图', ImageIcon],
                  ['hasNotes', '含「注」名师旁批', FileText],
                  ['hasAudio', '支持音频朗读', Headphones],
                  ['quotePipeOnly', '仅多行排版金句', Sparkles],
                  ['archivedOnly', '仅已本地离线归档', Database],
                ] as const).map(([key, label, Icon]) => {
                  const active = Boolean(adv[key]);
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAdv((prev) => ({ ...prev, [key]: !prev[key] }))}
                      className={`px-2.5 py-1 rounded-full border inline-flex items-center gap-1 cursor-pointer transition whitespace-nowrap ${
                        active
                          ? 'bg-[#FCEAEA] text-[#C3241E] border-[#F2C3C1] font-semibold'
                          : 'bg-[#FAF9F6] border-[#E8E4DA] text-[#5E5B54] hover:border-[#C3241E]/40'
                      }`}
                    >
                      <Icon className="w-3 h-3 shrink-0" />
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Syntax Cheatsheet + Submit Row */}
          <div className="pt-3 border-t border-[#F0EDE6] flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[11px] text-[#8C887E]">
              快捷语法：<code className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#4A4842]">"精确短语"</code>{' '}
              <code className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#4A4842]">-排除词</code>{' '}
              <code className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#4A4842]">author:苏轼</code>{' '}
              <code className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#4A4842]">tag:思辨</code>{' '}
              <code className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#4A4842]">id:24793</code>
            </p>
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => setShowAdvPanel(false)}
                className="px-3.5 py-1.5 rounded-full bg-[#F4F2EC] text-[#5E5B54] font-medium cursor-pointer"
              >
                收起面板
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = { ...adv, q: input };
                  setAdv(next);
                  if (input.trim()) setRecent(pushRecentSearch(input.trim()));
                  setShowAdvPanel(false);
                  executeAdvancedSearch(next, 1, false);
                }}
                className="px-4 py-1.5 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white font-semibold cursor-pointer flex items-center gap-1.5 shadow-xs"
              >
                <Search className="w-3.5 h-3.5" />
                立即执行高级检索
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Active Advanced Filter Summary Chips */}
      {activeChips.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-semibold text-[#76736B] flex items-center gap-1">
            <Layers className="w-3 h-3 text-[#C3241E]" /> 已限定：
          </span>
          {activeChips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-0.5 rounded-full bg-[#FCEAEA] text-[#A41E19] border border-[#F5D6D5] text-[11px] font-medium"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                onClick={chip.clear}
                className="p-0.5 rounded-full hover:bg-[#C3241E]/15 cursor-pointer"
                aria-label={`移除${chip.label}`}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={resetAllAdvanced}
            className="text-[11px] text-[#8C887E] hover:text-[#C3241E] underline cursor-pointer ml-1"
          >
            清空全部条件
          </button>
        </div>
      )}

      {/* Landing State (Grade Quick Words + Hot Search + Material Tiles + Recent) */}
      {showLanding ? (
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

          {presets.length > 0 && (
            <section>
              <h2 className="text-xs font-bold text-[#76736B] mb-2">我的高级检索预设</h2>
              <div className="flex flex-wrap gap-2">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => applyPreset(p)}
                    className="px-3 py-1 rounded-full bg-[#FAF7F0] border border-[#E5DEC9] text-xs text-[#4A453B] hover:border-[#C3241E] hover:text-[#C3241E] flex items-center gap-1 cursor-pointer"
                  >
                    <Bookmark className="w-3 h-3 text-[#C3241E]" />
                    {p.name}
                  </button>
                ))}
              </div>
            </section>
          )}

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
      ) : advMode ? (
        /* Advanced Search Unified Results State */
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap bg-white rounded-2xl px-3.5 py-2.5 border border-[#EBE8E0]">
            <div className="flex items-center gap-2 flex-wrap text-xs text-[#5E5B54]">
              <span className="font-semibold text-[#1F1E1B]">
                高级检索命中 <strong className="text-[#C3241E]">{advTotal}</strong> 条
              </span>
              {advMeta && (
                <>
                  <span className="text-[#C8C3B8]">·</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#F5F3EE] text-[11px]">
                    {advMeta.sourceUsed === 'local' ? '⚡本地归档精筛' : advMeta.sourceUsed === 'online' ? '云端全站聚合' : '本地+云端融合'}
                  </span>
                  <span className="text-[11px] text-[#8C887E]">{advMeta.took}ms</span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {advResults.length > 0 && (
                <button
                  type="button"
                  onClick={handleBatchAddAdvToBasket}
                  className="px-3 py-1 rounded-full bg-[#1F1E1B] text-[#F2D59B] text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:opacity-90 whitespace-nowrap"
                >
                  <ShoppingBag className="w-3 h-3" /> 本页全入下载篮
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAdvPanel((v) => !v)}
                className="px-3 py-1 rounded-full bg-[#F4F2EC] text-[#4A4842] text-[11px] font-medium hover:text-[#C3241E] cursor-pointer whitespace-nowrap"
              >
                {showAdvPanel ? '收起条件' : '调整条件'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAdvMode(false);
                  if (input.trim()) setWord(input.trim());
                }}
                className="px-3 py-1 rounded-full bg-white border border-[#E5E1D6] text-[#6E6B64] text-[11px] hover:border-[#C3241E] cursor-pointer whitespace-nowrap"
              >
                切回普通搜索
              </button>
            </div>
          </div>

          {advErr && (
            <div className="bg-white rounded-2xl p-4 border border-[#F4D3D2] text-xs text-[#C3241E] flex items-center justify-between gap-2">
              <span className="min-w-0">{advErr}</span>
              {/正则|regex/i.test(advErr) ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowAdvPanel(true);
                    setShowRegexRow(true);
                  }}
                  className="px-3 py-1 rounded-full bg-[#C3241E] text-white shrink-0 whitespace-nowrap cursor-pointer"
                >
                  修改正则
                </button>
              ) : (
                adv.source !== 'local' &&
                exposure.local_archive_search && (
                  <button
                    onClick={() => updateAndRunIfActive({ source: 'local' }, true)}
                    className="px-3 py-1 rounded-full bg-[#C3241E] text-white shrink-0 whitespace-nowrap cursor-pointer"
                  >
                    切到仅本地归档
                  </button>
                )
              )}
            </div>
          )}

          {advLoading && advResults.length === 0 ? (
            <div className="py-16 flex justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#C3241E]" />
            </div>
          ) : advErr && advResults.length === 0 ? null : advResults.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EBE8E0] p-10 text-center space-y-2.5">
              <p className="font-serif-zt font-bold text-base text-[#1F1E1B]">没有完全符合当前复杂限定条件的结果</p>
              <p className="text-xs text-[#76736B]">
                可尝试放宽字数/年份/严格学段限制，或移除部分必含词与排除词，或切换为「本地+云端联合」。
              </p>
              <div className="pt-2 flex items-center justify-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setShowAdvPanel(true)}
                  className="px-4 py-1.5 rounded-full bg-[#FCEAEA] text-[#C3241E] text-xs font-medium cursor-pointer"
                >
                  调整筛选条件
                </button>
                <button
                  type="button"
                  onClick={resetAllAdvanced}
                  className="px-4 py-1.5 rounded-full bg-[#F4F2EC] text-[#5E5B54] text-xs cursor-pointer"
                >
                  清空条件重试
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {advResults.map((h, idx) => {
                const parsedT = parseZhitiaoTitle(h.title, { coverPic: h.coverPic, wordCount: h.wordCount });
                const isQuoteCard = h.subKind === 'quote' || (!h.coverPic && parsedT.isQuote);
                const active = activeTarget?.kind === h.kind && activeTarget.id === h.id;
                const inB = isInBasket(h.kind, h.id);
                const dateLabel = toChinaDateString(h.dateTs || h.archivedAt);
                const kindBadge =
                  h.subKind === 'topic'
                    ? { text: '作文真题', cls: 'bg-[#E8F4FA] text-[#1D7FA8]' }
                    : h.subKind === 'post'
                    ? { text: '练笔佳作', cls: 'bg-[#FBF5E6] text-[#9A6E1C]' }
                    : h.subKind === 'quote'
                    ? { text: '名言金句', cls: 'bg-[#FCEAEA] text-[#C3241E]' }
                    : h.subKind === 'fanwen'
                    ? { text: '高分范文', cls: 'bg-[#EEF6F1] text-[#1F6E4A]' }
                    : { text: h.categories?.[0] || '素材', cls: 'bg-[#F4F2EC] text-[#6E6B64]' };

                return (
                  <div
                    key={`adv-${h.uid}-${idx}`}
                    onClick={() =>
                      onOpenTarget({
                        kind: h.kind,
                        id: h.id,
                        title: parsedT.inlineText || h.title,
                        subtitle: h.subtitle,
                        coverPic: h.coverPic,
                        isQuote: isQuoteCard,
                      })
                    }
                    className={`bg-white rounded-2xl overflow-hidden border flex flex-col cursor-pointer transition ${
                      active ? 'border-[#C3241E]' : 'border-[#EBE8E0] hover:border-[#D5CFC0]'
                    }`}
                  >
                    {h.coverPic && (
                      <div className="aspect-[4/3] bg-[#F2F0EA] overflow-hidden">
                        <img
                          src={mediaThumbSrc(h.coverPic, 420)}
                          onError={(e) => handleImgError(e, h.coverPic)}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          decoding="async"
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="p-3 flex-1 flex flex-col">
                      <div className="flex items-center gap-1 flex-wrap mb-1.5">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${kindBadge.cls}`}>
                          {kindBadge.text}
                        </span>
                        {h.isArchived && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-medium whitespace-nowrap">
                            <Database className="w-2.5 h-2.5" /> 离线
                          </span>
                        )}
                        {h.hasNotes && (
                          <span className="px-1.5 py-0.5 rounded bg-[#FCEAEA] text-[#C3241E] text-[10px] font-bold whitespace-nowrap">
                            注
                          </span>
                        )}
                        {metered && !isQuoteCard && unlockedKeys?.has(`${h.kind}:${h.id}`) && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap">
                            已解锁
                          </span>
                        )}
                      </div>

                      {isQuoteCard && parsedT.lines.length >= 2 ? (
                        <div className="space-y-1">
                          <h3 className="font-serif-zt font-bold text-[13.5px] leading-snug text-[#1F1E1B] line-clamp-2">
                            {parsedT.lines[0]}
                          </h3>
                          <p className="font-serif-zt text-[12px] leading-relaxed text-[#524E46] whitespace-pre-line line-clamp-4">
                            {parsedT.lines.slice(1).join('\n')}
                          </p>
                        </div>
                      ) : (
                        <h3 className="font-serif-zt font-bold text-[13.5px] leading-snug text-[#1F1E1B] line-clamp-3 whitespace-pre-line">
                          {parsedT.isQuote ? parsedT.multilineText : parsedT.inlineText || h.title}
                        </h3>
                      )}

                      {!isQuoteCard && (h.snippet || h.subtitle) && (
                        <p className="text-[11.5px] text-[#76736B] mt-1.5 line-clamp-3 leading-relaxed">
                          {h.snippet || h.subtitle}
                        </p>
                      )}

                      <div className="mt-auto pt-2.5 flex items-center justify-between gap-1.5 text-[10.5px] text-[#8C887E]">
                        <div className="flex items-center gap-1.5 min-w-0 truncate">
                          <span className="truncate">{h.author || '纸条君'}</span>
                          {h.wordCount > 0 && <span className="shrink-0">· {h.wordCount}字</span>}
                          {dateLabel && <span className="hidden sm:inline shrink-0">· {dateLabel.slice(0, 7)}</span>}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {h.hotScore > 0 && (
                            <span className="whitespace-nowrap">
                              ★ {h.hotScore >= 10000 ? (h.hotScore / 10000).toFixed(1) + '万' : h.hotScore}
                            </span>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBasket({
                                kind: h.kind,
                                id: h.id,
                                title: parsedT.inlineText || h.title,
                                subtitle: h.subtitle,
                                coverPic: h.coverPic,
                                isQuote: isQuoteCard,
                              });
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

          {advHasMore && advResults.length > 0 && (
            <div ref={advSentinelRef}>
              <button
                onClick={() => executeAdvancedSearch(committedAdvRef.current, advPage + 1, true)}
                disabled={advLoading}
                className="w-full py-2.5 rounded-xl bg-white border border-[#EBE8E0] text-xs text-[#5E5B54] hover:border-[#C3241E] cursor-pointer"
              >
                {advLoading ? '加载中...' : `加载更多（已显示 ${advResults.length} / ${advTotal}）`}
              </button>
            </div>
          )}
        </div>
      ) : (
        /* Quick Search Results State */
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
                  const parsedLocal = parseZhitiaoTitle(h.title, { coverPic: h.cover_pic });
                  return (
                    <div
                      key={`loc-${h.doc_key}-${idx}`}
                      onClick={() => onOpenTarget({ kind, id: String(h.item_id), title: parsedLocal.inlineText, subtitle: h.subtitle, coverPic: h.cover_pic })}
                      className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#C3241E]/50 flex flex-col cursor-pointer transition"
                    >
                      <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
                        <span className="inline-flex items-center gap-0.5 shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">
                          <Database className="w-2.5 h-2.5 shrink-0" /> 本地离线
                        </span>
                        <span className="text-[10px] text-[#8C887E] whitespace-nowrap shrink-0">{kind === 'post' ? '练笔' : kind === 'topic' ? '作文题' : '文章'}</span>
                      </div>
                      <h3 className={`font-serif-zt font-bold text-sm leading-snug line-clamp-3 ${parsedLocal.isQuote ? 'whitespace-pre-line' : ''}`}>
                        {parsedLocal.isQuote ? parsedLocal.multilineText : parsedLocal.inlineText}
                      </h3>
                      {h.snippet && <p className="text-xs text-[#76736B] mt-1.5 line-clamp-3 leading-relaxed">{h.snippet}</p>}
                      <div className="mt-auto pt-2 flex justify-end">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBasket({ kind, id: String(h.item_id), title: parsedLocal.inlineText, subtitle: h.subtitle, coverPic: h.cover_pic });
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
                const parsedTitle = parseZhitiaoTitle(asText(a.title), { coverPic: a.coverPic });
                const isQuoteCard = Boolean(a._freeQuote || (!a.coverPic && parsedTitle.isQuote));
                const active = activeTarget?.kind === 'article' && activeTarget.id === String(a.id);
                const inB = isInBasket('article', String(a.id));
                const isUnlocked = Boolean(metered && !isQuoteCard && (a._unlocked || unlockedKeys?.has(`article:${a.id}`)));
                return (
                  <div
                    key={`art-${a.id}-${idx}`}
                    onClick={() => onOpenTarget({ kind: 'article', id: String(a.id), title: parsedTitle.inlineText, subtitle: a.subtitle, coverPic: a.coverPic, isQuote: isQuoteCard })}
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
                      {isQuoteCard && parsedTitle.lines.length >= 2 ? (
                        <div className="space-y-1.5">
                          <h3 className="font-serif-zt font-bold text-[13.5px] leading-snug text-[#1F1E1B] line-clamp-2">
                            {parsedTitle.lines[0]}
                          </h3>
                          <p className="font-serif-zt text-[12px] leading-relaxed text-[#524E46] whitespace-pre-line line-clamp-4">
                            {parsedTitle.lines.slice(1).join('\n')}
                          </p>
                        </div>
                      ) : (
                        <h3 className="font-serif-zt font-bold text-[13px] leading-snug text-[#1F1E1B] line-clamp-4 whitespace-pre-line">
                          {parsedTitle.isQuote ? parsedTitle.multilineText : parsedTitle.inlineText}
                        </h3>
                      )}
                      {asText(a.author) && !a.coverPic && <p className="text-[11px] text-[#8C887E] mt-2 text-right font-serif-zt">—— {asText(a.author)}</p>}
                      <div className="mt-auto pt-2.5 flex items-center justify-between gap-1.5 text-[11px] text-[#9A968C]">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-[#F4F2EC] text-[#6E6B64] text-[10px] whitespace-nowrap truncate max-w-[88px]">
                            {asText(a.primaryHomeContentCategory || a.categoryName, '素材')}
                          </span>
                          {isUnlocked && (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium whitespace-nowrap shrink-0">
                              已解锁
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {a.concernCount ? <span className="whitespace-nowrap">★ {a.concernCount >= 10000 ? (a.concernCount / 10000).toFixed(1) + '万' : a.concernCount}</span> : null}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleBasket({ kind: 'article', id: String(a.id), title: parsedTitle.inlineText, subtitle: a.subtitle, coverPic: a.coverPic, isQuote: isQuoteCard });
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
                onClick={() => executeQuickSearch(word, tab, page + 1, true)}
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
