// Specialized text sanitizer & spoken legal summary builder for natural, fluent Nepali TTS & SpeechSynthesis.
// Guarantees:
// 1. Constitution uses "धारा" ("धारा १ मा यस्तो लेखिएको छ...") and other laws use "दफा" ("दफा १ मा यस्तो लेखिएको छ...").
// 2. Numeric 1.1 / १.१ reads as "धारा १" (Constitution) or "दफा १" (other PDFs), never "१ को १" or "ek point ek".
// 3. Trailing dates after PDF filenames (e.g. २०७२-०६-०३, २०८३-०६-२७, २०८१) and ".pdf" are never spoken.
// 4. All saved updafas are included cleanly ONCE in speech—never repeated across summaryNepali, updafaSummary, updafaItems, or keyObligations.
// 5. Zero "Sunya", "dot", "dasmalab", or "asterisk" spoken artifacts.

import type { UpdafaSummaryItem } from '../types.js';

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

/**
 * Cleans a PDF filename for natural spoken citation:
 * - Removes leading list numbering (e.g. "१.१. ", "१२.८. ", "संगालो-९ - ")
 * - Removes trailing/parenthesized issue/amendment dates (e.g. "(२०७२-०६-०३)", ", २०७५-०५-०१", ", २०८१")
 * - Removes ".pdf" / ".pdf.pdf" extensions
 */
export function cleanPdfTitleForSpeech(rawPdfName: string): string {
  if (!rawPdfName) return '';
  let name = String(rawPdfName).trim();
  if (name.includes('/')) {
    name = name.split('/').pop() || name;
  }
  name = name.replace(/(?:\.pdf)+$/gi, '').trim();
  name = name.replace(/^[•\*\-\s]*(?:संगालो[-\s]*[०-९\d]+\s*[-–:]\s*|[०-९\d]+(?:\.[०-९\d]+)*\.?\s*)/i, '');
  name = name.replace(
    /[\s,]*\(\s*[12०-२][0-9०-९]{3}(?:\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2})?\s*\)\s*$/g,
    ''
  );
  name = name.replace(
    /[\s,]*[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}\s*$/g,
    ''
  );
  name = name.replace(/,\s*[12०-२][0-9०-९]{3}\s*$/g, '');
  name = name.replace(/(?:\.pdf)+$/gi, '').trim();
  return name.replace(/[,\s]+$/, '').trim();
}

/**
 * Strips technical document metadata headers, trailing PDF dates, and citation preambles before speaking.
 */
export function stripPreambleForSpeech(rawText: string): string {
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

  cleaned = cleaned.replace(/\(\s*पृ[\\.०]*\s*[०-९\d]+\s*\)/gi, ' ');
  cleaned = cleaned.replace(/\(\s*पृष्ठ\s*[०-९\d]+\s*\)/gi, ' ');
  cleaned = cleaned.replace(/(?:\.pdf)+\b/gi, ' ');

  return cleaned.trim();
}

/**
 * Cleans any text into crystal-clear, fluent spoken Nepali.
 * Guarantees ZERO "Sunya", "dot", "dasmalab", or "asterisk" pronunciations,
 * no PDF trailing dates, proper धारा (Constitution) vs दफा (other laws) wording,
 * and ZERO repeated sentences/sections after saying धारा / उपधारा / दफा / उपदफा.
 */
