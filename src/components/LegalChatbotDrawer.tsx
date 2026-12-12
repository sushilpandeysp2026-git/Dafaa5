import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Send,
  Sparkles,
  Search,
  Globe,
  Bot,
  User as UserIcon,
  Trash2,
  ExternalLink,
  Zap,
  Brain,
  Cpu,
  MessageSquareText,
  RefreshCw,
  AlertTriangle,
  Copy,
  Check,
  BookOpen,
  CheckCircle2,
  KeyRound,
  Eye,
  EyeOff,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Square,
  Loader2,
  Smartphone,
} from 'lucide-react';
import { marked } from 'marked';
import type {
  ChatTaskMode,
  DocumentSummary,
  GroundingSource,
  LegalChatMessage,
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
  stripMarkdownForSpeech,
  unlockVoiceAudioPlayback,
} from '../utils/voiceAudioPlayer';
import { cleanSpokenNepali, isConstitutionDocument } from '../utils/cleanSpokenNepali';
import {
  answerLocalLegalQuestion,
  isBrowserSpeechRecognitionSupported,
  startBrowserSpeechRecognition,
  type BrowserSpeechSession,
} from '../utils/localVoiceAssistant';
import { FontSizeControls } from './FontSizeControls';
import { FontSizeScope } from '../context/FontSizeContext';
import { VoiceSpeedLockControls } from './VoiceSpeedLockControls';

export interface ActiveChatContext {
  pdfName?: string;
  folderName?: string;
  sectionLabel?: string;
  summarySnippet?: string;
}

