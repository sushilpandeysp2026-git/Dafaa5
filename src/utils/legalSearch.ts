import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types.js';
import {
  getDisplaySectionId,
  getDisplaySectionTitle,
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
  canonicalPdfKey,
} from './urlUtils.js';
import {
  isDirtyOrIncompleteDafaRecord,
  isDirtyOrIncompletePdfRecord,
} from './summarySanitizer.js';
import { selectPinpointUpdafasForQuestion } from './cleanSpokenNepali.js';

const DEVA_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export function toAsciiDigits(text: string): string {
  return (text || '').replace(/[०-९]/g, ch => {
    const idx = DEVA_DIGITS.indexOf(ch);
    return idx >= 0 ? String(idx) : ch;
  });
}

const NEPALI_WORD_NUMBER_MAP: Record<string, string> = {
  // Ordinals -> Digits
  पहिलो: '1',
  प्रथम: '1',
  दोस्रो: '2',
  दोश्रो: '2',
  द्वितीय: '2',
  तेस्रो: '3',
  तेश्रो: '3',
  तृतीय: '3',
  चौथो: '4',
  पाँचौ: '5',
  पाँचौँ: '5',
  पाचौँ: '5',
  छैठौ: '6',
  छैठौँ: '6',
  छैटौ: '6',
  छैटौँ: '6',

  // Cardinals 1 to 50 (+ common Nepali / Speech-to-Text spelling variants)
  एक: '1',
  दुई: '2',
  दुइ: '2',
  तीन: '3',
  तिन: '3',
  चार: '4',
  पाँच: '5',
  पाच: '5',
  पांच: '5',
  सात: '7',
  आठ: '8',
  नौ: '9',
  दस: '10',
  दश: '10',
  एघार: '11',
  बाह्र: '12',
  बार: '12',
  तेह्र: '13',
  तेर: '13',
  चौध: '14',
  पन्ध्र: '15',
  पन्द्र: '15',
  सोह्र: '16',
  सोर: '16',
  सत्र: '17',
  अठार: '18',
  उन्नाइस: '19',
  उन्नाईस: '19',
  उन्नीस: '19',
  बीस: '20',
  बिस: '20',
  एक्काइस: '21',
  एक्काईस: '21',
  एकाइस: '21',
  एकाईस: '21',
  बाइस: '22',
  बाईस: '22',
  तेइस: '23',
  तेईस: '23',
  तेहिस: '23',
  चौबिस: '24',
  चौबीस: '24',
  पच्चिस: '25',
  पच्चीस: '25',
  पचिस: '25',
  पचीस: '25',
  छब्बिस: '26',
  छब्बीस: '26',
  सत्ताइस: '27',
  सत्ताईस: '27',
  सताइस: '27',
  अठ्ठाइस: '28',
  अठ्ठाईस: '28',
  अठाइस: '28',
  अठाईस: '28',
  उनन्तिस: '29',
  उनन्तीस: '29',
  उनान्तिस: '29',
  उनान्तीस: '29',
  तीस: '30',
  तिस: '30',
  एकतीस: '31',
  एकतिस: '31',
  एक्तीस: '31',
  एक्तिस: '31',
  बत्तीस: '32',
  बत्तिस: '32',
  तेत्तीस: '33',
  तेत्तिस: '33',
  चौतीस: '34',
  चौतिस: '34',
  चौँतीस: '34',
  चौँतिस: '34',
  पैंतीस: '35',
  पैंतिस: '35',
  पैँतीस: '35',
  पैँतिस: '35',
  पैनतीस: '35',
  छत्तीस: '36',
  छत्तिस: '36',
  सैंतीस: '37',
  सैंतिस: '37',
  सैँतीस: '37',
  सैँतिस: '37',
  अठतीस: '38',
  अठतिस: '38',
  अड्तीस: '38',
  अडतीस: '38',
  उनन्चालीस: '39',
  उनन्चालिस: '39',
  उनान्चालीस: '39',
  उनान्चालिस: '39',
  चालीस: '40',
  चालिस: '40',
  एकचालीस: '41',
  एकचालिस: '41',
  एक्चालीस: '41',
  एक्चालिस: '41',
  बयालीस: '42',
  बयालिस: '42',
  त्रिचालीस: '43',
  त्रिचालिस: '43',
  त्रियालीस: '43',
  त्रियालिस: '43',
  तेतालीस: '43',
  चवालीस: '44',
  चवालिस: '44',
  चौवालीस: '44',
  चौवालिस: '44',
  पैंतालीस: '45',
  पैंतालिस: '45',
  पैँतालीस: '45',
  पैँतालिस: '45',
  छयालीस: '46',
  छयालिस: '46',
  सच्चालीस: '47',
  सच्चालिस: '47',
  सतचालीस: '47',
  सतचालिस: '47',
  अठचालीस: '48',
  अठचालिस: '48',
  अडचालीस: '48',
  अडचालिस: '48',
  उनन्चास: '49',
  उनान्चास: '49',
  पचास: '50',
};

const NEPALI_NUMBER_WORDS_PATTERN = Object.keys(NEPALI_WORD_NUMBER_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');

const NEPALI_UNIT_SIX_RE =
  /((?:अनुसूची|अनुसुची|परिच्छेद|उपदफा|उपधारा|उपनियम|दफा|धारा|नियम|निर्देशन|बुँदा|बुंदा|पृष्ठ|पेज)\s*(?:नं\.?|नम्बर|न\.?)?\s+)छ(को|का|की|मा|ले|लाई|बाट|सम्म)?(?=$|[\s।,.;:!?()[\]{}'"\-–—])/gu;

const NEPALI_WORD_NUMBER_RE = new RegExp(
  `(^|[\\s।,.;:!?()[\\]{}'"\\-–—])(${NEPALI_NUMBER_WORDS_PATTERN})(को|का|की|मा|ले|लाई|बाट|सम्म)?(?=$|[\\s।,.;:!?()[\\]{}'"\\-–—])`,
  'gu'
);

/**
 * Converts spoken Nepali number words (एक..पचास + पहिलो/दोस्रो/तेस्रो) into ASCII digits
 * while guarding "छ" so only section/unit references (e.g. "दफा छ") become "दफा 6" and verb "के छ" stays intact.
 */
export function nepaliWordsToDigits(text: string): string {
  if (!text) return '';
  let out = text.normalize('NFC');
  out = out.replace(NEPALI_UNIT_SIX_RE, (_full, prefix, suffix) => {
    return `${prefix}6${suffix ? ` ${suffix}` : ''}`;
  });
  out = out.replace(NEPALI_WORD_NUMBER_RE, (_full, lead, word, suffix) => {
    const digit = NEPALI_WORD_NUMBER_MAP[word];
    if (!digit) return _full;
    return `${lead}${digit}${suffix ? ` ${suffix}` : ''}`;
  });
  return out;
}

/**
 * Canonicalize any Romanized Nepali or English query token so that:
 * - Case differences ("Dafa", "DAFA", "dafa", "Anusuchi", "Nideshika") match identically
 * - Stretched / doubled vowels ("dafaa", "DAFAA", "daafaa", "anusuchee", "anusuchii", "dharaa") collapse
 * - Common Nepali Romanization consonant variants (ph/f, sh/s, v/w/b, kh/k, dh/d, th/t, bh/b, m/n before labials) unify
 */
const canonicalRomanCache = new Map<string, string>();

export function canonicalizeRomanToken(token: string): string {
  const raw = (token || '').toLowerCase().trim();
  if (!raw) return '';
  const cached = canonicalRomanCache.get(raw);
  if (cached !== undefined) return cached;

  let s = raw
    // Collapse stretched vowels (aa->a, ee->i, ii->i, oo->u, uu->u, e+->e, o+->o, a+->a)
    .replace(/ee+/g, 'i')
    .replace(/ii+/g, 'i')
    .replace(/oo+/g, 'u')
    .replace(/uu+/g, 'u')
    .replace(/aa+/g, 'a')
    .replace(/e+/g, 'e')
    .replace(/o+/g, 'o')
    // Normalize Nepali Roman consonant & vowel sound variants
    .replace(/ou/g, 'au')
    .replace(/x/g, 'ks')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/[vw]/g, 'b')
    .replace(/chh/g, 'ch')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/jh/g, 'j')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/m(?=[bpsfh])/g, 'n')
    .replace(/([a-z])\1+/g, '$1');

  if (canonicalRomanCache.size < 20000) {
    canonicalRomanCache.set(raw, s);
  }
  return s;
}

/**
 * Aliases keyed by canonicalized Roman form -> standardized Devanagari legal term.
 */
const CANONICAL_ROMAN_ALIASES: Record<string, string> = {
  // Record types (all 7 dataset types + stretched/case variants)
  dafa: 'दफा',
  daf: 'दफा',
  section: 'दफा',
  sec: 'दफा',
  upadafa: 'उपदफा',
  subsection: 'उपदफा',
  dara: 'धारा',
  dhara: 'धारा',
  article: 'धारा',
  art: 'धारा',
  upadara: 'उपधारा',
  niyam: 'नियम',
  niyama: 'नियम',
  niyamharu: 'नियम',
  rule: 'नियम',
  rules: 'नियम',
  anusuchi: 'अनुसूची',
  anusuchit: 'अनुसूची',
  anusuch: 'अनुसूची',
  schedule: 'अनुसूची',
  schedules: 'अनुसूची',
  nirdesan: 'निर्देशन',
  nidesan: 'निर्देशन',
  sansodan: 'संशोधन',
  sansod: 'संशोधन',
  sanosan: 'संशोधन',
  samsodan: 'संशोधन',
  amendment: 'संशोधन',
  sambandi: 'सम्बन्धी',
  samandi: 'सम्बन्धी',
  ekaisau: 'एक्काइसौ',
  ekais: 'एक्काइसौ',
  dsndidan: 'संशोधन',
  dsndhidan: 'संशोधन',
  bunda: 'बुँदा',
  buda: 'बुँदा',
  point: 'बुँदा',

  // Document genres / folder / PDF names (including common typos like "nideshika" without 'r')
  nirdesika: 'निर्देशिका',
  nidesika: 'निर्देशिका',
  nirdesik: 'निर्देशिका',
  nidesik: 'निर्देशिका',
  guideline: 'निर्देशिका',
  guidelines: 'निर्देशिका',
  directive: 'निर्देशिका',
  directives: 'निर्देशिका',
  karyabidi: 'कार्यविधि',
  procedure: 'कार्यविधि',
  niyamabali: 'नियमावली',
  niyamoli: 'नियमावली',
  regulation: 'नियमावली',
  regulations: 'नियमावली',
  ain: 'ऐन',
  aen: 'ऐन',
  act: 'ऐन',
  sanbidan: 'संबिधान',
  sabidan: 'संबिधान',
  constitution: 'संबिधान',
  sanhita: 'संहिता',
  samhita: 'संहिता',
  code: 'संहिता',
  adyades: 'अध्यादेश',
  ordinance: 'अध्यादेश',
  ades: 'आदेश',
  karyades: 'कार्यादेश',
  mapdanda: 'मापदण्ड',
  mapdand: 'मापदण्ड',

  // Specific Acts / Domains in the portal
  muluki: 'मुलुकी',
  aparad: 'अपराध',
  aprad: 'अपराध',
  debani: 'देवानी',
  diwani: 'देवानी',
  faujdari: 'फौजदारी',
  malpot: 'मालपोत',
  napi: 'नापी',
  napjanch: 'नापजाँच',
  napjach: 'नापजाँच',
  bumi: 'भूमि',
  bume: 'भूमि',
  land: 'भूमि',
  bupayog: 'भूउपयोग',
  upayog: 'उपयोग',
  jaga: 'जग्गा',
  prasasan: 'प्रशासन',
  guti: 'गुठी',
  ban: 'वन',
  forest: 'वन',
  aktiyar: 'अख्तियार',
  durupayog: 'दुरुपयोग',
  anusandan: 'अनुसन्धान',
  brastachar: 'भ्रष्टाचार',
  nibaran: 'निवारण',
  sukumbasi: 'सुकुम्बासी',
  bumihin: 'भूमिहीन',
  abyabasthit: 'अव्यवस्थित',
  abyabastit: 'अव्यवस्थित',
  abaybasthit: 'अव्यवस्थित',
  abaybastit: 'अव्यवस्थित',
  abebasthit: 'अव्यवस्थित',
  abebastit: 'अव्यवस्थित',
  abyabasit: 'अव्यवस्थित',
  abaybasit: 'अव्यवस्थित',
  abayasthit: 'अव्यवस्थित',
  abayastit: 'अव्यवस्थित',
  abayabastit: 'अव्यवस्थित',
  bebasta: 'व्यवस्था',
  babasta: 'व्यवस्था',
  baybasta: 'व्यवस्था',
  byabasta: 'व्यवस्था',
  basobasi: 'बसोबासी',
  basobas: 'बसोबासी',
  basubasi: 'बसोबासी',
  dalit: 'दलित',
  ayog: 'आयोग',
  samasya: 'समस्या',
  samadan: 'समाधान',
  samiti: 'समिति',
  gatan: 'गठन',
  ukada: 'उखडा',
  sresta: 'स्रेस्ता',
  naksa: 'नक्सा',
  adyabadik: 'अद्यावधिक',
  pahichan: 'पहिचान',
  pramanikaran: 'प्रमाणीकरण',
  lagat: 'लगत',
  sangalo: 'संगालो',
  pariched: 'परिच्छेद',
  chapter: 'परिच्छेद',
  bag: 'भाग',
  part: 'भाग',
  rastriya: 'राष्ट्रिय',
  hit: 'हित',
  maulik: 'मौलिक',
  hak: 'हक',
  haq: 'हक',
  sanpati: 'सम्पत्ति',
  nagarik: 'नागरिक',
  nagrik: 'नागरिक',
  nagarikta: 'नागरिकता',
  nagrikta: 'नागरिकता',
  nagarikata: 'नागरिकता',
  nagrikata: 'नागरिकता',
  nagrkta: 'नागरिकता',
  citizen: 'नागरिक',
  citizenship: 'नागरिकता',
  purja: 'पुर्जा',
  lalpurja: 'लालपुर्जा',
  hadbandi: 'हदबन्दी',
  roka: 'रोक्का',
  darta: 'दर्ता',
  namjari: 'नामसारी',
  namsari: 'नामसारी',
  kitakat: 'कित्ताकाट',
  badar: 'बदर',
  jaribana: 'जरिवाना',
  jarimana: 'जरिवाना',
  sajaya: 'सजाय',
  myad: 'म्याद',
  punarabelokan: 'पुनरावलोकन',
  punarabalokan: 'पुनरावलोकन',
  punarbalokan: 'पुनरावलोकन',
  punarabedan: 'पुनरावेदन',
  sifaris: 'सिफारिस',
  karbahi: 'कारबाही',
  muabja: 'मुआब्जा',
  ksatipurti: 'क्षतिपूर्ति',
  chatipurti: 'क्षतिपूर्ति',
  bigyapan: 'विज्ञापन',
  bugtan: 'भुक्तान',
  adhikar: 'अधिकार',
  kartabya: 'कर्तव्य',
  sarbocha: 'सर्वोच्च',
  ucha: 'उच्च',
  jila: 'जिल्ला',
  staniya: 'स्थानीय',
  nagarpalika: 'नगरपालिका',
  gaupalika: 'गाउँपालिका',
  bada: 'वडा',
  prades: 'प्रदेश',
  sanga: 'संघ',
  sarkar: 'सरकार',
  kitta: 'कित्ता',
  mohi: 'मोही',
  talsing: 'तल्सिङ',
  ansa: 'अंश',
  bibaha: 'विवाह',
  bikri: 'बिक्री',
  karej: 'खारेज',
  ujuri: 'उजुरी',
  muda: 'मुद्दा',
  faisala: 'फैसला',
  bida: 'बिदा',
  talab: 'तलब',
  subida: 'सुविधा',
  niyukti: 'नियुक्ति',
  baduwa: 'बढुवा',
  saruwa: 'सरुवा',
  kaid: 'कैद',
  tayal: 'टायल',
  tayl: 'टायल',
  tael: 'टायल',
  tail: 'टायल',
  tayalchek: 'टायलचेक',
  tayalcheck: 'टायलचेक',
  tailchek: 'टायलचेक',
  tailcheck: 'टायलचेक',
  tile: 'टायल',
  tilechek: 'टायलचेक',
  tilecheck: 'टायलचेक',
  chek: 'चेक',
  check: 'चेक',
  cheque: 'चेक',
  nirdeshika: 'निर्देशिका',
  nideshika: 'निर्देशिका',
  prashasan: 'प्रशासन',
  tayar: 'तयार',
  tayer: 'टायर',
  tyre: 'टायर',
  arta: 'अर्थ',
  paribasa: 'परिभाषा',
  banale: 'भन्नाले',
  spastikaran: 'स्पष्टीकरण',
  bitaran: 'वितरण',
  badne: 'बाँड्ने',
  prakriya: 'प्रक्रिया',
  upalabda: 'उपलब्ध',
  meaning: 'परिभाषा',
  definition: 'परिभाषा',
  process: 'प्रक्रिया',
  punishment: 'सजाय',
};

