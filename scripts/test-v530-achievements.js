'use strict';
/**
 * v5.1.30 / 1.0.46 回归：成就系统完善
 *  A. 成就去重、重命名不破坏老存档 id。
 *  B. 进度/日期：achProgress 给出 cur/max/pct/day；解锁记录 achAt；读档归一化。
 *  C. 触发时机：玩家操作（emit fleet/routes/hr…）即时检查，读档静默补判。
 *  D. UI：总部摘要 + 成就殿堂弹窗 + 进度条 + 动作分发。
 * 全部用最小全局桩真加载 state 模块，内存存档，不碰真实玩家数据。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }

const stateSrc = read('game/js/game/state_v5.1.2.js');

function makeSB(g) {
  const sb = { console, Math, Date, JSON, String, Number, Object, Array, isFinite, parseInt, parseFloat };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(stateSrc, sb);
  sb.AC_BY_ID = { X: { id: 'X', short: 'X', price: 1e8, seats: 150, cat: 'narrow' } };
  sb.U = { rand: () => 4, money: n => '¥' + Math.round(n), esc: s => String(s) };
  sb.Research = { has: () => false };
  if (g) sb.State.G = g;
  return sb;
}
function baseG() {
  return {
    v: 4, hour: 30 * 24, cash: 2e8, rep: 50,
    airline: { name: '自测航司' }, fleet: [], routes: [], subs: [], loans: [],
    achievements: [], achAt: {}, log: [], stats: { flights: 0, pax: 0, tax: 0 },
    research: { done: {} }, tutorial: { v: 3, done: [] },
    finance: { daily: [], months: [], today: { rev: 0, cost: 0 } },
    settings: { speed: 1 }, seq: {}, service: {}
  };
}

/* ---------- A. 去重与数据完整性 ---------- */
ok('成就 id / 显示名唯一，无重复', () => {
  const sb = makeSB();
  const ids = sb.State.ACH.map(a => a.id);
  const names = sb.State.ACH.map(a => a.name);
  assert(new Set(ids).size === ids.length, 'id 重复：' + ids.filter((x, i) => ids.indexOf(x) !== i));
  assert(new Set(names).size === names.length, '显示名重复：' + names.filter((x, i) => names.indexOf(x) !== i));
});

ok('每条成就都有分类且分类表覆盖', () => {
  const sb = makeSB();
  const cats = sb.State.ACH_CATS.map(c => c.id);
  sb.State.ACH.forEach(a => assert(cats.indexOf(a.cat) >= 0, a.id + ' 分类 ' + a.cat + ' 不在表中'));
});

ok('rich=1 亿 / billion=10 亿，阈值分层不再等价', () => {
  const sb = makeSB();
  const rich = sb.State.ACH.filter(a => a.id === 'rich')[0];
  const billion = sb.State.ACH.filter(a => a.id === 'billion')[0];
  assert(rich && billion, '两个资产成就都要存在');
  const g = baseG();
  g.cash = 2e8;
  sb.State.G = g;
  assert(rich.check(g) === true && billion.check(g) === false, '2 亿应解锁 1 亿、不解锁 10 亿');
  g.cash = 1.2e9;
  assert(rich.check(g) === true && billion.check(g) === true, '12 亿应两个都解锁');
});

ok('新成就（法人/保险/抵扣/教学/安全）存在且判定可用', () => {
  const sb = makeSB();
  ['corp', 'insure', 'vat', 'tutorAll', 'safe1000'].forEach(id =>
    assert(sb.State.ACH.some(a => a.id === id), '缺少成就 ' + id));
  const g = baseG();
  g.insure = { licensed: true };
  g.fleet = [{ uid: 'a', type: 'X', vatUsed: 1000 }];
  g.tutorial.done = new Array(26).fill(0).map((_, i) => 'L' + i);
  g.stats.flights = 1000;
  assert(sb.State.ACH.filter(a => a.id === 'insure')[0].check(g) === true, '保险持牌判定');
  assert(sb.State.ACH.filter(a => a.id === 'vat')[0].check(g) === true, '进项抵扣判定');
  assert(sb.State.ACH.filter(a => a.id === 'tutorAll')[0].check(g) === true, '教学全通判定');
  assert(sb.State.ACH.filter(a => a.id === 'safe1000')[0].check(g) === true, '平安万班判定');
});

/* ---------- B. 进度与日期 ---------- */
ok('achProgress 返回 cur/max/pct，已达成记录 day', () => {
  const sb = makeSB();
  const g = baseG();
  g.fleet = new Array(4).fill(0).map((_, i) => ({ uid: 'a' + i, type: 'X' }));
  g.achievements = ['first'];
  g.achAt = { first: 7 };
  const p = sb.State.achProgress('ten', g);
  assert(p && p.cur === 4 && p.max === 10 && p.pct === 40, '进度不对：' + JSON.stringify(p));
  const done = sb.State.achProgress('first', g);
  assert(done.got === true && done.day === 7, '已达成日期不对：' + JSON.stringify(done));
  assert(sb.State.achProgress('not-exist', g) === null, '未知 id 应返回 null');
});

