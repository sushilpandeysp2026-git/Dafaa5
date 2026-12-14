import { getActiveAuthUser } from '../utils/googleAuthSession';
import { safeFetchJson } from '../utils/safeFetchJson';
import {
  mergeExternalLearningRules,
  mergeExternalQaLogs,
  type SearchQaLogEntry,
  type SelfLearningRule,
} from '../utils/searchQualityEngine';

let sharedRulesHydrated = false;
let hydrationInFlight: Promise<number> | null = null;

async function getOptionalAuthHeaders(): Promise<Record<string, string>> {
  try {
    const user = getActiveAuthUser();
    if (!user) return {};
    const token = await user.getIdToken(false);
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export async function hydrateSharedLearningRules(force = false): Promise<number> {
  if (sharedRulesHydrated && !force) return 0;
  if (hydrationInFlight && !force) return hydrationInFlight;

  hydrationInFlight = (async () => {
    let added = 0;
    try {
      const apiRes = await safeFetchJson('/api/sync-parity?mode=qa-rules');
      if (apiRes.ok && apiRes.data?.success && Array.isArray(apiRes.data.rules)) {
        added += mergeExternalLearningRules(apiRes.data.rules as SelfLearningRule[]);
        sharedRulesHydrated = true;
        return added;
      }
    } catch {
      // fallback below
    }

    try {
      const staticRes = await safeFetchJson('/data/search_learning_rules.json');
      if (staticRes.ok && Array.isArray(staticRes.data?.rules)) {
        added += mergeExternalLearningRules(staticRes.data.rules as SelfLearningRule[]);
      }
    } catch {
      // silent offline fallback
    }

    sharedRulesHydrated = true;
    return added;
  })();

  try {
    return await hydrationInFlight;
  } finally {
    hydrationInFlight = null;
  }
}

export async function syncQaFeedbackToServer(
  log: SearchQaLogEntry,
  promoteRules?: SelfLearningRule[]
): Promise<{ ok: boolean; promotedCount: number }> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    const res = await safeFetchJson('/api/sync-parity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        action: promoteRules && promoteRules.length > 0 ? 'submit-feedback' : 'log-qa',
        log,
        promoteRules: promoteRules && promoteRules.length > 0 ? promoteRules : undefined,
      }),
    });
    return {
      ok: Boolean(res.ok && res.data?.success),
      promotedCount: Number(res.data?.promotedCount ?? 0),
    };
  } catch {
    return { ok: false, promotedCount: 0 };
  }
}

export async function fetchAdminQaBundleFromServer(): Promise<{
  ok: boolean;
  rules: SelfLearningRule[];
  logs: SearchQaLogEntry[];
  tursoConfigured?: boolean;
  error?: string;
}> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    if (!authHeaders.Authorization) {
      return { ok: false, rules: [], logs: [], error: 'Admin प्रमाणीकरण आवश्यक छ।' };
    }
    const res = await safeFetchJson('/api/sync-parity?mode=qa-admin', {
      headers: authHeaders,
    });
    if (!res.ok || !res.data?.success) {
      return {
        ok: false,
        rules: [],
        logs: [],
        error: String(res.data?.error || 'QA विवरण लोड गर्न सकिएन।'),
      };
    }
    const rules = Array.isArray(res.data.rules) ? (res.data.rules as SelfLearningRule[]) : [];
    const logs = Array.isArray(res.data.logs) ? (res.data.logs as SearchQaLogEntry[]) : [];
    mergeExternalLearningRules(rules);
    mergeExternalQaLogs(logs);
    return {
      ok: true,
      rules,
      logs,
      tursoConfigured: Boolean(res.data.tursoConfigured),
    };
  } catch (err: any) {
    return {
      ok: false,
      rules: [],
      logs: [],
      error: err?.message || 'नेटवर्क त्रुटि।',
    };
  }
}

export async function saveAdminLearningRuleViaServer(rule: SelfLearningRule): Promise<{
  ok: boolean;
  totalRules?: number;
  githubSynced?: boolean;
  error?: string;
}> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    if (!authHeaders.Authorization) {
      return { ok: false, error: 'Admin प्रमाणीकरण आवश्यक छ।' };
    }
    const res = await safeFetchJson('/api/sync-parity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ action: 'upsert-rule', rule }),
    });
    if (!res.ok || !res.data?.success) {
      return { ok: false, error: String(res.data?.error || 'नियम सुरक्षित गर्न सकिएन।') };
    }
    return {
      ok: true,
      totalRules: Number(res.data.totalRules ?? 0),
      githubSynced: Boolean(res.data.githubSync?.synced),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'नेटवर्क त्रुटि।' };
  }
}

export async function deleteAdminLearningRuleViaServer(ruleId: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    if (!authHeaders.Authorization) {
      return { ok: false, error: 'Admin प्रमाणीकरण आवश्यक छ।' };
    }
    const res = await safeFetchJson('/api/sync-parity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ action: 'delete-rule', ruleId }),
    });
    return {
      ok: Boolean(res.ok && res.data?.success),
      error: res.data?.error ? String(res.data.error) : undefined,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'नेटवर्क त्रुटि।' };
  }
}

export async function syncRulesToGitHubViaServer(): Promise<{
  ok: boolean;
  synced?: boolean;
  error?: string;
}> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    if (!authHeaders.Authorization) {
      return { ok: false, error: 'Admin प्रमाणीकरण आवश्यक छ।' };
    }
    const res = await safeFetchJson('/api/sync-parity', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ action: 'sync-rules-github' }),
    });
    return {
      ok: Boolean(res.ok && res.data?.success),
      synced: Boolean(res.data?.githubSync?.synced),
      error: res.data?.error ? String(res.data.error) : res.data?.githubSync?.error,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'नेटवर्क त्रुटि।' };
  }
}
