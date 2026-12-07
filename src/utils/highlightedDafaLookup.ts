import type { LegalRow, StoredDafaSummaryRecord, UpdafaSummaryItem } from '../types';
import {
  buildCanonicalDafaLookupIndex,
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
} from './summaryDocIds';
import { devaToNum, toDeva } from './markdownUtils';
import { toPhysicalPdfPage } from './pdfPageMap';
import {
  hasCleanUpdafaSummary,
  isDirtyOrIncompleteDafaRecord,
  sanitizeUpdafaItemsList,
} from './summarySanitizer';
import {
  canonicalPdfKey,
  getDisplaySectionId,
  getDisplaySectionPage,
  getDisplaySectionTitle,
  isAnusuchiRow,
} from './urlUtils';

export interface HighlightedDafaSummaryResult {
  row: LegalRow;
  record: StoredDafaSummaryRecord;
  headerLabel: string;
  summaryNepali: string;
  keyObligations: string[];
  updafaSummary?: string;
  updafaItems?: UpdafaSummaryItem[];
  pageLabel: string;
}

function devaToAsciiDigits(s: string): string {
  return (s || '').replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)));
}

function stripZeroWidth(s: string): string {
  return (s || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function normalizeStr(s: string): string {
  return devaToAsciiDigits(stripZeroWidth(s).normalize('NFC'))
    .replace(/[()[\]{}.,।:;ः'"`\-–—/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function softDevaStr(s: string): string {
  return normalizeStr(s)
    .replace(/ी/g, 'ि')
    .replace(/ू/g, 'ु')
    .replace(/[शष]/g, 'स')
    .replace(/ँ/g, 'ं')
    .replace(/व/g, 'ब');
}

const QUERY_STOP_WORDS = new Set([
  'धारा',
  'दफा',
  'नियम',
  'निर्देशन',
  'बुँदा',
  'महल',
  'अनुसूची',
  'को',
  'का',
  'की',
  'र',
  'तथा',
  'वा',
  'मा',
  'सम्बन्धी',
  'गर्ने',
  'हुने',
  'लागि',
]);

function extractParsedQuery(raw: string): {
  leadingId: string;
  titleNorm: string;
  tokens: string[];
} {
  const clean = devaToAsciiDigits((raw || '').normalize('NFC')).trim();
  if (!clean) return { leadingId: '', titleNorm: '', tokens: [] };

  let leadingId = '';
  const schM = clean.match(/अनुसूची[\s–-]*([0-9]+[क-ह]?)/);
  if (schM) {
    leadingId = `अनुसूची-${schM[1]}`;
  } else {
    const cleanedPrefix = clean.replace(/^(?:दफा|धारा|नियम|बुँदा)\s+/i, '');
    const secM = cleanedPrefix.match(/^([0-9]+[क-ह]?)\s*(?:\([0-9क-ह]+\))?\s*[.):ः–-]?/);
    if (secM) leadingId = secM[1];
  }

  const titleOnly = clean
    .replace(/^(?:अनुसूची[\s–-]*[0-9]+[क-ह]?\s*[:.\-–]*\s*)+/, '')
    .replace(/^(?:(?:दफा|धारा|नियम|बुँदा)\s+)?[0-9]+[क-ह]?(?:\([0-9क-ह]+\))?\s*[.):ः–-]*\s*/, '')
    .trim();

  const titleNorm = normalizeStr(titleOnly);
  const tokens = titleNorm
    .split(' ')
    .filter(t => t.length >= 2 && !QUERY_STOP_WORDS.has(t))
    .slice(0, 10);

  return { leadingId, titleNorm, tokens };
}

function extractRowNormalizedId(row: LegalRow): { isAnu: boolean; idNorm: string } {
  const isAnu = isAnusuchiRow(row);
  const rawAnu = devaToAsciiDigits((row.anusuchi_id || '').trim());
  if (isAnu || rawAnu) {
    const m = rawAnu.match(/([0-9]+[क-ह]?)/);
    return { isAnu: true, idNorm: m ? `अनुसूची-${m[1]}` : rawAnu };
  }

  const rawSec = devaToAsciiDigits((row.section_id || '').trim());
  const cleanedSec = rawSec.replace(/^(?:दफा|धारा|नियम|बुँदा)\s+/i, '');
  const secM = cleanedSec.match(/^([0-9]+[क-ह]?)/);
  if (secM) {
    return { isAnu: false, idNorm: secM[1] };
  }

  const titleClean = devaToAsciiDigits((row.title_name || '').trim());
  const titleM = titleClean.match(/^([0-9]+[क-ह]?)\s*[.):ः–-]/);
  return { isAnu: false, idNorm: titleM ? titleM[1] : '' };
}

function findCleanDafaRecord(
  row: LegalRow,
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>
): StoredDafaSummaryRecord | undefined {
  const direct = cachedDafaMap.get(buildDafaSummaryDocId(row));
  if (direct && (!isDirtyOrIncompleteDafaRecord(direct) || hasCleanUpdafaSummary(direct))) {
    if (hasCleanUpdafaSummary(direct)) return direct;
  }

  const index = buildCanonicalDafaLookupIndex(cachedDafaMap.values());
  const best = findBestDafaRecordForRow(row, cachedDafaMap, index);
  if (best && (!isDirtyOrIncompleteDafaRecord(best) || hasCleanUpdafaSummary(best))) {
    return best;
  }
  return undefined;
}

export function findHighlightedDafaSummary(params: {
  pdfPath: string;
  physicalPage: number;
  highlightText?: string;
  matchedLineText?: string;
  requireExactPage?: boolean;
  allRows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
}): HighlightedDafaSummaryResult | null {
  const {
    pdfPath,
    physicalPage,
    highlightText,
    matchedLineText,
    requireExactPage = false,
    allRows,
    cachedDafaMap,
  } = params;
  if (!pdfPath || !cachedDafaMap || cachedDafaMap.size === 0 || allRows.length === 0) {
    return null;
  }

  const queryRaw = (highlightText || '').trim();
  const lineRaw = (matchedLineText || '').trim();
  if (!queryRaw && !lineRaw) return null;

  const parsedQuery = extractParsedQuery(queryRaw);
  const parsedLine = extractParsedQuery(lineRaw);
  if (!parsedQuery.leadingId && parsedQuery.tokens.length === 0 && !parsedLine.leadingId) {
    return null;
  }

  const directRows = allRows.filter(r => r.pdf_path === pdfPath);
  const candidateRows =
    directRows.length > 0
      ? directRows
      : allRows.filter(
          r => canonicalPdfKey(r.pdf_path || r.pdf_name) === canonicalPdfKey(pdfPath)
        );
  if (candidateRows.length === 0) return null;

  let bestRow: LegalRow | null = null;
  let bestScore = -1;

  for (const row of candidateRows) {
    const { idNorm } = extractRowNormalizedId(row);
    const displayTitle = getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || '';
    const rowTitleNorm = normalizeStr(displayTitle);
    const rowRawPage = devaToNum(getDisplaySectionPage(row) || '1');
    const rowPhysPage = toPhysicalPdfPage(row.pdf_path || pdfPath, rowRawPage);
    const pageDiff = Math.abs(rowPhysPage - physicalPage);

    if (requireExactPage && pageDiff !== 0) {
      continue;
    }

    let score = 0;

    if (parsedQuery.leadingId && idNorm && parsedQuery.leadingId === idNorm) {
      score += 120;
    }
    if (parsedLine.leadingId && idNorm && parsedLine.leadingId === idNorm) {
      score += 80;
    }

    const rowTitleSoft = softDevaStr(displayTitle);
    const queryTitleSoft = softDevaStr(parsedQuery.titleNorm);

    if (parsedQuery.titleNorm && rowTitleNorm) {
      if (parsedQuery.titleNorm === rowTitleNorm || (queryTitleSoft && queryTitleSoft === rowTitleSoft)) {
        score += 95;
      } else if (
        parsedQuery.titleNorm.length >= 4 &&
        (rowTitleNorm.includes(parsedQuery.titleNorm) ||
          parsedQuery.titleNorm.includes(rowTitleNorm) ||
          (queryTitleSoft.length >= 4 &&
            (rowTitleSoft.includes(queryTitleSoft) || queryTitleSoft.includes(rowTitleSoft))))
      ) {
        score += 70;
      }
    }

    if (parsedQuery.tokens.length > 0 && rowTitleNorm) {
      let hits = 0;
      for (const tok of parsedQuery.tokens) {
        if (rowTitleNorm.includes(tok) || rowTitleSoft.includes(softDevaStr(tok))) hits++;
      }
      if (hits > 0) {
        score += hits * 24;
      }
    }

    if (parsedLine.tokens.length > 0 && rowTitleNorm) {
      let lineHits = 0;
      for (const tok of parsedLine.tokens) {
        if (rowTitleNorm.includes(tok) || rowTitleSoft.includes(softDevaStr(tok))) lineHits++;
      }
      if (lineHits > 0) {
        score += lineHits * 14;
      }
    }

    if (pageDiff === 0) {
      score += 45;
    } else if (pageDiff === 1) {
      score += 20;
    } else if (pageDiff > 4) {
      score -= 60;
    }

    if (score > bestScore) {
      bestScore = score;
      bestRow = row;
    }
  }

  const minThreshold = requireExactPage ? 85 : 65;
  if (!bestRow || bestScore < minThreshold) {
    return null;
  }

  const record = findCleanDafaRecord(bestRow, cachedDafaMap);
  const cleanUpdafa = hasCleanUpdafaSummary(record);
  if (!record || (!record.summaryNepali?.trim() && !cleanUpdafa)) {
    return null;
  }

  const isAnu = isAnusuchiRow(bestRow);
  const rawSecLabel = getDisplaySectionId(bestRow);
  const rawTitleLabel = getDisplaySectionTitle(bestRow);
  const cleanSecLabel = rawSecLabel.replace(/[.\s]+$/, '').trim();
  const cleanTitleLabel =
    rawTitleLabel
      .replace(/^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+[क-ह]?\s*[.:ः–-]+\s*)/, '')
      .trim() || rawTitleLabel;
  const headerLabel =
    cleanSecLabel && cleanTitleLabel
      ? isAnu
        ? `${cleanSecLabel} — ${cleanTitleLabel}`
        : `दफा ${cleanSecLabel} — ${cleanTitleLabel}`
      : cleanTitleLabel || cleanSecLabel || record.titleName || 'दफा विवरण';

  const rawPage = getDisplaySectionPage(bestRow);
  const pageLabel = rawPage ? `पृष्ठ ${toDeva(rawPage)}` : '';
  const updafaSummary = record.updafaSummary?.trim() || undefined;
  const updafaItems = sanitizeUpdafaItemsList(record.updafaItems);

  return {
    row: bestRow,
    record,
    headerLabel,
    summaryNepali: record.summaryNepali?.trim() || '',
    keyObligations: Array.isArray(record.keyObligations)
      ? record.keyObligations.filter(Boolean)
      : [],
    ...(updafaSummary ? { updafaSummary } : {}),
    ...(updafaItems.length > 0 ? { updafaItems } : {}),
    pageLabel,
  };
}
