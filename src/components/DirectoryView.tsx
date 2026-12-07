import React, { useState, useMemo } from 'react';
import { FolderTree, FileText, Search, ExternalLink, Sparkles, CheckCircle2, X } from 'lucide-react';
import { DocumentSummary } from '../types';
import { toGitHubRawUrl } from '../utils/urlUtils';
import { FontSizeControls } from './FontSizeControls';
import { devaToNum } from '../utils/markdownUtils';
import { matchesNormalizedAllTokens } from '../utils/legalSearch';
import {
  toDevaDigits,
  type DocSummaryCoverage,
  type FolderSummaryCoverage,
} from '../utils/summaryCoverage';

interface DirectoryViewProps {
  documents: DocumentSummary[];
  isAdminOrOwner?: boolean;
  docStatusByPath?: Map<string, DocSummaryCoverage>;
  folderStatusByName?: Map<string, FolderSummaryCoverage>;
  totalCompleteDocs?: number;
  totalCompleteFolders?: number;
  totalPdfReadyDocs?: number;
  totalCleanDafas?: number;
  totalCleanUpdafas?: number;
  totalPendingUpdafas?: number;
  totalRows?: number;
  totalDetectedUpdafas?: number;
  totalCompletedDetectedUpdafas?: number;
  totalPendingDetectedUpdafas?: number;
  onSelectDoc: (filename: string) => void;
  onOpenPdf: (path: string, page: string) => void;
  onOpenMdSync?: (filename: string, page?: string) => void;
  onSummarizePdf?: (path: string, page?: string) => void;
}

