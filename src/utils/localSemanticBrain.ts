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
): string {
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

  const rec =
    dafaMap && dafaMap.size > 0
      ? (canonicalIdx ? findBestDafaRecordForRow(row, dafaMap, canonicalIdx) : undefined) ||
        dafaMap.get(buildDafaSummaryDocId(row))
      : undefined;

  if (!rec) {
    if (inlineSummary) return inlineSummary.replace(/\s+/g, ' ').trim().slice(0, 950);
    if (pdfOverviewByDocKey && pdfOverviewByDocKey.size > 0) {
      const docKey = canonicalDedupDocKey(row.pdf_name || row.pdf_path);
      if (docKey) return pdfOverviewByDocKey.get(docKey) || '';
    }
    return '';
  }

  const updafaDetails = Array.isArray(rec.updafaItems)
    ? rec.updafaItems
        .slice(0, 6)
        .map(u => {
          const obs = Array.isArray(u.obligations) ? u.obligations.slice(0, 2).join(' ') : '';
          return [u.label || '', u.title || '', u.summaryNepali || '', obs]
            .filter(Boolean)
            .join(' ');
        })
        .filter(Boolean)
        .join(' | ')
    : '';

  return [
    inlineSummary,
    rec.summaryNepali || '',
    updafaDetails || rec.updafaSummary || '',
    ...(rec.keyObligations || []).slice(0, 3),
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 950);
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

let lastFuseRowsRef: LegalRow[] | null = null;
let lastFuseDafaSize = -1;
let lastFusePdfSummarySize = -1;
let cachedFuseInstance: Fuse<FuseRowEntry> | null = null;
let cachedEntries: FuseRowEntry[] = [];
let cachedRowByKey = new Map<string, LegalRow>();
let cachedWorkerItems: WorkerLegalItem[] = [];
let cachedDatasetKey = '';

interface PendingSearchWaiter {
  resolve: (matches: Array<{ id: string; score: number }>) => void;
  timer: number;
}
const pendingSearches = new Map<string, PendingSearchWaiter>();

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

function ensureIndexesBuilt(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): {
  fuse: Fuse<FuseRowEntry>;
  entries: FuseRowEntry[];
  rowByKey: Map<string, LegalRow>;
  workerItems: WorkerLegalItem[];
  datasetKey: string;
  dafaSize: number;
} {
  const dafaSize = cachedDafaMap?.size ?? 0;
  const pdfSummarySize = cachedPdfSummaries?.length ?? 0;
  if (
    cachedFuseInstance &&
    lastFuseRowsRef === rows &&
    lastFuseDafaSize === dafaSize &&
    lastFusePdfSummarySize === pdfSummarySize
  ) {
    return {
      fuse: cachedFuseInstance,
      entries: cachedEntries,
      rowByKey: cachedRowByKey,
      workerItems: cachedWorkerItems,
      datasetKey: cachedDatasetKey,
      dafaSize,
    };
  }

  const canonicalIdx = cachedDafaMap
    ? getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(cachedDafaMap)
    : undefined;
  const pdfOverviewByDocKey = buildPdfSummaryOverviewIndex(cachedPdfSummaries);

  const entries: FuseRowEntry[] = [];
  const nextRowByKey = new Map<string, LegalRow>();
  const workerItems: WorkerLegalItem[] = [];
  const seenCanonicalForWorker = new Set<string>();

  for (const r of rows) {
    const rowKey = getCanonicalLegalRowKey(r);
    if (!nextRowByKey.has(rowKey)) {
      nextRowByKey.set(rowKey, r);
    }

    const displaySecId = getDisplaySectionId(r) || r.section_id || '';
    const displayAnuId = formatAnusuchiIdOnly(r.anusuchi_id) || r.anusuchi_id || '';
    const displayTitle = getDisplaySectionTitle(r) || r.title_name || '';
    const displayAnuTitle = formatAnusuchiTitleClean(r.anusuchi_title) || r.anusuchi_title || '';
    const summaryText = pickPreferredSummaryText(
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
    const normSummary = normalizeSearchText(toAsciiDigits(summaryText));

    entries.push({
      key: rowKey,
      row: r,
      isLinking,
      folderName: r.folder_name || '',
      subfolderName: r.subfolder_name || '',
      pdfName: r.pdf_name || '',
      idText: `${displaySecId} ${displayAnuId}`.trim(),
      titleName: displayTitle,
      anusuchiTitle: displayAnuTitle,
      summaryText: summaryText.slice(0, 180),
      normMeta,
      normSummary,
    });

    // Deduplicate Folder 10/11/12 mirrors in the embedding matrix while keeping primary folders first
    const lawKey = canonicalDedupDocKey(r.pdf_name || r.pdf_path) || canonicalPdfKey(r.pdf_path);
    const secNorm = normalizeSectionLookupKey(displaySecId || displayAnuId || displayTitle.slice(0, 24));
    const workerDedupKey = `${lawKey}__${secNorm}__${r.title_page || r.anusuchi_print_page || ''}`;

    if (!isLinking || !seenCanonicalForWorker.has(workerDedupKey)) {
      seenCanonicalForWorker.add(workerDedupKey);
      const compactDocName = (r.pdf_name || '').replace(/\.pdf$/gi, '').replace(/\([^)]*\)/g, '').trim();
      const idLabel = [displaySecId, displayAnuId].filter(Boolean).join(' ');
      // Enriched searchText: Folder Name + Subfolder Name + PDF Name + ID + Title Name + अनुसूची Title + Offline Summary
      const searchText = [
        r.folder_name || '',
        r.subfolder_name || '',
        compactDocName,
        idLabel,
        displayTitle,
        displayAnuTitle,
        summaryText.slice(0, 520),
      ]
        .filter(Boolean)
        .join(' | ');

      workerItems.push({
        id: rowKey,
        searchText,
      });
    }
  }

  const fuse = new Fuse(entries, {
    includeScore: true,
    ignoreLocation: false,
    location: 0,
    distance: 140,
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

  const contentHash = computeDatasetContentHash(workerItems);
  const nextDatasetKey = `minilm_q4_v2_${contentHash}_n${workerItems.length}`;
  lastFuseRowsRef = rows;
  lastFuseDafaSize = dafaSize;
  lastFusePdfSummarySize = pdfSummarySize;
  cachedFuseInstance = fuse;
  cachedEntries = entries;
  cachedRowByKey = nextRowByKey;
  cachedWorkerItems = workerItems;
  cachedDatasetKey = nextDatasetKey;

  return {
    fuse,
    entries,
    rowByKey: nextRowByKey,
    workerItems,
    datasetKey: nextDatasetKey,
    dafaSize,
  };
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
        emitStatus('unavailable');
        return;
      }

      if (msg.type === 'INDEX_COMPLETE') {
        workerIndexedDatasetKey = msg.datasetKey;
        if (workerPostingDatasetKey === msg.datasetKey) {
          workerPostingDatasetKey = '';
        }
        emitStatus('ready');
        return;
      }

      if (msg.type === 'SEARCH_RESULT' || msg.type === 'SEARCH_ERROR') {
        const waiter = pendingSearches.get(msg.requestId);
        if (waiter) {
          window.clearTimeout(waiter.timer);
          pendingSearches.delete(msg.requestId);
          waiter.resolve(msg.type === 'SEARCH_RESULT' ? msg.matches : []);
        }
      }
    };

    worker.onerror = () => {
      emitStatus('unavailable');
      for (const [reqId, waiter] of pendingSearches.entries()) {
        window.clearTimeout(waiter.timer);
        waiter.resolve([]);
        pendingSearches.delete(reqId);
      }
    };

    workerInstance = worker;
    return worker;
  } catch {
    emitStatus('unavailable');
    return null;
  }
}

