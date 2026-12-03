'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const ASSETS_DIR = path.join(ROOT, 'assets');

fs.mkdirSync(BUILD_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

// Minimal pure-JS PNG encoder (RGBA 8-bit)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Signed distance to rounded segment from (ax, ay) to (bx, by) with radius r
function sdSegment(px, py, ax, ay, bx, by, r) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  return Math.hypot(dx, dy) - r;
}

// Signed distance to a crisp dual-arrow warp emblem in normalized [-1, 1] coords
function sdWarpArrows(nx, ny, thickness) {
  // Upper arrow pointing right: shaft + arrowhead
  const uShaft = sdSegment(nx, ny, -0.44, -0.23, 0.38, -0.23, thickness);
  const uHead1 = sdSegment(nx, ny, 0.16, -0.44, 0.41, -0.23, thickness);
  const uHead2 = sdSegment(nx, ny, 0.16, -0.04, 0.41, -0.23, thickness);
  const upper = Math.min(uShaft, uHead1, uHead2);

  // Lower arrow pointing left: shaft + arrowhead
  const lShaft = sdSegment(nx, ny, -0.38, 0.23, 0.44, 0.23, thickness);
  const lHead1 = sdSegment(nx, ny, -0.16, 0.44, -0.41, 0.23, thickness);
  const lHead2 = sdSegment(nx, ny, -0.16, 0.04, -0.41, 0.23, thickness);
  const lower = Math.min(lShaft, lHead1, lHead2);

  return { upper, lower, all: Math.min(upper, lower) };
}

