import Fuse from 'fuse.js';
import type {
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  getDisplaySectionId,
  getDisplaySectionTitle,
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
  isLinkingCompendiumFolder,
  canonicalDedupDocKey,
  canonicalPdfKey,
} from './urlUtils';
import {
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
  normalizeSectionLookupKey,
} from './summaryDocIds';
import { foldNepaliPhonetic, normalizeSearchText, toAsciiDigits } from './legalSearch';
import { analyzeLegalQueryIntent, type AnalyzedLegalQuery } from './legalQueryIntent';
import { extractDefinitionClauses } from './cleanSpokenNepali';
import {
  detectNepaliLegalIntent,
  getCachedNepaliBm25Index,
  scoreNepaliBm25Query,
  type NepaliBm25ScoredHit,
} from './nepaliLegalRanker';
import type { AiWorkerInMessage, AiWorkerOutMessage, WorkerLegalItem } from '../workers/aiWorker';

export type SemanticBrainStatus =
  | 'idle'
  | 'preloading'
  | 'indexing'
  | 'ready'
  | 'unavailable';

export interface HybridSemanticRowHit {
  row: LegalRow;
  score: number;
  source: 'semantic' | 'fuse' | 'hybrid';
}

export interface HybridSemanticResult {
  bestRow: LegalRow | null;
  topHits: HybridSemanticRowHit[];
  usedSemanticAi: boolean;
  fuseMatchedCount: number;
}

interface FuseDefClauseMeta {
  headFold: string;
  isComplete: boolean;
}

interface FuseRowEntry {
  key: string;
  row: LegalRow;
  isLinking: boolean;
  folderName: string;
  subfolderName: string;
  pdfName: string;
  idText: string;
  titleName: string;
  anusuchiTitle: string;
  summaryText: string;
  normMeta: string;
  normSummary: string;
  definedTermsNorm: string;
  defClauses: FuseDefClauseMeta[];
  isDefinitionSection: boolean;
  hasSelfContainedDef: boolean;
}

export function getCanonicalLegalRowKey(row: LegalRow): string {
  const sec = (getDisplaySectionId(row) || row.section_id || '').trim();
  const anu = (formatAnusuchiIdOnly(row.anusuchi_id) || row.anusuchi_id || '').trim();
  const pg = (row.title_page || row.anusuchi_print_page || '').trim();
  const title = (getDisplaySectionTitle(row) || row.title_name || '').trim().slice(0, 40);
  return `${row.folder_id || ''}__${row.subfolder_id || ''}__${row.pdf_path || row.pdf_name || ''}__${sec}__${anu}__${pg}__${title}`;
}

function buildPdfSummaryOverviewIndex(
  pdfSummaries?: StoredPdfSummaryRecord[]
): Map<string, string> {
  const map = new Map<string, string>();
  if (!pdfSummaries || pdfSummaries.length === 0) return map;
  for (const ps of pdfSummaries) {
    const key = canonicalDedupDocKey(ps.pdfName || ps.pdfPath);
    if (!key || map.has(key)) continue;
    const overview = (ps.overview || '').replace(/\s+/g, ' ').trim();
    if (overview) map.set(key, overview.slice(0, 260));
  }
  return map;
}

