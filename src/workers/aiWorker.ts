import { pipeline, env } from '@huggingface/transformers';

// Always stream quantized ONNX weights from Hugging Face CDN & cache in browser Cache Storage
// (never store large binary model weights in Git LFS or Vercel bundle)
env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const EMBED_IDB_NAME = 'nepal_legal_semantic_vectors_v1';
const EMBED_IDB_STORE = 'vectors';

export interface WorkerLegalItem {
  id: string;
  text: string;
}

export type AiWorkerInMessage =
  | { type: 'PRELOAD' }
  | { type: 'INDEX_ITEMS'; datasetKey: string; items: WorkerLegalItem[] }
  | { type: 'SEMANTIC_SEARCH'; requestId: string; query: string; topK?: number };

export type AiWorkerOutMessage =
  | { type: 'PRELOAD_COMPLETE' }
  | { type: 'PRELOAD_ERROR'; error: string }
  | { type: 'INDEX_PROGRESS'; indexed: number; total: number }
  | { type: 'INDEX_COMPLETE'; datasetKey: string; count: number; fromCache: boolean }
  | { type: 'SEARCH_RESULT'; requestId: string; matches: Array<{ id: string; score: number }> }
  | { type: 'SEARCH_ERROR'; requestId: string; error: string };

let extractorPromise: Promise<any> | null = null;
let loadedExtractor: any = null;

// Active in-memory vector matrix (L2-normalized embeddings packed contiguously for fast dot product)
let activeDatasetKey = '';
let indexedIds: string[] = [];
let embeddingDim = 0;
let packedVectors: Float32Array | null = null;
let currentIndexingToken = 0;
let pendingSearchPriority = 0;

function postOut(msg: AiWorkerOutMessage) {
  (self as unknown as Worker).postMessage(msg);
}

async function getOrCreateExtractor(): Promise<any> {
  if (loadedExtractor) return loadedExtractor;
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q4',
    })
      .then(ext => {
        loadedExtractor = ext;
        return ext;
      })
      .catch(err => {
        extractorPromise = null;
        throw err;
      });
  }
  return extractorPromise;
}

function normalizeVectorInPlace(vec: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 1;
  for (let i = 0; i < vec.length; i++) {
    vec[i] *= inv;
  }
  return vec;
}

async function embedTexts(extractor: any, texts: string[]): Promise<{ dims: number; vectors: Float32Array[] }> {
  const out = await extractor(texts, { pooling: 'mean', normalize: true });
  const dimsArr: number[] = Array.isArray(out?.dims) ? out.dims : [];
  const data = out?.data as Float32Array | number[] | undefined;
  if (!data || dimsArr.length === 0) {
    return { dims: 0, vectors: [] };
  }
  const dim = dimsArr[dimsArr.length - 1] || 384;
  const count = texts.length;
  const vectors: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    const start = i * dim;
    const slice = new Float32Array(dim);
    for (let j = 0; j < dim; j++) {
      slice[j] = Number(data[start + j] || 0);
    }
    normalizeVectorInPlace(slice);
    vectors.push(slice);
  }
  return { dims: dim, vectors };
}

function openVectorDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(EMBED_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(EMBED_IDB_STORE)) {
          db.createObjectStore(EMBED_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

interface StoredVectorPayload {
  datasetKey: string;
  ids: string[];
  dim: number;
  buffer: ArrayBuffer;
}

async function loadVectorsFromIdb(datasetKey: string): Promise<StoredVectorPayload | null> {
  const db = await openVectorDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(EMBED_IDB_STORE, 'readonly');
      const store = tx.objectStore(EMBED_IDB_STORE);
      const req = store.get('latest_dataset_vectors');
      req.onsuccess = () => {
        const val = req.result as StoredVectorPayload | undefined;
        try {
          db.close();
        } catch {
          // ignore
        }
        if (val && val.datasetKey === datasetKey && val.dim > 0 && Array.isArray(val.ids) && val.buffer) {
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

async function saveVectorsToIdb(payload: StoredVectorPayload): Promise<void> {
  const db = await openVectorDb();
  if (!db) return;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(EMBED_IDB_STORE, 'readwrite');
      const store = tx.objectStore(EMBED_IDB_STORE);
      store.put(payload, 'latest_dataset_vectors');
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      };
      tx.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      };
    } catch {
      resolve();
    }
  });
}

