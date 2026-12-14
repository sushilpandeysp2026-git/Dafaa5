import type { DocumentSummary } from '../types.js';
import {
  cleanPdfTitleForSpeech,
  extractPdfPublicationDate,
} from './cleanSpokenNepali.js';
import {
  canonicalizeRomanToken,
  foldNepaliPhonetic,
  normalizeSearchText,
  toAsciiDigits,
  transliterateDevaWordPair,
} from './legalSearch.js';
import {
  canonicalDedupDocKey,
  isLinkingCompendiumFolder,
  parseDevaInt,
} from './urlUtils.js';

export interface PdfVoiceIndexEntry {
  path: string;
  filename: string;
  cleanTitle: string;
  folderId: string;
  folderName: string;
  subfolderName: string;
  isPrimaryFolder: boolean;
  instrumentType:
    | 'constitution'
    | 'code'
    | 'act'
    | 'ordinance'
    | 'rules'
    | 'directive'
    | 'procedure'
    | 'standard'
    | 'order'
    | 'circular'
    | 'other';
  enactmentYears: string[];
  issueDateBs: string;
  amendmentNote: string;
  coreTokens: string[];
  romanTokens: string[];
  aliases: string[];
  uniqueHints: string[];
}

export interface PdfVoiceFolderGroup {
  folderId: string;
  folderName: string;
  folderAliases: string[];
  pdfCount: number;
  pdfs: PdfVoiceIndexEntry[];
}

export interface PdfVoiceIndexFile {
  version: number;
  updatedAt: string;
  totalFolders: number;
  totalPdfs: number;
  folders: PdfVoiceFolderGroup[];
}

const INDEX_TYPE_TOKENS = new Set([
  'संविधान',
  'संबिधान',
  'संहिता',
  'अध्यादेश',
  'नियमावली',
  'नियमहरु',
  'नियमहरू',
  'नियम',
  'निर्देशिका',
  'निदेशिका',
  'कार्यविधि',
  'मापदण्ड',
  'परिपत्र',
  'आदेश',
  'ऐन',
]);

const INDEX_STOPWORDS = new Set([
  'नेपाल',
  'नेपालको',
  'सम्बन्धी',
  'सम्बन्धि',
  'तथा',
  'वा',
  'अथवा',
  'र',
  'को',
  'का',
  'की',
  'के',
  'मा',
  'बाट',
  'लाई',
  'ले',
  'गरी',
  'गर्न',
  'गर्ने',
  'मार्फत',
  'तत्कालीन',
  'मन्त्रालय',
  'मन्त्रालयको',
  'केही',
  'केहि',
  'नेपालमा',
  'संगालो',
]);

const TYPE_TO_NEPALI_WORDS: Record<PdfVoiceIndexEntry['instrumentType'], string[]> = {
  constitution: ['संविधान', 'संबिधान'],
  code: ['संहिता'],
  act: ['ऐन'],
  ordinance: ['अध्यादेश'],
  rules: ['नियमावली', 'नियमहरू', 'नियमहरु', 'नियम'],
  directive: ['निर्देशिका'],
  procedure: ['कार्यविधि'],
  standard: ['मापदण्ड'],
  order: ['आदेश'],
  circular: ['परिपत्र'],
  other: [],
};

const TYPE_TO_ROMAN_WORDS: Record<PdfVoiceIndexEntry['instrumentType'], string[]> = {
  constitution: ['sambidhan', 'samvidhan', 'constitution'],
  code: ['sanhita', 'samhita', 'code'],
  act: ['ain', 'aen', 'act'],
  ordinance: ['adhyadesh', 'ordinance'],
  rules: ['niyam', 'niyamharu', 'niyamawali', 'niyamabali', 'rules', 'rule'],
  directive: ['nirdeshika', 'nideshika', 'directive'],
  procedure: ['karyabidhi', 'karyavidhi', 'procedure'],
  standard: ['mapdanda', 'standard'],
  order: ['aadesh', 'adesh', 'order'],
  circular: ['paripatra', 'circular'],
  other: [],
};

