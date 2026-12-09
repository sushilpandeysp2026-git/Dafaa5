import type { SabdakoshEntry } from '../types.js';
import {
  speakWithBrowserFallback,
  stopAllVoicePlayback,
} from './voiceAudioPlayer.js';

export const BRIHAT_SABDAKOSH_CATEGORY = 'नेपाली बृहत् शब्दकोश (प्रज्ञा-प्रतिष्ठान)';
export const BRIHAT_SABDAKOSH_REFERENCE = 'नेपाली बृहत् शब्दकोश (दसौँ संस्करण २०७५)';
export const BRIHAT_SABDAKOSH_PDF_NAME = 'नेपाली बृहत् शब्दकोश(दसौँ संस्करण २०७५),२०४०.pdf';
export const BRIHAT_SABDAKOSH_PDF_PATH =
  'pdfs/१०. कानुनी संगालो/१०.३. नेपाली बृहत् शब्दकोश नेपाल प्रज्ञा प्रिष्ठानद्वारा/नेपाली बृहत् शब्दकोश(दसौँ संस्करण २०७५),२०४०.pdf';

export function hydrateSabdakoshEntry(entry: SabdakoshEntry): SabdakoshEntry {
  if (!entry || !String(entry.id || '').startsWith('bhs_')) return entry;
  if (entry.pdfPath && entry.category && entry.referenceLaw) return entry;
  return {
    ...entry,
    category: entry.category || BRIHAT_SABDAKOSH_CATEGORY,
    referenceLaw: entry.referenceLaw || BRIHAT_SABDAKOSH_REFERENCE,
    pdfName: entry.pdfName || BRIHAT_SABDAKOSH_PDF_NAME,
    pdfPath: entry.pdfPath || BRIHAT_SABDAKOSH_PDF_PATH,
  };
}

export function hydrateSabdakoshEntries(entries: SabdakoshEntry[]): SabdakoshEntry[] {
  return entries.map(hydrateSabdakoshEntry);
}

export function dehydrateSabdakoshEntryForStorage(entry: SabdakoshEntry): SabdakoshEntry {
  if (!entry || !String(entry.id || '').startsWith('bhs_')) return entry;
  const out: SabdakoshEntry = {
    id: entry.id,
    word: entry.word,
    meaningNepali: entry.meaningNepali,
  };
  if (entry.romanized) out.romanized = entry.romanized;
  if (entry.englishTerm) out.englishTerm = entry.englishTerm;
  if (entry.page) out.page = entry.page;
  if (entry.category && entry.category !== BRIHAT_SABDAKOSH_CATEGORY) out.category = entry.category;
  if (entry.referenceLaw && entry.referenceLaw !== BRIHAT_SABDAKOSH_REFERENCE) out.referenceLaw = entry.referenceLaw;
  if (entry.pdfName && entry.pdfName !== BRIHAT_SABDAKOSH_PDF_NAME) out.pdfName = entry.pdfName;
  if (entry.pdfPath && entry.pdfPath !== BRIHAT_SABDAKOSH_PDF_PATH) out.pdfPath = entry.pdfPath;
  if (Array.isArray(entry.examples) && entry.examples.length > 0) out.examples = entry.examples;
  if (entry.updatedByUid) out.updatedByUid = entry.updatedByUid;
  if (entry.createdAt) out.createdAt = entry.createdAt;
  if (entry.updatedAt) out.updatedAt = entry.updatedAt;
  return out;
}

const DEVA_DIGIT_MAP: Record<string, string> = {
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
  '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
};

function normalizeText(raw: string, skipNfc = false): string {
  if (!raw) return '';
  const base = skipNfc ? raw : raw.normalize('NFC');
  return base
    .replace(/[०-९]/g, d => DEVA_DIGIT_MAP[d] || d)
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\s.,/#!$%^&*;:{}=\-_`~()।?[\]÷]+/g, ' ')
    .trim();
}

const FOLD_CHAR_MAP: Record<string, string> = {
  'ी': 'ि',
  'ू': 'ु',
  'श': 'स',
  'ष': 'स',
  'ँ': 'ं',
  'व': 'ब',
};

