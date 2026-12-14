import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  analyzeLegalQueryIntent,
  syncDynamicRomanSynonyms,
  transliterateRomanQuestionTokens,
} from './legalQueryIntent';
import {
  foldNepaliPhonetic,
  normalizeSearchText,
  toAsciiDigits,
} from './legalSearch';
import {
  canonicalDedupDocKey,
  canonicalPdfKey,
  getDisplaySectionId,
  isAnusuchiRow,
} from './urlUtils';
import { normalizeSectionLookupKey } from './summaryDocIds';

export type SearchQaSource = 'voice' | 'quickfinder' | 'folder' | 'card' | 'benchmark';
export type SearchQualityStatus = 'good' | 'fair' | 'weak' | 'failed';
export type SearchUserRating = 'good' | 'bad' | null;

export interface LearnedSynonymPair {
  roman: string;
  deva: string;
}

export interface SearchQaCorrection {
  expectedPdfPath?: string;
  expectedPdfName?: string;
  expectedSection?: string;
  addedSynonyms?: LearnedSynonymPair[];
  note?: string;
}

export interface SearchQaLogEntry {
  id: string;
  timestamp: string;
  source: SearchQaSource;
  query: string;
  normalizedQuery: string;
  scopeBadge: string;
  scopeTier?: number;
  matchedPdfPath?: string;
  matchedPdfName?: string;
  matchedSection?: string;
  matchedUpdafa?: string;
  itemCount: number;
  summaryPreview: string;
  autoScore: number;
  status: SearchQualityStatus;
  diagnosticNe: string;
  suggestionNe: string;
  unmappedRomanTokens: string[];
  elapsedMs?: number;
  userRating: SearchUserRating;
  correction?: SearchQaCorrection;
  improvedAfterFix?: boolean;
}

export type SelfLearningRuleKind = 'synonym' | 'boost' | 'demote';

export interface SelfLearningRule {
  id: string;
  kind: SelfLearningRuleKind;
  labelNe: string;
  romanAlias?: string;
  devaTarget?: string;
  patternNorm: string;
  queryTokens: string[];
  targetPdfPath?: string;
  targetPdfName?: string;
  targetSectionId?: string;
  weightDelta: number;
  createdBy: 'user-feedback' | 'auto-rule' | 'admin';
  createdAt: string;
  hitCount: number;
  enabled: boolean;
}

export interface QualitySignalBreakdown {
  scopeScore: number;
  topicCoverageScore: number;
  summaryRichnessScore: number;
  precisionScore: number;
}

export interface QualityEvaluationResult {
  autoScore: number;
  status: SearchQualityStatus;
  diagnosticNe: string;
  suggestionNe: string;
  unmappedRomanTokens: string[];
  signalBreakdown: QualitySignalBreakdown;
}

export interface EvaluateSearchQualityInput {
  query: string;
  scopeBadge?: string;
  scopeTier?: number;
  items: Array<{
    pdfPath?: string;
    pdfName?: string;
    cleanPdfTitle?: string;
    sectionCitation?: string;
    sectionTitle?: string;
    matchedUpdafaLabel?: string;
    conciseSummary?: string;
    score?: number;
    hasDafaRec?: boolean;
  }>;
  spokenReply?: string;
  displayText?: string;
  elapsedMs?: number;
  actionType?: string;
}

export interface AutoFixSuggestion {
  id: string;
  reasonNe: string;
  sampleQuery: string;
  occurrences: number;
  suggestedKind: 'synonym' | 'boost';
  romanAlias?: string;
  devaTarget?: string;
  targetPdfPath?: string;
  targetPdfName?: string;
}

export interface SearchBenchmarkCase {
  id: string;
  titleNe: string;
  query: string;
  expectedPdfHint?: string;
  expectedSectionHint?: string;
  expectedScopeTier?: number;
  minScore?: number;
  fromUserFeedback?: boolean;
}

export interface SearchBenchmarkItemResult {
  testCase: SearchBenchmarkCase;
  passed: boolean;
  autoScore: number;
  status: SearchQualityStatus;
  scopeBadge: string;
  matchedPdfName: string;
  matchedSection: string;
  matchedUpdafa: string;
  elapsedMs: number;
  diagnosticNe: string;
  failReasonNe?: string;
}

export interface SearchBenchmarkSummary {
  ranAt: string;
  total: number;
  passed: number;
  failed: number;
  accuracyPct: number;
  avgScore: number;
  avgElapsedMs: number;
  results: SearchBenchmarkItemResult[];
}

export const QA_LOGS_STORAGE_KEY = 'nepal_legal_qa_logs_v1';
export const QA_RULES_STORAGE_KEY = 'nepal_legal_learning_rules_v1';
export const QA_UPDATED_EVENT = 'nepal_legal_qa_updated_v1';

const MAX_LOCAL_LOGS = 250;
const MAX_LOCAL_RULES = 400;

const COMMON_ENGLISH_AND_ROMAN_FILLERS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'what', 'where',
  'when', 'which', 'how', 'who', 'why', 'about', 'under', 'show', 'open', 'read',
  'find', 'search', 'pdf', 'file', 'page', 'section', 'article', 'rule', 'rules',
  'act', 'acts', 'law', 'laws', 'in', 'of', 'on', 'to', 'at', 'by', 'is', 'are',
  'ke', 'ko', 'ka', 'ki', 'ma', 'le', 'lai', 'bata', 'cha', 'chha', 'xa', 'ho',
  'hun', 'huncha', 'kaha', 'kun', 'kati', 'kasari', 'kahile', 'kin', 'kina', 'ra',
  'ani', 'wa', 'tatha', 'yo', 'tyo', 'her', 'hernus', 'hernuhos', 'khoj', 'khojnus',
  'bhan', 'bhannus', 'bhannuhos', 'sunau', 'sunaunus', 'dekhau', 'khol', 'kholnus',
  'vitra', 'bhitra', 'antargat', 'bare', 'barema', 'lekhiyeko', 'lekhieko',
  'byabastha', 'bebastha', 'vyabastha', 'sambandhi', 'sambandhit', 'anusar',
  'dafa', 'dafaa', 'dhara', 'dharaa', 'updafa', 'updhara', 'niyam', 'niyamawali',
  'niyamavali', 'ain', 'aen', 'sambidhan', 'samvidhan', 'sabidhan', 'constitution',
  'nepalko', 'nepal', 'please', 'tell', 'explain', 'summary', 'saramsa', 'saransh',
]);

