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

const ALL_ROWS_IDB_KEY = 'legal_all_rows_v5';
let allRowsPromise: Promise<LegalRow[]> | null = null;
let verifiedRepairsPromise: Promise<VerifiedSummaryRepairsBundle> | null = null;

/**
 * Loads the legal rows catalog with minimal main-thread blocking:
 * 1. Singleton IndexedDB cache (< 15ms on repeat visits)
 * 2. Static gzipped CDN JSON (/data/all_rows.json) via native Response.json()
 * 3. Fallback dynamic module import if static JSON is absent
 */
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
        // fallback to static CDN JSON
      }

      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        try {
          const res = await fetch('/data/all_rows.json', {
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const ct = res.headers.get('content-type') || '';
            if (ct.includes('application/json') || ct.includes('text/plain')) {
              const rows = (await res.json()) as LegalRow[];
              if (Array.isArray(rows) && rows.length > 0) {
                void idbSet<CachedCollectionPayload<LegalRow>>(ALL_ROWS_IDB_KEY, {
                  records: rows,
                  fetchedAt: Date.now(),
                }).catch(() => {});
                return rows;
              }
            }
          }
        } catch {
          // fallback to dynamic chunk import
        }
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
