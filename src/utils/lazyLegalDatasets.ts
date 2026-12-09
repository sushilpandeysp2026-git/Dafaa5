import type {
  LegalRow,
  StoredDafaSummaryRecord,
  StoredPdfSummaryRecord,
} from '../types';
import { idbGet, idbSet, type CachedCollectionPayload } from './indexedDbCache';

export interface VerifiedSummaryRepairsBundle {
  pdfSummaries: StoredPdfSummaryRecord[];
  dafaSummaries: StoredDafaSummaryRecord[];
}

const ALL_ROWS_IDB_KEY = 'legal_all_rows_v4';
let allRowsPromise: Promise<LegalRow[]> | null = null;
let verifiedRepairsPromise: Promise<VerifiedSummaryRepairsBundle> | null = null;

export function loadAllRowsData(): Promise<LegalRow[]> {
  if (!allRowsPromise) {
    allRowsPromise = (async () => {
      try {
        const cached = await idbGet<CachedCollectionPayload<LegalRow>>(ALL_ROWS_IDB_KEY);
        if (
          cached &&
          Array.isArray(cached.records) &&
          cached.records.length > 4000 &&
          !cached.records.some(r => String(r?.pdf_name || '').includes('संगालो-६'))
        ) {
          return cached.records;
        }
      } catch {
        // fallback to network/chunk import
      }

      const mod = await import('../data/all_rows.json');
      const rows = Array.isArray(mod.default) ? (mod.default as LegalRow[]) : [];
      if (rows.length > 0) {
        void idbSet<CachedCollectionPayload<LegalRow>>(ALL_ROWS_IDB_KEY, {
          records: rows,
          fetchedAt: Date.now(),
        }).catch(() => {});
      }
      return rows;
    })().catch(err => {
      allRowsPromise = null;
      throw err;
    });
  }
  return allRowsPromise;
}

export function loadVerifiedRepairsData(): Promise<VerifiedSummaryRepairsBundle> {
  if (!verifiedRepairsPromise) {
    verifiedRepairsPromise = import('../data/verified_summary_repairs.json')
      .then(mod => {
        const raw = (mod.default || {}) as Partial<VerifiedSummaryRepairsBundle>;
        return {
          pdfSummaries: Array.isArray(raw.pdfSummaries)
            ? (raw.pdfSummaries as StoredPdfSummaryRecord[])
            : [],
          dafaSummaries: Array.isArray(raw.dafaSummaries)
            ? (raw.dafaSummaries as StoredDafaSummaryRecord[])
            : [],
        };
      })
      .catch(err => {
        verifiedRepairsPromise = null;
        throw err;
      });
  }
  return verifiedRepairsPromise;
}
