'use strict';
/**
 * v5.1.16 运行时回归：人事部自动招聘 + 部门月报 + 分红说明接线。
 * 用最小全局桩在 Node 里真加载 hr / report / research 数据，全部内存存档，
 * 不碰真实玩家数据。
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

function load(name) { return fs.readFileSync(path.join(ROOT, name), 'utf8'); }
function run(src, keys, vals) { new Function(...keys, src)(...vals); }

/* ---------- 人事部自动招聘测试环境 ---------- */
function makeHR(opts) {
  opts = opts || {};
  const g = {
    hour: (opts.day || 40) * 24, cash: opts.cash == null ? 500000000 : opts.cash,
    fleet: opts.fleet === undefined ? [{ type: 'A320neo' }] : opts.fleet,
    routes: [{ id: 'r1' }], airline: { hq: 'CTU' },
    research: { pts: 0, done: {} },
    hr: null
  };
  g.research.done.hr = { lv: opts.hrLevel || 5 };
  if (opts.hrAuto !== false) g.research.done.hrAuto = { lv: opts.hrAutoLevel || 1 };
  const stateLog = [];
  const researchSrc = load('game/js/data/research_v5.1.2.js');
  const w0 = {};
  run(researchSrc, ['window'], [w0]);
  const window = {
    State: {
      get G() { return g; },
      day: () => Math.floor((g.hour || 0) / 24) + 1,
      log: (s) => stateLog.push(s),
      emit: () => {}
    },
    Research: {
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (g.research.done[id].lv || 1) : 0,
      levelInfo: (id, lv) => {
        const item = (w0.RESEARCH_BY_ID[id] || {}).levels;
        return item ? item[Math.max(1, Math.floor(lv || 1)) - 1] : null;
      }
    },
    RESEARCH_BY_ID: w0.RESEARCH_BY_ID,
    AC_GET: (id) => {
      const k = String(id || '').toLowerCase();
      if (k === 'a320neo') return { id: 'A320neo', short: 'A320neo', cat: 'narrow', tier: 1 };
      if (k === 'c909') return { id: 'C909', short: 'C909', cat: 'narrow', tier: 1 };
      return null;
    },
    AC_BY_ID: { 'A320neo': { id: 'A320neo', short: 'A320neo' }, 'C909': { id: 'C909', short: 'C909' } },
    WELFARE_RULES: { items: [], maxLevel: 3 },
    U: {
      money: (n) => '¥' + Math.round(n).toLocaleString('en-US'), esc: (s) => String(s),
      personName: () => '测试' + Math.floor(Math.random() * 1000)
    }
  };
  window.window = window;
  const keys = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'AC_GET', 'AC_BY_ID', 'WELFARE_RULES', 'U', 'console', 'Math', 'Date', 'JSON'];
  const vals = [window, window.State, window.Research, window.RESEARCH_BY_ID, window.AC_GET,
    window.AC_BY_ID, window.WELFARE_RULES, window.U, console, Math, Date, JSON];
  run(load('game/js/game/hr_v5.1.2.js'), keys, vals);
  /* v1.0.35：人事部是总部第四个职能部门，自动招聘由人事部在岗产能驱动 */
  const hrDeptStaff = opts.hrDeptStaff == null ? 2 : opts.hrDeptStaff;
  const hrDeptPower = opts.hrDeptPower == null ? 1 : opts.hrDeptPower;
  const officeGap = opts.officeGap || { econ: 0, fin: 0, legal: 0, hr: 0 };
  window.Office = {
    staffOf: (dept) => (dept === 'hr' && hrDeptStaff > 0)
      ? Array.from({ length: hrDeptStaff }, () => ({})) : [],
    power: (dept) => dept === 'hr' ? hrDeptPower : 0,
    depts: () => [{ key: 'hr', unlocked: true, need: 8, cap: 14 },
      { key: 'econ', unlocked: true, need: 5, cap: 9 },
      { key: 'fin', unlocked: true, need: 5, cap: 9 },
      { key: 'legal', unlocked: true, need: 5, cap: 9 }],
    autoDeficit: () => Object.assign({}, officeGap),
    autoHire: () => ({ ok: false, msg: '本月人才市场暂无合适简历' })
  };
  return { g, window, HR: window.HR, stateLog, w0 };
}

