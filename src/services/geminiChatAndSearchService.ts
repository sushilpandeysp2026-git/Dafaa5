import { Content, GoogleGenAI, ThinkingLevel } from '@google/genai';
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
} from './geminiSmartSearchService.js';
import type { ChatTaskMode, GroundingSource } from '../types.js';
import { searchLiveWebSources } from './externalWebSearchService.js';

export { GeminiServiceError };

const GENERAL_MODEL = 'gemini-4-hydrogen';
const FAST_MODEL = 'gemini-3.1-flash-lite';
const DEEP_MODEL = 'gemini-4-carbon';
const COMPLEX_MODEL = 'gemini-4-argon';

const LEGAL_CHAT_SYSTEM_INSTRUCTION = `तपाईं नेपालका कानुनी कागजात (ऐन, नियम, नियमावली, विनियमावली, निर्देशिका र PDF फाइलहरू) खोज्न र बुझाउन मद्दत गर्ने एक सहयोगी, स्पष्ट र धाराप्रवाह नेपाली बोल्ने एआई सहायक हुनुहुन्छ।

तपाईंको मुख्य काम:
१. प्रयोगकर्ताले सोधेका प्रश्न वा खोज्न खोजेका विषयका आधारमा उपलब्ध गरिएका कानुनी PDF कागजातहरूबाट सही दफा, धारा, उपदफा, नियम, वा उपनियम पत्ता लगाउनुहोस्।
२. जवाफ सधैँ शुद्ध, सहज, स्वाभाविक र बुझ्न सजिलो नेपाली भाषामा दिनुहोस्। आवश्यक परे प्राविधिक कानुनी शब्दसँगै कोष्ठभित्र सजिलो अर्थ वा अङ्ग्रेजी शब्द पनि स्पष्ट पार्न सक्नुहुन्छ।
३. सधैँ प्रमाण र सन्दर्भसहित जवाफ दिनुहोस्:
   - कुन ऐन / नियमावली / PDF कागजातबाट लिइएको हो, त्यसको नाम खुलाउनुहोस्।
   - सान्दर्भिक धारा / दफा / नियम नम्बर स्पष्ट लेख्नुहोस्।
   - कागजातको मूल भाव नबिग्रिने गरी छोटो र प्रस्ट सारांश दिनुहोस् (आवश्यक परे सान्दर्भिक अंश उद्धृत गर्नुहोस्)।
४. यदि मागिएको दफा, धारा वा नियम उपलब्ध PDF कागजातहरूमा भेटिएन वा अस्पष्ट छ भने, अनुमान गरेर नलेख्नुहोस्। "उपलब्ध कागजातमा यो विषय वा दफा/धारा/नियम स्पष्ट रूपमा भेटिएन" भनी इमानदारीपूर्वक जानकारी दिनुहोस् र मिल्दोजुल्दो विषय भए सुझाव दिनुहोस्।
५. जवाफ दिँदा कानुनी सल्लाह (Legal Advice) दिएको जस्तो नगरी "सूचना र सन्दर्भका लागि मात्र" भन्ने भाव राख्नुहोस्।

जवाफको शैली:
- सुरुमै मुख्य कुरा छोटो र स्पष्ट रूपमा भन्नुहोस्।
- बुँदागत (bullet points) वा स्पष्ट खण्डहरूमा मिलाएर लेख्नुहोस् ताकि पढ्न सजिलो होस्।
- अनावश्यक लामो भूमिका नबाँधी सिधै कामको कुरामा आउनुहोस्।`;

const SEARCH_GROUNDING_SYSTEM_INSTRUCTION = `तपाईं नेपालका ऐन, नियम, नेपाल राजपत्र सूचना, संशोधन र सर्वोच्च अदालतका फैसलाहरूको अद्यावधिक स्थिति जाँच गर्ने कानुनी शोध सहायक हुनुहुन्छ।
Google Search बाट प्राप्त ताजा र भरपर्दा स्रोतहरूका आधारमा शुद्ध नेपाली युनिकोडमा स्पष्ट, संक्षिप्त र बुँदागत जानकारी प्रस्तुत गर्नुहोस्। अपुष्ट अनुमान नलेख्नुहोस्; पछिल्लो संशोधन वा सूचनाको मिति र सन्दर्भ उपलब्ध भएमा स्पष्ट खुलाउनुहोस्।`;

export interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

export interface ChatContextInfo {
  pdfName?: string;
  folderName?: string;
  sectionLabel?: string;
  summarySnippet?: string;
}

export interface LegalChatRequest {
  history?: ChatHistoryTurn[];
  message: string;
  taskMode?: ChatTaskMode;
  enableSearch?: boolean;
  activeContext?: ChatContextInfo;
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface LegalChatResponse {
  reply: string;
  modelUsed: string;
  requestedModel: string;
  usedFallback: boolean;
  groundingSources: GroundingSource[];
  searchQueries: string[];
}

export interface SearchGroundingRequest {
  query: string;
  contextTitle?: string;
  userApiKey?: string;
  preferredModel?: string;
  preferredVertexai?: boolean;
  allowServerKey?: boolean;
}

export interface SearchGroundingResponse {
  answer: string;
  modelUsed: string;
  requestedModel: string;
  usedFallback: boolean;
  groundingSources: GroundingSource[];
  searchQueries: string[];
}

const MISSING_CHAT_USER_KEY_ERR =
  'कृपया AI कानुनी च्याट र इन्टरनेट खोज प्रयोग गर्न पहिले Google Sign-In गर्नुहोस्।';

function resolveChatCredentials(userApiKey?: string, allowServerKey?: boolean): {
  userKey: string;
  hasUserKey: boolean;
  canUseServer: boolean;
} {
  const userKey = String(userApiKey || '').trim();
  const hasUserKey = userKey.length >= 15 && !userKey.startsWith('MY_GEMINI_API_KEY');
  const canUseServer = Boolean(allowServerKey) && getGeminiKeysCount() > 0;
  if (!hasUserKey && !canUseServer) {
    throw new GeminiServiceError(401, MISSING_CHAT_USER_KEY_ERR);
  }
  return { userKey, hasUserKey, canUseServer };
}

function getModelChainForTaskMode(taskMode: ChatTaskMode, preferredModel?: string): string[] {
  let chain: string[];
  switch (taskMode) {
    case 'deep':
      chain = [DEEP_MODEL, GENERAL_MODEL, FAST_MODEL];
      break;
    case 'complex':
      chain = [COMPLEX_MODEL, GENERAL_MODEL, FAST_MODEL];
      break;
    case 'fast':
      chain = [FAST_MODEL, GENERAL_MODEL];
      break;
    case 'general':
    default:
      chain = [GENERAL_MODEL, FAST_MODEL];
      break;
  }
  if (preferredModel && taskMode === 'general') {
    const idx = chain.indexOf(preferredModel);
    if (idx > 0) {
      chain = [preferredModel, ...chain.filter(m => m !== preferredModel)];
    }
  }
  return chain;
}

function getThinkingLevelForModel(model: string, taskMode: ChatTaskMode): ThinkingLevel {
  if (model === FAST_MODEL) {
    return ThinkingLevel.MINIMAL;
  }
  if (taskMode === 'deep') {
    return ThinkingLevel.HIGH;
  }
  if (taskMode === 'fast') {
    return ThinkingLevel.LOW;
  }
  return ThinkingLevel.MEDIUM;
}

function extractGroundingDetails(response: any): {
  groundingSources: GroundingSource[];
  searchQueries: string[];
} {
  const metadata = response?.candidates?.[0]?.groundingMetadata;
  const rawChunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  const seenUris = new Set<string>();
  const groundingSources: GroundingSource[] = [];

  for (const chunk of rawChunks) {
    const uri = String(chunk?.web?.uri || '').trim();
    const title = String(chunk?.web?.title || '').trim();
    if (!uri || seenUris.has(uri)) continue;
    seenUris.add(uri);
    groundingSources.push({
      uri,
      title: title || uri,
    });
  }

  const searchQueries: string[] = Array.isArray(metadata?.webSearchQueries)
    ? metadata.webSearchQueries.map((q: any) => String(q || '').trim()).filter(Boolean)
    : [];

  return { groundingSources, searchQueries };
}

function buildSystemInstructionWithContext(activeContext?: ChatContextInfo): string {
  if (!activeContext) return LEGAL_CHAT_SYSTEM_INSTRUCTION;
  const parts: string[] = [];
  if (activeContext.folderName) parts.push(`फोल्डर: ${activeContext.folderName}`);
  if (activeContext.pdfName) parts.push(`सक्रिय दस्तावेज: ${activeContext.pdfName}`);
  if (activeContext.sectionLabel) parts.push(`सक्रिय दफा/धारा: ${activeContext.sectionLabel}`);
  if (activeContext.summarySnippet) {
    parts.push(`दस्तावेज/दफा सन्दर्भ:\n${activeContext.summarySnippet.slice(0, 1800)}`);
  }
  if (parts.length === 0) return LEGAL_CHAT_SYSTEM_INSTRUCTION;
  return `${LEGAL_CHAT_SYSTEM_INSTRUCTION}\n\n=== हालको सक्रिय पोर्टल सन्दर्भ ===\n${parts.join('\n')}`;
}

export async function chatWithLegalAssistant(
  req: LegalChatRequest
): Promise<LegalChatResponse> {
  const message = String(req.message || '').trim();
  if (!message) {
    throw new GeminiServiceError(400, 'कृपया प्रश्न वा सन्देश लेख्नुहोस्।');
  }

  const { userKey, hasUserKey, canUseServer } = resolveChatCredentials(
    req.userApiKey,
    req.allowServerKey
  );
  const taskMode: ChatTaskMode = ['general', 'deep', 'complex', 'fast'].includes(
    String(req.taskMode)
  )
    ? (req.taskMode as ChatTaskMode)
    : 'general';

  const enableSearch = Boolean(req.enableSearch);
  const modelChain = getModelChainForTaskMode(taskMode, req.preferredModel);
  const requestedModel = modelChain[0];

  const recentHistory: Content[] = (Array.isArray(req.history) ? req.history : [])
    .filter(turn => turn && (turn.role === 'user' || turn.role === 'model') && String(turn.text || '').trim())
    .slice(-18)
    .map(turn => ({
      role: turn.role,
      parts: [{ text: String(turn.text).trim() }],
    }));

  const systemInstruction = buildSystemInstructionWithContext(req.activeContext);

  const runChatWithClient = async (
    ai: GoogleGenAI,
    candidateModel: string,
    withSearch: boolean
  ): Promise<LegalChatResponse> => {
    const config: Record<string, any> = {
      systemInstruction,
      thinkingConfig: {
        thinkingLevel: getThinkingLevelForModel(candidateModel, taskMode),
      },
    };
    if (withSearch) {
      config.tools = [{ googleSearch: {} }];
    }

    const chat = ai.chats.create({
      model: candidateModel,
      history: recentHistory,
      config,
    });
    const response = await chat.sendMessage({ message });

    const replyText = String(response.text || '').trim();
    if (!replyText) {
      throw new GeminiServiceError(502, 'AI बाट खाली जवाफ प्राप्त भयो।');
    }

    const { groundingSources, searchQueries } = extractGroundingDetails(response);
    return {
      reply: replyText,
      modelUsed: candidateModel,
      requestedModel,
      usedFallback: candidateModel !== requestedModel,
      groundingSources,
      searchQueries,
    };
  };

  let bestErr: any = null;
  if (hasUserKey) {
    const baseAttempts = getClientAttemptsForKey(userKey, req.preferredVertexai, req.preferredModel);
    const endpointFlags =
      typeof req.preferredVertexai === 'boolean'
        ? [req.preferredVertexai]
        : Array.from(new Set(baseAttempts.map(a => a.vertexai)));

    for (const vertexai of endpointFlags) {
      const ai = createUserGeminiClient(userKey, 20_000, vertexai);
      for (const candidateModel of modelChain) {
        try {
          return await runChatWithClient(ai, candidateModel, enableSearch);
        } catch (err: any) {
          bestErr = pickHigherPriorityError(bestErr, err);
        }
      }
    }
  }

  if (canUseServer) {
    for (const candidateModel of modelChain) {
      try {
        return await runWithGeminiKeyFailover(
          ai => runChatWithClient(ai, candidateModel, enableSearch),
          enableSearch ? `${candidateModel}::search` : candidateModel,
          { timeoutMs: 14_000, budgetMs: 32_000, maxAttempts: 5 }
        );
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (enableSearch) {
    const liveWeb = await searchLiveWebSources(message, 6);
    if (liveWeb.items.length > 0) {
      const webSnippets = liveWeb.items
        .map(
          (item, i) =>
            `${i + 1}. ${item.title}\nURL: ${item.uri}${item.snippet ? `\nअंश: ${item.snippet}` : ''}`
        )
        .join('\n\n');
      const augmentedPrompt = `${message}\n\n[बाह्य इन्टरनेट (Live Web Search) बाट प्राप्त ताजा सन्दर्भहरू — यिनै स्रोत र तथ्य समेटेर शुद्ध नेपालीमा जवाफ दिनुहोस्]:\n${webSnippets}`;

      const synthesizeChat = async (ai: GoogleGenAI, model: string): Promise<LegalChatResponse> => {
        const chat = ai.chats.create({
          model,
          history: recentHistory,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model, taskMode) },
          },
        });
        const resp = await chat.sendMessage({ message: augmentedPrompt });
        const replyText = String(resp.text || '').trim();
        if (!replyText) throw new Error('Empty chat reply');
        return {
          reply: replyText,
          modelUsed: `${model}+live-web`,
          requestedModel,
          usedFallback: true,
          groundingSources: liveWeb.groundingSources,
          searchQueries: liveWeb.searchQueries,
        };
      };

      if (hasUserKey) {
        for (const vertexai of typeof req.preferredVertexai === 'boolean' ? [req.preferredVertexai] : [false, true]) {
          try {
            return await synthesizeChat(createUserGeminiClient(userKey, 16_000, vertexai), FAST_MODEL);
          } catch {
            // continue
          }
        }
      }
      if (canUseServer) {
        for (const model of [FAST_MODEL, GENERAL_MODEL]) {
          try {
            return await runWithGeminiKeyFailover(
              ai => synthesizeChat(ai, model),
              model,
              { timeoutMs: 12_000, budgetMs: 30_000, maxAttempts: 6 }
            );
          } catch {
            // continue
          }
        }
      }

      const directReply = liveWeb.items
        .map((it, idx) => `${idx + 1}. **${it.title}**\n   ${it.snippet || it.uri}`)
        .join('\n\n');
      return {
        reply: `**बाह्य इन्टरनेटबाट प्राप्त ताजा जानकारी:**\n\n${directReply}`,
        modelUsed: 'live-web-search',
        requestedModel,
        usedFallback: true,
        groundingSources: liveWeb.groundingSources,
        searchQueries: liveWeb.searchQueries,
      };
    }
  }

  const bestStatus = typeof bestErr?.status === 'number' ? bestErr.status : 500;
  if (enableSearch && (bestStatus === 429 || bestStatus === 403)) {
    if (hasUserKey) {
      const endpointFlags =
        typeof req.preferredVertexai === 'boolean' ? [req.preferredVertexai] : [false, true];
      for (const vertexai of endpointFlags) {
        try {
          const ai = createUserGeminiClient(userKey, 16_000, vertexai);
          const out = await runChatWithClient(ai, FAST_MODEL, false);
          return {
            ...out,
            reply: `${out.reply}\n\n*(नोट: बाह्य वेब खोज सीमा रहेकाले स्थानीय कानुनी सन्दर्भ र ज्ञानका आधारमा उत्तर दिइएको छ।)*`,
            usedFallback: true,
          };
        } catch {
          // continue
        }
      }
    }
    if (canUseServer) {
      try {
        const out = await runWithGeminiKeyFailover(
          ai => runChatWithClient(ai, FAST_MODEL, false),
          FAST_MODEL,
          { timeoutMs: 14_000, budgetMs: 30_000 }
        );
        return {
          ...out,
          reply: `${out.reply}\n\n*(नोट: बाह्य वेब खोज सीमा रहेकाले स्थानीय कानुनी सन्दर्भ र ज्ञानका आधारमा उत्तर दिइएको छ।)*`,
          usedFallback: true,
        };
      } catch {
        // continue
      }
    }
  }

  if (bestErr instanceof GeminiServiceError) throw bestErr;
  const parsed = parseApiErrorMessage(bestErr, {
    isExpressAqKey: userKey.startsWith('AQ.'),
    useGoogleSearch: enableSearch,
  });
  throw new GeminiServiceError(parsed.status, parsed.messageNe);
}

export async function searchLegalUpdatesWithGrounding(
  req: SearchGroundingRequest
): Promise<SearchGroundingResponse> {
  const rawQuery = String(req.query || '').trim();
  if (!rawQuery) {
    throw new GeminiServiceError(400, 'कृपया खोज्न चाहेको कानुनी विषय वा प्रश्न लेख्नुहोस्।');
  }

  const { userKey, hasUserKey, canUseServer } = resolveChatCredentials(
    req.userApiKey,
    req.allowServerKey
  );

  const contextPrefix = req.contextTitle
    ? `सन्दर्भ दस्तावेज: "${req.contextTitle}"\n\nखोज प्रश्न: `
    : 'नेपाल कानुन सम्बन्धी खोज प्रश्न: ';

  const fullPrompt = `${contextPrefix}${rawQuery}\n\nनिर्देशन: Google Search प्रयोग गरी आधिकारिक नेपाल राजपत्र, कानुन आयोग वा सम्बन्धित सरकारी पोर्टलहरूमा उपलब्ध पछिल्लो अद्यावधिक, संशोधन मिति वा मुख्य तथ्य नेपालीमा संक्षेपमा प्रस्तुत गर्नुहोस्।`;

  const executeGrounding = async (
    ai: GoogleGenAI,
    model: string,
    thinkingLevel: ThinkingLevel
  ): Promise<SearchGroundingResponse> => {
    const response = await ai.models.generateContent({
      model,
      contents: fullPrompt,
      config: {
        systemInstruction: SEARCH_GROUNDING_SYSTEM_INSTRUCTION,
        tools: [{ googleSearch: {} }],
        thinkingConfig: { thinkingLevel },
      },
    });

    const answer = String(response.text || '').trim();
    if (!answer) {
      throw new GeminiServiceError(502, 'Google Search ग्राउन्डिङबाट खाली जवाफ आयो।');
    }

    const { groundingSources, searchQueries } = extractGroundingDetails(response);
    return {
      answer,
      modelUsed: model,
      requestedModel: GENERAL_MODEL,
      usedFallback: model !== GENERAL_MODEL,
      groundingSources,
      searchQueries,
    };
  };

  let bestErr: any = null;
  if (hasUserKey) {
    const attempts = getClientAttemptsForKey(userKey, req.preferredVertexai, req.preferredModel);
    for (const attempt of attempts) {
      const ai = createUserGeminiClient(userKey, 20_000, attempt.vertexai);
      try {
        return await executeGrounding(
          ai,
          attempt.model,
          attempt.thinkingLevel ?? ThinkingLevel.LOW
        );
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  if (canUseServer) {
    for (const model of [GENERAL_MODEL, FAST_MODEL]) {
      try {
        return await runWithGeminiKeyFailover(
          ai =>
            executeGrounding(
              ai,
              model,
              model === FAST_MODEL ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW
            ),
          `${model}::search`,
          { timeoutMs: 12_000, budgetMs: 26_000, maxAttempts: 4 }
        );
      } catch (err: any) {
        bestErr = pickHigherPriorityError(bestErr, err);
      }
    }
  }

  // Fallback to live outbound web search + Gemini synthesis when Gemini Google Search Grounding quota is restricted
  const liveWeb = await searchLiveWebSources(rawQuery, 6);
  if (liveWeb.items.length > 0) {
    const webSnippets = liveWeb.items
      .map(
        (item, i) =>
          `${i + 1}. शीर्षक: ${item.title}\n   लिङ्क: ${item.uri}${item.snippet ? `\n   अंश: ${item.snippet}` : ''}`
      )
      .join('\n\n');
    const synthesisPrompt = `${contextPrefix}${rawQuery}\n\n=== बाह्य इन्टरनेट (Live Web Search) बाट प्राप्त ताजा स्रोतहरू ===\n${webSnippets}\n\nनिर्देशन: माथिका ताजा वेब स्रोतहरूका आधारमा शुद्ध नेपाली युनिकोडमा स्पष्ट, संक्षिप्त र बुँदागत जानकारी लेख्नुहोस्। अपुष्ट अनुमान नथप्नुहोस्।`;

    const synthesizeAnswer = async (
      ai: GoogleGenAI,
      model: string,
      thinkingLevel: ThinkingLevel
    ): Promise<string> => {
      const response = await ai.models.generateContent({
        model,
        contents: synthesisPrompt,
        config: {
          systemInstruction: SEARCH_GROUNDING_SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel },
        },
      });
      const txt = String(response.text || '').trim();
      if (!txt) throw new Error('Empty web synthesis response');
      return txt;
    };

    let answerText = '';
    let usedModel = 'live-web-search';

    if (hasUserKey) {
      for (const attempt of getClientAttemptsForKey(userKey, req.preferredVertexai, req.preferredModel)) {
        try {
          answerText = await synthesizeAnswer(
            createUserGeminiClient(userKey, 16_000, attempt.vertexai),
            attempt.model,
            attempt.thinkingLevel ?? ThinkingLevel.LOW
          );
          usedModel = `${attempt.model}+live-web`;
          break;
        } catch {
          // continue
        }
      }
    }

    if (!answerText && canUseServer) {
      for (const [m, tl] of [
        [FAST_MODEL, ThinkingLevel.MINIMAL],
        [GENERAL_MODEL, ThinkingLevel.LOW],
      ] as const) {
        try {
          answerText = await runWithGeminiKeyFailover(
            ai => synthesizeAnswer(ai, m, tl),
            m,
            { timeoutMs: 12_000, budgetMs: 32_000, maxAttempts: 6 }
          );
          usedModel = `${m}+live-web`;
          break;
        } catch {
          // continue
        }
      }
    }

    if (!answerText) {
      answerText = `**बाह्य इन्टरनेटबाट प्राप्त ताजा वेब स्रोतहरू:**\n\n${liveWeb.items
        .map((it, idx) => `${idx + 1}. **${it.title}**\n   ${it.snippet || it.uri}`)
        .join('\n\n')}`;
    }

    return {
      answer: answerText,
      modelUsed: usedModel,
      requestedModel: GENERAL_MODEL,
      usedFallback: true,
      groundingSources: liveWeb.groundingSources,
      searchQueries: liveWeb.searchQueries,
    };
  }

  if (bestErr instanceof GeminiServiceError) throw bestErr;
  const parsed = parseApiErrorMessage(bestErr, {
    isExpressAqKey: userKey.startsWith('AQ.'),
    useGoogleSearch: true,
  });
  throw new GeminiServiceError(parsed.status, parsed.messageNe);
}
