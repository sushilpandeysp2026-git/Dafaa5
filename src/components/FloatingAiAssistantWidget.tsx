import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { flushSync } from 'react-dom';
import {
  MessageSquareText,
  Sparkles,
  Move,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Square,
  X,
  Loader2,
  Languages,
  CheckCircle2,
  Send,
  Smartphone,
  ExternalLink,
} from 'lucide-react';
import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { safeFetchJson } from '../utils/safeFetchJson';
import {
  diagnoseMicBlockReason,
  hasGrantedMicPermission,
  markMicPermissionDenied,
  markMicPermissionGranted,
  subscribeMicPermissionState,
  triggerInstantMicPermissionPrompt,
} from '../utils/micPermission';
import {
  useVoiceLanguagePreference,
  useVoiceReplyPreference,
} from '../utils/voicePreferences';
import {
  getCachedClientTtsAudio,
  playTtsWavBase64AndWait,
  setCachedClientTtsAudio,
  speakWithBrowserFallback,
  splitSpeechChunksProgressive,
  stopAllVoicePlayback,
  unlockVoiceAudioPlayback,
} from '../utils/voiceAudioPlayer';
import { cleanSpokenNepali, isConstitutionDocument } from '../utils/cleanSpokenNepali';
import { VoiceSpeedLockControls } from './VoiceSpeedLockControls';
import {
  isBrowserSpeechRecognitionSupported,
  resolveLocalVoiceCommand,
  startBrowserSpeechRecognition,
  type BrowserSpeechSession,
} from '../utils/localVoiceAssistant';
import {
  getSemanticBrainStatus,
  subscribeSemanticBrainStatus,
  triggerAiPreloadNow,
  type SemanticBrainStatus,
} from '../utils/localSemanticBrain';
import {
  clearStoredVoiceMemory,
  getStoredVoiceMemory,
  recordVoiceInteraction,
} from '../utils/voiceMemory';
import { loadFolderPdfRegistry } from '../utils/nepaliPhoneticMatch';
import { hydrateSharedLearningRules } from '../services/searchQaSyncService';
import { SearchFeedbackControls } from './SearchFeedbackControls';

export interface MatchedVoiceDocRef {
  pdfPath: string;
  pdfName: string;
  cleanTitle: string;
  folderName?: string;
  page?: string;
  sectionSummaryLabel?: string;
  fullSpokenText?: string;
}

export interface VoiceActionPayload {
  action:
    | 'read_pdf'
    | 'search_dafa'
    | 'open_folder'
    | 'open_pdf'
    | 'open_summary'
    | 'explain_current'
    | 'ask_question'
    | 'close_viewer';
  params: {
    folderId?: string;
    folderTabId?: string;
    pdfPath?: string;
    pdfQuery?: string;
    sectionQuery?: string;
    page?: string;
    question?: string;
    language: 'ne' | 'en';
  };
  spokenReply?: string;
  displayText?: string;
  matchedPdfPath?: string;
  matchedPdfName?: string;
  matchedPage?: string;
  matchedRow?: LegalRow;
  matchedDocs?: MatchedVoiceDocRef[];
  searchScopeLabel?: string;
  searchScopeTier?: 1 | 2 | 3 | 4;
}

interface FloatingAiAssistantWidgetProps {
  onOpenChat: (prefill?: { userPrompt?: string; assistantReply?: string }) => void;
  isOpen?: boolean;
  isAdminOrOwner?: boolean;
  allRows?: LegalRow[];
  documents?: DocumentSummary[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  onExecuteVoiceAction?: (payload: VoiceActionPayload) => void;
  getActiveContext?: (transcript?: string) => Record<string, any>;
}

const STORAGE_KEY = 'nepal_legal_floating_ai_pos_v2';

// Remembers within the browser session ONLY if /api/free-tts route is absent (404/405 on static CDN)
// so offline/static builds fall back immediately without disabling SagarNeural on transient slow responses.
let freeTtsRouteMissingInDeployment = false;

function cleanRawErrorText(raw: string, fallback = 'आवाज प्रशोधनमा समस्या आयो।'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && (trimmed.includes('"message"') || trimmed.includes('"error"'))) {
    try {
      const parsed = JSON.parse(trimmed);
      const inner = parsed?.error?.message || parsed?.message;
      if (inner && typeof inner === 'string') {
        if (/high demand|overloaded|spikes in demand|503|UNAVAILABLE/i.test(inner)) {
          return 'Gemini AI सर्भरमा हाल अत्यधिक चाप छ। कृपया तल टाइप गरी सोध्नुहोस्।';
        }
        if (/quota|resource exhausted|429/i.test(inner)) {
          return 'Gemini API को अनुरोध सीमा (Quota) सकिएको छ। कृपया आफ्नै Key राख्नुहोस् वा तल टाइप गर्नुहोस्।';
        }
        return inner;
      }
    } catch {
      // ignore
    }
  }
  if (/high demand|overloaded|spikes in demand|503|UNAVAILABLE/i.test(trimmed)) {
    return 'Gemini AI सर्भरमा हाल अत्यधिक चाप छ। कृपया तल टाइप गरी सोध्नुहोस्।';
  }
  return trimmed;
}

function renderFormattedVoiceReply(text: string): React.ReactNode {
  if (!text) return null;
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return (
      <React.Fragment key={lineIdx}>
        {parts.map((part, partIdx) => {
          if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
            return (
              <strong key={partIdx} className="font-bold text-amber-200">
                {part.slice(2, -2)}
              </strong>
            );
          }
          return <React.Fragment key={partIdx}>{part}</React.Fragment>;
        })}
        {lineIdx < lines.length - 1 ? <br /> : null}
      </React.Fragment>
    );
  });
}

