'use strict';

/**
 * 存档解码：与游戏 game/js/core/pack_v5.1.2.js 的 unzip + save.js 的 unpack 完全一致。
 * 只在导入 B 站存档时用，把 {__z:1,s,h,n} 还原成原始存档对象。
 * 纯 Node 实现（base64url + 变长整数 + LZW 父指针解码），不依赖浏览器 API。
 */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const R64 = Object.create(null);
for (let i = 0; i < B64.length; i++) R64[B64.charAt(i)] = i;

function fromB64(s) {
  const out = [];
  let buf = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const v = R64[s.charAt(i)];
    if (v === undefined) continue;
    buf = (buf << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xFF); }
  }
  return out;
}
function readVar(a, p) {
  let n = 0, sh = 0, b;
  do { b = a[p.i++]; n |= (b & 0x7F) << sh; sh += 7; } while (b & 0x80);
  return n;
}

let _dp = null, _db = null;
function lzwDec(codes) {
  const n = codes.length;
  if (!n || codes[0] > 255) return [];
  if (!_dp || _dp.length < (1 << 16)) {
    _dp = new Int32Array(1 << 16);
    _db = new Uint8Array(1 << 16);
  }
  const pre = _dp, byt = _db;
  for (let i = 0; i < 256; i++) { pre[i] = -1; byt[i] = i; }
  let next = 256, prev = codes[0];
  const out = [codes[0]];
  const buf = new Uint8Array(1 << 16);
  for (let i = 1; i < n; i++) {
    const c = codes[i];
    let cnt = 0, p, firstByte;
    if (c < next || c === next) {
      p = (c < next) ? c : prev;
      while (p !== -1) { buf[cnt++] = byt[p]; p = pre[p]; if (cnt >= 65536) return []; }
      firstByte = buf[cnt - 1];
      if (c < next) {
        while (cnt > 0) out.push(buf[--cnt]);
      } else {
        const total = cnt;
        for (let q = 0; q < total; q++) out.push(buf[total - 1 - q]);
        out.push(firstByte);
      }
      if (next < (1 << 16)) { pre[next] = prev; byt[next] = firstByte; next++; }
    } else return [];
    prev = c;
  }
  return out;
}
function bytesToUtf8(a) {
  let s = '', i = 0, c;
  while (i < a.length) {
    c = a[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xE0) s += String.fromCharCode(((c & 31) << 6) | (a[i++] & 63));
    else if (c < 0xF0) s += String.fromCharCode(((c & 15) << 12) | ((a[i++] & 63) << 6) | (a[i++] & 63));
    else {
      let cp = ((c & 7) << 18) | ((a[i++] & 63) << 12) | ((a[i++] & 63) << 6) | (a[i++] & 63);
      cp -= 0x10000;
      s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
    }
  }
  return s;
}
function unzip(b64) {
  try {
    const a = fromB64(String(b64 || ''));
    const p = { i: 0 }, codes = [];
    while (p.i < a.length) codes.push(readVar(a, p));
    return bytesToUtf8(lzwDec(codes));
  } catch (e) { return null; }
}

function checksum(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

/** 把 localStorage 里的原样存档值还原成对象。兼容压缩档、明文档、JSON 字符串。 */
function decodeSave(raw) {
  if (raw == null) return null;
  let v;
  try { v = (typeof raw === 'string') ? JSON.parse(raw) : raw; } catch (e) { return null; }
  if (!v || typeof v !== 'object') return null;
  if (v.__z === 1 && typeof v.s === 'string') {
    const txt = unzip(v.s);
    if (!txt) return null;
    if (typeof v.h === 'number' && checksum(txt) !== v.h) return null;
    if (typeof v.n === 'number' && txt.length !== v.n) return null;
    try { v = JSON.parse(txt); } catch (e) { return null; }
  }
  return v;
}

module.exports = { unzip, decodeSave, checksum };