export function triggerAiPreloadNow(): void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return;
  if (preloadStarted && workerInstance) return;
  preloadStarted = true;
  const worker = getOrCreateWorker();
  if (!worker) return;
  if (brainStatus === 'idle') {
    emitStatus('preloading');
  }
  const msg: AiWorkerInMessage = { type: 'PRELOAD' };
  worker.postMessage(msg);
}

/**
 * Triggers the silent background AI brain PRELOAD 3 seconds after initial page load
 * with zero popups or UI blocking.
 */
export function scheduleSilentAiPreload(delayMs = 3000): () => void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return () => {};
  }
  if (preloadStarted) {
    return () => {};
  }
  if (preloadTimerId !== null) {
    window.clearTimeout(preloadTimerId);
  }
  preloadTimerId = window.setTimeout(() => {
    preloadTimerId = null;
    triggerAiPreloadNow();
  }, Math.max(500, delayMs));

  return () => {
    if (preloadTimerId !== null) {
      window.clearTimeout(preloadTimerId);
      preloadTimerId = null;
    }
  };
}

/**
 * Keeps the Web Worker semantic index synced with the loaded dataset + offline summaries
 * once the background model preload has finished cleanly.
 */
export function syncRowsWithSemanticBrain(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): void {
  if (!rows || rows.length === 0) return;
  const { workerItems, datasetKey, dafaSize } = ensureIndexesBuilt(
    rows,
    cachedDafaMap,
    cachedPdfSummaries
  );
  if (!workerPreloadDone || !workerInstance) return;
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
  timeoutMs = 1800
): Promise<Array<{ id: string; score: number }>> {
  if (typeof window === 'undefined' || !workerInstance || !workerPreloadDone) {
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
  [/(?:सजाय|दण्ड|कैद|जरिवाना|punishment|penalty|jail|fine|sentence)/iu, ['सजाय']],
  [/(?:हत्या|मारेमा|murder|homicide)/iu, ['कर्तव्य ज्यान']],
  [/(?:जमीन|जमिन|land)/iu, ['जग्गा', 'भूमि']],
  [/(?:नापी|नापजाँच|survey|measurement)/iu, ['नापजाँच']],
  [/(?:ठेक्का|सम्झौता|contract|agreement)/iu, ['करार']],
  [/(?:करणी|बलात्कार|rape|assault)/iu, ['जबर्जस्ती करणी']],
  [/(?:अंश|अंशबण्डा|inheritance|partition)/iu, ['अंशबण्डा']],
  [/(?:रोक्का|फुकुवा|freeze|release)/iu, ['रोक्का', 'फुकुवा']],
  [/(?:लालपुर्जा|पुर्जा|purja|certificate)/iu, ['जग्गाधनी प्रमाण पुर्जा']],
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

  const contentTokens = normalizeSearchText(toAsciiDigits(rawQuery))
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => (t.length >= 2 || /^[0-9]+$/.test(t)) && !FUSE_FILLER_STOPWORDS.has(t));

  const combined = Array.from(new Set([...bridgeTerms, ...contentTokens])).slice(0, 6);
  const primaryQuery = combined.length > 0 ? combined.join(' ') : rawQuery.trim();
  return { primaryQuery, bridgeTerms };
}

