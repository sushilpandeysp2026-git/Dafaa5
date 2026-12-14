import type {
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  canonicalDedupDocKey,
  getDisplaySectionId,
  getDisplaySectionTitle,
  isAnusuchiRow,
  isLinkingCompendiumFolder,
} from './urlUtils';
import {
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
} from './summaryDocIds';
import {
  foldNepaliPhonetic,
  nepaliWordsToDigits,
  normalizeSearchText,
  toAsciiDigits,
} from './legalSearch';
import { transliterateRomanQuestionTokens } from './legalQueryIntent';
import { extractDefinitionClauses } from './cleanSpokenNepali';

export type NepaliLegalIntentClass =
  | 'definition'
  | 'penalty'
  | 'procedure'
  | 'limit_eligibility'
  | 'rights_duties'
  | 'general';

export interface NepaliIntentAnalysis {
  intent: NepaliLegalIntentClass;
  subjectTokens: string[];
  subjectPhrase: string;
  intentKeywords: string[];
  normalizedQuery: string;
}

const DEVA_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export function toDevanagariDigits(text: string): string {
  return (text || '').replace(/[0-9]/g, ch => DEVA_DIGITS[Number(ch)] || ch);
}

/**
 * Normalizes spoken Nepali number words (एक..पचास + पहिलो/दोस्रो/तेस्रो) and ASCII digits
 * to Devanagari numerals (१, २, ७, ५२) for consistent section/dafa matching.
 */
export function normalizeNepaliNumbersAndDigits(text: string): string {
  if (!text) return '';
  const withDigits = nepaliWordsToDigits(text.normalize('NFC'));
  return toDevanagariDigits(withDigits);
}

// Protected Devanagari nouns whose trailing syllables resemble suffixes ("सीमा", "क्षमा", etc.)
const PROTECTED_STEM_WORDS = new Set([
  'सीमा',
  'सिमा',
  'क्षमा',
  'जमा',
  'जिम्मा',
  'नामा',
  'आमा',
  'तथा',
  'यथा',
  'अन्य',
  'दफा',
  'धारा',
  'नियम',
  'ऐन',
  'पुर्जा',
  'जग्गा',
  'स्रेस्ता',
  'नक्सा',
  'मोही',
  'गुठी',
  'बिर्ता',
  'म्याद',
  'हदम्याद',
  'सजाय',
  'कैद',
  'मुआब्जा',
  'कित्ता',
  'कित्ताकाट',
  'परिभाषा',
  'प्रक्रिया',
  'निर्देशिका',
  'कार्यविधि',
  'नियमावली',
  'मापदण्ड',
  'सुकुम्बासी',
  'भूमिहीन',
  'अव्यवस्थित',
  'बसोबासी',
  'भ्रष्टाचार',
  'अख्तियार',
  'संविधान',
  'संबिधान',
  'मुलुकी',
  'अधिकार',
  'कर्तव्य',
  'दायित्व',
  'नागरिकता',
  'नागरिक',
]);

// Long noun/postposition suffixes stripped before compound verb endings
const LONG_NOUN_POSTPOSITION_SUFFIXES = [
  'हरूलाई',
  'हरुलाई',
  'हरूको',
  'हरुको',
  'अनुसार',
  'द्वारा',
  'हरू',
  'हरु',
  'बाट',
  'सँग',
  'संग',
  'प्रति',
  'लाई',
];

// Short single-syllable case postpositions (run AFTER verb/participle stripping so "खाएमा" strips "एमा" -> "खा")
const SHORT_NOUN_POSTPOSITION_SUFFIXES = [
  'को',
  'का',
  'की',
  'मा',
  'ले',
];

const VERB_PARTICIPLE_SUFFIXES = [
  'हुनेछ',
  'हुन्छ',
  'छन्',
  'एमा',
  'एको',
  'एकी',
  'एका',
  '\u0947मा', // ेमा (e.g. गरेमा -> गर)
  '\u0947को', // ेको (e.g. गरेको -> गर)
  '\u0947की', // ेकी
  '\u0947का', // ेका
  'नु',
  'ने',
  'छ',
];

const STOP_STEM_WORDS = new Set([
  'के',
  'कुन',
  'कहाँ',
  'कति',
  'कस्तो',
  'कसरी',
  'किन',
  'कहिले',
  'कस',
  'हो',
  'हुन्',
  'हन',
  'छ',
  'छन्',
  'छैन',
  'हुन्छ',
  'हुनेछ',
  'र',
  'वा',
  'तथा',
  'अथवा',
  'पनि',
  'तर',
  'यो',
  'त्यो',
  'यस',
  'उक्त',
  'कुनै',
  'सबै',
  'आदि',
  'भए',
  'भई',
  'गरे',
  'गरी',
  'गर्न',
  'गर्नुपर्ने',
  'हुन',
  'हुने',
  'दिनु',
  'लिने',
  'दिने',
  'खोज',
  'खोज्नुहोस्',
  'बताउनुहोस्',
  'भन्नुहोस्',
  'पढ्नुहोस्',
  'देखाउनुहोस्',
  'सुनाउनुहोस्',
  'बारे',
  'बारेमा',
  'सम्बन्धी',
  'लागि',
  'भित्र',
  'माथि',
  'तल',
  'अन्तर्गत',
  'बमोजिम',
  'अर्थ',
  'भनेको',
  'भन्ने',
  'भनिन्छ',
  'what',
  'is',
  'are',
  'the',
  'of',
  'in',
  'on',
  'to',
  'for',
  'and',
  'or',
  'how',
  'who',
  'which',
  'when',
  'where',
  'why',
  'if',
]);

// Generic legal terms that occur across nearly every document; kept in vocabulary with dampened weight
const GENERIC_LEGAL_TERMS = new Set([
  'ऐन',
  'नेपाल',
  'नेपालको',
  'जग्गा',
  'कानुन',
  'कानून',
  'व्यवस्था',
  'दफा',
  'धारा',
  'नियम',
  'उपदफा',
  'उपधारा',
  'अनुसूची',
  'सरकार',
  'मन्त्रालय',
  'विभाग',
  'कार्यालय',
  'प्रमुख',
  'सम्बन्धी',
  'कार्य',
  'प्रयोजन',
  'विषय',
  'तोकिए',
]);

function stripTrailingVirama(s: string): string {
  return s.endsWith('\u094D') ? s.slice(0, -1) : s;
}

function countDevaBaseChars(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x0905 && code <= 0x0939) || // vowels + consonants
      (code >= 0x0958 && code <= 0x0961) ||
      (code >= 0x0966 && code <= 0x096f) ||
      (code >= 0x0030 && code <= 0x0039) ||
      (code >= 0x0061 && code <= 0x007a)
    ) {
      count++;
    }
  }
  return count;
}

