import React, { useState, useEffect, useRef, useCallback } from 'react';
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
  KeyRound,
  ExternalLink,
  Trash2,
} from 'lucide-react';
import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { safeFetchJson } from '../utils/safeFetchJson';
import { getFirebaseAuthHeaders, useUserGeminiKeySession } from '../utils/userGeminiKeySession';
import {
  diagnoseMicBlockReason,
  hasGrantedMicPermission,
  isMicBlockedOrDeniedSync,
  markMicPermissionDenied,
  markMicPermissionGranted,
  subscribeMicPermissionState,
  triggerInstantMicPermissionPrompt,
} from '../utils/micPermission';
import {
  LOCKED_GEMINI_VOICE_NAME,
  useVoiceLanguagePreference,
  useVoiceReplyPreference,
} from '../utils/voicePreferences';
import {
  getCachedClientTtsAudio,
  pickSupportedRecorderMime,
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
  buildVoiceMemoryPromptContext,
  clearStoredVoiceMemory,
  getStoredVoiceMemory,
  recordVoiceInteraction,
} from '../utils/voiceMemory';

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
  matchedDocs?: MatchedVoiceDocRef[];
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

export const FloatingAiAssistantWidget: React.FC<FloatingAiAssistantWidgetProps> = ({
  onOpenChat,
  isOpen = false,
  isAdminOrOwner = false,
  allRows = [],
  documents = [],
  cachedDafaMap,
  cachedPdfSummaries = [],
  onExecuteVoiceAction,
  getActiveContext,
}) => {
  const {
    hasPersonalKey,
    userApiKey,
    keyHint,
    keyStatus,
    verifiedMeta,
    savePersonalApiKey,
    clearPersonalApiKey,
  } = useUserGeminiKeySession();
  // Zero owner-key policy: regular users run free browser voice/local search unless they enter their own key
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  const [showHudKeyPanel, setShowHudKeyPanel] = useState(false);
  const [hudKeyInput, setHudKeyInput] = useState('');
  const [hudKeyFeedback, setHudKeyFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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
  const [audioLevel, setAudioLevel] = useState(0);
  const [voiceStage, setVoiceStage] = useState<string>('');
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [quickTextInput, setQuickTextInput] = useState<string>('');
  const [lastTranscript, setLastTranscript] = useState<string>('');
  const [lastReply, setLastReply] = useState<string>('');
  const [lastMatchedDocs, setLastMatchedDocs] = useState<MatchedVoiceDocRef[]>([]);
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

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const vadTimerRef = useRef<number | null>(null);
  const maxRecordTimerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const stopRequestedRef = useRef<boolean>(false);
  const speechSessionRef = useRef<BrowserSpeechSession | null>(null);
  const ttsSequenceRef = useRef<number>(0);
  const lastReplyPdfNameRef = useRef<string>('');
  const lastReplySpeechTextRef = useRef<string>('');
  const lastMatchedDocsRef = useRef<MatchedVoiceDocRef[]>([]);
  const recentCommandRef = useRef<{ text: string; ts: number }>({ text: '', ts: 0 });
  type SpeculativePrewarmEntry = {
    transcript: string;
    payloadPromise: Promise<VoiceActionPayload>;
    chunk0Key?: string;
    chunk0Promise?: Promise<string | undefined>;
  };
  const speculativePrewarmRef = useRef<SpeculativePrewarmEntry | null>(null);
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
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (maxRecordTimerRef.current !== null) {
      window.clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(t => t.stop());
      mediaStreamRef.current = null;
    }
    setAudioLevel(0);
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

      // Unconditionally use free authentic Nepali Male Pahadi BBC documentary voice for Nepali speech or zero-key mode
      const useFreeMaleNeuralTts = lang === 'ne' || !userApiKey;
      const selectedVoiceName = useFreeMaleNeuralTts ? 'FREE_SAGAR' : LOCKED_GEMINI_VOICE_NAME;
      setIsTtsPreparing(true);

      // Short first chunk (~260 chars) starts playing in ~0.8-1.4s while subsequent chunks prefetch in parallel
      const chunks = splitSpeechChunksProgressive(clean, 260, 950, 10);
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
        if (useFreeMaleNeuralTts) {
          const resp = await safeFetchJson('/api/free-tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: chunkText,
              language: lang,
            }),
          });
          if (resp.ok && resp.data?.success && resp.data?.audioBase64) {
            setCachedClientTtsAudio(cKey, String(resp.data.audioBase64));
          }
          return resp;
        }
        const authHeaders = await getFirebaseAuthHeaders();
        const resp = await safeFetchJson('/api/gemini/tts', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            text: chunkText,
            language: lang,
            voiceName: selectedVoiceName,
            voiceStyle,
            ttsModel: 'gemini-3.8-flash-lite-tts',
            preferredVertexai: verifiedMeta.vertexai,
            ...(userApiKey ? { userApiKey } : {}),
          }),
        });
        if (resp.ok && resp.data?.success && resp.data?.audioBase64) {
          setCachedClientTtsAudio(cKey, String(resp.data.audioBase64));
        }
        return resp;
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
            const errMsg = currentResp.data?.error || 'Gemini आवाज तयार हुन सकेन।';
            const remainingText = chunks.slice(i).join(' ');
            const usedBrowserVoice = speakWithBrowserFallback(remainingText, lang, {
              voiceStyle,
              onStart: () => setIsSpeaking(true),
              onEnd: () => setIsSpeaking(false),
              onError: () => setIsSpeaking(false),
            });
            setVoiceStage('');
            setVoiceNotice(usedBrowserVoice ? `डिभाइस आवाजबाट सुनाइँदैछ (${errMsg})` : errMsg);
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
        setIsSpeaking(false);
        if (usedBrowserVoice) {
          setVoiceNotice('डिभाइस आवाजबाट सुनाइँदैछ।');
        } else {
          setVoiceNotice('आवाज प्ले गर्न नेटवर्क त्रुटि भयो।');
        }
      } finally {
        setIsTtsPreparing(false);
      }
    },
    [canUseGeminiAi, playBase64Wav, userApiKey, verifiedMeta.vertexai, voiceStyle]
  );

  const handleLocalTranscriptCommand = useCallback(
    async (transcriptText: string, noticeBanner?: string) => {
      const cleanTranscript = String(transcriptText || '').trim();
      if (!cleanTranscript) {
        setVoiceError('कुनै शब्द सुनिएन। कृपया स्पष्ट बोल्नुहोस् वा तल टाइप गर्नुहोस्।');
        setIsProcessing(false);
        setVoiceStage('');
        return;
      }

      const now = Date.now();
      if (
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

      try {
        const spec = speculativePrewarmRef.current;
        let payload: VoiceActionPayload;
        if (spec && spec.transcript === cleanTranscript) {
          payload = await spec.payloadPromise;
          if (spec.chunk0Promise) {
            await spec.chunk0Promise.catch(() => undefined);
          }
          speculativePrewarmRef.current = null;
        } else {
          speculativePrewarmRef.current = null;
          const baseCtx = getActiveContext ? getActiveContext(cleanTranscript) : {};
          const ctx = { ...baseCtx, lastMatchedDocs: lastMatchedDocsRef.current };
          payload = await resolveLocalVoiceCommand({
            transcript: cleanTranscript,
            preferredLanguage: preferredLang,
            kb: {
              allRows,
              documents,
              cachedDafaMap: cachedDafaMap || new Map(),
              cachedPdfSummaries,
              activeContext: ctx,
            },
          });
        }

        const replyLang: 'ne' | 'en' = payload.params?.language === 'en' ? 'en' : 'ne';
        const replyToShow = (payload.displayText || payload.spokenReply || '').trim();
        const replyToSpeak = (payload.spokenReply || payload.displayText || '').trim();
        lastReplyPdfNameRef.current = payload.matchedPdfName || '';
        lastReplySpeechTextRef.current = replyToSpeak;
        const nextDocs = Array.isArray(payload.matchedDocs) ? payload.matchedDocs : [];
        lastMatchedDocsRef.current = nextDocs;
        setLastMatchedDocs(nextDocs);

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

        if (replyToSpeak && voiceReplyEnabled) {
          await speakReplyOutLoud(replyToSpeak, replyLang, undefined, payload.matchedPdfName);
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
      documents,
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

    if (stopRequestedRef.current) return;
    stopRequestedRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore stop error
      }
    }
    setIsListening(false);
    cleanupRecordingResources();
  }, [cleanupRecordingResources]);

  const processRecordedAudioBlob = useCallback(
    async (blob: Blob, recordedMime: string) => {
      if (blob.size < 600) {
        setVoiceError('आवाज धेरै छोटो भयो। माइक थिचेर स्पष्ट बोल्नुहोस्।');
        setVoiceStage('');
        setIsProcessing(false);
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => {
        setVoiceError('अडियो पढ्न सकिएन।');
        setIsProcessing(false);
      };
      reader.onloadend = async () => {
        const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
        const base64 = rawDataUrl.includes(',')
          ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1).trim()
          : rawDataUrl.trim();
        const cleanMime = String(recordedMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
        if (!base64) {
          setVoiceError('अडियो खाली देखियो।');
          setIsProcessing(false);
          return;
        }

        try {
          setVoiceStage('Gemini ले तपाईंको आवाज बुझ्दैछ...');
          setVoiceError('');

          const authHeaders = await getFirebaseAuthHeaders();
          const trResp = await safeFetchJson('/api/gemini/transcribe', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: cleanMime,
              preferredLanguage: preferredLang,
              preferredModel: verifiedMeta.model,
              preferredVertexai: verifiedMeta.vertexai,
              ...(userApiKey ? { userApiKey } : {}),
            }),
          });

          if (!trResp.ok || !trResp.data?.success || !trResp.data?.text) {
            const rawErr = String(trResp.data?.error || '');
            const is503OrBusy =
              trResp.status === 503 || /503|UNAVAILABLE|high demand|overloaded|चाप/i.test(rawErr);
            const isKeyReq =
              trResp.status === 401 ||
              trResp.status === 403 ||
              trResp.data?.upstreamStatus === 403 ||
              /व्यक्तिगत Gemini API Key|Owner को सर्भर Gemini Key/i.test(rawErr);
            if (isKeyReq && !isAdminOrOwner) {
              setShowHudKeyPanel(true);
            }
            const cleanErrMsg = is503OrBusy
              ? 'Gemini AI सर्भरमा हाल अत्यधिक चाप छ। कृपया "निःशुल्क आवाज निर्देशन" वा तल टाइप गरी सोध्नुहोस्।'
              : rawErr && !rawErr.trim().startsWith('{')
              ? rawErr
              : 'आवाज बुझ्न सकिएन। कृपया पुनः स्पष्ट बोल्नुहोस् वा तल टाइप गर्नुहोस्।';
            setVoiceError(cleanErrMsg);
            setVoiceStage('');
            setIsProcessing(false);
            return;
          }

          const transcript = String(trResp.data.text).trim();
          const detectedLang: 'ne' | 'en' = trResp.data.language === 'en' ? 'en' : 'ne';
          setLastTranscript(transcript);

          // Fast-path: resolve direct portal matches (धारा/दफा/अध्यादेश/फोल्डर/PDF) locally in < 5ms
          // to avoid an extra 3s voice-command server round-trip before starting fast TTS
          const baseCtx = getActiveContext ? getActiveContext(transcript) : {};
          const memCtx = buildVoiceMemoryPromptContext();
          const ctx = {
            ...baseCtx,
            lastMatchedDocs: lastMatchedDocsRef.current,
            ...(memCtx ? { voiceMemory: memCtx } : {}),
          };
          const localCandidate = await resolveLocalVoiceCommand({
            transcript,
            preferredLanguage: preferredLang,
            kb: {
              allRows,
              documents,
              cachedDafaMap: cachedDafaMap || new Map(),
              cachedPdfSummaries,
              activeContext: ctx,
            },
          });
          const hasDirectPortalMatch =
            Boolean(localCandidate.matchedPdfPath) ||
            (Array.isArray(localCandidate.matchedDocs) && localCandidate.matchedDocs.length > 0) ||
            localCandidate.action === 'close_viewer' ||
            localCandidate.action === 'open_folder' ||
            localCandidate.action === 'open_pdf' ||
            localCandidate.action === 'read_pdf' ||
            localCandidate.action === 'open_summary' ||
            localCandidate.action === 'explain_current';

          if (hasDirectPortalMatch) {
            const replyLang: 'ne' | 'en' = localCandidate.params?.language === 'en' ? 'en' : 'ne';
            const replyToShow = (localCandidate.displayText || localCandidate.spokenReply || '').trim();
            const replyToSpeak = (localCandidate.spokenReply || localCandidate.displayText || '').trim();
            lastReplyPdfNameRef.current = localCandidate.matchedPdfName || '';
            lastReplySpeechTextRef.current = replyToSpeak;
            const nextDocs = Array.isArray(localCandidate.matchedDocs)
              ? localCandidate.matchedDocs
              : [];
            lastMatchedDocsRef.current = nextDocs;
            setLastMatchedDocs(nextDocs);

            setLastReply(replyToShow);
            setLastReplyLang(replyLang);
            setLastAudioBase64('');
            setAutoplayBlocked(false);
            setVoiceNotice('');

            const updatedMem = recordVoiceInteraction({
              transcript,
              replyText: replyToShow,
              pdfPath: localCandidate.matchedPdfPath,
              pdfName: localCandidate.matchedPdfName,
              page: localCandidate.matchedPage,
            });
            setMemoryTurnCount(updatedMem.recentTurns.length);

            if (onExecuteVoiceAction) {
              onExecuteVoiceAction(localCandidate);
            }

            if (replyToSpeak && voiceReplyEnabled) {
              await speakReplyOutLoud(replyToSpeak, replyLang, undefined, localCandidate.matchedPdfName);
            } else {
              setVoiceStage('');
            }
            return;
          }

          setVoiceStage(
            detectedLang === 'en'
              ? 'Preparing quick answer...'
              : 'द्रुत उत्तर तयार गर्दैछ...'
          );

          const cmdResp = await safeFetchJson('/api/gemini/voice-command', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              transcript,
              preferredLanguage: preferredLang,
              preferredModel: verifiedMeta.model,
              preferredVertexai: verifiedMeta.vertexai,
              activeContext: ctx,
              ...(userApiKey ? { userApiKey } : {}),
            }),
          });

          if (!cmdResp.ok || !cmdResp.data?.success) {
            // Automatic local fallback if Gemini command hits quota/error
            await handleLocalTranscriptCommand(
              transcript,
              'Gemini अनुपलब्ध भएकोले स्थानीय पोर्टल आवाज मोडबाट जवाफ दिइयो।'
            );
            return;
          }

          const payload = cmdResp.data as VoiceActionPayload;
          const replyLang: 'ne' | 'en' =
            payload.params?.language === 'en' ? 'en' : 'ne';
          const replyToShow = (payload.displayText || payload.spokenReply || '').trim();
          const replyToSpeak = (payload.spokenReply || payload.displayText || '').trim();
          lastReplyPdfNameRef.current = payload.matchedPdfName || '';
          lastReplySpeechTextRef.current = replyToSpeak;
          const fallbackDocs = Array.isArray(localCandidate.matchedDocs)
            ? localCandidate.matchedDocs
            : [];
          lastMatchedDocsRef.current = fallbackDocs;
          setLastMatchedDocs(fallbackDocs);

          setLastReply(replyToShow);
          setLastReplyLang(replyLang);
          setLastAudioBase64('');
          setAutoplayBlocked(false);
          setVoiceNotice('');

          const updatedMem = recordVoiceInteraction({
            transcript,
            replyText: replyToShow,
            pdfPath: payload.matchedPdfPath,
            pdfName: payload.matchedPdfName,
            page: payload.matchedPage,
          });
          setMemoryTurnCount(updatedMem.recentTurns.length);

          if (onExecuteVoiceAction) {
            onExecuteVoiceAction(payload);
          }

          if (replyToSpeak && voiceReplyEnabled) {
            await speakReplyOutLoud(replyToSpeak, replyLang, undefined, payload.matchedPdfName);
          } else {
            setVoiceStage('');
          }
        } catch {
          setVoiceError('आवाज प्रशोधनमा नेटवर्क वा सर्भर त्रुटि भयो।');
          setVoiceStage('');
        } finally {
          setIsProcessing(false);
        }
      };
      reader.readAsDataURL(blob);
    },
    [
      getActiveContext,
      handleLocalTranscriptCommand,
      onExecuteVoiceAction,
      preferredLang,
      speakReplyOutLoud,
      userApiKey,
      verifiedMeta.model,
      verifiedMeta.vertexai,
      voiceReplyEnabled,
    ]
  );

  const beginGeminiRecordingWithStream = useCallback(
    (stream: MediaStream) => {
      mediaStreamRef.current = stream;

      const supportedMime = pickSupportedRecorderMime();
      const recorder = supportedMime
        ? new MediaRecorder(stream, { mimeType: supportedMime })
        : new MediaRecorder(stream);
      const effectiveMime = recorder.mimeType || supportedMime || 'audio/webm';

      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = ev => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        setIsListening(false);
        cleanupRecordingResources();
        setIsProcessing(true);
        const blob = new Blob(audioChunksRef.current, { type: effectiveMime });
        void processRecordedAudioBlob(blob, effectiveMime);
      };

      // Adaptive Noise-Floor VAD (auto-calibrates on mobile/desktop mics and stops cleanly after 1.1s pause)
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const actx = new AudioCtx();
          audioCtxRef.current = actx;
          if (actx.state === 'suspended') {
            void actx.resume().catch(() => {});
          }
          const source = actx.createMediaStreamSource(stream);
          const analyser = actx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.frequencyBinCount);

          let calibrationSamples: number[] = [];
          let noiseFloor = 0.01;
          let speechStartedAt = 0;
          let speechConfirmed = false;
          let lastLoudAt = 0;
          const startedAt = Date.now();

          vadTimerRef.current = window.setInterval(() => {
            analyser.getByteTimeDomainData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              const v = (dataArray[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / dataArray.length);
            setAudioLevel(Math.min(1, rms * 5));

            const now = Date.now();
            const elapsed = now - startedAt;

            if (elapsed <= 350) {
              calibrationSamples.push(rms);
              const avg = calibrationSamples.reduce((a, b) => a + b, 0) / calibrationSamples.length;
              noiseFloor = Math.min(0.06, Math.max(0.008, avg));
              return;
            }

            const dynamicThreshold = Math.max(0.022, noiseFloor * 2.25);

            if (rms > dynamicThreshold) {
              if (!speechStartedAt) speechStartedAt = now;
              lastLoudAt = now;
              if (now - speechStartedAt >= 160) {
                speechConfirmed = true;
              }
            } else {
              if (!speechConfirmed && speechStartedAt && now - speechStartedAt > 300) {
                speechStartedAt = 0;
              }
            }

            if (
              speechConfirmed &&
              lastLoudAt > 0 &&
              mediaRecorderRef.current?.state === 'recording'
            ) {
              const silenceElapsed = now - lastLoudAt;
              if (silenceElapsed >= 3000) {
                stopVoiceRecording();
                return;
              }
              if (silenceElapsed >= 450) {
                const remSec = Math.max(1, Math.ceil((3000 - silenceElapsed) / 1000));
                setVoiceStage(`बोली सकियो — ${remSec} सेकेन्डमा बज्दैछ...`);
              }
            }

            if (
              ((speechConfirmed && now - speechStartedAt >= 12000) ||
                (!speechConfirmed && elapsed >= 8500)) &&
              mediaRecorderRef.current?.state === 'recording'
            ) {
              stopVoiceRecording();
            }
          }, 80);
        }
      } catch {
        // Non-fatal if AudioContext metering is blocked
      }

      maxRecordTimerRef.current = window.setTimeout(() => {
        if (mediaRecorderRef.current?.state === 'recording') {
          stopVoiceRecording();
        }
      }, 16000);

      recorder.start(200);
      setIsListening(true);
      setVoiceStage(
        preferredLang === 'en'
          ? 'Listening (3s pause after speech -> plays)...'
          : preferredLang === 'ne'
          ? 'सुन्दैछ — बोलिसकेपछि ३ सेकेन्डमा स्वतः बज्नेछ...'
          : 'सुन्दैछ — बोलिसकेपछि ३ सेकेन्डमा स्वतः बज्नेछ...'
      );
    },
    [cleanupRecordingResources, preferredLang, processRecordedAudioBlob, stopVoiceRecording]
  );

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

    speculativePrewarmRef.current = null;
    setIsListening(true);
    setVoiceStage(
      preferredLang === 'en'
        ? 'Listening (holds 3s after speech -> plays)...'
        : 'मोबाइलमा सुन्दैछ — बोलिसकेपछि ३ सेकेन्डमा तुरुन्त बज्नेछ...'
    );

    const startSpeculativeWarmup = (previewText: string) => {
      const clean = previewText.trim();
      if (!clean || !voiceReplyEnabled) return;
      if (speculativePrewarmRef.current?.transcript === clean) return;

      const baseCtx = getActiveContext ? getActiveContext(clean) : {};
      const ctx = { ...baseCtx, lastMatchedDocs: lastMatchedDocsRef.current };
      const payloadPromise = resolveLocalVoiceCommand({
        transcript: clean,
        preferredLanguage: preferredLang,
        kb: {
          allRows,
          documents,
          cachedDafaMap: cachedDafaMap || new Map(),
          cachedPdfSummaries,
          activeContext: ctx,
        },
      });

      const entry: SpeculativePrewarmEntry = {
        transcript: clean,
        payloadPromise,
      };
      speculativePrewarmRef.current = entry;

      const useFreeWarmup = true; // Always warm up free male neural TTS ne-NP-SagarNeural (0 cost)

      entry.chunk0Promise = payloadPromise
        .then(async payload => {
          if (speculativePrewarmRef.current?.transcript !== clean) return undefined;
          const replyLang: 'ne' | 'en' = payload.params?.language === 'en' ? 'en' : 'ne';
          const replyToSpeak = (payload.spokenReply || payload.displayText || '').trim();
          const cleaned = cleanSpokenNepali(replyToSpeak, {
            isConstitution: isConstitutionDocument({
              pdfName: payload.matchedPdfName,
              textSample: replyToSpeak,
            }),
          });
          if (!cleaned) return undefined;
          const chunks = splitSpeechChunksProgressive(cleaned, 260, 950, 10);
          if (!chunks[0]) return undefined;
          const cKey = `${useFreeWarmup ? 'FREE_SAGAR' : LOCKED_GEMINI_VOICE_NAME}::${replyLang}::${chunks[0]}`;
          entry.chunk0Key = cKey;
          const existing = getCachedClientTtsAudio(cKey);
          if (existing) return existing;
          const resp = useFreeWarmup
            ? await safeFetchJson('/api/free-tts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  text: chunks[0],
                  language: replyLang,
                }),
              })
            : await safeFetchJson('/api/gemini/tts', {
                method: 'POST',
                headers: await getFirebaseAuthHeaders(),
                body: JSON.stringify({
                  text: chunks[0],
                  language: replyLang,
                  voiceName: LOCKED_GEMINI_VOICE_NAME,
                  voiceStyle,
                  ttsModel: 'gemini-3.8-flash-lite-tts',
                  preferredVertexai: verifiedMeta.vertexai,
                  ...(userApiKey ? { userApiKey } : {}),
                }),
              });
          if (resp.ok && resp.data?.success && resp.data?.audioBase64) {
            const b64 = String(resp.data.audioBase64);
            setCachedClientTtsAudio(cKey, b64);
            return b64;
          }
          return undefined;
        })
        .catch(() => undefined);
    };

    speechSessionRef.current = startBrowserSpeechRecognition({
      preferredLang,
      silenceHoldMs: 3000,
      onStart: () => {
        markMicPermissionGranted();
      },
      onInterim: preview => {
        setInterimTranscript(preview);
        if (speculativePrewarmRef.current && speculativePrewarmRef.current.transcript !== preview.trim()) {
          speculativePrewarmRef.current = null;
        }
      },
      onHoldCountdown: remSec => {
        setVoiceStage(`बोली सकियो — ${remSec} सेकेन्डमा बज्दैछ...`);
      },
      onEarlyPreviewStable: preview => {
        startSpeculativeWarmup(preview);
      },
      onFinal: transcript => {
        speechSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        void handleLocalTranscriptCommand(transcript);
      },
      onError: errMsg => {
        speechSessionRef.current = null;
        speculativePrewarmRef.current = null;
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
    allRows,
    cachedDafaMap,
    cachedPdfSummaries,
    canUseGeminiAi,
    documents,
    focusQuickTypeFallback,
    getActiveContext,
    handleLocalTranscriptCommand,
    preferredLang,
    userApiKey,
    verifiedMeta.vertexai,
    voiceReplyEnabled,
    voiceStyle,
  ]);

  const handleMicFailure = useCallback(async (err: any) => {
    cleanupRecordingResources();
    const errName = String(err?.name || '');

    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      focusQuickTypeFallback('माइक उपलब्ध नभए पनि तल सिधै टाइप गरी सोध्नुहोस् — उत्तर आवाजमै सुनाइनेछ।');
      return;
    }

    let permState: PermissionState | '' = '';
    try {
      const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
      if (status?.state) permState = status.state;
    } catch {
      // permissions.query not supported in all browsers
    }

    if (permState !== 'denied' && errName !== 'NotAllowedError' && errName !== 'PermissionDeniedError' && isBrowserSpeechRecognitionSupported()) {
      setIsMicPermissionError(false);
      setMicPermissionBlockedPermanent(false);
      startZeroKeySpeechRecognition();
      return;
    }

    focusQuickTypeFallback();
  }, [cleanupRecordingResources, focusQuickTypeFallback, startZeroKeySpeechRecognition]);

  const acquireAudioStreamWithFallback = useCallback(async (): Promise<MediaStream> => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err: any) {
      if (err?.name === 'OverconstrainedError' || err?.name === 'TypeError') {
        return await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      throw err;
    }
  }, []);

  const startVoiceRecording = useCallback(async (e?: React.MouseEvent | React.PointerEvent) => {
    e?.stopPropagation();

    if (isListening) {
      stopAudioPlayback();
      stopVoiceRecording();
      return;
    }

    if (isProcessing) return;

    // Hardcoded: fire getUserMedia({ audio: true }) synchronously as the very first action
    // inside the mic button click handler (0ms delay, before any await, audio unlock, or setState).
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
      // Other error: fallback to zero-key recognition if supported
    }

    // Zero-key mode: when user does not have a personal Gemini key,
    // use browser speech recognition (0 key cost)
    if (!userApiKey) {
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
      }
      if (isBrowserSpeechRecognitionSupported()) {
        startZeroKeySpeechRecognition();
      } else {
        focusQuickTypeFallback();
      }
      return;
    }

    // With user's personal Gemini API key:
    if (stream) {
      beginGeminiRecordingWithStream(stream);
    } else if (isBrowserSpeechRecognitionSupported()) {
      startZeroKeySpeechRecognition();
    } else {
      focusQuickTypeFallback();
    }
  }, [
    beginGeminiRecordingWithStream,
    focusQuickTypeFallback,
    isListening,
    isProcessing,
    startZeroKeySpeechRecognition,
    stopAudioPlayback,
    stopVoiceRecording,
    userApiKey,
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

          {/* Mode Badge + Personal Gemini Key Toggle */}
          <div className="flex items-center justify-between gap-2 text-[10px] px-1">
            {canUseGeminiAi ? (
              <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold truncate">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {isAdminOrOwner
                    ? 'Admin/Owner Gemini AI मोड सक्रिय'
                    : `व्यक्तिगत Key सक्रिय (${keyHint || 'AIza...'})`}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold truncate">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span className="truncate">निःशुल्क पहाडी पुरुष आवाज (Key बिना)</span>
              </span>
            )}
            {!isAdminOrOwner && (
              <button
                type="button"
                onClick={() => {
                  setHudKeyFeedback(null);
                  setShowHudKeyPanel(v => !v);
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-900/70 hover:bg-indigo-800 text-indigo-200 border border-indigo-600/50 font-bold cursor-pointer shrink-0"
              >
                <KeyRound className="w-2.5 h-2.5" />
                <span>{hasPersonalKey ? 'Key' : 'Key राख्नुहोस्'}</span>
              </button>
            )}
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

          {!isAdminOrOwner && showHudKeyPanel && (
            <div className="bg-slate-800/90 border border-indigo-500/40 rounded-xl p-2.5 space-y-2 text-[11px]">
              <div className="text-slate-200 leading-snug">
                आफ्नै Gemini Key बाट Voice Chat चलाउन{' '}
                <a
                  href="https://aistudio.google.com/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-amber-300 hover:text-amber-200 underline font-extrabold inline-flex items-center gap-0.5"
                >
                  <span>यहाँ</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>{' '}
                गई Create Key गरेर Copy गरी तल Paste गर्नुहोस्। (नराखेमा निःशुल्क मोबाइल आवाज मोड चल्नेछ।)
              </div>
              <form
                onSubmit={async e => {
                  e.preventDefault();
                  setHudKeyFeedback(null);
                  const res = await savePersonalApiKey(hudKeyInput);
                  if (res.ok) {
                    setHudKeyInput('');
                    setHudKeyFeedback({ type: 'ok', text: res.message });
                  } else {
                    setHudKeyFeedback({ type: 'err', text: res.message });
                  }
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="password"
                  value={hudKeyInput}
                  onChange={e => setHudKeyInput(e.target.value)}
                  placeholder="Copy गरेको Key (AIza...) यहाँ Paste गर्नुहोस्"
                  className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  disabled={keyStatus === 'checking' || !hudKeyInput.trim()}
                  className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 text-white font-bold text-[10px] cursor-pointer shrink-0"
                >
                  {keyStatus === 'checking' ? '...' : 'सेभ'}
                </button>
                {hasPersonalKey && (
                  <button
                    type="button"
                    onClick={async () => {
                      await clearPersonalApiKey();
                      setHudKeyFeedback({ type: 'ok', text: 'Key हटाइयो।' });
                    }}
                    className="p-1 rounded-lg bg-rose-900/70 hover:bg-rose-800 text-rose-200 cursor-pointer shrink-0"
                    title="व्यक्तिगत Key हटाउनुहोस्"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </form>
              {hudKeyFeedback && (
                <div
                  className={`text-[10px] font-semibold ${
                    hudKeyFeedback.type === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {hudKeyFeedback.text}
                </div>
              )}
            </div>
          )}

          {isListening && (
            <div className="space-y-1.5 bg-rose-950/70 border border-rose-500/40 rounded-lg px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold text-rose-200 truncate">{voiceStage}</div>
                    {canUseGeminiAi && (
                      <div className="h-1.5 w-28 bg-slate-800 rounded-full overflow-hidden mt-1">
                        <div
                          className="h-full bg-rose-400 transition-all duration-75"
                          style={{ width: `${Math.max(12, Math.round(audioLevel * 100))}%` }}
                        />
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => stopVoiceRecording()}
                  className="px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                >
                  रोक्नुहोस्
                </button>
              </div>
              {interimTranscript && (
                <div className="text-[11px] text-amber-200 bg-slate-900/70 rounded px-2 py-1">
                  “{interimTranscript}”
                </div>
              )}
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
              <div
                data-no-drag="true"
                style={{ touchAction: 'pan-y' }}
                className="text-slate-100 leading-relaxed max-h-40 overflow-y-auto whitespace-pre-wrap select-text"
              >
                {lastReply}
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
              उदाहरण: “फोल्डर १३ खोल”, “यो PDF पढेर सुनाऊ”, “संविधान धारा २५ खोज”, वा “जग्गा नापजाँच ऐन दफा ३”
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
