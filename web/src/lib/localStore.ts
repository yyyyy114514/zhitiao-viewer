import type { BasketItem, ContentKind, ExcerptItem, HistoryItem, ReaderPrefs, SavedSearchPreset } from '../types';

const KEYS = {
  bookmarks: 'zt_local_bookmarks_v1',
  excerpts: 'zt_local_excerpts_v1',
  history: 'zt_local_history_v1',
  basket: 'zt_local_basket_v1',
  prefs: 'zt_local_prefs_v1',
  recentSearches: 'zt_recent_searches_v1',
  searchPresets: 'zt_search_presets_v1',
  onboardingDone: 'zt_onboarding_v1_done',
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
  navAutoHide: false,
  navAutoHideSec: 1.5,
  basketPeekSec: 1.5,
  basketBallSide: 'right',
  basketBallYRatio: 0.76,
  basketBallHidden: false,
  basketFormats: ['pdf', 'md', 'html'],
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

// Saved Advanced Search Presets
export function loadSearchPresets(): SavedSearchPreset[] {
  return readJson<SavedSearchPreset[]>(KEYS.searchPresets, []);
}
export function saveSearchPreset(name: string, params: SavedSearchPreset['params']): SavedSearchPreset[] {
  const cleanName = name.trim().slice(0, 32);
  if (!cleanName) return loadSearchPresets();
  const preset: SavedSearchPreset = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    params,
    createdAt: Date.now(),
  };
  const next = [preset, ...loadSearchPresets().filter((p) => p.name !== cleanName)].slice(0, 20);
  writeJson(KEYS.searchPresets, next);
  return next;
}
export function deleteSearchPreset(id: string): SavedSearchPreset[] {
  const next = loadSearchPresets().filter((p) => p.id !== id);
  writeJson(KEYS.searchPresets, next);
  return next;
}

export function makeItemKey(kind: ContentKind, id: string) {
  return `${kind}:${id}`;
}

export function hasCompletedOnboarding(): boolean {
  try {
    return localStorage.getItem(KEYS.onboardingDone) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted() {
  try {
    localStorage.setItem(KEYS.onboardingDone, '1');
  } catch {}
}

export function resetOnboardingCompleted() {
  try {
    localStorage.removeItem(KEYS.onboardingDone);
  } catch {}
}
