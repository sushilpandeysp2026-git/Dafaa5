import { getActiveAuthBearerToken } from './googleAuthSession';

export interface SafeFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T;
}

export async function safeFetchJson<T = any>(
  url: string,
  init?: RequestInit
): Promise<SafeFetchResult<T>> {
  let effectiveInit = init;

  const headers = new Headers(init?.headers || {});
  let headersChanged = false;

  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    const trimmedBody = init.body.trim();
    if (trimmedBody.startsWith('{') || trimmedBody.startsWith('[')) {
      headers.set('Content-Type', 'application/json');
      headersChanged = true;
    }
  }

  if (url.startsWith('/api/') && !headers.has('Authorization')) {
    try {
      const token = await getActiveAuthBearerToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
        headersChanged = true;
      }
    } catch {
      // proceed without auth header if token lookup fails
    }
  }

  if (headersChanged) {
    effectiveInit = { ...(init || {}), headers };
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url, effectiveInit);
    const rawText = await res.text();
    const trimmed = rawText.trim();

    const isPermanentClientError =
      res.status === 400 ||
      res.status === 401 ||
      res.status === 403 ||
      res.status === 404 ||
      res.status === 405;

    if (!trimmed) {
      if (attempt < maxAttempts && !isPermanentClientError) {
        await new Promise(r => setTimeout(r, attempt * 1000));
        continue;
      }
      if (isPermanentClientError) {
        return { ok: false, status: res.status, data: {} as T };
      }
      throw new Error(
        `सर्भरबाट खाली जवाफ आयो (HTTP ${res.status})। कृपया केही क्षणपछि पुनः प्रयास गर्नुहोस्।`
      );
    }

    if (trimmed.startsWith('<') || trimmed.toLowerCase().startsWith('<!doctype')) {
      if (attempt < maxAttempts && !isPermanentClientError && (res.status === 200 || res.status >= 500)) {
        await new Promise(r => setTimeout(r, attempt * 1200));
        continue;
      }
      if (res.status === 404 || res.status === 405) {
        return { ok: false, status: res.status, data: {} as T };
      }
      if (res.status === 504 || res.status === 502 || res.status === 503) {
        throw new Error(
          `सर्भर अनुरोध समय सीमा (Timeout HTTP ${res.status}) नाघेर HTML पृष्ठ फर्कियो। सानो दायरा वा पृष्ठ छानी पुनः प्रयास गर्नुहोस्।`
        );
      }
      throw new Error(
        `सर्भरले JSON को सट्टा HTML पृष्ठ पठायो (HTTP ${res.status})। बैकएन्ड सर्भर रिस्टार्ट वा प्रोक्सी त्रुटि भएको हुनसक्छ — कृपया पुनः प्रयास गर्नुहोस्।`
      );
    }

    try {
      const data = JSON.parse(trimmed) as T;
      return { ok: res.ok, status: res.status, data };
    } catch {
      if (res.status === 404 || res.status === 405) {
        return { ok: false, status: res.status, data: {} as T };
      }
      throw new Error(
        `सर्भरबाट अमान्य JSON प्राप्त भयो (HTTP ${res.status}): ${trimmed.slice(0, 140)}`
      );
    }
  }

  throw new Error('सर्भरबाट अमान्य प्रतिक्रिया प्राप्त भयो।');
}
