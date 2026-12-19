import cocoDictionaryRaw from '../data/cocoBilingual.json';
import type { AppSettings, DetectedWord, PipelineOutcome, UsageStats } from '../types';
import { identifyWithGemini } from './gemini';
import {
  DEDUP_MIN_SIMILARITY,
  JPEG_QUALITY,
  canvasToExifFreeJpegBase64,
  captureCenterCrop,
  computeDHash,
  computeHashSimilarity,
  evaluateFrameQuality,
} from './imageUtils';
import {
  getTodayUsage,
  incrementCacheHits,
  incrementCloudCalls,
  incrementLocalModelHits,
} from './storage';
import { detectCenterObject, detectFacesInCanvas, ensureVisionModelsLoaded } from './vision';

const cocoDictionary = cocoDictionaryRaw as Record<string, DetectedWord>;
const cocoLabelSet = new Set<string>(Object.keys(cocoDictionary));

// Last cloud-sent frame cache stored strictly in RAM (never written to disk or IndexedDB)
interface RamFrameCache {
  hash: bigint;
  word: DetectedWord | null;
}

let lastCloudFrameCache: RamFrameCache | null = null;

export function clearRamFrameCache(): void {
  lastCloudFrameCache = null;
}

export interface PipelineContext {
  video: HTMLVideoElement;
  settings: AppSettings;
  apiKey: string;
  onUsageUpdate: (stats: UsageStats) => void;
}

/**
 * Cloud-First Smart Pipeline (keeps strict privacy & API efficiency guards):
 *   Stage 1: Quality Gate (Local RAM — 75% center crop -> 448x448, brightness >= 20 & 8x8 block sharpness)
 *   Stage 2: Face Privacy Gate (Local RAM — BlazeFace short-range, abort if any face)
 *   When Hybrid Mode + API key saved + online + under daily limit:
 *     -> Stage 4 (Frame Deduplication `dHash` >= 85% -> replay cached result, 0 API calls)
 *     -> Skip Stage 3 so local COCO misclassifications never hijack the result
 *     -> Stage 5 (Gemini 2.5 Flash smart toddler prompt)
 *   Otherwise (offline / no key / 100% Offline Only / daily limit reached):
 *     -> Stage 3 (Local MediaPipe 79-word offline detector, ignore person, conf >= 0.55)
 */
