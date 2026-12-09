// Persistent user memory for TTS & Voice Assistant (stored locally across sessions)

export interface VoiceMemoryTurn {
  transcript: string;
  replySummary: string;
  pdfPath?: string;
  pdfName?: string;
  page?: string;
  timestamp: string;
}

export interface VoiceUserMemory {
  userName?: string;
  userRole?: string;
  preferredBriefness?: 'brief' | 'detailed';
  lastPdfPath?: string;
  lastPdfName?: string;
  lastPage?: string;
  recentTopics: string[];
  recentTurns: VoiceMemoryTurn[];
  customNotes: string[];
  updatedAt: string;
}

const VOICE_MEMORY_STORAGE_KEY = 'nepal_legal_voice_memory_v1';
const VOICE_MEMORY_EVENT = 'nepal_legal_voice_memory_changed_v1';

const MAX_RECENT_TURNS = 12;
const MAX_RECENT_TOPICS = 10;
const MAX_CUSTOM_NOTES = 8;

function createEmptyVoiceMemory(): VoiceUserMemory {
  return {
    recentTopics: [],
    recentTurns: [],
    customNotes: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getStoredVoiceMemory(): VoiceUserMemory {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createEmptyVoiceMemory();
  }
  try {
    const raw = localStorage.getItem(VOICE_MEMORY_STORAGE_KEY);
    if (!raw) return createEmptyVoiceMemory();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createEmptyVoiceMemory();
    return {
      userName: typeof parsed.userName === 'string' ? parsed.userName : undefined,
      userRole: typeof parsed.userRole === 'string' ? parsed.userRole : undefined,
      preferredBriefness:
        parsed.preferredBriefness === 'brief' || parsed.preferredBriefness === 'detailed'
          ? parsed.preferredBriefness
          : undefined,
      lastPdfPath: typeof parsed.lastPdfPath === 'string' ? parsed.lastPdfPath : undefined,
      lastPdfName: typeof parsed.lastPdfName === 'string' ? parsed.lastPdfName : undefined,
      lastPage: typeof parsed.lastPage === 'string' ? parsed.lastPage : undefined,
      recentTopics: Array.isArray(parsed.recentTopics)
        ? parsed.recentTopics.filter((x: any) => typeof x === 'string' && x.trim()).slice(0, MAX_RECENT_TOPICS)
        : [],
      recentTurns: Array.isArray(parsed.recentTurns)
        ? parsed.recentTurns.slice(-MAX_RECENT_TURNS)
        : [],
      customNotes: Array.isArray(parsed.customNotes)
        ? parsed.customNotes.filter((x: any) => typeof x === 'string' && x.trim()).slice(0, MAX_CUSTOM_NOTES)
        : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createEmptyVoiceMemory();
  }
}

export function saveStoredVoiceMemory(memory: VoiceUserMemory): VoiceUserMemory {
  const next: VoiceUserMemory = {
    ...memory,
    recentTopics: memory.recentTopics.slice(0, MAX_RECENT_TOPICS),
    recentTurns: memory.recentTurns.slice(-MAX_RECENT_TURNS),
    customNotes: memory.customNotes.slice(0, MAX_CUSTOM_NOTES),
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(VOICE_MEMORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota failures
  }
  try {
    window.dispatchEvent(new CustomEvent<VoiceUserMemory>(VOICE_MEMORY_EVENT, { detail: next }));
  } catch {
    // ignore event dispatch errors
  }
  return next;
}

export function clearStoredVoiceMemory(): VoiceUserMemory {
  const empty = createEmptyVoiceMemory();
  try {
    localStorage.removeItem(VOICE_MEMORY_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    window.dispatchEvent(new CustomEvent<VoiceUserMemory>(VOICE_MEMORY_EVENT, { detail: empty }));
  } catch {
    // ignore
  }
  return empty;
}

/**
 * Extracts explicit user preferences / identity / custom reminders from a voice utterance.
 */
export function extractMemorySignalsFromTranscript(
  transcript: string,
  current: VoiceUserMemory
): { updated: VoiceUserMemory; capturedNote?: string } {
  const clean = String(transcript || '').trim();
  if (!clean) return { updated: current };

  const next: VoiceUserMemory = {
    ...current,
    recentTopics: [...current.recentTopics],
    recentTurns: [...current.recentTurns],
    customNotes: [...current.customNotes],
  };
  let capturedNote: string | undefined;

  // Name detection: "मेरो नाम राम शर्मा हो" / "My name is Sita"
  const neNameMatch = clean.match(/(?:मेरो\s+नाम)\s+([^\n।,?!]{2,32}?)\s+(?:हो|छ)(?=$|[।,?!\s])/i);
  const enNameMatch = clean.match(/(?:my\s+name\s+is)\s+([a-zA-Z][a-zA-Z\s]{1,30})(?=$|[.,?!])/i);
  if (neNameMatch?.[1]) {
    next.userName = neNameMatch[1].trim();
    capturedNote = `तपाईंको नाम “${next.userName}” सम्झिएँ।`;
  } else if (enNameMatch?.[1]) {
    next.userName = enNameMatch[1].trim();
    capturedNote = `Remembered your name as ${next.userName}.`;
  }

  // Role detection: "म मालपोत / नापी / अमिन / कानुन व्यवसायी / कर्मचारी हुँ"
  const roleMatch = clean.match(
    /म\s+([^\n।,?!]{2,36}?(?:कर्मचारी|अधिकृत|अमिन|नापी|मालपोत|वकिल|अधिवक्ता|अध्यक्ष|सदस्य|सेवाग्राही))\s+(?:हुँ|हूँ|छु)/i
  );
  if (roleMatch?.[1]) {
    next.userRole = roleMatch[1].trim();
    capturedNote = `तपाईंको भूमिका “${next.userRole}” सम्झिएँ।`;
  }

  // Briefness preference
  if (/(?:छोटोमा|संक्षेपमा|थोरैमा)\s*(?:सुनाऊ|भन्नुहोस्|भन)/i.test(clean)) {
    next.preferredBriefness = 'brief';
    capturedNote = 'अबदेखि उत्तर छोटो र छरितो रूपमा सुनाइनेछ।';
  } else if (/(?:विस्तारमा|पूरा|डिटेलमा)\s*(?:सुनाऊ|भन्नुहोस्|भन)/i.test(clean)) {
    next.preferredBriefness = 'detailed';
    capturedNote = 'अबदेखि उत्तर विस्तारपूर्वक सुनाइनेछ।';
  }

  // Explicit remember command: "यो सम्झिराख ..." / "मेमोरीमा राख ..." / "remember that ..."
  const rememberNe = clean.match(
    /(?:यो\s*(?:कुरा\s*)?(?:सम्झिराख|सम्झनुहोस्|याद\s*राख|मेमोरीमा\s*राख)|मेरो\s+टिप्पणी)\s*[:\-]?\s*(.+)$/i
  );
  const rememberEn = clean.match(/(?:remember\s+that|note\s+this)\s*[:\-]?\s*(.+)$/i);
  const rawNote = (rememberNe?.[1] || rememberEn?.[1] || '').trim();
  if (rawNote && rawNote.length >= 4 && !/मेरो\s+स्मृति/i.test(rawNote)) {
    next.customNotes = [rawNote, ...next.customNotes.filter(n => n !== rawNote)].slice(
      0,
      MAX_CUSTOM_NOTES
    );
    capturedNote = rememberNe
      ? `“${rawNote}” स्मृतिमा सुरक्षित गरियो।`
      : `Saved to memory: "${rawNote}".`;
  }

  return { updated: next, capturedNote };
}

export function recordVoiceInteraction(params: {
  transcript: string;
  replyText: string;
  pdfPath?: string;
  pdfName?: string;
  page?: string;
}): VoiceUserMemory {
  const current = getStoredVoiceMemory();
  const { updated } = extractMemorySignalsFromTranscript(params.transcript, current);

  const cleanQ = String(params.transcript || '').trim();
  const cleanReply = String(params.replyText || '').replace(/\s+/g, ' ').trim();

  if (cleanQ && !/(?:मेरो\s*स्मृति|मेमोरी\s*(?:मेटाऊ|सफा|देखाऊ))/i.test(cleanQ)) {
    updated.recentTurns.push({
      transcript: cleanQ.slice(0, 180),
      replySummary: cleanReply.slice(0, 220),
      ...(params.pdfPath ? { pdfPath: params.pdfPath } : {}),
      ...(params.pdfName ? { pdfName: params.pdfName } : {}),
      ...(params.page ? { page: params.page } : {}),
      timestamp: new Date().toISOString(),
    });
    updated.recentTopics = [
      cleanQ.slice(0, 70),
      ...updated.recentTopics.filter(t => t !== cleanQ.slice(0, 70)),
    ].slice(0, MAX_RECENT_TOPICS);
  }

  if (params.pdfPath) {
    updated.lastPdfPath = params.pdfPath;
  }
  if (params.pdfName) {
    updated.lastPdfName = params.pdfName;
  }
  if (params.page) {
    updated.lastPage = params.page;
  }

  return saveStoredVoiceMemory(updated);
}

/**
 * Formats a compact prompt context string so Gemini or local commands know recent conversation history & preferences.
 */
export function buildVoiceMemoryPromptContext(memory?: VoiceUserMemory): string {
  const mem = memory || getStoredVoiceMemory();
  const lines: string[] = [];
  if (mem.userName) lines.push(`- User Name: ${mem.userName}`);
  if (mem.userRole) lines.push(`- User Role: ${mem.userRole}`);
  if (mem.preferredBriefness) lines.push(`- Answer Length Preference: ${mem.preferredBriefness}`);
  if (mem.lastPdfName || mem.lastPdfPath) {
    lines.push(
      `- Last Opened Document: ${mem.lastPdfName || mem.lastPdfPath} (Page ${mem.lastPage || '1'})`
    );
  }
  if (mem.customNotes.length > 0) {
    lines.push(`- Saved User Notes: ${mem.customNotes.slice(0, 4).join(' | ')}`);
  }
  if (mem.recentTurns.length > 0) {
    const historyStr = mem.recentTurns
      .slice(-4)
      .map(t => `U: "${t.transcript}" -> A: "${t.replySummary.slice(0, 110)}"`)
      .join('\n  ');
    lines.push(`- Recent Voice Conversation Memory:\n  ${historyStr}`);
  }
  return lines.join('\n');
}
