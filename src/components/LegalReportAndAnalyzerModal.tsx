import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  FileSearch,
  ClipboardList,
  GitCompare,
  Upload,
  FileText,
  Image as ImageIcon,
  Loader2,
  Volume2,
  Square,
  Copy,
  Check,
  Download,
  Eye,
  AlertTriangle,
  CheckCircle2,
  Globe,
  Sparkles,
  Trash2,
  ArrowRight,
  ExternalLink,
  KeyRound,
} from 'lucide-react';
import type {
  DocumentSummary,
  GroundingSource,
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { safeFetchJson } from '../utils/safeFetchJson';
import { getFirebaseAuthHeaders, useUserGeminiKeySession } from '../utils/userGeminiKeySession';
import {
  buildRowSummarySearchText,
  searchLegalRowsWithFallback,
} from '../utils/legalSearch';
import {
  findBestDafaRecordForRow,
  getCachedCanonicalDafaLookupIndex,
} from '../utils/summaryDocIds';
import {
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
  getDisplaySectionId,
  getDisplaySectionPage,
  getDisplaySectionTitle,
  isAnusuchiRow,
} from '../utils/urlUtils';
import { toDeva } from '../utils/markdownUtils';
import { narrateNepaliDocumentaryText, stopNarrator } from '../utils/nepaliNarrator';
import { VoiceSpeedLockControls } from './VoiceSpeedLockControls';
import { FontSizeControls } from './FontSizeControls';
import { FontSizeScope } from '../context/FontSizeContext';

export type LegalToolTab = 'analyze' | 'report' | 'crosscheck';
export type LegalReportTemplateType =
  | 'dafa_analysis'
  | 'tippani_adesh'
  | 'purja_audit'
  | 'comparative_report';

interface MatchedLawCitation {
  lawName: string;
  sectionRef: string;
  reasonNepali: string;
  portalPdfPath?: string;
  portalPage?: string;
  priority?: 'high' | 'medium' | 'info';
}

interface DocumentAnalysisResult {
  modelUsed: string;
  inputMethod: string;
  documentTypeNepali: string;
  extractedSummaryNepali: string;
  matchedLaws: MatchedLawCitation[];
  missingDocsOrRisks: string[];
  recommendedNextSteps: string[];
  extractedPreviewText?: string;
  warnings: string[];
}

interface GeneratedReportResult {
  id?: string;
  createdAtIso?: string;
  modelUsed: string;
  templateType: LegalReportTemplateType;
  reportTitle: string;
  referenceHeader: string;
  executiveSummary: string;
  legalBasisList: MatchedLawCitation[];
  detailedSections: Array<{ heading: string; body: string }>;
  checklistOrConditions: string[];
  conclusionAndRecommendation: string;
  fullFormattedMarkdown: string;
  groundingSources: GroundingSource[];
  warnings: string[];
}

export interface LegalToolInitialSeed {
  tab?: LegalToolTab;
  topic?: string;
  factsOrNotes?: string;
  seq?: number;
}

interface LegalReportAndAnalyzerModalProps {
  isOpen: boolean;
  isAdminOrOwner?: boolean;
  onClose: () => void;
  allRows: LegalRow[];
  documents: DocumentSummary[];
  cachedDafaMap: Map<string, StoredDafaSummaryRecord>;
  cachedPdfSummaries?: StoredPdfSummaryRecord[];
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  initialSeed?: LegalToolInitialSeed | null;
}

const SAVED_REPORTS_STORAGE_KEY = 'nepal_legal_saved_reports_v1';

const REPORT_TEMPLATES: Array<{
  id: LegalReportTemplateType;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'dafa_analysis',
    title: 'दफावार कानुनी राय प्रतिवेदन',
    subtitle: 'लागु हुने ऐन/दफा र कानुनी प्रभाव सहितको विस्तृत राय',
  },
  {
    id: 'tippani_adesh',
    title: 'कार्यालय टिप्पणी तथा आदेश',
    subtitle: 'मालपोत/नापी/समितिका लागि निर्णयार्थ टिप्पणी मस्यौदा',
  },
  {
    id: 'purja_audit',
    title: 'कागजात र पुर्जा जाँच प्रतिवेदन',
    subtitle: 'प्रमाण, स्रेस्ता र अनिवार्य शर्त रुजु चेकलिस्ट',
  },
  {
    id: 'comparative_report',
    title: 'ऐन–अध्यादेश तुलनात्मक प्रतिवेदन',
    subtitle: 'मूल ऐन, नियमावली र पछिल्लो अध्यादेश बीचको तुलना',
  },
];

const TOPIC_PRESETS = [
  'अव्यवस्थित बसोबासी दस्तुर छुट र जग्गा उपलब्ध गराउने प्रक्रिया',
  'मोहियानी हक बाँडफाँड र जग्गाधनी–मोही विवाद समाधान',
  'तायल चेक, कित्ताकाट र श्रेस्ता अद्यावधिक प्रक्रिया',
  'सार्वजनिक र सरकारी जग्गा संरक्षण तथा अतिक्रमण हटाउने कारबाही',
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('फाइल पढ्न सकिएन।'));
    reader.readAsDataURL(file);
  });
}