export async function runRecognitionPipeline(ctx: PipelineContext): Promise<PipelineOutcome> {
  const { video, settings, apiKey, onUsageUpdate } = ctx;

  // -------------------------------------------------------------------------
  // STAGE 1: Quality Gate (Local RAM)
  // -------------------------------------------------------------------------
  const { canvas, imageData } = captureCenterCrop(video);
  const quality = evaluateFrameQuality(imageData);

  if (!quality.ok && quality.reason) {
    const debugStatus =
      quality.reason === 'too_dark'
        ? `Rejected: Too dark (b=${Math.round(quality.brightness)})`
        : `Rejected: Blurry (blocks=${quality.sharpBlocks}, max=${Math.round(quality.maxBlockSharpness)})`;
    return {
      status: 'rejected_quality',
      reason: quality.reason,
      brightness: quality.brightness,
      sharpness: quality.sharpness,
      sharpBlocks: quality.sharpBlocks,
      debugStatus,
    };
  }

  // Ensure local WASM + TFLite models are ready before Stage 2 (fail-closed)
  await ensureVisionModelsLoaded();

  // -------------------------------------------------------------------------
  // STAGE 2: Face Privacy Gate (Local RAM)
  // Fail-closed: if any face is detected, abort immediately before Stage 3/4/5.
  // -------------------------------------------------------------------------
  const faceCount = detectFacesInCanvas(canvas);
  if (faceCount > 0) {
    return {
      status: 'rejected_privacy',
      faceCount,
      debugStatus: `Stage 2 Privacy: Face blocked (${faceCount})`,
    };
  }

  // Evaluate whether Cloud-First Smart Mode can run
  const trimmedKey = apiKey.trim();
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  const usageBefore = getTodayUsage();
  const canUseCloud =
    settings.mode === 'hybrid' &&
    Boolean(trimmedKey) &&
    isOnline &&
    usageBefore.cloudCalls < settings.dailyLimit;

  // -------------------------------------------------------------------------
  // CLOUD-FIRST SMART PATH: Stage 4 (dHash Dedup) -> Stage 5 (Gemini 2.5 Flash)
  // Skips Stage 3 so local COCO labels never override drawings/school bags/shapes.
  // -------------------------------------------------------------------------
  if (canUseCloud) {
    const frameHash = computeDHash();
    if (lastCloudFrameCache !== null) {
      const similarity = computeHashSimilarity(frameHash, lastCloudFrameCache.hash);
      if (similarity >= DEDUP_MIN_SIMILARITY) {
        const updated = incrementCacheHits();
        onUsageUpdate(updated);
        if (lastCloudFrameCache.word) {
          const name = lastCloudFrameCache.word.en || lastCloudFrameCache.word.ar;
          return {
            status: 'recognized',
            stage: 4,
            word: lastCloudFrameCache.word,
            debugStatus: `Stage 4 Cache: ${name} (${Math.round(similarity * 100)}%)`,
          };
        }
        return {
          status: 'no_match',
          reason: 'cache_unclear',
          debugStatus: `Stage 4 Cache: Unclear (${Math.round(similarity * 100)}%)`,
        };
      }
    }

    // Compress 448x448 center crop to JPEG quality 0.65 (automatically strips all EXIF metadata)
    const jpegBase64 = canvasToExifFreeJpegBase64(canvas, JPEG_QUALITY);

    // Increment daily counter strictly when dispatching the request to prevent cap overruns
    const usageAfter = incrementCloudCalls();
    onUsageUpdate(usageAfter);

    const geminiRes = await identifyWithGemini(jpegBase64, trimmedKey);

    if (!geminiRes.ok) {
      // Automatic fallback to Stage 3 local MediaPipe ObjectDetector so the child never gets stuck on `?`
      const fallbackMatch = detectCenterObject(canvas, cocoLabelSet);
      if (fallbackMatch) {
        const entry = cocoDictionary[fallbackMatch.label];
        if (entry) {
          const updated = incrementLocalModelHits();
          onUsageUpdate(updated);
          return {
            status: 'recognized',
            stage: 3,
            word: entry,
            label: fallbackMatch.label,
            score: fallbackMatch.score,
            debugStatus: `Stage 3 Fallback (${geminiRes.message}) -> ${fallbackMatch.label}`,
          };
        }
      }
      return {
        status: 'no_match',
        reason: geminiRes.kind,
        detail: geminiRes.message,
        debugStatus: `Gemini Error: ${geminiRes.message}`,
      };
    }

    // Cache only the 64-bit hash + text result in RAM (never the image)
    lastCloudFrameCache = {
      hash: frameHash,
      word: geminiRes.word,
    };

    if (!geminiRes.word) {
      return {
        status: 'no_match',
        reason: 'unclear',
        debugStatus: 'Stage 5 Gemini: Unclear object',
      };
    }

    const name = geminiRes.word.en || geminiRes.word.ar;
    return {
      status: 'recognized',
      stage: 5,
      word: geminiRes.word,
      debugStatus: `Stage 5 Gemini: ${name}`,
    };
  }

  // -------------------------------------------------------------------------
  // OFFLINE FALLBACK PATH: Stage 3 (Local MediaPipe 79-word ObjectDetector)
  // Used automatically when offline, no key, Offline Mode, or daily limit reached.
  // -------------------------------------------------------------------------
  const localMatch = detectCenterObject(canvas, cocoLabelSet);
  if (localMatch) {
    const entry = cocoDictionary[localMatch.label];
    if (entry) {
      const updated = incrementLocalModelHits();
      onUsageUpdate(updated);
      return {
        status: 'recognized',
        stage: 3,
        word: entry,
        label: localMatch.label,
        score: localMatch.score,
        debugStatus: `Stage 3 Local: ${localMatch.label} (${Math.round(localMatch.score * 100)}%)`,
      };
    }
  }

  if (settings.mode === 'offline') {
    return {
      status: 'no_match',
      reason: 'offline',
      debugStatus: 'Offline: Offline Mode selected',
    };
  }

  if (!trimmedKey) {
    return {
      status: 'no_match',
      reason: 'no_key',
      debugStatus: 'Offline: No API Key',
    };
  }

  if (!isOnline) {
    return {
      status: 'no_match',
      reason: 'offline',
      debugStatus: 'Offline: No Internet',
    };
  }

  return {
    status: 'no_match',
    reason: 'limit_reached',
    debugStatus: `Limit Reached: ${usageBefore.cloudCalls} / ${settings.dailyLimit}`,
  };
}
