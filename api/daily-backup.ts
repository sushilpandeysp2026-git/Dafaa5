import crypto from 'crypto';
import {
  runDailyBackupToGitHub,
  verifyFirebaseTokenAndResolveRole,
} from '../src/services/tursoGitHubStore.js';

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  const method = String(req?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    const authHeader = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
    const cronSecret = String(process.env.CRON_SECRET || '').trim();
    const vercelCronHeader = String(req?.headers?.['x-vercel-cron'] || '').trim();

    let authorized = false;
    let actorLabel = 'vercel-cron';

    if (cronSecret && authHeader.startsWith('Bearer ')) {
      const provided = authHeader.slice('Bearer '.length).trim();
      if (provided && safeEqualStrings(provided, cronSecret)) {
        authorized = true;
        actorLabel = 'vercel-cron-secret';
      }
    } else if (!cronSecret && vercelCronHeader) {
      authorized = true;
      actorLabel = 'vercel-cron';
    }

    if (!authorized && authHeader.startsWith('Bearer ')) {
      try {
        const caller = await verifyFirebaseTokenAndResolveRole(authHeader);
        if (caller.isOwner) {
          authorized = true;
          actorLabel = `owner:${caller.email || caller.uid}`;
        } else {
          return res.status(403).json({
            success: false,
            error: 'दैनिक ब्याकअप ट्रिगर गर्ने अधिकार स्थायी Owner लाई मात्र छ।',
          });
        }
      } catch {
        // Invalid bearer token stays unauthorized
      }
    }

    if (!authorized) {
      return res.status(401).json({
        success: false,
        error: 'अनाधिकृत अनुरोध: मान्य CRON_SECRET वा Owner Sign-In टोकन आवश्यक छ।',
      });
    }

    const result = await runDailyBackupToGitHub(actorLabel);
    const allSynced = result.files.every(f => f.synced);
    return res.status(200).json({
      success: true,
      allFilesSynced: allSynced,
      ...result,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'दैनिक ब्याकअप पूरा गर्न सकिएन।',
    });
  }
}
