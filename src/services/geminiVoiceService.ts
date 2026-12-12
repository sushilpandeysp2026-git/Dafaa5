import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  GeminiServiceError,
  getGeminiKeysCount,
  runWithGeminiKeyFailover,
} from './geminiKeyPool.js';
import {
  createUserGeminiClient,
  getClientAttemptsForKey,
  parseApiErrorMessage,
  pickHigherPriorityError,
} from './geminiSmartSearchService.js';
import { extractPdfPageTextForCompare } from './pdfPageTextService.js';
import { canonicalizeRomanToken, foldNepaliPhonetic, normalizeSearchText, parseNaturalLegalQuery } from '../utils/legalSearch.js';
import { cleanSpokenNepali } from '../utils/cleanSpokenNepali.js';
import type { GroundingSource } from '../types.js';

export interface VoiceDocHint {
  filename: string;
  path: string;
  folderId: string;
  folderName: string;
}

export interface VoiceCommandRequest {
  transcript: string;
  preferredLanguage?: 'auto' | 'ne' | 'en';
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
  activeContext?: {
    activeTab?: string;
    activeFolderName?: string;
    pdfViewerOpen?: boolean;
    pdfPath?: string;
    pdfName?: string;
    sectionLabel?: string;
    page?: string;
    mdSyncDoc?: string;
    mdSyncPage?: string;
    activeRowSummary?: string;
    matchedRowSnippets?: string[];
    availableDocs?: VoiceDocHint[];
    voiceMemory?: string;
  };
}

export type VoiceActionType =
  | 'read_pdf'
  | 'search_dafa'
  | 'open_folder'
  | 'open_pdf'
  | 'open_summary'
  | 'explain_current'
  | 'ask_question'
  | 'close_viewer';

export interface VoiceCommandResponse {
  action: VoiceActionType;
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
  spokenReply: string;
  displayText: string;
  matchedPdfPath?: string;
  matchedPdfName?: string;
  matchedPage?: string;
}

export interface TranscribeResult {
  transcript: string;
  language: 'ne' | 'en';
}

const MISSING_USER_KEY_ERR =
  'सर्भरमा Gemini AI आवाज सेवा हाल व्यस्त छ वा Key उपलब्ध छैन।';

function resolveVoiceCredentials(userApiKey?: string, allowServerKey = true): {
  userKey: string;
  hasUserKey: boolean;
  canUseServer: boolean;
} {
  const userKey = String(userApiKey || '').trim();
  const hasUserKey = userKey.length >= 15 && !userKey.startsWith('MY_GEMINI_API_KEY');
  const canUseServer = Boolean(allowServerKey) && getGeminiKeysCount() > 0;
  if (!hasUserKey && !canUseServer) {
    throw new GeminiServiceError(401, MISSING_USER_KEY_ERR);
  }
  return { userKey, hasUserKey, canUseServer };
}

function getEndpointOrderForUserKey(
  apiKey: string,
  preferredVertexai?: boolean
): boolean[] {
  if (typeof preferredVertexai === 'boolean') {
    return [preferredVertexai];
  }
  if (apiKey.trim().startsWith('AQ.')) {
    return [true, false];
  }
  return [false, true];
}

