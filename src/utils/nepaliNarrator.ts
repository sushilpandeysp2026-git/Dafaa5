import { cleanSpokenNepali } from './cleanSpokenNepali';
import {
  getCachedClientTtsAudio,
  playTtsWavBase64AndWait,
  setCachedClientTtsAudio,
  speakWithBrowserFallback,
  splitSpeechChunksProgressive,
  stopAllVoicePlayback,
  unlockVoiceAudioPlayback,
} from './voiceAudioPlayer';
import { getFirebaseAuthHeaders } from './userGeminiKeySession';
import { LOCKED_GEMINI_VOICE_NAME } from './voicePreferences';

export interface ActiveSpeechChunkInfo {
  index: number;
  total: number;
  text: string;
  chunks: string[];
  mode: 'neural' | 'offline-male';
}

export interface NarrateOptions {
  text: string;
  language?: 'ne' | 'en';
  userApiKey?: string;
  allowGeminiTts?: boolean;
  onStatus?: (status: 'loading' | 'speaking' | 'idle') => void;
  onChunkChange?: (info: ActiveSpeechChunkInfo | null) => void;
  onError?: (msg: string) => void;
  isCancelled?: () => boolean;
}

const FIRST_CHUNK_TIMEOUT_MS = 4800;
const NEXT_CHUNK_TIMEOUT_MS = 8500;
const LOOKAHEAD_CONCURRENCY = 2;

let activeNarratorAbort: AbortController | null = null;

function cancelActiveNarratorRequests(): void {
  if (activeNarratorAbort) {
    try {
      activeNarratorAbort.abort();
    } catch {
      // ignore abort errors
    }
    activeNarratorAbort = null;
  }
}

