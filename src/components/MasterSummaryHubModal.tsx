import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Database,
  Sparkles,
  Download,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Play,
  Square,
  Search,
  LogIn,
  LogOut,
  FileText,
  Layers,
  ShieldCheck,
  KeyRound,
  Zap,
  Copy,
  Upload,
  Trash2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  ApprovedRepoDocumentEntry,
  DafaSummaryItem,
  DocumentSummary,
  ExternalAiModalTarget,
  LegalRow,
  PdfUpdafaInventoryRecord,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  buildCanonicalSectionKey,
  buildDafaSummaryDocId,
  buildPdfSummaryDocId,
  normalizeSectionLookupKey,
} from '../utils/summaryDocIds';
import {
  deleteSummaryFromTurso,
  fetchAuthRoleFromServer,
  isCurrentUserAdminOrOwner,
  saveDafaSummariesAcrossFoldersToTurso,
  saveDafaSummariesBatchToTurso,
  savePdfSummaryAcrossFoldersToTurso,
  savePdfSummaryToTurso,
} from '../services/tursoSummaryStore';
import { canonicalPdfKey, compareNumericPrefixes, isAnusuchiRow } from '../utils/urlUtils';
import { safeFetchJson } from '../utils/safeFetchJson';
import {
  computePendingFirestoreSyncRecords,
  hasCleanUpdafaSummary,
  isDirtyOrIncompleteDafaRecord,
  isDirtyOrIncompletePdfRecord,
  mirrorRepeatedDocumentSummaries,
  parseExternalAiJsonWithRecovery,
  sanitizeDafaSummaryItem,
  sanitizePdfSummaryResult,
} from '../utils/summarySanitizer';
import { computeSummaryCoverage } from '../utils/summaryCoverage';
import { matchesNormalizedAllTokens } from '../utils/legalSearch';
import {
  computeChunkPageRange,
  computeSectionRangeLabel,
  downloadPdfPageRangeSlice,
} from '../utils/pdfChunkHelper';
import { loadVerifiedRepairsData } from '../utils/lazyLegalDatasets';
import { FontSizeControls } from './FontSizeControls';
import { FontSizeScope } from '../context/FontSizeContext';

interface MasterSummaryHubModalProps {
  isOpen: boolean;
  onClose: () => void;
  documents: DocumentSummary[];
  allRows: LegalRow[];
  currentUser: User | null;
  onSignIn: () => Promise<User | null>;
  onSignOut: () => Promise<void>;
  cachedPdfSummaries: StoredPdfSummaryRecord[];
  cachedDafaSummaries: StoredDafaSummaryRecord[];
  rawFirestorePdfSummaries?: StoredPdfSummaryRecord[];
  rawFirestoreDafaSummaries?: StoredDafaSummaryRecord[];
  onRefreshStore: (forceRefresh?: boolean) => Promise<{ pdfsCount: number; dafasCount: number } | null | void>;
  onPdfSaved: (record: StoredPdfSummaryRecord) => void;
  onPdfsSaved?: (records: StoredPdfSummaryRecord[]) => void;
  onDafasSaved: (records: StoredDafaSummaryRecord[]) => void;
  onPdfDeleted?: (docId: string) => void;
  onDafaDeleted?: (docId: string) => void;
  isOwner?: boolean;
  isAdminOrOwner?: boolean;
  onRowsSaved?: (pdfPath: string, rows: LegalRow[], updatedEntry?: ApprovedRepoDocumentEntry) => void;
  updafaInventory?: PdfUpdafaInventoryRecord[];
  onScanUpdafaInventory?: (opts?: { includeOcrWithAi?: boolean; targetPdfPath?: string }) => Promise<any>;
  scanningUpdafaInventory?: boolean;
  onOpenExternalAiModal?: (target: ExternalAiModalTarget) => void;
}

function toDevaNum(val: number | string): string {
  const devDigits = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
  return String(val).replace(/[0-9]/g, d => devDigits[parseInt(d, 10)]);
}

