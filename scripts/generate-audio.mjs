import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DICT_PATH = path.join(ROOT, 'src', 'data', 'cocoBilingual.json');
const AUDIO_AR_DIR = path.join(ROOT, 'public', 'audio', 'ar');
const AUDIO_EN_DIR = path.join(ROOT, 'public', 'audio', 'en');

const FORCE = process.argv.includes('--force');

const VOICES = {
  ar: 'ar-SA-ZariyahNeural',
  en: 'en-US-AnaNeural',
};

const RATE = '-15%';
const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const MAX_RETRIES = 3;

function isValidMp3(buf) {
  if (!buf || buf.length < 500) return false;
  // ID3v2 tag or MPEG audio frame sync (11 set bits: 0xFF 0xE0+)
  const isId3 = buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33;
  const isSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
  return isId3 || isSync;
}

async function hasValidFile(filePath) {
  if (FORCE) return false;
  try {
    const buf = await fs.readFile(filePath);
    return isValidMp3(buf);
  } catch {
    return false;
  }
}

async function synthesizeClip(tts, text) {
  const { audioStream } = tts.toStream(text, { rate: RATE });
  const chunks = [];
  for await (const chunk of audioStream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const buf = Buffer.concat(chunks);
  if (!isValidMp3(buf)) {
    throw new Error(`Invalid MP3 output (${buf.length} bytes)`);
  }
  return buf;
}

async function generateLanguageBatch(lang, voiceName, outDir, entries) {
  await fs.mkdir(outDir, { recursive: true });
  let tts = new MsEdgeTTS({ connectionTimeoutMs: 15_000, synthesisTimeoutMs: 30_000 });
  let connected = false;
  let generated = 0;
  let skipped = 0;

  async function ensureConnected() {
    if (connected) return;
    await tts.setMetadata(voiceName, FORMAT);
    connected = true;
  }

  async function reconnect() {
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
    connected = false;
    tts = new MsEdgeTTS({ connectionTimeoutMs: 15_000, synthesisTimeoutMs: 30_000 });
    await ensureConnected();
  }

  try {
    for (const [key, word] of entries) {
      const dest = path.join(outDir, `${key}.mp3`);
      if (await hasValidFile(dest)) {
        skipped += 1;
        continue;
      }

      const text = lang === 'ar' ? word.ar : word.en;
      let lastErr = null;
      let success = false;

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
        try {
          if (attempt === 1) {
            await ensureConnected();
          } else {
            await new Promise((r) => setTimeout(r, 400 * attempt));
            await reconnect();
          }
          const buf = await synthesizeClip(tts, text);
          await fs.writeFile(dest, buf);
          generated += 1;
          success = true;
          break;
        } catch (err) {
          lastErr = err;
          connected = false;
          console.warn(`[warn] ${lang}/${key} attempt ${attempt}/${MAX_RETRIES}: ${err.message}`);
        }
      }

      if (!success) {
        throw new Error(`Failed to generate ${lang}/${key}: ${lastErr?.message ?? 'unknown error'}`);
      }
    }
  } finally {
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }

  console.log(`[ok] ${lang} (${voiceName}, rate ${RATE}): generated=${generated}, skipped=${skipped}, total=${entries.length}`);
}

async function main() {
  const dict = JSON.parse(await fs.readFile(DICT_PATH, 'utf8'));
  const entries = Object.entries(dict);
  console.log(`[start] Generating ${entries.length * 2} offline neural MP3 clips...`);

  await generateLanguageBatch('ar', VOICES.ar, AUDIO_AR_DIR, entries);
  await generateLanguageBatch('en', VOICES.en, AUDIO_EN_DIR, entries);

  console.log('[done] All offline neural audio clips are ready in public/audio/.');
}

main().catch((err) => {
  console.error('[error]', err.message);
  process.exit(1);
});