const GENERIC_STUB_PATTERNS = [
  /यस दफाको पूर्ण पाठ सम्बन्धित PDF को उक्त पृष्ठमा/u,
  /सम्बन्धी व्यवस्था उल्लेख छ[।.]?\s*$/u,
  /मा सम्बन्धित व्यवस्था उल्लेख छ[।.]?\s*$/u,
  /थप विवरणका लागि सम्बन्धित पृष्ठ हेर्नुहोस्/u,
];

const NO_MATCH_PATTERNS = [
  /भेटिएन/u,
  /फेला परेन/u,
  /no\s+matching\s+section/i,
  /no\s+direct\s+match/i,
  /not\s+found/i,
];

let cachedLogs: SearchQaLogEntry[] | null = null;
let cachedRules: SelfLearningRule[] | null = null;
let cachedSynonymMap: Map<string, string> | null = null;
let cachedActiveWeightRules: SelfLearningRule[] | null = null;
let cachedActiveBoostPdfRules: SelfLearningRule[] | null = null;
let cachedWeightQueryState: {
  query: string;
  queryNorm: string;
  queryTokensSet: Set<string>;
} | null = null;

function hasWindowStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function emitQaUpdatedEvent(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(QA_UPDATED_EVENT));
    } catch {
      // ignore in constrained environments
    }
  }
}

