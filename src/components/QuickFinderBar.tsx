import React, { useState, useMemo } from 'react';
import {
  Search,
  X,
  FileText,
  Folder,
  Eye,
  BookOpen,
  Columns,
  GitCompare,
  Sparkles,
  CheckCircle2,
  ArrowRight,
  LogIn,
  Globe,
  RefreshCw,
  AlertCircle,
  ExternalLink,
  Volume2,
  VolumeX,
  Book,
  ClipboardList,
  FileSearch,
  KeyRound,
  Loader2,
  Trash2,
} from 'lucide-react';
import type {
  DocumentSummary,
  GroundingSource,
  LegalRow,
  SabdakoshEntry,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  searchSabdakosh,
  speakSabdakoshEntry,
  stopSabdakoshSpeech,
  type SabdakoshMatchResult,
} from '../utils/sabdakoshSearch';
import { FontSizeScope } from '../context/FontSizeContext';
import { FontSizeControls } from './FontSizeControls';
import {
  canonicalPdfKey,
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
  buildPdfSummaryLookupByRow,
  buildRowSummarySearchText,
  deduplicateRowsCanonical,
  getMatchedSummaryDisplayText,
  hasSummaryMatch,
  LegalRowMatchMeta,
  parseNaturalLegalQuery,
  PdfSummarySearchResult,
  searchLegalRowsWithFallback,
  searchPdfSummariesRanked,
  splitTextForHighlight,
} from '../utils/legalSearch';
import { toDevaDigits } from '../utils/summaryCoverage';
import { safeFetchJson } from '../utils/safeFetchJson';
import { getFirebaseAuthHeaders, useUserGeminiKeySession } from '../utils/userGeminiKeySession';
import {
  resolvePortalSearchScope,
  runLocalPortalAiSearch,
  speakLocalNepaliText,
  stopLocalNepaliSpeech,
  type LocalPortalAiSearchResult,
} from '../utils/portalSmartSearch';
import { hydrateSharedLearningRules } from '../services/searchQaSyncService';
import { SearchFeedbackControls } from './SearchFeedbackControls';

interface QuickFinderBarProps {
  isAdminOrOwner?: boolean;
  allRows: LegalRow[];
  documents?: DocumentSummary[];
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  sabdakoshEntries?: SabdakoshEntry[];
  onOpenModal: (row: LegalRow, contextList?: LegalRow[]) => void;
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  onOpenMdSync: (filename: string, page?: string) => void;
  onOpenCompare: (row: LegalRow) => void;
  onSummarizePdf?: (path: string, page?: string) => void;
  onSelectFolderById: (folderId: string) => void;
  onOpenReportTools?: (seed?: { tab?: 'analyze' | 'report' | 'crosscheck'; topic?: string; factsOrNotes?: string }) => void;
  externalVoiceQuery?: { text: string; seq: number } | null;
}

interface SmartAiResultState {
  mode: 'pdf-only' | 'pdf-and-internet';
  modelUsed: string;
  confirmedPdfName?: string;
  confirmedFolder?: string;
  confirmedPdfPath?: string;
  headerTitle?: string;
  pageLabel?: string;
  physicalPdfPage?: number;
  answerNepali: string;
  keyPoints: string[];
  groundingSources: GroundingSource[];
  searchQueries: string[];
  extractedPdfUsed: boolean;
  internetWarning?: string;
}

const QUICK_EXAMPLES = [
  { label: 'संविधान को धारा ५ मा के लेखिएको छ?', query: 'संविधान को धारा ५ मा के लेखिएको छ?' },
  { label: 'sambidhan ko dharaa 5 ma ke lekhiyeko cha?', query: 'sambidhan ko dharaa 5 ma ke lekhiyeko cha?' },
  { label: 'दफा ७', query: 'दफा ७' },
  { label: 'अनुसूची-१', query: 'अनुसूची १' },
  { label: 'मालपोत', query: 'मालपोत' },
];

