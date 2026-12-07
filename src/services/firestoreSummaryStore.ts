import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  DafaSummaryItem,
  DocumentSummary,
  LegalRow,
  PdfSubmissionRecord,
  PdfSummaryLanguage,
  PdfSummaryMode,
  PdfSummaryResult,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  fetchAuthRoleFromServer,
  isCurrentUserAdminOrOwner,
  type TursoPdfMetadataRecord,
} from './tursoSummaryStore';
import { canonicalPdfKey } from '../utils/urlUtils';
import {
  idbGet,
  idbSet,
  type CachedCollectionPayload,
} from '../utils/indexedDbCache';

const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours client cache for large dafa_summaries collection
const PDF_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes client cache for lightweight pdf_summaries collection
const IDB_PDF_CACHE_KEY = 'firestore_pdf_summaries_v1';
const IDB_DAFA_CACHE_KEY = 'firestore_dafa_summaries_v1';
const IDB_PDF_FALLBACK_KEY = 'fallback_pdf_summaries_v1';
const IDB_DAFA_FALLBACK_KEY = 'fallback_dafa_summaries_v1';

function mergeByDocId<T extends { docId: string }>(...lists: T[][]): T[] {
  const map = new Map<string, T>();
  for (const list of lists) {
    for (const item of list) {
      if (item && item.docId) {
        map.set(item.docId, item);
      }
    }
  }
  return Array.from(map.values());
}

async function upsertCachedCollectionRecords<T extends { docId: string }>(
  cacheKey: string,
  newRecords: T[]
): Promise<void> {
  if (newRecords.length === 0) return;
  try {
    const existing = await idbGet<CachedCollectionPayload<T>>(cacheKey);
    const merged = mergeByDocId(existing?.records || [], newRecords);
    await idbSet<CachedCollectionPayload<T>>(cacheKey, {
      records: merged,
      fetchedAt: existing?.fetchedAt || Date.now(),
    });
  } catch {
    // Non-fatal client cache error
  }
}

export function isAuthorizedMasterUser(
  user: { uid?: string; email?: string | null; emailVerified?: boolean | null } | null | undefined
): boolean {
  if (!user || !user.emailVerified || !user.uid) return false;
  return isCurrentUserAdminOrOwner(user.uid);
}

export async function checkIsAdminOrOwner(
  user: {
    uid?: string;
    email?: string | null;
    emailVerified?: boolean | null;
    getIdToken?: () => Promise<string>;
  } | null | undefined
): Promise<boolean> {
  if (!user || !user.emailVerified || !user.uid) return false;
  if (typeof user.getIdToken === 'function') {
    const role = await fetchAuthRoleFromServer({
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      getIdToken: () => user.getIdToken!(),
    });
    return Boolean(role?.isAdminOrOwner);
  }
  return isCurrentUserAdminOrOwner(user.uid);
}

export interface AdminDirectoryEntry {
  uid: string;
  email: string;
  createdAt?: unknown;
}

export async function listAdminEntriesFromFirestore(): Promise<AdminDirectoryEntry[]> {
  try {
    const snap = await getDocs(collection(db, 'admins'));
    return snap.docs
      .map(d => d.data() as AdminDirectoryEntry)
      .filter(x => Boolean(x?.uid && x?.email));
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      return [];
    }
    throw error;
  }
}

