'use strict';
/**
 * v5.1.24 / 1.0.40 运行时回归：可派机组口径 + 一键补齐机型资格。
 * ① dispatchAvg 按在飞机架数加权，不被个别冷门机型拉成 0%；
 * ② grounded() 写明每个停飞机型缺哪个岗位几人；
 * ③ 一键补齐：复用在册闲置人员加急签注、不足则招学员再签注，配齐后两型恢复可派；
 * ④ 补齐受编制与现金约束，记录费用与明细。
 * 用最小全局桩真加载 hr_v5.1.2.js，内存存档，不碰真实玩家数据。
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

const AC = {
  c909:'C909', f100:'F100', fc2000h:'FC2000H', a320neo:'A320neo',
  a320ceo:'A320ceo', b738:'B738', c919:'C919'
};
function makeEnv(opts) {
  opts = opts || {};
  const g = {
    day: 620, hour: 620*24, cash: opts.cash == null ? 5000000000 : opts.cash, rep: 60,
    fleet: opts.fleet || [], routes: [{ id:'r1' }], airline: { hq:'CTU' },
    research: { done: {} }, hr: null
  };
  g.research.done.hr = { lv: 5 };
  const logs=[];
  const window = {
    State: { get G(){return g;}, day:()=>g.day, log:(s)=>logs.push(s), emit:()=>{} },
    Research: { has:(id)=>!!g.research.done[id], level:(id)=>g.research.done[id]?(g.research.done[id].lv||1):0 },
    RESEARCH_BY_ID: { hr:{ id:'hr', levels:[
      {cap:10,trainMul:1},{cap:16,trainMul:.95},{cap:24,trainMul:.9},
      {cap:32,trainMul:.85},{cap:42,trainMul:.8}
    ] } },
    AC_GET: (id)=>{ const k=AC[String(id||'').toLowerCase()]; return k?{id:k,short:k,cat:'narrow',tier:0}:null; },
    AC_BY_ID: {},
    U: { money:(n)=>'¥'+Math.round(n).toLocaleString('en-US'), esc:(s)=>String(s), clamp:(v,a,b)=>Math.max(a,Math.min(b,v)) },
    console: console
  };
  window.window = window;
  const src = fs.readFileSync(path.join(ROOT,'game/js/game/hr_v5.1.2.js'),'utf8');
  const keys=['window','State','Research','RESEARCH_BY_ID','AC_GET','AC_BY_ID','U','console','Math','Date','JSON'];
  const vals=[window,window.State,window.Research,window.RESEARCH_BY_ID,window.AC_GET,window.AC_BY_ID,window.U,console,Math,Date,JSON];
  new Function(...keys, src)(...vals);
  const HR=window.HR;
  if(opts.staff) g.hr={ migrated:true, staff:opts.staff, seq:opts.staff.length, stats:{}, policy:{benefits:{}}, marketSeed:1 };
  return { window, g, logs, HR };
}

function person(id,role,types,extra){
  return Object.assign({ id:id, name:'测'+id, role:role, post:'学员', exp:0, skill:20,
    salary:8000, types:types||[], benefits:{}, channel:'campus', hired:1, cutDay:0,
    training:null, contract:{type:'open',start:1} }, extra||{});
}
/* v5.1.27：机组需求按「每架飞机」计 —— 同型 4 架就要 4 倍持照席位（8 飞 / 8 客 / 4 机务） */
const FULL_TYPES=['C909','A320neo','A320ceo','B738','C919'];
function fullFleet(){
  const fleet=[];
  FULL_TYPES.forEach(t=>{ for(let i=0;i<4;i++) fleet.push({type:t}); });
  return fleet;
}
function fullStaff(){
  const st=[]; let n=0;
  FULL_TYPES.forEach(t=>{
    for(let k=0;k<4;k++){
      ['pilot','pilot','cabin','cabin','maint'].forEach(r=>{ st.push(person('P'+(++n),r,[t])); });
    }
  });
  return st;
}

console.log('\n[可派机组加权口径]');
ok('dispatchAvg 按架数加权，不被个别停飞机型拉成 0%', () => {
  const st=fullStaff();
  /* FC2000H 只有客舱2+机务1，缺飞行；F100 只有飞行2+客舱2，缺机务 */
  st.push(person('X1','cabin',['FC2000H']), person('X2','cabin',['FC2000H']), person('X3','maint',['FC2000H']));
  st.push(person('Y1','pilot',['F100']), person('Y2','pilot',['F100']), person('Y3','cabin',['F100']), person('Y4','cabin',['F100']));
  const fleet=fullFleet();
  fleet.push({type:'FC2000H'}); for(let i=0;i<3;i++) fleet.push({type:'F100'});
  const e=makeEnv({staff:st,fleet:fleet});
  e.HR.normalize(e.g);
  const sum=e.HR.summary();
  assert(sum.dispatchMin===0, '最小可派应为 0（有停飞机型）');
  assert(sum.dispatchAvg>0.8, '加权可派应 >0.8，实际 '+sum.dispatchAvg+'（'+sum.dispatchFleet+' 架）');
  assert(sum.dispatchFleet===24, '在飞机架数应为 24，实际 '+sum.dispatchFleet);
});

