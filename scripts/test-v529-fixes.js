'use strict';
/**
 * v5.1.29 / 1.0.45 运行时回归：
 *  A. 货机没有客舱，不配乘务员：需求/配组/缺口/编制/覆盖率/并购统一按 roleNeed 计。
 *  B. 全公司姓名唯一：候选人录用、盲招、总部入职、并购挂靠都不产生重名。
 * 用最小全局桩真加载 hr / office / util 三个模块，内存存档，不碰真实玩家数据。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function near(a, b, eps, m) { if (Math.abs(a - b) > (eps || 1e-9)) throw new Error((m || '数值不符') + '：' + a + ' vs ' + b); }

/* ---------- 全局桩：机型库 ---------- */
const AC = {
  A320neo: { id: 'A320neo', short: 'A320neo', cat: 'narrow', seats: 180 },
  C909: { id: 'C909', short: 'C909', cat: 'rjet', seats: 90 },
  B777F: { id: 'B777F', short: 'B777F', cat: 'cargo', seats: 0 },
  B738F: { id: 'B738F', short: 'B738F', cat: 'cargo', seats: 0 }
};
const HR_LEVELS = [{ cap: 10, trainMul: 1 }, { cap: 16, trainMul: 0.95 }];
const AUTO_LEVELS = [{ quota: 2 }];

function makeEnv(opts) {
  opts = opts || {};
  const g = {
    day: 60, hour: 60 * 24, cash: opts.cash == null ? 5e9 : opts.cash, rep: 60,
    fleet: opts.fleet || [], routes: [{ id: 'r1' }], airline: { hq: 'CTU' },
    research: { done: { hr: { lv: 1 } } }, hr: null, office: null
  };
  const window = {
    State: {
      get G() { return g; }, day: () => g.day, log: () => {}, emit: () => {}
    },
    Research: {
      has: id => !!g.research.done[id],
      level: id => g.research.done[id] ? (g.research.done[id].lv || 1) : 0,
      levelInfo: (id, lv) => (id === 'hrAuto' ? AUTO_LEVELS : HR_LEVELS)[Math.max(1, Math.floor(lv || 1)) - 1] || null
    },
    RESEARCH_BY_ID: { hr: { levels: HR_LEVELS }, hrAuto: { levels: AUTO_LEVELS }, econ: {}, fin: {}, legal: {} },
    AC_GET: id => AC[id] || null,
    AC_BY_ID: AC,
    console, Math, Date, JSON
  };
  window.window = window;
  /* util（U.personName / U.rng / U.uniquePersonName） */
  (function () {
    const utilSrc = read('game/js/core/util_v5.1.2.js');
    /* 只取“人名”段：从 var SURNAME 到 U.uniquePersonName 结束，避免依赖 document */
    const start = utilSrc.indexOf('var SURNAME=');
    const endMark = 'U.uniquePersonName = function(g, preferred){';
    const ue = utilSrc.indexOf(endMark);
    const ueEnd = utilSrc.indexOf('\n  };', ue) + 5;
    const seg = utilSrc.slice(start, ueEnd);
    let U = { personName: null };
    const fn = new Function('U', seg + '\nreturn U;');
    U = fn(U);
    window.U = U;
  })();
  /* 姓名池可控固定，便于制造重名 */
  if (opts.fixedName) {
    window.U.personName = () => opts.fixedName;
  }
  /* hr（与 index.html 一致：先 HR 后 Office） */
  (function () {
    const src = read('game/js/game/hr_v5.1.2.js');
    const keys = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'AC_GET', 'AC_BY_ID', 'U', 'console', 'Math', 'Date', 'JSON'];
    const vals = keys.map(k => k === 'window' ? window : window[k]);
    new Function(...keys, src)(...vals);
  })();
  /* office */
  (function () {
    const src = read('game/js/game/office_v5.1.2.js');
    const keys = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'U', 'HR', 'console', 'Math', 'Date', 'JSON'];
    const vals = keys.map(k => k === 'window' ? window : (k === 'HR' ? window.HR : window[k]));
    new Function(...keys, src)(...vals);
  })();
  g.hr = { migrated: true, staff: (opts.staff || []).slice(), seq: (opts.staff || []).length,
    stats: {}, policy: { benefits: {} }, marketSeed: 1 };
  g.office = { staff: [], seq: 0, market: { month: '', cands: [] }, stats: {}, log: [] };
  window.HR.normalize(g);
  if (window.Office.normalize) window.Office.normalize(g);
  return { window, g, HR: window.HR, Office: window.Office, U: window.U };
}
function person(id, role, types) {
  return { id, name: '测' + id, role, post: 0, exp: 0, skill: 20, salary: 8000, types: types || [],
    benefits: {}, channel: 'campus', hired: 1, cutDay: 0, training: null, contract: { type: 'open', start: 1 } };
}

console.log('\n[A. 货机不要乘务员]');
ok('货机 crewCover 需求只有 飞行2 / 机务1，没有客舱', () => {
  const e = makeEnv({ fleet: [{ uid: 'F1', type: 'B777F', routeId: 'r1' }] });
  e.HR.normalize(e.g);
  const st = e.HR.crewCover('B777F');
  assert(st.n === 1 && st.need.pilot === 2 && st.need.maint === 1, '货机需求：' + JSON.stringify(st.need));
  assert(!st.need.cabin, '货机不应有客舱需求：' + JSON.stringify(st.need));
  const gr = e.HR.grounded();
  assert(gr.length === 1 && !gr[0].lack.some(l => l.role === 'cabin'), '停飞清单不应列客舱缺口：' + JSON.stringify(gr));
});

