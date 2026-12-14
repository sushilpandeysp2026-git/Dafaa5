import fs from 'fs';
import path from 'path';
import type { DocumentSummary } from '../types.js';
import {
  buildPdfVoiceIndexData,
  type PdfVoiceIndexFile,
} from '../utils/pdfVoiceIndexBuilder.js';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const PUBLIC_PDFS_DIR = path.join(ROOT, 'public', 'pdfs');

function readJsonArraySafe(filePath: string, nestedKey?: string): any[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (Array.isArray(parsed)) return parsed;
    if (nestedKey && parsed && Array.isArray(parsed[nestedKey])) return parsed[nestedKey];
    return [];
  } catch {
    return [];
  }
}

function normalizeRelPdfPath(raw: string): string {
  return String(raw || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^public\/pdfs\//, 'pdfs/')
    .replace(/^public\//, '')
    .replace(
      /^pdfs\/१\.\s*संबिधान र मुलुकी संहिता\//,
      'pdfs/१. नेपालको संबिधान र मुलुकी ऐन/'
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalPathKey(raw: string): string {
  return normalizeRelPdfPath(raw).toLowerCase();
}

function walkPdfFilesRecursive(dirPath: string, outFiles: string[] = []): string[] {
  if (!fs.existsSync(dirPath)) return outFiles;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return outFiles;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkPdfFilesRecursive(full, outFiles);
    } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
      outFiles.push(full);
    }
  }
  return outFiles;
}

function inferDocSummaryFromDiskPath(absFilePath: string): DocumentSummary | null {
  const relFromPdfs = path.relative(PUBLIC_PDFS_DIR, absFilePath).replace(/\\/g, '/').normalize('NFC');
  if (!relFromPdfs || relFromPdfs.startsWith('..')) return null;

  const segments = relFromPdfs.split('/').filter(Boolean);
  if (segments.length < 2) return null;

  const rawFolderName = segments[0];
  const canonicalFolderName =
    rawFolderName === '१. संबिधान र मुलुकी संहिता'
      ? '१. नेपालको संबिधान र मुलुकी ऐन'
      : rawFolderName;
  const folderIdMatch = canonicalFolderName.match(/^([०-९0-9]+\.)/);
  const folderId = folderIdMatch ? folderIdMatch[1] : '';
  const subfolderName = segments.length > 2 ? segments.slice(1, -1).join('/') : '';
  const subfolderIdMatch = subfolderName.match(/^([०-९0-9]+(?:\.[०-९0-9]+)*\.?)/);
  const subfolderId = subfolderIdMatch ? subfolderIdMatch[1] : '';
  const filename = segments[segments.length - 1];
  const relPath = normalizeRelPdfPath(`pdfs/${relFromPdfs}`);

  let size = 0;
  try {
    size = fs.statSync(absFilePath).size;
  } catch {
    // ignore stat failure
  }

  return {
    path: relPath,
    folderId,
    folderName: canonicalFolderName,
    subfolderId,
    subfolderName,
    filename,
    size,
    category: canonicalFolderName,
    totalSections: 0,
    totalSchedules: 0,
    totalRows: 0,
  };
}

function mergeDocRecord(existing: DocumentSummary | undefined, incoming: DocumentSummary): DocumentSummary {
  if (!existing) return incoming;
  return {
    ...existing,
    ...incoming,
    path: existing.path || incoming.path,
    folderId: incoming.folderId || existing.folderId,
    folderName: incoming.folderName || existing.folderName,
    subfolderId: incoming.subfolderId || existing.subfolderId,
    subfolderName: incoming.subfolderName || existing.subfolderName,
    filename: incoming.filename || existing.filename,
    size: Math.max(Number(existing.size || 0), Number(incoming.size || 0)),
    category: incoming.category || existing.category,
    totalSections: Math.max(Number(existing.totalSections || 0), Number(incoming.totalSections || 0)),
    totalSchedules: Math.max(Number(existing.totalSchedules || 0), Number(incoming.totalSchedules || 0)),
    totalRows: Math.max(Number(existing.totalRows || 0), Number(incoming.totalRows || 0)),
    issueDateBs: (incoming as any).issueDateBs || (existing as any).issueDateBs || '',
    amendmentLabel: (incoming as any).amendmentLabel || (existing as any).amendmentLabel || '',
  } as DocumentSummary;
}

export function collectAllPortalDocumentsForIndex(
  extraDocs: Array<Partial<DocumentSummary>> = []
): DocumentSummary[] {
  const removedList = readJsonArraySafe(path.join(PUBLIC_PDFS_DIR, 'removed_pdfs.json'));
  const removedKeys = new Set(removedList.map(p => canonicalPathKey(String(p || ''))).filter(Boolean));

  const docMap = new Map<string, DocumentSummary>();
  const addDoc = (raw: Partial<DocumentSummary>) => {
    if (!raw || !raw.path) return;
    const normPath = normalizeRelPdfPath(raw.path);
    const key = canonicalPathKey(normPath);
    if (!key || removedKeys.has(key)) return;
    const filename = (raw.filename || normPath.split('/').pop() || '').trim();
    if (!filename) return;
    const folderName = String(raw.folderName || '').trim();
    const folderId =
      String(raw.folderId || '').trim() ||
      folderName.match(/^([०-९0-9]+\.)/)?.[1] ||
      '';
    const doc: DocumentSummary = {
      path: normPath,
      folderId,
      folderName,
      subfolderId: String(raw.subfolderId || ''),
      subfolderName: String(raw.subfolderName || ''),
      filename,
      size: Number(raw.size || 0),
      category: String(raw.category || folderName || ''),
      totalSections: Number(raw.totalSections || 0),
      totalSchedules: Number(raw.totalSchedules || 0),
      totalRows: Number(raw.totalRows || 0),
      ...((raw as any).issueDateBs ? { issueDateBs: String((raw as any).issueDateBs) } : {}),
      ...((raw as any).amendmentLabel
        ? { amendmentLabel: String((raw as any).amendmentLabel) }
        : {}),
    } as DocumentSummary;
    docMap.set(key, mergeDocRecord(docMap.get(key), doc));
  };

  // 1. Static bundled summary baseline
  for (const d of readJsonArraySafe(path.join(ROOT, 'src', 'data', 'documents_summary.json'))) {
    addDoc(d);
  }

  // 2. Repo data/pdfs.json catalog (also check public/data/pdfs.json)
  const pdfsJsonPath = fs.existsSync(path.join(DATA_DIR, 'pdfs.json'))
    ? path.join(DATA_DIR, 'pdfs.json')
    : path.join(PUBLIC_DATA_DIR, 'pdfs.json');
  for (const d of readJsonArraySafe(pdfsJsonPath, 'pdfs')) {
    addDoc(d);
  }

  // 3. Approved uploads manifest
  for (const d of readJsonArraySafe(path.join(PUBLIC_PDFS_DIR, 'approved_uploads.json'))) {
    addDoc(d);
  }

  // 4. Physical PDFs on disk inside public/pdfs/ (catches any PDF added directly to repo/GitHub)
  for (const absFile of walkPdfFilesRecursive(PUBLIC_PDFS_DIR)) {
    const inferred = inferDocSummaryFromDiskPath(absFile);
    if (inferred) addDoc(inferred);
  }

  // 5. Extra docs (e.g. live Turso metadata)
  for (const d of extraDocs || []) {
    addDoc(d);
  }

  return Array.from(docMap.values());
}

export function rebuildAndSavePdfVoiceIndex(
  extraDocs: Array<Partial<DocumentSummary>> = []
): {
  filePath: string;
  publicPath: string;
  totalFolders: number;
  totalPdfs: number;
  index: PdfVoiceIndexFile;
} {
  const docs = collectAllPortalDocumentsForIndex(extraDocs);
  const index = buildPdfVoiceIndexData(docs);
  const serialized = `${JSON.stringify(index, null, 2)}\n`;

  const filePath = path.join(DATA_DIR, 'pdf_voice_index.json');
  const publicPath = path.join(PUBLIC_DATA_DIR, 'pdf_voice_index.json');

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(filePath, serialized, 'utf8');
  } catch {
    // Non-fatal in read-only serverless environment
  }

  try {
    fs.mkdirSync(PUBLIC_DATA_DIR, { recursive: true });
    fs.writeFileSync(publicPath, serialized, 'utf8');
  } catch {
    // Non-fatal in read-only serverless environment
  }

  return {
    filePath,
    publicPath,
    totalFolders: index.totalFolders,
    totalPdfs: index.totalPdfs,
    index,
  };
}