ok('老存档无 achAt 时不报错，日期为空', () => {
  const sb = makeSB();
  const g = baseG();
  g.achievements = ['first'];
  delete g.achAt;
  const p = sb.State.achProgress('first', g);
  assert(p && p.got === true && p.day === null, '老档日期应为空：' + JSON.stringify(p));
});

ok('布尔型成就 max=0 时 pct 按达成/未达成给 100/0', () => {
  const sb = makeSB();
  const g = baseG();
  g.achievements = ['corp'];
  const done = sb.State.achProgress('corp', g);
  const todo = sb.State.achProgress('insure', g);
  assert(done.pct === 100 && todo.pct === 0, '布尔成就百分比不对：' + done.pct + '/' + todo.pct);
});

ok('读档归一化补齐 achAt 字段，不动已有成就', () => {
  const sb = makeSB();
  const g = baseG();
  g.achievements = ['first', 'ten'];
  delete g.achAt;
  sb.Save = { read: () => ({ data: JSON.parse(JSON.stringify(g)), from: 'main', recovered: false }) };
  const loaded = sb.State.load(1);
  assert(loaded && loaded.achAt && typeof loaded.achAt === 'object', '读档应补齐 achAt 对象');
  assert(loaded.achievements.indexOf('first') >= 0 && loaded.achievements.indexOf('ten') >= 0,
    '已有成就不能被清掉');
});

/* ---------- C. 触发时机 ---------- */
ok('玩家操作后立即检查：买满 10 架 / 开满 10 条航线', () => {
  const sb = makeSB();
  const g = baseG();
  g.fleet = new Array(10).fill(0).map((_, i) => ({ uid: 'a' + i, type: 'X' }));
  g.routes = new Array(10).fill(0).map((_, i) => ({ id: 'r' + i }));
  sb.State.G = g;
  sb.State.emit('fleet');
  assert(g.achievements.indexOf('ten') >= 0, '买满 10 架应即时解锁十架机队');
  sb.State.emit('routes');
  assert(g.achievements.indexOf('route10') >= 0, '开满 10 条航线应即时解锁网络初成');
});

ok('Silent 检查不弹 Toast，正常检查弹 Toast', () => {
  const sb = makeSB();
  let toasts = 0;
  sb.Toast = { show: () => { toasts++; } };
  const g = baseG();
  g.stats.flights = 1;
  sb.State.G = g;
  sb.State.checkAchievements(true);
  assert(g.achievements.indexOf('first') >= 0, '静默补判应解锁首航');
  assert(toasts === 0, '静默检查不应弹窗，实际 ' + toasts);
  const g2 = baseG();
  g2.cash = 1e6;                 // 避免同时触发 1 亿资产成就，确保只解锁「首航」
  g2.stats.flights = 1;
  sb.State.G = g2;
  sb.State.checkAchievements();
  assert(toasts === 1, '正常解锁应弹一次窗，实际 ' + toasts);
});

ok('成就事件不会递归触发成就检查', () => {
  const sb = makeSB();
  const g = baseG();
  g.stats.flights = 1;
  sb.State.G = g;
  let calls = 0;
  const real = sb.State.checkAchievements;
  sb.State.checkAchievements = function(s){ calls++; return real(s); };
  sb.State.emit('achievement');
  assert(calls === 0, 'achievement 事件不应触发检查，实际 ' + calls);
});

/* ---------- D. UI 与称号 ---------- */
ok('称号表覆盖全部成就，且显示名不重复', () => {
  const sb = makeSB();
  const titleSrc = read('game/js/game/profile_v5.1.2.js');
  const achTitles = (titleSrc.match(/ach\s*:\s*'([^']+)'/g) || [])
    .map(s => s.match(/'([^']+)'/)[1]);
  const missing = sb.State.ACH.map(a => a.id).filter(id => achTitles.indexOf(id) < 0);
  assert(missing.length === 0, '无称号的成就：' + JSON.stringify(missing));
  const names = (titleSrc.match(/name\s*:\s*'([^']+)'\s*,\s*ach/g) || [])
    .map(s => s.match(/'([^']+)'/)[1]);
  assert(new Set(names).size === names.length, '称号名重复：' + JSON.stringify(names));
});

ok('成就 UI 有入口、殿堂弹窗、进度条与动作分发', () => {
  const views = read('game/js/ui/views_v5.1.2.js');
  const app = read('game/js/app_v5.1.2.js');
  const css = read('game/css/app_v5.1.2.css');
  assert(/UI\.openAchievements\s*=/.test(views), '缺少成就殿堂弹窗');
  assert(/data-act="ach-open"/.test(views), '缺少成就入口按钮');
  assert(/case 'ach-open'/.test(app), '缺少 ach-open 动作分发');
  assert(/\.ach-bar/.test(css) && /\.ach-grid/.test(css), '缺少成就样式');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
