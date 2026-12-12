import React, { useState, useCallback } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, Database, GitBranch, Cloud, ShieldCheck } from 'lucide-react';
import { collection, getCountFromServer } from 'firebase/firestore';
import { db } from '../firebase';
import { safeFetchJson } from '../utils/safeFetchJson';
import { toDevaDigits } from '../utils/summaryCoverage';

interface ParityResponse {
  success: boolean;
  checkedAt: string;
  local: {
    dafaSummaries: number;
    pdfSummaries: number;
    pdfMetadata: number;
    catalogPdfs: number;
    shardCount: number;
    contentHash: string;
    dataAndPublicIdentical: boolean;
    sabdakoshLocalPresent: boolean;
  };
  turso: {
    configured: boolean;
    reachable: boolean;
    dafaSummaries: number | null;
    pdfSummaries: number | null;
    pdfMetadata: number | null;
    admins: number | null;
    sabdakoshEntries: number | null;
    error: string | null;
  };
  github: {
    configured: boolean;
    repo: string;
    branch: string;
    reachable: boolean;
    hasShardsManifest: boolean;
    dafaSummaries: number | null;
    pdfSummaries: number | null;
    contentHash: string | null;
    error: string | null;
  };
  parity: {
    dataAndPublicMatch: boolean;
    localAndTursoMatch: boolean | null;
    localAndGithubMatch: boolean | null;
  };
  cleanupReport?: {
    before: { dafaSummaries: number; pdfSummaries: number };
    after: { dafaSummaries: number; pdfSummaries: number; shardCount: number };
    actions: {
      totalDafaRemoved: number;
      crossPdfContaminationRemoved: number;
      duplicateSectionSummariesRemoved: number;
      anusuchiFallbackLabelsFilled: number;
      partialPdfSummariesRemoved: number;
    };
  } | null;
}

interface FirestoreCounts {
  reachable: boolean;
  dafaSummaries: number | null;
  pdfSummaries: number | null;
  error: string | null;
}

