import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import cocoDictionaryRaw from '../data/cocoBilingual.json';
import type {
  ActiveSpeechLang,
  AppSettings,
  DetectedWord,
  UsageStats,
} from '../types';
import { getCachedWordAudio, setCachedWordAudio } from './audioCache';
import { synthesizeWithGeminiTts } from './gemini';
import { getTodayUsage, incrementCloudCalls } from './storage';

export const BILINGUAL_PAUSE_MS = 2500;
export const CARD_HOLD_AFTER_SPEECH_MS = 1500;
export const BUTTON_COOLDOWN_MS = 1000;

const AUDIO_PLAY_TIMEOUT_MS = 12_000;

const cocoDictionary = cocoDictionaryRaw as Record<string, DetectedWord>;

// Reverse maps let Stage 4/5 results that match a known COCO word hit offline MP3s for free
const arTextToCocoKey = new Map<string, string>();
const enTextToCocoKey = new Map<string, string>();
for (const [key, word] of Object.entries(cocoDictionary)) {
  if (word.ar) arTextToCocoKey.set(word.ar.trim().toLowerCase(), key);
  if (word.en) enTextToCocoKey.set(word.en.trim().toLowerCase(), key);
}

let audioCtx: AudioContext | null = null;
let sharedAudioEl: HTMLAudioElement | null = null;
let cloudTtsUnavailable = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    audioCtx = new AudioCtx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {
      // Autoplay policies may resume on next user gesture
    });
  }
  return audioCtx;
}

function getSharedAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  return sharedAudioEl;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  peakGain: number,
  type: OscillatorType = 'sine',
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration + 0.02);
}

/**
 * Unlocks Web Audio on the toddler's tap gesture.
 */
export function unlockAudio(): void {
  getAudioContext();
}

export function playSoftTapChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0, 0.09, 0.06, 'sine');
}

export function playSoftRejectSound(kind: 'dark' | 'blurry' | 'privacy' | 'unclear'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  if (kind === 'privacy') {
    playTone(ctx, 392.0, 0, 0.16, 0.09, 'sine');
    playTone(ctx, 329.63, 0.14, 0.22, 0.08, 'sine');
    return;
  }

  if (kind === 'dark' || kind === 'blurry') {
    playTone(ctx, 293.66, 0, 0.14, 0.08, 'triangle');
    playTone(ctx, 246.94, 0.13, 0.2, 0.07, 'triangle');
    return;
  }

  playTone(ctx, 349.23, 0, 0.15, 0.07, 'sine');
  playTone(ctx, 293.66, 0.15, 0.22, 0.06, 'sine');
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function resolveLocalAudioUrl(lang: 'ar' | 'en', cocoKey: string): string {
  const base = new URL(import.meta.env.BASE_URL, window.location.href);
  return new URL(`audio/${lang}/${encodeURIComponent(cocoKey)}.mp3`, base).href;
}

function findCocoKey(lang: 'ar' | 'en', text: string, explicitKey?: string): string | null {
  if (explicitKey && explicitKey in cocoDictionary) {
    return explicitKey;
  }
  const normalized = text.trim().toLowerCase();
  if (!normalized) return null;
  return (lang === 'ar' ? arTextToCocoKey.get(normalized) : enTextToCocoKey.get(normalized)) ?? null;
}

function playAudioUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const audio = getSharedAudioElement();
    if (!audio) {
      resolve(false);
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      audio.onended = null;
      audio.onerror = null;
    };

    const finish = (played: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(played);
    };

    const timeoutId = window.setTimeout(() => {
      try {
        audio.pause();
      } catch {
        // ignore
      }
      finish(true);
    }, AUDIO_PLAY_TIMEOUT_MS);

    try {
      audio.pause();
      audio.currentTime = 0;
      audio.src = url;
      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => finish(false));
      }
    } catch {
      finish(false);
    }
  });
}

async function playAudioBlobWithFallback(blob: Blob): Promise<boolean> {
  // Primary: HTML5 Audio with object URL
  const objectUrl = URL.createObjectURL(blob);
  try {
    const played = await playAudioUrl(objectUrl);
    if (played) return true;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  // Secondary: Web Audio decodeAudioData (reliable inside strict WebViews)
  const ctx = getAudioContext();
  if (!ctx) return false;

  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    await new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      const safety = window.setTimeout(resolve, AUDIO_PLAY_TIMEOUT_MS);
      source.onended = () => {
        window.clearTimeout(safety);
        resolve();
      };
      source.start(0);
    });
    return true;
  } catch {
    return false;
  }
}

async function playBundledMp3(lang: 'ar' | 'en', cocoKey: string): Promise<boolean> {
  const url = resolveLocalAudioUrl(lang, cocoKey);
  const playedDirectly = await playAudioUrl(url);
  if (playedDirectly) return true;

  // WebView fallback: fetch local asset bytes and decode with Web Audio API
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const blob = await res.blob();
    if (!blob.size) return false;
    return await playAudioBlobWithFallback(blob);
  } catch {
    return false;
  }
}

function pickWebVoice(lang: 'ar-SA' | 'en-US'): SpeechSynthesisVoice | undefined {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return undefined;

  const exact = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
  if (exact) return exact;

  const prefix = lang.split('-')[0]!.toLowerCase();
  return voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
}

