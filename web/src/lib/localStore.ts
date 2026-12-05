import type { BasketItem, ContentKind, ExcerptItem, HistoryItem, ReaderPrefs } from '../types';

const KEYS = {
  bookmarks: 'zt_local_bookmarks_v1',
  excerpts: 'zt_local_excerpts_v1',
  history: 'zt_local_history_v1',
  basket: 'zt_local_basket_v1',
  prefs: 'zt_local_prefs_v1',
  recentSearches: 'zt_recent_searches_v1',
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export const DEFAULT_PREFS: ReaderPrefs = {
  fontSize: 17,
  lineHeight: 1.9,
  theme: 'light',
  grade: '2',
  feedWidth: 440,
  splitCollapsed: false,
  navCollapsed: false,
  fontFamily: 'system',
  showNotes: true,
};

export function loadPrefs(fallbackGrade?: 'all' | '1' | '2' | '3'): ReaderPrefs {
  const saved = readJson<Partial<ReaderPrefs>>(KEYS.prefs, {});
  return {
    ...DEFAULT_PREFS,
    grade: fallbackGrade || DEFAULT_PREFS.grade,
    ...saved,
  };
}

export function savePrefs(prefs: ReaderPrefs) {
  writeJson(KEYS.prefs, prefs);
}

// Bookmarks (local browser)
export function loadBookmarks(): BasketItem[] {
  return readJson<BasketItem[]>(KEYS.bookmarks, []);
}
export function toggleBookmark(item: Omit<BasketItem, 'addedAt'>): BasketItem[] {
  const list = loadBookmarks();
  const idx = list.findIndex((x) => x.kind === item.kind && x.id === item.id);
  const next = idx >= 0 ? list.filter((_, i) => i !== idx) : [{ ...item, addedAt: Date.now() }, ...list].slice(0, 500);
  writeJson(KEYS.bookmarks, next);
  return next;
}

// Download Basket
export function loadBasket(): BasketItem[] {
  return readJson<BasketItem[]>(KEYS.basket, []);
}
export function toggleBasketItem(item: Omit<BasketItem, 'addedAt'>): BasketItem[] {
  const list = loadBasket();
  const idx = list.findIndex((x) => x.kind === item.kind && x.id === item.id);
  const next = idx >= 0 ? list.filter((_, i) => i !== idx) : [...list, { ...item, addedAt: Date.now() }].slice(0, 60);
  writeJson(KEYS.basket, next);
  return next;
}
export function clearBasket(): BasketItem[] {
  writeJson(KEYS.basket, []);
  return [];
}

// Excerpt Notebook (摘抄本)
export function loadExcerpts(): ExcerptItem[] {
  return readJson<ExcerptItem[]>(KEYS.excerpts, []);
}
export function addExcerpt(entry: Omit<ExcerptItem, 'id' | 'createdAt'>): ExcerptItem[] {
  const list = loadExcerpts();
  const next: ExcerptItem[] = [
    { ...entry, id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, createdAt: Date.now() },
    ...list,
  ].slice(0, 500);
  writeJson(KEYS.excerpts, next);
  return next;
}
export function removeExcerpt(id: string): ExcerptItem[] {
  const next = loadExcerpts().filter((x) => x.id !== id);
  writeJson(KEYS.excerpts, next);
  return next;
}

// Reading History
export function loadHistory(): HistoryItem[] {
  return readJson<HistoryItem[]>(KEYS.history, []);
}
export function pushHistory(item: Omit<HistoryItem, 'viewedAt'>): HistoryItem[] {
  const list = loadHistory().filter((x) => !(x.kind === item.kind && x.id === item.id));
  const next: HistoryItem[] = [{ ...item, viewedAt: Date.now() }, ...list].slice(0, 120);
  writeJson(KEYS.history, next);
  return next;
}
export function clearHistory(): HistoryItem[] {
  writeJson(KEYS.history, []);
  return [];
}

// Recent Searches
export function loadRecentSearches(): string[] {
  return readJson<string[]>(KEYS.recentSearches, []);
}
export function pushRecentSearch(word: string): string[] {
  const clean = word.trim();
  if (!clean) return loadRecentSearches();
  const next = [clean, ...loadRecentSearches().filter((w) => w !== clean)].slice(0, 15);
  writeJson(KEYS.recentSearches, next);
  return next;
}
export function clearRecentSearches(): string[] {
  writeJson(KEYS.recentSearches, []);
  return [];
}

export function makeItemKey(kind: ContentKind, id: string) {
  return `${kind}:${id}`;
}