export const AdminSyncParityCard: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<ParityResponse | null>(null);
  const [firestoreCounts, setFirestoreCounts] = useState<FirestoreCounts | null>(null);

  const runParityCheck = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const serverPromise = safeFetchJson<ParityResponse>('/api/sync-parity');
      const fsPromise = (async (): Promise<FirestoreCounts> => {
        try {
          if (!db) {
            return { reachable: false, dafaSummaries: null, pdfSummaries: null, error: 'Firestore सक्रिय छैन।' };
          }
          const [dSnap, pSnap] = await Promise.all([
            getCountFromServer(collection(db, 'dafa_summaries')),
            getCountFromServer(collection(db, 'pdf_summaries')),
          ]);
          return {
            reachable: true,
            dafaSummaries: dSnap.data().count,
            pdfSummaries: pSnap.data().count,
            error: null,
          };
        } catch (fsErr: any) {
          return {
            reachable: false,
            dafaSummaries: null,
            pdfSummaries: null,
            error: String(fsErr?.message || 'Firestore गणना पढ्न सकिएन (Google/Firebase नियम वा अफलाइन)।').slice(0, 140),
          };
        }
      })();

      const [serverRes, fsRes] = await Promise.all([serverPromise, fsPromise]);
      setFirestoreCounts(fsRes);
      if (!serverRes.ok || !serverRes.data?.success) {
        setError((serverRes.data as any)?.error || `Parity जाँच असफल भयो (HTTP ${serverRes.status})।`);
        return;
      }
      setReport(serverRes.data);
    } catch (err: any) {
      setError(err?.message || 'सर्भरसँग जडान हुन सकेन।');
    } finally {
      setLoading(false);
    }
  }, []);

  const fmt = (n: number | null | undefined) =>
    typeof n === 'number' && Number.isFinite(n) ? toDevaDigits(n) : '—';

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">
              3-Way डेटा समानता जाँच (Turso ↔ GitHub / CDN ↔ Firestore)
            </h3>
            <p className="text-xs text-slate-500">
              दफा सारांश, PDF सारांश, विभाजित shard र शुद्धीकरण स्थिति एकै ठाउँमा दाँज्नुहोस्।
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void runParityCheck()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'जाँच हुँदैछ...' : 'समानता जाँच गर्नुहोस्'}
        </button>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
              <thead className="bg-slate-50 text-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left font-bold">स्रोत</th>
                  <th className="px-3 py-2 text-right font-bold">दफा सारांश</th>
                  <th className="px-3 py-2 text-right font-bold">PDF सारांश</th>
                  <th className="px-3 py-2 text-left font-bold">अवस्था / नोट</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    Local / CDN Shards ({fmt(report.local.shardCount)} फाइल)
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.local.dafaSummaries)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.local.pdfSummaries)}</td>
                  <td className="px-3 py-2">
                    {report.local.dataAndPublicIdentical ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" /> data र public समान (ह्यास {report.local.contentHash.slice(0, 8)})
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" /> data र public फाइल फरक छन्
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    <span className="inline-flex items-center gap-1.5">
                      <Database className="w-3.5 h-3.5 text-indigo-600" /> Turso LibSQL (मास्टर)
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.turso.dafaSummaries)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.turso.pdfSummaries)}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {report.turso.reachable ? (
                      report.parity.localAndTursoMatch ? (
                        <span className="text-emerald-700 font-semibold">
                          समान छ ✓ (शब्दार्थ: {fmt(report.turso.sabdakoshEntries)})
                        </span>
                      ) : (
                        <span className="text-amber-700 font-semibold">
                          गणना फरक छ — sync आवश्यक (शब्दार्थ: {fmt(report.turso.sabdakoshEntries)})
                        </span>
                      )
                    ) : (
                      <span className="text-amber-700">{report.turso.error || 'जडान भएन'}</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    <span className="inline-flex items-center gap-1.5">
                      <GitBranch className="w-3.5 h-3.5 text-slate-700" /> GitHub ({report.github.branch})
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.github.dafaSummaries)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(report.github.pdfSummaries)}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {report.github.reachable ? (
                      report.parity.localAndGithubMatch ? (
                        <span className="text-emerald-700 font-semibold">समान छ ✓</span>
                      ) : (
                        <span className="text-amber-700 font-semibold">
                          {report.github.hasShardsManifest ? 'नयाँ push/sync आवश्यक' : 'रिपोमा shard manifest push गर्न बाँकी'}
                        </span>
                      )
                    ) : (
                      <span className="text-amber-700">{report.github.error || 'जडान भएन'}</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    <span className="inline-flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5 text-amber-600" /> Firestore (ब्याकअप)
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(firestoreCounts?.dafaSummaries)}</td>
                  <td className="px-3 py-2 text-right font-mono">{fmt(firestoreCounts?.pdfSummaries)}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {firestoreCounts?.reachable ? (
                      firestoreCounts.dafaSummaries === report.local.dafaSummaries &&
                      firestoreCounts.pdfSummaries === report.local.pdfSummaries ? (
                        <span className="text-emerald-700 font-semibold">समान छ ✓</span>
                      ) : (
                        <span className="text-amber-700 font-semibold">गणना फरक छ</span>
                      )
                    ) : (
                      <span className="text-slate-500">{firestoreCounts?.error || 'उपलब्ध छैन'}</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {report.cleanupReport && (
            <div className="rounded-lg bg-emerald-50/70 border border-emerald-200 px-3 py-2 text-xs text-emerald-900">
              <strong>पछिल्लो सारांश शुद्धीकरण:</strong>{' '}
              {fmt(report.cleanupReport.before.dafaSummaries)} →{' '}
              <strong>{fmt(report.cleanupReport.after.dafaSummaries)}</strong> दफा (
              {fmt(report.cleanupReport.actions.crossPdfContaminationRemoved)} गलत-PDF मिसिएका र{' '}
              {fmt(report.cleanupReport.actions.duplicateSectionSummariesRemoved)} डुप्लिकेट हटाइयो,{' '}
              {fmt(report.cleanupReport.actions.anusuchiFallbackLabelsFilled)} अनुसूची लेबल भरियो),{' '}
              {fmt(report.cleanupReport.before.pdfSummaries)} →{' '}
              <strong>{fmt(report.cleanupReport.after.pdfSummaries)}</strong> पूर्ण PDF सारांश।
            </div>
          )}
        </div>
      )}
    </div>
  );
};
