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
function personnelReport(d){
  const day = saveDay(d);
  const hr = (d && d.hr) || {}, off = (d && d.office) || {}, tax = (d && d.tax) || {};
  const crew = Array.isArray(hr.staff) ? hr.staff : [];
  const office = Array.isArray(off.staff) ? off.staff : [];
  const byDept = { econ:0, fin:0, legal:0 };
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
    research: { hr: researchLv(d,'hr'), econ: researchLv(d,'econ'), legal: researchLv(d,'legal') },
    crew: { n: crew.length, monthly: payrollOf(crew) },
    office: { n: office.length, byDept, monthly: payrollOf(office),
      market: off.market ? { month: off.market.month || '', cands: (off.market.cands || []).length } : null },
    contracts,
    tax: {
      mode: (tax.mode === 'audit' ? 'audit' : 'assess'), paid: Math.round(Number(tax.paid) || 0),
      evaded: Math.round(Number(tax.evaded) || 0), audits: Math.round(Number(tax.audits) || 0),
      cooldownLeft: Math.max(0, (Number(tax.cooldown) || 0) - day),
      plans: Object.keys(tax.plans || {}).filter(k => tax.plans[k]),
      evasion: Object.keys(tax.evasion || {}).filter(k => tax.evasion[k])
    },
    finance: { rev: Math.round(last.rev), cost: Math.round(last.cost),
      profit: Math.round(last.rev - last.cost), days: days.length },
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
      const sm = p.match(/^\/api\/saves\/([1-3])$/);
      if (sm) {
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
        for (let slot = 1; slot <= 3; slot++) {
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
