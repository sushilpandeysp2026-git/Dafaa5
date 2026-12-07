import React, { useMemo, useState, useEffect } from 'react';
import {
  FileText,
  Scale,
  CheckSquare,
  Square,
  AlertTriangle,
  Eye,
  Columns,
  Sparkles,
  Search,
  RotateCcw,
  Download,
  BookOpen,
  ArrowRight,
  Landmark,
  ShieldAlert,
  Clock,
  Layers,
  Calculator,
  Copy,
  Check,
  GitBranch,
  CheckCircle2,
  FileSpreadsheet,
  ScrollText,
  FolderTree,
  Database,
  Upload,
  Plus,
  Trash2,
  Printer,
  Edit,
} from 'lucide-react';
import type { DocumentSummary, LegalRow, StoredDafaSummaryRecord } from '../types';
import {
  PURJA_WORKFLOW_TRACKS,
  CROSS_LAW_GUARDRAILS,
  ANUSUCHI_11_CHECKLIST,
  BANK_REVENUE_INFO,
  FOLDER13_LAW_INVENTORY,
  MASTER_ANUSUCHI_CATALOG,
  STATUTORY_AREA_LIMIT_RULES,
  DEFAULT_CADASTRAL_MDB_DATA,
  type PurjaTrackId,
  type PdfCitationRef,
  type CadastralMdbRow,
} from '../data/jillaPurjaWorkflow';
import {
  PURJA_OFFICER_ROLES,
  TRACK_VERIFICATION_MATRICES,
} from '../data/jillaVerificationAndRoles';
import {
  canonicalPdfKey,
  devaDigitsToAscii,
  isAnusuchiRow,
  getDisplaySectionTitle,
  formatAnusuchiTitleClean,
} from '../utils/urlUtils';
import { buildDafaSummaryDocId } from '../utils/summaryDocIds';
import { isDirtyOrIncompleteDafaRecord } from '../utils/summarySanitizer';
import { buildRowSummarySearchText, matchesNormalizedAllTokens } from '../utils/legalSearch';
import { toDeva } from '../utils/markdownUtils';
import { FontSizeScope } from '../context/FontSizeContext';
import { FontSizeControls } from './FontSizeControls';

interface JillaSamitiPurjaPrakriyaViewProps {
  allRows: LegalRow[];
  documents: DocumentSummary[];
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>;
  onOpenPdf: (path: string, page: string, highlightText?: string) => void;
  onOpenMdSync?: (filename: string, page?: string) => void;
  onOpenModal: (row: LegalRow, contextList?: LegalRow[]) => void;
  onJumpToFolder?: (folderId: string) => void;
}

type SubViewTab =
  | 'wada'
  | 'karyapalika'
  | 'jilla'
  | 'schedules'
  | 'guardrails'
  | 'precheck'
  | 'laws';

type JillaInnerTab = 'checklist' | 'verification' | 'officers' | 'steps';

const CHECKLIST_STORAGE_KEY = 'jilla_samiti_anusuchi11_v1';
const TRACK_STEPS_STORAGE_KEY = 'jilla_samiti_track_steps_v1';
const TRACK_CHECKLIST_STORAGE_KEY = 'jilla_samiti_track_checklist_v1';

