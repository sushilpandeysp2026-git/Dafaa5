import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';

const ACTIVE_AUTH_EVENT = 'nepal_legal_active_auth_changed_v1';

interface InMemoryGoogleSession {
  user: User;
  accessToken: string;
  expiresAt: number;
}

// Direct Google OAuth access tokens are stored strictly in JS memory (never localStorage/sessionStorage).
let inMemoryGoogleSession: InMemoryGoogleSession | null = null;

function isSessionValid(session: InMemoryGoogleSession | null): session is InMemoryGoogleSession {
  if (!session || !session.accessToken) return false;
  return Date.now() < session.expiresAt - 15_000;
}

function notifyAuthChange(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(ACTIVE_AUTH_EVENT, { detail: getActiveAuthUser() }));
  } catch {
    // ignore dispatch errors
  }
}

export function isExplicitGoogleClientIdConfigured(): boolean {
  const fromEnv =
    typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID
      ? String((import.meta as any).env.VITE_GOOGLE_CLIENT_ID).trim()
      : '';
  return Boolean(fromEnv);
}

export function isAllowedDefaultGisOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const host = String(window.location.hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.run.app') ||
    host.endsWith('.aistudio.google.com')
  );
}

export function getConfiguredGoogleClientId(): string {
  const fromEnv =
    typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID
      ? String((import.meta as any).env.VITE_GOOGLE_CLIENT_ID).trim()
      : '';
  if (fromEnv) return fromEnv;
  const fromConfig =
    firebaseConfig && typeof (firebaseConfig as any).oAuthClientId === 'string'
      ? String((firebaseConfig as any).oAuthClientId).trim()
      : '';
  return fromConfig;
}

export function setInMemoryGoogleSession(
  profile: {
    sub: string;
    email: string;
    emailVerified: boolean;
    name?: string;
    picture?: string;
  },
  accessToken: string,
  expiresInSeconds = 3600
): User {
  const expiresAt = Date.now() + Math.max(60, Number(expiresInSeconds) || 3600) * 1000;
  const cleanEmail = profile.email.trim().toLowerCase();
  const displayName = (profile.name || cleanEmail.split('@')[0] || 'प्रयोगकर्ता').trim();

  const userLike = {
    uid: `google:${profile.sub}`,
    email: cleanEmail,
    emailVerified: Boolean(profile.emailVerified),
    displayName,
    photoURL: profile.picture || null,
    isAnonymous: false,
    providerId: 'google.com',
    getIdToken: async (): Promise<string> => {
      if (!isSessionValid(inMemoryGoogleSession)) {
        clearInMemoryGoogleSession();
        throw new Error('Google लगइन सेसनको म्याद सकियो। कृपया पुनः Google Sign-In गर्नुहोस्।');
      }
      return inMemoryGoogleSession.accessToken;
    },
  } as unknown as User;

  inMemoryGoogleSession = {
    user: userLike,
    accessToken,
    expiresAt,
  };
  notifyAuthChange();
  return userLike;
}

export function clearInMemoryGoogleSession(): void {
  const hadSession = Boolean(inMemoryGoogleSession);
  const tokenToRevoke = inMemoryGoogleSession?.accessToken || '';
  inMemoryGoogleSession = null;
  if (tokenToRevoke && typeof window !== 'undefined') {
    try {
      const revoke = (window as any).google?.accounts?.oauth2?.revoke;
      if (typeof revoke === 'function') {
        revoke(tokenToRevoke, () => {});
      }
    } catch {
      // non-fatal revocation error
    }
  }
  if (hadSession) {
    notifyAuthChange();
  }
}

export function getInMemoryGoogleUser(): User | null {
  if (!isSessionValid(inMemoryGoogleSession)) {
    if (inMemoryGoogleSession) {
      inMemoryGoogleSession = null;
      notifyAuthChange();
    }
    return null;
  }
  return inMemoryGoogleSession.user;
}

export function getActiveAuthUser(): User | null {
  return getInMemoryGoogleUser() || auth.currentUser || null;
}

export async function getActiveAuthBearerToken(forceRefresh = false): Promise<string> {
  if (isSessionValid(inMemoryGoogleSession)) {
    return inMemoryGoogleSession.accessToken;
  }
  if (inMemoryGoogleSession) {
    inMemoryGoogleSession = null;
    notifyAuthChange();
  }
  if (auth.currentUser) {
    return await auth.currentUser.getIdToken(forceRefresh);
  }
  return '';
}

export function subscribeActiveAuthUser(callback: (user: User | null) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => {
    callback(getActiveAuthUser());
  };
  window.addEventListener(ACTIVE_AUTH_EVENT, handler);
  return () => {
    window.removeEventListener(ACTIVE_AUTH_EVENT, handler);
  };
}
