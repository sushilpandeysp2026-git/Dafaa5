import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ThumbsUp,
  ThumbsDown,
  Sparkles,
  CheckCircle2,
  RefreshCw,
  Plus,
  X,
  AlertTriangle,
} from 'lucide-react';
import type { DocumentSummary } from '../types';
import {
  evaluateSearchResultQuality,
  recordSearchQaEvaluation,
  submitFeedbackAndLearn,
  type EvaluateSearchQualityInput,
  type LearnedSynonymPair,
  type SearchQaLogEntry,
  type SearchQaSource,
} from '../utils/searchQualityEngine';
import { toDevaDigits } from '../utils/summaryCoverage';
import { cleanPdfTitleForSpeech } from '../utils/cleanSpokenNepali';
import {
  hydrateSharedLearningRules,
  syncQaFeedbackToServer,
} from '../services/searchQaSyncService';

export interface SearchFeedbackControlsProps {
  source: SearchQaSource;
  query: string;
  scopeBadge?: string;
  scopeTier?: number;
  items: EvaluateSearchQualityInput['items'];
  spokenReply?: string;
  displayText?: string;
  elapsedMs?: number;
  actionType?: string;
  documents?: DocumentSummary[];
  variant?: 'light' | 'dark';
  compact?: boolean;
  presetPdfPath?: string;
  presetPdfName?: string;
  onRetryQuery?: () => void;
}