function lookupRomanAlias(rawToken: string): string | undefined {
  const canon = canonicalizeRomanToken(rawToken);
  return CANONICAL_ROMAN_ALIASES[canon];
}

// Conversational / question stopwords in Nepali Unicode & Romanized Nepali / English
const QUERY_STOPWORDS = new Set([
  'मा',
  'के',
  'छ',
  'छन्',
  'छन',
  'हो',
  'हुन्',
  'हन',
  'को',
  'का',
  'की',
  'लाई',
  'लागि',
  'बाट',
  'ले',
  'र',
  'तथा',
  'वा',
  'वाट',
  'भित्र',
  'माथि',
  'बारे',
  'बारेमा',
  'लेखिएको',
  'लेखिएकोछ',
  'भनिएको',
  'उल्लेख',
  'गरिएको',
  'खोज्नुहोस्',
  'खोज',
  'दिनुहोस्',
  'बताउनुहोस्',
  'देखाउनुहोस्',
  'भन्नुहोस्',
  'पढ्नुहोस्',
  'कुन',
  'कहाँ',
  'कति',
  'कस्तो',
  'कसरी',
  'ma',
  'ke',
  'k',
  'x',
  'xa',
  'xan',
  'xu',
  'cha',
  'chha',
  'chhan',
  'ho',
  'hun',
  'hunxa',
  'huncha',
  'vanda',
  'ko',
  'ka',
  'ki',
  'lai',
  'laagi',
  'bata',
  'le',
  'ra',
  'wa',
  'waa',
  'vitra',
  'bhitra',
  'bare',
  'barema',
  'lekhiyeko',
  'lekheko',
  'lekhiyako',
  'bhaneko',
  'bhanne',
  'bhanidinu',
  'bataidinus',
  'kaha',
  'kun',
  'kasto',
  'bibaran',
  'bibarn',
  'bibarana',
  'pdf',
  'what',
  'is',
  'are',
  'written',
  'says',
  'say',
  'in',
  'on',
  'of',
  'the',
  'a',
  'an',
  'about',
  'tell',
  'me',
  'show',
  'find',
  'search',
  'details',
  'and',
  'or',
]);

// Words stripped only when the user writes a conversational question
const QUESTION_CONTEXT_STOPWORDS = new Set([
  'व्यवस्था',
  'विवरण',
  'जानकारी',
  'सारांश',
]);

// Known document-level keywords that identify specific Acts / Rules / Directives / Constitution
const DOC_HINT_KEYWORDS = new Set([
  'संबिधान',
  'संविधान',
  'मुलुकी',
  'अपराध',
  'देवानी',
  'फौजदारी',
  'कार्यविधि',
  'संहिता',
  'जग्गा',
  'नापजाँच',
  'नापी',
  'मालपोत',
  'भूउपयोग',
  'भूमि',
  'भुमि',
  'प्रशासन',
  'निर्देशिका',
  'नियमावली',
  'अध्यादेश',
  'अख्तियार',
  'भ्रष्टाचार',
  'सुकुम्बासी',
  'आयोग',
  'गुठी',
  'वन',
  'उखडा',
  'मापदण्ड',
  'कार्यादेश',
  'संगालो',
]);

const RECORD_KIND_WORDS = new Set([
  'दफा',
  'धारा',
  'नियम',
  'अनुसूची',
  'निर्देशन',
  'बुँदा',
  'संशोधन',
]);

const NORM_SPELL_MAP: Record<string, string> = {
  संविधान: 'संबिधान',
  भुमि: 'भूमि',
  संसोधन: 'संशोधन',
  नागरीक: 'नागरिक',
  सम्बन्धि: 'सम्बन्धी',
  संबन्धि: 'सम्बन्धी',
  संबन्धी: 'सम्बन्धी',
  सम्वन्धी: 'सम्बन्धी',
  सम्वन्धि: 'सम्बन्धी',
  अध्यावधिक: 'अद्यावधिक',
  ब्यवस्था: 'व्यवस्था',
  ब्यबस्था: 'व्यवस्था',
  व्यबस्था: 'व्यवस्था',
  कार्याबिधि: 'कार्यविधि',
  कार्यबिधि: 'कार्यविधि',
  प्रकृया: 'प्रक्रिया',
  बिभाग: 'विभाग',
  बिबरण: 'विवरण',
  अनसुूची: 'अनुसूची',
  दुरूपयोग: 'दुरुपयोग',
  मुआवजा: 'मुआब्जा',
  क्षतिपुर्ति: 'क्षतिपूर्ति',
  पुनरवलोकन: 'पुनरावलोकन',
  बसोबासी: 'बसोबासी',
  बसोबास: 'बसोबासी',
};
const NORM_SPELL_RE =
  /संविधान|भुमि|संसोधन|नागरीक|सम्बन्धि|संबन्धि|संबन्धी|सम्वन्धी|सम्वन्धि|अध्यावधिक|ब्यवस्था|ब्यबस्था|व्यबस्था|कार्याबिधि|कार्यबिधि|प्रकृया|बिभाग|बिबरण|नाप\s+जाँच|कित्ता\s+काट|अंश\s+बण्डा|अनसुूची|दुरूपयोग|मुआवजा|क्षतिपुर्ति|पुनरवलोकन|बसोबासी|बसोबास/g;
const NORM_PUNCT_RE = /[()[\]{}.,।:;ः'"`\-–—/?!|]+/g;

export function normalizeSearchText(text: string): string {
  if (!text) return '';
  let s = toAsciiDigits(text.normalize('NFC'));
  s = s.replace(NORM_SPELL_RE, m => {
    if (m in NORM_SPELL_MAP) return NORM_SPELL_MAP[m];
    if (m.startsWith('नाप')) return 'नापजाँच';
    if (m.startsWith('कित्ता')) return 'कित्ताकाट';
    if (m.startsWith('अंश')) return 'अंशबण्डा';
    return m;
  });
  return s
    .replace(/ौं(?=\s|$)/g, 'ौ')
    .toLowerCase()
    .replace(NORM_PUNCT_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Light Devanagari phonetic folding for spelling-insensitive summary & title matching:
 * handles ब/व, श/ष/स, long/short vowels (ी/ि, ू/ु), ण/न, ँ/ं.
 */
export function foldNepaliPhoneticDeva(normalizedText: string): string {
  return (normalizedText || '')
    .replace(/ी/g, 'ि')
    .replace(/ई/g, 'इ')
    .replace(/ू/g, 'ु')
    .replace(/ऊ/g, 'उ')
    .replace(/[शष]/g, 'स')
    .replace(/व/g, 'ब')
    .replace(/ण/g, 'न')
    .replace(/ँ/g, 'ं');
}

export const foldNepaliPhonetic = foldNepaliPhoneticDeva;

// ============================================================================
// Universal Devanagari -> Canonical Phonetic Roman Transliteration Engine
// Allows ANY Romanized Nepali word (e.g. "nagarikta", "darta", "chori", "namjari")
// to match its Devanagari counterpart in any row or सारांश even if not in the alias map.
// ============================================================================
const DEVA_VOWELS: Record<string, string> = {
  अ: 'a',
  आ: 'a',
  इ: 'i',
  ई: 'i',
  उ: 'u',
  ऊ: 'u',
  ऋ: 'ri',
  ए: 'e',
  ऐ: 'ai',
  ओ: 'o',
  औ: 'au',
};

const DEVA_MATRAS: Record<string, string> = {
  'ा': 'a',
  'ि': 'i',
  'ी': 'i',
  'ु': 'u',
  'ू': 'u',
  'ृ': 'ri',
  'े': 'e',
  'ै': 'ai',
  'ो': 'o',
  'ौ': 'au',
};

const DEVA_CONSONANTS: Record<string, string> = {
  क: 'k',
  ख: 'k',
  ग: 'g',
  घ: 'g',
  ङ: 'n',
  च: 'ch',
  छ: 'ch',
  ज: 'j',
  झ: 'j',
  ञ: 'n',
  ट: 't',
  ठ: 't',
  ड: 'd',
  ढ: 'd',
  ण: 'n',
  त: 't',
  थ: 't',
  द: 'd',
  ध: 'd',
  न: 'n',
  प: 'p',
  फ: 'f',
  ब: 'b',
  भ: 'b',
  म: 'm',
  य: 'y',
  र: 'r',
  ल: 'l',
  व: 'b',
  श: 's',
  ष: 's',
  स: 's',
  ह: 'h',
  ड़: 'd',
  ढ़: 'd',
};

const VIRAMA = '्';

const devaTranslitCache = new Map<string, [string, string]>();

export function transliterateDevaWordPair(word: string): [string, string] {
  const cached = devaTranslitCache.get(word);
  if (cached) return cached;

  const compute = (dropMedialSchwa: boolean): string => {
    let out = '';
    const chars = Array.from(word);
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (DEVA_VOWELS[ch]) {
        out += DEVA_VOWELS[ch];
        continue;
      }
      if (ch === 'ं' || ch === 'ँ') {
        out += 'n';
        continue;
      }
      if (DEVA_MATRAS[ch] || ch === VIRAMA) {
        continue;
      }
      // Conjunct ज्ञ (ज + ् + ञ) is pronounced "gy" in Nepali (e.g. विज्ञापन -> bigyapan)
      if (ch === 'ज' && chars[i + 1] === VIRAMA && chars[i + 2] === 'ञ') {
        out += 'gy';
        i += 2;
        const next = chars[i + 1];
        if (next && DEVA_MATRAS[next]) {
          out += DEVA_MATRAS[next];
          i++;
        } else {
          const isLast = i === chars.length - 1;
          if (!isLast && !dropMedialSchwa) {
            out += 'a';
          }
        }
        continue;
      }
      const cons = DEVA_CONSONANTS[ch];
      if (cons) {
        out += cons;
        const next = chars[i + 1];
        if (next && DEVA_MATRAS[next]) {
          out += DEVA_MATRAS[next];
          i++;
        } else if (next === VIRAMA) {
          i++;
        } else {
          const isLast = i === chars.length - 1;
          if (!isLast && !dropMedialSchwa) {
            out += 'a';
          }
        }
        continue;
      }
      if (/[a-z0-9]/.test(ch)) {
        out += ch;
      }
    }
    return canonicalizeRomanToken(out);
  };

  const pair: [string, string] = [compute(false), compute(true)];
  if (devaTranslitCache.size < 30000) {
    devaTranslitCache.set(word, pair);
  }
  return pair;
}

function transliterateDevaWord(word: string, dropMedialSchwa: boolean): string {
  const pair = transliterateDevaWordPair(word);
  return dropMedialSchwa ? pair[1] : pair[0];
}

function asciiBitmask(s: string): number {
  let mask = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i) - 97;
    if (code >= 0 && code < 26) {
      mask |= 1 << code;
    }
  }
  return mask;
}