function loadSavedReports(): GeneratedReportResult[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_REPORTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveReportsToStorage(list: GeneratedReportResult[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SAVED_REPORTS_STORAGE_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // ignore quota errors
  }
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const LegalReportAndAnalyzerModal: React.FC<LegalReportAndAnalyzerModalProps> = ({
  isOpen,
  isAdminOrOwner = false,
  onClose,
  allRows,
  cachedDafaMap,
  onOpenPdf,
  initialSeed,
}) => {
  const {
    hasPersonalKey,
    userApiKey,
    keyHint,
    keyStatus,
    verifiedMeta,
    savePersonalApiKey,
    clearPersonalApiKey,
  } = useUserGeminiKeySession();
  const canUseGeminiAi = Boolean(isAdminOrOwner || hasPersonalKey);

  const [showKeyBox, setShowKeyBox] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyMsg, setKeyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [activeTab, setActiveTab] = useState<LegalToolTab>('analyze');

  // Audio narration state
  const [speakingTag, setSpeakingTag] = useState<string | null>(null);
  const speakCancelRef = useRef<boolean>(false);

  // Tab 1: Document Analyzer state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pastedDocText, setPastedDocText] = useState('');
  const [analyzerQuestion, setAnalyzerQuestion] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState('');
  const [analysisResult, setAnalysisResult] = useState<DocumentAnalysisResult | null>(null);

  // Tab 2: Report Builder state
  const [reportTopic, setReportTopic] = useState('');
  const [templateType, setTemplateType] = useState<LegalReportTemplateType>('dafa_analysis');
  const [officeAuthority, setOfficeAuthority] = useState('जिल्ला समिति / मालपोत तथा नापी कार्यालय');
  const [factsOrNotes, setFactsOrNotes] = useState('');
  const [useGoogleSearch, setUseGoogleSearch] = useState(false);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportResult, setReportResult] = useState<GeneratedReportResult | null>(null);
  const [savedReports, setSavedReports] = useState<GeneratedReportResult[]>(() => loadSavedReports());
  const [copiedReport, setCopiedReport] = useState(false);

  // Tab 3: Cross-Check state
  const [crossQuery, setCrossQuery] = useState('सुकुम्बासी');
  const [submittedCrossQuery, setSubmittedCrossQuery] = useState('सुकुम्बासी');

  useEffect(() => {
    if (initialSeed && isOpen) {
      if (initialSeed.tab) setActiveTab(initialSeed.tab);
      if (initialSeed.topic) {
        setReportTopic(initialSeed.topic);
        setCrossQuery(initialSeed.topic);
        setSubmittedCrossQuery(initialSeed.topic);
      }
      if (initialSeed.factsOrNotes) {
        setFactsOrNotes(initialSeed.factsOrNotes);
      }
    }
  }, [initialSeed, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      speakCancelRef.current = true;
      stopNarrator();
      setSpeakingTag(null);
    }
  }, [isOpen]);

  const rowDafaMap = useMemo(() => {
    const m = new Map<LegalRow, StoredDafaSummaryRecord>();
    const canonicalIdx = getCachedCanonicalDafaLookupIndex(cachedDafaMap);
    for (const r of allRows) {
      const rec = findBestDafaRecordForRow(r, cachedDafaMap, canonicalIdx);
      if (rec) m.set(r, rec);
    }
    return m;
  }, [allRows, cachedDafaMap]);

  const buildPortalCandidates = (searchText: string, maxItems = 12) => {
    const q = searchText.trim();
    if (!q || allRows.length === 0) return [];
    const { scored } = searchLegalRowsWithFallback(
      allRows,
      q,
      row => rowDafaMap.get(row),
      { allowAnusuchiOnDottedNumber: true }
    );
    scored.sort((a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0));
    return scored.slice(0, maxItems).map(({ row }) => {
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
  };

  const crossCheckGroups = useMemo(() => {
    const q = submittedCrossQuery.trim();
    if (!q || allRows.length === 0) return [];
    const { scored } = searchLegalRowsWithFallback(
      allRows,
      q,
      row => rowDafaMap.get(row),
      { allowAnusuchiOnDottedNumber: true }
    );
    scored.sort((a, b) => b.score - a.score || (a.row.order_index || 0) - (b.row.order_index || 0));

    const groups = new Map<
      string,
      {
        folderName: string;
        items: Array<{ row: LegalRow; summary?: string }>;
      }
    >();

    for (const { row } of scored.slice(0, 40)) {
      const fName = row.folder_name || 'अन्य कानुनी दस्तावेज';
      if (!groups.has(fName)) {
        groups.set(fName, { folderName: fName, items: [] });
      }
      const grp = groups.get(fName)!;
      if (grp.items.length < 5) {
        grp.items.push({
          row,
          summary: buildRowSummarySearchText(rowDafaMap.get(row)),
        });
      }
    }
    return Array.from(groups.values());
  }, [submittedCrossQuery, allRows, rowDafaMap]);

  const handleSpeakText = async (tag: string, textToRead: string) => {
    if (speakingTag === tag) {
      speakCancelRef.current = true;
      stopNarrator();
      setSpeakingTag(null);
      return;
    }

    speakCancelRef.current = false;
    setSpeakingTag(tag);
    await narrateNepaliDocumentaryText({
      text: textToRead,
      language: 'ne',
      userApiKey: userApiKey || undefined,
      
      onStatus: st => {
        if (st === 'idle' && !speakCancelRef.current) {
          setSpeakingTag(null);
        }
      },
      onError: () => {
        if (!speakCancelRef.current) setSpeakingTag(null);
      },
      isCancelled: () => speakCancelRef.current,
    });
  };

  const handleRunAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUseGeminiAi) {
      setShowKeyBox(true);
      setAnalyzeError('कागजात र फोटो AI विश्लेषण गर्न पहिले माथि आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।');
      return;
    }
    if (!selectedFile && !pastedDocText.trim()) {
      setAnalyzeError('कृपया PDF, फोटो/स्क्यान वा कानुनी पाठ छान्नुहोस्/पेस्ट गर्नुहोस्।');
      return;
    }

    setAnalyzing(true);
    setAnalyzeError('');
    try {
      let fileBase64: string | undefined;
      let fileName = 'pasted-legal-text.txt';
      let mimeType = 'text/plain';

      if (selectedFile) {
        fileName = selectedFile.name;
        mimeType = selectedFile.type || (fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
        if (mimeType === 'text/plain' || fileName.toLowerCase().endsWith('.txt')) {
          const textContent = await selectedFile.text();
          if (!pastedDocText.trim()) {
            setPastedDocText(textContent);
          }
          fileBase64 = undefined;
        } else {
          fileBase64 = await fileToBase64(selectedFile);
        }
      }

      const candidateSeed = [analyzerQuestion, selectedFile?.name || '', pastedDocText.slice(0, 500)]
        .filter(Boolean)
        .join(' ');
      const candidates = buildPortalCandidates(candidateSeed || 'भूमि मालपोत जग्गा पुर्जा', 14);
      const authHeaders = await getFirebaseAuthHeaders();

      const { ok, data } = await safeFetchJson('/api/gemini/analyze-document', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          fileName,
          mimeType,
          fileBase64,
          pastedText: pastedDocText.trim() || undefined,
          question: analyzerQuestion.trim() || undefined,
          candidates,
          userApiKey: userApiKey || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
        }),
      });

      if (!ok || !data?.success || !data?.result) {
        setAnalyzeError(data?.error || 'कागजात विश्लेषण गर्न सकिएन।');
        return;
      }
      setAnalysisResult(data.result as DocumentAnalysisResult);
    } catch (err: any) {
      setAnalyzeError(err?.message || 'फाइल विश्लेषण गर्दा त्रुटि भयो।');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleGenerateReport = async (e?: React.FormEvent, overrideTopic?: string, overrideNotes?: string) => {
    if (e) e.preventDefault();
    if (!canUseGeminiAi) {
      setShowKeyBox(true);
      setReportError('AI बाट रिपोर्ट तयार गर्न पहिले माथि आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।');
      return;
    }
    const topicVal = (overrideTopic ?? reportTopic).trim();
    const notesVal = (overrideNotes ?? factsOrNotes).trim();
    if (!topicVal) {
      setReportError('कृपया रिपोर्ट तयार गर्ने विषय वा कानुनी समस्या लेख्नुहोस्।');
      return;
    }

    setGeneratingReport(true);
    setReportError('');
    try {
      const candidates = buildPortalCandidates(`${topicVal} ${notesVal.slice(0, 300)}`, 14);
      const authHeaders = await getFirebaseAuthHeaders();

      const { ok, data } = await safeFetchJson('/api/gemini/generate-report', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          topic: topicVal,
          templateType,
          officeOrAuthority: officeAuthority.trim(),
          factsOrNotes: notesVal || undefined,
          useGoogleSearch,
          candidates,
          userApiKey: userApiKey || undefined,
          preferredModel: verifiedMeta.model,
          preferredVertexai: verifiedMeta.vertexai,
        }),
      });

      if (!ok || !data?.success || !data?.report) {
        setReportError(data?.error || 'रिपोर्ट तयार गर्न सकिएन।');
        return;
      }

      const newReport: GeneratedReportResult = {
        ...(data.report as GeneratedReportResult),
        id: `rep_${Date.now()}`,
        createdAtIso: new Date().toISOString(),
      };
      setReportResult(newReport);
      const nextSaved = [newReport, ...savedReports.filter(r => r.reportTitle !== newReport.reportTitle)].slice(0, 12);
      setSavedReports(nextSaved);
      saveReportsToStorage(nextSaved);
    } catch (err: any) {
      setReportError(err?.message || 'रिपोर्ट तयार गर्दा त्रुटि भयो।');
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleDownloadWordDoc = (rep: GeneratedReportResult) => {
    const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="ne">
<head><meta charset="utf-8"><title>${escapeHtml(rep.reportTitle)}</title>
<style>
  body { font-family: 'Noto Sans Devanagari', 'Mangal', sans-serif; line-height: 1.65; color: #111; margin: 28px; }
  h1 { font-size: 18pt; color: #0f172a; border-bottom: 2px solid #1e293b; padding-bottom: 6px; }
  h2 { font-size: 13pt; color: #1e3a8a; margin-top: 16px; }
  .meta { font-size: 10.5pt; color: #475569; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; font-size: 10.5pt; }
  th { background: #f1f5f9; }
</style>
</head>
<body>
  <h1>${escapeHtml(rep.reportTitle)}</h1>
  <div class="meta">${escapeHtml(rep.referenceHeader)}</div>
  <h2>१. कार्यकारी सारांश</h2>
  <p>${escapeHtml(rep.executiveSummary).replace(/\n/g, '<br/>')}</p>
  ${
    rep.legalBasisList.length > 0
      ? `<h2>२. लागु हुने कानुनी आधार तथा दफाहरू</h2>
         <table><thead><tr><th>ऐन / नियम / दस्तावेज</th><th>दफा / धारा</th><th>कानुनी प्रभाव / कारण</th></tr></thead><tbody>
         ${rep.legalBasisList
           .map(
             l =>
               `<tr><td>${escapeHtml(l.lawName)}${l.portalPage ? ` (पृ. ${escapeHtml(l.portalPage)})` : ''}</td><td>${escapeHtml(l.sectionRef)}</td><td>${escapeHtml(l.reasonNepali)}</td></tr>`
           )
           .join('')}
         </tbody></table>`
      : ''
  }
  ${rep.detailedSections
    .map(
      (s, i) =>
        `<h2>${toDeva(i + 3)}. ${escapeHtml(s.heading)}</h2><p>${escapeHtml(s.body).replace(/\n/g, '<br/>')}</p>`
    )
    .join('')}
  ${
    rep.checklistOrConditions.length > 0
      ? `<h2>आवश्यक कागजात तथा जाँचबुझ बुँदाहरू</h2><ul>${rep.checklistOrConditions
          .map(c => `<li>☐ ${escapeHtml(c)}</li>`)
          .join('')}</ul>`
      : ''
  }
  <h2>निष्कर्ष तथा सिफारिस / आदेश</h2>
  <p>${escapeHtml(rep.conclusionAndRecommendation).replace(/\n/g, '<br/>')}</p>
</body></html>`;

    const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${rep.reportTitle.slice(0, 48).replace(/[/\\?%*:|"<>]/g, '_')}.doc`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadMarkdown = (rep: GeneratedReportResult) => {
    const blob = new Blob([rep.fullFormattedMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${rep.reportTitle.slice(0, 48).replace(/[/\\?%*:|"<>]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyReport = async (rep: GeneratedReportResult) => {
    try {
      await navigator.clipboard.writeText(rep.fullFormattedMarkdown);
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-1.5 sm:p-4 overflow-hidden"
      onClick={onClose}
    >
      <FontSizeScope
        windowId="legal-report-analyzer-modal"
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-6xl h-[94dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="bg-slate-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0 border-b border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-amber-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold truncate">
                AI कानुनी विश्लेषक र रिपोर्ट केन्द्र
              </h2>
              <p className="text-[11px] text-slate-300 truncate">
                {canUseGeminiAi
                  ? `${isAdminOrOwner ? 'Owner AI मोड' : `व्यक्तिगत Key (${keyHint || 'सक्रिय'})`} · फाइल जाँच, दफा पहिचान, पठन र रिपोर्ट निर्माण`
                  : 'क्रस-चेक निःशुल्क चल्छ · AI विश्लेषण / बाह्य इन्टरनेटका लागि व्यक्तिगत Gemini Key राख्नुहोस्'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isAdminOrOwner && (
              <button
                type="button"
                onClick={() => {
                  setKeyMsg(null);
                  setShowKeyBox(v => !v);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{hasPersonalKey ? 'मेरो Key' : 'Gemini Key राख्नुहोस्'}</span>
              </button>
            )}
            <VoiceSpeedLockControls variant="dark" compact />
            <FontSizeControls variant="dark" className="hidden sm:inline-flex" />
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              title="बन्द गर्नुहोस्"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Inline Personal Gemini API Key Bar */}
        {!isAdminOrOwner && (showKeyBox || (useGoogleSearch && !hasPersonalKey)) && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-4 py-2.5 space-y-1.5 text-xs shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-emerald-950">
                <KeyRound className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>AI फाइल विश्लेषण, रिपोर्ट र बाह्य इन्टरनेट खोजका लागि आफ्नै Gemini API Key राख्नुहोस्</span>
              </span>
              <div className="flex items-center gap-2">
                <a
                  href="https://aistudio.google.com/api-keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-indigo-700 hover:underline text-[11px]"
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
                      setAnalyzeError('');
                      setReportError('');
                      setShowKeyBox(false);
                    } else {
                      setKeyMsg({ type: 'err', text: res.message });
                    }
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-xs cursor-pointer shrink-0"
                >
                  {keyStatus === 'checking' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>सेभ र सक्रिय</span>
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
                    <span>हटाऊ</span>
                  </button>
                )}
              </div>
            </div>
            {keyMsg && (
              <div className={`text-[11px] font-semibold ${keyMsg.type === 'ok' ? 'text-emerald-800' : 'text-rose-700'}`}>
                {keyMsg.text}
              </div>
            )}
          </div>
        )}

        {/* Clean 3-Tab Switcher */}
        <div className="bg-slate-100 border-b border-slate-200 px-3 py-2 flex flex-wrap gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('analyze')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'analyze'
                ? 'bg-indigo-600 text-white shadow-2xs'
                : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <FileSearch className="w-3.5 h-3.5" />
            <span>१. फाइल / कागजात विश्लेषण (PDF·फोटो·पाठ)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('report')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'report'
                ? 'bg-emerald-700 text-white shadow-2xs'
                : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>२. दफावार कानुनी रिपोर्ट र टिप्पणी तयार</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('crosscheck')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'crosscheck'
                ? 'bg-amber-600 text-white shadow-2xs'
                : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            <span>३. बहु-ऐन क्रस-चेक (ऐन–अध्यादेश–नियमावली)</span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 bg-slate-50 space-y-4">
          {/* TAB 1: ANALYZE DOCS & FILES */}
          {activeTab === 'analyze' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <form
                onSubmit={handleRunAnalyze}
                className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-4 space-y-3 self-start"
              >
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    फाइल वा फोटोबाट लागु हुने कानुन/दफा पत्ता लगाउनुहोस्
                  </h3>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    लालपुर्जा, निवेदन, नागरिकता, मालपोत रसिद वा कुनै PDF/फोटो अपलोड गर्नुहोस् वा पाठ पेस्ट गर्नुहोस्।
                  </p>
                </div>

                {/* File Drop / Picker */}
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-indigo-300 hover:border-indigo-500 rounded-xl bg-indigo-50/40 p-4 text-center cursor-pointer transition-colors"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf,image/*,.txt"
                    className="hidden"
                    onChange={e => {
                      const f = e.target.files?.[0] || null;
                      setSelectedFile(f);
                      setAnalyzeError('');
                    }}
                  />
                  {selectedFile ? (
                    <div className="flex items-center justify-between gap-2 text-left">
                      <div className="flex items-center gap-2 min-w-0">
                        {selectedFile.type.startsWith('image/') ? (
                          <ImageIcon className="w-5 h-5 text-indigo-600 shrink-0" />
                        ) : (
                          <FileText className="w-5 h-5 text-rose-600 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 truncate">
                            {selectedFile.name}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {(selectedFile.size / 1024).toFixed(0)} KB · परिवर्तन गर्न क्लिक गर्नुहोस्
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={ev => {
                          ev.stopPropagation();
                          setSelectedFile(null);
                        }}
                        className="p-1 rounded hover:bg-rose-100 text-rose-600 cursor-pointer"
                        title="फाइल हटाउनुहोस्"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <Upload className="w-6 h-6 text-indigo-600 mx-auto" />
                      <div className="text-xs font-bold text-indigo-900">
                        PDF, फोटो (JPG/PNG) वा TXT फाइल छान्नुहोस्
                      </div>
                      <div className="text-[10px] text-slate-500">
                        प्रीती (Preeti) फन्ट PDF, स्क्यान कागजात र फोटो सिधै पढ्न सक्छ
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    अथवा कागजातको व्यहोरा / पाठ यहाँ पेस्ट गर्नुहोस् (ऐच्छिक)
                  </label>
                  <textarea
                    rows={4}
                    value={pastedDocText}
                    onChange={e => setPastedDocText(e.target.value)}
                    placeholder="जस्तै: निवेदनको व्यहोरा, जग्गाको विवरण, ठेक्का वा विवादको पाठ..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    के पत्ता लगाउन चाहनुहुन्छ? (विशेष प्रश्न)
                  </label>
                  <input
                    type="text"
                    value={analyzerQuestion}
                    onChange={e => setAnalyzerQuestion(e.target.value)}
                    placeholder="उदा: यसमा कुन ऐन/दफा लागु हुन्छ र कुन कागजात पुगेन?"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                {analyzeError && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{analyzeError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={analyzing || (!selectedFile && !pastedDocText.trim())}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-300 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
                >
                  {analyzing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>कागजात र दफा विश्लेषण हुँदैछ...</span>
                    </>
                  ) : (
                    <>
                      <FileSearch className="w-4 h-4" />
                      <span>कागजात जाँच र कानुन पत्ता लगाऊ</span>
                    </>
                  )}
                </button>
              </form>

              {/* Analysis Output Pane */}
              <div className="lg:col-span-7 space-y-3">
                {!analysisResult && !analyzing && (
                  <div className="bg-white rounded-xl border border-slate-200 p-6 text-center space-y-2 text-slate-600">
                    <FileSearch className="w-8 h-8 text-indigo-400 mx-auto" />
                    <div className="text-sm font-bold text-slate-800">
                      विश्लेषण नतिजा यहाँ देखिनेछ
                    </div>
                    <p className="text-xs max-w-md mx-auto leading-relaxed">
                      कुनै पनि PDF, लालपुर्जा/निवेदनको फोटो वा पाठ दिएपछि यसले लागु हुने नेपाल कानुन, सटीक पोर्टल PDF पृष्ठ, र कमीकमजोरी सूची निकाल्छ।
                    </p>
                  </div>
                )}

                {analysisResult && (
                  <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <div>
                        <span className="inline-block px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold">
                          {analysisResult.documentTypeNepali}
                        </span>
                        <div className="text-[10px] text-slate-500 mt-1 font-mono">
                          {analysisResult.modelUsed} · {analysisResult.inputMethod}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleSpeakText(
                              'analyze',
                              [
                                analysisResult.documentTypeNepali,
                                analysisResult.extractedSummaryNepali,
                                ...analysisResult.matchedLaws.map(
                                  l => `${l.lawName}, ${l.sectionRef}: ${l.reasonNepali}`
                                ),
                              ].join('। ')
                            )
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                            speakingTag === 'analyze'
                              ? 'bg-rose-600 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          }`}
                        >
                          {speakingTag === 'analyze' ? (
                            <>
                              <Square className="w-3 h-3 fill-current" />
                              <span>रोक्नुहोस्</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5" />
                              <span>पढेर सुनाऊ</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const notes = [
                              `दस्तावेज प्रकार: ${analysisResult.documentTypeNepali}`,
                              `सारांश: ${analysisResult.extractedSummaryNepali}`,
                              analysisResult.missingDocsOrRisks.length > 0
                                ? `जोखिम/कमजोरी: ${analysisResult.missingDocsOrRisks.join('; ')}`
                                : '',
                            ]
                              .filter(Boolean)
                              .join('\n');
                            setReportTopic(
                              `${analysisResult.documentTypeNepali} सम्बन्धी दफावार कानुनी राय`
                            );
                            setFactsOrNotes(notes);
                            setActiveTab('report');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                        >
                          <ClipboardList className="w-3.5 h-3.5 text-amber-300" />
                          <span>यसैमा रिपोर्ट बनाऊ</span>
                        </button>
                      </div>
                    </div>

                    {analysisResult.warnings?.length > 0 && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900">
                        {analysisResult.warnings.join(' · ')}
                      </div>
                    )}

                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-800 leading-relaxed whitespace-pre-line">
                      <div className="font-bold text-slate-900 mb-1">कागजातको सारांश:</div>
                      {analysisResult.extractedSummaryNepali}
                    </div>

                    <div className="space-y-2">
                      <h4 className="text-xs font-extrabold text-slate-900">
                        लागु हुने नेपाल कानुन तथा दफाहरू ({toDeva(analysisResult.matchedLaws.length)})
                      </h4>
                      {analysisResult.matchedLaws.map((law, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-indigo-200 bg-indigo-50/35 p-3 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-xs font-extrabold text-indigo-950">
                              {toDeva(idx + 1)}. {law.lawName} —{' '}
                              <span className="text-rose-700">{law.sectionRef}</span>
                            </div>
                            {law.portalPdfPath && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenPdf(
                                    law.portalPdfPath!,
                                    law.portalPage || '1',
                                    law.sectionRef
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                <span>PDF पृ. {law.portalPage || '१'} खोल्नुहोस्</span>
                              </button>
                            )}
                          </div>
                          <p className="text-xs text-slate-700 leading-relaxed">
                            {law.reasonNepali}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-1.5">
                        <div className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                          <span>कमजोरी / थप आवश्यक कागजात</span>
                        </div>
                        <ul className="list-disc pl-4 space-y-1 text-[11px] text-amber-950">
                          {analysisResult.missingDocsOrRisks.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-1.5">
                        <div className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                          <span>आगामी कानुनी कदम</span>
                        </div>
                        <ul className="list-disc pl-4 space-y-1 text-[11px] text-emerald-950">
                          {analysisResult.recommendedNextSteps.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: REPORT GENERATOR */}
          {activeTab === 'report' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 space-y-3">
                <form
                  onSubmit={e => void handleGenerateReport(e)}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
                >
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      दफावार कानुनी रिपोर्ट र टिप्पणी निर्माणकर्ता
                    </h3>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      पोर्टलका प्रमाणित ऐन/दफा मिलाएर आधिकारिक नेपाली प्रतिवेदन वा कार्यालय टिप्पणी तयार गर्नुहोस्।
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      रिपोर्टको विषय वा कानुनी समस्या *
                    </label>
                    <input
                      type="text"
                      value={reportTopic}
                      onChange={e => setReportTopic(e.target.value)}
                      placeholder="जस्तै: अव्यवस्थित बसोबासी दस्तुर छुट र पुर्जा वितरण"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {TOPIC_PRESETS.map(p => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setReportTopic(p)}
                          className="text-[10px] px-2 py-0.5 rounded bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 border border-slate-200 cursor-pointer text-left"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      रिपोर्टको ढाँचा (Template)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {REPORT_TEMPLATES.map(tpl => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setTemplateType(tpl.id)}
                          className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                            templateType === tpl.id
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                              : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="text-[11px] font-bold">{tpl.title}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">
                            {tpl.subtitle}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      निकाय / कार्यालयको नाम
                    </label>
                    <input
                      type="text"
                      value={officeAuthority}
                      onChange={e => setOfficeAuthority(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      तथ्य विवरण / कित्ता / विशेष बुँदा (ऐच्छिक)
                    </label>
                    <textarea
                      rows={3}
                      value={factsOrNotes}
                      onChange={e => setFactsOrNotes(e.target.value)}
                      placeholder="जग्गाको क्षेत्रफल, निवेदन मिति, विवादको विवरण वा विशेष दफा उल्लेख गर्नुहोस्..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useGoogleSearch}
                      onChange={e => {
                        const checked = e.target.checked;
                        setUseGoogleSearch(checked);
                        if (checked && !canUseGeminiAi) {
                          setShowKeyBox(true);
                          setKeyMsg({
                            type: 'err',
                            text: 'बाह्य इन्टरनेट स्रोत सहित रिपोर्ट तयार गर्न कृपया आफ्नो व्यक्तिगत Gemini API Key राख्नुहोस्।',
                          });
                        }
                      }}
                      className="rounded text-emerald-600"
                    />
                    <Globe className="w-3.5 h-3.5 text-emerald-700" />
                    <span>बाह्य इन्टरनेट स्रोत समेत जोड्नुहोस्</span>
                  </label>

                  {reportError && (
                    <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                      {reportError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={generatingReport || !reportTopic.trim()}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-300 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
                  >
                    {generatingReport ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>दफावार रिपोर्ट तयार हुँदैछ...</span>
                      </>
                    ) : (
                      <>
                        <ClipboardList className="w-4 h-4" />
                        <span>आधिकारिक रिपोर्ट तयार गर</span>
                      </>
                    )}
                  </button>
                </form>

                {/* Saved Reports List */}
                {savedReports.length > 0 && (
                  <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800">
                        हालसालै तयार रिपोर्टहरू ({toDeva(savedReports.length)})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSavedReports([]);
                          saveReportsToStorage([]);
                        }}
                        className="text-[11px] text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>सबै हटाऊ</span>
                      </button>
                    </div>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {savedReports.map((sr, i) => (
                        <button
                          key={sr.id || i}
                          type="button"
                          onClick={() => setReportResult(sr)}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 text-xs flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800 truncate">
                            {sr.reportTitle}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Report Output Pane */}
              <div className="lg:col-span-7">
                {!reportResult && !generatingReport && (
                  <div className="bg-white rounded-xl border border-slate-200 p-6 text-center space-y-2 text-slate-600">
                    <ClipboardList className="w-8 h-8 text-emerald-500 mx-auto" />
                    <div className="text-sm font-bold text-slate-800">
                      तयार गरिएको रिपोर्ट यहाँ देखिनेछ
                    </div>
                    <p className="text-xs max-w-md mx-auto leading-relaxed">
                      रिपोर्ट तयार भएपछि Word (.doc), Markdown (.md) डाउनलोड गर्न, Copy गर्न र नेपाली पुरुष डकुमेन्ट्री आवाजमा सुन्न सकिन्छ।
                    </p>
                  </div>
                )}

                {reportResult && (
                  <div className="bg-white rounded-xl border border-slate-300 shadow-sm overflow-hidden">
                    {/* Action Toolbar */}
                    <div className="bg-slate-100 border-b border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-600">
                        {reportResult.modelUsed}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleSpeakText(
                              'report',
                              [
                                reportResult.reportTitle,
                                reportResult.executiveSummary,
                                ...reportResult.detailedSections.map(s => `${s.heading}। ${s.body}`),
                                reportResult.conclusionAndRecommendation,
                              ].join('। ')
                            )
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                            speakingTag === 'report'
                              ? 'bg-rose-600 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          }`}
                        >
                          {speakingTag === 'report' ? (
                            <>
                              <Square className="w-3 h-3 fill-current" />
                              <span>रोक्नुहोस्</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5" />
                              <span>रिपोर्ट सुनाऊ</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopyReport(reportResult)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-bold cursor-pointer"
                        >
                          {copiedReport ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span>कपी भयो</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>कपी</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDownloadWordDoc(reportResult)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Word (.doc)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDownloadMarkdown(reportResult)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>.md</span>
                        </button>
                      </div>
                    </div>

                    {/* Printable Formal Document Body */}
                    <div className="p-4 sm:p-6 space-y-4 text-slate-900">
                      {reportResult.warnings?.length > 0 && (
                        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900">
                          {reportResult.warnings.join(' · ')}
                        </div>
                      )}

                      <div className="border-b-2 border-slate-800 pb-3">
                        <div className="text-[11px] font-bold text-indigo-700 uppercase">
                          {reportResult.referenceHeader}
                        </div>
                        <h3 className="text-base sm:text-lg font-extrabold text-slate-950 mt-0.5">
                          {reportResult.reportTitle}
                        </h3>
                      </div>

                      <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 space-y-1">
                        <div className="text-xs font-extrabold text-slate-900">१. कार्यकारी सारांश</div>
                        <p className="text-xs sm:text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                          {reportResult.executiveSummary}
                        </p>
                      </div>

                      {reportResult.legalBasisList.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-extrabold text-slate-900">
                            २. लागु हुने कानुनी आधार तथा दफाहरू
                          </div>
                          <div className="space-y-1.5">
                            {reportResult.legalBasisList.map((law, i) => (
                              <div
                                key={i}
                                className="rounded-lg border border-slate-200 bg-white p-2.5 flex flex-col gap-1"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-xs font-bold text-indigo-950">
                                    • {law.lawName} ({law.sectionRef})
                                  </span>
                                  {law.portalPdfPath && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenPdf(
                                          law.portalPdfPath!,
                                          law.portalPage || '1',
                                          law.sectionRef
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-bold cursor-pointer"
                                    >
                                      <Eye className="w-3 h-3" />
                                      <span>पृ. {law.portalPage || '१'} PDF</span>
                                    </button>
                                  )}
                                </div>
                                <p className="text-xs text-slate-700 leading-relaxed">
                                  {law.reasonNepali}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {reportResult.detailedSections.map((sec, idx) => (
                        <div key={idx} className="space-y-1">
                          <h4 className="text-xs sm:text-sm font-extrabold text-slate-900">
                            {toDeva(idx + 3)}. {sec.heading}
                          </h4>
                          <p className="text-xs sm:text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                            {sec.body}
                          </p>
                        </div>
                      ))}

                      {reportResult.checklistOrConditions.length > 0 && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 space-y-1.5">
                          <div className="text-xs font-extrabold text-amber-950">
                            आवश्यक कागजात, शर्त तथा जाँचबुझ बुँदाहरू
                          </div>
                          <ul className="space-y-1 text-xs text-slate-800">
                            {reportResult.checklistOrConditions.map((item, idx) => (
                              <li key={idx} className="flex items-start gap-2">
                                <span className="font-bold text-amber-700">☐</span>
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="rounded-lg border border-emerald-300 bg-emerald-50/50 p-3.5 space-y-1">
                        <div className="text-xs font-extrabold text-emerald-950">
                          निष्कर्ष तथा सिफारिस / आदेश
                        </div>
                        <p className="text-xs sm:text-sm text-slate-900 leading-relaxed whitespace-pre-line font-medium">
                          {reportResult.conclusionAndRecommendation}
                        </p>
                      </div>

                      {reportResult.groundingSources?.length > 0 && (
                        <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-bold text-slate-700">वेब स्रोत:</span>
                          {reportResult.groundingSources.map((src, idx) => (
                            <a
                              key={idx}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-emerald-50 text-[11px] text-emerald-900 border border-slate-200"
                            >
                              <span className="truncate max-w-[200px]">{src.title}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: MULTI-LAW CROSS-CHECK */}
          {activeTab === 'crosscheck' && (
            <div className="space-y-3">
              <form
                onSubmit={e => {
                  e.preventDefault();
                  setSubmittedCrossQuery(crossQuery.trim());
                }}
                className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-col sm:flex-row gap-2"
              >
                <input
                  type="text"
                  value={crossQuery}
                  onChange={e => setCrossQuery(e.target.value)}
                  placeholder="कुन विषय वा दफा सबै फोल्डरमा तुलना गर्ने? (जस्तै: सुकुम्बासी, मोही, हदबन्दी, तायल)"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-amber-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  सबै ऐनमा क्रस-चेक गर
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const topic = `${submittedCrossQuery || crossQuery} — ऐन, अध्यादेश र नियमावली तुलना`;
                    setReportTopic(topic);
                    setTemplateType('comparative_report');
                    setActiveTab('report');
                  }}
                  className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0 inline-flex items-center gap-1.5"
                >
                  <ClipboardList className="w-3.5 h-3.5 text-amber-300" />
                  <span>तुलनात्मक रिपोर्ट बनाऊ</span>
                </button>
              </form>

              {crossCheckGroups.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-600">
                  "{submittedCrossQuery}" विषयमा मिल्दा प्रावधानहरू फेला परेनन्। अर्को शब्द राखी खोज्नुहोस्।
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {crossCheckGroups.map(grp => (
                    <div
                      key={grp.folderName}
                      className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-2.5"
                    >
                      <div className="text-xs font-extrabold text-amber-900 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg">
                        {grp.folderName} ({toDeva(grp.items.length)})
                      </div>
                      <div className="space-y-2">
                        {grp.items.map(({ row, summary }, idx) => {
                          const isAnu = isAnusuchiRow(row);
                          const secId = isAnu
                            ? formatAnusuchiIdOnly(row.anusuchi_id)
                            : `${row.type || 'दफा'} ${getDisplaySectionId(row)}`.trim();
                          const secTitle = isAnu
                            ? formatAnusuchiTitleClean(row.anusuchi_title)
                            : getDisplaySectionTitle(row);
                          const pg = getDisplaySectionPage(row) || '1';
                          return (
                            <div
                              key={`${row.pdf_path}_${secId}_${idx}`}
                              className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-1"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="text-[11px] font-bold text-slate-900 truncate">
                                    {row.pdf_name}
                                  </div>
                                  <div className="text-xs font-extrabold text-indigo-900">
                                    {secId} {secTitle ? `— ${secTitle}` : ''}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenPdf(
                                      row.pdf_path,
                                      String(pg),
                                      [secId, secTitle].filter(Boolean).join(' ')
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-bold shrink-0 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>पृ. {toDeva(pg)}</span>
                                </button>
                              </div>
                              {summary && (
                                <p className="text-[11px] text-slate-700 line-clamp-3 leading-relaxed">
                                  {summary}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </FontSizeScope>
    </div>
  );
};
