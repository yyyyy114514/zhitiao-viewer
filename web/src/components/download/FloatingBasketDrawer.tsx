import React, { useEffect, useState } from 'react';
import { Package, X, Trash2, FileText, FileCode, Printer, FolderArchive, CheckCircle2, Loader2, AlertCircle } from 'lucide-react';
import type { BasketItem, DownloadJobStatus, ReaderTarget } from '../../types';
import { api, getVisitorToken } from '../../lib/api';
import {
  buildClientMarkdown,
  buildClientStandaloneHtml,
  exportPrintPdf,
  saveFilename,
  triggerDownload,
  type ExportEntry,
} from '../../lib/clientExport';

interface Props {
  basket: BasketItem[];
  allowBatchZip: boolean;
  onRemove: (item: BasketItem) => void;
  onClear: () => void;
  onOpenItem: (target: ReaderTarget) => void;
  externalJobId?: string | null;
  onClearExternalJob?: () => void;
}

export const FloatingBasketDrawer: React.FC<Props> = ({
  basket,
  allowBatchZip,
  onRemove,
  onClear,
  onOpenItem,
  externalJobId,
  onClearExternalJob,
}) => {
  const [open, setOpen] = useState(false);
  const [includeImages, setIncludeImages] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [activeJob, setActiveJob] = useState<DownloadJobStatus | null>(null);

  // Poll async server ZIP job
  useEffect(() => {
    const jobId = externalJobId || (activeJob && (activeJob.status === 'queued' || activeJob.status === 'running') ? activeJob.id : null);
    if (!jobId) return;
    if (externalJobId) setOpen(true);

    let alive = true;
    const poll = async () => {
      try {
        const st = await api.getDownloadJob(jobId);
        if (!alive) return;
        setActiveJob(st);
        if (st.status === 'done') {
          onClearExternalJob?.();
          // Trigger ZIP download directly
          const token = getVisitorToken();
          const url = `/api/v1/download-jobs/${st.id}/file`;
          const resp = await fetch(url, {
            headers: token ? { 'X-Visitor-Token': token } : {},
            credentials: 'same-origin',
          });
          if (resp.ok) {
            const blob = await resp.blob();
            triggerDownload(blob, st.filename || '纸条文库合辑.zip', 'application/zip');
          }
          return;
        }
        if (st.status === 'error') {
          onClearExternalJob?.();
          return;
        }
        setTimeout(poll, 1200);
      } catch {
        if (alive) setTimeout(poll, 2000);
      }
    };
    poll();
    return () => { alive = false; };
  }, [externalJobId, activeJob?.id, activeJob?.status]);

  const fetchAllBasketEntries = async (): Promise<ExportEntry[]> => {
    const entries: ExportEntry[] = [];
    for (let i = 0; i < basket.length; i++) {
      const it = basket[i];
      setStatusMsg(`正在加载 (${i + 1}/${basket.length}) ${it.title.slice(0, 14)}...`);
      try {
        if (it.kind === 'post') entries.push({ kind: 'post', data: await api.post(it.id) });
        else if (it.kind === 'topic') entries.push({ kind: 'topic', data: await api.topic(it.id) });
        else entries.push({ kind: 'article', data: await api.article(it.id) });
      } catch {}
    }
    return entries;
  };

  const handleClientAnthology = async (fmt: 'md' | 'html' | 'pdf') => {
    if (!basket.length || busy) return;
    setBusy(true);
    try {
      const entries = await fetchAllBasketEntries();
      if (!entries.length) {
        setStatusMsg('未能加载到可导出的正文');
        return;
      }
      const title = `纸条精选合辑_${entries.length}篇`;
      if (fmt === 'md') {
        const md = buildClientMarkdown(entries, title);
        triggerDownload(md, saveFilename(title, 'md'), 'text/markdown;charset=utf-8');
      } else if (fmt === 'html') {
        setStatusMsg(includeImages ? '正在内嵌配图生成离线单文件 HTML...' : '正在生成离线 HTML...');
        const html = await buildClientStandaloneHtml(entries, { title, embedImages: includeImages });
        triggerDownload(html, saveFilename(title, 'html'), 'text/html;charset=utf-8');
      } else {
        await exportPrintPdf(entries, title);
      }
      setStatusMsg('导出完成！');
      setTimeout(() => setStatusMsg(''), 2500);
    } finally {
      setBusy(false);
    }
  };

  const handleServerZip = async () => {
    if (!basket.length || busy) return;
    setBusy(true);
    setStatusMsg('正在提交异步打包任务...');
    try {
      const res = await api.createDownloadJob({
        scope: 'basket',
        title: `纸条下载篮_${basket.length}篇`,
        items: basket.map((b) => ({ kind: b.kind, id: b.id })),
        formats: ['md', 'html', 'txt'],
        includeImages,
      });
      setActiveJob({ id: res.jobId, status: 'queued', total: basket.length, done: 0 });
      setStatusMsg('');
    } catch (e: any) {
      setStatusMsg(e?.message || '提交打包任务失败');
    } finally {
      setBusy(false);
    }
  };

  const showFab = basket.length > 0 || activeJob !== null;

  return (
    <>
      {showFab && (
        <button
          onClick={() => setOpen(true)}
          className="no-print fixed right-4 bottom-20 md:right-6 md:bottom-20 z-40 flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#1F1E1B] hover:bg-[#33312C] text-white shadow-lg cursor-pointer transition active:scale-95"
        >
          {activeJob && (activeJob.status === 'queued' || activeJob.status === 'running') ? (
            <Loader2 className="w-4 h-4 animate-spin text-[#D3AF66]" />
          ) : (
            <Package className="w-4 h-4 text-[#D3AF66]" />
          )}
          <span className="text-xs font-medium">
            {activeJob && (activeJob.status === 'queued' || activeJob.status === 'running')
              ? `打包中 ${activeJob.done}/${activeJob.total || '?'}`
              : `下载篮 (${basket.length})`}
          </span>
        </button>
      )}

      {open && (
        <div className="no-print fixed inset-0 z-50 bg-black/40 flex justify-end">
          <div className="w-full max-w-md bg-[#F7F6F2] h-full flex flex-col shadow-2xl">
            <div className="bg-white px-5 py-4 border-b border-[#EBE8E0] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-5 h-5 text-[#C3241E]" />
                <div>
                  <h2 className="font-serif-zt font-bold text-base">下载篮 · 打包带走</h2>
                  <p className="text-[11px] text-[#76736B]">已勾选 {basket.length} 篇，支持一键合并小册子或离线 ZIP</p>
                </div>
              </div>
              <button onClick={() => setOpen(false)} className="p-1.5 rounded-full hover:bg-[#F2F0EA] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {activeJob && (
              <div className="mx-4 mt-3 p-3.5 rounded-2xl bg-white border border-[#EBE8E0]">
                <div className="flex items-center justify-between mb-1.5">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    {activeJob.status === 'done' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : activeJob.status === 'error' ? (
                      <AlertCircle className="w-4 h-4 text-[#C3241E]" />
                    ) : (
                      <Loader2 className="w-4 h-4 animate-spin text-[#C3241E]" />
                    )}
                    <span>
                      {activeJob.status === 'done'
                        ? `打包完成：${activeJob.filename}`
                        : activeJob.status === 'error'
                        ? `打包失败：${activeJob.error}`
                        : `异步打包中 (${activeJob.done}/${activeJob.total || '?'})`}
                    </span>
                  </div>
                  {(activeJob.status === 'done' || activeJob.status === 'error') && (
                    <button onClick={() => setActiveJob(null)} className="text-[11px] text-[#76736B] hover:text-[#1F1E1B] cursor-pointer">
                      关闭
                    </button>
                  )}
                </div>
                {activeJob.currentTitle && activeJob.status === 'running' && (
                  <p className="text-[11px] text-[#76736B] truncate mb-2">正在处理：{activeJob.currentTitle}</p>
                )}
                {activeJob.total > 0 && (
                  <div className="w-full h-1.5 bg-[#F2F0EA] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#C3241E] transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.round((activeJob.done / activeJob.total) * 100))}%` }}
                    />
                  </div>
                )}
                {activeJob.status === 'done' && (
                  <button
                    onClick={async () => {
                      const token = getVisitorToken();
                      const r = await fetch(`/api/v1/download-jobs/${activeJob.id}/file`, {
                        headers: token ? { 'X-Visitor-Token': token } : {},
                        credentials: 'same-origin',
                      });
                      if (r.ok) triggerDownload(await r.blob(), activeJob.filename || 'bundle.zip', 'application/zip');
                    }}
                    className="mt-2 text-xs text-[#C3241E] font-medium underline cursor-pointer"
                  >
                    若未自动弹出下载，点此重新保存 ({Math.round((activeJob.sizeBytes || 0) / 1024)} KB)
                  </button>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {basket.length === 0 ? (
                <div className="text-center py-16 text-sm text-[#8C887E]">
                  <Package className="w-10 h-10 mx-auto mb-3 opacity-30" />
                  <p>下载篮空空如也</p>
                  <p className="text-xs mt-1">浏览文章、练笔帖或作文题时点击「+ 下载篮」即可批量打包</p>
                </div>
              ) : (
                basket.map((item, idx) => (
                  <div
                    key={`${item.kind}:${item.id}`}
                    className="bg-white rounded-2xl p-3 border border-[#EBE8E0] flex items-center gap-3"
                  >
                    <span className="text-xs font-mono text-[#9B978E] w-5 text-center">{String(idx + 1).padStart(2, '0')}</span>
                    <div
                      className="flex-1 min-w-0 cursor-pointer"
                      onClick={() => {
                        onOpenItem({ kind: item.kind, id: item.id, title: item.title });
                        setOpen(false);
                      }}
                    >
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#F2F0EA] text-[#6E6B64]">
                          {item.kind === 'post' ? '练笔' : item.kind === 'topic' ? '作文题' : '文章'}
                        </span>
                        <p className="text-sm font-medium truncate">{item.title}</p>
                      </div>
                      {item.subtitle && <p className="text-xs text-[#76736B] truncate">{item.subtitle}</p>}
                    </div>
                    <button
                      onClick={() => onRemove(item)}
                      className="p-1.5 rounded-lg text-[#9B978E] hover:text-[#C3241E] hover:bg-[#FCEAEA] cursor-pointer"
                      title="移出"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {basket.length > 0 && (
              <div className="bg-white border-t border-[#EBE8E0] p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <label className="flex items-center gap-2 cursor-pointer select-none text-[#4F4D47]">
                    <input
                      type="checkbox"
                      checked={includeImages}
                      onChange={(e) => setIncludeImages(e.target.checked)}
                      className="accent-[#C3241E] rounded"
                    />
                    离线打包内嵌配图
                  </label>
                  <button onClick={onClear} className="text-[#8C887E] hover:text-[#C3241E] cursor-pointer">
                    清空篮子
                  </button>
                </div>

                {statusMsg && <p className="text-xs text-[#C3241E] bg-[#FCEAEA] px-3 py-1.5 rounded-lg">{statusMsg}</p>}

                <div className="grid grid-cols-3 gap-2">
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('html')}
                    className="py-2.5 px-2 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium flex flex-col items-center gap-1 cursor-pointer transition"
                  >
                    <FileCode className="w-4 h-4 text-[#C3241E]" />
                    合辑 HTML
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('md')}
                    className="py-2.5 px-2 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium flex flex-col items-center gap-1 cursor-pointer transition"
                  >
                    <FileText className="w-4 h-4 text-[#1D7FA8]" />
                    合辑 MD
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => handleClientAnthology('pdf')}
                    className="py-2.5 px-2 rounded-xl bg-[#F7F6F2] hover:bg-[#EFECE4] text-xs font-medium flex flex-col items-center gap-1 cursor-pointer transition"
                  >
                    <Printer className="w-4 h-4 text-[#7C5B19]" />
                    打印小册子
                  </button>
                </div>

                {allowBatchZip && (
                  <button
                    disabled={busy}
                    onClick={handleServerZip}
                    className="w-full py-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer transition"
                  >
                    <FolderArchive className="w-4 h-4" />
                    一键打包离线 ZIP
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