function speakWithWebSpeech(text: string, lang: 'ar-SA' | 'en-US', rate: number): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(safetyTimer);
      resolve();
    };

    const safetyTimer = window.setTimeout(finish, 6000);

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = rate;
      utterance.pitch = 1.0;

      const voice = pickWebVoice(lang);
      if (voice) {
        utterance.voice = voice;
      }

      utterance.onend = finish;
      utterance.onerror = finish;
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
    }
  });
}

async function speakWithDeviceTts(text: string, lang: 'ar' | 'en', rate = 0.85): Promise<void> {
  const cleaned = text.trim();
  if (!cleaned) return;
  const bcp47 = lang === 'ar' ? 'ar-SA' : 'en-US';

  if (Capacitor.isNativePlatform()) {
    try {
      await TextToSpeech.speak({
        text: cleaned,
        lang: bcp47,
        rate,
        pitch: 1.0,
        volume: 1.0,
        category: 'ambient',
      });
      return;
    } catch {
      // Fall through to Web Speech API
    }
  }

  await speakWithWebSpeech(cleaned, bcp47, rate);
}

export interface SpeechSequenceOptions {
  cocoKey?: string;
  settings: AppSettings;
  apiKey: string;
  onUsageUpdate: (stats: UsageStats) => void;
  onActiveLangChange: (lang: ActiveSpeechLang) => void;
}

/**
 * Plays a single word using strict neural-first priority:
 *   1. Bundled offline MP3 (`./audio/<lang>/<key>.mp3`) for all 79 COCO words (0 API calls).
 *   2. Local IndexedDB audio-only cache keyed by `lang:word` (0 API calls).
 *   3. Cloud Neural TTS (`gemini-2.5-flash-preview-tts`) if online, Hybrid mode, saved key,
 *      and under daily limit -> converts PCM to WAV Blob -> caches in IndexedDB -> plays.
 *   4. Device TTS fallback (`@capacitor-community/text-to-speech` / `window.speechSynthesis`).
 */
async function playWordAudio(
  text: string,
  lang: 'ar' | 'en',
  opts: SpeechSequenceOptions,
): Promise<void> {
  const cleaned = text.trim();
  if (!cleaned) return;

  // Priority 1: Bundled local neural MP3
  const cocoKey = findCocoKey(lang, cleaned, opts.cocoKey);
  if (cocoKey) {
    const playedBundled = await playBundledMp3(lang, cocoKey);
    if (playedBundled) return;
  }

  // Priority 2: Local IndexedDB audio-only cache
  const cachedBlob = await getCachedWordAudio(lang, cleaned);
  if (cachedBlob) {
    const playedCached = await playAudioBlobWithFallback(cachedBlob);
    if (playedCached) return;
  }

  // Priority 3: Gemini Cloud Neural TTS (cached for future offline playback)
  // On HTTP 404 or any error, fail silently and immediately fall back to offline device TTS.
  const trimmedKey = opts.apiKey.trim();
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  if (!cloudTtsUnavailable && opts.settings.mode === 'hybrid' && trimmedKey && isOnline) {
    const usageBefore = getTodayUsage();
    if (usageBefore.cloudCalls < opts.settings.dailyLimit) {
      const usageAfter = incrementCloudCalls();
      opts.onUsageUpdate(usageAfter);

      try {
        const ttsResult = await synthesizeWithGeminiTts(cleaned, lang, trimmedKey);
        if (ttsResult.ok) {
          await setCachedWordAudio(lang, cleaned, ttsResult.blob);
          const playedCloud = await playAudioBlobWithFallback(ttsResult.blob);
          if (playedCloud) return;
        } else if (ttsResult.status === 404) {
          cloudTtsUnavailable = true;
        }
      } catch {
        // Silent fallback to offline device TTS
      }
    }
  }

  // Priority 4: Offline device TTS fallback
  await speakWithDeviceTts(cleaned, lang, 0.85);
}

/**
 * Maintains the exact bilingual playback sequence:
 * - `ar-en` (default): play Arabic -> await completion -> wait 2500ms -> play English -> await completion.
 * - `ar`: play Arabic only.
 * - `en`: play English only.
 */
export async function speakBilingualSequence(
  word: DetectedWord,
  opts: SpeechSequenceOptions,
): Promise<void> {
  const { languageMode } = opts.settings;

  try {
    if (languageMode === 'ar') {
      if (word.ar) {
        opts.onActiveLangChange('ar');
        await playWordAudio(word.ar, 'ar', opts);
      }
      return;
    }

    if (languageMode === 'en') {
      if (word.en) {
        opts.onActiveLangChange('en');
        await playWordAudio(word.en, 'en', opts);
      }
      return;
    }

    // Default: Arabic -> 2500ms delay -> English
    if (word.ar) {
      opts.onActiveLangChange('ar');
      await playWordAudio(word.ar, 'ar', opts);
    }

    if (word.ar && word.en) {
      opts.onActiveLangChange(null);
      await delay(BILINGUAL_PAUSE_MS);
    }

    if (word.en) {
      opts.onActiveLangChange('en');
      await playWordAudio(word.en, 'en', opts);
    }
  } finally {
    opts.onActiveLangChange(null);
  }
}
