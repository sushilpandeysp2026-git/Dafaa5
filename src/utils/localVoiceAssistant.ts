import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import type {
  MatchedVoiceDocRef,
  VoiceActionPayload,
} from '../components/FloatingAiAssistantWidget';
import {
  buildRowSummarySearchText,
  canonicalizeRomanToken,
  consonantSkeleton,
  damerauDistanceBounded,
  foldNepaliPhonetic,
  nepaliWordsToDigits,
  normalizeSearchText,
  prepareLegalQuery,
  searchLegalRowsWithFallback,
  toAsciiDigits,
  transliterateDevaWordPair,
} from './legalSearch';
import {
  canonicalDedupDocKey,
  canonicalPdfKey,
  getDisplaySectionId,
  getDisplaySectionTitle,
  getLegalAuthorityRank,
  getPdfCandidateUrls,
  isAnusuchiRow,
  isLinkingCompendiumFolder,
  rowBelongsToFolder,
} from './urlUtils';
import {
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
  normalizeSectionLookupKey,
} from './summaryDocIds';
import {
  buildFocusedQuestionSpokenAndDisplay,
  buildSectionSpokenNepali,
  cleanPdfTitleForSpeech,
  cleanSpokenNepali,
  extractDefinitionClauses,
  extractPdfPublicationDate,
  formatBsDateForSpeech,
  isConstitutionDocument,
  selectPinpointUpdafasForQuestion,
} from './cleanSpokenNepali';
import {
  formatMultiPdfSpokenAnswer,
  matchTargetDocumentsInPortal,
  type LocalPortalAiAnswerItem,
} from './portalSmartSearch';
import {
  applyLearnedSynonymsToText,
  computeLearnedRuleDeltaForRow,
  getLearnedTargetPdfHintsForQuery,
} from './searchQualityEngine';
import {
  analyzeLegalQueryIntent,
  ROMAN_QUESTION_AND_LEGAL_MAP,
  transliterateRomanQuestionTokens,
  type AnalyzedLegalQuery,
} from './legalQueryIntent';
import {
  buildPdfVoiceIndexData,
  type PdfVoiceIndexEntry,
  type PdfVoiceIndexFile,
} from './pdfVoiceIndexBuilder';
import {
  clearStoredVoiceMemory,
  extractMemorySignalsFromTranscript,
  getStoredVoiceMemory,
  saveStoredVoiceMemory,
} from './voiceMemory';
import { ensurePdfDafaShardLoaded } from '../services/tursoSummaryStore';
import { querySemanticBrainHybrid } from './localSemanticBrain';
import {
  decomposeLongLegalQuery,
  detectNepaliLegalIntent,
  extractQuestionFocusedSentences,
  getCachedNepaliBm25Index,
  scoreNepaliBm25Query,
} from './nepaliLegalRanker';
import {
  detectSearchScope4Tier,
  filterDocsAndRowsByFolderIds,
  type SearchScopeDecision,
} from './nepaliPhoneticMatch';

export interface LocalPortalKnowledgeBase {
  allRows: LegalRow[];
  documents: DocumentSummary[];
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries: StoredPdfSummaryRecord[];
  activeContext?: Record<string, any>;
}

interface FolderAliasSpec {
  folderTabId: string;
  folderId: string;
  labelNe: string;
  labelEn: string;
  numbers: string[];
  keywords: string[];
}

const FOLDER_ALIASES: FolderAliasSpec[] = [
  {
    folderTabId: 'all',
    folderId: 'all',
    labelNe: 'सबै कानुनी दस्तावेज (मुख्य तालिका)',
    labelEn: 'All Legal Documents',
    numbers: [],
    keywords: ['सबै दस्तावेज', 'मुख्य पृष्ठ', 'मुख्य तालिका', 'home', 'all documents', 'all files'],
  },
  {
    folderTabId: 'folder-1',
    folderId: '१.',
    labelNe: '१. नेपालको संबिधान र मुलुकी ऐन',
    labelEn: 'Folder 1: Constitution & Muluki Codes',
    numbers: ['1', '१', 'पहिलो', 'एक'],
    keywords: ['संबिधान', 'संविधान', 'मुलुकी', 'constitution', 'muluki'],
  },
  {
    folderTabId: 'folder-2',
    folderId: '२.',
    labelNe: '२. ऐन',
    labelEn: 'Folder 2: Acts',
    numbers: ['2', '२', 'दोस्रो', 'दुई'],
    keywords: ['ऐन फोल्डर', 'acts folder'],
  },
  {
    folderTabId: 'folder-3',
    folderId: '३.',
    labelNe: '३. अध्यादेश',
    labelEn: 'Folder 3: Ordinances',
    numbers: ['3', '३', 'तेस्रो', 'तीन'],
    keywords: ['अध्यादेश', 'ordinance', 'ordinances'],
  },
  {
    folderTabId: 'folder-4',
    folderId: '४.',
    labelNe: '४. नियमावली',
    labelEn: 'Folder 4: Regulations',
    numbers: ['4', '४', 'चौथो', 'चार'],
    keywords: ['नियमावली फोल्डर', 'regulations folder'],
  },
  {
    folderTabId: 'folder-5',
    folderId: '५.',
    labelNe: '५. निर्देशिका',
    labelEn: 'Folder 5: Directives',
    numbers: ['5', '५', 'पाँचौ', 'पाच', 'पाँच'],
    keywords: ['निर्देशिका फोल्डर', 'directives folder', 'guidelines folder'],
  },
  {
    folderTabId: 'folder-8',
    folderId: '८.',
    labelNe: '८. अख्तियार दुरुपयोग अनुसन्धान आयोग',
    labelEn: 'Folder 8: CIAA',
    numbers: ['8', '८', 'आठौ', 'आठ'],
    keywords: ['अख्तियार', 'भ्रष्टाचार', 'ciaa'],
  },
  {
    folderTabId: 'folder-9',
    folderId: '९.',
    labelNe: '९. भुमि समस्या समाधान समिति',
    labelEn: 'Folder 9: Land Commission',
    numbers: ['9', '९', 'नवौ', 'नौ'],
    keywords: [
      'भुमि समस्या',
      'भूमि समस्या',
      'भूमि समस्या समाधान समिति',
      'भूमि आयोग',
      'भुमि आयोग',
      'समिति फोल्डर',
      'आयोग फोल्डर',
      'land commission',
    ],
  },
  {
    folderTabId: 'folder-10',
    folderId: '१०.',
    labelNe: '१०. कानुनी संगालो',
    labelEn: 'Folder 10: Legal Compendium',
    numbers: ['10', '१०', 'दशौ', 'दस', 'दश'],
    keywords: ['संगालो', 'सङ्गालो', 'कानुनी संगालो', 'sangalo'],
  },
  {
    folderTabId: 'folder-11',
    folderId: '११.',
    labelNe: '११. जोड्नु पर्ने कानुन',
    labelEn: 'Folder 11: Related Laws',
    numbers: ['11', '११', 'एघारौ', 'एघार'],
    keywords: ['जोड्नु पर्ने', 'जोड्नुपर्ने'],
  },
  {
    folderTabId: 'folder-12',
    folderId: '१२.',
    labelNe: '१२. मालपोत नापी सम्बन्धि ऐन नियम निर्देशिका कार्यविधि',
    labelEn: 'Folder 12: Malpot & Survey Laws',
    numbers: ['12', '१२', 'बाह्रौ', 'बाह्र'],
    keywords: ['मालपोत नापी', 'malpot napi'],
  },
  {
    folderTabId: 'folder-13',
    folderId: '१३.',
    labelNe: '१३. जिल्ला समिति पुर्जा बाँड्ने प्रक्रिया',
    labelEn: 'Folder 13: District Committee Land Certificate Process',
    numbers: ['13', '१३', 'तेह्रौ', 'तेह्र', 'तेर'],
    keywords: ['जिल्ला समिति', 'पुर्जा बाँड्ने', 'पुर्जा बाड्ने', 'पुर्जा वितरण', 'purja'],
  },
  {
    folderTabId: 'compare',
    folderId: 'compare',
    labelNe: 'संशोधन तुलना (Compare View)',
    labelEn: 'Compare View',
    numbers: [],
    keywords: ['तुलना', 'compare', 'संशोधन तुलना'],
  },
  {
    folderTabId: 'md-sync',
    folderId: 'md-sync',
    labelNe: 'MD + PDF सिङ्क दृश्य',
    labelEn: 'Markdown & PDF Sync',
    numbers: [],
    keywords: ['md sync', 'एमडी सिंक', 'सिङ्क'],
  },
];

export function isBrowserSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
}

export interface BrowserSpeechSession {
  stop: () => void;
  abort: () => void;
}

export function startBrowserSpeechRecognition(options: {
  preferredLang: 'ne' | 'en' | 'auto';
  silenceHoldMs?: number;
  maxDurationMs?: number;
  onStart?: () => void;
  onInterim?: (text: string) => void;
  onHoldCountdown?: (remainingSec: number, transcriptSoFar: string) => void;
  onFinal: (transcript: string) => void;
  onError: (message: string) => void;
}): BrowserSpeechSession {
  if (typeof window === 'undefined') {
    options.onError('यो डिभाइसमा आवाज पहिचान उपलब्ध छैन।');
    return { stop: () => {}, abort: () => {} };
  }

  const SpeechRecognitionCtor =
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

  if (!SpeechRecognitionCtor) {
    options.onError(
      'यस ब्राउजरमा सिधा आवाज पहिचान उपलब्ध छैन। कृपया Chrome/Android/Safari प्रयोग गर्नुहोस् वा तल प्रश्न टाइप गर्नुहोस्।'
    );
    return { stop: () => {}, abort: () => {} };
  }

  const holdMs = Math.max(1000, options.silenceHoldMs ?? 4500);
  const maxDurationMs = Math.max(15000, options.maxDurationMs ?? 60000);
  const sessionStartedAt = Date.now();
  let recognition: any = null;
  let stoppedManually = false;
  let aborted = false;
  let settled = false;
  let accumulatedTranscript = '';
  let latestSessionFinal = '';
  let latestInterim = '';
  let lastSpeechAt = 0;
  let holdIntervalId: number | null = null;
  let restartTimerId: number | null = null;
  let hasNotifiedStart = false;

  const clearTimers = () => {
    if (holdIntervalId !== null) {
      window.clearInterval(holdIntervalId);
      holdIntervalId = null;
    }
    if (restartTimerId !== null) {
      window.clearTimeout(restartTimerId);
      restartTimerId = null;
    }
  };

  const mergeTranscriptSegment = (acc: string, nextSeg: string): string => {
    const cleanAcc = acc.trim();
    const cleanNext = nextSeg.trim();
    if (!cleanNext) return cleanAcc;
    if (!cleanAcc) return cleanNext;
    if (cleanNext === cleanAcc || cleanAcc.endsWith(cleanNext)) return cleanAcc;
    if (cleanNext.startsWith(cleanAcc)) return cleanNext;
    return `${cleanAcc} ${cleanNext}`.replace(/\s+/g, ' ').trim();
  };

  const getBestCombinedTranscript = (): string => {
    const withFinals = mergeTranscriptSegment(accumulatedTranscript, latestSessionFinal);
    return mergeTranscriptSegment(withFinals, latestInterim);
  };

  const finishWithBestTranscript = () => {
    if (settled || aborted) return;
    settled = true;
    clearTimers();
    const combined = getBestCombinedTranscript();
    try {
      recognition?.abort();
    } catch {
      // ignore
    }
    if (combined) {
      options.onFinal(combined);
    } else {
      options.onError('आवाज सुनिएन। माइक थिचेर स्पष्ट बोल्नुहोस् वा तल टाइप गर्नुहोस्।');
    }
  };

  const startOrRefreshHoldWatcher = () => {
    if (holdMs <= 0 || settled || aborted) return;
    if (holdIntervalId !== null) {
      window.clearInterval(holdIntervalId);
    }
    holdIntervalId = window.setInterval(() => {
      if (settled || aborted) {
        clearTimers();
        return;
      }
      if (Date.now() - sessionStartedAt >= maxDurationMs) {
        finishWithBestTranscript();
        return;
      }
      const combined = getBestCombinedTranscript();
      if (!combined || !lastSpeechAt) return;
      const elapsed = Date.now() - lastSpeechAt;

      if (elapsed >= holdMs) {
        finishWithBestTranscript();
        return;
      }

      if (elapsed >= 900) {
        const remSec = Math.max(1, Math.ceil((holdMs - elapsed) / 1000));
        options.onHoldCountdown?.(remSec, combined);
      }
    }, 150);
  };

  let currentSessionLang: 'ne-NP' | 'en-US' =
    options.preferredLang === 'en' ? 'en-US' : 'ne-NP';
  let fallbackToEnglishTried = currentSessionLang === 'en-US';

  const startRecognitionSession = (langCode: 'ne-NP' | 'en-US') => {
    if (settled || aborted || stoppedManually) return;
    currentSessionLang = langCode;
    latestSessionFinal = '';
    latestInterim = '';
    const rec = new SpeechRecognitionCtor();
    recognition = rec;
    rec.lang = langCode;
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (!hasNotifiedStart) {
        hasNotifiedStart = true;
        options.onStart?.();
      }
    };

    rec.onresult = (event: any) => {
      if (settled || aborted) return;
      let interim = '';
      let finals = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = String(res?.[0]?.transcript || '').trim();
        if (!txt) continue;
        if (res.isFinal) {
          finals = mergeTranscriptSegment(finals, txt);
        } else {
          interim = mergeTranscriptSegment(interim, txt);
        }
      }
      if (finals) {
        latestSessionFinal = finals;
      }
      latestInterim = interim;
      const preview = getBestCombinedTranscript();
      if (preview) {
        lastSpeechAt = Date.now();
        options.onInterim?.(preview);
        startOrRefreshHoldWatcher();
      }
    };

    rec.onerror = (event: any) => {
      if (aborted || settled) return;
      const errCode = String(event?.error || '');
      const hasAnySpeech = Boolean(getBestCombinedTranscript());

      if (stoppedManually && hasAnySpeech) {
        finishWithBestTranscript();
        return;
      }

      // During long multi-sentence speech, Android/desktop browsers often emit transient no-speech/aborted
      // on brief breathing pauses; ignore if we still have accumulated text within the hold window.
      if (
        (errCode === 'no-speech' || errCode === 'aborted') &&
        hasAnySpeech &&
        lastSpeechAt > 0 &&
        Date.now() - lastSpeechAt < holdMs &&
        Date.now() - sessionStartedAt < maxDurationMs
      ) {
        return;
      }

      // Automatic en-US fallback if browser/device lacks ne-NP speech pack or auto-mode caught English
      const shouldFallbackToEnglish =
        !fallbackToEnglishTried &&
        currentSessionLang === 'ne-NP' &&
        !hasAnySpeech &&
        (errCode === 'language-not-supported' ||
          errCode === 'service-not-allowed' ||
          (errCode === 'no-speech' && options.preferredLang === 'auto'));

      if (shouldFallbackToEnglish) {
        fallbackToEnglishTried = true;
        clearTimers();
        try {
          rec?.abort();
        } catch {
          // ignore
        }
        try {
          startRecognitionSession('en-US');
          return;
        } catch {
          // continue to error reporting below
        }
      }

      clearTimers();
      settled = true;
      if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
        options.onError('कृपया ब्राउजरमा माइक्रोफोन अनुमति (Microphone Permission) दिनुहोस्।');
      } else if (errCode === 'no-speech') {
        options.onError('आवाज सुनिएन। पुनः माइक थिचेर नजिकबाट स्पष्ट बोल्नुहोस्।');
      } else if (errCode === 'audio-capture') {
        options.onError('मोबाइल वा कम्प्युटरको माइक्रोफोन भेटिएन।');
      } else if (errCode === 'network') {
        options.onError('ब्राउजर आवाज पहिचानमा इन्टरनेट समस्या आयो। कृपया तल टाइप गरेर पनि सोध्न सक्नुहुन्छ।');
      } else {
        options.onError('आवाज पहिचान हुन सकेन। पुनः प्रयास गर्नुहोस् वा तल प्रश्न टाइप गर्नुहोस्।');
      }
    };

    rec.onend = () => {
      if (settled || aborted) return;
      // Commit this recognition instance's speech into accumulatedTranscript before deciding next step
      accumulatedTranscript = getBestCombinedTranscript();
      latestSessionFinal = '';
      latestInterim = '';

      if (stoppedManually) {
        finishWithBestTranscript();
        return;
      }

      const elapsedSinceStart = Date.now() - sessionStartedAt;
      const elapsedSinceSpeech = lastSpeechAt > 0 ? Date.now() - lastSpeechAt : 0;

      // Seamlessly restart SpeechRecognition whenever browser cuts off prematurely during pause/breath
      if (
        accumulatedTranscript &&
        elapsedSinceSpeech < holdMs &&
        elapsedSinceStart < maxDurationMs
      ) {
        startOrRefreshHoldWatcher();
        if (restartTimerId !== null) window.clearTimeout(restartTimerId);
        restartTimerId = window.setTimeout(() => {
          restartTimerId = null;
          if (!settled && !aborted && !stoppedManually) {
            try {
              startRecognitionSession(currentSessionLang);
            } catch {
              // holdWatcher will finish gracefully when holdMs completes
            }
          }
        }, 65);
        return;
      }

      if (
        !accumulatedTranscript &&
        !fallbackToEnglishTried &&
        currentSessionLang === 'ne-NP' &&
        options.preferredLang === 'auto'
      ) {
        fallbackToEnglishTried = true;
        try {
          startRecognitionSession('en-US');
          return;
        } catch {
          // fall through
        }
      }

      finishWithBestTranscript();
    };

    rec.start();
  };

  try {
    startRecognitionSession(currentSessionLang);
  } catch {
    clearTimers();
    settled = true;
    options.onError('माइक्रोफोन सुरु गर्न सकिएन। कृपया तल प्रश्न टाइप गर्नुहोस्।');
  }

  return {
    stop: () => {
      stoppedManually = true;
      if (getBestCombinedTranscript()) {
        finishWithBestTranscript();
        return;
      }
      try {
        recognition?.stop();
      } catch {
        finishWithBestTranscript();
      }
    },
    abort: () => {
      aborted = true;
      settled = true;
      clearTimers();
      try {
        recognition?.abort();
      } catch {
        // ignore
      }
    },
  };
}

function detectQueryLanguage(transcript: string, preferred: 'ne' | 'en' | 'auto'): 'ne' | 'en' {
  if (preferred === 'en') return 'en';
  if (preferred === 'ne') return 'ne';
  const devMatches = (transcript || '').match(/[\u0900-\u097F]/g) || [];
  const latinMatches = (transcript || '').match(/[a-zA-Z]/g) || [];
  if (devMatches.length >= 2) return 'ne';
  if (latinMatches.length >= 4) return 'en';
  return 'ne';
}

function extractRequestedPage(transcript: string): string {
  const ascii = toAsciiDigits(transcript || '');
  const m = ascii.match(/(?:पृष्ठ|पेज|page|pg|p\.?)\s*(?:नं\.?|नम्बर|no\.?|number)?\s*([0-9]{1,4})/i);
  if (m && m[1]) return m[1];
  return '';
}

function matchFolderFromTranscript(transcript: string): FolderAliasSpec | null {
  const raw = (transcript || '').trim();
  const ascii = toAsciiDigits(raw).toLowerCase();
  const norm = normalizeSearchText(raw);

  // Explicit "folder N" / "फोल्डर N" or "N नम्बर फोल्डर"
  const explicitFolderMatch = ascii.match(
    /(?:folder|फोल्डर|फोलडर|tab|ट्याब)\s*(?:नं\.?|नम्बर|no\.?|number)?\s*([0-9]{1,2})/
  );
  if (explicitFolderMatch && explicitFolderMatch[1]) {
    const num = explicitFolderMatch[1];
    const found = FOLDER_ALIASES.find(f => f.numbers.includes(num));
    if (found) return found;
  }

  const numBeforeFolderMatch = ascii.match(
    /(?:^|\s)([0-9]{1,2})\s*(?:नं\.?|नम्बर|no\.?|number)?\s*(?:folder|फोल्डर|फोलडर)/
  );
  if (numBeforeFolderMatch && numBeforeFolderMatch[1]) {
    const num = numBeforeFolderMatch[1];
    const found = FOLDER_ALIASES.find(f => f.numbers.includes(num));
    if (found) return found;
  }

  // Ordinal folder words ("तेह्र नम्बर फोल्डर", "पहिलो फोल्डर")
  if (/(?:folder|फोल्डर|फोलडर)/i.test(raw)) {
    for (const f of FOLDER_ALIASES) {
      if (f.numbers.some(n => ascii.includes(n) || norm.includes(n))) {
        return f;
      }
    }
  }

  // Strong tab / unique folder keywords
  for (const f of FOLDER_ALIASES) {
    for (const kw of f.keywords) {
      if (norm.includes(normalizeSearchText(kw)) || ascii.includes(kw.toLowerCase())) {
        return f;
      }
    }
  }

  return null;
}

function docBelongsToFolderSpec(doc: DocumentSummary, folderSpec: FolderAliasSpec): boolean {
  if (!folderSpec.folderId || folderSpec.folderId === 'all') return true;
  const wantId = toAsciiDigits(folderSpec.folderId).replace(/\.+$/, '').trim();
  const docId = toAsciiDigits(doc.folderId || '').replace(/\.+$/, '').trim();
  const docFolderNum = toAsciiDigits(doc.folderName || '').match(/^([0-9]+)\./)?.[1] || '';
  if (docId && docId === wantId) return true;
  if (docFolderNum && docFolderNum === wantId) return true;
  const pathFolderNum = toAsciiDigits(doc.path || '').match(/^pdfs\/([0-9]+)\./)?.[1] || '';
  if (pathFolderNum && pathFolderNum === wantId) return true;
  return Boolean(folderSpec.labelNe && doc.folderName && doc.folderName.includes(folderSpec.labelNe));
}

