import React, { useState } from 'react';
import {
  BellRing,
  CheckCheck,
  CheckCircle2,
  AlertCircle,
  DownloadCloud,
  ExternalLink,
  FilePlus2,
  Globe,
  Landmark,
  Printer,
  RefreshCw,
  Scale,
  Sparkles,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ApprovedRepoDocumentEntry,
  ExternalAiModalTarget,
  OfficialAgencyId,
  OfficialSourcesMonitorResponse,
  PdfSubmissionType,
} from '../types';
import { toDevaDigits } from '../utils/summaryCoverage';
import {
  toDevaDigitsStr,
  normalizeBsIssueDate,
  validateNepaliSubmissionFilename,
} from '../utils/pdfUploadValidation';
import { safeFetchJson } from '../utils/safeFetchJson';

interface FolderOption {
  id: string;
  folderId: string;
  folderName: string;
}

interface OfficialSourcesMonitorPanelProps {
  currentUser: User;
  folders: FolderOption[];
  monitorData: OfficialSourcesMonitorResponse | null;
  checking: boolean;
  autoCheckEnabled: boolean;
  onToggleAutoCheck: (enabled: boolean) => void;
  onCheckNow: () => void;
  onMarkAllSeen: () => void;
  onGoToUploadTab?: () => void;
  onImportedToRepo: (entry: ApprovedRepoDocumentEntry, messageNe: string) => void;
  onOpenExternalAiModal: (target: ExternalAiModalTarget) => void;
}

const DEFAULT_AGENCIES = [
  {
    agencyId: 'lawcommission' as OfficialAgencyId,
    agencyName: 'नेपाल कानून आयोग',
    subtitle: 'Nepal Law Commission · ऐन, अध्यादेश तथा संशोधन संग्रह',
    portalUrl: 'https://lawcommission.gov.np/',
    quickLinks: [
      { label: 'मुख्य पोर्टल', url: 'https://lawcommission.gov.np/' },
      { label: 'ऐन संग्रह खण्ड', url: 'https://lawcommission.gov.np/pages/list-volume-act' },
      {
        label: 'अकारादि क्रम ऐन',
        url: 'https://lawcommission.gov.np/pages/alphabetical-index-of-acts/',
      },
    ],
  },
  {
    agencyId: 'mudran' as OfficialAgencyId,
    agencyName: 'मुद्रण विभाग (नेपाल राजपत्र)',
    subtitle: 'Department of Printing · नेपाल राजपत्र तथा प्रकाशन',
    portalUrl: 'https://dop.gov.np/',
    quickLinks: [
      { label: 'मुद्रण विभाग पोर्टल', url: 'https://www.dop.gov.np/' },
      { label: 'नेपाल राजपत्र (मुद्रण विभाग)', url: 'https://www.dop.gov.np/' },
      {
        label: 'राजपत्र संग्रह सूची',
        url: 'https://dop.gov.np/pages/nepal-gazette-collection-main-table-of-contents-book',
      },
    ],
  },
  {
    agencyId: 'supremecourt' as OfficialAgencyId,
    agencyName: 'सर्वोच्च अदालत नेपाल',
    subtitle: 'Supreme Court of Nepal · नजिर, बुलेटिन र सूचना',
    portalUrl: 'https://supremecourt.gov.np/web/',
    quickLinks: [
      { label: 'सर्वोच्च अदालत पोर्टल', url: 'https://supremecourt.gov.np/web/' },
      { label: 'नेपाल कानून पत्रिका (NKP)', url: 'https://nkp.gov.np/' },
      { label: 'सर्वोच्च बुलेटिन', url: 'https://supremecourt.gov.np/web/bulletin' },
    ],
  },
];

function getAgencyStyle(id: OfficialAgencyId) {
  if (id === 'lawcommission') {
    return {
      icon: Landmark,
      cardClass: 'border-indigo-200 bg-gradient-to-br from-white to-indigo-50/50',
      iconWrap: 'bg-indigo-100 text-indigo-700',
      linkClass: 'bg-indigo-600 hover:bg-indigo-500 text-white',
    };
  }
  if (id === 'mudran') {
    return {
      icon: Printer,
      cardClass: 'border-amber-200 bg-gradient-to-br from-white to-amber-50/50',
      iconWrap: 'bg-amber-100 text-amber-800',
      linkClass: 'bg-amber-600 hover:bg-amber-500 text-white',
    };
  }
  return {
    icon: Scale,
    cardClass: 'border-rose-200 bg-gradient-to-br from-white to-rose-50/50',
    iconWrap: 'bg-rose-100 text-rose-700',
    linkClass: 'bg-rose-600 hover:bg-rose-500 text-white',
  };
}