/**
 * Hybrid Smart Search:
 * - Instant 0ms Fuse.js fuzzy index across all 10 columns + dafa summary snippets
 * - Plus MiniLM-L12-v2 q4 cosine similarity from Web Worker when ready (handles indirect
 *   semantic Nepali & English queries like "घुस खाएमा के सजाय हुन्छ" -> "रिसवत लिने दिनेलाई सजाय")
 */
export async function querySemanticBrainHybrid(
  query: string,
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>,
  topK = 5,
  cachedPdfSummaries?: StoredPdfSummaryRecord[]
): Promise<HybridSemanticResult> {
  const clean = (query || '').trim();
  if (!clean || !rows || rows.length === 0) {
    return { bestRow: null, topHits: [], usedSemanticAi: false, fuseMatchedCount: 0 };
  }

  const { fuse, entries, rowByKey, workerItems, datasetKey, dafaSize } = ensureIndexesBuilt(
    rows,
    cachedDafaMap,
    cachedPdfSummaries
  );

  // Kick off background indexing silently if model already preloaded and not yet indexed/in-flight
  if (
    workerPreloadDone &&
    workerInstance &&
    workerIndexedDatasetKey !== datasetKey &&
    workerPostingDatasetKey !== datasetKey &&
    (dafaSize > 0 || deferredIndexTimerId === null)
  ) {
    postIndexItemsToWorker(workerInstance, datasetKey, workerItems);
  }

  // 1A. Ultra-fast <5ms deterministic multi-term & phrase coverage scan across ALL 10 columns + full offline summaries
  const { primaryQuery, bridgeTerms } = buildFuseSearchCandidates(clean);
  const normalizedContentTokens = normalizeSearchText(toAsciiDigits(clean))
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => (t.length >= 2 || /^[0-9]+$/.test(t)) && !FUSE_FILLER_STOPWORDS.has(t));
  const normalizedBridgeTerms = bridgeTerms
    .map(b => normalizeSearchText(toAsciiDigits(b)))
    .filter(Boolean);
  const allScanTerms = Array.from(
    new Set([...normalizedBridgeTerms, ...normalizedContentTokens])
  ).slice(0, 8);
  const termMatchers = allScanTerms.map((tok, t) => ({
    tok,
    isBridge: t < normalizedBridgeTerms.length,
    isNumeric: /^[0-9]+$/.test(tok),
    numRegex: /^[0-9]+$/.test(tok) ? new RegExp(`(?:^|\\s)${tok}(?:\\s|$)`) : null,
  }));
  const phraseBigrams: string[] = [];
  for (let i = 0; i + 1 < normalizedContentTokens.length && phraseBigrams.length < 4; i++) {
    phraseBigrams.push(`${normalizedContentTokens[i]} ${normalizedContentTokens[i + 1]}`);
  }

  const scoreMap = new Map<
    string,
    { row: LegalRow; fuseScore: number; matchedTerms: number; semanticScore: number }
  >();

  let totalFuseHits = 0;
  let topFastScore = 0;
  let fastCount = 0;
  if (termMatchers.length > 0) {
    const fastTop: Array<{ entry: FuseRowEntry; score: number; matched: number }> = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      let matchedDistinct = 0;
      let weightedSum = 0;
      for (let t = 0; t < termMatchers.length; t++) {
        const m = termMatchers[t];
        const inMeta = m.numRegex ? m.numRegex.test(e.normMeta) : e.normMeta.includes(m.tok);
        const inSummary = !inMeta && !m.isNumeric && e.normSummary.includes(m.tok);
        if (inMeta || inSummary) {
          matchedDistinct += 1;
          weightedSum += inMeta ? (m.isBridge ? 1.25 : m.isNumeric ? 1.35 : 1.0) : m.isBridge ? 0.95 : 0.72;
        }
      }
      if (matchedDistinct === 0) continue;

      let bigramBonus = 0;
      for (let b = 0; b < phraseBigrams.length; b++) {
        const bg = phraseBigrams[b];
        if (e.normMeta.includes(bg)) bigramBonus += 0.16;
        else if (e.normSummary.includes(bg)) bigramBonus += 0.12;
      }

      const coverageRatio = matchedDistinct / termMatchers.length;
      const avgQuality = weightedSum / termMatchers.length;
      const primaryBonus = e.isLinking ? 0 : 0.05;
      const scanScore = Math.min(
        0.98,
        coverageRatio * 0.56 + avgQuality * 0.28 + Math.min(0.24, bigramBonus) + primaryBonus
      );
      if (scanScore >= 0.24) {
        totalFuseHits += 1;
        if (fastTop.length < 24 || scanScore > fastTop[fastTop.length - 1].score) {
          fastTop.push({ entry: e, score: scanScore, matched: matchedDistinct });
          fastTop.sort((a, b) => b.score - a.score);
          if (fastTop.length > 24) fastTop.length = 24;
        }
      }
    }

    topFastScore = fastTop[0]?.score ?? 0;
    fastCount = fastTop.length;
    for (const item of fastTop) {
      scoreMap.set(item.entry.key, {
        row: item.entry.row,
        fuseScore: item.score,
        matchedTerms: item.matched,
        semanticScore: 0,
      });
    }
  }

  // 1B. Lean Fuse.js fuzzy rescue ONLY when exact/normalized scan lacks high-confidence coverage
  if (fastCount < 2 || topFastScore < 0.70) {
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
            row: item.item.row,
            fuseScore: Math.min(0.75, rawFuse * 0.42 + primaryBonus),
            matchedTerms: 1,
            semanticScore: 0,
          });
        } else {
          prev.fuseScore = Math.min(0.98, prev.fuseScore + boost * 0.4);
        }
      }
    }
  }

  // 2. Semantic cosine similarity search via Web Worker when ready
  const semanticMatches = await runWorkerSemanticSearch(clean, Math.max(10, topK * 2));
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
        row,
        fuseScore: 0,
        matchedTerms: 0,
        semanticScore: boostedSem,
      });
    }
  }

  const hits: HybridSemanticRowHit[] = Array.from(scoreMap.values())
    .map(entry => {
      const lexBonus = computeLexicalBoost(primaryQuery || clean, entry.row);
      const combined =
        entry.semanticScore > 0 && entry.fuseScore > 0
          ? entry.semanticScore * 0.65 + entry.fuseScore * 0.35 + lexBonus * 0.25
          : entry.semanticScore > 0
          ? entry.semanticScore + lexBonus * 0.25
          : entry.fuseScore + lexBonus * 0.25;

      const source: HybridSemanticRowHit['source'] =
        entry.semanticScore > 0 && entry.fuseScore > 0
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
