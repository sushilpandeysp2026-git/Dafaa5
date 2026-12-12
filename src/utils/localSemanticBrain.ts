import Fuse from 'fuse.js';
import type { LegalRow, StoredDafaSummaryRecord } from '../types';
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
}

export function getCanonicalLegalRowKey(row: LegalRow): string {
  const sec = (getDisplaySectionId(row) || row.section_id || '').trim();
  const anu = (formatAnusuchiIdOnly(row.anusuchi_id) || row.anusuchi_id || '').trim();
  const pg = (row.title_page || row.anusuchi_print_page || '').trim();
  const title = (getDisplaySectionTitle(row) || row.title_name || '').trim().slice(0, 40);
  return `${row.folder_id || ''}__${row.subfolder_id || ''}__${row.pdf_path || row.pdf_name || ''}__${sec}__${anu}__${pg}__${title}`;
}

function pickPreferredSummaryText(
  row: LegalRow,
  dafaMap?: Map<string, StoredDafaSummaryRecord>,
  canonicalIdx?: ReturnType<typeof getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>>
): string {
  if (!dafaMap || dafaMap.size === 0) return '';
  const rec =
    (canonicalIdx ? findBestDafaRecordForRow(row, dafaMap, canonicalIdx) : undefined) ||
    dafaMap.get(buildDafaSummaryDocId(row));
  if (!rec) return '';
  return [
    rec.summaryNepali || '',
    rec.updafaSummary || '',
    ...(rec.keyObligations || []).slice(0, 2),
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 260)
    .trim();
}

// ---------- Singleton Worker & Index State ----------
let brainStatus: SemanticBrainStatus = 'idle';
const statusListeners = new Set<(status: SemanticBrainStatus) => void>();
let workerInstance: Worker | null = null;
let workerPreloadDone = false;
let workerIndexedDatasetKey = '';
let preloadTimerId: number | null = null;
let preloadStarted = false;

let lastFuseRowsRef: LegalRow[] | null = null;
let lastFuseDafaSize = -1;
let cachedFuseInstance: Fuse<FuseRowEntry> | null = null;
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
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>
): {
  fuse: Fuse<FuseRowEntry>;
  rowByKey: Map<string, LegalRow>;
  workerItems: WorkerLegalItem[];
  datasetKey: string;
} {
  const dafaSize = cachedDafaMap?.size ?? 0;
  if (
    cachedFuseInstance &&
    lastFuseRowsRef === rows &&
    lastFuseDafaSize === dafaSize
  ) {
    return {
      fuse: cachedFuseInstance,
      rowByKey: cachedRowByKey,
      workerItems: cachedWorkerItems,
      datasetKey: cachedDatasetKey,
    };
  }

  const canonicalIdx = cachedDafaMap
    ? getCachedCanonicalDafaLookupIndex<StoredDafaSummaryRecord>(cachedDafaMap)
    : undefined;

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
    const summaryText = pickPreferredSummaryText(r, cachedDafaMap, canonicalIdx);
    const isLinking = isLinkingCompendiumFolder(r.folder_id || r.folder_name || r.pdf_path);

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
      summaryText,
    });

    // Deduplicate Folder 10/11/12 mirrors in the embedding matrix while keeping primary folders first
    const lawKey = canonicalDedupDocKey(r.pdf_name || r.pdf_path) || canonicalPdfKey(r.pdf_path);
    const secNorm = normalizeSectionLookupKey(displaySecId || displayAnuId || displayTitle.slice(0, 24));
    const workerDedupKey = `${lawKey}__${secNorm}__${r.title_page || r.anusuchi_print_page || ''}`;

    if (!isLinking || !seenCanonicalForWorker.has(workerDedupKey)) {
      seenCanonicalForWorker.add(workerDedupKey);
      const compactDocName = (r.pdf_name || '').replace(/\.pdf$/gi, '').replace(/\([^)]*\)/g, '').trim();
      const semanticLine = [
        compactDocName,
        r.folder_name || '',
        r.subfolder_name || '',
        displaySecId || displayAnuId,
        displayTitle,
        displayAnuTitle,
        summaryText.slice(0, 160),
      ]
        .filter(Boolean)
        .join(' | ');

      workerItems.push({
        id: rowKey,
        text: semanticLine,
      });
    }
  }

  const fuse = new Fuse(entries, {
    includeScore: true,
    ignoreLocation: true,
    threshold: 0.44,
    minMatchCharLength: 2,
    keys: [
      { name: 'titleName', weight: 0.32 },
      { name: 'pdfName', weight: 0.24 },
      { name: 'anusuchiTitle', weight: 0.18 },
      { name: 'summaryText', weight: 0.14 },
      { name: 'idText', weight: 0.06 },
      { name: 'folderName', weight: 0.03 },
      { name: 'subfolderName', weight: 0.03 },
    ],
  });

  const nextDatasetKey = `minilm_q4_v1__rows_${rows.length}__items_${workerItems.length}__dafa_${dafaSize > 0 ? 1 : 0}`;
  lastFuseRowsRef = rows;
  lastFuseDafaSize = dafaSize;
  cachedFuseInstance = fuse;
  cachedRowByKey = nextRowByKey;
  cachedWorkerItems = workerItems;
  cachedDatasetKey = nextDatasetKey;

  return {
    fuse,
    rowByKey: nextRowByKey,
    workerItems,
    datasetKey: nextDatasetKey,
  };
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
          emitStatus('indexing');
          const payload: AiWorkerInMessage = {
            type: 'INDEX_ITEMS',
            datasetKey: cachedDatasetKey,
            items: cachedWorkerItems,
          };
          worker.postMessage(payload);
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
 * Keeps the Web Worker semantic index synced with the loaded dataset once the background
 * model preload has finished cleanly.
 */
