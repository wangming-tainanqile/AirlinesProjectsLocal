'use strict';
/**
 * v5.1.17 运行时回归：保险业研究 → 牌照 → 保险子公司 → 雇人 → 自保/合作投保 → 理赔。
 * 用最小全局桩在 Node 里真加载 insurance / research / hr / insure 模块，全部内存存档，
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

const RES_KEYS = ['window', 'State', 'WELFARE_RULES', 'console', 'Math', 'Date', 'JSON'];
const BASE_KEYS = ['window', 'State', 'Research', 'RESEARCH_BY_ID', 'AC_BY_ID', 'AC_GET', 'U',
  'WELFARE_RULES', 'HR', 'console', 'Math', 'Date', 'JSON'];

function makeEnv(opts) {
  opts = opts || {};
  const g = {
    hour: (opts.day || 40) * 24,
    cash: opts.cash == null ? 200000000 : opts.cash,
    fleet: opts.fleet === undefined
      ? [{ uid: 'A1', type: 'A320neo', mode: 'own', age: 2, cond: 90, op: 0 }]
      : opts.fleet,
    routes: [], airline: { name: '云雀航空', hq: 'CTU', code: 'AL' },
    stats: { pax: opts.pax == null ? 0 : opts.pax, cost: 0, revenue: 0 },
    finance: { today: { rev: 0, cost: 0 }, daily: [], months: [] },
    research: { pts: 0, done: {} },
    hr: null, office: null, insure: null
  };
  if (opts.insureLevel) g.research.done.insure = { lv: opts.insureLevel, since: Date.now() };
  if (opts.hrLevel) g.research.done.hr = { lv: opts.hrLevel, since: Date.now() };
  const stateLog = [];
  const w = {};
  run(load('game/js/data/insurance_v5.1.2.js'), ['window'], [w]);
  run(load('game/js/data/research_v5.1.2.js'), ['window'], [w]);
  run(load('game/js/data/welfare_v5.1.2.js'), ['window'], [w]);
  const window = {
    State: {
      get G() { return g; },
      day: () => Math.floor((g.hour || 0) / 24) + 1,
      log: (s) => stateLog.push(s),
      emit: () => {},
      netWorth: () => g.cash + 100000000 + (g.fleet || []).length * 40000000,
      residual: () => 40000000
    },
    Research: {
      has: (id) => !!g.research.done[id],
      level: (id) => g.research.done[id] ? (g.research.done[id].lv || 1) : 0,
      levelInfo: (id, lv) => {
        const it = (w.RESEARCH_BY_ID[id] || {}).levels;
        return it ? it[Math.max(1, Math.floor(lv || 1)) - 1] : null;
      }
    },
    RESEARCH_BY_ID: w.RESEARCH_BY_ID,
    INSURANCE_RULES: w.INSURANCE_RULES,
    AC_BY_ID: { 'A320neo': { id: 'A320neo', short: 'A320neo', price: 80000000, lease: 400000, seats: 160, cat: 'narrow', tier: 1 } },
    AC_GET: (id) => ({ id: 'A320neo', short: 'A320neo', price: 80000000, lease: 400000, seats: 160, cat: 'narrow', tier: 1 }),
    WELFARE_RULES: w.WELFARE_RULES,
    U: {
      money: (n) => '¥' + Math.round(+n || 0).toLocaleString('en-US'),
      esc: (s) => String(s == null ? '' : s),
      personName: () => '测试员' + Math.floor(Math.random() * 900 + 100),
      yearOf: (d) => 2026 + Math.floor((d || 1) / 365)
    }
  };
  window.window = window;
  /* HR 模块（测补充险自保要用） */
  run(load('game/js/game/hr_v5.1.2.js'), RES_KEYS, [window, window.State, window.WELFARE_RULES, console, Math, Date, JSON]);
  /* Insure 模块 */
  run(load('game/js/game/insure_v5.1.2.js'), BASE_KEYS, [window, window.State, window.Research,
    window.RESEARCH_BY_ID, window.AC_BY_ID, window.AC_GET, window.U, window.WELFARE_RULES,
    window.HR, console, Math, Date, JSON]);
  /* 预置一名 HR 员工（勾选六险二金），用于补充险自保测试 */
  if (opts.withHrStaff) {
    g.research.done.hr = g.research.done.hr || { lv: 5, since: Date.now() };
    g.hr = {
      staff: [{
        id: 'P1', name: '张三', role: 'pilot', post: 1, exp: 5, skill: 70, salary: 50000,
        benefits: { pension: 1, medical: 1, unemp: 1, injury: 1, maternity: 1, fund: 1, suppMed: 1, annuity: 1 },
        types: ['A320neo'], channel: 'social', hired: 1, cutDay: 0, scold: 0, expect: 1
      }], seq: 1, migrated: true, log: [], stats: {}, policy: {}
    };
    window.HR.normalize(g);
  }
  return { g, window, w, HR: window.HR, Insure: window.Insure, stateLog };
}

