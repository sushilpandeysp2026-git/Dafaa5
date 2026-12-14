import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { createClient, type Client, type InStatement } from '@libsql/client';
import {
  fetchGitHubWithSmartAuth,
  resolveGitHubToken,
} from './githubAuthHelper.js';
import {
  dehydrateSabdakoshEntryForStorage,
  hydrateSabdakoshEntries,
} from '../utils/sabdakoshSearch.js';
import type {
  ApprovedRepoDocumentEntry,
  DafaSummaryItem,
  LegalRow,
  PdfSubmissionRecord,
  PdfSummaryLanguage,
  PdfSummaryMode,
  PdfSummarySectionItem,
  PdfUpdafaInventoryRecord,
  SabdakoshDataset,
  SabdakoshEntry,
  SectionUpdafaCountEntry,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
  UpdafaScanStatus,
  UpdafaSummaryItem,
} from '../types.js';

export interface TursoAdminEntry {
  email: string;
  uid: string;
  role: 'admin';
  addedByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TursoPdfMetadataRecord extends ApprovedRepoDocumentEntry {
  description?: string;
  updatedByUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface VerifiedTursoUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isOwner: boolean;
  isAdmin: boolean;
  isAdminOrOwner: boolean;
  autoClaimedUid: boolean;
}

export interface GitHubSyncResult {
  synced: boolean;
  path: string;
  repo: string;
  branch: string;
  error?: string;
}

const DEFAULT_OWNER_EMAIL = 'sushilpandey.sp2026@gmail.com';
const DEFAULT_GITHUB_REPO = 'sushilpandeysp2026-git/Dafa';

let cachedClient: Client | null = null;
let cachedClientKey = '';
let schemaInitialized = false;
let schemaInitPromise: Promise<void> | null = null;

import { fileURLToPath } from 'url';

function stripWrappingQuotes(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function readBundledFirebaseAppletConfig(): {
  apiKey?: string;
  projectId?: string;
  firestoreDatabaseId?: string;
  oAuthClientId?: string;
} {
  try {
    const req = createRequire(import.meta.url);
    const bundled = req('../../firebase-applet-config.json');
    if (bundled && typeof bundled === 'object') {
      return bundled;
    }
  } catch {
    // fallback to filesystem lookup below
  }

  const candidates: string[] = [];
  try {
    candidates.push(fileURLToPath(new URL('../../firebase-applet-config.json', import.meta.url)));
  } catch {
    // ignore
  }
  candidates.push(path.resolve(process.cwd(), 'firebase-applet-config.json'));
  if (typeof import.meta.dirname === 'string' && import.meta.dirname) {
    candidates.push(path.resolve(import.meta.dirname, '../../firebase-applet-config.json'));
  }

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, 'utf8'));
      }
    } catch {
      // ignore
    }
  }
  return {};
}

function readFirebaseConfigSafe(): {
  apiKey?: string;
  projectId?: string;
  firestoreDatabaseId?: string;
  oAuthClientId?: string;
} {
  const bundled = readBundledFirebaseAppletConfig();
  const envApiKey = stripWrappingQuotes(
    process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || ''
  );
  const envProjectId = stripWrappingQuotes(
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || ''
  );
  const envDbId = stripWrappingQuotes(
    process.env.FIREBASE_FIRESTORE_DATABASE_ID ||
      process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
      ''
  );
  const envOAuthClientId = stripWrappingQuotes(
    process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || ''
  );
  if (envApiKey) {
    return {
      apiKey: envApiKey,
      projectId: envProjectId || bundled.projectId || undefined,
      firestoreDatabaseId: envDbId || bundled.firestoreDatabaseId || undefined,
      oAuthClientId: envOAuthClientId || bundled.oAuthClientId || undefined,
    };
  }
  return {
    ...bundled,
    oAuthClientId: envOAuthClientId || bundled.oAuthClientId || undefined,
  };
}

function getAllowedGoogleClientIds(cfg: { oAuthClientId?: string }): string[] {
  const candidates = [
    stripWrappingQuotes(process.env.GOOGLE_CLIENT_ID || ''),
    stripWrappingQuotes(process.env.VITE_GOOGLE_CLIENT_ID || ''),
    stripWrappingQuotes(cfg.oAuthClientId || ''),
  ].filter(Boolean);
  return Array.from(new Set(candidates));
}



function cleanEnvToken(raw: unknown): string {
  let s = stripWrappingQuotes(raw);
  // Strip accidental "OWNER_EMAIL=..." or "OWNER_GMAIL=..." pasted inside the env value
  s = s.replace(/^[A-Z0-9_]+\s*=\s*/i, '').trim();
  s = stripWrappingQuotes(s);
  if (s.startsWith('<') && s.endsWith('>')) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^mailto:/i, '').trim();
  return s;
}

function canonicalizeEmailForCompare(raw: string): string {
  const clean = cleanEnvToken(raw).toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean;
  const local = clean.slice(0, atIdx);
  let domain = clean.slice(atIdx + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com' && !local.includes('+')) {
    return `${local.replace(/\./g, '')}@gmail.com`;
  }
  return `${local}@${domain}`;
}

export function maskEmailForDiagnostic(email: string): string {
  const clean = cleanEnvToken(email).toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean ? '***' : '';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function getOwnerConfig(): {
  ownerEmail: string;
  ownerUid: string;
  ownerEmails: string[];
  ownerSource: string;
} {
  const candidateVars: Array<[string, string | undefined]> = [
    ['OWNER_EMAIL', process.env.OWNER_EMAIL],
    ['OWNER_GMAIL', process.env.OWNER_GMAIL],
    ['OWNER_EMAILS', process.env.OWNER_EMAILS],
    ['ADMIN_OWNER_EMAIL', process.env.ADMIN_OWNER_EMAIL],
    ['VITE_OWNER_EMAIL', process.env.VITE_OWNER_EMAIL],
    ['VITE_OWNER_GMAIL', process.env.VITE_OWNER_GMAIL],
  ];

  const ownerEmails: string[] = [];
  const sources: string[] = [];
  for (const [envName, rawVal] of candidateVars) {
    if (!rawVal) continue;
    const parts = String(rawVal)
      .split(/[\s,;]+/)
      .map(part => cleanEnvToken(part).toLowerCase())
      .filter(
        v =>
          v.includes('@') &&
          !/^(my_|your_|replace_|placeholder|example)/i.test(v)
      );
    if (parts.length > 0) {
      sources.push(`env:${envName}`);
      for (const p of parts) {
        if (!ownerEmails.includes(p)) ownerEmails.push(p);
      }
    }
  }

  const ownerUid = cleanEnvToken(process.env.OWNER_UID);
  if (ownerEmails.length === 0) {
    ownerEmails.push(DEFAULT_OWNER_EMAIL);
    sources.push(ownerUid ? 'env:OWNER_UID+default' : 'default');
  } else if (ownerUid) {
    sources.push('env:OWNER_UID');
  }

  return {
    ownerEmail: ownerEmails[0] || '',
    ownerUid,
    ownerEmails,
    ownerSource: sources.join(','),
  };
}

export function isSingleOwnerMatch(email: string, uid: string): boolean {
  const { ownerEmails, ownerUid } = getOwnerConfig();
  const cleanEmail = cleanEnvToken(email).toLowerCase();
  const canonicalEmail = canonicalizeEmailForCompare(cleanEmail);
  const cleanUid = String(uid || '').trim();
  if (!cleanEmail && !cleanUid) return false;

  if (
    cleanEmail &&
    ownerEmails.some(
      oe => oe === cleanEmail || canonicalizeEmailForCompare(oe) === canonicalEmail
    )
  ) {
    return true;
  }
  if (ownerUid && cleanUid === ownerUid) {
    return true;
  }
  return false;
}

export function getGitHubDataRepoConfig(): { repo: string; branch: string } {
  let savedRepo = '';
  let savedBranch = '';
  try {
    const cfgPath = path.resolve(
      process.cwd(),
      'submissions_pending/github_repo_config.json'
    );
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed?.repo) savedRepo = String(parsed.repo).trim();
      if (parsed?.branch) savedBranch = String(parsed.branch).trim();
    }
  } catch {
    // ignore
  }
  const repo =
    String(
      process.env.GITHUB_REPO ||
        process.env.GITHUB_SUBMISSIONS_REPO ||
        process.env.GITHUB_PDF_REPO ||
        savedRepo ||
        DEFAULT_GITHUB_REPO
    ).trim() || DEFAULT_GITHUB_REPO;
  const branch =
    String(
      process.env.GITHUB_BRANCH ||
        process.env.GITHUB_PDF_BRANCH ||
        savedBranch ||
        'main'
    ).trim() || 'main';
  return { repo, branch };
}

export function isTursoConfigured(): boolean {
  const url = stripWrappingQuotes(process.env.TURSO_DATABASE_URL);
  return Boolean(url);
}

function getTursoClient(): Client {
  const url = stripWrappingQuotes(process.env.TURSO_DATABASE_URL);
  const authToken = stripWrappingQuotes(process.env.TURSO_AUTH_TOKEN);
  if (!url) {
    throw new Error(
      'TURSO_DATABASE_URL सेट गरिएको छैन। कृपया Vercel वा .env मा Turso Database URL र Auth Token राख्नुहोस्।'
    );
  }
  const key = `${url}::${authToken.slice(0, 8)}`;
  if (!cachedClient || cachedClientKey !== key) {
    cachedClient = createClient({
      url,
      ...(authToken ? { authToken } : {}),
    });
    cachedClientKey = key;
    schemaInitialized = false;
    schemaInitPromise = null;
  }
  return cachedClient;
}

export async function ensureTursoSchema(): Promise<Client> {
  const client = getTursoClient();
  if (schemaInitialized) return client;
  if (schemaInitPromise) {
    await schemaInitPromise;
    return client;
  }

  schemaInitPromise = (async () => {
    const statements: InStatement[] = [
      `CREATE TABLE IF NOT EXISTS admins (
        email TEXT PRIMARY KEY NOT NULL,
        uid TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'admin',
        added_by_email TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_admins_uid ON admins(uid)`,
      `CREATE TABLE IF NOT EXISTS pdf_summaries (
        doc_id TEXT PRIMARY KEY NOT NULL,
        pdf_path TEXT NOT NULL,
        pdf_name TEXT NOT NULL,
        folder_id TEXT NOT NULL DEFAULT '',
        folder_name TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'executive',
        language TEXT NOT NULL DEFAULT 'ne',
        document_title TEXT NOT NULL DEFAULT '',
        overview TEXT NOT NULL DEFAULT '',
        analyzed_range TEXT NOT NULL DEFAULT '',
        total_pages INTEGER NOT NULL DEFAULT 1,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        key_points_json TEXT NOT NULL DEFAULT '[]',
        important_sections_json TEXT NOT NULL DEFAULT '[]',
        compliance_json TEXT NOT NULL DEFAULT '[]',
        schedules_json TEXT NOT NULL DEFAULT '[]',
        input_method TEXT NOT NULL DEFAULT 'pdf-multimodal',
        model_used TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
        updated_by_uid TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pdf_summaries_path ON pdf_summaries(pdf_path)`,
      `CREATE TABLE IF NOT EXISTS dafa_summaries (
        doc_id TEXT PRIMARY KEY NOT NULL,
        pdf_path TEXT NOT NULL,
        pdf_name TEXT NOT NULL,
        folder_id TEXT NOT NULL DEFAULT '',
        section_id TEXT NOT NULL DEFAULT '',
        title_name TEXT NOT NULL DEFAULT '',
        title_page TEXT NOT NULL DEFAULT '',
        record_type TEXT NOT NULL DEFAULT 'दफा',
        anusuchi_id TEXT NOT NULL DEFAULT '',
        anusuchi_title TEXT NOT NULL DEFAULT '',
        summary_nepali TEXT NOT NULL DEFAULT '',
        key_obligations_json TEXT NOT NULL DEFAULT '[]',
        updafa_summary TEXT NOT NULL DEFAULT '',
        updafa_items_json TEXT NOT NULL DEFAULT '[]',
        model_used TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
        updated_by_uid TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_dafa_summaries_path ON dafa_summaries(pdf_path)`,
      `CREATE TABLE IF NOT EXISTS pdf_metadata (
        path TEXT PRIMARY KEY NOT NULL,
        folder_id TEXT NOT NULL DEFAULT '',
        folder_name TEXT NOT NULL DEFAULT '',
        subfolder_id TEXT NOT NULL DEFAULT '',
        subfolder_name TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL DEFAULT '',
        size INTEGER NOT NULL DEFAULT 0,
        category TEXT NOT NULL DEFAULT '',
        total_sections INTEGER NOT NULL DEFAULT 0,
        total_schedules INTEGER NOT NULL DEFAULT 0,
        total_rows INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        amendment_label TEXT NOT NULL DEFAULT '',
        issue_date_bs TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        submission_id TEXT NOT NULL DEFAULT '',
        submission_type TEXT NOT NULL DEFAULT 'new_pdf',
        approved_at_iso TEXT NOT NULL DEFAULT '',
        github_sha TEXT NOT NULL DEFAULT '',
        updated_by_uid TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS user_gemini_keys (
        uid TEXT PRIMARY KEY NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        encrypted_key TEXT NOT NULL,
        key_hint TEXT NOT NULL DEFAULT '',
        preferred_model TEXT NOT NULL DEFAULT '',
        preferred_vertexai INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_user_gemini_keys_email ON user_gemini_keys(email)`,
      `CREATE TABLE IF NOT EXISTS pdf_submissions (
        submission_id TEXT PRIMARY KEY NOT NULL,
        staging_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        submitted_by_uid TEXT NOT NULL DEFAULT '',
        target_pdf_path TEXT NOT NULL DEFAULT '',
        record_json TEXT NOT NULL,
        screenshot_base64 TEXT NOT NULL DEFAULT '',
        screenshot_mime TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pdf_submissions_staging ON pdf_submissions(staging_id)`,
      `CREATE TABLE IF NOT EXISTS custom_legal_rows (
        row_key TEXT PRIMARY KEY NOT NULL,
        pdf_path TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        row_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_custom_legal_rows_path ON custom_legal_rows(pdf_path)`,
      `CREATE TABLE IF NOT EXISTS app_kv_state (
        kv_key TEXT PRIMARY KEY NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS updafa_inventory (
        doc_key TEXT PRIMARY KEY NOT NULL,
        pdf_path TEXT NOT NULL,
        pdf_name TEXT NOT NULL,
        folder_id TEXT NOT NULL DEFAULT '',
        folder_name TEXT NOT NULL DEFAULT '',
        total_pages INTEGER NOT NULL DEFAULT 0,
        total_sections INTEGER NOT NULL DEFAULT 0,
        sections_with_updafas INTEGER NOT NULL DEFAULT 0,
        single_paragraph_sections INTEGER NOT NULL DEFAULT 0,
        total_detected_updafas INTEGER NOT NULL DEFAULT 0,
        scan_status TEXT NOT NULL DEFAULT 'unscanned',
        scan_note TEXT NOT NULL DEFAULT '',
        per_section_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sabdakosh_entries (
        id TEXT PRIMARY KEY NOT NULL,
        word TEXT NOT NULL,
        romanized TEXT NOT NULL DEFAULT '',
        english_term TEXT NOT NULL DEFAULT '',
        meaning_nepali TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        reference_law TEXT NOT NULL DEFAULT '',
        pdf_name TEXT NOT NULL DEFAULT '',
        pdf_path TEXT NOT NULL DEFAULT '',
        page TEXT NOT NULL DEFAULT '',
        examples_json TEXT NOT NULL DEFAULT '[]',
        updated_by_uid TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sabdakosh_word ON sabdakosh_entries(word)`,
      `CREATE TABLE IF NOT EXISTS search_learning_rules (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        label_ne TEXT NOT NULL,
        roman_alias TEXT NOT NULL DEFAULT '',
        deva_target TEXT NOT NULL DEFAULT '',
        pattern_norm TEXT NOT NULL DEFAULT '',
        query_tokens_json TEXT NOT NULL DEFAULT '[]',
        target_pdf_path TEXT NOT NULL DEFAULT '',
        target_pdf_name TEXT NOT NULL DEFAULT '',
        target_section_id TEXT NOT NULL DEFAULT '',
        weight_delta INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'admin',
        hit_count INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS search_qa_logs (
        id TEXT PRIMARY KEY NOT NULL,
        timestamp TEXT NOT NULL,
        source TEXT NOT NULL,
        query TEXT NOT NULL,
        normalized_query TEXT NOT NULL DEFAULT '',
        scope_badge TEXT NOT NULL DEFAULT '',
        matched_pdf_path TEXT NOT NULL DEFAULT '',
        matched_pdf_name TEXT NOT NULL DEFAULT '',
        matched_section TEXT NOT NULL DEFAULT '',
        matched_updafa TEXT NOT NULL DEFAULT '',
        item_count INTEGER NOT NULL DEFAULT 0,
        auto_score INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'fair',
        diagnostic_ne TEXT NOT NULL DEFAULT '',
        unmapped_roman_json TEXT NOT NULL DEFAULT '[]',
        user_rating TEXT NOT NULL DEFAULT '',
        correction_json TEXT NOT NULL DEFAULT '',
        improved_after_fix INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_search_qa_logs_ts ON search_qa_logs(timestamp DESC)`,
    ];
    await client.batch(statements, 'write');
    try {
      const colRes = await client.execute(`PRAGMA table_info(dafa_summaries)`);
      const existingCols = new Set(colRes.rows.map(r => String((r as any).name || '')));
      const alterStmts: InStatement[] = [];
      if (!existingCols.has('updafa_summary')) {
        alterStmts.push(
          `ALTER TABLE dafa_summaries ADD COLUMN updafa_summary TEXT NOT NULL DEFAULT ''`
        );
      }
      if (!existingCols.has('updafa_items_json')) {
        alterStmts.push(
          `ALTER TABLE dafa_summaries ADD COLUMN updafa_items_json TEXT NOT NULL DEFAULT '[]'`
        );
      }
      if (alterStmts.length > 0) {
        await client.batch(alterStmts, 'write');
      }
    } catch {
      // Ignore if column already exists concurrently
    }
    schemaInitialized = true;
  })().catch(err => {
    schemaInitPromise = null;
    throw err;
  });

  await schemaInitPromise;
  return client;
}

