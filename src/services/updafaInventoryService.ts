import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {
  DocumentSummary,
  LegalRow,
  PdfUpdafaInventoryRecord,
  SectionUpdafaCountEntry,
  StoredDafaSummaryRecord,
  UpdafaScanStatus,
} from '../types.js';
import { resolvePdfBuffer } from './pdfResolver.js';
import { convertPreetiPageToUnicode, isLikelyPreetiText } from './preetiToUnicode.js';
import { readRepoLiveState } from './pdfSubmissionServer.js';
import {
  readAllSummariesFromTurso,
  readUpdafaInventoryFromTurso,
  upsertUpdafaInventoryToTursoAndGitHub,
} from './tursoGitHubStore.js';
import { toPhysicalPdfPage } from '../utils/pdfPageMap.js';
import {
  canonicalPdfKey,
  compareLegalRows,
  devaDigitsToAscii,
  isAnusuchiRow,
} from '../utils/urlUtils.js';
import {
  buildCanonicalSectionKey,
  buildDafaSummaryDocId,
} from '../utils/summaryDocIds.js';
import {
  hasCleanUpdafaSummary,
  hasCorruptedPdfCmap,
  isDirtyOrIncompleteDafaRecord,
} from '../utils/summarySanitizer.js';

const SERVICE_DIR =
  typeof import.meta.dirname === 'string' && import.meta.dirname
    ? import.meta.dirname
    : typeof import.meta.url === 'string' && import.meta.url
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd();
const PROJECT_ROOT = path.resolve(SERVICE_DIR, '../..');
const BASE_DOCUMENTS_SUMMARY_FILE = path.resolve(PROJECT_ROOT, 'src/data/documents_summary.json');
const BASE_ALL_ROWS_FILE = path.resolve(PROJECT_ROOT, 'src/data/all_rows.json');

function toDevaNum(n: number | string): string {
  const digits = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
  return String(n).replace(/[0-9]/g, d => digits[parseInt(d, 10)] ?? d);
}

function normalizeSectionNumberToken(raw: string): string {
  const ascii = devaDigitsToAscii(raw || '').trim();
  const m = ascii.match(/([0-9]+(?:\s*[क-ह])?)/);
  return m ? m[1].replace(/\s+/g, '') : '';
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLinesFromPageContent(items: any[]): string[] {
  let lastY: number | null = null;
  const lines: string[] = [];
  let currentLine: string[] = [];

  for (const item of items) {
    const str = typeof item?.str === 'string' ? item.str.replace(/[\uE000-\uF8FF]/g, ' ') : '';
    if (!str.trim()) continue;
    const y = Array.isArray(item?.transform) ? item.transform[5] : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
      const joined = currentLine.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) lines.push(joined);
      currentLine = [str];
    } else {
      currentLine.push(str);
    }
    if (y !== null) lastY = y;
  }
  const tail = currentLine.join(' ').replace(/\s+/g, ' ').trim();
  if (tail) lines.push(tail);
  return lines;
}

interface ExtractedPdfPages {
  totalPages: number;
  pages: { page: number; lines: string[]; text: string }[];
  hasUsableUnicodeText: boolean;
  isPreetiConverted: boolean;
  corruptedCmap: boolean;
}