function readStorageJson<T>(key: string, fallback: T): T {
  if (!hasWindowStorage()) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeStorageJson<T>(key: string, value: T): void {
  if (!hasWindowStorage()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

function buildShortId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function loadQaLogs(): SearchQaLogEntry[] {
  if (cachedLogs) return cachedLogs;
  const parsed = readStorageJson<SearchQaLogEntry[]>(QA_LOGS_STORAGE_KEY, []);
  cachedLogs = Array.isArray(parsed) ? parsed : [];
  return cachedLogs;
}

export function saveQaLogsList(nextLogs: SearchQaLogEntry[]): void {
  const trimmed = nextLogs.slice(0, MAX_LOCAL_LOGS);
  cachedLogs = trimmed;
  writeStorageJson(QA_LOGS_STORAGE_KEY, trimmed);
  emitQaUpdatedEvent();
}

function pushSynonymsToIntentEngine(rules: SelfLearningRule[]): void {
  const pairs: Array<{ roman: string; deva: string }> = [];
  for (const r of rules) {
    if (r.enabled && r.kind === 'synonym' && r.romanAlias && r.devaTarget) {
      pairs.push({ roman: r.romanAlias, deva: r.devaTarget });
    }
  }
  syncDynamicRomanSynonyms(pairs);
}

export function loadLearningRules(): SelfLearningRule[] {
  if (cachedRules) return cachedRules;
  const parsed = readStorageJson<SelfLearningRule[]>(QA_RULES_STORAGE_KEY, []);
  cachedRules = Array.isArray(parsed) ? parsed : [];
  cachedSynonymMap = null;
  cachedActiveWeightRules = null;
  cachedActiveBoostPdfRules = null;
  cachedWeightQueryState = null;
  pushSynonymsToIntentEngine(cachedRules);
  return cachedRules;
}

export function saveLearningRulesList(nextRules: SelfLearningRule[]): void {
  const trimmed = nextRules.slice(0, MAX_LOCAL_RULES);
  cachedRules = trimmed;
  cachedSynonymMap = null;
  cachedActiveWeightRules = null;
  cachedActiveBoostPdfRules = null;
  cachedWeightQueryState = null;
  writeStorageJson(QA_RULES_STORAGE_KEY, trimmed);
  pushSynonymsToIntentEngine(trimmed);
  emitQaUpdatedEvent();
}

export function mergeExternalLearningRules(remoteRules: SelfLearningRule[]): number {
  if (!Array.isArray(remoteRules) || remoteRules.length === 0) return 0;
  const existing = loadLearningRules();
  const byId = new Map<string, SelfLearningRule>();
  for (const r of existing) {
    if (r?.id) byId.set(r.id, r);
  }
  let added = 0;
  for (const r of remoteRules) {
    if (!r?.id || !r.kind) continue;
    if (!byId.has(r.id)) {
      byId.set(r.id, r);
      added++;
    } else {
      const prev = byId.get(r.id)!;
      byId.set(r.id, {
        ...prev,
        ...r,
        hitCount: Math.max(prev.hitCount || 0, r.hitCount || 0),
      });
    }
  }
  const merged = Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  saveLearningRulesList(merged);
  return added;
}

export function mergeExternalQaLogs(remoteLogs: SearchQaLogEntry[]): number {
  if (!Array.isArray(remoteLogs) || remoteLogs.length === 0) return 0;
  const existing = loadQaLogs();
  const byId = new Map<string, SearchQaLogEntry>();
  for (const l of existing) {
    if (l?.id) byId.set(l.id, l);
  }
  let added = 0;
  for (const l of remoteLogs) {
    if (!l?.id || !l.query) continue;
    const prev = byId.get(l.id);
    if (!prev) {
      byId.set(l.id, l);
      added++;
    } else if (!prev.userRating && l.userRating) {
      byId.set(l.id, { ...prev, ...l });
    }
  }
  const merged = Array.from(byId.values()).sort((a, b) =>
    String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
  );
  saveQaLogsList(merged);
  return added;
}

/**
 * Fast cached Map<lowercaseRoman, devanagariTarget> of active learned synonym rules.
 * Used directly by transliterateRomanQuestionTokens() & localVoiceAssistant.ts.
 */
export function getLearnedRomanSynonymMap(): Map<string, string> {
  if (cachedSynonymMap) return cachedSynonymMap;
  const map = new Map<string, string>();
  const rules = loadLearningRules();
  for (const rule of rules) {
    if (!rule.enabled || rule.kind !== 'synonym') continue;
    const rom = String(rule.romanAlias || '').trim().toLowerCase();
    const deva = String(rule.devaTarget || '').trim();
    if (rom && deva) {
      map.set(rom, deva);
    }
  }
  cachedSynonymMap = map;
  return map;
}

export function extractUnmappedRomanTokens(query: string): string[] {
  const afterBuiltin = transliterateRomanQuestionTokens(query || '');
  const parts = String(afterBuiltin || '')
    .split(/[^a-zA-Z]+/)
    .map(w => w.trim().toLowerCase())
    .filter(w => w.length >= 3);

  const learnedMap = getLearnedRomanSynonymMap();
  const unmapped: string[] = [];
  const seen = new Set<string>();

  for (const tok of parts) {
    if (COMMON_ENGLISH_AND_ROMAN_FILLERS.has(tok)) continue;
    if (learnedMap.has(tok)) continue;
    let stemMatched = false;
    for (const suf of ['lai', 'bata', 'ko', 'ma', 'ka', 'ki', 'le']) {
      if (tok.length > suf.length + 2 && tok.endsWith(suf)) {
        const stem = tok.slice(0, -suf.length);
        if (COMMON_ENGLISH_AND_ROMAN_FILLERS.has(stem) || learnedMap.has(stem)) {
          stemMatched = true;
          break;
        }
      }
    }
    if (stemMatched) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      unmapped.push(tok);
    }
  }
  return unmapped;
}

function buildRuleTokensFromQuery(rawQuery: string): string[] {
  const translit = applyLearnedSynonymsToText(transliterateRomanQuestionTokens(rawQuery || ''));
  const intent = analyzeLegalQueryIntent(translit || rawQuery);
  const tokens = new Set<string>();
  for (const st of intent.subjectTokens) {
    const f = foldNepaliPhonetic(normalizeSearchText(st));
    if (f.length >= 2) tokens.add(f);
  }
  const norm = foldNepaliPhonetic(normalizeSearchText(toAsciiDigits(translit || rawQuery)));
  for (const w of norm.split(/\s+/)) {
    if (w.length >= 3 && !COMMON_ENGLISH_AND_ROMAN_FILLERS.has(w)) {
      tokens.add(w);
    }
  }
  return Array.from(tokens).slice(0, 12);
}

/**
 * Applies ONLY active learned synonym rules (called cleanly inside transliterate functions
 * without circular dependency loops).
 */
export function applyLearnedSynonymsToText(rawText: string): string {
  const synMap = getLearnedRomanSynonymMap();
  if (synMap.size === 0 || !rawText) return rawText;
  return rawText
    .split(/(\s+|[।,.;:!?()[\]{}/-]+)/)
    .map(part => {
      if (!/^[a-zA-Z]+$/.test(part)) return part;
      const lower = part.toLowerCase();
      const exact = synMap.get(lower);
      if (exact) return exact;
      for (const suf of ['lai', 'bata', 'ko', 'ma', 'ka', 'ki', 'le']) {
        if (lower.length > suf.length + 2 && lower.endsWith(suf)) {
          const stem = lower.slice(0, -suf.length);
          const mappedStem = synMap.get(stem);
          if (mappedStem) return mappedStem;
        }
      }
      return part;
    })
    .join('');
}

function doesQueryMatchRule(
  queryNorm: string,
  queryTokensSet: Set<string>,
  rule: SelfLearningRule
): number {
  if (rule.patternNorm && queryNorm && (queryNorm === rule.patternNorm || queryNorm.includes(rule.patternNorm))) {
    return 1.0;
  }
  const rTokens = rule.queryTokens || [];
  if (rTokens.length === 0) return 0;
  let hits = 0;
  for (const rt of rTokens) {
    if (queryTokensSet.has(rt) || queryNorm.includes(rt)) {
      hits++;
    }
  }
  const ratio = hits / rTokens.length;
  if (rTokens.length === 1) return hits === 1 ? 0.9 : 0;
  if (hits >= 2 && ratio >= 0.55) return ratio;
  if (ratio >= 0.8) return ratio;
  return 0;
}

function rowMatchesRuleTarget(
  rule: SelfLearningRule,
  pdfPath: string,
  pdfName: string,
  sectionId: string,
  anusuchiId?: string,
  titleName?: string
): boolean {
  const rulePdfPath = (rule.targetPdfPath || '').trim();
  const rulePdfName = (rule.targetPdfName || '').trim();
  const samePdf =
    (rulePdfPath && pdfPath === rulePdfPath) ||
    (rulePdfPath && canonicalPdfKey(pdfPath || pdfName) === canonicalPdfKey(rulePdfPath)) ||
    (rulePdfName &&
      canonicalDedupDocKey(pdfName || pdfPath) === canonicalDedupDocKey(rulePdfName));

  if ((rulePdfPath || rulePdfName) && !samePdf) {
    return false;
  }

  const targetSec = (rule.targetSectionId || '').trim();
  if (!targetSec) {
    return Boolean(samePdf);
  }
  const wantKey = normalizeSectionLookupKey(targetSec);
  const candidates = [sectionId, anusuchiId || '', titleName || ''];
  return candidates.some(c => {
    const nk = normalizeSectionLookupKey(c);
    return (wantKey && nk === wantKey) || (c && c.includes(targetSec));
  });
}

function getActiveWeightRules(): SelfLearningRule[] {
  if (!cachedActiveWeightRules) {
    cachedActiveWeightRules = loadLearningRules().filter(
      r => r.enabled && (r.kind === 'boost' || r.kind === 'demote')
    );
  }
  return cachedActiveWeightRules;
}

function getCachedQueryStateForWeightRules(query: string): {
  queryNorm: string;
  queryTokensSet: Set<string>;
} {
  if (cachedWeightQueryState && cachedWeightQueryState.query === query) {
    return cachedWeightQueryState;
  }
  const translit = applyLearnedSynonymsToText(transliterateRomanQuestionTokens(query));
  const queryNorm = foldNepaliPhonetic(normalizeSearchText(toAsciiDigits(translit || query)));
  const queryTokensSet = new Set(buildRuleTokensFromQuery(query));
  cachedWeightQueryState = { query, queryNorm, queryTokensSet };
  return cachedWeightQueryState;
}

/**
 * Evaluates active learned boost/demote rules for a query + candidate row.
 */
export function computeLearnedRuleDeltaForRow(params: {
  query: string;
  row: LegalRow;
}): { totalDelta: number; matchedRuleIds: string[] } {
  const rules = getActiveWeightRules();
  if (rules.length === 0 || !params.query.trim()) {
    return { totalDelta: 0, matchedRuleIds: [] };
  }

  const { queryNorm, queryTokensSet } = getCachedQueryStateForWeightRules(params.query);
  const secId = isAnusuchiRow(params.row)
    ? params.row.anusuchi_id || getDisplaySectionId(params.row)
    : getDisplaySectionId(params.row) || params.row.section_id;

  let totalDelta = 0;
  const matchedRuleIds: string[] = [];

  for (const rule of rules) {
    const strength = doesQueryMatchRule(queryNorm, queryTokensSet, rule);
    if (strength <= 0) continue;
    const hitTarget = rowMatchesRuleTarget(
      rule,
      params.row.pdf_path,
      params.row.pdf_name,
      secId,
      params.row.anusuchi_id,
      params.row.title_name || params.row.anusuchi_title
    );
    if (!hitTarget) continue;

    // Extra bump when rule specifies both PDF and exact section, or partial boost when PDF matches
    totalDelta += Math.round(rule.weightDelta * Math.min(1, strength + 0.15));
    matchedRuleIds.push(rule.id);
  }

  return { totalDelta, matchedRuleIds };
}

/**
 * Finds strongly matched target PDFs from active learned boost rules so
 * queries with previously misunderstood phrases still find the right PDF immediately.
 */
export function getLearnedTargetPdfHintsForQuery(
  query: string,
  documents: DocumentSummary[]
): DocumentSummary[] {
  if (!cachedActiveBoostPdfRules) {
    cachedActiveBoostPdfRules = getActiveWeightRules().filter(
      r => r.kind === 'boost' && (r.targetPdfPath || r.targetPdfName)
    );
  }
  const rules = cachedActiveBoostPdfRules;
  if (rules.length === 0 || !query.trim() || documents.length === 0) return [];

  const { queryNorm, queryTokensSet } = getCachedQueryStateForWeightRules(query);

  const matchedDocs: DocumentSummary[] = [];
  const seen = new Set<string>();

  for (const rule of rules) {
    const strength = doesQueryMatchRule(queryNorm, queryTokensSet, rule);
    if (strength < 0.7) continue;

    const match =
      documents.find(d => rule.targetPdfPath && d.path === rule.targetPdfPath) ||
      documents.find(
        d =>
          (rule.targetPdfPath &&
            canonicalPdfKey(d.path || d.filename) === canonicalPdfKey(rule.targetPdfPath)) ||
          (rule.targetPdfName &&
            canonicalDedupDocKey(d.filename || d.path) === canonicalDedupDocKey(rule.targetPdfName))
      );
    if (match && !seen.has(match.path)) {
      seen.add(match.path);
      matchedDocs.push(match);
    }
  }

  return matchedDocs;
}

/**
 * Evaluates quality of any search or voice response automatically (0–100%).
 */
export function evaluateSearchResultQuality(
  input: EvaluateSearchQualityInput
): QualityEvaluationResult {
  const rawQuery = (input.query || '').trim();
  const translit = applyLearnedSynonymsToText(transliterateRomanQuestionTokens(rawQuery));
  const intent = analyzeLegalQueryIntent(translit || rawQuery);
  const unmappedRomanTokens = extractUnmappedRomanTokens(rawQuery);
  const fullReply = `${input.spokenReply || ''} ${input.displayText || ''}`.trim();

  // Explicit navigation/close/read commands without text queries
  if (
    input.actionType &&
    ['open_folder', 'close_viewer', 'read_pdf', 'open_summary', 'explain_current'].includes(
      input.actionType
    ) &&
    input.items.length === 0 &&
    !NO_MATCH_PATTERNS.some(rx => rx.test(fullReply))
  ) {
    const hasSubstance = fullReply.length >= 25;
    return {
      autoScore: hasSubstance ? 88 : 74,
      status: hasSubstance ? 'good' : 'fair',
      diagnosticNe: 'निर्देशन कार्य सफलतापूर्वक पूरा भयो।',
      suggestionNe: '',
      unmappedRomanTokens,
      signalBreakdown: {
        scopeScore: 25,
        topicCoverageScore: 22,
        summaryRichnessScore: hasSubstance ? 21 : 12,
        precisionScore: 20,
      },
    };
  }

  const explicitlyFailed = NO_MATCH_PATTERNS.some(rx => rx.test(fullReply));
  if (input.items.length === 0 || explicitlyFailed) {
    const gapWords =
      unmappedRomanTokens.length > 0
        ? ` नचिनिएका Roman शब्द: ${unmappedRomanTokens.slice(0, 4).join(', ')}।`
        : '';
    return {
      autoScore: explicitlyFailed ? 12 : 18,
      status: 'failed',
      diagnosticNe: `सोधिएको प्रश्नको मिल्दो दफा वा नतिजा भेटिएन।${gapWords}`,
      suggestionNe:
        unmappedRomanTokens.length > 0
          ? `👎 क्लिक गरी "${unmappedRomanTokens[0]}" को नेपाली शब्द र सही PDF/दफा नियम थप्नुहोस्।`
          : '👎 क्लिक गरी लक्षित PDF र दफा नम्बर तोकेर AI लाई तुरुन्त सिकाउनुहोस्।',
      unmappedRomanTokens,
      signalBreakdown: {
        scopeScore: input.scopeTier && input.scopeTier <= 3 ? 12 : 5,
        topicCoverageScore: 0,
        summaryRichnessScore: 0,
        precisionScore: 0,
      },
    };
  }

  // 1. Scope clarity & lock score (0-25)
  let scopeScore = 16;
  if (input.scopeTier === 1) scopeScore = 25;
  else if (input.scopeTier === 2 || input.scopeTier === 3) scopeScore = 22;
  else if ((input.scopeBadge || '').trim()) scopeScore = 18;

  // 2. Topic token overlap score (0-35)
  const subjectTokens = intent.subjectTokens
    .map(t => foldNepaliPhonetic(normalizeSearchText(t)))
    .filter(t => t.length >= 2);
  const combinedItemsText = foldNepaliPhonetic(
    normalizeSearchText(
      toAsciiDigits(
        input.items
          .map(
            it =>
              `${it.cleanPdfTitle || it.pdfName || ''} ${it.sectionCitation || ''} ${it.sectionTitle || ''} ${it.matchedUpdafaLabel || ''} ${it.conciseSummary || ''}`
          )
          .join(' ') +
          ' ' +
          fullReply
      )
    )
  );

  let matchedSubjectCount = 0;
  for (const tok of subjectTokens) {
    if (combinedItemsText.includes(tok)) {
      matchedSubjectCount++;
    } else if (tok.length >= 5 && combinedItemsText.includes(tok.slice(0, -1))) {
      matchedSubjectCount += 0.7;
    }
  }
  const topicCoverageRatio =
    subjectTokens.length > 0 ? Math.min(1, matchedSubjectCount / subjectTokens.length) : 0.7;
  let topicCoverageScore = Math.round(topicCoverageRatio * 35);
  if (unmappedRomanTokens.length > 0) {
    topicCoverageScore = Math.max(4, topicCoverageScore - Math.min(18, unmappedRomanTokens.length * 7));
  }

  // 3. Summary & pinpoint updafa richness score (0-20)
  const lead = input.items[0];
  const leadSummary = String(lead.conciseSummary || '').trim();
  const isStub = !leadSummary || GENERIC_STUB_PATTERNS.some(rx => rx.test(leadSummary));
  let summaryRichnessScore = 0;
  if (!isStub && leadSummary.length >= 45) summaryRichnessScore += 12;
  else if (!isStub && leadSummary.length >= 18) summaryRichnessScore += 8;
  else summaryRichnessScore += 3;

  if (lead.hasDafaRec !== false && !isStub) summaryRichnessScore += 4;
  if (lead.matchedUpdafaLabel || intent.requestedUpdafaNum === undefined) {
    summaryRichnessScore += lead.matchedUpdafaLabel ? 4 : 2;
  }
  summaryRichnessScore = Math.min(20, summaryRichnessScore);

  // 4. Precision & section-match accuracy (0-20)
  let precisionScore = 14;
  const explicitNumMatch = toAsciiDigits(translit || rawQuery).match(
    /(?:दफा|धारा|नियम|अनुसूची|dafa|dhara)\s*(?:नं\.?|नम्बर)?\s*(\d{1,3}[क-ह]?)/iu
  );
  if (explicitNumMatch && explicitNumMatch[1]) {
    const wantSec = normalizeSectionLookupKey(explicitNumMatch[1]);
    const topCitations = input.items
      .slice(0, 2)
      .map(it => normalizeSectionLookupKey(toAsciiDigits(it.sectionCitation || '')));
    const matchedExactNum = topCitations.some(c => c && (c === wantSec || c.includes(wantSec)));
    precisionScore = matchedExactNum ? 20 : 4;
  } else if (typeof lead.score === 'number') {
    if (lead.score >= 180 || (lead.score <= 1.2 && lead.score >= 0.65)) {
      precisionScore = 20;
    } else if (lead.score >= 90 || (lead.score <= 1.2 && lead.score >= 0.48)) {
      precisionScore = 15;
    } else {
      precisionScore = 9;
    }
  }

  const autoScore = Math.max(
    0,
    Math.min(100, scopeScore + topicCoverageScore + summaryRichnessScore + precisionScore)
  );

  const status: SearchQualityStatus =
    autoScore >= 75
      ? 'good'
      : autoScore >= 52
      ? 'fair'
      : autoScore >= 28
      ? 'weak'
      : 'failed';

  const diagnostics: string[] = [];
  const suggestions: string[] = [];

  if (unmappedRomanTokens.length > 0) {
    diagnostics.push(`अपरिचित Roman शब्द (${unmappedRomanTokens.slice(0, 3).join(', ')})`);
    suggestions.push(`"${unmappedRomanTokens[0]}" को नेपाली अर्थ नियममा थप्नुहोस्`);
  }
  if (explicitNumMatch && precisionScore < 10) {
    diagnostics.push(`मागिएको दफा/धारा (${explicitNumMatch[1]}) शीर्ष नतिजामा परेन`);
    suggestions.push('सही PDF र दफा नम्बर तोकेर सुधार नियम बनाउनुहोस्');
  }
  if (topicCoverageRatio < 0.5 && subjectTokens.length > 0) {
    diagnostics.push('प्रश्नका मुख्य विषय शब्दहरू नतिजा सारांशमा कम भेटिए');
    suggestions.push('अपेक्षित PDF वा दफामा Boost नियम लागू गर्नुहोस्');
  }
  if (isStub) {
    diagnostics.push('विस्तृत सारांश उपलब्ध नभई शीर्षक मात्र देखियो');
  }

  const diagnosticNe =
    diagnostics.length > 0
      ? diagnostics.join(' · ') + '।'
      : status === 'good'
      ? 'सटीक दायरा, विषय र दफा/उपदफा सारांश सहित उच्च गुणस्तरको नतिजा प्राप्त भयो।'
      : 'नतिजा मध्यम स्तरको छ; आवश्यक परे लक्षित PDF वा दफा सुधार्न सकिन्छ।';

  const suggestionNe = suggestions.join(' · ');

  return {
    autoScore,
    status,
    diagnosticNe,
    suggestionNe,
    unmappedRomanTokens,
    signalBreakdown: {
      scopeScore,
      topicCoverageScore,
      summaryRichnessScore,
      precisionScore,
    },
  };
}

/**
 * Logs a search/voice interaction locally and deduplicates immediate repeats of the same query.
 */
export function recordSearchQaEvaluation(params: {
  source: SearchQaSource;
  evalInput: EvaluateSearchQualityInput;
  scopeTier?: number;
  matchedPdfPath?: string;
  matchedPdfName?: string;
  matchedSection?: string;
  matchedUpdafa?: string;
}): SearchQaLogEntry {
  const evaluation = evaluateSearchResultQuality({
    ...params.evalInput,
    scopeTier: params.scopeTier ?? params.evalInput.scopeTier,
  });
  const rawQuery = (params.evalInput.query || '').trim();
  const normalizedQuery = normalizeSearchText(
    toAsciiDigits(applyLearnedSynonymsToText(transliterateRomanQuestionTokens(rawQuery)))
  );
  const nowIso = new Date().toISOString();

  const existing = loadQaLogs();
  const recentSameIdx = existing.findIndex(
    l =>
      l.source === params.source &&
      l.query === rawQuery &&
      Date.now() - new Date(l.timestamp).getTime() < 2500
  );

  const lead = params.evalInput.items[0];
  const entry: SearchQaLogEntry = {
    id:
      recentSameIdx >= 0
        ? existing[recentSameIdx].id
        : buildShortId('qa'),
    timestamp: nowIso,
    source: params.source,
    query: rawQuery,
    normalizedQuery,
    scopeBadge: params.evalInput.scopeBadge || 'सबै PDF',
    scopeTier: params.scopeTier ?? params.evalInput.scopeTier,
    matchedPdfPath: params.matchedPdfPath || lead?.pdfPath || '',
    matchedPdfName: params.matchedPdfName || lead?.cleanPdfTitle || lead?.pdfName || '',
    matchedSection:
      params.matchedSection ||
      [lead?.sectionCitation, lead?.sectionTitle].filter(Boolean).join(' — '),
    matchedUpdafa: params.matchedUpdafa || lead?.matchedUpdafaLabel || '',
    itemCount: params.evalInput.items.length,
    summaryPreview: String(
      lead?.conciseSummary || params.evalInput.spokenReply || params.evalInput.displayText || ''
    ).slice(0, 240),
    autoScore: evaluation.autoScore,
    status: evaluation.status,
    diagnosticNe: evaluation.diagnosticNe,
    suggestionNe: evaluation.suggestionNe,
    unmappedRomanTokens: evaluation.unmappedRomanTokens,
    elapsedMs: params.evalInput.elapsedMs,
    userRating:
      recentSameIdx >= 0 ? existing[recentSameIdx].userRating : null,
    correction:
      recentSameIdx >= 0 ? existing[recentSameIdx].correction : undefined,
    improvedAfterFix:
      recentSameIdx >= 0
        ? existing[recentSameIdx].improvedAfterFix ||
          (existing[recentSameIdx].autoScore < evaluation.autoScore && evaluation.status === 'good')
        : false,
  };

  const nextLogs =
    recentSameIdx >= 0
      ? existing.map((item, idx) => (idx === recentSameIdx ? entry : item))
      : [entry, ...existing];
  saveQaLogsList(nextLogs);
  return entry;
}

/**
 * User/Admin submits 👍 / 👎 feedback AND automatically generates self-improvement rules
 * when correction hints are given, so subsequent searches improve instantaneously.
 */
export function submitFeedbackAndLearn(params: {
  logId?: string;
  query: string;
  source: SearchQaSource;
  rating: 'good' | 'bad';
  wrongPdfPath?: string;
  wrongPdfName?: string;
  wrongSection?: string;
  correction?: SearchQaCorrection;
}): {
  updatedLog: SearchQaLogEntry | null;
  createdRules: SelfLearningRule[];
} {
  const logs = loadQaLogs();
  const idx = params.logId
    ? logs.findIndex(l => l.id === params.logId)
    : logs.findIndex(l => l.query === params.query.trim());

  const nowIso = new Date().toISOString();
  let updatedLog: SearchQaLogEntry | null = null;

  if (idx >= 0) {
    updatedLog = {
      ...logs[idx],
      userRating: params.rating,
      correction: params.correction || logs[idx].correction,
      improvedAfterFix: params.rating === 'good' ? true : logs[idx].improvedAfterFix,
    };
    const nextLogs = [...logs];
    nextLogs[idx] = updatedLog;
    saveQaLogsList(nextLogs);
  } else if (params.query.trim()) {
    const newEntry: SearchQaLogEntry = {
      id: params.logId || buildShortId('qa'),
      timestamp: nowIso,
      source: params.source,
      query: params.query.trim(),
      normalizedQuery: normalizeSearchText(params.query),
      scopeBadge: 'प्रयोगकर्ता प्रतिक्रिया',
      matchedPdfPath: params.wrongPdfPath,
      matchedPdfName: params.wrongPdfName,
      matchedSection: params.wrongSection,
      itemCount: params.wrongPdfPath ? 1 : 0,
      summaryPreview: '',
      autoScore: params.rating === 'good' ? 90 : 30,
      status: params.rating === 'good' ? 'good' : 'weak',
      diagnosticNe:
        params.rating === 'good'
          ? 'प्रयोगकर्ताले यो नतिजा सटीक रहेको पुष्टि गर्नुभयो।'
          : 'प्रयोगकर्ताले नतिजा नमिलेको भनी चिन्ह लगाउनुभयो।',
      suggestionNe: '',
      unmappedRomanTokens: extractUnmappedRomanTokens(params.query),
      userRating: params.rating,
      correction: params.correction,
    };
    updatedLog = newEntry;
    saveQaLogsList([newEntry, ...logs]);
  }

  const createdRules: SelfLearningRule[] = [];
  if (params.rating === 'bad' && params.correction) {
    const existingRules = loadLearningRules();
    const nextRules = [...existingRules];

    // 1. Register any new Roman -> Nepali synonym mappings first
    for (const syn of params.correction.addedSynonyms || []) {
      const roman = String(syn.roman || '').trim().toLowerCase();
      const deva = String(syn.deva || '').trim();
      if (!roman || !deva) continue;
      const existingSynIdx = nextRules.findIndex(
        r => r.kind === 'synonym' && r.romanAlias?.toLowerCase() === roman
      );
      const synRule: SelfLearningRule = {
        id: existingSynIdx >= 0 ? nextRules[existingSynIdx].id : buildShortId('syn'),
        kind: 'synonym',
        labelNe: `शब्दार्थ सुधार: "${roman}" → "${deva}"`,
        romanAlias: roman,
        devaTarget: deva,
        patternNorm: roman,
        queryTokens: [roman],
        weightDelta: 0,
        createdBy: 'user-feedback',
        createdAt: nowIso,
        hitCount: existingSynIdx >= 0 ? nextRules[existingSynIdx].hitCount : 0,
        enabled: true,
      };
      if (existingSynIdx >= 0) nextRules[existingSynIdx] = synRule;
      else nextRules.unshift(synRule);
      createdRules.push(synRule);
    }

    // Recompute tokens AFTER adding synonyms so new synonyms normalize consistently
    saveLearningRulesList(nextRules);

    const ruleTokens = buildRuleTokensFromQuery(params.query);
    const translitNorm = foldNepaliPhonetic(
      normalizeSearchText(
        toAsciiDigits(applyLearnedSynonymsToText(transliterateRomanQuestionTokens(params.query)))
      )
    );

    // 2. Register positive BOOST rule for expected PDF / expected दफा
    if (params.correction.expectedPdfPath || params.correction.expectedPdfName || params.correction.expectedSection) {
      const boostRule: SelfLearningRule = {
        id: buildShortId('boost'),
        kind: 'boost',
        labelNe: `प्राथमिकता सुधार: ${
          params.correction.expectedPdfName || params.correction.expectedPdfPath || 'लक्षित PDF'
        }${params.correction.expectedSection ? ` (${params.correction.expectedSection})` : ''}`,
        patternNorm: translitNorm,
        queryTokens: ruleTokens,
        targetPdfPath: params.correction.expectedPdfPath || undefined,
        targetPdfName: params.correction.expectedPdfName || undefined,
        targetSectionId: params.correction.expectedSection?.trim() || undefined,
        weightDelta: params.correction.expectedSection?.trim() ? 320 : 210,
        createdBy: 'user-feedback',
        createdAt: nowIso,
        hitCount: 0,
        enabled: true,
      };
      nextRules.unshift(boostRule);
      createdRules.push(boostRule);
    }

    // 3. Register DEMOTE rule against the wrong hit if distinct from expected target
    const wrongDiffersFromExpected =
      Boolean(params.wrongPdfPath) &&
      (params.wrongPdfPath !== params.correction.expectedPdfPath ||
        (params.correction.expectedSection &&
          params.wrongSection &&
          !params.wrongSection.includes(params.correction.expectedSection)));

    if (wrongDiffersFromExpected && (params.correction.expectedPdfPath || params.correction.expectedSection)) {
      const wrongSecNum = (params.wrongSection || '').match(/[०-९0-9]+[क-ह]?/u)?.[0] || '';
      const demoteRule: SelfLearningRule = {
        id: buildShortId('dem'),
        kind: 'demote',
        labelNe: `गलत नतिजा घटुवा: ${params.wrongPdfName || params.wrongPdfPath}${
          wrongSecNum ? ` (${wrongSecNum})` : ''
        }`,
        patternNorm: translitNorm,
        queryTokens: ruleTokens,
        targetPdfPath: params.wrongPdfPath,
        targetPdfName: params.wrongPdfName,
        targetSectionId: wrongSecNum || undefined,
        weightDelta: -180,
        createdBy: 'user-feedback',
        createdAt: nowIso,
        hitCount: 0,
        enabled: true,
      };
      nextRules.unshift(demoteRule);
      createdRules.push(demoteRule);
    }

    saveLearningRulesList(nextRules);
  }

  return { updatedLog, createdRules };
}

export function addManualLearningRule(
  ruleInput: Omit<SelfLearningRule, 'id' | 'createdAt' | 'hitCount'>
): SelfLearningRule {
  const rules = loadLearningRules();
  const created: SelfLearningRule = {
    ...ruleInput,
    id: buildShortId(ruleInput.kind === 'synonym' ? 'syn' : ruleInput.kind === 'boost' ? 'boost' : 'dem'),
    createdAt: new Date().toISOString(),
    hitCount: 0,
  };
  saveLearningRulesList([created, ...rules]);
  return created;
}

export function toggleLearningRuleEnabled(ruleId: string): void {
  const rules = loadLearningRules();
  saveLearningRulesList(
    rules.map(r => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r))
  );
}

export function deleteLearningRule(ruleId: string): void {
  const rules = loadLearningRules();
  saveLearningRulesList(rules.filter(r => r.id !== ruleId));
}

export function clearQaLogs(): void {
  saveQaLogsList([]);
}

/**
 * Clusters recurring weak/failed queries & unmapped Roman tokens into 1-click Auto-Fix suggestions.
 */
export function detectAutoFixSuggestions(): AutoFixSuggestion[] {
  const logs = loadQaLogs();
  const existingRules = loadLearningRules();
  const activeRomans = new Set(
    existingRules
      .filter(r => r.kind === 'synonym' && r.enabled && r.romanAlias)
      .map(r => r.romanAlias!.toLowerCase())
  );

  const tokenCounts = new Map<string, { count: number; sampleQuery: string }>();
  for (const log of logs) {
    if (log.status !== 'failed' && log.status !== 'weak' && log.userRating !== 'bad') continue;
    for (const tok of log.unmappedRomanTokens || []) {
      const lower = tok.toLowerCase();
      if (activeRomans.has(lower)) continue;
      const prev = tokenCounts.get(lower);
      tokenCounts.set(lower, {
        count: (prev?.count || 0) + 1,
        sampleQuery: prev?.sampleQuery || log.query,
      });
    }
  }

  const out: AutoFixSuggestion[] = [];
  for (const [tok, info] of tokenCounts.entries()) {
    out.push({
      id: `sug_syn_${tok}`,
      reasonNe: `"${tok}" शब्द ${info.count} पटक नचिनिएको कारण खोज नतिजा कमजोर आयो।`,
      sampleQuery: info.sampleQuery,
      occurrences: info.count,
      suggestedKind: 'synonym',
      romanAlias: tok,
      devaTarget: '',
    });
  }

  return out.sort((a, b) => b.occurrences - a.occurrences).slice(0, 12);
}

export function exportQaBundleJson(): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      version: 1,
      rules: loadLearningRules(),
      logs: loadQaLogs(),
    },
    null,
    2
  );
}

