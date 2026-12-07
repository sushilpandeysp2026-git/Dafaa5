import { useEffect, useState } from 'react';

export type VoiceLanguagePref = 'ne' | 'en' | 'auto';

export const VOICE_LANG_STORAGE_KEY = 'nepal_legal_voice_lang_v1';
const VOICE_LANG_EVENT = 'nepal_legal_voice_lang_changed_v1';

export function getStoredVoiceLanguage(): VoiceLanguagePref {
  try {
    const raw = localStorage.getItem(VOICE_LANG_STORAGE_KEY);
    if (raw === 'ne' || raw === 'en' || raw === 'auto') {
      return raw;
    }
  } catch {
    // ignore storage failures
  }
  return 'ne';
}

export function setStoredVoiceLanguage(lang: VoiceLanguagePref): void {
  try {
    localStorage.setItem(VOICE_LANG_STORAGE_KEY, lang);
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(new CustomEvent<VoiceLanguagePref>(VOICE_LANG_EVENT, { detail: lang }));
  } catch {
    // ignore event dispatch errors
  }
}

export function useVoiceLanguagePreference(): [VoiceLanguagePref, (lang: VoiceLanguagePref) => void] {
  const [voiceLang, setVoiceLangState] = useState<VoiceLanguagePref>(() => getStoredVoiceLanguage());

  useEffect(() => {
    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<VoiceLanguagePref>).detail;
      if (detail === 'ne' || detail === 'en' || detail === 'auto') {
        setVoiceLangState(detail);
      } else {
        setVoiceLangState(getStoredVoiceLanguage());
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_LANG_STORAGE_KEY) {
        setVoiceLangState(getStoredVoiceLanguage());
      }
    };
    window.addEventListener(VOICE_LANG_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_LANG_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateVoiceLang = (lang: VoiceLanguagePref) => {
    setVoiceLangState(lang);
    setStoredVoiceLanguage(lang);
  };

  return [voiceLang, updateVoiceLang];
}

export const VOICE_REPLY_STORAGE_KEY = 'nepal_legal_voice_reply_enabled_v1';
const VOICE_REPLY_EVENT = 'nepal_legal_voice_reply_changed_v1';

export function getStoredVoiceReplyEnabled(): boolean {
  try {
    const raw = localStorage.getItem(VOICE_REPLY_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {
    // ignore storage failures
  }
  return true;
}

export function setStoredVoiceReplyEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(VOICE_REPLY_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(new CustomEvent<boolean>(VOICE_REPLY_EVENT, { detail: enabled }));
  } catch {
    // ignore event dispatch errors
  }
}

export function useVoiceReplyPreference(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabledState] = useState<boolean>(() => getStoredVoiceReplyEnabled());

  useEffect(() => {
    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') {
        setEnabledState(detail);
      } else {
        setEnabledState(getStoredVoiceReplyEnabled());
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_REPLY_STORAGE_KEY) {
        setEnabledState(getStoredVoiceReplyEnabled());
      }
    };
    window.addEventListener(VOICE_REPLY_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_REPLY_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateEnabled = (next: boolean) => {
    setEnabledState(next);
    setStoredVoiceReplyEnabled(next);
  };

  return [enabled, updateEnabled];
}

export type VoiceStylePref = 'nepali_documentary';

export const VOICE_STYLE_STORAGE_KEY = 'nepal_legal_voice_style_v5';
const VOICE_STYLE_EVENT = 'nepal_legal_voice_style_changed_v1';

export function isValidVoiceStyle(val: unknown): val is VoiceStylePref {
  return val === 'nepali_documentary';
}

export function getStoredVoiceStyle(): VoiceStylePref {
  return 'nepali_documentary';
}

export function setStoredVoiceStyle(_style: VoiceStylePref): void {
  try {
    localStorage.setItem(VOICE_STYLE_STORAGE_KEY, 'nepali_documentary');
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(
      new CustomEvent<VoiceStylePref>(VOICE_STYLE_EVENT, { detail: 'nepali_documentary' })
    );
  } catch {
    // ignore event dispatch errors
  }
}

export function useVoiceStylePreference(): [VoiceStylePref, (style: VoiceStylePref) => void] {
  const [style, setStyleState] = useState<VoiceStylePref>('nepali_documentary');

  useEffect(() => {
    const onCustomEvent = () => {
      setStyleState('nepali_documentary');
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_STYLE_STORAGE_KEY) {
        setStyleState('nepali_documentary');
      }
    };
    window.addEventListener(VOICE_STYLE_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_STYLE_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateStyle = () => {
    setStyleState('nepali_documentary');
    setStoredVoiceStyle('nepali_documentary');
  };

  return [style, updateStyle];
}

// ---------- Voice Speed (ढिलो / छिटो) Preference ----------
export const VOICE_RATE_STEPS = [0.75, 0.85, 1.0, 1.15, 1.3, 1.45] as const;
export const VOICE_RATE_MIN = 0.75;
export const VOICE_RATE_MAX = 1.45;
export const VOICE_RATE_STORAGE_KEY = 'nepal_legal_voice_rate_v1';
const VOICE_RATE_EVENT = 'nepal_legal_voice_rate_changed_v1';

export function clampVoiceRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0;
  const clamped = Math.max(VOICE_RATE_MIN, Math.min(VOICE_RATE_MAX, rate));
  return Math.round(clamped * 100) / 100;
}

export function getStoredVoiceRate(): number {
  try {
    const raw = localStorage.getItem(VOICE_RATE_STORAGE_KEY);
    if (raw) {
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return clampVoiceRate(parsed);
      }
    }
  } catch {
    // ignore storage failures
  }
  return 1.0;
}

export function setStoredVoiceRate(rate: number): number {
  const next = clampVoiceRate(rate);
  try {
    localStorage.setItem(VOICE_RATE_STORAGE_KEY, String(next));
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(new CustomEvent<number>(VOICE_RATE_EVENT, { detail: next }));
  } catch {
    // ignore event dispatch errors
  }
  return next;
}

export function stepVoiceRate(current: number, direction: 'slower' | 'faster'): number {
  const cur = clampVoiceRate(current);
  if (direction === 'slower') {
    for (let i = VOICE_RATE_STEPS.length - 1; i >= 0; i--) {
      if (VOICE_RATE_STEPS[i] < cur - 0.02) {
        return VOICE_RATE_STEPS[i];
      }
    }
    return VOICE_RATE_MIN;
  }
  for (let i = 0; i < VOICE_RATE_STEPS.length; i++) {
    if (VOICE_RATE_STEPS[i] > cur + 0.02) {
      return VOICE_RATE_STEPS[i];
    }
  }
  return VOICE_RATE_MAX;
}

const DEVA_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
export function formatVoiceRateLabel(rate: number): string {
  const clean = clampVoiceRate(rate);
  const str = Number.isInteger(clean) ? String(clean) : String(clean).replace(/0+$/, '');
  const deva = str.replace(/\d/g, d => DEVA_DIGITS[Number(d)] || d);
  return `${deva}x`;
}

export function useVoiceRatePreference(): [number, (rate: number) => void] {
  const [rate, setRateState] = useState<number>(() => getStoredVoiceRate());

  useEffect(() => {
    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail === 'number' && Number.isFinite(detail)) {
        setRateState(clampVoiceRate(detail));
      } else {
        setRateState(getStoredVoiceRate());
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_RATE_STORAGE_KEY) {
        setRateState(getStoredVoiceRate());
      }
    };
    window.addEventListener(VOICE_RATE_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_RATE_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateRate = (nextRate: number) => {
    const saved = setStoredVoiceRate(nextRate);
    setRateState(saved);
  };

  return [rate, updateRate];
}

// ---------- Voice Lock (आवाज लक) Preference ----------
// Locked ON by default so both Gemini TTS ("Sadaltager") and device fallback voice
// stay pinned to the exact same voice across chunks, tabs, and sessions.
export const LOCKED_GEMINI_VOICE_NAME = 'Sadaltager' as const;
export const VOICE_LOCK_STORAGE_KEY = 'nepal_legal_voice_lock_v1';
export const VOICE_LOCKED_URI_STORAGE_KEY = 'nepal_legal_locked_browser_voice_uri_v1';
const VOICE_LOCK_EVENT = 'nepal_legal_voice_lock_changed_v1';

export function getStoredVoiceLock(): boolean {
  try {
    const raw = localStorage.getItem(VOICE_LOCK_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {
    // ignore storage failures
  }
  return true;
}

export function setStoredVoiceLock(locked: boolean): void {
  try {
    localStorage.setItem(VOICE_LOCK_STORAGE_KEY, locked ? '1' : '0');
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(new CustomEvent<boolean>(VOICE_LOCK_EVENT, { detail: locked }));
  } catch {
    // ignore event dispatch errors
  }
}

export function getStoredLockedBrowserVoiceUri(): string {
  try {
    return String(localStorage.getItem(VOICE_LOCKED_URI_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredLockedBrowserVoiceUri(uri: string): void {
  try {
    if (uri) {
      localStorage.setItem(VOICE_LOCKED_URI_STORAGE_KEY, uri);
    } else {
      localStorage.removeItem(VOICE_LOCKED_URI_STORAGE_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export function useVoiceLockPreference(): [boolean, (locked: boolean) => void] {
  const [locked, setLockedState] = useState<boolean>(() => getStoredVoiceLock());

  useEffect(() => {
    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') {
        setLockedState(detail);
      } else {
        setLockedState(getStoredVoiceLock());
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_LOCK_STORAGE_KEY) {
        setLockedState(getStoredVoiceLock());
      }
    };
    window.addEventListener(VOICE_LOCK_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_LOCK_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateLocked = (next: boolean) => {
    setLockedState(next);
    setStoredVoiceLock(next);
  };

  return [locked, updateLocked];
}