function inferInstrumentType(
  cleanTitle: string,
  folderName: string,
  category?: string
): PdfVoiceIndexEntry['instrumentType'] {
  const titleHay = normalizeSearchText(cleanTitle || '');
  const checkType = (hay: string): PdfVoiceIndexEntry['instrumentType'] | null => {
    if (/संविधान|संबिधान|constitution/.test(hay)) return 'constitution';
    if (/संहिता/.test(hay)) return 'code';
    if (/अध्यादेश/.test(hay)) return 'ordinance';
    if (/नियमावली|नियमहरु|नियमहरू|\bनियम\b/.test(hay)) return 'rules';
    if (/निर्देशिका|निदेशिका/.test(hay)) return 'directive';
    if (/कार्यविधि|कार्य\s*संचालन\s*विधि|कार्यसञ्चालन\s*विधि/.test(hay)) return 'procedure';
    if (/मापदण्ड/.test(hay)) return 'standard';
    if (/परिपत्र/.test(hay)) return 'circular';
    if (/आदेश/.test(hay)) return 'order';
    if (/ऐन/.test(hay)) return 'act';
    return null;
  };

  const fromTitle = checkType(titleHay);
  if (fromTitle) return fromTitle;

  const fNum = parseDevaInt(folderName);
  if (fNum === 2) return 'act';
  if (fNum === 3) return 'ordinance';
  if (fNum === 4) return 'rules';
  if (fNum === 5) return 'directive';

  const catFrom = checkType(normalizeSearchText(category || ''));
  return catFrom || 'other';
}

function extractCoreTokensFromCleanTitle(cleanTitle: string): string[] {
  const norm = normalizeSearchText(toAsciiDigits(cleanTitle || ''));
  if (!norm) return [];
  const raw = norm.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const tok of raw) {
    if (tok.length < 2) continue;
    if (/^\d+$/.test(tok)) continue;
    if (INDEX_TYPE_TOKENS.has(tok) || INDEX_STOPWORDS.has(tok)) continue;
    if (!out.includes(tok)) out.push(tok);
  }
  return out;
}

function buildRomanTokensForTitle(
  cleanTitle: string,
  instrumentType: PdfVoiceIndexEntry['instrumentType'],
  enactmentYears: string[],
  amendmentNote: string
): string[] {
  const tokens = new Set<string>();
  const words = normalizeSearchText(toAsciiDigits(`${cleanTitle} ${amendmentNote}`))
    .split(/\s+/)
    .filter(Boolean);

  for (const w of words) {
    if (/^\d{4}$/.test(w)) {
      tokens.add(w);
      continue;
    }
    if (/[\u0900-\u097f]/.test(w)) {
      const [full, schwa] = transliterateDevaWordPair(w);
      if (full && full.length >= 2) tokens.add(full);
      if (schwa && schwa.length >= 2) tokens.add(schwa);
    } else if (/^[a-z0-9]+$/i.test(w)) {
      tokens.add(canonicalizeRomanToken(w));
    }
  }

  for (const y of enactmentYears) tokens.add(y);
  for (const rw of TYPE_TO_ROMAN_WORDS[instrumentType] || []) {
    tokens.add(canonicalizeRomanToken(rw));
  }

  return Array.from(tokens);
}

function buildFolderAliases(folderId: string, folderName: string): string[] {
  const cleanFolder = (folderName || '').replace(/^[०-९0-9]+\.\s*/, '').trim();
  const asciiNum = toAsciiDigits(folderId || folderName).match(/^(\d+)/)?.[1] || '';
  const aliases = new Set<string>();
  if (folderName) aliases.add(folderName);
  if (cleanFolder) {
    aliases.add(cleanFolder);
    aliases.add(`${cleanFolder} फोल्डर`);
  }
  if (asciiNum) {
    aliases.add(`फोल्डर ${asciiNum}`);
    aliases.add(`folder ${asciiNum}`);
    aliases.add(`फोल्डर ${toDevaSimple(asciiNum)}`);
  }
  if (asciiNum === '1') aliases.add('संविधान फोल्डर');
  if (asciiNum === '2') aliases.add('ऐन फोल्डर');
  if (asciiNum === '3') aliases.add('अध्यादेश फोल्डर');
  if (asciiNum === '4') aliases.add('नियमावली फोल्डर');
  if (asciiNum === '5') aliases.add('निर्देशिका फोल्डर');
  if (asciiNum === '8') aliases.add('अख्तियार फोल्डर');
  if (asciiNum === '9') aliases.add('भूमि आयोग फोल्डर');
  if (asciiNum === '10') aliases.add('संगालो फोल्डर');
  if (asciiNum === '12') aliases.add('मालपोत नापी फोल्डर');
  if (asciiNum === '13') aliases.add('पुर्जा फोल्डर');
  return Array.from(aliases);
}

function toDevaSimple(s: string): string {
  const map = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
  return String(s || '').replace(/\d/g, d => map[Number(d)] || d);
}