function pickPreferredSummaryText(
  row: LegalRow,
  dafaMap?: Map<string, StoredDafaSummaryRecord>,
  canonicalIdx?: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>>,
  pdfOverviewByDocKey?: Map<string, string>
): {
  fullSummary: string;
  compactWorkerSummary: string;
  definedTerms: string[];
  defClauses: FuseDefClauseMeta[];
} {
  // Check any inline summary text directly embedded on the LegalRow object if present
  const inlineRaw = row as unknown as Record<string, unknown>;
  const inlineSummary = [
    typeof inlineRaw.summary === 'string' ? inlineRaw.summary : '',
    typeof inlineRaw.summaryNepali === 'string' ? inlineRaw.summaryNepali : '',
    typeof inlineRaw.offlineSummary === 'string' ? inlineRaw.offlineSummary : '',
    typeof inlineRaw.description === 'string' ? inlineRaw.description : '',
  ]
    .filter(Boolean)
    .join(' ');

  const toDefMeta = (clauses: ReturnType<typeof extractDefinitionClauses>): FuseDefClauseMeta[] =>
    clauses.map(c => ({
      headFold: foldNepaliPhonetic(normalizeSearchText(c.headTerm)),
      isComplete:
        /(?:सम्झनु\s*पर्दछ|सम्झनुपर्छ|सम्झनु\s*पर्छ|जनाउँछ|बुझ्नुपर्छ|बुझ्नु\s*पर्दछ)/.test(c.fullText) &&
        /[।.?!]['"”’)]*$/.test(c.fullText.trim()),
    }));

  const rec =
    dafaMap && dafaMap.size > 0
      ? (canonicalIdx ? findBestDafaRecordForRow(row, dafaMap, canonicalIdx) : undefined) ||
        dafaMap.get(buildDafaSummaryDocId(row))
      : undefined;

  if (!rec) {
    if (inlineSummary) {
      const cleanInline = inlineSummary.replace(/\s+/g, ' ').trim();
      const cls = extractDefinitionClauses(cleanInline);
      return {
        fullSummary: cleanInline.slice(0, 3600),
        compactWorkerSummary: cleanInline.slice(0, 650),
        definedTerms: cls.map(c => c.headTerm),
        defClauses: toDefMeta(cls),
      };
    }
    if (pdfOverviewByDocKey && pdfOverviewByDocKey.size > 0) {
      const docKey = canonicalDedupDocKey(row.pdf_name || row.pdf_path);
      if (docKey) {
        const ov = pdfOverviewByDocKey.get(docKey) || '';
        return { fullSummary: ov, compactWorkerSummary: ov, definedTerms: [], defClauses: [] };
      }
    }
    return { fullSummary: '', compactWorkerSummary: '', definedTerms: [], defClauses: [] };
  }

  const updafaArr = Array.isArray(rec.updafaItems) ? rec.updafaItems : [];
  const updafaDetails = updafaArr
    .slice(0, 16)
    .map(u => {
      const obs = Array.isArray(u.obligations) ? u.obligations.slice(0, 2).join(' ') : '';
      return [u.label || '', u.title || '', u.summaryNepali || '', obs]
        .filter(Boolean)
        .join(' ');
    })
    .filter(Boolean)
    .join('\n');

  const blockRawForDefs = [
    inlineSummary,
    updafaDetails || rec.updafaSummary || '',
    rec.summaryNepali || '',
    ...(rec.keyObligations || []).slice(0, 4),
  ]
    .filter(Boolean)
    .join('\n');

  const fullSummary = blockRawForDefs.replace(/\s+/g, ' ').trim().slice(0, 4800);
  const definedClauses = extractDefinitionClauses(blockRawForDefs);
  const definedTerms = Array.from(new Set(definedClauses.map(c => c.headTerm)));
  const defClauses = toDefMeta(definedClauses);
  const updafaTitles = updafaArr
    .slice(0, 16)
    .map(u => [u.label || '', u.title || ''].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(', ');

  // Build balanced per-updafa compact snippets so later updafas (#4, #5, #6...) are NEVER truncated before MiniLM embedding
  const perUpdafaCap = updafaArr.length > 0 ? Math.max(70, Math.floor(720 / Math.min(updafaArr.length, 12))) : 0;
  const updafaBalancedSnippets = updafaArr
    .slice(0, 14)
    .map(u => {
      const lbl = [u.label || '', u.title || ''].filter(Boolean).join(' ');
      const body = String(u.summaryNepali || '').replace(/\s+/g, ' ').trim().slice(0, perUpdafaCap);
      return `${lbl ? `${lbl}: ` : ''}${body}`.trim();
    })
    .filter(Boolean)
    .join(' | ');

  // Build compact high-signal worker text so MiniLM-L12-v2's token window sees ALL defined terms & updafa topics
  const workerParts = [
    definedTerms.length > 0 ? `परिभाषित शब्द: ${definedTerms.join(', ')}` : '',
    updafaTitles ? `उपदफा शीर्षक: ${updafaTitles}` : '',
    updafaBalancedSnippets || fullSummary.slice(0, 820),
    updafaBalancedSnippets && rec.summaryNepali ? String(rec.summaryNepali).slice(0, 220) : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    fullSummary,
    compactWorkerSummary: workerParts.slice(0, 1180),
    definedTerms,
    defClauses,
  };
}

/**
 * Computes a fast deterministic dual-32bit FNV-1a content fingerprint across all
 * indexed (id, searchText) items so IndexedDB vectors automatically stay in sync
 * whenever rows or offline summaries are updated.
 */
function computeDatasetContentHash(items: WorkerLegalItem[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < items.length; i++) {
    const id = items[i].id;
    const text = items[i].searchText;
    for (let j = 0; j < id.length; j++) {
      const c = id.charCodeAt(j);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
    }
    for (let j = 0; j < text.length; j++) {
      const c = text.charCodeAt(j);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + ((j + 1) & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

// ---------- Singleton Worker & Index State ----------
let brainStatus: SemanticBrainStatus = 'idle';
const statusListeners = new Set<(status: SemanticBrainStatus) => void>();
let workerInstance: Worker | null = null;
let workerPreloadDone = false;
let workerIndexedDatasetKey = '';
let workerPostingDatasetKey = '';
let preloadTimerId: number | null = null;
let preloadStarted = false;
let deferredIndexTimerId: number | null = null;

interface CachedSemanticBundle {
  fuse: Fuse<FuseRowEntry>;
  entries: FuseRowEntry[];
  entryByKey: Map<string, FuseRowEntry>;
  rowByKey: Map<string, LegalRow>;
  workerItems: WorkerLegalItem[];
  datasetKey: string;
  dafaSize: number;
}

const MAX_SCOPED_INDEX_CACHE = 6;
const scopedBundleByRef = new WeakMap<LegalRow[], { sig: string; bundle: CachedSemanticBundle }>();
const scopedBundleLru = new Map<string, CachedSemanticBundle>();
let bm25WarmupTimerId: number | null = null;

let rowEntryCacheDafaSize = -1;
let rowEntryCachePdfSize = -1;
let cachedRowEntryByRow = new WeakMap<
  LegalRow,
  { entry: FuseRowEntry; workerItem: WorkerLegalItem; workerDedupKey: string }
>();

let cachedWorkerItems: WorkerLegalItem[] = [];
let cachedDatasetKey = '';
let lastFuseDafaSize = -1;
let fullDatasetRowCount = 0;
let pendingSyncSnapshot: {
  rows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
} | null = null;

interface PendingSearchWaiter {
  resolve: (matches: Array<{ id: string; score: number }>) => void;
  timer: number;
}
const pendingSearches = new Map<string, PendingSearchWaiter>();
const indexingWaiters = new Map<string, Array<(ok: boolean) => void>>();

function resolveIndexingWaiters(datasetKey: string, ok: boolean): void {
  if (!datasetKey) {
    for (const [k, list] of indexingWaiters.entries()) {
      indexingWaiters.delete(k);
      for (const fn of list) fn(ok);
    }
    return;
  }
  const list = indexingWaiters.get(datasetKey);
  if (list) {
    indexingWaiters.delete(datasetKey);
    for (const fn of list) fn(ok);
  }
}

function waitForActiveIndexing(datasetKey: string, maxWaitMs = 4500): Promise<boolean> {
  if (!datasetKey || workerIndexedDatasetKey === datasetKey) {
    return Promise.resolve(true);
  }
  if (workerPostingDatasetKey !== datasetKey) {
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ok);
    };
    const timer = window.setTimeout(() => finish(false), maxWaitMs);
    const list = indexingWaiters.get(datasetKey) || [];
    list.push(finish);
    indexingWaiters.set(datasetKey, list);
  });
}

function emitStatus(next: SemanticBrainStatus) {
  if (brainStatus === next) return;
  brainStatus = next;
  for (const cb of statusListeners) {
    try {
      cb(next);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getSemanticBrainStatus(): SemanticBrainStatus {
  return brainStatus;
}

export function subscribeSemanticBrainStatus(
  listener: (status: SemanticBrainStatus) => void
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function buildRowsCacheSignature(
  rows: LegalRow[],
  dafaSize: number,
  pdfSummarySize: number
): string {
  const n = rows.length;
  if (n === 0) return `0|${dafaSize}|${pdfSummarySize}`;
  const firstKey = getCanonicalLegalRowKey(rows[0]);
  const midKey = getCanonicalLegalRowKey(rows[n >> 1]);
  const lastKey = getCanonicalLegalRowKey(rows[n - 1]);
  return `${n}|${dafaSize}|${pdfSummarySize}|${firstKey}|${midKey}|${lastKey}`;
}

function ensureIndexesBuilt(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[],
  skipWorkerHash = false
): CachedSemanticBundle {
  const dafaSize = cachedDafaMap?.size ?? 0;
  const pdfSummarySize = cachedPdfSummaries?.length ?? 0;
  const sig = buildRowsCacheSignature(rows, dafaSize, pdfSummarySize);

  const byRef = scopedBundleByRef.get(rows);
  if (byRef && byRef.sig === sig && (skipWorkerHash || byRef.bundle.datasetKey)) {
    return byRef.bundle;
  }

  const lruHit = scopedBundleLru.get(sig);
  if (lruHit && (skipWorkerHash || lruHit.datasetKey)) {
    scopedBundleLru.delete(sig);
    scopedBundleLru.set(sig, lruHit);
    scopedBundleByRef.set(rows, { sig, bundle: lruHit });
    return lruHit;
  }

  if (rowEntryCacheDafaSize !== dafaSize || rowEntryCachePdfSize !== pdfSummarySize) {
    cachedRowEntryByRow = new WeakMap();
    rowEntryCacheDafaSize = dafaSize;
    rowEntryCachePdfSize = pdfSummarySize;
  }

  let canonicalIdx: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>> | undefined;
  let pdfOverviewByDocKey: Map<string, string> | undefined;

  const entries: FuseRowEntry[] = [];
  const entryByKey = new Map<string, FuseRowEntry>();
  const nextRowByKey = new Map<string, LegalRow>();
  const workerItems: WorkerLegalItem[] = [];
  const seenCanonicalForWorker = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let cachedRowMeta = cachedRowEntryByRow.get(r);
    if (!cachedRowMeta) {
      if (!canonicalIdx && cachedDafaMap) {
        canonicalIdx = getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(cachedDafaMap);
      }
      if (!pdfOverviewByDocKey) {
        pdfOverviewByDocKey = buildPdfSummaryOverviewIndex(cachedPdfSummaries);
      }

      const rowKey = getCanonicalLegalRowKey(r);
      const displaySecId = getDisplaySectionId(r) || r.section_id || '';
      const displayAnuId = formatAnusuchiIdOnly(r.anusuchi_id) || r.anusuchi_id || '';
      const displayTitle = getDisplaySectionTitle(r) || r.title_name || '';
      const displayAnuTitle = formatAnusuchiTitleClean(r.anusuchi_title) || r.anusuchi_title || '';
      const { fullSummary, compactWorkerSummary, definedTerms, defClauses } = pickPreferredSummaryText(
        r,
        cachedDafaMap,
        canonicalIdx,
        pdfOverviewByDocKey
      );
      const isLinking = isLinkingCompendiumFolder(r.folder_id || r.folder_name || r.pdf_path);

      const normMeta = normalizeSearchText(
        toAsciiDigits(
          `${r.folder_name || ''} ${r.subfolder_name || ''} ${r.pdf_name || ''} ${displaySecId} ${displayAnuId} ${displayTitle} ${displayAnuTitle}`
        )
      );
      const normSummary = normalizeSearchText(toAsciiDigits(fullSummary));
      const definedTermsNorm = normalizeSearchText(toAsciiDigits(definedTerms.join(' | ')));
      const isDefinitionSection =
        /परिभाषा|अर्थ|स्पष्टीकरण/.test(displayTitle) || definedTerms.length >= 2;
      const hasSelfContainedDef = /(?:सम्झनु\s*पर्दछ|सम्झनुपर्छ|जनाउँछ|बुझ्नुपर्छ)/.test(fullSummary);

      const entry: FuseRowEntry = {
        key: rowKey,
        row: r,
        isLinking,
        folderName: r.folder_name || '',
        subfolderName: r.subfolder_name || '',
        pdfName: r.pdf_name || '',
        idText: `${displaySecId} ${displayAnuId}`.trim(),
        titleName: displayTitle,
        anusuchiTitle: displayAnuTitle,
        summaryText: fullSummary.slice(0, 320),
        normMeta,
        normSummary,
        definedTermsNorm,
        defClauses,
        isDefinitionSection,
        hasSelfContainedDef,
      };

      const lawKey = canonicalDedupDocKey(r.pdf_name || r.pdf_path) || canonicalPdfKey(r.pdf_path);
      const secNorm = normalizeSectionLookupKey(displaySecId || displayAnuId || displayTitle.slice(0, 24));
      const workerDedupKey = `${lawKey}__${secNorm}__${r.title_page || r.anusuchi_print_page || ''}`;
      const compactDocName = (r.pdf_name || '').replace(/\.pdf$/gi, '').replace(/\([^)]*\)/g, '').trim();
      const idLabel = [displaySecId, displayAnuId].filter(Boolean).join(' ');
      const searchText = [
        r.folder_name || '',
        r.subfolder_name || '',
        compactDocName,
        idLabel,
        displayTitle,
        displayAnuTitle,
        compactWorkerSummary,
      ]
        .filter(Boolean)
        .join(' | ');

      cachedRowMeta = {
        entry,
        workerDedupKey,
        workerItem: { id: rowKey, searchText },
      };
      cachedRowEntryByRow.set(r, cachedRowMeta);
    }

    const { entry, workerItem, workerDedupKey } = cachedRowMeta;
    if (!nextRowByKey.has(entry.key)) {
      nextRowByKey.set(entry.key, r);
      entryByKey.set(entry.key, entry);
    }
    entries.push(entry);

    if (!skipWorkerHash && (!entry.isLinking || !seenCanonicalForWorker.has(workerDedupKey))) {
      seenCanonicalForWorker.add(workerDedupKey);
      workerItems.push(workerItem);
    }
  }

  const fuse = new Fuse(entries, {
    includeScore: true,
    ignoreLocation: false,
    location: 0,
    distance: 180,
    threshold: 0.42,
    minMatchCharLength: 2,
    keys: [
      { name: 'titleName', weight: 0.34 },
      { name: 'pdfName', weight: 0.24 },
      { name: 'anusuchiTitle', weight: 0.18 },
      { name: 'summaryText', weight: 0.14 },
      { name: 'idText', weight: 0.06 },
      { name: 'folderName', weight: 0.02 },
      { name: 'subfolderName', weight: 0.02 },
    ],
  });

  const nextDatasetKey =
    !skipWorkerHash && workerItems.length > 0
      ? `minilm_q4_v5_${computeDatasetContentHash(workerItems)}_n${workerItems.length}`
      : '';

  if (!skipWorkerHash && nextDatasetKey) {
    lastFuseDafaSize = dafaSize;
    cachedWorkerItems = workerItems;
    cachedDatasetKey = nextDatasetKey;
  }

  const bundle: CachedSemanticBundle = {
    fuse,
    entries,
    entryByKey,
    rowByKey: nextRowByKey,
    workerItems,
    datasetKey: nextDatasetKey,
    dafaSize,
  };

  scopedBundleByRef.set(rows, { sig, bundle });
  scopedBundleLru.set(sig, bundle);
  if (scopedBundleLru.size > MAX_SCOPED_INDEX_CACHE) {
    const oldestKey = scopedBundleLru.keys().next().value;
    if (oldestKey) scopedBundleLru.delete(oldestKey);
  }

  return bundle;
}

function postIndexItemsToWorker(worker: Worker, datasetKey: string, items: WorkerLegalItem[]): void {
  if (workerIndexedDatasetKey === datasetKey || workerPostingDatasetKey === datasetKey) {
    return;
  }
  if (deferredIndexTimerId !== null) {
    window.clearTimeout(deferredIndexTimerId);
    deferredIndexTimerId = null;
  }
  workerPostingDatasetKey = datasetKey;
  emitStatus('indexing');
  const payload: AiWorkerInMessage = {
    type: 'INDEX_ITEMS',
    datasetKey,
    items,
  };
  worker.postMessage(payload);
}

function getOrCreateWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance) return workerInstance;
  try {
    const worker = new Worker(new URL('../workers/aiWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<AiWorkerOutMessage>) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'PRELOAD_COMPLETE') {
        workerPreloadDone = true;
        if (pendingSyncSnapshot && pendingSyncSnapshot.rows.length > 0) {
          ensureIndexesBuilt(
            pendingSyncSnapshot.rows,
            pendingSyncSnapshot.cachedDafaMap,
            pendingSyncSnapshot.cachedPdfSummaries
          );
        }
        if (cachedWorkerItems.length > 0 && cachedDatasetKey && workerIndexedDatasetKey !== cachedDatasetKey) {
          if (lastFuseDafaSize > 0) {
            postIndexItemsToWorker(worker, cachedDatasetKey, cachedWorkerItems);
          } else {
            // Brief grace window if offline summaries are still arriving right after initial mount
            if (deferredIndexTimerId !== null) window.clearTimeout(deferredIndexTimerId);
            deferredIndexTimerId = window.setTimeout(() => {
              deferredIndexTimerId = null;
              if (
                workerPreloadDone &&
                workerInstance &&
                cachedWorkerItems.length > 0 &&
                cachedDatasetKey &&
                workerIndexedDatasetKey !== cachedDatasetKey
              ) {
                postIndexItemsToWorker(workerInstance, cachedDatasetKey, cachedWorkerItems);
              }
            }, 1400);
          }
        } else {
          emitStatus('ready');
        }
        return;
      }

      if (msg.type === 'PRELOAD_ERROR') {
        console.error('[AI Brain] Model preload failed:', msg.error);
        workerPostingDatasetKey = '';
        emitStatus('unavailable');
        resolveIndexingWaiters('', false);
        return;
      }

      if (msg.type === 'INDEX_COMPLETE') {
        workerIndexedDatasetKey = msg.datasetKey;
        if (workerPostingDatasetKey === msg.datasetKey) {
          workerPostingDatasetKey = '';
        }
        // Free ~10-15MB of worker payload strings once the worker owns or restores vectors
        cachedWorkerItems = [];
        for (const b of scopedBundleLru.values()) {
          if (b.workerItems.length > 0) b.workerItems = [];
        }
        emitStatus('ready');
        resolveIndexingWaiters(msg.datasetKey, true);
        return;
      }

      if (msg.type === 'INDEX_ERROR') {
        console.error('[AI Brain] Dataset indexing failed:', msg.error);
        if (workerPostingDatasetKey === msg.datasetKey) {
          workerPostingDatasetKey = '';
        }
        emitStatus('unavailable');
        resolveIndexingWaiters(msg.datasetKey, false);
        return;
      }

      if (msg.type === 'SEARCH_RESULT' || msg.type === 'SEARCH_ERROR') {
        if (msg.type === 'SEARCH_ERROR') {
          console.error('[AI Brain] Semantic search failed:', msg.error);
        }
        const waiter = pendingSearches.get(msg.requestId);
        if (waiter) {
          window.clearTimeout(waiter.timer);
          pendingSearches.delete(msg.requestId);
          waiter.resolve(msg.type === 'SEARCH_RESULT' ? msg.matches : []);
        }
      }
    };

    worker.onerror = (errEv: ErrorEvent) => {
      console.error('[AI Brain] Web Worker error:', errEv?.message || errEv);
      workerPostingDatasetKey = '';
      emitStatus('unavailable');
      resolveIndexingWaiters('', false);
      for (const [reqId, waiter] of pendingSearches.entries()) {
        window.clearTimeout(waiter.timer);
        waiter.resolve([]);
        pendingSearches.delete(reqId);
      }
    };

    workerInstance = worker;
    return worker;
  } catch (err) {
    console.error('[AI Brain] Failed to start Web Worker:', err);
    emitStatus('unavailable');
    return null;
  }
}

export function shouldDeferAiPreloadOnConnection(): boolean {
  if (typeof navigator === 'undefined') return false;
  // Defer automatic 65MB ONNX download + WASM indexing on mobile viewports so initial browsing & PDFs stay instant
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    return true;
  }
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
    mozConnection?: { saveData?: boolean; effectiveType?: string };
    webkitConnection?: { saveData?: boolean; effectiveType?: string };
    hardwareConcurrency?: number;
  };
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4) {
    return true;
  }
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (!conn) return false;
  if (conn.saveData === true) return true;
  const eff = String(conn.effectiveType || '').toLowerCase();
  return eff === 'slow-2g' || eff === '2g' || eff === '3g';
}