// Render main full-color macOS/Windows squircle app icon at given size
function renderAppIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = size <= 64 ? 4 : 2;
  const invSamples = 1 / (samples * samples);
  const aa = 1.6 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ar = 0, ag = 0, ab = 0, aaSum = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size * 2 - 1;
          const v = (y + (sy + 0.5) / samples) / size * 2 - 1;

          // macOS Big Sur+ squircle footprint (~82% of canvas)
          const rx = Math.abs(u) / 0.82;
          const ry = Math.abs(v) / 0.82;
          const squircleVal = Math.pow(Math.pow(rx, 4.8) + Math.pow(ry, 4.8), 1 / 4.8);
          const dShape = (squircleVal - 1.0) * 0.82;

          // Subtle drop shadow underneath
          const sry = Math.abs(v - 0.035) / 0.82;
          const dShadow = (Math.pow(Math.pow(rx, 4.8) + Math.pow(sry, 4.8), 1 / 4.8) - 1.0) * 0.82;

          let r = 0, g = 0, b = 0, a = 0;

          if (dShadow < 0.09 && dShape > -aa) {
            const shAlpha = (1 - smoothstep(-0.01, 0.09, dShadow)) * 0.32;
            r = 4; g = 10; b = 24; a = shAlpha;
          }

          const shapeAlpha = 1 - smoothstep(-aa, aa, dShape);
          if (shapeAlpha > 0) {
            // Diagonal deep navy -> vibrant blue -> luminous cyan gradient
            const gradT = clamp((u * 0.45 - v * 0.55 + 1.0) * 0.52, 0, 1);
            let br = 12 + gradT * 20;
            let bg = 24 + gradT * 110;
            let bb = 68 + gradT * 175;

            // Radial electric cyan glow near top-right
            const glowDist = Math.hypot(u - 0.38, v + 0.38);
            const glow = Math.exp(-glowDist * glowDist * 2.6);
            br += glow * 26;
            bg += glow * 135;
            bb += glow * 125;

            // Secondary indigo glow near bottom-left
            const glow2Dist = Math.hypot(u + 0.42, v - 0.42);
            const glow2 = Math.exp(-glow2Dist * glow2Dist * 2.8);
            br += glow2 * 52;
            bg += glow2 * 28;
            bb += glow2 * 130;

            // Subtle inner glass rim highlight
            const rim = smoothstep(-0.055, -0.012, dShape) * (1 - smoothstep(-0.012, 0.005, dShape));
            const topLight = clamp(0.45 - v * 0.65, 0.15, 1.0);
            br += rim * 115 * topLight;
            bg += rim * 165 * topLight;
            bb += rim * 210 * topLight;

            // Subtle translucent concentric radar ring behind arrows
            const ringDist = Math.abs(Math.hypot(u, v) - 0.54);
            const ringAlpha = (1 - smoothstep(0.008, 0.022, ringDist)) * 0.14;
            br = br * (1 - ringAlpha) + 180 * ringAlpha;
            bg = bg * (1 - ringAlpha) + 235 * ringAlpha;
            bb = bb * (1 - ringAlpha) + 255 * ringAlpha;

            // Warp arrows emblem (scaled inside squircle)
            const ex = u / 0.84;
            const ey = v / 0.84;
            const { upper, lower } = sdWarpArrows(ex, ey, 0.088);

            // Soft dark drop shadow under arrows for depth
            const { all: shadowArrow } = sdWarpArrows(ex, ey - 0.05, 0.095);
            const arrowShadow = (1 - smoothstep(-0.02, 0.09, shadowArrow)) * 0.36;
            br *= (1 - arrowShadow);
            bg *= (1 - arrowShadow);
            bb *= (1 - arrowShadow);

            // Upper arrow: crisp pure white with faint icy sheen
            const uAlpha = 1 - smoothstep(-aa * 1.4, aa * 1.4, upper);
            if (uAlpha > 0) {
              br = br * (1 - uAlpha) + 252 * uAlpha;
              bg = bg * (1 - uAlpha) + 254 * uAlpha;
              bb = bb * (1 - uAlpha) + 255 * uAlpha;
            }

            // Lower arrow: luminous aqua-white
            const lAlpha = 1 - smoothstep(-aa * 1.4, aa * 1.4, lower);
            if (lAlpha > 0) {
              br = br * (1 - lAlpha) + 145 * lAlpha;
              bg = bg * (1 - lAlpha) + 245 * lAlpha;
              bb = bb * (1 - lAlpha) + 255 * lAlpha;
            }

            // Composite shape over shadow
            const outA = shapeAlpha + a * (1 - shapeAlpha);
            if (outA > 0) {
              r = (clamp(br, 0, 255) * shapeAlpha + r * a * (1 - shapeAlpha)) / outA;
              g = (clamp(bg, 0, 255) * shapeAlpha + g * a * (1 - shapeAlpha)) / outA;
              b = (clamp(bb, 0, 255) * shapeAlpha + b * a * (1 - shapeAlpha)) / outA;
              a = outA;
            }
          }

          ar += r * a;
          ag += g * a;
          ab += b * a;
          aaSum += a;
        }
      }

      const outA = aaSum * invSamples;
      const idx = (y * size + x) * 4;
      if (outA > 1e-4) {
        buf[idx] = Math.round(clamp(ar / aaSum, 0, 255));
        buf[idx + 1] = Math.round(clamp(ag / aaSum, 0, 255));
        buf[idx + 2] = Math.round(clamp(ab / aaSum, 0, 255));
        buf[idx + 3] = Math.round(clamp(outA * 255, 0, 255));
      } else {
        buf[idx] = buf[idx + 1] = buf[idx + 2] = buf[idx + 3] = 0;
      }
    }
  }
  return encodePNG(size, size, buf);
}

// Render monochrome macOS menu-bar template icon (pure black + alpha)
function renderTrayTemplate(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = 4;
  const invSamples = 1 / (samples * samples);
  const aa = 2.0 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let aSum = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size * 2 - 1;
          const v = (y + (sy + 0.5) / samples) / size * 2 - 1;
          const { all } = sdWarpArrows(u / 0.85, v / 0.85, 0.13);
          aSum += 1 - smoothstep(-aa, aa, all);
        }
      }
      const idx = (y * size + x) * 4;
      buf[idx] = 0;
      buf[idx + 1] = 0;
      buf[idx + 2] = 0;
      buf[idx + 3] = Math.round(clamp(aSum * invSamples * 255, 0, 255));
    }
  }
  return encodePNG(size, size, buf);
}