function foldFromNormalized(norm: string): string {
  if (!norm) return '';
  return norm
    .replace(/[ीूशषँव]/g, ch => FOLD_CHAR_MAP[ch] || ch)
    .replace(/य/g, 'या')
    .replace(/याँ/g, 'यां');
}

/**
 * Canonical Nepali phonetic folding so spelling variants
 * (`संसोधन`≈`संशोधन`, `भुमि`≈`भूमि`, `कानून`≈`कानुन`, `संबिधान`≈`संविधान`, `हक` etc.)
 * still match the exact word in Sabdakosh.
 */
function canonicalNepaliFold(raw: string): string {
  return foldFromNormalized(normalizeText(raw));
}

function cleanDictionaryQuery(raw: string): string {
  return (raw || '')
    .trim()
    .replace(
      /\s*(?:भनेको\s*के\s*हो|को\s*अर्थ\s*के\s*हो|को\s*अर्थ|को\s*परिभाषा|को\s*मतलब|शब्दको\s*अर्थ|शब्दार्थ|meaning\s+in\s+nepali|meaning|definition|k\s*ho|ke\s*ho|vaneko\s*ke\s*ho|bhaneko\s*ke\s*ho)\s*[?।!]*$/i,
      ''
    )
    .replace(/^["'“‘(]+|["'”’)?।!]+$/g, '')
    .trim();
}

function extractHeadwordVariants(word: string): string[] {
  const clean = (word || '').normalize('NFC').trim();
  if (!clean) return [];
  const rawParts = clean
    .split(/[÷/]+/)
    .map(p => p.trim())
    .filter(Boolean);
  const all = new Set<string>([clean, ...rawParts]);
  for (const item of Array.from(all)) {
    const noSubDigit = item.replace(/[०-९\d]+$/, '').trim();
    if (noSubDigit) all.add(noSubDigit);
    const noLeadDash = item.replace(/^[–\-]+\s*/, '').trim();
    if (noLeadDash) {
      all.add(noLeadDash);
      const noBoth = noLeadDash.replace(/[०-९\d]+$/, '').trim();
      if (noBoth) all.add(noBoth);
    }
  }
  return Array.from(all);
}

interface VariantPair {
  norm: string;
  fold: string;
  words: string[] | null;
  foldWords: string[] | null;
}

interface PreindexedSabdakoshItem {
  entry: SabdakoshEntry;
  isBhumi: boolean;
  variantPairs: VariantPair[];
  wordNorm: string;
  wordFold: string;
  roman: string;
  english: string;
  engTerms: string[];
  meaning: string;
  meaningFold: string;
  category: string;
  refLaw: string;
}

const sabdakoshIndexCache = new WeakMap<SabdakoshEntry[], PreindexedSabdakoshItem[]>();

function getPreindexedSabdakosh(entries: SabdakoshEntry[]): PreindexedSabdakoshItem[] {
  const cached = sabdakoshIndexCache.get(entries);
  if (cached && cached.length === entries.length) return cached;

  const indexed: PreindexedSabdakoshItem[] = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const word = entry.word || '';
    const variants = extractHeadwordVariants(word);
    const variantPairs: VariantPair[] = [];
    for (let vi = 0; vi < variants.length; vi++) {
      const norm = normalizeText(variants[vi], true);
      if (!norm) continue;
      const fold = foldFromNormalized(norm);
      const hasSpace = norm.includes(' ');
      variantPairs.push({
        norm,
        fold,
        words: hasSpace ? norm.split(' ') : null,
        foldWords: hasSpace || fold.includes(' ') ? fold.split(' ') : null,
      });
    }
    const wordNorm = variantPairs[0]?.norm || normalizeText(word, true);
    const wordFold = variantPairs[0]?.fold || foldFromNormalized(wordNorm);
    const english = entry.englishTerm ? normalizeText(entry.englishTerm, true) : '';
    const engTerms = english
      ? english
          .split(/[,;]+/)
          .map(s => s.trim())
          .filter(Boolean)
      : [];
    const meaning = entry.meaningNepali ? normalizeText(entry.meaningNepali, true) : '';
    indexed[i] = {
      entry,
      isBhumi: !String(entry.id || '').startsWith('bhs_'),
      variantPairs,
      wordNorm,
      wordFold,
      roman: entry.romanized ? normalizeText(entry.romanized, true) : '',
      english,
      engTerms,
      meaning,
      meaningFold: meaning ? foldFromNormalized(meaning) : '',
      category: entry.category ? normalizeText(entry.category, true) : '',
      refLaw: entry.referenceLaw ? normalizeText(entry.referenceLaw, true) : '',
    };
  }
  sabdakoshIndexCache.set(entries, indexed);
  return indexed;
}

export type SabdakoshMatchType = 'exact' | 'compound' | 'prefix' | 'roman_english' | 'meaning';

export interface SabdakoshMatchResult {
  entry: SabdakoshEntry;
  score: number;
  matchType: SabdakoshMatchType;
  highlightIndices?: { start: number; end: number };
}

export function searchSabdakosh(
  entries: SabdakoshEntry[],
  rawQuery: string
): SabdakoshMatchResult[] {
  const cleanedRaw = cleanDictionaryQuery(rawQuery);
  if (!cleanedRaw) {
    return entries.map(entry => ({ entry, score: 10, matchType: 'exact' as const }));
  }

  const queryNorm = normalizeText(cleanedRaw);
  if (!queryNorm) {
    return entries.map(entry => ({ entry, score: 10, matchType: 'exact' as const }));
  }
  const queryFold = foldFromNormalized(queryNorm);
  const queryTokens = queryNorm.split(' ').filter(t => t.length > 0);
  const queryFoldTokens = queryTokens.map(t => foldFromNormalized(t));

  const indexed = getPreindexedSabdakosh(entries);
  const scored: SabdakoshMatchResult[] = [];

  for (let idx = 0; idx < indexed.length; idx++) {
    const item = indexed[idx];
    const {
      entry,
      isBhumi,
      variantPairs,
      wordNorm,
      wordFold,
      roman,
      english,
      engTerms,
      meaning,
      meaningFold,
      category,
      refLaw,
    } = item;

    let score = 0;
    let matchType: SabdakoshMatchType = 'meaning';

    // 1. Strict Exact Headword Match (including `÷` / `/` variants & canonical spelling)
    let isExactHead = false;
    let isExactCanonical = false;
    let isWholeTokenHead = false;
    let isPrefixHead = false;
    let isSubstringHead = false;

    for (let vi = 0; vi < variantPairs.length; vi++) {
      const vp = variantPairs[vi];
      const vNorm = vp.norm;
      const vFold = vp.fold;
      if (vNorm === queryNorm) {
        isExactHead = true;
        break;
      }
      if (vFold === queryFold) {
        isExactCanonical = true;
      } else if (vNorm.startsWith(`${queryNorm} `) || vFold.startsWith(`${queryFold} `)) {
        isWholeTokenHead = true;
      } else if (vNorm.startsWith(queryNorm) || vFold.startsWith(queryFold)) {
        isPrefixHead = true;
      } else if (
        (vp.words && vp.words.includes(queryNorm)) ||
        (vp.foldWords && vp.foldWords.includes(queryFold))
      ) {
        isWholeTokenHead = true;
      } else if (vNorm.includes(queryNorm) || vFold.includes(queryFold)) {
        isSubstringHead = true;
      }
    }

    if (isExactHead) {
      score += 2500;
      matchType = 'exact';
    } else if (isExactCanonical) {
      score += 2200;
      matchType = 'exact';
    } else if (isWholeTokenHead) {
      score += 1350 - Math.min(200, Math.max(0, wordNorm.length - queryNorm.length) * 4);
      matchType = 'compound';
    } else if (isPrefixHead) {
      score += 1050 - Math.min(180, Math.max(0, wordNorm.length - queryNorm.length) * 3);
      matchType = 'prefix';
    } else if (isSubstringHead) {
      score += 780;
      matchType = 'prefix';
    }

    // 2. Romanized / English exact or prefix
    if (roman === queryNorm || (engTerms.length > 0 && engTerms.includes(queryNorm))) {
      score += 1900;
      if (matchType === 'meaning') matchType = 'exact';
    } else if (roman && roman.startsWith(queryNorm)) {
      score += 950;
      if (matchType === 'meaning') matchType = 'roman_english';
    } else if (engTerms.length > 0 && engTerms.some(t => t.startsWith(queryNorm))) {
      score += 880;
      if (matchType === 'meaning') matchType = 'roman_english';
    } else if ((roman && roman.includes(queryNorm)) || (english && english.includes(queryNorm))) {
      score += 560;
      if (matchType === 'meaning') matchType = 'roman_english';
    }

    // 3. Multi-token / meaning matches
    let matchedTokenCount = 0;
    for (let i = 0; i < queryTokens.length; i++) {
      const t = queryTokens[i];
      const tf = queryFoldTokens[i];
      if (wordNorm.includes(t) || wordFold.includes(tf)) {
        score += 260;
        matchedTokenCount++;
      } else if ((roman && roman.includes(t)) || (english && english.includes(t))) {
        score += 190;
        matchedTokenCount++;
      } else if (meaning.includes(t) || meaningFold.includes(tf)) {
        score += 65;
        matchedTokenCount++;
      } else if ((category && category.includes(t)) || (refLaw && refLaw.includes(t))) {
        score += 35;
        matchedTokenCount++;
      }
    }

    if (matchedTokenCount === queryTokens.length && queryTokens.length > 1) {
      if (wordNorm.includes(queryNorm) || wordFold.includes(queryFold)) {
        score += 400;
      } else {
        score += 180;
      }
    }

    if (score > 0) {
      if (isBhumi) score += 15;
      scored.push({ entry, score, matchType });
    }
  }

  if (scored.length > 400) {
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.word.length - b.entry.word.length ||
        (a.entry.word < b.entry.word ? -1 : a.entry.word > b.entry.word ? 1 : 0)
    );
  } else {
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.word.length - b.entry.word.length ||
        a.entry.word.localeCompare(b.entry.word, 'ne')
    );
  }

  // If there is an exact or headword match for a single-word/short lookup, keep results focused
  // (all headword/roman/english matches first, and cap noisy meaning-only matches)
  const hasStrongHeadMatch = scored.some(m => m.score >= 1000);
  if (hasStrongHeadMatch) {
    const headAndAlias = scored.filter(m => m.score >= 560);
    const topMeaningOnly = scored.filter(m => m.score < 560).slice(0, 5);
    return [...headAndAlias, ...topMeaningOnly];
  }

  return scored;
}

