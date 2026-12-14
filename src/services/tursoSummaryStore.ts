import { getActiveAuthUser } from '../utils/googleAuthSession';
import type {
  ApprovedRepoDocumentEntry,
  DafaSummaryItem,
  DocumentSummary,
  LegalRow,
  PdfSummaryLanguage,
  PdfSummaryMode,
  PdfSummaryResult,
  PdfUpdafaInventoryRecord,
  SabdakoshDataset,
  SabdakoshEntry,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { canonicalPdfKey } from '../utils/urlUtils';
import {
  idbGet,
  idbSet,
  type CachedCollectionPayload,
} from '../utils/indexedDbCache';
import { safeFetchJson } from '../utils/safeFetchJson';
import {
  buildDafaSummaryDocId,
  buildPdfSummaryDocId,
} from '../utils/summaryDocIds';
import { hydrateSabdakoshEntries } from '../utils/sabdakoshSearch';

export interface ClientAuthRoleState {
  uid: string;
  email: string;
  displayName: string;
  isOwner: boolean;
  isAdmin: boolean;
  isAdminOrOwner: boolean;
  autoClaimedUid: boolean;
  tursoConfigured: boolean;
  ownerEmail?: string;
  ownerUidConfigured?: boolean;
  ownerEmailHint?: string;
  ownerSource?: string;
  githubRepo?: string;
  admins?: AdminDirectoryEntry[];
}

export interface AdminDirectoryEntry {
  email: string;
  uid: string;
  role?: 'admin';
  addedByEmail?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TursoPdfMetadataRecord extends ApprovedRepoDocumentEntry {
  description?: string;
  updatedByUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

const PDF_CACHE_TTL_MS = 15 * 60 * 1000;
const DAFA_CACHE_TTL_MS = 60 * 60 * 1000;
const DELTA_CHECK_MIN_INTERVAL_MS = 2 * 60 * 1000;
const IDB_PDF_CACHE_KEY = 'turso_pdf_summaries_v1';
const IDB_DAFA_CACHE_KEY = 'turso_dafa_summaries_v1';
const IDB_META_CACHE_KEY = 'turso_pdf_metadata_v1';
const IDB_UPDAFA_INV_CACHE_KEY = 'turso_updafa_inventory_v1';
const IDB_SABDAKOSH_CACHE_KEY = 'turso_sabdakosh_v1';
const IDB_SNAPSHOT_META_KEY = 'turso_repo_snapshot_meta_v1';

interface RepoSnapshotMeta {
  watermarkIso: string;
  lastDeltaCheckAt: number;
  snapshotSignature?: string;
  lastStaticCheckAt?: number;
}

let currentRoleState: ClientAuthRoleState | null = null;
let lastAuthRoleError = '';
let inFlightRoleFetch: { uid: string; promise: Promise<ClientAuthRoleState | null> } | null = null;

export function setClientAuthRole(state: ClientAuthRoleState | null): void {
  currentRoleState = state;
}

export function clearClientAuthRole(): void {
  currentRoleState = null;
  lastAuthRoleError = '';
  inFlightRoleFetch = null;
}

export function getLastAuthRoleError(): string {
  return lastAuthRoleError;
}

export function getClientAuthRole(): ClientAuthRoleState | null {
  return currentRoleState;
}

export function isCurrentUserOwner(uid?: string | null): boolean {
  if (!currentRoleState || !currentRoleState.isOwner) return false;
  if (uid && currentRoleState.uid !== uid) return false;
  return true;
}

export function isCurrentUserAdminOrOwner(uid?: string | null): boolean {
  if (!currentRoleState || !currentRoleState.isAdminOrOwner) return false;
  if (uid && currentRoleState.uid !== uid) return false;
  return true;
}

export async function fetchAuthRoleFromServer(
  userOverride?: {
    uid: string;
    email?: string | null;
    emailVerified?: boolean | null;
    getIdToken: (forceRefresh?: boolean) => Promise<string>;
  } | null,
  forceRefresh = false
): Promise<ClientAuthRoleState | null> {
  const user = userOverride ?? getActiveAuthUser();
  if (!user) {
    clearClientAuthRole();
    return null;
  }
  if (!user.emailVerified) {
    clearClientAuthRole();
    lastAuthRoleError =
      'तपाईंको Google खाताको इमेल प्रमाणित (Verified) नभएकोले एडमिन फोल्डर खोल्न सकिएन।';
    return null;
  }

  if (!forceRefresh && inFlightRoleFetch && inFlightRoleFetch.uid === user.uid) {
    return inFlightRoleFetch.promise;
  }

  const runPromise = (async (): Promise<ClientAuthRoleState | null> => {
    try {
      let idToken = await user.getIdToken(forceRefresh);
      let resp = await safeFetchJson('/api/admins', {
        headers: { Authorization: `Bearer ${idToken}` },
      });

      if ((!resp.ok || !resp.data?.success) && resp.status === 401) {
        try {
          idToken = await user.getIdToken(true);
          resp = await safeFetchJson('/api/admins', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
        } catch {
          // ignore forced refresh failure and report below
        }
      }

      const { ok, status, data } = resp;
      if (!ok || !data?.success) {
        clearClientAuthRole();
        const serverErr = String(data?.error || '').trim();
        lastAuthRoleError =
          serverErr ||
          (status === 404
            ? 'सर्भरमा /api/admins रूट भेटिएन (Vercel मा नयाँ बिल्ड/रिडिप्लोय आवश्यक छ)।'
            : status >= 500
            ? `सर्भरमा /api/admins त्रुटि (HTTP ${status}) — Vercel Environment Variables र Function Logs जाँच गर्नुहोस्।`
            : `एडमिन/ओनर भूमिका प्रमाणित हुन सकेन (HTTP ${status || 0})।`);
        return null;
      }

      lastAuthRoleError = '';
      const roleState: ClientAuthRoleState = {
        uid: String(data.uid || user.uid),
        email: String(data.email || user.email || '').toLowerCase(),
        displayName: String(data.displayName || ''),
        isOwner: Boolean(data.isOwner),
        isAdmin: Boolean(data.isAdmin),
        isAdminOrOwner: Boolean(data.isAdminOrOwner),
        autoClaimedUid: Boolean(data.autoClaimedUid),
        tursoConfigured: Boolean(data.tursoConfigured),
        ownerEmail: data.ownerEmail ? String(data.ownerEmail) : undefined,
        ownerUidConfigured: Boolean(data.ownerUidConfigured),
        ownerEmailHint: data.ownerEmailHint ? String(data.ownerEmailHint) : undefined,
        ownerSource: data.ownerSource ? String(data.ownerSource) : undefined,
        githubRepo: data.githubRepo ? String(data.githubRepo) : undefined,
        admins: Array.isArray(data.admins) ? data.admins : undefined,
      };
      setClientAuthRole(roleState);
      return roleState;
    } catch (err: any) {
      clearClientAuthRole();
      lastAuthRoleError =
        String(err?.message || '').trim() ||
        'सर्भरसँग जडान हुन नसकेकोले एडमिन भूमिका जाँच असफल भयो।';
      return null;
    } finally {
      if (inFlightRoleFetch?.uid === user.uid) {
        inFlightRoleFetch = null;
      }
    }
  })();

  inFlightRoleFetch = { uid: user.uid, promise: runPromise };
  return runPromise;
}

export async function addAdminViaServer(params: {
  email: string;
  uid?: string;
}): Promise<{
  admin: AdminDirectoryEntry;
  admins: AdminDirectoryEntry[];
  messageNe: string;
  githubSynced: boolean;
}> {
  const user = getActiveAuthUser();
  if (!user) throw new Error('कृपया पहिले Owner खाताबाट Google Sign-In गर्नुहोस्।');
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/admins', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      email: params.email.trim(),
      uid: params.uid?.trim() || '',
    }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'एडमिन थप्न सकिएन।');
  }
  return {
    admin: data.admin,
    admins: Array.isArray(data.admins) ? data.admins : [],
    messageNe: String(data.messageNe || 'एडमिन थपियो।'),
    githubSynced: Boolean(data.githubSync?.synced),
  };
}

export async function removeAdminViaServer(params: {
  email?: string;
  uid?: string;
}): Promise<{
  admins: AdminDirectoryEntry[];
  messageNe: string;
  githubSynced: boolean;
}> {
  const user = getActiveAuthUser();
  if (!user) throw new Error('कृपया पहिले Owner खाताबाट Google Sign-In गर्नुहोस्।');
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/admins', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      email: params.email?.trim() || '',
      uid: params.uid?.trim() || '',
    }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'एडमिन हटाउन सकिएन।');
  }
  return {
    admins: Array.isArray(data.admins) ? data.admins : [],
    messageNe: String(data.messageNe || 'एडमिन हटाइयो।'),
    githubSynced: Boolean(data.githubSync?.synced),
  };
}

export async function migrateAdminsViaServer(
  entries: Array<{ email?: string; uid?: string; createdAt?: unknown }>
): Promise<{
  importedCount: number;
  admins: AdminDirectoryEntry[];
  githubSynced: boolean;
  githubError?: string;
}> {
  const user = getActiveAuthUser();
  if (!user) throw new Error('कृपया पहिले Owner खाताबाट Google Sign-In गर्नुहोस्।');
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/admins', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      mode: 'migrate',
      admins: entries,
    }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'Admin सूची माइग्रेट गर्न सकिएन।');
  }
  return {
    importedCount: Number(data.importedCount || 0),
    admins: Array.isArray(data.admins) ? data.admins : [],
    githubSynced: Boolean(data.githubSync?.synced),
    githubError: data.githubSync?.error,
  };
}

// ============================================================================
// Summaries & PDF Metadata Reads (Turso API + IndexedDB SWR Cache)
// ============================================================================

function hasValidUpdafaPayload(
  rec: Pick<StoredDafaSummaryRecord, 'updafaSummary' | 'updafaItems'> | undefined | null
): boolean {
  if (!rec) return false;
  if (Array.isArray(rec.updafaItems)) {
    for (const it of rec.updafaItems) {
      if (String(it?.summaryNepali || '').trim().length >= 6) return true;
    }
  }
  return String(rec.updafaSummary || '').trim().length >= 15;
}

