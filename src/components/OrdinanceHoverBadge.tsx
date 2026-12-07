import React, { useState } from 'react';
import { ShieldAlert, ExternalLink, ChevronRight, X } from 'lucide-react';
import type { OrdinanceMatchInfo } from '../utils/ordinanceMatcher';

interface OrdinanceHoverBadgeProps {
  ordinances: OrdinanceMatchInfo[];
  onOpenPdf: (path: string, page: string, highlight?: string) => void;
  compact?: boolean;
  placement?: 'top' | 'bottom';
}

export const OrdinanceHoverBadge: React.FC<OrdinanceHoverBadgeProps> = ({
  ordinances,
  onOpenPdf,
  compact = false,
  placement = 'top',
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);

  if (!ordinances || ordinances.length === 0) return null;

  return (
    <div
      className="relative inline-block text-left"
      onMouseEnter={() => setPopoverOpen(true)}
      onMouseLeave={() => setPopoverOpen(false)}
    >
      <button
        type="button"
        onClick={() => setPopoverOpen(v => !v)}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-400 bg-amber-50 text-amber-900 text-[10px] sm:text-[11px] font-bold cursor-pointer hover:bg-amber-100 transition-colors"
        title="यस कानुनी व्यवस्थामा लागू हुने अध्यादेश (अध्यादेशले परिमार्जन गर्न सक्ने)"
      >
        <ShieldAlert className="w-3 h-3 text-amber-600 shrink-0" />
        <span>अध्यादेश ({ordinances.length})</span>
      </button>

      {popoverOpen && (
        <div
          className={`absolute left-0 ${
            placement === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
          } z-50 w-80 sm:w-96 rounded-xl border border-amber-300 bg-white shadow-2xl p-3 space-y-2 text-xs text-slate-800 animate-in fade-in zoom-in-95 duration-150`}
        >
          <div className="flex items-center justify-between border-b border-amber-100 pb-2">
            <div className="flex items-center gap-1.5 font-bold text-amber-950">
              <ShieldAlert className="w-4 h-4 text-amber-600" />
              <span>सम्बन्धित अध्यादेश (परिमार्जित/संशोधन कानुन)</span>
            </div>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
            {ordinances.map((ord, idx) => (
              <div
                key={`${ord.ordinancePdfPath}_${idx}`}
                className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-2.5 space-y-1.5"
              >
                <div className="font-bold text-amber-950 flex items-center justify-between gap-1">
                  <span className="truncate">{ord.ordinancePdfName}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-amber-200 text-amber-900 shrink-0">
                    पृ. {ord.page}
                  </span>
                </div>
                <div className="text-[11px] text-slate-700 leading-relaxed">
                  {ord.summaryText}
                </div>
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onOpenPdf(ord.ordinancePdfPath, ord.page, ord.amendmentTitle)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-700 hover:bg-amber-600 text-white text-[10px] font-bold cursor-pointer"
                  >
                    <span>अध्यादेश PDF खोल्नुहोस्</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