async function runVoiceWithUserKey<T>(
  options: {
    userApiKey?: string;
    preferredVertexai?: boolean;
    allowServerKey?: boolean;
    modelHint?: string;
    timeoutMs?: number;
    apiVersion?: string;
  },
  operation: (ai: GoogleGenAI, vertexai: boolean) => Promise<T>
): Promise<T> {
  const { userKey, hasUserKey, canUseServer } = resolveVoiceCredentials(
    options.userApiKey,
    options.allowServerKey
  );
  let bestErr: any = null;

  if (hasUserKey) {
    const isTtsHint =
      options.modelHint === 'gemini-3.8-flash-lite-tts' ||
      options.modelHint === 'gemini-3.8-flash-tts';
    const endpoints = isTtsHint && typeof options.preferredVertexai === 'boolean'
      ? [options.preferredVertexai, !options.preferredVertexai]
      : getEndpointOrderForUserKey(userKey, options.preferredVertexai);
    for (const vertexai of endpoints) {
      const ai = createUserGeminiClient(
        userKey,
        options.timeoutMs ?? 24_000,
        vertexai,
        options.apiVersion
      );
      try {
        return await operation(ai, vertexai);
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (canUseServer) {
    try {
      return await runWithGeminiKeyFailover(
        ai => operation(ai, false),
        options.modelHint || 'gemini-4-hydrogen',
        {
          timeoutMs: options.timeoutMs ?? 20_000,
          budgetMs: 32_000,
          ...(options.apiVersion ? { apiVersion: options.apiVersion } : {}),
        }
      );
    } catch (err: any) {
      bestErr = pickHigherPriorityError(bestErr, err);
    }
  }

  if (bestErr instanceof GeminiServiceError) throw bestErr;
  const parsed = parseApiErrorMessage(bestErr, {
    isExpressAqKey: userKey.startsWith('AQ.'),
  });
  throw new GeminiServiceError(parsed.status, parsed.messageNe);
}

function normalizeAudioMimeType(rawMime?: string): string {
  const base = String(rawMime || 'audio/webm')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (
    base === 'audio/webm' ||
    base === 'audio/mp4' ||
    base === 'audio/mpeg' ||
    base === 'audio/mp3' ||
    base === 'audio/wav' ||
    base === 'audio/ogg' ||
    base === 'audio/aac' ||
    base === 'audio/flac'
  ) {
    return base;
  }
  if (base === 'video/webm') return 'audio/webm';
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  return 'audio/webm';
}

function detectLanguageFromText(text: string): 'ne' | 'en' {
  const devanagariMatches = text.match(/[\u0900-\u097F]/g) || [];
  return devanagariMatches.length >= 2 ? 'ne' : 'en';
}

export async function transcribeAudioWithGemini(
  audioBase64: string,
  mimeType = 'audio/webm',
  preferredLanguage: 'auto' | 'ne' | 'en' = 'auto',
  userApiKey?: string,
  preferredModel?: string,
  preferredVertexai?: boolean,
  allowServerKey = false
): Promise<TranscribeResult> {
  let rawStr = String(audioBase64 || '').trim().replace(/^["']+|["']+$/g, '');
  if (rawStr.includes('base64,')) {
    rawStr = rawStr.slice(rawStr.indexOf('base64,') + 7);
  } else if (rawStr.startsWith('data:')) {
    const commaIdx = rawStr.indexOf(',');
    if (commaIdx !== -1) {
      rawStr = rawStr.slice(commaIdx + 1);
    }
  }
  const cleanBase64 = rawStr.replace(/\s+/g, '').trim();
  if (!cleanBase64 || cleanBase64.length < 250) {
    throw new GeminiServiceError(400, 'अडियो सुनिएन। कृपया माइक नजिक स्पष्ट बोल्नुहोस्।');
  }

  const normalizedMime = normalizeAudioMimeType(mimeType);
  const langGuidance =
    preferredLanguage === 'ne'
      ? 'Primary spoken language is Nepali (output pure Devanagari Unicode script).'
      : preferredLanguage === 'en'
      ? 'Primary spoken language is English (output standard English script, keeping Nepali proper nouns accurate).'
      : 'The speaker may speak fluent Nepali (use Devanagari Unicode script), fluent English (use English script), or Nepali mixed with English terms (write Nepali parts in Devanagari and technical words cleanly).';

  const transcribePrompt = `Transcribe the user's speech verbatim and accurately for a Nepali Legal & Land Administration Document Portal ("नेपाली कानुनी दस्तावेजहरूको सङ्गालो").
${langGuidance}

Common domain vocabulary (listen carefully for these Nepali and English terms):
- Nepali legal terms: दफा, धारा, अनुसूची, लालपुर्जा, नागरिकता, भूमिहीन दलित, भूमिहीन सुकुम्बासी, अव्यवस्थित बसोबासी, अध्यादेश, कार्यविधि, निर्देशिका, मापदण्ड, मालपोत, नापी, जग्गा नापजाँच, भूउपयोग, संविधान, मुलुकी अपराध संहिता, मुलुकी देवानी संहिता, भ्रष्टाचार निवारण, गठन आदेश, अख्तियार, बाँकी काम, फोल्डर, पृष्ठ, सारांश, यो भनेको के हो, खोल, पढ, सुनाऊ, खोज, बन्द गर.
- English legal/navigation terms: folder, open PDF, read page, summarize, section, schedule, Constitution, Land Act, Ordinance, directive, district committee, explain this, what does this mean, close, search.

Rules:
1. Return ONLY the clean transcription text—no quotes, no preamble, no commentary.
2. Convert spoken numbers accurately (e.g., "folder 13", "दफा ५२ख", "अनुसूची ११", "पृष्ठ ५").
3. If the audio contains only silence, breathing, or unintelligible noise, return exactly: SILENT_AUDIO`;

  const audioPart = {
    inlineData: {
      mimeType: normalizedMime,
      data: cleanBase64,
    },
  };

  const rawText = await runVoiceWithUserKey(
    { userApiKey, preferredVertexai, allowServerKey, modelHint: 'gemini-3.5-transcribe', timeoutMs: 18_000 },
    async (ai, vertexai) => {
      const baseAttempts = userApiKey
        ? getClientAttemptsForKey(userApiKey, vertexai, preferredModel).map(a => a.model)
        : ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
      const sttModels = vertexai ? baseAttempts : ['gemini-3.5-transcribe', ...baseAttempts];

      let lastErr: any = null;
      const tried = new Set<string>();
      for (const model of sttModels) {
        if (tried.has(model)) continue;
        tried.add(model);
        try {
          const response = await ai.models.generateContent({
            model,
            contents: { parts: [audioPart, { text: transcribePrompt }] },
            ...(model !== 'gemini-3.5-transcribe'
              ? {
                  config: {
                    thinkingConfig: {
                      thinkingLevel:
                        model === 'gemini-3.1-flash-lite'
                          ? ThinkingLevel.MINIMAL
                          : ThinkingLevel.LOW,
                    },
                  },
                }
              : {}),
          });
          const text = String(response.text || '').trim();
          if (text) return text;
        } catch (err: any) {
          lastErr = pickHigherPriorityError(lastErr, err);
        }
      }
      throw lastErr || new GeminiServiceError(502, 'अडियो ट्रान्सक्राइब गर्न असफल भयो।');
    }
  );

  const cleaned = rawText
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();

  if (!cleaned || cleaned.includes('SILENT_AUDIO')) {
    throw new GeminiServiceError(400, 'स्पष्ट आवाज भेटिएन। कृपया पुनः बोल्नुहोस्।');
  }

  const language: 'ne' | 'en' =
    preferredLanguage === 'en'
      ? 'en'
      : preferredLanguage === 'ne'
      ? 'ne'
      : detectLanguageFromText(cleaned);

  return { transcript: cleaned, language };
}

function ensureWavAudioBase64(rawBase64: string, mimeType?: string): string {
  const bytes = Buffer.from(rawBase64, 'base64');
  // Check for 'RIFF' header (complete WAV file returned by unary generateContent)
  if (
    bytes.length >= 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return rawBase64;
  }

  // Raw PCM fallback (audio/L16 or audio/pcm, 24kHz mono 16-bit LE) -> wrap with 44-byte RIFF/WAV header
  const rateMatch = String(mimeType || '').match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Math.max(8000, Math.min(48000, parseInt(rateMatch[1], 10))) : 24000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = bytes.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, bytes]).toString('base64');
}

export const ALLOWED_MALE_TTS_VOICES = [
  'Charon',
  'Fenrir',
  'Puck',
  'Orus',
  'Alnilam',
  'Enceladus',
  'Umbriel',
  'Schedar',
  'Sadaltager',
  'Algenib',
  'Achird',
  'Iapetus',
  'Rasalgethi',
  'Zubenelgenubi',
] as const;

export type GeminiMaleVoiceName = (typeof ALLOWED_MALE_TTS_VOICES)[number];

export type GeminiVoiceStylePreset = 'nepali_documentary';

const TTS_SERVER_CACHE_MAX = 80;
const TTS_SERVER_CACHE_TTL_MS = 30 * 60 * 1000;
const ttsServerWavCache = new Map<string, { wav: string; ts: number }>();
const ttsInFlightMap = new Map<string, Promise<string>>();

function getCachedServerTtsWav(cacheKey: string): string | null {
  const hit = ttsServerWavCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() - hit.ts > TTS_SERVER_CACHE_TTL_MS) {
    ttsServerWavCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order
  ttsServerWavCache.delete(cacheKey);
  ttsServerWavCache.set(cacheKey, hit);
  return hit.wav;
}

function setCachedServerTtsWav(cacheKey: string, wav: string): void {
  if (!wav) return;
  if (ttsServerWavCache.size >= TTS_SERVER_CACHE_MAX) {
    const oldestKey = ttsServerWavCache.keys().next().value;
    if (oldestKey) ttsServerWavCache.delete(oldestKey);
  }
  ttsServerWavCache.set(cacheKey, { wav, ts: Date.now() });
}

export async function generateSpeechTtsWithGemini(
  text: string,
  options?: {
    language?: 'ne' | 'en';
    voiceName?: GeminiMaleVoiceName;
    voiceStyle?: GeminiVoiceStylePreset;
    style?: string;
    ttsModel?: 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';
    userApiKey?: string;
    preferredVertexai?: boolean;
    allowServerKey?: boolean;
  }
): Promise<string> {
  const safeText = cleanSpokenNepali(String(text || '')).slice(0, 3200);

  if (!safeText) {
    throw new GeminiServiceError(400, 'Text for TTS is missing.');
  }

  const detectedLang = options?.language || detectLanguageFromText(safeText);
  const voiceName: GeminiMaleVoiceName = 'Sadaltager';
  const cacheKey = `${voiceName}::${detectedLang}::${options?.ttsModel || 'lite'}::${safeText}`;

  const cachedWav = getCachedServerTtsWav(cacheKey);
  if (cachedWav) {
    return cachedWav;
  }

  const existingInFlight = ttsInFlightMap.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const defaultStyle =
    detectedLang === 'ne'
      ? 'BBC Nepali documentary deep baritone male narrator; fluent Kathmandu Pahadi Nepali pronunciation with warm natural Devanagari phrasing, calm authoritative broadcast cadence, smooth pauses on commas, crisp clarity without robotic breaks'
      : 'BBC World Service documentary deep baritone male narrator; calm authoritative British broadcast cadence, crisp natural pronunciation';

  const style = options?.style || defaultStyle;
  // Default to low-latency gemini-3.8-flash-lite-tts unless flagship voice design is explicitly requested
  const preferFlagshipVoiceDesign = options?.ttsModel === 'gemini-3.8-flash-tts';

  const workPromise = runVoiceWithUserKey(
    {
      userApiKey: options?.userApiKey,
      preferredVertexai: options?.preferredVertexai,
      allowServerKey: options?.allowServerKey ?? true,
      modelHint: preferFlagshipVoiceDesign ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
      timeoutMs: 12_000,
      // speechMetadata & speechConfig require v1beta on @google/genai >= 3.0.0
      apiVersion: 'v1beta',
    },
    async ai => {
      const ttsAttempts: { model: string; voice: GeminiMaleVoiceName; useSpeechMetadata: boolean }[] = options?.ttsModel
        ? [
            { model: options.ttsModel, voice: voiceName, useSpeechMetadata: true },
            { model: options.ttsModel, voice: 'Charon', useSpeechMetadata: true },
            { model: options.ttsModel, voice: 'Orus', useSpeechMetadata: true },
            { model: options.ttsModel, voice: 'Charon', useSpeechMetadata: false },
          ]
        : preferFlagshipVoiceDesign
        ? [
            { model: 'gemini-3.8-flash-tts', voice: voiceName, useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: voiceName, useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: 'Charon', useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: 'Orus', useSpeechMetadata: false },
          ]
        : [
            { model: 'gemini-3.8-flash-lite-tts', voice: voiceName, useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: 'Charon', useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: 'Orus', useSpeechMetadata: true },
            { model: 'gemini-3.8-flash-lite-tts', voice: 'Charon', useSpeechMetadata: false },
            { model: 'gemini-3.8-flash-tts', voice: 'Charon', useSpeechMetadata: true },
          ];

      let lastErr: any = null;
      for (const attempt of ttsAttempts) {
        try {
          const response = await ai.models.generateContent({
            model: attempt.model,
            contents: [
              {
                role: 'user',
                parts: [
                  attempt.useSpeechMetadata
                    ? {
                        text: safeText,
                        speechMetadata: { style },
                      }
                    : {
                        text: safeText,
                      },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: attempt.voice },
                },
              },
            },
          });

          const parts = response.candidates?.[0]?.content?.parts || [];
          const audioPart = parts.find((p: any) => Boolean(p?.inlineData?.data));
          const base64Audio = audioPart?.inlineData?.data;
          if (base64Audio) {
            const wav = ensureWavAudioBase64(base64Audio, audioPart?.inlineData?.mimeType);
            setCachedServerTtsWav(cacheKey, wav);
            return wav;
          }
        } catch (err: any) {
          lastErr = err;
        }
      }

      if (lastErr) throw lastErr;
      throw new GeminiServiceError(502, 'TTS generation returned no audio data.');
    }
  ).finally(() => {
    ttsInFlightMap.delete(cacheKey);
  });

  ttsInFlightMap.set(cacheKey, workPromise);
  return workPromise;
}

const FOLDER_GUIDE = `
Available Portal Folders & Views:
- folder-1 (folderId "१."): १. नेपालको संबिधान र मुलुकी ऐन (Constitution 2072, Muluki Criminal/Civil Codes)
- folder-2 (folderId "२."): २. ऐन (Land Measurement Act 2019, Land Act 2021, Land Use Act 2076, Malpot Act 2034)
- folder-3 (folderId "३."): ३. अध्यादेश (Ordinances 2083: Land-related Ordinance 2083-06-27, Forest Ordinance 2083-06-27)
- folder-4 (folderId "४."): ४. नियमावली (Ukhada Rules 2021, Survey Rules 2058, Land Use Rules 2079, Malpot Rules 2036)
- folder-5 (folderId "५."): ५. निर्देशिका (Land Administration Directive 2081, Gaublock Survey Directive 2077)
- folder-8 (folderId "८."): ८. अख्तियार दुरुपयोग अनुसन्धान आयोग (CIAA & Anti-Corruption Act 2059)
- folder-9 (folderId "९."): ९. भुमि समस्या समाधान समिति (Land Commission Formation Order, Land Distribution Procedure 2083, Lagat Directive, Identification Standards, Pending Work Procedure)
- folder-10 (folderId "१०."): १०. कानुनी संगालो (Historical Commission Orders)
- folder-11 (folderId "११."): ११. जोड्नु पर्ने कानुन (Unified Complementary Land & Purja Laws + AI Synthesis)
- folder-12 (folderId "१२."): १२. मालपोत नापी सम्बन्धि ऐन नियम निर्देशिका कार्यविधि
- folder-13 (folderId "१३."): १३. जिल्ला समिति पुर्जा बाँड्ने प्रक्रिया (Step-by-step Lalpurja workflow, Anusuchi-11 20-point checklist, Cross-law precedence, Schedule Matrix)
- all: मास्टर तालिका (All 10-column rows table)
- md-sync: MD + PDF सिंक (Markdown & PDF Synchronized Dual View)
- compare: तुलना दृश्य (Side-by-side comparison)
- upload: PDF थप्नुहोस् (Add PDF)
`.trim();

function findBestDocMatch(docs: VoiceDocHint[], query?: string): VoiceDocHint | undefined {
  if (!query || docs.length === 0) return undefined;
  const qNorm = normalizeSearchText(query);
  const qFold = foldNepaliPhonetic(qNorm);
  if (!qNorm) return undefined;

  const exact = docs.find(d => {
    const fn = normalizeSearchText(d.filename);
    return fn.includes(qNorm) || foldNepaliPhonetic(fn).includes(qFold);
  });
  if (exact) return exact;

  const parsedQuery = parseNaturalLegalQuery(query);
  const rawTokens = Array.from(
    new Set([
      ...qNorm.split(/\s+/).filter(t => t.length >= 2),
      ...parsedQuery.meaningfulTokens.filter(t => t.length >= 2),
    ])
  );
  const expandedTokens = rawTokens.map(tok => {
    const canon = /^[a-z]+$/i.test(tok) ? canonicalizeRomanToken(tok) : '';
    return Array.from(
      new Set([tok, foldNepaliPhonetic(tok), canon].filter(Boolean))
    );
  });

  let best: { doc: VoiceDocHint; score: number } | null = null;
  for (const d of docs) {
    const hayNorm = normalizeSearchText(`${d.filename} ${d.folderName}`);
    const hayFold = foldNepaliPhonetic(hayNorm);
    let score = 0;
    for (const alts of expandedTokens) {
      if (alts.some(a => a && (hayNorm.includes(a) || hayFold.includes(a)))) {
        score += 1;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { doc: d, score };
    }
  }
  return best?.doc;
}

export async function parseVoiceCommandWithGemini(
  req: VoiceCommandRequest
): Promise<VoiceCommandResponse> {
  const transcript = String(req.transcript || '').trim();
  if (!transcript) {
    throw new GeminiServiceError(400, 'Voice transcript is missing.');
  }

  const { userKey, hasUserKey, canUseServer } = resolveVoiceCredentials(
    req.userApiKey,
    req.allowServerKey
  );
  const attempts = hasUserKey
    ? getClientAttemptsForKey(userKey, req.preferredVertexai, req.preferredModel)
    : [];

  const ctx = req.activeContext || {};
  const availableDocs = Array.isArray(ctx.availableDocs) ? ctx.availableDocs : [];

  let activePdfTextSnippet = '';
  const openPdfPath = ctx.pdfPath || '';
  const openPageNum = parseInt(String(ctx.page || '1').replace(/[^0-9]/g, ''), 10) || 1;
  if (openPdfPath && !openPdfPath.startsWith('blob:')) {
    try {
      const extracted = await extractPdfPageTextForCompare(openPdfPath, openPageNum, 1);
      if (extracted?.text) {
        activePdfTextSnippet = extracted.text.slice(0, 3200);
      }
    } catch {
      // Non-fatal if PDF page text isn't extracted
    }
  }

  const docsSummaryList = availableDocs
    .slice(0, 45)
    .map(d => `- [${d.folderId}] ${d.filename}`)
    .join('\n');

  const prompt = `You are "कानुनी सहायक" (Legal Voice Assistant) for the Nepali Legal Portal.
Understand the user's voice command in EITHER Nepali OR English (or mixed Nepali-English) and execute the exact portal action or answer clearly.

User said: "${transcript}"
User Preferred Language Setting: "${req.preferredLanguage || 'ne'}"

Active Screen Context:
- Active Tab/Folder: ${ctx.activeTab || 'unknown'} (${ctx.activeFolderName || ''})
- PDF Viewer Open: ${ctx.pdfViewerOpen ? 'YES' : 'NO'}
- Active PDF Name: ${ctx.pdfName || ctx.mdSyncDoc || 'None'}
- Active PDF Path: ${openPdfPath || 'None'}
- Active Page: ${ctx.page || ctx.mdSyncPage || '1'}
- Active Section/Row Label: ${ctx.sectionLabel || 'None'}
${ctx.activeRowSummary ? `- Active Row/Dafa/Anusuchi Summary: ${ctx.activeRowSummary.slice(0, 1200)}` : ''}
${ctx.voiceMemory ? `\nPersistent User Voice Memory (previous turns & user preferences):\n${ctx.voiceMemory.slice(0, 1200)}\n` : ''}
${Array.isArray(ctx.matchedRowSnippets) && ctx.matchedRowSnippets.length > 0 ? `- Portal Search Snippets Relevant to Query:\n${ctx.matchedRowSnippets.slice(0, 6).join('\n')}` : ''}
${activePdfTextSnippet ? `\nExtracted Text of Currently Open PDF Page (${openPageNum}):\n"""\n${activePdfTextSnippet}\n"""\n` : ''}

${FOLDER_GUIDE}

Portal PDF Documents Index:
${docsSummaryList || '(No document list provided)'}

Determine the user's intent carefully:
1. "open_folder": User asks to go to a folder/tab (e.g., "folder 13 khol", "गो टु फोल्डर ३", "open constitution folder", "मास्टर तालिकामा जाऔँ", "open compare view", "MD sync खोल", "PDF थप्ने ठाउँ खोल"). Set params.folderTabId to one of ['folder-1','folder-2','folder-3','folder-4','folder-5','folder-8','folder-9','folder-10','folder-11','folder-12','folder-13','all','md-sync','compare','upload'].
2. "open_pdf": User wants to open a specific PDF (e.g., "संविधान PDF खोल", "Open Malpot Act", "लगत निर्देशिका पृष्ठ ३६ खोल"). Set params.pdfQuery to the closest matching filename keyword from the index and optional params.page.
3. "read_pdf": User wants the assistant to read aloud the currently open PDF page OR a named PDF/page (e.g., "यो PDF पढेर सुनाऊ", "Read this PDF page", "पेज ५ पढ्नुहोस्", "अध्यादेश पढ").
   - If activePdfTextSnippet or activeRowSummary is available for the currently open PDF and user wants current page read aloud, write a smooth, natural, easy-to-listen spoken version of the extracted page text in "spokenReply" (~3-6 crisp sentences / under 1200 chars so TTS reads it cleanly!). Also provide full clean readable text in "displayText".
   - If user asked to read a DIFFERENT PDF that isn't open yet, set params.pdfQuery and params.page so the frontend opens it AND server/client reads it.
4. "search_dafa": User asks to find or search any section/dhara/dafa/anusuchi/topic (e.g., "संविधान धारा २५ खोज", "Search section 52 kha of Land Act", "अनुसूची ११ खोज", "नागरिकता सम्बन्धी दफा खोज", "दफा ७ के हो देखाऊ"). Set params.sectionQuery to a clean search query suitable for the portal's QuickFinder search bar, and optional params.pdfQuery.
5. "open_summary": User asks for an AI PDF summary modal (e.g., "यो PDF को सारांश बनाऊ", "Summarize Constitution"). Set optional params.pdfQuery if they named a PDF.
6. "explain_current": User asks what the current screen/PDF/section/anusuchi means (e.g., "यो भनेको के हो?", "What does this mean?", "यसलाई सरल भाषामा बुझाइदेऊ"). Use activePdfTextSnippet, activeRowSummary, and activeContext to give a clear, accurate explanation!
7. "ask_question": General Nepali or English legal question (e.g., "अव्यस्थित बसोबासीलाई कति दस्तुर लाग्छ?", "तायल चेकको व्यवस्था कहाँ छ?", "What is the 2066 cutoff date for Lalpurja?"). Provide a clear, accurate answer in "spokenReply" (concise, fluent for voice TTS) and "displayText" (detailed, well-formatted).
8. "close_viewer": User says "close", "बन्द गर", "close PDF", "मोडल बन्द गर".

Language & Nepali Legal Voice Reading Rules:
- If User Preferred Language is 'ne', ALWAYS respond in fluent natural Nepali (Devanagari).
- If User Preferred Language is 'en', ALWAYS respond in fluent natural English.
- If 'auto', detect whether the user spoke Nepali (even if transcribed in Roman/English phonetics like "folder 13 kholnus" or "yo k ho" -> respond in fluent Nepali!) or pure English (respond in fluent English!).
- CRITICAL FOR "spokenReply":
  1) If the source document is the Constitution (नेपालको संविधान), ALWAYS address its sections as "धारा" (e.g., "धारा १ मा यस्तो लेखिएको छ..."), NEVER "दफा", and treat 1.1 / १.१ as "धारा १".
  2) For ALL other Acts/Rules/Ordinances/Directives/PDFs, ALWAYS address sections as "दफा" (e.g., "दफा १ मा यस्तो लेखिएको छ..."), and treat 1.1 / १.१ as "दफा १".
  3) When explaining or summarizing any section/दफा/धारा, include ALL saved उपदफा / उपधारा summaries provided in the context, once each without repeating them.
  4) NEVER include ".pdf" extensions, "(पृ. X)", or dates/years attached after PDF titles (like "२०७२-०६-०३", "२०८३-०६-२७", "२०७६-१०-२८") inside "spokenReply".
  5) NEVER repeat the same धारा, उपधारा, दफा, or उपदफा twice in "spokenReply" or "displayText"—state the section heading once and read each उपधारा / उपदफा only once.
  6) MULTI-DOCUMENT & FOLDER 10/11/12 RULE: Folder 10, 11, and 12 contain linked/combined copies of laws from primary folders. NEVER treat a duplicate copy in Folder 10/11/12 as a separate document or repeat it. When a legal provision/topic genuinely appears in 2 or 3 (or more) DISTINCT documents in the snippets, explicitly state how many documents contain it (e.g. "यो व्यवस्था मुख्यतया २ वटा दस्तावेजमा उल्लेख छ: पहिलो, ... को दफा ... र अनुसूची ... मा; दोस्रो, ... को दफा ... मा"), give a short 1-2 sentence summary of each document's provision, and prioritize recent ordinances/amendments first.`;

  const executeParse = async (
    ai: GoogleGenAI,
    model: string,
    thinkingLevel: ThinkingLevel
  ): Promise<VoiceCommandResponse> => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction:
          'You are कानुनी सहायक, a bilingual Nepali and English legal portal voice assistant. Be concise, accurate, and natural for spoken TTS.',
        thinkingConfig: { thinkingLevel },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            action: {
              type: Type.STRING,
              description:
                'One of read_pdf, search_dafa, open_folder, open_pdf, open_summary, explain_current, ask_question, close_viewer',
            },
            params: {
              type: Type.OBJECT,
              properties: {
                folderId: { type: Type.STRING },
                folderTabId: { type: Type.STRING },
                pdfQuery: { type: Type.STRING },
                sectionQuery: { type: Type.STRING },
                page: { type: Type.STRING },
                question: { type: Type.STRING },
                language: { type: Type.STRING },
              },
              required: ['language'],
            },
            spokenReply: {
              type: Type.STRING,
              description: 'Natural, fluent spoken response suitable for TTS (no markdown symbols).',
            },
            displayText: {
              type: Type.STRING,
              description: 'Clean readable explanation or transcript reply for screen display.',
            },
          },
          required: ['action', 'params', 'spokenReply', 'displayText'],
        },
      },
    });
    const raw = (response.text || '{}').trim();
    return JSON.parse(raw) as VoiceCommandResponse;
  };

  let bestErr: any = null;
  let parsed: VoiceCommandResponse | null = null;

  if (hasUserKey) {
    for (const attempt of attempts) {
      const ai = createUserGeminiClient(userKey, 20_000, attempt.vertexai);
      try {
        parsed = await executeParse(ai, attempt.model, attempt.thinkingLevel ?? ThinkingLevel.LOW);
        break;
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (!parsed && canUseServer) {
    for (const model of ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']) {
      try {
        parsed = await runWithGeminiKeyFailover(
          ai =>
            executeParse(
              ai,
              model,
              model === 'gemini-3.1-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW
            ),
          model,
          { timeoutMs: 14_000, budgetMs: 24_000 }
        );
        break;
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (!parsed) {
    if (bestErr instanceof GeminiServiceError) throw bestErr;
    const errParsed = parseApiErrorMessage(bestErr, { isExpressAqKey: userKey.startsWith('AQ.') });
    throw new GeminiServiceError(errParsed.status, errParsed.messageNe);
  }

  let matchedPdfPath = parsed.params?.pdfPath;
  let matchedPdfName = '';
  let matchedPage = parsed.params?.page;

  if (parsed.params?.pdfQuery && availableDocs.length > 0) {
    const docMatch = findBestDocMatch(availableDocs, parsed.params.pdfQuery);
    if (docMatch) {
      matchedPdfPath = docMatch.path;
      matchedPdfName = docMatch.filename;
      parsed.params.pdfPath = docMatch.path;
    }
  }

  if (
    parsed.action === 'read_pdf' &&
    matchedPdfPath &&
    matchedPdfPath !== openPdfPath &&
    !matchedPdfPath.startsWith('blob:')
  ) {
    const targetPg = parseInt(String(matchedPage || '1').replace(/[^0-9]/g, ''), 10) || 1;
    try {
      const extracted = await extractPdfPageTextForCompare(matchedPdfPath, targetPg, 1);
      if (extracted?.text) {
        const snippet = extracted.text.slice(0, 3000);
        const lang = parsed.params?.language === 'en' ? 'en' : 'ne';
        const readPrompt =
          lang === 'ne'
            ? `दस्तावेज "${matchedPdfName || matchedPdfPath}" को पृष्ठ ${targetPg} को तलको पाठलाई प्रष्ट, स्वाभाविक र सुन्न सजिलो नेपाली आवाजमा पढ्न मिल्ने गरी प्रस्तुत गर्नुहोस् (३ देखि ६ वाक्यमा मुख्य विषय वा वाचन):\n\n${snippet}`
            : `Present a clear, fluent spoken reading/summary of page ${targetPg} of "${matchedPdfName || matchedPdfPath}" in natural English (3 to 6 crisp sentences suitable for audio narration):\n\n${snippet}`;

        const readOut = await runVoiceWithUserKey(
          { userApiKey: req.userApiKey, preferredVertexai: req.preferredVertexai, allowServerKey: req.allowServerKey, timeoutMs: 16_000 },
          async ai => {
            const r = await ai.models.generateContent({
              model: 'gemini-3.1-flash-lite',
              contents: readPrompt,
              config: { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
            });
            return String(r.text || '').trim();
          }
        ).catch(() => '');
        if (readOut) {
          parsed.spokenReply = readOut;
          parsed.displayText = readOut;
        }
      }
    } catch {
      // Keep original spokenReply if page extraction fails
    }
  }

  const finalLang: 'ne' | 'en' = parsed.params?.language === 'en' ? 'en' : 'ne';
  const fallbackReply =
    finalLang === 'en'
      ? 'Your request has been processed.'
      : 'तपाईंको निर्देशन अनुसार काम गरिएको छ।';
  const safeDisplayText = String(parsed.displayText || parsed.spokenReply || fallbackReply).trim();
  const safeSpokenReply = String(parsed.spokenReply || parsed.displayText || fallbackReply).trim();

  return {
    ...parsed,
    params: {
      ...(parsed.params || { language: finalLang }),
      language: finalLang,
    },
    spokenReply: safeSpokenReply,
    displayText: safeDisplayText,
    matchedPdfPath,
    matchedPdfName,
    matchedPage,
  };
}

export async function runFolder11ResearchWithGemini(
  userApiKey?: string,
  existingPdfs: string[] = [],
  preferredModel?: string,
  preferredVertexai?: boolean,
  allowServerKey = false
): Promise<{
  summary: string;
  missingLaws: string[];
  harmonyTips: string[];
  groundingSources: GroundingSource[];
}> {
  const { userKey, hasUserKey, canUseServer } = resolveVoiceCredentials(userApiKey, allowServerKey);

  const prompt = `You are a senior legal researcher in Nepali Land Administration & Legislation.
Analyze Folder 11 ("११. जोड्नु पर्ने कानुन") which contains complementary laws, rules, ordinances, and directives for Lalpurja distribution and land commission workflows.
Existing PDFs in Folder 11: ${JSON.stringify(existingPdfs)}

Use Google Search Grounding to check latest Nepal Gazette notices, Nepal Law Commission updates, and Supreme Court rulings regarding land commission, landless dalits (भूमिहीन दलित), landless squatters (भूमिहीन सुकुम्बासी), and messy settlements (अव्यवस्थित बसोबासी).
Provide:
1. "summary": A thorough legal harmony summary in Nepali.
2. "missingLaws": List of missing Acts/Rules/Directives (e.g., भूमि सम्बन्धी नियमहरू २०२१, वन ऐन २०७६, राष्ट्रिय निकुञ्ज ऐन २०२९, गुठी संस्थान ऐन २०३३, स्थानीय सरकार सञ्चालन ऐन २०७४) that should be referenced or added.
3. "harmonyTips": Steps to ensure laws do not conflict when distributing Lalpurja.
4. "groundingSources": List of web sources used.`;

  const executeResearch = async (
    ai: GoogleGenAI,
    model: string,
    thinkingLevel?: ThinkingLevel
  ) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: 'You are a senior Nepali legal research expert.',
        tools: [{ googleSearch: {} }],
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            missingLaws: { type: Type.ARRAY, items: { type: Type.STRING } },
            harmonyTips: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['summary', 'missingLaws', 'harmonyTips'],
        },
      },
    });

    const raw = (response.text || '{}').trim();
    const parsed = JSON.parse(raw);
    const metadata = response?.candidates?.[0]?.groundingMetadata;
    const rawChunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
    const groundingSources: GroundingSource[] = [];
    const seen = new Set<string>();
    for (const chunk of rawChunks) {
      const uri = String(chunk?.web?.uri || '').trim();
      const title = String(chunk?.web?.title || '').trim();
      if (!uri || seen.has(uri)) continue;
      seen.add(uri);
      groundingSources.push({ uri, title: title || uri });
    }

    return {
      summary: parsed.summary || '',
      missingLaws: Array.isArray(parsed.missingLaws) ? parsed.missingLaws : [],
      harmonyTips: Array.isArray(parsed.harmonyTips) ? parsed.harmonyTips : [],
      groundingSources,
    };
  };

  let bestErr: any = null;
  if (hasUserKey) {
    const attempts = getClientAttemptsForKey(userKey, preferredVertexai, preferredModel);
    for (const attempt of attempts) {
      const ai = createUserGeminiClient(userKey, 24_000, attempt.vertexai);
      try {
        return await executeResearch(ai, attempt.model, attempt.thinkingLevel);
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (canUseServer) {
    for (const model of ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']) {
      try {
        return await runWithGeminiKeyFailover(
          ai =>
            executeResearch(
              ai,
              model,
              model === 'gemini-3.1-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW
            ),
          model,
          { timeoutMs: 22_000, budgetMs: 36_000 }
        );
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  const parsedErr = parseApiErrorMessage(bestErr, {
    isExpressAqKey: userKey.startsWith('AQ.'),
    useGoogleSearch: true,
  });
  throw new GeminiServiceError(parsedErr.status, parsedErr.messageNe);
}