export const FloatingAiAssistantWidget: React.FC<FloatingAiAssistantWidgetProps> = ({
  onOpenChat,
  isOpen = false,
  isAdminOrOwner: _isAdminOrOwner = false,
  allRows = [],
  documents = [],
  cachedDafaMap,
  cachedPdfSummaries = [],
  onExecuteVoiceAction,
  getActiveContext,
}) => {
  const [semanticBrainStatus, setSemanticBrainStatus] = useState<SemanticBrainStatus>(
    () => getSemanticBrainStatus()
  );

  useEffect(() => {
    return subscribeSemanticBrainStatus(setSemanticBrainStatus);
  }, []);

  const [voiceIndexDocs, setVoiceIndexDocs] = useState<DocumentSummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;

    const loadAuxVoiceRegistries = () => {
      if (cancelled) return;
      void hydrateSharedLearningRules();
      void loadFolderPdfRegistry();
      void safeFetchJson('/data/pdf_voice_index.json')
        .then(res => {
          if (cancelled || !res.ok || !Array.isArray(res.data?.folders)) return;
          const extraDocs: DocumentSummary[] = [];
          for (const folder of res.data.folders) {
            for (const pdf of folder?.pdfs || []) {
              if (!pdf?.path || !pdf?.filename) continue;
              extraDocs.push({
                path: pdf.path,
                filename: pdf.filename,
                folderId: pdf.folderId || folder.folderId || '',
                folderName: pdf.folderName || folder.folderName || '',
                subfolderId: pdf.subfolderId || '',
                subfolderName: pdf.subfolderName || '',
                category: pdf.folderName || folder.folderName || '',
                size: 0,
                totalSections: 0,
                totalSchedules: 0,
                totalRows: 0,
              });
            }
          }
          if (!cancelled && extraDocs.length > 0) {
            setVoiceIndexDocs(extraDocs);
          }
        })
        .catch(() => undefined);
    };

    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    if (typeof ric === 'function') {
      idleHandle = ric(loadAuxVoiceRegistries, { timeout: 1400 });
    } else {
      timerHandle = window.setTimeout(loadAuxVoiceRegistries, 650);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null && typeof cic === 'function') cic(idleHandle);
      if (timerHandle !== null) window.clearTimeout(timerHandle);
    };
  }, []);

  const effectiveVoiceDocuments = useMemo(() => {
    if (voiceIndexDocs.length === 0) return documents;
    const seenPaths = new Set(documents.map(d => d.path));
    const additions = voiceIndexDocs.filter(d => d.path && !seenPaths.has(d.path));
    return additions.length > 0 ? [...documents, ...additions] : documents;
  }, [documents, voiceIndexDocs]);

  const widgetRef = useRef<HTMLDivElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [preferredLang, setPreferredLang] = useVoiceLanguagePreference();
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useVoiceReplyPreference();
  const voiceStyle = 'nepali_documentary' as const;

  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceStage, setVoiceStage] = useState<string>('');
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [quickTextInput, setQuickTextInput] = useState<string>('');
  const [lastTranscript, setLastTranscript] = useState<string>('');
  const [lastReply, setLastReply] = useState<string>('');
  const [lastSearchScope, setLastSearchScope] = useState<string>('');
  const [lastMatchedDocs, setLastMatchedDocs] = useState<MatchedVoiceDocRef[]>([]);
  const [lastPayloadMeta, setLastPayloadMeta] = useState<{
    scopeTier?: number;
    actionType?: string;
    elapsedMs?: number;
  }>({});
  const [lastReplyLang, setLastReplyLang] = useState<'ne' | 'en'>('ne');
  const [lastAudioBase64, setLastAudioBase64] = useState<string>('');
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);
  const [voiceNotice, setVoiceNotice] = useState<string>('');
  const [voiceError, setVoiceError] = useState<string>('');
  const [, setIsMicPermissionError] = useState<boolean>(false);
  const [, setMicPermissionBlockedPermanent] = useState<boolean>(false);
  const [, setMicGrantedPersistent] = useState<boolean>(() =>
    hasGrantedMicPermission()
  );
  const [hudVisible, setHudVisible] = useState<boolean>(false);
  const [memoryTurnCount, setMemoryTurnCount] = useState<number>(
    () => getStoredVoiceMemory().recentTurns.length
  );

  useEffect(() => {
    if (hudVisible) {
      triggerAiPreloadNow(true);
    }
  }, [hudVisible]);

  useEffect(() => {
    return subscribeMicPermissionState(granted => {
      setMicGrantedPersistent(granted);
      if (granted) {
        setIsMicPermissionError(false);
        setMicPermissionBlockedPermanent(false);
        setVoiceError(prev =>
          /माइक्रोफोन अनुमति|Microphone Permission/i.test(prev) ? '' : prev
        );
      }
    });
  }, []);

  const latestPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastSizeRef = useRef<{ w: number; h: number } | null>(null);
  const isDraggingRef = useRef<boolean>(false);

  const speechSessionRef = useRef<BrowserSpeechSession | null>(null);
  const ttsSequenceRef = useRef<number>(0);
  const lastReplyPdfNameRef = useRef<string>('');
  const lastReplySpeechTextRef = useRef<string>('');
  const lastMatchedDocsRef = useRef<MatchedVoiceDocRef[]>([]);
  const recentCommandRef = useRef<{ text: string; ts: number }>({ text: '', ts: 0 });
  const [isTtsPreparing, setIsTtsPreparing] = useState<boolean>(false);

  const dragStartRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    hasMoved: boolean;
    source: 'launcher' | 'hud';
  } | null>(null);

  const setClampedPosition = useCallback(
    (rawX: number, rawY: number, wOverride?: number, hOverride?: number) => {
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const margin = 8;
      const rect = widgetRef.current?.getBoundingClientRect();
      const w = wOverride ?? (rect && rect.width > 0 ? rect.width : 185);
      const h = hOverride ?? (rect && rect.height > 0 ? rect.height : 104);
      const maxX = Math.max(margin, vw - w - margin);
      const maxY = Math.max(margin, vh - h - margin);
      const next = {
        x: Math.round(Math.max(margin, Math.min(maxX, rawX))),
        y: Math.round(Math.max(margin, Math.min(maxY, rawY))),
      };
      latestPosRef.current = next;
      setPosition(next);
      return next;
    },
    []
  );

  useEffect(() => {
    const initializePosition = () => {
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const widgetWidth = 185;
      const widgetHeight = 104;
      const margin = 16;

      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (
            typeof parsed.x === 'number' &&
            typeof parsed.y === 'number' &&
            !isNaN(parsed.x) &&
            !isNaN(parsed.y)
          ) {
            setClampedPosition(parsed.x, parsed.y, widgetWidth, widgetHeight);
            return;
          }
        }
      } catch {
        // ignore
      }

      setClampedPosition(vw - widgetWidth - margin, vh - widgetHeight - margin, widgetWidth, widgetHeight);
    };

    initializePosition();

    const handleViewportResize = () => {
      if (isDraggingRef.current) return;
      const cur = latestPosRef.current;
      if (!cur) return;
      const rect = widgetRef.current?.getBoundingClientRect();
      const w = rect && rect.width > 0 ? rect.width : 185;
      const h = rect && rect.height > 0 ? rect.height : 104;
      lastSizeRef.current = { w, h };
      setClampedPosition(cur.x, cur.y, w, h);
    };

    window.addEventListener('resize', handleViewportResize);
    window.visualViewport?.addEventListener('resize', handleViewportResize);
    return () => {
      window.removeEventListener('resize', handleViewportResize);
      window.visualViewport?.removeEventListener('resize', handleViewportResize);
    };
  }, [setClampedPosition]);

  useEffect(() => {
    const el = widgetRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(entries => {
      if (isDraggingRef.current) return;
      const entry = entries[0];
      const rect = entry?.contentRect || el.getBoundingClientRect();
      const newW = rect.width;
      const newH = rect.height;
      if (newW <= 0 || newH <= 0) return;

      const curPos = latestPosRef.current;
      const prevSize = lastSizeRef.current;
      lastSizeRef.current = { w: newW, h: newH };

      if (!curPos) return;
      if (!prevSize) {
        setClampedPosition(curPos.x, curPos.y, newW, newH);
        return;
      }

      const dw = newW - prevSize.w;
      const dh = newH - prevSize.h;
      if (Math.abs(dw) > 0.5 || Math.abs(dh) > 0.5) {
        // Anchor bottom-right corner when HUD opens/resizes so launcher never gets pushed off-screen
        setClampedPosition(curPos.x - dw, curPos.y - dh, newW, newH);
      } else {
        setClampedPosition(curPos.x, curPos.y, newW, newH);
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [position !== null, setClampedPosition]);

  const cleanupRecordingResources = useCallback(() => {
    // Web Speech API session cleanup handled cleanly by speechSessionRef
  }, []);

  useEffect(() => {
    return () => {
      cleanupRecordingResources();
      speechSessionRef.current?.abort();
      stopAllVoicePlayback();
    };
  }, [cleanupRecordingResources]);

  const stopAudioPlayback = useCallback(() => {
    ttsSequenceRef.current += 1;
    stopAllVoicePlayback();
    setIsSpeaking(false);
  }, []);

  const playBase64Wav = useCallback(
    async (
      base64Audio: string,
      fallbackText?: string,
      fallbackLang: 'ne' | 'en' = 'ne',
      seqId?: number
    ): Promise<'ended' | 'stopped' | 'blocked' | 'failed'> => {
      if (!base64Audio) return 'failed';
      setAutoplayBlocked(false);
      const outcome = await playTtsWavBase64AndWait(base64Audio, {
        voiceStyle,
        onStart: () => setIsSpeaking(true),
        isCancelled: () => typeof seqId === 'number' && ttsSequenceRef.current !== seqId,
      });
      if (outcome === 'blocked') {
        setIsSpeaking(false);
        setAutoplayBlocked(true);
      } else if (outcome === 'failed' && fallbackText) {
        const spokeFallback = speakWithBrowserFallback(fallbackText, fallbackLang, {
          voiceStyle,
          onStart: () => setIsSpeaking(true),
          onEnd: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        });
        if (!spokeFallback) {
          setAutoplayBlocked(true);
        }
      }
      return outcome;
    },
    [voiceStyle]
  );

  const speakReplyOutLoud = useCallback(
    async (
      textToSpeak: string,
      lang: 'ne' | 'en',
      cachedBase64?: string,
      matchedPdfNameHint?: string
    ) => {
      const pdfHint = matchedPdfNameHint ?? lastReplyPdfNameRef.current;
      const clean = cleanSpokenNepali(String(textToSpeak || '').trim(), {
        isConstitution: isConstitutionDocument({
          pdfName: pdfHint,
          textSample: textToSpeak,
        }),
      });
      if (!clean) return;
      setVoiceNotice('');
      setAutoplayBlocked(false);

      const seqId = ++ttsSequenceRef.current;
      const isCancelled = () => ttsSequenceRef.current !== seqId;

      if (cachedBase64) {
        const res = await playBase64Wav(cachedBase64, clean, lang, seqId);
        if (!isCancelled() && res === 'ended') {
          setIsSpeaking(false);
        }
        return;
      }

      // Zero-key voice playback:
      // 1) If offline or /api/free-tts route is missing (404/405), jump straight to browser speechSynthesis
      // 2) Otherwise stream free ne-NP-SagarNeural (Nepali Male Pahadi) in compact chunks so Chunk 0 starts fast
      const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (offlineNow || freeTtsRouteMissingInDeployment) {
        const spokeOffline = speakWithBrowserFallback(clean, lang, {
          voiceStyle,
          onStart: () => setIsSpeaking(true),
          onEnd: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        });
        setVoiceStage('');
        setIsTtsPreparing(false);
        if (!spokeOffline) {
          setIsSpeaking(false);
          setVoiceNotice('यो डिभाइसमा अफलाइन आवाज उपलब्ध छैन।');
        }
        return;
      }

      const selectedVoiceName = 'FREE_SAGAR';
      setIsTtsPreparing(true);

      // Compact first chunk (~160 chars) + moderate subsequent chunks (~420 chars) keep every
      // ne-NP-SagarNeural request fast (<3s) even on mobile cellular networks.
      const chunks = splitSpeechChunksProgressive(clean, 160, 420, 24);
      const makeTtsCacheKey = (chunkText: string) =>
        `${selectedVoiceName}::${lang}::${chunkText}`;

      const fetchChunkAudio = async (chunkText: string) => {
        const cKey = makeTtsCacheKey(chunkText);
        const cachedHit = getCachedClientTtsAudio(cKey);
        if (cachedHit) {
          return {
            ok: true,
            status: 200,
            data: { success: true, audioBase64: cachedHit },
          };
        }
        if (freeTtsRouteMissingInDeployment) {
          return { ok: false, status: 404, data: null };
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          if (isCancelled()) {
            return { ok: false, status: 0, data: null };
          }
          const reqStarted = Date.now();
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 4800) : null;
          try {
            const res = await fetch('/api/free-tts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: ctrl?.signal,
              body: JSON.stringify({
                text: chunkText,
                language: lang,
              }),
            });
            if (res.status === 404 || res.status === 405) {
              freeTtsRouteMissingInDeployment = true;
              return { ok: false, status: res.status, data: null };
            }
            const rawText = await res.text();
            let parsed: any = null;
            try {
              parsed = rawText ? JSON.parse(rawText) : null;
            } catch {
              parsed = null;
            }
            if (res.ok && parsed?.success && parsed?.audioBase64) {
              setCachedClientTtsAudio(cKey, String(parsed.audioBase64));
              return { ok: true, status: res.status, data: parsed };
            }
            if (attempt === 0 && !isCancelled() && Date.now() - reqStarted < 1800) {
              continue;
            }
            return { ok: false, status: res.status, data: parsed };
          } catch {
            if (
              attempt === 0 &&
              !isCancelled() &&
              Date.now() - reqStarted < 1800 &&
              !(typeof navigator !== 'undefined' && navigator.onLine === false)
            ) {
              continue;
            }
            return { ok: false, status: 0, data: null };
          } finally {
            if (timer !== null) window.clearTimeout(timer);
          }
        }
        return { ok: false, status: 0, data: null };
      };

      try {
        const firstCached = getCachedClientTtsAudio(makeTtsCacheKey(chunks[0]));
        if (!firstCached) {
          setVoiceStage(lang === 'en' ? 'Preparing voice...' : 'नेपाली पुरुष आवाज तयार गर्दैछ...');
        }
        let nextPromise: ReturnType<typeof fetchChunkAudio> | null = fetchChunkAudio(chunks[0]);

        for (let i = 0; i < chunks.length; i++) {
          if (isCancelled()) return;
          const currentResp = await (nextPromise ?? fetchChunkAudio(chunks[i]));
          if (isCancelled()) return;

          if (!currentResp.ok || !currentResp.data?.success || !currentResp.data?.audioBase64) {
            const remainingText = chunks.slice(i).join(' ');
            const usedBrowserVoice = speakWithBrowserFallback(remainingText, lang, {
              voiceStyle,
              onStart: () => setIsSpeaking(true),
              onEnd: () => setIsSpeaking(false),
              onError: () => setIsSpeaking(false),
            });
            setVoiceStage('');
            setIsTtsPreparing(false);
            if (!usedBrowserVoice) {
              setIsSpeaking(false);
              setVoiceNotice('अफलाइन आवाज उपलब्ध नभए पनि सारांश स्क्रिनमा देखाइएको छ।');
            }
            return;
          }

          if (i === 0 && chunks.length === 1) {
            setLastAudioBase64(currentResp.data.audioBase64);
          }

          // Prefetch next chunk immediately in parallel while current chunk speaks
          nextPromise = i + 1 < chunks.length ? fetchChunkAudio(chunks[i + 1]) : null;
          setVoiceStage('');
          setIsTtsPreparing(false);

          const playOutcome = await playBase64Wav(
            currentResp.data.audioBase64,
            chunks.slice(i).join(' '),
            lang,
            seqId
          );
          if (isCancelled() || playOutcome === 'stopped' || playOutcome === 'blocked') {
            setIsSpeaking(false);
            return;
          }
          if (playOutcome === 'failed') {
            return;
          }
        }

        if (!isCancelled()) {
          setIsSpeaking(false);
        }
      } catch {
        if (isCancelled()) return;
        const usedBrowserVoice = speakWithBrowserFallback(clean, lang, {
          voiceStyle,
          onStart: () => setIsSpeaking(true),
          onEnd: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        });
        setVoiceStage('');
        if (!usedBrowserVoice) {
          setIsSpeaking(false);
          setVoiceNotice('अफलाइन आवाज प्ले गर्न सकिएन।');
        }
      } finally {
        setIsTtsPreparing(false);
      }
    },
    [playBase64Wav, voiceStyle]
  );

  const handleLocalTranscriptCommand = useCallback(
    async (transcriptText: string, noticeBanner?: string, forceRetry = false) => {
      const cleanTranscript = String(transcriptText || '').trim();
      if (!cleanTranscript) {
        setVoiceError('कुनै शब्द सुनिएन। कृपया स्पष्ट बोल्नुहोस् वा तल टाइप गर्नुहोस्।');
        setIsProcessing(false);
        setVoiceStage('');
        return;
      }

      const now = Date.now();
      if (
        !forceRetry &&
        recentCommandRef.current.text === cleanTranscript &&
        now - recentCommandRef.current.ts < 1400
      ) {
        return;
      }
      recentCommandRef.current = { text: cleanTranscript, ts: now };

      setIsProcessing(true);
      setVoiceError('');
      setVoiceNotice(noticeBanner || '');
      setLastTranscript(cleanTranscript);
      setVoiceStage('पोर्टल डेटाबेसमा खोज्दैछ...');

      const cmdStartedAt = Date.now();
      try {
        const baseCtx = getActiveContext ? getActiveContext(cleanTranscript) : {};
        const ctx = { ...baseCtx, lastMatchedDocs: lastMatchedDocsRef.current };
        const payload = await resolveLocalVoiceCommand({
          transcript: cleanTranscript,
          preferredLanguage: preferredLang,
          kb: {
            allRows,
            documents: effectiveVoiceDocuments,
            cachedDafaMap: cachedDafaMap || new Map(),
            cachedPdfSummaries,
            activeContext: ctx,
          },
        });

        const replyLang: 'ne' | 'en' = payload.params?.language === 'en' ? 'en' : 'ne';
        const replyToShow = (payload.displayText || payload.spokenReply || '').trim();
        const replyToSpeak = (payload.spokenReply || payload.displayText || '').trim();
        lastReplyPdfNameRef.current = payload.matchedPdfName || '';
        lastReplySpeechTextRef.current = replyToSpeak;
        const nextDocs = Array.isArray(payload.matchedDocs) ? payload.matchedDocs : [];
        lastMatchedDocsRef.current = nextDocs;
        setLastMatchedDocs(nextDocs);
        setLastSearchScope(payload.searchScopeLabel || '');
        setLastPayloadMeta({
          scopeTier: payload.searchScopeTier,
          actionType: payload.action,
          elapsedMs: Date.now() - cmdStartedAt,
        });

        setLastReply(replyToShow);
        setLastReplyLang(replyLang);
        setLastAudioBase64('');
        setAutoplayBlocked(false);

        const updatedMem = recordVoiceInteraction({
          transcript: cleanTranscript,
          replyText: replyToShow,
          pdfPath: payload.matchedPdfPath,
          pdfName: payload.matchedPdfName,
          page: payload.matchedPage,
        });
        setMemoryTurnCount(updatedMem.recentTurns.length);

        if (onExecuteVoiceAction) {
          onExecuteVoiceAction(payload);
        }

        // Answer is ready on screen immediately — release processing spinner without waiting for TTS playback
        setIsProcessing(false);

        if (replyToSpeak && voiceReplyEnabled) {
          void speakReplyOutLoud(replyToSpeak, replyLang, undefined, payload.matchedPdfName);
        } else {
          setVoiceStage('');
        }
      } catch {
        setVoiceError('स्थानीय डेटा प्रशोधनमा त्रुटि भयो।');
        setVoiceStage('');
      } finally {
        setIsProcessing(false);
      }
    },
    [
      allRows,
      cachedDafaMap,
      cachedPdfSummaries,
      effectiveVoiceDocuments,
      getActiveContext,
      onExecuteVoiceAction,
      preferredLang,
      speakReplyOutLoud,
      voiceReplyEnabled,
    ]
  );

  const stopVoiceRecording = useCallback(() => {
    if (speechSessionRef.current) {
      speechSessionRef.current.stop();
      speechSessionRef.current = null;
      setIsListening(false);
      return;
    }
    setIsListening(false);
  }, []);

  const focusQuickTypeFallback = useCallback((noticeText?: string) => {
    flushSync(() => {
      setHudVisible(true);
      setIsListening(false);
      setInterimTranscript('');
      setVoiceStage('');
      setIsMicPermissionError(false);
      setMicPermissionBlockedPermanent(false);
      setVoiceError('');
      setVoiceNotice(
        noticeText ||
          'माइक अनुमति बिना नै तल टाइप गरी सोध्नुहोस् — पुरुष आवाजमै उत्तर सुनाइनेछ।'
      );
    });
    const el = quickInputRef.current;
    if (el) {
      el.focus();
    } else {
      window.setTimeout(() => quickInputRef.current?.focus(), 40);
    }
  }, []);

  const startZeroKeySpeechRecognition = useCallback(() => {
    if (!isBrowserSpeechRecognitionSupported()) {
      focusQuickTypeFallback('यो ब्राउजरमा आवाज पहिचान समर्थित छैन। तल टाइप गरी सोध्नुहोस्।');
      return;
    }

    setIsListening(true);
    setVoiceStage(
      preferredLang === 'en'
        ? 'Listening continuously (2.4s pause or Send -> answers)...'
        : 'निरन्तर सुन्दैछ — प्रश्न बोल्नुहोस् (२.४ सेकेन्ड रोकिँदा वा Send थिच्दा उत्तर बज्नेछ)...'
    );

    speechSessionRef.current = startBrowserSpeechRecognition({
      preferredLang,
      silenceHoldMs: 2400,
      maxDurationMs: 60000,
      onStart: () => {
        markMicPermissionGranted();
      },
      onInterim: preview => {
        setInterimTranscript(preview);
      },
      onHoldCountdown: remSec => {
        setVoiceStage(`बोली सकियो — ${remSec} सेकेन्डमा उत्तर बज्दैछ (वा तुरुन्त Send थिच्नुहोस्)...`);
      },
      onFinal: transcript => {
        speechSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        void handleLocalTranscriptCommand(transcript);
      },
      onError: errMsg => {
        speechSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        setVoiceStage('');
        if (/Microphone Permission|माइक्रोफोन अनुमति|not-allowed|service-not-allowed|audio-capture|उपलब्ध छैन|माइक्रोफोन भेटिएन/i.test(errMsg)) {
          focusQuickTypeFallback();
          return;
        }
        setIsMicPermissionError(false);
        setVoiceError('');
        setVoiceNotice(errMsg || 'तल सिधै टाइप गरी सोध्नुहोस् — उत्तर आवाजमै सुनाइनेछ।');
        window.setTimeout(() => quickInputRef.current?.focus(), 40);
      },
    });
  }, [
    focusQuickTypeFallback,
    handleLocalTranscriptCommand,
    preferredLang,
  ]);

  const startVoiceRecording = useCallback(async (e?: React.MouseEvent | React.PointerEvent) => {
    e?.stopPropagation();

    if (isListening) {
      stopAudioPlayback();
      stopVoiceRecording();
      return;
    }

    if (isProcessing) return;

    // Force AI Brain preload when user taps mic even if previously deferred on 2G/Save-Data
    triggerAiPreloadNow(true);

    // Hardcoded: fire getUserMedia({ audio: true }) synchronously as the very first action
    // inside the mic button click handler (0ms delay), then immediately release tracks & launch Web Speech API.
    const permissionPromise = triggerInstantMicPermissionPrompt();

    stopAudioPlayback();
    unlockVoiceAudioPlayback();

    setHudVisible(true);
    setVoiceError('');
    setIsMicPermissionError(false);
    setMicPermissionBlockedPermanent(false);
    setVoiceNotice('');
    setInterimTranscript('');
    setAutoplayBlocked(false);

    let stream: MediaStream | null = null;
    try {
      stream = await permissionPromise;
      markMicPermissionGranted();
    } catch (err: any) {
      const errName = String(err?.name || '');
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        markMicPermissionDenied();
        setIsMicPermissionError(true);
        const reason = await diagnoseMicBlockReason();
        if (reason === 'iframe_blocked') {
          setMicPermissionBlockedPermanent(true);
          focusQuickTypeFallback('यो Preview फ्रेम (iframe) ले माइक्रोफोन रोकेको छ। कृपया एपलाई नयाँ ट्याबमा खोलेर माइक थिच्नुहोस् वा तल टाइप गरी सोध्नुहोस्।');
        } else if (reason === 'insecure_context') {
          setMicPermissionBlockedPermanent(true);
          focusQuickTypeFallback('माइक्रोफोन प्रयोग गर्न सुरक्षित HTTPS जडान आवश्यक छ। तल टाइप गरी सोध्नुहोस्।');
        } else {
          setMicPermissionBlockedPermanent(reason === 'browser_denied');
          focusQuickTypeFallback('माइक्रोफोन अनुमति अस्वीकृत/ब्लक छ। ब्राउजरको ठेगाना पट्टीको ताला (Lock) चिन्हबाट Microphone Allow गर्नुहोस् वा तल टाइप गरी सोध्नुहोस्।');
        }
        return;
      }
      if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        focusQuickTypeFallback('उपकरणमा माइक्रोफोन भेटिएन। तल टाइप गरी सोध्नुहोस्।');
        return;
      }
      if (errName === 'NotSupportedError') {
        focusQuickTypeFallback('यो ब्राउजरमा माइक्रोफोन अनुमति समर्थित छैन। तल टाइप गरी सोध्नुहोस्।');
        return;
      }
    } finally {
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
      }
    }

    // 100% browser-local Web Speech API (ne-NP with automatic en-US fallback) — zero Gemini API key
    if (isBrowserSpeechRecognitionSupported()) {
      startZeroKeySpeechRecognition();
    } else {
      focusQuickTypeFallback('यो ब्राउजरमा आवाज पहिचान समर्थित छैन। तल टाइप गरी सोध्नुहोस्।');
    }
  }, [
    focusQuickTypeFallback,
    isListening,
    isProcessing,
    startZeroKeySpeechRecognition,
    stopAudioPlayback,
    stopVoiceRecording,
  ]);

  useEffect(() => {
    const checkHashOrEvent = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash.toLowerCase();
      const params = new URLSearchParams(window.location.search);
      if (hash === '#voice-mic' || hash === '#mic' || params.get('voice') === '1') {
        // Never request microphone permission passively on URL hashchange; only open the HUD.
        setHudVisible(true);
      }
    };
    const onCustomTrigger = () => {
      setHudVisible(true);
    };
    window.addEventListener('hashchange', checkHashOrEvent);
    window.addEventListener('nepal-legal-trigger-mic', onCustomTrigger);
    if (
      typeof window !== 'undefined' &&
      (window.location.hash.toLowerCase() === '#voice-mic' ||
        new URLSearchParams(window.location.search).get('voice') === '1')
    ) {
      setHudVisible(true);
    }
    return () => {
      window.removeEventListener('hashchange', checkHashOrEvent);
      window.removeEventListener('nepal-legal-trigger-mic', onCustomTrigger);
    };
  }, [startVoiceRecording]);

  const handleQuickTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickTextInput.trim();
    if (!q || isProcessing) return;
    if (isListening) {
      speechSessionRef.current?.abort();
      speechSessionRef.current = null;
      cleanupRecordingResources();
      setIsListening(false);
      setVoiceStage('');
      setInterimTranscript('');
    }
    triggerAiPreloadNow(true);
    unlockVoiceAudioPlayback();
    stopAudioPlayback();
    setQuickTextInput('');
    setVoiceNotice('');
    setVoiceError('');
    await handleLocalTranscriptCommand(q);
  };

  const cycleLanguage = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = preferredLang === 'ne' ? 'en' : preferredLang === 'en' ? 'auto' : 'ne';
    setPreferredLang(next);
  };

  useEffect(() => {
    if (!isDragging) return;

    const onWindowPointerMove = (e: PointerEvent) => {
      if (!dragStartRef.current) return;
      const deltaX = e.clientX - dragStartRef.current.startX;
      const deltaY = e.clientY - dragStartRef.current.startY;
      if (Math.abs(deltaX) > 5 || Math.abs(deltaY) > 5) {
        dragStartRef.current.hasMoved = true;
      }
      setClampedPosition(dragStartRef.current.origX + deltaX, dragStartRef.current.origY + deltaY);
    };

    const finishDrag = () => {
      const info = dragStartRef.current;
      dragStartRef.current = null;
      isDraggingRef.current = false;
      setIsDragging(false);
      if (latestPosRef.current) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(latestPosRef.current));
        } catch {
          // ignore
        }
      }
      if (info && !info.hasMoved && info.source === 'launcher') {
        onOpenChat();
      }
    };

    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [isDragging, onOpenChat, setClampedPosition]);

  const beginDragFromPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    source: 'launcher' | 'hud'
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select, label, [data-no-drag="true"]')) {
      return;
    }
    const cur = latestPosRef.current ?? position;
    const currentX = cur?.x ?? window.innerWidth - 195;
    const currentY = cur?.y ?? window.innerHeight - 104;

    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: currentX,
      origY: currentY,
      hasMoved: false,
      source,
    };
    isDraggingRef.current = true;
    setIsDragging(true);
  };

  if (!position) return null;

  const langBadgeLabel =
    preferredLang === 'ne' ? 'ने' : preferredLang === 'en' ? 'EN' : 'ने/EN';

  return (
    <div
      ref={widgetRef}
      style={{
        transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
      }}
      className="fixed top-0 left-0 z-40 select-none flex flex-col items-end gap-1.5 max-w-[calc(100vw-16px)]"
      role="region"
      aria-label="कानुनी सहायक फ्लोटिंग विजेट र आवाज निर्देशन"
    >
      {/* Interactive Bilingual Voice HUD Panel (draggable anywhere via header/empty area) */}
      {(hudVisible || isListening || isProcessing || isSpeaking || voiceError) && (
        <div
          onPointerDown={e => beginDragFromPointerDown(e, 'hud')}
          className="w-[min(20rem,calc(100vw-16px))] rounded-2xl bg-slate-900/95 backdrop-blur-md text-slate-100 border border-slate-700 shadow-2xl p-3 space-y-2 text-xs"
        >
          <div
            style={{ touchAction: 'none' }}
            className={`flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5 ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            title="तानेर स्क्रिनको कुनै पनि ठाउँमा सार्नुहोस्"
          >
            <div className="flex items-center gap-1.5 font-bold text-amber-300 min-w-0">
              <Move className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <Sparkles className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              <span className="truncate">नेपाली AI आवाज सहायक</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  unlockVoiceAudioPlayback();
                  const next = !voiceReplyEnabled;
                  setVoiceReplyEnabled(next);
                  if (!next) stopAudioPlayback();
                }}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                  voiceReplyEnabled
                    ? 'bg-emerald-900/70 text-emerald-200 border-emerald-600/60 hover:bg-emerald-800/80'
                    : 'bg-slate-800 text-slate-400 border-slate-700 hover:bg-slate-700'
                }`}
                title={
                  voiceReplyEnabled
                    ? 'आवाजमा जवाफ चालु छ (क्लिक गरी बन्द गर्नुहोस्)'
                    : 'आवाजमा जवाफ बन्द छ (क्लिक गरी चालु गर्नुहोस्)'
                }
              >
                {voiceReplyEnabled ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                <span>{voiceReplyEnabled ? 'आवाज ON' : 'आवाज OFF'}</span>
              </button>
              <button
                type="button"
                onClick={cycleLanguage}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-200 border border-slate-700 cursor-pointer"
                title="आवाज भाषा छान्नुहोस् (Auto / नेपाली / English)"
              >
                <Languages className="w-3 h-3" />
                <span>{langBadgeLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  stopAudioPlayback();
                  if (isListening) stopVoiceRecording();
                  setHudVisible(false);
                  setVoiceError('');
                  setIsMicPermissionError(false);
                  setMicPermissionBlockedPermanent(false);
                  setVoiceNotice('');
                  setVoiceStage('');
                  setInterimTranscript('');
                }}
                className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                aria-label="बन्द गर्नुहोस्"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 100% Local Browser AI + Speech Status Strip */}
          <div className="flex items-center justify-between gap-2 text-[10px] px-1">
            <span
              className={`inline-flex items-center gap-1 font-semibold truncate ${
                semanticBrainStatus === 'ready'
                  ? 'text-emerald-300'
                  : semanticBrainStatus === 'preloading' || semanticBrainStatus === 'indexing'
                  ? 'text-amber-300'
                  : 'text-sky-300'
              }`}
            >
              {semanticBrainStatus === 'preloading' || semanticBrainStatus === 'indexing' ? (
                <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3 h-3 shrink-0" />
              )}
              <span className="truncate">
                {semanticBrainStatus === 'preloading'
                  ? 'AI Brain डाउनलोड हुँदैछ...'
                  : semanticBrainStatus === 'indexing'
                  ? 'डेटा इन्डेक्स हुँदैछ...'
                  : semanticBrainStatus === 'ready'
                  ? 'AI Brain तयार छ (50ms)'
                  : 'स्मार्ट BM25 स्थानीय खोज सक्रिय'}
              </span>
            </span>
          </div>

          {/* Voice Lock & Speed Controls Strip (ढिलो / छिटो + 🔒 लक) + User Memory Badge */}
          <div className="flex items-center justify-between gap-2 px-1 py-1 rounded-lg bg-slate-800/70 border border-slate-700/80">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10px] text-slate-300 font-semibold truncate">
                आवाज गति र लक:
              </span>
              {memoryTurnCount > 0 && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    clearStoredVoiceMemory();
                    setMemoryTurnCount(0);
                    setVoiceNotice('सुरक्षित आवाज स्मृति सफा गरियो।');
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-950/80 hover:bg-rose-900/70 text-indigo-200 hover:text-rose-200 border border-indigo-700/60 text-[9.5px] font-semibold cursor-pointer shrink-0 transition-colors"
                  title="तपाईंको अघिल्लो कुराकानी स्मृति सुरक्षित छ — सफा गर्न क्लिक गर्नुहोस्"
                >
                  <span>स्मृति ({memoryTurnCount}) ×</span>
                </button>
              )}
            </div>
            <VoiceSpeedLockControls variant="dark" compact />
          </div>

          {isListening && (
            <div className="space-y-2 bg-rose-950/75 border border-rose-500/50 rounded-lg px-2.5 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-semibold text-rose-200 leading-snug text-[11px]">
                      {voiceStage}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    speechSessionRef.current?.abort();
                    speechSessionRef.current = null;
                    setIsListening(false);
                    setInterimTranscript('');
                    setVoiceStage('');
                  }}
                  className="p-1 rounded text-rose-300 hover:text-white hover:bg-rose-900/70 shrink-0 cursor-pointer"
                  title="रद्द गर्नुहोस्"
                  aria-label="रद्द गर्नुहोस्"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div
                data-no-drag="true"
                style={{ touchAction: 'pan-y' }}
                className="text-[11.5px] text-amber-200 bg-slate-900/80 border border-slate-700/80 rounded-md px-2.5 py-1.5 max-h-28 overflow-y-auto select-text leading-relaxed break-words"
              >
                {interimTranscript
                  ? `“${interimTranscript}”`
                  : 'बोल्न सुरु गर्नुहोस् — लामो वा धेरै भाग भएको प्रश्न पनि बीचमै काटिँदैन...'}
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => stopVoiceRecording()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] shadow cursor-pointer"
                >
                  <Send className="w-3 h-3" />
                  <span>पूरा भयो / उत्तर सुन्नुहोस् (Send)</span>
                </button>
              </div>
            </div>
          )}

          {isProcessing && (
            <div className="flex items-center gap-2 bg-indigo-950/70 border border-indigo-500/40 rounded-lg px-2.5 py-2 text-indigo-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-indigo-300" />
              <span>{voiceStage || 'प्रशोधन हुँदैछ...'}</span>
            </div>
          )}

          {isSpeaking && (
            <div className="flex items-center justify-between gap-2 bg-emerald-950/70 border border-emerald-500/40 rounded-lg px-2.5 py-1.5 text-emerald-200">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Volume2 className="w-3.5 h-3.5 animate-pulse text-emerald-300 shrink-0" />
                <span>आवाजमा जवाफ दिँदैछ...</span>
              </span>
              <button
                type="button"
                onClick={stopAudioPlayback}
                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold text-[10px] cursor-pointer"
              >
                रोक्नुहोस्
              </button>
            </div>
          )}

          {voiceError && (
            <div
              data-no-drag="true"
              style={{ touchAction: 'pan-y' }}
              className="bg-rose-950/70 border border-rose-700/60 rounded-lg px-2.5 py-1.5 text-rose-200 break-words [overflow-wrap:anywhere] max-h-40 overflow-y-auto text-[11px]"
            >
              {cleanRawErrorText(voiceError)}
            </div>
          )}

          {voiceNotice && (
            <div className="bg-amber-950/70 border border-amber-600/50 rounded-lg px-2.5 py-1.5 text-amber-200 text-[11px] break-words">
              {voiceNotice}
            </div>
          )}

          {lastTranscript && (
            <div className="bg-slate-800/80 rounded-lg px-2.5 py-1.5 border border-slate-700/80">
              <div className="text-[10px] text-slate-400 font-semibold">तपाईंले भन्नुभएको:</div>
              <div className="text-slate-100 mt-0.5 leading-snug">{lastTranscript}</div>
            </div>
          )}

          {lastReply && (
            <div className="bg-indigo-950/50 rounded-lg px-2.5 py-2 border border-indigo-500/30 space-y-2">
              {lastSearchScope && (
                <div className="flex items-center justify-between gap-1.5 border-b border-indigo-500/20 pb-1">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/90 border border-indigo-400/30 text-[10px] font-semibold text-sky-200 max-w-full truncate">
                    <span>खोज क्षेत्र: {lastSearchScope}</span>
                  </span>
                </div>
              )}
              <div
                data-no-drag="true"
                style={{ touchAction: 'pan-y' }}
                className="text-slate-100 text-[11.5px] leading-relaxed max-h-56 overflow-y-auto select-text break-words"
              >
                {renderFormattedVoiceReply(lastReply)}
              </div>
              {lastMatchedDocs.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1" data-no-drag="true">
                  {lastMatchedDocs.map((docItem, idx) => (
                    <button
                      key={`${docItem.pdfPath}-${idx}`}
                      type="button"
                      onClick={() => {
                        onExecuteVoiceAction?.({
                          action: 'open_pdf',
                          params: {
                            pdfPath: docItem.pdfPath,
                            page: docItem.page || '1',
                            sectionQuery:
                              docItem.sectionSummaryLabel?.split(',')[0]?.trim() ||
                              lastTranscript ||
                              '',
                            language: lastReplyLang,
                          },
                          matchedPdfPath: docItem.pdfPath,
                          matchedPdfName: docItem.pdfName,
                          matchedPage: docItem.page || '1',
                        });
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-900/70 hover:bg-indigo-700/80 border border-indigo-400/40 text-[10px] text-indigo-100 font-semibold cursor-pointer text-left transition-colors"
                      title={`${docItem.cleanTitle} खोल्नुहोस् (पृ. ${docItem.page || '1'})`}
                    >
                      <span className="truncate max-w-[190px]">
                        {idx + 1}. {docItem.cleanTitle}
                        {docItem.sectionSummaryLabel ? ` (${docItem.sectionSummaryLabel})` : ''}
                      </span>
                      <ExternalLink className="w-2.5 h-2.5 shrink-0 text-amber-300" />
                    </button>
                  ))}
                </div>
              )}
              {lastTranscript && (
                <SearchFeedbackControls
                  variant="dark"
                  compact
                  source="voice"
                  query={lastTranscript}
                  scopeBadge={lastSearchScope || 'सबै PDF'}
                  scopeTier={lastPayloadMeta.scopeTier}
                  actionType={lastPayloadMeta.actionType}
                  elapsedMs={lastPayloadMeta.elapsedMs}
                  spokenReply={lastReply}
                  items={lastMatchedDocs.map(docItem => ({
                    pdfPath: docItem.pdfPath,
                    pdfName: docItem.pdfName,
                    cleanPdfTitle: docItem.cleanTitle,
                    sectionCitation: docItem.sectionSummaryLabel,
                    conciseSummary: docItem.fullSpokenText || lastReply,
                    hasDafaRec: Boolean(docItem.fullSpokenText),
                  }))}
                  documents={effectiveVoiceDocuments}
                  onRetryQuery={() => void handleLocalTranscriptCommand(lastTranscript, undefined, true)}
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-indigo-500/20">
                <div className="flex items-center gap-1.5">
                  {isSpeaking ? (
                    <button
                      type="button"
                      onClick={stopAudioPlayback}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>आवाज रोक्नुहोस्</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isTtsPreparing}
                      onClick={() => {
                        if (isTtsPreparing) return;
                        unlockVoiceAudioPlayback();
                        void speakReplyOutLoud(
                          lastReplySpeechTextRef.current || lastReply,
                          lastReplyLang,
                          lastAudioBase64 || undefined,
                          lastReplyPdfNameRef.current || undefined
                        );
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60 ${
                        autoplayBlocked
                          ? 'bg-emerald-600 hover:bg-emerald-500 animate-pulse'
                          : 'bg-indigo-600 hover:bg-indigo-500'
                      }`}
                    >
                      {isTtsPreparing ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Volume2 className="w-3 h-3" />
                      )}
                      <span>
                        {isTtsPreparing
                          ? 'तयार हुँदैछ...'
                          : autoplayBlocked
                          ? 'सुन्न ट्याप गर्नुहोस्'
                          : lastAudioBase64
                          ? 'फेरि सुन्नुहोस्'
                          : 'आवाजमा सुन्नुहोस्'}
                      </span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenChat({
                      userPrompt: lastTranscript,
                      assistantReply: lastReply,
                    })
                  }
                  className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 underline cursor-pointer"
                >
                  च्याटमा खोल्नुहोस् →
                </button>
              </div>
            </div>
          )}

          {!isListening && !isProcessing && !lastTranscript && !voiceError && (
            <div className="text-[11px] text-slate-300 leading-relaxed">
              उदाहरण: “ऐन २०१९ दफा ३”, “नियमावलीमा कित्ताकाट”, “ऐन र नियममा नागरिकता”, वा “सुकुम्बासीले कहाँ निवेदन दिने र शुल्क कति लाग्छ?”
            </div>
          )}

          {/* Quick type-and-hear input inside HUD (also instant fallback on mic tap without permission) */}
          <form onSubmit={e => void handleQuickTextSubmit(e)} className="flex items-center gap-1.5 pt-1">
            <input
              ref={quickInputRef}
              type="text"
              value={quickTextInput}
              onChange={e => {
                const val = e.target.value;
                setQuickTextInput(val);
                if (isListening && val) {
                  speechSessionRef.current?.abort();
                  speechSessionRef.current = null;
                  cleanupRecordingResources();
                  setIsListening(false);
                  setVoiceStage('');
                  setInterimTranscript('');
                }
              }}
              placeholder="यहाँ टाइप गरी सोध्नुहोस् (माइक अनुमति बिना पनि चल्छ)..."
              disabled={isProcessing}
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100 placeholder:text-slate-400 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={!quickTextInput.trim() || isProcessing}
              className="p-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 text-white cursor-pointer shrink-0"
              title="पठाउनुहोस् र आवाजमा सुन्नुहोस्"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      )}

      {/* Microphone Control Stack directly above the floating "कानुनी सहायक" button */}
      <div
        onPointerDown={e => beginDragFromPointerDown(e, 'hud')}
        style={{ touchAction: 'none' }}
        className="flex items-center gap-1.5"
      >
        {isSpeaking && (
          <>
            <VoiceSpeedLockControls variant="light" compact showLock={false} />
            <button
              type="button"
              onClick={stopAudioPlayback}
              className="p-2 rounded-full bg-rose-600 hover:bg-rose-500 text-white shadow-lg border border-rose-400 cursor-pointer flex items-center justify-center"
              title="आवाज रोक्नुहोस्"
              aria-label="आवाज रोक्नुहोस्"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={cycleLanguage}
          className="px-2 py-1 rounded-full bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 shadow text-[10px] font-bold cursor-pointer"
          title="माइक भाषा मोड: Auto / नेपाली / English"
        >
          {langBadgeLabel}
        </button>

        <a
          href="#voice-mic"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            if (!isProcessing) void startVoiceRecording(e);
          }}
          className={`p-2.5 rounded-full shadow-lg border transition-all cursor-pointer flex items-center justify-center ${
            isListening
              ? 'bg-rose-600 text-white border-rose-400 animate-pulse scale-110'
              : isProcessing
              ? 'bg-amber-500 text-white border-amber-300 pointer-events-none'
              : 'bg-white hover:bg-indigo-50 text-indigo-700 border-indigo-300'
          }`}
          title="Sign-in बिना नै सिधै बोलेर आवाज निर्देशन दिनुहोस्"
          aria-label="आवाज निर्देशन (Microphone)"
        >
          {isProcessing ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : isListening ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
        </a>
      </div>

      {/* Main Draggable Floating Button ("कानुनी सहायक") with direct linkable Mic */}
      <div
        data-launcher-pill="true"
        onPointerDown={e => beginDragFromPointerDown(e, 'launcher')}
        style={{ touchAction: 'none' }}
        className={`group flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-2xl shadow-2xl border transition-all duration-150 ${
          isDragging ? 'cursor-grabbing scale-[1.03]' : 'cursor-grab hover:scale-[1.02]'
        } ${
          isOpen
            ? 'bg-slate-900/90 text-indigo-300 border-indigo-500/50 shadow-indigo-950/50'
            : 'bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-400/40 shadow-indigo-900/40'
        } backdrop-blur-md`}
      >
        <Move className="w-3 h-3 opacity-60 group-hover:opacity-100 transition-opacity shrink-0" />
        <div className="relative shrink-0 flex items-center justify-center">
          <MessageSquareText className="w-4 h-4 text-white" />
          <Sparkles className="w-2.5 h-2.5 text-amber-300 absolute -top-1 -right-1 animate-pulse" />
        </div>
        <span className="font-bold text-xs sm:text-sm tracking-tight whitespace-nowrap">
          कानुनी सहायक
        </span>
        <a
          href="#voice-mic"
          data-no-drag="true"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            if (!isProcessing) void startVoiceRecording(e);
          }}
          className={`ml-0.5 p-1.5 rounded-xl border transition-all cursor-pointer flex items-center justify-center shrink-0 ${
            isListening
              ? 'bg-rose-500 text-white border-rose-300 animate-pulse'
              : isProcessing
              ? 'bg-amber-500 text-white border-amber-300 pointer-events-none'
              : 'bg-white/15 hover:bg-white/25 text-white border-white/25'
          }`}
          title="कानुनी सहायक माइक — ट्याप गरी सिधै आवाज निर्देशन दिनुहोस्"
          aria-label="कानुनी सहायक माइक"
        >
          {isProcessing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : isListening ? (
            <MicOff className="w-3.5 h-3.5" />
          ) : (
            <Mic className="w-3.5 h-3.5" />
          )}
        </a>
      </div>
    </div>
  );
};
