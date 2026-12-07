import type {
  DocumentSummary,
  LegalRow,
  PdfUpdafaInventoryRecord,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
  UpdafaScanStatus,
} from '../types';
import {
  buildCanonicalSectionKey,
  buildDafaSummaryDocId,
  buildPdfSummaryDocId,
  normalizeSectionLookupKey,
} from './summaryDocIds';
import {
  hasCleanUpdafaSummary,
  isDirtyOrIncompleteDafaRecord,
  isDirtyOrIncompletePdfRecord,
} from './summarySanitizer';
import { canonicalPdfKey } from './urlUtils';

export interface DocSummaryCoverage {
  pdfPath: string;
  pdfReady: boolean;
  dafaReady: boolean;
  updafaReady: boolean;
  cleanDafas: number;
  cleanUpdafas: number;
  totalRows: number;
  pendingDafas: number;
  pendingUpdafas: number;
  updafaScanStatus: UpdafaScanStatus;
  detectedUpdafas: number;
  completedDetectedUpdafas: number;
  pendingDetectedUpdafas: number;
  sectionsWithUpdafas: number;
  isComplete: boolean;
  isPartial: boolean;
}

export interface FolderSummaryCoverage {
  folderId: string;
  folderName: string;
  totalDocs: number;
  completeDocs: number;
  pdfReadyDocs: number;
  dafaReadyDocs: number;
  updafaReadyDocs: number;
  cleanDafas: number;
  cleanUpdafas: number;
  totalRows: number;
  pendingDafas: number;
  pendingUpdafas: number;
  detectedUpdafas: number;
  completedDetectedUpdafas: number;
  pendingDetectedUpdafas: number;
  scannedDocs: number;
  isPdfFolderComplete: boolean;
  isDafaFolderComplete: boolean;
  isUpdafaFolderComplete: boolean;
  isFolderComplete: boolean;
}

export interface PortalSummaryCoverage {
  docStatusByPath: Map<string, DocSummaryCoverage>;
  folderStatusByName: Map<string, FolderSummaryCoverage>;
  folderStatusById: Map<string, FolderSummaryCoverage>;
  totalDocs: number;
  totalCompleteDocs: number;
  totalPdfReadyDocs: number;
  totalDafaReadyDocs: number;
  totalUpdafaReadyDocs: number;
  totalFolders: number;
  totalCompleteFolders: number;
  totalPdfCompleteFolders: number;
  totalDafaCompleteFolders: number;
  totalUpdafaCompleteFolders: number;
  totalRows: number;
  totalCleanDafas: number;
  totalPendingDafas: number;
  totalCleanUpdafas: number;
  totalPendingUpdafas: number;
  totalDetectedUpdafas: number;
  totalCompletedDetectedUpdafas: number;
  totalPendingDetectedUpdafas: number;
  scannedDocsCount: number;
  ocrNeededDocsCount: number;
}

export function toDevaDigits(val: number | string): string {
  const digits = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
  return String(val).replace(/[0-9]/g, d => digits[parseInt(d, 10)]);
}

function countSavedRealUpdafaItems(rec?: StoredDafaSummaryRecord): number {
  if (!rec || !hasCleanUpdafaSummary(rec)) return 0;
  const items = Array.isArray(rec.updafaItems) ? rec.updafaItems : [];
  if (items.length === 0) return 0;
  let realCount = 0;
  for (const it of items) {
    const lbl = String(it?.label || '').trim();
    if (!lbl || lbl === 'मूल प्रावधान' || /मूल प्रावधान/i.test(lbl)) continue;
    realCount++;
  }
  return realCount;
}