function popcount32(x: number): number {
  let v = x >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

interface PhoneticBucket {
  list: string[];
  set: Set<string>;
  masks: Uint32Array;
}

function createPhoneticBucket(tokens: Iterable<string>): PhoneticBucket {
  const set = new Set<string>();
  for (const t of tokens) {
    if (t) set.add(t);
  }
  const list = Array.from(set);
  const masks = new Uint32Array(list.length);
  for (let i = 0; i < list.length; i++) {
    masks[i] = asciiBitmask(list[i]);
  }
  return { list, set, masks };
}

function buildPhoneticBucketForText(normalizedText: string): PhoneticBucket {
  const words = normalizedText.split(' ');
  const set = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w) continue;
    if (/[\u0900-\u097f]/.test(w)) {
      const [full, schwa] = transliterateDevaWordPair(w);
      if (full) set.add(full);
      if (schwa && schwa !== full) set.add(schwa);
    } else {
      const canon = canonicalizeRomanToken(w);
      if (canon) set.add(canon);
    }
  }
  const list = Array.from(set);
  const masks = new Uint32Array(list.length);
  for (let i = 0; i < list.length; i++) {
    masks[i] = asciiBitmask(list[i]);
  }
  return { list, set, masks };
}

const rowPhoneticCache = new WeakMap<
  LegalRow,
  { docBucket: PhoneticBucket; titleBucket: PhoneticBucket; allBucket: PhoneticBucket }
>();

function getRowPhoneticBuckets(row: LegalRow): {
  docBucket: PhoneticBucket;
  titleBucket: PhoneticBucket;
  allBucket: PhoneticBucket;
} {
  const cached = rowPhoneticCache.get(row);
  if (cached) return cached;

  const rIdx = getRowIndex(row);
  const docBucket = buildPhoneticBucketForText(rIdx.docNorm);
  const titleBucket = buildPhoneticBucketForText(rIdx.titleCombined);
  const combinedSet = new Set<string>(docBucket.list);
  for (const t of titleBucket.list) combinedSet.add(t);
  const extraNorm = `${rIdx.secIdNorm} ${rIdx.anuIdNorm} ${rIdx.typeNorm}`.trim();
  if (extraNorm) {
    const extraBucket = buildPhoneticBucketForText(extraNorm);
    for (const t of extraBucket.list) combinedSet.add(t);
  }
  const allBucket = createPhoneticBucket(combinedSet);

  const built = { docBucket, titleBucket, allBucket };
  rowPhoneticCache.set(row, built);
  return built;
}

export function consonantSkeleton(canon: string): string {
  if (!canon) return '';
  return canon[0] + canon.slice(1).replace(/[aeiou]/g, '');
}

// Reusable flat DP buffer to eliminate millions of per-word 2D array allocations
let sharedDpBuf = new Int32Array(256);

function ensureDpBuf(needed: number): Int32Array {
  if (sharedDpBuf.length < needed) {
    sharedDpBuf = new Int32Array(Math.max(needed, sharedDpBuf.length * 2));
  }
  return sharedDpBuf;
}

