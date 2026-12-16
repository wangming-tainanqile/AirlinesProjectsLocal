'use strict';
/**
 * v5.1.28 / 1.0.44 运行时回归：
 *  A. 机组按「整架飞机」配组：每架 2 飞 / 2 客 / 1 机务，人不够就停飞对应架数，
 *     不再用半个机组按比例凑班次；dispatchRatio(type, uid) 逐机判定；
 *     4 飞 / 2 客 / 1 机务 对 3 架同型 → 只放 1 架，其余 2 架进停飞清单。
 *  B. 机队页实时刷新：fleetCard 拆静态 SVG 与动态 body；UI.liveFleet 每 tick
 *     更新 ETA / 进度 / 机况 / 状态标签，不重画整张卡。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function near(a, b, eps, msg) { if (Math.abs(a - b) > (eps || 1e-9)) throw new Error((msg || '数值不符') + '：' + a + ' vs ' + b); }

/* ================= A. 整架配组（HR） ================= */
const AC = { c909:'C909', a320neo:'A320neo', b738:'B738' };
const HR_LEVELS = [
  { cap:10, trainMul:1.00 }, { cap:16, trainMul:0.95 }, { cap:24, trainMul:0.90 },
  { cap:32, trainMul:0.85 }, { cap:42, trainMul:0.80 }
];
const AUTO_LEVELS = [
  { quota:1, autoTrain:0, autoPromote:0, autoPay:0, autoRenew:false },
  { quota:2, autoTrain:0, autoPromote:0, autoPay:0, autoRenew:false },
  { quota:3, autoTrain:2, autoPromote:2, autoPay:2, autoRenew:true },
  { quota:4, autoTrain:3, autoPromote:3, autoPay:3, autoRenew:true },
  { quota:5, autoTrain:4, autoPromote:4, autoPay:4, autoRenew:true }
];
function makeHrEnv(opts) {
  opts = opts || {};
  const g = {
    day: 620, hour: 620 * 24, cash: opts.cash == null ? 5000000000 : opts.cash, rep: 60,
    fleet: opts.fleet || [], routes: [{ id: 'r1' }], airline: { hq: 'CTU' },
    research: { done: {} }, hr: null
  };
  g.research.done.hr = { lv: opts.hrLv || 1 };
  const window = {
    State: { get G() { return g; }, day: () => g.day, log: () => {}, emit: () => {} },
    Research: {
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (g.research.done[id].lv || 1) : 0,
      levelInfo: (id, lv) => {
        const arr = id === 'hrAuto' ? AUTO_LEVELS : HR_LEVELS;
        return arr[Math.max(1, Math.floor(lv || 1)) - 1] || null;
      }
    },
    RESEARCH_BY_ID: { hr: { id: 'hr', levels: HR_LEVELS }, hrAuto: { id: 'hrAuto', levels: AUTO_LEVELS } },
    Office: { staffOf: () => {}, power: () => 0, depts: () => [] },
    AC_GET: (id) => { const k = AC[String(id || '').toLowerCase()]; return k ? { id: k, short: k, cat: 'narrow', tier: 0 } : null; },
    AC_BY_ID: {},
    U: { money: (n) => '¥' + Math.round(n).toLocaleString('en-US'), esc: (s) => String(s) },
    console: console
  };
  window.window = window;
  const src = fs.readFileSync(path.join(ROOT, 'game/js/game/hr_v5.1.2.js'), 'utf8');
  const keys = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'AC_GET', 'AC_BY_ID', 'U', 'console', 'Math', 'Date', 'JSON'];
  const vals = [window, window.State, window.Research, window.RESEARCH_BY_ID, window.AC_GET, window.AC_BY_ID, window.U, console, Math, Date, JSON];
  new Function(...keys, src)(...vals);
  const HR = window.HR;
  if (opts.staff) g.hr = { migrated: true, staff: opts.staff, seq: opts.staff.length, stats: {}, policy: { benefits: {} }, marketSeed: 1 };
  else g.hr = { migrated: true, staff: [], seq: 0, stats: {}, policy: { benefits: {} } };
  return { window, g, HR };
}
function person(id, role, types) {
  return { id, name: '测' + id, role, post: 0, exp: 0, skill: 20, salary: 8000, types: types || [],
    benefits: {}, channel: 'campus', hired: 1, cutDay: 0, training: null,
    contract: { type: 'open', start: 1 } };
}

