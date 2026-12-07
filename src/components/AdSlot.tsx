import React, { useEffect, useRef, useState } from 'react';
import {
  AD_SLOTS,
  SHOW_AD_SPACE_RESERVATIONS,
  type AdSlotId,
} from '../config/adsConfig';

interface AdSlotProps {
  slotId: AdSlotId;
  className?: string;
}

function useMinViewportWidth(minWidthPx?: number): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (!minWidthPx) return true;
    if (typeof window === 'undefined') return false;
    return window.innerWidth >= minWidthPx;
  });

  useEffect(() => {
    if (!minWidthPx || typeof window === 'undefined' || !window.matchMedia) {
      setMatches(true);
      return;
    }
    const mq = window.matchMedia(`(min-width: ${minWidthPx}px)`);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [minWidthPx]);

  return matches;
}

export const AdSlot: React.FC<AdSlotProps> = ({ slotId, className = '' }) => {
  const spec = AD_SLOTS[slotId];
  const isViewportEligible = useMinViewportWidth(spec.minViewportWidthPx);
  const containerRef = useRef<HTMLDivElement>(null);

  const hasLiveAdUnit = Boolean(spec.scriptUrl && spec.adsterraKey);

  useEffect(() => {
    if (!isViewportEligible || !hasLiveAdUnit || !spec.scriptUrl || !spec.adsterraKey) return;
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = '';

    const iframe = document.createElement('iframe');
    iframe.style.width = `${spec.width || 300}px`;
    iframe.style.height = `${spec.height || 250}px`;
    iframe.style.border = 'none';
    iframe.style.overflow = 'hidden';
    iframe.scrolling = 'no';
    iframe.title = spec.titleNe;
    container.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(`
        <!DOCTYPE html>
        <html>
          <head><style>body{margin:0;padding:0;display:flex;justify-content:center;align-items:center;background:transparent;}</style></head>
          <body>
            <script>
              atOptions = {
                'key' : '${spec.adsterraKey}',
                'format' : 'iframe',
                'height' : ${spec.height || 250},
                'width' : ${spec.width || 300},
                'params' : {}
              };
            </script>
            <script data-cfasync="false" src="${spec.scriptUrl}"></script>
          </body>
        </html>
      `);
      doc.close();
    }
  }, [isViewportEligible, hasLiveAdUnit, spec]);

  if (!isViewportEligible) return null;
  if (!hasLiveAdUnit && !SHOW_AD_SPACE_RESERVATIONS) return null;

  return (
    <aside
      aria-label={`विज्ञापन स्थान ${spec.slotNumberDeva} — ${spec.titleNe}`}
      data-ad-slot-id={spec.id}
      className={`${spec.containerClass} ${className}`}
    >
      <div className="flex items-center justify-between px-1 mb-1 text-[10px] text-slate-400 select-none">
        <span>विज्ञापन · Advertisement</span>
      </div>

      <div
        ref={containerRef}
        className={`w-full ${spec.minHeightClass} rounded-xl bg-slate-50/50 border border-slate-200/60 overflow-x-auto flex items-center justify-center`}
      />
    </aside>
  );
};
