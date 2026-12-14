/* 生成 256x256 的 PNG 图标（纯 Node，无第三方依赖），供 electron-builder 使用 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256;
const buf = Buffer.alloc(S * S * 4);

function px(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
}
function rounded(x, y, rad) {
  const cx = Math.min(Math.max(x, rad), S - 1 - rad);
  const cy = Math.min(Math.max(y, rad), S - 1 - rad);
  return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad;
}
// 点是否在三角形内
function inTri(px_, py_, a, b, c) {
  const d = (x1, y1, x2, y2, x3, y3) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
  const d1 = d(px_, py_, a[0], a[1], b[0], b[1]);
  const d2 = d(px_, py_, b[0], b[1], c[0], c[1]);
  const d3 = d(px_, py_, c[0], c[1], a[0], a[1]);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

const A = [46, 158], B = [212, 58], C = [150, 212], D = [128, 136];
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    if (!rounded(x, y, 52)) continue;
    const t = y / S;
    const r = Math.round(16 + 18 * t), g = Math.round(42 + 38 * t), b = Math.round(69 + 55 * t);
    px(x, y, r, g, b, 255);
    if (inTri(x, y, A, B, C) && !inTri(x, y, A, D, C)) px(x, y, 245, 249, 252, 255);
    if (inTri(x, y, A, B, D)) px(x, y, 255, 255, 255, 255);
  }
}

// 手写 PNG：IHDR + IDAT + IEND
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  buf.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(crcBuf) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}
let table = null;
function crc32(b) {
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return c ^ -1;
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const out = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
]);
const target = path.join(__dirname, '..', 'desktop', 'icon256.png');
fs.writeFileSync(target, out);
console.log('生成图标：' + target + '（' + out.length + ' bytes）');
