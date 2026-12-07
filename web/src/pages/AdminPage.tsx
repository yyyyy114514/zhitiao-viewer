import React, { useEffect, useRef, useState } from 'react';
import {
  Shield,
  Sliders,
  KeyRound,
  UserCheck,
  Database,
  Ban,
  ScrollText,
  Activity,
  LogOut,
  RefreshCw,
  Play,
  Pause,
  Trash2,
  Plus,
  Copy,
  CheckCircle2,
  AlertTriangle,
  WifiOff,
  Lock,
  Eye,
  EyeOff,
  Download,
  Upload,
  HardDrive,
  Loader2,
  Image as ImageIcon,
  HelpCircle,
} from 'lucide-react';
import { adminApi, isAdminAuthedHint, setAdminToken } from '../lib/api';
import { AdminTutorialModal } from '../components/admin/AdminTutorialModal';

function fmtBytes(n?: number): string {
  const v = Number(n || 0);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtDurationCompact(ms: number): string {
  const totalMin = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h >= 24
    ? `${Math.floor(h / 24)}天${h % 24 > 0 ? `${h % 24}小时` : ''}`
    : h > 0
    ? `${h}小时${m > 0 ? `${m}分` : ''}`
    : `${m}分钟`;
}

function fmtInviteExpiry(invOrTs?: any): { label: string; expired: boolean; pending?: boolean } {
  const isObj = invOrTs && typeof invOrTs === 'object';
  const ts = Number(isObj ? invOrTs.expires_at : invOrTs || 0);
  const durMs = Number(isObj ? invOrTs.duration_ms : 0);
  const actMode = Boolean(isObj && invOrTs.activate_on_first_use);
  const actAt = Number(isObj ? invOrTs.activated_at : 0);
  if (isObj && (invOrTs.pending_activation || (actMode && durMs > 0 && !actAt && !ts))) {
    return { label: `待激活 · 首次进站后有效 ${fmtDurationCompact(durMs)}`, expired: false, pending: true };
  }
  if (!ts || ts <= 0) return { label: '永久有效', expired: false };
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return { label: '已过期', expired: true };
  const d = new Date(ts);
  const pad = (x: number) => String(x).padStart(2, '0');
  const until = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const remain = fmtDurationCompact(diffMs);
  const prefix = actMode && actAt > 0 ? '已激活 · 剩余' : '剩余';
  return { label: `${prefix} ${remain}（至 ${until}）`, expired: false };
}

type AdminTab = 'overview' | 'exposure' | 'gate' | 'account' | 'archive' | 'security' | 'logs';

const EXPOSURE_LABELS: Array<[string, string, string]> = [
  ['home_daily', '首页 · 日新与每日摘抄', '公开读'],
  ['fanwen', '首页 · 范文题库与真题', '公开读'],
  ['discover', '发现 · 频道素材瀑布流', '公开读'],
  ['search', '多维搜索', '公开搜'],
  ['collections', '文库 · 精选合集', '公开读'],
  ['monthly', '文库 · 范文月刊书架', '公开读'],
  ['plans', '文库 · 学习计划与日历', '公开读'],
  ['flashcards', '文库 · 速记闪卡合集', '公开读'],
  ['article_detail', '文章正文阅读页', '核心'],
  ['post_detail', '社区练笔帖子详情页', '核心'],
  ['topic_detail', '作文题与 AI 智能解析页', '核心'],
  ['comments_readonly', '帖子评论区', '只读'],
  ['audio_tts', '听书朗读', '增强'],
  ['single_download', '单篇多格式下载', '下载'],
  ['batch_download', '批量打包导出 ZIP', '下载'],
  ['local_archive_search', '站内本地归档库检索', '离线'],
  ['owner_cloud_favorites', '账号云端收藏夹', '自用'],
  ['ai_tools', '纸条 AI 文生图', '自用'],
];

export const AdminPage: React.FC<{ adminBase: string }> = ({ adminBase }) => {
  const [authed, setAuthed] = useState<boolean>(() => isAdminAuthedHint());
  const [password, setPassword] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const initialUrlTab = (() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && ['overview', 'exposure', 'gate', 'account', 'archive', 'security', 'logs'].includes(t)) {
        return t as AdminTab;
      }
    } catch {}
    return null;
  })();
  const [tab, setTab] = useState<AdminTab>(() => initialUrlTab || 'overview');
  const autoTabDoneRef = useRef(Boolean(initialUrlTab));
  const [guideOpen, setGuideOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState('');

  // Overview & Settings
  const [overview, setOverview] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [adminPathInput, setAdminPathInput] = useState(adminBase);
  const [adminAccessMode, setAdminAccessMode] = useState<'public_stealth' | 'localhost_only'>('public_stealth');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [newAdminPwd, setNewAdminPwd] = useState('');

  // Invites
  const [invites, setInvites] = useState<any[]>([]);
  const [invCode, setInvCode] = useState('');
  const [invNote, setInvNote] = useState('');
  const [invHours, setInvHours] = useState('24');
  const [invActivateOnFirstUse, setInvActivateOnFirstUse] = useState(false);
  const [invMetered, setInvMetered] = useState(false);
  const [invPostQuota, setInvPostQuota] = useState('10');
  const [editingInvCode, setEditingInvCode] = useState<string | null>(null);
  const [editInvMetered, setEditInvMetered] = useState(false);
  const [editInvQuota, setEditInvQuota] = useState('10');
  const [editInvHours, setEditInvHours] = useState('');
  const [editInvActivateOnFirstUse, setEditInvActivateOnFirstUse] = useState(false);
  const [invEditBusy, setInvEditBusy] = useState(false);
  const [expandedInvCode, setExpandedInvCode] = useState<string | null>(null);
  const [expandedInvItems, setExpandedInvItems] = useState<any[]>([]);
  const [expandedInvLoading, setExpandedInvLoading] = useState(false);

  // Account auth (Separated into Direct Account Profile vs SMS Login/Reset)
  const [probeRes, setProbeRes] = useState<any>(null);
  const [accMobile, setAccMobile] = useState('');
  const [accPassword, setAccPassword] = useState('');
  const [showAccPwd, setShowAccPwd] = useState(false);
  const [accToken, setAccToken] = useState('');
  const [accUid, setAccUid] = useState('');
  const [devManufactures, setDevManufactures] = useState('Xiaomi');
  const [devPhonetype, setDevPhonetype] = useState('23127PN0CC');
  const [devSysVer, setDevSysVer] = useState('14');
  const [devChannel, setDevChannel] = useState('xiaomi');
  const [devSpecialVer, setDevSpecialVer] = useState('0x26040940');
  const [devImei, setDevImei] = useState('');
  const [accBusy, setAccBusy] = useState(false);

  const [smsMobile, setSmsMobile] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [resetNewPwd, setResetNewPwd] = useState('');
  const [smsCountdown, setSmsCountdown] = useState(0);

  // Archive & Crawler & Throttle & Full Export & Scheduled Cache Cleanup
  const [archiveQ, setArchiveQ] = useState('');
  const [archiveList, setArchiveList] = useState<any[]>([]);
  const [crawler, setCrawler] = useState<any>(null);
  const [crawlType, setCrawlType] = useState('collection');
  const [crawlTarget, setCrawlTarget] = useState('');
  const [crawlLabel, setCrawlLabel] = useState('');
  const [throttleBase, setThrottleBase] = useState('800');
  const [throttleJitter, setThrottleJitter] = useState('0.35');
  const [throttleNight, setThrottleNight] = useState('2.5');
  const [importBusy, setImportBusy] = useState(false);
  const [exportFmts, setExportFmts] = useState<string[]>(['md', 'html', 'txt', 'jsonl']);
  const [exportIncludeImgs, setExportIncludeImgs] = useState(true);
  const [exportJob, setExportJob] = useState<any>(null);
  const [exportBusy, setExportBusy] = useState(false);

  // Scheduled cache cleanup form state
  const [autoCleanup, setAutoCleanup] = useState(true);
  const [cleanupHours, setCleanupHours] = useState('6');
  const [mediaMaxMb, setMediaMaxMb] = useState('300');
  const [mediaMaxDays, setMediaMaxDays] = useState('14');
  const [zipMaxMin, setZipMaxMin] = useState('30');
  const [cleanupBusy, setCleanupBusy] = useState(false);

  // Blacklist, Bans, Logs
  const [blacklist, setBlacklist] = useState<any[]>([]);
  const [blType, setBlType] = useState('keyword');
  const [blValue, setBlValue] = useState('');
  const [blNote, setBlNote] = useState('');
  const [bans, setBans] = useState<any[]>([]);
  const [banIp, setBanIp] = useState('');
  const [banReason, setBanReason] = useState('');
  const [logs, setLogs] = useState<any[]>([]);

  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(''), 3000);
  };

  useEffect(() => {
    if (smsCountdown <= 0) return;
    const t = setTimeout(() => setSmsCountdown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [smsCountdown]);

  const loadAll = async () => {
    setLoading(true);
    try {
      const ov = await adminApi.overview();
      setOverview(ov);
      setSettings(ov.settings);
      setAdminPathInput(ov.security?.adminPath || adminBase);
      setAdminAccessMode(ov.security?.adminAccessMode || 'public_stealth');
      setPasscodeInput(ov.security?.visitorPasscode || '');
      setCrawler(ov.crawler);
      setThrottleBase(String(ov.throttle?.baseMs || 800));
      setThrottleJitter(String(ov.throttle?.jitter ?? 0.35));
      setThrottleNight(String(ov.throttle?.nightFactor ?? 2.5));
      if (ov.ztAccount) {
        const dp = ov.ztAccount.deviceProfile || {};
        if (!accUid && ov.ztAccount.uidPlain) setAccUid(String(ov.ztAccount.uidPlain));
        setDevManufactures(dp.manufactures || 'Xiaomi');
        setDevPhonetype(dp.phonetype || '23127PN0CC');
        setDevSysVer(dp.systemVersion || '14');
        setDevChannel(dp.channel || 'xiaomi');
        setDevSpecialVer(ov.ztAccount.specialVersion || dp.specialVersion || '0x26040940');
        if (dp.imei) setDevImei(dp.imei);
        if (!autoTabDoneRef.current) {
          autoTabDoneRef.current = true;
          if (!ov.ztAccount.hasToken) setTab('account');
        }
      }
      if (ov.settings) {
        setAutoCleanup(Boolean(ov.settings.autoCleanupEnabled ?? true));
        setCleanupHours(String(ov.settings.cleanupIntervalHours || 6));
        setMediaMaxMb(String(ov.settings.mediaCacheMaxMb || 300));
        setMediaMaxDays(String(ov.settings.mediaCacheMaxAgeDays || 14));
        setZipMaxMin(String(ov.settings.tempZipMaxAgeMin || 30));
      }
      setAuthed(true);
    } catch (e: any) {
      if (e?.status === 401) {
        setAdminToken('');
        setAuthed(false);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Unconditionally strip any sensitive query parameters from address bar immediately
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has('pwd') || u.searchParams.has('ticket')) {
        u.searchParams.delete('pwd');
        u.searchParams.delete('ticket');
        window.history.replaceState(null, '', u.pathname + u.search + u.hash);
      }
    } catch {}
    if (authed) {
      loadAll();
    }
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    if (tab === 'gate') adminApi.listInvites().then((r) => setInvites(r.list || [])).catch(() => {});
    if (tab === 'archive') {
      adminApi.listArchive(archiveQ).then((r) => setArchiveList(r.hits || [])).catch(() => {});
      adminApi.crawlerStatus().then(setCrawler).catch(() => {});
    }
    if (tab === 'security') {
      adminApi.listBlacklist().then((r) => setBlacklist(r.list || [])).catch(() => {});
      adminApi.listBans().then((r) => setBans(r.list || [])).catch(() => {});
    }
    if (tab === 'logs') {
      adminApi.listLogs(150).then((r) => setLogs(r.list || [])).catch(() => {});
    }
  }, [tab, authed]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr('');
    try {
      await adminApi.login(password);
      setPassword('');
      setAuthed(true);
    } catch (e: any) {
      setLoginErr(e?.message || '登录失败');
    }
  };

  const saveSettings = async (patch: any, notice = '设置已保存'): Promise<boolean> => {
    try {
      const r = await adminApi.updateSettings(patch);
      setSettings(r.settings);
      if (r.adminPath && r.adminPath !== adminBase) {
        flash(`后台路径已更新为 ${r.adminPath}，即将跳转...`);
        setTimeout(() => { window.location.href = r.adminPath; }, 1200);
        return true;
      }
      flash(notice);
      if (!patch.newAdminPassword) loadAll();
      return true;
    } catch (e: any) {
      flash('保存失败：' + (e?.message || ''));
      return false;
    }
  };

  const triggerAdminArchiveExport = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportJob(null);
    try {
      const created = await adminApi.exportFullArchive({
        formats: exportFmts.length ? exportFmts : ['md', 'html'],
        includeCachedImages: exportIncludeImgs,
      });
      if (!created?.jobId) throw new Error('创建导出任务失败');
      let cur: any = { id: created.jobId, status: 'running', done: 0, total: 0 };
      setExportJob(cur);
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 800));
        cur = await adminApi.getArchiveExportJob(created.jobId);
        setExportJob(cur);
        if (cur.status === 'done' || cur.status === 'error') break;
      }
      if (cur.status === 'done') {
        flash(`全库归档打包完成（${cur.total} 篇，${fmtBytes(cur.sizeBytes)}），可点击下载 ZIP`);
      } else if (cur.status === 'running' || cur.status === 'queued') {
        flash('归档导出仍在后台执行，请稍后刷新查看或重试');
      } else {
        flash('导出失败：' + (cur.error || '未知错误'));
      }
    } catch (e: any) {
      flash('导出失败：' + (e?.message || ''));
    } finally {
      setExportBusy(false);
    }
  };

  const downloadExportZip = async (jobId: string, filename?: string) => {
    try {
      const res = await fetch(`/api/admin/archive/export/${encodeURIComponent(jobId)}/file`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || `zhitiao_archive_${jobId}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e: any) {
      flash('下载 ZIP 失败：' + (e?.message || ''));
    }
  };

  if (!authed) {
    return (
      <div className="min-h-screen bg-[#151518] text-white flex items-center justify-center p-5">
        <div className="w-full max-w-sm bg-[#1E1E24] border border-white/10 rounded-3xl p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-2xl bg-[#C3241E] flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="font-serif-zt font-bold text-lg truncate">纸条网关 · 管理控制台</h1>
              <p className="text-xs text-white/50">仅授权管理员可访问</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入管理员密码"
              autoFocus
              className="w-full px-4 py-3 rounded-xl bg-black/30 border border-white/15 text-sm focus:outline-none focus:border-[#C3241E]"
            />
            {loginErr && <p className="text-xs text-rose-400 bg-rose-500/15 px-3 py-2 rounded-lg">{loginErr}</p>}
            <button
              type="submit"
              disabled={!password}
              className="w-full py-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-sm font-medium cursor-pointer transition"
            >
              验证登录
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F4F0] text-[#1F1E1B] flex flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="w-full md:w-60 bg-[#1A1A1E] text-white shrink-0 flex flex-col">
        <div className="p-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#C3241E] flex items-center justify-center">
              <Shield className="w-4 h-4" />
            </div>
            <div>
              <p className="font-serif-zt font-bold text-sm">纸条后端控制台</p>
              <p className="text-[10px] text-white/45">CF Tunnel Hardened</p>
            </div>
          </div>
          <a href="/" className="text-[11px] text-[#D3AF66] hover:underline">返回前端</a>
        </div>

        {/* Prominent "如何使用？" Guide CTA in Sidebar */}
        <div className="px-3 pt-3 pb-1">
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="w-full py-2.5 px-3.5 rounded-xl bg-gradient-to-r from-[#D3AF66] via-[#E5C880] to-[#D3AF66] hover:brightness-105 text-[#1A1815] text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-[0_6px_18px_rgba(211,175,102,0.3)] cursor-pointer transition"
          >
            <HelpCircle className="w-4 h-4 shrink-0" />
            <span>如何使用？（新手必看）</span>
          </button>
        </div>

        <nav className="p-2 flex md:flex-col gap-1 overflow-x-auto no-scrollbar">
          {([
            ['overview', '运行总览', Activity],
            ['exposure', '功能开放设置', Sliders],
            ['gate', '门禁与邀请码', KeyRound],
            ['account', '纸条账号管理', UserCheck],
            ['archive', '归档库与预热', Database],
            ['security', '屏蔽与安全策略', Ban],
            ['logs', '实时审计日志', ScrollText],
          ] as Array<[AdminTab, string, any]>).map(([k, label, Icon]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`shrink-0 flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium cursor-pointer transition ${
                tab === k ? 'bg-[#C3241E] text-white' : 'text-white/65 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="mt-auto p-3 border-t border-white/10 hidden md:block">
          <button
            onClick={async () => {
              await adminApi.logout().catch(() => {});
              setAdminToken('');
              setGuideOpen(false);
              setAuthed(false);
            }}
            className="w-full py-2 px-3 rounded-xl text-xs text-white/60 hover:text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" /> 退出登录
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-4 md:p-7 max-w-5xl w-full mx-auto space-y-5 overflow-y-auto">
        {/* Top Persistent Quick Help Banner */}
        <div className="flex items-center justify-between gap-2 flex-wrap bg-white rounded-2xl px-4 py-2.5 border border-[#EBE8E0] shadow-2xs">
          <span className="text-xs text-[#6E6B64]">首次部署或账号配置遇到疑问？查看 3 步快速配置说明</span>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="px-3.5 py-1.5 rounded-full bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs cursor-pointer transition whitespace-nowrap"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>如何使用？</span>
          </button>
        </div>
        {msg && (
          <div className="px-4 py-2.5 rounded-xl bg-[#1F1E1B] text-white text-xs flex items-center gap-2 shadow-md">
            {/(失败|错误|异常|unavailable)/i.test(msg) ? (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{msg}</span>
          </div>
        )}

        {/* ==================== 1. OVERVIEW ==================== */}
        {tab === 'overview' && overview && (
          <div className="space-y-5">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <h2 className="font-serif-zt text-xl font-bold">系统运行总览</h2>
                <p className="text-xs text-[#76736B]">Node {overview.nodeVersion} · 已运行 {overview.uptimeSec} 秒 · 加密保险库运行中</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => saveSettings({ offlineOnly: !settings.offlineOnly }, settings.offlineOnly ? '已关闭纯离线模式' : '已开启纯离线模式')}
                  className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                    settings?.offlineOnly ? 'bg-emerald-600 text-white' : 'bg-white border border-[#E5E1D6] hover:border-[#C3241E]'
                  }`}
                >
                  <WifiOff className="w-3.5 h-3.5" />
                  {settings?.offlineOnly ? '纯离线模式：已开启' : '开启纯离线模式'}
                </button>
                <button onClick={loadAll} className="p-2 rounded-xl bg-white border border-[#E5E1D6] cursor-pointer" title="刷新">
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                <p className="text-xs text-[#76736B]">本地 SQLite 归档库</p>
                <p className="text-2xl font-bold font-serif-zt mt-1">{overview.archive?.total || 0} <span className="text-xs font-normal text-[#8C887E]">篇</span></p>
                <p className="text-[11px] text-[#9A968C] mt-1">{Math.round((overview.archive?.dbBytes || 0) / 1024)} KB · {overview.archive?.terms || 0} 词项</p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                <p className="text-xs text-[#76736B]">今日上游请求</p>
                <p className="text-2xl font-bold font-serif-zt mt-1">{overview.throttle?.todayRequests || 0}</p>
                <p className="text-[11px] text-[#9A968C] mt-1">当前节流 {overview.throttle?.effectiveMs}ms · 丢包退避 {overview.throttle?.penaltyCount} 次</p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                <p className="text-xs text-[#76736B]">当前门禁 / 暴露面</p>
                <p className="text-base font-bold mt-1.5 text-[#C3241E]">{settings?.gateMode} / {settings?.exposureProfile}</p>
                <p className="text-[11px] text-[#9A968C] mt-1">后台模式：{overview.security?.adminAccessMode}</p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-[#EBE8E0]">
                <p className="text-xs text-[#76736B]">纸条账号状态</p>
                <p className="text-base font-bold mt-1.5">{overview.ztAccount?.hasToken ? '已加密加载' : '未配置'}</p>
                <p className="text-[11px] text-[#9A968C] mt-1">UID {overview.ztAccount?.uidMasked || '-'} · {overview.ztAccount?.loginMode}</p>
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="font-bold text-sm">磁盘缓存与定时清理状态</h3>
                <button
                  onClick={() => setTab('archive')}
                  className="text-xs text-[#C3241E] hover:underline cursor-pointer whitespace-nowrap"
                >
                  前往归档导出与清理策略 →
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">媒体代理缓存</p>
                  <p className="font-bold mt-0.5">{fmtBytes(overview.storage?.mediaCacheBytes)} <span className="font-normal text-[11px] text-[#8C887E]">({overview.storage?.mediaCacheFiles || 0} 项)</span></p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">服务端下载落盘</p>
                  <p className="font-bold mt-0.5 text-emerald-700">0 B <span className="font-normal text-[11px] text-[#8C887E]">(纯客户端生成)</span></p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">Feed 列表缓存</p>
                  <p className="font-bold mt-0.5">{overview.storage?.feedCacheTotal || 0} 条 <span className="font-normal text-[11px] text-[#8C887E]">(过期 {overview.storage?.feedCacheExpired || 0})</span></p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">定时自动清理</p>
                  <p className="font-bold mt-0.5">{overview.storage?.autoCleanupEnabled ? `每 ${overview.storage?.cleanupIntervalHours}h · 上限 ${overview.storage?.mediaCacheMaxMb}MB` : '已关闭'}</p>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-2.5">
              <h3 className="font-bold text-sm">Cloudflare Tunnel 公网投射指引</h3>
              <p className="text-xs text-[#6E6B64] leading-relaxed">
                本服务已做单端口统一托管、强缓存静态资源、`CF-Connecting-IP` 真实 IP 透传、纯客户端零落盘 PDF/ZIP 导出与全站 `no-referrer` 脱敏。直接用一条隧道指向 8787 即可：
              </p>
              <code className="block p-3 rounded-xl bg-[#1A1A1E] text-[#F2D59B] text-xs font-mono overflow-x-auto">
                cloudflared tunnel --url http://127.0.0.1:8787
              </code>
              <p className="text-[11px] text-[#8C887E]">
                安全提示：公网开放前建议在「门禁与邀请码」启用口令或邀请码，或在「屏蔽与安全策略」将管理后台切换为「仅限本机 127.0.0.1 访问」。
              </p>
            </div>
          </div>
        )}

        {/* ==================== 2. EXPOSURE SURFACE ==================== */}
        {tab === 'exposure' && settings && (
          <div className="space-y-5">
            <h2 className="font-serif-zt text-xl font-bold">功能开放与站点配置</h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {([
                ['shared_readonly', '对外只读模式', '仅开放阅读、搜索与导出，关闭云端收藏夹与 AI 绘图接口。'],
                ['self_full', '个人自用全开模式', '在核心读搜基础上额外开放账号云端收藏夹与 AI 文生图工具。'],
                ['offline_vault', '纯离线归档模式', '仅阅读和搜索本地 SQLite 归档内容，不发起上游请求。'],
              ] as const).map(([key, title, desc]) => (
                <button
                  key={key}
                  onClick={() => saveSettings({ exposureProfile: key }, `已切换预设：${title}`)}
                  className={`p-4 rounded-2xl text-left border cursor-pointer transition ${
                    settings.exposureProfile === key ? 'bg-[#FCEAEA]/60 border-[#C3241E]' : 'bg-white border-[#EBE8E0] hover:border-[#C3241E]/40'
                  }`}
                >
                  <p className="font-bold text-sm">{title}</p>
                  <p className="text-xs text-[#76736B] mt-1 leading-relaxed">{desc}</p>
                </button>
              ))}
            </div>

            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-medium text-[#76736B] block mb-1">默认学段</label>
                  <select
                    value={settings.defaultGrade}
                    onChange={(e) => saveSettings({ defaultGrade: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs"
                  >
                    <option value="2">高中</option>
                    <option value="1">初中</option>
                    <option value="3">小学</option>
                    <option value="all">全学段</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-[#76736B] block mb-1">站点主标题</label>
                  <input
                    defaultValue={settings.siteTitle}
                    onBlur={(e) => saveSettings({ siteTitle: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-[#76736B] block mb-1">Feed 缓存 TTL (秒)</label>
                  <input
                    type="number"
                    defaultValue={settings.cacheTtlSec}
                    onBlur={(e) => saveSettings({ cacheTtlSec: Number(e.target.value || 600) })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#F2F0EA]">
                <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#FBF8F1] border border-[#EFE5CE] cursor-pointer">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <ImageIcon className="w-4 h-4 text-[#C3241E] mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#1F1E1B]">图片默认经本站缓存代理</p>
                      <p className="text-[11px] text-[#76736B] mt-0.5">
                        开启后，图片默认经同源 <code>/api/v1/media-proxy</code> 缓存分发；关闭时直连图床并在加载失败时自动回退代理。
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.mediaProxyDefault)}
                    onChange={(e) => saveSettings({ mediaProxyDefault: e.target.checked }, e.target.checked ? '已默认启用公网图片代理加速' : '已切换为直连优先+失败自动回退代理')}
                    className="w-4 h-4 accent-[#C3241E] shrink-0"
                  />
                </label>
              </div>

              <div className="pt-2 border-t border-[#F2F0EA]">
                <p className="text-xs font-bold mb-3">功能模块开关</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {EXPOSURE_LABELS.map(([key, label, tag]) => {
                    const on = Boolean(settings.exposure?.[key]);
                    return (
                      <label
                        key={key}
                        className="flex items-center justify-between p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] cursor-pointer"
                      >
                        <div>
                          <span className="text-xs font-medium">{label}</span>
                          <span className={`ml-2 text-[10px] px-1.5 py-0.5 rounded ${tag === '自用' ? 'bg-amber-100 text-amber-800' : 'bg-[#EFECE4] text-[#6E6B64]'}`}>
                            {tag}
                          </span>
                        </div>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(e) => saveSettings({ exposure: { [key]: e.target.checked } })}
                          className="w-4 h-4 accent-[#C3241E]"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== 3. GATE & INVITES ==================== */}
        {tab === 'gate' && settings && (
          <div className="space-y-5">
            <h2 className="font-serif-zt text-xl font-bold">访客门禁与邀请码管理</h2>

            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {([
                  ['open', '公开免密', '任何人打开即可浏览与搜索已暴露模块'],
                  ['passcode', '全局访问口令', '所有访客需输入统一口令方可进入'],
                  ['invite', '多邀请码门禁', '为不同朋友分配独立邀请码，支持次数与有效期控制'],
                ] as const).map(([m, title, desc]) => (
                  <button
                    key={m}
                    onClick={() => saveSettings({ gateMode: m }, `门禁模式已切换为：${title}`)}
                    className={`p-3.5 rounded-xl text-left border cursor-pointer ${
                      settings.gateMode === m ? 'bg-[#FCEAEA]/60 border-[#C3241E]' : 'bg-[#FAF9F6] border-[#EBE8E0]'
                    }`}
                  >
                    <p className="font-bold text-sm">{title}</p>
                    <p className="text-xs text-[#76736B] mt-1">{desc}</p>
                  </button>
                ))}
              </div>

              <div className="flex items-end gap-3 pt-2 border-t border-[#F2F0EA]">
                <div className="flex-1">
                  <label className="text-xs font-medium text-[#76736B] block mb-1">全局访问口令</label>
                  <input
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-sm font-mono"
                  />
                </div>
                <button
                  onClick={() => saveSettings({ visitorPasscode: passcodeInput }, '访问口令已更新')}
                  className="px-4 py-2 rounded-xl bg-[#C3241E] text-white text-xs font-medium cursor-pointer"
                >
                  保存口令
                </button>
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-sm">朋友邀请码管理 ({invites.length})</h3>
                  <p className="text-[11px] text-[#76736B] mt-0.5">
                    可针对每个邀请码单独设置有效时长、激活计时模式（首次进站开始计时），以及是否开启「浏览计费模式」与可购帖数上限（短金句免费，已购帖永久畅读）。
                  </p>
                </div>
              </div>

              {settings.gateMode !== 'invite' && (
                <div className="rounded-xl bg-[#FAF5E8] border border-[#E5CE96] px-3.5 py-2.5 text-xs text-[#6B4E16] flex items-center justify-between gap-2 flex-wrap">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-[#B87D14] shrink-0" />
                    <span>当前访客门禁未设为「多邀请码门禁」，需先切换至多邀请码门禁后，邀请码及浏览计费限制才会对访客生效。</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => saveSettings({ gateMode: 'invite' }, '已切换为多邀请码门禁')}
                    className="px-3 py-1 rounded-full bg-[#C3241E] text-white text-[11px] font-medium cursor-pointer whitespace-nowrap"
                  >
                    立即切到多邀请码门禁
                  </button>
                </div>
              )}

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    const r = await adminApi.createInvite({
                      code: invCode.trim() || undefined,
                      note: invNote.trim(),
                      expiresInHours: Math.max(0, Number(invHours || 0)),
                      activateOnFirstUse: Number(invHours || 0) > 0 ? invActivateOnFirstUse : false,
                      meteredEnabled: invMetered,
                      postQuota: invMetered ? Math.max(0, Math.floor(Number(invPostQuota || 0))) : 0,
                    });
                    setInvCode('');
                    setInvNote('');
                    setInvites((await adminApi.listInvites()).list || []);
                    flash(`邀请码 ${r?.invite?.code || ''} 已创建`);
                  } catch (err: any) {
                    flash('创建失败：' + (err?.message || '请检查邀请码格式（4-32位字母/数字）'));
                  }
                }}
                className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] p-4 space-y-3.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block font-medium text-[#4A4842] mb-1">
                      自定义邀请码 <span className="text-[#9A968C] font-normal">（选填）</span>
                    </label>
                    <input
                      value={invCode}
                      onChange={(e) => setInvCode(e.target.value)}
                      placeholder="留空自动生成 8 位随机码"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#E5E1D6] font-mono focus:outline-none focus:border-[#C3241E]"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-[#4A4842] mb-1">
                      备注说明 <span className="text-[#9A968C] font-normal">（选填）</span>
                    </label>
                    <input
                      value={invNote}
                      onChange={(e) => setInvNote(e.target.value)}
                      placeholder="如：给朋友临时查阅"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#E5E1D6] focus:outline-none focus:border-[#C3241E]"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-[#4A4842] mb-1">
                      有效时长（小时） <span className="text-[#9A968C] font-normal">（0 = 永久）</span>
                    </label>
                    <div className="relative">
                      <input
                        value={invHours}
                        onChange={(e) => setInvHours(e.target.value)}
                        type="number"
                        min={0}
                        step="any"
                        className="w-full px-3 py-2 pr-10 rounded-xl bg-white border border-[#E5E1D6] font-mono focus:outline-none focus:border-[#C3241E]"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#8C887E]">小时</span>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap mt-1.5">
                      {[
                        ['1', '1h'],
                        ['6', '6h'],
                        ['24', '24h'],
                        ['72', '3天'],
                        ['168', '7天'],
                        ['0', '永久'],
                      ].map(([v, lbl]) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setInvHours(v)}
                          className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer ${
                            invHours === v ? 'bg-[#FCEAEA] border-[#C3241E]/40 text-[#C3241E] font-medium' : 'bg-white border-[#E5E1D6] text-[#6E6B64]'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-[#4A4842] mb-1">
                      时长计时模式
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={Number(invHours || 0) <= 0}
                        onClick={() => setInvActivateOnFirstUse(false)}
                        className={`px-2 py-2 rounded-xl border text-[11px] font-medium cursor-pointer disabled:opacity-40 transition ${
                          !invActivateOnFirstUse && Number(invHours || 0) > 0
                            ? 'bg-[#FCEAEA] border-[#C3241E] text-[#C3241E]'
                            : 'bg-white border-[#E5E1D6] text-[#6E6B64]'
                        }`}
                      >
                        立即计时
                      </button>
                      <button
                        type="button"
                        disabled={Number(invHours || 0) <= 0}
                        onClick={() => setInvActivateOnFirstUse(true)}
                        className={`px-2 py-2 rounded-xl border text-[11px] font-medium cursor-pointer disabled:opacity-40 transition ${
                          invActivateOnFirstUse && Number(invHours || 0) > 0
                            ? 'bg-[#FCEAEA] border-[#C3241E] text-[#C3241E]'
                            : 'bg-white border-[#E5E1D6] text-[#6E6B64]'
                        }`}
                      >
                        激活模式
                      </button>
                    </div>
                    <p className="text-[10px] text-[#8C887E] mt-1.5 leading-snug">
                      {Number(invHours || 0) <= 0
                        ? '当前为永久有效，无需倒计时'
                        : invActivateOnFirstUse
                        ? '生成后处于「待激活」不走表；访客初次进站即开始计时（不依赖买帖）'
                        : '自生成之时起立即开始倒计时'}
                    </p>
                  </div>
                </div>

                {/* Per-Invite Metered Browsing Controls */}
                <div className="rounded-xl bg-white border border-[#EBE8E0] p-3.5 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#1F1E1B]">开启浏览计费模式（仅针对该邀请码）</p>
                      <p className="text-[11px] text-[#8C887E] mt-0.5">
                        关闭时与现在一致不限篇数随便用；开启后除短金句外，每解锁一篇热点/范文/真题/练笔消耗 1 额，购买后该帖永久畅读。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInvMetered((v) => !v)}
                      className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition ${
                        invMetered ? 'bg-[#C3241E] text-white' : 'bg-[#F2F0EA] text-[#5E5B54]'
                      }`}
                    >
                      {invMetered ? '已开启计费' : '已关闭（不限）'}
                    </button>
                  </div>

                  {invMetered && (
                    <div className="pt-2.5 border-t border-[#F2F0EA] flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <label className="font-medium text-[#4A4842]">浏览帖数上限：</label>
                        <div className="relative w-28">
                          <input
                            value={invPostQuota}
                            onChange={(e) => setInvPostQuota(e.target.value)}
                            type="number"
                            min={0}
                            max={1000000}
                            className="w-full px-3 py-1.5 pr-8 rounded-xl bg-[#FAF9F6] border border-[#E5E1D6] font-mono focus:outline-none focus:border-[#C3241E]"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#8C887E]">篇</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {['5', '10', '20', '50', '100'].map((qVal) => (
                          <button
                            key={qVal}
                            type="button"
                            onClick={() => setInvPostQuota(qVal)}
                            className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                              invPostQuota === qVal
                                ? 'bg-[#FCEAEA] border-[#C3241E]/40 text-[#C3241E] font-medium'
                                : 'bg-[#FAF9F6] border-[#E5E1D6] text-[#6E6B64]'
                            }`}
                          >
                            {qVal}篇
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
                  <span className="text-[11px] text-[#8C887E]">
                    当前规则：
                    {Number(invHours || 0) > 0
                      ? invActivateOnFirstUse
                        ? `激活模式（首次进站后 ${invHours} 小时内有效）`
                        : `自生成起 ${invHours} 小时内有效`
                      : '永久有效'}{' '}
                    ·{' '}
                    {invMetered ? `浏览计费限购 ${Math.max(0, Math.floor(Number(invPostQuota || 0)))} 篇（短金句免费）` : '不限浏览篇数'}
                  </span>
                  <button type="submit" className="px-4 py-2 rounded-xl bg-[#1F1E1B] hover:bg-black text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer">
                    <Plus className="w-3.5 h-3.5" /> 生成邀请码
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[#F2F0EA]">
                {invites.length === 0 && (
                  <p className="py-4 text-center text-xs text-[#9A968C]">暂无邀请码，填写上方参数或调用本机 API 即可生成</p>
                )}
                {invites.map((inv) => {
                  const exp = fmtInviteExpiry(inv);
                  const meteredOn = Boolean(inv.metered_enabled);
                  const postQuota = Number(inv.post_quota || 0);
                  const unlockedCnt = Number(inv.unlocked_count || 0);
                  const remainingQuota = meteredOn ? Math.max(0, postQuota - unlockedCnt) : null;
                  const isEditing = editingInvCode === inv.code;
                  const isExpanded = expandedInvCode === inv.code;
                  return (
                    <div key={inv.code} className="py-3 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span className="font-mono font-bold text-[#C3241E]">{inv.code}</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(inv.code).then(() => flash(`已复制邀请码 ${inv.code}`)).catch(() => {});
                            }}
                            className="p-1 rounded-md hover:bg-[#F2F0EA] text-[#8C887E] hover:text-[#1F1E1B] cursor-pointer"
                            title="复制邀请码"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <span className="text-[#5E5B54]">{inv.note || '无备注'}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] ${
                              exp.expired
                                ? 'bg-rose-50 text-rose-700'
                                : exp.pending
                                ? 'bg-sky-50 text-sky-700 border border-sky-200/70 font-medium'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {exp.label}
                          </span>
                          {meteredOn ? (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                remainingQuota === 0
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-[#FCEAEA] text-[#C3241E] border border-[#F3D1D0]'
                              }`}
                            >
                              计费：余 {remainingQuota} / {postQuota} 篇（已购 {unlockedCnt}）
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-50 text-emerald-700">
                              不限篇数畅读
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingInvCode(null);
                              } else {
                                setEditingInvCode(inv.code);
                                setEditInvMetered(meteredOn);
                                setEditInvQuota(String(postQuota || 10));
                                setEditInvHours(inv.duration_ms > 0 ? String(Number((inv.duration_ms / 3600000).toFixed(2))) : '');
                                setEditInvActivateOnFirstUse(Boolean(inv.activate_on_first_use));
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                              isEditing
                                ? 'bg-[#1F1E1B] text-white border-[#1F1E1B]'
                                : 'bg-[#FAF9F6] hover:bg-[#F2F0EA] text-[#4A4842] border-[#E5E1D6]'
                            }`}
                          >
                            {isEditing ? '收起设置' : '计费/额度'}
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              if (isExpanded) {
                                setExpandedInvCode(null);
                                return;
                              }
                              setExpandedInvCode(inv.code);
                              setExpandedInvLoading(true);
                              setExpandedInvItems([]);
                              try {
                                const r = await adminApi.getInviteUnlocked(inv.code);
                                setExpandedInvItems(r.list || []);
                              } catch {
                                setExpandedInvItems([]);
                              } finally {
                                setExpandedInvLoading(false);
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#FAF9F6] hover:bg-[#F2F0EA] border border-[#E5E1D6] text-[11px] text-[#4A4842] cursor-pointer"
                          >
                            已购明细 ({unlockedCnt})
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              await adminApi.deleteInvite(inv.code);
                              if (editingInvCode === inv.code) setEditingInvCode(null);
                              if (expandedInvCode === inv.code) setExpandedInvCode(null);
                              setInvites((await adminApi.listInvites()).list || []);
                              flash(`已删除邀请码 ${inv.code}`);
                            }}
                            className="p-1.5 text-[#9A968C] hover:text-[#C3241E] cursor-pointer shrink-0"
                            title="删除邀请码"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Metered Toggle & Quota Top-Up Panel */}
                      {isEditing && (
                        <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] p-3.5 space-y-3">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-medium text-[#1F1E1B]">该邀请码浏览计费开关</span>
                            <button
                              type="button"
                              onClick={() => setEditInvMetered((v) => !v)}
                              className={`px-3 py-1 rounded-full text-[11px] font-medium cursor-pointer transition ${
                                editInvMetered ? 'bg-[#C3241E] text-white' : 'bg-[#E5E1D6] text-[#4A4842]'
                              }`}
                            >
                              {editInvMetered ? '已开启计费' : '已关闭（不限）'}
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[#EBE8E0]">
                            <div className="flex items-center gap-2 flex-wrap">
                              <label className="text-[#5E5B54]">重置有效时长（小时，留空不变，0=永久）：</label>
                              <input
                                type="number"
                                min={0}
                                step="any"
                                value={editInvHours}
                                onChange={(e) => setEditInvHours(e.target.value)}
                                placeholder="留空不改"
                                className="w-24 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D6] font-mono text-xs"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => setEditInvActivateOnFirstUse((v) => !v)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition ${
                                editInvActivateOnFirstUse ? 'bg-sky-600 text-white' : 'bg-[#E5E1D6] text-[#4A4842]'
                              }`}
                            >
                              {editInvActivateOnFirstUse ? '激活模式（初次进站计时）' : '立即计时'}
                            </button>
                          </div>

                          {editInvMetered && (
                            <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[#EBE8E0]">
                              <div className="flex items-center gap-2 flex-wrap">
                                <label className="text-[#5E5B54]">总可购帖数上限：</label>
                                <input
                                  type="number"
                                  min={0}
                                  max={1000000}
                                  value={editInvQuota}
                                  onChange={(e) => setEditInvQuota(e.target.value)}
                                  className="w-24 px-2.5 py-1 rounded-lg bg-white border border-[#E5E1D6] font-mono text-xs"
                                />
                                <span className="text-[11px] text-[#8C887E]">（已购 {unlockedCnt} 篇）</span>
                              </div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {[5, 10, 20].map((delta) => (
                                  <button
                                    key={delta}
                                    type="button"
                                    disabled={invEditBusy}
                                    onClick={async () => {
                                      setInvEditBusy(true);
                                      try {
                                        const r = await adminApi.updateInvite(inv.code, {
                                          meteredEnabled: true,
                                          addQuota: delta,
                                        });
                                        setInvites((await adminApi.listInvites()).list || []);
                                        setEditInvMetered(true);
                                        setEditInvQuota(String(r.invite?.post_quota ?? Number(editInvQuota || 0) + delta));
                                        flash(`已为 ${inv.code} 追加 +${delta} 篇额度`);
                                      } finally {
                                        setInvEditBusy(false);
                                      }
                                    }}
                                    className="px-2 py-1 rounded-lg bg-[#FCEAEA] hover:bg-[#C3241E] text-[#C3241E] hover:text-white text-[11px] font-medium cursor-pointer transition"
                                  >
                                    +{delta}篇
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setEditingInvCode(null)}
                              className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E1D6] text-[#6E6B64] cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={invEditBusy}
                              onClick={async () => {
                                setInvEditBusy(true);
                                try {
                                  const patch: any = {
                                    meteredEnabled: editInvMetered,
                                    activateOnFirstUse: editInvActivateOnFirstUse,
                                    ...(editInvMetered ? { postQuota: Math.max(0, Math.floor(Number(editInvQuota || 0))) } : {}),
                                  };
                                  if (editInvHours.trim() !== '') {
                                    patch.hours = Math.max(0, Number(editInvHours));
                                  }
                                  await adminApi.updateInvite(inv.code, patch);
                                  setInvites((await adminApi.listInvites()).list || []);
                                  setEditingInvCode(null);
                                  flash(`邀请码 ${inv.code} 规则已保存`);
                                } catch (e: any) {
                                  flash('保存失败：' + (e?.message || '请重试'));
                                } finally {
                                  setInvEditBusy(false);
                                }
                              }}
                              className="px-3.5 py-1.5 rounded-lg bg-[#1F1E1B] hover:bg-black text-white font-medium cursor-pointer disabled:opacity-50"
                            >
                              {invEditBusy ? '保存中...' : '保存变更'}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Expandable Unlocked Posts List */}
                      {isExpanded && (
                        <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] p-3 space-y-2">
                          <div className="flex items-center justify-between text-[11px] text-[#5E5B54]">
                            <span className="font-semibold">已购买解锁记录（共 {expandedInvItems.length} 篇）</span>
                            <button
                              type="button"
                              onClick={() => setExpandedInvCode(null)}
                              className="text-[#8C887E] hover:text-[#1F1E1B] cursor-pointer"
                            >
                              收起
                            </button>
                          </div>
                          {expandedInvLoading ? (
                            <p className="text-[11px] text-[#8C887E] flex items-center gap-1.5 py-2">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C3241E]" /> 正在加载明细...
                            </p>
                          ) : expandedInvItems.length === 0 ? (
                            <p className="text-[11px] text-[#9A968C] py-1">该邀请码暂未购买解锁过帖子</p>
                          ) : (
                            <div className="max-h-48 overflow-y-auto divide-y divide-[#EBE8E0]">
                              {expandedInvItems.map((it) => (
                                <div key={it.doc_key} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#E5E1D6] font-mono text-[10px] text-[#6E6B64] shrink-0">
                                      {it.kind}:{it.item_id}
                                    </span>
                                    <span className="truncate text-[#1F1E1B]">{it.title || it.doc_key}</span>
                                  </div>
                                  <span className="text-[10px] text-[#9A968C] shrink-0 whitespace-nowrap">
                                    {it.unlocked_at ? new Date(it.unlocked_at).toLocaleString() : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <details className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] p-3 text-xs">
                <summary className="font-medium text-[#4A4842] cursor-pointer select-none">
                  本机免鉴权邀请码 API（仅限 127.0.0.1 直连，公网 / Tunnel 自动 403 拒绝）
                </summary>
                <div className="mt-2.5 space-y-2 text-[11px] text-[#5E5B54]">
                  <p>
                    接口：<code className="px-1.5 py-0.5 rounded bg-white border border-[#E5E1D6] font-mono">POST http://127.0.0.1:8787/api/local/invites</code>（同时支持 <code className="font-mono">GET</code> 列表、<code className="font-mono">GET /api/local/invites/:code</code> 单码状态与已购明细、<code className="font-mono">PUT/PATCH /api/local/invites/:code</code> 修改计费/加额与 <code className="font-mono">DELETE /api/local/invites/:code</code>）
                  </p>
                  <p>参数（JSON Body 或 URL Query 均可）：<code className="font-mono">hours</code> / <code className="font-mono">days</code>（有效时长，0 为永久）、<code className="font-mono">activateOnFirstUse</code>（激活模式，true 时首次进站开始计时，默认 false）、<code className="font-mono">metered</code> / <code className="font-mono">meteredEnabled</code> / <code className="font-mono">billing</code>（是否开启浏览计费）、<code className="font-mono">postQuota</code> / <code className="font-mono">quota</code>（可购帖数上限）、<code className="font-mono">addQuota</code>（更新时原子追加额度）、<code className="font-mono">enabled</code>（启停开关）、<code className="font-mono">note</code>（备注）、<code className="font-mono">code</code>（自定义码，选填）、<code className="font-mono">enableGate</code>（设为 true 可同时切到邀请码门禁）。</p>
                  <pre className="p-2.5 rounded-lg bg-[#1A1A1E] text-[#E5E3DC] overflow-x-auto font-mono text-[11px] leading-relaxed">{`# PowerShell 生成激活模式（首次进站后 7 天有效）且限购 10 篇的朋友邀请码
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/api/local/invites" -ContentType "application/json" -Body '{"days":7,"activateOnFirstUse":true,"metered":true,"postQuota":10,"note":"给朋友"}'

# 为已有邀请码追加 +5 篇浏览额度
Invoke-RestMethod -Method Patch -Uri "http://127.0.0.1:8787/api/local/invites/YOUR_CODE" -ContentType "application/json" -Body '{"addQuota":5}'`}</pre>
                </div>
              </details>
            </div>
          </div>
        )}

        {/* ==================== 4. ZHITIAO ACCOUNT ==================== */}
        {tab === 'account' && (
          <div className="space-y-5">
            <h2 className="font-serif-zt text-xl font-bold">纸条账号凭证管理</h2>

            {/* Card 0: Status & Live Probe */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="text-xs space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${overview?.ztAccount?.hasToken ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                      {overview?.ztAccount?.hasToken ? '● Token 已就绪' : '● 缺少 Token'}
                    </span>
                    <span className="font-medium">UID：{overview?.ztAccount?.uidPlain || overview?.ztAccount?.uidMasked || '未设置'}</span>
                    <span className="text-[#76736B]">· 手机号：{overview?.ztAccount?.mobileMasked || '未保存'}</span>
                  </div>
                  <p className="text-[#76736B]">
                    自动续登：{overview?.ztAccount?.hasSavedPassword ? '已保存加密密码' : '未保存密码'} · 协议版本：{overview?.ztAccount?.specialVersion || '0x26040940'} · {overview?.ztAccount?.deviceProfile?.phonetype || '23127PN0CC'}
                  </p>
                </div>
                <div className="flex gap-2 shrink-0 flex-wrap">
                  <button
                    onClick={async () => {
                      setProbeRes(await adminApi.ztProbe().catch((e) => ({ ok: false, error: e.message })));
                    }}
                    className="px-3.5 py-2 rounded-xl bg-[#1F1E1B] text-white text-xs cursor-pointer whitespace-nowrap"
                  >
                    实时探活校验
                  </button>
                  <button
                    onClick={async () => {
                      const r = await adminApi.ztRefresh().catch((e) => ({ ok: false, hint: e.message }));
                      flash(r.ok ? '已使用已存账密自动续登成功' : r.hint || '自动续登失败，请先在下方填写并保存手机号与密码');
                      loadAll();
                    }}
                    className="px-3.5 py-2 rounded-xl bg-[#F2F0EA] hover:bg-[#E7E3D9] text-xs cursor-pointer whitespace-nowrap"
                  >
                    立即刷新 Token
                  </button>
                  {(overview?.ztAccount?.hasToken || overview?.ztAccount?.mobileMasked || overview?.ztAccount?.encryptUserId || overview?.ztAccount?.hasSavedPassword) && (
                    <button
                      onClick={async () => {
                        if (!window.confirm('确认退出当前纸条账号并清除本机已保存的 Token、UID 与密码吗？（已归档的本地文章不会删除）')) return;
                        try {
                          await adminApi.ztLogout();
                          setProbeRes(null);
                          setAccMobile('');
                          setAccPassword('');
                          setAccToken('');
                          setAccUid('');
                          flash('已退出纸条账号并清除本机登录凭据');
                          loadAll();
                        } catch (e: any) {
                          flash('退出失败：' + (e?.message || ''));
                        }
                      }}
                      className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" /> 退出纸条账号
                    </button>
                  )}
                </div>
              </div>
              {probeRes && (
                <div className={`p-3 rounded-xl text-xs ${probeRes.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>
                  {probeRes.ok ? `✓ 凭证有效（昵称：${probeRes.nickname || '-'}，UID：${probeRes.uid}）` : `✗ 凭证异常：${probeRes.error || probeRes.status}`}
                </div>
              )}
            </div>

            {/* Card 1: Direct Multi-Field Account / Password / Token / Device Profile Config */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div>
                <h3 className="font-bold text-sm">账号凭证配置</h3>
                <p className="text-[11px] text-[#76736B] mt-0.5">
                  可直接填入手机号与密码加密保存，留空字段保持原值，或点击下方按钮立即登录刷新会话。
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs">
                <div>
                  <label className="font-medium text-[#4A4842] block mb-1">1. 手机号</label>
                  <input
                    value={accMobile}
                    onChange={(e) => setAccMobile(e.target.value)}
                    placeholder={overview?.ztAccount?.mobileMasked ? `当前已存 ${overview.ztAccount.mobileMasked}` : '请输入 11 位手机号'}
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] focus:outline-none focus:border-[#C3241E]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-medium text-[#4A4842]">2. 登录密码</label>
                    {overview?.ztAccount?.hasSavedPassword && (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminApi.ztSaveProfile({ clearPassword: true, probe: false });
                          flash('已清除已保存的账号密码');
                          loadAll();
                        }}
                        className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                      >
                        清除已存密码
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showAccPwd ? 'text' : 'password'}
                      value={accPassword}
                      onChange={(e) => setAccPassword(e.target.value)}
                      placeholder={overview?.ztAccount?.hasSavedPassword ? '已加密保存，不改请留空' : '请输入账号登录密码'}
                      className="w-full px-3 py-2 pr-9 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] focus:outline-none focus:border-[#C3241E]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAccPwd((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8C887E] hover:text-[#1F1E1B] cursor-pointer"
                      aria-label="显示或隐藏密码"
                    >
                      {showAccPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label className="font-medium text-[#4A4842] block mb-1">3. 会话 Token</label>
                  <textarea
                    value={accToken}
                    onChange={(e) => setAccToken(e.target.value)}
                    rows={2}
                    placeholder="留空保持当前 Token 不变；如需手动更换请粘贴 JWT"
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] font-mono focus:outline-none focus:border-[#C3241E]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="font-medium text-[#4A4842] block mb-1">4. 用户 UID 或 encryptUserId</label>
                  <input
                    value={accUid}
                    onChange={(e) => setAccUid(e.target.value)}
                    placeholder="支持纯数字 UID 或 Base64 编码，留空保持当前"
                    className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] font-mono focus:outline-none focus:border-[#C3241E]"
                  />
                </div>
              </div>

              <details className="rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] p-3 text-xs">
                <summary className="font-medium text-[#4A4842] cursor-pointer select-none">
                  高级：客户端请求参数
                </summary>
                <div className="flex items-center gap-1.5 flex-wrap mt-2.5">
                  <span className="text-[11px] text-[#8C887E]">快捷预设：</span>
                  {[
                    { label: '小米 14', m: 'Xiaomi', p: '23127PN0CC', v: '14', c: 'xiaomi' },
                    { label: '荣耀 100', m: 'HONOR', p: 'MAA-AN00', v: '14', c: 'huawei' },
                    { label: 'vivo S18', m: 'vivo', p: 'V2302A', v: '14', c: 'vivo' },
                    { label: 'OPPO Reno11', m: 'OPPO', p: 'PJH110', v: '14', c: 'oppo' },
                    { label: 'Redmi K70', m: 'Xiaomi', p: '23113RKC6C', v: '14', c: 'xiaomi' },
                  ].map((d) => (
                    <button
                      key={d.p}
                      type="button"
                      onClick={() => {
                        setDevManufactures(d.m);
                        setDevPhonetype(d.p);
                        setDevSysVer(d.v);
                        setDevChannel(d.c);
                      }}
                      className={`px-2 py-0.5 rounded-md border text-[11px] cursor-pointer transition ${
                        devPhonetype === d.p
                          ? 'bg-[#FCEAEA] border-[#C3241E]/40 text-[#C3241E] font-medium'
                          : 'bg-white border-[#E5E1D6] text-[#5E5B54] hover:border-[#C3241E]/40'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-3">
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">设备品牌</label>
                    <input value={devManufactures} onChange={(e) => setDevManufactures(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">设备型号</label>
                    <input value={devPhonetype} onChange={(e) => setDevPhonetype(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">Android 版本</label>
                    <input value={devSysVer} onChange={(e) => setDevSysVer(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">应用渠道</label>
                    <input value={devChannel} onChange={(e) => setDevChannel(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">协议版本</label>
                    <input value={devSpecialVer} onChange={(e) => setDevSpecialVer(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                  <div>
                    <label className="text-[11px] text-[#76736B] block mb-1">设备标识</label>
                    <input value={devImei} onChange={(e) => setDevImei(e.target.value)} placeholder="自动生成" className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E1D6] font-mono" />
                  </div>
                </div>
              </details>

              <div className="flex items-center gap-2.5 flex-wrap pt-1">
                <button
                  disabled={accBusy}
                  onClick={async () => {
                    setAccBusy(true);
                    try {
                      const payload: any = {
                        specialVersion: devSpecialVer.trim() || undefined,
                        deviceProfile: {
                          manufactures: devManufactures.trim(),
                          phonetype: devPhonetype.trim(),
                          systemVersion: devSysVer.trim(),
                          channel: devChannel.trim(),
                          specialVersion: devSpecialVer.trim(),
                          ...(devImei.trim() ? { imei: devImei.trim() } : {}),
                        },
                        probe: true,
                      };
                      if (accMobile.trim()) payload.mobile = accMobile.trim();
                      if (accPassword) payload.password = accPassword;
                      if (accToken.trim()) payload.token = accToken.trim();
                      if (accUid.trim()) payload.uidOrEncoded = accUid.trim();
                      const r = await adminApi.ztSaveProfile(payload);
                      setProbeRes(r.probe || null);
                      setAccPassword('');
                      setAccToken('');
                      flash(
                        r.loginError
                          ? `配置已保存，但自动账密登录失败：${r.loginError}`
                          : r.probe?.ok
                          ? '账号信息已加密保存并登录验证通过！'
                          : '账号信息已加密写入 Vault 并同步生效'
                      );
                      loadAll();
                    } catch (e: any) {
                      flash('保存失败：' + (e?.message || ''));
                    } finally {
                      setAccBusy(false);
                    }
                  }}
                  className="px-4 py-2.5 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  直接加密保存以上配置
                </button>

                <button
                  disabled={accBusy || !accMobile.trim() || !accPassword}
                  onClick={async () => {
                    setAccBusy(true);
                    try {
                      const r = await adminApi.ztPasswordLogin(accMobile.trim(), accPassword);
                      flash(r.ok ? '账密登录成功！已刷新 Token 并记住自动续登' : r.message || '账密登录失败');
                      if (r.ok) setAccPassword('');
                      loadAll();
                    } catch (e: any) {
                      flash(e?.message || '账密登录失败');
                    } finally {
                      setAccBusy(false);
                    }
                  }}
                  className="px-4 py-2.5 rounded-xl bg-[#1F1E1B] hover:bg-black text-white text-xs font-medium cursor-pointer disabled:opacity-45 whitespace-nowrap"
                >
                  用所填手机号 + 密码立即登录换新 Token
                </button>
              </div>
            </div>

            {/* Card 2: Independent SMS Verification Login / Set New Password */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <h3 className="font-bold text-sm">短信验证码登录与改密</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <input
                  value={smsMobile}
                  onChange={(e) => setSmsMobile(e.target.value)}
                  placeholder="11 位手机号"
                  className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]"
                />
                <div className="flex gap-2">
                  <input
                    value={smsCode}
                    onChange={(e) => setSmsCode(e.target.value)}
                    placeholder="短信验证码"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]"
                  />
                  <button
                    disabled={smsCountdown > 0 || !smsMobile.trim()}
                    onClick={async () => {
                      try {
                        await adminApi.ztSmsSend(smsMobile.trim());
                        setSmsCountdown(60);
                        flash('验证码已发送，请查收短信');
                      } catch (e: any) {
                        flash(e?.message || '发送验证码失败');
                      }
                    }}
                    className="px-3 py-2 rounded-xl bg-[#FCEAEA] text-[#C3241E] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {smsCountdown > 0 ? `${smsCountdown}s` : '发验证码'}
                  </button>
                </div>
                <button
                  disabled={!smsMobile.trim() || !smsCode.trim()}
                  onClick={async () => {
                    const r = await adminApi.ztSmsLogin(smsMobile.trim(), smsCode.trim()).catch((e) => ({ ok: false, message: e.message }));
                    flash(r.ok ? '短信登录成功，已加密落盘' : r.message || '短信登录失败');
                    loadAll();
                  }}
                  className="py-2 rounded-xl bg-[#C3241E] text-white font-medium cursor-pointer disabled:opacity-45 whitespace-nowrap"
                >
                  短信验证码登录
                </button>
              </div>
              <div className="pt-2 border-t border-[#F2F0EA] flex flex-col sm:flex-row gap-2 text-xs">
                <input
                  type="password"
                  value={resetNewPwd}
                  onChange={(e) => setResetNewPwd(e.target.value)}
                  placeholder="输入新密码，配合上方手机号与验证码重置密码"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]"
                />
                <button
                  disabled={!smsMobile.trim() || !smsCode.trim() || resetNewPwd.length < 6}
                  onClick={async () => {
                    const r = await adminApi.ztPasswordSet(smsMobile.trim(), smsCode.trim(), resetNewPwd).catch((e) => ({ ok: false, message: e.message }));
                    flash(r.ok ? '新密码设置成功，已开启自动续登！' : r.message || '设置密码失败');
                    if (r.ok) setResetNewPwd('');
                    loadAll();
                  }}
                  className="px-4 py-2 rounded-xl bg-[#F2F0EA] hover:bg-[#E7E3D9] text-[#1F1E1B] font-medium cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  用验证码设置/重置密码
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== 5. ARCHIVE, CRAWLER, EXPORT & CACHE CLEANUP ==================== */}
        {tab === 'archive' && (
          <div className="space-y-5">
            <h2 className="font-serif-zt text-xl font-bold">归档库、批量导出与缓存清理</h2>

            {/* Card 1: Batch Local Import & Full Archive One-Click ZIP Export */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-sm">本地归档导入与全库导出</h3>
                  <p className="text-[11px] text-[#76736B] mt-0.5">
                    当前本地归档共 <strong>{overview?.archive?.total || 0}</strong> 篇，导出时自动过滤批注标记。
                  </p>
                </div>
                <button
                  disabled={importBusy}
                  onClick={async () => {
                    setImportBusy(true);
                    try {
                      const r = await adminApi.importLocalArchive();
                      flash(`本地导入完成：新增/更新 ${r.imported} 篇，跳过 ${r.skipped} 篇，现存 ${r.total} 篇`);
                      loadAll();
                      setArchiveList((await adminApi.listArchive(archiveQ)).hits || []);
                    } catch (e: any) {
                      flash('导入失败：' + (e?.message || ''));
                    } finally {
                      setImportBusy(false);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#F2F0EA] hover:bg-[#E7E3D9] text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {importBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5 text-[#C3241E]" />}
                  导入本地归档文件
                </button>
              </div>

              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0] space-y-3 text-xs">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="font-medium text-[#4A4842]">导出格式：</span>
                  {(['md', 'html', 'txt', 'jsonl'] as const).map((fmt) => {
                    const checked = exportFmts.includes(fmt);
                    return (
                      <label key={fmt} className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setExportFmts((prev) => (e.target.checked ? [...new Set([...prev, fmt])] : prev.filter((x) => x !== fmt)))
                          }
                          className="accent-[#C3241E]"
                        />
                        <span className="uppercase font-mono">{fmt}</span>
                      </label>
                    );
                  })}
                  <label className="inline-flex items-center gap-1 cursor-pointer ml-2">
                    <input
                      type="checkbox"
                      checked={exportIncludeImgs}
                      onChange={(e) => setExportIncludeImgs(e.target.checked)}
                      className="accent-[#C3241E]"
                    />
                    <span>附带本地已缓存图片</span>
                  </label>
                </div>

                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    disabled={exportBusy || !exportFmts.length}
                    onClick={triggerAdminArchiveExport}
                    className="px-4 py-2 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {exportBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                    {exportBusy ? '正在打包全库...' : '一次性打包导出全库归档 ZIP'}
                  </button>

                  {exportJob && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-[#5E5B54]">
                        进度：{exportJob.done || 0}/{exportJob.total || 0}（{exportJob.status}）
                      </span>
                      {exportJob.status === 'done' && (
                        <button
                          onClick={() => downloadExportZip(exportJob.id, exportJob.filename)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" /> 下载 {exportJob.filename} ({fmtBytes(exportJob.sizeBytes)})
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Card 2: Scheduled Cache Cleanup & Disk Space Guard */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#C3241E]" />
                  <div>
                    <h3 className="font-bold text-sm">定时清理缓存与空间保护</h3>
                    <p className="text-[11px] text-[#76736B]">
                      自动清理过期媒体缓存、临时 ZIP、Feed 缓存与旧审计日志，不影响永久文章归档。
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={autoCleanup}
                    onChange={(e) => setAutoCleanup(e.target.checked)}
                    className="w-4 h-4 accent-[#C3241E]"
                  />
                  启用定时自动清理
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">媒体缓存占用</p>
                  <p className="font-bold mt-0.5">{fmtBytes(overview?.storage?.mediaCacheBytes)}</p>
                  <p className="text-[10px] text-[#9A968C]">{overview?.storage?.mediaCacheFiles || 0} 个媒体文件</p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">服务端下载落盘</p>
                  <p className="font-bold mt-0.5 text-emerald-700">0 B</p>
                  <p className="text-[10px] text-[#9A968C]">PDF/ZIP 全部在浏览器本地生成</p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">SQLite 总占用</p>
                  <p className="font-bold mt-0.5">{fmtBytes(overview?.storage?.dbBytes)}</p>
                  <p className="text-[10px] text-[#9A968C]">Feed 过期 {overview?.storage?.feedCacheExpired || 0}/{overview?.storage?.feedCacheTotal || 0}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EBE8E0]">
                  <p className="text-[#8C887E]">上次清理</p>
                  <p className="font-bold mt-0.5">
                    {overview?.storage?.lastCleanupAt ? new Date(overview.storage.lastCleanupAt).toLocaleTimeString() : '尚未执行'}
                  </p>
                  <p className="text-[10px] text-[#9A968C] truncate">
                    {overview?.storage?.lastCleanupAt ? `释放 ${fmtBytes(overview.storage.lastFreedBytes)}` : '启动后按周期自动运行'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div>
                  <label className="text-[#76736B] block mb-1">清理周期 (小时)</label>
                  <input value={cleanupHours} onChange={(e) => setCleanupHours(e.target.value)} type="number" min={1} max={720} className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div>
                  <label className="text-[#76736B] block mb-1">媒体缓存上限 (MB)</label>
                  <input value={mediaMaxMb} onChange={(e) => setMediaMaxMb(e.target.value)} type="number" min={20} max={10240} className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div>
                  <label className="text-[#76736B] block mb-1">媒体保留天数</label>
                  <input value={mediaMaxDays} onChange={(e) => setMediaMaxDays(e.target.value)} type="number" min={1} max={365} className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div>
                  <label className="text-[#76736B] block mb-1">临时ZIP保留 (分)</label>
                  <input value={zipMaxMin} onChange={(e) => setZipMaxMin(e.target.value)} type="number" min={5} max={1440} className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div className="flex items-end">
                  <button
                    onClick={() =>
                      saveSettings(
                        {
                          autoCleanupEnabled: autoCleanup,
                          cleanupIntervalHours: Number(cleanupHours || 6),
                          mediaCacheMaxMb: Number(mediaMaxMb || 300),
                          mediaCacheMaxAgeDays: Number(mediaMaxDays || 14),
                          tempZipMaxAgeMin: Number(zipMaxMin || 30),
                        },
                        '定时清缓存策略已保存'
                      )
                    }
                    className="w-full py-2 rounded-xl bg-[#1F1E1B] text-white font-medium cursor-pointer whitespace-nowrap"
                  >
                    保存清理策略
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2.5 flex-wrap pt-1 border-t border-[#F2F0EA] text-xs">
                <button
                  disabled={cleanupBusy}
                  onClick={async () => {
                    setCleanupBusy(true);
                    try {
                      const r = await adminApi.runCacheCleanup({ purgeAllMedia: false, purgeAllFeed: false });
                      flash(`已清理过期与超额缓存：释放 ${fmtBytes(r.freedBytes)}（媒体 ${r.deletedMediaFiles} 项 · 临时ZIP ${r.deletedTempZips} 个 · Feed ${r.prunedFeedRows} 条）`);
                      loadAll();
                    } finally {
                      setCleanupBusy(false);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#FCEAEA] text-[#C3241E] hover:bg-[#F7D4D3] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  立即清理过期/超额缓存
                </button>
                <button
                  disabled={cleanupBusy}
                  onClick={async () => {
                    setCleanupBusy(true);
                    try {
                      const r = await adminApi.runCacheCleanup({ purgeAllMedia: true, purgeAllFeed: true });
                      flash(`已彻底清空媒体与 Feed 缓存，释放 ${fmtBytes(r.freedBytes)}`);
                      loadAll();
                    } finally {
                      setCleanupBusy(false);
                    }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#F2F0EA] hover:bg-[#E7E3D9] text-[#4A4842] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  清空图片与 Feed 缓存
                </button>
              </div>
            </div>

            {/* Adaptive Throttle Hot-Tuning */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm">上游请求限速器</h3>
                <button
                  onClick={async () => {
                    await adminApi.setThrottle({ paused: !overview?.throttle?.paused });
                    flash(overview?.throttle?.paused ? '已恢复上游请求' : '已紧急熔断暂停全部上游请求');
                    loadAll();
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    overview?.throttle?.paused ? 'bg-emerald-600 text-white' : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  {overview?.throttle?.paused ? '解除上游熔断' : '紧急熔断暂停上游'}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="text-[#76736B] block mb-1">基础间隔 (ms)</label>
                  <input value={throttleBase} onChange={(e) => setThrottleBase(e.target.value)} type="number" className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div>
                  <label className="text-[#76736B] block mb-1">随机抖动 (0-0.8)</label>
                  <input value={throttleJitter} onChange={(e) => setThrottleJitter(e.target.value)} type="number" step="0.05" className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div>
                  <label className="text-[#76736B] block mb-1">凌晨 2-6 点降速倍率</label>
                  <input value={throttleNight} onChange={(e) => setThrottleNight(e.target.value)} type="number" step="0.5" className="w-full px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6]" />
                </div>
                <div className="flex items-end">
                  <button
                    onClick={async () => {
                      await adminApi.setThrottle({ base: Number(throttleBase), jitter: Number(throttleJitter), nightFactor: Number(throttleNight), reset: true });
                      flash('限速器参数已热更新');
                      loadAll();
                    }}
                    className="w-full py-2 rounded-xl bg-[#1F1E1B] text-white font-medium cursor-pointer"
                  >
                    热应用参数
                  </button>
                </div>
              </div>
            </div>

            {/* Warmup Crawl Queue */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="font-bold text-sm">后台预热入库队列</h3>
                  <p className="text-[11px] text-[#76736B]">今日已抓取 {crawler?.todayCrawled || 0} / 上限 {crawler?.dailyCrawlLimit || 200} 篇，已归档条目自动跳过。</p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={async () => setCrawler(await adminApi.crawlerControl(crawler?.paused ? 'resume' : 'pause'))}
                    className="px-3 py-1.5 rounded-lg bg-[#F2F0EA] text-xs font-medium flex items-center gap-1 cursor-pointer"
                  >
                    {crawler?.paused ? <><Play className="w-3.5 h-3.5" /> 恢复队列</> : <><Pause className="w-3.5 h-3.5" /> 暂停队列</>}
                  </button>
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const r = await adminApi.crawlerEnqueue({ jobType: crawlType, targetId: crawlTarget || 'today', label: crawlLabel });
                  setCrawler(r.status);
                  setCrawlTarget('');
                  setCrawlLabel('');
                  flash('已加入后台慢速预热队列');
                }}
                className="grid grid-cols-1 sm:grid-cols-4 gap-2"
              >
                <select value={crawlType} onChange={(e) => setCrawlType(e.target.value)} className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs">
                  <option value="collection">指定合集 ID</option>
                  <option value="all_collections">批量抓取热门合集</option>
                  <option value="monthly">指定月刊 ID</option>
                  <option value="all_monthly">批量抓取近期月刊</option>
                  <option value="daily">最新 6 天日推全部</option>
                  <option value="daily_month">按整月归档日新</option>
                  <option value="fanwen">批量预热范文题库</option>
                  <option value="search">按关键词抓前 30 篇</option>
                  <option value="ids">指定 ID 列表</option>
                </select>
                <input
                  value={crawlTarget}
                  onChange={(e) => setCrawlTarget(e.target.value)}
                  placeholder={
                    crawlType === 'daily'
                      ? '自动抓取最新 6 天日推'
                      : crawlType === 'daily_month'
                      ? '如 2026-11'
                      : crawlType === 'all_monthly' || crawlType === 'fanwen'
                      ? '学段代码 1 或 2'
                      : crawlType === 'all_collections'
                      ? '分类 ID，默认 1'
                      : '多个 ID 用逗号分隔'
                  }
                  className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs"
                />
                <input value={crawlLabel} onChange={(e) => setCrawlLabel(e.target.value)} placeholder="任务备注" className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs" />
                <button type="submit" className="py-2 rounded-xl bg-[#C3241E] text-white text-xs font-medium cursor-pointer">加入预热队列</button>
              </form>

              <div className="divide-y divide-[#F2F0EA] max-h-56 overflow-y-auto">
                {(crawler?.jobs || []).map((j: any) => (
                  <div key={j.id} className="py-2 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-medium mr-2">#{j.id} {j.label}</span>
                      <span className="text-[#76736B]">{j.status} · {j.done_items}/{j.total_items}（失败 {j.failed_items}）</span>
                    </div>
                    {(j.status === 'queued' || j.status === 'running') && (
                      <button onClick={async () => setCrawler(await adminApi.crawlerControl('cancel', j.id))} className="text-rose-600 hover:underline cursor-pointer">取消</button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Local Archive Browser */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="font-bold text-sm">本地 SQLite 归档内容浏览</h3>
                <div className="flex gap-2">
                  <input
                    value={archiveQ}
                    onChange={(e) => setArchiveQ(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.key === 'Enter') setArchiveList((await adminApi.listArchive(archiveQ)).hits || []);
                    }}
                    placeholder="回车检索本地归档..."
                    className="px-3 py-1.5 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs"
                  />
                  <button
                    onClick={async () => {
                      await adminApi.clearFeedCache();
                      flash('列表 Feed 缓存已清空');
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#F2F0EA] text-xs cursor-pointer"
                  >
                    清 Feed 缓存
                  </button>
                </div>
              </div>
              <div className="divide-y divide-[#F2F0EA] max-h-72 overflow-y-auto">
                {archiveList.map((doc: any) => (
                  <div key={doc.doc_key} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="shrink-0 whitespace-nowrap px-1.5 py-0.5 rounded bg-[#F2F0EA] text-[10px]">{doc.kind}</span>
                      <span className="font-medium truncate">{doc.title}</span>
                    </div>
                    <button
                      onClick={async () => {
                        await adminApi.deleteArchive(doc.doc_key);
                        setArchiveList((prev) => prev.filter((x) => x.doc_key !== doc.doc_key));
                      }}
                      className="text-[#9A968C] hover:text-[#C3241E] shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== 6. BLACKLIST & SECURITY ==================== */}
        {tab === 'security' && settings && (
          <div className="space-y-5">
            <h2 className="font-serif-zt text-xl font-bold">内容黑名单与安全隔离策略</h2>

            {/* Admin Access Isolation & Path/Password */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-4">
              <h3 className="font-bold text-sm flex items-center gap-1.5"><Lock className="w-4 h-4 text-[#C3241E]" /> 管理后台访问控制</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  onClick={() => saveSettings({ adminAccessMode: 'public_stealth' }, '已允许经隐蔽路径公网管理')}
                  className={`p-3.5 rounded-xl text-left border cursor-pointer ${
                    adminAccessMode === 'public_stealth' ? 'bg-[#FCEAEA]/60 border-[#C3241E]' : 'bg-[#FAF9F6] border-[#EBE8E0]'
                  }`}
                >
                  <p className="font-bold text-xs">允许公网经隐蔽路径访问</p>
                  <p className="text-[11px] text-[#76736B] mt-1">隐蔽路径不编译进前端 JS，且带 5 次输错锁死 15 分钟防爆破。</p>
                </button>
                <button
                  onClick={() => saveSettings({ adminAccessMode: 'localhost_only' }, '已切换为仅限本机 127.0.0.1 访问管理后台')}
                  className={`p-3.5 rounded-xl text-left border cursor-pointer ${
                    adminAccessMode === 'localhost_only' ? 'bg-emerald-50 border-emerald-600' : 'bg-[#FAF9F6] border-[#EBE8E0]'
                  }`}
                >
                  <p className="font-bold text-xs">仅限本机 127.0.0.1 访问</p>
                  <p className="text-[11px] text-[#76736B] mt-1">自动识别并拒绝所有携带 CF-Connecting-IP / CF-Ray 头的公网隧道请求！</p>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#F2F0EA]">
                <div className="space-y-1.5">
                  <label className="text-xs text-[#76736B] block">自定义隐蔽后台路径</label>
                  <div className="flex gap-2">
                    <input value={adminPathInput} onChange={(e) => setAdminPathInput(e.target.value)} className="flex-1 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs font-mono" />
                    <button onClick={() => saveSettings({ adminPath: adminPathInput })} className="px-3 py-2 rounded-xl bg-[#1F1E1B] text-white text-xs cursor-pointer">修改路径</button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs text-[#76736B] block">重置管理员密码</label>
                  <div className="flex gap-2">
                    <input type="password" value={newAdminPwd} onChange={(e) => setNewAdminPwd(e.target.value)} placeholder="新管理员密码" className="flex-1 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs" />
                    <button
                      onClick={async () => {
                        if (newAdminPwd.length < 8) return flash('密码至少 8 位');
                        const ok = await saveSettings({ newAdminPassword: newAdminPwd }, '密码已更新，请重新登录');
                        if (ok) {
                          setNewAdminPwd('');
                          await adminApi.logout().catch(() => {});
                          setAdminToken('');
                          setGuideOpen(false);
                          setAuthed(false);
                        }
                      }}
                      className="px-3 py-2 rounded-xl bg-[#C3241E] text-white text-xs cursor-pointer"
                    >
                      修改密码
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Content Blacklist */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <h3 className="font-bold text-sm">内容黑名单屏蔽 ({blacklist.length})</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!blValue.trim()) return;
                  await adminApi.addBlacklist({ ruleType: blType, value: blValue.trim(), note: blNote });
                  setBlValue('');
                  setBlNote('');
                  setBlacklist((await adminApi.listBlacklist()).list || []);
                  flash('屏蔽规则已生效');
                }}
                className="grid grid-cols-1 sm:grid-cols-4 gap-2"
              >
                <select value={blType} onChange={(e) => setBlType(e.target.value)} className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs">
                  <option value="keyword">屏蔽关键词</option>
                  <option value="article">屏蔽文章 ID</option>
                  <option value="post">屏蔽帖子 ID</option>
                  <option value="collection">屏蔽合集 ID</option>
                  <option value="topic">屏蔽专题 ID</option>
                </select>
                <input value={blValue} onChange={(e) => setBlValue(e.target.value)} placeholder="输入 ID 或敏感词" className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs" />
                <input value={blNote} onChange={(e) => setBlNote(e.target.value)} placeholder="备注" className="px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs" />
                <button type="submit" className="py-2 rounded-xl bg-[#1F1E1B] text-white text-xs cursor-pointer">添加屏蔽</button>
              </form>
              <div className="divide-y divide-[#F2F0EA]">
                {blacklist.map((r) => (
                  <div key={r.id} className="py-2 flex items-center justify-between text-xs">
                    <span><strong className="text-[#C3241E] mr-2">[{r.rule_type}]</strong> {r.value} <span className="text-[#8C887E] ml-2">{r.note}</span></span>
                    <button onClick={async () => { await adminApi.deleteBlacklist(r.id); setBlacklist((await adminApi.listBlacklist()).list || []); }} className="text-[#9A968C] hover:text-[#C3241E] cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* IP Bans */}
            <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
              <h3 className="font-bold text-sm flex items-center gap-1.5"><AlertTriangle className="w-4 h-4 text-amber-600" /> IP 封禁列表 ({bans.length})</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!banIp.trim()) return;
                  await adminApi.addBan(banIp.trim(), banReason);
                  setBanIp('');
                  setBanReason('');
                  setBans((await adminApi.listBans()).list || []);
                  flash('IP 已封禁');
                }}
                className="flex gap-2 flex-wrap"
              >
                <input value={banIp} onChange={(e) => setBanIp(e.target.value)} placeholder="要封禁的访客 IP" className="flex-1 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs font-mono" />
                <input value={banReason} onChange={(e) => setBanReason(e.target.value)} placeholder="封禁原因" className="flex-1 px-3 py-2 rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] text-xs" />
                <button type="submit" className="px-4 py-2 rounded-xl bg-[#C3241E] text-white text-xs cursor-pointer">封禁 IP</button>
              </form>
              <div className="divide-y divide-[#F2F0EA]">
                {bans.map((b) => (
                  <div key={b.ip} className="py-2 flex items-center justify-between text-xs">
                    <span className="font-mono">{b.ip} <span className="text-[#76736B] font-sans ml-2">{b.reason}</span></span>
                    <button onClick={async () => { await adminApi.deleteBan(b.ip); setBans((await adminApi.listBans()).list || []); }} className="text-emerald-700 hover:underline cursor-pointer">解封</button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== 7. AUDIT LOGS ==================== */}
        {tab === 'logs' && (
          <div className="bg-white rounded-2xl p-5 border border-[#EBE8E0] space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-serif-zt text-lg font-bold">实时审计日志</h2>
              <button onClick={() => adminApi.listLogs(150).then((r) => setLogs(r.list || []))} className="text-xs text-[#C3241E] cursor-pointer">刷新</button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-[#8C887E] border-b border-[#EBE8E0]">
                  <tr>
                    <th className="py-2 pr-3">时间</th>
                    <th className="py-2 pr-3">IP</th>
                    <th className="py-2 pr-3">角色</th>
                    <th className="py-2 pr-3">事件</th>
                    <th className="py-2 pr-3">状态</th>
                    <th className="py-2">详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F2F0EA]">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 pr-3 whitespace-nowrap text-[#76736B]">{new Date(l.ts).toLocaleString()}</td>
                      <td className="py-2 pr-3 font-mono">{l.ip}</td>
                      <td className="py-2 pr-3">{l.actor}</td>
                      <td className="py-2 pr-3 font-medium">{l.event}</td>
                      <td className="py-2 pr-3">{l.status}</td>
                      <td className="py-2 text-[#76736B] truncate max-w-[220px]">{l.detail || l.path}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
      <AdminTutorialModal
        open={guideOpen}
        authed={true}
        onClose={() => setGuideOpen(false)}
        onSelectTab={(targetTab) => setTab(targetTab)}
      />
    </div>
  );
};
