import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  getAppKvStateFromTurso,
  isTursoConfigured,
  setAppKvStateInTurso,
} from './tursoGitHubStore.js';
import type {
  OfficialAgencyId,
  OfficialAgencyMonitorStatus,
  OfficialPdfLinkItem,
  OfficialQuickLink,
  OfficialSourcesMonitorResponse,
} from '../types.js';

const SERVICE_DIR =
  typeof import.meta.dirname === 'string' && import.meta.dirname
    ? import.meta.dirname
    : typeof import.meta.url === 'string' && import.meta.url
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd();
const PROJECT_ROOT = path.resolve(SERVICE_DIR, '../..');
const WATCH_DIR = path.resolve(PROJECT_ROOT, 'submissions_pending');
const WATCH_STATE_FILE = path.resolve(WATCH_DIR, 'official_pdf_watch.json');

interface OfficialAgencyConfig {
  agencyId: OfficialAgencyId;
  agencyName: string;
  subtitle: string;
  portalUrl: string;
  scanUrl: string;
  quickLinks: OfficialQuickLink[];
}

const OFFICIAL_AGENCIES: OfficialAgencyConfig[] = [
  {
    agencyId: 'lawcommission',
    agencyName: 'नेपाल कानून आयोग',
    subtitle: 'Nepal Law Commission · ऐन, अध्यादेश तथा संशोधन संग्रह',
    portalUrl: 'https://lawcommission.gov.np/',
    scanUrl: 'https://lawcommission.gov.np/',
    quickLinks: [
      { label: 'मुख्य पोर्टल', url: 'https://lawcommission.gov.np/' },
      { label: 'ऐन संग्रह खण्ड', url: 'https://lawcommission.gov.np/pages/list-volume-act' },
      {
        label: 'अकारादि क्रम ऐन',
        url: 'https://lawcommission.gov.np/pages/alphabetical-index-of-acts/',
      },
    ],
  },
  {
    agencyId: 'mudran',
    agencyName: 'मुद्रण विभाग (नेपाल राजपत्र)',
    subtitle: 'Department of Printing · नेपाल राजपत्र तथा प्रकाशन',
    portalUrl: 'https://dop.gov.np/',
    scanUrl: 'https://dop.gov.np/',
    quickLinks: [
      { label: 'मुद्रण विभाग पोर्टल', url: 'https://dop.gov.np/' },
      { label: 'नेपाल राजपत्र', url: 'http://rajpatra.dop.gov.np/' },
      {
        label: 'राजपत्र संग्रह सूची',
        url: 'https://dop.gov.np/pages/nepal-gazette-collection-main-table-of-contents-book',
      },
    ],
  },
  {
    agencyId: 'supremecourt',
    agencyName: 'सर्वोच्च अदालत नेपाल',
    subtitle: 'Supreme Court of Nepal · नजिर, बुलेटिन र सूचना',
    portalUrl: 'https://supremecourt.gov.np/web/',
    scanUrl: 'https://supremecourt.gov.np/web/',
    quickLinks: [
      { label: 'सर्वोच्च अदालत पोर्टल', url: 'https://supremecourt.gov.np/web/' },
      { label: 'नेपाल कानून पत्रिका (NKP)', url: 'https://nkp.gov.np/' },
      { label: 'सर्वोच्च बुलेटिन', url: 'https://supremecourt.gov.np/web/bulletin' },
    ],
  },
];

// Explicit allowlist of official Nepal government hosts for extracted links & direct repo imports
export const ALLOWED_OFFICIAL_LINK_HOSTS = new Set<string>([
  'lawcommission.gov.np',
  'www.lawcommission.gov.np',
  'dop.gov.np',
  'www.dop.gov.np',
  'rajpatra.dop.gov.np',
  'supremecourt.gov.np',
  'www.supremecourt.gov.np',
  'nkp.gov.np',
  'www.nkp.gov.np',
  'giwmscdnone.gov.np',
]);

interface WatchState {
  acknowledgedUrls: string[];
  firstSeenByUrl: Record<string, string>;
  lastCheckedAtIso: string;
}

function ensureWatchDir() {
  if (!fs.existsSync(WATCH_DIR)) {
    fs.mkdirSync(WATCH_DIR, { recursive: true });
  }
}

