'use strict';
/**
 * v5.1.8 人事兼容回归测试（不触碰真实玩家数据，存档全用内存对象）。
 * 用最小全局桩在 Node 里真正加载 hr_v5.1.2.js，覆盖：
 *   1) 迁移桥：老存档（有机队 + 行政部已解锁 + 空册）归一化后自动配齐机组、dispatchRatio>0；
 *   2) 迁移幂等：只补一次；未解锁行政部不补；辞退到空册不反复回填；
 *   3) 候选人：3 名、确定性、差异、换一批变化；
 *   4) 选人录用：exp/skill/salary 用候选人值，招聘费按要价计；盲招仍走原报价制。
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

/** 最小环境：g 为存档对象，State.G 是 getter 返回它（与真实一致） */
function makeEnv(opts) {
  opts = opts || {};
  const g = {
    day: 200, cash: 500000000, rep: 60,
    fleet: opts.fleet === undefined ? [{ type: 'C909' }] : opts.fleet,
    routes: [{ id: 'r1' }], airline: { hq: 'CTU' },
    research: { done: {} },
    hr: null
  };
  if (opts.hrUnlocked) g.research.done.hr = { lv: opts.hrLevel || 1 };
  const stateLog = [];
  const window = {
    State: {
      get G() { return g; },
      day: () => g.day,
      log: (s) => stateLog.push(s),
      emit: () => {}
    },
    Research: {
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (g.research.done[id].lv || 1) : 0
    },
    RESEARCH_BY_ID: {
      hr: { id: 'hr', levels: [
        { cap: 12, trainMul: 1 }, { cap: 16, trainMul: 0.95 }, { cap: 24, trainMul: 0.9 },
        { cap: 32, trainMul: 0.85 }, { cap: 42, trainMul: 0.8 }
      ] }
    },
    /* 与真实 AC_GET 一致：大小写无关，返回库内登记的规范 id */
    AC_GET: (id) => {
      const ci = { c909: 'C909', a320neo: 'A320neo', a319neo: 'A319neo', b738: 'B738' };
      const k = ci[String(id || '').toLowerCase()];
      return k ? { id: k, short: k, cat: 'narrow', tier: 1 } : null;
    },
    AC_BY_ID: {},
    U: { money: (n) => '¥' + Math.round(n).toLocaleString('en-US'), esc: (s) => String(s) },
    console: console
  };
  window.window = window;
  const src = fs.readFileSync(path.join(ROOT, 'game/js/game/hr_v5.1.2.js'), 'utf8');
  const keys = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'AC_GET', 'AC_BY_ID', 'U', 'console', 'Math', 'Date', 'JSON'];
  const vals = [window, window.State, window.Research, window.RESEARCH_BY_ID,
    window.AC_GET, window.AC_BY_ID, window.U, console, Math, Date, JSON];
  new Function(...keys, src)(...vals);
  return { window, g, stateLog, HR: window.HR };
}

console.log('\n[迁移桥]');
ok('老存档有机队+已解锁+空册 → 自动配齐机组', () => {
  const e = makeEnv({ hrUnlocked: true, fleet: [{ type: 'C909' }] });
  e.HR.normalize(e.g);
  assert(e.g.hr.staff.length > 0, '花名册应非空');
  assert(e.g.hr.staff.length >= 5, '单机型应至少 5 人（飞行2+客舱2+机务1），实际 ' + e.g.hr.staff.length);
  assert(e.g.hr.migrated === true, '应打迁移标记');
  const roles = {};
  e.g.hr.staff.forEach(p => roles[p.role] = (roles[p.role] || 0) + 1);
  assert(roles.pilot >= 2 && roles.cabin >= 2 && roles.maint >= 1, '三岗位应配齐: ' + JSON.stringify(roles));
  assert(e.g.hr.staff.every(p => p.types.indexOf('C909') >= 0), '每人应授予在飞机型资格');
  assert(e.g.hr.staff.every(p => p.salary > 0 && p.benefits), '应有薪资与险金');
});

