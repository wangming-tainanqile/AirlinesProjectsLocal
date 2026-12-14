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
  if (opts.hrUnlocked) g.research.done.hr = { lv: 1 };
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
      hr: { id: 'hr', levels: [{ cap: 12, trainMul: 1 }, { cap: 24, trainMul: 1.1 }] }
    },
    AC_GET: () => null,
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

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exitCode = fail ? 1 : 0;
