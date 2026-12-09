import { useState, useEffect, useCallback } from 'react';
import { onAuthStateChanged, signInWithPopup, signInWithRedirect, type User } from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import { safeFetchJson } from './safeFetchJson';

export const AUTH_ERROR_EVENT = 'nepal_legal_auth_error_v1';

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
  if (code === 'auth/unauthorized-domain') {
    return `यो डोमेन (${host}) Firebase Authentication को Authorized Domains मा थपिएको छैन। Firebase Console${projectHint} → Authentication → Settings → Authorized domains मा "${host}" थप्नुहोस्।`;
  }
  if (code === 'auth/network-request-failed') {
    return 'नेटवर्क ढिलो वा अवरुद्ध भएकोले Google Sign-In पूरा हुन सकेन (auth/network-request-failed)। कृपया इन्टरनेट जडान वा तेस्रो-पक्ष कुकी/पपअप सेटिङ जाँच गरी पुनः प्रयास गर्नुहोस्।';
  }
  if (code === 'auth/popup-blocked') {
    return 'ब्राउजरले Google Sign-In पपअप ब्लक गरेको छ: कृपया पपअप अनुमति (Allow Pop-ups) दिएर पुन: बटन थिच्नुहोस्।';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'यो ब्राउजर वा Iframe वातावरणमा Google Sign-In पपअप अवरुद्ध भयो। कृपया मुख्य ट्याबमा खोलेर वा पपअप अनुमति दिएर प्रयास गर्नुहोस्।';
  }
  return `Google Sign-In असफल भयो${code ? ` (${code})` : ''}: ${err?.message || 'अज्ञात त्रुटि'}`;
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

    const attemptPopup = async () => {
      const cred = await signInWithPopup(auth, googleProvider);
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

      // Firebase Auth's gapi iframe ping uses a 5s timeout on web/mobile; retry once if online
      if (
        code === 'auth/network-request-failed' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        try {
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
          await signInWithRedirect(auth, googleProvider);
          return null;
        } catch (redirErr: any) {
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
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
  } catch {
    // non-fatal if Firebase token retrieval fails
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
  currentUser: typeof window !== 'undefined' ? auth.currentUser : null,
  isSignedIn: typeof window !== 'undefined' ? Boolean(auth.currentUser) : false,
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
  const user = userOverride !== undefined ? userOverride : auth.currentUser;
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
    if (auth.currentUser && lastLoadedUid !== auth.currentUser.uid) {
      void refreshAccountGeminiKeyStatus(auth.currentUser, false);
    }
    return () => window.removeEventListener(KEY_SYNC_EVENT, onSync);
  }, []);

  const signInWithGoogle = useCallback(async (options?: UnifiedSignInOptions): Promise<User | null> => {
    return signInWithGoogleUnified(options);
  }, []);

  const saveAccountApiKey = useCallback(async (rawApiKey: string): Promise<{ ok: boolean; message: string }> => {
    const user = auth.currentUser;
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

      if (auth.currentUser) {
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
    const user = auth.currentUser;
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
    refreshAccountKeyStatus: () => refreshAccountGeminiKeyStatus(auth.currentUser, true),
  };
}