ok('dispatchRatio 从 0 恢复到 1（消除停场）', () => {
  const e = makeEnv({ hrUnlocked: true, fleet: [{ type: 'C909' }] });
  /* 模拟「老存档空册、已被识别为无需再迁移」的状态，测dispatchRatio 的真实停场判定 */
  e.g.hr = { migrated: true, staff: [], seq: 0 };
  e.HR.normalize(e.g);
  assert(e.HR.dispatchRatio('C909') === 0, '空册应停场');
  assert(e.HR.grounded().length > 0, '空册应有停场机型');
  /* 迁移到一个新存档：空册+未迁移 → 补人后恢复 */
  const e2 = makeEnv({ hrUnlocked: true, fleet: [{ type: 'C909' }] });
  e2.HR.normalize(e2.g);
  assert(e2.HR.dispatchRatio('C909') > 0, '迁移后应可派班');
  assert(e2.HR.grounded().length === 0, '迁移后不应有停场机型');
});

ok('迁移只发生一次（幂等）', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const n = e.g.hr.staff.length;
  e.HR.normalize(e.g); e.HR.normalize(e.g);
  assert(e.g.hr.staff.length === n, '重复归一化不应再增加人数');
});

ok('未解锁行政部不迁移（新玩家不凭空塞人）', () => {
  const e = makeEnv({ hrUnlocked: false });
  e.HR.normalize(e.g);
  assert(e.g.hr.staff.length === 0, '未解锁时花名册应为空');
  assert(!e.g.hr.migrated, '不应打迁移标记');
});

ok('辞退到空册不反复回填', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  e.g.hr.staff = [];
  e.HR.normalize(e.g);
  assert(e.g.hr.staff.length === 0, '玩家清空后不应被回填');
});

ok('多机型按机型配齐', () => {
  const e = makeEnv({ hrUnlocked: true, fleet: [{ type: 'C909' }, { type: 'C919' }] });
  e.HR.normalize(e.g);
  ['C909', 'C919'].forEach(t => {
    const cnt = e.g.hr.staff.filter(p => p.types.indexOf(t) >= 0 && p.role === 'pilot').length;
    assert(cnt >= 2, t + ' 飞行应≥2，实际 ' + cnt);
  });
});

console.log('\n[候选人市场]');
ok('生成 3 名候选人且确定性', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const a = e.HR.candidates('social', 'pilot', 1);
  const b = e.HR.candidates('social', 'pilot', 1);
  assert(a.length === 3, '应有 3 名候选人');
  assert(JSON.stringify(a) === JSON.stringify(b), '同一 seed 候选人应稳定');
});

ok('候选人有差异（经验/技能/要价不全相同）', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const c = e.HR.candidates('social', 'pilot', 1);
  const sals = c.map(x => x.salary);
  assert(new Set(sals).size > 1, '要价应有差异: ' + JSON.stringify(sals));
  assert(c.every(x => x.exp >= 0 && x.skill >= 0 && x.fee > 0 && x.name), '字段应完整');
});

ok('换一批后候选人变化', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const a = e.HR.candidates('social', 'pilot', 1);
  const b = e.HR.refreshCandidates();
  assert(JSON.stringify(a.map(x => x.salary)) !== JSON.stringify(b.map(x => x.salary)) ||
         JSON.stringify(a.map(x => x.exp)) !== JSON.stringify(b.map(x => x.exp)), '换一批应改变候选');
});

ok('选候选人录用：属性用候选人值，招聘费按要价', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const c = e.HR.candidates('social', 'pilot', 1)[0];
  const cashBefore = e.g.cash;
  const r = e.HR.hire({ channel: 'social', role: 'pilot', post: 1, candidate: c });
  assert(r.ok, '录用应成功: ' + (r.msg || ''));
  assert(r.person.exp === c.exp && r.person.skill === c.skill, '经验技能应取候选人值');
  assert(r.person.salary === c.salary, '薪资应取候选人要价');
  assert(r.fee === c.fee, '招聘费应按候选人要价');
  assert(e.g.cash === cashBefore - c.fee, '现金应扣对应招聘费');
});

ok('盲招仍走原报价制（向后兼容）', () => {
  const e = makeEnv({ hrUnlocked: true });
  e.HR.normalize(e.g);
  const q = e.HR.quote('social', 'pilot', 1);
  const r = e.HR.hire({ channel: 'social', role: 'pilot', post: 1 });
  assert(r.ok, '录用应成功');
  assert(r.person.salary === q.salary, '盲招薪资应等于报价');
});