const STEM_WORD_CACHE = new Map<string, string>();
const FOLDED_STEM_CACHE = new Map<string, string>();
const MAX_STEM_CACHE_SIZE = 20000;

/**
 * Nepali Morphological Stemmer:
 * Strips common Nepali noun/postposition inflections and verb/participle endings
 * (e.g. "सुकुम्बासीलाई" -> "सुकुम्बासी", "खाएमा" -> "खा", "गर्नेलाई" -> "गर्न").
 */
export function stemNepaliWord(word: string): string {
  const rawIn = word || '';
  if (!rawIn) return '';
  const memoHit = STEM_WORD_CACHE.get(rawIn);
  if (memoHit !== undefined) return memoHit;

  const cleaned = rawIn
    .normalize('NFC')
    .replace(/^[()[\]{}"'“”‘’.,।:;!?]+|[()[\]{}"'“”‘’.,।:;!?]+$/g, '')
    .trim();

  if (!cleaned || cleaned.length <= 2) {
    if (STEM_WORD_CACHE.size > MAX_STEM_CACHE_SIZE) STEM_WORD_CACHE.clear();
    STEM_WORD_CACHE.set(rawIn, cleaned);
    return cleaned;
  }
  if (/^[a-z0-9०-९]+$/i.test(cleaned)) {
    const low = cleaned.toLowerCase();
    if (STEM_WORD_CACHE.size > MAX_STEM_CACHE_SIZE) STEM_WORD_CACHE.clear();
    STEM_WORD_CACHE.set(rawIn, low);
    return low;
  }
  if (PROTECTED_STEM_WORDS.has(cleaned)) {
    if (STEM_WORD_CACHE.size > MAX_STEM_CACHE_SIZE) STEM_WORD_CACHE.clear();
    STEM_WORD_CACHE.set(rawIn, cleaned);
    return cleaned;
  }

  let cur = cleaned;

  const stripSuffixList = (wordIn: string, suffixes: string[]): string => {
    let out = wordIn;
    for (const suf of suffixes) {
      if (!out.endsWith(suf) || out.length <= suf.length + 1) continue;
      const cand = out.slice(0, out.length - suf.length);
      if (cand.endsWith('\u094D')) continue;
      if (suf.length <= 2 && countDevaBaseChars(cand) < 2) continue;
      if (countDevaBaseChars(cand) < 1 || cand.length < 2) continue;
      return cand;
    }
    return out;
  };

  // Pass 1: strip long noun/plural suffixes ("गर्नेलाई" -> "गर्ने", "सुकुम्बासीहरूको" -> "सुकुम्बासी")
  for (let pass = 0; pass < 2; pass++) {
    if (PROTECTED_STEM_WORDS.has(cur)) break;
    const next = stripSuffixList(cur, LONG_NOUN_POSTPOSITION_SUFFIXES);
    if (next === cur) break;
    cur = next;
  }

  if (PROTECTED_STEM_WORDS.has(cur)) return cur;

  // Pass 2: strip verb/participle endings BEFORE short 'मा'/'को' so "खाएमा" -> "खा"
  for (const vsuf of VERB_PARTICIPLE_SUFFIXES) {
    if (!cur.endsWith(vsuf)) continue;
    // Special conjunct handling: "गर्ने" / "भन्ने" / "मिल्ने" (virama + ने) -> preserve "न" ("गर्न")
    if (vsuf === 'ने') {
      const baseWithoutNe = cur.slice(0, cur.length - 2);
      if (baseWithoutNe.endsWith('\u094D') && cur.length >= 4) {
        return cur.slice(0, cur.length - 1); // drop only 'े' -> "गर्न"
      }
      if (countDevaBaseChars(baseWithoutNe) >= 1 && baseWithoutNe.length >= 2) {
        return baseWithoutNe;
      }
      continue;
    }
    if (vsuf === 'नु') {
      const baseWithoutNu = cur.slice(0, cur.length - 2);
      if (baseWithoutNu.endsWith('\u094D') && cur.length >= 4) {
        return cur.slice(0, cur.length - 1);
      }
      if (countDevaBaseChars(baseWithoutNu) >= 2) {
        return baseWithoutNu;
      }
      continue;
    }
    if (vsuf.startsWith('\u0947')) {
      const cand = cur.slice(0, cur.length - vsuf.length);
      if (cand.length >= 2 && countDevaBaseChars(cand) >= 2 && !cand.endsWith('\u094D')) {
        return cand;
      }
      continue;
    }
    const cand = stripTrailingVirama(cur.slice(0, cur.length - vsuf.length));
    // Allow 2-char roots for "खाएमा" -> "खा" and "दिएको" -> "दि", guard tiny 1-char scraps
    if (cand.length >= 2 && countDevaBaseChars(cand) >= 1) {
      // Avoid stripping standalone "छ" unless preceding stem is long enough (>= 4 code units)
      if (vsuf === 'छ' && cur.length < 4) continue;
      return cand;
    }
  }

  // Pass 3: strip remaining short noun case postpositions ("भ्रष्टाचारको" -> "भ्रष्टाचार")
  if (!PROTECTED_STEM_WORDS.has(cur)) {
    cur = stripSuffixList(cur, SHORT_NOUN_POSTPOSITION_SUFFIXES);
  }

  if (STEM_WORD_CACHE.size > MAX_STEM_CACHE_SIZE) STEM_WORD_CACHE.clear();
  STEM_WORD_CACHE.set(rawIn, cur);
  return cur;
}

const COLLOQUIAL_LEGAL_EXPANSIONS: Array<[RegExp, string[]]> = [
  [/(?:घुस|घूस|कमिसन|bribe|bribery|kickback|corrupt|corruption)/iu, ['रिसवत', 'भ्रष्टाचार', 'लिने', 'दिने', 'सजाय']],
  [/(?:ड्रोन|मानवरहित|drone|uav)/iu, ['मानवरहित', 'हवाई', 'उपकरण', 'नापी', 'अनुमति']],
  [/(?:लालपुर्जा|पुर्जा|purja|lalpurja|certificate)/iu, ['जग्गाधनी', 'प्रमाण', 'पुर्जा', 'उपलब्ध', 'वितरण']],
  [/(?:कित्ता\s*काट|कित्ताकाट|खण्डीकरण|प्लटिङ|plotting|subdivision|fragmentation)/iu, ['कित्ताकाट', 'कित्ता', 'काट', 'खण्डीकरण', 'भूउपयोग']],
  [/(?:नामसारी|namsari|namjari|mutation)/iu, ['दाखिल', 'खारेज', 'नामसारी', 'हक', 'हस्तान्तरण']],
  [/(?:हत्या|मारेमा|murder|homicide)/iu, ['कर्तव्य', 'ज्यान', 'सजाय', 'जन्मकैद']],
  [/(?:नागरिकता|citizenship|nagrikta)/iu, ['वंशज', 'अङ्गीकृत', 'नागरिकता', 'प्रमाणपत्र']],
  [/(?:बलात्कार|करणी|rape|assault)/iu, ['जबर्जस्ती', 'करणी']],
  [/(?:सुकुम्बासी|भूमिहीन|अव्यवस्थित|सुकुम्वासी|sukumbasi|bhumihin|abyabasthit)/iu, ['भूमिहीन', 'सुकुम्बासी', 'दलित', 'अव्यवस्थित', 'बसोबासी']],
  [/(?:मोही|तल्सिङ|कुत|mohi|talsing)/iu, ['मोही', 'मोहियानी', 'तल्सिङ', 'कुत']],
  [/(?:गुठी|बिर्ता|उखडा|guthi|birta|ukhada)/iu, ['गुठी', 'बिर्ता', 'उखडा', 'रैकर']],
  [/(?:हदबन्दी|मुआब्जा|hadbandi|compensation|muabja)/iu, ['हदबन्दी', 'मुआब्जा', 'क्षतिपूर्ति']],
  [/(?:हालसाविक|नक्सा|कित्तानापी|halsabik|naksa)/iu, ['हालसाविक', 'नक्सा', 'कित्तानापी', 'नापजाँच']],
  [/(?:रोक्का|फुकुवा|rokka|fukuwa)/iu, ['रोक्का', 'फुकुवा']],
  [/(?:अंशबण्डा|अंश|anshabanda|partition)/iu, ['अंशबण्डा', 'अंश']],
  [/(?:हदम्याद|म्याद|पुनरावेदन|पुनरावलोकन|appeal|deadline)/iu, ['हदम्याद', 'म्याद', 'पुनरावेदन', 'पुनरावलोकन']],
  [/(?:मौलिक\s*हक|अधिकार|संविधान|fundamental)/iu, ['मौलिक', 'हक', 'अधिकार', 'कर्तव्य']],
];

/**
 * Expands colloquial spoken Nepali/English legal phrases into official statutory terms.
 */
export function expandNepaliColloquialSynonyms(queryText: string): string[] {
  const expanded: string[] = [];
  const translit = transliterateRomanQuestionTokens(queryText || '');
  const combined = `${queryText || ''} ${translit}`;
  for (const [rx, terms] of COLLOQUIAL_LEGAL_EXPANSIONS) {
    if (rx.test(combined)) {
      for (const term of terms) {
        const stem = foldNepaliPhonetic(normalizeSearchText(stemNepaliWord(term)));
        if (stem && !expanded.includes(stem)) {
          expanded.push(stem);
        }
      }
    }
  }
  return expanded;
}

const COMPOUND_LEGAL_BIGRAMS: Array<[RegExp, string]> = [
  [/कित्ता\s+काट/gu, 'कित्ता काट कित्ताकाट'],
  [/नाप\s+जाँच/gu, 'नाप जाँच नापजाँच'],
  [/माल\s+पोत/gu, 'माल पोत मालपोत'],
  [/हद\s+म्याद/gu, 'हद म्याद हदम्याद'],
  [/जग्गा\s+धनी/gu, 'जग्गा धनी जग्गाधनी'],
  [/भू\s+उपयोग/gu, 'भू उपयोग भूउपयोग'],
  [/दाखिल\s+खारेज/gu, 'दाखिल खारेज दाखिलखारेज'],
  [/अंश\s+बण्डा/gu, 'अंश बण्डा अंशबण्डा'],
  [/भूमि\s+हीन/gu, 'भूमि हीन भूमिहीन'],
];

/**
 * Tokenizes & morphologically stems Nepali/English legal text into canonical folded stems.
 */
export function tokenizeAndStemNepaliText(
  rawText: string,
  options?: { keepStopwords?: boolean; keepNumbers?: boolean; isDocumentIndex?: boolean }
): string[] {
  if (!rawText) return [];
  let expandedCompounds = rawText;
  if (
    rawText.includes('कित्ता') ||
    rawText.includes('नाप') ||
    rawText.includes('माल') ||
    rawText.includes('हद') ||
    rawText.includes('जग्गा') ||
    rawText.includes('भू') ||
    rawText.includes('दाखिल') ||
    rawText.includes('अंश') ||
    rawText.includes('भूमि')
  ) {
    for (const [rx, repl] of COMPOUND_LEGAL_BIGRAMS) {
      expandedCompounds = expandedCompounds.replace(rx, repl);
    }
  }
  const hasAsciiLetters = /[a-zA-Z]/.test(expandedCompounds);
  const translit = hasAsciiLetters
    ? transliterateRomanQuestionTokens(expandedCompounds)
    : expandedCompounds;
  const withDevaDigits = options?.isDocumentIndex
    ? toDevanagariDigits(translit)
    : normalizeNepaliNumbersAndDigits(translit);
  const normAscii = normalizeSearchText(toAsciiDigits(withDevaDigits));
  if (!normAscii) return [];

  const tokens: string[] = [];
  const rawParts = normAscii.split(' ');
  for (let i = 0; i < rawParts.length; i++) {
    const t = rawParts[i].trim();
    if (!t) continue;
    if (/^\d+$/.test(t)) {
      if (options?.keepNumbers !== false) {
        tokens.push(toDevanagariDigits(t));
      }
      continue;
    }
    if (!options?.keepStopwords && STOP_STEM_WORDS.has(t)) continue;
    let folded = FOLDED_STEM_CACHE.get(t);
    if (folded === undefined) {
      const stemmed = stemNepaliWord(t);
      if (!stemmed || stemmed.length < 2) {
        folded = '';
      } else {
        folded = foldNepaliPhonetic(stemmed);
      }
      if (FOLDED_STEM_CACHE.size > MAX_STEM_CACHE_SIZE) FOLDED_STEM_CACHE.clear();
      FOLDED_STEM_CACHE.set(t, folded);
    }
    if (!folded || folded.length < 2) continue;
    if (!options?.keepStopwords && STOP_STEM_WORDS.has(folded)) continue;
    tokens.push(folded);
  }
  return tokens;
}

/**
 * Question-Intent Classification Engine (`definition`, `penalty`, `procedure`,
 * `limit_eligibility`, `rights_duties`, `general`) + clean subject extraction.
 */
export function detectNepaliLegalIntent(query: string): NepaliIntentAnalysis {
  const raw = (query || '').trim();
  const transliterated = normalizeNepaliNumbersAndDigits(transliterateRomanQuestionTokens(raw));
  const norm = normalizeSearchText(toAsciiDigits(transliterated));

  let intent: NepaliLegalIntentClass = 'general';
  let intentKeywords: string[] = [];

  if (
    /(?:अर्थ|परिभाषा|भनेको|भन्नाले|केलाई\s*भनिन्छ|कसलाई\s*भनिन्छ|स्पष्टीकरण|मतलब|अभिप्राय|meaning|definition|define|what\s+is|who\s+is)/iu.test(
      norm
    )
  ) {
    intent = 'definition';
    intentKeywords = ['परिभाषा', 'भन्नाले', 'स्पष्टीकरण', 'अर्थ'];
  } else if (
    /(?:सजाय|दण्ड|कैद|जरिवाना|हर्जाना|असुल|खाएमा|गरेमा|मारेमा|punishment|penalty|fine|jail)/iu.test(
      norm
    )
  ) {
    intent = 'penalty';
    intentKeywords = ['सजाय', 'दण्ड', 'कैद', 'जरिवाना'];
  } else if (
    /(?:पुर्जा|लालपुर्जा|वितरण|बाँड|प्रक्रिया|दर्ता|निवेदन|आवेदन|छानबिन|उपलब्ध|कसरी|कहाँ|गराउने|process|apply|how\s+to)/iu.test(
      norm
    )
  ) {
    intent = 'procedure';
    intentKeywords = ['पुर्जा', 'वितरण', 'उपलब्ध', 'दर्ता', 'प्रक्रिया', 'निवेदन', 'समिति'];
  } else if (
    /(?:कति|हदम्याद|म्याद|हदबन्दी|क्षेत्रफल|सीमा|मापदण्ड|योग्यता|पात्रता|पहिचान|प्रमाणीकरण|शर्त|सर्त|रोपनी|बिघा|कठ्ठा|दिन|महिना|वर्ष|deadline|limit|criteria|eligibility)/iu.test(
      norm
    )
  ) {
    intent = 'limit_eligibility';
    intentKeywords = ['हदम्याद', 'म्याद', 'मापदण्ड', 'योग्यता', 'हदबन्दी', 'सीमा', 'दिन', 'वर्ष'];
  } else if (
    /(?:अधिकार|कर्तव्य|दायित्व|मौलिक\s*हक|काम[\s,]*कर्तव्य|जिम्मेवारी|कसले|right|duty)/iu.test(
      norm
    )
  ) {
    intent = 'rights_duties';
    intentKeywords = ['अधिकार', 'कर्तव्य', 'दायित्व', 'हक'];
  }

  const intentStripSet = new Set([
    'अर्थ',
    'परिभाषा',
    'भनेको',
    'भन्नाले',
    'स्पष्टीकरण',
    'सजाय',
    'दण्ड',
    'कैद',
    'जरिवाना',
    'प्रक्रिया',
    'वितरण',
    'बाँड',
    'मापदण्ड',
    'योग्यता',
    'पात्रता',
    'हदम्याद',
    'म्याद',
    'अधिकार',
    'कर्तव्य',
    'दायित्व',
    'ऐन',
    'नियमावली',
    'निर्देशिका',
    'कार्यविधि',
    'संविधान',
    'दफा',
    'धारा',
    'नियम',
  ]);

  const allTokens = tokenizeAndStemNepaliText(raw, { keepNumbers: false });
  const subjectTokens: string[] = [];
  for (const t of allTokens) {
    if (intentStripSet.has(t) || STOP_STEM_WORDS.has(t)) continue;
    if (!subjectTokens.includes(t)) subjectTokens.push(t);
  }

  return {
    intent,
    subjectTokens,
    subjectPhrase: subjectTokens.join(' '),
    intentKeywords: intentKeywords.map(k => foldNepaliPhonetic(stemNepaliWord(k))),
    normalizedQuery: transliterated,
  };
}

interface Bm25DocEntry {
  row: LegalRow;
  canonKey: string;
  isLinking: boolean;
  isAnusuchi: boolean;
  isDefinitionSection: boolean;
  titleTf: Map<string, number>;
  titleLen: number;
  bodyTf: Map<string, number>;
  bodyLen: number;
  titleFoldedBlob: string;
  bodyFoldedBlob: string;
  defClauses: Array<{ headFold: string; isComplete: boolean }>;
}

export interface NepaliBm25Index {
  docs: Bm25DocEntry[];
  idf: Map<string, number>;
  avgTitleLen: number;
  avgBodyLen: number;
  docCount: number;
}

export interface NepaliBm25ScoredHit {
  row: LegalRow;
  score: number; // Normalized [0..1.4]
  rawBm25: number;
  matchedDistinctCount: number;
  titleMatchedCount: number;
}

const bm25IndexCache = new WeakMap<
  LegalRow[],
  { sig: string; dafaSize: number; pdfSize: number; index: NepaliBm25Index }
>();
const bm25SignatureLru = new Map<string, NepaliBm25Index>();
const MAX_BM25_LRU = 12;

function getBm25RowsSignature(rows: LegalRow[], dafaSize: number, pdfSize: number): string {
  const n = rows.length;
  if (n === 0) return `0|${dafaSize}|${pdfSize}`;
  const first = rows[0];
  const mid = rows[n >> 1];
  const last = rows[n - 1];
  const rowTag = (r: LegalRow) =>
    `${r.pdf_path || ''}:${r.section_id || r.anusuchi_id || ''}:${r.title_page || ''}`;
  return `${n}|${dafaSize}|${pdfSize}|${rowTag(first)}|${rowTag(mid)}|${rowTag(last)}`;
}

function buildTermFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    tf.set(t, (tf.get(t) || 0) + 1);
  }
  return tf;
}

