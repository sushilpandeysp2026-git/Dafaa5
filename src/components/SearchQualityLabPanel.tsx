import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Filter,
  GitCommit,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  DocumentSummary,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import {
  addManualLearningRule,
  clearQaLogs,
  deleteLearningRule,
  detectAutoFixSuggestions,
  evaluateSearchResultQuality,
  exportQaBundleJson,
  importQaBundleJson,
  loadLearningRules,
  loadQaLogs,
  QA_UPDATED_EVENT,
  runSearchQualityBenchmark,
  saveQaLogsList,
  submitFeedbackAndLearn,
  toggleLearningRuleEnabled,
  type SearchBenchmarkSummary,
  type SearchQaLogEntry,
  type SelfLearningRule,
  type SelfLearningRuleKind,
} from '../utils/searchQualityEngine';
import { runLocalPortalAiSearch } from '../utils/portalSmartSearch';
import { cleanPdfTitleForSpeech } from '../utils/cleanSpokenNepali';
import { toDevaDigits } from '../utils/summaryCoverage';
import {
  deleteAdminLearningRuleViaServer,
  fetchAdminQaBundleFromServer,
  hydrateSharedLearningRules,
  saveAdminLearningRuleViaServer,
  syncQaFeedbackToServer,
  syncRulesToGitHubViaServer,
} from '../services/searchQaSyncService';

interface SearchQualityLabPanelProps {
  allRows: LegalRow[];
  documents: DocumentSummary[];
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries: StoredPdfSummaryRecord[];
  onOpenPdf?: (pdfPath: string) => void;
}

type LabTab = 'logs' | 'rules' | 'benchmark';
type LogFilter = 'all' | 'issues' | 'improved' | 'good';