function staff(env, role, post, skill, edu, salary) {
  const c = env.g.insure.company;
  c.seq = (c.seq || 0) + 1;
  const p = { id: 'T' + c.seq, name: '员工' + c.seq, role: role, post: post || 0,
    age: 30, edu: edu || 'bachelor', school: '中央财经大学', major: '保险学',
    exp: 6, skill: skill == null ? 80 : skill, salary: salary || 20000,
    hired: env.g.hour / 24 };
  c.staff.push(p);
  return p;
}

console.log('\n[研究树 · 保险业]');
ok('RESEARCH 含 insure，五级，成本与字段递进', () => {
  const env = makeEnv();
  const r = env.w.RESEARCH_BY_ID.insure;
  assert(!!r, '应有保险业研究项');
  assert(r.name === '保险业' && r.cat === 'module', '名称与分类');
  assert(r.levels.length === 5, '五级');
  assert(JSON.stringify(r.levels.map(x => x.cost)) === JSON.stringify([160, 200, 260, 330, 430]), '研究点成本');
  for (let i = 1; i < 5; i++) {
    assert(r.levels[i].cap > r.levels[i - 1].cap, '编制上限应递增');
    assert(r.levels[i].group < r.levels[i - 1].group, '自保成本系数应递减');
    assert(r.levels[i].own < r.levels[i - 1].own, '自保费率系数应递减');
    assert(r.levels[i].agency > r.levels[i - 1].agency, '对外单产应递增');
  }
});
ok('未研究时不能申请牌照、不能设保险公司', () => {
  const env = makeEnv();
  assert(!env.Insure.unlocked(), '未研究应不可用');
  const c = env.Insure.canLicense();
  assert(!c.ok && /研究/.test(c.msg), '应提示先研究: ' + c.msg);
  assert(!env.Insure.canFound().ok, '未持牌不能设司');
});

console.log('\n[牌照与保险子公司]');
ok('研究后申请牌照：扣监管费、核查净资产门槛', () => {
  const env = makeEnv({ insureLevel: 1, cash: 8000000 });
  const I = env.Insure;
  const c0 = I.canLicense();
  assert(!c0.ok && /现金不足/.test(c0.msg), '现金不足应拦下: ' + c0.msg);
  env.g.cash = 100000000;
  const c1 = I.canLicense();
  assert(c1.ok && c1.cost === 12000000, '满足条件可申请');
  const r = I.applyLicense();
  assert(r.ok, '申请成功');
  assert(env.g.cash === 88000000, '应扣 1200 万监管费: ' + env.g.cash);
  assert(I.summary().licensed === true, '状态应为已持牌');
  assert(!I.canLicense().ok, '不能重复申请');
});
ok('设立保险子公司：扣注册资本、生成月度人才市场', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense();
  const c0 = env.g.cash;
  const r = I.foundCompany('云雀保险');
  assert(r.ok, '设司成功: ' + r.msg);
  assert(env.g.cash === c0 - 50000000, '应扣 5000 万注册资本');
  const s = I.summary();
  assert(s.company && s.company.name === '云雀保险', '公司名称');
  assert(s.company.staff === 0 && s.company.cap === 8, '初始 0 人 / 编制 8');
  assert(I.market().length >= 8, '应有月度简历: ' + I.market().length);
  assert(!I.foundCompany('再一家').ok, '最多 1 家');
});
ok('保险公司必须雇人：在岗才有产能与承保能力', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  assert(I.capacity() === 0, '没人时承保能力应为 0');
  assert(I.setPolicy('hull', 'self').ok === false, '没人不能自保');
  const cand = I.market()[0];
  const cash0 = env.g.cash;
  const hr = I.hire(cand.id);
  assert(hr.ok, '应能录用: ' + hr.msg);
  assert(env.g.cash === cash0 - Math.round(cand.salary * 0.5), '应扣 0.5 个月薪招聘费');
  assert(I.staff().length === 1, '在岗 +1');
  /* 直接补一名核保与一名精算，验证产能公式 */
  staff(env, 'underwrite', 1, 100, 'bachelor');
  staff(env, 'actuary', 2, 100, 'master');
  const cap = I.capacity();
  const pw0 = I.powers();
  const expected = Math.round(pw0.underwrite * 14000000 + pw0.actuary * 6000000);
  assert(cap === expected, '承保能力应=核保×1400万+精算×600万: ' + cap + ' vs ' + expected);
  assert(pw0.underwrite >= 1 && pw0.actuary >= 1.4, '部门产能应可见: ' + JSON.stringify(pw0));
  /* 编制上限：Lv.1 为 8 人 */
  while (I.staff().length < 8) {
    const list = I.market();
    if (!list.length) { staff(env, 'claims', 0, 60, 'bachelor'); break; }
    assert(I.hire(list[0].id).ok, '应能继续录用');
  }
  assert(I.staff().length === 8, '应到 8 人');
  assert(!I.hire('none').ok, '满编/无效简历应被拒绝');
});
ok('解除聘用需付 1 个月薪补偿', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  const p = staff(env, 'claims', 0, 60, 'bachelor', 15000);
  const cash0 = env.g.cash;
  const r = I.fire(p.id);
  assert(r.ok && r.pay === 15000, '补偿应为 1 个月薪');
  assert(env.g.cash === cash0 - 15000, '现金应扣补偿');
  assert(I.staff().length === 0, '人员移除');
});

