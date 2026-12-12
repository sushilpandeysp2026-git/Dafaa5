import { generateFreeMaleNepaliTts } from '../src/services/freeEdgeTtsService.js';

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
    if (total > 256 * 1024) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, max-age=1800');
  const method = String(req?.method || 'POST').toUpperCase();
  if (method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    const body = await readJsonBodySafe(req);
    const text = String(body?.text || '').trim();
    const language = body?.language === 'ne' || body?.language === 'en' ? body.language : undefined;

    if (!text) {
      return res.status(400).json({ success: false, error: 'आवाज निकाल्न पाठ आवश्यक छ।' });
    }

    const result = await generateFreeMaleNepaliTts(text, { language });
    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err: any) {
    return res.status(503).json({
      success: false,
      error: err?.message || 'निःशुल्क नेपाली पुरुष आवाज तयार गर्न सकिएन।',
    });
  }
}
