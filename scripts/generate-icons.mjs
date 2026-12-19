import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const SOURCE = 'app-icon-source.jpg';
const OUT_DIR = 'assets';
const ICON_SIZE = 1024;
const PADDING_RATIO = 0.18;
const BG_COLOR = { r: 0xf3, g: 0xe7, b: 0xd3, alpha: 1 }; // #F3E7D3 warm cream

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const meta = await sharp(SOURCE).metadata();
  if (!meta.width || !meta.height) {
    throw new Error(`Could not read dimensions of ${SOURCE}`);
  }
  console.log(`[source] ${SOURCE}: ${meta.width}x${meta.height} (${meta.format})`);

  // Focused square crop centered on the toddler's face, curly hair, and upper torso
  const side = Math.min(meta.width, Math.round(meta.width * 0.7)); // 941px for 1344px wide
  const left = Math.max(0, Math.min(meta.width - side, Math.round(meta.width * 0.39 - side / 2)));
  const top = Math.max(0, Math.min(meta.height - side, Math.round(meta.height * 0.48 - side / 2)));

  console.log(`[crop] extract left=${left}, top=${top}, width=${side}, height=${side}`);

  // 1. assets/icon-only.png (1024x1024)
  const iconOnlyBuf = await sharp(SOURCE)
    .extract({ left, top, width: side, height: side })
    .resize(ICON_SIZE, ICON_SIZE, { fit: 'cover', kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();

  const iconOnlyPath = path.join(OUT_DIR, 'icon-only.png');
  await fs.writeFile(iconOnlyPath, iconOnlyBuf);
  console.log(`[ok] saved ${iconOnlyPath} (${ICON_SIZE}x${ICON_SIZE})`);

  // 2. assets/icon-foreground.png (1024x1024 with ~18% transparent padding for adaptive icon safe zone)
  const innerSize = Math.round(ICON_SIZE * (1 - PADDING_RATIO * 2)); // 655px -> ~18.0% padding per side
  const offset = Math.round((ICON_SIZE - innerSize) / 2);

  // Soft circular mask keeps portrait cleanly inside every Android adaptive icon shape
  const radius = innerSize / 2;
  const circleMaskSvg = Buffer.from(
    `<svg width="${innerSize}" height="${innerSize}" viewBox="0 0 ${innerSize} ${innerSize}" xmlns="http://www.w3.org/2000/svg">` +
      `<circle cx="${radius}" cy="${radius}" r="${radius}" fill="#ffffff" />` +
      `</svg>`,
  );

  const maskedSubject = await sharp(iconOnlyBuf)
    .resize(innerSize, innerSize, { kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .composite([{ input: circleMaskSvg, blend: 'dest-in' }])
    .png()
    .toBuffer();

  const foregroundPath = path.join(OUT_DIR, 'icon-foreground.png');
  await sharp({
    create: {
      width: ICON_SIZE,
      height: ICON_SIZE,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: maskedSubject, left: offset, top: offset }])
    .png()
    .toFile(foregroundPath);
  console.log(
    `[ok] saved ${foregroundPath} (${ICON_SIZE}x${ICON_SIZE}, subject=${innerSize}px, padding=${offset}px / ${((offset / ICON_SIZE) * 100).toFixed(1)}%)`,
  );

  // 3. assets/icon-background.png (1024x1024 solid warm cream #F3E7D3)
  const backgroundPath = path.join(OUT_DIR, 'icon-background.png');
  await sharp({
    create: {
      width: ICON_SIZE,
      height: ICON_SIZE,
      channels: 4,
      background: BG_COLOR,
    },
  })
    .png()
    .toFile(backgroundPath);
  console.log(`[ok] saved ${backgroundPath} (${ICON_SIZE}x${ICON_SIZE}, #F3E7D3)`);
}

main().catch((err) => {
  console.error('[error]', err);
  process.exit(1);
});
