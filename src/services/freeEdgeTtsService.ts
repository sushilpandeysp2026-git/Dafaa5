import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export type FreeNeuralVoiceName = 'ne-NP-SagarNeural' | 'ne-NP-HemantaNeural' | 'en-GB-RyanNeural';

interface CachedAudioEntry {
  audioBase64: string;
  mimeType: 'audio/mpeg';
  voiceName: FreeNeuralVoiceName;
  ts: number;
}

const FREE_TTS_CACHE_MAX = 96;
const FREE_TTS_CACHE_TTL_MS = 30 * 60 * 1000;
const freeTtsCache = new Map<string, CachedAudioEntry>();
const freeTtsInFlight = new Map<string, Promise<CachedAudioEntry>>();

function getCachedFreeTts(key: string): CachedAudioEntry | undefined {
  const hit = freeTtsCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.ts > FREE_TTS_CACHE_TTL_MS) {
    freeTtsCache.delete(key);
    return undefined;
  }
  freeTtsCache.delete(key);
  freeTtsCache.set(key, hit);
  return hit;
}

function setCachedFreeTts(key: string, entry: CachedAudioEntry): void {
  if (freeTtsCache.size >= FREE_TTS_CACHE_MAX) {
    const oldest = freeTtsCache.keys().next().value;
    if (oldest) freeTtsCache.delete(oldest);
  }
  freeTtsCache.set(key, entry);
}

function escapeXmlForEdgeSsml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function selectFreeNeuralVoice(
  text: string,
  language?: 'ne' | 'en'
): {
  voiceName: FreeNeuralVoiceName;
  pitch: string;
  rate: string;
} {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  if (language === 'en' && !hasDevanagari) {
    return {
      voiceName: 'en-GB-RyanNeural',
      pitch: '-5Hz',
      rate: '-3%',
    };
  }

  // Strictly enforce authentic native Nepali Male Pahadi BBC documentary voice (ne-NP-SagarNeural)
  return {
    voiceName: 'ne-NP-SagarNeural',
    pitch: '-8Hz',
    rate: '-5%',
  };
}

/**
 * Generates crystal-clear free Nepali Male Pahadi BBC documentary speech audio (MP3 base64)
 * using Edge Neural TTS (`ne-NP-SagarNeural` / `en-GB-RyanNeural`) with ZERO Gemini API keys
 * and ZERO Google Sign-In required.
 */
export async function generateFreeMaleNepaliTts(
  rawText: string,
  options?: { language?: 'ne' | 'en'; preferredVoice?: string }
): Promise<{
  audioBase64: string;
  mimeType: 'audio/mpeg';
  voiceName: FreeNeuralVoiceName;
}> {
  const cleanText = String(rawText || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2600);

  if (!cleanText) {
    throw new Error('बजाउनका लागि पाठ खाली छ।');
  }

  const { voiceName, pitch, rate } = selectFreeNeuralVoice(cleanText, options?.language);
  const cacheKey = `${voiceName}::${pitch}::${rate}::${cleanText}`;

  const cached = getCachedFreeTts(cacheKey);
  if (cached) {
    return {
      audioBase64: cached.audioBase64,
      mimeType: cached.mimeType,
      voiceName: cached.voiceName,
    };
  }

  const existingInFlight = freeTtsInFlight.get(cacheKey);
  if (existingInFlight) {
    const res = await existingInFlight;
    return {
      audioBase64: res.audioBase64,
      mimeType: res.mimeType,
      voiceName: res.voiceName,
    };
  }

  const synthesizeOnce = async (): Promise<CachedAudioEntry> => {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 7000,
      synthesisTimeoutMs: 12000,
    });
    try {
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const ssmlSafeText = escapeXmlForEdgeSsml(cleanText);
      const { audioStream } = tts.toStream(ssmlSafeText, {
        pitch,
        rate,
      });

      const buf = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('Free Nepali TTS synthesis timed out'));
        }, 12000);

        audioStream.on('data', (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const merged = Buffer.concat(chunks);
          if (merged.length === 0) {
            reject(new Error('Empty free TTS audio stream'));
            return;
          }
          resolve(merged);
        });
        audioStream.on('error', (err: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err || 'Stream failed')));
        });
      });

      return {
        audioBase64: buf.toString('base64'),
        mimeType: 'audio/mpeg',
        voiceName,
        ts: Date.now(),
      };
    } finally {
      try {
        tts.close();
      } catch {
        // ignore close cleanup errors
      }
    }
  };

  const workPromise = (async (): Promise<CachedAudioEntry> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const entry = await synthesizeOnce();
        setCachedFreeTts(cacheKey, entry);
        return entry;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Free Nepali TTS synthesis failed');
  })();

  freeTtsInFlight.set(cacheKey, workPromise);
  try {
    const res = await workPromise;
    return {
      audioBase64: res.audioBase64,
      mimeType: res.mimeType,
      voiceName: res.voiceName,
    };
  } finally {
    freeTtsInFlight.delete(cacheKey);
  }
}
