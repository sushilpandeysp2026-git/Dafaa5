import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Columns,
  Eye,
  FileSpreadsheet,
  Filter,
  Layers,
  Scale,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  SANGALO_5_TO_11_CATALOG,
  type SangaloItemSpec,
} from '../data/sangaloCatalog';
import type { LegalRow, StoredDafaSummaryRecord } from '../types';
import {
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
  getDisplaySectionId,
  getDisplaySectionPage,
  getDisplaySectionTitle,
  isAnusuchiRow,
  matchesDocName,
} from '../utils/urlUtils';
import { buildDafaSummaryDocId, findBestDafaRecordForRow, buildCanonicalDafaLookupIndex } from '../utils/summaryDocIds';
import { isDirtyOrIncompleteDafaRecord } from '../utils/summarySanitizer';
import { toDeva } from '../utils/markdownUtils';
import { matchesNormalizedAllTokens } from '../utils/legalSearch';

interface SangaloGuidePanelProps {
  folderId: '५.' | '१०.';
  folderRows: LegalRow[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  selectedSubfolder: string;
  onSelectSubfolder: (subfolderName: string) => void;
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  onOpenMdSync?: (filename: string, page?: string) => void;
  onSummarizePdf?: (docPath: string, page?: string) => void;
  onOpenModal: (row: LegalRow, contextList?: LegalRow[]) => void;
}

export const SangaloGuidePanel: React.FC<SangaloGuidePanelProps> = ({
  folderId,
  folderRows,
  cachedDafaMap,
  selectedSubfolder,
  onSelectSubfolder,
  onOpenPdf,
  onOpenMdSync,
  onSummarizePdf,
  onOpenModal,
}) => {
  const isFolder5 = folderId === '५.';

  const [activeId, setActiveId] = useState<string>(() => {
    const matched = SANGALO_5_TO_11_CATALOG.find(item =>
      selectedSubfolder === item.subfolderName10 || selectedSubfolder === item.subfolderName5
    );
    return matched?.id || SANGALO_5_TO_11_CATALOG[0].id;
  });

  const [innerTab, setInnerTab] = useState<'overview' | 'dafas' | 'anusuchis'>('overview');
  const [innerSearch, setInnerSearch] = useState<string>('');

  const activeSpec: SangaloItemSpec = useMemo(() => {
    return (
      SANGALO_5_TO_11_CATALOG.find(s => s.id === activeId) ||
      SANGALO_5_TO_11_CATALOG[0]
    );
  }, [activeId]);

  const perItemStats = useMemo(() => {
    const map = new Map<
      string,
      {
        allDocRows: LegalRow[];
        dafaRows: LegalRow[];
        anusuchiRows: LegalRow[];
        summarizedCount: number;
      }
    >();

    for (const spec of SANGALO_5_TO_11_CATALOG) {
      const targetSubName = isFolder5 ? spec.subfolderName5 : spec.subfolderName10;
      const docRows = folderRows.filter(
        r =>
          r.subfolder_name === targetSubName ||
          matchesDocName(r.pdf_name, spec.docFilename)
      );
      const dafaRows = docRows.filter(r => !isAnusuchiRow(r));
      const anusuchiRows = docRows.filter(r => isAnusuchiRow(r));
      let summarizedCount = 0;
      if (cachedDafaMap) {
        for (const r of docRows) {
          const rec = cachedDafaMap.get(buildDafaSummaryDocId(r));
          if (rec && !isDirtyOrIncompleteDafaRecord(rec)) {
            summarizedCount++;
          }
        }
      }
      map.set(spec.id, {
        allDocRows: docRows,
        dafaRows,
        anusuchiRows,
        summarizedCount,
      });
    }
    return map;
  }, [folderRows, cachedDafaMap, isFolder5]);

  const activeStats = perItemStats.get(activeSpec.id) || {
    allDocRows: [],
    dafaRows: [],
    anusuchiRows: [],
    summarizedCount: 0,
  };

  const activePath = isFolder5 ? activeSpec.path5 : activeSpec.path10;
  const activeSubfolderId = isFolder5
    ? activeSpec.subfolderId5
    : activeSpec.subfolderId10;
  const activeSubfolderName = isFolder5
    ? activeSpec.subfolderName5
    : activeSpec.subfolderName10;

  const filteredListRows = useMemo(() => {
    const base =
      innerTab === 'anusuchis'
        ? activeStats.anusuchiRows
        : activeStats.dafaRows;
    const q = innerSearch.trim();
    if (!q) return base;
    return base.filter(r => {
      const rec = cachedDafaMap?.get(buildDafaSummaryDocId(r));
      const hay = [
        r.section_id,
        r.title_name,
        r.anusuchi_id,
        r.anusuchi_title,
        rec?.summaryNepali,
        ...(rec?.keyObligations || []),
      ]
        .filter(Boolean)
        .join(' ');
      return matchesNormalizedAllTokens(hay, q);
    });
  }, [innerTab, activeStats, innerSearch, cachedDafaMap]);

  const handleSelectItem = (spec: SangaloItemSpec) => {
    setActiveId(spec.id);
    setInnerSearch('');
    if (innerTab === 'anusuchis') {
      const st = perItemStats.get(spec.id);
      if (st && st.anusuchiRows.length === 0) {
        setInnerTab('overview');
      }
    }
  };

  return (
    <div
      className={`rounded-2xl border p-4 sm:p-5 shadow-sm space-y-4 ${
        isFolder5
          ? 'border-teal-300 bg-gradient-to-br from-teal-50/75 via-white to-emerald-50/40'
          : 'border-amber-300 bg-gradient-to-br from-amber-50/75 via-white to-orange-50/40'
      }`}
    >
      {/* Interactive 6-Card Sangalo Selector Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2">
        {SANGALO_5_TO_11_CATALOG.map(spec => {
          const st = perItemStats.get(spec.id);
          const subId = isFolder5 ? spec.subfolderId5 : spec.subfolderId10;
          const isActive = spec.id === activeSpec.id;
          const allReady =
            st &&
            st.allDocRows.length > 0 &&
            st.summarizedCount >= st.allDocRows.length;

          return (
            <button
              key={spec.id}
              type="button"
              onClick={() => handleSelectItem(spec)}
              className={`text-left p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-1.5 ${
                isActive
                  ? isFolder5
                    ? 'bg-teal-700 text-white border-teal-800 shadow-sm ring-2 ring-teal-500/30'
                    : 'bg-amber-700 text-white border-amber-800 shadow-sm ring-2 ring-amber-500/30'
                  : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`text-[11px] font-bold font-mono ${
                    isActive ? 'text-white/90' : isFolder5 ? 'text-teal-700' : 'text-amber-700'
                  }`}
                >
                  {subId} {spec.sangaloLabel}
                </span>
                {allReady && (
                  <CheckCircle2
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? 'text-emerald-300' : 'text-emerald-600'
                    }`}
                  />
                )}
              </div>
              <div className="text-xs font-bold leading-snug line-clamp-2">
                {spec.shortTitle}
              </div>
              <div
                className={`text-[10px] tabular-nums flex items-center justify-between gap-1 pt-0.5 border-t ${
                  isActive
                    ? 'border-white/20 text-white/85'
                    : 'border-slate-100 text-slate-500'
                }`}
              >
                <span>{toDeva(st?.dafaRows.length || 0)} दफा</span>
                <span>{toDeva(st?.anusuchiRows.length || 0)} अनुसूची</span>
                <span>{toDeva(spec.totalSlicePages)} पृ.</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Sangalo Detailed Workspace */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
        {/* Directive Title + Direct Actions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className={`px-2 py-0.5 rounded font-bold ${
                  isFolder5
                    ? 'bg-teal-100 text-teal-900'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {activeSubfolderId} {activeSpec.sangaloLabel}
              </span>
              <span className="text-slate-500 font-medium">
                {activeSpec.issueContext}
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-600 font-semibold tabular-nums">
                स्वतन्त्र PDF: {toDeva(activeSpec.totalSlicePages)} पृष्ठ (पुस्तक पृष्ठ {toDeva(activeSpec.bookStart)}–{toDeva(activeSpec.bookEnd)})
              </span>
            </div>
            <h4 className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
              {activeSpec.fullTitle}
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onOpenPdf(activePath, '1')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>यो PDF मात्र खोल्नुहोस् ({toDeva(activeSpec.totalSlicePages)} पृ.)</span>
            </button>

            {onSummarizePdf && (
              <button
                type="button"
                onClick={() => onSummarizePdf(activePath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>PDF सारांश</span>
              </button>
            )}

            {onOpenMdSync && (
              <button
                type="button"
                onClick={() => onOpenMdSync(activePath, '1')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold transition-colors cursor-pointer"
              >
                <Columns className="w-3.5 h-3.5" />
                <span>MD + PDF</span>
              </button>
            )}
          </div>
        </div>

        {/* Sub-Tabs inside Selected Sangalo */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => setInnerTab('overview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                innerTab === 'overview'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-600" />
              <span>अवलोकन र कार्यचरण</span>
            </button>
            <button
              type="button"
              onClick={() => setInnerTab('dafas')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                innerTab === 'dafas'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Scale className="w-3.5 h-3.5 text-indigo-600" />
              <span>
                दफा / बुँदा सारांश ({toDeva(activeStats.dafaRows.length)})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setInnerTab('anusuchis')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                innerTab === 'anusuchis'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-purple-600" />
              <span>
                अनुसूची / ढाँचा सारांश ({toDeva(activeStats.anusuchiRows.length)})
              </span>
            </button>
          </div>

          {innerTab !== 'overview' && (
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={innerSearch}
                onChange={e => setInnerSearch(e.target.value)}
                placeholder="यही संगालो भित्र खोज्नुहोस्..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}
        </div>

        {/* Sub-Tab 1: Overview & Workflow Steps */}
        {innerTab === 'overview' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <div className="lg:col-span-2 rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2">
                <div className="text-xs font-bold text-slate-800">
                  मुख्य उद्देश्य र कानूनी सारांश:
                </div>
                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                  {activeSpec.overview}
                </p>
                <div className="pt-1 flex flex-wrap gap-2 text-[11px] text-slate-600">
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                    <strong>आधार:</strong> {activeSpec.legalBasis}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200">
                    <strong>लागू क्षेत्र:</strong> {activeSpec.applicabilityScope}
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3.5 space-y-2">
                <div className="text-xs font-bold text-emerald-950">
                  सारांश र अभिलेख स्थिति:
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                  <div className="bg-white rounded-lg p-2 border border-emerald-100">
                    <div className="text-[11px] text-slate-500">दफा / बुँदा</div>
                    <div className="text-base font-bold text-slate-900">
                      {toDeva(activeStats.dafaRows.length)}
                    </div>
                  </div>
                  <div className="bg-white rounded-lg p-2 border border-emerald-100">
                    <div className="text-[11px] text-slate-500">अनुसूची / ढाँचा</div>
                    <div className="text-base font-bold text-purple-900">
                      {toDeva(activeStats.anusuchiRows.length)}
                    </div>
                  </div>
                </div>
                <div className="text-[11px] font-semibold text-emerald-800 flex items-center gap-1.5 pt-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>
                    {toDeva(activeStats.summarizedCount)}/{toDeva(activeStats.allDocRows.length)} बुँदा र अनुसूचीको सारांश तयार
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {activeSpec.workflowHighlights.map((step, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-200 bg-white p-3 flex items-start gap-2.5"
                >
                  <span
                    className={`w-6 h-6 rounded-lg text-white text-xs font-bold flex items-center justify-center shrink-0 ${
                      isFolder5 ? 'bg-teal-600' : 'bg-amber-600'
                    }`}
                  >
                    {toDeva(idx + 1)}
                  </span>
                  <p className="text-xs text-slate-700 leading-relaxed">{step}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Sub-Tab 2 & 3: Dafa / Anusuchi Cards with Summary & Direct PDF Jump */}
        {innerTab !== 'overview' && (
          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {filteredListRows.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-200">
                {innerTab === 'anusuchis' && activeStats.anusuchiRows.length === 0
                  ? 'यस निर्देशिका/परिपत्रमा छुट्टै अनुसूची संलग्न छैन।'
                  : 'खोजिएको विवरण अनुसार कुनै बुँदा वा अनुसूची फेला परेन।'}
              </div>
            ) : (
              filteredListRows.map((row, rIdx) => {
                const isSchedule = isAnusuchiRow(row);
                const rec = cachedDafaMap?.get(buildDafaSummaryDocId(row));
                const displayId = isSchedule
                  ? formatAnusuchiIdOnly(row.anusuchi_id) || 'अनुसूची'
                  : getDisplaySectionId(row) || 'बुँदा';
                const displayTitle = isSchedule
                  ? formatAnusuchiTitleClean(row.anusuchi_title) || row.title_name
                  : getDisplaySectionTitle(row);
                const pageNum = isSchedule
                  ? row.anusuchi_print_page || row.title_page || '१'
                  : getDisplaySectionPage(row) || '१';

                return (
                  <div
                    key={`${row.order_index}_${rIdx}`}
                    className="rounded-xl border border-slate-200 hover:border-indigo-300 bg-slate-50/50 hover:bg-white p-3 transition-colors space-y-1.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold shrink-0 ${
                            isSchedule
                              ? 'bg-purple-100 text-purple-900'
                              : 'bg-indigo-100 text-indigo-900'
                          }`}
                        >
                          {displayId}
                        </span>
                        <span className="text-xs sm:text-sm font-bold text-slate-900 leading-snug">
                          {displayTitle}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenPdf(
                              row.pdf_path,
                              pageNum,
                              `${displayId} ${displayTitle}`
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-semibold cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>पुस्तक पृ. {pageNum}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenModal(row, activeStats.allDocRows)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <span>विस्तृत</span>
                        </button>
                      </div>
                    </div>

                    {rec?.summaryNepali && (
                      <p className="text-xs text-slate-700 leading-relaxed pl-1">
                        {rec.summaryNepali}
                      </p>
                    )}

                    {rec?.keyObligations && rec.keyObligations.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {rec.keyObligations.slice(0, 3).map((ob, oi) => (
                          <span
                            key={oi}
                            className="text-[11px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200/70"
                          >
                            • {ob}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