export function damerauDistanceBounded(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const stride = lb + 1;
  const dp = ensureDpBuf((la + 1) * stride);
  for (let i = 0; i <= la; i++) dp[i * stride] = i;
  for (let j = 0; j <= lb; j++) dp[j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    const rowOff = i * stride;
    const prevOff = (i - 1) * stride;
    const prev2Off = (i - 2) * stride;
    const ai1 = a.charCodeAt(i - 1);
    const ai2 = i > 1 ? a.charCodeAt(i - 2) : 0;

    for (let j = 1; j <= lb; j++) {
      const bj1 = b.charCodeAt(j - 1);
      const cost = ai1 === bj1 ? 0 : 1;
      let val = dp[prevOff + j] + 1;
      const ins = dp[rowOff + j - 1] + 1;
      if (ins < val) val = ins;
      const sub = dp[prevOff + j - 1] + cost;
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && ai1 === b.charCodeAt(j - 2) && ai2 === bj1) {
        const trans = dp[prev2Off + j - 2] + cost;
        if (trans < val) val = trans;
      }
      dp[rowOff + j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[la * stride + lb];
}

function consIndelTransDistance(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const stride = lb + 1;
  const dp = ensureDpBuf((la + 1) * stride);
  for (let i = 0; i <= la; i++) dp[i * stride] = i;
  for (let j = 0; j <= lb; j++) dp[j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    const rowOff = i * stride;
    const prevOff = (i - 1) * stride;
    const prev2Off = (i - 2) * stride;
    const ai1 = a.charCodeAt(i - 1);
    const ai2 = i > 1 ? a.charCodeAt(i - 2) : 0;

    for (let j = 1; j <= lb; j++) {
      const bj1 = b.charCodeAt(j - 1);
      const same = ai1 === bj1;
      let val = dp[prevOff + j] + 1;
      const ins = dp[rowOff + j - 1] + 1;
      if (ins < val) val = ins;
      const sub = dp[prevOff + j - 1] + (same ? 0 : 99);
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && ai1 === b.charCodeAt(j - 2) && ai2 === bj1) {
        const trans = dp[prev2Off + j - 2] + (same ? 0 : 1);
        if (trans < val) val = trans;
      }
      dp[rowOff + j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[la * stride + lb];
}

function isFuzzySoundTokenMatchFast(
  rt: string,
  rtMask: number,
  canon: string,
  canonSkel: string,
  canonMask: number
): boolean {
  if (canon.length < 5 || rt.length < 5) return false;
  if (canon.charCodeAt(0) !== rt.charCodeAt(0)) return false;
  const maxD = canon.length >= 7 ? 2 : 1;
  if (Math.abs(canon.length - rt.length) > maxD) return false;
  if (popcount32(rtMask ^ canonMask) > maxD * 2) return false;

  const d = damerauDistanceBounded(canon, rt, maxD);
  if (d > maxD) return false;
  const c2 = consonantSkeleton(rt);
  return consIndelTransDistance(canonSkel, c2, 1) <= 1;
}

function isDevaWordSoundMatch(devaWord: string, rawAsciiToken: string): boolean {
  const canon = canonicalizeRomanToken(rawAsciiToken);
  if (!canon || canon.length < 4) return false;
  const norm = normalizeSearchText(devaWord);
  if (!norm || !/[\u0900-\u097f]/.test(norm)) return false;
  const [full, schwa] = transliterateDevaWordPair(norm);
  const canonSkel = consonantSkeleton(canon);
  const canonMask = asciiBitmask(canon);
  for (const rt of [full, schwa]) {
    if (!rt) continue;
    if (rt === canon) return true;
    if (canon.length >= 4 && rt.startsWith(canon)) return true;
    if (canon.length >= 5 && rt.includes(canon)) return true;
    if (isFuzzySoundTokenMatchFast(rt, asciiBitmask(rt), canon, canonSkel, canonMask)) return true;
  }
  return false;
}

type PhoneticMatchTier = 'exact' | 'prefix' | 'fuzzy' | null;

function getPhoneticMatchTier(
  bucket: PhoneticBucket,
  canon: string,
  canonSkel: string,
  canonMask: number
): PhoneticMatchTier {
  if (!canon || bucket.list.length === 0) return null;
  if (bucket.set.has(canon)) return 'exact';

  const len = canon.length;
  const list = bucket.list;
  if (len >= 4) {
    for (let i = 0; i < list.length; i++) {
      const rt = list[i];
      if (rt.startsWith(canon)) return 'prefix';
      if (len >= 5 && rt.includes(canon)) return 'prefix';
    }
  }
  if (len >= 5) {
    const masks = bucket.masks;
    for (let i = 0; i < list.length; i++) {
      if (isFuzzySoundTokenMatchFast(list[i], masks[i], canon, canonSkel, canonMask)) {
        return 'fuzzy';
      }
    }
  }
  return null;
}

function matchesPhoneticBucket(
  bucket: PhoneticBucket,
  canon: string,
  canonSkel: string,
  canonMask: number
): boolean {
  return getPhoneticMatchTier(bucket, canon, canonSkel, canonMask) !== null;
}

function splitAttachedSuffixes(token: string): string[] {
  if (QUERY_STOPWORDS.has(token)) return [token];

  // Handle attached Nepali/Romanized case suffixes like "संविधानको" or "sambidhanko" or "dharaa5" or "5ma"/"५मा"
  const splitNum = token
    .replace(/([a-z\u0900-\u097f]+)(\d+[a-z\u0900-\u097f]*)/gi, '$1 $2')
    .replace(/^(\d+[क-हa-z]?)(ko|ka|ki|ma|le|lai|bata|को|का|की|मा|ले|लाई|बाट)$/iu, '$1');
  const pieces = splitNum.split(' ').filter(Boolean);
  const out: string[] = [];

  for (const p of pieces) {
    if (QUERY_STOPWORDS.has(p)) {
      out.push(p);
      continue;
    }
    // Strip attached Devanagari postpositions ("संविधानको" -> "संविधान", "जग्गामा" -> "जग्गा")
    const devaStripped = p.replace(/^(.{3,}?)(को|का|की|मा|ले|लाई|बाट|सँग|सित|हरू|हरु)$/u, '$1');
    if (devaStripped !== p) {
      out.push(devaStripped);
      continue;
    }
    // Strip attached Romanized postpositions ("sambidhanko" -> "sambidhan", "nideshikama" -> "nideshika")
    const romanBase = p.replace(/^([a-z]{4,}?)(ko|ka|ki|ma|lai|bata)$/i, '$1');
    if (romanBase !== p && lookupRomanAlias(romanBase)) {
      out.push(romanBase);
      continue;
    }
    out.push(p);
  }
  return out;
}

export interface ParsedLegalQuery {
  raw: string;
  meaningfulTokens: string[];
  numberTokens: string[];
  docHintTokens: string[];
  topicTokens: string[];
  kindHint: 'धारा' | 'दफा' | 'नियम' | 'अनुसूची' | 'निर्देशन' | 'संशोधन' | 'बुँदा' | null;
  hasDottedSectionSyntax: boolean;
}

export function parseNaturalLegalQuery(rawQuery: string): ParsedLegalQuery {
  const withDigits = nepaliWordsToDigits((rawQuery || '').normalize('NFC'));
  const asciiRaw = toAsciiDigits(withDigits).trim();
  const norm = normalizeSearchText(withDigits);
  if (!norm) {
    return {
      raw: rawQuery,
      meaningfulTokens: [],
      numberTokens: [],
      docHintTokens: [],
      topicTokens: [],
      kindHint: null,
      hasDottedSectionSyntax: false,
    };
  }

  const rawPieces = norm.split(' ').flatMap(splitAttachedSuffixes).filter(Boolean);
  const isQuestionQuery =
    /[?？]/.test(rawQuery) ||
    rawPieces.some(t =>
      ['के', 'कुन', 'कहाँ', 'कति', 'कस्तो', 'कसरी', 'छ', 'छन्', 'छन', 'हो', 'हुन्', 'ke', 'k', 'x', 'xa', 'xan', 'kaha', 'kun', 'cha', 'chha', 'what', 'which', 'how'].includes(t)
    );

  const meaningfulTokens: string[] = [];
  const numberTokens: string[] = [];
  const docHintTokens: string[] = [];
  const topicTokens: string[] = [];
  let kindHint: ParsedLegalQuery['kindHint'] = null;

  for (const rawTok of rawPieces) {
    if (QUERY_STOPWORDS.has(rawTok)) continue;
    if (isQuestionQuery && QUESTION_CONTEXT_STOPWORDS.has(rawTok)) continue;
    const mapped = lookupRomanAlias(rawTok) || rawTok;
    if (QUERY_STOPWORDS.has(mapped)) continue;
    if (isQuestionQuery && QUESTION_CONTEXT_STOPWORDS.has(mapped)) continue;

    // Compound "तायलचेक" / "टायलचेक" matches both joined ("टायलचेक") and spaced ("टायल चेक") documents
    if (mapped === 'टायलचेक' || mapped === 'तायलचेक') {
      for (const part of ['टायल', 'चेक']) {
        if (!topicTokens.includes(part)) topicTokens.push(part);
        if (!meaningfulTokens.includes(part)) meaningfulTokens.push(part);
      }
      continue;
    }

    if (
      mapped === 'धारा' ||
      mapped === 'दफा' ||
      mapped === 'नियम' ||
      mapped === 'अनुसूची' ||
      mapped === 'निर्देशन' ||
      mapped === 'संशोधन' ||
      mapped === 'बुँदा'
    ) {
      if (!kindHint) kindHint = mapped;
    }

    if (/^\d+[a-z\u0900-\u097f]?$/i.test(mapped) && mapped.length <= 4) {
      if (!numberTokens.includes(mapped)) numberTokens.push(mapped);
    } else if (DOC_HINT_KEYWORDS.has(mapped)) {
      if (!docHintTokens.includes(mapped)) docHintTokens.push(mapped);
    } else if (!RECORD_KIND_WORDS.has(mapped)) {
      if (!topicTokens.includes(mapped)) topicTokens.push(mapped);
    }

    if (!meaningfulTokens.includes(mapped)) {
      meaningfulTokens.push(mapped);
    }
  }

  // Never collapse a non-empty user query down to 0 tokens (e.g. if user typed only a stopword)
  if (meaningfulTokens.length === 0 && rawPieces.length > 0) {
    for (const p of rawPieces) {
      if (!meaningfulTokens.includes(p)) meaningfulTokens.push(p);
      if (!topicTokens.includes(p)) topicTokens.push(p);
    }
  }

  // Detect explicit dotted section syntax like "5.", "५.", "12क.", "dafa 5." -> section/dafa/dhara/niyam ID match
  const hasDottedSectionSyntax =
    numberTokens.length > 0 &&
    kindHint !== 'अनुसूची' &&
    /(?:^|\s)\d{1,3}[क-हa-z]?\.(?=\s|$)/iu.test(asciiRaw);

  return {
    raw: rawQuery,
    meaningfulTokens,
    numberTokens,
    docHintTokens,
    topicTokens,
    kindHint,
    hasDottedSectionSyntax,
  };
}

export function tokenizeLegalQuery(rawQuery: string): string[] {
  return parseNaturalLegalQuery(rawQuery).meaningfulTokens;
}

function extractNumericTokenFromId(idStr: string): string {
  const ascii = toAsciiDigits((idStr || '').trim());
  const match = ascii.match(/\d+[a-z\u0900-\u097f]?/i);
  return match ? match[0].toLowerCase() : '';
}

interface PreparedSummaryIndex {
  rawText: string;
  summaryNorm: string;
  foldedSummary: string;
  dafaOnlyNorm: string;
  foldedDafaOnly: string;
  obligationsNorm: string;
  updafaNorm: string;
  foldedUpdafa: string;
  phoneticBucket: PhoneticBucket | null;
}

const summaryIndexCache = new WeakMap<StoredDafaSummaryRecord, PreparedSummaryIndex>();

function getSummaryIndex(dafaRec?: StoredDafaSummaryRecord | null): PreparedSummaryIndex | null {
  if (!dafaRec) return null;
  const cached = summaryIndexCache.get(dafaRec);
  if (cached) return cached;

  if (isDirtyOrIncompleteDafaRecord(dafaRec)) {
    const empty: PreparedSummaryIndex = {
      rawText: '',
      summaryNorm: '',
      foldedSummary: '',
      dafaOnlyNorm: '',
      foldedDafaOnly: '',
      obligationsNorm: '',
      updafaNorm: '',
      foldedUpdafa: '',
      phoneticBucket: createPhoneticBucket([]),
    };
    summaryIndexCache.set(dafaRec, empty);
    return empty;
  }

  const s = (dafaRec.summaryNepali || '').trim();
  const obl = Array.isArray(dafaRec.keyObligations) ? dafaRec.keyObligations.join(' ').trim() : '';
  const updafaSum = (dafaRec.updafaSummary || '').trim();
  const updafaItemsText = Array.isArray(dafaRec.updafaItems)
    ? dafaRec.updafaItems
        .map(item =>
          [
            item.label || '',
            item.title || '',
            item.summaryNepali || '',
            ...(Array.isArray(item.obligations) ? item.obligations : []),
          ]
            .filter(Boolean)
            .join(' ')
        )
        .filter(Boolean)
        .join(' ')
    : '';
  const rawText = [s, obl, updafaSum, updafaItemsText].filter(Boolean).join(' ').trim();
  const dafaNorm = normalizeSearchText(s);
  const obligationsNorm = obl ? normalizeSearchText(obl) : '';
  const dafaOnlyNorm = [dafaNorm, obligationsNorm].filter(Boolean).join(' ').trim();
  const extraUpdafaNorm = [updafaSum, updafaItemsText].filter(Boolean).join(' ').trim();
  const updafaNorm = extraUpdafaNorm ? normalizeSearchText(extraUpdafaNorm) : '';
  const combinedNorm = [dafaOnlyNorm, updafaNorm].filter(Boolean).join(' ').trim();

  const built: PreparedSummaryIndex = {
    rawText,
    summaryNorm: combinedNorm,
    foldedSummary: foldNepaliPhoneticDeva(combinedNorm),
    dafaOnlyNorm,
    foldedDafaOnly: foldNepaliPhoneticDeva(dafaOnlyNorm),
    obligationsNorm,
    updafaNorm,
    foldedUpdafa: foldNepaliPhoneticDeva(updafaNorm),
    phoneticBucket: null,
  };
  summaryIndexCache.set(dafaRec, built);
  return built;
}

/**
 * Builds the complete searchable सारांश text for a LegalRow from its cached DafaSummaryRecord
 * (including summaryNepali + keyObligations + updafaSummary + updafaItems). Returns '' if missing or dirty/incomplete.
 */
export function buildRowSummarySearchText(dafaRec?: StoredDafaSummaryRecord | null): string {
  return getSummaryIndex(dafaRec)?.rawText || '';
}

interface PreparedPdfSummaryIndex {
  rawText: string;
  summaryNorm: string;
  foldedSummary: string;
  titleNorm: string;
  foldedTitle: string;
  phoneticBucket: PhoneticBucket | null;
}

const pdfSummaryIndexCache = new WeakMap<StoredPdfSummaryRecord, PreparedPdfSummaryIndex>();

function getPdfSummaryIndex(
  pdfRec?: StoredPdfSummaryRecord | null
): PreparedPdfSummaryIndex | null {
  if (!pdfRec) return null;
  const cached = pdfSummaryIndexCache.get(pdfRec);
  if (cached) return cached;

  if (isDirtyOrIncompletePdfRecord(pdfRec)) {
    const empty: PreparedPdfSummaryIndex = {
      rawText: '',
      summaryNorm: '',
      foldedSummary: '',
      titleNorm: '',
      foldedTitle: '',
      phoneticBucket: createPhoneticBucket([]),
    };
    pdfSummaryIndexCache.set(pdfRec, empty);
    return empty;
  }

  const ov = (pdfRec.overview || '').trim();
  const dt = (pdfRec.documentTitle || '').trim();
  const kp = Array.isArray(pdfRec.keyPoints) ? pdfRec.keyPoints.join(' · ').trim() : '';
  const imp = Array.isArray(pdfRec.importantSections)
    ? pdfRec.importantSections
        .map(s => [s.reference, s.title, s.summary].filter(Boolean).join(' '))
        .filter(Boolean)
        .join(' · ')
        .trim()
    : '';
  const comp = Array.isArray(pdfRec.complianceAndDeadlines)
    ? pdfRec.complianceAndDeadlines.join(' · ').trim()
    : '';
  const sched = Array.isArray(pdfRec.schedulesOverview)
    ? pdfRec.schedulesOverview.join(' · ').trim()
    : '';
  const rawText = [ov, kp, imp, comp, sched].filter(Boolean).join(' ').trim();
  const summaryNorm = normalizeSearchText([dt, rawText].filter(Boolean).join(' '));
  const titleNorm = normalizeSearchText(
    [pdfRec.pdfName || '', dt, pdfRec.folderName || ''].filter(Boolean).join(' ')
  );

  const built: PreparedPdfSummaryIndex = {
    rawText,
    summaryNorm,
    foldedSummary: foldNepaliPhoneticDeva(summaryNorm),
    titleNorm,
    foldedTitle: foldNepaliPhoneticDeva(titleNorm),
    phoneticBucket: null,
  };
  pdfSummaryIndexCache.set(pdfRec, built);
  return built;
}

export function buildPdfSummarySearchText(pdfRec?: StoredPdfSummaryRecord | null): string {
  return getPdfSummaryIndex(pdfRec)?.rawText || '';
}

export function buildPdfSummaryLookupByRow(
  pdfSummaries?: StoredPdfSummaryRecord[] | null
): {
  byPath: Map<string, StoredPdfSummaryRecord>;
  byCanon: Map<string, StoredPdfSummaryRecord>;
} {
  const byPath = new Map<string, StoredPdfSummaryRecord>();
  const byCanon = new Map<string, StoredPdfSummaryRecord>();
  if (!pdfSummaries || pdfSummaries.length === 0) return { byPath, byCanon };

  for (const rec of pdfSummaries) {
    if (!rec || isDirtyOrIncompletePdfRecord(rec)) continue;
    const isFullRange = !rec.analyzedRange || /पूर्ण|full|1-/i.test(rec.analyzedRange);
    const isNepali = rec.language === 'ne' || !rec.language;
    const rank = (isFullRange ? 4 : 0) + (isNepali ? 2 : 0) + (rec.mode === 'executive' ? 1 : 0);

    const setBest = (map: Map<string, StoredPdfSummaryRecord>, key: string) => {
      if (!key) return;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, rec);
        return;
      }
      const exFull = !existing.analyzedRange || /पूर्ण|full|1-/i.test(existing.analyzedRange);
      const exNep = existing.language === 'ne' || !existing.language;
      const exRank = (exFull ? 4 : 0) + (exNep ? 2 : 0) + (existing.mode === 'executive' ? 1 : 0);
      if (rank > exRank || (rank === exRank && (rec.overview?.length || 0) > (existing.overview?.length || 0))) {
        map.set(key, rec);
      }
    };

    if (rec.pdfPath) setBest(byPath, rec.pdfPath);
    const canon = canonicalPdfKey(rec.pdfName || rec.pdfPath);
    if (canon) setBest(byCanon, canon);
  }
  return { byPath, byCanon };
}

// High-precision Nepali legal synonym groups (used as secondary semantic boost without hurting exact keyword matches)
const LEGAL_SYNONYM_FOLDED: Record<string, string[]> = {
  लालपुर्जा: ['पुर्जा', 'प्रमाणपुर्जा', 'जग्गाधनि'],
  पुर्जा: ['लालपुर्जा', 'प्रमाणपुर्जा', 'जग्गाधनि'],
  जग्गा: ['जमिन', 'भुमि'],
  भुमि: ['जग्गा', 'जमिन'],
  जमिन: ['जग्गा', 'भुमि'],
  अंसबण्डा: ['अंस', 'बण्डा', 'बन्डा'],
  अंस: ['अंसबण्डा', 'बण्डा'],
  कित्ताकाट: ['कित्ता', 'खण्डिकरन'],
  कित्ता: ['कित्ताकाट', 'स्रेस्ता'],
  हदबन्दि: ['अधिकतम', 'छुट'],
  सुकुम्बासि: ['भुमिहिन', 'अब्यबस्थित'],
  भुमिहिन: ['सुकुम्बासि', 'दलित', 'अब्यबस्थित'],
  सजाय: ['दण्ड', 'जरिबाना', 'कैद'],
  जरिबाना: ['दण्ड', 'सजाय'],
  दण्ड: ['सजाय', 'जरिबाना'],
  उजुरि: ['पुनराबेदन', 'निबेदन'],
  पुनराबेदन: ['उजुरि', 'पुनराब्लोकन'],
  मोहि: ['तल्सिङ', 'कुत'],
  तल्सिङ: ['मोहि', 'जग्गाधनि'],
  नापजाँच: ['नापि', 'नक्सा', 'स्रेस्ता'],
  नापि: ['नापजाँच', 'नक्सा'],
  दर्ता: ['दाखिल', 'नामसारि'],
  नामसारि: ['दर्ता', 'दाखिल'],
  करार: ['सम्झौता', 'मञ्जुरिनामा'],
  बिबाह: ['सम्बन्धबिच्छेद', 'दम्पति'],
};

interface PreparedRowIndex {
  secIdRaw: string;
  anuIdRaw: string;
  secIdNum: string;
  anuIdNum: string;
  secIdNorm: string;
  anuIdNorm: string;
  secTitleNorm: string;
  anuTitleNorm: string;
  titleCombined: string;
  foldedTitle: string;
  pdfNorm: string;
  folderNorm: string;
  typeNorm: string;
  docNorm: string;
  foldedDoc: string;
  baseHaystackNorm: string;
  foldedBaseHaystack: string;
  isRowAnusuchi: boolean;
}

const rowIndexCache = new WeakMap<LegalRow, PreparedRowIndex>();

function getRowIndex(row: LegalRow): PreparedRowIndex {
  const cached = rowIndexCache.get(row);
  if (cached) return cached;

  const secIdRaw = getDisplaySectionId(row) || row.section_id || '';
  const anuIdRaw = formatAnusuchiIdOnly(row.anusuchi_id) || row.anusuchi_id || '';
  const secIdNum = extractNumericTokenFromId(secIdRaw);
  const anuIdNum = extractNumericTokenFromId(anuIdRaw);

  const secIdNorm = normalizeSearchText(secIdRaw);
  const anuIdNorm = normalizeSearchText(anuIdRaw);
  const secTitleNorm = normalizeSearchText(getDisplaySectionTitle(row) || row.title_name);
  const anuTitleNorm = normalizeSearchText(
    formatAnusuchiTitleClean(row.anusuchi_title) || row.anusuchi_title
  );
  const titleCombined = `${secTitleNorm} ${anuTitleNorm}`.trim();
  const foldedTitle = foldNepaliPhoneticDeva(titleCombined);

  const pdfNorm = normalizeSearchText(row.pdf_name);
  const folderNorm = normalizeSearchText(row.folder_name);
  const subfolderNorm = normalizeSearchText(row.subfolder_name);
  const typeNorm = normalizeSearchText(row.type || '');
  const docNorm = `${pdfNorm} ${folderNorm} ${subfolderNorm}`.trim();
  const foldedDoc = foldNepaliPhoneticDeva(docNorm);

  const baseHaystackNorm = [
    secIdNorm,
    secTitleNorm,
    normalizeSearchText(row.title_page),
    anuIdNorm,
    anuTitleNorm,
    normalizeSearchText(row.anusuchi_print_page),
    docNorm,
    typeNorm,
  ]
    .filter(Boolean)
    .join(' ');

  const built: PreparedRowIndex = {
    secIdRaw,
    anuIdRaw,
    secIdNum,
    anuIdNum,
    secIdNorm,
    anuIdNorm,
    secTitleNorm,
    anuTitleNorm,
    titleCombined,
    foldedTitle,
    pdfNorm,
    folderNorm,
    typeNorm,
    docNorm,
    foldedDoc,
    baseHaystackNorm,
    foldedBaseHaystack: foldNepaliPhoneticDeva(baseHaystackNorm),
    isRowAnusuchi: typeNorm === 'अनुसूची' || (!!anuIdRaw && !secIdRaw),
  };
  rowIndexCache.set(row, built);
  return built;
}

export interface PreparedTokenEntry {
  tok: string;
  isDeva: boolean;
  folded: string;
  stemFolded: string;
  isAscii: boolean;
  romanCanon: string;
  romanSkel: string;
  romanMask: number;
  /** Optional phonetic fallback ASCII token when original Devanagari token yielded 0 exact hits */
  devaFallbackCanon?: string;
  devaFallbackSkel?: string;
  devaFallbackMask?: number;
}

export interface PreparedLegalQuery {
  parsed: ParsedLegalQuery;
  kindHintNorm: string;
  foldedDocHints: string[];
  foldedTopics: string[];
  requiredWordTokens: PreparedTokenEntry[];
  uniqueRequiredWordTokens?: PreparedTokenEntry[];
  docHintTokenSet?: Set<string>;
  allContentTokens: Array<{
    tok: string;
    folded: string;
    isAscii: boolean;
    romanCanon: string;
    romanSkel: string;
    romanMask: number;
  }>;
  fullPhrase: string;
}

const DEVA_STEM_SUFFIX_RE = /(?:ता|त्व|हरु|हरू|ियत|िक|ीय)$/u;

export function prepareLegalQuery(rawQuery: string): PreparedLegalQuery {
  const parsed = parseNaturalLegalQuery(rawQuery);
  const kindHintNorm = parsed.kindHint ? normalizeSearchText(parsed.kindHint) : '';
  const reqWords =
    parsed.numberTokens.length > 0
      ? parsed.topicTokens
      : [...parsed.docHintTokens, ...parsed.topicTokens];

  const toEntry = (tok: string): PreparedTokenEntry => {
    const isDeva = /[\u0900-\u097f]/.test(tok);
    const folded = isDeva ? foldNepaliPhoneticDeva(tok) : '';
    let stemFolded = '';
    if (isDeva && tok.length >= 4) {
      const stripped = tok.replace(DEVA_STEM_SUFFIX_RE, '');
      if (stripped !== tok && stripped.length >= 4) {
        stemFolded = foldNepaliPhoneticDeva(stripped);
      } else if (tok.length >= 6) {
        stemFolded = folded.slice(0, -1);
      }
    }
    const isAscii = /^[a-z]+$/i.test(tok);
    const romanCanon = isAscii ? canonicalizeRomanToken(tok) : '';
    return {
      tok,
      isDeva,
      folded,
      stemFolded,
      isAscii,
      romanCanon,
      romanSkel: romanCanon ? consonantSkeleton(romanCanon) : '',
      romanMask: romanCanon ? asciiBitmask(romanCanon) : 0,
    };
  };

  const allContentRaw = [...parsed.docHintTokens, ...parsed.topicTokens];
  const requiredEntries = reqWords.map(toEntry);
  return {
    parsed,
    kindHintNorm,
    foldedDocHints: parsed.docHintTokens.map(foldNepaliPhoneticDeva),
    foldedTopics: parsed.topicTokens.map(foldNepaliPhoneticDeva),
    requiredWordTokens: requiredEntries,
    uniqueRequiredWordTokens: deduplicateRequiredEntries(requiredEntries),
    docHintTokenSet: new Set(parsed.docHintTokens),
    allContentTokens: allContentRaw.map(tok => {
      const e = toEntry(tok);
      return {
        tok: e.tok,
        folded: e.folded,
        isAscii: e.isAscii,
        romanCanon: e.romanCanon,
        romanSkel: e.romanSkel,
        romanMask: e.romanMask,
      };
    }),
    fullPhrase: allContentRaw.join(' '),
  };
}

/**
 * Builds a phonetic fallback query when a Devanagari query (e.g. voice-transcribed "टायर" for "टायल")
 * returns 0 exact matches.
 */
export function buildDevanagariPhoneticFallbackQuery(
  prepared: PreparedLegalQuery
): PreparedLegalQuery | null {
  let hasDevaTopic = false;
  const fallbackEntries: PreparedTokenEntry[] = prepared.requiredWordTokens.map(entry => {
    if (!entry.isDeva || entry.tok.length < 3) return entry;
    hasDevaTopic = true;
    const roman = transliterateDevaWord(entry.tok, false);
    if (!roman || roman.length < 4) return entry;
    // Special high-precision voice/spelling swap for retroflex टायर -> टायल (tayal)
    const targetCanon = entry.tok === 'टायर' ? 'tayal' : roman;
    return {
      ...entry,
      devaFallbackCanon: targetCanon,
      devaFallbackSkel: consonantSkeleton(targetCanon),
      devaFallbackMask: asciiBitmask(targetCanon),
    };
  });

  if (!hasDevaTopic || !fallbackEntries.some(e => e.devaFallbackCanon)) {
    return null;
  }

  return {
    ...prepared,
    requiredWordTokens: fallbackEntries,
    uniqueRequiredWordTokens: deduplicateRequiredEntries(fallbackEntries),
  };
}

function isTokenBoundaryChar(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

function hasWholeWordToken(normHaystack: string, token: string): boolean {
  if (!normHaystack || !token) return false;
  const hLen = normHaystack.length;
  const tLen = token.length;
  let idx = normHaystack.indexOf(token);
  while (idx >= 0) {
    const leftOk = idx === 0 || isTokenBoundaryChar(normHaystack.charCodeAt(idx - 1));
    const end = idx + tLen;
    const rightOk = end === hLen || isTokenBoundaryChar(normHaystack.charCodeAt(end));
    if (leftOk && rightOk) return true;
    idx = normHaystack.indexOf(token, idx + 1);
  }
  return false;
}

function tokenMatchesSplitHaystacks(
  entry: PreparedTokenEntry,
  baseNorm: string,
  summaryNorm: string,
  foldedBase: string,
  foldedSummary: string,
  getBasePhonetic: () => PhoneticBucket,
  getSummaryPhonetic: () => PhoneticBucket | null
): boolean {
  const tok = entry.tok;
  if (!tok) return true;

  if (/^\d+[a-z\u0900-\u097f]?$/i.test(tok) && tok.length <= 3) {
    return (
      hasWholeWordToken(baseNorm, tok) ||
      (summaryNorm !== '' && hasWholeWordToken(summaryNorm, tok))
    );
  }

  if (baseNorm.includes(tok) || (summaryNorm !== '' && summaryNorm.includes(tok))) {
    return true;
  }

  if (entry.isDeva) {
    const foldedTok = entry.folded;
    if (
      foldedTok &&
      (foldedBase.includes(foldedTok) || (foldedSummary !== '' && foldedSummary.includes(foldedTok)))
    ) {
      return true;
    }
    const stem = entry.stemFolded;
    if (
      stem &&
      stem.length >= 4 &&
      stem !== foldedTok &&
      (foldedBase.includes(stem) || (foldedSummary !== '' && foldedSummary.includes(stem)))
    ) {
      return true;
    }
    if (entry.devaFallbackCanon) {
      if (
        matchesPhoneticBucket(
          getBasePhonetic(),
          entry.devaFallbackCanon,
          entry.devaFallbackSkel || '',
          entry.devaFallbackMask || 0
        )
      ) {
        return true;
      }
      const sumBucket = getSummaryPhonetic();
      if (
        sumBucket &&
        matchesPhoneticBucket(
          sumBucket,
          entry.devaFallbackCanon,
          entry.devaFallbackSkel || '',
          entry.devaFallbackMask || 0
        )
      ) {
        return true;
      }
    }
  }

  if (entry.isAscii && entry.romanCanon) {
    if (
      matchesPhoneticBucket(
        getBasePhonetic(),
        entry.romanCanon,
        entry.romanSkel,
        entry.romanMask
      )
    ) {
      return true;
    }
    const sumBucket = getSummaryPhonetic();
    if (
      sumBucket &&
      matchesPhoneticBucket(sumBucket, entry.romanCanon, entry.romanSkel, entry.romanMask)
    ) {
      return true;
    }
  }

  return false;
}

export interface MatchLegalRowOptions {
  allowAnusuchiOnDottedNumber?: boolean;
  pdfSummary?: StoredPdfSummaryRecord | null;
  getPdfSummary?: (row: LegalRow) => StoredPdfSummaryRecord | null | undefined;
}

export interface MatchZoneFlags {
  title: boolean;
  dafaSummary: boolean;
  updafaSummary: boolean;
  pdfTitle: boolean;
  pdfSummary: boolean;
}

export interface LegalRowMatchMeta {
  matchedKeywordCount: number;
  rowMatchedKeywordCount: number;
  totalKeywordCount: number;
  matchedIn: MatchZoneFlags;
  usedSynonym: boolean;
}

export interface MatchedSearchRowResult {
  row: LegalRow;
  score: number;
  matchMeta: LegalRowMatchMeta;
}

export interface PdfSummarySearchResult {
  record: StoredPdfSummaryRecord;
  doc?: DocumentSummary;
  score: number;
  matchedKeywordCount: number;
  totalKeywordCount: number;
  matchedInTitle: boolean;
  matchedInSummary: boolean;
  snippet: string;
}

/**
 * Checks whether a single plain-text field or combined text matches ALL words in a query
 * (supports multi-word combinations in any order across Nepali + Romanized Nepali).
 */
export function matchesNormalizedAllTokens(haystackText: string, rawQuery: string): boolean {
  const prepared = prepareLegalQuery(rawQuery);
  if (prepared.parsed.meaningfulTokens.length === 0) return true;
  const normHaystack = normalizeSearchText(haystackText);
  if (!normHaystack) return false;

  let foldedCache: string | null = null;
  let phoneticCache: PhoneticBucket | null = null;
  const getFolded = () => (foldedCache ??= foldNepaliPhoneticDeva(normHaystack));
  const getPhonetic = () => (phoneticCache ??= buildPhoneticBucketForText(normHaystack));

  return prepared.parsed.meaningfulTokens.every(tok => {
    const isDeva = /[\u0900-\u097f]/.test(tok);
    const isAscii = /^[a-z]+$/i.test(tok);
    const canon = isAscii ? canonicalizeRomanToken(tok) : '';
    const entry: PreparedTokenEntry = {
      tok,
      isDeva,
      folded: isDeva ? foldNepaliPhoneticDeva(tok) : '',
      stemFolded: '',
      isAscii,
      romanCanon: canon,
      romanSkel: canon ? consonantSkeleton(canon) : '',
      romanMask: canon ? asciiBitmask(canon) : 0,
    };
    if (isDeva && tok.length >= 4) {
      const stripped = tok.replace(DEVA_STEM_SUFFIX_RE, '');
      if (stripped !== tok && stripped.length >= 4) {
        entry.stemFolded = foldNepaliPhoneticDeva(stripped);
      } else if (tok.length >= 6) {
        entry.stemFolded = entry.folded.slice(0, -1);
      }
    }
    return tokenMatchesSplitHaystacks(
      entry,
      normHaystack,
      '',
      getFolded(),
      '',
      getPhonetic,
      () => null
    );
  });
}

function tokenMatchesSingleTextZone(
  entry: PreparedTokenEntry,
  normText: string,
  foldedText: string,
  getPhonetic: () => PhoneticBucket | null
): 'exact' | 'folded' | 'phonetic' | null {
  const tok = entry.tok;
  if (!tok || !normText) return null;

  if (/^\d+[a-z\u0900-\u097f]?$/i.test(tok) && tok.length <= 3) {
    return hasWholeWordToken(normText, tok) ? 'exact' : null;
  }

  if (normText.includes(tok)) {
    return 'exact';
  }

  if (entry.isDeva) {
    if (entry.folded && foldedText.includes(entry.folded)) {
      return 'folded';
    }
    const stem = entry.stemFolded;
    if (stem && stem.length >= 4 && stem !== entry.folded && foldedText.includes(stem)) {
      return 'folded';
    }
    if (entry.devaFallbackCanon) {
      const bucket = getPhonetic();
      if (
        bucket &&
        matchesPhoneticBucket(
          bucket,
          entry.devaFallbackCanon,
          entry.devaFallbackSkel || '',
          entry.devaFallbackMask || 0
        )
      ) {
        return 'phonetic';
      }
    }
  }

  if (entry.isAscii && entry.romanCanon) {
    const bucket = getPhonetic();
    if (bucket && matchesPhoneticBucket(bucket, entry.romanCanon, entry.romanSkel, entry.romanMask)) {
      return 'phonetic';
    }
  }

  return null;
}

function tokenMatchesSynonymInFoldedZones(
  entry: PreparedTokenEntry,
  foldedZones: string[]
): boolean {
  if (!entry.isDeva || !entry.folded) return false;
  const syns = LEGAL_SYNONYM_FOLDED[entry.folded];
  if (!syns || syns.length === 0) return false;
  for (let i = 0; i < syns.length; i++) {
    const syn = syns[i];
    for (let z = 0; z < foldedZones.length; z++) {
      if (foldedZones[z] && foldedZones[z].includes(syn)) {
        return true;
      }
    }
  }
  return false;
}

interface ResolvedRowSearchHaystacks {
  rIdx: PreparedRowIndex;
  dafaOnlyNorm: string;
  foldedDafaOnly: string;
  obligationsNorm: string;
  updafaNorm: string;
  foldedUpdafa: string;
  combinedSummaryNorm: string;
  foldedCombinedSummary: string;
  pdfSumIdx: PreparedPdfSummaryIndex | null;
  getTitlePhonetic: () => PhoneticBucket;
  getDocPhonetic: () => PhoneticBucket;
  getBasePhonetic: () => PhoneticBucket;
  getSummaryPhonetic: () => PhoneticBucket | null;
  getPdfSumPhonetic: () => PhoneticBucket | null;
}

function resolveRowSearchHaystacks(
  row: LegalRow,
  dafaSummary?: StoredDafaSummaryRecord | string | null,
  pdfSummary?: StoredPdfSummaryRecord | null
): ResolvedRowSearchHaystacks {
  const rIdx = getRowIndex(row);
  let dafaOnlyNorm = '';
  let foldedDafaOnly = '';
  let obligationsNorm = '';
  let updafaNorm = '';
  let foldedUpdafa = '';
  let combinedSummaryNorm = '';
  let foldedCombinedSummary = '';
  let summaryObj: PreparedSummaryIndex | null = null;

  if (typeof dafaSummary === 'string') {
    if (dafaSummary) {
      dafaOnlyNorm = normalizeSearchText(dafaSummary);
      foldedDafaOnly = foldNepaliPhoneticDeva(dafaOnlyNorm);
      combinedSummaryNorm = dafaOnlyNorm;
      foldedCombinedSummary = foldedDafaOnly;
    }
  } else if (dafaSummary) {
    summaryObj = getSummaryIndex(dafaSummary);
    if (summaryObj && summaryObj.summaryNorm) {
      dafaOnlyNorm = summaryObj.dafaOnlyNorm;
      foldedDafaOnly = summaryObj.foldedDafaOnly;
      obligationsNorm = summaryObj.obligationsNorm;
      updafaNorm = summaryObj.updafaNorm;
      foldedUpdafa = summaryObj.foldedUpdafa;
      combinedSummaryNorm = summaryObj.summaryNorm;
      foldedCombinedSummary = summaryObj.foldedSummary;
    }
  }

  const pdfSumIdx = getPdfSummaryIndex(pdfSummary);

  let rowBucketsCache: ReturnType<typeof getRowPhoneticBuckets> | null = null;
  const getRowBuckets = () => (rowBucketsCache ??= getRowPhoneticBuckets(row));
  let sumBucketCache: PhoneticBucket | null | undefined = undefined;
  let pdfSumBucketCache: PhoneticBucket | null | undefined = undefined;

  return {
    rIdx,
    dafaOnlyNorm,
    foldedDafaOnly,
    obligationsNorm,
    updafaNorm,
    foldedUpdafa,
    combinedSummaryNorm,
    foldedCombinedSummary,
    pdfSumIdx,
    getTitlePhonetic: () => getRowBuckets().titleBucket,
    getDocPhonetic: () => getRowBuckets().docBucket,
    getBasePhonetic: () => getRowBuckets().allBucket,
    getSummaryPhonetic: () => {
      if (sumBucketCache !== undefined) return sumBucketCache;
      if (!combinedSummaryNorm) {
        sumBucketCache = null;
        return null;
      }
      sumBucketCache = summaryObj
        ? (summaryObj.phoneticBucket ??= buildPhoneticBucketForText(combinedSummaryNorm))
        : buildPhoneticBucketForText(combinedSummaryNorm);
      return sumBucketCache;
    },
    getPdfSumPhonetic: () => {
      if (pdfSumBucketCache !== undefined) return pdfSumBucketCache;
      if (!pdfSumIdx || !pdfSumIdx.summaryNorm) {
        pdfSumBucketCache = null;
        return null;
      }
      pdfSumBucketCache = (pdfSumIdx.phoneticBucket ??= buildPhoneticBucketForText(
        pdfSumIdx.summaryNorm
      ));
      return pdfSumBucketCache;
    },
  };
}

function deduplicateRequiredEntries(entries: PreparedTokenEntry[]): PreparedTokenEntry[] {
  if (entries.length <= 1) return entries;
  const seen = new Set<string>();
  const out: PreparedTokenEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i].folded || entries[i].romanCanon || entries[i].tok;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entries[i]);
  }
  return out;
}

