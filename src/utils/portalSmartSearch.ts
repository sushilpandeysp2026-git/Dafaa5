import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  buildRowSummarySearchText,
  canonicalizeRomanToken,
  foldNepaliPhonetic,
  nepaliWordsToDigits,
  normalizeSearchText,
  searchLegalRowsWithFallback,
  toAsciiDigits,
} from './legalSearch';
import {
  canonicalDedupDocKey,
  canonicalPdfKey,
  getDisplaySectionId,
  getDisplaySectionTitle,
  getLegalAuthorityRank,
  isAnusuchiRow,
  isLinkingCompendiumFolder,
  rowBelongsToFolder,
} from './urlUtils';
import {
  buildDafaSummaryDocId,
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
  normalizeSectionLookupKey,
} from './summaryDocIds';
import {
  buildFocusedQuestionSpokenAndDisplay,
  cleanPdfTitleForSpeech,
  cleanSpokenNepali,
  convertAsciiDigitsToDevanagari,
  isConstitutionDocument,
  selectPinpointUpdafasForQuestion,
} from './cleanSpokenNepali';
import {
  analyzeLegalQueryIntent,
  transliterateRomanQuestionTokens,
  type AnalyzedLegalQuery,
} from './legalQueryIntent';
import {
  computeLearnedRuleDeltaForRow,
  getLearnedTargetPdfHintsForQuery,
} from './searchQualityEngine';
import {
  buildLivePortalPdfRegistry,
  detectSearchScope4Tier,
  filterDocsAndRowsByFolderIds,
  type FolderPdfRegistryFile,
  type SearchScopeDecision,
} from './nepaliPhoneticMatch';
import {
  getSemanticBrainStatus,
  querySemanticBrainHybrid,
  triggerAiPreloadNow,
} from './localSemanticBrain';
import {
  detectNepaliLegalIntent,
  getCachedNepaliBm25Index,
  scoreNepaliBm25Query,
} from './nepaliLegalRanker';
import { ensurePdfDafaShardLoaded } from '../services/tursoSummaryStore';

export interface MatchedPortalTargetDoc {
  doc: DocumentSummary;
  score: number;
  confident: boolean;
  matchedCoreTokens: number;
  totalCoreTokens: number;
  residualQuery: string;
}

export interface MultiTargetDocumentMatchResult {
  matchedDocs: MatchedPortalTargetDoc[];
  isMultiPdfLock: boolean;
  residualQuery: string;
}

export type PortalSearchPresetScope =
  | { type: 'portal' }
  | { type: 'folder'; folderId: string; folderName: string }
  | { type: 'pdf'; pdfPath: string; pdfName: string };

export interface ResolvedPortalSearchScope {
  scopeDecision: SearchScopeDecision;
  registry: FolderPdfRegistryFile;
  registryTotalPdfs: number;
  scopedDocs: DocumentSummary[];
  scopedRows: LegalRow[];
  scopedPdfSummaries: StoredPdfSummaryRecord[];
  lockedDocPaths: Set<string>;
  effectiveQuery: string;
  isCompendiumTargeted: boolean;
}

export interface LocalPortalAiAnswerItem {
  row: LegalRow;
  dafaRec?: StoredDafaSummaryRecord;
  pdfPath: string;
  pdfName: string;
  cleanPdfTitle: string;
  folderName: string;
  sectionCitation: string;
  sectionTitle: string;
  matchedUpdafaLabel?: string;
  matchedUpdafaTitle?: string;
  page: string;
  conciseSummary: string;
  displayDetail: string;
  spokenClause: string;
  score: number;
}

export interface LocalPortalAiSearchResult {
  scope: ResolvedPortalSearchScope;
  analyzedIntent: AnalyzedLegalQuery;
  items: LocalPortalAiAnswerItem[];
  spokenReply: string;
  usedSemanticAi: boolean;
  elapsedMs: number;
  rescuedRows: LegalRow[];
}

const TITLE_STOPWORDS = new Set([
  'नेपाल',
  'नेपालको',
  'सम्बन्धमा',
  'व्यवस्था',
  'गर्न',
  'बनेको',
  'संशोधन',
  'तथा',
  'एवं',
  'र',
  'को',
  'का',
  'की',
  'मा',
  'अन्तर्गत',
  'भित्र',
  'लागि',
  'बारे',
  'बारेमा',
  'सम्बन्धी',
  'सम्बन्धि',
  'अनुसार',
  'बमोजिम',
  'के',
  'हो',
  'छ',
  'छन्',
  'कति',
  'कहाँ',
  'कसरी',
  'कहिले',
  'कसले',
  'हेर्नुस्',
  'हेर्नुहोस्',
  'हेर',
  'खोज्नुहोस्',
  'खोज',
  'बताउनुहोस्',
  'भन्नुहोस्',
  'पढ',
  'सुनाऊ',
  'दफा',
  'धारा',
  'उपदफा',
  'उपधारा',
  'अनुसूची',
  'नियम',
  'ऐन',
  'नियमावली',
  'निर्देशिका',
  'अध्यादेश',
  'संहिता',
  'संविधान',
  'संबिधान',
  'कार्यविधि',
  'मापदण्ड',
  'प्रक्रिया',
]);