export function buildPdfVoiceIndexData(docs: DocumentSummary[]): PdfVoiceIndexFile {
  const activeDocs = (docs || []).filter(d => d && (d.path || d.filename));
  const candidateHintOwners = new Map<string, Set<string>>();

  type DraftEntry = Omit<PdfVoiceIndexEntry, 'uniqueHints'> & {
    dedupKey: string;
    candidateHints: string[];
  };

  const drafts: DraftEntry[] = [];

  for (const doc of activeDocs) {
    const filename = (doc.filename || doc.path.split('/').pop() || '').trim();
    const cleanTitle = cleanPdfTitleForSpeech(filename) || filename.replace(/(?:\.pdf)+$/gi, '');
    const folderName = (doc.folderName || '').trim();
    const folderId =
      (doc.folderId || '').trim() ||
      (folderName.match(/^([०-९0-9]+\.)/)?.[1] || '०.');
    const subfolderName = (doc.subfolderName || '').trim();
    const isPrimaryFolder = !isLinkingCompendiumFolder(folderId || folderName || doc.path);
    const instrumentType = inferInstrumentType(cleanTitle, folderName, doc.category);
    const { issueDateBs, amendmentNote } = extractPdfPublicationDate(filename, {
      issueDateBs: (doc as any).issueDateBs,
      amendmentLabel: (doc as any).amendmentLabel,
    });

    const asciiClean = toAsciiDigits(cleanTitle);
    const enactmentYears = Array.from(new Set(asciiClean.match(/\b(?:19|20)\d{2}\b/g) || []));
    const coreTokens = extractCoreTokensFromCleanTitle(cleanTitle);
    const romanTokens = buildRomanTokensForTitle(
      cleanTitle,
      instrumentType,
      enactmentYears,
      amendmentNote
    );

    const aliasesSet = new Set<string>();
    aliasesSet.add(cleanTitle);
    aliasesSet.add(asciiClean);
    if (foldNepaliPhonetic(normalizeSearchText(cleanTitle))) {
      aliasesSet.add(normalizeSearchText(cleanTitle));
    }

    const typeWordsNe = TYPE_TO_NEPALI_WORDS[instrumentType] || [];
    const typeWordsRo = TYPE_TO_ROMAN_WORDS[instrumentType] || [];
    const primaryTypeNe = typeWordsNe[0] || '';
    const primaryTypeRo = typeWordsRo[0] || '';

    const candidateHints = new Set<string>();
    candidateHints.add(normalizeSearchText(asciiClean));

    // Type + year hints (e.g. "ऐन 2019", "ain 2019", "नियम 2021", "niyam 2021")
    for (const yr of enactmentYears) {
      for (const tw of typeWordsNe) {
        const h = `${tw} ${yr}`;
        aliasesSet.add(h);
        aliasesSet.add(`${tw} ${toDevaSimple(yr)}`);
        candidateHints.add(normalizeSearchText(h));
      }
      for (const rw of typeWordsRo) {
        const h = `${rw} ${yr}`;
        aliasesSet.add(h);
        candidateHints.add(h);
      }
      if (coreTokens[0]) {
        const [rFull, rSchwa] = transliterateDevaWordPair(coreTokens[0]);
        for (const tw of typeWordsNe) {
          const h = `${coreTokens[0]} ${tw} ${yr}`;
          aliasesSet.add(h);
          candidateHints.add(normalizeSearchText(h));
        }
        if (primaryTypeRo) {
          if (rFull) {
            const h = `${rFull} ${primaryTypeRo} ${yr}`;
            aliasesSet.add(h);
            candidateHints.add(h);
          }
          if (rSchwa && rSchwa !== rFull) {
            const h = `${rSchwa} ${primaryTypeRo} ${yr}`;
            aliasesSet.add(h);
            candidateHints.add(h);
          }
        }
        candidateHints.add(normalizeSearchText(`${coreTokens[0]} ${yr}`));
      }
    }

    // Core-token + type hints (e.g. "जग्गा नापजाँच ऐन", "भूमि नियम", "उखडा नियम")
    if (coreTokens.length > 0 && primaryTypeNe) {
      const joinedCore = coreTokens.slice(0, 3).join(' ');
      for (const tw of typeWordsNe) {
        aliasesSet.add(`${joinedCore} ${tw}`);
        candidateHints.add(normalizeSearchText(`${joinedCore} ${tw}`));
        if (coreTokens[0]) {
          candidateHints.add(normalizeSearchText(`${coreTokens[0]} ${tw}`));
        }
      }
      if (primaryTypeRo && coreTokens[0]) {
        const coreRo = coreTokens
          .slice(0, 3)
          .map(t => transliterateDevaWordPair(t)[1] || transliterateDevaWordPair(t)[0])
          .filter(Boolean)
          .join(' ');
        if (coreRo) {
          aliasesSet.add(`${coreRo} ${primaryTypeRo}`);
          candidateHints.add(`${coreRo} ${primaryTypeRo}`);
        }
        const firstRo = transliterateDevaWordPair(coreTokens[0])[1];
        if (firstRo) {
          for (const rw of typeWordsRo.slice(0, 2)) {
            aliasesSet.add(`${firstRo} ${rw}`);
            candidateHints.add(`${firstRo} ${rw}`);
          }
        }
      }
    }

    // Compound full Romanized clean title alias
    const fullRomanClean = normalizeSearchText(asciiClean)
      .split(/\s+/)
      .map(w => {
        if (/^\d+$/.test(w)) return w;
        if (/[\u0900-\u097f]/.test(w)) {
          return transliterateDevaWordPair(w)[1] || transliterateDevaWordPair(w)[0] || w;
        }
        return canonicalizeRomanToken(w);
      })
      .filter(Boolean)
      .join(' ');
    if (fullRomanClean) {
      aliasesSet.add(fullRomanClean);
    }

    // Amendment-specific disambiguation hints (for matching when spoken, NOT for speaking back)
    if (amendmentNote) {
      const amendWords = normalizeSearchText(toAsciiDigits(amendmentNote))
        .split(/\s+/)
        .filter(w => w.length >= 3 && !/^\d+$/.test(w) && w !== 'संशोधन');
      for (const aw of amendWords) {
        if (coreTokens[0]) {
          aliasesSet.add(`${coreTokens[0]} ${aw}`);
          const [af, as] = transliterateDevaWordPair(aw);
          const [cf, cs] = transliterateDevaWordPair(coreTokens[0]);
          if (cf && af) aliasesSet.add(`${cf} ${af}`);
          if (cs && as) aliasesSet.add(`${cs} ${as}`);
        }
      }
    }

    const dedupKey = canonicalDedupDocKey(filename || doc.path) || doc.path;
    for (const h of candidateHints) {
      if (!h) continue;
      let set = candidateHintOwners.get(h);
      if (!set) {
        set = new Set<string>();
        candidateHintOwners.set(h, set);
      }
      set.add(dedupKey);
    }

    drafts.push({
      path: doc.path,
      filename,
      cleanTitle,
      folderId,
      folderName,
      subfolderName,
      isPrimaryFolder,
      instrumentType,
      enactmentYears,
      issueDateBs,
      amendmentNote,
      coreTokens,
      romanTokens,
      aliases: Array.from(aliasesSet).filter(Boolean),
      dedupKey,
      candidateHints: Array.from(candidateHints).filter(Boolean),
    });
  }

  // Group folder-wise and attach uniquely disambiguating hints per PDF
  const folderMap = new Map<string, PdfVoiceFolderGroup>();
  for (const d of drafts) {
    const uniqueHints = d.candidateHints.filter(h => {
      const owners = candidateHintOwners.get(h);
      return owners && owners.size === 1;
    });

    const entry: PdfVoiceIndexEntry = {
      path: d.path,
      filename: d.filename,
      cleanTitle: d.cleanTitle,
      folderId: d.folderId,
      folderName: d.folderName,
      subfolderName: d.subfolderName,
      isPrimaryFolder: d.isPrimaryFolder,
      instrumentType: d.instrumentType,
      enactmentYears: d.enactmentYears,
      issueDateBs: d.issueDateBs,
      amendmentNote: d.amendmentNote,
      coreTokens: d.coreTokens,
      romanTokens: d.romanTokens,
      aliases: d.aliases,
      uniqueHints,
    };

    const fKey = d.folderName || d.folderId || 'अन्य';
    let group = folderMap.get(fKey);
    if (!group) {
      group = {
        folderId: d.folderId,
        folderName: fKey,
        folderAliases: buildFolderAliases(d.folderId, fKey),
        pdfCount: 0,
        pdfs: [],
      };
      folderMap.set(fKey, group);
    }
    group.pdfs.push(entry);
    group.pdfCount = group.pdfs.length;
  }

  const folders = Array.from(folderMap.values()).sort((a, b) => {
    const fa = parseDevaInt(a.folderId || a.folderName);
    const fb = parseDevaInt(b.folderId || b.folderName);
    if (fa !== fb) return fa - fb;
    return a.folderName.localeCompare(b.folderName, 'ne');
  });

  for (const f of folders) {
    f.pdfs.sort((a, b) => a.filename.localeCompare(b.filename, 'ne'));
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    totalFolders: folders.length,
    totalPdfs: drafts.length,
    folders,
  };
}
