import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { PDFDocument } from 'pdf-lib';
import { validateNepaliSubmissionFilename } from '../utils/pdfUploadValidation.js';
import { resetLocalPdfIndex } from './pdfResolver.js';
import { rebuildAndSavePdfVoiceIndex } from './pdfVoiceIndexServer.js';
import { MASTER_SANGALO_CANDIDATE_PATHS } from '../data/sangaloCatalog.js';
import {
  ALLOWED_OFFICIAL_LINK_HOSTS,
  markOfficialSourcesSeen,
} from './officialSourcesMonitor.js';
import {
  fetchGitHubWithSmartAuth,
  probeGitHubUserAndRepos,
  resolveGitHubToken,
  type AccessibleGitHubRepoSummary,
} from './githubAuthHelper.js';
import {
  deleteCustomLegalRowsForPdfInTurso,
  deleteSummaryOrMetadataFromTursoAndGitHub,
  getAppKvStateFromTurso,
  getPdfSubmissionScreenshotFromTurso,
  isTursoConfigured,
  listCustomLegalRowsFromTurso,
  listPdfSubmissionsFromTurso,
  replaceCustomLegalRowsForPdfInTurso,
  setAppKvStateInTurso,
  upsertPdfSubmissionInTurso,
  upsertSummariesAndMetadataToTursoAndGitHub,
  verifyFirebaseTokenAndResolveRole,
} from './tursoGitHubStore.js';
import { buildDafaSummaryDocId } from '../utils/summaryDocIds.js';
import {
  sanitizeNepaliSummaryText,
  sanitizeObligationsList,
  sanitizeUpdafaItemsList,
} from '../utils/summarySanitizer.js';
import type {
  DafaSummaryItem,
  DocumentSummary,
  GitHubRepoPdfDiffItem,
  LegalRow,
  PdfSubmissionRecord,
  PdfSubmissionType,
  StoredDafaSummaryRecord,
  UpdafaSummaryItem,
} from '../types.js';

const SERVICE_DIR =
  typeof import.meta.dirname === 'string' && import.meta.dirname
    ? import.meta.dirname
    : typeof import.meta.url === 'string' && import.meta.url
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd();
const PROJECT_ROOT = path.resolve(SERVICE_DIR, '../..');
const STAGING_DIR = path.resolve(PROJECT_ROOT, 'submissions_pending');
const STAGING_SCREENSHOTS_DIR = path.resolve(STAGING_DIR, 'screenshots');
const STAGING_INDEX_FILE = path.resolve(STAGING_DIR, 'submissions_index.json');
const GITHUB_SHA_SNAPSHOT_FILE = path.resolve(STAGING_DIR, 'github_sha_snapshot.json');
const GITHUB_IGNORED_DIFFS_FILE = path.resolve(STAGING_DIR, 'github_ignored_diffs.json');
const GITHUB_REPO_CONFIG_FILE = path.resolve(STAGING_DIR, 'github_repo_config.json');
const PUBLIC_PDFS_DIR = path.resolve(PROJECT_ROOT, 'public/pdfs');
const APPROVED_MANIFEST_FILE = path.resolve(PUBLIC_PDFS_DIR, 'approved_uploads.json');
const REMOVED_MANIFEST_FILE = path.resolve(PUBLIC_PDFS_DIR, 'removed_pdfs.json');
const CUSTOM_ROWS_FILE = path.resolve(PUBLIC_PDFS_DIR, 'custom_legal_rows.json');
const BASE_DOCUMENTS_SUMMARY_FILE = path.resolve(PROJECT_ROOT, 'src/data/documents_summary.json');
const BASE_ALL_ROWS_FILE = path.resolve(PROJECT_ROOT, 'src/data/all_rows.json');

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isOwner: boolean;
  isAdmin: boolean;
  isAdminOrOwner: boolean;
}

export interface ApprovedUploadDocumentEntry extends DocumentSummary {
  submissionId: string;
  submissionType: PdfSubmissionType;
  amendmentLabel: string;
  issueDateBs: string;
  approvedAtIso: string;
  sourceUrl?: string;
  repoSynced: boolean;
  githubPushed?: boolean;
  githubSha?: string;
}

export async function verifyBearerFirebaseUser(
  authHeader: string | undefined
): Promise<VerifiedFirebaseUser> {
  const verified = await verifyFirebaseTokenAndResolveRole(authHeader);
  return {
    uid: verified.uid,
    email: verified.email,
    emailVerified: verified.emailVerified,
    displayName: verified.displayName,
    isOwner: verified.isOwner,
    isAdmin: verified.isAdmin,
    isAdminOrOwner: verified.isAdminOrOwner,
  };
}

function assertSafeAlphanumericId(val: string, label = 'ID'): string {
  const clean = String(val || '').trim();
  if (!/^[a-zA-Z0-9_\-]{3,128}$/.test(clean)) {
    throw new Error(`अमान्य ${label}`);
  }
  return clean;
}