async function postJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
  parentSignal: AbortSignal
): Promise<{ ok: boolean; data: any }> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal.aborted) {
    controller.abort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Speaks Nepali (or English) legal text with ultra-fast time-to-first-audio using
 * `ne-NP-SagarNeural`, 2-chunk parallel lookahead prefetching, unlimited chunk streaming,
 * live active-sentence highlight callbacks, and instant deep-male offline fallback.
 */
export async function narrateNepaliDocumentaryText(opts: NarrateOptions): Promise<void> {
  const {
    text,
    language = 'ne',
    userApiKey,
    onStatus,
    onChunkChange,
    onError,
    isCancelled,
  } = opts;

  unlockVoiceAudioPlayback();
  cancelActiveNarratorRequests();
  stopAllVoicePlayback();

  const clean = cleanSpokenNepali(text);
  if (!clean || clean.length < 3) {
    onChunkChange?.(null);
    onStatus?.('idle');
    onError?.('पढेर सुनाउन पर्याप्त पाठ उपलब्ध छैन।');
    return;
  }

  // Smaller first chunk (~120 chars) starts SagarNeural audio ~2x faster; cap raised to 200 so long sections never truncate.
  const chunks = splitSpeechChunksProgressive(clean, 120, 680, 200);
  if (chunks.length === 0) {
    onChunkChange?.(null);
    onStatus?.('idle');
    return;
  }

  const startOfflineFallbackFrom = (startIndex: number) => {
    if (isCancelled?.()) {
      onChunkChange?.(null);
      onStatus?.('idle');
      return;
    }
    const remainingChunks = chunks.slice(startIndex);
    const remainingText = remainingChunks.join(' ');
    onStatus?.('speaking');
    onChunkChange?.({
      index: startIndex,
      total: chunks.length,
      text: remainingChunks[0] || clean,
      chunks,
      mode: 'offline-male',
    });
    const started = speakWithBrowserFallback(remainingText, language, {
      voiceStyle: 'nepali_documentary',
      onStart: () => onStatus?.('speaking'),
      onChunkStart: (offset: number) => {
        const mapped = Math.min(chunks.length - 1, startIndex + offset);
        onChunkChange?.({
          index: mapped,
          total: chunks.length,
          text: chunks[mapped] || remainingChunks[0] || '',
          chunks,
          mode: 'offline-male',
        });
      },
      onEnd: () => {
        onChunkChange?.(null);
        onStatus?.('idle');
      },
      onError: () => {
        onChunkChange?.(null);
        onStatus?.('idle');
        onError?.('ब्राउजर आवाज वा TTS प्ले गर्न सकिएन।');
      },
    });
    if (!started) {
      onChunkChange?.(null);
      onStatus?.('idle');
      onError?.('यो डिभाइसमा आवाज प्ले गर्न समर्थन भेटिएन।');
    }
  };

  // Instant <50ms bypass when offline (skip waiting for network timeouts)
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    startOfflineFallbackFrom(0);
    return;
  }

  onStatus?.('loading');

  const sessionAbort = new AbortController();
  activeNarratorAbort = sessionAbort;
  const abortedOrCancelled = () => Boolean(isCancelled?.() || sessionAbort.signal.aborted);

  const useFreeMaleNeuralTts = language === 'ne' || !userApiKey;
  const authHeaders = useFreeMaleNeuralTts
    ? ({} as Record<string, string>)
    : await getFirebaseAuthHeaders().catch(() => ({} as Record<string, string>));

  const fetchChunkAudio = async (chunkIndex: number): Promise<string> => {
    const chunkText = chunks[chunkIndex];
    const voiceTag = useFreeMaleNeuralTts ? 'FREE_SAGAR' : LOCKED_GEMINI_VOICE_NAME;
    const cacheKey = `${voiceTag}::${language}::${chunkText}`;
    const cached = getCachedClientTtsAudio(cacheKey);
    if (cached) return cached;

    const timeoutMs = chunkIndex === 0 ? FIRST_CHUNK_TIMEOUT_MS : NEXT_CHUNK_TIMEOUT_MS;

    if (useFreeMaleNeuralTts) {
      const { ok, data } = await postJsonWithTimeout(
        '/api/free-tts',
        {},
        { text: chunkText, language },
        timeoutMs,
        sessionAbort.signal
      );
      if (ok && data?.success && data?.audioBase64) {
        const b64 = String(data.audioBase64);
        setCachedClientTtsAudio(cacheKey, b64);
        return b64;
      }
      throw new Error(data?.error || 'Free Nepali Male TTS unavailable');
    }

    const { ok, data } = await postJsonWithTimeout(
      '/api/gemini/tts',
      authHeaders,
      {
        text: chunkText,
        language,
        voiceName: LOCKED_GEMINI_VOICE_NAME,
        voiceStyle: 'nepali_documentary',
        userApiKey: userApiKey || undefined,
      },
      timeoutMs,
      sessionAbort.signal
    );

    if (!ok || !data?.audioBase64) {
      throw new Error(data?.error || 'Gemini TTS unavailable');
    }

    const b64 = String(data.audioBase64);
    setCachedClientTtsAudio(cacheKey, b64);
    return b64;
  };

  const prefetchQueue = new Map<number, Promise<string>>();
  const schedulePrefetch = (fromIdx: number) => {
    for (let k = fromIdx; k < Math.min(chunks.length, fromIdx + LOOKAHEAD_CONCURRENCY + 1); k++) {
      if (!prefetchQueue.has(k) && !abortedOrCancelled()) {
        prefetchQueue.set(
          k,
          fetchChunkAudio(k).catch(() => '')
        );
      }
    }
  };

  let currentIndex = 0;
  try {
    prefetchQueue.set(0, fetchChunkAudio(0));
    schedulePrefetch(1);

    for (let i = 0; i < chunks.length; i++) {
      currentIndex = i;
      if (abortedOrCancelled()) {
        stopAllVoicePlayback();
        onChunkChange?.(null);
        onStatus?.('idle');
        return;
      }

      const audioBase64 = await (prefetchQueue.get(i) || fetchChunkAudio(i));
      prefetchQueue.delete(i);

      if (abortedOrCancelled()) {
        stopAllVoicePlayback();
        onChunkChange?.(null);
        onStatus?.('idle');
        return;
      }

      schedulePrefetch(i + 1);

      if (!audioBase64) {
        throw new Error('Empty audio chunk');
      }

      onStatus?.('speaking');
      onChunkChange?.({
        index: i,
        total: chunks.length,
        text: chunks[i],
        chunks,
        mode: 'neural',
      });

      const playOutcome = await playTtsWavBase64AndWait(audioBase64, {
        voiceStyle: 'nepali_documentary',
        isCancelled: abortedOrCancelled,
      });

      if (playOutcome === 'stopped') {
        onChunkChange?.(null);
        onStatus?.('idle');
        return;
      }
      if (playOutcome === 'blocked' || playOutcome === 'failed') {
        throw new Error('Playback fallback triggered');
      }
    }

    onChunkChange?.(null);
    onStatus?.('idle');
  } catch {
    if (abortedOrCancelled()) {
      onChunkChange?.(null);
      onStatus?.('idle');
      return;
    }
    // Seamlessly continue remaining text from the current chunk using deep-male offline voice
    startOfflineFallbackFrom(currentIndex);
  } finally {
    if (activeNarratorAbort === sessionAbort) {
      activeNarratorAbort = null;
    }
  }
}

export function stopNarrator(): void {
  cancelActiveNarratorRequests();
  stopAllVoicePlayback();
}