async function readWatchState(): Promise<WatchState> {
  if (isTursoConfigured()) {
    const tursoVal = await getAppKvStateFromTurso<Partial<WatchState>>('official_sources_seen');
    if (tursoVal) {
      return {
        acknowledgedUrls: Array.isArray(tursoVal.acknowledgedUrls) ? tursoVal.acknowledgedUrls : [],
        firstSeenByUrl:
          tursoVal.firstSeenByUrl && typeof tursoVal.firstSeenByUrl === 'object'
            ? tursoVal.firstSeenByUrl
            : {},
        lastCheckedAtIso: String(tursoVal.lastCheckedAtIso || ''),
      };
    }
  }
  try {
    ensureWatchDir();
    const resolved = path.resolve(WATCH_STATE_FILE);
    if (!resolved.startsWith(WATCH_DIR + path.sep)) {
      return { acknowledgedUrls: [], firstSeenByUrl: {}, lastCheckedAtIso: '' };
    }
    if (!fs.existsSync(resolved)) {
      return { acknowledgedUrls: [], firstSeenByUrl: {}, lastCheckedAtIso: '' };
    }
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    return {
      acknowledgedUrls: Array.isArray(parsed?.acknowledgedUrls) ? parsed.acknowledgedUrls : [],
      firstSeenByUrl:
        parsed?.firstSeenByUrl && typeof parsed.firstSeenByUrl === 'object'
          ? parsed.firstSeenByUrl
          : {},
      lastCheckedAtIso: String(parsed?.lastCheckedAtIso || ''),
    };
  } catch {
    return { acknowledgedUrls: [], firstSeenByUrl: {}, lastCheckedAtIso: '' };
  }
}