function sanitizePathSegment(seg: string): string {
  const cleaned = String(seg || '')
    .normalize('NFC')
    .replace(/[\r\n\t\0]/g, '')
    .replace(/[<>:"|?*]/g, '')
    .replace(/\.\./g, '')
    .replace(/[/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

function resolveInsideDir(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('अवैध फाइल पथ अस्वीकार गरियो।');
  }
  return resolvedTarget;
}

function ensureStagingDir(): void {
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  fs.mkdirSync(STAGING_SCREENSHOTS_DIR, { recursive: true });
}

function parseAndValidateScreenshotBase64(rawInput: string): {
  buffer: Buffer;
  ext: 'png' | 'jpg' | 'webp';
  mime: string;
} {
  const cleaned = String(rawInput || '')
    .replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('कृपया PDF को माथिको हेडिङ (शीर्षक) देखिने स्क्रिनशट अनिवार्य रूपमा राख्नुहोस्।');
  }
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length < 100 || buffer.length > MAX_SCREENSHOT_BYTES) {
    throw new Error('हेडिङ स्क्रिनशटको साइज १०० बाइट देखि ५ MB भित्र हुनुपर्छ।');
  }
  // Verify PNG / JPEG / WEBP magic bytes
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { buffer, ext: 'png', mime: 'image/png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { buffer, ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { buffer, ext: 'webp', mime: 'image/webp' };
  }
  throw new Error('हेडिङ स्क्रिनशट वैध PNG, JPG वा WEBP छवि हुनुपर्छ।');
}

function readStagingIndexSync(): PdfSubmissionRecord[] {
  try {
    if (!fs.existsSync(STAGING_INDEX_FILE)) return [];
    const raw = fs.readFileSync(STAGING_INDEX_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function readStagingIndex(): Promise<PdfSubmissionRecord[]> {
  const local = readStagingIndexSync();
  if (!isTursoConfigured()) return local;
  try {
    const tursoItems = await listPdfSubmissionsFromTurso();
    if (tursoItems.length === 0) return local;
    const byId = new Map<string, PdfSubmissionRecord>();
    for (const item of local) {
      if (item?.submissionId) byId.set(item.submissionId, item);
    }
    for (const item of tursoItems) {
      if (item?.submissionId) byId.set(item.submissionId, item);
    }
    return Array.from(byId.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  } catch {
    return local;
  }
}

function writeStagingIndexLocal(items: PdfSubmissionRecord[]): void {
  try {
    ensureStagingDir();
    fs.writeFileSync(STAGING_INDEX_FILE, JSON.stringify(items, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

function readApprovedUploadsManifestSync(): ApprovedUploadDocumentEntry[] {
  try {
    if (!fs.existsSync(APPROVED_MANIFEST_FILE)) return [];
    const raw = fs.readFileSync(APPROVED_MANIFEST_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function readApprovedUploadsManifest(): Promise<ApprovedUploadDocumentEntry[]> {
  if (isTursoConfigured()) {
    const tursoItems = await getAppKvStateFromTurso<ApprovedUploadDocumentEntry[]>('approved_uploads');
    if (Array.isArray(tursoItems) && tursoItems.length > 0) {
      return tursoItems;
    }
  }
  return readApprovedUploadsManifestSync();
}

async function writeApprovedUploadsManifest(entries: ApprovedUploadDocumentEntry[]): Promise<void> {
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('approved_uploads', entries).catch(() => null);
  }
  try {
    fs.mkdirSync(PUBLIC_PDFS_DIR, { recursive: true });
    fs.writeFileSync(APPROVED_MANIFEST_FILE, JSON.stringify(entries, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

const DUAL_FOLDER_RESTORE_MIGRATION_KEY = 'migration_restore_bhumi_21st_f4_f11_v1';
const DUAL_FOLDER_RESTORE_PATHS = new Set<string>([
  'pdfs/४. नियमावली/भूमि सम्बन्धी (एक्काइसौ संसोधन) नियमहरु २०२१, २०८३-०२-११.pdf.pdf'.normalize('NFC'),
  'pdfs/११. जोड्नु पर्ने कानुन/११.१. भुमि आयोग हाल/भूमि सम्बन्धी (एक्काइसौ संसोधन) नियमहरु २०२१, २०८३-०२-११.pdf.pdf'.normalize(
    'NFC'
  ),
]);
let dualFolderRestoreInMemoryDone = false;
let dualFolderRestorePromise: Promise<void> | null = null;

async function ensureRequiredDualFolderPdfsRestored(): Promise<void> {
  if (dualFolderRestoreInMemoryDone || !isTursoConfigured()) return;
  if (dualFolderRestorePromise) {
    await dualFolderRestorePromise;
    return;
  }

  dualFolderRestorePromise = (async () => {
    try {
      const marker = await getAppKvStateFromTurso<{ done?: boolean }>(
        DUAL_FOLDER_RESTORE_MIGRATION_KEY
      );
      if (marker?.done) {
        dualFolderRestoreInMemoryDone = true;
        return;
      }

      const tursoItems = await getAppKvStateFromTurso<string[]>('removed_pdfs');
      if (Array.isArray(tursoItems)) {
        const cleaned = tursoItems
          .map(x => String(x || '').trim())
          .filter(p => p && !DUAL_FOLDER_RESTORE_PATHS.has(p.normalize('NFC')));
        if (cleaned.length !== tursoItems.length) {
          await setAppKvStateInTurso('removed_pdfs', Array.from(new Set(cleaned)));
          try {
            fs.mkdirSync(PUBLIC_PDFS_DIR, { recursive: true });
            fs.writeFileSync(
              REMOVED_MANIFEST_FILE,
              JSON.stringify(Array.from(new Set(cleaned)), null, 2),
              'utf8'
            );
          } catch {
            // ignore read-only fs errors
          }
        }
      }

      await setAppKvStateInTurso(DUAL_FOLDER_RESTORE_MIGRATION_KEY, {
        done: true,
        restoredAt: new Date().toISOString(),
      });
      dualFolderRestoreInMemoryDone = true;
    } catch {
      // Allow retry on next call if Turso is temporarily unreachable
    } finally {
      dualFolderRestorePromise = null;
    }
  })();

  await dualFolderRestorePromise;
}

function readRemovedPdfsListSync(): string[] {
  try {
    if (!fs.existsSync(REMOVED_MANIFEST_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(REMOVED_MANIFEST_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed.map(x => String(x || '')).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export async function readRemovedPdfsList(): Promise<string[]> {
  if (isTursoConfigured()) {
    await ensureRequiredDualFolderPdfsRestored();
    const tursoItems = await getAppKvStateFromTurso<string[]>('removed_pdfs');
    if (Array.isArray(tursoItems)) {
      return tursoItems.map(x => String(x || '')).filter(Boolean);
    }
  }
  return readRemovedPdfsListSync();
}

async function writeRemovedPdfsList(pathsList: string[]): Promise<void> {
  const unique = Array.from(new Set(pathsList.filter(Boolean)));
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('removed_pdfs', unique).catch(() => null);
  }
  try {
    fs.mkdirSync(PUBLIC_PDFS_DIR, { recursive: true });
    fs.writeFileSync(REMOVED_MANIFEST_FILE, JSON.stringify(unique, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

function readCustomLegalRowsSync(): LegalRow[] {
  try {
    if (!fs.existsSync(CUSTOM_ROWS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(CUSTOM_ROWS_FILE, 'utf8'));
    return Array.isArray(parsed) ? (parsed as LegalRow[]) : [];
  } catch {
    return [];
  }
}

export async function readCustomLegalRows(): Promise<LegalRow[]> {
  if (isTursoConfigured()) {
    const tursoRows = await listCustomLegalRowsFromTurso();
    if (tursoRows.length > 0) return tursoRows;
  }
  return readCustomLegalRowsSync();
}

function writeCustomLegalRowsLocal(rows: LegalRow[]): void {
  try {
    fs.mkdirSync(PUBLIC_PDFS_DIR, { recursive: true });
    fs.writeFileSync(CUSTOM_ROWS_FILE, JSON.stringify(rows, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

export async function readRepoLiveState(): Promise<{
  approvedUploads: ApprovedUploadDocumentEntry[];
  removedPaths: string[];
  customRows: LegalRow[];
}> {
  const [approvedUploads, removedPaths, customRows] = await Promise.all([
    readApprovedUploadsManifest(),
    readRemovedPdfsList(),
    readCustomLegalRows(),
  ]);
  return {
    approvedUploads,
    removedPaths,
    customRows,
  };
}

async function readGitHubShaSnapshot(): Promise<Record<string, string>> {
  if (isTursoConfigured()) {
    const tursoSnap = await getAppKvStateFromTurso<Record<string, string>>('github_sha_snapshot');
    if (tursoSnap && typeof tursoSnap === 'object') return tursoSnap;
  }
  try {
    if (!fs.existsSync(GITHUB_SHA_SNAPSHOT_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(GITHUB_SHA_SNAPSHOT_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function writeGitHubShaSnapshot(map: Record<string, string>): Promise<void> {
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('github_sha_snapshot', map).catch(() => null);
  }
  try {
    ensureStagingDir();
    fs.writeFileSync(GITHUB_SHA_SNAPSHOT_FILE, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

async function readIgnoredGithubDiffs(): Promise<Record<string, string>> {
  if (isTursoConfigured()) {
    const tursoVal = await getAppKvStateFromTurso<Record<string, string>>('github_ignored_diffs');
    if (tursoVal && typeof tursoVal === 'object') return tursoVal;
  }
  try {
    if (!fs.existsSync(GITHUB_IGNORED_DIFFS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(GITHUB_IGNORED_DIFFS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function writeIgnoredGithubDiffs(map: Record<string, string>): Promise<void> {
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('github_ignored_diffs', map).catch(() => null);
  }
  try {
    ensureStagingDir();
    fs.writeFileSync(GITHUB_IGNORED_DIFFS_FILE, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
}

export async function getActiveGitHubRepoConfig(): Promise<{ repo: string; branch: string }> {
  let savedRepo = '';
  let savedBranch = '';
  if (isTursoConfigured()) {
    const tursoCfg = await getAppKvStateFromTurso<{ repo?: string; branch?: string }>(
      'github_repo_config'
    );
    if (tursoCfg) {
      if (typeof tursoCfg.repo === 'string') savedRepo = tursoCfg.repo.trim();
      if (typeof tursoCfg.branch === 'string') savedBranch = tursoCfg.branch.trim();
    }
  }
  if (!savedRepo) {
    try {
      if (fs.existsSync(GITHUB_REPO_CONFIG_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(GITHUB_REPO_CONFIG_FILE, 'utf8'));
        if (parsed && typeof parsed.repo === 'string') savedRepo = parsed.repo.trim();
        if (parsed && typeof parsed.branch === 'string') savedBranch = parsed.branch.trim();
      }
    } catch {
      // ignore malformed config
    }
  }
  const envRepo = (process.env.GITHUB_PDF_REPO || '').trim();
  const envBranch = (process.env.GITHUB_PDF_BRANCH || '').trim();
  return {
    repo: savedRepo || envRepo || 'sushilpandeysp2026-git/Dafa',
    branch: savedBranch || envBranch || 'main',
  };
}

export async function saveActiveGitHubRepoConfig(params: {
  reviewer: VerifiedFirebaseUser;
  repo: string;
  branch?: string;
}): Promise<{ repo: string; branch: string; messageNe: string }> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('GitHub रिपो सेटिङ परिवर्तन गर्ने अधिकार Owner वा Admin लाई मात्र छ।');
  }
  const cleanRepo = String(params.repo || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(cleanRepo)) {
    throw new Error('कृपया मान्य GitHub रिपो नाम (जस्तै: sushilpandeysp2026-git/Dafa) लेख्नुहोस्।');
  }
  const cleanBranch = String(params.branch || 'main').trim() || 'main';
  const prev = await getActiveGitHubRepoConfig();
  const payload = {
    repo: cleanRepo,
    branch: cleanBranch,
    updatedAtIso: new Date().toISOString(),
  };
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('github_repo_config', payload).catch(() => null);
  }
  try {
    ensureStagingDir();
    fs.writeFileSync(GITHUB_REPO_CONFIG_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors
  }
  if (prev.repo !== cleanRepo) {
    await writeGitHubShaSnapshot({});
  }
  return {
    repo: cleanRepo,
    branch: cleanBranch,
    messageNe: `GitHub रिपो सेटिङ “${cleanRepo} (${cleanBranch})” मा अद्यावधिक गरियो।`,
  };
}

function readBaseDocumentPathsSet(): Set<string> {
  const set = new Set<string>(
    MASTER_SANGALO_CANDIDATE_PATHS.map(p => String(p).normalize('NFC').trim())
  );
  try {
    if (!fs.existsSync(BASE_DOCUMENTS_SUMMARY_FILE)) return set;
    const parsed = JSON.parse(fs.readFileSync(BASE_DOCUMENTS_SUMMARY_FILE, 'utf8'));
    if (!Array.isArray(parsed)) return set;
    for (const d of parsed) {
      const p = String(d?.path || '').normalize('NFC').trim();
      if (p) set.add(p);
    }
    return set;
  } catch {
    return set;
  }
}

export async function listServerStagingQueue(): Promise<PdfSubmissionRecord[]> {
  return readStagingIndex();
}

export async function stageUserUploadedPdf(params: {
  user: VerifiedFirebaseUser;
  folderId: string;
  folderName: string;
  subfolderName?: string;
  pdfName: string;
  submissionType: PdfSubmissionType;
  base64Pdf: string;
  headingScreenshotBase64: string;
}): Promise<{
  record: PdfSubmissionRecord;
}> {
  const folderId = sanitizePathSegment(params.folderId);
  const folderName = sanitizePathSegment(params.folderName);
  const subfolderName = sanitizePathSegment(params.subfolderName || '');
  if (!folderId || !folderName) {
    throw new Error('कृपया लक्षित फोल्डर छान्नुहोस्।');
  }

  // Verify folderName maps to a legitimate directory inside public/pdfs
  const folderDir = resolveInsideDir(PUBLIC_PDFS_DIR, folderName);
  if (!fs.existsSync(folderDir) || !fs.statSync(folderDir).isDirectory()) {
    throw new Error('छानिएको फोल्डर रिपो भित्र फेला परेन।');
  }

  const nameCheck = validateNepaliSubmissionFilename(params.pdfName);
  if (!nameCheck.valid) {
    throw new Error(nameCheck.errors[0] || 'PDF नाम ढाँचा मिलेन।');
  }

  const screenshotParsed = parseAndValidateScreenshotBase64(params.headingScreenshotBase64);

  const rawBase64 = String(params.base64Pdf || '')
    .replace(/^data:application\/pdf;base64,/i, '')
    .replace(/\s+/g, '');
  if (!rawBase64) {
    throw new Error('कृपया मान्य PDF फाइल छान्नुहोस्।');
  }

  const pdfBuffer = Buffer.from(rawBase64, 'base64');
  if (pdfBuffer.length < 100 || pdfBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('PDF फाइलको साइज १०० बाइट देखि २५ MB भित्र हुनुपर्छ।');
  }

  // Verify PDF magic header
  if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('अपलोड गरिएको फाइल वैध PDF (%PDF-) होइन।');
  }

  let totalPages = 1;
  try {
    const pdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    totalPages = Math.max(1, Math.min(5000, pdfDoc.getPageCount()));
  } catch {
    throw new Error('PDF फाइल पढ्न सकिएन। कृपया क्षतिग्रस्त नभएको वैध PDF अपलोड गर्नुहोस्।');
  }

  ensureStagingDir();
  const suffix = crypto.randomBytes(5).toString('hex');
  const stamp = Date.now();
  const stagingId = `stg_${stamp}_${suffix}`;
  const submissionId = `sub_${stamp}_${suffix}`;

  const stagingFile = resolveInsideDir(STAGING_DIR, `${stagingId}.pdf`);
  fs.writeFileSync(stagingFile, pdfBuffer);

  const screenshotFile = resolveInsideDir(
    STAGING_SCREENSHOTS_DIR,
    `${stagingId}.${screenshotParsed.ext}`
  );
  fs.writeFileSync(screenshotFile, screenshotParsed.buffer);

  const relSegments = subfolderName
    ? ['pdfs', folderName, subfolderName, nameCheck.canonicalName]
    : ['pdfs', folderName, nameCheck.canonicalName];
  const targetPdfPath = relSegments.join('/');

  const nowIso = new Date().toISOString();
  const record: PdfSubmissionRecord = {
    submissionId,
    folderId,
    folderName,
    subfolderName,
    pdfName: nameCheck.canonicalName,
    targetPdfPath,
    lawTitle: nameCheck.lawTitle.slice(0, 250),
    amendmentLabel: (nameCheck.amendmentLabel || 'संशोधन').slice(0, 120),
    issueDateBs: nameCheck.issueDateBs,
    submissionType: params.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
    stagingId,
    fileSizeBytes: pdfBuffer.length,
    totalPages,
    status: 'pending',
    submittedByUid: params.user.uid,
    submitterDisplayName: params.user.displayName,
    reviewNote: '',
    reviewedByUid: '',
    repoSynced: false,
    hasHeadingScreenshot: true,
    headingScreenshotMime: screenshotParsed.mime,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const index = (await readStagingIndex()).filter(r => r.submissionId !== submissionId);
  index.unshift(record);
  writeStagingIndexLocal(index);

  if (isTursoConfigured()) {
    await upsertPdfSubmissionInTurso(
      record,
      screenshotParsed.buffer.toString('base64'),
      screenshotParsed.mime
    );
  }

  return { record };
}

export function resolveStagedPdfPath(stagingId: string): string {
  const safeId = assertSafeAlphanumericId(stagingId, 'stagingId');
  const candidate = resolveInsideDir(STAGING_DIR, `${safeId}.pdf`);
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    throw new Error('प्रतीक्षारत PDF फाइल फेला परेन।');
  }
  return candidate;
}

export function resolveStagedScreenshotPath(stagingId: string): {
  filePath: string;
  mime: string;
} {
  const safeId = assertSafeAlphanumericId(stagingId, 'stagingId');
  const candidates: Array<{ ext: string; mime: string }> = [
    { ext: 'png', mime: 'image/png' },
    { ext: 'jpg', mime: 'image/jpeg' },
    { ext: 'webp', mime: 'image/webp' },
  ];
  for (const item of candidates) {
    const filePath = resolveInsideDir(STAGING_SCREENSHOTS_DIR, `${safeId}.${item.ext}`);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return { filePath, mime: item.mime };
    }
  }
  throw new Error('PDF माथिको हेडिङ स्क्रिनशट फेला परेन।');
}

export async function resolveStagedScreenshotBuffer(stagingId: string): Promise<{
  filePath?: string;
  buffer?: Buffer;
  mime: string;
}> {
  try {
    return resolveStagedScreenshotPath(stagingId);
  } catch {
    const safeId = assertSafeAlphanumericId(stagingId, 'stagingId');
    const fromTurso = await getPdfSubmissionScreenshotFromTurso(safeId);
    if (fromTurso) {
      return { buffer: fromTurso.buffer, mime: fromTurso.mime };
    }
    throw new Error('PDF माथिको हेडिङ स्क्रिनशट फेला परेन।');
  }
}

async function tryCommitToGitHubRepo(params: {
  targetPdfPath: string;
  pdfBuffer: Buffer;
  commitMessage: string;
}): Promise<{ pushed: boolean; detail: string }> {
  const { token } = resolveGitHubToken();
  if (!token) {
    return { pushed: false, detail: 'GITHUB_TOKEN सेट नभएकाले स्थानीय रिपोमा मात्र सेभ गरियो।' };
  }

  const activeCfg = await getActiveGitHubRepoConfig();
  const repo = (process.env.GITHUB_SUBMISSIONS_REPO || activeCfg.repo).trim();
  const branch = activeCfg.branch.trim();
  const encodeGitHubSegments = (p: string) =>
    p
      .split('/')
      .filter(Boolean)
      .map(s => encodeURIComponent(s))
      .join('/');

  try {
    // Prefer public/pdfs/... if the target repo stores PDFs under public/pdfs (full project repo),
    // otherwise fall back to root pdfs/... (PDF-only repo).
    let effectiveRepoPath = params.targetPdfPath;
    if (!effectiveRepoPath.startsWith('public/')) {
      const pubDirCheck = await fetchGitHubWithSmartAuth(
        `https://api.github.com/repos/${repo}/contents/public/pdfs?ref=${encodeURIComponent(branch)}`,
        { tokenOverride: token }
      );
      if (pubDirCheck.ok) {
        effectiveRepoPath = `public/${effectiveRepoPath}`;
      }
    }

    const encodedPath = encodeGitHubSegments(effectiveRepoPath);
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodedPath}`;

    let existingSha: string | undefined;
    const getRes = await fetchGitHubWithSmartAuth(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      tokenOverride: token,
    });
    if (getRes.ok) {
      const existingJson = (await getRes.json()) as any;
      if (existingJson?.sha) existingSha = String(existingJson.sha);
    }

    const putRes = await fetchGitHubWithSmartAuth(apiUrl, {
      method: 'PUT',
      tokenOverride: token,
      extraHeaders: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: params.commitMessage,
        content: params.pdfBuffer.toString('base64'),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });

    if (!putRes.ok) {
      return {
        pushed: false,
        detail: `GitHub पुस HTTP ${putRes.status} (स्थानीय रिपोमा सुरक्षित छ)।`,
      };
    }

    return { pushed: true, detail: `GitHub रिपो (${repo}) मा सफलतापूर्वक सेभ गरियो।` };
  } catch (err: any) {
    return {
      pushed: false,
      detail: err?.message || 'GitHub जडान त्रुटि (स्थानीय रिपोमा सुरक्षित छ)।',
    };
  }
}

export async function reviewPdfSubmissionOnServer(params: {
  reviewer: VerifiedFirebaseUser;
  submissionId: string;
  stagingId: string;
  action: 'approve' | 'reject';
  submissionType: PdfSubmissionType;
  folderId: string;
  folderName: string;
  subfolderName?: string;
  pdfName: string;
  reviewNote?: string;
  fallbackRecord?: Partial<PdfSubmissionRecord>;
}): Promise<{
  status: 'approved' | 'rejected';
  targetPdfPath: string;
  repoSynced: boolean;
  githubPushed: boolean;
  messageNe: string;
  approvedEntry?: ApprovedUploadDocumentEntry;
}> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }

  const submissionId = assertSafeAlphanumericId(params.submissionId, 'submissionId');
  const stagingId = assertSafeAlphanumericId(params.stagingId, 'stagingId');
  const index = await readStagingIndex();
  const existingIdx = index.findIndex(r => r.submissionId === submissionId || r.stagingId === stagingId);
  const baseRec = existingIdx >= 0 ? index[existingIdx] : params.fallbackRecord;

  if (params.action === 'reject') {
    const cleanNote = String(params.reviewNote || 'अस्वीकृत गरियो').slice(0, 500);
    if (existingIdx >= 0) {
      index[existingIdx] = {
        ...index[existingIdx],
        status: 'rejected',
        reviewNote: cleanNote,
        reviewedByUid: params.reviewer.uid,
        repoSynced: false,
        updatedAt: new Date().toISOString(),
      };
      writeStagingIndexLocal(index);
      if (isTursoConfigured()) {
        await upsertPdfSubmissionInTurso(index[existingIdx]).catch(() => null);
      }
    } else if (baseRec && isTursoConfigured()) {
      await upsertPdfSubmissionInTurso({
        ...(baseRec as PdfSubmissionRecord),
        submissionId,
        stagingId,
        status: 'rejected',
        reviewNote: cleanNote,
        reviewedByUid: params.reviewer.uid,
        repoSynced: false,
        updatedAt: new Date().toISOString(),
      }).catch(() => null);
    }
    return {
      status: 'rejected',
      targetPdfPath: String(baseRec?.targetPdfPath || ''),
      repoSynced: false,
      githubPushed: false,
      messageNe: 'यो PDF अनुरोध अस्वीकृत गरियो।',
    };
  }

  // Approve: validate folder + filename, move/copy into public/pdfs/... + optionally push to GitHub
  const folderId = sanitizePathSegment(params.folderId || baseRec?.folderId || '');
  const folderName = sanitizePathSegment(params.folderName || baseRec?.folderName || '');
  const subfolderName = sanitizePathSegment(params.subfolderName ?? baseRec?.subfolderName ?? '');

  if (!folderId || !folderName) {
    throw new Error('लक्षित फोल्डर आवश्यक छ।');
  }
  const folderDir = resolveInsideDir(PUBLIC_PDFS_DIR, folderName);
  if (!fs.existsSync(folderDir) || !fs.statSync(folderDir).isDirectory()) {
    throw new Error('छानिएको फोल्डर रिपोमा उपलब्ध छैन।');
  }

  const nameCheck = validateNepaliSubmissionFilename(params.pdfName || baseRec?.pdfName || '');
  if (!nameCheck.valid) {
    throw new Error(nameCheck.errors[0] || 'अमान्य नेपाली PDF नाम।');
  }

  const stagedFilePath = resolveStagedPdfPath(stagingId);
  const pdfBuffer = fs.readFileSync(stagedFilePath);

  const targetDir = subfolderName
    ? resolveInsideDir(folderDir, subfolderName)
    : folderDir;
  fs.mkdirSync(targetDir, { recursive: true });
  const finalFilePath = resolveInsideDir(targetDir, nameCheck.canonicalName);
  fs.writeFileSync(finalFilePath, pdfBuffer);
  resetLocalPdfIndex();

  const targetPdfPath = subfolderName
    ? `pdfs/${folderName}/${subfolderName}/${nameCheck.canonicalName}`
    : `pdfs/${folderName}/${nameCheck.canonicalName}`;

  const ghResult = await tryCommitToGitHubRepo({
    targetPdfPath,
    pdfBuffer,
    commitMessage: `Add approved legal PDF: ${nameCheck.canonicalName}`,
  });

  const approvedAtIso = new Date().toISOString();
  const approvedEntry: ApprovedUploadDocumentEntry = {
    path: targetPdfPath,
    folderId,
    folderName,
    subfolderId: '',
    subfolderName,
    filename: nameCheck.canonicalName,
    size: pdfBuffer.length,
    category: folderName,
    totalSections: 0,
    totalSchedules: 0,
    totalRows: 0,
    submissionId,
    submissionType: params.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
    amendmentLabel: nameCheck.amendmentLabel || 'संशोधन',
    issueDateBs: nameCheck.issueDateBs,
    approvedAtIso,
    repoSynced: true,
    githubPushed: ghResult.pushed,
  };

  const manifest = (await readApprovedUploadsManifest()).filter(
    e => e.path !== targetPdfPath && e.submissionId !== submissionId
  );
  manifest.unshift(approvedEntry);
  await writeApprovedUploadsManifest(manifest);

  if (isTursoConfigured()) {
    await upsertSummariesAndMetadataToTursoAndGitHub({
      actorUid: params.reviewer.uid,
      pdfMetadata: [
        {
          ...approvedEntry,
          description: baseRec?.lawTitle || approvedEntry.amendmentLabel,
          updatedByUid: params.reviewer.uid,
        },
      ],
      commitMessage: `Sync PDF metadata for ${approvedEntry.filename}`,
    }).catch(() => null);
  }

  try {
    rebuildAndSavePdfVoiceIndex([approvedEntry]);
  } catch {
    // non-fatal
  }

  if (existingIdx >= 0) {
    index[existingIdx] = {
      ...index[existingIdx],
      status: 'approved',
      submissionType: approvedEntry.submissionType,
      folderId,
      folderName,
      subfolderName,
      pdfName: nameCheck.canonicalName,
      targetPdfPath,
      reviewNote: String(params.reviewNote || 'स्वीकृत भई रिपोमा सेभ भयो').slice(0, 500),
      reviewedByUid: params.reviewer.uid,
      repoSynced: true,
      githubPushed: ghResult.pushed,
      updatedAt: approvedAtIso,
    };
    writeStagingIndexLocal(index);
    if (isTursoConfigured()) {
      await upsertPdfSubmissionInTurso(index[existingIdx]).catch(() => null);
    }
  }

  return {
    status: 'approved',
    targetPdfPath,
    repoSynced: true,
    githubPushed: ghResult.pushed,
    messageNe: ghResult.pushed
      ? `स्वीकृत भई रिपो (public/pdfs र GitHub) मा सेभ गरियो!`
      : `स्वीकृत भई स्थानीय रिपो (public/pdfs) मा सेभ गरियो (${ghResult.detail})`,
    approvedEntry,
  };
}

async function tryDeleteFromGitHubRepo(params: {
  targetPdfPath: string;
  commitMessage: string;
}): Promise<{ deleted: boolean; detail: string }> {
  const { token } = resolveGitHubToken();
  if (!token) {
    return { deleted: false, detail: 'GITHUB_TOKEN सेट नभएकाले स्थानीय रिपोबाट मात्र हटाइयो।' };
  }

  const activeCfg = await getActiveGitHubRepoConfig();
  const repo = (process.env.GITHUB_SUBMISSIONS_REPO || activeCfg.repo).trim();
  const branch = activeCfg.branch.trim();
  const encodeGitHubSegments = (p: string) =>
    p
      .split('/')
      .filter(Boolean)
      .map(s => encodeURIComponent(s))
      .join('/');

  try {
    const candidatePaths = params.targetPdfPath.startsWith('public/')
      ? [params.targetPdfPath]
      : [`public/${params.targetPdfPath}`, params.targetPdfPath];
    let apiUrl = `https://api.github.com/repos/${repo}/contents/${encodeGitHubSegments(params.targetPdfPath)}`;
    let sha = '';
    let lastGetStatus = 404;

    for (const cp of candidatePaths) {
      const candidateUrl = `https://api.github.com/repos/${repo}/contents/${encodeGitHubSegments(cp)}`;
      const getRes = await fetchGitHubWithSmartAuth(`${candidateUrl}?ref=${encodeURIComponent(branch)}`, {
        tokenOverride: token,
      });
      lastGetStatus = getRes.status;
      if (getRes.ok) {
        const existingJson = (await getRes.json()) as any;
        if (existingJson?.sha) {
          sha = String(existingJson.sha);
          apiUrl = candidateUrl;
          break;
        }
      }
    }

    if (!sha) {
      return { deleted: false, detail: `GitHub फाइल फेला परेन (${lastGetStatus})` };
    }

    const delRes = await fetchGitHubWithSmartAuth(apiUrl, {
      method: 'DELETE',
      tokenOverride: token,
      extraHeaders: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: params.commitMessage,
        sha,
        branch,
      }),
    });

    if (!delRes.ok) {
      return { deleted: false, detail: `GitHub हटाउने HTTP ${delRes.status}` };
    }
    return { deleted: true, detail: `GitHub रिपो (${repo}) बाट समेत हटाइयो।` };
  } catch (err: any) {
    return { deleted: false, detail: err?.message || 'GitHub हटाउँदा त्रुटि भयो।' };
  }
}

function assertValidOfficialPdfImportUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('अमान्य आधिकारिक PDF URL।');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('केवल http वा https आधिकारिक URL मात्र मान्य हुन्छ।');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_OFFICIAL_LINK_HOSTS.has(host)) {
    throw new Error(
      'केवल नेपाल कानून आयोग, मुद्रण विभाग र सर्वोच्च अदालतका आधिकारिक .gov.np डोमेनबाट मात्र सिधै तान्न मिल्छ।'
    );
  }
  return parsed;
}

export async function importOfficialPdfToRepo(params: {
  reviewer: VerifiedFirebaseUser;
  sourceUrl: string;
  folderId: string;
  folderName: string;
  subfolderName?: string;
  pdfName: string;
  submissionType: PdfSubmissionType;
}): Promise<{
  approvedEntry: ApprovedUploadDocumentEntry;
  totalPages: number;
  githubPushed: boolean;
  messageNe: string;
}> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }

  const parsedUrl = assertValidOfficialPdfImportUrl(params.sourceUrl);
  const folderId = sanitizePathSegment(params.folderId);
  const folderName = sanitizePathSegment(params.folderName);
  const subfolderName = sanitizePathSegment(params.subfolderName || '');
  if (!folderId || !folderName) {
    throw new Error('कृपया लक्षित फोल्डर छान्नुहोस्।');
  }
  const folderDir = resolveInsideDir(PUBLIC_PDFS_DIR, folderName);
  if (!fs.existsSync(folderDir) || !fs.statSync(folderDir).isDirectory()) {
    throw new Error('छानिएको फोल्डर रिपोमा उपलब्ध छैन।');
  }

  const nameCheck = validateNepaliSubmissionFilename(params.pdfName);
  if (!nameCheck.valid) {
    throw new Error(nameCheck.errors[0] || 'PDF नामको ढाँचा मिलेन।');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  let pdfBuffer: Buffer;
  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NepalLegalPortalImporter/1.0)',
        Accept: 'application/pdf,*/*',
      },
    });
    if (!res.ok) {
      throw new Error(`आधिकारिक वेबसाइटबाट PDF डाउनलोड हुन सकेन (HTTP ${res.status})।`);
    }
    const finalUrl = new URL(res.url || parsedUrl.toString());
    if (!ALLOWED_OFFICIAL_LINK_HOSTS.has(finalUrl.hostname.toLowerCase())) {
      throw new Error('रिडाइरेक्ट ठेगाना आधिकारिक .gov.np डोमेन भित्र परेन।');
    }
    const arrayBuf = await res.arrayBuffer();
    pdfBuffer = Buffer.from(arrayBuf);
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('आधिकारिक पोर्टलबाट PDF डाउनलोड समय सकियो (Timeout)।');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (pdfBuffer.length < 100 || pdfBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('आधिकारिक PDF फाइलको साइज २५ MB भन्दा कम हुनुपर्छ।');
  }
  if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('उक्त URL बाट प्राप्त फाइल वैध PDF (%PDF-) होइन।');
  }

  let totalPages = 1;
  try {
    const pdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
    totalPages = Math.max(1, Math.min(5000, pdfDoc.getPageCount()));
  } catch {
    throw new Error('प्राप्त PDF फाइल पार्स गर्न सकिएन।');
  }

  const targetDir = subfolderName ? resolveInsideDir(folderDir, subfolderName) : folderDir;
  fs.mkdirSync(targetDir, { recursive: true });
  const finalFilePath = resolveInsideDir(targetDir, nameCheck.canonicalName);
  fs.writeFileSync(finalFilePath, pdfBuffer);
  resetLocalPdfIndex();

  const targetPdfPath = subfolderName
    ? `pdfs/${folderName}/${subfolderName}/${nameCheck.canonicalName}`
    : `pdfs/${folderName}/${nameCheck.canonicalName}`;

  const ghResult = await tryCommitToGitHubRepo({
    targetPdfPath,
    pdfBuffer,
    commitMessage: `Import official legal PDF: ${nameCheck.canonicalName}`,
  });

  const approvedAtIso = new Date().toISOString();
  const submissionId = `imp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const approvedEntry: ApprovedUploadDocumentEntry = {
    path: targetPdfPath,
    folderId,
    folderName,
    subfolderId: '',
    subfolderName,
    filename: nameCheck.canonicalName,
    size: pdfBuffer.length,
    category: folderName,
    totalSections: 0,
    totalSchedules: 0,
    totalRows: 0,
    submissionId,
    submissionType: params.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
    amendmentLabel: nameCheck.amendmentLabel || 'आधिकारिक प्रकाशन',
    issueDateBs: nameCheck.issueDateBs,
    approvedAtIso,
    sourceUrl: parsedUrl.toString(),
    repoSynced: true,
    githubPushed: ghResult.pushed,
  };

  const manifest = (await readApprovedUploadsManifest()).filter(e => e.path !== targetPdfPath);
  manifest.unshift(approvedEntry);
  await writeApprovedUploadsManifest(manifest);

  if (isTursoConfigured()) {
    await upsertSummariesAndMetadataToTursoAndGitHub({
      actorUid: params.reviewer.uid,
      pdfMetadata: [
        {
          ...approvedEntry,
          description: approvedEntry.amendmentLabel,
          updatedByUid: params.reviewer.uid,
        },
      ],
      commitMessage: `Import PDF metadata for ${approvedEntry.filename}`,
    }).catch(() => null);
  }

  // Ensure path isn't tombstoned
  const removed = (await readRemovedPdfsList()).filter(p => p !== targetPdfPath);
  await writeRemovedPdfsList(removed);

  await markOfficialSourcesSeen([parsedUrl.toString()]).catch(() => null);
  try {
    rebuildAndSavePdfVoiceIndex([approvedEntry]);
  } catch {
    // non-fatal
  }

  return {
    approvedEntry,
    totalPages,
    githubPushed: ghResult.pushed,
    messageNe: ghResult.pushed
      ? `आधिकारिक पोर्टलबाट “${nameCheck.canonicalName}” सिधै रिपो र GitHub मा थपियो!`
      : `आधिकारिक पोर्टलबाट “${nameCheck.canonicalName}” स्थानीय रिपोमा थपियो (${ghResult.detail})`,
  };
}

function normalizeGitHubRelPath(rawPathInput: string): string {
  return String(rawPathInput || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^public\/pdfs\//, 'pdfs/')
    .replace(/^public\//, '')
    .replace(
      /^pdfs\/१\.\s*संबिधान र मुलुकी संहिता\//,
      'pdfs/१. नेपालको संबिधान र मुलुकी ऐन/'
    )
    .replace(/\s+\.pdf$/i, '.pdf')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalDocPathKey(rawPath: string): string {
  return normalizeGitHubRelPath(rawPath).toLowerCase();
}

export function canonicalFilenameKey(rawName: string): string {
  const base = String(rawName || '').split('/').pop() || '';
  return base
    .normalize('NFC')
    .replace(/\s+\.pdf$/i, '.pdf')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function inferFolderInfoFromGitHubPath(relPath: string): {
  folderName: string;
  subfolderName: string;
  filename: string;
} {
  const parts = relPath.split('/').filter(Boolean);
  const filename = parts[parts.length - 1] || 'document.pdf';
  const rawFolder = parts.length >= 2 && parts[0] === 'pdfs' ? parts[1] : '';
  const folderName =
    rawFolder === '१. संबिधान र मुलुकी संहिता'
      ? '१. नेपालको संबिधान र मुलुकी ऐन'
      : rawFolder;
  const subfolderName =
    parts.length >= 4 && parts[0] === 'pdfs' ? parts.slice(2, -1).join('/') : '';
  return { folderName, subfolderName, filename };
}

export async function scanGitHubRepoPdfDiffs(): Promise<{
  checkedAtIso: string;
  repo: string;
  branch: string;
  diffs: GitHubRepoPdfDiffItem[];
  githubAccessible: boolean;
  githubStatus: number;
  hasToken: boolean;
  tokenSourceVar: string | null;
  authenticatedLogin?: string;
  availablePublicRepos: AccessibleGitHubRepoSummary[];
  warningMessage?: string;
}> {
  const activeCfg = await getActiveGitHubRepoConfig();
  let repo = activeCfg.repo;
  let branch = activeCfg.branch;
  const resolvedToken = resolveGitHubToken();
  const hasUsableToken = Boolean(resolvedToken.token);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16000);
  let treeItems: any[] = [];
  let isTreeTruncated = false;
  let githubAccessible = false;
  let finalStatus = 200;
  let authenticatedLogin = '';
  let availablePublicRepos: AccessibleGitHubRepoSummary[] = [];
  let warningMessage: string | undefined;

  const fetchTree = (targetRepo: string, targetBranch: string) =>
    fetchGitHubWithSmartAuth(
      `https://api.github.com/repos/${targetRepo}/git/trees/${encodeURIComponent(targetBranch)}?recursive=1`,
      { signal: controller.signal, tokenOverride: resolvedToken.token }
    );

  try {
    let res = await fetchTree(repo, branch);
    finalStatus = res.status;

    // If branch failed with 404, check if the repository exists under another default_branch
    if (res.status === 404) {
      const repoMetaRes = await fetchGitHubWithSmartAuth(
        `https://api.github.com/repos/${repo}`,
        { signal: controller.signal, tokenOverride: resolvedToken.token }
      );
      if (repoMetaRes.ok) {
        const meta = (await repoMetaRes.json()) as any;
        const detectedBranch = String(meta?.default_branch || '').trim();
        if (detectedBranch && detectedBranch !== branch) {
          branch = detectedBranch;
          res = await fetchTree(repo, branch);
          finalStatus = res.status;
        }
      }
    }

    if (!res.ok) {
      // Probe /user + /user/repos (returns private + public repos when token is valid)
      const owner = repo.split('/')[0] || '';
      const probe = await probeGitHubUserAndRepos(owner, controller.signal);
      authenticatedLogin = probe.authenticatedLogin;
      availablePublicRepos = probe.accessibleRepos;

      // Auto-retry if token reveals an exact case-insensitive match (e.g., BarshaPBP2026/any-pdf-)
      if (res.status === 404 && probe.accessibleRepos.length > 0) {
        const caseMatch = probe.accessibleRepos.find(
          r => r.fullName.toLowerCase() === repo.toLowerCase()
        );
        if (caseMatch) {
          repo = caseMatch.fullName;
          branch = caseMatch.defaultBranch || branch;
          res = await fetchTree(repo, branch);
          finalStatus = res.status;
        }
      }

      if (!res.ok) {
        let ghApiMsg = '';
        try {
          const errJson = (await res.clone().json()) as any;
          ghApiMsg = String(errJson?.message || '').trim();
        } catch {
          // ignore non-json error
        }

        if (!hasUsableToken) {
          warningMessage =
            `AI Studio Secrets बाट सक्रिय GitHub टोकन भेटिएन (HTTP ${res.status})। यदि रिपो “${repo}” प्राइभेट हो भने AI Studio Settings → Secrets मा GITHUB_TOKEN (Contents: Read-only अनुमति सहित) राख्नुहोस् र सर्भर Restart गर्नुहोस्।`;
        } else if (res.status === 401 || probe.userStatus === 401) {
          warningMessage =
            `Secrets (${resolvedToken.sourceVar}) मा रहेको GitHub टोकन अमान्य छ वा म्याद सकिएको छ (HTTP 401${ghApiMsg ? ` · ${ghApiMsg}` : ''})। कृपया GitHub बाट नयाँ Personal Access Token बनाएर Secrets मा राख्नुहोस्।`;
        } else if (res.status === 404 && probe.userStatus === 200 && authenticatedLogin) {
          warningMessage =
            `टोकन (${resolvedToken.sourceVar}) GitHub खाता “@${authenticatedLogin}” मा प्रमाणित भयो, तर प्राइभेट रिपो “${repo}” मा पहुँच भेटिएन (HTTP 404)। कृपया GitHub Token सेटिङमा गई Repository access भित्र “${repo}” छान्नुहोस् र “Contents: Read-only” (Classic PAT भए “repo” स्कोप) अन गर्नुहोस्, वा तल उपलब्ध रिपो छान्नुहोस्।`;
        } else if (res.status === 404) {
          warningMessage =
            `GitHub रिपो “${repo}” (शाखा: ${branch}) फेला परेन वा टोकन (${resolvedToken.sourceVar}) मा पहुँच छैन (HTTP 404)। कृपया रिपो नाम जाँच गर्नुहोस् वा तलबाट सक्रिय रिपो परिवर्तन गर्नुहोस्।`;
        } else {
          warningMessage = `GitHub रिपो स्क्यान हुन सकेन (HTTP ${res.status}${ghApiMsg ? ` · ${ghApiMsg}` : ''})। पछि पुनः प्रयास गर्नुहोस्।`;
        }
      }
    }

    if (res.ok) {
      githubAccessible = true;
      const json = (await res.json()) as any;
      treeItems = Array.isArray(json?.tree) ? json.tree : [];
      isTreeTruncated = Boolean(json?.truncated);
    }
  } finally {
    clearTimeout(timer);
  }

  const basePaths = new Set(
    Array.from(readBaseDocumentPathsSet()).map(p => canonicalDocPathKey(p))
  );

  const approvedList = await readApprovedUploadsManifest();
  const approvedByPath = new Map<string, ApprovedUploadDocumentEntry>();
  for (const a of approvedList) {
    if (a?.path) {
      approvedByPath.set(canonicalDocPathKey(a.path), a);
    }
  }

  const removedSet = new Set(
    (await readRemovedPdfsList()).map(p => canonicalDocPathKey(p))
  );

  const rawSnapshot = await readGitHubShaSnapshot();
  const normalizedSnapshot: Record<string, string> = {};
  let snapshotChanged = false;
  for (const [k, v] of Object.entries(rawSnapshot)) {
    const ck = canonicalDocPathKey(k);
    if (ck && ck.startsWith('pdfs/') && v) {
      normalizedSnapshot[ck] = String(v);
    } else if (v) {
      snapshotChanged = true; // Prune legacy bare-filename keys
    }
  }

  const rawIgnoredDiffs = await readIgnoredGithubDiffs();
  const nextIgnored: Record<string, string> = {};
  let ignoredChanged = false;
  for (const [k, v] of Object.entries(rawIgnoredDiffs)) {
    const ck = canonicalDocPathKey(k);
    if (ck && ck.startsWith('pdfs/') && v) {
      nextIgnored[ck] = String(v);
    } else if (v) {
      ignoredChanged = true; // Prune legacy bare-filename keys
    }
  }

  if (githubAccessible && Object.keys(normalizedSnapshot).length === 0) {
    snapshotChanged = true;
  }
  const nextSnapshot: Record<string, string> = { ...normalizedSnapshot };
  const liveTreeNormalizedPaths = new Set<string>();

  const diffs: GitHubRepoPdfDiffItem[] = [];

  const seenDiffPaths = new Set<string>();
  for (const node of treeItems) {
    if (node?.type !== 'blob') continue;
    const rawNodePath = String(node?.path || '').normalize('NFC').trim();
    const rawPath = rawNodePath.startsWith('public/pdfs/')
      ? rawNodePath.slice('public/'.length)
      : rawNodePath;
    if (!rawPath.startsWith('pdfs/') || !/\.pdf$/i.test(rawPath)) continue;

    const normalizedPath = normalizeGitHubRelPath(rawPath);
    const cPath = canonicalDocPathKey(normalizedPath);
    if (seenDiffPaths.has(cPath)) continue;
    seenDiffPaths.add(cPath);
    liveTreeNormalizedPaths.add(cPath);
    const sha = String(node?.sha || '');
    const size = Number(node?.size || 0);

    // Match strictly by canonical full folder+file path so placing a same-named PDF
    // in another folder (e.g. ४. नियमावली vs ११. जोड्नु पर्ने कानुन) is always detected.
    const isInBase = basePaths.has(cPath);
    const approvedEntry = approvedByPath.get(cPath);
    const isRemoved = removedSet.has(cPath);
    const ignoredSha = nextIgnored[cPath];
    const isIgnored = Boolean(
      ignoredSha && (!sha || ignoredSha === sha || ignoredSha === 'ignored')
    );

    if (githubAccessible && (isInBase || approvedEntry) && !nextSnapshot[cPath] && sha) {
      // Seed baseline SHA for known PDFs that aren't yet recorded under their canonical cPath
      nextSnapshot[cPath] = sha;
      snapshotChanged = true;
    }

    const prevSha = nextSnapshot[cPath];
    const effectiveKnownSha = prevSha || approvedEntry?.githubSha || '';
    const isKnownInPortal =
      isInBase || Boolean(approvedEntry) || isRemoved || Boolean(prevSha);
    const isBrandNewInGitHub = !isKnownInPortal;
    const isShaChanged = Boolean(
      sha &&
        effectiveKnownSha &&
        effectiveKnownSha !== 'synced' &&
        effectiveKnownSha !== sha
    );

    // CRITICAL: A PDF that has already been synced or approved with matching or empty SHA
    // MUST NEVER be treated as a diff
    if (!isRemoved && !isIgnored && (isBrandNewInGitHub || isShaChanged)) {
      const info = inferFolderInfoFromGitHubPath(normalizedPath);
      diffs.push({
        id: crypto.createHash('sha1').update(`${cPath}:${sha}`).digest('hex').slice(0, 14),
        path: normalizedPath,
        filename: info.filename,
        folderName: info.folderName,
        subfolderName: info.subfolderName,
        sha,
        size,
        changeType: isShaChanged && !isBrandNewInGitHub ? 'modified' : 'added',
        isSyncedInPortal: Boolean(approvedEntry) && !isShaChanged,
      });
    }
  }

  // Prune entries that no longer exist in GitHub tree when the full tree was returned
  if (githubAccessible && !isTreeTruncated && liveTreeNormalizedPaths.size > 0) {
    for (const key of Object.keys(nextSnapshot)) {
      const ck = canonicalDocPathKey(key);
      if (!ck.startsWith('pdfs/') || !liveTreeNormalizedPaths.has(ck)) {
        delete nextSnapshot[key];
        snapshotChanged = true;
      }
    }
    for (const key of Object.keys(nextIgnored)) {
      const ck = canonicalDocPathKey(key);
      if (!ck.startsWith('pdfs/') || !liveTreeNormalizedPaths.has(ck)) {
        delete nextIgnored[key];
        ignoredChanged = true;
      }
    }
  }

  if (snapshotChanged) {
    // Merge with latest snapshot so concurrent syncGitHubPdfToPortal writes are never overwritten
    const latestOnDisk = await readGitHubShaSnapshot();
    const mergedSnapshot: Record<string, string> = { ...nextSnapshot };
    for (const [k, v] of Object.entries(latestOnDisk)) {
      const ck = canonicalDocPathKey(k);
      if (
        ck &&
        ck.startsWith('pdfs/') &&
        v &&
        (!liveTreeNormalizedPaths.size || liveTreeNormalizedPaths.has(ck))
      ) {
        mergedSnapshot[ck] = String(v);
      }
    }
    await writeGitHubShaSnapshot(mergedSnapshot);
  }
  if (ignoredChanged) {
    await writeIgnoredGithubDiffs(nextIgnored);
  }

  return {
    checkedAtIso: new Date().toISOString(),
    repo,
    branch,
    diffs,
    githubAccessible,
    githubStatus: finalStatus,
    hasToken: hasUsableToken,
    tokenSourceVar: resolvedToken.sourceVar,
    authenticatedLogin: authenticatedLogin || undefined,
    availablePublicRepos,
    warningMessage,
  };
}

export async function dismissGitHubDiffAlert(params: {
  reviewer: VerifiedFirebaseUser;
  githubPath: string;
  sha?: string;
}): Promise<{ dismissedPath: string; messageNe: string }> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }
  const cleanPath = normalizeGitHubRelPath(params.githubPath);
  if (!cleanPath.startsWith('pdfs/') || cleanPath.split('/').some(s => s === '..')) {
    throw new Error('अमान्य GitHub PDF पथ।');
  }

  const cPath = canonicalDocPathKey(cleanPath);
  const cFile = canonicalFilenameKey(cleanPath);
  const ignoredVal = params.sha ? String(params.sha) : 'ignored';

  const ignored = await readIgnoredGithubDiffs();
  ignored[cPath] = ignoredVal;
  if (ignored[cFile]) delete ignored[cFile];
  await writeIgnoredGithubDiffs(ignored);

  if (params.sha) {
    const snap = await readGitHubShaSnapshot();
    snap[cPath] = String(params.sha);
    if (snap[cFile]) delete snap[cFile];
    await writeGitHubShaSnapshot(snap);
  }

  return {
    dismissedPath: cleanPath,
    messageNe: `“${path.basename(cleanPath)}” को GitHub अलर्ट पोर्टलबाट बन्द गरियो।`,
  };
}

export async function syncGitHubPdfToPortal(params: {
  reviewer: VerifiedFirebaseUser;
  githubPath: string;
  sha: string;
  size: number;
  folderId?: string;
  folderName?: string;
  subfolderName?: string;
  pdfName?: string;
}): Promise<{ approvedEntry: ApprovedUploadDocumentEntry; messageNe: string }> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }

  const cleanPath = normalizeGitHubRelPath(params.githubPath);
  if (!cleanPath.startsWith('pdfs/') || cleanPath.split('/').some(s => s === '..')) {
    throw new Error('अमान्य GitHub PDF पथ।');
  }

  const inferred = inferFolderInfoFromGitHubPath(cleanPath);
  const folderName = sanitizePathSegment(params.folderName || inferred.folderName);
  const folderIdMatch = folderName.match(/^([०-९0-9]+\.)/);
  const folderId = sanitizePathSegment(
    params.folderId || (folderIdMatch ? folderIdMatch[1] : '२.')
  );
  const subfolderName = sanitizePathSegment(
    params.subfolderName !== undefined ? params.subfolderName : inferred.subfolderName
  );
  const subfolderIdMatch = subfolderName.match(/^([०-९0-9]+(?:\.[०-९0-9]+)*\.?)/);
  const subfolderId = subfolderIdMatch ? subfolderIdMatch[1] : '';
  const filename = sanitizePathSegment(params.pdfName || inferred.filename);

  const cPath = canonicalDocPathKey(cleanPath);
  const cFile = canonicalFilenameKey(filename);
  const shaVal = params.sha ? String(params.sha) : 'synced';

  const snapshot = await readGitHubShaSnapshot();
  snapshot[cPath] = shaVal;
  if (snapshot[cFile]) delete snapshot[cFile];
  await writeGitHubShaSnapshot(snapshot);

  const ignored = await readIgnoredGithubDiffs();
  if (ignored[cleanPath] || ignored[cPath] || ignored[cFile]) {
    delete ignored[cleanPath];
    delete ignored[cPath];
    delete ignored[cFile];
    await writeIgnoredGithubDiffs(ignored);
  }

  const removed = (await readRemovedPdfsList()).filter(p => canonicalDocPathKey(p) !== cPath);
  await writeRemovedPdfsList(removed);

  // Check if rows already exist for this exact canonical path; otherwise clone rows from a matching filename in another folder
  const allCustomRows = await readCustomLegalRows();
  let matchingPathRows = allCustomRows.filter(
    r => canonicalDocPathKey(r.pdf_path) === cPath
  );

  if (matchingPathRows.length === 0 && cFile) {
    let templateRows = allCustomRows.filter(
      r => canonicalFilenameKey(r.pdf_path || r.pdf_name) === cFile
    );
    if (templateRows.length === 0 && fs.existsSync(BASE_ALL_ROWS_FILE)) {
      try {
        const baseRows = JSON.parse(fs.readFileSync(BASE_ALL_ROWS_FILE, 'utf8')) as LegalRow[];
        if (Array.isArray(baseRows)) {
          templateRows = baseRows.filter(
            r => canonicalFilenameKey(r.pdf_path || r.pdf_name) === cFile
          );
        }
      } catch {
        // Ignore read error
      }
    }

    if (templateRows.length > 0) {
      const firstSourcePath = canonicalDocPathKey(templateRows[0].pdf_path || '');
      const singleDocRows = firstSourcePath
        ? templateRows.filter(r => canonicalDocPathKey(r.pdf_path || '') === firstSourcePath)
        : templateRows;
      const clonedRows: LegalRow[] = singleDocRows.map((r, i) => ({
        ...r,
        folder_id: folderId,
        subfolder_id: subfolderId,
        folder_name: folderName,
        subfolder_name: subfolderName,
        pdf_name: filename,
        pdf_path: cleanPath,
        order_index: r.order_index ?? i + 1,
      }));
      writeCustomLegalRowsLocal([...allCustomRows, ...clonedRows]);
      await replaceCustomLegalRowsForPdfInTurso(cleanPath, clonedRows).catch(() => null);
      matchingPathRows = clonedRows;
    }
  }

  const totalSections = matchingPathRows.filter(
    r => r.type !== 'अनुसूची' && !!r.section_id
  ).length;
  const totalSchedules = matchingPathRows.filter(r => r.type === 'अनुसूची').length;

  const approvedEntry: ApprovedUploadDocumentEntry = {
    path: cleanPath,
    folderId,
    folderName,
    subfolderId,
    subfolderName,
    filename,
    size: Number(params.size || 0),
    category: folderName,
    totalSections,
    totalSchedules,
    totalRows: matchingPathRows.length,
    submissionId: `gh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    submissionType: 'new_version',
    amendmentLabel: 'GitHub रिपो अद्यावधिक',
    issueDateBs: '',
    approvedAtIso: new Date().toISOString(),
    repoSynced: true,
    githubPushed: true,
    githubSha: String(params.sha || ''),
  };

  // Match strictly by cPath so same-named PDFs in different folders are preserved independently
  const manifest = (await readApprovedUploadsManifest()).filter(
    e => canonicalDocPathKey(e.path) !== cPath
  );
  manifest.unshift(approvedEntry);
  await writeApprovedUploadsManifest(manifest);
  resetLocalPdfIndex();

  if (isTursoConfigured()) {
    await upsertSummariesAndMetadataToTursoAndGitHub({
      actorUid: params.reviewer.uid,
      pdfMetadata: [
        {
          ...approvedEntry,
          description: approvedEntry.amendmentLabel,
          updatedByUid: params.reviewer.uid,
        },
      ],
      commitMessage: `Sync GitHub PDF metadata for ${approvedEntry.filename}`,
    }).catch(() => null);
  }

  try {
    rebuildAndSavePdfVoiceIndex([approvedEntry]);
  } catch {
    // non-fatal
  }

  return {
    approvedEntry,
    messageNe: `GitHub बाट “${filename}” सफलतापूर्वक पोर्टलमा जोडियो!`,
  };
}

export async function modifyRepoPdf(params: {
  reviewer: VerifiedFirebaseUser;
  currentPath: string;
  folderId: string;
  folderName: string;
  subfolderName?: string;
  pdfName: string;
  submissionType: PdfSubmissionType;
  amendmentLabel?: string;
  issueDateBs?: string;
}): Promise<{
  oldPath: string;
  approvedEntry: ApprovedUploadDocumentEntry;
  githubPushed: boolean;
  messageNe: string;
}> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }

  const oldPath = String(params.currentPath || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!oldPath.startsWith('pdfs/') || oldPath.split('/').some(s => s === '..')) {
    throw new Error('अमान्य PDF पथ।');
  }

  const folderId = sanitizePathSegment(params.folderId);
  const folderName = sanitizePathSegment(params.folderName);
  const subfolderName = sanitizePathSegment(params.subfolderName || '');
  if (!folderId || !folderName) {
    throw new Error('कृपया लक्षित फोल्डर छान्नुहोस्।');
  }
  const folderDir = resolveInsideDir(PUBLIC_PDFS_DIR, folderName);
  if (!fs.existsSync(folderDir) || !fs.statSync(folderDir).isDirectory()) {
    throw new Error('छानिएको फोल्डर रिपोमा उपलब्ध छैन।');
  }

  const nameCheck = validateNepaliSubmissionFilename(params.pdfName);
  if (!nameCheck.valid) {
    throw new Error(nameCheck.errors[0] || 'PDF नामको ढाँचा मिलेन।');
  }

  const newPath = subfolderName
    ? `pdfs/${folderName}/${subfolderName}/${nameCheck.canonicalName}`
    : `pdfs/${folderName}/${nameCheck.canonicalName}`;

  const oldRelWithoutPdfs = oldPath.replace(/^pdfs\//, '');
  const oldLocalPath = resolveInsideDir(PUBLIC_PDFS_DIR, oldRelWithoutPdfs);
  const targetDir = subfolderName ? resolveInsideDir(folderDir, subfolderName) : folderDir;
  fs.mkdirSync(targetDir, { recursive: true });
  const newLocalPath = resolveInsideDir(targetDir, nameCheck.canonicalName);

  let fileSize = 0;
  let pdfBuffer: Buffer | null = null;
  if (fs.existsSync(oldLocalPath) && fs.statSync(oldLocalPath).isFile()) {
    pdfBuffer = fs.readFileSync(oldLocalPath);
    fileSize = pdfBuffer.length;
    if (oldLocalPath !== newLocalPath) {
      fs.writeFileSync(newLocalPath, pdfBuffer);
      fs.unlinkSync(oldLocalPath);
    }
    resetLocalPdfIndex();
  }

  let githubPushed = false;
  if (pdfBuffer && oldPath !== newPath) {
    const commitRes = await tryCommitToGitHubRepo({
      targetPdfPath: newPath,
      pdfBuffer,
      commitMessage: `Rename/move legal PDF to ${nameCheck.canonicalName}`,
    });
    githubPushed = commitRes.pushed;
    await tryDeleteFromGitHubRepo({
      targetPdfPath: oldPath,
      commitMessage: `Remove old path after move: ${oldPath}`,
    });
  }

  // Update custom rows matching oldPath
  const allCustomRows = await readCustomLegalRows();
  let customRowsChanged = false;
  const updatedCustomRows = allCustomRows.map(r => {
    if (r.pdf_path === oldPath) {
      customRowsChanged = true;
      return {
        ...r,
        folder_id: folderId,
        folder_name: folderName,
        subfolder_name: subfolderName,
        pdf_name: nameCheck.canonicalName,
        pdf_path: newPath,
      };
    }
    return r;
  });
  if (customRowsChanged) {
    writeCustomLegalRowsLocal(updatedCustomRows);
    const movedRows = updatedCustomRows.filter(r => r.pdf_path === newPath);
    if (oldPath !== newPath) {
      await deleteCustomLegalRowsForPdfInTurso(oldPath).catch(() => null);
    }
    await replaceCustomLegalRowsForPdfInTurso(newPath, movedRows).catch(() => null);
  }

  const docRows = updatedCustomRows.filter(r => r.pdf_path === newPath);
  const manifest = await readApprovedUploadsManifest();
  const prevEntry = manifest.find(e => e.path === oldPath);
  const filteredManifest = manifest.filter(e => e.path !== oldPath && e.path !== newPath);

  const approvedEntry: ApprovedUploadDocumentEntry = {
    path: newPath,
    folderId,
    folderName,
    subfolderId: prevEntry?.subfolderId || '',
    subfolderName,
    filename: nameCheck.canonicalName,
    size: fileSize || prevEntry?.size || 0,
    category: folderName,
    totalSections: docRows.filter(r => r.type !== 'अनुसूची' && !!r.section_id).length,
    totalSchedules: docRows.filter(r => r.type === 'अनुसूची').length,
    totalRows: docRows.length,
    submissionId: prevEntry?.submissionId || `mod_${Date.now()}`,
    submissionType: params.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
    amendmentLabel:
      sanitizePathSegment(params.amendmentLabel || '') ||
      nameCheck.amendmentLabel ||
      prevEntry?.amendmentLabel ||
      'संशोधन',
    issueDateBs: params.issueDateBs || nameCheck.issueDateBs || prevEntry?.issueDateBs || '',
    approvedAtIso: new Date().toISOString(),
    sourceUrl: prevEntry?.sourceUrl,
    repoSynced: true,
    githubPushed: githubPushed || prevEntry?.githubPushed,
  };

  filteredManifest.unshift(approvedEntry);
  await writeApprovedUploadsManifest(filteredManifest);

  if (isTursoConfigured()) {
    if (oldPath !== newPath) {
      await deleteSummaryOrMetadataFromTursoAndGitHub({
        targetType: 'metadata',
        pdfPath: oldPath,
      }).catch(() => null);
    }
    await upsertSummariesAndMetadataToTursoAndGitHub({
      actorUid: params.reviewer.uid,
      pdfMetadata: [
        {
          ...approvedEntry,
          description: approvedEntry.amendmentLabel,
          updatedByUid: params.reviewer.uid,
        },
      ],
      commitMessage: `Modify PDF metadata for ${approvedEntry.filename}`,
    }).catch(() => null);
  }

  if (oldPath !== newPath && readBaseDocumentPathsSet().has(oldPath)) {
    const removed = await readRemovedPdfsList();
    removed.push(oldPath);
    await writeRemovedPdfsList(removed);
  }

  try {
    rebuildAndSavePdfVoiceIndex([approvedEntry]);
  } catch {
    // non-fatal
  }

  return {
    oldPath,
    approvedEntry,
    githubPushed,
    messageNe: `“${nameCheck.canonicalName}” सफलतापूर्वक परिमार्जन गरियो!`,
  };
}

export async function removeRepoPdf(params: {
  reviewer: VerifiedFirebaseUser;
  pdfPath: string;
  sha?: string;
}): Promise<{ removedPath: string; githubDeleted: boolean; messageNe: string }> {
  if (!params.reviewer.isOwner) {
    throw new Error('PDF डिलिट गर्ने अधिकार स्थायी Owner लाई मात्र छ।');
  }

  const targetPath = String(params.pdfPath || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!targetPath.startsWith('pdfs/') || targetPath.split('/').some(s => s === '..')) {
    throw new Error('अमान्य PDF पथ।');
  }

  // Delete local file if it exists inside public/pdfs
  const relWithoutPdfs = targetPath.replace(/^pdfs\//, '');
  const localFile = resolveInsideDir(PUBLIC_PDFS_DIR, relWithoutPdfs);
  if (fs.existsSync(localFile) && fs.statSync(localFile).isFile()) {
    fs.unlinkSync(localFile);
    resetLocalPdfIndex();
  }

  // Remove from approved uploads manifest
  const manifest = (await readApprovedUploadsManifest()).filter(e => e.path !== targetPath);
  await writeApprovedUploadsManifest(manifest);

  // Remove associated custom rows
  const remainingCustomRows = (await readCustomLegalRows()).filter(r => r.pdf_path !== targetPath);
  writeCustomLegalRowsLocal(remainingCustomRows);
  await deleteCustomLegalRowsForPdfInTurso(targetPath).catch(() => null);

  // Tombstone so static/GitHub diff scanner respects removal
  const removed = await readRemovedPdfsList();
  removed.push(targetPath);
  await writeRemovedPdfsList(removed);

  if (params.sha) {
    const snap = await readGitHubShaSnapshot();
    snap[targetPath] = String(params.sha);
    await writeGitHubShaSnapshot(snap);
  }

  const ghDel = await tryDeleteFromGitHubRepo({
    targetPdfPath: targetPath,
    commitMessage: `Remove PDF from repository: ${path.basename(targetPath)}`,
  });

  if (isTursoConfigured()) {
    await deleteSummaryOrMetadataFromTursoAndGitHub({
      targetType: 'pdf_all',
      pdfPath: targetPath,
    }).catch(() => null);
  }

  try {
    rebuildAndSavePdfVoiceIndex();
  } catch {
    // non-fatal
  }

  return {
    removedPath: targetPath,
    githubDeleted: ghDel.deleted,
    messageNe: ghDel.deleted
      ? `“${path.basename(targetPath)}” स्थानीय रिपो र GitHub दुवैबाट हटाइयो।`
      : `“${path.basename(targetPath)}” रिपो र पोर्टलबाट हटाइयो (${ghDel.detail})`,
  };
}

export async function saveCustomLegalRowsForPdf(params: {
  reviewer: VerifiedFirebaseUser;
  pdfPath: string;
  pdfName: string;
  folderId: string;
  folderName: string;
  subfolderName?: string;
  mode: 'replace' | 'append';
  rawRows: Array<
    Partial<LegalRow> & {
      summary_ne?: string;
      summaryNepali?: string;
      summary?: string;
      key_obligations?: string[];
      keyObligations?: string[];
      updafa_summary?: string;
      updafaSummary?: string;
      updafa_items?: UpdafaSummaryItem[];
      updafaItems?: UpdafaSummaryItem[];
    }
  >;
}): Promise<{
  savedCount: number;
  pdfRows: LegalRow[];
  savedDafas: StoredDafaSummaryRecord[];
  updatedEntry?: ApprovedUploadDocumentEntry;
  messageNe: string;
}> {
  if (!params.reviewer.isAdminOrOwner) {
    throw new Error('यो कार्य Owner वा Admin ले मात्र गर्न पाउनुहुन्छ।');
  }

  const pdfPath = String(params.pdfPath || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  const pdfName = String(params.pdfName || '').trim().slice(0, 300);
  const folderId = String(params.folderId || '').trim().slice(0, 30);
  const folderName = String(params.folderName || '').trim().slice(0, 200);
  const subfolderName = String(params.subfolderName || '').trim().slice(0, 200);

  if (!pdfPath || !pdfName || !folderId || !folderName) {
    throw new Error('PDF पथ, नाम र फोल्डर विवरण आवश्यक छ।');
  }

  if (!Array.isArray(params.rawRows) || params.rawRows.length === 0) {
    throw new Error('कम्तीमा १ मान्य दफा/अनुसूची पङ्क्ति आवश्यक छ।');
  }

  const importedDafaDrafts: DafaSummaryItem[] = [];
  const sanitizedIncoming: LegalRow[] = params.rawRows.slice(0, 1500).map((r, idx) => {
    const anusuchiId = String(r.anusuchi_id || '').trim().slice(0, 120);
    const sectionId = String(r.section_id || '').trim().slice(0, 120);
    const typeRaw = String(r.type || '').trim().slice(0, 60);
    const inferredType =
      typeRaw || (anusuchiId || /^अनुसूची/i.test(sectionId) ? 'अनुसूची' : 'दफा');

    const row: LegalRow = {
      folder_id: folderId,
      subfolder_id: String(r.subfolder_id || '').trim().slice(0, 30),
      folder_name: folderName,
      subfolder_name: subfolderName,
      section_id: sectionId,
      title_name: String(r.title_name || '').trim().slice(0, 600),
      title_page: String(r.title_page || '').trim().slice(0, 30),
      anusuchi_id: anusuchiId,
      anusuchi_title: String(r.anusuchi_title || '').trim().slice(0, 600),
      anusuchi_print_page: String(r.anusuchi_print_page || '').trim().slice(0, 30),
      pdf_name: pdfName,
      pdf_path: pdfPath,
      type: inferredType,
      order_index: typeof r.order_index === 'number' ? r.order_index : idx + 1,
    };

    const rawSummary = String(r.summary_ne || r.summaryNepali || r.summary || '').trim();
    const rawUpdafaSummary = String(r.updafa_summary || r.updafaSummary || '').trim();
    const rawUpdafaItems = Array.isArray(r.updafa_items)
      ? r.updafa_items
      : Array.isArray(r.updafaItems)
      ? r.updafaItems
      : Array.isArray((r as any).subclauses)
      ? (r as any).subclauses
      : [];
    const cleanedUpdafaSummary = rawUpdafaSummary
      ? (sanitizeNepaliSummaryText(rawUpdafaSummary) || rawUpdafaSummary).slice(0, 5000)
      : '';
    const cleanedUpdafaItems = sanitizeUpdafaItemsList(rawUpdafaItems);

    if (rawSummary.length >= 8 || cleanedUpdafaSummary.length >= 8 || cleanedUpdafaItems.length > 0) {
      const cleanedSummary =
        rawSummary.length >= 8
          ? sanitizeNepaliSummaryText(rawSummary) || rawSummary.slice(0, 5000)
          : 'सारांश उपलब्ध छ।';
      const rawObs = Array.isArray(r.key_obligations)
        ? r.key_obligations
        : Array.isArray(r.keyObligations)
        ? r.keyObligations
        : [];
      importedDafaDrafts.push({
        docId: buildDafaSummaryDocId(row),
        pdfPath,
        pdfName,
        folderId,
        sectionId: row.section_id,
        titleName: row.title_name || row.anusuchi_title,
        titlePage: row.title_page || row.anusuchi_print_page,
        recordType: inferredType,
        anusuchiId: row.anusuchi_id,
        anusuchiTitle: row.anusuchi_title,
        summaryNepali: cleanedSummary.slice(0, 5000),
        keyObligations: sanitizeObligationsList(rawObs.map(x => String(x || ''))),
        ...(cleanedUpdafaSummary ? { updafaSummary: cleanedUpdafaSummary } : {}),
        ...(cleanedUpdafaItems.length > 0 ? { updafaItems: cleanedUpdafaItems } : {}),
        modelUsed: 'external-ai-json',
      });
    }

    return row;
  });

  const existingAll = await readCustomLegalRows();
  const otherPdfRows = existingAll.filter(r => r.pdf_path !== pdfPath);
  const currentPdfRows =
    params.mode === 'append'
      ? [...existingAll.filter(r => r.pdf_path === pdfPath), ...sanitizedIncoming]
      : sanitizedIncoming;

  writeCustomLegalRowsLocal([...otherPdfRows, ...currentPdfRows]);
  await replaceCustomLegalRowsForPdfInTurso(pdfPath, currentPdfRows).catch(() => null);

  // Update counts in approved_uploads manifest if present
  const totalSections = currentPdfRows.filter(r => r.type !== 'अनुसूची' && !!r.section_id).length;
  const totalSchedules = currentPdfRows.filter(r => r.type === 'अनुसूची').length;
  const manifest = await readApprovedUploadsManifest();
  let updatedEntry: ApprovedUploadDocumentEntry | undefined;
  const idx = manifest.findIndex(e => e.path === pdfPath);
  if (idx >= 0) {
    manifest[idx] = {
      ...manifest[idx],
      totalSections,
      totalSchedules,
      totalRows: currentPdfRows.length,
    };
    updatedEntry = manifest[idx];
    await writeApprovedUploadsManifest(manifest);
  }

  let savedDafas: StoredDafaSummaryRecord[] = [];
  if (isTursoConfigured()) {
    const upsertRes = await upsertSummariesAndMetadataToTursoAndGitHub({
      actorUid: params.reviewer.uid,
      dafaSummaries: importedDafaDrafts.length > 0 ? importedDafaDrafts : undefined,
      pdfMetadata: [
        updatedEntry
          ? { ...updatedEntry, updatedByUid: params.reviewer.uid }
          : {
              path: pdfPath,
              folderId,
              folderName,
              subfolderName,
              filename: pdfName,
              category: folderName,
              totalSections,
              totalSchedules,
              totalRows: currentPdfRows.length,
              updatedByUid: params.reviewer.uid,
            },
      ],
      commitMessage:
        importedDafaDrafts.length > 0
          ? `Update PDF rows & ${importedDafaDrafts.length} dafa+updafa summaries for ${pdfName}`
          : `Update PDF row counts metadata for ${pdfName}`,
    }).catch(() => null);
    if (upsertRes?.savedDafas) {
      savedDafas = upsertRes.savedDafas;
    }
  }

  const summarySuffix =
    savedDafas.length > 0
      ? ` र ${savedDafas.length} दफा/उपदफा सारांश`
      : '';

  return {
    savedCount: sanitizedIncoming.length,
    pdfRows: currentPdfRows,
    savedDafas,
    updatedEntry,
    messageNe: `“${pdfName}” का लागि ${sanitizedIncoming.length} दफा/अनुसूची रेकर्ड${summarySuffix} पोर्टलमा सेभ गरियो!`,
  };
}

