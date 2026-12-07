import { validateUserGeminiKey } from '../src/services/geminiSmartSearchService.js';
import {
  deleteUserGeminiKey,
  getUserGeminiKeyStatus,
  saveUserGeminiKey,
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
    if (total > 64 * 1024) {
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
  res.setHeader('Cache-Control', 'no-store');
  const method = String(req?.method || 'GET').toUpperCase();

  try {
    const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
    const caller = await verifyFirebaseTokenAndResolveRole(
      typeof authHeader === 'string' ? authHeader : undefined
    );

    if (method === 'GET') {
      const status = await getUserGeminiKeyStatus(caller.uid, caller.email);
      return res.status(200).json({
        success: true,
        uid: caller.uid,
        email: caller.email,
        ...status,
      });
    }

    if (method === 'POST' || method === 'PUT') {
      const body = await readJsonBodySafe(req);
      const apiKey = String(body?.apiKey || '').trim();
      const check = await validateUserGeminiKey(apiKey);
      if (!check.valid) {
        return res.status(400).json({
          success: false,
          valid: false,
          messageNe: check.messageNe || 'अमान्य Gemini API Key।',
          error: check.messageNe || 'अमान्य Gemini API Key।',
        });
      }

      const saved = await saveUserGeminiKey({
        uid: caller.uid,
        email: caller.email,
        apiKey,
        preferredModel: check.model,
        preferredVertexai: check.vertexai,
      });

      return res.status(200).json({
        success: true,
        valid: true,
        model: check.model,
        vertexai: check.vertexai,
        ...saved,
        messageNe: 'तपाईंको व्यक्तिगत Gemini API Key Google खातामा सुरक्षित रूपमा सेभ भयो।',
      });
    }

    if (method === 'DELETE') {
      await deleteUserGeminiKey(caller.uid, caller.email);
      return res.status(200).json({
        success: true,
        hasKey: false,
        keyHint: '',
        messageNe: 'तपाईंको खाताबाट व्यक्तिगत Gemini API Key हटाइयो।',
      });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err: any) {
    const msg = err?.message || 'प्रयोगकर्ताको Gemini API Key व्यवस्थापन असफल भयो।';
    return res.status(resolveAuthStatusCode(msg)).json({
      success: false,
      error: msg,
    });
  }
}
