import type { DocumentSummary, LegalRow } from '../types';
import {
  canonicalizeRomanToken,
  consonantSkeleton,
  damerauDistanceBounded,
  nepaliWordsToDigits,
  normalizeSearchText,
  toAsciiDigits,
  transliterateDevaWordPair,
} from './legalSearch';
import { cleanPdfTitleForSpeech } from './cleanSpokenNepali';
import { rowBelongsToFolder } from './urlUtils';

export interface FolderPdfRegistryEntry {
  path: string;
  filename: string;
  cleanTitle: string;
  folderId: string;
  folderName: string;
  folderNum: number;
  subfolderName?: string;
  isPrimaryFolder: boolean;
  years: string[];
  foldedTitle: string;
  foldedAliases: string[];
  romanAliases: string[];
  totalRows: number;
}

export interface FolderPdfRegistryGroup {
  folderNum: number;
  folderId: string;
  folderName: string;
  categoryKey: string;
  spokenLabel: string;
  aliasesNe: string[];
  aliasesEn: string[];
  phoneticAliases: string[];
  pdfs: FolderPdfRegistryEntry[];
}

export interface FolderPdfRegistryFile {
  version: number;
  generatedAt: string;
  totalFolders: number;
  totalPdfs: number;
  folders: FolderPdfRegistryGroup[];
}

export type SearchScopeTier = 1 | 2 | 3 | 4;

export interface SearchScopeDecision {
  tier: SearchScopeTier;
  scopeBadge: string;
  folderIds: string[];
  folderLabels: string[];
  cleanedQuery: string;
}

const DEVA_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export function toDevanagariNum(val: number | string): string {
  return String(val ?? '').replace(/[0-9]/g, d => DEVA_DIGITS[Number(d)] || d);
}

/**
 * Applies comprehensive Nepali phonetic equivalences:
 * ब/व -> ब, श/ष/स -> स, ि/ी -> ि, ु/ू -> ु, ं/ँ -> ं, ण/न -> न
 * plus Nepali spoken number words (एक–पचास, पहिलो/दोस्रो/तेस्रो) -> digits.
 */
export function normalizePhoneticNepali(text: string): string {
  const withDigits = toAsciiDigits(nepaliWordsToDigits(String(text || '').normalize('NFC')));
  return withDigits
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/व/g, 'ब')
    .replace(/[शष]/g, 'स')
    .replace(/ी/g, 'ि')
    .replace(/ू/g, 'ु')
    .replace(/ँ/g, 'ं')
    .replace(/ण/g, 'न')
    .replace(/[\s,।.;:!?()[\]{}"'“”‘’/\\_-]+/g, ' ')
    .trim();
}

export function normalizePhoneticRoman(word: string): string {
  return canonicalizeRomanToken(word)
    .replace(/w/g, 'b')
    .replace(/v/g, 'b')
    .replace(/sh/g, 's')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/aa/g, 'a');
}

export function phoneticTokensMatch(queryTok: string, targetTok: string): boolean {
  if (!queryTok || !targetTok) return false;
  const qDeva = normalizePhoneticNepali(queryTok);
  const tDeva = normalizePhoneticNepali(targetTok);
  if (qDeva && tDeva && (qDeva === tDeva || (qDeva.length >= 4 && tDeva.includes(qDeva)))) {
    return true;
  }

  const qRom = normalizePhoneticRoman(queryTok);
  const tRom = normalizePhoneticRoman(targetTok);
  if (qRom && tRom && qRom.length >= 3 && tRom.length >= 3) {
    if (qRom === tRom) return true;
    const qSkel = consonantSkeleton(qRom);
    const tSkel = consonantSkeleton(tRom);
    if (qSkel.length >= 3 && qSkel === tSkel) return true;
    const maxDist = qRom.length >= 7 ? 2 : 1;
    if (damerauDistanceBounded(qRom, tRom, maxDist) <= maxDist) return true;
  }
  return false;
}