export function triggerAiPreloadNow(force: boolean = false): void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return;
  if (!force && shouldDeferAiPreloadOnConnection()) return;
  if (preloadStarted && workerInstance) return;
  preloadStarted = true;
  const worker = getOrCreateWorker();
  if (!worker) return;
  if (brainStatus === 'idle' || brainStatus === 'unavailable') {
    emitStatus('preloading');
  }
  const msg: AiWorkerInMessage = { type: 'PRELOAD' };
  worker.postMessage(msg);
}

/**
 * Triggers the silent background AI brain PRELOAD only after initial page & PDFs settle
 * on fast desktop broadband, while deferring automatically on mobile/low-core/3G/Save-Data
 * until the user taps the AI / mic button.
 */
export function scheduleSilentAiPreload(delayMs = 8000): () => void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return () => {};
  }
  if (preloadStarted || shouldDeferAiPreloadOnConnection()) {
    return () => {};
  }
  if (preloadTimerId !== null) {
    window.clearTimeout(preloadTimerId);
  }
  preloadTimerId = window.setTimeout(() => {
    preloadTimerId = null;
    const idleCb = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof idleCb === 'function') {
      idleCb(() => triggerAiPreloadNow(false), { timeout: 3000 });
    } else {
      triggerAiPreloadNow(false);
    }
  }, Math.max(1000, delayMs));

  return () => {
    if (preloadTimerId !== null) {
      window.clearTimeout(preloadTimerId);
      preloadTimerId = null;
    }
  };
}

