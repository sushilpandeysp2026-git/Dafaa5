// Shared browser audio player & recorder helpers for Gemini Voice Assistant
// Handles mobile/desktop autoplay unlocking, Blob WAV playback, AudioContext fallback,
// persistent playback speed (ढिलो/छिटो), persistent Voice Lock, and browser speechSynthesis fallback.

import {
  clampVoiceRate,
  getStoredLockedBrowserVoiceUri,
  getStoredVoiceLock,
  getStoredVoiceRate,
  setStoredLockedBrowserVoiceUri,
  type VoiceStylePref,
} from './voicePreferences';
import { cleanSpokenNepali } from './cleanSpokenNepali';

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedAudioEl: HTMLAudioElement | null = null;
let sharedObjectUrl: string | null = null;
let sharedPlaybackCtx: AudioContext | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
let activeAuxNodes: AudioNode[] = [];
let activeCallbacks: { onEnd?: () => void } | null = null;
let currentPlaybackRate = clampVoiceRate(getStoredVoiceRate());
let pinnedSessionVoiceUri = getStoredLockedBrowserVoiceUri();

/**
 * Updates voice playback speed immediately—even mid-sentence on WebAudio or HTMLAudio—
 * and updates subsequent browser SpeechSynthesis chunks.
 */
export function updateActiveVoicePlaybackRate(rate: number): number {
  const next = clampVoiceRate(rate);
  currentPlaybackRate = next;
  if (activeBufferSource) {
    try {
      activeBufferSource.playbackRate.value = next;
    } catch {
      // ignore
    }
  }
  if (sharedAudioEl) {
    try {
      sharedAudioEl.playbackRate = next;
      if ('preservesPitch' in sharedAudioEl) {
        (sharedAudioEl as any).preservesPitch = true;
      }
    } catch {
      // ignore
    }
  }
  return next;
}

function revokeObjectUrl() {
  if (sharedObjectUrl) {
    try {
      URL.revokeObjectURL(sharedObjectUrl);
    } catch {
      // ignore
    }
    sharedObjectUrl = null;
  }
}

function getOrCreateAudioEl(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  return sharedAudioEl;
}

function getOrCreatePlaybackCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedPlaybackCtx || sharedPlaybackCtx.state === 'closed') {
    sharedPlaybackCtx = new AudioCtx();
  }
  return sharedPlaybackCtx;
}

let activeSpeechToken = 0;

/**
 * Call synchronously inside user click/tap handlers before async fetches
 * so Android Chrome / iOS Safari allow playback when TTS or local reply plays.
 */
export function unlockVoiceAudioPlayback(): void {
  try {
    const ctx = getOrCreatePlaybackCtx();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch {
    // ignore WebAudio unlock error
  }

  try {
    const el = getOrCreateAudioEl();
    if (el && el.paused && !el.src) {
      el.muted = true;
      el.src = SILENT_WAV_DATA_URI;
      const p = el.play();
      if (p && typeof p.then === 'function') {
        void p
          .then(() => {
            el.pause();
            el.currentTime = 0;
            el.muted = false;
            el.removeAttribute('src');
          })
          .catch(() => {
            el.muted = false;
            el.removeAttribute('src');
          });
      } else {
        el.muted = false;
      }
    }
  } catch {
    // ignore element unlock error
  }

  // Prime mobile browser speechSynthesis inside the same user tap gesture
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      refreshVoicesCache();
      window.speechSynthesis.getVoices();
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
    } catch {
      // ignore speechSynthesis prime error
    }
  }
}

export function stopAllVoicePlayback(): void {
  activeSpeechToken += 1;

  if (sharedAudioEl) {
    try {
      sharedAudioEl.onended = null;
      sharedAudioEl.onerror = null;
      sharedAudioEl.pause();
      sharedAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
  }
  revokeObjectUrl();

  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
      activeBufferSource.disconnect();
    } catch {
      // ignore
    }
    activeBufferSource = null;
  }

  if (activeAuxNodes.length > 0) {
    for (const node of activeAuxNodes) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    activeAuxNodes = [];
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  if (activeCallbacks?.onEnd) {
    const cb = activeCallbacks.onEnd;
    activeCallbacks = null;
    cb();
  }
}

