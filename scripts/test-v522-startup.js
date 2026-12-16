'use strict';
/**
 * v5.1.22 / 1.0.38 运行时回归：新档开局死锁修复。
 * ① 完全空档（无行政部/无机队/无航线）时人员薪酬为 0，只留 hqDaily 1500/天；
 * ② 有机队或航线但无行政部时按规模估（老口径不变）；
 * ③ 组建行政部后按在册核算；
 * ④ 未组建行政部时机组门槛不生效（新档买机即可起飞）；
 * ⑤ 新档 800 万可直接租 tier0/tier1 支线机（rep22 / 无航班记录要求）。
 * 用最小全局桩在 Node 里真加载 state / hr 模块，内存存档，不碰真实玩家数据。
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

const stateSrc = load('game/js/game/state_v5.1.2.js');
const hrSrc = load('game/js/game/hr_v5.1.2.js');
const researchData = load('game/js/data/research_v5.1.2.js');

/* 构造一个能调用 State.monthlyStaff / hqDaily 的 sandbox */
function costSandbox(opts) {
  opts = opts || {};
  const sb = { console, Math, Date, JSON, String, Number, Object, Array, isFinite, parseInt, parseFloat };
  sb.window = sb; vm.createContext(sb);
  vm.runInContext(stateSrc, sb);
  const g = {
    v: 4, hour: 6, cash: opts.cash == null ? 8000000 : opts.cash, rep: 22,
    airline: { name: '云雀航空', hq: 'CTU' },
    fleet: opts.fleet || [], routes: opts.routes || [], subs: opts.subs || [],
    bases: { CTU: { since: 1, hq: true } },
    research: { pts: 0, done: opts.hrOn ? { hr: { lv: 1, since: 1 } } : {}, labs: {} },
    hr: null, settings: { speed: 1 }, stats: { cost: 0 }, log: [], loans: [],
    finance: { daily: [], months: [], today: { rev: 0, cost: 0 } }
  };
  sb.State.G = g;
  /* 依赖桩：行政部未组建时 Office/Union/Insure 的月成本都为 0 */
  sb.Research = {
    has: id => (opts.hrOn && id === 'hr') || false,
    mult: () => 1,
    levelInfo: () => ({ cap: 10 })
  };
  sb.U = { rand: () => 4, money: n => '¥' + Math.round(n), dist: () => 800, clamp: (v, a, b) => Math.max(a, Math.min(b, v)) };
  sb.Office = { monthly: () => 0 };
  sb.Union = { monthly: () => 0 };
  sb.Insure = { monthly: () => 0 };
  sb.HR = { unlocked: () => !!opts.hrOn, monthly: () => opts.hrMonthly || 0, welfareMonthly: () => 0 };
  return { sb, g, State: sb.State };
}

console.log('\n[新档开局死锁修复 · 行政成本]');
ok('完全空档人员薪酬为 0（只留 hqDaily 1500/天）', () => {
  const { State } = costSandbox({});
  assert(State.monthlyStaff() === 0, '空档 monthlyStaff 应为 0，实际 ' + State.monthlyStaff());
  assert(State.hqDaily() === 1500, '空档 hqDaily 应为 1500，实际 ' + State.hqDaily());
});
ok('有机队无行政部时按规模估算（老口径 6000+机队）', () => {
  const { State } = costSandbox({ fleet: [{ type: 'ATR72', mode: 'own' }] });
  const v = State.monthlyStaff();
  assert(v === 6000 * 30 + 1 * 3600 * 30, '1 机空行政部应 = 594000，实际 ' + v);
  assert(State.hqDaily() === 6000, '有机队 hqDaily 应为 6000');
});
ok('有航线无行政部时按规模估算', () => {
  const { State } = costSandbox({ routes: [{ id: 'R1' }] });
  const v = State.monthlyStaff();
  assert(v === 6000 * 30 + 1 * 1500 * 30, '1 航线应 = 225000，实际 ' + v);
});
ok('组建行政部后按在册月薪核算，不再走规模底数', () => {
  const { State } = costSandbox({ hrOn: true, hrMonthly: 123456 });
  assert(State.monthlyStaff() === 123456, '在册口径应为 123456，实际 ' + State.monthlyStaff());
});

console.log('\n[机组门槛 · 新档买机即可起飞]');
function crewCtx(hrUnlocked) {
  const g = { cash: 8e6, rep: 22, fleet: [{ type: 'ATR72' }], hr: { migrated: true }, airline: { name: 'x' } };
  const ctx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    State: { G: g, day: () => 1, log: () => {}, emit: () => {} },
    Research: { has: id => (hrUnlocked ? id === 'hr' : false), level: () => (hrUnlocked ? 1 : 0), nextLevel: () => null },
    U: { money: n => 'Y' + Math.round(n) } };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(researchData, ctx);
  vm.runInContext(hrSrc, ctx);
  return { ctx, g };
}
ok('未研究行政部时空机队不设门槛（可全天派班）', () => {
  const { ctx } = crewCtx(false);
  assert(ctx.HR.dispatchRatio('ATR72') === 1 && ctx.HR.grounded().length === 0, '应可起飞');
  assert(ctx.HR.crewGate() === false, '门槛应未生效');
});
ok('研究行政部后空册停场（老档规则不变）', () => {
  const { ctx } = crewCtx(true);
  assert(ctx.HR.dispatchRatio('ATR72') === 0 && ctx.HR.grounded().length === 1, '应停场');
  assert(ctx.HR.crewGate() === true, '门槛应生效');
});

console.log('\n[起步可行性 · 新档能租机]');
ok('tier0/tier1 支线机 rep22 可租且无航班记录门槛', () => {
  /* 直接读值与源码断言：LEASE_FLIGHTS[0]=[0]，TIER_REP[0]=0,[1]=12，初始 rep=22、cash=800万 */
  const acSrc = load('game/js/data/aircraft_v5.1.2.js');
  assert(/window\.TIER_REP\s*=\s*\[0,12,32,58\]/.test(acSrc), '声望门槛应为 [0,12,32,58]');
  assert(/var LEASE_FLIGHTS=\[0,40,150,400\]/.test(stateSrc), '租赁航班门槛 tier0 应为 0');
  assert(/rep: 22/.test(stateSrc) && /START_CASH = 8000000/.test(stateSrc), '初始 rep22/现金800万');
  assert(/price:26e6,lease:126000/.test(acSrc), 'ATR42 售价 2600 万 / 月租 12.6 万（押金 37.8 万）');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