export const MasterSummaryHubModal: React.FC<MasterSummaryHubModalProps> = ({
  isOpen,
  onClose,
  documents,
  allRows,
  currentUser,
  onSignIn,
  onSignOut,
  cachedPdfSummaries,
  cachedDafaSummaries,
  rawFirestorePdfSummaries,
  rawFirestoreDafaSummaries,
  onRefreshStore,
  onPdfSaved,
  onPdfsSaved,
  onDafasSaved,
  onPdfDeleted,
  onDafaDeleted,
  isOwner = false,
  isAdminOrOwner = false,
  onRowsSaved,
  updafaInventory = [],
  onScanUpdafaInventory,
  scanningUpdafaInventory = false,
  onOpenExternalAiModal,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'batch' | 'browse' | 'import'>('batch');
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string>('');
  const [deletingDocId, setDeletingDocId] = useState<string>('');
  const [browseDeleteError, setBrowseDeleteError] = useState<string>('');
  const [externalJsonInput, setExternalJsonInput] = useState<string>('');
  const [importingJson, setImportingJson] = useState<boolean>(false);
  const [importMessage, setImportMessage] = useState<string>('');
  const [importFolder, setImportFolder] = useState<string>('');
  const [importDocPath, setImportDocPath] = useState<string>('');
  const [importPromptTarget, setImportPromptTarget] = useState<'both' | 'pdf' | 'dafas' | 'updafa'>('both');
  const [importIncludeSubclauses, setImportIncludeSubclauses] = useState<boolean>(true);
  const [importSkipCachedDafas, setImportSkipCachedDafas] = useState<boolean>(true);
  const [importChunkSize, setImportChunkSize] = useState<number>(50);
  const [importBatchChunkIndex, setImportBatchChunkIndex] = useState<number>(0);
  const [slicingPdfChunk, setSlicingPdfChunk] = useState<boolean>(false);

  const [scopeMode, setScopeMode] = useState<'all' | 'folder' | 'doc'>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [selectedDocPath, setSelectedDocPath] = useState<string>(documents[0]?.path || '');
  const [skipCached, setSkipCached] = useState<boolean>(true);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [submittedSearchTerm, setSubmittedSearchTerm] = useState<string>('');
  const [browseType, setBrowseType] = useState<'pdfs' | 'dafas'>('dafas');

  // Batch runner state
  const [running, setRunning] = useState<boolean>(false);
  const [runningKind, setRunningKind] = useState<'all' | 'pdf' | 'dafa' | 'updafa' | null>(null);
  const [progressCurrent, setProgressCurrent] = useState<number>(0);
  const [progressTotal, setProgressTotal] = useState<number>(0);
  const [statusText, setStatusText] = useState<string>('');
  const [batchError, setBatchError] = useState<string>('');
  const [batchLogs, setBatchLogs] = useState<
    { id: string; text: string; level: 'info' | 'success' | 'warn' | 'error' }[]
  >([]);
  const [poolKeysCount, setPoolKeysCount] = useState<number | null>(null);
  const [poolActiveCount, setPoolActiveCount] = useState<number | null>(null);
  const [poolInvalidSlots, setPoolInvalidSlots] = useState<string[]>([]);
  const [browsePdfFilter, setBrowsePdfFilter] = useState<string>('all');
  const stopFlagRef = useRef<boolean>(false);
  const logsEndRef = useRef<HTMLDivElement | null>(null);

  const appendBatchLog = (
    text: string,
    level: 'info' | 'success' | 'warn' | 'error' = 'info'
  ) => {
    setBatchLogs(prev => {
      const next = [
        ...prev,
        { id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, text, level },
      ];
      return next.length > 500 ? next.slice(next.length - 500) : next;
    });
  };

  useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [batchLogs.length]);

  const refreshPoolStatus = async () => {
    try {
      const { ok, data } = await safeFetchJson('/api/gemini/pool-status');
      if (ok && typeof data?.configuredKeysCount === 'number') {
        setPoolKeysCount(data.configuredKeysCount);
        setPoolActiveCount(
          typeof data.activeKeysCount === 'number'
            ? data.activeKeysCount
            : data.configuredKeysCount
        );
        setPoolInvalidSlots(Array.isArray(data.invalidKeySlots) ? data.invalidKeySlots : []);
      }
    } catch {
      // ignore non-critical status check error
    }
  };

  useEffect(() => {
    if (isOpen) {
      void refreshPoolStatus();
      void onRefreshStore();
    }
  }, [isOpen, onRefreshStore]);

  const uniqueFolders = useMemo(() => {
    const set = Array.from(new Set(documents.map(d => d.folderName)));
    return set.sort(compareNumericPrefixes);
  }, [documents]);

  // Unique physical PDFs (by path)
  const uniqueDocs = useMemo(() => {
    const map = new Map<string, DocumentSummary>();
    documents.forEach(d => {
      if (!map.has(d.path)) map.set(d.path, d);
    });
    return Array.from(map.values()).sort((a, b) => compareNumericPrefixes(a.filename, b.filename));
  }, [documents]);

  const targetDocs = useMemo(() => {
    if (scopeMode === 'doc' && selectedDocPath) {
      return uniqueDocs.filter(d => d.path === selectedDocPath);
    }
    if (scopeMode === 'folder' && selectedFolder !== 'all') {
      return uniqueDocs.filter(d => d.folderName === selectedFolder);
    }
    return uniqueDocs;
  }, [scopeMode, selectedDocPath, selectedFolder, uniqueDocs]);

  // Exact 1-based position & total count inside each PDF (sorted ascending from Dafa 1)
  const dafaMetaByDocId = useMemo(() => {
    const grouped = new Map<string, LegalRow[]>();
    for (const r of allRows) {
      if (!grouped.has(r.pdf_path)) grouped.set(r.pdf_path, []);
      grouped.get(r.pdf_path)!.push(r);
    }
    const meta = new Map<
      string,
      { orderIndex: number; indexInPdf: number; totalInPdf: number }
    >();
    for (const list of grouped.values()) {
      const sorted = [...list].sort(
        (a, b) => (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
      );
      const total = sorted.length;
      sorted.forEach((row, idx) => {
        meta.set(buildDafaSummaryDocId(row), {
          orderIndex: row.order_index ?? idx + 1,
          indexInPdf: idx + 1,
          totalInPdf: total,
        });
      });
    }
    return meta;
  }, [allRows]);

  const rowsByPdfPathMap = useMemo(() => {
    const map = new Map<string, LegalRow[]>();
    for (const r of allRows) {
      if (!map.has(r.pdf_path)) map.set(r.pdf_path, []);
      map.get(r.pdf_path)!.push(r);
    }
    return map;
  }, [allRows]);

  const rowsByCanonicalMap = useMemo(() => {
    const map = new Map<string, LegalRow[]>();
    for (const r of allRows) {
      const k = canonicalPdfKey(r.pdf_name || r.pdf_path);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(r);
    }
    return map;
  }, [allRows]);

  const targetRows = useMemo(() => {
    const result: LegalRow[] = [];
    const seenIds = new Set<string>();
    for (const docItem of targetDocs) {
      const direct = rowsByPdfPathMap.get(docItem.path);
      const list =
        direct && direct.length > 0
          ? direct
          : rowsByCanonicalMap.get(canonicalPdfKey(docItem.filename || docItem.path)) || [];
      for (const r of list) {
        const id = buildDafaSummaryDocId(r);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          result.push(r);
        }
      }
    }
    return result.sort(
      (a, b) => (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
    );
  }, [targetDocs, rowsByPdfPathMap, rowsByCanonicalMap]);

  const cachedPdfMap = useMemo(() => {
    const map = new Map<string, StoredPdfSummaryRecord>();
    cachedPdfSummaries.forEach(p => map.set(p.docId, p));
    return map;
  }, [cachedPdfSummaries]);

  const cachedPdfByPathMap = useMemo(() => {
    const map = new Map<string, StoredPdfSummaryRecord>();
    for (const p of cachedPdfSummaries) {
      const mode = p.mode || 'executive';
      const lang = p.language || 'ne';
      if (mode !== 'executive' || lang !== 'ne') continue;
      const existing = map.get(p.pdfPath);
      if (!existing || (isDirtyOrIncompletePdfRecord(existing) && !isDirtyOrIncompletePdfRecord(p))) {
        map.set(p.pdfPath, p);
      }
    }
    return map;
  }, [cachedPdfSummaries]);

  const cachedPdfByCanonical = useMemo(() => {
    const map = new Map<string, StoredPdfSummaryRecord>();
    for (const p of cachedPdfSummaries) {
      const mode = p.mode || 'executive';
      const lang = p.language || 'ne';
      if (mode !== 'executive' || lang !== 'ne') continue;
      if (isDirtyOrIncompletePdfRecord(p)) continue;
      const k = canonicalPdfKey(p.pdfName || p.pdfPath);
      if (k && !map.has(k)) map.set(k, p);
    }
    return map;
  }, [cachedPdfSummaries]);

  const cachedDafaMap = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    cachedDafaSummaries.forEach(d => map.set(d.docId, d));
    return map;
  }, [cachedDafaSummaries]);

  const cachedDafaByCanonical = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    for (const d of cachedDafaSummaries) {
      if (isDirtyOrIncompleteDafaRecord(d)) continue;
      const cPdf = canonicalPdfKey(d.pdfName || d.pdfPath);
      const secStr = (d.sectionId || '').trim();
      const anuStr = (d.anusuchiId || '').trim();
      const pageStr = (d.titlePage || '').trim();
      const k = `${cPdf}||${secStr}||${anuStr}||${pageStr}`;
      if (!map.has(k)) map.set(k, d);
      const secOnly = `${cPdf}||${secStr}||${anuStr}`;
      if (!map.has(secOnly)) map.set(secOnly, d);
      const normKey = `${cPdf}||${normalizeSectionLookupKey(d.sectionId || d.titleName)}||${normalizeSectionLookupKey(d.anusuchiId)}`;
      if (!map.has(normKey)) map.set(normKey, d);
    }
    return map;
  }, [cachedDafaSummaries]);

  const cachedUpdafaByCanonical = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    for (const d of cachedDafaSummaries) {
      if (!hasCleanUpdafaSummary(d)) continue;
      const cPdf = canonicalPdfKey(d.pdfName || d.pdfPath);
      const secStr = (d.sectionId || '').trim();
      const anuStr = (d.anusuchiId || '').trim();
      const pageStr = (d.titlePage || '').trim();
      const k = `${cPdf}||${secStr}||${anuStr}||${pageStr}`;
      if (!map.has(k)) map.set(k, d);
      const secOnly = `${cPdf}||${secStr}||${anuStr}`;
      if (!map.has(secOnly)) map.set(secOnly, d);
      const normKey = `${cPdf}||${normalizeSectionLookupKey(d.sectionId || d.titleName)}||${normalizeSectionLookupKey(d.anusuchiId)}`;
      if (!map.has(normKey)) map.set(normKey, d);
    }
    return map;
  }, [cachedDafaSummaries]);

  const hasCleanPdfSummary = (pdfPath: string, docId?: string, pdfName?: string): boolean => {
    const byId =
      (docId ? cachedPdfMap.get(docId) : undefined) ||
      cachedPdfMap.get(buildPdfSummaryDocId(pdfPath, 'executive', 'ne'));
    const rec =
      byId ||
      cachedPdfByPathMap.get(pdfPath) ||
      cachedPdfByCanonical.get(canonicalPdfKey(pdfName || pdfPath));
    return Boolean(rec && !isDirtyOrIncompletePdfRecord(rec));
  };

  const hasCleanDafaSummary = (docId: string, row?: LegalRow): boolean => {
    const direct = cachedDafaMap.get(docId);
    if (direct && !isDirtyOrIncompleteDafaRecord(direct)) return true;
    if (row) {
      const cPdf = canonicalPdfKey(row.pdf_name || row.pdf_path);
      const secStr = (row.section_id || '').trim();
      const anuStr = (row.anusuchi_id || '').trim();
      const pageStr = (row.title_page || row.anusuchi_print_page || '').trim();
      const k = `${cPdf}||${secStr}||${anuStr}||${pageStr}`;
      const secOnly = `${cPdf}||${secStr}||${anuStr}`;
      const normKey = `${cPdf}||${normalizeSectionLookupKey(row.section_id || row.title_name)}||${normalizeSectionLookupKey(row.anusuchi_id)}`;
      const canon =
        cachedDafaByCanonical.get(k) ||
        cachedDafaByCanonical.get(secOnly) ||
        cachedDafaByCanonical.get(normKey);
      if (canon && !isDirtyOrIncompleteDafaRecord(canon)) return true;
    }
    return false;
  };

  const hasCleanUpdafaOnly = (docId: string, row?: LegalRow): boolean => {
    const direct = cachedDafaMap.get(docId);
    if (direct && hasCleanUpdafaSummary(direct)) return true;
    if (row) {
      const cPdf = canonicalPdfKey(row.pdf_name || row.pdf_path);
      const secStr = (row.section_id || '').trim();
      const anuStr = (row.anusuchi_id || '').trim();
      const pageStr = (row.title_page || row.anusuchi_print_page || '').trim();
      const k = `${cPdf}||${secStr}||${anuStr}||${pageStr}`;
      const secOnly = `${cPdf}||${secStr}||${anuStr}`;
      const normKey = `${cPdf}||${normalizeSectionLookupKey(row.section_id || row.title_name)}||${normalizeSectionLookupKey(row.anusuchi_id)}`;
      const canon =
        cachedUpdafaByCanonical.get(k) ||
        cachedUpdafaByCanonical.get(secOnly) ||
        cachedUpdafaByCanonical.get(normKey);
      if (canon && hasCleanUpdafaSummary(canon)) return true;
    }
    return false;
  };

  const cleanPdfPathsRef = useRef<Set<string>>(new Set());
  const cleanDafaIdsRef = useRef<Set<string>>(new Set());
  const cleanUpdafaIdsRef = useRef<Set<string>>(new Set());
  const skipCachedRef = useRef<boolean>(skipCached);
  skipCachedRef.current = skipCached;

  useEffect(() => {
    const pdfSet = new Set<string>();
    for (const docItem of uniqueDocs) {
      if (hasCleanPdfSummary(docItem.path, undefined, docItem.filename)) {
        pdfSet.add(docItem.path);
      }
    }
    cleanPdfPathsRef.current = pdfSet;

    const dafaSet = new Set<string>();
    const updafaSet = new Set<string>();
    for (const [id, rec] of cachedDafaMap.entries()) {
      if (!isDirtyOrIncompleteDafaRecord(rec)) {
        dafaSet.add(id);
      }
      if (hasCleanUpdafaSummary(rec)) {
        updafaSet.add(id);
      }
    }
    cleanDafaIdsRef.current = dafaSet;
    cleanUpdafaIdsRef.current = updafaSet;
  });

  const pendingBatchDocs = useMemo(() => {
    if (!skipCached) return targetDocs;
    return targetDocs.filter(docItem => !hasCleanPdfSummary(docItem.path, undefined, docItem.filename));
  }, [targetDocs, skipCached, cachedPdfMap, cachedPdfByPathMap, cachedPdfByCanonical]);

  const pendingBatchRows = useMemo(() => {
    if (!skipCached) return targetRows;
    return targetRows.filter(row => !hasCleanDafaSummary(buildDafaSummaryDocId(row), row));
  }, [targetRows, skipCached, cachedDafaMap, cachedDafaByCanonical]);

  const pendingBatchUpdafaRows = useMemo(() => {
    if (!skipCached) return targetRows;
    return targetRows.filter(row => !hasCleanUpdafaOnly(buildDafaSummaryDocId(row), row));
  }, [targetRows, skipCached, cachedDafaMap, cachedUpdafaByCanonical]);

  const rawFirestoreDafaMap = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    (rawFirestoreDafaSummaries || []).forEach(d => map.set(d.docId, d));
    return map;
  }, [rawFirestoreDafaSummaries]);

  const mergedExistingDafaMap = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    rawFirestoreDafaMap.forEach((v, k) => map.set(k, v));
    cachedDafaMap.forEach((v, k) => map.set(k, v));
    return map;
  }, [rawFirestoreDafaMap, cachedDafaMap]);

  const rowByDocId = useMemo(() => {
    const map = new Map<string, LegalRow>();
    allRows.forEach(r => map.set(buildDafaSummaryDocId(r), r));
    return map;
  }, [allRows]);

  const portalCoverage = useMemo(
    () =>
      computeSummaryCoverage(
        documents,
        allRows,
        cachedPdfSummaries,
        cachedDafaSummaries,
        updafaInventory
      ),
    [documents, allRows, cachedPdfSummaries, cachedDafaSummaries, updafaInventory]
  );

  const importDocStatusByPath = useMemo(() => {
    const map = new Map<
      string,
      {
        pdfReady: boolean;
        dafaReady: boolean;
        updafaReady: boolean;
        cleanDafas: number;
        cleanUpdafas: number;
        totalDafas: number;
        pendingDafas: number;
        pendingUpdafas: number;
        detectedUpdafas: number;
        completedDetectedUpdafas: number;
        pendingDetectedUpdafas: number;
        isFullyDone: boolean;
      }
    >();
    for (const docItem of uniqueDocs) {
      const cov = portalCoverage.docStatusByPath.get(docItem.path);
      if (cov) {
        map.set(docItem.path, {
          pdfReady: cov.pdfReady,
          dafaReady: cov.dafaReady,
          updafaReady: cov.updafaReady,
          cleanDafas: cov.cleanDafas,
          cleanUpdafas: cov.cleanUpdafas,
          totalDafas: cov.totalRows,
          pendingDafas: cov.pendingDafas,
          pendingUpdafas: cov.pendingUpdafas,
          detectedUpdafas: cov.detectedUpdafas,
          completedDetectedUpdafas: cov.completedDetectedUpdafas,
          pendingDetectedUpdafas: cov.pendingDetectedUpdafas,
          isFullyDone: cov.isComplete,
        });
      }
    }
    return map;
  }, [uniqueDocs, portalCoverage]);

  const updafaInventoryByCanonical = useMemo(() => {
    const map = new Map<string, PdfUpdafaInventoryRecord>();
    for (const inv of updafaInventory || []) {
      if (!inv) continue;
      const k = inv.docKey || canonicalPdfKey(inv.pdfName || inv.pdfPath);
      if (k && !map.has(k)) map.set(k, inv);
    }
    return map;
  }, [updafaInventory]);

  const defaultImportFolder = useMemo(() => {
    if (importSkipCachedDafas) {
      const twelvePending = uniqueFolders.find(
        f =>
          f.trim().startsWith('१२.') &&
          uniqueDocs.some(
            d => d.folderName === f && !importDocStatusByPath.get(d.path)?.isFullyDone
          )
      );
      if (twelvePending) return twelvePending;
      const firstPendingFolder = uniqueFolders.find(f =>
        uniqueDocs.some(
          d => d.folderName === f && !importDocStatusByPath.get(d.path)?.isFullyDone
        )
      );
      if (firstPendingFolder) return firstPendingFolder;
    }
    return (
      uniqueFolders.find(f => f.trim().startsWith('१२.')) ||
      uniqueFolders[0] ||
      ''
    );
  }, [uniqueFolders, uniqueDocs, importSkipCachedDafas, importDocStatusByPath]);

  const activeImportFolder = useMemo(() => {
    if (importFolder && uniqueFolders.includes(importFolder)) return importFolder;
    return defaultImportFolder;
  }, [importFolder, uniqueFolders, defaultImportFolder]);

  const docsInImportFolder = useMemo(() => {
    return uniqueDocs.filter(d => d.folderName === activeImportFolder);
  }, [uniqueDocs, activeImportFolder]);

  const selectedImportDoc = useMemo(() => {
    if (importDocPath) {
      const exact = docsInImportFolder.find(d => d.path === importDocPath);
      if (exact) return exact;
    }
    if (importSkipCachedDafas) {
      const firstPendingInFolder = docsInImportFolder.find(
        d => !importDocStatusByPath.get(d.path)?.isFullyDone
      );
      if (firstPendingInFolder) return firstPendingInFolder;
    }
    return (
      docsInImportFolder.find(d => d.filename.trim().startsWith('१२.१')) ||
      docsInImportFolder[0] ||
      uniqueDocs[0]
    );
  }, [importDocPath, docsInImportFolder, uniqueDocs, importSkipCachedDafas, importDocStatusByPath]);

  const importDocPdfId = useMemo(() => {
    if (!selectedImportDoc) return '';
    return buildPdfSummaryDocId(selectedImportDoc.path, 'executive', 'ne');
  }, [selectedImportDoc]);

  const importDocHasCleanPdfSummary = useMemo(() => {
    if (!selectedImportDoc) return false;
    return hasCleanPdfSummary(selectedImportDoc.path, importDocPdfId, selectedImportDoc.filename);
  }, [selectedImportDoc, importDocPdfId, cachedPdfMap, cachedPdfByPathMap, cachedPdfByCanonical]);

  const importDocAllRows = useMemo(() => {
    if (!selectedImportDoc) return [];
    const direct = rowsByPdfPathMap.get(selectedImportDoc.path);
    const list =
      direct && direct.length > 0
        ? direct
        : rowsByCanonicalMap.get(canonicalPdfKey(selectedImportDoc.filename || selectedImportDoc.path)) || [];
    return [...list].sort(
      (a, b) =>
        (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
    );
  }, [rowsByPdfPathMap, rowsByCanonicalMap, selectedImportDoc]);

  const importDocCleanDafaCount = useMemo(() => {
    let clean = 0;
    for (const r of importDocAllRows) {
      if (hasCleanDafaSummary(buildDafaSummaryDocId(r), r)) clean++;
    }
    return clean;
  }, [importDocAllRows, cachedDafaMap, cachedDafaByCanonical]);

  const importDocCleanUpdafaCount = useMemo(() => {
    let clean = 0;
    for (const r of importDocAllRows) {
      if (hasCleanUpdafaOnly(buildDafaSummaryDocId(r), r)) clean++;
    }
    return clean;
  }, [importDocAllRows, cachedDafaMap, cachedUpdafaByCanonical]);

  const importHasNoIndexedRows = useMemo(() => {
    return importDocAllRows.length === 0;
  }, [importDocAllRows.length]);

  const selectedImportInventory = useMemo(() => {
    if (!selectedImportDoc) return undefined;
    return updafaInventoryByCanonical.get(
      canonicalPdfKey(selectedImportDoc.filename || selectedImportDoc.path)
    );
  }, [selectedImportDoc, updafaInventoryByCanonical]);

  const importTargetDafasAll = useMemo(() => {
    const effectiveSubclauses = importIncludeSubclauses || importPromptTarget === 'updafa';
    return importDocAllRows
      .map((row, idx) => {
        const docId = buildDafaSummaryDocId(row);
        const dafaDone = hasCleanDafaSummary(docId, row);
        const updafaDone = hasCleanUpdafaOnly(docId, row);
        const secKey = buildCanonicalSectionKey(row);
        const invEntry = selectedImportInventory?.perSectionCounts?.[secKey];
        return {
          indexInPdf: idx + 1,
          docId,
          row,
          dafaDone,
          updafaDone,
          invEntry,
        };
      })
      .filter(entry => {
        if (!importSkipCachedDafas) return true;
        if (importPromptTarget === 'updafa') return !entry.updafaDone;
        if (importPromptTarget === 'dafas') return !entry.dafaDone;
        if (!effectiveSubclauses) return !entry.dafaDone;
        return !entry.dafaDone || !entry.updafaDone;
      });
  }, [
    importDocAllRows,
    importSkipCachedDafas,
    importIncludeSubclauses,
    importPromptTarget,
    selectedImportInventory,
    cachedDafaMap,
    cachedDafaByCanonical,
    cachedUpdafaByCanonical,
  ]);

  const importBatchChunks = useMemo(() => {
    const size = Math.max(5, importChunkSize);
    if (importTargetDafasAll.length <= size) return [];
    const chunks: Array<{
      index: number;
      label: string;
      sectionRange: string;
      pageRangeLabel: string;
      minPage: number | null;
      maxPage: number | null;
    }> = [];
    for (let i = 0; i < importTargetDafasAll.length; i += size) {
      const slice = importTargetDafasAll.slice(i, i + size);
      const sliceRows = slice.map(s => s.row);
      const secRange = computeSectionRangeLabel(sliceRows);
      const pgRange = computeChunkPageRange(sliceRows);
      const idx = Math.floor(i / size);
      const numRange = `${toDevaNum(i + 1)}–${toDevaNum(Math.min(importTargetDafasAll.length, i + size))}`;
      const shortRange = secRange || numRange;
      const pgSuffix = pgRange.label ? ` · ${pgRange.label}` : '';
      chunks.push({
        index: idx,
        label: `भाग ${toDevaNum(idx + 1)}: ${shortRange}${pgSuffix}`,
        sectionRange: shortRange,
        pageRangeLabel: pgRange.label,
        minPage: pgRange.minPage,
        maxPage: pgRange.maxPage,
      });
    }
    return chunks;
  }, [importTargetDafasAll, importChunkSize]);

  const effectiveImportChunkIndex = useMemo(() => {
    if (importBatchChunks.length === 0) return -1;
    if (importBatchChunkIndex < 0) return -1;
    return Math.min(importBatchChunkIndex, importBatchChunks.length - 1);
  }, [importBatchChunkIndex, importBatchChunks.length]);

  const importTargetDafas = useMemo(() => {
    if (effectiveImportChunkIndex < 0 || importBatchChunks.length === 0) {
      return importTargetDafasAll;
    }
    const size = Math.max(5, importChunkSize);
    const start = effectiveImportChunkIndex * size;
    return importTargetDafasAll.slice(start, start + size);
  }, [importTargetDafasAll, effectiveImportChunkIndex, importBatchChunks.length, importChunkSize]);

  const activeImportChunk = useMemo(() => {
    if (effectiveImportChunkIndex < 0) return null;
    return importBatchChunks[effectiveImportChunkIndex] || null;
  }, [importBatchChunks, effectiveImportChunkIndex]);

  const activeImportChunkPageRange = useMemo(
    () => computeChunkPageRange(importTargetDafas.map(d => d.row)),
    [importTargetDafas]
  );

  const importTargetBreakdownLabel = useMemo(() => {
    if (importHasNoIndexedRows) {
      return 'नयाँ थपिएको PDF (० दफा): दफा १ देखि अन्तिम दफा र सबै अनुसूचीहरू सहितको सम्पूर्ण १०-स्तम्भ तालिका र कार्यकारी सारांश (एकैपटक)';
    }
    if (importTargetDafas.length === 0) return '० रेकर्ड';
    const mainRows = importTargetDafas.filter(e => !isAnusuchiRow(e.row));
    const anuRows = importTargetDafas.filter(e => isAnusuchiRow(e.row));
    const parts: string[] = [];

    if (mainRows.length > 0) {
      const typeLabel = (mainRows[0].row.type || 'दफा').trim();
      const firstId = (mainRows[0].row.section_id || '१.').trim();
      const lastId = (mainRows[mainRows.length - 1].row.section_id || '').trim();
      const rangeStr = firstId && lastId && firstId !== lastId ? `${firstId} → ${lastId}` : firstId;
      parts.push(
        `${toDevaNum(mainRows.length)} ${typeLabel}${rangeStr ? ` (${rangeStr})` : ''}`
      );
    }

    if (anuRows.length > 0) {
      const firstAnu = (anuRows[0].row.anusuchi_id || anuRows[0].row.section_id || 'अनुसूची-१').trim();
      const lastAnu = (
        anuRows[anuRows.length - 1].row.anusuchi_id ||
        anuRows[anuRows.length - 1].row.section_id ||
        ''
      ).trim();
      const anuRange =
        firstAnu && lastAnu && firstAnu !== lastAnu ? `${firstAnu} → ${lastAnu}` : firstAnu;
      parts.push(
        `${toDevaNum(anuRows.length)} अनुसूची${anuRange ? ` (${anuRange})` : ''}`
      );
    }

    const totalDetectedInTarget = importTargetDafas.reduce(
      (sum, e) => sum + (e.invEntry?.updafaCount || 0),
      0
    );
    const updafaSuffix =
      totalDetectedInTarget > 0 ? ` · ${toDevaNum(totalDetectedInTarget)} उपदफा` : '';

    return `कुल ${toDevaNum(importTargetDafas.length)} रेकर्ड: ${parts.join(' + ')}${updafaSuffix}`;
  }, [importHasNoIndexedRows, importTargetDafas]);

  const importIncludePdfInPrompt = useMemo(() => {
    const wantsPdf = importPromptTarget === 'both' || importPromptTarget === 'pdf';
    if (!wantsPdf) return false;
    if (importHasNoIndexedRows) return true;
    if (importSkipCachedDafas && importDocHasCleanPdfSummary) return false;
    return true;
  }, [importPromptTarget, importHasNoIndexedRows, importSkipCachedDafas, importDocHasCleanPdfSummary]);

  const importIncludeDafasInPrompt = useMemo(() => {
    const wantsDafas =
      importPromptTarget === 'both' ||
      importPromptTarget === 'dafas' ||
      importPromptTarget === 'updafa';
    if (!wantsDafas) return false;
    if (importHasNoIndexedRows) return true;
    return importTargetDafas.length > 0;
  }, [importPromptTarget, importHasNoIndexedRows, importTargetDafas.length]);

  const handleJumpToNextPendingImportDoc = () => {
    if (docsInImportFolder.length === 0) return;
    const currentIdx = selectedImportDoc
      ? docsInImportFolder.findIndex(d => d.path === selectedImportDoc.path)
      : -1;

    if (!importSkipCachedDafas) {
      if (docsInImportFolder.length <= 1) return;
      const nextIdx = (Math.max(0, currentIdx) + 1) % docsInImportFolder.length;
      setImportDocPath(docsInImportFolder[nextIdx].path);
      return;
    }

    // Search forward inside the current folder for a pending PDF
    for (let offset = 1; offset <= docsInImportFolder.length; offset++) {
      const candidate = docsInImportFolder[(Math.max(0, currentIdx) + offset) % docsInImportFolder.length];
      if (!importDocStatusByPath.get(candidate.path)?.isFullyDone) {
        if (candidate.path !== selectedImportDoc?.path) {
          setImportDocPath(candidate.path);
          return;
        }
      }
    }

    // If all PDFs in the current folder are already prepared, jump to the next folder that has pending work
    const folderIdx = uniqueFolders.indexOf(activeImportFolder);
    for (let fOffset = 1; fOffset <= uniqueFolders.length; fOffset++) {
      const nextFolder = uniqueFolders[(Math.max(0, folderIdx) + fOffset) % uniqueFolders.length];
      const nextDoc = uniqueDocs.find(
        d => d.folderName === nextFolder && !importDocStatusByPath.get(d.path)?.isFullyDone
      );
      if (nextDoc) {
        setImportFolder(nextFolder);
        setImportDocPath(nextDoc.path);
        setImportMessage(`फोल्डर "${activeImportFolder}" पूरा भएकाले अर्को बाँकी "${nextDoc.filename}" छानियो।`);
        return;
      }
    }

    setImportMessage('सबै फोल्डर र PDF का सारांश पहिले नै तयार र सेभ भइसकेका छन् ✅');
  };

  const suggestedImportJsonFilename = useMemo(() => {
    if (!selectedImportDoc) return 'कानुनी_सारांश.json';
    const cleanBase = selectedImportDoc.filename
      .replace(/\.pdf$/i, '')
      .trim()
      .replace(/\s+/g, '_')
      .replace(/[\\/:*?"<>|]+/g, '');
    const partSuffix =
      activeImportChunk && effectiveImportChunkIndex >= 0
        ? `_भाग${effectiveImportChunkIndex + 1}`
        : '';
    return `${cleanBase || 'कानुनी_कागजात'}${partSuffix}_सारांश.json`;
  }, [selectedImportDoc, activeImportChunk, effectiveImportChunkIndex]);

  const generatedExternalPrompt = useMemo(() => {
    if (!selectedImportDoc) return '';
    const includePdf = importIncludePdfInPrompt;
    const includeDafas = importIncludeDafasInPrompt;
    if (!includePdf && !includeDafas) return '';

    const isNewPdfExtraction = importHasNoIndexedRows;
    const pdfFolderId = selectedImportDoc.folderId || '';
    const pdfFolderName = selectedImportDoc.folderName || activeImportFolder;
    const pdfName = selectedImportDoc.filename;
    const pdfPath = selectedImportDoc.path;
    const cBase = canonicalPdfKey(pdfName || pdfPath) || 'doc';
    const effectiveSubclauses = importIncludeSubclauses || importPromptTarget === 'updafa';

    const isConstitutionDoc = /संविधान|संबिधान/i.test(pdfName);
    const isRuleDoc = /नियम|नियमावली/i.test(pdfName);
    const subclauseNoun = isConstitutionDoc ? 'उपधारा' : isRuleDoc ? 'उपनियम' : 'उपदफा';
    const sectionNoun = isConstitutionDoc ? 'धारा' : isRuleDoc ? 'नियम' : 'दफा';

    const targetDafaPayload = importTargetDafas.map(entry => ({
      docId: entry.docId,
      sectionId: entry.row.section_id || '',
      titleName: entry.row.title_name || '',
      titlePage: entry.row.title_page || entry.row.anusuchi_print_page || '',
      recordType: entry.row.type || sectionNoun,
      anusuchiId: entry.row.anusuchi_id || '',
      anusuchiTitle: entry.row.anusuchi_title || '',
      dafaDone: entry.dafaDone,
      updafaDone: entry.updafaDone,
      invEntry: entry.invEntry,
      isAnu: isAnusuchiRow(entry.row),
    }));

    const allTargetHaveDafaSummary =
      !isNewPdfExtraction &&
      targetDafaPayload.length > 0 &&
      targetDafaPayload.every(item => item.dafaDone);
    const isUpdafaOnlyMode =
      !isNewPdfExtraction &&
      !includePdf &&
      (importPromptTarget === 'updafa' || (effectiveSubclauses && allTargetHaveDafaSummary));

    const pdfTemplate = {
      docId: importDocPdfId,
      pdfPath,
      pdfName,
      folderId: pdfFolderId,
      folderName: pdfFolderName,
      mode: 'executive',
      language: 'ne',
      documentTitle: pdfName.replace(/\.pdf$/i, ''),
      overview: '२ देखि ४ अनुच्छेदको स्पष्ट, आधिकारिक र शैक्षिक कार्यकारी सारांश...',
      keyPoints: ['मुख्य कानुनी बुँदा १', 'मुख्य कानुनी बुँदा २', 'मुख्य कानुनी बुँदा ३', 'मुख्य कानुनी बुँदा ४', 'मुख्य कानुनी बुँदा ५'],
      importantSections: [
        {
          reference: `${sectionNoun} १`,
          title: 'संक्षिप्त नाम र प्रारम्भ',
          summary: effectiveSubclauses
            ? `मूल व्यवस्था १ वाक्य + ${subclauseNoun} (१), (२)... र खण्ड (क), (ख)... को क्रमबद्ध नेपाली विवरण।`
            : '१–२ वाक्यको स्पष्ट व्याख्या।',
          page: '१',
        },
      ],
      complianceAndDeadlines: ['अधिकार, हदम्याद, प्रक्रिया वा दण्ड-सजाय सम्बन्धी मुख्य बुँदाहरू...'],
      schedulesOverview: ['अनुसूचीहरू भए तिनको सारांश, नभए "यस कागजातमा छुट्टै अनुसूची उल्लेख छैन।"'],
      totalPages: selectedImportInventory?.totalPages || 10,
      analyzedRange: 'पूरा कागजात',
      inputMethod: 'text-extracted',
      modelUsed: 'external-ai',
    };

    const sampleDafaSummaryText = effectiveSubclauses
      ? `मूल व्यवस्थाको १–२ वाक्यको सार...\n• ${subclauseNoun} (१): पहिलो ${subclauseNoun}को स्पष्ट प्रावधान...\n• ${subclauseNoun} (२): दोस्रो ${subclauseNoun}, खण्ड (क), (ख)... र परन्तुकको विवरण...`
      : 'यस प्रावधानको २–३ वाक्यको स्पष्ट, आधिकारिक र शुद्ध नेपाली युनिकोड सारांश...';

    const sampleUpdafaSummaryText = `• ${subclauseNoun} (१): पहिलो ${subclauseNoun}को स्पष्ट प्रावधान...\n• ${subclauseNoun} (२): दोस्रो ${subclauseNoun}, खण्ड (क), (ख)... र परन्तुकको विवरण...`;

    const sampleUpdafaItems = [
      {
        label: '(१)',
        title: `पहिलो ${subclauseNoun}को मूल विषय`,
        summaryNepali: `पहिलो ${subclauseNoun}को स्पष्ट र पूर्ण नेपाली कानुनी व्यवस्था (र भएमा खण्ड (क), (ख)... समेत)।`,
        obligations: ['मुख्य दायित्व, शर्त वा अधिकार'],
      },
      {
        label: '(२)',
        title: `दोस्रो ${subclauseNoun} वा अपवाद`,
        summaryNepali: `दोस्रो ${subclauseNoun}, प्रक्रिया, परन्तुक वा स्पष्टीकरणको पूर्ण विवरण।`,
        obligations: ['समयसीमा, शुल्क, दण्ड वा प्रक्रिया'],
      },
    ];

    const dafaSample = isNewPdfExtraction
      ? [
          {
            docId: `${cBase}_dafa_1`,
            sectionId: '१.',
            titleName: 'संक्षिप्त नाम र प्रारम्भ',
            titlePage: '१',
            recordType: sectionNoun,
            anusuchiId: '',
            anusuchiTitle: '',
            summaryNepali: sampleDafaSummaryText,
            keyObligations: ['मुख्य दायित्व, शर्त, हदम्याद वा प्रक्रिया'],
            ...(effectiveSubclauses
              ? { updafaSummary: sampleUpdafaSummaryText, updafaItems: sampleUpdafaItems }
              : {}),
          },
          {
            docId: `${cBase}_dafa_2`,
            sectionId: '२.',
            titleName: 'परिभाषा',
            titlePage: '१',
            recordType: sectionNoun,
            anusuchiId: '',
            anusuchiTitle: '',
            summaryNepali: effectiveSubclauses
              ? 'यस कागजातमा प्रयुक्त मुख्य कानुनी शब्दहरूको परिभाषा:\n• खण्ड (क): ...\n• खण्ड (ख): ...'
              : 'यस कागजातमा प्रयुक्त मुख्य कानुनी शब्दहरूको परिभाषा...',
            keyObligations: ['परिभाषित प्रमुख शब्दहरू'],
            ...(effectiveSubclauses
              ? { updafaSummary: sampleUpdafaSummaryText, updafaItems: sampleUpdafaItems }
              : {}),
          },
        ]
      : targetDafaPayload.slice(0, 1).map(d =>
          isUpdafaOnlyMode
            ? {
                docId: d.docId,
                sectionId: d.sectionId || d.anusuchiId,
                updafaSummary: sampleUpdafaSummaryText,
                updafaItems: sampleUpdafaItems,
              }
            : {
                docId: d.docId,
                sectionId: d.sectionId || d.anusuchiId,
                ...(d.dafaDone
                  ? {}
                  : {
                      summaryNepali: sampleDafaSummaryText,
                      keyObligations: ['मुख्य दायित्व, शर्त, हदम्याद वा प्रक्रिया'],
                    }),
                ...(effectiveSubclauses
                  ? { updafaSummary: sampleUpdafaSummaryText, updafaItems: sampleUpdafaItems }
                  : {}),
              }
        );

    const legalRowsSample = [
      {
        section_id: '१.',
        title_name: 'संक्षिप्त नाम र प्रारम्भ',
        title_page: '१',
        anusuchi_id: '',
        anusuchi_title: '',
        anusuchi_print_page: '',
        type: sectionNoun,
      },
      {
        section_id: '२.',
        title_name: 'परिभाषा',
        title_page: '१',
        anusuchi_id: '',
        anusuchi_title: '',
        anusuchi_print_page: '',
        type: sectionNoun,
      },
    ];

    const schemaObj: Record<string, any> = {
      pdfName,
      pdfPath,
      folderId: pdfFolderId,
      folderName: pdfFolderName,
    };
    if (includePdf) schemaObj.pdfSummaries = [pdfTemplate];
    if (includeDafas) schemaObj.dafaSummaries = dafaSample;
    if (isNewPdfExtraction) schemaObj.legalRows = legalRowsSample;
    else if (!includePdf && !isNewPdfExtraction && !includeDafas) schemaObj.dafaSummaries = [];

    const totalDafaCountDeva = toDevaNum(targetDafaPayload.length);
    const totalDetectedInPdf = selectedImportInventory?.totalDetectedUpdafas || 0;
    const targetDetectedCount = targetDafaPayload.reduce(
      (sum, item) => sum + (item.invEntry?.updafaCount || 0),
      0
    );

    const compactTargetDafaList =
      targetDafaPayload.length > 0
        ? targetDafaPayload
            .map(item => {
              const idLabel = item.anusuchiId || item.sectionId || '-';
              const pageLabel = item.titlePage || '-';
              const rawTitle = (item.titleName || item.anusuchiTitle || '')
                .replace(/\s+/g, ' ')
                .trim();
              const cleanTitle = rawTitle.length > 50 ? `${rawTitle.slice(0, 47)}...` : rawTitle;
              const dafaStateTag =
                item.dafaDone && item.updafaDone
                  ? 'पूर्ण✓'
                  : item.dafaDone
                  ? 'दफा✓'
                  : item.updafaDone
                  ? 'उपदफा✓'
                  : 'दफा+उपदफा बाँकी';
              let updafaHint = '';
              if (item.isAnu) {
                updafaHint = 'अनुसूची (१)';
              } else if (item.invEntry && item.invEntry.updafaCount > 0) {
                updafaHint = `${subclauseNoun} ${toDevaNum(item.invEntry.updafaCount)} [${item.invEntry.labels.join(',')}]`;
              } else if (item.invEntry?.source === 'single-clause') {
                updafaHint = `एकल (० ${subclauseNoun})`;
              } else {
                updafaHint = `PDF बाट ${subclauseNoun} (१)(२)... यकिन`;
              }
              return `${item.docId} | ${idLabel} | पृ.${pageLabel} | ${dafaStateTag} | ${updafaHint} | ${cleanTitle}`;
            })
            .join('\n')
        : '(कुनै बाँकी रेकर्ड छैन)';

    const inventoryOverviewLine = selectedImportInventory
      ? selectedImportInventory.scanStatus === 'extracted'
        ? `PDF स्क्यान (${subclauseNoun} गणना): कुल ${toDevaNum(totalDetectedInPdf)} वास्तविक ${subclauseNoun} (${toDevaNum(selectedImportInventory.sectionsWithUpdafas)} ${sectionNoun}मा) पत्ता लागेका छन्${targetDetectedCount > 0 ? ` — यस भागमा ${toDevaNum(targetDetectedCount)} ${subclauseNoun} पूरा गर्नुपर्नेछ` : ''}।`
        : `PDF स्क्यान स्थिति: ${selectedImportInventory.scanStatus === 'ocr-needed' ? 'स्क्यान/छवि PDF — प्रत्येक पृष्ठको छवि पढेर वास्तविक (१), (२), (३)... निकाल्नुहोस्' : 'आंशिक स्क्यान — PDF बाट प्रत्येक ' + subclauseNoun + ' जाँची निकाल्नुहोस्'}।`
      : `नोट: PDF पृष्ठ हेरी प्रत्येक ${sectionNoun} भित्रका सबै ${subclauseNoun} (१), (२), (३)... अनिवार्य निकाल्नुहोस्।`;

    const chunkNoteLine = activeImportChunk
      ? `चयनित खण्ड: ${activeImportChunk.label} (बाँकी ${toDevaNum(importTargetDafasAll.length)} मध्ये यही ${totalDafaCountDeva} रेकर्ड मात्र — अघिल्ला/पछिल्ला खण्ड नछुनुहोस्)`
      : '';
    const pageRangeGuidance = activeImportChunkPageRange.label
      ? `लक्षित PDF पृष्ठ दायरा: मुख्य रूपमा ${activeImportChunkPageRange.label} (यदि च्याटमा सो खण्डको PDF वा सानो PDF फाइल संलग्न छ भने सम्पूर्ण पृष्ठहरू पढेर सिधै माथिको JSON दिनुहोस्; यदि PDF संलग्न छैन र ठूलो PDF मा ती पृष्ठ नदेखिएमा मात्र स्पष्ट सूचना दिनुहोस्)।`
      : '';

    const lines: string[] = [
      'तपाईं नेपाल कानुन आयोग, मुद्रण विभाग (नेपाल राजपत्र), भूमि व्यवस्थापन तथा अभिलेख विभाग र नापी विभागका आधिकारिक कानुनी दस्तावेजहरूको विशेषज्ञ नेपाली कानुनी विश्लेषक हुनुहुन्छ।',
      'यी सामग्रीहरू सर्वसाधारण र विद्यार्थीहरूलाई शैक्षिक तथा कानुनी जानकारी दिनका लागि मात्र हुबहु र तथ्यगत रूपमा तयार गरिँदैछन्।',
      '',
      '=== लक्षित दस्तावेज विवरण (TARGET DOCUMENT) ===',
      `फोल्डर (Folder): ${pdfFolderName} (ID: ${pdfFolderId})`,
      `PDF फाइल नाम: ${pdfName}`,
      `PDF Repository Path: ${pdfPath}`,
      `PDF Doc ID: ${importDocPdfId}`,
      inventoryOverviewLine,
      ...(chunkNoteLine ? [chunkNoteLine] : []),
      ...(pageRangeGuidance ? [pageRangeGuidance] : []),
      `आउटपुट फाइल नाम (Downloadable JSON File): ${suggestedImportJsonFilename}`,
      '',
      '=== अनिवार्य नियमहरू (STRICT RULES — पुरै र डाउनलोडयोग्य .json फाइल) ===',
      '१. १००% शुद्ध नेपाली देवनागरी युनिकोडमा मात्र लेख्नुहोस्। कुनै पनि अङ्ग्रेजी वाक्य, "Note:", "Wait", टिप्पणी वा ब्रोकन Preeti/CMap अक्षर (जस्तै िमतपूमतय, मममत, ठदनु, र्दताा) नलेख्नुहोस्।',
      '२. माथि दिइएको pdfName, pdfPath र folderId हुबहु यही नै राख्नुहोस्।',
      isNewPdfExtraction
        ? `३. नयाँ थपिएको PDF — सम्पूर्ण ${sectionNoun} र ${subclauseNoun} सुरुदेखि अन्त्यसम्म क्रमबद्ध निकाल्नुहोस्: यस संलग्न PDF कागजातलाई सुरुदेखि अन्त्यसम्म पूरै अध्ययन गरी कुनै पनि परिच्छेद, ${sectionNoun}, ${subclauseNoun} वा अनुसूची नछोडी एउटै पूर्ण JSON भित्र निकाल्नुहोस्। बीचमा काटछाँट वा "..." नगर्नुहोस् वा "बाँकी अर्को भागमा" नभनी पुरै एकैपटकमा तयार गर्नुहोस्।`
        : includeDafas
        ? `३. यस भागका सबै ${totalDafaCountDeva}/${totalDafaCountDeva} वटै रेकर्ड नछोडी एकैपटक पूरा गर्नुहोस्: तल सूचीबद्ध ${importTargetBreakdownLabel} भित्रको एउटा पनि रेकर्ड वा ${subclauseNoun} नछोड्नुहोस्। कृपया बीचैमा "अर्को खण्ड पठाऊँ कि?", "Continue?" वा आंशिक उत्तर नदिई ${includePdf ? 'PDF सारांश सहित ' : ''}सबै ${totalDafaCountDeva} वटै रेकर्ड एउटै पूर्ण JSON भित्र समेट्नुहोस्।`
        : '३. भाग-भाग वा संक्षिप्त नगरी सम्पूर्ण PDF कागजातको पूर्ण सारांश एउटै पूर्ण JSON भित्र तयार गर्नुहोस्।',
      isNewPdfExtraction
        ? `४. १०-स्तम्भ तालिका र सारांश दुवै समावेश गर्नुहोस्: JSON मा "pdfSummaries", "dafaSummaries" (प्रत्येक ${sectionNoun} को सारांश र ${subclauseNoun} सहित) र "legalRows" एकैसाथ दिनुहोस् ताकि पोर्टलमा सबै ${sectionNoun} तुरुन्तै इन्डेक्स भई शतप्रतिशत हरियो टिक (✅) लागोस्।`
        : `४. डाउनलोड गर्न मिल्ने .json फाइल दिनुहोस्: तयार भएको सम्पूर्ण वैध UTF-8 (ensure_ascii=False) JSON डाटालाई "${suggestedImportJsonFilename}" नामको सिधै डाउनलोड गर्न मिल्ने .json फाइल (Downloadable .json File / Code Interpreter / Artifact File) बनाएर दिनुहोस्। यदि तपाईंसँग फाइल डाउनलोड बनाउने सुविधा उपलब्ध छैन भने मात्र पूरा वैध JSON एउटै \`\`\`json कोड ब्लकमा (कुनै काटछाँट वा "..." नराखी) दिनुहोस्।`,
      '५. स्क्यान वा CMap फन्ट समस्या भएमा: यदि संलग्न PDF स्क्यान गरिएको (इमेज-आधारित) छ वा टेक्स्ट निकाल्दा अक्षर बिग्रिएको देखिन्छ वा वाटरमार्क छ भने पनि पृष्ठ इमेज/OCR बाट वास्तविक नेपाली कानुनी पाठ पढेर सही सारांश लेख्नुहोस्। "उपलब्ध सामग्रीमा समावेश छैन", "शीर्षकअनुसार मात्र" वा "ढाँचा उपलब्ध छैन" जस्ता खाली बहाना कदापि नलेख्नुहोस्।',
      isNewPdfExtraction
        ? `६. डाउनलोड गर्न मिल्ने .json फाइल: तयार भएको सम्पूर्ण वैध UTF-8 (ensure_ascii=False) JSON डाटालाई "${suggestedImportJsonFilename}" नामको सिधै डाउनलोड गर्न मिल्ने .json फाइल (वा एउटै पूर्ण \`\`\`json कोड ब्लकमा) दिनुहोस्।`
        : isUpdafaOnlyMode
        ? `६. टोकन बचत (${subclauseNoun} मात्र मोड): तलका ${sectionNoun}हरूमा मूल दफा सारांश (दफा✓) पहिले नै Turso मा सुरक्षित भइसकेको छ — त्यसैले अनावश्यक रूपमा "summaryNepali" दोहोर्‍याएर टोकन खर्च नगर्नुहोस्। केवल "docId", "sectionId", "updafaSummary" र "updafaItems" (र "दफा+उपदफा बाँकी" लेखिएको भएमा मात्र "summaryNepali") आउटपुट दिनुहोस्।`
        : `६. टोकन बचत ढाँचा: "dafaSummaries" का प्रत्येक रेकर्डमा तलको नमूना अनुसार "docId", "sectionId" सहित (जसमा "दफा+उपदफा बाँकी" छ त्यसमा "summaryNepali", "keyObligations" र सबैमा "${subclauseNoun}" को लागि "updafaSummary" / "updafaItems") राख्नुहोस्।`,
      ...(effectiveSubclauses
        ? [
            `७. ${subclauseNoun} निकाल्ने कडा र पूर्ण नियम (एकदम महत्वपूर्ण):`,
            `   • यदि सूचीमा "${subclauseNoun} N वटा [(१), (२), ...]" उल्लेख छ भने त्यति नै वटा (र PDF मा थप संशोधित (२क), (३क)... वा खण्ड (क), (ख)... भए ती समेत) प्रत्येक ${subclauseNoun} छुट्टाछुट्टै "updafaItems" एरेमा {"label": "(१)", "title": "विषय", "summaryNepali": "स्पष्ट सारांश...", "obligations": [...]} ढाँचामा अनिवार्य लेख्नुहोस्। केवल (१) मात्र लेखेर (२), (३)... कहिल्यै नछोड्नुहोस्!`,
            `   • यदि कुनै ${sectionNoun} मा साँच्चै छुट्टै (१), (२) ${subclauseNoun} छैन ("एकल प्रावधान (० ${subclauseNoun})") वा "अनुसूची" हो भने पनि खाली नछोड्नुहोस् — "updafaSummary": "यस ${sectionNoun}मा छुट्टै ${subclauseNoun} छैन — एकल प्रावधान।" र "updafaItems": [{"label": "मूल प्रावधान", "title": "एकल व्यवस्था", "summaryNepali": "यस प्रावधानको पूरा सार...", "obligations": [...]}] अनिवार्य लेख्नुहोस् ताकि पोर्टलमा हरियो टिक (✅) लागोस्।`,
            `   • "updafaSummary" मा उक्त ${sectionNoun} भित्रका सबै ${subclauseNoun}हरूको बुँदागत समग्र सार (कम्तीमा २ वाक्य / ४०+ अक्षर) लेख्नुहोस्।`,
          ]
        : []),
    ];

    if (includeDafas) {
      if (isNewPdfExtraction) {
        lines.push(
          '',
          `=== निकाल्नुपर्ने ${sectionNoun}/अनुसूची र ${subclauseNoun} संरचना (ALL SECTIONS + SUBCLAUSES) ===`,
          `संलग्न PDF कागजात खोलेर ${sectionNoun} १, २, ३ ... अन्तिम ${sectionNoun} तथा अनुसूची १, २ ... सम्मका सबै रेकर्ड र तिनका सबै ${subclauseNoun} (१), (२)... तलको ढाँचा अनुसार "dafaSummaries" र "legalRows" मा क्रमशः राख्नुहोस्।`
        );
      } else {
        lines.push(
          '',
          `=== लक्षित सम्पूर्ण सूची (${importTargetBreakdownLabel} — docId | पहिचान | पृष्ठ | स्थिति | ${subclauseNoun} संख्या | शीर्षक) ===`,
          `तल दिइएका सबै ${totalDafaCountDeva} वटै रेकर्डको लागि "dafaSummaries" एरेमा एक-एक पूर्ण प्रविष्टि बनाउनुहोस् (एउटा पनि रेकर्ड वा ${subclauseNoun} नछोड्नुहोस्):`,
          compactTargetDafaList
        );
      }
    }

    lines.push(
      '',
      '=== अपेक्षित JSON फाइल ढाँचा (EXACT OUTPUT JSON SCHEMA) ===',
      isNewPdfExtraction
        ? `नोट: तलको "dafaSummaries" र "legalRows" मा संरचना देखाउन केवल २ नमूना छन् — वास्तविक आउटपुट .json फाइलमा यस PDF का ${sectionNoun} १ देखि अन्तिम ${sectionNoun} र सबै अनुसूचीसम्मका सम्पूर्ण रेकर्ड (र हरेक रेकर्डका सबै ${subclauseNoun}) समावेश गर्नुहोस्।`
        : includeDafas
        ? `नोट: तलको "dafaSummaries" मा संरचना देखाउन केवल १ नमूना मात्र छ — वास्तविक आउटपुट .json फाइलमा माथि सूचीबद्ध सबै ${totalDafaCountDeva} वटै रेकर्ड र प्रत्येकका सबै ${subclauseNoun} (१), (२), (३)... अनिवार्य राख्नुहोस्।`
        : 'तलको ढाँचा अनुसार पूर्ण वैध JSON तयार गरी डाउनलोड गर्न मिल्ने .json फाइल दिनुहोस्।',
      JSON.stringify(schemaObj, null, 2)
    );

    return lines.join('\n');
  }, [
    selectedImportDoc,
    activeImportFolder,
    importIncludePdfInPrompt,
    importIncludeDafasInPrompt,
    importIncludeSubclauses,
    importPromptTarget,
    importDocPdfId,
    importTargetDafas,
    importTargetDafasAll.length,
    importTargetBreakdownLabel,
    suggestedImportJsonFilename,
    importHasNoIndexedRows,
    selectedImportInventory,
    activeImportChunk,
    activeImportChunkPageRange,
  ]);

  const handleBatchImportJson = async () => {
    if (!externalJsonInput.trim()) {
      setImportMessage('कृपया बाह्य AI ले दिएको JSON डाटा पेस्ट गर्नुहोस्।');
      return;
    }
    const signed = await ensureSignedIn();
    if (!signed) {
      setImportMessage('कृपया मास्टर स्टोरमा सेभ गर्न Owner/Admin खाताबाट लगइन गर्नुहोस्।');
      return;
    }
    setImportingJson(true);
    setImportMessage('JSON जाँच तथा सेनिटाइज गरी Turso मास्टर स्टोरमा सेभ हुँदैछ...');
    try {
      const recovery = parseExternalAiJsonWithRecovery(externalJsonInput);
      const parsedRaw = recovery.data;
      const truncationNotice = recovery.recoveredFromTruncation
        ? ` ⚠️ नोट: JSON बीचमै${recovery.cutoffSectionHint ? ` (${recovery.cutoffSectionHint} नजिक)` : ''} काटिएको थियो, तर पूरा भएका ${toDevaNum(recovery.recoveredCount)} रेकर्ड सुरक्षित निकालियो!`
        : '';
      let rawPdfs: any[] = [];
      let rawDafas: any[] = [];

      if (Array.isArray(parsedRaw)) {
        for (const item of parsedRaw) {
          if (item && typeof item === 'object') {
            if ('overview' in item || 'keyPoints' in item) rawPdfs.push(item);
            else if (
              'summaryNepali' in item ||
              'summary_ne' in item ||
              'summary' in item ||
              'updafaSummary' in item ||
              'updafa_summary' in item ||
              'updafaItems' in item ||
              'updafa_items' in item ||
              'subclauses' in item
            ) {
              rawDafas.push(item);
            }
          }
        }
      } else if (parsedRaw && typeof parsedRaw === 'object') {
        if (Array.isArray(parsedRaw.pdfSummaries)) rawPdfs = parsedRaw.pdfSummaries;
        else if (Array.isArray(parsedRaw.pdf_summaries)) rawPdfs = parsedRaw.pdf_summaries;
        if (Array.isArray(parsedRaw.dafaSummaries)) rawDafas = parsedRaw.dafaSummaries;
        else if (Array.isArray(parsedRaw.dafa_summaries)) rawDafas = parsedRaw.dafa_summaries;
        else if (Array.isArray(parsedRaw.updafaSummaries)) rawDafas = parsedRaw.updafaSummaries;
        else if (Array.isArray(parsedRaw.updafa_summaries)) rawDafas = parsedRaw.updafa_summaries;
        else if (Array.isArray(parsedRaw.items)) rawDafas = parsedRaw.items;
        if (rawPdfs.length === 0 && rawDafas.length === 0) {
          if ('overview' in parsedRaw || 'keyPoints' in parsedRaw) rawPdfs = [parsedRaw];
          else if (
            'summaryNepali' in parsedRaw ||
            'summary_ne' in parsedRaw ||
            'summary' in parsedRaw ||
            'updafaSummary' in parsedRaw ||
            'updafa_summary' in parsedRaw ||
            'updafaItems' in parsedRaw ||
            'updafa_items' in parsedRaw ||
            'subclauses' in parsedRaw
          ) {
            rawDafas = [parsedRaw];
          }
        }
      }

      let importedPdfs = 0;
      let importedDafas = 0;
      let skippedInvalid = 0;
      let skippedAlreadySaved = 0;
      const skipReasons: string[] = [];
      const addSkipReason = (reason: string) => {
        if (skipReasons.length < 3 && !skipReasons.includes(reason)) {
          skipReasons.push(reason);
        }
      };

      for (const p of rawPdfs) {
        if (!p || typeof p !== 'object') continue;
        const targetPath = p.pdfPath || selectedImportDoc?.path || '';
        const matchedDoc =
          documents.find(d => d.path === targetPath) ||
          (p.pdfName ? documents.find(d => d.filename === p.pdfName) : undefined) ||
          selectedImportDoc;
        if (!matchedDoc && !targetPath) {
          skippedInvalid++;
          continue;
        }
        const resolvedPath = matchedDoc?.path || targetPath;
        const resolvedMode = ['executive', 'sections', 'compliance', 'page_range'].includes(p.mode)
          ? p.mode
          : 'executive';
        const resolvedLang = ['ne', 'en', 'bilingual'].includes(p.language) ? p.language : 'ne';
        const resolvedDocId =
          p.docId && /^[a-zA-Z0-9_-]+$/.test(p.docId)
            ? p.docId
            : buildPdfSummaryDocId(resolvedPath, resolvedMode, resolvedLang);

        if (importSkipCachedDafas && hasCleanPdfSummary(resolvedPath, resolvedDocId)) {
          skippedAlreadySaved++;
          continue;
        }

        const rawSummary = {
          documentTitle: p.documentTitle || matchedDoc?.filename?.replace(/\.pdf$/i, '') || 'कानुनी दस्तावेज',
          overview: p.overview || '',
          keyPoints: Array.isArray(p.keyPoints) ? p.keyPoints : [],
          importantSections: Array.isArray(p.importantSections) ? p.importantSections : [],
          complianceAndDeadlines: Array.isArray(p.complianceAndDeadlines) ? p.complianceAndDeadlines : [],
          schedulesOverview: Array.isArray(p.schedulesOverview) ? p.schedulesOverview : [],
          totalPages: Math.max(1, Math.trunc(Number(p.totalPages) || 1)),
          analyzedRange: p.analyzedRange || 'पूरा कागजात',
          inputMethod: (['pdf-multimodal', 'files-api', 'text-extracted'].includes(p.inputMethod)
            ? p.inputMethod
            : 'text-extracted') as 'pdf-multimodal' | 'files-api' | 'text-extracted',
          modelUsed: p.modelUsed || 'external-ai',
        };
        const sanitizedPdf = sanitizePdfSummaryResult(rawSummary, resolvedLang);
        if (isDirtyOrIncompletePdfRecord({ ...sanitizedPdf, language: resolvedLang })) {
          skippedInvalid++;
          continue;
        }

        const docInfo: DocumentSummary = matchedDoc || {
          path: resolvedPath,
          folderId: String(
            p.folderId || (activeImportFolder ? `${activeImportFolder.split('.')[0]}.` : '१.')
          ),
          folderName: String(p.folderName || activeImportFolder || 'कानुनी दस्तावेज'),
          subfolderId: '',
          subfolderName: '',
          filename: String(p.pdfName || resolvedPath.split('/').pop() || 'document.pdf'),
          size: Math.max(0, Math.trunc(Number(p.fileSizeBytes) || 100000)),
          category: 'PDF',
          totalSections: 0,
          totalSchedules: 0,
          totalRows: 0,
        };

        const savedList = await savePdfSummaryAcrossFoldersToTurso({
          docId: resolvedDocId,
          docInfo,
          pdfPath: resolvedPath,
          mode: resolvedMode,
          language: resolvedLang,
          summary: sanitizedPdf,
          allDocuments: documents,
        });
        savedList.forEach(rec => cleanPdfPathsRef.current.add(rec.pdfPath));
        if (onPdfsSaved) {
          onPdfsSaved(savedList);
        } else {
          savedList.forEach(onPdfSaved);
        }
        importedPdfs += savedList.length;
      }

      // Check if legalRows or 10-column table rows are provided in JSON or need extraction
      let importedRowsCount = 0;
      let rowsToPersist: Array<Partial<LegalRow>> = [];
      if (Array.isArray(parsedRaw.legalRows) && parsedRaw.legalRows.length > 0) {
        rowsToPersist = parsedRaw.legalRows;
      } else if (Array.isArray(parsedRaw.rows) && parsedRaw.rows.length > 0) {
        rowsToPersist = parsedRaw.rows;
      } else if (importDocAllRows.length === 0 && rawDafas.length > 0) {
        // Automatically derive 10-column rows from dafa summaries for new PDFs
        rowsToPersist = rawDafas.map((d: any, idx: number) => {
          const anuId = d.anusuchiId || d.anusuchi_id || '';
          const secId = d.sectionId || d.section_id || (anuId ? '' : `${toDevaNum(idx + 1)}.`);
          return {
            section_id: secId,
            title_name: d.titleName || d.title_name || d.anusuchiTitle || d.anusuchi_title || d.title || `दफा ${toDevaNum(idx + 1)}`,
            title_page: d.titlePage || d.title_page || d.page || '१',
            anusuchi_id: anuId,
            anusuchi_title: d.anusuchiTitle || d.anusuchi_title || '',
            anusuchi_print_page: d.anusuchiPrintPage || d.anusuchi_print_page || '',
            type: d.recordType || d.record_type || d.type || (anuId ? 'अनुसूची' : 'दफा'),
          };
        });
      }

      let activeAllRows = allRows;
      if (rowsToPersist.length > 0 && selectedImportDoc && currentUser && importDocAllRows.length === 0) {
        try {
          const idToken = await currentUser.getIdToken();
          const saveRowsResp = await safeFetchJson('/api/repo-pdfs/save-rows', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              pdfPath: selectedImportDoc.path,
              pdfName: selectedImportDoc.filename,
              folderId: selectedImportDoc.folderId,
              folderName: selectedImportDoc.folderName,
              subfolderName: selectedImportDoc.subfolderName || '',
              mode: 'replace',
              rows: rowsToPersist,
            }),
          });
          if (saveRowsResp.ok && saveRowsResp.data?.success) {
            importedRowsCount = saveRowsResp.data.savedCount || rowsToPersist.length;
            const updatedRows = (saveRowsResp.data.pdfRows as LegalRow[]) || [];
            if (onRowsSaved) {
              onRowsSaved(
                selectedImportDoc.path,
                updatedRows,
                saveRowsResp.data.updatedEntry as ApprovedRepoDocumentEntry | undefined
              );
            }
            activeAllRows = [...allRows.filter(r => r.pdf_path !== selectedImportDoc.path), ...updatedRows];
          }
        } catch (saveErr) {
          console.warn('Auto-save legal rows error:', saveErr);
        }
      }

      const rootPdfHint =
        parsedRaw && !Array.isArray(parsedRaw) && typeof parsedRaw === 'object'
          ? String(parsedRaw.pdfName || parsedRaw.pdfPath || '')
          : '';
      const selectedPathRows = selectedImportDoc?.path
        ? activeAllRows.filter(r => r.pdf_path === selectedImportDoc.path)
        : [];
      const docFallbackRows = selectedPathRows.length > 0 ? selectedPathRows : importDocAllRows;
      const rootCanonRows = rootPdfHint ? rowsByCanonicalMap.get(canonicalPdfKey(rootPdfHint)) : undefined;
      const rootPdfRows =
        rootCanonRows && rootCanonRows.length > 0 ? rootCanonRows : docFallbackRows;

      const dafaItemsToSave: DafaSummaryItem[] = [];
      for (const rawD of rawDafas) {
        if (!rawD || typeof rawD !== 'object') continue;
        const d = rawD as any;
        const rawDocId = String(d.docId || d.doc_id || '').trim();
        const rawSecId = String(d.sectionId || d.section_id || '').trim();
        const rawAnuId = String(d.anusuchiId || d.anusuchi_id || '').trim();
        const rawTitleName = String(d.titleName || d.title_name || d.title || '').trim();
        const rawPdfName = String(d.pdfName || d.pdf_name || '').trim();
        const rawPdfPath = String(d.pdfPath || d.pdf_path || '').trim();

        const hintCanonRows =
          rawPdfName || rawPdfPath
            ? rowsByCanonicalMap.get(canonicalPdfKey(rawPdfName || rawPdfPath))
            : undefined;
        const candidateRows =
          hintCanonRows && hintCanonRows.length > 0 ? hintCanonRows : rootPdfRows;

        const rawSecNorm = normalizeSectionLookupKey(rawSecId);
        const rawAnuNorm = normalizeSectionLookupKey(rawAnuId);
        const rawTitleNorm = rawTitleName
          .replace(/[\s.।,:;\-–_()[\]]+/g, '')
          .toLowerCase();

        const matchedRow =
          (rawDocId
            ? rowByDocId.get(rawDocId) || candidateRows.find(r => buildDafaSummaryDocId(r) === rawDocId)
            : undefined) ||
          candidateRows.find(
            r =>
              (rawSecId && r.section_id === rawSecId) ||
              (rawAnuId && r.anusuchi_id === rawAnuId)
          ) ||
          candidateRows.find(r => {
            const rSecNorm = normalizeSectionLookupKey(r.section_id);
            const rAnuNorm = normalizeSectionLookupKey(r.anusuchi_id);
            if (rawSecNorm && (rSecNorm === rawSecNorm || rAnuNorm === rawSecNorm)) return true;
            if (rawAnuNorm && (rAnuNorm === rawAnuNorm || rSecNorm === rawAnuNorm)) return true;
            if (rawTitleNorm.length >= 4) {
              const rTitleNorm = String(r.title_name || r.anusuchi_title || '')
                .replace(/[\s.।,:;\-–_()[\]]+/g, '')
                .toLowerCase();
              if (rTitleNorm && rTitleNorm === rawTitleNorm) return true;
            }
            return false;
          });

        const pdfPath =
          matchedRow?.pdf_path ||
          rawPdfPath ||
          (parsedRaw && !Array.isArray(parsedRaw) ? parsedRaw.pdfPath : '') ||
          selectedImportDoc?.path ||
          '';
        const fallbackPdfName =
          matchedRow?.pdf_name ||
          rawPdfName ||
          (parsedRaw && !Array.isArray(parsedRaw) ? parsedRaw.pdfName : '') ||
          selectedImportDoc?.filename ||
          (pdfPath ? pdfPath.split('/').pop() || '' : '');

        const docId = matchedRow
          ? buildDafaSummaryDocId(matchedRow)
          : rawDocId && /^[a-zA-Z0-9_-]{3,}$/.test(rawDocId)
          ? rawDocId
          : fallbackPdfName && (rawSecId || rawAnuId || rawTitleName)
          ? buildDafaSummaryDocId({
              pdf_name: fallbackPdfName,
              section_id: rawSecId,
              anusuchi_id: rawAnuId,
              title_page: String(d.titlePage || d.title_page || d.page || ''),
              anusuchi_print_page: String(d.anusuchiPrintPage || d.anusuchi_print_page || ''),
              order_index: undefined,
            })
          : '';

        if (!docId || !/^[a-zA-Z0-9_-]+$/.test(docId) || !pdfPath) {
          skippedInvalid++;
          addSkipReason(
            `${rawSecId || rawAnuId || rawDocId || 'रेकर्ड'}: PDF वा पहिचान (docId/pdfPath) नमिलेको`
          );
          continue;
        }

        const canonLookupKey = matchedRow
          ? `${canonicalPdfKey(matchedRow.pdf_name || matchedRow.pdf_path)}||${(matchedRow.section_id || '').trim()}||${(matchedRow.anusuchi_id || '').trim()}||${(matchedRow.title_page || '').trim()}`
          : '';
        const existingRec =
          mergedExistingDafaMap.get(docId) ||
          (canonLookupKey ? cachedDafaByCanonical.get(canonLookupKey) : undefined);

        const rawUpdafaSum = String(d.updafaSummary || d.updafa_summary || '').trim();
        const rawUpdafaItems = Array.isArray(d.updafaItems)
          ? d.updafaItems
          : Array.isArray(d.updafa_items)
          ? d.updafa_items
          : Array.isArray(d.subclauses)
          ? d.subclauses
          : [];
        const incomingHasUpdafa = Boolean(rawUpdafaSum || rawUpdafaItems.length > 0);
        if (
          importSkipCachedDafas &&
          hasCleanDafaSummary(docId, matchedRow) &&
          (!incomingHasUpdafa || hasCleanUpdafaOnly(docId, matchedRow))
        ) {
          skippedAlreadySaved++;
          continue;
        }

        const rawIncomingDafaText = String(
          d.summaryNepali || d.summary_ne || d.summary || ''
        ).trim();
        const rawObsSrc = Array.isArray(d.keyObligations)
          ? d.keyObligations
          : Array.isArray(d.key_obligations)
          ? d.key_obligations
          : [];
        const rawIncomingObligations = rawObsSrc.map((x: any) => String(x || ''));

        const sanitizedDafa = sanitizeDafaSummaryItem<DafaSummaryItem>({
          docId: String(docId),
          pdfPath: String(pdfPath),
          pdfName: String(fallbackPdfName),
          folderId: String(
            matchedRow?.folder_id || d.folderId || d.folder_id || selectedImportDoc?.folderId || ''
          ),
          sectionId: String(matchedRow?.section_id || rawSecId || ''),
          titleName: String(matchedRow?.title_name || rawTitleName || ''),
          titlePage: String(
            matchedRow?.title_page ||
              matchedRow?.anusuchi_print_page ||
              d.titlePage ||
              d.title_page ||
              ''
          ),
          recordType: String(matchedRow?.type || d.recordType || d.record_type || d.type || 'दफा'),
          anusuchiId: String(matchedRow?.anusuchi_id || rawAnuId || ''),
          anusuchiTitle: String(
            matchedRow?.anusuchi_title || d.anusuchiTitle || d.anusuchi_title || ''
          ),
          summaryNepali:
            rawIncomingDafaText ||
            existingRec?.summaryNepali ||
            rawUpdafaSum ||
            existingRec?.updafaSummary ||
            '',
          keyObligations:
            rawIncomingObligations.length > 0
              ? rawIncomingObligations
              : existingRec?.keyObligations || [],
          updafaSummary: rawUpdafaSum || existingRec?.updafaSummary || '',
          updafaItems:
            rawUpdafaItems.length > 0 ? rawUpdafaItems : existingRec?.updafaItems || [],
          modelUsed: String(d.modelUsed || 'external-ai'),
        });

        const dafaCleanOk = !isDirtyOrIncompleteDafaRecord(sanitizedDafa);
        const updafaCleanOk = hasCleanUpdafaSummary(sanitizedDafa);
        if (!dafaCleanOk && !updafaCleanOk) {
          skippedInvalid++;
          addSkipReason(
            `${rawSecId || rawAnuId || docId}: शुद्ध नेपाली सारांश वा उपदफा पाठ अपूर्ण`
          );
          continue;
        }
        dafaItemsToSave.push(sanitizedDafa);
      }

      let importedUpdafas = 0;
      if (dafaItemsToSave.length > 0) {
        const savedDafas = await saveDafaSummariesAcrossFoldersToTurso({
          items: dafaItemsToSave,
          allRows: activeAllRows,
          existingMap: mergedExistingDafaMap,
        });
        savedDafas.forEach(item => {
          if (!isDirtyOrIncompleteDafaRecord(item)) cleanDafaIdsRef.current.add(item.docId);
          if (hasCleanUpdafaSummary(item)) {
            cleanUpdafaIdsRef.current.add(item.docId);
            importedUpdafas++;
          }
        });
        onDafasSaved(savedDafas);
        void onRefreshStore(true);
        importedDafas = savedDafas.length;
      }

      const skipDetailSuffix =
        skipReasons.length > 0 ? ` (${skipReasons.join(' | ')})` : '';

      if (importedPdfs === 0 && importedDafas === 0 && importedRowsCount === 0) {
        if (skippedAlreadySaved > 0 && skippedInvalid === 0) {
          setImportMessage(
            `पहिले नै तयार भइसकेका ${toDevaNum(
              skippedAlreadySaved
            )} सारांश छोडियो — 'पहिले नै तयार/सेभ भएका सारांश छोड्नुहोस्' सक्रिय भएकाले केही ओभरराइट गरिएन ✅`
          );
          setExternalJsonInput('');
        } else {
          setImportMessage(
            `कुनै पनि नयाँ मान्य सारांश सेभ भएन (${toDevaNum(
              skippedAlreadySaved
            )} पहिले नै तयार भएकाले छोडियो, ${toDevaNum(
              skippedInvalid
            )} अपूर्ण/अशुद्ध भेटिए${skipDetailSuffix})। कृपया शुद्ध नेपाली युनिकोड र पूरा JSON पक्का गर्नुहोस्।`
          );
        }
      } else {
        setImportMessage(
          `सफलतापूर्वक Turso मास्टर स्टोरमा सेभ भयो! ✅ PDF: ${toDevaNum(importedPdfs)}, दफा: ${toDevaNum(
            importedDafas
          )}, उपदफा: ${toDevaNum(importedUpdafas)}${
            importedRowsCount > 0
              ? ` • १०-स्तम्भ तालिका: ${toDevaNum(importedRowsCount)} दफा सुरक्षित`
              : ''
          }${
            skippedAlreadySaved > 0
              ? ` • ${toDevaNum(skippedAlreadySaved)} पहिले नै तयार भएकाले छोडियो`
              : ''
          }${skippedInvalid > 0 ? ` • ${toDevaNum(skippedInvalid)} अमान्य रेकर्ड छाडियो${skipDetailSuffix}` : ''}${truncationNotice}`
        );
        setExternalJsonInput('');
      }
    } catch (err: any) {
      const msg = String(err?.message || 'अमान्य JSON format');
      setImportMessage(`इम्पोर्ट असफल: ${msg}`);
    } finally {
      setImportingJson(false);
    }
  };

  const [repairedSeedData, setRepairedSeedData] = useState<{
    pdfSummaries: StoredPdfSummaryRecord[];
    dafaSummaries: StoredDafaSummaryRecord[];
  }>({ pdfSummaries: [], dafaSummaries: [] });

  useEffect(() => {
    if (
      !isOpen ||
      (repairedSeedData.pdfSummaries.length > 0 && repairedSeedData.dafaSummaries.length > 0)
    ) {
      return;
    }
    let cancelled = false;
    void loadVerifiedRepairsData()
      .then(data => {
        if (!cancelled) setRepairedSeedData(data);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [isOpen, repairedSeedData.pdfSummaries.length, repairedSeedData.dafaSummaries.length]);

  const pendingFirestoreSync = useMemo(() => {
    const repairedPdfs = repairedSeedData.pdfSummaries;
    const repairedDafas = repairedSeedData.dafaSummaries;
    const mirroredWithFirestore = mirrorRepeatedDocumentSummaries(
      documents,
      allRows,
      [...(rawFirestorePdfSummaries ?? []), ...repairedPdfs],
      [...(rawFirestoreDafaSummaries ?? []), ...repairedDafas]
    );
    return computePendingFirestoreSyncRecords(
      rawFirestorePdfSummaries ?? cachedPdfSummaries,
      rawFirestoreDafaSummaries ?? cachedDafaSummaries,
      mirroredWithFirestore.pdfs,
      mirroredWithFirestore.dafas
    );
  }, [
    documents,
    allRows,
    rawFirestorePdfSummaries,
    rawFirestoreDafaSummaries,
    cachedPdfSummaries,
    cachedDafaSummaries,
    repairedSeedData,
  ]);

  const uniqueCachedPdfDocsCount = useMemo(() => {
    const paths = new Set(cachedPdfSummaries.map(s => s.pdfPath));
    return paths.size;
  }, [cachedPdfSummaries]);

  const sortedCachedDafas = useMemo(() => {
    return [...cachedDafaSummaries].sort((a, b) => {
      const ma = dafaMetaByDocId.get(a.docId);
      const mb = dafaMetaByDocId.get(b.docId);
      if (ma && mb) return ma.orderIndex - mb.orderIndex;
      if (ma) return -1;
      if (mb) return 1;
      const pdfCmp = compareNumericPrefixes(a.pdfName, b.pdfName);
      if (pdfCmp !== 0) return pdfCmp;
      return compareNumericPrefixes(a.sectionId || a.anusuchiId, b.sectionId || b.anusuchiId);
    });
  }, [cachedDafaSummaries, dafaMetaByDocId]);

  const filteredBrowsePdfs = useMemo(() => {
    const q = submittedSearchTerm.trim();
    const sorted = [...cachedPdfSummaries].sort((a, b) =>
      compareNumericPrefixes(a.pdfName, b.pdfName)
    );
    if (!q) return sorted;
    return sorted.filter(p =>
      matchesNormalizedAllTokens(
        [
          p.documentTitle,
          p.pdfName,
          p.overview,
          ...(Array.isArray(p.keyPoints) ? p.keyPoints : []),
          ...(Array.isArray(p.complianceAndDeadlines) ? p.complianceAndDeadlines : []),
        ].join(' '),
        q
      )
    );
  }, [cachedPdfSummaries, submittedSearchTerm]);

  const filteredBrowseDafas = useMemo(() => {
    const q = submittedSearchTerm.trim();
    const scoped =
      browsePdfFilter === 'all'
        ? sortedCachedDafas
        : sortedCachedDafas.filter(d => d.pdfPath === browsePdfFilter);
    if (!q) return scoped.slice(0, 200);
    return scoped
      .filter(d =>
        matchesNormalizedAllTokens(
          [
            d.sectionId,
            d.titleName,
            d.anusuchiId,
            d.anusuchiTitle,
            d.summaryNepali,
            d.updafaSummary || '',
            ...(Array.isArray(d.updafaItems)
              ? d.updafaItems.map(u => `${u.label || ''} ${u.title || ''} ${u.summaryNepali || ''}`)
              : []),
            ...(Array.isArray(d.keyObligations) ? d.keyObligations : []),
            d.pdfName,
          ].join(' '),
          q
        )
      )
      .slice(0, 200);
  }, [sortedCachedDafas, submittedSearchTerm, browsePdfFilter]);

  if (!isOpen) return null;

  const ensureSignedIn = async (): Promise<boolean> => {
    if (isAdminOrOwner || isCurrentUserAdminOrOwner(currentUser?.uid)) return true;
    const u = currentUser ? currentUser : await onSignIn();
    if (!u) return false;
    const role = await fetchAuthRoleFromServer(u);
    return Boolean(role?.isAdminOrOwner);
  };

  const handleOwnerDeleteSummary = async (targetType: 'pdf' | 'dafa', docId: string) => {
    if (!isOwner) return;
    setDeletingDocId(docId);
    setBrowseDeleteError('');
    try {
      await deleteSummaryFromTurso({ targetType, docId });
      if (targetType === 'pdf') {
        onPdfDeleted?.(docId);
      } else {
        onDafaDeleted?.(docId);
      }
      setConfirmDeleteDocId('');
    } catch (err: any) {
      setBrowseDeleteError(err?.message || 'डिलिट गर्न सकिएन।');
    } finally {
      setDeletingDocId('');
    }
  };

  const handleStopBatch = () => {
    stopFlagRef.current = true;
    setStatusText('प्रक्रिया रोकिँदैछ (हालसम्म बनेका सारांशहरू Turso मा सेभ भइसकेका छन्)...');
  };

  const waitWithStop = async (seconds: number, reasonLabel: string): Promise<boolean> => {
    for (let s = seconds; s > 0; s--) {
      if (stopFlagRef.current) return false;
      setStatusText(`${reasonLabel} (${toDevaNum(s)} सेकेन्ड पर्खँदै...)`);
      await new Promise(r => setTimeout(r, 1000));
    }
    return !stopFlagRef.current;
  };

  const runBatchPdfInternal = async (
    manageRunningState: boolean
  ): Promise<{ stopped: boolean; hardStopped: boolean; savedCount: number; failedCount: number }> => {
    const queue = targetDocs.filter(docItem => {
      if (!skipCachedRef.current) return true;
      return !hasCleanPdfSummary(docItem.path, undefined, docItem.filename);
    });

    if (queue.length === 0) {
      setStatusText('छानिएका सबै PDF कागजातहरूको सफा र पूर्ण सारांश पहिले नै सुरक्षित छन्!');
      appendBatchLog('छानिएका सबै PDF सारांश पहिले नै तयार छन् (छोडियो)।', 'success');
      return { stopped: false, hardStopped: false, savedCount: 0, failedCount: 0 };
    }

    if (manageRunningState) {
      stopFlagRef.current = false;
      setRunning(true);
      setRunningKind('pdf');
      setBatchLogs([]);
    }
    setProgressCurrent(0);
    setProgressTotal(queue.length);
    appendBatchLog(`PDF सारांश Batch सुरु (${toDevaNum(queue.length)} बाँकी PDFs)`, 'info');

    let savedCount = 0;
    let failedCount = 0;
    let hardStopped = false;
    const interDelayMs = (poolKeysCount ?? 1) >= 3 ? 150 : 350;

    for (let i = 0; i < queue.length; i++) {
      if (stopFlagRef.current) break;
      const docInfo = queue[i];
      if (skipCachedRef.current && cleanPdfPathsRef.current.has(docInfo.path)) {
        appendBatchLog(`PDF ${i + 1}/${queue.length}: ${docInfo.filename} — पहिले नै तयार छ (छोडियो)`, 'info');
        setProgressCurrent(i + 1);
        continue;
      }
      let done = false;
      let rateLimitRetries = 0;

      while (!done && !stopFlagRef.current) {
        setStatusText(`PDF सारांश तयार हुँदैछ (${toDevaNum(i + 1)}/${toDevaNum(queue.length)}): ${docInfo.filename}`);
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (currentUser) {
            const idToken = await currentUser.getIdToken();
            if (idToken) headers.Authorization = `Bearer ${idToken}`;
          }
          const { ok: httpOk, status, data } = await safeFetchJson('/api/gemini/summarize-pdf', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              pdfPath: docInfo.path,
              mode: 'executive',
              language: 'ne',
            }),
          });

          if (!httpOk || !data.success || !data.summary) {
            const effectiveStatus = data?.upstreamStatus ?? status;
            if ((effectiveStatus === 429 || effectiveStatus === 503 || effectiveStatus === 504) && rateLimitRetries < 3) {
              rateLimitRetries++;
              const reason =
                effectiveStatus === 429
                  ? 'सबै Gemini Key अस्थायी कोटा सीमामा पुगे'
                  : effectiveStatus === 504
                  ? 'Gemini अनुरोध समय सीमा (504 Timeout) नाघ्यो'
                  : 'Gemini सर्भरमा अस्थायी चाप (503 High Demand) छ';
              const resumed = await waitWithStop(
                14,
                `${reason} — स्वतः पुनः प्रयास (${toDevaNum(rateLimitRetries)}/३)`
              );
              if (!resumed) break;
              continue;
            }
            failedCount++;
            setBatchError(`${docInfo.filename}: ${data.error || 'असफल भयो'}`);
            appendBatchLog(`PDF ${i + 1}/${queue.length}: ${docInfo.filename} — असफल (${data.error || 'त्रुटि'})`, 'error');
            if (effectiveStatus === 403) {
              hardStopped = true;
            }
            done = true;
          } else {
            const docId = buildPdfSummaryDocId(docInfo.path, 'executive', 'ne');
            const savedList = await savePdfSummaryAcrossFoldersToTurso({
              docId,
              docInfo,
              pdfPath: docInfo.path,
              mode: 'executive',
              language: 'ne',
              summary: data.summary,
              allDocuments: documents,
            });
            savedList.forEach(s => cleanPdfPathsRef.current.add(s.pdfPath));
            if (onPdfsSaved) {
              onPdfsSaved(savedList);
            } else {
              savedList.forEach(onPdfSaved);
            }
            savedCount++;
            appendBatchLog(
              `PDF ${i + 1}/${queue.length}: ${docInfo.filename} — सेभ भयो${
                savedList.length > 1 ? ` (${toDevaNum(savedList.length)} फोल्डर)` : ''
              } ✅`,
              'success'
            );
            done = true;
          }
        } catch (err: any) {
          const msg = String(err?.message || '');
          const isTransientProxy =
            msg.includes('HTML') ||
            msg.includes('Timeout') ||
            msg.includes('खाली जवाफ') ||
            msg.toLowerCase().includes('fetch');
          if (isTransientProxy && rateLimitRetries < 2) {
            rateLimitRetries++;
            const resumed = await waitWithStop(
              8,
              `अस्थायी सर्भर/प्रोक्सी अवरोध — स्वतः पुनः प्रयास (${toDevaNum(rateLimitRetries)}/२)`
            );
            if (!resumed) break;
            continue;
          }
          failedCount++;
          setBatchError(msg || 'नेटवर्क त्रुटि');
          appendBatchLog(`PDF ${i + 1}/${queue.length}: ${docInfo.filename} — ${msg || 'अवरोध'}`, 'error');
          done = true;
        }
      }

      setProgressCurrent(i + 1);
      if (hardStopped || stopFlagRef.current) break;
      await new Promise(r => setTimeout(r, interDelayMs));
    }

    if (manageRunningState) {
      setRunning(false);
      setRunningKind(null);
      if (!stopFlagRef.current) {
        if (savedCount > 0 && failedCount === 0) {
          setStatusText(`सफलतापूर्वक ${toDevaNum(savedCount)} PDF सारांश Turso मा सेभ भयो।`);
        } else if (savedCount > 0) {
          setStatusText(`${toDevaNum(savedCount)} PDF सेभ भयो, ${toDevaNum(failedCount)} असफल भयो।`);
        } else {
          setStatusText('PDF सारांश प्रक्रिया असफल भयो — तलको त्रुटि विवरण हेर्नुहोस्।');
        }
      }
    }

    return {
      stopped: stopFlagRef.current,
      hardStopped,
      savedCount,
      failedCount,
    };
  };

  const runBatchDafaInternal = async (
    manageRunningState: boolean
  ): Promise<{ stopped: boolean; hardStopped: boolean; savedCount: number; failedCount: number }> => {
    const byPdf = new Map<string, { docId: string; row: LegalRow; indexInPdf: number; totalInPdf: number }[]>();
    const totalPerPdf = new Map<string, number>();
    let totalToProcess = 0;

    // Ensure strict ascending order starting from Dafa 1 inside every PDF
    const rowsByPdfSorted = new Map<string, LegalRow[]>();
    targetRows.forEach(row => {
      if (!rowsByPdfSorted.has(row.pdf_path)) rowsByPdfSorted.set(row.pdf_path, []);
      rowsByPdfSorted.get(row.pdf_path)!.push(row);
    });

    for (const [pdfPath, list] of rowsByPdfSorted.entries()) {
      const sortedList = [...list].sort(
        (a, b) => (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
      );
      const totalInPdf = sortedList.length;
      totalPerPdf.set(pdfPath, totalInPdf);

      sortedList.forEach((row, idx) => {
        const docId = buildDafaSummaryDocId(row);
        if (skipCachedRef.current && (hasCleanDafaSummary(docId, row) || cleanDafaIdsRef.current.has(docId))) return;
        if (!byPdf.has(pdfPath)) byPdf.set(pdfPath, []);
        byPdf.get(pdfPath)!.push({
          docId,
          row,
          indexInPdf: idx + 1,
          totalInPdf,
        });
        totalToProcess++;
      });
    }

    if (totalToProcess === 0) {
      setStatusText('छानिएका सबै दफा/धारा र अनुसूचीहरूको सफा सारांश पहिले नै उपलब्ध छन्!');
      appendBatchLog('छानिएका सबै दफा/धारा पहिले नै अपडेट छन्।', 'success');
      return { stopped: false, hardStopped: false, savedCount: 0, failedCount: 0 };
    }

    if (manageRunningState) {
      stopFlagRef.current = false;
      setRunning(true);
      setRunningKind('dafa');
      setBatchLogs([]);
    }
    setProgressCurrent(0);
    setProgressTotal(totalToProcess);

    let savedDafasCount = 0;
    let failedBatches = 0;
    let hardStopped = false;
    const BATCH_SIZE = 5;
    const interDelayMs = (poolKeysCount ?? 1) >= 3 ? 150 : 400;

    type DafaQueueEntry = { docId: string; row: LegalRow; indexInPdf: number; totalInPdf: number };

    const processDafaChunk = async (
      pdfPath: string,
      pdfFile: string,
      pdfTotal: number,
      rawChunk: DafaQueueEntry[],
      useFastFallback: boolean,
      splitDepth: number
    ): Promise<void> => {
      const chunk = skipCachedRef.current
        ? rawChunk.filter(entry => !cleanDafaIdsRef.current.has(entry.docId))
        : rawChunk;
      if (stopFlagRef.current || hardStopped || chunk.length === 0) return;

      const startPos = chunk[0].indexInPdf;
      const endPos = chunk[chunk.length - 1].indexInPdf;
      const rangeLabel = startPos === endPos ? `दफा ${startPos}/${pdfTotal}` : `दफा ${startPos}–${endPos}/${pdfTotal}`;
      let rateLimitRetries = 0;

      while (!stopFlagRef.current && !hardStopped) {
        setStatusText(
          `${rangeLabel} (सेभ ${toDevaNum(savedDafasCount)} / ${toDevaNum(totalToProcess)}${
            useFastFallback ? ' • फास्ट मोड' : ''
          }): ${pdfFile}`
        );

        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (currentUser) {
            const idToken = await currentUser.getIdToken();
            if (idToken) headers.Authorization = `Bearer ${idToken}`;
          }
          const { ok: httpOk, status, data } = await safeFetchJson('/api/gemini/summarize-dafas', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              pdfPath,
              items: chunk.map(e => ({ docId: e.docId, row: e.row })),
              useFastFallback,
            }),
          });

          if (!httpOk || !data.success || !Array.isArray(data.results)) {
            const effectiveStatus = data?.upstreamStatus ?? status;

            if (effectiveStatus === 429 && rateLimitRetries < 3) {
              rateLimitRetries++;
              appendBatchLog(
                `${rangeLabel}: सबै Gemini Key अस्थायी कोटा सीमामा पुगे — पुनः प्रयास (${rateLimitRetries}/3)`,
                'warn'
              );
              const resumed = await waitWithStop(
                14,
                `कोटा सीमा (429) — स्वतः पुनः प्रयास (${toDevaNum(rateLimitRetries)}/३)`
              );
              if (!resumed) return;
              continue;
            }

            if (effectiveStatus === 503 || effectiveStatus === 504 || effectiveStatus === 500) {
              const reason =
                effectiveStatus === 504
                  ? 'Gemini अनुरोध समय सीमा (504 Timeout) नाघ्यो'
                  : 'Gemini सर्भरमा अस्थायी चाप (503/500) छ';

              if (chunk.length > 1) {
                const mid = Math.ceil(chunk.length / 2);
                appendBatchLog(
                  `${rangeLabel}: ${reason} — सानो समूह (${mid} + ${chunk.length - mid}) मा बाँडेर पुनः प्रयास हुँदैछ`,
                  'warn'
                );
                await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(0, mid), true, splitDepth + 1);
                if (!stopFlagRef.current && !hardStopped) {
                  await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(mid), true, splitDepth + 1);
                }
                return;
              }

              if (!useFastFallback) {
                appendBatchLog(
                  `${rangeLabel}: ${reason} — छिटो मोड (gemini-3.1-flash-lite) बाट पुनः प्रयास हुँदैछ`,
                  'warn'
                );
                const resumed = await waitWithStop(2, 'छिटो मोडमा पुनः प्रयास');
                if (!resumed) return;
                await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk, true, splitDepth);
                return;
              }

              if (rateLimitRetries < 2) {
                rateLimitRetries++;
                appendBatchLog(`${rangeLabel}: ${reason} — पुनः प्रयास (${rateLimitRetries}/2)`, 'warn');
                const resumed = await waitWithStop(8, `${reason} — पुनः प्रयास`);
                if (!resumed) return;
                continue;
              }
            }

            failedBatches++;
            setBatchError(`${pdfFile}: ${data.error || 'दफा सारांश असफल'}`);
            appendBatchLog(`${rangeLabel} छोडियो (${data.error || 'त्रुटि'}) — अर्को ब्याचमा अघि बढ्दै`, 'error');
            if (effectiveStatus === 403) {
              hardStopped = true;
            }
            return;
          }

          const items: DafaSummaryItem[] = data.results;
          const gotIds = new Set(items.map(it => it.docId));
          const saved = await saveDafaSummariesAcrossFoldersToTurso({
            items,
            allRows,
            existingMap: mergedExistingDafaMap,
          });
          saved.forEach(s => {
            if (!isDirtyOrIncompleteDafaRecord(s)) cleanDafaIdsRef.current.add(s.docId);
            if (hasCleanUpdafaSummary(s)) cleanUpdafaIdsRef.current.add(s.docId);
          });
          onDafasSaved(saved);
          savedDafasCount += items.length;
          setProgressCurrent(savedDafasCount);

          chunk.forEach(entry => {
            if (gotIds.has(entry.docId)) {
              const label = entry.row.section_id || entry.row.anusuchi_id || '';
              const title = entry.row.title_name || entry.row.anusuchi_title || '';
              appendBatchLog(
                `dafa ${entry.indexInPdf}/${entry.totalInPdf} • ${label} ${title}`.trim(),
                'success'
              );
            }
          });

          const missingEntries = chunk.filter(entry => !gotIds.has(entry.docId));
          if (missingEntries.length > 0 && !stopFlagRef.current && !hardStopped) {
            appendBatchLog(
              `${rangeLabel}: ${missingEntries.length} दफा छुट्यो — छिटो मोडबाट पुनः प्रयास`,
              'warn'
            );
            await processDafaChunk(pdfPath, pdfFile, pdfTotal, missingEntries, true, splitDepth + 1);
          }
          return;
        } catch (err: any) {
          const msg = String(err?.message || '');
          const isTransientProxy =
            msg.includes('HTML') ||
            msg.includes('Timeout') ||
            msg.includes('खाली जवाफ') ||
            msg.toLowerCase().includes('fetch');

          if (isTransientProxy && chunk.length > 1) {
            const mid = Math.ceil(chunk.length / 2);
            appendBatchLog(
              `${rangeLabel}: प्रोक्सी समय सीमा — सानो समूह (${mid} + ${chunk.length - mid}) मा पुनः प्रयास`,
              'warn'
            );
            await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(0, mid), true, splitDepth + 1);
            if (!stopFlagRef.current && !hardStopped) {
              await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(mid), true, splitDepth + 1);
            }
            return;
          }

          if (isTransientProxy && !useFastFallback) {
            appendBatchLog(
              `${rangeLabel}: अस्थायी प्रोक्सी अवरोध — छिटो मोडबाट पुनः प्रयास हुँदैछ`,
              'warn'
            );
            const resumed = await waitWithStop(3, 'छिटो मोडमा पुनः प्रयास');
            if (!resumed) return;
            await processDafaChunk(pdfPath, pdfFile, pdfTotal, chunk, true, splitDepth);
            return;
          }

          if (isTransientProxy && rateLimitRetries < 2) {
            rateLimitRetries++;
            appendBatchLog(`${rangeLabel}: प्रोक्सी पुनः प्रयास (${rateLimitRetries}/2)`, 'warn');
            const resumed = await waitWithStop(6, 'अस्थायी प्रोक्सी अवरोध — पुनः प्रयास');
            if (!resumed) return;
            continue;
          }

          failedBatches++;
          setBatchError(msg || 'नेटवर्क त्रुटि');
          appendBatchLog(`${rangeLabel} अवरुद्ध (${msg || 'त्रुटि'}) — अर्को ब्याचमा अघि बढ्दै`, 'error');
          return;
        }
      }
    };

    outerLoop: for (const [pdfPath, entries] of byPdf.entries()) {
      const pdfFile = pdfPath.split('/').pop() || pdfPath;
      const pdfTotal = totalPerPdf.get(pdfPath) || entries.length;
      const firstPos = entries[0]?.indexInPdf ?? 1;
      appendBatchLog(
        `दफा ${firstPos}/${pdfTotal} बाट सुरु हुँदैछ (${pdfFile})`,
        'info'
      );

      for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        if (stopFlagRef.current || hardStopped) break outerLoop;
        const slice = entries.slice(i, i + BATCH_SIZE);
        await processDafaChunk(pdfPath, pdfFile, pdfTotal, slice, false, 0);
        await refreshPoolStatus();
        await new Promise(r => setTimeout(r, interDelayMs));
      }
    }

    if (manageRunningState) {
      setRunning(false);
      setRunningKind(null);
      if (!stopFlagRef.current) {
        if (savedDafasCount > 0 && failedBatches === 0) {
          setStatusText(`सफलतापूर्वक ${toDevaNum(savedDafasCount)} दफाहरूको सारांश Turso मास्टर स्टोरमा सेभ गरियो!`);
        } else if (savedDafasCount > 0) {
          setStatusText(`${toDevaNum(savedDafasCount)} दफा सेभ भयो, तर केही ब्याच असफल भए।`);
        } else {
          setStatusText('दफा सारांश प्रक्रिया असफल भयो — तलको त्रुटि विवरण हेर्नुहोस्।');
        }
      }
    }

    return {
      stopped: stopFlagRef.current,
      hardStopped,
      savedCount: savedDafasCount,
      failedCount: failedBatches,
    };
  };

  const runBatchUpdafaInternal = async (
    manageRunningState: boolean
  ): Promise<{ stopped: boolean; hardStopped: boolean; savedCount: number; failedCount: number }> => {
    const byPdf = new Map<string, { docId: string; row: LegalRow; indexInPdf: number; totalInPdf: number }[]>();
    const totalPerPdf = new Map<string, number>();
    let totalToProcess = 0;

    const rowsByPdfSorted = new Map<string, LegalRow[]>();
    targetRows.forEach(row => {
      if (!rowsByPdfSorted.has(row.pdf_path)) rowsByPdfSorted.set(row.pdf_path, []);
      rowsByPdfSorted.get(row.pdf_path)!.push(row);
    });

    for (const [pdfPath, list] of rowsByPdfSorted.entries()) {
      const sortedList = [...list].sort(
        (a, b) => (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
      );
      const totalInPdf = sortedList.length;
      totalPerPdf.set(pdfPath, totalInPdf);

      sortedList.forEach((row, idx) => {
        const docId = buildDafaSummaryDocId(row);
        if (skipCachedRef.current && (hasCleanUpdafaOnly(docId, row) || cleanUpdafaIdsRef.current.has(docId))) return;
        if (!byPdf.has(pdfPath)) byPdf.set(pdfPath, []);
        byPdf.get(pdfPath)!.push({
          docId,
          row,
          indexInPdf: idx + 1,
          totalInPdf,
        });
        totalToProcess++;
      });
    }

    if (totalToProcess === 0) {
      setStatusText('छानिएका सबै दफाहरूको सफा उपदफा सारांश पहिले नै उपलब्ध छन्!');
      appendBatchLog('छानिएका सबै उपदफा सारांश पहिले नै अपडेट छन्।', 'success');
      return { stopped: false, hardStopped: false, savedCount: 0, failedCount: 0 };
    }

    if (manageRunningState) {
      stopFlagRef.current = false;
      setRunning(true);
      setRunningKind('updafa');
      setBatchLogs([]);
    }
    setProgressCurrent(0);
    setProgressTotal(totalToProcess);

    let savedUpdafasCount = 0;
    let failedBatches = 0;
    let hardStopped = false;
    const BATCH_SIZE = 5;
    const interDelayMs = (poolKeysCount ?? 1) >= 3 ? 150 : 400;

    type UpdafaQueueEntry = { docId: string; row: LegalRow; indexInPdf: number; totalInPdf: number };

    const processUpdafaChunk = async (
      pdfPath: string,
      pdfFile: string,
      pdfTotal: number,
      rawChunk: UpdafaQueueEntry[],
      useFastFallback: boolean,
      splitDepth: number
    ): Promise<void> => {
      const chunk = skipCachedRef.current
        ? rawChunk.filter(entry => !cleanUpdafaIdsRef.current.has(entry.docId))
        : rawChunk;
      if (stopFlagRef.current || hardStopped || chunk.length === 0) return;

      const startPos = chunk[0].indexInPdf;
      const endPos = chunk[chunk.length - 1].indexInPdf;
      const rangeLabel = startPos === endPos ? `उपदफा ${startPos}/${pdfTotal}` : `उपदफा ${startPos}–${endPos}/${pdfTotal}`;
      let rateLimitRetries = 0;

      while (!stopFlagRef.current && !hardStopped) {
        setStatusText(
          `${rangeLabel} (सेभ ${toDevaNum(savedUpdafasCount)} / ${toDevaNum(totalToProcess)}${
            useFastFallback ? ' • फास्ट मोड' : ''
          }): ${pdfFile}`
        );

        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (currentUser) {
            const idToken = await currentUser.getIdToken();
            if (idToken) headers.Authorization = `Bearer ${idToken}`;
          }
          const { ok: httpOk, status, data } = await safeFetchJson('/api/gemini/summarize-dafas', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              pdfPath,
              items: chunk.map(e => ({ docId: e.docId, row: e.row })),
              useFastFallback,
              mode: 'updafa',
            }),
          });

          if (!httpOk || !data.success || !Array.isArray(data.results)) {
            const effectiveStatus = data?.upstreamStatus ?? status;

            if (effectiveStatus === 429 && rateLimitRetries < 3) {
              rateLimitRetries++;
              appendBatchLog(
                `${rangeLabel}: सबै Gemini Key अस्थायी कोटा सीमामा पुगे — पुनः प्रयास (${rateLimitRetries}/3)`,
                'warn'
              );
              const resumed = await waitWithStop(
                14,
                `कोटा सीमा (429) — स्वतः पुनः प्रयास (${toDevaNum(rateLimitRetries)}/३)`
              );
              if (!resumed) return;
              continue;
            }

            if (effectiveStatus === 503 || effectiveStatus === 504 || effectiveStatus === 500) {
              const reason =
                effectiveStatus === 504
                  ? 'Gemini अनुरोध समय सीमा (504 Timeout) नाघ्यो'
                  : 'Gemini सर्भरमा अस्थायी चाप (503/500) छ';

              if (chunk.length > 1) {
                const mid = Math.ceil(chunk.length / 2);
                appendBatchLog(
                  `${rangeLabel}: ${reason} — सानो समूह (${mid} + ${chunk.length - mid}) मा बाँडेर पुनः प्रयास हुँदैछ`,
                  'warn'
                );
                await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(0, mid), true, splitDepth + 1);
                if (!stopFlagRef.current && !hardStopped) {
                  await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(mid), true, splitDepth + 1);
                }
                return;
              }

              if (!useFastFallback) {
                appendBatchLog(
                  `${rangeLabel}: ${reason} — छिटो मोडबाट पुनः प्रयास हुँदैछ`,
                  'warn'
                );
                const resumed = await waitWithStop(2, 'छिटो मोडमा पुनः प्रयास');
                if (!resumed) return;
                await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk, true, splitDepth);
                return;
              }

              if (rateLimitRetries < 2) {
                rateLimitRetries++;
                appendBatchLog(`${rangeLabel}: ${reason} — पुनः प्रयास (${rateLimitRetries}/2)`, 'warn');
                const resumed = await waitWithStop(8, `${reason} — पुनः प्रयास`);
                if (!resumed) return;
                continue;
              }
            }

            failedBatches++;
            setBatchError(`${pdfFile}: ${data.error || 'उपदफा सारांश असफल'}`);
            appendBatchLog(`${rangeLabel} छोडियो (${data.error || 'त्रुटि'})`, 'error');
            if (effectiveStatus === 403) {
              hardStopped = true;
            }
            return;
          }

          const items: DafaSummaryItem[] = data.results;
          const gotIds = new Set(items.map(it => it.docId));
          const saved = await saveDafaSummariesAcrossFoldersToTurso({
            items,
            allRows,
            existingMap: mergedExistingDafaMap,
          });
          saved.forEach(s => {
            if (hasCleanUpdafaSummary(s)) cleanUpdafaIdsRef.current.add(s.docId);
          });
          onDafasSaved(saved);
          savedUpdafasCount += items.length;
          setProgressCurrent(savedUpdafasCount);

          chunk.forEach(entry => {
            if (gotIds.has(entry.docId)) {
              const label = entry.row.section_id || entry.row.anusuchi_id || '';
              const title = entry.row.title_name || entry.row.anusuchi_title || '';
              appendBatchLog(
                `updafa ${entry.indexInPdf}/${entry.totalInPdf} • ${label} ${title}`.trim(),
                'success'
              );
            }
          });

          const missingEntries = chunk.filter(entry => !gotIds.has(entry.docId));
          if (missingEntries.length > 0 && !stopFlagRef.current && !hardStopped) {
            await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, missingEntries, true, splitDepth + 1);
          }
          return;
        } catch (err: any) {
          const msg = String(err?.message || '');
          const isTransientProxy =
            msg.includes('HTML') ||
            msg.includes('Timeout') ||
            msg.includes('खाली जवाफ') ||
            msg.toLowerCase().includes('fetch');

          if (isTransientProxy && chunk.length > 1) {
            const mid = Math.ceil(chunk.length / 2);
            await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(0, mid), true, splitDepth + 1);
            if (!stopFlagRef.current && !hardStopped) {
              await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk.slice(mid), true, splitDepth + 1);
            }
            return;
          }

          if (isTransientProxy && !useFastFallback) {
            const resumed = await waitWithStop(3, 'छिटो मोडमा पुनः प्रयास');
            if (!resumed) return;
            await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, chunk, true, splitDepth);
            return;
          }

          failedBatches++;
          setBatchError(msg || 'नेटवर्क त्रुटि');
          appendBatchLog(`${rangeLabel} अवरुद्ध (${msg || 'त्रुटि'})`, 'error');
          return;
        }
      }
    };

    outerLoop: for (const [pdfPath, entries] of byPdf.entries()) {
      const pdfFile = pdfPath.split('/').pop() || pdfPath;
      const pdfTotal = totalPerPdf.get(pdfPath) || entries.length;
      const firstPos = entries[0]?.indexInPdf ?? 1;
      appendBatchLog(
        `उपदफा सारांश ${firstPos}/${pdfTotal} बाट सुरु हुँदैछ (${pdfFile})`,
        'info'
      );

      for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        if (stopFlagRef.current || hardStopped) break outerLoop;
        const slice = entries.slice(i, i + BATCH_SIZE);
        await processUpdafaChunk(pdfPath, pdfFile, pdfTotal, slice, false, 0);
        await refreshPoolStatus();
        await new Promise(r => setTimeout(r, interDelayMs));
      }
    }

    if (manageRunningState) {
      setRunning(false);
      setRunningKind(null);
      if (!stopFlagRef.current) {
        if (savedUpdafasCount > 0 && failedBatches === 0) {
          setStatusText(`सफलतापूर्वक ${toDevaNum(savedUpdafasCount)} उपदफा सारांश Turso मास्टर स्टोरमा सेभ गरियो!`);
        } else if (savedUpdafasCount > 0) {
          setStatusText(`${toDevaNum(savedUpdafasCount)} उपदफा सारांश सेभ भयो, तर केही ब्याच असफल भए।`);
        } else {
          setStatusText('उपदफा सारांश प्रक्रिया असफल भयो — तलको त्रुटि विवरण हेर्नुहोस्।');
        }
      }
    }

    return {
      stopped: stopFlagRef.current,
      hardStopped,
      savedCount: savedUpdafasCount,
      failedCount: failedBatches,
    };
  };

  const handleRunBatchPdfSummaries = async () => {
    setBatchError('');
    if (skipCached && pendingBatchDocs.length === 0) {
      setStatusText(
        'छानिएका सबै PDF कागजातहरूको सफा सारांश पहिले नै सुरक्षित छन् — "पहिले नै तयार भएका छोड्नुहोस्" सक्रिय भएकाले पुनः बनाइएन ✅'
      );
      return;
    }
    await refreshPoolStatus();
    const ok = await ensureSignedIn();
    if (!ok) {
      setBatchError(
        'Turso मास्टर स्टोरमा सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
      );
      return;
    }
    await runBatchPdfInternal(true);
  };

  const handleRunBatchDafaSummaries = async () => {
    setBatchError('');
    if (skipCached && pendingBatchRows.length === 0) {
      setStatusText(
        'छानिएका सबै दफा/धारा र अनुसूचीहरूको सफा सारांश पहिले नै सुरक्षित छन् — "पहिले नै तयार भएका छोड्नुहोस्" सक्रिय भएकाले पुनः बनाइएन ✅'
      );
      return;
    }
    await refreshPoolStatus();
    const ok = await ensureSignedIn();
    if (!ok) {
      setBatchError(
        'Turso मास्टर स्टोरमा सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
      );
      return;
    }
    await runBatchDafaInternal(true);
  };

  const handleRunBatchUpdafaSummaries = async () => {
    setBatchError('');
    if (skipCached && pendingBatchUpdafaRows.length === 0) {
      setStatusText(
        'छानिएका सबै दफाहरूको सफा उपदफा सारांश पहिले नै सुरक्षित छन् — "पहिले नै तयार भएका छोड्नुहोस्" सक्रिय भएकाले पुनः बनाइएन ✅'
      );
      return;
    }
    await refreshPoolStatus();
    const ok = await ensureSignedIn();
    if (!ok) {
      setBatchError(
        'Turso मास्टर स्टोरमा सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
      );
      return;
    }
    await runBatchUpdafaInternal(true);
  };

  const handleSyncVerifiedRepairsToFirestore = async () => {
    setBatchError('');
    const ok = await ensureSignedIn();
    if (!ok) {
      setBatchError(
        'Turso मास्टर स्टोर अपडेट गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
      );
      return;
    }

    const { pdfsToSync, dafasToSync } = pendingFirestoreSync;
    const total = pdfsToSync.length + dafasToSync.length;
    if (total === 0) {
      setStatusText('Turso मास्टर स्टोरमा सबै सारांश पहिले नै पूर्ण र सफा छन्!');
      return;
    }

    stopFlagRef.current = false;
    setRunning(true);
    setRunningKind('all');
    setBatchLogs([]);
    setProgressCurrent(0);
    setProgressTotal(total);
    appendBatchLog(
      `प्रमाणित सफा सारांशहरू Turso + GitHub मा सिंक सुरु (${toDevaNum(pdfsToSync.length)} PDF र ${toDevaNum(dafasToSync.length)} दफा)`,
      'info'
    );

    let synced = 0;
    try {
      for (const pdfRec of pdfsToSync) {
        if (stopFlagRef.current) break;
        setStatusText(`PDF सारांश अपडेट हुँदैछ: ${pdfRec.pdfName}`);
        const docInfo = uniqueDocs.find(d => d.path === pdfRec.pdfPath);
        const saved = await savePdfSummaryToTurso({
          docId: pdfRec.docId,
          docInfo,
          pdfPath: pdfRec.pdfPath,
          mode: pdfRec.mode,
          language: pdfRec.language,
          summary: pdfRec,
        });
        onPdfSaved(saved);
        synced++;
        setProgressCurrent(synced);
        appendBatchLog(`PDF अपडेट ✅ ${pdfRec.pdfName} (${pdfRec.analyzedRange})`, 'success');
      }

      if (!stopFlagRef.current && dafasToSync.length > 0) {
        const CHUNK = 150;
        for (let i = 0; i < dafasToSync.length; i += CHUNK) {
          if (stopFlagRef.current) break;
          const slice = dafasToSync.slice(i, i + CHUNK);
          setStatusText(
            `दफा सारांश Turso मा अपडेट हुँदैछ (${toDevaNum(i + slice.length)}/${toDevaNum(dafasToSync.length)})`
          );
          const saved = await saveDafaSummariesBatchToTurso(slice, mergedExistingDafaMap);
          onDafasSaved(saved);
          synced += saved.length;
          setProgressCurrent(synced);
          appendBatchLog(`दफा ब्याच अपडेट ✅ ${toDevaNum(saved.length)} दफाहरू सेभ भयो`, 'success');
        }
      }

      await onRefreshStore();
      setStatusText(
        `सफलतापूर्वक ${toDevaNum(synced)} सफा र प्रमाणित सारांशहरू Turso + GitHub मास्टर स्टोरमा अपडेट गरियो!`
      );
    } catch (err: any) {
      const msg = err?.message || 'Turso सिंक त्रुटि';
      setBatchError(msg);
      appendBatchLog(`Turso सिंक त्रुटि: ${msg}`, 'error');
    } finally {
      setRunning(false);
      setRunningKind(null);
    }
  };

  const handleRunAllSummaries = async () => {
    setBatchError('');
    if (
      skipCached &&
      pendingBatchDocs.length === 0 &&
      pendingBatchRows.length === 0 &&
      pendingBatchUpdafaRows.length === 0
    ) {
      setStatusText(
        'छानिएका सबै PDF, दफा र उपदफा सारांशहरू पहिले नै Turso मास्टर स्टोरमा सुरक्षित छन् — "पहिले नै तयार भएका छोड्नुहोस्" सक्रिय भएकाले पुनः बनाइएन ✅'
      );
      return;
    }
    await refreshPoolStatus();
    const ok = await ensureSignedIn();
    if (!ok) {
      setBatchError(
        'Turso मास्टर स्टोरमा सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
      );
      return;
    }

    stopFlagRef.current = false;
    setRunning(true);
    setRunningKind('all');
    setBatchLogs([]);

    const pdfRes = await runBatchPdfInternal(false);
    let dafaRes = { stopped: false, hardStopped: false, savedCount: 0, failedCount: 0 };
    let updafaRes = { stopped: false, hardStopped: false, savedCount: 0, failedCount: 0 };

    if (!pdfRes.stopped && !pdfRes.hardStopped) {
      dafaRes = await runBatchDafaInternal(false);
    }
    if (!pdfRes.stopped && !pdfRes.hardStopped && !dafaRes.stopped && !dafaRes.hardStopped) {
      updafaRes = await runBatchUpdafaInternal(false);
    }

    setRunning(false);
    setRunningKind(null);

    if (!stopFlagRef.current) {
      const totalSaved = pdfRes.savedCount + dafaRes.savedCount + updafaRes.savedCount;
      if (pdfRes.hardStopped || dafaRes.hardStopped || updafaRes.hardStopped) {
        setStatusText(
          `प्रक्रिया आंशिक रूपमा रोकियो (${toDevaNum(pdfRes.savedCount)} PDF, ${toDevaNum(
            dafaRes.savedCount
          )} दफा र ${toDevaNum(updafaRes.savedCount)} उपदफा सेभ भयो)। बाँकी पछि निरन्तर गर्न सकिन्छ।`
        );
      } else if (totalSaved > 0) {
        setStatusText(
          `सबै सारांश पूरा भयो! ${toDevaNum(pdfRes.savedCount)} PDF, ${toDevaNum(
            dafaRes.savedCount
          )} दफा र ${toDevaNum(updafaRes.savedCount)} उपदफा सारांश Turso मास्टर स्टोरमा सेभ गरियो।`
        );
      } else if (pdfRes.failedCount === 0 && dafaRes.failedCount === 0 && updafaRes.failedCount === 0) {
        setStatusText('छानिएका सबै PDF, दफा र उपदफा सारांशहरू पहिले नै Turso मास्टर स्टोरमा सुरक्षित छन्!');
      } else {
        setStatusText('सारांश प्रक्रिया असफल भयो — तलको त्रुटि विवरण हेर्नुहोस्।');
      }
    }
  };

  const handleExportMasterBackup = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'Nepal Legal Portal Firestore Master Store',
      model: 'gemini-4-hydrogen',
      totalPdfSummaries: cachedPdfSummaries.length,
      totalDafaSummaries: sortedCachedDafas.length,
      pdfSummaries: cachedPdfSummaries,
      dafaSummaries: sortedCachedDafas,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nepal_legal_master_summaries_lfs_backup.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const pct = progressTotal > 0 ? Math.round((progressCurrent / progressTotal) * 100) : 0;

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5"
      onClick={onClose}
    >
      <FontSizeScope
        windowId="master-hub-modal"
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[93vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 text-white px-4 py-2.5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0">
              <Database className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm sm:text-base leading-tight">
                Turso + GitHub मास्टर सारांश भण्डार
              </h3>
              <p className="text-[11px] text-slate-300 truncate">
                सबै PDF र {toDevaNum(allRows.length)} दफाहरूको सारांश जेनेरेट, सेभ, अपडेट र ब्याकअप निर्यात गर्नुहोस्
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {currentUser ? (
              <div className="flex items-center gap-1.5 bg-slate-800/90 border border-slate-700 rounded-lg px-2.5 py-1 text-[11px]">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span className="max-w-[150px] truncate text-slate-200">{currentUser.email}</span>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  className="text-rose-300 hover:text-rose-200 ml-0.5 cursor-pointer"
                  title="Sign Out"
                >
                  <LogOut className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void onSignIn()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer"
              >
                <LogIn className="w-3 h-3" />
                <span>Google Sign-In</span>
              </button>
            )}
            <FontSizeControls variant="dark" />
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Live Store Stats Bar */}
        <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 space-y-1.5 text-[11px]">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            {(() => {
              const allPdfsComplete =
                uniqueDocs.length > 0 && portalCoverage.totalPdfReadyDocs >= uniqueDocs.length;
              const allDafasComplete =
                allRows.length > 0 && portalCoverage.totalCleanDafas >= allRows.length;
              const allUpdafasComplete =
                allRows.length > 0 && portalCoverage.totalPendingUpdafas === 0;
              return (
                <>
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                      allPdfsComplete
                        ? 'bg-emerald-50/70 border-emerald-300'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[10px] font-bold truncate flex items-center gap-1 ${
                          allPdfsComplete ? 'text-emerald-800' : 'text-slate-500'
                        }`}
                      >
                        <span>PDF सारांश</span>
                        {allPdfsComplete && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                      </div>
                      <div
                        className={`text-xs sm:text-sm font-extrabold tabular-nums whitespace-nowrap ${
                          allPdfsComplete ? 'text-emerald-900' : 'text-slate-900'
                        }`}
                      >
                        {toDevaNum(portalCoverage.totalPdfReadyDocs)} / {toDevaNum(uniqueDocs.length)} PDF
                      </div>
                    </div>
                    {allPdfsComplete ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                    )}
                  </div>

                  <div
                    className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                      allDafasComplete
                        ? 'bg-emerald-50/70 border-emerald-300'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[10px] font-bold truncate flex items-center gap-1 ${
                          allDafasComplete ? 'text-emerald-800' : 'text-slate-500'
                        }`}
                      >
                        <span>दफा/अनुसूची सारांश</span>
                        {allDafasComplete && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                      </div>
                      <div className="text-xs sm:text-sm font-extrabold text-emerald-800 tabular-nums whitespace-nowrap">
                        {toDevaNum(portalCoverage.totalCleanDafas)} / {toDevaNum(allRows.length)}
                        {portalCoverage.totalPendingDafas > 0 && (
                          <span className="ml-1 text-[10px] font-bold text-amber-700">
                            (बाँकी {toDevaNum(portalCoverage.totalPendingDafas)})
                          </span>
                        )}
                      </div>
                    </div>
                    {allDafasComplete ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
                    )}
                  </div>

                  <div
                    className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                      allUpdafasComplete
                        ? 'bg-emerald-50/70 border-emerald-300'
                        : 'bg-white border-purple-200'
                    }`}
                    title={
                      portalCoverage.totalDetectedUpdafas > 0
                        ? `PDF हरूबाट निकालिएका वास्तविक उपदफा: कुल ${toDevaNum(portalCoverage.totalDetectedUpdafas)} (भयो ${toDevaNum(portalCoverage.totalCompletedDetectedUpdafas)}, बाँकी ${toDevaNum(portalCoverage.totalPendingDetectedUpdafas)})`
                        : 'उपदफा सारांश स्थिति'
                    }
                  >
                    <div className="min-w-0">
                      <div
                        className={`text-[10px] font-bold truncate flex items-center gap-1 ${
                          allUpdafasComplete ? 'text-emerald-800' : 'text-purple-700'
                        }`}
                      >
                        <span>उपदफा सारांश</span>
                        {allUpdafasComplete && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                      </div>
                      <div className="text-[11px] sm:text-xs font-extrabold text-purple-900 tabular-nums whitespace-nowrap">
                        भयो {toDevaNum(portalCoverage.totalCleanUpdafas)} · बाँकी {toDevaNum(portalCoverage.totalPendingUpdafas)}
                      </div>
                      {portalCoverage.totalDetectedUpdafas > 0 && (
                        <div className="text-[9.5px] font-semibold text-purple-700 tabular-nums truncate">
                          PDF मा {toDevaNum(portalCoverage.totalDetectedUpdafas)}: भयो {toDevaNum(portalCoverage.totalCompletedDetectedUpdafas)} · बाँकी {toDevaNum(portalCoverage.totalPendingDetectedUpdafas)}
                        </div>
                      )}
                    </div>
                    {allUpdafasComplete ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <Sparkles className="w-4 h-4 text-purple-600 shrink-0" />
                    )}
                  </div>
                </>
              );
            })()}

            <div className="bg-emerald-50/70 rounded-lg border border-emerald-200 px-2.5 py-1.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-bold text-emerald-800 truncate">पूर्ण सारांश (३ चरण) ✅</div>
                <div className="text-xs sm:text-sm font-extrabold text-emerald-900 tabular-nums whitespace-nowrap">
                  {toDevaNum(portalCoverage.totalCompleteDocs)}/{toDevaNum(portalCoverage.totalDocs)} PDF ·{' '}
                  {toDevaNum(portalCoverage.totalCompleteFolders)}/{toDevaNum(portalCoverage.totalFolders)} फोल्डर
                </div>
              </div>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            </div>

            <div className="bg-white rounded-lg border border-slate-200 px-2 py-1.5 flex flex-wrap items-center justify-between gap-1">
              {onScanUpdafaInventory && (
                <button
                  type="button"
                  disabled={scanningUpdafaInventory || running}
                  onClick={async () => {
                    setStatusText('सबै PDF बाट वास्तविक उपदफा (१)(२)... संख्या निकालिँदैछ...');
                    const res = await onScanUpdafaInventory({ includeOcrWithAi: false });
                    if (res?.ok) {
                      setStatusText(
                        `उपदफा गणना पूरा ✅: ${toDevaNum(res.totalDetectedUpdafas || 0)} उपदफा पत्ता लागे`
                      );
                    } else {
                      setStatusText(res?.error || 'उपदफा गणना गर्दा समस्या आयो');
                    }
                  }}
                  className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white font-bold text-[10.5px] cursor-pointer"
                  title="सबै PDF भित्र वास्तविक उपदफा (१), (२), (३)... कति छन् स्क्यान गरी Turso मा सेभ गर्नुहोस्"
                >
                  <Search className={`w-3 h-3 ${scanningUpdafaInventory ? 'animate-pulse' : ''}`} />
                  <span>
                    {scanningUpdafaInventory
                      ? 'उपदफा निकालिँदै...'
                      : portalCoverage.totalDetectedUpdafas > 0
                        ? `उपदफा पुनः निकाल्नुहोस् (${toDevaNum(portalCoverage.totalDetectedUpdafas)})`
                        : 'पहिले उपदफा संख्या निकाल्नुहोस्'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  setStatusText('Turso + GitHub बाट सबै ताजा PDF, दफा र उपदफा सारांश रिकभर हुँदैछ...');
                  await onRefreshStore(true);
                  setStatusText('Turso + GitHub बाट ताजा सारांश सफलतापूर्वक रिकभर/लोड गरियो ✅');
                }}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-[10.5px] cursor-pointer"
                title="Turso + GitHub बाट ताजा सारांश रिकभर गर्नुहोस्"
              >
                <RefreshCw className="w-3 h-3" />
                <span>रिकभर</span>
              </button>
              <button
                type="button"
                onClick={handleExportMasterBackup}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md bg-slate-900 hover:bg-slate-800 text-white font-bold text-[10.5px] cursor-pointer"
                title="सुरक्षित राख्नका लागि पूरा Master JSON डाउनलोड गर्नुहोस्"
              >
                <Download className="w-3 h-3" />
                <span>JSON</span>
              </button>
              {portalCoverage.ocrNeededDocsCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const firstDoc = documents[0];
                    if (onOpenExternalAiModal && firstDoc) {
                      onOpenExternalAiModal({
                        pdfName: firstDoc.filename,
                        pdfPath: firstDoc.path,
                        folderId: firstDoc.folderId,
                        folderName: firstDoc.folderName,
                        subfolderName: firstDoc.subfolderName,
                        sourceLabel: 'स्क्यान गरिएका छवि PDF',
                      });
                    } else {
                      setActiveSubTab('import');
                    }
                  }}
                  className="w-full inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded bg-emerald-100 hover:bg-emerald-200 text-emerald-950 font-bold text-[10px] cursor-pointer"
                  title="स्क्यान गरिएका छवि PDF हरूका लागि बाह्य AI मोडल प्रम्प्ट खोली उपदफा र सारांश निकाल्नुहोस्"
                >
                  <Sparkles className="w-2.5 h-2.5 text-emerald-700" />
                  <span>बाह्य AI मोडल ({toDevaNum(portalCoverage.ocrNeededDocsCount)} स्क्यान PDF)</span>
                </button>
              )}
            </div>
          </div>

          {/* Per-folder quick completion strip with independent PDF✓ / Dafa✓ green ticks + Updafa done/remaining */}
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            <span className="font-bold text-slate-600 mr-0.5">फोल्डर स्थिति:</span>
            {uniqueFolders.map(folderName => {
              const fStat = portalCoverage.folderStatusByName.get(folderName);
              const complete = fStat?.completeDocs || 0;
              const total = fStat?.totalDocs || 0;
              const isDone = Boolean(fStat?.isFolderComplete);
              const isPdfDone = Boolean(fStat?.isPdfFolderComplete);
              const isDafaDone = Boolean(fStat?.isDafaFolderComplete);
              const shortTitle = folderName.split(' ').slice(0, 2).join(' ');
              return (
                <span
                  key={folderName}
                  title={`${folderName}: PDF ${toDevaNum(fStat?.pdfReadyDocs || 0)}/${toDevaNum(total)} · दफा ${toDevaNum(fStat?.cleanDafas || 0)}/${toDevaNum(fStat?.totalRows || 0)} · उपदफा भयो ${toDevaNum(fStat?.cleanUpdafas || 0)} / बाँकी ${toDevaNum(fStat?.pendingUpdafas || 0)}${fStat?.detectedUpdafas ? ` (PDF मा ${toDevaNum(fStat.detectedUpdafas)}: भयो ${toDevaNum(fStat.completedDetectedUpdafas)} / बाँकी ${toDevaNum(fStat.pendingDetectedUpdafas)})` : ''}`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-semibold ${
                    isDone
                      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                      : isPdfDone || isDafaDone
                      ? 'bg-emerald-50/70 text-emerald-900 border-emerald-200'
                      : complete > 0
                      ? 'bg-amber-50 text-amber-900 border-amber-200'
                      : 'bg-white text-slate-500 border-slate-200'
                  }`}
                >
                  {(isDone || isPdfDone || isDafaDone) && (
                    <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                  )}
                  <span>{shortTitle}</span>
                  {!isDone && (isPdfDone || isDafaDone) && (
                    <span className="text-[9px] font-bold text-emerald-700">
                      {[isPdfDone ? 'PDF✓' : '', isDafaDone ? 'दफा✓' : ''].filter(Boolean).join(' ')}
                    </span>
                  )}
                  <span className="font-mono text-[9.5px] opacity-85">
                    ({toDevaNum(fStat?.cleanUpdafas || 0)}/{toDevaNum(fStat?.pendingUpdafas || 0)} बाँकी)
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-4 pt-1.5 bg-white border-b border-slate-200 flex items-center gap-1.5 text-[11px] overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveSubTab('batch')}
            className={`px-3 py-1.5 font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === 'batch'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            १. Batch सारांश जेनेरेटर (सबै / नयाँ अपडेट)
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('browse')}
            className={`px-3 py-1.5 font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === 'browse'
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            २. सुरक्षित मास्टर डेटा खोज्नुहोस् ({toDevaNum(cachedPdfSummaries.length + cachedDafaSummaries.length)})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('import')}
            className={`px-3 py-1.5 font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeSubTab === 'import'
                ? 'border-purple-600 text-purple-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            ३. बाह्य AI (ChatGPT/Claude) JSON इम्पोर्ट
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {activeSubTab === 'import' ? (
            <div className="space-y-4 bg-white rounded-xl border border-purple-200 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-purple-600" />
                  <span>बाह्य AI (ChatGPT, Claude, DeepSeek) मास्टर प्रम्प्ट तथा JSON ब्याच इम्पोर्ट</span>
                </div>
                {selectedImportDoc && (() => {
                  const selectedCov = importDocStatusByPath.get(selectedImportDoc.path);
                  const dafaComplete =
                    importDocAllRows.length > 0 &&
                    importDocCleanDafaCount >= importDocAllRows.length;
                  const updafaPendingCount = Math.max(
                    0,
                    importDocAllRows.length - importDocCleanUpdafaCount
                  );
                  const updafaComplete =
                    importDocAllRows.length > 0 && updafaPendingCount === 0;
                  return (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold ${
                          importDocHasCleanPdfSummary
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {importDocHasCleanPdfSummary && (
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                        )}
                        <span>PDF सारांश: {importDocHasCleanPdfSummary ? 'तयार ✅' : 'बाँकी'}</span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold ${
                          dafaComplete
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        {dafaComplete && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                        <span>
                          दफा: {toDevaNum(importDocCleanDafaCount)} / {toDevaNum(importDocAllRows.length)}
                          {dafaComplete ? ' ✅' : ` (बाँकी ${toDevaNum(Math.max(0, importDocAllRows.length - importDocCleanDafaCount))})`}
                        </span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold ${
                          updafaComplete
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-purple-100 text-purple-800'
                        }`}
                      >
                        {updafaComplete && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                        <span>
                          उपदफा: भयो {toDevaNum(importDocCleanUpdafaCount)} · बाँकी{' '}
                          {toDevaNum(updafaPendingCount)}
                          {selectedCov && selectedCov.detectedUpdafas > 0
                            ? ` [PDF मा ${toDevaNum(selectedCov.detectedUpdafas)}: भयो ${toDevaNum(selectedCov.completedDetectedUpdafas)} · बाँकी ${toDevaNum(selectedCov.pendingDetectedUpdafas)}]`
                            : ''}
                        </span>
                      </span>
                    </div>
                  );
                })()}
              </div>

              <p className="text-slate-600 leading-relaxed">
                लामो PDF (जस्तै संविधान वा मुलुकी संहिता) मा बाह्य AI ले सन्देश वा पृष्ठ सीमा नकाटोस् भनेर प्रम्प्टलाई <strong>५०–५० दफा/रेकर्डका भाग</strong> मा बाँडिएको छ, र प्रत्येक भागको PDF पृष्ठ मात्र अलग <code>.pdf</code> डाउनलोड गर्ने सुविधा पनि छ। चरण २ मा प्रत्येक भागको <code>.json</code> सेभ गर्दा पहिलेका भागहरू सुरक्षित रही क्रमशः Turso मा थपिन्छन्।
              </p>

              {/* Folder, PDF & Mode Selectors */}
              <div className="bg-purple-50/60 border border-purple-200 rounded-xl p-3.5 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      १. फोल्डर छान्नुहोस्:
                    </label>
                    <select
                      value={activeImportFolder}
                      onChange={e => {
                        const nextFolder = e.target.value;
                        setImportFolder(nextFolder);
                        setImportBatchChunkIndex(0);
                        const folderDocs = uniqueDocs.filter(d => d.folderName === nextFolder);
                        const nextDoc =
                          (importSkipCachedDafas
                            ? folderDocs.find(d => !importDocStatusByPath.get(d.path)?.isFullyDone)
                            : undefined) || folderDocs[0];
                        setImportDocPath(nextDoc?.path || '');
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800"
                    >
                      {uniqueFolders.map(folder => {
                        const folderDocs = uniqueDocs.filter(d => d.folderName === folder);
                        const pendingDocsCount = folderDocs.filter(
                          d => !importDocStatusByPath.get(d.path)?.isFullyDone
                        ).length;
                        return (
                          <option key={folder} value={folder}>
                            {folder}{' '}
                            {pendingDocsCount === 0
                              ? '(✅ सबै तयार)'
                              : `(बाँकी: ${toDevaNum(pendingDocsCount)} PDF)`}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      २. PDF कागजात छान्नुहोस् ({toDevaNum(docsInImportFolder.length)} वटा):
                    </label>
                    <div className="flex gap-1.5">
                      <select
                        value={selectedImportDoc?.path || ''}
                        onChange={e => {
                          setImportDocPath(e.target.value);
                          setImportBatchChunkIndex(0);
                        }}
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold text-slate-800"
                      >
                        {docsInImportFolder.map(docItem => {
                          const st = importDocStatusByPath.get(docItem.path);
                          const readyParts: string[] = [];
                          if (st?.pdfReady) readyParts.push('PDF✓');
                          if (st?.dafaReady) readyParts.push('दफा✓');
                          const pendingParts: string[] = [];
                          if (!st?.pdfReady) pendingParts.push('PDF');
                          if ((st?.pendingDafas || 0) > 0) pendingParts.push(`${toDevaNum(st?.pendingDafas || 0)} दफा`);
                          if ((st?.pendingUpdafas || 0) > 0) {
                            const pendingCount = Math.max(st?.pendingUpdafas || 0, st?.pendingDetectedUpdafas || 0);
                            const doneCount =
                              (st?.completedDetectedUpdafas || 0) > 0
                                ? st!.completedDetectedUpdafas
                                : (st?.cleanUpdafas || 0);
                            const updLabel = `उपदफा भयो ${toDevaNum(doneCount)}/बाँकी ${toDevaNum(pendingCount)}`;
                            pendingParts.push(updLabel);
                          }
                          const statusSuffix = st?.isFullyDone
                            ? '✅ पूरा तयार'
                            : `${readyParts.length > 0 ? `${readyParts.join(' ')} · ` : ''}बाँकी: ${pendingParts.join(' + ') || 'बाँकी'}`;
                          return (
                            <option key={docItem.path} value={docItem.path}>
                              {docItem.filename} ({statusSuffix})
                            </option>
                          );
                        })}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setImportBatchChunkIndex(0);
                          handleJumpToNextPendingImportDoc();
                        }}
                        className="px-2.5 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white font-bold whitespace-nowrap cursor-pointer"
                        title={
                          importSkipCachedDafas
                            ? 'यस फोल्डर वा अर्को फोल्डरको अर्को बाँकी PDF छान्नुहोस्'
                            : 'यसै फोल्डरको अर्को PDF छान्नुहोस्'
                        }
                      >
                        {importSkipCachedDafas ? 'अर्को बाँकी PDF →' : 'अर्को PDF →'}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-700">लक्ष्य:</span>
                    {(
                      [
                        { id: 'both', label: 'PDF + दफा र उपदफा दुवै' },
                        { id: 'pdf', label: 'PDF सारांश मात्र' },
                        { id: 'dafas', label: 'दफा र उपदफा मात्र' },
                        { id: 'updafa', label: 'उपदफा सारांश मात्र' },
                      ] as const
                    ).map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setImportPromptTarget(opt.id);
                          setImportBatchChunkIndex(0);
                          if (opt.id === 'updafa') setImportIncludeSubclauses(true);
                        }}
                        className={`px-2.5 py-1 rounded-lg font-bold border cursor-pointer ${
                          importPromptTarget === opt.id
                            ? 'bg-purple-700 text-white border-purple-700'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {importPromptTarget !== 'updafa' && (
                      <label className="inline-flex items-center gap-1.5 font-semibold text-purple-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={importIncludeSubclauses}
                          onChange={e => setImportIncludeSubclauses(e.target.checked)}
                          className="rounded border-purple-300 text-purple-600 focus:ring-purple-500"
                        />
                        <span>उपदफा (१)(२)... सहित दुवैको सारांश</span>
                      </label>
                    )}

                    <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={importSkipCachedDafas}
                        onChange={e => {
                          setImportSkipCachedDafas(e.target.checked);
                          setImportBatchChunkIndex(0);
                        }}
                        className="rounded border-slate-300 text-purple-600 focus:ring-purple-500"
                      />
                      <span>पहिले नै तयार/सेभ भएका सारांश छोड्नुहोस् (कडाइका साथ लागू)</span>
                    </label>
                  </div>
                </div>

                {importIncludeDafasInPrompt && !importHasNoIndexedRows && importTargetDafasAll.length > 25 && (
                  <div className="space-y-2 pt-2 border-t border-purple-200/70">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-700 text-[11px]">
                        भागको आकार (५०–५० दफा/रेकर्ड सिफारिस गरिन्छ):
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {[25, 50, 75, 100].map(sz => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => {
                              setImportChunkSize(sz);
                              setImportBatchChunkIndex(0);
                            }}
                            className={`px-2 py-0.5 rounded border text-[11px] font-bold cursor-pointer ${
                              importChunkSize === sz && effectiveImportChunkIndex >= 0
                                ? 'bg-purple-700 text-white border-purple-700'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {toDevaNum(sz)} वटा{sz === 50 ? ' (सिफारिस)' : ''}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setImportBatchChunkIndex(-1)}
                          className={`px-2 py-0.5 rounded border text-[11px] font-bold cursor-pointer ${
                            effectiveImportChunkIndex === -1
                              ? 'bg-rose-600 text-white border-rose-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                          title="धेरै ठूलो सूची भए बाह्य AI को सन्देश सीमा काटिन सक्छ"
                        >
                          सबै ({toDevaNum(importTargetDafasAll.length)})
                        </button>
                      </div>
                    </div>

                    {effectiveImportChunkIndex === -1 && importTargetDafasAll.length > 60 && (
                      <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 font-semibold">
                        चेतावनी: एकैपटक {toDevaNum(importTargetDafasAll.length)} वटा रेकर्ड पठाउँदा बाह्य AI को सन्देश सीमा काटिन सक्छ — कृपया माथिबाट ५०–५० वटाको भाग छान्नुहोस्।
                      </div>
                    )}

                    {importBatchChunks.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 max-h-28 overflow-y-auto pr-1">
                        {importBatchChunks.map(ch => (
                          <button
                            key={ch.index}
                            type="button"
                            onClick={() => setImportBatchChunkIndex(ch.index)}
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-bold cursor-pointer ${
                              effectiveImportChunkIndex === ch.index
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {ch.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5 pt-1.5 border-t border-purple-200/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-700">प्रम्प्ट दायरा:</span>
                    <span className="px-2 py-0.5 rounded-md bg-white border border-purple-200 text-purple-800 font-mono text-[11px] font-semibold">
                      अपेक्षित फाइल: {suggestedImportJsonFilename}
                    </span>
                  </div>
                  {importHasNoIndexedRows ? (
                    <div className="text-amber-900 font-bold bg-amber-50/90 p-2.5 rounded-xl border border-amber-200 text-xs flex items-start gap-2 leading-relaxed shadow-2xs">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="text-amber-950 font-extrabold">नयाँ थपिएको PDF (० दफा):</span>{' '}
                        दफा १ देखि अन्तिम दफा र सबै अनुसूचीहरूसहितको सम्पूर्ण १०-स्तम्भ तालिका, दफा-गत व्याख्या र उपदफा सारांश एकैपटक एउटै प्रम्प्टमा तयार गरिएको छ।
                      </div>
                    </div>
                  ) : !importIncludePdfInPrompt && !importIncludeDafasInPrompt ? (
                    <div className="text-emerald-700 font-bold text-xs">
                      सबै लक्षित सारांश पहिले नै तयार र सेभ छन् ✅ — यो PDF छोडिएको छ (पुनः बनाउन टिक हटाउनुहोस्)
                    </div>
                  ) : (
                    <div className="text-purple-800 font-bold text-xs">
                      {importIncludePdfInPrompt && importIncludeDafasInPrompt
                        ? `PDF सारांश + ${importTargetBreakdownLabel} (एकैपटक)`
                        : importIncludePdfInPrompt
                        ? importPromptTarget === 'both'
                          ? 'PDF सारांश मात्र (सबै दफा र उपदफा पहिले नै तयार भएकाले छोडियो ✅)'
                          : 'सम्पूर्ण PDF कार्यकारी सारांश मात्र'
                        : `${
                            importPromptTarget === 'both'
                              ? 'PDF सारांश पहिले नै तयार छ ✅ — '
                              : ''
                          }${importTargetBreakdownLabel}`}
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-700">
                    चरण १: तयार गरिएको पूर्ण मास्टर प्रम्प्ट प्रतिलिपि वा डाउनलोड गर्नुहोस्
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedImportDoc?.path && activeImportChunkPageRange.minPage !== null && (
                      <button
                        type="button"
                        disabled={slicingPdfChunk}
                        onClick={async () => {
                          if (!selectedImportDoc?.path) return;
                          setSlicingPdfChunk(true);
                          setImportMessage('यो भागका PDF पृष्ठहरू अलग फाइलमा तयार पारिँदैछ...');
                          try {
                            const res = await downloadPdfPageRangeSlice({
                              pdfPath: selectedImportDoc.path,
                              pdfName: selectedImportDoc.filename,
                              minPage: activeImportChunkPageRange.minPage,
                              maxPage: activeImportChunkPageRange.maxPage,
                              paddingBefore: 2,
                              paddingAfter: 10,
                              partLabel:
                                effectiveImportChunkIndex >= 0
                                  ? `भाग${effectiveImportChunkIndex + 1}`
                                  : 'slice',
                            });
                            setImportMessage(
                              `सानो PDF डाउनलोड भयो: ${res.filename} (पृ. ${toDevaNum(res.startPage)}–${toDevaNum(res.endPage)} / कुल ${toDevaNum(res.totalPages)}) — अब यही सानो PDF बाह्य AI मा पठाउनुहोस्!`
                            );
                          } catch (err: any) {
                            setImportMessage(
                              err?.message || 'PDF पृष्ठ अलग गर्न सकिएन।'
                            );
                          } finally {
                            setSlicingPdfChunk(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 disabled:opacity-50 text-amber-950 border border-amber-300 font-bold cursor-pointer"
                        title="बाह्य AI ले ठूलो PDF को पछिल्ला पृष्ठ (४४+) नपढ्ने समस्या समाधान गर्न यही भागका पृष्ठ मात्र अलग PDF डाउनलोड गर्नुहोस्"
                      >
                        {slicingPdfChunk ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileText className="w-3.5 h-3.5" />
                        )}
                        <span>
                          यो भागको PDF ({activeImportChunkPageRange.label}) डाउनलोड
                        </span>
                      </button>
                    )}
                    {importBatchChunks.length > 0 && effectiveImportChunkIndex >= 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setImportBatchChunkIndex(
                            (effectiveImportChunkIndex + 1) % importBatchChunks.length
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-100 hover:bg-indigo-200 text-indigo-800 font-bold cursor-pointer"
                      >
                        <span>अर्को भाग →</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!generatedExternalPrompt}
                      onClick={() => {
                        if (!generatedExternalPrompt) return;
                        const blob = new Blob([generatedExternalPrompt], {
                          type: 'text/plain;charset=utf-8',
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = suggestedImportJsonFilename.replace(/\.json$/i, '_prompt.txt');
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                        URL.revokeObjectURL(url);
                        setImportMessage(
                          `मास्टर प्रम्प्ट (.txt) डाउनलोड भयो! (${selectedImportDoc?.filename || 'PDF'})`
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed text-slate-800 font-bold cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>प्रम्प्ट (.txt) डाउनलोड</span>
                    </button>
                    <button
                      type="button"
                      disabled={!generatedExternalPrompt}
                      onClick={() => {
                        if (!generatedExternalPrompt) return;
                        navigator.clipboard.writeText(generatedExternalPrompt);
                        setImportMessage(
                          `पुरै मास्टर प्रम्प्ट कपी भयो! (${selectedImportDoc?.filename || 'PDF'})`
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-100 hover:bg-purple-200 disabled:opacity-40 disabled:cursor-not-allowed text-purple-800 font-bold cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>प्रम्प्ट कपी गर्नुहोस्</span>
                    </button>
                  </div>
                </div>
                {importHasNoIndexedRows && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2 shadow-2xs">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">नयाँ थपिएको PDF को लागि विशेष जानकारी:</p>
                      <p className="text-amber-800 text-[11px] leading-relaxed">
                        यस PDF मा अहिलेसम्म १०-स्तम्भ दफा रेकर्ड नभएकाले तलको प्रम्प्ट बाह्य AI (Gemini / ChatGPT / Claude) मा दिई सम्पूर्ण दफाहरू र सारांश निकाल्नुहोस्। चरण २ मा JSON पेस्ट गरी सेभ गरेपछि १०-स्तम्भ तालिका र सारांश दुवै स्वतः सेभ हुनेछन् र पूरा हरियो टिक (✅) लाग्नेछ।
                      </p>
                    </div>
                  </div>
                )}
                {generatedExternalPrompt ? (
                  <div className="p-3 bg-slate-900 text-slate-200 rounded-xl font-mono text-[11px] max-h-56 overflow-y-auto whitespace-pre-wrap select-all">
                    {generatedExternalPrompt}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="font-bold text-xs flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>
                          "{selectedImportDoc?.filename}" को लक्षित सारांश पहिले नै तयार र सेभ भइसकेको छ!
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-800">
                        "पहिले नै तयार/सेभ भएका सारांश छोड्नुहोस्" सक्रिय भएकाले दोहोरो प्रम्प्ट बनाइएन। अर्को बाँकी PDF छान्नुहोस् वा पुनः तयार गर्न टिक हटाउनुहोस्।
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleJumpToNextPendingImportDoc}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                    >
                      अर्को बाँकी PDF छान्नुहोस् →
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block font-bold text-slate-700">
                    चरण २: बाह्य AI ले दिएको JSON डाटा टाँस्नुहोस् वा .json फाइल छान्नुहोस्
                  </label>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-100 hover:bg-purple-200 text-purple-800 font-bold cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>JSON फाइल छान्नुहोस् (.json)</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = ev => {
                          const content = typeof ev.target?.result === 'string' ? ev.target.result : '';
                          if (content.trim()) {
                            setExternalJsonInput(content);
                            setImportMessage(
                              `फाइल लोड भयो (${file.name}) — अब तलको "Turso मास्टर स्टोरमा ब्याच सेभ गर्नुहोस्" बटन थिच्नुहोस्।`
                            );
                          } else {
                            setImportMessage('छानिएको JSON फाइल खाली छ।');
                          }
                        };
                        reader.onerror = () => {
                          setImportMessage('JSON फाइल पढ्न सकिएन।');
                        };
                        reader.readAsText(file, 'utf-8');
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
                <textarea
                  value={externalJsonInput}
                  onChange={e => setExternalJsonInput(e.target.value)}
                  placeholder={'{\n  "pdfSummaries": [...],\n  "dafaSummaries": [...]\n}'}
                  rows={8}
                  className="w-full p-3 font-mono text-xs rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-purple-500 bg-slate-50"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex-1 min-w-[200px]">
                  {importMessage && (
                    <span className="font-bold text-purple-700">{importMessage}</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={importingJson || !externalJsonInput.trim()}
                  onClick={handleBatchImportJson}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:bg-slate-300 text-white font-bold cursor-pointer transition-colors shadow-sm"
                >
                  {importingJson ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>इम्पोर्ट हुँदैछ...</span>
                    </>
                  ) : (
                    <>
                      <Database className="w-4 h-4" />
                      <span>Turso मास्टर स्टोरमा ब्याच सेभ गर्नुहोस्</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : activeSubTab === 'batch' ? (
            <div className="space-y-4">
              {/* Scope Controls */}
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="font-bold text-slate-800 text-sm">लक्षित दायरा छान्नुहोस्:</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="flex gap-1.5 bg-white p-1 rounded-xl border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setScopeMode('all')}
                      className={`flex-1 py-2 rounded-lg font-bold cursor-pointer ${
                        scopeMode === 'all' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      सबै PDF ({toDevaNum(uniqueDocs.length)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setScopeMode('folder')}
                      className={`flex-1 py-2 rounded-lg font-bold cursor-pointer ${
                        scopeMode === 'folder' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      फोल्डर
                    </button>
                    <button
                      type="button"
                      onClick={() => setScopeMode('doc')}
                      className={`flex-1 py-2 rounded-lg font-bold cursor-pointer ${
                        scopeMode === 'doc' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      १ PDF मात्र
                    </button>
                  </div>

                  {scopeMode === 'folder' && (
                    <select
                      value={selectedFolder}
                      onChange={e => setSelectedFolder(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold text-slate-800"
                    >
                      <option value="all">सबै फोल्डरहरू</option>
                      {uniqueFolders.map(f => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  )}

                  {scopeMode === 'doc' && (
                    <select
                      value={selectedDocPath}
                      onChange={e => setSelectedDocPath(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold text-slate-800 md:col-span-2 truncate"
                    >
                      {uniqueDocs.map(d => (
                        <option key={d.path} value={d.path}>
                          {d.folderName} — {d.filename}
                        </option>
                      ))}
                    </select>
                  )}

                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200 cursor-pointer font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={skipCached}
                      onChange={e => setSkipCached(e.target.checked)}
                      className="rounded text-emerald-600"
                    />
                    <span>पहिले नै तयार/सेभ भएका छोड्नुहोस् (कडाइका साथ लागू)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                  <div>
                    {skipCached ? (
                      <>
                        बाँकी प्रक्रिया हुने:{' '}
                        <strong className="text-emerald-700">
                          {toDevaNum(pendingBatchDocs.length)} PDF
                        </strong>
                        ,{' '}
                        <strong className="text-emerald-700">
                          {toDevaNum(pendingBatchRows.length)} दफा
                        </strong>{' '}
                        र{' '}
                        <strong className="text-purple-700">
                          {toDevaNum(pendingBatchUpdafaRows.length)} उपदफा
                        </strong>{' '}
                        <span className="text-slate-500">
                          (कुल {toDevaNum(targetDocs.length)} PDF / {toDevaNum(targetRows.length)} दफा-उपदफा मध्ये पूरा भइसकेका छोडिनेछन्)
                        </span>
                      </>
                    ) : (
                      <>
                        पुनः तयार हुने (सबै):{' '}
                        <strong>{toDevaNum(targetDocs.length)} PDF कागजात</strong> र{' '}
                        <strong>{toDevaNum(targetRows.length)} दफा/उपदफा रेकर्डहरू</strong>
                      </>
                    )}
                  </div>
                  {poolKeysCount !== null && (
                    <div
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold border ${
                        poolKeysCount > 0
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>
                        {poolKeysCount > 0
                          ? `सक्रिय Gemini Keys: ${toDevaNum(poolActiveCount ?? poolKeysCount)}/${toDevaNum(
                              poolKeysCount
                            )} (Auto Rotation)${
                              poolInvalidSlots.length > 0 ? ` • अमान्य: ${poolInvalidSlots.join(', ')}` : ''
                            }`
                          : 'कुनै Gemini Key सेट छैन (Secrets मा राख्नुहोस्)'}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Verified Repair Sync Banner when Firestore has dirty/incomplete/watermark records */}
              {(pendingFirestoreSync.pdfsToSync.length > 0 ||
                pendingFirestoreSync.dafasToSync.length > 0) && (
                <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-bold text-sm text-amber-950">
                      <ShieldCheck className="w-4 h-4 text-amber-700" />
                      <span>
                        सफा र प्रमाणित सारांश Turso मास्टर स्टोरमा अपडेट गर्न तयार ({toDevaNum(pendingFirestoreSync.pdfsToSync.length)} PDF र {toDevaNum(pendingFirestoreSync.dafasToSync.length)} दफा)
                      </span>
                    </div>
                    <p className="text-amber-900/90 text-[11px] leading-relaxed">
                      अङ्ग्रेजी/अपूर्ण पाठ हटाइएको, वाटरमार्क अवरोध समाधान गरिएको, र पृष्ठ संख्यासहित तयार गरिएको सफा नेपाली सारांश एकै क्लिकमा Turso मास्टर स्टोरमा सेभ गर्नुहोस्।
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void handleSyncVerifiedRepairsToFirestore()}
                    className="shrink-0 py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Database className="w-4 h-4" />
                    <span>त्रुटिपूर्ण / अङ्ग्रेजी / वाटरमार्क सारांश सफा गरी Turso अपडेट गर्नुहोस्</span>
                  </button>
                </div>
              )}

              {/* Unified One-Click Run All Card */}
              <div className="rounded-xl border-2 border-slate-900 bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 text-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-bold text-sm text-emerald-300">
                    <Zap className="w-4 h-4" />
                    <span>
                      {skipCached
                        ? `बाँकी सारांश एकैपटक बनाउनुहोस् (${toDevaNum(pendingBatchDocs.length)} PDF + ${toDevaNum(
                            pendingBatchRows.length
                          )} दफा + ${toDevaNum(pendingBatchUpdafaRows.length)} उपदफा)`
                        : `सबै सारांश एकैपटक बनाउनुहोस् (PDF + ${toDevaNum(targetRows.length)} दफा र उपदफा)`}
                    </span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed">
                    पहिले बाँकी PDF, त्यसपछि दफा/अनुसूची र अन्त्यमा उपदफा (१)(२)... सारांश स्वतः पालैपालो Turso मास्टर स्टोरमा सेभ गर्छ।
                  </p>
                </div>
                <button
                  type="button"
                  disabled={
                    running ||
                    (skipCached &&
                      pendingBatchDocs.length === 0 &&
                      pendingBatchRows.length === 0 &&
                      pendingBatchUpdafaRows.length === 0)
                  }
                  onClick={() => void handleRunAllSummaries()}
                  className="shrink-0 py-2.5 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                >
                  <Play className="w-4 h-4" />
                  <span>
                    {skipCached &&
                    pendingBatchDocs.length === 0 &&
                    pendingBatchRows.length === 0 &&
                    pendingBatchUpdafaRows.length === 0
                      ? 'पहिले नै सबै तयार छ ✅'
                      : 'सबै सारांश सुरु गर्नुहोस्'}
                  </span>
                </button>
              </div>

              {/* Individual Action Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-indigo-950 text-sm">
                    <FileText className="w-4 h-4 text-indigo-600" />
                    <span>
                      १. PDF सारांश मात्र ({toDevaNum(pendingBatchDocs.length)} बाँकी)
                    </span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    प्रत्येक लक्षित PDF को पूर्ण कार्यकारी सारांश (Overview, Key Points, Important Sections, Deadlines) तयार गरी Turso मा सेभ गर्छ।
                  </p>
                  <button
                    type="button"
                    disabled={running || (skipCached && pendingBatchDocs.length === 0)}
                    onClick={() => void handleRunBatchPdfSummaries()}
                    className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Play className="w-4 h-4" />
                    <span>
                      {skipCached && pendingBatchDocs.length === 0
                        ? 'सबै PDF सारांश तयार छन् ✅'
                        : `PDF Batch सुरु (${toDevaNum(pendingBatchDocs.length)})`}
                    </span>
                  </button>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-emerald-950 text-sm">
                    <Sparkles className="w-4 h-4 text-emerald-600" />
                    <span>
                      २. दफा सारांश मात्र ({toDevaNum(pendingBatchRows.length)} बाँकी)
                    </span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    सबै दफा/धारा/नियम/अनुसूचीलाई दफा १ बाट सुरु गरी ५–५ को समूहमा Gemini बाट नेपाली सारांश तयार पारी Turso मा सेभ गर्छ।
                  </p>
                  <button
                    type="button"
                    disabled={running || (skipCached && pendingBatchRows.length === 0)}
                    onClick={() => void handleRunBatchDafaSummaries()}
                    className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Play className="w-4 h-4" />
                    <span>
                      {skipCached && pendingBatchRows.length === 0
                        ? 'सबै दफा सारांश तयार छन् ✅'
                        : `दफा Batch सुरु (${toDevaNum(pendingBatchRows.length)})`}
                    </span>
                  </button>
                </div>

                <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-purple-950 text-sm">
                    <Layers className="w-4 h-4 text-purple-600" />
                    <span>
                      ३. उपदफा सारांश मात्र (भयो {toDevaNum(Math.max(0, targetRows.length - pendingBatchUpdafaRows.length))} · बाँकी {toDevaNum(pendingBatchUpdafaRows.length)})
                    </span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    प्रत्येक दफा भित्रका उपदफा (१), (२), (३)... र खण्ड (क), (ख)... को छुट्टाछुट्टै सारांश तयार गरी Turso मा सेभ गर्छ।
                    {portalCoverage.totalDetectedUpdafas > 0 && (
                      <span className="block mt-1 font-semibold text-purple-800">
                        PDF स्क्यान अनुसार: कुल {toDevaNum(portalCoverage.totalDetectedUpdafas)} उपदफा · भयो {toDevaNum(portalCoverage.totalCompletedDetectedUpdafas)} · बाँकी {toDevaNum(portalCoverage.totalPendingDetectedUpdafas)}
                      </span>
                    )}
                  </p>
                  <button
                    type="button"
                    disabled={running || (skipCached && pendingBatchUpdafaRows.length === 0)}
                    onClick={() => void handleRunBatchUpdafaSummaries()}
                    className="w-full py-2.5 px-4 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Play className="w-4 h-4" />
                    <span>
                      {skipCached && pendingBatchUpdafaRows.length === 0
                        ? 'सबै उपदफा सारांश तयार छन् ✅'
                        : `उपदफा Batch सुरु (बाँकी ${toDevaNum(pendingBatchUpdafaRows.length)})`}
                    </span>
                  </button>
                </div>
              </div>

              {/* Progress Box */}
              {(running || progressTotal > 0 || statusText || batchError) && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-2xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 font-bold text-slate-800">
                      {running ? (
                        <RefreshCw className="w-4 h-4 text-emerald-600 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      )}
                      <span>
                        {running
                          ? `${
                              runningKind === 'all'
                                ? 'पूर्ण Batch'
                                : runningKind === 'pdf'
                                ? 'PDF Batch'
                                : runningKind === 'updafa'
                                ? 'उपदफा Batch'
                                : 'दफा Batch'
                            } चलिरहेको छ (${toDevaNum(pct)}%)`
                          : 'स्थिति'}
                      </span>
                    </div>
                    {running && (
                      <button
                        type="button"
                        onClick={handleStopBatch}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
                      >
                        <Square className="w-3 h-3" />
                        <span>रोक्नुहोस्</span>
                      </button>
                    )}
                  </div>

                  {progressTotal > 0 && (
                    <div className="space-y-1">
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 to-indigo-600 transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-slate-500 font-mono">
                        <span>{toDevaNum(progressCurrent)} / {toDevaNum(progressTotal)} पूरा</span>
                        <span>{toDevaNum(pct)}%</span>
                      </div>
                    </div>
                  )}

                  {statusText && <div className="text-slate-700 font-medium">{statusText}</div>}

                  {batchLogs.length > 0 && (
                    <div className="rounded-xl border border-slate-200 bg-slate-950 text-slate-100 p-3 space-y-1 max-h-56 overflow-y-auto font-mono text-[11px]">
                      {batchLogs.map(log => (
                        <div
                          key={log.id}
                          className={
                            log.level === 'success'
                              ? 'text-emerald-300'
                              : log.level === 'warn'
                              ? 'text-amber-300'
                              : log.level === 'error'
                              ? 'text-rose-300'
                              : 'text-sky-300'
                          }
                        >
                          {log.text}
                        </div>
                      ))}
                      <div ref={logsEndRef} />
                    </div>
                  )}

                  {batchError && (
                    <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-rose-800 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{batchError}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    setSubmittedSearchTerm(searchTerm);
                  }}
                  className="flex items-center gap-1.5 flex-1"
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={e => setSearchTerm(e.target.value)}
                      placeholder="मास्टर स्टोरमा सुरक्षित PDF, दफा वा उपदफा खोज्नुहोस् (Enter वा खोज्नुहोस्)..."
                      className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                    {(searchTerm || submittedSearchTerm) && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchTerm('');
                          setSubmittedSearchTerm('');
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                        title="खोजी खाली गर्नुहोस्"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold whitespace-nowrap cursor-pointer shrink-0 transition-colors"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>खोज्नुहोस्</span>
                  </button>
                </form>
                {browseType === 'dafas' && (
                  <select
                    value={browsePdfFilter}
                    onChange={e => setBrowsePdfFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-semibold text-slate-700 max-w-xs truncate"
                  >
                    <option value="all">सबै PDF (दफा १ बाट क्रमशः)</option>
                    {uniqueDocs.map(d => (
                      <option key={d.path} value={d.path}>
                        {d.filename}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setBrowseType('dafas')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      browseType === 'dafas' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    दफा सारांश ({toDevaNum(cachedDafaSummaries.length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBrowseType('pdfs')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      browseType === 'pdfs' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    PDF सारांश ({toDevaNum(cachedPdfSummaries.length)})
                  </button>
                </div>
              </div>

              {browseDeleteError && (
                <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                  {browseDeleteError}
                </div>
              )}

              {browseType === 'pdfs' ? (
                filteredBrowsePdfs.length === 0 ? (
                  <div className="text-center py-10 text-slate-400">
                    कुनै PDF सारांश स्टोरमा भेटिएन। Batch ट्याबबाट जेनेरेट गर्नुहोस्।
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredBrowsePdfs.map(item => (
                      <div key={item.docId} className="rounded-xl border border-slate-200 p-3.5 bg-white space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-bold text-slate-900 text-sm">{item.documentTitle}</span>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-mono">
                              {item.mode} • {item.language} • {item.analyzedRange}
                            </span>
                            {isOwner && (
                              confirmDeleteDocId === item.docId ? (
                                <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-2 py-0.5 text-[11px]">
                                  <button
                                    type="button"
                                    disabled={deletingDocId === item.docId}
                                    onClick={() => void handleOwnerDeleteSummary('pdf', item.docId)}
                                    className="font-bold text-rose-700 hover:underline cursor-pointer"
                                  >
                                    {deletingDocId === item.docId ? 'हटाउँदै...' : 'हटाउने पक्का ✓'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteDocId('')}
                                    className="text-slate-500 hover:text-slate-800 cursor-pointer"
                                  >
                                    रद्द
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(item.docId)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>डिलिट</span>
                                </button>
                              )
                            )}
                          </div>
                        </div>
                        <p className="text-slate-700 leading-relaxed line-clamp-3">{item.overview}</p>
                      </div>
                    ))}
                  </div>
                )
              ) : filteredBrowseDafas.length === 0 ? (
                <div className="text-center py-10 text-slate-400">
                  कुनै दफा सारांश स्टोरमा भेटिएन। Batch ट्याबबाट जेनेरेट गर्नुहोस्।
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredBrowseDafas.map(d => {
                    const meta = dafaMetaByDocId.get(d.docId);
                    return (
                      <div key={d.docId} className="rounded-xl border border-slate-200 p-3.5 bg-white space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-bold text-slate-900">
                            {meta && (
                              <span className="inline-block mr-2 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono text-[11px]">
                                dafa {meta.indexInPdf}/{meta.totalInPdf}
                              </span>
                            )}
                            {d.sectionId || d.anusuchiId} — {d.titleName || d.anusuchiTitle}
                          </span>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 truncate max-w-xs">
                              {d.pdfName} (पृष्ठ {d.titlePage || '१'})
                            </span>
                            {isOwner && (
                              confirmDeleteDocId === d.docId ? (
                                <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-2 py-0.5 text-[11px]">
                                  <button
                                    type="button"
                                    disabled={deletingDocId === d.docId}
                                    onClick={() => void handleOwnerDeleteSummary('dafa', d.docId)}
                                    className="font-bold text-rose-700 hover:underline cursor-pointer"
                                  >
                                    {deletingDocId === d.docId ? 'हटाउँदै...' : 'हटाउने पक्का ✓'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteDocId('')}
                                    className="text-slate-500 hover:text-slate-800 cursor-pointer"
                                  >
                                    रद्द
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(d.docId)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>डिलिट</span>
                                </button>
                              )
                            )}
                          </div>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{d.summaryNepali}</p>
                        {(d.updafaSummary || (d.updafaItems && d.updafaItems.length > 0)) && (
                          <div className="mt-2 rounded-lg bg-purple-50/70 border border-purple-200 px-3 py-2 text-[11px] text-purple-950 space-y-1">
                            <div className="font-bold text-purple-800">उपदफा सारांश:</div>
                            {d.updafaSummary && (
                              <p className="whitespace-pre-line leading-relaxed">{d.updafaSummary}</p>
                            )}
                            {Array.isArray(d.updafaItems) && d.updafaItems.length > 0 && (
                              <ul className="list-disc pl-4 space-y-0.5">
                                {d.updafaItems.map((u, uIdx) => (
                                  <li key={`${u.label}_${uIdx}`}>
                                    <strong>{u.label}{u.title ? ` (${u.title})` : ''}:</strong> {u.summaryNepali}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
          <span>Master Store Engine: Turso LibSQL + GitHub + Gemini 4 Hydrogen</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
          >
            बन्द गर्नुहोस्
          </button>
        </div>
      </FontSizeScope>
    </div>
  );
};
