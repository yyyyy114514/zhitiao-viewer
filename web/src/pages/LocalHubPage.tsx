import React, { useEffect, useMemo, useState } from 'react';
import {
  Star,
  Quote,
  History,
  Database,
  Trash2,
  Download,
  Sparkles,
  Cloud,
  Wand2,
  Loader2,
  ShoppingBag,
  KeyRound,
  Package,
  Check,
  Search,
} from 'lucide-react';
import type {
  BasketItem,
  ContentKind,
  ExcerptItem,
  ExposureMap,
  HistoryItem,
  InviteQuotaInfo,
  PurchasedPostItem,
  ReaderTarget,
} from '../types';
import { exportExcerptsMarkdown, saveFilename, triggerDownload } from '../lib/clientExport';
import { formatQuoteMultiline, formatZhitiaoInlineTitle } from '../lib/quoteFormat';
import { handleImgError, mediaSrc } from '../lib/mediaUrl';
import { api } from '../lib/api';

function extractAiImageUrls(payload: any): string[] {
  const found: string[] = [];
  const visit = (node: any, depth = 0) => {
    if (!node || depth > 5) return;
    if (typeof node === 'string') {
      const s = node.trim();
      if (/^https?:\/\/\S+/i.test(s) && (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(s) || /zuowenzhitiao\.com|cdn|image|img/i.test(s))) {
        found.push(s);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((it) => visit(it, depth + 1));
      return;
    }
    if (typeof node === 'object') {
      for (const key of ['picUrl', 'imageUrl', 'imgUrl', 'url', 'picPath', 'image', 'img']) {
        if (typeof node[key] === 'string' && /^https?:\/\/\S+/i.test(node[key].trim())) {
          found.push(node[key].trim());
        }
      }
      for (const val of Object.values(node)) {
        if (val && typeof val === 'object') visit(val, depth + 1);
      }
    }
  };
  visit(payload);
  return [...new Set(found)];
}

interface Props {
  exposure: ExposureMap;
  bookmarks: BasketItem[];
  excerpts: ExcerptItem[];
  history: HistoryItem[];
  showPurchasedTab?: boolean;
  purchasedCount?: number;
  purchasedRefreshKey?: string;
  inviteQuota?: InviteQuotaInfo | null;
  isInBasket?: (kind: ContentKind, id: string) => boolean;
  onToggleBasket?: (item: { kind: ContentKind; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }) => void;
  onBatchAddBasket?: (
    items: Array<{ kind: ContentKind; id: string; title: string; subtitle?: string; coverPic?: string; isQuote?: boolean }>,
    label?: string
  ) => void;
  onOpenSwitchInvite?: () => void;
  onRemoveBookmark: (item: BasketItem) => void;
  onRemoveExcerpt: (id: string) => void;
  onClearHistory: () => void;
  onOpenTarget: (t: ReaderTarget) => void;
  onOpenPoster: (quote: string, sourceTitle: string, sourceAuthor?: string) => void;
}

export const LocalHubPage: React.FC<Props> = ({
  exposure,
  bookmarks,
  excerpts,
  history,
  showPurchasedTab = false,
  purchasedCount = 0,
  purchasedRefreshKey = '',
  inviteQuota = null,
  isInBasket,
  onToggleBasket,
  onBatchAddBasket,
  onOpenSwitchInvite,
  onRemoveBookmark,
  onRemoveExcerpt,
  onClearHistory,
  onOpenTarget,
  onOpenPoster,
}) => {
  const [tab, setTab] = useState<'purchased' | 'bookmarks' | 'excerpts' | 'history' | 'archive' | 'cloudFav' | 'ai'>(() =>
    showPurchasedTab ? 'purchased' : 'bookmarks'
  );
  const [purchasedItems, setPurchasedItems] = useState<PurchasedPostItem[]>([]);
  const [purchasedFilter, setPurchasedFilter] = useState('');
  const [archived, setArchived] = useState<any[]>([]);
  const [cloudFavs, setCloudFavs] = useState<any[]>([]);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiResult, setAiResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!showPurchasedTab && tab === 'purchased') {
      setTab('bookmarks');
    }
  }, [showPurchasedTab, tab]);

  useEffect(() => {
    if (tab === 'purchased' && showPurchasedTab) {
      setLoading(true);
      api
        .invitePurchased(500)
        .then((r) => setPurchasedItems(Array.isArray(r?.list) ? r.list : []))
        .catch(() => setPurchasedItems([]))
        .finally(() => setLoading(false));
    } else if (tab === 'archive' && exposure.local_archive_search) {
      setLoading(true);
      api.archiveRecent('', 50).then((r) => setArchived(r?.hits || [])).catch(() => setArchived([])).finally(() => setLoading(false));
    } else if (tab === 'cloudFav' && exposure.owner_cloud_favorites) {
      setLoading(true);
      api.selfFavorites(1).then((r) => setCloudFavs(r?.list || [])).catch(() => setCloudFavs([])).finally(() => setLoading(false));
    }
  }, [tab, showPurchasedTab, purchasedRefreshKey, exposure.local_archive_search, exposure.owner_cloud_favorites]);

  const filteredPurchased = useMemo(() => {
    const q = purchasedFilter.trim().toLowerCase();
    if (!q) return purchasedItems;
    return purchasedItems.filter(
      (it) =>
        String(it.title || '').toLowerCase().includes(q) ||
        String(it.subtitle || '').toLowerCase().includes(q) ||
        String(it.invite_code || '').toLowerCase().includes(q) ||
        String(it.item_id || '').toLowerCase().includes(q)
    );
  }, [purchasedItems, purchasedFilter]);

  const runAiImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiPrompt.trim() || loading) return;
    setLoading(true);
    try {
      const r = await api.selfAiImage(aiPrompt.trim());
      setAiResult(r);
    } catch (err: any) {
      setAiResult({ error: err?.message || '生成失败' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="pb-20 md:pb-8">
      <div className="sticky top-0 z-20 bg-[#F7F6F2]/95 backdrop-blur-sm border-b border-[#EBE8E0] px-4 py-2.5 flex items-center gap-4 overflow-x-auto no-scrollbar">
        {showPurchasedTab && (
          <button
            onClick={() => setTab('purchased')}
            className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${
              tab === 'purchased' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'
            }`}
          >
            <ShoppingBag className="w-4 h-4 text-[#C3241E]" /> 我购买的 ({Math.max(purchasedCount, purchasedItems.length)})
            {tab === 'purchased' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        <button onClick={() => setTab('bookmarks')} className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'bookmarks' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
          <Star className="w-4 h-4" /> 本地收藏 ({bookmarks.length})
          {tab === 'bookmarks' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
        </button>
        <button onClick={() => setTab('excerpts')} className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'excerpts' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
          <Quote className="w-4 h-4" /> 摘抄本 ({excerpts.length})
          {tab === 'excerpts' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
        </button>
        <button onClick={() => setTab('history')} className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'history' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
          <History className="w-4 h-4" /> 足迹
          {tab === 'history' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
        </button>
        {exposure.local_archive_search && (
          <button onClick={() => setTab('archive')} className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'archive' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
            <Database className="w-4 h-4" /> 离线库
            {tab === 'archive' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        {exposure.owner_cloud_favorites && (
          <button onClick={() => setTab('cloudFav')} className={`shrink-0 flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'cloudFav' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
            <Cloud className="w-4 h-4 text-[#1D7FA8]" /> 云端收藏
            {tab === 'cloudFav' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
        {exposure.ai_tools && (
          <button onClick={() => setTab('ai')} className={`shrink-0 whitespace-nowrap flex items-center gap-1.5 text-sm pb-1 relative cursor-pointer ${tab === 'ai' ? 'font-bold text-[#1F1E1B]' : 'text-[#8C887E]'}`}>
            <Wand2 className="w-4 h-4 text-purple-600" /> AI 配图
            {tab === 'ai' && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[#C3241E]" />}
          </button>
        )}
      </div>

      <div className="px-4 pt-4 space-y-3">
        {tab === 'purchased' && showPurchasedTab && (
          <div className="space-y-3">
            {/* Compact Quota Pool Summary Banner */}
            <div className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] flex items-center justify-between gap-3 flex-wrap">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  <span className="font-bold text-[#1F1E1B] flex items-center gap-1">
                    <ShoppingBag className="w-3.5 h-3.5 text-[#C3241E]" />
                    <span>已购解锁帖子（永久畅读）</span>
                  </span>
                  {inviteQuota?.metered ? (
                    <span className="px-2 py-0.5 rounded-full bg-[#FCEAEA] text-[#C3241E] font-mono text-[11px] font-semibold">
                      剩余额度 {Math.max(0, Number(inviteQuota.remaining ?? 0))} / {inviteQuota.total} 篇
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-medium">
                      畅读中
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#8C887E]">
                  当前绑定 {inviteQuota?.activeCount ?? inviteQuota?.invites?.length ?? 1} 个有效邀请码 · 点击下方帖子即可直接阅读或导出，不重复扣额
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                {onBatchAddBasket && exposure.batch_download && filteredPurchased.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onBatchAddBasket(
                        filteredPurchased.map((it) => ({
                          kind: it.kind,
                          id: String(it.item_id),
                          title: formatZhitiaoInlineTitle(it.title, { coverPic: it.cover_pic }) || it.title,
                          subtitle: it.subtitle,
                          coverPic: it.cover_pic,
                        })),
                        '我购买的帖子'
                      )
                    }
                    className="px-3 py-1.5 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] border border-[#E5E1D6] text-xs font-medium text-[#1F1E1B] inline-flex items-center gap-1 cursor-pointer transition"
                  >
                    <Package className="w-3.5 h-3.5 text-[#C3241E]" />
                    <span>全部入下载篮</span>
                  </button>
                )}
                {onOpenSwitchInvite && (
                  <button
                    type="button"
                    onClick={onOpenSwitchInvite}
                    className="px-3 py-1.5 rounded-xl bg-[#FCEAEA] hover:bg-[#C3241E] text-[#C3241E] hover:text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>导入 / 管理邀请码</span>
                  </button>
                )}
              </div>
            </div>

            {purchasedItems.length > 4 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#9A968C] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={purchasedFilter}
                  onChange={(e) => setPurchasedFilter(e.target.value)}
                  placeholder="筛选已购买的标题、摘要或邀请码..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-white border border-[#EBE8E0] text-xs focus:outline-none focus:border-[#C3241E]"
                />
              </div>
            )}

            {loading ? (
              <div className="py-12 flex justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-[#C3241E]" />
              </div>
            ) : filteredPurchased.length === 0 ? (
              <div className="bg-white rounded-2xl p-10 text-center text-sm text-[#8C887E] border border-[#EBE8E0] space-y-1.5">
                <p>{purchasedItems.length === 0 ? '你还没有购买解锁过帖子' : '没有匹配筛选条件的已购帖子'}</p>
                {purchasedItems.length === 0 && (
                  <p className="text-xs text-[#9A968C]">在首页、发现、文库或搜索页点击任意文章/范文/真题/练笔完成购买后，会自动收录到这里方便回看。</p>
                )}
              </div>
            ) : (
              filteredPurchased.map((it) => {
                const isReaderKind = it.kind === 'article' || it.kind === 'post' || it.kind === 'topic';
                const cleanTitle = formatZhitiaoInlineTitle(it.title, { coverPic: it.cover_pic }) || it.title;
                const inBasket = Boolean(isReaderKind && isInBasket && isInBasket(it.kind, String(it.item_id)));
                const kindLabel = it.kind === 'post' ? '练笔' : it.kind === 'topic' ? '作文题' : it.kind === 'article' ? '文章' : '合集';
                return (
                  <div
                    key={it.doc_key}
                    className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#C3241E]/40 transition flex items-center gap-3"
                  >
                    <div
                      className={`flex-1 min-w-0 space-y-1 ${isReaderKind ? 'cursor-pointer' : ''}`}
                      onClick={() => {
                        if (!isReaderKind) return;
                        onOpenTarget({
                          kind: it.kind,
                          id: String(it.item_id),
                          title: cleanTitle,
                          subtitle: it.subtitle,
                          coverPic: it.cover_pic,
                        });
                      }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-[#F5F3EE] text-[#6E6B64] font-medium">
                          {kindLabel}
                        </span>
                        <span className="shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/70 font-medium">
                          已购
                        </span>
                        <p className="flex-1 min-w-0 font-serif-zt font-bold text-sm truncate text-[#1F1E1B]">
                          {cleanTitle}
                        </p>
                      </div>
                      {it.subtitle && <p className="text-xs text-[#76736B] truncate">{it.subtitle}</p>}
                      <div className="flex items-center gap-2 flex-wrap text-[10px] text-[#9A968C]">
                        <span className="px-1.5 py-0.5 rounded bg-[#FAF9F6] border border-[#EBE8E0] font-mono text-[#6E6B64]">
                          由 {it.invite_code} 解锁
                        </span>
                        {it.author && <span>{it.author}</span>}
                        {it.unlocked_at > 0 && <span>· {new Date(it.unlocked_at).toLocaleString()}</span>}
                      </div>
                    </div>
                    {isReaderKind && onToggleBasket && exposure.batch_download && (
                      <button
                        type="button"
                        onClick={() =>
                          onToggleBasket({
                            kind: it.kind,
                            id: String(it.item_id),
                            title: cleanTitle,
                            subtitle: it.subtitle,
                            coverPic: it.cover_pic,
                          })
                        }
                        className={`shrink-0 px-2.5 py-1.5 rounded-xl text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition ${
                          inBasket
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-[#F7F6F2] hover:bg-[#FCEAEA] text-[#5E5B54] hover:text-[#C3241E]'
                        }`}
                        title={inBasket ? '移出下载篮' : '加入下载篮'}
                      >
                        {inBasket ? <Check className="w-3.5 h-3.5" /> : <Package className="w-3.5 h-3.5" />}
                        <span className="hidden sm:inline">{inBasket ? '已在篮中' : '下载篮'}</span>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'bookmarks' && (
          bookmarks.length === 0 ? (
            <div className="bg-white rounded-2xl p-10 text-center text-sm text-[#8C887E] border border-[#EBE8E0]">
              还没有本地收藏，阅读文章时点击底部「收藏」即可保存在当前浏览器。
            </div>
          ) : (
            bookmarks.map((b) => {
              const cleanTitle = formatZhitiaoInlineTitle(b.title, { coverPic: b.coverPic });
              return (
                <div key={`${b.kind}:${b.id}`} className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] flex items-center gap-3">
                  <div
                    className="flex-1 min-w-0 cursor-pointer"
                    onClick={() =>
                      onOpenTarget({
                        kind: b.kind,
                        id: b.id,
                        title: cleanTitle,
                        subtitle: b.subtitle,
                        coverPic: b.coverPic,
                        isQuote: b.isQuote,
                      })
                    }
                  >
                    <p className="font-serif-zt font-bold text-sm truncate">{cleanTitle}</p>
                    {b.subtitle && <p className="text-xs text-[#76736B] truncate mt-0.5">{b.subtitle}</p>}
                  </div>
                  <button onClick={() => onRemoveBookmark(b)} className="p-1.5 text-[#9A968C] hover:text-[#C3241E] cursor-pointer">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })
          )
        )}

        {tab === 'excerpts' && (
          <>
            {excerpts.length > 0 && (
              <div className="flex justify-end">
                <button
                  onClick={() => exportExcerptsMarkdown(excerpts)}
                  className="px-3.5 py-1.5 rounded-full bg-[#C3241E] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> 导出全部摘抄 (.md)
                </button>
              </div>
            )}
            {excerpts.length === 0 ? (
              <div className="bg-white rounded-2xl p-10 text-center text-sm text-[#8C887E] border border-[#EBE8E0]">
                阅读正文时用鼠标/手指选中任意金句，即可一键「收入摘抄本」或「生成高清海报」。
              </div>
            ) : (
              excerpts.map((ex) => {
                const cleanQuote = formatQuoteMultiline(ex.text);
                const cleanSource = formatZhitiaoInlineTitle(ex.sourceTitle);
                return (
                  <div key={ex.id} className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-2.5">
                    <p className="font-serif-zt text-sm leading-relaxed text-[#1F1E1B] border-l-3 border-[#D3AF66] pl-3 whitespace-pre-line">
                      {cleanQuote}
                    </p>
                    <div className="flex items-center justify-between text-xs text-[#8C887E]">
                      <span className="truncate">—— 《{cleanSource}》</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => onOpenPoster(cleanQuote, cleanSource, ex.sourceAuthor)}
                          className="text-[#C3241E] hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" /> 海报
                        </button>
                        <button onClick={() => onRemoveExcerpt(ex.id)} className="text-[#9A968C] hover:text-[#C3241E] cursor-pointer">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}

        {tab === 'history' && (
          <>
            {history.length > 0 && (
              <div className="flex justify-end">
                <button onClick={onClearHistory} className="text-xs text-[#8C887E] hover:text-[#C3241E] cursor-pointer">
                  清空阅读足迹
                </button>
              </div>
            )}
            {history.length === 0 ? (
              <div className="bg-white rounded-2xl p-10 text-center text-sm text-[#8C887E] border border-[#EBE8E0]">暂无阅读记录</div>
            ) : (
              history.map((h) => {
                const cleanTitle = formatZhitiaoInlineTitle(h.title, { coverPic: h.coverPic });
                return (
                  <div
                    key={`${h.kind}:${h.id}`}
                    onClick={() =>
                      onOpenTarget({
                        kind: h.kind,
                        id: h.id,
                        title: cleanTitle,
                        subtitle: h.subtitle,
                        coverPic: h.coverPic,
                        isQuote: h.isQuote,
                      })
                    }
                    className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-[#C3241E]/40 cursor-pointer flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-serif-zt font-bold text-sm truncate">{cleanTitle}</p>
                      <p className="text-[11px] text-[#9A968C] mt-0.5">{new Date(h.viewedAt).toLocaleString()}</p>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-[#F2F0EA] text-[#6E6B64] shrink-0 whitespace-nowrap">
                      {h.kind === 'post' ? '练笔' : h.kind === 'topic' ? '作文题' : '文章'}
                    </span>
                  </div>
                );
              })
            )}
          </>
        )}

        {tab === 'archive' && (
          loading ? (
            <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-[#C3241E]" /></div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs text-[#76736B]">以下文章已持久化保存在服务器 SQLite 归档库中，阅读与下载 0 延迟且不消耗任何上游请求：</p>
              {archived.map((h: any) => {
                const cleanTitle = formatZhitiaoInlineTitle(h.title, { coverPic: h.cover_pic });
                return (
                  <div
                    key={h.doc_key}
                    onClick={() =>
                      onOpenTarget({
                        kind: h.kind,
                        id: String(h.item_id),
                        title: cleanTitle,
                        subtitle: h.subtitle,
                        coverPic: h.cover_pic,
                        isQuote: Boolean(h._freeQuote || h.is_quote),
                      })
                    }
                    className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] hover:border-emerald-500/50 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="shrink-0 whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/60 font-medium">已归档</span>
                      <p className="flex-1 min-w-0 font-serif-zt font-bold text-sm truncate">{cleanTitle}</p>
                    </div>
                    {h.snippet && <p className="text-xs text-[#76736B] mt-1 line-clamp-2">{h.snippet}</p>}
                  </div>
                );
              })}
            </div>
          )
        )}

        {tab === 'cloudFav' && exposure.owner_cloud_favorites && (
          loading ? (
            <div className="py-12 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-[#C3241E]" /></div>
          ) : (
            <div className="space-y-2.5">
              {cloudFavs.map((row: any, i: number) => {
                const a = row.article || row;
                if (!a?.id) return null;
                const cleanTitle = formatZhitiaoInlineTitle(a.title, { coverPic: a.coverPic });
                return (
                  <div
                    key={a.id || i}
                    onClick={() =>
                      onOpenTarget({
                        kind: 'article',
                        id: String(a.id),
                        title: cleanTitle,
                        subtitle: a.subtitle,
                        coverPic: a.coverPic,
                        isQuote: Boolean(a._freeQuote),
                      })
                    }
                    className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] cursor-pointer"
                  >
                    <p className="font-serif-zt font-bold text-sm">{cleanTitle}</p>
                    {a.subtitle && <p className="text-xs text-[#76736B] mt-0.5">{a.subtitle}</p>}
                  </div>
                );
              })}
            </div>
          )
        )}

        {tab === 'ai' && exposure.ai_tools && (
          <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
            <p className="text-xs text-[#76736B]">调用纸条 AI 文生图接口生成配图。</p>
            <form onSubmit={runAiImage} className="flex gap-2">
              <input
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="输入画面描述，如：夕阳下的江南老街与撑伞少年..."
                className="flex-1 px-3.5 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-sm focus:outline-none focus:border-[#C3241E]"
              />
              <button type="submit" disabled={loading} className="px-4 py-2 rounded-xl bg-[#C3241E] text-white text-sm font-medium cursor-pointer">
                {loading ? '生成中...' : '生成'}
              </button>
            </form>
            {aiResult && (() => {
              const imgUrls = extractAiImageUrls(aiResult);
              const errMsg = typeof aiResult?.error === 'string' ? aiResult.error : '';
              return (
                <div className="space-y-3">
                  {errMsg ? (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#C3241E]">
                      生成失败：{errMsg}
                    </div>
                  ) : imgUrls.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {imgUrls.map((rawUrl, idx) => {
                        const proxied = mediaSrc(rawUrl);
                        return (
                          <div key={rawUrl} className="rounded-xl overflow-hidden border border-[#EBE8E0] bg-[#FAF9F6]">
                            <img
                              src={proxied}
                              onError={(e) => handleImgError(e, rawUrl)}
                              referrerPolicy="no-referrer"
                              alt={aiPrompt || `AI 配图 ${idx + 1}`}
                              className="w-full max-h-96 object-contain bg-[#F7F6F2]"
                            />
                            <div className="px-3 py-2 flex items-center justify-between gap-2 border-t border-[#EBE8E0]">
                              <span className="text-[11px] text-[#76736B] truncate">AI 配图 #{idx + 1}</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const r = await fetch(proxied, { credentials: 'same-origin' });
                                    if (!r.ok) throw new Error('fetch_failed');
                                    const blob = await r.blob();
                                    const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
                                    triggerDownload(blob, saveFilename(aiPrompt || `ai_image_${idx + 1}`, ext), blob.type || 'image/jpeg');
                                  } catch {
                                    window.open(proxied, '_blank', 'noopener,noreferrer');
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-[#FCEAEA] hover:bg-[#F7D4D3] text-[#C3241E] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                              >
                                <Download className="w-3 h-3" /> 保存图片
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl bg-[#F7F6F2] text-xs text-[#76736B]">
                      未返回可预览的图片地址，请调整描述后重试。
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
};