export function syncRowsWithSemanticBrain(
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>
): void {
  if (!rows || rows.length === 0) return;
  const { workerItems, datasetKey } = ensureIndexesBuilt(rows, cachedDafaMap);
  if (!workerPreloadDone || !workerInstance) return;
  if (workerIndexedDatasetKey === datasetKey) return;

  emitStatus('indexing');
  const payload: AiWorkerInMessage = {
    type: 'INDEX_ITEMS',
    datasetKey,
    items: workerItems,
  };
  workerInstance.postMessage(payload);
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
    .filter(t => t.length >= 2 && !FUSE_FILLER_STOPWORDS.has(t));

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
  topK = 5
): Promise<HybridSemanticResult> {
  const clean = (query || '').trim();
  if (!clean || !rows || rows.length === 0) {
    return { bestRow: null, topHits: [], usedSemanticAi: false, fuseMatchedCount: 0 };
  }

  const { fuse, rowByKey, workerItems, datasetKey } = ensureIndexesBuilt(rows, cachedDafaMap);

  // Kick off background indexing silently if model already preloaded but dataset key updated
  if (workerPreloadDone && workerInstance && workerIndexedDatasetKey !== datasetKey) {
    const payload: AiWorkerInMessage = {
      type: 'INDEX_ITEMS',
      datasetKey,
      items: workerItems,
    };
    workerInstance.postMessage(payload);
  }

  // 1. Instant 0ms Fuse.js multi-token fuzzy search across Folder/Subfolder/PDF/ID/Title/अनुसूची + Summary
  const { primaryQuery, bridgeTerms } = buildFuseSearchCandidates(clean);
  const queryTerms = Array.from(
    new Set([
      ...bridgeTerms,
      ...primaryQuery.split(/\s+/).filter(t => t.length >= 2),
    ])
  ).slice(0, 5);

  const scoreMap = new Map<
    string,
    { row: LegalRow; fuseScore: number; matchedTerms: number; semanticScore: number }
  >();

  const searchBatch: Array<{ term: string; weight: number }> = queryTerms.map((term, idx) => ({
    term,
    weight: bridgeTerms.includes(term) ? (idx === 0 ? 1.15 : 0.95) : 0.85,
  }));
  if (primaryQuery && !queryTerms.includes(primaryQuery)) {
    searchBatch.unshift({ term: primaryQuery, weight: 1.0 });
  }

  let totalFuseHits = 0;
  for (const { term, weight } of searchBatch) {
    const res = fuse.search(term, { limit: Math.max(12, topK * 3) });
    totalFuseHits += res.length;
    const seenInTerm = new Set<string>();
    for (const item of res) {
      const key = item.item.key;
      if (seenInTerm.has(key)) continue;
      seenInTerm.add(key);
      const rawFuse = typeof item.score === 'number' ? Math.max(0, 1 - item.score) : 0.4;
      const contrib = rawFuse * weight;
      const prev = scoreMap.get(key);
      if (!prev) {
        const primaryBonus = item.item.isLinking ? 0 : 0.06;
        scoreMap.set(key, {
          row: item.item.row,
          fuseScore: Math.min(0.98, contrib * 0.65 + primaryBonus),
          matchedTerms: 1,
          semanticScore: 0,
        });
      } else {
        prev.matchedTerms += 1;
        prev.fuseScore = Math.min(0.98, prev.fuseScore + contrib * 0.35);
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
