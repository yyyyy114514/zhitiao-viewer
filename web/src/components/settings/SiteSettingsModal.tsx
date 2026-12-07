import React, { useEffect, useState } from 'react';
import {
  X,
  Settings,
  Check,
  GraduationCap,
  Type,
  Columns2,
  RotateCcw,
  Image as ImageIcon,
  Sparkles,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Info,
  ExternalLink,
  Download,
  HelpCircle,
  KeyRound,
  RefreshCw,
  Clock,
} from 'lucide-react';
import type { InviteQuotaInfo, PaperTheme, ReaderPrefs } from '../../types';
import { formatInviteRemainingTime } from '../gate/InviteQuotaModals';
import { GRADE_META, type GradeCode } from '../../lib/gradeFilter';
import {
  CLOUD_FONTS,
  getCloudFontSpec,
  type CachedFontMeta,
  type CloudFontId,
  type FontDownloadProgress,
} from '../../lib/cloudFonts';

export interface FontNotice {
  type: 'ok' | 'err';
  text: string;
}

interface Props {
  open: boolean;
  prefs: ReaderPrefs;
  gateMode?: 'open' | 'passcode' | 'invite';
  inviteQuota?: InviteQuotaInfo | null;
  quotaRefreshing?: boolean;
  onRefreshQuota?: () => Promise<void>;
  onOpenSwitchInvite?: () => void;
  defaultMediaProxy?: boolean;
  basketCount?: number;
  onOpenBasket?: () => void;
  cachedFonts: Record<string, CachedFontMeta>;
  fontProgress: FontDownloadProgress | null;
  fontNotice?: FontNotice | null;
  onSelectOrDownloadFont: (id: CloudFontId) => void;
  onDeleteCachedFont: (id: CloudFontId) => void;
  onClearAllFonts: () => void;
  onUpdatePrefs: (next: ReaderPrefs) => void;
  onRestartOnboarding?: () => void;
  onClose: () => void;
}

const GRADE_ORDER: GradeCode[] = ['2', '1', '3', 'all'];