async function extractAllPagesText(buffer: Buffer): Promise<ExtractedPdfPages> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const totalPages = pdfDoc.numPages || 1;
    const pages: { page: number; lines: string[]; text: string }[] = [];
    let isPreetiConverted = false;
    let totalNonSpace = 0;
    let totalDevChars = 0;
    let totalPuaChars = 0;
    let sampleForCmap = '';

    for (let p = 1; p <= totalPages; p++) {
      const pageObj = await pdfDoc.getPage(p);
      const content = await pageObj.getTextContent();
      let lines = extractLinesFromPageContent((content.items || []) as any[]);
      let pageText = lines.join('\n').trim();

      if (pageText && isLikelyPreetiText(pageText)) {
        lines = lines.map(ln => convertPreetiPageToUnicode(ln).trim()).filter(Boolean);
        pageText = lines.join('\n').trim();
        isPreetiConverted = true;
      }

      pages.push({ page: p, lines, text: pageText });

      const nonSpace = pageText.replace(/\s+/g, '');
      totalNonSpace += nonSpace.length;
      totalDevChars += (nonSpace.match(/[\u0900-\u097F]/g) || []).length;
      totalPuaChars += (nonSpace.match(/[\uE000-\uF8FF]/g) || []).length;
      if (sampleForCmap.length < 15000 && pageText) {
        sampleForCmap += '\n' + pageText.slice(0, 1500);
      }
    }

    const devRatio = totalNonSpace > 0 ? totalDevChars / totalNonSpace : 0;
    const puaRatio = totalNonSpace > 0 ? totalPuaChars / totalNonSpace : 0;
    const corruptedCmap = hasCorruptedPdfCmap(sampleForCmap);
    // Note: For structural subclause counting `(१), (२), (३)...`, PDFs with Devanagari
    // text and intact digits/parentheses are fully countable even if minor CMap matra
    // swaps (e.g. मम/मि) or occasional PUA bullet icons exist.
    const hasUsableUnicodeText =
      totalNonSpace >= 200 && devRatio >= 0.2 && puaRatio < 0.05;

    return {
      totalPages,
      pages,
      hasUsableUnicodeText,
      isPreetiConverted,
      corruptedCmap,
    };
  } finally {
    await pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}

interface PageLine {
  page: number;
  line: string;
}

function findSectionLineIndex(
  lines: PageLine[],
  row: LegalRow,
  minIndex = 0
): number {
  const secAscii = normalizeSectionNumberToken(row.section_id || '');
  const secDeva = secAscii.replace(/[0-9]+/g, m => toDevaNum(m));
  const titleWords = (row.title_name || '')
    .replace(/[।,:;\-\(\)\[\]०-९0-9]+/g, ' ')
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length >= 3)
    .slice(0, 3);

  const numTokens = Array.from(new Set([secDeva, secAscii].filter(Boolean)));
  const startRegexes = numTokens.map(
    tok =>
      new RegExp(
        `^(?:दफा|धारा|नियम|उपनियम|बुँदा|निर्देशन)?\\s*${escapeRegExp(tok)}\\s*(?:[\\.:\\)\\-–—]|\\s+[^०-९0-9\\(\\)])`
      )
  );
  const inlineRegexes = numTokens.map(
    tok =>
      new RegExp(
        `(?:^|[।\\s])(?:दफा|धारा|नियम)\\s*${escapeRegExp(tok)}\\b|\\b${escapeRegExp(tok)}\\s*\\.\\s*(?:${titleWords.map(escapeRegExp).join('|') || '[^\\s]{2,}'})`
      )
  );

  // Pass 1: Look for line-start section number + matching title keyword
  if (numTokens.length > 0 && titleWords.length > 0) {
    for (let i = minIndex; i < lines.length; i++) {
      const ln = lines[i].line.trim();
      if (startRegexes.some(rx => rx.test(ln)) && titleWords.some(w => ln.includes(w))) {
        return i;
      }
    }
  }

  // Pass 2: Look for line-start section number marker (e.g. "१२. ..." or "दफा १२.")
  if (numTokens.length > 0) {
    for (let i = minIndex; i < lines.length; i++) {
      const ln = lines[i].line.trim();
      if (startRegexes.some(rx => rx.test(ln))) {
        return i;
      }
    }
  }

  // Pass 3: Inline section heading or exact title phrase match
  if (titleWords.length >= 2) {
    const phrase = titleWords.slice(0, 2).join(' ');
    for (let i = minIndex; i < lines.length; i++) {
      const ln = lines[i].line.trim();
      if (inlineRegexes.some(rx => rx.test(ln)) || ln.includes(phrase)) {
        return i;
      }
    }
  }

  return -1;
}

