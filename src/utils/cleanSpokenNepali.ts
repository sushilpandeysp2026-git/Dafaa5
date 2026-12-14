// Specialized text sanitizer & spoken legal summary builder for natural, fluent Nepali TTS & SpeechSynthesis.
// Guarantees:
// 1. Constitution uses "धारा" ("धारा १ मा यस्तो लेखिएको छ...") and other laws use "दफा" ("दफा १ मा यस्तो लेखिएको छ...").
// 2. Numeric 1.1 / १.१ reads as "धारा १" (Constitution) or "दफा १" (other PDFs), never "१ को १" or "ek point ek".
// 3. Trailing dates after PDF filenames (e.g. २०७२-०६-०३, २०८३-०६-२७, २०८१) and ".pdf" are never spoken.
// 4. All saved updafas are included cleanly ONCE in speech—never repeated across summaryNepali, updafaSummary, updafaItems, or keyObligations.
// 5. Zero "Sunya", "dot", "dasmalab", or "asterisk" spoken artifacts.

import type { UpdafaSummaryItem } from '../types.js';
import type { AnalyzedLegalQuery } from './legalQueryIntent.js';

const ASCII_TO_DEVA_DIGITS: Record<string, string> = {
  '0': '०',
  '1': '१',
  '2': '२',
  '3': '३',
  '4': '४',
  '5': '५',
  '6': '६',
  '7': '७',
  '8': '८',
  '9': '९',
};

const DEVA_TO_ASCII_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

export function convertAsciiDigitsToDevanagari(text: string): string {
  return String(text || '').replace(/\d/g, d => ASCII_TO_DEVA_DIGITS[d] || d);
}