/**
 * Builds an in-memory BM25 + IDF + Structural Heading index across all rows
 * AND their full hydrated offline section summaries (summaryNepali, updafaItems, keyObligations).
 */
export function buildNepaliBm25Index(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): NepaliBm25Index {
  const canonicalIdx = cachedDafaMap
    ? getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(cachedDafaMap)
    : undefined;

  const pdfOverviewByCanon = new Map<string, string>();
  if (cachedPdfSummaries && cachedPdfSummaries.length > 0) {
    for (const ps of cachedPdfSummaries) {
      const k = canonicalDedupDocKey(ps.pdfName || ps.pdfPath);
      if (!k || pdfOverviewByCanon.has(k)) continue;
      const text = [ps.overview || '', ...(ps.keyPoints || []).slice(0, 4)].filter(Boolean).join(' ');
      if (text) pdfOverviewByCanon.set(k, text.slice(0, 600));
    }
  }

  const docs: Bm25DocEntry[] = [];
  const df = new Map<string, number>();
  let totalTitleLen = 0;
  let totalBodyLen = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const displayTitle = getDisplaySectionTitle(row) || row.title_name || '';
    const displayAnuTitle = row.anusuchi_title || '';
    const displaySecId = getDisplaySectionId(row) || row.section_id || '';
    const cleanPdf = (row.pdf_name || '')
      .replace(/\.pdf$/gi, '')
      .replace(/\([^)]*\)/g, ' ')
      .trim();

    const rec =
      cachedDafaMap && cachedDafaMap.size > 0
        ? (canonicalIdx ? findBestDafaRecordForRow(row, cachedDafaMap, canonicalIdx) : undefined) ||
          cachedDafaMap.get(buildDafaSummaryDocId(row))
        : undefined;

    const updafaArr = Array.isArray(rec?.updafaItems) ? rec!.updafaItems : [];
    const updafaHeadings = updafaArr
      .map(u => [u.label || '', u.title || ''].filter(Boolean).join(' '))
      .filter(Boolean)
      .join(' ');
    const updafaBodies = updafaArr
      .map(u =>
        [u.summaryNepali || '', ...(Array.isArray(u.obligations) ? u.obligations : [])]
          .filter(Boolean)
          .join(' ')
      )
      .filter(Boolean)
      .join('\n');

    const titleRaw = [displaySecId, displayTitle, displayAnuTitle, cleanPdf, updafaHeadings]
      .filter(Boolean)
      .join(' ');
    const canonKey = canonicalDedupDocKey(row.pdf_name || row.pdf_path);
    const bodyRaw = [
      rec?.summaryNepali || '',
      updafaBodies || rec?.updafaSummary || '',
      ...(Array.isArray(rec?.keyObligations) ? rec!.keyObligations : []),
      !rec && canonKey ? pdfOverviewByCanon.get(canonKey) || '' : '',
    ]
      .filter(Boolean)
      .join('\n');

    const titleTokens = tokenizeAndStemNepaliText(titleRaw, {
      keepNumbers: true,
      isDocumentIndex: true,
    });
    const bodyTokens = tokenizeAndStemNepaliText(bodyRaw, {
      keepNumbers: true,
      isDocumentIndex: true,
    });

    const titleTf = buildTermFrequency(titleTokens);
    const bodyTf = buildTermFrequency(bodyTokens);

    const seenDocTerms = new Set<string>();
    for (const k of titleTf.keys()) seenDocTerms.add(k);
    for (const k of bodyTf.keys()) seenDocTerms.add(k);
    for (const term of seenDocTerms) {
      df.set(term, (df.get(term) || 0) + 1);
    }

    const defClausesRaw = bodyRaw ? extractDefinitionClauses(bodyRaw) : [];
    const defClauses = defClausesRaw.map(c => ({
      headFold: foldNepaliPhonetic(normalizeSearchText(c.headTerm)),
      isComplete:
        /(?:सम्झनु\s*पर्दछ|सम्झनुपर्छ|सम्झनु\s*पर्छ|जनाउँछ|बुझ्नुपर्छ|बुझ्नु\s*पर्दछ)/.test(
          c.fullText
        ) && /[।.?!]['"”’)]*$/.test(c.fullText.trim()),
    }));

    const isDefSec =
      /परिभाषा|अर्थ|स्पष्टीकरण/.test(`${displayTitle} ${displayAnuTitle}`) ||
      defClauses.length >= 2;

    totalTitleLen += titleTokens.length;
    totalBodyLen += bodyTokens.length;

    docs.push({
      row,
      canonKey,
      isLinking: isLinkingCompendiumFolder(row.folder_id || row.folder_name || row.pdf_path),
      isAnusuchi: isAnusuchiRow(row),
      isDefinitionSection: isDefSec,
      titleTf,
      titleLen: titleTokens.length,
      bodyTf,
      bodyLen: bodyTokens.length,
      titleFoldedBlob: foldNepaliPhonetic(normalizeSearchText(toAsciiDigits(titleRaw))),
      bodyFoldedBlob: foldNepaliPhonetic(normalizeSearchText(toAsciiDigits(bodyRaw.slice(0, 2600)))),
      defClauses,
    });
  }

  const N = Math.max(1, docs.length);
  const idf = new Map<string, number>();
  for (const [term, freq] of df.entries()) {
    const rawIdf = Math.log(1 + (N - freq + 0.5) / (freq + 0.5));
    // Dampen generic Nepali legal words so rare terms ("रिसवत", "हदम्याद", "सुकुम्बासी") carry 4x–6x higher signal
    const weightMultiplier = GENERIC_LEGAL_TERMS.has(term) ? 0.28 : 1.0;
    idf.set(term, rawIdf * weightMultiplier);
  }

  return {
    docs,
    idf,
    avgTitleLen: Math.max(4, totalTitleLen / N),
    avgBodyLen: Math.max(18, totalBodyLen / N),
    docCount: N,
  };
}