export function cleanSpokenNepali(
  rawText: string,
  options?: { isConstitution?: boolean }
): string {
  if (!rawText) return '';

  const inferredConstitution =
    typeof options?.isConstitution === 'boolean'
      ? options.isConstitution
      : /संविधान|संबिधान|constitution/i.test(rawText) &&
        !/\b(?:मालपोत|नापजाँच|भूउपयोग|वन ऐन|मुलुकी|अध्यादेश|नियमावली|निर्देशिका|कार्यविधि)\b/.test(rawText);

  const unitLabel = inferredConstitution ? 'धारा' : 'दफा';
  const subUnitLabel = inferredConstitution ? 'उपधारा' : 'उपदफा';

  let text = stripPreambleForSpeech(String(rawText));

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

  // 6. Remove Devanagari abbreviation sign (॰ U+0970) and parenthesized/standalone zero markers like (०) or ०.
  text = text.replace(/॰/g, ' ');
  text = text.replace(/\(\s*[०0]\s*\)/g, ' ');
  text = text.replace(/^\s*[०0]\s*[.)\-:]\s+/gm, ' ');

  // 7. Strip any PDF title-attached dates ("ऐन २०५९, २०८१-१२-०३") and format remaining body dates cleanly
  text = text.replace(
    /((?:संविधान|संबिधान|ऐन|नियमहरू|नियमावली|निर्देशिका|कार्यविधि|अध्यादेश|आदेश|मापदण्ड|संगालो|संहिता)[^,\n।]{0,45}?)[,\s]+\(?[12०-२][0-9०-९]{3}\s*[-–/]\s*[0-9०-९]{1,2}\s*[-–/]\s*[0-9०-९]{1,2}\)?/gi,
    '$1'
  );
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

  // 9. Expand Nepali abbreviations using Unicode-safe boundary matching
  const PRE = '(^|[\\s,।(\\[\\"\'“‘])';
  text = text.replace(new RegExp(`${PRE}पृ[\\.०]*\\s*(\\d+|[०-९]+)`, 'gi'), '$1पृष्ठ $2');
  text = text.replace(new RegExp(`${PRE}पृ[\\.०]+(?=$|[\\s,।)\\]])`, 'gi'), '$1पृष्ठ ');
  text = text.replace(new RegExp(`${PRE}नं[\\.०]*\\s*(\\d+|[०-९]+)`, 'gi'), '$1नम्बर $2');
  text = text.replace(new RegExp(`${PRE}नं[\\.०]+(?=$|[\\s,।)\\]])`, 'gi'), '$1नम्बर ');
  text = text.replace(new RegExp(`${PRE}क्र[\\.०]*\\s*सं[\\.०]+`, 'gi'), '$1क्रम सङ्ख्या ');
  text = text.replace(new RegExp(`${PRE}द[\\.०]+\\s*(\\d+|[०-९]+)`, 'gi'), `$1${unitLabel} $2`);
  text = text.replace(new RegExp(`${PRE}दफा[\\.०]+`, 'gi'), `$1${unitLabel} `);
  text = text.replace(new RegExp(`${PRE}धारा[\\.०]+`, 'gi'), '$1धारा ');
  text = text.replace(new RegExp(`${PRE}ऐ[\\.०]+`, 'gi'), '$1ऐन ');
  text = text.replace(new RegExp(`${PRE}वि[\\.०]*\\s*सं[\\.०]*`, 'gi'), '$1विक्रम संवत् ');
  text = text.replace(new RegExp(`${PRE}ई[\\.०]*\\s*सं[\\.०]*`, 'gi'), '$1इस्वी संवत् ');
  text = text.replace(new RegExp(`${PRE}आ[\\.०]*\\s*व[\\.०]*`, 'gi'), '$1आर्थिक वर्ष ');
  text = text.replace(new RegExp(`${PRE}ने[\\.०]*\\s*का[\\.०]*\\s*प[\\.०]*`, 'gi'), '$1नेपाल कानुन पत्रिका ');
  text = text.replace(new RegExp(`${PRE}प्रा[\\.०]*\\s*लि[\\.०]*`, 'gi'), '$1प्राइभेट लिमिटेड ');
  text = text.replace(new RegExp(`${PRE}मु[\\.०]*\\s*नं[\\.०]*`, 'gi'), '$1मुद्दा नम्बर ');
  text = text.replace(new RegExp(`${PRE}फै[\\.०]*\\s*नं[\\.०]*`, 'gi'), '$1फैसला नम्बर ');
  text = text.replace(new RegExp(`${PRE}अनु[\\.०]+`, 'gi'), '$1अनुसूची ');
  text = text.replace(new RegExp(`${PRE}न[\\.०]*\\s*पा[\\.०]+`, 'gi'), '$1नगरपालिका ');
  text = text.replace(new RegExp(`${PRE}गा[\\.०]*\\s*पा[\\.०]+`, 'gi'), '$1गाउँपालिका ');
  text = text.replace(new RegExp(`${PRE}जि[\\.०]+`, 'gi'), '$1जिल्ला ');
  text = text.replace(new RegExp(`${PRE}(?:रू|रु)[\\.०]+`, 'gi'), '$1रुपैयाँ ');
  text = text.replace(new RegExp(`${PRE}प्रा[\\.०]+`, 'gi'), '$1प्रावधान ');
  text = text.replace(new RegExp(`${PRE}सं[\\.०]+`, 'gi'), '$1संवत् ');

  // Remove any leftover Devanagari word-ending laaghab zero like "का०प०" or "मा०वि०"
  text = text.replace(/([\u0900-\u0963\u0970-\u097F])०(?=$|[\s,।)0-9०-९])/g, '$1 ');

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
