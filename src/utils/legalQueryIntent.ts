import { nepaliWordsToDigits, toAsciiDigits } from './legalSearch';

export type LegalQueryIntentType =
  | 'definition'
  | 'process_purja'
  | 'eligibility_criteria'
  | 'penalty'
  | 'limit_time'
  | 'authority'
  | 'explicit_section'
  | 'general';

export interface AnalyzedLegalQuery {
  rawQuery: string;
  transliteratedQuery: string;
  intent: LegalQueryIntentType;
  requestedUpdafaNum: string;
  intentFocusKeywords: string[];
  subjectTokens: string[];
  subjectPhrase: string;
  isTargetedQuestion: boolean;
}

/**
 * Unified Romanized Nepali / English -> Devanagari dictionary covering both
 * document titles and conversational question/intent vocabulary.
 */
export const ROMAN_QUESTION_AND_LEGAL_MAP: Record<string, string> = {
  // Intent & Question Words (critical for Romanized voice/text prompts)
  artha: 'अर्थ',
  arth: 'अर्थ',
  meaning: 'परिभाषा',
  definition: 'परिभाषा',
  define: 'परिभाषा',
  explain: 'व्याख्या',
  paribhasha: 'परिभाषा',
  paribhasa: 'परिभाषा',
  parivasha: 'परिभाषा',
  parivasa: 'परिभाषा',
  bhaneko: 'भनेको',
  vaneko: 'भनेको',
  bhanne: 'भन्ने',
  vanne: 'भन्ने',
  bhannale: 'भन्नाले',
  vannale: 'भन्नाले',
  bhanincha: 'भनिन्छ',
  vanincha: 'भनिन्छ',
  matlab: 'मतलब',
  spastikaran: 'स्पष्टीकरण',
  k: 'के',
  ke: 'के',
  kya: 'के',
  ho: 'हो',
  hun: 'हुन्',
  chha: 'छ',
  cha: 'छ',
  xa: 'छ',
  x: 'छ',
  chhan: 'छन्',
  chan: 'छन्',
  xan: 'छन्',
  chhaina: 'छैन',
  chaina: 'छैन',
  xaina: 'छैन',
  huncha: 'हुन्छ',
  hunchha: 'हुन्छ',
  hunxa: 'हुन्छ',
  garincha: 'गरिन्छ',
  garinchha: 'गरिन्छ',
  garinx: 'गरिन्छ',
  garne: 'गर्ने',
  paaincha: 'पाइन्छ',
  paincha: 'पाइन्छ',
  painxa: 'पाइन्छ',
  paucha: 'पाउँछ',
  pauncha: 'पाउँछ',
  milcha: 'मिल्छ',
  milchha: 'मिल्छ',
  kun: 'कुन',
  kunai: 'कुनै',
  kaha: 'कहाँ',
  kahan: 'कहाँ',
  kati: 'कति',
  kasari: 'कसरी',
  kasri: 'कसरी',
  kasle: 'कसले',
  kaslai: 'कसलाई',
  yesto: 'यस्तो',
  kasto: 'कस्तो',
  dherai: 'धेरै',
  sabai: 'सबै',
  matra: 'मात्र',
  maatra: 'मात्र',
  vitra: 'भित्र',
  bhitra: 'भित्र',
  hernus: 'हेर्नुहोस्',
  hernu: 'हेर्नुहोस्',
  herau: 'हेरौँ',
  bataunus: 'बताउनुहोस्',
  bataunu: 'बताउनुहोस्',
  bhannus: 'भन्नुहोस्',
  sunaunus: 'सुनाउनुहोस्',
  sunau: 'सुनाऊ',
  kholnus: 'खोल्नुहोस्',
  khojnus: 'खोज्नुहोस्',
  byabastha: 'व्यवस्था',
  byabasta: 'व्यवस्था',
  bebastha: 'व्यवस्था',
  bebasta: 'व्यवस्था',
  vyabastha: 'व्यवस्था',
  vyavastha: 'व्यवस्था',
  byawastha: 'व्यवस्था',
  byawasta: 'व्यवस्था',
  prawadhan: 'प्रावधान',
  prabadhan: 'प्रावधान',
  ko: 'को',
  ka: 'का',
  ki: 'की',
  ma: 'मा',
  lai: 'लाई',
  laagi: 'लागि',
  lagi: 'लागि',
  bata: 'बाट',
  le: 'ले',
  ra: 'र',
  wa: 'वा',
  ani: 'अनि',
  what: 'के',
  who: 'कसले',
  how: 'कसरी',
  which: 'कुन',
  where: 'कहाँ',
  when: 'कहिले',
  punishment: 'सजाय',
  penalty: 'सजाय',
  fine: 'जरिवाना',
  jail: 'कैद',
  process: 'प्रक्रिया',
  procedure: 'कार्यविधि',
  criteria: 'मापदण्ड',
  eligibility: 'पात्रता',
  limit: 'हदबन्दी',
  deadline: 'म्याद',
  authority: 'अधिकारी',

  // Legal Instruments & Terms
  jagga: 'जग्गा',
  jaga: 'जग्गा',
  jamin: 'जमिन',
  zamin: 'जमिन',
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
  pahilo: 'पहिलो',
  dosro: 'दोस्रो',
  tesro: 'तेस्रो',
  chautho: 'चौथौ',
  panchau: 'पाँचौ',
  athau: 'आठौ',
  bhuupayog: 'भूउपयोग',
  bhupayog: 'भूउपयोग',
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
  brastachar: 'भ्रष्टाचार',
  nibaran: 'निवारण',
  niwaran: 'निवारण',
  parichayapatra: 'परिचयपत्र',
  panjikaran: 'पञ्जीकरण',
  gathan: 'गठन',
  regulation: 'नियमावली',
  regulations: 'नियमावली',
  rules: 'नियमावली',
  rule: 'नियम',
  nirdeshika: 'निर्देशिका',
  nideshika: 'निर्देशिका',
  directive: 'निर्देशिका',
  directives: 'निर्देशिका',
  guideline: 'निर्देशिका',
  guidelines: 'निर्देशिका',
  karyabidhi: 'कार्यविधि',
  karyavidhi: 'कार्यविधि',
  mapdanda: 'मापदण्ड',
  maapdanda: 'मापदण्ड',
  mapdand: 'मापदण्ड',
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
  bumi: 'भूमि',
  sambandhi: 'सम्बन्धी',
  sambandi: 'सम्बन्धी',
  sambidhan: 'संविधान',
  sambidhaan: 'संविधान',
  sabidhan: 'संविधान',
  sabidhaan: 'संविधान',
  samvidhan: 'संविधान',
  samwidhan: 'संविधान',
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
  kittakat: 'कित्ताकाट',
  kitta: 'कित्ता',
  dafa: 'दफा',
  dapha: 'दफा',
  updafa: 'उपदफा',
  upadafa: 'उपदफा',
  section: 'दफा',
  dhara: 'धारा',
  upadhara: 'उपधारा',
  upadara: 'उपधारा',
  article: 'धारा',
  anusuchi: 'अनुसूची',
  schedule: 'अनुसूची',
  samiti: 'समिति',
  aayog: 'आयोग',
  ayog: 'आयोग',
  sukumbasi: 'सुकुम्बासी',
  sukumbaasi: 'सुकुम्बासी',
  sukumbashi: 'सुकुम्बासी',
  bhumihin: 'भूमिहीन',
  bumihin: 'भूमिहीन',
  bhoomihin: 'भूमिहीन',
  dalit: 'दलित',
  abyabasthit: 'अव्यवस्थित',
  abebasthit: 'अव्यवस्थित',
  abyabastit: 'अव्यवस्थित',
  abebastit: 'अव्यवस्थित',
  basobasi: 'बसोबासी',
  basobas: 'बसोबासी',
  purja: 'पुर्जा',
  purjaa: 'पुर्जा',
  lalpurja: 'लालपुर्जा',
  bitaaran: 'वितरण',
  bitaran: 'वितरण',
  vitaran: 'वितरण',
  bandne: 'बाँड्ने',
  badne: 'बाँड्ने',
  prakriya: 'प्रक्रिया',
  pramanikaran: 'प्रमाणीकरण',
  pahichan: 'पहिचान',
  lagat: 'लगत',
  darta: 'दर्ता',
  namsari: 'नामसारी',
  namjari: 'नामसारी',
  dakhil: 'दाखिल',
  kharej: 'खारेज',
  mohi: 'मोही',
  talsing: 'तल्सिङ',
  kut: 'कुत',
  hadbandi: 'हदबन्दी',
  muabja: 'मुआब्जा',
  roka: 'रोक्का',
  rokka: 'रोक्का',
  fukuwa: 'फुकुवा',
  phukuwa: 'फुकुवा',
  sajaya: 'सजाय',
  jaribana: 'जरिवाना',
  jarimana: 'जरिवाना',
  kaid: 'कैद',
  myad: 'म्याद',
  hadmyad: 'हदम्याद',
  ghus: 'घुस',
  ghoos: 'घुस',
  bribe: 'घुस',
  risawat: 'रिसवत',
  nagarikta: 'नागरिकता',
  nagrikta: 'नागरिकता',
  citizenship: 'नागरिकता',
  samasya: 'समस्या',
  samadan: 'समाधान',
  samadhan: 'समाधान',
  nepal: 'नेपाल',
  nepalko: 'नेपालको',
  punah: 'पुनः',
  puna: 'पुनः',
};