function findAnyNextSectionHeadingIndex(
  lines: PageLine[],
  currentSectionToken: string,
  minIndex: number
): number {
  const genericHeadingRe =
    /^(?:दफा|धारा|नियम|उपनियम|बुँदा|निर्देशन)?\s*([०-९0-9]{1,3}(?:\s*[क-ह])?)\s*\.\s*(?:[^\s(]|$)/;
  for (let i = minIndex; i < lines.length; i++) {
    const ln = lines[i].line.trim();
    const m = ln.match(genericHeadingRe);
    if (!m) continue;
    const foundTok = normalizeSectionNumberToken(m[1]);
    if (foundTok && foundTok !== currentSectionToken) {
      return i;
    }
  }
  return -1;
}

const REF_PREFIX_RE =
  /(?:उपदफा|उपनियम|उपधारा|दफा|धारा|नियम|खण्ड|खण्ड\s*\([क-ह]\)|अनुसूची|र|वा|तथा|देखि|सम्म|अन्तर्गत|बमोजिम|बमोत्तजम|अनुसार)\s*$/;
const REF_SUFFIX_RE =
  /^\s*(?:बमोजिम|बमोत्तजम|अनुसार|मा\b|को\b|का\b|की\b|ले\b|लाई\b|बाट\b|माथि\b|अन्तर्गत\b|अन्तर्यत\b|विपरीत\b|र\b|वा\b|तथा\b|देखि\b|सम्म\b|भनेको\b)/;

/**
 * Extracts valid sequential Nepali subclauses `(१), (२), (३)...` (including amended suffixes like `(२क)`)
 * inside a single sliced section text block, filtering out cross-references and years.
 */
function extractMonotonicUpdafasFromText(sectionText: string): {
  count: number;
  labels: string[];
} {
  const clean = (sectionText || '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length < 12) {
    return { count: 0, labels: [] };
  }

  // Match parenthetical 1-2 digit subclauses with optional Devanagari suffix e.g. (१), (२क), (12)
  const markerRe = /\(\s*([०-९0-9]{1,2})\s*([क-ह])?\s*\)/g;
  const candidates: Array<{
    num: number;
    suffix: string;
    label: string;
    index: number;
    endIndex: number;
    before: string;
    after: string;
  }> = [];

  let match: RegExpExecArray | null;
  while ((match = markerRe.exec(clean)) !== null) {
    const rawNum = devaDigitsToAscii(match[1]);
    const num = parseInt(rawNum, 10);
    if (!Number.isFinite(num) || num < 1 || num > 60) continue;
    const suffix = (match[2] || '').trim();
    const index = match.index;
    const endIndex = index + match[0].length;
    const before = clean.slice(Math.max(0, index - 30), index);
    const after = clean.slice(endIndex, Math.min(clean.length, endIndex + 30));

    // Reject obvious cross-references like "उपदफा (२) बमोजिम" or "दफा ५ को (१) मा"
    if (REF_PREFIX_RE.test(before)) continue;
    if (REF_SUFFIX_RE.test(after)) continue;

    const label = `(${toDevaNum(num)}${suffix})`;
    candidates.push({ num, suffix, label, index, endIndex, before, after });
  }

  if (candidates.length === 0) {
    return { count: 0, labels: [] };
  }

  // Find first valid "(१)" anchor
  const firstOneIdx = candidates.findIndex(c => c.num === 1 && !c.suffix);
  if (firstOneIdx === -1) {
    return { count: 0, labels: [] };
  }

  const foundLabels: string[] = [candidates[firstOneIdx].label];
  const seenSet = new Set<string>([candidates[firstOneIdx].label]);
  let currentMain = 1;
  let lastEnd = candidates[firstOneIdx].endIndex;

  for (let i = firstOneIdx + 1; i < candidates.length; i++) {
    const c = candidates[i];
    // Require at least a few characters of prose between two subclauses so "(१) (२)" lists aren't treated as separate full clauses
    if (c.index - lastEnd < 8 && !c.suffix) continue;

    if (!c.suffix) {
      if (c.num === currentMain + 1) {
        currentMain = c.num;
        if (!seenSet.has(c.label)) {
          seenSet.add(c.label);
          foundLabels.push(c.label);
        }
        lastEnd = c.endIndex;
      } else if (currentMain >= 2 && c.num === currentMain + 2) {
        // Tolerate 1 OCR-dropped number only after (१) and (२) are already established, if followed by prose
        currentMain = c.num;
        if (!seenSet.has(c.label)) {
          seenSet.add(c.label);
          foundLabels.push(c.label);
        }
        lastEnd = c.endIndex;
      }
    } else if (c.num >= 1 && c.num <= currentMain + 1) {
      // Amended subclause like (२क) right after (२)
      if (!seenSet.has(c.label)) {
        seenSet.add(c.label);
        foundLabels.push(c.label);
        lastEnd = c.endIndex;
      }
    }
  }

  // In Nepali statutes, a true subclause breakdown almost always has at least (१) and (२),
  // or explicit "(१)" followed by prose when only "(१)" was written.
  return {
    count: foundLabels.length,
    labels: foundLabels,
  };
}

function getSavedRealUpdafaLabels(rec?: StoredDafaSummaryRecord): string[] {
  if (!rec || isDirtyOrIncompleteDafaRecord(rec) || !hasCleanUpdafaSummary(rec)) {
    return [];
  }
  const items = Array.isArray(rec.updafaItems) ? rec.updafaItems : [];
  if (items.length === 0) return [];
  const realLabels: string[] = [];
  for (const item of items) {
    const lbl = String(item?.label || '').trim();
    if (!lbl || lbl === 'मूल प्रावधान' || /मूल प्रावधान/i.test(lbl)) continue;
    // Extract compact `(१)` style if present, else keep label
    const numMatch = lbl.match(/\(?\s*([०-९0-9]{1,2}[क-ह]?)\s*\)?/);
    if (numMatch) {
      realLabels.push(`(${toDevaNum(devaDigitsToAscii(numMatch[1]))})`);
    } else if (/उपदफा|उपनियम|खण्ड/i.test(lbl)) {
      realLabels.push(lbl);
    }
  }
  return realLabels;
}

export async function loadMergedLiveDocsAndRows(): Promise<{
  documents: DocumentSummary[];
  allRows: LegalRow[];
}> {
  const baseDocs: DocumentSummary[] = fs.existsSync(BASE_DOCUMENTS_SUMMARY_FILE)
    ? (JSON.parse(fs.readFileSync(BASE_DOCUMENTS_SUMMARY_FILE, 'utf8')) as DocumentSummary[])
    : [];
  const baseRows: LegalRow[] = fs.existsSync(BASE_ALL_ROWS_FILE)
    ? (JSON.parse(fs.readFileSync(BASE_ALL_ROWS_FILE, 'utf8')) as LegalRow[])
    : [];

  let liveState: Awaited<ReturnType<typeof readRepoLiveState>> | null = null;
  try {
    liveState = await readRepoLiveState();
  } catch {
    liveState = null;
  }

  const removedSet = new Set(liveState?.removedPaths || []);
  const docsByPath = new Map<string, DocumentSummary>();
  for (const d of baseDocs) {
    if (!removedSet.has(d.path)) docsByPath.set(d.path, d);
  }
  for (const up of liveState?.approvedUploads || []) {
    if (!removedSet.has(up.path)) docsByPath.set(up.path, up);
  }

  const customRows = liveState?.customRows || [];
  const customPaths = new Set(customRows.map(r => r.pdf_path));
  const mergedRows: LegalRow[] = [
    ...baseRows.filter(r => !removedSet.has(r.pdf_path) && !customPaths.has(r.pdf_path)),
    ...customRows.filter(r => !removedSet.has(r.pdf_path)),
  ];

  return {
    documents: Array.from(docsByPath.values()),
    allRows: mergedRows,
  };
}

export async function scanAllPdfsUpdafaInventory(options?: {
  targetPdfPath?: string;
  skipGitHubSync?: boolean;
}): Promise<{
  records: PdfUpdafaInventoryRecord[];
  scannedDocsCount: number;
  extractedTextDocsCount: number;
  ocrNeededDocsCount: number;
  totalDetectedUpdafas: number;
  githubSynced: boolean;
}> {
  const [{ documents, allRows }, existingInventoryRes, summariesRes] = await Promise.all([
    loadMergedLiveDocsAndRows(),
    readUpdafaInventoryFromTurso(),
    readAllSummariesFromTurso({ type: 'dafa' }),
  ]);

  // Index saved Dafa summaries by docId and canonical section key
  const savedDafaById = new Map<string, StoredDafaSummaryRecord>();
  const savedDafaByCanon = new Map<string, StoredDafaSummaryRecord>();
  for (const d of summariesRes.dafaSummaries) {
    savedDafaById.set(d.docId, d);
    if (!isDirtyOrIncompleteDafaRecord(d) && hasCleanUpdafaSummary(d)) {
      const cKey = `${canonicalPdfKey(d.pdfName || d.pdfPath)}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}||${(d.titlePage || '').trim()}`;
      if (!savedDafaByCanon.has(cKey)) {
        savedDafaByCanon.set(cKey, d);
      }
    }
  }

  // Group documents by canonical key so repeated PDFs across folders are parsed ONCE
  const canonicalGroups = new Map<
    string,
    {
      docKey: string;
      repDoc: DocumentSummary;
      allPaths: Set<string>;
      allNames: Set<string>;
    }
  >();

  const targetCanon = options?.targetPdfPath
    ? canonicalPdfKey(options.targetPdfPath)
    : null;

  for (const doc of documents) {
    const docKey = canonicalPdfKey(doc.filename || doc.path);
    if (!docKey) continue;
    if (targetCanon && docKey !== targetCanon && doc.path !== options?.targetPdfPath) {
      continue;
    }
    const existing = canonicalGroups.get(docKey);
    if (!existing) {
      canonicalGroups.set(docKey, {
        docKey,
        repDoc: doc,
        allPaths: new Set([doc.path]),
        allNames: new Set([doc.filename]),
      });
    } else {
      existing.allPaths.add(doc.path);
      existing.allNames.add(doc.filename);
    }
  }

  // Group rows by canonical pdf key (deduplicated per sectionKey inside a canonical PDF)
  const rowsByCanon = new Map<string, Map<string, LegalRow>>();
  for (const r of allRows) {
    const cKey = canonicalPdfKey(r.pdf_name || r.pdf_path);
    if (!cKey) continue;
    if (!rowsByCanon.has(cKey)) rowsByCanon.set(cKey, new Map());
    const secMap = rowsByCanon.get(cKey)!;
    const secKey = buildCanonicalSectionKey(r);
    if (!secMap.has(secKey)) {
      secMap.set(secKey, r);
    }
  }

  const existingByDocKey = new Map<string, PdfUpdafaInventoryRecord>();
  for (const prev of existingInventoryRes.records) {
    if (prev?.docKey) existingByDocKey.set(prev.docKey, prev);
  }

  const updatedRecords: PdfUpdafaInventoryRecord[] = [];
  let extractedTextDocsCount = 0;
  let ocrNeededDocsCount = 0;

  for (const group of canonicalGroups.values()) {
    const { docKey, repDoc } = group;
    const docRowsMap = rowsByCanon.get(docKey);
    const docRows = docRowsMap ? Array.from(docRowsMap.values()) : [];

    // Sort in PDF reading order: order_index first if available, else compareLegalRows
    docRows.sort((a, b) => {
      if (a.order_index !== undefined && b.order_index !== undefined && a.order_index !== b.order_index) {
        return a.order_index - b.order_index;
      }
      return compareLegalRows(a, b);
    });

    let extracted: ExtractedPdfPages | null = null;
    let resolveErrMsg = '';

    try {
      const resolved = await resolvePdfBuffer(repDoc.path);
      extracted = await extractAllPagesText(resolved.buffer);
    } catch (err: any) {
      resolveErrMsg = err?.message || 'PDF खोल्न सकिएन।';
    }

    const perSectionCounts: Record<string, SectionUpdafaCountEntry> = {};
    let totalPages = extracted?.totalPages || 0;
    let scanStatus: UpdafaScanStatus = 'unscanned';
    let scanNote = '';

    if (extracted && extracted.hasUsableUnicodeText) {
      scanStatus = 'extracted';
      extractedTextDocsCount++;
      if (extracted.isPreetiConverted) {
        scanNote = 'Preeti बाट Unicode मा रूपान्तरण गरी उपदफा संख्या निकालियो।';
      }

      // Partition sorted non-schedule rows in reading order
      const nonScheduleIndexes = docRows
        .map((r, idx) => ({ r, idx }))
        .filter(item => !isAnusuchiRow(item.r));

      for (let i = 0; i < docRows.length; i++) {
        const row = docRows[i];
        const secKey = buildCanonicalSectionKey(row);

        if (isAnusuchiRow(row)) {
          perSectionCounts[secKey] = {
            sectionKey: secKey,
            sectionId: row.section_id || row.anusuchi_id || '',
            titlePage: row.title_page || row.anusuchi_print_page || '',
            updafaCount: 0,
            labels: [],
            source: 'single-clause',
          };
          continue;
        }

        const posInNonSched = nonScheduleIndexes.findIndex(item => item.idx === i);
        const nextRow =
          posInNonSched >= 0 && posInNonSched + 1 < nonScheduleIndexes.length
            ? nonScheduleIndexes[posInNonSched + 1].r
            : null;

        const startPhys = toPhysicalPdfPage(repDoc.path, row.title_page || '1', totalPages);
        const nextPhysRaw = nextRow
          ? toPhysicalPdfPage(repDoc.path, nextRow.title_page || '1', totalPages)
          : Math.min(totalPages, startPhys + 4);
        const endPhys = Math.min(
          totalPages,
          Math.max(
            startPhys + 1,
            nextPhysRaw < startPhys ? startPhys + 3 : Math.min(startPhys + 6, nextPhysRaw)
          )
        );

        const windowStart = Math.max(1, startPhys - 1);
        const windowLines: PageLine[] = [];
        for (let p = windowStart; p <= endPhys; p++) {
          const pg = extracted.pages[p - 1];
          if (!pg) continue;
          for (const ln of pg.lines) {
            windowLines.push({ page: p, line: ln });
          }
        }

        // Prefer matching on startPhys onward first; fallback to windowStart (-1 page) if missed
        const preferMinIdx = windowLines.findIndex(wl => wl.page >= startPhys);
        let startIdx = findSectionLineIndex(
          windowLines,
          row,
          preferMinIdx >= 0 ? preferMinIdx : 0
        );
        if (startIdx === -1 && preferMinIdx > 0) {
          startIdx = findSectionLineIndex(windowLines, row, 0);
        }

        const currentTok = normalizeSectionNumberToken(row.section_id || '');
        let sectionText = '';
        if (startIdx >= 0) {
          let endIdx = windowLines.length;
          if (nextRow) {
            const nextIdx = findSectionLineIndex(windowLines, nextRow, startIdx + 1);
            if (nextIdx > startIdx) {
              endIdx = nextIdx;
            }
          }
          const genericNextIdx = findAnyNextSectionHeadingIndex(
            windowLines,
            currentTok,
            startIdx + 1
          );
          if (genericNextIdx > startIdx && genericNextIdx < endIdx) {
            endIdx = genericNextIdx;
          }
          sectionText = windowLines
            .slice(startIdx, endIdx)
            .map(wl => wl.line)
            .join('\n');
        }

        const parsed = extractMonotonicUpdafasFromText(sectionText);
        if (parsed.count > 0) {
          perSectionCounts[secKey] = {
            sectionKey: secKey,
            sectionId: row.section_id || '',
            titlePage: row.title_page || '',
            updafaCount: parsed.count,
            labels: parsed.labels,
            source: 'pdf-text',
          };
        } else {
          // Cross-check saved Turso Dafa record if any AI run already parsed subclauses
          const savedRec =
            savedDafaById.get(buildDafaSummaryDocId(row)) ||
            savedDafaByCanon.get(`${docKey}||${secKey}`);
          const savedLabels = getSavedRealUpdafaLabels(savedRec);
          if (savedLabels.length > 0) {
            perSectionCounts[secKey] = {
              sectionKey: secKey,
              sectionId: row.section_id || '',
              titlePage: row.title_page || '',
              updafaCount: savedLabels.length,
              labels: savedLabels,
              source: 'saved-ai',
            };
          } else {
            perSectionCounts[secKey] = {
              sectionKey: secKey,
              sectionId: row.section_id || '',
              titlePage: row.title_page || '',
              updafaCount: 0,
              labels: [],
              source: 'single-clause',
            };
          }
        }
      }
    } else {
      // Scanned image PDF or corrupted ToUnicode CMap — route to External AI Modal instead of internal OCR
      ocrNeededDocsCount++;

      const prevRecord = existingByDocKey.get(docKey);
      let extMatchedCount = 0;

      for (const row of docRows) {
        const secKey = buildCanonicalSectionKey(row);
        if (isAnusuchiRow(row)) {
          perSectionCounts[secKey] = {
            sectionKey: secKey,
            sectionId: row.section_id || row.anusuchi_id || '',
            titlePage: row.title_page || row.anusuchi_print_page || '',
            updafaCount: 0,
            labels: [],
            source: 'single-clause',
          };
          continue;
        }

        const savedRec =
          savedDafaById.get(buildDafaSummaryDocId(row)) ||
          savedDafaByCanon.get(`${docKey}||${secKey}`);
        const savedLabels = getSavedRealUpdafaLabels(savedRec);
        if (savedLabels.length > 0) {
          extMatchedCount++;
          perSectionCounts[secKey] = {
            sectionKey: secKey,
            sectionId: row.section_id || '',
            titlePage: row.title_page || '',
            updafaCount: savedLabels.length,
            labels: savedLabels,
            source: 'saved-ai',
          };
          continue;
        }

        const prevEntry = prevRecord?.perSectionCounts?.[secKey];
        if (prevEntry && prevEntry.source !== 'ocr-pending') {
          extMatchedCount++;
          perSectionCounts[secKey] = prevEntry;
          continue;
        }

        perSectionCounts[secKey] = {
          sectionKey: secKey,
          sectionId: row.section_id || '',
          titlePage: row.title_page || '',
          updafaCount: 0,
          labels: [],
          source: 'ocr-pending',
        };
      }

      const nonScheduleTotal = docRows.filter(r => !isAnusuchiRow(r)).length;
      if (nonScheduleTotal > 0 && extMatchedCount >= nonScheduleTotal) {
        scanStatus = 'extracted';
        scanNote = 'बाह्य AI मोडलबाट सेभ भएको सारांश अनुसार उपदफा संख्या निकालियो।';
      } else if (extMatchedCount > 0) {
        scanStatus = 'partial-ai';
        scanNote =
          scanNote ||
          (extracted?.corruptedCmap
            ? 'PDF फन्ट एन्कोडिङ अस्पष्ट भएकाले बाह्य AI बाट आंशिक गणना देखाइएको छ — बाँकीका लागि बाह्य AI मोडल प्रयोग गर्नुहोस्।'
            : 'स्क्यान PDF भएकाले बाह्य AI बाट आंशिक उपदफा संख्या देखाइएको छ — बाँकीका लागि बाह्य AI मोडल प्रयोग गर्नुहोस्।');
      } else {
        scanStatus = 'ocr-needed';
        scanNote =
          resolveErrMsg ||
          (extracted?.corruptedCmap
            ? 'PDF को आन्तरिक फन्ट CMap अस्पष्ट छ — बाह्य AI मोडल प्रयोग गर्नुहोस्।'
            : 'स्क्यान गरिएको छवि PDF — बाह्य AI मोडल प्रयोग गर्नुहोस्।');
      }
    }

    const entries = Object.values(perSectionCounts);
    const sectionsWithUpdafas = entries.filter(e => e.updafaCount > 0).length;
    const singleParagraphSections = entries.filter(e => e.updafaCount === 0).length;
    const totalDetectedUpdafas = entries.reduce((sum, e) => sum + (e.updafaCount || 0), 0);

    updatedRecords.push({
      docKey,
      pdfPath: repDoc.path,
      pdfName: repDoc.filename,
      folderId: repDoc.folderId,
      folderName: repDoc.folderName,
      totalPages,
      totalSections: docRows.length,
      sectionsWithUpdafas,
      singleParagraphSections,
      totalDetectedUpdafas,
      scanStatus,
      scanNote: scanNote || undefined,
      perSectionCounts,
      updatedAt: new Date().toISOString(),
    });
  }

  const saveRes = await upsertUpdafaInventoryToTursoAndGitHub(updatedRecords, {
    skipGitHubSync: options?.skipGitHubSync,
  });

  const finalInventory = await readUpdafaInventoryFromTurso();
  const totalDetectedUpdafas = finalInventory.records.reduce(
    (sum, r) => sum + (r.totalDetectedUpdafas || 0),
    0
  );

  return {
    records: finalInventory.records,
    scannedDocsCount: updatedRecords.length,
    extractedTextDocsCount,
    ocrNeededDocsCount,
    totalDetectedUpdafas,
    githubSynced: Boolean(saveRes.githubSync?.synced),
  };
}