function stripFileExtAndDateTail(filename: string): string {
  return String(filename || '')
    .replace(/\.pdf$/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[,–—_-]+\s*(?:२०|१९|20|19)[०-९0-9]{2}(?:-[०-९0-9]{1,2}){0,2}\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toCoreTitleTokensLocal(text: string): string[] {
  const norm = normalizeSearchText(toAsciiDigits(nepaliWordsToDigits(text || '')));
  if (!norm) return [];
  return norm
    .split(/\s+/)
    .filter(
      t =>
        t.length >= 2 &&
        !TITLE_STOPWORDS.has(t) &&
        !/^(?:19|20)\d{2}$/.test(t) &&
        !/^\d+$/.test(t)
    );
}

function inferInstrumentTypeFromText(text: string): string {
  const s = normalizeSearchText(text);
  if (/संविधान|संबिधान|constitution/i.test(s)) return 'constitution';
  if (/अध्यादेश|ordinance/i.test(s)) return 'ordinance';
  if (/नियमावली|नियमहरु|नियमहरू|rules?/i.test(s)) return 'rules';
  if (/निर्देशिका|कार्यविधि|मापदण्ड|directive/i.test(s)) return 'directive';
  if (/ऐन|संहिता|act\b|code\b/i.test(s)) return 'act';
  return '';
}

function scoreSingleDocumentAgainstClause(
  clauseRaw: string,
  documents: DocumentSummary[]
): MatchedPortalTargetDoc | null {
  const cleanClause = (clauseRaw || '').trim();
  if (!cleanClause || documents.length === 0) return null;

  const translit = transliterateRomanQuestionTokens(cleanClause) || cleanClause;
  const mappedQ = normalizeSearchText(
    toAsciiDigits(nepaliWordsToDigits(translit))
      .replace(/(?:दफा|धारा|अनुसूची|उपदफा|उपधारा|पृष्ठ|पेज|page|section|article)\s*[०-९0-9]+[क-ह]?/giu, ' ')
  );
  const qFolded = foldNepaliPhonetic(mappedQ);
  const qCompact = qFolded.replace(/\s+/g, '');
  const qTokens = toCoreTitleTokensLocal(mappedQ);
  const qYears = Array.from(new Set(mappedQ.match(/\b(?:19|20)\d{2}\b/g) || []));
  const queryDocType = inferInstrumentTypeFromText(mappedQ);

  // Guard: bare generic category ("ऐन", "नियमावली", "ऐन भित्र") with 0 substantive title tokens must NOT trigger Tier-1 PDF lock
  if (qTokens.length === 0 && queryDocType !== 'constitution') {
    return null;
  }

  let best: MatchedPortalTargetDoc | null = null;
  let bestDedupKey = '';
  let secondDistinctScore = 0;

  for (const doc of documents) {
    const baseTitle = stripFileExtAndDateTail(doc.filename);
    const fileNorm = normalizeSearchText(toAsciiDigits(baseTitle));
    const fileFolded = foldNepaliPhonetic(fileNorm);
    const fileCompact = fileFolded.replace(/\s+/g, '');
    const titleCoreTokens = toCoreTitleTokensLocal(baseTitle);
    const titleCoreCompact = titleCoreTokens.map(t => foldNepaliPhonetic(t)).join('');
    const fileDocType = inferInstrumentTypeFromText(doc.filename);
    const fileYears = Array.from(new Set(toAsciiDigits(doc.filename).match(/\b(?:19|20)\d{2}\b/g) || []));
    const isLinking = isLinkingCompendiumFolder(doc.folderId || doc.folderName || doc.path);

    let score = 0;
    const exactTitleMatch =
      (fileNorm.length >= 4 && mappedQ.includes(fileNorm)) ||
      (fileFolded.length >= 4 && qFolded.includes(fileFolded)) ||
      (fileCompact.length >= 5 && qCompact.includes(fileCompact));

    if (exactTitleMatch) score += 240;

    let matchedTitleTokenCount = 0;
    const matchedQuerySet = new Set<string>();

    for (const tTok of titleCoreTokens) {
      const tf = foldNepaliPhonetic(tTok);
      const hitQ = qTokens.find(qt => {
        const qf = foldNepaliPhonetic(qt);
        return (
          qt === tTok ||
          (tf &&
            qf &&
            (qf === tf ||
              (tf.length >= 3 && qf.includes(tf)) ||
              (qf.length >= 3 && tf.includes(qf))))
        );
      });
      if (hitQ) {
        const qf = foldNepaliPhonetic(hitQ);
        matchedTitleTokenCount++;
        if (hitQ === tTok || qf === tf || Math.abs(qf.length - tf.length) <= 2) {
          matchedQuerySet.add(hitQ);
        }
        score += 78;
      } else if (tf.length >= 4 && qCompact.includes(tf)) {
        matchedTitleTokenCount++;
        score += 65;
      }
    }

    for (const qt of qTokens) {
      if (matchedQuerySet.has(qt)) continue;
      const qf = foldNepaliPhonetic(qt);
      if (qf.length >= 3 && titleCoreCompact.includes(qf)) {
        matchedQuerySet.add(qt);
        score += 24;
      }
      if (/^[a-z]+$/i.test(qt)) {
        const rTok = canonicalizeRomanToken(qt);
        if (rTok && fileFolded.includes(rTok)) {
          score += 25;
        }
      }
    }

    const unmatchedTitle = Math.max(0, titleCoreTokens.length - matchedTitleTokenCount);
    score -= unmatchedTitle * 10;

    const docTypeMatches = Boolean(queryDocType && fileDocType && queryDocType === fileDocType);
    const docTypeConflicts = Boolean(queryDocType && fileDocType && queryDocType !== fileDocType);
    if (docTypeMatches) score += 185;
    else if (docTypeConflicts) score -= 210;

    if (queryDocType === 'constitution' && fileDocType === 'constitution') {
      score += 180;
    }

    let exactYearHit = false;
    if (qYears.length > 0) {
      if (qYears.some(y => fileYears.includes(y))) {
        exactYearHit = true;
        score += 185;
      } else if (fileYears.length > 0) {
        score -= 160;
      }
    }

    score += isLinking ? -40 : 85;

    const isConstitutionHit = queryDocType === 'constitution' && fileDocType === 'constitution';
    const hasCoreHit = matchedTitleTokenCount >= 1 || isConstitutionHit || (docTypeMatches && exactYearHit);
    if (!hasCoreHit) continue;

    const totalCore = titleCoreTokens.length;
    const coverage = totalCore > 0 ? matchedTitleTokenCount / totalCore : 0;
    const confident =
      !docTypeConflicts &&
      (isConstitutionHit ||
        exactTitleMatch ||
        (docTypeMatches && exactYearHit) ||
        (docTypeMatches && matchedTitleTokenCount >= 1 && (coverage >= 0.5 || matchedTitleTokenCount >= 2)) ||
        (exactYearHit && matchedTitleTokenCount >= 1 && coverage >= 0.4));

    const residualTokens = qTokens.filter(
      qt =>
        !matchedQuerySet.has(qt) &&
        !/^(?:ऐन|नियमावली|नियम|निर्देशिका|अध्यादेश|संहिता|संविधान|संबिधान|कार्यविधि)(?:हरू|हरु)?(?:मा|को|का|की|भित्र|अन्तर्गत|बाट)?$/u.test(
          qt
        )
    );
    const dedupKey = canonicalDedupDocKey(doc.filename || doc.path) || doc.path;

    const candidate: MatchedPortalTargetDoc = {
      doc,
      score,
      confident,
      matchedCoreTokens: matchedTitleTokenCount,
      totalCoreTokens: totalCore,
      residualQuery: residualTokens.join(' ').trim(),
    };

    if (!best || score > best.score) {
      if (best && bestDedupKey !== dedupKey && best.score > secondDistinctScore) {
        secondDistinctScore = best.score;
      }
      best = candidate;
      bestDedupKey = dedupKey;
    } else if (dedupKey !== bestDedupKey && score > secondDistinctScore) {
      secondDistinctScore = score;
    }
  }

  if (!best) return null;

  if (
    !best.confident &&
    !queryDocType &&
    best.matchedCoreTokens >= 2 &&
    best.totalCoreTokens > 0 &&
    best.matchedCoreTokens / best.totalCoreTokens >= 0.65 &&
    best.score >= secondDistinctScore + 30
  ) {
    best = { ...best, confident: true };
  }

  return best;
}

/**
 * Detects whether the user named ONE or MULTIPLE specific PDFs in the portal
 * (e.g. "जग्गा नापजाँच ऐन र मालपोत ऐनमा...", "मुलुकी देवानी संहिता र भूमि सम्बन्धी ऐन").
 * Does NOT falsely consume multi-folder category pairs like "ऐन र नियममा".
 */
export function matchTargetDocumentsInPortal(
  query: string,
  documents: DocumentSummary[]
): MultiTargetDocumentMatchResult {
  const clean = (query || '').trim();
  if (!clean || documents.length === 0) {
    return { matchedDocs: [], isMultiPdfLock: false, residualQuery: clean };
  }

  // Detect multiple document clauses split around connectors (e.g. "A ऐन र B ऐनमा ...")
  const docAnchorSplitRe =
    /((?:संविधान|संबिधान|ऐन|नियमावली|नियमहरू|नियमहरु|निर्देशिका|अध्यादेश|संहिता|कार्यविधि)(?:\s*(?:,[०-९0-9]+|[०-९0-9]{4}))?)\s*(?:र|तथा|अनि|,|\/|\+)\s+/gu;

  if (docAnchorSplitRe.test(clean)) {
    const marked = clean.replace(docAnchorSplitRe, '$1\u0001');
    const chunks = marked
      .split('\u0001')
      .map(c => c.trim())
      .filter(Boolean);

    if (chunks.length >= 2) {
      const multiMatched: MatchedPortalTargetDoc[] = [];
      const seenKeys = new Set<string>();
      const residualCollector: string[] = [];

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const hit = scoreSingleDocumentAgainstClause(chunk, documents);
        if (hit && hit.confident) {
          const dKey = canonicalDedupDocKey(hit.doc.filename || hit.doc.path) || hit.doc.path;
          if (!seenKeys.has(dKey)) {
            seenKeys.add(dKey);
            multiMatched.push(hit);
          }
          if (i === chunks.length - 1 && hit.residualQuery) {
            residualCollector.push(hit.residualQuery);
          }
        } else if (i === chunks.length - 1) {
          residualCollector.push(chunk);
        }
      }

      if (multiMatched.length >= 2) {
        return {
          matchedDocs: multiMatched,
          isMultiPdfLock: true,
          residualQuery: residualCollector.join(' ').trim() || clean,
        };
      }
    }
  }

  // Fallback to single explicit PDF detection
  const single = scoreSingleDocumentAgainstClause(clean, documents);
  if (single && single.confident) {
    return {
      matchedDocs: [single],
      isMultiPdfLock: false,
      residualQuery: single.residualQuery || clean,
    };
  }

  return { matchedDocs: [], isMultiPdfLock: false, residualQuery: clean };
}

/**
 * Resolves the exact 4-Tier Search Scope BEFORE touching section rows:
 * - Preset 'pdf' scope: locks strictly to that single PDF card
 * - Preset 'folder' scope: locks strictly to that folder (and sub-locks if user named a specific PDF in it)
 * - Main 'portal' scope:
 *   Tier 1 -> Single or Multiple Explicitly Named PDF(s)
 *   Tier 2 -> Single Folder ("ऐन भित्र हेर्नुस्" -> Folder 2 ONLY, never नियमावली!)
 *   Tier 3 -> Multi-Folder Union ("ऐन र नियममा हेर्नुस्" -> Folder 2 + Folder 4)
 *   Tier 4 -> Global All-Portal PDFs
 */
export function resolvePortalSearchScope(params: {
  query: string;
  documents: DocumentSummary[];
  allRows: LegalRow[];
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  presetScope?: PortalSearchPresetScope;
}): ResolvedPortalSearchScope {
  const { query, documents, allRows, cachedPdfSummaries = [], presetScope } = params;
  const registry = buildLivePortalPdfRegistry(documents);
  const registryTotalPdfs = Math.max(documents.length, registry.totalPdfs, 1);
  const trimmedQ = (query || '').trim();

  // 1. Preset Single PDF Card Scope
  if (presetScope?.type === 'pdf') {
    const targetCanon = canonicalPdfKey(presetScope.pdfPath || presetScope.pdfName);
    const targetDedup = canonicalDedupDocKey(presetScope.pdfName || presetScope.pdfPath);
    const matchingDocs = documents.filter(
      d =>
        d.path === presetScope.pdfPath ||
        (targetCanon && canonicalPdfKey(d.path || d.filename) === targetCanon)
    );
    const lockedDocPaths = new Set(
      matchingDocs.length > 0 ? matchingDocs.map(d => d.path) : [presetScope.pdfPath]
    );
    const scopedRows = allRows.filter(
      r =>
        lockedDocPaths.has(r.pdf_path) ||
        (targetCanon && canonicalPdfKey(r.pdf_path || r.pdf_name) === targetCanon) ||
        (targetDedup && canonicalDedupDocKey(r.pdf_name || r.pdf_path) === targetDedup)
    );
    const scopedSummaries = cachedPdfSummaries.filter(
      ps =>
        lockedDocPaths.has(ps.pdfPath) ||
        (targetCanon && canonicalPdfKey(ps.pdfPath || ps.pdfName) === targetCanon)
    );
    const cleanName = cleanPdfTitleForSpeech(presetScope.pdfName || presetScope.pdfPath);
    const scopeDecision = detectSearchScope4Tier({
      transcript: trimmedQ,
      totalPdfCount: registryTotalPdfs,
      lockedTargetPdfName: cleanName || presetScope.pdfName,
    });
    return {
      scopeDecision,
      registry,
      registryTotalPdfs,
      scopedDocs: matchingDocs,
      scopedRows,
      scopedPdfSummaries: scopedSummaries,
      lockedDocPaths,
      effectiveQuery: trimmedQ,
      isCompendiumTargeted: isLinkingCompendiumFolder(presetScope.pdfPath),
    };
  }

  // 2. Preset Folder Scope (isolated strictly to ONE folder so other folders never leak!)
  if (presetScope?.type === 'folder') {
    const { documents: folderDocs, allRows: folderRows } = filterDocsAndRowsByFolderIds(
      documents,
      allRows,
      [presetScope.folderId],
      [presetScope.folderName]
    );
    const folderDocPaths = new Set(folderDocs.map(d => d.path));
    const folderPrefix = toAsciiDigits(presetScope.folderId).replace(/\.+$/, '');
    const folderSummaries = cachedPdfSummaries.filter(
      ps =>
        folderDocPaths.has(ps.pdfPath) ||
        toAsciiDigits(ps.folderId || ps.folderName || '').startsWith(folderPrefix)
    );

    // Check if user named 1+ specific PDFs inside THIS folder
    const innerTarget = matchTargetDocumentsInPortal(trimmedQ, folderDocs);
    if (innerTarget.matchedDocs.length > 0) {
      const targetCanonSet = new Set(
        innerTarget.matchedDocs.map(m => canonicalPdfKey(m.doc.path || m.doc.filename))
      );
      const targetDedupSet = new Set(
        innerTarget.matchedDocs.map(m => canonicalDedupDocKey(m.doc.filename || m.doc.path))
      );
      const lockedDocs = innerTarget.matchedDocs.map(m => m.doc);
      const lockedPaths = new Set(lockedDocs.map(d => d.path));
      const narrowedRows = folderRows.filter(
        r =>
          lockedPaths.has(r.pdf_path) ||
          targetCanonSet.has(canonicalPdfKey(r.pdf_path || r.pdf_name)) ||
          targetDedupSet.has(canonicalDedupDocKey(r.pdf_name || r.pdf_path))
      );
      const narrowedSums = folderSummaries.filter(
        ps =>
          lockedPaths.has(ps.pdfPath) ||
          targetCanonSet.has(canonicalPdfKey(ps.pdfPath || ps.pdfName))
      );
      const scopeDecision = detectSearchScope4Tier({
        transcript: trimmedQ,
        totalPdfCount: registryTotalPdfs,
        lockedTargetPdfNames: lockedDocs.map(d => d.filename),
      });
      return {
        scopeDecision,
        registry,
        registryTotalPdfs,
        scopedDocs: lockedDocs,
        scopedRows: narrowedRows,
        scopedPdfSummaries: narrowedSums,
        lockedDocPaths: lockedPaths,
        effectiveQuery: innerTarget.residualQuery || trimmedQ,
        isCompendiumTargeted: ['10', '11', '12'].includes(folderPrefix),
      };
    }

    const scopeDecision: SearchScopeDecision = {
      tier: 2,
      scopeBadge: presetScope.folderName || presetScope.folderId,
      folderIds: [presetScope.folderId],
      folderLabels: [presetScope.folderName || presetScope.folderId],
      cleanedQuery: trimmedQ,
    };

    return {
      scopeDecision,
      registry,
      registryTotalPdfs,
      scopedDocs: folderDocs,
      scopedRows: folderRows,
      scopedPdfSummaries: folderSummaries,
      lockedDocPaths: folderDocPaths,
      effectiveQuery: trimmedQ,
      isCompendiumTargeted: ['10', '11', '12'].includes(folderPrefix),
    };
  }

  // 3. Main Portal Scope: 4-Tier Registry Detection
  const baseScope = detectSearchScope4Tier({
    transcript: trimmedQ,
    totalPdfCount: registryTotalPdfs,
  });

  // Unless user explicitly asked a compound multi-folder union (Tier 3), check for 1 or multiple explicit PDFs
  const targetMatch =
    baseScope.tier === 3
      ? { matchedDocs: [], isMultiPdfLock: false, residualQuery: trimmedQ }
      : matchTargetDocumentsInPortal(baseScope.cleanedQuery || trimmedQ, documents);

  if (targetMatch.matchedDocs.length > 0) {
    const lockedDocs = targetMatch.matchedDocs.map(m => m.doc);
    const lockedPaths = new Set(lockedDocs.map(d => d.path));
    const canonKeys = new Set(lockedDocs.map(d => canonicalPdfKey(d.path || d.filename)));
    const dedupKeys = new Set(lockedDocs.map(d => canonicalDedupDocKey(d.filename || d.path)));

    const scopedRows = allRows.filter(
      r =>
        lockedPaths.has(r.pdf_path) ||
        canonKeys.has(canonicalPdfKey(r.pdf_path || r.pdf_name)) ||
        (!isLinkingCompendiumFolder(r.folder_name || r.pdf_path) &&
          dedupKeys.has(canonicalDedupDocKey(r.pdf_name || r.pdf_path)))
    );
    const scopedSummaries = cachedPdfSummaries.filter(
      ps =>
        lockedPaths.has(ps.pdfPath) ||
        canonKeys.has(canonicalPdfKey(ps.pdfPath || ps.pdfName))
    );
    const scopeDecision = detectSearchScope4Tier({
      transcript: trimmedQ,
      totalPdfCount: registryTotalPdfs,
      lockedTargetPdfNames: lockedDocs.map(d => d.filename),
    });
    return {
      scopeDecision,
      registry,
      registryTotalPdfs,
      scopedDocs: lockedDocs,
      scopedRows,
      scopedPdfSummaries: scopedSummaries,
      lockedDocPaths: lockedPaths,
      effectiveQuery: targetMatch.residualQuery || baseScope.cleanedQuery || trimmedQ,
      isCompendiumTargeted: lockedDocs.some(d =>
        isLinkingCompendiumFolder(d.folderId || d.folderName || d.path)
      ),
    };
  }

  // Tier 2 (Single Folder) or Tier 3 (Multi-Folder Union)
  if ((baseScope.tier === 2 || baseScope.tier === 3) && baseScope.folderIds.length > 0) {
    const { documents: scopedDocs, allRows: scopedRows } = filterDocsAndRowsByFolderIds(
      documents,
      allRows,
      baseScope.folderIds,
      baseScope.folderLabels
    );
    const scopedPaths = new Set(scopedDocs.map(d => d.path));
    const prefixes = baseScope.folderIds.map(id => toAsciiDigits(id).replace(/\.+$/, ''));
    const scopedSummaries = cachedPdfSummaries.filter(
      ps =>
        scopedPaths.has(ps.pdfPath) ||
        prefixes.some(p => toAsciiDigits(ps.folderId || ps.folderName || '').startsWith(p))
    );
    return {
      scopeDecision: baseScope,
      registry,
      registryTotalPdfs,
      scopedDocs,
      scopedRows,
      scopedPdfSummaries: scopedSummaries,
      lockedDocPaths: scopedPaths,
      effectiveQuery: baseScope.cleanedQuery || trimmedQ,
      isCompendiumTargeted: prefixes.some(p => ['10', '11', '12'].includes(p)),
    };
  }

  // Tier 4 (All Portal PDFs)
  return {
    scopeDecision: baseScope,
    registry,
    registryTotalPdfs,
    scopedDocs: documents,
    scopedRows: allRows,
    scopedPdfSummaries: cachedPdfSummaries,
    lockedDocPaths: new Set(documents.map(d => d.path)),
    effectiveQuery: trimmedQ,
    isCompendiumTargeted: false,
  };
}

function buildSectionCitationLabel(row: LegalRow): { citation: string; title: string } {
  const isConst = isConstitutionDocument({
    pdfName: row.pdf_name,
    pdfPath: row.pdf_path,
    folderName: row.folder_name,
    recordType: row.type,
  });
  const isAnu = isAnusuchiRow(row);
  const secId = convertAsciiDigitsToDevanagari(
    String(
      isAnu ? row.anusuchi_id || '' : getDisplaySectionId(row) || row.section_id || ''
    )
      .replace(/\.+$/, '')
      .trim()
  );
  const rawTitle = String(
    getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title || ''
  )
    .replace(
      /^(?:अनुसूची[\s–-]*[०-९0-9]+[क-ह]?\s*[:.\-–]*\s*|[०-९0-9]+(?:\.[०-९0-9]+)?[क-ह]?\s*[.):ः–-]+\s*)/,
      ''
    )
    .trim();
  const unit = isConst ? 'धारा' : row.type || 'दफा';
  const citation = isAnu
    ? secId
      ? /^अनुसूची/.test(secId)
        ? secId
        : `अनुसूची ${secId}`
      : 'अनुसूची'
    : secId
    ? `${unit} ${secId}`
    : rawTitle || unit;

  return { citation, title: rawTitle };
}

