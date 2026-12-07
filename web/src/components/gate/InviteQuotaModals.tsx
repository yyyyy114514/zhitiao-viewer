import React, { useEffect, useState } from 'react';
import {
  Lock,
  KeyRound,
  RefreshCw,
  ArrowRight,
  X,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Loader2,
  LogOut,
  Package,
  BookOpen,
  Plus,
  Trash2,
  Clock,
} from 'lucide-react';
import type { ContentKind, InviteQuotaInfo } from '../../types';

function formatDurationBrief(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
  return `${mins} 分钟`;
}

export function formatInviteRemainingTime(inv?: {
  expiresAt?: number;
  remainingMs?: number | null;
  expired?: boolean;
  activateOnFirstUse?: boolean;
  durationMs?: number;
  activatedAt?: number;
  pendingActivation?: boolean;
} | null): { label: string; expired: boolean; detail: string } {
  const exp = Number(inv?.expiresAt || 0);
  const durMs = Number(inv?.durationMs || 0);
  const actAt = Number(inv?.activatedAt || 0);
  if (inv?.pendingActivation && durMs > 0) {
    return {
      label: `待首次进站激活（有效 ${formatDurationBrief(durMs)}）`,
      expired: false,
      detail: `首次进入站点即开始倒计时，有效期 ${formatDurationBrief(durMs)}`,
    };
  }
  if (!exp) return { label: '永久有效', expired: false, detail: '无到期时间限制' };
  const ms =
    inv?.remainingMs !== undefined && inv?.remainingMs !== null
      ? Math.max(0, Number(inv.remainingMs))
      : Math.max(0, exp - Date.now());
  if (inv?.expired || ms <= 0) {
    return { label: '已过期', expired: true, detail: `已于 ${new Date(exp).toLocaleString()} 过期` };
  }
  const label = `剩余 ${formatDurationBrief(ms)}`;
  const detail =
    actAt > 0
      ? `首次进站激活：${new Date(actAt).toLocaleString()} · 到期：${new Date(exp).toLocaleString()}`
      : `到期：${new Date(exp).toLocaleString()}`;
  return { label, expired: false, detail };
}

export interface PurchasePromptItem {
  kind: ContentKind;
  id: string;
  title?: string;
  subtitle?: string;
  coverPic?: string;
  isQuote?: boolean;
}

export interface PurchasePromptState {
  mode: 'read' | 'basket' | 'bundle' | 'batch-basket';
  title: string;
  subtitle?: string;
  kindLabel?: string;
  totalCount: number;
  accessibleCount: number;
  lockedItems: PurchasePromptItem[];
  onConfirmUnlockAll: () => Promise<void>;
  onProceedAccessibleOnly?: () => Promise<void> | void;
}

interface PurchaseModalProps {
  prompt: PurchasePromptState | null;
  quota: InviteQuotaInfo | null;
  refreshing: boolean;
  onRefreshQuota: () => Promise<void>;
  onOpenSwitchInvite: () => void;
  onClose: () => void;
}