function stripFolderScopePhrase(transcript: string, folderSpec: FolderAliasSpec): string {
  let out = toAsciiDigits(transcript || '');
  out = out.replace(
    /(?:folder|फोल्डर|फोलडर|tab|ट्याब)\s*(?:नं\.?|नम्बर|no\.?|number)?\s*\d{1,2}\s*(?:मा|भित्र|को|का|की|बाट)?/giu,
    ' '
  );
  out = out.replace(
    /\d{1,2}\s*(?:नं\.?|नम्बर|no\.?|number)?\s*(?:folder|फोल्डर|फोलडर)\s*(?:मा|भित्र|को|का|की|बाट)?/giu,
    ' '
  );
  for (const kw of folderSpec.keywords) {
    if (!kw) continue;
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${escaped}\\s*(?:मा|भित्र|को|का|की|बाट)?`, 'giu'), ' ');
  }
  out = out.replace(
    /(?:^|\s)(?:पहिलो|दोस्रो|तेस्रो|चौथो|पाँचौ|आठौ|नवौ|दशौ|एघारौ|बाह्रौ|तेह्रौ)\s*(?:नं\.?|नम्बर)?\s*(?:folder|फोल्डर|फोलडर)\s*(?:मा|भित्र|को|का|की|बाट)?/giu,
    ' '
  );
  return out
    .replace(/\b(?:खोल|खोल्नु|खोल्नुहोस्|खोलिदेऊ|देखाऊ|जाऊ|open|show|go to|switch|भित्र|मा|को|का|की|के|छ|छन्|हो|हुन्)\b/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPublicationDateQuestion(transcript: string): boolean {
  const s = (transcript || '').trim();
  if (!s) return false;
  return /(?:कहिले\s*(?:प्रकाशित|जारी|बनेको|आएको|लागु|लागू|संशोधन|प्रकाशन)|प्रकाशित\s*मिति|प्रकाशन\s*मिति|मिति\s*कहिले|राजपत्र\s*(?:मिति|कहिले)|काइले\s*प्रकाशित|kaile\s*prakashit|kahile\s*prakashit|prakashit\s*miti|when\s+(?:was\s+it\s+|is\s+it\s+)?(?:published|issued)|publication\s+date|issue\s+date)/i.test(
    s
  );
}

type LegalInstrumentType =
  | 'constitution'
  | 'code'
  | 'ordinance'
  | 'rules'
  | 'directive'
  | 'procedure'
  | 'standard'
  | 'circular'
  | 'order'
  | 'act';

export interface ExplicitSectionQuery {
  rawMatch: string;
  unitLabel: string;
  isAnusuchi: boolean;
  /** Hints 'rules' softly when user says "नियम ५" without saying "नियमावली" */
  impliesRules: boolean;
  /** Normalized section key e.g. "6", "6क", "185" */
  key: string;
  /** Parent section key if sub-clause was spoken e.g. "6(2)" -> "6" */
  baseKey: string;
  displayNum: string;
}

export interface TargetDocumentMatch {
  doc: DocumentSummary;
  score: number;
  confident: boolean;
  queryDocType: LegalInstrumentType | null;
  fileDocType: LegalInstrumentType | null;
  matchedCoreTokens: number;
  totalCoreTokens: number;
  residualTopicQuery: string;
}

const ROMAN_LEGAL_DOC_MAP: Record<string, string> = {
  jagga: 'जग्गा',
  jaga: 'जग्गा',
  napjanch: 'नापजाँच',
  naapjanch: 'नापजाँच',
  napjach: 'नापजाँच',
  napjaanch: 'नापजाँच',
  naapjaanch: 'नापजाँच',
  nap: 'नाप',
  naap: 'नाप',
  janch: 'जाँच',
  jaanch: 'जाँच',
  napi: 'नापी',
  naapi: 'नापी',
  ain: 'ऐन',
  aen: 'ऐन',
  act: 'ऐन',
  niyamawali: 'नियमावली',
  niyamavali: 'नियमावली',
  niyamauli: 'नियमावली',
  niyamharu: 'नियमहरु',
  niyam: 'नियम',
  ekaisau: 'एक्काइसौ',
  ekaishau: 'एक्काइसौ',
  ekais: 'एक्काइसौ',
  sansodhan: 'संशोधन',
  samsodhan: 'संशोधन',
  sansodan: 'संशोधन',
  dsndhidhan: 'संशोधन',
  dsndidan: 'संशोधन',
  panchau: 'पाँचौ',
  athau: 'आठौ',
  chautho: 'चौथौ',
  tesro: 'तेस्रो',
  dosro: 'दोस्रो',
  bhuupayog: 'भूउपयोग',
  bhupayog: 'भूउपयोग',
  ukhadā: 'उखडा',
  ukhada: 'उखडा',
  nijamati: 'निजामती',
  sewa: 'सेवा',
  rastriya: 'राष्ट्रिय',
  nikunja: 'निकुञ्ज',
  banyajantu: 'वन्यजन्तु',
  sthaniya: 'स्थानीय',
  sarkar: 'सरकार',
  sanchalan: 'संचालन',
  bhrastachar: 'भ्रष्टाचार',
  nibaran: 'निवारण',
  parichayapatra: 'परिचयपत्र',
  panjikaran: 'पञ्जीकरण',
  gathan: 'गठन',
  regulation: 'नियमावली',
  regulations: 'नियमावली',
  rules: 'नियमावली',
  rule: 'नियम',
  nirdeshika: 'निर्देशिका',
  directive: 'निर्देशिका',
  directives: 'निर्देशिका',
  guideline: 'निर्देशिका',
  guidelines: 'निर्देशिका',
  karyabidhi: 'कार्यविधि',
  karyavidhi: 'कार्यविधि',
  procedure: 'कार्यविधि',
  mapdanda: 'मापदण्ड',
  maapdanda: 'मापदण्ड',
  standard: 'मापदण्ड',
  paripatra: 'परिपत्र',
  circular: 'परिपत्र',
  aadesh: 'आदेश',
  adesh: 'आदेश',
  order: 'आदेश',
  adhyadesh: 'अध्यादेश',
  adhyades: 'अध्यादेश',
  ordinance: 'अध्यादेश',
  malpot: 'मालपोत',
  maalpot: 'मालपोत',
  bhumi: 'भूमि',
  bhoomi: 'भूमि',
  sambandhi: 'सम्बन्धी',
  sambandi: 'सम्बन्धी',
  sambidhan: 'संविधान',
  samvidhan: 'संविधान',
  constitution: 'संविधान',
  muluki: 'मुलुकी',
  aparadh: 'अपराध',
  apradh: 'अपराध',
  dewani: 'देवानी',
  diwani: 'देवानी',
  faujdari: 'फौजदारी',
  phaujdari: 'फौजदारी',
  sanhita: 'संहिता',
  samhita: 'संहिता',
  code: 'संहिता',
  guthi: 'गुठी',
  birta: 'बिर्ता',
  ban: 'वन',
  van: 'वन',
  forest: 'वन',
  prashasan: 'प्रशासन',
  prasasan: 'प्रशासन',
  naksa: 'नक्सा',
  sresta: 'स्रेस्ता',
  shresta: 'स्रेस्ता',
  shrestha: 'स्रेस्ता',
  gaunblock: 'गाउँब्लक',
  gaublock: 'गाउँब्लक',
  halsabik: 'हालसाविक',
  halsavik: 'हालसाविक',
  kittanapi: 'कित्तानापी',
  dafa: 'दफा',
  dapha: 'दफा',
  section: 'दफा',
  dhara: 'धारा',
  article: 'धारा',
  anusuchi: 'अनुसूची',
  schedule: 'अनुसूची',
  samiti: 'समिति',
  aayog: 'आयोग',
  ayog: 'आयोग',
  sukumbasi: 'सुकुम्बासी',
  sukumbaasi: 'सुकुम्बासी',
  bhumihin: 'भूमिहीन',
  samasya: 'समस्या',
  samadan: 'समाधान',
  nepal: 'नेपाल',
  nepalko: 'नेपालको',
  punah: 'पुनः',
  puna: 'पुनः',
  ko: 'को',
  ka: 'का',
  ki: 'की',
  ma: 'मा',
};

const ROMAN_SUFFIX_TO_DEVA: Record<string, string> = {
  a: 'क',
  k: 'क',
  ka: 'क',
  b: 'ख',
  kh: 'ख',
  kha: 'ख',
  c: 'ग',
  g: 'ग',
  ga: 'ग',
  d: 'घ',
  gh: 'घ',
  gha: 'घ',
  e: 'ङ',
  f: 'च',
  ch: 'च',
  cha: 'च',
  j: 'ज',
  ja: 'ज',
};

const INSTRUMENT_TYPE_TOKENS = new Set([
  'संविधान',
  'संबिधान',
  'संहिता',
  'अध्यादेश',
  'नियमावली',
  'नियमहरु',
  'नियमहरू',
  'नियम',
  'निर्देशिका',
  'कार्यविधि',
  'मापदण्ड',
  'परिपत्र',
  'आदेश',
  'ऐन',
]);

const GENERIC_TITLE_STOPWORDS = new Set([
  'नेपाल',
  'नेपालको',
  'सम्बन्धी',
  'सम्बन्धि',
  'तथा',
  'वा',
  'अथवा',
  'र',
  'को',
  'का',
  'की',
  'के',
  'मा',
  'बाट',
  'लाई',
  'ले',
  'छ',
  'छन्',
  'हो',
  'हुन्',
  'भनेको',
  'भन्ने',
  'बारे',
  'बारेमा',
  'गरी',
  'गर्न',
  'गर्ने',
  'मार्फत',
  'सेवा',
  'प्रवाह',
  'विधि',
  'संचालन',
  'सञ्चालन',
  'संगालो',
  'व्यवस्था',
  'प्रावधान',
  'कानुन',
  'कानून',
  'मन्त्रालय',
  'मन्त्रालयको',
  'तत्कालीन',
  'खोल',
  'खोल्नु',
  'खोल्नुहोस्',
  'खोलिदेऊ',
  'देखाऊ',
  'देखाउनुहोस्',
  'पढ',
  'पढेर',
  'पढिदेऊ',
  'सुनाऊ',
  'सुनाउनुहोस्',
  'भन',
  'भन्नुहोस्',
  'बताऊ',
  'बताउनुहोस्',
  'खोज',
  'खोजिदेऊ',
  'सारांश',
  'सरंश',
  'सार',
  'अनुसार',
  'अन्तर्गत',
  'भित्र',
  'कहाँ',
  'कुन',
  'कति',
  'कसरी',
  'किन',
  'कृपया',
  'यो',
  'त्यो',
  'pdf',
  'file',
  'open',
  'show',
  'read',
  'tell',
  'what',
  'where',
  'summary',
  'please',
  'in',
  'of',
  'the',
  'to',
  'and',
  'about',
]);

function transliterateRomanLegalQuery(raw: string): string {
  const withLearnedSynonyms = applyLearnedSynonymsToText(raw || '');
  return withLearnedSynonyms
    .split(/(\s+|[।,.;:!?()[\]{}/-]+)/)
    .map(part => {
      if (!/^[a-zA-Z]+$/.test(part)) return part;
      const lower = part.toLowerCase();
      if (ROMAN_LEGAL_DOC_MAP[lower]) return ROMAN_LEGAL_DOC_MAP[lower];
      if (ROMAN_QUESTION_AND_LEGAL_MAP[lower]) return ROMAN_QUESTION_AND_LEGAL_MAP[lower];
      // Strip common attached Nepali roman postpositions like "ainko", "jaggako", "naapjanchma"
      for (const suf of ['lai', 'bata', 'ko', 'ma', 'ka', 'ki', 'le']) {
        if (lower.length > suf.length + 2 && lower.endsWith(suf)) {
          const stem = lower.slice(0, -suf.length);
          const mappedStem = ROMAN_LEGAL_DOC_MAP[stem] || ROMAN_QUESTION_AND_LEGAL_MAP[stem];
          if (mappedStem) {
            const mappedSuf = ROMAN_LEGAL_DOC_MAP[suf] || ROMAN_QUESTION_AND_LEGAL_MAP[suf] || '';
            return `${mappedStem} ${mappedSuf}`.trim();
          }
        }
      }
      return part;
    })
    .join('');
}

function detectLegalInstrumentType(text: string): LegalInstrumentType | null {
  const withoutRealSections = stripSectionAndPageClauses(text || '');
  const norm = normalizeSearchText(transliterateRomanLegalQuery(withoutRealSections));
  if (!norm) return null;
  if (/(?:संविधान|संबिधान)/.test(norm)) return 'constitution';
  if (/संहिता/.test(norm)) return 'code';
  if (/अध्यादेश/.test(norm)) return 'ordinance';
  if (/(?:नियमावली|नियमहरु|नियमहरू)/.test(norm) || /(?:^|\s)नियम(?:\s|$)/.test(norm)) {
    return 'rules';
  }
  if (/निर्देशिका/.test(norm)) return 'directive';
  if (/(?:कार्यविधि|कार्य\s*संचालन\s*विधि|कार्यसञ्चालन\s*विधि)/.test(norm)) return 'procedure';
  if (/मापदण्ड/.test(norm)) return 'standard';
  if (/परिपत्र/.test(norm)) return 'circular';
  if (/आदेश/.test(norm)) return 'order';
  if (/(?:^|\s)ऐन(?:\s|$|[।,.;:])/.test(norm) || /ऐन/.test(norm)) return 'act';
  return null;
}

function detectDocInstrumentType(doc: DocumentSummary): LegalInstrumentType | null {
  // Always prefer the filename itself — Folder 12 contains all type keywords in its folder name.
  const cleanName = (doc.filename || '').replace(/\.pdf$/gi, '').replace(/\([^)]*\)/g, ' ');
  const fromFile = detectLegalInstrumentType(cleanName);
  if (fromFile) return fromFile;

  const folderId = toAsciiDigits(String(doc.folderId || doc.folderName || '')).trim();
  if (/^2\./.test(folderId)) return 'act';
  if (/^3\./.test(folderId)) return 'ordinance';
  if (/^4\./.test(folderId)) return 'rules';
  if (/^5\./.test(folderId)) return 'directive';
  return null;
}

function cleanDocumentBaseTitle(filename: string): string {
  return (filename || '')
    .replace(/(\.pdf)+$/gi, '')
    .replace(/^\s*[०-९0-9]+(?:\.[०-९0-9]+)*\.?\s*/u, '')
    .replace(/^\s*संगालो\s*[-–—]?\s*[०-९0-9]+\s*[-–—:]\s*/u, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/,\s*[०-९0-9]{4}\s*[-/.]\s*[०-९0-9]{1,2}\s*[-/.]\s*[०-९0-9]{1,2}.*$/u, '')
    .replace(/\s+[०-९0-9]{4}\s*[-/.]\s*[०-९0-9]{1,2}\s*[-/.]\s*[०-९0-9]{1,2}.*$/u, '')
    .replace(/[,।;:–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFourDigitYears(text: string): string[] {
  const ascii = toAsciiDigits(text || '');
  // Ignore full YYYY-MM-DD publication dates when extracting enactment years
  const withoutFullDates = ascii.replace(/\b(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ');
  const matches = withoutFullDates.match(/\b(?:19|20)\d{2}\b/g) || [];
  return Array.from(new Set(matches));
}

function stripNepaliCaseSuffix(tok: string): string {
  if (!tok || tok.length <= 3) return tok;
  if (/(?:बाट|लाई|सँग|संग)$/.test(tok) && tok.length > 5 && tok[tok.length - 4] !== '\u094D') {
    return tok.slice(0, -3);
  }
  if (/(?:को|का|की|मा|ले)$/.test(tok) && tok.length > 4 && tok[tok.length - 3] !== '\u094D') {
    return tok.slice(0, -2);
  }
  return tok;
}

function extractPostDocumentClause(mappedStrippedQuery: string): string {
  const m = (mappedStrippedQuery || '').match(
    /(?:संविधान|संबिधान|संहिता|अध्यादेश|नियमावली|नियमहरु|नियमहरू|निर्देशिका|कार्यविधि|मापदण्ड|परिपत्र|आदेश|ऐन)(?:\s+(?:19|20)\d{2})?\s*(?:मा|भित्र|अन्तर्गत|अनुसार|को|का|की|बारे|बारेमा)\s+(.+)$/u
  );
  if (!m || !m[1]) return '';
  const cleaned = m[1]
    .replace(/\b(?:के|छ|छन्|हो|हुन्|व्यवस्था|प्रावधान|भन|भन्नुहोस्|बताऊ|बताउनुहोस्|सुनाऊ|पढ|पढेर|खोल|देखाऊ|खोज|कहाँ|कुन|कति|कसरी)\b/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const toks = toCoreTitleTokens(cleaned);
  return toks.length > 0 ? cleaned : '';
}

function toCoreTitleTokens(text: string): string[] {
  const norm = normalizeSearchText(toAsciiDigits(text || ''));
  if (!norm) return [];
  return Array.from(
    new Set(
      norm
        .split(/\s+/)
        .map(t => stripNepaliCaseSuffix(t.trim()))
        .filter(t => t.length >= 2)
        .filter(t => !/^\d+$/.test(t))
        .filter(t => !INSTRUMENT_TYPE_TOKENS.has(t))
        .filter(t => !GENERIC_TITLE_STOPWORDS.has(t))
    )
  );
}

export function extractExplicitSectionQuery(transcript: string): ExplicitSectionQuery | null {
  const mapped = toAsciiDigits(nepaliWordsToDigits(transliterateRomanLegalQuery(transcript || '')));
  const re =
    /(?:को\s+|का\s+|की\s+|मा\s+)?(अनुसूची|अनुसुची|परिच्छेद|उपदफा|उपधारा|उपनियम|दफा|धारा|नियम|निर्देशन|बुँदा|बुंदा)\s*(?:नं\.?|नम्बर|न\.?)?\s*(\d{1,4})(?:\s*\(\s*(\d{1,3}|[क-हa-z])\s*\)|\s*([क-ह])(?![\u0900-\u097F])|\s*([a-z]{1,2})(?![a-z]))?/giu;

  for (const m of mapped.matchAll(re)) {
    if (!m[1] || !m[2]) continue;
    const rawUnit = m[1];
    const numPart = m[2];
    const parenSub = m[3] || '';
    const devaSuffix = m[4] || '';
    const romanSuffix = m[5] ? ROMAN_SUFFIX_TO_DEVA[m[5].toLowerCase()] || '' : '';

    // BS enactment years (e.g. "नियम २०२१", "ऐन २०१९") are NOT section numbers!
    const numVal = parseInt(numPart, 10);
    if (numVal >= 1950 && numVal <= 2150 && !parenSub && !devaSuffix && !romanSuffix) {
      continue;
    }

    const isAnusuchi = /अनुसूची|अनुसुची/.test(rawUnit);
    const impliesRules = rawUnit === 'नियम' || rawUnit === 'उपनियम';
    const unitLabel = isAnusuchi
      ? 'अनुसूची'
      : rawUnit === 'उपधारा'
      ? 'धारा'
      : rawUnit === 'उपदफा'
      ? 'दफा'
      : rawUnit === 'उपनियम'
      ? 'नियम'
      : rawUnit;

    const suffix = devaSuffix || romanSuffix;
    const baseKey = normalizeSectionLookupKey(numPart);
    const fullRaw = suffix ? `${numPart}${suffix}` : parenSub ? `${numPart}(${parenSub})` : numPart;
    const key = normalizeSectionLookupKey(suffix ? `${numPart}${suffix}` : numPart);
    const displayNum = toDevaDigits(fullRaw);

    return {
      rawMatch: m[0],
      unitLabel,
      isAnusuchi,
      impliesRules,
      key: key || baseKey,
      baseKey: baseKey || key,
      displayNum,
    };
  }

  // Fallback for reversed ordinal + unit (e.g. "पहिलो अनुसूची" -> "1 अनुसूची")
  const reversedOrdinalMatch = mapped.match(
    /(?:^|\s)(\d{1,3})\s*(?:नं\.?|नम्बर)?\s*(अनुसूची|अनुसुची)(?=$|[\s।,.;:!?])/iu
  );
  if (reversedOrdinalMatch && reversedOrdinalMatch[1]) {
    const numPart = reversedOrdinalMatch[1];
    const numVal = parseInt(numPart, 10);
    if (numVal > 0 && numVal < 1950) {
      const key = normalizeSectionLookupKey(numPart);
      return {
        rawMatch: reversedOrdinalMatch[0],
        unitLabel: 'अनुसूची',
        isAnusuchi: true,
        impliesRules: false,
        key,
        baseKey: key,
        displayNum: toDevaDigits(numPart),
      };
    }
  }

  return null;
}

function stripSectionAndPageClauses(text: string): string {
  const mapped = toAsciiDigits(nepaliWordsToDigits(transliterateRomanLegalQuery(text || '')));
  return mapped
    .replace(
      /(?:को\s+|का\s+|की\s+|मा\s+)?(?:अनुसूची|अनुसुची|परिच्छेद|उपदफा|उपधारा|उपनियम|दफा|धारा|नियम|निर्देशन|बुँदा|बुंदा)\s*(?:नं\.?|नम्बर|न\.?)?\s*(\d{1,4})(?:\s*\(\s*(\d{1,3}|[क-हa-z])\s*\)|\s*([क-ह])(?![\u0900-\u097F])|\s*([a-z]{1,2})(?![a-z]))?(?:\s*(?:को|का|की|मा|बारे|बारेमा|सम्बन्धी|के|छ|हो|सारांश|सुनाऊ|पढेर|पढ|भन|बताऊ|खोल|देखाऊ))*/giu,
      (full, numStr, parenSub, devaSuf, romSuf) => {
        const numVal = parseInt(numStr, 10);
        if (numVal >= 1950 && numVal <= 2150 && !parenSub && !devaSuf && !romSuf) {
          // Preserve BS enactment years like "नियम 2021" intact so title matching still detects them!
          return full;
        }
        return ' ';
      }
    )
    .replace(/(?:^|\s)\d{1,3}\s*(?:नं\.?|नम्बर)?\s*(?:अनुसूची|अनुसुची)(?:\s*(?:को|का|की|मा|देखाऊ|खोल))*/giu, ' ')
    .replace(/(?:पृष्ठ|पेज|page|pg)\s*(?:नं\.?|नम्बर|no\.?|number)?\s*\d{1,4}/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

let cachedVoiceIndexSig = '';
let cachedVoiceIndexObj: PdfVoiceIndexFile | null = null;
let cachedVoiceIndexMap = new Map<string, PdfVoiceIndexEntry>();

function getCachedVoiceIndexEntryMap(documents: DocumentSummary[]): {
  index: PdfVoiceIndexFile;
  byPath: Map<string, PdfVoiceIndexEntry>;
} {
  const sig = `${documents.length}|${documents[0]?.path || ''}|${documents[documents.length - 1]?.path || ''}`;
  if (!cachedVoiceIndexObj || cachedVoiceIndexSig !== sig) {
    const index = buildPdfVoiceIndexData(documents);
    const byPath = new Map<string, PdfVoiceIndexEntry>();
    for (const fg of index.folders) {
      for (const pdf of fg.pdfs) {
        byPath.set(pdf.path, pdf);
      }
    }
    cachedVoiceIndexSig = sig;
    cachedVoiceIndexObj = index;
    cachedVoiceIndexMap = byPath;
  }
  return { index: cachedVoiceIndexObj, byPath: cachedVoiceIndexMap };
}

function buildQueryRomanWordSet(rawText: string, mappedText: string): string[] {
  const words = new Set<string>();
  const addFrom = (txt: string) => {
    for (const w of normalizeSearchText(toAsciiDigits(txt)).split(/\s+/).filter(Boolean)) {
      if (/^\d+$/.test(w)) {
        words.add(w);
      } else if (/[\u0900-\u097f]/.test(w)) {
        const [f, s] = transliterateDevaWordPair(w);
        if (f && f.length >= 2) words.add(f);
        if (s && s.length >= 2) words.add(s);
      } else if (/^[a-z0-9]+$/i.test(w)) {
        words.add(canonicalizeRomanToken(w));
      }
    }
  };
  addFrom(rawText);
  addFrom(mappedText);
  return Array.from(words);
}

export function matchExplicitTargetDocument(
  query: string,
  documents: DocumentSummary[]
): TargetDocumentMatch | null {
  const rawQ = (query || '').trim();
  if (!rawQ || documents.length === 0) return null;

  const explicitSec = extractExplicitSectionQuery(rawQ);
  const strippedQ = stripSectionAndPageClauses(rawQ);
  const mappedQ = toAsciiDigits(transliterateRomanLegalQuery(strippedQ || rawQ));
  const qNorm = normalizeSearchText(mappedQ);
  const qFolded = foldNepaliPhonetic(qNorm);
  const qCompact = qFolded.replace(/\s+/g, '');

  const qRawNorm = normalizeSearchText(toAsciiDigits(transliterateRomanLegalQuery(rawQ)));
  const qRawFolded = foldNepaliPhonetic(qRawNorm);
  const queryDocType = detectLegalInstrumentType(strippedQ || rawQ);
  const softRulesHint = !queryDocType && Boolean(explicitSec?.impliesRules);
  const queryYears = extractFourDigitYears(strippedQ || rawQ);
  const queryCoreTokens = toCoreTitleTokens(mappedQ);
  const queryRomanWords = buildQueryRomanWordSet(strippedQ || rawQ, mappedQ);
  const queryRomanSet = new Set(queryRomanWords);

  // Also grab Roman canonical hints for any untransliterated English/Roman word
  const prepared = prepareLegalQuery(strippedQ || rawQ);
  const extraRomanTokens = prepared.parsed.docHintTokens.filter(t => /^[a-z]+$/i.test(t));

  if (
    !queryDocType &&
    queryCoreTokens.length === 0 &&
    extraRomanTokens.length === 0 &&
    queryYears.length === 0
  ) {
    return null;
  }

  const { byPath: voiceEntryByPath } = getCachedVoiceIndexEntryMap(documents);

  let best: TargetDocumentMatch | null = null;
  let secondDistinctScore = 0;
  let bestDedupKey = '';

  for (const doc of documents) {
    const voiceEntry = voiceEntryByPath.get(doc.path);
    const baseTitle = voiceEntry?.cleanTitle || cleanDocumentBaseTitle(doc.filename);
    const fileNorm = normalizeSearchText(toAsciiDigits(baseTitle));
    const fileFolded = foldNepaliPhonetic(fileNorm);
    const fileCompact = fileFolded.replace(/\s+/g, '');
    const fullFileYears = extractFourDigitYears(doc.filename);
    const enactmentYears = voiceEntry?.enactmentYears || extractFourDigitYears(baseTitle);
    const fileDocType = (voiceEntry?.instrumentType !== 'other'
      ? (voiceEntry?.instrumentType as LegalInstrumentType)
      : null) || detectDocInstrumentType(doc);
    const titleCoreTokens = toCoreTitleTokens(baseTitle);
    const titleCoreCompact = foldNepaliPhonetic(titleCoreTokens.join('')).replace(/\s+/g, '');
    const isLinking = isLinkingCompendiumFolder(doc.folderId || doc.folderName || doc.path);

    let score = 0;
    let uniqueHintHit = false;
    let amendmentHintHit = false;

    // 0. Folder-wise PDF Voice Index uniqueHints & distorted-name matching
    if (voiceEntry) {
      for (const hint of voiceEntry.uniqueHints || []) {
        const hintNorm = normalizeSearchText(toAsciiDigits(hint));
        if (!hintNorm || hintNorm.length < 4) continue;
        if (qNorm.includes(hintNorm) || qCompact.includes(hintNorm.replace(/\s+/g, ''))) {
          score += 310;
          uniqueHintHit = true;
          break;
        }
        const hintParts = hintNorm.split(/\s+/).filter(Boolean);
        const qNormWords = qNorm.split(/\s+/).filter(Boolean);
        const qFoldedWords = qFolded.split(/\s+/).filter(Boolean);
        if (
          hintParts.length >= 2 &&
          hintParts.every(hp => {
            if (/^[a-z0-9]+$/.test(hp)) return queryRomanSet.has(canonicalizeRomanToken(hp));
            const foldHp = foldNepaliPhonetic(hp);
            return (
              qNormWords.some(qw => qw === hp || (hp.length >= 5 && qw.includes(hp))) ||
              qFoldedWords.some(qw => qw === foldHp || (foldHp.length >= 5 && qw.includes(foldHp)))
            );
          })
        ) {
          score += 290;
          uniqueHintHit = true;
          break;
        }
      }

      // Fuzzy match slightly distorted Romanized PDF tokens (e.g. "ekaisau", "napjach", "bhumi")
      const entryRomanList = voiceEntry.romanTokens || [];
      let fuzzyRomanMatches = 0;
      for (const qrw of queryRomanWords) {
        if (qrw.length < 3 || /^\d+$/.test(qrw)) continue;
        const qSkel = consonantSkeleton(qrw);
        const maxD = qrw.length >= 7 ? 2 : 1;
        const matched = entryRomanList.some(er => {
          if (er === qrw) return true;
          if (qSkel.length >= 3 && consonantSkeleton(er) === qSkel) return true;
          return damerauDistanceBounded(qrw, er, maxD) <= maxD;
        });
        if (matched) fuzzyRomanMatches += 1;
      }
      if (fuzzyRomanMatches >= 2) {
        score += Math.min(180, fuzzyRomanMatches * 45);
      }

      // Disambiguate when user mentions bracketed amendment edition (e.g. "एक्काइसौ") without mixing it into speech!
      if (voiceEntry.amendmentNote) {
        const amendCore = toCoreTitleTokens(voiceEntry.amendmentNote);
        for (const ac of amendCore) {
          const acFold = foldNepaliPhonetic(ac);
          if (
            acFold.length >= 3 &&
            (qNorm.includes(ac) ||
              qFolded.includes(acFold) ||
              qRawNorm.includes(ac) ||
              qRawFolded.includes(acFold))
          ) {
            score += 95;
            amendmentHintHit = true;
          }
        }
      }
    }

    // 1. Exact/folded full base-title match (ignoring parenthetical amendment notes)
    const exactTitleMatch =
      (fileNorm.length >= 4 && qNorm.includes(fileNorm)) ||
      (fileFolded.length >= 4 && qFolded.includes(fileFolded)) ||
      (fileCompact.length >= 5 && qCompact.includes(fileCompact));
    if (exactTitleMatch) {
      score += 240;
    }

    // 2. Match substantive title tokens (handling joined vs spaced forms like "नापजाँच" vs "नाप जाँच")
    let matchedTitleTokenCount = 0;
    const matchedQueryTokenSet = new Set<string>();

    for (const tTok of titleCoreTokens) {
      const tf = foldNepaliPhonetic(tTok);
      const hitQ = queryCoreTokens.find(qt => {
        const qf = foldNepaliPhonetic(qt);
        return (
          qt === tTok ||
          (tf && qf && (qf === tf || (tf.length >= 3 && qf.includes(tf)) || (qf.length >= 3 && tf.includes(qf))))
        );
      });
      if (hitQ) {
        const qf = foldNepaliPhonetic(hitQ);
        matchedTitleTokenCount += 1;
        if (hitQ === tTok || qf === tf || Math.abs(qf.length - tf.length) <= 2) {
          matchedQueryTokenSet.add(hitQ);
        }
        score += 75;
      } else if (tf.length >= 4 && qCompact.includes(tf)) {
        matchedTitleTokenCount += 1;
        score += 65;
      }
    }

    // Mark any query token that was swallowed inside a compound title token (e.g. "नापजाँच" vs "नाप"+"जाँच")
    for (const qt of queryCoreTokens) {
      if (matchedQueryTokenSet.has(qt)) continue;
      const qf = foldNepaliPhonetic(qt);
      if (qf.length >= 2 && titleCoreCompact.includes(qf)) {
        matchedQueryTokenSet.add(qt);
        score += 25;
      }
    }

    for (const rt of extraRomanTokens) {
      const canon = canonicalizeRomanToken(rt);
      if (canon && fileFolded.includes(canon)) {
        score += 25;
      }
    }

    // Penalize long unrelated directive/sangalo titles when only 1 of many tokens matched
    const unmatchedTitleTokens = Math.max(0, titleCoreTokens.length - matchedTitleTokenCount);
    score -= unmatchedTitleTokens * 12;

    // 3. Legal instrument type lock ("ऐन" must beat "नियमावली", "निर्देशिका", "अध्यादेश", etc.)
    const docTypeMatches = Boolean(queryDocType && fileDocType && queryDocType === fileDocType);
    const docTypeConflicts = Boolean(queryDocType && fileDocType && queryDocType !== fileDocType);
    if (docTypeMatches) {
      score += 190;
    } else if (docTypeConflicts) {
      score -= 210;
    } else if (softRulesHint) {
      if (fileDocType === 'rules') score += 110;
      else if (fileDocType === 'act') score -= 45;
    }

    // Special case: Constitution spoken alone ("संविधान धारा १७")
    if (queryDocType === 'constitution' && fileDocType === 'constitution') {
      score += 180;
    }

    // 4. Enactment year matching ("२०१९" locks strictly to enactment year 2019)
    let exactEnactmentYearMatch = false;
    if (queryYears.length > 0) {
      if (queryYears.some(y => enactmentYears.includes(y))) {
        exactEnactmentYearMatch = true;
        score += 195;
      } else if (queryYears.some(y => fullFileYears.includes(y))) {
        score += 65;
      } else if (enactmentYears.length > 0) {
        score -= 180;
      }
    }

    // 5. Prefer primary folders (1–9, 13) over linking/compendium mirror folders (10, 11, 12)
    if (!isLinking) {
      score += 90;
    } else {
      score -= 40;
    }

    // Compute remaining topic tokens that are NOT part of the matched PDF title or its amendment note
    const amendTokensSet = new Set(
      voiceEntry?.amendmentNote ? toCoreTitleTokens(voiceEntry.amendmentNote) : []
    );
    const residualTokens = queryCoreTokens.filter(
      qt => !matchedQueryTokenSet.has(qt) && !amendTokensSet.has(qt)
    );
    const totalCore = titleCoreTokens.length;
    const coverage = totalCore > 0 ? matchedTitleTokenCount / totalCore : 0;

    const isConstitutionHit = queryDocType === 'constitution' && fileDocType === 'constitution';
    const isShortTypeYearHit = Boolean(docTypeMatches && exactEnactmentYearMatch);
    const hasCoreHit =
      matchedTitleTokenCount >= 1 || isConstitutionHit || uniqueHintHit || isShortTypeYearHit;
    if (!hasCoreHit) continue;

    const dedupKey = canonicalDedupDocKey(doc.filename || doc.path) || doc.path;
    const baseConfident =
      !docTypeConflicts &&
      (isConstitutionHit ||
        uniqueHintHit ||
        exactTitleMatch ||
        isShortTypeYearHit ||
        (docTypeMatches && matchedTitleTokenCount >= 1 && (coverage >= 0.5 || matchedTitleTokenCount >= 2)) ||
        (softRulesHint && fileDocType === 'rules' && matchedTitleTokenCount >= 1 && coverage >= 0.5) ||
        (amendmentHintHit && matchedTitleTokenCount >= 1) ||
        (exactEnactmentYearMatch && matchedTitleTokenCount >= 1 && coverage >= 0.4));

    const postDocClause = docTypeMatches ? extractPostDocumentClause(mappedQ) : '';
    const candidate: TargetDocumentMatch = {
      doc,
      score,
      confident: baseConfident,
      queryDocType,
      fileDocType,
      matchedCoreTokens: matchedTitleTokenCount,
      totalCoreTokens: totalCore,
      residualTopicQuery: (postDocClause || residualTokens.join(' ')).trim(),
    };

    if (!best || score > best.score) {
      if (best && bestDedupKey !== dedupKey && best.score > secondDistinctScore) {
        secondDistinctScore = best.score;
      }
      best = candidate;
      bestDedupKey = dedupKey;
    } else if (dedupKey !== bestDedupKey && score > secondDistinctScore) {
      secondDistinctScore = score;
    }
  }

  if (!best) return null;

  // Also allow confident match without explicit type word when >=2 core tokens cover >=65% of the title clearly
  if (
    !best.confident &&
    !best.queryDocType &&
    best.matchedCoreTokens >= 2 &&
    best.totalCoreTokens > 0 &&
    best.matchedCoreTokens / best.totalCoreTokens >= 0.65 &&
    best.score >= secondDistinctScore + 30
  ) {
    best = { ...best, confident: true };
  }

  return best;
}

function matchBestDocument(
  query: string,
  documents: DocumentSummary[]
): { doc: DocumentSummary; score: number } | null {
  const targeted = matchExplicitTargetDocument(query, documents);
  if (targeted && (targeted.confident || targeted.score >= 120)) {
    return { doc: targeted.doc, score: targeted.score };
  }

  const rawQ = (query || '').trim();
  if (!rawQ || documents.length === 0) return null;

  const qNorm = normalizeSearchText(toAsciiDigits(transliterateRomanLegalQuery(stripSectionAndPageClauses(rawQ))));
  const qFolded = foldNepaliPhonetic(qNorm);
  const rawTokens = toCoreTitleTokens(qNorm);

  let bestDoc: DocumentSummary | null = null;
  let bestScore = 0;

  for (const doc of documents) {
    const fileNorm = normalizeSearchText(cleanDocumentBaseTitle(doc.filename));
    const folderNorm = normalizeSearchText(doc.folderName);
    const subNorm = normalizeSearchText(doc.subfolderName || '');
    const fileFolded = foldNepaliPhonetic(fileNorm);
    const folderFolded = foldNepaliPhonetic(folderNorm);

    let score = 0;
    if (qNorm.length >= 3 && fileNorm.includes(qNorm)) score += 200;
    else if (qFolded.length >= 3 && fileFolded.includes(qFolded)) score += 160;

    for (const tok of rawTokens) {
      const fTok = foldNepaliPhonetic(tok);
      const rTok = /^[a-z]+$/i.test(tok) ? canonicalizeRomanToken(tok) : '';
      if (fileNorm.includes(tok) || (fTok && fileFolded.includes(fTok))) {
        score += 55;
      } else if (subNorm.includes(tok)) {
        score += 30;
      } else if (folderNorm.includes(tok) || (fTok && folderFolded.includes(fTok))) {
        score += 18;
      } else if (rTok && (fileFolded.includes(rTok) || folderFolded.includes(rTok))) {
        score += 15;
      }
    }

    if (!isLinkingCompendiumFolder(doc.folderId || doc.folderName || doc.path) && score > 0) {
      score += 35;
    }

    if (score > bestScore) {
      bestScore = score;
      bestDoc = doc;
    }
  }

  return bestDoc && bestScore >= 40 ? { doc: bestDoc, score: bestScore } : null;
}

async function loadPdfShardFast(
  pdfPathOrName: string,
  timeoutMs = 1500
): Promise<StoredDafaSummaryRecord[]> {
  return Promise.race([
    ensurePdfDafaShardLoaded(pdfPathOrName).catch(() => [] as StoredDafaSummaryRecord[]),
    new Promise<StoredDafaSummaryRecord[]>(resolve =>
      setTimeout(() => resolve([]), timeoutMs)
    ),
  ]);
}

async function resolveLockedDocumentRowsAndSummaries(
  targetDoc: DocumentSummary,
  kb: LocalPortalKnowledgeBase
): Promise<{
  docRows: LegalRow[];
  dafaMap: Map<string, StoredDafaSummaryRecord>;
  canonicalIdx: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>>;
}> {
  const targetPath = targetDoc.path;
  const targetPdfKey = canonicalPdfKey(targetDoc.path || targetDoc.filename);
  const targetDedupKey = canonicalDedupDocKey(targetDoc.filename || targetDoc.path);

  const exactPathRows: LegalRow[] = [];
  const sameLawRows: LegalRow[] = [];
  for (const r of kb.allRows || []) {
    if (r.pdf_path === targetPath) {
      exactPathRows.push(r);
    } else if (
      (targetPdfKey && canonicalPdfKey(r.pdf_name || r.pdf_path) === targetPdfKey) ||
      (targetDedupKey && canonicalDedupDocKey(r.pdf_name || r.pdf_path) === targetDedupKey)
    ) {
      sameLawRows.push(r);
    }
  }

  // Prefer the exact locked folder's PDF rows; deduplicate fallback mirror rows by section key
  const docRows = exactPathRows.length > 0 ? exactPathRows : [];
  if (docRows.length === 0 && sameLawRows.length > 0) {
    const seenSec = new Set<string>();
    for (const r of sameLawRows) {
      const k = `${isAnusuchiRow(r) ? 'A' : 'S'}:${normalizeSectionLookupKey(
        getDisplaySectionId(r) || r.section_id || r.anusuchi_id || ''
      )}:${r.title_page || ''}`;
      if (!seenSec.has(k)) {
        seenSec.add(k);
        docRows.push(r);
      }
    }
  }

  let dafaMap = kb.cachedDafaMap;
  let canonicalIdx = getCachedCanonicalDafaLookupIndex(dafaMap);

  // On-demand shard hydrate if this locked PDF's dafa summaries haven't loaded yet
  const hydratedSampleCount = docRows
    .slice(0, 10)
    .filter(r =>
      Boolean(findBestDafaRecordForRow(r, dafaMap, canonicalIdx) || dafaMap.get(buildDafaSummaryDocId(r)))
    ).length;
  if (hydratedSampleCount < Math.min(3, docRows.length) && typeof fetch === 'function') {
    try {
      const shardRecords = await loadPdfShardFast(targetDoc.path || targetDoc.filename);
      if (Array.isArray(shardRecords) && shardRecords.length > 0) {
        const merged = new Map(dafaMap);
        for (const rec of shardRecords) {
          if (rec?.docId && !merged.has(rec.docId)) {
            merged.set(rec.docId, rec);
          }
        }
        dafaMap = merged;
        canonicalIdx = getCachedCanonicalDafaLookupIndex(dafaMap);
      }
    } catch {
      // Offline or non-browser environment: continue smoothly with already-cached map
    }
  }

  return { docRows, dafaMap, canonicalIdx };
}

function findExactSectionInLockedDoc(
  explicitSec: ExplicitSectionQuery,
  targetDoc: DocumentSummary,
  docRows: LegalRow[],
  dafaMap: Map<string, StoredDafaSummaryRecord>,
  canonicalIdx: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>>
): { row?: LegalRow; rec?: StoredDafaSummaryRecord } | null {
  const keysToTry =
    explicitSec.key && explicitSec.key !== explicitSec.baseKey
      ? [explicitSec.key, explicitSec.baseKey]
      : [explicitSec.key];

  for (const wantKey of keysToTry) {
    if (!wantKey) continue;
    const matchesRow = (r: LegalRow, strictAnusuchi: boolean): boolean => {
      if (strictAnusuchi && isAnusuchiRow(r) !== explicitSec.isAnusuchi) return false;
      const candidates = isAnusuchiRow(r)
        ? [r.anusuchi_id, getDisplaySectionId(r), r.section_id]
        : [getDisplaySectionId(r), r.section_id, r.anusuchi_id];
      return candidates.some(c => {
        const nk = normalizeSectionLookupKey(String(c || ''));
        return nk !== '' && nk === wantKey;
      });
    };

    const row =
      docRows.find(r => matchesRow(r, true)) || docRows.find(r => matchesRow(r, false));
    if (row) {
      const rec =
        findBestDafaRecordForRow(row, dafaMap, canonicalIdx) ||
        dafaMap.get(buildDafaSummaryDocId(row));
      return { row, rec };
    }

    // Fallback: direct lookup inside the locked PDF's cached/hydrated dafa summary shard
    const targetPdfKey = canonicalPdfKey(targetDoc.path || targetDoc.filename);
    const targetDedupKey = canonicalDedupDocKey(targetDoc.filename || targetDoc.path);
    for (const rec of dafaMap.values()) {
      const sameDoc =
        rec.pdfPath === targetDoc.path ||
        (targetPdfKey && canonicalPdfKey(rec.pdfName || rec.pdfPath) === targetPdfKey) ||
        (targetDedupKey && canonicalDedupDocKey(rec.pdfName || rec.pdfPath) === targetDedupKey);
      if (!sameDoc) continue;
      const recKey = normalizeSectionLookupKey(String(rec.sectionId || ''));
      if (recKey && recKey === wantKey) {
        return { rec };
      }
    }
  }

  return null;
}

function searchTopicInsideLockedDoc(
  topicQuery: string,
  docRows: LegalRow[],
  dafaMap: Map<string, StoredDafaSummaryRecord>,
  canonicalIdx: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>>,
  limit = 4
): Array<{ row: LegalRow; rec?: StoredDafaSummaryRecord; score: number }> {
  const cleanTopic = (topicQuery || '').trim();
  if (!cleanTopic || docRows.length === 0) return [];

  const getRec = (r: LegalRow) =>
    findBestDafaRecordForRow(r, dafaMap, canonicalIdx) || dafaMap.get(buildDafaSummaryDocId(r));

  const { scored } = searchLegalRowsWithFallback(docRows, cleanTopic, getRec);
  const bySec = new Map<string, { row: LegalRow; rec?: StoredDafaSummaryRecord; score: number }>();

  for (const item of scored) {
    const k = `${isAnusuchiRow(item.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
      getDisplaySectionId(item.row) || item.row.section_id || item.row.anusuchi_id || ''
    )}`;
    const prev = bySec.get(k);
    if (!prev || item.score > prev.score) {
      bySec.set(k, { row: item.row, rec: getRec(item.row), score: item.score });
    }
  }

  // Enrich / rescue inside the locked PDF using morphological stemmer + BM25 + intent ranker
  if (docRows.length > 0) {
    const lockedBm25 = scoreNepaliBm25Query(
      getCachedNepaliBm25Index(docRows, dafaMap),
      cleanTopic,
      { topK: Math.max(limit * 2, 6), intentAnalysis: detectNepaliLegalIntent(cleanTopic) }
    );
    for (const bHit of lockedBm25) {
      const k = `${isAnusuchiRow(bHit.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
        getDisplaySectionId(bHit.row) || bHit.row.section_id || bHit.row.anusuchi_id || ''
      )}`;
      const prev = bySec.get(k);
      const bmScore = Math.round(bHit.score * 190);
      if (!prev) {
        if (bHit.score >= 0.30) {
          bySec.set(k, { row: bHit.row, rec: getRec(bHit.row), score: bmScore });
        }
      } else {
        prev.score += Math.round(bHit.score * 90);
      }
    }
  }

  // Also check raw summary text inside the locked PDF if results remain empty
  if (bySec.size === 0) {
    const topicNorm = normalizeSearchText(toAsciiDigits(cleanTopic));
    const topicFolded = foldNepaliPhonetic(topicNorm);
    const topicTokens = toCoreTitleTokens(cleanTopic);
    for (const row of docRows) {
      const rec = getRec(row);
      const blob = normalizeSearchText(
        `${getDisplaySectionTitle(row)} ${row.title_name || ''} ${row.anusuchi_title || ''} ${
          rec ? buildRowSummarySearchText(rec) : ''
        }`
      );
      const blobFolded = foldNepaliPhonetic(blob);
      let s = 0;
      if (topicNorm.length >= 3 && blob.includes(topicNorm)) s += 100;
      else if (topicFolded.length >= 3 && blobFolded.includes(topicFolded)) s += 80;
      for (const tok of topicTokens) {
        const ft = foldNepaliPhonetic(tok);
        if (blob.includes(tok) || (ft && blobFolded.includes(ft))) s += 30;
      }
      if (s >= 30) {
        const k = `${isAnusuchiRow(row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
          getDisplaySectionId(row) || row.section_id || row.anusuchi_id || ''
        )}`;
        const prev = bySec.get(k);
        if (!prev || s > prev.score) {
          bySec.set(k, { row, rec, score: s });
        }
      }
    }
  }

  return Array.from(bySec.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function formatSingleSectionMarkdownLine(row: LegalRow, rec?: StoredDafaSummaryRecord): string {
  const pg = row.title_page || row.anusuchi_print_page || '1';
  const lbl = formatRowLabel(row);
  const sum = rec?.summaryNepali?.trim() || '';
  const upSummary = rec?.updafaSummary?.trim() || '';
  const upItemsText =
    Array.isArray(rec?.updafaItems) && rec.updafaItems.length > 0
      ? rec.updafaItems
          .map(u => `  - ${u.label || ''} ${u.title ? `(${u.title})` : ''}: ${u.summaryNepali || ''}`)
          .join('\n')
      : '';
  return `• *${lbl}* (पृ. ${pg})${sum ? `\n  ${sum}` : ''}${
    upSummary && !upItemsText ? `\n  ${upSummary}` : ''
  }${upItemsText ? `\n${upItemsText}` : ''}`;
}

function findPdfSummaryRecord(
  pdfPath: string,
  pdfName: string,
  cachedPdfSummaries: StoredPdfSummaryRecord[]
): StoredPdfSummaryRecord | undefined {
  if (!cachedPdfSummaries || cachedPdfSummaries.length === 0) return undefined;
  const targetKey = canonicalPdfKey(pdfPath || pdfName);
  return (
    cachedPdfSummaries.find(s => s.pdfPath === pdfPath) ||
    cachedPdfSummaries.find(s => targetKey && canonicalPdfKey(s.pdfPath || s.pdfName) === targetKey)
  );
}

async function extractPdfPageTextClientOrServer(pdfPath: string, pageNum: number): Promise<string> {
  if (!pdfPath) return '';

  // 1. Try local Express route first (instant when server.ts is active)
  try {
    const resp = await fetch(
      `/api/pdf-page-text?path=${encodeURIComponent(pdfPath)}&page=${encodeURIComponent(String(pageNum))}&span=1`
    );
    const contentType = resp.headers.get('content-type') || '';
    if (resp.ok && contentType.includes('application/json')) {
      const data = await resp.json();
      const extracted = String(data?.text || '').replace(/\s+/g, ' ').trim();
      if (extracted.length > 30) {
        return extracted;
      }
    }
  } catch {
    // Fallback to browser-side pdfjs extraction below
  }

  // 2. Fallback: browser-side pdfjs-dist extraction (works on Vercel static CDN with 0 server cost)
  try {
    const pdfjsLib = await import('pdfjs-dist');
    const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    if (workerMod?.default) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    }
    const candidates = getPdfCandidateUrls(pdfPath);
    for (const url of candidates.slice(0, 2)) {
      try {
        const loadingTask = pdfjsLib.getDocument({
          url,
          disableAutoFetch: true,
          disableStream: false,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
        });
        const pdfDoc = await loadingTask.promise;
        const safePage = Math.max(1, Math.min(pageNum, pdfDoc.numPages || 1));
        const page = await pdfDoc.getPage(safePage);
        const content = await page.getTextContent();
        const text = (content.items || [])
          .map((it: any) => (typeof it?.str === 'string' ? it.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        await loadingTask.destroy().catch(() => {});
        if (text.length > 25) {
          return text;
        }
      } catch {
        // try next candidate URL
      }
    }
  } catch {
    // non-fatal; caller falls back to portal summaries/rows
  }

  return '';
}

const DEVA_DIGITS_MAP = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

function toDevaDigits(val: number | string): string {
  return String(val).replace(/\d/g, d => DEVA_DIGITS_MAP[Number(d)] || d);
}

const NEPALI_ORDINALS = ['पहिलो', 'दोस्रो', 'तेस्रो', 'चौथो', 'पाँचौँ', 'छैटौँ'];

function joinNepaliList(items: string[]): string {
  const clean = items.map(s => s.trim()).filter(Boolean);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} र ${clean[1]}`;
  return `${clean.slice(0, -1).join(', ')} र ${clean[clean.length - 1]}`;
}

export interface GroupedPortalSectionHit {
  row: LegalRow;
  score: number;
  matchedKeywordCount: number;
  rec?: StoredDafaSummaryRecord;
}

export interface GroupedPortalDocMatch {
  canonKey: string;
  pdfPath: string;
  pdfName: string;
  cleanTitle: string;
  folderName: string;
  isConstitution: boolean;
  isFromLinkingFolder: boolean;
  authorityRank: number;
  bestScore: number;
  bestMatchedKeywords: number;
  sections: GroupedPortalSectionHit[];
  pdfSummary?: StoredPdfSummaryRecord;
}

function formatSectionUnitShort(row: LegalRow): string {
  const isAnu = isAnusuchiRow(row);
  const isConst = isConstitutionDocument({
    pdfName: row.pdf_name,
    pdfPath: row.pdf_path,
    folderName: row.folder_name,
    recordType: row.type,
  });
  if (isAnu) {
    const rawAnu = toDevaDigits((row.anusuchi_id || '').trim());
    if (/अनुसूची/i.test(rawAnu)) return rawAnu.replace(/[-–.]+$/g, '').trim();
    return rawAnu ? `अनुसूची ${rawAnu.replace(/[.]+$/g, '')}` : 'अनुसूची';
  }
  const secUnit = isConst ? 'धारा' : row.type || 'दफा';
  const rawId = getDisplaySectionId(row) || row.section_id || '';
  const cleanId = toDevaDigits(rawId.replace(/\.+$/g, '').trim());
  return cleanId ? `${secUnit} ${cleanId}` : secUnit;
}

function extractShortSpokenEssence(
  row: LegalRow,
  rec: StoredDafaSummaryRecord | undefined,
  cleanTitle: string,
  isConst: boolean,
  maxChars = 210
): string {
  const rawCandidates = [
    rec?.summaryNepali,
    Array.isArray(rec?.updafaItems) && rec.updafaItems.length > 0
      ? rec.updafaItems[0]?.summaryNepali
      : '',
    Array.isArray(rec?.keyObligations) && rec.keyObligations.length > 0
      ? rec.keyObligations.slice(0, 2).join('। ')
      : '',
  ]
    .map(v => String(v || '').trim())
    .filter(Boolean);

  let bestClean = '';
  if (rawCandidates.length > 0) {
    bestClean = cleanSpokenNepali(rawCandidates[0], { isConstitution: isConst });
  }
  if (!bestClean) {
    const title = (getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || '').trim();
    return cleanSpokenNepali(
      title ? `${title} सम्बन्धी व्यवस्था उल्लेख छ।` : `${cleanTitle} मा सम्बन्धित व्यवस्था उल्लेख छ।`,
      { isConstitution: isConst }
    );
  }

  // Keep 1–2 concise sentences under maxChars so multi-document summaries remain crisp and fast
  const sentences = bestClean
    .split(/(?<=।)\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return bestClean.slice(0, maxChars);

  let out = sentences[0];
  if (out.length > maxChars) {
    const cut = out.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    out = `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/[,\s।]+$/, '')} ।`;
  } else if (sentences.length > 1 && out.length + sentences[1].length + 2 <= maxChars) {
    out = `${out} ${sentences[1]}`;
  }
  return out;
}

/**
 * Groups matching rows & PDF summaries by canonical PDF document, suppresses repeated Folder 10/11/12
 * copies whenever a primary folder (1–9, 13) holds the same law, deduplicates sections inside each PDF,
 * and ranks by relevance + legal authority (ordinances/amendments prioritized on close ties).
 */
export function groupPortalSearchMatchesByDocument(
  query: string,
  kb: LocalPortalKnowledgeBase,
  maxDocs = 6
): {
  docGroups: GroupedPortalDocMatch[];
  matchedPdfSummaries: StoredPdfSummaryRecord[];
  usedPhoneticFallback: boolean;
} {
  const clean = (query || '').trim();
  if (!clean) {
    return { docGroups: [], matchedPdfSummaries: [], usedPhoneticFallback: false };
  }
  const searchQueryText = transliterateRomanQuestionTokens(clean) || clean;

  const canonicalIdx = getCachedCanonicalDafaLookupIndex(kb.cachedDafaMap);
  const primaryDocByKey = new Map<string, DocumentSummary>();
  const anyDocByKey = new Map<string, DocumentSummary>();

  for (const d of kb.documents || []) {
    const key = canonicalDedupDocKey(d.filename || d.path);
    if (!key) continue;
    const isLink = isLinkingCompendiumFolder(d.folderId || d.folderName || d.path);
    if (!isLink && !primaryDocByKey.has(key)) {
      primaryDocByKey.set(key, d);
    }
    if (!anyDocByKey.has(key) || !isLink) {
      anyDocByKey.set(key, d);
    }
  }

  const { scored, usedPhoneticFallback } = searchLegalRowsWithFallback(
    kb.allRows,
    searchQueryText,
    row => findBestDafaRecordForRow(row, kb.cachedDafaMap, canonicalIdx) || kb.cachedDafaMap.get(buildDafaSummaryDocId(row))
  );

  // Also index PDF-level summary matches by canonical document key
  const qNorm = normalizeSearchText(searchQueryText);
  const qTokens = qNorm.split(/\s+/).filter(t => t.length >= 2);
  const pdfSummaryByKey = new Map<string, { rec: StoredPdfSummaryRecord; score: number }>();

  for (const ps of kb.cachedPdfSummaries || []) {
    const psKey = canonicalDedupDocKey(ps.pdfName || ps.pdfPath);
    if (!psKey) continue;
    const blob = normalizeSearchText(
      [
        ps.documentTitle,
        ps.pdfName,
        ps.overview,
        ...(ps.keyPoints || []),
        ...(ps.importantSections || []).map(s => `${s.reference} ${s.title} ${s.summary}`),
      ].join(' ')
    );
    const blobFolded = foldNepaliPhonetic(blob);
    let score = 0;
    if (qNorm.length >= 4 && blob.includes(qNorm)) score += 90;
    for (const t of qTokens) {
      const ft = foldNepaliPhonetic(t);
      if (blob.includes(t) || (ft && blobFolded.includes(ft))) {
        score += 20;
      }
    }
    if (score >= 40) {
      const prev = pdfSummaryByKey.get(psKey);
      const isPsLink = isLinkingCompendiumFolder(ps.folderId || ps.folderName || ps.pdfPath);
      if (
        !prev ||
        (!isPsLink && isLinkingCompendiumFolder(prev.rec.folderId || prev.rec.folderName || prev.rec.pdfPath)) ||
        score > prev.score
      ) {
        pdfSummaryByKey.set(psKey, { rec: ps, score });
      }
    }
  }

  const analyzedIntent = analyzeLegalQueryIntent(clean);
  const subNormTokens = analyzedIntent.subjectTokens
    .map(t => foldNepaliPhonetic(normalizeSearchText(t)))
    .filter(Boolean);
  const subPhraseNorm = foldNepaliPhonetic(normalizeSearchText(analyzedIntent.subjectPhrase));

  // Run instant BM25 + Stemmer + IDF + 3x Structural Boost + Intent scoring across full inner summaries
  const bm25Index = getCachedNepaliBm25Index(kb.allRows, kb.cachedDafaMap, kb.cachedPdfSummaries);
  const bm25Hits = scoreNepaliBm25Query(bm25Index, clean, {
    topK: 28,
    intentAnalysis: detectNepaliLegalIntent(clean),
  });
  const bm25ScoreByRow = new Map<LegalRow, { score: number; matchedDistinctCount: number }>();
  for (const bh of bm25Hits) {
    bm25ScoreByRow.set(bh.row, {
      score: bh.score,
      matchedDistinctCount: bh.matchedDistinctCount,
    });
  }

  // Group row hits by canonical document key and suppress Folder 10/11/12 duplicates
  const groupMap = new Map<
    string,
    {
      primaryHits: GroupedPortalSectionHit[];
      linkingHits: GroupedPortalSectionHit[];
    }
  >();

  const pushIntentScoredRow = (
    row: LegalRow,
    baseScore: number,
    matchedKeywordCount: number
  ) => {
    const rec =
      findBestDafaRecordForRow(row, kb.cachedDafaMap, canonicalIdx) ||
      kb.cachedDafaMap.get(buildDafaSummaryDocId(row));
    let boosted = rec?.summaryNepali && rec.summaryNepali.trim().length > 20 ? baseScore + 35 : baseScore;

    // Intent-aware section scoring so definitions beat procedure sections on "अर्थ/भनेको",
    // and complete self-contained definitions cleanly beat truncated stubs;
    // purja/distribution sections beat definitions on "पुर्जा वितरण कसरी हुन्छ".
    const rawSecTitle = `${getDisplaySectionTitle(row) || row.title_name || ''} ${row.anusuchi_title || ''}`.trim();
    const rawRecTextBlock = rec
      ? [
          ...(Array.isArray(rec.updafaItems) ? rec.updafaItems.map(u => u.summaryNepali || '') : []),
          rec.summaryNepali || '',
          rec.updafaSummary || '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';
    const isDefTitle = /परिभाषा|अर्थ|स्पष्टीकरण/.test(rawSecTitle);

    if (analyzedIntent.intent === 'definition') {
      if (isDefTitle) boosted += 140;
      if (rawRecTextBlock) {
        const clauses = extractDefinitionClauses(rawRecTextBlock);
        if (clauses.length > 0 && subNormTokens.length > 0) {
          let bestClauseScore = -999;
          for (const cl of clauses) {
            const hf = foldNepaliPhonetic(normalizeSearchText(cl.headTerm));
            const selfDef = /(?:सम्झनु\s*पर्दछ|सम्झनुपर्छ|सम्झनु\s*पर्छ|जनाउँछ|बुझ्नुपर्छ|बुझ्नु\s*पर्दछ)/.test(
              cl.fullText
            );
            const completeEnd = /[।.?!]['"”’)]*$/.test(cl.fullText.trim());
            const fullHit =
              (subPhraseNorm && hf.includes(subPhraseNorm)) ||
              subNormTokens.every(t => hf.includes(t));
            if (fullHit) {
              if (selfDef && completeEnd) {
                bestClauseScore = Math.max(bestClauseScore, hf === subPhraseNorm ? 440 : 400);
              } else {
                bestClauseScore = Math.max(bestClauseScore, completeEnd ? 70 : -110);
              }
            }
          }
          if (bestClauseScore > -999) {
            boosted += bestClauseScore;
          }
        }
      }
      if (!isDefTitle && /(?:कागजात|दर्ताको\s*निर्णय|दण्ड|सजाय|नापनक्सा|अनुसूची)/.test(rawSecTitle)) {
        boosted -= 85;
      }
    } else if (analyzedIntent.intent === 'process_purja') {
      const hay = foldNepaliPhonetic(normalizeSearchText(`${rawSecTitle} ${rawRecTextBlock.slice(0, 600)}`));
      if (/(?:उपलब्ध\s*गरा|वितरण|पुर्जा|दर्ता|प्रक्रिया|नापनक्सा|आधार\s*तथा\s*प्राथमिकता)/.test(`${rawSecTitle} ${rawRecTextBlock.slice(0, 500)}`)) {
        boosted += 120;
      }
      if (hay.includes('पुर्जा')) boosted += 55;
      if (isDefTitle) boosted -= 95;
    } else if (analyzedIntent.intentFocusKeywords.length > 0) {
      const hay = foldNepaliPhonetic(normalizeSearchText(`${rawSecTitle} ${rawRecTextBlock.slice(0, 500)}`));
      let fHits = 0;
      for (const kw of analyzedIntent.intentFocusKeywords) {
        const fkw = foldNepaliPhonetic(normalizeSearchText(kw));
        if (fkw && hay.includes(fkw)) fHits++;
      }
      if (fHits > 0) boosted += Math.min(130, fHits * 50);
      if (isDefTitle) boosted -= 65;
    }

    const learnedRuleDelta = computeLearnedRuleDeltaForRow({ query: clean, row }).totalDelta;
    boosted += learnedRuleDelta;

    const canonKey = canonicalDedupDocKey(row.pdf_name || row.pdf_path);
    if (!canonKey) return;

    let bucket = groupMap.get(canonKey);
    if (!bucket) {
      bucket = { primaryHits: [], linkingHits: [] };
      groupMap.set(canonKey, bucket);
    }
    const isLinkRow = isLinkingCompendiumFolder(row.folder_id || row.folder_name || row.pdf_path);
    const entry: GroupedPortalSectionHit = {
      row,
      score: boosted,
      matchedKeywordCount,
      rec,
    };
    if (isLinkRow) {
      bucket.linkingHits.push(entry);
    } else {
      bucket.primaryHits.push(entry);
    }
  };

  const seenScoredRows = new Set<LegalRow>();
  for (const hit of scored) {
    seenScoredRows.add(hit.row);
    const bm = bm25ScoreByRow.get(hit.row);
    const bmBonus = bm ? Math.round(bm.score * 165) : 0;
    const kwCount = Math.max(hit.matchMeta.rowMatchedKeywordCount, bm?.matchedDistinctCount || 0);
    pushIntentScoredRow(hit.row, hit.score + bmBonus, kwCount);
  }

  for (const bh of bm25Hits) {
    if (seenScoredRows.has(bh.row) || bh.score < 0.34) continue;
    pushIntentScoredRow(bh.row, Math.round(bh.score * 240), Math.max(1, bh.matchedDistinctCount));
  }

  // Also inject rows targeted by active learned boost rules (in case lexical/BM25 missed them)
  const learnedVoiceHintDocs = getLearnedTargetPdfHintsForQuery(clean, kb.documents);
  if (learnedVoiceHintDocs.length > 0) {
    const hintedPathSet = new Set(learnedVoiceHintDocs.map(d => d.path));
    let addedLearnedRows = 0;
    for (const r of kb.allRows) {
      if (!hintedPathSet.has(r.pdf_path) || seenScoredRows.has(r)) continue;
      const { totalDelta } = computeLearnedRuleDeltaForRow({ query: clean, row: r });
      if (totalDelta > 0) {
        seenScoredRows.add(r);
        pushIntentScoredRow(r, 185, 2);
        addedLearnedRows++;
        if (addedLearnedRows >= 16) break;
      }
    }
  }

  const docGroups: GroupedPortalDocMatch[] = [];

  for (const [canonKey, bucket] of groupMap.entries()) {
    const primaryCatalogDoc = primaryDocByKey.get(canonKey);
    // Strict deduplication: if primary folders contain this document, ignore Folder 10/11/12 repeats!
    const chosenPool =
      bucket.primaryHits.length > 0
        ? bucket.primaryHits
        : bucket.linkingHits;

    if (chosenPool.length === 0) continue;

    // Deduplicate sections inside this document (keep best scored per section/anusuchi)
    const secMap = new Map<string, GroupedPortalSectionHit>();
    for (const item of chosenPool) {
      const secNorm =
        normalizeSectionLookupKey(item.row.section_id || item.row.anusuchi_id || item.row.title_name) ||
        `${item.row.title_page || ''}::${item.row.order_index || 0}`;
      const existing = secMap.get(secNorm);
      if (
        !existing ||
        item.score > existing.score ||
        (!existing.rec?.summaryNepali && item.rec?.summaryNepali)
      ) {
        secMap.set(secNorm, item);
      }
    }

    const askedForAnu = /अनुसूची|anusuchi|schedule/i.test(clean);
    const askedForDef = analyzedIntent.intent === 'definition';
    const substantiveRank = (hit: GroupedPortalSectionHit): number => {
      const isAnu = isAnusuchiRow(hit.row);
      const t = (hit.row.title_name || hit.row.anusuchi_title || '').trim();
      const isDef = /परिभाषा/.test(t);
      if (isAnu && !askedForAnu) return -1;
      if (isDef) return askedForDef ? 2 : 0;
      return 1;
    };

    const sections = Array.from(secMap.values()).sort(
      (a, b) =>
        substantiveRank(b) - substantiveRank(a) ||
        b.score - a.score ||
        b.matchedKeywordCount - a.matchedKeywordCount ||
        (a.row.order_index || 0) - (b.row.order_index || 0)
    );

    const leadRow = sections[0].row;
    const anchorDoc = primaryCatalogDoc || anyDocByKey.get(canonKey);
    const pdfPath = anchorDoc?.path || leadRow.pdf_path;
    const pdfName = anchorDoc?.filename || leadRow.pdf_name;
    const folderName = anchorDoc?.folderName || leadRow.folder_name || '';
    const isFromLinkingFolder =
      !primaryCatalogDoc &&
      bucket.primaryHits.length === 0 &&
      isLinkingCompendiumFolder(anchorDoc?.folderId || folderName || pdfPath);

    const bestScore = sections[0].score;
    const bestMatchedKeywords = sections.reduce(
      (mx, s) => Math.max(mx, s.matchedKeywordCount),
      0
    );

    docGroups.push({
      canonKey,
      pdfPath,
      pdfName,
      cleanTitle: cleanPdfTitleForSpeech(pdfName) || pdfName,
      folderName,
      isConstitution: isConstitutionDocument({
        pdfName,
        pdfPath,
        folderName,
        recordType: leadRow.type,
      }),
      isFromLinkingFolder,
      authorityRank: getLegalAuthorityRank(`${pdfName} ${folderName}`),
      bestScore,
      bestMatchedKeywords,
      sections,
      pdfSummary: pdfSummaryByKey.get(canonKey)?.rec,
    });
  }

  // Sort document groups: intent-boosted bestScore first when score gap is substantial, then keyword hits & authority
  docGroups.sort((a, b) => {
    if (a.isFromLinkingFolder !== b.isFromLinkingFolder) {
      return a.isFromLinkingFolder ? 1 : -1;
    }
    if (Math.abs(b.bestScore - a.bestScore) >= 90) {
      return b.bestScore - a.bestScore;
    }
    if (b.bestMatchedKeywords !== a.bestMatchedKeywords) {
      return b.bestMatchedKeywords - a.bestMatchedKeywords;
    }
    if (Math.abs(b.bestScore - a.bestScore) <= 85 && b.authorityRank !== a.authorityRank) {
      return b.authorityRank - a.authorityRank;
    }
    return b.bestScore - a.bestScore;
  });

  // Smart relevance threshold so high-precision multi-doc queries keep all genuine matches
  // while broad single-word queries don't drown in weak tail matches
  let filteredGroups = docGroups;
  if (filteredGroups.length > 0) {
    const maxKw = filteredGroups[0].bestMatchedKeywords;
    if (maxKw >= 2) {
      filteredGroups = filteredGroups.filter(g => g.bestMatchedKeywords === maxKw);
    }
    const topScore = filteredGroups[0].bestScore;
    if (topScore >= 90 && filteredGroups.length > 1) {
      const minThreshold = Math.max(35, topScore * 0.35);
      const strong = filteredGroups.filter(g => g.bestScore >= minThreshold);
      if (strong.length > 0) filteredGroups = strong;
    }
  }

  // Collect remaining PDF-level summary matches not already covered by primary docGroups
  const seenKeys = new Set(filteredGroups.map(g => g.canonKey));
  const extraPdfSummaries: StoredPdfSummaryRecord[] = [];
  const sortedPdfExtras = Array.from(pdfSummaryByKey.entries())
    .filter(([key, val]) => {
      if (seenKeys.has(key)) return false;
      const isLink = isLinkingCompendiumFolder(
        val.rec.folderId || val.rec.folderName || val.rec.pdfPath
      );
      if (isLink && primaryDocByKey.has(key)) return false;
      return true;
    })
    .sort((a, b) => b[1].score - a[1].score);

  for (const [, val] of sortedPdfExtras.slice(0, 3)) {
    extraPdfSummaries.push(val.rec);
  }

  return {
    docGroups: filteredGroups.slice(0, maxDocs),
    matchedPdfSummaries: extraPdfSummaries,
    usedPhoneticFallback,
  };
}

function formatRowLabel(row: LegalRow): string {
  const isAnu = isAnusuchiRow(row);
  const isConst = isConstitutionDocument({
    pdfName: row.pdf_name,
    pdfPath: row.pdf_path,
    folderName: row.folder_name,
    recordType: row.type,
  });
  const secUnit = isConst ? 'धारा' : row.type || 'दफा';
  const secId = isAnu
    ? row.anusuchi_id || 'अनुसूची'
    : `${secUnit} ${getDisplaySectionId(row) || row.section_id || ''}`.trim();
  const title = (isAnu
    ? row.anusuchi_title || row.title_name
    : getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || ''
  ).trim();
  return `${secId}${title ? ` — ${title}` : ''}`.trim();
}

export async function resolveLocalVoiceCommand(params: {
  transcript: string;
  preferredLanguage: 'ne' | 'en' | 'auto';
  kb: LocalPortalKnowledgeBase;
}): Promise<VoiceActionPayload> {
  const transcript = (params.transcript || '').trim();
  const lang = detectQueryLanguage(transcript, params.preferredLanguage);
  const { kb } = params;
  const active = kb.activeContext || {};
  const lower = transcript.toLowerCase();

  // 1. Close PDF viewer
  if (/(बन्द गर|बन्द गर्नु|बन्द गर्|close pdf|close viewer|exit pdf|बन्द गरिदेऊ)/i.test(transcript)) {
    return {
      action: 'close_viewer',
      params: { language: lang },
      spokenReply:
        lang === 'en'
          ? 'Closing the current PDF viewer.'
          : 'हाल खुलेको PDF भ्युअर बन्द गरिएको छ।',
      displayText:
        lang === 'en' ? 'Closed the PDF viewer.' : 'PDF भ्युअर बन्द गरियो।',
    };
  }

  // 1a. Persistent User Voice Memory commands (clear / recall / resume last PDF / remember note)
  if (/(?:मेरो\s*)?(?:स्मृति|मेमोरी)\s*(?:मेटाऊ|हटाऊ|सफा\s*गर|खाली\s*गर|clear|reset|delete)/i.test(transcript)) {
    clearStoredVoiceMemory();
    const msg =
      lang === 'en'
        ? 'Your saved voice assistant memory has been cleared.'
        : 'तपाईंको आवाज सहायकको सुरक्षित स्मृति सफा गरिएको छ।';
    return {
      action: 'ask_question',
      params: { question: transcript, language: lang },
      spokenReply: msg,
      displayText: msg,
    };
  }

  if (/(?:अघिल्लो|पहिलेको|अन्तिम)\s*(?:pdf|फाइल|दस्तावेज|कागजात)\s*(?:फेरि\s*)?(?:खोल|देखाऊ|open|resume)/i.test(transcript)) {
    const mem = getStoredVoiceMemory();
    if (mem.lastPdfPath) {
      const cleanLast = cleanPdfTitleForSpeech(mem.lastPdfName || mem.lastPdfPath) || 'अघिल्लो दस्तावेज';
      const pg = mem.lastPage || '1';
      return {
        action: 'open_pdf',
        params: { pdfPath: mem.lastPdfPath, page: pg, language: lang },
        matchedPdfPath: mem.lastPdfPath,
        matchedPdfName: mem.lastPdfName,
        matchedPage: pg,
        spokenReply:
          lang === 'en'
            ? `Reopening your previous document ${cleanLast} on page ${pg}.`
            : `तपाईंले अघिल्लो पटक हेर्नुभएको ${cleanLast} पृष्ठ ${pg} बाट खोलिएको छ।`,
        displayText: `**${cleanLast}** (पृष्ठ ${pg}) पुनः खोलियो।`,
      };
    }
  }

  if (
    /(?:मैले\s*(?:अघिल्लो\s*पटक|पहिले)\s*के\s*सोध|मेरो\s*(?:स्मृति|मेमोरी|इतिहास)\s*(?:के\s*छ|देखाऊ|सुनाऊ|भन)|म\s*को\s*हुँ|मेरो\s*नाम\s*के\s*हो|what\s+did\s+i\s+ask|who\s+am\s+i|show\s+memory)/i.test(
      transcript
    )
  ) {
    const mem = getStoredVoiceMemory();
    const partsNe: string[] = [];
    if (mem.userName) partsNe.push(`तपाईंको नाम ${mem.userName} हो`);
    if (mem.userRole) partsNe.push(`भूमिका ${mem.userRole} सुरक्षित छ`);
    if (mem.lastPdfName) {
      partsNe.push(
        `पछिल्लो पटक हेर्नुभएको दस्तावेज ${cleanPdfTitleForSpeech(mem.lastPdfName) || mem.lastPdfName} पृष्ठ ${mem.lastPage || '१'} हो`
      );
    }
    if (mem.recentTurns.length > 0) {
      const lastQs = mem.recentTurns
        .slice(-3)
        .map(t => `“${t.transcript}”`)
        .join(', ');
      partsNe.push(`पछिल्ला प्रश्नहरू: ${lastQs}`);
    }
    if (mem.customNotes.length > 0) {
      partsNe.push(`तपाईंले टिपाउनुभएका कुरा: ${mem.customNotes.slice(0, 3).join('; ')}`);
    }
    const msg =
      partsNe.length > 0
        ? partsNe.join('। ') + '।'
        : 'तपाईंको स्मृतिमा अहिलेसम्म कुनै प्रश्न वा जानकारी सुरक्षित गरिएको छैन।';
    return {
      action: 'ask_question',
      params: { question: transcript, language: lang },
      spokenReply: cleanSpokenNepali(msg),
      displayText: msg,
    };
  }

  const memCheck = extractMemorySignalsFromTranscript(transcript, getStoredVoiceMemory());
  if (
    memCheck.capturedNote &&
    /^(?:मेरो\s+नाम|म\s+[^\n।]+?(?:हुँ|हूँ|छु)|यो\s*(?:कुरा\s*)?(?:सम्झिराख|याद\s*राख|मेमोरीमा\s*राख)|छोटोमा\s*सुनाऊ|विस्तारमा\s*सुनाऊ|my\s+name\s+is|remember\s+that)/i.test(
      transcript
    )
  ) {
    saveStoredVoiceMemory(memCheck.updated);
    return {
      action: 'ask_question',
      params: { question: transcript, language: lang },
      spokenReply: memCheck.capturedNote,
      displayText: memCheck.capturedNote,
    };
  }

  // 1b. Ordinal follow-up from previous multi-document answer ("पहिलो खोल", "दोस्रोको पूरा विवरण सुनाऊ")
  const prevDocs = Array.isArray(active.lastMatchedDocs)
    ? (active.lastMatchedDocs as MatchedVoiceDocRef[])
    : [];
  if (prevDocs.length > 0) {
    let ordIdx = -1;
    if (/(पहिलो|१\s*नम्बर|first|1st)/i.test(transcript)) ordIdx = 0;
    else if (/(दोस्रो|दोश्रो|२\s*नम्बर|second|2nd)/i.test(transcript)) ordIdx = 1;
    else if (/(तेस्रो|तेश्रो|३\s*नम्बर|third|3rd)/i.test(transcript)) ordIdx = 2;
    else if (/(चौथो|४\s*नम्बर|fourth|4th)/i.test(transcript)) ordIdx = 3;
    else if (/(पाँचौँ|पाँचौ|५\s*नम्बर|fifth|5th)/i.test(transcript)) ordIdx = 4;

    if (ordIdx >= 0 && ordIdx < prevDocs.length) {
      const targetDoc = prevDocs[ordIdx];
      const wantsOpenDoc = /(खोल|खोल्नु|देखाऊ|हेर्नु|open|show|view)/i.test(transcript);
      const wantsReadDoc = /(पढ|सुना|विवरण|उपदफा|उपधारा|अर्थ|explain|read|detail|summary)/i.test(
        transcript
      );
      if (wantsOpenDoc && !wantsReadDoc) {
        return {
          action: 'open_pdf',
          params: {
            pdfPath: targetDoc.pdfPath,
            page: targetDoc.page || '1',
            language: lang,
          },
          matchedPdfPath: targetDoc.pdfPath,
          matchedPdfName: targetDoc.pdfName,
          matchedPage: targetDoc.page || '1',
          matchedDocs: prevDocs,
          spokenReply: `${targetDoc.cleanTitle} खोलिएको छ।`,
          displayText: `**${targetDoc.cleanTitle}** (पृ. ${targetDoc.page || '१'}) खोलियो।`,
        };
      }
      if (wantsReadDoc || targetDoc.fullSpokenText) {
        const spokenFull =
          targetDoc.fullSpokenText ||
          `${targetDoc.cleanTitle} को ${targetDoc.sectionSummaryLabel || 'सम्बन्धित व्यवस्था'} खोलिएको छ।`;
        return {
          action: wantsOpenDoc ? 'open_pdf' : 'ask_question',
          params: {
            pdfPath: targetDoc.pdfPath,
            page: targetDoc.page || '1',
            question: transcript,
            language: lang,
          },
          matchedPdfPath: targetDoc.pdfPath,
          matchedPdfName: targetDoc.pdfName,
          matchedPage: targetDoc.page || '1',
          matchedDocs: prevDocs,
          spokenReply: cleanSpokenNepali(spokenFull, {
            isConstitution: isConstitutionDocument({
              pdfName: targetDoc.pdfName,
              pdfPath: targetDoc.pdfPath,
              folderName: targetDoc.folderName,
            }),
          }),
          displayText: `**${targetDoc.cleanTitle}** (${targetDoc.sectionSummaryLabel || ''}, पृ. ${targetDoc.page || '१'})\n\n${spokenFull}`,
        };
      }
    }
  }

  // 2. Explain currently open modal row / section (including all saved updafas)
  if (
    active.activeRowSummary &&
    /(यो के हो|यसको अर्थ|बुझाऊ|व्याख्या|explain this|what does this mean|अर्थ भन)/i.test(transcript)
  ) {
    const summary = String(active.activeRowSummary).trim();
    const label = String(active.sectionLabel || cleanPdfTitleForSpeech(active.pdfName || '')).trim();
    const isConst = isConstitutionDocument({
      pdfName: active.pdfName,
      pdfPath: active.pdfPath,
      folderName: active.activeFolderName,
      textSample: `${label} ${summary}`,
    });
    return {
      action: 'explain_current',
      params: { language: lang },
      spokenReply: cleanSpokenNepali(summary || `${label} को व्यवस्था`, { isConstitution: isConst }),
      displayText: `**${label || 'वर्तमान दफा'}**\n\n${summary}`,
    };
  }

  const explicitSection = extractExplicitSectionQuery(transcript);
  const explicitPage = extractRequestedPage(transcript);

  // 3. Read current or requested PDF page aloud (Zero-API-Key!) — skip if user asked for a specific dafa/dhara summary
  if (
    !(explicitSection && !explicitPage) &&
    /(पढेर सुना|पढिदेऊ|सुनाऊ|यो pdf पढ|यो पेज पढ|यो पृष्ठ पढ|read this|read pdf|read page|read aloud)/i.test(
      transcript
    )
  ) {
    const requestedPage = extractRequestedPage(transcript);
    const docMatch = matchBestDocument(transcript, kb.documents);
    const targetPath = docMatch?.doc.path || String(active.pdfPath || '') || kb.documents[0]?.path || '';
    const targetName =
      docMatch?.doc.filename ||
      String(active.pdfName || '') ||
      kb.documents.find(d => d.path === targetPath)?.filename ||
      'PDF दस्तावेज';
    const cleanTargetName = cleanPdfTitleForSpeech(targetName) || 'दस्तावेज';
    const isTargetConst = isConstitutionDocument({ pdfName: targetName, pdfPath: targetPath });
    const pageToRead = requestedPage || String(active.page || '1');
    const pageNum = Math.max(1, parseInt(toAsciiDigits(pageToRead), 10) || 1);

    const extracted = await extractPdfPageTextClientOrServer(targetPath, pageNum);
    if (extracted && extracted.length > 35) {
      const spokenPart = extracted.slice(0, 1400);
      return {
        action: 'read_pdf',
        params: {
          pdfPath: targetPath,
          page: String(pageNum),
          language: lang,
        },
        matchedPdfPath: targetPath,
        matchedPdfName: targetName,
        matchedPage: String(pageNum),
        spokenReply: cleanSpokenNepali(
          lang === 'en'
            ? `Reading page ${pageNum}. ${spokenPart}`
            : `पृष्ठ ${pageNum} बाट पाठ सुनाउँदैछु: ${spokenPart}`,
          { isConstitution: isTargetConst }
        ),
        displayText: `**${cleanTargetName} (पृष्ठ ${pageNum})**\n\n${extracted.slice(0, 1400)}`,
      };
    }

    // If scanned PDF has no embedded text layer, speak stored dafa/PDF summaries & all saved updafas for that page!
    const pageRows = kb.allRows.filter(r => {
      const sameDoc =
        r.pdf_path === targetPath ||
        canonicalPdfKey(r.pdf_name || r.pdf_path) === canonicalPdfKey(targetPath || targetName);
      if (!sameDoc) return false;
      const rPage = toAsciiDigits(r.title_page || r.anusuchi_print_page || '').trim();
      return rPage === String(pageNum);
    });

    const pageSpokenList = pageRows
      .map(r => {
        const rec = kb.cachedDafaMap.get(buildDafaSummaryDocId(r));
        if (rec) {
          return buildSectionSpokenNepali({
            pdfName: r.pdf_name,
            pdfPath: r.pdf_path,
            folderName: r.folder_name,
            recordType: r.type,
            sectionId: getDisplaySectionId(r) || r.section_id,
            anusuchiId: r.anusuchi_id,
            titleName: getDisplaySectionTitle(r) || r.title_name || r.anusuchi_title,
            isAnusuchi: isAnusuchiRow(r),
            summaryNepali: rec.summaryNepali,
            updafaSummary: rec.updafaSummary,
            updafaItems: rec.updafaItems,
            keyObligations: rec.keyObligations,
            includeDocNamePrefix: false,
          });
        }
        return formatRowLabel(r);
      })
      .filter(Boolean);

    const pdfSum = findPdfSummaryRecord(targetPath, targetName, kb.cachedPdfSummaries);
    if (pageSpokenList.length > 0) {
      const combined = pageSpokenList.slice(0, 3).join(' । ');
      return {
        action: 'read_pdf',
        params: { pdfPath: targetPath, page: String(pageNum), language: lang },
        matchedPdfPath: targetPath,
        matchedPdfName: targetName,
        matchedPage: String(pageNum),
        spokenReply: cleanSpokenNepali(combined, { isConstitution: isTargetConst }),
        displayText: `**${cleanTargetName} — पृष्ठ ${pageNum} सारांश**\n\n${pageSpokenList.slice(0, 4).join('\n\n')}`,
      };
    }

    if (pdfSum?.overview) {
      return {
        action: 'read_pdf',
        params: { pdfPath: targetPath, page: String(pageNum), language: lang },
        matchedPdfPath: targetPath,
        matchedPdfName: targetName,
        matchedPage: String(pageNum),
        spokenReply: cleanSpokenNepali(pdfSum.overview, { isConstitution: isTargetConst }),
        displayText: `**${cleanTargetName} (सारांश)**\n\n${pdfSum.overview}`,
      };
    }

    return {
      action: 'read_pdf',
      params: { pdfPath: targetPath, page: String(pageNum), language: lang },
      matchedPdfPath: targetPath,
      matchedPdfName: targetName,
      matchedPage: String(pageNum),
      spokenReply: cleanSpokenNepali(
        lang === 'en'
          ? `Opened ${cleanTargetName} at page ${pageNum}, but this scanned page has no readable text layer.`
          : `${cleanTargetName} को पृष्ठ ${pageNum} खोलियो, तर यो पृष्ठ स्क्यान गरिएको छवि भएकोले सिधै अक्षर पढ्न सकिएन।`,
        { isConstitution: isTargetConst }
      ),
      displayText: `${cleanTargetName} (पृष्ठ ${pageNum}) खोलियो।`,
    };
  }

  // 4. Open & speak full PDF Summary ("सारांश सुनाऊ / देखाऊ") — skip if user asked for a specific dafa/dhara
  if (!explicitSection && /(सारांश|सार सुना|summary|summarize|सरंश)/i.test(transcript)) {
    const docMatch = matchBestDocument(transcript, kb.documents);
    const targetPath = docMatch?.doc.path || String(active.pdfPath || '') || kb.documents[0]?.path || '';
    const targetName =
      docMatch?.doc.filename ||
      String(active.pdfName || '') ||
      kb.documents.find(d => d.path === targetPath)?.filename ||
      'दस्तावेज';
    const cleanTargetName = cleanPdfTitleForSpeech(targetName) || 'दस्तावेज';
    const isTargetConst = isConstitutionDocument({ pdfName: targetName, pdfPath: targetPath });

    const pdfSum = findPdfSummaryRecord(targetPath, targetName, kb.cachedPdfSummaries);
    const summaryText = pdfSum
      ? [pdfSum.overview, ...(pdfSum.keyPoints || []).slice(0, 5)].filter(Boolean).join(' । ')
      : '';

    return {
      action: 'open_summary',
      params: { pdfPath: targetPath, language: lang },
      matchedPdfPath: targetPath,
      matchedPdfName: targetName,
      spokenReply: cleanSpokenNepali(
        summaryText
          ? `${cleanTargetName} को सारांश: ${summaryText}`
          : `${cleanTargetName} को सारांश विन्डो खोलिएको छ।`,
        { isConstitution: isTargetConst }
      ),
      displayText: summaryText
        ? `**${cleanTargetName} — सारांश**\n\n${pdfSum?.overview || ''}\n\n${(pdfSum?.keyPoints || [])
            .slice(0, 4)
            .map(p => `• ${p}`)
            .join('\n')}`
        : `${cleanTargetName} को सारांश विन्डो खोलियो।`,
    };
  }

  // 5. 4-Tier Phonetic Scope Lock (Single PDF / Single Folder / Multi-Folder Union / All 84 PDFs)
  const wantsOpenVerb = /(खोल|खोल्नु|देखाऊ|जाऊ|open|show|go to|switch)/i.test(transcript);
  const folderAlias = matchFolderFromTranscript(transcript);
  const asksPublicationDate = isPublicationDateQuestion(transcript);
  const hasSectionNumber = Boolean(explicitSection);

  let lockedFolder: FolderAliasSpec | null = null;
  let queryForScopedSearch = transcript;
  let scopeDecision: SearchScopeDecision = detectSearchScope4Tier({
    transcript,
    totalPdfCount: kb.documents.length || 84,
  });

  if (folderAlias) {
    const isSpecialUiTab = ['all', 'compare', 'md-sync'].includes(folderAlias.folderId);
    const isExplicitFolderPhrase = /(फोल्डर|फोलडर|folder|ट्याब|tab|तुलना|compare|md sync|पुर्जा बाँड्ने|सबै दस्तावेज|मुख्य पृष्ठ)/i.test(
      transcript
    );
    const remainingAfterFolder = stripFolderScopePhrase(transcript, folderAlias);
    const folderTargetCandidate = remainingAfterFolder
      ? matchExplicitTargetDocument(remainingAfterFolder, kb.documents)
      : null;
    const hasScopedTopicOrSection =
      hasSectionNumber ||
      asksPublicationDate ||
      Boolean(folderTargetCandidate?.confident) ||
      toCoreTitleTokens(remainingAfterFolder).length > 0;

    if (isSpecialUiTab || (isExplicitFolderPhrase && !hasScopedTopicOrSection)) {
      return {
        action: 'open_folder',
        params: {
          folderId: folderAlias.folderId,
          folderTabId: folderAlias.folderTabId,
          language: lang,
        },
        searchScopeTier: 2,
        searchScopeLabel: folderAlias.labelNe,
        spokenReply:
          lang === 'en'
            ? `Opening ${folderAlias.labelEn}.`
            : `${folderAlias.labelNe} खोलिएको छ।`,
        displayText: `${folderAlias.labelNe} खोलियो।`,
      };
    }

    if (isExplicitFolderPhrase && hasScopedTopicOrSection) {
      lockedFolder = folderAlias;
      queryForScopedSearch = remainingAfterFolder || transcript;
    }
  }

  // Re-evaluate 4-tier scope taking explicit folder alias into account
  scopeDecision = detectSearchScope4Tier({
    transcript,
    totalPdfCount: kb.documents.length || 84,
    lockedFolderFromAlias: lockedFolder
      ? { folderId: lockedFolder.folderId, labelNe: lockedFolder.labelNe }
      : null,
  });

  if (scopeDecision.tier === 2 || scopeDecision.tier === 3) {
    queryForScopedSearch = scopeDecision.cleanedQuery || queryForScopedSearch;
  }

  // Build strict folder-scoped knowledge base for Tier 2 (Single Folder) or Tier 3 (Multi-Folder Union)
  let scopedKb: LocalPortalKnowledgeBase =
    (scopeDecision.tier === 2 || scopeDecision.tier === 3) && scopeDecision.folderIds.length > 0
      ? (() => {
          const { documents: scopedDocs, allRows: scopedRows } = filterDocsAndRowsByFolderIds(
            kb.documents,
            kb.allRows,
            scopeDecision.folderIds,
            scopeDecision.folderLabels
          );
          const scopedDocPaths = new Set(scopedDocs.map(d => d.path));
          const scopedPrefixes = scopeDecision.folderIds.map(id =>
            toAsciiDigits(id).replace(/\.+$/, '')
          );
          const scopedSummaries = kb.cachedPdfSummaries.filter(
            ps =>
              scopedDocPaths.has(ps.pdfPath) ||
              scopedPrefixes.some(p =>
                toAsciiDigits(ps.folderId || ps.folderName || '').startsWith(p)
              )
          );
          return {
            ...kb,
            documents: scopedDocs,
            allRows: scopedRows,
            cachedPdfSummaries: scopedSummaries,
          };
        })()
      : kb;

  // 5.5 Check Multi-PDF Tier-1 lock ("जग्गा नापजाँच ऐन र मालपोत ऐनमा ...") OR Single-PDF Tier-1 lock
  const multiTargetMatch =
    scopeDecision.tier === 3
      ? null
      : matchTargetDocumentsInPortal(queryForScopedSearch, scopedKb.documents);

  let targetMatch: TargetDocumentMatch | null = null;
  if (multiTargetMatch?.isMultiPdfLock && multiTargetMatch.matchedDocs.length >= 2) {
    const lockedDocs = multiTargetMatch.matchedDocs.map(m => m.doc);
    const lockedPaths = new Set(lockedDocs.map(d => d.path));
    const canonSet = new Set(lockedDocs.map(d => canonicalPdfKey(d.path || d.filename)));
    const dedupSet = new Set(lockedDocs.map(d => canonicalDedupDocKey(d.filename || d.path)));
    scopedKb = {
      ...scopedKb,
      documents: lockedDocs,
      allRows: scopedKb.allRows.filter(
        r =>
          lockedPaths.has(r.pdf_path) ||
          canonSet.has(canonicalPdfKey(r.pdf_path || r.pdf_name)) ||
          (!isLinkingCompendiumFolder(r.folder_name || r.pdf_path) &&
            dedupSet.has(canonicalDedupDocKey(r.pdf_name || r.pdf_path)))
      ),
      cachedPdfSummaries: scopedKb.cachedPdfSummaries.filter(
        ps =>
          lockedPaths.has(ps.pdfPath) ||
          canonSet.has(canonicalPdfKey(ps.pdfPath || ps.pdfName))
      ),
    };
    scopeDecision = detectSearchScope4Tier({
      transcript,
      totalPdfCount: kb.documents.length || 84,
      lockedTargetPdfNames: lockedDocs.map(d => d.filename),
    });
    if (multiTargetMatch.residualQuery) {
      queryForScopedSearch = multiTargetMatch.residualQuery;
    }
  } else {
    targetMatch =
      scopeDecision.tier === 3
        ? null
        : matchExplicitTargetDocument(queryForScopedSearch, scopedKb.documents);

    if (targetMatch?.confident) {
      scopeDecision = detectSearchScope4Tier({
        transcript,
        totalPdfCount: kb.documents.length || 84,
        lockedTargetPdfName: targetMatch.doc.filename,
      });
    }
  }
  if (asksPublicationDate) {
    const activeDoc =
      targetMatch?.doc ||
      (active.pdfPath
        ? scopedKb.documents.find(d => d.path === active.pdfPath) ||
          kb.documents.find(d => d.path === active.pdfPath)
        : undefined);
    if (activeDoc) {
      const cleanDocName = cleanPdfTitleForSpeech(activeDoc.filename) || activeDoc.filename;
      const isDocConst = isConstitutionDocument({
        pdfName: activeDoc.filename,
        pdfPath: activeDoc.path,
        folderName: activeDoc.folderName,
      });
      const { issueDateBs } = extractPdfPublicationDate(activeDoc.filename, activeDoc as any);
      const formattedBs = formatBsDateForSpeech(issueDateBs);
      const dateAnswer = formattedBs
        ? `${cleanDocName} को प्रकाशित मिति वि.सं. ${formattedBs} हो।`
        : `${cleanDocName} को फाइल वा विवरणमा ठ्याक्कै प्रकाशित मिति उल्लेख गरिएको छैन।`;
      return {
        action: 'ask_question',
        params: {
          pdfPath: activeDoc.path,
          question: transcript,
          language: lang,
        },
        searchScopeTier: scopeDecision.tier,
        searchScopeLabel: scopeDecision.scopeBadge,
        matchedPdfPath: activeDoc.path,
        matchedPdfName: activeDoc.filename,
        spokenReply: cleanSpokenNepali(dateAnswer, { isConstitution: isDocConst, preserveDates: true }),
        displayText: `**${cleanDocName}**\n\n${dateAnswer}`,
      };
    }
  }

  // Decompose long / multi-part conversational questions cleanly while preserving shared legal subject
  const queryPlan = decomposeLongLegalQuery(queryForScopedSearch);
  const wantsFullDetails = queryPlan.wantsFullDetails;

  const extractFocusedBodyForSection = (
    row: LegalRow,
    rec: StoredDafaSummaryRecord | undefined,
    subQuery: string
  ): string => {
    if (!rec) {
      const title = (getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || '').trim();
      return title ? `${title} सम्बन्धी व्यवस्था उल्लेख छ।` : 'सम्बन्धित कानुनी व्यवस्था उल्लेख छ।';
    }

    const isRowConst = isConstitutionDocument({
      pdfName: row.pdf_name,
      pdfPath: row.pdf_path,
      folderName: row.folder_name,
      recordType: row.type,
    });
    const pinpoint = selectPinpointUpdafasForQuestion({
      queryText: subQuery,
      analyzedQuery: analyzeLegalQueryIntent(subQuery),
      updafaItems: rec.updafaItems,
      updafaSummary: rec.updafaSummary,
      summaryNepali: rec.summaryNepali,
      subUnitWord: isRowConst ? 'उपधारा' : 'उपदफा',
    });

    // Strict Single-Updafa Isolation: if the question belongs to ONE उपदफा out of many, return ONLY that उपदफा!
    if (pinpoint.picked.length === 1 && (pinpoint.isSinglePinpoint || pinpoint.requestedExplicitly)) {
      const top = pinpoint.picked[0];
      const prefix = `${top.niceLabel}${top.cleanTitle ? ` (${top.cleanTitle})` : ''}: `;
      const bodySentences = extractQuestionFocusedSentences({
        text: top.bodyText,
        query: subQuery,
        maxSentences: 2,
        maxChars: 290,
        wantsFullDetails,
      });
      return `${prefix}${bodySentences || top.bodyText.slice(0, 290)}`.trim();
    }

    if (pinpoint.picked.length > 0 && pinpoint.allCandidates.length >= 2) {
      const joined = pinpoint.picked
        .map(p => `${p.niceLabel}${p.cleanTitle ? ` (${p.cleanTitle})` : ''}: ${p.bodyText}`)
        .join(' । ');
      return extractQuestionFocusedSentences({
        text: joined,
        query: subQuery,
        maxSentences: 2,
        maxChars: 310,
        wantsFullDetails,
      });
    }

    const combinedRaw = [
      rec.summaryNepali || '',
      rec.updafaSummary || '',
      ...(Array.isArray(rec.keyObligations) ? rec.keyObligations : []),
    ]
      .filter(Boolean)
      .join(' ');
    return extractQuestionFocusedSentences({
      text: combinedRaw,
      query: subQuery,
      maxSentences: 2,
      maxChars: 280,
      wantsFullDetails,
    });
  };

  const resolveMultiPartScopedQuery = async (
    targetKb: LocalPortalKnowledgeBase,
    lockedDocName?: string
  ): Promise<VoiceActionPayload | null> => {
    if (!queryPlan.isMultiPart || queryPlan.subIntents.length < 2) return null;

    const usedSecCounts = new Map<string, number>();
    let activeDafaMap = targetKb.cachedDafaMap;
    let activeIdx = getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(activeDafaMap);

    const hydrateCandidateRec = async (row: LegalRow): Promise<StoredDafaSummaryRecord | undefined> => {
      let r = findBestDafaRecordForRow(row, activeDafaMap, activeIdx) || activeDafaMap.get(buildDafaSummaryDocId(row));
      if (!r && typeof fetch === 'function') {
        try {
          const shardItems = await loadPdfShardFast(row.pdf_path || row.pdf_name);
          if (Array.isArray(shardItems) && shardItems.length > 0) {
            const merged = new Map(activeDafaMap);
            for (const item of shardItems) {
              if (item?.docId && !merged.has(item.docId)) merged.set(item.docId, item);
            }
            activeDafaMap = merged;
            activeIdx = getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(merged);
            r = findBestDafaRecordForRow(row, merged, activeIdx) || merged.get(buildDafaSummaryDocId(row));
          }
        } catch {
          // ignore offline
        }
      }
      return r;
    };

    const resolvedParts: Array<{
      focusTopic: string;
      row: LegalRow;
      rec?: StoredDafaSummaryRecord;
      cleanDoc: string;
      secLabel: string;
      page: string;
      conciseText: string;
    }> = [];

    for (const sub of queryPlan.subIntents) {
      const subAnalyzed = analyzeLegalQueryIntent(sub.subQuery, {
        hasExplicitSection: false,
        wantsOpenVerb: false,
      });
      const subSearchKb: LocalPortalKnowledgeBase = {
        ...targetKb,
        cachedDafaMap: activeDafaMap,
      };
      const kwRes = groupPortalSearchMatchesByDocument(sub.subQuery, subSearchKb, 5);
      const hybridSub = await querySemanticBrainHybrid(
        sub.subQuery,
        subSearchKb.allRows,
        activeDafaMap,
        8,
        subSearchKb.cachedPdfSummaries,
        subAnalyzed
      );

      const candidates = new Map<string, { row: LegalRow; baseScore: number }>();
      const pushCand = (row: LegalRow, pts: number) => {
        const k = `${canonicalDedupDocKey(row.pdf_name || row.pdf_path)}::${normalizeSectionLookupKey(
          getDisplaySectionId(row) || row.section_id || row.anusuchi_id || row.title_name || ''
        )}`;
        const prev = candidates.get(k);
        if (!prev || pts > prev.baseScore) {
          candidates.set(k, { row, baseScore: (prev?.baseScore || 0) + pts });
        } else {
          prev.baseScore += pts * 0.4;
        }
      };

      kwRes.docGroups.slice(0, 4).forEach((grp, gIdx) => {
        grp.sections.slice(0, 3).forEach((sec, sIdx) => {
          pushCand(sec.row, Math.max(20, 120 - gIdx * 22 - sIdx * 14));
        });
      });
      hybridSub.topHits.slice(0, 6).forEach((h, hIdx) => {
        if (h.score >= 0.35) {
          pushCand(h.row, Math.round(h.score * 160) - hIdx * 10);
        }
      });

      if (candidates.size === 0) continue;

      const scoredEntries = Array.from(candidates.entries()).map(([k, cand]) => {
        const rec =
          findBestDafaRecordForRow(cand.row, activeDafaMap, activeIdx) ||
          activeDafaMap.get(buildDafaSummaryDocId(cand.row));
        const bodyBlob = [
          getDisplaySectionTitle(cand.row) || cand.row.title_name || '',
          rec?.summaryNepali || '',
          ...(Array.isArray(rec?.updafaItems) ? rec.updafaItems.map(u => `${u.title || ''} ${u.summaryNepali || ''}`) : []),
          rec?.updafaSummary || '',
        ]
          .join(' ');
        let intentBoost = 0;
        if (sub.focusTopic.includes('शुल्क') && /(?:शुल्क|दस्तुर|निःशुल्क|निशुल्क|राजश्व|दण्ड|जरिवाना)/.test(bodyBlob)) {
          intentBoost += 85;
        }
        if (sub.focusTopic.includes('निवेदन') && /(?:निवेदन|आवेदन|वडा|स्थानीय\s*तह|समिति|आयोग|दर्ता|छानबिन)/.test(bodyBlob)) {
          intentBoost += 85;
        }
        if (sub.focusTopic.includes('क्षेत्रफल') && /(?:क्षेत्रफल|रोपनी|बिघा|कठ्ठा|हदबन्दी|सीमा|तोकिए|वर्गमिटर)/.test(bodyBlob)) {
          intentBoost += 85;
        }
        const repeatPenalty = (usedSecCounts.get(k) || 0) * 18;
        return {
          k,
          row: cand.row,
          rec,
          score: cand.baseScore + intentBoost - repeatPenalty,
        };
      });

      scoredEntries.sort((a, b) => b.score - a.score);
      const chosen = scoredEntries[0];
      if (!chosen) continue;

      usedSecCounts.set(chosen.k, (usedSecCounts.get(chosen.k) || 0) + 1);
      const hydratedRec = chosen.rec || (await hydrateCandidateRec(chosen.row));
      const cleanDoc = cleanPdfTitleForSpeech(chosen.row.pdf_name) || chosen.row.pdf_name;
      const secLabel = formatSectionUnitShort(chosen.row);
      const pg = isAnusuchiRow(chosen.row)
        ? chosen.row.anusuchi_print_page || chosen.row.title_page || '१'
        : chosen.row.title_page || chosen.row.anusuchi_print_page || '१';
      const focusedRaw = extractFocusedBodyForSection(chosen.row, hydratedRec, sub.subQuery);
      const isRowConst = isConstitutionDocument({
        pdfName: chosen.row.pdf_name,
        pdfPath: chosen.row.pdf_path,
        folderName: chosen.row.folder_name,
      });
      const conciseClean = cleanSpokenNepali(focusedRaw, { isConstitution: isRowConst });

      resolvedParts.push({
        focusTopic: sub.focusTopic,
        row: chosen.row,
        rec: hydratedRec,
        cleanDoc,
        secLabel,
        page: pg,
        conciseText: conciseClean || `${cleanDoc} को ${secLabel} मा यससम्बन्धी व्यवस्था उल्लेख छ।`,
      });
    }

    if (resolvedParts.length < 2) return null;

    const spokenSegments = resolvedParts.map(
      (part, idx) =>
        `${toDevaDigits(idx + 1)}, ${part.focusTopic}: ${part.cleanDoc} को ${part.secLabel} अनुसार, ${part.conciseText}`
    );
    const displaySegments = resolvedParts.map(
      (part, idx) =>
        `**${toDevaDigits(idx + 1)}. ${part.focusTopic}** (*${part.cleanDoc} — ${part.secLabel}, पृ. ${part.page}*)\n${part.conciseText}`
    );

    const matchedDocs: MatchedVoiceDocRef[] = [];
    const seenChips = new Set<string>();
    for (const part of resolvedParts) {
      const chipKey = `${canonicalDedupDocKey(part.row.pdf_name || part.row.pdf_path)}::${part.secLabel}`;
      if (seenChips.has(chipKey)) continue;
      seenChips.add(chipKey);
      matchedDocs.push({
        pdfPath: part.row.pdf_path,
        pdfName: part.row.pdf_name,
        cleanTitle: part.cleanDoc,
        folderName: part.row.folder_name,
        page: part.page,
        sectionSummaryLabel: part.secLabel,
        fullSpokenText: `${part.cleanDoc} को ${part.secLabel} अनुसार, ${part.conciseText}`,
      });
    }

    const lead = resolvedParts[0];
    const spokenCombined = cleanSpokenNepali(spokenSegments.join(' । '), {
      isConstitution: resolvedParts.every(p =>
        isConstitutionDocument({ pdfName: p.row.pdf_name, pdfPath: p.row.pdf_path })
      ),
    });

    return {
      action: 'ask_question',
      params: {
        pdfPath: lead.row.pdf_path,
        sectionQuery: lockedDocName ? `${lockedDocName} ${lead.secLabel}` : formatRowLabel(lead.row),
        page: lead.page,
        question: transcript,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      matchedPdfPath: lead.row.pdf_path,
      matchedPdfName: lead.row.pdf_name,
      matchedPage: lead.page,
      matchedRow: lead.row,
      matchedDocs,
      spokenReply: spokenCombined,
      displayText: displaySegments.join('\n\n'),
    };
  };

  // 6. Tier-1 Strict Direct PDF Targeting (NEVER search or speak other PDFs when a target PDF matches!)
  const wantsSearchFilterEarly = /(खोज|खोजिदेऊ|देखाऊ|search|find|filter)/i.test(lower);
  const analyzedIntent = analyzeLegalQueryIntent(queryForScopedSearch, {
    hasExplicitSection: hasSectionNumber,
    wantsOpenVerb,
  });

  if (targetMatch && targetMatch.confident) {
    const lockedDoc = targetMatch.doc;
    const cleanDocName = cleanPdfTitleForSpeech(lockedDoc.filename) || lockedDoc.filename;
    const isDocConst = isConstitutionDocument({
      pdfName: lockedDoc.filename,
      pdfPath: lockedDoc.path,
      folderName: lockedDoc.folderName,
    });

    const { docRows, dafaMap, canonicalIdx } = await resolveLockedDocumentRowsAndSummaries(lockedDoc, scopedKb);

    // Tier 1A: PDF fixed + exact section/dafa/dhara/niyam/anusuchi fixed
    if (explicitSection) {
      const exactHit = findExactSectionInLockedDoc(explicitSection, lockedDoc, docRows, dafaMap, canonicalIdx);
      const secLabelShort = `${explicitSection.unitLabel} ${explicitSection.displayNum}`;

      if (exactHit && (exactHit.row || exactHit.rec)) {
        const hitRow = exactHit.row;
        const hitRec = exactHit.rec;
        const hitPage = hitRow
          ? hitRow.title_page || hitRow.anusuchi_print_page || '1'
          : String(hitRec?.titlePage || '1');
        const hitTitle = hitRow
          ? getDisplaySectionTitle(hitRow) || hitRow.title_name || hitRow.anusuchi_title
          : hitRec?.titleName || '';
        const hitSecId = hitRow
          ? getDisplaySectionId(hitRow) || hitRow.section_id
          : hitRec?.sectionId || explicitSection.displayNum;
        const hitIsAnusuchi = hitRow ? isAnusuchiRow(hitRow) : explicitSection.isAnusuchi;

        const useFocusedForSubClause = Boolean(analyzedIntent.requestedUpdafaNum) && Boolean(hitRec);
        let finalSpoken = '';
        let detailMarkdown = '';
        let shortCitation = hitRow ? formatSectionUnitShort(hitRow) : secLabelShort;

        if (useFocusedForSubClause && hitRec) {
          const focused = buildFocusedQuestionSpokenAndDisplay({
            analyzedQuery: analyzedIntent,
            pdfName: lockedDoc.filename,
            pdfPath: lockedDoc.path,
            folderName: lockedDoc.folderName,
            recordType: hitRow?.type,
            sectionId: hitSecId,
            anusuchiId: hitRow?.anusuchi_id,
            titleName: hitTitle,
            page: hitPage,
            isAnusuchi: hitIsAnusuchi,
            summaryNepali: hitRec.summaryNepali,
            updafaSummary: hitRec.updafaSummary,
            updafaItems: hitRec.updafaItems,
            keyObligations: hitRec.keyObligations,
          });
          finalSpoken = focused.spokenReply;
          detailMarkdown = focused.displayDetail;
          shortCitation = focused.selectedLabel;
        } else {
          const spokenBody = hitRec
            ? buildSectionSpokenNepali({
                pdfName: lockedDoc.filename,
                pdfPath: lockedDoc.path,
                folderName: lockedDoc.folderName,
                recordType: hitRow?.type,
                sectionId: hitSecId,
                anusuchiId: hitRow?.anusuchi_id,
                titleName: hitTitle,
                isAnusuchi: hitIsAnusuchi,
                summaryNepali: hitRec.summaryNepali,
                updafaSummary: hitRec.updafaSummary,
                updafaItems: hitRec.updafaItems,
                keyObligations: hitRec.keyObligations,
                includeDocNamePrefix: true,
              })
            : buildSectionSpokenNepali({
                pdfName: lockedDoc.filename,
                pdfPath: lockedDoc.path,
                folderName: lockedDoc.folderName,
                recordType: hitRow?.type,
                sectionId: hitSecId,
                anusuchiId: hitRow?.anusuchi_id,
                titleName: hitTitle,
                isAnusuchi: hitIsAnusuchi,
                summaryNepali: `${cleanDocName} को ${secLabelShort}${hitTitle ? ` (${hitTitle})` : ''} पृष्ठ ${toDevaDigits(hitPage)} मा उल्लेख छ।`,
                includeDocNamePrefix: true,
              });

          finalSpoken = cleanSpokenNepali(spokenBody, { isConstitution: isDocConst });
          detailMarkdown = hitRow
            ? formatSingleSectionMarkdownLine(hitRow, hitRec)
            : `• *${secLabelShort}${hitTitle ? ` — ${hitTitle}` : ''}* (पृ. ${hitPage})${
                hitRec?.summaryNepali ? `\n  ${hitRec.summaryNepali}` : ''
              }`;
        }

        const singleDocRef: MatchedVoiceDocRef = {
          pdfPath: lockedDoc.path,
          pdfName: lockedDoc.filename,
          cleanTitle: cleanDocName,
          folderName: lockedDoc.folderName,
          page: hitPage,
          sectionSummaryLabel: shortCitation,
          fullSpokenText: finalSpoken,
        };

        return {
          action: wantsOpenVerb ? 'open_pdf' : wantsSearchFilterEarly ? 'search_dafa' : 'ask_question',
          params: {
            pdfPath: lockedDoc.path,
            sectionQuery: `${cleanDocName} ${secLabelShort}`,
            page: hitPage,
            question: transcript,
            language: lang,
          },
          searchScopeTier: scopeDecision.tier,
          searchScopeLabel: scopeDecision.scopeBadge,
          matchedPdfPath: lockedDoc.path,
          matchedPdfName: lockedDoc.filename,
          matchedPage: hitPage,
          matchedRow: hitRow,
          matchedDocs: [singleDocRef],
          spokenReply: finalSpoken,
          displayText: `**${cleanDocName}** (${shortCitation}, पृ. ${hitPage})\n${detailMarkdown}`,
        };
      }

      // Locked PDF explicitly matched, but that section number doesn't exist inside it — NEVER mix outside PDFs
      const missingMsg = cleanSpokenNepali(
        `${cleanDocName} भित्र ${secLabelShort} भेटिएन। कृपया दफा नम्बर एकपटक यकिन गरेर पुनः भन्नुहोस्।`,
        { isConstitution: isDocConst }
      );
      const singleDocRef: MatchedVoiceDocRef = {
        pdfPath: lockedDoc.path,
        pdfName: lockedDoc.filename,
        cleanTitle: cleanDocName,
        folderName: lockedDoc.folderName,
        page: '1',
        sectionSummaryLabel: secLabelShort,
        fullSpokenText: missingMsg,
      };
      return {
        action: 'ask_question',
        params: {
          pdfPath: lockedDoc.path,
          page: '1',
          question: transcript,
          language: lang,
        },
        searchScopeTier: scopeDecision.tier,
        searchScopeLabel: scopeDecision.scopeBadge,
        matchedPdfPath: lockedDoc.path,
        matchedPdfName: lockedDoc.filename,
        matchedPage: '1',
        matchedDocs: [singleDocRef],
        spokenReply: missingMsg,
        displayText: `**${cleanDocName}**\n\n${missingMsg}`,
      };
    }

    // Multi-part question strictly locked inside this single PDF
    if (queryPlan.isMultiPart && queryPlan.subIntents.length >= 2 && docRows.length > 0) {
      const lockedMultiRes = await resolveMultiPartScopedQuery(
        {
          ...scopedKb,
          documents: [lockedDoc],
          allRows: docRows,
          cachedDafaMap: dafaMap,
        },
        cleanDocName
      );
      if (lockedMultiRes) return lockedMultiRes;
    }

    // Tier 1B: PDF fixed + remaining topic keywords — STRICTLY locked to this PDF only (zero outside fallback!)
    if (targetMatch.residualTopicQuery) {
      const translitResidual =
        transliterateRomanLegalQuery(targetMatch.residualTopicQuery).trim() ||
        targetMatch.residualTopicQuery;
      const inDocHits = searchTopicInsideLockedDoc(
        translitResidual,
        docRows,
        dafaMap,
        canonicalIdx,
        6
      );
      const lockedPdfSum = findPdfSummaryRecord(
        lockedDoc.path,
        lockedDoc.filename,
        scopedKb.cachedPdfSummaries
      );

      // Fuse lexical/BM25 hits with semantic brain inside ONLY this locked PDF when needed
      const residualWordCount = translitResidual.split(/\s+/).filter(Boolean).length;
      const shouldFuseSemantic =
        docRows.length > 0 && (inDocHits.length < 3 || residualWordCount >= 2);
      const lockedHybrid = shouldFuseSemantic
        ? await querySemanticBrainHybrid(
            translitResidual,
            docRows,
            dafaMap,
            8,
            lockedPdfSum ? [lockedPdfSum] : [],
            analyzedIntent
          )
        : null;

      const mergedBySec = new Map<
        string,
        { row: LegalRow; rec?: StoredDafaSummaryRecord; score: number }
      >();
      const makeSecKey = (r: LegalRow) =>
        `${isAnusuchiRow(r) ? 'A' : 'S'}:${normalizeSectionLookupKey(
          getDisplaySectionId(r) || r.section_id || r.anusuchi_id || r.title_name || ''
        )}`;

      for (const h of inDocHits) {
        const k = makeSecKey(h.row);
        const prev = mergedBySec.get(k);
        if (!prev || h.score > prev.score) {
          mergedBySec.set(k, { row: h.row, rec: h.rec, score: h.score });
        }
      }

      if (lockedHybrid) {
        const hybridMin = lockedHybrid.usedSemanticAi ? 0.42 : 0.48;
        for (let i = 0; i < lockedHybrid.topHits.length; i++) {
          const hh = lockedHybrid.topHits[i];
          if (hh.score < hybridMin) continue;
          const k = makeSecKey(hh.row);
          const rec =
            findBestDafaRecordForRow(hh.row, dafaMap, canonicalIdx) ||
            dafaMap.get(buildDafaSummaryDocId(hh.row));
          const semPts = Math.round(hh.score * 220) + (i === 0 ? 25 : 0);
          const prev = mergedBySec.get(k);
          if (!prev) {
            mergedBySec.set(k, { row: hh.row, rec, score: semPts });
          } else {
            prev.score += Math.round(hh.score * 120);
          }
        }
      }

      for (const [k, item] of mergedBySec.entries()) {
        const delta = computeLearnedRuleDeltaForRow({ query: transcript, row: item.row }).totalDelta;
        if (delta !== 0) {
          item.score += delta;
          mergedBySec.set(k, item);
        }
      }

      const rankedLocked = Array.from(mergedBySec.values()).sort((a, b) => b.score - a.score);
      if (rankedLocked.length > 0) {
        const topLockedScore = rankedLocked[0].score;
        const chosenLocked = rankedLocked
          .filter((cand, idx) => idx === 0 || cand.score >= Math.max(45, topLockedScore * 0.40))
          .slice(0, 4);

        const buildLockedSectionItem = (cand: {
          row: LegalRow;
          rec?: StoredDafaSummaryRecord;
          score: number;
        }): {
          item: LocalPortalAiAnswerItem;
          spokenSingle: string;
          displayDetail: string;
          selectedLabel: string;
        } => {
          const pg = cand.row.title_page || cand.row.anusuchi_print_page || '1';
          const shortCit = formatSectionUnitShort(cand.row);
          const rawSecTitle = String(
            getDisplaySectionTitle(cand.row) || cand.row.title_name || cand.row.anusuchi_title || ''
          )
            .replace(
              /^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/,
              ''
            )
            .trim();

          if (cand.rec) {
            const focused = buildFocusedQuestionSpokenAndDisplay({
              analyzedQuery: analyzedIntent,
              pdfName: lockedDoc.filename,
              pdfPath: lockedDoc.path,
              folderName: lockedDoc.folderName,
              recordType: cand.row.type,
              sectionId: getDisplaySectionId(cand.row) || cand.row.section_id,
              anusuchiId: cand.row.anusuchi_id,
              titleName:
                getDisplaySectionTitle(cand.row) ||
                cand.row.title_name ||
                cand.row.anusuchi_title,
              page: pg,
              isAnusuchi: isAnusuchiRow(cand.row),
              summaryNepali: cand.rec.summaryNepali,
              updafaSummary: cand.rec.updafaSummary,
              updafaItems: cand.rec.updafaItems,
              keyObligations: cand.rec.keyObligations,
              maxSpokenChars: chosenLocked.length >= 2 ? 260 : 420,
            });
            const conciseSummary =
              focused.conciseSummary ||
              extractShortSpokenEssence(cand.row, cand.rec, cleanDocName, isDocConst, 200);
            return {
              spokenSingle: focused.spokenReply,
              displayDetail: focused.displayDetail,
              selectedLabel: focused.selectedLabel,
              item: {
                row: cand.row,
                dafaRec: cand.rec,
                pdfPath: lockedDoc.path,
                pdfName: lockedDoc.filename,
                cleanPdfTitle: cleanDocName,
                folderName: lockedDoc.folderName,
                sectionCitation: shortCit,
                sectionTitle: rawSecTitle,
                matchedUpdafaLabel: focused.matchedUpdafaLabel,
                matchedUpdafaTitle: focused.matchedUpdafaTitle,
                page: pg,
                conciseSummary,
                displayDetail: focused.displayDetail,
                spokenClause: focused.spokenReply,
                score: cand.score,
              },
            };
          }

          const fallbackEssence = extractShortSpokenEssence(
            cand.row,
            cand.rec,
            cleanDocName,
            isDocConst,
            190
          );
          const spokenFallback = cleanSpokenNepali(
            `${cleanDocName} को ${shortCit}${rawSecTitle ? ` (${rawSecTitle})` : ''} मा ${fallbackEssence}`,
            { isConstitution: isDocConst }
          );
          return {
            spokenSingle: spokenFallback,
            displayDetail: formatSingleSectionMarkdownLine(cand.row, cand.rec),
            selectedLabel: shortCit,
            item: {
              row: cand.row,
              dafaRec: cand.rec,
              pdfPath: lockedDoc.path,
              pdfName: lockedDoc.filename,
              cleanPdfTitle: cleanDocName,
              folderName: lockedDoc.folderName,
              sectionCitation: shortCit,
              sectionTitle: rawSecTitle,
              page: pg,
              conciseSummary: fallbackEssence,
              displayDetail: formatSingleSectionMarkdownLine(cand.row, cand.rec),
              spokenClause: spokenFallback,
              score: cand.score,
            },
          };
        };

        const builtLocked = chosenLocked.map(buildLockedSectionItem);
        const leadBuilt = builtLocked[0];
        const lead = chosenLocked[0];
        const leadPage = lead.row.title_page || lead.row.anusuchi_print_page || '1';
        const secBadges = joinNepaliList(
          builtLocked.map(b => b.item.sectionCitation)
        );

        let finalSpoken =
          builtLocked.length >= 2
            ? formatMultiPdfSpokenAnswer(builtLocked.map(b => b.item))
            : leadBuilt.spokenSingle;

        if (
          builtLocked.length === 1 &&
          !wantsFullDetails &&
          analyzedIntent.intent !== 'definition' &&
          !analyzedIntent.requestedUpdafaNum &&
          lead.rec
        ) {
          const concise = extractFocusedBodyForSection(
            lead.row,
            lead.rec,
            translitResidual
          );
          if (concise.length >= 25) {
            finalSpoken = cleanSpokenNepali(
              `${cleanDocName} को ${leadBuilt.selectedLabel} अनुसार, ${concise}`,
              { isConstitution: isDocConst }
            );
          }
        }

        const lockedMatchedDocs: MatchedVoiceDocRef[] = builtLocked.map((b, idx) => ({
          pdfPath: lockedDoc.path,
          pdfName: lockedDoc.filename,
          cleanTitle: cleanDocName,
          folderName: lockedDoc.folderName,
          page: b.item.page,
          sectionSummaryLabel: b.selectedLabel,
          fullSpokenText:
            idx === 0 && builtLocked.length === 1 ? finalSpoken : b.spokenSingle,
        }));

        const displayText =
          builtLocked.length >= 2
            ? `**${cleanDocName}** (${toDevaDigits(builtLocked.length)} वटा ${isDocConst ? 'धारा' : 'दफा'})\n\n${builtLocked
                .map((b, idx) => {
                  const upPart = b.item.matchedUpdafaLabel
                    ? ` › ${b.item.matchedUpdafaLabel}${
                        b.item.matchedUpdafaTitle ? ` (${b.item.matchedUpdafaTitle})` : ''
                      }`
                    : '';
                  return `**${toDevaDigits(idx + 1)}. ${b.item.sectionCitation}${
                    b.item.sectionTitle ? ` (${b.item.sectionTitle})` : ''
                  }${upPart}** (पृ. ${b.item.page})\n${b.item.conciseSummary}`;
                })
                .join('\n\n')}`
            : `**${cleanDocName}** (${leadBuilt.selectedLabel}, पृ. ${leadPage})\n${leadBuilt.displayDetail}`;

        return {
          action: wantsOpenVerb
            ? 'open_pdf'
            : wantsSearchFilterEarly
            ? 'search_dafa'
            : 'ask_question',
          params: {
            pdfPath: lockedDoc.path,
            sectionQuery: `${cleanDocName} ${translitResidual}`,
            page: leadPage,
            question: transcript,
            language: lang,
          },
          searchScopeTier: scopeDecision.tier,
          searchScopeLabel: scopeDecision.scopeBadge,
          matchedPdfPath: lockedDoc.path,
          matchedPdfName: lockedDoc.filename,
          matchedPage: leadPage,
          matchedRow: lead.row,
          matchedDocs: lockedMatchedDocs,
          spokenReply: finalSpoken,
          displayText,
        };
      }

      // Check locked PDF overview / keyPoints if user asked broadly inside this PDF
      if (lockedPdfSum) {
        const resTokens = toCoreTitleTokens(targetMatch.residualTopicQuery);
        const sumPool = [
          ...(lockedPdfSum.importantSections || []).map(
            s => `${s.reference}: ${s.title} — ${s.summary}`
          ),
          ...(lockedPdfSum.keyPoints || []),
          lockedPdfSum.overview || '',
        ].filter(Boolean);
        const matchedSumLines = sumPool.filter(line => {
          const ln = foldNepaliPhonetic(normalizeSearchText(line));
          return resTokens.some(rt => ln.includes(foldNepaliPhonetic(rt)));
        });
        if (matchedSumLines.length > 0) {
          const joined = matchedSumLines.slice(0, 3).join(' । ');
          const finalSpoken = cleanSpokenNepali(`${cleanDocName} अनुसार, ${joined}`, {
            isConstitution: isDocConst,
          });
          return {
            action: 'ask_question',
            params: {
              pdfPath: lockedDoc.path,
              question: transcript,
              language: lang,
            },
            searchScopeTier: scopeDecision.tier,
            searchScopeLabel: scopeDecision.scopeBadge,
            matchedPdfPath: lockedDoc.path,
            matchedPdfName: lockedDoc.filename,
            spokenReply: finalSpoken,
            displayText: `**${cleanDocName}**\n\n${matchedSumLines.slice(0, 3).map(l => `• ${l}`).join('\n')}`,
          };
        }
      }

      // Strict PDF Lock: 0 hits inside this target PDF -> report clearly without searching ANY outside PDF!
      const notFoundInPdf = cleanSpokenNepali(
        `“${cleanDocName}” भित्र “${targetMatch.residualTopicQuery}” सम्बन्धी विषय भेटिएन। अन्य PDF को विवरण यस खोजमा समेटिएको छैन।`,
        { isConstitution: isDocConst }
      );
      return {
        action: 'ask_question',
        params: {
          pdfPath: lockedDoc.path,
          question: transcript,
          language: lang,
        },
        searchScopeTier: scopeDecision.tier,
        searchScopeLabel: scopeDecision.scopeBadge,
        matchedPdfPath: lockedDoc.path,
        matchedPdfName: lockedDoc.filename,
        spokenReply: notFoundInPdf,
        displayText: `**${cleanDocName}**\n\n${notFoundInPdf}`,
      };
    } else {
      // Tier 1C: Only the specific PDF was named (no section number and no extra topic)
      const requestedPage = explicitPage || '1';
      const pdfSum = findPdfSummaryRecord(lockedDoc.path, lockedDoc.filename, scopedKb.cachedPdfSummaries);
      let fallbackOverview = '';
      if (!pdfSum?.overview && docRows.length > 0) {
        const sampleTopics = docRows
          .slice(0, 4)
          .map(r => getDisplaySectionTitle(r) || r.title_name || r.anusuchi_title || '')
          .filter(Boolean);
        const topicText = sampleTopics.length > 0
          ? ` यसका मुख्य विषयहरूमा ${joinNepaliList(sampleTopics.slice(0, 3))} लगायत पर्दछन्।`
          : '';
        fallbackOverview = `यस दस्तावेजमा कुल ${toDevaDigits(docRows.length)} दफा तथा अनुसूची विवरण उपलब्ध छन्।${topicText}`;
      }
      const overviewText = pdfSum?.overview || fallbackOverview;
      const intro = overviewText ? ` संक्षिप्त विवरण: ${overviewText.slice(0, 500)}` : '';
      const spoken = cleanSpokenNepali(
        lang === 'en'
          ? `Opening ${cleanDocName} on page ${requestedPage}.${intro}`
          : `${cleanDocName}${wantsOpenVerb ? ' खोलिएको छ' : ''}।${intro}`,
        { isConstitution: isDocConst }
      );
      const singleDocRef: MatchedVoiceDocRef = {
        pdfPath: lockedDoc.path,
        pdfName: lockedDoc.filename,
        cleanTitle: cleanDocName,
        folderName: lockedDoc.folderName,
        page: requestedPage,
        sectionSummaryLabel: `पृष्ठ ${toDevaDigits(requestedPage)}`,
        fullSpokenText: spoken,
      };
      return {
        action: wantsOpenVerb ? 'open_pdf' : 'ask_question',
        params: {
          pdfPath: lockedDoc.path,
          page: requestedPage,
          language: lang,
        },
        searchScopeTier: scopeDecision.tier,
        searchScopeLabel: scopeDecision.scopeBadge,
        matchedPdfPath: lockedDoc.path,
        matchedPdfName: lockedDoc.filename,
        matchedPage: requestedPage,
        matchedDocs: [singleDocRef],
        spokenReply: spoken,
        displayText: `**${cleanDocName}** (पृष्ठ ${requestedPage})${
          overviewText ? `\n\n${overviewText}` : ' खोलियो।'
        }`,
      };
    }
  }

  // Fallback loose open-PDF match when user explicitly said an open/show verb without a section number
  const docMatch = matchBestDocument(queryForScopedSearch, scopedKb.documents);
  if (docMatch && wantsOpenVerb && !hasSectionNumber) {
    const requestedPage = explicitPage || '1';
    const cleanDocName = cleanPdfTitleForSpeech(docMatch.doc.filename) || docMatch.doc.filename;
    const isDocConst = isConstitutionDocument({ pdfName: docMatch.doc.filename, pdfPath: docMatch.doc.path });
    const pdfSum = findPdfSummaryRecord(docMatch.doc.path, docMatch.doc.filename, scopedKb.cachedPdfSummaries);
    const intro = pdfSum?.overview ? ` संक्षिप्त विवरण: ${pdfSum.overview.slice(0, 400)}` : '';
    return {
      action: 'open_pdf',
      params: {
        pdfPath: docMatch.doc.path,
        page: requestedPage,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      matchedPdfPath: docMatch.doc.path,
      matchedPdfName: docMatch.doc.filename,
      matchedPage: requestedPage,
      spokenReply: cleanSpokenNepali(
        lang === 'en'
          ? `Opening ${cleanDocName} on page ${requestedPage}.${intro}`
          : `${cleanDocName} खोलिएको छ।${intro}`,
        { isConstitution: isDocConst }
      ),
      displayText: `**${cleanDocName}** (पृष्ठ ${requestedPage}) खोलियो।${
        pdfSum?.overview ? `\n\n${pdfSum.overview}` : ''
      }`,
    };
  }

  // 6.8 Multi-Part Question Analyzer (up to 3 sub-intents inside scopedKb: Folder / Multi-Folder / All-84)
  if (queryPlan.isMultiPart && queryPlan.subIntents.length >= 2 && !hasSectionNumber && !wantsOpenVerb) {
    const multiPayload = await resolveMultiPartScopedQuery(scopedKb);
    if (multiPayload) {
      return multiPayload;
    }
  }

  // 7. Search portal sections/summaries grouped by canonical document (strictly inside scopedKb if a folder is targeted!)
  const { docGroups, matchedPdfSummaries } = groupPortalSearchMatchesByDocument(
    queryForScopedSearch,
    scopedKb,
    6
  );
  const wantsSearchFilter = /(खोज|खोजिदेऊ|देखाऊ|search|find|filter)/i.test(lower);
  const wantsLocationOverview = /(कहाँ|कुन|कति|व्यवस्था|byabastha|kaha|kun)/i.test(transcript);

  // If query is a multi-word or intent-driven semantic question without section numbers,
  // check the Hybrid Semantic AI Brain (MiniLM-L12-v2 q4 + enriched summary coverage + intent reranking)
  let preferHybridOverWeakKeyword = false;
  let precomputedHybrid: Awaited<ReturnType<typeof querySemanticBrainHybrid>> | null = null;
  const wordCount = queryForScopedSearch.split(/\s+/).filter(Boolean).length;
  if (
    !hasSectionNumber &&
    !wantsOpenVerb &&
    (wordCount >= 3 ||
      analyzedIntent.intent !== 'general' ||
      docGroups.length === 0 ||
      (docGroups.length > 0 && wordCount >= 2 && docGroups[0].bestMatchedKeywords <= 1))
  ) {
    precomputedHybrid = await querySemanticBrainHybrid(
      queryForScopedSearch,
      scopedKb.allRows,
      scopedKb.cachedDafaMap,
      8,
      scopedKb.cachedPdfSummaries,
      analyzedIntent
    );
    if (docGroups.length > 0 && precomputedHybrid.bestRow) {
      const topHybridScore = precomputedHybrid.topHits[0]?.score ?? 0;
      const hybridTitle = `${precomputedHybrid.bestRow.pdf_name || ''} ${precomputedHybrid.bestRow.title_name || ''}`;
      const doc0Title = `${docGroups[0].pdfName} ${docGroups[0].sections[0]?.row?.title_name || ''}`;
      const hybridIsDef = /परिभाषा|अर्थ|स्पष्टीकरण/.test(precomputedHybrid.bestRow.title_name || '');
      const doc0IsDef = /परिभाषा|अर्थ|स्पष्टीकरण/.test(docGroups[0].sections[0]?.row?.title_name || '');
      const hybridIsDifferentDoc =
        canonicalDedupDocKey(
          precomputedHybrid.bestRow.pdf_name || precomputedHybrid.bestRow.pdf_path
        ) !== docGroups[0].canonKey;
      const isWeakKeywordGroup =
        docGroups[0].bestMatchedKeywords <= 1 ||
        docGroups[0].bestScore < 160 ||
        (wordCount >= 3 && docGroups[0].bestMatchedKeywords <= 2);

      if (analyzedIntent.intent === 'definition' && hybridIsDef && !doc0IsDef && topHybridScore >= 0.42) {
        preferHybridOverWeakKeyword = true;
      } else if (
        analyzedIntent.intent === 'process_purja' &&
        !hybridIsDef &&
        doc0IsDef &&
        topHybridScore >= 0.42
      ) {
        preferHybridOverWeakKeyword = true;
      } else if (precomputedHybrid.usedSemanticAi && topHybridScore >= 0.42) {
        if (isWeakKeywordGroup || hybridIsDifferentDoc) {
          preferHybridOverWeakKeyword = true;
        }
      } else if (
        docGroups[0].bestMatchedKeywords <= 1
          ? topHybridScore >= 0.56
          : hybridIsDifferentDoc &&
            topHybridScore >= 0.68 &&
            ((/रिसवत|भ्रष्टाचार|जबर्जस्ती करणी|कर्तव्य ज्यान/.test(hybridTitle) &&
              !/रिसवत|भ्रष्टाचार/.test(doc0Title)) ||
              isWeakKeywordGroup)
      ) {
        preferHybridOverWeakKeyword = true;
      }
    }
  }

  if (docGroups.length > 0 && !preferHybridOverWeakKeyword) {
    // Hydrate missing dafa shards for the top 3 distinct PDF groups so full updafa summaries are ready
    let branchDafaMap = scopedKb.cachedDafaMap;
    let branchIdx = getCachedCanonicalDafaLookupIndex(branchDafaMap);
    if (typeof fetch === 'function') {
      const missingPaths = Array.from(
        new Set(
          docGroups
            .slice(0, 3)
            .filter(g => !g.sections[0]?.rec)
            .map(g => g.pdfPath || g.pdfName)
            .filter(Boolean)
        )
      );
      if (missingPaths.length > 0) {
        const shards = await Promise.all(missingPaths.map(p => loadPdfShardFast(p)));
        const merged = new Map(branchDafaMap);
        let added = false;
        for (const items of shards) {
          if (Array.isArray(items)) {
            for (const item of items) {
              if (item?.docId && !merged.has(item.docId)) {
                merged.set(item.docId, item);
                added = true;
              }
            }
          }
        }
        if (added) {
          branchDafaMap = merged;
          branchIdx = getCachedCanonicalDafaLookupIndex(merged);
          for (const g of docGroups.slice(0, 3)) {
            for (const sHit of g.sections) {
              if (!sHit.rec) {
                sHit.rec =
                  findBestDafaRecordForRow(sHit.row, branchDafaMap, branchIdx) ||
                  branchDafaMap.get(buildDafaSummaryDocId(sHit.row));
              }
            }
          }
        }
      }
    }

    const primaryGroup = docGroups[0];
    const leadHit = primaryGroup.sections[0];
    const topPage = leadHit.row.title_page || leadHit.row.anusuchi_print_page || '1';

    const buildAnswerForSection = (
      grp: GroupedPortalDocMatch,
      sHit: GroupedPortalSectionHit,
      maxSpokenChars = 420
    ): {
      spoken: string;
      displayDetail: string;
      sectionLabel: string;
      aiItem: LocalPortalAiAnswerItem;
    } => {
      const pg = sHit.row.title_page || sHit.row.anusuchi_print_page || '1';
      const rawSecTitle = String(
        getDisplaySectionTitle(sHit.row) || sHit.row.title_name || sHit.row.anusuchi_title || ''
      )
        .replace(
          /^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/,
          ''
        )
        .trim();
      const shortSecCit = formatSectionUnitShort(sHit.row);

      if (sHit.rec) {
        const focused = buildFocusedQuestionSpokenAndDisplay({
          analyzedQuery: analyzedIntent,
          pdfName: grp.pdfName,
          pdfPath: grp.pdfPath,
          folderName: grp.folderName,
          recordType: sHit.row.type,
          sectionId: getDisplaySectionId(sHit.row) || sHit.row.section_id,
          anusuchiId: sHit.row.anusuchi_id,
          titleName:
            getDisplaySectionTitle(sHit.row) || sHit.row.title_name || sHit.row.anusuchi_title,
          page: pg,
          isAnusuchi: isAnusuchiRow(sHit.row),
          summaryNepali: sHit.rec.summaryNepali,
          updafaSummary: sHit.rec.updafaSummary,
          updafaItems: sHit.rec.updafaItems,
          keyObligations: sHit.rec.keyObligations,
          maxSpokenChars,
        });
        return {
          spoken: focused.spokenReply,
          displayDetail: focused.displayDetail,
          sectionLabel: focused.selectedLabel,
          aiItem: {
            row: sHit.row,
            dafaRec: sHit.rec,
            pdfPath: grp.pdfPath,
            pdfName: grp.pdfName,
            cleanPdfTitle: grp.cleanTitle,
            folderName: grp.folderName,
            sectionCitation: shortSecCit,
            sectionTitle: rawSecTitle,
            matchedUpdafaLabel: focused.matchedUpdafaLabel,
            matchedUpdafaTitle: focused.matchedUpdafaTitle,
            page: pg,
            conciseSummary:
              focused.conciseSummary ||
              extractShortSpokenEssence(sHit.row, sHit.rec, grp.cleanTitle, grp.isConstitution, 220),
            displayDetail: focused.displayDetail,
            spokenClause: focused.spokenReply,
            score: sHit.score,
          },
        };
      }

      const fallbackEssence = extractShortSpokenEssence(
        sHit.row,
        sHit.rec,
        grp.cleanTitle,
        grp.isConstitution,
        210
      );
      const fullSpoken = cleanSpokenNepali(
        `${grp.cleanTitle} को ${shortSecCit}${rawSecTitle ? ` (${rawSecTitle})` : ''} अनुसार, ${fallbackEssence}`,
        { isConstitution: grp.isConstitution }
      );
      return {
        spoken: fullSpoken,
        displayDetail: formatSingleSectionMarkdownLine(sHit.row, sHit.rec),
        sectionLabel: shortSecCit,
        aiItem: {
          row: sHit.row,
          dafaRec: sHit.rec,
          pdfPath: grp.pdfPath,
          pdfName: grp.pdfName,
          cleanPdfTitle: grp.cleanTitle,
          folderName: grp.folderName,
          sectionCitation: shortSecCit,
          sectionTitle: rawSecTitle,
          page: pg,
          conciseSummary: fallbackEssence,
          displayDetail: formatSingleSectionMarkdownLine(sHit.row, sHit.rec),
          spokenClause: fullSpoken,
          score: sHit.score,
        },
      };
    };

    const buildAnswerForGroup = (grp: GroupedPortalDocMatch) =>
      buildAnswerForSection(grp, grp.sections[0]);

    const primaryBuilt = buildAnswerForGroup(primaryGroup);

    const builtGroups = docGroups.slice(0, 3).map((grp, idx) => ({
      grp,
      built: idx === 0 ? primaryBuilt : buildAnswerForGroup(grp),
    }));

    let matchedDocs: MatchedVoiceDocRef[] = builtGroups.map(({ grp, built }) => {
      const lead = grp.sections[0];
      return {
        pdfPath: grp.pdfPath,
        pdfName: grp.pdfName,
        cleanTitle: grp.cleanTitle,
        folderName: grp.folderName,
        page: lead.row.title_page || lead.row.anusuchi_print_page || '1',
        sectionSummaryLabel: built.sectionLabel,
        fullSpokenText: built.spoken,
      };
    });

    let finalSpokenReply = primaryBuilt.spoken;
    let displayBlocks: string[] = [];

    const secondDocIsStrong =
      docGroups.length >= 2 &&
      (docGroups[1].bestScore >= Math.max(45, docGroups[0].bestScore * 0.48) ||
        scopeDecision.tier === 3 ||
        (scopeDecision.tier === 1 && scopeDecision.folderLabels.length >= 2));

    const showNumberedMultiDoc =
      docGroups.length >= 2 &&
      !(wantsOpenVerb && hasSectionNumber) &&
      (wantsLocationOverview || !analyzedIntent.isTargetedQuestion || secondDocIsStrong);

    if (showNumberedMultiDoc) {
      const strongMulti = builtGroups.filter(
        ({ grp }, idx) =>
          idx === 0 ||
          grp.bestScore >= Math.max(45, docGroups[0].bestScore * 0.45) ||
          scopeDecision.tier === 3 ||
          (scopeDecision.tier === 1 && scopeDecision.folderLabels.length >= 2)
      );
      const chosenMulti = strongMulti.length >= 2 ? strongMulti : builtGroups.slice(0, 2);

      displayBlocks = chosenMulti.map(({ grp, built }, idx) => {
        const leadPg = grp.sections[0].row.title_page || grp.sections[0].row.anusuchi_print_page || '१';
        const upPart = built.aiItem.matchedUpdafaLabel
          ? ` › ${built.aiItem.matchedUpdafaLabel}${
              built.aiItem.matchedUpdafaTitle ? ` (${built.aiItem.matchedUpdafaTitle})` : ''
            }`
          : '';
        return `**${toDevaDigits(idx + 1)}. ${grp.cleanTitle}** — **${built.aiItem.sectionCitation}${
          built.aiItem.sectionTitle ? ` (${built.aiItem.sectionTitle})` : ''
        }${upPart}** (पृ. ${leadPg})\n${built.aiItem.conciseSummary}`;
      });

      finalSpokenReply = formatMultiPdfSpokenAnswer(chosenMulti.map(c => c.built.aiItem));
    } else if (
      primaryGroup.sections.length >= 2 &&
      !hasSectionNumber &&
      !wantsOpenVerb
    ) {
      const leadSecScore = primaryGroup.sections[0].score || 0;
      const strongSameDocSecs = primaryGroup.sections
        .filter((sec, idx) => idx === 0 || sec.score >= Math.max(45, leadSecScore * 0.40))
        .slice(0, 4);

      if (strongSameDocSecs.length >= 2) {
        const secBuiltList = strongSameDocSecs.map(sec =>
          buildAnswerForSection(primaryGroup, sec, 260)
        );
        finalSpokenReply = formatMultiPdfSpokenAnswer(secBuiltList.map(b => b.aiItem));
        displayBlocks = [
          `**${primaryGroup.cleanTitle}** (${toDevaDigits(secBuiltList.length)} वटा ${
            primaryGroup.isConstitution ? 'धारा' : 'दफा'
          })`,
          ...secBuiltList.map((b, idx) => {
            const upPart = b.aiItem.matchedUpdafaLabel
              ? ` › ${b.aiItem.matchedUpdafaLabel}${
                  b.aiItem.matchedUpdafaTitle ? ` (${b.aiItem.matchedUpdafaTitle})` : ''
                }`
              : '';
            return `**${toDevaDigits(idx + 1)}. ${b.aiItem.sectionCitation}${
              b.aiItem.sectionTitle ? ` (${b.aiItem.sectionTitle})` : ''
            }${upPart}** (पृ. ${b.aiItem.page})\n${b.aiItem.conciseSummary}`;
          }),
        ];
        matchedDocs = secBuiltList.map(b => ({
          pdfPath: primaryGroup.pdfPath,
          pdfName: primaryGroup.pdfName,
          cleanTitle: primaryGroup.cleanTitle,
          folderName: primaryGroup.folderName,
          page: b.aiItem.page,
          sectionSummaryLabel: b.sectionLabel,
          fullSpokenText: b.spoken,
        }));
      } else {
        displayBlocks = builtGroups.map(({ grp, built }, idx) => {
          const leadPg = grp.sections[0].row.title_page || grp.sections[0].row.anusuchi_print_page || '१';
          const headerPrefix = docGroups.length >= 2 ? `${toDevaDigits(idx + 1)}. ` : '';
          return `**${headerPrefix}${grp.cleanTitle}** (${built.sectionLabel}, पृ. ${leadPg})\n${built.displayDetail}`;
        });
      }
    } else {
      displayBlocks = builtGroups.map(({ grp, built }, idx) => {
        const leadPg = grp.sections[0].row.title_page || grp.sections[0].row.anusuchi_print_page || '१';
        const headerPrefix = docGroups.length >= 2 ? `${toDevaDigits(idx + 1)}. ` : '';
        return `**${headerPrefix}${grp.cleanTitle}** (${built.sectionLabel}, पृ. ${leadPg})\n${built.displayDetail}`;
      });
    }

    const shouldOpenExactPdf = wantsOpenVerb && hasSectionNumber;
    const action: VoiceActionPayload['action'] = shouldOpenExactPdf
      ? 'open_pdf'
      : wantsSearchFilter
      ? 'search_dafa'
      : 'ask_question';

    return {
      action,
      params: {
        pdfPath: primaryGroup.pdfPath,
        sectionQuery: transcript,
        page: topPage,
        question: transcript,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      matchedPdfPath: primaryGroup.pdfPath,
      matchedPdfName: primaryGroup.pdfName,
      matchedPage: topPage,
      matchedRow: leadHit.row,
      matchedDocs,
      spokenReply: finalSpokenReply,
      displayText: displayBlocks.join('\n\n'),
    };
  }

  // 7.5 Hybrid Semantic AI Brain (strictly inside scopedKb when a folder is locked!)
  const rawHybridRes =
    precomputedHybrid ??
    (await querySemanticBrainHybrid(
      queryForScopedSearch,
      scopedKb.allRows,
      scopedKb.cachedDafaMap,
      10,
      scopedKb.cachedPdfSummaries,
      analyzedIntent
    ));
  const adjustedHybridTopHits = rawHybridRes.topHits
    .map(h => {
      const delta = computeLearnedRuleDeltaForRow({ query: transcript, row: h.row }).totalDelta;
      const adjustedScore = h.score + delta / 450;
      return { ...h, score: adjustedScore };
    })
    .sort((a, b) => b.score - a.score);
  const hybridRes = {
    ...rawHybridRes,
    bestRow: adjustedHybridTopHits[0]?.row ?? rawHybridRes.bestRow,
    topHits: adjustedHybridTopHits,
  };
  const topHybridScore = hybridRes.topHits[0]?.score ?? 0;
  const hybridMeetsThreshold =
    Boolean(hybridRes.bestRow) && (!hybridRes.usedSemanticAi || topHybridScore >= 0.42);
  if (hybridRes.bestRow && hybridMeetsThreshold) {
    const bestRow = hybridRes.bestRow;
    const isSchedule = isAnusuchiRow(bestRow);
    const exactPage = isSchedule
      ? bestRow.anusuchi_print_page || bestRow.title_page || '1'
      : bestRow.title_page || bestRow.anusuchi_print_page || '1';
    const cleanDocTitle = cleanPdfTitleForSpeech(bestRow.pdf_name) || bestRow.pdf_name;

    // Collect top 1–3 distinct PDFs from hybridRes.topHits whose scores are genuinely strong
    const distinctHybridHits: Array<{ row: LegalRow; score: number }> = [];
    const seenHybridDocKeys = new Set<string>();
    for (let i = 0; i < hybridRes.topHits.length; i++) {
      const h = hybridRes.topHits[i];
      if (i > 0 && h.score < Math.max(0.42, topHybridScore * 0.72)) continue;
      const dKey = canonicalDedupDocKey(h.row.pdf_name || h.row.pdf_path) || h.row.pdf_path;
      if (seenHybridDocKeys.has(dKey)) continue;
      seenHybridDocKeys.add(dKey);
      distinctHybridHits.push({ row: h.row, score: h.score });
      if (distinctHybridHits.length >= 3) break;
    }

    // Hydrate dafa shards in parallel for the top distinct PDFs so updafaItems & full summaries are available
    let activeDafaMap = kb.cachedDafaMap;
    let activeIdx = getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(activeDafaMap);

    if (typeof fetch === 'function') {
      const missingPaths = Array.from(
        new Set(
          distinctHybridHits
            .filter(
              h =>
                !(
                  findBestDafaRecordForRow(h.row, activeDafaMap, activeIdx) ||
                  activeDafaMap.get(buildDafaSummaryDocId(h.row))
                )
            )
            .map(h => h.row.pdf_path || h.row.pdf_name)
            .filter(Boolean)
        )
      );
      if (missingPaths.length > 0) {
        try {
          const shardLists = await Promise.all(missingPaths.map(p => loadPdfShardFast(p)));
          const merged = new Map(activeDafaMap);
          let added = false;
          for (const shardItems of shardLists) {
            if (Array.isArray(shardItems) && shardItems.length > 0) {
              for (const rec of shardItems) {
                if (rec?.docId && !merged.has(rec.docId)) {
                  merged.set(rec.docId, rec);
                  added = true;
                }
              }
            }
          }
          if (added) {
            activeDafaMap = merged;
            activeIdx = getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(merged);
          }
        } catch {
          // Offline / non-browser fallback
        }
      }
    }

    const bestRec =
      findBestDafaRecordForRow(bestRow, activeDafaMap, activeIdx) ||
      activeDafaMap.get(buildDafaSummaryDocId(bestRow));

    const buildSemanticHitOutput = (
      row: LegalRow,
      rec: StoredDafaSummaryRecord | undefined,
      pg: string,
      hitScore = 1
    ): {
      spoken: string;
      detail: string;
      secLabel: string;
      aiItem: LocalPortalAiAnswerItem;
    } => {
      const isRowConst = isConstitutionDocument({
        pdfName: row.pdf_name,
        pdfPath: row.pdf_path,
        folderName: row.folder_name,
      });
      const rTitle = cleanPdfTitleForSpeech(row.pdf_name) || row.pdf_name;
      const rawSecTitle = String(
        getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || ''
      )
        .replace(
          /^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/,
          ''
        )
        .trim();
      const shortUnit = formatSectionUnitShort(row);

      if (rec) {
        const focused = buildFocusedQuestionSpokenAndDisplay({
          analyzedQuery: analyzedIntent,
          pdfName: row.pdf_name,
          pdfPath: row.pdf_path,
          folderName: row.folder_name,
          recordType: row.type,
          sectionId: getDisplaySectionId(row) || row.section_id,
          anusuchiId: row.anusuchi_id,
          titleName: getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title,
          page: pg,
          isAnusuchi: isAnusuchiRow(row),
          summaryNepali: rec.summaryNepali,
          updafaSummary: rec.updafaSummary,
          updafaItems: rec.updafaItems,
          keyObligations: rec.keyObligations,
        });
        return {
          spoken: focused.spokenReply,
          detail: focused.displayDetail,
          secLabel: focused.selectedLabel,
          aiItem: {
            row,
            dafaRec: rec,
            pdfPath: row.pdf_path,
            pdfName: row.pdf_name,
            cleanPdfTitle: rTitle,
            folderName: row.folder_name,
            sectionCitation: shortUnit,
            sectionTitle: rawSecTitle,
            matchedUpdafaLabel: focused.matchedUpdafaLabel,
            matchedUpdafaTitle: focused.matchedUpdafaTitle,
            page: pg,
            conciseSummary:
              focused.conciseSummary ||
              extractShortSpokenEssence(row, rec, rTitle, isRowConst, 220),
            displayDetail: focused.displayDetail,
            spokenClause: focused.spokenReply,
            score: hitScore,
          },
        };
      }

      const fallbackEssence = `${rawSecTitle || shortUnit} सम्बन्धी व्यवस्था उल्लेख छ।`;
      const spokenLine = cleanSpokenNepali(
        `${rTitle} को ${shortUnit}${rawSecTitle ? ` (${rawSecTitle})` : ''} मा ${fallbackEssence}`,
        { isConstitution: isRowConst }
      );
      return {
        spoken: spokenLine,
        detail: formatSingleSectionMarkdownLine(row, rec),
        secLabel: shortUnit,
        aiItem: {
          row,
          dafaRec: rec,
          pdfPath: row.pdf_path,
          pdfName: row.pdf_name,
          cleanPdfTitle: rTitle,
          folderName: row.folder_name,
          sectionCitation: shortUnit,
          sectionTitle: rawSecTitle,
          page: pg,
          conciseSummary: fallbackEssence,
          displayDetail: formatSingleSectionMarkdownLine(row, rec),
          spokenClause: spokenLine,
          score: hitScore,
        },
      };
    };

    const bestOut = buildSemanticHitOutput(bestRow, bestRec, exactPage, topHybridScore);
    const multiOuts = distinctHybridHits.map((h, idx) => {
      if (idx === 0) return bestOut;
      const pg = isAnusuchiRow(h.row)
        ? h.row.anusuchi_print_page || h.row.title_page || '1'
        : h.row.title_page || h.row.anusuchi_print_page || '1';
      const rec =
        findBestDafaRecordForRow(h.row, activeDafaMap, activeIdx) ||
        activeDafaMap.get(buildDafaSummaryDocId(h.row));
      return buildSemanticHitOutput(h.row, rec, pg, h.score);
    });

    const isSinglePdfLocked =
      scopeDecision.tier === 1 && scopeDecision.folderLabels.length === 1;
    const topHybridDocKey =
      canonicalDedupDocKey(bestRow.pdf_name || bestRow.pdf_path) || bestRow.pdf_path;

    // If locked to 1 PDF or only 1 distinct PDF appeared strongly, collect up to 4 strong distinct sections from that PDF
    const samePdfHybridOuts = (() => {
      if (!(isSinglePdfLocked || multiOuts.length === 1) || hasSectionNumber) return [];
      const out: ReturnType<typeof buildSemanticHitOutput>[] = [];
      const seenSec = new Set<string>();
      for (let i = 0; i < hybridRes.topHits.length; i++) {
        const h = hybridRes.topHits[i];
        if (i > 0 && h.score < Math.max(0.42, topHybridScore * 0.72)) continue;
        const dKey = canonicalDedupDocKey(h.row.pdf_name || h.row.pdf_path) || h.row.pdf_path;
        if (dKey !== topHybridDocKey) continue;
        const sKey = `${isAnusuchiRow(h.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
          getDisplaySectionId(h.row) || h.row.section_id || h.row.anusuchi_id || h.row.title_name || ''
        )}`;
        if (seenSec.has(sKey)) continue;
        seenSec.add(sKey);
        const pg = isAnusuchiRow(h.row)
          ? h.row.anusuchi_print_page || h.row.title_page || '1'
          : h.row.title_page || h.row.anusuchi_print_page || '1';
        const rec =
          findBestDafaRecordForRow(h.row, activeDafaMap, activeIdx) ||
          activeDafaMap.get(buildDafaSummaryDocId(h.row));
        out.push(buildSemanticHitOutput(h.row, rec, pg, h.score));
        if (out.length >= 4) break;
      }
      return out;
    })();

    const useSamePdfMultiSec = samePdfHybridOuts.length >= 2;
    const useMultiPdfReply = !isSinglePdfLocked && !useSamePdfMultiSec && multiOuts.length >= 2;
    const activeOuts = useSamePdfMultiSec ? samePdfHybridOuts : useMultiPdfReply ? multiOuts : [bestOut];
    const finalSpoken =
      activeOuts.length >= 2
        ? formatMultiPdfSpokenAnswer(activeOuts.map(o => o.aiItem))
        : bestOut.spoken;
    const shortCit = bestOut.secLabel;
    const isBestRowConst = isConstitutionDocument({
      pdfName: bestRow.pdf_name,
      pdfPath: bestRow.pdf_path,
      folderName: bestRow.folder_name,
    });
    const displayText = useSamePdfMultiSec
      ? `**${cleanDocTitle}** (${toDevaDigits(samePdfHybridOuts.length)} वटा ${
          isBestRowConst ? 'धारा' : 'दफा'
        })\n\n${samePdfHybridOuts
          .map((o, idx) => {
            const upPart = o.aiItem.matchedUpdafaLabel
              ? ` › ${o.aiItem.matchedUpdafaLabel}${
                  o.aiItem.matchedUpdafaTitle ? ` (${o.aiItem.matchedUpdafaTitle})` : ''
                }`
              : '';
            return `**${toDevaDigits(idx + 1)}. ${o.aiItem.sectionCitation}${
              o.aiItem.sectionTitle ? ` (${o.aiItem.sectionTitle})` : ''
            }${upPart}** (पृ. ${o.aiItem.page})\n${o.aiItem.conciseSummary}`;
          })
          .join('\n\n')}`
      : useMultiPdfReply
      ? multiOuts
          .map((o, idx) => {
            const upPart = o.aiItem.matchedUpdafaLabel
              ? ` › ${o.aiItem.matchedUpdafaLabel}${
                  o.aiItem.matchedUpdafaTitle ? ` (${o.aiItem.matchedUpdafaTitle})` : ''
                }`
              : '';
            return `**${toDevaDigits(idx + 1)}. ${o.aiItem.cleanPdfTitle}** — **${o.aiItem.sectionCitation}${
              o.aiItem.sectionTitle ? ` (${o.aiItem.sectionTitle})` : ''
            }${upPart}** (पृ. ${o.aiItem.page})\n${o.aiItem.conciseSummary}`;
          })
          .join('\n\n')
      : `**${cleanDocTitle}** (${shortCit}, पृ. ${exactPage})\n${bestOut.detail}`;

    const matchedDocs: MatchedVoiceDocRef[] = [];
    if (useSamePdfMultiSec) {
      for (const o of samePdfHybridOuts) {
        matchedDocs.push({
          pdfPath: o.aiItem.pdfPath,
          pdfName: o.aiItem.pdfName,
          cleanTitle: o.aiItem.cleanPdfTitle,
          folderName: o.aiItem.folderName,
          page: o.aiItem.page,
          sectionSummaryLabel: o.secLabel,
          fullSpokenText: o.spoken,
        });
      }
    } else {
      const seenDocKeys = new Set<string>();
      const seenSectionKeys = new Set<string>();
      const pushSemanticChip = (hitRow: LegalRow, hitScore: number) => {
        const pg = isAnusuchiRow(hitRow)
          ? hitRow.anusuchi_print_page || hitRow.title_page || '1'
          : hitRow.title_page || hitRow.anusuchi_print_page || '1';
        const chipRec =
          findBestDafaRecordForRow(hitRow, activeDafaMap, activeIdx) ||
          activeDafaMap.get(buildDafaSummaryDocId(hitRow));
        const chipTitle = cleanPdfTitleForSpeech(hitRow.pdf_name) || hitRow.pdf_name;
        const chipOut =
          matchedDocs.length === 0
            ? bestOut
            : buildSemanticHitOutput(hitRow, chipRec, pg, hitScore);
        matchedDocs.push({
          pdfPath: hitRow.pdf_path,
          pdfName: hitRow.pdf_name,
          cleanTitle: chipTitle,
          folderName: hitRow.folder_name,
          page: pg,
          sectionSummaryLabel: chipOut.secLabel,
          fullSpokenText: chipOut.spoken,
        });
      };

      for (const h of hybridRes.topHits) {
        const dKey = canonicalDedupDocKey(h.row.pdf_name || h.row.pdf_path) || h.row.pdf_path;
        const sKey = `${dKey}::${isAnusuchiRow(h.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
          getDisplaySectionId(h.row) || h.row.section_id || h.row.anusuchi_id || h.row.title_name || ''
        )}`;
        if (seenDocKeys.has(dKey)) continue;
        seenDocKeys.add(dKey);
        seenSectionKeys.add(sKey);
        pushSemanticChip(h.row, h.score);
        if (matchedDocs.length >= 3) break;
      }

      if (matchedDocs.length < 3) {
        for (const h of hybridRes.topHits) {
          const dKey = canonicalDedupDocKey(h.row.pdf_name || h.row.pdf_path) || h.row.pdf_path;
          const sKey = `${dKey}::${isAnusuchiRow(h.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
            getDisplaySectionId(h.row) || h.row.section_id || h.row.anusuchi_id || h.row.title_name || ''
          )}`;
          if (seenSectionKeys.has(sKey)) continue;
          seenSectionKeys.add(sKey);
          pushSemanticChip(h.row, h.score);
          if (matchedDocs.length >= 3) break;
        }
      }
    }

    return {
      action: wantsSearchFilter ? 'search_dafa' : 'ask_question',
      params: {
        pdfPath: bestRow.pdf_path,
        sectionQuery: formatRowLabel(bestRow),
        page: exactPage,
        question: transcript,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      matchedPdfPath: bestRow.pdf_path,
      matchedPdfName: bestRow.pdf_name,
      matchedPage: exactPage,
      matchedRow: bestRow,
      matchedDocs,
      spokenReply: finalSpoken,
      displayText,
    };
  }

  if (matchedPdfSummaries.length > 0) {
    const ps = matchedPdfSummaries[0];
    const cleanPsName = cleanPdfTitleForSpeech(ps.pdfName) || ps.pdfName;
    const isPsConst = isConstitutionDocument({ pdfName: ps.pdfName, pdfPath: ps.pdfPath });
    const spoken =
      matchedPdfSummaries.length >= 2
        ? [
            `यो विषय ${toDevaDigits(matchedPdfSummaries.length)} वटा दस्तावेजमा उल्लेख छ: ${matchedPdfSummaries
              .slice(0, 3)
              .map(
                (item, idx) =>
                  `${NEPALI_ORDINALS[idx] || toDevaDigits(idx + 1)}, ${cleanPdfTitleForSpeech(item.pdfName) || item.pdfName}`
              )
              .join(' र ')}।`,
            ...matchedPdfSummaries
              .slice(0, 2)
              .map((item, idx) => `${NEPALI_ORDINALS[idx]}मा, ${item.overview}`),
          ].join(' ')
        : [ps.overview, ...(ps.keyPoints || []).slice(0, 4)].filter(Boolean).join(' । ');

    const matchedDocs: MatchedVoiceDocRef[] = matchedPdfSummaries.slice(0, 4).map(item => ({
      pdfPath: item.pdfPath,
      pdfName: item.pdfName,
      cleanTitle: cleanPdfTitleForSpeech(item.pdfName) || item.pdfName,
      folderName: item.folderName,
      page: '1',
      sectionSummaryLabel: 'दस्तावेज सारांश',
      fullSpokenText: [item.overview, ...(item.keyPoints || []).slice(0, 4)]
        .filter(Boolean)
        .join(' । '),
    }));

    return {
      action: wantsSearchFilter ? 'search_dafa' : 'ask_question',
      params: {
        pdfPath: ps.pdfPath,
        sectionQuery: transcript,
        question: transcript,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      matchedPdfPath: ps.pdfPath,
      matchedPdfName: ps.pdfName,
      matchedDocs,
      spokenReply: cleanSpokenNepali(spoken, { isConstitution: isPsConst }),
      displayText: matchedPdfSummaries
        .slice(0, 3)
        .map(
          (item, idx) =>
            `**${matchedPdfSummaries.length > 1 ? `${toDevaDigits(idx + 1)}. ` : ''}${
              cleanPdfTitleForSpeech(item.pdfName) || item.pdfName
            }**\n\n${item.overview}\n\n${(item.keyPoints || [])
              .slice(0, 3)
              .map(p => `• ${p}`)
              .join('\n')}`
        )
        .join('\n\n'),
    };
  }

  // Fallback folder match only if no target folder was already locked without hits
  if (folderAlias && !lockedFolder) {
    return {
      action: 'open_folder',
      params: {
        folderId: folderAlias.folderId,
        folderTabId: folderAlias.folderTabId,
        language: lang,
      },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      spokenReply: `${folderAlias.labelNe} खोलिएको छ।`,
      displayText: `${folderAlias.labelNe} खोलियो।`,
    };
  }

  // Portal stats helper
  if (/(कति फाइल|कति दस्तावेज|कति दफा|how many)/i.test(transcript)) {
    const msg = lockedFolder
      ? `“${lockedFolder.labelNe}” भित्र कुल ${scopedKb.documents.length} वटा PDF दस्तावेज र ${scopedKb.allRows.length} वटा दफा तथा अनुसूची विवरण उपलब्ध छन्।`
      : `यस पोर्टलमा कुल ${kb.documents.length} वटा कानुनी PDF दस्तावेज र ${kb.allRows.length} वटा धारा, दफा तथा अनुसूची विवरण उपलब्ध छन्।`;
    return {
      action: 'ask_question',
      params: { question: transcript, language: lang },
      searchScopeTier: scopeDecision.tier,
      searchScopeLabel: scopeDecision.scopeBadge,
      spokenReply: msg,
      displayText: msg,
    };
  }

  const notFoundNe =
    scopeDecision.tier === 2 || scopeDecision.tier === 3
      ? `“${scopeDecision.scopeBadge}” भित्र “${queryForScopedSearch}” सम्बन्धी विवरण भेटिएन। अन्य फोल्डरका दस्तावेज यस खोजमा समेटिएका छैनन्।`
      : `“${transcript}” सँग मिल्ने दफा वा दस्तावेज भेटिएन। कृपया जस्तै “संविधान धारा २५”, “जग्गा नापजाँच ऐन दफा ३”, “फोल्डर १३ खोल”, वा “यो PDF पढेर सुनाऊ” भनेर सोध्नुहोस्।`;
  const notFoundEn =
    scopeDecision.tier === 2 || scopeDecision.tier === 3
      ? `No matching section was found inside "${scopeDecision.scopeBadge}" for "${queryForScopedSearch}".`
      : `No exact section matched "${transcript}". Try saying "Open folder 13", "Constitution Article 25", or "Read this PDF".`;
  return {
    action: 'ask_question',
    params: { question: transcript, language: lang },
    searchScopeTier: scopeDecision.tier,
    searchScopeLabel: scopeDecision.scopeBadge,
    spokenReply: lang === 'en' ? notFoundEn : notFoundNe,
    displayText: lang === 'en' ? notFoundEn : notFoundNe,
  };
}

export async function answerLocalLegalQuestion(params: {
  question: string;
  kb: LocalPortalKnowledgeBase;
}): Promise<{ reply: string; language: 'ne' | 'en'; matchedCount: number }> {
  const q = (params.question || '').trim();
  const lang = detectQueryLanguage(q, 'auto');

  const folderAlias = matchFolderFromTranscript(q);
  const explicitFolderPhrase = /(फोल्डर|फोलडर|folder)/i.test(q);
  const scopedKb: LocalPortalKnowledgeBase =
    folderAlias && explicitFolderPhrase && !['all', 'compare', 'md-sync'].includes(folderAlias.folderId)
      ? (() => {
          const scopedDocs = params.kb.documents.filter(d => docBelongsToFolderSpec(d, folderAlias));
          const scopedPaths = new Set(scopedDocs.map(d => d.path));
          return {
            ...params.kb,
            documents: scopedDocs,
            allRows: params.kb.allRows.filter(
              r => scopedPaths.has(r.pdf_path) || rowBelongsToFolder(r, folderAlias.folderId, folderAlias.labelNe)
            ),
            cachedPdfSummaries: params.kb.cachedPdfSummaries.filter(ps => scopedPaths.has(ps.pdfPath)),
          };
        })()
      : params.kb;

  const cleanQ = folderAlias && explicitFolderPhrase ? stripFolderScopePhrase(q, folderAlias) || q : q;
  const targetMatch = matchExplicitTargetDocument(cleanQ, scopedKb.documents);
  const explicitSec = extractExplicitSectionQuery(q);

  if (targetMatch && isPublicationDateQuestion(q)) {
    const cleanTitle = cleanPdfTitleForSpeech(targetMatch.doc.filename) || targetMatch.doc.filename;
    const { issueDateBs } = extractPdfPublicationDate(targetMatch.doc.filename, targetMatch.doc as any);
    const formatted = formatBsDateForSpeech(issueDateBs);
    return {
      language: lang,
      matchedCount: 1,
      reply: `**${cleanTitle}**\n\n${
        formatted
          ? `${cleanTitle} को प्रकाशित मिति वि.सं. ${formatted} हो।`
          : `${cleanTitle} को प्रकाशित मिति विवरण उपलब्ध छैन।`
      }`,
    };
  }

  if (targetMatch && targetMatch.confident) {
    const lockedDoc = targetMatch.doc;
    const cleanTitle = cleanPdfTitleForSpeech(lockedDoc.filename) || lockedDoc.filename;
    const { docRows, dafaMap, canonicalIdx } = await resolveLockedDocumentRowsAndSummaries(lockedDoc, scopedKb);
    if (explicitSec) {
      const exactHit = findExactSectionInLockedDoc(explicitSec, lockedDoc, docRows, dafaMap, canonicalIdx);
      if (exactHit && (exactHit.row || exactHit.rec)) {
        const line = exactHit.row
          ? formatSingleSectionMarkdownLine(exactHit.row, exactHit.rec)
          : `• *${explicitSec.unitLabel} ${explicitSec.displayNum}*\n  ${exactHit.rec?.summaryNepali || ''}`;
        return {
          language: lang,
          matchedCount: 1,
          reply: `**${cleanTitle}**\n${line}`,
        };
      }
      return {
        language: lang,
        matchedCount: 0,
        reply: `**${cleanTitle}**\n\n“${cleanTitle}” भित्र ${explicitSec.unitLabel} ${explicitSec.displayNum} भेटिएन।`,
      };
    }
    if (targetMatch.residualTopicQuery) {
      const inDocHits = searchTopicInsideLockedDoc(targetMatch.residualTopicQuery, docRows, dafaMap, canonicalIdx, 4);
      if (inDocHits.length > 0) {
        const lines = inDocHits.map(h => formatSingleSectionMarkdownLine(h.row, h.rec)).join('\n\n');
        return {
          language: lang,
          matchedCount: 1,
          reply: `**${cleanTitle}**\n${lines}`,
        };
      }
      return {
        language: lang,
        matchedCount: 0,
        reply: `**${cleanTitle}**\n\n“${cleanTitle}” भित्र “${targetMatch.residualTopicQuery}” सम्बन्धी विवरण भेटिएन।`,
      };
    }
  }

  const { docGroups, matchedPdfSummaries } = groupPortalSearchMatchesByDocument(cleanQ, scopedKb, 6);

  if (docGroups.length === 0 && matchedPdfSummaries.length === 0) {
    // Check if user wants current activeContext explained
    if (params.kb.activeContext?.summarySnippet) {
      return {
        language: lang,
        matchedCount: 1,
        reply: `**${params.kb.activeContext.sectionLabel || params.kb.activeContext.pdfName || 'सक्रिय सन्दर्भ'}**\n\n${params.kb.activeContext.summarySnippet}`,
      };
    }
    return {
      language: lang,
      matchedCount: 0,
      reply:
        lang === 'en'
          ? `No direct match was found in the local portal database for "${q}". Try specific Act/Section names (e.g., "Constitution Article 25", "Land Survey Act section 3", "Malpot", "Purja").`
          : `“${q}” का लागि पोर्टलको स्थानीय कानुनी डेटाबेसमा सिधै मिल्दो दफा भेटिएन।\n\nकृपया ऐन, धारा, दफा वा विषय स्पष्ट लेखेर वा बोलेर सोध्नुहोस् — जस्तै:\n- संविधान धारा २५\n- जग्गा नापजाँच ऐन दफा ३\n- मालपोत नामसारी\n- भूमि समस्या समाधान आयोग`,
    };
  }

  const parts: string[] = [];

  if (docGroups.length > 0) {
    parts.push(
      lang === 'en'
        ? `### Matching Legal Provisions (${docGroups.length} ${docGroups.length === 1 ? 'Document' : 'Documents'}):`
        : `### पोर्टलमा भेटिएका सम्बन्धित कानुनी प्रावधानहरू (${toDevaDigits(docGroups.length)} दस्तावेज):`
    );

    docGroups.forEach((grp, idx) => {
      const citations = joinNepaliList(grp.sections.slice(0, 4).map(s => formatSectionUnitShort(s.row)));
      const sectionLines = grp.sections
        .slice(0, 3)
        .map(({ row, rec }) => {
          const pg = row.title_page || row.anusuchi_print_page || '१';
          const lbl = formatRowLabel(row);
          const summary =
            rec?.summaryNepali?.trim() ||
            'यस दफाको पूर्ण पाठ सम्बन्धित PDF को उक्त पृष्ठमा हेर्न सकिन्छ।';
          const updafaItemsText =
            Array.isArray(rec?.updafaItems) && rec.updafaItems.length > 0
              ? rec.updafaItems
                  .map(
                    u =>
                      `  - **${u.label || ''}** ${u.title ? `(${u.title})` : ''}: ${u.summaryNepali || ''}`
                  )
                  .join('\n')
              : '';
          const obligations =
            rec?.keyObligations && rec.keyObligations.length > 0
              ? `\n- **मुख्य बुँदा:** ${rec.keyObligations.slice(0, 3).join(' · ')}`
              : '';
          return `*${lbl}* (पृष्ठ ${pg})\n${summary}${updafaItemsText ? `\n${updafaItemsText}` : ''}${obligations}`;
        })
        .join('\n\n');

      parts.push(
        `**${toDevaDigits(idx + 1)}. ${grp.cleanTitle}** (${citations})\n${sectionLines}`
      );
    });
  }

  if (matchedPdfSummaries.length > 0) {
    parts.push('### सम्बन्धित दस्तावेज सारांश:');
    for (const ps of matchedPdfSummaries.slice(0, 2)) {
      const kp =
        ps.keyPoints && ps.keyPoints.length > 0
          ? `\n${ps.keyPoints
              .slice(0, 3)
              .map(p => `- ${p}`)
              .join('\n')}`
          : '';
      parts.push(`**${cleanPdfTitleForSpeech(ps.pdfName) || ps.pdfName}**\n${ps.overview}${kp}`);
    }
  }

  return {
    language: lang,
    matchedCount: docGroups.length + matchedPdfSummaries.length,
    reply: parts.join('\n\n'),
  };
}
