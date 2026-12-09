import { type GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { convertPreetiPageToUnicode, isLikelyPreetiText } from './preetiToUnicode.js';
import { hasCorruptedPdfCmap } from '../utils/summarySanitizer.js';
import {
  GeminiServiceError,
  getGeminiKeysCount,
  runWithGeminiKeyFailover,
} from './geminiKeyPool.js';
import {
  createUserGeminiClient,
  getClientAttemptsForKey,
  parseApiErrorMessage,
  pickHigherPriorityError,
  type SmartSearchCandidateInput,
} from './geminiSmartSearchService.js';
import { searchLiveWebSources } from './externalWebSearchService.js';
import type { GroundingSource } from '../types.js';

const PRIMARY_FREE_MODEL = 'gemini-4-hydrogen';
const FAST_FREE_MODEL = 'gemini-3.1-flash-lite';
const MAX_UPLOAD_PDF_BYTES = 12 * 1024 * 1024;
const MAX_UPLOAD_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 24_000;

export interface MatchedLawCitation {
  lawName: string;
  sectionRef: string;
  reasonNepali: string;
  portalPdfPath?: string;
  portalPage?: string;
  priority?: 'high' | 'medium' | 'info';
}

export interface DocumentAnalysisRequest {
  fileName: string;
  mimeType: string;
  fileBase64?: string;
  pastedText?: string;
  question?: string;
  candidates: SmartSearchCandidateInput[];
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface DocumentAnalysisResponse {
  modelUsed: string;
  inputMethod: 'pdf-text' | 'pdf-multimodal' | 'image-multimodal' | 'pasted-text' | 'local-fallback';
  documentTypeNepali: string;
  extractedSummaryNepali: string;
  matchedLaws: MatchedLawCitation[];
  missingDocsOrRisks: string[];
  recommendedNextSteps: string[];
  extractedPreviewText?: string;
  warnings: string[];
}

export type LegalReportTemplateType =
  | 'dafa_analysis'
  | 'tippani_adesh'
  | 'purja_audit'
  | 'comparative_report';

export interface LegalReportRequest {
  topic: string;
  templateType: LegalReportTemplateType;
  factsOrNotes?: string;
  officeOrAuthority?: string;
  useGoogleSearch?: boolean;
  candidates: SmartSearchCandidateInput[];
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface LegalReportResponse {
  modelUsed: string;
  templateType: LegalReportTemplateType;
  reportTitle: string;
  referenceHeader: string;
  executiveSummary: string;
  legalBasisList: MatchedLawCitation[];
  detailedSections: Array<{ heading: string; body: string }>;
  checklistOrConditions: string[];
  conclusionAndRecommendation: string;
  fullFormattedMarkdown: string;
  groundingSources: GroundingSource[];
  warnings: string[];
}

function toDevanagariDigits(val: number | string): string {
  const devDigits = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
  return String(val).replace(/[0-9]/g, d => devDigits[parseInt(d, 10)]);
}

function sanitizeAllowedModel(preferredModel?: string): string | undefined {
  // Keep free-tier compatible models active; never force paid-only models like gemini-4-neon in free path
  if (!preferredModel) return undefined;
  const trimmed = preferredModel.trim();
  if (trimmed === PRIMARY_FREE_MODEL || trimmed === FAST_FREE_MODEL) {
    return trimmed;
  }
  return undefined;
}

function decodeBase64Clean(raw: string): Buffer {
  const clean = String(raw || '')
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  return Buffer.from(clean, 'base64');
}

async function extractUploadedPdfText(buffer: Buffer): Promise<{
  totalPages: number;
  extractedText: string;
  hasUsableUnicodeText: boolean;
}> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const totalPages = pdfDoc.numPages || 1;
    const maxPages = Math.min(totalPages, 20);
    const chunks: string[] = [];
    let totalChars = 0;

    for (let p = 1; p <= maxPages; p++) {
      const page = await pdfDoc.getPage(p);
      const content = await page.getTextContent();
      let pageText = (content.items as any[])
        .map((item: any) => (typeof item?.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (pageText && isLikelyPreetiText(pageText)) {
        pageText = convertPreetiPageToUnicode(pageText);
      }

      if (pageText) {
        const entry = `\n--- [पृष्ठ ${toDevanagariDigits(p)}] ---\n${pageText}`;
        if (totalChars + entry.length <= MAX_EXTRACTED_TEXT_CHARS) {
          chunks.push(entry);
          totalChars += entry.length;
        } else {
          const remaining = MAX_EXTRACTED_TEXT_CHARS - totalChars;
          if (remaining > 180) {
            chunks.push(entry.slice(0, remaining) + '...');
          }
          break;
        }
      }
    }

    const extractedText = chunks.join('\n').trim();
    const nonSpace = extractedText.replace(/\s+/g, '');
    const devChars = (nonSpace.match(/[\u0900-\u097F]/g) || []).length;
    const devRatio = nonSpace.length > 0 ? devChars / nonSpace.length : 0;
    const isCorrupted = hasCorruptedPdfCmap(extractedText);
    const hasUsableUnicodeText =
      !isCorrupted && extractedText.length >= 160 && (devRatio >= 0.15 || nonSpace.length >= 200);

    return { totalPages, extractedText, hasUsableUnicodeText };
  } finally {
    await pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}

function buildCandidatesBlock(candidates: SmartSearchCandidateInput[], maxItems = 14): string {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return 'कुनै पूर्व-सूचीबद्ध पोर्टल दफा उम्मेदवार उपलब्ध छैनन्; नेपालको प्रचलित भूमि, मालपोत, नापी, संहिता र संविधानअनुसार विश्लेषण गर्नुहोस्।';
  }
  return candidates
    .slice(0, maxItems)
    .map((c, idx) => {
      const parts = [
        `[${idx + 1}] फाइल: ${c.pdfName}`,
        `पथ: ${c.pdfPath}`,
        `प्रकार/पहिचान: ${c.recordType} ${c.sectionId || ''}`.trim(),
        `शीर्षक: ${c.headerTitle || ''}`.trim(),
        `पृष्ठ: ${c.page || '१'}`,
      ];
      if (c.cachedSummaryNepali) {
        parts.push(`सारांश: ${c.cachedSummaryNepali.slice(0, 420)}`);
      }
      return parts.join(' | ');
    })
    .join('\n');
}

function matchCandidateByLawName(
  lawName: string,
  candidates: SmartSearchCandidateInput[]
): SmartSearchCandidateInput | undefined {
  const norm = String(lawName || '').toLowerCase().trim();
  if (!norm || candidates.length === 0) return undefined;
  let best: SmartSearchCandidateInput | undefined;
  let bestScore = 0;
  const words = norm.split(/\s+/).filter(w => w.length >= 2);
  for (const c of candidates) {
    const hay = `${c.pdfName} ${c.headerTitle} ${c.sectionId}`.toLowerCase();
    let score = 0;
    if (hay.includes(norm)) score += 100;
    for (const w of words) {
      if (hay.includes(w)) score += 15;
    }
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return bestScore >= 15 ? best : undefined;
}

function buildLocalFallbackAnalysis(
  params: {
    fileName: string;
    extractedText: string;
    question?: string;
    candidates: SmartSearchCandidateInput[];
    warningMsg?: string;
  }
): DocumentAnalysisResponse {
  const { fileName, extractedText, question, candidates, warningMsg } = params;
  const matchedLaws: MatchedLawCitation[] = candidates.slice(0, 6).map((c, idx) => ({
    lawName: c.pdfName,
    sectionRef: `${c.recordType || 'दफा'} ${c.sectionId || ''}${c.headerTitle ? ` — ${c.headerTitle}` : ''}`.trim(),
    reasonNepali:
      c.cachedSummaryNepali?.slice(0, 260) ||
      `दस्तावेजमा उल्लिखित विषयवस्तु (${c.headerTitle || c.sectionId || 'कानुनी प्रावधान'}) पोर्टलको यस दफासँग मेल खान्छ।`,
    portalPdfPath: c.pdfPath,
    portalPage: c.page || '१',
    priority: idx < 2 ? 'high' : 'medium',
  }));

  const preview = extractedText
    ? extractedText.replace(/\s+/g, ' ').trim().slice(0, 900)
    : '';

  return {
    modelUsed: 'local-portal-analyzer (निःशुल्क स्थानीय इञ्जिन)',
    inputMethod: 'local-fallback',
    documentTypeNepali: fileName
      ? `अपलोड गरिएको कागजात: ${fileName}`
      : 'पेस्ट गरिएको कानुनी पाठ/निवेदन',
    extractedSummaryNepali: preview
      ? `दस्तावेजबाट निकालिएको मुख्य पाठ (सारांश दृश्य): ${preview.slice(0, 480)}${preview.length > 480 ? '...' : ''}`
      : `प्रश्न "${question || fileName}" सँग सम्बन्धित पोर्टलका प्रमुख ऐन तथा दफाहरू स्थानीय खोज इञ्जिनबाट मिलान गरिएको छ।`,
    matchedLaws,
    missingDocsOrRisks: [
      'कागजातमा उल्लिखित कित्ता नं., क्षेत्रफल, मिति, र अख्तियारप्राप्त अधिकारीको दस्तखत/छाप मूल स्रेस्तासँग रुजु गर्नुहोस्।',
      'यदि यो जग्गा वा स्वामित्व सम्बन्धी कागजात हो भने सम्बन्धित ऐनको पछिल्लो संशोधन (अध्यादेश/नियमावली) समेत जाँच गर्नुहोस्।',
    ],
    recommendedNextSteps: [
      'तल देखाइएका मिल्दा पोर्टल दफाहरूमा क्लिक गरी मूल PDF पृष्ठ र रातो हाइलाइट प्रत्यक्ष जाँच गर्नुहोस्।',
      'यसै नतिजाको आधारमा "दफावार कानुनी रिपोर्ट" ट्याबबाट औपचारिक टिप्पणी/प्रतिवेदन तयार गर्नुहोस्।',
    ],
    extractedPreviewText: preview || undefined,
    warnings: warningMsg ? [warningMsg] : [],
  };
}

async function runWithUserOrServerFreeKey<T>(params: {
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
  runner: (client: GoogleGenAI, model: string) => Promise<T>;
}): Promise<{ data: T; modelUsed: string }> {
  const { userApiKey, preferredModel, preferredVertexai, allowServerKey = true, runner } = params;
  const safePrefModel = sanitizeAllowedModel(preferredModel);

  const executeWithSingleKey = async (apiKey: string) => {
    const attempts = getClientAttemptsForKey(apiKey, preferredVertexai, safePrefModel).filter(
      a => a.model === PRIMARY_FREE_MODEL || a.model === FAST_FREE_MODEL
    );
    let bestErr: any = null;
    const failures: string[] = [];

    for (const attempt of attempts) {
      try {
        const client = createUserGeminiClient(apiKey, 24_000, attempt.vertexai);
        const data = await runner(client, attempt.model);
        return { data, modelUsed: attempt.model };
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
        const parsed = parseApiErrorMessage(err);
        failures.push(`${attempt.model}: ${parsed.messageNe}`);
        if (parsed.status === 401 || parsed.status === 403) {
          throw new GeminiServiceError(parsed.status, parsed.messageNe);
        }
      }
    }

    const finalParsed = parseApiErrorMessage(bestErr || new Error('Gemini API request failed'), {
      failuresSummary: failures.join(' | '),
    });
    throw new GeminiServiceError(finalParsed.status, finalParsed.messageNe);
  };

  if (userApiKey && userApiKey.trim().length >= 15) {
    try {
      return await executeWithSingleKey(userApiKey.trim());
    } catch (err) {
      if (!allowServerKey || getGeminiKeysCount() === 0) throw err;
    }
  }

  if (!allowServerKey || getGeminiKeysCount() === 0) {
    throw new GeminiServiceError(
      400,
      'Gemini API Key उपलब्ध छैन — निःशुल्क स्थानीय इञ्जिन प्रयोग गरिएको छ।'
    );
  }

  try {
    const data = await runWithGeminiKeyFailover(
      ai => runner(ai, PRIMARY_FREE_MODEL),
      PRIMARY_FREE_MODEL
    );
    return { data, modelUsed: PRIMARY_FREE_MODEL };
  } catch {
    const data = await runWithGeminiKeyFailover(
      ai => runner(ai, FAST_FREE_MODEL),
      FAST_FREE_MODEL
    );
    return { data, modelUsed: FAST_FREE_MODEL };
  }
}

export async function analyzeUploadedDocumentForLaws(
  req: DocumentAnalysisRequest
): Promise<DocumentAnalysisResponse> {
  const fileName = String(req.fileName || 'uploaded-document').trim();
  const mimeType = String(req.mimeType || 'text/plain').trim().toLowerCase();
  const pastedText = String(req.pastedText || '').trim();
  const question = String(req.question || '').trim();
  const candidates = Array.isArray(req.candidates) ? req.candidates : [];

  let inputMethod: DocumentAnalysisResponse['inputMethod'] = 'pasted-text';
  let extractedText = pastedText;
  let inlinePart: { inlineData: { data: string; mimeType: string } } | null = null;
  const warnings: string[] = [];

  if (req.fileBase64) {
    const rawCleanBase64 = String(req.fileBase64)
      .replace(/^data:[^;]+;base64,/i, '')
      .replace(/\s+/g, '');
    const buffer = decodeBase64Clean(rawCleanBase64);

    if (mimeType === 'application/pdf') {
      if (buffer.byteLength > MAX_UPLOAD_PDF_BYTES) {
        throw new Error('PDF फाइल १२ MB भन्दा सानो हुनुपर्छ।');
      }
      try {
        const parsed = await extractUploadedPdfText(buffer);
        if (parsed.hasUsableUnicodeText) {
          extractedText = [pastedText, parsed.extractedText].filter(Boolean).join('\n\n');
          inputMethod = 'pdf-text';
        } else {
          inlinePart = { inlineData: { data: rawCleanBase64, mimeType: 'application/pdf' } };
          extractedText = [pastedText, parsed.extractedText].filter(Boolean).join('\n\n');
          inputMethod = 'pdf-multimodal';
        }
      } catch {
        inlinePart = { inlineData: { data: rawCleanBase64, mimeType: 'application/pdf' } };
        inputMethod = 'pdf-multimodal';
      }
    } else if (mimeType.startsWith('image/')) {
      if (buffer.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
        throw new Error('फोटो/स्क्यान ८ MB भन्दा सानो हुनुपर्छ।');
      }
      const safeImageMime =
        mimeType === 'image/png' || mimeType === 'image/webp' || mimeType === 'image/jpeg'
          ? mimeType
          : 'image/jpeg';
      inlinePart = { inlineData: { data: rawCleanBase64, mimeType: safeImageMime } };
      inputMethod = 'image-multimodal';
    } else if (!extractedText) {
      extractedText = buffer.toString('utf8').slice(0, MAX_EXTRACTED_TEXT_CHARS);
      inputMethod = 'pasted-text';
    }
  }

  if (!extractedText && !inlinePart) {
    throw new Error('कृपया PDF, फोटो/स्क्यान वा कानुनी पाठ अपलोड वा पेस्ट गर्नुहोस्।');
  }

  const promptText = `तपाईं नेपालको प्रचलित कानुन, जग्गा प्रशासन, मालपोत, नापी, भूमि समस्या समाधान आयोग, मुलुकी संहिता र नेपालको संविधानका विज्ञ कानुनी विश्लेषक हुनुहुन्छ।

प्रयोगकर्ताले विश्लेषणको लागि पठाएको फाइल/दस्तावेज: "${fileName}"
प्रयोगकर्ताको विशेष प्रश्न वा सन्दर्भ: "${question || 'यो कागजातमा कुन-कुन नेपाली कानुन, ऐन, नियमावली वा दफा लागु हुन्छन् र के जोखिम/कागजात कमी छ? विस्तृत पत्ता लगाउनुहोस्।'}"

पोर्टलमा उपलब्ध मिल्दाजुल्दा सम्भावित दफा/कानुन सूची (यदि मेल खान्छ भने यही सटीक पथ र पृष्ठ उद्धृत गर्नुहोस्):
${buildCandidatesBlock(candidates, 14)}

${extractedText ? `दस्तावेजबाट निकालिएको पाठ:\n"""\n${extractedText.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n"""\n` : 'संलग्न PDF/फोटो इमेज प्रत्यक्ष पढी विश्लेषण गर्नुहोस्।'}

निर्देशन:
१. सम्पूर्ण जवाफ स्पष्ट, शुद्ध र आधिकारिक नेपाली भाषामा लेख्नुहोस्।
२. दस्तावेज कुन प्रकारको हो (जस्तै: लालपुर्जा, निवेदन, करारनामा, म्याद/तारेख, आदेश, नक्सा, अंशबन्डा, निर्णय आदि) पहिचान गर्नुहोस्।
३. यस कागजातमा लागु हुने ३ देखि ६ वटा प्रमुख नेपाल कानुनका ऐन/नियमावली/संविधानका दफा/धाराहरू स्पष्ट कारणसहित उल्लेख गर्नुहोस्। पोर्टल सूचीबाट मिल्ने फाइल छ भने exact portalPdfPath र portalPage भर्नुहोस्।
४. कागजातमा कुनै कानुनी कमजोरी, म्याद, दस्तखत, रित वा थप आवश्यक प्रमाण/कागजात कमी भए सूचीबद्ध गर्नुहोस्।
५. अब चाल्नुपर्ने व्यावहारिक कानुनी/प्रशासनिक कदमहरू दिनुहोस्।`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      documentTypeNepali: { type: Type.STRING },
      extractedSummaryNepali: { type: Type.STRING },
      matchedLaws: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            lawName: { type: Type.STRING },
            sectionRef: { type: Type.STRING },
            reasonNepali: { type: Type.STRING },
            portalPdfPath: { type: Type.STRING },
            portalPage: { type: Type.STRING },
            priority: { type: Type.STRING },
          },
          required: ['lawName', 'sectionRef', 'reasonNepali'],
        },
      },
      missingDocsOrRisks: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      recommendedNextSteps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      'documentTypeNepali',
      'extractedSummaryNepali',
      'matchedLaws',
      'missingDocsOrRisks',
      'recommendedNextSteps',
    ],
  };

  try {
    const { data: parsed, modelUsed } = await runWithUserOrServerFreeKey({
      userApiKey: req.userApiKey,
      preferredModel: req.preferredModel,
      preferredVertexai: req.preferredVertexai,
      allowServerKey: req.allowServerKey,
      runner: async (client, model) => {
        const contents = inlinePart
          ? [{ role: 'user' as const, parts: [inlinePart, { text: promptText }] }]
          : [{ role: 'user' as const, parts: [{ text: promptText }] }];
        const resp = await client.models.generateContent({
          model,
          contents,
          config: {
            responseMimeType: 'application/json',
            responseSchema,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const raw = resp.text || '{}';
        return JSON.parse(raw);
      },
    });

    const rawLaws: any[] = Array.isArray(parsed?.matchedLaws) ? parsed.matchedLaws : [];
    const matchedLaws: MatchedLawCitation[] = rawLaws.map(item => {
      const candidateMatch =
        candidates.find(c => c.pdfPath && c.pdfPath === item?.portalPdfPath) ||
        matchCandidateByLawName(item?.lawName || item?.sectionRef || '', candidates);
      return {
        lawName: String(item?.lawName || candidateMatch?.pdfName || 'नेपाल कानुन'),
        sectionRef: String(item?.sectionRef || 'सम्बन्धित दफा'),
        reasonNepali: String(item?.reasonNepali || ''),
        portalPdfPath: String(item?.portalPdfPath || candidateMatch?.pdfPath || '') || undefined,
        portalPage: String(item?.portalPage || candidateMatch?.page || '१') || undefined,
        priority:
          item?.priority === 'high' || item?.priority === 'medium' || item?.priority === 'info'
            ? item.priority
            : 'high',
      };
    });

    return {
      modelUsed: `${modelUsed} (निःशुल्क मोड)`,
      inputMethod,
      documentTypeNepali: String(parsed?.documentTypeNepali || fileName),
      extractedSummaryNepali: String(parsed?.extractedSummaryNepali || ''),
      matchedLaws,
      missingDocsOrRisks: Array.isArray(parsed?.missingDocsOrRisks)
        ? parsed.missingDocsOrRisks.map((x: any) => String(x || '').trim()).filter(Boolean)
        : [],
      recommendedNextSteps: Array.isArray(parsed?.recommendedNextSteps)
        ? parsed.recommendedNextSteps.map((x: any) => String(x || '').trim()).filter(Boolean)
        : [],
      extractedPreviewText: extractedText ? extractedText.slice(0, 900) : undefined,
      warnings,
    };
  } catch (err: any) {
    const errMsg = err?.message || 'AI कोटा वा जडान समस्याका कारण स्थानीय इञ्जिनबाट विश्लेषण देखाइयो।';
    return buildLocalFallbackAnalysis({
      fileName,
      extractedText,
      question,
      candidates,
      warningMsg: errMsg,
    });
  }
}

function getTemplateDisplayTitle(templateType: LegalReportTemplateType): string {
  switch (templateType) {
    case 'tippani_adesh':
      return 'कार्यालय टिप्पणी तथा आदेश मस्यौदा';
    case 'purja_audit':
      return 'जग्गा/पुर्जा तथा प्रमाण रुजु जाँच प्रतिवेदन';
    case 'comparative_report':
      return 'ऐन, अध्यादेश तथा नियमावली तुलनात्मक प्रतिवेदन';
    case 'dafa_analysis':
    default:
      return 'दफावार कानुनी विश्लेषण प्रतिवेदन';
  }
}

function buildReportMarkdown(report: Omit<LegalReportResponse, 'fullFormattedMarkdown'>): string {
  const lines: string[] = [];
  lines.push(`# ${report.reportTitle}`);
  if (report.referenceHeader) {
    lines.push(`**सन्दर्भ / ढाँचा:** ${report.referenceHeader}`);
  }
  lines.push('');
  lines.push('## १. कार्यकारी सारांश');
  lines.push(report.executiveSummary);
  lines.push('');
  if (report.legalBasisList.length > 0) {
    lines.push('## २. लागु हुने कानुनी आधार तथा दफाहरू');
    for (const law of report.legalBasisList) {
      lines.push(
        `- **${law.lawName}** (${law.sectionRef}${law.portalPage ? ` · पृ. ${law.portalPage}` : ''}): ${law.reasonNepali}`
      );
    }
    lines.push('');
  }
  report.detailedSections.forEach((sec, idx) => {
    lines.push(`## ${toDevanagariDigits(idx + 3)}. ${sec.heading}`);
    lines.push(sec.body);
    lines.push('');
  });
  if (report.checklistOrConditions.length > 0) {
    lines.push('## आवश्यक कागजात, शर्त तथा जाँचबुझ बुँदाहरू');
    for (const item of report.checklistOrConditions) {
      lines.push(`- [ ] ${item}`);
    }
    lines.push('');
  }
  lines.push('## निष्कर्ष तथा सिफारिस / आदेश');
  lines.push(report.conclusionAndRecommendation);
  return lines.join('\n');
}

function buildLocalFallbackReport(
  req: LegalReportRequest,
  groundingSources: GroundingSource[],
  warningMsg?: string
): LegalReportResponse {
  const templateLabel = getTemplateDisplayTitle(req.templateType);
  const legalBasisList: MatchedLawCitation[] = req.candidates.slice(0, 6).map((c, idx) => ({
    lawName: c.pdfName,
    sectionRef: `${c.recordType || 'दफा'} ${c.sectionId || ''}${c.headerTitle ? ` — ${c.headerTitle}` : ''}`.trim(),
    reasonNepali:
      c.cachedSummaryNepali?.slice(0, 320) ||
      `प्रस्तुत विषय "${req.topic}" मा ${c.pdfName} को यो प्रावधान सन्दर्भयोग्य छ।`,
    portalPdfPath: c.pdfPath,
    portalPage: c.page || '१',
    priority: idx < 2 ? 'high' : 'medium',
  }));

  const detailedSections = [
    {
      heading: 'तथ्य र विषयवस्तुको पृष्ठभूमि',
      body:
        req.factsOrNotes?.trim() ||
        `प्रस्तुत विषय "${req.topic}" सम्बन्धमा पोर्टलमा संग्रहित प्रचलित नेपाल कानुन, ऐन, नियमावली तथा कार्यविधिअनुसार तथ्यगत र कानुनी विश्लेषण तयार गरिएको छ।`,
    },
    {
      heading: 'कानुनी व्यवस्था र दफावार विश्लेषण',
      body:
        legalBasisList.length > 0
          ? legalBasisList
              .map(
                (l, i) =>
                  `${toDevanagariDigits(i + 1)}) ${l.lawName} (${l.sectionRef}, पृष्ठ ${l.portalPage || '१'}): ${l.reasonNepali}`
              )
              .join('\n\n')
          : 'सम्बन्धित मूल ऐन, नियमावली र पछिल्लो अध्यादेश संशोधन एकैसाथ हेरी अधिकारक्षेत्र र प्रक्रिया यकिन गर्नुपर्दछ।',
    },
  ];

  const baseObj: Omit<LegalReportResponse, 'fullFormattedMarkdown'> = {
    modelUsed: 'local-report-builder (निःशुल्क स्थानीय ढाँचा)',
    templateType: req.templateType,
    reportTitle: `${req.topic} — ${templateLabel}`,
    referenceHeader: `${req.officeOrAuthority || 'सम्बन्धित निकाय / कार्यालय'} · ${templateLabel}`,
    executiveSummary: `"${req.topic}" विषयमा आधारित भई पोर्टलमा उपलब्ध प्रमाणित कानुनी दस्तावेज र दफाहरूका आधारमा यो ${templateLabel} तयार गरिएको छ।`,
    legalBasisList,
    detailedSections,
    checklistOrConditions: [
      'निवेदक/पक्षको नागरिकता, स्वामित्व प्रमाण (लालपुर्जा/स्रेस्ता) र नापी नक्साको प्रमाणित प्रतिलिपि रुजु गर्ने।',
      'सम्बन्धित ऐन/नियमावलीको म्याद र हदम्याद ननाघेको यकिन गर्ने।',
      'पछिल्लो अध्यादेश वा निर्देशिकाले मूल दफामा संशोधन गरे/नगरेको पोर्टलमा क्रस-चेक गर्ने।',
    ],
    conclusionAndRecommendation:
      'माथि उल्लिखित दफा र प्रमाण कागजातहरू पूर्ण देखिएमा प्रचलित कानुनबमोजिम आवश्यक कारबाही/निर्णय प्रक्रिया अगाडि बढाउन मनासिब देखिन्छ।',
    groundingSources,
    warnings: warningMsg ? [warningMsg] : [],
  };

  return {
    ...baseObj,
    fullFormattedMarkdown: buildReportMarkdown(baseObj),
  };
}

export async function generateStructuredLegalReport(
  req: LegalReportRequest
): Promise<LegalReportResponse> {
  const topic = String(req.topic || '').trim();
  if (!topic) {
    throw new Error('रिपोर्ट तयार गर्न विषय वा प्रश्न लेख्नुहोस्।');
  }
  const templateType: LegalReportTemplateType =
    req.templateType === 'tippani_adesh' ||
    req.templateType === 'purja_audit' ||
    req.templateType === 'comparative_report'
      ? req.templateType
      : 'dafa_analysis';
  const candidates = Array.isArray(req.candidates) ? req.candidates : [];
  const warnings: string[] = [];

  let groundingSources: GroundingSource[] = [];
  if (req.useGoogleSearch) {
    try {
      const webRes = await searchLiveWebSources(topic, 5);
      groundingSources = webRes.groundingSources || [];
    } catch {
      // Ignore web fallback failure cleanly
    }
  }

  const templateTitle = getTemplateDisplayTitle(templateType);
  const templateStylePrompt: Record<LegalReportTemplateType, string> = {
    dafa_analysis:
      'प्रत्येक लागु हुने दफा/धाराको व्याख्या, कानुनी प्रभाव, अपवाद र व्यावहारिक निष्कर्ष सहितको दफावार कानुनी राय प्रतिवेदन तयार गर्नुहोस्।',
    tippani_adesh:
      'नेपालको सरकारी कार्यालय (जस्तै मालपोत/नापी/जिल्ला समिति) मा पेस हुने आधिकारिक "टिप्पणी तथा आदेश" शैलीमा स्पष्ट राय र निर्णयार्थ आदेश सहित तयार गर्नुहोस्।',
    purja_audit:
      'जग्गाधनी प्रमाणपुर्जा वितरण, नापजाँच, लगत र प्रमाण कागजात जाँच गर्ने कडा चेकलिस्ट र जोखिम मूल्याङ्कन सहितको रुजु प्रतिवेदन तयार गर्नुहोस्।',
    comparative_report:
      'मूल ऐन, नियमावली, निर्देशिका र पछिल्लो अध्यादेश/संशोधनबीचको भिन्नता, एकरूपता र बाझिने/नबाझिने अवस्थाको तुलनात्मक प्रतिवेदन तयार गर्नुहोस्।',
  };

  const webContextBlock =
    groundingSources.length > 0
      ? `\nबाह्य वेब स्रोत सन्दर्भ:\n${groundingSources
          .map((s, i) => `[W${i + 1}] ${s.title} (${s.uri})`)
          .join('\n')}`
      : '';

  const prompt = `तपाईं नेपालको वरिष्ठ कानुनी सल्लाहकार तथा प्रशासनिक प्रतिवेदन लेखक हुनुहुन्छ।
रिपोर्टको प्रकार: ${templateTitle}
विषय: "${topic}"
कार्यालय / निकाय: "${req.officeOrAuthority || 'भूमि / मालपोत / नापी तथा कानुनी विश्लेषण निकाय'}"
तथ्य / टिपोट: "${req.factsOrNotes || 'पोर्टलमा उपलब्ध प्रमाणित कानुनका आधारमा विस्तृत विश्लेषण तयार गर्नुहोस्।'}"

विशेष निर्देशन: ${templateStylePrompt[templateType]}

पोर्टलमा उपलब्ध मिल्दा कानुनी दस्तावेज र दफाहरू:
${buildCandidatesBlock(candidates, 14)}
${webContextBlock}

सम्पूर्ण प्रतिवेदन उच्चस्तरीय, त्रुटिरहित र औपचारिक नेपाली भाषामा JSON ढाँचामा तयार गर्नुहोस्। पोर्टल सूचीबाट मिल्ने ऐन/नियमको exact portalPdfPath र portalPage अवश्य भर्नुहोस्।`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      reportTitle: { type: Type.STRING },
      referenceHeader: { type: Type.STRING },
      executiveSummary: { type: Type.STRING },
      legalBasisList: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            lawName: { type: Type.STRING },
            sectionRef: { type: Type.STRING },
            reasonNepali: { type: Type.STRING },
            portalPdfPath: { type: Type.STRING },
            portalPage: { type: Type.STRING },
          },
          required: ['lawName', 'sectionRef', 'reasonNepali'],
        },
      },
      detailedSections: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            heading: { type: Type.STRING },
            body: { type: Type.STRING },
          },
          required: ['heading', 'body'],
        },
      },
      checklistOrConditions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      conclusionAndRecommendation: { type: Type.STRING },
    },
    required: [
      'reportTitle',
      'referenceHeader',
      'executiveSummary',
      'legalBasisList',
      'detailedSections',
      'checklistOrConditions',
      'conclusionAndRecommendation',
    ],
  };

  try {
    const { data: parsed, modelUsed } = await runWithUserOrServerFreeKey({
      userApiKey: req.userApiKey,
      preferredModel: req.preferredModel,
      preferredVertexai: req.preferredVertexai,
      allowServerKey: req.allowServerKey,
      runner: async (client, model) => {
        const resp = await client.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            responseMimeType: 'application/json',
            responseSchema,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        return JSON.parse(resp.text || '{}');
      },
    });

    const rawBasis: any[] = Array.isArray(parsed?.legalBasisList) ? parsed.legalBasisList : [];
    const legalBasisList: MatchedLawCitation[] = rawBasis.map(item => {
      const candidateMatch =
        candidates.find(c => c.pdfPath && c.pdfPath === item?.portalPdfPath) ||
        matchCandidateByLawName(item?.lawName || item?.sectionRef || '', candidates);
      return {
        lawName: String(item?.lawName || candidateMatch?.pdfName || 'नेपाल कानुन'),
        sectionRef: String(item?.sectionRef || 'सम्बन्धित दफा'),
        reasonNepali: String(item?.reasonNepali || ''),
        portalPdfPath: String(item?.portalPdfPath || candidateMatch?.pdfPath || '') || undefined,
        portalPage: String(item?.portalPage || candidateMatch?.page || '१') || undefined,
      };
    });

    const detailedSections = Array.isArray(parsed?.detailedSections)
      ? parsed.detailedSections
          .map((s: any) => ({
            heading: String(s?.heading || '').trim(),
            body: String(s?.body || '').trim(),
          }))
          .filter((s: { heading: string; body: string }) => s.heading && s.body)
      : [];

    const baseObj: Omit<LegalReportResponse, 'fullFormattedMarkdown'> = {
      modelUsed: `${modelUsed} (निःशुल्क मोड)`,
      templateType,
      reportTitle: String(parsed?.reportTitle || `${topic} — ${templateTitle}`),
      referenceHeader: String(parsed?.referenceHeader || templateTitle),
      executiveSummary: String(parsed?.executiveSummary || ''),
      legalBasisList,
      detailedSections,
      checklistOrConditions: Array.isArray(parsed?.checklistOrConditions)
        ? parsed.checklistOrConditions.map((x: any) => String(x || '').trim()).filter(Boolean)
        : [],
      conclusionAndRecommendation: String(parsed?.conclusionAndRecommendation || ''),
      groundingSources,
      warnings,
    };

    return {
      ...baseObj,
      fullFormattedMarkdown: buildReportMarkdown(baseObj),
    };
  } catch (err: any) {
    return buildLocalFallbackReport(
      req,
      groundingSources,
      err?.message || 'AI कोटा वा जडान सीमित भएकोले निःशुल्क स्थानीय रिपोर्ट ढाँचाबाट प्रतिवेदन तयार गरियो।'
    );
  }
}