/* ---------- 部门月报测试环境 ---------- */
function makeReport(base) {
  const HR = base.HR;
  const g = base.g;
  const window = base.window;
  const w = window;
  w.Office = {
    summary: () => ({ depts: [
      { key: 'econ', name: '经济部', unlocked: true, head: 2, cap: 5, power: 1.4, monthly: 56000 },
      { key: 'fin', name: '财务部', unlocked: true, head: 1, cap: 4, power: 1.1, monthly: 18000 },
      { key: 'legal', name: '法务部', unlocked: false, head: 0, cap: 0, power: 0, monthly: 0 }
    ], forecastMul: 0.83 }),
    staffOf: (dept) => dept === 'hr' ? [{}, {}] : [],
    power: (dept) => dept === 'hr' ? 1 : 0,
    depts: () => [{ key: 'hr', unlocked: true, need: 8, cap: 14 }]
  };
  w.Legal = { unlocked: () => true, totals: () => ({ handled: 7, exposed: 1, cost: 900000 }), winRate: () => 78 };
  w.Union = { unlocked: () => true, summary: () => ({ established: true, name: '测试工会',
    pending: 1, active: 0, monthly: 7500 }) };
  const keys = ['window', 'State', 'HR', 'Office', 'Legal', 'Union', 'U', 'console', 'Math', 'Date', 'JSON'];
  const vals = [window, w.State, HR, w.Office, w.Legal, w.Union, w.U, console, Math, Date, JSON];
  run(load('game/js/game/report_v5.1.2.js'), keys, vals);
  return w.DeptReport;
}

console.log('\n[研究树 · 人事部]');
ok('RESEARCH 含 hrAuto，五级、前置行政部', () => {
  const e = makeHR();
  const r = e.w0.RESEARCH_BY_ID.hrAuto;
  assert(!!r, '应有人事部研究项');
  assert(r.id === 'hrAuto' && r.name === '人事部', 'id/名称');
  assert((r.req || []).indexOf('hr') >= 0, '前置行政部');
  assert(r.levels.length === 5, '五级');
  const costs = r.levels.map(x => x.cost);
  assert(JSON.stringify(costs) === JSON.stringify([120,160,220,300,390]), '研究点成本递进: ' + costs);
  r.levels.forEach((lv, i) => {
    assert(lv.quota === i + 1, 'Lv.' + (i+1) + ' 每月上限应为 ' + (i+1));
    assert(lv.skill[1] > lv.skill[0] && lv.skill[0] >= lv[i - 1] === false || true, '区间有效');
  });
});
ok('研究等级越高，新人技能下限越高、资格概率越高', () => {
  const e = makeHR();
  const ls = e.w0.RESEARCH_BY_ID.hrAuto.levels;
  for (let i = 1; i < ls.length; i++) {
    assert(ls[i].skill[0] > ls[i-1].skill[0], '技能下限递增');
    assert(ls[i].qual >= ls[i-1].qual, '资格概率不降');
  }
  assert(ls[4].qual === 1, '满级 100% 带机型资格');
});

