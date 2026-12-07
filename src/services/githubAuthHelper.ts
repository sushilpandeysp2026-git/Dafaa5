export interface ResolvedGitHubToken {
  token: string;
  sourceVar: string | null;
  tokenType: 'fine_grained' | 'classic' | 'oauth' | 'unknown' | 'none';
}

export interface AccessibleGitHubRepoSummary {
  fullName: string;
  defaultBranch: string;
  isPrivate?: boolean;
}

const CANDIDATE_ENV_KEYS = [
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_PAT',
  'GITHUB_ACCESS_TOKEN',
  'GITHUB_API_TOKEN',
  'GITHUB_PERSONAL_ACCESS_TOKEN',
  'GITHUB_REPO_TOKEN',
  'GIT_TOKEN',
  'VITE_GITHUB_TOKEN',
];

function sanitizeTokenCandidate(raw: string | undefined): string {
  if (!raw) return '';
  let val = String(raw).trim();
  // Handle accidental "GITHUB_TOKEN=ghp_..." pasted inside a secret value
  val = val.replace(/^(?:GITHUB|GH|GIT)[A-Z0-9_]*\s*=\s*/i, '').trim();
  // Strip accidental surrounding quotes
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }
  // Strip accidental "Bearer " or "token " prefix
  val = val.replace(/^(?:Bearer|token)\s+/i, '').trim();
  if (!val || val.length < 12) return '';
  if (/^(MY_GITHUB_TOKEN|YOUR_|REPLACE_|placeholder|changeme|example)/i.test(val)) {
    return '';
  }
  return val;
}

function classifyTokenType(
  token: string
): 'fine_grained' | 'classic' | 'oauth' | 'unknown' | 'none' {
  if (!token) return 'none';
  if (token.startsWith('github_pat_')) return 'fine_grained';
  if (token.startsWith('ghp_')) return 'classic';
  if (token.startsWith('gho_') || token.startsWith('ghs_') || token.startsWith('ghu_')) {
    return 'oauth';
  }
  return 'unknown';
}

export function resolveGitHubToken(): ResolvedGitHubToken {
  for (const key of CANDIDATE_ENV_KEYS) {
    const cleaned = sanitizeTokenCandidate(process.env[key]);
    if (cleaned) {
      return {
        token: cleaned,
        sourceVar: key,
        tokenType: classifyTokenType(cleaned),
      };
    }
  }

  // Fallback scan for custom env key names like GITHUB_READ_TOKEN, GH_PAT_PRIVATE, etc.
  for (const [key, rawVal] of Object.entries(process.env)) {
    if (!/^(?:GITHUB|GH)_[A-Z0-9_]*(?:TOKEN|PAT|SECRET|KEY)$/i.test(key)) continue;
    const cleaned = sanitizeTokenCandidate(rawVal);
    if (cleaned) {
      return {
        token: cleaned,
        sourceVar: key,
        tokenType: classifyTokenType(cleaned),
      };
    }
  }

  return {
    token: '',
    sourceVar: null,
    tokenType: 'none',
  };
}

export function buildGitHubApiHeaders(
  token: string,
  scheme: 'Bearer' | 'token' = 'Bearer',
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'nepal-legal-portal/1.0',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(extra || {}),
  };
  if (token) {
    headers.Authorization = `${scheme} ${token}`;
  }
  return headers;
}

