import React, { useState, useMemo } from 'react';
import {
  Upload,
  FilePlus2,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  LogIn,
  RefreshCw,
  FileText,
  Clock,
  XCircle,
  Sparkles,
  BookMarked,
  Image as ImageIcon,
  Trash2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { DocumentSummary, PdfSubmissionRecord, PdfSubmissionType } from '../types';
import { FontSizeScope } from '../context/FontSizeContext';
import { FontSizeControls } from './FontSizeControls';
import { StagedScreenshotPreview } from './StagedScreenshotPreview';
import {
  composeNepaliPdfFilename,
  normalizeBsIssueDate,
  toDevaDigitsStr,
  validateNepaliSubmissionFilename,
} from '../utils/pdfUploadValidation';
import { safeFetchJson } from '../utils/safeFetchJson';
import { toDevaDigits } from '../utils/summaryCoverage';

export interface FolderOptionItem {
  id: string;
  folderId: string;
  folderName: string;
  shortLabel: string;
}

interface PdfUploadViewProps {
  folders: FolderOptionItem[];
  documents: DocumentSummary[];
  currentUser: User | null;
  onSignIn: () => Promise<User | null>;
  submissions: PdfSubmissionRecord[];
  onSubmissionCreated: (rec: PdfSubmissionRecord) => void;
  onPreviewStagedPdf: (stagingId: string, pdfName: string) => void;
  onOpenApprovedPdf: (pdfPath: string) => void;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf('base64,');
      resolve(idx >= 0 ? result.slice(idx + 7) : result);
    };
    reader.onerror = () => reject(new Error('फाइल पढ्न सकिएन।'));
    reader.readAsDataURL(file);
  });
}

function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('स्क्रिनशट छवि पढ्न सकिएन।'));
    reader.readAsDataURL(file);
  });
}

