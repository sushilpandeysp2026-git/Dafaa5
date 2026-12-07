import React from 'react';
import { useFontSize } from '../context/FontSizeContext';

interface FontSizeControlsProps {
  variant?: 'light' | 'dark';
  className?: string;
  windowId?: string;
}

export const FontSizeControls: React.FC<FontSizeControlsProps> = ({
  variant = 'light',
  className = '',
  windowId,
}) => {
  const {
    fontPercent,
    increaseFontSize,
    decreaseFontSize,
    resetFontSize,
    canIncrease,
    canDecrease,
  } = useFontSize(windowId);

  const containerStyle =
    variant === 'dark'
      ? 'bg-slate-800/90 border-slate-700 text-slate-200'
      : 'bg-slate-100 border-slate-200 text-slate-700';

  const btnStyle =
    variant === 'dark'
      ? 'hover:bg-slate-700 hover:text-white disabled:opacity-35'
      : 'hover:bg-slate-200 hover:text-slate-900 disabled:opacity-35';

  const resetBtnStyle =
    variant === 'dark'
      ? 'bg-indigo-500/25 text-indigo-200 hover:bg-indigo-500/40'
      : 'bg-indigo-100 text-indigo-800 hover:bg-indigo-200';

  const dividerStyle = variant === 'dark' ? 'border-slate-700' : 'border-slate-200';

  const hasHiddenClass = /(?:^|\s)(?:\S+:)?hidden(?:\s|$)/.test(className);
  const displayClass = hasHiddenClass ? '' : 'inline-flex';

  return (
    <div
      className={`${displayClass} items-center rounded-md border overflow-hidden shrink-0 select-none ${containerStyle} ${className}`}
      role="group"
      aria-label="Window text size controls"
    >
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          increaseFontSize();
        }}
        disabled={!canIncrease}
        className={`font-size-control-btn px-1.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer disabled:cursor-not-allowed border-r ${dividerStyle} ${btnStyle}`}
        title={`यस विन्डोको अक्षर ठूलो बनाउनुहोस् (A+) · ${fontPercent}%`}
        aria-label="Increase font size for this window"
      >
        A+
      </button>
      {fontPercent !== 100 && (
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            resetFontSize();
          }}
          className={`font-size-control-btn px-1.5 py-0.5 text-[11px] font-mono font-bold transition-colors cursor-pointer border-r ${dividerStyle} ${resetBtnStyle}`}
          title="यस विन्डोको अक्षर साइज १००% मा रिसेट गर्नुहोस्"
          aria-label="Reset font size for this window"
        >
          {fontPercent}%
        </button>
      )}
      <button
        type="button"
        onClick={e => {
          e.stopPropagation();
          decreaseFontSize();
        }}
        disabled={!canDecrease}
        className={`font-size-control-btn px-1.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer disabled:cursor-not-allowed ${btnStyle}`}
        title={`यस विन्डोको अक्षर सानो बनाउनुहोस् (A-) · ${fontPercent}%`}
        aria-label="Decrease font size for this window"
      >
        A-
      </button>
    </div>
  );
};