function hasValidMainDafaSummary(
  rec: Pick<StoredDafaSummaryRecord, 'summaryNepali'> | undefined | null
): boolean {
  if (!rec) return false;
  const s = String(rec.summaryNepali || '').trim();
  if (s.length < 15) return false;
  if (/^सारांश उपलब्ध छ[।.]?$/.test(s)) return false;
  return true;
}

function parseIsoTimestampMs(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function smartMergeSingleDafaRecord(
  existing: StoredDafaSummaryRecord,
  incoming: StoredDafaSummaryRecord
): StoredDafaSummaryRecord {
  const existingTs = parseIsoTimestampMs(existing.updatedAt);
  const incomingTs = parseIsoTimestampMs(incoming.updatedAt);
  const preferIncomingBase = incomingTs >= existingTs;
  const primary = preferIncomingBase ? incoming : existing;
  const secondary = preferIncomingBase ? existing : incoming;

  const summaryNepali = hasValidMainDafaSummary(primary)
    ? primary.summaryNepali
    : hasValidMainDafaSummary(secondary)
      ? secondary.summaryNepali
      : primary.summaryNepali || secondary.summaryNepali || '';

  const keyObligations =
    Array.isArray(primary.keyObligations) && primary.keyObligations.length > 0 && hasValidMainDafaSummary(primary)
      ? primary.keyObligations
      : Array.isArray(secondary.keyObligations) && secondary.keyObligations.length > 0
        ? secondary.keyObligations
        : primary.keyObligations || [];

  const primaryHasUpdafa = hasValidUpdafaPayload(primary);
  const secondaryHasUpdafa = hasValidUpdafaPayload(secondary);

  let updafaSummary = '';
  let updafaItems = primary.updafaItems || [];

  if (primaryHasUpdafa && secondaryHasUpdafa) {
    // Both have updafa: keep the primary (newer timestamp), or richer item list if same timestamp
    const primaryItemCount = Array.isArray(primary.updafaItems) ? primary.updafaItems.length : 0;
    const secondaryItemCount = Array.isArray(secondary.updafaItems) ? secondary.updafaItems.length : 0;
    if (incomingTs === existingTs && secondaryItemCount > primaryItemCount) {
      updafaSummary = secondary.updafaSummary || primary.updafaSummary || '';
      updafaItems = secondary.updafaItems || primary.updafaItems || [];
    } else {
      updafaSummary = primary.updafaSummary || secondary.updafaSummary || '';
      updafaItems =
        primaryItemCount > 0 ? primary.updafaItems || [] : secondary.updafaItems || [];
    }
  } else if (primaryHasUpdafa) {
    updafaSummary = primary.updafaSummary || secondary.updafaSummary || '';
    updafaItems =
      Array.isArray(primary.updafaItems) && primary.updafaItems.length > 0
        ? primary.updafaItems
        : secondary.updafaItems || [];
  } else if (secondaryHasUpdafa) {
    // Critical: never let a newer record without updafa erase existing clean updafa
    updafaSummary = secondary.updafaSummary || '';
    updafaItems = secondary.updafaItems || [];
  } else {
    updafaSummary = primary.updafaSummary || secondary.updafaSummary || '';
    updafaItems =
      Array.isArray(primary.updafaItems) && primary.updafaItems.length > 0
        ? primary.updafaItems
        : secondary.updafaItems || [];
  }

  return {
    ...secondary,
    ...primary,
    summaryNepali,
    keyObligations,
    updafaSummary,
    updafaItems,
    updatedAt:
      incomingTs >= existingTs
        ? incoming.updatedAt || existing.updatedAt
        : existing.updatedAt || incoming.updatedAt,
  };
}

export function smartMergeDafaRecords(
  ...lists: StoredDafaSummaryRecord[][]
): StoredDafaSummaryRecord[] {
  const map = new Map<string, StoredDafaSummaryRecord>();
  for (const list of lists) {
    for (const item of list) {
      if (!item || !item.docId) continue;
      const existing = map.get(item.docId);
      map.set(item.docId, existing ? smartMergeSingleDafaRecord(existing, item) : item);
    }
  }
  return Array.from(map.values());
}

export function smartMergePdfRecords(
  ...lists: StoredPdfSummaryRecord[][]
): StoredPdfSummaryRecord[] {
  const map = new Map<string, StoredPdfSummaryRecord>();
  for (const list of lists) {
    for (const item of list) {
      if (!item || !item.docId) continue;
      const existing = map.get(item.docId);
      if (!existing) {
        map.set(item.docId, item);
        continue;
      }
      const existingReady = Boolean(existing.overview && existing.overview.trim().length >= 80);
      const incomingReady = Boolean(item.overview && item.overview.trim().length >= 80);
      if (existingReady && !incomingReady) continue;
      if (!existingReady && incomingReady) {
        map.set(item.docId, item);
        continue;
      }
      const existingTs = parseIsoTimestampMs(existing.updatedAt);
      const incomingTs = parseIsoTimestampMs(item.updatedAt);
      map.set(item.docId, incomingTs >= existingTs ? item : existing);
    }
  }
  return Array.from(map.values());
}

function mergeByPath<T extends { path: string }>(...lists: T[][]): T[] {
  const map = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) {
      if (item && item.path) {
        map.set(item.path, item);
      }
    }
  }
  return Array.from(map.values());
}

function countUpdafaRecords(list: StoredDafaSummaryRecord[]): number {
  let count = 0;
  for (const r of list) {
    if (hasValidUpdafaPayload(r)) count++;
  }
  return count;
}

function didDafaCollectionImprove(
  prev: StoredDafaSummaryRecord[],
  next: StoredDafaSummaryRecord[]
): boolean {
  if (next.length !== prev.length) return true;
  if (countUpdafaRecords(next) !== countUpdafaRecords(prev)) return true;
  const prevMax = computeMaxUpdatedIso([], prev, []);
  const nextMax = computeMaxUpdatedIso([], next, []);
  return nextMax > prevMax;
}

function didPdfCollectionImprove(
  prev: StoredPdfSummaryRecord[],
  next: StoredPdfSummaryRecord[]
): boolean {
  if (next.length !== prev.length) return true;
  const prevMax = computeMaxUpdatedIso(prev, [], []);
  const nextMax = computeMaxUpdatedIso(next, [], []);
  return nextMax > prevMax;
}

async function upsertCachedCollectionRecords<T extends { docId: string }>(
  cacheKey: string,
  newRecords: T[]
): Promise<void> {
  if (newRecords.length === 0) return;
  try {
    const existing = await idbGet<CachedCollectionPayload<T>>(cacheKey);
    const merged =
      cacheKey === IDB_DAFA_CACHE_KEY
        ? (smartMergeDafaRecords(
            (existing?.records || []) as unknown as StoredDafaSummaryRecord[],
            newRecords as unknown as StoredDafaSummaryRecord[]
          ) as unknown as T[])
        : (smartMergePdfRecords(
            (existing?.records || []) as unknown as StoredPdfSummaryRecord[],
            newRecords as unknown as StoredPdfSummaryRecord[]
          ) as unknown as T[]);
    await idbSet<CachedCollectionPayload<T>>(cacheKey, {
      records: merged,
      fetchedAt: existing?.fetchedAt || Date.now(),
    });
  } catch {
    // Non-fatal client cache error
  }
}

async function removeCachedCollectionRecord(cacheKey: string, docId: string): Promise<void> {
  if (!docId) return;
  try {
    const existing = await idbGet<CachedCollectionPayload<{ docId: string }>>(cacheKey);
    if (!existing?.records) return;
    await idbSet(cacheKey, {
      records: existing.records.filter(r => r.docId !== docId),
      fetchedAt: existing.fetchedAt,
    });
  } catch {
    // ignore
  }
}

let allSyncInFlight: Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
}> | null = null;

let coreSyncInFlight: Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
}> | null = null;

let dafaSyncInFlight: Promise<StoredDafaSummaryRecord[]> | null = null;

let staticSnapshotInFlight: Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  watermarkIso: string;
} | null> | null = null;

let deltaSyncInFlight: Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  changed: boolean;
}> | null = null;

const pendingPdfDeltaListeners = new Set<(records: StoredPdfSummaryRecord[]) => void>();
const pendingDafaDeltaListeners = new Set<(records: StoredDafaSummaryRecord[]) => void>();

function computeMaxUpdatedIso(
  pdfs: Array<{ updatedAt?: string }>,
  dafas: Array<{ updatedAt?: string }>,
  metas: Array<{ updatedAt?: string }>,
  fallbackIso = ''
): string {
  let maxIso = fallbackIso && /^\d{4}-\d{2}-\d{2}T/.test(fallbackIso) ? fallbackIso : '';
  const check = (val?: string) => {
    if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val) && val > maxIso) {
      maxIso = val;
    }
  };
  for (const p of pdfs) check(p.updatedAt);
  for (const d of dafas) check(d.updatedAt);
  for (const m of metas) check(m.updatedAt);
  return maxIso;
}

async function persistBundleToIdb(params: {
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  watermarkIso?: string;
  lastDeltaCheckAt?: number;
  snapshotSignature?: string;
  lastStaticCheckAt?: number;
}): Promise<void> {
  const now = Date.now();
  const prevMeta = await idbGet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY).catch(() => null);
  const watermark =
    params.watermarkIso ||
    computeMaxUpdatedIso(
      params.pdfSummaries,
      params.dafaSummaries,
      params.pdfMetadata,
      prevMeta?.watermarkIso || ''
    );
  await Promise.all([
    idbSet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY, {
      records: params.pdfSummaries,
      fetchedAt: now,
    }),
    idbSet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY, {
      records: params.dafaSummaries,
      fetchedAt: now,
    }),
    idbSet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY, {
      records: params.pdfMetadata,
      fetchedAt: now,
    }),
    idbSet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY, {
      watermarkIso: watermark,
      lastDeltaCheckAt:
        params.lastDeltaCheckAt !== undefined ? params.lastDeltaCheckAt : now,
      snapshotSignature:
        params.snapshotSignature !== undefined
          ? params.snapshotSignature
          : prevMeta?.snapshotSignature,
      lastStaticCheckAt:
        params.lastStaticCheckAt !== undefined
          ? params.lastStaticCheckAt
          : prevMeta?.lastStaticCheckAt,
    }),
  ]).catch(() => null);
}

