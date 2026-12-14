import React, { useState, useMemo } from 'react';
import {
  Search,
  X,
  RefreshCw,
  Eye,
  Sparkles,
  AlertCircle,
  Columns,
  GitCompare,
  FileText,
  KeyRound,
  BookOpen,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { DocumentSummary, LegalRow, StoredDafaSummaryRecord, StoredPdfSummaryRecord } from '../types';
import type { ThemeColor } from './UnifiedFolderView';
import {
  isAnusuchiRow,
  getDisplaySectionId,
  getDisplaySectionTitle,
  getDisplaySectionPage,
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
} from '../utils/urlUtils';
import { toPhysicalPdfPage } from '../utils/pdfPageMap';
import { devaToNum, toDeva } from '../utils/markdownUtils';
import {
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
} from '../utils/summaryDocIds';
import { hasCleanUpdafaSummary } from '../utils/summarySanitizer';
import {
  buildRowSummarySearchText,
  evaluatePreparedLegalRow,
  getMatchedSummaryDisplayText,
  hasSummaryMatch,
  LegalRowMatchMeta,
  searchLegalRowsWithFallback,
  searchPdfSummariesRanked,
  splitTextForHighlight,
} from '../utils/legalSearch';
import { toDevaDigits } from '../utils/summaryCoverage';
import { safeFetchJson } from '../utils/safeFetchJson';
import { getFirebaseAuthHeaders, useUserGeminiKeySession } from '../utils/userGeminiKeySession';
import {
  runLocalPortalAiSearch,
  speakLocalNepaliText,
  stopLocalNepaliSpeech,
  type LocalPortalAiSearchResult,
} from '../utils/portalSmartSearch';
import { SearchFeedbackControls } from './SearchFeedbackControls';

interface DocumentCardQuickSearchProps {
  isAdminOrOwner?: boolean;
  folderName: string;
  pdfName: string;
  pdfPath: string;
  themeColor: ThemeColor;
  docRows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  pdfSummary?: StoredPdfSummaryRecord | null;
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  onOpenModal: (row: LegalRow, contextList?: LegalRow[]) => void;
  onOpenMdSync?: (filename: string, page?: string) => void;
  onOpenCompare?: (row: LegalRow) => void;
  onSummarizePdf?: (path: string, page?: string) => void;
}

interface PdfSmartAiResult {
  modelUsed: string;
  confirmedPdfName?: string;
  confirmedFolder?: string;
  headerTitle?: string;
  pageLabel?: string;
  answerNepali: string;
  keyPoints: string[];
  extractedPdfUsed: boolean;
}

const MINI_THEME_STYLES: Record<ThemeColor, { ring: string; btn: string; badge: string }> = {
  red: { ring: 'focus:border-red-500 focus:ring-red-500/20', btn: 'bg-red-700 hover:bg-red-600', badge: 'text-red-700 bg-red-50 border-red-200' },
  blue: { ring: 'focus:border-blue-500 focus:ring-blue-500/20', btn: 'bg-blue-700 hover:bg-blue-600', badge: 'text-blue-700 bg-blue-50 border-blue-200' },
  emerald: { ring: 'focus:border-emerald-500 focus:ring-emerald-500/20', btn: 'bg-emerald-700 hover:bg-emerald-600', badge: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  orange: { ring: 'focus:border-orange-500 focus:ring-orange-500/20', btn: 'bg-orange-700 hover:bg-orange-600', badge: 'text-orange-700 bg-orange-50 border-orange-200' },
  teal: { ring: 'focus:border-teal-500 focus:ring-teal-500/20', btn: 'bg-teal-700 hover:bg-teal-600', badge: 'text-teal-700 bg-teal-50 border-teal-200' },
  indigo: { ring: 'focus:border-indigo-500 focus:ring-indigo-500/20', btn: 'bg-indigo-700 hover:bg-indigo-600', badge: 'text-indigo-700 bg-indigo-50 border-indigo-200' },
  rose: { ring: 'focus:border-rose-500 focus:ring-rose-500/20', btn: 'bg-rose-700 hover:bg-rose-600', badge: 'text-rose-700 bg-rose-50 border-rose-200' },
  amber: { ring: 'focus:border-amber-500 focus:ring-amber-500/20', btn: 'bg-amber-700 hover:bg-amber-600', badge: 'text-amber-800 bg-amber-50 border-amber-200' },
  purple: { ring: 'focus:border-purple-500 focus:ring-purple-500/20', btn: 'bg-purple-700 hover:bg-purple-600', badge: 'text-purple-700 bg-purple-50 border-purple-200' },
  cyan: { ring: 'focus:border-cyan-500 focus:ring-cyan-500/20', btn: 'bg-cyan-700 hover:bg-cyan-600', badge: 'text-cyan-700 bg-cyan-50 border-cyan-200' },
};

export const DocumentCardQuickSearch: React.FC<DocumentCardQuickSearchProps> = ({
  isAdminOrOwner = false,
  folderName,
  pdfName,
  pdfPath,
  themeColor,
  docRows,
  cachedDafaMap,
  pdfSummary,
  onOpenPdf,
  onOpenModal,
  onOpenMdSync,
  onOpenCompare,
  onSummarizePdf,
}) => {
  const styles = MINI_THEME_STYLES[themeColor] || MINI_THEME_STYLES.indigo;
  const { verifiedMeta, hasPersonalKey, userApiKey, openKeySetupModal } = useUserGeminiKeySession();
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'dafa' | 'anusuchi'>('all');
  const [limit, setLimit] = useState(5);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<PdfSmartAiResult | null>(null);
  const [aiError, setAiError] = useState('');
  const [lastAiSig, setLastAiSig] = useState('');
  const [localAiLoading, setLocalAiLoading] = useState(false);
  const [localAiResult, setLocalAiResult] = useState<LocalPortalAiSearchResult | null>(null);
  const [isSpeakingLocalAi, setIsSpeakingLocalAi] = useState(false);

  React.useEffect(() => {
    return () => {
      stopLocalNepaliSpeech();
    };
  }, []);

  const shortTitle = useMemo(
    () => pdfName.replace(/\.pdf$/i, '').replace(/^[०-९\d.]+\s*/, '').slice(0, 26),
    [pdfName]
  );

  const singleDocList = useMemo<DocumentSummary[]>(
    () => [
      {
        path: pdfPath,
        folderId: docRows[0]?.folder_id || '',
        folderName,
        subfolderId: docRows[0]?.subfolder_id || '',
        subfolderName: docRows[0]?.subfolder_name || '',
        filename: pdfName,
        size: 0,
        category: folderName,
        totalSections: docRows.length,
        totalSchedules: 0,
        totalRows: docRows.length,
      },
    ],
    [pdfPath, pdfName, folderName, docRows]
  );

  const canonicalDafaIdx = useMemo(
    () => (cachedDafaMap ? getCachedCanonicalDafaLookupIndex(cachedDafaMap) : undefined),
    [cachedDafaMap]
  );

  const rowDafaMap = useMemo(
    () => ({
      get: (r: LegalRow): StoredDafaSummaryRecord | undefined =>
        cachedDafaMap ? findBestDafaRecordForRow(r, cachedDafaMap, canonicalDafaIdx) : undefined,
    }),
    [cachedDafaMap, canonicalDafaIdx]
  );

  // Searches strictly inside THIS PDF's rows + PDF सारांश ONLY (runs on Enter / खोज्नुहोस् / Clear)
  const { matches, matchMetaByRow, pdfSummaryHit } = useMemo(() => {
    const trimmed = submittedQuery.trim();
    if (!trimmed) {
      return {
        matches: [] as LegalRow[],
        matchMetaByRow: new Map<LegalRow, LegalRowMatchMeta>(),
        pdfSummaryHit: null as ReturnType<typeof searchPdfSummariesRanked>[number] | null,
      };
    }

    const preFilter = (row: LegalRow) => {
      if (kindFilter === 'anusuchi' && !isAnusuchiRow(row) && !row.anusuchi_id) return false;
      if (kindFilter === 'dafa' && isAnusuchiRow(row)) return false;
      return true;
    };

    let { prepared, scored } = searchLegalRowsWithFallback(
      docRows,
      trimmed,
      row => rowDafaMap.get(row),
      {
        allowAnusuchiOnDottedNumber: kindFilter === 'anusuchi',
        preFilter,
        pdfSummary,
      }
    );

    // Within a single PDF, if user typed e.g. "dafa 5" inside Constitution (धारा) or Rules (नियम),
    // gracefully fall back to matching number/topic inside this same PDF when strict kindHint yields 0.
    if (
      scored.length === 0 &&
      kindFilter === 'all' &&
      prepared.parsed.kindHint &&
      prepared.parsed.kindHint !== 'अनुसूची' &&
      prepared.parsed.numberTokens.length > 0
    ) {
      const relaxed = {
        ...prepared,
        kindHintNorm: '',
        parsed: { ...prepared.parsed, kindHint: null },
      };
      const relaxedHits: typeof scored = [];
      for (const row of docRows) {
        if (!preFilter(row)) continue;
        const dafaRec = rowDafaMap.get(row);
        const ev = evaluatePreparedLegalRow(row, relaxed, dafaRec, { pdfSummary });
        if (!ev.matched) continue;
        relaxedHits.push({ row, score: ev.score, matchMeta: ev.matchMeta });
      }
      scored = relaxedHits;
    }

    scored.sort(
      (a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0)
    );

    const metaMap = new Map<LegalRow, LegalRowMatchMeta>();
    for (const item of scored) {
      metaMap.set(item.row, item.matchMeta);
    }

    const pdfSumHits =
      pdfSummary && kindFilter === 'all'
        ? searchPdfSummariesRanked([pdfSummary], undefined, trimmed)
        : [];
    const pdfSummaryHit = pdfSumHits[0] || null;

    if (prepared.parsed.numberTokens.length > 0 && scored.length > 0) {
      const topScore = scored[0].score;
      return {
        matches: scored.filter(item => item.score >= topScore - 40).map(item => item.row),
        matchMetaByRow: metaMap,
        pdfSummaryHit,
      };
    }

    return {
      matches: scored.map(item => item.row),
      matchMetaByRow: metaMap,
      pdfSummaryHit,
    };
  }, [docRows, rowDafaMap, pdfSummary, submittedQuery, kindFilter]);

  const runLocalDocAiEngine = async (activeQuery: string) => {
    if (!activeQuery.trim()) {
      setLocalAiResult(null);
      return;
    }
    stopLocalNepaliSpeech();
    setIsSpeakingLocalAi(false);
    setLocalAiLoading(true);
    try {
      const res = await runLocalPortalAiSearch({
        query: activeQuery,
        documents: singleDocList,
        allRows: docRows,
        cachedDafaMap,
        cachedPdfSummaries: pdfSummary ? [pdfSummary] : [],
        presetScope: { type: 'pdf', pdfPath, pdfName },
        kindFilter,
        maxDistinctPdfs: 1,
      });
      setLocalAiResult(res);
    } catch {
      setLocalAiResult(null);
    } finally {
      setLocalAiLoading(false);
    }
  };

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const activeQuery = query.trim();
    setSubmittedQuery(activeQuery);
    setLimit(5);
    if (!activeQuery) {
      stopLocalNepaliSpeech();
      setIsSpeakingLocalAi(false);
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      setLastAiSig('');
      return;
    }

    // Zero-cost local single-PDF AI brain always runs strictly inside this PDF
    void runLocalDocAiEngine(activeQuery);

    // Deeper external Gemini PDF reading runs only for Owner or user-with-personal-key.
    if (!canUseGeminiAi) {
      return;
    }

    const sig = `${pdfPath}::${kindFilter}::${activeQuery}`;
    if (sig === lastAiSig && aiResult && !aiError) {
      return;
    }

    setAiLoading(true);
    setAiError('');
    setLastAiSig(sig);

    try {
      const { scored: localScored } = searchLegalRowsWithFallback(
        docRows,
        activeQuery,
        r => rowDafaMap.get(r),
        {
          allowAnusuchiOnDottedNumber: kindFilter === 'anusuchi',
          preFilter: r => {
            if (kindFilter === 'anusuchi' && !isAnusuchiRow(r) && !r.anusuchi_id) return false;
            if (kindFilter === 'dafa' && isAnusuchiRow(r)) return false;
            return true;
          },
          pdfSummary,
        }
      );
      localScored.sort((a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0));
      const candidates = localScored.slice(0, 4).map(({ row }) => {
        const dafaRec = rowDafaMap.get(row);
        const cleanSum = buildRowSummarySearchText(dafaRec);
        const isAnu = isAnusuchiRow(row);
        const secId = getDisplaySectionId(row);
        const secTitle = getDisplaySectionTitle(row);
        const secPage = getDisplaySectionPage(row);
        const anuId = formatAnusuchiIdOnly(row.anusuchi_id);
        const anuTitle = formatAnusuchiTitleClean(row.anusuchi_title);
        return {
          folderName: row.folder_name,
          subfolderName: row.subfolder_name || '',
          pdfName: row.pdf_name,
          pdfPath: row.pdf_path,
          recordType: isAnu ? 'अनुसूची' : row.type || 'दफा',
          sectionId: isAnu ? anuId : secId,
          headerTitle: isAnu ? anuTitle || secTitle : secTitle || anuTitle,
          page: isAnu ? row.anusuchi_print_page || secPage || '१' : secPage || '१',
          cachedSummaryNepali: cleanSum || undefined,
        };
      });

      const authHeaders = await getFirebaseAuthHeaders();
      const { ok, data } = await safeFetchJson('/api/gemini/smart-search', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          query: activeQuery,
          useGoogleSearch: false,
          candidates,
          userApiKey: userApiKey || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
          scopeFolderName: folderName,
          scopePdfName: pdfName,
        }),
      });

      if (!ok || !data?.success || !data?.result) {
        setAiError(data?.error || 'खोज नतिजा तयार गर्न सकिएन।');
        setAiResult(null);
        return;
      }

      setAiResult({
        modelUsed: String(data.result.modelUsed || ''),
        confirmedPdfName: data.result.confirmedPdfName,
        confirmedFolder: data.result.confirmedFolder,
        headerTitle: data.result.headerTitle,
        pageLabel: data.result.pageLabel,
        answerNepali: String(data.result.answerNepali || '').trim(),
        keyPoints: Array.isArray(data.result.keyPoints) ? data.result.keyPoints : [],
        extractedPdfUsed: Boolean(data.result.extractedPdfUsed),
      });
    } catch (err: any) {
      setAiError(err?.message || 'सर्भरसँग सम्पर्क हुन सकेन।');
      setAiResult(null);
    } finally {
      setAiLoading(false);
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    stopLocalNepaliSpeech();
    setIsSpeakingLocalAi(false);
    setQuery('');
    setSubmittedQuery('');
    setKindFilter('all');
    setLimit(5);
    setAiResult(null);
    setLocalAiResult(null);
    setAiError('');
    setLastAiSig('');
  };

  const effectiveMatches = useMemo(() => {
    const rescued = localAiResult?.rescuedRows || [];
    if (rescued.length === 0) return matches;
    const seen = new Set(matches);
    const out = [...matches];
    for (const r of rescued) {
      if (r.pdf_path !== pdfPath && !docRows.includes(r)) continue;
      if (kindFilter === 'anusuchi' && !isAnusuchiRow(r) && !r.anusuchi_id) continue;
      if (kindFilter === 'dafa' && isAnusuchiRow(r)) continue;
      if (!seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    return out;
  }, [matches, localAiResult, pdfPath, docRows, kindFilter]);

  const hasQuery = query.trim().length > 0;
  const hasSubmittedQuery = submittedQuery.trim().length > 0;
  const shownMatches = effectiveMatches.slice(0, limit);
  const primaryMatchedRow = effectiveMatches[0];

  return (
    <div className="mt-2 space-y-1.5" onClick={e => e.stopPropagation()}>
      {/* Mini Per-PDF Search Form (Strictly Inside This PDF Only) */}
      <form onSubmit={handleSearchSubmit} className="flex items-center gap-1">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setAiError('');
              if (!e.target.value.trim()) {
                stopLocalNepaliSpeech();
                setIsSpeakingLocalAi(false);
                setSubmittedQuery('');
                setAiResult(null);
                setLocalAiResult(null);
                setLastAiSig('');
              }
            }}
            placeholder={`${shortTitle ? `${shortTitle} (५., दफा, सारांश)` : 'दफा, ५. वा सारांश'} खोज...`}
            className={`w-full pl-6 pr-5 py-1 text-[11px] rounded-md border border-slate-200 bg-white/90 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 ${styles.ring}`}
          />
          {(hasQuery || hasSubmittedQuery) && (
            <button
              type="button"
              onClick={handleClear}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              title="खाली गर्नुहोस्"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={!hasQuery || aiLoading || localAiLoading}
          title="यस PDF भित्र मात्र खोज्नुहोस्"
          className={`inline-flex items-center justify-center px-2 py-1 rounded-md text-white text-[10px] font-bold gap-1 disabled:bg-slate-200 disabled:text-slate-400 transition-colors cursor-pointer shrink-0 ${styles.btn}`}
        >
          {aiLoading || localAiLoading ? (
            <RefreshCw className="w-3 h-3 animate-spin" />
          ) : (
            <Search className="w-3 h-3" />
          )}
          <span className="hidden xl:inline">खोज</span>
        </button>
      </form>

      {/* AI Error if triggered */}
      {aiError && (
        <div className="rounded bg-amber-50 border border-amber-200 px-2 py-1 text-[10px] text-amber-900 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 min-w-0">
            <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />
            <span className="truncate">{aiError}</span>
          </div>
          {!canUseGeminiAi && !isAdminOrOwner && (
            <button
              type="button"
              onClick={openKeySetupModal}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[9px] font-bold shrink-0 cursor-pointer"
            >
              <KeyRound className="w-2.5 h-2.5" />
              <span>Key राख्नुहोस्</span>
            </button>
          )}
        </div>
      )}

      {/* Zero-Cost Local Single-PDF AI Card */}
      {!aiResult &&
        !localAiLoading &&
        localAiResult &&
        hasSubmittedQuery &&
        localAiResult.items.length > 0 && (
          <div className="rounded-md border border-indigo-200 bg-gradient-to-br from-indigo-50/45 via-white to-emerald-50/25 p-2 space-y-1.5 text-[10px]">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold text-[9px]">
                <Sparkles className="w-2.5 h-2.5 text-indigo-700" />
                <span>यस PDF भित्र स्थानीय AI उत्तर</span>
              </span>
              {localAiResult.spokenReply && (
                <button
                  type="button"
                  onClick={() => {
                    if (isSpeakingLocalAi) {
                      stopLocalNepaliSpeech();
                      setIsSpeakingLocalAi(false);
                    } else {
                      setIsSpeakingLocalAi(true);
                      speakLocalNepaliText(localAiResult.spokenReply, () =>
                        setIsSpeakingLocalAi(false)
                      );
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold cursor-pointer ${
                    isSpeakingLocalAi
                      ? 'bg-rose-600 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  }`}
                >
                  {isSpeakingLocalAi ? (
                    <>
                      <VolumeX className="w-2.5 h-2.5" />
                      <span>रोक्नुहोस्</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-2.5 h-2.5" />
                      <span>सुन्नुहोस्</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {localAiResult.items.slice(0, 1).map((item, idx) => (
              <div key={`${item.sectionCitation}_${idx}`} className="space-y-1">
                <div className="flex flex-wrap items-center gap-1 rounded bg-amber-50/90 border border-amber-200 border-l-2 border-l-amber-500 px-1.5 py-0.5 font-bold text-slate-950">
                  <span className="px-1 rounded bg-amber-200/80 text-amber-950">
                    {item.sectionCitation}
                  </span>
                  {item.sectionTitle && <span>{item.sectionTitle}</span>}
                  {item.matchedUpdafaLabel && (
                    <span className="px-1 rounded bg-teal-100 text-teal-900 border border-teal-300">
                      {item.matchedUpdafaLabel}
                      {item.matchedUpdafaTitle ? ` (${item.matchedUpdafaTitle})` : ''}
                    </span>
                  )}
                </div>
                <p className="rounded bg-white border border-slate-200 px-2 py-1 text-[10px] text-slate-800 leading-snug">
                  {item.conciseSummary}
                </p>
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenPdf(
                        item.pdfPath,
                        String(item.page || '1'),
                        getDisplaySectionId(item.row) || item.sectionTitle
                      )
                    }
                    className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-semibold cursor-pointer"
                  >
                    PDF पृ. {item.page}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenModal(item.row, docRows)}
                    className="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[9px] font-semibold cursor-pointer"
                  >
                    विवरण
                  </button>
                </div>
              </div>
            ))}

            <SearchFeedbackControls
              compact
              source="card"
              query={submittedQuery}
              scopeBadge={localAiResult.scope.scopeDecision.scopeBadge || pdfName}
              scopeTier={1}
              elapsedMs={localAiResult.elapsedMs}
              spokenReply={localAiResult.spokenReply}
              presetPdfPath={pdfPath}
              presetPdfName={pdfName}
              documents={singleDocList}
              items={localAiResult.items.map(it => ({
                pdfPath: it.pdfPath,
                pdfName: it.pdfName,
                cleanPdfTitle: it.cleanPdfTitle,
                sectionCitation: it.sectionCitation,
                sectionTitle: it.sectionTitle,
                matchedUpdafaLabel: it.matchedUpdafaLabel,
                conciseSummary: it.conciseSummary,
                score: it.score,
                hasDafaRec: Boolean(it.dafaRec),
              }))}
              onRetryQuery={() => {
                void runLocalDocAiEngine(submittedQuery);
              }}
            />
          </div>
        )}

      {/* Structured AI Verified PDF Answer (Strict Single-PDF Scope, Parity with Top Search Bar) */}
      {aiResult && aiResult.answerNepali && !aiLoading && hasSubmittedQuery && (
        <div className="rounded-md border border-indigo-200 bg-indigo-50/40 p-2 space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-1 text-[9px]">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold">
              <FileText className="w-2.5 h-2.5" />
              <span>यस PDF भित्र प्रमाणित</span>
            </span>
            {aiResult.extractedPdfUsed && (
              <span className="text-emerald-700 font-semibold">· PDF पाठ प्रमाणित</span>
            )}
          </div>

          {(aiResult.headerTitle || primaryMatchedRow) && (
            <div className="rounded bg-amber-50/90 border border-amber-200 border-l-2 border-l-amber-500 px-1.5 py-1 flex flex-wrap items-center gap-1 text-[10px] font-bold text-slate-950">
              {primaryMatchedRow && (
                <span className="px-1 py-0.2 rounded bg-amber-200/80 text-amber-950">
                  {isAnusuchiRow(primaryMatchedRow)
                    ? formatAnusuchiIdOnly(primaryMatchedRow.anusuchi_id) || 'अनुसूची'
                    : `${primaryMatchedRow.type || 'दफा'} ${getDisplaySectionId(primaryMatchedRow) || ''}`.trim()}
                </span>
              )}
              <span>
                {aiResult.headerTitle ||
                  (primaryMatchedRow
                    ? getDisplaySectionTitle(primaryMatchedRow) ||
                      formatAnusuchiTitleClean(primaryMatchedRow.anusuchi_title)
                    : '')}
              </span>
            </div>
          )}

          <div className="rounded bg-white border border-slate-200 px-2 py-1.5 space-y-1">
            <div className="text-[9px] font-extrabold text-emerald-800">सारांश:</div>
            <p className="text-[11px] text-slate-800 leading-relaxed whitespace-pre-line">
              {aiResult.answerNepali}
            </p>
            {aiResult.keyPoints && aiResult.keyPoints.length > 0 && (
              <ul className="list-disc pl-3.5 space-y-0.5 text-[10px] text-slate-700 pt-1 border-t border-slate-100">
                {aiResult.keyPoints.map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1 text-[9px] text-slate-600">
            <span className="truncate">
              <strong className="text-slate-800">स्रोत:</strong> {aiResult.confirmedPdfName || pdfName}{' '}
              {aiResult.pageLabel ? `· ${aiResult.pageLabel}` : ''}
            </span>
            {primaryMatchedRow && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    onOpenPdf(
                      primaryMatchedRow.pdf_path,
                      String(getDisplaySectionPage(primaryMatchedRow) || '1'),
                      getDisplaySectionId(primaryMatchedRow) || getDisplaySectionTitle(primaryMatchedRow)
                    )
                  }
                  className="px-1.5 py-0.5 rounded bg-rose-600 text-white font-semibold cursor-pointer"
                >
                  PDF पृष्ठ
                </button>
                {onOpenMdSync && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenMdSync(
                        primaryMatchedRow.pdf_name,
                        String(getDisplaySectionPage(primaryMatchedRow) || '1')
                      )
                    }
                    className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold cursor-pointer"
                  >
                    MD
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Instant Matches Strictly Within This PDF */}
      {hasSubmittedQuery && (
        <div className="rounded-md border border-slate-200 bg-white p-1.5 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 px-0.5">
            <span className={`px-1.5 py-0.2 rounded border font-semibold ${styles.badge}`}>
              यस PDF मात्र · {toDevaDigits(effectiveMatches.length)} नतिजा
            </span>
            <div className="flex items-center gap-1">
              {/* Compact Kind Filter (Parity with Top Search Bar) */}
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded border border-slate-200 text-[9px]">
                <button
                  type="button"
                  onClick={() => setKindFilter('all')}
                  className={`px-1.5 py-0.2 rounded font-semibold cursor-pointer ${
                    kindFilter === 'all' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  सबै
                </button>
                <button
                  type="button"
                  onClick={() => setKindFilter('dafa')}
                  className={`px-1.5 py-0.2 rounded font-semibold cursor-pointer ${
                    kindFilter === 'dafa' ? 'bg-indigo-600 text-white' : 'text-slate-600'
                  }`}
                >
                  दफा
                </button>
                <button
                  type="button"
                  onClick={() => setKindFilter('anusuchi')}
                  className={`px-1.5 py-0.2 rounded font-semibold cursor-pointer ${
                    kindFilter === 'anusuchi' ? 'bg-purple-700 text-white' : 'text-slate-600'
                  }`}
                >
                  अनुसूची
                </button>
              </div>
              <button
                type="button"
                onClick={handleClear}
                className="text-slate-400 hover:text-slate-700 cursor-pointer px-0.5"
                title="बन्द गर्नुहोस्"
              >
                ✕
              </button>
            </div>
          </div>

          {pdfSummaryHit && pdfSummaryHit.snippet && (
            <div className="rounded border border-teal-200 bg-teal-50/50 p-1.5 space-y-1 text-[10px]">
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1 flex-wrap">
                  <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-teal-100 text-teal-900 border border-teal-300">
                    PDF सारांशमा भेटियो
                  </span>
                  {pdfSummaryHit.totalKeywordCount >= 2 && (
                    <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-200">
                      {toDevaDigits(pdfSummaryHit.matchedKeywordCount)}/{toDevaDigits(pdfSummaryHit.totalKeywordCount)} शब्द
                    </span>
                  )}
                </div>
                {onSummarizePdf && (
                  <button
                    type="button"
                    onClick={() => onSummarizePdf(pdfPath)}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-teal-700 text-white text-[9px] font-semibold cursor-pointer shrink-0"
                  >
                    <BookOpen className="w-2.5 h-2.5" />
                    <span>सारांश</span>
                  </button>
                )}
              </div>
              <div className="text-slate-700 leading-snug bg-white rounded border border-teal-100 px-1.5 py-0.5">
                {splitTextForHighlight(pdfSummaryHit.snippet, submittedQuery).map((part, pIdx) =>
                  part.match ? (
                    <mark key={pIdx} className="bg-amber-200/80 text-slate-950 rounded px-0.5">
                      {part.text}
                    </mark>
                  ) : (
                    <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                  )
                )}
              </div>
            </div>
          )}

          {effectiveMatches.length === 0 && !pdfSummaryHit ? (
            <div className="text-[10px] text-slate-500 py-1.5 px-1 space-y-1.5">
              <div className="text-center">यस PDF भित्र मिल्दो दफा/शीर्षक/सारांश भेटिएन।</div>
              {!localAiLoading && (!localAiResult || localAiResult.items.length === 0) && (
                <SearchFeedbackControls
                  compact
                  source="card"
                  query={submittedQuery}
                  scopeBadge={pdfName}
                  scopeTier={1}
                  presetPdfPath={pdfPath}
                  presetPdfName={pdfName}
                  documents={singleDocList}
                  items={[]}
                  onRetryQuery={() => {
                    void runLocalDocAiEngine(submittedQuery);
                  }}
                />
              )}
            </div>
          ) : effectiveMatches.length > 0 ? (
            <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
              {shownMatches.map((row, idx) => {
                const isAnu = isAnusuchiRow(row);
                const secId = getDisplaySectionId(row);
                const secTitle = getDisplaySectionTitle(row);
                const secPage = getDisplaySectionPage(row);
                const anuId = formatAnusuchiIdOnly(row.anusuchi_id);
                const anuTitle = formatAnusuchiTitleClean(row.anusuchi_title);
                const rawPage = isAnu
                  ? row.anusuchi_print_page || secPage || '1'
                  : secPage || row.anusuchi_print_page || '1';
                const physPage = toPhysicalPdfPage(row.pdf_path, devaToNum(rawPage));
                const highlightText = isAnu
                  ? [anuId, anuTitle].filter(Boolean).join(' ')
                  : [secId, secTitle].filter(Boolean).join(' ');
                const badgeText = isAnu
                  ? anuId || 'अनुसूची'
                  : `${row.type || 'दफा'} ${secId || ''}`.trim();
                const titleText = isAnu ? anuTitle || secTitle : secTitle || anuTitle;

                const dafaRec = rowDafaMap.get(row);
                const cleanSumText = buildRowSummarySearchText(dafaRec);
                const displaySummary = getMatchedSummaryDisplayText(dafaRec, submittedQuery, 180);
                const summaryMatched = Boolean(cleanSumText && hasSummaryMatch(submittedQuery, cleanSumText));
                const matchMeta = matchMetaByRow.get(row);

                return (
                  <div
                    key={`${row.order_index ?? idx}_${secId}_${anuId}`}
                    className="rounded border border-slate-200 bg-slate-50/70 p-1.5 space-y-1"
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        {/* 1. Highlighted Header */}
                        <div
                          className="text-[10px] font-bold text-slate-900 rounded bg-amber-50/90 border border-amber-200/80 border-l-2 border-l-amber-500 px-1.5 py-0.5 flex items-center gap-1 flex-wrap"
                          title={titleText}
                        >
                          <span className="text-indigo-800 shrink-0">{badgeText}</span>
                          <span className="break-words">
                            {splitTextForHighlight(titleText, submittedQuery).map((part, pIdx) =>
                              part.match ? (
                                <mark key={pIdx} className="bg-amber-200/90 text-slate-950 rounded px-0.5">
                                  {part.text}
                                </mark>
                              ) : (
                                <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                              )
                            )}
                          </span>
                          {matchMeta && matchMeta.totalKeywordCount >= 2 && (
                            <span
                              className={`px-1 py-0.2 rounded text-[9px] font-bold border shrink-0 ${
                                matchMeta.matchedKeywordCount >= matchMeta.totalKeywordCount
                                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                  : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              }`}
                            >
                              {toDevaDigits(matchMeta.matchedKeywordCount)}/{toDevaDigits(matchMeta.totalKeywordCount)} शब्द
                            </span>
                          )}
                          {(matchMeta?.matchedIn.dafaSummary || (!matchMeta && summaryMatched)) && (
                            <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
                              दफा सारांश
                            </span>
                          )}
                          {matchMeta?.matchedIn.updafaSummary && (
                            <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-teal-100 text-teal-900 border border-teal-300 shrink-0">
                              उपदफा सारांश
                            </span>
                          )}
                          {hasCleanUpdafaSummary(dafaRec) && !matchMeta?.matchedIn.updafaSummary && (
                            <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-teal-50 text-teal-800 border border-teal-200 shrink-0">
                              उपदफा ✓
                            </span>
                          )}
                        </div>
                        {/* 2. सारांश (directly below Highlighted Header, directly above स्रोत) */}
                        {displaySummary && (
                          <div className="text-[10px] text-slate-700 leading-snug bg-white rounded border border-slate-100 px-1.5 py-0.5">
                            <span className="font-bold text-emerald-800 mr-1">सारांश:</span>
                            <span>
                              {splitTextForHighlight(displaySummary, submittedQuery).map((part, pIdx) =>
                                part.match ? (
                                  <mark key={pIdx} className="bg-amber-200/80 text-slate-950 rounded px-0.5">
                                    {part.text}
                                  </mark>
                                ) : (
                                  <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                                )
                              )}
                            </span>
                          </div>
                        )}
                        {/* 3. स्रोत (directly below सारांश) */}
                        <div className="text-[9px] text-slate-500">
                          <span className="font-bold text-slate-700">स्रोत:</span> {pdfName} · पृ. {toDeva(rawPage)}
                          {physPage !== devaToNum(rawPage) ? ` (PDF ${toDeva(physPage)})` : ''}
                        </div>
                      </div>
                      <div className="flex flex-col sm:flex-row items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenPdf(pdfPath, String(rawPage), highlightText)}
                          title="PDF पृष्ठ खोल्नुहोस्"
                          className="p-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                        >
                          <Eye className="w-2.5 h-2.5" />
                        </button>
                        {onOpenMdSync && (
                          <button
                            type="button"
                            onClick={() => onOpenMdSync(pdfName, String(rawPage))}
                            title="MD र PDF सिंक खोल्नुहोस्"
                            className="p-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 cursor-pointer"
                          >
                            <Columns className="w-2.5 h-2.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenModal(row, docRows)}
                          title="विवरण हेर्नुहोस्"
                          className="p-1 rounded bg-slate-200/70 hover:bg-slate-300/70 text-slate-800 cursor-pointer"
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                        </button>
                        {onOpenCompare && (
                          <button
                            type="button"
                            onClick={() => onOpenCompare(row)}
                            title="तुलना गर्नुहोस्"
                            className="p-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                          >
                            <GitCompare className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {effectiveMatches.length > limit && (
                <button
                  type="button"
                  onClick={() => setLimit(l => l + 6)}
                  className="w-full text-center py-0.5 text-[10px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                >
                  +{toDevaDigits(effectiveMatches.length - limit)} थप हेर्नुहोस्
                </button>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