function normalizeToken(val: string): string {
  return devaDigitsToAscii((val || '').normalize('NFC'))
    .replace(/\s+/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
}

export const JillaSamitiPurjaPrakriyaView: React.FC<JillaSamitiPurjaPrakriyaViewProps> = ({
  allRows,
  documents,
  cachedDafaMap,
  onOpenPdf,
  onOpenMdSync,
  onOpenModal,
  onJumpToFolder,
}) => {
  const [subView, setSubView] = useState<SubViewTab>('wada');
  const [selectedTrackId, setSelectedTrackId] = useState<PurjaTrackId>('bhumihin-dalit');
  const [jillaInnerTab, setJillaInnerTab] = useState<JillaInnerTab>('checklist');
  const [expandedOfficerId, setExpandedOfficerId] = useState<string | null>('cdo');
  const [stepSearch, setStepSearch] = useState<string>('');
  const [phaseFilter, setPhaseFilter] = useState<string>('all');
  const [expandedSummaryCitId, setExpandedSummaryCitId] = useState<string | null>(null);
  const [trackChecklistMap, setTrackChecklistMap] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(TRACK_CHECKLIST_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(TRACK_CHECKLIST_STORAGE_KEY, JSON.stringify(trackChecklistMap));
    } catch {
      // Ignore storage quota errors
    }
  }, [trackChecklistMap]);

  // Master Anusuchi Atlas state (SubView 'schedules')
  const [catalogDocFilter, setCatalogDocFilter] = useState<string>('all');
  const [catalogPhaseFilter, setCatalogPhaseFilter] = useState<number | 'all'>('all');
  const [catalogSearch, setCatalogSearch] = useState<string>('');

  // Parcel Eligibility Gate state (Interactive Legal Conflict Checker)
  const [gateCategory, setGateCategory] = useState<'dalit' | 'sukumbasi' | 'abyabasthit'>('abyabasthit');
  const [gateBefore2066, setGateBefore2066] = useState<'yes' | 'no'>('yes');
  const [gateLandZone, setGateLandZone] = useState<
    'normal' | 'gauchar_approved' | 'prohibited_hazard' | 'forest_covered'
  >('normal');
  const [gateLandUseMismatch, setGateLandUseMismatch] = useState<'aligned' | 'needs_change'>('aligned');
  const [gateCopied, setGateCopied] = useState<boolean>(false);

  // Interactive Revenue Calculator (अध्यादेश २०८३-०६-२७ दफा ५२ग(३): कृषि ७% / आवास १२%)
  const [calcPurpose, setCalcPurpose] = useState<'krishi' | 'aawas'>('krishi');
  const [calcValuation, setCalcValuation] = useState<string>('500000');
  const [voucherCopied, setVoucherCopied] = useState<boolean>(false);

  // Law coordination category and search filter state (SubView 'laws')
  const [lawCategoryFilter, setLawCategoryFilter] = useState<'all' | 'प्राथमिक' | 'पूरक' | 'निर्देशिका'>('all');
  const [lawSearch, setLawSearch] = useState<string>('');

  // Statutory Area Limits state (SubView 'precheck')
  const [areaCategoryFilter, setAreaCategoryFilter] = useState<'all' | 'दलित/सुकुम्बासी' | 'अव्यवस्थित'>('all');

  // Committee Minute Draft & MDB Cadastral Attribute Table State (SubView 'precheck')
  const CADASTRAL_MDB_STORAGE_KEY = 'jilla_samiti_cadastral_mdb_v1';

  const [minuteDistrict, setMinuteDistrict] = useState<string>('कञ्चनपुर');
  const [minuteMeetingNo, setMinuteMeetingNo] = useState<string>('१४');
  const [minuteDate, setMinuteDate] = useState<string>('२०८३-०६-२८');
  const [minuteTime, setMinuteTime] = useState<string>('दिनको १:०० बजे');
  const [minuteVenue, setMinuteVenue] = useState<string>('जिल्ला भूमि समस्या समाधान समितिको सभाकक्ष, महेन्द्रनगर');
  const [minuteCdoName, setMinuteCdoName] = useState<string>('नारायणप्रसाद सापकोटा');
  const [minuteMemberSecName, setMinuteMemberSecName] = useState<string>('कृष्णबहादुर श्रेष्ठ');
  const [minuteLocalLevelName, setMinuteLocalLevelName] = useState<string>('पुनर्वास नगरपालिका');
  const [minuteWardNo, setMinuteWardNo] = useState<string>('२');
  const [minuteProposalSubject, setMinuteProposalSubject] = useState<string>(
    'डिजिटल नापनक्सा (MDB Attribute Table) बमोजिम कित्ताहरूको लगत स्वीकृति, अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) पूर्व-परीक्षण र लालपुर्जा वितरण सम्बन्धमा'
  );
  const [minuteCopied, setMinuteCopied] = useState<boolean>(false);

  // Cadastral MDB Attribute Table State
  const [mdbRows, setMdbRows] = useState<CadastralMdbRow[]>(() => {
    if (typeof window === 'undefined') return DEFAULT_CADASTRAL_MDB_DATA;
    try {
      const raw = window.localStorage.getItem(CADASTRAL_MDB_STORAGE_KEY);
      if (!raw) return DEFAULT_CADASTRAL_MDB_DATA;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_CADASTRAL_MDB_DATA;
    } catch {
      return DEFAULT_CADASTRAL_MDB_DATA;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(CADASTRAL_MDB_STORAGE_KEY, JSON.stringify(mdbRows));
    } catch {
      // Ignore storage errors
    }
  }, [mdbRows]);

  const [mdbSearch, setMdbSearch] = useState<string>('');
  const [showMdbTable, setShowMdbTable] = useState<boolean>(true);
  const [showAddMdbModal, setShowAddMdbModal] = useState<boolean>(false);
  const [showPrintModal, setShowPrintModal] = useState<boolean>(false);

  // New Parcel Form State
  const [newParcelNo, setNewParcelNo] = useState<string>('');
  const [newSheetNo, setNewSheetNo] = useState<string>('०२८-११४५-०३');
  const [newWardNo, setNewWardNo] = useState<string>('२');
  const [newAreaSqm, setNewAreaSqm] = useState<string>('१५०.००');
  const [newAreaLocal, setNewAreaLocal] = useState<string>('०-४-३-०');
  const [newLandClass, setNewLandClass] = useState<'आवास' | 'कृषि'>('आवास');
  const [newOwnerName, setNewOwnerName] = useState<string>('');
  const [newRelativeName, setNewRelativeName] = useState<string>('');
  const [newCitizenshipNo, setNewCitizenshipNo] = useState<string>('');
  const [newCategory, setNewCategory] = useState<
    'भूमिहीन दलित' | 'भूमिहीन सुकुम्बासी' | 'अव्यवस्थित बसोबासी' | 'विगतका आयोगका बाँकी काम'
  >('भूमिहीन दलित');
  const [newGovtValuation, setNewGovtValuation] = useState<number>(0);
  const [newRevenueAmount, setNewRevenueAmount] = useState<number>(0);
  const [newVoucherNo, setNewVoucherNo] = useState<string>('निःशुल्क');
  const [newBoundaries, setNewBoundaries] = useState<string>('पूर्व: बाटो, पश्चिम: ऐलानी, उत्तर: कित्ता, दक्षिण: बाटो');
  const [newControlPoint, setNewControlPoint] = useState<string>('E: 412380.00, N: 3189450.00');

  // Per-track step completion checkboxes persisted in localStorage
  const [completedStepIds, setCompletedStepIds] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(TRACK_STEPS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(TRACK_STEPS_STORAGE_KEY, JSON.stringify(completedStepIds));
    } catch {
      // Ignore storage quota errors
    }
  }, [completedStepIds]);

  // Anusuchi-11 20-point Checklist state persisted in localStorage
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [municipalityNote, setMunicipalityNote] = useState<string>('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checkedMap));
    } catch {
      // Ignore storage quota errors
    }
  }, [checkedMap]);

  const activeTrack = useMemo(
    () => PURJA_WORKFLOW_TRACKS.find(t => t.id === selectedTrackId) || PURJA_WORKFLOW_TRACKS[0],
    [selectedTrackId]
  );

  const activeVerificationBundle = useMemo(
    () => TRACK_VERIFICATION_MATRICES[selectedTrackId],
    [selectedTrackId]
  );

  const wadaVerificationRows = useMemo(
    () => activeVerificationBundle.matrix.filter(m => m.officeTier === 'वडा स्तर'),
    [activeVerificationBundle]
  );

  const karyapalikaVerificationRows = useMemo(
    () => activeVerificationBundle.matrix.filter(m => m.officeTier === 'कार्यपालिका स्तर'),
    [activeVerificationBundle]
  );

  const trackChecklistDoneCount = useMemo(
    () => activeVerificationBundle.trackChecklistItems.filter(i => trackChecklistMap[i.id]).length,
    [activeVerificationBundle, trackChecklistMap]
  );

  // Pre-index allRows by canonical PDF key (O(1) lookup per citation instead of scanning 4,600+ rows on every render)
  const rowsByCanonMap = useMemo(() => {
    const map = new Map<string, LegalRow[]>();
    for (const r of allRows) {
      const key = canonicalPdfKey(r.pdf_name || r.pdf_path);
      if (!key) continue;
      let bucket = map.get(key);
      if (!bucket) {
        bucket = [];
        map.set(key, bucket);
      }
      bucket.push(r);
    }
    return map;
  }, [allRows]);

  // Pre-index clean cached Dafa summaries by canonical PDF key + section/anusuchi for fallback O(1) lookup
  const cleanDafaFallbackMap = useMemo(() => {
    const map = new Map<string, StoredDafaSummaryRecord>();
    if (!cachedDafaMap || cachedDafaMap.size === 0) return map;
    for (const rec of cachedDafaMap.values()) {
      if (isDirtyOrIncompleteDafaRecord(rec)) continue;
      const rCanon = canonicalPdfKey(rec.pdfName || rec.pdfPath);
      if (!rCanon) continue;
      const key = `${rCanon}||${(rec.sectionId || '').trim()}||${(rec.anusuchiId || '').trim()}`;
      if (!map.has(key)) {
        map.set(key, rec);
      }
    }
    return map;
  }, [cachedDafaMap]);

  // Fast doc resolver supporting both contiguous and multi-word token matching (excludes Folder 9 Sangalo)
  const resolveDocumentByHint = useMemo(() => {
    const pickBest = (matches: DocumentSummary[]): DocumentSummary | undefined => {
      const nonSangalo = matches.filter(
        m => !(m.filename || '').includes('कार्यादेशको संगालो')
      );
      const pool = nonSangalo.length > 0 ? nonSangalo : matches;
      if (pool.length === 0) return undefined;
      return (
        pool.find(m => m.folderId === '११.') ||
        pool.find(m => m.folderId === '९.') ||
        pool.find(m => m.folderId === '१२.') ||
        pool.find(m => m.folderId === '४.') ||
        pool[0]
      );
    };

    return (docHint?: string): DocumentSummary | undefined => {
      if (!docHint) return undefined;
      const hintNorm = devaDigitsToAscii(docHint.normalize('NFC')).trim();
      const exactMatches = documents.filter(d => {
        const fname = devaDigitsToAscii((d.filename || '').normalize('NFC'));
        const fpath = devaDigitsToAscii((d.path || '').normalize('NFC'));
        return fname.includes(hintNorm) || fpath.includes(hintNorm);
      });
      if (exactMatches.length > 0) return pickBest(exactMatches);

      const words = hintNorm.split(/\s+/).filter(Boolean);
      if (words.length <= 1) return undefined;
      const wordMatches = documents.filter(d => {
        const combined = devaDigitsToAscii(
          `${d.filename || ''} ${d.path || ''}`.normalize('NFC')
        );
        return words.every(w => combined.includes(w));
      });
      return pickBest(wordMatches);
    };
  }, [documents]);

  // O(1) LegalRow + Clean Dafa Summary resolver for any PdfCitationRef
  const resolveCitation = useMemo(() => {
    return (
      cit: PdfCitationRef
    ): {
      doc?: DocumentSummary;
      row?: LegalRow;
      summary?: StoredDafaSummaryRecord;
      pdfPath: string;
      targetPage: string;
      highlightText: string;
    } => {
      const doc = resolveDocumentByHint(cit.docHint);
      const docCanon = doc ? canonicalPdfKey(doc.filename || doc.path) : '';

      let candidateRows = docCanon ? rowsByCanonMap.get(docCanon) || [] : [];
      if (candidateRows.length === 0 && cit.docHint) {
        const hintWords = devaDigitsToAscii(cit.docHint.normalize('NFC'))
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        candidateRows = allRows.filter(r => {
          const nameNorm = devaDigitsToAscii((r.pdf_name || '').normalize('NFC'));
          return hintWords.every(w => nameNorm.includes(w));
        });
      }

      const targetNorm = normalizeToken(cit.targetSectionOrAnu);
      const wantsAnu = cit.targetSectionOrAnu.includes('अनुसूची');

      const matchedRow =
        candidateRows.find(r => {
          if (wantsAnu) {
            return normalizeToken(r.anusuchi_id || '') === targetNorm;
          }
          return !isAnusuchiRow(r) && normalizeToken(r.section_id || '') === targetNorm;
        }) ||
        candidateRows.find(r => {
          if (wantsAnu) {
            return normalizeToken(r.anusuchi_id || '').includes(targetNorm);
          }
          const secNorm = normalizeToken(r.section_id || '');
          return (
            !isAnusuchiRow(r) &&
            (secNorm.startsWith(targetNorm) ||
              normalizeToken(r.title_name || '').startsWith(targetNorm))
          );
        });

      let summary: StoredDafaSummaryRecord | undefined;
      if (matchedRow && cachedDafaMap && cachedDafaMap.size > 0) {
        const direct = cachedDafaMap.get(buildDafaSummaryDocId(matchedRow));
        if (direct && !isDirtyOrIncompleteDafaRecord(direct)) {
          summary = direct;
        } else {
          const rCanon = canonicalPdfKey(matchedRow.pdf_name || matchedRow.pdf_path);
          if (rCanon) {
            const fbKey = `${rCanon}||${(matchedRow.section_id || '').trim()}||${(
              matchedRow.anusuchi_id || ''
            ).trim()}`;
            summary = cleanDafaFallbackMap.get(fbKey);
          }
        }
      }

      const pdfPath = doc?.path || matchedRow?.pdf_path || '';
      const targetPage =
        (matchedRow
          ? isAnusuchiRow(matchedRow)
            ? matchedRow.anusuchi_print_page || matchedRow.title_page
            : matchedRow.title_page
          : '') ||
        cit.fallbackPage ||
        '1';

      const highlightText = matchedRow
        ? isAnusuchiRow(matchedRow)
          ? matchedRow.anusuchi_id || matchedRow.anusuchi_title || cit.targetSectionOrAnu
          : matchedRow.title_name || matchedRow.section_id || cit.targetSectionOrAnu
        : cit.targetSectionOrAnu;

      return { doc, row: matchedRow, summary, pdfPath, targetPage, highlightText };
    };
  }, [allRows, rowsByCanonMap, cachedDafaMap, cleanDafaFallbackMap, resolveDocumentByHint]);

  const isStepSubView = subView === 'wada' || subView === 'karyapalika' || subView === 'jilla';

  const currentTierSteps = useMemo(() => {
    if (subView === 'wada') return activeTrack.wadaSteps || [];
    if (subView === 'karyapalika') return activeTrack.karyapalikaSteps || [];
    if (subView === 'jilla') return activeTrack.jillaSteps || [];
    return activeTrack.steps || [];
  }, [subView, activeTrack]);

  const filteredSteps = useMemo(() => {
    const q = stepSearch.trim();
    return currentTierSteps.filter(step => {
      if (phaseFilter !== 'all' && step.phase !== phaseFilter) return false;
      if (!q) return true;
      const linkedSummaries = [...step.formsAndSchedules, ...step.legalAuthorities].map(cit => {
        const res = resolveCitation(cit);
        return buildRowSummarySearchText(res.summary);
      });
      const haystack = [
        step.stepNo,
        step.phase,
        step.title,
        step.responsibleBody,
        step.deadlineOrLimit,
        step.whatToDo,
        step.conflictGuard || '',
        ...step.requiredDocs,
        ...step.formsAndSchedules.map(f => f.label),
        ...step.legalAuthorities.map(a => a.label),
        ...linkedSummaries,
      ].join(' ');
      return matchesNormalizedAllTokens(haystack, q);
    });
  }, [currentTierSteps, phaseFilter, stepSearch, resolveCitation]);

  const uniquePhases = useMemo(
    () => Array.from(new Set(currentTierSteps.map(s => s.phase))),
    [currentTierSteps]
  );

  const completedChecklistCount = useMemo(
    () => ANUSUCHI_11_CHECKLIST.filter(item => checkedMap[item.sn]).length,
    [checkedMap]
  );

  const trackCompletionCount = useMemo(
    () => activeTrack.steps.filter(s => completedStepIds[s.id]).length,
    [activeTrack, completedStepIds]
  );

  const tierCompletionCount = useMemo(
    () => currentTierSteps.filter(s => completedStepIds[s.id]).length,
    [currentTierSteps, completedStepIds]
  );

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim();
    return MASTER_ANUSUCHI_CATALOG.filter(item => {
      if (catalogDocFilter !== 'all' && item.docShortTag !== catalogDocFilter) return false;
      if (catalogPhaseFilter !== 'all' && item.phaseOrder !== catalogPhaseFilter) return false;
      if (!q) return true;
      const hay = [
        item.anusuchiNo,
        item.docShortTag,
        item.title,
        item.dafaRef,
        item.phaseName,
        item.usedBy,
        item.responsible,
        item.beforeStep,
        item.afterStep,
      ].join(' ');
      return matchesNormalizedAllTokens(hay, q);
    });
  }, [catalogDocFilter, catalogPhaseFilter, catalogSearch]);

  const parsedValuation = useMemo(() => {
    const ascii = devaDigitsToAscii(calcValuation).replace(/[^0-9.]/g, '');
    const n = Number(ascii);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [calcValuation]);

  const calculatedFee = useMemo(() => {
    const rate = calcPurpose === 'krishi' ? 0.07 : 0.12;
    return Math.round(parsedValuation * rate);
  }, [calcPurpose, parsedValuation]);

  // Interactive Parcel Gate evaluation strictly grounded in 2083 Ordinance & Act
  const gateResult = useMemo(() => {
    if (gateCategory === 'abyabasthit' && gateBefore2066 === 'no') {
      return {
        status: 'blocked' as const,
        heading: 'जग्गा उपलब्ध गराउन नमिल्ने (२०६६ माघ २८ पछिको बसोबास)',
        explanation:
          'भूमि सम्बन्धी ऐन, २०२१ को दफा ५२ग(१०) (अध्यादेश २०८३-०६-२७ द्वारा संशोधित) अनुसार संवत् २०६६ साल माघ २८ गतेभन्दा पछि सरकारी वा सार्वजनिक जग्गामा बसेको आधारमा अव्यवस्थित बसोबासीको रूपमा जग्गा उपलब्ध गराउन कानुनी रूपमा पूर्ण रोक छ।',
        nextAction:
          'यस्तो निवेदन पहिचान तथा प्रमाणीकरण चरणमै अस्वीकृत गरी अभिलेख राख्ने — अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) बुँदा १५।',
        citDocHint: 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश',
        citSec: '३(५२ग)',
        citPage: '६',
      };
    }

    if (gateLandZone === 'forest_covered') {
      return {
        status: 'blocked' as const,
        heading: 'हाल रूखबिरुवाले ढाकिएको वन क्षेत्रमा पुर्जा वितरण निषेधित',
        explanation:
          'दफा ५२ख(४)(ग) (अध्यादेश २०८३-०६-२७) अनुसार हाल रूख बिरूवाले ढाकिएको वनको जग्गा वितरण गर्न मिल्दैन। तर यदि २०६६ माघ २८ अघिको आवाद कमोतको पुनः नक्साङ्कन वा मध्यवर्ती क्षेत्र दफा ३ख(८) अन्तर्गत गैर-वन ठहरिने अवस्था भए डिभिजन वन कार्यालयसँग अलग समन्वय आवश्यक हुन्छ।',
        nextAction: 'जिल्ला समितिले डिभिजन वन कार्यालयबाट वन क्षेत्र यकिन नगरी दर्ता निर्णय नगर्ने; भूमिहीन दलित/सुकुम्बासी भए दफा ५२ख(४क) बमोजिम अन्यत्रै स्थानान्तरण गर्ने।',
        citDocHint: 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश',
        citSec: '३(५२ख-४)',
        citPage: '४',
      };
    }

    if (gateLandZone === 'prohibited_hazard') {
      if (gateCategory === 'dalit' || gateCategory === 'sukumbasi') {
        return {
          status: 'relocate' as const,
          heading: 'सोही स्थानमा पुर्जा नबाँडी सुरक्षित वैकल्पिक जग्गामा स्थानान्तरण गर्नुपर्ने (दफा ५२ख(४क))',
          explanation:
            'दफा ५२ख(४क) अनुसार नदी किनार, तालतलैयाको किनार, सडक मापदण्डभित्र वा जोखिमयुक्त स्थानमा बसिरहेका भूमिहीन दलित वा सुकुम्बासीलाई सोही जोखिम स्थानमा पुर्जा नदिई अन्यत्रै सुरक्षित स्थानमा बसोबासको व्यवस्था मिलाउनुपर्ने कानुनी बाध्यता छ।',
          nextAction: 'स्थानीय तहबाट कार्यविधि दफा ३(३)(घ) अनुसार वैकल्पिक जग्गाको विवरण माग गरी सुरक्षित जग्गामा नापनक्सा र पुर्जा प्रक्रिया अघि बढाउने।',
          citDocHint: 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश',
          citSec: '३(५२ख-४)',
          citPage: '४',
        };
      }
      return {
        status: 'blocked' as const,
        heading: 'नदी, ताल, सडक सीमा वा जोखिमयुक्त क्षेत्रको जग्गा उपलब्ध गराउन नमिल्ने',
        explanation:
          'भूमि ऐन दफा ५२ख(४)(ग) बमोजिम सार्वजनिक जग्गा, नदी/खोला/नहर किनार, जोखिमयुक्त स्थान र सडक सीमाभित्रको जग्गा अव्यवस्थित बसोबासीको नाममा दर्ता गरी पुर्जा दिन पाइँदैन।',
        nextAction: 'सुरु नापीमा गौचर/हाट/बजार भई हाल उपयोग नभएको अपवाद प्रमाणित नभएसम्म दर्ता प्रक्रिया रोक्ने।',
        citDocHint: 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश',
        citSec: '३(५२ख-४)',
        citPage: '४',
      };
    }

    if (gateLandZone === 'gauchar_approved') {
      return {
        status: 'conditional' as const,
        heading: 'अपवाद शर्त पूरा भएकाले पुर्जा प्रक्रिया अघि बढाउन सकिने (गौचर/हाट/बजार अपवाद)',
        explanation:
          'अध्यादेश २०८३-०६-२७ दफा ३(५२ख-४) को प्रतिबन्धात्मक वाक्यांश अनुसार सुरु नापी क्षेत्रीय किताबमा गौचर, हाट, हाटघाट वा बजार उल्लेख भई दफा ५२ग अवधिअगावैदेखि घरटहरा बनाई आवाद कमोत गरेको र हाल सो प्रयोजनमा उपयोग नभएको भनी स्थानीय कार्यपालिकाको किटानी निर्णय प्राप्त भएमा जग्गा उपलब्ध गराउन बाधा पर्दैन।',
        nextAction:
          gateLandUseMismatch === 'needs_change'
            ? 'भूउपयोग ऐन दफा ८(२क) बमोजिम स्थानीय भूउपयोग परिषद्बाट एकपटकको भूउपयोग परिवर्तन निर्णय समेत संलग्न गरी नापनक्सा र अनुसूची-४ (जग्गा उपलब्ध गराउने कार्यविधि) हकदाबी सूचना जारी गर्ने।'
            : 'कार्यपालिकाको किटानी निर्णय मिसिलमा संलग्न राखी अनुसूची-४ (जग्गा उपलब्ध गराउने कार्यविधि) को ७ दिने हकदाबी सूचना र दर्ता प्रक्रिया अगाडि बढाउने।',
        citDocHint: 'भूमि सम्बन्धी केही नेपाल ऐन संशोधन गर्ने अध्यादेश',
        citSec: '३(५२ख-४)',
        citPage: '४',
      };
    }

    return {
      status: gateLandUseMismatch === 'needs_change' ? ('conditional' as const) : ('allowed' as const),
      heading:
        gateLandUseMismatch === 'needs_change'
          ? 'स्थानीय भूउपयोग परिषद्‌बाट उपयोग परिवर्तन (दफा ८(२क)) पछि पुर्जा दिन मिल्ने'
          : 'प्राथमिक र प्रचलित कानून बमोजिम पुर्जा प्रक्रिया अगाडि बढाउन मिल्ने',
      explanation:
        gateCategory === 'abyabasthit'
          ? '२०६६ माघ २८ अघिको आवाद कमोत र गैर-निषेधित क्षेत्र यकिन भएकोले नापजाँच, अनुसूची-४ (जग्गा उपलब्ध गराउने कार्यविधि) हकदाबी र अध्यादेश दफा ५२ग(३) अनुसार कृषि ७% / आवास १२% दस्तुर रा.वा.बैं. खातामा दाखिला गराई लालपुर्जा जारी गर्न सकिन्छ।'
          : 'योग्य भूमिहीन परिवारको तीनपुस्ते भूमि प्रशासन अभिलेख भिडान, नापजाँच, अनुसूची-४ (जग्गा उपलब्ध गराउने कार्यविधि) हकदाबी र अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) चेकलिस्ट पूरा गरी निःशुल्क लालपुर्जा जारी गर्न सकिन्छ।',
      nextAction:
        gateLandUseMismatch === 'needs_change'
          ? 'भूउपयोग ऐन दफा ८(२क) अनुसार स्थानीय भूउपयोग परिषद्‌बाट भूउपयोग परिवर्तन स्वीकृति लिएपछि मात्र अनुसूची-५ (जग्गा उपलब्ध गराउने कार्यविधि) फिल्डबुक र अनुसूची-९/१० (जग्गा उपलब्ध गराउने कार्यविधि) स्रेस्ता/पुर्जा तयार गर्ने।'
          : 'अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) को २० बुँदे चेकलिस्ट रूजु गरी पुर्जा वितरण र ३० दिनभित्र भूमि प्रशासन कार्यालयमा अद्यावधिक (१० वर्ष रोक्का) गराउने।',
      citDocHint: 'जग्गा उपलब्ध गराउने सम्बन्धि कार्यविधि',
      citSec: '७.',
      citPage: '८',
    };
  }, [gateCategory, gateBefore2066, gateLandZone, gateLandUseMismatch]);

  const filteredLaws = useMemo(() => {
    const q = lawSearch.trim();
    return FOLDER13_LAW_INVENTORY.filter(item => {
      if (lawCategoryFilter !== 'all' && item.priority !== lawCategoryFilter) return false;
      if (!q) return true;
      const hay = `${item.title} ${item.roleInPurja} ${item.priority} ${item.docHint || ''}`;
      return matchesNormalizedAllTokens(hay, q);
    });
  }, [lawCategoryFilter, lawSearch]);

  const filteredAreaLimits = useMemo(() => {
    return STATUTORY_AREA_LIMIT_RULES.filter(item => {
      if (areaCategoryFilter === 'दलित/सुकुम्बासी' && !item.category.includes('दलित')) return false;
      if (areaCategoryFilter === 'अव्यवस्थित' && !item.category.includes('अव्यवस्थित')) return false;
      return true;
    });
  }, [areaCategoryFilter]);

  const mdbTotals = useMemo(() => {
    let totalParcels = mdbRows.length;
    let totalAreaSqm = 0;
    let totalRevenue = 0;
    for (const r of mdbRows) {
      const nArea = parseFloat(devaDigitsToAscii(r.areaSqm)) || 0;
      totalAreaSqm += nArea;
      totalRevenue += r.revenueAmount || 0;
    }
    return {
      totalParcels,
      totalAreaSqm: totalAreaSqm.toFixed(2),
      totalRevenue,
    };
  }, [mdbRows]);

  const filteredMdbRows = useMemo(() => {
    const q = mdbSearch.trim();
    if (!q) return mdbRows;
    return mdbRows.filter(r => {
      const hay = [
        r.parcelNo,
        r.sheetNo,
        r.wardNo,
        r.areaSqm,
        r.areaLocal,
        r.landClass,
        r.ownerName,
        r.relativeName,
        r.citizenshipNo,
        r.category,
        r.voucherNo,
        r.boundaries,
        r.controlPoint,
        r.status,
      ].join(' ');
      return matchesNormalizedAllTokens(hay, q);
    });
  }, [mdbRows, mdbSearch]);

  const handleExportMdbCsv = () => {
    const headers = [
      'क्र.सं.',
      'कित्ता नं.',
      'सिट नं.',
      'वडा नं.',
      'क्षेत्रफल (वर्गमिटर)',
      'स्थानीय क्षेत्रफल',
      'जग्गा किसिम',
      'लाभग्राहीको नाम',
      'तीनपुस्ते (बाबु/पतिको नाम)',
      'नागरिकता नं. र जिल्ला',
      'वर्ग',
      'सरकारी मूल्याङ्कन (रु.)',
      'राजश्व दर',
      'राजश्व रकम (रु.)',
      'भौचर नं. र बैंक',
      'चारकिल्ला',
      'GIS/GPS नियन्त्रण बिन्दु',
      'स्थिति',
    ];
    const lines = [headers.join(',')];
    mdbRows.forEach((r, idx) => {
      lines.push(
        [
          `"${idx + 1}"`,
          `"${r.parcelNo}"`,
          `"${r.sheetNo}"`,
          `"${r.wardNo}"`,
          `"${r.areaSqm}"`,
          `"${r.areaLocal}"`,
          `"${r.landClass}"`,
          `"${r.ownerName.replace(/"/g, '""')}"`,
          `"${r.relativeName.replace(/"/g, '""')}"`,
          `"${r.citizenshipNo.replace(/"/g, '""')}"`,
          `"${r.category}"`,
          `"${r.govtValuation}"`,
          `"${r.revenueRate}"`,
          `"${r.revenueAmount}"`,
          `"${r.voucherNo.replace(/"/g, '""')}"`,
          `"${r.boundaries.replace(/"/g, '""')}"`,
          `"${r.controlPoint.replace(/"/g, '""')}"`,
          `"${r.status}"`,
        ].join(',')
      );
    });
    const bom = '\uFEFF';
    const blob = new Blob([bom + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Cadastral_MDB_Attribute_Table_${minuteDistrict}_Ward${minuteWardNo}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportCsv = (file: File) => {
    const reader = new FileReader();
    reader.onload = e => {
      const text = e.target?.result as string;
      if (!text) return;
      try {
        const rows = text.split(/\r?\n/).filter(l => l.trim().length > 0);
        if (rows.length < 2) return;
        const parsedRows: CadastralMdbRow[] = [];
        for (let i = 1; i < rows.length; i++) {
          const cols = rows[i].split(',').map(c => c.trim().replace(/^["']|["']$/g, ''));
          if (cols.length >= 7) {
            parsedRows.push({
              id: `imported-${Date.now()}-${i}`,
              parcelNo: cols[1] || cols[0] || `${i}`,
              sheetNo: cols[2] || '०२८-११४५',
              wardNo: cols[3] || minuteWardNo,
              areaSqm: cols[4] || '१००.००',
              areaLocal: cols[5] || '०-४-०-०',
              landClass: (cols[6] === 'कृषि' ? 'कृषि' : 'आवास') as 'कृषि' | 'आवास',
              ownerName: cols[7] || `लाभग्राही ${i}`,
              relativeName: cols[8] || '',
              citizenshipNo: cols[9] || '',
              category: (cols[10] || 'भूमिहीन दलित') as any,
              govtValuation: Number(cols[11]) || 0,
              revenueRate: cols[12] || 'निःशुल्क',
              revenueAmount: Number(cols[13]) || 0,
              voucherNo: cols[14] || 'निःशुल्क',
              boundaries: cols[15] || '',
              controlPoint: cols[16] || '',
              status: 'प्रमाणित',
            });
          }
        }
        if (parsedRows.length > 0) {
          setMdbRows(parsedRows);
        }
      } catch (err) {
        console.error('Failed to parse CSV:', err);
      }
    };
    reader.readAsText(file);
  };

  const handleAddNewParcel = () => {
    if (!newParcelNo.trim() || !newOwnerName.trim()) return;
    const item: CadastralMdbRow = {
      id: `parcel-${Date.now()}`,
      parcelNo: newParcelNo.trim(),
      sheetNo: newSheetNo.trim() || '०२८-११४५-०३',
      wardNo: newWardNo.trim() || minuteWardNo,
      areaSqm: newAreaSqm.trim() || '१००.००',
      areaLocal: newAreaLocal.trim() || '०-४-०-०',
      landClass: newLandClass,
      ownerName: newOwnerName.trim(),
      relativeName: newRelativeName.trim() || '—',
      citizenshipNo: newCitizenshipNo.trim() || '—',
      category: newCategory,
      govtValuation: Number(newGovtValuation) || 0,
      revenueRate: newCategory === 'अव्यवस्थित बसोबासी' ? (newLandClass === 'कृषि' ? '७%' : '१२%') : 'निःशुल्क',
      revenueAmount: Number(newRevenueAmount) || 0,
      voucherNo: newVoucherNo.trim() || (newCategory === 'अव्यवस्थित बसोबासी' ? 'बैंक भौचर' : 'निःशुल्क'),
      boundaries: newBoundaries.trim() || '—',
      controlPoint: newControlPoint.trim() || '—',
      status: 'प्रमाणित',
    };
    setMdbRows(prev => [item, ...prev]);
    setNewParcelNo('');
    setNewOwnerName('');
    setNewRelativeName('');
    setNewCitizenshipNo('');
    setShowAddMdbModal(false);
  };

  const handleDeleteParcel = (id: string) => {
    setMdbRows(prev => prev.filter(r => r.id !== id));
  };

  const handleResetToDefaultMdb = () => {
    setMdbRows(DEFAULT_CADASTRAL_MDB_DATA);
  };

  const minuteDraftText = useMemo(() => {
    const purposeLabel = calcPurpose === 'krishi' ? 'कृषि प्रयोजन' : 'आवास प्रयोजन';
    const feeDetail =
      gateCategory === 'abyabasthit'
        ? `अध्यादेश २०८३-०६-२७ को दफा ५२ग(३) बमोजिम ${purposeLabel}का लागि न्यूनतम मूल्याङ्कन रु. ${toDeva(parsedValuation.toLocaleString('en-IN'))}/- को ${calcPurpose === 'krishi' ? '७%' : '१२%'} ले हुन आउने राजश्व रकम रु. ${toDeva(calculatedFee.toLocaleString('en-IN'))}/- राष्ट्रिय वाणिज्य बैंक खाता नं. ${BANK_REVENUE_INFO.accountNumber} (राजश्व संकेत: ${BANK_REVENUE_INFO.revenueCode}) मा दाखिला भएको सक्कल भौचर प्राप्त`
        : 'भूमि सम्बन्धी ऐन २०२१ को दफा ५२क/५२ख बमोजिम निःशुल्क (०% दस्तुर)';

    const checkSummary =
      completedChecklistCount === 20
        ? 'अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिमको २० बुँदे पूर्व-जाँच चेकलिस्टका सम्पूर्ण बुँदाहरू शतप्रतिशत रुजु भई प्रमाणित'
        : `अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिमको २० बुँदे पूर्व-जाँच चेकलिस्टका ${toDeva(completedChecklistCount)} बुँदा रुजु भएको`;

    // Format Cadastral MDB Table for ASCII / Unicode Document insertion
    const mdbTableLines = [
      `| क्र.सं. | कित्ता नं. | सिट नं. | वडा | क्षेत्रफल (वर्गमि./स्थानीय) | किसिम | लाभग्राहीको नाम | बाबु/पतिको नाम | ना.प्र.नं. | वर्ग | राजश्व (रु.) / भौचर नं. | स्थिति |`,
      `|---|---|---|---|---|---|---|---|---|---|---|---|`,
      ...mdbRows.map((r, idx) => {
        return `| ${toDeva(idx + 1)} | ${r.parcelNo} | ${r.sheetNo} | ${toDeva(r.wardNo)} | ${toDeva(r.areaSqm)} व.मि. (${r.areaLocal}) | ${r.landClass} | ${r.ownerName} | ${r.relativeName} | ${r.citizenshipNo} | ${r.category} | ${r.revenueAmount > 0 ? `रु. ${toDeva(r.revenueAmount.toLocaleString('en-IN'))} (${r.voucherNo})` : r.voucherNo} | ${r.status} |`;
      }),
    ];

    const lines = [
      `नेपाल सरकार`,
      `भूमि व्यवस्था, सहकारी तथा गरिबी निवारण मन्त्रालय`,
      `राष्ट्रिय भूमि आयोग`,
      `जिल्ला भूमि समस्या समाधान समिति, ${minuteDistrict}`,
      `----------------------------------------------------------------------------------------------------`,
      `बैठकको निर्णय पुस्तिका (MINUTE RESOLUTION)`,
      `बैठक नम्बर: ${toDeva(minuteMeetingNo)}`,
      `निर्णय मिति: ${minuteDate} (${minuteTime})`,
      `बैठक स्थान: ${minuteVenue}`,
      `स्थानीय तह तथा वडा: ${minuteLocalLevelName}, वडा नं. ${toDeva(minuteWardNo)}`,
      ``,
      `उपस्थिति (गठन आदेश, २०८१ दफा ८ बमोजिम):`,
      `१. श्री ................................, अध्यक्ष — जिल्ला भूमि समस्या समाधान समिति`,
      `२. श्री ${minuteCdoName}, प्रमुख जिल्ला अधिकारी (वा जि.प्र.का. प्रतिनिधि) — सदस्य`,
      `३. श्री ${minuteMemberSecName}, प्रमुख नापी अधिकृत (नापी कार्यालय) — सदस्य-सचिव`,
      `४. श्री प्रमुख, भूमि प्रशासन (मालपोत) कार्यालय — सदस्य`,
      `५. श्री डिभिजनल वन अधिकृत, डिभिजन वन कार्यालय — सदस्य`,
      `६. श्री जिल्ला समन्वय अधिकारी, जिल्ला समन्वय समिति — सदस्य`,
      `७. श्री नेपाल सरकारबाट मनोनीत विज्ञ सहित ३ सदस्य — सदस्य`,
      ``,
      `आमन्त्रित:`,
      `१. श्री नगर/गाउँपालिका प्रमुख, ${minuteLocalLevelName}`,
      `२. श्री वडा अध्यक्ष, वडा नं. ${toDeva(minuteWardNo)}, ${minuteLocalLevelName}`,
      `३. श्री नापी अधिकृत (जिल्ला समिति नापी टोली / स्थायी नापी कार्यालय रूजु भिडान प्रतिनिधि)`,
      `४. श्री अमीन / सर्भेक्षक (जिल्ला समिति नापी टोली तथा स्थायी नापी कार्यालय रूजु भिडान प्रतिनिधि)`,
      `----------------------------------------------------------------------------------------------------`,
      `कार्यसूची तथा प्रस्तावहरू (MEETING AGENDAS):`,
      `प्रस्ताव नं. १: ${minuteProposalSubject}`,
      `प्रस्ताव नं. २: अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिमको २० बुँदे पूर्व-परीक्षण चेकलिस्ट प्रमाणीकरण सम्बन्धमा।`,
      `प्रस्ताव नं. ३: नेपाल राज्यभर अन्यत्र कतै घरजग्गा नभएको यकिन तथा ७ दिने र १५ दिने सार्वजनिक दाबी विरोधमा कुनै हकदाबी नपरेको पुष्टीकरण सम्बन्धमा।`,
      `प्रस्ताव नं. ४: अव्यवस्थित बसोबासीको हकमा दफा ५२ग(३) बमोजिम ७% कृषि वा १२% आवास राजश्व दाखिल भौचर रुजु तथा भूमिहीन दलित र सुकुम्बासीको हकमा निःशुल्क जग्गा स्वीकृति सम्बन्धमा।`,
      `प्रस्ताव नं. ५: जग्गाधनी दर्ता प्रमाणपुर्जा (लालपुर्जा) वितरण, मालपोत स्रेस्ता हस्तान्तरण — अनुसूची-९ (जग्गा उपलब्ध गराउने कार्यविधि) र अनुसूची-१० (जग्गा उपलब्ध गराउने कार्यविधि) तथा मालपोत ऐन २०३४ को दफा ८ग बमोजिम १० वर्षसम्म कसैलाई हक हस्तान्तरण गर्न नपाउने गरी रोक्का राख्ने निर्णय सम्बन्धमा।`,
      ``,
      `कानुनी पृष्ठभूमि तथा अधिकारक्षेत्र (STATUTORY AUTHORITY):`,
      `१. नेपालको संविधानको धारा ४० को उपधारा (५) र (६) (भूमिहीन दलितलाई जग्गा र आवासको हक)।`,
      `२. भूमि सम्बन्धी ऐन, २०२१ को दफा ५२क, ५२ख र ५२ग (अध्यादेश २०८३-०६-२७ द्वारा संशोधित)।`,
      `३. भूमि सम्बन्धी नियमावली, २०२१ को नियम ४१ख र नियम ४१ग (आवास तथा कृषि क्षेत्रफल हदबन्दी)।`,
      `४. जग्गा उपलब्ध गराउने सम्बन्धी कार्यविधि, २०८३ को दफा ३ देखि ११ सम्म।`,
      `५. लगत संकलन सम्बन्धी निर्देशिका, २०८३ का अनुसूचीहरू — अनुसूची-१(क) (लगत संकलन निर्देशिका) देखि अनुसूची-१५ (लगत संकलन निर्देशिका) सम्म।`,
      `६. जग्गा नापजाँच ऐन, २०१९ को दफा ६ र जग्गा (नापजाँच) नियमावली, २०५८ को नियम ३६।`,
      `७. मालपोत ऐन, २०३४ को दफा ८ग (१० वर्षे हक हस्तान्तरण रोक्का सम्बन्धी कानुनी व्यवस्था)।`,
      ``,
      `छानबिन, फिल्ड मुचुल्का तथा प्राविधिक प्रतिवेदनको व्यहोरा:`,
      `१. स्थानीय तहको वडास्तरीय सहजीकरण समितिबाट प्राप्त लगत अनुसूची-३ (लगत संकलन निर्देशिका) र अनुसूची-४ (लगत संकलन निर्देशिका), सर्जमिन मुचुल्का तथा वडा कार्यालयको मिति २०८३ को निर्णय सिफारिस मिसिल संलग्न रहेको।`,
      `२. जिल्ला समिति (आयोग) बाट खटिएको नापी प्राविधिक टोलीले Total Station, GPS तथा नियन्त्रण बिन्दु (Control Point) स्थापना गरी तयार पारेको डिजिटल नापनक्सा, फिल्ड मुचुल्का — अनुसूची-९ (लगत संकलन निर्देशिका), कित्ता विवरण — अनुसूची-१० (लगत संकलन निर्देशिका), फिल्डबुक — अनुसूची-५ (जग्गा उपलब्ध गराउने कार्यविधि) र ArcGIS Personal Geodatabase (MDB) को कित्तागत विवरण स्थायी नापी कार्यालयका अमीन/सर्भेक्षक तथा नापी अधिकृतबाट साविक स्रेस्ता/नक्सासँग रूजु भिडान भई दुरुस्त रहेको प्रमाणित भएको।`,
      `३. प्रस्तावित कित्ताहरू वन क्षेत्र, सडक सीमा, नदी/खोलाको जोखिम क्षेत्र वा सार्वजनिक/धार्मिक प्रयोजनको निषेधित क्षेत्रभित्र नपरेको डिभिजन वन कार्यालय र नापी टोलीबाट प्रमाणित भएको।`,
      `४. कार्यविधि दफा ७ र अनुसूची-४ (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिम वडा तथा स्थानीय तहमा प्रकाशित ७ दिने तथा १५ दिने सार्वजनिक हकदाबी सूचनाको म्यादभित्र कुनै पनि दाबी विरोध, विवाद वा उजुरी नपरेको।`,
      `५. कानुनी पूर्व-परीक्षण: ${checkSummary}।`,
      `६. राजश्व तथा दस्तुर: ${feeDetail}।`,
      ``,
      `सर्वसम्मत निर्णयहरू (FORMAL MINUTE RESOLUTIONS):`,
      `निर्णय नं. १ (कित्तागत लगत तथा MDB नापनक्सा स्वीकृति):`,
      `माथि उल्लिखित तथ्य, स्थानीय कार्यपालिकाको सिफारिस र प्राविधिक प्रतिवेदनका आधारमा यस निर्णय पुस्तिकाको अभिन्न अङ्ग रहने गरी संलग्न कित्तागत डिजिटल विवरण (MDB Cadastral Attribute Table) बमोजिमका कुल ${toDeva(mdbTotals.totalParcels)} कित्ता, जम्मा क्षेत्रफल ${toDeva(mdbTotals.totalAreaSqm)} वर्गमिटर जग्गाको लगत तथा कित्तानापी विवरण सर्वसम्मत रूपमा स्वीकृत गरियो।`,
      ``,
      `निर्णय नं. २ (कानुनी योग्यता र अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) पूर्व-परीक्षण अनुमोदन):`,
      `अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिमको २० बुँदे पूर्व-परीक्षण चेकलिस्टका सम्पूर्ण बुँदाहरू सदस्य-सचिवबाट पेस भई विधिवत् रुजु भएको ठहर गर्दै यस निर्णयमा समावेश भएका निवेदक/लाभग्राहीहरूलाई जग्गाधनी दर्ता प्रमाणपुर्जा (लालपुर्जा) पाउन योग्य ठहर गरियो।`,
      ``,
      `निर्णय नं. ३ (राजश्व तथा दस्तुर आम्दानी बाँध्ने निर्णय):`,
      `अव्यवस्थित बसोबासीका हकमा अध्यादेश २०८३ को दफा ५२ग(३) बमोजिम तोकिएको दरमा हुन आउने कुल राजश्व रकम रु. ${toDeva(mdbTotals.totalRevenue.toLocaleString('en-IN'))}/- राष्ट्रिय वाणिज्य बैंकको राजश्व खाता नं. ${BANK_REVENUE_INFO.accountNumber} मा दाखिला भएको सक्कल बैंक भौचर रुजु गरी सरकारी राजश्व खातामा आम्दानी बाँध्ने निर्णय गरियो। साथै, भूमिहीन दलित तथा सुकुम्बासी लाभग्राहीहरूको हकमा दफा ५२क र ५२ख बमोजिम निःशुल्क पुर्जा जारी गर्ने निर्णय गरियो।`,
      ``,
      `निर्णय नं. ४ (जग्गाधनी दर्ता प्रमाणपुर्जा जारी र वितरण):`,
      `कार्यविधि २०८३ को दफा ८ र अनुसूची-१० (जग्गा उपलब्ध गराउने कार्यविधि) बमोजिमको ढाँचामा जग्गाधनी दर्ता प्रमाणपुर्जा (लालपुर्जा) तयार गरी अध्यक्ष र सदस्य-सचिवको दस्तखत गरी सम्बन्धित स्थानीय तह र वडा कार्यालयको रोहवरमा लाभग्राहीहरूलाई औपचारिक रूपमा वितरण गर्ने निर्णय गरियो।`,
      ``,
      `निर्णय नं. ५ (स्रेस्ता हस्तान्तरण र १० वर्षे हक हस्तान्तरण रोक्का):`,
      `पुर्जा जारी भएको जग्गाको जग्गाधनी दर्ता स्रेस्ता — अनुसूची-९ (जग्गा उपलब्ध गराउने कार्यविधि) तयार गरी भूमिसुधार तथा मालपोत कार्यालयमा स्थायी अभिलेख संधारणका लागि हस्तान्तरण गर्ने र मालपोत ऐन, २०३४ को दफा ८ग बमोजिम लालपुर्जा प्राप्त गरेको मितिले १० (दश) वर्षसम्म अंशबण्डा र अपुताली बाहेक अन्य कुनै तरिकाले कसैलाई हक हस्तान्तरण गर्न वा बिक्री गर्न नपाउने गरी मालपोत कार्यालयको स्रेस्ता र केन्द्रीय भू-सूचना प्रणाली (LRIMS/NGIS) मा रोक्का जनाउन लेखी पठाउने निर्णय गरियो।`,
      ``,
      `निर्णय नं. ६ (अभिलेख, बोधार्थ र सफ्टवेयर प्रविष्टि):`,
      `यस निर्णयको एक-एक प्रति राष्ट्रिय भूमि आयोग, सम्बन्धित स्थानीय तह, नापी कार्यालय, मालपोत कार्यालय र डिभिजन वन कार्यालयमा बोधार्थ पठाई डिजिटल नक्सा र कित्तागत लगत केन्द्रीय भू-सूचना सफ्टवेयर प्रणालीमा तत्काल अद्यावधिक गर्ने निर्णय गरियो।`,
      `----------------------------------------------------------------------------------------------------`,
      `संलग्न अनुसूची: डिजिटल नापनक्सा कित्तागत विवरण (MDB CADASTRAL ATTRIBUTE TABLE)`,
      `जम्मा कित्ता: ${toDeva(mdbTotals.totalParcels)} | कुल क्षेत्रफल: ${toDeva(mdbTotals.totalAreaSqm)} वर्गमिटर | कुल राजश्व: रु. ${toDeva(mdbTotals.totalRevenue.toLocaleString('en-IN'))}/-`,
      ``,
      ...mdbTableLines,
      `----------------------------------------------------------------------------------------------------`,
      `पदाधिकारीहरूको हस्ताक्षर:`,
      ``,
      `...............................                      ...............................`,
      `(श्री ${minuteMemberSecName})                     अध्यक्ष, जिल्ला भूमि समस्या समाधान समिति`,
      `सदस्य-सचिव (प्रमुख नापी अधिकृत)                      तथा प्रमुख जिल्ला अधिकारी (${minuteCdoName})`,
      ``,
      `...............................                      ...............................`,
      `प्रमुख, भूमि प्रशासन (मालपोत) कार्यालय              डिभिजनल वन अधिकृत`,
      ``,
      `...............................                      ...............................`,
      `जिल्ला समन्वय अधिकारी                                मनोनीत सदस्य / आमन्त्रित स्थानीय तह प्रमुख`,
    ];

    return lines.join('\n');
  }, [
    minuteMeetingNo,
    minuteDate,
    minuteTime,
    minuteDistrict,
    minuteVenue,
    minuteCdoName,
    minuteMemberSecName,
    minuteLocalLevelName,
    minuteWardNo,
    minuteProposalSubject,
    gateCategory,
    calcPurpose,
    parsedValuation,
    calculatedFee,
    completedChecklistCount,
    mdbRows,
    mdbTotals,
  ]);

  const handleExportChecklistCsv = () => {
    const header = [
      'क्र.सं.',
      'श्रेणी',
      'अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) कार्य विवरण',
      'स्थिति',
      'पालिका/वडा टिप्पणी',
    ];
    const lines = [header.join(',')];
    for (const item of ANUSUCHI_11_CHECKLIST) {
      const done = checkedMap[item.sn] ? 'पूरा भएको' : 'बाँकी';
      const row = [
        `"${item.sn}"`,
        `"${item.category}"`,
        `"${item.label.replace(/"/g, '""')}"`,
        `"${done}"`,
        `"${municipalityNote.replace(/"/g, '""')}"`,
      ];
      lines.push(row.join(','));
    }
    const bom = '\uFEFF';
    const blob = new Blob([bom + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Jilla_Samiti_Anusuchi11_Checklist.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderCitationButton = (cit: PdfCitationRef, variant: 'schedule' | 'law') => {
    const resolved = resolveCitation(cit);
    const isExpanded = expandedSummaryCitId === cit.id;
    const canOpenPdf = Boolean(resolved.pdfPath);

    return (
      <div key={cit.id} className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!canOpenPdf}
            onClick={() => {
              if (!resolved.pdfPath) return;
              onOpenPdf(resolved.pdfPath, resolved.targetPage, resolved.highlightText);
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              variant === 'schedule'
                ? 'bg-amber-50 hover:bg-amber-100 text-amber-950 border-amber-200 disabled:opacity-50'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200 disabled:opacity-50'
            }`}
            title={
              resolved.doc
                ? `${resolved.doc.filename} (पृष्ठ ${toDeva(resolved.targetPage)}) खोल्नुहोस्`
                : 'PDF फाइल खोल्नुहोस्'
            }
          >
            <Eye className="w-3.5 h-3.5 shrink-0 text-slate-600" />
            <span>{cit.label}</span>
            <span className="text-[11px] text-slate-500 tabular-nums">
              · पृ. {toDeva(resolved.targetPage)}
            </span>
          </button>

          {resolved.summary && (
            <button
              type="button"
              onClick={() => setExpandedSummaryCitId(isExpanded ? null : cit.id)}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                isExpanded
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-200'
              }`}
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>{isExpanded ? 'सारांश लुकाउनुहोस्' : 'सारांश'}</span>
            </button>
          )}

          {resolved.row && (
            <button
              type="button"
              onClick={() => onOpenModal(resolved.row!, allRows)}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              title="१०-स्तम्भ विवरण खोल्नुहोस्"
            >
              <BookOpen className="w-3 h-3 shrink-0" />
              <span>१०-स्तम्भ</span>
            </button>
          )}
        </div>

        {isExpanded && resolved.summary && (
          <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs text-slate-800 space-y-1.5">
            <div className="font-bold text-emerald-950">
              {cit.label}
              {resolved.row && !isAnusuchiRow(resolved.row)
                ? ` — ${getDisplaySectionTitle(resolved.row)}`
                : resolved.row && isAnusuchiRow(resolved.row)
                ? ` — ${formatAnusuchiTitleClean(resolved.row.anusuchi_title)}`
                : ''}
            </div>
            <p className="leading-relaxed text-slate-700">{resolved.summary.summaryNepali}</p>
            {resolved.summary.keyObligations && resolved.summary.keyObligations.length > 0 && (
              <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-700">
                {resolved.summary.keyObligations.slice(0, 4).map((ob, idx) => (
                  <li key={idx}>{ob}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <FontSizeScope windowId="folder-13" className="space-y-4">
      {/* Header Surface */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-2 max-w-4xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-semibold text-slate-700">फोल्डर १३ · एकीकृत कार्यप्रवाह निर्देशिका</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">४ लाभग्राही ट्र्याक</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{toDeva(MASTER_ANUSUCHI_CATALOG.length)} अनुसूची (० नछुटेको)</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">६ कानुन नबाझिने नियम</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) · २० बुँदा</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              १३. जिल्ला समिति पुर्जा बाँड्ने प्रक्रिया
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              भूमिहीन दलित, भूमिहीन सुकुम्बासी, अव्यवस्थित बसोबासी र विगतका आयोगका बाँकी काम — प्रत्येकका लागि स्वतन्त्र स्थानीय वडा कार्यालय, स्थानीय कार्यपालिका र जिल्ला समिति (CDO, सदस्य-सचिव प्रमुख नापी अधिकृत, जिल्ला समिति नापी टोली/अमीन, स्थायी नापी कार्यालयका रूजु भिडान अधिकृत/अमीन र सदस्यहरू) को चरणबद्ध काम, अभिलेख भिडान र पुर्जा वितरण निर्देशिका।
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {onJumpToFolder && (
              <button
                type="button"
                onClick={() => onJumpToFolder('folder-11')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>११. जोड्नु पर्ने कानुन</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <FontSizeControls variant="light" />
          </div>
        </div>

        {/* 4 Independent Beneficiary Folders Strip */}
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-800">
              ४ स्वतन्त्र लाभग्राही फोल्डर (कुनै एक वर्ग छान्नुहोस् — एकअर्काको नियम नमिसाई चल्ने):
            </span>
            <span className="text-slate-500">
              छानिएको फोल्डर: <strong className="text-slate-900">{activeTrack.title}</strong>
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {PURJA_WORKFLOW_TRACKS.map((t, idx) => {
              const trackDone = t.steps.filter(s => completedStepIds[s.id]).length;
              const isSelected = t.id === selectedTrackId;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSelectedTrackId(t.id);
                    if (!isStepSubView) setSubView('wada');
                    setPhaseFilter('all');
                    setExpandedSummaryCitId(null);
                  }}
                  className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                      : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-bold tabular-nums">
                    <span className="truncate">
                      {toDeva(idx + 1)}. {t.shortTitle}
                    </span>
                    <span className={isSelected ? 'text-emerald-300' : 'text-emerald-700'}>
                      {toDeva(trackDone)}/{toDeva(t.steps.length)} चरण
                    </span>
                  </div>
                  <div className={`text-[11px] truncate mt-1 ${isSelected ? 'text-slate-300' : 'text-slate-500'}`}>
                    {t.legalBasis}
                  </div>
                  <div className={`text-[10px] mt-1 ${isSelected ? 'text-slate-400' : 'text-slate-500'}`}>
                    वडा ({toDeva(t.wadaSteps.length)}) · कार्यपालिका ({toDeva(t.karyapalikaSteps.length)}) · जिल्ला ({toDeva(t.jillaSteps.length)})
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Inside Selected Beneficiary Folder: 3 Body Sub-Folders + Statutory Reference Views */}
        <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              setSubView('wada');
              setPhaseFilter('all');
            }}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'wada'
                ? 'bg-indigo-900 text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <FolderTree className="w-4 h-4 shrink-0" />
            <span>१. स्थानीय वडा कार्यालय</span>
            <span className="text-[11px] opacity-85 tabular-nums">
              ({toDeva(activeTrack.wadaSteps.length)})
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubView('karyapalika');
              setPhaseFilter('all');
            }}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'karyapalika'
                ? 'bg-blue-900 text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <Landmark className="w-4 h-4 shrink-0" />
            <span>२. स्थानीय कार्यपालिका</span>
            <span className="text-[11px] opacity-85 tabular-nums">
              ({toDeva(activeTrack.karyapalikaSteps.length)})
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubView('jilla');
              setPhaseFilter('all');
            }}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'jilla'
                ? 'bg-purple-900 text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>३. जिल्ला समिति (चेकलिस्ट, भिडाउने र पदाधिकारी)</span>
          </button>

          <button
            type="button"
            onClick={() => setSubView('schedules')}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'schedules'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <Layers className="w-4 h-4 shrink-0" />
            <span className="tabular-nums">
              अनुसूची नक्सा ({toDeva(MASTER_ANUSUCHI_CATALOG.length)})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSubView('guardrails')}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'guardrails'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <Scale className="w-4 h-4 shrink-0" />
            <span>कानुन नबाझिने नियम (६)</span>
          </button>

          <button
            type="button"
            onClick={() => setSubView('precheck')}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'precheck'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <CheckSquare className="w-4 h-4 shrink-0" />
            <span className="tabular-nums">
              पुर्जा पूर्व जाँच, MDB र माइन्युट ({toDeva(completedChecklistCount)}/२०)
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSubView('laws')}
            className={`px-3.5 py-2 rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
              subView === 'laws'
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <Landmark className="w-4 h-4 shrink-0" />
            <span>११. जोड्नु पर्ने कानुन ({toDeva(FOLDER13_LAW_INVENTORY.length)})</span>
          </button>
        </div>
      </section>

      {/* SUBVIEW: STEP-BY-STEP WORKFLOW BY LEVEL (WADA, KARYAPALIKA, OR JILLA) */}
      {isStepSubView && (
        <div className="space-y-4">
          {/* Active Track Isolation Banner & Sub-Folder Overview */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
            {/* Strict Track Isolation Guard */}
            <div className="p-3 rounded-lg bg-amber-50/80 border border-amber-200 text-xs text-amber-950 flex items-start gap-2 leading-relaxed">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">{activeVerificationBundle.trackLabel} — </span>
                <span>{activeVerificationBundle.isolationRuleNe}</span>
              </div>
            </div>

            {/* Active Sub-Folder Banner */}
            <div
              className={`rounded-xl border p-4 space-y-2.5 ${
                subView === 'wada'
                  ? 'bg-indigo-50/70 border-indigo-200 text-indigo-950'
                  : subView === 'karyapalika'
                  ? 'bg-blue-50/70 border-blue-200 text-blue-950'
                  : 'bg-purple-50/70 border-purple-200 text-purple-950'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    {activeTrack.shortTitle} ›{' '}
                    {subView === 'wada'
                      ? '१. स्थानीय वडा कार्यालय'
                      : subView === 'karyapalika'
                      ? '२. स्थानीय कार्यपालिका'
                      : '३. जिल्ला समिति'}
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-slate-900">
                    {activeTrack.shortTitle} —{' '}
                    {subView === 'wada'
                      ? 'वडा स्तरको कार्य र अभिलेख भिडान'
                      : subView === 'karyapalika'
                      ? 'कार्यपालिका स्तरको कार्य र अभिलेख भिडान'
                      : 'जिल्ला समिति चेकलिस्ट, भिडाउने, पदाधिकारी भूमिका र चरणबद्ध कार्य'}
                  </h3>
                </div>
                <span className="text-xs font-semibold tabular-nums text-slate-700">
                  {toDeva(currentTierSteps.length)} चरण · पूरा ट्र्याक: {toDeva(trackCompletionCount)}/{toDeva(activeTrack.steps.length)}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1 text-xs">
                <div className="p-2.5 rounded-lg bg-white border border-slate-200/80">
                  <span className="font-semibold text-slate-900">राजश्व नियम: </span>
                  <span className="text-slate-700">{activeTrack.feeRule}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200/80">
                  <span className="font-semibold text-slate-900">समय-सीमा / कट-अफ: </span>
                  <span className="text-slate-700">{activeTrack.cutoffOrDeadline}</span>
                </div>
              </div>
            </div>

            {/* Wada & Karyapalika Level: Track-Specific Record Verification Card */}
            {(subView === 'wada' || subView === 'karyapalika') && (
              <div className="space-y-2.5">
                {(subView === 'wada' ? wadaVerificationRows : karyapalikaVerificationRows).map(vRow => (
                  <div
                    key={vRow.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                      <div className="text-sm font-bold text-slate-900">
                        भिडाउने कार्यविधि ({vRow.bodyOrOfficer})
                      </div>
                      <span className="text-[11px] font-semibold text-indigo-800">
                        {vRow.schedulesAndLawRef}
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-slate-700">
                      मुख्य काम: {vRow.workScope}
                    </div>
                    <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside leading-relaxed">
                      {vRow.howToVerify.map((pt, i) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                    <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 leading-relaxed">
                      <span className="font-bold">ऐन/निर्देशिकामा स्पष्ट नभएमा व्यावहारिक मानक: </span>
                      <span>{vRow.ifUnclearPracticalRule}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Jilla Samiti Level: Inner 4-Tab Workspace */}
            {subView === 'jilla' && (
              <div className="space-y-4">
                {/* Jilla Inner Workspace Switcher */}
                <div className="flex flex-wrap items-center gap-1.5 p-1 bg-purple-50 border border-purple-200 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setJillaInnerTab('checklist')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      jillaInnerTab === 'checklist'
                        ? 'bg-purple-900 text-white'
                        : 'text-purple-950 hover:bg-white'
                    }`}
                  >
                    १. अहिलेको चेकलिस्ट ({toDeva(trackChecklistDoneCount)}/{toDeva(activeVerificationBundle.trackChecklistItems.length)} + २० बुँदे)
                  </button>
                  <button
                    type="button"
                    onClick={() => setJillaInnerTab('verification')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      jillaInnerTab === 'verification'
                        ? 'bg-purple-900 text-white'
                        : 'text-purple-950 hover:bg-white'
                    }`}
                  >
                    २. भिडाउने (वडा–पालिका–जिल्ला–स्थायी नापी)
                  </button>
                  <button
                    type="button"
                    onClick={() => setJillaInnerTab('officers')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      jillaInnerTab === 'officers'
                        ? 'bg-purple-900 text-white'
                        : 'text-purple-950 hover:bg-white'
                    }`}
                  >
                    ३. पदाधिकारी भूमिका, काम, कर्तव्य र अधिकार (CDO, प्रमुख नापी, जिल्ला/स्थायी नापी अमीन, सदस्य)
                  </button>
                  <button
                    type="button"
                    onClick={() => setJillaInnerTab('steps')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      jillaInnerTab === 'steps'
                        ? 'bg-purple-900 text-white'
                        : 'text-purple-950 hover:bg-white'
                    }`}
                  >
                    ४. जिल्ला समितिका चरणबद्ध कार्यहरू ({toDeva(activeTrack.jillaSteps.length)})
                  </button>
                </div>

                {/* JILLA TAB 1: अहिलेको चेकलिस्ट */}
                {jillaInnerTab === 'checklist' && (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-purple-800">
                            {activeVerificationBundle.trackLabel}
                          </div>
                          <h4 className="text-sm sm:text-base font-bold text-slate-900">
                            {activeVerificationBundle.trackChecklistTitle}
                          </h4>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-bold text-emerald-800 tabular-nums">
                            {toDeva(trackChecklistDoneCount)} / {toDeva(activeVerificationBundle.trackChecklistItems.length)} पूरा
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const next = { ...trackChecklistMap };
                              activeVerificationBundle.trackChecklistItems.forEach(it => delete next[it.id]);
                              setTrackChecklistMap(next);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>रिसेट</span>
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        {activeVerificationBundle.trackChecklistItems.map((item, idx) => {
                          const checked = Boolean(trackChecklistMap[item.id]);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                setTrackChecklistMap(prev => ({
                                  ...prev,
                                  [item.id]: !prev[item.id],
                                }))
                              }
                              className={`w-full flex items-start gap-2.5 p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                                checked
                                  ? 'bg-emerald-50/70 border-emerald-300 text-emerald-950'
                                  : 'bg-slate-50/60 border-slate-200 hover:bg-slate-100/70 text-slate-800'
                              }`}
                            >
                              {checked ? (
                                <CheckSquare className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                              )}
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="text-xs sm:text-sm font-semibold leading-snug">
                                  <span className="tabular-nums mr-1.5">{toDeva(idx + 1)}.</span>
                                  <span>{item.label}</span>
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  कानुनी आधार: {item.legalRef}
                                  {item.mustDo ? ' · अनिवार्य शर्त' : ''}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Bridge to 20-Point Anusuchi-11 Checklist, Eligibility Gate, Revenue Calculator & MDB/Minute */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-slate-900 text-white">
                      <div className="space-y-1">
                        <div className="text-xs font-bold text-emerald-300">
                          अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) २० बुँदे साझा चेकलिस्ट ({toDeva(completedChecklistCount)}/२० पूरा) + राजश्व गणक + MDB र माइन्युट
                        </div>
                        <div className="text-xs text-slate-300 leading-relaxed">
                          अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) को २० बुँदे साझा पूर्व-जाँच, कित्ता अवरोध परीक्षण, ७%/१२% बैंक भौचर र निर्णय पुस्तिका (Minute) यहाँबाट खोल्नुहोस्।
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSubView('precheck')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold bg-white text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                      >
                        <span>२० बुँदे चेकलिस्ट, MDB र माइन्युट खोल्नुहोस्</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* JILLA TAB 2: भिडाउने (वडा–पालिका–जिल्ला–स्थायी नापी) */}
                {jillaInnerTab === 'verification' && (
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <h4 className="text-sm sm:text-base font-bold text-slate-900">
                          {activeTrack.shortTitle} — कुन कामका लागि कुन निकाय र स्थायी नापीले कसरी भिडाउने?
                        </h4>
                        <p className="text-xs text-slate-600">
                          स्थानीय वडा, स्थानीय कार्यपालिका, जिल्ला समिति सदस्य, सदस्य-सचिव (प्रमुख नापी अधिकृत), जिल्ला समितिका नापी अधिकृत/अमीन तथा स्थायी नापी कार्यालयका रूजु भिडान अधिकृत/अमीन बीचको पूर्ण भिडान तालिका।
                        </p>
                      </div>
                    </div>

                    <div className="space-y-3">
                      {activeVerificationBundle.matrix.map((row, idx) => (
                        <article
                          key={row.id}
                          className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 pb-2 border-b border-slate-100">
                            <div>
                              <span className="text-xs font-bold text-purple-800 tabular-nums mr-1.5">
                                तह {toDeva(idx + 1)} · {row.officeTier}:
                              </span>
                              <span className="text-sm font-bold text-slate-900">
                                {row.bodyOrOfficer}
                              </span>
                            </div>
                            <span className="text-[11px] font-medium text-slate-500">
                              {row.schedulesAndLawRef}
                            </span>
                          </div>

                          <div className="text-xs font-semibold text-slate-800">
                            जिम्मेवारी र भिडाउनुपर्ने विषय: <span className="font-normal text-slate-700">{row.workScope}</span>
                          </div>

                          <div className="space-y-1">
                            <div className="text-xs font-semibold text-slate-800">कसरी भिडाउने (Verify गर्ने विधि):</div>
                            <ul className="list-disc list-inside space-y-1 text-xs text-slate-700 leading-relaxed">
                              {row.howToVerify.map((stepText, sIdx) => (
                                <li key={sIdx}>{stepText}</li>
                              ))}
                            </ul>
                          </div>

                          <div className="p-2.5 rounded-lg bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-950 leading-relaxed">
                            <span className="font-bold">कानुन/PDF मा अस्पष्ट भएमा काम सरल बनाउने मानक: </span>
                            <span>{row.ifUnclearPracticalRule}</span>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                )}

                {/* JILLA TAB 3: पदाधिकारी भूमिका, काम, कर्तव्य र अधिकार */}
                {jillaInnerTab === 'officers' && (
                  <div className="space-y-3.5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <h4 className="text-sm sm:text-base font-bold text-slate-900">
                          जिल्ला समिति र स्थायी नापी कार्यालयका पदाधिकारीको भूमिका, काम, कर्तव्य र अधिकार
                        </h4>
                        <p className="text-xs text-slate-600">
                          गठन आदेश २०८१ दफा ८ अनुसार CDO/अध्यक्ष, सदस्य-सचिव (नापी कार्यालयका प्रमुख नापी अधिकृत), जिल्ला समितिबाट खटिएका नापी अधिकृत/अमीन, स्थायी नापी कार्यालयका रूजु भिडान अधिकृत/अमीन र पदेन/मनोनीत सदस्यहरू।
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      {PURJA_OFFICER_ROLES.map(officer => {
                        const isExpanded = expandedOfficerId === officer.roleId;
                        return (
                          <div
                            key={officer.roleId}
                            className="rounded-xl bg-white p-4 border border-slate-200 space-y-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-bold text-slate-900">{officer.titleNe}</div>
                                <div className="text-xs text-purple-800 font-medium mt-0.5">
                                  {officer.designationNe}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setExpandedOfficerId(isExpanded ? null : officer.roleId)}
                                className="text-xs px-2.5 py-1 rounded-lg bg-purple-100 hover:bg-purple-200 text-purple-950 font-semibold cursor-pointer shrink-0"
                              >
                                {isExpanded ? 'संक्षिप्त' : 'पूर्ण विवरण'}
                              </button>
                            </div>

                            <p className="text-xs text-slate-700 leading-relaxed bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                              <span className="font-semibold text-slate-900">वैधानिक भूमिका: </span>
                              {officer.statutoryRole}
                            </p>

                            {isExpanded ? (
                              <div className="space-y-3 pt-1 border-t border-slate-100 text-xs">
                                <div className="space-y-1">
                                  <div className="font-bold text-slate-900">मुख्य काम र कर्तव्य:</div>
                                  <ul className="list-disc list-inside space-y-1 text-slate-700 leading-relaxed">
                                    {officer.coreDuties.map((d, i) => (
                                      <li key={i}>{d}</li>
                                    ))}
                                  </ul>
                                </div>

                                <div className="space-y-1 pt-2 border-t border-slate-100">
                                  <div className="font-bold text-indigo-950">कानुनी अधिकार र निर्णय क्षमता:</div>
                                  <ul className="list-disc list-inside space-y-1 text-indigo-950/90 leading-relaxed">
                                    {officer.rightsAndAuthorities.map((r, i) => (
                                      <li key={i}>{r}</li>
                                    ))}
                                  </ul>
                                </div>

                                <div className="space-y-1 pt-2 border-t border-slate-100">
                                  <div className="font-bold text-emerald-950 flex items-center gap-1">
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                    <span>भिडाउने तथा पुर्जापूर्व जाँच सूची:</span>
                                  </div>
                                  <div className="space-y-1 bg-emerald-50/70 p-2.5 rounded-lg border border-emerald-100">
                                    {officer.verificationChecklist.map((c, i) => (
                                      <div
                                        key={i}
                                        className="text-xs text-emerald-950 flex items-start gap-1.5 leading-snug"
                                      >
                                        <span className="font-bold shrink-0">✓</span>
                                        <span>{c}</span>
                                      </div>
                                    ))}
                                  </div>
                                </div>

                                <div className="text-[11px] text-slate-500 pt-1">
                                  कानुनी आधार: {officer.legalAuthorityRef}
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1.5 text-xs">
                                <div className="text-slate-600 line-clamp-2">
                                  • {officer.coreDuties[0]}
                                </div>
                                <div className="text-indigo-800 line-clamp-1">
                                  • अधिकार: {officer.rightsAndAuthorities[0]}
                                </div>
                                <div className="text-emerald-800 font-medium">
                                  ✓ {toDeva(officer.verificationChecklist.length)} बुँदा भिडान चेकलिस्ट (हेर्न “पूर्ण विवरण” थिच्नुहोस्)
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Interactive Phase Pipeline Flow Bar (Hidden inside Jilla unless 'steps' tab active) */}
            {(subView !== 'jilla' || jillaInnerTab === 'steps') && (
            <>
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-700 inline-flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5 text-slate-500" />
                  <span>
                    कार्यप्रवाह प्रगति पाइपलाइन ({toDeva(tierCompletionCount)} /{' '}
                    {toDeva(currentTierSteps.length)} चरण पूरा)
                  </span>
                </span>
                {tierCompletionCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = { ...completedStepIds };
                      currentTierSteps.forEach(st => delete next[st.id]);
                      setCompletedStepIds(next);
                    }}
                    className="text-[11px] font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    यस तहको प्रगति रिसेट गर्नुहोस्
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
                {currentTierSteps.map(st => {
                  const done = Boolean(completedStepIds[st.id]);
                  const selected = phaseFilter === st.phase;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setPhaseFilter(selected ? 'all' : st.phase)}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-900 text-white border-slate-900'
                          : done
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-950 hover:bg-emerald-100/70'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px] font-bold tabular-nums">
                        <span>चरण {st.stepNo}</span>
                        <span>
                          {done ? '✓ पूरा' : `${toDeva(st.formsAndSchedules.length)} अनुसूची`}
                        </span>
                      </div>
                      <div className="text-[11px] font-medium truncate mt-0.5">{st.phase}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Search & Phase Filter */}
            <div className="pt-2 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={stepSearch}
                  onChange={e => setStepSearch(e.target.value)}
                  placeholder="चरण, अनुसूची, कार्यविधि/निर्देशिका, दफा वा समय-सीमा खोज्नुहोस् (जस्तै: अनुसूची-५ (लगत संकलन निर्देशिका), अनुसूची-५ (जग्गा उपलब्ध गराउने कार्यविधि), ७%, २०६६)..."
                  className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setPhaseFilter('all')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    phaseFilter === 'all'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  सबै चरण ({toDeva(currentTierSteps.length)})
                </button>
                {uniquePhases.map(ph => (
                  <button
                    key={ph}
                    type="button"
                    onClick={() => setPhaseFilter(ph)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      phaseFilter === ph
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {ph}
                  </button>
                ))}
              </div>
            </div>
            </>
            )}
          </div>

          {/* Step Sequence Cards */}
          {(subView !== 'jilla' || jillaInnerTab === 'steps') && (filteredSteps.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-2">
              <div className="text-sm font-semibold text-slate-800">खोजिएको विषयसँग मिल्ने चरण फेला परेन।</div>
              <button
                type="button"
                onClick={() => {
                  setStepSearch('');
                  setPhaseFilter('all');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                फिल्टर हटाउनुहोस्
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSteps.map(step => {
                const stepDone = Boolean(completedStepIds[step.id]);
                return (
                <article
                  key={step.id}
                  className={`bg-white rounded-xl border p-5 space-y-3.5 transition-colors ${
                    stepDone ? 'border-emerald-300 bg-emerald-50/20' : 'border-slate-200'
                  }`}
                >
                  {/* Step Metadata Header */}
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-bold text-slate-900 tabular-nums">चरण {step.stepNo}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-slate-700">{step.phase}</span>
                        <span aria-hidden="true">·</span>
                        <span>जिम्मेवार निकाय: {step.responsibleBody}</span>
                      </div>
                      <h4 className="text-base font-bold text-slate-900">{step.title}</h4>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() =>
                          setCompletedStepIds(prev => ({ ...prev, [step.id]: !prev[step.id] }))
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                          stepDone
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {stepDone ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                        <span>{stepDone ? 'सम्पन्न' : 'पूरा चिन्ह'}</span>
                      </button>

                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg shrink-0 whitespace-nowrap tabular-nums">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>{step.deadlineOrLimit}</span>
                      </div>
                    </div>
                  </div>

                  {/* Operational Instructions */}
                  <p className="text-sm text-slate-700 leading-relaxed">{step.whatToDo}</p>

                  {/* Required Papers */}
                  {step.requiredDocs.length > 0 && (
                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-slate-800">आवश्यक कागजात:</span>
                      {step.requiredDocs.map((docLabel, idx) => (
                        <React.Fragment key={docLabel}>
                          {idx > 0 && <span aria-hidden="true">·</span>}
                          <span>{docLabel}</span>
                        </React.Fragment>
                      ))}
                    </div>
                  )}

                  {/* Conflict Guard / Missing Law Notes */}
                  {step.conflictGuard && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-950 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold">कानुन नबाझिने सावधानी: </span>
                        <span>{step.conflictGuard}</span>
                      </div>
                    </div>
                  )}

                  {/* Linked Anusuchi Forms & Legal Authorities */}
                  <div className="pt-2 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {step.formsAndSchedules.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-slate-700">
                          प्रयोग हुने फाराम तथा अनुसूचीहरू
                        </div>
                        <div className="space-y-1.5">
                          {step.formsAndSchedules.map(f => renderCitationButton(f, 'schedule'))}
                        </div>
                      </div>
                    )}

                    {step.legalAuthorities.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-semibold text-slate-700">
                          आधार कानुन तथा दफाहरू (सारांश र PDF सहित)
                        </div>
                        <div className="space-y-1.5">
                          {step.legalAuthorities.map(a => renderCitationButton(a, 'law'))}
                        </div>
                      </div>
                    )}
                  </div>
                </article>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* SUBVIEW 1.5: MASTER ANUSUCHI ATLAS */}
      {subView === 'schedules' && (
        <div className="space-y-4">
          {/* Summary + Disambiguation + Filter Card */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
              <div className="space-y-1 max-w-3xl">
                <div className="text-xs font-semibold text-emerald-800">
                  फोल्डर ४, ९ (संगालो २०७७ बाहेक), ११ र १२ का {toDeva(MASTER_ANUSUCHI_CATALOG.length)} सक्रिय अनुसूचीहरू
                </div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  कुन अनुसूची पछि के काम गर्ने? (कागजातको नाम कोष्ठकमा सहित पूर्ण नक्सा)
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  एउटै नम्बर भएका अनुसूचीहरू — जस्तै अनुसूची-१ (लगत संकलन निर्देशिका) / अनुसूची-५ (लगत संकलन निर्देशिका) / अनुसूची-९ (लगत संकलन निर्देशिका) बनाम अनुसूची-१ (जग्गा उपलब्ध गराउने कार्यविधि) / अनुसूची-५ (जग्गा उपलब्ध गराउने कार्यविधि) / अनुसूची-९ (जग्गा उपलब्ध गराउने कार्यविधि) बनाम अनुसूची-१ (जग्गा नापजाँच नियमावली) — नझुक्किऊन् भनी प्रत्येकमा दस्तावेजको स्पष्ट नाम कोष्ठकमा र अघिल्लो → पछिल्लो चरण क्रम दिइएको छ।
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2 shrink-0 text-center text-xs">
                <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="font-bold text-base text-slate-900 tabular-nums">
                    {toDeva(MASTER_ANUSUCHI_CATALOG.length)}
                  </div>
                  <div className="text-[11px] text-slate-500">जम्मा अनुसूची</div>
                </div>
                <div className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="font-bold text-base text-emerald-900 tabular-nums">७ चरण</div>
                  <div className="text-[11px] text-emerald-800">सुरुदेखि पुर्जा</div>
                </div>
                <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="font-bold text-base text-amber-900 tabular-nums">०</div>
                  <div className="text-[11px] text-amber-800">संगालो २०७७</div>
                </div>
              </div>
            </div>

            {/* Document Filter Buttons */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: 'all', label: `सबै दस्तावेज (${toDeva(MASTER_ANUSUCHI_CATALOG.length)})` },
                ...[
                  { key: 'लगत संकलन निर्देशिका/कार्यविधि', short: 'लगत निर्देशिका' },
                  { key: 'जग्गा उपलब्ध गराउने कार्यविधि', short: 'उपलब्ध कार्यविधि' },
                  { key: 'पहिचान तथा प्रमाणीकरण मापदण्ड', short: 'पहिचान मापदण्ड' },
                  { key: 'बाँकी काम सम्पन्न कार्यविधि', short: 'बाँकी काम कार्यविधि' },
                  { key: 'भूमि आयोग गठन आदेश', short: 'गठन आदेश' },
                  { key: 'भूउपयोग नियमावली', short: 'भूउपयोग नियमावली' },
                  { key: 'मालपोत नियमावली', short: 'मालपोत नियमावली' },
                  { key: 'भूमि सम्बन्धी नियमहरू', short: 'भूमि नियमहरू २०२१' },
                  { key: 'जग्गा नापजाँच नियमावली', short: 'नापजाँच नियमावली २०५८' },
                  { key: 'नक्सा स्रेस्ता अद्यावधिक निर्देशिका', short: 'नापजाँच निर्देशिका २०८१' },
                ].map(d => {
                  const cnt = MASTER_ANUSUCHI_CATALOG.filter(i => i.docShortTag === d.key).length;
                  return { key: d.key, label: `${d.short} (${toDeva(cnt)})` };
                }),
              ].map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setCatalogDocFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                    catalogDocFilter === tab.key
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Search & Phase Filter */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={e => setCatalogSearch(e.target.value)}
                  placeholder="कुनै अनुसूची नम्बर, दफा वा विषय खोज्नुहोस् (जस्तै: अनुसूची-१(ख) (लगत संकलन निर्देशिका), अनुसूची-१२ (जग्गा उपलब्ध गराउने कार्यविधि), फिल्डबुक, मापदण्ड)..."
                  className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                />
              </div>
              <select
                value={catalogPhaseFilter === 'all' ? 'all' : String(catalogPhaseFilter)}
                onChange={e =>
                  setCatalogPhaseFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
                }
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs sm:text-sm text-slate-800"
              >
                <option value="all">सबै चरण (१–७)</option>
                <option value="1">१. तयारी र लगत संकलन</option>
                <option value="2">२. छानबिन र प्रमाणीकरण</option>
                <option value="3">३. नापनक्सा र भूउपयोग</option>
                <option value="4">४. हकदाबी र निर्णय</option>
                <option value="5">५. राजश्व र फिल्डबुक</option>
                <option value="6">६. स्रेस्ता, पुर्जा र अद्यावधिक</option>
                <option value="7">७. प्रतिवेदन, अनुगमन र संरचना</option>
              </select>
            </div>
          </section>

          {/* Schedule Cards List */}
          {filteredCatalog.length === 0 ? (
            <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-2">
              <div className="text-sm font-semibold text-slate-800">खोजिएको अनुसूची फेला परेन।</div>
              <button
                type="button"
                onClick={() => {
                  setCatalogDocFilter('all');
                  setCatalogPhaseFilter('all');
                  setCatalogSearch('');
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white cursor-pointer"
              >
                फिल्टर रिसेट गर्नुहोस्
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {filteredCatalog.map(item => (
                <article
                  key={item.id}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-900">
                        {item.anusuchiNo}{' '}
                        <span className="font-semibold text-indigo-800">({item.docShortTag})</span>
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium text-[11px]">
                        {item.phaseName}
                      </span>
                    </div>

                    <h4 className="text-sm font-bold text-slate-900 leading-snug">{item.title}</h4>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        <strong className="text-slate-800">दफा:</strong> {item.dafaRef}
                      </span>
                      <span>
                        <strong className="text-slate-800">लाभग्राही:</strong> {item.usedBy}
                      </span>
                      <span>
                        <strong className="text-slate-800">जिम्मेवार:</strong> {item.responsible}
                      </span>
                    </div>

                    {/* Before -> This -> After Workflow Chain */}
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] space-y-1 text-slate-700">
                      <div>
                        <span className="font-semibold text-slate-500">अघिल्लो कदम: </span>
                        <span>{item.beforeStep}</span>
                      </div>
                      <div>
                        <span className="font-semibold text-emerald-800">यसपछिको कदम: </span>
                        <span className="text-slate-900 font-medium">{item.afterStep}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-1 border-t border-slate-100">
                    {renderCitationButton(item.citation, 'schedule')}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUBVIEW 2: CROSS-LAW CONFLICT & PRECEDENCE GUARDRAILS */}
      {subView === 'guardrails' && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 p-4 text-sm text-slate-700 leading-relaxed">
            एउटै विषयमा पुरानो ऐन/कार्यविधि र पछि जारी अध्यादेश २०८३ बीच व्यवस्था फरक देखिएमा{' '}
            <strong className="text-slate-900">
              “पछि बनेको र माथिल्लो कानुन (अध्यादेश २०८३) प्रचलित कानून सरह लागू हुने र कार्यविधि बाझिएमा प्रचलित कानूनबमोजिम हुने (दफा १२(१))”
            </strong>{' '}
            सिद्धान्तका आधारमा जिल्ला समितिले देहायका ६ वटा समन्वय नियम अनिवार्य पालना गर्नुपर्छ।
          </div>

          {CROSS_LAW_GUARDRAILS.map((item, idx) => (
            <article
              key={item.id}
              className="bg-white rounded-xl border border-slate-200 p-5 space-y-3.5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-bold text-slate-900 tabular-nums">
                    नियम {toDeva(idx + 1)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={`font-semibold ${
                      item.severity === 'override'
                        ? 'text-indigo-700'
                        : item.severity === 'relocation'
                        ? 'text-rose-700'
                        : 'text-emerald-800'
                    }`}
                  >
                    {item.severity === 'override'
                      ? 'माथिल्लो/नयाँ कानुनले प्रतिस्थापन'
                      : item.severity === 'relocation'
                      ? 'निषेधित क्षेत्र र स्थानान्तरण शर्त'
                      : 'सबै कानुनमा एकरूप अनिवार्य शर्त'}
                  </span>
                </div>
              </div>

              <h3 className="text-base font-bold text-slate-900">{item.topic}</h3>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs leading-relaxed">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <div className="font-bold text-slate-700">पुरानो / अधीनस्थ प्रावधान</div>
                  <p className="text-slate-600">{item.olderOrLowerProvision}</p>
                </div>

                <div className="p-3.5 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-1">
                  <div className="font-bold text-emerald-950">हाल मान्य र प्रचलित कानून</div>
                  <p className="text-slate-800">{item.prevailingLaw}</p>
                </div>

                <div className="p-3.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-1">
                  <div className="font-bold text-amber-950">जिल्ला समितिले गर्ने निर्णय</div>
                  <p className="text-slate-800">{item.resolutionForCommittee}</p>
                </div>
              </div>

              <div className="pt-1 space-y-1.5">
                {item.citations.map(c => renderCitationButton(c, 'law'))}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* SUBVIEW 3: INTERACTIVE PARCEL GATE + ANUSUCHI-11 CHECKLIST + BANK DETAILS */}
      {subView === 'precheck' && (
        <div className="space-y-4">
          {/* Interactive Parcel Eligibility Gate */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-slate-500">
                भूमि ऐन दफा ५२ख(४), (४क), ५२ग(१०) र भूउपयोग दफा ८(२क) आधारित पूर्व-जाँच
              </div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900">
                जग्गा दर्ता योग्यता र अवरोध जाँच (निर्णय पूर्व परीक्षण)
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">१. लाभग्राही वर्ग</label>
                <select
                  value={gateCategory}
                  onChange={e => setGateCategory(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                >
                  <option value="dalit">भूमिहीन दलित</option>
                  <option value="sukumbasi">भूमिहीन सुकुम्बासी</option>
                  <option value="abyabasthit">अव्यवस्थित बसोबासी</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">
                  २. २०६६ माघ २८ अघिको बसोबास?
                </label>
                <select
                  value={gateBefore2066}
                  onChange={e => setGateBefore2066(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                >
                  <option value="yes">हो (२०६६ माघ २८ अगावैदेखि)</option>
                  <option value="no">होइन (२०६६ माघ २८ पछि)</option>
                </select>
                {gateCategory !== 'abyabasthit' && (
                  <p className="text-[11px] text-slate-500 leading-snug">
                    नोट: २०६६ माघ २८ को अनिवार्य रोक अव्यवस्थित बसोबासी (दफा ५२ग(१०)) मा लागू हुन्छ; भूमिहीन दलित/सुकुम्बासीमा यो सामान्य कट-अफ बाधक हुँदैन।
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">३. जग्गाको भौतिक/नक्सा प्रकृति</label>
                <select
                  value={gateLandZone}
                  onChange={e => setGateLandZone(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                >
                  <option value="normal">गैर-निषेधित सरकारी/ऐलानी जग्गा</option>
                  <option value="gauchar_approved">
                    साविक गौचर/हाट/बजार (कार्यपालिका निर्णय सहित)
                  </option>
                  <option value="prohibited_hazard">नदी किनार, ताल, सडक सीमा वा जोखिम क्षेत्र</option>
                  <option value="forest_covered">हाल रूखबिरुवाले ढाकिएको वन क्षेत्र</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">४. भूउपयोग क्षेत्र स्थिति</label>
                <select
                  value={gateLandUseMismatch}
                  onChange={e => setGateLandUseMismatch(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                >
                  <option value="aligned">प्रयोजनसँग मेल खान्छ</option>
                  <option value="needs_change">भूउपयोग परिवर्तन आवश्यक छ</option>
                </select>
              </div>
            </div>

            <div
              className={`p-4 rounded-lg border space-y-2 text-xs sm:text-sm ${
                gateResult.status === 'blocked'
                  ? 'bg-rose-50 border-rose-200 text-rose-950'
                  : gateResult.status === 'relocate' || gateResult.status === 'conditional'
                  ? 'bg-amber-50 border-amber-200 text-amber-950'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-950'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="font-bold text-sm sm:text-base">{gateResult.heading}</div>
                <button
                  type="button"
                  onClick={() => {
                    const text = [
                      `निर्णय पूर्व परीक्षण टिप्पणी (${gateCategory === 'dalit' ? 'भूमिहीन दलित' : gateCategory === 'sukumbasi' ? 'भूमिहीन सुकुम्बासी' : 'अव्यवस्थित बसोबासी'})`,
                      `स्थिति: ${gateResult.heading}`,
                      `कानुनी आधार: ${gateResult.explanation}`,
                      `कार्यान्वयन कदम: ${gateResult.nextAction}`,
                    ].join('\n');
                    navigator.clipboard?.writeText(text);
                    setGateCopied(true);
                    window.setTimeout(() => setGateCopied(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white/90 hover:bg-white text-slate-800 border border-slate-300 cursor-pointer shrink-0"
                >
                  {gateCopied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{gateCopied ? 'प्रतिलिपि गरियो' : 'निर्णय मस्यौदा प्रतिलिपि'}</span>
                </button>
              </div>
              <p className="leading-relaxed">{gateResult.explanation}</p>
              <div className="pt-1 font-semibold">अगाडि बढाउने कदम: {gateResult.nextAction}</div>
              <div className="pt-1">
                {renderCitationButton(
                  {
                    id: 'gate-cit',
                    label: `सम्बद्ध दफा खोल्नुहोस् (${gateResult.citDocHint})`,
                    docHint: gateResult.citDocHint,
                    targetSectionOrAnu: gateResult.citSec,
                    fallbackPage: gateResult.citPage,
                  },
                  'law'
                )}
              </div>
            </div>
          </section>

          {/* Interactive Revenue Calculator (अध्यादेश २०८३-०६-२७ दफा ५२ग(३): कृषि ७% / आवास १२%) */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  अध्यादेश २०८३-०६-२७ दफा ५२ग(३) · बैंक दाखिला (दफा ६(७))
                </div>
                <h3 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
                  <Calculator className="w-4 h-4 text-slate-700" />
                  <span>अव्यवस्थित बसोबासी दस्तुर गणक (कृषि ७% / आवास १२%)</span>
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  const summary = [
                    `अव्यवस्थित बसोबासी दस्तुर विवरण (अध्यादेश २०८३ दफा ५२ग(३))`,
                    `प्रयोजन: ${calcPurpose === 'krishi' ? 'कृषि (७%)' : 'आवास (१२%)'}`,
                    `न्यूनतम मूल्याङ्कन रकम: रु. ${toDeva(parsedValuation.toLocaleString('en-IN'))}`,
                    `बुझाउनुपर्ने दस्तुर: रु. ${toDeva(calculatedFee.toLocaleString('en-IN'))}`,
                    `राजश्व संकेत: ${BANK_REVENUE_INFO.revenueCode}`,
                    `कार्यालय कोड: ${BANK_REVENUE_INFO.officeCode}`,
                    `बैंक र खाता नं.: ${BANK_REVENUE_INFO.bankName}, ${BANK_REVENUE_INFO.accountNumber}`,
                  ].join('\n');
                  navigator.clipboard?.writeText(summary);
                  setVoucherCopied(true);
                  window.setTimeout(() => setVoucherCopied(false), 2000);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white cursor-pointer shrink-0 whitespace-nowrap"
              >
                {voucherCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{voucherCopied ? 'भौचर विवरण कपी भयो' : 'भौचर विवरण कपी'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">१. जग्गाको प्रयोजन (दर छनोट)</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCalcPurpose('krishi')}
                    className={`py-2 px-3 rounded-lg font-semibold border cursor-pointer transition-colors ${
                      calcPurpose === 'krishi'
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    कृषि (७%)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcPurpose('aawas')}
                    className={`py-2 px-3 rounded-lg font-semibold border cursor-pointer transition-colors ${
                      calcPurpose === 'aawas'
                        ? 'bg-indigo-700 text-white border-indigo-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    आवास (१२%)
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-slate-700">
                  २. कुल न्यूनतम मूल्याङ्कन रकम (रु.)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={calcValuation}
                  onChange={e => setCalcValuation(e.target.value)}
                  placeholder="जस्तै: 500000"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium tabular-nums"
                />
              </div>

              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 flex flex-col justify-center">
                <div className="text-[11px] font-semibold text-emerald-900">
                  दाखिला गर्नुपर्ने जम्मा राजश्व ({calcPurpose === 'krishi' ? '७%' : '१२%'})
                </div>
                <div className="text-lg font-bold text-emerald-950 tabular-nums mt-0.5">
                  रु. {toDeva(calculatedFee.toLocaleString('en-IN'))}/-
                </div>
              </div>
            </div>
          </section>

          {/* Bank Revenue Box (Dafa 6(7)) */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-500">
                  {BANK_REVENUE_INFO.legalBasis}
                </div>
                <h3 className="text-base font-bold text-slate-900">{BANK_REVENUE_INFO.title}</h3>
              </div>
              {renderCitationButton(
                {
                  id: 'bank-cit',
                  label: 'कार्यविधि दफा ६(७) हेर्नुहोस्',
                  docHint: 'जग्गा उपलब्ध गराउने सम्बन्धि कार्यविधि',
                  targetSectionOrAnu: '६.',
                  fallbackPage: '६',
                },
                'law'
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-slate-500">राजश्व संकेत नम्बर</div>
                <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                  {BANK_REVENUE_INFO.revenueCode}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-slate-500">कार्यालय कोड नम्बर</div>
                <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                  {BANK_REVENUE_INFO.officeCode}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-slate-500">बैंक</div>
                <div className="font-bold text-slate-900 mt-0.5">{BANK_REVENUE_INFO.bankName}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-slate-500">खाता नम्बर</div>
                <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                  {BANK_REVENUE_INFO.accountNumber}
                </div>
              </div>
            </div>
            <p className="text-xs text-slate-700">{BANK_REVENUE_INFO.ratesNote}</p>
          </section>

          {/* Interactive Anusuchi-11 20-Item Checklist */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-slate-500">
                  दफा ७(३) · अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि, २०८३)
                </div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900 tabular-nums">
                  जग्गाधनी प्रमाणपुर्जा वितरणपूर्व पूरा हुनुपर्ने २० बुँदे चेकलिस्ट ({toDeva(completedChecklistCount)} / २० पूरा)
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {renderCitationButton(
                  {
                    id: 'anu11-pdf',
                    label: 'अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) — मूल PDF',
                    docHint: 'जग्गा उपलब्ध गराउने सम्बन्धि कार्यविधि',
                    targetSectionOrAnu: 'अनुसूची-११',
                    fallbackPage: '२३',
                  },
                  'schedule'
                )}
                <button
                  type="button"
                  onClick={handleExportChecklistCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV डाउनलोड</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCheckedMap({})}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>रिसेट</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                type="text"
                value={municipalityNote}
                onChange={e => setMunicipalityNote(e.target.value)}
                placeholder="पालिका / वडा नं. / टोल–बस्तीको नाम लेख्नुहोस् (CSV निर्यातमा संलग्न हुन्छ)..."
                className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white text-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {ANUSUCHI_11_CHECKLIST.map(item => {
                const isChecked = Boolean(checkedMap[item.sn]);
                return (
                  <button
                    key={item.sn}
                    type="button"
                    onClick={() =>
                      setCheckedMap(prev => ({
                        ...prev,
                        [item.sn]: !prev[item.sn],
                      }))
                    }
                    className={`flex items-start gap-2.5 p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      isChecked
                        ? 'bg-emerald-50/70 border-emerald-300 text-emerald-950'
                        : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    {isChecked ? (
                      <CheckSquare className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-xs font-semibold leading-snug">
                        <span className="tabular-nums mr-1.5">{item.sn}.</span>
                        <span>{item.label}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                        <span>{item.category}</span>
                        {item.critical && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-rose-700 font-semibold">अनिवार्य</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Statutory Area Limit & Ordinance 2083 Coordination Table (Rules 41kh & 41g) */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-emerald-800">
                  भूमि सम्बन्धी नियमहरू २०२१ नियम ४१ख / ४१ग र अध्यादेश २०८३ दफा ५२ग(३)
                </div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  क्षेत्रफलको कानुनी हद र दस्तुर समन्वय तालिका
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
                  भूमिहीन दलित र सुकुम्बासीलाई आवास/कृषि प्रयोजनमा निःशुल्क उपलब्ध गराउने अधिकतम क्षेत्रफल (नियम ४१ख) र अव्यवस्थित बसोबासीको हकमा अध्यादेश २०८३ को ७%/१२% दस्तुर लाग्ने कानुनी हद (नियम ४१ग) को आधिकारिक सीमा।
                </p>
              </div>

              <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setAreaCategoryFilter('all')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    areaCategoryFilter === 'all'
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  सबै ({toDeva(STATUTORY_AREA_LIMIT_RULES.length)})
                </button>
                <button
                  type="button"
                  onClick={() => setAreaCategoryFilter('दलित/सुकुम्बासी')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    areaCategoryFilter === 'दलित/सुकुम्बासी'
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  दलित/सुकुम्बासी (नियम ४१ख)
                </button>
                <button
                  type="button"
                  onClick={() => setAreaCategoryFilter('अव्यवस्थित')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    areaCategoryFilter === 'अव्यवस्थित'
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  अव्यवस्थित (नियम ४१ग)
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-700 border-b border-slate-200">
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">भौगोलिक क्षेत्र / पालिका</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">वर्ग</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">प्रयोजन</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">अधिकतम क्षेत्रफल सीमा</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">दस्तुर / राजश्व नियम</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">कानुनी आधार</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAreaLimits.map(rule => (
                    <tr key={rule.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">{rule.zone}</td>
                      <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                        <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                          rule.category.includes('दलित') ? 'bg-emerald-50 text-emerald-800' : 'bg-indigo-50 text-indigo-800'
                        }`}>
                          {rule.category}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-slate-700 whitespace-nowrap">{rule.purpose}</td>
                      <td className="py-2 px-3 font-bold text-slate-900 tabular-nums whitespace-nowrap">{rule.maxAreaNe}</td>
                      <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                        <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${
                          rule.feeRule.includes('निःशुल्क') ? 'bg-emerald-50 text-emerald-700 font-bold' : 'bg-amber-50 text-amber-800 font-semibold'
                        }`}>
                          {rule.feeRule}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600 text-[11px] whitespace-nowrap">{rule.statutoryBasis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-2">
              {renderCitationButton(
                {
                  id: 'rule41kh-cit',
                  label: 'नियम ४१ख (भूमिहीन क्षेत्रफल सीमा) — मूल PDF',
                  docHint: 'भूमि सम्बन्धी (एक्काइसौ संसोधन) नियमहरु',
                  targetSectionOrAnu: '४१ख.',
                  fallbackPage: '५९',
                },
                'law'
              )}
              {renderCitationButton(
                {
                  id: 'rule41g-cit',
                  label: 'नियम ४१ग (अव्यवस्थित क्षेत्रफल सीमा) — मूल PDF',
                  docHint: 'भूमि सम्बन्धी (एक्काइसौ संसोधन) नियमहरु',
                  targetSectionOrAnu: '४१ग.',
                  fallbackPage: '६१',
                },
                'law'
              )}
              {renderCitationButton(
                {
                  id: 'anu23k-cit',
                  label: 'अनुसूची-२३क (अध्यादेश २०८३: ७%/१२% दस्तुर दर)',
                  docHint: 'भूमि सम्बन्धी (एक्काइसौ संसोधन) नियमहरु',
                  targetSectionOrAnu: 'अनुसूची - २३क.',
                  fallbackPage: '१३४',
                },
                'schedule'
              )}
            </div>
          </section>

          {/* District Committee Resolution Minute Generator & Cadastral MDB Attribute Table Section */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
            {/* Header & Main Actions */}
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-indigo-700 flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5" />
                  <span>ArcGIS / नापी Personal Geodatabase (MDB) र निर्णय पुस्तिका एकीकरण</span>
                </div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900 inline-flex items-center gap-2">
                  <ScrollText className="w-5 h-5 text-indigo-700" />
                  <span>जिल्ला समिति निर्णय माइन्युट (Minute Resolution) तथा MDB कित्ता तालिका</span>
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
                  नापी विभागको डिजिटल नापनक्सा (.mdb) कित्तागत अट्त्रिव्युट तालिका सिधै जोडेर अनुसूची-११ (जग्गा उपलब्ध गराउने कार्यविधि) को २० बुँदे चेकलिस्ट, दस्तुर तथा कानुनसम्मत निर्णय मस्यौदा (माइन्युट) स्वचालित रूपमा तयार र निकासी (Export/Print/CSV) गर्ने पूर्ण प्रणाली।
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(minuteDraftText);
                    setMinuteCopied(true);
                    window.setTimeout(() => setMinuteCopied(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-700 hover:bg-indigo-800 text-white transition-colors cursor-pointer shrink-0 shadow-xs"
                >
                  {minuteCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{minuteCopied ? 'माइन्युट कपी भयो!' : 'माइन्युट पूर्ण कपी'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportMdbCsv}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white transition-colors cursor-pointer shrink-0 shadow-xs"
                  title="ArcGIS / Excel को लागि कित्ता तालिका CSV डाउनलोड गर्नुहोस्"
                >
                  <Download className="w-4 h-4" />
                  <span>MDB तालिका CSV डाउनलोड</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPrintModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white transition-colors cursor-pointer shrink-0 shadow-xs"
                >
                  <Printer className="w-4 h-4" />
                  <span>प्रिन्ट / PDF ढाँचा</span>
                </button>
              </div>
            </div>

            {/* Meeting Setup Form (बैठक विवरण र पदाधिकारी) */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
              <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                <span>१. बैठक विवरण तथा उपस्थित पदाधिकारीहरू (माइन्युट विवरण):</span>
                <span className="text-[11px] text-slate-500 font-normal">यी विवरणहरू तलको माइन्युटमा स्वतः समावेश हुन्छन्</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">जिल्लाको नाम</label>
                  <input
                    type="text"
                    value={minuteDistrict}
                    onChange={e => setMinuteDistrict(e.target.value)}
                    placeholder="जस्तै: कञ्चनपुर"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">बैठक नम्बर</label>
                  <input
                    type="text"
                    value={minuteMeetingNo}
                    onChange={e => setMinuteMeetingNo(e.target.value)}
                    placeholder="जस्तै: १४"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">निर्णय मिति</label>
                  <input
                    type="text"
                    value={minuteDate}
                    onChange={e => setMinuteDate(e.target.value)}
                    placeholder="जस्तै: २०८३-०६-२८"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">बैठक समय</label>
                  <input
                    type="text"
                    value={minuteTime}
                    onChange={e => setMinuteTime(e.target.value)}
                    placeholder="जस्तै: दिनको १:०० बजे"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900"
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label className="block font-semibold text-slate-700">बैठक स्थान</label>
                  <input
                    type="text"
                    value={minuteVenue}
                    onChange={e => setMinuteVenue(e.target.value)}
                    placeholder="जस्तै: जिल्ला प्रशासन कार्यालय सभाकक्ष"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">स्थानीय तह (पालिका)</label>
                  <input
                    type="text"
                    value={minuteLocalLevelName}
                    onChange={e => setMinuteLocalLevelName(e.target.value)}
                    placeholder="जस्तै: पुनर्वास नगरपालिका"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block font-semibold text-slate-700">वडा नं.</label>
                  <input
                    type="text"
                    value={minuteWardNo}
                    onChange={e => setMinuteWardNo(e.target.value)}
                    placeholder="जस्तै: २"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label className="block font-semibold text-slate-700">अध्यक्ष / प्रमुख जिल्ला अधिकारी (CDO)</label>
                  <input
                    type="text"
                    value={minuteCdoName}
                    onChange={e => setMinuteCdoName(e.target.value)}
                    placeholder="जस्तै: नारायणप्रसाद सापकोटा"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label className="block font-semibold text-slate-700">सदस्य-सचिव (प्रमुख नापी अधिकृत, नापी कार्यालय)</label>
                  <input
                    type="text"
                    value={minuteMemberSecName}
                    onChange={e => setMinuteMemberSecName(e.target.value)}
                    placeholder="जस्तै: कृष्णबहादुर श्रेष्ठ"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                  />
                </div>

                <div className="space-y-1 sm:col-span-4">
                  <label className="block font-semibold text-slate-700">मुख्य प्रस्ताव विषय</label>
                  <input
                    type="text"
                    value={minuteProposalSubject}
                    onChange={e => setMinuteProposalSubject(e.target.value)}
                    placeholder="प्रस्तावको मूल शीर्षक"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                  />
                </div>
              </div>
            </div>

            {/* MDB Cadastral Attribute Table Manager */}
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-emerald-700" />
                    <span>२. नापी विभाग डिजिटल नापनक्सा (MDB Cadastral Attribute Table) कित्ता तालिका:</span>
                  </div>
                  <div className="text-[11px] text-emerald-800">
                    यस तालिकाका प्रत्येक कित्ता, क्षेत्रफल, लाभग्राही र राजश्व विवरणहरू तलको माइन्युट निर्णय नं. १ मा स्वतः जडान हुन्छन्।
                  </div>
                </div>

                {/* Metrics */}
                <div className="flex items-center gap-2 text-xs flex-wrap">
                  <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-950 font-bold tabular-nums">
                    कुल कित्ता: {toDeva(mdbTotals.totalParcels)}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-950 font-bold tabular-nums">
                    कुल क्षेत्रफल: {toDeva(mdbTotals.totalAreaSqm)} व.मि.
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-950 font-bold tabular-nums">
                    कुल राजश्व: रु. {toDeva(mdbTotals.totalRevenue.toLocaleString('en-IN'))}
                  </span>
                </div>
              </div>

              {/* Table Toolbar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={mdbSearch}
                    onChange={e => setMdbSearch(e.target.value)}
                    placeholder="कित्ता नं., सिट नं., लाभग्राहीको नाम, वर्ग वा भौचर खोज्नुहोस्..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-900"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap text-xs">
                  <button
                    type="button"
                    onClick={() => setShowAddMdbModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer shadow-2xs"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ नयाँ कित्ता थप्नुहोस्</span>
                  </button>

                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer shadow-2xs">
                    <Upload className="w-3.5 h-3.5 text-slate-500" />
                    <span>MDB / CSV आयात</span>
                    <input
                      type="file"
                      accept=".csv,.txt,.tsv"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (file) handleImportCsv(file);
                      }}
                      className="hidden"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleResetToDefaultMdb}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-medium cursor-pointer"
                    title="नापी विभाग मानक नमुना डाटा पुनर्स्थापना गर्नुहोस्"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>नमुना डाटा</span>
                  </button>
                </div>
              </div>

              {/* Data Table */}
              <div className="overflow-x-auto rounded-lg border border-emerald-200 bg-white">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-emerald-100/70 text-emerald-950 font-bold border-b border-emerald-200 text-[11px]">
                      <th className="py-2 px-2.5 whitespace-nowrap">क्र.सं.</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">कित्ता नं.</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">सिट नं.</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">वडा</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">क्षेत्रफल (वर्गमि. / स्थानीय)</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">किसिम</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">लाभग्राहीको नाम</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">बाबु / पतिको नाम</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">नागरिकता नं. र जिल्ला</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">वर्ग</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">राजश्व / बैंक भौचर</th>
                      <th className="py-2 px-2.5 whitespace-nowrap">स्थिति</th>
                      <th className="py-2 px-2 whitespace-nowrap text-center">हटाउने</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-[11px]">
                    {filteredMdbRows.length === 0 ? (
                      <tr>
                        <td colSpan={13} className="py-4 text-center text-slate-500">
                          कुनै कित्ता भेटिएन। "+ नयाँ कित्ता थप्नुहोस्" वा "MDB / CSV आयात" गर्नुहोस्।
                        </td>
                      </tr>
                    ) : (
                      filteredMdbRows.map((row, idx) => (
                        <tr key={row.id} className="hover:bg-emerald-50/40 transition-colors">
                          <td className="py-2 px-2.5 font-bold text-slate-600 tabular-nums">{toDeva(idx + 1)}</td>
                          <td className="py-2 px-2.5 font-bold text-slate-900 font-mono">{row.parcelNo}</td>
                          <td className="py-2 px-2.5 font-mono text-slate-600">{row.sheetNo}</td>
                          <td className="py-2 px-2.5 tabular-nums text-slate-700">{toDeva(row.wardNo)}</td>
                          <td className="py-2 px-2.5 text-slate-800 tabular-nums">
                            <span className="font-semibold">{toDeva(row.areaSqm)} व.मि.</span>
                            <span className="text-slate-500 text-[10px] block">({row.areaLocal})</span>
                          </td>
                          <td className="py-2 px-2.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                row.landClass === 'आवास'
                                  ? 'bg-blue-100 text-blue-900'
                                  : 'bg-emerald-100 text-emerald-900'
                              }`}
                            >
                              {row.landClass}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 font-bold text-slate-900 whitespace-nowrap">{row.ownerName}</td>
                          <td className="py-2 px-2.5 text-slate-700 whitespace-nowrap">{row.relativeName}</td>
                          <td className="py-2 px-2.5 font-mono text-slate-600 whitespace-nowrap">{row.citizenshipNo}</td>
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                row.category.includes('दलित')
                                  ? 'bg-purple-100 text-purple-900'
                                  : row.category.includes('सुकुम्बासी')
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {row.category}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 tabular-nums whitespace-nowrap">
                            {row.revenueAmount > 0 ? (
                              <div>
                                <span className="font-bold text-slate-900">
                                  रु. {toDeva(row.revenueAmount.toLocaleString('en-IN'))}
                                </span>
                                <span className="text-slate-500 text-[10px] block truncate max-w-[140px]" title={row.voucherNo}>
                                  {row.voucherNo}
                                </span>
                              </div>
                            ) : (
                              <span className="text-emerald-700 font-semibold">{row.voucherNo}</span>
                            )}
                          </td>
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              ✓ {row.status}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteParcel(row.id)}
                              className="text-slate-400 hover:text-rose-600 transition-colors cursor-pointer p-1"
                              title="यो कित्ता हटाउनुहोस्"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Generated Comprehensive Minute Preview */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                <span className="flex items-center gap-1.5">
                  <ScrollText className="w-4 h-4 text-slate-700" />
                  <span>३. आधिकारिक निर्णय पुस्तिका (Formal Minute Resolution) पूर्वावलोकन:</span>
                </span>
                <span className="text-emerald-700 font-semibold text-[11px]">
                  ✓ संविधान, भूमि ऐन, अध्यादेश २०८३ र MDB कित्ता तालिका पूर्ण रूपमा जडित
                </span>
              </div>

              <div className="p-4 sm:p-5 rounded-xl bg-slate-900 text-slate-100 font-sans text-xs leading-relaxed space-y-2 border border-slate-800 shadow-inner overflow-x-auto max-h-[500px]">
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-200 leading-relaxed font-normal">
                  {minuteDraftText}
                </pre>
              </div>
            </div>
          </section>

          {/* Add Parcel Modal */}
          {showAddMdbModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
              <div className="bg-white rounded-2xl max-w-xl w-full p-5 sm:p-6 space-y-4 shadow-xl border border-slate-200 max-h-[90vh] overflow-y-auto">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="font-bold text-base text-slate-900 flex items-center gap-2">
                    <Plus className="w-4 h-4 text-emerald-700" />
                    <span>नापी MDB कित्ता थप्नुहोस् (Add Cadastral Parcel)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddMdbModal(false)}
                    className="text-slate-400 hover:text-slate-700 text-lg font-bold p-1 cursor-pointer"
                  >
                    ×
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">कित्ता नं. *</label>
                    <input
                      type="text"
                      value={newParcelNo}
                      onChange={e => setNewParcelNo(e.target.value)}
                      placeholder="उदा: १४५"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                      autoFocus
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">सिट / नक्सा नं.</label>
                    <input
                      type="text"
                      value={newSheetNo}
                      onChange={e => setNewSheetNo(e.target.value)}
                      placeholder="उदा: ०२८-११४५-०३"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">वडा नं.</label>
                    <input
                      type="text"
                      value={newWardNo}
                      onChange={e => setNewWardNo(e.target.value)}
                      placeholder="उदा: २"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">जग्गाको किसिम / वर्गीकरण</label>
                    <select
                      value={newLandClass}
                      onChange={e => setNewLandClass(e.target.value as any)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                    >
                      <option value="आवास">आवास</option>
                      <option value="कृषि">कृषि</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">क्षेत्रफल (वर्गमिटर) *</label>
                    <input
                      type="text"
                      value={newAreaSqm}
                      onChange={e => setNewAreaSqm(e.target.value)}
                      placeholder="उदा: १३०.००"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">स्थानीय क्षेत्रफल एकाइ</label>
                    <input
                      type="text"
                      value={newAreaLocal}
                      onChange={e => setNewAreaLocal(e.target.value)}
                      placeholder="उदा: ०-४-२-० वा १० धुर"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                    />
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="block font-semibold text-slate-700">लाभग्राहीको नाम *</label>
                    <input
                      type="text"
                      value={newOwnerName}
                      onChange={e => setNewOwnerName(e.target.value)}
                      placeholder="उदा: रामबहादुर चौधरी"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-medium"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">तीनपुस्ते (बाबु वा पतिको नाम)</label>
                    <input
                      type="text"
                      value={newRelativeName}
                      onChange={e => setNewRelativeName(e.target.value)}
                      placeholder="उदा: मानसिंह चौधरी (बाबु)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-semibold text-slate-700">नागरिकता नं. र जिल्ला</label>
                    <input
                      type="text"
                      value={newCitizenshipNo}
                      onChange={e => setNewCitizenshipNo(e.target.value)}
                      placeholder="उदा: ६७-०१-७५-०२३४५ (कञ्चनपुर)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                    />
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="block font-semibold text-slate-700">लाभग्राही वर्ग</label>
                    <select
                      value={newCategory}
                      onChange={e => setNewCategory(e.target.value as any)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                    >
                      <option value="भूमिहीन दलित">भूमिहीन दलित (निःशुल्क)</option>
                      <option value="भूमिहीन सुकुम्बासी">भूमिहीन सुकुम्बासी (निःशुल्क)</option>
                      <option value="अव्यवस्थित बसोबासी">अव्यवस्थित बसोबासी (७% कृषि / १२% आवास)</option>
                      <option value="विगतका आयोगका बाँकी काम">विगतका आयोगका बाँकी काम</option>
                    </select>
                  </div>

                  {newCategory === 'अव्यवस्थित बसोबासी' && (
                    <>
                      <div className="space-y-1">
                        <label className="block font-semibold text-slate-700">राजश्व रकम (रु.)</label>
                        <input
                          type="number"
                          value={newRevenueAmount}
                          onChange={e => setNewRevenueAmount(Number(e.target.value))}
                          placeholder="उदा: ३५०००"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block font-semibold text-slate-700">बैंक भौचर नं. र मिति</label>
                        <input
                          type="text"
                          value={newVoucherNo}
                          onChange={e => setNewVoucherNo(e.target.value)}
                          placeholder="उदा: RBB-0982341 (२०८३-०६-२५)"
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                        />
                      </div>
                    </>
                  )}

                  <div className="space-y-1 sm:col-span-2">
                    <label className="block font-semibold text-slate-700">चारकिल्ला विवरण</label>
                    <input
                      type="text"
                      value={newBoundaries}
                      onChange={e => setNewBoundaries(e.target.value)}
                      placeholder="पूर्व: बाटो, पश्चिम: कि.नं. १४६, उत्तर: ऐलानी, दक्षिण: कि.नं. १४४"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900"
                    />
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="block font-semibold text-slate-700">GIS / GPS नियन्त्रण बिन्दु (Control Point)</label>
                    <input
                      type="text"
                      value={newControlPoint}
                      onChange={e => setNewControlPoint(e.target.value)}
                      placeholder="E: 412350.25, N: 3189420.80"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowAddMdbModal(false)}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                  >
                    रद्द गर्नुहोस्
                  </button>
                  <button
                    type="button"
                    onClick={handleAddNewParcel}
                    disabled={!newParcelNo.trim() || !newOwnerName.trim()}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer disabled:opacity-50"
                  >
                    सुरक्षित गर्नुहोस्
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Print Friendly Modal */}
          {showPrintModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs">
              <div className="bg-white rounded-2xl max-w-4xl w-full p-6 space-y-4 shadow-2xl border border-slate-200 max-h-[92vh] overflow-y-auto">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2">
                    <Printer className="w-5 h-5 text-indigo-700" />
                    <span className="font-bold text-base text-slate-900">
                      छापा / PDF योग्य निर्णय पुस्तिका (Print Preview)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-indigo-700 hover:bg-indigo-800 text-white cursor-pointer shadow-xs"
                    >
                      <Printer className="w-4 h-4" />
                      <span>प्रिन्ट गर्नुहोस्</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPrintModal(false)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                    >
                      बन्द गर्नुहोस्
                    </button>
                  </div>
                </div>

                <div className="bg-slate-50 p-6 rounded-xl border border-slate-200 font-sans text-xs leading-relaxed space-y-3 print:bg-white print:border-none print:p-0">
                  <pre className="whitespace-pre-wrap font-sans text-xs text-slate-900 leading-relaxed font-normal">
                    {minuteDraftText}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUBVIEW 4: CONNECTED 100% ACTIVE LAWS INVENTORY & INTER-AGENCY COORDINATION */}
      {subView === 'laws' && (
        <div className="space-y-4">
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
              <div className="space-y-1 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>१००% कानुनी स्रोत सक्रिय (० कानुन बाँकी · भोलि थपिने सबै PDF पोर्टलमा पूर्ण समावेश)</span>
                </div>
                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                  एकीकृत कानुनी आधार तथा अन्तर-निकाय समन्वय सूची ({toDeva(FOLDER13_LAW_INVENTORY.length)} कानुन)
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  जिल्ला भूमि समस्या समाधान समितिको कार्यसम्पादनका लागि आवश्यक मूल ऐन, संशोधित अध्यादेश, कार्यविधि, गठन आदेश, नियमावली र नापी तथा मालपोत निर्देशिकाहरू पोर्टलमा शतप्रतिशत सक्रिय छन्।
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs px-2.5 py-1 rounded bg-emerald-50 text-emerald-900 font-semibold border border-emerald-200 tabular-nums">
                  {toDeva(FOLDER13_LAW_INVENTORY.length)} कानुन सक्रिय (० बाँकी)
                </span>
              </div>
            </div>

            {/* Category Filter & Search Bar */}
            <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {(['all', 'प्राथमिक', 'पूरक', 'निर्देशिका'] as const).map(cat => {
                  const count = cat === 'all'
                    ? FOLDER13_LAW_INVENTORY.length
                    : FOLDER13_LAW_INVENTORY.filter(i => i.priority === cat).length;
                  const label = cat === 'all' ? 'सबै' : cat;
                  const active = lawCategoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setLawCategoryFilter(cat)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span>{label}</span>
                      <span className="ml-1 text-[11px] font-mono tabular-nums">({toDeva(count)})</span>
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={lawSearch}
                  onChange={e => setLawSearch(e.target.value)}
                  placeholder="कानुन, दफा वा प्रयोजन खोज्नुहोस्..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>
            </div>

            <div className="divide-y divide-slate-100 pt-1">
              {filteredLaws.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  खोजिएको विषयसँग मिल्ने कुनै कानुन फेला परेन।
                </div>
              ) : (
                filteredLaws.map(item => {
                  const doc = resolveDocumentByHint(item.docHint);
                  const docCanon = doc ? canonicalPdfKey(doc.filename || doc.path) : '';
                  const matchedRowsCount = docCanon
                    ? (rowsByCanonMap.get(docCanon)?.length || 0)
                    : 0;
                  return (
                    <div
                      key={item.id}
                      className="py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className={`font-semibold ${
                            item.priority === 'प्राथमिक'
                              ? 'text-emerald-800'
                              : item.priority === 'निर्देशिका'
                              ? 'text-teal-800'
                              : 'text-indigo-800'
                          }`}>
                            {item.priority} कानुन
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 font-medium">पोर्टलमा १००% सक्रिय</span>
                          {matchedRowsCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums font-mono text-slate-700">
                                {toDeva(matchedRowsCount)} दफा/अनुसूची रेकर्ड
                              </span>
                            </>
                          )}
                          {doc?.folderId && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500">फोल्डर {doc.folderId}</span>
                            </>
                          )}
                        </div>
                        <div className="text-sm font-bold text-slate-900">{item.title}</div>
                        <div className="text-xs text-slate-600 leading-relaxed">{item.roleInPurja}</div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {doc && (
                          <>
                            <button
                              type="button"
                              onClick={() => onOpenPdf(doc.path, '1')}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white cursor-pointer whitespace-nowrap"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>PDF खोल्नुहोस्</span>
                            </button>
                            {onOpenMdSync && (
                              <button
                                type="button"
                                onClick={() => onOpenMdSync(doc.filename, '1')}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 cursor-pointer whitespace-nowrap"
                              >
                                <Columns className="w-3.5 h-3.5" />
                                <span>MD + PDF</span>
                              </button>
                            )}
                            {onJumpToFolder && doc.folderId && (
                              <button
                                type="button"
                                onClick={() => {
                                  const fid = doc.folderId === '५.' ? 'folder-5' : doc.folderId === '११.' ? 'folder-11' : doc.folderId === '२.' ? 'folder-2' : doc.folderId === '४.' ? 'folder-4' : doc.folderId === '९.' ? 'folder-9' : 'folder-12';
                                  onJumpToFolder(fid);
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer whitespace-nowrap"
                                title="यस कानुनको १०-स्तम्भ तालिका हेर्नुहोस्"
                              >
                                <BookOpen className="w-3.5 h-3.5" />
                                <span>१०-स्तम्भ तालिका</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
    </FontSizeScope>
  );
};