/**
 * Formats multi-PDF OR multi-section-inside-same-PDF spoken answers cleanly:
 * - Same PDF, multiple sections:
 *   "यो व्यवस्था [PDF] को [N] वटा [धारा/दफा]मा छन्। [धारा/दफा X (Title)] (, उपधारा ...) मा "[सारांश]" भन्ने व्यवस्था छ, ... र [धारा/दफा Z ...] मा "[सारांश]" भन्ने व्यवस्था छ।"
 * - Multiple PDFs:
 *   "यो व्यवस्था [PDF 1] को [दफा X — Title] ([Updafa]) मा [सारांश] भनेर छ, र अर्को [PDF 2] को [दफा Y — Title] मा [सारांश] भनेर उल्लेख छ।"
 */
export function formatMultiPdfSpokenAnswer(
  items: LocalPortalAiAnswerItem[]
): string {
  if (!items || items.length === 0) return '';
  if (items.length === 1) {
    const it = items[0];
    const isConst = isConstitutionDocument({
      pdfName: it.pdfName,
      pdfPath: it.pdfPath,
      folderName: it.folderName,
    });
    const titlePart = it.sectionTitle ? ` (${it.sectionTitle})` : '';
    const summaryClean = String(it.conciseSummary || '').trim();
    const updafaPart =
      it.matchedUpdafaLabel && !/^(?:उपधारा|उपदफा|उपनियम)/.test(summaryClean)
        ? `, ${it.matchedUpdafaLabel}${it.matchedUpdafaTitle ? ` (${it.matchedUpdafaTitle})` : ''}`
        : '';
    return cleanSpokenNepali(
      `यो व्यवस्था ${it.cleanPdfTitle} को ${it.sectionCitation}${titlePart}${updafaPart} मा ${summaryClean}`,
      { isConstitution: isConst }
    );
  }

  const limited = items.slice(0, 4);
  const allConst = limited.every(i =>
    isConstitutionDocument({ pdfName: i.pdfName, pdfPath: i.pdfPath, folderName: i.folderName })
  );
  const uniquePdfKeys = new Set(
    limited.map(i => canonicalDedupDocKey(i.pdfName || i.pdfPath) || i.pdfPath || i.cleanPdfTitle)
  );

  // Same PDF with multiple matching sections / dharas / dafas
  if (uniquePdfKeys.size === 1) {
    const lead = limited[0];
    const allAnusuchi = limited.every(i => i.sectionCitation.startsWith('अनुसूची'));
    const unitPlural = allAnusuchi ? 'अनुसूचीमा' : allConst ? 'धारामा' : 'दफामा';
    const secClauses = limited.map(it => {
      const titlePart = it.sectionTitle ? ` (${it.sectionTitle})` : '';
      const summaryClean = String(it.conciseSummary || '').replace(/[।.\s]+$/, '').trim();
      const updafaPart =
        it.matchedUpdafaLabel && !/^(?:उपधारा|उपदफा|उपनियम)/.test(summaryClean)
          ? `, ${it.matchedUpdafaLabel}${it.matchedUpdafaTitle ? ` (${it.matchedUpdafaTitle})` : ''}`
          : '';
      return `${it.sectionCitation}${titlePart}${updafaPart} मा "${summaryClean}" भन्ने व्यवस्था छ`;
    });
    const joinedClauses =
      secClauses.length === 2
        ? `${secClauses[0]}, र ${secClauses[1]}`
        : `${secClauses.slice(0, -1).join(', ')}, र ${secClauses[secClauses.length - 1]}`;
    return cleanSpokenNepali(
      `यो व्यवस्था ${lead.cleanPdfTitle} को ${convertAsciiDigitsToDevanagari(String(limited.length))} वटा ${unitPlural} छन्। ${joinedClauses}।`,
      { isConstitution: allConst }
    );
  }

  // Distinct PDFs
  const multiSlice = limited.slice(0, 3);
  const clauses = multiSlice.map((it, idx) => {
    const titlePart = it.sectionTitle ? ` (${it.sectionTitle})` : '';
    const summaryClean = String(it.conciseSummary || '').replace(/[।.\s]+$/, '').trim();
    const updafaPart =
      it.matchedUpdafaLabel && !/^(?:उपधारा|उपदफा|उपनियम)/.test(summaryClean)
        ? `, ${it.matchedUpdafaLabel}${it.matchedUpdafaTitle ? ` (${it.matchedUpdafaTitle})` : ''}`
        : '';
    const prefix = idx === 0 ? 'यो व्यवस्था ' : 'अर्को ';
    const suffix = idx < multiSlice.length - 1 ? ' भनेर छ' : ' भनेर उल्लेख छ';
    return `${prefix}${it.cleanPdfTitle} को ${it.sectionCitation}${titlePart}${updafaPart} मा "${summaryClean}"${suffix}`;
  });

  return cleanSpokenNepali(`${clauses.join(', र ')}।`, { isConstitution: allConst });
}