const EMPTY_LEGAL_ROW_MATCH_META: LegalRowMatchMeta = {
  matchedKeywordCount: 0,
  rowMatchedKeywordCount: 0,
  totalKeywordCount: 0,
  matchedIn: {
    title: false,
    dafaSummary: false,
    updafaSummary: false,
    pdfTitle: false,
    pdfSummary: false,
  },
  usedSynonym: false,
};

export function evaluatePreparedLegalRow(
  row: LegalRow,
  prepared: PreparedLegalQuery,
  dafaSummary?: StoredDafaSummaryRecord | string | null,
  options?: MatchLegalRowOptions
): { matched: boolean; score: number; matchMeta: LegalRowMatchMeta } {
  const { parsed, kindHintNorm, foldedDocHints, requiredWordTokens, allContentTokens, fullPhrase } =
    prepared;
  if (parsed.meaningfulTokens.length === 0) {
    return { matched: true, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
  }

  const pdfRec = options?.pdfSummary ?? options?.getPdfSummary?.(row) ?? null;
  const h = resolveRowSearchHaystacks(row, dafaSummary, pdfRec);
  const { rIdx, dafaOnlyNorm, foldedDafaOnly, obligationsNorm, updafaNorm, foldedUpdafa, combinedSummaryNorm, pdfSumIdx } = h;

  // Strict docHint + number check (e.g. "संविधान धारा ५")
  if (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0) {
    const matchesDoc = parsed.docHintTokens.every(
      (tok, idx) => rIdx.docNorm.includes(tok) || rIdx.foldedDoc.includes(foldedDocHints[idx])
    );
    if (!matchesDoc) {
      return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
    }
  }

  let matchedNumberCount = 0;
  if (parsed.numberTokens.length > 0) {
    const targetNum = parsed.numberTokens[0];
    const matchesSecNum = !rIdx.isRowAnusuchi && rIdx.secIdNum === targetNum;
    const matchesAnuNum = rIdx.isRowAnusuchi && rIdx.anuIdNum === targetNum;
    const matchesCrossAnuRef = !rIdx.isRowAnusuchi && rIdx.anuIdNum === targetNum;

    if (parsed.kindHint === 'अनुसूची') {
      if (!matchesAnuNum && !matchesCrossAnuRef && !(rIdx.isRowAnusuchi && rIdx.secIdNum === targetNum)) {
        return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
      }
      matchedNumberCount = 1;
    } else if (parsed.kindHint) {
      if (rIdx.isRowAnusuchi) return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
      const typeMatches = rIdx.typeNorm
        ? rIdx.typeNorm === kindHintNorm
        : rIdx.baseHaystackNorm.includes(kindHintNorm) ||
          (combinedSummaryNorm !== '' && combinedSummaryNorm.includes(kindHintNorm));
      if (!matchesSecNum || !typeMatches) {
        return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
      }
      matchedNumberCount = 1;
    } else if (parsed.hasDottedSectionSyntax) {
      const allowAnu = Boolean(options?.allowAnusuchiOnDottedNumber) && matchesAnuNum;
      if (!matchesSecNum && !allowAnu) {
        return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
      }
      matchedNumberCount = 1;
    } else {
      if (!matchesSecNum && !matchesAnuNum) {
        if (
          targetNum.length === 4 &&
          (hasWholeWordToken(rIdx.baseHaystackNorm, targetNum) ||
            (combinedSummaryNorm !== '' && hasWholeWordToken(combinedSummaryNorm, targetNum)))
        ) {
          matchedNumberCount = 1;
        } else if (
          parsed.topicTokens.length > 0 &&
          combinedSummaryNorm &&
          hasWholeWordToken(combinedSummaryNorm, targetNum)
        ) {
          matchedNumberCount = 1;
        } else {
          return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
        }
      } else {
        matchedNumberCount = 1;
      }
    }
  }

  // Kind-only query (e.g. "अनुसूची" or "संशोधन")
  if (
    parsed.kindHint &&
    parsed.numberTokens.length === 0 &&
    parsed.docHintTokens.length === 0 &&
    parsed.topicTokens.length === 0
  ) {
    let kindOk = false;
    if (parsed.kindHint === 'अनुसूची') {
      kindOk = rIdx.isRowAnusuchi;
    } else if (parsed.kindHint === 'संशोधन') {
      kindOk =
        rIdx.typeNorm === 'संशोधन' ||
        rIdx.baseHaystackNorm.includes('संशोधन') ||
        (combinedSummaryNorm !== '' && combinedSummaryNorm.includes('संशोधन'));
    } else if (rIdx.typeNorm) {
      kindOk = rIdx.typeNorm === kindHintNorm;
    } else {
      kindOk =
        rIdx.baseHaystackNorm.includes(kindHintNorm) ||
        (combinedSummaryNorm !== '' && combinedSummaryNorm.includes(kindHintNorm));
    }
    return {
      matched: kindOk,
      score: kindOk ? 200 : 0,
      matchMeta: {
        ...EMPTY_LEGAL_ROW_MATCH_META,
        matchedKeywordCount: kindOk ? 1 : 0,
        rowMatchedKeywordCount: kindOk ? 1 : 0,
        totalKeywordCount: 1,
        matchedIn: { ...EMPTY_LEGAL_ROW_MATCH_META.matchedIn, title: kindOk },
      },
    };
  }

  const uniqueWordEntries =
    prepared.uniqueRequiredWordTokens ?? deduplicateRequiredEntries(requiredWordTokens);
  const wordCount = uniqueWordEntries.length;

  let matchedWordCount = 0;
  let rowMatchedWordCount = 0;
  let nonPdfOnlyTopicHits = 0;
  let titleMatchedCount = 0;
  let dafaSumMatchedCount = 0;
  let updafaSumMatchedCount = 0;
  let usedSynonym = false;

  const matchedIn: MatchZoneFlags = {
    title: false,
    dafaSummary: false,
    updafaSummary: false,
    pdfTitle: false,
    pdfSummary: false,
  };

  let zoneScore = 0;
  const docHintSet = prepared.docHintTokenSet ?? new Set(parsed.docHintTokens);

  for (let i = 0; i < wordCount; i++) {
    const entry = uniqueWordEntries[i];
    const titleHit = tokenMatchesSingleTextZone(entry, rIdx.titleCombined, rIdx.foldedTitle, h.getTitlePhonetic);
    const dafaHit = dafaOnlyNorm
      ? tokenMatchesSingleTextZone(entry, dafaOnlyNorm, foldedDafaOnly, h.getSummaryPhonetic)
      : null;
    const updafaHit = updafaNorm
      ? tokenMatchesSingleTextZone(entry, updafaNorm, foldedUpdafa, h.getSummaryPhonetic)
      : null;
    const pdfTitleHit = tokenMatchesSingleTextZone(entry, rIdx.docNorm, rIdx.foldedDoc, h.getDocPhonetic);
    const pdfSumHit =
      pdfSumIdx && pdfSumIdx.summaryNorm
        ? tokenMatchesSingleTextZone(entry, pdfSumIdx.summaryNorm, pdfSumIdx.foldedSummary, h.getPdfSumPhonetic)
        : null;

    // Also catch secId/anuId/type tokens in baseHaystackNorm (not covered by title/doc alone)
    const baseHit =
      !titleHit && !pdfTitleHit
        ? tokenMatchesSingleTextZone(entry, rIdx.baseHaystackNorm, rIdx.foldedBaseHaystack, h.getBasePhonetic)
        : null;

    let synHit = false;
    if (!titleHit && !dafaHit && !updafaHit && !pdfTitleHit && !baseHit && !pdfSumHit) {
      synHit = tokenMatchesSynonymInFoldedZones(entry, [
        rIdx.foldedTitle,
        foldedDafaOnly,
        foldedUpdafa,
      ]);
      if (synHit) usedSynonym = true;
    }

    const hitInRow = Boolean(titleHit || dafaHit || updafaHit || pdfTitleHit || baseHit || synHit);
    const hitAnywhere = hitInRow || Boolean(pdfSumHit);

    if (hitAnywhere) {
      matchedWordCount++;
    }
    if (hitInRow) {
      rowMatchedWordCount++;
      if (!docHintSet.has(entry.tok) || titleHit || dafaHit || updafaHit) {
        nonPdfOnlyTopicHits++;
      }
    }

    if (titleHit || baseHit) {
      matchedIn.title = true;
      titleMatchedCount++;
      zoneScore += titleHit === 'exact' ? 95 : titleHit === 'folded' ? 68 : titleHit === 'phonetic' ? 58 : 48;
    }
    if (dafaHit) {
      matchedIn.dafaSummary = true;
      dafaSumMatchedCount++;
      zoneScore += dafaHit === 'exact' ? 62 : dafaHit === 'folded' ? 44 : 36;
      if (obligationsNorm && obligationsNorm.includes(entry.tok)) {
        zoneScore += 18;
      }
    }
    if (updafaHit) {
      matchedIn.updafaSummary = true;
      updafaSumMatchedCount++;
      zoneScore += updafaHit === 'exact' ? 60 : updafaHit === 'folded' ? 42 : 34;
    }
    if (pdfTitleHit) {
      matchedIn.pdfTitle = true;
      zoneScore += docHintSet.has(entry.tok) ? 90 : pdfTitleHit === 'exact' ? 42 : 28;
    }
    if (pdfSumHit) {
      matchedIn.pdfSummary = true;
      zoneScore += pdfSumHit === 'exact' ? 22 : 14;
    }
    if (synHit) {
      matchedIn.dafaSummary = matchedIn.dafaSummary || Boolean(foldedDafaOnly);
      zoneScore += 32;
    }
  }

  // Require at least 1 word match if words exist
  if (wordCount > 0) {
    if (rowMatchedWordCount === 0) {
      return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
    }
    // Strict all-words check when query is a single word or an explicit doc+number lookup
    if (wordCount === 1 || (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0)) {
      if (matchedWordCount < wordCount) {
        return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
      }
    }
    // If query had non-doc topic tokens alongside docHints and ONLY pdf_name matched without pdfSummary or any topic match,
    // still allow row if total matched >= 1, but rank nonPdfOnlyTopicHits much higher!
    if (
      wordCount >= 2 &&
      parsed.docHintTokens.length > 0 &&
      parsed.topicTokens.length > 0 &&
      nonPdfOnlyTopicHits === 0 &&
      !matchedIn.pdfSummary
    ) {
      return { matched: false, score: 0, matchMeta: EMPTY_LEGAL_ROW_MATCH_META };
    }
  }

  let score = 0;

  // Number & kindHint accuracy bonuses
  for (const numTok of parsed.numberTokens) {
    if (parsed.kindHint === 'अनुसूची') {
      if (rIdx.isRowAnusuchi && rIdx.anuIdNum === numTok) score += 260;
      else if (rIdx.anuIdNum === numTok) score += 200;
      else if (rIdx.secIdNum === numTok) score += 160;
    } else {
      if (!rIdx.isRowAnusuchi && rIdx.secIdNum === numTok) score += 260;
      else if (rIdx.isRowAnusuchi && rIdx.anuIdNum === numTok) score += 170;
      else if (rIdx.anuIdNum === numTok) score += 120;
    }
    if (rIdx.secIdNorm === numTok || (rIdx.isRowAnusuchi && rIdx.anuIdNorm === numTok)) {
      score += 150;
    } else if (rIdx.secIdNorm.includes(numTok) || rIdx.anuIdNorm.includes(numTok)) {
      score += 80;
    }
    if (combinedSummaryNorm && hasWholeWordToken(combinedSummaryNorm, numTok)) {
      score += 20;
    }
  }

  if (kindHintNorm && rIdx.typeNorm === kindHintNorm) {
    score += 90;
  }

  // Primary ranking signal for multi-word queries:
  // Highest number of distinct matched keywords in row dominates, followed by total distinct matched keywords (incl. PDF summary)
  score += rowMatchedWordCount * 1000;
  score += matchedWordCount * 220;
  score += zoneScore;

  // Phonetic fine-tier refinement for Romanized / phonetic fallback tokens
  for (let i = 0; i < uniqueWordEntries.length; i++) {
    const reqEntry = uniqueWordEntries[i];
    const phonCanon =
      reqEntry.devaFallbackCanon || (reqEntry.isAscii ? reqEntry.romanCanon : '');
    if (!phonCanon) continue;
    const phonSkel = reqEntry.devaFallbackSkel || reqEntry.romanSkel || consonantSkeleton(phonCanon);
    const phonMask = reqEntry.devaFallbackMask || reqEntry.romanMask || asciiBitmask(phonCanon);

    const titleTier = getPhoneticMatchTier(h.getTitlePhonetic(), phonCanon, phonSkel, phonMask);
    if (titleTier === 'exact') score += 35;
    else if (titleTier === 'prefix') score += 22;

    const docTier = getPhoneticMatchTier(h.getDocPhonetic(), phonCanon, phonSkel, phonMask);
    if (docTier === 'exact') score += 20;
    else if (docTier === 'prefix') score += 12;

    const sumBucket = h.getSummaryPhonetic();
    if (sumBucket) {
      const sumTier = getPhoneticMatchTier(sumBucket, phonCanon, phonSkel, phonMask);
      if (sumTier === 'exact') score += 18;
      else if (sumTier === 'prefix') score += 10;
    }
  }

  // Full phrase & adjacent bigram proximity bonuses
  if (allContentTokens.length > 1 && fullPhrase) {
    if (rIdx.titleCombined.includes(fullPhrase)) score += 180;
    if (dafaOnlyNorm && dafaOnlyNorm.includes(fullPhrase)) score += 130;
    if (updafaNorm && updafaNorm.includes(fullPhrase)) score += 130;
    if (pdfSumIdx?.summaryNorm && pdfSumIdx.summaryNorm.includes(fullPhrase)) score += 45;

    if (allContentTokens.length >= 2) {
      for (let i = 0; i < allContentTokens.length - 1; i++) {
        const bigram = `${allContentTokens[i].tok} ${allContentTokens[i + 1].tok}`;
        if (bigram.length < 4) continue;
        if (rIdx.titleCombined.includes(bigram)) score += 70;
        if (dafaOnlyNorm && dafaOnlyNorm.includes(bigram)) score += 45;
        if (updafaNorm && updafaNorm.includes(bigram)) score += 45;
      }
    }

    if (titleMatchedCount === allContentTokens.length) score += 90;
    if (dafaSumMatchedCount === allContentTokens.length) score += 65;
    if (updafaSumMatchedCount === allContentTokens.length) score += 65;
  }

  const totalKeywordCount =
    wordCount + (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0 ? matchedNumberCount : 0);
  const finalMatchedCount =
    matchedWordCount +
    (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0 ? matchedNumberCount : 0);

  return {
    matched: true,
    score,
    matchMeta: {
      matchedKeywordCount: finalMatchedCount,
      rowMatchedKeywordCount:
        rowMatchedWordCount +
        (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0 ? matchedNumberCount : 0),
      totalKeywordCount: Math.max(totalKeywordCount, parsed.numberTokens.length > 0 ? 1 : 0),
      matchedIn,
      usedSynonym,
    },
  };
}

export function matchesPreparedLegalRow(
  row: LegalRow,
  prepared: PreparedLegalQuery,
  dafaSummary?: StoredDafaSummaryRecord | string | null,
  options?: MatchLegalRowOptions
): boolean {
  return evaluatePreparedLegalRow(row, prepared, dafaSummary, options).matched;
}

export function matchesSmartLegalRow(
  row: LegalRow,
  rawQuery: string,
  summaryText?: string
): boolean {
  const prepared = prepareLegalQuery(rawQuery);
  return matchesPreparedLegalRow(row, prepared, summaryText);
}

export function scorePreparedLegalRowMatch(
  row: LegalRow,
  prepared: PreparedLegalQuery,
  dafaSummary?: StoredDafaSummaryRecord | string | null,
  options?: MatchLegalRowOptions
): number {
  return evaluatePreparedLegalRow(row, prepared, dafaSummary, options).score;
}

export function scoreLegalRowMatch(
  row: LegalRow,
  rawQuery: string,
  dafaSummary?: StoredDafaSummaryRecord | string
): number {
  const prepared = prepareLegalQuery(rawQuery);
  return scorePreparedLegalRowMatch(row, prepared, dafaSummary);
}

/**
 * Deduplicates LegalRow entries when the same PDF & section/anusuchi appears in multiple folders
 * (e.g. Folder 2/4/5 and Folder 12). Prefers primary folders (outside Folder 12) when deduplicating.
 */
export function deduplicateRowsCanonical(rows: LegalRow[]): LegalRow[] {
  if (rows.length <= 1) return rows;
  const bestByKey = new Map<string, LegalRow>();
  const keyOrder: string[] = [];

  for (const row of rows) {
    const pdfKey = canonicalPdfKey(row.pdf_name || row.pdf_path);
    const sec = (row.section_id || '').trim();
    const anu = (row.anusuchi_id || '').trim();
    const page = (row.title_page || row.anusuchi_print_page || '').trim();
    const fallbackTitle = sec || anu ? '' : (row.title_name || row.anusuchi_title || '').trim();
    const key = `${pdfKey}||${sec}||${anu}||${page}||${fallbackTitle}`;

    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, row);
      keyOrder.push(key);
    } else {
      const existingIsDuplicateFolder = existing.folder_id === '१२.' || (existing.pdf_name || '').startsWith('१२.');
      const currentIsDuplicateFolder = row.folder_id === '१२.' || (row.pdf_name || '').startsWith('१२.');
      if (existingIsDuplicateFolder && !currentIsDuplicateFolder) {
        bestByKey.set(key, row);
      }
    }
  }

  return keyOrder.map(k => bestByKey.get(k)!);
}