console.log('\n[补充险自保替代]');
ok('自保补充医疗+企业年金：成本按等级折算、非社保项不受影响', () => {
  const env = makeEnv({ insureLevel: 2, withHrStaff: true });
  const I = env.Insure, H = env.HR;
  const p = env.g.hr.staff[0];
  const before = H.benefitRate(p);
  assert(Math.abs(before - 0.40) < 1e-6, '六险二金合计应为 40%: ' + before);
  I.applyLicense(); I.foundCompany('云雀保险');
  staff(env, 'underwrite', 1, 80, 'bachelor', 30000);
  staff(env, 'actuary', 1, 80, 'master', 30000);
  const r = I.setGroup(true);
  assert(r.ok, '应能启用自保: ' + r.msg);
  assert(I.groupActive(), '自保应生效');
  const f = I.groupFactor();
  assert(Math.abs(f - 0.66) < 1e-6, 'Lv.2 系数应为 0.66: ' + f);
  const after = H.benefitRate(p);
  assert(after < before && Math.abs(after - (0.345 + 0.055 * f)) < 1e-6, '补充险按 66% 折算: ' + after);
  assert(I.groupSaving() > 0, '应产生节省');
  assert(I.groupBase() === Math.round(50000 * 0.055), '补充险基数: ' + I.groupBase());
  const mOn = H.moodOf(p);
  I.setGroup(false);
  const mOff = H.moodOf(p);
  assert(mOn > mOff, '自保不减损险金覆盖，敬业度应更高: ' + mOn + ' vs ' + mOff);
});
ok('没有保险子公司/没有在岗员工时不能开启自保', () => {
  const env = makeEnv({ insureLevel: 1, withHrStaff: true });
  const I = env.Insure;
  I.applyLicense();
  assert(!I.setGroup(true).ok, '没设司应被拒');
  I.foundCompany('云雀保险');
  const r = I.setGroup(true);
  assert(!r.ok && /承保能力/.test(r.msg), '没人时承保能力为 0 应被拒: ' + r.msg);
});

