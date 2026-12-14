'use strict';
/**
 * v5.1.9 回归测试（全内存桩，不碰真实存档）：
 *   1) 人名：不再清一色两个字，单/双字名与复姓都会出现，且同种子可复现；
 *   2) 人才市场：部门在本月中途解锁时自动补录，补录幂等且有每月上限；
 *   3) 竞争航司：开局 8–12 家，座位份额可算；
 *   4) 反垄断：前 2 家免申报，第 3 家起要申报；没法务部直接驳回；被否罚款 + 冷却。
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

/* ---------- 造一个最小游戏世界 ---------- */
function makeEnv(opts) {
  opts = opts || {};
  const airports = [];
  for (let i = 0; i < 28; i++) {
    airports.push({
      c: 'A' + String(i).padStart(2, '0'), city: '城市' + i, name: '机场' + i,
      t: i < 5 ? 1 : 2, lat: 20 + (i % 12) * 2.4, lon: 100 + Math.floor(i / 12) * 7.5
    });
  }
  const airportByCode = {};
  airports.forEach(a => { airportByCode[a.c] = a; });
  const aircraft = [
    { id: 'AC1', short: 'A320', seats: 180, range: 3300, price: 6e7, cat: 'narrow', tier: 2, lease: 3e5, upkeep: 2e4 },
    { id: 'AC2', short: 'A330', seats: 290, range: 8000, price: 1.6e8, cat: 'wide', tier: 3, lease: 9e5, upkeep: 6e4 },
    { id: 'AC3', short: 'C909', seats: 90, range: 2200, price: 2.4e7, cat: 'rjet', tier: 1, lease: 1.2e5, upkeep: 9e3 }
  ];
  const acById = {};
  aircraft.forEach(a => { acById[a.id] = a; });

  const g = {
    day: 200, hour: 4800, cash: 3000000000, rep: 55, op: 0,
    airline: { name: '测试航空', code: 'TS', hq: 'A00', callsign: 'TEST' },
    fleet: [{ uid: 'A1', type: 'AC1', mode: 'own', op: 0 }],
    routes: [{ id: 'R1', from: 'A00', to: 'A01', op: 0, mature: 1 }],
    subs: [], seq: { ac: 10, route: 10 },
    research: { done: opts.research || {} },
    office: null, rivals: null, rivalAcq: [], antitrust: null, log: []
  };

  const logs = [];
  const listeners = {};
  const win = {
    State: {
      get G() { return g; },
      day: () => g.day,
      log: (msg, kind) => logs.push({ msg, kind }),
      emit: (ev) => { (listeners[ev] || []).forEach(fn => fn()); }
    },
    Research: {
      has: (id) => !!(g.research.done && g.research.done[id]),
      level: (id) => (g.research.done && g.research.done[id]) ? (g.research.done[id].lv || 1) : 0
    },
    ResearchData: {},
    AIRPORTS: airports,
    AIRPORT_BY_CODE: airportByCode,
    AIRCRAFT: aircraft,
    AC_BY_ID: acById,
    AC_GET: (id) => acById[id] || null,
    World: {
      routeDemand: (a, b) => ({ demand: Math.max(200, 2400 - Math.round(Math.abs(a.lat - b.lat) * 8)), intl: false })
    },
    Livery: {
      random: () => ({ base: '#223344' }),
      base: () => ({ base: '#223344' }),
      clone: (x) => Object.assign({}, x || {})
    },
    MapView: { refresh: () => {} },
    console: console
  };
  win.window = win;

  const keys = ['window', 'State', 'Research', 'ResearchData', 'AIRPORTS', 'AIRPORT_BY_CODE',
    'AIRCRAFT', 'AC_BY_ID', 'AC_GET', 'World', 'Livery', 'MapView',
    'U', 'Office', 'Rivals', 'Company', 'HR',
    'console', 'Math', 'Date', 'JSON'];

  const BUILTIN = { console: console, Math: Math, Date: Date, JSON: JSON };
  function load(rel) {
    const src = fs.readFileSync(path.join(ROOT, 'game/js/' + rel), 'utf8');
    /* 每次加载都重新取值：后加载的模块能看到前面挂到 window 上的 U / Office / Rivals */
    const vals = keys.map(k => (k in BUILTIN) ? BUILTIN[k] : win[k]);
    new Function(...keys, src)(...vals);
  }
  load('core/util_v5.1.2.js');
  load('game/office_v5.1.2.js');
  load('game/rivals_v5.1.2.js');
  load('game/company_v5.1.2.js');

  return { win, g, logs, U: win.U, Office: win.Office, Rivals: win.Rivals, Company: win.Company };
}

