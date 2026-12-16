'use strict';
/**
 * v5.1.26 运行时回归：
 *  1) 公益性捐赠税前扣除（查账征收 12% 限额 / 超额结转 3 年 / 核定不认 / 声望）
 *  2) 对公业务竞标（正常评分、贿赂抬概率、被查罚款黑名单、中标分期、落标退保证金）
 * 用最小全局桩在 Node 里真加载模块，全部内存存档，不碰真实玩家数据。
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
function load(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }
function run(src, keys, vals) { new Function(...keys, src)(...vals); }

function makeEnv(opts){
  opts=opts||{};
  const g={
    hour:((opts.day||40)*24), cash:opts.cash==null?500000000:opts.cash,
    rep:opts.rep==null?30:opts.rep,
    fleet:[{uid:'A1',type:'A320neo',mode:'own',cond:90,op:0},
           {uid:'A2',type:'A320neo',mode:'own',cond:88,op:0},
           {uid:'A3',type:'A321',mode:'own',cond:92,op:0}],
    routes:[{id:'R1'}], airline:{name:'云雀航空',hq:'CTU',code:'AL'},
    service:{cabin:2,catering:2,lounge:1,ife:1,crew:2,wifi:1},
    research:{pts:0,done:{}},
    tax:null,tender:null,office:null,
    stats:{flights:120,pax:5000,cancelled:3,cost:0,revenue:0},
    finance:{today:{rev:0,cost:0},daily:[],months:[]}
  };
  for(let i=0;i<30;i++) g.finance.daily.push({rev:6000000,cost:3000000});
  const stateLog=[];
  const w={};                                  // 唯一的 window
  w.console=console;
  w.State={
    get G(){return g;},
    day:()=>Math.floor((g.hour||0)/24)+1,
    log:(s)=>stateLog.push(s), emit:()=>{},
    serviceScore:()=>0.5,
    netWorth:()=>g.cash+300000000
  };
  const rlv=opts.research||{};
  w.Research={
    has:(id)=>!!rlv[id],
    level:(id)=>rlv[id]||0,
    levelInfo:()=>null
  };
  w.Legal={ level:()=>opts.legal||0 };
  w.Company={ tier:()=>opts.tier||0 };
  w.U={money:(n)=>'¥'+Math.round(n).toLocaleString()};
  w.Toast={show:()=>{}};
  w.RESEARCH_BY_ID={
    ecargo:{name:'货运运营'}, subsidy:{name:'航线补贴'},
    econ:{levels:[{},,{},{},{},{}]}, cargo:{name:'货运运营'}
  };
  w.Office={powerInfo:()=>({head:2,power:1}),power:()=>1,forecastMul:()=>1,monthlyOf:()=>0};
  w.AC_BY_ID={};
  // 数据脚本
  run(load('game/js/data/tender_v5.1.2.js'), ['window'], [w]);
  const MOD_KEYS=['window','State','Research','Office','RESEARCH_BY_ID','AC_BY_ID','U','Toast','console','Math','Date','JSON'];
  const MOD_VALS=[w,w.State,w.Research,w.Office,w.RESEARCH_BY_ID,w.AC_BY_ID,w.U,w.Toast,console,Math,Date,JSON];
  // 模块
  run(load('game/js/game/tender_v5.1.2.js'),
    ['window','State','Research','Legal','Company','U','Toast','console','Math','Date','JSON'],
    [w,w.State,w.Research,w.Legal,w.Company,w.U,w.Toast,console,Math,Date,JSON]);
  run(load('game/js/game/econ_v5.1.2.js'), MOD_KEYS, MOD_VALS);
  return {g,w,Tender:w.Tender,Econ:w.Econ,log:stateLog,
    setLegal:(n)=>{w.Legal.level=()=>n;},
    setTier:(n)=>{w.Company.tier=()=>n;},
    setResearch:(id,lv)=>{w.Research.level=(x)=>x===id?lv:(rlv[x]||0);w.Research.has=(x)=>x===id?!!lv:!!rlv[x];}};
}

function cleanOpen(o){ if(o){ o.needRep=0; o.req={need:'',minTier:0}; } return o; }

console.log('== v5.1.26 捐赠 + 对公竞标回归 ==');

/* ---------- 捐赠 ---------- */
ok('捐赠：查账征收 12% 限额内当期扣除、超额结转', ()=>{
  const e=makeEnv({cash:500000000,research:{econ:3}});
  e.g.tax={mode:'audit',plans:{},evasion:{},history:[],cases:[]};
  const Ec=e.Econ; Ec.normalize(e.g);
  const cap=Ec.donateCap(e.g);
  assert(cap>0,'查账征收应有扣除限额，实际 '+cap);
  const pv1=Ec.donatePreview(Math.round(cap/2));
  assert(pv1.ok&&pv1.cut===Math.round(cap/2)&&pv1.carry===0,
    '限额内应全额当期扣除，实际 cut='+pv1.cut+' carry='+pv1.carry);
  const before=e.g.cash;
  const r=Ec.donate(Math.round(cap/2));
  assert(r.ok&&e.g.cash===before-r.amount,'捐赠应扣现金');
  assert(e.g.rep>30,'捐赠应提升声望');
  const pv2=Ec.donatePreview(cap*2);
  assert(pv2.ok&&pv2.carry>0,'超额部分应结转，实际 carry='+pv2.carry);
  Ec.donate(cap*2);
  assert(Ec.donatePool(e.g).carry>0,'结转池应有余额');
});

