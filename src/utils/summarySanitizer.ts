import type {
  DafaSummaryItem,
  DocumentSummary,
  LegalRow,
  PdfSummaryResult,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
  UpdafaSummaryItem,
} from '../types.js';
import {
  buildDafaSummaryDocId,
  buildPdfSummaryDocId,
  normalizeSectionLookupKey,
} from '../utils/summaryDocIds.js';
import { canonicalPdfKey } from './urlUtils.js';

const DEV_CHAR_CLASS = '\\u0900-\\u097F';

const SANITIZE_TEXT_CACHE = new Map<string, string>();
const MAX_SANITIZE_TEXT_CACHE = 8000;

/**
 * Strips leaked Gemini thought traces, English meta-notes, raw JSON fragments,
 * PUA glyph artifacts, and truncated garbage from a single Nepali summary string.
 */
export function sanitizeNepaliSummaryText(raw: string | undefined | null): string {
  if (!raw) return '';
  const rawStr = String(raw);
  const cached = SANITIZE_TEXT_CACHE.get(rawStr);
  if (cached !== undefined) return cached;
  let s = rawStr
    // Remove Private Use Area glyph artifacts & stray HTML tags
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/<\/?br\s*\/?>/gi, ' ')
    // Remove stray markdown backticks or leading stray punctuation/backticks
    .replace(/^`+\s*/g, '')
    .replace(/`+/g, '');

  // If Gemini wrote "Let me keep it clean: <Nepali>" or "Here is ...:" prefix, strip the English intro
  s = s.replace(/^\s*(?:Let\s+me\s+keep\s+it\s+clean|Here\s+is\s+the\s+clean\s+summary|Clean\s+summary)\s*:\s*/i, '');

  // If Gemini wrote "(Note: removing ...) -> <clean Nepali>", extract the clean Nepali after "->"
  const arrowMatch = s.match(/\(Note:[^)]*\)\s*->\s*([\s\S]+)$/i);
  if (arrowMatch && arrowMatch[1]) {
    const prefix = s
      .slice(0, s.indexOf('(Note:'))
      .replace(/\s*(?:Furthermore|Therefore|However|Actually|Moreover|Additionally)\s*,?\s*[^।]*$/i, '')
      .trim();
    const cleanedTail = arrowMatch[1].trim();
    s = prefix ? `${prefix} ${cleanedTail}` : cleanedTail;
  }

  // Cut off leaked JSON / keyObligations tail (both ASCII and curly quotes, or unquoted keyObligations:)
  const jsonTailIdx = s.search(/[”"']?\s*,?\s*[“"']?keyObligations[”"']?\s*:/i);
  if (jsonTailIdx > 0) {
    s = s.slice(0, jsonTailIdx);
  }
  s = s.replace(/[”"']?\s*,?\s*[“"']?(?:keyObligations|rowIndex|summaryNepali)[”"']?\s*:[\s\S]*$/i, '');

  // Cut off common Gemini English/Nepali self-correction / meta-commentary prefixes or suffixes
  const metaCutPatterns = [
    /(?:^|\n|\s)Wait[—,\-:\s][\s\S]*$/i,
    /(?:^|\n|\s)Let['’]s\s+[\s\S]*$/i,
    /(?:^|\n|\.\s+)Actually[,\s][\s\S]*$/i,
    /(?:^|\n|\.\s+)Note\s*:[\s\S]*$/i,
    /(?:^|\n|\.\s+)However\s*,[\s\S]*$/i,
    /(?:^|\n|\.\s+)Therefore\s*,[\s\S]*$/i,
    /\s*This\s+summary\s+is\s+for\s+educational[\s\S]*$/i,
    /\s*Done\.\s*End\.[\s\S]*$/i,
    /\s*Finish\.[\s\S]*$/i,
    /\s*Section\s+\d+\s+text\s+is\s+not\s+present[\s\S]*$/i,
    /\s*Please\s+provide\s+the\s+pages[\s\S]*$/i,
    /\s*I\s+will\s+summarize[\s\S]*$/i,
    /\s*\[\s*page\b[\s\S]*$/i,
    /\s*\[\s*cite\s*:[\s\S]*$/i,
    /\s*\(यो वाक्य[\s\S]*$/i,
    /\s*Other\s*विवरणमा सुधार\s*:[\s\S]*$/i,
    /\s*धन्यवाद[।.!]?\s*(?:अब\s+यहाँ|यहाँ\s+केही|केही\s+मुख्य)[\s\S]*$/i,
    /\s*(?:अब\s+यहाँ|यहाँ)\s+केही\s+मुख्य\s+(?:दायित्व|बुँदा)[\s\S]*$/i,
    /\s*केही\s+मुख्य\s+बुँदाहरू\s*:[\s\S]*$/i,
    /\s*गल्ती\s+सच्याएर[\s\S]*$/i,
    /\s*तर\s+माथिको\s+अतिरिक्त\s+वाक्य[\s\S]*$/i,
    /\s*माफ\s+गर्नुहोला[^।)]*(?:[।.)]|$)/gi,
    /\s*ल,\s*ठीक\s+छ[^।)]*(?:[।.)]|$)/gi,
    /\s*[\(\[]?\s*[०-९0-9]+\s*[-–]\s*[०-९0-9]+\s*वाक्यमा\s+सीमित\s+गरौं\s*:[\s\S]*$/i,
    /\s*[०-९0-9]+\s+शब्दको\s+सट्टामा\s+यो\s+[०-९0-9\-–]+\s*वाक्यको\s+स्पष्ट\s+सारांश\s+हो[।.]?/gi,
    /\s*(?:यो\s+दफा\s+यतिमा\s+नै\s+सीमित\s+छ|यसरी\s+दुई\s+वाक्यमा\s+नै\s+यसको\s+पूर्ण\s+अर्थ\s+खुल्दछ|कुनै\s+थप\s+व्याख्याको\s+आवश्यकता\s+छैन|यो\s+कानूनी\s+पाठसँग\s+पूर्णतः\s+मेल\s+खान्छ|सबै\s+शब्दहरू\s+मानक\s+नेपाली\s+युनिकोडमा\s+छन्|कुनै\s+अशुद्ध\s+वा\s+अपभ्रंश\s+शब्दहरू\s+छैनन्|यो\s+जानकारी\s+पूर्ण\s+र\s+विश्वसनीय\s+छ|यो\s+नै\s+उत्तम\s+प्रस्तुति\s+हो|[१1][०0][०0]%\s*शुद्ध\s*नेपाली\s*भाषामा\s*जानकारी\s*दिइएको\s*छ)[।.]?/gi,
  ];
  for (const rx of metaCutPatterns) {
    s = s.replace(rx, '');
  }

  // Strip leaked Nepali JSON/meta commentary parentheticals and repeated educational disclaimers
  s = s
    .replace(/\s*\(?गल्तीले\s+आयो[^)]*\)?[।.]?/gi, '')
    .replace(/\s*\(?माफ\s+गर्नुहोला[^)]*\)?[।.]?/gi, '')
    .replace(/\s*\(?ठीक\s+छ[।,]?\s*(?:अब|म)[^)]*\)?[।.]?/gi, '')
    .replace(
      /\s*\(?(?:यो\s+(?:व्यवस्था|जानकारी|विवरण)\s+)?(?:केवल\s+)?(?:शैक्षिक|जानकारीमूलक|सूचनामूलक)[^।)]*(?:सल्लाह\s+होइन|परामर्श\s+होइन|मात्र\s+हो|लागि\s+मात्र)[।.]?\)?[।.]?/gi,
      ''
    )
    .replace(/\s*\(?(?:तर,?\s*यसलाई\s+|यो\s+(?:जानकारी\s+)?)?औपचारिक\s+कानू?नी\s+(?:सल्लाह|परामर्श)\s+होइन[।.]?\)?[।.]?/gi, '')
    .replace(/\s*\(?तर,?\s*यसलाई\s+औपचारिक\s+कानू?नी\s+सल्लाहको\s+रूपमा\s+लिनु\s+हुँदैन[।.]?\)?[।.]?/gi, '')
    .replace(/\s*\(?कानू?नी\s+सल्लाहका\s+लागि\s+अधिवक्तासँग\s+परामर्श\s+लिनुहोला[।.]?\)?[।.]?/gi, '')
    .replace(/\s*\(?मुलुकी\s+देवानी\s+संहिता,\s*२०७४,\s*दफा\s*[^\n)]*\)?[।.]?/gi, '')
    .replace(/\s*तपाईंको\s+सन्दर्भ\s+र\s+उद्देश्यका\s+लागि\s+मात्र[^।]*होइन[।.]?/gi, '')
    .replace(/\s*\(?(?:यो\s+जानकारी\s+)?कानू?नी\s+सल्लाहको\s+रूपमा\s+नलिनुहोला[।.]?\)?[।.]?/gi, '')
    .replace(/\s*\(प्रत्येक\s+उपखण्डमा\s+विस्तृत[^)]*$/gi, '');

  // Remove leaked thought prose in Nepali like "` भयो नि! ओहो, म thought भित्रै छु..."
  if (/thought\s*भित्रै|thought\s*बन्द/i.test(s)) {
    const devStart = s.search(/यस\s+(?:धारा|दफा|नियम)|संविधानको|प्रस्तुत\s+(?:धारा|दफा)|दफा\s+[०-९0-9]+|धारा\s+[०-९0-9]+/);
    if (devStart > 0) {
      s = s.slice(devStart);
    } else {
      return '';
    }
  }

  // Normalize accidental code-switched words & strip inline English sentences
  s = s
    .replace(/\bOther\s+कार्यहरू/g, 'अन्य कार्यहरू')
    .replace(/\blist\s+गरिएका/g, 'सूचीकृत गरिएका')
    .replace(/\bAlso\s*,?\s*/gi, 'साथै ')
    .replace(/\b(?:Furthermore|Moreover|Additionally|Therefore|However|Actually|Note)\b\s*,?\s*/gi, '')
    .replace(/\s+\b(?:Wait|Note|Thought|Thinking|Actually|However|Okay|Done|End|Finish|Final|Output|Summary|JSON)\b[:.,—\-\s]*$/gi, '')
    .replace(/\s*\[\s*[०-९0-9]+\s*words?[^\]]*\]/gi, '')
    .replace(/\s*\[\s*\d+\s*[-–]\s*\d+\s*\]\s*$/g, '')
    // Remove full English sentences inside/after Nepali text
    .replace(/(?:^|(?<=[।.?!]\s*))[A-Z][A-Za-z0-9\s,;:'"()\-–/]{12,}[।.]/g, '')
    .replace(/।\s*[A-Za-z][A-Za-z0-9\s,;:'"()\-–./!?]{8,}$/g, '।')
    // Remove isolated English parenthetical notes
    .replace(/\(\s*(?:Note|Wait|See|e\.g\.|i\.e\.|Schedule|Section|Article|Page|pages?)[^)]*\)/gi, '')
    .replace(/\(\s*Schedule\s*\)/gi, '')
    // Collapse double dandas & normalize horizontal spaces while keeping line breaks for updafa bullets
    .replace(/।{2,}/g, '।')
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Fix trailing broken opening/closing punctuation or quotes (only strip unbalanced outer parens)
  s = s.replace(/^[,;:\-–\s"“”'()]+/, '').replace(/[,\s"“”'(]+$/, '').trim();
  const openCount = (s.match(/\(/g) || []).length;
  const closeCount = (s.match(/\)/g) || []).length;
  if (closeCount > openCount) {
    s = s.replace(/([।.?!])\s*\)+$/g, '$1').trim();
  } else if (openCount > closeCount) {
    // Walk to find the first still-unclosed '(' index via stack
    const openStack: number[] = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') openStack.push(i);
      else if (s[i] === ')' && openStack.length > 0) openStack.pop();
    }
    const unclosedIdx = openStack[openStack.length - 1] ?? -1;
    if (unclosedIdx >= 0 && unclosedIdx > s.length * 0.45) {
      const tail = s.slice(unclosedIdx + 1).trim();
      if (/^(?:दफा|धारा|नोट|संक्षिप्त|सङ्क्षेप|[०-९0-9]+[-–][०-९0-9]+\s*वाक्य)/.test(tail) || tail.includes('?')) {
        s = s.slice(0, unclosedIdx).trim();
      } else {
        s = `${s.slice(0, unclosedIdx)}${tail}`.trim();
      }
    }
  }

  // Always deduplicate repeated sentences (any count) and collapse repetitive boilerplate tails
  const sentences = s
    .split(/(?<=।)\s+/)
    .map(p => p.trim())
    .filter(Boolean);
  if (sentences.length > 1) {
    const unique: string[] = [];
    const seenNorm = new Set<string>();
    for (const sent of sentences) {
      if (
        /^(?:यो नै दफा .* को|यसमा अन्य कुनै उपदफा|यही नै .* को अन्तिम|संक्षेपमा, यस दफा)/.test(sent) &&
        unique.length >= 2
      ) {
        continue;
      }
      const norm = sent.replace(/[।.\s()"'“”]+/g, '');
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      unique.push(sent);
      if (unique.length >= 16) break;
    }
    s = s.includes('\n') ? unique.join('\n') : unique.join(' ');
  }

  // Collapse repeated ending punctuation like ।।”, । -> ।
  s = s.replace(/[।,\s"“”']+$/g, match => (/[।]/.test(match) ? '।' : '')).trim();

  // Ensure proper ending punctuation only on single-line prose (preserve bulleted multiline summaries)
  if (s && !s.includes('\n') && !/[।.?!)]$/.test(s)) {
    const lastStop = Math.max(s.lastIndexOf('।'), s.lastIndexOf('.'));
    if (lastStop > s.length * 0.65) {
      s = s.slice(0, lastStop + 1).trim();
    }
  }

  if (SANITIZE_TEXT_CACHE.size >= MAX_SANITIZE_TEXT_CACHE) {
    SANITIZE_TEXT_CACHE.clear();
  }
  SANITIZE_TEXT_CACHE.set(rawStr, s);
  return s;
}

export function sanitizeObligationsList(items: string[] | undefined | null): string[] {
  if (!Array.isArray(items)) return [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const rawStr = String(item || '');
    if (/(?:rowIndex|summaryNepali|keyObligations)/i.test(rawStr)) continue;
    const clean = sanitizeNepaliSummaryText(rawStr);
    const norm = clean.replace(/[।.\s()"'“”]+/g, '');
    if (clean && clean.length >= 4 && !hasDisallowedEnglishLeak(clean) && !seen.has(norm)) {
      seen.add(norm);
      cleaned.push(clean);
    }
  }
  return cleaned;
}

const ALLOWED_LEGAL_LATIN = new Set([
  'pdf', 'uav', 'gps', 'gis', 'orthophoto', 'dem', 'dtm', 'gcp', 'rtk', 'dgps',
  'dna', 'fir', 'sms', 'otp', 'vat', 'pan', 'it', 'ai', 'url', 'id', 'uid',
  'qr', 'pin', 'bs', 'ad', 'km', 'sq', 'ha', 'mm', 'cm', 'rs', 'npr', 'usd',
  'no', 'vs', 'etc', 'ltd', 'pvt', 'inc', 'act', 'sop', 'mis', 'lrmis', 'dlis',
  'pam', 'cad', 'utm', 'iso', 'ngo', 'ingo', 'un', 'eu', 'nrn', 'vdc', 'app',
  'api', 'json', 'email', 'online', 'offline', 'digital', 'portal', 'website',
  'bank', 'atm', 'kyc', 'tin', 'cit', 'nic', 'sim', 'form', 'file', 'code',
  'data', 'software', 'server', 'ii', 'iii', 'iv', 'vi', 'vii', 'viii', 'ix',
]);

/**
 * Checks whether Nepali text contains leaked AI English thought-traces / prose
 * or is predominantly untranslated English, while allowing standard acronyms & terms.
 */
export function hasDisallowedEnglishLeak(text: string): boolean {
  if (!text) return false;
  if (
    /\b(?:let\s+me|let['’]s|i\s+will|i\s+cannot|please\s+provide|here\s+is\s+the|not\s+present\s+in|according\s+to\s+the\s+text|cannot\s+be\s+summarized|thinking\s+process|as\s+an\s+ai)\b/i.test(
      text
    )
  ) {
    return true;
  }
  // 4+ consecutive Latin words of 3+ letters indicates an untranslated English sentence leak
  if (/\b[A-Za-z]{3,}(?:\s+[A-Za-z]{2,}){3,}\b/.test(text)) {
    const matches = text.match(/\b[A-Za-z]{3,}(?:\s+[A-Za-z]{2,}){3,}\b/g) || [];
    const hasNonAcronymSentence = matches.some(phrase =>
      phrase.split(/\s+/).some(w => !ALLOWED_LEGAL_LATIN.has(w.toLowerCase()))
    );
    if (hasNonAcronymSentence) return true;
  }

  const words = text.match(/[A-Za-z]{2,}/g) || [];
  if (words.length === 0) return false;
  const disallowed = words.filter(w => !ALLOWED_LEGAL_LATIN.has(w.toLowerCase()));
  if (disallowed.length === 0) return false;

  const devCount = (text.match(new RegExp(`[${DEV_CHAR_CLASS}]`, 'g')) || []).length;
  const latinChars = disallowed.join('').length;
  // Allow occasional English terms/names inside genuine Devanagari Nepali text
  if (devCount >= 12 && latinChars < devCount * 0.35 && disallowed.length <= 8) {
    return false;
  }
  return true;
}

export function isPlaceholderDafaSummary(summaryNepali: string | undefined | null): boolean {
  const s = (summaryNepali || '').trim();
  if (!s || s.length < 15) return true;
  if (/सम्बन्धी कानूनी व्यवस्था[।.]?$/.test(s)) return true;
  if (/^सारांश उपलब्ध छ[।.]?$/.test(s)) return true;
  return false;
}

export function isWatermarkOrRefusalText(text: string | undefined | null): boolean {
  const s = (text || '').trim();
  if (!s) return true;
  return /वाटरमार्क|उपलब्ध नभएकाले|उपलब्ध सामग्रीमा समावेश छैन|शीर्षकअनुसारको (?:विषय|विवरण) मात्र अभिलेख गरिएको छ|सारांश तयार गर्न सकिएन|सारांश प्रस्तुत गर्न सम्भव भएन|स्पष्ट पाठ भएको पीडीएफ|मूल पाठ सहितको पृष्ठ|पाठ संलग्न (?:PDF\s+)?सामग्रीमा उपलब्ध छैन|सारांश दिन सकिँदैन|विस्तृत पाठ समावेश छैन|मूल पाठ उपलब्ध छैन|समावेश छैनन्; त्यसैले|not present in the provided|cannot be summarized|blank with only a watermark/i.test(
    s
  );
}

export function hasCorruptedCmapArtifacts(text: string | undefined | null): boolean {
  const s = text || '';
  if (!s) return false;
  if (/[\uE000-\uF8FF]/.test(s)) return true;
  const matches = s.match(
    /र््|मम[मत]|िो\b|िुने|ाः|ठदनु|संविता|प्रारत्तम्|प्रारजम्भ|व्यिस्था|साियज|र्ुद्ध|अन्तर्यत|सन्िुलन|पीमडत|बमोत्तजम|सम्बत्तन्धत|आियक|लामग|िािािरण|िमतपूमत|िराई/g
  );
  return (matches?.length || 0) >= 2;
}

/**
 * Returns true if a PDF extraction sample likely came from a corrupted ToUnicode CMap font
 * (looks like Devanagari Unicode range, but characters are scrambled).
 */
export function hasCorruptedPdfCmap(sampleText: string): boolean {
  if (!sampleText) return false;
  if ((sampleText.match(/[\uE000-\uF8FF]/g) || []).length >= 6) return true;
  const matches = sampleText.match(
    /र््|मम[मत]|िो\b|िुने|ाः|ठदनु|संविता|प्रारत्तम्|प्रारजम्भ|व्यिस्था|साियज|र्ुद्ध|अन्तर्यत|सन्िुलन|पीमडत|बमोत्तजम|सम्बत्तन्धत|आियक|लामग|िािािरण|िमतपूमत|िराई|सिस्या|दमित|मनर्देशशका|समिमत|गने\b|िएको\b/g
  );
  return (matches?.length || 0) >= 4;
}

const DIRTY_DAFA_CACHE = new WeakMap<object, boolean>();

/**
 * Evaluates a stored Dafa record for quality. Any record failing this check
 * should be regenerated or repaired before display/cache acceptance.
 */
export function isDirtyOrIncompleteDafaRecord(
  record: Pick<StoredDafaSummaryRecord, 'summaryNepali' | 'keyObligations'> | undefined | null
): boolean {
  if (!record) return true;
  const cached = DIRTY_DAFA_CACHE.get(record as object);
  if (cached !== undefined) return cached;
  const summary = (record.summaryNepali || '').trim();
  const full = `${summary} ${(record.keyObligations || []).join(' ')}`.trim();

  if (isPlaceholderDafaSummary(summary)) return true;
  if (isWatermarkOrRefusalText(full)) return true;
  if (hasCorruptedCmapArtifacts(full)) return true;
  if (hasDisallowedEnglishLeak(full)) return true;
  if (
    /(?:thought\s*भित्रै|thought\s*बन्द|Note:|Wait[—,\s]|Let['’]s|Actually,|keyObligations|Done\.|Finish\.|नोट\s*:\s*(?:त्रुटि|सच्या|माफ|अपूर्ण)|गल्ती\s+सच्याएर|गल्तीले\s+आयो|माफ\s+गर्नुहोला|संक्षिप्त\s+र\s+सटीक\s+रूप|वाक्यमा\s+सीमित\s+गरौं|शब्दको\s+सट्टामा|मानक\s+नेपाली\s+युनिकोडमा\s+छन्|[१1][०0][०0]%\s*शुद्ध\s*नेपाली\s*भाषामा\s*जानकारी\s*दिइएको\s*छ|औपचारिक\s+कानू?नी\s+(?:सल्लाह|परामर्श)\s+होइन|सल्लाहको\s+रूपमा\s+(?:नलिनुहोला|लिनु\s+हुँदैन)|शैक्षिक\s+तथा\s+(?:सूचनामूलक|सचेतनामूलक)|शैक्षिक\s+र\s+(?:सूचनात्मक|जानकारीमूलक)|जानकारीमूलक\s+उद्देश्यका\s+लागि\s+मात्र\s+हो)/i.test(
      full
    )
  ) {
    return true;
  }
  if (/।{2,}/.test(summary)) return true;
  const sents = summary
    .split(/(?<=।)\s+/)
    .map(p => p.replace(/[।.\s()"'“”]+/g, '').trim())
    .filter(p => p.length > 10);
  if (sents.length > 1 && new Set(sents).size < sents.length) {
    DIRTY_DAFA_CACHE.set(record as object, true);
    return true;
  }

  const devCount = (summary.match(new RegExp(`[${DEV_CHAR_CLASS}]`, 'g')) || []).length;
  const isDirty = devCount < 10;
  DIRTY_DAFA_CACHE.set(record as object, isDirty);
  return isDirty;
}

const DIRTY_PDF_CACHE = new WeakMap<object, boolean>();

export function isDirtyOrIncompletePdfRecord(
  record: Pick<
    StoredPdfSummaryRecord,
    'language' | 'overview' | 'keyPoints' | 'importantSections' | 'complianceAndDeadlines'
  > | undefined | null
): boolean {
  if (!record) return true;
  const cached = DIRTY_PDF_CACHE.get(record as object);
  if (cached !== undefined) return cached;
  if (!record.overview || record.overview.trim().length < 80) {
    DIRTY_PDF_CACHE.set(record as object, true);
    return true;
  }
  if ((record.keyPoints || []).length === 0 || (record.importantSections || []).length === 0) {
    DIRTY_PDF_CACHE.set(record as object, true);
    return true;
  }
  if (record.language === 'ne') {
    const joined = [
      record.overview,
      ...(record.keyPoints || []),
      ...(record.complianceAndDeadlines || []),
      ...(record.importantSections || []).map(s => `${s.reference} ${s.title} ${s.summary}`),
    ].join(' ');
    if (hasCorruptedCmapArtifacts(joined) || hasDisallowedEnglishLeak(joined)) {
      DIRTY_PDF_CACHE.set(record as object, true);
      return true;
    }
  }
  DIRTY_PDF_CACHE.set(record as object, false);
  return false;
}

export function sanitizeUpdafaItemsList(
  items: UpdafaSummaryItem[] | undefined | null
): UpdafaSummaryItem[] {
  if (!Array.isArray(items)) return [];
  const cleaned: UpdafaSummaryItem[] = [];
  const seen = new Set<string>();
  for (const rawAny of items) {
    if (!rawAny || typeof rawAny !== 'object') continue;
    const raw = rawAny as any;
    const rawLabel = String(raw.label || raw.subclause || raw.updafa || raw.id || '').trim();
    const label =
      rawLabel
        .replace(/[\uE000-\uF8FF]/g, '')
        .replace(/<\/?br\s*\/?>/gi, ' ')
        .replace(/[।.\s]+$/g, '')
        .trim() || rawLabel;
    const rawTitle = raw.title || raw.heading || raw.topic;
    const title = rawTitle ? sanitizeNepaliSummaryText(String(rawTitle)) : undefined;
    const summaryNepali = sanitizeNepaliSummaryText(
      String(raw.summaryNepali || raw.summary_ne || raw.summary || raw.text || '')
    );
    const obligations = sanitizeObligationsList(
      raw.obligations || raw.keyObligations || raw.key_obligations
    );
    if (!summaryNepali || summaryNepali.length < 6) continue;
    const norm = `${label}||${summaryNepali}`.replace(/[।.\s()"'“”]+/g, '');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push({
      label: label || `उपदफा ${cleaned.length + 1}`,
      ...(title ? { title } : {}),
      summaryNepali,
      ...(obligations.length > 0 ? { obligations } : {}),
    });
    if (cleaned.length >= 80) break;
  }
  return cleaned;
}

const CLEAN_UPDAFA_CACHE = new WeakMap<object, boolean>();

export function hasCleanUpdafaSummary(
  record: Pick<StoredDafaSummaryRecord, 'updafaSummary' | 'updafaItems'> | undefined | null
): boolean {
  if (!record) return false;
  const cached = CLEAN_UPDAFA_CACHE.get(record as object);
  if (cached !== undefined) return cached;

  const items = Array.isArray(record.updafaItems) ? record.updafaItems : [];
  const cleanItems = items.filter(it => {
    const s = sanitizeNepaliSummaryText(it?.summaryNepali || '');
    if (!s || s.length < 8) return false;
    if (isWatermarkOrRefusalText(s) || hasCorruptedCmapArtifacts(s) || hasDisallowedEnglishLeak(s)) {
      return false;
    }
    const devCount = (s.match(new RegExp(`[${DEV_CHAR_CLASS}]`, 'g')) || []).length;
    return devCount >= 5;
  });
  if (cleanItems.length > 0) {
    CLEAN_UPDAFA_CACHE.set(record as object, true);
    return true;
  }

  const updafaSummary = sanitizeNepaliSummaryText(record.updafaSummary || '');
  if (!updafaSummary || updafaSummary.length < 15) {
    CLEAN_UPDAFA_CACHE.set(record as object, false);
    return false;
  }
  if (
    isWatermarkOrRefusalText(updafaSummary) ||
    hasCorruptedCmapArtifacts(updafaSummary) ||
    hasDisallowedEnglishLeak(updafaSummary)
  ) {
    CLEAN_UPDAFA_CACHE.set(record as object, false);
    return false;
  }
  const devCount = (updafaSummary.match(new RegExp(`[${DEV_CHAR_CLASS}]`, 'g')) || []).length;
  const ok = devCount >= 10;
  CLEAN_UPDAFA_CACHE.set(record as object, ok);
  return ok;
}

const SANITIZE_DAFA_ITEM_CACHE = new WeakMap<object, any>();

export function sanitizeDafaSummaryItem<T extends DafaSummaryItem>(item: T): T {
  if (item && typeof item === 'object') {
    const cached = SANITIZE_DAFA_ITEM_CACHE.get(item as object);
    if (cached) return cached as T;
  }
  const sanitizedUpdafaSummary = item.updafaSummary
    ? sanitizeNepaliSummaryText(item.updafaSummary)
    : undefined;
  const sanitizedUpdafaItems = Array.isArray(item.updafaItems)
    ? sanitizeUpdafaItemsList(item.updafaItems)
    : undefined;
  let cleanSummaryNepali = sanitizeNepaliSummaryText(item.summaryNepali);
  if (
    (!cleanSummaryNepali || isPlaceholderDafaSummary(cleanSummaryNepali)) &&
    sanitizedUpdafaSummary &&
    sanitizedUpdafaSummary.length >= 15 &&
    !isWatermarkOrRefusalText(sanitizedUpdafaSummary) &&
    !hasDisallowedEnglishLeak(sanitizedUpdafaSummary)
  ) {
    cleanSummaryNepali = sanitizedUpdafaSummary;
  }
  const out = {
    ...item,
    summaryNepali: cleanSummaryNepali,
    keyObligations: sanitizeObligationsList(item.keyObligations),
    ...(sanitizedUpdafaSummary !== undefined ? { updafaSummary: sanitizedUpdafaSummary } : {}),
    ...(sanitizedUpdafaItems !== undefined ? { updafaItems: sanitizedUpdafaItems } : {}),
  };
  if (item && typeof item === 'object') {
    SANITIZE_DAFA_ITEM_CACHE.set(item as object, out);
  }
  return out;
}

export function sanitizePdfSummaryResult(
  result: PdfSummaryResult,
  language: string
): PdfSummaryResult {
  if (language === 'en') return result;
  return {
    ...result,
    documentTitle: sanitizeNepaliSummaryText(result.documentTitle) || result.documentTitle,
    overview: sanitizeNepaliSummaryText(result.overview) || result.overview,
    keyPoints: (result.keyPoints || [])
      .map(p => sanitizeNepaliSummaryText(p))
      .filter(Boolean),
    importantSections: (result.importantSections || []).map(sec => ({
      ...sec,
      reference: sanitizeNepaliSummaryText(sec.reference) || sec.reference,
      title: sanitizeNepaliSummaryText(sec.title) || sec.title,
      summary: sanitizeNepaliSummaryText(sec.summary) || sec.summary,
    })),
    complianceAndDeadlines: (result.complianceAndDeadlines || [])
      .map(c => sanitizeNepaliSummaryText(c))
      .filter(Boolean),
    schedulesOverview: (result.schedulesOverview || [])
      .map(s => sanitizeNepaliSummaryText(s))
      .filter(Boolean),
    customAnswer: result.customAnswer
      ? sanitizeNepaliSummaryText(result.customAnswer) || result.customAnswer
      : '',
  };
}

export function mergePdfSummariesWithRepairs(
  firestorePdfs: StoredPdfSummaryRecord[],
  repairedPdfs: StoredPdfSummaryRecord[]
): StoredPdfSummaryRecord[] {
  const map = new Map<string, StoredPdfSummaryRecord>();
  for (const rec of firestorePdfs) {
    const cleaned = {
      ...rec,
      ...sanitizePdfSummaryResult(rec, rec.language || 'ne'),
    };
    map.set(rec.docId, cleaned);
  }
  for (const rep of repairedPdfs) {
    const existing = map.get(rep.docId);
    if (!existing || isDirtyOrIncompletePdfRecord(existing)) {
      map.set(rep.docId, {
        ...rep,
        ...sanitizePdfSummaryResult(rep, rep.language || 'ne'),
      });
    }
  }
  return Array.from(map.values());
}

export function mergeDafaSummariesWithRepairs(
  firestoreDafas: StoredDafaSummaryRecord[],
  repairedDafas: StoredDafaSummaryRecord[]
): StoredDafaSummaryRecord[] {
  const map = new Map<string, StoredDafaSummaryRecord>();
  for (const rec of firestoreDafas) {
    const cleaned = sanitizeDafaSummaryItem(rec);
    map.set(rec.docId, {
      ...rec,
      ...cleaned,
    });
  }
  for (const rep of repairedDafas) {
    const existing = map.get(rep.docId);
    const cleanedRep = sanitizeDafaSummaryItem(rep);
    if (!existing || isDirtyOrIncompleteDafaRecord(existing)) {
      map.set(rep.docId, {
        ...rep,
        ...cleanedRep,
        updafaSummary: cleanedRep.updafaSummary || existing?.updafaSummary || '',
        updafaItems:
          cleanedRep.updafaItems && cleanedRep.updafaItems.length > 0
            ? cleanedRep.updafaItems
            : existing?.updafaItems || [],
      });
    } else if (!hasCleanUpdafaSummary(existing) && hasCleanUpdafaSummary(cleanedRep)) {
      const derivedSummary =
        existing.summaryNepali && !isPlaceholderDafaSummary(existing.summaryNepali)
          ? existing.summaryNepali
          : cleanedRep.summaryNepali || cleanedRep.updafaSummary || existing.summaryNepali || '';
      map.set(rep.docId, {
        ...existing,
        summaryNepali: derivedSummary,
        updafaSummary: cleanedRep.updafaSummary || existing.updafaSummary || '',
        updafaItems:
          cleanedRep.updafaItems && cleanedRep.updafaItems.length > 0
            ? cleanedRep.updafaItems
            : existing.updafaItems || [],
      });
    }
  }
  return Array.from(map.values());
}

export function computePendingFirestoreSyncRecords(
  rawFirestorePdfs: StoredPdfSummaryRecord[],
  rawFirestoreDafas: StoredDafaSummaryRecord[],
  repairedPdfs: StoredPdfSummaryRecord[],
  repairedDafas: StoredDafaSummaryRecord[]
): {
  pdfsToSync: StoredPdfSummaryRecord[];
  dafasToSync: StoredDafaSummaryRecord[];
} {
  const fsPdfMap = new Map(rawFirestorePdfs.map(p => [p.docId, p]));
  const pdfsToSync: StoredPdfSummaryRecord[] = [];
  for (const rep of repairedPdfs) {
    if (isDirtyOrIncompletePdfRecord(rep)) continue;
    const fsRec = fsPdfMap.get(rep.docId);
    if (!fsRec || isDirtyOrIncompletePdfRecord(fsRec)) {
      pdfsToSync.push(rep);
    }
  }

  const fsDafaMap = new Map(rawFirestoreDafas.map(d => [d.docId, d]));
  const seenDafaIds = new Set<string>();
  const dafasToSync: StoredDafaSummaryRecord[] = [];

  for (const rep of repairedDafas) {
    if (isDirtyOrIncompleteDafaRecord(rep) && !hasCleanUpdafaSummary(rep)) continue;
    const fsRec = fsDafaMap.get(rep.docId);
    if (
      !fsRec ||
      (isDirtyOrIncompleteDafaRecord(fsRec) && !hasCleanUpdafaSummary(fsRec)) ||
      (!hasCleanUpdafaSummary(fsRec) && hasCleanUpdafaSummary(rep))
    ) {
      dafasToSync.push(rep);
      seenDafaIds.add(rep.docId);
    }
  }

  for (const fsRec of rawFirestoreDafas) {
    if (seenDafaIds.has(fsRec.docId)) continue;
    if (isDirtyOrIncompleteDafaRecord(fsRec)) {
      const san = sanitizeDafaSummaryItem(fsRec);
      if (!isDirtyOrIncompleteDafaRecord(san) && san.summaryNepali !== fsRec.summaryNepali) {
        dafasToSync.push({ ...fsRec, ...san });
        seenDafaIds.add(fsRec.docId);
      }
    }
  }

  return { pdfsToSync, dafasToSync };
}

function canonicalDafaItemMatchKey(
  pdfNameOrPath: string,
  sectionId?: string,
  anusuchiId?: string,
  titlePage?: string,
  anusuchiPrintPage?: string
): string {
  return [
    canonicalPdfKey(pdfNameOrPath),
    (sectionId || '').trim(),
    (anusuchiId || '').trim(),
    (titlePage || '').trim(),
    (anusuchiPrintPage || '').trim(),
  ].join('||');
}

/**
 * Mirrors clean PDF and Dafa summaries across repeated/duplicate PDFs stored
 * in multiple folders (e.g. Folder ९ -> Folder १०/११, Folder १२.x -> Folder २/४/५/११)
 * so every folder displays clean summaries and green completion ticks consistently.
 */
export function mirrorRepeatedDocumentSummaries(
  documents: DocumentSummary[],
  allRows: LegalRow[],
  pdfs: StoredPdfSummaryRecord[],
  dafas: StoredDafaSummaryRecord[]
): {
  pdfs: StoredPdfSummaryRecord[];
  dafas: StoredDafaSummaryRecord[];
  mirroredPdfCount: number;
  mirroredDafaCount: number;
} {
  const pdfMap = new Map<string, StoredPdfSummaryRecord>(pdfs.map(p => [p.docId, p]));
  const cleanPdfByCanonical = new Map<string, StoredPdfSummaryRecord>();
  const cleanPdfByModeLangCanon = new Map<string, StoredPdfSummaryRecord>();

  for (const p of pdfs) {
    if (isDirtyOrIncompletePdfRecord(p)) continue;
    const mode = p.mode || 'executive';
    const lang = p.language || 'ne';
    const cKey = canonicalPdfKey(p.pdfName || p.pdfPath);
    if (!cKey) continue;
    if (mode === 'executive' && lang === 'ne' && !cleanPdfByCanonical.has(cKey)) {
      cleanPdfByCanonical.set(cKey, p);
    }
    const modeLangKey = `${cKey}||${mode}||${lang}`;
    if (!cleanPdfByModeLangCanon.has(modeLangKey)) {
      cleanPdfByModeLangCanon.set(modeLangKey, p);
    }
  }

  let mirroredPdfCount = 0;
  const uniqueDocsByPath = new Map<string, DocumentSummary>();
  for (const d of documents) {
    if (!uniqueDocsByPath.has(d.path)) uniqueDocsByPath.set(d.path, d);
  }

  for (const docItem of uniqueDocsByPath.values()) {
    const cKey = canonicalPdfKey(docItem.filename || docItem.path);
    if (!cKey) continue;

    const targetDocId = buildPdfSummaryDocId(docItem.path, 'executive', 'ne');
    const existing = pdfMap.get(targetDocId);
    if (!existing || isDirtyOrIncompletePdfRecord(existing)) {
      const source = cleanPdfByCanonical.get(cKey);
      if (source) {
        const mirrored: StoredPdfSummaryRecord = {
          ...source,
          docId: targetDocId,
          pdfPath: docItem.path,
          pdfName: docItem.filename,
          folderId: docItem.folderId,
          folderName: docItem.folderName,
          fileSizeBytes: docItem.size || source.fileSizeBytes || 0,
          isPublic: true,
          updatedByUid: source.updatedByUid || '',
        };
        pdfMap.set(targetDocId, mirrored);
        mirroredPdfCount++;
      }
    }

    for (const [mlKey, source] of cleanPdfByModeLangCanon.entries()) {
      if (mlKey.startsWith(`${cKey}||`)) {
        const parts = mlKey.split('||');
        const m = (parts[1] || 'executive') as any;
        const l = (parts[2] || 'ne') as any;
        const subDocId = buildPdfSummaryDocId(docItem.path, m, l);
        const subExist = pdfMap.get(subDocId);
        if (!subExist || isDirtyOrIncompletePdfRecord(subExist)) {
          pdfMap.set(subDocId, {
            ...source,
            docId: subDocId,
            pdfPath: docItem.path,
            pdfName: docItem.filename,
            folderId: docItem.folderId,
            folderName: docItem.folderName,
            fileSizeBytes: docItem.size || source.fileSizeBytes || 0,
            isPublic: true,
            updatedByUid: source.updatedByUid || '',
          });
        }
      }
    }
  }

  const dafaMap = new Map<string, StoredDafaSummaryRecord>(dafas.map(d => [d.docId, d]));
  const cleanDafaByCanonical = new Map<string, StoredDafaSummaryRecord>();
  const cleanDafaBySecOnly = new Map<string, StoredDafaSummaryRecord>();
  const cleanDafaByFallbackSec = new Map<string, StoredDafaSummaryRecord>();
  const cleanDafaByNormSec = new Map<string, StoredDafaSummaryRecord>();

  for (const d of dafas) {
    const cleanMain = !isDirtyOrIncompleteDafaRecord(d);
    const cleanUp = hasCleanUpdafaSummary(d);
    if (!cleanMain && !cleanUp) continue;

    const cKey = canonicalDafaItemMatchKey(
      d.pdfName || d.pdfPath,
      d.sectionId,
      d.anusuchiId,
      d.titlePage,
      ''
    );
    const existingCanon = cleanDafaByCanonical.get(cKey);
    if (!existingCanon || (!hasCleanUpdafaSummary(existingCanon) && cleanUp)) {
      cleanDafaByCanonical.set(cKey, d);
    }

    const secOnlyKey = `${canonicalPdfKey(d.pdfName || d.pdfPath)}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}`;
    const existingSec = cleanDafaBySecOnly.get(secOnlyKey);
    if (!existingSec || (!hasCleanUpdafaSummary(existingSec) && cleanUp)) {
      cleanDafaBySecOnly.set(secOnlyKey, d);
    }

    const fallbackKey = `${canonicalPdfKey(d.pdfName || d.pdfPath)}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}||${(d.titleName || '').trim()}`;
    const existingFb = cleanDafaByFallbackSec.get(fallbackKey);
    if (!existingFb || (!hasCleanUpdafaSummary(existingFb) && cleanUp)) {
      cleanDafaByFallbackSec.set(fallbackKey, d);
    }

    const normSecKey = `${canonicalPdfKey(d.pdfName || d.pdfPath)}||${normalizeSectionLookupKey(d.sectionId || d.titleName)}||${normalizeSectionLookupKey(d.anusuchiId)}`;
    const existingNorm = cleanDafaByNormSec.get(normSecKey);
    if (!existingNorm || (!hasCleanUpdafaSummary(existingNorm) && cleanUp)) {
      cleanDafaByNormSec.set(normSecKey, d);
    }
  }

  const rowsByCanon = new Map<string, LegalRow[]>();
  const rowsByPath = new Map<string, LegalRow[]>();
  for (const r of allRows) {
    if (r.pdf_path) {
      if (!rowsByPath.has(r.pdf_path)) rowsByPath.set(r.pdf_path, []);
      rowsByPath.get(r.pdf_path)!.push(r);
    }
    const cKey = canonicalPdfKey(r.pdf_name || r.pdf_path);
    if (cKey) {
      if (!rowsByCanon.has(cKey)) rowsByCanon.set(cKey, []);
      rowsByCanon.get(cKey)!.push(r);
    }
  }

  const fullTargetRows: LegalRow[] = [...allRows];
  for (const docItem of uniqueDocsByPath.values()) {
    const direct = rowsByPath.get(docItem.path);
    if (!direct || direct.length === 0) {
      const cKey = canonicalPdfKey(docItem.filename || docItem.path);
      const siblings = rowsByCanon.get(cKey);
      if (siblings && siblings.length > 0) {
        const seenSec = new Set<string>();
        for (const s of siblings) {
          const secKey = `${(s.section_id || '').trim()}||${(s.anusuchi_id || '').trim()}||${(s.title_page || '').trim()}`;
          if (seenSec.has(secKey)) continue;
          seenSec.add(secKey);
          fullTargetRows.push({
            ...s,
            pdf_path: docItem.path,
            pdf_name: docItem.filename,
            folder_id: docItem.folderId,
            folder_name: docItem.folderName,
          });
        }
      }
    }
  }

  let mirroredDafaCount = 0;
  for (const r of fullTargetRows) {
    const targetDocId = buildDafaSummaryDocId(r);
    const existing = dafaMap.get(targetDocId);
    const existingDafaOk = Boolean(existing && !isDirtyOrIncompleteDafaRecord(existing));
    const existingUpdafaOk = Boolean(existing && hasCleanUpdafaSummary(existing));
    if (existingDafaOk && existingUpdafaOk) continue;

    const match1 = cleanDafaByCanonical.get(
      canonicalDafaItemMatchKey(r.pdf_name, r.section_id, r.anusuchi_id, r.title_page, '')
    );
    const match2 =
      (match1 && (!existingDafaOk || hasCleanUpdafaSummary(match1)) ? match1 : undefined) ||
      cleanDafaBySecOnly.get(
        `${canonicalPdfKey(r.pdf_name)}||${(r.section_id || '').trim()}||${(r.anusuchi_id || '').trim()}`
      ) ||
      cleanDafaByFallbackSec.get(
        `${canonicalPdfKey(r.pdf_name)}||${(r.section_id || '').trim()}||${(r.anusuchi_id || '').trim()}||${(r.title_name || '').trim()}`
      ) ||
      cleanDafaByNormSec.get(
        `${canonicalPdfKey(r.pdf_name)}||${normalizeSectionLookupKey(r.section_id || r.title_name)}||${normalizeSectionLookupKey(r.anusuchi_id)}`
      );
    if (!match2) continue;
    if (existingDafaOk && !hasCleanUpdafaSummary(match2)) continue;

    const mergedSummaryNepali =
      (existingDafaOk && existing ? existing.summaryNepali : '') ||
      match2.summaryNepali ||
      match2.updafaSummary ||
      (existing ? existing.updafaSummary : '') ||
      '';

    const mergedUpdafaSummary = hasCleanUpdafaSummary(match2)
      ? match2.updafaSummary
      : existing?.updafaSummary || '';

    const mergedUpdafaItems = hasCleanUpdafaSummary(match2)
      ? match2.updafaItems
      : existing?.updafaItems || [];

    dafaMap.set(targetDocId, {
      ...match2,
      docId: targetDocId,
      pdfPath: r.pdf_path,
      pdfName: r.pdf_name,
      folderId: r.folder_id,
      sectionId: r.section_id || match2.sectionId,
      titleName: r.title_name || match2.titleName,
      titlePage: r.title_page || match2.titlePage,
      anusuchiId: r.anusuchi_id || match2.anusuchiId,
      anusuchiTitle: r.anusuchi_title || match2.anusuchiTitle,
      summaryNepali: mergedSummaryNepali,
      keyObligations:
        existingDafaOk && existing && existing.keyObligations && existing.keyObligations.length > 0
          ? existing.keyObligations
          : match2.keyObligations || [],
      updafaSummary: mergedUpdafaSummary,
      updafaItems: mergedUpdafaItems,
      isPublic: true,
      updatedByUid: match2.updatedByUid || '',
    });
    mirroredDafaCount++;
  }

  return {
    pdfs: Array.from(pdfMap.values()),
    dafas: Array.from(dafaMap.values()),
    mirroredPdfCount,
    mirroredDafaCount,
  };
}

export interface ExternalAiJsonRecoveryResult {
  data: any;
  recoveredFromTruncation: boolean;
  recoveredCount: number;
  cutoffSectionHint?: string;
}

function escapeRawControlCharsInJsonStrings(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }
  return out.replace(/,\s*([\]}])/g, '$1');
}

function tryParseJsonFlexible(candidate: string): any {
  try {
    return JSON.parse(candidate);
  } catch {
    const normalized = escapeRawControlCharsInJsonStrings(candidate);
    return JSON.parse(normalized);
  }
}

function extractAllJsonFencesOrRaw(raw: string): string[] {
  const trimmed = raw.trim();
  const blocks: string[] = [];
  const globalFenceRx = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = globalFenceRx.exec(trimmed)) !== null) {
    if (m[1] && m[1].trim()) blocks.push(m[1].trim());
  }
  if (blocks.length > 0) return blocks;

  const openFenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]+)$/i);
  if (openFenceMatch && openFenceMatch[1]) {
    return [openFenceMatch[1].trim()];
  }
  const firstBrace = trimmed.search(/[\[{]/);
  if (firstBrace > 0) {
    return [trimmed.slice(firstBrace).trim()];
  }
  return [trimmed];
}

function mergeMultiParsedBlocks(parsedBlocks: any[]): any {
  if (parsedBlocks.length === 1) return parsedBlocks[0];
  const mergedPdfSummaries: any[] = [];
  const mergedDafaSummaries: any[] = [];
  const mergedLegalRows: any[] = [];
  const topArray: any[] = [];
  let metaObj: Record<string, any> = {};

  for (const blk of parsedBlocks) {
    if (Array.isArray(blk)) {
      topArray.push(...blk);
    } else if (blk && typeof blk === 'object') {
      metaObj = { ...metaObj, ...blk };
      if (Array.isArray(blk.pdfSummaries)) mergedPdfSummaries.push(...blk.pdfSummaries);
      if (Array.isArray(blk.pdf_summaries)) mergedPdfSummaries.push(...blk.pdf_summaries);
      if (Array.isArray(blk.dafaSummaries)) mergedDafaSummaries.push(...blk.dafaSummaries);
      if (Array.isArray(blk.dafa_summaries)) mergedDafaSummaries.push(...blk.dafa_summaries);
      if (Array.isArray(blk.updafaSummaries)) mergedDafaSummaries.push(...blk.updafaSummaries);
      if (Array.isArray(blk.updafa_summaries)) mergedDafaSummaries.push(...blk.updafa_summaries);
      if (Array.isArray(blk.legalRows)) mergedLegalRows.push(...blk.legalRows);
      if (Array.isArray(blk.rows)) mergedLegalRows.push(...blk.rows);
    }
  }

  if (
    mergedPdfSummaries.length > 0 ||
    mergedDafaSummaries.length > 0 ||
    mergedLegalRows.length > 0
  ) {
    return {
      ...metaObj,
      ...(mergedPdfSummaries.length > 0 ? { pdfSummaries: mergedPdfSummaries } : {}),
      ...(mergedDafaSummaries.length > 0 ? { dafaSummaries: mergedDafaSummaries } : {}),
      ...(mergedLegalRows.length > 0 ? { legalRows: mergedLegalRows } : {}),
    };
  }
  return topArray;
}

function extractBalancedObjectsFromArraySlice(slice: string): {
  items: any[];
  lastParsedEnd: number;
} {
  const items: any[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;
  let lastParsedEnd = 0;

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart >= 0) {
          const objText = slice.slice(objStart, i + 1);
          try {
            const parsedObj = tryParseJsonFlexible(objText);
            if (parsedObj && typeof parsedObj === 'object') {
              items.push(parsedObj);
              lastParsedEnd = i + 1;
            }
          } catch {
            // Skip malformed object
          }
          objStart = -1;
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  return { items, lastParsedEnd };
}

/**
 * Parses JSON output from external AI models, automatically cleaning markdown fences,
 * raw newlines inside strings, trailing commas, multiple pasted JSON blocks,
 * and safely recovering all 100%-complete items if the AI's response was truncated.
 */
export function parseExternalAiJsonWithRecovery(rawText: string): ExternalAiJsonRecoveryResult {
  const blocks = extractAllJsonFencesOrRaw(rawText);
  if (blocks.length === 0 || !blocks[0]) {
    throw new Error('खाली JSON डाटा।');
  }

  // 1. Standard / flexible parse across single or multiple blocks
  try {
    const parsedAll = blocks.map(b => tryParseJsonFlexible(b));
    return {
      data: mergeMultiParsedBlocks(parsedAll),
      recoveredFromTruncation: false,
      recoveredCount: 0,
    };
  } catch {
    // 2. Check for concatenated top-level JSON objects/arrays in a single paste (e.g., "{...}\n{...}")
    const combinedRaw = blocks.join('\n');
    const normalizedCombined = escapeRawControlCharsInJsonStrings(combinedRaw);
    try {
      const topObjs = extractBalancedObjectsFromArraySlice(normalizedCombined);
      if (
        topObjs.items.length > 1 &&
        topObjs.items.every(
          o =>
            o &&
            typeof o === 'object' &&
            ('dafaSummaries' in o ||
              'dafa_summaries' in o ||
              'pdfSummaries' in o ||
              'pdf_summaries' in o ||
              'legalRows' in o ||
              'docId' in o ||
              'sectionId' in o ||
              'section_id' in o)
        )
      ) {
        return {
          data: mergeMultiParsedBlocks(topObjs.items),
          recoveredFromTruncation: false,
          recoveredCount: 0,
        };
      }
    } catch {
      // fall through to stream truncation recovery
    }

    const cleaned = blocks[blocks.length - 1];
    try {
      return {
        data: tryParseJsonFlexible(cleaned),
        recoveredFromTruncation: false,
        recoveredCount: 0,
      };
    } catch (origErr: any) {
      // 3. Recovery from truncated array/object stream
      const arrayKeyMatch = cleaned.match(
        /"(dafaSummaries|dafa_summaries|updafaSummaries|updafa_summaries|pdfSummaries|pdf_summaries|legalRows|rows)"\s*:\s*\[/
      );
      const isTopArray = !arrayKeyMatch && cleaned.startsWith('[');
      if (!arrayKeyMatch && !isTopArray) {
        throw origErr;
      }

      const arrStartIdx = isTopArray
        ? 0
        : (arrayKeyMatch!.index || 0) + arrayKeyMatch![0].length - 1;
      const arrSlice = cleaned.slice(arrStartIdx + 1);
      const { items, lastParsedEnd } = extractBalancedObjectsFromArraySlice(arrSlice);
      if (items.length === 0) {
        throw origErr;
      }

      const tail = arrSlice.slice(lastParsedEnd);
      const cutoffSecMatch = tail.match(/"(?:sectionId|section_id|anusuchiId|anusuchi_id)"\s*:\s*"([^"]+)"/);
      const cutoffSectionHint = cutoffSecMatch?.[1]?.trim();

      if (isTopArray) {
        return {
          data: items,
          recoveredFromTruncation: true,
          recoveredCount: items.length,
          cutoffSectionHint,
        };
      }

      const headerPart = cleaned.slice(0, arrStartIdx);
      const pdfName = headerPart.match(/"pdfName"\s*:\s*"([^"]+)"/)?.[1] || '';
      const pdfPath = headerPart.match(/"pdfPath"\s*:\s*"([^"]+)"/)?.[1] || '';
      const folderId = headerPart.match(/"folderId"\s*:\s*"([^"]+)"/)?.[1] || '';
      const folderName = headerPart.match(/"folderName"\s*:\s*"([^"]+)"/)?.[1] || '';

      let pdfSummaries: any[] = [];
      const pdfKeyMatch = headerPart.match(/"(pdfSummaries|pdf_summaries)"\s*:\s*\[/);
      if (pdfKeyMatch && pdfKeyMatch.index !== undefined) {
        const pdfArrSlice = headerPart.slice(pdfKeyMatch.index + pdfKeyMatch[0].length);
        pdfSummaries = extractBalancedObjectsFromArraySlice(pdfArrSlice).items;
      }

      const keyName = arrayKeyMatch![1];
      return {
        data: {
          ...(pdfName ? { pdfName } : {}),
          ...(pdfPath ? { pdfPath } : {}),
          ...(folderId ? { folderId } : {}),
          ...(folderName ? { folderName } : {}),
          ...(pdfSummaries.length > 0 ? { pdfSummaries } : {}),
          [keyName]: items,
        },
        recoveredFromTruncation: true,
        recoveredCount: items.length,
        cutoffSectionHint,
      };
    }
  }
}