export function importQaBundleJson(rawJson: string): {
  importedRules: number;
  importedLogs: number;
} {
  const parsed = JSON.parse(rawJson);
  const rules = Array.isArray(parsed?.rules) ? (parsed.rules as SelfLearningRule[]) : [];
  const logs = Array.isArray(parsed?.logs) ? (parsed.logs as SearchQaLogEntry[]) : [];
  const importedRules = mergeExternalLearningRules(rules);
  const importedLogs = mergeExternalQaLogs(logs);
  return { importedRules, importedLogs };
}

export const DEFAULT_SEARCH_BENCHMARK_CASES: SearchBenchmarkCase[] = [
  {
    id: 'bench_const_cit_ne',
    titleNe: 'संविधानमा नागरिकता सम्बन्धी व्यवस्था (बहु-धारा)',
    query: 'नागरिकता सम्बन्धी व्यवस्था कहाँ छ संविधानमा?',
    expectedPdfHint: 'संबिधान',
    expectedScopeTier: 1,
    minScore: 70,
  },
  {
    id: 'bench_const_cit_roman',
    titleNe: 'Romanized: nagarikta sambandhi byabastha sambidhanma',
    query: 'nagarikta sambandhi byabastha kaha cha sambidhanma?',
    expectedPdfHint: 'संबिधान',
    expectedScopeTier: 1,
    minScore: 68,
  },
  {
    id: 'bench_const_art5',
    titleNe: 'संविधान धारा ५ सटीक जाँच',
    query: 'संविधान को धारा ५ मा के लेखिएको छ?',
    expectedPdfHint: 'संबिधान',
    expectedSectionHint: '5',
    expectedScopeTier: 1,
    minScore: 78,
  },
  {
    id: 'bench_survey_dafa3',
    titleNe: 'जग्गा नापजाँच ऐन दफा ३',
    query: 'जग्गा नापजाँच ऐन दफा ३',
    expectedPdfHint: 'नापजाँच',
    expectedSectionHint: '3',
    expectedScopeTier: 1,
    minScore: 75,
  },
  {
    id: 'bench_malpot_dafa',
    titleNe: 'मालपोत ऐनमा जग्गा नामसारी',
    query: 'मालपोत ऐनमा जग्गा नामसारी',
    expectedPdfHint: 'मालपोत',
    expectedScopeTier: 1,
    minScore: 65,
  },
  {
    id: 'bench_scope_ain_only',
    titleNe: 'फोल्डर लक: ऐन भित्र जग्गा रोक्का',
    query: 'ऐन भित्र जग्गा रोक्का सम्बन्धी व्यवस्था',
    expectedScopeTier: 2,
    minScore: 60,
  },
  {
    id: 'bench_scope_niyam_only',
    titleNe: 'फोल्डर लक: नियमावलीमा कित्ताकाट',
    query: 'नियमावलीमा कित्ताकाट सम्बन्धी व्यवस्था',
    expectedScopeTier: 2,
    minScore: 60,
  },
  {
    id: 'bench_scope_ain_niyam',
    titleNe: 'बहु-फोल्डर लक: ऐन र नियममा हदबन्दी',
    query: 'ऐन र नियममा हदबन्दी व्यवस्था',
    expectedScopeTier: 3,
    minScore: 60,
  },
  {
    id: 'bench_sukumbasi',
    titleNe: 'सुकुम्बासी तथा अव्यवस्थित बसोबासी पुर्जा',
    query: 'सुकुम्बासी र भूमिहीनलाई जग्गा उपलब्ध गराउने व्यवस्था',
    minScore: 65,
  },
  {
    id: 'bench_hadmyad',
    titleNe: 'निर्णय बदर / उजुरी हदम्याद',
    query: 'उजुरी वा पुनरावेदन गर्ने हदम्याद कति दिन छ?',
    minScore: 60,
  },
];