ok('捐赠：核定征收不认扣除，全额结转', ()=>{
  const e=makeEnv({cash:500000000,research:{econ:0}});
  e.g.tax={mode:'assess',plans:{},evasion:{},history:[],cases:[]};
  const Ec=e.Econ; Ec.normalize(e.g);
  assert(Ec.donateCap(e.g)===0,'核定征收扣除上限应为 0');
  const pv=Ec.donatePreview(10000000);
  assert(pv.ok&&pv.cut===0&&pv.carry===10000000,'核定征收捐赠全额结转不扣');
});

ok('捐赠：结转 3 年后过期作废', ()=>{
  const e=makeEnv({cash:500000000,research:{econ:3}});
  e.g.tax={mode:'audit',plans:{},evasion:{},history:[],cases:[]};
  const Ec=e.Econ; Ec.normalize(e.g);
  e.g.tax.donate.carry=[{d:1,amt:5000000,left:5000000}];
  e.g.hour=(1+1100)*24;   // 超过 1080 天
  assert(Ec.donatePool(e.g).carry===0,'超过 3 年的结转应作废');
});

/* ---------- 对公竞标 ---------- */
ok('对公：放标、评分口径、正常投标冻结保证金', ()=>{
  const e=makeEnv({cash:500000000});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  assert(o&&o.id&&o.budget>0,'应生成招标');
  assert(o.rivals.length>=2,'应有 2~3 家 AI 对手');
  o.needRep=0;
  const s=T.playerScore(e.g,o,{price:Math.round(o.budget*0.9)});
  assert(s.score>0&&s.score<=1,'评分应在 0~1：'+s.score);
  const bid=T.placeBid(e.g,o.id,{price:Math.round(o.budget*0.9)});
  assert(bid.ok,'投标应成功：'+(bid.msg||''));
  assert(bid.guarantee===Math.round(o.budget*0.9*0.05),'保证金=报价×5%');
});

ok('对公：报价过低废标、声望门槛拦截', ()=>{
  const e=makeEnv({cash:500000000,rep:5});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  o.needRep=0;
  const low=T.placeBid(e.g,o.id,{price:Math.round(o.budget*0.4)});
  assert(!low.ok&&/低价|废标|成本/.test(low.msg),'超低价应废标：'+(low.msg||''));
  o.needRep=200;
  const gated=T.placeBid(e.g,o.id,{price:Math.round(o.budget*0.9)});
  assert(!gated.ok&&/声望/.test(gated.msg),'声望不足应拦截：'+(gated.msg||''));
});