console.log('\n[合作保司与三类保单]');
ok('选择外部保司并按费率计算飞机/员工/乘客保费', () => {
  const env = makeEnv({ insureLevel: 1, withHrStaff: true });
  const I = env.Insure;
  I.applyLicense();
  assert(!I.setPolicy('hull', 'partner').ok, '未选保司不能合作投保');
  const pr = I.setPartner('taihe');
  assert(pr.ok && pr.partner.name === '泰和航空保险', '选择保司');
  const baseHull = I.basePremium('hull');
  assert(baseHull === Math.round(40000000 * 0.00024), '机身险基准月费: ' + baseHull);
  const r1 = I.setPolicy('hull', 'partner');
  assert(r1.ok && r1.mode === 'partner', '机身险合作投保');
  assert(I.policyPremium('hull', 'partner') === Math.round(baseHull * 0.94), '泰和机身险费率 ×0.94');
  const r2 = I.setPolicy('crew', 'partner');
  const baseCrew = I.basePremium('crew');
  assert(baseCrew === Math.round(50000 * 0.0028), '员工险基准月费: ' + baseCrew);
  assert(r2.ok && I.policyPremium('crew', 'partner') === baseCrew, '泰和员工险费率 ×1.00');
  const r3 = I.setPolicy('pax', 'partner');
  assert(r3.ok, '乘客险可合作投保');
  assert(I.summary().policies.every(p => p.mode === 'partner'), '三类保单均应合作投保');
  assert(I.committed() === 0, '合作投保不占自家承保能力');
});
ok('自保保单走自家公司、费率更低但占用承保额度', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  staff(env, 'underwrite', 1, 100, 'bachelor', 30000);
  staff(env, 'actuary', 1, 100, 'bachelor', 30000);
  I.setPartner('taihe');
  const partnerPrem = I.setPolicy('hull', 'partner').premium;
  const selfR = I.setPolicy('hull', 'self');
  assert(selfR.ok, '自保应成功: ' + selfR.msg);
  assert(selfR.premium === Math.round(I.basePremium('hull') * 0.84), 'Lv.1 自保费率 ×0.84: ' + selfR.premium);
  assert(selfR.premium < partnerPrem, '自保应比合作便宜');
  assert(I.committed() === selfR.premium * 12, '自保占用年度承保额度');
});
ok('承保能力不足时拒绝开启自保', () => {
  const env = makeEnv({ insureLevel: 1, fleet: [] });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  /* 只有理赔岗 → 没有核保/精算产能 → 承保能力 0 */
  staff(env, 'claims', 1, 90, 'bachelor', 24000);
  const r = I.setPolicy('hull', 'self');
  assert(!r.ok && /承保能力/.test(r.msg), '无承保能力应被拒: ' + r.msg);
  /* 补核保 1 点产能（1400 万/年），塞入超大机队让机身险年度自保额度超过产能 */
  staff(env, 'underwrite', 0, 50, 'college', 15000);
  const cap = I.capacity();
  assert(cap > 0 && cap < 14000000, '产能应较小: ' + cap);
  env.g.fleet = [];
  for (let i = 0; i < 120; i++) env.g.fleet.push({ uid: 'B' + i, type: 'A320neo', mode: 'own', age: 1, cond: 90 });
  const r2 = I.setPolicy('hull', 'self');
  assert(!r2.ok && /承保能力不足/.test(r2.msg), '超额度应被拒: ' + r2.msg);
});

