import {
  readUpdafaInventoryFromTurso,
  verifyFirebaseTokenAndResolveRole,
} from '../src/services/tursoGitHubStore.js';
import { scanAllPdfsUpdafaInventory } from '../src/services/updafaInventoryService.js';

export default async function handler(req: any, res: any) {
  const method = String(req?.method || 'GET').toUpperCase();

  try {
    if (method === 'GET') {
      const fresh = String(req?.query?.fresh || '') === '1';
      res.setHeader(
        'Cache-Control',
        fresh ? 'no-store' : 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
      );
      const data = await readUpdafaInventoryFromTurso();
      const totalDetectedUpdafas = data.records.reduce(
        (sum, r) => sum + (r.totalDetectedUpdafas || 0),
        0
      );
      return res.status(200).json({
        success: true,
        ...data,
        totalDetectedUpdafas,
      });
    }

    if (method === 'POST') {
      res.setHeader('Cache-Control', 'no-store');
      const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
      const caller = await verifyFirebaseTokenAndResolveRole(
        typeof authHeader === 'string' ? authHeader : undefined
      );
      if (!caller.isAdminOrOwner) {
        return res.status(403).json({
          success: false,
          error: 'उपदफा संख्या स्क्यान गर्ने अनुमति Owner वा Admin लाई मात्र छ।',
        });
      }

      const body = req?.body && typeof req.body === 'object' ? req.body : {};
      const result = await scanAllPdfsUpdafaInventory({
        targetPdfPath: body.targetPdfPath ? String(body.targetPdfPath) : undefined,
        skipGitHubSync: Boolean(body.skipGitHubSync),
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err: any) {
    const msg = err?.message || 'उपदफा गणना API असफल भयो।';
    const status =
      msg.includes('Sign-In') || msg.includes('टोकन') || msg.includes('प्रमाणीकरण')
        ? 401
        : 500;
    return res.status(status).json({
      success: false,
      error: msg,
    });
  }
}