export interface ScannedHighlightLocateRequest {
  imageBase64: string;
  mimeType?: string;
  highlightText: string;
  pdfName?: string;
  pageNumber?: number;
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface ScannedHighlightLocateResponse {
  found: boolean;
  box2d?: [number, number, number, number];
  matchedText?: string;
  modelUsed: string;
}

export async function locatePdfHighlightInScannedPage(
  req: ScannedHighlightLocateRequest
): Promise<ScannedHighlightLocateResponse> {
  const cleanTarget = String(req.highlightText || '').trim();
  if (!cleanTarget || !req.imageBase64) {
    return { found: false, modelUsed: 'none' };
  }

  const rawBuf = decodeBase64Clean(req.imageBase64);
  if (rawBuf.length < 256 || rawBuf.length > 6 * 1024 * 1024) {
    return { found: false, modelUsed: 'size-guard' };
  }

  const safeMime =
    req.mimeType && /^image\/(jpeg|jpg|png|webp)$/i.test(req.mimeType)
      ? req.mimeType
      : 'image/jpeg';

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      found: { type: Type.BOOLEAN },
      matchedText: { type: Type.STRING },
      box_2d: {
        type: Type.ARRAY,
        items: { type: Type.NUMBER },
      },
    },
    required: ['found'],
  };

  const promptText = `You are inspecting a scanned Nepali legal PDF page image (${req.pdfName || 'PDF'}, page ${req.pageNumber || 1}).
Target section / heading to locate: "${cleanTarget}"

Instructions:
1. Scan the page carefully for the exact matching section/rule/schedule number and/or heading title matching "${cleanTarget}" (Devanagari numerals ०-९ and ASCII 0-9 are equivalent, e.g., "३४" == "34").
2. If found on this page, set "found": true, set "matchedText" to the heading text visible on the page, and set "box_2d" to [ymin, xmin, ymax, xmax] normalized in integer coordinates 0..1000 relative to the image.
3. Wrap ONLY the section number and heading title up to its colon (ः or :) or end of heading line — do NOT wrap the whole body paragraph underneath.
4. Ignore page headers/footers or passing mentions in another section's sentence if the actual section heading exists.
5. If this target heading does NOT appear on this page image, return { "found": false }.`;

  try {
    const { data: parsed, modelUsed } = await runWithUserOrServerFreeKey({
      userApiKey: req.userApiKey,
      preferredModel: sanitizeAllowedModel(req.preferredModel) || FAST_FREE_MODEL,
      preferredVertexai: req.preferredVertexai,
      allowServerKey: req.allowServerKey,
      runner: async (client, model) => {
        const resp = await client.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    data: rawBuf.toString('base64'),
                    mimeType: safeMime,
                  },
                },
                { text: promptText },
              ],
            },
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        });
        return JSON.parse(resp.text || '{}');
      },
    });

    const box = Array.isArray(parsed?.box_2d) ? parsed.box_2d.map(Number) : [];
    if (
      parsed?.found === true &&
      box.length === 4 &&
      box.every((n: number) => Number.isFinite(n))
    ) {
      const ymin = Math.max(0, Math.min(990, box[0]));
      const xmin = Math.max(0, Math.min(990, box[1]));
      const ymax = Math.max(ymin + 6, Math.min(1000, box[2]));
      const xmax = Math.max(xmin + 12, Math.min(1000, box[3]));
      return {
        found: true,
        box2d: [ymin, xmin, ymax, xmax],
        matchedText: String(parsed?.matchedText || cleanTarget).trim(),
        modelUsed,
      };
    }

    return {
      found: false,
      modelUsed,
    };
  } catch {
    return {
      found: false,
      modelUsed: 'error-fallback',
    };
  }
}