export const SearchQualityLabPanel: React.FC<SearchQualityLabPanelProps> = ({
  allRows,
  documents,
  cachedDafaMap,
  cachedPdfSummaries,
  onOpenPdf,
}) => {
  const [activeTab, setActiveTab] = useState<LabTab>('logs');
  const [logs, setLogs] = useState<SearchQaLogEntry[]>(() => loadQaLogs());
  const [rules, setRules] = useState<SelfLearningRule[]>(() => loadLearningRules());
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [retestingId, setRetestingId] = useState<string>('');
  const [retestBanner, setRetestBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [tursoSynced, setTursoSynced] = useState<boolean | null>(null);
  const [syncingRemote, setSyncingRemote] = useState(false);

  // Auto-fix quick Devanagari target inputs keyed by suggestion id
  const [autoFixDevaBySugId, setAutoFixDevaBySugId] = useState<Record<string, string>>({});

  // Manual rule creation form
  const [newRuleKind, setNewRuleKind] = useState<SelfLearningRuleKind>('synonym');
  const [newRoman, setNewRoman] = useState('');
  const [newDeva, setNewDeva] = useState('');
  const [newPatternQuery, setNewPatternQuery] = useState('');
  const [newTargetPdfPath, setNewTargetPdfPath] = useState('');
  const [newTargetSection, setNewTargetSection] = useState('');

  // Quick rule editor modal state triggered from a log row
  const [promotingLog, setPromotingLog] = useState<SearchQaLogEntry | null>(null);
  const [promotePdfPath, setPromotePdfPath] = useState('');
  const [promoteSection, setPromoteSection] = useState('');
  const [promoteRoman, setPromoteRoman] = useState('');
  const [promoteDeva, setPromoteDeva] = useState('');

  // Batch Benchmark state
  const [includeUserBadCases, setIncludeUserBadCases] = useState(true);
  const [runningBenchmark, setRunningBenchmark] = useState(false);
  const [benchmarkProgress, setBenchmarkProgress] = useState<{ done: number; total: number; title: string }>({
    done: 0,
    total: 0,
    title: '',
  });
  const [benchmarkResult, setBenchmarkResult] = useState<SearchBenchmarkSummary | null>(null);

  const reloadLocal = () => {
    setLogs([...loadQaLogs()]);
    setRules([...loadLearningRules()]);
  };

  useEffect(() => {
    const onUpdate = () => reloadLocal();
    window.addEventListener(QA_UPDATED_EVENT, onUpdate);
    void (async () => {
      await hydrateSharedLearningRules(true);
      const adminRes = await fetchAdminQaBundleFromServer();
      if (adminRes.ok) {
        setTursoSynced(Boolean(adminRes.tursoConfigured));
      }
      reloadLocal();
    })();
    return () => window.removeEventListener(QA_UPDATED_EVENT, onUpdate);
  }, []);

  const suggestions = useMemo(() => detectAutoFixSuggestions(), [logs, rules]);

  const kpis = useMemo(() => {
    const total = logs.length;
    const goodCount = logs.filter(l => l.status === 'good' || l.userRating === 'good').length;
    const issuesCount = logs.filter(
      l => l.status === 'weak' || l.status === 'failed' || l.userRating === 'bad'
    ).length;
    const improvedCount = logs.filter(l => l.improvedAfterFix).length;
    const activeRulesCount = rules.filter(r => r.enabled).length;
    const goodPct = total > 0 ? Math.round((goodCount / total) * 100) : 100;
    return { total, goodCount, issuesCount, improvedCount, activeRulesCount, goodPct };
  }, [logs, rules]);

  const filteredLogs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return logs.filter(l => {
      if (logFilter === 'issues' && l.status !== 'weak' && l.status !== 'failed' && l.userRating !== 'bad') {
        return false;
      }
      if (logFilter === 'improved' && !l.improvedAfterFix) return false;
      if (logFilter === 'good' && l.status !== 'good' && l.userRating !== 'good') return false;
      if (q) {
        const hay = `${l.query} ${l.matchedPdfName || ''} ${l.matchedSection || ''} ${l.diagnosticNe}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, logFilter, searchText]);

  const handleRetestLog = async (entry: SearchQaLogEntry) => {
    setRetestingId(entry.id);
    setRetestBanner(null);
    try {
      const res = await runLocalPortalAiSearch({
        query: entry.query,
        documents,
        allRows,
        cachedDafaMap,
        cachedPdfSummaries,
        presetScope: { type: 'portal' },
        maxDistinctPdfs: 3,
      });
      const evalRes = evaluateSearchResultQuality({
        query: entry.query,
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
      const nextLogs = loadQaLogs().map(item =>
        item.id === entry.id
          ? {
              ...item,
              autoScore: evalRes.autoScore,
              status: evalRes.status,
              matchedPdfPath: lead?.pdfPath || '',
              matchedPdfName: lead?.cleanPdfTitle || lead?.pdfName || '',
              matchedSection: [lead?.sectionCitation, lead?.sectionTitle].filter(Boolean).join(' — '),
              matchedUpdafa: lead?.matchedUpdafaLabel || '',
              itemCount: res.items.length,
              diagnosticNe: evalRes.diagnosticNe,
              unmappedRomanTokens: evalRes.unmappedRomanTokens,
              improvedAfterFix: evalRes.autoScore > entry.autoScore || evalRes.status === 'good',
            }
          : item
      );
      saveQaLogsList(nextLogs);
      const updated = nextLogs.find(x => x.id === entry.id);
      if (updated) void syncQaFeedbackToServer(updated);
      reloadLocal();

      setRetestBanner({
        ok: evalRes.status === 'good',
        text: `पुनः जाँच: "${entry.query}" → ${evalRes.status.toUpperCase()} (${toDevaDigits(
          evalRes.autoScore
        )}%) — ${lead ? `${lead.cleanPdfTitle} (${lead.sectionCitation})` : 'कुनै नतिजा भेटिएन'}`,
      });
    } finally {
      setRetestingId('');
    }
  };

  const handleSaveAutoFixSuggestion = async (sugId: string, romanAlias: string) => {
    const deva = (autoFixDevaBySugId[sugId] || '').trim();
    if (!deva) return;
    const created = addManualLearningRule({
      kind: 'synonym',
      labelNe: `शब्दार्थ नियम: "${romanAlias}" → "${deva}"`,
      romanAlias: romanAlias.toLowerCase(),
      devaTarget: deva,
      patternNorm: romanAlias.toLowerCase(),
      queryTokens: [romanAlias.toLowerCase()],
      weightDelta: 0,
      createdBy: 'auto-rule',
      enabled: true,
    });
    setAutoFixDevaBySugId(prev => ({ ...prev, [sugId]: '' }));
    reloadLocal();
    const srv = await saveAdminLearningRuleViaServer(created);
    setRetestBanner({
      ok: true,
      text: srv.ok
        ? `"${romanAlias}" → "${deva}" नियम सुरक्षित भई Turso/GitHub मा सिंक भयो।`
        : `"${romanAlias}" → "${deva}" नियम स्थानीय रूपमा सक्रिय भयो।`,
    });
  };

  const handleAddManualRule = async (e: React.FormEvent) => {
    e.preventDefault();
    let created: SelfLearningRule;
    if (newRuleKind === 'synonym') {
      const rom = newRoman.trim().toLowerCase();
      const dev = newDeva.trim();
      if (!rom || !dev) return;
      created = addManualLearningRule({
        kind: 'synonym',
        labelNe: `शब्दार्थ नियम: "${rom}" → "${dev}"`,
        romanAlias: rom,
        devaTarget: dev,
        patternNorm: rom,
        queryTokens: [rom],
        weightDelta: 0,
        createdBy: 'admin',
        enabled: true,
      });
      setNewRoman('');
      setNewDeva('');
    } else {
      const q = newPatternQuery.trim();
      if (!q || !newTargetPdfPath) return;
      const doc = documents.find(d => d.path === newTargetPdfPath);
      const docTitle = doc ? cleanPdfTitleForSpeech(doc.filename) || doc.filename : newTargetPdfPath;
      const tokens = q
        .toLowerCase()
        .split(/\s+/)
        .filter(t => t.length >= 2)
        .slice(0, 10);
      created = addManualLearningRule({
        kind: newRuleKind,
        labelNe: `${newRuleKind === 'boost' ? 'प्राथमिकता' : 'घटुवा'}: "${q}" → ${docTitle}${
          newTargetSection.trim() ? ` (${newTargetSection.trim()})` : ''
        }`,
        patternNorm: q.toLowerCase(),
        queryTokens: tokens,
        targetPdfPath: newTargetPdfPath,
        targetPdfName: docTitle,
        targetSectionId: newTargetSection.trim() || undefined,
        weightDelta: newRuleKind === 'boost' ? (newTargetSection.trim() ? 320 : 210) : -180,
        createdBy: 'admin',
        enabled: true,
      });
      setNewPatternQuery('');
      setNewTargetSection('');
    }
    reloadLocal();
    const srv = await saveAdminLearningRuleViaServer(created);
    setRetestBanner({
      ok: true,
      text: srv.ok
        ? 'नयाँ सुधार नियम सक्रिय भई Turso/GitHub मा सिंक भयो।'
        : 'नयाँ सुधार नियम स्थानीय रूपमा सक्रिय भयो।',
    });
  };

  const handlePromoteLogSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promotingLog) return;
    const doc = documents.find(d => d.path === promotePdfPath);
    const addedSynonyms =
      promoteRoman.trim() && promoteDeva.trim()
        ? [{ roman: promoteRoman.trim().toLowerCase(), deva: promoteDeva.trim() }]
        : undefined;

    const res = submitFeedbackAndLearn({
      logId: promotingLog.id,
      query: promotingLog.query,
      source: promotingLog.source,
      rating: 'bad',
      wrongPdfPath: promotingLog.matchedPdfPath,
      wrongPdfName: promotingLog.matchedPdfName,
      wrongSection: promotingLog.matchedSection,
      correction: {
        expectedPdfPath: doc?.path || promotePdfPath || undefined,
        expectedPdfName: doc ? cleanPdfTitleForSpeech(doc.filename) || doc.filename : undefined,
        expectedSection: promoteSection.trim() || undefined,
        addedSynonyms,
      },
    });
    if (res.updatedLog) {
      await syncQaFeedbackToServer(res.updatedLog, res.createdRules);
    }
    setPromotingLog(null);
    reloadLocal();
    setRetestBanner({
      ok: true,
      text: `लग सुधार नियम (${toDevaDigits(res.createdRules.length)}) सुरक्षित गरियो — अब पुनः जाँच गरी हेर्नुहोस्!`,
    });
  };

  const handleToggleRule = async (rule: SelfLearningRule) => {
    toggleLearningRuleEnabled(rule.id);
    reloadLocal();
    await saveAdminLearningRuleViaServer({ ...rule, enabled: !rule.enabled });
  };

  const handleDeleteRule = async (ruleId: string) => {
    deleteLearningRule(ruleId);
    reloadLocal();
    await deleteAdminLearningRuleViaServer(ruleId);
  };

  const handleSyncGithubRules = async () => {
    setSyncingRemote(true);
    try {
      for (const r of rules.slice(0, 50)) {
        await saveAdminLearningRuleViaServer(r);
      }
      const res = await syncRulesToGitHubViaServer();
      setRetestBanner({
        ok: res.ok,
        text: res.ok
          ? res.synced
            ? 'सबै सिकाइ नियमहरू Turso र GitHub रिपोमा सिंक भए।'
            : 'Turso र स्थानीय डेटा सिंक भयो (GitHub token नभए स्थानीय सेभ भयो)।'
          : res.error || 'सिंक असफल भयो।',
      });
    } finally {
      setSyncingRemote(false);
    }
  };

  const handleExportJson = () => {
    const json = exportQaBundleJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dafa_search_qa_rules_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJsonFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const res = importQaBundleJson(String(reader.result || '{}'));
        reloadLocal();
        setRetestBanner({
          ok: true,
          text: `${toDevaDigits(res.importedRules)} नियम र ${toDevaDigits(res.importedLogs)} लग आयात गरिए।`,
        });
      } catch {
        setRetestBanner({ ok: false, text: 'अमान्य JSON फाइल।' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleRunBenchmark = async () => {
    if (runningBenchmark) return;
    setRunningBenchmark(true);
    setRetestBanner(null);
    try {
      const summary = await runSearchQualityBenchmark({
        documents,
        allRows,
        cachedDafaMap,
        cachedPdfSummaries,
        includeUserBadCases,
        onProgress: (done, total, title) => {
          setBenchmarkProgress({ done, total, title });
        },
      });
      setBenchmarkResult(summary);
    } finally {
      setRunningBenchmark(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-4 sm:p-5 space-y-4">
      {/* Header & KPI Bar */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-base sm:text-lg font-extrabold text-slate-900 flex items-center gap-2">
            <Activity className="w-5 h-5 text-indigo-600" />
            <span>खोज तथा आवाज गुणस्तर जाँच र स्व-सुधार प्रयोगशाला</span>
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            प्रयोगकर्ताको प्रश्न अनुसार नतिजा कस्तो आयो भनी स्वचालित जाँच गर्ने, नमिलेका शब्द/दफा सिकाउने र पोर्टल खोजलाई निरन्तर तिखार्ने उपकरण (० API शुल्क)।
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {tursoSynced !== null && (
            <span
              className={`px-2 py-1 rounded-lg border text-[11px] font-bold ${
                tursoSynced
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {tursoSynced ? 'Turso + Local सक्रिय' : 'स्थानीय भण्डारण सक्रिय'}
            </span>
          )}
          <button
            type="button"
            disabled={syncingRemote}
            onClick={() => void handleSyncGithubRules()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            <GitCommit className="w-3.5 h-3.5" />
            <span>{syncingRemote ? 'सिंक हुँदैछ...' : 'नियमहरू GitHub/Turso सिंक'}</span>
          </button>
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="text-[11px] font-semibold text-slate-500">कुल जाँचिएका प्रश्न</div>
          <div className="text-xl font-extrabold text-slate-900 mt-0.5">{toDevaDigits(kpis.total)}</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
          <div className="text-[11px] font-semibold text-emerald-800">सटीक नतिजा दर</div>
          <div className="text-xl font-extrabold text-emerald-900 mt-0.5">{toDevaDigits(kpis.goodPct)}%</div>
        </div>
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
          <div className="text-[11px] font-semibold text-rose-800">सुधार आवश्यक / 👎</div>
          <div className="text-xl font-extrabold text-rose-900 mt-0.5">{toDevaDigits(kpis.issuesCount)}</div>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
          <div className="text-[11px] font-semibold text-indigo-800">सक्रिय सिकाइ नियम</div>
          <div className="text-xl font-extrabold text-indigo-900 mt-0.5">
            {toDevaDigits(kpis.activeRulesCount)}
            {kpis.improvedCount > 0 && (
              <span className="ml-1.5 text-[11px] font-semibold text-emerald-700">
                ({toDevaDigits(kpis.improvedCount)} सुधारिए)
              </span>
            )}
          </div>
        </div>
      </div>

      {retestBanner && (
        <div
          className={`rounded-xl border px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2 ${
            retestBanner.ok
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}
        >
          <span>{retestBanner.text}</span>
          <button
            type="button"
            onClick={() => setRetestBanner(null)}
            className="text-xs opacity-70 hover:opacity-100 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('logs')}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
            activeTab === 'logs'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          प्रश्न-उत्तर लग ({toDevaDigits(logs.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('rules')}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
            activeTab === 'rules'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          सक्रिय सुधार नियम ({toDevaDigits(rules.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('benchmark')}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
            activeTab === 'benchmark'
              ? 'bg-indigo-600 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          स्वचालित बेन्चमार्क जाँच
        </button>
      </div>

      {/* TAB 1: QA LOGS + AUTO-FIX SUGGESTIONS */}
      {activeTab === 'logs' && (
        <div className="space-y-4">
          {suggestions.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 space-y-2">
              <div className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber-700" />
                <span>स्वचालित सुधार सुझाव (नचिनिएका Roman शब्दहरू)</span>
              </div>
              <div className="space-y-1.5">
                {suggestions.slice(0, 5).map(sug => (
                  <div
                    key={sug.id}
                    className="rounded-lg bg-white border border-amber-200 p-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900">{sug.reasonNe}</div>
                      <div className="text-[11px] text-slate-500 truncate">नमूना प्रश्न: “{sug.sampleQuery}”</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="text"
                        value={autoFixDevaBySugId[sug.id] || ''}
                        onChange={e =>
                          setAutoFixDevaBySugId(prev => ({ ...prev, [sug.id]: e.target.value }))
                        }
                        placeholder="नेपाली अर्थ लेख्नुहोस्..."
                        className="px-2 py-1 rounded border border-slate-300 text-xs w-40"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveAutoFixSuggestion(sug.id, sug.romanAlias || '')}
                        className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                      >
                        सिकाउनुहोस्
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', 'सबै'],
                  ['issues', 'सुधार आवश्यक'],
                  ['improved', 'सुधारिएका'],
                  ['good', 'सटीक'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLogFilter(key)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer ${
                    logFilter === key
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <Filter className="w-3 h-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={e => setSearchText(e.target.value)}
                  placeholder="लग खोज्नुहोस्..."
                  className="pl-8 pr-2.5 py-1 rounded-lg border border-slate-300 text-xs w-44 sm:w-56"
                />
              </div>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearQaLogs();
                    reloadLocal();
                  }}
                  className="px-2.5 py-1 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                >
                  लग खाली गर्नुहोस्
                </button>
              )}
            </div>
          </div>

          {promotingLog && (
            <form
              onSubmit={e => void handlePromoteLogSave(e)}
              className="rounded-xl border border-indigo-300 bg-indigo-50/70 p-3 space-y-2 text-xs"
            >
              <div className="font-bold text-indigo-950 flex items-center justify-between">
                <span>प्रश्न “{promotingLog.query}” का लागि सुधार नियम बनाउनुहोस्</span>
                <button
                  type="button"
                  onClick={() => setPromotingLog(null)}
                  className="text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <select
                  value={promotePdfPath}
                  onChange={e => setPromotePdfPath(e.target.value)}
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                >
                  <option value="">-- लक्षित PDF छान्नुहोस् --</option>
                  {documents.map(d => (
                    <option key={d.path} value={d.path}>
                      {cleanPdfTitleForSpeech(d.filename) || d.filename}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={promoteSection}
                  onChange={e => setPromoteSection(e.target.value)}
                  placeholder="सही दफा/धारा (जस्तै: ५)"
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                />
                <input
                  type="text"
                  value={promoteRoman}
                  onChange={e => setPromoteRoman(e.target.value)}
                  placeholder="Roman शब्द (ऐच्छिक)"
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                />
                <input
                  type="text"
                  value={promoteDeva}
                  onChange={e => setPromoteDeva(e.target.value)}
                  placeholder="नेपाली शब्द (ऐच्छिक)"
                  className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  className="px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
                >
                  नियम सुरक्षित गर्नुहोस्
                </button>
              </div>
            </form>
          )}

          {filteredLogs.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              अहिलेसम्म कुनै खोज गुणस्तर लग छैन। मुख्य खोज बार, फोल्डर खोज वा आवाज सहायकमा प्रश्न सोधेपछि यहाँ स्वचालित जाँच विवरण देखिनेछ।
            </div>
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {filteredLogs.map(entry => {
                const statusBadge =
                  entry.status === 'good'
                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                    : entry.status === 'fair'
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : 'bg-rose-100 text-rose-900 border-rose-300';
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className={`px-2 py-0.5 rounded border font-bold text-[10px] ${statusBadge}`}>
                          {toDevaDigits(entry.autoScore)}% ({entry.status})
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-700">
                          {entry.source} · {entry.scopeBadge}
                        </span>
                        {entry.userRating === 'bad' && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                            👎 प्रयोगकर्ता सुधार
                          </span>
                        )}
                        {entry.userRating === 'good' && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                            👍 ठीक छ
                          </span>
                        )}
                        {entry.improvedAfterFix && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                            ✓ सुधारिएको
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={retestingId === entry.id}
                          onClick={() => void handleRetestLog(entry)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${retestingId === entry.id ? 'animate-spin' : ''}`} />
                          <span>पुनः जाँच</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPromotingLog(entry);
                            setPromotePdfPath(entry.correction?.expectedPdfPath || entry.matchedPdfPath || '');
                            setPromoteSection(entry.correction?.expectedSection || '');
                            setPromoteRoman(entry.unmappedRomanTokens[0] || '');
                            setPromoteDeva('');
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-bold cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>नियम बनाऊ</span>
                        </button>
                      </div>
                    </div>

                    <div className="font-bold text-slate-900">प्रश्न: “{entry.query}”</div>
                    <div className="text-[11px] text-slate-700 flex flex-wrap items-center gap-2">
                      <span>
                        नतिजा: <strong>{entry.matchedPdfName || 'कुनै पनि होइन'}</strong>
                        {entry.matchedSection ? ` (${entry.matchedSection})` : ''}
                        {entry.matchedUpdafa ? ` › ${entry.matchedUpdafa}` : ''}
                      </span>
                      {entry.matchedPdfPath && onOpenPdf && (
                        <button
                          type="button"
                          onClick={() => onOpenPdf(entry.matchedPdfPath!)}
                          className="inline-flex items-center gap-0.5 text-indigo-700 hover:underline font-semibold cursor-pointer"
                        >
                          <span>खोल्नुहोस्</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">{entry.diagnosticNe}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ACTIVE LEARNING RULES CRUD */}
      {activeTab === 'rules' && (
        <div className="space-y-4">
          <form
            onSubmit={e => void handleAddManualRule(e)}
            className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5 text-xs"
          >
            <div className="font-bold text-slate-900">नयाँ स्व-सुधार नियम थप्नुहोस्</div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={newRuleKind}
                onChange={e => setNewRuleKind(e.target.value as SelfLearningRuleKind)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
              >
                <option value="synonym">Roman → नेपाली शब्दार्थ नियम</option>
                <option value="boost">लक्षित PDF / दफा प्राथमिकता (Boost)</option>
                <option value="demote">गलत नतिजा घटुवा (Demote)</option>
              </select>

              {newRuleKind === 'synonym' ? (
                <>
                  <input
                    type="text"
                    value={newRoman}
                    onChange={e => setNewRoman(e.target.value)}
                    placeholder="Roman शब्द (जस्तै: bhumi)"
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white flex-1 min-w-[140px]"
                  />
                  <input
                    type="text"
                    value={newDeva}
                    onChange={e => setNewDeva(e.target.value)}
                    placeholder="नेपाली शब्द (जस्तै: भूमि)"
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white flex-1 min-w-[140px]"
                  />
                </>
              ) : (
                <>
                  <input
                    type="text"
                    value={newPatternQuery}
                    onChange={e => setNewPatternQuery(e.target.value)}
                    placeholder="प्रश्न वा शब्द (जस्तै: जग्गा मुआब्जा)"
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white flex-1 min-w-[160px]"
                  />
                  <select
                    value={newTargetPdfPath}
                    onChange={e => setNewTargetPdfPath(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white flex-1 min-w-[180px]"
                  >
                    <option value="">-- PDF छान्नुहोस् --</option>
                    {documents.map(d => (
                      <option key={d.path} value={d.path}>
                        {cleanPdfTitleForSpeech(d.filename) || d.filename}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={newTargetSection}
                    onChange={e => setNewTargetSection(e.target.value)}
                    placeholder="दफा/धारा नं. (ऐच्छिक)"
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white w-36"
                  />
                </>
              )}

              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>थप्नुहोस्</span>
              </button>
            </div>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-700">
              दर्ता भएका नियमहरू ({toDevaDigits(rules.length)})
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>JSON निर्यात</span>
              </button>
              <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>JSON आयात</span>
                <input
                  type="file"
                  accept="application/json"
                  onChange={handleImportJsonFile}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {rules.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              कुनै सुधार नियम थपिएको छैन। माथिबाट थप्नुहोस् वा खोज नतिजामा 👎 क्लिक गरी तुरुन्त सिकाउनुहोस्।
            </div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {rules.map(rule => (
                <div
                  key={rule.id}
                  className={`rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    rule.enabled
                      ? 'border-slate-200 bg-white'
                      : 'border-slate-200 bg-slate-100 opacity-65'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          rule.kind === 'synonym'
                            ? 'bg-teal-100 text-teal-900'
                            : rule.kind === 'boost'
                            ? 'bg-indigo-100 text-indigo-900'
                            : 'bg-rose-100 text-rose-900'
                        }`}
                      >
                        {rule.kind}
                      </span>
                      <span className="font-bold text-slate-900">{rule.labelNe}</span>
                      {rule.weightDelta !== 0 && (
                        <span className="text-[10px] font-mono text-slate-500">
                          ({rule.weightDelta > 0 ? `+${rule.weightDelta}` : rule.weightDelta})
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      स्रोत: {rule.createdBy} · शब्द संकेत: {rule.queryTokens.join(', ') || rule.romanAlias || '-'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleRule(rule)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10px] font-bold cursor-pointer ${
                        rule.enabled
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                          : 'bg-slate-200 border-slate-300 text-slate-700'
                      }`}
                    >
                      <Power className="w-3 h-3" />
                      <span>{rule.enabled ? 'सक्रिय' : 'निष्क्रिय'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(rule.id)}
                      className="p-1.5 rounded border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                      title="नियम हटाउनुहोस्"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: BATCH BENCHMARK RUNNER */}
      {activeTab === 'benchmark' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-extrabold text-indigo-950">
                स्वचालित पोर्टल खोज र आवाज गुणस्तर परीक्षण (Automated Benchmark)
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeUserBadCases}
                  onChange={e => setIncludeUserBadCases(e.target.checked)}
                />
                <span>प्रयोगकर्ताले 👎 भनी चिन्ह लगाएका प्रश्नहरू पनि समेट्नुहोस्</span>
              </label>
            </div>
            <button
              type="button"
              disabled={runningBenchmark}
              onClick={() => void handleRunBenchmark()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              <Play className="w-3.5 h-3.5" />
              <span>
                {runningBenchmark
                  ? `परीक्षण चल्दैछ (${toDevaDigits(benchmarkProgress.done)}/${toDevaDigits(
                      benchmarkProgress.total
                    )})...`
                  : 'सबै प्रश्न स्वचालित जाँच्नुहोस्'}
              </span>
            </button>
          </div>

          {runningBenchmark && benchmarkProgress.title && (
            <div className="text-xs text-indigo-700 font-semibold">
              जाँचिँदै: {benchmarkProgress.title}
            </div>
          )}

          {benchmarkResult && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500">जम्मा परीक्षण</div>
                  <div className="text-lg font-extrabold text-slate-900">
                    {toDevaDigits(benchmarkResult.total)}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5">
                  <div className="text-[11px] text-emerald-700">सफल (Pass) %</div>
                  <div className="text-lg font-extrabold text-emerald-900">
                    {toDevaDigits(benchmarkResult.passed)}/{toDevaDigits(benchmarkResult.total)} (
                    {toDevaDigits(benchmarkResult.accuracyPct)}%)
                  </div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-2.5">
                  <div className="text-[11px] text-indigo-700">औसत गुणस्तर अंक</div>
                  <div className="text-lg font-extrabold text-indigo-900">
                    {toDevaDigits(benchmarkResult.avgScore)}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500">औसत गति (Latency)</div>
                  <div className="text-lg font-extrabold text-slate-900">
                    {toDevaDigits(benchmarkResult.avgElapsedMs)} ms
                  </div>
                </div>
              </div>

              <div className="space-y-2 max-h-[400px] overflow-y-auto pr-1">
                {benchmarkResult.results.map(item => (
                  <div
                    key={item.testCase.id}
                    className={`rounded-xl border p-2.5 text-xs space-y-1 ${
                      item.passed
                        ? 'border-emerald-200 bg-emerald-50/40'
                        : 'border-rose-200 bg-rose-50/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-bold text-slate-900">
                        {item.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                        )}
                        <span>{item.testCase.titleNe}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-bold">
                          {toDevaDigits(item.autoScore)}%
                        </span>
                        <span className="text-slate-500">{toDevaDigits(item.elapsedMs)} ms</span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-700">
                      दायरा: <strong>{item.scopeBadge}</strong> · नतिजा:{' '}
                      <strong>{item.matchedPdfName || 'छैन'}</strong>
                      {item.matchedSection ? ` (${item.matchedSection})` : ''}
                      {item.matchedUpdafa ? ` › ${item.matchedUpdafa}` : ''}
                    </div>
                    {!item.passed && item.failReasonNe && (
                      <div className="text-[11px] font-semibold text-rose-800">
                        असफल कारण: {item.failReasonNe}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