function countQueryTokenHitsInText(text: string, rawQuery: string): number {
  if (!text || !rawQuery.trim()) return 0;
  const parsed = parseNaturalLegalQuery(rawQuery);
  const wordTokens = Array.from(new Set([...parsed.docHintTokens, ...parsed.topicTokens]));
  if (wordTokens.length === 0) return 0;

  const normText = normalizeSearchText(text);
  if (!normText) return 0;
  const foldedText = foldNepaliPhoneticDeva(normText);
  let phonBucket: PhoneticBucket | null = null;
  let hits = 0;

  for (let i = 0; i < wordTokens.length; i++) {
    const tok = wordTokens[i];
    if (normText.includes(tok)) {
      hits++;
      continue;
    }
    if (/[\u0900-\u097f]/.test(tok)) {
      const ft = foldNepaliPhoneticDeva(tok);
      if (ft && foldedText.includes(ft)) {
        hits++;
        continue;
      }
      const syns = LEGAL_SYNONYM_FOLDED[ft];
      if (syns && syns.some(s => foldedText.includes(s))) {
        hits++;
        continue;
      }
    }
    if (/^[a-z]+$/i.test(tok)) {
      phonBucket ??= buildPhoneticBucketForText(normText);
      const canon = canonicalizeRomanToken(tok);
      if (
        matchesPhoneticBucket(
          phonBucket,
          canon,
          consonantSkeleton(canon),
          asciiBitmask(canon)
        )
      ) {
        hits++;
      }
    }
  }
  return hits;
}

