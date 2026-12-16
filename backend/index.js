'use strict';

/**
 * 本地开发者服务：Node 原生 http，无第三方依赖。
 * 同时托管前端游戏（/game）、开发者面板（/devtools）和 REST/SSE API。
 * 只监听 127.0.0.1，不对外网开放。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');

const API_VERSION = '1.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wasm': 'application/wasm'
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      if (!s) return resolve({});
      try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('JSON 解析失败：' + e.message)); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, root, rel) {
  let p = path.normalize(decodeURIComponent(rel || '')).replace(/^(\.\.[/\\])+/, '');
  if (p.startsWith('/')) p = p.slice(1);
  /* root 可能是相对路径（dataDir 由环境变量/测试传入时就是），
     必须先绝对化再拼：否则 join 出来是相对路径，startsWith 永远不成立，
     表现就是读 mod 脚本一律 403。 */
  const rootAbs = path.resolve(root);
  let file = path.join(rootAbs, p);
  if (file !== rootAbs && !file.startsWith(rootAbs + path.sep)) return json(res, 403, { ok: false, msg: '禁止访问' });
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) return json(res, 404, { ok: false, msg: '文件不存在：' + rel });
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(file).pipe(res);
}

/** 创建并返回 http.Server；调用方决定监听哪个端口（Electron 可用 0 自动分配） */
function createServer(options = {}) {
  const root = options.root || path.resolve(__dirname, '..');
  const dataDir = options.dataDir || path.join(root, 'data');
  const gameDir = options.gameDir || path.join(root, 'game');
  const devDir = options.devtoolsDir || path.join(root, 'devtools');
  const store = new Store(dataDir, gameDir).init();
  const sseClients = new Set();

  store.on((type, payload) => {
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    sseClients.forEach(res => { try { res.write(msg); } catch (e) { sseClients.delete(res); } });
  });


/* ============================================================
   开发者面板：人力与财税快照 / 一键修补（v5.1.6）
   ------------------------------------------------------------
   只读写存档 JSON，不加载游戏脚本：面板是本地开发工具，
   不做业务推导，只把结构摊开、把脏字段补回合法值。
   ============================================================ */
const BEN_RATE={pension:0.160,medical:0.098,unemp:0.0055,injury:0.0035,
  maternity:0.008,fund:0.070,suppMed:0.015,annuity:0.040};
const DEPT_NAME={econ:'经济部',fin:'财务部',legal:'法务部'};

function saveDay(d){ return Math.floor((Number(d && d.hour) || 0) / 24) + 1; }
function researchLv(d,id){
  const v = d && d.research && d.research.done && d.research.done[id];
  if(!v) return 0;
  if(typeof v === 'object' && isFinite(v.lv)) return Math.max(1, Math.floor(v.lv));
  return 1;
}
function payrollOf(list){
  return (list || []).reduce((sum, p) => {
    let rate = 0;
    Object.keys(BEN_RATE).forEach(k => { if(p && p.benefits && p.benefits[k]) rate += BEN_RATE[k]; });
    return sum + Math.round((Number(p && p.salary) || 0) * (1 + rate));
  }, 0);
}
function contractOf(p, day){
  const c = p && p.contract;
  if(!c || typeof c !== 'object') return { state:'none' };
  if(c.type === 'open') return { state:'open', left:null };
  if(c.type === 'dispatch') return { state:'dispatch', left:null };
  const left = (Number(c.end) || 0) - day;
  return { state: left < 0 ? 'expired' : (left <= 60 ? 'due' : 'ok'), left };
}
/* v5.1.12：工会快照（后端只读 JSON，不加载游戏脚本） */
function unionRaw(d){
  if(!d.union || typeof d.union !== 'object') {
    d.union = { established:false, name:'', reps:[], strikes:[], apps:[], seq:1,
      config:{ noticeDays:7, quorum:0.5, essentialRatio:0.34 },
      stats:{}, log:[] };
  }
  const u = d.union;
  if(!Array.isArray(u.reps)) u.reps = [];
  if(!Array.isArray(u.strikes)) u.strikes = [];
  if(!Array.isArray(u.apps)) u.apps = [];
  if(!Array.isArray(u.log)) u.log = [];
  if(!u.stats || typeof u.stats !== 'object') u.stats = {};
  if(!u.config || typeof u.config !== 'object') u.config = { noticeDays:7, quorum:0.5, essentialRatio:0.34 };
  if(!Number.isFinite(u.seq)) u.seq = 1;
  return u;
}
function unionReport(d, day){
  const u = d && d.union && typeof d.union === 'object' ? d.union : null;
  if(!u || !u.established) return { established:false, pending:0, active:0, banned:0, repN:0,
    monthly:0, strikes:0, apps:0, name:'' };
  const strikes = Array.isArray(u.strikes) ? u.strikes : [];
  const apps = Array.isArray(u.apps) ? u.apps : [];
  const cfg = u.config && typeof u.config === 'object' ? u.config
    : { noticeDays:7, quorum:0.5, essentialRatio:0.34 };
  return {
    established:true, name:String(u.name || ''), foundedDay:Number(u.foundedDay) || 0,
    repN:(u.reps || []).length,
    monthly:Math.round(90000 / 12 + (u.reps || []).length * 0),
    pending:apps.filter(a => a && a.status === 'pending').length,
    active:strikes.filter(s => s && ['filing','scheduled','active'].indexOf(s.status) >= 0).length,
    banned:strikes.filter(s => s && s.status === 'banned').length,
    strikes:strikes.length, apps:apps.length,
    config:cfg,
    sample:strikes.slice(0,3).map(s => ({ id:s.id, base:s.base, status:s.status,
      leader:s.leader && s.leader.name, support:s.support })),
    requests:apps.slice(0,5).map(a => ({ id:a.id, from:a.from, status:a.status,
      base:a.base, voteYes:a.voteYes, voteNo:a.voteNo }))
  };
}

/* v5.1.15：工作环境关怀快照（后端只读 JSON，按在册人数估算月费） */
function welfareReport(d){
  const ITEMS = [
    { key:'office', name:'办公与值勤环境', cost:[0,1800000,4200000,9000000], per:[0,260,620,1300] },
    { key:'dining', name:'餐饮与通勤',     cost:[0,1200000,3000000,6600000], per:[0,220,520,1100] },
    { key:'health', name:'健康与体检',     cost:[0,1500000,3600000,7800000], per:[0,240,560,1200] },
    { key:'leave',  name:'休假与团建',     cost:[0,900000,2400000,5400000],  per:[0,180,440,950] }
  ];
  const hr = (d && d.hr) || {}, w = (hr.welfare && typeof hr.welfare === 'object') ? hr.welfare : {};
  const n = Array.isArray(hr.staff) ? hr.staff.length : 0;
  let sum = 0, monthly = 0;
  const items = ITEMS.map(it => {
    const lv = Math.max(0, Math.min(3, Math.floor(Number(w[it.key]) || 0)));
    sum += lv; monthly += (it.per[lv] || 0) * n;
    return { key:it.key, name:it.name, level:lv, per:(it.per[lv] || 0) };
  });
  return { care:Math.round(sum / (ITEMS.length * 3) * 100), monthly:Math.round(monthly),
    head:n, items };
}

/* v5.1.17：保险业快照（后端只读 JSON，不加载游戏脚本） */
function insuranceReport(d){
  const ins = (d && d.insure && typeof d.insure === 'object') ? d.insure : {};
  const lv = researchLv(d, 'insure');
  const co = (ins.company && typeof ins.company === 'object') ? ins.company : null;
  const staff = co && Array.isArray(co.staff) ? co.staff : [];
  const st = (ins.stats && typeof ins.stats === 'object') ? ins.stats : {};
  const pol = (ins.policies && typeof ins.policies === 'object') ? ins.policies : {};
  const modeOf = k => (pol[k] && (pol[k].mode === 'partner' || pol[k].mode === 'self')) ? pol[k].mode : 'off';
  return {
    unlocked: lv > 0, level: lv, licensed: !!ins.licensed, licDay: Math.round(Number(ins.licDay) || 0),
    company: co ? { name: co.name || '', foundedDay: Math.round(Number(co.foundedDay) || 0),
      staff: staff.length, monthly: payrollOf(staff),
      market: (co.market && Array.isArray(co.market.cands)) ? co.market.cands.length : 0 } : null,
    group: !!ins.group, partner: ins.partner || '',
    policies: { hull: modeOf('hull'), crew: modeOf('crew'), pax: modeOf('pax') },
    stats: {
      premium: Math.round(Number(st.premium) || 0), claimsPaid: Math.round(Number(st.claimsPaid) || 0),
      claimsCount: Math.round(Number(st.claimsCount) || 0), extProfit: Math.round(Number(st.extProfit) || 0),
      groupSaved: Math.round(Number(st.groupSaved) || 0)
    }
  };
}

/* v1.0.41：薪酬结构与缴费基数快照（调试视图；不含保险子公司自保费率折算） */
const BEN_RATE_V41 = { pension:0.160, medical:0.098, unemp:0.0055, injury:0.0035,
  maternity:0.008, fund:0.070, suppMed:0.015, annuity:0.040 };
function payrollReportV41(d, crew){
  const hr = (d && d.hr) || {};
  const mode = (hr.payroll && hr.payroll.baseMode === 'base') ? 'base' : 'full';
  let rateSum = 0, full = 0, actual = 0, variable = 0, exposure = 0;
  crew.forEach(p => {
    if(!p) return;
    const rate = Object.keys(BEN_RATE_V41).reduce((s,k) => s + ((p.benefits && p.benefits[k]) ? BEN_RATE_V41[k] : 0), 0);
    rateSum += rate;
    const sal = Number(p.salary) || 0;
    const base = (mode === 'base' && p.payMode === 'variable') ? (Number(p.base) || 0) : sal;
    full += sal * rate; actual += base * rate;
    if(p.payMode === 'variable') variable++;
    exposure += Math.max(0, sal - base) * rate;
  });
  return { mode:mode, variable:variable, avgRate:Math.round((rateSum / Math.max(1, crew.length)) * 1000) / 10,
    full:Math.round(full), benefit:Math.round(actual), saved:Math.round(full - actual),
    exposure:Math.round(exposure), autoMgmtLastMonth:Number(hr.autoMgmtLastMonth) || -1 };
}

function personnelReport(d){
  const day = saveDay(d);
  const hr = (d && d.hr) || {}, off = (d && d.office) || {}, tax = (d && d.tax) || {};
  const crew = Array.isArray(hr.staff) ? hr.staff : [];
  const office = Array.isArray(off.staff) ? off.staff : [];
  const byDept = { econ:0, fin:0, legal:0, hr:0 };
  office.forEach(p => { if(p && byDept[p.dept] != null) byDept[p.dept]++; });
  const contracts = { expired:0, due:0, probation:0 };
  crew.concat(office).forEach(p => {
    const c = contractOf(p, day);
    if(c.state === 'expired') contracts.expired++;
    else if(c.state === 'due') contracts.due++;
    if(p && p.contract && p.contract.probationEnd && Number(p.contract.probationEnd) > day) contracts.probation++;
  });
  const days = (d && d.finance && d.finance.daily) || [];
  const last = days.slice(-30).reduce((a, x) => ({
    rev: a.rev + (Number(x && x.rev) || 0), cost: a.cost + (Number(x && x.cost) || 0)
  }), { rev:0, cost:0 });
  return {
    day, cash: Number(d && d.cash) || 0,
    research: { hr: researchLv(d,'hr'), hrAuto: researchLv(d,'hrAuto'),
      insure: researchLv(d,'insure'),
      econ: researchLv(d,'econ'), legal: researchLv(d,'legal'), labor: researchLv(d,'labor') },
    insure: insuranceReport(d),
    autoHire: (() => {
      const lv = researchLv(d, 'hrAuto');
      const st = (d.hr && d.hr.stats) || {};
      const QUOTA = [0,1,2,3,4,5][Math.min(5, Math.max(0, lv))] || 0;
      const deptStaff = office.filter(p => p && p.dept === 'hr').length;
      const active = lv > 0 && deptStaff > 0;
      return { unlocked: lv > 0, level: lv, baseQuota: QUOTA,
        quota: active ? QUOTA : 0, active, deptStaff,
        hired: Math.round(Number(st.autoHired) || 0),
        lastMonth: Number(d.hr && d.hr.autoLastMonth) || -1 };
    })(),
    reports: (() => {
      const ms = (d.reports && Array.isArray(d.reports.months)) ? d.reports.months : [];
      const last = ms[ms.length - 1] || null;
      return { count: ms.length, latest: last ? { m:last.m, day:last.day,
        depts:(last.deps||[]).map(x => ({key:x.key,name:x.name,lines:(x.lines||[]).length})) } : null };
    })(),
    crew: { n: crew.length, monthly: payrollOf(crew) },
    payroll: payrollReportV41(d, crew),
    office: { n: office.length, byDept, monthly: payrollOf(office),
      market: off.market ? { month: off.market.month || '', cands: (off.market.cands || []).length } : null },
    contracts,
    tax: {
      mode: (tax.mode === 'audit' ? 'audit' : 'assess'), paid: Math.round(Number(tax.paid) || 0),
      evaded: Math.round(Number(tax.evaded) || 0), audits: Math.round(Number(tax.audits) || 0),
      cooldownLeft: Math.max(0, (Number(tax.cooldown) || 0) - day),
      plans: Object.keys(tax.plans || {}).filter(k => tax.plans[k]),
      evasion: Object.keys(tax.evasion || {}).filter(k => tax.evasion[k]),
      donate: (() => {
        const dn = tax.donate || {};
        const profit = last.rev - last.cost;
        const cap = tax.mode === 'audit' ? Math.round(Math.max(0, profit) * 12 * 0.12) : 0;
        const carry = (Array.isArray(dn.carry) ? dn.carry : []).reduce((s, c) => s + (Math.max(0, Number(c && c.left) || 0)), 0);
        return { yearAmt: Math.round(Number(dn.yearAmt) || 0), total: Math.round(Number(dn.total) || 0),
          cap, carry: Math.round(carry), yearRep: Number(dn.yearRep) || 0,
          hist: (Array.isArray(dn.hist) ? dn.hist : []).slice(-5).reverse() };
      })()
    },
    tender: (() => {
      const td = (d && d.tender) || {};
      const open = Array.isArray(td.open) ? td.open : [];
      return { open: open.map(o => ({ id:o.id, type:o.typeName || o.type, project:o.project,
        client:o.client, budget:Math.round(Number(o.budget) || 0), dueIn:Math.max(0, (Number(o.dueAt) || 0) - day),
        bidded: !!o.myBid, myBid: o.myBid ? { price:o.myBid.price, bribe:o.myBid.bribe,
          chance:Math.round((Number(o.myBid.chance) || 0) * 100) } : null })),
        perform:(Array.isArray(td.perform) ? td.perform : []).map(p => ({ id:p.id, project:p.project,
          each:Math.round(Number(p.each) || 0), left:Number(p.left) || 0 })),
        wins:Number(td.wins) || 0, losses:Number(td.losses) || 0,
        bribeTag:Number(td.bribeTag) || 0, blackLeft:Math.max(0, (Number(td.blackUntil) || 0) - day),
        archive:(Array.isArray(td.archive) ? td.archive : []).slice(0, 8) };
    })(),
    finance: { rev: Math.round(last.rev), cost: Math.round(last.cost),
      profit: Math.round(last.rev - last.cost), days: days.length },
    welfare: welfareReport(d),
    union: unionReport(d, day),
    people: crew.slice(0, 6).map(p => ({
      id:p.id, name:p.name, kind:'crew', role:p.role, post:p.post,
      salary:p.salary, contract:contractOf(p, day).state
    })).concat(office.slice(0, 8).map(p => ({
      id:p.id, name:p.name, kind:DEPT_NAME[p.dept] || p.dept, role:p.dept, post:p.post,
      salary:p.salary, contract:contractOf(p, day).state
    })))
  };
}

function personnelAction(d, action, body){
  if(!d || typeof d !== 'object') return { ok:false, msg:'存档结构异常' };
  const day = saveDay(d);
  const hr = d.hr && typeof d.hr === 'object' ? (d.hr = d.hr) : (d.hr = {});
  const off = d.office && typeof d.office === 'object' ? (d.office = d.office) : (d.office = {});
  if(!Array.isArray(hr.staff)) hr.staff = [];
  if(!Array.isArray(off.staff)) off.staff = [];
  if(!off.market || typeof off.market !== 'object') off.market = { month:'', cands:[] };
  if(!d.tax || typeof d.tax !== 'object') d.tax = {};

  if(action === 'normalize'){
    let fixed = 0;
    hr.staff.concat(off.staff).forEach(p => {
      if(!p || typeof p !== 'object') return;
      if(!p.contract || typeof p.contract !== 'object'){
        p.contract = { type:p.channel === 'dispatch' ? 'dispatch' : 'fixed',
          start:Number(p.hired) || 1,
          end:p.channel === 'dispatch' ? 0 : Math.max((Number(p.hired) || 1) + 1095, day + 90),
          probationEnd:0, renewals:0, claims:0 };
        fixed++;
      }
      if(typeof p.salary !== 'number' || !isFinite(p.salary)){ p.salary = 0; fixed++; }
    });
    if(!Number.isFinite(off.seq)) off.seq = off.staff.length;
    return { ok:true, note:'补齐：' + fixed + ' 处合同 / 薪资字段' };
  }
  if(action === 'renewAll'){
    let n = 0;
    hr.staff.concat(off.staff).forEach(p => {
      const c = p && p.contract;
      if(!c || c.type !== 'fixed') return;
      if((Number(c.end) || 0) - day > 90) return;
      c.end = Math.max(day, Number(c.end) || day) + 1095;
      c.renewals = (Number(c.renewals) || 0) + 1;
      c.claims = 0;
      n++;
    });
    return { ok:true, note:n ? ('续签 ' + n + ' 份到期合同为三年固定期限') : '没有到期待续签的合同' };
  }
  if(action === 'clearTax'){
    d.tax.evaded = 0;
    d.tax.cooldown = 0;
    d.tax.mode = d.tax.mode === 'audit' ? 'audit' : 'assess';
    return { ok:true, note:'已清空逃税数额与整改期（征收方式保留）' };
  }
  if(action === 'market'){
    off.market = { month:'', cands:[] };
    return { ok:true, note:'人才市场已重置，进游戏后按当月刷新' };
  }
  if(action === 'clearOffice'){
    const n = off.staff.length;
    off.staff = [];
    return { ok:true, note:'清空职能部门 ' + n + ' 人（工资与险金一并消失）' };
  }
  if(action === 'hireOffice'){
    const want = { econ:[28000,'经济研究员'], fin:[18000,'会计'], legal:[24000,'法务专员'] };
    const needOf = lv => 1 + Math.floor(lv / 2);
    const added = [];
    Object.keys(want).forEach(k => {
      const lv = researchLv(d, k === 'legal' ? 'legal' : 'econ');
      if(!lv) return;
      const cap = needOf(lv) + 2;
      const have = off.staff.filter(p => p && p.dept === k).length;
      if(have >= cap) return;
      const id = 'O' + ((Number(off.seq) || 0) + 1);
      off.seq = (Number(off.seq) || 0) + 1;
      off.staff.push({
        id, name:'开发者补员' + (off.staff.length + 1), dept:k, post:0, postName:want[k][1],
        age:32, edu:'master', eduName:'硕士', school:'上海财经大学', major:'经济学',
        politics:'masses', politicsName:'群众', party:'', exp:6, skill:55,
        salary:want[k][0], wanted:want[k][0], benefits:{pension:1,medical:1,unemp:1,injury:1,maternity:1,fund:1},
        mood:60, channel:'absorb', hired:day, cutDay:0, prev:'开发者面板补录', note:'',
        contract:{ type:'fixed', start:day, end:day + 1095, probationEnd:0, renewals:0, claims:0 }
      });
      added.push(DEPT_NAME[k]);
    });
    return { ok:true, note: added.length ? ('补录 ' + added.join('、') + ' 各 1 人') : '各部门已满编或未解锁' };
  }
  /* ---- v5.1.15 工作环境调试 ---- */
  if(action === 'welfareMax' || action === 'welfareClear'){
    if(!hr.welfare || typeof hr.welfare !== 'object') hr.welfare = {};
    const lv = action === 'welfareMax' ? 3 : 0;
    ['office','dining','health','leave'].forEach(k => { hr.welfare[k] = lv; });
    const w = welfareReport(d);
    return { ok:true, note:(lv ? '四项关怀全部拉满（关怀分 '+w.care+'）' : '关怀投入已清零') +
      ' · 月费 ' + w.monthly.toLocaleString('en-US') };
  }
  /* ---- v5.1.12 工会调试 ---- */
  const un = unionRaw(d);
  if(action === 'establishUnion'){
    if(un.established) return { ok:false, msg:'工会已登记' };
    if(hr.staff.length < 3) return { ok:false, msg:'至少需要 3 名在册职工' };
    const cost = 600000;
    if((Number(d.cash) || 0) < cost) return { ok:false, msg:'现金不足，登记费 60 万' };
    d.cash = Math.round(d.cash - cost);
    un.established = true;
    un.name = String(body && body.name || ((d.airline && d.airline.name) || '公司') + '工会').slice(0,18);
    un.foundedDay = day;
    const founder = hr.staff.filter(p => p && p.role === 'union')[0] || hr.staff[0];
    if(founder){
      founder.unionRep = true;
      founder.unionRole = 'founder';
      un.founderId = founder.id;
      un.reps.push({ personId:founder.id, name:founder.name, from:'founder', joinedDay:day, loyalty:100 });
    }
    un.stats.established = (Number(un.stats.established) || 0) + 1;
    return { ok:true, note:'已登记工会「' + un.name + '」，扣登记费 60 万；此后罢工须申请审批' };
  }
  if(action === 'spawnStrike'){
    const codes = Object.keys(d.bases || {});
    const base = String(body && body.base || codes[0] || 'PEK');
    const id = 'S' + (un.seq++);
    const st = {
      id, base, day, startDay:day, endDay:day + 5,
      origin:String(body && body.origin || 'employee'),
      status:un.established ? 'filing' : 'active', legal:false,
      support:0.65, leader:{ id:'L' + (un.seq++), name:'调试代表', origin:'employee',
        personId:'', role:'employee', salary:28000, skill:55, exp:5,
        benefits:[], suspicion:0, attempts:0, coopted:false },
      demand:{ pay:0.08, benefits:[], recognition:true },
      permit:'', appId:'', settle:'', coopt:{ attempts:0, coopted:false },
      lastCharged:0, effectApplied:0
    };
    un.strikes.unshift(st);
    if(un.established){
      const app = { id:'A' + (un.seq++), strikeId:id, ref:'', base, from:st.origin,
        day, deadline:day + 14, noticeDay:day + (Number(un.config.noticeDays) || 7),
        voteYes:Math.max(1, Math.round(hr.staff.length * 0.65)), voteNo:Math.max(0, Math.floor(hr.staff.length * 0.35)),
        voters:hr.staff.length, status:'pending', decidedDay:0, reason:'' };
      un.apps.unshift(app);
      st.appId = app.id;
      un.stats.filed = (Number(un.stats.filed) || 0) + 1;
    }
    return { ok:true, note:'已生成 ' + base + ' 基地调试罢工 ' + id +
      (un.established ? '，并已向工会提交申请' : '（未建会，直接生效）') };
  }
  if(action === 'approveAll' || action === 'rejectAll'){
    let n = 0;
    un.apps.forEach(a => {
      if(!a || a.status !== 'pending') return;
      a.status = action === 'approveAll' ? 'approved' : 'rejected';
      a.decidedDay = day;
      const st = un.strikes.filter(s => s && s.id === a.strikeId)[0];
      if(st){
        if(action === 'rejectAll'){ st.status = 'banned'; st.legal = false; }
        else {
          const total = Math.max(1, Number(a.voteYes) + Number(a.voteNo));
          if(Number(a.voteYes) / total >= (Number(un.config.quorum) || 0.5)){
            st.legal = true; st.permit = a.id; st.status = 'scheduled';
            st.startDay = Math.max(day, Number(a.noticeDay) || day);
          }else { a.status = 'invalid'; st.status = 'banned'; st.legal = false; }
        }
      }
      n++;
    });
    un.stats.approved = (Number(un.stats.approved) || 0) + (action === 'approveAll' ? n : 0);
    un.stats.rejected = (Number(un.stats.rejected) || 0) + (action === 'rejectAll' ? n : 0);
    return { ok:true, note:action === 'approveAll' ? ('批准 ' + n + ' 份申请（表决不达门槛的按无效处理）') : ('驳回 ' + n + ' 份申请') };
  }
  if(action === 'clearStrikes'){
    const n = un.strikes.length + un.apps.length;
    un.strikes = []; un.apps = [];
    return { ok:true, note:'清空罢工与申请记录 ' + n + ' 条' };
  }
  if(action === 'setUnionRules'){
    if(!un.established) return { ok:false, msg:'工会尚未登记' };
    const b = body || {};
    if(b.noticeDays != null) un.config.noticeDays = Math.max(3, Math.min(21, Math.round(Number(b.noticeDays) || 7)));
    if(b.quorum != null) un.config.quorum = Math.max(0.3, Math.min(0.7, Number(b.quorum) || 0.5));
    if(b.essentialRatio != null) un.config.essentialRatio = Math.max(0.2, Math.min(0.6, Number(b.essentialRatio) || 0.34));
    return { ok:true, note:'规则更新：通知 ' + un.config.noticeDays + ' 天 · 表决 ' +
      Math.round(un.config.quorum * 100) + '% · 必要岗位 ' + Math.round(un.config.essentialRatio * 100) + '%' };
  }
  /* v5.1.16：人事部自动招聘的执行标记重置、清空月报 */
  if(action === 'autoReset'){
    hr.autoLastMonth = -1;
    hr.autoMgmtLastMonth = -1;
    return { ok:true, note:'已重置本月自动招聘与自动化标记，下次月度结算可再跑一次' };
  }
  /* v5.1.25：缴费基数口径、全员薪酬结构、自动化月度标记 */
  if(action === 'baseModeFull' || action === 'baseModeBase'){
    const mode = action === 'baseModeBase' ? 'base' : 'full';
    if(!hr.payroll || typeof hr.payroll !== 'object') hr.payroll = {};
    hr.payroll.baseMode = mode;
    return { ok:true, note:'缴费基数口径已设为「' + (mode === 'base' ? '合同基础工资' : '工资总额') + '」' };
  }
  if(action === 'payShapeVar' || action === 'payShapeFixed'){
    const variable = action === 'payShapeVar';
    const lv = researchLv(d, 'hr');
    const cap = [0,0,0.20,0.30,0.40,0.50][Math.min(5, Math.max(0, lv))] || 0;
    if(variable && cap <= 0) return { ok:false, msg:'行政部等级不足，Lv.2 才能设浮动工资' };
    let n = 0;
    hr.staff.forEach(p => {
      if(!p || typeof p !== 'object') return;
      p.salary = Number(p.salary) || 0;
      p.payMode = variable ? 'variable' : 'fixed';
      p.perfRatio = variable ? cap : 0;
      p.base = variable ? Math.round(p.salary * (1 - cap)) : p.salary;
      p.perf = p.salary - p.base;
      n++;
    });
    return { ok:true, note:'已把 ' + n + ' 人薪酬结构设为「' + (variable ? ('基础 + 绩效 ' + Math.round(cap*100) + '%') : '全额固定') + '」' };
  }
  if(action === 'clearReports'){
    const n = (d.reports && Array.isArray(d.reports.months)) ? d.reports.months.length : 0;
    d.reports = { months:[], prev:null };
    return { ok:true, note:'已清空 ' + n + ' 期部门月报' };
  }
  /* v5.1.26：公益捐赠（调试用，直接记台账；正常玩法走游戏内财务页） */
  if(action === 'donate'){
    const amt = Math.max(0, Math.round(Number(body && body.amt) || 0));
    if(!amt) return { ok:false, msg:'请填写捐赠金额' };
    if((Number(d.cash) || 0) < amt) return { ok:false, msg:'现金不足' };
    if(!d.tax.donate || typeof d.tax.donate !== 'object') d.tax.donate = {};
    const dn = d.tax.donate;
    ['yearAmt','yearRep','total'].forEach(k => { if(typeof dn[k] !== 'number' || !isFinite(dn[k])) dn[k] = 0; });
    if(!Array.isArray(dn.carry)) dn.carry = [];
    if(!Array.isArray(dn.hist)) dn.hist = [];
    d.cash = Math.round(d.cash - amt);
    dn.yearAmt += amt; dn.total += amt;
    dn.carry.push({ d:day, amt:amt, left:amt, cut:0 });
    const gain = Math.max(0, Math.min(25 - dn.yearRep, Math.floor(amt / 2000000)));
    d.rep = Math.round(((Number(d.rep) || 0) + gain) * 100) / 100;
    dn.yearRep += gain;
    dn.hist.push({ d:day, amt:amt, cut:0, rep:gain });
    return { ok:true, note:'捐赠 ' + amt + '（调试：全额结转，汇算时按限额扣除）· 声望 +' + gain };
  }
  /* v5.1.26：对公业务调试 —— 强制放标 / 清除黑名单 */
  if(action === 'tdSpawn' || action === 'tdClearBlack'){
    if(!d.tender || typeof d.tender !== 'object') d.tender = { open:[], archive:[], perform:[], seq:1, nextAt:day+3 };
    if(!Array.isArray(d.tender.open)) d.tender.open = [];
    if(action === 'tdClearBlack'){
      d.tender.blackUntil = 0; d.tender.bribeTag = 0;
      return { ok:true, note:'已清除行贿黑名单与污点' };
    }
    const tp = String((body && body.type) || 'charter');
    const types = [
      { key:'charter', name:'包机', bud:[900000,6500000], days:[20,60], weight:{price:.45,rep:.2,qual:.35} },
      { key:'cargo', name:'货运合同', bud:[1200000,8000000], days:[30,90], weight:{price:.55,rep:.1,qual:.35} },
      { key:'block', name:'团队包座', bud:[600000,4200000], days:[15,45], weight:{price:.35,rep:.35,qual:.3} },
      { key:'subsidy', name:'航线补贴', bud:[2500000,15000000], days:[60,180], weight:{price:.2,rep:.45,qual:.35} }
    ];
    const def = types.filter(x => x.key === tp)[0] || types[0];
    const bud = Math.round((def.bud[0] + Math.random() * (def.bud[1] - def.bud[0])) / 50000) * 50000;
    const o = { id:'TD' + (d.tender.seq++), type:def.key, typeName:def.name,
      client:'调试招标方', project:'调试' + def.name + '项目', budget:bud, needRep:0,
      req:{ need:'', minTier:0 }, weight:def.weight, days:def.days[0],
      openAt:day, dueAt:day+7, rivals:[{name:'寰宇航空',style:'低价抢标',price:.88,qual:.92}],
      status:'open', bids:0 };
    d.tender.open.push(o);
    return { ok:true, note:'已强制放标：' + o.project + ' · ' + bud };
  }
  /* v5.1.17：保险业调试 —— 直接把研究拉满、牌照与保险子公司补齐（带 8 名占位员工） */
  if(action === 'insureMax'){
    if(!d.research || typeof d.research !== 'object') d.research = { pts:0, done:{}, labs:{} };
    if(!d.research.done || typeof d.research.done !== 'object') d.research.done = {};
    d.research.done.insure = { lv:5, since:Date.now() };
    const roles = ['actuary','actuary','underwrite','underwrite','underwrite','claims','claims','sales'];
    const names = ['陈精算','周定价','吴核保','郑风控','王承保','冯查勘','褚定损','卫渠道'];
    const staff = roles.map((role, i) => ({
      id:'IS' + (i + 1), name:names[i], role, post: i < 3 ? 1 : 0,
      age: 32, edu:'master', school:'中央财经大学', major:'保险学',
      exp: 8, skill: 78, salary: role === 'actuary' ? 32000 : (role === 'underwrite' ? 28000 : (role === 'claims' ? 24000 : 21000)),
      hired: day
    }));
    d.insure = {
      licensed: true, licDay: day, licCost: 12000000,
      partner: 'taihe', group: true,
      policies: { hull:{ mode:'self' }, crew:{ mode:'self' }, pax:{ mode:'self' } },
      company: { name:((d.airline && d.airline.name) || '集团') + '保险', foundedDay: day,
        cost: 50000000, staff, seq: staff.length,
        market: { month:'', cands:[], seq:0 }, log: [], stats:{ hired:staff.length, fired:0 } },
      stats:{ premium:0, claimsPaid:0, claimsCount:0, extProfit:0, groupSaved:0, hired:staff.length, fired:0, selfClaims:0, months:0 },
      log: [{ day, text:'调试：保险业研究拉满，牌照与保险子公司已就绪', kind:'info' }]
    };
    return { ok:true, note:'保险业已拉满：研究 Lv.5、持牌、保险子公司 8 人、合作保司泰和、三类保单自保、补充险自保开启' };
  }
  if(action === 'insureClear'){
    const had = d.insure ? 1 : 0;
    d.insure = null;
    return { ok:true, note: had ? '已清空保险业数据（研究等级保留）' : '本来就没有保险业数据' };
  }
  return { ok:false, msg:'未知操作：' + action };
}

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;

    try {
      /* ---------------- 系统 ---------------- */
      if (p === '/api/health') return json(res, 200, { ok: true, version: API_VERSION, time: Date.now() });

      if (p === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*'
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`);
        sseClients.add(res);
        const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
        req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
        return;
      }

      /* ---------------- 机型目录 ---------------- */
      if (p === '/api/catalog' && req.method === 'GET') {
        return json(res, 200, store.getCatalog());
      }
      if (p === '/api/catalog/aircraft' && req.method === 'POST') {
        const body = await readBody(req);
        const a = store.upsertAircraft(body);
        /* 关键：通知已打开的游戏端重新拉目录。
           少了这一句，面板确实写进了 catalog.json，但游戏页还拿着旧机型表，
           新机型得等重启才看得到（面板提示「已热更新」也就成了假话）。 */
        store.broadcast('catalog', { at: Date.now(), source: 'devtools', id: a.id });
        return json(res, 200, { ok: true, aircraft: a });
      }
      if (p.startsWith('/api/catalog/aircraft/') && req.method === 'DELETE') {
        const id = decodeURIComponent(p.split('/').pop()).toUpperCase();
        const r = store.deleteAircraft(id);
        store.broadcast('catalog', { at: Date.now(), source: 'devtools', deleted: id });
        return json(res, r.ok ? 200 : 404, r);
      }
      if (p === '/api/catalog/reset' && req.method === 'POST') {
        const cat = store.resetCatalog();
        store.broadcast('catalog', { at: Date.now(), source: 'devtools', reset: true });
        return json(res, 200, { ok: true, count: cat.aircraft.length });
      }

      /* ---------------- mod 目录（data/mods/<id>/manifest.json） ----------------
         mod 只在读取时合并进机型视图，catalog.json 不会被污染；
         开关状态存 data/mods.json，删掉 mod 文件夹即彻底卸载。 */
      if (p === '/api/mods' && req.method === 'GET') {
        return json(res, 200, store.modsInfo());
      }
      if (p === '/api/mods/reload' && req.method === 'POST') {
        return json(res, 200, store.reloadMods());
      }
      if (p === '/api/mods/toggle' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.setModEnabled(b && (b.id || b.folder), !!(b && b.enabled));
        return json(res, r.ok ? 200 : 404, r);
      }
      /* 信任脚本：只能由玩家在游戏里点确认触发，默认拒绝 */
      if (p === '/api/mods/trust' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.setModTrusted(b && (b.id || b.folder), !!(b && b.trusted));
        return json(res, r.ok ? 200 : 404, r);
      }

      /* ---------------- 存档 ---------------- */
      if (p === '/api/saves' && req.method === 'GET') {
        return json(res, 200, { saves: store.listSaves() });
      }
      const sm = p.match(/^\/api\/saves\/(\d+)$/);
      if (sm && Number(sm[1]) >= 1) {
        const slot = Number(sm[1]);
        if (req.method === 'GET') {
          const raw = store.readSave(slot);
          return raw ? json(res, 200, raw) : json(res, 404, { ok: false, msg: '空机位' });
        }
        if (req.method === 'PUT') {
          const body = await readBody(req);
          if (!body.data || typeof body.data !== 'object') return json(res, 400, { ok: false, msg: '缺少 data' });
          const out = store.writeSave(slot, body.data, body.source || 'devtools');
          return json(res, 200, { ok: true, updatedAt: out.updatedAt });
        }
        if (req.method === 'DELETE') {
          const r = store.deleteSave(slot);
          return json(res, r.ok ? 200 : 404, r);
        }
      }
      /* ---------------- 存档迁移 ---------------- */
      if (p === '/api/import/preview' && req.method === 'POST') {
        const body = await readBody(req);
        const raw = (body && body.localStorage) || null;
        const { decodeSave } = require('./unpack');
        const preview = [];
        const prevSlots = Object.keys(raw || {})
          .map(k => { const m = /^ap_save_(\d+)$/.exec(k); return m ? Number(m[1]) : 0; })
          .filter(n => Number.isInteger(n) && n >= 1)
          .sort((a, b) => a - b);
        for (const slot of prevSlots) {
          const main = raw && raw['ap_save_' + slot];
          if (main == null) continue;
          const d = decodeSave(main);
          if (!d || !d.airline) { preview.push({ slot, hasSave: true, broken: true }); continue; }
          const meta = (() => { try { return JSON.parse(raw['ap_meta_' + slot] || 'null'); } catch (e) { return null; } })();
          preview.push({
            slot, hasSave: true,
            name: d.airline.name || (meta && meta.name) || '',
            day: Math.floor((d.hour || 0) / 24) + 1,
            cash: d.cash || 0,
            fleetN: Array.isArray(d.fleet) ? d.fleet.length : 0,
            routesN: Array.isArray(d.routes) ? d.routes.length : 0,
            updatedAt: d.updatedAt || (meta && meta.updatedAt) || 0
          });
        }
        return json(res, 200, { ok: true, slots: preview, format: body && body.format || '' });
      }
      if (p === '/api/import' && req.method === 'POST') {
        const body = await readBody(req);
        const raw = (body && body.localStorage) || (body && body.keys) || null;
        const r = store.importBundle(raw, 'import');
        if (!r.ok) return json(res, 400, r);
        /* 通知游戏端把原始 localStorage 键值写回并重载，走原生存档路径 */
        store.broadcast('import-ready', { rawKeys: r.rawKeys, importedAt: Date.now(), source: 'import' });
        return json(res, 200, r);
      }
      if (p === '/api/export' && req.method === 'GET') {
        return json(res, 200, store.exportBundle());
      }
      if (p === '/api/imported-raw' && req.method === 'GET') {
        const f = path.join(dataDir, 'imported-raw.json');
        if (!fs.existsSync(f)) return json(res, 404, { ok: false, msg: '还没有导入过存档' });
        return json(res, 200, store.readJSON(f, {}));
      }

      /* ---------------- 本地演练：三连诱导 ---------------- */
      if (p === '/api/dev/sanlian') {
        if (req.method === 'GET') return json(res, 200, store.getDevFlags());
        if (req.method === 'POST') {
          const b = await readBody(req);
          const r = store.setDevSanlian(!!(b && b.on));
          return json(res, 200, { ok: true, sanlian: r.sanlian, updatedAt: r.updatedAt });
        }
      }

      /* ---------------- 本地账号 + 本地云 ---------------- */
      if (p === '/api/account' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...store.listAccounts() });
      }
      if (p === '/api/account/login' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.login(b && b.name);
        return json(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/account/logout' && req.method === 'POST') {
        return json(res, 200, store.logout());
      }
      if (p === '/api/account/delete' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.deleteAccount(b && b.name);
        return json(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/cloud/info' && req.method === 'GET') {
        return json(res, 200, { ok: true, ...store.cloudInfo() });
      }
      /* toy 垫片转发云存储调用到这里：未登录返回 null / ok:false，
         游戏端据此显示「云端不可用」，与真在 B 站未登录的行为一致 */
      if (p === '/api/cloud/get' && req.method === 'POST') {
        const b = await readBody(req);
        const values = store.cloudGet(b && b.keys);
        return json(res, values == null ? 401 : 200, values == null ? { ok: false, msg: '未登录本地账号' } : { ok: true, values });
      }
      if (p === '/api/cloud/set' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.cloudSet(b && b.items);
        return json(res, r.ok ? 200 : 401, r);
      }
      if (p === '/api/cloud/del' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.cloudDel(b && b.keys);
        return json(res, r.ok ? 200 : 401, r);
      }

      if (p === '/api/fleet/grant' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.grantAircraft(Number(b.slot) || 1, b.typeId, b.mode, b.op);
        return json(res, r.ok ? 200 : 400, r);
      }
      if (p.startsWith('/api/fleet/') && req.method === 'DELETE') {
        const uid = decodeURIComponent(p.split('/').pop());
        const slot = Number(u.searchParams.get('slot')) || 1;
        const r = store.removeAircraft(slot, uid);
        return json(res, r.ok ? 200 : 400, r);
      }

      /* ---------------- 开发者面板：人力与财税（v5.1.6） ---------------- */
      if (p === '/api/dev/personnel') {
        const slot = Number(u.searchParams.get('slot')) || 1;
        if (req.method === 'GET') {
          const raw = store.readSave(slot);
          if (!raw || !raw.data) return json(res, 404, { ok:false, msg:'机位为空或存档损坏' });
          return json(res, 200, { ok:true, slot, report: personnelReport(raw.data) });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const n = Number(b && b.slot) || slot;
          const raw = store.readSave(n);
          if (!raw || !raw.data) return json(res, 404, { ok:false, msg:'机位为空或存档损坏' });
          const out = personnelAction(raw.data, String((b && b.action) || ''), b);
          if (!out.ok) return json(res, 400, out);
          store.writeSave(n, raw.data, 'devtools-personnel');
          store.broadcast('save', { slot:n, updatedAt:Date.now(), source:'devtools-personnel' });
          return json(res, 200, { ok:true, slot:n, note:out.note, report: personnelReport(raw.data) });
        }
      }

      /* ---------------- 静态资源 ---------------- */
      if (p === '/' || p === '/index.html') {
        res.writeHead(302, { Location: '/game/index.html' });
        return res.end();
      }
      if (p.startsWith('/game/')) return serveStatic(req, res, gameDir, p.slice(6));
      if (p.startsWith('/devtools/')) return serveStatic(req, res, devDir, p.slice(10));
      /* mod 自带的贴图 / 预览图：/mods/<id>/preview.png，只读、限定在 mods 目录内 */
      if (p.startsWith('/mods/')) return serveStatic(req, res, store.modsDir, p.slice(6));
      if (p === '/favicon.ico') return serveStatic(req, res, gameDir, 'favicon.ico');

      return json(res, 404, { ok: false, msg: '未知接口：' + p });
    } catch (e) {
      console.error('[api error]', p, e);
      return json(res, 500, { ok: false, msg: e.message });
    }
  });

  server.store = store;
  return server;
}

module.exports = { createServer, API_VERSION };
