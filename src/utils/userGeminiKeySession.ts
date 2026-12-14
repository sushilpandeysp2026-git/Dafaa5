import { useState, useEffect, useCallback } from 'react';
import {
  browserPopupRedirectResolver,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import {
  clearInMemoryGoogleSession,
  getActiveAuthBearerToken,
  getActiveAuthUser,
  getConfiguredGoogleClientId,
  isAllowedDefaultGisOrigin,
  isExplicitGoogleClientIdConfigured,
  setInMemoryGoogleSession,
  subscribeActiveAuthUser,
} from './googleAuthSession';
import { safeFetchJson } from './safeFetchJson';

export const AUTH_ERROR_EVENT = 'nepal_legal_auth_error_v1';
const PENDING_REDIRECT_STORAGE_KEY = 'nepal_legal_pending_redirect_v1';

export interface UnifiedSignInOptions {
  onError?: (message: string) => void;
  projectId?: string;
}

let activeSignInPromise: Promise<User | null> | null = null;

function isInsideIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function reportSignInError(message: string, options?: UnifiedSignInOptions): void {
  if (options?.onError) {
    options.onError(message);
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_ERROR_EVENT, { detail: message }));
  }
}

function formatSignInErrorMessage(
  err: any,
  host: string,
  projectHint: string
): string {
  const code = String(err?.code || '');
  const originStr = typeof window !== 'undefined' ? window.location.origin : host;
  if (code === 'auth/unauthorized-domain') {
    return `यो डोमेन (${host}) Firebase Authentication को Authorized Domains मा थपिएको छैन। Firebase Console${projectHint} → Authentication → Settings → Authorized domains मा "${host}" थप्नुहोस्।`;
  }
  if (code === 'gis/unauthorized-origin') {
    return `यो डोमेन (${host}) Google OAuth Client को Authorized JavaScript origins मा थपिएको छैन। Google Cloud Console${projectHint} → Credentials → OAuth 2.0 Web Client → Authorized JavaScript origins मा "${originStr}" थप्नुहोस्।`;
  }
  if (code === 'auth/network-request-failed') {
    return 'नेटवर्क ढिलो वा अवरुद्ध भएकोले Google Sign-In पूरा हुन सकेन। कृपया इन्टरनेट जडान वा पपअप सेटिङ जाँच गरी पुनः प्रयास गर्नुहोस्।';
  }
  if (code === 'auth/popup-blocked' || code === 'gis/popup-blocked') {
    return 'ब्राउजरले Google Sign-In पपअप ब्लक गरेको छ: कृपया पपअप अनुमति (Allow Pop-ups) दिएर पुन: बटन थिच्नुहोस्।';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'यो ब्राउजर वा Iframe वातावरणमा Google Sign-In पपअप अवरुद्ध भयो। कृपया मुख्य ट्याबमा खोलेर वा पपअप अनुमति दिएर प्रयास गर्नुहोस्।';
  }
  return `Google Sign-In असफल भयो${code ? ` (${code})` : ''}: ${err?.message || 'अज्ञात त्रुटि'}`;
}

