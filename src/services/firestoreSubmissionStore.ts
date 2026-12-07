import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import type { PdfSubmissionRecord, PdfSubmissionType } from '../types';
import {
  handleFirestoreError,
  isAuthorizedMasterUser,
  isFirestoreQuotaError,
  OperationType,
} from './firestoreSummaryStore';

const COLLECTION_NAME = 'pdf_submissions';

function clampStr(val: string | undefined | null, maxLen: number): string {
  const s = String(val ?? '');
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export async function createPdfSubmissionInFirestore(input: {
  submissionId: string;
  folderId: string;
  folderName: string;
  subfolderName: string;
  pdfName: string;
  targetPdfPath: string;
  lawTitle: string;
  amendmentLabel: string;
  issueDateBs: string;
  submissionType: PdfSubmissionType;
  stagingId: string;
  fileSizeBytes: number;
  totalPages: number;
}): Promise<PdfSubmissionRecord | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('PDF अपलोड गर्न कृपया पहिले Google Sign-In गर्नुहोस्।');
  }

  const docPath = `${COLLECTION_NAME}/${input.submissionId}`;
  const payload: PdfSubmissionRecord = {
    submissionId: clampStr(input.submissionId, 128),
    folderId: clampStr(input.folderId, 30),
    folderName: clampStr(input.folderName, 200),
    subfolderName: clampStr(input.subfolderName, 200),
    pdfName: clampStr(input.pdfName, 300),
    targetPdfPath: clampStr(input.targetPdfPath, 500),
    lawTitle: clampStr(input.lawTitle, 250),
    amendmentLabel: clampStr(input.amendmentLabel, 120),
    issueDateBs: clampStr(input.issueDateBs, 20),
    submissionType: input.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
    stagingId: clampStr(input.stagingId, 128),
    fileSizeBytes: Math.max(100, Math.min(31457280, Math.trunc(input.fileSizeBytes || 0))),
    totalPages: Math.max(1, Math.min(5000, Math.trunc(input.totalPages || 1))),
    status: 'pending',
    submittedByUid: user.uid,
    submitterDisplayName: clampStr(user.displayName || 'सहयोगी प्रयोगकर्ता', 120),
    reviewNote: '',
    reviewedByUid: '',
    repoSynced: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, COLLECTION_NAME, input.submissionId), payload);
    return payload;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] pdf_submissions create quota exceeded; relying on staging index.');
      return null;
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function listApprovedPdfSubmissionsFromFirestore(): Promise<PdfSubmissionRecord[]> {
  try {
    const q = query(collection(db, COLLECTION_NAME), where('status', '==', 'approved'));
    const snap = await getDocs(q);
    return snap.docs.map(d => d.data() as PdfSubmissionRecord);
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] listApprovedPdfSubmissions quota exceeded.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, COLLECTION_NAME);
  }
}

export async function listUserPdfSubmissionsFromFirestore(
  uid: string
): Promise<PdfSubmissionRecord[]> {
  if (!uid) return [];
  try {
    const q = query(collection(db, COLLECTION_NAME), where('submittedByUid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs.map(d => d.data() as PdfSubmissionRecord);
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] listUserPdfSubmissions quota exceeded.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, COLLECTION_NAME);
  }
}

export async function listAllPdfSubmissionsForAdminFromFirestore(): Promise<
  PdfSubmissionRecord[]
> {
  const user = auth.currentUser;
  if (!user || !isAuthorizedMasterUser(user)) {
    return [];
  }
  try {
    const snap = await getDocs(collection(db, COLLECTION_NAME));
    return snap.docs.map(d => d.data() as PdfSubmissionRecord);
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] listAllPdfSubmissionsForAdmin quota exceeded.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, COLLECTION_NAME);
  }
}

export async function updatePdfSubmissionReviewInFirestore(params: {
  submissionId: string;
  status: 'approved' | 'rejected';
  submissionType: PdfSubmissionType;
  folderId: string;
  folderName: string;
  subfolderName: string;
  pdfName: string;
  targetPdfPath: string;
  reviewNote: string;
  repoSynced: boolean;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('स्वीकृति दिन Owner वा Admin लगइन आवश्यक छ।');
  }
  const docPath = `${COLLECTION_NAME}/${params.submissionId}`;
  try {
    await updateDoc(doc(db, COLLECTION_NAME, params.submissionId), {
      status: params.status,
      submissionType: params.submissionType,
      folderId: clampStr(params.folderId, 30),
      folderName: clampStr(params.folderName, 200),
      subfolderName: clampStr(params.subfolderName, 200),
      pdfName: clampStr(params.pdfName, 300),
      targetPdfPath: clampStr(params.targetPdfPath, 500),
      reviewNote: clampStr(params.reviewNote, 500),
      reviewedByUid: user.uid,
      repoSynced: Boolean(params.repoSynced),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] pdf_submissions review update quota exceeded:', docPath);
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deletePdfSubmissionInFirestore(submissionId: string): Promise<void> {
  const docPath = `${COLLECTION_NAME}/${submissionId}`;
  try {
    await deleteDoc(doc(db, COLLECTION_NAME, submissionId));
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      console.warn('[Firestore] deletePdfSubmission quota exceeded:', docPath);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeAdminPdfSubmissionsFromFirestore(
  onItems: (items: PdfSubmissionRecord[]) => void,
  onQuotaExceeded?: () => void
): () => void {
  const user = auth.currentUser;
  if (!user || !isAuthorizedMasterUser(user)) {
    return () => {};
  }

  return onSnapshot(
    collection(db, COLLECTION_NAME),
    snapshot => {
      const items = snapshot.docs.map(d => d.data() as PdfSubmissionRecord);
      onItems(items);
    },
    error => {
      const errStr = String(error?.message || '');
      if (
        errStr.includes('CANCELLED') ||
        errStr.includes('Disconnecting idle stream') ||
        isFirestoreQuotaError(error)
      ) {
        onQuotaExceeded?.();
        return;
      }
      handleFirestoreError(error, OperationType.LIST, COLLECTION_NAME);
    }
  );
}

