import React, { useState } from 'react';
import { Lock, KeyRound, Sparkles, ArrowRight } from 'lucide-react';
import { api, setVisitorToken } from '../../lib/api';

interface Props {
  mode: 'passcode' | 'invite';
  siteTitle: string;
  siteSubtitle: string;
  onUnlocked: () => void;
}

export const VisitorGateScreen: React.FC<Props> = ({ mode, siteTitle, siteSubtitle, onUnlocked }) => {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setLoading(true);
    setErr('');
    try {
      const r = await api.unlockGate(code.trim(), mode);
      if (r.token) setVisitorToken(r.token);
      onUnlocked();
    } catch (e: any) {
      setErr(e?.message || '验证失败，请核对后重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F6F2] flex items-center justify-center p-5">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-sm border border-[#EBE8E0] p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-2xl bg-[#C3241E] text-white flex items-center justify-center shadow-sm">
            {mode === 'invite' ? <KeyRound className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="font-serif-zt text-xl font-bold text-[#1F1E1B]">{siteTitle || '纸条文库'}</h1>
            <p className="text-xs text-[#76736B]">{siteSubtitle || '纯净阅读与检索空间'}</p>
          </div>
        </div>

        <div className="rounded-2xl bg-[#FBF8F1] border border-[#EFE7D5] p-4 mb-6 text-xs text-[#6E6759] leading-relaxed flex items-start gap-2.5">
          <Sparkles className="w-4 h-4 text-[#C3241E] shrink-0 mt-0.5" />
          <span>
            {mode === 'invite'
              ? '本站已开启邀请码访问控制，请输入管理员分享给你的专属邀请码进入阅读与下载（如有多个邀请码，可用空格或逗号分隔一次导入合并额度）。'
              : '本站已开启访问口令保护，请输入访问口令进入阅读与搜索。'}
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#5E5B54] mb-1.5">
              {mode === 'invite' ? '邀请码' : '访问口令'}
            </label>
            <input
              type={mode === 'passcode' ? 'password' : 'text'}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={mode === 'invite' ? '例如：ZT2026VIP（多码可用逗号或空格分隔）' : '请输入口令'}
              autoFocus
              className="w-full px-4 py-3 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-sm focus:outline-none focus:border-[#C3241E] focus:bg-white transition"
            />
          </div>

          {err && <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-2 rounded-lg">{err}</p>}

          <button
            type="submit"
            disabled={loading || !code.trim()}
            className="w-full py-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer"
          >
            {loading ? '正在验证...' : '验证并进入'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