const DYNAMIC_ROMAN_SYNONYMS = new Map<string, string>();
let dynamicSynonymsHydrated = false;

function hydrateDynamicSynonymsOnce(): void {
  if (dynamicSynonymsHydrated) return;
  dynamicSynonymsHydrated = true;
  try {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return;
    const raw = window.localStorage.getItem('nepal_legal_learning_rules_v1');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const r of parsed) {
      if (!r || !r.enabled || r.kind !== 'synonym') continue;
      const rom = String(r.romanAlias || '').trim().toLowerCase();
      const deva = String(r.devaTarget || '').trim();
      if (rom && deva) DYNAMIC_ROMAN_SYNONYMS.set(rom, deva);
    }
  } catch {
    // ignore storage errors
  }
}

export function syncDynamicRomanSynonyms(
  pairs: Array<{ roman: string; deva: string }>
): void {
  DYNAMIC_ROMAN_SYNONYMS.clear();
  for (const p of pairs) {
    const rom = String(p?.roman || '').trim().toLowerCase();
    const deva = String(p?.deva || '').trim();
    if (rom && deva) DYNAMIC_ROMAN_SYNONYMS.set(rom, deva);
  }
  dynamicSynonymsHydrated = true;
}

export function resolveRomanWordWithLearned(lower: string): string | undefined {
  hydrateDynamicSynonymsOnce();
  return DYNAMIC_ROMAN_SYNONYMS.get(lower) || ROMAN_QUESTION_AND_LEGAL_MAP[lower];
}

