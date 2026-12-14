import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  deleteSearchLearningRuleFromTursoAndGitHub,
  ensureTursoSchema,
  getOwnerConfig,
  isTursoConfigured,
  readSearchLearningRulesFromTurso,
  readSearchQaLogsFromTurso,
  recordSearchQaLogToTurso,
  syncSearchLearningRulesToGitHub,
  upsertSearchLearningRuleToTursoAndGitHub,
  verifyFirebaseTokenAndResolveRole,
} from '../src/services/tursoGitHubStore.js';

function readJsonSafe(filePath: string): any | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function fileMd5Short(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return crypto.createHash('md5').update(fs.readFileSync(filePath)).digest('hex').slice(0, 10);
  } catch {
    return null;
  }
}

function stripQuotes(v: unknown): string {
  const s = String(v || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  const method = String(req?.method || 'GET').toUpperCase();

  // Public shared active learning rules read (safe, non-PII)
  if (method === 'GET' && String(req?.query?.mode || '').trim() === 'qa-rules') {
    try {
      const data = await readSearchLearningRulesFromTurso();
      return res.status(200).json({
        success: true,
        tursoConfigured: data.tursoConfigured,
        totalRules: data.rules.length,
        rules: data.rules,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'सुधार नियम लोड गर्न सकिएन।',
      });
    }
  }

  // Admin QA logs + rules dashboard read
  if (method === 'GET' && String(req?.query?.mode || '').trim() === 'qa-admin') {
    let verified;
    try {
      verified = await verifyFirebaseTokenAndResolveRole(req?.headers?.authorization);
    } catch (err: any) {
      return res.status(401).json({
        success: false,
        error: err?.message || 'प्रमाणीकरण आवश्यक छ।',
      });
    }
    if (!verified.isAdminOrOwner) {
      return res.status(403).json({
        success: false,
        error: 'Search Quality Lab पहुँच अनुमति Owner वा Admin लाई मात्र छ।',
      });
    }
    try {
      const [rulesRes, logs] = await Promise.all([
        readSearchLearningRulesFromTurso(),
        readSearchQaLogsFromTurso(250),
      ]);
      return res.status(200).json({
        success: true,
        tursoConfigured: rulesRes.tursoConfigured,
        rules: rulesRes.rules,
        logs,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'QA विवरण लोड गर्न सकिएन।',
      });
    }
  }

  // POST endpoints for logging search quality, user feedback, and Admin learning rule CRUD
  if (method === 'POST') {
    const body = (req?.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
    const action = String(body.action || '').trim();

    if (action === 'log-qa' || action === 'submit-feedback') {
      try {
        const logEntry = body.log || body.entry;
        const saved = await recordSearchQaLogToTurso(logEntry || {});
        let promotedCount = 0;

        // Only verified Admin/Owner may auto-promote shared learning rules directly to Turso + GitHub
        if (
          Array.isArray(body.promoteRules) &&
          body.promoteRules.length > 0 &&
          req?.headers?.authorization
        ) {
          try {
            const verified = await verifyFirebaseTokenAndResolveRole(req.headers.authorization);
            if (verified.isAdminOrOwner) {
              for (let i = 0; i < body.promoteRules.length; i++) {
                const isLast = i === body.promoteRules.length - 1;
                const upRes = await upsertSearchLearningRuleToTursoAndGitHub(body.promoteRules[i], {
                  skipGitHubSync: !isLast,
                });
                if (upRes.rule) promotedCount++;
              }
            }
          } catch {
            // Non-admin feedback still safely saves the QA log locally & in Turso for Admin review
          }
        }

        return res.status(200).json({
          success: true,
          saved: saved.saved,
          id: saved.id,
          promotedCount,
        });
      } catch (err: any) {
        return res.status(400).json({
          success: false,
          error: err?.message || 'प्रतिक्रिया सुरक्षित गर्न सकिएन।',
        });
      }
    }

    if (
      action === 'upsert-rule' ||
      action === 'delete-rule' ||
      action === 'sync-rules-github'
    ) {
      let verified;
      try {
        verified = await verifyFirebaseTokenAndResolveRole(req?.headers?.authorization);
      } catch (err: any) {
        return res.status(401).json({
          success: false,
          error: err?.message || 'प्रमाणीकरण आवश्यक छ।',
        });
      }
      if (!verified.isAdminOrOwner) {
        return res.status(403).json({
          success: false,
          error: 'सुधार नियम परिमार्जन गर्ने अनुमति Owner वा Admin लाई मात्र छ।',
        });
      }

      try {
        if (action === 'upsert-rule') {
          const result = await upsertSearchLearningRuleToTursoAndGitHub(body.rule || {});
          return res.status(200).json({ success: true, ...result });
        }
        if (action === 'delete-rule') {
          const result = await deleteSearchLearningRuleFromTursoAndGitHub(String(body.ruleId || ''));
          return res.status(200).json({ success: true, ...result });
        }
        const githubSync = await syncSearchLearningRulesToGitHub(
          body.commitMessage ? String(body.commitMessage) : undefined
        );
        return res.status(200).json({ success: true, githubSync });
      } catch (err: any) {
        return res.status(500).json({
          success: false,
          error: err?.message || 'सुधार नियम प्रक्रिया असफल भयो।',
        });
      }
    }

    return res.status(400).json({ success: false, error: 'अमान्य action।' });
  }

  if (method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  let verified;
  try {
    verified = await verifyFirebaseTokenAndResolveRole(req?.headers?.authorization);
  } catch (err: any) {
    return res.status(401).json({
      success: false,
      error: err?.message || 'प्रमाणीकरण आवश्यक छ।',
    });
  }

  if (!verified.isAdminOrOwner) {
    return res.status(403).json({
      success: false,
      error: '3-Way सिंक समानता जाँच गर्ने अनुमति Owner वा Admin लाई मात्र छ।',
    });
  }

  const root = process.cwd();
  const dataDir = path.join(root, 'data');
  const pubDataDir = path.join(root, 'public', 'data');

  const manifest = readJsonSafe(path.join(pubDataDir, 'summary-shards', 'manifest.json'));
  const cleanupReport = readJsonSafe(path.join(pubDataDir, 'cleanup-report.json'));
  const dataSumHash = fileMd5Short(path.join(dataDir, 'summaries.json'));
  const pubSumHash = fileMd5Short(path.join(pubDataDir, 'summaries.json'));
  const dataPdfHash = fileMd5Short(path.join(dataDir, 'pdfs.json'));
  const pubPdfHash = fileMd5Short(path.join(pubDataDir, 'pdfs.json'));
  const sabdakoshLocal = fs.existsSync(path.join(pubDataDir, 'sabdakosh.json'));
  const pdfVoiceIndexLocal = fs.existsSync(path.join(pubDataDir, 'pdf_voice_index.json'));
  const pdfsJson = readJsonSafe(path.join(pubDataDir, 'pdfs.json'));

  const localStatus = {
    configured: Boolean(manifest || pubSumHash),
    dafaSummaries: Number(manifest?.totalDafa ?? 0),
    pdfSummaries: Number(manifest?.totalPdf ?? 0),
    pdfMetadata: Number(manifest?.totalMeta ?? 0),
    catalogPdfs: Array.isArray(pdfsJson?.pdfs) ? pdfsJson.pdfs.length : 0,
    shardCount: Number(manifest?.shardCount ?? 0),
    contentHash: String(manifest?.contentHash || pubSumHash || ''),
    updatedAt: String(manifest?.updatedAt || ''),
    dataAndPublicIdentical:
      Boolean(dataSumHash && pubSumHash && dataSumHash === pubSumHash) &&
      (!dataPdfHash || dataPdfHash === pubPdfHash),
    sabdakoshLocalPresent: sabdakoshLocal,
    pdfVoiceIndexPresent: pdfVoiceIndexLocal,
  };

  // Turso live count check (never fails the entire endpoint if unset or offline)
  const tursoConfigured = isTursoConfigured();
  const tursoStatus: Record<string, any> = {
    configured: tursoConfigured,
    reachable: false,
    dafaSummaries: null,
    pdfSummaries: null,
    pdfMetadata: null,
    admins: null,
    sabdakoshEntries: null,
    error: null,
  };

  if (tursoConfigured) {
    try {
      const client = await ensureTursoSchema();
      const safeCount = async (table: string): Promise<number | null> => {
        try {
          const rs = await client.execute(`SELECT COUNT(*) AS cnt FROM ${table}`);
          return Number(rs.rows?.[0]?.cnt ?? 0);
        } catch {
          return null;
        }
      };
      const [dafa, pdf, meta, admins, sabda] = await Promise.all([
        safeCount('dafa_summaries'),
        safeCount('pdf_summaries'),
        safeCount('pdf_metadata'),
        safeCount('admins'),
        safeCount('sabdakosh_entries'),
      ]);
      tursoStatus.reachable = true;
      tursoStatus.dafaSummaries = dafa;
      tursoStatus.pdfSummaries = pdf;
      tursoStatus.pdfMetadata = meta;
      tursoStatus.admins = admins;
      tursoStatus.sabdakoshEntries = sabda;
    } catch (err: any) {
      tursoStatus.error = String(err?.message || 'Turso जडान असफल भयो।').slice(0, 180);
    }
  } else {
    tursoStatus.error = 'TURSO_DATABASE_URL वा TURSO_AUTH_TOKEN सेट गरिएको छैन।';
  }

  // GitHub remote manifest check (uses GITHUB_TOKEN if configured; read-only)
  const ghRepo = stripQuotes(process.env.GITHUB_REPO || 'sushilpandeysp2026-git/Dafa');
  const ghBranch = stripQuotes(process.env.GITHUB_BRANCH || 'main');
  const ghToken = stripQuotes(process.env.GITHUB_TOKEN || '');
  const githubStatus: Record<string, any> = {
    configured: Boolean(ghToken),
    repo: ghRepo,
    branch: ghBranch,
    reachable: false,
    hasShardsManifest: false,
    dafaSummaries: null,
    pdfSummaries: null,
    contentHash: null,
    updatedAt: null,
    error: null,
  };

  try {
    const rawHeaders: Record<string, string> = {
      Accept: 'application/vnd.github.raw+json',
      'User-Agent': 'nepal-legal-portal-parity-check',
    };
    if (ghToken) {
      rawHeaders.Authorization = `Bearer ${ghToken}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const manifestUrl = `https://api.github.com/repos/${ghRepo}/contents/data/summary-shards/manifest.json?ref=${encodeURIComponent(ghBranch)}`;
      const mRes = await fetch(manifestUrl, { headers: rawHeaders, signal: controller.signal });
      if (mRes.ok) {
        const remoteManifest = (await mRes.json()) as any;
        githubStatus.reachable = true;
        githubStatus.hasShardsManifest = true;
        githubStatus.dafaSummaries = Number(remoteManifest?.totalDafa ?? 0);
        githubStatus.pdfSummaries = Number(remoteManifest?.totalPdf ?? 0);
        githubStatus.contentHash = String(remoteManifest?.contentHash || '');
        githubStatus.updatedAt = String(remoteManifest?.updatedAt || '');
      } else {
        const metaUrl = `https://api.github.com/repos/${ghRepo}/contents/data/summaries.json?ref=${encodeURIComponent(ghBranch)}`;
        const headRes = await fetch(metaUrl, {
          method: 'HEAD',
          headers: rawHeaders,
          signal: controller.signal,
        });
        githubStatus.reachable = headRes.ok;
        githubStatus.hasShardsManifest = false;
        if (!headRes.ok) {
          githubStatus.error =
            headRes.status === 404
              ? 'रिमोट रिपोमा फाइल भेटिएन वा रिपो private छ (GITHUB_TOKEN आवश्यक)।'
              : `GitHub प्रतिक्रिया HTTP ${headRes.status}`;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    githubStatus.error = ghToken
      ? 'GitHub सँग जडान समय सकियो।'
      : 'GITHUB_TOKEN सेट गरिएको छैन (सार्वजनिक पहुँच अनुपलब्ध)।';
  }

  const ownerCfg = getOwnerConfig();
  const inSyncLocalTurso =
    tursoStatus.reachable &&
    tursoStatus.dafaSummaries === localStatus.dafaSummaries &&
    tursoStatus.pdfSummaries === localStatus.pdfSummaries;
  const inSyncLocalGithub =
    githubStatus.reachable &&
    githubStatus.hasShardsManifest &&
    githubStatus.contentHash === localStatus.contentHash;

  return res.status(200).json({
    success: true,
    checkedAt: new Date().toISOString(),
    local: localStatus,
    turso: tursoStatus,
    github: githubStatus,
    parity: {
      dataAndPublicMatch: localStatus.dataAndPublicIdentical,
      localAndTursoMatch: tursoStatus.reachable ? inSyncLocalTurso : null,
      localAndGithubMatch: githubStatus.reachable ? inSyncLocalGithub : null,
    },
    cleanupReport: cleanupReport
      ? {
          before: cleanupReport.before,
          after: cleanupReport.after,
          actions: cleanupReport.actions,
          contentHash: cleanupReport.contentHash,
        }
      : null,
    ownerEmailsConfigured: ownerCfg.ownerEmails,
    ownerSource: ownerCfg.ownerSource,
  });
}