// ---------- Cached Folder-PDF Registry Loader ----------
let cachedRegistry: FolderPdfRegistryFile | null = null;
let registryLoadPromise: Promise<FolderPdfRegistryFile | null> | null = null;

export function getCachedFolderPdfRegistry(): FolderPdfRegistryFile | null {
  return cachedRegistry;
}

export function loadFolderPdfRegistry(): Promise<FolderPdfRegistryFile | null> {
  if (cachedRegistry) return Promise.resolve(cachedRegistry);
  if (registryLoadPromise) return registryLoadPromise;
  if (typeof fetch !== 'function') return Promise.resolve(null);

  registryLoadPromise = fetch('/data/folder_pdf_registry.json', { cache: 'force-cache' })
    .then(async res => {
      if (!res.ok) return null;
      const json = (await res.json()) as FolderPdfRegistryFile;
      if (json && Array.isArray(json.folders)) {
        cachedRegistry = json;
        return json;
      }
      return null;
    })
    .catch(() => null);

  return registryLoadPromise;
}

interface FolderCategoryPattern {
  folderNum: number;
  folderId: string;
  shortLabel: string;
  fullLabel: string;
  explicitFolderRx: RegExp;
  categoryWordRx: RegExp;
  stripRx: RegExp;
}

const FOLDER_SCOPE_SPECS: FolderCategoryPattern[] = [
  {
    folderNum: 1,
    folderId: '१.',
    shortLabel: 'संविधान/मुलुकी',
    fullLabel: '१. नेपालको संबिधान र मुलुकी ऐन',
    explicitFolderRx: /(?:फोल्डर\s*(?:1|१|एक|पहिलो)|folder\s*1\b|संविधान\s*फोल्डर|मुलुकी\s*फोल्डर)/iu,
    categoryWordRx: /(?:^|[\s,।])(?:संविधान|संबिधान|मुलुकी\s*(?:ऐन|संहिता)|constitution|samvidhan|sambidhan)(?=$|[\s,।;:?!]|मा|को|का|की|भित्र|अन्तर्गत|र\b|तथा)/iu,
    stripRx: /(?:फोल्डर\s*(?:1|१|एक|पहिलो)|folder\s*1\b)/giu,
  },
  {
    folderNum: 2,
    folderId: '२.',
    shortLabel: 'ऐन',
    fullLabel: '२. ऐन',
    explicitFolderRx: /(?:फोल्डर\s*(?:2|२|दुई|दोस्रो)|folder\s*2\b|ऐन\s*(?:फोल्डर|फोलडर|समूह|समुह)|acts?\s*folder)/iu,
    // Bare "ऐन" category ONLY when standalone or paired with "र नियम/संविधान" (NOT "नापजाँच ऐन" / "भूउपयोग ऐन" / "मालपोत ऐन")
    categoryWordRx: /(?:^|[\s,।+\/])(?:ऐनहरू|ऐनहरु|ऐन)(?=(?:मा|को|का|की|भित्र|अन्तर्गत)?(?:[\s,।+\/]+(?:र|अनि|तथा|वा|र\/|,)\s*(?:नियम|नियमावली|संविधान|अध्यादेश|निर्देशिका)|[\s,।]+(?:भनेको|के|कहाँ|कति|हदबन्दी|व्यवस्था)|\s*फोल्डर|$))/iu,
    stripRx: /(?:फोल्डर\s*(?:2|२|दुई|दोस्रो)|folder\s*2\b|ऐन\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 3,
    folderId: '३.',
    shortLabel: 'अध्यादेश',
    fullLabel: '३. अध्यादेश',
    explicitFolderRx: /(?:फोल्डर\s*(?:3|३|तीन|तेस्रो)|folder\s*3\b|अध्यादेश\s*(?:फोल्डर|फोलडर)|ordinance\s*folder)/iu,
    categoryWordRx: /(?:^|[\s,।+/])(?:अध्यादेशहरू|अध्यादेशहरु|अध्यादेश|ordinance)(?=(?:मा|को|का|की|भित्र|अन्तर्गत)?(?:[\s,।+/]+|\s*$))/iu,
    stripRx: /(?:फोल्डर\s*(?:3|३|तीन|तेस्रो)|folder\s*3\b|अध्यादेश\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 4,
    folderId: '४.',
    shortLabel: 'नियमावली',
    fullLabel: '४. नियमावली',
    explicitFolderRx: /(?:फोल्डर\s*(?:4|४|चार|चौथो)|folder\s*4\b|(?:नियम|नियमावली)\s*(?:फोल्डर|फोलडर)|rules?\s*folder)/iu,
    // Match नियमावली / नियमहरू / "ऐन र नियम" / "नियममा" (avoid matching section citations like "नियम ५" or named rules "भूमि नियम २०२१")
    categoryWordRx: /(?:^|[\s,।+/])(?:नियमावलीहरू|नियमावलीहरु|नियमावली|नियमहरू|नियमहरु|नियम(?!(?:\s*(?:नं\.?|नम्बर)?\s*[०-९0-9]+|\s*(?:२०|19)\d{2})))(?=(?:मा|को|का|की|भित्र|अन्तर्गत)?(?:[\s,।+/]+|\s*$))/iu,
    stripRx: /(?:फोल्डर\s*(?:4|४|चार|चौथो)|folder\s*4\b|(?:नियम|नियमावली)\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 5,
    folderId: '५.',
    shortLabel: 'निर्देशिका',
    fullLabel: '५. निर्देशिका',
    explicitFolderRx: /(?:फोल्डर\s*(?:5|५|पाँच|पाँचौ)|folder\s*5\b|(?:निर्देशिका|कार्यविधि)\s*(?:फोल्डर|फोलडर)|directives?\s*folder)/iu,
    categoryWordRx: /(?:^|[\s,।+/])(?:निर्देशिकाहरू|निर्देशिकाहरु|निर्देशिका|निदेशिका)(?=(?:मा|को|का|की|भित्र|अन्तर्गत)?(?:[\s,।+/]+|\s*$))/iu,
    stripRx: /(?:फोल्डर\s*(?:5|५|पाँच|पाँचौ)|folder\s*5\b|निर्देशिका\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 8,
    folderId: '८.',
    shortLabel: 'अख्तियार',
    fullLabel: '८. अख्तियार दुरुपयोग अनुसन्धान आयोग',
    explicitFolderRx: /(?:फोल्डर\s*(?:8|८|आठ|आठौँ)|folder\s*8\b|अख्तियार\s*(?:फोल्डर|फोलडर))/iu,
    categoryWordRx: /(?:^|[\s,।])(?:अख्तियार\s*फोल्डर)(?=$|[\s,।])/iu,
    stripRx: /(?:फोल्डर\s*(?:8|८|आठ|आठौँ)|folder\s*8\b|अख्तियार\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 9,
    folderId: '९.',
    shortLabel: 'भूमि आयोग',
    fullLabel: '९. भुमि समस्या समाधान समिति',
    explicitFolderRx: /(?:फोल्डर\s*(?:9|९|नौ|नवौँ)|folder\s*9\b|(?:भूमि\s*(?:आयोग|समस्या)|समिति)\s*(?:फोल्डर|फोलडर))/iu,
    categoryWordRx: /(?:^|[\s,।])(?:भूमि\s*आयोग\s*फोल्डर|समिति\s*फोल्डर)(?=$|[\s,।])/iu,
    stripRx: /(?:फोल्डर\s*(?:9|९|नौ|नवौँ)|folder\s*9\b|(?:भूमि\s*आयोग|समिति)\s*(?:फोल्डर|फोलडर))/giu,
  },
  {
    folderNum: 10,
    folderId: '१०.',
    shortLabel: 'कानुनी संगालो',
    fullLabel: '१०. कानुनी संगालो',
    explicitFolderRx: /(?:फोल्डर\s*(?:10|१०|दश|दशौँ)|folder\s*10\b|(?:कानुनी\s*)?(?:संगालो|सङ्गालो)\s*(?:फोल्डर|फोलडर))/iu,
    categoryWordRx: /(?:कानुनी\s*(?:संगालो|सङ्गालो))/iu,
    stripRx: /(?:फोल्डर\s*(?:10|१०|दश|दशौँ)|folder\s*10\b)/giu,
  },
  {
    folderNum: 11,
    folderId: '११.',
    shortLabel: 'जोड्नुपर्ने कानुन',
    fullLabel: '११. जोड्नु पर्ने कानुन',
    explicitFolderRx: /(?:फोल्डर\s*(?:11|११|एघार)|folder\s*11\b|जोड्नुपर्ने\s*(?:कानुन|फोल्डर))/iu,
    categoryWordRx: /(?:जोड्नु\s*पर्ने\s*कानुन)/iu,
    stripRx: /(?:फोल्डर\s*(?:11|११|एघार)|folder\s*11\b)/giu,
  },
  {
    folderNum: 12,
    folderId: '१२.',
    shortLabel: 'मालपोत नापी',
    fullLabel: '१२. मालपोत नापी सम्बन्धि ऐन नियम निर्देशिका कार्यविधि',
    explicitFolderRx: /(?:फोल्डर\s*(?:12|१२|बाह्र)|folder\s*12\b|मालपोत\s*नापी\s*(?:फोल्डर|फोलडर))/iu,
    categoryWordRx: /(?:मालपोत\s*नापी\s*फोल्डर)/iu,
    stripRx: /(?:फोल्डर\s*(?:12|१२|बाह्र)|folder\s*12\b)/giu,
  },
  {
    folderNum: 13,
    folderId: '१३.',
    shortLabel: 'पुर्जा प्रक्रिया',
    fullLabel: '१३. जिल्ला समिति पुर्जा बाँड्ने प्रक्रिया',
    explicitFolderRx: /(?:फोल्डर\s*(?:13|१३|तेह्र)|folder\s*13\b|(?:पुर्जा|जिल्ला\s*समिति)\s*(?:फोल्डर|फोलडर))/iu,
    categoryWordRx: /(?:जिल्ला\s*समितिले?\s*पुर्जा\s*बाँड्ने\s*प्रक्रिया)/iu,
    stripRx: /(?:फोल्डर\s*(?:13|१३|तेह्र)|folder\s*13\b)/giu,
  },
];

// Named-title nouns that immediately precede ऐन/नियमावली/अध्यादेश/निर्देशिका in Tier-1 PDF titles
const NAMED_TITLE_MODIFIER_BEFORE_TYPE =
  /(?:जग्गा|नापजाँच|नाप\s*जाँच|भूमि|भुमि|मालपोत|भूउपयोग|भ्रष्टाचार|निजामती|वन|राष्ट्रिय|निकुञ्ज|मुलुकी|देवानी|अपराध|फौजदारी|गुठी|बिर्ता|उखडा|स्थानीय|प्रशासन|नेपाल|खास|सहकारी|सुरक्षा|आयकर)\s+(?:सम्बन्धी\s+|संशोधन\s+|निवारण\s+|सेवा\s+|संरक्षण\s+|व्यवस्था\s+|प्रशासन\s+|गर्ने\s+)?(?:\([^)]*\)\s*)?(?:ऐन|नियमावली|नियमहरू|नियमहरु|नियम|निर्देशिका|अध्यादेश)/iu;

/**
 * 4-Tier Phonetic Scope Lock BEFORE searching sections:
 * - Tier 1: Single specific PDF locked
 * - Tier 2: Single folder locked ("ऐन फोल्डर", "नियमावलीमा", "फोल्डर ४")
 * - Tier 3: Multi-folder union locked ("ऐन र नियम", "संविधान, ऐन र नियमावली")
 * - Tier 4: Global All-84-PDF fallback ("सबै ८४ PDF")
 */
export function detectSearchScope4Tier(params: {
  transcript: string;
  totalPdfCount?: number;
  lockedTargetPdfName?: string;
  lockedFolderFromAlias?: { folderId: string; labelNe: string } | null;
}): SearchScopeDecision {
  const raw = (params.transcript || '').trim();
  const normalizedWithDigits = toAsciiDigits(nepaliWordsToDigits(raw.normalize('NFC')));
  const totalPdfs = Math.max(84, params.totalPdfCount || 84);

  // Tier 1: Explicit single PDF already matched cleanly
  if (params.lockedTargetPdfName) {
    const cleanPdf = cleanPdfTitleForSpeech(params.lockedTargetPdfName) || params.lockedTargetPdfName;
    return {
      tier: 1,
      scopeBadge: cleanPdf,
      folderIds: [],
      folderLabels: [cleanPdf],
      cleanedQuery: raw,
    };
  }

  // Detect all folder categories mentioned as scope filters
  const hasNamedTitleModifier = NAMED_TITLE_MODIFIER_BEFORE_TYPE.test(normalizedWithDigits);
  const matchedSpecs: FolderCategoryPattern[] = [];

  for (const spec of FOLDER_SCOPE_SPECS) {
    if (spec.explicitFolderRx.test(normalizedWithDigits)) {
      matchedSpecs.push(spec);
      continue;
    }

    // For generic category words (ऐन, नियम/नियमावली, अध्यादेश, निर्देशिका),
    // treat as folder filter when NOT attached to a named Act/Rules title (or when combined with another category like "ऐन र नियम")
    if (spec.categoryWordRx.test(normalizedWithDigits)) {
      const isCompoundCategoryPair = /(?:ऐन\s*(?:र|तथा|,)\s*(?:नियम|नियमावली)|(?:संविधान|संबिधान)\s*(?:र|तथा|,)\s*(?:ऐन|नियम|नियमावली)|(?:नियम|नियमावली)\s*(?:र|तथा|,)\s*(?:निर्देशिका|ऐन))/iu.test(
        normalizedWithDigits
      );
      if (isCompoundCategoryPair || !hasNamedTitleModifier) {
        // Avoid accidentally locking "संविधान" to Folder 1 if user only said "संविधानमा..." -> let PDF/constitution matching work inside Folder 1 cleanly
        matchedSpecs.push(spec);
      }
    }
  }

  const stripScopeCategoriesFromQuery = (qText: string, specs: FolderCategoryPattern[]): string => {
    let out = qText;
    for (const s of specs) {
      out = out.replace(s.stripRx, ' ');
    }
    // Strip leading or trailing scope connector phrases like "संविधान, ऐन र नियममा", "नियमावलीमा", "ऐनमा"
    out = out
      .replace(
        /^\s*(?:(?:संविधान|संबिधान|ऐन(?:हरू|हरु)?|नियम(?:हरू|हरु)?|नियमावली(?:हरू|हरु)?|अध्यादेश(?:हरू|हरु)?|निर्देशिका(?:हरू|हरु)?|मुलुकी\s*ऐन)(?:\s*(?:,|र|अनि|तथा|वा|\/|\+)\s*|\s+))*(?:संविधान|संबिधान|ऐन(?:हरू|हरु)?|नियम(?:हरू|हरु)?|नियमावली(?:हरू|हरु)?|अध्यादेश(?:हरू|हरु)?|निर्देशिका(?:हरू|हरु)?)(?:\s*(?:मा|भित्र|अन्तर्गत|को|का|की))+\s*/iu,
        ' '
      )
      .replace(
        /\s*(?:संविधान|संबिधान|ऐन(?:हरू|हरु)?|नियम(?:हरू|हरु)?|नियमावली(?:हरू|हरु)?|अध्यादेश(?:हरू|हरु)?|निर्देशिका(?:हरू|हरु)?)\s*(?:र|तथा|\/|\+)?\s*(?:नियम(?:हरू|हरु)?|नियमावली(?:हरू|हरु)?|ऐन(?:हरू|हरु)?)?\s*(?:मा|भित्र|अन्तर्गत)\s*$/iu,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();
    return out || qText;
  };

  if (matchedSpecs.length >= 2) {
    // Tier 3: Multi-folder union lock (e.g. "ऐन र नियम" -> Folder 2 + Folder 4)
    const unique = Array.from(new Map(matchedSpecs.map(s => [s.folderId, s])).values());
    const cleaned = stripScopeCategoriesFromQuery(raw, unique);
    return {
      tier: 3,
      scopeBadge: unique.map(u => u.shortLabel).join(' + '),
      folderIds: unique.map(u => u.folderId),
      folderLabels: unique.map(u => u.fullLabel),
      cleanedQuery: cleaned,
    };
  }

  if (matchedSpecs.length === 1 || params.lockedFolderFromAlias) {
    const single = matchedSpecs[0];
    const folderId = single ? single.folderId : params.lockedFolderFromAlias!.folderId;
    const badge = single ? single.fullLabel : params.lockedFolderFromAlias!.labelNe;
    const cleaned = single ? stripScopeCategoriesFromQuery(raw, [single]) : raw;
    return {
      tier: 2,
      scopeBadge: badge,
      folderIds: [folderId],
      folderLabels: [badge],
      cleanedQuery: cleaned,
    };
  }

  // Tier 4: Global All-84-PDF search
  return {
    tier: 4,
    scopeBadge: `सबै ${toDevanagariNum(totalPdfs)} PDF`,
    folderIds: [],
    folderLabels: [],
    cleanedQuery: raw,
  };
}

export function filterDocsAndRowsByFolderIds(
  documents: DocumentSummary[],
  allRows: LegalRow[],
  folderIds: string[],
  folderLabels: string[]
): { documents: DocumentSummary[]; allRows: LegalRow[] } {
  if (!folderIds || folderIds.length === 0) {
    return { documents, allRows };
  }
  const normalizedTargets = folderIds.map(id => toAsciiDigits(id).replace(/\.+$/, '').trim());

  const docBelongs = (doc: DocumentSummary): boolean => {
    const docF = toAsciiDigits(String(doc.folderId || doc.folderName || '')).trim();
    const docPrefix = docF.match(/^(\d+)/)?.[1] || docF.replace(/\.+$/, '');
    if (normalizedTargets.includes(docPrefix)) return true;
    const pathF = toAsciiDigits(String(doc.path || ''));
    return normalizedTargets.some(t => pathF.includes(`/${t}.`) || pathF.startsWith(`pdfs/${t}.`));
  };

  const scopedDocs = documents.filter(docBelongs);
  const scopedDocPaths = new Set(scopedDocs.map(d => d.path));
  const scopedRows = allRows.filter(row => {
    if (scopedDocPaths.has(row.pdf_path)) return true;
    for (let i = 0; i < folderIds.length; i++) {
      if (rowBelongsToFolder(row, folderIds[i], folderLabels[i] || folderIds[i])) {
        return true;
      }
    }
    return false;
  });

  return { documents: scopedDocs, allRows: scopedRows };
}

export function extractPhoneticCandidateTerms(text: string): string[] {
  const mapped = normalizeSearchText(toAsciiDigits(nepaliWordsToDigits(text || '')));
  if (!mapped) return [];
  const out = new Set<string>();
  for (const w of mapped.split(/\s+/)) {
    if (!w || w.length < 2) continue;
    out.add(normalizePhoneticNepali(w));
    if (/[\u0900-\u097f]/.test(w)) {
      const [f, s] = transliterateDevaWordPair(w);
      if (f) out.add(normalizePhoneticRoman(f));
      if (s) out.add(normalizePhoneticRoman(s));
    } else if (/^[a-z0-9]+$/i.test(w)) {
      out.add(normalizePhoneticRoman(w));
    }
  }
  return Array.from(out).filter(Boolean);
}
