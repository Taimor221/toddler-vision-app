import { FaceDetector, FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';
import type { ModelLoadState } from '../types';
import { CANVAS_SIZE } from './imageUtils';

export const OBJECT_MIN_CONFIDENCE = 0.65;
const FACE_MIN_CONFIDENCE = 0.45;
const CENTER_MAX_DISTANCE_NORM = 0.35;

let faceDetector: FaceDetector | null = null;
let objectDetector: ObjectDetector | null = null;
let initPromise: Promise<void> | null = null;

let currentState: ModelLoadState = {
  status: 'idle',
  faceReady: false,
  objectReady: false,
  delegate: null,
};

const listeners = new Set<(state: ModelLoadState) => void>();

function notifyListeners(): void {
  const snapshot = { ...currentState };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function subscribeModelState(listener: (state: ModelLoadState) => void): () => void {
  listeners.add(listener);
  listener({ ...currentState });
  return () => {
    listeners.delete(listener);
  };
}

function resolvePublicAsset(relativePath: string): string {
  const base = new URL(import.meta.env.BASE_URL, window.location.href);
  return new URL(relativePath.replace(/^\/+/, ''), base).href;
}

async function createDetectorsWithDelegate(delegate: 'GPU' | 'CPU'): Promise<void> {
  const wasmUrl = resolvePublicAsset('wasm');
  const vision = await FilesetResolver.forVisionTasks(wasmUrl);

  const faceModelUrl = resolvePublicAsset('models/blaze_face_short_range.tflite');
  const objectModelUrl = resolvePublicAsset('models/efficientdet_lite2.tflite');

  const face = await FaceDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: faceModelUrl,
      delegate,
    },
    runningMode: 'IMAGE',
    minDetectionConfidence: FACE_MIN_CONFIDENCE,
  });

  currentState = {
    ...currentState,
    faceReady: true,
    delegate,
  };
  notifyListeners();

  try {
    const obj = await ObjectDetector.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: objectModelUrl,
        delegate,
      },
      runningMode: 'IMAGE',
      scoreThreshold: OBJECT_MIN_CONFIDENCE,
      maxResults: 10,
    });

    faceDetector = face;
    objectDetector = obj;
    currentState = {
      status: 'ready',
      faceReady: true,
      objectReady: true,
      delegate,
    };
    notifyListeners();
  } catch (err) {
    face.close();
    currentState = {
      ...currentState,
      faceReady: false,
      objectReady: false,
    };
    throw err;
  }
}

export function ensureVisionModelsLoaded(): Promise<void> {
  if (faceDetector && objectDetector) {
    return Promise.resolve();
  }
  if (initPromise) {
    return initPromise;
  }

  currentState = {
    status: 'loading',
    faceReady: false,
    objectReady: false,
    delegate: null,
  };
  notifyListeners();

  initPromise = (async () => {
    try {
      await createDetectorsWithDelegate('GPU');
    } catch {
      try {
        await createDetectorsWithDelegate('CPU');
      } catch (cpuErr) {
        const message = cpuErr instanceof Error ? cpuErr.message : 'Local model init failed';
        currentState = {
          status: 'error',
          faceReady: false,
          objectReady: false,
          delegate: null,
          error: message,
        };
        notifyListeners();
        initPromise = null;
        throw cpuErr;
      }
    }
  })();

  return initPromise;
}

/**
 * Stage 2: Local face privacy gate on the 320x320 offscreen RAM canvas.
 * Returns number of faces detected. Any value > 0 must abort immediately.
 */
export function detectFacesInCanvas(canvas: HTMLCanvasElement): number {
  if (!faceDetector) {
    throw new Error('FaceDetector not initialized');
  }
  const result = faceDetector.detect(canvas);
  return result.detections.length;
}

export interface LocalObjectCandidate {
  label: string;
  score: number;
  distanceFromCenter: number;
}

/**
 * Stage 3: Local COCO object detection on the 320x320 offscreen RAM canvas.
 * Ignores `person`, enforces confidence >= 0.65, and prefers centered objects.
 */
export function detectCenterObject(
  canvas: HTMLCanvasElement,
  validLabels: ReadonlySet<string>,
): LocalObjectCandidate | null {
  if (!objectDetector) {
    throw new Error('ObjectDetector not initialized');
  }

  const result = objectDetector.detect(canvas);
  let best: LocalObjectCandidate | null = null;
  let bestWeightedScore = -1;

  for (const detection of result.detections) {
    const category = detection.categories[0];
    if (!category) continue;

    const label = category.categoryName.trim().toLowerCase();
    if (!label || label === 'person') continue;

    const score = category.score;
    if (score < OBJECT_MIN_CONFIDENCE) continue;
    if (!validLabels.has(label)) continue;

    const bbox = detection.boundingBox;
    if (!bbox) continue;

    const x0 = bbox.originX / CANVAS_SIZE;
    const y0 = bbox.originY / CANVAS_SIZE;
    const x1 = (bbox.originX + bbox.width) / CANVAS_SIZE;
    const y1 = (bbox.originY + bbox.height) / CANVAS_SIZE;

    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const dist = Math.hypot(cx - 0.5, cy - 0.5);

    const containsCenter =
      x0 <= 0.55 && x1 >= 0.45 && y0 <= 0.55 && y1 >= 0.45;
    if (!containsCenter && dist > CENTER_MAX_DISTANCE_NORM) {
      continue;
    }

    const weightedScore = score * (1 - 0.3 * Math.min(dist, 0.5));
    if (weightedScore > bestWeightedScore) {
      bestWeightedScore = weightedScore;
      best = { label, score, distanceFromCenter: dist };
    }
  }

  return best;
}
