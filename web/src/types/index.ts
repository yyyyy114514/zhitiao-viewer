export type ContentKind = 'article' | 'post' | 'topic';

export interface ExposureMap {
  home_daily: boolean;
  fanwen: boolean;
  discover: boolean;
  search: boolean;
  collections: boolean;
  monthly: boolean;
  plans: boolean;
  flashcards: boolean;
  article_detail: boolean;
  post_detail: boolean;
  topic_detail: boolean;
  comments_readonly: boolean;
  audio_tts: boolean;
  single_download: boolean;
  batch_download: boolean;
  local_archive_search: boolean;
  owner_cloud_favorites: boolean;
  ai_tools: boolean;
}

export interface InviteCodeSelfInfo {
  code: string;
  note: string;
  active: boolean;
  enabled: boolean;
  expired: boolean;
  createdAt: number;
  expiresAt: number;
  activateOnFirstUse?: boolean;
  durationMs?: number;
  activatedAt?: number;
  pendingActivation?: boolean;
  remainingMs: number | null;
  remainingDays: number | null;
  metered: boolean;
  total: number;
  used: number;
  remaining: number | null;
}

export interface PurchasedPostItem {
  doc_key: string;
  kind: ContentKind;
  item_id: string;
  title: string;
  subtitle?: string;
  author?: string;
  cover_pic?: string;
  word_count?: number;
  invite_code: string;
  unlocked_at: number;
}

export interface InviteQuotaInfo {
  code: string;
  codes?: string[];
  active: boolean;
  activeCount?: number;
  metered: boolean;
  total: number;
  used: number;
  remaining: number | null;
  purchasedCount?: number;
  expiresAt: number;
  remainingMs?: number | null;
  remainingDays?: number | null;
  unmeteredExpiresAt?: number;
  unmeteredRemainingMs?: number | null;
  invites?: InviteCodeSelfInfo[];
  unlockedKeys?: string[];
}

export interface BootstrapConfig {
  gateMode: 'open' | 'passcode' | 'invite';
  unlocked: boolean;
  defaultGrade: 'all' | '1' | '2' | '3';
  offlineOnly: boolean;
  mediaProxyDefault?: boolean;
  siteTitle: string;
  siteSubtitle: string;
  exposure: ExposureMap;
  archiveTotal?: number;
  accountConfigured?: boolean;
  inviteQuota?: InviteQuotaInfo | null;
  localAdminEntry?: string;
}

export interface ReaderTarget {
  kind: ContentKind;
  id: string;
  title?: string;
  subtitle?: string;
  coverPic?: string;
  isQuote?: boolean;
}

export interface ArticleDetail {
  id: string;
  encodedId?: string;
  title: string;
  subtitle?: string;
  author?: string;
  date?: number;
  coverPic?: string;
  categories?: { primary?: string[]; secondary?: string[] };
  grades?: string;
  payStatus?: number;
  wordCount?: number;
  contentLength?: number;
  contentHtml: string;
  text: string;
  archivedAt?: number;
}

export interface PostDetail {
  id: string;
  author: string;
  userId?: string;
  avatar?: string;
  conception?: string;
  content: string;
  html: string;
  text: string;
  praiseCount: number;
  commentCount: number;
  collectCount: number;
  circle?: { id: number | string; name: string; description?: string } | null;
  createTime?: number;
  images: Array<{ picPath: string; width?: number; height?: number }>;
  archivedAt?: number;
}

export interface TopicDetail {
  id: string;
  topic: string;
  tags?: string;
  grades?: string;
  linkArticles?: Array<{
    id: string;
    title: string;
    subtitle?: string;
    readNum?: string;
    tags?: Array<{ tagName: string }>;
  }>;
  aiAnalysis?: string;
  aiExample?: {
    title?: string;
    example?: string;
  };
  archivedAt?: number;
}

export interface BasketItem {
  kind: ContentKind;
  id: string;
  title: string;
  subtitle?: string;
  coverPic?: string;
  isQuote?: boolean;
  addedAt: number;
}

export interface ExcerptItem {
  id: string;
  text: string;
  sourceTitle: string;
  sourceAuthor?: string;
  target?: ReaderTarget;
  createdAt: number;
}

export interface HistoryItem {
  kind: ContentKind;
  id: string;
  title: string;
  subtitle?: string;
  coverPic?: string;
  isQuote?: boolean;
  viewedAt: number;
}

export type PaperTheme = 'light' | 'parchment' | 'dark';
export type BasketFormat = 'pdf' | 'mp3' | 'md' | 'html' | 'txt';

export type CloudFontId =
  | 'system'
  | 'wenkai'
  | 'serif'
  | 'sans'
  | 'smiley'
  | 'xiaowei'
  | 'mashan'
  | 'longcang'
  | 'zhimang'
  | 'kuaile'
  | 'qingke';