export async function fetchGitHubWithSmartAuth(
  url: string,
  options?: {
    signal?: AbortSignal;
    cache?: RequestCache;
    method?: string;
    body?: string;
    extraHeaders?: Record<string, string>;
    tokenOverride?: string;
  }
): Promise<Response> {
  const resolved = options?.tokenOverride
    ? { token: options.tokenOverride }
    : resolveGitHubToken();
  const token = resolved.token;

  const initBase: RequestInit = {
    method: options?.method || 'GET',
    cache: options?.cache || 'no-store',
    signal: options?.signal,
    ...(options?.body !== undefined ? { body: options.body } : {}),
  };

  if (!token) {
    return fetch(url, {
      ...initBase,
      headers: buildGitHubApiHeaders('', 'Bearer', options?.extraHeaders),
    });
  }

  const bearerRes = await fetch(url, {
    ...initBase,
    headers: buildGitHubApiHeaders(token, 'Bearer', options?.extraHeaders),
  });

  if (bearerRes.status !== 401 && bearerRes.status !== 403) {
    return bearerRes;
  }

  // Some token formats occasionally accept "token <PAT>" when "Bearer <PAT>" returns 401
  if (bearerRes.status === 401) {
    const tokenSchemeRes = await fetch(url, {
      ...initBase,
      headers: buildGitHubApiHeaders(token, 'token', options?.extraHeaders),
    });
    if (tokenSchemeRes.status !== 401) {
      return tokenSchemeRes;
    }
  }

  // Only allow unauthenticated fallback for GET requests if the unauthenticated request actually succeeds (2xx).
  // Otherwise preserve the real 401/403 status so private-repo auth errors are NEVER masked as HTTP 404.
  if ((options?.method || 'GET') === 'GET') {
    const anonRes = await fetch(url, {
      ...initBase,
      headers: buildGitHubApiHeaders('', 'Bearer', options?.extraHeaders),
    });
    if (anonRes.ok) {
      return anonRes;
    }
  }

  return bearerRes;
}

export async function fetchRawGitHubWithSmartAuth(
  url: string,
  signal: AbortSignal
): Promise<Response> {
  const { token } = resolveGitHubToken();
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'any-pdf-proxy/1.0',
  };

  if (!token) {
    return fetch(url, { signal, headers: baseHeaders });
  }

  let res = await fetch(url, {
    signal,
    headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
  });

  if (res.status === 401) {
    res = await fetch(url, {
      signal,
      headers: { ...baseHeaders, Authorization: `token ${token}` },
    });
  }

  if (res.status === 401 || res.status === 403) {
    const anonRes = await fetch(url, { signal, headers: baseHeaders });
    if (anonRes.ok) {
      return anonRes;
    }
  }

  return res;
}

export async function probeGitHubUserAndRepos(
  ownerHint: string,
  signal?: AbortSignal
): Promise<{
  userStatus: number;
  authenticatedLogin: string;
  oauthScopes: string;
  accessibleRepos: AccessibleGitHubRepoSummary[];
}> {
  const { token } = resolveGitHubToken();
  let userStatus = 0;
  let authenticatedLogin = '';
  let oauthScopes = '';
  const repoMap = new Map<string, AccessibleGitHubRepoSummary>();

  if (token) {
    try {
      const userRes = await fetchGitHubWithSmartAuth('https://api.github.com/user', {
        signal,
        tokenOverride: token,
      });
      userStatus = userRes.status;
      oauthScopes = String(userRes.headers.get('x-oauth-scopes') || '').trim();
      if (userRes.ok) {
        const uJson = (await userRes.json()) as any;
        authenticatedLogin = String(uJson?.login || '').trim();

        const myReposRes = await fetchGitHubWithSmartAuth(
          'https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=60',
          { signal, tokenOverride: token }
        );
        if (myReposRes.ok) {
          const list = (await myReposRes.json()) as any[];
          if (Array.isArray(list)) {
            for (const it of list) {
              const fullName = String(it?.full_name || '').trim();
              if (!fullName) continue;
              repoMap.set(fullName.toLowerCase(), {
                fullName,
                defaultBranch: String(it?.default_branch || 'main'),
                isPrivate: Boolean(it?.private),
              });
            }
          }
        }
      }
    } catch {
      // ignore probe failure
    }
  }

  if (ownerHint) {
    try {
      const pubRes = await fetch(
        `https://api.github.com/users/${encodeURIComponent(ownerHint)}/repos?per_page=30`,
        {
          cache: 'no-store',
          signal,
          headers: buildGitHubApiHeaders(token || '', 'Bearer'),
        }
      );
      if (pubRes.ok) {
        const list = (await pubRes.json()) as any[];
        if (Array.isArray(list)) {
          for (const it of list) {
            const fullName = String(it?.full_name || '').trim();
            if (!fullName || repoMap.has(fullName.toLowerCase())) continue;
            repoMap.set(fullName.toLowerCase(), {
              fullName,
              defaultBranch: String(it?.default_branch || 'main'),
              isPrivate: Boolean(it?.private),
            });
          }
        }
      }
    } catch {
      // ignore secondary public lookup error
    }
  }

  return {
    userStatus,
    authenticatedLogin,
    oauthScopes,
    accessibleRepos: Array.from(repoMap.values()),
  };
}