export async function runSearchQualityBenchmark(params: {
  documents: DocumentSummary[];
  allRows: LegalRow[];
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries: StoredPdfSummaryRecord[];
  includeUserBadCases?: boolean;
  onProgress?: (done: number, total: number, currentTitle: string) => void;
}): Promise<SearchBenchmarkSummary> {
  const { runLocalPortalAiSearch } = await import('./portalSmartSearch');
  const cases: SearchBenchmarkCase[] = [...DEFAULT_SEARCH_BENCHMARK_CASES];

  if (params.includeUserBadCases !== false) {
    const badLogs = loadQaLogs().filter(
      l => l.userRating === 'bad' || l.status === 'failed'
    );
    const seenQ = new Set(cases.map(c => c.query.trim().toLowerCase()));
    for (const b of badLogs.slice(0, 6)) {
      const qKey = b.query.trim().toLowerCase();
      if (!qKey || seenQ.has(qKey)) continue;
      seenQ.add(qKey);
      cases.push({
        id: `user_${b.id}`,
        titleNe: `प्रयोगकर्ता प्रश्न: ${b.query.slice(0, 40)}`,
        query: b.query,
        expectedPdfHint: b.correction?.expectedPdfName || undefined,
        expectedSectionHint: b.correction?.expectedSection || undefined,
        minScore: 60,
        fromUserFeedback: true,
      });
    }
  }

  const results: SearchBenchmarkItemResult[] = [];
  let totalScore = 0;
  let totalElapsed = 0;

  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    params.onProgress?.(i, cases.length, tc.titleNe);
    const res = await runLocalPortalAiSearch({
      query: tc.query,
      documents: params.documents,
      allRows: params.allRows,
      cachedDafaMap: params.cachedDafaMap,
      cachedPdfSummaries: params.cachedPdfSummaries,
      presetScope: { type: 'portal' },
      maxDistinctPdfs: 3,
    });

    const evalRes = evaluateSearchResultQuality({
      query: tc.query,
      scopeBadge: res.scope.scopeDecision.scopeBadge,
      scopeTier: res.scope.scopeDecision.tier,
      items: res.items.map(it => ({
        pdfPath: it.pdfPath,
        pdfName: it.pdfName,
        cleanPdfTitle: it.cleanPdfTitle,
        sectionCitation: it.sectionCitation,
        sectionTitle: it.sectionTitle,
        matchedUpdafaLabel: it.matchedUpdafaLabel,
        conciseSummary: it.conciseSummary,
        score: it.score,
        hasDafaRec: Boolean(it.dafaRec),
      })),
      spokenReply: res.spokenReply,
      elapsedMs: res.elapsedMs,
    });

    const lead = res.items[0];
    let failReasonNe: string | undefined;

    if (res.items.length === 0) {
      failReasonNe = 'कुनै नतिजा भेटिएन (० नतिजा)।';
    } else if (tc.expectedPdfHint) {
      const hintNorm = foldNepaliPhonetic(normalizeSearchText(tc.expectedPdfHint));
      const matchedAnyPdf = res.items.some(it =>
        foldNepaliPhonetic(normalizeSearchText(`${it.cleanPdfTitle} ${it.pdfName}`)).includes(hintNorm)
      );
      if (!matchedAnyPdf) {
        failReasonNe = `अपेक्षित PDF ("${tc.expectedPdfHint}") नतिजामा परेन — प्राप्त: ${lead?.cleanPdfTitle || 'कुनै पनि होइन'}`;
      }
    }

    if (!failReasonNe && tc.expectedSectionHint && lead) {
      const wantSec = normalizeSectionLookupKey(tc.expectedSectionHint);
      const gotAnySec = res.items.some(it => {
        const citKey = normalizeSectionLookupKey(toAsciiDigits(it.sectionCitation || ''));
        const rowKey = normalizeSectionLookupKey(getDisplaySectionId(it.row) || it.row.section_id || '');
        return citKey === wantSec || rowKey === wantSec || citKey.includes(wantSec);
      });
      if (!gotAnySec) {
        failReasonNe = `अपेक्षित दफा/धारा "${tc.expectedSectionHint}" परेन — प्राप्त: ${lead.sectionCitation}`;
      }
    }

    if (!failReasonNe && tc.expectedScopeTier && res.scope.scopeDecision.tier !== tc.expectedScopeTier) {
      failReasonNe = `दायरा Tier ${tc.expectedScopeTier} हुनुपर्नेमा Tier ${res.scope.scopeDecision.tier} (${res.scope.scopeDecision.scopeBadge}) भयो।`;
    }

    const minScore = tc.minScore ?? 60;
    if (!failReasonNe && evalRes.autoScore < minScore) {
      failReasonNe = `गुणस्तर अंक ${evalRes.autoScore}% < आवश्यक ${minScore}% (${evalRes.diagnosticNe})`;
    }

    const passed = !failReasonNe;
    totalScore += evalRes.autoScore;
    totalElapsed += res.elapsedMs;

    results.push({
      testCase: tc,
      passed,
      autoScore: evalRes.autoScore,
      status: evalRes.status,
      scopeBadge: res.scope.scopeDecision.scopeBadge,
      matchedPdfName: lead?.cleanPdfTitle || lead?.pdfName || '—',
      matchedSection: lead
        ? `${lead.sectionCitation}${lead.sectionTitle ? ` — ${lead.sectionTitle}` : ''}`
        : '—',
      matchedUpdafa: lead?.matchedUpdafaLabel || '',
      elapsedMs: Math.round(res.elapsedMs),
      diagnosticNe: evalRes.diagnosticNe,
      failReasonNe,
    });
  }

  params.onProgress?.(cases.length, cases.length, 'पूरा भयो');
  const passedCount = results.filter(r => r.passed).length;

  return {
    ranAt: new Date().toISOString(),
    total: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    accuracyPct: results.length > 0 ? Math.round((passedCount / results.length) * 100) : 0,
    avgScore: results.length > 0 ? Math.round(totalScore / results.length) : 0,
    avgElapsedMs: results.length > 0 ? Math.round(totalElapsed / results.length) : 0,
    results,
  };
}