export function getCachedNepaliBm25Index(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): NepaliBm25Index {
  const dafaSize = cachedDafaMap?.size ?? 0;
  const pdfSize = cachedPdfSummaries?.length ?? 0;
  const sig = getBm25RowsSignature(rows, dafaSize, pdfSize);
  const cached = bm25IndexCache.get(rows);
  if (cached && cached.sig === sig && cached.dafaSize === dafaSize && cached.pdfSize === pdfSize) {
    return cached.index;
  }
  const lruHit = bm25SignatureLru.get(sig);
  if (lruHit) {
    bm25SignatureLru.delete(sig);
    bm25SignatureLru.set(sig, lruHit);
    bm25IndexCache.set(rows, { sig, dafaSize, pdfSize, index: lruHit });
    return lruHit;
  }
  const index = buildNepaliBm25Index(rows, cachedDafaMap, cachedPdfSummaries);
  bm25IndexCache.set(rows, { sig, dafaSize, pdfSize, index });
  bm25SignatureLru.set(sig, index);
  if (bm25SignatureLru.size > MAX_BM25_LRU) {
    const oldest = bm25SignatureLru.keys().next().value;
    if (oldest) bm25SignatureLru.delete(oldest);
  }
  return index;
}

/**
 * Scores all rows in the corpus using:
 * 1. Nepali morphological stemming (`stemNepaliWord`)
 * 2. BM25 with IDF term-rarity weighting (4x–6x boost for rare legal concepts)
 * 3. 3x structural heading & sub-section title weighting
 * 4. Colloquial-to-legal synonym expansion
 * 5. Question-intent classification & clause completeness boost
 */