async function writeWatchState(state: WatchState): Promise<void> {
  const trimmedFirstSeen: Record<string, string> = {};
  const entries = Object.entries(state.firstSeenByUrl).slice(-400);
  for (const [k, v] of entries) {
    trimmedFirstSeen[k] = v;
  }
  const safeState: WatchState = {
    acknowledgedUrls: Array.from(new Set(state.acknowledgedUrls)).slice(-400),
    firstSeenByUrl: trimmedFirstSeen,
    lastCheckedAtIso: state.lastCheckedAtIso,
  };
  if (isTursoConfigured()) {
    await setAppKvStateInTurso('official_sources_seen', safeState).catch(() => null);
  }
  try {
    ensureWatchDir();
    const resolved = path.resolve(WATCH_STATE_FILE);
    if (resolved.startsWith(WATCH_DIR + path.sep)) {
      fs.writeFileSync(resolved, JSON.stringify(safeState, null, 2), 'utf8');
    }
  } catch {
    // Ignore read-only fs errors in serverless environments
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function cleanPlainText(rawHtmlText: string): string {
  return decodeHtmlEntities(rawHtmlText.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeOfficialPdfUrl(rawHref: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(rawHref.trim(), baseUrl);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') {
      return null;
    }
    const host = resolved.hostname.toLowerCase();
    if (!ALLOWED_OFFICIAL_LINK_HOSTS.has(host)) {
      return null;
    }
    // Strip path traversal dots normalized by URL constructor
    return resolved.toString();
  } catch {
    return null;
  }
}

function deriveTitleFromUrl(pdfUrl: string): string {
  try {
    const u = new URL(pdfUrl);
    const last = decodeURIComponent(u.pathname.split('/').pop() || '');
    return last.replace(/[_]+/g, ' ').replace(/\.pdf$/i, '').trim() || 'आधिकारिक PDF दस्तावेज';
  } catch {
    return 'आधिकारिक PDF दस्तावेज';
  }
}

function scorePdfRelevance(title: string, url: string): number {
  let score = 0;
  const combined = `${title} ${url}`.toLowerCase();
  if (combined.includes('pdf_upload') || combined.includes('/court/public/media/')) score += 4;
  if (
    /ऐन|अध्यादेश|नियम|नियमावली|संशोधन|संसोधन|राजपत्र|निर्देशिका|संहिता|सूचना|भूमि|जग्गा|मालपोत|नापजाँच|बिमोचन|आदेश/.test(
      combined
    )
  ) {
    score += 5;
  }
  if (/२०८|208|2026|2025/.test(combined)) score += 3;
  if (/charter|achar_sanhita|employee|feedback/.test(combined)) score -= 4;
  return score;
}

function extractPdfLinksFromHtml(
  html: string,
  agency: OfficialAgencyConfig,
  nowIso: string,
  state: WatchState
): OfficialPdfLinkItem[] {
  const anchorRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const seenUrl = new Set<string>();
  const collected: { item: OfficialPdfLinkItem; score: number }[] = [];
  const ackSet = new Set(state.acknowledgedUrls);

  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[1] || '';
    if (!/\.pdf(\?|#|$)/i.test(rawHref)) continue;

    const cleanUrl = sanitizeOfficialPdfUrl(rawHref, agency.scanUrl);
    if (!cleanUrl || seenUrl.has(cleanUrl)) continue;
    seenUrl.add(cleanUrl);

    let title = cleanPlainText(match[2] || '');
    if (!title || /^(download|view|click here|pdf|here|हेर्नुहोस्|डाउनलोड)$/i.test(title)) {
      title = deriveTitleFromUrl(cleanUrl);
    }
    if (title.length > 180) {
      title = title.slice(0, 177) + '...';
    }

    if (!state.firstSeenByUrl[cleanUrl]) {
      state.firstSeenByUrl[cleanUrl] = nowIso;
    }

    const id = crypto
      .createHash('sha1')
      .update(`${agency.agencyId}:${cleanUrl}`)
      .digest('hex')
      .slice(0, 14);

    const item: OfficialPdfLinkItem = {
      id,
      agencyId: agency.agencyId,
      agencyName: agency.agencyName,
      title,
      url: cleanUrl,
      isNew: !ackSet.has(cleanUrl),
      firstSeenAt: state.firstSeenByUrl[cleanUrl],
    };

    collected.push({ item, score: scorePdfRelevance(title, cleanUrl) });
  }

  collected.sort((a, b) => {
    if (a.item.isNew !== b.item.isNew) return a.item.isNew ? -1 : 1;
    return b.score - a.score;
  });

  return collected.slice(0, 10).map(x => x.item);
}

async function fetchFixedAgencyHtml(scanUrl: string): Promise<{ ok: boolean; html: string; note: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  try {
    const res = await fetch(scanUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NepalLegalPortalMonitor/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) {
      return { ok: false, html: '', note: `HTTP ${res.status} प्रतिक्रिया` };
    }
    // Cap response text read to 1.5MB for safety
    const text = (await res.text()).slice(0, 1_500_000);
    return { ok: true, html: text, note: 'सक्रिय रूपमा जाँचियो' };
  } catch (err: any) {
    const msg =
      err?.name === 'AbortError'
        ? 'पोर्टल जवाफ समय सकियो (Timeout)'
        : 'अस्थायी रूपमा पहुँच उपलब्ध भएन';
    return { ok: false, html: '', note: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkOfficialNepalLegalSources(): Promise<OfficialSourcesMonitorResponse> {
  const state = await readWatchState();
  const nowIso = new Date().toISOString();

  const agencies = await Promise.all(
    OFFICIAL_AGENCIES.map(async (agency): Promise<OfficialAgencyMonitorStatus> => {
      const fetched = await fetchFixedAgencyHtml(agency.scanUrl);
      const pdfs = fetched.ok
        ? extractPdfLinksFromHtml(fetched.html, agency, nowIso, state)
        : [];
      const newCount = pdfs.filter(p => p.isNew).length;

      return {
        agencyId: agency.agencyId,
        agencyName: agency.agencyName,
        subtitle: agency.subtitle,
        portalUrl: agency.portalUrl,
        quickLinks: agency.quickLinks,
        reachable: fetched.ok,
        statusNote: fetched.ok
          ? pdfs.length > 0
            ? `${pdfs.length} PDF लिंक फेला पर्‍यो`
            : 'सक्रिय (प्रत्यक्ष PDF लिंक भेटिएन)'
          : fetched.note,
        pdfs,
        newCount,
      };
    })
  );

  state.lastCheckedAtIso = nowIso;
  await writeWatchState(state);

  const totalNewOfficialPdfs = agencies.reduce((sum, a) => sum + a.newCount, 0);

  return {
    checkedAtIso: nowIso,
    totalNewOfficialPdfs,
    agencies,
  };
}

export async function markOfficialSourcesSeen(urlsToMark?: string[]): Promise<{
  acknowledgedCount: number;
}> {
  const state = await readWatchState();
  const targets =
    Array.isArray(urlsToMark) && urlsToMark.length > 0
      ? urlsToMark.map(u => String(u).trim()).filter(Boolean)
      : Object.keys(state.firstSeenByUrl);

  const merged = new Set(state.acknowledgedUrls);
  for (const u of targets) {
    merged.add(u);
  }
  state.acknowledgedUrls = Array.from(merged);
  await writeWatchState(state);

  return { acknowledgedCount: state.acknowledgedUrls.length };
}
