'use strict';
/**
 * v5.1.27 / 1.0.43 运行时回归：
 *  A. 机组需求按「每架飞机」计：2 飞 / 2 客 / 1 机务，同型多架按架数累计；
 *     缺口、可派比例、编制上限、迁移桥、一键补齐、自动名额规模系数统一口径。
 *  B. 检查更新（Updater）：GitHub Releases latest 解析、宽松版本比较、
 *     有更新 / 已最新 / 本地更新 / 403 限流 / 404 / 网络错误 / 格式异常 / 缓存。
 * 用最小全局桩真加载 hr_v5.1.2.js 与 update_v5.1.2.js，内存存档，不碰真实玩家数据。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
async function okAsync(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' — ' + (e && e.message)); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function near(a, b, eps, msg) { if (Math.abs(a - b) > (eps || 1e-9)) throw new Error((msg || '数值不符') + '：' + a + ' vs ' + b); }

/* ---------------- A. 人事 / 机组口径 ---------------- */
const AC = { c909:'C909', f100:'F100', fc2000h:'FC2000H', a320neo:'A320neo', b738:'B738' };
const HR_LEVELS = [
  { cap:10, trainMul:1.00 }, { cap:16, trainMul:0.95 }, { cap:24, trainMul:0.90 },
  { cap:32, trainMul:0.85 }, { cap:42, trainMul:0.80 }
];
const AUTO_LEVELS = [
  { quota:1, skill:[22,34], exp:[0,1], qual:0.5, autoTrain:0, autoPromote:0, autoPay:0, autoRenew:false },
  { quota:2, skill:[30,42], exp:[0,2], qual:0.65, autoTrain:0, autoPromote:0, autoPay:0, autoRenew:false },
  { quota:3, skill:[38,52], exp:[1,3], qual:0.8, autoTrain:2, autoPromote:2, autoPay:2, autoRenew:true },
  { quota:4, skill:[46,62], exp:[2,5], qual:0.9, autoTrain:3, autoPromote:3, autoPay:3, autoRenew:true },
  { quota:5, skill:[54,72], exp:[3,7], qual:1, autoTrain:4, autoPromote:4, autoPay:4, autoRenew:true }
];
function makeEnv(opts) {
  opts = opts || {};
  const g = {
    day: 620, hour: 620 * 24, cash: opts.cash == null ? 5000000000 : opts.cash, rep: 60,
    fleet: opts.fleet || [], routes: [{ id: 'r1' }], airline: { hq: 'CTU' },
    research: { done: {} }, hr: null
  };
  g.research.done.hr = { lv: opts.hrLv || 1 };
  if (opts.hrAuto) g.research.done.hrAuto = { lv: opts.hrAuto };
  const logs = [];
  const window = {
    State: { get G() { return g; }, day: () => g.day, log: (s) => logs.push(s), emit: () => {} },
    Research: {
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (g.research.done[id].lv || 1) : 0,
      levelInfo: (id, lv) => {
        const arr = id === 'hrAuto' ? AUTO_LEVELS : HR_LEVELS;
        return arr[Math.max(1, Math.floor(lv || 1)) - 1] || null;
      }
    },
    RESEARCH_BY_ID: { hr: { id: 'hr', levels: HR_LEVELS }, hrAuto: { id: 'hrAuto', levels: AUTO_LEVELS } },
    Office: opts.office === false ? undefined : {
      staffOf: (d) => d === 'hr' ? [{}, {}] : [],
      power: (d) => d === 'hr' ? 1 : 0,
      depts: () => [{ key: 'hr', need: 1, cap: 9 }]
    },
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
  if (opts.noMigrate) g.hr = { migrated: true, staff: [], seq: 0, stats: {}, policy: { benefits: {} } };
  if (opts.migrated === false) g.hr = { staff: [], seq: 0, stats: {} };
  return { window, g, logs, HR };
}
function person(id, role, types) {
  return { id, name: '测' + id, role, post: 0, exp: 0, skill: 20, salary: 8000, types: types || [],
    benefits: {}, channel: 'campus', hired: 1, cutDay: 0, training: null,
    contract: { type: 'open', start: 1 } };
}

console.log('\n[按飞机架数配机组]');
ok('同型 3 架：编制 15 席、缺口 6 飞 / 6 客 / 3 机务', () => {
  const e = makeEnv({ noMigrate: true, fleet: [{ type: 'C909' }, { type: 'C909' }, { type: 'C909' }] });
  e.HR.normalize(e.g);
  assert(e.HR.capNeed() === 15, '3 架应占 15 编制，实际 ' + e.HR.capNeed());
  const d = e.HR.autoDeficit(e.g);
  assert(d.pilot === 6 && d.cabin === 6 && d.maint === 3, '缺口应为 6/6/3，实际 ' + JSON.stringify(d));
  const g = e.HR.grounded();
  assert(g.length === 1 && g[0].n === 3, '停飞明细应标 3 架：' + JSON.stringify(g));
  assert(g[0].lack.some(l => l.role === 'pilot' && l.have === 0 && l.need === 6 && l.short === 6),
    '飞行缺 6 席：' + JSON.stringify(g[0].lack));
  assert(e.HR.cap() === e.HR.capBase() + 15, 'cap 应含 15 席');
});

ok('同型 3 架只配 5 人（2/2/1）：可派 1/3，缺口 4/4/2', () => {
  const staff = [person('P1', 'pilot', ['C909']), person('P2', 'pilot', ['C909']),
    person('P3', 'cabin', ['C909']), person('P4', 'cabin', ['C909']), person('P5', 'maint', ['C909'])];
  const e = makeEnv({ staff, fleet: [{ type: 'C909' }, { type: 'C909' }, { type: 'C909' }] });
  e.HR.normalize(e.g);
  near(e.HR.dispatchRatio('C909'), 1 / 3, 1e-9, '2/6 应压到 1/3');
  const d = e.HR.autoDeficit(e.g);
  assert(d.pilot === 4 && d.cabin === 4 && d.maint === 2, '缺口应 4/4/2：' + JSON.stringify(d));
  const gr = e.HR.grounded();
  /* v5.1.28：5 人只够整架配 1/3 架 → 进缺口清单，2 架停飞 */
  assert(gr.length === 1 && gr[0].cover === 1 && gr[0].n === 3,
    '应可保障 1/3 架并列入缺口：' + JSON.stringify(gr));
  const cov = e.HR.coverage();
  assert(cov.types[0].ok.pilot === false && cov.types[0].have.pilot === 2 && cov.types[0].need.pilot === 6,
    '资格覆盖应如实显示 2/6：' + JSON.stringify(cov.types[0]));
});

ok('同型 2 架 + 另一型 1 架：每型按各自架数计', () => {
  const e = makeEnv({ noMigrate: true, fleet: [{ type: 'C909' }, { type: 'C909' }, { type: 'B738' }] });
  e.HR.normalize(e.g);
  const cov = e.HR.coverage();
  const c = cov.types.filter(t => t.type === 'C909')[0], b = cov.types.filter(t => t.type === 'B738')[0];
  assert(c && c.fleet === 2 && c.need.pilot === 4 && c.need.maint === 2, 'C909×2 应需 4 飞 / 2 机务：' + JSON.stringify(c));
  assert(b && b.fleet === 1 && b.need.pilot === 2 && b.need.cabin === 2 && b.need.maint === 1, 'B738×1 应需 2/2/1');
  assert(e.HR.capNeed() === 15, '3 架共 15 席');
});

ok('一键补齐：3 架同型缺 4 飞 / 4 客 / 2 机务 → 补 10 人后满员可派', () => {
  const staff = [person('P1', 'pilot', ['C909']), person('P2', 'pilot', ['C909']),
    person('P3', 'cabin', ['C909']), person('P4', 'cabin', ['C909']), person('P5', 'maint', ['C909'])];
  const e = makeEnv({ staff, fleet: [{ type: 'C909' }, { type: 'C909' }, { type: 'C909' }] });
  e.HR.normalize(e.g);
  const r = e.HR.fillCrew();
  assert(r.ok, '补齐应成功：' + JSON.stringify(r));
  assert(r.hired.length === 10 && r.assigned.length === 10, '应新招并签注 10 人，实际 hired=' + r.hired.length + ' assigned=' + r.assigned.length);
  assert(r.assigned.every(a => a.how === '新招+签注'), '应为新招+签注：' + JSON.stringify(r.assigned.slice(0, 2)));
  assert(e.g.hr.staff.length === 15, '在册应 15 人，实际 ' + e.g.hr.staff.length);
  assert(e.HR.dispatchRatio('C909') === 1, '补齐后可派应为 100%');
  assert(e.HR.autoDeficit(e.g).pilot === 0, '补齐后无缺口');
  assert(r.cost > 0, '应扣招聘费与培训费');
});

ok('老存档迁移桥：空册 + 2 架同型 → 一次配齐 10 人（4/4/2）', () => {
  const e = makeEnv({ fleet: [{ type: 'A320neo' }, { type: 'A320neo' }], migrated: false });
  e.HR.normalize(e.g);
  assert(e.g.hr.staff.length === 10, '应补 10 人，实际 ' + e.g.hr.staff.length);
  const cnt = { pilot: 0, cabin: 0, maint: 0 };
  e.g.hr.staff.forEach(p => { cnt[p.role]++; assert(p.types.indexOf('A320neo') >= 0, '应授予 A320neo 资格'); });
  assert(cnt.pilot === 4 && cnt.cabin === 4 && cnt.maint === 2, '应为 4/4/2：' + JSON.stringify(cnt));
  assert(e.HR.dispatchRatio('A320neo') === 1, '迁移后可派 100%');
});

ok('自动招聘名额随机队规模放大：25 架 ×3 档（基准 3 → 9 人/月）', () => {
  const fleet = [];
  for (let i = 0; i < 25; i++) fleet.push({ type: 'C909' });
  const e = makeEnv({ fleet, hrAuto: 3 });
  const ap = e.HR.autoPolicy(e.g);
  assert(ap.fleetFactor === 3 && ap.baseQuota === 3 && ap.quota === 9,
    '25 架应 ×3：base3 × 产能1 × 规模3 = 9，实际 ' + JSON.stringify({ q: ap.quota, ff: ap.fleetFactor, base: ap.baseQuota }));
  const e2 = makeEnv({ fleet: [{ type: 'C909' }, { type: 'C909' }], hrAuto: 3 });
  const ap2 = e2.HR.autoPolicy(e2.g);
  assert(ap2.fleetFactor === 1 && ap2.quota === 3, '2 架不放大：' + JSON.stringify({ q: ap2.quota, ff: ap2.fleetFactor }));
});

/* ---------------- B. 检查更新 ---------------- */
const upSrc = fs.readFileSync(path.join(ROOT, 'game/js/game/update_v5.1.2.js'), 'utf8');
function makeUpdater(opts) {
  opts = opts || {};
  const store = {};
  let calls = 0;
  const win = {
    APP_VER: opts.appVer == null ? '1.0.43' : opts.appVer,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    fetch: (url, init) => {
      calls++;
      assert(/^https:\/\/api\.github\.com\/repos\/wangming-tainanqile\/AirlinesProjectsLocal\/releases\/latest$/.test(url),
        '请求地址应指向 Releases latest：' + url);
      if (opts.fetch) return opts.fetch(url, init);
      return Promise.resolve({ status: opts.status || 200, ok: (opts.status || 200) === 200,
        json: () => Promise.resolve(opts.json || {}) });
    }
  };
  win.window = win;
  new Function('window', upSrc)(win);
  return { win, UP: win.Updater, calls: () => calls, store };
}
function relJson(tag, extra) {
  return Object.assign({
    tag_name: tag, name: tag + ' 测试版', html_url: 'https://github.com/wangming-tainanqile/AirlinesProjectsLocal/releases/tag/' + tag,
    published_at: '2026-12-16T08:00:00Z', body: '更新说明第一行\n第二行',
    assets: [{ name: 'AirlinesProjectsLocal-1.0.50-x64.exe', size: 70 * 1048576,
      browser_download_url: 'https://github.com/wangming-tainanqile/AirlinesProjectsLocal/releases/download/' + tag + '/AirlinesProjectsLocal-1.0.50-x64.exe' }]
  }, extra || {});
}

async function testUpdater() {
  console.log('\n[检查更新 Updater]');
  await okAsync('版本解析与比较（宽松格式 / 多段数字）', () => {
    const { UP } = makeUpdater();
    assert(JSON.stringify(UP._parseVer('v1.0.36')) === '[1,0,36]', 'v1.0.36 解析失败');
    assert(JSON.stringify(UP._parseVer('AirlinesProjectsLocal-1.0.43-x64')) === '[1,0,43]', '前缀版本号解析失败');
    assert(UP._parseVer('abc') === null, '无数字应返回 null');
    assert(UP._cmpVer('1.0.43', '1.0.36') === 1, '1.0.43 应大于 1.0.36');
    assert(UP._cmpVer('1.0.36', '1.0.43') === -1, '1.0.36 应小于 1.0.43');
    assert(UP._cmpVer('v1.0.43', '1.0.43') === 0, 'v 前缀应等价');
    assert(UP._cmpVer('1.0.9', '1.0.10') === -1, '应按数字比较而非字典序');
    assert(UP._cmpVer('x', '1.0.0') === null, '无法解析应返回 null');
  });

  await okAsync('发现新版本：解析发布说明 / 安装包 / 下载链接', async () => {
    const { UP } = makeUpdater({ json: relJson('v1.0.50') });
    const r = await UP.check({ force: true });
    assert(r.ok && r.status === 'update', '应判定有更新：' + JSON.stringify(r));
    assert(r.current === '1.0.43' && r.latest === '1.0.50', '版本号：' + r.current + ' → ' + r.latest);
    assert(r.release.exe && r.release.exe.name === 'AirlinesProjectsLocal-1.0.50-x64.exe', '应识别 exe 安装包');
    assert(r.release.exe.size === 70 * 1048576, '安装包大小');
    assert(/更新说明第一行/.test(r.release.notes), '发布说明应保留');
    assert(r.url === 'https://github.com/wangming-tainanqile/AirlinesProjectsLocal/releases/tag/v1.0.50', '发布页 URL');
  });

  await okAsync('已是最新（远端 == 当前）', async () => {
    const { UP } = makeUpdater({ json: relJson('v1.0.43') });
    const r = await UP.check({ force: true });
    assert(r.ok && r.status === 'latest', '应判定已最新：' + JSON.stringify(r));
  });

  await okAsync('本地版本领先 GitHub 最新版（ahead，不诱导降级）', async () => {
    const { UP } = makeUpdater({ json: relJson('v1.0.36') });
    const r = await UP.check({ force: true });
    assert(r.ok && r.status === 'ahead', '应判定 ahead：' + JSON.stringify(r));
  });

  await okAsync('6 小时缓存命中时不重复请求；force 强制刷新', async () => {
    const u = makeUpdater({ json: relJson('v1.0.50') });
    const r1 = await u.UP.check();
    assert(r1.status === 'update' && u.calls() === 1, '首次应请求 1 次');
    const r2 = await u.UP.check();
    assert(r2.status === 'update' && u.calls() === 1, '缓存命中不应再请求，calls=' + u.calls());
    const r3 = await u.UP.check({ force: true });
    assert(r3.status === 'update' && u.calls() === 2, 'force 应再请求，calls=' + u.calls());
    const r4 = await u.UP.check({ maxAge: 0, force: true });
    assert(r4.ok && u.calls() === 3, '第 3 次强制刷新应请求，calls=' + u.calls());
    u.UP.clearCache();
    const r5 = await u.UP.check();
    assert(r5.status === 'update' && u.calls() === 4, '清缓存后应重新请求，calls=' + u.calls());
  });

  await okAsync('无缓存时网络错误返回 error 且不抛异常', async () => {
    const { UP } = makeUpdater({ fetch: () => Promise.reject(new Error('getaddrinfo ENOTFOUND api.github.com')) });
    const r = await UP.check({ force: true });
    assert(!r.ok && r.status === 'error' && /ENOTFOUND|网络|失败/.test(r.error), '应返回错误：' + JSON.stringify(r));
    assert(/releases$/.test(r.url), '错误结果仍带发布页链接');
  });

  await okAsync('HTTP 403 限流 / 404 / 500 均有可读提示', async () => {
    const r403 = await makeUpdater({ status: 403 }).UP.check({ force: true });
    assert(!r403.ok && r403.status === 'error' && /60 次|受限/.test(r403.error), '403 提示：' + r403.error);
    const r404 = await makeUpdater({ status: 404 }).UP.check({ force: true });
    assert(!r404.ok && /404|不存在/.test(r404.error), '404 提示：' + r404.error);
    const r500 = await makeUpdater({ status: 500 }).UP.check({ force: true });
    assert(!r500.ok && /500/.test(r500.error), '500 提示：' + r500.error);
  });

  await okAsync('API 错误体 / 无 tag 的异常数据返回 error', async () => {
    const rMsg = await makeUpdater({ json: { message: 'API rate limit exceeded' } }).UP.check({ force: true });
    assert(!rMsg.ok && rMsg.status === 'error', '错误体不应被当成版本：' + JSON.stringify(rMsg));
    const rBad = await makeUpdater({ json: { assets: [] } }).UP.check({ force: true });
    assert(!rBad.ok && /无法识别/.test(rBad.error), '无 tag 应提示格式无法识别：' + rBad.error);
  });

  await okAsync('缺少当前版本号（APP_VER）时直接返回 error', async () => {
    const u = makeUpdater({ appVer: '', json: relJson('v1.0.50') });
    const r = await u.UP.check({ force: true });
    assert(!r.ok && r.status === 'error' && /APP_VER/.test(r.error), '应提示 APP_VER：' + JSON.stringify(r));
    assert(u.calls() === 0, '缺版本号时不应发请求');
  });
}

(async () => {
  await testUpdater();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
