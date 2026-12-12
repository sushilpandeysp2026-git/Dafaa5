import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const BACKUPS_DIR = path.join(ROOT, 'backups');
const SHARDS_DIR = path.join(DATA_DIR, 'summary-shards');
const PUBLIC_SHARDS_DIR = path.join(PUBLIC_DATA_DIR, 'summary-shards');

function sha256Short(input, len = 12) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, len);
}

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeTitleForCompare(raw) {
  return normalizeText(raw)
    .toLowerCase()
    .replace(/[()[\]{}.,:;।'"`\-–—_/\\•*#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericSectionTitle(title) {
  const clean = normalizeText(title);
  if (!clean) return true;
  return /^(दफा|धारा|नियम|निर्देशन|उपदफा|बुँदा|परिच्छेद|अनुसूची)\s*[०-९0-9]+\s*[क-ह]?\s*[.:।-]*$/i.test(
    clean
  );
}

function normalizePdfKey(pdfPath, pdfName) {
  return normalizeText(pdfPath || pdfName || 'unknown').toLowerCase();
}

function tokenOverlapScore(a, b) {
  const ta = new Set(normalizeTitleForCompare(a).split(' ').filter(w => w.length >= 2));
  const tb = new Set(normalizeTitleForCompare(b).split(' ').filter(w => w.length >= 2));
  if (ta.size === 0 || tb.size === 0) return 0;
  let hits = 0;
  for (const w of ta) if (tb.has(w)) hits++;
  return hits / Math.max(ta.size, tb.size);
}

function buildOfficialTitleMap() {
  const allRowsPath = path.join(ROOT, 'src', 'data', 'all_rows.json');
  const map = new Map();
  if (!fs.existsSync(allRowsPath)) return map;
  const rows = JSON.parse(fs.readFileSync(allRowsPath, 'utf8'));
  if (!Array.isArray(rows)) return map;

  for (const r of rows) {
    const pdfKey = normalizePdfKey(r.pdf_path, r.pdf_name);
    const pdfNameKey = normalizeText(r.pdf_name || '').toLowerCase();
    const sec = normalizeText(r.section_id || r.dafa || '');
    const title = normalizeText(r.title_name || r.title || '');
    if (!sec || !title) continue;
    const keys = [
      `${pdfKey}::${sec}`,
      `${pdfKey}::${sec.replace(/\.$/, '')}`,
      `${pdfNameKey}::${sec}`,
      `${pdfNameKey}::${sec.replace(/\.$/, '')}`,
    ];
    for (const k of keys) {
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(title);
    }
  }
  return map;
}

function looksCrossContaminatedForPdf(record) {
  const pdfName = normalizeText(record.pdfName || '');
  const blob = `${record.titleName || ''} ${record.summaryNepali || ''}`;
  // Detect Civil Service Regulation summaries leaked into Land Rules PDF
  if (pdfName.includes('भूमि सम्बन्धी') && pdfName.includes('नियम')) {
    if (
      /निजामती|लोक सेवा आयोग|राजपत्राङ्कित|बढुवा समिति|संगठन संरचना र दरबन्दी|पद दर्ता गर्ने|नियुक्ति गर्ने प्रक्रिया|अस्थायी नियुक्ति|काज सम्बन्धी|तलब भत्ता|बिदा सम्बन्धी|पेशागत|विभागीय सजाय|कार्यसम्पादन मूल्याङ्कन|अवकाश|निवृत्तिभरण|उपदान|समूह तथा उपसमूहहरु|पदको कार्य विवरण|बढुवाका आधार|परिवीक्षा काल|सरुवा/.test(
        blob
      ) &&
      !/भूमि|जग्गा|मोही|मोहियानी|हदबन्दी|मालपोत|नापी|लगत|जमीन|बाली|कूत|कृषक|किसान|तल्सिङ|सुकुम्बासी/.test(
        blob
      )
    ) {
      return true;
    }
  }
  return false;
}

function scoreCandidate(record, officialTitles) {
  let score = 0;
  const title = normalizeText(record.titleName);
  const summary = normalizeText(record.summaryNepali);

  if (looksCrossContaminatedForPdf(record)) {
    score -= 10_000;
  }

  if (officialTitles.length > 0 && title) {
    let bestOverlap = 0;
    for (const ot of officialTitles) {
      const ov = tokenOverlapScore(title, ot);
      if (ov > bestOverlap) bestOverlap = ov;
    }
    score += bestOverlap * 500;
  }

  if (!isGenericSectionTitle(title)) score += 200;
  else score -= 120;

  if (summary.length >= 60) score += Math.min(180, Math.floor(summary.length / 5));
  if (Array.isArray(record.updafaItems) && record.updafaItems.length > 0) {
    score += Math.min(80, record.updafaItems.length * 10);
  }
  if (Array.isArray(record.keyObligations) && record.keyObligations.length > 0) {
    score += Math.min(40, record.keyObligations.length * 5);
  }
  if (normalizeText(record.updafaSummary).length > 20) score += 30;
  if (record.isPublic !== false) score += 20;

  return score;
}

function cleanDafaRecord(raw) {
  const next = { ...raw };
  next.docId = normalizeText(raw.docId);
  next.pdfPath = normalizeText(raw.pdfPath);
  next.pdfName = normalizeText(raw.pdfName);
  next.sectionId = normalizeText(raw.sectionId);
  next.titleName = normalizeText(raw.titleName);
  next.recordType = normalizeText(raw.recordType || 'दफा');
  next.anusuchiId = typeof raw.anusuchiId === 'string' ? normalizeText(raw.anusuchiId) : raw.anusuchiId;
  next.anusuchiTitle =
    typeof raw.anusuchiTitle === 'string' ? normalizeText(raw.anusuchiTitle) : raw.anusuchiTitle;
  next.summaryNepali = normalizeText(raw.summaryNepali);
  if (typeof raw.updafaSummary === 'string') {
    next.updafaSummary = normalizeText(raw.updafaSummary);
  }
  if (Array.isArray(raw.keyObligations)) {
    next.keyObligations = raw.keyObligations.map(x => normalizeText(String(x || ''))).filter(Boolean);
  }
  if (Array.isArray(raw.updafaItems)) {
    next.updafaItems = raw.updafaItems
      .filter(item => item && typeof item === 'object')
      .map(item => {
        const cleaned = { ...item };
        for (const k of Object.keys(cleaned)) {
          if (typeof cleaned[k] === 'string') cleaned[k] = normalizeText(cleaned[k]);
        }
        return cleaned;
      });
  }
  // Ensure valid अनुसूची entries always carry a readable fallback label without dropping them
  if (next.recordType === 'अनुसूची' && !next.titleName) {
    const label = [next.anusuchiId, next.anusuchiTitle].filter(Boolean).join(' — ');
    if (label) {
      next.titleName = label;
    }
  }
  return next;
}

function cleanPdfSummaryRecord(raw) {
  const next = { ...raw };
  next.docId = normalizeText(raw.docId);
  next.pdfPath = normalizeText(raw.pdfPath);
  next.pdfName = normalizeText(raw.pdfName);
  next.documentTitle = normalizeText(raw.documentTitle);
  next.overview = normalizeText(raw.overview);
  if (typeof raw.schedulesOverview === 'string') {
    next.schedulesOverview = normalizeText(raw.schedulesOverview);
  }
  if (Array.isArray(raw.keyPoints)) {
    next.keyPoints = raw.keyPoints.map(x => normalizeText(String(x || ''))).filter(Boolean);
  }
  if (Array.isArray(raw.complianceAndDeadlines)) {
    next.complianceAndDeadlines = raw.complianceAndDeadlines
      .map(x => normalizeText(String(x || '')))
      .filter(Boolean);
  }
  return next;
}

function main() {
  const summariesPath = path.join(DATA_DIR, 'summaries.json');
  if (!fs.existsSync(summariesPath)) {
    console.error('Missing data/summaries.json');
    process.exit(1);
  }

  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const rawContent = fs.readFileSync(summariesPath, 'utf8');
  const backupPath = path.join(BACKUPS_DIR, 'summaries.pre-clean.json');
  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, rawContent, 'utf8');
  }

  const parsed = JSON.parse(rawContent);
  const origDafas = Array.isArray(parsed.dafaSummaries) ? parsed.dafaSummaries : [];
  const origPdfSummaries = Array.isArray(parsed.pdfSummaries) ? parsed.pdfSummaries : [];
  const origPdfMeta = Array.isArray(parsed.pdfMetadata) ? parsed.pdfMetadata : [];
  const officialTitlesMap = buildOfficialTitleMap();

  const removedDafaDetails = [];
  const seenDocIds = new Set();
  const normalizedDafas = [];
  let anusuchiLabelsFilled = 0;

  for (const raw of origDafas) {
    const hadEmptyTitle = !normalizeText(raw.titleName);
    const cleaned = cleanDafaRecord(raw);
    if (hadEmptyTitle && cleaned.titleName && cleaned.recordType === 'अनुसूची') {
      anusuchiLabelsFilled++;
    }
    if (!cleaned.docId || seenDocIds.has(cleaned.docId)) {
      removedDafaDetails.push({
        reason: 'duplicate_doc_id',
        docId: cleaned.docId,
        pdfName: cleaned.pdfName,
        sectionId: cleaned.sectionId,
      });
      continue;
    }
    seenDocIds.add(cleaned.docId);
    normalizedDafas.push(cleaned);
  }

  // Group sectioned records by (pdfKey, recordType, sectionId) and resolve duplicates deterministically
  const grouped = new Map();
  const unsectioned = [];
  for (const rec of normalizedDafas) {
    if (!rec.sectionId) {
      unsectioned.push(rec);
      continue;
    }
    const key = `${normalizePdfKey(rec.pdfPath, rec.pdfName)}::${rec.recordType}::${rec.sectionId}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(rec);
  }

  const cleanedDafas = [...unsectioned];
  let crossContamRemoved = 0;
  let exactOrGenericDupsRemoved = 0;

  for (const [, candidates] of grouped) {
    if (candidates.length === 1) {
      cleanedDafas.push(candidates[0]);
      continue;
    }
    const sample = candidates[0];
    const pdfKey = normalizePdfKey(sample.pdfPath, sample.pdfName);
    const pdfNameKey = sample.pdfName.toLowerCase();
    const secClean = sample.sectionId.replace(/\.$/, '');
    const officialTitles = [
      ...(officialTitlesMap.get(`${pdfKey}::${sample.sectionId}`) || []),
      ...(officialTitlesMap.get(`${pdfKey}::${secClean}`) || []),
      ...(officialTitlesMap.get(`${pdfNameKey}::${sample.sectionId}`) || []),
      ...(officialTitlesMap.get(`${pdfNameKey}::${secClean}`) || []),
    ];

    const ranked = candidates
      .map(c => ({ record: c, score: scoreCandidate(c, officialTitles), contaminated: looksCrossContaminatedForPdf(c) }))
      .sort((a, b) => b.score - a.score);

    cleanedDafas.push(ranked[0].record);
    for (let i = 1; i < ranked.length; i++) {
      const dropped = ranked[i];
      if (dropped.contaminated) crossContamRemoved++;
      else exactOrGenericDupsRemoved++;
      removedDafaDetails.push({
        reason: dropped.contaminated ? 'cross_pdf_contamination' : 'duplicate_section_summary',
        docId: dropped.record.docId,
        keptDocId: ranked[0].record.docId,
        pdfName: dropped.record.pdfName,
        sectionId: dropped.record.sectionId,
        droppedTitle: dropped.record.titleName,
        keptTitle: ranked[0].record.titleName,
      });
    }
  }

  // Deduplicate PDF summaries: prefer `_full` record when partial single-page duplicates exist for same (pdfPath, mode, language)
  const pdfGroups = new Map();
  for (const raw of origPdfSummaries) {
    const cleaned = cleanPdfSummaryRecord(raw);
    const key = `${normalizePdfKey(cleaned.pdfPath, cleaned.pdfName)}::${cleaned.mode || 'executive'}::${cleaned.language || 'ne'}`;
    if (!pdfGroups.has(key)) pdfGroups.set(key, []);
    pdfGroups.get(key).push(cleaned);
  }

  const cleanedPdfSummaries = [];
  const removedPdfSummaryDetails = [];
  for (const [, arr] of pdfGroups) {
    if (arr.length === 1) {
      cleanedPdfSummaries.push(arr[0]);
      continue;
    }
    const ranked = [...arr].sort((a, b) => {
      const aFull = a.docId.endsWith('_full') || String(a.analyzedRange || '').includes('पूरा') ? 1 : 0;
      const bFull = b.docId.endsWith('_full') || String(b.analyzedRange || '').includes('पूरा') ? 1 : 0;
      if (aFull !== bFull) return bFull - aFull;
      return (b.overview?.length || 0) - (a.overview?.length || 0);
    });
    cleanedPdfSummaries.push(ranked[0]);
    for (let i = 1; i < ranked.length; i++) {
      removedPdfSummaryDetails.push({
        reason: 'partial_duplicate_of_full_summary',
        docId: ranked[i].docId,
        keptDocId: ranked[0].docId,
        pdfName: ranked[i].pdfName,
        analyzedRange: ranked[i].analyzedRange,
      });
    }
  }

  // Stable sort for deterministic JSON hashes
  cleanedDafas.sort((a, b) => a.docId.localeCompare(b.docId));
  cleanedPdfSummaries.sort((a, b) => a.docId.localeCompare(b.docId));

  const canonicalUpdatedAt = parsed.updatedAt || new Date().toISOString();
  const payload = {
    updatedAt: canonicalUpdatedAt,
    source: parsed.source || 'Turso LibSQL + Nepal Legal Portal',
    totalPdfSummaries: cleanedPdfSummaries.length,
    totalDafaSummaries: cleanedDafas.length,
    totalPdfMetadata: origPdfMeta.length,
    pdfSummaries: cleanedPdfSummaries,
    dafaSummaries: cleanedDafas,
    pdfMetadata: origPdfMeta,
  };

  const canonicalJson = JSON.stringify(payload);
  const contentHash = sha256Short(canonicalJson, 16);

  fs.mkdirSync(PUBLIC_DATA_DIR, { recursive: true });
  fs.writeFileSync(summariesPath, canonicalJson, 'utf8');
  fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'summaries.json'), canonicalJson, 'utf8');

  // Ensure data/pdfs.json and public/data/pdfs.json are byte-identical
  const pdfsJsonPath = path.join(DATA_DIR, 'pdfs.json');
  if (fs.existsSync(pdfsJsonPath)) {
    const pdfsRaw = fs.readFileSync(pdfsJsonPath, 'utf8');
    fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'pdfs.json'), pdfsRaw, 'utf8');
  }

  // Ensure data/updafa_inventory.json and public/data/updafa_inventory.json are byte-identical
  const updafaPath = path.join(DATA_DIR, 'updafa_inventory.json');
  if (fs.existsSync(updafaPath)) {
    const uRaw = fs.readFileSync(updafaPath, 'utf8');
    fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'updafa_inventory.json'), uRaw, 'utf8');
  }

  // Copy src/data/all_rows.json to public/data/all_rows.json so browsers fetch compressed JSON instead of parsing a 5.6MB JS chunk
  const allRowsSrc = path.join(ROOT, 'src', 'data', 'all_rows.json');
  if (fs.existsSync(allRowsSrc)) {
    const allRowsRaw = fs.readFileSync(allRowsSrc, 'utf8');
    fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'all_rows.json'), allRowsRaw, 'utf8');
  }

  // Build per-PDF shards in both data/summary-shards and public/data/summary-shards
  fs.rmSync(SHARDS_DIR, { recursive: true, force: true });
  fs.rmSync(PUBLIC_SHARDS_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHARDS_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_SHARDS_DIR, { recursive: true });

  const byPdf = new Map();
  for (const d of cleanedDafas) {
    const pdfKey = normalizePdfKey(d.pdfPath, d.pdfName);
    if (!byPdf.has(pdfKey)) {
      byPdf.set(pdfKey, { pdfKey, pdfPath: d.pdfPath, pdfName: d.pdfName, items: [] });
    }
    byPdf.get(pdfKey).items.push(d);
  }

  const shardEntries = [];
  for (const group of byPdf.values()) {
    const shardId = `s_${sha256Short(group.pdfKey, 12)}`;
    const fileName = `${shardId}.json`;
    const serialized = JSON.stringify(group.items);
    fs.writeFileSync(path.join(SHARDS_DIR, fileName), serialized, 'utf8');
    fs.writeFileSync(path.join(PUBLIC_SHARDS_DIR, fileName), serialized, 'utf8');
    const secSet = new Set();
    for (const item of group.items) {
      if (item.sectionId) secSet.add(item.sectionId);
      else if (item.anusuchiId) secSet.add(item.anusuchiId);
    }
    shardEntries.push({
      id: shardId,
      file: fileName,
      pdfKey: group.pdfKey,
      pdfPath: group.pdfPath,
      pdfName: group.pdfName,
      count: group.items.length,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      hash: sha256Short(serialized, 8),
      sections: Array.from(secSet),
    });
  }
  shardEntries.sort((a, b) => a.id.localeCompare(b.id));

  const pdfCatalogPayload = JSON.stringify({
    updatedAt: canonicalUpdatedAt,
    contentHash,
    pdfSummaries: cleanedPdfSummaries,
    pdfMetadata: origPdfMeta,
  });
  fs.writeFileSync(path.join(SHARDS_DIR, 'pdf-summaries.json'), pdfCatalogPayload, 'utf8');
  fs.writeFileSync(path.join(PUBLIC_SHARDS_DIR, 'pdf-summaries.json'), pdfCatalogPayload, 'utf8');

  const manifestPayload = JSON.stringify({
    version: 1,
    updatedAt: canonicalUpdatedAt,
    contentHash,
    totalDafa: cleanedDafas.length,
    totalPdf: cleanedPdfSummaries.length,
    totalMeta: origPdfMeta.length,
    shardCount: shardEntries.length,
    pdfCatalogFile: 'pdf-summaries.json',
    pdfCatalogHash: sha256Short(pdfCatalogPayload, 8),
    shards: shardEntries,
  });
  fs.writeFileSync(path.join(SHARDS_DIR, 'manifest.json'), manifestPayload, 'utf8');
  fs.writeFileSync(path.join(PUBLIC_SHARDS_DIR, 'manifest.json'), manifestPayload, 'utf8');

  const report = {
    generatedAt: canonicalUpdatedAt,
    contentHash,
    before: {
      dafaSummaries: origDafas.length,
      pdfSummaries: origPdfSummaries.length,
      pdfMetadata: origPdfMeta.length,
    },
    after: {
      dafaSummaries: cleanedDafas.length,
      pdfSummaries: cleanedPdfSummaries.length,
      pdfMetadata: origPdfMeta.length,
      shardCount: shardEntries.length,
      manifestBytes: Buffer.byteLength(manifestPayload, 'utf8'),
      pdfCatalogBytes: Buffer.byteLength(pdfCatalogPayload, 'utf8'),
    },
    actions: {
      totalDafaRemoved: removedDafaDetails.length,
      crossPdfContaminationRemoved: crossContamRemoved,
      duplicateSectionSummariesRemoved: exactOrGenericDupsRemoved,
      anusuchiFallbackLabelsFilled: anusuchiLabelsFilled,
      partialPdfSummariesRemoved: removedPdfSummaryDetails.length,
    },
    removedDafaSamples: removedDafaDetails.slice(0, 20),
    removedPdfSummaries: removedPdfSummaryDetails,
  };
  const reportJson = JSON.stringify(report, null, 2);
  fs.writeFileSync(path.join(DATA_DIR, 'cleanup-report.json'), reportJson, 'utf8');
  fs.writeFileSync(path.join(PUBLIC_DATA_DIR, 'cleanup-report.json'), reportJson, 'utf8');

  console.log('=== CLEAN & SHARD COMPLETE ===');
  console.log(JSON.stringify({ before: report.before, after: report.after, actions: report.actions, contentHash }, null, 2));
}

main();
