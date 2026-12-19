export const CROP_RATIO = 0.75;
export const CANVAS_SIZE = 448;
export const MIN_BRIGHTNESS = 20;
export const SHARP_GRID_SIZE = 8;
export const MIN_BLOCK_SHARPNESS = 18;
export const MIN_SHARP_BLOCKS = 2;
export const DEDUP_MIN_SIMILARITY = 0.85;
export const AUTO_SCAN_SCENE_CHANGE_SIMILARITY = 0.8;
export const JPEG_QUALITY = 0.65;

let reusableCanvas: HTMLCanvasElement | null = null;
let reusableCtx: CanvasRenderingContext2D | null = null;

// Tiny reusable RAM-only canvases for the 250ms auto-hold steadiness & scene-change loop
let motionCanvas: HTMLCanvasElement | null = null;
let motionCtx: CanvasRenderingContext2D | null = null;
let sceneHashCanvas: HTMLCanvasElement | null = null;
let sceneHashCtx: CanvasRenderingContext2D | null = null;

// Reusable grayscale buffer (448 * 448) to keep GC & RAM overhead minimal
const grayscaleBuffer = new Float32Array(CANVAS_SIZE * CANVAS_SIZE);

export function getOffscreenCanvas(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  if (!reusableCanvas) {
    reusableCanvas = document.createElement('canvas');
    reusableCanvas.width = CANVAS_SIZE;
    reusableCanvas.height = CANVAS_SIZE;
    reusableCtx = reusableCanvas.getContext('2d', {
      willReadFrequently: true,
      alpha: false,
    });
  }
  if (!reusableCtx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  return { canvas: reusableCanvas, ctx: reusableCtx };
}

function getMotionCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!motionCanvas) {
    motionCanvas = document.createElement('canvas');
    motionCanvas.width = 8;
    motionCanvas.height = 8;
    motionCtx = motionCanvas.getContext('2d', {
      willReadFrequently: true,
      alpha: false,
    });
  }
  if (!motionCtx) {
    throw new Error('Could not acquire motion canvas context');
  }
  return { canvas: motionCanvas, ctx: motionCtx };
}

function getSceneHashCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!sceneHashCanvas) {
    sceneHashCanvas = document.createElement('canvas');
    sceneHashCanvas.width = 9;
    sceneHashCanvas.height = 8;
    sceneHashCtx = sceneHashCanvas.getContext('2d', {
      willReadFrequently: true,
      alpha: false,
    });
  }
  if (!sceneHashCtx) {
    throw new Error('Could not acquire scene hash canvas context');
  }
  return { canvas: sceneHashCanvas, ctx: sceneHashCtx };
}

function getCenterCropRect(video: HTMLVideoElement): {
  sx: number;
  sy: number;
  cropSize: number;
} {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) {
    throw new Error('Video frame not ready');
  }
  const cropSize = Math.max(1, Math.round(Math.min(vw, vh) * CROP_RATIO));
  const sx = Math.round((vw - cropSize) / 2);
  const sy = Math.round((vh - cropSize) / 2);
  return { sx, sy, cropSize };
}

/**
 * Captures the centered 75% square crop of the video frame onto the 448x448 offscreen RAM canvas.
 * Frames NEVER leave RAM or touch disk/IndexedDB/gallery.
 */
export function captureCenterCrop(video: HTMLVideoElement): {
  canvas: HTMLCanvasElement;
  imageData: ImageData;
} {
  const { sx, sy, cropSize } = getCenterCropRect(video);
  const { canvas, ctx } = getOffscreenCanvas();
  ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
  const imageData = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE);
  return { canvas, imageData };
}

export interface MotionSample {
  grid: Float32Array;
  avgBrightness: number;
}

/**
 * Lightweight 8x8 grayscale sample of the centered 75% crop (RAM-only, for 250ms steadiness loop).
 */
