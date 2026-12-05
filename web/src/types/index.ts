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
}

export interface ReaderTarget {
  kind: ContentKind;
  id: string;
  title?: string;
  subtitle?: string;
  coverPic?: string;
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
  viewedAt: number;
}

export type PaperTheme = 'light' | 'parchment' | 'dark';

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
  navCollapsed?: boolean; // collapse left navigation rail into compact icon mode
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
  status: 'queued' | 'running' | 'done' | 'error';
  total: number;
  done: number;
  failed?: number;
  currentTitle?: string;
  filename?: string;
  sizeBytes?: number;
  error?: string;
}