export function scoreNepaliBm25Query(
  index: NepaliBm25Index,
  query: string,
  options?: {
    topK?: number;
    intentAnalysis?: NepaliIntentAnalysis;
  }
): NepaliBm25ScoredHit[] {
  const topK = options?.topK ?? 15;
  const intentInfo = options?.intentAnalysis || detectNepaliLegalIntent(query);
  const baseTerms = tokenizeAndStemNepaliText(query, { keepNumbers: true });
  const synonymTerms = expandNepaliColloquialSynonyms(query);

  const queryWeights = new Map<string, { idf: number; isSynonym: boolean; isSubject: boolean }>();
  const subjectSet = new Set(intentInfo.subjectTokens);

  for (const t of baseTerms) {
    if (!queryWeights.has(t)) {
      const termIdf = index.idf.get(t) ?? 2.5;
      queryWeights.set(t, { idf: termIdf, isSynonym: false, isSubject: subjectSet.has(t) });
    }
  }
  for (const syn of synonymTerms) {
    if (!queryWeights.has(syn)) {
      const termIdf = index.idf.get(syn) ?? 2.8;
      queryWeights.set(syn, { idf: termIdf * 0.92, isSynonym: true, isSubject: false });
    }
  }

  if (queryWeights.size === 0) return [];

  const termList = Array.from(queryWeights.entries());
  const maxPossibleIdfSum =
    termList.reduce((acc, [tok, meta]) => acc + meta.idf * (meta.isSynonym ? 0.55 : 1.0) + (tok ? 0 : 0), 0) || 1;

  // BM25 constants (field-level BM25F)
  const k1 = 1.4;
  const bTitle = 0.45;
  const bBody = 0.65;
  const TITLE_BOOST = 3.0;
  const BODY_BOOST = 1.0;

  const subjectFoldTokens = intentInfo.subjectTokens.filter(t => t.length >= 2);
  const subjectPhraseFold = foldNepaliPhonetic(normalizeSearchText(intentInfo.subjectPhrase));

  const topResults: NepaliBm25ScoredHit[] = [];

  for (let i = 0; i < index.docs.length; i++) {
    const doc = index.docs[i];
    let bm25Raw = 0;
    let matchedDistinct = 0;
    let matchedDirect = 0;
    let titleMatchedCount = 0;
    let matchedRareSubject = 0;

    for (let j = 0; j < termList.length; j++) {
      const [term, meta] = termList[j];
      const tfTitle = doc.titleTf.get(term) || 0;
      const tfBody = doc.bodyTf.get(term) || 0;
      if (tfTitle === 0 && tfBody === 0) continue;

      matchedDistinct += 1;
      if (!meta.isSynonym) matchedDirect += 1;
      if (meta.isSubject) matchedRareSubject += 1;
      if (tfTitle > 0) titleMatchedCount += 1;

      const normTitleTf =
        tfTitle > 0
          ? (tfTitle * (k1 + 1)) /
            (tfTitle + k1 * (1 - bTitle + bTitle * (doc.titleLen / index.avgTitleLen)))
          : 0;
      const normBodyTf =
        tfBody > 0
          ? (tfBody * (k1 + 1)) /
            (tfBody + k1 * (1 - bBody + bBody * (doc.bodyLen / index.avgBodyLen)))
          : 0;

      const combinedFieldTf = normTitleTf * TITLE_BOOST + normBodyTf * BODY_BOOST;
      bm25Raw += meta.idf * (combinedFieldTf / (combinedFieldTf + 0.9));
    }

    if (matchedDistinct === 0) continue;

    // Normalized base score roughly in [0..1]
    let normScore = Math.min(1.05, bm25Raw / Math.max(2.2, maxPossibleIdfSum * 1.15));

    // Direct subject coverage ratio (ensures queries with multiple rare nouns require covering them)
    if (subjectFoldTokens.length > 0) {
      const subCov = matchedRareSubject / subjectFoldTokens.length;
      normScore = normScore * 0.72 + subCov * 0.28;
    }

    // Intent-aware structural boost / penalty
    if (intentInfo.intent === 'definition') {
      if (doc.isDefinitionSection) normScore += 0.16;
      if (doc.defClauses.length > 0 && subjectFoldTokens.length > 0) {
        let completeHit = false;
        let partialHit = false;
        for (const cl of doc.defClauses) {
          const hit =
            (subjectPhraseFold && cl.headFold.includes(subjectPhraseFold)) ||
            subjectFoldTokens.every(st => cl.headFold.includes(st));
          if (hit) {
            partialHit = true;
            if (cl.isComplete) {
              completeHit = true;
              break;
            }
          }
        }
        if (completeHit) normScore += 0.34;
        else if (partialHit) normScore -= 0.12;
      }
    } else if (intentInfo.intent === 'procedure') {
      const procHits = intentInfo.intentKeywords.filter(
        kw => doc.titleFoldedBlob.includes(kw) || doc.bodyFoldedBlob.includes(kw)
      ).length;
      if (procHits > 0) normScore += Math.min(0.22, procHits * 0.08);
      if (doc.isDefinitionSection) normScore -= 0.14;
    } else if (intentInfo.intent === 'penalty') {
      const penHits = intentInfo.intentKeywords.filter(
        kw => doc.titleFoldedBlob.includes(kw) || doc.bodyFoldedBlob.includes(kw)
      ).length;
      if (penHits > 0) normScore += Math.min(0.24, penHits * 0.09);
      if (doc.isDefinitionSection) normScore -= 0.12;
    } else if (intentInfo.intent === 'limit_eligibility') {
      const limHits = intentInfo.intentKeywords.filter(
        kw => doc.titleFoldedBlob.includes(kw) || doc.bodyFoldedBlob.includes(kw)
      ).length;
      if (limHits > 0) normScore += Math.min(0.22, limHits * 0.08);
      if (/[०-९0-9]+\s*(?:दिन|महिना|वर्ष|रोपनी|बिघा|कठ्ठा)/.test(doc.bodyFoldedBlob)) {
        normScore += 0.08;
      }
      if (doc.isDefinitionSection) normScore -= 0.1;
    } else if (intentInfo.intent === 'rights_duties') {
      const rdHits = intentInfo.intentKeywords.filter(
        kw => doc.titleFoldedBlob.includes(kw) || doc.bodyFoldedBlob.includes(kw)
      ).length;
      if (rdHits > 0) normScore += Math.min(0.22, rdHits * 0.08);
      if (doc.isDefinitionSection) normScore -= 0.1;
    }

    // Title-Subject structural heading boost so sections titled around the topic win cleanly
    if (titleMatchedCount > 0) {
      if (subjectPhraseFold && doc.titleFoldedBlob.includes(subjectPhraseFold)) {
        normScore += 0.24;
      } else if (subjectFoldTokens.length > 0) {
        const titleSubjectHits = subjectFoldTokens.filter(st => doc.titleTf.has(st)).length;
        if (titleSubjectHits === subjectFoldTokens.length) {
          normScore += 0.22;
        } else if (titleSubjectHits > 0) {
          normScore += 0.1;
        }
      }
    }

    // Prefer primary folders (1–9, 13) over compendium duplicates (10/11/12) and Sections over Appendices
    if (!doc.isLinking) normScore += 0.04;
    if (doc.isAnusuchi && !/अनुसूची|anusuchi|schedule/i.test(query)) {
      normScore -= 0.1;
    }
    if (matchedDirect === 0 && synonymTerms.length > 0 && matchedDistinct >= 2) {
      normScore += 0.06;
    }

    if (normScore < 0.18) continue;

    if (topResults.length < topK || normScore > topResults[topResults.length - 1].score) {
      topResults.push({
        row: doc.row,
        score: normScore,
        rawBm25: bm25Raw,
        matchedDistinctCount: matchedDistinct,
        titleMatchedCount,
      });
      topResults.sort((a, b) => b.score - a.score || b.matchedDistinctCount - a.matchedDistinctCount);
      if (topResults.length > topK) topResults.length = topK;
    }
  }

  return topResults;
}

