'use strict';
/* 存档压缩往返回归
   ------------------------------------------------------------
   背景：LZW 编码器以前在字典满 65536 时清空字典重来，而解码器是滞后一个
   词条同步建表的 —— 两边从此错位。表现是后期存档（正文 30 万字符上下）
   写进去元数据全对、读回来 JSON 解析失败，标题页显示「空机位」。
   这个脚本把「任何长度都能原样解回」钉成断言，避免再退化。

   运行：npm run verify:pack
*/

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const PACK_SRC = path.join(ROOT, 'game/js/core/pack_v5.1.2.js');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.log('  ✗ ' + name + ' — ' + e.message); fail++; }
}

/* 在干净沙箱里加载压缩模块：它只挂 window.Pack */
function loadPack() {
  const win = {};
  const src = fs.readFileSync(PACK_SRC, 'utf8');
  new Function('window', src)(win);
  return win.Pack;
}

/* 可复现的伪随机文本：词条增长接近线性，专门压满字典 */
function pseudoText(len, seed) {
  let s = seed >>> 0;
  const next = () => (s = (s * 1664525 + 1013904223) >>> 0);
  const pool = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥航空有限公司航线现金流负债股本';
  let out = '';
  while (out.length < len) {
    out += pool[next() % pool.length];
    if (next() % 7 === 0) out += String(next() % 100000);
  }
  return out.slice(0, len);
}

const P = loadPack();

check('压缩模块可用', () => {
  assert.ok(P && typeof P.zip === 'function' && typeof P.unzip === 'function');
});

check('短文本往返（不够压时返回 null，调用方用原文）', () => {
  const s = '{"a":1}';
  const z = P.zip(s);
  if (z === null) return;                 // 压不动是合法结果
  assert.strictEqual(P.unzip(z), s);
});

check('中等文本往返', () => {
  const s = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({
    id: 'RV' + i, name: '东方星耀', cash: i * 12345, routes: [1, 2, 3]
  })));
  const z = P.zip(s);
  assert.ok(z, '应当能压缩');
  assert.strictEqual(P.unzip(z), s);
});

check('12 万字符长文本往返（超过旧字典上限）', () => {
  const s = '甲乙丙丁'.repeat(30000);
  const z = P.zip(s);
  assert.ok(z, '应当能压缩');
  assert.strictEqual(P.unzip(z), s);
});

check('30 万字符伪随机正文往返（词条压满上限）', () => {
  const s = pseudoText(300000, 20261214);
  const z = P.zip(s);
  assert.ok(z, '应当能压缩');
  const back = P.unzip(z);
  assert.ok(back, '解压不得返回 null');
  assert.strictEqual(back.length, s.length, '长度必须一致（旧版本在这里短几千字节）');
  assert.strictEqual(back, s, '内容必须逐字一致');
});

check('真实存档往返（dist_pkg 里最大的那份，没有就跳过）', () => {
  const cands = [
    path.join(ROOT, 'dist_pkg/.Airlines/saves/slot-2.json'),
    path.join(ROOT, 'dist/.Airlines/saves/slot-2.json')
  ];
  const f = cands.find(p => { try { return fs.statSync(p).size > 1000; } catch (e) { return false; } });
  if (!f) { console.log('    （没有真实存档，跳过）'); return; }
  const g = JSON.parse(fs.readFileSync(f, 'utf8')).data || {};
  const s = JSON.stringify(g);
  const z = P.zip(s);
  assert.ok(z, '应当能压缩');
  assert.strictEqual(P.unzip(z), s, '真实存档必须原样解回');
});

check('解压垃圾串返回 null 而不是抛异常', () => {
  assert.strictEqual(P.unzip('!!!not-base64!!!'), '');
  assert.strictEqual(P.unzip(''), '');
});

console.log('\n压缩回归：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