export const DirectoryView: React.FC<DirectoryViewProps> = ({
  documents,
  isAdminOrOwner = false,
  docStatusByPath,
  folderStatusByName,
  totalCompleteDocs = 0,
  totalCompleteFolders = 0,
  totalPdfReadyDocs,
  totalCleanDafas,
  totalCleanUpdafas,
  totalPendingUpdafas,
  totalRows,
  totalDetectedUpdafas,
  totalCompletedDetectedUpdafas,
  totalPendingDetectedUpdafas,
  onSelectDoc,
  onOpenPdf,
  onOpenMdSync,
  onSummarizePdf,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [submittedSearchTerm, setSubmittedSearchTerm] = useState('');
  const [selectedFolder, setSelectedFolder] = useState<string>('all');

  const computedStageTotals = useMemo(() => {
    let pdfDone = 0;
    let dafaDone = 0;
    let updafaDone = 0;
    let updafaPending = 0;
    let rowsTotal = 0;
    let detected = 0;
    let detectedDone = 0;
    let detectedPending = 0;
    documents.forEach(doc => {
      const st = docStatusByPath?.get(doc.path);
      if (st) {
        if (st.pdfReady) pdfDone++;
        dafaDone += st.cleanDafas;
        updafaDone += st.cleanUpdafas;
        updafaPending += st.pendingUpdafas;
        rowsTotal += st.totalRows;
        detected += st.detectedUpdafas;
        detectedDone += st.completedDetectedUpdafas;
        detectedPending += st.pendingDetectedUpdafas;
      } else {
        rowsTotal += doc.totalRows || 0;
      }
    });
    return {
      pdfReadyDocs: totalPdfReadyDocs ?? pdfDone,
      cleanDafas: totalCleanDafas ?? dafaDone,
      cleanUpdafas: totalCleanUpdafas ?? updafaDone,
      pendingUpdafas: totalPendingUpdafas ?? updafaPending,
      allRows: totalRows ?? rowsTotal,
      detectedUpdafas: totalDetectedUpdafas ?? detected,
      completedDetectedUpdafas: totalCompletedDetectedUpdafas ?? detectedDone,
      pendingDetectedUpdafas: totalPendingDetectedUpdafas ?? detectedPending,
    };
  }, [
    documents,
    docStatusByPath,
    totalPdfReadyDocs,
    totalCleanDafas,
    totalCleanUpdafas,
    totalPendingUpdafas,
    totalRows,
    totalDetectedUpdafas,
    totalCompletedDetectedUpdafas,
    totalPendingDetectedUpdafas,
  ]);

  const folders = useMemo(() => {
    const list = Array.from(new Set(documents.map(d => d.folderName)));
    list.sort((a, b) => devaToNum(a) - devaToNum(b));
    return list;
  }, [documents]);

  const filteredDocs = useMemo(() => {
    return documents.filter(doc => {
      if (selectedFolder !== 'all' && doc.folderName !== selectedFolder) return false;
      const q = submittedSearchTerm.trim();
      if (!q) return true;
      return matchesNormalizedAllTokens(
        `${doc.filename} ${doc.folderName} ${doc.subfolderName} ${doc.path}`,
        q
      );
    });
  }, [documents, selectedFolder, submittedSearchTerm]);

  // Group by folder
  const groupedByFolder = useMemo(() => {
    const map = new Map<string, DocumentSummary[]>();
    filteredDocs.forEach(doc => {
      if (!map.has(doc.folderName)) map.set(doc.folderName, []);
      map.get(doc.folderName)!.push(doc);
    });
    return map;
  }, [filteredDocs]);

  return (
    <div className="space-y-6">
      {/* Intro Header */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderTree className="w-5 h-5 text-indigo-600 shrink-0" />
                <h2 className="text-lg font-bold text-slate-900">
                  सबै {documents.length} PDF कागजातहरूको वास्तविक फोल्डर तथा फाइल संरचना
                </h2>
              </div>
              <FontSizeControls variant="light" className="md:hidden" />
            </div>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              {isAdminOrOwner ? (
                <>
                  रिपोजिटरी <code className="bg-slate-100 text-slate-800 px-1.5 py-0.5 rounded font-mono text-xs">barshapbp2026/any-pdf-</code> मा रहेका सबै फोल्डर, सब-फोल्डर र मूल PDF फाइलहरूको प्रमाणित सूची।
                </>
              ) : (
                'नेपाली कानुनी दस्तावेजहरूको सङ्गालोमा रहेका सबै फोल्डर, सब-फोल्डर र प्रमाणित कानुनी दस्तावेजहरूको सूची।'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-start gap-2.5 text-xs shrink-0">
            <div className="bg-indigo-50 border border-indigo-200/60 rounded-xl px-3 py-2 text-indigo-900">
              <span className="block text-slate-500 text-[10px] uppercase font-bold">कुल फोल्डर / PDF</span>
              <span className="text-sm font-bold">
                {toDevaDigits(folders.length)} फोल्डर · {toDevaDigits(documents.length)} PDF
              </span>
            </div>
            <div
              className={`border rounded-xl px-3 py-2 ${
                documents.length > 0 && computedStageTotals.pdfReadyDocs >= documents.length
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-slate-50 border-slate-200 text-slate-900'
              }`}
            >
              <span className="block text-[10px] uppercase font-bold flex items-center gap-1">
                {documents.length > 0 && computedStageTotals.pdfReadyDocs >= documents.length && (
                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                )}
                <span>PDF सारांश</span>
              </span>
              <span className="text-sm font-bold">
                {toDevaDigits(computedStageTotals.pdfReadyDocs)} / {toDevaDigits(documents.length)}
              </span>
            </div>
            <div
              className={`border rounded-xl px-3 py-2 ${
                computedStageTotals.allRows > 0 &&
                computedStageTotals.cleanDafas >= computedStageTotals.allRows
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-slate-50 border-slate-200 text-slate-900'
              }`}
            >
              <span className="block text-[10px] uppercase font-bold flex items-center gap-1">
                {computedStageTotals.allRows > 0 &&
                  computedStageTotals.cleanDafas >= computedStageTotals.allRows && (
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                  )}
                <span>दफा सारांश</span>
              </span>
              <span className="text-sm font-bold">
                {toDevaDigits(computedStageTotals.cleanDafas)} / {toDevaDigits(computedStageTotals.allRows)}
              </span>
            </div>
            <div className="bg-purple-50 border border-purple-200 rounded-xl px-3 py-2 text-purple-950">
              <span className="block text-purple-700 text-[10px] uppercase font-bold">
                उपदफा (भयो / बाँकी)
              </span>
              <span className="text-sm font-bold">
                {toDevaDigits(computedStageTotals.cleanUpdafas)} भयो · {toDevaDigits(computedStageTotals.pendingUpdafas)} बाँकी
              </span>
              {computedStageTotals.detectedUpdafas > 0 && (
                <span className="block text-[10px] text-purple-700 font-semibold">
                  PDF मा {toDevaDigits(computedStageTotals.detectedUpdafas)}: भयो {toDevaDigits(computedStageTotals.completedDetectedUpdafas)} · बाँकी {toDevaDigits(computedStageTotals.pendingDetectedUpdafas)}
                </span>
              )}
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 text-emerald-900">
              <span className="block text-emerald-700 text-[10px] uppercase font-bold flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                <span>पूर्ण सारांश तयार</span>
              </span>
              <span className="text-sm font-bold">
                {toDevaDigits(totalCompleteDocs)}/{toDevaDigits(documents.length)} PDF ·{' '}
                {toDevaDigits(totalCompleteFolders)}/{toDevaDigits(folders.length)} फोल्डर
              </span>
            </div>
            <FontSizeControls variant="light" className="hidden md:inline-flex" />
          </div>
        </div>

        {/* Filter bar */}
        <div className="mt-5 pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center gap-3">
          <form
            onSubmit={e => {
              e.preventDefault();
              setSubmittedSearchTerm(searchTerm);
            }}
            className="flex-1 w-full flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="PDF नाम, फोल्डर वा सबफोल्डर खोज्नुहोस् (Enter वा खोज्नुहोस् थिच्नुहोस्)..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-8 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
              />
              {(searchTerm || submittedSearchTerm) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    setSubmittedSearchTerm('');
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                  title="खोजी खाली गर्नुहोस्"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold whitespace-nowrap cursor-pointer shrink-0 transition-colors"
            >
              <Search className="w-3.5 h-3.5" />
              <span>खोज्नुहोस्</span>
            </button>
          </form>

          <div className="w-full sm:w-auto">
            <select
              value={selectedFolder}
              onChange={e => setSelectedFolder(e.target.value)}
              className="w-full sm:w-64 px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:border-indigo-500 text-slate-700"
            >
              <option value="all">सबै फोल्डरहरू ({documents.length} PDFs)</option>
              {folders.map(f => (
                <option key={f} value={f}>
                  {f} ({documents.filter(d => d.folderName === f).length})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Folders and documents cards */}
      <div className="space-y-4">
        {Array.from(groupedByFolder.entries()).map(([folderName, docs]) => {
          const folderId = docs[0]?.folderId || '';
          const fStat = folderStatusByName?.get(folderName);
          const completeCount =
            fStat?.completeDocs ??
            docs.filter(d => docStatusByPath?.get(d.path)?.isComplete).length;
          const totalInFolder = fStat?.totalDocs ?? docs.length;
          const isFolderComplete = totalInFolder > 0 && completeCount === totalInFolder;
          const pdfReadyInFolder =
            fStat?.pdfReadyDocs ?? docs.filter(d => docStatusByPath?.get(d.path)?.pdfReady).length;
          const isPdfFolderDone =
            fStat?.isPdfFolderComplete ?? (totalInFolder > 0 && pdfReadyInFolder === totalInFolder);
          const cleanDafasInFolder =
            fStat?.cleanDafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.cleanDafas || 0), 0);
          const totalRowsInFolder =
            fStat?.totalRows ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.totalRows ?? d.totalRows ?? 0), 0);
          const isDafaFolderDone =
            fStat?.isDafaFolderComplete ??
            (totalRowsInFolder > 0 && cleanDafasInFolder >= totalRowsInFolder);
          const cleanUpdafasInFolder =
            fStat?.cleanUpdafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.cleanUpdafas || 0), 0);
          const pendingUpdafasInFolder =
            fStat?.pendingUpdafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.pendingUpdafas || 0), 0);
          const detectedUpdafasInFolder =
            fStat?.detectedUpdafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.detectedUpdafas || 0), 0);
          const completedDetectedInFolder =
            fStat?.completedDetectedUpdafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.completedDetectedUpdafas || 0), 0);
          const pendingDetectedInFolder =
            fStat?.pendingDetectedUpdafas ??
            docs.reduce((sum, d) => sum + (docStatusByPath?.get(d.path)?.pendingDetectedUpdafas || 0), 0);

          return (
            <div
              key={folderName}
              className={`bg-white rounded-xl border shadow-sm overflow-hidden ${
                isFolderComplete ? 'border-emerald-300' : 'border-slate-200'
              }`}
            >
              {/* Folder header */}
              <div
                className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 ${
                  isFolderComplete
                    ? 'bg-emerald-50/70 border-emerald-200'
                    : 'bg-slate-50/80 border-slate-200'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center font-bold text-xs shrink-0">
                    {folderId || '📁'}
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-900 text-sm flex flex-wrap items-center gap-2">
                      <span>{folderName}</span>
                      <span className="text-xs font-normal text-slate-500 tabular-nums">
                        · {toDevaDigits(docs.length)} फाइल
                      </span>
                    </h3>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold border ${
                      isPdfFolderDone
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    {isPdfFolderDone && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                    <span>
                      PDF सारांश {toDevaDigits(pdfReadyInFolder)}/{toDevaDigits(totalInFolder)}
                    </span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold border ${
                      isDafaFolderDone
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    {isDafaFolderDone && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                    <span>
                      दफा सारांश {toDevaDigits(cleanDafasInFolder)}/{toDevaDigits(totalRowsInFolder)}
                    </span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold border ${
                      totalRowsInFolder > 0 && pendingUpdafasInFolder === 0
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                        : 'bg-purple-50 text-purple-900 border-purple-200'
                    }`}
                  >
                    {totalRowsInFolder > 0 && pendingUpdafasInFolder === 0 && (
                      <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                    )}
                    <span>
                      उपदफा: भयो {toDevaDigits(cleanUpdafasInFolder)} · बाँकी {toDevaDigits(pendingUpdafasInFolder)}
                      {detectedUpdafasInFolder > 0
                        ? ` (PDF मा ${toDevaDigits(detectedUpdafasInFolder)}: भयो ${toDevaDigits(completedDetectedInFolder)} · बाँकी ${toDevaDigits(pendingDetectedInFolder)})`
                        : ''}
                    </span>
                  </span>
                </div>
              </div>

              {/* Document list */}
              <div className="divide-y divide-slate-100">
                {docs.map((doc) => {
                  const hasSubfolder = !!doc.subfolderName;
                  const docStatus = docStatusByPath?.get(doc.path);
                  const rawUrl = isAdminOrOwner ? toGitHubRawUrl(doc.path) : '';
                  const docPdfDone = Boolean(docStatus?.pdfReady);
                  const docDafaDone = Boolean(docStatus?.dafaReady);
                  const docUpdafaDone = Boolean(docStatus?.updafaReady);
                  return (
                    <div
                      key={doc.path}
                      className={`p-3.5 sm:px-5 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                        docStatus?.isComplete
                          ? 'bg-emerald-50/25 hover:bg-emerald-50/50'
                          : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        {docStatus?.isComplete || docPdfDone || docDafaDone ? (
                          <span
                            title={
                              docStatus?.isComplete
                                ? 'PDF + दफा + उपदफा सबै तयार छ'
                                : 'PDF वा दफा सारांश तयार छ'
                            }
                            className="shrink-0 mt-0.5 inline-flex"
                          >
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          </span>
                        ) : (
                          <FileText className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900 text-sm hover:text-indigo-600 transition-colors truncate mr-1">
                              {doc.filename}
                            </span>
                            {docStatus && (
                              <>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                    docPdfDone
                                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                      : 'bg-slate-100 text-slate-600 border-slate-200'
                                  }`}
                                >
                                  {docPdfDone && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />}
                                  <span>PDF {docPdfDone ? 'तयार' : 'बाँकी'}</span>
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                    docDafaDone
                                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                      : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                  }`}
                                >
                                  {docDafaDone && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />}
                                  <span>
                                    दफा {toDevaDigits(docStatus.cleanDafas)}/{toDevaDigits(docStatus.totalRows)}
                                  </span>
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                    docUpdafaDone
                                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                      : 'bg-purple-50 text-purple-800 border-purple-200'
                                  }`}
                                >
                                  {docUpdafaDone && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />}
                                  <span>
                                    उपदफा: भयो {toDevaDigits(docStatus.cleanUpdafas)} · बाँकी {toDevaDigits(docStatus.pendingUpdafas)}
                                    {docStatus.detectedUpdafas > 0
                                      ? ` (${toDevaDigits(docStatus.completedDetectedUpdafas)}/${toDevaDigits(docStatus.detectedUpdafas)})`
                                      : ''}
                                  </span>
                                </span>
                              </>
                            )}
                          </div>
                          
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-500 mt-1 font-mono text-[11px]">
                            {hasSubfolder ? (
                              <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded border border-blue-200 font-sans">
                                सबफोल्डर: <strong>{doc.subfolderName}</strong>
                              </span>
                            ) : (
                              <span className="text-slate-400 font-sans italic">
                                सबफोल्डर: खाली (वास्तविक फोल्डरमै अवस्थित)
                              </span>
                            )}
                            <span className="text-slate-400">•</span>
                            <span>साइज: {Math.round(doc.size / 1024).toLocaleString()} KB</span>
                            <span className="text-slate-400">•</span>
                            <span className="text-emerald-700 font-medium font-sans">
                              {toDevaDigits(doc.totalSections)} दफा/शीर्षक, {toDevaDigits(doc.totalSchedules)} अनुसूची ({toDevaDigits(doc.totalRows)} रेकर्ड)
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto flex-wrap">
                        {onSummarizePdf && (
                          <button
                            onClick={() => onSummarizePdf(doc.path)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs transition-colors cursor-pointer flex items-center gap-1 shadow-xs"
                            title="यस PDF को Gemini AI सारांश तयार गर्नुहोस्"
                          >
                            <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                            <span>AI सारांश</span>
                          </button>
                        )}
                        {onOpenMdSync && (
                          <button
                            onClick={() => onOpenMdSync(doc.filename, '1')}
                            className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-colors cursor-pointer flex items-center gap-1 shadow-xs"
                            title="यस कागजातलाई Markdown र PDF सँगै हेर्नुहोस्"
                          >
                            <span>MD रिडर र PDF सिंक</span>
                          </button>
                        )}
                        <button
                          onClick={() => onSelectDoc(doc.filename)}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-medium text-xs transition-colors cursor-pointer"
                        >
                          तालिकामा १० स्तम्भ
                        </button>
                        <button
                          onClick={() => onOpenPdf(doc.path, '1')}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium text-xs transition-colors cursor-pointer"
                        >
                          PDF हेर्नुहोस्
                        </button>
                        {isAdminOrOwner && (
                          <a
                            href={rawUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 transition-colors"
                            title="मूल फाइल नयाँ ट्याबमा खोल्नुहोस्"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