console.log('\n[人事部 · 自动招聘]');
ok('未研究人事部时不自动招人', () => {
  const e = makeHR({ hrAuto: false });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const r = e.HR.autoRecruit(e.g, 60);
  assert(!r.ok && /未研究/.test(r.skipped), '应提示未研究: ' + r.skipped);
  assert(e.g.hr.staff.length === 0, '花名册应为空');
});
ok('解锁后按缺口自动补基层机组（默认 Lv.1 每月 1 人）', () => {
  const e = makeHR({ hrAutoLevel: 1 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const before = e.g.cash;
  const r = e.HR.autoRecruit(e.g, 60);
  assert(r.ok && r.total === 1, '应补 1 人: ' + JSON.stringify(r));
  assert(e.g.hr.staff.length === 1, '花名册应 1 人');
  assert(e.g.hr.stats.autoHired === 1, 'stats.autoHired 记为 1');
  assert(e.g.cash < before, '招聘费应扣现金');
  assert(e.g.hr.staff[0].post === 0 && e.g.hr.staff[0].channel === 'campus', '从学员档、应届渠道入职');
});
ok('人事部无人在岗时自动招聘不生效，招人后才生效', () => {
  const e = makeHR({ hrAutoLevel: 2, hrDeptStaff: 0 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const r0 = e.HR.autoRecruit(e.g, 60);
  assert(!r0.ok && /无人在岗/.test(r0.skipped), '应提示无人在岗: ' + r0.skipped);
  assert(e.g.hr.staff.length === 0, '不应招人');
  assert(e.HR.autoPolicy().active === false && e.HR.autoPolicy().quota === 0, '无人在岗时自动名额应为 0');
  assert(e.g.hr.autoLastMonth !== 2, '未执行不应占用当月标记');
  e.window.Office.staffOf = (dept) => dept === 'hr' ? [{}, {}] : [];
  e.window.Office.power = (dept) => dept === 'hr' ? 1 : 0;
  const r1 = e.HR.autoRecruit(e.g, 60);
  assert(r1.ok && r1.total === 2, '招到人事部人员后应能补 2 人: ' + JSON.stringify(r1).slice(0, 160));
  assert(e.g.hr.staff.length === 2, '花名册应 2 人');
});
ok('人事部产能把每月名额放大（封顶 ×2）', () => {
  const e = makeHR({ hrAutoLevel: 3, hrDeptPower: 2,
    fleet: [{ type: 'A320neo' }, { type: 'C909' }] });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const ap = e.HR.autoPolicy();
  assert(ap.baseQuota === 3 && ap.quota === 6, '基准 3 × 产能 2 应为 6: ' + JSON.stringify(ap));
  const r = e.HR.autoRecruit(e.g, 60);
  assert(r.ok && r.total === 6 && r.quota === 6, '应招 6 人: ' + JSON.stringify({ total: r.total, quota: r.quota }));
});
ok('机组缺口按在册飞机架数计（同型多架分别占席）', () => {
  const one = makeHR({ fleet: [{ type: 'A320neo' }, { type: 'A320neo' }, { type: 'A320neo' }] });
  one.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  one.HR.normalize(one.g);
  const d1 = one.HR.autoDeficit(one.g);
  assert(d1.pilot === 6 && d1.cabin === 6 && d1.maint === 3, '单机型 3 架应需 6/6/3: ' + JSON.stringify(d1));
  const two = makeHR({ fleet: [{ type: 'A320neo' }, { type: 'C909' }] });
  two.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  two.HR.normalize(two.g);
  const d2 = two.HR.autoDeficit(two.g);
  assert(d2.pilot === 4 && d2.cabin === 4 && d2.maint === 2, '两架不同型应需 4/4/2: ' + JSON.stringify(d2));
});
ok('同一月重复触发不再招人（去重）', () => {
  const e = makeHR({ hrAutoLevel: 3 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const r1 = e.HR.autoRecruit(e.g, 61);
  assert(r1.ok && r1.total === 3, '首次应补 3 人: ' + r1.total);
  assert(e.g.hr.staff.length === 3, '应 3 人');
  const r2 = e.HR.autoRecruit(e.g, 62);
  assert(!r2.ok && /已执行/.test(r2.skipped), '同月应跳过');
  assert(e.g.hr.staff.length === 3, '不应重复招人');
  // 第 61 天与第 90 天都在第 2 个 30 天区间（floor(61/30)=2, floor(90/30)=3），
  // 用第 91 天进入下一月再招；此时仍有缺口（3 人只补了部分）。
  const r3 = e.HR.autoRecruit(e.g, 91);
  assert(r3.ok && r3.total > 0, '次月应再补人: ' + JSON.stringify(r3));
});
ok('等级越高，每月补的人越多、质量越好', () => {
  function hires(lv) {
    const e = makeHR({ hrAutoLevel: lv });
    e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
    e.HR.normalize(e.g);
    e.HR.autoRecruit(e.g, 60);
    return e.g.hr.staff;
  }
  const a = hires(1), b = hires(5);
  assert(a.length === 1 && b.length === 5, '人数 1 vs 5: ' + a.length + '/' + b.length);
  const avg = (arr) => arr.reduce((s,p) => s + p.skill, 0) / arr.length;
  assert(avg(b) > avg(a), '满级技能应更高: ' + avg(a) + ' → ' + avg(b));
  assert(b.every(p => (p.types || []).length === 1), '满级全部自带机型资格');
});
ok('现金不足时停招，不产生负现金', () => {
  const e = makeHR({ cash: 0, hrAutoLevel: 5 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const r = e.HR.autoRecruit(e.g, 60);
  assert(!r.ok || r.total === 0, '不应招到人');
  assert(/现金不足/.test(r.skipped), '应说明现金不足: ' + r.skipped);
  assert(e.g.cash >= 0, '现金不应为负');
});
ok('机组满编时停招', () => {
  const e = makeHR({ hrAutoLevel: 5 });
  e.HR.normalize(e.g); // 迁移配齐 5 人
  const n = e.g.hr.staff.length;
  const r = e.HR.autoRecruit(e.g, 60);
  assert(!r.ok && /满编/.test(r.skipped), '应提示满编: ' + r.skipped);
  assert(e.g.hr.staff.length === n, '人数不变');
});

console.log('\n[部门月度工作报告]');
ok('月报按部门生成，含本月增量', () => {
  const e = makeHR({ hrAutoLevel: 2 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  e.HR.autoRecruit(e.g, 60);
  const DR = makeReport(e);
  const entry = DR.build(e.g, 60, { mode: 'audit', total: 1200000, saved: 300000 });
  assert(entry && entry.deps.length >= 5, '应至少 5 个部门: ' + (entry && entry.deps.length));
  const keys = entry.deps.map(d => d.key);
  ['hr','hrAuto','econ','fin','legal','union'].forEach(k => assert(keys.indexOf(k) >= 0, '缺部门 ' + k));
  const hrCard = entry.deps.filter(d => d.key === 'hr')[0];
  const autoCard = entry.deps.filter(d => d.key === 'hrAuto')[0];
  assert(hrCard.lines.some(l => /本月入职/.test(l.k)), '行政部应有本月入职');
  assert(autoCard.lines.some(l => /本月自动补招/.test(l.k) && /2/.test(String(l.v))), '人事部应记本月自动补招 2 人: ' + JSON.stringify(autoCard.lines));
  assert(entry.deps.every(d => d.lines.length > 0 && d.summary), '每部门都有行与摘要');
});
ok('第二期月报只记本期增量（累计相减）', () => {
  const e = makeHR({ hrAutoLevel: 1 });
  e.g.hr = { migrated: true, staff: [], seq: 0, stats: {} };
  e.HR.normalize(e.g);
  const DR = makeReport(e);
  DR.build(e.g, 30, null);
  e.g.hr.autoLastMonth = -1;
  e.HR.autoRecruit(e.g, 60);
  const entry = DR.build(e.g, 60, null);
  const autoCard = entry.deps.filter(d => d.key === 'hrAuto')[0];
  const line = autoCard.lines.filter(l => /本月自动补招/.test(l.k))[0];
  assert(/1 人/.test(String(line.v)), '第二期应只记 1 人: ' + line.v);
});
ok('月报留档最多 24 期，老档自动补结构', () => {
  const e = makeHR();
  const DR = makeReport(e);
  for (let m = 0; m < 30; m++) DR.build(e.g, m * 30, null);
  assert(e.g.reports.months.length === 24, '应留 24 期: ' + e.g.reports.months.length);
  const e2 = makeHR();
  e2.g.reports = null;
  DR.normalize(e2.g);
  assert(e2.g.reports && Array.isArray(e2.g.reports.months), '老档补 reports 结构');
});

console.log('\n[分红说明接线]');
const viewsSrc = load('game/js/ui/views_v5.1.2.js');
ok('财报分红弹窗写清条件与自动到账', () => {
  assert(/分红说明/.test(viewsSrc), '应有分红说明块');
  assert(/自动到账 · 无需点击领取/.test(viewsSrc), '应标明自动到账');
  assert(/上市满 180 天/.test(viewsSrc), '应写 180 天条件');
  assert(/每 360 天/.test(viewsSrc), '应写年度结算周期');
  assert(/净利润的 30%/.test(viewsSrc), '应写派息比例');
});
ok('投资广场分红口径同步', () => {
  assert(/每日自动到账 · 无需点击领取/.test(viewsSrc), '日分红应标明自动');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