console.log('\n[机组 · 整架配组]');
ok('玩家实况：3 架同型 + 4 飞 2 客 1 机务 → 只放 1 架，2 架停飞', () => {
  const staff = [
    person('P1', 'pilot', ['C909']), person('P2', 'pilot', ['C909']),
    person('P3', 'pilot', ['C909']), person('P4', 'pilot', ['C909']),
    person('C1', 'cabin', ['C909']), person('C2', 'cabin', ['C909']),
    person('M1', 'maint', ['C909'])
  ];
  const fleet = [
    { uid: 'A1', type: 'C909', routeId: 'r1' },
    { uid: 'A2', type: 'C909', routeId: null },
    { uid: 'A3', type: 'C909', routeId: null }
  ];
  const e = makeHrEnv({ staff, fleet });
  e.HR.normalize(e.g);
  const st = e.HR.crewCover('C909');
  assert(st.n === 3 && st.cover === 1, '应只保障 1/3 架：' + JSON.stringify(st));
  near(e.HR.dispatchRatio('C909'), 1 / 3, 1e-9, '展示比例应为 1/3');
  assert(e.HR.dispatchRatio('C909', 'A1') === 1, '已指派航线的 A1 应放行');
  assert(e.HR.dispatchRatio('C909', 'A2') === 0 && e.HR.dispatchRatio('C909', 'A3') === 0,
    'A2/A3 未排进机组名单应停飞');
  const gr = e.HR.grounded();
  assert(gr.length === 1 && gr[0].cover === 1 && gr[0].n === 3,
    '停飞清单应标 cover=1/n=3：' + JSON.stringify(gr));
  const sum = e.HR.summary();
  assert(sum.dispatchCover === 1 && sum.dispatchTotal === 3 && sum.dispatchFleet === 3,
    'summary 应带可保障架数 1/3：' + JSON.stringify({ c: sum.dispatchCover, t: sum.dispatchTotal, f: sum.dispatchFleet }));
});

ok('一架飞机也必须是完整 2/2/1：2 飞 1 客 1 机务 → 不可派', () => {
  const staff = [person('P1', 'pilot', ['C909']), person('P2', 'pilot', ['C909']),
    person('C1', 'cabin', ['C909']), person('M1', 'maint', ['C909'])];
  const e = makeHrEnv({ staff, fleet: [{ uid: 'A1', type: 'C909' }] });
  e.HR.normalize(e.g);
  assert(e.HR.dispatchRatio('C909') === 0, '客舱 1/2 应整机停飞，实际 ' + e.HR.dispatchRatio('C909'));
  assert(e.HR.dispatchRatio('C909', 'A1') === 0, '逐机判定也应停飞');
  const gr = e.HR.grounded();
  assert(gr.length === 1 && gr[0].cover === 0 && gr[0].lack.some(l => l.role === 'cabin' && l.have === 1 && l.need === 2 && l.short === 1),
    '应写明缺 1 名客舱：' + JSON.stringify(gr));
});

ok('分档放行：补齐到 6 飞 4 客 2 机务 → 可保障 2/3 架', () => {
  const staff = [
    person('P1', 'pilot', ['C909']), person('P2', 'pilot', ['C909']),
    person('P3', 'pilot', ['C909']), person('P4', 'pilot', ['C909']),
    person('P5', 'pilot', ['C909']), person('P6', 'pilot', ['C909']),
    person('C1', 'cabin', ['C909']), person('C2', 'cabin', ['C909']),
    person('C3', 'cabin', ['C909']), person('C4', 'cabin', ['C909']),
    person('M1', 'maint', ['C909']), person('M2', 'maint', ['C909'])
  ];
  const fleet = [{ uid: 'A1', type: 'C909' }, { uid: 'A2', type: 'C909' }, { uid: 'A3', type: 'C909' }];
  const e = makeHrEnv({ staff, fleet });
  e.HR.normalize(e.g);
  const st = e.HR.crewCover('C909');
  assert(st.cover === 2, '应可保障 2 架（客舱 4/2=2、机务 2/1=2、飞行 6/2=3）：' + JSON.stringify({ cover: st.cover, need: st.need, have: st.have }));
  assert(e.HR.dispatchRatio('C909', 'A1') === 1 && e.HR.dispatchRatio('C909', 'A2') === 1
    && e.HR.dispatchRatio('C909', 'A3') === 0, '前两架放行、第三架停飞');
  assert(e.HR.grounded()[0].cover === 2, '停飞清单 cover 应为 2');
});