export interface DecomposedSubIntent {
  subQuery: string;
  focusTopic: string;
  intent: NepaliLegalIntentClass;
}

export interface DecomposedQueryPlan {
  isMultiPart: boolean;
  sharedSubject: string;
  strippedQuestion: string;
  subIntents: DecomposedSubIntent[];
  wantsFullDetails: boolean;
}

const QUESTION_SIGNAL_RX =
  /(?:कहाँ|कति|कसरी|के|कुन|को|कहिले|पर्छ|पाइन्छ|लाग्छ|हुन्छ|हुनेछ|दिनु|गरिन्छ|सजाय|दण्ड|जरिवाना|शुल्क|दस्तुर|निवेदन|आवेदन|पुर्जा|लालपुर्जा|हदम्याद|म्याद|मापदण्ड|क्षेत्रफल|सीमा|प्रक्रिया|व्यवस्था|अर्थ|परिभाषा|where|how|much|many|fee|limit|penalty|apply|what|when)/iu;

const KNOWN_SHARED_SUBJECT_RX =
  /(भूमिहीन\s+सुकुम्बासी|भूमिहीन\s+दलित|अव्यवस्थित\s+बसोबासी|सुकुम्बासी|मोही|जग्गाधनी|जग्गावाला|नागरिकता|कित्ताकाट|हदबन्दी|मुआब्जा|गुठी|बिर्ता|उखडा|रिसवत|भ्रष्टाचार|अख्तियार|नापजाँच|हालसाविक|नामसारी)/iu;