ok('货机没有客舱持照人员也能起飞（2 飞 + 1 机务足够）', () => {
  const staff = [
    person('P1', 'pilot', ['B777F']), person('P2', 'pilot', ['B777F']),
    person('M1', 'maint', ['B777F'])
  ];
  const e = makeEnv({ staff, fleet: [{ uid: 'F1', type: 'B777F', routeId: 'r1' }] });
  e.HR.normalize(e.g);
  near(e.HR.dispatchRatio('B777F'), 1, 1e-9, '货机应可全派');
  assert(e.HR.dispatchRatio('B777F', 'F1') === 1, '逐机应放行');
  assert(e.HR.grounded().length === 0, '不应停飞');
});

ok('货机缺口与一键补齐不招乘务员；客机仍按 飞2/客2/机1', () => {
  const e = makeEnv({ fleet: [{ uid: 'F1', type: 'B777F', routeId: 'r1' }] });
  e.HR.normalize(e.g);
  const def = e.HR.autoDeficit(e.g);
  assert(def.cabin === 0 && def.pilot === 2 && def.maint === 1, '缺口：' + JSON.stringify(def));
  assert(e.HR.isCargo('B777F') === true && e.HR.isCargo('A320neo') === false, '货机判定');
  assert(e.HR.roleNeed('cabin', 'B777F') === 0 && e.HR.roleNeed('cabin', 'A320neo') === 2, '岗位需求');
  const staff0 = e.g.hr.staff.length;
  e.HR.fillCrew();
  const added = e.g.hr.staff.slice(staff0);
  assert(added.length === 3 && added.every(p => p.role !== 'cabin'), '补齐应只招 2 飞 1 机务：' + JSON.stringify(added.map(p => p.role)));
});

ok('编制上限：货机按 3 席、客机按 5 席计', () => {
  const e1 = makeEnv({ fleet: [{ type: 'B777F' }, { type: 'B777F' }] });
  e1.HR.normalize(e1.g);
  near(e1.HR.capNeed(), 6, 1e-9, '2 货机应为 6 席');
  const e2 = makeEnv({ fleet: [{ type: 'A320neo' }, { type: 'B777F' }] });
  e2.HR.normalize(e2.g);
  near(e2.HR.capNeed(), 8, 1e-9, '1 客机 + 1 货机应为 8 席');
});

ok('覆盖率：只有货机时客舱覆盖按 100% 计（不拉低）', () => {
  const staff = [
    person('P1', 'pilot', ['B777F']), person('P2', 'pilot', ['B777F']),
    person('M1', 'maint', ['B777F'])
  ];
  const e = makeEnv({ staff, fleet: [{ type: 'B777F' }] });
  e.HR.normalize(e.g);
  const cov = e.HR.coverage();
  near(cov.cabin, 1, 1e-9, '货机队客舱覆盖应为 1');
  near(cov.pilot, 1, 1e-9);
});

console.log('\n[B. 全公司姓名唯一]');
ok('重复录用同一候选人自动加后缀，不再产出一百个同名', () => {
  const e = makeEnv({ fixedName: '许志鹏', fleet: [{ type: 'A320neo', routeId: 'r1' }] });
  for (let i = 0; i < 12; i++) {
    const cands = e.HR.candidates('social', 'pilot', 0);
    const r = e.HR.hire({ channel: 'social', role: 'pilot', post: 0, candidate: cands[0] });
    assert(r.ok, '第 ' + i + ' 次录用应成功：' + (r.msg || ''));
  }
  const names = e.g.hr.staff.map(p => p.name);
  const uniq = new Set(names);
  assert(uniq.size === names.length, '花名册不应有重名：' + JSON.stringify(names));
  assert(names[0] === '许志鹏' && names[1] === '许志鹏2', '后缀应从 2 递增：' + JSON.stringify(names.slice(0, 3)));
});

ok('盲招（不选候选人）也不重名', () => {
  const e = makeEnv({ fixedName: '许志鹏', fleet: [{ type: 'A320neo' }] });
  for (let i = 0; i < 6; i++) {
    const r = e.HR.hire({ channel: 'campus', role: 'cabin', post: 0 });
    assert(r.ok, '盲招应成功');
  }
  const names = e.g.hr.staff.map(p => p.name);
  assert(new Set(names).size === names.length, '盲招不应重名：' + JSON.stringify(names));
});

ok('总部入职与行政部花名册交叉查重', () => {
  const e = makeEnv({ fixedName: '许志鹏', fleet: [{ type: 'A320neo' }] });
  /* 解锁经济部，总部人才市场才会生成简历 */
  e.g.research.done.econ = { lv: 1 };
  e.HR.hire({ channel: 'campus', role: 'pilot', post: 0 });       // 行政部先占「许志鹏」
  e.Office.market(true);
  const cand = e.Office.market().cands[0];
  assert(cand, '市场应有简历');
  const before = e.g.office.staff.length;
  /* 直接把市场里的简历名字改成占用的名字，验证 O.hire 去重 */
  cand.name = '许志鹏';
  const r = e.Office.hire(cand.id);
  assert(r.ok, '总部入职应成功：' + (r.msg || ''));
  assert(e.g.office.staff.length === before + 1, '应新增一人');
  const all = e.g.hr.staff.map(p => p.name).concat(e.g.office.staff.map(p => p.name));
  assert(new Set(all).size === all.length, '跨部门不应重名：' + JSON.stringify(all));
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
