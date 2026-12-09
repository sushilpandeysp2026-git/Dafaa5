import type { SabdakoshEntry } from '../types.js';

export interface ParsedSabdakoshResult {
  entries: SabdakoshEntry[];
  format: 'text' | 'json';
}

function makeStableEntryId(word: string, index: number): string {
  const cleanWord = String(word || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .slice(0, 36);
  let hash = 2166136261;
  for (let i = 0; i < cleanWord.length; i++) {
    hash ^= cleanWord.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `sk_${hex}_${index}`;
}

function normalizeEntry(raw: any, index: number, defaults?: { pdfName?: string; pdfPath?: string }): SabdakoshEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const word = String(raw.word || raw['शब्द'] || '').normalize('NFC').trim();
  const meaningNepali = String(
    raw.meaningNepali || raw.meaning || raw['अर्थ'] || raw['परिभाषा'] || ''
  )
    .normalize('NFC')
    .trim();

  if (!word || !meaningNepali) return null;

  const id = String(raw.id || '').trim() || makeStableEntryId(word, index);
  const entry: SabdakoshEntry = {
    id,
    word,
    meaningNepali,
  };

  const romanized = String(raw.romanized || raw.roman || raw['रोमन'] || '').trim();
  const englishTerm = String(raw.englishTerm || raw.english || raw['अंग्रेजी'] || raw['अङ्ग्रेजी'] || '').trim();
  const category = String(raw.category || raw['वर्ग'] || '').trim();
  const referenceLaw = String(raw.referenceLaw || raw.reference || raw['सन्दर्भ'] || '').trim();
  const page = String(raw.page || raw['पृष्ठ'] || '').trim();
  const pdfName = String(raw.pdfName || defaults?.pdfName || '').trim();
  const pdfPath = String(raw.pdfPath || defaults?.pdfPath || '').trim();

  if (romanized) entry.romanized = romanized;
  if (englishTerm) entry.englishTerm = englishTerm;
  if (category) entry.category = category;
  if (referenceLaw) entry.referenceLaw = referenceLaw;
  if (page) entry.page = page;
  if (pdfName) entry.pdfName = pdfName;
  if (pdfPath) entry.pdfPath = pdfPath;

  if (Array.isArray(raw.examples)) {
    const cleanEx = raw.examples.map((x: any) => String(x || '').trim()).filter(Boolean);
    if (cleanEx.length > 0) entry.examples = cleanEx;
  } else if (typeof raw.examples === 'string' && raw.examples.trim()) {
    entry.examples = raw.examples
      .split(/[;\n|]+/)
      .map((x: string) => x.trim())
      .filter(Boolean);
  }

  return entry;
}

function tryParseJsonFormat(trimmed: string): SabdakoshEntry[] | null {
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!unfenced.startsWith('{') && !unfenced.startsWith('[')) {
    return null;
  }

  try {
    const parsed = JSON.parse(unfenced);
    const defaults = !Array.isArray(parsed) && parsed && typeof parsed === 'object'
      ? {
          pdfName: String(parsed.sourcePdfName || '').trim() || undefined,
          pdfPath: String(parsed.sourcePdfPath || '').trim() || undefined,
        }
      : undefined;

    const rawList: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.entries)
      ? parsed.entries
      : parsed && typeof parsed === 'object' && (parsed.word || parsed['शब्द'])
      ? [parsed]
      : [];

    const out: SabdakoshEntry[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const normalized = normalizeEntry(rawList[i], i, defaults);
      if (normalized) out.push(normalized);
    }
    return out;
  } catch {
    return null;
  }
}

