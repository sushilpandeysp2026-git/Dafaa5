#!/usr/bin/env node
/**
 * Builds public/data/folder_pdf_registry.json grouping all 84 PDFs across Folders 1 to 13
 * with Nepali + Roman phonetic aliases (ब/व, श/ष/स, ि/ी, ु/ू, ं/ँ, एक–पचास).
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DOCS_SUMMARY_PATH = path.join(ROOT, 'src', 'data', 'documents_summary.json');
const OUT_REGISTRY_PATH = path.join(ROOT, 'public', 'data', 'folder_pdf_registry.json');

const DEVA_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

function toDevaDigits(val) {
  return String(val ?? '').replace(/[0-9]/g, d => DEVA_DIGITS[Number(d)] || d);
}

function toAsciiDigits(val) {
  const map = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
  return String(val ?? '').replace(/[०-९]/g, ch => map[ch] ?? ch);
}

function foldNepaliPhonetic(text) {
  return String(text || '')
    .normalize('NFC')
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

const CONSONANT_MAP = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'yn',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'b',
  'श': 's', 'ष': 's', 'स': 's', 'ह': 'h',
};

const VOWEL_MAP = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u',
  'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
};

const MATRA_MAP = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u',
  'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
};

function toRomanPhonetic(word) {
  const s = toAsciiDigits(String(word || '').normalize('NFC'));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === 'क' && s[i + 1] === '्' && s[i + 2] === 'ष') {
      out += 'ksh';
      i += 2;
      continue;
    }
    if (ch === 'ज' && s[i + 1] === '्' && s[i + 2] === 'ञ') {
      out += 'gy';
      i += 2;
      continue;
    }
    if (CONSONANT_MAP[ch]) {
      out += CONSONANT_MAP[ch];
      const next = s[i + 1];
      if (next === '्') {
        i += 1;
      } else if (MATRA_MAP[next]) {
        out += MATRA_MAP[next];
        i += 1;
      } else if (next && next !== 'ं' && next !== 'ँ' && i < s.length - 1) {
        out += 'a';
      }
    } else if (VOWEL_MAP[ch]) {
      out += VOWEL_MAP[ch];
    } else if (ch === 'ं' || ch === 'ँ') {
      out += 'n';
    } else if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    }
  }
  return out;
}

function cleanPdfTitle(filename) {
  return String(filename || '')
    .replace(/(\.pdf)+$/gi, '')
    .replace(/^\s*[०-९0-9]+(?:\.[०-९0-9]+)*\.?\s*/u, '')
    .replace(/^\s*संगालो\s*[-–—]?\s*[०-९0-9]+\s*[-–—:]\s*/u, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/,\s*[०-९0-9]{4}\s*[-/.]\s*[०-९0-9]{1,2}\s*[-/.]\s*[०-९0-9]{1,2}.*$/u, '')
    .replace(/\s+[०-९0-9]{4}\s*[-/.]\s*[०-९0-9]{1,2}\s*[-/.]\s*[०-९0-9]{1,2}.*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractYears(text) {
  const ascii = toAsciiDigits(text).replace(/\b(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ');
  return Array.from(new Set(ascii.match(/\b(?:19|20)\d{2}\b/g) || []));
}

const FOLDER_METADATA_BY_NUM = {
  1: {
    categoryKey: 'constitution_code',
    spokenLabel: 'संविधान र मुलुकी संहिता',
    aliasesNe: ['संविधान', 'संबिधान', 'मुलुकी ऐन', 'मुलुकी संहिता', 'फोल्डर १', 'फोल्डर एक', 'पहिलो फोल्डर'],
    aliasesEn: ['constitution', 'samvidhan', 'sambidhan', 'muluki', 'code', 'folder 1'],
  },
  2: {
    categoryKey: 'act',
    spokenLabel: 'ऐन',
    aliasesNe: ['ऐन', 'ऐनहरू', 'ऐनहरु', 'ऐन फोल्डर', 'फोल्डर २', 'फोल्डर दुई', 'दोस्रो फोल्डर'],
    aliasesEn: ['ain', 'aen', 'act', 'acts', 'folder 2'],
  },
  3: {
    categoryKey: 'ordinance',
    spokenLabel: 'अध्यादेश',
    aliasesNe: ['अध्यादेश', 'अध्यादेश फोल्डर', 'फोल्डर ३', 'फोल्डर तीन', 'तेस्रो फोल्डर'],
    aliasesEn: ['adhyadesh', 'ordinance', 'ordinances', 'folder 3'],
  },
  4: {
    categoryKey: 'rules',
    spokenLabel: 'नियमावली',
    aliasesNe: ['नियम', 'नियमावली', 'नियमहरू', 'नियमहरु', 'नियमावली फोल्डर', 'फोल्डर ४', 'फोल्डर चार'],
    aliasesEn: ['niyam', 'niyama', 'niyamawali', 'niyamabali', 'rule', 'rules', 'regulation', 'folder 4'],
  },
  5: {
    categoryKey: 'directive',
    spokenLabel: 'निर्देशिका र कार्यविधि',
    aliasesNe: ['निर्देशिका', 'कार्यविधि', 'मापदण्ड', 'परिपत्र', 'निर्देशिका फोल्डर', 'फोल्डर ५', 'फोल्डर पाँच'],
    aliasesEn: ['nirdeshika', 'karyabidhi', 'karyavidhi', 'mapdanda', 'directive', 'procedure', 'folder 5'],
  },
  8: {
    categoryKey: 'anti_corruption',
    spokenLabel: 'अख्तियार र भ्रष्टाचार निवारण',
    aliasesNe: ['अख्तियार', 'भ्रष्टाचार', 'फोल्डर ८', 'फोल्डर आठ'],
    aliasesEn: ['akhtiyar', 'bhrastachar', 'ciaa', 'anti corruption', 'folder 8'],
  },
  9: {
    categoryKey: 'land_commission',
    spokenLabel: 'भूमि समस्या समाधान समिति',
    aliasesNe: ['भूमि आयोग', 'भूमि समस्या समाधान समिति', 'सुकुम्बासी आयोग', 'गठन आदेश', 'फोल्डर ९', 'फोल्डर नौ'],
    aliasesEn: ['bhumi aayog', 'land commission', 'sukumbasi commission', 'folder 9'],
  },
  10: {
    categoryKey: 'compendium',
    spokenLabel: 'कानुनी संगालो',
    aliasesNe: ['कानुनी संगालो', 'संगालो', 'फोल्डर १०', 'फोल्डर दश'],
    aliasesEn: ['kanuni sangalo', 'sangalo', 'compendium', 'folder 10'],
  },
  11: {
    categoryKey: 'related_laws',
    spokenLabel: 'जोड्नु पर्ने कानुन',
    aliasesNe: ['जोड्नु पर्ने कानुन', 'जोड्नुपर्ने कानुन', 'फोल्डर ११', 'फोल्डर एघार'],
    aliasesEn: ['jodnuparne kanun', 'related laws', 'folder 11'],
  },
  12: {
    categoryKey: 'malpot_napi',
    spokenLabel: 'मालपोत नापी सम्बन्धी कानुन',
    aliasesNe: ['मालपोत नापी', 'मालपोत र नापी', 'फोल्डर १२', 'फोल्डर बाह्र'],
    aliasesEn: ['malpot napi', 'malpot', 'napi', 'folder 12'],
  },
  13: {
    categoryKey: 'purja_process',
    spokenLabel: 'जिल्ला समितिले पुर्जा बाँड्ने प्रक्रिया',
    aliasesNe: ['पुर्जा बाँड्ने', 'जिल्ला समिति', 'पुर्जा वितरण प्रक्रिया', 'फोल्डर १३', 'फोल्डर तेह्र'],
    aliasesEn: ['purja distribution', 'jilla samiti', 'folder 13'],
  },
};

function buildRegistry() {
  if (!fs.existsSync(DOCS_SUMMARY_PATH)) {
    throw new Error(`Missing source file: ${DOCS_SUMMARY_PATH}`);
  }
  const rawDocs = JSON.parse(fs.readFileSync(DOCS_SUMMARY_PATH, 'utf8'));
  const docs = Array.isArray(rawDocs) ? rawDocs : (rawDocs.documents || []);

  const folderGroups = new Map();

  for (const d of docs) {
    const folderId = String(d.folderId || '').trim() || 'other';
    const folderName = String(d.folderName || folderId).trim();
    const numMatch = toAsciiDigits(folderId || folderName).match(/^(\d+)/);
    const folderNum = numMatch ? Number(numMatch[1]) : 99;
    const meta = FOLDER_METADATA_BY_NUM[folderNum] || {
      categoryKey: `folder_${folderNum}`,
      spokenLabel: folderName.replace(/^[०-९0-9]+\.\s*/, '').trim() || folderName,
      aliasesNe: [folderName],
      aliasesEn: [`folder ${folderNum}`],
    };

    if (!folderGroups.has(folderId)) {
      folderGroups.set(folderId, {
        folderNum,
        folderId,
        folderName,
        categoryKey: meta.categoryKey,
        spokenLabel: meta.spokenLabel,
        aliasesNe: meta.aliasesNe,
        aliasesEn: meta.aliasesEn,
        phoneticAliases: Array.from(
          new Set([
            ...meta.aliasesNe.map(a => foldNepaliPhonetic(a)),
            ...meta.aliasesEn.map(a => a.toLowerCase()),
          ].filter(Boolean))
        ),
        pdfs: [],
      });
    }

    const cleanTitle = cleanPdfTitle(d.filename);
    const years = extractYears(cleanTitle);
    const coreWords = foldNepaliPhonetic(toAsciiDigits(cleanTitle))
      .split(/\s+/)
      .filter(w => w.length >= 2);
    const romanAliases = Array.from(
      new Set(
        cleanTitle
          .split(/[\s,।.;:!?()-]+/)
          .filter(Boolean)
          .map(w => toRomanPhonetic(w))
          .filter(w => w.length >= 2)
      )
    );

    const isPrimaryFolder = folderNum !== 10 && folderNum !== 11 && folderNum !== 12;

    folderGroups.get(folderId).pdfs.push({
      path: d.path,
      filename: d.filename,
      cleanTitle,
      folderId,
      folderName,
      folderNum,
      subfolderName: d.subfolderName || '',
      isPrimaryFolder,
      years,
      foldedTitle: foldNepaliPhonetic(toAsciiDigits(cleanTitle)),
      foldedAliases: Array.from(
        new Set(
          [
            foldNepaliPhonetic(toAsciiDigits(cleanTitle)),
            foldNepaliPhonetic(toDevaDigits(cleanTitle)),
            ...coreWords,
          ].filter(Boolean)
        )
      ),
      romanAliases,
      totalRows: Number(d.totalRows || 0),
    });
  }

  const folders = Array.from(folderGroups.values()).sort((a, b) => a.folderNum - b.folderNum);
  const totalPdfs = folders.reduce((acc, f) => acc + f.pdfs.length, 0);

  const payload = {
    version: 1,
    generatedAt: new Date().toISOString(),
    totalFolders: folders.length,
    totalPdfs,
    folders,
  };

  fs.mkdirSync(path.dirname(OUT_REGISTRY_PATH), { recursive: true });
  fs.writeFileSync(OUT_REGISTRY_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`Generated ${OUT_REGISTRY_PATH} (${totalPdfs} PDFs across ${folders.length} folders)`);
}

buildRegistry();
