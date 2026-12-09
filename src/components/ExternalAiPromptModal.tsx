import React, { useState, useMemo } from 'react';
import {
  X,
  Sparkles,
  Copy,
  Check,
  ExternalLink,
  Upload,
  CheckCircle2,
  AlertCircle,
  FileJson,
  GitCompare,
  FileText,
  RefreshCw,
  ListTree,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ApprovedRepoDocumentEntry,
  DafaSummaryItem,
  DocumentSummary,
  ExternalAiModalTarget,
  LegalRow,
  PdfSummaryResult,
  PdfUpdafaInventoryRecord,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { FontSizeScope } from '../context/FontSizeContext';
import { FontSizeControls } from './FontSizeControls';
import { safeFetchJson } from '../utils/safeFetchJson';
import { toDevaDigits } from '../utils/summaryCoverage';
import { canonicalPdfKey, isAnusuchiRow } from '../utils/urlUtils';
import {
  buildCanonicalSectionKey,
  buildDafaSummaryDocId,
  buildPdfSummaryDocId,
  normalizeSectionLookupKey,
} from '../utils/summaryDocIds';
import {
  hasCleanUpdafaSummary,
  isDirtyOrIncompleteDafaRecord,
  parseExternalAiJsonWithRecovery,
  sanitizeDafaSummaryItem,
  sanitizePdfSummaryResult,
} from '../utils/summarySanitizer';
import {
  saveDafaSummariesAcrossFoldersToTurso,
  savePdfSummaryAcrossFoldersToTurso,
} from '../services/tursoSummaryStore';
import {
  computeChunkPageRange,
  computeSectionRangeLabel,
  downloadPdfPageRangeSlice,
} from '../utils/pdfChunkHelper';

type PromptPreset = 'ten_col' | 'amendment_diff' | 'summary_ne' | 'subclause_summary';

interface ExternalAiPromptModalProps {
  isOpen: boolean;
  onClose: () => void;
  target: ExternalAiModalTarget | null;
  currentUser: User | null;
  documents?: DocumentSummary[];
  allRows?: LegalRow[];
  cachedDafaSummaries?: StoredDafaSummaryRecord[];
  updafaInventory?: PdfUpdafaInventoryRecord[];
  onRowsSaved: (
    pdfPath: string,
    rows: LegalRow[],
    updatedEntry?: ApprovedRepoDocumentEntry,
    savedDafas?: StoredDafaSummaryRecord[]
  ) => void;
  onDafasSaved?: (records: StoredDafaSummaryRecord[]) => void;
  onPdfSaved?: (records: StoredPdfSummaryRecord[]) => void;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

export const ExternalAiPromptModal: React.FC<ExternalAiPromptModalProps> = ({
  isOpen,
  onClose,
  target,
  currentUser,
  documents = [],
  allRows = [],
  cachedDafaSummaries = [],
  updafaInventory = [],
  onRowsSaved,
  onDafasSaved,
  onPdfSaved,
}) => {
  const [activeTab, setActiveTab] = useState<'prompt' | 'import_json'>('prompt');
  const [preset, setPreset] = useState<PromptPreset>(() =>
    /शब्दकोश|पुस्तक|डिक्सनरी|dictionary/i.test(target?.pdfName || '') ? 'summary_ne' : 'ten_col'
  );
  const [includeSubclauseSummaryInJson, setIncludeSubclauseSummaryInJson] = useState<boolean>(true);
  const [includePdfSummaryJsonFormat, setIncludePdfSummaryJsonFormat] = useState<boolean>(true);
  const [showAutoPromptInImportTab, setShowAutoPromptInImportTab] = useState<boolean>(false);
  const [copiedImportPrompt, setCopiedImportPrompt] = useState<boolean>(false);
  const [extraNote, setExtraNote] = useState('');
  const [copied, setCopied] = useState(false);

  const [jsonInput, setJsonInput] = useState('');
  const [importMode, setImportMode] = useState<'replace' | 'append'>('replace');
  const [savingRows, setSavingRows] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [chunkSize, setChunkSize] = useState<number>(50);
  const [chunkIndex, setChunkIndex] = useState<number>(0);
  const [slicingPdf, setSlicingPdf] = useState<boolean>(false);
  const [sliceFeedback, setSliceFeedback] = useState<string>('');

  const targetCanonicalKey = useMemo(
    () => (target ? canonicalPdfKey(target.pdfName || target.pdfPath || '') : ''),
    [target]
  );

  const docRows = useMemo(() => {
    if (!target || allRows.length === 0) return [] as LegalRow[];
    const direct = target.pdfPath ? allRows.filter(r => r.pdf_path === target.pdfPath) : [];
    const list =
      direct.length > 0
        ? direct
        : targetCanonicalKey
        ? allRows.filter(r => canonicalPdfKey(r.pdf_name || r.pdf_path) === targetCanonicalKey)
        : [];
    return [...list].sort(
      (a, b) =>
        (a.order_index ?? Number.MAX_SAFE_INTEGER) - (b.order_index ?? Number.MAX_SAFE_INTEGER)
    );
  }, [target, allRows, targetCanonicalKey]);

  const docInventory = useMemo(() => {
    if (!targetCanonicalKey || updafaInventory.length === 0) return undefined;
    return updafaInventory.find(
      inv => (inv.docKey || canonicalPdfKey(inv.pdfName || inv.pdfPath)) === targetCanonicalKey
    );
  }, [targetCanonicalKey, updafaInventory]);

  const dafaMapById = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    for (const d of cachedDafaSummaries) {
      map.set(d.docId, d);
    }
    return map;
  }, [cachedDafaSummaries]);

  const dafaMapByCanon = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    for (const d of cachedDafaSummaries) {
      if (isDirtyOrIncompleteDafaRecord(d) && !hasCleanUpdafaSummary(d)) continue;
      const k = `${canonicalPdfKey(d.pdfName || d.pdfPath)}||${(d.sectionId || '').trim()}||${(d.anusuchiId || '').trim()}||${(d.titlePage || '').trim()}`;
      const prev = map.get(k);
      if (!prev || (!hasCleanUpdafaSummary(prev) && hasCleanUpdafaSummary(d))) {
        map.set(k, d);
      }
    }
    return map;
  }, [cachedDafaSummaries]);

  const docSummaryStats = useMemo(() => {
    let cleanDafas = 0;
    let cleanUpdafas = 0;
    const pendingUpdafaRows: LegalRow[] = [];
    for (const row of docRows) {
      const docId = buildDafaSummaryDocId(row);
      const canonKey = `${canonicalPdfKey(row.pdf_name || row.pdf_path)}||${(row.section_id || '').trim()}||${(row.anusuchi_id || '').trim()}||${(row.title_page || '').trim()}`;
      const rec = dafaMapById.get(docId) || dafaMapByCanon.get(canonKey);
      if (rec && !isDirtyOrIncompleteDafaRecord(rec)) cleanDafas++;
      if (rec && hasCleanUpdafaSummary(rec)) {
        cleanUpdafas++;
      } else {
        pendingUpdafaRows.push(row);
      }
    }
    return {
      totalRows: docRows.length,
      cleanDafas,
      cleanUpdafas,
      pendingUpdafas: Math.max(0, docRows.length - cleanUpdafas),
      pendingUpdafaRows,
      detectedUpdafas: docInventory?.totalDetectedUpdafas || 0,
    };
  }, [docRows, dafaMapById, dafaMapByCanon, docInventory]);

  const activePoolRows = useMemo(() => {
    if (docRows.length === 0) return [] as LegalRow[];
    return docSummaryStats.pendingUpdafaRows.length > 0
      ? docSummaryStats.pendingUpdafaRows
      : docRows;
  }, [docRows, docSummaryStats.pendingUpdafaRows]);

  const promptChunks = useMemo(() => {
    const size = Math.max(5, chunkSize);
    if (activePoolRows.length <= size) return [];
    const list: Array<{
      index: number;
      label: string;
      pageRangeLabel: string;
      minPage: number | null;
      maxPage: number | null;
    }> = [];
    for (let i = 0; i < activePoolRows.length; i += size) {
      const slice = activePoolRows.slice(i, i + size);
      const secRange = computeSectionRangeLabel(slice);
      const pgRange = computeChunkPageRange(slice);
      const idx = Math.floor(i / size);
      const numRange = `${toDevaDigits(i + 1)}–${toDevaDigits(Math.min(activePoolRows.length, i + size))}`;
      const shortRange = secRange || numRange;
      const pgSuffix = pgRange.label ? ` · ${pgRange.label}` : '';
      list.push({
        index: idx,
        label: `भाग ${toDevaDigits(idx + 1)}: ${shortRange}${pgSuffix}`,
        pageRangeLabel: pgRange.label,
        minPage: pgRange.minPage,
        maxPage: pgRange.maxPage,
      });
    }
    return list;
  }, [activePoolRows, chunkSize]);

  const effectiveChunkIndex = useMemo(() => {
    if (promptChunks.length === 0 || chunkIndex < 0) return -1;
    return Math.min(chunkIndex, promptChunks.length - 1);
  }, [promptChunks.length, chunkIndex]);

  const chunkedTargetRows = useMemo(() => {
    if (effectiveChunkIndex < 0 || promptChunks.length === 0) return activePoolRows;
    const size = Math.max(5, chunkSize);
    const start = effectiveChunkIndex * size;
    return activePoolRows.slice(start, start + size);
  }, [activePoolRows, effectiveChunkIndex, promptChunks.length, chunkSize]);

  const activeChunkMeta = useMemo(() => {
    if (effectiveChunkIndex < 0) return null;
    return promptChunks[effectiveChunkIndex] || null;
  }, [promptChunks, effectiveChunkIndex]);

  const activeChunkPageRange = useMemo(
    () => computeChunkPageRange(chunkedTargetRows),
    [chunkedTargetRows]
  );

  const buildSectionHintBlock = (rowsToList: LegalRow[], subclauseNoun: string) => {
    if (rowsToList.length === 0) return '';
    const lines = rowsToList.map(r => {
      const docId = buildDafaSummaryDocId(r);
      const idLbl = (r.anusuchi_id || r.section_id || '-').trim();
      const pg = (r.title_page || r.anusuchi_print_page || '-').trim();
      const rawTitle = (r.title_name || r.anusuchi_title || '').replace(/\s+/g, ' ').trim();
      const title = rawTitle.length > 50 ? `${rawTitle.slice(0, 47)}...` : rawTitle;
      const secKey = buildCanonicalSectionKey(r);
      const invEntry = docInventory?.perSectionCounts?.[secKey];
      const countTag = isAnusuchiRow(r)
        ? 'अनुसूची (१)'
        : invEntry && invEntry.updafaCount > 0
        ? `${subclauseNoun} ${toDevaDigits(invEntry.updafaCount)} [${invEntry.labels.join(',')}]`
        : invEntry?.source === 'single-clause'
        ? `एकल (० ${subclauseNoun})`
        : `PDF बाट ${subclauseNoun} (१)(२)... यकिन`;
      return `${docId} | ${idLbl} | पृ.${pg} | ${countTag} | ${title}`;
    });
    return `\n\nलक्षित रेकर्ड सूची (${toDevaDigits(rowsToList.length)} वटा — docId | पहिचान | पृष्ठ | ${subclauseNoun} संख्या | शीर्षक):\n${lines.join('\n')}`;
  };

  const buildJsonWithSubclausePrompt = (
    docLabel: string,
    folderLine: string,
    sourceLine: string,
    extraLine: string,
    withSummaries: boolean
  ) => {
    const isConstitution = /संविधान|संबिधान/i.test(docLabel);
    const isRule = /नियम|नियमावली/i.test(docLabel);
    const sectionNoun = isConstitution ? 'धारा' : isRule ? 'नियम' : 'दफा';
    const subclauseNoun = isConstitution ? 'उपधारा' : isRule ? 'उपनियम' : 'उपदफा';

    const summaryFields = withSummaries
      ? `,
    "summary_ne": "यस ${sectionNoun}को मूल व्यवस्था र मुख्य निष्कर्षको सरल नेपाली सारांश",
    "updafa_summary": "यस ${sectionNoun}मा रहेका सबै ${subclauseNoun}हरूको बुँदागत समग्र सार (छुट्टै ${subclauseNoun} नभए 'यस ${sectionNoun}मा छुट्टै ${subclauseNoun} छैन — एकल प्रावधान।' लेख्नुहोस्)",
    "updafa_items": [
      {
        "label": "(१)",
        "title": "पहिलो ${subclauseNoun}को विषय",
        "summaryNepali": "पहिलो ${subclauseNoun}को स्पष्ट नेपाली सारांश (र भएमा खण्ड (क), (ख)... समेत)",
        "obligations": ["मुख्य दायित्व वा शर्त"]
      },
      {
        "label": "(२)",
        "title": "दोस्रो ${subclauseNoun} वा अपवाद",
        "summaryNepali": "दोस्रो ${subclauseNoun}, प्रक्रिया, परन्तुक वा स्पष्टीकरणको विवरण",
        "obligations": ["समयसीमा, शुल्क वा प्रक्रिया"]
      }
    ],
    "key_obligations": ["मुख्य दायित्व, समयसीमा वा दण्ड/सजाय"]`
      : '';
    const summaryRules = withSummaries
      ? `
४. प्रत्येक object को "summary_ne" मा ${sectionNoun}को मूल व्यवस्था, "updafa_summary" मा ${subclauseNoun}हरूको समग्र सार र "updafa_items" मा प्रत्येक **${subclauseNoun} (१), (२), (३)...** (तथा खण्ड (क), (ख)...) को छुट्टाछुट्टै नेपाली सारांश अनिवार्य समावेश गर्नुहोस्। केवल (१) मात्र लेखेर (२), (३)... नछोड्नुहोस्!
५. यदि कुनै ${sectionNoun}मा छुट्टै (१), (२)... ${subclauseNoun} छैन वा अनुसूची हो भने पनि खाली नराखी "updafa_summary": "यस ${sectionNoun}मा छुट्टै ${subclauseNoun} छैन — एकल प्रावधान।" र "updafa_items": [{"label": "मूल प्रावधान", "title": "एकल व्यवस्था", "summaryNepali": "यस प्रावधानको पूरा सार...", "obligations": [...]}] अनिवार्य राख्नुहोस्।
६. "key_obligations" मा मुख्य कर्तव्य, हदम्याद वा दण्ड/सजाय बुँदागत राख्नुहोस्।
७. Output केवल valid JSON Array (\`\`\`json ... \`\`\`) मा दिनुहोस् ताकि पोर्टल र Turso मा सिधै Import गर्न सकियोस्।`
      : `
४. Output केवल valid JSON Array (\`\`\`json ... \`\`\`) मा दिनुहोस् ताकि पोर्टलमा सिधै Import गर्न सकियोस्।`;

    const inventoryLine =
      docInventory && docInventory.totalDetectedUpdafas > 0
        ? `\nPDF स्क्यान (${subclauseNoun} गणना): कुल ${toDevaDigits(docInventory.totalDetectedUpdafas)} वास्तविक ${subclauseNoun} (${toDevaDigits(docInventory.sectionsWithUpdafas)} ${sectionNoun}मा) पत्ता लागेका छन्।`
        : '';
    const indexedHint =
      withSummaries && chunkedTargetRows.length > 0
        ? buildSectionHintBlock(chunkedTargetRows, subclauseNoun)
        : '';
    const chunkInfoLine = activeChunkMeta
      ? `\nचयनित खण्ड: ${activeChunkMeta.label} (बाँकी ${toDevaDigits(activePoolRows.length)} मध्ये यही ${toDevaDigits(chunkedTargetRows.length)} रेकर्ड मात्र)`
      : activeChunkPageRange.label
      ? `\nलक्षित PDF पृष्ठ दायरा: ${activeChunkPageRange.label}`
      : '';

    return `मलाई “${docLabel}” PDF दस्तावेजबाट ${chunkedTargetRows.length > 0 ? `निम्न ${toDevaDigits(chunkedTargetRows.length)} वटा` : 'सम्पूर्ण'} ${sectionNoun}/नियम र अनुसूचीहरूको विवरण शुद्ध नेपाली देवनागरी (Devanagari) मा निकाली निम्न JSON Array ढाँचामा मात्र उत्तर दिनुहोस् (कुनै अतिरिक्त व्याख्या नलेख्नुहोस्):

${folderLine}
${sourceLine}${inventoryLine}${chunkInfoLine}

महत्वपूर्ण निर्देशन: सूचीबद्ध **सबै** ${sectionNoun}/अनुसूची र प्रत्येकका **सबै ${subclauseNoun} (१), (२), (३)...** समावेश गर्नुहोस्। बीचमा "अर्को भाग बनाऊँ कि?" नभनी एउटै पूर्ण JSON दिनुहोस्।${indexedHint}

आवश्यक JSON कुञ्जीहरू (प्रत्येक ${sectionNoun} वा अनुसूचीको लागि १ object):
[
  {
    ${docRows.length > 0 ? `"docId": "सूचीमा दिइएको docId (नभए खाली)",\n    ` : ''}"section_id": "${sectionNoun} नम्बर (जस्तै: १., २., अनुसूचीमा खाली राख्नुहोस्)",
    "title_name": "${sectionNoun}को शीर्षक (नेपालीमा)",
    "title_page": "पुस्तक/PDF पृष्ठ संख्या (देवनागरी अंकमा, जस्तै: १)",
    "anusuchi_id": "अनुसूची भए मात्र जस्तै: अनुसूची-१, नत्र खाली \"\"",
    "anusuchi_title": "अनुसूचीको शीर्षक (नभए खाली \"\")",
    "anusuchi_print_page": "अनुसूची पृष्ठ संख्या (नभए खाली \"\")",
    "type": "${sectionNoun} वा निर्देशिका वा अनुसूची वा संशोधन"${summaryFields}
  }
]

नियमहरू:
१. सबै शीर्षक र अंक सम्भव भएसम्म नेपाली देवनागरीमा (०-९) राख्नुहोस्।
२. हरेक अनुसूचीलाई छुट्टै object बनाउनुहोस् र type मा "अनुसूची" लेख्नुहोस्।
३. बीचमा कुनै पनि ${sectionNoun} वा ${subclauseNoun} नछोडी सम्पूर्ण सूची पूरा दिनुहोस्।${summaryRules}${extraLine}`;
  };

  const autoJsonImportPrompt = useMemo(() => {
    if (!target) return '';
    const docLabel = target.pdfName || 'नेपाली कानुनी PDF दस्तावेज';
    const folderLine = target.folderName ? `लक्षित फोल्डर: ${target.folderName}` : '';
    const sourceLine = target.sourceUrl ? `स्रोत लिंक: ${target.sourceUrl}` : '';
    const extraLine = extraNote.trim() ? `\nविशेष निर्देशन: ${extraNote.trim()}` : '';
    return buildJsonWithSubclausePrompt(docLabel, folderLine, sourceLine, extraLine, true);
  }, [
    target,
    extraNote,
    docRows,
    docInventory,
    chunkedTargetRows,
    activePoolRows.length,
    activeChunkMeta,
    activeChunkPageRange,
  ]);

  const generatedPrompt = useMemo(() => {
    if (!target) return '';
    const docLabel = target.pdfName || 'नेपाली कानुनी PDF दस्तावेज';
    const folderLine = target.folderName ? `लक्षित फोल्डर: ${target.folderName}` : '';
    const sourceLine = target.sourceUrl ? `स्रोत लिंक: ${target.sourceUrl}` : '';
    const extraLine = extraNote.trim() ? `\nविशेष निर्देशन: ${extraNote.trim()}` : '';

    if (preset === 'ten_col') {
      return buildJsonWithSubclausePrompt(
        docLabel,
        folderLine,
        sourceLine,
        extraLine,
        includeSubclauseSummaryInJson
      );
    }

    if (preset === 'amendment_diff') {
      return `“${docLabel}” दस्तावेजको विश्लेषण गरी अघिल्लो मूल ऐन/नियम वा संस्करणको तुलनामा यसमा के-के मुख्य परिवर्तन, संशोधन, थप र खारेजी भएका छन् — सो को स्पष्ट तुलनात्मक तालिका नेपालीमा तयार पार्नुहोस्।

${folderLine}
${sourceLine}

कृपया निम्न बुँदाहरू समेट्नुहोस्:
१. थपिएका नयाँ दफा/नियम/अनुसूचीहरू
२. संशोधन वा परिमार्जन भएका दफाहरू (पहिलेको व्यवस्था बनाम नयाँ व्यवस्था)
३. खारेज वा हटाइएका व्यवस्थाहरू
४. मालपोत, नापी, जग्गा प्रशासन वा सेवाग्राहीमा पर्ने प्रत्यक्ष व्यवहारिक असर
५. यो संशोधन लागू हुने मिति र संक्रमणकालीन व्यवस्था${extraLine}`;
    }

    if (preset === 'subclause_summary') {
      const isConstitution = /संविधान|संबिधान/i.test(docLabel);
      const isRule = /नियम|नियमावली/i.test(docLabel);
      const sectionNoun = isConstitution ? 'धारा' : isRule ? 'नियम' : 'दफा';
      const subclauseNoun = isConstitution ? 'उपधारा' : isRule ? 'उपनियम' : 'उपदफा';
      const targetRows = chunkedTargetRows;
      const hintBlock = buildSectionHintBlock(targetRows, subclauseNoun);
      const invLine =
        docInventory && docInventory.totalDetectedUpdafas > 0
          ? `\nPDF स्क्यान (${subclauseNoun} गणना): कुल ${toDevaDigits(docInventory.totalDetectedUpdafas)} वास्तविक ${subclauseNoun} (${toDevaDigits(docInventory.sectionsWithUpdafas)} ${sectionNoun}मा) पत्ता लागेका छन्।`
          : '';
      const chunkHeaderLine = activeChunkMeta
        ? `\nचयनित खण्ड: ${activeChunkMeta.label} (बाँकी ${toDevaDigits(activePoolRows.length)} मध्ये यही ${toDevaDigits(targetRows.length)} रेकर्ड मात्र — अघिल्ला/पछिल्ला नछुनुहोस्)`
        : activeChunkPageRange.label
        ? `\nलक्षित PDF पृष्ठ दायरा: ${activeChunkPageRange.label}`
        : '';

      if (targetRows.length > 0) {
        return `मलाई “${docLabel}” कानुनी दस्तावेजका तल सूचीबद्ध ${toDevaDigits(targetRows.length)} वटै ${sectionNoun}/अनुसूचीहरूका **प्रत्येक ${subclauseNoun} (१), (२), (३)... तथा खण्ड (क), (ख)...** को पूर्ण र शुद्ध नेपाली सारांश तयार गरी Turso मा सिधै Import गर्न मिल्ने निम्न **JSON Array** ढाँचामा मात्र दिनुहोस्:

${folderLine}
${sourceLine}${invLine}${chunkHeaderLine}${hintBlock}

आवश्यक JSON Array ढाँचा (प्रत्येक सूचीबद्ध रेकर्डका लागि १ object — एउटा पनि नछोड्नुहोस्):
[
  {
    "docId": "माथिको सूचीबाट हुबहु docId",
    "sectionId": "${sectionNoun} वा अनुसूची नं. (जस्तै: १.)",
    "updafaSummary": "• ${subclauseNoun} (१): ...\n• ${subclauseNoun} (२): ... (छुट्टै ${subclauseNoun} नभए 'यस ${sectionNoun}मा छुट्टै ${subclauseNoun} छैन — एकल प्रावधान।' उल्लेख गर्नुहोस्)",
    "updafaItems": [
      {
        "label": "(१)",
        "title": "पहिलो ${subclauseNoun}को शीर्षक",
        "summaryNepali": "पहिलो ${subclauseNoun}को स्पष्ट नेपाली सारांश (र भएमा खण्ड (क), (ख)... समेत)",
        "obligations": ["मुख्य दायित्व, शर्त वा हदम्याद"]
      },
      {
        "label": "(२)",
        "title": "दोस्रो ${subclauseNoun}को शीर्षक",
        "summaryNepali": "दोस्रो ${subclauseNoun}, परन्तुक वा स्पष्टीकरणको विवरण",
        "obligations": ["दण्ड, शुल्क वा प्रक्रिया"]
      }
    ]
  }
]

कडा नियमहरू:
१. सूचीमा जति वटा ${subclauseNoun} [(१), (२), (३)...] उल्लेख छन् वा PDF मा जति वटा छन् — प्रत्येकको छुट्टाछुट्टै वस्तु "updafaItems" भित्र अनिवार्य लेख्नुहोस्; केवल (१) मात्र लेखेर (२), (३)... कहिल्यै नछोड्नुहोस्।
२. एकल अनुच्छेद वा अनुसूची भए "updafaSummary": "यस ${sectionNoun}मा छुट्टै ${subclauseNoun} छैन — एकल प्रावधान।" र "updafaItems": [{"label": "मूल प्रावधान", "title": "एकल व्यवस्था", "summaryNepali": "पूर्ण सार...", "obligations": [...]}] राख्नुहोस्।
३. यस भागका सबै ${toDevaDigits(targetRows.length)}/${toDevaDigits(targetRows.length)} वटै वस्तु एउटै पूरा JSON Array (\`\`\`json ... \`\`\`) वा डाउनलोड गर्न मिल्ने \`.json\` फाइलमा दिनुहोस् — बीचमा "अर्को भाग पठाऊँ कि?" भनी नरोक्नुहोस्।${extraLine}`;
      }

      return buildJsonWithSubclausePrompt(docLabel, folderLine, sourceLine, extraLine, true);
    }

    if (includePdfSummaryJsonFormat) {
      return `मलाई “${docLabel}” PDF दस्तावेजको पूर्ण अध्ययन गरी शुद्ध नेपाली देवनागरी (Devanagari) मा कार्यकारी सारांश निकाली निम्न JSON ढाँचामा मात्र उत्तर दिनुहोस् ताकि पोर्टलमा सिधै Import गर्न सकियोस् (कुनै अतिरिक्त व्याख्या नलेख्नुहोस्):

${folderLine}
${sourceLine}

आवश्यक JSON ढाँचा:
\`\`\`json
{
  "pdfSummaries": [
    {
      "documentTitle": "${docLabel.replace(/\.pdf$/i, '')}",
      "overview": "दस्तावेजको मूल उद्देश्य, प्रकाशक/प्राधिकार, संस्करण, दायरा र समग्र निचोड ३–५ स्पष्ट नेपाली वाक्यमा",
      "analyzedRange": "पूरा कागजात",
      "keyPoints": [
        "मुख्य व्यवस्था वा विशेषता १",
        "मुख्य व्यवस्था वा विशेषता २ (कम्तीमा ५ देखि १० बुँदामा)"
      ],
      "importantSections": [
        {
          "reference": "दफा/अध्याय/खण्ड वा वर्ण नाम",
          "title": "शीर्षक",
          "summary": "यस खण्डको स्पष्ट नेपाली सारांश",
          "page": "पृष्ठ संख्या (देवनागरी अंकमा)"
        }
      ],
      "complianceAndDeadlines": [
        "पालना गर्नुपर्ने कर्तव्य, हदम्याद वा उपयोग निर्देश (नभए सन्दर्भ नोट)"
      ],
      "schedulesOverview": [
        "अनुसूची वा परिशिष्टहरूको संक्षिप्त विवरण (नभए 'यस कागजातमा छुट्टै अनुसूची छैन' लेख्नुहोस्)"
      ]
    }
  ]
}
\`\`\`

नियमहरू:
१. सबै सारांश शुद्ध नेपाली युनिकोड (देवनागरी) मा तयार पार्नुहोस् (Preeti/Font कोड नराख्नुहोस्)।
२. पृष्ठ संख्या PDF मा देखिए अनुसार देवनागरी अंक (१, २, ३...) मा राख्नुहोस्।
३. Output केवल valid JSON (\`\`\`json ... \`\`\`) मा दिनुहोस्।${extraLine}`;
    }

    return `“${docLabel}” कानुनी दस्तावेजको दफा र उपदफा दुवै समेटिएको विस्तृत र सरल नेपाली सारांश तयार पार्नुहोस्।

${folderLine}
${sourceLine}

निम्न खण्डहरू समावेश गर्नुहोस्:
१. दस्तावेजको मूल उद्देश्य र लागू हुने क्षेत्र
२. मुख्य बुँदाहरू (८ देखि १२ बुँदामा)
३. प्रत्येक महत्वपूर्ण दफा/धारा/नियम र तिनका सबै उपदफा (१), (२), (३)... सहितको व्याख्या
४. कार्यालय प्रमुख, कर्मचारी वा नागरिकले पालना गर्नुपर्ने समयसीमा र अनिवार्य कर्तव्यहरू
५. अनुसूचीहरूको संक्षिप्त विवरण${extraLine}`;
  }, [
    target,
    preset,
    extraNote,
    includeSubclauseSummaryInJson,
    includePdfSummaryJsonFormat,
    docRows,
    docInventory,
    chunkedTargetRows,
    activePoolRows.length,
    activeChunkMeta,
    activeChunkPageRange,
  ]);

  const parsedJsonPreview = useMemo(() => {
    const clean = stripJsonCodeFences(jsonInput);
    if (!clean) {
      return {
        valid: false,
        rows: [] as Array<Partial<LegalRow>>,
        pdfSummaryItems: [] as any[],
        isPdfSummaryImport: false,
        isSummaryOnlyObject: false,
        summaryCount: 0,
        updafaCount: 0,
        recoveredFromTruncation: false,
        cutoffSectionHint: '',
        error: '',
      };
    }
    try {
      const recovery = parseExternalAiJsonWithRecovery(jsonInput);
      const parsed = recovery.data;
      const isHubObj =
        parsed &&
        !Array.isArray(parsed) &&
        typeof parsed === 'object' &&
        (Array.isArray(parsed.dafaSummaries) ||
          Array.isArray(parsed.dafa_summaries) ||
          Array.isArray(parsed.updafaSummaries) ||
          Array.isArray(parsed.updafa_summaries));

      const pdfSummaryArr =
        parsed && !Array.isArray(parsed) && typeof parsed === 'object'
          ? Array.isArray(parsed.pdfSummaries) && parsed.pdfSummaries.length > 0
            ? parsed.pdfSummaries
            : Array.isArray(parsed.pdf_summaries) && parsed.pdf_summaries.length > 0
            ? parsed.pdf_summaries
            : !isHubObj &&
              !Array.isArray(parsed.legalRows) &&
              !Array.isArray(parsed.rows) &&
              !('section_id' in parsed) &&
              !('sectionId' in parsed) &&
              !('anusuchi_id' in parsed) &&
              !('anusuchiId' in parsed) &&
              (typeof parsed.overview === 'string' ||
                Array.isArray(parsed.keyPoints) ||
                Array.isArray(parsed.key_points))
            ? [parsed]
            : null
          : null;

      if (pdfSummaryArr && pdfSummaryArr.length > 0) {
        return {
          valid: true,
          rows: [],
          pdfSummaryItems: pdfSummaryArr,
          isPdfSummaryImport: true,
          isSummaryOnlyObject: true,
          summaryCount: pdfSummaryArr.length,
          updafaCount: 0,
          recoveredFromTruncation: recovery.recoveredFromTruncation,
          cutoffSectionHint: recovery.cutoffSectionHint || '',
          error: '',
        };
      }

      const isSingleDafaObj =
        parsed &&
        !Array.isArray(parsed) &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed.legalRows) &&
        !Array.isArray(parsed.rows) &&
        !isHubObj &&
        ('sectionId' in parsed ||
          'section_id' in parsed ||
          'anusuchiId' in parsed ||
          'anusuchi_id' in parsed ||
          'updafaSummary' in parsed ||
          'updafa_summary' in parsed ||
          'updafaItems' in parsed ||
          'updafa_items' in parsed ||
          'subclauses' in parsed ||
          'summaryNepali' in parsed ||
          'summary_ne' in parsed);

      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.legalRows) && parsed.legalRows.length > 0
        ? parsed.legalRows
        : Array.isArray(parsed?.rows) && parsed.rows.length > 0
        ? parsed.rows
        : Array.isArray(parsed?.dafaSummaries)
        ? parsed.dafaSummaries
        : Array.isArray(parsed?.dafa_summaries)
        ? parsed.dafa_summaries
        : Array.isArray(parsed?.updafaSummaries)
        ? parsed.updafaSummaries
        : Array.isArray(parsed?.updafa_summaries)
        ? parsed.updafa_summaries
        : Array.isArray(parsed?.items)
        ? parsed.items
        : isSingleDafaObj
        ? [parsed]
        : null;

      if (!arr || arr.length === 0) {
        return {
          valid: false,
          rows: [],
          pdfSummaryItems: [],
          isPdfSummaryImport: false,
          isSummaryOnlyObject: false,
          summaryCount: 0,
          updafaCount: 0,
          recoveredFromTruncation: false,
          cutoffSectionHint: '',
          error:
            'JSON भित्र कम्तीमा १ दफा/उपदफा रेकर्ड वा पूर्ण PDF सारांश (overview / keyPoints) हुनुपर्छ।',
        };
      }
      const summaryCount = arr.filter(
        (r: any) =>
          String(r?.summary_ne || r?.summaryNepali || r?.summary || '').trim().length >= 8
      ).length;
      const updafaCount = arr.filter((r: any) => {
        const uItems = r?.updafa_items || r?.updafaItems || r?.subclauses;
        return (
          String(r?.updafa_summary || r?.updafaSummary || '').trim().length >= 8 ||
          (Array.isArray(uItems) && uItems.length > 0)
        );
      }).length;
      const hasStructuralFields = arr.some(
        (r: any) =>
          typeof r?.title_name === 'string' &&
          r.title_name.trim().length > 0 &&
          (typeof r?.section_id === 'string' || typeof r?.anusuchi_id === 'string')
      );
      const isSummaryOnly =
        Boolean(isHubObj && !Array.isArray(parsed?.legalRows) && !Array.isArray(parsed?.rows)) ||
        Boolean(isSingleDafaObj) ||
        (docRows.length > 0 && !hasStructuralFields && (summaryCount > 0 || updafaCount > 0));

      return {
        valid: true,
        rows: arr as Array<Partial<LegalRow>>,
        pdfSummaryItems: [],
        isPdfSummaryImport: false,
        isSummaryOnlyObject: isSummaryOnly,
        summaryCount,
        updafaCount,
        recoveredFromTruncation: recovery.recoveredFromTruncation,
        cutoffSectionHint: recovery.cutoffSectionHint || '',
        error: '',
      };
    } catch {
      return {
        valid: false,
        rows: [],
        pdfSummaryItems: [],
        isPdfSummaryImport: false,
        isSummaryOnlyObject: false,
        summaryCount: 0,
        updafaCount: 0,
        recoveredFromTruncation: false,
        cutoffSectionHint: '',
        error:
          'अमान्य JSON ढाँचा। बाह्य AI ले दिएको पूरा [...] JSON Array, { pdfSummaries: [...] } वा { dafaSummaries: [...] } पेस्ट गर्नुहोस्।',
      };
    }
  }, [jsonInput, docRows.length]);

  if (!isOpen || !target) return null;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(generatedPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveImportedRows = async () => {
    if (!currentUser) {
      setSaveMessage({ type: 'err', text: 'डेटा सेभ गर्न Owner वा Admin लगइन आवश्यक छ।' });
      return;
    }
    if (
      !parsedJsonPreview.valid ||
      (parsedJsonPreview.rows.length === 0 && parsedJsonPreview.pdfSummaryItems.length === 0)
    ) {
      setSaveMessage({
        type: 'err',
        text: parsedJsonPreview.error || 'कृपया वैध JSON पेस्ट गर्नुहोस्।',
      });
      return;
    }

    if (parsedJsonPreview.isPdfSummaryImport && parsedJsonPreview.pdfSummaryItems.length > 0) {
      setSavingRows(true);
      setSaveMessage(null);
      try {
        const savedAll: StoredPdfSummaryRecord[] = [];
        for (const rawItem of parsedJsonPreview.pdfSummaryItems) {
          const itemPath =
            String(rawItem?.pdfPath || rawItem?.pdf_path || '').trim() ||
            target.pdfPath ||
            docRows[0]?.pdf_path ||
            '';
          if (!itemPath) {
            throw new Error('PDF सारांश सेभ गर्न लक्षित PDF पथ उपलब्ध हुनुपर्छ।');
          }
          const docInfo =
            documents.find(d => d.path === itemPath) ||
            documents.find(d => canonicalPdfKey(d.filename) === targetCanonicalKey) || {
              path: itemPath,
              folderId: String(rawItem?.folderId || target.folderId || '').trim(),
              folderName: String(rawItem?.folderName || target.folderName || '').trim(),
              subfolderId: '',
              subfolderName: target.subfolderName || '',
              filename: String(rawItem?.pdfName || target.pdfName || itemPath.split('/').pop() || ''),
              size: Number(rawItem?.fileSizeBytes || 0),
              category: 'कानूनी संगालो',
              totalSections: 0,
              totalSchedules: 0,
              totalRows: 0,
            };
          const cleanSummary = sanitizePdfSummaryResult(
            {
              documentTitle:
                rawItem?.documentTitle ||
                rawItem?.title ||
                docInfo.filename.replace(/\.pdf$/i, ''),
              overview: rawItem?.overview || rawItem?.summary || '',
              analyzedRange: rawItem?.analyzedRange || 'पूरा कागजात',
              totalPages: Number(rawItem?.totalPages || 0),
              keyPoints: Array.isArray(rawItem?.keyPoints)
                ? rawItem.keyPoints
                : Array.isArray(rawItem?.key_points)
                ? rawItem.key_points
                : [],
              importantSections: Array.isArray(rawItem?.importantSections)
                ? rawItem.importantSections
                : Array.isArray(rawItem?.important_sections)
                ? rawItem.important_sections
                : [],
              complianceAndDeadlines: Array.isArray(rawItem?.complianceAndDeadlines)
                ? rawItem.complianceAndDeadlines
                : Array.isArray(rawItem?.compliance_and_deadlines)
                ? rawItem.compliance_and_deadlines
                : [],
              schedulesOverview: Array.isArray(rawItem?.schedulesOverview)
                ? rawItem.schedulesOverview
                : Array.isArray(rawItem?.schedules_overview)
                ? rawItem.schedules_overview
                : [],
              inputMethod: 'text-extracted',
            } as PdfSummaryResult,
            'ne'
          );
          const docId =
            String(rawItem?.docId || '').trim() ||
            buildPdfSummaryDocId(itemPath, 'executive', 'ne');
          const savedList = await savePdfSummaryAcrossFoldersToTurso({
            docId,
            docInfo,
            pdfPath: itemPath,
            mode: 'executive',
            language: 'ne',
            summary: { ...cleanSummary, modelUsed: 'external-ai' },
            allDocuments: documents,
          });
          savedAll.push(...savedList);
        }
        onPdfSaved?.(savedAll);
        setSaveMessage({
          type: 'ok',
          text: `सफलतापूर्वक ${toDevaDigits(savedAll.length || 1)} पूर्ण PDF सारांश Turso मा सेभ गरियो ✅`,
        });
      } catch (err: any) {
        setSaveMessage({ type: 'err', text: err?.message || 'PDF सारांश सेभ गर्न सकिएन।' });
      } finally {
        setSavingRows(false);
      }
      return;
    }

    const isSummaryOnlySave = parsedJsonPreview.isSummaryOnlyObject && docRows.length > 0;
    const resolvedPdfPath = target.pdfPath || docRows[0]?.pdf_path || '';
    const resolvedFolderId = target.folderId || docRows[0]?.folder_id || '';
    if (!isSummaryOnlySave && (!resolvedPdfPath || !resolvedFolderId || !target.folderName)) {
      setSaveMessage({
        type: 'err',
        text: '१०-स्तम्भ डेटा सेभ गर्न यो PDF पहिले रिपो/फोल्डरमा “रिपोमा तान्नुहोस्” वा “पोर्टलमा सिंक” गरिएको हुनुपर्छ।',
      });
      return;
    }

    setSavingRows(true);
    setSaveMessage(null);
    try {
      if (parsedJsonPreview.isSummaryOnlyObject && docRows.length > 0) {
        const itemsToSave: DafaSummaryItem[] = [];
        let skippedCount = 0;
        const skipReasons: string[] = [];
        const addSkipReason = (reason: string) => {
          if (skipReasons.length < 3 && !skipReasons.includes(reason)) {
            skipReasons.push(reason);
          }
        };

        for (const rawItem of parsedJsonPreview.rows as any[]) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const rawDocId = String(rawItem?.docId || rawItem?.doc_id || '').trim();
          const rawSecId = String(rawItem?.sectionId || rawItem?.section_id || '').trim();
          const rawAnuId = String(rawItem?.anusuchiId || rawItem?.anusuchi_id || '').trim();
          const rawTitleName = String(
            rawItem?.titleName || rawItem?.title_name || rawItem?.title || ''
          ).trim();

          const rawSecNorm = normalizeSectionLookupKey(rawSecId);
          const rawAnuNorm = normalizeSectionLookupKey(rawAnuId);
          const rawTitleNorm = rawTitleName
            .replace(/[\s.।,:;\-–_()[\]]+/g, '')
            .toLowerCase();

          const matchedRow =
            (rawDocId ? docRows.find(r => buildDafaSummaryDocId(r) === rawDocId) : undefined) ||
            docRows.find(
              r =>
                (rawSecId && r.section_id === rawSecId) ||
                (rawAnuId && r.anusuchi_id === rawAnuId)
            ) ||
            docRows.find(r => {
              const rSecNorm = normalizeSectionLookupKey(r.section_id);
              const rAnuNorm = normalizeSectionLookupKey(r.anusuchi_id);
              if (rawSecNorm && (rSecNorm === rawSecNorm || rAnuNorm === rawSecNorm)) return true;
              if (rawAnuNorm && (rAnuNorm === rawAnuNorm || rSecNorm === rawAnuNorm)) return true;
              if (rawTitleNorm.length >= 4) {
                const rTitleNorm = String(r.title_name || r.anusuchi_title || '')
                  .replace(/[\s.।,:;\-–_()[\]]+/g, '')
                  .toLowerCase();
                if (rTitleNorm && rTitleNorm === rawTitleNorm) return true;
              }
              return false;
            });

          const docId = matchedRow
            ? buildDafaSummaryDocId(matchedRow)
            : rawDocId && /^[a-zA-Z0-9_-]{3,}$/.test(rawDocId)
            ? rawDocId
            : (rawSecId || rawAnuId || rawTitleName) && (target.pdfName || resolvedPdfPath)
            ? buildDafaSummaryDocId({
                pdf_name: target.pdfName || resolvedPdfPath.split('/').pop() || '',
                section_id: rawSecId,
                anusuchi_id: rawAnuId,
                title_page: String(rawItem?.titlePage || rawItem?.title_page || rawItem?.page || ''),
                anusuchi_print_page: String(
                  rawItem?.anusuchiPrintPage || rawItem?.anusuchi_print_page || ''
                ),
                order_index: undefined,
              })
            : '';
          if (!docId || !/^[a-zA-Z0-9_-]+$/.test(docId)) {
            skippedCount++;
            addSkipReason(`${rawSecId || rawAnuId || rawDocId || 'रेकर्ड'}: पहिचान नमिलेको`);
            continue;
          }

          const canonKey = matchedRow
            ? `${canonicalPdfKey(matchedRow.pdf_name || matchedRow.pdf_path)}||${(matchedRow.section_id || '').trim()}||${(matchedRow.anusuchi_id || '').trim()}||${(matchedRow.title_page || '').trim()}`
            : '';
          const existingRec = dafaMapById.get(docId) || (canonKey ? dafaMapByCanon.get(canonKey) : undefined);

          const incomingSummary = String(
            rawItem?.summaryNepali || rawItem?.summary_ne || rawItem?.summary || ''
          ).trim();
          const incomingObsSrc = Array.isArray(rawItem?.keyObligations)
            ? rawItem.keyObligations
            : Array.isArray(rawItem?.key_obligations)
            ? rawItem.key_obligations
            : [];
          const incomingUpdafaSum = String(
            rawItem?.updafaSummary || rawItem?.updafa_summary || ''
          ).trim();
          const incomingUpdafaItems = Array.isArray(rawItem?.updafaItems)
            ? rawItem.updafaItems
            : Array.isArray(rawItem?.updafa_items)
            ? rawItem.updafa_items
            : Array.isArray(rawItem?.subclauses)
            ? rawItem.subclauses
            : [];

          const sanitized = sanitizeDafaSummaryItem<DafaSummaryItem>({
            docId,
            pdfPath: matchedRow?.pdf_path || resolvedPdfPath,
            pdfName: matchedRow?.pdf_name || target.pdfName,
            folderId: matchedRow?.folder_id || resolvedFolderId,
            sectionId: matchedRow?.section_id || rawSecId,
            titleName: matchedRow?.title_name || rawTitleName,
            titlePage:
              matchedRow?.title_page ||
              matchedRow?.anusuchi_print_page ||
              String(rawItem?.titlePage || rawItem?.title_page || ''),
            recordType: matchedRow?.type || String(rawItem?.recordType || rawItem?.type || 'दफा'),
            anusuchiId: matchedRow?.anusuchi_id || rawAnuId,
            anusuchiTitle:
              matchedRow?.anusuchi_title || String(rawItem?.anusuchiTitle || rawItem?.anusuchi_title || ''),
            summaryNepali:
              incomingSummary ||
              existingRec?.summaryNepali ||
              incomingUpdafaSum ||
              existingRec?.updafaSummary ||
              '',
            keyObligations:
              incomingObsSrc.length > 0
                ? incomingObsSrc.map((x: any) => String(x || ''))
                : existingRec?.keyObligations || [],
            updafaSummary: incomingUpdafaSum || existingRec?.updafaSummary || '',
            updafaItems:
              incomingUpdafaItems.length > 0
                ? incomingUpdafaItems
                : existingRec?.updafaItems || [],
            modelUsed: 'external-ai-json',
          });

          if (!isDirtyOrIncompleteDafaRecord(sanitized) || hasCleanUpdafaSummary(sanitized)) {
            itemsToSave.push(sanitized);
          } else {
            skippedCount++;
            addSkipReason(`${rawSecId || rawAnuId || docId}: नेपाली सारांश वा उपदफा पाठ अपूर्ण`);
          }
        }

        if (itemsToSave.length === 0) {
          setSaveMessage({
            type: 'err',
            text: `कुनै पनि वैध दफा वा उपदफा सारांश फेला परेन${skipReasons.length > 0 ? ` (${skipReasons.join(' | ')})` : ''}। कृपया शुद्ध नेपाली युनिकोडमा JSON पेस्ट गर्नुहोस्।`,
          });
          return;
        }

        const savedDafas = await saveDafaSummariesAcrossFoldersToTurso({
          items: itemsToSave,
          allRows: allRows.length > 0 ? allRows : docRows,
          existingMap: dafaMapById,
        });
        if (onDafasSaved) {
          onDafasSaved(savedDafas);
        } else {
          onRowsSaved(resolvedPdfPath, docRows, undefined, savedDafas);
        }
        const updSavedCount = savedDafas.filter(rec => hasCleanUpdafaSummary(rec)).length;
        setSaveMessage({
          type: 'ok',
          text: `सफलतापूर्वक ${toDevaDigits(savedDafas.length)} दफा र ${toDevaDigits(updSavedCount)} उपदफा सारांश Turso मा सेभ गरियो ✅${skippedCount > 0 ? ` • ${toDevaDigits(skippedCount)} रेकर्ड छाडियो (${skipReasons.join(' | ')})` : ''}`,
        });
        return;
      }

      const idToken = await currentUser.getIdToken();
      const { ok, data } = await safeFetchJson('/api/repo-pdfs/save-rows', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          pdfPath: resolvedPdfPath,
          pdfName: target.pdfName,
          folderId: resolvedFolderId,
          folderName: target.folderName,
          subfolderName: target.subfolderName || '',
          mode: importMode,
          rows: parsedJsonPreview.rows,
        }),
      });

      if (!ok || !data?.success) {
        setSaveMessage({ type: 'err', text: data?.error || 'डेटा सेभ गर्न सकिएन।' });
        return;
      }

      onRowsSaved(
        resolvedPdfPath,
        data.pdfRows as LegalRow[],
        data.updatedEntry as ApprovedRepoDocumentEntry | undefined,
        Array.isArray(data.savedDafas) ? (data.savedDafas as StoredDafaSummaryRecord[]) : undefined
      );
      setSaveMessage({
        type: 'ok',
        text: data.messageNe || '१०-स्तम्भ डेटा सफलतापूर्वक पोर्टलमा सेभ गरियो!',
      });
    } catch (err: any) {
      setSaveMessage({ type: 'err', text: err?.message || 'डेटा सेभ गर्दा त्रुटि भयो।' });
    } finally {
      setSavingRows(false);
    }
  };

  const encodedShortQuery = encodeURIComponent(generatedPrompt.slice(0, 1800));

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <FontSizeScope
        windowId="external-ai-prompt-modal"
        className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 text-[11px] font-bold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>बाह्य AI मोडल Prompt स्टुडियो तथा १०-स्तम्भ डेटा आयात</span>
            </div>
            <h3 className="text-base sm:text-lg font-extrabold truncate">{target.pdfName}</h3>
            <div className="text-[11px] text-slate-300 flex flex-wrap items-center gap-2">
              {target.sourceLabel && <span>स्रोत: {target.sourceLabel}</span>}
              {target.folderName && <span>· फोल्डर: {target.folderName}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <FontSizeControls variant="dark" />
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="px-5 pt-3 bg-slate-50 border-b border-slate-200 flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('prompt')}
            className={`px-4 py-2 text-xs font-bold rounded-t-lg border-b-2 transition-colors cursor-pointer ${
              activeTab === 'prompt'
                ? 'border-indigo-600 text-indigo-700 bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            १. बाह्य AI Prompt तयार गर्नुहोस्
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('import_json')}
            className={`px-4 py-2 text-xs font-bold rounded-t-lg border-b-2 transition-colors cursor-pointer ${
              activeTab === 'import_json'
                ? 'border-emerald-600 text-emerald-700 bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            २. बाह्य AI को १०-स्तम्भ JSON पोर्टलमा सेभ गर्नुहोस्
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950 space-y-1">
            <div className="font-bold flex items-center gap-1.5 text-amber-900">
              <span>हरियो टिक (Complete Status) किन देखा पर्दैन?</span>
            </div>
            <p className="text-[11px] text-amber-900/90 leading-relaxed">
              कुनै पनि PDF मा हरियो टिक (✅) देखिन <strong>PDF सारांश + दफा सारांश + उपदफा सारांश</strong> तीनवटै पूरा भई Turso मा सेभ भएको हुनुपर्छ। बाह्य AI बाट सम्पूर्ण दफा र उपदफाको १०-स्तम्भ JSON Array निकालेर <strong>२. बाह्य AI को १०-स्तम्भ JSON पोर्टलमा सेभ गर्नुहोस्</strong> ट्याबमा पेस्ट गरी सेभ गर्नुहोस्।
            </p>
          </div>

          {docSummaryStats.totalRows > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className={`px-2 py-0.5 rounded-md font-bold ${
                  docSummaryStats.cleanDafas >= docSummaryStats.totalRows
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-indigo-100 text-indigo-800'
                }`}
              >
                दफा: {toDevaDigits(docSummaryStats.cleanDafas)}/{toDevaDigits(docSummaryStats.totalRows)}
                {docSummaryStats.cleanDafas >= docSummaryStats.totalRows ? ' ✅' : ''}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md font-bold ${
                  docSummaryStats.pendingUpdafas === 0
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-purple-100 text-purple-800'
                }`}
              >
                उपदफा: भयो {toDevaDigits(docSummaryStats.cleanUpdafas)} · बाँकी{' '}
                {toDevaDigits(docSummaryStats.pendingUpdafas)}
                {docSummaryStats.detectedUpdafas > 0
                  ? ` (PDF मा ${toDevaDigits(docSummaryStats.detectedUpdafas)} उपदफा)`
                  : ''}
                {docSummaryStats.pendingUpdafas === 0 ? ' ✅' : ''}
              </span>
            </div>
          )}

          {activeTab === 'prompt' ? (
            <>
              {/* Prompt Type Selector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => setPreset('ten_col')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    preset === 'ten_col'
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-950 shadow-2xs'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold text-xs flex items-center gap-1.5">
                    <FileJson className="w-4 h-4 text-indigo-600" />
                    <span>JSON + दफा/उपदफा सारांश</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    १०-स्तम्भ तालिका र दफा+उपदफा सारांश एउटै JSON मा Import गर्न
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPreset('subclause_summary')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    preset === 'subclause_summary'
                      ? 'border-rose-500 bg-rose-50 text-rose-950 shadow-2xs'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold text-xs flex items-center gap-1.5">
                    <ListTree className="w-4 h-4 text-rose-600" />
                    <span>उपदफा सारांश मात्र (JSON)</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    प्रत्येक (१)(२)(३) उपदफा र खण्ड (क)(ख) सिधै Turso मा Import गर्न
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPreset('amendment_diff')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    preset === 'amendment_diff'
                      ? 'border-amber-500 bg-amber-50 text-amber-950 shadow-2xs'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold text-xs flex items-center gap-1.5">
                    <GitCompare className="w-4 h-4 text-amber-600" />
                    <span>संशोधन तुलना निकाल्न</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    के-के दफा थपिए, झिकिए वा संशोधन भए तुलना गर्न
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPreset('summary_ne')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    preset === 'summary_ne'
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-950 shadow-2xs'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-bold text-xs flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-emerald-600" />
                    <span>पूर्ण कागजात नेपाली सारांश</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    सरल नेपालीमा मुख्य व्यवस्था, दफा/उपदफा र दायित्व निकाल्न
                  </div>
                </button>
              </div>

              {preset === 'ten_col' && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-900 bg-indigo-50/70 border border-indigo-200 rounded-lg px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeSubclauseSummaryInJson}
                    onChange={e => setIncludeSubclauseSummaryInJson(e.target.checked)}
                    className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    JSON भित्र प्रत्येक दफा र उपदफा (१), (२)... दुवैको नेपाली सारांश (summary_ne) पनि स्वतः निकाल्ने
                  </span>
                </label>
              )}

              {preset === 'summary_ne' && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-900 bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includePdfSummaryJsonFormat}
                    onChange={e => setIncludePdfSummaryJsonFormat(e.target.checked)}
                    className="rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>
                    बाह्य AI बाट सिधै पोर्टल/Turso मा Import गर्न मिल्ने JSON ढाँचा (pdfSummaries) मा सारांश निकाल्ने
                  </span>
                </label>
              )}

              {/* Chunking & PDF Page Slice Controls for Large PDFs */}
              {(preset === 'subclause_summary' || preset === 'ten_col') && activePoolRows.length > 25 && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-indigo-950">
                      लामो PDF खण्ड (५०–५० दफा/रेकर्ड सिफारिस):
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {[25, 50, 75, 100].map(sz => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => {
                            setChunkSize(sz);
                            setChunkIndex(0);
                          }}
                          className={`px-2 py-0.5 rounded border font-bold cursor-pointer ${
                            chunkSize === sz && effectiveChunkIndex >= 0
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {toDevaDigits(sz)} वटा{sz === 50 ? ' (सिफारिस)' : ''}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setChunkIndex(-1)}
                        className={`px-2 py-0.5 rounded border font-bold cursor-pointer ${
                          effectiveChunkIndex === -1
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        सबै ({toDevaDigits(activePoolRows.length)})
                      </button>
                    </div>
                  </div>

                  {promptChunks.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 max-h-24 overflow-y-auto pr-1">
                      {promptChunks.map(ch => (
                        <button
                          key={ch.index}
                          type="button"
                          onClick={() => setChunkIndex(ch.index)}
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-bold cursor-pointer ${
                            effectiveChunkIndex === ch.index
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {ch.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {sliceFeedback && (
                    <div className="text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                      {sliceFeedback}
                    </div>
                  )}
                </div>
              )}

              {/* Custom Admin Instruction */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  थप विशेष निर्देशन (ऐच्छिक — जस्तै: “दफा १० देखि २५ सम्म मात्र निकाल”)
                </label>
                <input
                  type="text"
                  value={extraNote}
                  onChange={e => setExtraNote(e.target.value)}
                  placeholder="आवश्यक भए यहाँ थप निर्देशन लेख्नुहोस्..."
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Generated Prompt Box */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    तयार Prompt (कपी गरी बाह्य AI मा PDF सहित पेस्ट गर्नुहोस्):
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {(target.pdfPath || docRows[0]?.pdf_path) && activeChunkPageRange.minPage !== null && (
                      <button
                        type="button"
                        disabled={slicingPdf}
                        onClick={async () => {
                          const pPath = target.pdfPath || docRows[0]?.pdf_path || '';
                          if (!pPath) return;
                          setSlicingPdf(true);
                          setSliceFeedback('यो भागको सानो PDF तयार पारिँदैछ...');
                          try {
                            const res = await downloadPdfPageRangeSlice({
                              pdfPath: pPath,
                              pdfName: target.pdfName,
                              sourceUrl: target.sourceUrl,
                              minPage: activeChunkPageRange.minPage,
                              maxPage: activeChunkPageRange.maxPage,
                              paddingBefore: 2,
                              paddingAfter: 10,
                              partLabel:
                                effectiveChunkIndex >= 0
                                  ? `भाग${effectiveChunkIndex + 1}`
                                  : 'slice',
                            });
                            setSliceFeedback(
                              `डाउनलोड भयो: ${res.filename} (पृ. ${toDevaDigits(res.startPage)}–${toDevaDigits(res.endPage)} / कुल ${toDevaDigits(res.totalPages)}) — ठूलो PDF मा पृ. ४४+ नदेखिए यही सानो PDF पठाउनुहोस्।`
                            );
                          } catch (err: any) {
                            setSliceFeedback(err?.message || 'PDF पृष्ठ अलग गर्न सकिएन।');
                          } finally {
                            setSlicingPdf(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-bold cursor-pointer"
                      >
                        {slicingPdf ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileText className="w-3.5 h-3.5" />
                        )}
                        <span>यो भागको PDF ({activeChunkPageRange.label}) डाउनलोड</span>
                      </button>
                    )}
                    {promptChunks.length > 0 && effectiveChunkIndex >= 0 && (
                      <button
                        type="button"
                        onClick={() => setChunkIndex((effectiveChunkIndex + 1) % promptChunks.length)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-100 hover:bg-indigo-200 text-indigo-800 text-xs font-bold cursor-pointer"
                      >
                        <span>अर्को भाग →</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt()}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        copied
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900 hover:bg-slate-800 text-white'
                      }`}
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copied ? 'Prompt कपी भयो ✓' : 'Prompt कपी गर्नुहोस्'}</span>
                    </button>
                  </div>
                </div>

                <textarea
                  readOnly
                  value={generatedPrompt}
                  rows={10}
                  className="w-full p-3 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono text-slate-800 leading-relaxed focus:outline-none"
                />
              </div>

              {/* External AI Quick Launch Buttons */}
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 space-y-2">
                <div className="text-xs font-bold text-indigo-950">
                  बाह्य AI मोडल सिधै खोल्नुहोस् (क्लिक गर्दा Prompt स्वतः कपी हुनेछ):
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={`https://chatgpt.com/?q=${encodedShortQuery}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                  >
                    <span>ChatGPT मा खोल्नुहोस्</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href="https://gemini.google.com/app"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                  >
                    <span>Gemini Web खोल्नुहोस्</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href="https://claude.ai/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold"
                  >
                    <span>Claude मा खोल्नुहोस्</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={`https://www.perplexity.ai/search?q=${encodedShortQuery}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold"
                  >
                    <span>Perplexity मा खोल्नुहोस्</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <p className="text-[11px] text-indigo-900/80">
                  सुझाव: यदि PDF आधिकारिक पोर्टलबाट हो भने, बाह्य AI बाट पाएको JSON उत्तर कपी गरी माथिको{' '}
                  <strong>“२. बाह्य AI को १०-स्तम्भ JSON पोर्टलमा सेभ गर्नुहोस्”</strong> ट्याबमा पेस्ट गर्नुहोस्।
                </p>
              </div>
            </>
          ) : (
            <>
              {/* Target PDF Info */}
              {!target.pdfPath && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    यो PDF हाल बाह्य/अस्थायी स्रोतमा मात्र छ। १०-स्तम्भ डेटा पोर्टलमा सेभ गर्न पहिले{' '}
                    <strong>“रिपोमा तान्नुहोस्”</strong> वा <strong>“पोर्टलमा सिंक”</strong> बटन थिचेर रिपोमा जोड्नुहोस्।
                  </span>
                </div>
              )}

              {/* Auto-created JSON + उपदफा सारांश Prompt directly inside JSON Import tab */}
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>स्वतः तयार Prompt (दफा र उपदफा दुवैको सारांश सहितको JSON बनाउन):</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowAutoPromptInImportTab(v => !v)}
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                    >
                      {showAutoPromptInImportTab ? 'Prompt लुकाउनुहोस्' : 'Prompt हेर्नुहोस्'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(autoJsonImportPrompt);
                          setCopiedImportPrompt(true);
                          setTimeout(() => setCopiedImportPrompt(false), 2000);
                        } catch {
                          // ignore clipboard failure
                        }
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        copiedImportPrompt
                          ? 'bg-emerald-600 text-white'
                          : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                      }`}
                    >
                      {copiedImportPrompt ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedImportPrompt ? 'Prompt कपी भयो ✓' : 'Prompt कपी गर्नुहोस्'}</span>
                    </button>
                  </div>
                </div>
                {showAutoPromptInImportTab && (
                  <textarea
                    readOnly
                    value={autoJsonImportPrompt}
                    rows={7}
                    className="w-full p-2.5 rounded-lg border border-indigo-200 bg-white text-[11px] font-mono text-slate-800 leading-relaxed focus:outline-none"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-bold text-slate-800">
                  लक्षित PDF:{' '}
                  <span className="text-indigo-700">{target.pdfPath || target.pdfName}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                    />
                    <span>पहिलेका पङ्क्ति प्रतिस्थापन</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'append'}
                      onChange={() => setImportMode('append')}
                    />
                    <span>थप गर्नुहोस् (Append)</span>
                  </label>
                  <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold cursor-pointer">
                    <Upload className="w-3 h-3" />
                    <span>.json फाइल छान्नुहोस्</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = ev => {
                          const content = typeof ev.target?.result === 'string' ? ev.target.result : '';
                          if (content.trim()) {
                            setJsonInput(content);
                            setSaveMessage(null);
                          }
                        };
                        reader.readAsText(file, 'utf-8');
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>

              <textarea
                value={jsonInput}
                onChange={e => {
                  setJsonInput(e.target.value);
                  setSaveMessage(null);
                }}
                rows={10}
                placeholder={`यहाँ बाह्य AI ले दिएको JSON Array पेस्ट गर्नुहोस्, जस्तै:\n[\n  {\n    "section_id": "१.",\n    "title_name": "संक्षिप्त नाम र प्रारम्भ",\n    "title_page": "१",\n    "anusuchi_id": "",\n    "anusuchi_title": "",\n    "anusuchi_print_page": "",\n    "type": "दफा",\n    "summary_ne": "मूल सार र उपदफा (१), (२)... सहितको सारांश"\n  }\n]`}
                className="w-full p-3 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono text-slate-900 focus:outline-none focus:border-emerald-500"
              />

              {/* Validation Feedback */}
              {jsonInput.trim() && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${
                    parsedJsonPreview.valid
                      ? parsedJsonPreview.recoveredFromTruncation
                        ? 'bg-amber-50 border-amber-300 text-amber-950'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  {parsedJsonPreview.valid ? (
                    <>
                      <CheckCircle2
                        className={`w-4 h-4 shrink-0 ${
                          parsedJsonPreview.recoveredFromTruncation
                            ? 'text-amber-600'
                            : 'text-emerald-600'
                        }`}
                      />
                      <span>
                        {parsedJsonPreview.isPdfSummaryImport ? (
                          <>
                            मान्य PDF सारांश JSON! कुल{' '}
                            <strong>{toDevaDigits(parsedJsonPreview.pdfSummaryItems.length)}</strong> पूर्ण PDF सारांश
                            पहिचान गरियो — सिधै पोर्टल र Turso मा सेभ हुनेछ।
                          </>
                        ) : (
                          <>
                            {parsedJsonPreview.recoveredFromTruncation ? 'अधुरो JSON बाट सुरक्षित निकालियो! ' : 'मान्य JSON! '}
                            कुल{' '}
                            <strong>{toDevaDigits(parsedJsonPreview.rows.length)}</strong> पूरा दफा/अनुसूची पङ्क्ति पहिचान गरियो
                            {parsedJsonPreview.summaryCount > 0
                              ? ` (${toDevaDigits(parsedJsonPreview.summaryCount)} दफा सारांश`
                              : ''}
                            {parsedJsonPreview.updafaCount > 0
                              ? `${parsedJsonPreview.summaryCount > 0 ? ', ' : ' ('}${toDevaDigits(parsedJsonPreview.updafaCount)} उपदफा सारांश`
                              : ''}
                            {(parsedJsonPreview.summaryCount > 0 || parsedJsonPreview.updafaCount > 0) ? ' सहित)' : ''}
                            {parsedJsonPreview.recoveredFromTruncation && parsedJsonPreview.cutoffSectionHint
                              ? ` — ${parsedJsonPreview.cutoffSectionHint} नजिक काटिएको हुनाले अधुरो भाग मात्र छाडियो।`
                              : parsedJsonPreview.isSummaryOnlyObject
                              ? ' — Turso मा सारांश मात्र अपडेट हुनेछ।'
                              : '।'}
                          </>
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      <span>{parsedJsonPreview.error}</span>
                    </>
                  )}
                </div>
              )}

              {saveMessage && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold flex items-center gap-2 ${
                    saveMessage.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  {saveMessage.type === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{saveMessage.text}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={
                    savingRows ||
                    !parsedJsonPreview.valid ||
                    (!parsedJsonPreview.isPdfSummaryImport &&
                      !target.pdfPath &&
                      !(parsedJsonPreview.isSummaryOnlyObject && docRows.length > 0))
                  }
                  onClick={() => void handleSaveImportedRows()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-bold text-xs cursor-pointer"
                >
                  {savingRows ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  <span>
                    {savingRows
                      ? 'सेभ हुँदैछ...'
                      : parsedJsonPreview.isPdfSummaryImport
                      ? 'PDF सारांश Turso मा सेभ गर्नुहोस्'
                      : parsedJsonPreview.isSummaryOnlyObject
                      ? 'उपदफा/दफा सारांश Turso मा सेभ गर्नुहोस्'
                      : 'पोर्टल तालिकामा सेभ गर्नुहोस्'}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </FontSizeScope>
    </div>
  );
};
