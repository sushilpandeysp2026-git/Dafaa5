import React, { useState, useMemo } from 'react';
import {
  Search,
  X,
  Globe,
  RefreshCw,
  FileText,
  Eye,
  Columns,
  Sparkles,
  GitCompare,
  BookOpen,
  Book,
  Volume2,
  VolumeX,
  Square,
  AlertCircle,
  ExternalLink,
  ArrowRight,
  KeyRound,
  Loader2,
  Trash2,
} from 'lucide-react';
import type {
  DocumentSummary,
  GroundingSource,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
  SabdakoshEntry,
} from '../types';
import {
  searchSabdakosh,
  speakSabdakoshEntry,
  stopSabdakoshSpeech,
  type SabdakoshMatchResult,
} from '../utils/sabdakoshSearch';
import type { ThemeColor } from './UnifiedFolderView';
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
import { SearchFeedbackControls } from './SearchFeedbackControls';

interface FolderQuickSearchProps {
  isAdminOrOwner?: boolean;
  folderId: string;
  folderName: string;
  themeColor: ThemeColor;
  folderRows: LegalRow[];
  documents?: DocumentSummary[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  sabdakoshEntries?: SabdakoshEntry[];
  onOpenModal: (row: LegalRow, contextList?: LegalRow[]) => void;
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  onOpenMdSync?: (filename: string, page?: string) => void;
  onOpenCompare?: (row: LegalRow) => void;
  onSummarizePdf?: (path: string, page?: string) => void;
}

interface FolderSmartAiResult {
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

interface FolderSearchThemeStyle {
  wrapBorder: string;
  wrapBg: string;
  iconText: string;
  inputFocus: string;
  submitBtn: string;
  scopeBadge: string;
  resultAccent: string;
}

const SEARCH_THEME_STYLES: Record<ThemeColor, FolderSearchThemeStyle> = {
  red: {
    wrapBorder: 'border-red-200',
    wrapBg: 'bg-red-50/40',
    iconText: 'text-red-600',
    inputFocus: 'focus:border-red-500 focus:ring-red-500/20',
    submitBtn: 'bg-red-700 hover:bg-red-600',
    scopeBadge: 'bg-red-100/80 text-red-900 border-red-200',
    resultAccent: 'border-red-200',
  },
  blue: {
    wrapBorder: 'border-blue-200',
    wrapBg: 'bg-blue-50/40',
    iconText: 'text-blue-600',
    inputFocus: 'focus:border-blue-500 focus:ring-blue-500/20',
    submitBtn: 'bg-blue-700 hover:bg-blue-600',
    scopeBadge: 'bg-blue-100/80 text-blue-900 border-blue-200',
    resultAccent: 'border-blue-200',
  },
  emerald: {
    wrapBorder: 'border-emerald-200',
    wrapBg: 'bg-emerald-50/40',
    iconText: 'text-emerald-600',
    inputFocus: 'focus:border-emerald-500 focus:ring-emerald-500/20',
    submitBtn: 'bg-emerald-700 hover:bg-emerald-600',
    scopeBadge: 'bg-emerald-100/80 text-emerald-900 border-emerald-200',
    resultAccent: 'border-emerald-200',
  },
  orange: {
    wrapBorder: 'border-orange-200',
    wrapBg: 'bg-orange-50/40',
    iconText: 'text-orange-600',
    inputFocus: 'focus:border-orange-500 focus:ring-orange-500/20',
    submitBtn: 'bg-orange-700 hover:bg-orange-600',
    scopeBadge: 'bg-orange-100/80 text-orange-900 border-orange-200',
    resultAccent: 'border-orange-200',
  },
  teal: {
    wrapBorder: 'border-teal-200',
    wrapBg: 'bg-teal-50/40',
    iconText: 'text-teal-600',
    inputFocus: 'focus:border-teal-500 focus:ring-teal-500/20',
    submitBtn: 'bg-teal-700 hover:bg-teal-600',
    scopeBadge: 'bg-teal-100/80 text-teal-900 border-teal-200',
    resultAccent: 'border-teal-200',
  },
  indigo: {
    wrapBorder: 'border-indigo-200',
    wrapBg: 'bg-indigo-50/40',
    iconText: 'text-indigo-600',
    inputFocus: 'focus:border-indigo-500 focus:ring-indigo-500/20',
    submitBtn: 'bg-indigo-700 hover:bg-indigo-600',
    scopeBadge: 'bg-indigo-100/80 text-indigo-900 border-indigo-200',
    resultAccent: 'border-indigo-200',
  },
  rose: {
    wrapBorder: 'border-rose-200',
    wrapBg: 'bg-rose-50/40',
    iconText: 'text-rose-600',
    inputFocus: 'focus:border-rose-500 focus:ring-rose-500/20',
    submitBtn: 'bg-rose-700 hover:bg-rose-600',
    scopeBadge: 'bg-rose-100/80 text-rose-900 border-rose-200',
    resultAccent: 'border-rose-200',
  },
  amber: {
    wrapBorder: 'border-amber-200',
    wrapBg: 'bg-amber-50/40',
    iconText: 'text-amber-700',
    inputFocus: 'focus:border-amber-500 focus:ring-amber-500/20',
    submitBtn: 'bg-amber-700 hover:bg-amber-600',
    scopeBadge: 'bg-amber-100/80 text-amber-900 border-amber-200',
    resultAccent: 'border-amber-200',
  },
  purple: {
    wrapBorder: 'border-purple-200',
    wrapBg: 'bg-purple-50/40',
    iconText: 'text-purple-600',
    inputFocus: 'focus:border-purple-500 focus:ring-purple-500/20',
    submitBtn: 'bg-purple-700 hover:bg-purple-600',
    scopeBadge: 'bg-purple-100/80 text-purple-900 border-purple-200',
    resultAccent: 'border-purple-200',
  },
  cyan: {
    wrapBorder: 'border-cyan-200',
    wrapBg: 'bg-cyan-50/40',
    iconText: 'text-cyan-700',
    inputFocus: 'focus:border-cyan-500 focus:ring-cyan-500/20',
    submitBtn: 'bg-cyan-700 hover:bg-cyan-600',
    scopeBadge: 'bg-cyan-100/80 text-cyan-900 border-cyan-200',
    resultAccent: 'border-cyan-200',
  },
};

const FOLDER_PLACEHOLDER_EXAMPLES: Record<string, string> = {
  '१.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: धारा ५, मुलुकी देवानी दफा ७)...',
  '२.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: भूमि ऐन दफा १२, नापजाँच, मालपोत)...',
  '३.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: अध्यादेश दफा ३, वन संशोधन)...',
  '४.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: नियमावली नियम ५, अनुसूची-१)...',
  '५.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: भूमि प्रशासन निर्देशिका, स्रेस्ता)...',
  '८.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: अख्तियार दफा ३, भ्रष्टाचार निवारण)...',
  '९.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: भूमि आयोग कार्यविधि, लगत, हदबन्दी)...',
  '१०.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: सुकुम्बासी आयोग गठन आदेश)...',
  '११.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: जोड्नु पर्ने कानुन, कार्यविधि दफा)...',
  '१२.': 'यस फोल्डरमा खोज्नुहोस् (जस्तै: मालपोत सेवा, नापी, भूउपयोग)...',
};

const FOLDER_QUICK_EXAMPLES: Record<string, string[]> = {
  '१.': ['5.', 'nagarikta', 'sambidhan dhara 5', 'दफा ७'],
  '२.': ['5.', 'मालपोत', 'नापजाँच', 'अनुसूची १'],
  '३.': ['5.', 'अध्यादेश', 'वन'],
  '४.': ['5.', 'नियम ५', 'अनुसूची १'],
  '५.': ['5.', 'स्रेस्ता', 'निर्देशिका'],
};

export const FolderQuickSearch: React.FC<FolderQuickSearchProps> = ({
  isAdminOrOwner = false,
  folderId,
  folderName,
  themeColor,
  folderRows,
  documents,
  cachedDafaMap,
  cachedPdfSummaries,
  sabdakoshEntries = [],
  onOpenModal,
  onOpenPdf,
  onOpenMdSync,
  onOpenCompare,
  onSummarizePdf,
}) => {
  const s = SEARCH_THEME_STYLES[themeColor];
  const {
    hasPersonalKey,
    userApiKey,
    keyStatus,
    verifiedMeta,
    savePersonalApiKey,
    clearPersonalApiKey,
  } = useUserGeminiKeySession();
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'dafa' | 'anusuchi' | 'sabdartha'>('all');
  const [speakingSabdakoshId, setSpeakingSabdakoshId] = useState<string | null>(null);
  const [useExternalInternet, setUseExternalInternet] = useState(false);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyMsg, setKeyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [limit, setLimit] = useState(8);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiResult, setAiResult] = useState<FolderSmartAiResult | null>(null);
  const [lastAiSignature, setLastAiSignature] = useState('');
  const [localAiLoading, setLocalAiLoading] = useState(false);
  const [localAiResult, setLocalAiResult] = useState<LocalPortalAiSearchResult | null>(null);
  const [isSpeakingLocalAi, setIsSpeakingLocalAi] = useState(false);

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

