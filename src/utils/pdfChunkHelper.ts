import { PDFDocument } from 'pdf-lib';
import type { LegalRow } from '../types';
import { toDevaDigits } from './summaryCoverage';
import { getPdfCandidateUrls } from './urlUtils';

const DEVA_TO_ASCII: Record<string, string> = {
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

export function parseNepaliPageNumber(raw?: string | null): number | null {
  if (!raw) return null;
  const ascii = String(raw)
    .replace(/[०-९]/g, ch => DEVA_TO_ASCII[ch] || ch)
    .trim();
  const match = ascii.match(/\d+/);
  if (!match) return null;
  const num = parseInt(match[0], 10);
  if (!Number.isFinite(num) || num < 1) return null;
  return num;
}

export function getRowPrintedPage(row: Pick<LegalRow, 'title_page' | 'anusuchi_print_page'>): number | null {
  return parseNepaliPageNumber(row.title_page) ?? parseNepaliPageNumber(row.anusuchi_print_page);
}

export interface ChunkPageRange {
  minPage: number | null;
  maxPage: number | null;
  label: string;
}

export function computeChunkPageRange(rows: Array<Pick<LegalRow, 'title_page' | 'anusuchi_print_page'>>): ChunkPageRange {
  let minPage: number | null = null;
  let maxPage: number | null = null;
  for (const row of rows) {
    const p = getRowPrintedPage(row);
    if (p === null) continue;
    if (minPage === null || p < minPage) minPage = p;
    if (maxPage === null || p > maxPage) maxPage = p;
  }
  if (minPage === null || maxPage === null) {
    return { minPage: null, maxPage: null, label: '' };
  }
  const label =
    minPage === maxPage
      ? `पृ. ${toDevaDigits(minPage)}`
      : `पृ. ${toDevaDigits(minPage)}–${toDevaDigits(maxPage)}`;
  return { minPage, maxPage, label };
}

export function computeSectionRangeLabel(
  rows: Array<Pick<LegalRow, 'section_id' | 'anusuchi_id'>>
): string {
  if (rows.length === 0) return '';
  const first = (rows[0].anusuchi_id || rows[0].section_id || '').trim();
  const last = (rows[rows.length - 1].anusuchi_id || rows[rows.length - 1].section_id || '').trim();
  if (!first && !last) return '';
  if (!last || first === last) return first;
  if (!first) return last;
  return `${first}–${last}`;
}

export interface DownloadPdfPageSliceResult {
  startPage: number;
  endPage: number;
  totalPages: number;
  downloadedPages: number;
  filename: string;
}

async function fetchPdfArrayBuffer(pdfPath: string, sourceUrl?: string): Promise<ArrayBuffer> {
  const candidates = [
    ...getPdfCandidateUrls(pdfPath),
    ...(sourceUrl ? [sourceUrl] : []),
  ].filter(Boolean);

  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 64) continue;
      const header = new TextDecoder('ascii').decode(new Uint8Array(buf.slice(0, 8)));
      if (!header.includes('%PDF')) continue;
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    lastErr instanceof Error
      ? lastErr.message
      : 'यो PDF फाइल लोड गर्न सकिएन (स्रोत वा प्रोक्सी उपलब्ध छैन)।'
  );
}

/**
 * Extracts and downloads a lightweight PDF slice covering `[minPage - paddingBefore, maxPage + paddingAfter]`
 * (accounts for cover/preface page offsets between printed page numbers and physical PDF pages)
 * so external AI web tools can read pages 44+ of large PDFs (like the 183-page Constitution) cleanly.
 */
export async function downloadPdfPageRangeSlice(params: {
  pdfPath: string;
  pdfName: string;
  sourceUrl?: string;
  minPage: number | null;
  maxPage: number | null;
  paddingBefore?: number;
  paddingAfter?: number;
  partLabel?: string;
}): Promise<DownloadPdfPageSliceResult> {
  const {
    pdfPath,
    pdfName,
    sourceUrl,
    minPage,
    maxPage,
    paddingBefore = 2,
    paddingAfter = 8,
    partLabel = 'part',
  } = params;

  const pdfBytes = await fetchPdfArrayBuffer(pdfPath, sourceUrl);
  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();

  const rawMin = minPage && minPage >= 1 ? minPage : 1;
  const rawMax = maxPage && maxPage >= rawMin ? maxPage : Math.min(totalPages, rawMin + 15);

  const startIdx = Math.max(0, rawMin - 1 - paddingBefore);
  const endIdx = Math.min(totalPages - 1, rawMax - 1 + paddingAfter);
  const indices: number[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    indices.push(i);
  }

  const dstDoc = await PDFDocument.create();
  const copied = await dstDoc.copyPages(srcDoc, indices);
  for (const page of copied) {
    dstDoc.addPage(page);
  }
  const outBytes = await dstDoc.save();
  const safeBase = (pdfName || 'document')
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim();
  const cleanPart = partLabel.replace(/[^\w\u0900-\u097F-]+/g, '_').replace(/^_+|_+$/g, '');
  const filename = `${safeBase}_${cleanPart || 'slice'}_p${startIdx + 1}-${endIdx + 1}.pdf`;

  const blob = new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return {
    startPage: startIdx + 1,
    endPage: endIdx + 1,
    totalPages,
    downloadedPages: indices.length,
    filename,
  };
}