function fmtFontBytes(bytes: number): string {
  if (!bytes) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const SiteSettingsModal: React.FC<Props> = ({
  open,
  prefs,
  gateMode = 'open',
  inviteQuota = null,
  quotaRefreshing = false,
  onRefreshQuota,
  onOpenSwitchInvite,
  defaultMediaProxy = false,
  basketCount = 0,
  onOpenBasket,
  cachedFonts,
  fontProgress,
  fontNotice,
  onSelectOrDownloadFont,
  onDeleteCachedFont,
  onClearAllFonts,
  onUpdatePrefs,
  onRestartOnboarding,
  onClose,
}) => {
  const effectiveMediaProxy = prefs.mediaProxy !== undefined ? prefs.mediaProxy : defaultMediaProxy;
  const activeFontId = (prefs.fontFamily || 'system') as CloudFontId;
  const showNotes = prefs.showNotes !== false;
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const cachedList = Object.values(cachedFonts);
  const totalCachedBytes = cachedList.reduce((sum, m) => sum + (m.totalBytes || 0), 0);

  const handleClearFontCache = async () => {
    setClearingCache(true);
    try {
      await onClearAllFonts();
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[65] bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        data-tour="settings-modal-card"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-[#FAF9F6] text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#EBE8E0] overflow-hidden max-h-[88dvh] flex flex-col"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-white border-b border-[#EBE8E0] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FCEAEA] text-[#C3241E] flex items-center justify-center">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-serif-zt font-bold text-base leading-tight">网站设置</h2>
              <p className="text-[11px] text-[#8C887E]">偏好仅保存在当前浏览器，随时可调整</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-full hover:bg-black/5 text-[#6E6B64] cursor-pointer"
            aria-label="关闭设置"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Settings Sections */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Section 0: 邀请码与浏览额度（邀请码门禁模式可见，支持多码与自身限制透明查看） */}
          {gateMode === 'invite' && (
            <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
                  <KeyRound className="w-4 h-4 text-[#C3241E]" />
                  <span>邀请码与限制详情</span>
                </div>
                {inviteQuota && (
                  <span className="px-2 py-0.5 rounded-full bg-[#FAF9F6] border border-[#E5E1D6] font-mono text-[11px] font-semibold text-[#4A4842]">
                    {(inviteQuota.invites?.length ?? 0) > 1
                      ? `已绑定 ${inviteQuota.invites?.length} 个邀请码`
                      : inviteQuota.code}
                  </span>
                )}
              </div>

              {inviteQuota ? (
                <div className="space-y-2.5">
                  {inviteQuota.metered ? (
                    <div className="rounded-xl bg-[#FBF8F1] border border-[#EFE5CE] p-3.5 space-y-2">
                      <div className="flex items-baseline justify-between gap-2 flex-wrap">
                        <span className="text-xs text-[#6E6759] font-medium">
                          {(inviteQuota.activeCount ?? 1) > 1 ? '合并总剩余可购额度' : '剩余可购帖子额度'}
                        </span>
                        <span className="font-mono text-lg font-bold text-[#C3241E]">
                          {Math.max(0, Number(inviteQuota.remaining ?? 0))}
                          <span className="text-xs font-normal text-[#8C887E]"> / {inviteQuota.total} 篇</span>
                        </span>
                      </div>
                      {inviteQuota.total > 0 && (
                        <div className="h-1.5 rounded-full bg-black/8 overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              Number(inviteQuota.remaining ?? 0) > 0 ? 'bg-[#C3241E]' : 'bg-rose-500'
                            }`}
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round((Math.max(0, Number(inviteQuota.remaining ?? 0)) / inviteQuota.total) * 100)
                              )}%`,
                            }}
                          />
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#76736B] flex-wrap">
                        <span>已购解锁 {inviteQuota.purchasedCount ?? inviteQuota.used} 篇（书房「我购买的」可随时回看）</span>
                        <span>短金句免费</span>
                      </div>
                      {(inviteQuota.activeCount ?? 0) > 1 && (
                        <p className="text-[10px] text-[#8C887E]">
                          多码分配规则：优先消耗即将到期的邀请码额度，已购帖子跨码共享不重复扣费。
                        </p>
                      )}
                    </div>
                  ) : (
                    (() => {
                      const hasMixedMetered = Boolean(inviteQuota.invites?.some((x) => x.active && x.metered));
                      const unmExp =
                        inviteQuota.unmeteredExpiresAt !== undefined
                          ? inviteQuota.unmeteredExpiresAt
                          : inviteQuota.expiresAt;
                      const unmRem =
                        inviteQuota.unmeteredRemainingMs !== undefined
                          ? inviteQuota.unmeteredRemainingMs
                          : inviteQuota.remainingMs;
                      const unmTime = formatInviteRemainingTime({ expiresAt: unmExp, remainingMs: unmRem });
                      return (
                        <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-3.5 py-2.5 space-y-1 text-xs">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-emerald-800 font-medium">当前有效邀请码含畅读权限，不限篇数浏览</span>
                            <span className="text-[11px] text-emerald-700 font-medium">
                              畅读{unmTime.label}
                            </span>
                          </div>
                          {hasMixedMetered && unmExp > 0 && (
                            <p className="text-[10px] text-emerald-700/80">
                              畅读权限到期后将自动无缝切换为其余有效计费码的剩余额度。
                            </p>
                          )}
                        </div>
                      );
                    })()
                  )}

                  {/* Per-Invite Self-Limits Breakdown (Remaining Days, Quota, Verification Uses) */}
                  {Array.isArray(inviteQuota.invites) && inviteQuota.invites.length > 0 && (
                    <div className="space-y-1.5">
                      {inviteQuota.invites.map((inv) => {
                        const tInfo = formatInviteRemainingTime(inv);
                        const exhausted = inv.active && inv.metered && Number(inv.remaining ?? 0) === 0;
                        return (
                          <div
                            key={inv.code}
                            className={`rounded-xl px-3 py-2.5 border text-[11px] space-y-1 ${
                              !inv.active
                                ? 'bg-rose-50/50 border-rose-200/70'
                                : 'bg-[#FAF9F6] border-[#EBE8E0]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono font-bold text-xs text-[#1F1E1B]">{inv.code}</span>
                                {inv.note && <span className="text-[#8C887E] truncate max-w-[140px]">· {inv.note}</span>}
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                                  !inv.active
                                    ? 'bg-rose-100 text-rose-700'
                                    : exhausted
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                {!inv.enabled ? '已停用' : inv.expired ? '已过期' : exhausted ? '额度用尽' : '生效中'}
                              </span>
                            </div>
                            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[#5E5B54]">
                              <span className={`inline-flex items-center gap-1 ${tInfo.expired ? 'text-rose-700 font-medium' : ''}`} title={tInfo.detail}>
                                <Clock className="w-3 h-3 text-[#9A968C] shrink-0" />
                                <span>{tInfo.label}</span>
                              </span>
                              <span>
                                {inv.metered
                                  ? `单码额度：余 ${inv.remaining ?? 0} / ${inv.total} 篇（已购 ${inv.used}）`
                                  : '单码额度：不限篇数'}
                              </span>
                            </div>
                            {(inv.expiresAt > 0 || inv.pendingActivation) && (
                              <p className="text-[10px] text-[#9A968C]">{tInfo.detail}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] px-3.5 py-2.5 text-xs text-[#6E6B64]">
                  当前以管理员免密会话访问（不受邀请码计费限制），如需体验或导入指定邀请码可点击下方按钮。
                </div>
              )}

              <div className="flex items-center gap-2 flex-wrap">
                {onRefreshQuota && (
                  <button
                    type="button"
                    disabled={quotaRefreshing}
                    onClick={() => onRefreshQuota()}
                    className="flex-1 min-w-[110px] py-2 px-3 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] border border-[#E5E1D6] text-xs font-medium text-[#1F1E1B] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${quotaRefreshing ? 'animate-spin' : ''}`} />
                    <span>{quotaRefreshing ? '刷新中...' : '刷新状态'}</span>
                  </button>
                )}
                {onOpenSwitchInvite && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSwitchInvite();
                    }}
                    className="flex-1 min-w-[120px] py-2 px-3 rounded-xl bg-[#FCEAEA] hover:bg-[#C3241E] text-[#C3241E] hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{inviteQuota ? '导入 / 管理邀请码' : '使用邀请码预览'}</span>
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Section 1: 学段切换 */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
              <GraduationCap className="w-4 h-4 text-[#C3241E]" />
              <span>学习学段</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {GRADE_ORDER.map((g) => {
                const info = GRADE_META[g];
                const active = prefs.grade === g;
                return (
                  <button
                    key={g}
                    onClick={() => onUpdatePrefs({ ...prefs, grade: g })}
                    className={`p-3 rounded-2xl border text-left transition cursor-pointer relative ${
                      active
                        ? 'bg-[#FCEAEA]/70 border-[#C3241E] ring-1 ring-[#C3241E]/20'
                        : 'bg-white border-[#EBE8E0] hover:border-[#D5CFC0]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`font-serif-zt font-bold text-sm ${active ? 'text-[#C3241E]' : 'text-[#1F1E1B]'}`}>
                        {info.label}
                      </span>
                      {active && (
                        <span className="w-4 h-4 rounded-full bg-[#C3241E] text-white flex items-center justify-center">
                          <Check className="w-2.5 h-2.5" />
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#76736B] mt-1 leading-snug">{info.desc}</p>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[#8C887E] leading-relaxed">
              切换后将自动联动范文题库、精选合集、范文月刊、学习计划与首页/发现精选内容。
            </p>
          </section>

          {/* Section 2: 默认阅读排版 */}
          <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
              <Type className="w-4 h-4 text-[#C3241E]" />
              <span>阅读排版默认项</span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-[#6E6B64]">正文字号 ({prefs.fontSize}px)</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onUpdatePrefs({ ...prefs, fontSize: Math.max(14, prefs.fontSize - 1) })}
                  className="px-3 py-1 rounded-lg bg-[#F2F0EA] hover:bg-[#E7E3D9] cursor-pointer"
                >
                  A-
                </button>
                <button
                  onClick={() => onUpdatePrefs({ ...prefs, fontSize: Math.min(23, prefs.fontSize + 1) })}
                  className="px-3 py-1 rounded-lg bg-[#F2F0EA] hover:bg-[#E7E3D9] cursor-pointer"
                >
                  A+
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-[#6E6B64]">段落行距</span>
              <div className="flex items-center gap-1.5">
                {[
                  [1.6, '紧凑'],
                  [1.9, '舒适'],
                  [2.2, '宽松'],
                ].map(([lh, label]) => (
                  <button
                    key={String(lh)}
                    onClick={() => onUpdatePrefs({ ...prefs, lineHeight: Number(lh) })}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                      prefs.lineHeight === Number(lh) ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-0.5">
              {([
                ['light', '原版暖白', 'bg-white border-[#DDD] text-[#222]'],
                ['parchment', '护眼羊皮', 'bg-[#F4ECD8] border-[#DFCFA8] text-[#2E261B]'],
                ['dark', '深色夜间', 'bg-[#161618] border-[#333] text-white'],
              ] as Array<[PaperTheme, string, string]>).map(([th, label, cls]) => (
                <button
                  key={th}
                  onClick={() => onUpdatePrefs({ ...prefs, theme: th })}
                  className={`py-2 rounded-xl text-xs border cursor-pointer transition ${cls} ${
                    prefs.theme === th ? 'ring-2 ring-[#C3241E]' : ''
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#F2F0EA] text-xs">
              <div className="min-w-0">
                <p className="font-medium text-[#1F1E1B]">网页浏览显示范文「注」旁批</p>
                <p className="text-[11px] text-[#8C887E] leading-snug mt-0.5">
                  开启后可在阅读页点击高亮段落查看名师解析，导出文件与打印时自动隐藏。
                </p>
              </div>
              <button
                onClick={() => onUpdatePrefs({ ...prefs, showNotes: !showNotes })}
                className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  showNotes ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                }`}
              >
                {showNotes ? '已开启' : '已隐藏'}
              </button>
            </div>
          </section>

          {/* Section 2.5: 阅读字体 */}
          <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
                <Sparkles className="w-4 h-4 text-[#C3241E]" />
                <span>阅读字体</span>
              </div>
              {cachedList.length > 0 && (
                <button
                  onClick={handleClearFontCache}
                  disabled={clearingCache || Boolean(fontProgress)}
                  className="text-[11px] text-[#8C887E] hover:text-[#C3241E] disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3 h-3" /> 清空缓存 ({cachedList.length}款 · {fmtFontBytes(totalCachedBytes)})
                </button>
              )}
            </div>

            <p className="text-[11px] text-[#8C887E] leading-relaxed">
              提供 11 款开源与免费商用中文字体，完整下载并缓存至本地浏览器后启用。
            </p>

            {fontProgress && (
              <div className="p-3 rounded-xl bg-[#FCEAEA]/60 border border-[#C3241E]/25 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#9C1E19] font-medium">
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span className="truncate">
                      正在下载「{getCloudFontSpec(fontProgress.fontId).name}」 {fontProgress.done}/{fontProgress.total} · {fmtFontBytes(fontProgress.loadedBytes)}
                    </span>
                  </span>
                  <span className="font-mono shrink-0">{fontProgress.percent}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-white/80 overflow-hidden">
                  <div
                    className="h-full bg-[#C3241E] transition-all duration-150"
                    style={{ width: `${fontProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {fontNotice && !fontProgress && (
              <div
                className={`px-3 py-2 rounded-xl text-[11px] flex items-center gap-2 ${
                  fontNotice.type === 'err' ? 'bg-[#FBF5E6] text-[#8A5D12]' : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                {fontNotice.type === 'err' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="leading-snug">{fontNotice.text}</span>
              </div>
            )}

            <div className="space-y-2">
              {CLOUD_FONTS.map((font) => {
                const active = activeFontId === font.id;
                const meta = cachedFonts[font.id];
                const isReady = font.id === 'system' || Boolean(meta);
                const isDownloadingThis = fontProgress?.fontId === font.id;
                const busyOther = Boolean(fontProgress && !isDownloadingThis);

                return (
                  <div
                    key={font.id}
                    className={`w-full p-3 rounded-2xl border text-left transition ${
                      active
                        ? 'bg-[#FCEAEA]/60 border-[#C3241E] ring-1 ring-[#C3241E]/20'
                        : 'bg-[#FAF9F6] border-[#EBE8E0]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`font-bold text-sm ${active ? 'text-[#C3241E]' : 'text-[#1F1E1B]'}`}>
                            {font.name}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-[#E5E1D6] text-[#76736B] whitespace-nowrap">
                            {font.badge}
                          </span>
                          {meta ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium whitespace-nowrap">
                              已下载 {fmtFontBytes(meta.totalBytes)}
                            </span>
                          ) : font.id !== 'system' ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F2F0EA] text-[#8C887E] whitespace-nowrap">
                              未下载
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[11px] text-[#76736B] mt-1 leading-snug">{font.desc}</p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isDownloadingThis ? (
                          <span className="px-2.5 py-1.5 rounded-xl bg-[#FCEAEA] text-[#C3241E] text-[11px] font-medium flex items-center gap-1 whitespace-nowrap">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {fontProgress.percent}%
                          </span>
                        ) : active ? (
                          <span className="px-2.5 py-1.5 rounded-xl bg-[#C3241E] text-white text-[11px] font-medium flex items-center gap-1 whitespace-nowrap">
                            <Check className="w-3 h-3" /> 使用中
                          </span>
                        ) : isReady ? (
                          <button
                            onClick={() => onSelectOrDownloadFont(font.id)}
                            disabled={busyOther}
                            className="px-3 py-1.5 rounded-xl bg-[#1F1E1B] hover:bg-black disabled:opacity-40 text-white text-[11px] font-medium cursor-pointer transition whitespace-nowrap"
                          >
                            应用
                          </button>
                        ) : (
                          <button
                            onClick={() => onSelectOrDownloadFont(font.id)}
                            disabled={busyOther}
                            className="px-2.5 py-1.5 rounded-xl bg-[#FCEAEA] hover:bg-[#C3241E] text-[#C3241E] hover:text-white disabled:opacity-40 text-[11px] font-medium flex items-center gap-1 cursor-pointer transition whitespace-nowrap"
                          >
                            <Download className="w-3 h-3" />
                            下载并应用
                          </button>
                        )}

                        {meta && !isDownloadingThis && (
                          <button
                            onClick={() => onDeleteCachedFont(font.id)}
                            disabled={Boolean(fontProgress)}
                            className="p-1.5 rounded-lg text-[#9A968C] hover:text-[#C3241E] hover:bg-black/5 disabled:opacity-30 cursor-pointer"
                            title={`删除「${font.name}」本机缓存`}
                            aria-label={`删除${font.name}缓存`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isDownloadingThis && (
                      <div className="mt-2 h-1.5 rounded-full bg-[#EFECE4] overflow-hidden">
                        <div
                          className="h-full bg-[#C3241E] transition-all duration-150"
                          style={{ width: `${fontProgress.percent}%` }}
                        />
                      </div>
                    )}

                    <p
                      className="mt-1.5 text-sm text-[#2C2A26] truncate"
                      style={isReady ? { fontFamily: font.stack } : undefined}
                    >
                      {font.preview}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Section 3: 图片加载与 Tunnel 代理加速 */}
          <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
              <ImageIcon className="w-4 h-4 text-[#C3241E]" />
              <span>图片与公网隧道加载</span>
            </div>
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <p className="font-medium text-[#1F1E1B]">全部图片经本站缓存代理</p>
                <p className="text-[11px] text-[#8C887E] leading-snug mt-0.5">
                  默认直连并在加载失败时自动回退代理；若经公网隧道或代理网络出现图片加载慢/裂图，可开启此项。
                </p>
              </div>
              <button
                onClick={() => onUpdatePrefs({ ...prefs, mediaProxy: !effectiveMediaProxy })}
                className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  effectiveMediaProxy ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                }`}
              >
                {effectiveMediaProxy ? '已开启代理' : '自动回退'}
              </button>
            </div>
          </section>

          {/* Section 3.5: 下载篮悬浮球（全端可用） */}
          <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
                <Download className="w-4 h-4 text-[#C3241E]" />
                <span>下载篮悬浮球</span>
              </div>
              {!prefs.basketBallHidden && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdatePrefs({
                      ...prefs,
                      basketPeekSec: 1.5,
                      basketBallSide: 'right',
                      basketBallYRatio: 0.76,
                    })
                  }
                  className="px-2.5 py-1 rounded-lg bg-[#F2F0EA] hover:bg-[#E7E3D9] text-[11px] text-[#4A4842] flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> 重置位置
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <p className="font-medium text-[#1F1E1B]">显示下载篮悬浮球</p>
                <p className="text-[11px] text-[#8C887E] leading-snug mt-0.5">
                  {prefs.basketBallHidden
                    ? '已关闭页面悬浮球；需要批量打包时可从此处或左边栏打开下载篮。'
                    : '开启后可自由拖动并吸边半隐；鼠标移过或手机轻触弹出停留设定时长。'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onUpdatePrefs({ ...prefs, basketBallHidden: !prefs.basketBallHidden })}
                className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  !prefs.basketBallHidden ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                }`}
              >
                {!prefs.basketBallHidden ? '已开启' : '已关闭'}
              </button>
            </div>

            {prefs.basketBallHidden ? (
              basketCount > 0 && onOpenBasket ? (
                <button
                  type="button"
                  onClick={onOpenBasket}
                  className="w-full py-2 px-3 rounded-xl bg-[#FCEAEA] hover:bg-[#F7D4D3] text-[#C3241E] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>打开下载篮（已选 {basketCount} 篇）</span>
                </button>
              ) : null
            ) : (
              <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-[11px] font-medium text-[#5E5B54]">吸边弹出停留时长（秒）</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0.3}
                      max={15}
                      step={0.1}
                      value={Number(prefs.basketPeekSec) > 0 ? prefs.basketPeekSec : 1.5}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 0.3 && val <= 15) {
                          onUpdatePrefs({ ...prefs, basketPeekSec: Math.round(val * 10) / 10 });
                        }
                      }}
                      className="w-20 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D6] font-mono text-xs text-right focus:outline-none focus:border-[#C3241E]"
                    />
                    <span className="text-[11px] text-[#8C887E]">秒</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[0.8, 1.5, 2.5, 5.0].map((sec) => {
                    const cur = Number(prefs.basketPeekSec) > 0 ? Number(prefs.basketPeekSec) : 1.5;
                    const active = Math.abs(cur - sec) < 0.05;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => onUpdatePrefs({ ...prefs, basketPeekSec: sec })}
                        className={`px-2 py-0.5 rounded-md border text-[11px] cursor-pointer transition ${
                          active
                            ? 'bg-[#FCEAEA] border-[#C3241E]/40 text-[#C3241E] font-medium'
                            : 'bg-white border-[#E5E1D6] text-[#6E6B64] hover:border-[#C3241E]/40'
                        }`}
                      >
                        {sec}s{sec === 1.5 ? ' 默认' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Section 4: 横屏分栏与边栏布局 */}
          <section className="hidden md:block bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
              <Columns2 className="w-4 h-4 text-[#C3241E]" />
              <span>横屏分栏与边栏布局</span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <div>
                <p className="font-medium text-[#1F1E1B]">左右分栏阅读模式</p>
                <p className="text-[11px] text-[#8C887E]">关闭后收起右侧工作台，以单栏宽屏浏览</p>
              </div>
              <button
                onClick={() => onUpdatePrefs({ ...prefs, splitCollapsed: !prefs.splitCollapsed })}
                className={`px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                  !prefs.splitCollapsed ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                }`}
              >
                {!prefs.splitCollapsed ? '已开启分栏' : '已收起分栏'}
              </button>
            </div>

            <div className="pt-2.5 border-t border-[#F2F0EA] space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-[#1F1E1B]">左边栏自动隐藏</p>
                  <p className="text-[11px] text-[#8C887E] leading-snug mt-0.5">
                    开启后不用时自动收起，鼠标移至屏幕最左边缘自动展开，离开边栏后自动重新收起。
                  </p>
                </div>
                <button
                  onClick={() =>
                    onUpdatePrefs({
                      ...prefs,
                      navAutoHide: !prefs.navAutoHide,
                      navCollapsed: false,
                    })
                  }
                  className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                    prefs.navAutoHide ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                  }`}
                >
                  {prefs.navAutoHide ? '已开启' : '已关闭'}
                </button>
              </div>

              <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-[11px] font-medium text-[#5E5B54]">鼠标离开后自动收起延时（秒）</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0.2}
                      max={15}
                      step={0.1}
                      value={Number(prefs.navAutoHideSec) > 0 ? prefs.navAutoHideSec : 1.5}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 0.2 && val <= 15) {
                          onUpdatePrefs({ ...prefs, navAutoHideSec: Math.round(val * 10) / 10 });
                        }
                      }}
                      className="w-20 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D6] font-mono text-xs text-right focus:outline-none focus:border-[#C3241E]"
                    />
                    <span className="text-[11px] text-[#8C887E]">秒</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[0.5, 1.0, 1.5, 2.5, 5.0].map((sec) => {
                    const cur = Number(prefs.navAutoHideSec) > 0 ? Number(prefs.navAutoHideSec) : 1.5;
                    const active = Math.abs(cur - sec) < 0.05;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => onUpdatePrefs({ ...prefs, navAutoHideSec: sec })}
                        className={`px-2 py-0.5 rounded-md border text-[11px] cursor-pointer transition ${
                          active
                            ? 'bg-[#FCEAEA] border-[#C3241E]/40 text-[#C3241E] font-medium'
                            : 'bg-white border-[#E5E1D6] text-[#6E6B64] hover:border-[#C3241E]/40'
                        }`}
                      >
                        {sec}s{sec === 1.5 ? ' 默认' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs pt-2 border-t border-[#F2F0EA]">
              <span className="text-[#6E6B64]">当前左侧列表宽度：{prefs.feedWidth || 440}px</span>
              <button
                onClick={() => onUpdatePrefs({ ...prefs, feedWidth: 440, navCollapsed: false, navAutoHide: false, navAutoHideSec: 1.5 })}
                className="px-2.5 py-1 rounded-lg bg-[#F2F0EA] hover:bg-[#E7E3D9] text-[#4A4842] flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> 恢复默认
              </button>
            </div>
          </section>

          {/* Section 5: 新手引导与关于 */}
          <section className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-3">
            {onRestartOnboarding && (
              <div className="p-3.5 rounded-2xl bg-gradient-to-r from-[#FCEAEA]/80 via-[#FAF5E8]/80 to-[#FAF9F6] border border-[#F2D2D0] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#8D1B17]">
                    <HelpCircle className="w-4 h-4 text-[#C3241E] shrink-0" />
                    <span>新手功能引导教程</span>
                  </div>
                  <p className="text-[11px] text-[#6E6B64] mt-0.5 leading-snug">
                    重新浏览当前设备专属交互教程，快速掌握高级搜索、PDF/听书下载与悬浮球用法
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRestartOnboarding();
                  }}
                  className="shrink-0 px-3.5 py-2 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-semibold cursor-pointer shadow-xs transition whitespace-nowrap"
                >
                  重新打开
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-xs font-bold text-[#4A4842]">
              <Info className="w-4 h-4 text-[#C3241E]" />
              <span>关于</span>
            </div>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#C3241E] text-white flex items-center justify-center font-serif-zt font-bold text-lg shrink-0 shadow-xs">
                纸
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-serif-zt font-bold text-sm text-[#1F1E1B]">纸条阅览器</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#FCEAEA] text-[#C3241E] text-[10px] font-semibold whitespace-nowrap">
                    版本 1.0.2
                  </span>
                </div>
                <p className="text-[11px] text-[#76736B] mt-0.5 leading-snug">
                  登录自有「作文纸条」付费会员账号，提供多端沉浸阅览、客户端长图生成与全格式下载导出服务。
                </p>
              </div>
            </div>

            <a
              href="https://github.com/yyyyy114514/zhitiao-viewer"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F2F0EA] border border-[#EBE8E0] text-xs text-[#2C2A26] transition"
            >
              <span className="flex items-center gap-2 min-w-0">
                <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current text-[#1F1E1B] shrink-0" aria-hidden="true">
                  <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
                </svg>
                <span className="font-mono text-[11px] truncate">github.com/yyyyy114514/zhitiao-viewer</span>
              </span>
              <ExternalLink className="w-3.5 h-3.5 text-[#8C887E] shrink-0" />
            </a>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-white border-t border-[#EBE8E0] flex items-center justify-between shrink-0">
          <span className="text-[11px] text-[#9A968C]">纸条阅览器 · 版本 1.0.2</span>
          <button
            onClick={onClose}
            className="px-5 py-1.5 rounded-full bg-[#1F1E1B] text-white text-xs font-medium cursor-pointer hover:bg-black transition"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
