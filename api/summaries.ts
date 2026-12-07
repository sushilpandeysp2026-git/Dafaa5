import {
  deleteSummaryOrMetadataFromTursoAndGitHub,
  readAllSummariesFromTurso,
  upsertSummariesAndMetadataToTursoAndGitHub,
  verifyFirebaseTokenAndResolveRole,
} from '../src/services/tursoGitHubStore.js';

async function readJsonBodySafe(req: any): Promise<Record<string, any>> {
  if (req?.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, any>;
  }
  if (typeof req?.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 12 * 1024 * 1024) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function resolveAuthStatusCode(msg: string): number {
  if (
    msg.includes('Sign-In') ||
    msg.includes('टोकन') ||
    msg.includes('प्रमाणीकरण') ||
    msg.includes('प्रमाणित')
  ) {
    return 401;
  }
  return 400;
}

export default async function handler(req: any, res: any) {
  const method = String(req?.method || 'GET').toUpperCase();

  try {
    if (method === 'GET') {
      const rawType = String(req?.query?.type || 'all').trim();
      const type: 'all' | 'pdf' | 'dafa' | 'metadata' =
        rawType === 'pdf' || rawType === 'dafa' || rawType === 'metadata' ? rawType : 'all';
      const docId = req?.query?.docId ? String(req.query.docId) : undefined;
      const pdfPath = req?.query?.pdfPath ? String(req.query.pdfPath) : undefined;
      const fresh = String(req?.query?.fresh || '') === '1';

      if (fresh) {
        res.setHeader('Cache-Control', 'no-store');
      } else {
        res.setHeader(
          'Cache-Control',
          'public, max-age=60, s-maxage=120, stale-while-revalidate=300'
        );
      }

      const data = await readAllSummariesFromTurso({ type, docId, pdfPath });
      return res.status(200).json({
        success: true,
        ...data,
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
    const caller = await verifyFirebaseTokenAndResolveRole(
      typeof authHeader === 'string' ? authHeader : undefined
    );

    if (method === 'POST' || method === 'PUT') {
      if (!caller.isAdminOrOwner) {
        return res.status(403).json({
          success: false,
          error: 'सारांश वा PDF विवरण सेभ/अपडेट गर्ने अनुमति Owner वा Admin लाई मात्र छ।',
        });
      }

      const body = await readJsonBodySafe(req);
      const pdfSummaries = Array.isArray(body?.pdfSummaries)
        ? body.pdfSummaries.slice(0, 500)
        : body?.pdfSummary
          ? [body.pdfSummary]
          : [];
      const dafaSummaries = Array.isArray(body?.dafaSummaries)
        ? body.dafaSummaries.slice(0, 1500)
        : [];
      const pdfMetadata = Array.isArray(body?.pdfMetadata)
        ? body.pdfMetadata.slice(0, 500)
        : [];
      const skipGitHubSync = Boolean(body?.skipGitHubSync);
      const commitMessage = body?.commitMessage ? String(body.commitMessage).slice(0, 200) : undefined;

      const result = await upsertSummariesAndMetadataToTursoAndGitHub({
        actorUid: caller.uid,
        pdfSummaries,
        dafaSummaries,
        pdfMetadata,
        skipGitHubSync,
        commitMessage,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    }

    if (method === 'DELETE') {
      if (!caller.isOwner) {
        return res.status(403).json({
          success: false,
          error: 'सारांश वा PDF डिलिट गर्ने अधिकार स्थायी Owner लाई मात्र छ। Admin ले केवल थप्न र सच्याउन मात्र पाउनुहुन्छ।',
        });
      }

      const body = await readJsonBodySafe(req);
      const rawTarget = String(body?.targetType || req?.query?.targetType || '').trim();
      if (!['pdf', 'dafa', 'metadata', 'pdf_all'].includes(rawTarget)) {
        return res.status(400).json({
          success: false,
          error: 'अमान्य targetType (pdf, dafa, metadata, वा pdf_all हुनुपर्छ)।',
        });
      }

      const docId = body?.docId ? String(body.docId) : req?.query?.docId ? String(req.query.docId) : undefined;
      const pdfPath = body?.pdfPath ? String(body.pdfPath) : req?.query?.pdfPath ? String(req.query.pdfPath) : undefined;

      const result = await deleteSummaryOrMetadataFromTursoAndGitHub({
        targetType: rawTarget as 'pdf' | 'dafa' | 'metadata' | 'pdf_all',
        docId,
        pdfPath,
      });

      return res.status(200).json({
        success: true,
        ...result,
        messageNe: 'छानिएको विवरण Turso र GitHub बाट सफलतापूर्वक डिलिट गरियो।',
      });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err: any) {
    const msg = err?.message || 'Summaries API अनुरोध असफल भयो।';
    return res.status(resolveAuthStatusCode(msg)).json({
      success: false,
      error: msg,
    });
  }
}