export function parseSabdakoshInput(raw: string): ParsedSabdakoshResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { entries: [], format: 'text' };
  }

  const jsonEntries = tryParseJsonFormat(trimmed);
  if (jsonEntries !== null) {
    return { entries: jsonEntries, format: 'json' };
  }

  // Normalize block separators: "---" lines OR repeated "शब्द:" headers
  const normalizedLines = trimmed
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:text|txt|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .split('\n');

  const blocks: string[][] = [];
  let currentBlock: string[] = [];

  for (const line of normalizedLines) {
    const t = line.trim();
    if (/^[-–—]{3,}$/.test(t)) {
      if (currentBlock.length > 0) {
        blocks.push(currentBlock);
        currentBlock = [];
      }
      continue;
    }
    if (/^(?:शब्द|Word)\s*[:：\-]/i.test(t) && currentBlock.some(l => /^(?:अर्थ|Meaning)\s*[:：\-]/i.test(l.trim()))) {
      blocks.push(currentBlock);
      currentBlock = [line];
      continue;
    }
    if (t) {
      currentBlock.push(line);
    }
  }
  if (currentBlock.length > 0) {
    blocks.push(currentBlock);
  }

  const entries: SabdakoshEntry[] = [];

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const lines = blocks[bIdx];
    const draft: Record<string, string> = {};
    let activeKey: string | null = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const fieldMatch = line.match(
        /^(?:[-*•]\s*)?(शब्द|Word|रोमन|Roman|romanized|अंग्रेजी|अङ्ग्रेजी|English|englishTerm|पृष्ठ|पृ\.?|Page|सन्दर्भ|संदर्भ|Reference|referenceLaw|वर्ग|Category|उदाहरण|Examples?|अर्थ|परिभाषा|Meaning|meaningNepali)\s*[:：]\s*(.*)$/i
      );

      if (fieldMatch) {
        const label = fieldMatch[1].toLowerCase();
        const val = fieldMatch[2].trim();
        if (label === 'शब्द' || label === 'word') activeKey = 'word';
        else if (label === 'रोमन' || label === 'roman' || label === 'romanized') activeKey = 'romanized';
        else if (label === 'अंग्रेजी' || label === 'अङ्ग्रेजी' || label === 'english' || label === 'englishterm') activeKey = 'englishTerm';
        else if (label.startsWith('पृ') || label === 'page') activeKey = 'page';
        else if (label === 'सन्दर्भ' || label === 'संदर्भ' || label === 'reference' || label === 'referencelaw') activeKey = 'referenceLaw';
        else if (label === 'वर्ग' || label === 'category') activeKey = 'category';
        else if (label === 'उदाहरण' || label.startsWith('example')) activeKey = 'examples';
        else activeKey = 'meaningNepali';

        if (val) {
          draft[activeKey] = draft[activeKey] ? `${draft[activeKey]} ${val}` : val;
        }
      } else if (activeKey) {
        draft[activeKey] = draft[activeKey] ? `${draft[activeKey]} ${line}` : line;
      }
    }

    const entry = normalizeEntry(draft, bIdx);
    if (entry) {
      entries.push(entry);
    }
  }

  return { entries, format: 'text' };
}

export function formatSabdakoshEntriesAsText(entries: SabdakoshEntry[]): string {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .map(entry => {
      const lines: string[] = [`शब्द: ${entry.word}`];
      if (entry.romanized) lines.push(`रोमन: ${entry.romanized}`);
      if (entry.englishTerm) lines.push(`अंग्रेजी: ${entry.englishTerm}`);
      if (entry.page) lines.push(`पृष्ठ: ${entry.page}`);
      if (entry.referenceLaw || entry.pdfName) {
        lines.push(`सन्दर्भ: ${entry.referenceLaw || entry.pdfName}`);
      }
      if (entry.category) lines.push(`वर्ग: ${entry.category}`);
      lines.push(`अर्थ: ${entry.meaningNepali}`);
      if (Array.isArray(entry.examples) && entry.examples.length > 0) {
        lines.push(`उदाहरण: ${entry.examples.join('; ')}`);
      }
      return lines.join('\n');
    })
    .join('\n---\n');
}