ok('grounded() 写明缺哪个岗位几人', () => {
  const st=fullStaff();
  st.push(person('X1','cabin',['FC2000H']), person('X2','cabin',['FC2000H']), person('X3','maint',['FC2000H']));
  st.push(person('Y1','pilot',['F100']), person('Y2','pilot',['F100']), person('Y3','cabin',['F100']), person('Y4','cabin',['F100']));
  const e=makeEnv({staff:st,fleet:[{type:'FC2000H'},{type:'F100'},{type:'F100'},{type:'F100'},{type:'C909'}]});
  e.HR.normalize(e.g);
  const gr=e.HR.grounded();
  assert(gr.length===2, '应有两个停飞机型，实际 '+gr.map(x=>x.short));
  const fc=gr.filter(x=>x.short==='FC2000H')[0], f1=gr.filter(x=>x.short==='F100')[0];
  assert(fc.lack.some(l=>l.role==='pilot'&&l.short===2), 'FC2000H 应缺 2 名飞行：'+JSON.stringify(fc.lack));
  /* v5.1.27：F100 有 3 架，按架数累计需 6 飞 / 6 客 / 3 机务；现有 2 飞 / 2 客 / 0 机务 */
  assert(f1.n===3, 'F100 应为 3 架，实际 '+f1.n);
  assert(f1.lack.some(l=>l.role==='maint'&&l.short===3&&l.need===3), 'F100 应缺 3 名机务（3 架×1）：'+JSON.stringify(f1.lack));
  assert(f1.lack.some(l=>l.role==='pilot'&&l.short===4&&l.need===6), 'F100 应缺 4 名飞行（6 席-2 人）：'+JSON.stringify(f1.lack));
  assert(f1.lack.some(l=>l.role==='cabin'&&l.short===4&&l.need===6), 'F100 应缺 4 名客舱（6 席-2 人）：'+JSON.stringify(f1.lack));
});

console.log('\n[一键补齐机型资格]');
ok('一键补齐后 FC2000H/F100 恢复可派，费用与明细入账', () => {
  const st=fullStaff();
  /* 留 2 名闲置 pilot、1 名闲置 maint 供加急签注 */
  st.push(person('I1','pilot',[]), person('I2','pilot',[]), person('I3','maint',[]));
  st.push(person('X1','cabin',['FC2000H']), person('X2','cabin',['FC2000H']), person('X3','maint',['FC2000H']));
  st.push(person('Y1','pilot',['F100']), person('Y2','pilot',['F100']), person('Y3','cabin',['F100']), person('Y4','cabin',['F100']));
  const e=makeEnv({staff:st,fleet:[{type:'FC2000H'},{type:'F100'},{type:'C909'}]});
  e.HR.normalize(e.g);
  assert(e.HR.dispatchRatio('FC2000H')===0 && e.HR.dispatchRatio('F100')===0, '补齐前应停飞');
  const cash0=e.g.cash;
  const r=e.HR.fillCrew();
  assert(r.ok, '应成功：'+JSON.stringify(r));
  assert(e.HR.dispatchRatio('FC2000H')===1, 'FC2000H 补齐后应可派');
  assert(e.HR.dispatchRatio('F100')===1, 'F100 补齐后应可派');
  assert(r.cost>0 && e.g.cash<cash0, '应扣费用');
  assert(r.assigned.length===3, '应补齐 3 席（2飞行+1机务），实际 '+r.assigned.length);
  assert(r.assigned.every(a=>a.how==='签注'), '应全部走在册闲置人员签注，实际 '+JSON.stringify(r.assigned));
  assert(r.hired.length===0, '有闲置人员时不应新招');
});

ok('无闲置人员时补招学员并签注，受编制约束', () => {
  const st=fullStaff();
  /* 把所有飞行员设为"正在培训"→ pickIdle 跳过，强制走招聘路径 */
  st.forEach(p=>{ if(p.role==='pilot') p.training={type:'C909',day:620,due:630,cost:1}; });
  st.push(person('X1','cabin',['FC2000H']), person('X2','cabin',['FC2000H']), person('X3','maint',['FC2000H']));
  /* 编制按 4 架/型 的满编机队给足，避免新招被编制上限卡住 */
  const e=makeEnv({staff:st,fleet:fullFleet().concat([{type:'FC2000H'}])});
  e.HR.normalize(e.g);
  const before=e.g.hr.staff.length;
  const r=e.HR.fillCrew();
  assert(r.ok, '应成功');
  assert(e.HR.dispatchRatio('FC2000H')===1, 'FC2000H 应可派');
  assert(e.g.hr.staff.length===before+2, '应新招 2 名飞行员，实际 +'+(e.g.hr.staff.length-before));
  assert(r.hired.length===2, '应记录 2 次新招');
  assert(r.assigned.every(a=>a.how==='新招+签注'), '应走新招+签注');
});

ok('现金不足时不硬补，写入未完成明细', () => {
  const st=fullStaff();
  st.push(person('X1','cabin',['FC2000H']), person('X2','cabin',['FC2000H']), person('X3','maint',['FC2000H']));
  const e=makeEnv({staff:st,fleet:[{type:'FC2000H'},{type:'C909'}],cash:0});
  e.HR.normalize(e.g);
  const r=e.HR.fillCrew();
  assert(r.ok, '函数仍应正常返回');
  assert(r.short>0, '应有未完成席');
  assert(e.HR.dispatchRatio('FC2000H')===0, '没钱不应补齐');
});

console.log('\n结果：'+pass+' 通过 / '+fail+' 失败');
process.exit(fail?1:0);
