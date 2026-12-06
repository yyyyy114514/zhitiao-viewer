import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, HelpCircle, CheckCircle2, AlertTriangle, ArrowRight, Home } from 'lucide-react';
import { ADMIN_TUTORIAL_CONTENT } from '../../content/adminTutorialContent';

interface Props {
  open: boolean;
  authed?: boolean;
  onClose: () => void;
  onSelectTab?: (tab: 'security' | 'account') => void;
}

export const AdminTutorialModal: React.FC<Props> = ({ open, authed = false, onClose, onSelectTab }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const { modalTitle, modalSubtitle, notice, steps } = ADMIN_TUTORIAL_CONTENT;

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={modalTitle}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-xl bg-[#FAF9F6] text-[#1F1E1B] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#EBE8E0] overflow-hidden max-h-[88dvh] flex flex-col"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-[#241414] via-[#1F1E1B] to-[#261D15] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#C3241E] text-white flex items-center justify-center shrink-0 shadow-md">
              <HelpCircle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-serif-zt font-bold text-base sm:text-lg leading-tight truncate">{modalTitle}</h2>
              <p className="text-[11px] text-white/70 mt-0.5 truncate">{modalSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0 transition"
            aria-label="关闭使用教程"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-3.5">
          {/* Step 0 Highlighted Notice */}
          <div className="p-3.5 rounded-2xl bg-[#FAF5E8] border border-[#E5CE96] text-xs sm:text-[13px] font-semibold text-[#7C5B19] flex items-start gap-2.5 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-[#B87D14] shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>

          {/* Numbered Steps 1 - 3 */}
          <div className="space-y-3">
            {steps.map((step) => (
              <div
                key={step.num}
                className="bg-white rounded-2xl p-4 border border-[#EBE8E0] space-y-2.5 shadow-2xs"
              >
                <div className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-[#C3241E] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
                    {step.num}
                  </span>
                  <div className="flex-1 min-w-0 space-y-2">
                    <p className="text-xs sm:text-[13px] font-medium text-[#1F1E1B] leading-relaxed">
                      {step.num}.{step.text}
                    </p>

                    {step.subSteps && step.subSteps.length > 0 && (
                      <div className="space-y-2 pt-0.5">
                        {step.subSteps.map((sub) => (
                          <div
                            key={sub.label}
                            className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EFECE4] text-xs text-[#3A3832] leading-relaxed"
                          >
                            <span className="font-bold text-[#C3241E]">{sub.label}：</span>
                            <span>{sub.text}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {authed && step.jumpTab && onSelectTab && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onSelectTab(step.jumpTab!);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#FCEAEA] hover:bg-[#F7D4D3] text-[#C3241E] text-[11px] font-semibold cursor-pointer transition"
                        >
                          <span>{step.jumpLabel}</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    )}

                    {step.isReturnHome && (
                      <div className="pt-0.5">
                        <a
                          href="/"
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-[11px] font-semibold transition"
                        >
                          <Home className="w-3.5 h-3.5" />
                          <span>立即返回前端</span>
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-white border-t border-[#EBE8E0] flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-[#8C887E]">随时点击「如何使用？」重新查看</span>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-full bg-[#1F1E1B] hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition"
          >
            <CheckCircle2 className="w-3.5 h-3.5" /> 我知道了
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
