import { GeminiServiceError, summarizePdfWithGemini } from '../../src/services/geminiPdfSummaryService.js';
import { summarizeDafasBatchWithGemini } from '../../src/services/geminiDafaSummaryService.js';
import {
  chatWithLegalAssistant,
  searchLegalUpdatesWithGrounding,
} from '../../src/services/geminiChatAndSearchService.js';
import {
  generateSpeechTtsWithGemini,
  parseVoiceCommandWithGemini,
  runFolder11ResearchWithGemini,
  transcribeAudioWithGemini,
} from '../../src/services/geminiVoiceService.js';
import {
  runSmartLegalSearchWithUserKey,
  validateUserGeminiKey,
} from '../../src/services/geminiSmartSearchService.js';
import {
  analyzeUploadedDocumentForLaws,
  generateStructuredLegalReport,
  locatePdfHighlightInScannedPage,
} from '../../src/services/geminiReportAnalyzerService.js';
import { getGeminiPoolStatus } from '../../src/services/geminiKeyPool.js';
import {
  getUserSavedGeminiKeySecret,
  verifyFirebaseTokenAndResolveRole,
} from '../../src/services/tursoGitHubStore.js';

async function readJsonBodySafe(req: any, maxBytes = 18 * 1024 * 1024): Promise<Record<string, any>> {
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
    if (total > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

async function resolveUserGeminiCredentials(
  req: any,
  body: Record<string, any> = {},
  allowPublicServerPool = false
): Promise<{
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey: boolean;
}> {
  const bodyKey = body?.userApiKey ? String(body.userApiKey).trim() : '';
  const bodyModel = body?.preferredModel ? String(body.preferredModel) : undefined;
  const bodyVertex =
    typeof body?.preferredVertexai === 'boolean' ? body.preferredVertexai : undefined;

  if (bodyKey.length >= 15 && !bodyKey.startsWith('MY_GEMINI_API_KEY')) {
    return {
      userApiKey: bodyKey,
      preferredModel: bodyModel,
      preferredVertexai: bodyVertex,
      allowServerKey: allowPublicServerPool,
    };
  }

  const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
  if (typeof authHeader === 'string' && authHeader) {
    let caller: Awaited<ReturnType<typeof verifyFirebaseTokenAndResolveRole>> | null = null;
    try {
      caller = await verifyFirebaseTokenAndResolveRole(authHeader);
    } catch {
      caller = null;
    }

    if (caller?.uid) {
      const isPrivileged = Boolean(caller.isAdminOrOwner);
      const saved = await getUserSavedGeminiKeySecret(caller.uid, caller.email);
      if (saved?.apiKey) {
        return {
          userApiKey: saved.apiKey,
          preferredModel: bodyModel || saved.preferredModel,
          preferredVertexai:
            bodyVertex !== undefined ? bodyVertex : saved.preferredVertexai,
          allowServerKey: isPrivileged || allowPublicServerPool,
        };
      }
      if (!isPrivileged && !allowPublicServerPool) {
        throw new GeminiServiceError(
          403,
          'Owner को सर्भर Gemini Key सामान्य प्रयोगकर्ताका लागि प्रयोग हुँदैन। Google Sign-In बाट प्रयोगकर्ताको व्यक्तिगत Gemini API Key स्वतः प्राप्त गर्न नसकिने भएकाले AI जवाफ केवल अधिकृत (Owner/Admin) खाताबाट मात्र उपलब्ध छ।'
        );
      }
      return {
        preferredModel: bodyModel,
        preferredVertexai: bodyVertex,
        allowServerKey: true,
      };
    }
  }

  return {
    preferredModel: bodyModel,
    preferredVertexai: bodyVertex,
    allowServerKey: allowPublicServerPool,
  };
}

function sendGeminiErrorJson(res: any, err: any, fallbackMessage: string) {
  const upstreamStatus = err instanceof GeminiServiceError ? err.status : 500;
  const safeHttpStatus =
    upstreamStatus === 403
      ? 422
      : upstreamStatus === 502 || upstreamStatus === 503 || upstreamStatus === 504
      ? 500
      : upstreamStatus;

  return res.status(safeHttpStatus).json({
    success: false,
    upstreamStatus,
    error: err?.message || fallbackMessage,
  });
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  const method = String(req?.method || 'GET').toUpperCase();
  const rawAction = req?.query?.action;
  const action = Array.isArray(rawAction)
    ? String(rawAction[0] || '')
    : String(rawAction || '').replace(/^\//, '');

  if (method === 'GET' && action === 'pool-status') {
    return res.status(200).json({ success: true, ...getGeminiPoolStatus() });
  }

  if (method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    const body = await readJsonBodySafe(req);

    if (action === 'validate-user-key') {
      const result = await validateUserGeminiKey(String(body?.apiKey || ''));
      return res.status(200).json({ success: result.valid, ...result });
    }

    if (action === 'tts') {
      let ttsCreds = {
        userApiKey: body?.userApiKey ? String(body.userApiKey).trim() : undefined,
        preferredModel: body?.preferredModel ? String(body.preferredModel) : undefined,
        preferredVertexai:
          typeof body?.preferredVertexai === 'boolean' ? body.preferredVertexai : undefined,
        allowServerKey: true,
      };
      try {
        const resolved = await resolveUserGeminiCredentials(req, body);
        ttsCreds = { ...ttsCreds, ...resolved, allowServerKey: true };
      } catch {
        // Fall back to server key for public TTS narration
      }

      const { text, style, language, ttsModel } = body;
      const safeVoice = 'Sadaltager' as const;
      const safeStyle = 'nepali_documentary' as const;
      const safeTtsModel =
        ttsModel === 'gemini-3.8-flash-tts' || ttsModel === 'gemini-3.8-flash-lite-tts'
          ? ttsModel
          : undefined;
      const audioBase64 = await generateSpeechTtsWithGemini(String(text || '').slice(0, 3200), {
        language: language === 'ne' || language === 'en' ? language : undefined,
        voiceName: safeVoice,
        voiceStyle: safeStyle,
        style: style ? String(style) : undefined,
        ttsModel: safeTtsModel,
        userApiKey: ttsCreds.userApiKey,
        preferredVertexai: ttsCreds.preferredVertexai,
        allowServerKey: true,
      });
      return res.status(200).json({ success: true, audioBase64 });
    }

    const isPublicSearchAction =
      action === 'smart-search' ||
      action === 'search-grounding' ||
      action === 'chat' ||
      action === 'analyze-document' ||
      action === 'generate-report';
    const creds = await resolveUserGeminiCredentials(req, body, isPublicSearchAction);

    if (action === 'transcribe') {
      const result = await transcribeAudioWithGemini(
        String(body.audioBase64 || ''),
        body.mimeType ? String(body.mimeType) : undefined,
        body.preferredLanguage === 'ne' || body.preferredLanguage === 'en'
          ? body.preferredLanguage
          : 'auto',
        creds.userApiKey,
        creds.preferredModel,
        creds.preferredVertexai,
        creds.allowServerKey
      );
      return res.status(200).json({ success: true, text: result.transcript, language: result.language });
    }

    if (action === 'voice-command') {
      const result = await parseVoiceCommandWithGemini({
        transcript: String(body.transcript || ''),
        preferredLanguage:
          body.preferredLanguage === 'ne' || body.preferredLanguage === 'en'
            ? body.preferredLanguage
            : 'auto',
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
        activeContext: body.activeContext,
      });
      return res.status(200).json({ success: true, ...result });
    }

    if (action === 'chat') {
      const result = await chatWithLegalAssistant({
        history: Array.isArray(body.history) ? body.history : [],
        message: String(body.message || ''),
        taskMode: body.taskMode,
        enableSearch: Boolean(body.enableSearch),
        activeContext: body.activeContext,
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, ...result });
    }

    if (action === 'search-grounding') {
      const result = await searchLegalUpdatesWithGrounding({
        query: String(body.query || ''),
        contextTitle: body.contextTitle ? String(body.contextTitle) : undefined,
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, ...result });
    }

    if (action === 'smart-search') {
      const result = await runSmartLegalSearchWithUserKey({
        query: String(body.query || ''),
        userApiKey: creds.userApiKey || '',
        useGoogleSearch: Boolean(body.useGoogleSearch),
        candidates: Array.isArray(body.candidates) ? body.candidates : [],
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
        scopeFolderName: body.scopeFolderName ? String(body.scopeFolderName) : undefined,
        scopePdfName: body.scopePdfName ? String(body.scopePdfName) : undefined,
      });
      return res.status(200).json({ success: true, result });
    }

    if (action === 'summarize-pdf') {
      const summary = await summarizePdfWithGemini({
        pdfPath: String(body.pdfPath || ''),
        mode: body.mode,
        language: body.language,
        startPage: body.startPage ? parseInt(String(body.startPage), 10) : undefined,
        endPage: body.endPage ? parseInt(String(body.endPage), 10) : undefined,
        customQuestion: body.customQuestion ? String(body.customQuestion) : undefined,
        useFastFallback: Boolean(body.useFastFallback),
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, summary });
    }

    if (action === 'summarize-dafas') {
      const results = await summarizeDafasBatchWithGemini(
        String(body.pdfPath || ''),
        body.items || [],
        Boolean(body.useFastFallback),
        {
          userApiKey: creds.userApiKey,
          preferredModel: creds.preferredModel,
          preferredVertexai: creds.preferredVertexai,
          allowServerKey: creds.allowServerKey,
        }
      );
      return res.status(200).json({ success: true, results });
    }

    if (action === 'analyze-document') {
      const result = await analyzeUploadedDocumentForLaws({
        fileName: String(body.fileName || 'document'),
        mimeType: String(body.mimeType || 'text/plain'),
        fileBase64: body.fileBase64 ? String(body.fileBase64) : undefined,
        pastedText: body.pastedText ? String(body.pastedText) : undefined,
        question: body.question ? String(body.question) : undefined,
        candidates: Array.isArray(body.candidates) ? body.candidates : [],
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, result });
    }

    if (action === 'generate-report') {
      const report = await generateStructuredLegalReport({
        topic: String(body.topic || ''),
        templateType: body.templateType,
        factsOrNotes: body.factsOrNotes ? String(body.factsOrNotes) : undefined,
        officeOrAuthority: body.officeOrAuthority ? String(body.officeOrAuthority) : undefined,
        useGoogleSearch: Boolean(body.useGoogleSearch),
        candidates: Array.isArray(body.candidates) ? body.candidates : [],
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, report });
    }

    if (action === 'locate-highlight') {
      const result = await locatePdfHighlightInScannedPage({
        imageBase64: String(body.imageBase64 || ''),
        mimeType: body.mimeType ? String(body.mimeType) : 'image/jpeg',
        highlightText: String(body.highlightText || ''),
        pdfName: body.pdfName ? String(body.pdfName) : undefined,
        pageNumber: body.pageNumber ? Number(body.pageNumber) : undefined,
        userApiKey: creds.userApiKey,
        preferredModel: creds.preferredModel,
        preferredVertexai: creds.preferredVertexai,
        allowServerKey: creds.allowServerKey,
      });
      return res.status(200).json({ success: true, ...result });
    }

    if (action === 'folder11-research') {
      const result = await runFolder11ResearchWithGemini(
        creds.userApiKey,
        Array.isArray(body.existingPdfs) ? body.existingPdfs.map((x: any) => String(x || '')) : [],
        creds.preferredModel,
        creds.preferredVertexai,
        creds.allowServerKey
      );
      return res.status(200).json({ success: true, result });
    }

    return res.status(404).json({ success: false, error: `Unknown Gemini action: ${action}` });
  } catch (err: any) {
    return sendGeminiErrorJson(res, err, 'Gemini अनुरोध पूरा गर्न असफल भयो।');
  }
}
