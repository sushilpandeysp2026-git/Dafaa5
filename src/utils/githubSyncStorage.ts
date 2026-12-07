/**
 * Persistent browser storage and canonical matching for synced GitHub PDFs.
 * Ensures that once a PDF is added to the portal via "पोर्टलमा जोड्नुहोस्",
 * it NEVER reappears in GitHub diff alerts, notification badges, or scanner lists,
 * surviving page reloads, container restarts, and interval re-scans.
 */

const STORAGE_KEY = 'nepal_legal_synced_github_pdfs_v2';
const DISMISSED_STORAGE_KEY = 'nepal_legal_dismissed_github_diffs_v2';

export interface SyncedStorageEntry {
  path: string;
  filename: string;
  sha: string;
  syncedAtIso: string;
}

/**
 * Normalizes a relative path or document identifier to a uniform, case-insensitive key.
 * Handles Devanagari NFC normalization, space trimming, trailing spaces before .pdf,
 * and slashes.
 */
export function canonicalDocPathKey(rawPath: string): string {
  return String(rawPath || '')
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
    .trim()
    .toLowerCase();
}

/**
 * Normalizes a filename to a canonical key for cross-folder or prefix matching.
 */
export function canonicalFilenameKey(rawName: string): string {
  const base = String(rawName || '').split('/').pop() || '';
  return base
    .normalize('NFC')
    .replace(/\s+\.pdf$/i, '.pdf')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Reads the persistent dictionary of synced GitHub PDFs from localStorage.
 */
export function getLocalSyncedGithubMap(): Record<string, SyncedStorageEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Saves or updates a synced PDF record in localStorage.
 */
export function markGithubPdfSyncedInStorage(
  rawPath: string,
  sha: string,
  filename?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    const map = getLocalSyncedGithubMap();
    const cPath = canonicalDocPathKey(rawPath);
    const entry: SyncedStorageEntry = {
      path: rawPath,
      filename: filename || rawPath.split('/').pop() || '',
      sha: String(sha || 'synced'),
      syncedAtIso: new Date().toISOString(),
    };
    if (cPath) map[cPath] = entry;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Gracefully handle storage quota or privacy mode limitations
  }
}

/**
 * Bulk updates synced PDF records in localStorage (e.g., from server approved manifest).
 */
export function seedSyncedGithubStorageFromApproved(
  approvedList: Array<{ path: string; filename?: string; githubSha?: string }>
): void {
  if (typeof window === 'undefined' || !Array.isArray(approvedList) || approvedList.length === 0) {
    return;
  }
  try {
    const map = getLocalSyncedGithubMap();
    let changed = false;
    for (const a of approvedList) {
      if (!a?.path) continue;
      const cPath = canonicalDocPathKey(a.path);
      const sha = String(a.githubSha || 'synced');
      if (cPath && (!map[cPath] || map[cPath].sha !== sha)) {
        const entry: SyncedStorageEntry = {
          path: a.path,
          filename: a.filename || a.path.split('/').pop() || '',
          sha,
          syncedAtIso: new Date().toISOString(),
        };
        map[cPath] = entry;
        changed = true;
      }
    }
    if (changed) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage write issues
  }
}

/**
 * Reads persistent dismissed GitHub alerts from localStorage.
 */
export function getLocalDismissedGithubMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Marks a GitHub PDF diff alert as permanently dismissed in localStorage.
 */
export function markGithubPdfDismissedInStorage(rawPath: string, sha?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const map = getLocalDismissedGithubMap();
    const cPath = canonicalDocPathKey(rawPath);
    const val = String(sha || 'ignored');
    if (cPath) map[cPath] = val;
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage write issues
  }
}

/**
 * Checks whether a GitHub tree diff item has already been synced to the portal
 * or is already known in approved uploads / base documents / localStorage.
 * Strictly matches by canonical full folder+file path (cPath) so placing a same-named
 * PDF into another folder (e.g., ४. नियमावली) is properly detected.
 */
export function isGithubPdfAlreadySynced(
  item: { path: string; filename?: string; sha?: string },
  approvedDocs: Array<{ path: string; filename?: string; githubSha?: string }>,
  baseDocs: Array<{ path: string; filename?: string }>,
  syncedMapOverride?: Record<string, SyncedStorageEntry>
): boolean {
  if (!item?.path) return false;
  const cPath = canonicalDocPathKey(item.path);
  if (!cPath) return false;
  const itemSha = String(item.sha || '').trim();

  // 1. Check persistent localStorage synced registry (strictly by full cPath)
  const localMap = syncedMapOverride || getLocalSyncedGithubMap();
  const localRecord = localMap[cPath];
  if (localRecord) {
    const recordedSha = localRecord.sha;
    // If we have a recorded sync and GitHub SHA has NOT changed, it is already synced
    if (!itemSha || !recordedSha || recordedSha === 'synced' || recordedSha === itemSha) {
      return true;
    }
  }

  // 2. Check dismissed alerts (strictly by full cPath)
  const dismissedMap = getLocalDismissedGithubMap();
  const dismissedSha = dismissedMap[cPath];
  if (dismissedSha && (!itemSha || dismissedSha === 'ignored' || dismissedSha === itemSha)) {
    return true;
  }

  // 3. Check approved repository uploads (repoManagedDocs, strictly by full cPath)
  const matchedApproved = approvedDocs.find(a => canonicalDocPathKey(a.path) === cPath);
  if (matchedApproved) {
    const appSha = String(matchedApproved.githubSha || '').trim();
    if (!itemSha || !appSha || appSha === 'synced' || appSha === itemSha) {
      return true;
    }
  }

  // 4. Check base documents (already in compiled legal inventory, strictly by full cPath)
  const matchedBase = baseDocs.find(b => canonicalDocPathKey(b.path) === cPath);
  if (matchedBase) {
    if (localRecord && localRecord.sha === itemSha) {
      return true;
    }
    if (!localRecord && matchedApproved) {
      return true;
    }
  }

  return false;
}

/**
 * Filters out all diff items that are already synced in portal or localStorage.
 */
export function filterUnsyncedGithubDiffs<T extends { path: string; filename?: string; sha?: string }>(
  diffs: T[],
  approvedDocs: Array<{ path: string; filename?: string; githubSha?: string }>,
  baseDocs: Array<{ path: string; filename?: string }> = [],
  syncedMapOverride?: Record<string, SyncedStorageEntry>
): T[] {
  if (!Array.isArray(diffs) || diffs.length === 0) return [];
  const localMap = syncedMapOverride || getLocalSyncedGithubMap();

  return diffs.filter(
    item => !isGithubPdfAlreadySynced(item, approvedDocs, baseDocs, localMap)
  );
}