function detectAudioMimeType(bytes: Uint8Array, explicitMime?: string): string {
  if (explicitMime && explicitMime.startsWith('audio/')) {
    return explicitMime;
  }
  if (bytes.length >= 4) {
    // RIFF....WAVE
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return 'audio/wav';
    }
    // ID3 tag or MPEG frame sync (0xFF 0xE0..0xFF)
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    ) {
      return 'audio/mpeg';
    }
    // OggS
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'audio/ogg';
    }
  }
  return 'audio/mpeg';
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = String(base64 || '')
    .replace(/^data:audio\/[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  const binStr = atob(clean);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

function connectCinematicVoiceChain(
  ctx: AudioContext,
  source: AudioBufferSourceNode,
  _voiceStyle: VoiceStylePref
): AudioNode[] {
  const nodes: AudioNode[] = [];
  currentPlaybackRate = clampVoiceRate(getStoredVoiceRate());
  source.playbackRate.value = currentPlaybackRate;

  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 65;

  const chestWarmth = ctx.createBiquadFilter();
  chestWarmth.type = 'peaking';
  chestWarmth.frequency.value = 120;
  chestWarmth.gain.value = 2.0;
  chestWarmth.Q.value = 0.9;

  const clarityPeak = ctx.createBiquadFilter();
  clarityPeak.type = 'peaking';
  clarityPeak.frequency.value = 2850;
  clarityPeak.gain.value = 2.2;
  clarityPeak.Q.value = 1.0;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16;
  compressor.knee.value = 12;
  compressor.ratio.value = 2.2;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.12;

  source.connect(highpass);
  highpass.connect(chestWarmth);
  chestWarmth.connect(clarityPeak);
  clarityPeak.connect(compressor);
  compressor.connect(ctx.destination);

  nodes.push(highpass, chestWarmth, clarityPeak, compressor);
  return nodes;
}

export async function playTtsWavBase64(
  base64Audio: string,
  callbacks?: {
    mimeType?: string;
    voiceStyle?: VoiceStylePref;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): Promise<'played' | 'stopped' | 'blocked' | 'failed'> {
  if (!base64Audio) {
    callbacks?.onError?.();
    return 'failed';
  }

  stopAllVoicePlayback();
  const myToken = activeSpeechToken;
  const voiceStyle: VoiceStylePref = callbacks?.voiceStyle || 'nepali_documentary';

  let wavBytes: Uint8Array;
  try {
    wavBytes = base64ToUint8Array(base64Audio);
  } catch {
    callbacks?.onError?.();
    return 'failed';
  }

  // Prefer Web Audio API DSP chain first for clean broadcast bass, live speed rate, & clarity
  const ctx = getOrCreatePlaybackCtx();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (myToken !== activeSpeechToken) {
        return 'stopped';
      }
      const copyBuf = wavBytes.slice().buffer;
      const decoded = await ctx.decodeAudioData(copyBuf);
      if (myToken !== activeSpeechToken) {
        return 'stopped';
      }
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      const fxNodes = connectCinematicVoiceChain(ctx, source, voiceStyle);
      activeBufferSource = source;
      activeAuxNodes = fxNodes;
      activeCallbacks = { onEnd: callbacks?.onEnd };
      source.onended = () => {
        if (activeBufferSource === source) activeBufferSource = null;
        for (const n of fxNodes) {
          try {
            n.disconnect();
          } catch {
            // ignore
          }
        }
        activeAuxNodes = [];
        activeCallbacks = null;
        callbacks?.onEnd?.();
      };
      callbacks?.onStart?.();
      source.start(0);
      return 'played';
    } catch {
      if (myToken !== activeSpeechToken) {
        return 'stopped';
      }
      // Fall through cleanly to <audio> element playback
    }
  }

  if (myToken !== activeSpeechToken) {
    return 'stopped';
  }

  const detectedMime = detectAudioMimeType(wavBytes, callbacks?.mimeType);
  const blob = new Blob([wavBytes as BlobPart], { type: detectedMime });
  const objectUrl = URL.createObjectURL(blob);
  sharedObjectUrl = objectUrl;

  const el = getOrCreateAudioEl();
  if (el) {
    try {
      currentPlaybackRate = clampVoiceRate(getStoredVoiceRate());
      el.muted = false;
      el.volume = 1;
      el.playbackRate = currentPlaybackRate;
      if ('preservesPitch' in el) {
        (el as any).preservesPitch = true;
      }
      el.src = objectUrl;
      el.load();
      activeCallbacks = { onEnd: callbacks?.onEnd };
      el.onended = () => {
        activeCallbacks = null;
        revokeObjectUrl();
        callbacks?.onEnd?.();
      };
      el.onerror = () => {
        activeCallbacks = null;
        revokeObjectUrl();
        callbacks?.onError?.();
      };
      callbacks?.onStart?.();
      await el.play();
      if (myToken !== activeSpeechToken) {
        try {
          el.pause();
        } catch {
          // ignore
        }
        return 'stopped';
      }
      return 'played';
    } catch (err: any) {
      el.onended = null;
      el.onerror = null;
      activeCallbacks = null;
      if (myToken !== activeSpeechToken) {
        revokeObjectUrl();
        return 'stopped';
      }
      // Fallback to unlocked AudioContext playback if <audio> play failed
      const fallbackCtx = getOrCreatePlaybackCtx();
      if (fallbackCtx) {
        try {
          if (fallbackCtx.state === 'suspended') {
            await fallbackCtx.resume();
          }
          if (myToken !== activeSpeechToken) {
            revokeObjectUrl();
            return 'stopped';
          }
          const copyBuf = wavBytes.slice().buffer;
          const decoded = await fallbackCtx.decodeAudioData(copyBuf);
          if (myToken !== activeSpeechToken) {
            revokeObjectUrl();
            return 'stopped';
          }
          const source = fallbackCtx.createBufferSource();
          source.buffer = decoded;
          const fxNodes = connectCinematicVoiceChain(fallbackCtx, source, voiceStyle);
          activeBufferSource = source;
          activeAuxNodes = fxNodes;
          activeCallbacks = { onEnd: callbacks?.onEnd };
          source.onended = () => {
            if (activeBufferSource === source) activeBufferSource = null;
            activeAuxNodes = [];
            activeCallbacks = null;
            revokeObjectUrl();
            callbacks?.onEnd?.();
          };
          callbacks?.onStart?.();
          source.start(0);
          return 'played';
        } catch {
          // AudioContext decode/play also failed
        }
      }
      revokeObjectUrl();
      callbacks?.onError?.();
      if (err?.name === 'NotAllowedError') {
        return 'blocked';
      }
      return 'failed';
    }
  }

  revokeObjectUrl();
  callbacks?.onError?.();
  return 'failed';
}

export function playTtsWavBase64AndWait(
  base64Audio: string,
  options?: {
    mimeType?: string;
    voiceStyle?: VoiceStylePref;
    onStart?: () => void;
    isCancelled?: () => boolean;
  }
): Promise<'ended' | 'stopped' | 'blocked' | 'failed'> {
  if (!base64Audio || options?.isCancelled?.()) {
    return Promise.resolve(options?.isCancelled?.() ? 'stopped' : 'failed');
  }

  return new Promise(resolve => {
    let settled = false;
    let playbackToken = -1;
    const settle = (status: 'ended' | 'stopped' | 'blocked' | 'failed') => {
      if (settled) return;
      settled = true;
      resolve(status);
    };

    void playTtsWavBase64(base64Audio, {
      mimeType: options?.mimeType,
      voiceStyle: options?.voiceStyle,
      onStart: () => {
        playbackToken = activeSpeechToken;
        options?.onStart?.();
      },
      onEnd: () => {
        if (options?.isCancelled?.() || (playbackToken !== -1 && activeSpeechToken !== playbackToken)) {
          settle('stopped');
        } else {
          settle('ended');
        }
      },
      onError: () => {
        if (options?.isCancelled?.() || (playbackToken !== -1 && activeSpeechToken !== playbackToken)) {
          settle('stopped');
        } else {
          settle('failed');
        }
      },
    }).then(outcome => {
      if (outcome === 'stopped') settle('stopped');
      else if (outcome === 'blocked') settle('blocked');
      else if (outcome === 'failed') settle('failed');
    });
  });
}

export function splitSpeechChunks(text: string, maxLen = 190, maxChunks = 12): string[] {
  const sentences = text
    .split(/(?<=[।.?!;\n])\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return [text.slice(0, maxLen)];

  const chunks: string[] = [];
  let current = '';

  for (const sent of sentences) {
    if (sent.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      const subParts = sent.split(/(?<=[,:-])\s+/);
      let sub = '';
      for (const part of subParts) {
        if ((sub + ' ' + part).trim().length <= maxLen) {
          sub = (sub ? sub + ' ' : '') + part;
        } else {
          if (sub) chunks.push(sub);
          sub = part.length > maxLen ? part.slice(0, maxLen) : part;
        }
      }
      if (sub) chunks.push(sub);
      continue;
    }

    if ((current + ' ' + sent).trim().length <= maxLen) {
      current = (current ? current + ' ' : '') + sent;
    } else {
      if (current) chunks.push(current);
      current = sent;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, maxChunks);
}

/**
 * Splits text so the very first spoken chunk is compact (default ~260 chars / 1-2 sentences)
 * for ultra-fast time-to-first-audio (< 1.2s), while remaining chunks are ~950 chars
 * and can be prefetched in parallel during Chunk 0 playback.
 */
export function splitSpeechChunksProgressive(
  text: string,
  firstMaxLen = 260,
  nextMaxLen = 950,
  maxChunks = 10
): string[] {
  const sentences = text
    .split(/(?<=[।.?!;\n])\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return [text.slice(0, firstMaxLen)];

  const chunks: string[] = [];
  let current = '';

  const currentLimit = () => (chunks.length === 0 ? firstMaxLen : nextMaxLen);

  for (const sent of sentences) {
    const limit = currentLimit();
    if (sent.length > limit) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      const nextLim = currentLimit();
      const subParts = sent.split(/(?<=[,:-])\s+/);
      let sub = '';
      for (const part of subParts) {
        if ((sub + ' ' + part).trim().length <= nextLim) {
          sub = (sub ? sub + ' ' : '') + part;
        } else {
          if (sub) chunks.push(sub);
          sub = part.length > nextLim ? part.slice(0, nextLim) : part;
        }
      }
      if (sub) chunks.push(sub);
      continue;
    }

    if ((current + ' ' + sent).trim().length <= limit) {
      current = (current ? current + ' ' : '') + sent;
    } else {
      if (current) chunks.push(current);
      current = sent;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, maxChunks);
}

const CLIENT_TTS_CACHE_MAX = 36;
const clientTtsWavCache = new Map<string, string>();

export function getCachedClientTtsAudio(key: string): string | undefined {
  const hit = clientTtsWavCache.get(key);
  if (!hit) return undefined;
  clientTtsWavCache.delete(key);
  clientTtsWavCache.set(key, hit);
  return hit;
}

export function setCachedClientTtsAudio(key: string, base64Wav: string): void {
  if (!key || !base64Wav) return;
  if (clientTtsWavCache.size >= CLIENT_TTS_CACHE_MAX) {
    const oldest = clientTtsWavCache.keys().next().value;
    if (oldest) clientTtsWavCache.delete(oldest);
  }
  clientTtsWavCache.set(key, base64Wav);
}

let cachedBrowserVoices: SpeechSynthesisVoice[] = [];

function refreshVoicesCache(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  try {
    const list = window.speechSynthesis.getVoices();
    if (list && list.length > 0) {
      cachedBrowserVoices = list;
    }
  } catch {
    // ignore
  }
  return cachedBrowserVoices;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    refreshVoicesCache();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', refreshVoicesCache);
    } else if ('onvoiceschanged' in window.speechSynthesis) {
      (window.speechSynthesis as any).onvoiceschanged = refreshVoicesCache;
    }
  } catch {
    // ignore
  }
}

// Explicit male voice markers across Google Android, Samsung, Microsoft Windows, Apple iOS/macOS
const MALE_HINTS =
  /(sagar|ne-np-x-nem|\bnem\b|male|purush|gents|man\b|boy\b|hemant\b|madhur|prabhat|ravi|rishi|tarun|ajay|vijay|deepak|sunil|anand|sanjay|guy|george|david|mark|alex|daniel|hia|hie|hid|him|mle|smh)/i;

// Known female voice markers (including Microsoft Hemkala and Google's single female Nepali voice: ne-np-x-nep)
const FEMALE_HINTS =
  /(hemkala|hemanta|female|mahila|woman|girl|lady|kalpana|swara|neerja|heera|lekha|priya|zira|samantha|victoria|karen|veena|kore|zephyr|susan|catherine|hazel|hib|hic|ne-np-x-nep|nepali\s*\(nepal\)|nepali\(nepal\))/i;

function pickBestSpeechVoice(
  lang: 'ne' | 'en',
  textSample: string,
  _voiceStyle: VoiceStylePref = 'nepali_documentary'
): SpeechSynthesisVoice | undefined {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined;
  let voices = refreshVoicesCache();
  if (voices.length === 0) {
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch {
      voices = [];
    }
  }
  if (voices.length === 0) return undefined;

  const isLocked = getStoredVoiceLock();
  const hasDevanagari = /[\u0900-\u097F]/.test(textSample);

  // If voice lock is enabled and we already pinned a non-female voice URI, reuse that exact voice consistently
  if (isLocked && (hasDevanagari || lang === 'ne')) {
    const savedUri = pinnedSessionVoiceUri || getStoredLockedBrowserVoiceUri();
    if (savedUri) {
      const pinned = voices.find(v => v.voiceURI === savedUri || v.name === savedUri);
      const pinnedDesc = `${pinned?.name || ''} ${pinned?.voiceURI || ''}`.toLowerCase();
      if (pinned && !FEMALE_HINTS.test(pinnedDesc)) {
        return pinned;
      }
    }
  }

  // If text is pure English and requested lang is 'en'
  if (lang === 'en' && !hasDevanagari) {
    const enVoices = voices.filter(v => (v.lang || '').toLowerCase().startsWith('en'));
    const maleEn = enVoices.find(
      v =>
        MALE_HINTS.test(`${v.name} ${v.voiceURI}`) &&
        !FEMALE_HINTS.test(`${v.name} ${v.voiceURI}`)
    );
    if (maleEn) return maleEn;
    const neutralEn = enVoices.find(v => !FEMALE_HINTS.test(`${v.name} ${v.voiceURI}`));
    if (neutralEn) return neutralEn;
    return enVoices[0] || voices[0];
  }

  // Devanagari text (Nepali legal text):
  // Prioritize native Nepali male first, then any fluent native Nepali (deep pitch shifted),
  // then Devanagari male — never use high-pitched female voice unless no alternative exists.
  const scored = voices.map(v => {
    const nameUri = `${v.name || ''} ${v.voiceURI || ''}`.toLowerCase();
    const vLang = (v.lang || '').toLowerCase();
    const isExplicitFemale = FEMALE_HINTS.test(nameUri);
    const isExplicitMale = MALE_HINTS.test(nameUri) && !isExplicitFemale;
    const isNativeNepali = vLang === 'ne-np' || vLang === 'ne' || vLang.startsWith('ne-');
    const isDevanagariLang =
      isNativeNepali ||
      vLang.startsWith('hi') ||
      vLang.startsWith('mr') ||
      vLang.startsWith('sa') ||
      vLang.startsWith('bho');

    let score = 0;

    if (isNativeNepali && isExplicitMale) {
      score = 30000;
    } else if (isNativeNepali && !isExplicitFemale) {
      score = 24000;
    } else if (isDevanagariLang && isExplicitMale) {
      score = 20000;
      if (/hia|hie|hid|hemant|madhur|rishi|prabhat/i.test(nameUri)) {
        score += 2000;
      }
    } else if (isNativeNepali) {
      score = 13000;
    } else if (isDevanagariLang && !isExplicitFemale) {
      score = 9000;
    } else if (isDevanagariLang) {
      score = 7000;
    } else if (vLang.startsWith('en') && isExplicitMale) {
      score = 1500;
    } else {
      score = 10;
    }

    return { voice: v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const chosen = scored[0]?.voice;
  if (chosen && isLocked && (hasDevanagari || lang === 'ne')) {
    const id = chosen.voiceURI || chosen.name;
    if (id) {
      pinnedSessionVoiceUri = id;
      setStoredLockedBrowserVoiceUri(id);
    }
  }
  return chosen;
}

export function resetAndRelockBestVoice(): void {
  pinnedSessionVoiceUri = '';
  setStoredLockedBrowserVoiceUri('');
  pickBestSpeechVoice('ne', 'नेपालको संविधान धारा १');
}

export function speakWithBrowserFallback(
  rawText: string,
  lang: 'ne' | 'en' = 'ne',
  callbacks?: {
    voiceStyle?: VoiceStylePref;
    onStart?: () => void;
    onChunkStart?: (chunkIndex: number) => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  const clean = cleanSpokenNepali(rawText);
  if (!clean) return false;

  const voiceStyle: VoiceStylePref = callbacks?.voiceStyle || 'nepali_documentary';

  try {
    stopAllVoicePlayback();
    const myToken = ++activeSpeechToken;
    const chunks = splitSpeechChunks(clean.slice(0, 24000));
    const matchedVoice = pickBestSpeechVoice(lang, clean, voiceStyle);
    const hasDevanagari = /[\u0900-\u097F]/.test(clean);
    const utteranceLang =
      lang === 'en' && !hasDevanagari
        ? 'en-US'
        : matchedVoice?.lang || 'ne-NP';

    const voiceDescriptor = `${matchedVoice?.name || ''} ${matchedVoice?.voiceURI || ''}`.toLowerCase();
    const isActuallyMale =
      MALE_HINTS.test(voiceDescriptor) && !FEMALE_HINTS.test(voiceDescriptor);

    let idx = 0;
    let started = false;
    activeCallbacks = { onEnd: callbacks?.onEnd };

    const speakNextChunk = () => {
      if (myToken !== activeSpeechToken) return;
      if (idx >= chunks.length) {
        if (activeCallbacks?.onEnd === callbacks?.onEnd) {
          activeCallbacks = null;
        }
        callbacks?.onEnd?.();
        return;
      }

      const currentChunkIdx = idx++;
      const chunkText = chunks[currentChunkIdx];
      const utterance = new SpeechSynthesisUtterance(chunkText);
      utterance.lang = utteranceLang;

      // Keep locked consistent deep male documentary voice & live speed across every chunk
      utterance.pitch = isActuallyMale ? 0.88 : 0.65;
      const baseRate = clampVoiceRate(getStoredVoiceRate());
      utterance.rate = Math.max(0.75, Math.min(1.45, baseRate));

      if (matchedVoice) {
        utterance.voice = matchedVoice;
        utterance.lang = matchedVoice.lang;
      }

      let chunkFinished = false;

      utterance.onstart = () => {
        if (myToken !== activeSpeechToken) return;
        if (!started) {
          started = true;
          callbacks?.onStart?.();
        }
        callbacks?.onChunkStart?.(currentChunkIdx);
      };
      utterance.onend = () => {
        if (chunkFinished || myToken !== activeSpeechToken) return;
        chunkFinished = true;
        speakNextChunk();
      };
      utterance.onerror = () => {
        if (chunkFinished || myToken !== activeSpeechToken) return;
        chunkFinished = true;
        if (idx < chunks.length) {
          speakNextChunk();
        } else {
          if (activeCallbacks?.onEnd === callbacks?.onEnd) {
            activeCallbacks = null;
          }
          callbacks?.onError?.();
        }
      };

      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
    };

    callbacks?.onStart?.();
    started = true;
    speakNextChunk();
    return true;
  } catch {
    callbacks?.onError?.();
    return false;
  }
}

export function stripMarkdownForSpeech(text: string): string {
  return cleanSpokenNepali(text);
}

export function pickSupportedRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}