interface LegalChatbotDrawerProps {
  isOpen: boolean;
  initialTab?: 'chat' | 'search';
  initialSearchQuery?: string;
  activeContext?: ActiveChatContext | null;
  onClearContext?: () => void;
  onClose: () => void;
  voiceTurnSeed?: { id: string; userPrompt?: string; assistantReply?: string } | null;
  isAdminOrOwner?: boolean;
  allRows?: LegalRow[];
  documents?: DocumentSummary[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
}

const TASK_MODE_OPTIONS: {
  id: ChatTaskMode;
  label: string;
  modelName: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  {
    id: 'general',
    label: 'सामान्य',
    modelName: 'gemini-4-hydrogen',
    desc: 'दैनिक कानुनी प्रश्न र स्पष्ट व्याख्या',
    icon: <Sparkles className="w-3.5 h-3.5" />,
  },
  {
    id: 'fast',
    label: 'छिटो',
    modelName: 'gemini-3.1-flash-lite',
    desc: 'तुरुन्त र छरितो उत्तर',
    icon: <Zap className="w-3.5 h-3.5" />,
  },
  {
    id: 'deep',
    label: 'गहन तर्क',
    modelName: 'gemini-4-carbon',
    desc: 'जटिल विश्लेषण (उपलब्ध नभए स्वतः Fallback)',
    icon: <Brain className="w-3.5 h-3.5" />,
  },
  {
    id: 'complex',
    label: 'अन्तरक्रियात्मक',
    modelName: 'gemini-4-argon',
    desc: 'बहु-ऐन तुलना (उपलब्ध नभए स्वतः Fallback)',
    icon: <Cpu className="w-3.5 h-3.5" />,
  },
];

const CHAT_STARTER_PROMPTS = [
  'जग्गा नापजाँच ऐन, २०१९ र आठौँ संशोधनका मुख्य प्रावधान के के हुन्?',
  'नेपालको संविधान २०७२ अनुसार सम्पत्ति सम्बन्धी मौलिक हक (धारा २५) बुझाइदिनुहोस्।',
  'मालपोत ऐन र भूमि प्रशासन निर्देशिका २०८१ अनुसार जग्गा नामसारी प्रक्रिया कस्तो छ?',
  'भूमि समस्या समाधान आयोगको पछिल्लो राजपत्र सूचना र अद्यावधिक अवस्था के छ?',
];

const SEARCH_PRESET_QUERIES = [
  'नेपाल राजपत्र भूमि तथा मालपोत सम्बन्धी पछिल्लो संशोधन सूचना',
  'जग्गा नापजाँच ऐन २०१९ पछिल्लो संशोधन नेपाल कानुन आयोग',
  'भूउपयोग नियमावली २०७९ जग्गा वर्गीकरण सम्बन्धी हालको नीति',
  'भूमि समस्या समाधान आयोग हालको गठन आदेश र कार्यविधि',
];

function renderSafeMarkdownHtml(markdownText: string): string {
  const escaped = String(markdownText || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const html = marked.parse(escaped, { async: false, breaks: true, gfm: true }) as string;
  return html.replace(/<a\s+href=/gi, '<a target="_blank" rel="noopener noreferrer" href=');
}

export const LegalChatbotDrawer: React.FC<LegalChatbotDrawerProps> = ({
  isOpen,
  initialTab = 'chat',
  initialSearchQuery = '',
  activeContext = null,
  onClearContext,
  onClose,
  voiceTurnSeed = null,
  isAdminOrOwner = false,
  allRows = [],
  documents = [],
  cachedDafaMap,
  cachedPdfSummaries = [],
}) => {
  const {
    currentUser,
    hasPersonalKey,
    userApiKey,
    keyHint,
    keyStatus,
    verifiedMeta,
    savePersonalApiKey,
    clearPersonalApiKey,
  } = useUserGeminiKeySession();
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  const [showKeyPanel, setShowKeyPanel] = useState<boolean>(false);
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [showApiKeyText, setShowApiKeyText] = useState<boolean>(false);
  const [apiKeyFeedback, setApiKeyFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [activeTab, setActiveTab] = useState<'chat' | 'search'>(initialTab);
  const [taskMode, setTaskMode] = useState<ChatTaskMode>('general');
  const [enableSearchInChat, setEnableSearchInChat] = useState<boolean>(false);
  const [messages, setMessages] = useState<LegalChatMessage[]>([
    {
      id: 'welcome',
      role: 'model',
      text: 'नमस्ते! म **नेपाली कानुनी दस्तावेज सहायक** हुँ। तपाईं मलाई संविधान, मुलुकी संहिता, जग्गा नापजाँच ऐन, मालपोत, भूउपयोग वा भूमि आयोग सम्बन्धी कुनै पनि कानुनी प्रश्न लेखेर वा माइक थिचेर बोल्दै सोध्न सक्नुहुन्छ — आवाजमै जवाफ सुन्न सकिन्छ।',
      createdAt: new Date().toISOString(),
      modelUsed: canUseGeminiAi ? 'gemini-4-hydrogen' : 'मोबाइल-खोज (API Key बिना)',
    },
  ]);
  const [chatInput, setChatInput] = useState<string>('');
  const [chatLoading, setChatLoading] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string>('');
  const [chatNotice, setChatNotice] = useState<string>('');
  const [isChatMicPermissionError, setIsChatMicPermissionError] = useState<boolean>(false);
  const [chatMicBlockedPermanent, setChatMicBlockedPermanent] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string>('');

  const [preferredVoiceLang] = useVoiceLanguagePreference();
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useVoiceReplyPreference();
  const voiceStyle = 'nepali_documentary' as const;
  const [speakingMessageId, setSpeakingMessageId] = useState<string>('');
  const [ttsLoadingId, setTtsLoadingId] = useState<string>('');
  const [audioCacheById, setAudioCacheById] = useState<Record<string, string>>({});
  const [isMicRecording, setIsMicRecording] = useState<boolean>(false);
  const [isMicTranscribing, setIsMicTranscribing] = useState<boolean>(false);
  const [micGrantedPersistent, setMicGrantedPersistent] = useState<boolean>(() =>
    hasGrantedMicPermission()
  );

  useEffect(() => {
    return subscribeMicPermissionState(granted => {
      setMicGrantedPersistent(granted);
      if (granted) {
        setIsChatMicPermissionError(false);
        setChatMicBlockedPermanent(false);
        setChatError(prev =>
          /माइक्रोफोन अनुमति|Microphone Permission/i.test(prev) ? '' : prev
        );
      }
    });
  }, []);

  // Standalone Google Search Grounding tab state
  const [searchQuery, setSearchQuery] = useState<string>(initialSearchQuery);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string>('');
  const [searchResult, setSearchResult] = useState<{
    query: string;
    answer: string;
    modelUsed: string;
    usedFallback: boolean;
    groundingSources: GroundingSource[];
    searchQueries: string[];
  } | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSeedIdRef = useRef<string>('');
  const micRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micChunksRef = useRef<Blob[]>([]);
  const speechSessionRef = useRef<BrowserSpeechSession | null>(null);
  const ttsSequenceRef = useRef<number>(0);

  useEffect(() => {
    if (!isOpen) {
      stopAllVoicePlayback();
      setSpeakingMessageId('');
      speechSessionRef.current?.abort();
      speechSessionRef.current = null;
      if (micRecorderRef.current && micRecorderRef.current.state !== 'inactive') {
        try {
          micRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach(t => t.stop());
        micStreamRef.current = null;
      }
      setIsMicRecording(false);
      return;
    }
    setActiveTab(initialTab);
    if (initialSearchQuery) {
      setSearchQuery(initialSearchQuery);
    }
  }, [isOpen, initialTab, initialSearchQuery]);

  useEffect(() => {
    if (!isOpen || !voiceTurnSeed || voiceTurnSeed.id === lastSeedIdRef.current) return;
    lastSeedIdRef.current = voiceTurnSeed.id;
    const extra: LegalChatMessage[] = [];
    const nowIso = new Date().toISOString();
    if (voiceTurnSeed.userPrompt) {
      extra.push({
        id: `voice_u_${voiceTurnSeed.id}`,
        role: 'user',
        text: voiceTurnSeed.userPrompt,
        createdAt: nowIso,
      });
    }
    if (voiceTurnSeed.assistantReply) {
      extra.push({
        id: `voice_m_${voiceTurnSeed.id}`,
        role: 'model',
        text: voiceTurnSeed.assistantReply,
        createdAt: nowIso,
        modelUsed: 'gemini-4-hydrogen',
      });
    }
    if (extra.length > 0) {
      setMessages(prev => [...prev, ...extra]);
    }
  }, [isOpen, voiceTurnSeed]);

  useEffect(() => {
    if (threadEndRef.current) {
      threadEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, chatLoading]);

  if (!isOpen) return null;

  const detectReplyLang = (txt: string): 'ne' | 'en' => {
    const devMatches = (txt || '').match(/[\u0900-\u097F]/g) || [];
    return devMatches.length >= 4 ? 'ne' : 'en';
  };

  const stopSpeaking = () => {
    ttsSequenceRef.current += 1;
    stopAllVoicePlayback();
    setSpeakingMessageId('');
    setTtsLoadingId('');
  };

  const speakAssistantText = async (msgId: string, rawText: string) => {
    const cleanText = cleanSpokenNepali(stripMarkdownForSpeech(rawText), {
      isConstitution: isConstitutionDocument({
        pdfName: activeContext?.pdfName,
        folderName: activeContext?.folderName,
        textSample: rawText,
      }),
    });
    if (!cleanText) return;

    if (speakingMessageId === msgId) {
      stopSpeaking();
      return;
    }

    stopSpeaking();
    const seqId = ++ttsSequenceRef.current;
    const isCancelled = () => ttsSequenceRef.current !== seqId;
    const lang = detectReplyLang(cleanText);

    const cacheKey = `${msgId}::${voiceStyle}`;
    const cached = audioCacheById[cacheKey];
    if (cached) {
      const outcome = await playTtsWavBase64AndWait(cached, {
        voiceStyle,
        onStart: () => setSpeakingMessageId(msgId),
        isCancelled,
      });
      if (!isCancelled() && outcome === 'ended') {
        setSpeakingMessageId(prev => (prev === msgId ? '' : prev));
        return;
      }
      if (isCancelled() || outcome === 'stopped' || outcome === 'blocked') {
        setSpeakingMessageId(prev => (prev === msgId ? '' : prev));
        return;
      }
      speakWithBrowserFallback(cleanText, lang, {
        voiceStyle,
        onStart: () => setSpeakingMessageId(msgId),
        onEnd: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
        onError: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
      });
      return;
    }

    // Unconditionally use free authentic Nepali Male Pahadi BBC documentary voice for Nepali speech or zero-key mode
    const useFreeMaleNeuralTts = lang === 'ne' || !userApiKey;
    const selectedVoiceName = useFreeMaleNeuralTts ? 'FREE_SAGAR' : LOCKED_GEMINI_VOICE_NAME;

    const chunks = splitSpeechChunksProgressive(cleanText, 260, 950, 10);
    const makeTtsCacheKey = (chunkText: string) => `${selectedVoiceName}::${lang}::${chunkText}`;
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

    setTtsLoadingId(msgId);
    try {
      let nextPromise: ReturnType<typeof fetchChunkAudio> | null = fetchChunkAudio(chunks[0]);

      for (let i = 0; i < chunks.length; i++) {
        if (isCancelled()) return;
        const ttsResp = await (nextPromise ?? fetchChunkAudio(chunks[i]));
        if (isCancelled()) return;

        if (!ttsResp.ok || !ttsResp.data?.success || !ttsResp.data?.audioBase64) {
          setTtsLoadingId('');
          speakWithBrowserFallback(chunks.slice(i).join(' '), lang, {
            voiceStyle,
            onStart: () => setSpeakingMessageId(msgId),
            onEnd: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
            onError: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
          });
          return;
        }

        const b64 = String(ttsResp.data.audioBase64);
        if (i === 0 && chunks.length === 1) {
          setAudioCacheById(prev => ({ ...prev, [cacheKey]: b64 }));
        }
        nextPromise = i + 1 < chunks.length ? fetchChunkAudio(chunks[i + 1]) : null;
        setTtsLoadingId('');

        const outcome = await playTtsWavBase64AndWait(b64, {
          voiceStyle,
          onStart: () => setSpeakingMessageId(msgId),
          isCancelled,
        });

        if (isCancelled() || outcome === 'stopped' || outcome === 'blocked') {
          setSpeakingMessageId(prev => (prev === msgId ? '' : prev));
          return;
        }
        if (outcome === 'failed') {
          speakWithBrowserFallback(chunks.slice(i).join(' '), lang, {
            voiceStyle,
            onStart: () => setSpeakingMessageId(msgId),
            onEnd: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
            onError: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
          });
          return;
        }
      }

      if (!isCancelled()) {
        setSpeakingMessageId(prev => (prev === msgId ? '' : prev));
      }
    } catch {
      if (isCancelled()) return;
      setTtsLoadingId('');
      speakWithBrowserFallback(cleanText, lang, {
        voiceStyle,
        onStart: () => setSpeakingMessageId(msgId),
        onEnd: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
        onError: () => setSpeakingMessageId(prev => (prev === msgId ? '' : prev)),
      });
    }
  };

  const handleSendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? chatInput).trim();
    if (!text || chatLoading) return;

    unlockVoiceAudioPlayback();

    setChatError('');
    if (!overrideText) setChatInput('');

    const userMsg: LegalChatMessage = {
      id: `user_${Date.now()}`,
      role: 'user',
      text,
      createdAt: new Date().toISOString(),
      taskMode,
    };

    const historyPayload = messages
      .filter(m => m.id !== 'welcome')
      .map(m => ({ role: m.role, text: m.text }));

    setMessages(prev => [...prev, userMsg]);
    setChatLoading(true);

    const runLocalAnswer = async (usedFallbackNote = false) => {
      const localRes = await answerLocalLegalQuestion({
        question: text,
        kb: {
          allRows,
          documents,
          cachedDafaMap: cachedDafaMap || new Map(),
          cachedPdfSummaries,
          activeContext: activeContext || undefined,
        },
      });
      const botId = `model_${Date.now()}`;
      const botMsg: LegalChatMessage = {
        id: botId,
        role: 'model',
        text: localRes.reply,
        createdAt: new Date().toISOString(),
        taskMode,
        modelUsed: 'मोबाइल-खोज (API Key बिना)',
        usedFallback: usedFallbackNote,
      };
      setMessages(prev => [...prev, botMsg]);
      if (voiceReplyEnabled) {
        void speakAssistantText(botId, localRes.reply);
      }
    };

    try {
      if (!canUseGeminiAi) {
        if (enableSearchInChat) {
          setMessages(prev => prev.filter(m => m.id !== userMsg.id));
          if (!overrideText) setChatInput(text);
          setShowKeyPanel(true);
          setApiKeyFeedback({
            type: 'err',
            text: 'बाह्य इन्टरनेट (Google Search) सहित उत्तर पाउन कृपया आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।',
          });
          setChatError(
            'बाह्य इन्टरनेट (Google Search) चलाउन माथि आफ्नो व्यक्तिगत Gemini API Key सेभ गर्नुहोस्। (अथवा टिक हटाएर निःशुल्क स्थानीय मोडमा सोध्नुहोस्।)'
          );
          return;
        }
        await runLocalAnswer(false);
        return;
      }

      const authHeaders = await getFirebaseAuthHeaders();
      const { ok, data } = await safeFetchJson('/api/gemini/chat', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          history: historyPayload,
          message: text,
          taskMode,
          enableSearch: enableSearchInChat,
          activeContext: activeContext || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
          ...(userApiKey ? { userApiKey } : {}),
        }),
      });

      if (!ok || !data?.success || !data?.reply) {
        await runLocalAnswer(true);
        return;
      }

      const botId = `model_${Date.now()}`;
      const botMsg: LegalChatMessage = {
        id: botId,
        role: 'model',
        text: data.reply,
        createdAt: new Date().toISOString(),
        taskMode,
        modelUsed: data.modelUsed,
        requestedModel: data.requestedModel,
        usedFallback: Boolean(data.usedFallback),
        groundingSources: Array.isArray(data.groundingSources) ? data.groundingSources : [],
        searchQueries: Array.isArray(data.searchQueries) ? data.searchQueries : [],
      };
      setMessages(prev => [...prev, botMsg]);

      if (voiceReplyEnabled) {
        void speakAssistantText(botId, data.reply);
      }
    } catch {
      await runLocalAnswer(true);
    } finally {
      setChatLoading(false);
    }
  };