export interface SummaryShardEntry {
  id: string;
  file: string;
  pdfKey: string;
  pdfPath: string;
  pdfName: string;
  count: number;
  bytes: number;
  hash: string;
  sections: string[];
}

export interface SummaryShardManifest {
  version: number;
  updatedAt: string;
  contentHash: string;
  totalDafa: number;
  totalPdf: number;
  totalMeta: number;
  shardCount: number;
  pdfCatalogFile: string;
  pdfCatalogHash: string;
  shards: SummaryShardEntry[];
}

const SHARD_LRU_MAX = 20;
const shardMemoryLru = new Map<string, StoredDafaSummaryRecord[]>();
const shardInFlight = new Map<string, Promise<StoredDafaSummaryRecord[]>>();
let cachedShardManifest: SummaryShardManifest | null = null;
let manifestInFlight: Promise<SummaryShardManifest | null> | null = null;
let idleHydrationActive = false;

function scheduleIdleTask(fn: () => void, timeoutMs = 1500): void {
  if (typeof window === 'undefined') return;
  const ric = (window as any).requestIdleCallback;
  if (typeof ric === 'function') {
    ric(fn, { timeout: timeoutMs });
  } else {
    window.setTimeout(fn, 40);
  }
}

function setShardLru(shardId: string, records: StoredDafaSummaryRecord[]): void {
  if (shardMemoryLru.has(shardId)) {
    shardMemoryLru.delete(shardId);
  } else if (shardMemoryLru.size >= SHARD_LRU_MAX) {
    const oldest = shardMemoryLru.keys().next().value;
    if (oldest) shardMemoryLru.delete(oldest);
  }
  shardMemoryLru.set(shardId, records);
}

export async function fetchSummaryShardManifest(force = false): Promise<SummaryShardManifest | null> {
  if (typeof window === 'undefined') return null;
  if (!force && cachedShardManifest) return cachedShardManifest;
  if (!force && manifestInFlight) return manifestInFlight;

  const run = (async () => {
    try {
      const res = await fetch('/data/summary-shards/manifest.json', {
        headers: { Accept: 'application/json' },
        cache: force ? 'no-cache' : 'default',
      });
      if (!res.ok) return null;
      const json = (await res.json()) as SummaryShardManifest;
      if (!json || !Array.isArray(json.shards) || !json.contentHash) return null;
      cachedShardManifest = json;
      return json;
    } catch {
      return null;
    }
  })().finally(() => {
    manifestInFlight = null;
  });

  manifestInFlight = run;
  return run;
}