async function signInWithDirectGoogleOAuth(clientId: string): Promise<User> {
  const oauth2 = typeof window !== 'undefined' ? (window as any).google?.accounts?.oauth2 : null;
  if (!clientId || !oauth2 || typeof oauth2.initTokenClient !== 'function') {
    throw Object.assign(new Error('Google Identity Services not ready'), { code: 'gis/unavailable' });
  }

  const tokenResp = await new Promise<{ access_token: string; expires_in?: number }>(
    (resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(Object.assign(new Error('Google Sign-In समय सकियो।'), { code: 'gis/timeout' }));
        }
      }, 90_000);

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        fn();
      };

      try {
        const tokenClient = oauth2.initTokenClient({
          client_id: clientId,
          scope: 'openid email profile',
          prompt: 'select_account',
          callback: (resp: any) => {
            if (resp?.error) {
              const errStr = String(resp.error);
              const mappedCode =
                errStr === 'access_denied'
                  ? 'auth/popup-closed-by-user'
                  : errStr === 'popup_failed_to_open'
                  ? 'gis/popup-blocked'
                  : `gis/${errStr}`;
              finish(() =>
                reject(
                  Object.assign(new Error(String(resp.error_description || errStr)), {
                    code: mappedCode,
                  })
                )
              );
              return;
            }
            if (!resp?.access_token) {
              finish(() =>
                reject(
                  Object.assign(new Error('Google access token प्राप्त भएन।'), {
                    code: 'gis/no-token',
                  })
                )
              );
              return;
            }
            finish(() =>
              resolve({
                access_token: String(resp.access_token),
                expires_in: Number(resp.expires_in) || 3600,
              })
            );
          },
          error_callback: (err: any) => {
            const type = String(err?.type || 'unknown');
            const mappedCode =
              type === 'popup_closed'
                ? 'auth/popup-closed-by-user'
                : type === 'popup_failed_to_open'
                ? 'gis/popup-blocked'
                : `gis/${type}`;
            finish(() =>
              reject(Object.assign(new Error(String(err?.message || type)), { code: mappedCode }))
            );
          },
        });
        tokenClient.requestAccessToken({ prompt: 'select_account' });
      } catch (initErr: any) {
        finish(() =>
          reject(
            Object.assign(new Error(String(initErr?.message || 'GIS init error')), {
              code: 'gis/init-failed',
            })
          )
        );
      }
    }
  );

  const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${tokenResp.access_token}` },
  });
  if (!profileRes.ok) {
    throw Object.assign(new Error('Google प्रयोगकर्ता विवरण प्राप्त हुन सकेन।'), {
      code: 'gis/userinfo-failed',
    });
  }
  const profile = (await profileRes.json()) as any;
  const email = String(profile?.email || '').trim().toLowerCase();
  const sub = String(profile?.sub || '').trim();
  const emailVerified = profile?.email_verified === true || profile?.email_verified === 'true';

  if (!email || !sub) {
    throw Object.assign(new Error('Google खाताको इमेल प्राप्त हुन सकेन।'), {
      code: 'gis/invalid-profile',
    });
  }
  if (!emailVerified) {
    throw Object.assign(new Error('कृपया प्रमाणित (Verified) Google इमेल प्रयोग गर्नुहोस्।'), {
      code: 'gis/unverified-email',
    });
  }

  const user = setInMemoryGoogleSession(
    {
      sub,
      email,
      emailVerified: true,
      name: typeof profile?.name === 'string' ? profile.name : undefined,
      picture: typeof profile?.picture === 'string' ? profile.picture : undefined,
    },
    tokenResp.access_token,
    tokenResp.expires_in
  );
  void refreshAccountGeminiKeyStatus(user, true);
  return user;
}

/**
 * Only resolves redirect auth if a redirect login was actually initiated in this tab.
 * Avoids opening hidden cross-origin /__/auth/iframe on normal app boot (prevents mobile 5s PING_TIMEOUT errors).
 */
export async function consumePendingGoogleRedirectResult(): Promise<User | null> {
  if (typeof window === 'undefined') return null;
  let hasPending = false;
  try {
    hasPending = window.sessionStorage.getItem(PENDING_REDIRECT_STORAGE_KEY) === '1';
    if (hasPending) {
      window.sessionStorage.removeItem(PENDING_REDIRECT_STORAGE_KEY);
    }
  } catch {
    hasPending = false;
  }

  if (!hasPending) {
    return null;
  }

  const cred = await getRedirectResult(auth, browserPopupRedirectResolver);
  return cred?.user || null;
}

/**
 * Single unified Google Sign-In entry point shared across Navbar, App, and all AI features.
 * Deduplicates concurrent clicks, retries once on transient iframe ping timeout, and never leaks unhandled rejections.
 */
export async function signInWithGoogleUnified(
  options?: UnifiedSignInOptions
): Promise<User | null> {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  const run = async (): Promise<User | null> => {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const projectHint = options?.projectId ? ` (${options.projectId})` : '';
    const googleClientId = getConfiguredGoogleClientId();

    // Primary on registered GIS origins (AI Studio / localhost) or when explicit VITE_GOOGLE_CLIENT_ID is configured:
    // On custom Vercel domains without VITE_GOOGLE_CLIENT_ID, skip bundled AI Studio oAuthClientId (prevents Error 400: origin_mismatch)
    // and go straight to Firebase signInWithPopup (which routes via Firebase authDomain + Authorized Domains).
    const canTryDirectGis =
      Boolean(googleClientId) &&
      (isExplicitGoogleClientIdConfigured() || isAllowedDefaultGisOrigin());

    if (
      canTryDirectGis &&
      typeof window !== 'undefined' &&
      typeof (window as any).google?.accounts?.oauth2?.initTokenClient === 'function'
    ) {
      try {
        return await signInWithDirectGoogleOAuth(googleClientId);
      } catch (gisErr: any) {
        const gisCode = String(gisErr?.code || '');
        if (gisCode === 'auth/popup-closed-by-user') {
          return null;
        }
        if (gisCode === 'gis/unverified-email') {
          reportSignInError(formatSignInErrorMessage(gisErr, host, projectHint), options);
          return null;
        }
        // For client/script availability or popup-origin issues, fall through to Firebase Google popup provider
      }
    }

    const attemptPopup = async () => {
      clearInMemoryGoogleSession();
      const cred = await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
      if (cred.user) {
        await refreshAccountGeminiKeyStatus(cred.user, true);
      }
      return cred.user || null;
    };

    try {
      return await attemptPopup();
    } catch (err: any) {
      let currentErr = err;
      let code = String(currentErr?.code || '');

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }

      // Firebase Auth's gapi iframe ping uses a 5s timeout on mobile/web; wait briefly for script warm-up and retry once if online
      if (
        code === 'auth/network-request-failed' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        try {
          await new Promise(resolve => setTimeout(resolve, 450));
          return await attemptPopup();
        } catch (retryErr: any) {
          currentErr = retryErr;
          code = String(retryErr?.code || '');
          if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
            return null;
          }
          if (code === 'auth/popup-blocked') {
            reportSignInError(
              'नेटवर्क ढिलो भएकोले पपअप रोकियो — कृपया पुन: "Google Sign-In" बटन थिच्नुहोस्।',
              options
            );
            return null;
          }
        }
      }

      if (
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment') &&
        !isInsideIframe()
      ) {
        try {
          try {
            window.sessionStorage.setItem(PENDING_REDIRECT_STORAGE_KEY, '1');
          } catch {
            // ignore storage errors
          }
          await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
          return null;
        } catch (redirErr: any) {
          try {
            window.sessionStorage.removeItem(PENDING_REDIRECT_STORAGE_KEY);
          } catch {
            // ignore
          }
          reportSignInError(formatSignInErrorMessage(redirErr, host, projectHint), options);
          return null;
        }
      }

      reportSignInError(formatSignInErrorMessage(currentErr, host, projectHint), options);
      return null;
    }
  };

  activeSignInPromise = run().finally(() => {
    activeSignInPromise = null;
  });
  return activeSignInPromise;
}

export async function getFirebaseAuthHeaders(
  extraHeaders?: Record<string, string>
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };
  try {
    const token = await getActiveAuthBearerToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // non-fatal if Google token retrieval fails
  }
  return headers;
}

export const OPEN_ACCOUNT_GEMINI_KEY_MODAL_EVENT = 'nepal_legal_open_account_gemini_key_modal_v1';
const KEY_SYNC_EVENT = 'nepal_legal_user_gemini_key_synced_v2';
const GUEST_KEY_STORAGE_KEY = 'nepal_legal_guest_gemini_key_v1';

export type KeyStatus = 'idle' | 'checking' | 'valid' | 'invalid';

export interface VerifiedKeyMeta {
  model?: string;
  vertexai?: boolean;
}

interface StoredGuestKey {
  apiKey: string;
  keyHint: string;
  model?: string;
  vertexai?: boolean;
}

function buildMaskedKeyHint(rawKey: string): string {
  const clean = (rawKey || '').trim();
  if (clean.length <= 10) return '••••';
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

function readStoredGuestKey(): StoredGuestKey | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(GUEST_KEY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.apiKey === 'string' && parsed.apiKey.trim().length >= 15) {
      return {
        apiKey: parsed.apiKey.trim(),
        keyHint: String(parsed.keyHint || buildMaskedKeyHint(parsed.apiKey)),
        model: parsed.model ? String(parsed.model) : undefined,
        vertexai: typeof parsed.vertexai === 'boolean' ? parsed.vertexai : undefined,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeStoredGuestKey(entry: StoredGuestKey): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GUEST_KEY_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // ignore storage errors
  }
}

function clearStoredGuestKey(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(GUEST_KEY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

interface AccountKeySnapshot {
  currentUser: User | null;
  isSignedIn: boolean;
  isLoadingAccountKey: boolean;
  hasAccountKey: boolean;
  hasGuestKey: boolean;
  guestApiKey: string;
  keyHint: string;
  keyStatus: KeyStatus;
  keyMessage: string;
  verifiedMeta: VerifiedKeyMeta;
}

const initialGuest = readStoredGuestKey();

let sharedSnapshot: AccountKeySnapshot = {
  currentUser: typeof window !== 'undefined' ? getActiveAuthUser() : null,
  isSignedIn: typeof window !== 'undefined' ? Boolean(getActiveAuthUser()) : false,
  isLoadingAccountKey: false,
  hasAccountKey: false,
  hasGuestKey: Boolean(initialGuest),
  guestApiKey: initialGuest?.apiKey || '',
  keyHint: initialGuest?.keyHint || '',
  keyStatus: initialGuest ? 'valid' : 'idle',
  keyMessage: initialGuest ? 'तपाईंको व्यक्तिगत Key सक्रिय ✓' : '',
  verifiedMeta: initialGuest
    ? { model: initialGuest.model, vertexai: initialGuest.vertexai }
    : {},
};

let authListenerAttached = false;
let lastLoadedUid = '';
let inFlightFetchUid = '';

function emitSnapshot(next: AccountKeySnapshot) {
  sharedSnapshot = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(KEY_SYNC_EVENT, { detail: next }));
  }
}

export async function refreshAccountGeminiKeyStatus(
  userOverride?: User | null,
  force = false
): Promise<AccountKeySnapshot> {
  const user = userOverride !== undefined ? userOverride : getActiveAuthUser();
  const guest = readStoredGuestKey();

  if (!user) {
    lastLoadedUid = '';
    const signedOutSnap: AccountKeySnapshot = {
      currentUser: null,
      isSignedIn: false,
      isLoadingAccountKey: false,
      hasAccountKey: false,
      hasGuestKey: Boolean(guest),
      guestApiKey: guest?.apiKey || '',
      keyHint: guest?.keyHint || '',
      keyStatus: guest ? 'valid' : 'idle',
      keyMessage: guest ? 'तपाईंको व्यक्तिगत Key सक्रिय ✓' : '',
      verifiedMeta: guest ? { model: guest.model, vertexai: guest.vertexai } : {},
    };
    emitSnapshot(signedOutSnap);
    return signedOutSnap;
  }

  if (!force && lastLoadedUid === user.uid && sharedSnapshot.keyStatus !== 'idle') {
    return sharedSnapshot;
  }
  if (!force && inFlightFetchUid === user.uid) {
    return sharedSnapshot;
  }

  inFlightFetchUid = user.uid;
  emitSnapshot({
    ...sharedSnapshot,
    currentUser: user,
    isSignedIn: true,
    isLoadingAccountKey: true,
  });

  try {
    const token = await user.getIdToken();
    const { ok, data } = await safeFetchJson('/api/user-gemini-key', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    lastLoadedUid = user.uid;

    if (ok && data?.hasKey) {
      const next: AccountKeySnapshot = {
        currentUser: user,
        isSignedIn: true,
        isLoadingAccountKey: false,
        hasAccountKey: true,
        hasGuestKey: Boolean(guest),
        guestApiKey: guest?.apiKey || '',
        keyHint: String(data.keyHint || ''),
        keyStatus: 'valid',
        keyMessage: 'खातामा लिङ्क गरिएको ✓',
        verifiedMeta: {
          model: data.preferredModel,
          vertexai: typeof data.preferredVertexai === 'boolean' ? data.preferredVertexai : undefined,
        },
      };
      emitSnapshot(next);
      return next;
    }

    const noKeySnap: AccountKeySnapshot = {
      currentUser: user,
      isSignedIn: true,
      isLoadingAccountKey: false,
      hasAccountKey: false,
      hasGuestKey: Boolean(guest),
      guestApiKey: guest?.apiKey || '',
      keyHint: guest?.keyHint || '',
      keyStatus: guest ? 'valid' : 'idle',
      keyMessage: guest ? 'तपाईंको व्यक्तिगत Key सक्रिय ✓' : '',
      verifiedMeta: guest ? { model: guest.model, vertexai: guest.vertexai } : {},
    };
    emitSnapshot(noKeySnap);
    return noKeySnap;
  } catch {
    const errSnap: AccountKeySnapshot = {
      currentUser: user,
      isSignedIn: true,
      isLoadingAccountKey: false,
      hasAccountKey: false,
      hasGuestKey: Boolean(guest),
      guestApiKey: guest?.apiKey || '',
      keyHint: guest?.keyHint || '',
      keyStatus: guest ? 'valid' : 'idle',
      keyMessage: guest ? 'तपाईंको व्यक्तिगत Key सक्रिय ✓' : '',
      verifiedMeta: guest ? { model: guest.model, vertexai: guest.vertexai } : {},
    };
    emitSnapshot(errSnap);
    return errSnap;
  } finally {
    if (inFlightFetchUid === user.uid) {
      inFlightFetchUid = '';
    }
  }
}

function ensureAuthListener() {
  if (authListenerAttached || typeof window === 'undefined') return;
  authListenerAttached = true;
  onAuthStateChanged(auth, user => {
    void refreshAccountGeminiKeyStatus(user || getActiveAuthUser(), false);
  });
  subscribeActiveAuthUser(user => {
    void refreshAccountGeminiKeyStatus(user, false);
  });
}

export function openAccountGeminiKeyModal() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_ACCOUNT_GEMINI_KEY_MODAL_EVENT));
  }
}

export function useUserGeminiKeySession() {
  const [state, setState] = useState<AccountKeySnapshot>(() => {
    ensureAuthListener();
    return sharedSnapshot;
  });

  useEffect(() => {
    ensureAuthListener();
    const onSync = (e: Event) => {
      const custom = e as CustomEvent<AccountKeySnapshot>;
      if (custom.detail) {
        setState(custom.detail);
      } else {
        setState(sharedSnapshot);
      }
    };
    window.addEventListener(KEY_SYNC_EVENT, onSync);
    const activeUser = getActiveAuthUser();
    if (activeUser && lastLoadedUid !== activeUser.uid) {
      void refreshAccountGeminiKeyStatus(activeUser, false);
    }
    return () => window.removeEventListener(KEY_SYNC_EVENT, onSync);
  }, []);

  const signInWithGoogle = useCallback(async (options?: UnifiedSignInOptions): Promise<User | null> => {
    return signInWithGoogleUnified(options);
  }, []);

  const saveAccountApiKey = useCallback(async (rawApiKey: string): Promise<{ ok: boolean; message: string }> => {
    const user = getActiveAuthUser();
    if (!user) {
      return { ok: false, message: 'पहिले Google Sign-In गर्नुहोस्।' };
    }
    const trimmed = rawApiKey.trim();
    if (!trimmed || trimmed.length < 15) {
      emitSnapshot({
        ...sharedSnapshot,
        keyStatus: 'invalid',
        keyMessage: 'कृपया मान्य Gemini API Key राख्नुहोस्।',
      });
      return { ok: false, message: 'कृपया मान्य Gemini API Key राख्नुहोस्।' };
    }

    emitSnapshot({
      ...sharedSnapshot,
      keyStatus: 'checking',
      keyMessage: 'जाँच र सेभ हुँदैछ...',
    });

    try {
      const token = await user.getIdToken();
      const { ok, data } = await safeFetchJson('/api/user-gemini-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ apiKey: trimmed }),
      });

      if (ok && data?.hasKey) {
        lastLoadedUid = user.uid;
        emitSnapshot({
          ...sharedSnapshot,
          currentUser: user,
          isSignedIn: true,
          isLoadingAccountKey: false,
          hasAccountKey: true,
          keyHint: String(data.keyHint || ''),
          keyStatus: 'valid',
          keyMessage: data.messageNe || 'खातामा लिङ्क गरिएको ✓',
          verifiedMeta: {
            model: data.model || data.preferredModel,
            vertexai: typeof data.vertexai === 'boolean' ? data.vertexai : undefined,
          },
        });
        return {
          ok: true,
          message: data.messageNe || 'तपाईंको व्यक्तिगत Gemini API Key खातामा सेभ भयो।',
        };
      }

      const errMsg = data?.messageNe || data?.error || 'अमान्य API Key।';
      emitSnapshot({
        ...sharedSnapshot,
        keyStatus: 'invalid',
        keyMessage: errMsg,
      });
      return { ok: false, message: errMsg };
    } catch (err: any) {
      const errMsg = err?.message || 'नेटवर्क त्रुटि: पुनः प्रयास गर्नुहोस्।';
      emitSnapshot({
        ...sharedSnapshot,
        keyStatus: 'invalid',
        keyMessage: errMsg,
      });
      return { ok: false, message: errMsg };
    }
  }, []);

  const savePersonalApiKey = useCallback(
    async (rawApiKey: string): Promise<{ ok: boolean; message: string }> => {
      const trimmed = rawApiKey.trim();
      if (!trimmed || trimmed.length < 15) {
        emitSnapshot({
          ...sharedSnapshot,
          keyStatus: 'invalid',
          keyMessage: 'कृपया मान्य Gemini API Key (AIza...) Paste गर्नुहोस्।',
        });
        return { ok: false, message: 'कृपया मान्य Gemini API Key (AIza...) Paste गर्नुहोस्।' };
      }

      if (getActiveAuthUser()) {
        return saveAccountApiKey(trimmed);
      }

      emitSnapshot({
        ...sharedSnapshot,
        keyStatus: 'checking',
        keyMessage: 'API Key जाँच गरिँदैछ...',
      });

      try {
        const { ok, data } = await safeFetchJson('/api/gemini/validate-user-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey: trimmed }),
        });

        if (ok && data?.valid) {
          const hint = buildMaskedKeyHint(trimmed);
          const entry: StoredGuestKey = {
            apiKey: trimmed,
            keyHint: hint,
            model: data.model ? String(data.model) : undefined,
            vertexai: typeof data.vertexai === 'boolean' ? data.vertexai : undefined,
          };
          writeStoredGuestKey(entry);
          emitSnapshot({
            ...sharedSnapshot,
            hasGuestKey: true,
            guestApiKey: trimmed,
            keyHint: hint,
            keyStatus: 'valid',
            keyMessage: data.messageNe || 'तपाईंको व्यक्तिगत Gemini Key सक्रिय भयो ✓',
            verifiedMeta: {
              model: entry.model,
              vertexai: entry.vertexai,
            },
          });
          return {
            ok: true,
            message: 'तपाईंको व्यक्तिगत Gemini API Key सक्रिय भयो — अब Voice र Chat यही Key बाट चल्नेछ।',
          };
        }

        const errMsg = data?.messageNe || data?.error || 'अमान्य Gemini API Key। कृपया सही Key Paste गर्नुहोस्।';
        emitSnapshot({
          ...sharedSnapshot,
          keyStatus: 'invalid',
          keyMessage: errMsg,
        });
        return { ok: false, message: errMsg };
      } catch (err: any) {
        const errMsg = err?.message || 'API Key परीक्षण गर्न नेटवर्क त्रुटि भयो।';
        emitSnapshot({
          ...sharedSnapshot,
          keyStatus: 'invalid',
          keyMessage: errMsg,
        });
        return { ok: false, message: errMsg };
      }
    },
    [saveAccountApiKey]
  );

  const clearAccountApiKey = useCallback(async (): Promise<void> => {
    clearStoredGuestKey();
    const user = getActiveAuthUser();
    if (!user) {
      emitSnapshot({
        currentUser: null,
        isSignedIn: false,
        isLoadingAccountKey: false,
        hasAccountKey: false,
        hasGuestKey: false,
        guestApiKey: '',
        keyHint: '',
        keyStatus: 'idle',
        keyMessage: '',
        verifiedMeta: {},
      });
      return;
    }
    try {
      const token = await user.getIdToken();
      await safeFetchJson('/api/user-gemini-key', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // ignore error
    }
    emitSnapshot({
      currentUser: user,
      isSignedIn: true,
      isLoadingAccountKey: false,
      hasAccountKey: false,
      hasGuestKey: false,
      guestApiKey: '',
      keyHint: '',
      keyStatus: 'idle',
      keyMessage: '',
      verifiedMeta: {},
    });
  }, []);

  const hasPersonalKey = Boolean(state.hasAccountKey || state.hasGuestKey);
  const isKeyValid = state.isSignedIn || state.hasGuestKey;

  return {
    currentUser: state.currentUser,
    isSignedIn: state.isSignedIn,
    isLoadingAccountKey: state.isLoadingAccountKey,
    hasAccountKey: state.hasAccountKey,
    hasGuestKey: state.hasGuestKey,
    hasPersonalKey,
    keyHint: state.keyHint,
    // Returns guest browser key when set; empty when server resolves encrypted Turso key via Bearer token.
    userApiKey: !state.hasAccountKey && state.hasGuestKey ? state.guestApiKey : '',
    keyStatus: hasPersonalKey ? 'valid' : state.keyStatus,
    keyMessage: state.keyMessage || (state.isSignedIn ? 'Google खाता प्रमाणित ✓' : ''),
    verifiedMeta: state.verifiedMeta,
    isKeyValid,
    signInWithGoogle,
    openKeySetupModal: openAccountGeminiKeyModal,
    saveAccountApiKey,
    savePersonalApiKey,
    clearAccountApiKey,
    clearPersonalApiKey: clearAccountApiKey,
    refreshAccountKeyStatus: () => refreshAccountGeminiKeyStatus(getActiveAuthUser(), true),
  };
}