  const placeholder =
    FOLDER_PLACEHOLDER_EXAMPLES[folderId] ||
    `${folderName} भित्र मात्र खोज्नुहोस्...`;
  const quickExamples = FOLDER_QUICK_EXAMPLES[folderId] || ['5.', 'दफा ७', 'अनुसूची १'];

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

  const pdfSummaryLookup = useMemo(
    () => buildPdfSummaryLookupByRow(cachedPdfSummaries),
    [cachedPdfSummaries]
  );

  const folderPdfKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const r of folderRows) {
      if (r.pdf_path) keys.add(r.pdf_path);
      const canon = canonicalPdfKey(r.pdf_name || r.pdf_path);
      if (canon) keys.add(canon);
    }
    if (documents) {
      for (const d of documents) {
        if (d.path) keys.add(d.path);
        const canon = canonicalPdfKey(d.filename || d.path);
        if (canon) keys.add(canon);
      }
    }
    return keys;
  }, [folderRows, documents]);

  const searchResult = useMemo(() => {
    const trimmed = submittedQuery.trim();
    if (!trimmed) {
      return {
        matches: [] as LegalRow[],
        matchMetaByRow: new Map<LegalRow, LegalRowMatchMeta>(),
        pdfSummaryMatches: [] as PdfSummarySearchResult[],
        pdfCount: 0,
        totalMatches: 0,
        effectiveQuery: '',
        scopeBadge: `${folderId} फोल्डर मात्र`,
      };
    }

    const portalScope = resolvePortalSearchScope({
      query: trimmed,
      documents: documents || [],
      allRows: folderRows,
      cachedPdfSummaries,
      presetScope: { type: 'folder', folderId, folderName },
    });

    const activeQuery = portalScope.effectiveQuery || trimmed;
    const { prepared, scored } = searchLegalRowsWithFallback(
      portalScope.scopedRows,
      activeQuery,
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
      finalRows = scored.filter(item => item.score >= topScore - 40).map(item => item.row);
    }
    finalRows = deduplicateRowsCanonical(finalRows);

    const lockedPaths = portalScope.lockedDocPaths;
    const pdfSummaryMatches =
      kindFilter === 'all'
        ? searchPdfSummariesRanked(portalScope.scopedPdfSummaries, portalScope.scopedDocs, activeQuery, {
            preFilter: (rec, doc) => {
              if (lockedPaths.size > 0) {
                if (rec.pdfPath && lockedPaths.has(rec.pdfPath)) return true;
                if (doc?.path && lockedPaths.has(doc.path)) return true;
                return false;
              }
              if (rec.pdfPath && folderPdfKeys.has(rec.pdfPath)) return true;
              const canon = canonicalPdfKey(rec.pdfName || rec.pdfPath);
              if (canon && folderPdfKeys.has(canon)) return true;
              if (doc && doc.folderId === folderId) return true;
              return rec.folderName === folderName;
            },
          })
        : ([] as PdfSummarySearchResult[]);

    const uniquePdfKeys = new Set(finalRows.map(r => r.pdf_path || r.pdf_name));
    for (const pm of pdfSummaryMatches) {
      uniquePdfKeys.add(pm.record.pdfPath || pm.record.pdfName);
    }

    const scopeBadge =
      portalScope.scopeDecision.tier === 1 &&
      Boolean(portalScope.scopeDecision.lockedTargetPdfNames?.length)
        ? portalScope.scopeDecision.scopeBadge
        : `${folderId} फोल्डर मात्र`;

    return {
      matches: finalRows,
      matchMetaByRow: metaMap,
      pdfSummaryMatches,
      pdfCount: uniquePdfKeys.size,
      totalMatches: finalRows.length,
      effectiveQuery: activeQuery,
      scopeBadge,
    };
  }, [folderRows, rowDafaMap, pdfSummaryLookup, cachedPdfSummaries, documents, folderPdfKeys, folderId, folderName, submittedQuery, kindFilter]);

  const mergedMatches = useMemo(() => {
    const base = searchResult.matches;
    const rescued = localAiResult?.rescuedRows || [];
    if (rescued.length === 0) return base;
    const seen = new Set(base);
    const out = [...base];
    for (const r of rescued) {
      if (kindFilter === 'anusuchi' && !isAnusuchiRow(r) && !r.anusuchi_id) continue;
      if (kindFilter === 'dafa' && isAnusuchiRow(r)) continue;
      if (!seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    return deduplicateRowsCanonical(out);
  }, [searchResult.matches, localAiResult, kindFilter]);

  const effectiveTotalMatches = mergedMatches.length;
  const effectivePdfCount = useMemo(() => {
    const keys = new Set(mergedMatches.map(r => r.pdf_path || r.pdf_name));
    for (const pm of searchResult.pdfSummaryMatches) {
      keys.add(pm.record.pdfPath || pm.record.pdfName);
    }
    return keys.size;
  }, [mergedMatches, searchResult.pdfSummaryMatches]);

  const displayedMatches = useMemo(
    () => mergedMatches.slice(0, limit),
    [mergedMatches, limit]
  );

  const runLocalFolderAiEngine = async (overrideQuery?: string) => {
    const activeQuery = (overrideQuery ?? query).trim();
    if (!activeQuery || kindFilter === 'sabdartha') {
      setLocalAiResult(null);
      return;
    }
    stopLocalNepaliSpeech();
    setIsSpeakingLocalAi(false);
    setLocalAiLoading(true);
    try {
      const res = await runLocalPortalAiSearch({
        query: activeQuery,
        documents: documents || [],
        allRows: folderRows,
        cachedDafaMap,
        cachedPdfSummaries,
        presetScope: { type: 'folder', folderId, folderName },
        kindFilter,
        maxDistinctPdfs: 3,
      });
      setLocalAiResult(res);
    } catch {
      setLocalAiResult(null);
    } finally {
      setLocalAiLoading(false);
    }
  };

  const runFolderAiSearch = async (overrideQuery?: string, overrideGoogle?: boolean, forceHasKey = false) => {
    const activeQuery = (overrideQuery ?? query).trim();
    const activeGoogle = overrideGoogle ?? useExternalInternet;
    if (!activeQuery) return;

    if (!canUseGeminiAi && !forceHasKey) {
      setAiResult(null);
      if (activeGoogle) {
        setShowKeyBox(true);
        setAiError('बाह्य इन्टरनेट खोजका लागि कृपया तल आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।');
      } else {
        setAiError('');
      }
      return;
    }

    const sig = `${folderId}::${kindFilter}::${activeQuery}::${activeGoogle ? 'G' : 'PDF'}`;
    if (sig === lastAiSignature && aiResult && !aiError) {
      return;
    }

    setAiLoading(true);
    setAiError('');
    setLastAiSignature(sig);

    try {
      const portalScope = resolvePortalSearchScope({
        query: activeQuery,
        documents: documents || [],
        allRows: folderRows,
        cachedPdfSummaries,
        presetScope: { type: 'folder', folderId, folderName },
      });
      const canReuse = activeQuery === submittedQuery.trim() && mergedMatches.length > 0;
      const topRows = canReuse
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

      const candidates = topRows.map(row => {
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
          candidates,
          userApiKey: userApiKey || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
          scopeFolderName: folderName,
        }),
      });

      if (!ok || !data?.success || !data?.result) {
        setAiError(data?.error || 'खोज नतिजा तयार गर्न सकिएन।');
        setAiResult(null);
        return;
      }

      setAiResult(data.result as FolderSmartAiResult);
    } catch (err: any) {
      setAiError(err?.message || 'सर्भरसँग सम्पर्क हुन सकेन।');
      setAiResult(null);
    } finally {
      setAiLoading(false);
    }
  };

  const handleSelectKindFilter = (nextFilter: 'all' | 'dafa' | 'anusuchi' | 'sabdartha') => {
    stopLocalNepaliSpeech();
    setIsSpeakingLocalAi(false);
    if (nextFilter === 'sabdartha') {
      stopSabdakoshSpeech();
      setSpeakingSabdakoshId(null);
      setKindFilter('sabdartha');
      setSubmittedQuery('');
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      setLastAiSignature('');
      return;
    }
    if (kindFilter === 'sabdartha') {
      stopSabdakoshSpeech();
      setSpeakingSabdakoshId(null);
      setSubmittedQuery('');
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      setLastAiSignature('');
    }
    setKindFilter(nextFilter);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (kindFilter === 'sabdartha') {
      setSubmittedQuery(trimmed);
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      return;
    }
    setSubmittedQuery(trimmed);
    setLimit(8);
    if (!trimmed) {
      setAiResult(null);
      setLocalAiResult(null);
      setAiError('');
      return;
    }
    void runLocalFolderAiEngine(trimmed);
    void runFolderAiSearch();
  };

  const handleClear = () => {
    stopLocalNepaliSpeech();
    setIsSpeakingLocalAi(false);
    setQuery('');
    setSubmittedQuery('');
    setAiResult(null);
    setLocalAiResult(null);
    setAiError('');
    setLastAiSignature('');
    setLimit(8);
  };

  const hasQuery = query.trim().length > 0;
  const hasSubmittedQuery = submittedQuery.trim().length > 0;
  const primaryMatchedRow = mergedMatches[0];

  return (
    <div className="space-y-2 w-full">
      {/* Compact Unique Search Bar */}
      <form
        onSubmit={handleSubmit}
        className={`flex flex-wrap sm:flex-nowrap items-center gap-1.5 p-1.5 rounded-lg border ${s.wrapBorder} ${s.wrapBg}`}
      >
        <div className="relative flex-1 min-w-[170px]">
          <Search className={`w-3.5 h-3.5 ${s.iconText} absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none`} />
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
                setLastAiSignature('');
              }
            }}
            placeholder={
              kindFilter === 'sabdartha'
                ? "शब्दार्थ खोज्न नेपाली वा Phonetic English (जस्तै: malpot, नापी) लेखी खोज्नुहोस् थिच्नुहोस्..."
                : placeholder
            }
            className={`w-full pl-8 pr-7 py-1.5 text-xs rounded-md border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${s.inputFocus}`}
          />
          {(hasQuery || hasSubmittedQuery) && (
            <button
              type="button"
              onClick={handleClear}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
              title="खाली गर्नुहोस्"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Folder-scope & External Internet Toggle + Search Button */}
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <label
            className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-md border text-[11px] font-bold cursor-pointer select-none transition-colors ${
              useExternalInternet
                ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
            title="टिक लगाएमा यस फोल्डरका PDF + बाह्य इन्टरनेट दुवै खोजिन्छ"
          >
            <input
              type="checkbox"
              checked={useExternalInternet}
              onChange={e => {
                const checked = e.target.checked;
                setUseExternalInternet(checked);
                setAiError('');
                if (checked && !canUseGeminiAi) {
                  setShowKeyBox(true);
                  setKeyMsg({
                    type: 'err',
                    text: 'बाह्य इन्टरनेट खोज चलाउन कृपया आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।',
                  });
                }
              }}
              className="w-3 h-3 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
            />
            <Globe className={`w-3 h-3 ${useExternalInternet ? 'text-emerald-600' : 'text-slate-500'}`} />
            <span>बाह्य इन्टरनेट</span>
          </label>

          <button
            type="submit"
            disabled={!hasQuery || aiLoading || localAiLoading}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-white text-xs font-bold whitespace-nowrap cursor-pointer disabled:bg-slate-300 transition-colors ${s.submitBtn}`}
          >
            {aiLoading || localAiLoading ? (
              <RefreshCw className="w-3 h-3 animate-spin" />
            ) : (
              <Search className="w-3 h-3" />
            )}
            <span>खोज्नुहोस्</span>
          </button>

          {/* Kind Filter (Parity with Top Search Bar) */}
          <div className="inline-flex items-center bg-white p-0.5 rounded-md border border-slate-200 text-[11px]">
            <button
              type="button"
              onClick={() => handleSelectKindFilter('all')}
              className={`px-2 py-1 rounded font-semibold transition-colors cursor-pointer ${
                kindFilter === 'all' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              सबै
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('dafa')}
              className={`px-2 py-1 rounded font-semibold transition-colors cursor-pointer ${
                kindFilter === 'dafa' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              दफा / धारा
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('anusuchi')}
              className={`px-2 py-1 rounded font-semibold transition-colors cursor-pointer ${
                kindFilter === 'anusuchi' ? 'bg-purple-700 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              अनुसूची
            </button>
            <button
              type="button"
              onClick={() => handleSelectKindFilter('sabdartha')}
              className={`px-2 py-1 rounded font-semibold transition-colors cursor-pointer ${
                kindFilter === 'sabdartha' ? 'bg-amber-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
              title="नेपाली बृहत् शब्दकोश र भूमि शब्दकोशका शब्दार्थ हेर्नुहोस्"
            >
              शब्दार्थ
            </button>
          </div>
        </div>
      </form>

      {/* Inline Personal Gemini API Key Box when बाह्य इन्टरनेट is ticked */}
      {!isAdminOrOwner && (showKeyBox || (useExternalInternet && !hasPersonalKey)) && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 space-y-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-bold text-emerald-950">
              <KeyRound className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>बाह्य इन्टरनेट खोजका लागि आफ्नै Gemini API Key राख्नुहोस्</span>
            </span>
            <div className="flex items-center gap-2">
              <a
                href="https://aistudio.google.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-bold text-indigo-700 hover:underline"
              >
                <span>Key लिनुहोस्</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={() => setShowKeyBox(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5">
            <input
              type="password"
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              placeholder="Gemini API Key (AIza...) यहाँ Paste गर्नुहोस्"
              className="flex-1 px-2.5 py-1 rounded border border-emerald-300 bg-white text-slate-900 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-emerald-500"
            />
            <div className="flex items-center gap-1">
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
                      void runFolderAiSearch(query.trim(), useExternalInternet, true);
                    }
                  } else {
                    setKeyMsg({ type: 'err', text: res.message });
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-[11px] cursor-pointer shrink-0"
              >
                {keyStatus === 'checking' && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>सेभ गरी खोज्नुहोस्</span>
              </button>
              {hasPersonalKey && (
                <button
                  type="button"
                  onClick={async () => {
                    await clearPersonalApiKey();
                    setKeyMsg({ type: 'ok', text: 'Key हटाइयो।' });
                  }}
                  className="p-1 rounded border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer shrink-0"
                  title="व्यक्तिगत Key हटाउनुहोस्"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {keyMsg && (
            <div className={`font-semibold ${keyMsg.type === 'ok' ? 'text-emerald-800' : 'text-rose-700'}`}>
              {keyMsg.text}
            </div>
          )}
        </div>
      )}

      {/* Folder-Scoped Quick Examples (Parity with Top Search Bar) */}
      {kindFilter !== 'sabdartha' && !hasSubmittedQuery && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
          <span className="font-semibold text-slate-600">फोल्डर उदाहरण:</span>
          {quickExamples.map(ex => (
            <button
              key={ex}
              type="button"
              onClick={() => {
                setQuery(ex);
                setSubmittedQuery(ex);
                setLimit(8);
                setAiError('');
                void runLocalFolderAiEngine(ex);
                if (canUseGeminiAi || useExternalInternet) {
                  void runFolderAiSearch(ex, useExternalInternet);
                }
              }}
              className="px-1.5 py-0.5 rounded bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200 font-medium cursor-pointer"
            >
              {ex}
            </button>
          ))}
        </div>
      )}

      {/* Error / Notice */}
      {kindFilter !== 'sabdartha' && aiError && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>{aiError}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!canUseGeminiAi && !isAdminOrOwner && (
              <button
                type="button"
                onClick={() => setShowKeyBox(true)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-700 text-white text-[10px] font-bold cursor-pointer"
              >
                <KeyRound className="w-2.5 h-2.5" />
                <span>Gemini Key राख्नुहोस्</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setAiError('')}
              className="text-amber-700 hover:text-amber-900 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Loading Indicator */}
      {kindFilter !== 'sabdartha' && (aiLoading || localAiLoading) && (
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 flex items-center gap-2 text-xs font-semibold text-indigo-900">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600 shrink-0" />
          <span>
            {useExternalInternet && aiLoading
              ? `“${folderName}” का PDF + बाह्य इन्टरनेटमा खोजिँदैछ...`
              : `“${folderName}” फोल्डरभित्र AI Brain द्वारा सटीक दफा र उपदफा खोजिँदैछ...`}
          </span>
        </div>
      )}

      {/* Zero-Cost Local Folder AI Brain Result Card */}
      {kindFilter !== 'sabdartha' &&
        !aiResult &&
        !localAiLoading &&
        localAiResult &&
        hasSubmittedQuery &&
        localAiResult.items.length > 0 && (
          <div className={`rounded-lg border ${s.resultAccent} bg-gradient-to-br from-indigo-50/40 via-white to-emerald-50/30 p-3 space-y-2`}>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5 font-bold">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-300">
                  <Sparkles className="w-3 h-3 text-indigo-700" />
                  <span>फोल्डर स्थानीय AI उत्तर (० API शुल्क)</span>
                </span>
                <span className={`px-2 py-0.5 rounded border text-[10px] ${s.scopeBadge}`}>
                  दायरा: {localAiResult.scope.scopeDecision.scopeBadge || `${folderId} फोल्डर मात्र`}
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
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                    isSpeakingLocalAi
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  }`}
                >
                  {isSpeakingLocalAi ? (
                    <>
                      <VolumeX className="w-3 h-3" />
                      <span>रोक्नुहोस्</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3 h-3" />
                      <span>सुन्नुहोस्</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {localAiResult.spokenReply && (
              <div className="rounded bg-white/95 border border-indigo-200 px-2.5 py-1.5 text-xs text-slate-900 leading-relaxed font-medium">
                {localAiResult.spokenReply}
              </div>
            )}

            <div className="space-y-1.5">
              {localAiResult.items.map((item, idx) => (
                <div
                  key={`${item.pdfPath}_${item.sectionCitation}_${idx}`}
                  className="rounded border border-slate-200 bg-white p-2 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex flex-wrap items-center gap-1 text-[11px]">
                      {localAiResult.items.length > 1 && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[9px] font-bold">
                          {toDevaDigits(idx + 1)}
                        </span>
                      )}
                      <span className="font-bold text-rose-800 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                        {item.cleanPdfTitle}
                      </span>
                      <span className="font-bold text-indigo-900 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                        {item.sectionCitation}
                        {item.sectionTitle ? ` — ${item.sectionTitle}` : ''}
                      </span>
                      {item.matchedUpdafaLabel && (
                        <span className="font-bold text-teal-900 bg-teal-50 border border-teal-300 px-1.5 py-0.5 rounded">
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
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <Eye className="w-2.5 h-2.5" />
                        <span>PDF पृ. {item.page}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal(item.row, mergedMatches)}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <span>विवरण</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-800 leading-relaxed">{item.conciseSummary}</p>
                </div>
              ))}
            </div>

            <SearchFeedbackControls
              compact
              source="folder"
              query={submittedQuery}
              scopeBadge={localAiResult.scope.scopeDecision.scopeBadge || `${folderId} फोल्डर मात्र`}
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
                void runLocalFolderAiEngine(submittedQuery);
              }}
            />
          </div>
        )}

      {/* Compact Folder AI Result Card */}
      {kindFilter !== 'sabdartha' && aiResult && !aiLoading && hasSubmittedQuery && (
        <div
          className={`rounded-lg border p-3 space-y-2 ${
            aiResult.mode === 'pdf-and-internet'
              ? 'border-emerald-300 bg-emerald-50/40'
              : `${s.resultAccent} bg-white`
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-bold">
              {aiResult.mode === 'pdf-and-internet' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300">
                  <Globe className="w-3 h-3 text-emerald-700" />
                  <span>PDF + बाह्य इन्टरनेट नतिजा</span>
                </span>
              ) : (
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${s.scopeBadge}`}>
                  <FileText className="w-3 h-3" />
                  <span>फोल्डर PDF नतिजा</span>
                </span>
              )}
              {aiResult.extractedPdfUsed && (
                <span className="text-emerald-700 font-semibold">· PDF पाठ प्रमाणित</span>
              )}
            </div>
            <span className="font-mono text-slate-400">{aiResult.modelUsed}</span>
          </div>

          {aiResult.internetWarning && (
            <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>{aiResult.internetWarning}</span>
            </div>
          )}

          {/* 1. Highlighted Header */}
          {(aiResult.headerTitle || primaryMatchedRow) && (
            <div className="rounded-md bg-amber-50/90 border border-amber-200 border-l-4 border-l-amber-500 px-2.5 py-1.5 flex flex-wrap items-center gap-1.5 text-xs">
              {primaryMatchedRow && (
                <span className="px-1.5 py-0.5 rounded bg-amber-200/80 text-amber-950 text-[10px] font-bold">
                  {isAnusuchiRow(primaryMatchedRow)
                    ? formatAnusuchiIdOnly(primaryMatchedRow.anusuchi_id) || 'अनुसूची'
                    : `${primaryMatchedRow.type || 'दफा'} ${getDisplaySectionId(primaryMatchedRow) || ''}`.trim()}
                </span>
              )}
              <span className="font-bold text-slate-950">
                {aiResult.headerTitle ||
                  (primaryMatchedRow
                    ? getDisplaySectionTitle(primaryMatchedRow) ||
                      formatAnusuchiTitleClean(primaryMatchedRow.anusuchi_title)
                    : '')}
              </span>
            </div>
          )}

          {/* 2. सारांश (directly below Highlighted Header, directly above स्रोत) */}
          <div className="rounded-md bg-white border border-slate-200 px-2.5 py-1.5 space-y-1">
            <div className="text-[10px] font-extrabold text-emerald-800">सारांश:</div>
            <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-line">
              {aiResult.answerNepali}
            </p>
            {aiResult.keyPoints && aiResult.keyPoints.length > 0 && (
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-700 pt-1 border-t border-slate-100">
                {aiResult.keyPoints.map((kp, i) => (
                  <li key={i}>{kp}</li>
                ))}
              </ul>
            )}
          </div>

          {/* 3. स्रोत (directly below सारांश) */}
          {(aiResult.confirmedPdfName ||
            (aiResult.groundingSources && aiResult.groundingSources.length > 0)) && (
            <div className="pt-1.5 border-t border-slate-200/80 space-y-1">
              {aiResult.confirmedPdfName && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-bold text-slate-800">स्रोत:</span>
                  <span className="font-semibold text-rose-800 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                    {aiResult.confirmedPdfName}
                  </span>
                  {aiResult.pageLabel && (
                    <span className="font-mono text-indigo-800 bg-white border border-indigo-200 px-1.5 py-0.5 rounded">
                      {aiResult.pageLabel}
                    </span>
                  )}
                </div>
              )}

              {aiResult.groundingSources && aiResult.groundingSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold text-emerald-900">बाहिरी स्रोत:</span>
                  {aiResult.groundingSources.map((src, idx) => (
                    <a
                      key={`${src.uri}_${idx}`}
                      href={src.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px]"
                    >
                      <span className="truncate max-w-[180px]">{src.title}</span>
                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {primaryMatchedRow && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() =>
                  onOpenPdf(
                    primaryMatchedRow.pdf_path,
                    String(getDisplaySectionPage(primaryMatchedRow) || '1'),
                    getDisplaySectionId(primaryMatchedRow) ||
                      getDisplaySectionTitle(primaryMatchedRow)
                  )
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Eye className="w-3 h-3" />
                <span>PDF पृष्ठ</span>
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
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-semibold cursor-pointer"
                >
                  <Columns className="w-3 h-3" />
                  <span>MD</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenModal(primaryMatchedRow, mergedMatches)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Sparkles className="w-3 h-3 text-amber-300" />
                <span>विवरण</span>
              </button>
              {onOpenCompare && (
                <button
                  type="button"
                  onClick={() => onOpenCompare(primaryMatchedRow)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-semibold cursor-pointer"
                >
                  <GitCompare className="w-3 h-3" />
                  <span>तुलना</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Folder-Only Structure Matches Tray (only when not in exclusive शब्दार्थ mode) */}
      {kindFilter !== 'sabdartha' && hasSubmittedQuery && (!aiResult || aiResult.mode === 'pdf-only' || effectiveTotalMatches > 0 || searchResult.pdfSummaryMatches.length > 0) && (
        <div className={`rounded-lg border ${s.resultAccent} bg-white/95 p-2.5 space-y-2`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-semibold text-slate-800 tabular-nums flex-wrap">
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${s.scopeBadge}`}>
                {searchResult.scopeBadge}
              </span>
              <span>
                नतिजा: <strong>{toDevaDigits(effectiveTotalMatches)}</strong> रेकर्ड
                {searchResult.pdfSummaryMatches.length > 0 && (
                  <>
                    {' '}· <strong className="text-teal-700">{toDevaDigits(searchResult.pdfSummaryMatches.length)}</strong> PDF सारांश
                  </>
                )}{' '}
                · <strong>{toDevaDigits(effectivePdfCount)}</strong> PDF
              </span>
            </div>
            <button
              type="button"
              onClick={handleClear}
              className="text-[11px] text-slate-500 hover:text-slate-800 font-semibold cursor-pointer"
            >
              बन्द गर्नुहोस् ✕
            </button>
          </div>

          {searchResult.pdfSummaryMatches.length > 0 && (
            <div className="space-y-1">
              {searchResult.pdfSummaryMatches.slice(0, 3).map(pm => {
                const pRec = pm.record;
                const targetPath = pm.doc?.path || pRec.pdfPath;
                const pdfTitle = (pm.doc?.filename || pRec.pdfName || '').replace(/\.pdf$/i, '');
                return (
                  <div
                    key={pRec.docId || targetPath}
                    className="rounded-lg border border-teal-200 bg-teal-50/45 p-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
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
                        <span className="font-bold text-slate-900 text-xs">
                          {splitTextForHighlight(pdfTitle, submittedQuery).map((part, pIdx) =>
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
                        <div className="rounded bg-white border border-teal-100 px-2 py-1 text-[11px] text-slate-700 leading-relaxed">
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
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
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
                );
              })}
            </div>
          )}

          {effectiveTotalMatches === 0 && searchResult.pdfSummaryMatches.length === 0 ? (
            <div className="rounded bg-slate-50 border border-slate-200 p-2.5 space-y-2 text-center text-[11px] text-slate-600">
              <div>
                “{submittedQuery}” सँग मिल्दो सामग्री यस फोल्डरमा फेला परेन।
                {!useExternalInternet && ' बाह्य इन्टरनेटबाट पनि खोज्न "बाह्य इन्टरनेट" मा टिक लगाएर "खोज्नुहोस्" थिच्नुहोस्।'}
              </div>
              {!localAiLoading && (!localAiResult || localAiResult.items.length === 0) && (
                <div className="text-left">
                  <SearchFeedbackControls
                    compact
                    source="folder"
                    query={submittedQuery}
                    scopeBadge={`${folderName || folderId} फोल्डर मात्र`}
                    scopeTier={2}
                    items={[]}
                    documents={documents || []}
                    onRetryQuery={() => {
                      void runLocalFolderAiEngine(submittedQuery);
                    }}
                  />
                </div>
              )}
            </div>
          ) : effectiveTotalMatches > 0 ? (
            <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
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
                const displaySummaryText = getMatchedSummaryDisplayText(dafaRec, activeMatchQ, 230);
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
                    className="rounded-lg border border-slate-200 hover:border-slate-300 bg-slate-50/50 hover:bg-white p-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      {/* 1. Highlighted Header */}
                      <div className="flex flex-wrap items-center gap-1.5 rounded bg-amber-50/90 border border-amber-200/90 border-l-4 border-l-amber-500 px-2 py-1">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            isAnu
                              ? 'bg-purple-100 text-purple-800 border border-purple-200'
                              : 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                          }`}
                        >
                          {isAnu ? anuId || 'अनुसूची' : `${row.type || 'दफा'} ${secId || ''}`.trim()}
                        </span>
                        <span className="font-bold text-slate-950 text-xs leading-snug">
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
                        <div className="rounded bg-white border border-slate-200 px-2 py-1 text-[11px] text-slate-800 leading-relaxed">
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

                      {/* 3. स्रोत (directly below सारांश) */}
                      <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                        <span className="font-bold text-slate-700">स्रोत:</span>
                        {row.subfolder_name && (
                          <>
                            <span>{row.subfolder_name}</span>
                            <ArrowRight className="w-2.5 h-2.5 text-slate-400" />
                          </>
                        )}
                        <span className="font-semibold text-rose-800">
                          {splitTextForHighlight(row.pdf_name, submittedQuery).map((part, pIdx) =>
                            part.match ? (
                              <mark key={pIdx} className="bg-amber-200/90 text-slate-950 rounded px-0.5">
                                {part.text}
                              </mark>
                            ) : (
                              <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                            )
                          )}{' '}
                          (पृ. {toDeva(rawPage)}
                          {physPage !== devaToNum(rawPage) ? ` → PDF ${toDeva(physPage)}` : ''})
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenPdf(row.pdf_path, String(rawPage), highlightText)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>PDF</span>
                      </button>
                      {onOpenMdSync && (
                        <button
                          type="button"
                          onClick={() => onOpenMdSync(row.pdf_name, String(rawPage))}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-semibold cursor-pointer"
                        >
                          <Columns className="w-3 h-3" />
                          <span>MD</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenModal(row, mergedMatches)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <Sparkles className="w-2.5 h-2.5 text-amber-300" />
                        <span>विवरण</span>
                      </button>
                      {onOpenCompare && (
                        <button
                          type="button"
                          onClick={() => onOpenCompare(row)}
                          className="inline-flex items-center gap-1 px-1.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-[10px] font-semibold cursor-pointer"
                        >
                          <GitCompare className="w-2.5 h-2.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {effectiveTotalMatches > limit && (
                <div className="pt-1 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setLimit(l => l + 12)}
                    className="px-3 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                  >
                    थप देखाउनुहोस् ({toDevaDigits(effectiveTotalMatches - limit)} बाँकी)
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Matching शब्दार्थ / शब्दकोश Cards (shown only after typing and pressing खोज्नुहोस्) */}
      {kindFilter === 'sabdartha' && (
        <div className="rounded-lg border border-amber-300 bg-white/95 p-3 space-y-2.5">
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
              className="text-[11px] text-slate-600 hover:text-slate-900 font-semibold cursor-pointer"
            >
              दफा खोजमा फर्कनुहोस् ✕
            </button>
          </div>

          {!hasSubmittedQuery ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-950 space-y-2">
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
                    className="px-2 py-0.5 rounded bg-white hover:bg-amber-100 text-amber-900 border border-amber-200 font-medium cursor-pointer"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          ) : sabdakoshMatches.length > 0 ? (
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
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {matchType === 'exact' && submittedQuery.trim().length > 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-600 text-white">
                              सटीक अर्थ (Exact)
                            </span>
                          )}
                          <span className="font-bold text-amber-950 text-base sm:text-lg">
                            {entry.word}
                          </span>
                          {entry.romanized && (
                            <span className="text-xs text-slate-500 italic">
                              ({entry.romanized})
                            </span>
                          )}
                          {entry.englishTerm && (
                            <span className="text-xs px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-medium">
                              {entry.englishTerm}
                            </span>
                          )}
                          {entry.category && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                              {entry.category}
                            </span>
                          )}
                        </div>
                        {entry.referenceLaw && (
                          <div className="text-[11px] text-slate-600">
                            सम्बन्धित कानुन / स्रोत: <strong className="text-slate-800">{entry.referenceLaw}</strong>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (isSpeaking) {
                              stopSabdakoshSpeech();
                              setSpeakingSabdakoshId(null);
                            } else {
                              setSpeakingSabdakoshId(entry.id);
                              speakSabdakoshEntry(entry, () => setSpeakingSabdakoshId(null));
                            }
                          }}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                            isSpeaking
                              ? 'bg-rose-600 text-white animate-pulse'
                              : 'bg-amber-600 hover:bg-amber-700 text-white'
                          }`}
                          title="यस शब्दको परिभाषा नेपाली आवाजमा सुन्नुहोस्"
                        >
                          {isSpeaking ? (
                            <>
                              <Square className="w-3.5 h-3.5" />
                              <span>रोक्नुहोस्</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5" />
                              <span>आवाजमा सुन्नुहोस्</span>
                            </>
                          )}
                        </button>

                        {entry.page && (
                          <button
                            type="button"
                            onClick={() => {
                              const fallbackDoc =
                                documents?.find(d =>
                                  d.filename.includes('भूमि शब्दकोश') || d.path.includes('भूमि शब्दकोश')
                                ) || {
                                  path: 'pdfs/१०. कानुनी संगालो/१०.२. भूमि शब्दकोश २०७७/भूमि शब्दकोश(तेस्रो संसोधन २०७७), २०७०-१०-०१.pdf',
                                };
                              const targetPdfPath = entry.pdfPath || fallbackDoc.path;
                              onOpenPdf(targetPdfPath, String(entry.page), entry.word);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-xs font-medium cursor-pointer"
                            title={`${entry.pdfName || 'शब्दकोश'} PDF को पृष्ठ ${entry.page} खोल्नुहोस्`}
                          >
                            <BookOpen className="w-3.5 h-3.5 text-amber-700" />
                            <span>पृष्ठ {toDevaDigits(entry.page)}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="text-xs sm:text-sm text-slate-800 leading-relaxed bg-white/80 p-2.5 rounded-lg border border-amber-200/60">
                      {entry.meaningNepali}
                    </div>

                    {Array.isArray(entry.examples) && entry.examples.length > 0 && (
                      <div className="text-[11px] text-slate-600 space-y-0.5 pt-1">
                        <span className="font-semibold text-slate-700">उदाहरण / प्रयोग:</span>
                        <ul className="list-disc list-inside space-y-0.5 text-slate-600 pl-1">
                          {entry.examples.map((ex, i) => (
                            <li key={i}>{ex}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-center text-xs text-amber-900">
              “{submittedQuery.trim()}” शब्दकोशमा फेला परेन। कृपया हिज्जे जाँच्नुहोस् वा अर्को नेपाली वा Phonetic English शब्द टाइप गरी खोज्नुहोस्।
            </div>
          )}
        </div>
      )}
    </div>
  );
};