async function fetchSingleSummaryShard(
  entry: SummaryShardEntry,
  manifestHash: string
): Promise<StoredDafaSummaryRecord[]> {
  const memHit = shardMemoryLru.get(entry.id);
  if (memHit) {
    setShardLru(entry.id, memHit);
    return memHit;
  }
  const existing = shardInFlight.get(entry.id);
  if (existing) return existing;

  const idbKey = `summary_shard_${entry.id}_${entry.hash || manifestHash}`;
  const run = (async () => {
    const cached = await idbGet<StoredDafaSummaryRecord[]>(idbKey).catch(() => null);
    if (Array.isArray(cached) && cached.length > 0) {
      setShardLru(entry.id, cached);
      return cached;
    }
    const res = await fetch(`/data/summary-shards/${encodeURIComponent(entry.file)}?v=${encodeURIComponent(entry.hash || manifestHash)}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const items = (await res.json()) as StoredDafaSummaryRecord[];
    if (!Array.isArray(items)) return [];
    setShardLru(entry.id, items);
    void idbSet(idbKey, items).catch(() => {});
    return items;
  })()
    .catch(() => [] as StoredDafaSummaryRecord[])
    .finally(() => {
      shardInFlight.delete(entry.id);
    });

  shardInFlight.set(entry.id, run);
  return run;
}

/**
 * Loads a single PDF's dafa summary shard on demand (median ~142 KB raw / ~25 KB gzip)
 * so opening any law renders its summaries within milliseconds before full idle prefetch finishes.
 */
export async function ensurePdfDafaShardLoaded(pdfPathOrName: string): Promise<StoredDafaSummaryRecord[]> {
  const needle = String(pdfPathOrName || '').trim().toLowerCase();
  if (!needle) return [];
  const manifest = await fetchSummaryShardManifest(false);
  if (!manifest) return [];
  const entry = manifest.shards.find(
    s =>
      s.pdfKey === needle ||
      s.pdfPath.toLowerCase() === needle ||
      s.pdfName.toLowerCase() === needle ||
      (needle.length > 8 && (s.pdfKey.includes(needle) || needle.includes(s.pdfName.toLowerCase())))
  );
  if (!entry) return [];
  return fetchSingleSummaryShard(entry, manifest.contentHash);
}

function hydrateAllShardsSilentlyInIdle(
  manifest: SummaryShardManifest,
  pdfSummaries: StoredPdfSummaryRecord[],
  pdfMetadata: TursoPdfMetadataRecord[],
  initialDafas: StoredDafaSummaryRecord[],
  alreadyLoadedIds: Set<string>
): void {
  if (idleHydrationActive || typeof window === 'undefined') return;
  const remaining = manifest.shards.filter(s => !alreadyLoadedIds.has(s.id));
  if (remaining.length === 0) return;

  idleHydrationActive = true;
  const collected: StoredDafaSummaryRecord[] = [...initialDafas];
  const BATCH_SIZE = 8;
  let cursor = 0;
  let batchNum = 0;

  const processNextBatch = () => {
    if (cursor >= remaining.length) {
      idleHydrationActive = false;
      const mergedFinal = smartMergeDafaRecords([], collected);
      const snapshotIso = manifest.updatedAt || computeMaxUpdatedIso(pdfSummaries, mergedFinal, pdfMetadata);
      const signature = `manifest:${manifest.contentHash}|d:${mergedFinal.length}|p:${pdfSummaries.length}`;
      void persistBundleToIdb({
        pdfSummaries,
        dafaSummaries: mergedFinal,
        pdfMetadata,
        watermarkIso: snapshotIso,
        lastDeltaCheckAt: 0,
        snapshotSignature: signature,
        lastStaticCheckAt: Date.now(),
      }).then(() => {
        try {
          window.dispatchEvent(
            new CustomEvent('nepal_legal_shards_hydrated_v1', {
              detail: { pdfSummaries, dafaSummaries: mergedFinal, pdfMetadata },
            })
          );
        } catch {
          // ignore dispatch error
        }
      });
      return;
    }

    const batch = remaining.slice(cursor, cursor + BATCH_SIZE);
    cursor += BATCH_SIZE;
    batchNum += 1;
    void Promise.all(batch.map(entry => fetchSingleSummaryShard(entry, manifest.contentHash)))
      .then(results => {
        for (const items of results) {
          if (items.length > 0) collected.push(...items);
        }
        // Broadcast progressive update every 2 batches so search & AI Brain hydrate full legal provisions quickly
        if (batchNum % 2 === 0 && cursor < remaining.length) {
          try {
            window.dispatchEvent(
              new CustomEvent('nepal_legal_shards_hydrated_v1', {
                detail: { pdfSummaries, dafaSummaries: [...collected], pdfMetadata },
              })
            );
          } catch {
            // ignore
          }
        }
        scheduleIdleTask(processNextBatch, 180);
      })
      .catch(() => {
        scheduleIdleTask(processNextBatch, 400);
      });
  };

  scheduleIdleTask(processNextBatch, 120);
}

async function probeStaticSnapshotSignature(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const manifest = await fetchSummaryShardManifest(false);
  if (manifest?.contentHash) {
    return `manifest:${manifest.contentHash}|d:${manifest.totalDafa}|p:${manifest.totalPdf}`;
  }
  try {
    const res = await fetch('/data/summaries.json', {
      method: 'HEAD',
      cache: 'no-cache',
    });
    if (!res.ok) return null;
    const etag = res.headers.get('etag') || '';
    const lastMod = res.headers.get('last-modified') || '';
    const len = res.headers.get('content-length') || '';
    if (etag || lastMod || len) {
      return `${etag}|${lastMod}|${len}`;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchStaticRepoSummariesSnapshot(): Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  watermarkIso: string;
} | null> {
  if (typeof window === 'undefined') return null;
  if (staticSnapshotInFlight) return staticSnapshotInFlight;

  const run = (async () => {
    // Primary fast path: load lightweight manifest + pdf-summaries catalog + core Constitution shard immediately,
    // then silently stream the remaining per-PDF shards in idle background batches without freezing the UI.
    try {
      const manifest = await fetchSummaryShardManifest(false);
      if (manifest && manifest.shards.length > 0) {
        const catalogRes = await fetch(
          `/data/summary-shards/${encodeURIComponent(manifest.pdfCatalogFile || 'pdf-summaries.json')}?v=${encodeURIComponent(manifest.pdfCatalogHash || manifest.contentHash)}`,
          { headers: { Accept: 'application/json' } }
        );
        if (catalogRes.ok) {
          const catalog = (await catalogRes.json()) as any;
          const pdfSummaries = Array.isArray(catalog?.pdfSummaries)
            ? (catalog.pdfSummaries as StoredPdfSummaryRecord[])
            : [];
          const pdfMetadata = Array.isArray(catalog?.pdfMetadata)
            ? (catalog.pdfMetadata as TursoPdfMetadataRecord[])
            : [];

          // Warm top 3 high-traffic laws immediately (Constitution & Muluki Codes); rest load silently in idle
          const priorityShards = manifest.shards
            .filter(s => /संविधान|संबिधान|मुलुकी अपराध|मुलुकी देवानी/.test(s.pdfName))
            .slice(0, 3);
          const initialChunks = await Promise.all(
            priorityShards.map(s => fetchSingleSummaryShard(s, manifest.contentHash))
          );
          const initialDafas = initialChunks.flat();
          const loadedIds = new Set(priorityShards.map(s => s.id));

          hydrateAllShardsSilentlyInIdle(
            manifest,
            pdfSummaries,
            pdfMetadata,
            initialDafas,
            loadedIds
          );

          const snapshotIso =
            typeof manifest.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(manifest.updatedAt)
              ? manifest.updatedAt
              : computeMaxUpdatedIso(pdfSummaries, initialDafas, pdfMetadata);

          return {
            pdfSummaries,
            dafaSummaries: initialDafas,
            pdfMetadata,
            watermarkIso: snapshotIso,
          };
        }
      }
    } catch {
      // Fall through cleanly to monolithic snapshot fallback
    }

    try {
      const res = await fetch('/data/summaries.json', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json') && !ct.includes('text/plain')) {
        return null;
      }
      const etag = res.headers.get('etag') || '';
      const lastMod = res.headers.get('last-modified') || '';
      const len = res.headers.get('content-length') || '';
      const json = (await res.json()) as any;
      const pdfSummaries = Array.isArray(json?.pdfSummaries)
        ? (json.pdfSummaries as StoredPdfSummaryRecord[])
        : [];
      const dafaSummaries = Array.isArray(json?.dafaSummaries)
        ? (json.dafaSummaries as StoredDafaSummaryRecord[])
        : [];
      const pdfMetadata = Array.isArray(json?.pdfMetadata)
        ? (json.pdfMetadata as TursoPdfMetadataRecord[])
        : [];

      if (pdfSummaries.length === 0 && dafaSummaries.length === 0) {
        return null;
      }

      const [existingPdfIdb, existingDafaIdb, existingMetaIdb] = await Promise.all([
        idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY).catch(() => null),
        idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY).catch(() => null),
        idbGet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY).catch(() => null),
      ]);

      const mergedPdfs = smartMergePdfRecords(existingPdfIdb?.records || [], pdfSummaries);
      const mergedDafas = smartMergeDafaRecords(existingDafaIdb?.records || [], dafaSummaries);
      const mergedMetas = mergeByPath(existingMetaIdb?.records || [], pdfMetadata);

      const snapshotIso =
        typeof json?.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(json.updatedAt)
          ? json.updatedAt
          : computeMaxUpdatedIso(pdfSummaries, dafaSummaries, pdfMetadata);
      const signature =
        etag || lastMod || len
          ? `${etag}|${lastMod}|${len}`
          : `v:${snapshotIso}|d:${dafaSummaries.length}|u:${countUpdafaRecords(dafaSummaries)}`;

      await persistBundleToIdb({
        pdfSummaries: mergedPdfs,
        dafaSummaries: mergedDafas,
        pdfMetadata: mergedMetas,
        watermarkIso: snapshotIso,
        lastDeltaCheckAt: 0,
        snapshotSignature: signature,
        lastStaticCheckAt: Date.now(),
      });

      return {
        pdfSummaries: mergedPdfs,
        dafaSummaries: mergedDafas,
        pdfMetadata: mergedMetas,
        watermarkIso: snapshotIso,
      };
    } catch {
      return null;
    }
  })().finally(() => {
    staticSnapshotInFlight = null;
  });

  staticSnapshotInFlight = run;
  return run;
}

async function fetchPaginatedDafaChunksFromServer(forceFresh = false): Promise<StoredDafaSummaryRecord[]> {
  const PAGE_SIZE = 600;
  const collected: StoredDafaSummaryRecord[] = [];
  let offset = 0;

  while (true) {
    const url = `/api/get-summaries?type=dafa&offset=${offset}&limit=${PAGE_SIZE}${
      forceFresh ? '&fresh=1' : ''
    }`;
    const { ok, data } = await safeFetchJson(url);
    if (!ok || !data?.success) {
      if (offset === 0) {
        throw new Error(data?.error || 'Turso दफा सारांश लोड गर्न सकिएन।');
      }
      break;
    }
    const chunk = Array.isArray(data.dafaSummaries)
      ? (data.dafaSummaries as StoredDafaSummaryRecord[])
      : [];
    collected.push(...chunk);

    if (!data.hasMore || chunk.length === 0) {
      break;
    }
    offset =
      typeof data.nextOffset === 'number' && data.nextOffset > offset
        ? data.nextOffset
        : offset + chunk.length;
    if (offset > 50000) break;
  }

  return collected;
}

async function syncTursoDeltaSince(sinceIso?: string): Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  changed: boolean;
}> {
  if (deltaSyncInFlight) return deltaSyncInFlight;

  const run = (async () => {
    const [snapMeta, existingPdfIdb, existingDafaIdb, existingMetaIdb] = await Promise.all([
      idbGet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY).catch(() => null),
      idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY).catch(() => null),
      idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY).catch(() => null),
      idbGet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY).catch(() => null),
    ]);

    const prevPdfs = existingPdfIdb?.records || [];
    const prevDafas = existingDafaIdb?.records || [];
    const prevMetas = existingMetaIdb?.records || [];

    // 1. Check if static /data/summaries.json was updated or never merged into this browser's IDB
    const now = Date.now();
    const shouldCheckStatic =
      !snapMeta?.snapshotSignature ||
      prevDafas.length === 0 ||
      !snapMeta?.lastStaticCheckAt ||
      now - snapMeta.lastStaticCheckAt >= DELTA_CHECK_MIN_INTERVAL_MS;

    let currentPdfs = prevPdfs;
    let currentDafas = prevDafas;
    let currentMetas = prevMetas;
    let effectiveSince = sinceIso || snapMeta?.watermarkIso || '';
    let staticUpdated = false;

    if (shouldCheckStatic) {
      const headSig = await probeStaticSnapshotSignature();
      const needsStaticDownload =
        !snapMeta?.snapshotSignature ||
        prevDafas.length === 0 ||
        (headSig !== null && headSig !== snapMeta.snapshotSignature);

      if (needsStaticDownload) {
        const snap = await fetchStaticRepoSummariesSnapshot().catch(() => null);
        if (snap) {
          staticUpdated =
            didPdfCollectionImprove(currentPdfs, snap.pdfSummaries) ||
            didDafaCollectionImprove(currentDafas, snap.dafaSummaries);
          currentPdfs = snap.pdfSummaries;
          currentDafas = snap.dafaSummaries;
          currentMetas = snap.pdfMetadata;
          if (!effectiveSince || snap.watermarkIso > effectiveSince) {
            effectiveSince = snap.watermarkIso;
          }
        }
      } else {
        await idbSet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY, {
          watermarkIso: snapMeta?.watermarkIso || '',
          lastDeltaCheckAt: snapMeta?.lastDeltaCheckAt || 0,
          snapshotSignature: snapMeta?.snapshotSignature,
          lastStaticCheckAt: now,
        }).catch(() => null);
      }
    }

    // 2. If still no valid watermark, hydrate safely via paginated endpoints
    if (!effectiveSince || !/^\d{4}-\d{2}-\d{2}T/.test(effectiveSince)) {
      const bundle = await fetchSummariesBundleFromServer(false);
      const pdfChanged = didPdfCollectionImprove(prevPdfs, bundle.pdfSummaries);
      const dafaChanged = didDafaCollectionImprove(prevDafas, bundle.dafaSummaries);
      if (pdfChanged) {
        for (const cb of pendingPdfDeltaListeners) cb(bundle.pdfSummaries);
      }
      if (dafaChanged) {
        for (const cb of pendingDafaDeltaListeners) cb(bundle.dafaSummaries);
      }
      return { ...bundle, changed: pdfChanged || dafaChanged };
    }

    // 3. Respect delta cooldown if we checked Turso very recently
    if (
      !staticUpdated &&
      snapMeta?.lastDeltaCheckAt &&
      Date.now() - snapMeta.lastDeltaCheckAt < DELTA_CHECK_MIN_INTERVAL_MS
    ) {
      return {
        pdfSummaries: currentPdfs,
        dafaSummaries: currentDafas,
        pdfMetadata: currentMetas,
        changed: false,
      };
    }

    // 4. Check lightweight Turso delta since watermark (fallback to static if API fails)
    let deltaPdfs: StoredPdfSummaryRecord[] = [];
    let deltaDafas: StoredDafaSummaryRecord[] = [];
    let deltaMetas: TursoPdfMetadataRecord[] = [];
    try {
      const { ok, data } = await safeFetchJson(
        `/api/get-summaries?type=all&since=${encodeURIComponent(effectiveSince)}&limit=600`
      );
      if (ok && data?.success) {
        deltaPdfs = Array.isArray(data.pdfSummaries)
          ? (data.pdfSummaries as StoredPdfSummaryRecord[])
          : [];
        deltaDafas = Array.isArray(data.dafaSummaries)
          ? (data.dafaSummaries as StoredDafaSummaryRecord[])
          : [];
        deltaMetas = Array.isArray(data.pdfMetadata)
          ? (data.pdfMetadata as TursoPdfMetadataRecord[])
          : [];

        let nextOffset =
          data.hasMore && typeof data.nextOffset === 'number' ? data.nextOffset : null;
        while (nextOffset !== null && nextOffset > 0 && nextOffset < 50000) {
          const pageResp = await safeFetchJson(
            `/api/get-summaries?type=dafa&since=${encodeURIComponent(effectiveSince)}&offset=${nextOffset}&limit=600`
          );
          if (!pageResp.ok || !pageResp.data?.success) break;
          const more = Array.isArray(pageResp.data.dafaSummaries)
            ? (pageResp.data.dafaSummaries as StoredDafaSummaryRecord[])
            : [];
          if (more.length === 0) break;
          deltaDafas.push(...more);
          nextOffset =
            pageResp.data.hasMore && typeof pageResp.data.nextOffset === 'number'
              ? pageResp.data.nextOffset
              : null;
        }
      }
    } catch {
      // ignore transient delta error when static snapshot already loaded
    }

    const mergedPdfs = smartMergePdfRecords(currentPdfs, deltaPdfs);
    const mergedDafas = smartMergeDafaRecords(currentDafas, deltaDafas);
    const mergedMetas = mergeByPath(currentMetas, deltaMetas);

    const nextWatermark = computeMaxUpdatedIso(
      deltaPdfs,
      deltaDafas,
      deltaMetas,
      effectiveSince
    );

    const pdfChanged = didPdfCollectionImprove(prevPdfs, mergedPdfs);
    const dafaChanged = didDafaCollectionImprove(prevDafas, mergedDafas);
    const changed = staticUpdated || pdfChanged || dafaChanged || deltaMetas.length > 0;

    await persistBundleToIdb({
      pdfSummaries: mergedPdfs,
      dafaSummaries: mergedDafas,
      pdfMetadata: mergedMetas,
      watermarkIso: nextWatermark,
      lastDeltaCheckAt: Date.now(),
      lastStaticCheckAt: Date.now(),
    });

    if (pdfChanged) {
      for (const cb of pendingPdfDeltaListeners) cb(mergedPdfs);
    }
    if (dafaChanged) {
      for (const cb of pendingDafaDeltaListeners) cb(mergedDafas);
    }

    return {
      pdfSummaries: mergedPdfs,
      dafaSummaries: mergedDafas,
      pdfMetadata: mergedMetas,
      changed,
    };
  })().finally(() => {
    deltaSyncInFlight = null;
    pendingPdfDeltaListeners.clear();
    pendingDafaDeltaListeners.clear();
  });

  deltaSyncInFlight = run;
  return run;
}

function scheduleBackgroundDeltaSync(options?: {
  watermarkIso?: string;
  onPdfUpdate?: (records: StoredPdfSummaryRecord[]) => void;
  onDafaUpdate?: (records: StoredDafaSummaryRecord[]) => void;
}): void {
  if (options?.onPdfUpdate) pendingPdfDeltaListeners.add(options.onPdfUpdate);
  if (options?.onDafaUpdate) pendingDafaDeltaListeners.add(options.onDafaUpdate);
  void syncTursoDeltaSince(options?.watermarkIso).catch(() => null);
}

async function fetchCoreSummariesFromServer(forceFresh = false): Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
}> {
  if (coreSyncInFlight && !forceFresh) return coreSyncInFlight;
  const run = (async () => {
    const url = forceFresh ? '/api/get-summaries?type=core&fresh=1' : '/api/get-summaries?type=core';
    const { ok, data } = await safeFetchJson(url);
    if (!ok || !data?.success) {
      throw new Error(data?.error || 'Turso PDF सारांश लोड गर्न सकिएन।');
    }
    const existingPdfIdb = await idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(
      IDB_PDF_CACHE_KEY
    ).catch(() => null);
    const pdfSummaries = smartMergePdfRecords(
      existingPdfIdb?.records || [],
      Array.isArray(data.pdfSummaries) ? (data.pdfSummaries as StoredPdfSummaryRecord[]) : []
    );
    const pdfMetadata = Array.isArray(data.pdfMetadata)
      ? (data.pdfMetadata as TursoPdfMetadataRecord[])
      : [];
    const now = Date.now();
    await Promise.all([
      idbSet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY, {
        records: pdfSummaries,
        fetchedAt: now,
      }),
      idbSet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY, {
        records: pdfMetadata,
        fetchedAt: now,
      }),
    ]).catch(() => null);
    return { pdfSummaries, pdfMetadata };
  })().finally(() => {
    coreSyncInFlight = null;
  });
  coreSyncInFlight = run;
  return run;
}

async function fetchDafaSummariesFromServer(forceFresh = false): Promise<StoredDafaSummaryRecord[]> {
  if (dafaSyncInFlight && !forceFresh) return dafaSyncInFlight;
  const run = (async () => {
    const [existingIdb, fetched] = await Promise.all([
      idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY).catch(() => null),
      fetchPaginatedDafaChunksFromServer(forceFresh),
    ]);
    const merged = smartMergeDafaRecords(existingIdb?.records || [], fetched);
    await idbSet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY, {
      records: merged,
      fetchedAt: Date.now(),
    }).catch(() => null);
    return merged;
  })().finally(() => {
    dafaSyncInFlight = null;
  });
  dafaSyncInFlight = run;
  return run;
}

async function fetchSummariesBundleFromServer(forceFresh = false): Promise<{
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
}> {
  if (allSyncInFlight && !forceFresh) return allSyncInFlight;
  const run = (async () => {
    const [core, dafas, existingPdfIdb, existingDafaIdb, existingMetaIdb] = await Promise.all([
      fetchCoreSummariesFromServer(forceFresh),
      fetchPaginatedDafaChunksFromServer(forceFresh),
      idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY).catch(() => null),
      idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY).catch(() => null),
      idbGet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY).catch(() => null),
    ]);

    const pdfSummaries = smartMergePdfRecords(existingPdfIdb?.records || [], core.pdfSummaries);
    const dafaSummaries = smartMergeDafaRecords(existingDafaIdb?.records || [], dafas);
    const pdfMetadata = mergeByPath(existingMetaIdb?.records || [], core.pdfMetadata);

    await persistBundleToIdb({
      pdfSummaries,
      dafaSummaries,
      pdfMetadata,
      lastDeltaCheckAt: Date.now(),
    });

    return { pdfSummaries, dafaSummaries, pdfMetadata };
  })().finally(() => {
    allSyncInFlight = null;
  });

  allSyncInFlight = run;
  return run;
}

export async function getCachedPdfSummary(
  docId: string
): Promise<StoredPdfSummaryRecord | null> {
  if (!docId) return null;
  try {
    const cachedIdb = await idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY);
    const localHit = cachedIdb?.records?.find(r => r.docId === docId);
    if (localHit) return localHit;
  } catch {
    // ignore
  }
  try {
    const { ok, data } = await safeFetchJson(
      `/api/get-summaries?type=pdf&docId=${encodeURIComponent(docId)}`
    );
    if (ok && data?.success && Array.isArray(data.pdfSummaries) && data.pdfSummaries[0]) {
      return data.pdfSummaries[0] as StoredPdfSummaryRecord;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getCachedDafaSummary(
  dafaId: string
): Promise<StoredDafaSummaryRecord | null> {
  if (!dafaId) return null;
  try {
    const cachedIdb = await idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY);
    const localHit = cachedIdb?.records?.find(r => r.docId === dafaId);
    if (localHit && hasValidUpdafaPayload(localHit)) return localHit;

    // Fetch single item cleanly from Turso if missing locally or missing updafa
    const { ok, data } = await safeFetchJson(
      `/api/get-summaries?type=dafa&docId=${encodeURIComponent(dafaId)}`
    );
    if (ok && data?.success && Array.isArray(data.dafaSummaries) && data.dafaSummaries[0]) {
      const serverRec = data.dafaSummaries[0] as StoredDafaSummaryRecord;
      const merged = localHit ? smartMergeSingleDafaRecord(localHit, serverRec) : serverRec;
      await upsertCachedCollectionRecords(IDB_DAFA_CACHE_KEY, [merged]).catch(() => null);
      return merged;
    }
    return localHit || null;
  } catch {
    return null;
  }
}

export async function listAllCachedPdfSummaries(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (records: StoredPdfSummaryRecord[]) => void;
}): Promise<StoredPdfSummaryRecord[]> {
  const [cachedIdb, snapMeta] = await Promise.all([
    idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY).catch(() => null),
    idbGet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY).catch(() => null),
  ]);
  const hasCached = Boolean(cachedIdb && Array.isArray(cachedIdb.records) && cachedIdb.records.length > 0);
  const isFresh = Boolean(
    hasCached &&
      cachedIdb &&
      snapMeta?.snapshotSignature &&
      Date.now() - cachedIdb.fetchedAt < PDF_CACHE_TTL_MS
  );

  if (!options?.forceRefresh && hasCached && cachedIdb?.records) {
    if (!isFresh || !snapMeta?.lastStaticCheckAt || Date.now() - snapMeta.lastStaticCheckAt >= DELTA_CHECK_MIN_INTERVAL_MS) {
      scheduleBackgroundDeltaSync({ onPdfUpdate: options?.onBackgroundUpdate });
    }
    return cachedIdb.records;
  }

  try {
    if (!options?.forceRefresh) {
      const staticSnap = await fetchStaticRepoSummariesSnapshot();
      if (staticSnap && staticSnap.pdfSummaries.length > 0) {
        scheduleBackgroundDeltaSync({
          watermarkIso: staticSnap.watermarkIso,
          onPdfUpdate: options?.onBackgroundUpdate,
        });
        return staticSnap.pdfSummaries;
      }
      const core = await fetchCoreSummariesFromServer(false);
      return core.pdfSummaries;
    }
    const bundle = await fetchSummariesBundleFromServer(true);
    return bundle.pdfSummaries;
  } catch {
    return cachedIdb?.records || [];
  }
}

export async function listAllCachedDafaSummaries(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (records: StoredDafaSummaryRecord[]) => void;
}): Promise<StoredDafaSummaryRecord[]> {
  const [cachedIdb, snapMeta] = await Promise.all([
    idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY).catch(() => null),
    idbGet<RepoSnapshotMeta>(IDB_SNAPSHOT_META_KEY).catch(() => null),
  ]);
  const hasCached = Boolean(cachedIdb && Array.isArray(cachedIdb.records) && cachedIdb.records.length > 0);
  const isFresh = Boolean(
    hasCached &&
      cachedIdb &&
      snapMeta?.snapshotSignature &&
      Date.now() - cachedIdb.fetchedAt < DAFA_CACHE_TTL_MS
  );

  if (!options?.forceRefresh && hasCached && cachedIdb?.records) {
    // Always verify shard completeness or schedule lightweight background static+delta check
    void fetchSummaryShardManifest(false).then(manifest => {
      if (manifest && manifest.totalDafa > 0 && cachedIdb.records.length < Math.floor(manifest.totalDafa * 0.92)) {
        void idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY)
          .catch(() => null)
          .then(pdfIdb => {
            hydrateAllShardsSilentlyInIdle(
              manifest,
              pdfIdb?.records || [],
              [],
              cachedIdb.records,
              new Set<string>()
            );
          });
      }
    }).catch(() => null);
    if (!isFresh || !snapMeta?.lastStaticCheckAt || Date.now() - snapMeta.lastStaticCheckAt >= DELTA_CHECK_MIN_INTERVAL_MS) {
      scheduleBackgroundDeltaSync({ onDafaUpdate: options?.onBackgroundUpdate });
    }
    return cachedIdb.records;
  }

  try {
    if (!options?.forceRefresh) {
      const staticSnap = await fetchStaticRepoSummariesSnapshot();
      if (staticSnap && staticSnap.dafaSummaries.length > 0) {
        scheduleBackgroundDeltaSync({
          watermarkIso: staticSnap.watermarkIso,
          onDafaUpdate: options?.onBackgroundUpdate,
        });
        return staticSnap.dafaSummaries;
      }
      return await fetchDafaSummariesFromServer(false);
    }
    const bundle = await fetchSummariesBundleFromServer(true);
    return bundle.dafaSummaries;
  } catch {
    return cachedIdb?.records || [];
  }
}

export async function listAllCachedPdfMetadata(options?: {
  forceRefresh?: boolean;
}): Promise<TursoPdfMetadataRecord[]> {
  const cachedIdb = await idbGet<CachedCollectionPayload<TursoPdfMetadataRecord>>(IDB_META_CACHE_KEY);
  if (!options?.forceRefresh && cachedIdb?.records && cachedIdb.records.length > 0) {
    return cachedIdb.records;
  }
  try {
    if (!options?.forceRefresh) {
      const staticSnap = await fetchStaticRepoSummariesSnapshot();
      if (staticSnap && staticSnap.pdfMetadata.length > 0) {
        return staticSnap.pdfMetadata;
      }
      const core = await fetchCoreSummariesFromServer(false);
      return core.pdfMetadata;
    }
    const bundle = await fetchSummariesBundleFromServer(true);
    return bundle.pdfMetadata;
  } catch {
    return cachedIdb?.records || [];
  }
}

async function fetchStaticUpdafaInventorySnapshot(): Promise<PdfUpdafaInventoryRecord[] | null> {
  if (typeof window === 'undefined') return null;
  try {
    const staticRes = await fetch('/data/updafa_inventory.json', {
      headers: { Accept: 'application/json' },
    });
    if (!staticRes.ok) return null;
    const ct = staticRes.headers.get('content-type') || '';
    if (!ct.includes('application/json') && !ct.includes('text/plain')) return null;
    const json = (await staticRes.json()) as any;
    if (Array.isArray(json?.records) && json.records.length > 0) {
      await idbSet<CachedCollectionPayload<PdfUpdafaInventoryRecord>>(
        IDB_UPDAFA_INV_CACHE_KEY,
        { records: json.records, fetchedAt: Date.now() }
      ).catch(() => null);
      return json.records as PdfUpdafaInventoryRecord[];
    }
    return null;
  } catch {
    return null;
  }
}

export async function listCachedUpdafaInventory(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (records: PdfUpdafaInventoryRecord[]) => void;
}): Promise<PdfUpdafaInventoryRecord[]> {
  const cachedIdb = await idbGet<CachedCollectionPayload<PdfUpdafaInventoryRecord>>(
    IDB_UPDAFA_INV_CACHE_KEY
  ).catch(() => null);

  if (!options?.forceRefresh && cachedIdb?.records && cachedIdb.records.length > 0) {
    const isFresh = Date.now() - cachedIdb.fetchedAt < DELTA_CHECK_MIN_INTERVAL_MS * 15;
    if (!isFresh) {
      void (async () => {
        const staticInv = await fetchStaticUpdafaInventorySnapshot();
        if (staticInv && staticInv.length > 0) {
          options?.onBackgroundUpdate?.(staticInv);
        }
        const { ok, data } = await safeFetchJson('/api/updafa-inventory');
        if (ok && data?.success && Array.isArray(data.records)) {
          await idbSet<CachedCollectionPayload<PdfUpdafaInventoryRecord>>(
            IDB_UPDAFA_INV_CACHE_KEY,
            { records: data.records, fetchedAt: Date.now() }
          ).catch(() => null);
          options?.onBackgroundUpdate?.(data.records as PdfUpdafaInventoryRecord[]);
        }
      })().catch(() => null);
    }
    return cachedIdb.records;
  }

  if (!options?.forceRefresh) {
    const staticInv = await fetchStaticUpdafaInventorySnapshot();
    if (staticInv && staticInv.length > 0) {
      return staticInv;
    }
  }

  try {
    const url = options?.forceRefresh
      ? '/api/updafa-inventory?fresh=1'
      : '/api/updafa-inventory';
    const { ok, data } = await safeFetchJson(url);
    if (ok && data?.success && Array.isArray(data.records)) {
      const records = data.records as PdfUpdafaInventoryRecord[];
      await idbSet<CachedCollectionPayload<PdfUpdafaInventoryRecord>>(
        IDB_UPDAFA_INV_CACHE_KEY,
        { records, fetchedAt: Date.now() }
      ).catch(() => null);
      return records;
    }
  } catch {
    // ignore
  }
  return cachedIdb?.records || [];
}

export async function triggerUpdafaInventoryScan(options?: {
  targetPdfPath?: string;
}): Promise<{
  records: PdfUpdafaInventoryRecord[];
  scannedDocsCount: number;
  extractedTextDocsCount: number;
  ocrNeededDocsCount: number;
  totalDetectedUpdafas: number;
  githubSynced: boolean;
}> {
  const user = getActiveAuthUser();
  if (!user || !isCurrentUserAdminOrOwner(user.uid)) {
    throw new Error('उपदफा संख्या स्क्यान गर्ने अनुमति Owner वा Admin लाई मात्र छ।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/updafa-inventory/scan', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      targetPdfPath: options?.targetPdfPath,
    }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'PDF उपदफा स्क्यान गर्न सकिएन।');
  }
  const records = Array.isArray(data.records)
    ? (data.records as PdfUpdafaInventoryRecord[])
    : [];
  await idbSet<CachedCollectionPayload<PdfUpdafaInventoryRecord>>(
    IDB_UPDAFA_INV_CACHE_KEY,
    { records, fetchedAt: Date.now() }
  ).catch(() => null);
  return {
    records,
    scannedDocsCount: Number(data.scannedDocsCount || 0),
    extractedTextDocsCount: Number(data.extractedTextDocsCount || 0),
    ocrNeededDocsCount: Number(data.ocrNeededDocsCount || 0),
    totalDetectedUpdafas: Number(data.totalDetectedUpdafas || 0),
    githubSynced: Boolean(data.githubSynced),
  };
}

// ============================================================================
// Admin / Owner Writes to Turso + GitHub data/summaries.json
// ============================================================================

async function postSummariesToServer(payload: {
  pdfSummaries?: Array<Partial<StoredPdfSummaryRecord>>;
  dafaSummaries?: Array<Partial<StoredDafaSummaryRecord & DafaSummaryItem>>;
  pdfMetadata?: Array<Partial<TursoPdfMetadataRecord>>;
  skipGitHubSync?: boolean;
  commitMessage?: string;
}): Promise<{
  savedPdfs: StoredPdfSummaryRecord[];
  savedDafas: StoredDafaSummaryRecord[];
  savedMetadata: TursoPdfMetadataRecord[];
  githubSynced: boolean;
  githubError?: string;
}> {
  const user = getActiveAuthUser();
  if (!user || !isCurrentUserAdminOrOwner(user.uid)) {
    throw new Error('Turso मास्टर स्टोरमा सेभ गर्ने अनुमति Owner वा Admin लाई मात्र छ।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/save-summary', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'Turso मा सारांश सेभ गर्न सकिएन।');
  }

  const savedPdfs = Array.isArray(data.savedPdfs)
    ? (data.savedPdfs as StoredPdfSummaryRecord[])
    : [];
  const savedDafas = Array.isArray(data.savedDafas)
    ? (data.savedDafas as StoredDafaSummaryRecord[])
    : [];
  const savedMetadata = Array.isArray(data.savedMetadata)
    ? (data.savedMetadata as TursoPdfMetadataRecord[])
    : [];

  await Promise.all([
    upsertCachedCollectionRecords(IDB_PDF_CACHE_KEY, savedPdfs),
    upsertCachedCollectionRecords(IDB_DAFA_CACHE_KEY, savedDafas),
  ]);

  return {
    savedPdfs,
    savedDafas,
    savedMetadata,
    githubSynced: Boolean(data.githubSync?.synced),
    githubError: data.githubSync?.error,
  };
}

export async function savePdfSummaryToTurso(params: {
  docId: string;
  docInfo?: DocumentSummary;
  pdfPath: string;
  mode: PdfSummaryMode;
  language: PdfSummaryLanguage;
  summary: PdfSummaryResult;
}): Promise<StoredPdfSummaryRecord> {
  const { docId, docInfo, pdfPath, mode, language, summary } = params;
  const payload: Partial<StoredPdfSummaryRecord> = {
    docId,
    isPublic: true,
    pdfPath,
    pdfName: docInfo?.filename || pdfPath.split('/').pop() || 'document.pdf',
    folderId: docInfo?.folderId || '',
    folderName: docInfo?.folderName || '',
    mode,
    language,
    analyzedRange: summary.analyzedRange || 'पूरा कागजात',
    totalPages: Math.max(1, Math.trunc(summary.totalPages || 1)),
    fileSizeBytes: Math.max(0, Math.trunc(docInfo?.size || 0)),
    documentTitle: summary.documentTitle || docInfo?.filename || 'कानुनी कागजात',
    overview: summary.overview || 'सारांश उपलब्ध छ।',
    keyPoints: summary.keyPoints || [],
    importantSections: summary.importantSections || [],
    complianceAndDeadlines: summary.complianceAndDeadlines || [],
    schedulesOverview: summary.schedulesOverview || [],
    inputMethod: summary.inputMethod || 'pdf-multimodal',
    modelUsed: summary.modelUsed || 'gemini-4-hydrogen',
  };

  const res = await postSummariesToServer({ pdfSummaries: [payload] });
  if (res.savedPdfs[0]) return res.savedPdfs[0];
  throw new Error('PDF सारांश सेभ प्रतिक्रिया प्राप्त भएन।');
}

export async function savePdfSummaryAcrossFoldersToTurso(params: {
  docId: string;
  docInfo?: DocumentSummary;
  pdfPath: string;
  mode: PdfSummaryMode;
  language: PdfSummaryLanguage;
  startPage?: number;
  endPage?: number;
  summary: PdfSummaryResult;
  allDocuments: DocumentSummary[];
}): Promise<StoredPdfSummaryRecord[]> {
  const {
    docId,
    docInfo,
    pdfPath,
    mode,
    language,
    startPage,
    endPage,
    summary,
    allDocuments,
  } = params;

  const targetKey = canonicalPdfKey(docInfo?.filename || pdfPath);
  const payloads: Array<Partial<StoredPdfSummaryRecord>> = [];
  const seenPaths = new Set<string>();

  const pushEntry = (dId: string, dPath: string, dInfo?: DocumentSummary) => {
    seenPaths.add(dPath);
    payloads.push({
      docId: dId,
      isPublic: true,
      pdfPath: dPath,
      pdfName: dInfo?.filename || dPath.split('/').pop() || 'document.pdf',
      folderId: dInfo?.folderId || '',
      folderName: dInfo?.folderName || '',
      mode,
      language,
      analyzedRange: summary.analyzedRange || 'पूरा कागजात',
      totalPages: Math.max(1, Math.trunc(summary.totalPages || 1)),
      fileSizeBytes: Math.max(0, Math.trunc(dInfo?.size || 0)),
      documentTitle: summary.documentTitle || dInfo?.filename || 'कानुनी कागजात',
      overview: summary.overview || 'सारांश उपलब्ध छ।',
      keyPoints: summary.keyPoints || [],
      importantSections: summary.importantSections || [],
      complianceAndDeadlines: summary.complianceAndDeadlines || [],
      schedulesOverview: summary.schedulesOverview || [],
      inputMethod: summary.inputMethod || 'pdf-multimodal',
      modelUsed: summary.modelUsed || 'gemini-4-hydrogen',
    });
  };

  pushEntry(docId, pdfPath, docInfo);

  if (targetKey && allDocuments && allDocuments.length > 0) {
    for (const sibling of allDocuments) {
      if (!sibling.path || seenPaths.has(sibling.path)) continue;
      if (canonicalPdfKey(sibling.filename || sibling.path) !== targetKey) continue;
      const siblingDocId = buildPdfSummaryDocId(
        sibling.path,
        mode,
        language,
        startPage,
        endPage
      );
      pushEntry(siblingDocId, sibling.path, sibling);
    }
  }

  const res = await postSummariesToServer({ pdfSummaries: payloads });
  return res.savedPdfs;
}

export async function saveDafaSummariesBatchToTurso(
  items: DafaSummaryItem[],
  existingMap?: Map<string, StoredDafaSummaryRecord>,
  options?: { skipGitHubSync?: boolean }
): Promise<StoredDafaSummaryRecord[]> {
  if (items.length === 0) return [];
  const mergedItems = items.map(item => {
    const prev = existingMap?.get(item.docId);
    if (!prev) return item;
    return {
      ...item,
      summaryNepali:
        item.summaryNepali && item.summaryNepali !== 'सारांश उपलब्ध छ।'
          ? item.summaryNepali
          : prev?.summaryNepali && prev.summaryNepali !== 'सारांश उपलब्ध छ।'
          ? prev.summaryNepali
          : item.updafaSummary || prev?.updafaSummary || item.summaryNepali || '',
      keyObligations:
        item.keyObligations && item.keyObligations.length > 0
          ? item.keyObligations
          : prev.keyObligations || [],
      updafaSummary: item.updafaSummary || prev.updafaSummary || '',
      updafaItems:
        item.updafaItems && item.updafaItems.length > 0
          ? item.updafaItems
          : prev.updafaItems || [],
    };
  });
  const savedAll: StoredDafaSummaryRecord[] = [];
  const CHUNK_SIZE = 50;
  for (let i = 0; i < mergedItems.length; i += CHUNK_SIZE) {
    const chunk = mergedItems.slice(i, i + CHUNK_SIZE);
    const isLast = i + CHUNK_SIZE >= mergedItems.length;
    const res = await postSummariesToServer({
      dafaSummaries: chunk,
      skipGitHubSync: options?.skipGitHubSync ?? !isLast,
    });
    savedAll.push(...res.savedDafas);
  }
  return savedAll;
}

export async function saveDafaSummariesAcrossFoldersToTurso(params: {
  items: DafaSummaryItem[];
  allRows: LegalRow[];
  existingMap?: Map<string, StoredDafaSummaryRecord>;
}): Promise<StoredDafaSummaryRecord[]> {
  const { items, allRows, existingMap } = params;
  if (items.length === 0) return [];

  const rowsByCanonical = new Map<string, LegalRow[]>();
  for (const r of allRows) {
    const cKey = canonicalPdfKey(r.pdf_name || r.pdf_path);
    if (!cKey) continue;
    if (!rowsByCanonical.has(cKey)) rowsByCanonical.set(cKey, []);
    rowsByCanonical.get(cKey)!.push(r);
  }

  const expandedMap = new Map<string, DafaSummaryItem>();
  for (const item of items) {
    expandedMap.set(item.docId, item);
    const cKey = canonicalPdfKey(item.pdfName || item.pdfPath);
    const candidateRows = cKey ? rowsByCanonical.get(cKey) || [] : [];
    const itemSec = (item.sectionId || '').trim();
    const itemAnu = (item.anusuchiId || '').trim();
    const itemPage = (item.titlePage || '').trim();
    const itemTitle = (item.titleName || '').trim();

    for (const r of candidateRows) {
      const rSec = (r.section_id || '').trim();
      const rAnu = (r.anusuchi_id || '').trim();
      const rPage = (r.title_page || r.anusuchi_print_page || '').trim();
      const rTitle = (r.title_name || '').trim();

      const matchesSection =
        itemSec || itemAnu
          ? rSec === itemSec && rAnu === itemAnu
          : rTitle === itemTitle && (!itemPage || !rPage || rPage === itemPage);

      if (!matchesSection) continue;

      const siblingDocId = buildDafaSummaryDocId(r);
      if (expandedMap.has(siblingDocId)) continue;

      expandedMap.set(siblingDocId, {
        ...item,
        docId: siblingDocId,
        pdfPath: r.pdf_path,
        pdfName: r.pdf_name,
        folderId: r.folder_id,
        sectionId: r.section_id || item.sectionId,
        titleName: r.title_name || item.titleName,
        titlePage: r.title_page || r.anusuchi_print_page || item.titlePage,
        recordType: r.type || item.recordType,
        anusuchiId: r.anusuchi_id || item.anusuchiId,
        anusuchiTitle: r.anusuchi_title || item.anusuchiTitle,
      });
    }
  }

  return saveDafaSummariesBatchToTurso(Array.from(expandedMap.values()), existingMap);
}

export async function migrateSummariesAndMetadataToTurso(params: {
  pdfSummaries: Array<Partial<StoredPdfSummaryRecord>>;
  dafaSummaries: Array<Partial<StoredDafaSummaryRecord>>;
  pdfMetadata: Array<Partial<TursoPdfMetadataRecord>>;
  onProgress?: (msg: string) => void;
}): Promise<{
  savedPdfCount: number;
  savedDafaCount: number;
  savedMetadataCount: number;
  githubSynced: boolean;
  githubError?: string;
}> {
  let savedPdfCount = 0;
  let savedDafaCount = 0;
  let savedMetadataCount = 0;
  let githubSynced = false;
  let githubError: string | undefined;

  const CHUNK_PDF = 40;
  const CHUNK_DAFA = 60;
  const CHUNK_META = 100;

  type BatchTask = {
    pdfSummaries?: Array<Partial<StoredPdfSummaryRecord>>;
    dafaSummaries?: Array<Partial<StoredDafaSummaryRecord>>;
    pdfMetadata?: Array<Partial<TursoPdfMetadataRecord>>;
    label: string;
  };
  const tasks: BatchTask[] = [];

  for (let i = 0; i < params.pdfSummaries.length; i += CHUNK_PDF) {
    tasks.push({
      pdfSummaries: params.pdfSummaries.slice(i, i + CHUNK_PDF),
      label: `PDF सारांश (${Math.min(i + CHUNK_PDF, params.pdfSummaries.length)}/${params.pdfSummaries.length})`,
    });
  }
  for (let i = 0; i < params.dafaSummaries.length; i += CHUNK_DAFA) {
    tasks.push({
      dafaSummaries: params.dafaSummaries.slice(i, i + CHUNK_DAFA),
      label: `दफा सारांश (${Math.min(i + CHUNK_DAFA, params.dafaSummaries.length)}/${params.dafaSummaries.length})`,
    });
  }
  for (let i = 0; i < params.pdfMetadata.length; i += CHUNK_META) {
    tasks.push({
      pdfMetadata: params.pdfMetadata.slice(i, i + CHUNK_META),
      label: `PDF विवरण (${Math.min(i + CHUNK_META, params.pdfMetadata.length)}/${params.pdfMetadata.length})`,
    });
  }

  if (tasks.length === 0) {
    return { savedPdfCount: 0, savedDafaCount: 0, savedMetadataCount: 0, githubSynced: false };
  }

  for (let idx = 0; idx < tasks.length; idx++) {
    const t = tasks[idx];
    const isLast = idx === tasks.length - 1;
    params.onProgress?.(`Turso मा सार्दै: ${t.label}...`);
    const res = await postSummariesToServer({
      pdfSummaries: t.pdfSummaries,
      dafaSummaries: t.dafaSummaries,
      pdfMetadata: t.pdfMetadata,
      skipGitHubSync: !isLast,
      commitMessage: isLast
        ? `Sync all old data to data/summaries.json & data/pdfs.json`
        : undefined,
    });
    savedPdfCount += res.savedPdfs.length;
    savedDafaCount += res.savedDafas.length;
    savedMetadataCount += res.savedMetadata.length;
    if (isLast) {
      githubSynced = res.githubSynced;
      githubError = res.githubError;
    }
  }

  return {
    savedPdfCount,
    savedDafaCount,
    savedMetadataCount,
    githubSynced,
    githubError,
  };
}

// ============================================================================
// Owner-Only Delete Operations
// ============================================================================

export async function deleteSummaryFromTurso(params: {
  targetType: 'pdf' | 'dafa' | 'metadata' | 'pdf_all';
  docId?: string;
  pdfPath?: string;
}): Promise<{ deletedCount: number; githubSynced: boolean; messageNe: string }> {
  const user = getActiveAuthUser();
  if (!user || !isCurrentUserOwner(user.uid)) {
    throw new Error('सारांश वा PDF डिलिट गर्ने अधिकार स्थायी Owner लाई मात्र छ।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/save-summary', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'डिलिट गर्न सकिएन।');
  }

  if (params.targetType === 'pdf' && params.docId) {
    await removeCachedCollectionRecord(IDB_PDF_CACHE_KEY, params.docId);
  } else if (params.targetType === 'dafa' && params.docId) {
    await removeCachedCollectionRecord(IDB_DAFA_CACHE_KEY, params.docId);
  } else if (params.targetType === 'pdf_all') {
    await fetchSummariesBundleFromServer(true).catch(() => null);
  }

  return {
    deletedCount: Number(data.deletedCount || 0),
    githubSynced: Boolean(data.githubSync?.synced),
    messageNe: String(data.messageNe || 'डिलिट गरियो।'),
  };
}

export async function triggerDailyBackupViaServer(): Promise<{
  backedUpAt: string;
  dateStr: string;
  allFilesSynced: boolean;
  counts: {
    pdfSummaries: number;
    dafaSummaries: number;
    pdfMetadata: number;
    admins: number;
  };
}> {
  const user = getActiveAuthUser();
  if (!user || !isCurrentUserOwner(user.uid)) {
    throw new Error('दैनिक ब्याकअप चलाउने अधिकार स्थायी Owner लाई मात्र छ।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/daily-backup', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'दैनिक ब्याकअप चलाउन सकिएन।');
  }
  return {
    backedUpAt: String(data.backedUpAt || ''),
    dateStr: String(data.dateStr || ''),
    allFilesSynced: Boolean(data.allFilesSynced),
    counts: data.counts || {
      pdfSummaries: 0,
      dafaSummaries: 0,
      pdfMetadata: 0,
      admins: 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Sabdakosh Dictionary Client Store (Turso + GitHub Sync + IDB Cache)
// ---------------------------------------------------------------------------

const SABDAKOSH_STATIC_SIG_KEY = 'sabdakosh_static_sig_v2';

function mergeSabdakoshWithTursoDelta(
  baseEntries: SabdakoshEntry[],
  tursoEntries: SabdakoshEntry[]
): SabdakoshEntry[] {
  if (!tursoEntries || tursoEntries.length === 0) return baseEntries;
  const byId = new Map<string, SabdakoshEntry>();
  for (const b of baseEntries) {
    if (b?.id) byId.set(b.id, b);
  }
  for (const t of tursoEntries) {
    if (t?.id) byId.set(t.id, t);
  }
  return hydrateSabdakoshEntries(Array.from(byId.values()));
}

async function fetchStaticSabdakoshSnapshot(): Promise<SabdakoshEntry[] | null> {
  if (typeof window === 'undefined') return null;
  try {
    const staticRes = await fetch('/data/sabdakosh.json', {
      headers: { Accept: 'application/json' },
    });
    if (!staticRes.ok) return null;
    const ct = staticRes.headers.get('content-type') || '';
    if (!ct.includes('application/json') && !ct.includes('text/plain')) return null;
    const json = (await staticRes.json()) as SabdakoshDataset;
    if (Array.isArray(json?.entries) && json.entries.length > 0) {
      const hydrated = hydrateSabdakoshEntries(json.entries);
      const sig = `${json.totalEntries || hydrated.length}:${json.updatedAt || ''}`;
      try {
        localStorage.setItem(SABDAKOSH_STATIC_SIG_KEY, sig);
      } catch {
        // ignore storage quota
      }
      await idbSet<CachedCollectionPayload<SabdakoshEntry>>(IDB_SABDAKOSH_CACHE_KEY, {
        records: hydrated,
        fetchedAt: Date.now(),
      }).catch(() => null);
      return hydrated;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchSabdakoshFromTursoOrStatic(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (entries: SabdakoshEntry[]) => void;
}): Promise<{
  entries: SabdakoshEntry[];
  source: 'turso' | 'github';
  totalEntries: number;
  sourcePdfName?: string;
  sourcePdfPath?: string;
}> {
  const cachedIdb = await idbGet<CachedCollectionPayload<SabdakoshEntry>>(
    IDB_SABDAKOSH_CACHE_KEY
  ).catch(() => null);

  let prevSig = '';
  try {
    prevSig = localStorage.getItem(SABDAKOSH_STATIC_SIG_KEY) || '';
  } catch {
    prevSig = '';
  }

  if (
    !options?.forceRefresh &&
    cachedIdb?.records &&
    cachedIdb.records.length >= 60000
  ) {
    const hydratedCached = hydrateSabdakoshEntries(cachedIdb.records);
    const isFresh =
      prevSig && Date.now() - cachedIdb.fetchedAt < DELTA_CHECK_MIN_INTERVAL_MS * 10;
    void (async () => {
      let currentBase = hydratedCached;
      if (!isFresh) {
        const staticEntries = await fetchStaticSabdakoshSnapshot();
        if (staticEntries && staticEntries.length > 0) {
          currentBase = staticEntries;
          if (staticEntries.length !== hydratedCached.length) {
            options?.onBackgroundUpdate?.(staticEntries);
          }
        }
        const { ok, data } = await safeFetchJson('/api/sabdakosh?tursoOnly=1');
        if (ok && data?.success && Array.isArray(data.entries) && data.entries.length > 0) {
          const merged = mergeSabdakoshWithTursoDelta(currentBase, data.entries);
          await idbSet<CachedCollectionPayload<SabdakoshEntry>>(IDB_SABDAKOSH_CACHE_KEY, {
            records: merged,
            fetchedAt: Date.now(),
          }).catch(() => null);
          options?.onBackgroundUpdate?.(merged);
        }
      }
    })();
    return {
      entries: hydratedCached,
      source: 'github',
      totalEntries: hydratedCached.length,
    };
  }

  // 1. First fast paint / full static snapshot from /data/sabdakosh.json
  const staticData = await fetchStaticSabdakoshSnapshot();

  // 2. Fetch Turso delta (when static exists) or full fallback if static failed
  try {
    const endpoint = staticData && staticData.length > 0 ? '/api/sabdakosh?tursoOnly=1' : '/api/sabdakosh';
    const { ok, data } = await safeFetchJson(endpoint);
    if (ok && data?.success && Array.isArray(data.entries)) {
      const finalEntries =
        staticData && staticData.length > 0
          ? mergeSabdakoshWithTursoDelta(staticData, data.entries)
          : hydrateSabdakoshEntries(data.entries);
      if (finalEntries.length > 0) {
        try {
          localStorage.setItem(SABDAKOSH_STATIC_SIG_KEY, `${finalEntries.length}:turso`);
        } catch {
          // ignore storage quota
        }
        await idbSet<CachedCollectionPayload<SabdakoshEntry>>(IDB_SABDAKOSH_CACHE_KEY, {
          records: finalEntries,
          fetchedAt: Date.now(),
        }).catch(() => null);
        return {
          entries: finalEntries,
          source: data.source || 'turso',
          totalEntries: finalEntries.length,
          sourcePdfName: data.sourcePdfName,
          sourcePdfPath: data.sourcePdfPath,
        };
      }
    }
  } catch {
    // Fall back to static
  }

  return {
    entries: staticData || [],
    source: 'github',
    totalEntries: (staticData || []).length,
  };
}

export async function saveSabdakoshEntriesViaServer(payload: {
  entries: Partial<SabdakoshEntry>[];
  sourcePdfName?: string;
  sourcePdfPath?: string;
  commitMessage?: string;
}): Promise<{
  savedCount: number;
  totalEntries: number;
  githubSynced: boolean;
}> {
  const user = getActiveAuthUser();
  if (!user) {
    throw new Error('प्रमाणीकरण आवश्यक छ। कृपया पहिले Google Sign-In गर्नुहोस्।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/sabdakosh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'शब्दकोश सेभ गर्न सकिएन।');
  }

  // Refresh local IDB cache
  void fetchSabdakoshFromTursoOrStatic({ forceRefresh: true });

  return {
    savedCount: Number(data.savedCount || 0),
    totalEntries: Number(data.totalEntries || 0),
    githubSynced: Boolean(data.githubSync?.synced),
  };
}

export async function deleteSabdakoshEntryViaServer(id: string): Promise<{
  deleted: boolean;
  totalEntries: number;
  githubSynced: boolean;
}> {
  const user = getActiveAuthUser();
  if (!user) {
    throw new Error('प्रमाणीकरण आवश्यक छ। कृपया पहिले Google Sign-In गर्नुहोस्।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/sabdakosh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action: 'delete', id }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'शब्दकोश मेटाउन सकिएन।');
  }

  void fetchSabdakoshFromTursoOrStatic({ forceRefresh: true });

  return {
    deleted: Boolean(data.deleted),
    totalEntries: Number(data.totalEntries || 0),
    githubSynced: Boolean(data.githubSync?.synced),
  };
}

export async function syncSabdakoshGitHubViaServer(): Promise<{
  synced: boolean;
  totalEntries: number;
  message?: string;
}> {
  const user = getActiveAuthUser();
  if (!user) {
    throw new Error('प्रमाणीकरण आवश्यक छ। कृपया पहिले Google Sign-In गर्नुहोस्।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/sabdakosh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action: 'sync-github' }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'GitHub सिंक गर्न सकिएन।');
  }
  return {
    synced: Boolean(data.githubSync?.synced),
    totalEntries: Number(data.totalEntries || 0),
    message: data.githubSync?.error || 'GitHub सिंक सफल भयो।',
  };
}

export async function extractSabdakoshPdfPagesViaServer(params: {
  pdfPath?: string;
  startPage?: number;
  endPage?: number;
  maxPages?: number;
  outputFormat?: 'text' | 'json';
}): Promise<{
  totalPages: number;
  extractedPages: Array<{ pageNumber: number; text: string }>;
  promptTemplate: string;
}> {
  const user = getActiveAuthUser();
  if (!user) {
    throw new Error('प्रमाणीकरण आवश्यक छ। कृपया पहिले Google Sign-In गर्नुहोस्।');
  }
  const idToken = await user.getIdToken();
  const { ok, data } = await safeFetchJson('/api/sabdakosh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ action: 'extract-pages', ...params }),
  });
  if (!ok || !data?.success) {
    throw new Error(data?.error || 'PDF पृष्ठ निकाल्न सकिएन।');
  }
  return {
    totalPages: Number(data.totalPages || 0),
    extractedPages: Array.isArray(data.extractedPages) ? data.extractedPages : [],
    promptTemplate: String(data.promptTemplate || ''),
  };
}

