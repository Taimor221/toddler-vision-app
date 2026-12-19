import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MODELS_DIR = path.join(PUBLIC_DIR, 'models');
const WASM_DIR = path.join(PUBLIC_DIR, 'wasm');
const FONTS_DIR = path.join(PUBLIC_DIR, 'fonts');

const FORCE = process.argv.includes('--force');

const DOWNLOADS = [
  {
    name: 'blaze_face_short_range.tflite',
    dest: path.join(MODELS_DIR, 'blaze_face_short_range.tflite'),
    minBytes: 100_000,
    validate: (buf) => buf.subarray(4, 8).toString('ascii') === 'TFL3',
    urls: [
      'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
      'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite',
    ],
  },
  {
    name: 'efficientdet_lite2.tflite',
    dest: path.join(MODELS_DIR, 'efficientdet_lite2.tflite'),
    minBytes: 1_000_000,
    validate: (buf) => buf.subarray(4, 8).toString('ascii') === 'TFL3',
    urls: [
      'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite',
      'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/latest/efficientdet_lite2.tflite',
      'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float32/latest/efficientdet_lite2.tflite',
      'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/int8/latest/efficientdet_lite2.tflite',
    ],
  },
  {
    name: 'Cairo-Variable.ttf',
    dest: path.join(FONTS_DIR, 'Cairo-Variable.ttf'),
    minBytes: 40_000,
    validate: (buf) => {
      const tag = buf.subarray(0, 4);
      const isTTF = tag[0] === 0x00 && tag[1] === 0x01 && tag[2] === 0x00 && tag[3] === 0x00;
      const ascii = tag.toString('ascii');
      return isTTF || ascii === 'OTTO' || ascii === 'true';
    },
    urls: [
      'https://raw.githubusercontent.com/google/fonts/main/ofl/cairo/Cairo%5Bslnt%2Cwght%5D.ttf',
      'https://github.com/google/fonts/raw/main/ofl/cairo/Cairo%5Bslnt%2Cwght%5D.ttf',
    ],
  },
];

async function fileExistsValid(filePath, minBytes, validate) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size < minBytes) return false;
    if (validate) {
      const buf = await fs.readFile(filePath);
      return validate(buf);
    }
    return true;
  } catch {
    return false;
  }
}

async function downloadWithFallback(item) {
  if (!FORCE && (await fileExistsValid(item.dest, item.minBytes, item.validate))) {
    const stat = await fs.stat(item.dest);
    console.log(`[skip] ${item.name} already valid (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
    return;
  }

  let lastError = null;
  for (const url of item.urls) {
    try {
      console.log(`[download] ${item.name} <- ${url}`);
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const arrayBuffer = await res.arrayBuffer();
      const buf = Buffer.from(arrayBuffer);
      if (buf.length < item.minBytes) {
        throw new Error(`File too small: ${buf.length} bytes`);
      }
      if (item.validate && !item.validate(buf)) {
        throw new Error(`File failed format validation`);
      }
      await fs.writeFile(item.dest, buf);
      console.log(`[ok] ${item.name} saved (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
      return;
    } catch (err) {
      lastError = err;
      console.warn(`[warn] Failed from ${url}: ${err.message}`);
    }
  }
  throw new Error(`Could not download ${item.name}: ${lastError?.message ?? 'unknown error'}`);
}

const REQUIRED_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
];

async function copyMediaPipeWasm() {
  const pkgWasmDir = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
  try {
    const existing = await fs.readdir(WASM_DIR);
    for (const f of existing) {
      if (!REQUIRED_WASM_FILES.includes(f)) {
        await fs.rm(path.join(WASM_DIR, f), { force: true });
      }
    }
    for (const file of REQUIRED_WASM_FILES) {
      const src = path.join(pkgWasmDir, file);
      const dest = path.join(WASM_DIR, file);
      await fs.copyFile(src, dest);
    }
    console.log(
      `[ok] Copied ${REQUIRED_WASM_FILES.length} required MediaPipe WASM files into public/wasm/: ${REQUIRED_WASM_FILES.join(', ')}`,
    );
    return;
  } catch (err) {
    console.warn(`[warn] Local WASM copy failed (${err.message}), attempting CDN fallback...`);
  }

  const pkgJsonPath = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'package.json');
  let version = 'latest';
  try {
    const pkg = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8'));
    version = pkg.version || 'latest';
  } catch {
    // ignore
  }
  for (const file of REQUIRED_WASM_FILES) {
    const url = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${version}/wasm/${file}`;
    console.log(`[download] ${file} <- ${url}`);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(path.join(WASM_DIR, file), buf);
  }
  console.log(`[ok] Downloaded ${REQUIRED_WASM_FILES.length} MediaPipe WASM files into public/wasm/`);
}

async function main() {
  await fs.mkdir(MODELS_DIR, { recursive: true });
  await fs.mkdir(WASM_DIR, { recursive: true });
  await fs.mkdir(FONTS_DIR, { recursive: true });

  await copyMediaPipeWasm();
  for (const item of DOWNLOADS) {
    await downloadWithFallback(item);
  }
  console.log('[done] All offline models, WASM runtime, and Arabic font are ready in public/.');
}

main().catch((err) => {
  console.error('[error]', err.message);
  process.exit(1);
});
