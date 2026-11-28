/**
 * Generates the PWA icons (PNG) and the SVG favicon from one in-code design:
 * a white "M" on the brand color. No external asset is downloaded, and the
 * output is committed, so installs and offline builds are reproducible.
 *
 * Usage: node scripts/generate-pwa-icons.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = path.join(WEB_ROOT, 'public');

const BRAND = [0x1e, 0x5a, 0xa8];
const GLYPH = [0xff, 0xff, 0xff];

/** The "M" as thick segments in the 512x512 design space. */
const SEGMENTS = [
  [128, 384, 128, 128],
  [128, 128, 256, 256],
  [256, 256, 384, 128],
  [384, 128, 384, 384],
];
const STROKE_WIDTH = 48;
const SUPERSAMPLING = 4;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter: none
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distanceToSegment(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSquared));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * @param {number} size output edge in pixels
 * @param {number} glyphScale 1 keeps the glyph as designed; lower values add
 *   the safe padding a maskable icon needs.
 */
function renderIcon(size, glyphScale) {
  const rgba = Buffer.alloc(size * size * 4);
  const center = 256;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let hits = 0;
      for (let sy = 0; sy < SUPERSAMPLING; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLING; sx += 1) {
          const designX = (((x + (sx + 0.5) / SUPERSAMPLING) / size) * 512 - center) / glyphScale + center;
          const designY = (((y + (sy + 0.5) / SUPERSAMPLING) / size) * 512 - center) / glyphScale + center;
          const inside = SEGMENTS.some(
            (segment) => distanceToSegment(designX, designY, segment) <= STROKE_WIDTH / 2,
          );
          if (inside) {
            hits += 1;
          }
        }
      }
      const coverage = hits / (SUPERSAMPLING * SUPERSAMPLING);
      const offset = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[offset + channel] = Math.round(BRAND[channel] * (1 - coverage) + GLYPH[channel] * coverage);
      }
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

const ICONS = [
  { file: 'icons/icon-192.png', size: 192, glyphScale: 1 },
  { file: 'icons/icon-512.png', size: 512, glyphScale: 1 },
  { file: 'icons/icon-maskable-512.png', size: 512, glyphScale: 0.8 },
  { file: 'icons/apple-touch-icon-180.png', size: 180, glyphScale: 1 },
];

mkdirSync(path.join(PUBLIC_DIR, 'icons'), { recursive: true });
for (const icon of ICONS) {
  const target = path.join(PUBLIC_DIR, icon.file);
  writeFileSync(target, encodePng(icon.size, renderIcon(icon.size, icon.glyphScale)));
  console.log(`wrote ${path.relative(WEB_ROOT, target)} (${icon.size}x${icon.size})`);
}

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="MiPyME OS">
  <rect width="512" height="512" rx="96" fill="#1e5aa8"/>
  <path d="M128 384V128l128 128 128-128v256" fill="none" stroke="#ffffff" stroke-width="48" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
writeFileSync(path.join(PUBLIC_DIR, 'favicon.svg'), FAVICON);
console.log('wrote public/favicon.svg');