/* ============================================================
   v5.1.11：编制上限必须跟着机型数走，机型 ID 大小写必须归一
   ============================================================ */

ok('编制 = 等级基数 + 每架 5 个持照席位', () => {
  const e = makeEnv({ hrUnlocked: true, hrLevel: 1, fleet: [{ type: 'C909' }, { type: 'A320neo' }, { type: 'B738' }] });
  assert(e.HR.capBase() === 12, '等级基数应为 12，得到 ' + e.HR.capBase());
  assert(e.HR.capNeed() === 15, '3 架飞机应折 15 人，得到 ' + e.HR.capNeed());
  assert(e.HR.cap() === 27, 'cap 应为 27，得到 ' + e.HR.cap());
});

ok('同型多架按架数占席，大小写变体仍各算一架', () => {
  const e = makeEnv({ hrUnlocked: true, hrLevel: 1, fleet: [{ type: 'A320neo' }, { type: 'A320NEO' }, { type: 'A319neo' }] });
  assert(e.HR.capNeed() === 15, '3 架在册（大小写归一后仍是 3 架）应折 15 人，得到 ' + e.HR.capNeed());
});

ok('机型资格匹配大小写无关（不会再误判停场）', () => {
  const fleet = [{ type: 'A320NEO' }, { type: 'A320NEO' }];
  const e = makeEnv({ hrUnlocked: true, hrLevel: 1, fleet });
  e.HR.normalize(e.g);
  /* 2 架同型需 4 飞 / 4 客 / 2 机务；按规范 id 登记、机队写大写 —— 旧实现会当成「无持照机组」直接 0 派遣 */
  const mk = (id, name, role, salary) => ({ id, name, role, post: 1, exp: 5, skill: 50, salary,
    types: ['A320neo'], hired: 1, benefits: {}, mood: 70 });
  e.g.hr.staff = [
    mk('P1', '甲', 'pilot', 30000), mk('P2', '乙', 'pilot', 30000),
    mk('P3', '丙', 'pilot', 30000), mk('P4', '丁', 'pilot', 30000),
    mk('P5', '戊', 'cabin', 15000), mk('P6', '己', 'cabin', 15000),
    mk('P7', '庚', 'cabin', 15000), mk('P8', '辛', 'cabin', 15000),
    mk('P9', '壬', 'maint', 19000), mk('P10', '癸', 'maint', 19000)
  ];
  assert(e.HR.dispatchRatio('A320NEO') === 1, '两架同型配齐 4/4/2 应可派 100%，得到 ' + e.HR.dispatchRatio('A320NEO'));
  assert(e.HR.dispatchRatio('A320neo') === 1, '换小写写法也应命中同一批人');
  /* 同型 2 架：少 2 名飞行就只剩 2/4 = 50% 可派（同型多架按架数累计） */
  e.g.hr.staff = e.g.hr.staff.filter(p => p.id !== 'P3' && p.id !== 'P4');
  assert(Math.abs(e.HR.dispatchRatio('A320NEO') - 0.5) < 1e-9,
    '2 架只配 2 名飞行应压到 50%，得到 ' + e.HR.dispatchRatio('A320NEO'));
});

ok('多机型时期编制不再被 42 人天花板卡死', () => {
  /* 复现玩家档：满级（42）+ 25 个机型、123 人在册
     —— 旧 cap 42 会让招聘永久提示「编制已满」，可派比例被锁在 50% */
  const fleet = [];
  for (let i = 0; i < 25; i++) fleet.push({ type: 'T' + i });
  const e = makeEnv({ hrUnlocked: true, hrLevel: 5, fleet });
  assert(e.HR.cap() === 42 + 125, 'cap 应为 167，得到 ' + e.HR.cap());
  assert(e.HR.cap() > 123, 'cap 必须容得下 123 人在册，否则永远补不上最后一档');
  const r = e.HR.canHire('social', 'pilot', 0);
  assert(r.ok, '超编死锁应解除，实际返回：' + (r.msg || ''));
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exitCode = fail ? 1 : 0;
