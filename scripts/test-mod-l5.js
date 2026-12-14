'use strict';
/**
 * L4/L5 Mod 运行时回归测试。
 * 用最小 DOM/全局桩在 Node 里真正加载 ModHost 与示例 system.js，
 * 覆盖：研究项注入、系统脚本启动、日/月/成本/预估钩子、出错回滚、命名空间读写。
 * 不触碰任何玩家数据（存档用内存对象）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}

/** 最小全局桩：每个用例一套独立环境，避免互相干扰 */
function makeEnv(scriptSrc) {
  const g = {
    hour: 24 * 5, cash: 100000000, rep: 50,
    fleet: [{ type: 'C909' }], routes: [{ id: 'r1' }], bases: { CTU: 1 },
    airline: { hq: 'CTU' }, slots: { CTU: 10 },
    research: { done: {}, pts: 0, labs: {} },
    modData: { v: 1, fac: {}, mods: {} },
    finance: { today: { rev: 0, cost: 0 } }
  };
  const stateLog = [];
  const rail = { querySelector: () => null, appendChild: () => {} };
  const document = {
    readyState: 'complete',
    querySelector: (sel) => sel === '.rail' ? rail : null,
    querySelectorAll: () => [], getElementById: () => null,
    createElement: () => ({ setAttribute: () => {}, appendChild: () => {}, className: '' }),
    addEventListener: () => {}, body: { appendChild: () => {} }
  };
  const window = {
    RESEARCH: [{ id: 'cargo', cat: 'module', name: '货运', cost: 90, eff: { cargo: 1 } }],
    RESEARCH_BY_ID: { cargo: { id: 'cargo', cat: 'module', name: '货运', eff: { cargo: 1 } } },
    /* 真实 State.G 是 getter，返回存档对象本身（不是函数） */
    State: { get G() { return g; }, log: (s) => stateLog.push(s), emit: () => {} },
    Research: {
      points: () => 500,
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (typeof g.research.done[id] === 'object' ? g.research.done[id].lv : 1) : 0
    },
    Toast: { show: () => {} }, App: { syncRailNav: () => {} }, console: console
  };
  window.window = window;
  const fetch = () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(scriptSrc) });
  const src = fs.readFileSync(path.join(ROOT, 'game/js/mod/host_v5.1.2.js'), 'utf8');
  const keys = ['window', 'document', 'State', 'Research', 'Toast', 'console', 'setTimeout', 'fetch', 'URL', 'Blob', 'Worker', 'CustomEvent'];
  const vals = [window, document, window.State, window.Research, window.Toast, console,
    (fn) => fn(), fetch,
    { createObjectURL: () => 'blob:x' }, function () {}, function () {}, function (n) { this.type = n; }];
  new Function(...keys, src)(...vals);
  return { window, g, stateLog, H: window.ModHost };
}

const miniSrc = fs.readFileSync(path.join(ROOT, 'examples/mods/mini-econ/system.js'), 'utf8');
const MOD = { id: 'mini-econ', name: '迷你经济学', trusted: true,
  system: { file: 'system.js' }, permissions: ['system', 'save:read', 'save:write', 'log', 'config'] };

console.log('\n[L4 声明式]');
ok('研究项注入 RESEARCH 并重建索引', () => {
  const e = makeEnv(miniSrc);
  e.H.applyResearch([{ id: 'mecon_analytics', mod: 'mini-econ', cat: 'econ',
    name: '航线收益分析室', cost: 120, eff: { econ: 1 }, levels: [{ name: 'L1', cost: 120 }] }]);
  if (e.window.RESEARCH.length !== 2 || !e.window.RESEARCH_BY_ID['mecon_analytics']) throw new Error('注入失败');
});
ok('重复注入幂等（SSE 不叠加）', () => {
  const e = makeEnv(miniSrc);
  const item = { id: 'x', mod: 'm', cat: 'econ', name: 'X', cost: 1, eff: {}, levels: [] };
  e.H.applyResearch([item]); e.H.applyResearch([item]);
  if (e.window.RESEARCH.length !== 2) throw new Error('叠加了，长度=' + e.window.RESEARCH.length);
});

console.log('\n[L5 系统脚本 · 运行时接线]');
(async function () {
  const e = makeEnv(miniSrc);
  e.g.research.done.mecon_analytics = { lv: 2, since: 1 };  // 模拟已研究到 Lv.2

  const started = await e.H.startSystem(MOD);
  if (!started) throw new Error('startSystem 返回 false，errors=' + JSON.stringify(e.H.status().errors));
  console.log('  PASS  系统脚本启动成功');

  // 逐日钩子 → 写自己的命名空间
  e.H.runDay({ day: 10, fixed: 0, modCost: 0 });
  const box = e.g.modData.mods['mini-econ'] || {};
  if (box.intel >= 2) { console.log('  PASS  onDay 逐日产出情报（Lv.2 → 2 条）'); pass++; }
  else { console.log('  FAIL  onDay 情报写入失败：' + JSON.stringify(e.g.modData)); fail++; }

  // 成本钩子
  const cost = e.H.runCost(e.g);
  if (cost > 0 && cost <= 20000) { console.log('  PASS  onCost 额外日成本 ' + Math.round(cost)); pass++; }
  else { console.log('  FAIL  onCost 异常：' + cost); fail++; }

  // 开线预估 +8%
  const out = { perDay: 1000000, profit: 1000000, pax: 100, lf: 0.8 };
  e.H.runRoute({ route: { from: 'CTU', to: 'PEK' }, out: out });
  if (out.perDay === 1080000 && out.profit === 1080000) { console.log('  PASS  onRoute 修正预估 +8%'); pass++; }
  else { console.log('  FAIL  onRoute 未修正：' + JSON.stringify(out)); fail++; }

  // 月度钩子写日志
  const logBefore = e.stateLog.length;
  e.H.runMonth({ day: 30 });
  if (e.stateLog.length > logBefore) { console.log('  PASS  onMonth 输出简报日志'); pass++; }
  else { console.log('  FAIL  onMonth 无日志'); fail++; }

  // 出错回滚：一个抛错且先改 cash 的钩子，验证 cash 还原且错误被记录
  const badSrc = "api.onDay(function(){ api.spend(999999,'破坏'); throw new Error('故意坏'); });";
  const e2 = makeEnv(badSrc);
  const startedBad = await e2.H.startSystem({ id: 'bad', name: '坏mod', trusted: true,
    system: { file: 'bad.js' }, permissions: ['system', 'save:read', 'save:write', 'log'] });
  if (startedBad) {
    const cashBefore = e2.g.cash;
    e2.H.runDay({ day: 1 });
    if (e2.g.cash === cashBefore) { console.log('  PASS  钩子抛错后现金回滚'); pass++; }
    else { console.log('  FAIL  现金未回滚：' + e2.g.cash + ' vs ' + cashBefore); fail++; }
    if (e2.H.status().errors.length > 0) { console.log('  PASS  错误被记录且不影响其他 mod'); pass++; }
    else { console.log('  FAIL  错误未记录'); fail++; }
  } else {
    console.log('  FAIL  坏脚本未启动（测试桩问题）'); fail++;
  }

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.log('  FAIL  异常：' + (e && e.stack || e)); process.exitCode = 1; });