export function transliterateRomanQuestionTokens(raw: string): string {
  hydrateDynamicSynonymsOnce();
  return (raw || '')
    .split(/(\s+|[।,.;:!?()[\]{}/-]+)/)
    .map(part => {
      if (!/^[a-zA-Z]+$/.test(part)) return part;
      const lower = part.toLowerCase();
      const direct = DYNAMIC_ROMAN_SYNONYMS.get(lower) || ROMAN_QUESTION_AND_LEGAL_MAP[lower];
      if (direct) {
        return direct;
      }
      for (const suf of ['lai', 'bata', 'ko', 'ma', 'ka', 'ki', 'le']) {
        if (lower.length > suf.length + 2 && lower.endsWith(suf)) {
          const stem = lower.slice(0, -suf.length);
          const mappedStem = DYNAMIC_ROMAN_SYNONYMS.get(stem) || ROMAN_QUESTION_AND_LEGAL_MAP[stem];
          if (mappedStem) {
            const mappedSuf =
              DYNAMIC_ROMAN_SYNONYMS.get(suf) || ROMAN_QUESTION_AND_LEGAL_MAP[suf] || '';
            return `${mappedStem} ${mappedSuf}`.trim();
          }
        }
      }
      return part;
    })
    .join('');
}

const INTENT_AND_FILLER_TOKENS = new Set([
  'अर्थ',
  'परिभाषा',
  'भनेको',
  'भन्ने',
  'भन्नाले',
  'भनिन्छ',
  'मतलब',
  'अभिप्राय',
  'स्पष्टीकरण',
  'व्याख्या',
  'के',
  'केलाई',
  'को',
  'का',
  'की',
  'मा',
  'बाट',
  'ले',
  'लाई',
  'लागि',
  'र',
  'तथा',
  'वा',
  'अथवा',
  'हो',
  'हुन्',
  'छ',
  'छन्',
  'हुन्छ',
  'हुनेछ',
  'गरिन्छ',
  'गर्ने',
  'गर्न',
  'गरेमा',
  'पाइन्छ',
  'पाउँछ',
  'मिल्छ',
  'कुन',
  'कहाँ',
  'कति',
  'कसरी',
  'कहिले',
  'किन',
  'कसले',
  'कसलाई',
  'यो',
  'त्यो',
  'दफा',
  'धारा',
  'नियम',
  'उपदफा',
  'उपधारा',
  'उपनियम',
  'खण्ड',
  'अनुसूची',
  'ऐन',
  'नियमावली',
  'निर्देशिका',
  'कार्यविधि',
  'मापदण्ड',
  'संविधान',
  'अध्यादेश',
  'आदेश',
  'संहिता',
  'सम्बन्धी',
  'सम्बन्धि',
  'अनुसार',
  'अन्तर्गत',
  'भित्र',
  'बारे',
  'बारेमा',
  'व्यवस्था',
  'प्रावधान',
  'जानकारी',
  'विवरण',
  'सारांश',
  'खोल',
  'खोल्नु',
  'खोल्नुहोस्',
  'पढ',
  'पढेर',
  'सुनाऊ',
  'सुनाउनुहोस्',
  'भन',
  'भन्ने',
  'भने',
  'भए',
  'भएको',
  'गरेको',
  'दिएको',
  'लिएको',
  'पाउने',
  'गराउने',
  'हुने',
  'लिने',
  'दिने',
  'भन्नुहोस्',
  'बताऊ',
  'बताउनुहोस्',
  'खोज',
  'खोज्नुहोस्',
  'देखाऊ',
  'हेर्नुहोस्',
  'हेरौँ',
  'छैन',
  'कुनै',
  'धेरै',
  'सबै',
  'मात्र',
  'यस्तो',
  'कस्तो',
  'अनि',
  'प्रक्रिया',
  'वितरण',
  'बाँड्ने',
  'सजाय',
  'दण्ड',
  'जरिवाना',
  'कैद',
  'म्याद',
  'हदम्याद',
  'अधिकार',
  'कर्तव्य',
  'what',
  'is',
  'are',
  'the',
  'a',
  'an',
  'of',
  'for',
  'in',
  'on',
  'to',
  'how',
  'who',
  'which',
  'when',
  'where',
  'define',
  'definition',
  'meaning',
]);