function convertDevaDigitsToAscii(text: string): string {
  return String(text || '').replace(/[०-९]/g, d => DEVA_TO_ASCII_DIGITS[d] || d);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeForSpeechComparison(text: string): string {
  return convertAsciiDigitsToDevanagari(String(text || ''))
    .toLowerCase()
    .replace(/[\*＊•·●○■◆▪▫★☆※❖➤►▸▹"'“”‘’()[\]{}<>«»,।.:;\-–—_/\\|+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripStructuralUnitLabelsForOverlap(text: string): string {
  return normalizeForSpeechComparison(text)
    .replace(/(?:धारा|दफा|उपधारा|उपदफा|खण्ड|अनुसूची)\s*[०-९]+[क-ह]?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractSentencesForDedup(text: string): string[] {
  return String(text || '')
    .split(/(?:।|\n)+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function isSentenceRedundantWithExisting(
  candidate: string,
  keptNormalized: string[],
  keptBodies: string[]
): boolean {
  const norm = normalizeForSpeechComparison(candidate);
  if (!norm) return true;
  if (keptNormalized.includes(norm)) return true;

  // Suffix / full-substring duplicate check (e.g. "धारा २५ मा यस्तो लेखिएको छ" after "... को धारा २५ मा यस्तो लेखिएको छ")
  if (norm.length >= 16) {
    for (const prev of keptNormalized) {
      if (prev.includes(norm)) return true;
    }
  }

  const body = stripStructuralUnitLabelsForOverlap(candidate);
  if (body.length >= 24) {
    for (const prevBody of keptBodies) {
      if (prevBody === body || prevBody.includes(body)) {
        return true;
      }
    }
    // High token overlap check for slightly reworded repeats (e.g., updafaSummary vs updafaItems)
    const candTokens = body.split(/\s+/).filter(t => t.length >= 2);
    if (candTokens.length >= 6) {
      for (const prevBody of keptBodies) {
        const prevTokens = prevBody.split(/\s+/).filter(t => t.length >= 2);
        if (prevTokens.length < 6) continue;
        const prevSet = new Set(prevTokens);
        // Ensure digits in candidate also exist in prev (so उपधारा १ never matches उपधारा २)
        const candDigits = (norm.match(/[०-९]+/g) || []).join(',');
        const prevNormIdx = keptBodies.indexOf(prevBody);
        const prevDigits = prevNormIdx >= 0 ? (keptNormalized[prevNormIdx].match(/[०-९]+/g) || []).join(',') : '';
        if (candDigits && prevDigits && candDigits !== prevDigits) continue;

        let overlap = 0;
        for (const t of candTokens) {
          if (prevSet.has(t)) overlap++;
        }
        if (overlap / candTokens.length >= 0.86) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Removes repeated consecutive or duplicate clauses/sentences from spoken text
 * while keeping distinct sections (e.g. धारा १ vs धारा २, उपधारा १ vs उपधारा २) intact.
 */
function deduplicateSpokenSentences(text: string): string {
  const rawSentences = extractSentencesForDedup(text);
  if (rawSentences.length <= 1) return text;

  const kept: string[] = [];
  const keptNormalized: string[] = [];
  const keptBodies: string[] = [];

  for (const sent of rawSentences) {
    const cleanSent = sent.replace(/^[,;\s]+|[,;\s]+$/g, '').trim();
    if (!cleanSent) continue;

    if (isSentenceRedundantWithExisting(cleanSent, keptNormalized, keptBodies)) {
      continue;
    }

    const norm = normalizeForSpeechComparison(cleanSent);
    const body = stripStructuralUnitLabelsForOverlap(cleanSent);

    // If new sentence strictly supersedes a shorter immediately previous boilerplate sentence
    if (kept.length > 0 && norm.length > keptNormalized[keptNormalized.length - 1].length + 12) {
      const prevNorm = keptNormalized[keptNormalized.length - 1];
      if (prevNorm.length >= 16 && norm.includes(prevNorm)) {
        kept.pop();
        keptNormalized.pop();
        keptBodies.pop();
      }
    }

    kept.push(cleanSent);
    keptNormalized.push(norm);
    keptBodies.push(body);
  }

  if (kept.length === 0) return text;
  return `${kept.join('। ')}।`.replace(/\s+।/g, '।').replace(/\s+/g, ' ').trim();
}

export function isConstitutionDocument(info: {
  pdfName?: string;
  pdfPath?: string;
  folderName?: string;
  recordType?: string;
  textSample?: string;
}): boolean {
  const hay = `${info.pdfName || ''} ${info.pdfPath || ''} ${info.folderName || ''} ${info.recordType || ''} ${info.textSample || ''}`;
  return /संविधान|संबिधान|constitution/i.test(hay);
}

const NEPALI_BS_MONTHS: Record<string, string> = {
  '01': 'वैशाख',
  '02': 'जेठ',
  '03': 'असार',
  '04': 'साउन',
  '05': 'भदौ',
  '06': 'असोज',
  '07': 'कात्तिक',
  '08': 'मंसिर',
  '09': 'पुस',
  '10': 'माघ',
  '11': 'फागुन',
  '12': 'चैत',
};

const PAREN_AMENDMENT_OR_DATE_RE =
  /\(\s*(?:[^)]*(?:संशोधन|संसोधन|संस्करण|प्रयोजन|आयोग\s*प्रयोजन|[12०-२][0-9०-९]{3})[^)]*)\)/gi;

/**
 * Extracts trailing/parenthesized BS publication date (e.g. "२०५७-०३-०७") and
 * optional bracketed amendment note (e.g. "आठौँ संसोधन २०५६") from a PDF filename or metadata.
 */
export function extractPdfPublicationDate(
  rawPdfName: string,
  meta?: { issueDateBs?: string; amendmentLabel?: string }
): { issueDateBs: string; amendmentNote: string } {
  let issueDateBs = String(meta?.issueDateBs || '').trim();
  let amendmentNote = String(meta?.amendmentLabel || '').trim();

  const raw = String(rawPdfName || '').trim();
  const base = (raw.includes('/') ? raw.split('/').pop() || raw : raw)
    .replace(/(?:\.pdf)+$/gi, '')
    .trim();

  if (!issueDateBs && base) {
    const fullDateMatches = base.match(
      /[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}/g
    );
    if (fullDateMatches && fullDateMatches.length > 0) {
      issueDateBs = convertAsciiDigitsToDevanagari(
        fullDateMatches[fullDateMatches.length - 1].replace(/[–/]/g, '-').replace(/\s+/g, '')
      );
    } else {
      const afterParenYear = base.match(/\)\s*,\s*([12०-२][0-9०-९]{3})\s*$/);
      if (afterParenYear && afterParenYear[1]) {
        issueDateBs = convertAsciiDigitsToDevanagari(afterParenYear[1]);
      } else {
        const trailingCommaYear = base.match(/,\s*([12०-२][0-9०-९]{3})\s*$/);
        if (trailingCommaYear && trailingCommaYear[1]) {
          issueDateBs = convertAsciiDigitsToDevanagari(trailingCommaYear[1]);
        }
      }
    }
  }

  if (!amendmentNote && base) {
    const bracketMatches = Array.from(base.matchAll(/\(([^)]+)\)/g))
      .map(m => m[1].trim())
      .filter(
        b =>
          /(?:संशोधन|संसोधन|संस्करण|प्रयोजन)/i.test(b) &&
          !/^[12०-२][0-9०-९]{3}(?:[-–/][0-9०-९]{1,2}){2}$/.test(b)
      );
    if (bracketMatches.length > 0) {
      amendmentNote = bracketMatches.join(', ').replace(/\s+/g, ' ').trim();
    }
  }

  return { issueDateBs, amendmentNote };
}

/**
 * Formats a BS date string like "२०५७-०३-०७" into natural spoken Nepali:
 * "२०५७ साल असार ७ गते" (never reads dashes or leading zeros as "शून्य").
 */
export function formatBsDateForSpeech(bsDate: string): string {
  const clean = String(bsDate || '').trim();
  if (!clean) return '';
  const ascii = convertDevaDigitsToAscii(clean);
  const m = ascii.match(/^([12]\d{3})[-–/](\d{1,2})[-–/](\d{1,2})$/);
  if (m) {
    const yr = convertAsciiDigitsToDevanagari(m[1]);
    const moKey = m[2].padStart(2, '0');
    const monthName = NEPALI_BS_MONTHS[moKey];
    const day = convertAsciiDigitsToDevanagari(String(parseInt(m[3], 10)));
    if (monthName) {
      return `${yr} साल ${monthName} ${day} गते`;
    }
    return `${yr} साल ${convertAsciiDigitsToDevanagari(String(parseInt(m[2], 10)))} महिना ${day} गते`;
  }
  const yOnly = ascii.match(/^([12]\d{3})$/);
  if (yOnly) {
    return `${convertAsciiDigitsToDevanagari(yOnly[1])} साल`;
  }
  return convertAsciiDigitsToDevanagari(clean);
}

/**
 * Cleans a PDF filename for natural spoken citation:
 * - Removes leading list numbering (e.g. "१.१. ", "१२.८. ", "संगालो-९ - ")
 * - Removes parenthetical amendment/edition/purpose/date labels (e.g. "(आठौँ संसोधन २०५६)", "(तेस्रो संसोधन२०५८)", "(एक्काइसौ संसोधन)", "(भुमि आयोग प्रयोजन)", "(२०७२-०६-०३)")
 * - Removes trailing issue/publication dates (e.g. ", २०५७-०३-०७", ", २०८३-०२-११", "२०८३-०३-०२", ",२०४०") while keeping enactment years (e.g. "२०१९", "२०२१")
 * - Removes ".pdf" / ".pdf.pdf" extensions
 */
export function cleanPdfTitleForSpeech(rawPdfName: string): string {
  if (!rawPdfName) return '';
  let name = String(rawPdfName).trim();
  if (name.includes('/')) {
    name = name.split('/').pop() || name;
  }
  name = name.replace(/(?:\.pdf)+$/gi, '').trim();
  name = name.replace(
    /^[•\*\-\s]*(?:संगालो[-\s]*[०-९\d]+\s*[-–:]\s*|[०-९\d]+(?:\.[०-९\d]+)*\.?\s*)/i,
    ''
  );
  // Remove parenthetical amendment/edition/purpose/date notes anywhere in the filename (preserving short technical acronyms like "(UAV)")
  name = name.replace(PAREN_AMENDMENT_OR_DATE_RE, ' ');
  // Remove trailing full dates (with or without comma/parentheses/spaces before date)
  name = name.replace(
    /[\s,]*\(\s*[12०-२][0-9०-९]{3}(?:\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2})?\s*\)\s*$/g,
    ''
  );
  name = name.replace(
    /[\s,]*[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}\s*$/g,
    ''
  );
  // Preserve enactment year attached via comma on statutes/rules (e.g. "निजामती सेवा नियमावली, २०५०") before removing standalone trailing publication years
  name = name.replace(
    /(ऐन|संहिता|नियमावली|नियमहरू|नियमहरु)\s*,\s*([12०-२][0-9०-९]{3})\s*$/g,
    '$1 $2'
  );
  // Remove trailing comma + standalone year attached after non-statute titles (e.g. "नेपाली बृहत् शब्दकोश, २०४०")
  name = name.replace(/,\s*[12०-२][0-9०-९]{3}\s*$/g, '');
  name = name.replace(/(?:\.pdf)+$/gi, '').trim();
  // Polish common filename spelling typos for crisp pronunciation
  name = name
    .replace(/संबिधान/g, 'संविधान')
    .replace(/भुमि/g, 'भूमि')
    .replace(/सम्बन्धि/g, 'सम्बन्धी')
    .replace(/अनसुूची/g, 'अनुसूची')
    .replace(/निदेशिका/g, 'निर्देशिका')
    .replace(/नियमहरु/g, 'नियमहरू')
    .replace(/,\s*को\b/g, ' को')
    .replace(/\s+/g, ' ');
  return name.replace(/[,\s]+$/, '').trim();
}

/**
 * Strips technical document metadata headers, trailing PDF dates, parenthetical amendments, and citation preambles before speaking.
 */
export function stripPreambleForSpeech(
  rawText: string,
  options?: { preserveDates?: boolean }
): string {
  if (!rawText) return '';
  let cleaned = String(rawText).trim();

  const lines = cleaned.split(/\r?\n+/).map(l => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    const firstLine = lines[0];
    if (
      /\.pdf\b|\(पृ[\\.०]*\s*[०-९\d]+|\(पृष्ठ|^\s*[•\*\-]{1,}\s*[०-९\d]+(?:\.[०-९\d]+)*/i.test(
        firstLine
      )
    ) {
      lines.shift();
      cleaned = lines.join('\n\n');
    }
  }

  cleaned = cleaned.replace(
    /^[•\s\*\-]*[०-९\d]+(?:\.[०-९\d]+)*\.?\s*[^:\n]*?\.pdf(?:\s*\*\*)?(?:\s*\([^)]*\))?(?:\s*(?:\(पृ[\\.०]*\s*[०-९\d]+\)|पृष्ठ\s*[०-९\d]+))?\s*(?:[-–—:]\s*)?/gi,
    ''
  );
  cleaned = cleaned.replace(
    /^[•\s\*\-]*[^:\n]*?\.pdf(?:\s*\*\*)?(?:\s*\([^)]*\))?(?:\s*(?:\(पृ[\\.०]*\s*[०-९\d]+\)|पृष्ठ\s*[०-९\d]+))?\s*(?:[-–—:]\s*)?/gi,
    ''
  );

  cleaned = cleaned.replace(
    /^(?:[-–—]+\s*)?(?:धारा|दफा)\s*[०-९\d]+[क-ह]?\s*[:\-–—]\s*(?:[-–—]+\s*)?(?:[०-९\d]+\.\s*)?[^:\n]{1,40}[:\-–—]\s*/gi,
    ''
  );

  if (!options?.preserveDates) {
    // Strip parenthetical amendment/purpose notes inside spoken legal titles
    cleaned = cleaned.replace(PAREN_AMENDMENT_OR_DATE_RE, ' ');
    cleaned = cleaned.replace(
      /[\s,]*\(\s*[12०-२][0-9०-९]{3}(?:\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2})?\s*\)(?=\s*(?:\.pdf|\*\*|\(|$|\s))/gi,
      ' '
    );
    cleaned = cleaned.replace(
      /(?:,\s*|\s+)[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}(?=\s*(?:\.pdf|\*\*|\(|[,।]|$))/gi,
      ' '
    );
    cleaned = cleaned.replace(
      /,\s*[12०-२][0-9०-९]{3}(?=\s*\.pdf)/gi,
      ''
    );
  }

  cleaned = cleaned.replace(/\(\s*पृ[\\.०]*\s*[०-९\d]+\s*\)/gi, ' ');
  cleaned = cleaned.replace(/\(\s*पृष्ठ\s*[०-९\d]+\s*\)/gi, ' ');
  cleaned = cleaned.replace(/(?:\.pdf)+\b/gi, ' ');

  return cleaned.trim();
}

/**
 * Cleans any text into crystal-clear, fluent spoken Nepali.
 * Guarantees ZERO "Sunya", "dot", "dasmalab", or "asterisk" pronunciations,
 * no PDF trailing dates or parenthetical amendments (unless preserveDates=true),
 * proper धारा (Constitution) vs दफा (other laws) wording,
 * and ZERO repeated sentences/sections after saying धारा / उपधारा / दफा / उपदफा.
 */
export function cleanSpokenNepali(
  rawText: string,
  options?: { isConstitution?: boolean; preserveDates?: boolean }
): string {
  if (!rawText) return '';

  const inferredConstitution =
    typeof options?.isConstitution === 'boolean'
      ? options.isConstitution
      : /संविधान|संबिधान|constitution/i.test(rawText) &&
        !/\b(?:मालपोत|नापजाँच|भूउपयोग|वन ऐन|मुलुकी|अध्यादेश|नियमावली|निर्देशिका|कार्यविधि)\b/.test(rawText);

  const unitLabel = inferredConstitution ? 'धारा' : 'दफा';
  const subUnitLabel = inferredConstitution ? 'उपधारा' : 'उपदफा';

  let text = stripPreambleForSpeech(String(rawText), { preserveDates: options?.preserveDates });

  // 1. Remove raw URLs, HTML tags, and code blocks completely
  text = text.replace(/https?:\/\/\S+/gi, ' ');
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`[^`]+`/g, ' ');
  text = text.replace(/<[^>]+>/g, ' ');

  // 2. Unpack markdown links [text](url) -> text
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // 3. Remove markdown headers (#, ##, etc.) and blockquotes (>)
  text = text.replace(/^\s*#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s+/gm, '');

  // 4. Strip table lines and borders
  text = text.replace(/\|/g, ', ');
  text = text.replace(/[-]{3,}/g, ' ');
  text = text.replace(/[=]{3,}/g, ' ');

  // 5. Scrub standalone literal spoken artifact words if present in text
  text = text.replace(/\b(asterisk|asterisks|bullet|bullet\s*point|dot\s+dot)\b/gi, ' ');
  text = text.replace(/(^|[\s,।])(?:एस्टेरिक|एस्टेरिक्स|बुलेट)(?=$|[\s,।])/gi, ' ');

  // 6. Defer ॰ laaghab removal until after step 9 abbreviation expansion; strip standalone zero markers like (०) or ०.
  text = text.replace(/\(\s*[०0]\s*\)/g, ' ');
  text = text.replace(/^\s*[०0]\s*[.)\-:]\s+/gm, ' ');

  // 7. Strip any PDF title-attached dates ("ऐन २०५९, २०८१-१२-०३") unless explicitly preserved
  if (!options?.preserveDates) {
    text = text.replace(
      /((?:संविधान|संबिधान|ऐन|नियमहरू|नियमहरु|नियमावली|निर्देशिका|कार्यविधि|अध्यादेश|आदेश|मापदण्ड|संगालो|संहिता)[^,\n।]{0,45}?)[,\s]+\(?[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}\)?/gi,
      '$1'
    );
  }
  text = text.replace(
    /([12०-२][0-9०-९]{3})[-–]([01०१][0-9०-९])[-–]([0-3०-३][0-9०-९])/g,
    '$1, $2, $3'
  );

  // Expand subclauses & clauses naturally without repeating उपधारा/उपदफा:
  // e.g. "धारा २५ (१) (क)" -> "धारा २५ उपधारा १ खण्ड क"
  text = text.replace(
    /(?:धारा|दफा)\s*([०-९\d]+[क-ह]?)\s*\(\s*([०-९\d]+)\s*\)\s*\(\s*([क-हa-z]+)\s*\)/gi,
    `${unitLabel} $1 ${subUnitLabel} $2 खण्ड $3`
  );
  // e.g. "धारा २५ (क)" -> "धारा २५ खण्ड क"
  text = text.replace(
    /(?:धारा|दफा)\s*([०-९\d]+[क-ह]?)\s*\(\s*([क-हa-z]+)\s*\)/gi,
    `${unitLabel} $1 खण्ड $2`
  );
  // e.g. "धारा २५ (१)" -> "धारा २५ उपधारा १"
  text = text.replace(
    /(?:धारा|दफा)\s*([०-९\d]+[क-ह]?)\s*\(\s*([०-९\d]+[क-ह]?)\s*\)/gi,
    `${unitLabel} $1 ${subUnitLabel} $2`
  );
  // e.g. "२५ (१)" -> "२५ उपधारा १"
  text = text.replace(/([०-९\d]+)\s*\(\s*([०-९\d]+)\s*\)/gi, `$1 ${subUnitLabel} $2`);
  // e.g. "उपधारा १ (क)" -> "उपधारा १ खण्ड क"
  text = text.replace(
    /(?:उपधारा|उपदफा)\s*\(?\s*([०-९\d]+)\s*\)?\s*\(\s*([क-हa-z]+)\s*\)/gi,
    `${subUnitLabel} $1 खण्ड $2`
  );
  text = text.replace(
    /(^|[\s,।])(?:उपदफा|उपधारा)\s*\(\s*([क-हa-z०-९\d]+)\s*\)/gi,
    `$1${subUnitLabel} $2`
  );
  if (inferredConstitution) {
    text = text.replace(/(^|[\s,।])उपदफा(?=\s|[०-९\d(]|$)/gi, '$1उपधारा');
  }
  text = text.replace(/(^|[\s,।])खण्ड\s*\(\s*([क-हa-z०-९\d]+)\s*\)/gi, '$1खण्ड $2');
  // Convert line/sentence-start "(१)" -> "उपधारा १, " ONLY if not already preceded by उपधारा/उपदफा
  text = text.replace(
    new RegExp(`(^|[\\n।])\\s*(?!(?:उपधारा|उपदफा|खण्ड))\\(\\s*([०-९\\d]+)\\s*\\)\\s*`, 'g'),
    `$1${subUnitLabel} $2, `
  );
  text = text.replace(/(^|[\n।])\s*\(\s*([क-ह])\s*\)\s*/g, '$1खण्ड $2, ');

  // 8. Handle section numbers like "1.1" / "१.१" -> "धारा १" (Constitution) or "दफा १" (other PDFs)
  text = text.replace(/([०-९\d]+)\.[0०]+(?![०-९\d])/g, '$1');
  text = text.replace(
    new RegExp(
      `(?:${unitLabel}\\s+|(?:धारा|दफा)\\s+)?([०-९\\d]+)\\s*(?:\\.|\\bpoint\\b|पोइन्ट|पोईन्ट|दशमलव|डट)\\s*[1१](?![०-९\\d.])`,
      'gi'
    ),
    `${unitLabel} $1`
  );
  text = text.replace(
    /([०-९\d]+)\s*(?:\.|\bpoint\b|पोइन्ट|पोईन्ट|दशमलव|डट)\s*([०-९\d]+)\s*(?:\.|\bpoint\b|पोइन्ट|पोईन्ट|दशमलव|डट)\s*([०-९\d]+)/gi,
    `${unitLabel} $1 ${subUnitLabel} $2 खण्ड $3`
  );
  text = text.replace(
    /(?:(?:धारा|दफा)\s+)?([०-९\d]+)\s*(?:\.|\bpoint\b|पोइन्ट|पोईन्ट|दशमलव|डट)\s*([०-९\d]+)/gi,
    `${unitLabel} $1 ${subUnitLabel} $2`
  );
  text = text.replace(
    /((?:एक|दुई|तीन|चार|पाँच|छ|सात|आठ|नौ|दश))\s*(?:\.|\bpoint\b|पोइन्ट|पोईन्ट|दशमलव|डट)\s*(?:एक)(?=$|[\s,।])/gi,
    `${unitLabel} $1`
  );
  text = text.replace(
    /((?:एक|दुई|तीन|चार|पाँच|छ|सात|आठ|नौ|दश))\s*(?:\.|\bpoint\b|पोइन्ट|पोईन्ट|दशमलव|डट)\s*((?:दुई|तीन|चार|पाँच|छ|सात|आठ|नौ|दश))/gi,
    `${unitLabel} $1 ${subUnitLabel} $2`
  );
  text = text.replace(/(?:^|[\s,।])(?:पोइन्ट|पोईन्ट|दशमलव|डट)\s*([०-९\d]+)/gi, ' $1');
  text = text.replace(/([०-९\d]+)\s*(?:पोइन्ट|पोईन्ट|दशमलव|डट)(?=$|[\s,।])/gi, '$1 ');
  text = text.replace(/\b(point|points|dot|dots)\b/gi, ' ');
  text = text.replace(/(^|[\s,।])(?:पोइन्ट|पोईन्ट|दशमलव|डट)(?=$|[\s,।])/gi, ' ');

  // Prevent accidental duplicate "धारा धारा", "उपधारा उपधारा", "दफा दफा", "उपदफा उपदफा", "धारा १ धारा १", etc.
  text = text.replace(/(धारा|उपधारा|दफा|उपदफा|खण्ड|अनुसूची)\s+\1(?=$|[\s,।])/gi, '$1');
  text = text.replace(
    /(धारा|उपधारा|दफा|उपदफा|खण्ड|अनुसूची)\s+([०-९\d]+[क-ह]?)(?:\s*(?:[,:\-–]|\s+(?:मा|को|अनुसार)))?\s+\1\s+\2(?=$|[\s,।])/gi,
    '$1 $2'
  );

  // 9. Expand Nepali abbreviations using strict Unicode boundary + dot/laaghab matching
  // (never expands substrings of normal words like "आवश्यकतानुसार" -> "आर्थिक वर्ष श्यकतानुसार")
  const PRE = '(^|[\\s,।(\\[\\"\'“‘])';
  const POST = '(?=$|[\\s,।)\\]0-9०-९])';
  text = text.replace(new RegExp(`${PRE}पृ[\\.०॰]*\\s*(\\d+|[०-९]+)`, 'gi'), '$1पृष्ठ $2');
  text = text.replace(new RegExp(`${PRE}पृ[\\.०॰]+${POST}`, 'gi'), '$1पृष्ठ ');
  text = text.replace(new RegExp(`${PRE}नं[\\.०॰]*\\s*(\\d+|[०-९]+)`, 'gi'), '$1नम्बर $2');
  text = text.replace(new RegExp(`${PRE}नं[\\.०॰]+${POST}`, 'gi'), '$1नम्बर ');
  text = text.replace(new RegExp(`${PRE}क्र[\\.०॰]*\\s*सं[\\.०॰]+${POST}`, 'gi'), '$1क्रम सङ्ख्या ');
  text = text.replace(new RegExp(`${PRE}द[\\.०॰]+\\s*(\\d+|[०-९]+)`, 'gi'), `$1${unitLabel} $2`);
  text = text.replace(new RegExp(`${PRE}दफा[\\.०॰]+${POST}`, 'gi'), `$1${unitLabel} `);
  text = text.replace(new RegExp(`${PRE}धारा[\\.०॰]+${POST}`, 'gi'), '$1धारा ');
  text = text.replace(new RegExp(`${PRE}ऐ[\\.०॰]+${POST}`, 'gi'), '$1ऐन ');
  text = text.replace(
    new RegExp(`${PRE}(?:वि[\\.०॰]+\\s*सं[\\.०॰]*|वि\\s+सं[\\.०॰]*)${POST}`, 'gi'),
    '$1विक्रम संवत् '
  );
  text = text.replace(
    new RegExp(`${PRE}(?:ई[\\.०॰]+\\s*सं[\\.०॰]*|ई\\s+सं[\\.०॰]*)${POST}`, 'gi'),
    '$1इस्वी संवत् '
  );
  text = text.replace(
    new RegExp(`${PRE}(?:आ[\\.०॰]+\\s*व[\\.०॰]*|आ\\s+व[\\.०॰]*)${POST}`, 'gi'),
    '$1आर्थिक वर्ष '
  );
  text = text.replace(
    new RegExp(`${PRE}ने[\\.०॰]+\\s*का[\\.०॰]+\\s*प[\\.०॰]*${POST}`, 'gi'),
    '$1नेपाल कानुन पत्रिका '
  );
  text = text.replace(
    new RegExp(`${PRE}(?:प्रा[\\.०॰]+\\s*लि[\\.०॰]*|प्रा\\s+लि[\\.०॰]*)${POST}`, 'gi'),
    '$1प्राइभेट लिमिटेड '
  );
  text = text.replace(
    new RegExp(`${PRE}(?:मु[\\.०॰]+\\s*नं[\\.०॰]*|मु\\s+नं[\\.०॰]*)${POST}`, 'gi'),
    '$1मुद्दा नम्बर '
  );
  text = text.replace(
    new RegExp(`${PRE}(?:फै[\\.०॰]+\\s*नं[\\.०॰]*|फै\\s+नं[\\.०॰]*)${POST}`, 'gi'),
    '$1फैसला नम्बर '
  );
  text = text.replace(new RegExp(`${PRE}अनु[\\.०॰]+${POST}`, 'gi'), '$1अनुसूची ');
  text = text.replace(new RegExp(`${PRE}न[\\.०॰]*\\s*पा[\\.०॰]+${POST}`, 'gi'), '$1नगरपालिका ');
  text = text.replace(new RegExp(`${PRE}गा[\\.०॰]*\\s*पा[\\.०॰]+${POST}`, 'gi'), '$1गाउँपालिका ');
  text = text.replace(new RegExp(`${PRE}जि[\\.०॰]+${POST}`, 'gi'), '$1जिल्ला ');
  text = text.replace(new RegExp(`${PRE}(?:रू|रु)[\\.०॰]+${POST}`, 'gi'), '$1रुपैयाँ ');
  text = text.replace(new RegExp(`${PRE}प्रा[\\.०॰]+${POST}`, 'gi'), '$1प्रावधान ');
  text = text.replace(new RegExp(`${PRE}सं[\\.०॰]+${POST}`, 'gi'), '$1संवत् ');

  // Remove any leftover Devanagari abbreviation laaghab markers like "का०प०", "मा०वि०", or "॰"
  text = text.replace(/([\u0900-\u0963\u0971-\u097F])[०॰](?=$|[\s,।)0-9०-९])/g, '$1 ');
  text = text.replace(/॰/g, ' ');

  // 10. Common English tech/legal terms into natural fluent Devanagari
  text = text.replace(/\bPDF\b|\bpdf\b|\bPdf\b/gi, ' ');
  text = text.replace(/\bSection\b|\bSec\b/gi, unitLabel);
  text = text.replace(/\bArticle\b|\bArt\b/gi, 'धारा');
  text = text.replace(/\bFolder\b/gi, 'फोल्डर');
  text = text.replace(/\bTab\b/gi, 'ट्याब');
  text = text.replace(/\bPage\b|\bpg\b/gi, 'पृष्ठ');
  text = text.replace(/\bAct\b/gi, 'ऐन');
  text = text.replace(/\bRule\b|\bRules\b/gi, 'नियमावली');
  text = text.replace(/\bConstitution\b/gi, 'संविधान');
  text = text.replace(/\bMuluki\b/gi, 'मुलुकी');
  text = text.replace(/\bDirective\b|\bDirectives\b/gi, 'निर्देशिका');
  text = text.replace(/\bOnline\b/gi, 'अनलाइन');
  text = text.replace(/\bAI\b|\bAi\b/g, 'एआई');
  text = text.replace(/\bAPI\b|\bApi\b/g, 'एपीआई');
  text = text.replace(/\bSearch\b/gi, 'खोज');
  text = text.replace(/\bPortal\b/gi, 'पोर्टल');
  text = text.replace(/\bStatus\b/gi, 'अवस्था');
  text = text.replace(/\bSchedule\b/gi, 'अनुसूची');
  text = text.replace(/\bNo\.\s*|\bno\.\s*|\bnumber\b/gi, 'नम्बर ');
  text = text.replace(/\bTotal\b/gi, 'जम्मा');
  text = text.replace(/\bDocument\b|\bDocuments\b/gi, 'दस्तावेज');
  text = text.replace(/\bFiles?\b/gi, 'फाइल');
  text = text.replace(/\bMalpot\b/gi, 'मालपोत');
  text = text.replace(/\bNapi\b/gi, 'नापी');
  text = text.replace(/\bPurja\b/gi, 'पुर्जा');
  text = text.replace(/\bLand\b/gi, 'भूमि');
  text = text.replace(/\bCommission\b/gi, 'आयोग');
  text = text.replace(/\bCourt\b/gi, 'अदालत');
  text = text.replace(/\bNotice\b/gi, 'सूचना');
  text = text.replace(/\bGazette\b/gi, 'राजपत्र');
  text = text.replace(/\bSummary\b/gi, 'सारांश');
  text = text.replace(/\bClose\b/gi, 'बन्द');
  text = text.replace(/\bOpen\b/gi, 'खोल्नुहोस्');
  text = text.replace(/\bView\b/gi, 'हेर्नुहोस्');
  text = text.replace(/\bRead\b/gi, 'पढ्नुहोस्');
  text = text.replace(/\bListen\b/gi, 'सुन्नुहोस्');
  text = text.replace(/\bSpeak\b/gi, 'बोल्नुहोस्');
  text = text.replace(/\bStop\b/gi, 'रोक्नुहोस्');
  text = text.replace(/\bHelp\b/gi, 'सहयोग');
  text = text.replace(/\bDownload\b/gi, 'डाउनलोड');
  text = text.replace(/\bUpload\b/gi, 'अपलोड');
  text = text.replace(/\bUpdate\b/gi, 'अद्यावधिक');
  text = text.replace(/\bBack\b/gi, 'पछाडि');
  text = text.replace(/\bNext\b/gi, 'अगाडि');
  text = text.replace(/\bError\b/gi, 'त्रुटि');
  text = text.replace(/\bSuccess\b/gi, 'सफल');
  text = text.replace(/\bLogin\b|\bSign[- ]?In\b/gi, 'साइन इन');
  text = text.replace(/\bLogout\b|\bSign[- ]?Out\b/gi, 'साइन आउट');

  // 11. Remove all bullet markers & list decorators
  text = text.replace(/^[ \t]*[•·●○■◆▪▫★☆※❖➤►▸▹-][ \t]*/gm, ' ');
  text = text.replace(/[•·●○■◆▪▫★☆※❖➤►▸▹]/g, ', ');

  // 12. Scrub ALL asterisks completely
  text = text.replace(/[\*＊]+/g, ' ');

  // 13. Clean dashes into commas so speech pauses naturally
  text = text.replace(/[\u2014\u2013]/g, ', ');
  text = text.replace(/\s+-\s+/g, ', ');
  text = text.replace(/[-_~^#]+/g, ' ');

  // 14. Replace tech symbols with words or natural speech pauses
  text = text.replace(/[&]/g, ' र ');
  text = text.replace(/[%]/g, ' प्रतिशत ');
  text = text.replace(/[+]/g, ' तथा ');
  text = text.replace(/[\/\\]/g, ' वा ');
  text = text.replace(/[:]/g, ', ');
  text = text.replace(/[;]/g, ' । ');
  text = text.replace(/[()[\]{}<>«»"“”'‘’_~^@#]/g, ' ');

  // 15. Strip standalone leading zero digits used as list bullets
  text = text.replace(/(?:^|\n)\s*[०0]+\s+(?=\S)/g, '\n');

  // 16. Eliminate ALL consecutive or single dots
  text = text.replace(/\.{2,}/g, ' । ');
  text = text.replace(/\./g, ' । ');

  // 17. Convert remaining ASCII digits to Devanagari numerals
  text = convertAsciiDigitsToDevanagari(text);

  // 18. Final unit-duplicate cleanup after punctuation flattening
  text = text.replace(/(धारा|उपधारा|दफा|उपदफा|खण्ड|अनुसूची)\s+\1(?=$|[\s,।])/gi, '$1');
  text = text.replace(
    /(धारा|उपधारा|दफा|उपदफा|खण्ड|अनुसूची)\s+([०-९]+[क-ह]?)(?:\s*(?:,|मा|को|अनुसार))?\s+\1\s+\2(?=$|[\s,।])/gi,
    '$1 $2'
  );

  // 19. Normalize punctuation and whitespace for smooth documentary speech flow
  text = text.replace(/[,،]\s*[,،]+/g, ', ');
  text = text.replace(/।\s*।+/g, '। ');
  text = text.replace(/\s+([।,])/g, '$1');
  text = text.replace(/,\s*।/g, '। ');
  text = text.replace(/।\s*,/g, '। ');
  text = text.replace(/^\s*[।,]+\s*/gm, '');
  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/\n\s*\n+/g, '।\n');

  // 20. Sentence-level deduplication so धारा/उपधारा/दफा/उपदफा are NEVER repeated twice
  text = deduplicateSpokenSentences(text);

  return text.trim();
}

function normalizeSpokenSectionId(rawId: string, isConst: boolean): string {
  const ascii = convertDevaDigitsToAscii(String(rawId || ''))
    .replace(/^(?:धारा|दफा|नियम|निर्देशन|बुँदा|अनुसूची)\s*/i, '')
    .trim();
  if (!ascii) return '';
  const xDot1 = ascii.match(/^([0-9]+[क-ह]?)\s*\.\s*1$/);
  if (xDot1) {
    return convertAsciiDigitsToDevanagari(xDot1[1]);
  }
  const xDotY = ascii.match(/^([0-9]+[क-ह]?)\s*\.\s*([0-9]+)$/);
  if (xDotY) {
    const subWord = isConst ? 'उपधारा' : 'उपदफा';
    return `${convertAsciiDigitsToDevanagari(xDotY[1])} ${subWord} ${convertAsciiDigitsToDevanagari(xDotY[2])}`;
  }
  return convertAsciiDigitsToDevanagari(ascii);
}

/**
 * Builds complete, natural spoken Nepali text for a stored legal section record:
 * - Constitution -> "धारा X मा यस्तो लेखिएको छ: ..."
 * - Other PDFs -> "दफा X मा यस्तो लेखिएको छ: ..."
 * - Includes main summary + saved updafas cleanly ONCE (zero duplication between
 *   summaryNepali, updafaSummary, updafaItems, and keyObligations).
 * - Never includes PDF trailing dates or .pdf extensions.
 */
export function buildSectionSpokenNepali(params: {
  pdfName?: string;
  pdfPath?: string;
  folderName?: string;
  recordType?: string;
  sectionId?: string;
  anusuchiId?: string;
  titleName?: string;
  isAnusuchi?: boolean;
  summaryNepali?: string;
  updafaSummary?: string;
  updafaItems?: UpdafaSummaryItem[];
  keyObligations?: string[];
  includeDocNamePrefix?: boolean;
}): string {
  const isConst = isConstitutionDocument({
    pdfName: params.pdfName,
    pdfPath: params.pdfPath,
    folderName: params.folderName,
    recordType: params.recordType,
  });
  const unitWord = isConst ? 'धारा' : 'दफा';
  const subUnitWord = isConst ? 'उपधारा' : 'उपदफा';

  const cleanDocTitle = cleanPdfTitleForSpeech(params.pdfName || '');
  const secId = params.isAnusuchi
    ? normalizeSpokenSectionId(params.anusuchiId || '', isConst)
    : normalizeSpokenSectionId(params.sectionId || '', isConst);

  const cleanTitle = String(params.titleName || '')
    .replace(/^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/, '')
    .trim();

  let intro = '';
  if (params.isAnusuchi) {
    const anuLabel = secId ? `अनुसूची ${secId}` : 'अनुसूची';
    intro = params.includeDocNamePrefix && cleanDocTitle
      ? `${cleanDocTitle} को ${anuLabel} मा यस्तो लेखिएको छ।`
      : `${anuLabel} मा यस्तो लेखिएको छ।`;
  } else if (secId) {
    const titleClause = cleanTitle ? `, ${cleanTitle},` : '';
    intro = params.includeDocNamePrefix && cleanDocTitle
      ? `${cleanDocTitle} को ${unitWord} ${secId}${titleClause} मा यस्तो लेखिएको छ।`
      : `${unitWord} ${secId}${titleClause} मा यस्तो लेखिएको छ।`;
  } else if (cleanTitle) {
    intro = `${cleanTitle} मा यस्तो लेखिएको छ।`;
  }

  const parts: string[] = [];
  if (intro) parts.push(intro);

  let mainSum = String(params.summaryNepali || '').trim();
  // Strip redundant leading "धारा X मा ..." / "दफा X, शीर्षक:" when intro ALREADY announced that exact section
  if (mainSum && intro && secId) {
    const secPattern = escapeRegExp(secId);
    const asciiSecPattern = escapeRegExp(convertDevaDigitsToAscii(secId));
    const idGroup = secPattern === asciiSecPattern ? secPattern : `(?:${secPattern}|${asciiSecPattern})`;
    const redundantLeadRegex = new RegExp(
      `^(?:(?:${escapeRegExp(cleanDocTitle)}\\s*(?:को|अनुसार)\\s*)?(?:धारा|दफा)\\s*${idGroup}(?!\\s*\\()\\s*(?:,\\s*${cleanTitle ? escapeRegExp(cleanTitle) : '[^।:]{1,40}'}\\s*)?(?:मा|को|अनुसार|बमोजिम)?\\s*[,:\\-–—]*\\s*)`,
      'i'
    );
    const strippedMain = mainSum.replace(redundantLeadRegex, '').trim();
    if (strippedMain.length >= 16) {
      mainSum = strippedMain;
    }
  }
  if (mainSum) {
    parts.push(mainSum);
  }

  const updafaSum = String(params.updafaSummary || '').trim();
  const updafaList = Array.isArray(params.updafaItems) ? params.updafaItems : [];

  const seenBodies: string[] = [];
  const seenNorms: string[] = [];
  if (mainSum) {
    for (const s of extractSentencesForDedup(cleanSpokenNepali(mainSum, { isConstitution: isConst }))) {
      seenNorms.push(normalizeForSpeechComparison(s));
      seenBodies.push(stripStructuralUnitLabelsForOverlap(s));
    }
  }

  // Prefer structured updafaItems when present so we don't speak both updafaSummary AND updafaItems for the same clauses
  if (updafaList.length > 0) {
    const spokenItems: string[] = [];
    for (const item of updafaList) {
      const rawLabel = String(item?.label || '').trim();
      const rawItemTitle = String(item?.title || '').trim();
      let rawItemSum = String(item?.summaryNepali || '').trim();
      if (!rawItemSum && !rawItemTitle) continue;

      let niceLabel = rawLabel.replace(/[()]/g, '').trim();
      if (niceLabel && !/(?:उपदफा|उपधारा|खण्ड|बुँदा)/i.test(niceLabel)) {
        niceLabel = `${subUnitWord} ${niceLabel}`;
      } else if (isConst && niceLabel) {
        niceLabel = niceLabel.replace(/उपदफा/gi, 'उपधारा');
      }

      // Avoid repeating "उपधारा १: उपधारा (१) मा ..." or "उपधारा १: (१) ..."
      const numMatch = convertDevaDigitsToAscii(rawLabel).match(/([0-9]+[क-ह]?)/);
      if (numMatch && rawItemSum) {
        const numDeva = escapeRegExp(convertAsciiDigitsToDevanagari(numMatch[1]));
        const numAscii = escapeRegExp(numMatch[1]);
        const numAny = numDeva === numAscii ? numDeva : `(?:${numDeva}|${numAscii})`;
        rawItemSum = rawItemSum
          .replace(
            new RegExp(
              `^(?:(?:उपधारा|उपदफा|खण्ड)\\s*\\(?\\s*${numAny}\\s*\\)?|\\(\\s*${numAny}\\s*\\)|${numAny}\\s*[.)])\\s*(?:मा|को|अनुसार)?\\s*[,:\\-–—]*\\s*`,
              'i'
            ),
            ''
          )
          .trim();
      }

      // Skip redundant rawItemTitle if it just restates niceLabel (e.g. title: "उपधारा १" or "(१)")
      const normNice = normalizeForSpeechComparison(niceLabel);
      const normTitle = normalizeForSpeechComparison(rawItemTitle);
      const effectiveTitle =
        rawItemTitle &&
        normTitle !== normNice &&
        normTitle !== normalizeForSpeechComparison(rawLabel)
          ? rawItemTitle
          : '';

      const obligationsText =
        Array.isArray(item?.obligations) && item.obligations.length > 0
          ? ` मुख्य बुँदा: ${item.obligations.filter(Boolean).join(', ')}।`
          : '';

      const itemLead = [niceLabel, effectiveTitle].filter(Boolean).join(', ');
      const itemFull = `${itemLead ? `${itemLead}: ` : ''}${rawItemSum}${obligationsText}`.trim();

      const cleanedItemPreview = cleanSpokenNepali(itemFull, { isConstitution: isConst });
      if (!isSentenceRedundantWithExisting(cleanedItemPreview, seenNorms, seenBodies)) {
        spokenItems.push(itemFull);
        for (const s of extractSentencesForDedup(cleanedItemPreview)) {
          seenNorms.push(normalizeForSpeechComparison(s));
          seenBodies.push(stripStructuralUnitLabelsForOverlap(s));
        }
      }
    }

    if (spokenItems.length > 0) {
      parts.push(spokenItems.join(' । '));
    }

    // Only append sentences from updafaSummary that are genuinely absent from mainSum & updafaItems
    if (updafaSum) {
      const uniqueUpdafaSentences: string[] = [];
      for (const s of extractSentencesForDedup(cleanSpokenNepali(updafaSum, { isConstitution: isConst }))) {
        if (!isSentenceRedundantWithExisting(s, seenNorms, seenBodies)) {
          uniqueUpdafaSentences.push(s);
          seenNorms.push(normalizeForSpeechComparison(s));
          seenBodies.push(stripStructuralUnitLabelsForOverlap(s));
        }
      }
      if (uniqueUpdafaSentences.length > 0) {
        parts.push(uniqueUpdafaSentences.join(' । '));
      }
    }
  } else if (updafaSum) {
    const uniqueUpdafaSentences: string[] = [];
    for (const s of extractSentencesForDedup(cleanSpokenNepali(updafaSum, { isConstitution: isConst }))) {
      if (!isSentenceRedundantWithExisting(s, seenNorms, seenBodies)) {
        uniqueUpdafaSentences.push(s);
        seenNorms.push(normalizeForSpeechComparison(s));
        seenBodies.push(stripStructuralUnitLabelsForOverlap(s));
      }
    }
    if (uniqueUpdafaSentences.length > 0) {
      parts.push(uniqueUpdafaSentences.join(' । '));
    }
  }

  const obligations = Array.isArray(params.keyObligations)
    ? params.keyObligations.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  if (obligations.length > 0) {
    const missingObs = obligations.filter(o => {
      const cleanedOb = cleanSpokenNepali(o, { isConstitution: isConst });
      return cleanedOb && !isSentenceRedundantWithExisting(cleanedOb, seenNorms, seenBodies);
    });
    if (missingObs.length > 0) {
      parts.push(`मुख्य प्रावधानहरू: ${missingObs.join(', ')}।`);
    }
  }

  return cleanSpokenNepali(parts.join(' '), { isConstitution: isConst });
}

export interface ExtractedDefinitionClause {
  headTerm: string;
  fullText: string;
}

/**
 * Splits a multi-term Nepali legal definition block (e.g. दफा २ परिभाषा) into
 * clean individual "`<Term>` भन्नाले ...। (स्पष्टीकरण: ...।)" clauses so asking for
 * one term's meaning never speaks unrelated terms.
 */
export function extractDefinitionClauses(rawBlock: string): ExtractedDefinitionClause[] {
  const raw = String(rawBlock || '');
  if (!raw || (!raw.includes('भन्नाले') && !raw.includes('भनेको') && !raw.includes('अभिप्राय'))) {
    return [];
  }
  const blocks = raw
    .split(/\r?\n+/)
    .map(b => b.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (blocks.length === 0) return [];

  const clauses: ExtractedDefinitionClause[] = [];
  const quoteHeadRe = /[‘“'"]([^’”'"।]{2,70})[’”'"]\s*(?:भन्नाले|भनेको|अभिप्राय)/g;

  for (const src of blocks) {
    // Match quoted term starts: ‘Term’ भन्नाले | “Term” भन्नाले | 'Term' भन्नाले
    const quotedStarts: Array<{ index: number; headTerm: string }> = [];
    for (const m of src.matchAll(quoteHeadRe)) {
      if (typeof m.index === 'number' && m[1]) {
        quotedStarts.push({ index: m.index, headTerm: m[1].trim() });
      }
    }

    if (quotedStarts.length > 0) {
      for (let i = 0; i < quotedStarts.length; i++) {
        const start = quotedStarts[i].index;
        const end = i + 1 < quotedStarts.length ? quotedStarts[i + 1].index : src.length;
        const chunk = src.slice(start, end).trim();
        if (!chunk) continue;
        // Avoid trailing unclosed next-term quote fragment
        const cleanedChunk = chunk.replace(/\s*[‘“'"][^’”'"।]{1,60}$/, '').trim();
        if (cleanedChunk.length >= 18) {
          clauses.push({
            headTerm: quotedStarts[i].headTerm,
            fullText: cleanedChunk,
          });
        }
      }
      continue;
    }

    // Fallback for unquoted sentence-by-sentence definitions ("मोही भन्नाले ...")
    const unquotedSentences = src
      .split(/(?<=।)\s+/)
      .map(s => s.trim())
      .filter(Boolean);
    for (const sent of unquotedSentences) {
      const m = sent.match(/^([^।,:]{2,50}?)\s+(?:भन्नाले|भनेको)\s+/);
      if (m && m[1]) {
        clauses.push({ headTerm: m[1].trim(), fullText: sent });
      }
    }
  }
  return clauses;
}

function foldForMatch(text: string): string {
  return convertDevaDigitsToAscii(String(text || ''))
    .replace(/संविधान/g, 'संबिधान')
    .replace(/भुमि/g, 'भूमि')
    .replace(/संसोधन/g, 'संशोधन')
    .replace(/बसोबास(?!ी)/g, 'बसोबासी')
    .replace(/ी/g, 'ि')
    .replace(/ू/g, 'ु')
    .replace(/[शष]/g, 'स')
    .replace(/व/g, 'ब')
    .replace(/ण/g, 'न')
    .replace(/ँ/g, 'ं')
    .toLowerCase()
    .replace(/[()[\]{}.,।:;ः'"`“”‘’\-–—/?!|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimCleanlyAtSentenceBoundary(text: string, maxChars: number): string {
  const clean = String(text || '').trim();
  if (!clean || clean.length <= maxChars) return clean;
  const sentences = clean
    .split(/(?<=।)\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  if (sentences.length > 0) {
    // Prefer keeping a complete single sentence up to +160 chars over chopping it mid-clause
    if (sentences[0].length <= maxChars + 160 && sentences[0].endsWith('।')) {
      let acc = sentences[0];
      for (let i = 1; i < sentences.length; i++) {
        if (acc.length + sentences[i].length + 1 <= maxChars) {
          acc = `${acc} ${sentences[i]}`;
        } else {
          break;
        }
      }
      return acc;
    }
  }
  const cut = clean.slice(0, maxChars);
  const lastSentence = cut.lastIndexOf('।');
  if (lastSentence >= 120) {
    return cut.slice(0, lastSentence + 1).trim();
  }
  const lastComma = cut.lastIndexOf(',');
  const lastSpace = cut.lastIndexOf(' ');
  const snapIdx = lastComma > 120 ? lastComma : lastSpace > 100 ? lastSpace : cut.length;
  return `${cut.slice(0, snapIdx).replace(/[,\s।]+$/, '')}।`;
}

const NEPALI_SIMPLE_SUFFIXES = [
  'हरूलाई',
  'हरुलाई',
  'हरूको',
  'हरुको',
  'हरूमा',
  'हरुमा',
  'हरूबाट',
  'हरुबाट',
  'हरूले',
  'हरुले',
  'हरू',
  'हरु',
  'भित्रका',
  'भित्रको',
  'अन्तर्गतका',
  'अन्तर्गतको',
  'सम्बन्धी',
  'सम्बन्धि',
  'बमोजिमको',
  'बमोजिम',
  'अनुसारको',
  'अनुसार',
  'पर्दछ',
  'नुपर्छ',
  'सक्नेछ',
  'हुनेछ',
  'गर्नेछ',
  'गरिनेछ',
  'गर्नुपर्ने',
  'पाउनेछ',
  'लाई',
  'बाट',
  'द्वारा',
  'सँग',
  'संग',
  'माथि',
  'मध्ये',
  'को',
  'का',
  'की',
  'मा',
  'ले',
  'ने',
  'ए',
  'ई',
  'ी',
];

function stemNepaliTokenForUpdafa(token: string): string {
  let t = foldForMatch(token);
  if (!t || t.length <= 3) return t;
  for (const suf of NEPALI_SIMPLE_SUFFIXES) {
    const fSuf = foldForMatch(suf);
    if (fSuf && t.length > fSuf.length + 2 && t.endsWith(fSuf)) {
      t = t.slice(0, t.length - fSuf.length);
      break;
    }
  }
  return t;
}

const COLLOQUIAL_UPDAFA_SYNONYM_GROUPS: string[][] = [
  ['जग्गा', 'जमिन', 'भूमि', 'भुमि', 'खेत', 'पाखो', 'घडेरी'],
  ['पैसा', 'शुल्क', 'दस्तुर', 'रकम', 'कर', 'राजस्व', 'तिर्नुपर्ने', 'फि'],
  ['सजाय', 'दण्ड', 'कैद', 'जेल', 'थुना', 'जरिवाना', 'बिगो'],
  ['हदबन्दी', 'सीमा', 'बिघा', 'रोपनी', 'अधिकतम', 'क्षेत्रफल', 'कट्ठा'],
  ['म्याद', 'हदम्याद', 'दिन', 'महिना', 'वर्ष', 'अवधि', 'समयावधि', 'कहिले'],
  ['निवेदन', 'दरखास्त', 'उजुरी', 'पुनरावेदन', 'निवेदक', 'दावी', 'दाबी'],
  ['कार्यालय', 'मालपोत', 'नापी', 'अड्डा', 'निकाय', 'समिति', 'अधिकारी', 'प्रमुख'],
  ['रोक्का', 'फुकुवा', 'बन्धक', 'दृष्टिबन्धक', 'लिलाम'],
  ['रजिस्ट्रेसन', 'रजिष्ट्रेशन', 'दर्ता', 'पास', 'लिखत', 'नामसारी', 'दाखिल', 'खारेज'],
  ['कित्ताकाट', 'कित्ता', 'नक्सा', 'नापजाँच', 'नाप', 'साँध', 'सिमाना'],
  ['मोही', 'तलसिंग', 'तल्सिङ', 'कूत', 'बाली', 'बाँडफाँड'],
  ['सुकुम्बासी', 'अव्यवस्थित', 'बसोबासी', 'पुर्जा', 'लालपुर्जा', 'धनीपुर्जा'],
  ['परिभाषा', 'भन्नाले', 'अर्थ', 'अभिप्राय', 'भनेको'],
];

const COLLOQUIAL_SYNONYM_MAP = (() => {
  const map = new Map<string, string[]>();
  for (const grp of COLLOQUIAL_UPDAFA_SYNONYM_GROUPS) {
    const folded = grp.map(w => stemNepaliTokenForUpdafa(w)).filter(Boolean);
    for (const f of folded) {
      const others = folded.filter(o => o !== f);
      const prev = map.get(f) || [];
      map.set(f, Array.from(new Set([...prev, ...others])));
    }
  }
  return map;
})();

/**
 * Fallback parser when a dafa has inline "(१) ...", "(२) ..." clauses in `updafaSummary` or `summaryNepali`
 * without a pre-populated `updafaItems` array of >= 2 items.
 */
export function parseInlineUpdafaItemsFallback(
  updafaSummary?: string,
  summaryNepali?: string
): UpdafaSummaryItem[] {
  const combined = [String(updafaSummary || '').trim(), String(summaryNepali || '').trim()]
    .filter(Boolean)
    .join('\n');
  if (!combined) return [];

  // Match starts of "(१)", "(२)", "उपदफा (१)", "उपधारा १", "(१क)" at line/sentence start or after '।'
  const markerRe =
    /(?:^|\n|(?<=।)\s*)(?:(?:उपदफा|उपधारा)\s*)?(\([०-९0-9]+[क-ह]?\)|(?:उपदफा|उपधारा)\s*[०-९0-9]+[क-ह]?)\s*[:.\-–—]?\s*/g;
  const matches = Array.from(combined.matchAll(markerRe));
  if (matches.length < 2) return [];

  const items: UpdafaSummaryItem[] = [];
  const seenNums = new Set<string>();
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (typeof m.index !== 'number') continue;
    const rawLbl = (m[1] || '').trim();
    const numKey = convertDevaDigitsToAscii(rawLbl).replace(/[^\da-z\u0915-\u0939]/gi, '');
    if (!numKey || seenNums.has(numKey)) continue;
    seenNums.add(numKey);

    const start = m.index + m[0].length;
    const end = i + 1 < matches.length && typeof matches[i + 1].index === 'number'
      ? matches[i + 1].index!
      : combined.length;
    const bodyRaw = combined.slice(start, end).replace(/\s+/g, ' ').trim();
    if (bodyRaw.length < 12) continue;

    // Extract optional short clause title before ':' (e.g. "रोक्का राख्ने प्रक्रिया: ...")
    let clauseTitle = '';
    let clauseBody = bodyRaw;
    const colonMatch = bodyRaw.match(/^([^।:]{3,55}):\s*(.+)$/);
    if (colonMatch && colonMatch[1] && colonMatch[2].length >= 12) {
      clauseTitle = colonMatch[1].trim();
      clauseBody = colonMatch[2].trim();
    }

    items.push({
      label: rawLbl,
      title: clauseTitle,
      summaryNepali: clauseBody,
    });
  }
  return items;
}

export interface PinpointUpdafaCandidate {
  item: UpdafaSummaryItem;
  idx: number;
  score: number;
  titleMatched: boolean;
  niceLabel: string;
  cleanTitle: string;
  bodyText: string;
}

export interface PinpointUpdafaSelectionResult {
  picked: PinpointUpdafaCandidate[];
  allCandidates: PinpointUpdafaCandidate[];
  wantsAllUpdafas: boolean;
  isSinglePinpoint: boolean;
  requestedExplicitly: boolean;
}

/**
 * Scores every उपदफा/उपधारा using its `title`, `label`, `summaryNepali`, `obligations`,
 * Nepali stem overlap, colloquial synonyms, and question intent cues so that if the user's
 * question belongs to ONE specific उपदफा (out of e.g. 6), ONLY that matching उपदफा is selected.
 */
export function selectPinpointUpdafasForQuestion(params: {
  queryText: string;
  analyzedQuery?: AnalyzedLegalQuery;
  updafaItems?: UpdafaSummaryItem[];
  updafaSummary?: string;
  summaryNepali?: string;
  subUnitWord?: string;
}): PinpointUpdafaSelectionResult {
  const subUnitWord = params.subUnitWord || 'उपदफा';
  const rawList = Array.isArray(params.updafaItems) ? params.updafaItems : [];
  const substantiveRaw = rawList.filter(u => {
    const s = String(u?.summaryNepali || u?.title || '').trim();
    return s.length > 10;
  });

  const effectiveList =
    substantiveRaw.length >= 2
      ? substantiveRaw
      : (() => {
          const parsedInline = parseInlineUpdafaItemsFallback(params.updafaSummary, params.summaryNepali);
          return parsedInline.length >= 2 ? parsedInline : substantiveRaw;
        })();

  const qRaw = String(params.queryText || '').trim();
  const wantsAllUpdafas =
    /(?:सबै\s*(?:उपदफा|उपधारा|खण्ड|बुँदा)|पूरा\s*(?:दफा|धारा|विवरण|सारांश)|complete\s*(?:section|details?)|all\s*(?:subsections?|clauses?))/iu.test(
      qRaw
    );

  // Extract subject/focus tokens from analyzedQuery OR fallback to tokenizing queryText
  const STOPWORDS = new Set([
    'के', 'हो', 'छ', 'छन्', 'हुन्', 'र', 'तथा', 'वा', 'अथवा', 'मा', 'को', 'का', 'की', 'लाई',
    'बाट', 'द्वारा', 'भने', 'भनेर', 'गर्ने', 'गर्न', 'गरिने', 'हुने', 'कति', 'कहाँ', 'कसरी',
    'कहिले', 'कुन', 'कसले', 'कसको', 'कस्ता', 'कस्तो', 'भन्नाले', 'अनुसार', 'बमोजिम', 'सम्बन्धी',
    'व्यवस्था', 'प्रावधान', 'बारेमा', 'बारे', 'बताउनुहोस्', 'भन्नुहोस्', 'हेर्नुस्', 'हेर्नुहोस्',
    'ऐन', 'नियम', 'नियमावली', 'संविधान', 'संबिधान', 'दफा', 'धारा', 'उपदफा', 'उपधारा',
  ]);

  const rawSubjectTokens =
    params.analyzedQuery && params.analyzedQuery.subjectTokens.length > 0
      ? params.analyzedQuery.subjectTokens
      : foldForMatch(qRaw)
          .split(/\s+/)
          .filter(t => t.length >= 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t));

  const subjectStems = Array.from(
    new Set(rawSubjectTokens.map(stemNepaliTokenForUpdafa).filter(t => t.length >= 2))
  );
  const subjectFoldedPhrase = foldForMatch(
    params.analyzedQuery?.subjectPhrase || rawSubjectTokens.join(' ')
  );
  const focusStems = Array.from(
    new Set(
      (params.analyzedQuery?.intentFocusKeywords || [])
        .map(stemNepaliTokenForUpdafa)
        .filter(t => t.length >= 2)
    )
  );

  const buildCandidate = (item: UpdafaSummaryItem, idx: number, score: number, titleMatched: boolean): PinpointUpdafaCandidate => {
    const rawLbl = String(item.label || '').trim();
    const rawTitle = String(item.title || '').trim();
    const cleanLbl = rawLbl.replace(/[()]/g, '').trim();
    const niceLabel =
      cleanLbl && !/मूल\s*प्रावधान/i.test(cleanLbl)
        ? /(?:उपदफा|उपधारा|खण्ड)/i.test(cleanLbl)
          ? cleanLbl
          : `${subUnitWord} ${cleanLbl}`
        : `${subUnitWord} ${convertAsciiDigitsToDevanagari(String(idx + 1))}`;

    const normNice = normalizeForSpeechComparison(niceLabel);
    const normTitle = normalizeForSpeechComparison(rawTitle);
    const cleanTitle =
      rawTitle &&
      normTitle !== normNice &&
      normTitle !== normalizeForSpeechComparison(rawLbl)
        ? rawTitle
        : '';

    let bodyText = String(item.summaryNepali || '').trim();
    const numMatch = convertDevaDigitsToAscii(rawLbl).match(/([0-9]+[क-ह]?)/);
    if (numMatch && bodyText) {
      const numDeva = escapeRegExp(convertAsciiDigitsToDevanagari(numMatch[1]));
      const numAscii = escapeRegExp(numMatch[1]);
      const numAny = numDeva === numAscii ? numDeva : `(?:${numDeva}|${numAscii})`;
      bodyText = bodyText
        .replace(
          new RegExp(
            `^(?:(?:उपधारा|उपदफा|खण्ड)\\s*\\(?\\s*${numAny}\\s*\\)?|\\(\\s*${numAny}\\s*\\)|${numAny}\\s*[.)])\\s*(?:मा|को|अनुसार)?\\s*[,:\\-–—]*\\s*`,
            'i'
          ),
          ''
        )
        .trim();
    }
    if (!bodyText && cleanTitle) bodyText = cleanTitle;

    return {
      item,
      idx,
      score,
      titleMatched,
      niceLabel,
      cleanTitle,
      bodyText,
    };
  };

  if (effectiveList.length === 0) {
    return {
      picked: [],
      allCandidates: [],
      wantsAllUpdafas,
      isSinglePinpoint: false,
      requestedExplicitly: false,
    };
  }

  // Check explicit requested उपदफा / उपधारा number
  const reqNumRaw =
    params.analyzedQuery?.requestedUpdafaNum ||
    convertDevaDigitsToAscii(qRaw).match(/(?:उपदफा|उपधारा|उप-दफा|उप-धारा)\s*\(?\s*(\d+[क-ह]?)\s*\)?/iu)?.[1] ||
    '';

  if (reqNumRaw) {
    const wantNum = convertDevaDigitsToAscii(reqNumRaw).toLowerCase();
    const exactHitIdx = effectiveList.findIndex(u => {
      const lbl = convertDevaDigitsToAscii(`${u.label || ''} ${u.title || ''}`).toLowerCase();
      return (
        lbl === wantNum ||
        new RegExp(`(?:^|\\(|\\s)${escapeRegExp(wantNum)}(?:\\)|\\s|$)`).test(lbl)
      );
    });
    if (exactHitIdx >= 0) {
      const cand = buildCandidate(effectiveList[exactHitIdx], exactHitIdx, 1000, true);
      return {
        picked: [cand],
        allCandidates: effectiveList.map((u, idx) =>
          buildCandidate(u, idx, idx === exactHitIdx ? 1000 : 0, idx === exactHitIdx)
        ),
        wantsAllUpdafas: false,
        isSinglePinpoint: true,
        requestedExplicitly: true,
      };
    }
  }

  const intent = params.analyzedQuery?.intent;
  const isFeeOrPenaltyQuery =
    intent === 'penalty' ||
    /(?:दस्तुर|शुल्क|पैसा|रकम|जरिवाना|कैद|सजाय|दण्ड|बिगो|हजार|लाख)/iu.test(qRaw);
  const isDeadlineQuery =
    intent === 'limit_time' ||
    /(?:म्याद|हदम्याद|दिन|महिना|वर्ष|कति\s*(?:दिन|समय|अवधि)|कहिले\s*सम्म)/iu.test(qRaw);
  const isLimitQuery =
    /(?:हदबन्दी|बिघा|रोपनी|कट्ठा|वर्ग\s*मिटर|कति\s*(?:जग्गा|हद|सीमा|क्षेत्रफल))/iu.test(qRaw);

  const allCandidates: PinpointUpdafaCandidate[] = effectiveList.map((u, idx) => {
    const titleFold = foldForMatch(u.title || '');
    const titleStems = titleFold
      .split(/\s+/)
      .map(stemNepaliTokenForUpdafa)
      .filter(Boolean);
    const bodyTextRaw = `${u.summaryNepali || ''} ${(u.obligations || []).join(' ')}`;
    const bodyFold = foldForMatch(bodyTextRaw);
    const bodyWordsFold = bodyFold.split(/\s+/).filter(Boolean);
    const bodyStems = new Set(bodyWordsFold.map(stemNepaliTokenForUpdafa).filter(Boolean));
    const fullFold = `${titleFold} ${bodyFold}`.trim();

    let score = 0;
    let titleHitCount = 0;
    let bodyHitCount = 0;

    if (subjectFoldedPhrase && subjectFoldedPhrase.length >= 4) {
      if (titleFold.includes(subjectFoldedPhrase)) {
        score += 180;
        titleHitCount += 2;
      } else if (bodyFold.includes(subjectFoldedPhrase)) {
        score += 95;
      }
    }

    for (const stem of subjectStems) {
      const inTitle =
        titleFold.includes(stem) || titleStems.some(ts => ts === stem || (stem.length >= 4 && ts.includes(stem)));
      const inBody =
        bodyFold.includes(stem) || bodyStems.has(stem) || bodyWordsFold.some(bw => stem.length >= 4 && bw.includes(stem));

      if (inTitle) {
        score += 75;
        titleHitCount++;
      }
      if (inBody) {
        score += 36;
        bodyHitCount++;
      }

      if (!inTitle && !inBody) {
        const syns = COLLOQUIAL_SYNONYM_MAP.get(stem) || [];
        const synInTitle = syns.some(syn => titleFold.includes(syn) || titleStems.includes(syn));
        const synInBody = syns.some(syn => bodyFold.includes(syn) || bodyStems.has(syn));
        if (synInTitle) {
          score += 48;
          titleHitCount++;
        } else if (synInBody) {
          score += 24;
          bodyHitCount++;
        }
      }
    }

    for (const fStem of focusStems) {
      if (titleFold.includes(fStem) || titleStems.includes(fStem)) {
        score += 42;
      } else if (bodyFold.includes(fStem) || bodyStems.has(fStem)) {
        score += 22;
      }
    }

    if (isFeeOrPenaltyQuery && /(?:रुपैयाँ|रुपैया|जरिवाना|कैद|दण्ड|दस्तुर|शुल्क|हजार|लाख|[०-९0-9]+\s*(?:प्रतिशत|%|दिन|महिना|वर्ष))/.test(bodyTextRaw)) {
      score += 24;
    }
    if (isDeadlineQuery && /(?:[०-९0-9]+\s*(?:दिन|महिना|वर्ष)|म्याद|हदम्याद|भित्र)/.test(bodyTextRaw)) {
      score += 24;
    }
    if (isLimitQuery && /(?:बिघा|रोपनी|कट्ठा|हदबन्दी|वर्ग\s*मिटर)/.test(bodyTextRaw)) {
      score += 24;
    }

    if (subjectStems.length >= 2 && titleHitCount + bodyHitCount >= Math.min(subjectStems.length, 3)) {
      score += 35;
    }

    if (score === 0 && idx === 0) {
      score = 4;
    }

    return buildCandidate(u, idx, score, titleHitCount > 0);
  });

  const ranked = [...allCandidates].sort((a, b) => b.score - a.score || a.idx - b.idx);

  if (wantsAllUpdafas) {
    return {
      picked: allCandidates,
      allCandidates,
      wantsAllUpdafas: true,
      isSinglePinpoint: false,
      requestedExplicitly: false,
    };
  }

  const top1 = ranked[0];
  const top2 = ranked[1];

  if (!top2 || top1.score >= 28) {
    const clearTitleLead =
      top1.titleMatched && (!top2 || !top2.titleMatched || top1.score >= top2.score * 1.12);
    const clearScoreMargin =
      !top2 ||
      top2.score < 24 ||
      top1.score >= top2.score + 20 ||
      top1.score >= top2.score * 1.28;

    if (!top2 || clearTitleLead || clearScoreMargin) {
      // Strictly isolate ONLY the single matching updafa!
      return {
        picked: [top1],
        allCandidates,
        wantsAllUpdafas: false,
        isSinglePinpoint: true,
        requestedExplicitly: false,
      };
    }

    // Two updafas genuinely tie on the exact question — return only those 2 in document order
    const pair = [top1, top2].sort((a, b) => a.idx - b.idx);
    return {
      picked: pair,
      allCandidates,
      wantsAllUpdafas: false,
      isSinglePinpoint: false,
      requestedExplicitly: false,
    };
  }

  // Fallback when query tokens didn't strongly match any specific updafa: return top 1–2
  const fallbackPicked = ranked
    .slice(0, 2)
    .filter((x, i) => i === 0 || x.score >= Math.max(18, top1.score * 0.6))
    .sort((a, b) => a.idx - b.idx);

  return {
    picked: fallbackPicked,
    allCandidates,
    wantsAllUpdafas: false,
    isSinglePinpoint: fallbackPicked.length === 1,
    requestedExplicitly: false,
  };
}

/**
 * Builds a concise, pinpoint spoken + display answer for natural voice/text questions:
 * - If user asked for a specific उपदफा/उपधारा OR question clearly belongs to 1 उपदफा (out of many), isolates ONLY that clause.
 * - If user asked a definition ("अर्थ/परिभाषा/भनेको के हो"), extracts ONLY the matching term's definition sentence.
 * - Otherwise picks the Top matching clause/sentences instead of reading 3,000–6,900 chars.
 */
export function buildFocusedQuestionSpokenAndDisplay(params: {
  analyzedQuery: AnalyzedLegalQuery;
  pdfName?: string;
  pdfPath?: string;
  folderName?: string;
  recordType?: string;
  sectionId?: string;
  anusuchiId?: string;
  titleName?: string;
  page?: string;
  isAnusuchi?: boolean;
  summaryNepali?: string;
  updafaSummary?: string;
  updafaItems?: UpdafaSummaryItem[];
  keyObligations?: string[];
  maxSpokenChars?: number;
}): {
  spokenReply: string;
  displayDetail: string;
  selectedLabel: string;
  matchedUpdafaLabel?: string;
  matchedUpdafaTitle?: string;
  conciseSummary?: string;
} {
  const isConst = isConstitutionDocument({
    pdfName: params.pdfName,
    pdfPath: params.pdfPath,
    folderName: params.folderName,
    recordType: params.recordType,
  });
  const unitWord = isConst ? 'धारा' : 'दफा';
  const subUnitWord = isConst ? 'उपधारा' : 'उपदफा';
  const cleanDocTitle = cleanPdfTitleForSpeech(params.pdfName || '');
  const secId = params.isAnusuchi
    ? normalizeSpokenSectionId(params.anusuchiId || '', isConst)
    : normalizeSpokenSectionId(params.sectionId || '', isConst);
  const cleanTitle = String(params.titleName || '')
    .replace(/^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/, '')
    .trim();
  const unitCitation = params.isAnusuchi
    ? secId
      ? `अनुसूची ${secId}`
      : 'अनुसूची'
    : secId
    ? `${unitWord} ${secId}`
    : cleanTitle || unitWord;
  const pageText = convertAsciiDigitsToDevanagari(String(params.page || '1'));
  const maxChars = Math.max(360, params.maxSpokenChars ?? 620);

  const updafaList = Array.isArray(params.updafaItems) ? params.updafaItems : [];
  const mainSum = String(params.summaryNepali || '').trim();
  const updafaSum = String(params.updafaSummary || '').trim();
  const obligations = Array.isArray(params.keyObligations)
    ? params.keyObligations.map(x => String(x || '').trim()).filter(Boolean)
    : [];

  const { analyzedQuery } = params;
  const subjectFoldedTokens = analyzedQuery.subjectTokens.map(foldForMatch).filter(Boolean);
  const subjectFoldedPhrase = foldForMatch(analyzedQuery.subjectPhrase);
  const focusFoldedTokens = analyzedQuery.intentFocusKeywords.map(foldForMatch).filter(Boolean);

  // 1. Definition intent ("अर्थ / परिभाषा / भनेको के हो"): pinpoint ONLY the matching term clause!
  if (analyzedQuery.intent === 'definition') {
    const combinedRawBlocks = [
      ...updafaList.map(u => String(u.summaryNepali || '')),
      mainSum,
      updafaSum,
    ]
      .filter(Boolean)
      .join('\n');
    const extracted = extractDefinitionClauses(combinedRawBlocks);

    if (extracted.length > 0 && subjectFoldedTokens.length > 0) {
      let bestClause: ExtractedDefinitionClause | null = null;
      let bestScore = -1;

      for (const cl of extracted) {
        const headFold = foldForMatch(cl.headTerm);
        const bodyFold = foldForMatch(cl.fullText);
        let sc = 0;

        if (subjectFoldedPhrase && headFold === subjectFoldedPhrase) {
          sc += 650;
        } else if (subjectFoldedPhrase && headFold.includes(subjectFoldedPhrase)) {
          sc += 520;
        }

        let headHits = 0;
        let bodyHits = 0;
        for (const tok of subjectFoldedTokens) {
          if (headFold.includes(tok)) headHits++;
          else if (bodyFold.includes(tok)) bodyHits++;
        }
        if (headHits === subjectFoldedTokens.length) {
          sc += 600;
        } else {
          sc += headHits * 55 + Math.min(20, bodyHits * 10);
        }

        const isCompleteDef =
          /(?:सम्झनु\s*पर्दछ|सम्झनुपर्छ|सम्झनु\s*पर्छ|जनाउँछ|बुझ्नुपर्छ|गर्दछ)/.test(cl.fullText) &&
          /[।.?!]['"”’)]*$/.test(cl.fullText.trim());
        if (isCompleteDef) {
          sc += 120;
        } else {
          sc -= 35;
        }

        if (sc > bestScore) {
          bestScore = sc;
          bestClause = cl;
        }
      }

      if (bestClause && bestScore >= 60) {
        let cleanBody = bestClause.fullText.trim();
        if (!/[।.?!]['"”’)]*$/.test(cleanBody)) {
          const lastEnd = cleanBody.lastIndexOf('।');
          if (lastEnd >= 40) {
            cleanBody = cleanBody.slice(0, lastEnd + 1).trim();
          }
        }
        const leadTitle = cleanTitle && !/परिभाषा/.test(cleanTitle) ? ` (${cleanTitle})` : ' (परिभाषा)';
        const spokenRaw = `${cleanDocTitle ? `${cleanDocTitle} को ` : ''}${unitCitation}${leadTitle} अनुसार, ${cleanBody}`;
        const spokenReply = cleanSpokenNepali(spokenRaw, { isConstitution: isConst });
        return {
          spokenReply,
          displayDetail: `• *${unitCitation}${cleanTitle ? ` — ${cleanTitle}` : ''}* (पृ. ${pageText})\n  ${cleanBody}`,
          selectedLabel: `${unitCitation} (${bestClause.headTerm})`,
          conciseSummary: cleanBody,
        };
      }
    }
  }

  // 2. Pinpoint Single-Updafa Selection (explicit उपदफा नंबर OR smart title+body+synonym matching across up to 6+ updafas)
  const selection = selectPinpointUpdafasForQuestion({
    queryText: analyzedQuery.rawQuery || analyzedQuery.subjectPhrase || '',
    analyzedQuery,
    updafaItems: updafaList,
    updafaSummary: updafaSum,
    summaryNepali: mainSum,
    subUnitWord,
  });

  if (selection.picked.length > 0 && (selection.allCandidates.length >= 2 || selection.requestedExplicitly)) {
    // When 1 single updafa matches (isSinglePinpoint or requestedExplicitly): ONLY speak & show that 1 updafa! Zero mainSum preamble!
    if (selection.picked.length === 1 && (selection.isSinglePinpoint || selection.requestedExplicitly)) {
      const top = selection.picked[0];
      const titleSuffix = top.cleanTitle ? ` (${top.cleanTitle})` : '';
      const trimmedBody = trimCleanlyAtSentenceBoundary(top.bodyText, maxChars - 60);
      const spokenRaw = `${cleanDocTitle ? `${cleanDocTitle} को ` : ''}${unitCitation}${cleanTitle ? ` (${cleanTitle})` : ''}, ${top.niceLabel}${titleSuffix} अनुसार, ${trimmedBody}`;
      const spokenReply = cleanSpokenNepali(trimCleanlyAtSentenceBoundary(spokenRaw, maxChars + 140), {
        isConstitution: isConst,
      });

      return {
        spokenReply,
        displayDetail: `• *${unitCitation}${cleanTitle ? ` — ${cleanTitle}` : ''}* (पृ. ${pageText})\n  - *${top.niceLabel}${top.cleanTitle ? ` (${top.cleanTitle})` : ''}*: ${trimmedBody}`,
        selectedLabel: `${unitCitation} (${top.niceLabel}${top.cleanTitle ? ` — ${top.cleanTitle}` : ''})`,
        matchedUpdafaLabel: top.niceLabel,
        matchedUpdafaTitle: top.cleanTitle,
        conciseSummary: trimmedBody,
      };
    }

    // Multiple updafas genuinely needed (e.g. tied pair or user explicitly asked for all updafas)
    const formattedUpdafas = selection.picked.map(p => {
      const titlePart = p.cleanTitle ? ` (${p.cleanTitle})` : '';
      const bodyPart = selection.wantsAllUpdafas
        ? trimCleanlyAtSentenceBoundary(p.bodyText, 220)
        : p.bodyText;
      return `${p.niceLabel}${titlePart}: ${bodyPart}`;
    });

    const joinedBody = formattedUpdafas.join(' । ');
    const spokenRaw = `${cleanDocTitle ? `${cleanDocTitle} को ` : ''}${unitCitation}${cleanTitle ? `, ${cleanTitle},` : ''} अनुसार: ${joinedBody}`;
    const trimmedSpoken = trimCleanlyAtSentenceBoundary(spokenRaw, selection.wantsAllUpdafas ? maxChars + 360 : maxChars);

    return {
      spokenReply: cleanSpokenNepali(trimmedSpoken, { isConstitution: isConst }),
      displayDetail: `• *${unitCitation}${cleanTitle ? ` — ${cleanTitle}` : ''}* (पृ. ${pageText})\n${formattedUpdafas
        .map(line => `  - ${line}`)
        .join('\n')}`,
      selectedLabel: unitCitation,
      matchedUpdafaLabel: selection.picked[0]?.niceLabel,
      matchedUpdafaTitle: selection.picked[0]?.cleanTitle,
      conciseSummary: trimCleanlyAtSentenceBoundary(joinedBody, maxChars),
    };
  }

  // 3. Single-updafa or prose summary: rank sentences by subject + intent and cap cleanly
  const singleUpdafaBody = selection.picked[0]?.bodyText || updafaList[0]?.summaryNepali?.trim() || '';
  const candidateText = [singleUpdafaBody, mainSum, updafaSum].filter(Boolean).join(' । ');
  const allSentences = candidateText
    .split(/(?<=।)\s+/)
    .map(s => s.trim())
    .filter(s => s.length >= 12);

  let selectedBody = '';
  if (allSentences.length > 2 && (subjectFoldedTokens.length > 0 || focusFoldedTokens.length > 0)) {
    const scoredSents = allSentences.map((s, idx) => {
      const sf = foldForMatch(s);
      let sc = 0;
      if (subjectFoldedPhrase && sf.includes(subjectFoldedPhrase)) sc += 65;
      for (const tok of subjectFoldedTokens) {
        const stem = stemNepaliTokenForUpdafa(tok);
        if (sf.includes(tok) || (stem.length >= 3 && sf.includes(stem))) sc += 30;
      }
      for (const fTok of focusFoldedTokens) {
        if (sf.includes(fTok)) sc += 20;
      }
      if (idx === 0) sc += 8;
      return { s, idx, sc };
    });
    scoredSents.sort((a, b) => b.sc - a.sc || a.idx - b.idx);
    const chosen = scoredSents
      .slice(0, scoredSents[0].sc >= (scoredSents[1]?.sc || 0) + 28 ? 1 : 2)
      .sort((a, b) => a.idx - b.idx);
    selectedBody = chosen.map(c => c.s).join(' ');
  } else {
    selectedBody = candidateText || obligations.slice(0, 2).join('। ');
  }

  if (!selectedBody) {
    selectedBody = `${cleanTitle || unitCitation} सम्बन्धी व्यवस्था उल्लेख छ।`;
  }

  const trimmedBody = trimCleanlyAtSentenceBoundary(selectedBody, maxChars - 80);
  const spokenRaw = `${cleanDocTitle ? `${cleanDocTitle} को ` : ''}${unitCitation}${cleanTitle ? `, ${cleanTitle},` : ''} अनुसार, ${trimmedBody}`;

  return {
    spokenReply: cleanSpokenNepali(trimCleanlyAtSentenceBoundary(spokenRaw, maxChars), {
      isConstitution: isConst,
    }),
    displayDetail: `• *${unitCitation}${cleanTitle ? ` — ${cleanTitle}` : ''}* (पृ. ${pageText})\n  ${trimmedBody}`,
    selectedLabel: unitCitation,
    conciseSummary: trimmedBody,
  };
}