export function computeSummaryCoverage(
  documents: DocumentSummary[],
  allRows: LegalRow[],
  cachedPdfSummaries: StoredPdfSummaryRecord[],
  cachedDafaSummaries: StoredDafaSummaryRecord[],
  updafaInventory: PdfUpdafaInventoryRecord[] = []
): PortalSummaryCoverage {
  const pdfById = new Map<string, StoredPdfSummaryRecord>();
  const pdfByPath = new Map<string, StoredPdfSummaryRecord>();
  const pdfByCanonical = new Map<string, StoredPdfSummaryRecord>();

  for (const p of cachedPdfSummaries) {
    pdfById.set(p.docId, p);
    const mode = p.mode || 'executive';
    const lang = p.language || 'ne';
    if (mode === 'executive' && lang === 'ne') {
      const existing = pdfByPath.get(p.pdfPath);
      if (
        !existing ||
        (isDirtyOrIncompletePdfRecord(existing) && !isDirtyOrIncompletePdfRecord(p))
      ) {
        pdfByPath.set(p.pdfPath, p);
      }
      const cKey = canonicalPdfKey(p.pdfName || p.pdfPath);
      const existingCanon = pdfByCanonical.get(cKey);
      if (
        cKey &&
        (!existingCanon ||
          (isDirtyOrIncompletePdfRecord(existingCanon) && !isDirtyOrIncompletePdfRecord(p)))
      ) {
        pdfByCanonical.set(cKey, p);
      }
    }
  }

  const dafaById = new Map<string, StoredDafaSummaryRecord>();
  const dafaByCanonicalRow = new Map<string, StoredDafaSummaryRecord>();
  const dafaByCanonicalSecOnly = new Map<string, StoredDafaSummaryRecord>();
  const dafaByCanonicalNormSec = new Map<string, StoredDafaSummaryRecord>();
  for (const d of cachedDafaSummaries) {
    const prevById = dafaById.get(d.docId);
    if (
      !prevById ||
      (isDirtyOrIncompleteDafaRecord(prevById) && !isDirtyOrIncompleteDafaRecord(d)) ||
      (!hasCleanUpdafaSummary(prevById) && hasCleanUpdafaSummary(d))
    ) {
      dafaById.set(d.docId, d);
    }
    if (!isDirtyOrIncompleteDafaRecord(d) || hasCleanUpdafaSummary(d)) {
      const cPdf = canonicalPdfKey(d.pdfName || d.pdfPath);
      const cRowKey = `${cPdf}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}||${(d.titlePage || '').trim()}`;
      const prevCanon = dafaByCanonicalRow.get(cRowKey);
      if (
        !prevCanon ||
        (isDirtyOrIncompleteDafaRecord(prevCanon) && !isDirtyOrIncompleteDafaRecord(d)) ||
        (!hasCleanUpdafaSummary(prevCanon) && hasCleanUpdafaSummary(d))
      ) {
        dafaByCanonicalRow.set(cRowKey, d);
      }

      const secOnlyKey = `${cPdf}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}`;
      const prevSecOnly = dafaByCanonicalSecOnly.get(secOnlyKey);
      if (
        !prevSecOnly ||
        (isDirtyOrIncompleteDafaRecord(prevSecOnly) && !isDirtyOrIncompleteDafaRecord(d)) ||
        (!hasCleanUpdafaSummary(prevSecOnly) && hasCleanUpdafaSummary(d))
      ) {
        dafaByCanonicalSecOnly.set(secOnlyKey, d);
      }

      const normKey = `${cPdf}||${normalizeSectionLookupKey(d.sectionId || d.titleName)}||${normalizeSectionLookupKey(d.anusuchiId)}`;
      const prevNorm = dafaByCanonicalNormSec.get(normKey);
      if (
        !prevNorm ||
        (isDirtyOrIncompleteDafaRecord(prevNorm) && !isDirtyOrIncompleteDafaRecord(d)) ||
        (!hasCleanUpdafaSummary(prevNorm) && hasCleanUpdafaSummary(d))
      ) {
        dafaByCanonicalNormSec.set(normKey, d);
      }
    }
  }

  const inventoryByCanonical = new Map<string, PdfUpdafaInventoryRecord>();
  for (const inv of updafaInventory) {
    if (!inv) continue;
    const k = inv.docKey || canonicalPdfKey(inv.pdfName || inv.pdfPath);
    if (k) inventoryByCanonical.set(k, inv);
  }

  const rowsByPath = new Map<string, LegalRow[]>();
  const rowsByName = new Map<string, LegalRow[]>();
  const rowsByCanonical = new Map<string, LegalRow[]>();
  for (const r of allRows) {
    if (!rowsByPath.has(r.pdf_path)) rowsByPath.set(r.pdf_path, []);
    rowsByPath.get(r.pdf_path)!.push(r);

    if (r.pdf_name) {
      if (!rowsByName.has(r.pdf_name)) rowsByName.set(r.pdf_name, []);
      rowsByName.get(r.pdf_name)!.push(r);

      const cKey = canonicalPdfKey(r.pdf_name);
      if (cKey) {
        if (!rowsByCanonical.has(cKey)) rowsByCanonical.set(cKey, []);
        rowsByCanonical.get(cKey)!.push(r);
      }
    }
  }

  const docStatusByPath = new Map<string, DocSummaryCoverage>();
  const folderStatusByName = new Map<string, FolderSummaryCoverage>();
  const folderStatusById = new Map<string, FolderSummaryCoverage>();

  const uniqueDocsByPath = new Map<string, DocumentSummary>();
  for (const d of documents) {
    if (!uniqueDocsByPath.has(d.path)) {
      uniqueDocsByPath.set(d.path, d);
    }
  }

  const hasLivePdfStore = cachedPdfSummaries.length > 0;
  const hasLiveDafaStore = cachedDafaSummaries.length > 0;
  const hasLiveInventory = updafaInventory.length > 0;

  let totalCompleteDocs = 0;
  let totalPdfReadyDocs = 0;
  let totalDafaReadyDocs = 0;
  let totalUpdafaReadyDocs = 0;
  let totalRowsAll = 0;
  let totalCleanDafasAll = 0;
  let totalCleanUpdafasAll = 0;
  let totalDetectedUpdafasAll = 0;
  let totalCompletedDetectedUpdafasAll = 0;
  let scannedDocsCount = 0;
  let ocrNeededDocsCount = 0;

  for (const docItem of uniqueDocsByPath.values()) {
    const baseCov = docItem.baselineCoverage;
    const cDocKey = canonicalPdfKey(docItem.filename || docItem.path);
    const pdfRec =
      pdfById.get(buildPdfSummaryDocId(docItem.path, 'executive', 'ne')) ||
      pdfByPath.get(docItem.path) ||
      pdfByCanonical.get(cDocKey);
    const pdfReady = hasLivePdfStore
      ? Boolean(pdfRec && !isDirtyOrIncompletePdfRecord(pdfRec))
      : Boolean(baseCov?.pdfReady);

    const directRows = rowsByPath.get(docItem.path);
    const docRows =
      directRows && directRows.length > 0
        ? directRows
        : rowsByName.get(docItem.filename) || rowsByCanonical.get(cDocKey) || [];

    const invRec = inventoryByCanonical.get(cDocKey);
    const updafaScanStatus: UpdafaScanStatus = hasLiveInventory
      ? invRec?.scanStatus || 'unscanned'
      : baseCov?.updafaScanStatus || invRec?.scanStatus || 'unscanned';
    if (updafaScanStatus === 'extracted') scannedDocsCount++;
    else if (updafaScanStatus === 'ocr-needed' || updafaScanStatus === 'partial-ai') {
      ocrNeededDocsCount++;
    }

    let cleanDafas = 0;
    let cleanUpdafas = 0;
    let detectedUpdafas = 0;
    let completedDetectedUpdafas = 0;
    let sectionsWithUpdafas = 0;
    let totalRows = docRows.length;
    let pendingDafas = 0;
    let pendingUpdafas = 0;
    let pendingDetectedUpdafas = 0;
    let dafaReady = false;
    let updafaReady = false;

    if ((docRows.length === 0 || !hasLiveDafaStore) && baseCov) {
      cleanDafas = baseCov.cleanDafas;
      cleanUpdafas = baseCov.cleanUpdafas;
      detectedUpdafas = baseCov.detectedUpdafas;
      completedDetectedUpdafas = baseCov.completedDetectedUpdafas;
      sectionsWithUpdafas = baseCov.sectionsWithUpdafas;
      totalRows = docRows.length > 0 ? docRows.length : baseCov.totalRows;
      pendingDafas = baseCov.pendingDafas;
      pendingUpdafas = baseCov.pendingUpdafas;
      pendingDetectedUpdafas = baseCov.pendingDetectedUpdafas;
      dafaReady = baseCov.dafaReady;
      updafaReady = baseCov.updafaReady;
    } else {
      for (const r of docRows) {
        const secKey = buildCanonicalSectionKey(r);
        const canonRec =
          dafaByCanonicalRow.get(`${cDocKey}||${secKey}`) ||
          dafaByCanonicalSecOnly.get(
            `${cDocKey}||${(r.section_id || '').trim()}||${(r.anusuchi_id || '').trim()}`
          ) ||
          dafaByCanonicalNormSec.get(
            `${cDocKey}||${normalizeSectionLookupKey(r.section_id || r.title_name)}||${normalizeSectionLookupKey(r.anusuchi_id)}`
          );
        const idRec = dafaById.get(buildDafaSummaryDocId(r));
        const idRecCleanDafa = Boolean(idRec && !isDirtyOrIncompleteDafaRecord(idRec));
        const idRecCleanUp = Boolean(idRec && hasCleanUpdafaSummary(idRec));
        const canonCleanUp = Boolean(canonRec && hasCleanUpdafaSummary(canonRec));
        const rec =
          idRec && (idRecCleanDafa || idRecCleanUp)
            ? idRecCleanUp
              ? idRec
              : canonCleanUp && canonRec
                ? { ...idRec, updafaSummary: canonRec.updafaSummary, updafaItems: canonRec.updafaItems }
                : idRec
            : canonRec;

        const invEntry = invRec?.perSectionCounts?.[secKey];
        const savedRealCount = countSavedRealUpdafaItems(rec);
        const rowDetectedUpdafas = Math.max(invEntry?.updafaCount || 0, savedRealCount);

        if (rowDetectedUpdafas > 0) {
          sectionsWithUpdafas++;
          detectedUpdafas += rowDetectedUpdafas;
        }

        if (rec && !isDirtyOrIncompleteDafaRecord(rec)) {
          cleanDafas++;
        }
        if (rec && hasCleanUpdafaSummary(rec)) {
          cleanUpdafas++;
          completedDetectedUpdafas += rowDetectedUpdafas;
        }
      }

      if (!hasLiveInventory && baseCov && baseCov.detectedUpdafas > detectedUpdafas) {
        detectedUpdafas = baseCov.detectedUpdafas;
        sectionsWithUpdafas = Math.max(sectionsWithUpdafas, baseCov.sectionsWithUpdafas);
        completedDetectedUpdafas = Math.max(
          completedDetectedUpdafas,
          Math.min(detectedUpdafas, baseCov.completedDetectedUpdafas)
        );
      }

      totalRows = docRows.length;
      pendingDafas =
        totalRows > 0
          ? Math.max(0, totalRows - cleanDafas)
          : docItem.totalRows > 0
          ? docItem.totalRows
          : 0;
      pendingUpdafas =
        totalRows > 0
          ? Math.max(0, totalRows - cleanUpdafas)
          : docItem.totalRows > 0
          ? docItem.totalRows
          : 0;
      pendingDetectedUpdafas = Math.max(0, detectedUpdafas - completedDetectedUpdafas);

      // Independent stage completion flags + strict combined completion flag
      dafaReady = totalRows > 0 && cleanDafas >= totalRows;
      updafaReady = totalRows > 0 && cleanUpdafas >= totalRows;
    }

    const isComplete = pdfReady && dafaReady && updafaReady;
    const isPartial = !isComplete && (pdfReady || cleanDafas > 0 || cleanUpdafas > 0);

    docStatusByPath.set(docItem.path, {
      pdfPath: docItem.path,
      pdfReady,
      dafaReady,
      updafaReady,
      cleanDafas,
      cleanUpdafas,
      totalRows,
      pendingDafas,
      pendingUpdafas,
      updafaScanStatus,
      detectedUpdafas,
      completedDetectedUpdafas,
      pendingDetectedUpdafas,
      sectionsWithUpdafas,
      isComplete,
      isPartial,
    });

    if (isComplete) totalCompleteDocs++;
    if (pdfReady) totalPdfReadyDocs++;
    if (dafaReady) totalDafaReadyDocs++;
    if (updafaReady) totalUpdafaReadyDocs++;
    totalRowsAll += totalRows;
    totalCleanDafasAll += cleanDafas;
    totalCleanUpdafasAll += cleanUpdafas;
    totalDetectedUpdafasAll += detectedUpdafas;
    totalCompletedDetectedUpdafasAll += completedDetectedUpdafas;

    let fStat = folderStatusByName.get(docItem.folderName);
    if (!fStat) {
      fStat = {
        folderId: docItem.folderId,
        folderName: docItem.folderName,
        totalDocs: 0,
        completeDocs: 0,
        pdfReadyDocs: 0,
        dafaReadyDocs: 0,
        updafaReadyDocs: 0,
        cleanDafas: 0,
        cleanUpdafas: 0,
        totalRows: 0,
        pendingDafas: 0,
        pendingUpdafas: 0,
        detectedUpdafas: 0,
        completedDetectedUpdafas: 0,
        pendingDetectedUpdafas: 0,
        scannedDocs: 0,
        isPdfFolderComplete: false,
        isDafaFolderComplete: false,
        isUpdafaFolderComplete: false,
        isFolderComplete: false,
      };
      folderStatusByName.set(docItem.folderName, fStat);
    }
    fStat.totalDocs++;
    if (isComplete) fStat.completeDocs++;
    if (pdfReady) fStat.pdfReadyDocs++;
    if (dafaReady) fStat.dafaReadyDocs++;
    if (updafaReady) fStat.updafaReadyDocs++;
    fStat.cleanDafas += cleanDafas;
    fStat.cleanUpdafas += cleanUpdafas;
    fStat.totalRows += totalRows;
    fStat.pendingDafas += pendingDafas;
    fStat.pendingUpdafas += pendingUpdafas;
    fStat.detectedUpdafas += detectedUpdafas;
    fStat.completedDetectedUpdafas += completedDetectedUpdafas;
    fStat.pendingDetectedUpdafas += pendingDetectedUpdafas;
    if (updafaScanStatus === 'extracted') fStat.scannedDocs++;
  }

  let totalCompleteFolders = 0;
  let totalPdfCompleteFolders = 0;
  let totalDafaCompleteFolders = 0;
  let totalUpdafaCompleteFolders = 0;
  for (const fStat of folderStatusByName.values()) {
    fStat.isPdfFolderComplete = fStat.totalDocs > 0 && fStat.pdfReadyDocs === fStat.totalDocs;
    fStat.isDafaFolderComplete = fStat.totalDocs > 0 && fStat.dafaReadyDocs === fStat.totalDocs;
    fStat.isUpdafaFolderComplete =
      fStat.totalDocs > 0 && fStat.updafaReadyDocs === fStat.totalDocs;
    fStat.isFolderComplete = fStat.totalDocs > 0 && fStat.completeDocs === fStat.totalDocs;

    if (fStat.isFolderComplete) totalCompleteFolders++;
    if (fStat.isPdfFolderComplete) totalPdfCompleteFolders++;
    if (fStat.isDafaFolderComplete) totalDafaCompleteFolders++;
    if (fStat.isUpdafaFolderComplete) totalUpdafaCompleteFolders++;

    if (fStat.folderId) {
      folderStatusById.set(fStat.folderId, fStat);
    }
  }

  return {
    docStatusByPath,
    folderStatusByName,
    folderStatusById,
    totalDocs: uniqueDocsByPath.size,
    totalCompleteDocs,
    totalPdfReadyDocs,
    totalDafaReadyDocs,
    totalUpdafaReadyDocs,
    totalFolders: folderStatusByName.size,
    totalCompleteFolders,
    totalPdfCompleteFolders,
    totalDafaCompleteFolders,
    totalUpdafaCompleteFolders,
    totalRows: totalRowsAll,
    totalCleanDafas: totalCleanDafasAll,
    totalPendingDafas: Math.max(0, totalRowsAll - totalCleanDafasAll),
    totalCleanUpdafas: totalCleanUpdafasAll,
    totalPendingUpdafas: Math.max(0, totalRowsAll - totalCleanUpdafasAll),
    totalDetectedUpdafas: totalDetectedUpdafasAll,
    totalCompletedDetectedUpdafas: totalCompletedDetectedUpdafasAll,
    totalPendingDetectedUpdafas: Math.max(
      0,
      totalDetectedUpdafasAll - totalCompletedDetectedUpdafasAll
    ),
    scannedDocsCount,
    ocrNeededDocsCount,
  };
}