async function runTursoRead<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = schemaInitialized ? getTursoClient() : getTursoClient();
  try {
    return await fn(client);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (
      !schemaInitialized &&
      (msg.includes('no such table') || msg.includes('no such column'))
    ) {
      const initializedClient = await ensureTursoSchema();
      return await fn(initializedClient);
    }
    throw err;
  }
}

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

function parseJsonArray<T = string>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

async function verifyDirectGoogleAccessToken(
  token: string,
  allowedClientIds: string[]
): Promise<{ uid: string; email: string; displayName: string }> {
  if (allowedClientIds.length === 0) {
    throw new Error('Google Sign-In Client ID कन्फिगर गरिएको छैन।');
  }

  const infoRes = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`
  );
  if (!infoRes.ok) {
    throw new Error('अमान्य वा म्याद सकिएको Google लगइन टोकन। कृपया पुनः Google Sign-In गर्नुहोस्।');
  }

  const info = (await infoRes.json()) as any;
  const aud = String(info?.aud || '').trim();
  const azp = String(info?.azp || '').trim();
  const audienceAllowed = allowedClientIds.some(id => id === aud || (azp && id === azp));
  if (!audienceAllowed) {
    throw new Error('यो Google लगइन टोकन यस एपको लागि मान्य छैन।');
  }

  const emailVerified = info?.email_verified === true || info?.email_verified === 'true';
  const email = normalizeEmail(info?.email);
  const sub = String(info?.sub || '').trim();
  if (!email || !sub) {
    throw new Error('Google खाता प्रमाणित हुन सकेन।');
  }
  if (!emailVerified) {
    throw new Error('कृपया प्रमाणित Google इमेल खाता प्रयोग गर्नुहोस्।');
  }

  let displayName = email.split('@')[0] || 'प्रयोगकर्ता';
  try {
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (profileRes.ok) {
      const profile = (await profileRes.json()) as any;
      if (typeof profile?.name === 'string' && profile.name.trim()) {
        displayName = profile.name.trim();
      }
    }
  } catch {
    // non-fatal: fall back to email prefix
  }

  return {
    uid: `google:${sub}`,
    email,
    displayName: displayName.slice(0, 120),
  };
}

export async function verifyFirebaseTokenAndResolveRole(
  authHeader: string | undefined
): Promise<VerifiedTursoUser> {
  const token = String(authHeader || '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (!token || token.length < 20) {
    throw new Error('प्रमाणीकरण आवश्यक छ। कृपया पहिले Google Sign-In गर्नुहोस्।');
  }

  const cfg = readFirebaseConfigSafe();
  const allowedGoogleClientIds = getAllowedGoogleClientIds(cfg);
  const looksLikeJwt = token.split('.').length === 3;

  let uid = '';
  let email = '';
  let displayName = 'प्रयोगकर्ता';

  if (!looksLikeJwt) {
    const verifiedGoogle = await verifyDirectGoogleAccessToken(token, allowedGoogleClientIds);
    uid = verifiedGoogle.uid;
    email = verifiedGoogle.email;
    displayName = verifiedGoogle.displayName;
  } else {
    if (!cfg.apiKey) {
      const verifiedGoogle = await verifyDirectGoogleAccessToken(token, allowedGoogleClientIds);
      uid = verifiedGoogle.uid;
      email = verifiedGoogle.email;
      displayName = verifiedGoogle.displayName;
    } else {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: token }),
        }
      );
      if (!lookupRes.ok) {
        const errJson = (await lookupRes.json().catch(() => null)) as any;
        const fbMsg = String(errJson?.error?.message || '').trim();
        const detail = fbMsg ? ` (${fbMsg})` : '';
        throw new Error(`अमान्य वा म्याद सकिएको लगइन टोकन${detail}। कृपया पुनः Sign-In गर्नुहोस्।`);
      }

      const data = (await lookupRes.json()) as any;
      const fbUser = Array.isArray(data?.users) ? data.users[0] : null;
      if (!fbUser || !fbUser.localId || !fbUser.email) {
        throw new Error('प्रयोगकर्ता प्रमाणित हुन सकेन।');
      }
      if (!fbUser.emailVerified) {
        throw new Error('कृपया प्रमाणित Google इमेल खाता प्रयोग गर्नुहोस्।');
      }

      uid = String(fbUser.localId).trim();
      email = normalizeEmail(fbUser.email);
      displayName = String(fbUser.displayName || 'प्रयोगकर्ता').slice(0, 120);
    }
  }

  const isOwner = isSingleOwnerMatch(email, uid);

  let isAdmin = false;
  let autoClaimedUid = false;

  if (!isOwner && isTursoConfigured()) {
    try {
      const client = await ensureTursoSchema();
      const rs = await client.execute({
        sql: `SELECT email, uid, role FROM admins WHERE uid = ? OR LOWER(email) = ? LIMIT 2`,
        args: [uid, email],
      });

      for (const row of rs.rows) {
        const rowEmail = normalizeEmail(row.email);
        const rowUid = String(row.uid || '').trim();

        if (rowUid && rowUid === uid) {
          isAdmin = true;
          // Keep email in sync if needed
          if (rowEmail !== email && email) {
            await client.execute({
              sql: `UPDATE admins SET email = ?, updated_at = ? WHERE uid = ?`,
              args: [email, new Date().toISOString(), uid],
            });
            void syncAdminsToGitHub();
          }
          break;
        }

        // First-login auto-UID claim when Owner pre-added Admin by Gmail only (empty UID)
        if (!rowUid && rowEmail === email) {
          const nowIso = new Date().toISOString();
          await client.execute({
            sql: `UPDATE admins SET uid = ?, updated_at = ? WHERE LOWER(email) = ? AND uid = ''`,
            args: [uid, nowIso, rowEmail],
          });
          isAdmin = true;
          autoClaimedUid = true;
          // Sync updated data/admins.json to GitHub immediately
          await syncAdminsToGitHub().catch(() => null);
          break;
        }

        // Match verified Google email across direct OAuth ('google:sub') and legacy provider UIDs
        if (
          rowEmail === email &&
          rowUid &&
          rowUid.startsWith('google:') !== uid.startsWith('google:')
        ) {
          isAdmin = true;
          break;
        }
      }
    } catch {
      // Non-fatal lookup failure leaves isAdmin = false
    }
  } else if (!isOwner) {
    const fallbackAdmins = await readFallbackJsonFromGitHubOrLocal<{
      admins?: TursoAdminEntry[];
    }>('data/admins.json');
    if (Array.isArray(fallbackAdmins?.admins)) {
      const match = fallbackAdmins.admins.find(
        a => (a.uid && a.uid === uid) || (!a.uid && normalizeEmail(a.email) === email)
      );
      if (match) isAdmin = true;
    }
  }

  return {
    uid,
    email,
    emailVerified: true,
    displayName,
    isOwner,
    isAdmin,
    isAdminOrOwner: isOwner || isAdmin,
    autoClaimedUid,
  };
}

// ============================================================================
// GitHub Sync Helpers (data/admins.json & data/summaries.json)
// ============================================================================

function mirrorJsonToLocalAndPublic(repoRelPath: string, serializedJson: string): void {
  try {
    const localPath = path.resolve(process.cwd(), repoRelPath);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, serializedJson, 'utf8');
  } catch {
    // Read-only filesystem on Vercel serverless is expected
  }
  if (
    repoRelPath === 'data/summaries.json' ||
    repoRelPath === 'data/pdfs.json' ||
    repoRelPath === 'data/pdf_voice_index.json' ||
    repoRelPath === 'data/updafa_inventory.json' ||
    repoRelPath === 'data/sabdakosh.json' ||
    repoRelPath === 'data/search_learning_rules.json'
  ) {
    try {
      const publicPath = path.resolve(process.cwd(), 'public', repoRelPath);
      fs.mkdirSync(path.dirname(publicPath), { recursive: true });
      fs.writeFileSync(publicPath, serializedJson, 'utf8');
    } catch {
      // Read-only filesystem on Vercel serverless is expected
    }
  }
}

async function commitJsonFileToGitHub(
  repoRelPath: string,
  payload: unknown,
  commitMessage: string
): Promise<GitHubSyncResult> {
  const isLargeCompactFile =
    repoRelPath === 'data/summaries.json' || repoRelPath === 'data/sabdakosh.json';
  const serializedJson = isLargeCompactFile
    ? JSON.stringify(payload)
    : `${JSON.stringify(payload, null, 2)}\n`;
  mirrorJsonToLocalAndPublic(repoRelPath, serializedJson);

  const { repo, branch } = getGitHubDataRepoConfig();
  const { token } = resolveGitHubToken();
  if (!token) {
    return {
      synced: false,
      path: repoRelPath,
      repo,
      branch,
      error: 'GITHUB_TOKEN सेट नभएकाले GitHub रिपो सिंक छोडियो।',
    };
  }

  const encodedPath = repoRelPath
    .split('/')
    .filter(Boolean)
    .map(s => encodeURIComponent(s))
    .join('/');
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodedPath}`;
  const encodedContent = Buffer.from(serializedJson, 'utf8').toString('base64');

  const writeAttempt = async (): Promise<Response> => {
    let existingSha: string | undefined;
    const getRes = await fetchGitHubWithSmartAuth(
      `${apiUrl}?ref=${encodeURIComponent(branch)}`,
      { tokenOverride: token }
    );
    if (getRes.ok) {
      const existingJson = (await getRes.json()) as any;
      if (existingJson?.sha) existingSha = String(existingJson.sha);
    }

    return fetchGitHubWithSmartAuth(apiUrl, {
      method: 'PUT',
      tokenOverride: token,
      extraHeaders: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: commitMessage,
        content: encodedContent,
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });
  };

  try {
    let putRes = await writeAttempt();
    if (putRes.status === 409) {
      // Retry once if SHA raced with another commit
      putRes = await writeAttempt();
    }
    if (!putRes.ok) {
      let apiMsg = '';
      try {
        const j = (await putRes.json()) as any;
        if (j?.message) apiMsg = ` (${j.message})`;
      } catch {
        // ignore
      }
      return {
        synced: false,
        path: repoRelPath,
        repo,
        branch,
        error: `GitHub सिंक HTTP ${putRes.status}${apiMsg}`,
      };
    }

    // Also update local workspace file when running in stateful Express/local dev
    try {
      const localPath = path.resolve(process.cwd(), repoRelPath);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    } catch {
      // Read-only filesystem on Vercel serverless is expected
    }

    return {
      synced: true,
      path: repoRelPath,
      repo,
      branch,
    };
  } catch (err: any) {
    return {
      synced: false,
      path: repoRelPath,
      repo,
      branch,
      error: err?.message || 'GitHub सिंक गर्दा नेटवर्क त्रुटि भयो।',
    };
  }
}