/**
 * Keeps the Web Worker semantic index synced with the loaded dataset + offline summaries
 * once the background model preload has finished cleanly (avoids synchronous Fuse/hash work on startup).
 */
export function syncRowsWithSemanticBrain(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): void {
  if (!rows || rows.length === 0) return;
  fullDatasetRowCount = Math.max(fullDatasetRowCount, rows.length);
  pendingSyncSnapshot = { rows, cachedDafaMap, cachedPdfSummaries };

  // Pre-warm BM25 index silently during browser idle so even the very first search/voice tap executes in ms
  if (typeof window !== 'undefined') {
    if (bm25WarmupTimerId !== null) window.clearTimeout(bm25WarmupTimerId);
    bm25WarmupTimerId = window.setTimeout(() => {
      bm25WarmupTimerId = null;
      const runWarmup = () => {
        const snap = pendingSyncSnapshot;
        if (snap && snap.rows.length > 0) {
          getCachedNepaliBm25Index(snap.rows, snap.cachedDafaMap, snap.cachedPdfSummaries);
        }
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(runWarmup, { timeout: 2500 });
      } else {
        runWarmup();
      }
    }, 1500);
  }

  if (!workerPreloadDone || !workerInstance) return;

  const { workerItems, datasetKey, dafaSize } = ensureIndexesBuilt(
    rows,
    cachedDafaMap,
    cachedPdfSummaries
  );
  if (workerIndexedDatasetKey === datasetKey) return;

  if (dafaSize > 0) {
    postIndexItemsToWorker(workerInstance, datasetKey, workerItems);
  } else {
    if (deferredIndexTimerId !== null) window.clearTimeout(deferredIndexTimerId);
    deferredIndexTimerId = window.setTimeout(() => {
      deferredIndexTimerId = null;
      if (
        workerPreloadDone &&
        workerInstance &&
        cachedWorkerItems.length > 0 &&
        cachedDatasetKey &&
        workerIndexedDatasetKey !== cachedDatasetKey
      ) {
        postIndexItemsToWorker(workerInstance, cachedDatasetKey, cachedWorkerItems);
      }
    }, 1400);
  }
}

