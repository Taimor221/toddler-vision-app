import type { DetectedWord } from '../types';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_VISION_ENDPOINT = `${GEMINI_BASE}/gemini-3.5-flash-lite:generateContent`;
const GEMINI_TTS_ENDPOINT = `${GEMINI_BASE}/gemini-2.5-flash-preview-tts:generateContent`;

const SMART_TODDLER_PROMPT =
  'Identify the main subject in the center for a 2-year-old child. Rules: 1) If pointing at a picture, drawing, or flashcard inside a book/screen, name the depicted item/animal/shape (NOT "book"). 2) Recognize geometric shapes (circle, square, triangle, star, heart), modern appliances (vacuum cleaner, fridge, bookshelf), school bags vs suitcases, and safe body parts (hand, foot, finger). 3) Return ONLY JSON: {"ar":"simple toddler Arabic name with full Tashkeel","en":"simple English name","e":"1 matching emoji"}. If completely unclear, return {"ar":"","en":"","e":""}.';

const REQUEST_TIMEOUT_MS = 10_000;
const TTS_TIMEOUT_MS = 12_000;

interface GeminiInlineData {
  mimeType?: string;
  data?: string;
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: GeminiInlineData;
      }>;
    };
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

export type GeminiResult =
  | { ok: true; word: DetectedWord | null }
  | { ok: false; kind: 'network_error' | 'api_error'; status?: number; message: string };

export interface KeyTestResult {
  ok: boolean;
  status?: number;
  message: string;
}

export type GeminiTtsResult =
  | { ok: true; blob: Blob }
  | { ok: false; kind: 'network_error' | 'api_error'; status?: number };

function sanitizeErrorText(text: string, secretKey: string): string {
  if (!secretKey) return text;
  return text.split(secretKey).join('[redacted]');
}

function parseWordJson(rawText: string): DetectedWord | null {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  if (!cleaned) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const ar = typeof record.ar === 'string' ? record.ar.trim() : '';
  const en = typeof record.en === 'string' ? record.en.trim() : '';
  const e = typeof record.e === 'string' ? record.e.trim() : '';

  if (!ar && !en) return null;
  return {
    ar,
    en,
    e: e || '✨',
  };
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = window.atob(base64);
  const len = binary.length;
  const buffer = new ArrayBuffer(len);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pcm16ToWavBlob(pcmBytes: Uint8Array<ArrayBuffer>, sampleRate = 24_000): Blob {
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength;

  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM linear format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(wavBuffer, 44).set(pcmBytes);
  return new Blob([wavBuffer], { type: 'audio/wav' });
}

function parseSampleRate(mimeType: string): number {
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match?.[1]) return 24_000;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 8_000 && parsed <= 96_000 ? parsed : 24_000;
}

/**
 * Lightweight text-only key check supporting opaque keys (including `AQ.` and `AIza` keys).
 * Sends the key strictly once via the `x-goog-api-key` header.
 */