let activeSpeakingEntryId: string | null = null;
let activeSpeakerCallbacks: { onEnd?: () => void } | null = null;

export function isSabdakoshEntrySpeaking(id: string): boolean {
  return activeSpeakingEntryId === id;
}

export function stopSabdakoshSpeech(): void {
  activeSpeakingEntryId = null;
  if (activeSpeakerCallbacks?.onEnd) {
    try {
      activeSpeakerCallbacks.onEnd();
    } catch {
      // ignore
    }
  }
  activeSpeakerCallbacks = null;
  stopAllVoicePlayback();
}

export function speakSabdakoshEntry(
  entry: SabdakoshEntry,
  callbacks?: (() => void) | {
    onStart?: () => void;
    onEnd?: () => void;
    onError?: () => void;
  }
): boolean {
  stopSabdakoshSpeech();

  const cbObj =
    typeof callbacks === 'function'
      ? { onEnd: callbacks }
      : callbacks || {};

  const word = (entry.word || '').trim();
  const meaning = (entry.meaningNepali || '').trim();
  const eng = entry.englishTerm ? ` (${entry.englishTerm})` : '';
  const spokenText = `${word}${eng}। ${meaning}`;

  activeSpeakingEntryId = entry.id;
  activeSpeakerCallbacks = cbObj;

  cbObj.onStart?.();

  const success = speakWithBrowserFallback(spokenText, 'ne', {
    onEnd: () => {
      activeSpeakingEntryId = null;
      activeSpeakerCallbacks = null;
      cbObj.onEnd?.();
    },
    onError: () => {
      activeSpeakingEntryId = null;
      activeSpeakerCallbacks = null;
      cbObj.onError?.();
    },
  });

  if (!success) {
    activeSpeakingEntryId = null;
    activeSpeakerCallbacks = null;
    cbObj.onError?.();
  }

  return success;
}
