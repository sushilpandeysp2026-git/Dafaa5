// Persistent Microphone Permission helper so signed-in users & owners
// grant mic permission once upon Google Sign-In (or first mic tap)
// and never see repetitive permission prompts.

const MIC_PERMISSION_STORAGE_KEY = 'nepal_legal_mic_permission_v1';
const MIC_PERMISSION_EVENT = 'nepal_legal_mic_permission_changed_v1';

export type MicPermissionState = 'unknown' | 'prompt' | 'granted' | 'denied';

let livePermissionState: MicPermissionState = 'unknown';
let watcherAttached = false;

function readStoredMicGranted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(MIC_PERMISSION_STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function markMicPermissionGranted(): void {
  livePermissionState = 'granted';
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(MIC_PERMISSION_STORAGE_KEY, 'granted');
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(MIC_PERMISSION_EVENT, { detail: 'granted' }));
  } catch {
    // ignore dispatch errors
  }
}

export function clearMicPermissionMarker(): void {
  if (livePermissionState === 'granted') {
    livePermissionState = 'prompt';
  }
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(MIC_PERMISSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(MIC_PERMISSION_EVENT, { detail: livePermissionState }));
  } catch {
    // ignore dispatch errors
  }
}

export function markMicPermissionDenied(): void {
  // Keep as prompt instead of permanently locked 'denied' so subsequent mic taps can re-prompt the browser
  livePermissionState = 'prompt';
  clearMicPermissionMarker();
}

export function isMicBlockedOrDeniedSync(): boolean {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return true;
  }
  return false;
}

export function hasGrantedMicPermission(): boolean {
  if (livePermissionState === 'denied') return false;
  if (livePermissionState === 'granted') return true;
  return readStoredMicGranted();
}

export async function syncMicPermissionStatus(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined') return 'unknown';

  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status?.state === 'granted') {
        markMicPermissionGranted();
      } else if (status?.state === 'denied') {
        livePermissionState = 'denied';
        clearMicPermissionMarker();
      } else if (status?.state === 'prompt') {
        livePermissionState = 'prompt';
      }

      if (!watcherAttached && status) {
        watcherAttached = true;
        status.onchange = () => {
          if (status.state === 'granted') {
            markMicPermissionGranted();
          } else if (status.state === 'denied') {
            livePermissionState = 'denied';
            clearMicPermissionMarker();
          } else {
            livePermissionState = status.state as MicPermissionState;
          }
        };
      }
      return (status?.state as MicPermissionState) || livePermissionState;
    } catch {
      // Permissions API not supported for 'microphone' on iOS Safari etc.
    }
  }

  return readStoredMicGranted() ? 'granted' : livePermissionState;
}

/**
 * Requests microphone access once (e.g., right after Google Sign-In)
 * and immediately stops the preview stream while persisting 'granted'.
 */
export async function ensureMicPermissionGranted(interactive = true): Promise<boolean> {
  const current = await syncMicPermissionStatus();
  if (current === 'granted' || hasGrantedMicPermission()) {
    return true;
  }
  if (!interactive || current === 'denied') {
    return false;
  }
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return false;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
    markMicPermissionGranted();
    return true;
  } catch (err: any) {
    const errName = String(err?.name || '');
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      livePermissionState = 'denied';
      clearMicPermissionMarker();
    }
    return false;
  }
}

let browserVerifiedGranted = false;

export function getLiveMicPermissionStateSync(): MicPermissionState {
  if (browserVerifiedGranted) return 'granted';
  return livePermissionState;
}

export async function diagnoseMicBlockReason(): Promise<
  'iframe_blocked' | 'browser_denied' | 'insecure_context' | 'unsupported' | 'prompt' | 'granted'
> {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'insecure_context';
  }
  if (typeof document !== 'undefined') {
    try {
      const policy = (document as any).permissionsPolicy || (document as any).featurePolicy;
      if (policy && typeof policy.allowsFeature === 'function') {
        if (policy.allowsFeature('microphone') === false) {
          return 'iframe_blocked';
        }
      }
    } catch {
      // ignore policy check error
    }
  }
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return 'unsupported';
  }
  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status?.state === 'denied') return 'browser_denied';
      if (status?.state === 'granted') {
        browserVerifiedGranted = true;
        return 'granted';
      }
      if (status?.state === 'prompt') return 'prompt';
    } catch {
      // ignore on browsers without permissions.query support
    }
  }
  return 'browser_denied';
}

/**
 * Synchronously triggers the browser's native microphone permission dialog
 * inside a direct user click/tap handler (zero prior awaits or permission queries).
 */
export function triggerInstantMicPermissionPrompt(): Promise<MediaStream> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return Promise.reject(Object.assign(new Error('MICROPHONE_UNSUPPORTED'), { name: 'NotSupportedError' }));
  }
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

export function subscribeMicPermissionState(callback: (granted: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => {
    callback(hasGrantedMicPermission());
  };
  window.addEventListener(MIC_PERMISSION_EVENT, handler);
  return () => {
    window.removeEventListener(MIC_PERMISSION_EVENT, handler);
  };
}