/* ---------- 1. 人名 ---------- */
console.log('\n[人名]');
ok('姓名不再是清一色两个字', () => {
  const e = makeEnv();
  const rnd = e.U.rng('name-check');
  const len = { 2: 0, 3: 0, 4: 0 };
  const sample = [];
  for (let i = 0; i < 400; i++) {
    const n = e.U.personName(rnd);
    len[n.length] = (len[n.length] || 0) + 1;
    if (sample.length < 6) sample.push(n);
  }
  assert(len[3] > 180, '三字名应占多数，实际 ' + JSON.stringify(len) + ' 例：' + sample.join('、'));
  assert(len[2] > 0, '仍应保留少量两字名');
  assert(len[4] > 0, '应出现复姓四字名');
  assert(sample.every(n => n.length >= 2 && n.length <= 4), '长度应在 2–4 之间');
});

ok('同种子姓名可复现', () => {
  const e = makeEnv();
  const a = e.U.rng('seed-x');
  const b = e.U.rng('seed-x');
  for (let i = 0; i < 20; i++) {
    assert(e.U.personName(a) === e.U.personName(b), '同种子第 ' + i + ' 个名字应相同');
  }
});

/* ---------- 2. 人才市场补录 ---------- */
console.log('\n[人才市场·中途解锁]');
ok('市场先生成、部门后解锁 → 自动补录', () => {
  const e = makeEnv();               // 初始没有任何研究
  e.Office.market(true);             // 本月市场在未解锁时生成
  assert(e.Office.market().cands.length === 0, '未解锁时不应有简历');
  e.g.research.done.econ = { lv: 2 };  // 中途解锁经济部（财务部同源）
  const mv = e.Office.marketView();
  const fin = mv.depts.filter(d => d.key === 'fin')[0];
  const econ = mv.depts.filter(d => d.key === 'econ')[0];
  assert(fin.unlocked && fin.count > 0, '财务部补录后应有简历，实际 ' + fin.count);
  assert(econ.count > 0, '经济部补录后应有简历，实际 ' + econ.count);
  assert(fin.hired === 0, '补录不应凭空塞人');
});

ok('补录幂等：重复打开不无限堆简历', () => {
  const e = makeEnv();
  e.Office.market(true);
  e.g.research.done.econ = { lv: 2 };
  const first = e.Office.marketView().depts.filter(d => d.key === 'fin')[0].count;
  const second = e.Office.marketView().depts.filter(d => d.key === 'fin')[0].count;
  assert(first === second, '两次打开简历数应一致：' + first + ' vs ' + second);
});

ok('每个部门每月最多补录两批', () => {
  const e = makeEnv();
  e.Office.market(true);
  e.g.research.done.econ = { lv: 2 };
  e.Office.marketView();                       // 第一批
  let m = e.Office.market();
  m.cands = (m.cands || []).filter(c => c.dept !== 'fin');   // 模拟被招空
  const r1 = e.Office.supplementMarket('fin');
  m.cands = (m.cands || []).filter(c => c.dept !== 'fin');
  const r2 = e.Office.supplementMarket('fin');
  m.cands = (m.cands || []).filter(c => c.dept !== 'fin');
  const r3 = e.Office.supplementMarket('fin');
  assert(r1 > 0 || r2 > 0, '前两次应能补到人');
  assert(r3 === 0, '第三批应被拦截，实际补了 ' + r3 + ' 份');
});

/* ---------- 3. 竞争航司数量与份额 ---------- */
console.log('\n[竞争航司]');
ok('开局铺 8–12 家，而不是 5–6 家', () => {
  const e = makeEnv();
  e.Rivals.normalize(e.g);
  const n = e.g.rivals.length;
  assert(n >= 8 && n <= 12, '对手数量应在 8–12，实际 ' + n);
  const big = e.g.rivals.filter(r => r.scale >= 0.8).length;
  const small = e.g.rivals.filter(r => r.scale < 0.55).length;
  assert(big >= 1, '应有大公司');
  assert(small >= 1, '应有小公司');
  assert(e.g.rivals.every(r => r.routes.length >= 1), '每家开局至少一条航线');
});