export function sampleMotionGrid(video: HTMLVideoElement): MotionSample {
  const { sx, sy, cropSize } = getCenterCropRect(video);
  const { ctx } = getMotionCanvas();
  ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, 8, 8);
  const { data } = ctx.getImageData(0, 0, 8, 8);
  const grid = new Float32Array(64);
  let sum = 0;
  for (let p = 0, i = 0; p < 64; p += 1, i += 4) {
    const luma = 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
    grid[p] = luma;
    sum += luma;
  }
  return { grid, avgBrightness: sum / 64 };
}

export function computeGridMeanAbsDiff(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 255;
  let total = 0;
  for (let i = 0; i < len; i += 1) {
    total += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return total / len;
}

/**
 * Lightweight 9x8 -> 64-bit dHash directly from the live centered 75% crop (RAM-only).
 * Used by the Table-Idle Guard so stationary scenes match consistently (~100% similarity).
 */
export function sampleLiveSceneHash(video: HTMLVideoElement): bigint {
  const { sx, sy, cropSize } = getCenterCropRect(video);
  const { ctx } = getSceneHashCanvas();
  ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);

  const luma = new Float32Array(72);
  for (let p = 0, i = 0; p < 72; p += 1, i += 4) {
    luma[p] = 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
  }

  let hash = 0n;
  let bit = 0n;
  for (let y = 0; y < 8; y += 1) {
    const row = y * 9;
    for (let x = 0; x < 8; x += 1) {
      if ((luma[row + x] ?? 0) > (luma[row + x + 1] ?? 0)) {
        hash |= 1n << bit;
      }
      bit += 1n;
    }
  }
  return hash;
}

export interface QualityMetrics {
  brightness: number;
  sharpness: number;
  maxBlockSharpness: number;
  sharpBlocks: number;
  ok: boolean;
  reason?: 'too_dark' | 'too_blurry';
}

/**
 * Stage 1 Quality Gate:
 * - Rejects if average brightness (BT.601 luma) < 20.
 * - Divides the 448x448 crop into an 8x8 grid (64 blocks of 56x56px) and computes
 *   per-block Laplacian variance. Accepts if at least 2 blocks have variance >= 18,
 *   avoiding false rejects for thin objects (e.g. pencils) on smooth walls/floors.
 */
export function evaluateFrameQuality(imageData: ImageData): QualityMetrics {
  const data = imageData.data;
  const totalPixels = CANVAS_SIZE * CANVAS_SIZE;
  let lumaSum = 0;

  for (let i = 0, p = 0; p < totalPixels; i += 4, p += 1) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    grayscaleBuffer[p] = luma;
    lumaSum += luma;
  }

  const brightness = lumaSum / totalPixels;

  const blockCount = SHARP_GRID_SIZE * SHARP_GRID_SIZE;
  const blockSize = CANVAS_SIZE / SHARP_GRID_SIZE; // 56px
  const blockLapSum = new Float64Array(blockCount);
  const blockLapSqSum = new Float64Array(blockCount);
  const blockPixelCount = new Uint32Array(blockCount);

  const w = CANVAS_SIZE;
  const h = CANVAS_SIZE;

  for (let y = 1; y < h - 1; y += 1) {
    const row = y * w;
    const by = Math.floor(y / blockSize) * SHARP_GRID_SIZE;
    for (let x = 1; x < w - 1; x += 1) {
      const idx = row + x;
      const center = grayscaleBuffer[idx] ?? 0;
      const up = grayscaleBuffer[idx - w] ?? 0;
      const down = grayscaleBuffer[idx + w] ?? 0;
      const left = grayscaleBuffer[idx - 1] ?? 0;
      const right = grayscaleBuffer[idx + 1] ?? 0;
      const lap = up + down + left + right - 4 * center;

      const bIdx = by + Math.floor(x / blockSize);
      blockLapSum[bIdx] = (blockLapSum[bIdx] ?? 0) + lap;
      blockLapSqSum[bIdx] = (blockLapSqSum[bIdx] ?? 0) + lap * lap;
      blockPixelCount[bIdx] = (blockPixelCount[bIdx] ?? 0) + 1;
    }
  }

  const variances: number[] = [];
  let sharpBlocks = 0;

  for (let b = 0; b < blockCount; b += 1) {
    const count = blockPixelCount[b] ?? 0;
    if (count === 0) {
      variances.push(0);
      continue;
    }
    const mean = (blockLapSum[b] ?? 0) / count;
    const variance = Math.max(0, (blockLapSqSum[b] ?? 0) / count - mean * mean);
    variances.push(variance);
    if (variance >= MIN_BLOCK_SHARPNESS) {
      sharpBlocks += 1;
    }
  }

  variances.sort((a, b) => a - b);
  const p95Index = Math.min(variances.length - 1, Math.floor(0.95 * (variances.length - 1)));
  const sharpness = variances[p95Index] ?? 0;
  const maxBlockSharpness = variances[variances.length - 1] ?? 0;

  if (brightness < MIN_BRIGHTNESS) {
    return { brightness, sharpness, maxBlockSharpness, sharpBlocks, ok: false, reason: 'too_dark' };
  }
  if (sharpBlocks < MIN_SHARP_BLOCKS) {
    return { brightness, sharpness, maxBlockSharpness, sharpBlocks, ok: false, reason: 'too_blurry' };
  }
  return { brightness, sharpness, maxBlockSharpness, sharpBlocks, ok: true };
}