  const startChatGeminiRecordingWithStream = (stream: MediaStream) => {
    micStreamRef.current = stream;
    const supportedMime = pickSupportedRecorderMime();
    const recorder = supportedMime
      ? new MediaRecorder(stream, { mimeType: supportedMime })
      : new MediaRecorder(stream);
    const effectiveMime = recorder.mimeType || supportedMime || 'audio/webm';
    micRecorderRef.current = recorder;
    micChunksRef.current = [];

    recorder.ondataavailable = ev => {
      if (ev.data && ev.data.size > 0) micChunksRef.current.push(ev.data);
    };

    recorder.onstop = () => {
      setIsMicRecording(false);
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach(t => t.stop());
        micStreamRef.current = null;
      }
      const blob = new Blob(micChunksRef.current, { type: effectiveMime });
      if (blob.size < 600) {
        setChatError('आवाज धेरै छोटो भयो। पुनः माइक थिचेर स्पष्ट बोल्नुहोस्।');
        return;
      }
      setIsMicTranscribing(true);
      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
          const base64 = rawDataUrl.includes(',')
            ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1).trim()
            : rawDataUrl.trim();
          const cleanMime = String(effectiveMime || 'audio/webm').split(';')[0].trim() || 'audio/webm';
          const authHeaders = await getFirebaseAuthHeaders();
          const trResp = await safeFetchJson('/api/gemini/transcribe', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: cleanMime,
              preferredLanguage: preferredVoiceLang,
              preferredModel: verifiedMeta.model,
              preferredVertexai: verifiedMeta.vertexai,
              ...(userApiKey ? { userApiKey } : {}),
            }),
          });
          if (!trResp.ok || !trResp.data?.success || !trResp.data?.text) {
            setChatError(trResp.data?.error || 'आवाज बुझ्न सकिएन।');
            return;
          }
          const spokenQuestion = String(trResp.data.text).trim();
          setIsMicTranscribing(false);
          await handleSendMessage(spokenQuestion);
        } catch {
          setChatError('अडियो ट्रान्सक्राइब गर्न त्रुटि भयो।');
        } finally {
          setIsMicTranscribing(false);
        }
      };
      reader.readAsDataURL(blob);
    };

    recorder.start(200);
    setIsMicRecording(true);
  };

  const focusChatInputFallback = (noticeText?: string) => {
    setIsMicRecording(false);
    setIsChatMicPermissionError(false);
    setChatMicBlockedPermanent(false);
    setChatError('');
    setChatNotice(
      noticeText ||
        'माइक अनुमति बिना नै तल प्रश्न टाइप गरी पठाउनुहोस् — पुरुष आवाजमै उत्तर सुनाइनेछ।'
    );
    window.setTimeout(() => chatInputRef.current?.focus(), 20);
  };

  const startChatZeroKeyRecognition = () => {
    if (!isBrowserSpeechRecognitionSupported()) {
      focusChatInputFallback('यो ब्राउजरमा आवाज पहिचान समर्थित छैन। तल प्रश्न टाइप गर्नुहोस्।');
      return;
    }
    setChatError('');
    setChatNotice('');
    setIsChatMicPermissionError(false);
    setIsMicRecording(true);
    speechSessionRef.current = startBrowserSpeechRecognition({
      preferredLang: preferredVoiceLang,
      silenceHoldMs: 3000,
      onStart: () => {
        markMicPermissionGranted();
      },
      onInterim: preview => {
        setChatInput(preview);
      },
      onFinal: transcript => {
        speechSessionRef.current = null;
        setIsMicRecording(false);
        setChatInput('');
        void handleSendMessage(transcript);
      },
      onError: errMsg => {
        speechSessionRef.current = null;
        setIsMicRecording(false);
        if (/Microphone Permission|माइक्रोफोन अनुमति|not-allowed|service-not-allowed|audio-capture|उपलब्ध छैन|माइक्रोफोन भेटिएन/i.test(errMsg)) {
          focusChatInputFallback();
          return;
        }
        setIsChatMicPermissionError(false);
        setChatError('');
        setChatNotice(errMsg || 'तल प्रश्न टाइप गरी पठाउनुहोस् — उत्तर आवाजमै सुनाइनेछ।');
        window.setTimeout(() => chatInputRef.current?.focus(), 20);
      },
    });
  };

  const handleChatMicFailure = async (err: any) => {
    const errName = String(err?.name || '');

    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      focusChatInputFallback();
      return;
    }

    let permState: PermissionState | '' = '';
    try {
      const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
      if (status?.state) permState = status.state;
    } catch {
      // ignore
    }

    if (permState !== 'denied' && errName !== 'NotAllowedError' && errName !== 'PermissionDeniedError' && isBrowserSpeechRecognitionSupported()) {
      setIsChatMicPermissionError(false);
      setChatMicBlockedPermanent(false);
      startChatZeroKeyRecognition();
      return;
    }

    focusChatInputFallback();
  };

  const handleToggleMicInput = async () => {
    if (isMicRecording) {
      unlockVoiceAudioPlayback();
      stopSpeaking();
      if (speechSessionRef.current) {
        speechSessionRef.current.stop();
        speechSessionRef.current = null;
        setIsMicRecording(false);
        return;
      }
      if (micRecorderRef.current && micRecorderRef.current.state !== 'inactive') {
        micRecorderRef.current.stop();
      }
      setIsMicRecording(false);
      return;
    }

    if (isMicTranscribing || chatLoading) return;

    // Hardcoded: fire getUserMedia({ audio: true }) synchronously as the very first action
    // inside the mic button click handler (0ms delay, before any await, audio unlock, or setState).
    const permissionPromise = triggerInstantMicPermissionPrompt();

    unlockVoiceAudioPlayback();
    stopSpeaking();

    setIsChatMicPermissionError(false);
    setChatMicBlockedPermanent(false);
    setChatNotice('');
    setChatError('');

    let stream: MediaStream | null = null;
    try {
      stream = await permissionPromise;
      markMicPermissionGranted();
    } catch (err: any) {
      const errName = String(err?.name || '');
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        markMicPermissionDenied();
        setIsChatMicPermissionError(true);
        const reason = await diagnoseMicBlockReason();
        if (reason === 'iframe_blocked') {
          setChatMicBlockedPermanent(true);
          focusChatInputFallback('यो Preview फ्रेम (iframe) ले माइक्रोफोन रोकेको छ। कृपया एपलाई नयाँ ट्याबमा खोलेर माइक थिच्नुहोस् वा तल प्रश्न टाइप गर्नुहोस्।');
        } else if (reason === 'insecure_context') {
          setChatMicBlockedPermanent(true);
          focusChatInputFallback('माइक्रोफोन प्रयोग गर्न सुरक्षित HTTPS जडान आवश्यक छ। तल प्रश्न टाइप गर्नुहोस्।');
        } else {
          setChatMicBlockedPermanent(reason === 'browser_denied');
          focusChatInputFallback('माइक्रोफोन अनुमति अस्वीकृत/ब्लक छ। ब्राउजरको ठेगाना पट्टीको ताला (Lock) चिन्हबाट Microphone Allow गर्नुहोस् वा तल प्रश्न टाइप गर्नुहोस्।');
        }
        return;
      }
      if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        focusChatInputFallback('उपकरणमा माइक्रोफोन भेटिएन। तल प्रश्न टाइप गर्नुहोस्।');
        return;
      }
      if (errName === 'NotSupportedError') {
        focusChatInputFallback('यो ब्राउजरमा माइक्रोफोन अनुमति समर्थित छैन। तल प्रश्न टाइप गर्नुहोस्।');
        return;
      }
    }

    // Zero-key mode: when user does not have a personal Gemini key,
    // use browser speech recognition (0 key cost)
    if (!userApiKey) {
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
      }
      if (isBrowserSpeechRecognitionSupported()) {
        startChatZeroKeyRecognition();
      } else if (stream) {
        startChatGeminiRecordingWithStream(stream);
      } else {
        focusChatInputFallback();
      }
      return;
    }

    // With user's personal Gemini API key:
    if (stream) {
      startChatGeminiRecordingWithStream(stream);
    } else if (isBrowserSpeechRecognitionSupported()) {
      startChatZeroKeyRecognition();
    } else {
      focusChatInputFallback();
    }
  };

  const handleClearChat = () => {
    setChatError('');
    setChatNotice('');
    setMessages([
      {
        id: 'welcome',
        role: 'model',
        text: 'नयाँ कानुनी संवाद सुरु भयो। कृपया आफ्नो प्रश्न सोध्नुहोस्।',
        createdAt: new Date().toISOString(),
        modelUsed: canUseGeminiAi
          ? TASK_MODE_OPTIONS.find(m => m.id === taskMode)?.modelName || 'gemini-4-hydrogen'
          : 'मोबाइल-खोज (API Key बिना)',
      },
    ]);
  };

  const handleRunSearchGrounding = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? searchQuery).trim();
    if (!q || searchLoading) return;
    if (overrideQuery) setSearchQuery(overrideQuery);

    if (!canUseGeminiAi) {
      setShowKeyPanel(true);
      setApiKeyFeedback({
        type: 'err',
        text: 'बाह्य इन्टरनेट (Google Search) चलाउन कृपया आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।',
      });
      setSearchError(
        'बाह्य इन्टरनेट (Google Search) खोज चलाउन पहिले माथि आफ्नो व्यक्तिगत Gemini API Key सेभ गर्नुहोस्।'
      );
      return;
    }

    setSearchError('');
    setSearchLoading(true);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const { ok, data } = await safeFetchJson('/api/gemini/search-grounding', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          query: q,
          contextTitle: activeContext?.pdfName,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
          ...(userApiKey ? { userApiKey } : {}),
        }),
      });
      if (!ok || !data?.success || !data?.answer) {
        setSearchError(data?.error || 'Google Search बाट जानकारी ल्याउन सकिएन।');
        return;
      }
      setSearchResult({
        query: q,
        answer: data.answer,
        modelUsed: data.modelUsed || 'gemini-4-hydrogen',
        usedFallback: Boolean(data.usedFallback),
        groundingSources: Array.isArray(data.groundingSources) ? data.groundingSources : [],
        searchQueries: Array.isArray(data.searchQueries) ? data.searchQueries : [],
      });
    } catch (err: any) {
      setSearchError(err?.message || 'सर्भरसँग सम्पर्क हुन सकेन।');
    } finally {
      setSearchLoading(false);
    }
  };

  const handleCopyText = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <FontSizeScope
        windowId="legal-chatbot-drawer"
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl h-[90vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white px-4 sm:px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0">
              <Bot className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base truncate">
                AI कानुनी सहायक र ताजा वेब खोज (Gemini + Google Search)
              </h3>
              <p className="text-[11px] text-slate-300 truncate">
                नेपाल कानुन, जग्गा प्रशासन र पछिल्ला संशोधनहरूको बहु-चरणीय संवाद तथा स्रोत-प्रमाणित खोज
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <FontSizeControls variant="dark" />
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Sub-tab Switcher */}
        <div className="px-4 sm:px-5 pt-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 font-bold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'chat'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <MessageSquareText className="w-3.5 h-3.5" />
              <span>AI कानुनी च्याट</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('search')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 font-bold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'search'
                  ? 'border-emerald-600 text-emerald-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>ताजा कानुनी खोज (Google Search)</span>
            </button>
          </div>

          {activeContext && (activeContext.pdfName || activeContext.sectionLabel) && (
            <div className="flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 text-indigo-900 rounded-lg px-2.5 py-1 text-[11px] mb-1.5 max-w-full sm:max-w-sm">
              <BookOpen className="w-3 h-3 text-indigo-600 shrink-0" />
              <span className="truncate font-semibold">
                सन्दर्भ: {activeContext.sectionLabel || activeContext.pdfName}
              </span>
              {onClearContext && (
                <button
                  type="button"
                  onClick={onClearContext}
                  className="text-indigo-500 hover:text-indigo-900 ml-1 cursor-pointer"
                  title="सन्दर्भ हटाउनुहोस्"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Voice & Search Mode Status Bar + Personal Gemini Key Shortcut */}
        <div className="px-4 sm:px-5 py-2 bg-slate-50 border-b border-slate-200 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {canUseGeminiAi ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 font-bold truncate">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {currentUser?.email ? `${currentUser.email} · ` : ''}
                  {isAdminOrOwner
                    ? 'Admin/Owner Gemini AI मोड सक्रिय'
                    : `तपाईंको व्यक्तिगत Gemini Key सक्रिय (${keyHint || 'सक्रिय'})`}
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-emerald-800 font-bold truncate">
                <Smartphone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">
                  निःशुल्क स्थानीय र आवाज मोड सक्रिय (Gemini Key बिना — बाह्य इन्टरनेटका लागि Key राख्नुहोस्)
                </span>
              </span>
            )}

            {!isAdminOrOwner && (
              <button
                type="button"
                onClick={() => {
                  setApiKeyFeedback(null);
                  setShowKeyPanel(v => !v);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-[11px] cursor-pointer shrink-0"
              >
                <KeyRound className="w-3.5 h-3.5 text-indigo-600" />
                <span>
                  {hasPersonalKey
                    ? showKeyPanel
                      ? 'Key लुकाउनुहोस्'
                      : 'मेरो Gemini Key व्यवस्थापन'
                    : showKeyPanel
                    ? 'लुकाउनुहोस्'
                    : 'आफ्नै Gemini Key राख्नुहोस्'}
                </span>
              </button>
            )}
          </div>

          {!isAdminOrOwner && showKeyPanel && (
            <div className="rounded-xl bg-white border border-indigo-200 p-3 space-y-2.5 shadow-2xs">
              <p className="text-[11px] text-slate-700 leading-relaxed">
                बाह्य इन्टरनेट (Google Search) वा व्यक्तिगत Gemini AI चलाउन{' '}
                <a
                  href="https://aistudio.google.com/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-indigo-700 hover:text-indigo-900 underline font-extrabold"
                >
                  <span>यहाँ</span>
                  <ExternalLink className="w-3 h-3" />
                </a>{' '}
                गई Create Key गरेर Copy गरी तल Paste गर्नुहोस्। (Key नराखेमा निःशुल्क मोबाइल आवाज र स्थानीय खोज चल्नेछ।)
              </p>

              <form
                onSubmit={async e => {
                  e.preventDefault();
                  setApiKeyFeedback(null);
                  const res = await savePersonalApiKey(apiKeyInput);
                  if (res.ok) {
                    setApiKeyInput('');
                    setApiKeyFeedback({ type: 'ok', text: res.message });
                  } else {
                    setApiKeyFeedback({ type: 'err', text: res.message });
                  }
                }}
                className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
              >
                <div className="relative flex-1 flex items-center">
                  <input
                    type={showApiKeyText ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={e => setApiKeyInput(e.target.value)}
                    placeholder="Copy गरेको API Key (AIza...) यहाँ Paste गर्नुहोस्"
                    className="w-full px-3 py-1.5 pr-9 rounded-lg border border-slate-300 bg-slate-50 text-slate-900 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKeyText(v => !v)}
                    className="absolute right-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={showApiKeyText ? 'Key लुकाउनुहोस्' : 'Key देखाउनुहोस्'}
                  >
                    {showApiKeyText ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    disabled={keyStatus === 'checking' || !apiKeyInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-xs cursor-pointer shrink-0"
                  >
                    {keyStatus === 'checking' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>सेभ र सक्रिय गर्नुहोस्</span>
                  </button>

                  {hasPersonalKey && (
                    <button
                      type="button"
                      onClick={async () => {
                        await clearPersonalApiKey();
                        setApiKeyInput('');
                        setApiKeyFeedback({
                          type: 'ok',
                          text: 'व्यक्तिगत Gemini Key हटाइयो। अब निःशुल्क मोबाइल आवाज मोड सक्रिय छ।',
                        });
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold text-xs cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>हटाउनुहोस्</span>
                    </button>
                  )}
                </div>
              </form>

              {apiKeyFeedback && (
                <div
                  className={`text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border ${
                    apiKeyFeedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {apiKeyFeedback.text}
                </div>
              )}
            </div>
          )}
        </div>

        {activeTab === 'chat' ? (
          <>
            {/* Model & Grounding Controls Bar */}
            <div className="px-4 sm:px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600 mr-1">कार्य मोड:</span>
                {TASK_MODE_OPTIONS.map(opt => {
                  const selected = taskMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTaskMode(opt.id)}
                      title={`${opt.modelName} — ${opt.desc}`}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                      <span className="hidden md:inline font-mono text-[10px] opacity-75">
                        ({opt.modelName.replace('gemini-', 'g')})
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    unlockVoiceAudioPlayback();
                    const next = !voiceReplyEnabled;
                    setVoiceReplyEnabled(next);
                    if (!next) stopSpeaking();
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-bold cursor-pointer transition-colors ${
                    voiceReplyEnabled
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                  title={
                    voiceReplyEnabled
                      ? 'Gemini ले जवाफ स्वतः आवाजमा सुनाउनेछ (बन्द गर्न क्लिक गर्नुहोस्)'
                      : 'आवाजमा जवाफ बन्द छ (चालु गर्न क्लिक गर्नुहोस्)'
                  }
                >
                  {voiceReplyEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                  <span>{voiceReplyEnabled ? 'आवाजमा जवाफ ON' : 'आवाजमा जवाफ OFF'}</span>
                </button>

                <VoiceSpeedLockControls variant="light" compact />

                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-900 font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableSearchInChat}
                    onChange={e => {
                      const checked = e.target.checked;
                      setEnableSearchInChat(checked);
                      setChatError('');
                      if (checked && !canUseGeminiAi) {
                        setShowKeyPanel(true);
                        setApiKeyFeedback({
                          type: 'err',
                          text: 'बाह्य इन्टरनेट (Google Search) चलाउन कृपया आफ्नै व्यक्तिगत Gemini API Key राख्नुहोस्।',
                        });
                      }
                    }}
                    className="rounded text-emerald-600"
                  />
                  <Globe className="w-3 h-3 text-emerald-700" />
                  <span>बाह्य इन्टरनेट (Google Search) सहित</span>
                </label>

                <button
                  type="button"
                  onClick={handleClearChat}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 font-semibold cursor-pointer"
                  title="संवाद रिसेट गर्नुहोस्"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>नयाँ च्याट</span>
                </button>
              </div>
            </div>

            {/* Scrollable Chat Thread */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-slate-50/70">
              {messages.map(msg => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex items-start gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    {!isUser && (
                      <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                        <Bot className="w-4 h-4" />
                      </div>
                    )}

                    <div
                      className={`max-w-[88%] sm:max-w-[78%] rounded-2xl px-4 py-3 text-xs sm:text-sm shadow-2xs space-y-2.5 ${
                        isUser
                          ? 'bg-slate-900 text-white rounded-tr-sm'
                          : 'bg-white border border-slate-200 text-slate-800 rounded-tl-sm'
                      }`}
                    >
                      {isUser ? (
                        <div className="whitespace-pre-wrap leading-relaxed">{msg.text}</div>
                      ) : (
                        <>
                          <div
                            className="prose prose-sm max-w-none prose-slate prose-headings:text-slate-900 prose-a:text-indigo-700 leading-relaxed"
                            dangerouslySetInnerHTML={{
                              __html: renderSafeMarkdownHtml(msg.text),
                            }}
                          />

                          {/* Verified Search Grounding Sources */}
                          {msg.groundingSources && msg.groundingSources.length > 0 && (
                            <div className="pt-2 border-t border-slate-100 space-y-1.5">
                              <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800">
                                <Globe className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Google Search बाट प्रमाणित स्रोतहरू:</span>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {msg.groundingSources.map((src, idx) => (
                                  <a
                                    key={`${src.uri}_${idx}`}
                                    href={src.uri}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-900 text-[11px] font-medium max-w-full"
                                  >
                                    <span className="truncate max-w-[220px]">{src.title}</span>
                                    <ExternalLink className="w-3 h-3 shrink-0 text-emerald-700" />
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Model metadata, Listen & Copy buttons */}
                          <div className="pt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                            <div className="flex items-center gap-1.5 flex-wrap font-mono">
                              {msg.modelUsed && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                  {msg.modelUsed}
                                </span>
                              )}
                              {msg.usedFallback && msg.requestedModel && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                  Auto-Fallback ({msg.requestedModel} अनुपलब्ध)
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  unlockVoiceAudioPlayback();
                                  void speakAssistantText(msg.id, msg.text);
                                }}
                                disabled={ttsLoadingId === msg.id}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold cursor-pointer transition-colors ${
                                  speakingMessageId === msg.id
                                    ? 'bg-rose-100 text-rose-700 hover:bg-rose-200'
                                    : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                                }`}
                                title="Gemini को आवाजमा सुन्नुहोस्"
                              >
                                {ttsLoadingId === msg.id ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>तयार हुँदैछ...</span>
                                  </>
                                ) : speakingMessageId === msg.id ? (
                                  <>
                                    <Square className="w-3 h-3 fill-current" />
                                    <span>रोक्नुहोस्</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3 h-3" />
                                    <span>सुन्नुहोस्</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleCopyText(msg.id, msg.text)}
                                className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                              >
                                {copiedId === msg.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-600" />
                                    <span className="text-emerald-700">कपी भयो</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>कपी</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {isUser && (
                      <div className="w-8 h-8 rounded-xl bg-slate-800 text-white flex items-center justify-center shrink-0 mt-0.5">
                        <UserIcon className="w-4 h-4" />
                      </div>
                    )}
                  </div>
                );
              })}

              {messages.length <= 1 && !chatLoading && (
                <div className="pt-2 space-y-2">
                  <div className="text-[11px] font-bold text-slate-500">
                    सुझाव गरिएका प्रश्नहरू:
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {CHAT_STARTER_PROMPTS.map((q, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => void handleSendMessage(q)}
                        className="text-left p-2.5 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 text-xs text-slate-700 font-medium transition-colors cursor-pointer"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {chatLoading && (
                <div className="flex items-center gap-2.5 text-xs text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3 w-fit">
                  <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                  <span>
                    Gemini ले जवाफ तयार गर्दैछ
                    {enableSearchInChat ? ' (Google Search सहित)' : ''}...
                  </span>
                </div>
              )}

              {chatError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{chatError}</span>
                </div>
              )}

              {chatNotice && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  {chatNotice}
                </div>
              )}

              <div ref={threadEndRef} />
            </div>

            {/* Chat Input Bar */}
            <form
              onSubmit={e => {
                e.preventDefault();
                setChatNotice('');
                void handleSendMessage();
              }}
              className="p-3 sm:p-4 bg-white border-t border-slate-200 flex items-end gap-2"
            >
              <button
                type="button"
                onClick={() => void handleToggleMicInput()}
                disabled={chatLoading || isMicTranscribing}
                className={`p-3 rounded-xl border font-bold inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                  isMicRecording
                    ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-600 animate-pulse'
                    : isMicTranscribing
                    ? 'bg-amber-500 text-white border-amber-500'
                    : 'bg-slate-100 hover:bg-indigo-50 text-indigo-700 border-slate-300'
                }`}
                title={
                  isMicRecording
                    ? 'रेकर्डिङ रोकी पठाउनुहोस्'
                    : isMicTranscribing
                    ? 'आवाज लेखिँदैछ...'
                    : 'बोलेर वा टाइप गरेर प्रश्न सोध्नुहोस् (आवाजमै जवाफ सुन्न सकिन्छ)'
                }
                aria-label="माइक्रोफोनबाट बोल्नुहोस्"
              >
                {isMicTranscribing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : isMicRecording ? (
                  <MicOff className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>
              <textarea
                ref={chatInputRef}
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    setChatNotice('');
                    void handleSendMessage();
                  }
                }}
                rows={2}
                placeholder={
                  isMicRecording
                    ? 'सुन्दैछ... बोलेर सकिएपछि फेरि माइक थिच्नुहोस्'
                    : 'नेपालको कानुन, धारा, दफा वा जग्गा प्रशासन सम्बन्धी प्रश्न सोध्नुहोस्...'
                }
                className="flex-1 resize-none rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-slate-50"
              />
              <button
                type="submit"
                disabled={chatLoading || isMicTranscribing || !chatInput.trim()}
                className="px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-300 text-white font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">पठाउनुहोस्</span>
              </button>
            </form>
          </>
        ) : (
          /* Dedicated Google Search Grounding Tab */
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-slate-50/70">
            <div className="bg-white rounded-xl border border-emerald-200 p-4 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <Globe className="w-4 h-4 text-emerald-600" />
                  <span>Google Search Grounding (gemini-4-hydrogen)</span>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Live Web Verification
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                नेपाल राजपत्र, नेपाल कानुन आयोग र सरकारी निकायहरूका ताजा संशोधन, अद्यावधिक सूचना वा फैसलाहरू वास्तविक वेब स्रोतसहित खोज्नुहोस्।
              </p>

              <form
                onSubmit={e => {
                  e.preventDefault();
                  void handleRunSearchGrounding();
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="उदाहरण: जग्गा नापजाँच ऐन २०१९ पछिल्लो संशोधन कहिले भयो?"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searchLoading || !searchQuery.trim()}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  {searchLoading ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Search className="w-4 h-4" />
                  )}
                  <span>ताजा खोज गर्नुहोस्</span>
                </button>
              </form>

              <div className="flex flex-wrap gap-1.5 pt-1">
                {SEARCH_PRESET_QUERIES.map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => void handleRunSearchGrounding(preset)}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-900 border border-slate-200 hover:border-emerald-300 cursor-pointer transition-colors"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {searchError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{searchError}</span>
              </div>
            )}

            {searchLoading && (
              <div className="bg-white rounded-xl border border-slate-200 p-6 text-center space-y-2">
                <RefreshCw className="w-6 h-6 animate-spin text-emerald-600 mx-auto" />
                <div className="text-xs sm:text-sm font-bold text-slate-800">
                  Google Search मार्फत आधिकारिक ताजा जानकारी खोजिँदैछ...
                </div>
              </div>
            )}

            {searchResult && !searchLoading && (
              <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4 shadow-2xs">
                <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 pb-2.5">
                  <div className="font-bold text-slate-900 text-xs sm:text-sm">
                    खोज नतिजा: {searchResult.query}
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-mono">
                    <button
                      type="button"
                      onClick={() => {
                        unlockVoiceAudioPlayback();
                        void speakAssistantText(`search_${searchResult.query}`, searchResult.answer);
                      }}
                      disabled={ttsLoadingId === `search_${searchResult.query}`}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-sans font-bold text-[11px] cursor-pointer ${
                        speakingMessageId === `search_${searchResult.query}`
                          ? 'bg-rose-600 text-white'
                          : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                      }`}
                    >
                      {ttsLoadingId === `search_${searchResult.query}` ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>तयार हुँदैछ...</span>
                        </>
                      ) : speakingMessageId === `search_${searchResult.query}` ? (
                        <>
                          <Square className="w-3 h-3 fill-current" />
                          <span>रोक्नुहोस्</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3 h-3" />
                          <span>सुन्नुहोस्</span>
                        </>
                      )}
                    </button>
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-white">
                      {searchResult.modelUsed}
                    </span>
                    {searchResult.usedFallback && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900">
                        Fallback
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="prose prose-sm max-w-none prose-slate prose-a:text-emerald-700 leading-relaxed text-xs sm:text-sm"
                  dangerouslySetInnerHTML={{
                    __html: renderSafeMarkdownHtml(searchResult.answer),
                  }}
                />

                {searchResult.searchQueries.length > 0 && (
                  <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                    <span className="font-bold">प्रयोग भएका वेब खोज:</span>
                    {searchResult.searchQueries.map((sq, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono"
                      >
                        {sq}
                      </span>
                    ))}
                  </div>
                )}

                {searchResult.groundingSources.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
                      <Globe className="w-4 h-4 text-emerald-600" />
                      <span>प्रमाणित वेब स्रोत लिङ्कहरू ({searchResult.groundingSources.length})</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {searchResult.groundingSources.map((src, idx) => (
                        <a
                          key={`${src.uri}_${idx}`}
                          href={src.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-50/80 hover:bg-emerald-100 border border-emerald-200 text-emerald-950 text-xs font-semibold transition-colors"
                        >
                          <span className="truncate">{src.title}</span>
                          <ExternalLink className="w-3.5 h-3.5 shrink-0 text-emerald-700" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </FontSizeScope>
    </div>
  );
};
