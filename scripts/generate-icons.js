/**
 * Pure-Node PNG generator for crisp PWA icons (192x192 & 512x512).
 * Draws a stadium dark rounded badge with a vibrant crimson cricket ball and glowing emerald pulse ring.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../public/icons');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIcon(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = size / 2;
  const cy = size / 2;
  const ballR = size * 0.29;
  const ringInner = size * 0.36;
  const ringOuter = size * 0.405;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const px = rowStart + 1 + x * 4;

      // Dark stadium background gradient
      const bgT = y / size;
      let r = Math.round(10 + bgT * 8);
      let g = Math.round(18 + bgT * 18);
      let b = Math.round(30 + bgT * 22);
      let a = 255;

      // Subtle emerald glow behind ring
      if (dist > ballR && dist < size * 0.48) {
        const glow = Math.max(0, 1 - Math.abs(dist - (ringInner + ringOuter) / 2) / (size * 0.14));
        g = Math.min(255, Math.round(g + glow * 70));
        b = Math.min(255, Math.round(b + glow * 42));
      }

      // Outer live pulse ring (emerald)
      if (dist >= ringInner && dist <= ringOuter) {
        r = 16;
        g = 185;
        b = 129;
      }

      // Cricket ball sphere with shading
      if (dist <= ballR) {
        const nx = dx / ballR;
        const ny = dy / ballR;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const light = Math.max(0.2, Math.min(1.0, 0.35 + (-0.4 * nx - 0.55 * ny + 0.72 * nz) * 0.85));
        r = Math.min(255, Math.round(225 * light + 35));
        g = Math.min(255, Math.round(45 * light + 10));
        b = Math.min(255, Math.round(58 * light + 14));

        // Diagonal seam curve + white stitching dashes
        const u = nx * 0.76 + ny * 0.65;
        const v = -nx * 0.65 + ny * 0.76;
        const seamDist = Math.abs(v - 0.08 * Math.sin(u * 2.5));
        if (seamDist < 0.045) {
          r = 255;
          g = 247;
          b = 237;
        } else if ((seamDist > 0.085 && seamDist < 0.125) && Math.sin(u * 22) > 0.15) {
          r = 255;
          g = 247;
          b = 237;
        }
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of [192, 512]) {
  const target = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(target, renderIcon(size));
  console.log(`Generated ${target}`);
}