function inferSubIntentTopicLabel(clause: string, intent: NepaliLegalIntentClass): string {
  const c = clause || '';
  if (/(?:शुल्क|दस्तुर|राजश्व|पैसा|रुपैयाँ|रकम|खर्च|fee|cost)/iu.test(c)) {
    return 'शुल्क र दस्तुर';
  }
  if (/(?:निवेदन|आवेदन|कहाँ\s*(?:जाने|दिने|गर्ने|बुझाउने)|प्रक्रिया|दर्ता)/iu.test(c)) {
    return 'निवेदन र प्रक्रिया';
  }
  if (/(?:पुर्जा|लालपुर्जा|प्रमाणपत्र|वितरण|बाँड)/iu.test(c)) {
    return 'पुर्जा वितरण प्रक्रिया';
  }
  if (/(?:कति\s*जग्गा|क्षेत्रफल|रोपनी|बिघा|कठ्ठा|हदबन्दी|सीमा|पाइन्छ)/iu.test(c)) {
    return 'जग्गाको क्षेत्रफल र सीमा';
  }
  if (/(?:हदम्याद|म्याद|कति\s*दिन|कति\s*वर्ष|अवधि)/iu.test(c)) {
    return 'हदम्याद र समयसीमा';
  }
  if (/(?:सजाय|दण्ड|कैद|जरिवाना|कारबाही)/iu.test(c)) {
    return 'दण्ड र सजाय';
  }
  if (intent === 'definition') return 'कानुनी परिभाषा';
  if (intent === 'rights_duties') return 'हक, अधिकार र कर्तव्य';
  if (intent === 'limit_eligibility') return 'योग्यता, सीमा र मापदण्ड';
  if (intent === 'procedure') return 'प्रक्रिया र कार्यविधि';
  if (intent === 'penalty') return 'दण्ड र सजाय';
  return 'सम्बन्धित कानुनी व्यवस्था';
}

/**
 * Decomposes long conversational / multi-part spoken questions into up to 3 distinct legal sub-intents
 * while preserving the shared subject (e.g., "म भूमिहीन सुकुम्बासी हुँ, मैले कहाँ निवेदन दिने,
 * कति जग्गा पाइन्छ र शुल्क कति लाग्छ?").
 */
