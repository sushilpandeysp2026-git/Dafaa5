import { convertPreetiSegment, isLikelyPreetiText } from '../services/preetiToUnicode.js';

export interface PositionedPdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontName?: string;
  isBold?: boolean;
}

export interface PdfVisualLine {
  rawText: string;
  softText: string;
  lineId: string;
  items: PositionedPdfItem[];
  y: number;
  avgH: number;
}

export interface ParsedHighlightQuery {
  raw: string;
  leadingId: string;
  tokens: string[];
  softTokens: string[];
  isAnusuchiQuery: boolean;
}

const DEVA_DIGIT_TO_ASCII: Record<string, string> = {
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

const GENERIC_HEADING_WORDS = new Set([
  'दफा',
  'धारा',
  'नियम',
  'उपनियम',
  'उपदफा',
  'उपधारा',
  'खण्ड',
  'निर्देशन',
  'बुँदा',
  'बुदा',
  'अनुसूची',
  'अनुसुची',
  'सम्बन्धी',
  'सम्बन्धि',
  'विषय',
  'व्यवस्था',
  'ब्यवस्था',
  'को',
  'मा',
  'र',
  'वा',
  'तथा',
]);

export function devaToAsciiDigits(text: string): string {
  return String(text || '').replace(/[०-९]/g, d => DEVA_DIGIT_TO_ASCII[d] || d);
}

export function stripZeroWidth(text: string): string {
  return String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function normalizeSoftNepali(raw: string): string {
  return devaToAsciiDigits(stripZeroWidth(raw).normalize('NFC'))
    .toLowerCase()
    .replace(/[ी]/g, 'ि')
    .replace(/[ू]/g, 'ु')
    .replace(/[शष]/g, 'स')
    .replace(/[ँ]/g, 'ं')
    .replace(/[व]/g, 'ब')
    .replace(/[\s\uF000-\uF8FF•●.,/#!$%^&*;:{}=\-_`~()।?[\]'"“”‘’]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPreambleOrFootnoteLine(rawText: string): boolean {
  const clean = devaToAsciiDigits(stripZeroWidth(rawText).normalize('NFC')).trim();
  if (!clean) return true;
  if (/^(?:www\.|https?:\/\/|नेपाल\s*कान[ुू]न\s*आयोग|नेपाल\s*राजपत्र|द्रष्टव्य|नोट\s*:|\*+\s*संशोधन)/i.test(clean)) {
    return true;
  }
  if (/^[0-9]{1,4}$/.test(clean) && clean.length <= 3) {
    // Standalone page header/footer number with no title text
    return true;
  }
  if (/^(?:मूल\s*ऐनको|संशोधन\s*गरेको|प्रमाणीकरण|जारी\s*मिति)/.test(clean)) {
    return true;
  }
  return false;
}

export function parseHighlightQuery(rawQuery: string): ParsedHighlightQuery {
  const raw = stripZeroWidth(String(rawQuery || '')).normalize('NFC').trim();
  if (!raw) {
    return {
      raw: '',
      leadingId: '',
      tokens: [],
      softTokens: [],
      isAnusuchiQuery: false,
    };
  }

  const ascii = devaToAsciiDigits(raw);
  const isAnusuchiQuery = /अनुस[ुू]ची/i.test(ascii);

  let leadingId = '';
  const anusuchiMatch = isAnusuchiQuery
    ? ascii.match(/अनुस[ुू]ची[\s\-–:]*([0-9]{1,3}[क-ह]?(?:[0-9])?)/i)
    : null;
  if (anusuchiMatch) {
    leadingId = anusuchiMatch[1];
  } else {
    const leadMatch = ascii.match(
      /^(?:दफा|धारा|नियम|निर्देशन|बुँदा|बुदा|म[ह]ल)?[\s\-–:]*([0-9]{1,3})\s*([क-ह]?)(?:\s*([0-9]))?(?:\s*\.[0-9]+)?(?=\s*[.)।:\-–—\s]|$)/i
    );
    if (leadMatch) {
      leadingId = `${leadMatch[1]}${leadMatch[2] || ''}${leadMatch[3] || ''}`;
    } else {
      const midMatch = ascii.match(/(?:दफा|धारा|नियम)\s*([0-9]{1,3}[क-ह]?(?:[0-9])?)/i);
      if (midMatch) {
        leadingId = midMatch[1];
      }
    }
  }

  const cleanedForTokens = ascii
    .replace(/^(?:दफा|धारा|नियम|निर्देशन|बुँदा|बुदा|अनुस[ुू]ची)\s*[0-9]{1,3}[क-ह]?(?:[0-9])?\s*[:.\-–—।]?\s*/i, '')
    .replace(/^[0-9]{1,3}[क-ह]?(?:\.[0-9]+)?\s*[:.\-–—।]+\s*/, '');

  const rawTokens = cleanedForTokens
    .replace(/[()[\]{}<>«»,।.:;\-–—_/\\|+'"“”‘’*]+/g, ' ')
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2 && !GENERIC_HEADING_WORDS.has(t));

  const uniqueTokens = Array.from(new Set(rawTokens));
  const softTokens = Array.from(
    new Set(uniqueTokens.map(t => normalizeSoftNepali(t)).filter(t => t.length >= 2))
  );

  return {
    raw,
    leadingId,
    tokens: uniqueTokens,
    softTokens,
    isAnusuchiQuery,
  };
}

function multiplyTransform2D(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function extractLeadingLineSectionId(rawLine: string): string {
  const clean = devaToAsciiDigits(stripZeroWidth(rawLine).normalize('NFC'))
    .replace(/^[\s\uF000-\uF8FF•●\-–—*]+/g, '')
    .trim();
  if (!clean) return '';

  const compactDigits = clean.replace(
    /^([0-9])\s+([0-9])(?:\s+([0-9]))?(?=\s*[^\d])/,
    (_, a, b, c) => `${a}${b}${c || ''}`
  );

  const anuMatch = compactDigits.match(/^अनुस[ुू]ची[\s\-–:]*([0-9]{1,3}[क-ह]?)/i);
  if (anuMatch) return anuMatch[1];

  const m = compactDigits.match(
    /^(?:दफा|धारा|नियम|निर्देशन)?\s*\(?\s*([0-9]{1,3})\s*([क-ह]?)\s*\)?\s*(?:\([0-9क-ह]+\))?\s*[.:ः\uF03A।–-]/
  );
  if (m) {
    return `${m[1]}${m[2] || ''}`;
  }
  const spaceColonMatch = compactDigits.match(
    /^(?:दफा|धारा|नियम|निर्देशन)?\s*([0-9]{1,3})\s*([क-ह]?)\s+[^\d()]{2,80}[:ः\uF03A]/
  );
  if (spaceColonMatch) {
    return `${spaceColonMatch[1]}${spaceColonMatch[2] || ''}`;
  }
  return '';
}

export function buildVisualLines(
  rawItems: any[],
  viewportTransform: number[] | null | undefined,
  finalScale: number,
  _parsedQuery: ParsedHighlightQuery,
  styles: Record<string, any> = {},
  utilTransform?: (m1: number[], m2: number[]) => number[]
): {
  visualLines: PdfVisualLine[];
  devaCharCount: number;
  tocDotCount: number;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { visualLines: [], devaCharCount: 0, tocDotCount: 0 };
  }

  const rawJoined = rawItems.map(it => String(it?.str || '')).join(' ');
  const isPreetiPage = isLikelyPreetiText(rawJoined);
  const vpMatrix = Array.isArray(viewportTransform) && viewportTransform.length >= 6
    ? viewportTransform
    : [1, 0, 0, -1, 0, 842];
  const scaleFactor = finalScale > 0 ? finalScale : 1;

  const positioned: PositionedPdfItem[] = [];
  let devaCharCount = 0;

  for (const it of rawItems) {
    const rawStr = String(it?.str || '');
    if (!rawStr) continue;

    const st = it?.fontName ? styles[it.fontName] : undefined;
    const isEnglishSerif = Boolean(
      st && (st.fontFamily === 'serif' || (st.ascent || 0) > 0.85)
    );
    const isAsciiNumHeader = Boolean(
      st && Math.abs((st.ascent || 0) - 1.081) < 0.03 && /^\d+$/.test(rawStr.trim())
    );

    let decoded = rawStr;
    if (isPreetiPage && !/[\u0900-\u097F]/.test(rawStr) && !isEnglishSerif && !isAsciiNumHeader) {
      decoded = convertPreetiSegment(
        rawStr.replace(/…([^…Ú\n]{1,60})Ú/g, (_, inner) => `‘${inner}’`).replace(/Ù/g, '@@SEMI@@')
      )
        .replace(/@@SEMI@@/g, ';')
        .replace(/([ुू])ृ/g, '$1')
        .replace(/ृ([ुू])/g, '$1');
    }

    const cleanDecoded = stripZeroWidth(decoded);
    const devaMatches = cleanDecoded.match(/[\u0900-\u097F]/g);
    if (devaMatches) devaCharCount += devaMatches.length;

    const tx = Array.isArray(it?.transform) && it.transform.length >= 6
      ? it.transform
      : [1, 0, 0, 1, 0, 0];
    const combined = utilTransform
      ? utilTransform(vpMatrix, tx)
      : multiplyTransform2D(vpMatrix, tx);

    const x = Number.isFinite(combined[4]) ? combined[4] : 0;
    const y = Number.isFinite(combined[5]) ? combined[5] : 0;
    const h = Math.max(
      6,
      Math.hypot(combined[2] || 0, combined[3] || 0) ||
        (Number(it?.height) || 10) * scaleFactor
    );
    const w = Math.max(1, (Number(it?.width) || cleanDecoded.length * 4) * scaleFactor);
    const isBold = Boolean(
      st && /bold|black|heavy|medi/i.test(`${st.fontFamily || ''} ${it?.fontName || ''}`)
    );

    positioned.push({
      str: cleanDecoded,
      x,
      y,
      w,
      h,
      fontName: it?.fontName,
      isBold,
    });
  }

  positioned.sort((a, b) => {
    const dy = a.y - b.y;
    if (Math.abs(dy) <= Math.max(4, Math.min(a.h, b.h) * 0.48)) {
      return a.x - b.x;
    }
    return dy;
  });

  const lineGroups: PositionedPdfItem[][] = [];
  for (const item of positioned) {
    if (!item.str.trim() && item.w <= 2) continue;
    const lastGroup = lineGroups[lineGroups.length - 1];
    if (!lastGroup) {
      lineGroups.push([item]);
      continue;
    }
    const groupY =
      lastGroup.reduce((sum, x) => sum + x.y, 0) / lastGroup.length;
    const groupH =
      lastGroup.reduce((sum, x) => sum + x.h, 0) / lastGroup.length;
    if (Math.abs(item.y - groupY) <= Math.max(4, groupH * 0.55)) {
      lastGroup.push(item);
    } else {
      lineGroups.push([item]);
    }
  }

  let tocDotCount = 0;
  const visualLines: PdfVisualLine[] = [];

  for (const group of lineGroups) {
    group.sort((a, b) => a.x - b.x);
    let rawLine = '';
    for (let i = 0; i < group.length; i++) {
      const cur = group[i];
      if (i > 0) {
        const prev = group[i - 1];
        const gap = cur.x - (prev.x + prev.w);
        if (gap > Math.max(2, cur.h * 0.16) && !rawLine.endsWith(' ') && !cur.str.startsWith(' ')) {
          rawLine += ' ';
        }
      }
      rawLine += cur.str;
    }

    const rawText = rawLine.replace(/\s+/g, ' ').trim();
    if (!rawText) continue;

    if (/\.{4,}|…{2,}|(?:\.\s){4,}/.test(rawText)) {
      tocDotCount += 1;
    }

    const avgY = group.reduce((s, x) => s + x.y, 0) / group.length;
    const avgH = group.reduce((s, x) => s + x.h, 0) / group.length;

    visualLines.push({
      rawText,
      softText: normalizeSoftNepali(rawText),
      lineId: extractLeadingLineSectionId(rawText),
      items: group,
      y: avgY,
      avgH,
    });
  }

  return { visualLines, devaCharCount, tocDotCount };
}

export function pickBestHeaderLine(
  visualLines: PdfVisualLine[],
  parsedQuery: ParsedHighlightQuery
): PdfVisualLine | undefined {
  if (!parsedQuery || (!parsedQuery.leadingId && parsedQuery.softTokens.length === 0)) {
    return undefined;
  }

  let bestLine: PdfVisualLine | undefined;
  let bestScore = 0;
  const leadNorm = devaToAsciiDigits(parsedQuery.leadingId || '').toLowerCase();

  for (const line of visualLines) {
    if (isPreambleOrFootnoteLine(line.rawText)) continue;
    // Skip TOC lines with trailing dot leaders + page numbers
    if (/\.{4,}|(?:\.\s){4,}/.test(line.rawText)) continue;

    let score = 0;
    const lineIdNorm = devaToAsciiDigits(line.lineId || '').toLowerCase();

    if (leadNorm) {
      if (lineIdNorm === leadNorm) {
        score += 120;
      } else if (
        lineIdNorm &&
        leadNorm.replace(/[^0-9]/g, '') &&
        lineIdNorm === leadNorm.replace(/[^0-9]/g, '')
      ) {
        score += 45;
      } else if (
        line.softText.startsWith(`${leadNorm} `) ||
        new RegExp(`(?:^|\\s)(?:दफा|धारा|नियम|अनुसुचि)\\s*${leadNorm}(?:\\s|$)`).test(line.softText)
      ) {
        score += 65;
      }
    }

    let tokenHits = 0;
    for (const tok of parsedQuery.softTokens) {
      if (line.softText.includes(tok)) {
        tokenHits += 1;
      }
    }
    if (tokenHits > 0) {
      score += tokenHits * 26;
      if (tokenHits === parsedQuery.softTokens.length) {
        score += 35;
      }
    }

    if (parsedQuery.isAnusuchiQuery && /अनुस[ुू]ची/.test(devaToAsciiDigits(line.rawText))) {
      score += 55;
    }

    // Structural heading bonus (section colon or anusuchi title or bold header)
    if (/[:ः\uF03A]/.test(line.rawText)) {
      score += 18;
    }
    if (line.items.some(it => it.isBold)) {
      score += 10;
    }
    // Slight preference for compact heading lines rather than long body paragraphs
    if (line.rawText.length <= 110) {
      score += 8;
    } else if (line.rawText.length > 210) {
      score -= 18;
    }

    // Require strong confidence: either leadingId matched cleanly OR >=2 tokens / full token match
    const passesThreshold =
      (leadNorm && (lineIdNorm === leadNorm || score >= 95)) ||
      (!leadNorm && tokenHits >= Math.min(2, Math.max(1, parsedQuery.softTokens.length)) && score >= 52);

    if (passesThreshold && score > bestScore) {
      bestScore = score;
      bestLine = line;
    }
  }

  return bestLine;
}

export function selectHeaderItemsOnLine(
  line: PdfVisualLine,
  parsedQuery: ParsedHighlightQuery
): PositionedPdfItem[] {
  if (!line || !Array.isArray(line.items) || line.items.length === 0) return [];

  // If the heading line ends with a colon (`:` or `ः`) and body text continues on the same line,
  // highlight ONLY from the start of the line up to and including the colon.
  const colonIdx = line.items.findIndex(it => /[:ः\uF03A]/.test(it.str));
  if (colonIdx >= 0 && colonIdx < line.items.length - 1) {
    const upToColon = line.items.slice(0, colonIdx + 1);
    if (upToColon.length > 0) {
      return upToColon;
    }
  }

  // If line is short/compact, highlight the whole visual header line
  if (line.rawText.length <= 95) {
    return line.items;
  }

  const matched = line.items.filter(it => {
    const soft = normalizeSoftNepali(it.str);
    if (!soft) return false;
    if (parsedQuery.leadingId && soft.includes(devaToAsciiDigits(parsedQuery.leadingId))) {
      return true;
    }
    return parsedQuery.softTokens.some(t => soft.includes(t) || t.includes(soft));
  });

  return matched.length > 0 ? matched : line.items;
}