function suggestNepaliPdfName(rawTitle: string): string {
  const cleaned = toDevaDigitsStr(rawTitle)
    .replace(/\.pdf$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const hasNepali = /[\u0900-\u097F]/.test(cleaned);
  const base = hasNepali ? cleaned : `नयाँ कानुनी दस्तावेज (पहिलो संशोधन)`;
  if (/,/.test(base) && /[०-९]{4}-[०-९]{2}-[०-९]{2}/.test(base)) {
    return `${base}.pdf`;
  }
  const withAmend = /\([^)]*(?:संशोधन|संसोधन|संबन्धी|अध्यादेश|२०[०-९]{2})[^)]*\)/.test(base)
    ? base
    : `${base} (प्रथम संशोधन)`;
  return `${withAmend},२०८३-०८-०८.pdf`;
}

export const OfficialSourcesMonitorPanel: React.FC<OfficialSourcesMonitorPanelProps> = ({
  currentUser,
  folders,
  monitorData,
  checking,
  autoCheckEnabled,
  onToggleAutoCheck,
  onCheckNow,
  onMarkAllSeen,
  onGoToUploadTab,
  onImportedToRepo,
  onOpenExternalAiModal,
}) => {
  const [importDraft, setImportDraft] = useState<{
    sourceUrl: string;
    agencyName: string;
    folderId: string;
    subfolderName: string;
    pdfName: string;
    submissionType: PdfSubmissionType;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const agencies = monitorData?.agencies?.length
    ? monitorData.agencies
    : DEFAULT_AGENCIES.map(a => ({
        ...a,
        reachable: true,
        statusNote: 'जाँच गर्न “नयाँ PDF जाँच गर्नुहोस्” थिच्नुहोस्',
        pdfs: [],
        newCount: 0,
      }));

  const totalNew = monitorData?.totalNewOfficialPdfs || 0;

  const openDirectImport = (url: string, title: string, agencyName: string) => {
    setImportFeedback(null);
    setImportDraft({
      sourceUrl: url,
      agencyName,
      folderId: folders[1]?.folderId || folders[0]?.folderId || '२.',
      subfolderName: '',
      pdfName: suggestNepaliPdfName(title),
      submissionType: 'new_version',
    });
  };

  const handleConfirmImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importDraft) return;
    setImportFeedback(null);

    const check = validateNepaliSubmissionFilename(importDraft.pdfName);
    if (!check.valid) {
      setImportFeedback({
        type: 'err',
        text: check.errors[0] || 'नेपाली PDF नामको ढाँचा मिलेन।',
      });
      return;
    }

    const folderObj = folders.find(f => f.folderId === importDraft.folderId) || folders[0];
    if (!folderObj) return;

    setImporting(true);
    try {
      const idToken = await currentUser.getIdToken();
      const { ok, data } = await safeFetchJson('/api/official-sources/import-to-repo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          sourceUrl: importDraft.sourceUrl.trim(),
          folderId: folderObj.folderId,
          folderName: folderObj.folderName,
          subfolderName: importDraft.subfolderName.trim(),
          pdfName: check.canonicalName,
          submissionType: importDraft.submissionType,
        }),
      });

      if (!ok || !data?.success || !data?.approvedEntry) {
        setImportFeedback({
          type: 'err',
          text: data?.error || 'आधिकारिक PDF रिपोमा तान्न सकिएन।',
        });
        return;
      }

      onImportedToRepo(
        data.approvedEntry as ApprovedRepoDocumentEntry,
        data.messageNe || 'सफलतापूर्वक रिपोमा थपियो!'
      );
      setImportFeedback({
        type: 'ok',
        text: data.messageNe || 'सफलतापूर्वक रिपोमा थपियो!',
      });
      setImportDraft(null);
    } catch (err: any) {
      setImportFeedback({
        type: 'err',
        text: err?.message || 'आयात गर्दा त्रुटि भयो।',
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4 shadow-2xs">
      {/* Header + Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-slate-900 text-sm sm:text-base flex items-center gap-2">
              <Globe className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>आधिकारिक कानुनी निकाय लिंक, प्रत्यक्ष रिपो आयात र बाह्य AI मोडल</span>
            </h3>
            {totalNew > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                <BellRing className="w-3 h-3" />
                <span>{toDevaDigits(totalNew)} नयाँ PDF भेटियो!</span>
              </span>
            )}
          </div>
          <p className="text-[11px] sm:text-xs text-slate-600">
            नेपाल कानून आयोग, मुद्रण विभाग (नेपाल राजपत्र) र सर्वोच्च अदालतका PDF मा क्लिक गरी बाह्य AI Prompt तयार गर्नुहोस् वा सिधै रिपोमा तान्नुहोस्।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCheckEnabled}
              onChange={e => onToggleAutoCheck(e.target.checked)}
              className="rounded text-indigo-600 cursor-pointer"
            />
            <span>स्वतः अलर्ट (३ मिनेट)</span>
          </label>

          <button
            type="button"
            disabled={checking}
            onClick={onCheckNow}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-xs cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'जाँच हुँदैछ...' : 'नयाँ PDF जाँच गर्नुहोस्'}</span>
          </button>

          {totalNew > 0 && (
            <button
              type="button"
              onClick={onMarkAllSeen}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold text-xs cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>देखेको चिन्ह</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => openDirectImport('', 'नयाँ कानुनी ऐन (पहिलो संशोधन)', 'आधिकारिक पोर्टल')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs cursor-pointer"
            title="आधिकारिक वेबसाइटको PDF URL बाट सिधै रिपोमा तान्नुहोस्"
          >
            <DownloadCloud className="w-3.5 h-3.5" />
            <span>URL बाट रिपोमा थप्नुहोस्</span>
          </button>

          {onGoToUploadTab && (
            <button
              type="button"
              onClick={onGoToUploadTab}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs cursor-pointer"
              title="फाइल अपलोड ट्याबमा जानुहोस्"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>PDF थप्नुहोस्</span>
            </button>
          )}
        </div>
      </div>

      {/* Direct Import Drawer */}
      {importDraft && (
        <form
          onSubmit={handleConfirmImport}
          className="rounded-xl border-2 border-indigo-300 bg-indigo-50/60 p-4 space-y-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-bold text-indigo-950 flex items-center gap-1.5">
              <DownloadCloud className="w-4 h-4 text-indigo-600" />
              <span>आधिकारिक पोर्टल ({importDraft.agencyName}) बाट सिधै रिपोमा थप्नुहोस्</span>
            </h4>
            <button
              type="button"
              onClick={() => setImportDraft(null)}
              className="text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <div className="lg:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                आधिकारिक .gov.np PDF URL *
              </label>
              <input
                type="url"
                required
                value={importDraft.sourceUrl}
                onChange={e =>
                  setImportDraft(prev => (prev ? { ...prev, sourceUrl: e.target.value } : null))
                }
                placeholder="https://giwmscdnone.gov.np/... वा https://supremecourt.gov.np/...pdf"
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                लक्षित फोल्डर *
              </label>
              <select
                value={importDraft.folderId}
                onChange={e =>
                  setImportDraft(prev => (prev ? { ...prev, folderId: e.target.value } : null))
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
              >
                {folders.map(f => (
                  <option key={f.id} value={f.folderId}>
                    {f.folderName}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                नेपाली PDF नाम (संशोधन र ,वि.सं. मिति सहित) *
              </label>
              <input
                type="text"
                required
                value={importDraft.pdfName}
                onChange={e =>
                  setImportDraft(prev =>
                    prev
                      ? {
                          ...prev,
                          pdfName: toDevaDigitsStr(e.target.value).replace(
                            /,([०-९0-9-]+)/,
                            (_, d) => `,${normalizeBsIssueDate(d)}`
                          ),
                        }
                      : null
                  )
                }
                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                सब-फोल्डर (ऐच्छिक)
              </label>
              <input
                type="text"
                value={importDraft.subfolderName}
                onChange={e =>
                  setImportDraft(prev =>
                    prev ? { ...prev, subfolderName: e.target.value } : null
                  )
                }
                placeholder="खाली वा सब-फोल्डर"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3 text-[11px]">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  checked={importDraft.submissionType === 'new_version'}
                  onChange={() =>
                    setImportDraft(prev => (prev ? { ...prev, submissionType: 'new_version' } : null))
                  }
                />
                <span>नयाँ संस्करण</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  checked={importDraft.submissionType === 'new_pdf'}
                  onChange={() =>
                    setImportDraft(prev => (prev ? { ...prev, submissionType: 'new_pdf' } : null))
                  }
                />
                <span>नयाँ थप PDF</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setImportDraft(null)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold cursor-pointer"
              >
                रद्द
              </button>
              <button
                type="submit"
                disabled={importing}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold cursor-pointer"
              >
                {importing ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <DownloadCloud className="w-3.5 h-3.5" />
                )}
                <span>{importing ? 'रिपोमा सेभ हुँदैछ...' : 'सिधै रिपोमा सेभ गर्नुहोस्'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {importFeedback && (
        <div
          className={`rounded-lg border px-3.5 py-2 text-xs font-semibold flex items-center gap-2 ${
            importFeedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {importFeedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{importFeedback.text}</span>
        </div>
      )}

      {monitorData?.checkedAtIso && (
        <div className="text-[11px] text-slate-500 flex items-center justify-between gap-2">
          <span>
            अन्तिम जाँच:{' '}
            <strong className="text-slate-700">
              {new Date(monitorData.checkedAtIso).toLocaleTimeString('ne-NP')}
            </strong>
          </span>
          {totalNew === 0 && (
            <span className="text-emerald-700 font-medium">
              सबै हालसम्म देखिएका आधिकारिक PDF अद्यावधिक छन्।
            </span>
          )}
        </div>
      )}

      {/* 3 Official Agency Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
        {agencies.map(agency => {
          const style = getAgencyStyle(agency.agencyId);
          const Icon = style.icon;
          return (
            <div
              key={agency.agencyId}
              className={`rounded-xl border p-4 flex flex-col justify-between gap-3 ${style.cardClass}`}
            >
              <div className="space-y-3">
                {/* Agency Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${style.iconWrap}`}
                    >
                      <Icon className="w-4.5 h-4.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5 flex-wrap">
                        <span>{agency.agencyName}</span>
                        {agency.newCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                            +{toDevaDigits(agency.newCount)} नयाँ
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 leading-snug">{agency.subtitle}</p>
                    </div>
                  </div>
                </div>

                {/* Official Quick Links */}
                <div className="flex flex-wrap gap-1.5">
                  {agency.quickLinks.map(link => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${style.linkClass}`}
                    >
                      <span>{link.label}</span>
                      <ExternalLink className="w-3 h-3 opacity-85" />
                    </a>
                  ))}
                </div>

                {/* Live Detected PDFs from Official Site */}
                <div className="rounded-lg bg-white/90 border border-slate-200/80 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-bold text-slate-500">
                    <span>ताजा PDF लिंकहरू (क्लिक गरी AI वा रिपोमा तान्नुहोस्)</span>
                    <span className={agency.reachable ? 'text-emerald-700' : 'text-amber-700'}>
                      {agency.statusNote}
                    </span>
                  </div>

                  {agency.pdfs.length === 0 ? (
                    <p className="text-[11px] text-slate-500 py-1">
                      माथिको आधिकारिक पोर्टल लिंक खोली वा “नयाँ PDF जाँच गर्नुहोस्” थिची जाँच गर्नुहोस्।
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto pr-1">
                      {agency.pdfs.map(pdf => (
                        <li key={pdf.id} className="py-2 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                onOpenExternalAiModal({
                                  pdfName: pdf.title,
                                  sourceUrl: pdf.url,
                                  sourceLabel: agency.agencyName,
                                })
                              }
                              className="text-left text-[11px] font-semibold text-slate-800 hover:text-indigo-700 hover:underline leading-snug line-clamp-2 cursor-pointer"
                              title="क्लिक गरी बाह्य AI Prompt तयार गर्नुहोस्"
                            >
                              {pdf.title}
                            </button>
                            {pdf.isNew && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold shrink-0">
                                <Sparkles className="w-2.5 h-2.5" />
                                <span>नयाँ</span>
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                openDirectImport(pdf.url, pdf.title, agency.agencyName)
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold cursor-pointer"
                            >
                              <DownloadCloud className="w-3 h-3" />
                              <span>रिपोमा तान्नुहोस्</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                onOpenExternalAiModal({
                                  pdfName: pdf.title,
                                  sourceUrl: pdf.url,
                                  sourceLabel: agency.agencyName,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold cursor-pointer"
                            >
                              <Sparkles className="w-3 h-3" />
                              <span>बाह्य AI मोडल</span>
                            </button>

                            <a
                              href={pdf.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-semibold"
                            >
                              <span>खोल्नुहोस्</span>
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