ok('座位份额按玩家/对手机队计算', () => {
  const e = makeEnv();
  e.g.fleet = [{ uid: 'A1', type: 'AC1' }];                 // 180 座
  e.g.rivals = [
    { id: 'RV0', fleet: [{ type: 'AC1', n: 2 }], routes: [], hq: 'A01', rep: 40, scale: 0.8, name: '甲' },
    { id: 'RV1', fleet: [{ type: 'AC3', n: 2 }], routes: [], hq: 'A02', rep: 30, scale: 0.5, name: '乙' }
  ];
  const share = e.Rivals.share(e.g);                        // 180 / (180+360+180) = 0.25
  assert(Math.abs(share - 0.25) < 0.001, '份额应约 25%，实际 ' + share);
});

/* ---------- 4. 反垄断 ---------- */
console.log('\n[反垄断]');
function makeRival(i) {
  return {
    id: 'RV' + i, name: '测试对手' + i, code: 'T' + i, callsign: 'T' + i,
    hq: 'A0' + (i + 1), rep: 40, scale: 0.6, since: 10,
    fleet: [{ type: 'AC1', n: 1 }],
    routes: [{ from: 'A0' + (i + 1), to: 'A00', dist: 600, demand: 900 }],
    livery: { base: '#334455' }
  };
}
function prepare(acquired, legal) {
  const e = makeEnv();
  e.g.research.done.econ = { lv: 2 };
  if (legal) e.g.research.done.legal = { lv: 3 };   // 法务部要先有研究才可能有人
  e.g.rivals = [makeRival(0), makeRival(1), makeRival(2)];
  e.g.rivalAcq = [];
  for (let i = 0; i < acquired; i++) e.g.rivalAcq.push({ id: 'RV' + i, price: 1 });
  if (legal) {
    e.g.office = {
      staff: [{ id: 'O1', dept: 'legal', post: 2, edu: 'phd', skill: 85, salary: 68000, wanted: 68000, benefits: {} }],
      seq: 1, log: [], stats: {}, market: null
    };
  }
  return e;
}

ok('前 2 家免申报', () => {
  const e = prepare(1, false);
  const info = e.Company.antitrustInfo();
  assert(info.needReview === false, '只买过 1 家不应触发申报');
});

ok('第 3 家起必须申报', () => {
  const e = prepare(2, false);
  const info = e.Company.antitrustInfo();
  assert(info.needReview === true, '已买 2 家后应触发申报');
  assert(info.legalReady === false, '没招法务部应为不可申报');
});

ok('无法务部时收购被驳回且不动现金', () => {
  const e = prepare(2, false);
  const cash0 = e.g.cash;
  const r = e.Company.acquireRival('RV2');
  assert(r.ok === false, '应被驳回');
  assert(/法务部/.test(r.msg), '提示应点名法务部，实际：' + r.msg);
  assert(e.g.cash === cash0, '驳回不应扣钱');
  assert(e.g.rivals.length === 3, '被驳回不应摘掉对手');
});

ok('有法务部且过会 → 收购完成、扣申报费', () => {
  const e = prepare(2, true);
  const oldRandom = Math.random;
  Math.random = () => 0;                       // 保证过会
  try {
    const rv = e.g.rivals[2];
    const price = e.Rivals.acqPrice(rv);
    const info = e.Company.antitrustInfo();
    const fee = info.feeOf(price);
    const cash0 = e.g.cash;
    const r = e.Company.acquireRival('RV2');
    assert(r.ok === true, '应收购成功：' + (r.msg || ''));
    assert(e.g.cash === cash0 - price - fee, '应扣收购价 + 申报费');
    assert(e.g.antitrust.reviews === 1, '应记录一次过会');
    assert(e.g.rivalAcq.length === 3, '并购记录应 +1');
    assert(e.g.subs.length === 1, '应新设一家子公司');
  } finally { Math.random = oldRandom; }
});

ok('审查被否 → 罚款 + 声望下跌 + 冷却期', () => {
  const e = prepare(2, true);
  const oldRandom = Math.random;
  Math.random = () => 0.999;                   // 保证被否
  try {
    const cash0 = e.g.cash, rep0 = e.g.rep;
    const r = e.Company.acquireRival('RV2');
    assert(r.ok === false, '应被否');
    assert(e.g.cash < cash0, '应扣申报费与罚款');
    assert(e.g.rep === rep0 - 4, '声望应 -4，实际 ' + e.g.rep);
    assert(e.g.antitrust.blockUntil === e.g.day + e.Rivals.ANTI.COOLDOWN, '应进入冷却');
    assert(e.g.rivals.length === 3, '被否不应摘掉对手');
    const blocked = e.Company.acquireRival('RV2');
    assert(/调查尚未结案/.test(blocked.msg), '冷却期内应拒绝，实际：' + blocked.msg);
  } finally { Math.random = oldRandom; }
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