console.log('\n[事故理赔]');
ok('自保三类保单：事故损失结算后自动赔付并冲减成本', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  staff(env, 'underwrite', 2, 100, 'master', 52000);
  staff(env, 'actuary', 2, 100, 'master', 60000);
  staff(env, 'claims', 2, 100, 'master', 44000);
  assert(I.setPolicy('hull', 'self').ok, '机身自保');
  assert(I.setPolicy('crew', 'self').ok, '员工自保');
  assert(I.setPolicy('pax', 'self').ok, '乘客自保');
  const a = { uid: 'A1', type: 'A320neo', mode: 'own', age: 2, cond: 90 };
  const acc = { tier: 'severe', repair: 0, fine: 4000000, fatalities: 40, injuries: 12, crew: 6, crewDead: 1, type: 'A320neo' };
  const cash0 = env.g.cash;
  env.g.stats.cost = 4000000;
  env.g.finance.today.cost = 4000000;
  const pay = I.settleAccident(env.g, acc, a);
  assert(pay > 0, '应有赔付');
  assert(acc.ins && acc.ins.hull > 0 && acc.ins.crew > 0 && acc.ins.pax > 0, '三类赔付均应 > 0: ' + JSON.stringify(acc.ins));
  assert(env.g.cash === cash0 + pay, '现金应增加赔付额');
  assert(env.g.stats.cost === Math.max(0, 4000000 - pay), '成本应冲减');
  assert(env.g.insure.stats.claimsPaid === pay && env.g.insure.stats.claimsCount === 1, '台账累加');
  /* 机身严重事故按 insuredValue（残值 4000 万）× 自保到账比例（含理赔产能加成、封顶 0.97） */
  const hullRatio = 0.86 + Math.min(0.08, 0.02 * I.powers().claims);
  assert(Math.abs(acc.ins.hull - Math.round(40000000 * Math.min(0.97, hullRatio))) <= 2, '机身险赔付口径: ' + acc.ins.hull);
});
ok('合作保司按各司到账比例赔付', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  I.applyLicense();
  I.setPartner('yuanhang');
  assert(I.setPolicy('hull', 'partner').ok, '机身合作投保');
  const a = { uid: 'A1', type: 'A320neo', mode: 'own', age: 2, cond: 90 };
  const acc = { tier: 'moderate', repair: 1000000, fine: 400000, fatalities: 0, injuries: 0, crew: 6, crewDead: 0, type: 'A320neo' };
  const pay = I.settleAccident(env.g, acc, a);
  assert(acc.ins.hull === 820000, '远航机身险到账 82%: ' + acc.ins.hull);
  assert(acc.ins.via.hull === '远航相互保险', '记录保司名');
  assert(pay === 820000, '总赔付一致');
});
ok('未投保时事故不产生赔付', () => {
  const env = makeEnv({ insureLevel: 1 });
  const I = env.Insure;
  const acc = { tier: 'moderate', repair: 1000000, fine: 400000, fatalities: 10, injuries: 5, crew: 6, crewDead: 1, type: 'A320neo' };
  assert(I.settleAccident(env.g, acc, null) === 0, '未投保应赔付 0');
  assert(!acc.ins || acc.ins.total === 0, '记录应为 0');
});

console.log('\n[月度结算与对外业务]');
ok('月度结算：收保费、更新本月客运人次、销售部带来对外利润', () => {
  const env = makeEnv({ insureLevel: 1, withHrStaff: true, pax: 5000 });
  const I = env.Insure;
  I.applyLicense(); I.foundCompany('云雀保险');
  staff(env, 'underwrite', 1, 90, 'bachelor', 28000);
  staff(env, 'sales', 2, 90, 'bachelor', 40000);
  I.setPartner('anlan');
  assert(I.setPolicy('hull', 'partner').ok, '机身合作');
  assert(I.setPolicy('pax', 'partner').ok, '乘客合作');
  env.g.stats.pax = 15000; /* 本月承运 10000 人次 */
  const cash0 = env.g.cash;
  const out = I.settleMonthly(env.g, 60);
  const hullPrem = Math.round(I.basePremium('hull') * 1.02);
  const paxPrem = Math.round(10000 * 0.55 * 0.96);
  const prem = hullPrem + paxPrem;
  const ext = Math.round(I.powers().sales * 80000);
  assert(ext > 0, '销售部应有对外业务利润');
  assert(env.g.insure.monthPax === 10000, '本月客运人次应=10000: ' + env.g.insure.monthPax);
  assert(env.g.insure.stats.premium === prem, '累计保费应=' + prem + '，实际 ' + env.g.insure.stats.premium);
  assert(env.g.insure.stats.extProfit === ext, '对外利润应=' + ext + '，实际 ' + env.g.insure.stats.extProfit);
  assert(out === prem - ext, '结算净额=保费-对外利润');
  assert(env.g.cash === cash0 - prem + ext, '现金应按净额变动');
});

console.log('\n[存档兼容]');
ok('老存档无 insure 字段时 normalize 补齐默认结构', () => {
  const env = makeEnv();
  env.g.insure = undefined;
  const s = env.Insure.normalize(env.g);
  assert(!!s && s.licensed === false && s.company === null, '默认未持牌未设司');
  assert(s.policies.hull.mode === 'off' && s.policies.crew.mode === 'off' && s.policies.pax.mode === 'off', '三类保单默认未投保');
  assert(env.Insure.capacity() === 0 && env.Insure.monthly() === 0, '无人员无成本');
  assert(env.Insure.summary().unlocked === false, '未研究状态');
});
ok('持牌但未设司也能正常汇总', () => {
  const env = makeEnv({ insureLevel: 3 });
  const I = env.Insure;
  I.applyLicense();
  const s = I.summary();
  assert(s.licensed && !s.company, '已持牌未设司');
  assert(s.info.cap === 18 && s.info.group === 0.60, 'Lv.3 字段: ' + JSON.stringify(s.info));
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
