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
 * Executes the exact 5-stage privacy-first, API-efficiency pipeline:
 *   Stage 1: Quality Gate (Local RAM — 75% center crop -> 384x384, brightness >= 20 & 8x8 block sharpness)
 *   Stage 2: Face Privacy Gate (Local RAM — BlazeFace short-range, abort if any face)
 *   Stage 3: Local Object Recognition (0 cost — EfficientDet-Lite2, ignore person, conf >= 0.55)
 *   Stage 4: Frame Deduplication (0 cost — 64-bit dHash, similarity >= 85% -> replay cached result)
 *   Stage 5: Ultra-Lean Gemini Fallback (online + key + Hybrid mode + under daily limit)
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

  // Ensure local WASM + TFLite models are ready before Stages 2 & 3
  await ensureVisionModelsLoaded();

  // -------------------------------------------------------------------------
  // STAGE 2: Face Privacy Gate (Local RAM)
  // Fail-closed: if a face is detected, abort immediately before Stage 3/4/5.
  // -------------------------------------------------------------------------
  const faceCount = detectFacesInCanvas(canvas);
  if (faceCount > 0) {
    return {
      status: 'rejected_privacy',
      faceCount,
      debugStatus: `Stage 2 Privacy: Face blocked (${faceCount})`,
    };
  }

  // -------------------------------------------------------------------------
  // STAGE 3: Local Object Recognition (0 API Calls)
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

  // -------------------------------------------------------------------------
  // STAGE 4: Frame Deduplication (0 API Calls)
  // Reuses grayscaleBuffer already populated in Stage 1 to compute 8x8 dHash.
  // -------------------------------------------------------------------------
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

  // -------------------------------------------------------------------------
  // STAGE 5: Ultra-Lean Gemini Fallback
  // -------------------------------------------------------------------------
  if (settings.mode === 'offline') {
    return {
      status: 'no_match',
      reason: 'offline',
      debugStatus: 'Offline: Offline Mode selected',
    };
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return {
      status: 'no_match',
      reason: 'no_key',
      debugStatus: 'Offline: No API Key',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      status: 'no_match',
      reason: 'offline',
      debugStatus: 'Offline: No Internet',
    };
  }

  const usageBefore = getTodayUsage();
  if (usageBefore.cloudCalls >= settings.dailyLimit) {
    return {
      status: 'no_match',
      reason: 'limit_reached',
      debugStatus: `Limit Reached: ${usageBefore.cloudCalls} / ${settings.dailyLimit}`,
    };
  }

  // Compress 384x384 center crop to JPEG quality 0.60 (automatically strips all EXIF metadata)
  const jpegBase64 = canvasToExifFreeJpegBase64(canvas, JPEG_QUALITY);

  // Increment daily counter strictly when dispatching the request to prevent cap overruns
  const usageAfter = incrementCloudCalls();
  onUsageUpdate(usageAfter);

  const geminiRes = await identifyWithGemini(jpegBase64, trimmedKey);

  if (!geminiRes.ok) {
    const statusLabel = geminiRes.status ? `HTTP ${geminiRes.status}` : 'Network';
    return {
      status: 'no_match',
      reason: geminiRes.kind,
      detail: statusLabel,
      debugStatus: `Gemini Error: ${statusLabel}`,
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