async function handleIndexItems(datasetKey: string, items: WorkerLegalItem[]) {
  if (!datasetKey || items.length === 0) return;
  if (activeDatasetKey === datasetKey && packedVectors && indexedIds.length === items.length) {
    postOut({ type: 'INDEX_COMPLETE', datasetKey, count: indexedIds.length, fromCache: true });
    return;
  }

  const myToken = ++currentIndexingToken;

  // Fast check: restore cached normalized Float32 matrix from IndexedDB (~30ms)
  const cached = await loadVectorsFromIdb(datasetKey);
  if (myToken !== currentIndexingToken) return;
  if (cached && cached.ids.length === items.length) {
    activeDatasetKey = datasetKey;
    indexedIds = cached.ids;
    embeddingDim = cached.dim;
    packedVectors = new Float32Array(cached.buffer);
    postOut({ type: 'INDEX_COMPLETE', datasetKey, count: indexedIds.length, fromCache: true });
    return;
  }

  const extractor = await getOrCreateExtractor();
  if (myToken !== currentIndexingToken) return;

  const total = items.length;
  const BATCH_SIZE = 16;
  const nextIds: string[] = [];
  let matrix: Float32Array | null = null;
  let dim = 0;

  for (let start = 0; start < total; start += BATCH_SIZE) {
    if (myToken !== currentIndexingToken) return;

    // Yield while a live semantic voice search is executing so user voice queries run immediately
    while (pendingSearchPriority > 0) {
      await new Promise(r => setTimeout(r, 25));
      if (myToken !== currentIndexingToken) return;
    }

    const batch = items.slice(start, start + BATCH_SIZE);
    const { dims, vectors } = await embedTexts(
      extractor,
      batch.map(b => b.text)
    );
    if (myToken !== currentIndexingToken) return;
    if (!dims || vectors.length === 0) continue;

    if (!matrix) {
      dim = dims;
      matrix = new Float32Array(total * dim);
    }

    for (let j = 0; j < vectors.length; j++) {
      const globalIdx = nextIds.length;
      matrix.set(vectors[j], globalIdx * dim);
      nextIds.push(batch[j].id);
    }

    // Publish partial progress cleanly so search works immediately even before 100% completion
    activeDatasetKey = datasetKey;
    indexedIds = nextIds;
    embeddingDim = dim;
    packedVectors = matrix;

    if (start === 0 || (start + BATCH_SIZE) % 160 === 0 || start + BATCH_SIZE >= total) {
      postOut({ type: 'INDEX_PROGRESS', indexed: nextIds.length, total });
    }

    // Brief yield between small batches keeps worker responsive to incoming SEMANTIC_SEARCH messages
    await new Promise(r => setTimeout(r, 12));
  }

  if (myToken !== currentIndexingToken || !matrix || dim <= 0) return;

  const finalSlice = nextIds.length === total ? matrix : matrix.slice(0, nextIds.length * dim);
  activeDatasetKey = datasetKey;
  indexedIds = nextIds;
  embeddingDim = dim;
  packedVectors = finalSlice;

  const clonedBuffer = new ArrayBuffer(finalSlice.byteLength);
  new Uint8Array(clonedBuffer).set(
    new Uint8Array(finalSlice.buffer, finalSlice.byteOffset, finalSlice.byteLength)
  );

  await saveVectorsToIdb({
    datasetKey,
    ids: nextIds,
    dim,
    buffer: clonedBuffer,
  });

  postOut({ type: 'INDEX_COMPLETE', datasetKey, count: nextIds.length, fromCache: false });
}

async function handleSemanticSearch(requestId: string, query: string, topK = 6) {
  pendingSearchPriority += 1;
  try {
    const clean = (query || '').trim();
    if (!clean || !packedVectors || !embeddingDim || indexedIds.length === 0) {
      postOut({ type: 'SEARCH_RESULT', requestId, matches: [] });
      return;
    }

    const extractor = await getOrCreateExtractor();
    const { dims, vectors } = await embedTexts(extractor, [clean]);
    if (!dims || vectors.length === 0 || dims !== embeddingDim) {
      postOut({ type: 'SEARCH_RESULT', requestId, matches: [] });
      return;
    }

    const qVec = vectors[0];
    const count = indexedIds.length;
    const dim = embeddingDim;
    const mat = packedVectors;

    // Maintain a compact sorted top-K buffer without allocating thousands of temporary objects
    const limit = Math.max(1, Math.min(20, topK));
    const topMatches: Array<{ idx: number; score: number }> = [];

    for (let i = 0; i < count; i++) {
      const offset = i * dim;
      let dot = 0;
      for (let d = 0; d < dim; d++) {
        dot += qVec[d] * mat[offset + d];
      }
      if (topMatches.length < limit || dot > topMatches[topMatches.length - 1].score) {
        topMatches.push({ idx: i, score: dot });
        topMatches.sort((a, b) => b.score - a.score);
        if (topMatches.length > limit) topMatches.length = limit;
      }
    }

    postOut({
      type: 'SEARCH_RESULT',
      requestId,
      matches: topMatches.map(m => ({
        id: indexedIds[m.idx],
        score: m.score,
      })),
    });
  } catch (err: any) {
    postOut({
      type: 'SEARCH_ERROR',
      requestId,
      error: err?.message || 'Semantic search failed',
    });
  } finally {
    pendingSearchPriority = Math.max(0, pendingSearchPriority - 1);
  }
}

self.addEventListener('message', (event: MessageEvent<AiWorkerInMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'PRELOAD') {
    void getOrCreateExtractor()
      .then(() => {
        postOut({ type: 'PRELOAD_COMPLETE' });
      })
      .catch((err: any) => {
        postOut({
          type: 'PRELOAD_ERROR',
          error: err?.message || 'Model preload failed',
        });
      });
    return;
  }

  if (msg.type === 'INDEX_ITEMS') {
    void handleIndexItems(msg.datasetKey, msg.items).catch(() => {
      // non-fatal background indexing error
    });
    return;
  }

  if (msg.type === 'SEMANTIC_SEARCH') {
    void handleSemanticSearch(msg.requestId, msg.query, msg.topK);
  }
});
