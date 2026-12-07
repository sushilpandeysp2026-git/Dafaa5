import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
} from 'react';

const STORAGE_KEY = 'nepal_legal_window_font_percents_v1';
const LEGACY_STORAGE_KEY = 'nepal_legal_font_percent';
const MIN_FONT_PERCENT = 80;
const MAX_FONT_PERCENT = 170;
const FONT_STEP = 10;
export const DEFAULT_FONT_PERCENT = 100;

interface FontSizeStoreContextValue {
  getWindowPercent: (windowId: string) => number;
  increaseWindowFontSize: (windowId: string) => void;
  decreaseWindowFontSize: (windowId: string) => void;
  resetWindowFontSize: (windowId: string) => void;
}

interface ScopedFontSizeContextValue {
  windowId: string;
  fontPercent: number;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  resetFontSize: () => void;
  canIncrease: boolean;
  canDecrease: boolean;
}

const FontSizeStoreContext = createContext<FontSizeStoreContextValue | null>(null);

const ScopedFontSizeContext = createContext<ScopedFontSizeContextValue>({
  windowId: 'default',
  fontPercent: DEFAULT_FONT_PERCENT,
  increaseFontSize: () => {},
  decreaseFontSize: () => {},
  resetFontSize: () => {},
  canIncrease: true,
  canDecrease: true,
});

function clampPercent(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_FONT_PERCENT;
  return Math.max(MIN_FONT_PERCENT, Math.min(MAX_FONT_PERCENT, Math.round(val / FONT_STEP) * FONT_STEP));
}

function loadInitialWindowPercents(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const sanitized: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        const clamped = clampPercent(v);
        if (clamped !== DEFAULT_FONT_PERCENT) {
          sanitized[k] = clamped;
        }
      }
    }
    return sanitized;
  } catch {
    return {};
  }
}

export const FontSizeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [percentsByWindow, setPercentsByWindow] = useState<Record<string, number>>(
    loadInitialWindowPercents
  );

  // Ensure legacy global root html font-size is cleared so windows scale strictly individually
  useEffect(() => {
    if (typeof document !== 'undefined' && document.documentElement.style.fontSize) {
      document.documentElement.style.fontSize = '';
    }
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(percentsByWindow));
    } catch {
      // ignore storage errors
    }
  }, [percentsByWindow]);

  const getWindowPercent = useCallback(
    (windowId: string) => percentsByWindow[windowId] ?? DEFAULT_FONT_PERCENT,
    [percentsByWindow]
  );

  const increaseWindowFontSize = useCallback((windowId: string) => {
    setPercentsByWindow(prev => {
      const current = prev[windowId] ?? DEFAULT_FONT_PERCENT;
      const next = Math.min(MAX_FONT_PERCENT, current + FONT_STEP);
      if (next === current) return prev;
      return { ...prev, [windowId]: next };
    });
  }, []);

  const decreaseWindowFontSize = useCallback((windowId: string) => {
    setPercentsByWindow(prev => {
      const current = prev[windowId] ?? DEFAULT_FONT_PERCENT;
      const next = Math.max(MIN_FONT_PERCENT, current - FONT_STEP);
      if (next === current) return prev;
      return { ...prev, [windowId]: next };
    });
  }, []);

  const resetWindowFontSize = useCallback((windowId: string) => {
    setPercentsByWindow(prev => {
      if (!(windowId in prev)) return prev;
      const next = { ...prev };
      delete next[windowId];
      return next;
    });
  }, []);

  const storeValue = useMemo<FontSizeStoreContextValue>(
    () => ({
      getWindowPercent,
      increaseWindowFontSize,
      decreaseWindowFontSize,
      resetWindowFontSize,
    }),
    [getWindowPercent, increaseWindowFontSize, decreaseWindowFontSize, resetWindowFontSize]
  );

  return (
    <FontSizeStoreContext.Provider value={storeValue}>
      {children}
    </FontSizeStoreContext.Provider>
  );
};

export function useWindowFontSize(windowId: string): ScopedFontSizeContextValue {
  const store = useContext(FontSizeStoreContext);
  const [localFallbackPercent, setLocalFallbackPercent] = useState(DEFAULT_FONT_PERCENT);

  const fontPercent = store ? store.getWindowPercent(windowId) : localFallbackPercent;

  const increaseFontSize = useCallback(() => {
    if (store) {
      store.increaseWindowFontSize(windowId);
    } else {
      setLocalFallbackPercent(p => Math.min(MAX_FONT_PERCENT, p + FONT_STEP));
    }
  }, [store, windowId]);

  const decreaseFontSize = useCallback(() => {
    if (store) {
      store.decreaseWindowFontSize(windowId);
    } else {
      setLocalFallbackPercent(p => Math.max(MIN_FONT_PERCENT, p - FONT_STEP));
    }
  }, [store, windowId]);

  const resetFontSize = useCallback(() => {
    if (store) {
      store.resetWindowFontSize(windowId);
    } else {
      setLocalFallbackPercent(DEFAULT_FONT_PERCENT);
    }
  }, [store, windowId]);

  return useMemo(
    () => ({
      windowId,
      fontPercent,
      increaseFontSize,
      decreaseFontSize,
      resetFontSize,
      canIncrease: fontPercent < MAX_FONT_PERCENT,
      canDecrease: fontPercent > MIN_FONT_PERCENT,
    }),
    [windowId, fontPercent, increaseFontSize, decreaseFontSize, resetFontSize]
  );
}

export function useFontSize(explicitWindowId?: string): ScopedFontSizeContextValue {
  const scoped = useContext(ScopedFontSizeContext);
  const store = useContext(FontSizeStoreContext);
  const targetId = explicitWindowId || scoped.windowId;
  const fallbackValue = useWindowFontSize(targetId);

  if (explicitWindowId || !store) {
    return fallbackValue;
  }
  return scoped;
}

interface FontSizeScopeProps {
  windowId: string;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onClick?: React.MouseEventHandler<HTMLElement>;
  as?: 'div' | 'header' | 'section';
}

export const FontSizeScope: React.FC<FontSizeScopeProps> = ({
  windowId,
  children,
  className = '',
  style,
  onClick,
  as = 'div',
}) => {
  const scopedValue = useWindowFontSize(windowId);
  const Tag = as;
  const mergedStyle = useMemo(
    () =>
      ({
        ...style,
        '--win-font-scale': scopedValue.fontPercent / 100,
      }) as React.CSSProperties,
    [style, scopedValue.fontPercent]
  );

  return (
    <ScopedFontSizeContext.Provider value={scopedValue}>
      <Tag
        className={`font-scale-scope ${className}`.trim()}
        style={mergedStyle}
        onClick={onClick}
        data-font-window={windowId}
      >
        {children}
      </Tag>
    </ScopedFontSizeContext.Provider>
  );
};
