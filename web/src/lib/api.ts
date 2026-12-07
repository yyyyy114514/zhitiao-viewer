import type {
  AdvancedSearchParams,
  AdvancedSearchResponse,
  ArticleDetail,
  BootstrapConfig,
  ContentKind,
  InviteQuotaInfo,
  PostDetail,
  PurchasedPostItem,
  SearchFacetsResponse,
  TopicDetail,
} from '../types';

// Scrub any legacy Web Storage tokens from earlier versions; browser auth relies exclusively on HttpOnly cookies (SameSite=Lax for visitor gate, SameSite=Strict for admin session)
try {
  if (typeof localStorage !== 'undefined') localStorage.removeItem('zt_visitor_token');
  if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('zt_admin_token');
} catch {}

export function getVisitorToken(): string {
  return '';
}
export function setVisitorToken(_t: string) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem('zt_visitor_token');
  } catch {}
}

export function getAdminToken(): string {
  return '';
}
export function setAdminToken(_t: string) {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('zt_admin_token');
  } catch {}
}

export function isAdminAuthedHint(): boolean {
  try {
    return Boolean(typeof window !== 'undefined' && (window as any).__ZT_ADMIN_AUTOLOGIN__);
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  status: number;
  code: string;
  data: any;
  constructor(status: number, code: string, message: string, data?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function request<T>(url: string, opts: RequestInit & { isAdmin?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(opts.headers as Record<string, string> | undefined),
  };
  if (opts.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
  const text = await res.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    throw new ApiError(res.status, json.error || 'http_error', json.message || `请求失败 (${res.status})`, json);
  }
  return json as T;
}

const GET_CACHE = new Map<string, { exp: number; data: any }>();
const IN_FLIGHT = new Map<string, Promise<any>>();
const GET_CACHE_MAX = 150;
const DETAIL_TTL_MS = 15 * 60 * 1000;
const LIST_TTL_MS = 3 * 60 * 1000;
let lastPrefetchAt = 0;
let prefetchAccessFilter: ((t: { kind: ContentKind; id: string }) => boolean) | null = null;

export function setPrefetchAccessFilter(fn: ((t: { kind: ContentKind; id: string }) => boolean) | null) {
  prefetchAccessFilter = fn;
}

export function clearApiCache() {
  GET_CACHE.clear();
}

function requestCached<T>(url: string, ttlMs: number): Promise<T> {
  const now = Date.now();
  const hit = GET_CACHE.get(url);
  if (hit && hit.exp > now) {
    GET_CACHE.delete(url);
    GET_CACHE.set(url, hit);
    return Promise.resolve(hit.data as T);
  }
  const pending = IN_FLIGHT.get(url);
  if (pending) return pending as Promise<T>;
  const p = request<T>(url)
    .then((data) => {
      if (GET_CACHE.size >= GET_CACHE_MAX) {
        const oldest = GET_CACHE.keys().next().value;
        if (oldest !== undefined) GET_CACHE.delete(oldest);
      }
      GET_CACHE.set(url, { exp: Date.now() + ttlMs, data });
      return data;
    })
    .finally(() => {
      IN_FLIGHT.delete(url);
    });
  IN_FLIGHT.set(url, p);
  return p;
}

// ---------- Public Visitor API ----------
export const api = {
  bootstrap: () => request<BootstrapConfig>('/api/v1/bootstrap'),
  unlockGate: (code: string | string[], mode: 'passcode' | 'invite') => {
    clearApiCache();
    return request<{ ok: boolean; token?: string; expiresAt?: number; inviteQuota?: InviteQuotaInfo | null }>('/api/v1/gate/unlock', {
      method: 'POST',
      body: JSON.stringify(
        mode === 'invite'
          ? Array.isArray(code)
            ? { codes: code }
            : { inviteCode: code }
          : { passcode: Array.isArray(code) ? code.join('') : code }
      ),
    });
  },
  logoutGate: () => {
    clearApiCache();
    return request<{ ok: boolean }>('/api/v1/gate/logout', { method: 'POST' });
  },
  inviteStatus: () =>
    request<{ ok: boolean; gateMode: string; mode: string; inviteQuota: InviteQuotaInfo | null }>('/api/v1/invite/status'),
  importInvites: (codes: string | string[]) => {
    clearApiCache();
    return request<{
      ok: boolean;
      importedCount: number;
      alreadyBoundCount?: number;
      token?: string;
      expiresAt?: number;
      inviteQuota: InviteQuotaInfo | null;
    }>('/api/v1/invite/import', {
      method: 'POST',
      body: JSON.stringify(Array.isArray(codes) ? { codes } : { code: codes }),
    });
  },
  removeInvite: (code: string) => {
    clearApiCache();
    return request<{
      ok: boolean;
      loggedOut: boolean;
      token?: string;
      expiresAt?: number;
      inviteQuota: InviteQuotaInfo | null;
    }>('/api/v1/invite/remove', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },
  invitePurchased: (limit = 500) =>
    request<{ ok: boolean; total: number; list: PurchasedPostItem[]; inviteQuota: InviteQuotaInfo | null }>(
      `/api/v1/invite/purchased?limit=${Math.max(1, Math.min(2000, Math.floor(limit)))}`
    ),
  unlockInviteItems: (items: Array<{ kind: ContentKind; id: string; title?: string }>) => {
    clearApiCache();
    return request<{
      ok: boolean;
      metered: boolean;
      charged: number;
      allocations?: Array<{ code: string; count: number; keys: string[] }>;
      newlyUnlockedKeys?: string[];
      freeQuoteKeys?: string[];
      inviteQuota: InviteQuotaInfo | null;
    }>('/api/v1/invite/unlock', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  },

  homeInit: (fresh = false) =>
    fresh
      ? request<{ daily: any; extracts: any[]; hot: any }>('/api/v1/home-init?fresh=1')
      : requestCached<{ daily: any; extracts: any[]; hot: any }>('/api/v1/home-init', LIST_TTL_MS),
  dailyByDate: (date: string) => requestCached<any>(`/api/v1/daily/by-date?date=${encodeURIComponent(date)}`, LIST_TTL_MS),
  dailyStream: (page = 1, size = 12) => requestCached<{ page: number; hasMore: boolean; list: any[] }>(`/api/v1/daily/stream?page=${page}&size=${size}`, LIST_TTL_MS),

  discover: () => requestCached<any>('/api/v1/discover', LIST_TTL_MS),
  discoverFeed: (channel = 'featured', page = 1, size = 18, grade = '2') =>
    requestCached<{ channel: string; page: number; hasMore: boolean; list: any[]; topCollections?: any[] }>(
      `/api/v1/discover/feed?channel=${encodeURIComponent(channel)}&page=${page}&size=${size}&grade=${encodeURIComponent(grade)}`,
      LIST_TTL_MS
    ),
  fanwen: (filter = '2', page = 1, tabId = '-1', grade = 'all') =>
    requestCached<any>(
      `/api/v1/fanwen?filter=${encodeURIComponent(filter)}&page=${page}&tabId=${encodeURIComponent(tabId)}${/^[123]$/.test(grade) ? `&grade=${grade}` : ''}`,
      LIST_TTL_MS
    ),
  fanwenSearch: (word: string, page = 1) =>
    requestCached<any>(`/api/v1/fanwen/search?word=${encodeURIComponent(word)}&page=${page}`, LIST_TTL_MS),

  search: (word: string, type: 1 | 2 | 3, page = 1, size = 12) =>
    requestCached<any>(`/api/v1/search?word=${encodeURIComponent(word)}&type=${type}&page=${page}&size=${size}`, LIST_TTL_MS),
  search3: (word: string, type = 2, page = 1, size = 12) =>
    requestCached<any>(`/api/v1/search3?word=${encodeURIComponent(word)}&type=${type}&page=${page}&size=${size}`, LIST_TTL_MS),
  postsSearch: (word: string, page = 1, size = 12) =>
    requestCached<any>(`/api/v1/posts/search?word=${encodeURIComponent(word)}&page=${page}&size=${size}`, LIST_TTL_MS),
  archiveSearch: (q: string, kind = '', limit = 24, offset = 0) =>
    requestCached<any>(`/api/v1/archive/search?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}&limit=${limit}&offset=${offset}`, LIST_TTL_MS),
  archiveRecent: (kind = '', limit = 24) =>
    requestCached<any>(`/api/v1/archive/recent?kind=${encodeURIComponent(kind)}&limit=${limit}`, LIST_TTL_MS),
  searchFacets: () => requestCached<SearchFacetsResponse>('/api/v1/search/facets', LIST_TTL_MS),
  advancedSearch: (params: AdvancedSearchParams) =>
    request<AdvancedSearchResponse>('/api/v1/search/advanced', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  article: (id: string) => requestCached<ArticleDetail>(`/api/v1/article/${encodeURIComponent(id)}`, DETAIL_TTL_MS),
  articleAudio: (id: string) =>
    requestCached<{ available: boolean; url?: string; duration?: number; title?: string }>(`/api/v1/article/${encodeURIComponent(id)}/audio`, DETAIL_TTL_MS),
  post: (id: string) => requestCached<PostDetail>(`/api/v1/post/${encodeURIComponent(id)}`, DETAIL_TTL_MS),
  postComments: (id: string, page = 1) => requestCached<any>(`/api/v1/post/${encodeURIComponent(id)}/comments?page=${page}`, LIST_TTL_MS),
  topic: (id: string) => requestCached<TopicDetail>(`/api/v1/topic/${encodeURIComponent(id)}`, DETAIL_TTL_MS),

  prefetchTarget: (t: { kind: 'article' | 'post' | 'topic'; id: string }) => {
    if (!t?.id) return;
    if (prefetchAccessFilter && !prefetchAccessFilter(t)) return;
    const url =
      t.kind === 'article'
        ? `/api/v1/article/${encodeURIComponent(t.id)}`
        : t.kind === 'post'
        ? `/api/v1/post/${encodeURIComponent(t.id)}`
        : `/api/v1/topic/${encodeURIComponent(t.id)}`;
    const hit = GET_CACHE.get(url);
    if ((hit && hit.exp > Date.now()) || IN_FLIGHT.has(url)) return;
    const now = Date.now();
    if (now - lastPrefetchAt < 180) return;
    lastPrefetchAt = now;
    requestCached(url, DETAIL_TTL_MS).catch(() => {});
  },

  prefetchBatch: (items: Array<{ kind: ContentKind; id: string }>) => {
    const urls: string[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    for (const t of items) {
      if (!t?.id) continue;
      if (prefetchAccessFilter && !prefetchAccessFilter(t)) continue;
      const url =
        t.kind === 'article'
          ? `/api/v1/article/${encodeURIComponent(t.id)}`
          : t.kind === 'post'
          ? `/api/v1/post/${encodeURIComponent(t.id)}`
          : `/api/v1/topic/${encodeURIComponent(t.id)}`;
      if (seen.has(url)) continue;
      const hit = GET_CACHE.get(url);
      if ((hit && hit.exp > now) || IN_FLIGHT.has(url)) continue;
      seen.add(url);
      urls.push(url);
      if (urls.length >= 24) break;
    }
    if (!urls.length) return;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, urls.length) }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= urls.length) break;
        try {
          await requestCached(urls[idx], DETAIL_TTL_MS);
        } catch {}
      }
    });
    Promise.all(workers).catch(() => {});
  },

  collections: (categoryId = '1') => requestCached<any[]>(`/api/v1/collections?categoryId=${encodeURIComponent(categoryId)}`, LIST_TTL_MS),
  collectionCategories: (grade?: string) =>
    requestCached<any[]>(`/api/v1/collections/categories${grade && /^[123]$/.test(grade) ? `?grade=${grade}` : ''}`, DETAIL_TTL_MS),
  collectionsDiscover: () => requestCached<any>('/api/v1/collections/discover', LIST_TTL_MS),
  collectionDetail: (id: string) => requestCached<any>(`/api/v1/collections/${encodeURIComponent(id)}`, DETAIL_TTL_MS),
  collectionContents: (id: string, page = 1) =>
    requestCached<any>(`/api/v1/collections/${encodeURIComponent(id)}/contents?page=${page}`, LIST_TTL_MS),

  monthlyList: (grade: string) =>
    requestCached<{ grade: number | string; total: number; list: any[] }>(
      `/api/v1/monthly/list?grade=${/^(1|2|3|all)$/.test(grade) ? grade : '2'}`,
      LIST_TTL_MS
    ),
  monthlyDetail: (id: string) => requestCached<any>(`/api/v1/monthly/${encodeURIComponent(id)}`, DETAIL_TTL_MS),
  plans: () => requestCached<any>('/api/v1/plans', LIST_TTL_MS),
  learningGuide: (month: string, endDate = '') =>
    requestCached<any>(`/api/v1/learning-guide?month=${encodeURIComponent(month)}${endDate ? `&endDate=${encodeURIComponent(endDate)}` : ''}`, LIST_TTL_MS),
  flashcards: () => requestCached<any[]>('/api/v1/flashcards', LIST_TTL_MS),
  flashcardDetail: (id: string) => requestCached<any>(`/api/v1/flashcards/${encodeURIComponent(id)}`, DETAIL_TTL_MS),

  // Self-use gated endpoints
  selfFavorites: (page = 1) => request<any>(`/api/v1/self/favorites?page=${page}`),
  selfAiImage: (userPrompt: string, styleId?: number | string) =>
    request<any>('/api/v1/self/ai-image', { method: 'POST', body: JSON.stringify({ userPrompt, styleId }) }),
};

// ---------- Admin API ----------
export const adminApi = {
  login: (password: string) =>
    request<{ ok: boolean; token: string; adminPath: string }>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
      isAdmin: true,
    }),
  logout: () => request<any>('/api/admin/logout', { method: 'POST', isAdmin: true }),
  overview: () => request<any>('/api/admin/overview', { isAdmin: true }),
  getSettings: () => request<any>('/api/admin/settings', { isAdmin: true }),
  updateSettings: (patch: any) =>
    request<any>('/api/admin/settings', { method: 'PUT', body: JSON.stringify(patch), isAdmin: true }),

  ztAuthStatus: () => request<any>('/api/admin/zt-auth/status', { isAdmin: true }),
  ztProbe: () => request<any>('/api/admin/zt-auth/probe', { method: 'POST', isAdmin: true }),
  ztSaveProfile: (payload: {
    mobile?: string;
    password?: string;
    clearPassword?: boolean;
    token?: string;
    uidOrEncoded?: string;
    version?: string;
    specialVersion?: string;
    deviceProfile?: Record<string, string>;
    probe?: boolean;
  }) => request<any>('/api/admin/zt-auth/save-profile', { method: 'POST', body: JSON.stringify(payload), isAdmin: true }),
  ztSmsSend: (mobile: string) =>
    request<any>('/api/admin/zt-auth/sms-send', { method: 'POST', body: JSON.stringify({ mobile }), isAdmin: true }),
  ztSmsLogin: (mobile: string, code: string) =>
    request<any>('/api/admin/zt-auth/sms-login', { method: 'POST', body: JSON.stringify({ mobile, code }), isAdmin: true }),
  ztPasswordLogin: (mobile: string, password: string) =>
    request<any>('/api/admin/zt-auth/password-login', { method: 'POST', body: JSON.stringify({ mobile, password }), isAdmin: true }),
  ztPasswordSet: (mobile: string, code: string, newPassword: string) =>
    request<any>('/api/admin/zt-auth/password-set', { method: 'POST', body: JSON.stringify({ mobile, code, newPassword }), isAdmin: true }),
  ztRefresh: () => request<any>('/api/admin/zt-auth/refresh', { method: 'POST', isAdmin: true }),
  ztLogout: () => request<{ ok: boolean }>('/api/admin/zt-auth/logout', { method: 'POST', isAdmin: true }),

  getThrottle: () => request<any>('/api/admin/throttle', { isAdmin: true }),
  setThrottle: (patch: any) =>
    request<any>('/api/admin/throttle', { method: 'POST', body: JSON.stringify(patch), isAdmin: true }),

  listInvites: () => request<{ list: any[] }>('/api/admin/invites', { isAdmin: true }),
  createInvite: (payload: any) =>
    request<any>('/api/admin/invites', { method: 'POST', body: JSON.stringify(payload), isAdmin: true }),
  updateInvite: (code: string, patch: any) =>
    request<{ ok: boolean; invite: any }>(`/api/admin/invites/${encodeURIComponent(code)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
      isAdmin: true,
    }),
  getInviteUnlocked: (code: string) =>
    request<{ ok: boolean; invite: any; list: any[] }>(`/api/admin/invites/${encodeURIComponent(code)}/unlocked`, {
      isAdmin: true,
    }),
  deleteInvite: (code: string) =>
    request<any>(`/api/admin/invites/${encodeURIComponent(code)}`, { method: 'DELETE', isAdmin: true }),

  listBlacklist: () => request<{ list: any[] }>('/api/admin/blacklist', { isAdmin: true }),
  addBlacklist: (payload: { ruleType: string; value: string; note?: string }) =>
    request<any>('/api/admin/blacklist', { method: 'POST', body: JSON.stringify(payload), isAdmin: true }),
  deleteBlacklist: (id: number) =>
    request<any>(`/api/admin/blacklist/${id}`, { method: 'DELETE', isAdmin: true }),

  listArchive: (q = '', kind = '', offset = 0) =>
    request<any>(`/api/admin/archive?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}&offset=${offset}&limit=30`, { isAdmin: true }),
  deleteArchive: (docKey: string) =>
    request<any>(`/api/admin/archive/${encodeURIComponent(docKey)}`, { method: 'DELETE', isAdmin: true }),
  clearFeedCache: () => request<any>('/api/admin/archive/clear-feed-cache', { method: 'POST', isAdmin: true }),
  cacheStats: () => request<any>('/api/admin/cache/stats', { isAdmin: true }),
  runCacheCleanup: (payload: { purgeAllMedia?: boolean; purgeAllFeed?: boolean } = {}) =>
    request<any>('/api/admin/cache/cleanup', { method: 'POST', body: JSON.stringify(payload), isAdmin: true }),
  importLocalArchive: () => request<any>('/api/admin/archive/import-local', { method: 'POST', isAdmin: true }),
  exportFullArchive: (payload: { formats?: string[]; kind?: string; q?: string; includeCachedImages?: boolean }) =>
    request<{ ok: boolean; jobId: string; status: string }>('/api/admin/archive/export', {
      method: 'POST',
      body: JSON.stringify(payload),
      isAdmin: true,
    }),
  getArchiveExportJob: (jobId: string) => request<any>(`/api/admin/archive/export/${encodeURIComponent(jobId)}`, { isAdmin: true }),

  crawlerStatus: () => request<any>('/api/admin/crawler/jobs', { isAdmin: true }),
  crawlerEnqueue: (payload: { jobType: string; targetId: string; label?: string }) =>
    request<any>('/api/admin/crawler/jobs', { method: 'POST', body: JSON.stringify(payload), isAdmin: true }),
  crawlerControl: (action: 'pause' | 'resume' | 'cancel', jobId?: number) =>
    request<any>('/api/admin/crawler/control', { method: 'POST', body: JSON.stringify({ action, jobId }), isAdmin: true }),

  listBans: () => request<{ list: any[] }>('/api/admin/security/bans', { isAdmin: true }),
  addBan: (ip: string, reason: string, durationSec = 0) =>
    request<any>('/api/admin/security/bans', { method: 'POST', body: JSON.stringify({ ip, reason, durationSec }), isAdmin: true }),
  deleteBan: (ip: string) =>
    request<any>(`/api/admin/security/bans/${encodeURIComponent(ip)}`, { method: 'DELETE', isAdmin: true }),
  listLogs: (limit = 120) => request<{ list: any[] }>(`/api/admin/logs?limit=${limit}`, { isAdmin: true }),
};