ok('未组建行政部时门槛不生效（全部可派）', () => {
  const e = makeHrEnv({ fleet: [{ uid: 'A1', type: 'C909' }, { uid: 'A2', type: 'C909' }] });
  e.g.research.done = {};
  const r = e.HR.dispatchRatio('C909');
  assert(r === 1, '未解锁行政部应返回 1，实际 ' + r);
  assert(e.HR.grounded().length === 0, '不应有停飞清单');
});

console.log('\n[机队页实时刷新]');
function loadViews(win, StateObj) {
  const src = fs.readFileSync(path.join(ROOT, 'game/js/ui/views_v5.1.2.js'), 'utf8');
  const doc = win.document;
  const keys = ['window', 'document', 'State', 'U', 'AIRPORT_BY_CODE', 'AC_NUM', 'AC_BY_ID', 'AC_GET', 'ACRender',
    'Company', 'Research', 'HR', 'Office', 'Insure', 'Tender', 'Econ', 'Pass', 'Events', 'Profile', 'Sound',
    'ModHost', 'MapView', 'App', 'Toast', 'Accident', 'Capital', 'AcMarket', 'Stock', 'Rivals', 'Union', 'World',
    'MG', 'Toy', 'Save', 'PAINT_BY_ID', 'WELFARE_RULES', 'INSURANCE_RULES', 'TENDER_RULES',
    'console', 'Math', 'Date', 'JSON', 'isFinite', 'Number', 'String', 'Object', 'Array',
    'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'parseInt', 'parseFloat'];
  const vals = keys.map(k => {
    if (k === 'window') return win;
    if (k === 'document') return doc;
    if (k === 'State') return StateObj;
    if (k === 'U') return win.U;
    if (k === 'AC_GET') return win.AC_GET;
    if (k === 'AC_BY_ID') return win.AC_BY_ID;
    if (k === 'AC_NUM') return () => 160;
    if (k === 'ACRender') return { render: () => '<svg class="ac-svg"></svg>' };
    if (k === 'AIRPORT_BY_CODE') return { CTU: { code: 'CTU' }, PEK: { code: 'PEK' } };
    if (k === 'console') return console;
    if (k === 'Math') return Math; if (k === 'Date') return Date; if (k === 'JSON') return JSON;
    if (k === 'isFinite') return isFinite; if (k === 'Number') return Number; if (k === 'String') return String;
    if (k === 'Object') return Object; if (k === 'Array') return Array;
    if (k === 'setTimeout') return setTimeout; if (k === 'clearTimeout') return clearTimeout;
    if (k === 'parseInt') return parseInt; if (k === 'parseFloat') return parseFloat;
    return undefined;
  });
  new Function(...keys, src)(...vals);
  return win.UI;
}
function mkLeaf() {
  const o = { textContent: '', innerHTML: '', style: {}, _cls: {} };
  o.classList = {
    toggle(n, on) { if (on === undefined) on = !o._cls[n]; if (on) o._cls[n] = 1; else delete o._cls[n]; },
    add(n) { o._cls[n] = 1; }, remove(n) { delete o._cls[n]; }, contains(n) { return !!o._cls[n]; }
  };
  return o;
}
function mkCard(uid) {
  const c = {
    uid, bodyHtml: '', condLeaf: mkLeaf(), leaves: {},
    getAttribute(k) { return k === 'data-uid' ? uid : null; },
    querySelector(sel) {
      const m = /data-lf="([^"]+)"/.exec(sel); if (!m) return null;
      const n = m[1];
      if (n === 'body') return c.bodyLeaf;
      if (n === 'cond') return c.condLeaf;
      if (!c.leaves[n]) c.leaves[n] = mkLeaf();
      return c.leaves[n];
    }
  };
  c.bodyLeaf = {
    get innerHTML() { return c.bodyHtml; },
    set innerHTML(v) { c.bodyHtml = v; c.leaves = {}; }
  };
  return c;
}