export async function addAdminEntryInFirestore(params: {
  uid: string;
  email: string;
}): Promise<AdminDirectoryEntry> {
  const cleanUid = clampStr(params.uid.trim(), 128);
  const cleanEmail = clampStr(params.email.trim().toLowerCase(), 254);
  if (!/^[a-zA-Z0-9_\-]+$/.test(cleanUid)) {
    throw new Error('अमान्य Firebase UID (अक्षर, अंक, _ वा - मात्र हुनुपर्छ)।');
  }
  if (!cleanEmail.includes('@') || cleanEmail.length < 3) {
    throw new Error('कृपया मान्य इमेल ठेगाना लेख्नुहोस्।');
  }
  const docPath = `admins/${cleanUid}`;
  try {
    await setDoc(doc(db, 'admins', cleanUid), {
      uid: cleanUid,
      email: cleanEmail,
      createdAt: serverTimestamp(),
    });
    return { uid: cleanUid, email: cleanEmail, createdAt: new Date().toISOString() };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function removeAdminEntryInFirestore(uid: string): Promise<void> {
  const cleanUid = clampStr(uid.trim(), 128);
  const docPath = `admins/${cleanUid}`;
  try {
    await deleteDoc(doc(db, 'admins', cleanUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

function serializeLegacyTimestamp(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      try {
        return (obj.toDate as () => Date)().toISOString();
      } catch {
        return '';
      }
    }
    if (typeof obj.seconds === 'number') {
      return new Date(obj.seconds * 1000).toISOString();
    }
  }
  return '';
}

export interface LegacyFirestoreMigrationBundle {
  exportedAt: string;
  projectId: string;
  admins: Array<{ email: string; uid: string; createdAt?: string }>;
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfSubmissions: PdfSubmissionRecord[];
  pdfMetadata: Array<Partial<TursoPdfMetadataRecord>>;
  warnings: string[];
}

export async function fetchLegacyFirestoreDataForMigration(): Promise<LegacyFirestoreMigrationBundle> {
  const warnings: string[] = [];
  let admins: Array<{ email: string; uid: string; createdAt?: string }> = [];
  let pdfSummaries: StoredPdfSummaryRecord[] = [];
  let dafaSummaries: StoredDafaSummaryRecord[] = [];
  let pdfSubmissions: PdfSubmissionRecord[] = [];

  try {
    const snap = await getDocs(collection(db, 'admins'));
    admins = snap.docs
      .map(d => {
        const data = d.data() as Record<string, any>;
        return {
          email: String(data?.email || '').trim().toLowerCase(),
          uid: String(data?.uid || d.id || '').trim(),
          createdAt: serializeLegacyTimestamp(data?.createdAt) || new Date().toISOString(),
        };
      })
      .filter(a => Boolean(a.email));
  } catch (err: any) {
    warnings.push(`Firestore admins पढ्न सकिएन: ${err?.message || 'permission/quota error'}`);
  }

  try {
    const snap = await getDocs(collection(db, 'pdf_summaries'));
    pdfSummaries = snap.docs.map(d => {
      const data = d.data() as Record<string, any>;
      return {
        ...data,
        docId: String(data?.docId || d.id),
        createdAt: serializeLegacyTimestamp(data?.createdAt) || undefined,
        updatedAt: serializeLegacyTimestamp(data?.updatedAt) || undefined,
      } as StoredPdfSummaryRecord;
    });
  } catch (err: any) {
    warnings.push(`Firestore pdf_summaries पढ्न सकिएन: ${err?.message || 'permission/quota error'}`);
  }

  try {
    const snap = await getDocs(collection(db, 'dafa_summaries'));
    dafaSummaries = snap.docs.map(d => {
      const data = d.data() as Record<string, any>;
      return {
        ...data,
        docId: String(data?.docId || d.id),
        createdAt: serializeLegacyTimestamp(data?.createdAt) || undefined,
        updatedAt: serializeLegacyTimestamp(data?.updatedAt) || undefined,
      } as StoredDafaSummaryRecord;
    });
  } catch (err: any) {
    warnings.push(`Firestore dafa_summaries पढ्न सकिएन: ${err?.message || 'permission/quota error'}`);
  }

  try {
    const snap = await getDocs(collection(db, 'pdf_submissions'));
    pdfSubmissions = snap.docs.map(d => {
      const data = d.data() as Record<string, any>;
      return {
        ...data,
        submissionId: String(data?.submissionId || d.id),
        createdAt: serializeLegacyTimestamp(data?.createdAt) || undefined,
        updatedAt: serializeLegacyTimestamp(data?.updatedAt) || undefined,
      } as PdfSubmissionRecord;
    });
  } catch (err: any) {
    warnings.push(`Firestore pdf_submissions पढ्न सकिएन: ${err?.message || 'permission/quota error'}`);
  }

  const metaByPath = new Map<string, Partial<TursoPdfMetadataRecord>>();
  for (const sub of pdfSubmissions) {
    const targetPath = String(sub.targetPdfPath || '').trim();
    if (!targetPath) continue;
    if (sub.status === 'rejected') continue;
    metaByPath.set(targetPath, {
      path: targetPath,
      folderId: sub.folderId || '',
      folderName: sub.folderName || '',
      subfolderName: sub.subfolderName || '',
      filename: sub.pdfName || targetPath.split('/').pop() || 'document.pdf',
      size: Number(sub.fileSizeBytes || 0),
      category: sub.folderName || '',
      description: sub.lawTitle || sub.amendmentLabel || '',
      amendmentLabel: sub.amendmentLabel || '',
      issueDateBs: sub.issueDateBs || '',
      submissionId: sub.submissionId || '',
      submissionType: sub.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
      approvedAtIso: serializeLegacyTimestamp(sub.updatedAt) || serializeLegacyTimestamp(sub.createdAt),
      updatedByUid: sub.reviewedByUid || sub.submittedByUid || '',
      createdAt: serializeLegacyTimestamp(sub.createdAt),
      updatedAt: serializeLegacyTimestamp(sub.updatedAt),
    });
  }

  return {
    exportedAt: new Date().toISOString(),
    projectId: firebaseConfig.projectId,
    admins,
    pdfSummaries,
    dafaSummaries,
    pdfSubmissions,
    pdfMetadata: Array.from(metaByPath.values()),
    warnings,
  };
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

import {
  buildPdfSummaryDocId,
  buildDafaSummaryDocId,
} from '../utils/summaryDocIds';

export { buildPdfSummaryDocId, buildDafaSummaryDocId };

function clampStr(val: string | undefined | null, maxLen: number): string {
  const s = String(val ?? '');
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export function isFirestoreQuotaError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('free daily read units') ||
    msg.includes('free daily write units')
  );
}

export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

export async function getCachedPdfSummary(
  docId: string
): Promise<StoredPdfSummaryRecord | null> {
  const path = `pdf_summaries/${docId}`;
  try {
    const snap = await getDoc(doc(db, 'pdf_summaries', docId));
    if (!snap.exists()) return null;
    return snap.data() as StoredPdfSummaryRecord;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] getCachedPdfSummary quota exceeded for today:', docId);
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

let pdfSyncInFlight: Promise<StoredPdfSummaryRecord[]> | null = null;
let dafaSyncInFlight: Promise<StoredDafaSummaryRecord[]> | null = null;

export async function listAllCachedPdfSummaries(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (records: StoredPdfSummaryRecord[]) => void;
}): Promise<StoredPdfSummaryRecord[]> {
  let fallbackRecords: StoredPdfSummaryRecord[] = [];
  try {
    const idbFallback = await idbGet<StoredPdfSummaryRecord[]>(IDB_PDF_FALLBACK_KEY);
    if (Array.isArray(idbFallback) && idbFallback.length > 0) {
      fallbackRecords = idbFallback;
    }
    if (typeof window !== 'undefined') {
      const localFallback = window.sessionStorage.getItem('fallback_saved_pdf_summaries');
      if (localFallback) {
        fallbackRecords = mergeByDocId(fallbackRecords, JSON.parse(localFallback));
      }
    }
  } catch {
    // ignore
  }

  const cachedIdb = await idbGet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY);
  const hasCached = Boolean(cachedIdb && Array.isArray(cachedIdb.records) && cachedIdb.records.length > 0);
  const isFresh = Boolean(hasCached && cachedIdb && Date.now() - cachedIdb.fetchedAt < PDF_CACHE_TTL_MS);

  const runRemoteSync = async (): Promise<StoredPdfSummaryRecord[]> => {
    if (pdfSyncInFlight) return pdfSyncInFlight;
    pdfSyncInFlight = (async () => {
      try {
        const q = query(collection(db, 'pdf_summaries'), where('isPublic', '==', true));
        const snap = await getDocs(q);
        const results = snap.docs.map(d => d.data() as StoredPdfSummaryRecord);
        await idbSet<CachedCollectionPayload<StoredPdfSummaryRecord>>(IDB_PDF_CACHE_KEY, {
          records: results,
          fetchedAt: Date.now(),
        });
        const merged = mergeByDocId(results, fallbackRecords);
        try {
          if (typeof window !== 'undefined' && merged.length > 0 && merged.length < 300) {
            window.sessionStorage.setItem('cached_firestore_pdf_summaries', JSON.stringify(merged));
          }
        } catch {
          // ignore
        }
        return merged;
      } catch (error) {
        console.warn('[Firestore] pdf_summaries sync skipped/fallback:', error);
        if (hasCached && cachedIdb?.records) {
          return mergeByDocId(cachedIdb.records, fallbackRecords);
        }
        try {
          const local =
            typeof window !== 'undefined'
              ? window.sessionStorage.getItem('cached_firestore_pdf_summaries')
              : null;
          if (local) return mergeByDocId(JSON.parse(local), fallbackRecords);
        } catch {
          // ignore
        }
        return fallbackRecords;
      } finally {
        pdfSyncInFlight = null;
      }
    })();
    return pdfSyncInFlight;
  };

  if (!options?.forceRefresh && hasCached && cachedIdb?.records) {
    const immediate = mergeByDocId(cachedIdb.records, fallbackRecords);
    if (!isFresh) {
      void runRemoteSync().then(fresh => {
        if (fresh.length > 0) options?.onBackgroundUpdate?.(fresh);
      });
    }
    return immediate;
  }

  return runRemoteSync();
}

export async function savePdfSummaryToFirestore(params: {
  docId: string;
  docInfo?: DocumentSummary;
  pdfPath: string;
  mode: PdfSummaryMode;
  language: PdfSummaryLanguage;
  summary: PdfSummaryResult;
}): Promise<StoredPdfSummaryRecord> {
  const user = auth.currentUser;
  if (!user || !isAuthorizedMasterUser(user)) {
    throw new Error(
      'मास्टर स्टोरमा सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
    );
  }

  const { docId, docInfo, pdfPath, mode, language, summary } = params;
  const docPath = `pdf_summaries/${docId}`;
  try {
    const ref = doc(db, 'pdf_summaries', docId);
    const existingSnap = await getDoc(ref);
    const existingData = existingSnap.exists() ? (existingSnap.data() as StoredPdfSummaryRecord) : null;

    const payload = {
      docId,
      isPublic: true,
      pdfPath: existingData ? existingData.pdfPath : clampStr(pdfPath, 500),
      pdfName: existingData
        ? existingData.pdfName
        : clampStr(docInfo?.filename || pdfPath.split('/').pop() || 'document.pdf', 300),
      folderId: existingData ? existingData.folderId : clampStr(docInfo?.folderId || '', 30),
      folderName: existingData ? existingData.folderName : clampStr(docInfo?.folderName || '', 200),
      mode: existingData ? existingData.mode : mode,
      language: existingData ? existingData.language : language,
      analyzedRange: clampStr(summary.analyzedRange || 'पूरा कागजात', 150),
      totalPages: Math.max(1, Math.min(10000, Math.trunc(summary.totalPages || 1))),
      fileSizeBytes: Math.max(0, Math.min(200000000, Math.trunc(docInfo?.size || 0))),
      documentTitle: clampStr(summary.documentTitle || docInfo?.filename || 'कानुनी कागजात', 500),
      overview: clampStr(summary.overview || 'सारांश उपलब्ध छ।', 12000),
      keyPoints: (summary.keyPoints || []).slice(0, 30).map(s => clampStr(s, 1000)),
      importantSections: (summary.importantSections || []).slice(0, 40).map(sec => ({
        reference: clampStr(sec.reference, 120),
        title: clampStr(sec.title, 300),
        summary: clampStr(sec.summary, 1500),
        page: clampStr(sec.page, 30),
      })),
      complianceAndDeadlines: (summary.complianceAndDeadlines || [])
        .slice(0, 40)
        .map(s => clampStr(s, 1000)),
      schedulesOverview: (summary.schedulesOverview || []).slice(0, 40).map(s => clampStr(s, 1000)),
      inputMethod: summary.inputMethod || 'pdf-multimodal',
      modelUsed: clampStr(summary.modelUsed || 'gemini-4-hydrogen', 100),
      updatedByUid: user.uid,
      createdAt: existingData?.createdAt ?? serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(ref, payload);
    const savedRecord: StoredPdfSummaryRecord = {
      ...payload,
      createdAt: (existingData?.createdAt ?? new Date().toISOString()) as any,
      updatedAt: new Date().toISOString() as any,
    };
    await upsertCachedCollectionRecords(IDB_PDF_CACHE_KEY, [savedRecord]);
    return savedRecord;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore Quota Fallback] savePdfSummaryToFirestore quota exceeded, saving to local cache:', docId);
      const fallbackRecord: StoredPdfSummaryRecord = {
        docId,
        isPublic: true,
        pdfPath: clampStr(pdfPath, 500),
        pdfName: clampStr(docInfo?.filename || pdfPath.split('/').pop() || 'document.pdf', 300),
        folderId: clampStr(docInfo?.folderId || '', 30),
        folderName: clampStr(docInfo?.folderName || '', 200),
        mode,
        language,
        analyzedRange: clampStr(summary.analyzedRange || 'पूरा कागजात', 150),
        totalPages: Math.max(1, Math.min(10000, Math.trunc(summary.totalPages || 1))),
        fileSizeBytes: Math.max(0, Math.min(200000000, Math.trunc(docInfo?.size || 0))),
        documentTitle: clampStr(summary.documentTitle || docInfo?.filename || 'कानुनी कागजात', 500),
        overview: clampStr(summary.overview || 'सारांश उपलब्ध छ।', 12000),
        keyPoints: (summary.keyPoints || []).slice(0, 30).map(s => clampStr(s, 1000)),
        importantSections: (summary.importantSections || []).slice(0, 40).map(sec => ({
          reference: clampStr(sec.reference, 120),
          title: clampStr(sec.title, 300),
          summary: clampStr(sec.summary, 1500),
          page: clampStr(sec.page, 30),
        })),
        complianceAndDeadlines: (summary.complianceAndDeadlines || []).slice(0, 40).map(s => clampStr(s, 1000)),
        schedulesOverview: (summary.schedulesOverview || []).slice(0, 40).map(s => clampStr(s, 1000)),
        inputMethod: summary.inputMethod || 'pdf-multimodal',
        modelUsed: clampStr(summary.modelUsed || 'gemini-4-hydrogen', 100),
        updatedByUid: user.uid,
        createdAt: new Date().toISOString() as any,
        updatedAt: new Date().toISOString() as any,
      };
      try {
        const existingIdbFallback = (await idbGet<StoredPdfSummaryRecord[]>(IDB_PDF_FALLBACK_KEY)) || [];
        await idbSet(IDB_PDF_FALLBACK_KEY, mergeByDocId(existingIdbFallback, [fallbackRecord]));
        if (typeof window !== 'undefined') {
          const existingLocal = JSON.parse(window.sessionStorage.getItem('fallback_saved_pdf_summaries') || '[]');
          existingLocal.push(fallbackRecord);
          window.sessionStorage.setItem('fallback_saved_pdf_summaries', JSON.stringify(existingLocal));
        }
      } catch {
        // ignore
      }
      return fallbackRecord;
    }
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function savePdfSummaryAcrossFoldersToFirestore(params: {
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

  const primarySaved = await savePdfSummaryToFirestore({
    docId,
    docInfo,
    pdfPath,
    mode,
    language,
    summary,
  });

  const targetKey = canonicalPdfKey(docInfo?.filename || pdfPath);
  if (!targetKey || !allDocuments || allDocuments.length === 0) {
    return [primarySaved];
  }

  const savedList: StoredPdfSummaryRecord[] = [primarySaved];
  const seenPaths = new Set<string>([pdfPath]);

  for (const sibling of allDocuments) {
    if (!sibling.path || seenPaths.has(sibling.path)) continue;
    if (canonicalPdfKey(sibling.filename || sibling.path) !== targetKey) continue;
    seenPaths.add(sibling.path);

    const siblingDocId = buildPdfSummaryDocId(
      sibling.path,
      mode,
      language,
      startPage,
      endPage
    );
    try {
      const siblingSaved = await savePdfSummaryToFirestore({
        docId: siblingDocId,
        docInfo: sibling,
        pdfPath: sibling.path,
        mode,
        language,
        summary,
      });
      savedList.push(siblingSaved);
    } catch {
      // Non-fatal if a sibling write transiently fails; primary succeeded
    }
  }

  return savedList;
}

export async function getCachedDafaSummary(
  dafaId: string
): Promise<StoredDafaSummaryRecord | null> {
  const path = `dafa_summaries/${dafaId}`;
  try {
    const snap = await getDoc(doc(db, 'dafa_summaries', dafaId));
    if (!snap.exists()) return null;
    return snap.data() as StoredDafaSummaryRecord;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] getCachedDafaSummary quota reached limit for today:', dafaId);
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listAllCachedDafaSummaries(options?: {
  forceRefresh?: boolean;
  onBackgroundUpdate?: (records: StoredDafaSummaryRecord[]) => void;
}): Promise<StoredDafaSummaryRecord[]> {
  let fallbackRecords: StoredDafaSummaryRecord[] = [];
  try {
    const idbFallback = await idbGet<StoredDafaSummaryRecord[]>(IDB_DAFA_FALLBACK_KEY);
    if (Array.isArray(idbFallback) && idbFallback.length > 0) {
      fallbackRecords = idbFallback;
    }
  } catch {
    // ignore
  }

  const cachedIdb = await idbGet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY);
  const hasCached = Boolean(cachedIdb && Array.isArray(cachedIdb.records) && cachedIdb.records.length > 0);
  const isFresh = Boolean(hasCached && cachedIdb && Date.now() - cachedIdb.fetchedAt < CACHE_TTL_MS);

  const runRemoteSync = async (): Promise<StoredDafaSummaryRecord[]> => {
    if (dafaSyncInFlight) return dafaSyncInFlight;
    dafaSyncInFlight = (async () => {
      try {
        const q = query(collection(db, 'dafa_summaries'), where('isPublic', '==', true));
        const snap = await getDocs(q);
        const results = snap.docs.map(d => d.data() as StoredDafaSummaryRecord);
        await idbSet<CachedCollectionPayload<StoredDafaSummaryRecord>>(IDB_DAFA_CACHE_KEY, {
          records: results,
          fetchedAt: Date.now(),
        });
        return mergeByDocId(results, fallbackRecords);
      } catch (error) {
        console.warn('[Firestore] dafa_summaries sync skipped/fallback:', error);
        if (hasCached && cachedIdb?.records) {
          return mergeByDocId(cachedIdb.records, fallbackRecords);
        }
        try {
          const local =
            typeof window !== 'undefined'
              ? window.sessionStorage.getItem('cached_firestore_dafa_summaries')
              : null;
          if (local) return mergeByDocId(JSON.parse(local), fallbackRecords);
        } catch {
          // ignore
        }
        return fallbackRecords;
      } finally {
        dafaSyncInFlight = null;
      }
    })();
    return dafaSyncInFlight;
  };

  if (!options?.forceRefresh && hasCached && cachedIdb?.records) {
    const immediate = mergeByDocId(cachedIdb.records, fallbackRecords);
    if (!isFresh) {
      void runRemoteSync().then(fresh => {
        if (fresh.length > 0) options?.onBackgroundUpdate?.(fresh);
      });
    }
    return immediate;
  }

  return runRemoteSync();
}

function toFirestoreTimestamp(val: unknown): Timestamp | null {
  if (!val || typeof val !== 'object') return null;
  const obj = val as Record<string, unknown>;
  if (typeof obj.toDate === 'function') {
    return val as Timestamp;
  }
  if (typeof obj.seconds === 'number' && typeof obj.nanoseconds === 'number') {
    return new Timestamp(obj.seconds, obj.nanoseconds);
  }
  return null;
}

export async function saveDafaSummariesBatchToFirestore(
  items: DafaSummaryItem[],
  existingMap?: Map<string, StoredDafaSummaryRecord>,
  options?: { skipExistenceCheck?: boolean }
): Promise<StoredDafaSummaryRecord[]> {
  const user = auth.currentUser;
  if (!user || !isAuthorizedMasterUser(user)) {
    throw new Error(
      'मास्टर स्टोरमा दफा सारांश सेभ गर्ने अनुमति प्रमाणित Owner वा Admin लाई मात्र छ।'
    );
  }
  if (items.length === 0) return [];

  const savedRecords: StoredDafaSummaryRecord[] = [];
  const CHUNK_SIZE = 100;
  const skipExistenceCheck = Boolean(options?.skipExistenceCheck);

  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    const path = 'dafa_summaries';

    try {
      const resolvedExisting = await Promise.all(
        chunk.map(async item => {
          const ref = doc(db, 'dafa_summaries', item.docId);
          const fromMap = existingMap?.get(item.docId) || null;
          const mapTs = fromMap ? toFirestoreTimestamp(fromMap.createdAt) : null;
          if (fromMap && mapTs) {
            return { item, ref, existingData: { ...fromMap, createdAt: mapTs as any } };
          }
          if (skipExistenceCheck) {
            return { item, ref, existingData: null };
          }
          const snap = await getDoc(ref);
          const liveData = snap.exists() ? (snap.data() as StoredDafaSummaryRecord) : null;
          const liveTs = liveData ? toFirestoreTimestamp(liveData.createdAt) : null;
          return {
            item,
            ref,
            existingData: liveData && liveTs ? { ...liveData, createdAt: liveTs as any } : null,
          };
        })
      );

      const chunkLocalRecords: StoredDafaSummaryRecord[] = [];
      for (const { item, ref, existingData } of resolvedExisting) {
        const record = {
          docId: item.docId,
          isPublic: true,
          pdfPath: existingData ? existingData.pdfPath : clampStr(item.pdfPath, 500),
          pdfName: existingData ? existingData.pdfName : clampStr(item.pdfName, 300),
          folderId: existingData ? existingData.folderId : clampStr(item.folderId, 30),
          sectionId: existingData ? existingData.sectionId : clampStr(item.sectionId, 120),
          titleName: existingData ? existingData.titleName : clampStr(item.titleName, 600),
          titlePage: existingData ? existingData.titlePage : clampStr(item.titlePage, 30),
          recordType: existingData ? existingData.recordType : clampStr(item.recordType, 60),
          anusuchiId: existingData ? existingData.anusuchiId : clampStr(item.anusuchiId, 120),
          anusuchiTitle: existingData ? existingData.anusuchiTitle : clampStr(item.anusuchiTitle, 600),
          summaryNepali: clampStr(item.summaryNepali || 'सारांश उपलब्ध छ।', 3000),
          keyObligations: (item.keyObligations || []).slice(0, 15).map(s => clampStr(s, 500)),
          updafaSummary: clampStr(item.updafaSummary || existingData?.updafaSummary || '', 3000),
          updafaItems: (item.updafaItems && item.updafaItems.length > 0
            ? item.updafaItems
            : existingData?.updafaItems || []
          ).slice(0, 25),
          modelUsed: clampStr(item.modelUsed || 'gemini-4-hydrogen', 100),
          updatedByUid: user.uid,
          createdAt: existingData?.createdAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        batch.set(ref, record);
        const localRec: StoredDafaSummaryRecord = {
          ...(record as StoredDafaSummaryRecord),
          createdAt: (existingData?.createdAt ?? Timestamp.now()) as any,
          updatedAt: Timestamp.now() as any,
        };
        savedRecords.push(localRec);
        chunkLocalRecords.push(localRec);
      }

      await batch.commit();
      await upsertCachedCollectionRecords(IDB_DAFA_CACHE_KEY, chunkLocalRecords);
    } catch (error) {
      if (isFirestoreQuotaError(error)) {
        const fallbackBatch: StoredDafaSummaryRecord[] = chunk.map(item => ({
          docId: item.docId,
          isPublic: true,
          pdfPath: clampStr(item.pdfPath, 500),
          pdfName: clampStr(item.pdfName, 300),
          folderId: clampStr(item.folderId, 30),
          sectionId: clampStr(item.sectionId, 120),
          titleName: clampStr(item.titleName, 600),
          titlePage: clampStr(item.titlePage, 30),
          recordType: clampStr(item.recordType, 60),
          anusuchiId: clampStr(item.anusuchiId, 120),
          anusuchiTitle: clampStr(item.anusuchiTitle, 600),
          summaryNepali: clampStr(item.summaryNepali || 'सारांश उपलब्ध छ।', 3000),
          keyObligations: (item.keyObligations || []).slice(0, 15).map(s => clampStr(s, 500)),
          updafaSummary: clampStr(item.updafaSummary || '', 3000),
          updafaItems: (item.updafaItems || []).slice(0, 25),
          modelUsed: clampStr(item.modelUsed || 'gemini-4-hydrogen', 100),
          updatedByUid: user.uid,
          createdAt: new Date().toISOString() as any,
          updatedAt: new Date().toISOString() as any,
        }));
        try {
          const existingIdbFallback = (await idbGet<StoredDafaSummaryRecord[]>(IDB_DAFA_FALLBACK_KEY)) || [];
          await idbSet(IDB_DAFA_FALLBACK_KEY, mergeByDocId(existingIdbFallback, fallbackBatch));
        } catch {
          // ignore
        }
        savedRecords.push(...fallbackBatch);
        console.warn('[Firestore Quota Fallback] saveDafaSummariesBatchToFirestore quota exceeded, saved chunk to IndexedDB local cache.');
        continue;
      }
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  return savedRecords;
}

export async function saveDafaSummariesAcrossFoldersToFirestore(params: {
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
        (itemSec || itemAnu)
          ? rSec === itemSec && rAnu === itemAnu && (!itemPage || !rPage || rPage === itemPage)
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

  return saveDafaSummariesBatchToFirestore(Array.from(expandedMap.values()), existingMap);
}