/**
 * Checks whether a query actually matched inside a row's सारांश text.
 */
export function hasSummaryMatch(rawQuery: string, summaryText: string): boolean {
  return countQueryTokenHitsInText(summaryText, rawQuery) > 0;
}

/**
 * Extracts a concise, centered snippet from सारांश text showing the window with the
 * HIGHEST density of matching query terms.
 */
export function extractMatchedSummarySnippet(
  summaryText: string,
  rawQuery: string,
  maxLen: number = 180
): string {
  const clean = String(summaryText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const parsed = parseNaturalLegalQuery(rawQuery);
  const tokens = Array.from(
    new Set([...parsed.docHintTokens, ...parsed.topicTokens, ...parsed.numberTokens])
  ).filter(Boolean);

  const lowerClean = toAsciiDigits(clean).toLowerCase();
  const hitPositions: number[] = [];

  for (const tok of tokens) {
    let idx = lowerClean.indexOf(tok);
    let cap = 0;
    while (idx >= 0 && cap < 8) {
      hitPositions.push(idx);
      idx = lowerClean.indexOf(tok, idx + tok.length);
      cap++;
    }
  }

  if (hitPositions.length === 0) {
    // Fallback word-by-word normalized & phonetic sound matching
    const words = clean.split(' ');
    const asciiTokens = tokens.filter(t => /^[a-z]{4,}$/i.test(t));
    let charPos = 0;
    for (const w of words) {
      const nw = normalizeSearchText(w);
      const fw = foldNepaliPhoneticDeva(nw);
      if (
        tokens.some(t => nw.includes(t) || fw.includes(foldNepaliPhoneticDeva(t))) ||
        asciiTokens.some(at => isDevaWordSoundMatch(w, at))
      ) {
        hitPositions.push(charPos);
      }
      charPos += w.length + 1;
    }
  }

  if (hitPositions.length === 0) {
    return `${clean.slice(0, maxLen).trim()}...`;
  }

  hitPositions.sort((a, b) => a - b);

  // Pick anchor position whose [pos, pos + maxLen * 0.75] window contains the most distinct/dense hits
  let bestAnchor = hitPositions[0];
  let bestDensity = 1;
  const span = Math.floor(maxLen * 0.72);
  for (let i = 0; i < hitPositions.length; i++) {
    const startPos = hitPositions[i];
    let density = 1;
    for (let j = i + 1; j < hitPositions.length; j++) {
      if (hitPositions[j] - startPos <= span) density++;
      else break;
    }
    if (density > bestDensity) {
      bestDensity = density;
      bestAnchor = startPos;
    }
  }

  const start = Math.max(0, bestAnchor - Math.floor(maxLen * 0.25));
  const adjustedStart =
    start > 0
      ? clean.indexOf(' ', start) > 0 && clean.indexOf(' ', start) < bestAnchor
        ? clean.indexOf(' ', start) + 1
        : start
      : 0;
  let end = Math.min(clean.length, adjustedStart + maxLen);
  if (end < clean.length) {
    const lastSpace = clean.lastIndexOf(' ', end);
    if (lastSpace > adjustedStart + 40) end = lastSpace;
  }

  const prefix = adjustedStart > 0 ? '...' : '';
  const suffix = end < clean.length ? '...' : '';
  return `${prefix}${clean.slice(adjustedStart, end).trim()}${suffix}`;
}

/**
 * Splits display text into segments for safe React <mark> highlighting of matched query terms.
 * Also expands Romanized tokens (e.g. "nagarikta" -> "नागरिकता", "नागरिक") and spelling variants.
 */
export function splitTextForHighlight(
  text: string,
  rawQuery: string
): Array<{ text: string; match: boolean }> {
  const src = String(text || '');
  if (!src || !rawQuery.trim()) return [{ text: src, match: false }];

  const parsed = parseNaturalLegalQuery(rawQuery);
  const rawWords = normalizeSearchText(rawQuery).split(' ').filter(w => w.length >= 2);
  const expandedSet = new Set<string>([
    ...parsed.docHintTokens,
    ...parsed.topicTokens,
    ...rawWords,
  ]);

  // Expand Devanagari variants & stems + numeral equivalents for reliable <mark> highlights
  for (const tok of Array.from(expandedSet)) {
    if (tok === 'संबिधान') expandedSet.add('संविधान');
    if (tok === 'संविधान') expandedSet.add('संबिधान');
    if (tok === 'भूमि') expandedSet.add('भुमि');
    if (tok === 'भुमि') expandedSet.add('भूमि');
    if (tok === 'संशोधन') expandedSet.add('संसोधन');
    if (tok === 'नागरिकता') expandedSet.add('नागरिक');
    if (tok === 'नागरिक') expandedSet.add('नागरिकता');
    if (tok === 'टायर') {
      expandedSet.add('टायल');
      expandedSet.add('टायलचेक');
    }
    if (tok === 'टायल') {
      expandedSet.add('टायलचेक');
    }
    if (tok === 'व्यवस्था') {
      expandedSet.add('ब्यवस्था');
      expandedSet.add('व्यबस्था');
    }
    if (tok === 'कार्यविधि') expandedSet.add('कार्यबिधि');
    if (tok === 'प्रक्रिया') expandedSet.add('प्रकृया');
    if (tok === 'विभाग') expandedSet.add('बिभाग');
    if (tok === 'विवरण') expandedSet.add('बिबरण');
    if (tok === 'सम्बन्धी') {
      expandedSet.add('सम्बन्धि');
      expandedSet.add('संबन्धी');
      expandedSet.add('संबन्धि');
      expandedSet.add('सम्वन्धी');
    }
    if (tok === 'अव्यवस्थित') {
      expandedSet.add('अव्यबस्थित');
      expandedSet.add('अब्यवस्थित');
      expandedSet.add('अब्यबस्थित');
    }
    if (tok === 'एक्काइसौ') {
      expandedSet.add('एक्काइसौं');
    }
    if (tok.length >= 5 && DEVA_STEM_SUFFIX_RE.test(tok)) {
      const stem = tok.replace(DEVA_STEM_SUFFIX_RE, '');
      if (stem.length >= 4) expandedSet.add(stem);
    }
  }

  // Highlight any Devanagari word in the displayed text that matches Romanized query tokens by sound
  const asciiHighlightTokens = Array.from(expandedSet).filter(t => /^[a-z]{4,}$/i.test(t));
  if (asciiHighlightTokens.length > 0 && /[\u0900-\u097f]/.test(src)) {
    const srcWords = src.split(/[\s,।()[\]{}:;"'–—-]+/).filter(w => w.length >= 3 && /[\u0900-\u097f]/.test(w));
    for (const w of srcWords) {
      if (asciiHighlightTokens.some(at => isDevaWordSoundMatch(w, at))) {
        expandedSet.add(w);
      }
    }
  }

  for (const numTok of parsed.numberTokens) {
    const devaNum = numTok.replace(/[0-9]/g, d => DEVA_DIGITS[parseInt(d, 10)] || d);
    if (devaNum.length >= 2) expandedSet.add(devaNum);
    expandedSet.add(`दफा ${devaNum}`);
    expandedSet.add(`धारा ${devaNum}`);
    expandedSet.add(`नियम ${devaNum}`);
    expandedSet.add(`अनुसूची-${devaNum}`);
  }

  const candidates = Array.from(expandedSet)
    .filter(t => t.length >= 2)
    .sort((a, b) => b.length - a.length)
    .slice(0, 18);

  if (candidates.length === 0) return [{ text: src, match: false }];

  const escaped = candidates.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  try {
    const rx = new RegExp(`(${escaped.join('|')})`, 'giu');
    const parts = src.split(rx);
    if (parts.length <= 1) return [{ text: src, match: false }];
    const lowerSet = new Set(candidates.map(c => c.toLowerCase()));
    return parts
      .filter(p => p.length > 0)
      .map(p => ({
        text: p,
        match: lowerSet.has(p.toLowerCase()),
      }));
  } catch {
    return [{ text: src, match: false }];
  }
}

/**
 * Picks the clearest सारांश text to show for a search result:
 * Scores `summaryNepali`, `keyObligations`, `updafaSummary`, and each individual `updafaItems[i]`
 * by how many distinct query keywords matched inside it so updafa-only or updafa-rich matches
 * immediately surface the exact उपदफा सारांश snippet.
 */
export function getMatchedSummaryDisplayText(
  dafaRec: StoredDafaSummaryRecord | undefined | null,
  rawQuery: string,
  maxSnippetLen = 220
): string {
  const fullText = buildRowSummarySearchText(dafaRec);
  if (!fullText) return '';
  const mainSum = (dafaRec?.summaryNepali || '').trim();
  const trimmedQ = rawQuery.trim();
  if (!trimmedQ) return mainSum || fullText;

  // First check if a specific उपदफा (using its title, label, stem & synonym cues) pinpoints the question
  if (
    (Array.isArray(dafaRec?.updafaItems) && dafaRec!.updafaItems.length >= 2) ||
    /\([०-९0-9]+\)/.test(`${dafaRec?.updafaSummary || ''} ${mainSum}`)
  ) {
    const pinpoint = selectPinpointUpdafasForQuestion({
      queryText: trimmedQ,
      updafaItems: dafaRec?.updafaItems,
      updafaSummary: dafaRec?.updafaSummary,
      summaryNepali: mainSum,
      subUnitWord: 'उपदफा',
    });
    if (pinpoint.picked.length > 0 && (pinpoint.isSinglePinpoint || pinpoint.picked[0].score >= 28)) {
      const top = pinpoint.picked[0];
      const prefix = `${top.niceLabel}${top.cleanTitle ? ` (${top.cleanTitle})` : ''}: `;
      const combined = `${prefix}${top.bodyText}`.trim();
      if (combined.length <= Math.round(maxSnippetLen * 1.45)) {
        return combined;
      }
      return `${prefix}${extractMatchedSummarySnippet(top.bodyText, trimmedQ, Math.max(120, maxSnippetLen - prefix.length))}`;
    }
  }

  const candidates: Array<{ text: string; isMain: boolean; isUpdafa: boolean; hits: number; titleHits: number }> = [];

  if (mainSum) {
    candidates.push({
      text: mainSum,
      isMain: true,
      isUpdafa: false,
      hits: countQueryTokenHitsInText(mainSum, trimmedQ),
      titleHits: 0,
    });
  }

  if (Array.isArray(dafaRec?.updafaItems) && dafaRec!.updafaItems.length > 0) {
    for (let i = 0; i < dafaRec!.updafaItems.length; i++) {
      const item = dafaRec!.updafaItems[i];
      const lbl = (item.label || '').trim();
      const ttl = (item.title || '').trim();
      const body = (item.summaryNepali || '').trim();
      const obls = Array.isArray(item.obligations) ? item.obligations.filter(Boolean).join(' · ') : '';
      const rawUp = [
        lbl ? `उपदफा (${lbl.replace(/^\(|\)$/g, '')})` : 'उपदफा',
        ttl ? `(${ttl}):` : ':',
        body,
        obls,
      ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+:/g, ':')
        .trim();
      if (!rawUp) continue;
      const tHits = ttl ? countQueryTokenHitsInText(ttl, trimmedQ) : 0;
      const bHits = countQueryTokenHitsInText(rawUp, trimmedQ);
      candidates.push({
        text: rawUp,
        isMain: false,
        isUpdafa: true,
        hits: bHits + tHits * 2,
        titleHits: tHits,
      });
    }
  }

  const updafaSum = (dafaRec?.updafaSummary || '').trim();
  if (updafaSum) {
    candidates.push({
      text: `उपदफा सारांश: ${updafaSum}`,
      isMain: false,
      isUpdafa: true,
      hits: countQueryTokenHitsInText(updafaSum, trimmedQ),
      titleHits: 0,
    });
  }

  const obligations = Array.isArray(dafaRec?.keyObligations)
    ? dafaRec!.keyObligations.filter(Boolean).join(' · ').trim()
    : '';
  if (obligations) {
    candidates.push({
      text: obligations,
      isMain: false,
      isUpdafa: false,
      hits: countQueryTokenHitsInText(obligations, trimmedQ),
      titleHits: 0,
    });
  }

  candidates.sort((a, b) => {
    if (b.hits !== a.hits) return b.hits - a.hits;
    if (b.titleHits !== a.titleHits) return b.titleHits - a.titleHits;
    if (a.isUpdafa !== b.isUpdafa) return a.isUpdafa ? -1 : 1;
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    return 0;
  });

  const best = candidates[0];
  if (best && best.hits > 0) {
    if (best.text.length <= Math.round(maxSnippetLen * 1.45)) {
      return best.text;
    }
    return extractMatchedSummarySnippet(best.text, trimmedQ, maxSnippetLen);
  }

  if (hasSummaryMatch(trimmedQ, fullText)) {
    return extractMatchedSummarySnippet(fullText, trimmedQ, maxSnippetLen);
  }
  return mainSum || extractMatchedSummarySnippet(fullText, trimmedQ, maxSnippetLen);
}

/**
 * Searches directly across PDF सारांश records (`summaryNepali`, `keyPoints`, `documentType`, and PDF title)
 * and ranks results with the highest number of distinct matching keywords on top.
 */
export function searchPdfSummariesRanked(
  pdfSummaries: StoredPdfSummaryRecord[] | undefined | null,
  documents: DocumentSummary[] | undefined | null,
  rawQuery: string,
  options?: {
    preFilter?: (record: StoredPdfSummaryRecord, doc?: DocumentSummary) => boolean;
  }
): PdfSummarySearchResult[] {
  const trimmed = rawQuery.trim();
  if (!trimmed || !pdfSummaries || pdfSummaries.length === 0) return [];

  const prepared = prepareLegalQuery(trimmed);
  const { parsed, requiredWordTokens } = prepared;
  if (parsed.meaningfulTokens.length === 0) return [];

  const wordEntries = deduplicateRequiredEntries(requiredWordTokens);
  if (wordEntries.length === 0 && parsed.numberTokens.length === 0) return [];

  const docByPath = new Map<string, DocumentSummary>();
  const docByCanon = new Map<string, DocumentSummary>();
  if (documents) {
    for (const d of documents) {
      if (d.path) docByPath.set(d.path, d);
      const canon = canonicalPdfKey(d.filename || d.path);
      if (canon && !docByCanon.has(canon)) docByCanon.set(canon, d);
    }
  }

  // Deduplicate PDF summaries per document (keep best full Nepali summary per PDF)
  const { byCanon } = buildPdfSummaryLookupByRow(pdfSummaries);
  const uniqueRecords = Array.from(byCanon.values());
  const hits: PdfSummarySearchResult[] = [];

  for (let i = 0; i < uniqueRecords.length; i++) {
    const rec = uniqueRecords[i];
    const doc =
      (rec.pdfPath ? docByPath.get(rec.pdfPath) : undefined) ||
      docByCanon.get(canonicalPdfKey(rec.pdfName || rec.pdfPath));
    if (options?.preFilter && !options.preFilter(rec, doc)) continue;

    const pIdx = getPdfSummaryIndex(rec);
    if (!pIdx || (!pIdx.summaryNorm && !pIdx.titleNorm)) continue;

    let sumBucket: PhoneticBucket | null | undefined;
    let titleBucket: PhoneticBucket | null | undefined;
    const getSumBucket = () =>
      (sumBucket ??= pIdx.summaryNorm
        ? (pIdx.phoneticBucket ??= buildPhoneticBucketForText(pIdx.summaryNorm))
        : null);
    const getTitleBucket = () =>
      (titleBucket ??= pIdx.titleNorm ? buildPhoneticBucketForText(pIdx.titleNorm) : null);

    let matchedKeywordCount = 0;
    let matchedInTitle = false;
    let matchedInSummary = false;
    let score = 0;

    for (let j = 0; j < wordEntries.length; j++) {
      const entry = wordEntries[j];
      const tHit = tokenMatchesSingleTextZone(entry, pIdx.titleNorm, pIdx.foldedTitle, getTitleBucket);
      const sHit = tokenMatchesSingleTextZone(entry, pIdx.summaryNorm, pIdx.foldedSummary, getSumBucket);
      let synHit = false;
      if (!tHit && !sHit) {
        synHit = tokenMatchesSynonymInFoldedZones(entry, [pIdx.foldedTitle, pIdx.foldedSummary]);
      }
      if (tHit || sHit || synHit) {
        matchedKeywordCount++;
        if (tHit) {
          matchedInTitle = true;
          score += tHit === 'exact' ? 95 : 65;
        }
        if (sHit) {
          matchedInSummary = true;
          score += sHit === 'exact' ? 75 : 50;
        }
        if (synHit) {
          matchedInSummary = true;
          score += 30;
        }
      }
    }

    for (let j = 0; j < parsed.numberTokens.length; j++) {
      const numTok = parsed.numberTokens[j];
      if (hasWholeWordToken(pIdx.titleNorm, numTok)) {
        matchedKeywordCount++;
        matchedInTitle = true;
        score += 90;
      } else if (hasWholeWordToken(pIdx.summaryNorm, numTok)) {
        matchedKeywordCount++;
        matchedInSummary = true;
        score += 55;
      }
    }

    const totalKeywordCount = wordEntries.length + parsed.numberTokens.length;
    if (matchedKeywordCount === 0) continue;
    // Require full match when searching a single word
    if (totalKeywordCount === 1 && matchedKeywordCount < 1) continue;
    // For multi-word queries, keep meaningful coverage (>= 2 or full match if total==2 unless none)
    score += matchedKeywordCount * 1000;
    if (prepared.fullPhrase && pIdx.summaryNorm.includes(prepared.fullPhrase)) {
      score += 140;
    }

    const snippetSource = [
      rec.overview || '',
      ...(rec.keyPoints || []),
      ...(rec.importantSections || []).map(s => `${s.reference} ${s.title} ${s.summary}`),
      ...(rec.complianceAndDeadlines || []),
      ...(rec.schedulesOverview || []),
    ]
      .filter(Boolean)
      .join(' · ');
    const snippet = extractMatchedSummarySnippet(snippetSource, trimmed, 230);

    hits.push({
      record: rec,
      doc,
      score,
      matchedKeywordCount,
      totalKeywordCount,
      matchedInTitle,
      matchedInSummary,
      snippet,
    });
  }

  if (hits.length === 0) return [];

  const totalK = hits[0].totalKeywordCount;
  let filtered = hits;
  if (totalK === 2) {
    const full = hits.filter(h => h.matchedKeywordCount === 2);
    if (full.length > 0) filtered = full;
  } else if (totalK >= 3) {
    const multi = hits.filter(h => h.matchedKeywordCount >= 2);
    if (multi.length > 0) filtered = multi;
  }

  filtered.sort((a, b) => b.score - a.score || b.matchedKeywordCount - a.matchedKeywordCount);
  return filtered;
}

/**
 * Unified fast search + multi-word highest-keyword ranking with automatic zero-hit Devanagari phonetic fallback
 * (e.g. voice-transcribed "टायर" -> finds "टायल" / "टायलचेक").
 */
export function searchLegalRowsWithFallback(
  rows: LegalRow[],
  rawQuery: string,
  getDafaRec: (row: LegalRow) => StoredDafaSummaryRecord | string | undefined | null,
  options?: MatchLegalRowOptions & {
    preFilter?: (row: LegalRow) => boolean;
  }
): {
  prepared: PreparedLegalQuery;
  scored: MatchedSearchRowResult[];
  usedPhoneticFallback: boolean;
} {
  const prepared = prepareLegalQuery(rawQuery);
  const runPass = (activePrepared: PreparedLegalQuery) => {
    const hits: MatchedSearchRowResult[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (options?.preFilter && !options.preFilter(row)) continue;
      const dafaRec = getDafaRec(row);
      const res = evaluatePreparedLegalRow(row, activePrepared, dafaRec, options);
      if (!res.matched) continue;
      hits.push({
        row,
        score: res.score,
        matchMeta: res.matchMeta,
      });
    }

    if (hits.length > 0) {
      const uniqueWords = deduplicateRequiredEntries(activePrepared.requiredWordTokens);
      const isMultiWordOpen =
        uniqueWords.length >= 2 &&
        !(activePrepared.parsed.docHintTokens.length > 0 && activePrepared.parsed.numberTokens.length > 0);
      if (isMultiWordOpen) {
        if (uniqueWords.length === 2) {
          const fullMatches = hits.filter(h => h.matchMeta.rowMatchedKeywordCount >= 2);
          if (fullMatches.length > 0) {
            return fullMatches;
          }
        } else {
          const multiMatches = hits.filter(h => h.matchMeta.rowMatchedKeywordCount >= 2);
          if (multiMatches.length > 0) {
            return multiMatches;
          }
        }
      }
    }

    return hits;
  };

  let scored = runPass(prepared);
  let usedPhoneticFallback = false;
  let activePrepared = prepared;

  const uniqueReqCount = deduplicateRequiredEntries(prepared.requiredWordTokens).length;
  const maxMatchedKeywords = scored.reduce(
    (max, h) => Math.max(max, h.matchMeta.rowMatchedKeywordCount),
    0
  );
  const needPhoneticRetry =
    scored.length === 0 ||
    (uniqueReqCount >= 2 && maxMatchedKeywords < Math.min(2, uniqueReqCount));

  if (needPhoneticRetry) {
    const fallbackPrepared = buildDevanagariPhoneticFallbackQuery(prepared);
    if (fallbackPrepared) {
      const fallbackHits = runPass(fallbackPrepared);
      if (fallbackHits.length > 0) {
        const maxFallbackKeywords = fallbackHits.reduce(
          (max, h) => Math.max(max, h.matchMeta.rowMatchedKeywordCount),
          0
        );
        if (scored.length === 0 || maxFallbackKeywords > maxMatchedKeywords) {
          const strongHits = fallbackHits.filter(h => h.score >= 22);
          scored = strongHits.length > 0 ? strongHits : fallbackHits;
          activePrepared = fallbackPrepared;
          usedPhoneticFallback = true;
        }
      }
    }
  }

  return { prepared: activePrepared, scored, usedPhoneticFallback };
}