ok('对公：贿赂抬概率、法务等级降低被查率、不超过 30%', ()=>{
  const e=makeEnv({cash:500000000});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  const boost=T.bribeBoost(5000000,o.budget);
  assert(boost>0&&boost<=0.30,'行贿应抬概率且封顶 30%，实际 '+boost);
  const huge=T.bribeBoost(500000000,o.budget);
  assert(huge<=0.30,'巨额行贿也应封顶 30%');
  e.setLegal(1); const risk1=T.bribeRisk(5000000,o.budget);
  e.setLegal(5); const risk5=T.bribeRisk(5000000,o.budget);
  assert(risk5<risk1,'法务等级越高被查率越低：'+risk1+' -> '+risk5);
});

ok('对公：落标退保证金', ()=>{
  const e=makeEnv({cash:500000000});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  o.needRep=0;
  const price=Math.round(o.budget*0.9);
  T.placeBid(e.g,o.id,{price:price});
  const cashAfterBid=e.g.cash;
  const orig=Math.random;
  Math.random=()=>0.999999;  // win chance < 1，必落标
  o.dueAt=1; T.tickDay(e.g,1);
  Math.random=orig;
  assert(e.g.cash>cashAfterBid,'落标应退回保证金：'+cashAfterBid+' -> '+e.g.cash);
  const arch=e.g.tender.archive[0];
  assert(arch&&arch.result==='lose','应记落标档案');
});

ok('对公：贿赂被查进黑名单、罚款、声望损失', ()=>{
  const e=makeEnv({cash:500000000,rep:40,legal:1});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  o.needRep=0;
  const price=Math.round(o.budget*0.9);
  T.placeBid(e.g,o.id,{price:price,bribe:5000000});
  const repBefore=e.g.rep;
  const cashBefore=e.g.cash;
  const orig=Math.random;
  Math.random=()=>0;  // win 必中；bribe risk=0<0 命中 → 被查
  o.dueAt=1; T.tickDay(e.g,1);
  Math.random=orig;
  assert(e.g.rep<repBefore,'被查应掉声望');
  assert(e.g.cash<cashBefore,'被查应罚款（保证金没收 + 罚款）');
  assert(e.g.tender.blackUntil>e.g.hour/24,'应进黑名单');
  assert(e.g.tender.archive[0].result==='bribe','应记被查档案');
});

ok('对公：中标分期兑现、履约完成退履约金', ()=>{
  const e=makeEnv({cash:500000000});
  const T=e.Tender; T.normalize(e.g);
  const o=cleanOpen(T.genOne(e.g));
  o.needRep=0;
  const price=Math.round(o.budget*0.9);
  T.placeBid(e.g,o.id,{price:price});
  const orig=Math.random;
  Math.random=()=>0;  // 必中，无行贿不触发 risk
  o.dueAt=1; T.tickDay(e.g,1);
  Math.random=orig;
  assert(e.g.tender.perform.length===1,'中标应进入履约');
  const pf=e.g.tender.perform[0];
  let got=0;
  for(let i=0;i<3;i++) got+=T.settlePerform(e.g,30*(i+1));
  assert(got===pf.total,'3 期兑现应等于合同额：'+got+' vs '+pf.total);
  assert(e.g.tender.perform.length===0,'履约完成应移出');
});

ok('对公：汇总结构完整', ()=>{
  const e=makeEnv({cash:500000000});
  const T=e.Tender; T.normalize(e.g); cleanOpen(T.genOne(e.g));
  const s=T.summary(e.g);
  assert(s&&Array.isArray(s.open)&&s.open.length>0,'应返回在招列表');
  assert(s.open[0].weight&&s.open[0].dueIn>=0,'应带评标权重与剩余天数');
});

console.log('结果：'+pass+' 通过 / '+fail+' 失败');
process.exit(fail?1:0);