/**
 * Runs 100% client-side Semantic AI + BM25 + Lexical + Shard-Hydrated Search
 * inside the strictly locked scope, returning multi-PDF answers + single pinpoint updafa per section!
 * Zero Gemini API cost.
 */
export async function runLocalPortalAiSearch(params: {
  query: string;
  documents: DocumentSummary[];
  allRows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  presetScope?: PortalSearchPresetScope;
  kindFilter?: 'all' | 'dafa' | 'anusuchi';
  maxDistinctPdfs?: number;
}): Promise<LocalPortalAiSearchResult> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxPdfs = params.maxDistinctPdfs ?? 3;

  const rawScope = resolvePortalSearchScope({
    query: params.query,
    documents: params.documents,
    allRows: params.allRows,
    cachedPdfSummaries: params.cachedPdfSummaries,
    presetScope: params.presetScope,
  });

  const filteredRowsByKind =
    params.kindFilter === 'anusuchi'
      ? rawScope.scopedRows.filter(r => isAnusuchiRow(r) || Boolean(r.anusuchi_id))
      : params.kindFilter === 'dafa'
      ? rawScope.scopedRows.filter(r => !isAnusuchiRow(r))
      : rawScope.scopedRows;

  const scope: ResolvedPortalSearchScope = {
    ...rawScope,
    scopedRows: filteredRowsByKind,
  };

  const effectiveQ = scope.effectiveQuery || params.query.trim();
  const analyzedIntent = analyzeLegalQueryIntent(effectiveQ);
  const intentMeta = detectNepaliLegalIntent(effectiveQ);
  const translitQ = transliterateRomanQuestionTokens(effectiveQ) || effectiveQ;

  // Trigger silent background AI preload on capable connections without blocking live search
  const aiStatus = getSemanticBrainStatus();
  if (aiStatus === 'idle' || aiStatus === 'preloading') {
    triggerAiPreloadNow(false);
  }

  let activeDafaMap = params.cachedDafaMap || new Map<string, StoredDafaSummaryRecord>();
  let canonicalIdx = getCachedCanonicalDafaLookupIndex(activeDafaMap);

  const getRec = (row: LegalRow): StoredDafaSummaryRecord | undefined =>
    findBestDafaRecordForRow(row, activeDafaMap, canonicalIdx) ||
    activeDafaMap.get(buildDafaSummaryDocId(row));

  // Score candidate rows across 3 complementary signals strictly inside scope.scopedRows:
  // (a) Lexical + phonetic fallback
  const lexRes = searchLegalRowsWithFallback(scope.scopedRows, translitQ, r => getRec(r));

  // (b) BM25 morphological + intent ranker
  const bm25Idx = getCachedNepaliBm25Index(scope.scopedRows, activeDafaMap, scope.scopedPdfSummaries);
  const bm25Hits = scoreNepaliBm25Query(bm25Idx, effectiveQ, {
    topK: 30,
    intentAnalysis: intentMeta,
  });

  // (c) Semantic AI hybrid brain (MiniLM-L12-v2 + Fuse, reusing precomputed BM25 hits)
  const hybridRes = await querySemanticBrainHybrid(
    effectiveQ,
    scope.scopedRows,
    activeDafaMap,
    params.presetScope?.type === 'pdf' ? 12 : 16,
    scope.scopedPdfSummaries,
    analyzedIntent,
    { precomputedBm25Hits: bm25Hits }
  );

  // Merge scores per LegalRow reference
  const rowScoreMap = new Map<LegalRow, number>();
  const addScore = (row: LegalRow, pts: number) => {
    const prev = rowScoreMap.get(row) || 0;
    rowScoreMap.set(row, prev + pts);
  };

  for (const h of lexRes.scored.slice(0, 35)) {
    const pts = Math.min(280, h.score * 0.45 + h.matchMeta.rowMatchedKeywordCount * 42);
    addScore(h.row, pts);
  }
  for (const bh of bm25Hits) {
    const pts = Math.min(260, bh.score * 4.5 + bh.matchedDistinctCount * 35);
    addScore(bh.row, pts);
  }
  for (let i = 0; i < hybridRes.topHits.length; i++) {
    const hh = hybridRes.topHits[i];
    if (hh.score < 0.34 && i > 0) continue;
    const pts = Math.round(hh.score * 240) + (i === 0 ? 40 : 0);
    addScore(hh.row, pts);
  }

  // Inject learned PDF hints when active self-learning boost rules point to specific PDFs
  const hintedDocs = getLearnedTargetPdfHintsForQuery(params.query, scope.scopedDocs);
  if (hintedDocs.length > 0) {
    const hintedPathSet = new Set(hintedDocs.map(d => d.path));
    let injectedPerDoc = 0;
    for (const r of scope.scopedRows) {
      if (!hintedPathSet.has(r.pdf_path)) continue;
      const { totalDelta } = computeLearnedRuleDeltaForRow({ query: params.query, row: r });
      if (totalDelta > 0 || !rowScoreMap.has(r)) {
        addScore(r, Math.max(190, totalDelta));
        injectedPerDoc++;
        if (injectedPerDoc >= 18) break;
      }
    }
  }

  // Updafa-title aware bonus for rows already in cachedDafaMap + self-learning rule delta
  const subjectFolded = analyzedIntent.subjectTokens.map(t => foldNepaliPhonetic(t)).filter(Boolean);
  for (const [row, sc] of rowScoreMap.entries()) {
    const rec = getRec(row);
    let bonus = 0;
    if (rec?.updafaItems && rec.updafaItems.length > 0 && subjectFolded.length > 0) {
      const upTitles = foldNepaliPhonetic(
        rec.updafaItems.map(u => `${u.title || ''} ${u.summaryNepali || ''}`).join(' ')
      );
      let hits = 0;
      for (const tok of subjectFolded) {
        if (upTitles.includes(tok)) hits++;
      }
      bonus += Math.min(90, hits * 28);
    }
    if (!scope.isCompendiumTargeted && params.presetScope?.type !== 'pdf') {
      bonus += isLinkingCompendiumFolder(row.folder_name || row.pdf_path) ? -80 : 45;
    }
    bonus += Math.round((getLegalAuthorityRank(row.pdf_name || row.pdf_path) || 0) * 0.15);
    const learnedDelta = computeLearnedRuleDeltaForRow({ query: params.query, row }).totalDelta;
    rowScoreMap.set(row, sc + bonus + learnedDelta);
  }

  const rankedRows = Array.from(rowScoreMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([row, score]) => ({ row, score }));

  const rescuedRows = rankedRows.slice(0, 25).map(r => r.row);

  // Pick top representative hits:
  // - If inside a single PDF card OR Tier-1 single PDF: keep up to 4 top distinct sections from that PDF
  // - If across portal/folder/multi-PDF: pick top section(s) from up to maxDistinctPdfs distinct PDFs!
  const chosenHits: Array<{ row: LegalRow; score: number }> = [];
  const allowSameDocMulti =
    params.presetScope?.type === 'pdf' ||
    scope.scopedDocs.length === 1 ||
    (scope.scopeDecision.tier === 1 && (scope.scopeDecision.lockedTargetPdfNames?.length || 0) === 1);
  const seenDocDedup = new Set<string>();
  const seenSecKeys = new Set<string>();
  const topScore = rankedRows[0]?.score || 0;

  for (const cand of rankedRows) {
    // Drop very weak distant tail relative to best hit
    if (chosenHits.length > 0 && cand.score < Math.max(45, topScore * 0.40)) {
      continue;
    }
    const dKey =
      canonicalDedupDocKey(cand.row.pdf_name || cand.row.pdf_path) || cand.row.pdf_path;
    const sKey = `${dKey}::${isAnusuchiRow(cand.row) ? 'A' : 'S'}:${normalizeSectionLookupKey(
      getDisplaySectionId(cand.row) || cand.row.section_id || cand.row.anusuchi_id || cand.row.title_name || ''
    )}`;
    if (seenSecKeys.has(sKey)) continue;

    if (!allowSameDocMulti) {
      if (seenDocDedup.has(dKey)) continue;
      if (seenDocDedup.size >= maxPdfs) break;
    } else if (chosenHits.length >= 4) {
      break;
    }

    seenDocDedup.add(dKey);
    seenSecKeys.add(sKey);
    chosenHits.push(cand);
  }

  // Hydrate missing dafa shards in parallel for the top chosen PDFs so updafaItems & full summaries are available!
  if (typeof fetch === 'function' && chosenHits.length > 0) {
    const missingPaths = Array.from(
      new Set(
        chosenHits
          .filter(h => !getRec(h.row))
          .map(h => h.row.pdf_path || h.row.pdf_name)
          .filter(Boolean)
      )
    );
    if (missingPaths.length > 0) {
      const shardResults = await Promise.all(
        missingPaths.map(p =>
          Promise.race([
            ensurePdfDafaShardLoaded(p).catch(() => []),
            new Promise<StoredDafaSummaryRecord[]>(res => setTimeout(() => res([]), 1500)),
          ])
        )
      );
      const merged = new Map(activeDafaMap);
      let added = false;
      for (const items of shardResults) {
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item?.docId && !merged.has(item.docId)) {
              merged.set(item.docId, item);
              added = true;
            }
          }
        }
      }
      if (added) {
        activeDafaMap = merged;
        canonicalIdx = getCachedCanonicalDafaLookupIndex(merged);
      }
    }
  }

  const answerItems: LocalPortalAiAnswerItem[] = chosenHits.map(({ row, score }) => {
    const rec = getRec(row);
    const { citation, title } = buildSectionCitationLabel(row);
    const cleanPdfTitle = cleanPdfTitleForSpeech(row.pdf_name) || row.pdf_name;
    const page = String(
      isAnusuchiRow(row)
        ? row.anusuchi_print_page || row.title_page || '1'
        : row.title_page || row.anusuchi_print_page || '1'
    );

    if (rec) {
      const focused = buildFocusedQuestionSpokenAndDisplay({
        analyzedQuery: analyzedIntent,
        pdfName: row.pdf_name,
        pdfPath: row.pdf_path,
        folderName: row.folder_name,
        recordType: row.type,
        sectionId: getDisplaySectionId(row) || row.section_id,
        anusuchiId: row.anusuchi_id,
        titleName: getDisplaySectionTitle(row) || row.title_name || row.anusuchi_title,
        page,
        isAnusuchi: isAnusuchiRow(row),
        summaryNepali: rec.summaryNepali,
        updafaSummary: rec.updafaSummary,
        updafaItems: rec.updafaItems,
        keyObligations: rec.keyObligations,
        maxSpokenChars: 420,
      });

      return {
        row,
        dafaRec: rec,
        pdfPath: row.pdf_path,
        pdfName: row.pdf_name,
        cleanPdfTitle,
        folderName: row.folder_name,
        sectionCitation: citation,
        sectionTitle: title,
        matchedUpdafaLabel: focused.matchedUpdafaLabel,
        matchedUpdafaTitle: focused.matchedUpdafaTitle,
        page,
        conciseSummary:
          focused.conciseSummary ||
          rec.summaryNepali ||
          `${title || citation} सम्बन्धी कानुनी व्यवस्था उल्लेख छ।`,
        displayDetail: focused.displayDetail,
        spokenClause: focused.spokenReply,
        score,
      };
    }

    const fallbackSummary =
      row.title_name || row.anusuchi_title
        ? `${title || row.title_name || row.anusuchi_title} सम्बन्धी व्यवस्था पृष्ठ ${convertAsciiDigitsToDevanagari(page)} मा उल्लेख छ।`
        : `${citation} पृष्ठ ${convertAsciiDigitsToDevanagari(page)} मा उपलब्ध छ।`;
    return {
      row,
      dafaRec: undefined,
      pdfPath: row.pdf_path,
      pdfName: row.pdf_name,
      cleanPdfTitle,
      folderName: row.folder_name,
      sectionCitation: citation,
      sectionTitle: title,
      page,
      conciseSummary: fallbackSummary,
      displayDetail: `• *${citation}${title ? ` — ${title}` : ''}* (पृ. ${convertAsciiDigitsToDevanagari(page)})\n  ${fallbackSummary}`,
      spokenClause: `${cleanPdfTitle} को ${citation}${title ? ` (${title})` : ''} मा ${fallbackSummary}`,
      score,
    };
  });

  // Fallback to PDF-level summary inside locked scope if 0 section hits
  let spokenReply = formatMultiPdfSpokenAnswer(answerItems);
  if (answerItems.length === 0 && scope.scopedPdfSummaries.length > 0) {
    const topPs = scope.scopedPdfSummaries[0];
    const cleanTitle = cleanPdfTitleForSpeech(topPs.pdfName) || topPs.pdfName;
    if (topPs.overview) {
      spokenReply = cleanSpokenNepali(`${cleanTitle} मा: ${topPs.overview.slice(0, 320)}`);
    }
  }

  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    scope,
    analyzedIntent,
    items: answerItems,
    spokenReply,
    usedSemanticAi: hybridRes.usedSemanticAi,
    elapsedMs: Math.round(endedAt - startedAt),
    rescuedRows,
  };
}

export function stopLocalNepaliSpeech(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function speakLocalNepaliText(text: string, onEnd?: () => void): void {
  const clean = cleanSpokenNepali(text || '');
  if (!clean || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    onEnd?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(clean);
    const voices = window.speechSynthesis.getVoices();
    const neVoice =
      voices.find(v => /ne[-_]?np/i.test(v.lang)) ||
      voices.find(v => /hi[-_]?in/i.test(v.lang));
    if (neVoice) {
      utt.voice = neVoice;
      utt.lang = neVoice.lang;
    } else {
      utt.lang = 'ne-NP';
    }
    utt.rate = 0.98;
    utt.onend = () => onEnd?.();
    utt.onerror = () => onEnd?.();
    window.speechSynthesis.speak(utt);
  } catch {
    onEnd?.();
  }
}