export const PdfUploadView: React.FC<PdfUploadViewProps> = ({
  folders,
  documents,
  currentUser,
  onSignIn,
  submissions,
  onSubmissionCreated,
  onPreviewStagedPdf,
  onOpenApprovedPdf,
}) => {
  const [selectedFolderId, setSelectedFolderId] = useState<string>(folders[0]?.folderId || '१.');
  const [selectedSubfolder, setSelectedSubfolder] = useState<string>('');
  const [submissionType, setSubmissionType] = useState<PdfSubmissionType>('new_version');

  const [lawTitle, setLawTitle] = useState('');
  const [amendmentLabel, setAmendmentLabel] = useState('');
  const [issueDateBs, setIssueDateBs] = useState('');
  const [manualFilename, setManualFilename] = useState('');
  const [manualEdited, setManualEdited] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string>('');
  const [expandedScreenshotSubId, setExpandedScreenshotSubId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  const selectedFolder = useMemo(
    () => folders.find(f => f.folderId === selectedFolderId) || folders[0],
    [folders, selectedFolderId]
  );

  const subfolderOptions = useMemo(() => {
    if (!selectedFolder) return [] as string[];
    const sfs = new Set<string>();
    for (const d of documents) {
      if (d.folderId === selectedFolder.folderId && d.subfolderName) {
        sfs.add(d.subfolderName);
      }
    }
    return Array.from(sfs);
  }, [documents, selectedFolder]);

  const effectiveFilename = useMemo(() => {
    if (manualEdited) return manualFilename;
    return composeNepaliPdfFilename({
      lawTitle,
      amendmentLabel,
      issueDateBs,
    });
  }, [manualEdited, manualFilename, lawTitle, amendmentLabel, issueDateBs]);

  const nameValidation = useMemo(
    () => validateNepaliSubmissionFilename(effectiveFilename),
    [effectiveFilename]
  );

  const mySubmissions = useMemo(() => {
    if (!currentUser) return [];
    return submissions.filter(s => s.submittedByUid === currentUser.uid);
  }, [submissions, currentUser]);

  const handleApplyExample = () => {
    setSelectedFolderId('२.');
    setSelectedSubfolder('');
    setSubmissionType('new_version');
    setLawTitle('जग्गा नापजाँच ऐन २०१९');
    setAmendmentLabel('आठौँ संसोधन २०५६');
    setIssueDateBs('२०५७-०३-०७');
    setManualEdited(false);
    setManualFilename('');
    setSubmitError('');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSubmitError('');
    setSubmitSuccess('');
    const file = e.target.files?.[0] || null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setSubmitError('कृपया मान्य .pdf फाइल मात्र छान्नुहोस्।');
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setSubmitError('फाइलको साइज २५ MB भन्दा कम हुनुपर्छ।');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const applyScreenshotFile = async (file: File | null) => {
    setSubmitError('');
    setSubmitSuccess('');
    if (!file) {
      setScreenshotFile(null);
      setScreenshotDataUrl('');
      return;
    }
    const lowerName = file.name.toLowerCase();
    const validType =
      file.type === 'image/png' ||
      file.type === 'image/jpeg' ||
      file.type === 'image/webp' ||
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.webp');
    if (!validType) {
      setSubmitError('कृपया मान्य PNG, JPG वा WEBP स्क्रिनशट छवि मात्र राख्नुहोस्।');
      setScreenshotFile(null);
      setScreenshotDataUrl('');
      return;
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      setSubmitError('हेडिङ स्क्रिनशटको साइज ५ MB भन्दा कम हुनुपर्छ।');
      setScreenshotFile(null);
      setScreenshotDataUrl('');
      return;
    }
    try {
      const dataUrl = await readImageAsDataUrl(file);
      setScreenshotFile(file);
      setScreenshotDataUrl(dataUrl);
    } catch (err: any) {
      setSubmitError(err?.message || 'स्क्रिनशट छवि पढ्न सकिएन।');
    }
  };

  const handleScreenshotChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    void applyScreenshotFile(file);
  };

  const handleScreenshotPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find(it => it.type.startsWith('image/'));
    if (imgItem) {
      const pasted = imgItem.getAsFile();
      if (pasted) {
        e.preventDefault();
        void applyScreenshotFile(pasted);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess('');

    if (!currentUser) {
      setSubmitError('PDF अपलोड गर्न कृपया पहिले Google Sign-In गर्नुहोस्।');
      return;
    }
    if (!selectedFolder) {
      setSubmitError('कृपया लक्षित फोल्डर छान्नुहोस्।');
      return;
    }
    if (!nameValidation.valid) {
      setSubmitError(nameValidation.errors[0] || 'PDF नामको ढाँचा मिलेन।');
      return;
    }
    if (!selectedFile) {
      setSubmitError('कृपया अपलोड गर्ने PDF फाइल छान्नुहोस्।');
      return;
    }
    if (!screenshotDataUrl) {
      setSubmitError(
        'कृपया PDF को माथिको हेडिङ (कानुनको नाम र मिति देखिने भाग) को स्क्रिनशट अनिवार्य रूपमा राख्नुहोस्।'
      );
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await currentUser.getIdToken();
      const base64Pdf = await readFileAsBase64(selectedFile);

      const { ok, data } = await safeFetchJson('/api/pdf-submissions/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          folderId: selectedFolder.folderId,
          folderName: selectedFolder.folderName,
          subfolderName: selectedSubfolder.trim(),
          pdfName: nameValidation.canonicalName,
          submissionType,
          base64Pdf,
          headingScreenshotBase64: screenshotDataUrl,
        }),
      });

      if (!ok || !data?.success || !data?.record) {
        setSubmitError(data?.error || 'PDF अपलोड गर्न सकिएन।');
        return;
      }

      const stagedRecord = data.record as PdfSubmissionRecord;

      onSubmissionCreated(stagedRecord);
      setSubmitSuccess(
        `“${stagedRecord.pdfName}” र माथिको हेडिङ स्क्रिनशट सफलतापूर्वक अपलोड भयो! अब Admin वा Owner ले स्वीकृत (Approve) गरेपछि यो रिपोमा सेभ हुनेछ।`
      );
      setSelectedFile(null);
      setScreenshotFile(null);
      setScreenshotDataUrl('');
      setLawTitle('');
      setAmendmentLabel('');
      setIssueDateBs('');
      setManualFilename('');
      setManualEdited(false);
    } catch (err: any) {
      setSubmitError(err?.message || 'PDF पठाउन असफल भयो।');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FontSizeScope windowId="pdf-upload" className="space-y-4">
      {/* Header Banner */}
      <div className="bg-gradient-to-br from-white via-white to-indigo-50/50 rounded-xl border border-indigo-200 border-t-4 border-t-indigo-600 p-5 sm:p-6 shadow-2xs space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-xl sm:text-2xl font-bold text-indigo-950 flex items-center gap-2">
              <FilePlus2 className="w-6 h-6 text-indigo-600 shrink-0" />
              <span>PDF थप्नुहोस् (नयाँ संस्करण वा नयाँ कानुनी दस्तावेज)</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 max-w-3xl">
              सही फोल्डर छान्नुहोस्, नेपालीमा संशोधन नम्बर र अल्पविराम (,) सहित जारी मिति राखेर PDF अपलोड गर्नुहोस्। Owner वा Admin ले स्वीकृत गरेपछि रिपोमा सेभ हुनेछ।
            </p>
          </div>
          <FontSizeControls variant="light" />
        </div>

        {/* Naming Pattern Guide + 1-Click Example Fill */}
        <div className="rounded-lg bg-amber-50/80 border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5 text-amber-950">
            <div className="font-bold">अनिवार्य नेपाली PDF नाम ढाँचा:</div>
            <div className="font-medium">
              उदाहरण:{' '}
              <code className="px-1.5 py-0.5 rounded bg-white border border-amber-300 font-bold text-rose-800">
                जग्गा नापजाँच (आठौँ संसोधन २०५६) ऐन २०१९,२०५७-०३-०७.pdf
              </code>
            </div>
          </div>
          <button
            type="button"
            onClick={handleApplyExample}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>उदाहरण भर्नुहोस्</span>
          </button>
        </div>
      </div>

      {/* Sign-in Prompt Banner if not logged in */}
      {!currentUser && (
        <div className="rounded-xl bg-white border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="space-y-1">
            <h3 className="font-bold text-slate-900 text-sm">
              PDF अपलोड गर्न Google खाताबाट Sign-In गर्नुहोस्
            </h3>
            <p className="text-xs text-slate-600">
              तपाईंले अपलोड गरेको PDF को स्वीकृति अवस्था ट्र्याक गर्न र सुरक्षित रिपो प्रमाणीकरणका लागि Sign-In आवश्यक छ।
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onSignIn()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogIn className="w-4 h-4 text-emerald-400" />
            <span>Google Sign-In गर्नुहोस्</span>
          </button>
        </div>
      )}

      {/* Upload Form */}
      <form
        onSubmit={handleSubmit}
        className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Folder Choose */}
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1.5">
              १. लक्षित फोल्डर छान्नुहोस् *
            </label>
            <div className="relative">
              <FolderOpen className="w-4 h-4 text-indigo-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={selectedFolderId}
                onChange={e => {
                  setSelectedFolderId(e.target.value);
                  setSelectedSubfolder('');
                }}
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500 font-medium text-slate-900"
              >
                {folders.map(f => (
                  <option key={f.id} value={f.folderId}>
                    {f.folderName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Subfolder Choose (Optional) */}
          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1.5">
              २. सब-फोल्डर (ऐच्छिक)
            </label>
            {subfolderOptions.length > 0 ? (
              <select
                value={selectedSubfolder}
                onChange={e => setSelectedSubfolder(e.target.value)}
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500 text-slate-800"
              >
                <option value="">मुख्य फोल्डर भित्रै (सब-फोल्डर खाली)</option>
                {subfolderOptions.map(sf => (
                  <option key={sf} value={sf}>
                    {sf}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedSubfolder}
                onChange={e => setSelectedSubfolder(e.target.value)}
                placeholder="आवश्यक भए सब-फोल्डर नाम लेख्नुहोस् (वैकल्पिक)"
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500 text-slate-800"
              />
            )}
          </div>
        </div>

        {/* Submission Type Choice */}
        <div>
          <label className="block text-xs font-bold text-slate-800 mb-1.5">
            ३. PDF को प्रकार छान्नुहोस् *
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                submissionType === 'new_version'
                  ? 'border-indigo-500 bg-indigo-50/70 text-indigo-950'
                  : 'border-slate-200 hover:bg-slate-50 text-slate-700'
              }`}
            >
              <input
                type="radio"
                name="submissionType"
                value="new_version"
                checked={submissionType === 'new_version'}
                onChange={() => setSubmissionType('new_version')}
                className="mt-0.5 text-indigo-600 cursor-pointer"
              />
              <div>
                <div className="text-xs font-bold">नयाँ संस्करण (संशोधन अपडेट)</div>
                <div className="text-[11px] text-slate-500">
                  पहिले रहेको ऐन/नियमको नयाँ संशोधन संस्करण अपलोड गर्दा।
                </div>
              </div>
            </label>

            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                submissionType === 'new_pdf'
                  ? 'border-emerald-500 bg-emerald-50/70 text-emerald-950'
                  : 'border-slate-200 hover:bg-slate-50 text-slate-700'
              }`}
            >
              <input
                type="radio"
                name="submissionType"
                value="new_pdf"
                checked={submissionType === 'new_pdf'}
                onChange={() => setSubmissionType('new_pdf')}
                className="mt-0.5 text-emerald-600 cursor-pointer"
              />
              <div>
                <div className="text-xs font-bold">नयाँ थप PDF</div>
                <div className="text-[11px] text-slate-500">
                  यस संग्रहमा पहिले नभएको पूरै नयाँ कानुनी दस्तावेज थप्दा।
                </div>
              </div>
            </label>
          </div>
        </div>

        {/* Guided Nepali Filename Builder */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <BookMarked className="w-4 h-4 text-indigo-600" />
              <span>४. नेपाली PDF नाम तयार पार्नुहोस् *</span>
            </span>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={manualEdited}
                onChange={e => {
                  const checked = e.target.checked;
                  if (checked && !manualFilename) {
                    setManualFilename(effectiveFilename);
                  }
                  setManualEdited(checked);
                }}
                className="rounded text-indigo-600 cursor-pointer"
              />
              <span>सिधै पूरा नाम सम्पादन गर्नुहोस्</span>
            </label>
          </div>

          {!manualEdited ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  मूल कानुनको नाम (नेपालीमा)
                </label>
                <input
                  type="text"
                  value={lawTitle}
                  onChange={e => setLawTitle(toDevaDigitsStr(e.target.value))}
                  placeholder="जस्तै: जग्गा नापजाँच ऐन २०१९"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  संशोधन नम्बर / विवरण
                </label>
                <input
                  type="text"
                  value={amendmentLabel}
                  onChange={e => setAmendmentLabel(toDevaDigitsStr(e.target.value))}
                  placeholder="जस्तै: छैठौँ संशोधन वा आठौँ संसोधन २०५६"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  जारी मिति वि.सं. (अल्पविराम पछि)
                </label>
                <input
                  type="text"
                  value={issueDateBs}
                  onChange={e => setIssueDateBs(normalizeBsIssueDate(e.target.value))}
                  placeholder="जस्तै: २०५७-०३-०७"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                पूरा नेपाली PDF फाइल नाम (.pdf सहित)
              </label>
              <input
                type="text"
                value={manualFilename}
                onChange={e => setManualFilename(toDevaDigitsStr(e.target.value))}
                placeholder="जग्गा नापजाँच (आठौँ संसोधन २०५६) ऐन २०१९,२०५७-०३-०७.pdf"
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-indigo-500 font-semibold"
              />
            </div>
          )}

          {/* Live Validation Preview */}
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              !effectiveFilename
                ? 'bg-white border-slate-200 text-slate-500'
                : nameValidation.valid
                ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {effectiveFilename ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  {nameValidation.valid ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>अन्तिम PDF नाम: {nameValidation.canonicalName}</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      <span>प्रस्तावित नाम: {nameValidation.canonicalName}</span>
                    </>
                  )}
                </div>
                {!nameValidation.valid && nameValidation.errors.length > 0 && (
                  <ul className="list-disc pl-5 text-[11px] space-y-0.5 text-rose-800">
                    {nameValidation.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <span>माथि कानुनको नाम, संशोधन विवरण र जारी मिति राख्दा यहाँ अन्तिम .pdf नाम बन्नेछ।</span>
            )}
          </div>
        </div>

        {/* File Picker */}
        <div>
          <label className="block text-xs font-bold text-slate-800 mb-1.5">
            ५. PDF फाइल छान्नुहोस् (अधिकतम २५ MB) *
          </label>
          <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border-2 border-dashed border-slate-300 hover:border-indigo-400 bg-slate-50/50 cursor-pointer transition-colors">
            <div className="flex items-center gap-3">
              <Upload className="w-5 h-5 text-indigo-600 shrink-0" />
              <div className="text-xs">
                {selectedFile ? (
                  <div className="font-bold text-slate-900">
                    {selectedFile.name}{' '}
                    <span className="text-indigo-700 font-mono">
                      ({Math.round(selectedFile.size / 1024).toLocaleString()} KB)
                    </span>
                  </div>
                ) : (
                  <span className="text-slate-600 font-medium">
                    यहाँ क्लिक गरी आफ्नो कम्प्युटर वा मोबाइलबाट .pdf फाइल छान्नुहोस्
                  </span>
                )}
              </div>
            </div>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <span className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 shrink-0 text-center">
              फाइल छान्नुहोस्
            </span>
          </label>
        </div>

        {/* Step 6: Mandatory PDF Top Heading Screenshot */}
        <div onPaste={handleScreenshotPaste} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="block text-xs font-bold text-slate-800">
              ६. PDF को माथिको हेडिङ (शीर्षक पृष्ठ) को स्क्रिनशट राख्नुहोस् (अनिवार्य) *
            </label>
            <span className="text-[11px] font-medium text-indigo-700">
              ताकि अपलोड गरिएको फाइल त्यही कानुनको PDF हो भन्ने पक्का होस्
            </span>
          </div>

          {!screenshotDataUrl ? (
            <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border-2 border-dashed border-indigo-300 hover:border-indigo-500 bg-indigo-50/40 cursor-pointer transition-colors">
              <div className="flex items-center gap-3">
                <ImageIcon className="w-5 h-5 text-indigo-600 shrink-0" />
                <div className="text-xs space-y-0.5">
                  <div className="font-bold text-slate-900">
                    PDF को माथिको हेडिङ (ऐन/नियमको नाम र मिति देखिने भाग) को स्क्रिनशट छान्नुहोस् वा Ctrl+V गरी पेस्ट गर्नुहोस्
                  </div>
                  <div className="text-[11px] text-slate-500">
                    मान्य ढाँचा: PNG, JPG, WEBP (अधिकतम ५ MB)
                  </div>
                </div>
              </div>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                onChange={handleScreenshotChange}
                className="hidden"
              />
              <span className="px-3 py-1.5 rounded-lg bg-white border border-indigo-300 text-xs font-semibold text-indigo-800 shrink-0 text-center">
                स्क्रिनशट छान्नुहोस्
              </span>
            </label>
          ) : (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50/40 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 font-bold text-emerald-900">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    माथिको हेडिङ स्क्रिनशट तयार छ
                    {screenshotFile?.name ? ` (${screenshotFile.name})` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-[11px] font-semibold text-slate-800 cursor-pointer">
                    बदल्नुहोस्
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                      onChange={handleScreenshotChange}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setScreenshotFile(null);
                      setScreenshotDataUrl('');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>हटाउनुहोस्</span>
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-2 flex justify-center">
                <img
                  src={screenshotDataUrl}
                  alt="PDF माथिको हेडिङ स्क्रिनशट पूर्वावलोकन"
                  className="max-h-56 w-auto object-contain rounded"
                />
              </div>
            </div>
          )}
        </div>

        {/* Status Messages */}
        {submitError && (
          <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-900 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{submitError}</span>
          </div>
        )}
        {submitSuccess && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-300 px-3.5 py-2.5 text-xs text-emerald-950 flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{submitSuccess}</span>
          </div>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={
              submitting ||
              !currentUser ||
              !nameValidation.valid ||
              !selectedFile ||
              !screenshotDataUrl
            }
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-300 text-white font-bold text-xs sm:text-sm transition-colors cursor-pointer"
          >
            {submitting ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>{submitting ? 'पठाउँदैछ...' : 'स्वीकृतिका लागि पठाउनुहोस्'}</span>
          </button>
        </div>
      </form>

      {/* Signed-in User's Own Submissions Status */}
      {currentUser && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-3">
          <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-600" />
            <span>तपाईंले पठाउनुभएका PDF हरू ({toDevaDigits(mySubmissions.length)})</span>
          </h3>

          {mySubmissions.length === 0 ? (
            <p className="text-xs text-slate-500">
              तपाईंले हालसम्म कुनै नयाँ PDF अपलोड गर्नुभएको छैन।
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {mySubmissions.map(sub => {
                const isExpanded = expandedScreenshotSubId === sub.submissionId;
                return (
                  <div key={sub.submissionId} className="py-3 space-y-2 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-bold text-slate-900 truncate">{sub.pdfName}</div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span>{sub.folderName}</span>
                          {sub.subfolderName && <span>→ {sub.subfolderName}</span>}
                          <span>·</span>
                          <span>
                            {sub.submissionType === 'new_version' ? 'नयाँ संस्करण' : 'नयाँ थप PDF'}
                          </span>
                          <span>·</span>
                          <span>{toDevaDigits(sub.totalPages)} पृष्ठ</span>
                        </div>
                        {sub.reviewNote && (
                          <div className="text-[11px] text-slate-600 italic">कैफियत: {sub.reviewNote}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {sub.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold text-[11px]">
                            <Clock className="w-3.5 h-3.5" />
                            <span>प्रतीक्षारत</span>
                          </span>
                        )}
                        {sub.status === 'approved' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[11px]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>स्वीकृत ✓</span>
                          </span>
                        )}
                        {sub.status === 'rejected' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-50 text-rose-800 border border-rose-200 font-semibold text-[11px]">
                            <XCircle className="w-3.5 h-3.5" />
                            <span>अस्वीकृत</span>
                          </span>
                        )}

                        {sub.stagingId && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedScreenshotSubId(prev =>
                                prev === sub.submissionId ? '' : sub.submissionId
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold text-[11px] cursor-pointer"
                          >
                            <ImageIcon className="w-3 h-3" />
                            <span>{isExpanded ? 'स्क्रिनशट लुकाउनुहोस्' : 'हेडिङ स्क्रिनशट'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            sub.status === 'approved'
                              ? onOpenApprovedPdf(sub.targetPdfPath)
                              : onPreviewStagedPdf(sub.stagingId, sub.pdfName)
                          }
                          className="px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-[11px] cursor-pointer"
                        >
                          PDF हेर्ने
                        </button>
                      </div>
                    </div>

                    {isExpanded && sub.stagingId && (
                      <StagedScreenshotPreview
                        stagingId={sub.stagingId}
                        pdfName={sub.pdfName}
                        currentUser={currentUser}
                        compact
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </FontSizeScope>
  );
};