export function decomposeLongLegalQuery(query: string): DecomposedQueryPlan {
  const raw = (query || '').trim();
  const wantsFullDetails =
    /(?:पूरा\s*विवरण|विस्तारमा|सबै\s*उपदफा|सबै\s*उपधारा|पूर्ण\s*पाठ|full\s*detail|everything)/iu.test(
      raw
    );
  if (!raw) {
    return {
      isMultiPart: false,
      sharedSubject: '',
      strippedQuestion: '',
      subIntents: [],
      wantsFullDetails,
    };
  }

  let sharedSubject = '';
  let working = raw;

  // 1. Extract persona/subject from conversational intro ("म भूमिहीन सुकुम्बासी हुँ, ...")
  const introPersonaMatch = working.match(
    /^\s*(?:म|हामी)\s+(?:एक\s+)?([^,।?!]{2,42}?)\s+(?:हुँ|हूँ|छु|हौँ|छौँ)\s*[,।?!]*\s*/iu
  );
  if (introPersonaMatch) {
    sharedSubject = introPersonaMatch[1].trim();
    working = working.slice(introPersonaMatch[0].length).trim();
  }

  // Strip polite conversational fillers
  working = working
    .replace(/(?:कृपया\s*)?(?:भनिदिनुहोस्|भन्दिनुहोस्|भनिदिनुस्|बताउनुहोस्|बताइदिनुहोस्|भन्नुहोस्\s*न|जान्नु\s*(?:थियो|छ))\s*[।?!]*/giu, ' ')
    .replace(/^\s*(?:मैले|हामीले|मेरो|हाम्रो|मलाई|हामीलाई)\s+/iu, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sharedSubject) {
    const knownSub = raw.match(KNOWN_SHARED_SUBJECT_RX);
    if (knownSub) sharedSubject = knownSub[1].trim();
  }

  // Do NOT split single-topic category questions like "मौलिक हक र कर्तव्य" or "ऐन र नियममा नागरिकता"
  const rawSplits = working
    .split(/\s*(?:[?।;]+|,|\b(?:र|अनि|तथा|साथै)\b)\s*/u)
    .map(s => s.replace(/^\s*(?:मैले|मेरो|मलाई|अनि|र|तथा|साथै)\s+/iu, '').trim())
    .filter(s => s.length >= 3);

  const validSubClauses: string[] = [];
  for (const clause of rawSplits) {
    const hasQSignal = QUESTION_SIGNAL_RX.test(clause);
    const nonStopTokens = tokenizeAndStemNepaliText(clause, { keepNumbers: false });
    if (hasQSignal && (nonStopTokens.length >= 1 || clause.split(/\s+/).length >= 2)) {
      validSubClauses.push(clause);
    } else if (validSubClauses.length > 0 && nonStopTokens.length >= 1) {
      // Append trailing short fragment to previous clause unless it clearly holds a question
      const last = validSubClauses[validSubClauses.length - 1];
      validSubClauses[validSubClauses.length - 1] = `${last} ${clause}`.trim();
    }
  }

  if (validSubClauses.length < 2) {
    const singleIntent = detectNepaliLegalIntent(working || raw).intent;
    return {
      isMultiPart: false,
      sharedSubject,
      strippedQuestion: working || raw,
      subIntents: [
        {
          subQuery: working || raw,
          focusTopic: inferSubIntentTopicLabel(working || raw, singleIntent),
          intent: singleIntent,
        },
      ],
      wantsFullDetails,
    };
  }

  const subSubjectFold = foldNepaliPhonetic(normalizeSearchText(sharedSubject));
  const subIntents: DecomposedSubIntent[] = [];
  const seenFocusKeys = new Set<string>();

  for (const clause of validSubClauses) {
    if (subIntents.length >= 3) break;
    const clauseFold = foldNepaliPhonetic(normalizeSearchText(clause));
    const hasSharedAlready =
      subSubjectFold &&
      subSubjectFold
        .split(' ')
        .filter(Boolean)
        .every(w => clauseFold.includes(w));
    const enrichedQuery =
      sharedSubject && !hasSharedAlready ? `${sharedSubject} ${clause}` : clause;
    const intentInfo = detectNepaliLegalIntent(enrichedQuery);
    const focusTopic = inferSubIntentTopicLabel(clause, intentInfo.intent);
    const focusKey = `${focusTopic}::${intentInfo.subjectPhrase}`;
    if (seenFocusKeys.has(focusKey) && subIntents.length > 0) continue;
    seenFocusKeys.add(focusKey);

    subIntents.push({
      subQuery: enrichedQuery,
      focusTopic,
      intent: intentInfo.intent,
    });
  }

  return {
    isMultiPart: subIntents.length >= 2,
    sharedSubject,
    strippedQuestion: working || raw,
    subIntents,
    wantsFullDetails,
  };
}

/**
 * Extracts only the 1–2 most relevant sentences from a legal section's summary/updafas
 * that directly answer the user's question (unless `wantsFullDetails` is true).
 */
export function extractQuestionFocusedSentences(params: {
  text: string;
  query: string;
  maxSentences?: number;
  maxChars?: number;
  wantsFullDetails?: boolean;
}): string {
  const cleanText = String(params.text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanText) return '';

  const maxSentences = params.maxSentences ?? 2;
  const maxChars = params.maxChars ?? 300;
  if (params.wantsFullDetails) {
    return cleanText;
  }

  const rawSentences = cleanText
    .split(/(?<=[।.?!])\s+|\n+/)
    .map(s => s.trim())
    .filter(s => s.length >= 8);

  if (rawSentences.length <= 1) {
    if (cleanText.length <= maxChars) return cleanText;
    const cut = cleanText.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/[,;\s।]+$/, '')}।`;
  }

  const queryStems = new Set([
    ...tokenizeAndStemNepaliText(params.query, { keepNumbers: true }),
    ...expandNepaliColloquialSynonyms(params.query),
  ]);
  const intent = detectNepaliLegalIntent(params.query);
  for (const kw of intent.intentKeywords) queryStems.add(kw);

  const scored = rawSentences.map((sent, idx) => {
    const sentTokens = tokenizeAndStemNepaliText(sent, { keepNumbers: true });
    let hits = 0;
    for (const st of sentTokens) {
      if (queryStems.has(st)) hits += 2;
    }
    if (/(?:शुल्क|दस्तुर|निःशुल्क)/.test(params.query) && /(?:शुल्क|दस्तुर|निःशुल्क|रुपैयाँ)/.test(sent)) {
      hits += 5;
    }
    if (/(?:निवेदन|आवेदन|कहाँ)/.test(params.query) && /(?:निवेदन|आवेदन|वडा|स्थानीय\s*तह|समिति|आयोग|मालपोत)/.test(sent)) {
      hits += 5;
    }
    if (/(?:कति\s*जग्गा|क्षेत्रफल|हदबन्दी|सीमा)/.test(params.query) && /(?:[०-९0-9]+|रोपनी|बिघा|कठ्ठा|वर्गमिटर|क्षेत्रफल|सीमा)/.test(sent)) {
      hits += 5;
    }
    if (intent.intent === 'definition' && /(?:भन्नाले|सम्झनु\s*पर्दछ|सम्झनुपर्छ|जनाउँछ)/.test(sent)) {
      hits += 5;
    }
    // Slight preference for earlier lead sentences on ties
    const tieBonus = idx === 0 ? 0.4 : idx === 1 ? 0.2 : 0;
    return { sent, idx, score: hits + tieBonus };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const chosen = scored
    .slice(0, maxSentences)
    .sort((a, b) => a.idx - b.idx)
    .map(item => item.sent);

  let combined = chosen.join(' ').trim();
  if (combined.length > maxChars) {
    if (chosen[0].length <= maxChars) {
      combined = chosen[0];
    } else {
      const cut = chosen[0].slice(0, maxChars);
      const lastSpace = cut.lastIndexOf(' ');
      combined = `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/[,;\s।]+$/, '')}।`;
    }
  }
  return combined;
}