// Build Windows multi-size .ico embedding PNG frames (supported since Windows Vista+)
function buildICO(entries) {
  // entries: [{ size, png: Buffer }]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  for (const e of entries) {
    const d = Buffer.alloc(16);
    d[0] = e.size >= 256 ? 0 : e.size;
    d[1] = e.size >= 256 ? 0 : e.size;
    d[2] = 0; // palette
    d[3] = 0; // reserved
    d.writeUInt16LE(1, 4); // color planes
    d.writeUInt16LE(32, 6); // bits per pixel
    d.writeUInt32LE(e.png.length, 8);
    d.writeUInt32LE(offset, 12);
    dirEntries.push(d);
    offset += e.png.length;
  }
  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

console.log('Generating WarpDrop icons...');

const pngCache = new Map();
function getIconPng(size) {
  if (!pngCache.has(size)) {
    pngCache.set(size, renderAppIcon(size));
  }
  return pngCache.get(size);
}

// 1. High-res master icon & UI logo
fs.writeFileSync(path.join(BUILD_DIR, 'icon.png'), getIconPng(512));
fs.writeFileSync(path.join(ASSETS_DIR, 'logo.png'), getIconPng(128));
fs.writeFileSync(path.join(ASSETS_DIR, 'tray-color.png'), getIconPng(32));

// 2. macOS Tray Template icons
fs.writeFileSync(path.join(ASSETS_DIR, 'trayTemplate.png'), renderTrayTemplate(16));
fs.writeFileSync(path.join(ASSETS_DIR, 'trayTemplate@2x.png'), renderTrayTemplate(32));

// 3. Windows multi-resolution ICO
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoBuf = buildICO(icoSizes.map((s) => ({ size: s, png: getIconPng(s) })));
fs.writeFileSync(path.join(BUILD_DIR, 'icon.ico'), icoBuf);

// Build Apple .icns natively using modern PNG-based OSType blocks (macOS 10.7+)
function buildICNS(entries) {
  // entries: [{ type: 'ic07', png: Buffer }]
  const blocks = entries.map(({ type, png }) => {
    const hdr = Buffer.alloc(8);
    hdr.write(type, 0, 4, 'ascii');
    hdr.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([hdr, png]);
  });
  const totalLen = 8 + blocks.reduce((acc, b) => acc + b.length, 0);
  const fileHdr = Buffer.alloc(8);
  fileHdr.write('icns', 0, 4, 'ascii');
  fileHdr.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHdr, ...blocks]);
}

// 4. macOS .icns (native binary encoder, zero external dependencies)
const icnsEntries = [
  { type: 'icp4', png: getIconPng(16) },
  { type: 'ic11', png: getIconPng(32) },
  { type: 'icp5', png: getIconPng(32) },
  { type: 'ic12', png: getIconPng(64) },
  { type: 'icp6', png: getIconPng(64) },
  { type: 'ic07', png: getIconPng(128) },
  { type: 'ic13', png: getIconPng(256) },
  { type: 'ic08', png: getIconPng(256) },
  { type: 'ic14', png: getIconPng(512) },
  { type: 'ic09', png: getIconPng(512) },
  { type: 'ic10', png: getIconPng(1024) },
];
fs.writeFileSync(path.join(BUILD_DIR, 'icon.icns'), buildICNS(icnsEntries));
fs.rmSync(path.join(BUILD_DIR, 'icon.iconset'), { recursive: true, force: true });

console.log('Generated build/icon.icns, build/icon.ico, build/icon.png, assets/logo.png, assets/trayTemplate*.png');