export async function testGeminiApiKey(rawKey: string): Promise<KeyTestResult> {
  const trimmedKey = rawKey.trim();
  if (!trimmedKey) {
    return { ok: false, message: 'Enter or save a Gemini API key first.' };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(GEMINI_VISION_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: 'ok' }],
          },
        ],
        generationConfig: {
          maxOutputTokens: 5,
        },
      }),
    });

    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        message: `HTTP ${response.status} — Key is valid.`,
      };
    }

    let detail = response.statusText || 'Request failed';
    try {
      const payload = (await response.json()) as GeminiResponsePayload;
      if (payload.error?.message) {
        detail = sanitizeErrorText(payload.error.message, trimmedKey);
      }
    } catch {
      // Keep statusText fallback
    }

    return {
      ok: false,
      status: response.status,
      message: `HTTP ${response.status}: ${detail}`,
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Request timed out.'
        : 'Network error (check internet connection).';
    return { ok: false, message: msg };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * Stage 5: Ultra-lean Gemini 3.5 Flash-Lite REST call.
 * - Accepts any opaque non-empty API key (e.g. `AQ.` or `AIza`).
 * - Uses `x-goog-api-key` header ONLY (never query string or Bearer token).
 * - Uses standard `maxOutputTokens: 150` and `responseMimeType: "application/json"`.
 */
export async function identifyWithGemini(
  jpegBase64: string,
  apiKey: string,
): Promise<GeminiResult> {
  const trimmedKey = apiKey.trim();
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(GEMINI_VISION_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: jpegBase64,
                },
              },
              {
                text: SMART_TODDLER_PROMPT,
              },
            ],
          },
        ],
        generationConfig: {
          maxOutputTokens: 150,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) {
      let detail = response.statusText || 'Request failed';
      try {
        const errPayload = (await response.json()) as GeminiResponsePayload;
        if (errPayload.error?.message) {
          detail = sanitizeErrorText(errPayload.error.message, trimmedKey);
        }
      } catch {
        // Keep statusText fallback
      }
      return {
        ok: false,
        kind: 'api_error',
        status: response.status,
        message: `HTTP ${response.status}: ${detail}`,
      };
    }

    const payload = (await response.json()) as GeminiResponsePayload;
    const text = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const word = parseWordJson(text);
    return { ok: true, word };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Request timed out (10s)'
        : 'Network error';
    return { ok: false, kind: 'network_error', message: msg };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * Cloud Neural TTS for newly learned Stage 5 words via `gemini-2.5-flash-preview-tts`.
 * Sends the API key strictly once via `x-goog-api-key` and returns a playable audio Blob
 * (wrapping raw 16-bit PCM into a RIFF/WAVE header when needed).
 */
export async function synthesizeWithGeminiTts(
  word: string,
  lang: 'ar' | 'en',
  apiKey: string,
): Promise<GeminiTtsResult> {
  const trimmedKey = apiKey.trim();
  const cleanWord = word.trim();
  if (!trimmedKey || !cleanWord) {
    return { ok: false, kind: 'api_error' };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), TTS_TIMEOUT_MS);

  const prompt =
    lang === 'ar'
      ? `Say only this single Arabic word clearly, warmly, and slowly for a toddler: ${cleanWord}`
      : `Say only this single English word clearly, warmly, and slowly for a toddler: ${cleanWord}`;

  try {
    const response = await fetch(GEMINI_TTS_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': trimmedKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: 'Leda',
              },
            },
          },
        },
      }),
    });

    if (!response.ok) {
      return { ok: false, kind: 'api_error', status: response.status };
    }

    const payload = (await response.json()) as GeminiResponsePayload;
    const inlineData = payload.candidates?.[0]?.content?.parts?.find(
      (part) => part.inlineData?.data,
    )?.inlineData;

    if (!inlineData?.data) {
      return { ok: false, kind: 'api_error' };
    }

    const mimeType = (inlineData.mimeType ?? 'audio/L16;codec=pcm;rate=24000').toLowerCase();
    const rawBytes = decodeBase64ToBytes(inlineData.data);

    let blob: Blob;
    if (
      mimeType.includes('audio/wav') ||
      mimeType.includes('audio/x-wav') ||
      mimeType.includes('audio/mpeg') ||
      mimeType.includes('audio/mp3') ||
      mimeType.includes('audio/ogg') ||
      mimeType.includes('audio/webm')
    ) {
      blob = new Blob([rawBytes], { type: mimeType.split(';')[0] ?? 'audio/wav' });
    } else {
      const sampleRate = parseSampleRate(mimeType);
      blob = pcm16ToWavBlob(rawBytes, sampleRate);
    }

    return { ok: true, blob };
  } catch {
    return { ok: false, kind: 'network_error' };
  } finally {
    window.clearTimeout(timeoutId);
  }
}