ok('渲染：卡片拆静态 SVG / 动态 body，带实时刷新锚点与初始 ETA', () => {
  const g = {
    hour: 101, cash: 1e9, rep: 60, subs: [],
    airline: { livery: {}, name: '测试航空', hq: 'CTU' },
    routes: [{ id: 'r1', from: 'CTU', to: 'PEK', dist: 1500, via: null, svc: 2, price: 1 }],
    fleet: [
      { uid: 'A1', type: 'C909', op: 0, mode: 'own', paint: null, status: 'flying', cond: 88.2, hours: 10, routeId: 'r1',
        flight: { routeId: 'r1', dep: 100, arr: 104, pax: 100, rev: 50000, block: 4 } },
      { uid: 'A2', type: 'C909', op: 0, mode: 'own', paint: null, status: 'idle', cond: 60, hours: 5, routeId: 'r1' }
    ]
  };
  const win = {
    U: { esc: (s) => String(s == null ? '' : s), money: (n) => '¥' + Math.round(n || 0), apLabel: () => '机场' },
    AC_GET: (id) => ({ id: 'C909', short: 'C909', mfr: 'COMAC', seats: 90, range: 3000, tier: 1 }),
    AC_BY_ID: { C909: { id: 'C909', short: 'C909', mfr: 'COMAC', seats: 90, range: 3000, tier: 1 } }
  };
  const StateObj = {
    get G() { return g; }, RETIRE_AGE: 15,
    ageOf: () => 5, fleetById: (uid) => g.fleet.filter(a => a.uid === uid)[0] || null,
    routeById: (id) => g.routes.filter(r => r.id === id)[0] || null,
    flightsPerDay: () => 3, maintCost: () => 100000, cargoVariant: () => false,
    autoMaintCfg: () => ({ on: false, threshold: 60 })
  };
  const bodyEl = { innerHTML: '' }, actEl = { innerHTML: '' };
  win.document = { getElementById: (id) => id === 'fleet-body' ? bodyEl : (id === 'fleet-act' ? actEl : null) };
  win.State = StateObj; win.window = win;
  const UI = loadViews(win, StateObj);
  UI.renderFleet();
  const html = bodyEl.innerHTML;
  assert(/data-uid="A1"/.test(html) && /data-uid="A2"/.test(html), '应渲染两张卡片');
  assert(/data-lf="cond"/.test(html) && /data-lf="body"/.test(html) && /data-lf="fly"/.test(html)
    && /data-lf="eta"/.test(html) && /data-lf="prog"/.test(html),
    '卡片应有实时刷新锚点');
  assert(/data-lf="kfly"/.test(html) && /data-lf="kcond"/.test(html) && /data-lf="cnt-flying"/.test(html)
    && /data-lf="colcnt"/.test(html), '头部应有实时计数锚点');
  assert(html.includes('180 分钟后落地') && html.includes('执飞中'), '初始状态应为飞行 180 分钟并标执飞中');
  assert(html.includes('style="display:none"'), '非在飞卡片应隐藏飞行块');
  assert(html.indexOf('ac-svg') >= 0 && html.indexOf('data-lf="body"') > html.indexOf('ac-svg'), 'SVG 应在 body 之前（静态段）');
  win._UI = UI; win._g = g; win._StateObj = StateObj;
  win._mkBody = null;
});