export const InvitePurchaseModal: React.FC<PurchaseModalProps> = ({
  prompt,
  quota,
  refreshing,
  onRefreshQuota,
  onOpenSwitchInvite,
  onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    setErr('');
    setBusy(false);
  }, [prompt]);

  useEffect(() => {
    if (!prompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prompt, busy, onClose]);

  if (!prompt) return null;

  const cost = Math.max(1, prompt.lockedItems.length);
  const remaining = quota?.metered ? Math.max(0, Number(quota.remaining ?? 0)) : 999999;
  const totalQuota = quota?.total ?? 0;
  const usedQuota = quota?.used ?? 0;
  const canAfford = remaining >= cost;
  const isBatch = prompt.mode === 'bundle' || prompt.mode === 'batch-basket';

  const handleConfirm = async () => {
    if (busy || !canAfford) return;
    setBusy(true);
    setErr('');
    try {
      await prompt.onConfirmUnlockAll();
    } catch (e: any) {
      setErr(e?.message || '购买访问权失败，请稍后重试');
      setBusy(false);
    }
  };

  const handleAccessibleOnly = async () => {
    if (busy || !prompt.onProceedAccessibleOnly) return;
    setBusy(true);
    setErr('');
    try {
      await prompt.onProceedAccessibleOnly();
    } catch (e: any) {
      setErr(e?.message || '操作失败，请重试');
      setBusy(false);
    }
  };

  return (
    <div
      onClick={() => !busy && onClose()}
      className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-[#FAF9F6] text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#EBE8E0] overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-white border-b border-[#EBE8E0] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 ${
                canAfford ? 'bg-[#FCEAEA] text-[#C3241E]' : 'bg-amber-50 text-amber-700'
              }`}
            >
              {isBatch ? <Package className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h3 className="font-serif-zt font-bold text-base leading-tight truncate">
                {canAfford
                  ? isBatch
                    ? '批量购买访问权确认'
                    : prompt.mode === 'basket'
                    ? '购买访问权并加入下载篮'
                    : '购买本帖访问权'
                  : '浏览额度不足'}
              </h3>
              <p className="text-[11px] text-[#8C887E] truncate">
                购买后该帖永久解锁，可无限次浏览、听书与导出
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-2 rounded-full hover:bg-black/5 text-[#6E6B64] cursor-pointer shrink-0 disabled:opacity-40"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Target Info Card */}
          <div className="bg-white rounded-2xl p-3.5 border border-[#EBE8E0] space-y-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              {prompt.kindLabel && (
                <span className="px-2 py-0.5 rounded-full bg-[#F5F3EE] text-[#6E6B64] text-[10px] font-medium">
                  {prompt.kindLabel}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-[#FCEAEA] text-[#C3241E] text-[10px] font-semibold">
                需消耗 {cost} 篇额度
              </span>
            </div>
            <p className="font-serif-zt font-bold text-sm text-[#1F1E1B] leading-snug line-clamp-2">
              {prompt.title}
            </p>
            {prompt.subtitle && (
              <p className="text-[11px] text-[#76736B] line-clamp-2 leading-relaxed">{prompt.subtitle}</p>
            )}
            {isBatch && (
              <p className="text-[11px] text-[#5E5B54] pt-1 border-t border-[#F2F0EA]">
                共 <strong>{prompt.totalCount}</strong> 篇内容：其中已解锁 / 免费金句{' '}
                <strong className="text-emerald-700">{prompt.accessibleCount}</strong> 篇，未购买{' '}
                <strong className="text-[#C3241E]">{cost}</strong> 篇。
              </p>
            )}
          </div>

          {/* Live Quota Box */}
          <div
            className={`rounded-2xl p-4 border space-y-2 ${
              canAfford ? 'bg-[#FBF8F1] border-[#EFE5CE]' : 'bg-rose-50/70 border-rose-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[#6E6759] font-medium flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[#C3241E]" />
                <span>
                  {(quota?.activeCount ?? 1) > 1
                    ? `已合并 ${quota?.activeCount} 个邀请码剩余额度`
                    : '当前邀请码剩余额度'}
                </span>
              </span>
              <span className="font-mono font-bold text-base text-[#1F1E1B]">
                <span className={canAfford ? 'text-[#C3241E]' : 'text-rose-700'}>{remaining}</span>
                <span className="text-xs text-[#8C887E] font-normal"> / {totalQuota} 篇</span>
              </span>
            </div>

            {totalQuota > 0 && (
              <div className="h-1.5 rounded-full bg-black/8 overflow-hidden">
                <div
                  className={`h-full transition-all ${canAfford ? 'bg-[#C3241E]' : 'bg-rose-500'}`}
                  style={{ width: `${Math.min(100, Math.round((remaining / totalQuota) * 100))}%` }}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[11px] text-[#76736B] flex-wrap">
              {canAfford ? (
                <span>
                  本次确认消耗 <strong>{cost}</strong> 篇，购买后剩余 <strong>{remaining - cost}</strong> 篇
                </span>
              ) : (
                <span className="text-rose-700 font-medium flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    剩余额度不足（需 {cost} 篇，仅剩 {remaining} 篇）
                  </span>
                </span>
              )}
              <span className="text-[10px] text-[#9A968C]">已购 {quota?.purchasedCount ?? usedQuota} 篇</span>
            </div>
            {(quota?.activeCount ?? 0) > 1 && (
              <p className="text-[10px] text-[#8C887E] pt-0.5">
                多码智能分配：将优先消耗即将到期的邀请码额度，已购帖自动跨码共享。
              </p>
            )}
          </div>

          <p className="text-[11px] text-[#8C887E] flex items-center gap-1.5 leading-snug">
            <Sparkles className="w-3.5 h-3.5 text-[#D3AF66] shrink-0" />
            <span>短金句与已购买过的帖子均免费不限次查看，也可在「设置」中随时查看剩余额度。</span>
          </p>

          {err && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {err}
            </div>
          )}

          {/* Action Buttons */}
          <div className="space-y-2 pt-1">
            {canAfford ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirm}
                className="w-full py-3 px-4 rounded-2xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer shadow-xs transition"
              >
                {busy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在购买解锁...</span>
                  </>
                ) : (
                  <>
                    <BookOpen className="w-4 h-4" />
                    <span>
                      {prompt.mode === 'read'
                        ? `确认购买并阅读（消耗 ${cost} 额）`
                        : prompt.mode === 'basket'
                        ? `确认购买并加入下载篮（消耗 ${cost} 额）`
                        : prompt.mode === 'batch-basket'
                        ? `消耗 ${cost} 额全部购买并加入下载篮`
                        : `消耗 ${cost} 额全部购买并打包`}
                    </span>
                  </>
                )}
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={refreshing || busy}
                  onClick={() => {
                    setErr('');
                    onRefreshQuota();
                  }}
                  className="py-2.5 px-3 rounded-xl bg-white border border-[#E5E1D6] hover:border-[#C3241E] text-xs font-medium text-[#1F1E1B] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>刷新额度</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onClose();
                    onOpenSwitchInvite();
                  }}
                  className="py-2.5 px-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>导入 / 管理邀请码</span>
                </button>
              </div>
            )}

            {isBatch && prompt.accessibleCount > 0 && prompt.onProceedAccessibleOnly && (
              <button
                type="button"
                disabled={busy}
                onClick={handleAccessibleOnly}
                className="w-full py-2.5 px-4 rounded-xl bg-white border border-[#E5E1D6] hover:border-[#C3241E] text-xs font-medium text-[#1F1E1B] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  {prompt.mode === 'batch-basket'
                    ? `仅将已解锁 / 免费的 ${prompt.accessibleCount} 篇加入下载篮（不扣额度）`
                    : `仅打包已解锁 / 免费的 ${prompt.accessibleCount} 篇（不扣额度）`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="w-full py-2 rounded-xl text-xs text-[#76736B] hover:text-[#1F1E1B] hover:bg-black/5 cursor-pointer disabled:opacity-40 transition"
            >
              取消
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface SwitchInviteModalProps {
  open: boolean;
  quota?: InviteQuotaInfo | null;
  onImportCodes: (codes: string) => Promise<{ importedCount?: number; alreadyBoundCount?: number } | void>;
  onSwitchCode: (code: string) => Promise<void>;
  onRemoveCode?: (code: string) => Promise<{ loggedOut?: boolean } | void>;
  onLogoutInvite?: () => Promise<void>;
  onClose: () => void;
}

export const SwitchInviteModal: React.FC<SwitchInviteModalProps> = ({
  open,
  quota,
  onImportCodes,
  onSwitchCode,
  onRemoveCode,
  onLogoutInvite,
  onClose,
}) => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [removingCode, setRemovingCode] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setCode('');
    setErr('');
    setOkMsg('');
    setBusy(false);
    setRemovingCode(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !removingCode) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, removingCode, onClose]);

  if (!open) return null;

  const boundInvites = quota?.invites || [];
  const hasBound = boundInvites.length > 0;

  const handleImport = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = code.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErr('');
    setOkMsg('');
    try {
      const res = await onImportCodes(clean);
      setCode('');
      if (!hasBound) {
        onClose();
        return;
      }
      const imported = Number(res?.importedCount ?? 0);
      const already = Number(res?.alreadyBoundCount ?? 0);
      if (imported > 0) {
        setOkMsg(`已成功导入 ${imported} 个邀请码，额度与已购帖子已合并生效`);
      } else if (already > 0) {
        setOkMsg('输入的邀请码已在当前额度池中，已为您刷新最新状态');
      } else {
        setOkMsg('邀请码状态已更新');
      }
    } catch (error: any) {
      setErr(error?.message || '邀请码无效、已过期或登录验证次数已用完');
    } finally {
      setBusy(false);
    }
  };

  const handleReplace = async () => {
    const clean = code.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErr('');
    setOkMsg('');
    try {
      await onSwitchCode(clean);
      onClose();
    } catch (error: any) {
      setErr(error?.message || '邀请码无效、已过期或登录验证次数已用完');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (targetCode: string) => {
    if (!onRemoveCode || busy || removingCode) return;
    setRemovingCode(targetCode);
    setErr('');
    setOkMsg('');
    try {
      const res = await onRemoveCode(targetCode);
      if (res?.loggedOut) {
        onClose();
      } else {
        setOkMsg(`已移除邀请码 ${targetCode}`);
      }
    } catch (error: any) {
      setErr(error?.message || '移除失败，请重试');
    } finally {
      setRemovingCode(null);
    }
  };

  return (
    <div
      onClick={() => !busy && !removingCode && onClose()}
      className="fixed inset-0 z-[85] bg-black/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-[#FAF9F6] text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#EBE8E0] overflow-hidden max-h-[88dvh] flex flex-col"
      >
        <div className="px-5 py-4 bg-white border-b border-[#EBE8E0] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#FCEAEA] text-[#C3241E] flex items-center justify-center shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-serif-zt font-bold text-base leading-tight truncate">
                {hasBound ? '管理与导入多个邀请码' : '输入邀请码'}
              </h3>
              <p className="text-[11px] text-[#8C887E] truncate">
                支持绑定多个购买版邀请码合并额度，优先扣减临期码
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy || Boolean(removingCode)}
            onClick={onClose}
            className="p-2 rounded-full hover:bg-black/5 text-[#6E6B64] cursor-pointer shrink-0"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Currently Bound Invites List with Full Self-Limits */}
          {hasBound && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-[#4A4842]">
                  已绑定邀请码（{boundInvites.length} 个 · 生效 {quota?.activeCount ?? 0} 个）
                </span>
                {quota?.metered ? (
                  <span className="font-mono font-semibold text-[#C3241E]">
                    合并余 {Math.max(0, Number(quota.remaining ?? 0))} / {quota.total} 篇
                  </span>
                ) : (
                  <span className="text-emerald-700 font-medium">畅读不限篇</span>
                )}
              </div>

              <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                {boundInvites.map((inv) => {
                  const timeInfo = formatInviteRemainingTime(inv);
                  const exhausted = inv.active && inv.metered && Number(inv.remaining ?? 0) === 0;
                  return (
                    <div
                      key={inv.code}
                      className={`rounded-2xl p-3 border text-xs space-y-1.5 ${
                        !inv.active
                          ? 'bg-rose-50/50 border-rose-200/80'
                          : exhausted
                          ? 'bg-amber-50/40 border-amber-200/80'
                          : 'bg-white border-[#EBE8E0]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span className="font-mono font-bold text-[#1F1E1B]">{inv.code}</span>
                          {inv.note && <span className="text-[11px] text-[#76736B] truncate max-w-[140px]">{inv.note}</span>}
                          {!inv.enabled ? (
                            <span className="px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-medium">已停用</span>
                          ) : inv.expired ? (
                            <span className="px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-medium">已过期</span>
                          ) : exhausted ? (
                            <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-medium">额度已用尽（已购可读）</span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-medium">生效中</span>
                          )}
                        </div>
                        {onRemoveCode && (
                          <button
                            type="button"
                            disabled={busy || Boolean(removingCode)}
                            onClick={() => handleRemove(inv.code)}
                            className="p-1 rounded-lg text-[#9A968C] hover:text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-40 shrink-0"
                            title="移除该邀请码"
                          >
                            {removingCode === inv.code ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px] text-[#5E5B54]">
                        <span className={`inline-flex items-center gap-1 ${timeInfo.expired ? 'text-rose-700 font-medium' : ''}`} title={timeInfo.detail}>
                          <Clock className="w-3 h-3 shrink-0 text-[#9A968C]" />
                          {timeInfo.label}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <BookOpen className="w-3 h-3 shrink-0 text-[#C3241E]" />
                          {inv.metered ? (
                            <span>
                              余 <strong className="font-mono text-[#1F1E1B]">{inv.remaining ?? 0}</strong> / {inv.total} 篇（已购 {inv.used}）
                            </span>
                          ) : (
                            <span className="text-emerald-700">不限篇数</span>
                          )}
                        </span>
                      </div>
                      {(inv.expiresAt > 0 || inv.pendingActivation) && (
                        <p className="text-[10px] text-[#9A968C]">{timeInfo.detail}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Add / Import or Replace Form */}
          <form onSubmit={handleImport} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#5E5B54] mb-1.5">
                {hasBound ? '追加导入邀请码（支持一次粘贴多个，用空格、逗号或换行分隔）' : '输入邀请码（可一次填多个，用空格或逗号分隔）'}
              </label>
              <textarea
                rows={2}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="例如：CODE001, CODE002"
                autoFocus={!hasBound}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-[#E5E1D6] text-sm font-mono focus:outline-none focus:border-[#C3241E] transition resize-none"
              />
            </div>

            {err && (
              <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-2 rounded-xl border border-[#F3D1D0]">
                {err}
              </p>
            )}
            {okMsg && (
              <p className="text-xs text-emerald-700 bg-emerald-50 px-3 py-2 rounded-xl border border-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{okMsg}</span>
              </p>
            )}

            <button
              type="submit"
              disabled={busy || !code.trim()}
              className="w-full py-2.5 rounded-2xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : hasBound ? <Plus className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />}
              <span>{busy ? '正在验证...' : hasBound ? '追加导入（合并参与额度分配）' : '验证并启用邀请码'}</span>
            </button>

            {hasBound && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || !code.trim()}
                  onClick={handleReplace}
                  className="py-2 px-3 rounded-xl bg-white border border-[#E5E1D6] hover:border-[#C3241E] disabled:opacity-40 text-xs font-medium text-[#4A4842] cursor-pointer transition"
                >
                  替换为以上邀请码
                </button>
                {onLogoutInvite && (
                  <button
                    type="button"
                    disabled={busy || Boolean(removingCode)}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onLogoutInvite();
                        onClose();
                      } catch (error: any) {
                        setErr(error?.message || '退出失败');
                        setBusy(false);
                      }
                    }}
                    className="py-2 px-3 rounded-xl bg-white border border-[#E5E1D6] hover:border-rose-300 text-xs text-[#6E6B64] hover:text-rose-700 flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>退出全部邀请码</span>
                  </button>
                )}
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};