function stripDevaPostposition(tok: string): string {
  if (!tok || tok.length <= 3) return tok;
  if (/(?:लाई|बाट|सँग|संग)$/.test(tok) && tok.length > 5 && tok[tok.length - 4] !== '\u094D') {
    return tok.slice(0, -3);
  }
  if (/(?:को|का|की|मा|ले)$/.test(tok) && tok.length > 4 && tok[tok.length - 3] !== '\u094D') {
    return tok.slice(0, -2);
  }
  return tok;
}

/**
 * Classifies what the user is genuinely asking for (definition vs process/purja vs criteria
 * vs penalty vs limit/deadline vs authority vs explicit section vs specific updafa) and
 * isolates the clean subject tokens (e.g. "भूमिहीन सुकुम्बासी") so both search and spoken
 * clause extraction hit the exact answer cleanly.
 */
export function analyzeLegalQueryIntent(
  rawQuery: string,
  options?: { hasExplicitSection?: boolean; wantsOpenVerb?: boolean }
): AnalyzedLegalQuery {
  const raw = (rawQuery || '').trim();
  const withDigits = nepaliWordsToDigits(transliterateRomanQuestionTokens(raw));
  const transliterated = withDigits.replace(/\s+/g, ' ').trim();
  const normLower = toAsciiDigits(transliterated).toLowerCase();

  const updafaMatch = normLower.match(
    /(?:उपदफा|उपधारा|उपनियम)\s*(?:नं\.?|नम्बर|न\.?)?\s*\(?\s*(\d{1,3}[क-ह]?)\s*\)?/u
  );
  const requestedUpdafaNum = updafaMatch?.[1] || '';

  const isDefinition =
    /(?:अर्थ|परिभाषा|भनेको|भन्नाले|केलाई\s*भनिन्छ|कसलाई\s*भनिन्छ|स्पष्टीकरण|मतलब|अभिप्राय|meaning|definition|define|what\s+is|who\s+is)/iu.test(
      normLower
    );

  const isProcessPurja =
    /(?:पुर्जा|लालपुर्जा|वितरण|बाँड|प्रक्रिया|दर्ता|निवेदन|आवेदन|छानबिन|नापजाँच|उपलब्ध\s*गरा|कसरी|प्रमाणीकरण|process|apply|how\s+to)/iu.test(
      normLower
    );

  const isEligibility =
    /(?:मापदण्ड|आधार|पात्रता|योग्यता|पहिचान|प्रमाणीकरण|शर्त|सर्त|कसले\s*पाउँछ|को\s*पाउँछ|eligibility|criteria)/iu.test(
      normLower
    );

  const isPenalty =
    /(?:सजाय|दण्ड|कैद|जरिवाना|हर्जाना|असुल|punishment|penalty|fine|jail)/iu.test(normLower);

  const isLimitTime =
    /(?:कति|हदबन्दी|क्षेत्रफल|सीमा|म्याद|हदम्याद|रोपनी|बिघा|कठ्ठा|deadline|limit)/iu.test(normLower);

  const isAuthority =
    /(?:कसले|कुन\s*निकाय|समिति|आयोग|अधिकारी|काम[\s,]*कर्तव्य|अधिकार|जिम्मेवारी|authority|duty)/iu.test(
      normLower
    );

  let intent: LegalQueryIntentType = 'general';
  if (isDefinition) {
    intent = 'definition';
  } else if (isPenalty) {
    intent = 'penalty';
  } else if (isProcessPurja) {
    intent = 'process_purja';
  } else if (isEligibility) {
    intent = 'eligibility_criteria';
  } else if (isLimitTime) {
    intent = 'limit_time';
  } else if (isAuthority) {
    intent = 'authority';
  } else if (options?.hasExplicitSection && !requestedUpdafaNum) {
    intent = 'explicit_section';
  }

  const focusMap: Record<LegalQueryIntentType, string[]> = {
    definition: ['परिभाषा', 'भन्नाले', 'स्पष्टीकरण', 'अर्थ'],
    process_purja: ['पुर्जा', 'वितरण', 'उपलब्ध', 'दर्ता', 'प्रक्रिया', 'नापनक्सा', 'सिफारिस'],
    eligibility_criteria: ['मापदण्ड', 'आधार', 'पहिचान', 'प्रमाणीकरण', 'योग्यता'],
    penalty: ['सजाय', 'दण्ड', 'जरिवाना', 'कैद'],
    limit_time: ['हदबन्दी', 'क्षेत्रफल', 'सीमा', 'म्याद', 'हदम्याद', 'रोपनी', 'बिघा'],
    authority: ['समिति', 'आयोग', 'अधिकारी', 'कर्तव्य', 'अधिकार'],
    explicit_section: [],
    general: [],
  };

  // Extract core subject tokens cleanly without intent/question words
  const cleanedForTokens = normLower
    .replace(/[()[\]{}.,।:;ः'"`\-–—/?!|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const subjectTokens: string[] = [];
  for (const rawTok of cleanedForTokens.split(' ')) {
    const cleanTok = rawTok.trim();
    if (!cleanTok || cleanTok.length < 2) continue;
    if (INTENT_AND_FILLER_TOKENS.has(cleanTok)) continue;
    const stripped = stripDevaPostposition(cleanTok);
    if (!stripped || stripped.length < 2) continue;
    if (/^\d+[क-ह]?$/.test(stripped)) continue;
    if (INTENT_AND_FILLER_TOKENS.has(stripped)) continue;
    if (!subjectTokens.includes(stripped)) {
      subjectTokens.push(stripped);
    }
  }

  const hasQuestionSyntax =
    /[?？]/.test(raw) ||
    /(?:अर्थ|परिभाषा|भनेको|भन्नाले|कसरी|कति|कसले|कहाँ|कुन|सजाय|प्रक्रिया|मापदण्ड|के\s*हो|के\s*छ|के\s*हुन्छ|meaning|definition|how|what|why|when)/iu.test(
      normLower
    );

  const isTargetedQuestion =
    Boolean(requestedUpdafaNum) ||
    (intent !== 'explicit_section' &&
      !options?.hasExplicitSection &&
      !options?.wantsOpenVerb &&
      (intent !== 'general' || hasQuestionSyntax || raw.split(/\s+/).length >= 3));

  return {
    rawQuery: raw,
    transliteratedQuery: transliterated,
    intent,
    requestedUpdafaNum,
    intentFocusKeywords: focusMap[intent] || [],
    subjectTokens,
    subjectPhrase: subjectTokens.join(' '),
    isTargetedQuestion,
  };
}