ok('liveFleet：每 tick 原地更新 ETA / 进度 / 机况，状态切换只重建 body 不重画 SVG', () => {
  /* 重新建环境（上一用例的闭包不共享卡片节点） */
  const g = {
    hour: 101, cash: 1e9, rep: 60, subs: [],
    airline: { livery: {}, name: '测试航空', hq: 'CTU' },
    routes: [{ id: 'r1', from: 'CTU', to: 'PEK', dist: 1500, via: null, svc: 2, price: 1 }],
    fleet: [
      { uid: 'A1', type: 'C909', op: 0, mode: 'own', paint: null, status: 'flying', cond: 88.2, hours: 10, routeId: 'r1',
        flight: { routeId: 'r1', dep: 100, arr: 104, pax: 100, rev: 50000, block: 4 } },
      { uid: 'A2', type: 'C909', op: 0, mode: 'own', paint: null, status: 'idle', cond: 60, hours: 5, routeId: 'r1' }
    ]
  };
  const win = {
    U: { esc: (s) => String(s == null ? '' : s), money: (n) => '¥' + Math.round(n || 0), apLabel: () => '机场' },
    AC_GET: (id) => ({ id: 'C909', short: 'C909', mfr: 'COMAC', seats: 90, range: 3000, tier: 1 }),
    AC_BY_ID: { C909: { id: 'C909', short: 'C909', mfr: 'COMAC', seats: 90, range: 3000, tier: 1 } }
  };
  const StateObj = {
    get G() { return g; }, RETIRE_AGE: 15,
    ageOf: () => 5, fleetById: (uid) => g.fleet.filter(a => a.uid === uid)[0] || null,
    routeById: (id) => g.routes.filter(r => r.id === id)[0] || null,
    flightsPerDay: () => 3, maintCost: () => 100000, cargoVariant: () => false,
    autoMaintCfg: () => ({ on: false, threshold: 60 })
  };
  const cardA = mkCard('A1'), cardB = mkCard('A2');
  const headLeaves = {};
  ['kfly', 'kcond', 'cnt-idle', 'cnt-flying', 'cnt-maint', 'cnt-own', 'cnt-lease', 'chip-idle', 'chip-flying',
    'chip-maint', 'chip-own', 'chip-lease', 'colcnt'].forEach(k => { headLeaves[k] = mkLeaf(); });
  const bodyEl = {
    innerHTML: '', _cards: [cardA, cardB], _leaves: headLeaves,
    querySelectorAll(sel) { return sel === '.ac-card[data-uid]' ? this._cards : []; },
    querySelector(sel) { const m = /data-lf="([^"]+)"/.exec(sel); return m ? this._leaves[m[1]] || null : null; }
  };
  const actEl = { innerHTML: '' };
  win.document = { getElementById: (id) => id === 'fleet-body' ? bodyEl : (id === 'fleet-act' ? actEl : null) };
  win.State = StateObj; win.window = win;
  const UI = loadViews(win, StateObj);

  UI.liveFleet();
  assert(cardA.bodyHtml.includes('执飞中'), '首 tick 应重建在飞卡片 body：' + cardA.bodyHtml.slice(0, 80));
  assert(cardA.leaves.eta.textContent === '180 分钟后落地', 'ETA 应更新为 180 分钟：' + cardA.leaves.eta.textContent);
  assert(cardA.leaves.prog.style.width === '25%', '进度应为 25%：' + cardA.leaves.prog.style.width);
  assert(headLeaves.kfly.textContent === '1 架在空', 'KPI 在空应为 1：' + headLeaves.kfly.textContent);
  assert(headLeaves.kcond.textContent === '74%', '平均机况 74%：' + headLeaves.kcond.textContent);
  assert(headLeaves['cnt-flying'].textContent === '1', '在飞筛选计数应为 1');
  assert(headLeaves.colcnt.textContent === '2 架在列', '在列应为 2 架');

  /* 推进 1.5 小时：ETA 90 分钟、进度 62.5%→63% */
  g.hour = 102.5;
  UI.liveFleet();
  assert(cardA.leaves.eta.textContent === '90 分钟后落地', 'ETA 应更新为 90：' + cardA.leaves.eta.textContent);
  assert(cardA.leaves.prog.style.width === '63%', '进度应为 63%：' + cardA.leaves.prog.style.width);

  /* 状态切换：A1 落地待命，A2 起飞（载客 80） */
  const A1 = g.fleet[0], A2 = g.fleet[1];
  A1.status = 'idle'; A1.flight = null;
  A2.status = 'flying'; A2.flight = { routeId: 'r1', dep: 102, arr: 104, pax: 80, rev: 40000, block: 2 };
  g.hour = 102.5;
  UI.liveFleet();
  assert(cardA.bodyHtml.includes('待命') && !cardA.bodyHtml.includes('执飞中'), 'A1 应切到待命');
  assert(cardB.bodyHtml.includes('执飞中') && cardB.bodyHtml.includes('载客 80 人'), 'A2 应切到执飞并显示新航班');
  assert(cardB.leaves.eta.textContent === '90 分钟后落地', 'A2 ETA 应为 90 分钟：' + cardB.leaves.eta.textContent);
  assert(cardB.leaves.prog.style.width === '25%', 'A2 进度应为 25%：' + cardB.leaves.prog.style.width);

  /* 机况变化：70.4 → 机况 70%、机况条 70.4% */
  A1.cond = 70.4;
  UI.liveFleet();
  assert(cardA.condLeaf.innerHTML.includes('机况 70%'), '机况小段应更新为 70%：' + cardA.condLeaf.innerHTML);
  assert(cardA.leaves.condbar.style.width === '70.4%', '机况条应为 70.4%：' + cardA.leaves.condbar.style.width);
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