export interface ReaderPrefs {
  fontSize: number; // 14-23
  lineHeight: number; // 1.6-2.2
  theme: PaperTheme;
  grade: 'all' | '1' | '2' | '3';
  feedWidth?: number; // desktop landscape feed column width px (300-820)
  splitCollapsed?: boolean; // collapse right split reader workbench into wide single-column browsing
  navCollapsed?: boolean; // collapse left navigation rail
  navAutoHide?: boolean; // auto-hide left sidebar when idle, reveal on left screen edge hover
  navAutoHideSec?: number; // auto-hide delay in seconds after mouse leaves sidebar (default 1.5)
  basketPeekSec?: number; // floating download-basket ball peek duration in seconds (default 1.5)
  basketBallSide?: 'left' | 'right'; // docked edge of the floating download-basket ball
  basketBallYRatio?: number; // vertical anchor ratio (0.08 - 0.88) of the floating ball
  basketBallHidden?: boolean; // hide floating download-basket ball when user prefers a cleaner canvas
  basketFormats?: BasketFormat[]; // selected formats for download basket ZIP bundling
  mediaProxy?: boolean; // force Zhitiao CDN images through /api/v1/media-proxy (CF Tunnel fallback)
  fontFamily?: CloudFontId; // client-cached full cloud reading font
  showNotes?: boolean; // toggle essay "注" inline badges & highlights on web
}

export interface AudioTrack {
  target: ReaderTarget;
  title: string;
  mode: 'mp3' | 'tts';
  mp3Url?: string;
  duration?: number;
  paragraphs?: string[];
}

export interface DownloadJobStatus {
  id: string;
  dlToken?: string;
  output?: 'zip' | 'pdf';
  status: 'queued' | 'running' | 'done' | 'error';
  total: number;
  done: number;
  failed?: number;
  currentTitle?: string;
  filename?: string;
  sizeBytes?: number;
  error?: string;
}

export type AdvancedSearchSource = 'hybrid' | 'online' | 'local';
export type AdvancedSearchKind = 'article' | 'quote' | 'fanwen' | 'topic' | 'post';
export type AdvancedSearchField = 'title' | 'subtitle' | 'content' | 'author' | 'category' | 'id';
export type AdvancedSearchSort =
  | 'relevance'
  | 'newest'
  | 'oldest'
  | 'hot_desc'
  | 'words_desc'
  | 'words_asc'
  | 'archived_desc';

export interface AdvancedSearchParams {
  q?: string;
  logic?: 'and' | 'or';
  mustWords?: string;
  anyWords?: string;
  exactPhrase?: string;
  excludeWords?: string;
  regex?: string;
  fields?: AdvancedSearchField[];
  source?: AdvancedSearchSource;
  kinds?: AdvancedSearchKind[];
  grades?: Array<'1' | '2' | '3'>;
  strictGrade?: boolean;
  categories?: string[];
  genres?: string[];
  author?: string;
  examYear?: string;
  region?: string;
  dateFrom?: string;
  dateTo?: string;
  minWords?: number | '';
  maxWords?: number | '';
  minHot?: number | '';
  hasCover?: boolean;
  hasImages?: boolean;
  hasNotes?: boolean;
  hasAudio?: boolean;
  archivedOnly?: boolean;
  quotePipeOnly?: boolean;
  sort?: AdvancedSearchSort;
  page?: number;
  size?: number;
}

export interface AdvancedSearchHit {
  uid: string;
  kind: ContentKind;
  subKind: AdvancedSearchKind;
  id: string;
  title: string;
  subtitle: string;
  author: string;
  coverPic: string;
  categories: string[];
  grades: string;
  snippet: string;
  wordCount: number;
  dateTs: number;
  archivedAt: number;
  isArchived: boolean;
  hasCover: boolean;
  hasImages: boolean;
  hasNotes: boolean;
  hasAudio: boolean;
  isQuote: boolean;
  isModelEssay: boolean;
  hotScore: number;
  praiseCount: number;
  collectCount: number;
  exampleNum: number;
  score: number;
}

export interface AdvancedSearchResponse {
  ok: boolean;
  total: number;
  page: number;
  size: number;
  hasMore: boolean;
  sourceUsed: AdvancedSearchSource;
  seedWord: string;
  took: number;
  list: AdvancedSearchHit[];
}

export interface SearchFacetsResponse {
  ok: boolean;
  totalDocs: number;
  byKind: Record<AdvancedSearchKind, number>;
  topCategories: Array<{ name: string; count: number }>;
  topAuthors: Array<{ name: string; count: number }>;
  years: string[];
}

export interface SavedSearchPreset {
  id: string;
  name: string;
  params: AdvancedSearchParams;
  createdAt: number;
}