/**
 * Computes a 64-bit grayscale perceptual dHash (9x8 area-averaged grid) strictly in RAM.
 * Reuses `grayscaleBuffer` populated by `evaluateFrameQuality` when called right after Stage 1.
 */
export function computeDHash(imageData?: ImageData): bigint {
  if (imageData) {
    const data = imageData.data;
    const totalPixels = CANVAS_SIZE * CANVAS_SIZE;
    for (let i = 0, p = 0; p < totalPixels; i += 4, p += 1) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      grayscaleBuffer[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  const gridCols = 9;
  const gridRows = 8;
  const cellW = CANVAS_SIZE / gridCols;
  const cellH = CANVAS_SIZE / gridRows;
  const grid = new Float32Array(gridCols * gridRows);

  for (let gy = 0; gy < gridRows; gy += 1) {
    const y0 = Math.floor(gy * cellH);
    const y1 = Math.min(CANVAS_SIZE, Math.floor((gy + 1) * cellH));
    for (let gx = 0; gx < gridCols; gx += 1) {
      const x0 = Math.floor(gx * cellW);
      const x1 = Math.min(CANVAS_SIZE, Math.floor((gx + 1) * cellW));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        const row = y * CANVAS_SIZE;
        for (let x = x0; x < x1; x += 1) {
          sum += grayscaleBuffer[row + x] ?? 0;
          count += 1;
        }
      }
      grid[gy * gridCols + gx] = count > 0 ? sum / count : 0;
    }
  }

  let hash = 0n;
  let bit = 0n;
  for (let y = 0; y < gridRows; y += 1) {
    const row = y * gridCols;
    for (let x = 0; x < 8; x += 1) {
      const left = grid[row + x] ?? 0;
      const right = grid[row + x + 1] ?? 0;
      if (left > right) {
        hash |= 1n << bit;
      }
      bit += 1n;
    }
  }
  return hash;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let diff = (a ^ b) & 0xffffffffffffffffn;
  let dist = 0;
  while (diff !== 0n) {
    diff &= diff - 1n;
    dist += 1;
  }
  return dist;
}

export function computeHashSimilarity(a: bigint, b: bigint): number {
  return (64 - hammingDistance64(a, b)) / 64;
}

/**
 * Compresses the 448x448 center-cropped canvas to JPEG (quality 0.65).
 * Re-encoding from raw canvas pixels automatically strips all EXIF metadata.
 */
export function canvasToExifFreeJpegBase64(
  canvas: HTMLCanvasElement,
  quality = JPEG_QUALITY,
): string {
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}