async function runWorkerSemanticSearch(
  query: string,
  topK = 8,
  timeoutMs = 550
): Promise<Array<{ id: string; score: number }>> {
  // Never block live queries waiting up to 4.5s for background ONNX indexing!
  // Only query the worker vector matrix once indexing for the dataset has completed (or loaded from IDB).
  if (
    typeof window === 'undefined' ||
    !workerInstance ||
    !workerPreloadDone ||
    !workerIndexedDatasetKey ||
    workerPostingDatasetKey
  ) {
    return [];
  }
  const reqId = `sem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => {
      pendingSearches.delete(reqId);
      resolve([]);
    }, timeoutMs);

    pendingSearches.set(reqId, { resolve, timer });
    const msg: AiWorkerInMessage = {
      type: 'SEMANTIC_SEARCH',
      requestId: reqId,
      query,
      topK,
    };
    workerInstance!.postMessage(msg);
  });
}

function computeLexicalBoost(query: string, row: LegalRow): number {
  const qNorm = normalizeSearchText(toAsciiDigits(query));
  if (!qNorm) return 0;
  const qFolded = foldNepaliPhonetic(qNorm);
  const tokens = qNorm.split(/\s+/).filter(t => t.length >= 2);

  const blob = normalizeSearchText(
    toAsciiDigits(
      `${row.pdf_name || ''} ${getDisplaySectionTitle(row)} ${row.title_name || ''} ${row.anusuchi_title || ''}`
    )
  );
  const blobFolded = foldNepaliPhonetic(blob);

  let bonus = 0;
  if (qNorm.length >= 4 && blob.includes(qNorm)) bonus += 0.25;
  for (const tok of tokens) {
    const ft = foldNepaliPhonetic(tok);
    if (blob.includes(tok) || (ft && blobFolded.includes(ft))) {
      bonus += 0.08;
    }
  }
  if (!isLinkingCompendiumFolder(row.folder_id || row.folder_name || row.pdf_path)) {
    bonus += 0.04;
  }
  return Math.min(0.45, bonus);
}

const FUSE_FILLER_STOPWORDS = new Set([
  'के', 'कति', 'कहाँ', 'कुन', 'कसरी', 'किन', 'कहिले', 'को', 'का', 'की', 'मा', 'बाट',
  'लाई', 'ले', 'छ', 'छन्', 'हो', 'हुन्', 'हुन्छ', 'हुनेछ', 'गर्न', 'गरे', 'गरेमा', 'खाए',
  'खाएमा', 'लिए', 'लिएमा', 'दिए', 'दिएमा', 'भए', 'भएमा', 'बारे', 'बारेमा', 'अनुसार', 'र',
  'तथा', 'वा', 'अथवा', 'यो', 'त्यो', 'कृपया', 'भन', 'भन्नुहोस्', 'बताऊ', 'बताउनुहोस्',
  'खोज', 'खोजिदेऊ', 'देखाऊ', 'देखाउनुहोस्', 'पढ', 'सुनाऊ', 'व्यवस्था', 'प्रावधान',
  'what', 'is', 'are', 'the', 'a', 'an', 'of', 'for', 'in', 'on', 'to', 'if', 'when',
  'someone', 'takes', 'give', 'happens', 'about', 'tell', 'me', 'find', 'show', 'law',
]);

const COLLOQUIAL_FUSE_BRIDGES: Array<[RegExp, string[]]> = [
  [/(?:घुस|घूस|कमिसन|bribe|bribery|kickback|corrupt|corruption)/iu, ['रिसवत', 'भ्रष्टाचार']],
  [/(?:नागरिकता|citizenship)/iu, ['वंशज', 'अङ्गीकृत', 'नागरिकता प्रमाणपत्र']],
  [/(?:नामसारी|दाखिल\s*खारेज|dakhil\s*kharej|namsari|mutation)/iu, ['दाखिल खारेज', 'नामसारी', 'हक हस्तान्तरण']],
  [/(?:कित्ताकाट|प्लटिङ|plotting|subdivision|fragmentation)/iu, ['कित्ताकाट', 'भूउपयोग', 'खण्डीकरण']],
  [/(?:मोही|तल्सिङ|कुत|mohi|talsing|tenancy)/iu, ['मोही', 'मोहियानी हक', 'तल्सिङ', 'कुत']],
  [/(?:गुठी|बिर्ता|उखडा|guthi|birta|ukhada|raikar)/iu, ['गुठी', 'बिर्ता', 'उखडा', 'रैकर']],
  [/(?:हदबन्दी|मुआब्जा|hadbandi|ceiling|compensation|acquisition)/iu, ['हदबन्दी', 'मुआब्जा', 'जग्गा प्राप्ति']],
  [/(?:ड्रोन|नक्सा|हालसाविक|drone|uav|map|halsabik)/iu, ['मानवरहित हवाई उपकरण', 'कित्तानापी', 'नक्सा', 'हालसाविक']],
  [/(?:अख्तियार|मुद्दा|पुनरावेदन|ciaa|appeal|lawsuit|prosecution)/iu, ['अख्तियार', 'अनुसन्धान', 'अभियोग', 'पुनरावेदन', 'हदम्याद']],
  [/(?:संविधान|मौलिक\s*हक|महाभियोग|constitution|fundamental\s*right|impeachment)/iu, ['मौलिक हक', 'संकटकालीन', 'महाभियोग', 'अविश्वासको प्रस्ताव']],
  [/(?:सजाय|दण्ड|कैद|जरिवाना|punishment|penalty|jail|fine|sentence)/iu, ['सजाय']],
  [/(?:हत्या|मारेमा|murder|homicide)/iu, ['कर्तव्य ज्यान']],
  [/(?:जमीन|जमिन|land)/iu, ['जग्गा', 'भूमि']],
  [/(?:नापी|नापजाँच|survey|measurement)/iu, ['नापजाँच']],
  [/(?:ठेक्का|सम्झौता|contract|agreement)/iu, ['करार']],
  [/(?:करणी|बलात्कार|rape|assault)/iu, ['जबर्जस्ती करणी']],
  [/(?:अंश|अंशबण्डा|inheritance|partition)/iu, ['अंशबण्डा']],
  [/(?:रोक्का|फुकुवा|freeze|release)/iu, ['रोक्का', 'फुकुवा']],
  [/(?:लालपुर्जा|पुर्जा|वितरण|बाँड्ने|purja|certificate|bitaaran|bitaran)/iu, ['जग्गाधनी प्रमाण पुर्जा', 'जग्गा उपलब्ध गराउने', 'दर्ता']],
  [/(?:अर्थ|परिभाषा|भनेको|भन्नाले|स्पष्टीकरण|meaning|definition|artha|bhaneko)/iu, ['परिभाषा', 'भन्नाले', 'स्पष्टीकरण']],
  [/(?:सुकुम्बासी|भूमिहीन|अव्यवस्थित|सुकुम्वासी|sukumbasi|bhumihin)/iu, ['भूमिहीन सुकुम्बासी', 'भूमिहीन दलित', 'अव्यवस्थित बसोबासी']],
];

function buildFuseSearchCandidates(rawQuery: string): {
  primaryQuery: string;
  bridgeTerms: string[];
} {
  const bridgeTerms: string[] = [];
  for (const [pattern, boosts] of COLLOQUIAL_FUSE_BRIDGES) {
    if (pattern.test(rawQuery)) {
      for (const b of boosts) {
        if (!bridgeTerms.includes(b)) bridgeTerms.push(b);
      }
    }
  }

  const stripCase = (tok: string): string => {
    if (!tok || tok.length <= 3) return tok;
    if (/(?:लाई|बाट|सँग|संग)$/.test(tok) && tok.length > 5 && tok[tok.length - 4] !== '\u094D') {
      return tok.slice(0, -3);
    }
    if (/(?:को|का|की|मा|ले)$/.test(tok) && tok.length > 4 && tok[tok.length - 3] !== '\u094D') {
      return tok.slice(0, -2);
    }
    return tok;
  };

  const contentTokens = normalizeSearchText(toAsciiDigits(rawQuery))
    .split(/\s+/)
    .map(t => stripCase(t.trim()))
    .filter(t => (t.length >= 2 || /^[0-9]+$/.test(t)) && !FUSE_FILLER_STOPWORDS.has(t));

  const combined = Array.from(new Set([...bridgeTerms, ...contentTokens])).slice(0, 10);
  const primaryQuery = combined.length > 0 ? combined.join(' ') : rawQuery.trim();
  return { primaryQuery, bridgeTerms };
}

function computeIntentRowBoost(
  entry: FuseRowEntry | undefined,
  analyzed: AnalyzedLegalQuery
): number {
  if (!entry) return 0;
  const { intent, subjectTokens, subjectPhrase, intentFocusKeywords } = analyzed;
  const subNorms = subjectTokens.map(t => foldNepaliPhonetic(normalizeSearchText(t))).filter(Boolean);
  const subPhraseNorm = foldNepaliPhonetic(normalizeSearchText(subjectPhrase));
  const titleNorm = foldNepaliPhonetic(normalizeSearchText(`${entry.titleName} ${entry.anusuchiTitle}`));
  const summaryFolded = foldNepaliPhonetic(entry.normSummary);
  const defsFolded = foldNepaliPhonetic(entry.definedTermsNorm);

  let boost = 0;

  if (intent === 'definition') {
    if (entry.isDefinitionSection) boost += 0.22;
    let matchedClauseComplete = false;
    let matchedClauseFound = false;
    if (entry.defClauses.length > 0 && subNorms.length > 0) {
      for (const dc of entry.defClauses) {
        const hitExact =
          (subPhraseNorm && dc.headFold === subPhraseNorm) ||
          subNorms.every(t => dc.headFold.includes(t));
        if (hitExact) {
          matchedClauseFound = true;
          if (dc.isComplete) matchedClauseComplete = true;
        }
      }
    }
    if (matchedClauseComplete) {
      boost += 0.48;
    } else if (matchedClauseFound) {
      boost -= 0.14;
    } else if (subPhraseNorm && defsFolded.includes(subPhraseNorm)) {
      boost += 0.26;
    } else if (subNorms.length > 0 && subNorms.every(t => defsFolded.includes(t))) {
      boost += 0.22;
    } else if (subNorms.some(t => defsFolded.includes(t))) {
      boost += 0.10;
    }
    if (!entry.isDefinitionSection && /(?:कागजात|दण्ड|सजाय|नापनक्सा|दर्ताको\s*निर्णय|अनुसूची)/.test(entry.titleName)) {
      boost -= 0.18;
    }
  } else if (intent === 'process_purja') {
    if (/(?:उपलब्ध\s*गरा|वितरण|पुर्जा|दर्ता|प्रक्रिया|नापनक्सा)/.test(`${entry.titleName} ${entry.summaryText}`)) {
      boost += 0.18;
    }
    if (/परिभाषा/.test(entry.titleName) && entry.isDefinitionSection) {
      boost -= 0.14;
    }
  } else if (intentFocusKeywords.length > 0) {
    let fHits = 0;
    for (const kw of intentFocusKeywords) {
      const fkw = foldNepaliPhonetic(normalizeSearchText(kw));
      if (fkw && (titleNorm.includes(fkw) || summaryFolded.includes(fkw))) {
        fHits += 1;
      }
    }
    if (fHits > 0) {
      boost += Math.min(0.20, fHits * 0.08);
    }
    if (/परिभाषा/.test(entry.titleName) && entry.isDefinitionSection) {
      boost -= 0.10;
    }
  }

  // Subject coverage bonus so target concept must be present in title/summary
  if (subNorms.length > 0) {
    const allInSummary = subNorms.every(t => summaryFolded.includes(t) || titleNorm.includes(t));
    if (allInSummary) boost += 0.08;
  }

  return boost;
}

/**
 * Hybrid Smart Search:
 * - Instant 0ms Fuse.js fuzzy index across all 10 columns + full dafa summary snippets
 * - Plus MiniLM-L12-v2 q4 cosine similarity from Web Worker when ready (handles indirect
 *   semantic Nepali & English queries like "घुस खाएमा के सजाय हुन्छ" -> "रिसवत लिने दिनेलाई सजाय")
 * - Plus Intent-Aware reranking (definition vs process/purja vs penalty vs limit vs authority)
 */
export async function querySemanticBrainHybrid(
  query: string,
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  topK = 5,
  cachedPdfSummaries?: StoredPdfSummaryRecord[],
  analyzedIntentOverride?: AnalyzedLegalQuery,
  options?: {
    precomputedBm25Hits?: NepaliBm25ScoredHit[];
  }
): Promise<HybridSemanticResult> {
  const clean = (query || '').trim();
  if (!clean || !rows || rows.length === 0) {
    return { bestRow: null, topHits: [], usedSemanticAi: false, fuseMatchedCount: 0 };
  }

  const analyzed = analyzedIntentOverride || analyzeLegalQueryIntent(clean);
  const semanticQuery = analyzed.transliteratedQuery || clean;

  const isScopedSubset =
    fullDatasetRowCount > 0 && rows.length < Math.floor(fullDatasetRowCount * 0.85);

  const { fuse, entries, entryByKey, rowByKey, workerItems, datasetKey, dafaSize } =
    ensureIndexesBuilt(
      rows,
      cachedDafaMap,
      cachedPdfSummaries,
      isScopedSubset || !workerPreloadDone
    );

  // Kick off background indexing silently ONLY for the full dataset (never overwrite full worker vectors with a folder slice!)
  if (
    !isScopedSubset &&
    workerPreloadDone &&
    workerInstance &&
    datasetKey &&
    workerIndexedDatasetKey !== datasetKey &&
    workerPostingDatasetKey !== datasetKey &&
    (dafaSize > 0 || deferredIndexTimerId === null)
  ) {
    postIndexItemsToWorker(workerInstance, datasetKey, workerItems);
  }

  // 1A. Ultra-fast <5ms deterministic multi-term & phrase coverage scan across ALL 10 columns + full offline summaries
  const { primaryQuery, bridgeTerms } = buildFuseSearchCandidates(semanticQuery);
  const normalizedContentTokens = normalizeSearchText(toAsciiDigits(semanticQuery))
    .split(/\s+/)
    .map(t => {
      const c = t.trim();
      if (/(?:लाई|बाट|सँग|संग)$/.test(c) && c.length > 5 && c[c.length - 4] !== '\u094D') {
        return c.slice(0, -3);
      }
      if (/(?:को|का|की|मा|ले)$/.test(c) && c.length > 4 && c[c.length - 3] !== '\u094D') {
        return c.slice(0, -2);
      }
      return c;
    })
    .filter(t => (t.length >= 2 || /^[0-9]+$/.test(t)) && !FUSE_FILLER_STOPWORDS.has(t));
  const normalizedBridgeSet = new Set(
    bridgeTerms.map(b => normalizeSearchText(toAsciiDigits(b))).filter(Boolean)
  );
  const allScanTerms = Array.from(
    new Set([...normalizedBridgeSet, ...normalizedContentTokens])
  ).slice(0, 12);
  const termMatchers = allScanTerms.map(tok => ({
    tok,
    isBridge: normalizedBridgeSet.has(tok),
    isNumeric: /^[0-9]+$/.test(tok),
    numRegex: /^[0-9]+$/.test(tok) ? new RegExp(`(?:^|\\s)${tok}(?:\\s|$)`) : null,
  }));
  const phraseBigrams: string[] = [];
  for (let i = 0; i + 1 < normalizedContentTokens.length && phraseBigrams.length < 4; i++) {
    phraseBigrams.push(`${normalizedContentTokens[i]} ${normalizedContentTokens[i + 1]}`);
  }

  const scoreMap = new Map<
    string,
    {
      key: string;
      row: LegalRow;
      fuseScore: number;
      bm25Score: number;
      matchedTerms: number;
      semanticScore: number;
    }
  >();

  // 1A-BM25. Morphological Stemmer + BM25 IDF + 3x Structural Heading + Intent Ranker (<4ms instant)
  const bm25Hits =
    options?.precomputedBm25Hits ??
    scoreNepaliBm25Query(
      getCachedNepaliBm25Index(rows, cachedDafaMap, cachedPdfSummaries),
      clean,
      {
        topK: Math.max(24, topK * 4),
        intentAnalysis: detectNepaliLegalIntent(clean),
      }
    );
  let totalFuseHits = bm25Hits.length;

  for (const bHit of bm25Hits) {
    const key = getCanonicalLegalRowKey(bHit.row);
    scoreMap.set(key, {
      key,
      row: bHit.row,
      fuseScore: 0,
      bm25Score: bHit.score,
      matchedTerms: bHit.matchedDistinctCount,
      semanticScore: 0,
    });
  }

  let topFastScore = 0;
  let fastCount = 0;
  if (termMatchers.length > 0) {
    const fastTop: Array<{ entry: FuseRowEntry; score: number; matched: number }> = [];
    let minFastIdx = 0;
    let minFastScore = -Infinity;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      let matchedContent = 0;
      let matchedBridges = 0;
      let weightedSum = 0;
      for (let t = 0; t < termMatchers.length; t++) {
        const m = termMatchers[t];
        const inMeta = m.numRegex ? m.numRegex.test(e.normMeta) : e.normMeta.includes(m.tok);
        const inSummary = !inMeta && !m.isNumeric && e.normSummary.includes(m.tok);
        if (inMeta || inSummary) {
          if (m.isBridge) {
            matchedBridges += 1;
            weightedSum += inMeta ? 1.25 : 0.95;
          } else {
            matchedContent += 1;
            weightedSum += inMeta ? (m.isNumeric ? 1.35 : 1.0) : 0.72;
          }
        }
      }
      const matchedDistinct = matchedContent + matchedBridges;
      if (matchedDistinct === 0) continue;

      let bigramBonus = 0;
      for (let b = 0; b < phraseBigrams.length; b++) {
        const bg = phraseBigrams[b];
        if (e.normMeta.includes(bg)) bigramBonus += 0.16;
        else if (e.normSummary.includes(bg)) bigramBonus += 0.12;
      }

      const effectiveDenom = Math.max(
        1,
        normalizedContentTokens.length + (matchedBridges > 0 ? 1 : 0)
      );
      const effectiveMatched = matchedContent + (matchedBridges > 0 ? 1 : 0);
      const coverageRatio = Math.min(1, effectiveMatched / effectiveDenom);
      const avgQuality = Math.min(1.2, weightedSum / effectiveDenom);
      const multiBridgeBonus = matchedBridges > 1 ? Math.min(0.14, (matchedBridges - 1) * 0.07) : 0;
      const primaryBonus = e.isLinking ? 0 : 0.05;
      const intentDelta = computeIntentRowBoost(e, analyzed);
      const baseScan = Math.min(
        1.05,
        coverageRatio * 0.54 +
          avgQuality * 0.24 +
          multiBridgeBonus +
          Math.min(0.24, bigramBonus) +
          primaryBonus
      );
      const scanScore = Math.max(0, baseScan + intentDelta);
      if (scanScore >= 0.24) {
        totalFuseHits += 1;
        if (fastTop.length < 30) {
          fastTop.push({ entry: e, score: scanScore, matched: matchedDistinct });
          if (fastTop.length === 30) {
            minFastIdx = 0;
            minFastScore = fastTop[0].score;
            for (let k = 1; k < fastTop.length; k++) {
              if (fastTop[k].score < minFastScore) {
                minFastScore = fastTop[k].score;
                minFastIdx = k;
              }
            }
          }
        } else if (scanScore > minFastScore) {
          fastTop[minFastIdx] = { entry: e, score: scanScore, matched: matchedDistinct };
          minFastIdx = 0;
          minFastScore = fastTop[0].score;
          for (let k = 1; k < fastTop.length; k++) {
            if (fastTop[k].score < minFastScore) {
              minFastScore = fastTop[k].score;
              minFastIdx = k;
            }
          }
        }
      }
    }

    fastTop.sort((a, b) => b.score - a.score);
    topFastScore = fastTop[0]?.score ?? 0;
    fastCount = fastTop.length;
    for (const item of fastTop) {
      const prev = scoreMap.get(item.entry.key);
      if (prev) {
        prev.fuseScore = item.score;
        prev.matchedTerms = Math.max(prev.matchedTerms, item.matched);
      } else {
        scoreMap.set(item.entry.key, {
          key: item.entry.key,
          row: item.entry.row,
          fuseScore: item.score,
          bm25Score: 0,
          matchedTerms: item.matched,
          semanticScore: 0,
        });
      }
    }
  }

  // 1B. Lean Fuse.js fuzzy rescue ONLY when exact/normalized scan lacks high-confidence coverage
  if ((fastCount < 2 || topFastScore < 0.70) && (bm25Hits[0]?.score ?? 0) < 0.75) {
    const fuzzyTerms = Array.from(
      new Set([
        ...bridgeTerms.slice(0, 2),
        ...primaryQuery
          .split(/\s+/)
          .filter(t => t.length >= 2)
          .slice(0, 2),
      ])
    ).slice(0, 3);

    for (const term of fuzzyTerms) {
      const res = fuse.search(term, { limit: Math.max(10, topK * 2) });
      totalFuseHits += res.length;
      const seenInTerm = new Set<string>();
      for (const item of res) {
        const key = item.item.key;
        if (seenInTerm.has(key)) continue;
        seenInTerm.add(key);
        const rawFuse = typeof item.score === 'number' ? Math.max(0, 1 - item.score) : 0.35;
        const boost = rawFuse * 0.22;
        const prev = scoreMap.get(key);
        if (!prev) {
          const primaryBonus = item.item.isLinking ? 0 : 0.04;
          scoreMap.set(key, {
            key,
            row: item.item.row,
            fuseScore: Math.min(0.75, rawFuse * 0.42 + primaryBonus),
            bm25Score: 0,
            matchedTerms: 1,
            semanticScore: 0,
          });
        } else {
          prev.fuseScore = Math.min(0.98, prev.fuseScore + boost * 0.4);
        }
      }
    }
  }

  // 2. Semantic cosine similarity search via Web Worker when ready (expand topK on scoped folder slices)
  const workerTopK = isScopedSubset ? Math.max(64, topK * 10) : Math.max(12, topK * 2);
  const semanticMatches = await runWorkerSemanticSearch(semanticQuery, workerTopK);
  const usedSemanticAi = semanticMatches.length > 0;

  for (const sm of semanticMatches) {
    const row = rowByKey.get(sm.id);
    if (!row) continue;
    const prev = scoreMap.get(sm.id);
    const primaryBonus = isLinkingCompendiumFolder(row.folder_id || row.folder_name || row.pdf_path)
      ? 0
      : 0.03;
    const boostedSem = sm.score + primaryBonus;
    if (prev) {
      prev.semanticScore = Math.max(prev.semanticScore, boostedSem);
    } else {
      scoreMap.set(sm.id, {
        key: sm.id,
        row,
        fuseScore: 0,
        bm25Score: 0,
        matchedTerms: 0,
        semanticScore: boostedSem,
      });
    }
  }

  const hits: HybridSemanticRowHit[] = Array.from(scoreMap.values())
    .map(entry => {
      const lexBonus = computeLexicalBoost(primaryQuery || semanticQuery, entry.row);
      const intentBoost = computeIntentRowBoost(entryByKey.get(entry.key), analyzed);
      const lexicalBest =
        entry.bm25Score > 0 && entry.fuseScore > 0
          ? entry.bm25Score * 0.52 + entry.fuseScore * 0.48 + 0.05
          : Math.max(entry.bm25Score, entry.fuseScore);

      const baseCombined =
        entry.semanticScore > 0 && lexicalBest > 0
          ? entry.semanticScore * 0.50 + lexicalBest * 0.50 + lexBonus * 0.18 + intentBoost * 0.42
          : entry.semanticScore > 0
          ? entry.semanticScore + lexBonus * 0.18 + intentBoost * 0.65
          : lexicalBest + lexBonus * 0.18 + (entry.fuseScore === 0 ? intentBoost * 0.35 : 0);

      const combined = Math.max(0, baseCombined);

      const source: HybridSemanticRowHit['source'] =
        entry.semanticScore > 0 && lexicalBest > 0
          ? 'hybrid'
          : entry.semanticScore > 0
          ? 'semantic'
          : 'fuse';

      return {
        row: entry.row,
        score: combined,
        source,
      };
    })
    .filter(h => h.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return {
    bestRow: hits[0]?.row || null,
    topHits: hits,
    usedSemanticAi,
    fuseMatchedCount: totalFuseHits,
  };
}
