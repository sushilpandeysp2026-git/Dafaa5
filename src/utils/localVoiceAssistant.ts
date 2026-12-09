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
  foldNepaliPhonetic,
  normalizeSearchText,
  prepareLegalQuery,
  searchLegalRowsWithFallback,
  toAsciiDigits,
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
} from './urlUtils';
import {
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
  normalizeSectionLookupKey,
} from './summaryDocIds';
import {
  buildSectionSpokenNepali,
  cleanPdfTitleForSpeech,
  cleanSpokenNepali,
  isConstitutionDocument,
} from './cleanSpokenNepali';
import {
  clearStoredVoiceMemory,
  extractMemorySignalsFromTranscript,
  getStoredVoiceMemory,
  saveStoredVoiceMemory,
} from './voiceMemory';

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
    keywords: ['भुमि समस्या', 'भूमि समस्या', 'भूमि आयोग', 'समिति', 'commission'],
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
  onStart?: () => void;
  onInterim?: (text: string) => void;
  onHoldCountdown?: (remainingSec: number, transcriptSoFar: string) => void;
  onEarlyPreviewStable?: (transcriptSoFar: string) => void;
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

  const holdMs = Math.max(0, options.silenceHoldMs ?? 0);
  let recognition: any;
  let stoppedManually = false;
  let aborted = false;
  let settled = false;
  let finalText = '';
  let latestInterim = '';
  let lastSpeechAt = 0;
  let holdIntervalId: number | null = null;
  let prewarmTriggeredFor = '';

  const clearHoldTimer = () => {
    if (holdIntervalId !== null) {
      window.clearInterval(holdIntervalId);
      holdIntervalId = null;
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

  const finishWithBestTranscript = () => {
    if (settled || aborted) return;
    settled = true;
    clearHoldTimer();
    try {
      recognition?.abort();
    } catch {
      // ignore
    }
    const combined = mergeTranscriptSegment(finalText, latestInterim);
    if (combined) {
      options.onFinal(combined);
    } else {
      options.onError('आवाज सुनिएन। माइक थिचेर स्पष्ट बोल्नुहोस् वा तल टाइप गर्नुहोस्।');
    }
  };

  const startOrRefreshHoldWatcher = () => {
    if (holdMs <= 0 || settled || aborted) return;
    clearHoldTimer();
    holdIntervalId = window.setInterval(() => {
      if (settled || aborted) {
        clearHoldTimer();
        return;
      }
      const combined = mergeTranscriptSegment(finalText, latestInterim);
      if (!combined || !lastSpeechAt) return;
      const elapsed = Date.now() - lastSpeechAt;

      if (elapsed >= 950 && prewarmTriggeredFor !== combined) {
        prewarmTriggeredFor = combined;
        options.onEarlyPreviewStable?.(combined);
      }

      if (elapsed >= holdMs) {
        finishWithBestTranscript();
        return;
      }

      if (elapsed >= 450) {
        const remSec = Math.max(1, Math.ceil((holdMs - elapsed) / 1000));
        options.onHoldCountdown?.(remSec, combined);
      }
    }, 150);
  };

  try {
    recognition = new SpeechRecognitionCtor();
    recognition.lang = options.preferredLang === 'en' ? 'en-US' : 'ne-NP';
    recognition.interimResults = true;
    recognition.continuous = holdMs > 0;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      options.onStart?.();
    };

    recognition.onresult = (event: any) => {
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
        finalText = mergeTranscriptSegment(finalText, finals);
      }
      latestInterim = interim;
      const preview = mergeTranscriptSegment(finalText, latestInterim);
      if (preview) {
        lastSpeechAt = Date.now();
        prewarmTriggeredFor = '';
        options.onInterim?.(preview);
        if (holdMs > 0) {
          startOrRefreshHoldWatcher();
        }
      }
    };

    recognition.onerror = (event: any) => {
      if (aborted || settled) return;
      const errCode = String(event?.error || '');
      if (stoppedManually && (finalText || latestInterim)) {
        finishWithBestTranscript();
        return;
      }
      clearHoldTimer();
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

    recognition.onend = () => {
      if (settled || aborted) return;
      const combined = mergeTranscriptSegment(finalText, latestInterim);
      if (holdMs > 0 && !stoppedManually && combined && lastSpeechAt > 0) {
        const elapsed = Date.now() - lastSpeechAt;
        if (elapsed < holdMs) {
          // Android/desktop browsers may end continuous recognition early;
          // complete the remaining 3s hold + early prewarm cleanly before playing.
          startOrRefreshHoldWatcher();
          return;
        }
      }
      finishWithBestTranscript();
    };

    recognition.start();
  } catch {
    clearHoldTimer();
    settled = true;
    options.onError('माइक्रोफोन सुरु गर्न सकिएन। कृपया तल प्रश्न टाइप गर्नुहोस्।');
  }

  return {
    stop: () => {
      stoppedManually = true;
      if (finalText || latestInterim) {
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
      clearHoldTimer();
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

  // Explicit "folder N" or "फोल्डर N"
  const explicitFolderMatch = ascii.match(/(?:folder|फोल्डर|फोलडर|tab|ट्याब)\s*(?:नं\.?|नम्बर|no\.?|number)?\s*([0-9]{1,2})/);
  if (explicitFolderMatch && explicitFolderMatch[1]) {
    const num = explicitFolderMatch[1];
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

function matchBestDocument(
  query: string,
  documents: DocumentSummary[]
): { doc: DocumentSummary; score: number } | null {
  const rawQ = (query || '').trim();
  if (!rawQ || documents.length === 0) return null;

  const qNorm = normalizeSearchText(rawQ);
  const qFolded = foldNepaliPhonetic(qNorm);
  const prepared = prepareLegalQuery(rawQ);

  // Also expand Roman tokens using canonicalizeRomanToken
  const rawTokens = Array.from(
    new Set([
      ...prepared.parsed.docHintTokens,
      ...prepared.parsed.topicTokens,
      ...qNorm
        .split(/\s+/)
        .filter(t => t.length >= 2)
        .filter(t => !['खोल', 'खोल्नुहोस्', 'देखाऊ', 'पढ', 'सुनाऊ', 'सारांश', 'open', 'show', 'read', 'pdf', 'please'].includes(t)),
    ])
  );

  let bestDoc: DocumentSummary | null = null;
  let bestScore = 0;

  for (const doc of documents) {
    const fileNorm = normalizeSearchText(doc.filename);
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

    if (score > bestScore) {
      bestScore = score;
      bestDoc = doc;
    }
  }

  return bestDoc && bestScore >= 40 ? { doc: bestDoc, score: bestScore } : null;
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
    clean,
    row => findBestDafaRecordForRow(row, kb.cachedDafaMap, canonicalIdx) || kb.cachedDafaMap.get(buildDafaSummaryDocId(row))
  );

  // Also index PDF-level summary matches by canonical document key
  const qNorm = normalizeSearchText(clean);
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

  // Group row hits by canonical document key and suppress Folder 10/11/12 duplicates
  const groupMap = new Map<
    string,
    {
      primaryHits: GroupedPortalSectionHit[];
      linkingHits: GroupedPortalSectionHit[];
    }
  >();

  for (const hit of scored) {
    const { row, score, matchMeta } = hit;
    const rec =
      findBestDafaRecordForRow(row, kb.cachedDafaMap, canonicalIdx) ||
      kb.cachedDafaMap.get(buildDafaSummaryDocId(row));
    const boosted = rec?.summaryNepali && rec.summaryNepali.trim().length > 20 ? score + 35 : score;
    const canonKey = canonicalDedupDocKey(row.pdf_name || row.pdf_path);
    if (!canonKey) continue;

    let bucket = groupMap.get(canonKey);
    if (!bucket) {
      bucket = { primaryHits: [], linkingHits: [] };
      groupMap.set(canonKey, bucket);
    }
    const isLinkRow = isLinkingCompendiumFolder(row.folder_id || row.folder_name || row.pdf_path);
    const entry: GroupedPortalSectionHit = {
      row,
      score: boosted,
      matchedKeywordCount: matchMeta.rowMatchedKeywordCount,
      rec,
    };
    if (isLinkRow) {
      bucket.linkingHits.push(entry);
    } else {
      bucket.primaryHits.push(entry);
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
    const askedForDef = /परिभाषा|definition|meaning/i.test(clean);
    const substantiveRank = (hit: GroupedPortalSectionHit): number => {
      const isAnu = isAnusuchiRow(hit.row);
      const t = (hit.row.title_name || hit.row.anusuchi_title || '').trim();
      const isDef = /परिभाषा/.test(t);
      if (isAnu && !askedForAnu) return -1;
      if (isDef && !askedForDef) return 0;
      return 1;
    };

    const sections = Array.from(secMap.values()).sort(
      (a, b) =>
        b.matchedKeywordCount - a.matchedKeywordCount ||
        substantiveRank(b) - substantiveRank(a) ||
        b.score - a.score ||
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

  // Sort document groups: max keyword hits -> close-score authority priority -> best score
  docGroups.sort((a, b) => {
    if (b.bestMatchedKeywords !== a.bestMatchedKeywords) {
      return b.bestMatchedKeywords - a.bestMatchedKeywords;
    }
    if (a.isFromLinkingFolder !== b.isFromLinkingFolder) {
      return a.isFromLinkingFolder ? 1 : -1;
    }
    if (Math.abs(b.bestScore - a.bestScore) <= 28 && b.authorityRank !== a.authorityRank) {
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

  // 3. Read current or requested PDF page aloud (Zero-API-Key!)
  if (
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

  // 4. Open & speak PDF Summary ("सारांश सुनाऊ / देखाऊ")
  if (/(सारांश|सार सुना|summary|summarize|सरंश)/i.test(transcript)) {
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

  // 5. Folder / Tab navigation
  const wantsOpenVerb = /(खोल|खोल्नु|देखाऊ|जाऊ|open|show|go to|switch)/i.test(transcript);
  const folderAlias = matchFolderFromTranscript(transcript);
  const hasSectionNumber = /(?:दफा|धारा|नियम|अनुसूची|उपदफा|section|article|rule|schedule)\s*[०-९0-9]+/i.test(
    transcript
  );

  if (folderAlias && (wantsOpenVerb || !hasSectionNumber)) {
    const isExplicitFolderPhrase = /(फोल्डर|फोलडर|folder|ट्याब|tab|तुलना|compare|md sync|पुर्जा बाँड्ने|सबै दस्तावेज|मुख्य पृष्ठ)/i.test(
      transcript
    );
    if (isExplicitFolderPhrase) {
      return {
        action: 'open_folder',
        params: {
          folderId: folderAlias.folderId,
          folderTabId: folderAlias.folderTabId,
          language: lang,
        },
        spokenReply:
          lang === 'en'
            ? `Opening ${folderAlias.labelEn}.`
            : `${folderAlias.labelNe} खोलिएको छ।`,
        displayText: `${folderAlias.labelNe} खोलियो।`,
      };
    }
  }

  // 6. Open specific PDF directly ("संविधान खोल", "मालपोत ऐन देखाऊ") when no section query
  const docMatch = matchBestDocument(transcript, kb.documents);
  if (docMatch && wantsOpenVerb && !hasSectionNumber) {
    const requestedPage = extractRequestedPage(transcript) || '1';
    const cleanDocName = cleanPdfTitleForSpeech(docMatch.doc.filename) || docMatch.doc.filename;
    const isDocConst = isConstitutionDocument({ pdfName: docMatch.doc.filename, pdfPath: docMatch.doc.path });
    const pdfSum = findPdfSummaryRecord(docMatch.doc.path, docMatch.doc.filename, kb.cachedPdfSummaries);
    const intro = pdfSum?.overview ? ` संक्षिप्त विवरण: ${pdfSum.overview.slice(0, 400)}` : '';
    return {
      action: 'open_pdf',
      params: {
        pdfPath: docMatch.doc.path,
        page: requestedPage,
        language: lang,
      },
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

  // 7. Search portal sections/summaries grouped by canonical document (deduplicating Folder 10/11/12 repeats)
  const { docGroups, matchedPdfSummaries } = groupPortalSearchMatchesByDocument(transcript, kb, 6);
  const wantsSearchFilter = /(खोज|खोजिदेऊ|देखाऊ|search|find|filter)/i.test(lower);
  const wantsLocationOverview = /(कहाँ|कुन|कति|व्यवस्था|byabastha|kaha|kun)/i.test(transcript);

  if (docGroups.length > 0) {
    const primaryGroup = docGroups[0];
    const leadHit = primaryGroup.sections[0];
    const topPage = leadHit.row.title_page || leadHit.row.anusuchi_print_page || '1';

    const buildFullTextForGroup = (grp: GroupedPortalDocMatch): string => {
      const sHit = grp.sections[0];
      return sHit.rec
        ? buildSectionSpokenNepali({
            pdfName: grp.pdfName,
            pdfPath: grp.pdfPath,
            folderName: grp.folderName,
            recordType: sHit.row.type,
            sectionId: getDisplaySectionId(sHit.row) || sHit.row.section_id,
            anusuchiId: sHit.row.anusuchi_id,
            titleName:
              getDisplaySectionTitle(sHit.row) || sHit.row.title_name || sHit.row.anusuchi_title,
            isAnusuchi: isAnusuchiRow(sHit.row),
            summaryNepali: sHit.rec.summaryNepali,
            updafaSummary: sHit.rec.updafaSummary,
            updafaItems: sHit.rec.updafaItems,
            keyObligations: sHit.rec.keyObligations,
            includeDocNamePrefix: true,
          })
        : buildSectionSpokenNepali({
            pdfName: grp.pdfName,
            pdfPath: grp.pdfPath,
            folderName: grp.folderName,
            recordType: sHit.row.type,
            sectionId: getDisplaySectionId(sHit.row) || sHit.row.section_id,
            anusuchiId: sHit.row.anusuchi_id,
            titleName:
              getDisplaySectionTitle(sHit.row) || sHit.row.title_name || sHit.row.anusuchi_title,
            isAnusuchi: isAnusuchiRow(sHit.row),
            summaryNepali: `${grp.cleanTitle} मा यो व्यवस्था उल्लेख छ।`,
            includeDocNamePrefix: true,
          });
    };

    const matchedDocs: MatchedVoiceDocRef[] = docGroups.slice(0, 5).map(grp => {
      const lead = grp.sections[0];
      const citations = joinNepaliList(
        grp.sections.slice(0, 4).map(s => formatSectionUnitShort(s.row))
      );
      return {
        pdfPath: grp.pdfPath,
        pdfName: grp.pdfName,
        cleanTitle: grp.cleanTitle,
        folderName: grp.folderName,
        page: lead.row.title_page || lead.row.anusuchi_print_page || '1',
        sectionSummaryLabel: citations,
        fullSpokenText: buildFullTextForGroup(grp),
      };
    });

    let finalSpokenReply = '';

    // Multi-document answer (e.g. "तायल चेकको व्यवस्था कहाँ छ?" -> 2 or 3 directives + short summary of each)
    if (docGroups.length >= 2 && !(wantsOpenVerb && hasSectionNumber)) {
      const spokenDocCount = Math.min(docGroups.length, 4);
      const countText =
        docGroups.length === 2
          ? 'मुख्यतया २ वटा दस्तावेजमा उल्लेख छ'
          : docGroups.length === 3
          ? 'मुख्यतया ३ वटा दस्तावेजमा उल्लेख छ'
          : `मुख्यतया ${toDevaDigits(docGroups.length)} वटा दस्तावेजमा उल्लेख छ`;

      const citationClauses: string[] = [];
      const summaryClauses: string[] = [];

      for (let i = 0; i < spokenDocCount; i++) {
        const grp = docGroups[i];
        const ord = NEPALI_ORDINALS[i] || `${toDevaDigits(i + 1)} औँ`;
        const secList = joinNepaliList(
          grp.sections.slice(0, 4).map(s => formatSectionUnitShort(s.row))
        );
        const cleanDocClause = cleanSpokenNepali(`${grp.cleanTitle} को ${secList} मा`, {
          isConstitution: grp.isConstitution,
        }).replace(/[।\s]+$/g, '');
        citationClauses.push(`${ord}, ${cleanDocClause}`);

        if (i < 3) {
          const essence = extractShortSpokenEssence(
            grp.sections[0].row,
            grp.sections[0].rec,
            grp.cleanTitle,
            grp.isConstitution,
            docGroups.length >= 3 ? 165 : 210
          );
          if (essence) {
            summaryClauses.push(`${ord}मा, ${essence.replace(/^[।\s]+/, '')}`);
          }
        }
      }

      const tailNote =
        docGroups.length > 3 ? ' बाँकी दस्तावेजहरूको विवरण स्क्रिनमा देखाइएको छ।' : '';
      const rawCombined = [
        `यो व्यवस्था ${countText}। ${citationClauses.join(' । ')} ।`,
        summaryClauses.length > 0 ? `संक्षिप्त विवरण: ${summaryClauses.join(' ')}` : '',
        tailNote,
      ]
        .filter(Boolean)
        .join(' ');

      finalSpokenReply = cleanSpokenNepali(rawCombined, {
        isConstitution: primaryGroup.isConstitution && docGroups.every(g => g.isConstitution),
      });
    } else {
      // Single document matched: if multiple sections matched on a location/topic query, cite all sections first
      const baseFull = buildFullTextForGroup(primaryGroup);
      if (primaryGroup.sections.length >= 2 && wantsLocationOverview && !hasSectionNumber) {
        const secList = joinNepaliList(
          primaryGroup.sections.slice(0, 4).map(s => formatSectionUnitShort(s.row))
        );
        const intro = cleanSpokenNepali(
          `यो व्यवस्था ${primaryGroup.cleanTitle} को ${secList} मा उल्लेख छ।`,
          { isConstitution: primaryGroup.isConstitution }
        );
        finalSpokenReply = `${intro} ${cleanSpokenNepali(baseFull, {
          isConstitution: primaryGroup.isConstitution,
        })}`;
      } else {
        finalSpokenReply = cleanSpokenNepali(baseFull, {
          isConstitution: primaryGroup.isConstitution,
        });
      }
    }

    const displayBlocks = docGroups.slice(0, 5).map((grp, idx) => {
      const leadPg = grp.sections[0].row.title_page || grp.sections[0].row.anusuchi_print_page || '१';
      const secBadges = joinNepaliList(
        grp.sections.slice(0, 5).map(s => formatSectionUnitShort(s.row))
      );
      const sectionDetails = grp.sections
        .slice(0, 3)
        .map(({ row, rec }) => {
          const pg = row.title_page || row.anusuchi_print_page || '1';
          const lbl = formatRowLabel(row);
          const sum = rec?.summaryNepali?.trim() || '';
          const upSummary = rec?.updafaSummary?.trim() || '';
          const upItemsText =
            Array.isArray(rec?.updafaItems) && rec.updafaItems.length > 0
              ? rec.updafaItems
                  .map(
                    u =>
                      `  - ${u.label || ''} ${u.title ? `(${u.title})` : ''}: ${u.summaryNepali || ''}`
                  )
                  .join('\n')
              : '';
          return `• *${lbl}* (पृ. ${pg})${sum ? `\n  ${sum}` : ''}${
            upSummary && !upItemsText ? `\n  ${upSummary}` : ''
          }${upItemsText ? `\n${upItemsText}` : ''}`;
        })
        .join('\n');

      const headerPrefix = docGroups.length >= 2 ? `${toDevaDigits(idx + 1)}. ` : '';
      return `**${headerPrefix}${grp.cleanTitle}** (${secBadges}, पृ. ${leadPg})\n${sectionDetails}`;
    });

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
      matchedPdfPath: primaryGroup.pdfPath,
      matchedPdfName: primaryGroup.pdfName,
      matchedPage: topPage,
      matchedDocs,
      spokenReply: finalSpokenReply,
      displayText: displayBlocks.join('\n\n'),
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

  // Fallback folder match if user only spoke a folder name without "folder" keyword
  if (folderAlias) {
    return {
      action: 'open_folder',
      params: {
        folderId: folderAlias.folderId,
        folderTabId: folderAlias.folderTabId,
        language: lang,
      },
      spokenReply: `${folderAlias.labelNe} खोलिएको छ।`,
      displayText: `${folderAlias.labelNe} खोलियो।`,
    };
  }

  // Portal stats helper
  if (/(कति फाइल|कति दस्तावेज|कति दफा|how many)/i.test(transcript)) {
    const msg = `यस पोर्टलमा कुल ${kb.documents.length} वटा कानुनी PDF दस्तावेज र ${kb.allRows.length} वटा धारा, दफा तथा अनुसूची विवरण उपलब्ध छन्।`;
    return {
      action: 'ask_question',
      params: { question: transcript, language: lang },
      spokenReply: msg,
      displayText: msg,
    };
  }

  const notFoundNe = `“${transcript}” सँग मिल्ने दफा वा दस्तावेज भेटिएन। कृपया जस्तै “संविधान धारा २५”, “जग्गा नापजाँच ऐन दफा ३”, “फोल्डर १३ खोल”, वा “यो PDF पढेर सुनाऊ” भनेर सोध्नुहोस्।`;
  const notFoundEn = `No exact section matched "${transcript}". Try saying "Open folder 13", "Constitution Article 25", or "Read this PDF".`;
  return {
    action: 'ask_question',
    params: { question: transcript, language: lang },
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

  const { docGroups, matchedPdfSummaries } = groupPortalSearchMatchesByDocument(q, params.kb, 6);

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