async function readFallbackJsonFromGitHubOrLocal<T>(
  repoRelPath: string
): Promise<T | null> {
  const { repo, branch } = getGitHubDataRepoConfig();
  const { token } = resolveGitHubToken();
  const encodedPath = repoRelPath
    .split('/')
    .filter(Boolean)
    .map(s => encodeURIComponent(s))
    .join('/');

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;
    const res = await fetchGitHubWithSmartAuth(apiUrl, { tokenOverride: token || undefined });
    if (res.ok) {
      const json = (await res.json()) as any;
      if (json?.content) {
        const decoded = Buffer.from(String(json.content).replace(/\s+/g, ''), 'base64').toString('utf8');
        return JSON.parse(decoded) as T;
      }
      if (json?.download_url) {
        const rawRes = await fetch(String(json.download_url));
        if (rawRes.ok) return (await rawRes.json()) as T;
      }
    }
  } catch {
    // fall through to raw.githubusercontent or local disk
  }

  try {
    const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encodedPath}`;
    const rawRes = await fetch(rawUrl, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (rawRes.ok) {
      return (await rawRes.json()) as T;
    }
  } catch {
    // ignore
  }

  try {
    const localPath = path.resolve(process.cwd(), repoRelPath);
    if (fs.existsSync(localPath)) {
      return JSON.parse(fs.readFileSync(localPath, 'utf8')) as T;
    }
    const publicPath = path.resolve(process.cwd(), 'public', repoRelPath);
    if (fs.existsSync(publicPath)) {
      return JSON.parse(fs.readFileSync(publicPath, 'utf8')) as T;
    }
  } catch {
    // ignore
  }

  return null;
}

// ============================================================================
// Admins CRUD (Turso + GitHub data/admins.json)
// ============================================================================

export async function listAdminsFromTurso(): Promise<TursoAdminEntry[]> {
  if (!isTursoConfigured()) return [];
  const client = await ensureTursoSchema();
  const rs = await client.execute(
    `SELECT email, uid, role, added_by_email, created_at, updated_at FROM admins ORDER BY created_at DESC`
  );
  return rs.rows.map(r => ({
    email: normalizeEmail(r.email),
    uid: String(r.uid || '').trim(),
    role: 'admin',
    addedByEmail: normalizeEmail(r.added_by_email),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  }));
}

export async function syncAdminsToGitHub(
  commitMessage = 'Sync admins allowlist to data/admins.json'
): Promise<GitHubSyncResult> {
  const admins = await listAdminsFromTurso();
  const { ownerEmail } = getOwnerConfig();
  return commitJsonFileToGitHub(
    'data/admins.json',
    {
      updatedAt: new Date().toISOString(),
      ownerEmail,
      totalAdmins: admins.length,
      admins,
    },
    commitMessage
  );
}

export async function upsertAdminInTursoAndGitHub(params: {
  email: string;
  uid?: string;
  addedByEmail: string;
}): Promise<{
  admin: TursoAdminEntry;
  admins: TursoAdminEntry[];
  githubSync: GitHubSyncResult;
}> {
  const cleanEmail = clampStr(normalizeEmail(params.email), 254);
  const cleanUid = clampStr(String(params.uid || '').trim(), 128);
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('कृपया मान्य Gmail / इमेल ठेगाना लेख्नुहोस्।');
  }
  if (cleanUid && !/^[a-zA-Z0-9_\-]{3,128}$/.test(cleanUid)) {
    throw new Error('अमान्य Firebase UID (अक्षर, अंक, _ वा - मात्र हुनुपर्छ)।');
  }

  const client = await ensureTursoSchema();
  const nowIso = new Date().toISOString();

  await client.execute({
    sql: `INSERT INTO admins (email, uid, role, added_by_email, created_at, updated_at)
          VALUES (?, ?, 'admin', ?, ?, ?)
          ON CONFLICT(email) DO UPDATE SET
            uid = CASE WHEN excluded.uid != '' THEN excluded.uid ELSE admins.uid END,
            added_by_email = excluded.added_by_email,
            updated_at = excluded.updated_at`,
    args: [cleanEmail, cleanUid, normalizeEmail(params.addedByEmail), nowIso, nowIso],
  });

  const admins = await listAdminsFromTurso();
  const admin = admins.find(a => a.email === cleanEmail) || {
    email: cleanEmail,
    uid: cleanUid,
    role: 'admin' as const,
    addedByEmail: normalizeEmail(params.addedByEmail),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const githubSync = await syncAdminsToGitHub(
    `Add/update admin (${cleanEmail}) in data/admins.json`
  );

  return { admin, admins, githubSync };
}

export async function migrateAdminsToTursoAndGitHub(params: {
  entries: Array<{ email?: string; uid?: string; createdAt?: string }>;
  addedByEmail: string;
}): Promise<{
  importedCount: number;
  admins: TursoAdminEntry[];
  githubSync: GitHubSyncResult;
}> {
  const client = await ensureTursoSchema();
  const nowIso = new Date().toISOString();
  const validEntries: Array<{ email: string; uid: string; createdAt: string }> = [];

  for (const raw of params.entries) {
    const email = clampStr(normalizeEmail(raw?.email), 254);
    const uid = clampStr(String(raw?.uid || '').trim(), 128);
    if (!email || !email.includes('@')) continue;
    if (uid && !/^[a-zA-Z0-9_\-]{3,128}$/.test(uid)) continue;
    const createdAt = raw?.createdAt ? clampStr(String(raw.createdAt), 64) : nowIso;
    validEntries.push({ email, uid, createdAt });
  }

  if (validEntries.length > 0) {
    const stmts: InStatement[] = validEntries.map(e => ({
      sql: `INSERT INTO admins (email, uid, role, added_by_email, created_at, updated_at)
            VALUES (?, ?, 'admin', ?, ?, ?)
            ON CONFLICT(email) DO UPDATE SET
              uid = CASE WHEN excluded.uid != '' THEN excluded.uid ELSE admins.uid END,
              updated_at = excluded.updated_at`,
      args: [e.email, e.uid, normalizeEmail(params.addedByEmail), e.createdAt, nowIso],
    }));
    await client.batch(stmts, 'write');
  }

  const admins = await listAdminsFromTurso();
  const githubSync = await syncAdminsToGitHub(
    `Migrate ${validEntries.length} admin(s) to data/admins.json`
  );
  return { importedCount: validEntries.length, admins, githubSync };
}

export async function removeAdminFromTursoAndGitHub(params: {
  email?: string;
  uid?: string;
}): Promise<{
  removedCount: number;
  admins: TursoAdminEntry[];
  githubSync: GitHubSyncResult;
}> {
  const cleanEmail = clampStr(normalizeEmail(params.email), 254);
  const cleanUid = clampStr(String(params.uid || '').trim(), 128);
  if (!cleanEmail && !cleanUid) {
    throw new Error('हटाउनका लागि Admin को Gmail वा UID आवश्यक छ।');
  }

  const client = await ensureTursoSchema();
  let removedCount = 0;
  if (cleanEmail && cleanUid) {
    const res = await client.execute({
      sql: `DELETE FROM admins WHERE LOWER(email) = ? OR uid = ?`,
      args: [cleanEmail, cleanUid],
    });
    removedCount = res.rowsAffected;
  } else if (cleanEmail) {
    const res = await client.execute({
      sql: `DELETE FROM admins WHERE LOWER(email) = ?`,
      args: [cleanEmail],
    });
    removedCount = res.rowsAffected;
  } else {
    const res = await client.execute({
      sql: `DELETE FROM admins WHERE uid = ?`,
      args: [cleanUid],
    });
    removedCount = res.rowsAffected;
  }

  const admins = await listAdminsFromTurso();
  const githubSync = await syncAdminsToGitHub(
    `Remove admin (${cleanEmail || cleanUid}) from data/admins.json`
  );
  return { removedCount, admins, githubSync };
}

// ============================================================================
// Summaries & PDF Metadata CRUD (Turso + GitHub data/summaries.json)
// ============================================================================

function rowToStoredPdfSummary(row: Record<string, any>): StoredPdfSummaryRecord {
  const modeRaw = String(row.mode || 'executive');
  const mode: PdfSummaryMode = ['executive', 'sections', 'compliance', 'page_range'].includes(
    modeRaw
  )
    ? (modeRaw as PdfSummaryMode)
    : 'executive';
  const langRaw = String(row.language || 'ne');
  const language: PdfSummaryLanguage = ['ne', 'en', 'bilingual'].includes(langRaw)
    ? (langRaw as PdfSummaryLanguage)
    : 'ne';
  const inputMethodRaw = String(row.input_method || 'pdf-multimodal');
  const inputMethod = ['pdf-multimodal', 'files-api', 'text-extracted'].includes(inputMethodRaw)
    ? (inputMethodRaw as 'pdf-multimodal' | 'files-api' | 'text-extracted')
    : 'pdf-multimodal';

  return {
    docId: String(row.doc_id || ''),
    isPublic: Number(row.is_public ?? 1) !== 0,
    pdfPath: String(row.pdf_path || ''),
    pdfName: String(row.pdf_name || ''),
    folderId: String(row.folder_id || ''),
    folderName: String(row.folder_name || ''),
    mode,
    language,
    documentTitle: String(row.document_title || ''),
    overview: String(row.overview || ''),
    analyzedRange: String(row.analyzed_range || 'पूरा कागजात'),
    totalPages: Math.max(1, Number(row.total_pages || 1)),
    fileSizeBytes: Math.max(0, Number(row.file_size_bytes || 0)),
    keyPoints: parseJsonArray<string>(row.key_points_json),
    importantSections: parseJsonArray<PdfSummarySectionItem>(row.important_sections_json),
    complianceAndDeadlines: parseJsonArray<string>(row.compliance_json),
    schedulesOverview: parseJsonArray<string>(row.schedules_json),
    inputMethod,
    modelUsed: String(row.model_used || 'gemini-4-hydrogen'),
    updatedByUid: String(row.updated_by_uid || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function rowToStoredDafaSummary(row: Record<string, any>): StoredDafaSummaryRecord {
  return {
    docId: String(row.doc_id || ''),
    isPublic: Number(row.is_public ?? 1) !== 0,
    pdfPath: String(row.pdf_path || ''),
    pdfName: String(row.pdf_name || ''),
    folderId: String(row.folder_id || ''),
    sectionId: String(row.section_id || ''),
    titleName: String(row.title_name || ''),
    titlePage: String(row.title_page || ''),
    recordType: String(row.record_type || 'दफा'),
    anusuchiId: String(row.anusuchi_id || ''),
    anusuchiTitle: String(row.anusuchi_title || ''),
    summaryNepali: String(row.summary_nepali || ''),
    keyObligations: parseJsonArray<string>(row.key_obligations_json),
    updafaSummary: String(row.updafa_summary || ''),
    updafaItems: parseJsonArray<UpdafaSummaryItem>(row.updafa_items_json),
    modelUsed: String(row.model_used || 'gemini-4-hydrogen'),
    updatedByUid: String(row.updated_by_uid || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function rowToPdfMetadata(row: Record<string, any>): TursoPdfMetadataRecord {
  return {
    path: String(row.path || ''),
    folderId: String(row.folder_id || ''),
    folderName: String(row.folder_name || ''),
    subfolderId: String(row.subfolder_id || ''),
    subfolderName: String(row.subfolder_name || ''),
    filename: String(row.filename || ''),
    size: Math.max(0, Number(row.size || 0)),
    category: String(row.category || ''),
    totalSections: Math.max(0, Number(row.total_sections || 0)),
    totalSchedules: Math.max(0, Number(row.total_schedules || 0)),
    totalRows: Math.max(0, Number(row.total_rows || 0)),
    description: String(row.description || ''),
    amendmentLabel: String(row.amendment_label || ''),
    issueDateBs: String(row.issue_date_bs || ''),
    sourceUrl: String(row.source_url || ''),
    submissionId: String(row.submission_id || ''),
    submissionType: row.submission_type === 'new_version' ? 'new_version' : 'new_pdf',
    approvedAtIso: String(row.approved_at_iso || ''),
    githubSha: String(row.github_sha || ''),
    updatedByUid: String(row.updated_by_uid || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    repoSynced: true,
  };
}

async function readSummariesFallbackFromGitHub(options: {
  type: 'all' | 'core' | 'pdf' | 'dafa' | 'metadata';
  docId?: string;
  pdfPath?: string;
  since?: string;
  offset?: number;
  limit?: number;
  tursoConfigured: boolean;
}): Promise<{
  tursoConfigured: boolean;
  source: 'github';
  fallbackUsed: boolean;
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  totalDafas?: number;
  hasMore?: boolean;
  nextOffset?: number | null;
}> {
  const { type, docId, pdfPath, since, offset = 0, limit, tursoConfigured } = options;
  const needSummariesJson = type !== 'metadata';
  const needPdfsJson = type === 'all' || type === 'core' || type === 'metadata';
  const [summariesFallback, pdfsFallback] = await Promise.all([
    needSummariesJson
      ? readFallbackJsonFromGitHubOrLocal<{
          pdfSummaries?: StoredPdfSummaryRecord[];
          dafaSummaries?: StoredDafaSummaryRecord[];
          pdfMetadata?: TursoPdfMetadataRecord[];
        }>('data/summaries.json')
      : Promise.resolve(null),
    needPdfsJson
      ? readFallbackJsonFromGitHubOrLocal<{
          pdfs?: TursoPdfMetadataRecord[];
        }>('data/pdfs.json')
      : Promise.resolve(null),
  ]);

  let pdfs = Array.isArray(summariesFallback?.pdfSummaries) ? summariesFallback.pdfSummaries : [];
  let dafas = Array.isArray(summariesFallback?.dafaSummaries) ? summariesFallback.dafaSummaries : [];
  let metas =
    Array.isArray(pdfsFallback?.pdfs) && pdfsFallback.pdfs.length > 0
      ? pdfsFallback.pdfs
      : Array.isArray(summariesFallback?.pdfMetadata)
        ? summariesFallback.pdfMetadata
        : [];

  if (docId) {
    pdfs = pdfs.filter(p => p.docId === docId);
    dafas = dafas.filter(d => d.docId === docId);
  }
  if (pdfPath) {
    pdfs = pdfs.filter(p => p.pdfPath === pdfPath);
    dafas = dafas.filter(d => d.pdfPath === pdfPath);
    metas = metas.filter(m => m.path === pdfPath);
  }
  if (since) {
    pdfs = pdfs.filter(p => String(p.updatedAt || '') >= since);
    dafas = dafas.filter(d => String(d.updatedAt || '') >= since);
    metas = metas.filter(m => String(m.updatedAt || '') >= since);
  }

  const includePdf = type === 'all' || type === 'core' || type === 'pdf';
  const includeDafa = type === 'all' || type === 'dafa';
  const includeMetadata = type === 'all' || type === 'core' || type === 'metadata';

  let pagedDafas = includeDafa ? dafas : [];
  let totalDafas: number | undefined;
  let hasMore: boolean | undefined;
  let nextOffset: number | null | undefined;
  if (includeDafa && typeof limit === 'number' && limit > 0) {
    pagedDafas = [...pagedDafas].sort(
      (a, b) =>
        String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')) ||
        String(a.docId || '').localeCompare(String(b.docId || ''))
    );
    totalDafas = pagedDafas.length;
    const safeOffset = Math.max(0, offset);
    const sliced = pagedDafas.slice(safeOffset, safeOffset + limit);
    hasMore = safeOffset + sliced.length < totalDafas;
    nextOffset = hasMore ? safeOffset + sliced.length : null;
    pagedDafas = sliced;
  }

  return {
    tursoConfigured,
    source: 'github',
    fallbackUsed: true,
    pdfSummaries: includePdf ? pdfs : [],
    dafaSummaries: pagedDafas,
    pdfMetadata: includeMetadata ? metas : [],
    ...(totalDafas !== undefined ? { totalDafas, hasMore, nextOffset } : {}),
  };
}

export async function readAllSummariesFromTurso(options?: {
  type?: 'all' | 'core' | 'pdf' | 'dafa' | 'metadata';
  docId?: string;
  pdfPath?: string;
  since?: string;
  offset?: number;
  limit?: number;
}): Promise<{
  tursoConfigured: boolean;
  source: 'turso' | 'github';
  fallbackUsed: boolean;
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
  pdfMetadata: TursoPdfMetadataRecord[];
  totalDafas?: number;
  hasMore?: boolean;
  nextOffset?: number | null;
}> {
  const type = options?.type || 'all';
  const docId = String(options?.docId || '').trim();
  const pdfPath = String(options?.pdfPath || '').trim();
  const rawSince = String(options?.since || '').trim();
  const since = rawSince && /^\d{4}-\d{2}-\d{2}T/.test(rawSince) ? rawSince.slice(0, 64) : '';
  const rawLimit = Number(options?.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(2000, Math.max(1, Math.floor(rawLimit)))
      : undefined;
  const rawOffset = Number(options?.offset);
  const offset =
    Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

  if (!isTursoConfigured()) {
    return readSummariesFallbackFromGitHub({
      type,
      docId,
      pdfPath,
      since,
      offset,
      limit,
      tursoConfigured: false,
    });
  }

  try {
    const needPdf = type === 'all' || type === 'core' || type === 'pdf';
    const needDafa = type === 'all' || type === 'dafa';
    const needMetadata = type === 'all' || type === 'core' || type === 'metadata';
    const isDafaPaginated = Boolean(needDafa && !docId && limit !== undefined);

    const { pdfSummaries, dafaSummaries, pdfMetadata, totalDafas } = await runTursoRead(
      async client => {
        const dafaQueryPromise = !needDafa
          ? Promise.resolve(null)
          : docId
            ? client.execute({
                sql: `SELECT * FROM dafa_summaries WHERE doc_id = ? LIMIT 1`,
                args: [docId],
              })
            : isDafaPaginated && limit !== undefined
              ? pdfPath
                ? client.execute({
                    sql: `SELECT * FROM dafa_summaries WHERE pdf_path = ? ORDER BY updated_at ASC, doc_id ASC LIMIT ? OFFSET ?`,
                    args: [pdfPath, limit, offset],
                  })
                : since
                  ? client.execute({
                      sql: `SELECT * FROM dafa_summaries WHERE is_public = 1 AND updated_at >= ? ORDER BY updated_at ASC, doc_id ASC LIMIT ? OFFSET ?`,
                      args: [since, limit, offset],
                    })
                  : client.execute({
                      sql: `SELECT * FROM dafa_summaries WHERE is_public = 1 ORDER BY updated_at ASC, doc_id ASC LIMIT ? OFFSET ?`,
                      args: [limit, offset],
                    })
              : pdfPath
                ? client.execute({
                    sql: `SELECT * FROM dafa_summaries WHERE pdf_path = ?`,
                    args: [pdfPath],
                  })
                : since
                  ? client.execute({
                      sql: `SELECT * FROM dafa_summaries WHERE is_public = 1 AND updated_at >= ?`,
                      args: [since],
                    })
                  : client.execute(`SELECT * FROM dafa_summaries WHERE is_public = 1`);

        const dafaCountPromise = !isDafaPaginated
          ? Promise.resolve(null)
          : pdfPath
            ? client.execute({
                sql: `SELECT COUNT(*) as total FROM dafa_summaries WHERE pdf_path = ?`,
                args: [pdfPath],
              })
            : since
              ? client.execute({
                  sql: `SELECT COUNT(*) as total FROM dafa_summaries WHERE is_public = 1 AND updated_at >= ?`,
                  args: [since],
                })
              : client.execute(`SELECT COUNT(*) as total FROM dafa_summaries WHERE is_public = 1`);

        const [pdfRowsRes, dafaRowsRes, metaRowsRes, dafaCountRes] = await Promise.all([
          needPdf
            ? docId
              ? client.execute({
                  sql: `SELECT * FROM pdf_summaries WHERE doc_id = ? LIMIT 1`,
                  args: [docId],
                })
              : pdfPath
                ? client.execute({
                    sql: `SELECT * FROM pdf_summaries WHERE pdf_path = ?`,
                    args: [pdfPath],
                  })
                : since
                  ? client.execute({
                      sql: `SELECT * FROM pdf_summaries WHERE is_public = 1 AND updated_at >= ?`,
                      args: [since],
                    })
                  : client.execute(`SELECT * FROM pdf_summaries WHERE is_public = 1`)
            : Promise.resolve(null),
          dafaQueryPromise,
          needMetadata
            ? pdfPath
              ? client.execute({
                  sql: `SELECT * FROM pdf_metadata WHERE path = ? LIMIT 1`,
                  args: [pdfPath],
                })
              : since
                ? client.execute({
                    sql: `SELECT * FROM pdf_metadata WHERE updated_at >= ?`,
                    args: [since],
                  })
                : client.execute(`SELECT * FROM pdf_metadata`)
            : Promise.resolve(null),
          dafaCountPromise,
        ]);

        const counted =
          dafaCountRes && dafaCountRes.rows[0]
            ? Number((dafaCountRes.rows[0] as Record<string, any>).total || 0)
            : undefined;

        return {
          pdfSummaries: pdfRowsRes
            ? pdfRowsRes.rows.map(r => rowToStoredPdfSummary(r as Record<string, any>))
            : [],
          dafaSummaries: dafaRowsRes
            ? dafaRowsRes.rows.map(r => rowToStoredDafaSummary(r as Record<string, any>))
            : [],
          pdfMetadata: metaRowsRes
            ? metaRowsRes.rows.map(r => rowToPdfMetadata(r as Record<string, any>))
            : [],
          totalDafas: counted,
        };
      }
    );

    const hasMore =
      isDafaPaginated && totalDafas !== undefined
        ? offset + dafaSummaries.length < totalDafas
        : undefined;
    const nextOffset =
      hasMore === true
        ? offset + dafaSummaries.length
        : hasMore === false
          ? null
          : undefined;

    return {
      tursoConfigured: true,
      source: 'turso',
      fallbackUsed: false,
      pdfSummaries,
      dafaSummaries,
      pdfMetadata,
      ...(totalDafas !== undefined ? { totalDafas, hasMore, nextOffset } : {}),
    };
  } catch (err) {
    console.warn('[Turso read failed, falling back to GitHub data/*.json]', err);
    return readSummariesFallbackFromGitHub({
      type,
      docId,
      pdfPath,
      since,
      offset,
      limit,
      tursoConfigured: true,
    });
  }
}

export async function syncSummariesToGitHub(
  commitMessage = 'Sync summaries & PDF metadata to data/summaries.json'
): Promise<GitHubSyncResult> {
  const all = await readAllSummariesFromTurso({ type: 'all' });
  return commitJsonFileToGitHub(
    'data/summaries.json',
    {
      updatedAt: new Date().toISOString(),
      source: 'Turso LibSQL + Nepal Legal Portal',
      totalPdfSummaries: all.pdfSummaries.length,
      totalDafaSummaries: all.dafaSummaries.length,
      totalPdfMetadata: all.pdfMetadata.length,
      pdfSummaries: all.pdfSummaries,
      dafaSummaries: all.dafaSummaries,
      pdfMetadata: all.pdfMetadata,
    },
    commitMessage
  );
}

export async function syncPdfsToGitHub(
  commitMessage = 'Sync PDFs catalog metadata to data/pdfs.json'
): Promise<GitHubSyncResult> {
  const all = await readAllSummariesFromTurso({ type: 'metadata' });
  const { repo, branch } = getGitHubDataRepoConfig();
  const pdfsRes = await commitJsonFileToGitHub(
    'data/pdfs.json',
    {
      updatedAt: new Date().toISOString(),
      source: 'Turso LibSQL + Nepal Legal Portal',
      repo,
      branch,
      totalPdfs: all.pdfMetadata.length,
      pdfs: all.pdfMetadata,
    },
    commitMessage
  );
  try {
    const { rebuildAndSavePdfVoiceIndex } = await import('./pdfVoiceIndexServer.js');
    const built = rebuildAndSavePdfVoiceIndex(all.pdfMetadata as any[]);
    await commitJsonFileToGitHub(
      'data/pdf_voice_index.json',
      built.index,
      `Update folder-wise voice PDF index (${built.totalPdfs} PDFs)`
    ).catch(() => null);
  } catch {
    // non-fatal
  }
  return pdfsRes;
}

function coerceIsoTimestamp(val: unknown, fallbackIso: string): string {
  if (!val) return fallbackIso;
  if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 64);
  if (typeof val === 'object' && val !== null) {
    const obj = val as Record<string, unknown>;
    if (typeof obj.seconds === 'number') {
      return new Date(obj.seconds * 1000).toISOString();
    }
    if (typeof obj._seconds === 'number') {
      return new Date(obj._seconds * 1000).toISOString();
    }
  }
  return fallbackIso;
}

export async function upsertSummariesAndMetadataToTursoAndGitHub(params: {
  actorUid: string;
  pdfSummaries?: Array<Partial<StoredPdfSummaryRecord>>;
  dafaSummaries?: Array<Partial<StoredDafaSummaryRecord & DafaSummaryItem>>;
  pdfMetadata?: Array<Partial<TursoPdfMetadataRecord>>;
  skipGitHubSync?: boolean;
  commitMessage?: string;
}): Promise<{
  savedPdfCount: number;
  savedDafaCount: number;
  savedMetadataCount: number;
  savedPdfs: StoredPdfSummaryRecord[];
  savedDafas: StoredDafaSummaryRecord[];
  savedMetadata: TursoPdfMetadataRecord[];
  githubSync?: GitHubSyncResult;
  pdfsGithubSync?: GitHubSyncResult;
}> {
  const client = await ensureTursoSchema();
  const nowIso = new Date().toISOString();
  const actorUid = clampStr(params.actorUid, 128);

  const savedPdfs: StoredPdfSummaryRecord[] = [];
  const pdfStmts: InStatement[] = [];
  for (const raw of params.pdfSummaries || []) {
    const docId = clampStr(raw?.docId, 128);
    const pdfPath = clampStr(raw?.pdfPath, 500);
    if (!docId || !/^[a-zA-Z0-9_\-]{3,128}$/.test(docId) || !pdfPath) continue;

    const modeRaw = String(raw?.mode || 'executive');
    const mode: PdfSummaryMode = ['executive', 'sections', 'compliance', 'page_range'].includes(
      modeRaw
    )
      ? (modeRaw as PdfSummaryMode)
      : 'executive';
    const langRaw = String(raw?.language || 'ne');
    const language: PdfSummaryLanguage = ['ne', 'en', 'bilingual'].includes(langRaw)
      ? (langRaw as PdfSummaryLanguage)
      : 'ne';
    const inputMethodRaw = String(raw?.inputMethod || 'pdf-multimodal');
    const inputMethod = ['pdf-multimodal', 'files-api', 'text-extracted'].includes(
      inputMethodRaw
    )
      ? (inputMethodRaw as 'pdf-multimodal' | 'files-api' | 'text-extracted')
      : 'pdf-multimodal';

    const rec: StoredPdfSummaryRecord = {
      docId,
      isPublic: raw?.isPublic !== false,
      pdfPath,
      pdfName: clampStr(raw?.pdfName || pdfPath.split('/').pop() || 'document.pdf', 300),
      folderId: clampStr(raw?.folderId, 30),
      folderName: clampStr(raw?.folderName, 200),
      mode,
      language,
      analyzedRange: clampStr(raw?.analyzedRange || 'पूरा कागजात', 150),
      totalPages: Math.max(1, Math.min(10000, Math.trunc(Number(raw?.totalPages) || 1))),
      fileSizeBytes: Math.max(0, Math.min(200000000, Math.trunc(Number(raw?.fileSizeBytes) || 0))),
      documentTitle: clampStr(raw?.documentTitle || raw?.pdfName || 'कानुनी कागजात', 500),
      overview: clampStr(raw?.overview || 'सारांश उपलब्ध छ।', 20000),
      keyPoints: (Array.isArray(raw?.keyPoints) ? raw.keyPoints : [])
        .slice(0, 40)
        .map(s => clampStr(s, 1000)),
      importantSections: (Array.isArray(raw?.importantSections) ? raw.importantSections : [])
        .slice(0, 60)
        .map(sec => ({
          reference: clampStr(sec?.reference, 120),
          title: clampStr(sec?.title, 300),
          summary: clampStr(sec?.summary, 1500),
          page: clampStr(sec?.page, 30),
        })),
      complianceAndDeadlines: (
        Array.isArray(raw?.complianceAndDeadlines) ? raw.complianceAndDeadlines : []
      )
        .slice(0, 40)
        .map(s => clampStr(s, 1000)),
      schedulesOverview: (Array.isArray(raw?.schedulesOverview) ? raw.schedulesOverview : [])
        .slice(0, 40)
        .map(s => clampStr(s, 1000)),
      inputMethod,
      modelUsed: clampStr(raw?.modelUsed || 'gemini-4-hydrogen', 100),
      updatedByUid: clampStr(raw?.updatedByUid || actorUid, 128),
      createdAt: coerceIsoTimestamp(raw?.createdAt, nowIso),
      updatedAt: coerceIsoTimestamp(raw?.updatedAt, nowIso),
    };

    savedPdfs.push(rec);
    pdfStmts.push({
      sql: `INSERT INTO pdf_summaries (
              doc_id, pdf_path, pdf_name, folder_id, folder_name, mode, language,
              document_title, overview, analyzed_range, total_pages, file_size_bytes,
              key_points_json, important_sections_json, compliance_json, schedules_json,
              input_method, model_used, updated_by_uid, is_public, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(doc_id) DO UPDATE SET
              pdf_path = excluded.pdf_path,
              pdf_name = excluded.pdf_name,
              folder_id = excluded.folder_id,
              folder_name = excluded.folder_name,
              mode = excluded.mode,
              language = excluded.language,
              document_title = excluded.document_title,
              overview = excluded.overview,
              analyzed_range = excluded.analyzed_range,
              total_pages = excluded.total_pages,
              file_size_bytes = excluded.file_size_bytes,
              key_points_json = excluded.key_points_json,
              important_sections_json = excluded.important_sections_json,
              compliance_json = excluded.compliance_json,
              schedules_json = excluded.schedules_json,
              input_method = excluded.input_method,
              model_used = excluded.model_used,
              updated_by_uid = excluded.updated_by_uid,
              is_public = excluded.is_public,
              updated_at = excluded.updated_at`,
      args: [
        rec.docId,
        rec.pdfPath,
        rec.pdfName,
        rec.folderId,
        rec.folderName,
        rec.mode,
        rec.language,
        rec.documentTitle,
        rec.overview,
        rec.analyzedRange,
        rec.totalPages,
        rec.fileSizeBytes,
        JSON.stringify(rec.keyPoints),
        JSON.stringify(rec.importantSections),
        JSON.stringify(rec.complianceAndDeadlines),
        JSON.stringify(rec.schedulesOverview),
        rec.inputMethod,
        rec.modelUsed,
        rec.updatedByUid,
        rec.isPublic ? 1 : 0,
        String(rec.createdAt),
        nowIso,
      ],
    });
  }

  const savedDafas: StoredDafaSummaryRecord[] = [];
  const dafaStmts: InStatement[] = [];
  for (const raw of params.dafaSummaries || []) {
    const docId = clampStr(raw?.docId, 128);
    const pdfPath = clampStr(raw?.pdfPath, 500);
    if (!docId || !/^[a-zA-Z0-9_\-]{3,128}$/.test(docId) || !pdfPath) continue;

    const cleanUpdafaItems: UpdafaSummaryItem[] = (
      Array.isArray(raw?.updafaItems) ? raw.updafaItems : []
    )
      .slice(0, 80)
      .map((it: any) => ({
        label: clampStr(it?.label || 'उपदफा', 80),
        ...(it?.title ? { title: clampStr(it.title, 200) } : {}),
        summaryNepali: clampStr(it?.summaryNepali, 1500),
        ...(Array.isArray(it?.obligations) && it.obligations.length > 0
          ? {
              obligations: it.obligations
                .slice(0, 10)
                .map((o: any) => clampStr(o, 400))
                .filter(Boolean),
            }
          : {}),
      }))
      .filter((it: UpdafaSummaryItem) => Boolean(it.summaryNepali));

    const rec: StoredDafaSummaryRecord = {
      docId,
      isPublic: raw?.isPublic !== false,
      pdfPath,
      pdfName: clampStr(raw?.pdfName || pdfPath.split('/').pop() || 'document.pdf', 300),
      folderId: clampStr(raw?.folderId, 30),
      sectionId: clampStr(raw?.sectionId, 120),
      titleName: clampStr(raw?.titleName, 600),
      titlePage: clampStr(raw?.titlePage, 30),
      recordType: clampStr(raw?.recordType || 'दफा', 60),
      anusuchiId: clampStr(raw?.anusuchiId, 120),
      anusuchiTitle: clampStr(raw?.anusuchiTitle, 600),
      summaryNepali: clampStr(
        raw?.summaryNepali && raw.summaryNepali !== 'सारांश उपलब्ध छ।'
          ? raw.summaryNepali
          : raw?.updafaSummary || raw?.summaryNepali || '',
        5000
      ),
      keyObligations: (Array.isArray(raw?.keyObligations) ? raw.keyObligations : [])
        .slice(0, 20)
        .map(s => clampStr(s, 500)),
      updafaSummary: clampStr(raw?.updafaSummary || '', 8000),
      updafaItems: cleanUpdafaItems,
      modelUsed: clampStr(raw?.modelUsed || 'gemini-4-hydrogen', 100),
      updatedByUid: clampStr(raw?.updatedByUid || actorUid, 128),
      createdAt: coerceIsoTimestamp(raw?.createdAt, nowIso),
      updatedAt: coerceIsoTimestamp(raw?.updatedAt, nowIso),
    };

    savedDafas.push(rec);
    dafaStmts.push({
      sql: `INSERT INTO dafa_summaries (
              doc_id, pdf_path, pdf_name, folder_id, section_id, title_name, title_page,
              record_type, anusuchi_id, anusuchi_title, summary_nepali, key_obligations_json,
              updafa_summary, updafa_items_json,
              model_used, updated_by_uid, is_public, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(doc_id) DO UPDATE SET
              pdf_path = excluded.pdf_path,
              pdf_name = excluded.pdf_name,
              folder_id = excluded.folder_id,
              section_id = excluded.section_id,
              title_name = excluded.title_name,
              title_page = excluded.title_page,
              record_type = excluded.record_type,
              anusuchi_id = excluded.anusuchi_id,
              anusuchi_title = excluded.anusuchi_title,
              summary_nepali = CASE
                WHEN excluded.summary_nepali != '' AND excluded.summary_nepali != 'सारांश उपलब्ध छ।' THEN excluded.summary_nepali
                WHEN dafa_summaries.summary_nepali != '' AND dafa_summaries.summary_nepali != 'सारांश उपलब्ध छ।' THEN dafa_summaries.summary_nepali
                WHEN excluded.updafa_summary != '' THEN excluded.updafa_summary
                ELSE excluded.summary_nepali
              END,
              key_obligations_json = CASE
                WHEN excluded.key_obligations_json != '[]' THEN excluded.key_obligations_json
                ELSE dafa_summaries.key_obligations_json
              END,
              updafa_summary = CASE
                WHEN excluded.updafa_summary != '' THEN excluded.updafa_summary
                ELSE dafa_summaries.updafa_summary
              END,
              updafa_items_json = CASE
                WHEN excluded.updafa_items_json != '[]' THEN excluded.updafa_items_json
                ELSE dafa_summaries.updafa_items_json
              END,
              model_used = excluded.model_used,
              updated_by_uid = excluded.updated_by_uid,
              is_public = excluded.is_public,
              updated_at = excluded.updated_at`,
      args: [
        rec.docId,
        rec.pdfPath,
        rec.pdfName,
        rec.folderId,
        rec.sectionId,
        rec.titleName,
        rec.titlePage,
        rec.recordType,
        rec.anusuchiId,
        rec.anusuchiTitle,
        rec.summaryNepali || 'सारांश उपलब्ध छ।',
        JSON.stringify(rec.keyObligations),
        rec.updafaSummary || '',
        JSON.stringify(rec.updafaItems || []),
        rec.modelUsed,
        rec.updatedByUid,
        rec.isPublic ? 1 : 0,
        String(rec.createdAt),
        nowIso,
      ],
    });
  }

  const savedMetadata: TursoPdfMetadataRecord[] = [];
  const metaStmts: InStatement[] = [];
  for (const raw of params.pdfMetadata || []) {
    const pPath = clampStr(raw?.path, 500);
    if (!pPath) continue;
    const rec: TursoPdfMetadataRecord = {
      path: pPath,
      folderId: clampStr(raw?.folderId, 30),
      folderName: clampStr(raw?.folderName, 200),
      subfolderId: clampStr(raw?.subfolderId, 30),
      subfolderName: clampStr(raw?.subfolderName, 200),
      filename: clampStr(raw?.filename || pPath.split('/').pop() || 'document.pdf', 300),
      size: Math.max(0, Math.trunc(Number(raw?.size) || 0)),
      category: clampStr(raw?.category || raw?.folderName, 200),
      totalSections: Math.max(0, Math.trunc(Number(raw?.totalSections) || 0)),
      totalSchedules: Math.max(0, Math.trunc(Number(raw?.totalSchedules) || 0)),
      totalRows: Math.max(0, Math.trunc(Number(raw?.totalRows) || 0)),
      description: clampStr(raw?.description, 2000),
      amendmentLabel: clampStr(raw?.amendmentLabel, 120),
      issueDateBs: clampStr(raw?.issueDateBs, 30),
      sourceUrl: clampStr(raw?.sourceUrl, 1000),
      submissionId: clampStr(raw?.submissionId, 128),
      submissionType: raw?.submissionType === 'new_version' ? 'new_version' : 'new_pdf',
      approvedAtIso: clampStr(raw?.approvedAtIso, 64),
      githubSha: clampStr(raw?.githubSha, 128),
      updatedByUid: clampStr(raw?.updatedByUid || actorUid, 128),
      createdAt: coerceIsoTimestamp(raw?.createdAt, nowIso),
      updatedAt: coerceIsoTimestamp(raw?.updatedAt, nowIso),
      repoSynced: true,
    };
    savedMetadata.push(rec);
    metaStmts.push({
      sql: `INSERT INTO pdf_metadata (
              path, folder_id, folder_name, subfolder_id, subfolder_name, filename,
              size, category, total_sections, total_schedules, total_rows,
              description, amendment_label, issue_date_bs, source_url, submission_id,
              submission_type, approved_at_iso, github_sha, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(path) DO UPDATE SET
              folder_id = excluded.folder_id,
              folder_name = excluded.folder_name,
              subfolder_id = excluded.subfolder_id,
              subfolder_name = excluded.subfolder_name,
              filename = excluded.filename,
              size = excluded.size,
              category = excluded.category,
              total_sections = excluded.total_sections,
              total_schedules = excluded.total_schedules,
              total_rows = excluded.total_rows,
              description = CASE WHEN excluded.description != '' THEN excluded.description ELSE pdf_metadata.description END,
              amendment_label = excluded.amendment_label,
              issue_date_bs = excluded.issue_date_bs,
              source_url = excluded.source_url,
              submission_id = excluded.submission_id,
              submission_type = excluded.submission_type,
              approved_at_iso = excluded.approved_at_iso,
              github_sha = CASE WHEN excluded.github_sha != '' THEN excluded.github_sha ELSE pdf_metadata.github_sha END,
              updated_by_uid = excluded.updated_by_uid,
              updated_at = excluded.updated_at`,
      args: [
        rec.path,
        rec.folderId,
        rec.folderName,
        rec.subfolderId,
        rec.subfolderName,
        rec.filename,
        rec.size,
        rec.category,
        rec.totalSections,
        rec.totalSchedules,
        rec.totalRows,
        rec.description || '',
        rec.amendmentLabel || '',
        rec.issueDateBs || '',
        rec.sourceUrl || '',
        rec.submissionId || '',
        rec.submissionType || 'new_pdf',
        rec.approvedAtIso || '',
        rec.githubSha || '',
        rec.updatedByUid || actorUid,
        String(rec.createdAt),
        nowIso,
      ],
    });
  }

  const allStmts = [...pdfStmts, ...dafaStmts, ...metaStmts];
  const CHUNK_SIZE = 80;
  for (let i = 0; i < allStmts.length; i += CHUNK_SIZE) {
    await client.batch(allStmts.slice(i, i + CHUNK_SIZE), 'write');
  }

  let githubSync: GitHubSyncResult | undefined;
  let pdfsGithubSync: GitHubSyncResult | undefined;
  if (!params.skipGitHubSync && allStmts.length > 0) {
    try {
      githubSync = await syncSummariesToGitHub(
        params.commitMessage ||
          `Update data/summaries.json (PDF: ${savedPdfs.length}, Dafa: ${savedDafas.length}, Meta: ${savedMetadata.length})`
      );
      if (savedMetadata.length > 0) {
        pdfsGithubSync = await syncPdfsToGitHub(
          params.commitMessage ||
            `Update data/pdfs.json (${savedMetadata.length} PDF metadata entries)`
        );
      }
    } catch (ghErr: any) {
      const { repo, branch } = getGitHubDataRepoConfig();
      githubSync = {
        synced: false,
        path: 'data/summaries.json',
        repo,
        branch,
        error: ghErr?.message || 'GitHub सिंक असफल (Turso मा सेभ सुरक्षित छ)।',
      };
    }
  }

  return {
    savedPdfCount: savedPdfs.length,
    savedDafaCount: savedDafas.length,
    savedMetadataCount: savedMetadata.length,
    savedPdfs,
    savedDafas,
    savedMetadata,
    githubSync,
    pdfsGithubSync,
  };
}

export async function deleteSummaryOrMetadataFromTursoAndGitHub(params: {
  targetType: 'pdf' | 'dafa' | 'metadata' | 'pdf_all';
  docId?: string;
  pdfPath?: string;
}): Promise<{
  deletedCount: number;
  githubSync: GitHubSyncResult;
  pdfsGithubSync?: GitHubSyncResult;
}> {
  const client = await ensureTursoSchema();
  const docId = clampStr(params.docId, 128);
  const pdfPath = clampStr(params.pdfPath, 500);
  let deletedCount = 0;

  if (params.targetType === 'pdf' && docId) {
    const res = await client.execute({
      sql: `DELETE FROM pdf_summaries WHERE doc_id = ?`,
      args: [docId],
    });
    deletedCount = res.rowsAffected;
  } else if (params.targetType === 'dafa' && docId) {
    const res = await client.execute({
      sql: `DELETE FROM dafa_summaries WHERE doc_id = ?`,
      args: [docId],
    });
    deletedCount = res.rowsAffected;
  } else if (params.targetType === 'metadata' && pdfPath) {
    const res = await client.execute({
      sql: `DELETE FROM pdf_metadata WHERE path = ?`,
      args: [pdfPath],
    });
    deletedCount = res.rowsAffected;
  } else if (params.targetType === 'pdf_all' && pdfPath) {
    const r1 = await client.execute({
      sql: `DELETE FROM pdf_summaries WHERE pdf_path = ?`,
      args: [pdfPath],
    });
    const r2 = await client.execute({
      sql: `DELETE FROM dafa_summaries WHERE pdf_path = ?`,
      args: [pdfPath],
    });
    const r3 = await client.execute({
      sql: `DELETE FROM pdf_metadata WHERE path = ?`,
      args: [pdfPath],
    });
    deletedCount = r1.rowsAffected + r2.rowsAffected + r3.rowsAffected;
  } else {
    throw new Error('डिलिट गर्नको लागि मान्य targetType र docId/pdfPath आवश्यक छ।');
  }

  const githubSync = await syncSummariesToGitHub(
    `Delete ${params.targetType} (${docId || pdfPath}) from data/summaries.json`
  );
  let pdfsGithubSync: GitHubSyncResult | undefined;
  if (params.targetType === 'metadata' || params.targetType === 'pdf_all') {
    pdfsGithubSync = await syncPdfsToGitHub(
      `Delete ${params.targetType} (${pdfPath}) from data/pdfs.json`
    );
  }

  return { deletedCount, githubSync, pdfsGithubSync };
}

// ---------------------------------------------------------------------------
// Daily Automated Backup (Turso + Firestore Public Snapshot -> GitHub Backups)
// ---------------------------------------------------------------------------

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return String(val.stringValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map(decodeFirestoreRestValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreRestValue(v);
    }
    return out;
  }
  return null;
}

async function fetchPublicFirestoreCollectionRest(
  projectId: string,
  databaseId: string,
  apiKey: string,
  collectionName: string
): Promise<Array<Record<string, any>>> {
  const docs: Array<Record<string, any>> = [];
  let pageToken = '';
  for (let page = 0; page < 15; page++) {
    const qs = new URLSearchParams({ pageSize: '300', key: apiKey });
    if (pageToken) qs.set('pageToken', pageToken);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(databaseId)}/documents/${encodeURIComponent(
      collectionName
    )}?${qs.toString()}`;
    const res = await fetch(url);
    if (!res.ok) break;
    const json = (await res.json()) as any;
    const items = Array.isArray(json?.documents) ? json.documents : [];
    for (const item of items) {
      const fields = item?.fields || {};
      const parsed: Record<string, any> = {};
      for (const [k, v] of Object.entries(fields)) {
        parsed[k] = decodeFirestoreRestValue(v);
      }
      const docId = String(item?.name || '').split('/').pop() || '';
      if (docId && !parsed.docId) parsed.docId = docId;
      docs.push(parsed);
    }
    pageToken = String(json?.nextPageToken || '');
    if (!pageToken) break;
  }
  return docs;
}

export async function runDailyBackupToGitHub(actorLabel = 'vercel-cron'): Promise<{
  backedUpAt: string;
  dateStr: string;
  syncedFirestoreExtras: { pdfCount: number; dafaCount: number };
  counts: {
    pdfSummaries: number;
    dafaSummaries: number;
    pdfMetadata: number;
    admins: number;
  };
  files: GitHubSyncResult[];
}> {
  const now = new Date();
  const backedUpAt = now.toISOString();
  const dateStr = backedUpAt.slice(0, 10);

  let tursoData = await readAllSummariesFromTurso({ type: 'all' });
  let admins = await listAdminsFromTurso().catch(() => [] as TursoAdminEntry[]);

  let extraPdfCount = 0;
  let extraDafaCount = 0;

  // Best-effort read of any public Firestore records not yet synced into Turso
  try {
    const cfg = readFirebaseConfigSafe();
    if (cfg.projectId && cfg.firestoreDatabaseId && cfg.apiKey) {
      const [fsPdfs, fsDafas] = await Promise.all([
        fetchPublicFirestoreCollectionRest(
          cfg.projectId,
          cfg.firestoreDatabaseId,
          cfg.apiKey,
          'pdf_summaries'
        ),
        fetchPublicFirestoreCollectionRest(
          cfg.projectId,
          cfg.firestoreDatabaseId,
          cfg.apiKey,
          'dafa_summaries'
        ),
      ]);

      const existingPdfIds = new Set(tursoData.pdfSummaries.map(p => p.docId));
      const existingDafaIds = new Set(tursoData.dafaSummaries.map(d => d.docId));
      const missingPdfs = fsPdfs.filter(p => p.docId && !existingPdfIds.has(String(p.docId)));
      const missingDafas = fsDafas.filter(d => d.docId && !existingDafaIds.has(String(d.docId)));

      if ((missingPdfs.length > 0 || missingDafas.length > 0) && isTursoConfigured()) {
        await upsertSummariesAndMetadataToTursoAndGitHub({
          actorUid: 'daily-backup-cron',
          pdfSummaries: missingPdfs,
          dafaSummaries: missingDafas,
          skipGitHubSync: true,
        });
        extraPdfCount = missingPdfs.length;
        extraDafaCount = missingDafas.length;
        tursoData = await readAllSummariesFromTurso({ type: 'all' });
      }
    }
  } catch {
    // Non-fatal: Firestore quota or rules denial never blocks Turso -> GitHub backup
  }

  const [submissions, customLegalRows] = await Promise.all([
    listPdfSubmissionsFromTurso().catch(() => [] as PdfSubmissionRecord[]),
    listCustomLegalRowsFromTurso().catch(() => [] as LegalRow[]),
  ]);

  const { ownerEmail } = getOwnerConfig();
  const { repo, branch } = getGitHubDataRepoConfig();
  const snapshotPayload = {
    backedUpAt,
    dateStr,
    actor: actorLabel,
    repo,
    branch,
    tursoConfigured: isTursoConfigured(),
    ownerEmail,
    counts: {
      pdfSummaries: tursoData.pdfSummaries.length,
      dafaSummaries: tursoData.dafaSummaries.length,
      pdfMetadata: tursoData.pdfMetadata.length,
      admins: admins.length,
      submissions: submissions.length,
      customLegalRows: customLegalRows.length,
    },
    admins,
    pdfSummaries: tursoData.pdfSummaries,
    dafaSummaries: tursoData.dafaSummaries,
    pdfMetadata: tursoData.pdfMetadata,
    submissions,
    customLegalRows,
  };

  const latestSync = await commitJsonFileToGitHub(
    'backups/daily-backup.json',
    snapshotPayload,
    `Daily automated backup (${dateStr}) via ${actorLabel}`
  );
  const datedSync = await commitJsonFileToGitHub(
    `backups/daily/${dateStr}-backup.json`,
    snapshotPayload,
    `Daily snapshot ${dateStr} via ${actorLabel}`
  );
  const summariesSync = await syncSummariesToGitHub(
    `Daily backup refresh data/summaries.json (${dateStr})`
  );
  const pdfsSync = await syncPdfsToGitHub(
    `Daily backup refresh data/pdfs.json (${dateStr})`
  );

  return {
    backedUpAt,
    dateStr,
    syncedFirestoreExtras: { pdfCount: extraPdfCount, dafaCount: extraDafaCount },
    counts: snapshotPayload.counts,
    files: [latestSync, datedSync, summariesSync, pdfsSync],
  };
}

// ---------------------------------------------------------------------------
// Operational Portal State in Turso (app_kv_state, pdf_submissions, custom_legal_rows)
// ---------------------------------------------------------------------------

export async function getAppKvStateFromTurso<T = unknown>(kvKey: string): Promise<T | null> {
  if (!isTursoConfigured()) return null;
  try {
    const client = await ensureTursoSchema();
    const rs = await client.execute({
      sql: `SELECT value_json FROM app_kv_state WHERE kv_key = ? LIMIT 1`,
      args: [clampStr(kvKey, 128)],
    });
    const row = rs.rows[0];
    if (!row || !row.value_json) return null;
    return JSON.parse(String(row.value_json)) as T;
  } catch {
    return null;
  }
}

export async function setAppKvStateInTurso(kvKey: string, value: unknown): Promise<void> {
  if (!isTursoConfigured()) return;
  const client = await ensureTursoSchema();
  const nowIso = new Date().toISOString();
  await client.execute({
    sql: `INSERT INTO app_kv_state (kv_key, value_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(kv_key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at`,
    args: [clampStr(kvKey, 128), JSON.stringify(value), nowIso],
  });
}

export async function listPdfSubmissionsFromTurso(): Promise<PdfSubmissionRecord[]> {
  if (!isTursoConfigured()) return [];
  try {
    const client = await ensureTursoSchema();
    const rs = await client.execute(
      `SELECT record_json FROM pdf_submissions ORDER BY created_at DESC`
    );
    const out: PdfSubmissionRecord[] = [];
    for (const row of rs.rows) {
      try {
        const parsed = JSON.parse(String(row.record_json || '')) as PdfSubmissionRecord;
        if (parsed && parsed.submissionId) out.push(parsed);
      } catch {
        // ignore malformed row
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function upsertPdfSubmissionInTurso(
  record: PdfSubmissionRecord,
  screenshotBase64?: string,
  screenshotMime?: string
): Promise<void> {
  if (!isTursoConfigured()) return;
  const client = await ensureTursoSchema();
  const nowIso = new Date().toISOString();
  const hasNewShot = Boolean(screenshotBase64 && screenshotBase64.length > 0);
  await client.execute({
    sql: `INSERT INTO pdf_submissions (
            submission_id, staging_id, status, submitted_by_uid, target_pdf_path,
            record_json, screenshot_base64, screenshot_mime, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(submission_id) DO UPDATE SET
            staging_id = excluded.staging_id,
            status = excluded.status,
            submitted_by_uid = excluded.submitted_by_uid,
            target_pdf_path = excluded.target_pdf_path,
            record_json = excluded.record_json,
            screenshot_base64 = CASE WHEN excluded.screenshot_base64 != '' THEN excluded.screenshot_base64 ELSE pdf_submissions.screenshot_base64 END,
            screenshot_mime = CASE WHEN excluded.screenshot_mime != '' THEN excluded.screenshot_mime ELSE pdf_submissions.screenshot_mime END,
            updated_at = excluded.updated_at`,
    args: [
      clampStr(record.submissionId, 128),
      clampStr(record.stagingId, 128),
      clampStr(record.status, 30),
      clampStr(record.submittedByUid, 128),
      clampStr(record.targetPdfPath, 500),
      JSON.stringify(record),
      hasNewShot ? String(screenshotBase64) : '',
      hasNewShot ? clampStr(screenshotMime || record.headingScreenshotMime || 'image/png', 60) : '',
      clampStr(record.createdAt || nowIso, 64),
      clampStr(record.updatedAt || nowIso, 64),
    ],
  });
}

export async function getPdfSubmissionScreenshotFromTurso(
  stagingId: string
): Promise<{ buffer: Buffer; mime: string } | null> {
  if (!isTursoConfigured()) return null;
  try {
    const client = await ensureTursoSchema();
    const rs = await client.execute({
      sql: `SELECT screenshot_base64, screenshot_mime FROM pdf_submissions WHERE staging_id = ? LIMIT 1`,
      args: [clampStr(stagingId, 128)],
    });
    const row = rs.rows[0];
    const b64 = String(row?.screenshot_base64 || '').trim();
    if (!b64) return null;
    return {
      buffer: Buffer.from(b64, 'base64'),
      mime: String(row?.screenshot_mime || 'image/png'),
    };
  } catch {
    return null;
  }
}

export async function listCustomLegalRowsFromTurso(): Promise<LegalRow[]> {
  if (!isTursoConfigured()) return [];
  try {
    const client = await ensureTursoSchema();
    const rs = await client.execute(
      `SELECT row_json FROM custom_legal_rows ORDER BY pdf_path ASC, order_index ASC`
    );
    const out: LegalRow[] = [];
    for (const row of rs.rows) {
      try {
        const parsed = JSON.parse(String(row.row_json || '')) as LegalRow;
        if (parsed && parsed.pdf_path) out.push(parsed);
      } catch {
        // ignore malformed row
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function replaceCustomLegalRowsForPdfInTurso(
  pdfPath: string,
  rows: LegalRow[]
): Promise<void> {
  if (!isTursoConfigured()) return;
  const client = await ensureTursoSchema();
  const cleanPath = clampStr(pdfPath, 500);
  const nowIso = new Date().toISOString();

  await client.execute({
    sql: `DELETE FROM custom_legal_rows WHERE pdf_path = ?`,
    args: [cleanPath],
  });

  if (rows.length === 0) return;

  const stmts: InStatement[] = rows.map((r, idx) => {
    const orderIdx = typeof r.order_index === 'number' ? r.order_index : idx + 1;
    const rawKey = `${cleanPath}::${idx}::${r.section_id || ''}::${r.anusuchi_id || ''}`;
    const rowKey = crypto.createHash('sha1').update(rawKey).digest('hex');
    return {
      sql: `INSERT INTO custom_legal_rows (row_key, pdf_path, order_index, row_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(row_key) DO UPDATE SET
              order_index = excluded.order_index,
              row_json = excluded.row_json,
              updated_at = excluded.updated_at`,
      args: [rowKey, cleanPath, orderIdx, JSON.stringify(r), nowIso],
    };
  });

  const CHUNK_SIZE = 80;
  for (let i = 0; i < stmts.length; i += CHUNK_SIZE) {
    await client.batch(stmts.slice(i, i + CHUNK_SIZE), 'write');
  }
}

export async function deleteCustomLegalRowsForPdfInTurso(pdfPath: string): Promise<void> {
  if (!isTursoConfigured()) return;
  const client = await ensureTursoSchema();
  await client.execute({
    sql: `DELETE FROM custom_legal_rows WHERE pdf_path = ?`,
    args: [clampStr(pdfPath, 500)],
  });
}

// ---------------------------------------------------------------------------
// Updafa Inventory Store (Turso + data/updafa_inventory.json + GitHub Sync)
// ---------------------------------------------------------------------------

function rowToUpdafaInventoryRecord(row: Record<string, any>): PdfUpdafaInventoryRecord {
  let perSectionCounts: Record<string, SectionUpdafaCountEntry> = {};
  try {
    const parsed = JSON.parse(String(row.per_section_json || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      perSectionCounts = parsed as Record<string, SectionUpdafaCountEntry>;
    }
  } catch {
    perSectionCounts = {};
  }
  const rawStatus = String(row.scan_status || 'unscanned');
  const scanStatus: UpdafaScanStatus =
    rawStatus === 'extracted' ||
    rawStatus === 'ocr-needed' ||
    rawStatus === 'partial-ai'
      ? rawStatus
      : 'unscanned';

  return {
    docKey: String(row.doc_key || ''),
    pdfPath: String(row.pdf_path || ''),
    pdfName: String(row.pdf_name || ''),
    folderId: String(row.folder_id || ''),
    folderName: String(row.folder_name || ''),
    totalPages: Number(row.total_pages || 0),
    totalSections: Number(row.total_sections || 0),
    sectionsWithUpdafas: Number(row.sections_with_updafas || 0),
    singleParagraphSections: Number(row.single_paragraph_sections || 0),
    totalDetectedUpdafas: Number(row.total_detected_updafas || 0),
    scanStatus,
    scanNote: row.scan_note ? String(row.scan_note) : undefined,
    perSectionCounts,
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

export async function readUpdafaInventoryFromTurso(): Promise<{
  tursoConfigured: boolean;
  source: 'turso' | 'github';
  records: PdfUpdafaInventoryRecord[];
}> {
  if (isTursoConfigured()) {
    try {
      const rs = await runTursoRead(client => client.execute(`SELECT * FROM updafa_inventory`));
      const records = rs.rows.map(r => rowToUpdafaInventoryRecord(r as Record<string, any>));
      if (records.length > 0) {
        return { tursoConfigured: true, source: 'turso', records };
      }
    } catch (err) {
      console.warn('[Turso updafa_inventory read failed, falling back]', err);
    }
  }

  const fallback = await readFallbackJsonFromGitHubOrLocal<{
    records?: PdfUpdafaInventoryRecord[];
  }>('data/updafa_inventory.json');
  const records = Array.isArray(fallback?.records) ? fallback.records : [];
  return {
    tursoConfigured: isTursoConfigured(),
    source: 'github',
    records,
  };
}

export async function upsertUpdafaInventoryToTursoAndGitHub(
  records: PdfUpdafaInventoryRecord[],
  options?: { skipGitHubSync?: boolean; commitMessage?: string }
): Promise<{
  savedCount: number;
  githubSync?: GitHubSyncResult;
}> {
  const nowIso = new Date().toISOString();
  const normalized = records
    .filter(r => r && r.docKey)
    .map(r => ({
      ...r,
      docKey: clampStr(r.docKey, 300),
      pdfPath: clampStr(r.pdfPath, 500),
      pdfName: clampStr(r.pdfName, 300),
      folderId: clampStr(r.folderId, 80),
      folderName: clampStr(r.folderName, 200),
      totalPages: Math.max(0, Math.trunc(r.totalPages || 0)),
      totalSections: Math.max(0, Math.trunc(r.totalSections || 0)),
      sectionsWithUpdafas: Math.max(0, Math.trunc(r.sectionsWithUpdafas || 0)),
      singleParagraphSections: Math.max(0, Math.trunc(r.singleParagraphSections || 0)),
      totalDetectedUpdafas: Math.max(0, Math.trunc(r.totalDetectedUpdafas || 0)),
      scanNote: r.scanNote ? clampStr(r.scanNote, 400) : undefined,
      updatedAt: r.updatedAt || nowIso,
    }));

  if (isTursoConfigured() && normalized.length > 0) {
    const client = await ensureTursoSchema();
    const stmts: InStatement[] = normalized.map(r => ({
      sql: `INSERT INTO updafa_inventory (
              doc_key, pdf_path, pdf_name, folder_id, folder_name,
              total_pages, total_sections, sections_with_updafas,
              single_paragraph_sections, total_detected_updafas,
              scan_status, scan_note, per_section_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(doc_key) DO UPDATE SET
              pdf_path = excluded.pdf_path,
              pdf_name = excluded.pdf_name,
              folder_id = excluded.folder_id,
              folder_name = excluded.folder_name,
              total_pages = excluded.total_pages,
              total_sections = excluded.total_sections,
              sections_with_updafas = excluded.sections_with_updafas,
              single_paragraph_sections = excluded.single_paragraph_sections,
              total_detected_updafas = excluded.total_detected_updafas,
              scan_status = excluded.scan_status,
              scan_note = excluded.scan_note,
              per_section_json = excluded.per_section_json,
              updated_at = excluded.updated_at`,
      args: [
        r.docKey,
        r.pdfPath,
        r.pdfName,
        r.folderId,
        r.folderName,
        r.totalPages,
        r.totalSections,
        r.sectionsWithUpdafas,
        r.singleParagraphSections,
        r.totalDetectedUpdafas,
        r.scanStatus,
        r.scanNote || '',
        JSON.stringify(r.perSectionCounts || {}),
        r.updatedAt,
      ],
    }));

    const CHUNK = 30;
    for (let i = 0; i < stmts.length; i += CHUNK) {
      await client.batch(stmts.slice(i, i + CHUNK), 'write');
    }
  }

  // Merge with any existing local/Turso records so single-doc scans preserve others
  const existing = await readUpdafaInventoryFromTurso();
  const mergedMap = new Map<string, PdfUpdafaInventoryRecord>();
  for (const prev of existing.records) {
    if (prev?.docKey) mergedMap.set(prev.docKey, prev);
  }
  for (const next of normalized) {
    mergedMap.set(next.docKey, next);
  }
  const allRecords = Array.from(mergedMap.values());

  const payload = {
    updatedAt: nowIso,
    source: 'Turso LibSQL + Nepal Legal Portal Updafa Scanner',
    totalDocuments: allRecords.length,
    totalDetectedUpdafas: allRecords.reduce((sum, r) => sum + (r.totalDetectedUpdafas || 0), 0),
    records: allRecords,
  };

  let githubSync: GitHubSyncResult | undefined;
  if (options?.skipGitHubSync) {
    mirrorJsonToLocalAndPublic('data/updafa_inventory.json', `${JSON.stringify(payload, null, 2)}\n`);
  } else {
    githubSync = await commitJsonFileToGitHub(
      'data/updafa_inventory.json',
      payload,
      options?.commitMessage ||
        `Update data/updafa_inventory.json (${allRecords.length} docs, ${payload.totalDetectedUpdafas} updafas)`
    );
  }

  return { savedCount: normalized.length, githubSync };
}

// ---------------------------------------------------------------------------
// Per-User Encrypted Personal Gemini Key Store (Turso + Local Fallback)
// ---------------------------------------------------------------------------

export interface UserGeminiKeyStatus {
  hasKey: boolean;
  keyHint: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
}

export interface UserSavedGeminiKeySecret {
  apiKey: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
}

interface LocalUserGeminiKeyRecord {
  uid: string;
  email: string;
  encryptedKey: string;
  keyHint: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  createdAt: string;
  updatedAt: string;
}

const LOCAL_USER_KEYS_FILE = path.resolve(
  process.cwd(),
  'submissions_pending',
  'user_gemini_keys.json'
);

function deriveUserKeyCipherSecret(): Buffer {
  const cfg = readFirebaseConfigSafe();
  const seed =
    process.env.GEMINI_KEY_ENCRYPTION_SECRET ||
    process.env.TURSO_AUTH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    cfg.apiKey ||
    'nepal-legal-portal-user-gemini-key-v1';
  return crypto.createHash('sha256').update(String(seed)).digest();
}

function encryptUserApiKey(plainKey: string): string {
  const secret = deriveUserKeyCipherSecret();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

function decryptUserApiKey(payload: string): string {
  const parts = String(payload || '').split('.');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const encrypted = Buffer.from(parts[2], 'base64');
    const secret = deriveUserKeyCipherSecret();
    const decipher = crypto.createDecipheriv('aes-256-gcm', secret, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8').trim();
  } catch {
    return '';
  }
}

function buildKeyHint(apiKey: string): string {
  const clean = apiKey.trim();
  if (clean.length <= 10) return '••••';
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

function readLocalUserKeysMap(): Record<string, LocalUserGeminiKeyRecord> {
  try {
    if (!fs.existsSync(LOCAL_USER_KEYS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(LOCAL_USER_KEYS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalUserKeysMap(map: Record<string, LocalUserGeminiKeyRecord>): void {
  try {
    fs.mkdirSync(path.dirname(LOCAL_USER_KEYS_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_USER_KEYS_FILE, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore read-only fs errors in serverless environments
  }
}

export async function getUserGeminiKeyStatus(
  uid: string,
  email: string
): Promise<UserGeminiKeyStatus> {
  const cleanUid = clampStr(uid, 128);
  const cleanEmail = normalizeEmail(email);
  if (!cleanUid && !cleanEmail) {
    return { hasKey: false, keyHint: '' };
  }

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    const rs = await client.execute({
      sql: `SELECT key_hint, preferred_model, preferred_vertexai FROM user_gemini_keys WHERE uid = ? OR LOWER(email) = ? LIMIT 1`,
      args: [cleanUid, cleanEmail],
    });
    const row = rs.rows[0];
    if (!row) {
      return { hasKey: false, keyHint: '' };
    }
    return {
      hasKey: true,
      keyHint: String(row.key_hint || ''),
      preferredModel: row.preferred_model ? String(row.preferred_model) : undefined,
      preferredVertexai: Number(row.preferred_vertexai || 0) === 1,
    };
  }

  const localMap = readLocalUserKeysMap();
  const rec =
    localMap[cleanUid] ||
    Object.values(localMap).find(item => normalizeEmail(item.email) === cleanEmail);
  if (!rec) {
    return { hasKey: false, keyHint: '' };
  }
  return {
    hasKey: true,
    keyHint: rec.keyHint || '',
    preferredModel: rec.preferredModel || undefined,
    preferredVertexai: Boolean(rec.preferredVertexai),
  };
}

export async function getUserSavedGeminiKeySecret(
  uid: string,
  email: string
): Promise<UserSavedGeminiKeySecret | null> {
  const cleanUid = clampStr(uid, 128);
  const cleanEmail = normalizeEmail(email);
  if (!cleanUid && !cleanEmail) return null;

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    const rs = await client.execute({
      sql: `SELECT encrypted_key, preferred_model, preferred_vertexai FROM user_gemini_keys WHERE uid = ? OR LOWER(email) = ? LIMIT 1`,
      args: [cleanUid, cleanEmail],
    });
    const row = rs.rows[0];
    if (!row) return null;
    const apiKey = decryptUserApiKey(String(row.encrypted_key || ''));
    if (!apiKey || apiKey.length < 15) return null;
    return {
      apiKey,
      preferredModel: row.preferred_model ? String(row.preferred_model) : undefined,
      preferredVertexai: Number(row.preferred_vertexai || 0) === 1,
    };
  }

  const localMap = readLocalUserKeysMap();
  const rec =
    localMap[cleanUid] ||
    Object.values(localMap).find(item => normalizeEmail(item.email) === cleanEmail);
  if (!rec) return null;
  const apiKey = decryptUserApiKey(rec.encryptedKey);
  if (!apiKey || apiKey.length < 15) return null;
  return {
    apiKey,
    preferredModel: rec.preferredModel || undefined,
    preferredVertexai: Boolean(rec.preferredVertexai),
  };
}

export async function saveUserGeminiKey(params: {
  uid: string;
  email: string;
  apiKey: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
}): Promise<UserGeminiKeyStatus> {
  const cleanUid = clampStr(params.uid, 128);
  const cleanEmail = normalizeEmail(params.email);
  const cleanKey = String(params.apiKey || '').trim();
  if (!cleanUid) {
    throw new Error('प्रयोगकर्ता पहिचान (UID) आवश्यक छ।');
  }
  if (cleanKey.length < 15) {
    throw new Error('अमान्य Gemini API Key।');
  }

  const encryptedKey = encryptUserApiKey(cleanKey);
  const keyHint = buildKeyHint(cleanKey);
  const preferredModel = clampStr(params.preferredModel || '', 80);
  const preferredVertexai = Boolean(params.preferredVertexai);
  const nowIso = new Date().toISOString();

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `INSERT INTO user_gemini_keys (
        uid, email, encrypted_key, key_hint, preferred_model, preferred_vertexai, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(uid) DO UPDATE SET
        email = excluded.email,
        encrypted_key = excluded.encrypted_key,
        key_hint = excluded.key_hint,
        preferred_model = excluded.preferred_model,
        preferred_vertexai = excluded.preferred_vertexai,
        updated_at = excluded.updated_at`,
      args: [
        cleanUid,
        cleanEmail,
        encryptedKey,
        keyHint,
        preferredModel,
        preferredVertexai ? 1 : 0,
        nowIso,
        nowIso,
      ],
    });
  } else {
    const localMap = readLocalUserKeysMap();
    localMap[cleanUid] = {
      uid: cleanUid,
      email: cleanEmail,
      encryptedKey,
      keyHint,
      preferredModel: preferredModel || undefined,
      preferredVertexai,
      createdAt: localMap[cleanUid]?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    writeLocalUserKeysMap(localMap);
  }

  return {
    hasKey: true,
    keyHint,
    preferredModel: preferredModel || undefined,
    preferredVertexai,
  };
}

export async function deleteUserGeminiKey(
  uid: string,
  email: string
): Promise<void> {
  const cleanUid = clampStr(uid, 128);
  const cleanEmail = normalizeEmail(email);
  if (!cleanUid && !cleanEmail) return;

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `DELETE FROM user_gemini_keys WHERE uid = ? OR LOWER(email) = ?`,
      args: [cleanUid, cleanEmail],
    });
  } else {
    const localMap = readLocalUserKeysMap();
    delete localMap[cleanUid];
    for (const [k, v] of Object.entries(localMap)) {
      if (normalizeEmail(v.email) === cleanEmail) {
        delete localMap[k];
      }
    }
    writeLocalUserKeysMap(localMap);
  }
}

// ---------------------------------------------------------------------------
// Sabdakosh Dictionary Store (Turso + data/sabdakosh.json + GitHub Sync)
// ---------------------------------------------------------------------------

function rowToSabdakoshEntry(row: Record<string, any>): SabdakoshEntry {
  let examples: string[] = [];
  try {
    const raw = String(row.examples_json || '[]');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      examples = parsed.map(String);
    }
  } catch {
    examples = [];
  }

  return {
    id: String(row.id || ''),
    word: String(row.word || ''),
    romanized: row.romanized ? String(row.romanized) : undefined,
    englishTerm: row.english_term ? String(row.english_term) : undefined,
    meaningNepali: String(row.meaning_nepali || ''),
    category: row.category ? String(row.category) : undefined,
    referenceLaw: row.reference_law ? String(row.reference_law) : undefined,
    pdfName: row.pdf_name ? String(row.pdf_name) : undefined,
    pdfPath: row.pdf_path ? String(row.pdf_path) : undefined,
    page: row.page ? String(row.page) : undefined,
    examples,
    updatedByUid: row.updated_by_uid ? String(row.updated_by_uid) : undefined,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export async function readSabdakoshFromTurso(options?: {
  tursoOnly?: boolean;
}): Promise<{
  tursoConfigured: boolean;
  source: 'turso' | 'github';
  totalEntries: number;
  sourcePdfName?: string;
  sourcePdfPath?: string;
  entries: SabdakoshEntry[];
}> {
  if (options?.tursoOnly) {
    if (!isTursoConfigured()) {
      return {
        tursoConfigured: false,
        source: 'github',
        totalEntries: 0,
        entries: [],
      };
    }
    try {
      const rs = await runTursoRead(client =>
        client.execute(`SELECT * FROM sabdakosh_entries ORDER BY word ASC`)
      );
      const tursoEntries = hydrateSabdakoshEntries(
        rs.rows.map(r => rowToSabdakoshEntry(r as Record<string, any>))
      );
      return {
        tursoConfigured: true,
        source: 'turso',
        totalEntries: tursoEntries.length,
        sourcePdfName: tursoEntries[0]?.pdfName,
        sourcePdfPath: tursoEntries[0]?.pdfPath,
        entries: tursoEntries,
      };
    } catch (err) {
      console.warn('[Turso sabdakosh tursoOnly read failed]', err);
      return {
        tursoConfigured: true,
        source: 'turso',
        totalEntries: 0,
        entries: [],
      };
    }
  }

  const fallback = await readFallbackJsonFromGitHubOrLocal<SabdakoshDataset>('data/sabdakosh.json');
  const fallbackEntries = hydrateSabdakoshEntries(
    Array.isArray(fallback?.entries) ? fallback.entries : []
  );

  if (isTursoConfigured()) {
    try {
      const rs = await runTursoRead(client =>
        client.execute(`SELECT * FROM sabdakosh_entries ORDER BY word ASC`)
      );
      const tursoEntries = hydrateSabdakoshEntries(
        rs.rows.map(r => rowToSabdakoshEntry(r as Record<string, any>))
      );
      if (tursoEntries.length > 0) {
        const mergedById = new Map<string, SabdakoshEntry>();
        for (const f of fallbackEntries) {
          if (f?.id) mergedById.set(f.id, f);
        }
        for (const t of tursoEntries) {
          if (t?.id) mergedById.set(t.id, t);
        }
        const entries = Array.from(mergedById.values());
        return {
          tursoConfigured: true,
          source: 'turso',
          totalEntries: entries.length,
          sourcePdfName: tursoEntries[0]?.pdfName || fallback?.sourcePdfName,
          sourcePdfPath: tursoEntries[0]?.pdfPath || fallback?.sourcePdfPath,
          entries,
        };
      }
    } catch (err) {
      console.warn('[Turso sabdakosh read failed, falling back to JSON]', err);
    }
  }

  return {
    tursoConfigured: isTursoConfigured(),
    source: 'github',
    totalEntries: fallbackEntries.length,
    sourcePdfName: fallback?.sourcePdfName,
    sourcePdfPath: fallback?.sourcePdfPath,
    entries: fallbackEntries,
  };
}

export async function upsertSabdakoshEntriesToTursoAndGitHub(
  rawEntries: Partial<SabdakoshEntry>[],
  options?: {
    sourcePdfName?: string;
    sourcePdfPath?: string;
    updatedByUid?: string;
    skipGitHubSync?: boolean;
    commitMessage?: string;
  }
): Promise<{
  savedCount: number;
  totalEntries: number;
  githubSync?: GitHubSyncResult;
}> {
  const nowIso = new Date().toISOString();
  const normalized: SabdakoshEntry[] = [];

  for (const item of rawEntries) {
    const rawWord = String(item.word || '').trim();
    if (!rawWord) continue;
    const cleanWord = clampStr(rawWord, 200);
    const cleanMeaning = String(item.meaningNepali || '').trim();
    if (!cleanMeaning) continue;

    const id = item.id && item.id.trim()
      ? clampStr(item.id.trim(), 120)
      : `sab_${crypto.createHash('sha256').update(cleanWord).digest('hex').slice(0, 16)}`;

    normalized.push({
      id,
      word: cleanWord,
      romanized: item.romanized ? clampStr(item.romanized, 200) : undefined,
      englishTerm: item.englishTerm ? clampStr(item.englishTerm, 200) : undefined,
      meaningNepali: cleanMeaning,
      category: item.category ? clampStr(item.category, 120) : undefined,
      referenceLaw: item.referenceLaw ? clampStr(item.referenceLaw, 300) : undefined,
      pdfName: item.pdfName ? clampStr(item.pdfName, 300) : options?.sourcePdfName,
      pdfPath: item.pdfPath ? clampStr(item.pdfPath, 500) : options?.sourcePdfPath,
      page: item.page ? clampStr(item.page, 40) : undefined,
      examples: Array.isArray(item.examples) ? item.examples.map(s => clampStr(s, 400)) : [],
      updatedByUid: item.updatedByUid || options?.updatedByUid || '',
      createdAt: item.createdAt || nowIso,
      updatedAt: nowIso,
    });
  }

  if (normalized.length === 0) {
    const current = await readSabdakoshFromTurso();
    return { savedCount: 0, totalEntries: current.totalEntries };
  }

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    const stmts: InStatement[] = normalized.map(e => ({
      sql: `INSERT INTO sabdakosh_entries (
              id, word, romanized, english_term, meaning_nepali,
              category, reference_law, pdf_name, pdf_path, page,
              examples_json, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              word = excluded.word,
              romanized = excluded.romanized,
              english_term = excluded.english_term,
              meaning_nepali = excluded.meaning_nepali,
              category = excluded.category,
              reference_law = excluded.reference_law,
              pdf_name = CASE WHEN excluded.pdf_name != '' THEN excluded.pdf_name ELSE sabdakosh_entries.pdf_name END,
              pdf_path = CASE WHEN excluded.pdf_path != '' THEN excluded.pdf_path ELSE sabdakosh_entries.pdf_path END,
              page = excluded.page,
              examples_json = excluded.examples_json,
              updated_by_uid = excluded.updated_by_uid,
              updated_at = excluded.updated_at`,
      args: [
        e.id,
        e.word,
        e.romanized || '',
        e.englishTerm || '',
        e.meaningNepali,
        e.category || '',
        e.referenceLaw || '',
        e.pdfName || '',
        e.pdfPath || '',
        e.page || '',
        JSON.stringify(e.examples || []),
        e.updatedByUid || '',
        e.createdAt || nowIso,
        e.updatedAt || nowIso,
      ],
    }));

    const CHUNK = 40;
    for (let i = 0; i < stmts.length; i += CHUNK) {
      await client.batch(stmts.slice(i, i + CHUNK), 'write');
    }
  }

  // Merge with existing fallback JSON to preserve all entries
  const existing = await readSabdakoshFromTurso();
  const entryMap = new Map<string, SabdakoshEntry>();
  for (const prev of existing.entries) {
    if (prev?.id) entryMap.set(prev.id, prev);
    else if (prev?.word) entryMap.set(`w_${prev.word}`, prev);
  }
  for (const next of normalized) {
    entryMap.set(next.id, next);
  }

  const allEntries = Array.from(entryMap.values()).map(dehydrateSabdakoshEntryForStorage);

  const dataset: SabdakoshDataset = {
    updatedAt: nowIso,
    source: 'Turso LibSQL + Nepal Legal Portal Sabdakosh Store',
    totalEntries: allEntries.length,
    sourcePdfName: options?.sourcePdfName || existing.sourcePdfName || 'भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf',
    sourcePdfPath:
      options?.sourcePdfPath ||
      existing.sourcePdfPath ||
      'pdfs/१०. कानुनी संगालो/१०.२. भूमि शब्दकोश २०७७/भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf',
    entries: allEntries,
  };

  mirrorJsonToLocalAndPublic('data/sabdakosh.json', JSON.stringify(dataset));

  let githubSync: GitHubSyncResult | undefined;
  if (!options?.skipGitHubSync) {
    githubSync = await commitJsonFileToGitHub(
      'data/sabdakosh.json',
      dataset,
      options?.commitMessage ||
        `Update data/sabdakosh.json (${allEntries.length} words synced with Turso)`
    );
  }

  return {
    savedCount: normalized.length,
    totalEntries: allEntries.length,
    githubSync,
  };
}

export async function deleteSabdakoshEntryFromTursoAndGitHub(
  id: string,
  options?: { skipGitHubSync?: boolean }
): Promise<{ deleted: boolean; totalEntries: number; githubSync?: GitHubSyncResult }> {
  const cleanId = clampStr(id, 120);
  if (!cleanId) return { deleted: false, totalEntries: 0 };

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `DELETE FROM sabdakosh_entries WHERE id = ?`,
      args: [cleanId],
    });
  }

  const existing = await readSabdakoshFromTurso();
  const nextEntries = existing.entries
    .filter(e => e.id !== cleanId)
    .map(dehydrateSabdakoshEntryForStorage);

  const dataset: SabdakoshDataset = {
    updatedAt: new Date().toISOString(),
    source: 'Turso LibSQL + Nepal Legal Portal Sabdakosh Store',
    totalEntries: nextEntries.length,
    sourcePdfName: existing.sourcePdfName,
    sourcePdfPath: existing.sourcePdfPath,
    entries: nextEntries,
  };

  mirrorJsonToLocalAndPublic('data/sabdakosh.json', JSON.stringify(dataset));

  let githubSync: GitHubSyncResult | undefined;
  if (!options?.skipGitHubSync) {
    githubSync = await commitJsonFileToGitHub(
      'data/sabdakosh.json',
      dataset,
      `Delete entry ${cleanId} from data/sabdakosh.json (${nextEntries.length} remaining)`
    );
  }

  return { deleted: true, totalEntries: nextEntries.length, githubSync };
}

export async function syncSabdakoshToGitHub(
  commitMessage?: string
): Promise<GitHubSyncResult> {
  const current = await readSabdakoshFromTurso();
  const storageEntries = current.entries.map(dehydrateSabdakoshEntryForStorage);
  const dataset: SabdakoshDataset = {
    updatedAt: new Date().toISOString(),
    source: 'Turso LibSQL + Nepal Legal Portal Sabdakosh Store',
    totalEntries: storageEntries.length,
    sourcePdfName: current.sourcePdfName,
    sourcePdfPath: current.sourcePdfPath,
    entries: storageEntries,
  };
  mirrorJsonToLocalAndPublic('data/sabdakosh.json', JSON.stringify(dataset));
  return commitJsonFileToGitHub(
    'data/sabdakosh.json',
    dataset,
    commitMessage || `Sync data/sabdakosh.json to GitHub (${storageEntries.length} dictionary entries)`
  );
}

// ============================================================================
// Search & Voice QA Logs + Self-Learning Rules (Turso + GitHub)
// ============================================================================

export interface PersistedSearchLearningRule {
  id: string;
  kind: 'synonym' | 'boost' | 'demote';
  labelNe: string;
  romanAlias?: string;
  devaTarget?: string;
  patternNorm: string;
  queryTokens: string[];
  targetPdfPath?: string;
  targetPdfName?: string;
  targetSectionId?: string;
  weightDelta: number;
  createdBy: 'user-feedback' | 'auto-rule' | 'admin';
  createdAt: string;
  hitCount: number;
  enabled: boolean;
}

export interface PersistedSearchQaLog {
  id: string;
  timestamp: string;
  source: 'voice' | 'quickfinder' | 'folder' | 'card' | 'benchmark';
  query: string;
  normalizedQuery: string;
  scopeBadge: string;
  matchedPdfPath?: string;
  matchedPdfName?: string;
  matchedSection?: string;
  matchedUpdafa?: string;
  itemCount: number;
  autoScore: number;
  status: 'good' | 'fair' | 'weak' | 'failed';
  diagnosticNe: string;
  unmappedRomanTokens: string[];
  userRating: 'good' | 'bad' | null;
  correction?: {
    expectedPdfPath?: string;
    expectedPdfName?: string;
    expectedSection?: string;
    addedSynonyms?: Array<{ roman: string; deva: string }>;
    note?: string;
  };
  improvedAfterFix?: boolean;
}

function sanitizeLearningRuleInput(raw: Partial<PersistedSearchLearningRule>): PersistedSearchLearningRule | null {
  const kindRaw = String(raw?.kind || '').trim();
  const kind: PersistedSearchLearningRule['kind'] =
    kindRaw === 'synonym' || kindRaw === 'boost' || kindRaw === 'demote' ? kindRaw : 'boost';
  const id = clampStr(String(raw?.id || '').trim() || `rule_${Date.now().toString(36)}`, 120);
  if (!id) return null;

  const createdByRaw = String(raw?.createdBy || 'admin').trim();
  const createdBy: PersistedSearchLearningRule['createdBy'] =
    createdByRaw === 'user-feedback' || createdByRaw === 'auto-rule' || createdByRaw === 'admin'
      ? createdByRaw
      : 'admin';

  const queryTokens = Array.isArray(raw?.queryTokens)
    ? raw.queryTokens
        .map(t => clampStr(String(t || '').trim(), 80))
        .filter(Boolean)
        .slice(0, 16)
    : [];

  const rawDelta = Number(raw?.weightDelta ?? 0);
  const weightDelta = Number.isFinite(rawDelta)
    ? Math.max(-500, Math.min(500, Math.round(rawDelta)))
    : 0;

  return {
    id,
    kind,
    labelNe: clampStr(String(raw?.labelNe || 'सुधार नियम'), 240),
    romanAlias: raw?.romanAlias ? clampStr(String(raw.romanAlias).trim().toLowerCase(), 120) : undefined,
    devaTarget: raw?.devaTarget ? clampStr(String(raw.devaTarget).trim(), 120) : undefined,
    patternNorm: clampStr(String(raw?.patternNorm || '').trim(), 240),
    queryTokens,
    targetPdfPath: raw?.targetPdfPath ? clampStr(String(raw.targetPdfPath).trim(), 500) : undefined,
    targetPdfName: raw?.targetPdfName ? clampStr(String(raw.targetPdfName).trim(), 300) : undefined,
    targetSectionId: raw?.targetSectionId ? clampStr(String(raw.targetSectionId).trim(), 80) : undefined,
    weightDelta,
    createdBy,
    createdAt: clampStr(String(raw?.createdAt || new Date().toISOString()), 64),
    hitCount: Math.max(0, Math.round(Number(raw?.hitCount ?? 0) || 0)),
    enabled: raw?.enabled !== false,
  };
}

export async function readSearchLearningRulesFromTurso(): Promise<{
  tursoConfigured: boolean;
  rules: PersistedSearchLearningRule[];
}> {
  if (isTursoConfigured()) {
    try {
      const rows = await runTursoRead(async client => {
        const rs = await client.execute(
          `SELECT id, kind, label_ne, roman_alias, deva_target, pattern_norm,
                  query_tokens_json, target_pdf_path, target_pdf_name, target_section_id,
                  weight_delta, created_by, hit_count, enabled, created_at
           FROM search_learning_rules
           ORDER BY created_at DESC`
        );
        return rs.rows;
      });

      const rules: PersistedSearchLearningRule[] = [];
      for (const r of rows) {
        let qTokens: string[] = [];
        try {
          const parsed = JSON.parse(String(r.query_tokens_json || '[]'));
          if (Array.isArray(parsed)) qTokens = parsed.map(x => String(x || '')).filter(Boolean);
        } catch {
          qTokens = [];
        }
        const sanitized = sanitizeLearningRuleInput({
          id: String(r.id || ''),
          kind: String(r.kind || 'boost') as PersistedSearchLearningRule['kind'],
          labelNe: String(r.label_ne || ''),
          romanAlias: String(r.roman_alias || '') || undefined,
          devaTarget: String(r.deva_target || '') || undefined,
          patternNorm: String(r.pattern_norm || ''),
          queryTokens: qTokens,
          targetPdfPath: String(r.target_pdf_path || '') || undefined,
          targetPdfName: String(r.target_pdf_name || '') || undefined,
          targetSectionId: String(r.target_section_id || '') || undefined,
          weightDelta: Number(r.weight_delta ?? 0),
          createdBy: String(r.created_by || 'admin') as PersistedSearchLearningRule['createdBy'],
          createdAt: String(r.created_at || ''),
          hitCount: Number(r.hit_count ?? 0),
          enabled: Number(r.enabled ?? 1) === 1,
        });
        if (sanitized) rules.push(sanitized);
      }

      if (rules.length > 0) {
        return { tursoConfigured: true, rules };
      }
    } catch {
      // fall through to GitHub/local JSON fallback
    }
  }

  const fallback = await readFallbackJsonFromGitHubOrLocal<{
    rules?: PersistedSearchLearningRule[];
  }>('data/search_learning_rules.json');
  const fallbackRules = Array.isArray(fallback?.rules)
    ? (fallback!.rules
        .map(r => sanitizeLearningRuleInput(r))
        .filter(Boolean) as PersistedSearchLearningRule[])
    : [];

  return {
    tursoConfigured: isTursoConfigured(),
    rules: fallbackRules,
  };
}

export async function syncSearchLearningRulesToGitHub(
  commitMessage?: string
): Promise<GitHubSyncResult> {
  const current = await readSearchLearningRulesFromTurso();
  const payload = {
    updatedAt: new Date().toISOString(),
    totalRules: current.rules.length,
    rules: current.rules,
  };
  return commitJsonFileToGitHub(
    'data/search_learning_rules.json',
    payload,
    commitMessage || `Sync ${current.rules.length} search self-learning rules to GitHub`
  );
}

export async function upsertSearchLearningRuleToTursoAndGitHub(
  rawRule: Partial<PersistedSearchLearningRule>,
  options?: { skipGitHubSync?: boolean }
): Promise<{
  rule: PersistedSearchLearningRule | null;
  totalRules: number;
  githubSync?: GitHubSyncResult;
}> {
  const clean = sanitizeLearningRuleInput(rawRule);
  if (!clean) {
    const cur = await readSearchLearningRulesFromTurso();
    return { rule: null, totalRules: cur.rules.length };
  }
  const nowIso = new Date().toISOString();

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `INSERT INTO search_learning_rules (
              id, kind, label_ne, roman_alias, deva_target, pattern_norm,
              query_tokens_json, target_pdf_path, target_pdf_name, target_section_id,
              weight_delta, created_by, hit_count, enabled, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              kind = excluded.kind,
              label_ne = excluded.label_ne,
              roman_alias = excluded.roman_alias,
              deva_target = excluded.deva_target,
              pattern_norm = excluded.pattern_norm,
              query_tokens_json = excluded.query_tokens_json,
              target_pdf_path = excluded.target_pdf_path,
              target_pdf_name = excluded.target_pdf_name,
              target_section_id = excluded.target_section_id,
              weight_delta = excluded.weight_delta,
              hit_count = MAX(search_learning_rules.hit_count, excluded.hit_count),
              enabled = excluded.enabled,
              updated_at = excluded.updated_at`,
      args: [
        clean.id,
        clean.kind,
        clean.labelNe,
        clean.romanAlias || '',
        clean.devaTarget || '',
        clean.patternNorm,
        JSON.stringify(clean.queryTokens || []),
        clean.targetPdfPath || '',
        clean.targetPdfName || '',
        clean.targetSectionId || '',
        clean.weightDelta,
        clean.createdBy,
        clean.hitCount,
        clean.enabled ? 1 : 0,
        clean.createdAt || nowIso,
        nowIso,
      ],
    });
  }

  let githubSync: GitHubSyncResult | undefined;
  const current = await readSearchLearningRulesFromTurso();
  const mergedMap = new Map<string, PersistedSearchLearningRule>();
  for (const r of current.rules) mergedMap.set(r.id, r);
  mergedMap.set(clean.id, clean);
  const allRules = Array.from(mergedMap.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  const payload = {
    updatedAt: nowIso,
    totalRules: allRules.length,
    rules: allRules,
  };
  mirrorJsonToLocalAndPublic('data/search_learning_rules.json', `${JSON.stringify(payload, null, 2)}\n`);

  if (!options?.skipGitHubSync) {
    githubSync = await commitJsonFileToGitHub(
      'data/search_learning_rules.json',
      payload,
      `Update data/search_learning_rules.json (${allRules.length} rules)`
    );
  }

  return { rule: clean, totalRules: allRules.length, githubSync };
}

export async function deleteSearchLearningRuleFromTursoAndGitHub(
  ruleId: string,
  options?: { skipGitHubSync?: boolean }
): Promise<{ deleted: boolean; totalRules: number; githubSync?: GitHubSyncResult }> {
  const cleanId = clampStr(String(ruleId || '').trim(), 120);
  if (!cleanId) {
    const cur = await readSearchLearningRulesFromTurso();
    return { deleted: false, totalRules: cur.rules.length };
  }

  if (isTursoConfigured()) {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `DELETE FROM search_learning_rules WHERE id = ?`,
      args: [cleanId],
    });
  }

  const current = await readSearchLearningRulesFromTurso();
  const nextRules = current.rules.filter(r => r.id !== cleanId);
  const payload = {
    updatedAt: new Date().toISOString(),
    totalRules: nextRules.length,
    rules: nextRules,
  };
  mirrorJsonToLocalAndPublic('data/search_learning_rules.json', `${JSON.stringify(payload, null, 2)}\n`);

  let githubSync: GitHubSyncResult | undefined;
  if (!options?.skipGitHubSync) {
    githubSync = await commitJsonFileToGitHub(
      'data/search_learning_rules.json',
      payload,
      `Remove learning rule ${cleanId} (${nextRules.length} remaining)`
    );
  }

  return { deleted: true, totalRules: nextRules.length, githubSync };
}

function sanitizeQaLogInput(raw: Partial<PersistedSearchQaLog>): PersistedSearchQaLog | null {
  const query = clampStr(String(raw?.query || '').trim(), 400);
  if (!query) return null;

  const id = clampStr(String(raw?.id || '').trim() || `qa_${Date.now().toString(36)}`, 120);
  const sourceRaw = String(raw?.source || 'quickfinder').trim();
  const source: PersistedSearchQaLog['source'] =
    sourceRaw === 'voice' ||
    sourceRaw === 'quickfinder' ||
    sourceRaw === 'folder' ||
    sourceRaw === 'card' ||
    sourceRaw === 'benchmark'
      ? sourceRaw
      : 'quickfinder';

  const statusRaw = String(raw?.status || 'fair').trim();
  const status: PersistedSearchQaLog['status'] =
    statusRaw === 'good' || statusRaw === 'fair' || statusRaw === 'weak' || statusRaw === 'failed'
      ? statusRaw
      : 'fair';

  const ratingRaw = raw?.userRating;
  const userRating: PersistedSearchQaLog['userRating'] =
    ratingRaw === 'good' || ratingRaw === 'bad' ? ratingRaw : null;

  const autoScore = Math.max(0, Math.min(100, Math.round(Number(raw?.autoScore ?? 0) || 0)));
  const itemCount = Math.max(0, Math.min(500, Math.round(Number(raw?.itemCount ?? 0) || 0)));

  const unmappedRomanTokens = Array.isArray(raw?.unmappedRomanTokens)
    ? raw.unmappedRomanTokens.map(t => clampStr(String(t || ''), 60)).filter(Boolean).slice(0, 12)
    : [];

  let correction: PersistedSearchQaLog['correction'] = undefined;
  if (raw?.correction && typeof raw.correction === 'object') {
    correction = {
      expectedPdfPath: raw.correction.expectedPdfPath
        ? clampStr(String(raw.correction.expectedPdfPath), 500)
        : undefined,
      expectedPdfName: raw.correction.expectedPdfName
        ? clampStr(String(raw.correction.expectedPdfName), 300)
        : undefined,
      expectedSection: raw.correction.expectedSection
        ? clampStr(String(raw.correction.expectedSection), 80)
        : undefined,
      note: raw.correction.note ? clampStr(String(raw.correction.note), 300) : undefined,
      addedSynonyms: Array.isArray(raw.correction.addedSynonyms)
        ? raw.correction.addedSynonyms
            .map(s => ({
              roman: clampStr(String(s?.roman || '').trim().toLowerCase(), 80),
              deva: clampStr(String(s?.deva || '').trim(), 80),
            }))
            .filter(s => s.roman && s.deva)
            .slice(0, 8)
        : undefined,
    };
  }

  return {
    id,
    timestamp: clampStr(String(raw?.timestamp || new Date().toISOString()), 64),
    source,
    query,
    normalizedQuery: clampStr(String(raw?.normalizedQuery || ''), 400),
    scopeBadge: clampStr(String(raw?.scopeBadge || 'सबै PDF'), 160),
    matchedPdfPath: raw?.matchedPdfPath ? clampStr(String(raw.matchedPdfPath), 500) : undefined,
    matchedPdfName: raw?.matchedPdfName ? clampStr(String(raw.matchedPdfName), 300) : undefined,
    matchedSection: raw?.matchedSection ? clampStr(String(raw.matchedSection), 200) : undefined,
    matchedUpdafa: raw?.matchedUpdafa ? clampStr(String(raw.matchedUpdafa), 120) : undefined,
    itemCount,
    autoScore,
    status,
    diagnosticNe: clampStr(String(raw?.diagnosticNe || ''), 400),
    unmappedRomanTokens,
    userRating,
    correction,
    improvedAfterFix: Boolean(raw?.improvedAfterFix),
  };
}

export async function recordSearchQaLogToTurso(
  rawLog: Partial<PersistedSearchQaLog>
): Promise<{ saved: boolean; id?: string }> {
  const clean = sanitizeQaLogInput(rawLog);
  if (!clean) return { saved: false };
  if (!isTursoConfigured()) return { saved: false, id: clean.id };

  const client = await ensureTursoSchema();
  await client.execute({
    sql: `INSERT INTO search_qa_logs (
            id, timestamp, source, query, normalized_query, scope_badge,
            matched_pdf_path, matched_pdf_name, matched_section, matched_updafa,
            item_count, auto_score, status, diagnostic_ne, unmapped_roman_json,
            user_rating, correction_json, improved_after_fix
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            timestamp = excluded.timestamp,
            auto_score = excluded.auto_score,
            status = excluded.status,
            diagnostic_ne = excluded.diagnostic_ne,
            user_rating = CASE WHEN excluded.user_rating != '' THEN excluded.user_rating ELSE search_qa_logs.user_rating END,
            correction_json = CASE WHEN excluded.correction_json != '' THEN excluded.correction_json ELSE search_qa_logs.correction_json END,
            improved_after_fix = MAX(search_qa_logs.improved_after_fix, excluded.improved_after_fix)`,
    args: [
      clean.id,
      clean.timestamp,
      clean.source,
      clean.query,
      clean.normalizedQuery,
      clean.scopeBadge,
      clean.matchedPdfPath || '',
      clean.matchedPdfName || '',
      clean.matchedSection || '',
      clean.matchedUpdafa || '',
      clean.itemCount,
      clean.autoScore,
      clean.status,
      clean.diagnosticNe,
      JSON.stringify(clean.unmappedRomanTokens || []),
      clean.userRating || '',
      clean.correction ? JSON.stringify(clean.correction) : '',
      clean.improvedAfterFix ? 1 : 0,
    ],
  });

  // Trim logs beyond newest 500 rows to prevent unbounded growth
  try {
    await client.execute(
      `DELETE FROM search_qa_logs WHERE id NOT IN (SELECT id FROM search_qa_logs ORDER BY timestamp DESC LIMIT 500)`
    );
  } catch {
    // non-fatal cleanup
  }

  return { saved: true, id: clean.id };
}

export async function readSearchQaLogsFromTurso(limit = 200): Promise<PersistedSearchQaLog[]> {
  if (!isTursoConfigured()) return [];
  const safeLimit = Math.max(10, Math.min(500, Math.round(Number(limit) || 200)));
  const rows = await runTursoRead(async client => {
    const rs = await client.execute({
      sql: `SELECT id, timestamp, source, query, normalized_query, scope_badge,
                   matched_pdf_path, matched_pdf_name, matched_section, matched_updafa,
                   item_count, auto_score, status, diagnostic_ne, unmapped_roman_json,
                   user_rating, correction_json, improved_after_fix
            FROM search_qa_logs
            ORDER BY timestamp DESC
            LIMIT ?`,
      args: [safeLimit],
    });
    return rs.rows;
  });

  const logs: PersistedSearchQaLog[] = [];
  for (const r of rows) {
    let unmappedRomanTokens: string[] = [];
    try {
      const parsed = JSON.parse(String(r.unmapped_roman_json || '[]'));
      if (Array.isArray(parsed)) unmappedRomanTokens = parsed.map(x => String(x || '')).filter(Boolean);
    } catch {
      unmappedRomanTokens = [];
    }
    let correction: PersistedSearchQaLog['correction'] = undefined;
    try {
      if (String(r.correction_json || '').trim()) {
        correction = JSON.parse(String(r.correction_json));
      }
    } catch {
      correction = undefined;
    }
    const ratingStr = String(r.user_rating || '').trim();
    const clean = sanitizeQaLogInput({
      id: String(r.id || ''),
      timestamp: String(r.timestamp || ''),
      source: String(r.source || 'quickfinder') as PersistedSearchQaLog['source'],
      query: String(r.query || ''),
      normalizedQuery: String(r.normalized_query || ''),
      scopeBadge: String(r.scope_badge || ''),
      matchedPdfPath: String(r.matched_pdf_path || '') || undefined,
      matchedPdfName: String(r.matched_pdf_name || '') || undefined,
      matchedSection: String(r.matched_section || '') || undefined,
      matchedUpdafa: String(r.matched_updafa || '') || undefined,
      itemCount: Number(r.item_count ?? 0),
      autoScore: Number(r.auto_score ?? 0),
      status: String(r.status || 'fair') as PersistedSearchQaLog['status'],
      diagnosticNe: String(r.diagnostic_ne || ''),
      unmappedRomanTokens,
      userRating: ratingStr === 'good' || ratingStr === 'bad' ? ratingStr : null,
      correction,
      improvedAfterFix: Number(r.improved_after_fix ?? 0) === 1,
    });
    if (clean) logs.push(clean);
  }
  return logs;
}


