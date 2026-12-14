import React, { useState, useMemo, useEffect } from 'react';
import {
  ShieldCheck,
  Layers,
  GitBranch,
  FilePlus2,
  CheckCircle2,
  XCircle,
  Clock,
  Eye,
  RefreshCw,
  FolderCheck,
  AlertCircle,
  ExternalLink,
  GitCommit,
  Sparkles,
  Pencil,
  Trash2,
  FolderSync,
  FolderOpen,
  BellOff,
  Database,
  UserPlus,
  Copy,
  Check,
  Download,
  Book,
  Volume2,
  Square,
  Activity,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ApprovedRepoDocumentEntry,
  DocumentSummary,
  ExternalAiModalTarget,
  GitHubRepoPdfDiffItem,
  LegalRow,
  OfficialSourcesMonitorResponse,
  PdfSubmissionRecord,
  PdfSubmissionType,
  SabdakoshEntry,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { FontSizeScope } from '../context/FontSizeContext';
import { FontSizeControls } from './FontSizeControls';
import { OfficialSourcesMonitorPanel } from './OfficialSourcesMonitorPanel';
import { StagedScreenshotPreview } from './StagedScreenshotPreview';
import { toDevaDigits, type PortalSummaryCoverage } from '../utils/summaryCoverage';
import { safeFetchJson } from '../utils/safeFetchJson';
import {
  fetchAuthRoleFromServer,
  addAdminViaServer,
  removeAdminViaServer,
  migrateAdminsViaServer,
  migrateSummariesAndMetadataToTurso,
  triggerDailyBackupViaServer,
  saveSabdakoshEntriesViaServer,
  deleteSabdakoshEntryViaServer,
  syncSabdakoshGitHubViaServer,
  extractSabdakoshPdfPagesViaServer,
  type AdminDirectoryEntry,
  type TursoPdfMetadataRecord,
} from '../services/tursoSummaryStore';
import {
  searchSabdakosh,
  speakSabdakoshEntry,
  stopSabdakoshSpeech,
} from '../utils/sabdakoshSearch';
import {
  parseSabdakoshInput,
  formatSabdakoshEntriesAsText,
} from '../utils/sabdakoshTextParser';
import {
  fetchLegacyFirestoreDataForMigration,
  type LegacyFirestoreMigrationBundle,
} from '../services/firestoreSummaryStore';
import {
  validateNepaliSubmissionFilename,
  toDevaDigitsStr,
  normalizeBsIssueDate,
} from '../utils/pdfUploadValidation';
import { filterUnsyncedGithubDiffs } from '../utils/githubSyncStorage';
import { AdminSyncParityCard } from './AdminSyncParityCard';
import { SearchQualityLabPanel } from './SearchQualityLabPanel';
import { loadQaLogs, QA_UPDATED_EVENT } from '../utils/searchQualityEngine';

export type AdminSubWindow = 'master-store' | 'new-version' | 'new-pdf' | 'search-qa';

interface FolderOption {
  id: string;
  folderId: string;
  folderName: string;
}

interface AdminFolderViewProps {
  currentUser: User;
  folders: FolderOption[];
  documents: DocumentSummary[];
  summaryCoverage: PortalSummaryCoverage;
  cachedPdfCount: number;
  cachedDafaCount: number;
  rawFirestorePdfCount?: number;
  rawFirestoreDafaCount?: number;
  seedPdfCount?: number;
  seedDafaCount?: number;
  syncingToFirestore?: boolean;
  firestoreSyncStatus?: string;
  onSyncAllSeedToFirestore?: () => Promise<void>;
  recoveringFromFirestore?: boolean;
  onRecoverFromFirestore?: () => Promise<void>;
  submissions: PdfSubmissionRecord[];
  activeSubWindow?: AdminSubWindow;
  onSubWindowChange?: (sub: AdminSubWindow) => void;
  officialMonitor: OfficialSourcesMonitorResponse | null;
  checkingOfficial: boolean;
  autoMonitorOfficial: boolean;
  onToggleAutoMonitorOfficial: (enabled: boolean) => void;
  onCheckOfficialNow: () => void;
  onMarkOfficialSeen: () => void;
  onGoToUploadTab?: () => void;
  githubDiffs: GitHubRepoPdfDiffItem[];
  githubRepoInfo?: { repo: string; branch: string };
  githubScanError?: string;
  githubScanWarning?: string;
  githubHasToken?: boolean;
  githubTokenSourceVar?: string | null;
  githubAuthLogin?: string;
  githubPublicRepos?: Array<{ fullName: string; defaultBranch: string; isPrivate?: boolean }>;
  scanningGithub: boolean;
  onScanGithubNow: () => void;
  onSaveGithubRepoConfig?: (repo: string, branch: string) => Promise<{ ok: boolean; message: string }>;
  onSyncGithubPdf: (item: GitHubRepoPdfDiffItem) => Promise<{ ok: boolean; message: string } | void>;
  onSyncAllGithubPdfs?: (items: GitHubRepoPdfDiffItem[]) => Promise<{ ok: boolean; message: string } | void>;
  onDismissGithubDiff?: (item: GitHubRepoPdfDiffItem) => Promise<void> | void;
  repoManagedDocs: ApprovedRepoDocumentEntry[];
  onRepoDocAddedOrUpdated: (entry: ApprovedRepoDocumentEntry, oldPath?: string) => void;
  onRepoDocRemoved: (removedPath: string) => void;
  onOpenExternalAiModal: (target: ExternalAiModalTarget) => void;
  onRefreshSubmissions: () => Promise<void>;
  onSubmissionUpdated: (updated: PdfSubmissionRecord) => void;
  onApprovedAdded: (approvedDoc: DocumentSummary) => void;
  onOpenMasterHubModal: () => void;
  onPreviewStagedPdf: (stagingId: string, pdfName: string) => void;
  onOpenApprovedPdf: (pdfPath: string) => void;
  isOwner?: boolean;
  ownerInfo?: {
    ownerEmail?: string;
    ownerUidConfigured?: boolean;
    githubRepo?: string;
    tursoConfigured?: boolean;
  };
  onRefreshSummaryStore?: (force?: boolean) => Promise<void>;
  onScanUpdafaInventory?: (opts?: { includeOcrWithAi?: boolean; targetPdfPath?: string }) => Promise<any>;
  scanningUpdafaInventory?: boolean;
  sabdakoshEntries?: SabdakoshEntry[];
  onRefreshSabdakosh?: (force?: boolean) => Promise<any>;
  allRows?: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
}

export const AdminFolderView: React.FC<AdminFolderViewProps> = ({
  currentUser,
  folders,
  documents,
  summaryCoverage,
  cachedPdfCount,
  cachedDafaCount,
  rawFirestorePdfCount = 0,
  rawFirestoreDafaCount = 0,
  seedPdfCount = 0,
  seedDafaCount = 0,
  syncingToFirestore = false,
  firestoreSyncStatus = '',
  onSyncAllSeedToFirestore,
  recoveringFromFirestore = false,
  onRecoverFromFirestore,
  submissions,
  activeSubWindow,
  onSubWindowChange,
  officialMonitor,
  checkingOfficial,
  autoMonitorOfficial,
  onToggleAutoMonitorOfficial,
  onCheckOfficialNow,
  onMarkOfficialSeen,
  onGoToUploadTab,
  githubDiffs,
  githubRepoInfo = { repo: 'sushilpandeysp2026-git/Dafa', branch: 'main' },
  githubScanError = '',
  githubScanWarning = '',
  githubHasToken = false,
  githubTokenSourceVar = null,
  githubAuthLogin = '',
  githubPublicRepos = [],
  scanningGithub,
  onScanGithubNow,
  onSaveGithubRepoConfig,
  onSyncGithubPdf,
  onSyncAllGithubPdfs,
  onDismissGithubDiff,
  repoManagedDocs,
  onRepoDocAddedOrUpdated,
  onRepoDocRemoved,
  onOpenExternalAiModal,
  onRefreshSubmissions,
  onSubmissionUpdated,
  onApprovedAdded,
  onOpenMasterHubModal,
  onPreviewStagedPdf,
  onOpenApprovedPdf,
  isOwner = false,
  ownerInfo,
  onRefreshSummaryStore,
  onScanUpdafaInventory,
  scanningUpdafaInventory = false,
  sabdakoshEntries = [],
  onRefreshSabdakosh,
  allRows = [],
  cachedDafaMap,
  cachedPdfSummaries = [],
}) => {
  const [internalSubWindow, setInternalSubWindow] = useState<AdminSubWindow>('new-version');
  const subWindow = activeSubWindow || internalSubWindow;
  const setSubWindow = (next: AdminSubWindow) => {
    setInternalSubWindow(next);
    onSubWindowChange?.(next);
  };
  const [qaIssuesBadgeCount, setQaIssuesBadgeCount] = useState<number>(() =>
    loadQaLogs().filter(l => l.status === 'weak' || l.status === 'failed' || l.userRating === 'bad').length
  );
  useEffect(() => {
    const syncQaCount = () => {
      setQaIssuesBadgeCount(
        loadQaLogs().filter(l => l.status === 'weak' || l.status === 'failed' || l.userRating === 'bad').length
      );
    };
    window.addEventListener(QA_UPDATED_EVENT, syncQaCount);
    return () => window.removeEventListener(QA_UPDATED_EVENT, syncQaCount);
  }, []);
  const [processingId, setProcessingId] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [syncingGithubId, setSyncingGithubId] = useState<string>('');
  const [syncingAllGithub, setSyncingAllGithub] = useState<boolean>(false);
  const [confirmRemovePath, setConfirmRemovePath] = useState<string>('');
  const [editingRepoDoc, setEditingRepoDoc] = useState<{
    currentPath: string;
    folderId: string;
    subfolderName: string;
    pdfName: string;
    submissionType: PdfSubmissionType;
  } | null>(null);
  const [repoActionBusy, setRepoActionBusy] = useState<boolean>(false);
  const [editingGithubConfig, setEditingGithubConfig] = useState<boolean>(false);
  const [draftGithubRepo, setDraftGithubRepo] = useState<string>(githubRepoInfo.repo);
  const [draftGithubBranch, setDraftGithubBranch] = useState<string>(githubRepoInfo.branch);
  const [adminEntries, setAdminEntries] = useState<AdminDirectoryEntry[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState<boolean>(false);
  const [newAdminUid, setNewAdminUid] = useState<string>('');
  const [newAdminEmail, setNewAdminEmail] = useState<string>('');
  const [savingAdmin, setSavingAdmin] = useState<boolean>(false);
  const [copiedUid, setCopiedUid] = useState<boolean>(false);
  const [legacyBundle, setLegacyBundle] = useState<LegacyFirestoreMigrationBundle | null>(null);
  const [loadingLegacy, setLoadingLegacy] = useState<boolean>(false);
  const [migratingLegacy, setMigratingLegacy] = useState<boolean>(false);
  const [runningDailyBackup, setRunningDailyBackup] = useState<boolean>(false);
  const [legacyProgress, setLegacyProgress] = useState<string>('');
  const [legacyStatus, setLegacyStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  // Sabdakosh External AI & Turso Management States
  const [sabdakoshPdfPath, setSabdakoshPdfPath] = useState<string>(
    '१०. कानुनी संगालो/१०.२. भूमि शब्दकोश २०७७/भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf'
  );
  const [sabdakoshStartPage, setSabdakoshStartPage] = useState<number>(14);
  const [sabdakoshEndPage, setSabdakoshEndPage] = useState<number>(25);
  const [sabdakoshPromptFormat, setSabdakoshPromptFormat] = useState<'text' | 'json'>('text');
  const [sabdakoshExtracting, setSabdakoshExtracting] = useState<boolean>(false);
  const [sabdakoshExtractedPrompt, setSabdakoshExtractedPrompt] = useState<string>('');
  const [sabdakoshCopiedPrompt, setSabdakoshCopiedPrompt] = useState<boolean>(false);
  const [sabdakoshJsonInput, setSabdakoshJsonInput] = useState<string>('');
  const [sabdakoshSaving, setSabdakoshSaving] = useState<boolean>(false);
  const [sabdakoshSyncingGithub, setSabdakoshSyncingGithub] = useState<boolean>(false);
  const [sabdakoshFeedback, setSabdakoshFeedback] = useState<string>('');
  const [sabdakoshSearchFilter, setSabdakoshSearchFilter] = useState<string>('');
  const [sabdakoshDisplayLimit, setSabdakoshDisplayLimit] = useState<number>(60);
  const [speakingSabdakoshId, setSpeakingSabdakoshId] = useState<string | null>(null);
  const [deletingSabdakoshId, setDeletingSabdakoshId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      stopSabdakoshSpeech();
    };
  }, []);

  const parsedSabdakoshPreview = useMemo(
    () => parseSabdakoshInput(sabdakoshJsonInput),
    [sabdakoshJsonInput]
  );

  const handleExtractSabdakoshPrompt = async () => {
    if (sabdakoshExtracting) return;
    setSabdakoshExtracting(true);
    setSabdakoshFeedback('PDF पृष्ठहरूबाट पाठ संकलन गरी बाह्य AI प्रम्प्ट तयार गरिँदैछ...');
    try {
      const res = await extractSabdakoshPdfPagesViaServer({
        pdfPath: sabdakoshPdfPath,
        startPage: Number(sabdakoshStartPage) || 14,
        endPage: Number(sabdakoshEndPage) || 25,
        outputFormat: sabdakoshPromptFormat,
      });
      setSabdakoshExtractedPrompt(res.promptTemplate);
      await navigator.clipboard?.writeText(res.promptTemplate);
      setSabdakoshCopiedPrompt(true);
      setTimeout(() => setSabdakoshCopiedPrompt(false), 4000);
      setSabdakoshFeedback(
        sabdakoshPromptFormat === 'text'
          ? `पृष्ठ ${toDevaDigits(sabdakoshStartPage)} देखि ${toDevaDigits(sabdakoshEndPage)} सम्मको Text-to-Text प्रम्प्ट क्लिपबोर्डमा कपी भयो ✅ बाह्य AI मा टाँसेर आएको सादा Text उत्तर सिधै तल पेस्ट गर्नुहोस्।`
          : `पृष्ठ ${toDevaDigits(sabdakoshStartPage)} देखि ${toDevaDigits(sabdakoshEndPage)} सम्मको JSON प्रम्प्ट क्लिपबोर्डमा कपी भयो ✅ बाह्य AI मा टाँसेर आएको JSON तल पेस्ट गर्नुहोस्।`
      );
    } catch (err: any) {
      setSabdakoshFeedback(`प्रम्प्ट निकाल्न असफल: ${err?.message || 'अज्ञात त्रुटि'}`);
    } finally {
      setSabdakoshExtracting(false);
    }
  };

  const handleConvertSabdakoshPreview = (target: 'json' | 'text') => {
    if (parsedSabdakoshPreview.entries.length === 0) {
      setSabdakoshFeedback('रूपान्तरण गर्न पहिले मान्य Text वा JSON पेस्ट गर्नुहोस्।');
      return;
    }
    if (target === 'json') {
      setSabdakoshJsonInput(JSON.stringify(parsedSabdakoshPreview.entries, null, 2));
      setSabdakoshFeedback(
        `${toDevaDigits(parsedSabdakoshPreview.entries.length)} प्रविष्टि Text बाट JSON मा रूपान्तरण गरियो।`
      );
    } else {
      setSabdakoshJsonInput(formatSabdakoshEntriesAsText(parsedSabdakoshPreview.entries));
      setSabdakoshFeedback(
        `${toDevaDigits(parsedSabdakoshPreview.entries.length)} प्रविष्टि सादा Text ढाँचामा रूपान्तरण गरियो।`
      );
    }
  };

  const handleSaveSabdakoshJson = async () => {
    if (sabdakoshSaving) return;
    const raw = sabdakoshJsonInput.trim();
    if (!raw) {
      setSabdakoshFeedback('कृपया बाह्य AI बाट आएको सादा Text वा JSON पेस्ट गर्नुहोस्।');
      return;
    }
    setSabdakoshSaving(true);
    setSabdakoshFeedback('Turso मा शब्दहरू सेभ हुँदैछ र GitHub सिंक गरिँदैछ...');
    try {
      const parsed = parseSabdakoshInput(raw);
      const list = parsed.entries;
      if (list.length === 0) {
        throw new Error(
          'मान्य शब्दकोश ढाँचा फेला परेन। कृपया "शब्द: ... / अर्थ: ..." Text ढाँचा वा JSON पेस्ट गर्नुहोस्।'
        );
      }
      const res = await saveSabdakoshEntriesViaServer({
        entries: list,
      });
      setSabdakoshFeedback(
        `सफलतापूर्वक Turso मा ${toDevaDigits(res.savedCount)} शब्दहरू (${parsed.format === 'text' ? 'Text-to-Text' : 'JSON'}) सेभ गरियो र GitHub सिंक भयो! कुल शब्द: ${toDevaDigits(res.totalEntries)}`
      );
      setSabdakoshJsonInput('');
      await onRefreshSabdakosh?.(true);
    } catch (err: any) {
      setSabdakoshFeedback(`सेभ गर्न असफल: ${err?.message || 'अवैध ढाँचा'}`);
    } finally {
      setSabdakoshSaving(false);
    }
  };

  const handleSyncSabdakoshGitHub = async () => {
    if (sabdakoshSyncingGithub) return;
    setSabdakoshSyncingGithub(true);
    setSabdakoshFeedback('GitHub सँग शब्दकोश सिंक गरिँदैछ...');
    try {
      const res = await syncSabdakoshGitHubViaServer();
      setSabdakoshFeedback(
        `GitHub सिंक सफल ✅ ${toDevaDigits(res.totalEntries)} शब्दहरू data/sabdakosh.json मा commit भयो।`
      );
    } catch (err: any) {
      setSabdakoshFeedback(`GitHub सिंक त्रुटि: ${err?.message || 'असफल भयो'}`);
    } finally {
      setSabdakoshSyncingGithub(false);
    }
  };

  const handleDeleteSabdakoshWord = async (id: string, word: string) => {
    if (deletingSabdakoshId) return;
    if (!window.confirm(`के तपाईं “${word}” शब्द शब्दकोशबाट हटाउन निश्चित हुनुहुन्छ?`)) return;
    setDeletingSabdakoshId(id);
    try {
      await deleteSabdakoshEntryViaServer(id);
      setSabdakoshFeedback(`“${word}” शब्द Turso र GitHub बाट हटाइयो।`);
      await onRefreshSabdakosh?.(true);
    } catch (err: any) {
      setSabdakoshFeedback(`हटाउन असफल: ${err?.message || 'त्रुटि'}`);
    } finally {
      setDeletingSabdakoshId(null);
    }
  };

  const filteredSabdakoshEntries = useMemo(() => {
    const q = sabdakoshSearchFilter.trim();
    if (!q) return sabdakoshEntries;
    return searchSabdakosh(sabdakoshEntries, q).map(r => r.entry);
  }, [sabdakoshEntries, sabdakoshSearchFilter]);

  const loadAdmins = async () => {
    if (!isOwner) return;
    setLoadingAdmins(true);
    try {
      const role = await fetchAuthRoleFromServer(currentUser);
      setAdminEntries(Array.isArray(role?.admins) ? role.admins : []);
    } catch {
      // ignore gracefully
    } finally {
      setLoadingAdmins(false);
    }
  };

  useEffect(() => {
    if (isOwner && subWindow === 'master-store') {
      void loadAdmins();
    }
  }, [isOwner, subWindow]);

  const handleAddAdminAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || !newAdminEmail.trim()) return;
    setSavingAdmin(true);
    setStatusMessage(null);
    try {
      const res = await addAdminViaServer({
        email: newAdminEmail,
        uid: newAdminUid,
      });
      setAdminEntries(res.admins);
      setNewAdminUid('');
      setNewAdminEmail('');
      setStatusMessage({
        type: 'ok',
        text: `${res.messageNe}${res.githubSynced ? ' (GitHub data/admins.json सिंक भयो)' : ''}`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'err',
        text: err?.message || 'एडमिन थप्न सकिएन।',
      });
    } finally {
      setSavingAdmin(false);
    }
  };

  const handleRemoveAdminAccount = async (entry: AdminDirectoryEntry) => {
    if (!isOwner) return;
    setSavingAdmin(true);
    setStatusMessage(null);
    try {
      const res = await removeAdminViaServer({
        email: entry.email,
        uid: entry.uid,
      });
      setAdminEntries(res.admins);
      setStatusMessage({
        type: 'ok',
        text: `${res.messageNe}${res.githubSynced ? ' (GitHub अपडेट भयो)' : ''}`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'err',
        text: err?.message || 'एडमिन हटाउन सकिएन।',
      });
    } finally {
      setSavingAdmin(false);
    }
  };

  const handleLoadLegacyFirestore = async (): Promise<LegacyFirestoreMigrationBundle | null> => {
    if (!isOwner) return null;
    setLoadingLegacy(true);
    setLegacyStatus(null);
    try {
      const bundle = await fetchLegacyFirestoreDataForMigration();
      setLegacyBundle(bundle);
      setLegacyStatus({
        type: 'ok',
        text: `Firestore बाट ${toDevaDigits(bundle.admins.length)} Admin, ${toDevaDigits(
          bundle.pdfSummaries.length
        )} PDF सारांश, ${toDevaDigits(bundle.dafaSummaries.length)} दफा सारांश र ${toDevaDigits(
          bundle.pdfMetadata.length
        )} PDF विवरण पढियो।`,
      });
      return bundle;
    } catch (err: any) {
      setLegacyStatus({
        type: 'err',
        text: err?.message || 'Firestore बाट पुरानो डेटा लोड गर्न सकिएन।',
      });
      return null;
    } finally {
      setLoadingLegacy(false);
    }
  };

  const handleDownloadLegacyJson = async () => {
    if (!isOwner) return;
    const bundle = legacyBundle || (await handleLoadLegacyFirestore());
    if (!bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `firestore_legacy_migration_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleMigrateLegacyToTurso = async () => {
    if (!isOwner) return;
    setMigratingLegacy(true);
    setLegacyStatus(null);
    setLegacyProgress('Firestore र पोर्टल PDF डेटा संकलन गरिँदैछ...');
    try {
      const bundle = legacyBundle || (await fetchLegacyFirestoreDataForMigration());
      setLegacyBundle(bundle);

      // Merge full portal documents catalog with Firestore pdfMetadata so data/pdfs.json has every PDF
      const metaByPath = new Map<string, Partial<TursoPdfMetadataRecord>>();
      for (const docItem of documents) {
        if (!docItem?.path) continue;
        metaByPath.set(docItem.path, {
          path: docItem.path,
          folderId: docItem.folderId || '',
          folderName: docItem.folderName || '',
          subfolderId: docItem.subfolderId || '',
          subfolderName: docItem.subfolderName || '',
          filename: docItem.filename || docItem.path.split('/').pop() || 'document.pdf',
          size: Number(docItem.size || 0),
          category: docItem.category || docItem.folderName || '',
          totalSections: Number(docItem.totalSections || 0),
          totalSchedules: Number(docItem.totalSchedules || 0),
          totalRows: Number(docItem.totalRows || 0),
        });
      }
      for (const fsMeta of bundle.pdfMetadata) {
        if (!fsMeta?.path) continue;
        const prev = metaByPath.get(fsMeta.path) || {};
        metaByPath.set(fsMeta.path, { ...prev, ...fsMeta });
      }
      const mergedPdfMetadata = Array.from(metaByPath.values());

      let adminCount = 0;
      let adminsGhSynced = false;
      if (bundle.admins.length > 0) {
        setLegacyProgress(`Admin सूची (${toDevaDigits(bundle.admins.length)}) Turso मा सार्दै...`);
        const adminRes = await migrateAdminsViaServer(bundle.admins);
        adminCount = adminRes.importedCount;
        adminsGhSynced = adminRes.githubSynced;
        setAdminEntries(adminRes.admins);
      }

      const sumRes = await migrateSummariesAndMetadataToTurso({
        pdfSummaries: bundle.pdfSummaries,
        dafaSummaries: bundle.dafaSummaries,
        pdfMetadata: mergedPdfMetadata,
        onProgress: setLegacyProgress,
      });

      await loadAdmins();
      await onRefreshSummaryStore?.(true);

      setLegacyStatus({
        type: 'ok',
        text: `सफलतापूर्वक Turso र GitHub मा सिंक भयो! Admin: ${toDevaDigits(
          adminCount
        )}, PDF सारांश: ${toDevaDigits(sumRes.savedPdfCount)}, दफा सारांश: ${toDevaDigits(
          sumRes.savedDafaCount
        )}, PDF विवरण: ${toDevaDigits(sumRes.savedMetadataCount)}${
          sumRes.githubSynced || adminsGhSynced
            ? ' • GitHub (data/admins.json, data/summaries.json, data/pdfs.json) सिंक भयो ✅'
            : ''
        }`,
      });
    } catch (err: any) {
      setLegacyStatus({
        type: 'err',
        text: err?.message || 'Turso/GitHub सिंक असफल भयो।',
      });
    } finally {
      setMigratingLegacy(false);
      setLegacyProgress('');
    }
  };

  const handleRunDailyBackupNow = async () => {
    if (!isOwner) return;
    setRunningDailyBackup(true);
    setLegacyStatus(null);
    try {
      const res = await triggerDailyBackupViaServer();
      setLegacyStatus({
        type: 'ok',
        text: `दैनिक ब्याकअप (${res.dateStr}) GitHub (backups/daily-backup.json, data/summaries.json, data/pdfs.json) मा सुरक्षित भयो ✅ (${toDevaDigits(
          res.counts.pdfSummaries
        )} PDF सारांश, ${toDevaDigits(res.counts.dafaSummaries)} दफा, ${toDevaDigits(
          res.counts.pdfMetadata
        )} PDF विवरण)`,
      });
    } catch (err: any) {
      setLegacyStatus({
        type: 'err',
        text: err?.message || 'दैनिक ब्याकअप चलाउन सकिएन।',
      });
    } finally {
      setRunningDailyBackup(false);
    }
  };

  const visibleGithubDiffs = useMemo(
    () => filterUnsyncedGithubDiffs(githubDiffs, repoManagedDocs, documents),
    [githubDiffs, repoManagedDocs, documents]
  );

  // Editable review overrides per submissionId before approving
  const [editDrafts, setEditDrafts] = useState<
    Record<
      string,
      {
        folderId: string;
        subfolderName: string;
        pdfName: string;
        submissionType: PdfSubmissionType;
        reviewNote: string;
      }
    >
  >({});

  const pendingNewVersions = useMemo(
    () => submissions.filter(s => s.submissionType === 'new_version' && s.status === 'pending'),
    [submissions]
  );
  const reviewedNewVersions = useMemo(
    () => submissions.filter(s => s.submissionType === 'new_version' && s.status !== 'pending'),
    [submissions]
  );

  const pendingNewPdfs = useMemo(
    () => submissions.filter(s => s.submissionType === 'new_pdf' && s.status === 'pending'),
    [submissions]
  );
  const reviewedNewPdfs = useMemo(
    () => submissions.filter(s => s.submissionType === 'new_pdf' && s.status !== 'pending'),
    [submissions]
  );

  const getDraft = (sub: PdfSubmissionRecord) =>
    editDrafts[sub.submissionId] || {
      folderId: sub.folderId,
      subfolderName: sub.subfolderName || '',
      pdfName: sub.pdfName,
      submissionType: sub.submissionType,
      reviewNote: sub.reviewNote || '',
    };

  const setDraftField = (
    sub: PdfSubmissionRecord,
    patch: Partial<{
      folderId: string;
      subfolderName: string;
      pdfName: string;
      submissionType: PdfSubmissionType;
      reviewNote: string;
    }>
  ) => {
    const current = getDraft(sub);
    setEditDrafts(prev => ({
      ...prev,
      [sub.submissionId]: { ...current, ...patch },
    }));
  };

  const handleReviewAction = async (
    sub: PdfSubmissionRecord,
    action: 'approve' | 'reject'
  ) => {
    const draft = getDraft(sub);
    const chosenFolder = folders.find(f => f.folderId === draft.folderId) || {
      folderId: sub.folderId,
      folderName: sub.folderName,
    };

    if (action === 'approve') {
      const check = validateNepaliSubmissionFilename(draft.pdfName);
      if (!check.valid) {
        setStatusMessage({
          type: 'err',
          text: check.errors[0] || 'स्वीकृत गर्नुअघि सही नेपाली PDF नाम र मिति जाँच गर्नुहोस्।',
        });
        return;
      }
    }

    setProcessingId(sub.submissionId);
    setStatusMessage(null);

    try {
      const idToken = await currentUser.getIdToken();
      const { ok, data } = await safeFetchJson('/api/pdf-submissions/review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          submissionId: sub.submissionId,
          stagingId: sub.stagingId,
          action,
          submissionType: draft.submissionType,
          folderId: chosenFolder.folderId,
          folderName: chosenFolder.folderName,
          subfolderName: draft.subfolderName.trim(),
          pdfName: draft.pdfName.trim(),
          reviewNote: draft.reviewNote.trim(),
          fallbackRecord: sub,
        }),
      });

      if (!ok || !data?.success) {
        setStatusMessage({
          type: 'err',
          text: data?.error || 'समीक्षा कार्य पूरा गर्न सकिएन।',
        });
        return;
      }

      const nextStatus: 'approved' | 'rejected' = data.status;
      const targetPdfPath = String(data.targetPdfPath || sub.targetPdfPath);
      const repoSynced = Boolean(data.repoSynced);

      const updatedRec: PdfSubmissionRecord = {
        ...sub,
        status: nextStatus,
        submissionType: draft.submissionType,
        folderId: chosenFolder.folderId,
        folderName: chosenFolder.folderName,
        subfolderName: draft.subfolderName.trim(),
        pdfName: draft.pdfName.trim(),
        targetPdfPath,
        reviewNote: draft.reviewNote.trim(),
        reviewedByUid: currentUser.uid,
        repoSynced,
        githubPushed: Boolean(data.githubPushed),
      };

      onSubmissionUpdated(updatedRec);
      if (nextStatus === 'approved' && data.approvedEntry) {
        onApprovedAdded(data.approvedEntry as DocumentSummary);
      }

      setStatusMessage({
        type: 'ok',
        text: data.messageNe || 'कार्य सफलतापूर्वक सम्पन्न भयो।',
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'err',
        text: err?.message || 'समीक्षा गर्दा त्रुटि भयो।',
      });
    } finally {
      setProcessingId('');
    }
  };

  const handleSaveModifyRepoDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRepoDoc) return;
    const check = validateNepaliSubmissionFilename(editingRepoDoc.pdfName);
    if (!check.valid) {
      setStatusMessage({
        type: 'err',
        text: check.errors[0] || 'नेपाली PDF नामको ढाँचा मिलेन।',
      });
      return;
    }
    const chosenFolder = folders.find(f => f.folderId === editingRepoDoc.folderId) || folders[0];
    if (!chosenFolder) return;

    setRepoActionBusy(true);
    setStatusMessage(null);
    try {
      const idToken = await currentUser.getIdToken();
      const { ok, data } = await safeFetchJson('/api/repo-pdfs/modify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          currentPath: editingRepoDoc.currentPath,
          folderId: chosenFolder.folderId,
          folderName: chosenFolder.folderName,
          subfolderName: editingRepoDoc.subfolderName.trim(),
          pdfName: check.canonicalName,
          submissionType: editingRepoDoc.submissionType,
        }),
      });
      if (!ok || !data?.success || !data?.approvedEntry) {
        setStatusMessage({
          type: 'err',
          text: data?.error || 'PDF परिमार्जन गर्न सकिएन।',
        });
        return;
      }
      onRepoDocAddedOrUpdated(
        data.approvedEntry as ApprovedRepoDocumentEntry,
        editingRepoDoc.currentPath
      );
      setEditingRepoDoc(null);
      setStatusMessage({
        type: 'ok',
        text: data.messageNe || 'PDF सफलतापूर्वक परिमार्जन गरियो!',
      });
    } catch (err: any) {
      setStatusMessage({ type: 'err', text: err?.message || 'परिमार्जन गर्दा त्रुटि भयो।' });
    } finally {
      setRepoActionBusy(false);
    }
  };

  const handleConfirmRemoveRepoDoc = async (pdfPath: string, sha?: string) => {
    setRepoActionBusy(true);
    setStatusMessage(null);
    try {
      const idToken = await currentUser.getIdToken();
      const { ok, data } = await safeFetchJson('/api/repo-pdfs/remove', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ pdfPath, sha }),
      });
      if (!ok || !data?.success) {
        setStatusMessage({ type: 'err', text: data?.error || 'PDF हटाउन सकिएन।' });
        return;
      }
      onRepoDocRemoved(pdfPath);
      setConfirmRemovePath('');
      if (editingRepoDoc?.currentPath === pdfPath) {
        setEditingRepoDoc(null);
      }
      setStatusMessage({
        type: 'ok',
        text: data.messageNe || 'PDF रिपोबाट हटाइयो।',
      });
    } catch (err: any) {
      setStatusMessage({ type: 'err', text: err?.message || 'हटाउँदा त्रुटि भयो।' });
    } finally {
      setRepoActionBusy(false);
    }
  };

  const renderSubmissionCards = (
    pendingList: PdfSubmissionRecord[],
    historyList: PdfSubmissionRecord[],
    emptyPendingMsg: string,
    accent: 'indigo' | 'emerald'
  ) => (
    <div className="space-y-4">
      {/* Pending Queue */}
      <div
        className={`rounded-xl border p-4 space-y-3 ${
          accent === 'indigo'
            ? 'border-indigo-200 bg-gradient-to-br from-white to-indigo-50/40'
            : 'border-emerald-200 bg-gradient-to-br from-white to-emerald-50/40'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
            <Clock className={`w-4 h-4 ${accent === 'indigo' ? 'text-indigo-600' : 'text-emerald-600'}`} />
            <span>स्वीकृति प्रतीक्षारत ({toDevaDigits(pendingList.length)})</span>
          </h4>
          <button
            type="button"
            onClick={() => void onRefreshSubmissions()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>रिफ्रेस</span>
          </button>
        </div>

        {pendingList.length === 0 ? (
          <p className="text-xs text-slate-500 py-2">{emptyPendingMsg}</p>
        ) : (
          <div className="space-y-3">
            {pendingList.map(sub => {
              const draft = getDraft(sub);
              const isBusy = processingId === sub.submissionId;
              return (
                <div
                  key={sub.submissionId}
                  className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-2xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="font-bold text-slate-900 text-sm">{sub.pdfName}</div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                        <span>पठाउने: <strong>{sub.submitterDisplayName || 'प्रयोगकर्ता'}</strong></span>
                        <span>·</span>
                        <span>{toDevaDigits(sub.totalPages)} पृष्ठ</span>
                        <span>·</span>
                        <span>{Math.round((sub.fileSizeBytes || 0) / 1024).toLocaleString()} KB</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenExternalAiModal({
                            pdfName: draft.pdfName || sub.pdfName,
                            folderId: draft.folderId,
                            folderName:
                              folders.find(f => f.folderId === draft.folderId)?.folderName ||
                              sub.folderName,
                            subfolderName: draft.subfolderName,
                            sourceLabel: 'प्रयोगकर्ता अपलोड',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold text-xs shrink-0 cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>बाह्य AI मोडल</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onPreviewStagedPdf(sub.stagingId, sub.pdfName)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-xs shrink-0 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>PDF हेर्ने</span>
                      </button>
                    </div>
                  </div>

                  {/* Submitted PDF Top Heading Screenshot Verification Preview */}
                  {sub.stagingId && (
                    <StagedScreenshotPreview
                      stagingId={sub.stagingId}
                      pdfName={sub.pdfName}
                      currentUser={currentUser}
                    />
                  )}

                  {/* Admin Editable Metadata Before Approval */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                        लक्षित फोल्डर
                      </label>
                      <select
                        value={draft.folderId}
                        onChange={e => setDraftField(sub, { folderId: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                      >
                        {folders.map(f => (
                          <option key={f.id} value={f.folderId}>
                            {f.folderName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                        सब-फोल्डर (ऐच्छिक)
                      </label>
                      <input
                        type="text"
                        value={draft.subfolderName}
                        onChange={e => setDraftField(sub, { subfolderName: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                        श्रेणी
                      </label>
                      <select
                        value={draft.submissionType}
                        onChange={e =>
                          setDraftField(sub, {
                            submissionType:
                              e.target.value === 'new_version' ? 'new_version' : 'new_pdf',
                          })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                      >
                        <option value="new_version">नयाँ संस्करण</option>
                        <option value="new_pdf">नयाँ थप PDF</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                        समीक्षा कैफियत (ऐच्छिक)
                      </label>
                      <input
                        type="text"
                        value={draft.reviewNote}
                        onChange={e => setDraftField(sub, { reviewNote: e.target.value })}
                        placeholder="टिप्पणी..."
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                      नेपाली PDF नाम (संशोधन र जारी मिति सहित)
                    </label>
                    <input
                      type="text"
                      value={draft.pdfName}
                      onChange={e =>
                        setDraftField(sub, { pdfName: toDevaDigitsStr(e.target.value) })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleReviewAction(sub, 'reject')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-semibold text-xs cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>अस्वीकृत</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleReviewAction(sub, 'approve')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                    >
                      {isBusy ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>स्वीकृत गरी रिपोमा सेभ गर्नुहोस्</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Reviewed History (Saved in Repo) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
        <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
          <FolderCheck className="w-4 h-4 text-emerald-600" />
          <span>समीक्षा गरिएका अभिलेख ({toDevaDigits(historyList.length)})</span>
        </h4>
        {historyList.length === 0 ? (
          <p className="text-xs text-slate-500">यस श्रेणीमा हालसम्म कुनै समीक्षित PDF छैन।</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {historyList.map(item => (
              <div
                key={item.submissionId}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-bold text-slate-900 truncate">{item.pdfName}</div>
                  <div className="text-[11px] text-slate-500">
                    {item.folderName}
                    {item.subfolderName ? ` → ${item.subfolderName}` : ''} ·{' '}
                    {item.repoSynced ? 'रिपोमा सेभ भयो ✓' : 'रिपोमा छैन'}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.status === 'approved' ? (
                    <>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>स्वीकृत</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenApprovedPdf(item.targetPdfPath)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-[11px] cursor-pointer"
                      >
                        <Eye className="w-3 h-3 text-rose-600" />
                        <span>PDF हेर्ने</span>
                      </button>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 font-bold text-[11px]">
                      <XCircle className="w-3 h-3" />
                      <span>अस्वीकृत</span>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <FontSizeScope windowId="admin-folder" className="space-y-4">
      {/* Unique Admin Folder Header */}
      <div className="rounded-xl border border-amber-300 border-t-4 border-t-amber-600 bg-gradient-to-br from-slate-900 via-slate-900 to-amber-950 text-white p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-bold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Owner / Admin विशेष फोल्डर विन्डो</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight">
              एडमिन व्यवस्थापन तथा स्वीकृति केन्द्र
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 max-w-3xl">
              यही छुट्टै एडमिन फोल्डर विन्डोभित्र मास्टर स्टोर, नयाँ संस्करण (संशोधन), र नयाँ थप PDF स्वीकृति तथा रिपो सेभ नियन्त्रण उपलब्ध छ।
            </p>
          </div>
          <FontSizeControls variant="dark" />
        </div>
      </div>

      {/* On-demand 3-Way Data Parity Check (Local/CDN Shards vs Turso vs GitHub vs Firestore) */}
      <AdminSyncParityCard />

      <div className="rounded-xl border border-amber-300/60 bg-slate-900 text-white p-3 shadow-sm">

        {/* 4 Sub-Window Switchers Inside Admin Folder */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => setSubWindow('master-store')}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
              subWindow === 'master-store'
                ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-sm'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-100 border-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Layers className="w-5 h-5 shrink-0" />
              <div>
                <div className="font-bold text-xs sm:text-sm">मास्टर स्टोर</div>
                <div
                  className={`text-[11px] ${
                    subWindow === 'master-store' ? 'text-slate-900/80' : 'text-slate-400'
                  }`}
                >
                  {toDevaDigits(cachedPdfCount)} PDF · {toDevaDigits(cachedDafaCount)} दफा सार
                </div>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSubWindow('new-version')}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
              subWindow === 'new-version'
                ? 'bg-indigo-500 text-white border-indigo-300 shadow-sm'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-100 border-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <GitBranch className="w-5 h-5 shrink-0" />
              <div>
                <div className="font-bold text-xs sm:text-sm">नयाँ संस्करण</div>
                <div
                  className={`text-[11px] ${
                    subWindow === 'new-version' ? 'text-indigo-100' : 'text-slate-400'
                  }`}
                >
                  संशोधन अपडेट PDF हरू
                </div>
              </div>
            </div>
            {(pendingNewVersions.length + visibleGithubDiffs.length) > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                {toDevaDigits(pendingNewVersions.length + visibleGithubDiffs.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubWindow('new-pdf')}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
              subWindow === 'new-pdf'
                ? 'bg-emerald-600 text-white border-emerald-300 shadow-sm'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-100 border-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <FilePlus2 className="w-5 h-5 shrink-0" />
              <div>
                <div className="font-bold text-xs sm:text-sm">नयाँ थप PDF</div>
                <div
                  className={`text-[11px] ${
                    subWindow === 'new-pdf' ? 'text-emerald-100' : 'text-slate-400'
                  }`}
                >
                  प्रयोगकर्ताले थपेका नयाँ PDF
                </div>
              </div>
            </div>
            {pendingNewPdfs.length > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                {toDevaDigits(pendingNewPdfs.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubWindow('search-qa')}
            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
              subWindow === 'search-qa'
                ? 'bg-sky-500 text-slate-950 border-sky-300 shadow-sm'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-100 border-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Activity className="w-5 h-5 shrink-0" />
              <div>
                <div className="font-bold text-xs sm:text-sm">खोज गुणस्तर Lab</div>
                <div
                  className={`text-[11px] ${
                    subWindow === 'search-qa' ? 'text-slate-900/85' : 'text-slate-400'
                  }`}
                >
                  स्वचालित जाँच र स्व-सुधार
                </div>
              </div>
            </div>
            {qaIssuesBadgeCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                {toDevaDigits(qaIssuesBadgeCount)}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Feedback Status */}
      {statusMessage && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 ${
            statusMessage.type === 'ok'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMessage.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Sub-Window 1: मास्टर स्टोर */}
      {subWindow === 'master-store' && (
        <div className="rounded-xl border border-amber-200 bg-gradient-to-br from-white to-amber-50/40 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-5 h-5 text-amber-600" />
                <span>मास्टर स्टोर (ब्याच AI सारांश, Turso र ३-तर्फी ब्याकअप)</span>
              </h3>
              <p className="text-xs text-slate-600">
                सबै {toDevaDigits(documents.length)} कागजात र दफाहरूको सारांश स्थिति जाँच र ब्याच जेनेरेसन।
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenMasterHubModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs cursor-pointer shrink-0"
            >
              <ExternalLink className="w-4 h-4" />
              <span>पूरा मास्टर स्टोर कन्सोल खोल्नुहोस्</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            {(() => {
              const allPdfsComplete =
                summaryCoverage.totalDocs > 0 &&
                summaryCoverage.totalPdfReadyDocs >= summaryCoverage.totalDocs;
              const allDafasComplete =
                summaryCoverage.totalRows > 0 &&
                summaryCoverage.totalCleanDafas >= summaryCoverage.totalRows;
              const allUpdafasComplete =
                summaryCoverage.totalRows > 0 && summaryCoverage.totalPendingUpdafas === 0;
              return (
                <>
                  <div
                    className={`rounded-xl border p-3.5 ${
                      allPdfsComplete
                        ? 'border-emerald-300 bg-emerald-50/70'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-semibold flex items-center gap-1 ${
                        allPdfsComplete ? 'text-emerald-800' : 'text-slate-500'
                      }`}
                    >
                      <span>PDF सारांश</span>
                      {allPdfsComplete && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                    </div>
                    <div className="text-lg font-bold text-slate-900">
                      {toDevaDigits(summaryCoverage.totalPdfReadyDocs)} / {toDevaDigits(summaryCoverage.totalDocs)}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      {allPdfsComplete
                        ? 'सबै PDF तयार ✅'
                        : `बाँकी: ${toDevaDigits(Math.max(0, summaryCoverage.totalDocs - summaryCoverage.totalPdfReadyDocs))} PDF`}
                    </div>
                  </div>

                  <div
                    className={`rounded-xl border p-3.5 ${
                      allDafasComplete
                        ? 'border-emerald-300 bg-emerald-50/70'
                        : 'border-indigo-200 bg-indigo-50/50'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-semibold flex items-center gap-1 ${
                        allDafasComplete ? 'text-emerald-800' : 'text-indigo-700'
                      }`}
                    >
                      <span>दफा सारांश</span>
                      {allDafasComplete && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                    </div>
                    <div
                      className={`text-lg font-bold ${
                        allDafasComplete ? 'text-emerald-900' : 'text-indigo-900'
                      }`}
                    >
                      {toDevaDigits(summaryCoverage.totalCleanDafas)} / {toDevaDigits(summaryCoverage.totalRows)}
                    </div>
                    <div className="text-[10px] text-slate-600 mt-0.5">
                      {allDafasComplete
                        ? 'सबै दफा तयार ✅'
                        : `बाँकी: ${toDevaDigits(summaryCoverage.totalPendingDafas)} दफा`}
                    </div>
                  </div>

                  <div
                    className={`rounded-xl border p-3.5 ${
                      allUpdafasComplete
                        ? 'border-emerald-300 bg-emerald-50/70'
                        : 'border-purple-200 bg-purple-50/50'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-semibold flex items-center gap-1 ${
                        allUpdafasComplete ? 'text-emerald-800' : 'text-purple-700'
                      }`}
                    >
                      <span>उपदफा (कति भयो / बाँकी)</span>
                      {allUpdafasComplete && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                    </div>
                    <div className="text-sm sm:text-base font-bold text-purple-900 mt-0.5">
                      भयो: {toDevaDigits(summaryCoverage.totalCleanUpdafas)} · बाँकी:{' '}
                      {toDevaDigits(summaryCoverage.totalPendingUpdafas)}
                    </div>
                    {summaryCoverage.totalDetectedUpdafas > 0 && (
                      <div className="text-[10px] font-semibold text-purple-800 mt-0.5">
                        PDF मा कुल {toDevaDigits(summaryCoverage.totalDetectedUpdafas)}: भयो{' '}
                        {toDevaDigits(summaryCoverage.totalCompletedDetectedUpdafas)} · बाँकी{' '}
                        {toDevaDigits(summaryCoverage.totalPendingDetectedUpdafas)}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                    <div className="text-emerald-700 text-[11px] font-semibold">पूर्ण सारांश PDF ✅</div>
                    <div className="text-lg font-bold text-emerald-900">
                      {toDevaDigits(summaryCoverage.totalCompleteDocs)} / {toDevaDigits(summaryCoverage.totalDocs)}
                    </div>
                    <div className="text-[10px] text-emerald-700 mt-0.5">PDF + दफा + उपदफा</div>
                  </div>

                  <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5">
                    <div className="text-amber-800 text-[11px] font-semibold">पूर्ण फोल्डर ✅</div>
                    <div className="text-lg font-bold text-amber-950">
                      {toDevaDigits(summaryCoverage.totalCompleteFolders)} / {toDevaDigits(summaryCoverage.totalFolders)}
                    </div>
                    <div className="text-[10px] text-amber-800 mt-0.5">
                      स्क्यान PDF: {toDevaDigits(summaryCoverage.scannedDocsCount)}/{toDevaDigits(summaryCoverage.totalDocs)}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>

          {/* Connected Turso + GitHub Master Store & Seed Sync */}
          <div className="rounded-xl border border-emerald-200 bg-white p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <Database className="w-4 h-4 text-emerald-600" />
                  <span>जडित Turso LibSQL + GitHub मास्टर भण्डार</span>
                </h4>
                <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-2">
                  <span>
                    Turso DB:{' '}
                    <strong className={ownerInfo?.tursoConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                      {ownerInfo?.tursoConfigured ? 'जडित (Active)' : 'data/*.json Fallback'}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    GitHub रिपो:{' '}
                    <strong className="font-mono text-slate-900">
                      {ownerInfo?.githubRepo || githubRepoInfo.repo}
                    </strong>
                  </span>
                </div>
                <div className="text-xs text-slate-700">
                  लाइभ Turso मा सुरक्षित:{' '}
                  <strong>{toDevaDigits(rawFirestorePdfCount)}</strong> / {toDevaDigits(seedPdfCount)} PDF सारांश ·{' '}
                  <strong>{toDevaDigits(rawFirestoreDafaCount)}</strong> / {toDevaDigits(seedDafaCount)} दफा ·{' '}
                  <strong>{toDevaDigits(summaryCoverage.totalCleanUpdafas)}</strong> भयो /{' '}
                  <strong>{toDevaDigits(summaryCoverage.totalPendingUpdafas)}</strong> बाँकी उपदफा
                  {summaryCoverage.totalDetectedUpdafas > 0 && (
                    <>
                      {' '}· PDF मा कुल <strong>{toDevaDigits(summaryCoverage.totalDetectedUpdafas)}</strong> वास्तविक उपदफा
                    </>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onScanUpdafaInventory && (
                  <button
                    type="button"
                    disabled={scanningUpdafaInventory || recoveringFromFirestore || syncingToFirestore}
                    onClick={() => void onScanUpdafaInventory({ includeOcrWithAi: false })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white font-bold text-xs cursor-pointer shrink-0"
                    title="सबै PDF भित्र कति वास्तविक उपदफा (१)(२)(३)... छन् स्क्यान गरी Turso मा सेभ गर्नुहोस्"
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${scanningUpdafaInventory ? 'animate-pulse' : ''}`} />
                    <span>
                      {scanningUpdafaInventory
                        ? 'उपदफा निकालिँदै...'
                        : 'पहिले उपदफा संख्या निकाल्नुहोस्'}
                    </span>
                  </button>
                )}
                {summaryCoverage.ocrNeededDocsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const firstDoc = documents[0];
                      if (firstDoc) {
                        onOpenExternalAiModal({
                          pdfName: firstDoc.filename,
                          pdfPath: firstDoc.path,
                          folderId: firstDoc.folderId,
                          folderName: firstDoc.folderName,
                          subfolderName: firstDoc.subfolderName,
                          sourceLabel: 'स्क्यान गरिएका छवि PDF',
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shrink-0"
                    title="स्क्यान गरिएका छवि PDF हरूका लागि बाह्य AI मोडल प्रम्प्ट खोली सारांश र उपदफा निकाल्नुहोस्"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>बाह्य AI मोडल ({toDevaDigits(summaryCoverage.ocrNeededDocsCount)} स्क्यान PDF)</span>
                  </button>
                )}
                {onRecoverFromFirestore && (
                  <button
                    type="button"
                    disabled={recoveringFromFirestore || syncingToFirestore}
                    onClick={() => void onRecoverFromFirestore()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-bold text-xs cursor-pointer shrink-0"
                    title="Turso र GitHub बाट सबै PDF, दफा र उपदफा सारांश ताजा लोड गर्नुहोस्"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${recoveringFromFirestore ? 'animate-spin' : ''}`} />
                    <span>
                      {recoveringFromFirestore
                        ? 'Turso बाट लोड हुँदैछ...'
                        : 'Turso बाट सारांश ताजा गर्नुहोस्'}
                    </span>
                  </button>
                )}
                {onSyncAllSeedToFirestore && (
                  <button
                    type="button"
                    disabled={syncingToFirestore || recoveringFromFirestore}
                    onClick={() => void onSyncAllSeedToFirestore()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-xs cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingToFirestore ? 'animate-spin' : ''}`} />
                    <span>
                      {syncingToFirestore
                        ? 'Turso मा Transfer हुँदैछ...'
                        : isOwner
                          ? 'सबै डेटा Turso मा Transfer (PDF + दफा + उपदफा + Metadata)'
                          : 'सबै डेटा Turso + GitHub मा Transfer गर्नुहोस्'}
                    </span>
                  </button>
                )}
              </div>
            </div>
            {firestoreSyncStatus && (
              <div className="text-xs px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-medium">
                {firestoreSyncStatus}
              </div>
            )}
          </div>

          {/* Turso & External AI Sabdakosh Dictionary Management */}
          <div className="rounded-xl border border-amber-300/80 bg-white p-4 space-y-4 shadow-2xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-amber-100">
              <div className="space-y-0.5">
                <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <Book className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>शब्दकोश व्यवस्थापन (Turso LibSQL & बाह्य AI प्रम्प्ट)</span>
                </h4>
                <p className="text-[11px] text-slate-600">
                  भूमि शब्दकोश PDF बाट पृष्ठहरू छानी बाह्य AI (Gemini / ChatGPT) का लागि प्रम्प्ट निकाल्नुहोस् र बाह्य AI ले दिएको JSON लाई Turso तथा GitHub (<span className="font-mono text-slate-800">data/sabdakosh.json</span>) मा एक क्लिकमा सुरक्षित गर्नुहोस्।
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs px-2.5 py-1 rounded-full bg-amber-100 border border-amber-300 text-amber-900 font-bold">
                  {toDevaDigits(sabdakoshEntries.length)} शब्दहरू सुरक्षित
                </span>
                <button
                  type="button"
                  disabled={sabdakoshSyncingGithub}
                  onClick={() => void handleSyncSabdakoshGitHub()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-bold text-xs cursor-pointer"
                  title="सबै शब्दहरू GitHub data/sabdakosh.json मा commit गर्नुहोस्"
                >
                  <GitBranch className={`w-3.5 h-3.5 ${sabdakoshSyncingGithub ? 'animate-spin' : ''}`} />
                  <span>{sabdakoshSyncingGithub ? 'सिंक हुँदैछ...' : 'GitHub सिंक'}</span>
                </button>
              </div>
            </div>

            {sabdakoshFeedback && (
              <div className="text-xs px-3 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 font-medium flex items-center justify-between gap-2">
                <span>{sabdakoshFeedback}</span>
                <button
                  type="button"
                  onClick={() => setSabdakoshFeedback('')}
                  className="text-amber-800 hover:text-amber-950 cursor-pointer font-bold text-xs"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Step 1: Select PDF & Extract External AI Prompt */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <span className="w-5 h-5 rounded-full bg-amber-600 text-white text-[11px] inline-flex items-center justify-center font-bold">
                    १
                  </span>
                  <span>PDF बाट पृष्ठ छान्ने र बाह्य AI प्रम्प्ट (Text → Text वा JSON) कपी गर्ने:</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setSabdakoshPromptFormat('text')}
                      className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                        sabdakoshPromptFormat === 'text'
                          ? 'bg-amber-600 text-white'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      सादा Text (Text→Text)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSabdakoshPromptFormat('json')}
                      className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                        sabdakoshPromptFormat === 'json'
                          ? 'bg-amber-600 text-white'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      JSON ढाँचा
                    </button>
                  </div>
                  {sabdakoshCopiedPrompt && (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">
                      क्लिपबोर्डमा कपी भयो ✅
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-6 space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700">स्रोत PDF:</label>
                  <select
                    value={sabdakoshPdfPath}
                    onChange={e => setSabdakoshPdfPath(e.target.value)}
                    className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-medium"
                  >
                    <option value="१०. कानुनी संगालो/१०.२. भूमि शब्दकोश २०७७/भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf">
                      १०.२. भूमि शब्दकोश (तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf (३०२ पृष्ठ)
                    </option>
                    <option value="१०. कानुनी संगालो/१०.३. नेपाली बृहत् शब्दकोश नेपाल प्रज्ञा प्रिष्ठानद्वारा/नेपाली बृहत् शब्दकोश(दसौँ संस्करण २०७५),२०४०.pdf">
                      १०.३. नेपाली बृहत् शब्दकोश (दसौँ संस्करण २०७५),२०४०.pdf (१,३८० पृष्ठ)
                    </option>
                    {documents
                      .filter(
                        d =>
                          d.path !==
                            '१०. कानुनी संगालो/१०.२. भूमि शब्दकोश २०७७/भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf' &&
                          d.path !==
                            '१०. कानुनी संगालो/१०.३. नेपाली बृहत् शब्दकोश नेपाल प्रज्ञा प्रिष्ठानद्वारा/नेपाली बृहत् शब्दकोश(दसौँ संस्करण २०७५),२०४०.pdf'
                      )
                      .slice(0, 30)
                      .map(d => (
                        <option key={d.path} value={d.path}>
                          {d.folderId} {d.filename}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700">सुरु पृष्ठ:</label>
                  <input
                    type="number"
                    min={1}
                    max={1500}
                    value={sabdakoshStartPage}
                    onChange={e => setSabdakoshStartPage(Number(e.target.value))}
                    className="w-full text-xs px-2 py-1.5 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-medium text-center"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700">अन्तिम पृष्ठ:</label>
                  <input
                    type="number"
                    min={1}
                    max={1500}
                    value={sabdakoshEndPage}
                    onChange={e => setSabdakoshEndPage(Number(e.target.value))}
                    className="w-full text-xs px-2 py-1.5 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-amber-500 font-medium text-center"
                  />
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={sabdakoshExtracting}
                    onClick={() => void handleExtractSabdakoshPrompt()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold text-xs cursor-pointer transition-colors shadow-2xs"
                  >
                    <Copy className={`w-3.5 h-3.5 ${sabdakoshExtracting ? 'animate-spin' : ''}`} />
                    <span>{sabdakoshExtracting ? 'बन्दैछ...' : 'प्रम्प्ट कपी'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Step 2: Paste External AI Text-to-Text or JSON & Save to Turso & GitHub */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] inline-flex items-center justify-center font-bold">
                    २
                  </span>
                  <span>बाह्य AI बाट आएको सादा Text वा JSON यहाँ पेस्ट गरी सेभ गर्नुहोस्:</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {parsedSabdakoshPreview.entries.length > 0 && (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">
                      {toDevaDigits(parsedSabdakoshPreview.entries.length)} शब्द पहिचान ({parsedSabdakoshPreview.format.toUpperCase()})
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={parsedSabdakoshPreview.entries.length === 0}
                    onClick={() =>
                      handleConvertSabdakoshPreview(
                        parsedSabdakoshPreview.format === 'text' ? 'json' : 'text'
                      )
                    }
                    className="text-[11px] font-semibold px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
                    title="Text र JSON ढाँचाबीच रूपान्तरण गर्नुहोस्"
                  >
                    {parsedSabdakoshPreview.format === 'text' ? 'Text → JSON रूपान्तरण' : 'JSON → Text रूपान्तरण'}
                  </button>
                </div>
              </div>

              <textarea
                rows={5}
                value={sabdakoshJsonInput}
                onChange={e => setSabdakoshJsonInput(e.target.value)}
                placeholder='बाह्य AI बाट आएको सादा Text वा JSON दुवै यहाँ पेस्ट गर्न सक्नुहुन्छ, जस्तै (Text-to-Text):
शब्द: अकर
रोमन: akar
अंग्रेजी: tax free, without tax
पृष्ठ: 14
सन्दर्भ: भूमि शब्दकोश २०७७
अर्थ: सरकारी वा गैरसरकारी कर, पोत, शुल्क आदि नलाग्ने।
---
शब्द: कित्ता
अर्थ: नापी नक्सामा सिमाना छुट्ट्याइएको जग्गाको एक खण्ड वा टुक्रा।'
                className="w-full text-xs font-mono p-2.5 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  (सेभ गर्दा Turso Database, Local Cache र GitHub <span className="font-mono">data/sabdakosh.json</span> ३ वटैमा स्वतः सिंक हुनेछ)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!sabdakoshJsonInput.trim() || sabdakoshSaving}
                    onClick={() => void handleSaveSabdakoshJson()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-bold text-xs cursor-pointer shadow-2xs transition-colors"
                  >
                    <Database className={`w-3.5 h-3.5 ${sabdakoshSaving ? 'animate-spin' : ''}`} />
                    <span>{sabdakoshSaving ? 'Turso मा सेभ हुँदैछ...' : 'Turso मा सेभ & GitHub सिंक गर्नुहोस्'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Step 3: Browse Existing Dictionary Words, Test Audio & Remove */}
            <div className="space-y-2 pt-2 border-t border-slate-200">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    मौजुदा शब्दहरू ({toDevaDigits(sabdakoshEntries.length)} कुल):
                  </span>
                  {sabdakoshSearchFilter && (
                    <span className="text-[11px] text-slate-500">
                      ({toDevaDigits(filteredSabdakoshEntries.length)} भेटिए)
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={sabdakoshSearchFilter}
                  onChange={e => {
                    setSabdakoshSearchFilter(e.target.value);
                    setSabdakoshDisplayLimit(60);
                  }}
                  placeholder="शब्द खोज्नुहोस्..."
                  className="text-xs px-2.5 py-1 rounded-md border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-amber-500 w-full sm:w-60"
                />
              </div>

              <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                {filteredSabdakoshEntries.length === 0 ? (
                  <div className="text-center py-6 text-xs text-slate-500 bg-slate-50 rounded-lg border border-slate-200">
                    कुनै शब्द फेला परेन। माथिबाट नयाँ शब्दहरू थप्न सक्नुहुन्छ।
                  </div>
                ) : (
                  filteredSabdakoshEntries.slice(0, sabdakoshDisplayLimit).map(e => {
                    const isSpeaking = speakingSabdakoshId === e.id;
                    const isDeleting = deletingSabdakoshId === e.id;
                    return (
                      <div
                        key={e.id}
                        className="rounded-lg border border-amber-200 bg-amber-50/30 p-2.5 text-xs space-y-1.5 transition-colors hover:bg-amber-50/60"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-amber-950 font-bold text-sm">
                              {e.word}
                            </strong>
                            {e.romanized && (
                              <span className="text-[11px] text-slate-500 italic">
                                ({e.romanized})
                              </span>
                            )}
                            {e.englishTerm && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-medium">
                                {e.englishTerm}
                              </span>
                            )}
                            {e.category && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                {e.category}
                              </span>
                            )}
                            {e.page && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-amber-300 text-amber-800">
                                पृ. {toDevaDigits(e.page)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                if (isSpeaking) {
                                  stopSabdakoshSpeech();
                                  setSpeakingSabdakoshId(null);
                                } else {
                                  setSpeakingSabdakoshId(e.id);
                                  speakSabdakoshEntry(e, () => setSpeakingSabdakoshId(null));
                                }
                              }}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                                isSpeaking
                                  ? 'bg-rose-600 text-white animate-pulse'
                                  : 'bg-amber-600 hover:bg-amber-700 text-white'
                              }`}
                              title="TTS आवाज परीक्षण गर्नुहोस्"
                            >
                              {isSpeaking ? (
                                <>
                                  <Square className="w-2.5 h-2.5" />
                                  <span>रोक्नुहोस्</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="w-2.5 h-2.5" />
                                  <span>आवाज</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteSabdakoshWord(e.id, e.word)}
                              className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors"
                              title="यो शब्द Turso र GitHub बाट हटाउनुहोस्"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="text-slate-700 leading-relaxed text-[11px] bg-white p-2 rounded border border-amber-200/50">
                          {e.meaningNepali}
                        </div>

                        {e.referenceLaw && (
                          <div className="text-[10px] text-slate-500">
                            स्रोत: <span className="text-slate-700 font-medium">{e.referenceLaw}</span>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                {filteredSabdakoshEntries.length > sabdakoshDisplayLimit && (
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => setSabdakoshDisplayLimit(lim => lim + 60)}
                      className="px-3 py-1.5 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-950 font-semibold text-xs cursor-pointer"
                    >
                      थप ६० वटा देखाउनुहोस् ({toDevaDigits(filteredSabdakoshEntries.length - sabdakoshDisplayLimit)} बाँकी)
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Owner-Only: Single Owner + Admin Accounts Management (Turso + GitHub data/admins.json) */}
          {isOwner && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-amber-600" />
                    <span>स्थायी Owner र Admin व्यवस्थापन (Turso + GitHub)</span>
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    केवल स्थायी Owner ले मात्र Admin थप्न/हटाउन र सारांश/PDF डिलिट गर्न पाउनुहुन्छ। Gmail मात्र राखेर Admin थपेमा पहिलो Google Login मा Firebase UID स्वतः सेभ हुनेछ।
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(currentUser.uid);
                    setCopiedUid(true);
                    setTimeout(() => setCopiedUid(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-mono cursor-pointer shrink-0"
                  title="तपाईंको Firebase UID प्रतिलिपि गर्नुहोस्"
                >
                  {copiedUid ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>मेरो UID: {currentUser.uid.slice(0, 12)}...</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2">
                  <div className="text-[10px] font-bold text-amber-800 uppercase">स्थायी Single Owner (OWNER_EMAIL)</div>
                  <div className="font-mono text-slate-900 truncate">
                    {ownerInfo?.ownerEmail || currentUser.email}
                  </div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2">
                  <div className="text-[10px] font-bold text-indigo-800 uppercase">नियन्त्रण नियम (RBAC)</div>
                  <div className="text-slate-800 text-[11px]">
                    Admin ले थप्न/सच्याउन मात्र पाउने; डिलिट र Admin व्यवस्थापन Owner लाई मात्र।
                  </div>
                </div>
              </div>

              <form onSubmit={e => void handleAddAdminAccount(e)} className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-1">
                <input
                  type="email"
                  value={newAdminEmail}
                  onChange={e => setNewAdminEmail(e.target.value)}
                  placeholder="नयाँ Admin को Gmail ठेगाना (अनिवार्य)"
                  className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                  required
                />
                <input
                  type="text"
                  value={newAdminUid}
                  onChange={e => setNewAdminUid(e.target.value)}
                  placeholder="Firebase UID (वैकल्पिक — पहिलो Login मा स्वतः भरिन्छ)"
                  className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                />
                <button
                  type="submit"
                  disabled={savingAdmin}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold text-xs cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Admin थप्नुहोस्</span>
                </button>
              </form>

              {loadingAdmins ? (
                <div className="text-[11px] text-slate-500">Admin सूची Turso बाट लोड हुँदैछ...</div>
              ) : adminEntries.length > 0 ? (
                <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
                  {adminEntries.map(entry => (
                    <div
                      key={`${entry.email}_${entry.uid || 'pending'}`}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-semibold text-slate-900 truncate flex items-center gap-2 flex-wrap">
                          <span>{entry.email}</span>
                          {entry.uid ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono">
                              UID: {entry.uid}
                            </span>
                          ) : (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                              पहिलो Login पर्खँदै (Auto-UID)
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={savingAdmin}
                        onClick={() => void handleRemoveAdminAccount(entry)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>हटाउनुहोस्</span>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500">
                  Turso `admins` तालिकामा हाल कुनै अतिरिक्त Admin थपिएको छैन।
                </div>
              )}
            </div>
          )}

          {/* Owner-Only: Legacy Firestore Migration Tool (Download JSON + Direct Migrate to Turso & GitHub) */}
          {isOwner && (
            <div className="rounded-xl border-2 border-indigo-200 bg-gradient-to-br from-indigo-50/40 via-white to-emerald-50/30 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                    <Database className="w-4 h-4 text-indigo-600" />
                    <span>३-तर्फी ब्याकअप तथा पुरानो Firestore Migration टुल (Owner मात्र)</span>
                  </h4>
                  <p className="text-[11px] text-slate-600">
                    तपाईंको सबै डेटा Turso, GitHub (<span className="font-mono">data/summaries.json</span>, <span className="font-mono">data/pdfs.json</span>, <span className="font-mono">backups/daily-backup.json</span>) र Firestore ३ वटैमा सुरक्षित ब्याकअप सिंक वा पुरानो Firestore डेटा Import गर्नुहोस्।
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={loadingLegacy || migratingLegacy || runningDailyBackup}
                  onClick={() => void handleLoadLegacyFirestore()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 font-semibold text-xs cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingLegacy ? 'animate-spin' : ''}`} />
                  <span>{loadingLegacy ? 'Firestore पढिँदैछ...' : '१. Firestore डेटा पूर्वावलोकन'}</span>
                </button>

                <button
                  type="button"
                  disabled={loadingLegacy || migratingLegacy || runningDailyBackup}
                  onClick={() => void handleDownloadLegacyJson()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-900 font-semibold text-xs cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>२. JSON डाउनलोड गर्नुहोस्</span>
                </button>

                <button
                  type="button"
                  disabled={loadingLegacy || migratingLegacy || runningDailyBackup}
                  onClick={() => void handleMigrateLegacyToTurso()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer disabled:opacity-60 shadow-2xs"
                >
                  <Database className={`w-3.5 h-3.5 ${migratingLegacy ? 'animate-pulse' : ''}`} />
                  <span>
                    {migratingLegacy
                      ? legacyProgress || 'Turso + GitHub मा सिंक हुँदैछ...'
                      : 'Sync All Old Data to Turso & GitHub'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={loadingLegacy || migratingLegacy || runningDailyBackup}
                  onClick={() => void handleRunDailyBackupNow()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs cursor-pointer disabled:opacity-60"
                  title="Turso + Firestore बाट आजको पूर्ण ब्याकअप GitHub backups/daily-backup.json मा तुरुन्त सेभ गर्नुहोस्"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${runningDailyBackup ? 'animate-spin' : ''}`} />
                  <span>{runningDailyBackup ? 'ब्याकअप हुँदैछ...' : 'Daily Backup अबै चलाउनुहोस्'}</span>
                </button>
              </div>

              {legacyBundle && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <div className="text-[10px] text-slate-500">Firestore Admins</div>
                    <div className="font-bold text-slate-900">{toDevaDigits(legacyBundle.admins.length)}</div>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <div className="text-[10px] text-slate-500">PDF सारांश</div>
                    <div className="font-bold text-slate-900">{toDevaDigits(legacyBundle.pdfSummaries.length)}</div>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <div className="text-[10px] text-slate-500">दफा सारांश</div>
                    <div className="font-bold text-slate-900">{toDevaDigits(legacyBundle.dafaSummaries.length)}</div>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <div className="text-[10px] text-slate-500">PDF विवरण (Metadata)</div>
                    <div className="font-bold text-slate-900">{toDevaDigits(legacyBundle.pdfMetadata.length)}</div>
                  </div>
                </div>
              )}

              {legacyBundle && legacyBundle.warnings.length > 0 && (
                <div className="text-[11px] rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-900 space-y-0.5">
                  {legacyBundle.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}

              {legacyStatus && (
                <div
                  className={`text-xs rounded-lg px-3 py-2 border font-medium ${
                    legacyStatus.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {legacyStatus.text}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-Window 2: नयाँ संस्करण (GitHub डिफ + आधिकारिक स्रोत लिंक + रिपो परिमार्जन/हटाउने + संशोधन PDF स्वीकृति) */}
      {subWindow === 'new-version' && (
        <div className="space-y-4">
          {/* GitHub Repository Added/Modified PDF Scanner (Prominent Top Position) */}
          <div className="rounded-xl border-2 border-indigo-200 bg-gradient-to-br from-white to-indigo-50/30 p-4 sm:p-5 space-y-3 shadow-2xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-slate-900 text-sm sm:text-base flex items-center gap-2">
                    <GitCommit className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>GitHub रिपोमा राखिएका नयाँ वा परिवर्तित PDF हरू</span>
                  </h3>
                  {visibleGithubDiffs.length > 0 && (
                    <span className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                      {toDevaDigits(visibleGithubDiffs.length)} नयाँ भेटियो
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                  <span>जाँच गरिने GitHub रिपो:</span>
                  <a
                    href={`https://github.com/${githubRepoInfo.repo}/tree/${encodeURIComponent(
                      githubRepoInfo.branch
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-indigo-800 font-mono font-semibold"
                  >
                    <span>
                      {githubRepoInfo.repo} ({githubRepoInfo.branch})
                    </span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <span className="text-slate-500">· pdfs/ वा public/pdfs/ फोल्डरभित्रका सब-फोल्डर सहित स्क्यान हुन्छ</span>
                  {onSaveGithubRepoConfig && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftGithubRepo(githubRepoInfo.repo);
                        setDraftGithubBranch(githubRepoInfo.branch);
                        setEditingGithubConfig(prev => !prev);
                      }}
                      className="text-indigo-700 hover:underline font-semibold cursor-pointer"
                    >
                      {editingGithubConfig ? 'बन्द गर्नुहोस्' : 'रिपो/शाखा बदल्नुहोस्'}
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {visibleGithubDiffs.length > 1 && onSyncAllGithubPdfs && (
                  <button
                    type="button"
                    disabled={syncingAllGithub || scanningGithub}
                    onClick={async () => {
                      setSyncingAllGithub(true);
                      try {
                        const res = await onSyncAllGithubPdfs(visibleGithubDiffs);
                        if (res && typeof res === 'object' && 'ok' in res) {
                          setStatusMessage({
                            type: res.ok ? 'ok' : 'err',
                            text: res.message,
                          });
                        }
                      } finally {
                        setSyncingAllGithub(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-xs shrink-0 cursor-pointer shadow-xs"
                    title="सबै नयाँ PDF हरूलाई एकै पटक पोर्टलमा जोड्नुहोस्"
                  >
                    <FolderSync className={`w-3.5 h-3.5 ${syncingAllGithub ? 'animate-spin' : ''}`} />
                    <span>
                      {syncingAllGithub
                        ? 'सबै सिंक हुँदैछ...'
                        : `सबै (${toDevaDigits(visibleGithubDiffs.length)}) पोर्टलमा जोड्नुहोस्`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={scanningGithub}
                  onClick={onScanGithubNow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold text-xs shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningGithub ? 'animate-spin' : ''}`} />
                  <span>{scanningGithub ? 'स्क्यान हुँदैछ...' : 'GitHub जाँच गर्नुहोस्'}</span>
                </button>
              </div>
            </div>

            {editingGithubConfig && onSaveGithubRepoConfig && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-2.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      GitHub रिपो (owner/repo)
                    </label>
                    <input
                      type="text"
                      value={draftGithubRepo}
                      onChange={e => setDraftGithubRepo(e.target.value)}
                      placeholder="owner/repo वा पूरा https://github.com/owner/repo.git URL"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      शाखा (Branch)
                    </label>
                    <input
                      type="text"
                      value={draftGithubBranch}
                      onChange={e => setDraftGithubBranch(e.target.value)}
                      placeholder="main"
                      className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono text-xs"
                    />
                  </div>
                </div>
                {githubPublicRepos.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">उपलब्ध रिपोहरू:</span>
                    {githubPublicRepos.map(pr => (
                      <button
                        key={pr.fullName}
                        type="button"
                        onClick={() => {
                          setDraftGithubRepo(pr.fullName);
                          setDraftGithubBranch(pr.defaultBranch || 'main');
                        }}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-indigo-50 text-[11px] font-mono text-indigo-800 cursor-pointer"
                      >
                        {pr.isPrivate ? '🔒 ' : ''}{pr.fullName}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={scanningGithub}
                    onClick={async () => {
                      const res = await onSaveGithubRepoConfig(draftGithubRepo, draftGithubBranch);
                      if (res.ok) {
                        setEditingGithubConfig(false);
                        setStatusMessage({ type: 'ok', text: res.message });
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-600 text-white font-semibold text-xs cursor-pointer"
                  >
                    सेभ र स्क्यान गर्नुहोस्
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftGithubRepo('sushilpandeysp2026-git/Dafa');
                      setDraftGithubBranch('main');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-medium text-xs cursor-pointer"
                  >
                    मूल रिपोमा फर्काउनुहोस्
                  </button>
                </div>
              </div>
            )}

            {githubScanWarning && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-950 space-y-1">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">{githubScanWarning}</div>
                    <div className="text-[11px] text-amber-900">
                      स्थिति:{' '}
                      {githubHasToken
                        ? `${githubTokenSourceVar || 'GITHUB_TOKEN'} सक्रिय छ${
                            githubAuthLogin ? ` (@${githubAuthLogin})` : ''
                          }`
                        : 'सर्भर Secrets मा GitHub टोकन भेटिएन (पब्लिक रिपो मात्र पहुँच)'}{' '}
                      · पोर्टलका स्थानीय <code>public/pdfs/</code> फाइलहरू सामान्य रूपमा उपलब्ध छन्।
                    </div>
                  </div>
                </div>
              </div>
            )}

            {githubScanError && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{githubScanError}</span>
              </div>
            )}

            {visibleGithubDiffs.length === 0 ? (
              <p className="text-xs text-slate-500 py-1">
                {githubScanWarning
                  ? 'हाल GitHub रिपो पहुँच नभएकाले बाह्य रिपो डिफ देखाइएको छैन; पोर्टलभित्र रहेका स्थानीय PDF हरू सामान्य रूपमा चल्दछन्।'
                  : `हाल GitHub रिपो (${githubRepoInfo.repo}) को pdfs/ फोल्डरमा पोर्टलभन्दा बाहिर थपिएको वा परिवर्तन भएको नयाँ PDF भेटिएन।`}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {visibleGithubDiffs.map(item => (
                  <div
                    key={item.id}
                    className="py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenExternalAiModal({
                              pdfName: item.filename,
                              pdfPath: item.path,
                              folderId: (item.folderName.match(/^([०-९0-9]+\.)/) || [])[1] || '२.',
                              folderName: item.folderName,
                              subfolderName: item.subfolderName,
                              sourceLabel:
                                item.changeType === 'modified'
                                  ? 'GitHub परिवर्तित PDF'
                                  : 'GitHub नयाँ PDF',
                            })
                          }
                          className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-left cursor-pointer"
                        >
                          {item.filename}
                        </button>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            item.changeType === 'modified'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {item.changeType === 'modified' ? 'परिवर्तित (Modified)' : 'नयाँ (Added)'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {item.folderName}
                        {item.subfolderName ? ` → ${item.subfolderName}` : ''} ·{' '}
                        {Math.round((item.size || 0) / 1024).toLocaleString()} KB
                      </div>
                      <div className="text-[10px] font-mono text-indigo-700/80 break-all">
                        GitHub पथ: {item.path}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={syncingGithubId === item.id}
                        onClick={async () => {
                          setSyncingGithubId(item.id);
                          try {
                            const res = await onSyncGithubPdf(item);
                            if (res && typeof res === 'object' && 'ok' in res) {
                              setStatusMessage({
                                type: res.ok ? 'ok' : 'err',
                                text: res.message,
                              });
                            }
                          } finally {
                            setSyncingGithubId('');
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        <FolderSync className="w-3 h-3" />
                        <span>
                          {syncingGithubId === item.id ? 'सिंक हुँदैछ...' : 'पोर्टलमा जोड्नुहोस्'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onOpenExternalAiModal({
                            pdfName: item.filename,
                            pdfPath: item.path,
                            folderId: (item.folderName.match(/^([०-९0-9]+\.)/) || [])[1] || '२.',
                            folderName: item.folderName,
                            subfolderName: item.subfolderName,
                            sourceLabel: 'GitHub रिपो PDF',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold text-[11px] cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>बाह्य AI मोडल</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenApprovedPdf(item.path)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-[11px] cursor-pointer"
                      >
                        <Eye className="w-3 h-3 text-rose-600" />
                        <span>PDF हेर्ने</span>
                      </button>

                      <a
                        href={`https://github.com/${githubRepoInfo.repo}/blob/${encodeURIComponent(
                          githubRepoInfo.branch
                        )}/${item.path
                          .split('/')
                          .filter(Boolean)
                          .map(s => encodeURIComponent(s))
                          .join('/')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 font-semibold text-[11px]"
                        title="GitHub मा यो ठ्याक्कै फाइल खोल्नुहोस्"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>GitHub फाइल</span>
                      </a>

                      {onDismissGithubDiff && (
                        <button
                          type="button"
                          onClick={async () => {
                            await onDismissGithubDiff(item);
                            setStatusMessage({
                              type: 'ok',
                              text: `“${item.filename}” को अलर्ट पोर्टलबाट बन्द गरियो।`,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-semibold text-[11px] cursor-pointer"
                          title="यो PDF को GitHub अलर्ट सधैँका लागि बन्द गर्नुहोस्"
                        >
                          <BellOff className="w-3 h-3" />
                          <span>अलर्ट लुकाउनुहोस्</span>
                        </button>
                      )}

                      {isOwner && (
                        confirmRemovePath === item.path ? (
                          <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-0.5">
                            <button
                              type="button"
                              disabled={repoActionBusy}
                              onClick={() => void handleConfirmRemoveRepoDoc(item.path, item.sha)}
                              className="text-[11px] font-bold text-rose-700 hover:underline cursor-pointer"
                            >
                              हटाउने पक्का ✓
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemovePath('')}
                              className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              रद्द
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRemovePath(item.path)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-[11px] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>हटाउनुहोस्</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <OfficialSourcesMonitorPanel
            currentUser={currentUser}
            folders={folders}
            monitorData={officialMonitor}
            checking={checkingOfficial}
            autoCheckEnabled={autoMonitorOfficial}
            onToggleAutoCheck={onToggleAutoMonitorOfficial}
            onCheckNow={onCheckOfficialNow}
            onMarkAllSeen={onMarkOfficialSeen}
            onGoToUploadTab={onGoToUploadTab}
            onImportedToRepo={(entry, messageNe) => {
              onRepoDocAddedOrUpdated(entry);
              setStatusMessage({ type: 'ok', text: messageNe });
            }}
            onOpenExternalAiModal={onOpenExternalAiModal}
          />

          {/* Repo Added/Changed PDFs Manager: Modify / Remove / External AI 10-Col Update */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div>
                <h3 className="font-bold text-slate-900 text-sm sm:text-base flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    रिपोमा थपिएका / परिमार्जित PDF व्यवस्थापन ({toDevaDigits(repoManagedDocs.length)})
                  </span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  आधिकारिक पोर्टल, GitHub वा प्रयोगकर्ता अपलोडबाट रिपोमा सेभ भएका नयाँ PDF को नाम/फोल्डर परिमार्जन गर्न, बाह्य AI बाट १०-स्तम्भ डेटा सेभ गर्न वा हटाउन सक्नुहुन्छ।
                </p>
              </div>
            </div>

            {editingRepoDoc && (
              <form
                onSubmit={handleSaveModifyRepoDoc}
                className="rounded-xl border-2 border-amber-300 bg-amber-50/60 p-4 space-y-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2 font-bold text-amber-950">
                  <span>PDF परिमार्जन (नाम, फोल्डर वा सब-फोल्डर बदल्नुहोस्)</span>
                  <button
                    type="button"
                    onClick={() => setEditingRepoDoc(null)}
                    className="text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    ✕
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      फोल्डर
                    </label>
                    <select
                      value={editingRepoDoc.folderId}
                      onChange={e =>
                        setEditingRepoDoc(prev =>
                          prev ? { ...prev, folderId: e.target.value } : null
                        )
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    >
                      {folders.map(f => (
                        <option key={f.id} value={f.folderId}>
                          {f.folderName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      सब-फोल्डर (ऐच्छिक)
                    </label>
                    <input
                      type="text"
                      value={editingRepoDoc.subfolderName}
                      onChange={e =>
                        setEditingRepoDoc(prev =>
                          prev ? { ...prev, subfolderName: e.target.value } : null
                        )
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      प्रकार
                    </label>
                    <select
                      value={editingRepoDoc.submissionType}
                      onChange={e =>
                        setEditingRepoDoc(prev =>
                          prev
                            ? {
                                ...prev,
                                submissionType:
                                  e.target.value === 'new_version' ? 'new_version' : 'new_pdf',
                              }
                            : null
                        )
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    >
                      <option value="new_version">नयाँ संस्करण</option>
                      <option value="new_pdf">नयाँ थप PDF</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                    नयाँ नेपाली PDF नाम (संशोधन र ,वि.सं. मिति सहित)
                  </label>
                  <input
                    type="text"
                    required
                    value={editingRepoDoc.pdfName}
                    onChange={e =>
                      setEditingRepoDoc(prev =>
                        prev
                          ? {
                              ...prev,
                              pdfName: toDevaDigitsStr(e.target.value).replace(
                                /,([०-९0-9-]+)/,
                                (_, d) => `,${normalizeBsIssueDate(d)}`
                              ),
                            }
                          : null
                      )
                    }
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingRepoDoc(null)}
                    className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                  >
                    रद्द
                  </button>
                  <button
                    type="submit"
                    disabled={repoActionBusy}
                    className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white font-bold cursor-pointer"
                  >
                    {repoActionBusy ? 'सेभ हुँदैछ...' : 'परिमार्जन सेभ गर्नुहोस्'}
                  </button>
                </div>
              </form>
            )}

            {repoManagedDocs.length === 0 ? (
              <p className="text-xs text-slate-500">
                हालसम्म अतिरिक्त रूपमा रिपोमा थपिएको नयाँ PDF छैन। माथिबाट आधिकारिक पोर्टल वा GitHub बाट तान्न सक्नुहुन्छ।
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {repoManagedDocs.map(doc => (
                  <div
                    key={doc.path}
                    className="py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenExternalAiModal({
                            pdfName: doc.filename,
                            pdfPath: doc.path,
                            folderId: doc.folderId,
                            folderName: doc.folderName,
                            subfolderName: doc.subfolderName,
                            sourceUrl: doc.sourceUrl,
                            sourceLabel: 'रिपो दस्तावेज',
                          })
                        }
                        className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-left cursor-pointer"
                      >
                        {doc.filename}
                      </button>
                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span>{doc.folderName}</span>
                        {doc.subfolderName && <span>→ {doc.subfolderName}</span>}
                        <span>·</span>
                        <span>{toDevaDigits(doc.totalSections)} दफा</span>
                        <span>·</span>
                        <span>{toDevaDigits(doc.totalSchedules)} अनुसूची</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenExternalAiModal({
                            pdfName: doc.filename,
                            pdfPath: doc.path,
                            folderId: doc.folderId,
                            folderName: doc.folderName,
                            subfolderName: doc.subfolderName,
                            sourceUrl: doc.sourceUrl,
                            sourceLabel: 'रिपो दस्तावेज',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold text-[11px] cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>बाह्य AI मोडल</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setEditingRepoDoc({
                            currentPath: doc.path,
                            folderId: doc.folderId,
                            subfolderName: doc.subfolderName || '',
                            pdfName: doc.filename,
                            submissionType: doc.submissionType || 'new_version',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-semibold text-[11px] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>परिमार्जन</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenApprovedPdf(doc.path)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-[11px] cursor-pointer"
                      >
                        <Eye className="w-3 h-3 text-rose-600" />
                        <span>PDF हेर्ने</span>
                      </button>

                      {isOwner && (
                        confirmRemovePath === doc.path ? (
                          <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-0.5">
                            <button
                              type="button"
                              disabled={repoActionBusy}
                              onClick={() =>
                                void handleConfirmRemoveRepoDoc(doc.path, doc.githubSha)
                              }
                              className="text-[11px] font-bold text-rose-700 hover:underline cursor-pointer"
                            >
                              हटाउने पक्का ✓
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemovePath('')}
                              className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              रद्द
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRemovePath(doc.path)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-[11px] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>हटाउनुहोस्</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {renderSubmissionCards(
            pendingNewVersions,
            reviewedNewVersions,
            'हाल कुनै “नयाँ संस्करण” PDF स्वीकृतिका लागि प्रतीक्षारत छैन।',
            'indigo'
          )}
        </div>
      )}

      {/* Sub-Window 3: नयाँ थप PDF */}
      {subWindow === 'new-pdf' &&
        renderSubmissionCards(
          pendingNewPdfs,
          reviewedNewPdfs,
          'हाल कुनै “नयाँ थप PDF” स्वीकृतिका लागि प्रतीक्षारत छैन।',
          'emerald'
        )}

      {/* Sub-Window 4: खोज गुणस्तर तथा स्व-सुधार प्रयोगशाला */}
      {subWindow === 'search-qa' && (
        <SearchQualityLabPanel
          allRows={allRows}
          documents={documents}
          cachedDafaMap={cachedDafaMap || new Map()}
          cachedPdfSummaries={cachedPdfSummaries}
          onOpenPdf={onOpenApprovedPdf}
        />
      )}
    </FontSizeScope>
  );
};