export const QuickFinderBar: React.FC<QuickFinderBarProps> = ({
  isAdminOrOwner = false,
  allRows,
  documents,
  cachedDafaMap,
  cachedPdfSummaries,
  sabdakoshEntries = [],
  onOpenModal,
  onOpenPdf,
  onOpenMdSync,
  onOpenCompare,
  onSummarizePdf,
  onSelectFolderById,
  onOpenReportTools,
  externalVoiceQuery,
}) => {
  const {
    currentUser,
    isSignedIn,
    hasPersonalKey,
    userApiKey,
    keyHint,
    keyStatus,
    verifiedMeta,
    savePersonalApiKey,
    clearPersonalApiKey,
  } = useUserGeminiKeySession();
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  // Search state (typing updates draft query only; filtering executes on Enter / खोज्नुहोस् / Clear / Voice)
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [useGoogleSearch, setUseGoogleSearch] = useState(false);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyMsg, setKeyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [kindFilter, setKindFilter] = useState<'all' | 'dafa' | 'anusuchi' | 'sabdartha'>('all');
  const [speakingSabdakoshId, setSpeakingSabdakoshId] = useState<string | null>(null);
  const [limit, setLimit] = useState(12);

  React.useEffect(() => {
    return () => {
      stopSabdakoshSpeech();
      stopLocalNepaliSpeech();
    };
  }, []);

  const [sabdakoshSourceFilter, setSabdakoshSourceFilter] = useState<'all' | 'bhumi' | 'brihat'>('all');

  const sabdakoshScopedEntries = useMemo(() => {
    if (kindFilter !== 'sabdartha') return [];
    return sabdakoshSourceFilter === 'bhumi'
      ? sabdakoshEntries.filter(e => !String(e.id || '').startsWith('bhs_'))
      : sabdakoshSourceFilter === 'brihat'
      ? sabdakoshEntries.filter(e => String(e.id || '').startsWith('bhs_'))
      : sabdakoshEntries;
  }, [sabdakoshEntries, kindFilter, sabdakoshSourceFilter]);

  const sabdakoshMatches: SabdakoshMatchResult[] = useMemo(() => {
    if (kindFilter !== 'sabdartha') return [];
    const raw = submittedQuery.trim();
    if (!raw) return [];
    return searchSabdakosh(sabdakoshScopedEntries, raw);
  }, [sabdakoshScopedEntries, submittedQuery, kindFilter]);

  // AI Smart Search + Local Zero-Key Semantic Brain states
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiResult, setAiResult] = useState<SmartAiResultState | null>(null);
  const [lastAiQueryKey, setLastAiQueryKey] = useState('');
  const [localAiLoading, setLocalAiLoading] = useState(false);
  const [localAiResult, setLocalAiResult] = useState<LocalPortalAiSearchResult | null>(null);
  const [isSpeakingLocalAi, setIsSpeakingLocalAi] = useState(false);
  const localAiSeqRef = React.useRef(0);

  React.useEffect(() => {
    void hydrateSharedLearningRules();
  }, []);

  const canonicalDafaIdx = useMemo(
    () => getCachedCanonicalDafaLookupIndex(cachedDafaMap),
    [cachedDafaMap]
  );

  const rowDafaMap = useMemo(
    () => ({
      get: (r: LegalRow): StoredDafaSummaryRecord | undefined =>
        findBestDafaRecordForRow(r, cachedDafaMap, canonicalDafaIdx),
    }),
    [cachedDafaMap, canonicalDafaIdx]
  );

  const pdfSummaryLookup = useMemo(
    () => buildPdfSummaryLookupByRow(cachedPdfSummaries),
    [cachedPdfSummaries]
  );

  const runLocalAiEngine = React.useCallback(
    async (rawText: string, filterOverride?: 'all' | 'dafa' | 'anusuchi' | 'sabdartha') => {
      const activeKind = filterOverride ?? kindFilter;
      const trimmed = rawText.trim();
      if (!trimmed || activeKind === 'sabdartha') {
        setLocalAiResult(null);
        setLocalAiLoading(false);
        return;
      }
      const seq = ++localAiSeqRef.current;
      setLocalAiLoading(true);
      try {
        const res = await runLocalPortalAiSearch({
          query: trimmed,
          documents: documents || [],
          allRows,
          cachedDafaMap,
          cachedPdfSummaries,
          presetScope: { type: 'portal' },
          kindFilter: activeKind === 'dafa' || activeKind === 'anusuchi' ? activeKind : 'all',
          maxDistinctPdfs: 3,
        });
        if (seq !== localAiSeqRef.current) return;
        setLocalAiResult(res);
      } catch {
        if (seq === localAiSeqRef.current) {
          setLocalAiResult(null);
        }
      } finally {
        if (seq === localAiSeqRef.current) {
          setLocalAiLoading(false);
        }
      }
    },
    [allRows, cachedDafaMap, cachedPdfSummaries, documents, kindFilter]
  );

  React.useEffect(() => {
    if (externalVoiceQuery?.text) {
      setQuery(externalVoiceQuery.text);
      setSubmittedQuery(externalVoiceQuery.text);
      setKindFilter('all');
      void runLocalAiEngine(externalVoiceQuery.text, 'all');
    }
  }, [externalVoiceQuery, runLocalAiEngine]);

  const searchResult = useMemo(() => {
    const trimmed = submittedQuery.trim();
    if (!trimmed) {
      return {
        matches: [] as LegalRow[],
        matchMetaByRow: new Map<LegalRow, LegalRowMatchMeta>(),
        pdfSummaryMatches: [] as PdfSummarySearchResult[],
        pdfCount: 0,
        totalMatches: 0,
        parsed: parseNaturalLegalQuery(''),
        scopeBadge: '',
        effectiveQuery: '',
        scopedRows: allRows,
      };
    }

    const portalScope = resolvePortalSearchScope({
      query: trimmed,
      documents: documents || [],
      allRows,
      cachedPdfSummaries,
      presetScope: { type: 'portal' },
    });
    const scopedQ = portalScope.effectiveQuery || trimmed;

    const { prepared, scored } = searchLegalRowsWithFallback(
      portalScope.scopedRows,
      scopedQ,
      row => rowDafaMap.get(row),
      {
        allowAnusuchiOnDottedNumber: kindFilter === 'anusuchi',
        preFilter: row => {
          if (kindFilter === 'anusuchi' && !isAnusuchiRow(row) && !row.anusuchi_id) return false;
          if (kindFilter === 'dafa' && isAnusuchiRow(row)) return false;
          return true;
        },
        getPdfSummary: row =>
          pdfSummaryLookup.byPath.get(row.pdf_path) ||
          pdfSummaryLookup.byCanon.get(canonicalPdfKey(row.pdf_name || row.pdf_path)),
      }
    );
    const { parsed } = prepared;

    scored.sort(
      (a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0)
    );

    const metaMap = new Map<LegalRow, LegalRowMatchMeta>();
    for (const item of scored) {
      metaMap.set(item.row, item.matchMeta);
    }

    let finalRows = scored.map(item => item.row);
    if (parsed.docHintTokens.length > 0 && parsed.numberTokens.length > 0 && scored.length > 0) {
      const topScore = scored[0].score;
      finalRows = scored
        .filter(item => item.score >= topScore - 40)
        .map(item => item.row);
    }

    finalRows = deduplicateRowsCanonical(finalRows);

    const pdfSummaryMatches =
      kindFilter === 'all'
        ? searchPdfSummariesRanked(portalScope.scopedPdfSummaries, portalScope.scopedDocs, scopedQ)
        : ([] as PdfSummarySearchResult[]);

    const uniquePdfKeys = new Set(finalRows.map(r => r.pdf_path || r.pdf_name));
    for (const pm of pdfSummaryMatches) {
      uniquePdfKeys.add(pm.record.pdfPath || pm.record.pdfName);
    }

    return {
      matches: finalRows,
      matchMetaByRow: metaMap,
      pdfSummaryMatches,
      pdfCount: uniquePdfKeys.size,
      totalMatches: finalRows.length,
      parsed,
      scopeBadge: portalScope.scopeDecision.scopeBadge,
      effectiveQuery: scopedQ,
      scopedRows: portalScope.scopedRows,
    };
  }, [allRows, rowDafaMap, pdfSummaryLookup, cachedPdfSummaries, documents, submittedQuery, kindFilter]);

  const mergedMatches = useMemo(() => {
    const base = searchResult.matches;
    const rescued = localAiResult?.rescuedRows;
    if (!rescued || rescued.length === 0) return base;
    if (base.length === 0) return deduplicateRowsCanonical(rescued);
    const seen = new Set(base);
    const extra = rescued.filter(r => !seen.has(r));
    return deduplicateRowsCanonical([...base, ...extra]);
  }, [searchResult.matches, localAiResult]);

  const effectiveTotalMatches = mergedMatches.length;
  const effectivePdfCount = useMemo(() => {
    const s = new Set(mergedMatches.map(r => r.pdf_path || r.pdf_name));
    for (const pm of searchResult.pdfSummaryMatches) {
      s.add(pm.record.pdfPath || pm.record.pdfName);
    }
    return s.size;
  }, [mergedMatches, searchResult.pdfSummaryMatches]);

  const displayedMatches = useMemo(
    () => mergedMatches.slice(0, limit),
    [mergedMatches, limit]
  );

  const runAiSmartSearch = async (overrideQuery?: string, overrideGoogle?: boolean, forceHasKey = false) => {
    const activeQuery = (overrideQuery ?? query).trim();
    const activeGoogle = overrideGoogle ?? useGoogleSearch;
    if (!activeQuery) return;

    if (!canUseGeminiAi && !forceHasKey) {
      setAiResult(null);
      if (activeGoogle) {
        setShowKeyBox(true);
        setAiError('बाह्य इन्टरनेट खोजका लागि कृपया तल आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।');
      } else {
        // Local PDF/Dafa/Summary search runs cleanly with zero Gemini API calls
        setAiError('');
      }
      return;
    }

    const requestSignature = `${activeQuery}::${activeGoogle ? 'G' : 'PDF'}`;
    if (requestSignature === lastAiQueryKey && aiResult && !aiError) {
      return;
    }

    setAiLoading(true);
    setAiError('');
    setLastAiQueryKey(requestSignature);

    try {
      const portalScope = resolvePortalSearchScope({
        query: activeQuery,
        documents: documents || [],
        allRows,
        cachedPdfSummaries,
        presetScope: { type: 'portal' },
      });
      const canReuseComputed = activeQuery === submittedQuery.trim() && mergedMatches.length > 0;
      const topRows = canReuseComputed
        ? mergedMatches.slice(0, 5)
        : (() => {
            const { scored } = searchLegalRowsWithFallback(
              portalScope.scopedRows,
              portalScope.effectiveQuery || activeQuery,
              row => rowDafaMap.get(row),
              {
                allowAnusuchiOnDottedNumber: kindFilter === 'anusuchi',
                preFilter: row => {
                  if (kindFilter === 'anusuchi' && !isAnusuchiRow(row) && !row.anusuchi_id) return false;
                  if (kindFilter === 'dafa' && isAnusuchiRow(row)) return false;
                  return true;
                },
              }
            );
            scored.sort(
              (a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0)
            );
            return scored.slice(0, 5).map(x => x.row);
          })();

      const scoredCandidates = topRows.map(row => {
        const cleanSum = buildRowSummarySearchText(rowDafaMap.get(row));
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
          useGoogleSearch: activeGoogle,
          candidates: scoredCandidates,
          userApiKey: userApiKey || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
        }),
      });

      if (!ok || !data?.success || !data?.result) {
        setAiError(data?.error || 'खोज नतिजा तयार गर्न सकिएन।');
        setAiResult(null);
        return;
      }

      setAiResult(data.result as SmartAiResultState);
    } catch (err: any) {
      setAiError(err?.message || 'सर्भरसँग सम्पर्क हुन सकेन।');
      setAiResult(null);
    } finally {
      setAiLoading(false);
    }
  };

  const handleSelectKindFilter = (nextFilter: 'all' | 'dafa' | 'anusuchi' | 'sabdartha') => {
    if (nextFilter === 'sabdartha') {
      stopSabdakoshSpeech();
      setSpeakingSabdakoshId(null);
      setKindFilter('sabdartha');
      setSubmittedQuery('');
      setAiResult(null);
      setAiError('');
      setLastAiQueryKey('');
      return;
    }
    if (kindFilter === 'sabdartha') {
      stopSabdakoshSpeech();
      setSpeakingSabdakoshId(null);
      setSubmittedQuery('');
      setAiResult(null);
      setAiError('');
      setLastAiQueryKey('');
    }
    setKindFilter(nextFilter);
  };

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (kindFilter === 'sabdartha') {
      setSubmittedQuery(trimmed);
      setAiResult(null);
      setAiError('');
      return;
    }
    setSubmittedQuery(trimmed);
    setLimit(12);
    if (!trimmed) {
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      return;
    }
    void runLocalAiEngine(trimmed);
    void runAiSmartSearch(trimmed);
  };

  const hasQuery = query.trim().length > 0;
  const hasSubmittedQuery = submittedQuery.trim().length > 0;
  const primaryMatchedRow = mergedMatches[0];

  return (
    <FontSizeScope
      windowId="quick-finder"
      className="bg-white rounded-xl border border-slate-200 shadow-2xs p-3 sm:p-3.5 space-y-2.5"
    >
      {/* Row 1: Clean Search Scope Status + Font Controls (Single Sign-In lives in Navbar) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-2 text-xs min-w-0">
          {canUseGeminiAi ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>
                {currentUser?.email ? `${currentUser.email} · ` : ''}
                {isAdminOrOwner
                  ? 'Owner AI खोज सक्रिय'
                  : `व्यक्तिगत Gemini Key सक्रिय (${keyHint || 'सक्रिय'})`}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
              <Search className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>दफा, शीर्षक, दफा/उपदफा सारांश र PDF सारांश भित्र निःशुल्क खोज (बाह्य इन्टरनेटका लागि Key राख्नुहोस्)</span>
            </span>
          )}
        </div>

        <div className="flex items-center justify-between md:justify-end gap-2 shrink-0">
          <span className="text-[11px] text-slate-500 hidden xl:inline">
            {useGoogleSearch
              ? 'मोड: PDF + बाह्य इन्टरनेट खोज'
              : 'मोड: PDF मात्र (विस्तृत AI सारांश)'}
          </span>
          <FontSizeControls variant="light" />
        </div>
      </div>

      {/* Row 2: Search Box ("कुनै पनि विवरण खोज्नुहोस्") + Side Google Checkbox + Search Button */}
      <form onSubmit={handleSubmitSearch} className="flex flex-col lg:flex-row lg:items-center gap-2">
        <div className="flex-1 relative">
          <Search className="w-4 h-4 text-indigo-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setAiError('');
              if (!e.target.value.trim()) {
                setSubmittedQuery('');
                setAiResult(null);
                setLastAiQueryKey('');
              }
            }}
            placeholder={
              kindFilter === 'sabdartha'
                ? "शब्दार्थ खोज्न नेपाली वा Phonetic English (जस्तै: malpot, adhikar, नापी) टाइप गरी खोज्नुहोस् थिच्नुहोस्..."
                : "कुनै पनि विवरण खोज्नुहोस् (टाइप गरी Enter वा खोज्नुहोस् थिच्नुहोस्)..."
            }
            className="w-full pl-9 pr-9 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 bg-slate-50/70 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
          />
          {(hasQuery || hasSubmittedQuery) && (
            <button
              type="button"
              onClick={() => {
                stopLocalNepaliSpeech();
                setIsSpeakingLocalAi(false);
                setQuery('');
                setSubmittedQuery('');
                setAiResult(null);
                setLocalAiResult(null);
                setAiError('');
                setLastAiQueryKey('');
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
              title="खोजी खाली गर्नुहोस्"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 flex-wrap">
          {/* External Internet (बाह्य इन्टरनेट) Checkbox — searches PDF + Live External Internet */}
          <label
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-bold cursor-pointer select-none transition-colors ${
              useGoogleSearch
                ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
            }`}
            title="टिक लगाएमा स्थानीय PDF र बाह्य इन्टरनेट दुवै खोजिन्छ; नलगाएमा स्थानीय PDF भित्र मात्र खोजिन्छ"
          >
            <input
              type="checkbox"
              checked={useGoogleSearch}
              onChange={e => {
                const checked = e.target.checked;
                setUseGoogleSearch(checked);
                setAiError('');
                if (checked && !canUseGeminiAi) {
                  setShowKeyBox(true);
                  setKeyMsg({
                    type: 'err',
                    text: 'बाह्य इन्टरनेट खोज चलाउन कृपया आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।',
                  });
                }
              }}
              className="w-3.5 h-3.5 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
            />
            <Globe className={`w-3.5 h-3.5 ${useGoogleSearch ? 'text-emerald-600' : 'text-slate-500'}`} />
            <span>बाह्य इन्टरनेट</span>
          </label>

          {/* Search Submit Button */}
          <button
            type="submit"
            disabled={!hasQuery || aiLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-300 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {aiLoading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            <span>खोज्नुहोस्</span>
          </button>

          {/* Quick Kind Filter */}
          <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs">
            <button
              type="button"
              onClick={() => handleSelectKindFilter('all')}
              className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                kindFilter === 'all' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              सबै
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('dafa')}
              className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                kindFilter === 'dafa' ? 'bg-indigo-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              दफा / धारा
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('anusuchi')}
              className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                kindFilter === 'anusuchi' ? 'bg-purple-700 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              अनुसूची
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('sabdartha')}
              className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer flex items-center gap-1 ${
                kindFilter === 'sabdartha'
                  ? 'bg-amber-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="नेपाली बृहत् शब्दकोश र भूमि शब्दकोशका शब्दार्थ हेर्नुहोस्"
            >
              <Book className="w-3 h-3" />
              <span>शब्दार्थ</span>
            </button>
          </div>
        </div>
      </form>

      {/* Inline Personal Gemini API Key Box when बाह्य इन्टरनेट is ticked */}
      {!isAdminOrOwner && (showKeyBox || (useGoogleSearch && !hasPersonalKey)) && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-emerald-950">
              <KeyRound className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>बाह्य इन्टरनेट (Google Search) खोजका लागि आफ्नै Gemini API Key राख्नुहोस्</span>
            </div>
            <div className="flex items-center gap-2">
              <a
                href="https://aistudio.google.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 hover:underline"
              >
                <span>निःशुल्क Key लिनुहोस्</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={() => setShowKeyBox(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                title="लुकाउनुहोस्"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="password"
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              placeholder="आफ्नो Gemini API Key (AIza...) यहाँ Paste गर्नुहोस्"
              className="flex-1 px-3 py-1.5 rounded-lg border border-emerald-300 bg-white text-slate-900 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={keyStatus === 'checking' || !keyInput.trim()}
                onClick={async () => {
                  setKeyMsg(null);
                  const res = await savePersonalApiKey(keyInput);
                  if (res.ok) {
                    setKeyInput('');
                    setKeyMsg({ type: 'ok', text: res.message });
                    setAiError('');
                    setShowKeyBox(false);
                    if (query.trim()) {
                      setSubmittedQuery(query.trim());
                      void runAiSmartSearch(query.trim(), useGoogleSearch, true);
                    }
                  } else {
                    setKeyMsg({ type: 'err', text: res.message });
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-xs cursor-pointer shrink-0"
              >
                {keyStatus === 'checking' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>सेभ गरी खोज्नुहोस्</span>
              </button>
              {hasPersonalKey && (
                <button
                  type="button"
                  onClick={async () => {
                    await clearPersonalApiKey();
                    setKeyMsg({ type: 'ok', text: 'व्यक्तिगत Key हटाइयो।' });
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold text-xs cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>हटाउनुहोस्</span>
                </button>
              )}
            </div>
          </div>

          {keyMsg && (
            <div
              className={`text-[11px] font-semibold ${
                keyMsg.type === 'ok' ? 'text-emerald-800' : 'text-rose-700'
              }`}
            >
              {keyMsg.text}
            </div>
          )}
        </div>
      )}

      {/* Subtle Quick Examples when idle */}
      {kindFilter !== 'sabdartha' && !hasSubmittedQuery && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
          <span className="font-semibold text-slate-600">तत्काल उदाहरण:</span>
          {QUICK_EXAMPLES.map(ex => (
            <button
              key={ex.label}
              type="button"
              onClick={() => {
                setQuery(ex.query);
                setSubmittedQuery(ex.query);
                setLimit(12);
                setAiError('');
                void runLocalAiEngine(ex.query);
                void runAiSmartSearch(ex.query, useGoogleSearch);
              }}
              className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200 hover:border-indigo-200 font-medium transition-colors cursor-pointer"
            >
              {ex.label}
            </button>
          ))}
          {onOpenReportTools && (
            <>
              <button
                type="button"
                onClick={() => onOpenReportTools({ tab: 'analyze' })}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold transition-colors cursor-pointer"
              >
                <FileSearch className="w-3 h-3" />
                <span>फाइल/फोटो जाँच र दफा खोज</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenReportTools({ tab: 'report' })}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold transition-colors cursor-pointer"
              >
                <ClipboardList className="w-3 h-3" />
                <span>रिपोर्ट तयार</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* AI Error / Notice Banner */}
      {kindFilter !== 'sabdartha' && aiError && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{aiError}</span>
          </div>
          {!canUseGeminiAi && !isAdminOrOwner && (
            <button
              type="button"
              onClick={() => setShowKeyBox(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-bold shrink-0 cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              <span>Gemini Key राख्नुहोस्</span>
            </button>
          )}
        </div>
      )}

      {/* AI Loading Indicator */}
      {kindFilter !== 'sabdartha' && (aiLoading || localAiLoading) && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 flex items-center gap-2.5 text-xs font-semibold text-indigo-900">
          <RefreshCw className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
          <span>
            {useGoogleSearch && aiLoading
              ? 'व्यक्तिगत Gemini Key बाट स्थानीय PDF र बाह्य इन्टरनेट दुवैमा खोजिँदैछ...'
              : 'AI Brain द्वारा PDF रजिस्ट्री दायरा लक गरी सटीक दफा र उपदफा खोजिँदैछ...'}
          </span>
        </div>
      )}

      {/* Zero-Cost Local AI Brain Multi-PDF + Single-Updafa Answer Card */}
      {kindFilter !== 'sabdartha' &&
        !aiResult &&
        !localAiLoading &&
        localAiResult &&
        hasSubmittedQuery &&
        localAiResult.items.length > 0 && (
          <div className="rounded-xl border border-indigo-300 bg-gradient-to-br from-indigo-50/50 via-white to-emerald-50/30 p-3.5 sm:p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-300">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-700" />
                  <span>स्थानीय AI सटीक उत्तर (० API शुल्क)</span>
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-300 text-[11px]">
                  <Folder className="w-3 h-3 text-amber-700" />
                  <span>दायरा: {localAiResult.scope.scopeDecision.scopeBadge}</span>
                </span>
              </div>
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
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                    isSpeakingLocalAi
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  }`}
                >
                  {isSpeakingLocalAi ? (
                    <>
                      <VolumeX className="w-3.5 h-3.5" />
                      <span>सुनाउन रोक्नुहोस्</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>आवाजमा सुनाउनुहोस्</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {localAiResult.spokenReply && (
              <div className="rounded-lg bg-white/95 border border-indigo-200 px-3 py-2 text-xs sm:text-sm text-slate-900 leading-relaxed font-medium">
                {localAiResult.spokenReply}
              </div>
            )}

            <div className="space-y-2">
              {localAiResult.items.map((item, idx) => (
                <div
                  key={`${item.pdfPath}_${item.sectionCitation}_${idx}`}
                  className="rounded-lg bg-white border border-slate-200 p-2.5 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {localAiResult.items.length > 1 && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">
                          {toDevaDigits(idx + 1)}
                        </span>
                      )}
                      <span className="font-bold text-rose-800 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                        {item.cleanPdfTitle}
                      </span>
                      <span className="font-bold text-indigo-900 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                        {item.sectionCitation}
                        {item.sectionTitle ? ` — ${item.sectionTitle}` : ''}
                      </span>
                      {item.matchedUpdafaLabel && (
                        <span className="font-bold text-teal-900 bg-teal-50 border border-teal-300 px-2 py-0.5 rounded">
                          {item.matchedUpdafaLabel}
                          {item.matchedUpdafaTitle ? ` (${item.matchedUpdafaTitle})` : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenPdf(
                            item.pdfPath,
                            String(item.page || '1'),
                            getDisplaySectionId(item.row) || item.sectionTitle
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>PDF पृ. {item.page}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal(item.row, mergedMatches)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <span>विवरण</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-slate-800 leading-relaxed">{item.conciseSummary}</p>
                </div>
              ))}
            </div>

            <SearchFeedbackControls
              source="quickfinder"
              query={submittedQuery}
              scopeBadge={localAiResult.scope.scopeDecision.scopeBadge}
              scopeTier={localAiResult.scope.scopeDecision.tier}
              elapsedMs={localAiResult.elapsedMs}
              spokenReply={localAiResult.spokenReply}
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
              documents={documents || []}
              onRetryQuery={() => {
                void runLocalAiEngine(submittedQuery);
              }}
            />
          </div>
        )}

      {/* Focused AI Result Card */}
      {kindFilter !== 'sabdartha' && aiResult && !aiLoading && hasSubmittedQuery && (
        <div
          className={`rounded-xl border p-3.5 sm:p-4 space-y-2.5 ${
            aiResult.mode === 'pdf-and-internet'
              ? 'border-emerald-300 bg-emerald-50/40'
              : 'border-indigo-300 bg-indigo-50/35'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold">
              {aiResult.mode === 'pdf-and-internet' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300">
                  <Globe className="w-3.5 h-3.5 text-emerald-700" />
                  <span>PDF + बाह्य इन्टरनेट खोज नतिजा</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-300">
                  <FileText className="w-3.5 h-3.5 text-indigo-700" />
                  <span>PDF मात्र (पुष्टि गरिएको नतिजा)</span>
                </span>
              )}
              {aiResult.extractedPdfUsed && (
                <span className="text-[11px] font-semibold text-emerald-700">
                  · वास्तविक PDF पृष्ठ पाठ प्रमाणित
                </span>
              )}
            </div>
            <span className="text-[11px] font-mono text-slate-500">{aiResult.modelUsed}</span>
          </div>

          {aiResult.internetWarning && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>{aiResult.internetWarning}</span>
            </div>
          )}

          {/* 1. Highlighted Header */}
          {(aiResult.headerTitle || primaryMatchedRow) && (
            <div className="rounded-lg bg-amber-50/90 border border-amber-200 border-l-4 border-l-amber-500 px-3 py-2 flex flex-wrap items-center gap-2">
              {primaryMatchedRow && (
                <span className="px-2 py-0.5 rounded bg-amber-200/80 text-amber-950 text-[11px] font-bold">
                  {isAnusuchiRow(primaryMatchedRow)
                    ? formatAnusuchiIdOnly(primaryMatchedRow.anusuchi_id) || 'अनुसूची'
                    : `${primaryMatchedRow.type || 'दफा'} ${getDisplaySectionId(primaryMatchedRow) || ''}`.trim()}
                </span>
              )}
              <span className="font-bold text-slate-950 text-sm sm:text-base">
                {aiResult.headerTitle ||
                  (primaryMatchedRow
                    ? getDisplaySectionTitle(primaryMatchedRow) ||
                      formatAnusuchiTitleClean(primaryMatchedRow.anusuchi_title)
                    : '')}
              </span>
            </div>
          )}

          {/* 2. सारांश (directly below Highlighted Header, right above स्रोत) */}
          <div className="rounded-lg bg-white/90 border border-slate-200 px-3 py-2 space-y-1.5">
            <div className="text-[11px] font-extrabold text-emerald-800">सारांश:</div>
            <p className="text-xs sm:text-sm text-slate-800 leading-relaxed whitespace-pre-line">
              {aiResult.answerNepali}
            </p>
            {aiResult.keyPoints && aiResult.keyPoints.length > 0 && (
              <ul className="list-disc pl-5 space-y-1 text-xs text-slate-700 pt-1 border-t border-slate-100">
                {aiResult.keyPoints.map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            )}
          </div>

          {/* 3. स्रोत (directly below सारांश) */}
          {(aiResult.confirmedPdfName ||
            aiResult.confirmedFolder ||
            (aiResult.groundingSources && aiResult.groundingSources.length > 0)) && (
            <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
              {(aiResult.confirmedFolder || aiResult.confirmedPdfName) && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                  <span className="font-bold text-slate-800">स्रोत:</span>
                  {aiResult.confirmedFolder && (
                    <span className="font-semibold text-slate-800">{aiResult.confirmedFolder}</span>
                  )}
                  {aiResult.confirmedFolder && aiResult.confirmedPdfName && (
                    <ArrowRight className="w-3 h-3 text-slate-400" />
                  )}
                  {aiResult.confirmedPdfName && (
                    <span className="font-bold text-rose-800 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                      {aiResult.confirmedPdfName}
                    </span>
                  )}
                  {aiResult.pageLabel && (
                    <span className="font-mono font-semibold text-indigo-800 bg-white border border-indigo-200 px-2 py-0.5 rounded">
                      {aiResult.pageLabel}
                    </span>
                  )}
                </div>
              )}

              {aiResult.groundingSources && aiResult.groundingSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold text-emerald-900">बाहिरी स्रोत:</span>
                  {aiResult.groundingSources.map((src, idx) => (
                    <a
                      key={`${src.uri}_${idx}`}
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white hover:bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-medium"
                    >
                      <span className="truncate max-w-[240px]">{src.title}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {primaryMatchedRow && (
            <div className="pt-1 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onOpenPdf(
                    primaryMatchedRow.pdf_path,
                    String(getDisplaySectionPage(primaryMatchedRow) || '1'),
                    getDisplaySectionId(primaryMatchedRow) || getDisplaySectionTitle(primaryMatchedRow)
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Eye className="w-3 h-3" />
                <span>PDF पृष्ठ खोल्नुहोस्</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onOpenMdSync(
                    primaryMatchedRow.pdf_name,
                    String(getDisplaySectionPage(primaryMatchedRow) || '1')
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[11px] font-semibold cursor-pointer"
              >
                <Columns className="w-3 h-3" />
                <span>MD सिंक</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenModal(primaryMatchedRow, mergedMatches)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Sparkles className="w-3 h-3 text-amber-300" />
                <span>१०-स्तम्भ विवरण</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenCompare(primaryMatchedRow)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold cursor-pointer"
              >
                <GitCompare className="w-3 h-3" />
                <span>तुलना</span>
              </button>
              {onOpenReportTools && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenReportTools({
                      tab: 'report',
                      topic: submittedQuery || query,
                      factsOrNotes: `${aiResult.confirmedPdfName || ''}${aiResult.pageLabel ? ` (${aiResult.pageLabel})` : ''}: ${aiResult.answerNepali}`,
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                >
                  <ClipboardList className="w-3 h-3" />
                  <span>रिपोर्ट बनाऊ</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Matching शब्दार्थ / शब्दकोश Cards (shown only after typing and pressing खोज्नुहोस्) */}
      {kindFilter === 'sabdartha' && (
        <div className="pt-2 border-t border-amber-200/80 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-amber-950 flex-wrap">
              <Book className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                {hasSubmittedQuery ? (
                  <>
                    “{submittedQuery.trim()}” शब्दार्थ नतिजा:{' '}
                    <strong className="text-amber-800">{toDevaDigits(sabdakoshMatches.length)}</strong> शब्द
                  </>
                ) : (
                  <>
                    नेपाली बृहत् तथा भूमि शब्दकोश:{' '}
                    <strong className="text-amber-800">{toDevaDigits(sabdakoshScopedEntries.length)}</strong> शब्द उपलब्ध
                  </>
                )}
              </span>
              <div className="inline-flex items-center bg-amber-100/70 p-0.5 rounded-lg border border-amber-200 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSabdakoshSourceFilter('all')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sabdakoshSourceFilter === 'all'
                      ? 'bg-amber-700 text-white'
                      : 'text-amber-900 hover:bg-amber-200/60'
                  }`}
                >
                  दुवै शब्दकोश
                </button>
                <button
                  type="button"
                  onClick={() => setSabdakoshSourceFilter('bhumi')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sabdakoshSourceFilter === 'bhumi'
                      ? 'bg-amber-700 text-white'
                      : 'text-amber-900 hover:bg-amber-200/60'
                  }`}
                >
                  भूमि शब्दकोश
                </button>
                <button
                  type="button"
                  onClick={() => setSabdakoshSourceFilter('brihat')}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    sabdakoshSourceFilter === 'brihat'
                      ? 'bg-amber-700 text-white'
                      : 'text-amber-900 hover:bg-amber-200/60'
                  }`}
                >
                  नेपाली बृहत् शब्दकोश
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('all')}
              className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              दफा खोजमा फर्कनुहोस् ✕
            </button>
          </div>

          {!hasSubmittedQuery && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs text-amber-950 space-y-2">
              <div className="font-semibold">
                नेपाली वा Phonetic English शब्द टाइप गरी माथिको <strong>“खोज्नुहोस्”</strong> (वा Enter) थिच्नुहोस्।
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-amber-800 font-semibold">उदाहरण खोज:</span>
                {['malpot', 'jagga', 'adhikar', 'नापी', 'हदबन्दी'].map(ex => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => {
                      setQuery(ex);
                      setSubmittedQuery(ex);
                    }}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-100 text-amber-900 border border-amber-200 font-medium cursor-pointer"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}

          {hasSubmittedQuery && sabdakoshMatches.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 max-h-[420px] overflow-y-auto pr-1">
            {sabdakoshMatches.slice(0, 40).map(({ entry, matchType }) => {
              const isSpeaking = speakingSabdakoshId === entry.id;
              return (
                <div
                  key={entry.id}
                  className={`rounded-xl border p-3 sm:p-4 space-y-2 transition-all shadow-2xs ${
                    matchType === 'exact'
                      ? 'border-emerald-400 bg-gradient-to-br from-emerald-50/70 via-white to-amber-50/30 ring-1 ring-emerald-200/70'
                      : 'border-amber-300/80 bg-gradient-to-br from-amber-50/70 via-white to-amber-50/30'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-amber-200 text-amber-950 border border-amber-300">
                          शब्दार्थ
                        </span>
                        {matchType === 'exact' && submittedQuery.trim().length > 0 && (
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-600 text-white">
                            सटीक अर्थ (Exact)
                          </span>
                        )}
                        <h4 className="font-extrabold text-sm sm:text-base text-slate-950">
                          {entry.word}
                        </h4>
                        {entry.romanized && (
                          <span className="text-xs font-mono text-slate-600 font-medium">
                            ({entry.romanized})
                          </span>
                        )}
                        {entry.englishTerm && (
                          <span className="text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 px-1.5 py-0.5 rounded">
                            {entry.englishTerm}
                          </span>
                        )}
                        {entry.category && (
                          <span className="text-[10px] font-bold text-amber-800 bg-amber-100/80 border border-amber-200 px-1.5 py-0.5 rounded">
                            {entry.category}
                          </span>
                        )}
                      </div>

                      {entry.referenceLaw && (
                        <div className="text-[11px] font-semibold text-indigo-800">
                          कानुनी सन्दर्भ: {entry.referenceLaw}
                        </div>
                      )}
                    </div>

                    {/* Action Buttons: TTS Audio & PDF Link */}
                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          if (isSpeaking) {
                            stopSabdakoshSpeech();
                            setSpeakingSabdakoshId(null);
                          } else {
                            setSpeakingSabdakoshId(entry.id);
                            speakSabdakoshEntry(entry, {
                              onStart: () => setSpeakingSabdakoshId(entry.id),
                              onEnd: () => setSpeakingSabdakoshId(null),
                              onError: () => setSpeakingSabdakoshId(null),
                            });
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer shadow-sm active:scale-95 ${
                          isSpeaking
                            ? 'bg-rose-600 hover:bg-rose-500 text-white animate-pulse'
                            : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        }`}
                        title="शब्द र यसको नेपाली अर्थ आवाजमा सुन्नुहोस् (TTS)"
                      >
                        {isSpeaking ? (
                          <>
                            <VolumeX className="w-3.5 h-3.5 text-amber-200" />
                            <span>रोक्नुहोस्</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>आवाजमा सुन्नुहोस्</span>
                          </>
                        )}
                      </button>

                      {entry.pdfPath && entry.page && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenPdf(
                              entry.pdfPath!,
                              String(entry.page || '1'),
                              entry.word
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                          title="शब्दकोशको मूल PDF पृष्ठ खोल्नुहोस्"
                        >
                          <Eye className="w-3 h-3" />
                          <span>PDF पृ. {entry.page}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Definition / Meaning text */}
                  <p className="text-xs sm:text-sm text-slate-800 leading-relaxed bg-white/95 rounded-lg border border-amber-200/60 p-2.5">
                    {entry.meaningNepali}
                  </p>

                  {entry.examples && entry.examples.length > 0 && (
                    <div className="text-[11px] text-slate-600 bg-amber-50/60 rounded px-2.5 py-1 space-y-0.5">
                      <span className="font-semibold text-slate-700">थप विवरण / उदाहरण: </span>
                      {entry.examples.join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          )}
          {hasSubmittedQuery && sabdakoshMatches.length === 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-center text-xs text-amber-900">
              “{submittedQuery.trim()}” शब्दकोशमा फेला परेन। कृपया हिज्जे जाँच्नुहोस् वा अर्को नेपाली वा Phonetic English शब्द टाइप गरी खोज्नुहोस्।
            </div>
          )}
        </div>
      )}

      {/* Local PDF Structure Matches (only when not in exclusive शब्दार्थ mode):
          - If NO valid Gemini key: strictly Header Title + PDF/Page location ONLY (no summary text)
          - If valid Gemini key: shown as supporting matched PDF structure list */}
      {kindFilter !== 'sabdartha' && hasSubmittedQuery && (!aiResult || aiResult.mode === 'pdf-only' || effectiveTotalMatches > 0 || searchResult.pdfSummaryMatches.length > 0) && (
        <div className="pt-2 border-t border-slate-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-slate-800 tabular-nums flex-wrap">
              {searchResult.scopeBadge && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-300 text-[11px] font-bold">
                  <Folder className="w-3 h-3 text-amber-700" />
                  <span>खोज क्षेत्र: {searchResult.scopeBadge}</span>
                </span>
              )}
              <span>
                PDF संरचना नतिजा: <strong className="text-indigo-700">{toDevaDigits(effectiveTotalMatches)}</strong> रेकर्ड
              </span>
              {searchResult.pdfSummaryMatches.length > 0 && (
                <>
                  <span className="text-slate-300">·</span>
                  <span>
                    <strong className="text-teal-700">{toDevaDigits(searchResult.pdfSummaryMatches.length)}</strong> PDF सारांश
                  </span>
                </>
              )}
              <span className="text-slate-300">·</span>
              <span>
                <strong className="text-rose-700">{toDevaDigits(effectivePdfCount)}</strong> PDF कागजात
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              {canUseGeminiAi
                ? useGoogleSearch
                  ? 'विस्तृत उत्तरका लागि "खोज्नुहोस्" थिच्नुहोस् (PDF + बाह्य इन्टरनेट)'
                  : 'विस्तृत उत्तरका लागि "खोज्नुहोस्" थिच्नुहोस् (PDF मात्र)'
                : 'उच्चतम शब्द-मिलान क्रम (शीर्षक · दफा/उपदफा सारांश · PDF सारांश)'}
            </span>
          </div>

          {/* Matching PDF सारांश Cards (Top Ranked by Highest Keyword Count) */}
          {searchResult.pdfSummaryMatches.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-teal-900 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-teal-600" />
                <span>PDF सारांश भित्र भेटिएका नतिजा ({toDevaDigits(searchResult.pdfSummaryMatches.length)})</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {searchResult.pdfSummaryMatches.slice(0, 4).map(pm => {
                  const pRec = pm.record;
                  const targetPath = pm.doc?.path || pRec.pdfPath;
                  const pdfDisplayTitle = (pm.doc?.filename || pRec.pdfName || '').replace(/\.pdf$/i, '');
                  return (
                    <div
                      key={pRec.docId || targetPath}
                      className="rounded-xl border border-teal-200 bg-teal-50/40 hover:bg-white p-2.5 space-y-1.5 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-100 text-teal-900 border border-teal-300">
                              PDF सारांश
                            </span>
                            {pm.totalKeywordCount >= 2 && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                  pm.matchedKeywordCount >= pm.totalKeywordCount
                                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                    : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                }`}
                              >
                                {toDevaDigits(pm.matchedKeywordCount)}/{toDevaDigits(pm.totalKeywordCount)} शब्द
                              </span>
                            )}
                            <span className="font-bold text-slate-900 text-xs leading-snug">
                              {splitTextForHighlight(pdfDisplayTitle, submittedQuery).map((part, pIdx) =>
                                part.match ? (
                                  <mark key={pIdx} className="bg-amber-200/90 text-slate-950 rounded px-0.5">
                                    {part.text}
                                  </mark>
                                ) : (
                                  <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                                )
                              )}
                            </span>
                          </div>
                          {pm.snippet && (
                            <div className="text-[11px] text-slate-700 leading-relaxed bg-white/90 rounded border border-teal-100 px-2 py-1">
                              {splitTextForHighlight(pm.snippet, submittedQuery).map((part, pIdx) =>
                                part.match ? (
                                  <mark key={pIdx} className="bg-amber-200/80 text-slate-950 rounded px-0.5">
                                    {part.text}
                                  </mark>
                                ) : (
                                  <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                                )
                              )}
                            </div>
                          )}
                          <div className="text-[10px] text-slate-500 font-medium">
                            स्रोत: {pRec.folderName || pm.doc?.folderName || ''}
                          </div>
                        </div>
                        <div className="flex flex-col gap-1 shrink-0">
                          {onSummarizePdf && targetPath && (
                            <button
                              type="button"
                              onClick={() => onSummarizePdf(targetPath)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-700 hover:bg-teal-600 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              <BookOpen className="w-3 h-3" />
                              <span>PDF सारांश</span>
                            </button>
                          )}
                          {targetPath && (
                            <button
                              type="button"
                              onClick={() => onOpenPdf(targetPath, '1')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              <span>PDF</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {effectiveTotalMatches === 0 && searchResult.pdfSummaryMatches.length === 0 ? (
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-center text-xs text-slate-500">
              <div>
                “{submittedQuery}” सँग मिल्दो कुनै दफा, धारा, अनुसूची वा PDF सारांश संग्रहमा फेला परेन।
                {!useGoogleSearch && ' PDF + बाह्य इन्टरनेटबाट खोज्न "बाह्य इन्टरनेट" चेकमार्कमा टिक लगाउनुहोस्।'}
              </div>
              {!localAiLoading && (!localAiResult || localAiResult.items.length === 0) && (
                <div className="text-left">
                  <SearchFeedbackControls
                    source="quickfinder"
                    query={submittedQuery}
                    scopeBadge={localAiResult?.scope.scopeDecision.scopeBadge || 'सबै PDF'}
                    scopeTier={localAiResult?.scope.scopeDecision.tier}
                    items={[]}
                    documents={documents || []}
                    onRetryQuery={() => {
                      void runLocalAiEngine(submittedQuery);
                    }}
                  />
                </div>
              )}
            </div>
          ) : effectiveTotalMatches > 0 ? (
            <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {displayedMatches.map((row, idx) => {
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
                const dafaRec = rowDafaMap.get(row);
                const cleanSumText = buildRowSummarySearchText(dafaRec);
                const activeMatchQ = searchResult.effectiveQuery || submittedQuery;
                const displaySummaryText = getMatchedSummaryDisplayText(dafaRec, activeMatchQ, 260);
                const hasCleanSummary = Boolean(displaySummaryText);
                const summaryMatched = Boolean(cleanSumText && hasSummaryMatch(activeMatchQ, cleanSumText));
                const matchMeta = searchResult.matchMetaByRow.get(row);
                const highlightText = isAnu
                  ? [anuId, anuTitle].filter(Boolean).join(' ')
                  : [secId, secTitle].filter(Boolean).join(' ');
                const headerTitleText = isAnu ? anuTitle || secTitle : secTitle || anuTitle;

                return (
                  <div
                    key={`${row.order_index ?? idx}_${row.pdf_path}_${secId}_${anuId}`}
                    className="rounded-xl border border-slate-200 hover:border-indigo-300 bg-slate-50/50 hover:bg-white p-3 transition-colors space-y-2"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        {/* 1. Highlighted Header */}
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-amber-50/90 border border-amber-200/90 border-l-4 border-l-amber-500 px-2.5 py-1.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              isAnu
                                ? 'bg-purple-100 text-purple-800 border border-purple-200'
                                : 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                            }`}
                          >
                            {isAnu ? anuId || 'अनुसूची' : `${row.type || 'दफा'} ${secId || ''}`.trim()}
                          </span>
                          <span className="font-bold text-slate-950 text-xs sm:text-sm leading-snug">
                            {splitTextForHighlight(headerTitleText, submittedQuery).map((part, pIdx) =>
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
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                matchMeta.matchedKeywordCount >= matchMeta.totalKeywordCount
                                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                  : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              }`}
                            >
                              {toDevaDigits(matchMeta.matchedKeywordCount)}/{toDevaDigits(matchMeta.totalKeywordCount)} शब्द
                            </span>
                          )}
                          {(matchMeta?.matchedIn.dafaSummary || (!matchMeta && summaryMatched)) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              दफा सारांश
                            </span>
                          )}
                          {matchMeta?.matchedIn.updafaSummary && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-100 text-teal-900 border border-teal-300">
                              उपदफा सारांश
                            </span>
                          )}
                          {matchMeta?.matchedIn.pdfSummary && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-cyan-100 text-cyan-900 border border-cyan-200">
                              PDF सारांश
                            </span>
                          )}
                          {hasCleanUpdafaSummary(dafaRec) && !matchMeta?.matchedIn.updafaSummary && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200">
                              उपदफा ✓
                            </span>
                          )}
                        </div>

                        {/* 2. सारांश (directly below Highlighted Header, directly above स्रोत) */}
                        {hasCleanSummary && (
                          <div className="rounded-lg bg-white border border-slate-200/90 px-2.5 py-1.5 text-xs text-slate-800 leading-relaxed">
                            <span className="font-bold text-emerald-800 mr-1">सारांश:</span>
                            <span>
                              {splitTextForHighlight(displaySummaryText, submittedQuery).map((part, pIdx) =>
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

                        {/* 3. स्रोत (directly below सारांश — PDF Title prominently displayed) */}
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 pt-0.5">
                          <span className="font-bold text-slate-800">स्रोत:</span>
                          <button
                            type="button"
                            onClick={() => onSelectFolderById(row.folder_id)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-200/70 hover:bg-slate-200 text-slate-800 font-semibold cursor-pointer"
                            title="यो फोल्डर खोल्नुहोस्"
                          >
                            <Folder className="w-3 h-3 text-amber-600" />
                            <span>{row.folder_name}</span>
                          </button>
                          {row.subfolder_name && (
                            <>
                              <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                              <span className="text-slate-600 font-medium">{row.subfolder_name}</span>
                            </>
                          )}
                          <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="inline-flex items-center gap-1 font-bold text-rose-800 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                            <FileText className="w-3 h-3 shrink-0" />
                            <span>
                              {splitTextForHighlight(row.pdf_name, submittedQuery).map((part, pIdx) =>
                                part.match ? (
                                  <mark key={pIdx} className="bg-amber-200/90 text-slate-950 rounded px-0.5">
                                    {part.text}
                                  </mark>
                                ) : (
                                  <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                                )
                              )}
                            </span>
                            <span className="text-rose-600 font-mono">
                              (पृ. {toDeva(rawPage)}{physPage !== devaToNum(rawPage) ? ` → PDF ${toDeva(physPage)}` : ''})
                            </span>
                          </span>
                        </div>
                      </div>

                      {/* 1-Click Actions */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onOpenPdf(row.pdf_path, String(rawPage), highlightText)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                          title="मूल PDF को ठीक यही पृष्ठ खोल्नुहोस्"
                        >
                          <Eye className="w-3 h-3" />
                          <span>PDF पृष्ठ</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenMdSync(row.pdf_name, String(rawPage))}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[11px] font-semibold transition-colors cursor-pointer"
                          title="Markdown र PDF सँगै खोल्नुहोस्"
                        >
                          <Columns className="w-3 h-3" />
                          <span>MD</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenModal(row, mergedMatches)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                          title="१०-स्तम्भ विवरण हेर्नुहोस्"
                        >
                          <Sparkles className="w-3 h-3 text-amber-300" />
                          <span>विवरण</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenCompare(row)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-[11px] font-semibold transition-colors cursor-pointer"
                          title="तुलना दृश्यमा खोल्नुहोस्"
                        >
                          <GitCompare className="w-3 h-3" />
                          <span>तुलना</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {effectiveTotalMatches > limit && (
                <div className="pt-1 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setLimit(l => l + 20)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>थप नतिजा देखाउनुहोस् ({toDevaDigits(effectiveTotalMatches - limit)} बाँकी)</span>
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </FontSizeScope>
  );
};
