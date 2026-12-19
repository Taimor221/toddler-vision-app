export const CROP_RATIO = 0.4;
export const CANVAS_SIZE = 320;
export const MIN_BRIGHTNESS = 25;
export const MIN_SHARPNESS = 28;
export const DEDUP_MIN_SIMILARITY = 0.85;
export const JPEG_QUALITY = 0.6;

let reusableCanvas: HTMLCanvasElement | null = null;
let reusableCtx: CanvasRenderingContext2D | null = null;
// Reusable grayscale buffer (320 * 320) to keep GC & RAM overhead minimal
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

/**
 * Captures the centered 40% square crop of the video frame onto the 320x320 offscreen RAM canvas.
 * Frames NEVER leave RAM or touch disk/IndexedDB/gallery.
 */
export function captureCenterCrop(video: HTMLVideoElement): {
  canvas: HTMLCanvasElement;
  imageData: ImageData;
} {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) {
    throw new Error('Video frame not ready');
  }

  const cropSize = Math.max(1, Math.round(Math.min(vw, vh) * CROP_RATIO));
  const sx = Math.round((vw - cropSize) / 2);
  const sy = Math.round((vh - cropSize) / 2);

  const { canvas, ctx } = getOffscreenCanvas();
  ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
  const imageData = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE);
  return { canvas, imageData };
}

export interface QualityMetrics {
  brightness: number;
  sharpness: number;
  ok: boolean;
  reason?: 'too_dark' | 'too_blurry';
}

/**
 * Stage 1 Quality Gate: computes average brightness (BT.601 luma) and Laplacian variance sharpness.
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

  // Discrete 4-neighbor Laplacian variance across interior pixels
  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;
  const w = CANVAS_SIZE;
  const h = CANVAS_SIZE;

  for (let y = 1; y < h - 1; y += 1) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += 1) {
      const idx = row + x;
      const center = grayscaleBuffer[idx] ?? 0;
      const up = grayscaleBuffer[idx - w] ?? 0;
      const down = grayscaleBuffer[idx + w] ?? 0;
      const left = grayscaleBuffer[idx - 1] ?? 0;
      const right = grayscaleBuffer[idx + 1] ?? 0;
      const lap = up + down + left + right - 4 * center;
      lapSum += lap;
      lapSqSum += lap * lap;
      count += 1;
    }
  }

  const mean = lapSum / count;
  const sharpness = Math.max(0, lapSqSum / count - mean * mean);

  if (brightness < MIN_BRIGHTNESS) {
    return { brightness, sharpness, ok: false, reason: 'too_dark' };
  }
  if (sharpness < MIN_SHARPNESS) {
    return { brightness, sharpness, ok: false, reason: 'too_blurry' };
  }
  return { brightness, sharpness, ok: true };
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
 * Compresses the 320x320 center-cropped canvas to JPEG (quality 0.60).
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