export const SearchFeedbackControls: React.FC<SearchFeedbackControlsProps> = ({
  source,
  query,
  scopeBadge,
  scopeTier,
  items,
  spokenReply,
  displayText,
  elapsedMs,
  actionType,
  documents = [],
  variant = 'light',
  compact = false,
  presetPdfPath = '',
  presetPdfName = '',
  onRetryQuery,
}) => {
  const cleanQuery = (query || '').trim();
  const isDark = variant === 'dark';

  const resultSig = useMemo(() => {
    const itemSig = items
      .slice(0, 3)
      .map(i => `${i.pdfPath || i.pdfName || ''}:${i.sectionCitation || ''}:${i.matchedUpdafaLabel || ''}`)
      .join('|');
    return `${source}::${cleanQuery}::${items.length}::${itemSig}::${(spokenReply || displayText || '').slice(0, 60)}`;
  }, [source, cleanQuery, items, spokenReply, displayText]);

  const evalResult = useMemo(() => {
    if (!cleanQuery) return null;
    return evaluateSearchResultQuality({
      query: cleanQuery,
      scopeBadge,
      scopeTier,
      items,
      spokenReply,
      displayText,
      elapsedMs,
      actionType,
    });
  }, [cleanQuery, scopeBadge, scopeTier, items, spokenReply, displayText, elapsedMs, actionType]);

  const [loggedEntry, setLoggedEntry] = useState<SearchQaLogEntry | null>(null);
  const [ratingState, setRatingState] = useState<'good' | 'bad' | null>(null);
  const [showFixForm, setShowFixForm] = useState(false);
  const [pdfFilterText, setPdfFilterText] = useState('');
  const [expectedPdfPath, setExpectedPdfPath] = useState(presetPdfPath);
  const [expectedSection, setExpectedSection] = useState('');
  const [synPairs, setSynPairs] = useState<LearnedSynonymPair[]>([]);
  const [customRoman, setCustomRoman] = useState('');
  const [customDeva, setCustomDeva] = useState('');
  const [note, setNote] = useState('');
  const [learnedNotice, setLearnedNotice] = useState('');
  const lastLoggedSigRef = useRef<string>('');

  useEffect(() => {
    void hydrateSharedLearningRules();
  }, []);

  useEffect(() => {
    if (!cleanQuery || !evalResult) return;
    if (lastLoggedSigRef.current === resultSig) return;
    lastLoggedSigRef.current = resultSig;

    const lead = items[0];
    const entry = recordSearchQaEvaluation({
      source,
      scopeTier,
      matchedPdfPath: lead?.pdfPath || presetPdfPath,
      matchedPdfName: lead?.cleanPdfTitle || lead?.pdfName || presetPdfName,
      matchedSection: [lead?.sectionCitation, lead?.sectionTitle].filter(Boolean).join(' — '),
      matchedUpdafa: lead?.matchedUpdafaLabel || '',
      evalInput: {
        query: cleanQuery,
        scopeBadge,
        scopeTier,
        items,
        spokenReply,
        displayText,
        elapsedMs,
        actionType,
      },
    });
    setLoggedEntry(entry);
    setRatingState(entry.userRating || null);
    setShowFixForm(false);

    // Pre-populate detected unmapped Roman words
    const unmapped = evalResult.unmappedRomanTokens.slice(0, 3);
    setSynPairs(unmapped.map(tok => ({ roman: tok, deva: '' })));
    setExpectedPdfPath(presetPdfPath || '');
    setExpectedSection('');
    setCustomRoman('');
    setCustomDeva('');
    setNote('');

    // Fire-and-forget log sync to Turso (when configured)
    void syncQaFeedbackToServer(entry);
  }, [
    resultSig,
    cleanQuery,
    evalResult,
    source,
    scopeTier,
    scopeBadge,
    items,
    spokenReply,
    displayText,
    elapsedMs,
    actionType,
    presetPdfPath,
    presetPdfName,
  ]);

  const filteredDocuments = useMemo(() => {
    const f = pdfFilterText.trim().toLowerCase();
    if (!f) return documents.slice(0, 80);
    return documents
      .filter(d => {
        const title = cleanPdfTitleForSpeech(d.filename) || d.filename;
        return (
          title.toLowerCase().includes(f) ||
          d.filename.toLowerCase().includes(f) ||
          (d.folderName || '').toLowerCase().includes(f)
        );
      })
      .slice(0, 80);
  }, [documents, pdfFilterText]);

  if (!cleanQuery || !evalResult) return null;

  const badgeStyles = (() => {
    if (evalResult.status === 'good') {
      return isDark
        ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-200'
        : 'bg-emerald-50 border-emerald-300 text-emerald-800';
    }
    if (evalResult.status === 'fair') {
      return isDark
        ? 'bg-amber-950/70 border-amber-500/40 text-amber-200'
        : 'bg-amber-50 border-amber-300 text-amber-900';
    }
    return isDark
      ? 'bg-rose-950/70 border-rose-500/40 text-rose-200'
      : 'bg-rose-50 border-rose-300 text-rose-800';
  })();

  const statusWord =
    evalResult.status === 'good'
      ? 'सटीक'
      : evalResult.status === 'fair'
      ? 'मध्यम'
      : evalResult.status === 'weak'
      ? 'कमजोर'
      : 'असफल';

  const handleThumbGood = () => {
    const lead = items[0];
    const res = submitFeedbackAndLearn({
      logId: loggedEntry?.id,
      query: cleanQuery,
      source,
      rating: 'good',
      wrongPdfPath: lead?.pdfPath || presetPdfPath,
      wrongPdfName: lead?.cleanPdfTitle || lead?.pdfName || presetPdfName,
      wrongSection: lead?.sectionCitation,
    });
    setRatingState('good');
    setShowFixForm(false);
    setLearnedNotice('सकारात्मक प्रतिक्रिया सुरक्षित भयो।');
    if (res.updatedLog) {
      setLoggedEntry(res.updatedLog);
      void syncQaFeedbackToServer(res.updatedLog);
    }
  };

  const handleApplyFixAndRetry = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const collectedSynonyms: LearnedSynonymPair[] = [
      ...synPairs.filter(p => p.roman.trim() && p.deva.trim()),
      ...(customRoman.trim() && customDeva.trim()
        ? [{ roman: customRoman.trim().toLowerCase(), deva: customDeva.trim() }]
        : []),
    ];

    const selectedDoc =
      documents.find(d => d.path === expectedPdfPath) ||
      (presetPdfPath ? { path: presetPdfPath, filename: presetPdfName } : undefined);

    const lead = items[0];
    const res = submitFeedbackAndLearn({
      logId: loggedEntry?.id,
      query: cleanQuery,
      source,
      rating: 'bad',
      wrongPdfPath: lead?.pdfPath,
      wrongPdfName: lead?.cleanPdfTitle || lead?.pdfName,
      wrongSection: lead?.sectionCitation,
      correction: {
        expectedPdfPath: selectedDoc?.path || expectedPdfPath || undefined,
        expectedPdfName: selectedDoc
          ? cleanPdfTitleForSpeech(selectedDoc.filename) || selectedDoc.filename
          : presetPdfName || undefined,
        expectedSection: expectedSection.trim() || undefined,
        addedSynonyms: collectedSynonyms.length > 0 ? collectedSynonyms : undefined,
        note: note.trim() || undefined,
      },
    });

    setRatingState('bad');
    setShowFixForm(false);
    const ruleSummary =
      res.createdRules.length > 0
        ? `AI ले ${toDevaDigits(res.createdRules.length)} सुधार नियम सिक्यो — नतिजा अद्यावधिक गरिँदैछ!`
        : 'सुधार विवरण सुरक्षित भयो!';
    setLearnedNotice(ruleSummary);

    if (res.updatedLog) {
      setLoggedEntry(res.updatedLog);
      void syncQaFeedbackToServer(res.updatedLog, res.createdRules);
    }

    if (onRetryQuery) {
      window.setTimeout(() => {
        onRetryQuery();
      }, 120);
    }
  };

  return (
    <div
      data-no-drag="true"
      className={`${compact ? 'pt-1.5 mt-1' : 'pt-2 mt-1.5'} border-t ${
        isDark ? 'border-indigo-500/25' : 'border-slate-200/80'
      } space-y-1.5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            title={evalResult.diagnosticNe}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${badgeStyles}`}
          >
            {evalResult.status === 'good' ? (
              <Sparkles className="w-2.5 h-2.5" />
            ) : (
              <AlertTriangle className="w-2.5 h-2.5" />
            )}
            <span>
              {statusWord} {toDevaDigits(evalResult.autoScore)}%
            </span>
          </span>
          {evalResult.unmappedRomanTokens.length > 0 && (
            <span
              className={`text-[10px] ${
                isDark ? 'text-amber-300' : 'text-amber-700'
              } font-medium`}
              title="यी शब्द AI शब्दकोशमा थप्न सकिन्छ"
            >
              अपरिचित: {evalResult.unmappedRomanTokens.slice(0, 2).join(', ')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleThumbGood}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors ${
              ratingState === 'good'
                ? 'bg-emerald-600 text-white border-emerald-500'
                : isDark
                ? 'bg-slate-800/80 hover:bg-emerald-900/60 text-slate-200 border-slate-600'
                : 'bg-white hover:bg-emerald-50 text-slate-700 border-slate-300'
            }`}
            title="यो नतिजा सही छ"
          >
            <ThumbsUp className="w-2.5 h-2.5" />
            <span>ठीक छ</span>
          </button>
          <button
            type="button"
            onClick={() => setShowFixForm(prev => !prev)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors ${
              ratingState === 'bad' || showFixForm
                ? 'bg-rose-600 text-white border-rose-500'
                : isDark
                ? 'bg-slate-800/80 hover:bg-rose-900/60 text-slate-200 border-slate-600'
                : 'bg-white hover:bg-rose-50 text-slate-700 border-slate-300'
            }`}
            title="नतिजा नमिलेको भए सही PDF/दफा सिकाउनुहोस्"
          >
            <ThumbsDown className="w-2.5 h-2.5" />
            <span>सुधार्नुहोस्</span>
          </button>
        </div>
      </div>

      {evalResult.status !== 'good' && evalResult.suggestionNe && !showFixForm && !learnedNotice && (
        <div className={`text-[10px] leading-snug ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
          {evalResult.diagnosticNe}
        </div>
      )}

      {learnedNotice && (
        <div
          className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded text-[10px] font-semibold ${
            isDark
              ? 'bg-emerald-950/80 border border-emerald-500/40 text-emerald-200'
              : 'bg-emerald-50 border border-emerald-300 text-emerald-800'
          }`}
        >
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3 shrink-0" />
            <span>{learnedNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setLearnedNotice('')}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {showFixForm && (
        <form
          onSubmit={handleApplyFixAndRetry}
          className={`rounded-lg border p-2.5 space-y-2 text-[11px] ${
            isDark
              ? 'bg-slate-900/95 border-indigo-400/40 text-slate-100'
              : 'bg-slate-50 border-indigo-200 text-slate-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-indigo-500 flex items-center gap-1">
              <Sparkles className="w-3 h-3" />
              <span>AI लाई सही उत्तर सिकाउनुहोस् (तुरुन्त लागू हुन्छ)</span>
            </span>
            <button
              type="button"
              onClick={() => setShowFixForm(false)}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {!presetPdfPath && documents.length > 0 && (
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold opacity-80">
                सही PDF दस्तावेज छान्नुहोस् (ऐच्छिक):
              </label>
              <input
                type="text"
                value={pdfFilterText}
                onChange={e => setPdfFilterText(e.target.value)}
                placeholder="PDF नाम टाइप गरी फिल्टर गर्नुहोस्..."
                className={`w-full px-2 py-1 rounded border text-[11px] ${
                  isDark
                    ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              />
              <select
                value={expectedPdfPath}
                onChange={e => setExpectedPdfPath(e.target.value)}
                className={`w-full px-2 py-1 rounded border text-[11px] ${
                  isDark
                    ? 'bg-slate-800 border-slate-600 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              >
                <option value="">-- PDF छान्नुहोस् --</option>
                {filteredDocuments.map(doc => (
                  <option key={doc.path} value={doc.path}>
                    {cleanPdfTitleForSpeech(doc.filename) || doc.filename}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            <div>
              <label className="block text-[10px] font-semibold opacity-80 mb-0.5">
                सही दफा / धारा नम्बर:
              </label>
              <input
                type="text"
                value={expectedSection}
                onChange={e => setExpectedSection(e.target.value)}
                placeholder="जस्तै: ५ वा २८"
                className={`w-full px-2 py-1 rounded border text-[11px] ${
                  isDark
                    ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold opacity-80 mb-0.5">
                टिप्पणी (ऐच्छिक):
              </label>
              <input
                type="text"
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder="किन मिलेन? संक्षिप्त लेख्नुहोस्"
                className={`w-full px-2 py-1 rounded border text-[11px] ${
                  isDark
                    ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              />
            </div>
          </div>

          {synPairs.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-semibold opacity-80">
                अपरिचित Roman शब्दको नेपाली अर्थ थप्नुहोस्:
              </div>
              {synPairs.map((pair, idx) => (
                <div key={pair.roman} className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={pair.roman}
                    className={`px-2 py-1 rounded border text-[11px] opacity-80 ${
                      isDark ? 'bg-slate-800 border-slate-700' : 'bg-slate-100 border-slate-300'
                    }`}
                  />
                  <input
                    type="text"
                    value={pair.deva}
                    onChange={e => {
                      const val = e.target.value;
                      setSynPairs(prev =>
                        prev.map((item, i) => (i === idx ? { ...item, deva: val } : item))
                      );
                    }}
                    placeholder="नेपाली शब्द (जस्तै: मुआब्जा)"
                    className={`px-2 py-1 rounded border text-[11px] ${
                      isDark
                        ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                        : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={customRoman}
              onChange={e => setCustomRoman(e.target.value)}
              placeholder="+ अर्को Roman शब्द"
              className={`px-2 py-1 rounded border text-[11px] ${
                isDark
                  ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                  : 'bg-white border-slate-300 text-slate-900'
              }`}
            />
            <input
              type="text"
              value={customDeva}
              onChange={e => setCustomDeva(e.target.value)}
              placeholder="नेपाली अर्थ"
              className={`px-2 py-1 rounded border text-[11px] ${
                isDark
                  ? 'bg-slate-800 border-slate-600 text-white placeholder-slate-400'
                  : 'bg-white border-slate-300 text-slate-900'
              }`}
            />
          </div>

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setShowFixForm(false)}
              className={`px-2.5 py-1 rounded border text-[10px] font-semibold cursor-pointer ${
                isDark
                  ? 'border-slate-600 text-slate-300 hover:bg-slate-800'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-100'
              }`}
            >
              रद्द
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-bold cursor-pointer"
            >
              {onRetryQuery ? <RefreshCw className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
              <span>सुधार लागू गरी पुनः खोज्नुहोस्</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
