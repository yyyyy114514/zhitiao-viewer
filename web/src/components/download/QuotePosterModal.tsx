import React, { useEffect, useRef, useState } from 'react';
import { X, Download, Sparkles } from 'lucide-react';
import { renderQuotePosterToCanvas, saveFilename, triggerDownload } from '../../lib/clientExport';
import { formatQuoteMultiline, formatZhitiaoInlineTitle } from '../../lib/quoteFormat';

interface Props {
  open: boolean;
  initialQuote: string;
  sourceTitle: string;
  sourceAuthor?: string;
  onClose: () => void;
}

export const QuotePosterModal: React.FC<Props> = ({ open, initialQuote, sourceTitle, sourceAuthor, onClose }) => {
  const [quote, setQuote] = useState(() => formatQuoteMultiline(initialQuote));
  const [style, setStyle] = useState<'paper' | 'crimson' | 'ink'>('paper');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setQuote(formatQuoteMultiline(initialQuote));
  }, [initialQuote]);

  const cleanSourceTitle = formatZhitiaoInlineTitle(sourceTitle) || '纸条摘录';

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    const textToDraw = (quote || formatQuoteMultiline(initialQuote) || '字句生花，纸短情长。').trim();
    renderQuotePosterToCanvas(canvasRef.current, {
      quote: textToDraw,
      sourceTitle: cleanSourceTitle,
      sourceAuthor,
      style,
    });
  }, [open, quote, initialQuote, cleanSourceTitle, sourceAuthor, style]);

  if (!open) return null;

  const handleSavePng = () => {
    const c = canvasRef.current;
    if (!c) return;
    const filename = saveFilename(`金句海报_${cleanSourceTitle}`, 'png');
    c.toBlob((blob) => {
      if (blob) {
        triggerDownload(blob, filename, 'image/png');
      } else {
        const a = document.createElement('a');
        a.href = c.toDataURL('image/png');
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    }, 'image/png');
  };

  return (
    <div className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[92vh] overflow-hidden flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#EBE8E0]">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#C3241E]" />
            <span className="font-serif-zt font-bold text-base">生成纸条金句海报</span>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-[#F2F0EA] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-[#F2F0EA] rounded-2xl p-3 flex items-center justify-center">
            <canvas ref={canvasRef} className="w-full max-h-[460px] object-contain rounded-xl shadow-md" />
          </div>

          <div className="flex flex-col gap-4">
            <div>
              <label className="text-xs font-medium text-[#76736B] mb-1.5 block">摘录正文</label>
              <textarea
                value={quote}
                onChange={(e) => setQuote(e.target.value)}
                rows={6}
                className="w-full p-3 text-sm rounded-xl bg-[#F7F6F2] border border-[#E5E1D6] focus:outline-none focus:border-[#C3241E] resize-none leading-relaxed"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-[#76736B] mb-2 block">纸张风格</label>
              <div className="grid grid-cols-3 gap-2">
                {([
                  ['paper', '暖白宣纸', 'bg-[#FBF8F1] text-[#1E1D1A] border-[#E7DFCE]'],
                  ['crimson', '朱砂藏红', 'bg-[#381615] text-[#F9F3E8] border-[#5A2523]'],
                  ['ink', '墨夜鎏金', 'bg-[#1E2025] text-[#F2EFE9] border-[#2E3138]'],
                ] as const).map(([k, label, cls]) => (
                  <button
                    key={k}
                    onClick={() => setStyle(k)}
                    className={`py-2 px-2 rounded-xl text-xs font-medium border transition cursor-pointer ${cls} ${
                      style === k ? 'ring-2 ring-[#C3241E] ring-offset-1' : 'opacity-80 hover:opacity-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-auto pt-2">
              <button
                onClick={handleSavePng}
                className="w-full py-3 rounded-xl bg-[#C3241E] hover:bg-[#A81D18] text-white text-sm font-medium flex items-center justify-center gap-2 shadow-sm cursor-pointer transition"
              >
                <Download className="w-4 h-4" />
                保存高清 PNG 海报
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
