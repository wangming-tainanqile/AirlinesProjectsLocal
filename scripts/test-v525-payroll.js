'use strict';
/**
 * v5.1.25 / 1.0.41 运行时回归：薪酬结构、社保基数、合法解除、人事自动化。
 * ① 浮动工资：名义总包与到手不变 → 敬业度 / 跳槽概率不变，公司成本下降；
 * ② 缴费基数口径：全额 / 基础工资，默认五险一金不是最高规格；
 * ③ 解除方式：协商折扣、过失举证、失败不扣钱不放人；
 * ④ 人事部自动化：续签 / 晋升 / 送训 / 薪酬重组，月度去重。
 * 只加载 hr_v5.1.2.js，内存存档，不碰真实玩家数据。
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
function near(a, b, tol, msg){ assert(Math.abs(a-b)<=(tol==null?1:tol), (msg||'数值')+': '+a+' vs '+b); }

const AC = { a320neo:'A320neo', b738:'B738' };
const HR_LEVELS = [
  { cap:10, trainMul:1,    neg:0,    fault:.20, flex:0,   baseMode:['full'] },
  { cap:16, trainMul:.95,  neg:.08,  fault:.35, flex:.20, baseMode:['full','base'] },
  { cap:24, trainMul:.90,  neg:.15,  fault:.50, flex:.30, baseMode:['full','base'] },
  { cap:32, trainMul:.85,  neg:.22,  fault:.65, flex:.40, baseMode:['full','base'] },
  { cap:42, trainMul:.80,  neg:.30,  fault:.80, flex:.50, baseMode:['full','base'] }
];
const AUTO_LEVELS = [
  { quota:1, skill:[22,34], exp:[0,1], qual:.50, autoTrain:0, autoPromote:0, autoRenew:false, autoPay:0 },
  { quota:2, skill:[30,42], exp:[0,2], qual:.65, autoTrain:1, autoPromote:0, autoRenew:false, autoPay:0 },
  { quota:3, skill:[38,52], exp:[1,3], qual:.80, autoTrain:1, autoPromote:1, autoRenew:true,  autoPay:1 },
  { quota:4, skill:[46,62], exp:[2,5], qual:.90, autoTrain:2, autoPromote:1, autoRenew:true,  autoPay:2 },
  { quota:5, skill:[54,72], exp:[3,7], qual:1,   autoTrain:3, autoPromote:2, autoRenew:true,  autoPay:3 }
];
const WELFARE = {
  items:[
    {key:'office',name:'办公',short:'办公',cost:[0,1,2,3],per:[0,0,0,0]},
    {key:'dining',name:'餐饮',short:'餐补',cost:[0,1,2,3],per:[0,0,0,0]},
    {key:'health',name:'健康',short:'健康',cost:[0,1,2,3],per:[0,0,0,0]},
    {key:'leave', name:'休假',short:'休假',cost:[0,1,2,3],per:[0,0,0,0]}
  ], maxLevel:3,
  effect:{ moodBonus:14, resignMul:.62, riskCut:.10, severeCut:.5, supportCut:.15, strikeMul:.62 },
  get:function(p){ return p.split('.').reduce((v,k)=>v==null?null:v[k],this); }
};

function makeEnv(opts){
  opts = opts||{};
  const hrLv = opts.hrLv == null ? 3 : opts.hrLv;
  const autoLv = opts.autoLv == null ? 5 : opts.autoLv;
  const g = {
    day: opts.day || 900, hour: 900*24, cash: opts.cash == null ? 5e9 : opts.cash,
    rep:60, fleet: opts.fleet || [{type:'A320neo'}], routes:[{id:'r1'}],
    airline:{hq:'CTU'}, research:{done:{}}, hr:null
  };
  if(hrLv) g.research.done.hr = {lv:hrLv};
  if(autoLv) g.research.done.hrAuto = {lv:autoLv};
  const logs=[];
  const window = {
    State:{ get G(){return g;}, day:()=>g.day, log:(s)=>logs.push(s), emit:()=>{} },
    Research:{
      has:(id)=>!!g.research.done[id],
      level:(id)=>g.research.done[id]?(g.research.done[id].lv||1):0,
      levelInfo:(id,v)=>id==='hr'?HR_LEVELS[Math.max(0,Math.min(4,(v||1)-1) )]:AUTO_LEVELS[Math.max(0,Math.min(4,(v||1)-1))]
    },
    RESEARCH_BY_ID:{ hr:{id:'hr',levels:HR_LEVELS}, hrAuto:{id:'hrAuto',levels:AUTO_LEVELS} },
    WELFARE_RULES: WELFARE,
    AC_GET:(id)=>{ const k=AC[String(id||'').toLowerCase()]; return k?{id:k,short:k,cat:'narrow',tier:0}:null; },
    AC_BY_ID:{},
    U:{ money:(n)=>'¥'+Math.round(n).toLocaleString('en-US'), esc:(s)=>String(s), clamp:(v,a,b)=>Math.max(a,Math.min(b,v)) },
    Office:{
      staffOf:(k)=>k==='hr'?[{id:'H1'}]:[],
      power:(k)=>k==='hr'?1:0,
      depts:()=>[{key:'hr',need:1,cap:5}],
      autoDeficit:()=>({econ:0,fin:0,legal:0}),
      autoHire:()=>({ok:false,msg:'无缺口'})
    },
    console: console
  };
  window.window = window;
  const src = fs.readFileSync(path.join(ROOT,'game/js/game/hr_v5.1.2.js'),'utf8');
  const keys = ['window','State','Research','RESEARCH_BY_ID','WELFARE_RULES','AC_GET','AC_BY_ID','U','Office','console','Math','Date','JSON'];
  const vals = [window,window.State,window.Research,window.RESEARCH_BY_ID,window.WELFARE_RULES,window.AC_GET,window.AC_BY_ID,window.U,window.Office,console,Math,Date,JSON];
  new Function(...keys, src)(...vals);
  const HR = window.HR;
  const benefits = {};
  ['pension','medical','unemp','injury','maternity','fund'].forEach(k=>benefits[k]=1);
  ['suppMed','annuity'].forEach(k=>benefits[k]=0);
  const staff = (opts.staff||[]).map((p,i)=>Object.assign({
    id:p.id||('P'+(i+1)), name:p.name||('员'+(i+1)), role:p.role||'pilot', post:p.post==null?1:p.post,
    exp:p.exp==null?4:p.exp, skill:p.skill==null?50:p.skill, salary:p.salary==null?31000:p.salary,
    types:p.types||['A320neo'], benefits:Object.assign({},benefits), channel:p.channel||'social',
    hired:p.hired==null?g.day-800:p.hired, cutDay:0, training:null,
    contract:p.contract||{type:'fixed',start:g.day-800,end:g.day+30,renewals:0,claims:0},
    scold:p.scold||0, expect:1
  },p));
  g.hr = { migrated:true, staff:staff, seq:staff.length, stats:{}, policy:{benefits:Object.assign({},benefits),remember:true}, marketSeed:1, log:[] };
  HR.normalize(g);
  return { window, g, logs, HR };
}
function p(id,o){ return Object.assign({id:id},o||{}); }

console.log('\n[五险一金口径]');
ok('默认五险一金公司费率 34.5%，最高六险二金 40%', () => {
  const e=makeEnv({staff:[p('P1')]});
  const s=e.HR.payrollSummary(e.g);
  near(s.avgRate,34.5,0.01,'默认公司费率');
  near(s.fullRate,40,0.01,'六险二金费率');
  near(e.HR.benefitRate(e.g.hr.staff[0]),0.345,0.0001,'单人费率');
});

console.log('\n[浮动工资与缴费基数]');
ok('固定转绩效：到手、敬业度、跳槽概率不变，公司成本下降', () => {
  const e=makeEnv({hrLv:3, staff:[p('P1')]});
  const em=e.g.hr.staff[0], HR=e.HR;
  const before={ paid:HR.paidSalary(em), mood:HR.moodOf(em), resign:HR.resignP(em),
    cost:HR.payrollCost(em), salary:em.salary };
  const r=HR.setPayMode(em.id,'variable',0.3);
  assert(r.ok,'应可切换：'+JSON.stringify(r));
  near(em.salary,before.salary,0,'名义月薪');
  near(HR.paidSalary(em),before.paid,0,'实际到手');
  near(HR.moodOf(em),before.mood,1e-9,'敬业度');
  near(HR.resignP(em),before.resign,1e-9,'跳槽概率');
  near(HR.payrollCost(em),before.cost,0,'全额基数下公司成本不变');
  near(HR.benefitBase(em),em.salary,0,'full 口径基数仍为全额');
  assert(HR.setBaseMode('base').ok,'行政 Lv.3 应可用基础工资口径');
  assert(HR.payrollCost(em)<before.cost,'切到基础基数后公司成本才下降：'+HR.payrollCost(em)+' vs '+before.cost);
  near(HR.benefitBase(em),em.base,0,'base 口径基数应为基础工资');
  near(HR.moodOf(em),before.mood,1e-9,'改基数不应影响敬业度');
});
ok('行政 Lv.1 不能设浮动工资，也不能改缴费基数', () => {
  const e=makeEnv({hrLv:1, staff:[p('P1')]});
  assert(e.HR.flexCap()===0,'Lv.1 绩效上限应为 0');
  assert(!e.HR.setPayMode('P1','variable',0.3).ok,'Lv.1 不应能转浮动');
  assert(!e.HR.setBaseMode('base').ok,'Lv.1 不应能改基数');
});
ok('绩效系数降到 80% 时敬业度与跳槽概率才会变化', () => {
  const e=makeEnv({hrLv:3, staff:[p('P1')]});
  const em=e.g.hr.staff[0], HR=e.HR;
  HR.setPayMode(em.id,'variable',0.3);
  const mood=HR.moodOf(em), resign=HR.resignP(em);
  em.perfFactor=0.8;
  assert(HR.paidSalary(em)<em.salary,'绩效打折后到手应下降');
  assert(HR.moodOf(em)<mood,'到手下降后敬业度应下降');
  assert(HR.resignP(em)>resign,'到手下降后跳槽概率应上升');
});

console.log('\n[合法解除与赔偿]');
ok('协商解除按行政等级折让，失败不扣钱不放人', () => {
  const e=makeEnv({hrLv:5, staff:[p('P1')], day:1500});
  const HR=e.HR, menu=HR.fireOptions('P1');
  const legal=menu.options.filter(x=>x.key==='legal')[0];
  const nego=menu.options.filter(x=>x.key==='negotiate')[0];
  assert(legal.cost>0,'法定解除应有 N 赔偿');
  near(nego.cost,Math.round(legal.cost*0.7),1,'协商折让 30%');
  near(nego.rate,0.95,0.001,'满级协商成功率');
  const origRandom=Math.random;
  Math.random=()=>0.99;
  try{
    const cash=e.g.cash, n=e.g.hr.staff.length;
    const f=HR.fireWithMode('P1','negotiate');
    assert(!f.ok&&f.failed,'高随机数应谈崩');
    near(e.g.cash,cash,0,'谈崩不应扣钱');
    assert(e.g.hr.staff.length===n,'谈崩不应放人');
  } finally { Math.random=origRandom; }
});
ok('过失解除需要书面记录，举证成立赔偿为 0', () => {
  const e=makeEnv({hrLv:5, staff:[p('P1',{scold:3})]});
  const HR=e.HR;
  const o=HR.fireOptions('P1').options.filter(x=>x.key==='fault')[0];
  assert(o.available,'3 次记录应可举证');
  near(o.cost,0,0,'过失解除赔偿 0');
  const origRandom=Math.random; Math.random=()=>0.01;
  try{
    const r=HR.fireWithMode('P1','fault');
    assert(r.ok,'举证成功应解除：'+JSON.stringify(r));
    near(r.severance,0,0,'赔偿 0');
  } finally { Math.random=origRandom; }
});
ok('记录不足时过失解除不可用', () => {
  const e=makeEnv({hrLv:5, staff:[p('P1',{scold:1})]});
  const o=e.HR.fireOptions('P1').options.filter(x=>x.key==='fault')[0];
  assert(!o.available,'1 次记录不应能举证');
});

console.log('\n[人事部自动化]');
ok('满级人事部月度自动续签/晋升/送训/薪酬重组', () => {
  const e=makeEnv({
    hrLv:5, autoLv:5, day:1500,
    fleet:[{type:'A320neo'},{type:'B738'}],
    staff:[
      p('P1',{role:'pilot',post:0,skill:95,types:['A320neo','B738'],contract:{type:'fixed',start:700,end:1520,renewals:0,claims:0}}),
      p('P2',{role:'pilot',post:0,skill:30,types:['A320neo']}),
      p('P3',{role:'cabin',post:0,skill:30,types:['A320neo']}),
      p('P4',{role:'maint',post:0,skill:30,types:['A320neo']})
    ]
  });
  const HR=e.HR;
  const r=HR.autoManage(e.g,1500);
  assert(r.ok,'应执行：'+JSON.stringify(r));
  assert(r.renewed.length>=1,'应自动续签：'+JSON.stringify(r.renewed));
  assert(r.promoted.length>=1,'应自动晋升：'+JSON.stringify(r.promoted));
  assert(r.trained.length>=1,'应自动送训：'+JSON.stringify(r.trained));
  assert(r.payShaped.length>=1,'应自动薪酬重组：'+JSON.stringify(r.payShaped));
  assert(e.g.hr.staff.some(x=>x.payMode==='variable'),'应有浮动工资人员');
  assert(e.g.hr.autoMgmtLastMonth===50,'应写入月度去重标记');
  const again=HR.autoManage(e.g,1500);
  assert(!again.ok&&/本月已执行/.test(again.skipped),'同月重复应跳过');
});
ok('人事部无人时自动化不生效', () => {
  const e=makeEnv({hrLv:5, autoLv:5, staff:[p('P1')]});
  e.window.Office.staffOf=()=>[];
  const r=e.HR.autoManage(e.g,1500);
  assert(!r.ok&&/无人在岗/.test(r.skipped),'应提示无人在岗：'+JSON.stringify(r));
});
ok('Lv.1 人事部只招聘，不做其他自动化', () => {
  const e=makeEnv({hrLv:5, autoLv:1, staff:[p('P1')]});
  const ap=e.HR.autoPolicy(e.g);
  assert(ap.auto.train===0&&ap.auto.promote===0&&ap.auto.pay===0&&!ap.auto.renew,
    'Lv.1 自动化应全关：'+JSON.stringify(ap.auto));
});

console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
process.exit(fail?1:0);
