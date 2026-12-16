'use strict';
/**
 * v5.1.23 / 1.0.39 运行时回归：开局研究点零摩擦。
 * ① 行政部首级 cost=0：0 研究点即可解锁，R.can 通过、R.start 不扣点（仍为 0）；
 * ② 行政部升级到 Lv.2 仍需 150 点（不破坏逐级付费）；
 * ③ 通行证 1 级基础档奖励 = 110 研究点；
 * ④ 新档（level=1、未领）领取 1 级基础档，Research 实收 +110；
 * ⑤ claimAll 基础档同样把 110 点计入汇总；
 * ⑥ 已领过 1 级（claimed['1f']）不再重复发。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function load(name) { return fs.readFileSync(path.join(ROOT, name), 'utf8'); }

const researchDataSrc = load('game/js/data/research_v5.1.2.js');
const researchSrc = load('game/js/game/research_v5.1.2.js');
const passSrc = load('game/js/game/pass_v5.1.2.js');

/* ---- 加载真实 Research 模块（内存存档，pts 从 0 起） ---- */
function researchEnv(pts) {
  const sb = { console, Math, Date, JSON, String, Number, Object, Array, isFinite, parseInt, parseFloat };
  sb.window = sb;
  sb.State = {
    G: { cash: 8000000, rep: 22, research: { pts: pts == null ? 0 : pts, done: {}, labs: {} }, log: [] },
    emit: () => {},
    log: () => {},
    day: () => 1
  };
  vm.createContext(sb);
  vm.runInContext(researchDataSrc, sb);
  vm.runInContext(researchSrc, sb);
  return { sb, R: sb.Research, g: sb.State.G };
}

/* ---- 加载真实 Pass 模块（level=1、基础档默认 tier=0） ---- */
function passEnv(claimed) {
  const sb = { console, Math, Date, JSON, String, Number, Object, Array, isFinite, parseInt, parseFloat };
  sb.window = sb;
  const added = [];
  sb.U = {
    store: { get: () => false },
    clamp: (v, a, b) => Math.max(a, Math.min(b, v))
  };
  sb.Research = { add: n => added.push(n) };
  sb.State = {
    G: { cash: 8000000, rep: 22, pass: { xp: 0, claimed: claimed || {}, unlocked: [], lic: [], paints: [] } },
    emit: () => {},
    log: () => {}
  };
  vm.createContext(sb);
  vm.runInContext(passSrc, sb);
  return { sb, P: sb.Pass, added, g: sb.State.G };
}

console.log('\n[行政部首级 0 研究点]');
ok('行政部首级 cost=0（数据层）', () => {
  const { sb } = researchEnv(0);
  assert(sb.RESEARCH_BY_ID.hr.cost === 0, '顶层 cost 应为 0');
  assert(sb.RESEARCH_BY_ID.hr.levels[0].cost === 0, 'levels[0].cost 应为 0');
});

ok('0 研究点时 R.can(hr) 通过，且顶层 cost 为 0', () => {
  const { R } = researchEnv(0);
  const c = R.can('hr');
  assert(c.ok === true, '0 点应可解锁行政部：' + JSON.stringify(c));
  assert(c.cost === 0, 'cost 应为 0');
});

ok('0 研究点 R.start(hr) 成功，研究点仍为 0', () => {
  const { R, g } = researchEnv(0);
  const r = R.start('hr');
  assert(r.ok === true, '应解锁成功');
  assert(g.research.pts === 0, '不应扣点，实际 ' + g.research.pts);
  assert(R.has('hr') === true, 'has(hr) 应为真');
});

ok('行政部升到 Lv.2 仍需 150 点（逐级付费不破坏）', () => {
  const { R } = researchEnv(160);
  R.start('hr'); // 免费 Lv.1
  const nx = R.nextLevel('hr');
  assert(nx && nx.cost === 150, '下一级 cost 应为 150');
  const c = R.can('hr');
  assert(c.ok === true && c.upgrade === true && c.cost === 150, '升级应需 150 点');
});

console.log('\n[通行证 1 级 110 研究点]');
ok('通行证 1 级基础档奖励 = 110 研究点', () => {
  const { P } = passEnv({});
  const r = P.RW[0] && P.RW[0].f;
  assert(r && r.rp === 110, '1 级基础档 rp 应为 110：' + JSON.stringify(r));
});

ok('新档领取 1 级基础档，Research 实收 +110', () => {
  const { P, added } = passEnv({});
  const res = P.claim(0, 'f');
  assert(res.ok === true, '应可领取：' + JSON.stringify(res));
  assert(added.length === 1 && added[0] === 110, 'Research.add 应收到 110，实际 ' + JSON.stringify(added));
});

ok('claimAll 基础档把 110 点计入 rp 汇总', () => {
  const { P, added } = passEnv({});
  const res = P.claimAll('f');
  assert(res.rp === 110, '汇总 rp 应为 110，实际 ' + res.rp);
  assert(added.length === 1 && added[0] === 110, 'Research.add 应收到 110');
});

ok('已领过 1 级（claimed 1f）不再重复发', () => {
  const { P, added } = passEnv({ '1f': 1 });
  const res = P.claim(0, 'f');
  assert(res.ok === false, '不应重复领取');
  assert(added.length === 0, '不应再加研究点');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
