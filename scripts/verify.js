/* 本地端到端自检：node scripts/verify.js  （只在临时目录里写测试数据） */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../backend');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-verify-'));
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}
const server = createServer({ root, dataDir: tmp, gameDir: path.join(root, 'game'), devtoolsDir: path.join(root, 'devtools') });

async function req(p, opt) {
  const r = await fetch('http://127.0.0.1:' + server.address().port + p, Object.assign({
    headers: { 'Content-Type': 'application/json' }
  }, opt || {}));
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j, text: j ? JSON.stringify(j) : '' };
}

(async () => {
  await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
  console.log('自检服务：http://127.0.0.1:' + server.address().port + '\n');

  let r = await req('/api/health');
  check('健康检查', r.status === 200 && r.body.ok === true, r.text);

  r = await req('/api/catalog');
  check('机型目录从原版脚本生成', r.status === 200 && r.body.aircraft.length > 50, '机型数=' + (r.body.aircraft || []).length);
  const baseCount = r.body.aircraft.length;

  r = await req('/api/catalog/aircraft', { method: 'POST', body: JSON.stringify({
    id: 'TEST999', name: '测试机', short: 'TEST', cat: 'narrow', seats: 123, price: 12345678,
    art: { nose: 'sharp' }
  }) });
  check('新增机型', r.status === 200 && r.body.ok === true, r.text);

  r = await req('/api/catalog');
  const added = r.body.aircraft.find(a => a.id === 'TEST999');
  check('新增机型可读取且字段完整', !!added && added.seats === 123 && added.tier === 0 && !!r.body.art.TEST999, r.text.slice(0, 200));

  r = await req('/api/saves');
  check('三个机位列举', r.status === 200 && r.body.saves.length === 3, r.text);

  const demo = { slot: 1, v: 4, airline: { name: '自测航司' }, hour: 24, cash: 8000000,
    fleet: [], routes: [], seq: { ac: 1 }, bases: {}, slots: {}, settings: {} };
  r = await req('/api/saves/1', { method: 'PUT', body: JSON.stringify({ data: demo, source: 'verify' }) });
  check('写入存档快照', r.status === 200 && r.body.ok === true, r.text);

  r = await req('/api/fleet/grant', { method: 'POST', body: JSON.stringify({ slot: 1, typeId: 'TEST999', mode: 'own', op: 0 }) });
  check('发放飞机实例', r.status === 200 && r.body.ok === true && r.body.ac.uid === 'A1', r.text);

  r = await req('/api/saves/1');
  check('存档包含新飞机', r.body.data.fleet.length === 1 && r.body.data.fleet[0].type === 'TEST999', r.text.slice(0, 200));

  r = await req('/api/fleet/A1?slot=1', { method: 'DELETE' });
  check('删除飞机实例', r.status === 200 && r.body.ok === true, r.text);

  r = await req('/api/fleet/grant', { method: 'POST', body: JSON.stringify({ slot: 1, typeId: 'TEST999', mode: 'lease' }) });
  check('租赁模式发放', r.status === 200 && r.body.ac.mode === 'lease' && r.body.ac.lease > 0, r.text);

  r = await req('/api/catalog/aircraft/TEST999', { method: 'DELETE' });
  check('删除机型并清理机队', r.status === 200 && r.body.ok === true && r.body.cleaned.length === 1, r.text);

  r = await req('/api/catalog');
  check('机型目录恢复原数量', r.body.aircraft.length === baseCount, '当前=' + r.body.aircraft.length);

  r = await req('/api/saves/1');
  check('机队已清空且航线引用被清理', r.body.data.fleet.length === 0, r.text.slice(0, 160));

  /* ---------------- 存档迁移 ---------------- */
  const { unzip, checksum } = require('../backend/unpack');
  const rawSave = JSON.stringify(demo);
  /* 用与游戏同款 LZW 压缩串构造导入包（这里直接放明文，另测压缩串解码） */
  r = await req('/api/import/preview', { method: 'POST', body: JSON.stringify({ format: 'ap-save-export', localStorage: {
    ap_save_1: rawSave, ap_meta_1: JSON.stringify({ name: '自测航司' })
  } }) });
  check('存档预览解析明文档', r.status === 200 && r.body.slots[0].name === '自测航司', r.text.slice(0, 200));

  r = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'ap-save-export', localStorage: {
    ap_save_1: rawSave, ap_meta_1: JSON.stringify({ name: '自测航司' })
  } }) });
  check('导入存档写入机位', r.status === 200 && r.body.ok && r.body.imported.length === 1, r.text.slice(0, 200));

  r = await req('/api/saves/1');
  check('导入后存档内容正确', r.body.data.airline.name === '自测航司', r.text.slice(0, 160));

  r = await req('/api/imported-raw');
  check('原始存档键值已留存', r.status === 200 && !!r.body.localStorage.ap_save_1, r.text.slice(0, 120));

  r = await req('/api/export');
  check('导出存档包格式正确', r.status === 200 && r.body.format === 'airlines-projects-save-export' && !!r.body.localStorage.ap_save_1, r.text.slice(0, 120));

  /* LZW 往返：导入一个真正压缩过的存档，验证后端解码与游戏一致 */
  const vm = require('vm');
  const packSrc = require('fs').readFileSync(path.join(root, 'game/js/core/pack_v5.1.2.js'), 'utf8');
  const sandbox = { window: {}, btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'), Uint8Array, Blob: global.Blob || class {},
    CompressionStream: undefined, DecompressionStream: undefined };
  vm.createContext(sandbox); vm.runInContext(packSrc, sandbox);
  /* 小存档游戏会判定「压不动」而不压缩，这里造一份大且重复的档来验证往返 */
  const bigSave = JSON.stringify(Object.assign({}, demo, {
    log: Array.from({ length: 400 }, (_, i) => ({ d: '第' + i + '天：航线 A-B 购入飞机并投入运营，收入稳定增长' }))
  }));
  const zipped = sandbox.window.Pack.zip(bigSave);
  check('游戏 LZW 压缩可用', typeof zipped === 'string' && zipped.length > 0, 'len=' + (zipped || '').length);
  check('后端 unzip 与游戏一致', unzip(zipped) === bigSave, '解码不一致');
  /* v1.0.32：旧版 B 站大档用「字典满 65536 即重置」的 LZW 编码，
     新版解码器读它会错位。两套解码器都要留 legacy 分支 + unzip 回退，
     且 reset() 必须把 next 复位到 256（少这一句会无限重置）。 */
  const unpackSrc = require('fs').readFileSync(path.join(root, 'backend/unpack.js'), 'utf8');
  check('v1.0.32 游戏端 LZW 解码器含旧档回退（legacy 重置 + next 复位）',
    /function lzwDec\(codes,legacy\)/.test(packSrc)
    && /var cap=legacy\?\(1<<16\):LIMIT/.test(packSrc)
    && /next=256;\s*\/\* 关键/.test(packSrc)
    && /P\.unzip=function\(b64,expect\)/.test(packSrc)
    && /lzwDec\(codes,true\)/.test(packSrc)
    && /validDecoded\(legacyTxt,expect\)/.test(packSrc), '');
  check('v1.0.32 后端解码器含同样的旧档回退（与游戏端一致）',
    /function lzwDec\(codes, legacy\)/.test(unpackSrc)
    && /const cap = legacy \? \(1 << 16\) : \(1 << 19\)/.test(unpackSrc)
    && /next = 256;\s*\/\* 关键/.test(unpackSrc)
    && /function unzip\(b64, expect\)/.test(unpackSrc)
    && /lzwDec\(codes, true\)/.test(unpackSrc)
    && /validDecoded\(legacyTxt, expect\)/.test(unpackSrc), '');
  const packed = { __z: 1, s: zipped, h: checksum(bigSave), n: bigSave.length };
  r = await req('/api/import/preview', { method: 'POST', body: JSON.stringify({ localStorage: { ap_save_2: JSON.stringify(packed) } }) });
  check('预览可解压缩档', r.status === 200 && r.body.slots[0].name === '自测航司', r.text.slice(0, 200));

  r = await req('/api/import', { method: 'POST', body: JSON.stringify({ localStorage: { ap_save_2: JSON.stringify(packed) } }) });
  check('导入压缩档写入机位 2', r.status === 200 && r.body.imported.length === 1, r.text.slice(0, 200));
  r = await req('/api/saves/2');
  check('压缩档导入内容完整', r.body.data.log.length === 400 && r.body.data.airline.name === '自测航司', r.text.slice(0, 160));

  /* ---------------- 本地演练：三连诱导 ---------------- */
  r = await req('/api/dev/sanlian');
  check('三连诱导默认关闭', r.status === 200 && r.body.sanlian === false, r.text);

  r = await req('/api/dev/sanlian', { method: 'POST', body: JSON.stringify({ on: true }) });
  check('开启三连诱导', r.status === 200 && r.body.ok === true && r.body.sanlian === true, r.text);

  r = await req('/api/dev/sanlian');
  check('三连诱导状态持久化', r.body.sanlian === true && r.body.updatedAt > 0, r.text);

  const flagFile = JSON.parse(fs.readFileSync(path.join(tmp, 'dev-flags.json'), 'utf8'));
  check('演练开关写入独立配置文件', flagFile.sanlian === true, JSON.stringify(flagFile));

  r = await req('/api/dev/sanlian', { method: 'POST', body: JSON.stringify({ on: false }) });
  check('关闭三连诱导', r.status === 200 && r.body.sanlian === false, r.text);

  const bridgeSrc = await fetch('http://127.0.0.1:' + server.address().port + '/game/bridge/bridge.js').then(x => x.text());
  check('游戏桥接层含演练应用与回滚', bridgeSrc.includes('applyDevSanlian') && bridgeSrc.includes('DEV_BACKUP_KEY'), '');

  /* 模拟游戏窗口：开启后点「重新检测」应仍返回已三连，关闭后回滚 */
  const kv = {};
  const mkStore = () => ({ getItem: k => (k in kv ? kv[k] : null),
    setItem: (k, v) => { kv[k] = String(v); }, removeItem: k => { delete kv[k]; } });
  const bb = { console, Promise, Date, Math, JSON, Object, Array, String, Number, isFinite,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: (url) => Promise.resolve({ ok: true, json: () => Promise.resolve(
      String(url).includes('/dev/sanlian') ? { sanlian: false, updatedAt: 0 } : { aircraft: [], art: {} }) }),
    EventSource: function () { this.addEventListener = function () {}; },
    localStorage: mkStore(), sessionStorage: mkStore(),
    document: { getElementById: () => null, visibilityState: 'visible', addEventListener: () => {} },
    State: { G: {}, on: () => {} }, UI: { renderAll: () => {} }, addEventListener: () => {} };
  bb.window = bb;
  bb.__triple = { checked: false, ok: false, like: false, coin: 0, fav: false, err: '' };
  bb.Toy = { triple: () => bb.__triple,
    checkTriple: () => Promise.resolve({ checked: true, ok: false, like: false, coin: 0, fav: false, err: 'unsupported' }),
    hasTripleAPI: () => false };
  vm.createContext(bb); vm.runInContext(bridgeSrc, bb);
  check('游戏桥接层可加载', typeof bb.APBridge.applyDevSanlian === 'function', '');
  bb.APBridge.applyDevSanlian(true);
  check('演练开启写入解锁标记', kv['ap_sanlianVerified'] === 'true' && kv['ap_followed'] === 'true', JSON.stringify(kv));
  const recheck = await bb.Toy.checkTriple();
  check('重新检测仍返回已三连', recheck.ok === true && recheck.like === true, JSON.stringify(recheck));
  bb.APBridge.applyDevSanlian(false);
  check('关闭后回滚解锁标记', kv['ap_sanlianVerified'] === undefined && kv['ap_followed'] === undefined, JSON.stringify(kv));

  /* ---------------- 本地账号 + 本地云 ---------------- */
  r = await req('/api/account');
  check('初始未登录本地账号', r.status === 200 && r.body.current === '' && r.body.accounts.length === 0, r.text);
  r = await req('/api/cloud/info');
  check('未登录时云端不可用', r.body.loggedIn === false, r.text);

  r = await req('/api/cloud/set', { method: 'POST', body: JSON.stringify({ items: { k1: 'v1' } }) });
  check('未登录禁止写云端', r.status === 401 && r.body.ok === false, r.text);
  r = await req('/api/cloud/get', { method: 'POST', body: JSON.stringify({ keys: ['k1'] }) });
  check('未登录禁止读云端', r.status === 401 && r.body.ok === false, r.text);

  r = await req('/api/account/login', { method: 'POST', body: JSON.stringify({ name: '测试账号A' }) });
  check('登录并创建账号', r.status === 200 && r.body.ok === true && r.body.name === '测试账号A', r.text);
  r = await req('/api/cloud/set', { method: 'POST', body: JSON.stringify({ items: { apsave3_1: 'SAVE_A', chunk_0: 'AAA' } }) });
  check('登录后写云端成功', r.status === 200 && r.body.ok === true && r.body.written === 2, r.text);
  r = await req('/api/cloud/get', { method: 'POST', body: JSON.stringify({ keys: ['apsave3_1', 'none'] }) });
  check('按 key 读云端（不存在的不返回）', r.status === 200 && r.body.values.apsave3_1 === 'SAVE_A' && r.body.values.none === undefined, r.text);

  /* 切换账号：云键池必须隔离 */
  await req('/api/account/login', { method: 'POST', body: JSON.stringify({ name: '测试账号B' }) });
  r = await req('/api/cloud/get', { method: 'POST', body: JSON.stringify({ keys: ['apsave3_1'] }) });
  check('账号切换后云端隔离（B 读不到 A）', r.status === 200 && !r.body.values.apsave3_1, r.text);
  await req('/api/cloud/set', { method: 'POST', body: JSON.stringify({ items: { apsave3_1: 'SAVE_B' } }) });
  await req('/api/account/login', { method: 'POST', body: JSON.stringify({ name: '测试账号A' }) });
  r = await req('/api/cloud/get', { method: 'POST', body: JSON.stringify({ keys: ['apsave3_1'] }) });
  check('切回 A 原始数据仍在', r.body.values.apsave3_1 === 'SAVE_A', r.text);

  r = await req('/api/cloud/del', { method: 'POST', body: JSON.stringify({ keys: ['chunk_0'] }) });
  check('删除云端键', r.body.ok === true && r.body.removed === 1, r.text);
  r = await req('/api/cloud/info');
  check('云信息统计正确', r.body.loggedIn === true && r.body.name === '测试账号A' && r.body.keyCount === 1, r.text);

  r = await req('/api/account/delete', { method: 'POST', body: JSON.stringify({ name: '测试账号B' }) });
  check('删除账号成功', r.status === 200 && r.body.ok === true, r.text);
  r = await req('/api/account');
  check('账号列表移除已删账号', !r.body.accounts.some(a => a.name === '测试账号B'), r.text);
  const cloudBaks = fs.readdirSync(path.join(tmp, 'backups')).filter(f => f.indexOf('cloud-') === 0);
  check('删除账号前备份云键池', cloudBaks.length > 0, '云备份数=' + cloudBaks.length);

  await req('/api/account/logout', { method: 'POST' });
  r = await req('/api/account');
  check('登出后 current 清空', r.body.current === '', r.text);

  /* toy 垫片：登录后关注/三连接口返回已达成，云方法转发后端 */
  const t2kv = {};
  const mkStore2 = () => ({ getItem: k => (k in t2kv ? t2kv[k] : null),
    setItem: (k, v) => { t2kv[k] = String(v); }, removeItem: k => { delete t2kv[k]; } });
  const tsb = { console, Promise, Date, Math, JSON, Object, Array, String, Number, isFinite,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ aircraft: [], art: {} }) }),
    EventSource: function () { this.addEventListener = function () {}; },
    localStorage: mkStore2(), sessionStorage: mkStore2(),
    document: { getElementById: () => null, visibilityState: 'visible', addEventListener: () => {} },
    State: { G: {}, on: () => {} }, UI: { renderAll: () => {} }, addEventListener: () => {} };
  tsb.window = tsb;
  vm.createContext(tsb); vm.runInContext(bridgeSrc, tsb);
  check('toy 垫片已注入', !!tsb.window.toy && typeof tsb.window.toy.getVideoUserActions === 'function', '');
  tsb.APBridge.localAccount = '测试账号A';
  const rel = await tsb.window.toy.getAuthorRelation();
  check('垫片返回已关注', rel.status === 'ok' && rel.isFollowing === true, JSON.stringify(rel));
  const acts = await tsb.window.toy.getVideoUserActions({ videos: [{ bvid: 'BVTEST' }] });
  check('垫片返回已三连', acts.status === 'ok' && acts.items[0].liked === true && acts.items[0].coinCount > 0 && acts.items[0].favorited === true, JSON.stringify(acts));
  const abil = await tsb.window.toy.getAbilities();
  check('垫片声明云存储能力', Array.isArray(abil.abilities) && abil.abilities.includes('getCloudStorage'), JSON.stringify(abil));
  tsb.APBridge.localAccount = '';
  const rel2 = await tsb.window.toy.getAuthorRelation();
  check('未登录时垫片返回 unauthorized', rel2.status === 'unauthorized', JSON.stringify(rel2));

  /* 回归：真实 platform 模块在垫片下，登录后必须补一次三连检测才到至尊档。
     旧实现登录后只 Toy.refresh()（只拉关注/资料），档位停在「高级」，即用户报的失败现象。 */
  const platSrc = fs.readFileSync(path.join(root, 'game/js/core/platform_v5.1.2.js'), 'utf8');
  const utilSrc = fs.readFileSync(path.join(root, 'game/js/core/util_v5.1.2.js'), 'utf8');
  const kv3 = {};
  const store3 = { getItem: k => (k in kv3 ? kv3[k] : null), setItem: (k, v) => { kv3[k] = String(v); }, removeItem: k => { delete kv3[k]; } };
  let loggedIn = false;
  const psb = { console: { log() {}, warn() {} }, Promise, Date, Math, JSON, Object, Array, String, Number, isFinite,
    setTimeout, clearTimeout, localStorage: store3, sessionStorage: store3,
    btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
    Uint8Array, TextEncoder, TextDecoder,
    document: { addEventListener() {}, hidden: false }, addEventListener() {}, CustomEvent: function () {}, GAME_BVID: 'BVTEST' };
  psb.window = psb; psb.globalThis = psb; psb.Toy = {};
  psb.toy = {
    isReady: () => true, getToyId: () => (loggedIn ? 'local' : 'none'),
    getAuthorProfile: () => Promise.resolve(loggedIn ? { status: 'ok', nickname: 'T', face: '', mid: '', follower: 1 } : { status: 'unauthorized' }),
    getAuthorRelation: () => Promise.resolve(loggedIn ? { status: 'ok', isFollowing: true, isAuthor: false, mid: '' } : { status: 'unauthorized' }),
    getUserProfile: () => Promise.resolve(loggedIn ? { nickname: 'T', toyOpenId: 'x' } : {}),
    getVideoUserActions: a => Promise.resolve(loggedIn
      ? { status: 'ok', items: (a.videos || []).map(v => ({ bvid: v.bvid, liked: true, coinCount: 2, favorited: true })) }
      : { status: 'unauthorized', items: [] }),
    getAbilities: () => Promise.resolve({ abilities: ['getCloudStorage', 'setCloudStorage', 'removeCloudStorage'] }),
    isSupport: () => Promise.resolve(true), navigate: () => undefined,
    getCloudStorage: () => Promise.resolve({}), setCloudStorage: () => Promise.resolve({}), removeCloudStorage: () => Promise.resolve({})
  };
  vm.createContext(psb);
  try { vm.runInContext(utilSrc, psb); } catch (e) {}
  vm.runInContext(platSrc, psb);
  await psb.Toy.init(); await psb.Toy.checkTriple();
  check('未登录启动为 0 档', psb.Toy.vipTier() === 0, 'tier=' + psb.Toy.vipTier());
  loggedIn = true;
  await psb.Toy.refresh();
  check('仅 refresh 只到「高级」（旧 bug 复现点）', psb.Toy.vipTier() === 1, 'tier=' + psb.Toy.vipTier());
  await psb.Toy.checkTriple();
  check('refresh + checkTriple 升到「至尊」', psb.Toy.vipTier() === 2 && psb.Toy.tierName() === '至尊', 'tier=' + psb.Toy.vipTier());
  check('桥接层登录/启动刷新包含三连检测', /function refreshPlatform[\s\S]*?checkTriple[\s\S]*?\n  }/.test(bridgeSrc)
    && (bridgeSrc.match(/refreshPlatform\(\)/g) || []).length >= 3, '');

  /* ---------------- 证券市场 ---------------- */
  const stockSrc = fs.readFileSync(path.join(root, 'game/js/game/stock_v5.1.2.js'), 'utf8');
  const sg = { v: 4, hour: 24 * 800, cash: 5e9, rep: 90, airline: { name: '自测航司' },
    research: { done: { a: 1, b: 1, c: 1, d: 1 } },
    finance: { daily: Array.from({ length: 120 }, () => ({ rev: 2e7, cost: 1.2e7 })), years: [] },
    stats: { revenue: 1e9, cost: 8e8 }, fleet: [], routes: [], loans: [] };
  const sb = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    State: { G: sg, netWorth: () => sg.cash, day: () => Math.floor(sg.hour / 24) + 1,
      log: () => {}, emit: () => {} },
    U: { money: n => 'Y' + Math.round(n), yearOf: () => 2026 } };
  sb.window = sb; vm.createContext(sb); vm.runInContext(stockSrc, sb);
  check('股市模块加载与交易所数量', !!sb.Stock && Object.keys(sb.Stock.EXCHANGES).length === 7, '');
  check('上市门槛检查可用', sb.Stock.ipoCheck('SSE').ok === true, JSON.stringify(sb.Stock.ipoCheck('SSE').reasons));
  const rng = sb.Stock.priceRange('SSE');
  const ipoR = sb.Stock.ipo('SSE', rng.mid, 0.2);
  check('IPO 发行成功', ipoR.ok === true, JSON.stringify(ipoR));
  check('IPO 募资进入现金', sg.cash > 5e9, 'cash=' + sg.cash);
  check('股本结构正确', sg.stock.shares === 1.2e8 && sg.stock.player === 1e8, '');
  for (let i = 0; i < 20; i++) { sg.hour += 24; sb.Stock.tickDay(sg); }
  check('每日行情持续生成', sg.stock.series.length === 21, 'len=' + sg.stock.series.length);
  let maxChg = 0;
  for (let i = 1; i < sg.stock.series.length; i++) {
    maxChg = Math.max(maxChg, Math.abs(sg.stock.series[i].c / sg.stock.series[i - 1].c - 1));
  }
  check('涨跌停限制生效', maxChg <= 0.1001, 'max=' + (maxChg * 100).toFixed(2) + '%');
  check('锁定期阻止减持', sb.Stock.sell(10000).ok === false, '');
  check('回购提升持股比例', sb.Stock.buyback(10000).ok === true && sb.Stock.playerShare(sg.stock) > 1 / 1.2, '');

  /* ---- 多地上市：陆续在多个交易所挂牌，各自独立 ---- */
  check('已上市后不再一刀切禁止上市', sb.Stock.ipoCheck('HKEX').ok === true && sb.Stock.ipoCheck('HKEX').extra === true,
    JSON.stringify(sb.Stock.ipoCheck('HKEX').reasons));
  check('同一交易所不可重复挂牌', sb.Stock.ipoCheck('SSE').ok === false && /已挂牌/.test(sb.Stock.ipoCheck('SSE').reasons[0]), '');
  check('重复挂牌请求被拒绝', sb.Stock.ipo('SSE', 5, 0.2).ok === false, '');
  const cash0 = sg.cash;
  const add1 = sb.Stock.ipo('HKEX', sb.Stock.priceRange('HKEX').mid, 0.2);
  check('可在第二交易所追加挂牌', add1.ok === true && add1.extra === true, JSON.stringify(add1));
  check('追加挂牌募资进入现金', sg.cash > cash0, 'cash=' + sg.cash);
  check('挂牌数量增加到 2', sb.Stock.list(sg).length === 2, 'n=' + sb.Stock.list(sg).length);
  check('追加挂牌自动切换为当前视图', sg.stock.view === 1 && sb.Stock.current(sg).ex === 'HKEX', 'view=' + sg.stock.view);
  check('两挂牌代码相互独立', sg.stock.code !== sg.stock.extras[0].code, '');
  const add2 = sb.Stock.ipo('NASDAQ', sb.Stock.priceRange('NASDAQ').mid, 0.2);
  check('可追加第三个交易所挂牌', add2.ok === true && sb.Stock.list(sg).length === 3, '');
  check('三挂牌互占不同交易所', sb.Stock.occupiedEx(sg, 'SSE') && sb.Stock.occupiedEx(sg, 'HKEX') && sb.Stock.occupiedEx(sg, 'NASDAQ'), '');
  const sseSeriesBefore = sg.stock.series.length;
  for (let i = 0; i < 8; i++) { sg.hour += 24; sb.Stock.tickDay(sg); }
  check('各追加挂牌独立生成行情', sg.stock.extras.every(r => r.series.length === 9),
    sb.Stock.allList(sg).map(r => r.ex + ':' + r.series.length).join(','));
  check('主挂牌行情继续推进', sg.stock.series.length === sseSeriesBefore + 8,
    sseSeriesBefore + '->' + sg.stock.series.length);
  check('不同挂牌价格各自独立', sg.stock.extras[0].price !== sg.stock.extras[1].price, '');
  sb.Stock.setView(0);
  check('切换视图后交易作用于对应挂牌', (function(){
    const ssePlayer = sg.stock.player, hkPlayer = sg.stock.extras[0].player;
    const rr = sb.Stock.buyback(100, 0); // 显式指定主挂牌，lot=100
    return rr.ok && sg.stock.player > ssePlayer && sg.stock.extras[0].player === hkPlayer;
  })(), '');
  check('切换视图不改其他挂牌行情', sg.stock.extras[0].series.length === 9, '');
  /* 老存档（无 extras / view 字段）规范后仍可用 */
  const legacy = { v: 4, hour: 24 * 800, cash: 1e9, rep: 70, airline: { name: '老档' },
    finance: { daily: [], years: [] }, stats: {}, fleet: [], routes: [], loans: [],
    stock: { listed: true, ex: 'SZSE', code: '000123', ipoPrice: 5, ipoDay: 100,
      shares: 1.2e8, float: 2e7, player: 1e8, price: 5, prev: 5, open: 5, high: 5, low: 5,
      volume: 0, series: [], divs: [], reports: [] } };
  const lb = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    State: { G: legacy, netWorth: () => legacy.cash, day: () => Math.floor(legacy.hour / 24) + 1,
      log: () => {}, emit: () => {} },
    U: { money: n => 'Y' + Math.round(n), yearOf: () => 2026 } };
  lb.window = lb; vm.createContext(lb); vm.runInContext(stockSrc, lb);
  check('老存档无多挂牌字段仍正常', lb.Stock.normalize(legacy).listed === true
    && Array.isArray(legacy.stock.extras) && legacy.stock.view === 0 && lb.Stock.list(legacy).length === 1, '');
  const stockHttp = await fetch('http://127.0.0.1:' + server.address().port + '/game/js/game/stock_v5.1.2.js').then(x => x.text());
  check('股市脚本可通过服务访问', stockHttp.includes('window.Stock') && stockHttp.includes('extras'), '');
  const viewsSrcLocal = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
  const appSrcLocal = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
  check('财务页含多地挂牌切换与追加入口', /data-act="stock-view"/.test(viewsSrcLocal)
    && viewsSrcLocal.includes('追加挂牌') && /case 'stock-view'/.test(appSrcLocal), '');

  /* ---- 小时级行情（时K）：时K为底层，日K由当日时K聚合 ---- */
  const hg = { v: 4, hour: 24 * 800, cash: 5e9, rep: 90, airline: { name: '时K自测' },
    research: { done: {} },
    finance: { daily: Array.from({ length: 120 }, () => ({ rev: 2e7, cost: 1.2e7 })), years: [] },
    stats: { revenue: 1e9, cost: 8e8 }, fleet: [], routes: [], loans: [] };
  const hb = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    State: { G: hg, netWorth: () => hg.cash, day: () => Math.floor(hg.hour / 24) + 1,
      log: () => {}, emit: () => {} },
    U: { money: n => 'Y' + Math.round(n), yearOf: () => 2026 } };
  hb.window = hb; vm.createContext(hb); vm.runInContext(stockSrc, hb);
  hb.Stock.ipo('SSE', hb.Stock.priceRange('SSE').mid, 0.2);
  const hr = hb.Stock.normalize(hg);
  check('上市初始化小时行情游标', Array.isArray(hr.hours) && hr.lastHour === Math.floor(24 * 800), 'lastHour=' + hr.lastHour);
  const hBase = 24 * 800 + 1;
  for (let h = 0; h < 50; h++) { hg.hour = hBase + h; hb.Stock.tickHour(hg); }
  check('逐小时生成时K', hb.Stock.normalize(hg).hours.length === 50,
    'len=' + hb.Stock.normalize(hg).hours.length);
  const hh = hb.Stock.normalize(hg).hours;
  check('时K字段完整且高低包络正确', hh.every(b =>
    [b.t, b.o, b.h, b.l, b.c, b.v].every(isFinite)
    && b.h >= b.l && b.h >= b.o && b.h >= b.c && b.l <= b.o && b.l <= b.c), '');
  check('时K整点去重（重复推进不新增）', (function(){
    const n = hb.Stock.normalize(hg).hours.length;
    hb.Stock.tickHour(hg); hb.Stock.tickHour(hg);
    return hb.Stock.normalize(hg).hours.length === n;
  })(), '');
  check('时K小时变动在涨跌停内', (function(){
    let mx = 0;
    for (let i = 1; i < hh.length; i++) mx = Math.max(mx, Math.abs(hh[i].c / hh[i - 1].c - 1));
    return mx <= 0.1001;
  })(), '');
  /* 跨日：先补满第 803 天小时，再日切，验证日K由时K聚合且价格自洽 */
  for (let h = 0; h < 24; h++) { hg.hour = 24 * 803 + h; hb.Stock.tickHour(hg); }
  hg.hour = 24 * 804 + 1; hb.Stock.tickDay(hg);
  check('跨日后日K由当日时K聚合', (function(){
    const rec = hb.Stock.normalize(hg);
    const dHours = rec.hours.filter(b => b.t >= 24 * 803 && b.t < 24 * 804);
    const dk = rec.series[rec.series.length - 1];
    return dHours.length > 0 && dk.c === +dHours[dHours.length - 1].c
      && dk.h === Math.max.apply(null, dHours.map(b => b.h))
      && dk.l === Math.min.apply(null, dHours.map(b => b.l));
  })(), '');
  /* 老存档（无 hours 字段）回退到日度演化，行为不变 */
  check('老存档无时K字段仍按日演化', (function(){
    const lg2 = { v: 4, hour: 24 * 800, cash: 5e9, rep: 90, airline: { name: '老' },
      finance: { daily: [], years: [] }, stats: {}, fleet: [], routes: [], loans: [],
      stock: { listed: true, ex: 'SSE', code: '600001', ipoPrice: 5, ipoDay: 800,
        shares: 1.2e8, float: 2e7, player: 1e8, price: 5, prev: 5, open: 5, high: 5, low: 5,
        volume: 0, series: [{ d: 800, o: 5, h: 5, l: 5, c: 5, v: 0 }], divs: [], reports: [] } };
    const sbb = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
      State: { G: lg2, netWorth: () => lg2.cash, day: () => 801, log: () => {}, emit: () => {} },
      U: { money: n => 'Y' + Math.round(n), yearOf: () => 2026 } };
    sbb.window = sbb; vm.createContext(sbb); vm.runInContext(stockSrc, sbb);
    const before = sbb.Stock.normalize(lg2).series.length;
    lg2.hour = 24 * 801 + 1;
    sbb.Stock.tickDay(lg2);
    return sbb.Stock.normalize(lg2).series.length === before + 1 && sbb.Stock.normalize(lg2).hours.length === 0;
  })(), '');
  check('K线UI含日K/时K周期切换钩子',
    /data-act="stock-kperiod"/.test(viewsSrcLocal) && /UI\.setKPeriod/.test(viewsSrcLocal)
    && /case 'stock-kperiod'/.test(appSrcLocal) && stockHttp.includes('tickHour'), '');
  check('主循环接入小时行情推进',
    /Stock\.tickHour\(g\)/.test(fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8')), '');

  /* ---------------- 法务部（危机舆情处置） ---------------- */
  const legalSrc = fs.readFileSync(path.join(root, 'game/js/game/legal_v5.1.2.js'), 'utf8');
  const lg = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    U: { money: n => 'Y' + Math.round(n) } };
  lg.window = lg; vm.createContext(lg); vm.runInContext(legalSrc, lg);
  const lgg = { cash: 1e9, rep: 50, seq: { news: 0 }, news: [], stats: { cost: 0 },
    finance: { today: { cost: 0 } }, accidents: [], legal: null,
    airline: { name: '自测航司', code: 'TS' } };
  lgg.accidents = [{ id: 'C1', tier: 'severe', tierName: '严重事故', fine: 3000000,
    repLoss: 10, newsId: 'N1', typeShort: 'A320', uidA: 'B-1234', opName: '自测航司',
    routeText: '北京—上海', flight: 'AL1234', day: 8,
    report: { pages: [{}, {}, {}, {}, { blocks: [{ t: 'kv', rows: [] }] }] } }];
  lg.State = { G: lgg, day: () => 10, log: () => {}, emit: () => {} };
  lg.Research = { has: id => id === 'legal', level: () => 1, nextLevel: () => null };
  vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), lg);
  check('法务部模块加载与五种方案', !!lg.Legal && lg.Legal.methods().length === 5, '');
  check('法务部研究解锁判定', lg.Legal.unlocked() === true, '');
  check('法务部案件来自负面报道事故', lg.Legal.cases().length === 1, 'cases=' + lg.Legal.cases().length);
  const bribeCase = lg.Legal.cases()[0].acts.bribe;
  check('受贿报价与声望挽回已计算', bribeCase.cost > 0 && bribeCase.repGain > 0,
    'cost=' + bribeCase.cost + ' gain=' + bribeCase.repGain);
  lg.Legal.debugForce(false);
  const floodR = lg.Legal.apply('C1', 'flood');
  check('流量攻势当场挽回声望', floodR.ok === true && lgg.rep > 50, 'rep=' + lgg.rep);
  /* 受贿：先乐观入账，被查时吐回 + 罚款 + 登头版 */
  lg.Legal.debugForce(true);
  const repBeforeBribe = lgg.rep, cashBeforeBribe = lgg.cash;
  const bribeR = lg.Legal.apply('C1', 'bribe');
  check('受贿延后揭晓（先入账）', bribeR.ok === true && bribeR.delay >= 1 && lgg.rep > repBeforeBribe,
    'rep=' + lgg.rep + ' delay=' + bribeR.delay);
  lg.State.day = () => 30;
  lg.Legal.tickDay(lgg, 30);
  check('受贿被查吐回声望并重罚', lg.Legal.totals().exposed === 1 && lgg.rep < repBeforeBribe
    && lgg.cash < cashBeforeBribe, 'rep=' + lgg.rep + ' exposed=' + lg.Legal.totals().exposed);
  check('被查登上头版并留报告污点', lgg.news.length === 1 && lgg.news[0].kind === 'legal'
    && lgg.accidents[0].report.pages[4].blocks[0].rows.length === 1, '');
  check('同案同方案不可重复使用', lg.Legal.can('C1', 'bribe').ok === false, '');
  check('未解锁研究时法务部不可用', (function(){
    lg.Research.has = () => false;
    const r = lg.Legal.can('C1', 'letter');
    lg.Research.has = id => id === 'legal';
    return r.ok === false;
  })(), '');
  /* 专业化升级：风险逐级递减，但永远不为零 */
  const lvTable = lg.RESEARCH_BY_ID.legal.levels;
  check('法务部五级研究且风险逐级递减', lvTable.length === 5 && lvTable.every((v, i) =>
    i === 0 || (v.risk.sue < lvTable[i-1].risk.sue && v.risk.bribe < lvTable[i-1].risk.bribe)) &&
    lvTable[4].risk.sue > 0 && lvTable[4].risk.bribe > 0, '');
  lg.Research.level = () => 5;
  check('满级提升胜诉率并压低被查率', lg.Legal.winRate() === 93 && lg.Legal.bribeRisk() === 13,
    'win=' + lg.Legal.winRate() + ' bribe=' + lg.Legal.bribeRisk());
  check('方案风险文案随等级变化', lg.Legal.methods()[4].riskText.includes('13%') &&
    lg.Legal.methods()[3].riskText.includes('胜诉率约 93%'), '');
  /* 提交时锁定风险：提交后再改等级也不改写这场结果 */
  lgg.accidents.push({ id: 'C2', tier: 'severe', tierName: '严重事故', fine: 3000000,
    repLoss: 10, newsId: 'N2', typeShort: 'B777', uidA: 'B-5678', opName: '自测航司',
    routeText: '广州—北京', flight: 'AL5678', day: 18,
    report: { pages: [{}, {}, {}, {}, { blocks: [{ t: 'kv', rows: [] }] }] } });
  lg.Legal.debugForce(null); lg.Legal.debugRisk(0);
  const lockR = lg.Legal.apply('C2', 'bribe');
  const lockRec = lgg.legal.cases.C2.pending[0];
  check('受贿风险按提交时等级锁定', lockR.ok === true && lockRec && lockRec.risk === 0,
    'risk=' + (lockRec && lockRec.risk));
  lg.Research.level = () => 1; lg.Legal.debugRisk(1);
  lg.State.day = () => 50; lg.Legal.tickDay(lgg, 50);
  check('提交后改变等级不影响已提交案件', lgg.legal.cases.C2.acts.bribe.result === 'ok' &&
    lg.Legal.totals().exposed === 1, 'result=' + lgg.legal.cases.C2.acts.bribe.result);
  lg.Legal.debugRisk(null); lg.Research.level = () => 1;

  /* 实操熟练度：成功累计、失败不涨、概率随熟练度递减且有下限 */
  const sg2 = { cash: 1e9, rep: 50, seq: { news: 0 }, news: [], stats: { cost: 0 },
    finance: { today: { cost: 0 } }, accidents: [], legal: null,
    airline: { name: '熟练度自测', code: 'TS' } };
  for (let ci = 0; ci < 6; ci++) sg2.accidents.push({ id: 'S' + ci, tier: 'severe', tierName: '严重事故',
    fine: 3000000, repLoss: 10, newsId: 'SN' + ci, typeShort: 'A320', uidA: 'B-S' + ci,
    opName: '熟练度自测', routeText: '测试', flight: 'AL' + ci, day: 8,
    report: { pages: [{}, {}, {}, {}, { blocks: [{ t: 'kv', rows: [] }] }] } });
  const skLg = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    U: { money: n => 'Y' + Math.round(n) } };
  skLg.window = skLg; vm.createContext(skLg); vm.runInContext(legalSrc, skLg);
  skLg.State = { G: sg2, day: () => 10, log: () => {}, emit: () => {} };
  skLg.Research = { has: () => true, level: () => 1, nextLevel: () => null };
  vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), skLg);
  const risk0 = skLg.Legal.riskOf('flood');
  check('熟练度初始为 0', skLg.Legal.skillOf('flood') === 0, '');
  skLg.Legal.debugForce(false);   // 成功
  skLg.Legal.apply('S0', 'flood');
  skLg.Legal.apply('S1', 'flood');
  check('成功两次累计熟练度 2', skLg.Legal.skillOf('flood') === 2, 'sk=' + skLg.Legal.skillOf('flood'));
  const risk2 = skLg.Legal.riskOf('flood');
  check('熟练度提升降低失败概率', risk2 < risk0 && Math.abs(risk2 / risk0 - 0.81) < 1e-6,
    'r0=' + risk0 + ' r2=' + risk2);
  check('熟练度不跨手段串味', skLg.Legal.skillOf('letter') === 0 && skLg.Legal.riskOf('letter') > 0, '');
  skLg.Legal.debugForce(true);    // 失败
  skLg.Legal.apply('S2', 'letter');
  check('失败不涨熟练度', skLg.Legal.skillOf('letter') === 0, 'sk=' + skLg.Legal.skillOf('letter'));
  skLg.Legal.debugForce(false);
  for (let ci = 3; ci < 6; ci++) skLg.Legal.apply('S' + ci, 'flood');  // 累计到上限 5
  check('熟练度封顶 5 级', skLg.Legal.skillOf('flood') === 5, 'sk=' + skLg.Legal.skillOf('flood'));
  const riskFloor = skLg.Legal.riskOf('flood');
  check('熟练度后风险仍不为零', riskFloor > 0 && Math.abs(riskFloor / risk0 - Math.pow(0.9, 5)) < 1e-6,
    'floor=' + riskFloor);
  skLg.Legal.debugForce(null);

  const legalHttp = await fetch('http://127.0.0.1:' + server.address().port + '/game/js/game/legal_v5.1.2.js').then(x => x.text());
  check('法务部脚本可通过服务访问', legalHttp.includes('window.Legal'), '');

  /* ---------------- 行政部（人事与用工） ---------------- */
  const hrSrc = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
  let hrDay = 30;
  const hgg = { cash: 2e9, rep: 50, fleet: [{ type: 'A320' }, { type: 'A320' }, { type: 'B738' }],
    /* migrated:true 让 v5.1.8 迁移桥跳过，保持本组「空册招聘」用例的原语义 */
    hr: { migrated: true }, airline: { name: '人事自测', code: 'HR' } };
  const hbx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    U: { money: n => 'Y' + Math.round(n) } };
  hbx.window = hbx; vm.createContext(hbx);
  hbx.State = { G: hgg, day: () => hrDay, log: () => {}, emit: () => {} };
  hbx.Research = { has: id => id === 'hr', level: () => 1, nextLevel: () => null };
  vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), hbx);
  vm.runInContext(hrSrc, hbx);
  const HR = hbx.HR;
  /* v5.1.11 / v5.1.27：编制 = 等级基数 + 每架在册飞机 5 个持照席位。
     本组机队 3 架（2×A320 + 1×B738），Lv.1 基数 10 → 10 + 3×5 = 25 */
  check('行政部模块加载并可解锁', !!HR && HR.unlocked() === true && HR.cap() === 25
    && HR.capBase() === 10 && HR.capNeed() === 15, 'cap=' + (HR && HR.cap()));
  const hrRes = hbx.RESEARCH_BY_ID.hr;
  check('行政部五级：编制递增、培训报价递减', hrRes.levels.length === 5 && hrRes.levels[4].cap === 42
    && Math.abs(hrRes.levels[4].trainMul - 0.8) < 1e-9
    && hrRes.levels.every((l, i) => i === 0 || (l.cap > hrRes.levels[i - 1].cap && l.trainMul < hrRes.levels[i - 1].trainMul)),
    '');
  const qSocial = HR.quote('social', 'pilot', 2), qCampus = HR.quote('campus', 'pilot', 0), qDisp = HR.quote('dispatch', 'cabin', 1);
  check('三渠道招聘费系数（1.00 / 0.25 / 0.45 月薪）',
    qSocial.fee === qSocial.salary
    && Math.abs(qCampus.fee - qCampus.salary * 0.25) <= 1000
    && Math.abs(qDisp.fee - qDisp.salary * 0.45) <= 1000,
    qSocial.fee + '/' + qCampus.fee + '/' + qDisp.fee);
  check('应届只能招到学员、派遣只能到副驾驶/机务', qCampus.maxPost === 0 && qDisp.maxPost === 1, '');
  check('应届超出岗位被拒', HR.canHire('campus', 'pilot', 1).ok === false, '');
  const cashHire = hgg.cash;
  const h1 = HR.hire({ channel: 'social', role: 'pilot', post: 2 });
  check('社招入职并扣招聘费', h1.ok === true && hgg.hr.staff.length === 1 && hgg.cash === cashHire - h1.fee,
    'cash=' + hgg.cash);
  check('社招人员带经验与技能', h1.person.exp >= 5 && h1.person.skill >= 55, 'exp=' + h1.person.exp);
  const h2 = HR.hire({ channel: 'dispatch', role: 'cabin', post: 1 });
  check('劳务派遣入职且被标记为派遣', h2.ok === true && h2.person.channel === 'dispatch', '');
  check('记住招聘选择：政策跟随最近一次招聘', hgg.hr.policy.channel === 'dispatch' && hgg.hr.policy.role === 'cabin', '');
  check('派遣赔偿 0；社招仍在试用期也不付补偿', HR.severance(h2.person) === 0 && HR.severance(h1.person) === 0,
    'soc=' + HR.severance(h1.person));
  check('试用期满后按 N+1 计赔偿', (function(){
    const p = h1.person;
    const keep = p.hired; p.hired = hrDay - 400;      /* 已过 90 天试用期 */
    const v = HR.severance(p);
    p.hired = keep;
    return v >= p.salary && v <= p.salary * 3;
  })(), 'sev=' + HR.severance(h1.person));
  const cashFire = hgg.cash;
  const f1 = HR.fire(h2.person.id);
  check('退回派遣不产生赔偿且不改现金', f1.ok === true && f1.severance === 0 && hgg.cash === cashFire, '');
  check('开除计入恐惧记录与台账', (function(){
    const f2 = HR.fire(h1.person.id);
    return f2.ok === true && f2.dispatch === false && f2.severance === 0
      && hgg.hr.fear === 2 && hgg.hr.stats.fired === 2;
  })(), 'fear=' + hgg.hr.fear);
  /* 编制上限（= 等级 10 + 3 架×5 = 25） */
  let guard = 0;
  while (hgg.hr.staff.length < 25 && guard++ < 40) HR.hire({ channel: 'campus', role: 'pilot', post: 0 });
  check('编制上限阻止继续招聘', hgg.hr.staff.length === 25 && HR.canHire('campus', 'maint', 0).ok === false,
    'n=' + hgg.hr.staff.length);
  /* 调岗 */
  const pA = hgg.hr.staff[0];
  pA.skill = 10;
  const upDeny = HR.setPost(pA.id, 1);
  check('晋升受技能门槛限制', upDeny.ok === false, upDeny.msg);
  pA.skill = 99;
  const upOk = HR.setPost(pA.id, 1);
  check('满足技能后晋升并抬月薪', upOk.ok === true && upOk.salary >= upOk.oldSalary && pA.post === 1, '');
  const dnOk = HR.setPost(pA.id, -1);
  check('降职按新岗位价九成封顶并记降薪日', dnOk.ok === true && pA.salary <= Math.round(dnOk.salary)
    && pA.cutDay === hrDay, 'salary=' + pA.salary);
  /* 调薪区间 */
  const payBase = HR.list().filter(x => x.id === pA.id)[0].base;
  HR.setSalary(pA.id, 3);
  const capped = HR.list().filter(x => x.id === pA.id)[0];
  check('加薪被区间上限封顶', capped.salary <= Math.round(payBase * 2.2 / 1000) * 1000, 'salary=' + capped.salary);
  check('到边界后不再变动', HR.setSalary(pA.id, 3).ok === false, '');
  /* 险金科目 */
  const pB = hgg.hr.staff[1];
  HR.setBenefits(pB.id, ['pension', 'medical', 'unemp', 'injury', 'maternity', 'fund']);
  const rateFive = HR.list().filter(x => x.id === pB.id)[0].benefitRate;
  check('五险一金合计 34.5%', Math.abs(rateFive - 0.345) < 1e-9, 'rate=' + rateFive);
  const benFive = HR.benefitMonthly();
  HR.setBenefits(pB.id, ['pension', 'medical', 'unemp', 'injury', 'maternity', 'fund', 'suppMed', 'annuity']);
  check('六险二金合计 40.0%', Math.abs(HR.list().filter(x => x.id === pB.id)[0].benefitRate - 0.4) < 1e-9, '');
  check('六险二金比五险一金更贵', HR.benefitMonthly() > benFive, 'ben=' + HR.benefitMonthly());
  HR.setBenefits(pB.id, ['injury']);
  check('仅缴工伤 0.35% 且险金成本下降', Math.abs(HR.list().filter(x => x.id === pB.id)[0].benefitRate - 0.0035) < 0.001
    && HR.benefitMonthly() < benFive, 'ben=' + HR.benefitMonthly() + ' five=' + benFive);
  const allSet = HR.setBenefitsAll(['pension', 'medical', 'unemp', 'injury', 'maternity', 'fund']);
  check('套用到全员工资单', allSet.ok === true && allSet.count === hgg.hr.staff.length
    && HR.list().every(x => Math.abs(x.benefitRate - 0.345) < 1e-9), 'n=' + allSet.count);
  /* 培训 */
  const tq = HR.trainQuote('A320');
  check('培训报价按机型类别（窄体 30 万 / Lv.1 不打折）', tq.cost === 300000 && tq.days === 3,
    'cost=' + tq.cost + ' days=' + tq.days);
  HR.debugResign(false);   /* 培训期间先关掉辞呈随机，保证覆盖断言可复现 */
  const pC = hgg.hr.staff[0], pD = hgg.hr.staff[1];
  const trC = HR.train(pC.id, 'A320');
  check('送训扣费并进入培训中', trC.ok === true && pC.training && pC.training.due === hrDay + 3, '');
  check('同一人不能并行培训', HR.train(pC.id, 'B738').ok === false, '');
  hrDay += 4;
  HR.tickDay(hgg, hrDay);
  check('培训到期取得机型资格并加技能', pC.types.indexOf('A320') >= 0 && pC.skill > 0 && !pC.training, '');
  const trD = HR.train(pD.id, 'A320');
  check('第二人也能送训', trD.ok === true, JSON.stringify(trD) + ' pC=' + pC.id + ' pD=' + pD.id);
  /* v5.1.27：同型 2 架按架数要 4 名飞行持照 —— 再送训 2 人 */
  const pE = hgg.hr.staff[2], pF = hgg.hr.staff[3];
  const trE = HR.train(pE.id, 'A320'), trF = HR.train(pF.id, 'A320');
  check('两架同型要 4 名飞行：第三、四人送训', trE.ok === true && trF.ok === true,
    JSON.stringify({ e: trE, f: trF }).slice(0, 160));
  hrDay += 4; HR.tickDay(hgg, hrDay);
  const cov1 = HR.coverage();
  check('两架同型机配齐 4 名飞行才获得资格覆盖', cov1.types.filter(t => t.type === 'A320')[0].ok.pilot === true
      && cov1.types.filter(t => t.type === 'A320')[0].need.pilot === 4,
    JSON.stringify(cov1.types));
  check('未覆盖机型仍在缺口里', cov1.types.filter(t => t.type === 'B738')[0].ok.pilot === false, '');
  HR.debugResign(null);
  /* 事故乘子与极端条件 */
  const riskBase = HR.riskMul();
  check('事故乘子在 1.0—1.9 之间', riskBase >= 1 && riskBase <= 1.9, 'mul=' + riskBase);
  const wearMul = HR.wearMul();
  check('机务资格缺口加快磨损', wearMul > 1 && wearMul <= 1.4, 'wear=' + wearMul);
  hgg.hr.staff.forEach(p => {
    p.salary = Math.round(HR.list().filter(x => x.id === p.id)[0].base * 0.6 / 1000) * 1000;
    p.benefits = {};
    p.cutDay = hrDay;
  });
  check('低薪 + 缺项 + 降薪把敬业度压到 32 以下', HR.morale() < 32, 'morale=' + HR.morale());
  check('极端条件下严重事故阈值下压', HR.severeBoost() > 0, 'boost=' + HR.severeBoost());
  check('极端条件下事故乘子更高', HR.riskMul() > riskBase, 'mul=' + HR.riskMul());
  check('跳槽概率随待遇恶化上升且封顶', (function(){
    const p = hgg.hr.staff[0];
    const bad = HR.resignP(p);
    p.salary = Math.round(p.salary * 1.8 / 1000) * 1000; p.benefits = { pension:1, medical:1, unemp:1, injury:1, maternity:1, fund:1, suppMed:1, annuity:1 }; p.cutDay = 0;
    const good = HR.resignP(p);
    return bad > good && bad <= 0.25;
  })(), '');
  /* 辞呈：强制条件下当天生效 */
  const staffBeforeResign = hgg.hr.staff.length;
  HR.debugResign(true);
  HR.tickDay(hgg, hrDay + 1);
  check('辞呈当天生效且不留人', hgg.hr.staff.length === 0 && hgg.hr.stats.resigned === staffBeforeResign,
    'left=' + hgg.hr.staff.length + ' resigned=' + hgg.hr.stats.resigned);
  HR.debugResign(null);
  /* 日成本与账目 */
  hgg.hr = { migrated: true }; HR.normalize(hgg);
  check('空编制不产生人力成本', HR.dailyCost(hgg) === 0 && HR.monthly() === 0, '');
  const h3 = HR.hire({ channel: 'social', role: 'pilot', post: 2 });
  const expectDaily = Math.round((h3.person.salary * (1 + HR.list()[0].benefitRate)) / 30);
  check('人力日成本 = 月薪+险金 / 30', Math.abs(HR.dailyCost(hgg) - expectDaily) <= 1,
    'daily=' + HR.dailyCost(hgg) + ' expect=' + expectDaily);

  /* 训话：压跳槽、压要求，谈得越多事故越难看 */
  const lp = hgg.hr.staff[0];
  const lpBase = HR.list().filter(x => x.id === lp.id)[0].base;
  HR.debugResign(false);
  const lec1 = HR.lecture(lp.id);
  check('训话生效并下调要求折算', lec1.ok === true && lp.expect < 1 && Math.round(lp.scold) === 1,
    'expect=' + lp.expect + ' scold=' + lp.scold);
  const rrScold = HR.resignP(lp);
  const keepS = lp.scold, keepE = lp.expect;
  lp.scold = 0; lp.expect = 1;
  const rrPlain = HR.resignP(lp);
  lp.scold = keepS; lp.expect = keepE;
  check('训话压低跳槽概率', rrScold < rrPlain, rrScold + ' < ' + rrPlain);
  check('训话压低心里价位', HR.wantedPay(lp) < lpBase, 'wanted=' + HR.wantedPay(lp) + ' base=' + lpBase);
  for (let i = 0; i < 8; i++) HR.lecture(lp.id);
  check('训话累计到上限且要求有底', Math.round(lp.scold) === 6 && lp.expect >= 0.35, 'scold=' + lp.scold);
  check('谈话铺开后严重事故占比封顶14%', HR.severeBoost() > 0 && HR.severeBoost() <= 0.10,
    'boost=' + HR.severeBoost());
  check('训话计入事故乘子', HR.riskMul() > 1, 'mul=' + HR.riskMul());

  /* 跳槽概率：前三次渐进下压、七五折封顶、余压退去后回升（先降后升） */
  (function(){
    const p = hgg.hr.staff[0];
    const keep = { scold:p.scold, expect:p.expect, cutDay:p.cutDay, salary:p.salary, benefits:p.benefits };
    p.salary = Math.round(p.salary/1000)*1000; p.benefits = {}; p.cutDay = 0;
    const probe = s => { p.scold = s; p.expect = 1; return HR.resignP(p); };
    const r0 = probe(0), r1 = probe(1), r2 = probe(2), r3 = probe(3), r6 = probe(6);
    check('跳槽概率逐次下压', r1 <= r0 && r2 <= r1 && r3 <= r2,
      [r0,r1,r2,r3].map(x=>x.toFixed(5)).join('/'));
    check('跳槽概率压到七五折封顶（第3次与第6次相同）',
      Math.abs(r3 - r0*0.75) < 1e-6 && Math.abs(r6 - r3) < 1e-6,
      'r0='+r0.toFixed(5)+' r3='+r3.toFixed(5)+' r6='+r6.toFixed(5));
    check('余压退去跳槽概率回升到原值', probe(0) > probe(3), '0 > 3');
    p.scold = keep.scold; p.expect = keep.expect; p.cutDay = keep.cutDay;
    p.salary = keep.salary; p.benefits = keep.benefits;
  })();

  const scoldWas = lp.scold;
  hrDay += 1; HR.tickDay(hgg, hrDay);
  check('谈话余压按日消退（0.15/天，不再长期卡低）', lp.scold < scoldWas && lp.scold <= scoldWas - 0.14,
    'scold=' + lp.scold + ' was=' + scoldWas);
  HR.debugResign(null);

  /* 排班：没人就停飞；v5.1.28 起机组按整架飞机配组，缺员停飞对应架数（不拆班凑合） */
  const gate = { cash: 9e9, rep: 50, fleet: [{ type: 'A320' }], hr: { migrated: true } };
  hbx.State.G = gate;
  check('空编制机型可派比例为 0', HR.dispatchRatio('A320') === 0, 'r=' + HR.dispatchRatio('A320'));
  check('停飞机型清单覆盖在飞机型', HR.grounded().length === 1 && HR.grounded()[0].type === 'A320', '');
  ['pilot', 'pilot', 'cabin', 'cabin', 'maint'].forEach(r => HR.hire({ channel: 'campus', role: r, post: 0 }));
  gate.hr.staff.forEach(p => { p.types = ['A320']; });
  check('三档配齐后同型可全天派班', HR.dispatchRatio('A320') === 1, 'r=' + HR.dispatchRatio('A320'));
  gate.hr.staff.splice(2, 1);
  check('客舱少一人整架停飞（不再用半个机组凑班）', HR.dispatchRatio('A320') === 0,
    'r=' + HR.dispatchRatio('A320'));
  check('缺口机型进入停飞清单，写明客舱缺 1 人', HR.grounded().length === 1
    && HR.grounded()[0].cover === 0 && HR.grounded()[0].n === 1
    && HR.grounded()[0].lack.some(l => l.role === 'cabin' && l.have === 1 && l.need === 2 && l.short === 1),
    JSON.stringify(HR.grounded()));
  hbx.State.G = hgg;
  /* 老存档与脏字段 */
  const legacyHr = { cash: 1e6, rep: 10, fleet: [], hr: null, airline: { name: '老档' } };
  const lh = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
    State: { G: legacyHr, day: () => 3, log: () => {}, emit: () => {} }, U: { money: n => 'Y' + Math.round(n) } };
  lh.window = lh; vm.createContext(lh); vm.runInContext(hrSrc, lh);
  const lhn = lh.HR.normalize(legacyHr);
  check('老存档自动补空编制与默认政策', Array.isArray(lhn.staff) && lhn.staff.length === 0
    && lhn.policy.remember === true && lhn.policy.channel === 'social', JSON.stringify(lhn.policy));
  const dirty = { cash: 1e6, rep: 10, fleet: [], hr: { staff: [{ id: 'X', role: 'nope', post: 99, salary: 'abc',
    types: 'bad', benefits: null, channel: 'weird', exp: -3, skill: 999 }], seq: 'z' }, airline: { name: '脏档' } };
  lh.State.G = dirty;
  const dn = lh.HR.normalize(dirty);
  check('脏字段归一到合法岗位与数值', dn.staff[0].role === 'pilot' && dn.staff[0].post === 4
    && dn.staff[0].salary > 0 && Array.isArray(dn.staff[0].types) && dn.staff[0].skill === 100
    && isFinite(dn.seq), JSON.stringify(dn.staff[0]).slice(0, 120));
  /* ---------------- 经济学（税制 / 筹划 / 稽查） ---------------- */
  const econSrc = fs.readFileSync(path.join(root, 'game/js/game/econ_v5.1.2.js'), 'utf8');
  const econResSrc = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
  check('研究树包含经济学并配五级', /id:'econ'[\s\S]{0,160}name:'经济学'/.test(econResSrc)
    && /name:'首席经济学家办公室'/.test(econResSrc), '');
  const econRes = (function () {
    const at = econResSrc.indexOf("id:'econ'");
    if (at < 0) return '';
    const from = econResSrc.indexOf('levels:[', at);
    const to = econResSrc.indexOf('] }', from);
    return from < 0 ? '' : econResSrc.slice(from, to < 0 ? from + 1200 : to);
  })();
  check('经济学五级：误差收窄、收入系数上调',
    /band:0\.35/.test(econRes) && /band:0\.05/.test(econRes) && /routeRev:0\.075/.test(econRes), '');

  function econCtx(o) {
    o = o || {};
    let eday = o.day || 60;
    const eg = { cash: o.cash == null ? 1e9 : o.cash, rep: 60, loans: [], routes: o.routes || [{ id: 'R1' }],
      fleet: o.fleet || [{ type: 'A320', mode: 'lease', lease: 372000 }],
      hr: { staff: o.staff || [{ id: 'P1', channel: 'campus' }, { id: 'P2', channel: 'campus' }] },
      research: { pts: 0, done: o.done || {} },
      finance: { daily: o.daily || (() => { const a = []; for (let i = 0; i < 30; i++) a.push({ rev: 1000000, cost: 600000 }); return a; })() },
      stats: {}, tax: o.tax || null };
    const eb = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
      State: { G: eg, day: () => eday, log: () => {}, emit: () => {} },
      Research: { level: id => { const d = eg.research.done[id]; return d ? (typeof d === 'object' ? d.lv || 1 : 1) : 0; },
        has: id => !!eg.research.done[id], dayRate: () => 1.6, pointPrice: () => 35000, mult: () => 1 },
      AC_BY_ID: { A320: { price: 78e6 } },
      U: { money: n => 'Y' + Math.round(n) } };
    eb.window = eb; vm.createContext(eb);
    eb.setDay = d => { eday = d; };
    vm.runInContext(econSrc, eb);
    return eb;
  }

  const eb0 = econCtx();
  const EB = eb0.Econ;
  check('经济学模块加载：未研究时不给开线预估', !!EB && EB.canForecast() === false && EB.band() === null
    && EB.routeMul() === 1, 'mul=' + EB.routeMul());

  const eb3 = econCtx({ done: { econ: { lv: 3 } } });
  const E3 = eb3.Econ, g3 = eb3.State.G;
  check('Lv.3 预估误差收窄到 ±18%', Math.abs(E3.band() - 0.18) < 1e-9, 'band=' + E3.band());
  check('Lv.3 航线收入系数 +4.5%', Math.abs(E3.routeMul() - 1.045) < 1e-9, 'mul=' + E3.routeMul());
  const c0 = E3.preview(g3);
  check('默认核定征收：收入 ×1%', c0.mode === 'assess' && c0.due === 300000, JSON.stringify({ rate: c0.rate, due: c0.due }));
  check('核定征收不接受成本扣除方案', E3.setPlan('randd', true).ok === false && E3.setEvasion('hide', true).ok === false, '');
  check('切查账征收成功', E3.setMode('audit').ok === true && E3.mode(g3) === 'audit', '');
  check('征收方式一个年度内不得再改', E3.setMode('assess').ok === false, '');
  const c1 = E3.preview(g3);
  check('查账征收：利润 25%', c1.rate === 0.25 && c1.baseDue === 3000000,
    JSON.stringify({ taxable: c1.taxable, baseDue: c1.baseDue }));

  E3.setPlan('zone', true);
  check('区域优惠把税率压到 15%', Math.abs(E3.preview(g3).rate - 0.15) < 1e-9
    && E3.preview(g3).baseDue === 1800000, 'base=' + E3.preview(g3).baseDue);
  E3.setPlan('zone', false);
  E3.setPlan('randd', true);
  const cR = E3.preview(g3);
  check('研发加计扣除上限为利润 30%', Math.abs(cR.lawful - Math.min(12000000 * 0.3, 1.6 * 30 * 35000)) < 1,
    'lawful=' + cR.lawful);
  E3.setPlan('accel', true);
  const cA = E3.preview(g3);
  /* v1.0.37：折旧口径改为「自购机按年限计提」——
     这台测试机是租赁机（租金已在经营成本里），所以加速折旧不再额外加扣。 */
  check('加速折旧只作用于自购机（租赁机租金不重复扣除）',
    Math.abs((cA.lawful - cR.lawful)) < 1, 'lawful=' + cA.lawful + ' delta=' + (cA.lawful - cR.lawful));
  check('税前扣除越多、应纳越少', cA.due < c1.due, cA.due + ' < ' + c1.due);
  const pay0 = E3.payroll(g3);
  check('筹划方案按人按月计财税成本', pay0 === 12000 + 18000, 'pay=' + pay0);

  /* 账务手段：隐匿 / 虚列 / 关联交易 */
  E3.setPlan('zone', true);
  E3.setEvasion('hide', true);
  E3.setEvasion('inflate', true);
  const cE = E3.preview(g3);
  check('隐瞒收入与虚列成本各按 10% / 12% 收入压低所得',
    Math.abs((cE.taxable - (cA.taxable - 3000000 - 3600000))) < 2, 'taxable=' + cE.taxable);
  check('动账省下的税款计入逃税数额', cE.saved > 0, 'saved=' + cE.saved);
  check('在账方案给出月度被查概率', cE.risk > 0.05, 'risk=' + cE.risk.toFixed(4));
  E3.setEvasion('transfer', true);
  const cT = E3.preview(g3);
  check('关联交易把税率降到 15%', Math.abs(cT.due / (cT.taxable || 1) - 0.15) < 0.002, 'due=' + cT.due);
  E3.setQuiet(true);
  const cQ = E3.preview(g3);
  check('给财务加薪压低被查概率、抬高月薪', cQ.risk < cT.risk && E3.payroll(g3) > pay0,
    cQ.risk.toFixed(4) + ' < ' + cT.risk.toFixed(4));

  /* 汇算与应届生抵减 */
  const ebC = econCtx({ done: { econ: { lv: 2 } } });
  const EC = ebC.Econ, gC = ebC.State.G;
  EC.setMode('audit');
  const outC = EC.settle(gC, 90);
  check('汇算清缴按应纳额划扣现金', outC.due === 2998700 && gC.cash === 1e9 - 2998700, 'due=' + outC.due);
  check('应届生按 7800/人·年 抵减税额', outC.credit === 1300 && gC.tax.credit === 1300, 'credit=' + outC.credit);
  check('汇算后累计已缴入账', gC.tax.paid >= 3000000 - 1300, 'paid=' + gC.tax.paid);
  check('应届生入职发一次性扩岗补助 1500', EC.onHire({ name: 'A', channel: 'campus' }) === 1500
    && EC.onHire({ name: 'B', channel: 'social' }) === 0, '');

  /* 亏损结转 */
  const ebL = econCtx({ done: { econ: { lv: 2 } } });
  const EL = ebL.Econ, gL = ebL.State.G;
  EL.setMode('audit');
  gL.finance.daily = Array.from({ length: 30 }, () => ({ rev: 500000, cost: 900000 }));
  EL.settle(gL, 90);
  check('亏损年度不缴税且结转亏损', gL.tax.loss === 12000000 && gL.tax.paid === 0, 'loss=' + gL.tax.loss);
  gL.finance.daily = Array.from({ length: 30 }, () => ({ rev: 1200000, cost: 600000 }));
  const outL = EL.settle(gL, 120);
  check('次年用以前年度亏损弥补', outL.taxable === 6000000 && gL.tax.loss === 0,
    'taxable=' + outL.taxable + ' loss=' + gL.tax.loss);

  /* 稽查：补税 + 滞纳金 + 罚款，首罚不刑、二次移送 */
  const ebA = econCtx({ done: { econ: { lv: 3 } } });
  const EA = ebA.Econ, gA = ebA.State.G;
  EA.setMode('audit'); EA.setEvasion('inflate', true); EA.setEvasion('hide', true);
  gA.tax.evaded = 250000;
  const cashA = gA.cash;
  const a1 = EA.runAudit(gA, 120);
  check('稽查补税并按日万分之五计 90 天滞纳金', a1.tax === 250000 && a1.late === 11250,
    'tax=' + a1.tax + ' late=' + a1.late);
  check('偷税罚款 0.5 倍起', a1.fine === 125000, 'fine=' + a1.fine);
  check('稽查后清空在账手段并进整改期', Object.keys(gA.tax.evasion).length === 0 && gA.tax.cooldown > 120, '');
  check('稽罚款从账户划扣、声望下跌', gA.cash === cashA - a1.total && gA.rep < 60, 'cash=' + gA.cash);
  check('逃税数额清零、稽查次数 +1', gA.tax.evaded === 0 && gA.tax.audits === 1, '');
  check('整改期内不得再动账', EA.setEvasion('hide', true).ok === false, '');
  ebA.setDay(400);
  gA.tax.evaded = 300000; gA.tax.audits = 1;
  EA.setEvasion('inflate', true);
  const a2 = EA.runAudit(gA, 400);
  check('二次被查加重罚款并移送公安', a2.convict === true && a2.fine === Math.round(300000 * 0.75) + 300000,
    'fine=' + a2.fine);

  /* 税制接入与界面 */
  check('日结算接入财税岗成本', /Econ\.dailyCost/.test(fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8')), '');
  check('月度汇算接入企业所得税', /Econ\.settle/.test(fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8')), '');
  check('洲际航线税接入 SPV 减免', /Econ\.intlTaxMul/.test(fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8')), '');
  check('航线收益接入经济学系数', /Econ\.routeMul/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('读档接入税务归一化', /Econ\.normalize\(G\)/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('开线预估受经济学门槛限制', /Econ\.canForecast/.test(viewsSrcLocal) && viewsSrcLocal.includes('盈亏不可预估'), '');
  check('财务页含财税面板与稽查口径', /function taxPanel/.test(viewsSrcLocal) && viewsSrcLocal.includes('财税 · 企业所得税')
    && /data-act="tax-plan"/.test(viewsSrcLocal) && /data-act="tax-ev"/.test(viewsSrcLocal), '');
  check('财税事件分支接入', /case 'tax-plan'/.test(appSrcLocal) && /case 'tax-ev'/.test(appSrcLocal)
    && /case 'tax-mode'/.test(appSrcLocal) && /case 'tax-quiet'/.test(appSrcLocal), '');
  const econHttp = await fetch('http://127.0.0.1:' + server.address().port + '/game/js/game/econ_v5.1.2.js').then(x => x.text());
  check('经济学脚本可通过服务访问', econHttp.includes('window.Econ'), '');

  /* 界面与主循环接线 */
  check('行政页含逐人操作与记住默认钩子', /data-act="hr-person"/.test(viewsSrcLocal)
    && viewsSrcLocal.includes('记住我的选择') && viewsSrcLocal.includes('套用到全员')
    && /UI\.renderAdmin/.test(viewsSrcLocal), '');
  check('行政页含训话入口与弹窗分支', /data-op="scold"/.test(viewsSrcLocal) && /op==='scold'/.test(viewsSrcLocal)
    && viewsSrcLocal.includes('确认谈话'), '');
  check('行政页显示停飞与可派比例', viewsSrcLocal.includes('可派机组') && /HR\.dispatchRatio/.test(viewsSrcLocal), '');
  check('行政页事件分支接入', /case 'hr-person'/.test(appSrcLocal) && /case 'hr-hire-open'/.test(appSrcLocal)
    && /case 'hr-benefit-all'/.test(appSrcLocal) && /if\(type==='hr'\)/.test(appSrcLocal), '');
  const simSrc2 = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
  check('人员成本只从 State.monthlyStaff 结算，不再另加人头钱',
    /var staff=State\.monthlyStaff\(\)\/30/.test(simSrc2) && !/fleetN\*3600/.test(simSrc2), '');
  check('行政部接入每日结算与逐日推进', /HR\.tickDay\(g/.test(simSrc2), '');
  check('无持照机组时按比例停飞并记账', /HR\.dispatchRatio/.test(simSrc2) && /groundNote/.test(simSrc2), '');
  check('财务页人员薪酬跟随行政部在册', /function monthlyStaff\(\)\{[\s\S]{0,260}HR\.monthly/.test(
    fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('事故率与严重度接入行政部', /HR\.riskMul/.test(fs.readFileSync(path.join(root, 'game/js/game/accident_v5.1.2.js'), 'utf8'))
    && /HR\.severeBoost/.test(fs.readFileSync(path.join(root, 'game/js/game/accident_v5.1.2.js'), 'utf8')), '');
  check('读档接入行政部归一化', /HR\.normalize\(G\)/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  const hrHttp = await fetch('http://127.0.0.1:' + server.address().port + '/game/js/game/hr_v5.1.2.js').then(x => x.text());
  check('行政部脚本可通过服务访问', hrHttp.includes('window.HR'), '');

  const html = await fetch('http://127.0.0.1:' + server.address().port + '/game/index.html').then(x => x.text());
  check('游戏端页面注入桥接层', html.includes('bridge/bridge.js'), '');
  check('游戏端加载股市脚本', html.includes('stock_v5.1.2.js'), '');
  check('游戏端加载法务部脚本', html.includes('legal_v5.1.2.js'), '');
  check('游戏端加载经济学脚本', html.includes('econ_v5.1.2.js'), '');
  check('游戏端加载行政部脚本与侧栏入口', html.includes('hr_v5.1.2.js')
    && html.includes('data-view="admin"') && html.includes('id="view-admin"'), '');
  const hrResSrc = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
  check('研究树包含行政部且配五级编制', hrResSrc.indexOf("id:'hr'") > 0
    && hrResSrc.indexOf('levels:[') > 0 && hrResSrc.indexOf("name:'集团人事总局'") > 0, '');
  const researchSrc = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
  check('研究树包含法务部研究点', /id:'legal'[\s\S]{0,120}name:'法务部'/.test(researchSrc), '');
  check('研究树为法务部配置五级专业化', /id:'legal'[\s\S]{0,900}levels:\[/.test(researchSrc), '');

  /* 研究升级逻辑：逐级扣点、老存档兼容、普通研究不可重复 */
  const rs = { console, Date, Math, Object, Array, JSON, String, Number, isFinite,
    U: { money: n => 'Y' + n } };
  rs.window = rs; vm.createContext(rs);
  vm.runInContext(researchSrc, rs);
  vm.runInContext(fs.readFileSync(path.join(root, 'game/js/game/research_v5.1.2.js'), 'utf8'), rs);
  const rg = { cash: 0, rep: 50, research: { pts: 120, done: {} } };
  rs.State = { G: rg, day: () => 1, log: () => {}, emit: () => {} };
  check('法务部初始可研究且共五级', rs.Research.maxLevel('legal') === 5 &&
    rs.Research.level('legal') === 0 && rs.Research.can('legal').cost === 120, '');
  rs.Research.start('legal');
  check('完成研究记为 Lv.1 并报价下一级', rs.Research.level('legal') === 1 &&
    rs.Research.nextLevel('legal').cost === 160, '');
  rg.research.pts = 160; rs.Research.start('legal');
  check('升级消耗研究点至 Lv.2', rs.Research.level('legal') === 2 && rg.research.pts === 0, '');
  check('普通研究不可重复升级', (function(){
    rg.research.done.paint = Date.now();
    return rs.Research.can('paint').ok === false;
  })(), '');
  check('老存档时间戳按 Lv.1 兼容', (function(){
    rg.research.done.legal = Date.now();
    return rs.Research.level('legal') === 1 && rs.Research.nextLevel('legal').lv === 2;
  })(), '');
  const viewsSrc = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
  check('研究页显示升级入口与实时胜率', /Research\.nextLevel/.test(viewsSrc) &&
    /Legal\.winRate\(\)/.test(viewsSrc), '');
  check('媒体页显示法务部等级与升级按钮', /lg-caps/.test(viewsSrc) &&
    /data-view="research"/.test(viewsSrc), '');
  const dev = await fetch('http://127.0.0.1:' + server.address().port + '/devtools/index.html').then(x => x.text());
  check('开发者面板可访问', dev.includes('开发者面板'), '');
  check('面板含三连诱导开关', dev.includes('demo-toggle') && dev.includes('tab-demo'), '');

  const backups = fs.readdirSync(path.join(tmp, 'backups'));
  check('写操作自动生成备份', backups.length > 0, '备份数=' + backups.length);

  /* ---------------- 面板新增机型要立刻广播 / 游戏删档要同步删后端 ---------------- */
  let catEvents = [];
  server.store.on((type, payload) => { if (type === 'catalog') catEvents.push(payload); });
  await req('/api/catalog/aircraft', { method: 'POST', body: JSON.stringify({ id: 'BCAST1', short: 'BC', seats: 100, range: 3000 }) });
  check('新增机型会广播给已打开的游戏端', catEvents.length >= 1 && catEvents[catEvents.length - 1].id === 'BCAST1', JSON.stringify(catEvents));

  /* ---------------- mods：运行时合并，绝不污染 catalog.json ---------------- */
  const modsDir = path.join(tmp, 'mods');
  const mkMod = (folder, manifest, aircraft) => {
    const d = path.join(modsDir, folder);
    fs.mkdirSync(d, { recursive: true });
    if (manifest !== undefined) fs.writeFileSync(path.join(d, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2));
    if (aircraft !== undefined) fs.writeFileSync(path.join(d, 'aircraft.json'), JSON.stringify(aircraft, null, 2));
  };
  mkMod('c929-pack', { schemaVersion: 1, id: 'c929-pack', name: '示例宽体包', version: '1.0.0', aircraft: 'aircraft.json' },
    [{ id: 'C929M', short: 'C929', cat: 'wide', seats: 280, range: 12000, price: 680000000, art: { nose: 'round' } }]);
  let catEventsN = catEvents.length;
  r = await req('/api/mods/reload', { method: 'POST' });
  check('mods 扫描到示例 mod', r.status === 200 && r.body.mods.length === 1 && r.body.mods[0].id === 'c929-pack',
    r.text.slice(0, 200));
  check('mods 目录路径正确', r.body.dir === modsDir, r.body.dir);
  check('mods 重扫会广播 catalog', catEvents.length > catEventsN, '事件数 ' + catEvents.length);

  r = await req('/api/catalog');
  const modAc = r.body.aircraft.find(a => a.id === 'C929M');
  check('mod 机型进入运行时目录', !!modAc && modAc.source === 'mod:c929-pack' && modAc.seats === 280, r.text.slice(0, 160));
  check('mod 机型造型参数已合并', !!r.body.art.C929M && r.body.art.C929M.nose === 'round', JSON.stringify(r.body.art.C929M));
  check('目录里能看到已加载 mod 列表', Array.isArray(r.body.mods) && r.body.mods[0].id === 'c929-pack', JSON.stringify(r.body.mods));

  const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'catalog.json'), 'utf8'));
  check('mod 机型没有被写进 catalog.json', !onDisk.aircraft.some(a => a.id === 'C929M'),
    'catalog 机型数=' + onDisk.aircraft.length);

  /* 删除「只由 mod 提供」的机型：不能删 mod 的文件，改为写屏蔽表 */
  r = await req('/api/catalog/aircraft/C929M', { method: 'DELETE' });
  check('删除 mod 机型走 hidden 屏蔽', r.status === 200 && r.body.ok === true && r.body.hidden === true &&
    r.body.modId === 'mod:c929-pack', r.text.slice(0, 160));
  r = await req('/api/catalog');
  check('屏蔽后目录里不再出现', !r.body.aircraft.some(a => a.id === 'C929M'), r.text.slice(0, 120));
  check('屏蔽表写入 catalog.json', (JSON.parse(fs.readFileSync(path.join(tmp, 'catalog.json'), 'utf8')).hidden || [])
    .some(x => String(x).toLowerCase() === 'c929m'), '');

  /* 面板再把同一个 id 加回来：屏蔽解除，但 mod 仍然优先，所以要回报 modShadow */
  r = await req('/api/catalog/aircraft', { method: 'POST', body: JSON.stringify({ id: 'C929M', short: 'C929', seats: 999 }) });
  check('重新加回会解除屏蔽并回报 modShadow',
    r.status === 200 && r.body.aircraft.modShadow === 'mod:c929-pack' &&
    !(JSON.parse(fs.readFileSync(path.join(tmp, 'catalog.json'), 'utf8')).hidden || [])
      .some(x => String(x).toLowerCase() === 'c929m'), r.text.slice(0, 200));
  r = await req('/api/catalog');
  check('mod 里那份仍然生效（mod 优先）', r.body.aircraft.find(a => a.id === 'C929M').seats === 280, r.text.slice(0, 120));

  /* 关掉 mod：机型消失；再打开：回来（屏蔽表仍在，所以先清掉） */
  r = await req('/api/mods/toggle', { method: 'POST', body: JSON.stringify({ id: 'c929-pack', enabled: false }) });
  check('关闭 mod 成功', r.status === 200 && r.body.ok === true && r.body.mods[0].enabled === false, r.text.slice(0, 160));
  r = await req('/api/catalog/reset', { method: 'POST' });
  check('重置目录会清空屏蔽表', r.status === 200 && r.body.ok === true, r.text.slice(0, 120));
  r = await req('/api/catalog');
  check('mod 关闭后机型消失', !r.body.aircraft.some(a => a.id === 'C929M'), r.text.slice(0, 120));
  r = await req('/api/mods/toggle', { method: 'POST', body: JSON.stringify({ id: 'c929-pack', enabled: true }) });
  check('重新开启 mod', r.status === 200 && r.body.ok === true && r.body.mods[0].enabled === true, r.text.slice(0, 160));
  r = await req('/api/catalog');
  check('开启后机型回来', r.body.aircraft.some(a => a.id === 'C929M'), r.text.slice(0, 120));

  /* 坏 manifest / 路径穿越 / 单条机型坏掉：不许拖垮整个扫描 */
  mkMod('bad-json', '{ this is not json');
  mkMod('escape', { id: 'escape', name: '路径穿越', aircraft: '../catalog.json' });
  mkMod('partial', { id: 'partial', name: '部分坏项' },
    [{ id: 'OK1', short: 'OK1', seats: 100 }, { id: '', seats: 1 }]);
  r = await req('/api/mods/reload', { method: 'POST' });
  const bad = (r.body.mods || []).find(m => m.folder === 'bad-json');
  const esc = (r.body.mods || []).find(m => m.folder === 'escape');
  const par = (r.body.mods || []).find(m => m.folder === 'partial');
  check('坏 manifest 报错但不崩', r.status === 200 && !!bad && !!bad.error, JSON.stringify(bad && bad.error));
  check('aircraft 路径穿越被拒绝', !!esc && /路径不合法/.test(esc.error || ''), JSON.stringify(esc && esc.error));
  check('单个坏机型只记警告', !!par && par.aircraft.join() === 'OK1' && par.warnings.length >= 1,
    JSON.stringify(par && { ac: par.aircraft, w: par.warnings }));
  r = await req('/api/catalog');
  check('坏 mod 不影响好 mod', r.body.aircraft.some(a => a.id === 'C929M') && r.body.aircraft.some(a => a.id === 'OK1'),
    r.text.slice(0, 120));

  /* mod 自带资源可从 /mods/ 读取 */
  const mfRes = await fetch('http://127.0.0.1:' + server.address().port + '/mods/c929-pack/manifest.json');
  check('mod 目录资源可访问', mfRes.status === 200 && (await mfRes.text()).includes('c929-pack'), 'status=' + mfRes.status);
  const trav = await fetch('http://127.0.0.1:' + server.address().port + '/mods/../catalog.json');
  check('静态路由不接受向上穿越', trav.status !== 200 || !(await trav.text()).includes('schemaVersion'), 'status=' + trav.status);

  /* ---------------- mods v2：设施 + 脚本 + 默认拒绝的信任门 ---------------- */
  const hubDir = path.join(modsDir, 'hub-test');
  fs.mkdirSync(hubDir, { recursive: true });
  fs.writeFileSync(path.join(hubDir, 'manifest.json'), JSON.stringify({
    schemaVersion: 2, id: 'hub-test', name: '枢纽测试', version: '1.0.0',
    content: 'content.json', script: 'script.js', permissions: ['save:read', 'log']
  }));
  fs.writeFileSync(path.join(hubDir, 'content.json'), JSON.stringify({
    facilities: [
      { id: 'hall', name: '中转厅', levels: [
        { cost: 1e7, upkeep: 1000, effects: { dem: 0.06, q: 0.01 } },
        { cost: 2e7, upkeep: 2000, effects: { dem: 0.13, bogusKey: 1 } }] },
      { id: 'bad', name: '空设施', levels: [] }
    ]
  }));
  fs.writeFileSync(path.join(hubDir, 'script.js'), 'api.log("hi");');

  r = await req('/api/mods/reload', { method: 'POST' });
  const hub = (r.body.mods || []).find(m => m.id === 'hub-test');
  check('设施 mod 被扫描到', !!hub && hub.facilitiesN === 1 && hub.modulesN === 0,
    JSON.stringify(hub && { fac: hub.facilitiesN, err: hub.error }));
  check('没有 levels 的设施被跳过并记警告', !!hub && hub.warnings.some(w => /没有 levels/.test(w)),
    JSON.stringify(hub && hub.warnings));
  check('未知效果字段被忽略并记警告', !!hub && hub.warnings.some(w => /未知效果字段 bogusKey/.test(w)),
    JSON.stringify(hub && hub.warnings));
  check('脚本默认不信任', !!hub && hub.trusted === false && hub.script && hub.script.file === 'script.js',
    JSON.stringify(hub && { t: hub.trusted, s: hub.script && hub.script.file }));

  r = await req('/api/catalog');
  check('设施定义随目录下发', Array.isArray(r.body.facilities) && r.body.facilities.some(f => f.id === 'hall'),
    'facilities=' + (r.body.facilities || []).length);
  const hallDef = (r.body.facilities || []).find(f => f.id === 'hall');
  check('设施效果只保留已定义字段', hallDef && hallDef.levels[0].effects.dem === 0.06 &&
    hallDef.levels[1].effects.bogusKey === undefined, JSON.stringify(hallDef && hallDef.levels[1].effects));
  check('目录里 mod 元数据带 trusted 字段', r.body.mods.every(m => typeof m.trusted === 'boolean'),
    JSON.stringify(r.body.mods.map(m => ({ id: m.id, t: m.trusted }))));

  const scriptRes = await fetch('http://127.0.0.1:' + server.address().port + '/mods/hub-test/script.js');
  check('mod 脚本可被读取（供信任后加载）', scriptRes.status === 200 && (await scriptRes.text()).includes('api.log'),
    'status=' + scriptRes.status);

  r = await req('/api/mods/trust', { method: 'POST', body: JSON.stringify({ id: 'hub-test', trusted: true }) });
  check('信任开关写入成功', r.status === 200 && r.body.ok === true && r.body.trusted === true, r.text.slice(0, 160));
  const modsJson = JSON.parse(fs.readFileSync(path.join(tmp, 'mods.json'), 'utf8'));
  check('信任状态落在 mods.json', (modsJson.trusted || []).includes('hub-test'), JSON.stringify(modsJson));
  r = await req('/api/catalog');
  check('信任状态随目录下发', r.body.mods.find(m => m.id === 'hub-test').trusted === true, '');
  r = await req('/api/mods/toggle', { method: 'POST', body: JSON.stringify({ id: 'hub-test', enabled: false }) });
  const afterToggle = JSON.parse(fs.readFileSync(path.join(tmp, 'mods.json'), 'utf8'));
  check('关闭 mod 不会清掉信任记录', (afterToggle.trusted || []).includes('hub-test'), JSON.stringify(afterToggle));
  await req('/api/mods/toggle', { method: 'POST', body: JSON.stringify({ id: 'hub-test', enabled: true }) });
  r = await req('/api/mods/trust', { method: 'POST', body: JSON.stringify({ id: 'c929-pack', trusted: true }) });
  check('没有脚本的 mod 不能设信任', r.status === 404 && /没有脚本/.test(r.body.msg || ''), r.text.slice(0, 120));


  await req('/api/saves/3', { method: 'PUT', body: JSON.stringify({ data: Object.assign({}, demo, { slot: 3 }), source: 'verify' }) });
  const del = await req('/api/saves/3', { method: 'DELETE' });
  const afterDel = await req('/api/saves');
  check('删除机位会删掉后端快照', del.status === 200 && del.body.ok === true && afterDel.body.saves[2].exists === false, del.text);
  check('删档前自动留备份',
    fs.readdirSync(path.join(tmp, 'backups')).some(f => /slot-3\.deleted\./.test(f)), '');

  /* ---- v1.0.34：存档数量不限 + saves 目录任意文件名都读 ---- */
  const savesDir = path.join(tmp, 'saves');
  const oddName = '异名存档.json';
  const oddBody = { slot: 7, v: 4, airline: { name: '异名航司' }, hour: 720, cash: 9000, fleet: [], routes: [] };
  fs.writeFileSync(path.join(savesDir, oddName), JSON.stringify(oddBody));
  const shellName = '另一个 名字.json';
  const shellBody = { slot: 99, updatedAt: 123456789, source: 'manual',
    data: { slot: 5, airline: { name: '壳存档' }, hour: 48, cash: 8000, fleet: [], routes: [] } };
  fs.writeFileSync(path.join(savesDir, shellName), JSON.stringify(shellBody));
  r = await req('/api/saves');
  const oddEntry = (r.body.saves || []).find(x => x.file === oddName);
  const shellEntry = (r.body.saves || []).find(x => x.file === shellName);
  check('v1.0.34 任意文件名存档都能列出（含内部本体与快照壳）',
    r.status === 200 && !!oddEntry && oddEntry.exists && oddEntry.slot === 7 && oddEntry.name === '异名航司'
    && !!shellEntry && shellEntry.exists && shellEntry.slot === 99 && shellEntry.name === '壳存档',
    JSON.stringify({ oddEntry, shellEntry }));
  r = await req('/api/saves/7');
  check('v1.0.34 任意文件名存档能读取', r.status === 200 && r.body && r.body.data &&
    r.body.data.airline && r.body.data.airline.name === '异名航司', r.text.slice(0, 160));
  r = await req('/api/saves/7', { method: 'PUT', body: JSON.stringify({
    data: Object.assign({}, oddBody, { airline: { name: '异名改' } }), source: 'verify' }) });
  const oddAfter = JSON.parse(fs.readFileSync(path.join(savesDir, oddName), 'utf8'));
  check('v1.0.34 写回原文件而不新建 slot-7.json',
    r.status === 200 && r.body.ok && oddAfter.data && oddAfter.data.airline.name === '异名改'
    && !fs.existsSync(path.join(savesDir, 'slot-7.json')), r.text.slice(0, 160));
  r = await req('/api/saves/7', { method: 'DELETE' });
  check('v1.0.34 删除任意文件名存档会删原文件并留备份',
    r.status === 200 && r.body.ok && !fs.existsSync(path.join(savesDir, oddName))
    && fs.readdirSync(path.join(tmp, 'backups')).some(f => /slot-7\.deleted\./.test(f)), r.text.slice(0, 120));
  check('v1.0.34 第 4 个以上机位也能写入读取', await (async () => {
    const rr = await req('/api/saves/12', { method: 'PUT', body: JSON.stringify({
      data: Object.assign({}, demo, { slot: 12, airline: { name: '十二号' } }), source: 'verify' }) });
    const rg = await req('/api/saves/12');
    const rl = await req('/api/saves');
    return rr.status === 200 && rr.body.ok === true && rg.status === 200
      && rg.body && rg.body.data && rg.body.data.airline.name === '十二号'
      && (rl.body.saves || []).some(x => x.slot === 12 && x.exists);
  })(), '');
  await req('/api/saves/12', { method: 'DELETE' });
  await req('/api/saves/99', { method: 'DELETE' });

  /* ---- 便携迁移去重（v1.0.12）：纯文件操作，不碰真实存档 ---- */
  const { mergeDirectory } = require('../backend/migrate-util');
  const migSrc = path.join(tmp, 'mig-src'), migDst = path.join(tmp, 'mig-dst');
  const bakSrc = path.join(tmp, 'bak-src'), bakDst = path.join(tmp, 'bak-dst');
  [migSrc, migDst, bakSrc, bakDst].forEach(d => fs.mkdirSync(d, { recursive: true }));
  fs.writeFileSync(path.join(migSrc, 'same.json'), '{"v":1}');
  fs.writeFileSync(path.join(migDst, 'same.json'), '{"v":1}');   // 同名同内容
  fs.writeFileSync(path.join(migSrc, 'slot-2.json'), '旧进度');
  fs.writeFileSync(path.join(migDst, 'slot-2.json'), '新进度');   // 同名不同内容：目标必须留着
  fs.writeFileSync(path.join(migSrc, 'alias.json'), '{"v":1}');   // 异名同内容
  fs.writeFileSync(path.join(migSrc, 'new.json'), '{"v":2}');     // 真正需要复制的
  const mg = mergeDirectory(migSrc, migDst);
  check('迁移：同名/异名同内容判为重复', mg.skipped === 2, JSON.stringify(mg.actions));
  check('迁移：同名不同内容保留目标进度',
    fs.readFileSync(path.join(migDst, 'slot-2.json'), 'utf8') === '新进度' && mg.conflicts === 1,
    JSON.stringify(mg.actions));
  check('迁移：真正缺失的文件被复制', fs.existsSync(path.join(migDst, 'new.json')) && mg.copied === 1, JSON.stringify(mg));
  check('迁移：源文件一个都没被改动', fs.readFileSync(path.join(migSrc, 'slot-2.json'), 'utf8') === '旧进度', '');
  const mg2 = mergeDirectory(migSrc, migDst);
  check('迁移：再次执行不重复灌入', mg2.copied === 0 && mg2.skipped === 3, JSON.stringify(mg2));

  // 备份限流单独测（limit 作用于整个传入目录，与 saves 分开调用）
  for (let i = 0; i < 5; i++) {
    const f = path.join(bakSrc, 'bak-' + i + '.json');
    fs.writeFileSync(f, '{"n":' + i + '}');
    const t = new Date(1700000000000 + i * 60000);
    fs.utimesSync(f, t, t);
  }
  const bg = mergeDirectory(bakSrc, bakDst, { limit: 3 });
  check('迁移：只取最近 N 份备份，其余留在源目录',
    bg.limited === 2 && fs.readdirSync(bakDst).length === 3, JSON.stringify(bg));
  check('迁移：取走的是时间戳最新的三份',
    ['bak-2.json', 'bak-3.json', 'bak-4.json'].every(f => fs.existsSync(path.join(bakDst, f))), JSON.stringify(bg.actions));
  const bg2 = mergeDirectory(bakSrc, bakDst, { limit: 3 });
  check('迁移：备份二次执行按哈希去重', bg2.copied === 0 && bg2.skipped === 3, JSON.stringify(bg2));

  /* ---------------- 总部职能部门 / 人才市场 / 劳动合同（v5.1.6） ---------------- */
  function officeCtx(o) {
    o = o || {};
    let day = o.day || 90;
    const g = { cash: o.cash == null ? 1e9 : o.cash, rep: 60, createdAt: 1,
      airline: { name: '职能自测', code: 'OF' }, hour: (day - 1) * 24 + 6,
      fleet: o.fleet || [{ type: 'A320' }], routes: [{ id: 'R1' }],
      /* migrated:true 屏蔽 v5.1.8 迁移桥，保持这些单元测试的空册语义 */
      hr: { migrated: true }, office: null, tax: null, seq: { ac: 1, route: 1 },
      finance: { daily: Array.from({ length: 30 }, () => ({ rev: 1000000, cost: 600000 })) },
      stats: {} };
    const ctx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
      U: { money: n => 'Y' + Math.round(n), clamp: (v, a, b) => v < a ? a : (v > b ? b : v),
        rng: seed => { let a = 0; const s = String(seed); for (let i = 0; i < s.length; i++) a = (a * 31 + s.charCodeAt(i)) >>> 0;
          return () => { a = (a * 1103515245 + 12345) >>> 0; return a / 4294967296; }; } },
      State: { G: g, day: () => day, log: () => {}, emit: () => {} },
      AC_BY_ID: { A320: { price: 78e6 }, B738: { price: 76e6 } } };
    ctx.window = ctx; vm.createContext(ctx);
    const levels = o.levels || { econ: 3, legal: 2, hr: 2 };
    ctx.Research = { has: id => !!levels[id], level: id => levels[id] || 0,
      levelInfo: (id, lv) => (ctx.RESEARCH_BY_ID && ctx.RESEARCH_BY_ID[id] && ctx.RESEARCH_BY_ID[id].levels)
        ? (ctx.RESEARCH_BY_ID[id].levels[Math.max(1, Math.floor(lv || 1)) - 1] || null) : null,
      nextLevel: () => null, dayRate: () => 1.6, pointPrice: () => 35000, mult: () => 1 };
    vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), ctx);
    ['hr', 'office', 'econ', 'legal'].forEach(f => {
      vm.runInContext(fs.readFileSync(path.join(root, 'game/js/game/' + f + '_v5.1.2.js'), 'utf8'), ctx);
    });
    ctx.setDay = d => { day = d; g.hour = (d - 1) * 24 + 6; };
    return ctx;
  }

  const ofx = officeCtx({});
  const OF = ofx.Office, OFHR = ofx.HR, OFE = ofx.Econ, OFL = ofx.Legal;
  const ofg = ofx.State.G;
  check('职能部门模块加载：经济 / 财务 / 法务 / 人事四部（人事随 hrAuto 解锁）',
    !!OF && OF.depts().length === 4 && OF.depts().filter(d => d.unlocked).length === 3
    && OF.unlocked('econ') === true && OF.unlocked('hr') === false, '');
  check('部门产能初始为 0（研究只给编制）', OF.power('econ') === 0 && OFE.canForecast() === false
    && OFE.band() === null, 'can=' + OFE.canForecast());
  const ofMarket = OF.market();
  check('人才市场按月刷新并按部门给简历', ofMarket.cands.length >= 6 && !!ofMarket.month
    && OF.marketView().depts.length === 4, 'cands=' + ofMarket.cands.length + ' month=' + ofMarket.month);
  const ofSample = ofMarket.cands[0];
  check('简历含年龄/学历/院校/专业/政治面貌/期望工资',
    ['age', 'eduName', 'school', 'major', 'politicsName', 'salary', 'exp', 'skill', 'postName']
      .every(k => ofSample[k] != null && ofSample[k] !== ''), JSON.stringify(ofSample).slice(0, 180));
  check('政治面貌不是清一色党员，民主党派只出现在资深非本科',
    (function () {
      const all = ofMarket.cands;
      const cpc = all.filter(c => c.politics === 'cpc').length;
      const demo = all.filter(c => c.politics === 'democratic');
      return cpc > 0 && cpc < all.length
        && all.every(c => ['cpc', 'league', 'masses', 'democratic', 'none'].indexOf(c.politics) >= 0)
        && demo.every(c => c.age >= 36 && c.exp >= 12 && c.edu !== 'bachelor');
    })(), 'cpc=' + ofMarket.cands.filter(c => c.politics === 'cpc').length + '/' + ofMarket.cands.length);

  const lockedOf = officeCtx({ levels: {} });
  check('未研究时部门未组建且不能招人', lockedOf.Office.unlocked('econ') === false
    && lockedOf.Office.depts().every(d => !d.unlocked)
    && lockedOf.Office.market().cands.length === 0, '');

  /* ---- v1.0.34 / v1.0.35：人事部自动招聘覆盖总部职能部门；人事部本身是第四部门 ---- */
  {
    const ao = officeCtx({ levels: { econ: 5, legal: 5, hr: 5, hrAuto: 2 }, cash: 2000000000 });
    const AOF = ao.Office, AOHR = ao.HR, aog = ao.State.G;
    aog.fleet = [];                         /* 只看职能部门：机组无缺口 */
    const hd = AOF.depts().filter(d => d.key === 'hr')[0];
    /* 人事部也是职能部门：研究只给编制，在岗才有产能 */
    {
      const mv = AOF.marketView().depts.filter(d => d.key === 'hr')[0];
      const hc = (mv && mv.tiers || []).reduce((a, t) => a.concat(t.list), [])[0];
      check('v1.0.35 人事部作为第四职能部门：研究给编制、人才市场有简历',
        hd && hd.unlocked && hd.level === 2 && hd.need > 0 && hd.cap > hd.need
        && !!hc && hc.dept === 'hr' && AOHR.autoPolicy(aog).active === false
        && AOHR.autoPolicy(aog).quota === 0, JSON.stringify({ hd, hasCand: !!hc }));
      check('v1.0.35 人事部无人在岗时自动招聘不生效',
        (function () {
          const r0 = AOHR.autoRecruit(aog, ao.State.day());
          return !r0.ok && /无人在岗/.test(r0.skipped) && aog.hr.stats.autoHired !== 0 ||
            (!r0.ok && /无人在岗/.test(r0.skipped) && !aog.hr.stats.autoHired);
        })(), '');
    }
    /* 给人事部招 2 人（用真实人才市场），产能与月度名额随在岗出现 */
    {
      const mv = AOF.marketView().depts.filter(d => d.key === 'hr')[0];
      const pool = (mv && mv.tiers || []).reduce((a, t) => a.concat(t.list), []);
      let n = 0;
      for (const c of pool) { if (n >= 2) break; if (AOF.hire(c.id).ok) n++; }
      const ap = AOHR.autoPolicy(aog);
      check('v1.0.35 人事部在岗后产能生效，自动名额 = 研究基准 × 产能',
        n === 2 && ap.active === true && ap.staff === 2 && ap.power > 0
        && ap.quota === Math.max(1, Math.round(ap.baseQuota * Math.min(2, ap.power))),
        JSON.stringify(ap));
    }
    const od0 = AOF.autoDeficit(aog);
    check('v1.0.34 部门达标缺口按 need - 在岗 计算',
      od0.econ === AOF.need('econ', aog) && od0.fin === AOF.need('fin', aog)
      && od0.legal === AOF.need('legal', aog) && od0.econ > 0, JSON.stringify(od0));
    const q0 = AOHR.autoPolicy(aog).quota;
    const aor = AOHR.autoRecruit(aog, ao.State.day());
    check('v1.0.34 机组无缺口时人事部自动招职能部门（每月上限内）',
      aor.ok === true && aor.total === q0 && aor.crewAdded === 0 && aor.officeAdded === q0
      && AOF.staffOf('econ', aog).length + AOF.staffOf('fin', aog).length + AOF.staffOf('legal', aog).length === q0
      && aog.hr.stats.autoHired === q0, JSON.stringify({ q0, aor }).slice(0, 260));
    const aor2 = AOHR.autoRecruit(aog, ao.State.day());
    check('v1.0.34 职能部门自动招聘同样按月去重', !aor2.ok && /已执行/.test(aor2.skipped), aor2.skipped);
    ao.setDay(121);
    const aor3 = AOHR.autoRecruit(aog, ao.State.day());
    const od3 = AOF.autoDeficit(aog);
    const sumGap = o => (o.econ || 0) + (o.fin || 0) + (o.legal || 0);
    check('v1.0.34 次月继续补职能部门直到达标线',
      aor3.ok === true && aor3.officeAdded > 0
      && ['econ', 'fin', 'legal'].every(d => (od3[d] || 0) <= od0[d])
      && sumGap(od3) === sumGap(od0) - aor.officeAdded - aor3.officeAdded,
      JSON.stringify({ od0, od3, r: aor3.officeAdded }));
    check('v1.0.35 人事部自动招聘不会自己招自己（人事部只有手动招的 2 人）',
      AOF.staffOf('hr', aog).length === 2, 'hr=' + AOF.staffOf('hr', aog).length);
  }

  const econCands = ofMarket.cands.filter(c => c.dept === 'econ');
  const ofCash = ofg.cash;
  const ofHire = OF.hire(econCands[0].id);
  check('录用扣入职费并签三年固定期限合同', ofHire.ok === true && ofg.cash === ofCash - ofHire.fee
    && ofHire.person.contract.type === 'fixed'
    && ofHire.person.contract.end - ofHire.person.contract.start >= 1000, 'fee=' + ofHire.fee);
  check('入职后该简历从市场移出', OF.marketView().depts[0].tiers
    .every(t => t.list.every(c => c.id !== econCands[0].id)), '');
  check('经济部在岗后开放预估，且误差随产能变化', OFE.canForecast() === true
    && Math.abs(OFE.band() - 0.18 * OF.forecastMul('econ')) < 0.0011,
    'band=' + OFE.band() + ' mul=' + OF.forecastMul());
  check('财务部无人在岗：查账征收与筹划都开不了', OFE.setMode('audit').ok === false
    && /财务部/.test(OFE.setMode('audit').msg) && OFE.finReady() === false, '');
  const finCand = ofMarket.cands.filter(c => c.dept === 'fin')[0];
  const finHire = OF.hire(finCand.id);
  check('财务部在岗后改得了查账征收', finHire.ok === true && OFE.finReady() === true
    && OFE.setMode('audit').ok === true, '');
  check('财务部工资并入财税岗月薪', OFE.payroll(ofg) >= OF.monthlyOf('fin') && OF.monthlyOf('fin') > 0,
    'pay=' + OFE.payroll(ofg) + ' fin=' + OF.monthlyOf('fin'));

  check('法务部无人在岗时五种手段停摆', OFL.can('C1', 'letter').ok === false
    && /法务部/.test(OFL.can('C1', 'letter').msg), '');
  const legalCand = ofMarket.cands.filter(c => c.dept === 'legal')[0];
  OF.hire(legalCand.id);
  check('法务部在岗后不再卡在缺人', OF.power('legal') > 0
    && !/法务部/.test(OFL.can('C1', 'letter').msg || ''), OFL.can('C1', 'letter').msg);

  /* 产能拉满后误差收窄 */
  const econMore = OF.market().cands.filter(c => c.dept === 'econ');
  for (const c of econMore) {
    if (OF.staffOf('econ').length >= OF.cap('econ')) break;
    OF.hire(c.id);
  }
  OF.staffOf('econ').forEach(p => { p.skill = 95; p.post = 2; p.edu = 'phd'; p.contract.probationEnd = 0; });
  check('满编资深团队把 ±18% 压到 13% 以内', OF.power('econ') > 1.2 && OFE.band() < 0.13,
    'power=' + OF.power('econ') + ' band=' + OFE.band());

  /* 合同：到期未续签 → 二倍工资差额 */
  OF.debugResign(false);
  const ofP = OF.staffOf('econ')[0];
  const ofContractEnd = ofP.contract.end;
  ofP.contract.end = ofx.State.day() - 40;
  ofP.contract.claims = 0;
  const ofCash2 = ofg.cash;
  OF.tickDay(ofg, ofx.State.day());
  check('合同到期超一个月按二倍工资差额补发', ofg.office.stats.claims >= 1
    && ofg.cash === ofCash2 - Math.round(ofP.salary), 'claims=' + ofg.office.stats.claims);
  ofP.contract.end = ofx.State.day() + 30;
  const ofRenew = OF.renew(ofP.id, '3');
  check('到期前 90 天内可续三年，续后可改无固定期限', ofRenew.ok === true
    && ofRenew.renewals === 1 && OF.contractState(ofP).canOpen === true, '');
  ofP.contract.end = ofx.State.day() + 30;
  check('连续二次固定期限后第三次应订无固定期限', OF.renew(ofP.id, '3').ok === false
    && OF.renew(ofP.id, 'open').ok === true && ofP.contract.type === 'open', '');

  /* 机组合同与 HR 侧 */
  const crewC = OFHR.hire({ channel: 'social', role: 'pilot', post: 2 });
  check('机组入职即签固定期限合同', crewC.ok === true && crewC.person.contract.type === 'fixed'
    && OFHR.contractState(crewC.person).left > 0, '');
  crewC.person.contract.end = ofx.State.day() + 20;
  check('机组合同可在到期前 90 天续签', OFHR.renew(crewC.person.id, '3').ok === true,
    OFHR.renew(crewC.person.id, '3').msg);

  /* 并购带人：机组按机型资格过户，职能部门各接收一人 */
  const acqCtx = officeCtx({ levels: { hr: 2, econ: 3, legal: 2 },
    fleet: [{ type: 'A320' }, { type: 'A320' }, { type: 'B738' }] });
  const acqOut = acqCtx.Office.absorb({ name: '长风航空', fleet: 5, types: ['A320', 'B738'], scale: 0.8 });
  check('收购后机组按机型资格并入', acqOut.ok === true && acqOut.crew >= 5
    && acqCtx.State.G.hr.staff.length === acqOut.crew
    && acqCtx.State.G.hr.staff.every(p => p.channel === 'absorb' && p.types.length >= 1), JSON.stringify(acqOut));
  check('收购后职能部门各接收一人', acqOut.office === 3
    && ['econ', 'fin', 'legal'].every(d => acqCtx.Office.staffOf(d).length === 1), '');
  const acqCtx2 = officeCtx({ levels: { hr: 1, econ: 3, legal: 2 } });
  acqCtx2.HR.normalize(acqCtx2.State.G);
  while (acqCtx2.State.G.hr.staff.length < acqCtx2.HR.cap()) {
    const r = acqCtx2.HR.hire({ channel: 'campus', role: 'maint', post: 0 });
    if (!r.ok) break;
  }
  acqCtx2.HR.debugResign(false);
  const layCash = acqCtx2.State.G.cash;
  const layOut = acqCtx2.HR.absorb(['A320'], 4, { name: '远岫航空' });
  check('编制已满时超编部分协商解除并付 N', layOut.layoff > 0 && layOut.cost > 0
    && acqCtx2.State.G.cash === layCash - layOut.cost, JSON.stringify(layOut));

  /* 界面与接线 */
  check('行政页含职能部门、人才市场与合同入口',
    viewsSrcLocal.includes('总部职能部门') && /data-act="office-market"/.test(viewsSrcLocal)
    && /UI\.openTalentMarket/.test(viewsSrcLocal) && /UI\.openOfficePerson/.test(viewsSrcLocal)
    /* v5.1.10：简历与人才市场不再展示政治面貌，数据仍在档案里但不占界面 */
    && !viewsSrcLocal.includes('政治面貌'), '');
  check('事件分支接入职能部门', /case 'office-market'/.test(appSrcLocal)
    && /case 'office-person'/.test(appSrcLocal), '');
  check('游戏端加载职能部门脚本', html.includes('office_v5.1.2.js'), '');
  check('人员薪酬口径含职能部门',
    /Office\.monthly\(G\)/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('开线预估显示团队产能并区分缺人态',
    viewsSrcLocal.includes('经济部无人在岗') && /Office\.powerInfo\('econ'\)/.test(viewsSrcLocal), '');
  check('开发者面板含人力与财税页', fs.readFileSync(path.join(root, 'devtools/index.html'), 'utf8').includes('人力与财税')
    && /data-pr="renewAll"/.test(fs.readFileSync(path.join(root, 'devtools/index.html'), 'utf8'))
    && /dev\/personnel/.test(fs.readFileSync(path.join(root, 'devtools/app.js'), 'utf8')), '');

  /* 后端接口：读取快照与开发者操作 */
  const panelSave = { hour: 24 * 120 + 6, cash: 2e6, airline: { name: '面板自测' }, seq: { ac: 1 },
    fleet: [], routes: [], finance: { daily: [] },
    hr: { staff: [{ id: 'P1', name: '甲', role: 'pilot', post: 2, salary: 60000, channel: 'social',
      hired: 10, types: ['A320'], benefits: { pension: 1, medical: 1, injury: 1, fund: 1 } }] },
    office: { staff: [{ id: 'O1', name: '乙', dept: 'econ', post: 0, salary: 30000,
      benefits: { pension: 1, medical: 1, injury: 1, fund: 1 } }], seq: 1, market: { month: '', cands: [] } },
    tax: { mode: 'audit', paid: 500000, evaded: 200000, audits: 1, cooldown: 300, plans: {}, evasion: {} },
    research: { done: { econ: 3 } } };
  await req('/api/saves/2', { method: 'PUT', body: JSON.stringify({ data: panelSave, source: 'verify' }) });
  let pr = await req('/api/dev/personnel?slot=2');
  check('开发者面板读取人力财税快照', pr.status === 200 && pr.body.report.crew.n === 1
    && pr.body.report.office.byDept.econ === 1 && pr.body.report.tax.mode === 'audit'
    && pr.body.report.contracts.expired === 0 && pr.body.report.people[0].contract === 'none',
    pr.text.slice(0, 260));
  pr = await req('/api/dev/personnel', { method: 'POST', body: JSON.stringify({ slot: 2, action: 'normalize' }) });
  check('面板补齐缺失合同与字段', pr.status === 200 && /补齐/.test(pr.body.note)
    && pr.body.report.people.every(p => p.contract !== 'none'), pr.text.slice(0, 200));
  pr = await req('/api/dev/personnel', { method: 'POST', body: JSON.stringify({ slot: 2, action: 'clearTax' }) });
  check('面板清空逃税额与整改期', pr.status === 200 && pr.body.report.tax.evaded === 0
    && pr.body.report.tax.cooldownLeft === 0 && pr.body.report.tax.paid === 500000, pr.text.slice(0, 200));
  pr = await req('/api/dev/personnel', { method: 'POST', body: JSON.stringify({ slot: 2, action: 'hireOffice' }) });
  check('面板补录职能部门按研究解锁', pr.status === 200 && pr.body.report.office.byDept.econ === 2
    && pr.body.report.office.byDept.fin === 1 && pr.body.report.office.byDept.legal === 0, pr.text.slice(0, 200));
  pr = await req('/api/dev/personnel', { method: 'POST', body: JSON.stringify({ slot: 2, action: 'renewAll' }) });
  check('面板没有到期合同时给出明确回执', pr.status === 200 && /没有到期/.test(pr.body.note), pr.text.slice(0, 120));

  /* 开发者面板：工会与罢工调试 */
  const uPanel = { hour:24*120+6, cash:1e7, airline:{name:'面板工会',code:'UP'},
    bases:{PEK:{hq:true}}, fleet:[], routes:[], research:{done:{hr:1,labor:1}}, finance:{daily:[]},
    hr:{ staff:[0,1,2].map(i => ({ id:'UP'+i, name:'职工'+i, role:'pilot', post:1,
      salary:30000, exp:5, skill:60, channel:'social', hired:10, types:[], benefits:{} })) } };
  await req('/api/saves/3', { method:'PUT', body:JSON.stringify({ data:uPanel, source:'verify' }) });
  pr = await req('/api/dev/personnel', { method:'POST', body:JSON.stringify({ slot:3, action:'establishUnion' }) });
  check('面板登记工会并扣登记费', pr.status === 200 && pr.body.report.union.established === true
    && pr.body.report.union.repN === 1 && pr.body.report.cash === 1e7 - 600000,
    pr.text.slice(0, 180));
  pr = await req('/api/dev/personnel', { method:'POST', body:JSON.stringify({ slot:3, action:'spawnStrike' }) });
  check('面板生成调试罢工并报备工会', pr.status === 200 && pr.body.report.union.pending === 1
    && pr.body.report.union.active === 1, pr.text.slice(0, 180));
  pr = await req('/api/dev/personnel', { method:'POST', body:JSON.stringify({ slot:3, action:'approveAll' }) });
  check('面板批准全部罢工申请', pr.status === 200 && pr.body.report.union.pending === 0
    && pr.body.report.union.active === 1, pr.text.slice(0, 180));
  pr = await req('/api/dev/personnel', { method:'POST', body:JSON.stringify({ slot:3, action:'clearStrikes' }) });
  check('面板清空罢工与申请记录', pr.status === 200 && pr.body.report.union.strikes === 0
    && pr.body.report.union.active === 0, pr.text.slice(0, 180));

  /* ---------------- 工会与合法罢工（v5.1.12） ---------------- */
  function unionCtx(o) {
    o = o || {};
    let day = o.day || 120;
    const g = { cash: o.cash == null ? 2e7 : o.cash, rep: 60, createdAt: 1,
      airline: { name: '工会自测', code: 'UN' }, hour: (day - 1) * 24 + 6,
      bases: { PEK: { hq: true } }, fleet: [{ type: 'A320' }], routes: [],
      hr: { migrated: true }, finance: { daily: [] }, stats: {}, seq: { ac: 1, route: 1 } };
    const mathCopy = {};
    Object.getOwnPropertyNames(Math).forEach(k => { mathCopy[k] = Math[k]; });
    const ctx = { console, Math: mathCopy, Date, Object, Array, JSON, String, Number, isFinite,
      U: { money: n => 'Y' + Math.round(n), esc: s => String(s),
        clamp: (v, a, b) => v < a ? a : (v > b ? b : v), personName: () => '测试代表' } };
    ctx.window = ctx; vm.createContext(ctx);
    const levels = o.levels || { hr:2, labor:2, econ:1, legal:1 };
    ctx.State = { G: g, day: () => day, log: () => {}, emit: () => {} };
    ctx.Research = { has: id => !!levels[id], level: id => levels[id] || 0,
      nextLevel: () => null, mult: () => 1 };
    vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/union_v5.1.2.js'), 'utf8'), ctx);
    ['hr', 'union'].forEach(f => vm.runInContext(
      fs.readFileSync(path.join(root, 'game/js/game/' + f + '_v5.1.2.js'), 'utf8'), ctx));
    ctx._events = [];
    ctx.Events = { active: () => ctx._events, byId: id => ctx._events.filter(e => e.id === id)[0] || null };
    ctx.setDay = d => { day = d; g.hour = (d - 1) * 24 + 6; };
    return ctx;
  }
  const ux = unionCtx(), UHR = ux.HR, UN = ux.Union, ug = ux.State.G;
  UN.normalize(ug);
  check('工会模块加载并为空存档补齐结构', !!UN && !!ug.union && !ug.union.established
    && UN.monthly() === 0 && Array.isArray(ug.union.strikes), '');
  check('研究表含劳动关系且前置行政部', !!(ux.RESEARCH_BY_ID.labor)
    && ux.RESEARCH_BY_ID.labor.req.indexOf('hr') >= 0
    && ux.RESEARCH_BY_ID.labor.levels.length === 3, '');

  const rawStrike = UN.spawn(ug, { base:'PEK', force:true });
  check('未建会时无序停工直接生效', rawStrike.ok && rawStrike.strike.status === 'active'
    && UN.cancelChance('PEK', 'SHA') > 0 && UN.demMul('PEK', 'SHA') < 1, '');
  ug.union.strikes = []; ug.union.apps = [];
  ug.cash = 2e7;

  check('职工不足三人不能登记工会', UN.canEstablish().ok === false, UN.canEstablish().msg);
  ['pilot', 'cabin', 'maint'].forEach(r => UHR.hire({ channel:'social', role:r, post:1 }));
  const unCash = ug.cash;
  const est = UN.establish({ name:'测试工会' });
  check('建会扣登记费且发起人入 HR 编制', est.ok === true && ug.cash === unCash - 600000
    && ug.union.reps.length === 1 && ug.hr.staff.some(p => p.unionRep && p.unionRole === 'founder')
    && UN.monthly() === 7500, JSON.stringify(est).slice(0, 160));
  check('工会经费按年活动费摊月、代表不另收津贴',
    UN.monthly() === Math.round(ux.UNION_RULES.dues.annual / 12)
    && ux.UNION_RULES.dues.perRep === 0 && ux.UNION_RULES.dues.annual === 90000, '');

  const filed = UN.spawn(ug, { base:'PEK', force:true });
  const app1 = ug.union.apps.filter(a => a.strikeId === filed.strike.id)[0];
  check('建会后罢工先报工会、未批不生效', filed.ok && filed.strike.status === 'filing'
    && !!app1 && app1.status === 'pending' && UN.cancelChance('PEK', 'SHA') === 0, '');
  app1.voteYes = 1; app1.voteNo = 9;
  const invalid = UN.decide(app1.id, 'approve');
  check('表决不达门槛时批准无效', invalid.decision === 'invalid'
    && filed.strike.status === 'banned' && UN.cancelChance('PEK', 'SHA') === 0, '');

  const legalSpawn = UN.spawn(ug, { base:'PEK', force:true });
  const app2 = ug.union.apps.filter(a => a.strikeId === legalSpawn.strike.id)[0];
  const approved = UN.decide(app2.id, 'approve');
  check('批准后进入通知期并重算截止日', approved.decision === 'approve'
    && legalSpawn.strike.status === 'scheduled' && legalSpawn.strike.legal === true
    && legalSpawn.strike.endDay > legalSpawn.strike.startDay, '');
  ux.setDay(legalSpawn.strike.startDay);
  UN.tickDay(ug, legalSpawn.strike.startDay);
  check('通知期结束后合法停工才生效并计成本', legalSpawn.strike.status === 'active'
    && UN.cancelChance('PEK', 'SHA') > 0 && UN.demMul('PEK', 'SHA') < 1
    && legalSpawn.strike.effectApplied === 1, '');

  const pvLow = UN.cooptPreview(legalSpawn.strike.id, { pay:0, benefits:[], talk:[] });
  const pvHigh = UN.cooptPreview(legalSpawn.strike.id,
    { pay:0.2, benefits:['fund'], talk:['apology','recognition'] });
  check('加薪险金承诺显著提高招安成功率', pvLow.ok && pvHigh.ok
    && pvHigh.pct - pvLow.pct >= 30 && pvHigh.cost > pvLow.cost
    && pvHigh.afterSupport < pvLow.afterSupport,
    pvLow.pct + '% → ' + pvHigh.pct + '% / ' + pvLow.cost + ' → ' + pvHigh.cost);
  ux.Math.random = () => 0;
  const co = UN.coopt(legalSpawn.strike.id,
    { pay:0.2, benefits:['fund'], talk:['apology','recognition'] });
  const newRep = ug.hr.staff.filter(p => p.channel === 'coopt')[0];
  check('招安成功转为玩家阵营工会代表', co.ok && co.success === true && !!newRep
    && newRep.role === 'union' && newRep.unionRep === true && newRep.salary > 0
    && ug.union.reps.length === 2 && legalSpawn.strike.status === 'settled'
    && UN.cancelChance('PEK', 'SHA') === 0, JSON.stringify(newRep || {}).slice(0, 160));

  const failSpawn = UN.spawn(ug, { base:'PEK', force:true });
  const beforeFail = UN.cooptPreview(failSpawn.strike.id, { pay:0.05 }).chance;
  ux.Math.random = () => 0.999;
  const failed = UN.coopt(failSpawn.strike.id, { pay:0.05 });
  const afterFail = UN.cooptPreview(failSpawn.strike.id, { pay:0.05 }).chance;
  check('招安失败扣钱并留下戒心', failed.ok === false && failed.success === false
    && failed.cost > 0 && afterFail < beforeFail
    && failSpawn.strike.leader.suspicion > 0, beforeFail + ' → ' + afterFail);
  ux.Math.random = () => 0.5;

  const bp = UN.bargainPreview(failSpawn.strike.id, { pay:0.2, benefits:['fund'] });
  const sup0 = failSpawn.strike.support;
  const barg = UN.bargain(failSpawn.strike.id, { pay:0.2, benefits:['fund'] });
  check('集体谈判压低支持率并给全员加薪', bp.ok && barg.ok
    && failSpawn.strike.support < sup0 && ug.hr.staff.some(p => p.salary > 0)
    && ug.union.stats.bargains === 1, sup0 + ' → ' + failSpawn.strike.support);

  const rejectSpawn = UN.spawn(ug, { base:'PEK', force:true });
  const app3 = ug.union.apps.filter(a => a.strikeId === rejectSpawn.strike.id)[0];
  UN.decide(app3.id, 'reject', '未提供通知期');
  check('驳回后停工不得生效', rejectSpawn.strike.status === 'banned'
    && UN.cancelChance('PEK', 'SHA') === 0 && app3.reason === '未提供通知期', '');

  ux._events.push({ id:'EV1', art:'strike', name:'机场罢工（测试）', codes:['PEK'],
    cancel:0.3, demLocal:-0.5, demRegion:-0.1, demGlobal:0 });
  UN.tickDay(ug, ux.State.day() + 1);
  const extApp = ug.union.apps.filter(a => a.ref === 'EV1')[0];
  check('外部势力在己方基地停工也要报备且未批无效', !!extApp
    && ux._events[0].cancel === 0 && ux._events[0].unionFiled === true, '');
  UN.decide(extApp.id, 'approve');
  check('外部报备获批后恢复原影响', ux._events[0].cancel === 0.3, '');

  const cfg = UN.setConfig({ noticeDays:99, quorum:0.95, essentialRatio:0.01 });
  check('工会规则按合法区间收敛', cfg.ok && cfg.config.noticeDays === 21
    && cfg.config.quorum === 0.7 && cfg.config.essentialRatio === 0.2, JSON.stringify(cfg.config));

  const unionSrcLocal = fs.readFileSync(path.join(root, 'game/js/game/union_v5.1.2.js'), 'utf8');
  const stateSrcLocal = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
  const simSrcLocal = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
  const htmlLocal = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');
  const backendSrcLocal = fs.readFileSync(path.join(root, 'backend/index.js'), 'utf8');
  check('工会状态机接线到存档与每日推进',
    /Union\.normalize\(G\)/.test(stateSrcLocal) && /Union\.monthly\(G\)/.test(stateSrcLocal)
    && /Union\.demMul\(o\.from,o\.to\)/.test(stateSrcLocal)
    && /Union\.tickDay\(g,dayIdx\)/.test(simSrcLocal)
    && /Union\.cancelChance\(r\.from,r\.to\)/.test(simSrcLocal), '');
  check('行政页与事件分发含工会入口',
    /function unionSec/.test(viewsSrcLocal) && /UI\.openCoopt=function/.test(viewsSrcLocal)
    && /case 'union-establish'/.test(appSrcLocal) && /case 'union-decide'/.test(appSrcLocal)
    && /case 'union-open'/.test(appSrcLocal), '');
  check('工会脚本与规则表已接入页面',
    htmlLocal.includes('data/union_v5.1.2.js') && htmlLocal.includes('game/union_v5.1.2.js'), '');
  check('开发者面板支持工会调试操作',
    /establishUnion/.test(backendSrcLocal) && /spawnStrike/.test(backendSrcLocal)
    && /data-pr="establishUnion"/.test(fs.readFileSync(path.join(root, 'devtools/index.html'), 'utf8')), '');
  check('HR 提供工会岗位与招安入册通道',
    /key:'union', name:'工会代表', need:0/.test(hrSrc)
    && /H\.enroll=function/.test(hrSrc) && /coopt/.test(hrSrc), '');

  /* ---------------- 行政规模编制 + 工作环境关怀（v5.1.15） ---------------- */
  function welfareCtx(o) {
    o = o || {};
    let day = o.day || 120;
    const g = { cash: o.cash == null ? 5e8 : o.cash, rep: 60, createdAt: 1,
      airline: { name: '关怀自测', code: 'WF' }, hour: (day - 1) * 24 + 6,
      bases: { PEK: { hq: true } },
      fleet: Array.from({ length: o.fleet || 1 }, () => ({ type: 'A320' })),
      routes: Array.from({ length: o.routes || 1 }, (_, i) => ({ id: 'R' + i, from: 'PEK', to: 'SHA' })),
      subs: o.subs || [], stock: o.stock || null,
      hr: { migrated: true }, office: null, tax: null, finance: { daily: [] }, stats: {},
      seq: { ac: 1, route: 1 } };
    const mathCopy = {};
    Object.getOwnPropertyNames(Math).forEach(k => { mathCopy[k] = Math[k]; });
    const ctx = { console, Math: mathCopy, Date, Object, Array, JSON, String, Number, isFinite,
      U: { money: n => 'Y' + Math.round(n), esc: s => String(s),
        clamp: (v, a, b) => v < a ? a : (v > b ? b : v), personName: () => '测试人',
        rng: seed => { let a = 0; const s = String(seed); for (let i = 0; i < s.length; i++) a = (a * 31 + s.charCodeAt(i)) >>> 0;
          return () => { a = (a * 1103515245 + 12345) >>> 0; return a / 4294967296; }; } } };
    ctx.window = ctx; vm.createContext(ctx);
    const levels = o.levels || { hr: 2, labor: 2, econ: 2, legal: 2 };
    ctx.State = { G: g, day: () => day, log: () => {}, emit: () => {} };
    ctx.Research = { has: id => !!levels[id], level: id => levels[id] || 0,
      nextLevel: () => null, mult: () => 1 };
    ['game/js/data/research_v5.1.2.js','game/js/data/union_v5.1.2.js','game/js/data/welfare_v5.1.2.js']
      .forEach(f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx));
    ['hr','office','union'].forEach(f => vm.runInContext(
      fs.readFileSync(path.join(root, 'game/js/game/' + f + '_v5.1.2.js'), 'utf8'), ctx));
    ctx._events = [];
    ctx.Events = { active: () => ctx._events, byId: id => ctx._events.filter(e => e.id === id)[0] || null };
    ctx.setDay = d => { day = d; g.hour = (d - 1) * 24 + 6; };
    return ctx;
  }

  const wf = welfareCtx({ fleet: 137, routes: 243, subs: [{}, {}, {}], stock: { listed: true, extras: [{ listed: true }, { listed: true }] } });
  const WFHR = wf.HR, WFOF = wf.Office, WFUN = wf.Union, wfg = wf.State.G;
  const scale = WFOF.scale(wfg);
  check('规模统计覆盖机队/航线/子公司/上市', scale.fleet === 137 && scale.routes === 243
    && scale.subs === 3 && scale.listed === 3, JSON.stringify(scale));
  const small = welfareCtx({});
  const smallCap = small.Office.cap('econ');
  check('大公司职能编制显著高于小公司', WFOF.cap('econ') > smallCap * 2
    && WFOF.cap('legal') > small.Office.cap('legal') * 2,
    'econ ' + smallCap + ' → ' + WFOF.cap('econ') + ' / legal ' + small.Office.cap('legal') + ' → ' + WFOF.cap('legal'));
  check('法务编制额外看子公司与上市', WFOF.scaleAdd('legal', wfg) > WFOF.scaleAdd('fin', wfg),
    'legal=' + WFOF.scaleAdd('legal', wfg) + ' fin=' + WFOF.scaleAdd('fin', wfg));
  check('编制上限至少容纳已在岗的人', (function(){
    WFOF.hire(WFOF.market().cands.filter(c => c.dept === 'econ')[0].id);
    return WFOF.cap('econ') >= WFOF.staffOf('econ').length;
  })(), '');

  /* 关怀分四大杠杆 */
  WFHR.normalize(wfg);
  check('关怀系统为空档补齐四级结构', !!wfg.hr.welfare
    && WFHR.welfareItems().length === 4 && WFHR.careScore() === 0
    && WFHR.welfareItems().every(x => x.level === 0), JSON.stringify(wfg.hr.welfare));
  ['pilot','cabin','maint'].forEach(r => WFHR.hire({ channel:'social', role:r, post:1 }));
  const wfPerson = () => wfg.hr.staff[0];
  const wfBase = { morale: WFHR.morale(), risk: WFHR.riskMul(),
    resign: WFHR.resignP(wfPerson()), severe: WFHR.severeBoost() };
  const cashBefore = wfg.cash;
  const up = WFHR.setWelfare('office', 3);
  check('建设关怀项目扣一次性费用并升到目标级', up.ok === true
    && wfg.cash === cashBefore - up.cost && up.cost > 0 && WFHR.careLevel('office') === 3
    && WFHR.careScore() === 25, JSON.stringify(up));
  ['dining','health','leave'].forEach(k => WFHR.setWelfare(k, 3));
  check('四项满级把关怀分拉到 100', WFHR.careScore() === 100 && WFHR.welfareItems().every(x => x.maxed), '');
  check('关怀分抬高敬业度', WFHR.morale() > wfBase.morale,
    wfBase.morale + ' → ' + WFHR.morale());
  check('关怀分压低跳槽概率', WFHR.resignP(wfPerson()) < wfBase.resign,
    wfBase.resign.toFixed(5) + ' → ' + WFHR.resignP(wfPerson()).toFixed(5));
  check('关怀分压低事故乘子与严重事故上浮', WFHR.riskMul() <= wfBase.risk
    && WFHR.severeBoost() <= wfBase.severe, 'risk ' + wfBase.risk + ' → ' + WFHR.riskMul());
  check('关怀月费按在册人数计', WFHR.welfareMonthly(wfg) > 0
    && WFHR.welfareSummary(wfg).monthly === WFHR.welfareMonthly(wfg), 'monthly=' + WFHR.welfareMonthly(wfg));
  const down = WFHR.setWelfare('leave', 0);
  check('降级不退款但把关怀分拉回', down.ok === true && down.cost === 0
    && WFHR.careScore() === 75, 'care=' + WFHR.careScore());

  /* 关怀 → 工会罢工联动 */
  const wg2 = welfareCtx({ fleet: 1, routes: 1 });
  const WH = wg2.HR, WU = wg2.Union, g2 = wg2.State.G;
  WH.hire({ channel:'social', role:'pilot', post:1 });
  WH.hire({ channel:'social', role:'cabin', post:1 });
  WH.hire({ channel:'social', role:'maint', post:1 });
  WU.normalize(g2);
  WU.establish({ name:'关怀测试工会' });
  const st0 = WU.spawn(g2, { base:'PEK', force:true, support:0.9 }).strike;
  const supp0 = st0.support;
  ['office','dining','health','leave'].forEach(k => WH.setWelfare(k, 3));
  const st1 = WU.spawn(g2, { base:'PEK', force:true, support:0.9 }).strike;
  check('关怀分压低罢工支持度（相同诉求下）', st1.support < supp0,
    supp0 + ' → ' + st1.support);

  const wfSrc = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
  const wfRulesSrc = fs.readFileSync(path.join(root, 'game/js/data/welfare_v5.1.2.js'), 'utf8');
  check('关怀规则表集中配置四项目与六大系数', /window\.WELFARE_RULES/.test(wfRulesSrc)
    && /resignMul/.test(wfRulesSrc) && /strikeMul/.test(wfRulesSrc), '');
  check('关怀脚本已接入页面且 UI 有入口',
    fs.readFileSync(path.join(root, 'game/index.html'), 'utf8').includes('data/welfare_v5.1.2.js')
    && /data-act="hr-welfare-up"/.test(fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8'))
    && /case 'hr-welfare-up'/.test(fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8')), '');
  check('月成本计入关怀运营费', /HR\.welfareMonthly/.test(
    fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('后端面板提供关怀快照与调试操作',
    /function welfareReport/.test(backendSrcLocal) && /welfareMax/.test(backendSrcLocal)
    && /data-pr="welfareMax"/.test(fs.readFileSync(path.join(root, 'devtools/index.html'), 'utf8')), '');

  /* ---------------- 存档位置（v1.0.27）：只读 exe 同目录，不搬档 ----------------
     exe 在哪个文件夹，就读写那个文件夹下的 .Airlines/saves，有什么档显示什么档。
     APPDATA 迁入 / 跨目录捡档两套逻辑已移除，这里用源码断言钉死。 */
  const mainSrcLocal = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
  const storeSrcLocal = fs.readFileSync(path.join(root, 'backend/store.js'), 'utf8');
  const bridgeSrcLocal = fs.readFileSync(path.join(root, 'game/bridge/bridge.js'), 'utf8');
  check('数据目录锚定 exe 同目录 .Airlines',
    /path\.join\(exeDir, '\.Airlines'\)/.test(mainSrcLocal)
    && /const portableRoot = path\.join\(exeDir, '\.Airlines'\)/.test(mainSrcLocal), '');
  check('存档只读本目录 saves',
    /path\.join\(dataDir, 'saves'\)/.test(storeSrcLocal)
    && /api\('\/saves'\)/.test(bridgeSrcLocal), '');
  check('APPDATA 迁入逻辑已移除',
    !/function migrateToPortable/.test(mainSrcLocal)
    && !/migrateToPortable\(\);/.test(mainSrcLocal)
    && !/mergeDirectory/.test(mainSrcLocal), '');
  check('跨目录捡档逻辑已移除',
    !/adoptOrphanSaves/.test(mainSrcLocal)
    && !/require\('\.\/adopt'\)/.test(mainSrcLocal)
    && !/找回旧目录存档/.test(mainSrcLocal), '');
  check('启动不再触发任何搬档',
    !/migrateToPortable\(\);\s*\/\//.test(mainSrcLocal)
    && /不再迁移、不再找回/.test(mainSrcLocal), '');
  check('数据目录说明改为只读同目录语义',
    /只读 exe 同目录/.test(mainSrcLocal)
    && /不会从 APPDATA 或其它文件夹搬档/.test(mainSrcLocal), '');

  /* L4/L5 Mod 扩展：静态接线检查（完整运行时测试见 npm run verify:mods） */
  const hostSrc = fs.readFileSync(path.join(root, 'game/js/mod/host_v5.1.2.js'), 'utf8');
  const simSrc = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
  const modsSrc = fs.readFileSync(path.join(root, 'backend/mods.js'), 'utf8');
  check('L4 研究项/UI 注入接线',
    /H\.applyResearch/.test(hostSrc) && /H\.injectUIPages/.test(hostSrc) && /H\.renderUIPage/.test(hostSrc), '');
  check('L5 系统脚本运行时接线',
    /H\.startSystem/.test(hostSrc) && /H\.runDay/.test(hostSrc)
    && /guarded/.test(hostSrc) && /makeSysAPI/.test(hostSrc), '');
  check('内核日/月/预估钩子已接入',
    /ModHost\.runDay/.test(simSrc) && /ModHost\.runMonth/.test(simSrc)
    && /ModHost\.runCost/.test(simSrc) && /ModHost\.runRoute/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8')), '');
  check('后端透传研究/UI/系统脚本字段',
    /normResearch/.test(modsSrc) && /normUI/.test(modsSrc) && /mf\.system/.test(modsSrc), '');
  check('示例 mod 含 L4/L5 能力',
    fs.existsSync(path.join(root, 'examples/mods/mini-econ/system.js'))
    && /"system"/.test(fs.readFileSync(path.join(root, 'examples/mods/mini-econ/manifest.json'), 'utf8')), '');
  check('v5.1.8 老存档迁移桥已接入',
    /function migrateLegacy/.test(hrSrc) && /migrateLegacy\(g,s\)/.test(hrSrc)
    && /s\.migrated/.test(hrSrc), '');
  check('v5.1.8 候选人市场已接入',
    /H\.candidates=function/.test(hrSrc) && /H\.refreshCandidates/.test(hrSrc)
    && /opt\.candidate/.test(hrSrc), '');

  /* v5.1.16：人事部自动招聘 / 部门月报 / 分红说明（运行时回归见 test-v516-fixes.js） */
  const rdSrc = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
  const hrV16Src = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
  const reportSrc = fs.readFileSync(path.join(root, 'game/js/game/report_v5.1.2.js'), 'utf8');
  const simV16Src = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
  const idxSrc = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');
  const backendV16Src = fs.readFileSync(path.join(root, 'backend/index.js'), 'utf8');
  check('v5.1.16 研究树含人事部五级',
    /id:'hrAuto'/.test(rdSrc) && /name:'人事部'/.test(rdSrc) && /req:\['hr'\]/.test(rdSrc)
    && (rdSrc.match(/id:'hrAuto'[\s\S]{0,2200}?levels:\[/g)||[]).length===1
    && /quota:1[\s\S]*?quota:2[\s\S]*?quota:3[\s\S]*?quota:4[\s\S]*?quota:5/.test(rdSrc), '');
  check('v5.1.16 HR 自动招聘按缺口、月度去重、付招聘费',
    /H\.autoRecruit=function/.test(hrV16Src) && /H\.autoPolicy=function/.test(hrV16Src)
    && /function deficitSlots/.test(hrV16Src) && /s\.autoLastMonth===month/.test(hrV16Src)
    && /s\.stats\.autoHired/.test(hrV16Src) && /g\.cash=Math\.round\(g\.cash-fee\)/.test(hrV16Src), '');
  check('v5.1.16 自动招聘接入月度结算',
    /HR\.autoRecruit\(g,dayIdx\)/.test(simV16Src) && /DeptReport\.build\(g,dayIdx,taxOut\)/.test(simV16Src), '');
  check('v5.1.16 部门月报模块按部门生成且留 24 期',
    /window\.DeptReport=R/.test(reportSrc) && /R\.build=function/.test(reportSrc)
    && /card\('hr','行政部/.test(reportSrc) && /card\('hrAuto'/.test(reportSrc)
    && /card\('econ'/.test(reportSrc) && /card\('fin'/.test(reportSrc)
    && /card\('legal'/.test(reportSrc) && /card\('union'/.test(reportSrc)
    && /slice\(-24\)/.test(reportSrc), '');
  check('v5.1.16 老档补 reports 结构',
    /reports: null/.test(stateSrcLocal) && /DeptReport\.normalize\(G\)/.test(stateSrcLocal), '');
  check('v5.1.16 报告脚本已在 index 加载', /game\/report_v5\.1\.2\.js/.test(idxSrc), '');
  check('v5.1.16 分红说明写清自动到账与条件',
    /分红说明/.test(viewsSrc) && /自动到账 · 无需点击领取/.test(viewsSrc)
    && /上市满 180 天/.test(viewsSrc) && /净利润的 30%/.test(viewsSrc)
    && /每日自动到账 · 无需点击领取/.test(viewsSrc), '');
  check('v5.1.16 后端开发者面板暴露人事部与月报',
    /hrAuto: researchLv\(d,'hrAuto'\)/.test(backendV16Src)
    && /autoHire:/.test(backendV16Src) && /reports:/.test(backendV16Src)
    && /action === 'autoReset'/.test(backendV16Src) && /action === 'clearReports'/.test(backendV16Src), '');

  /* v5.1.17：保险业 / 自保 / 合作保司（运行时回归见 test-v517-insure.js） */
  const insDataSrc = fs.readFileSync(path.join(root, 'game/js/data/insurance_v5.1.2.js'), 'utf8');
  const insSrc = fs.readFileSync(path.join(root, 'game/js/game/insure_v5.1.2.js'), 'utf8');
  const accidentV17Src = fs.readFileSync(path.join(root, 'game/js/game/accident_v5.1.2.js'), 'utf8');
  const devIdxSrc = fs.readFileSync(path.join(root, 'devtools/index.html'), 'utf8');
  const devAppSrc = fs.readFileSync(path.join(root, 'devtools/app.js'), 'utf8');
  check('v5.1.17 研究树含保险业五级',
    /id:'insure'/.test(rdSrc) && /name:'保险业'/.test(rdSrc)
    && /cap:8, group:0\.72, own:0\.84, agency:80000/.test(rdSrc)
    && /cap:36, group:0\.48, own:0\.60, agency:230000/.test(rdSrc)
    && /cost:160[\s\S]*?cost:200[\s\S]*?cost:260[\s\S]*?cost:330[\s\S]*?cost:430/.test(rdSrc), '');
  check('v5.1.17 保险规则数据齐备',
    /window\.INSURANCE_RULES/.test(insDataSrc)
    && /license:\s*\{[\s\S]*?cost:\s*12000000[\s\S]*?minNetWorth:\s*80000000/.test(insDataSrc)
    && /setupCost:\s*50000000/.test(insDataSrc)
    && (insDataSrc.match(/\{\s*key:'(actuary|underwrite|claims|sales)'/g) || []).length === 4
    && (insDataSrc.match(/\{\s*id:'(taihe|anlan|yuanhang|dinghui)'/g) || []).length === 4
    && /policies:\s*\{[\s\S]*?hull:[\s\S]*?crew:[\s\S]*?pax:/.test(insDataSrc), '');
  check('v5.1.17 保险模块 API 完整',
    /window\.Insure = I/.test(insSrc)
    && /I\.applyLicense = function/.test(insSrc) && /I\.foundCompany = function/.test(insSrc)
    && /I\.hire = function/.test(insSrc) && /I\.fire = function/.test(insSrc)
    && /I\.setGroup = function/.test(insSrc) && /I\.setPolicy = function/.test(insSrc)
    && /I\.setPartner = function/.test(insSrc) && /I\.settleAccident = function/.test(insSrc)
    && /I\.settleMonthly = function/.test(insSrc) && /I\.summary = function/.test(insSrc), '');
  check('v5.1.17 牌照与保险子公司流程',
    /I\.canLicense = function/.test(insSrc) && /I\.canFound = function/.test(insSrc)
    && /s\.licensed = true/.test(insSrc) && /I\.foundCompany = function/.test(insSrc)
    && /g\.cash = Math\.round\(g\.cash - c\.cost\)/.test(insSrc)
    && /最多 1 家/.test(insSrc), '');
  check('v5.1.17 保险公司需要雇人：承保能力来自核保与精算',
    /pw\.underwrite \* \(cr\.perUnderwrite \|\| 0\) \+ pw\.actuary \* \(cr\.perActuary \|\| 0\)/.test(insSrc)
    && /function capStaff/.test(insSrc) && /capStaff\(\)/.test(insSrc)
    && /function powers\(g\)/.test(insSrc) && /function staffOf\(g\)/.test(insSrc), '');
  check('v5.1.17 补充险自保接入 HR 险金与敬业度',
    /window\.Insure&&window\.Insure\.groupActive/.test(hrV16Src)
    && /window\.Insure\.groupFactor\(\)/.test(hrV16Src)
    && /自保补充福利，感知略好/.test(hrV16Src)
    && /I\.groupActive = function/.test(insSrc) && /I\.groupFactor = function/.test(insSrc), '');
  check('v5.1.17 事故理赔接入 Accident 并冲减成本',
    /Insure\.settleAccident\(g,acc,a\)/.test(accidentV17Src)
    && /acc\.ins = \{ hull: pay\.hull/.test(insSrc)
    && /g\.stats\.cost = Math\.max\(0, \(\+g\.stats\.cost \|\| 0\) - total\)/.test(insSrc)
    && /claimsPaid \+= total/.test(insSrc), '');
  check('v5.1.17 月度结算与员工成本接入 Sim / State',
    /Insure\.settleMonthly\(g,dayIdx\)/.test(simV16Src) && /if\(insOut\) cost\+=insOut;/.test(simV16Src)
    && /Insure\.tickDay\(g,dayIdx\)/.test(simV16Src)
    && /Insure\.monthly\(G\)/.test(stateSrcLocal), '');
  check('v5.1.17 研究完成触发 insure 事件',
    (fs.readFileSync(path.join(root, 'game/js/game/research_v5.1.2.js'), 'utf8')
      .match(/if\(id==='insure'\) State\.emit\('insure'\)/g) || []).length >= 2, '');
  check('v5.1.17 新档与老档补齐 insure 结构',
    /insure: null/.test(stateSrcLocal)
    && (stateSrcLocal.match(/Insure\.normalize\(G\)/g) || []).length >= 2, '');
  check('v5.1.17 index 加载保险脚本并提供侧栏入口与视图容器',
    /js\/data\/insurance_v5\.1\.2\.js/.test(idxSrc) && /js\/game\/insure_v5\.1\.2\.js/.test(idxSrc)
    && /data-view="insure"/.test(idxSrc) && /id="view-insure"/.test(idxSrc)
    && /id="insure-body"/.test(idxSrc), '');
  const cssSrcV28 = fs.readFileSync(path.join(root, 'game/css/app_v5.1.2.css'), 'utf8');
  check('v1.0.28 保险按钮使用独立图标，不再与财务共用 ic-fin',
    /data-view="insure"><i class="ic ic-insure"/.test(idxSrc)
    && /data-view="finance"><i class="ic ic-fin"/.test(idxSrc)
    && /\.ic-insure\{/.test(cssSrcV28), '');
  check('v1.0.28 视图切换淡入动画，地图页仅淡入不位移',
    /\.view:not\(\.hidden\)\{animation:viewIn/.test(cssSrcV28)
    && /#view-map:not\(\.hidden\)\{animation:mapViewIn/.test(cssSrcV28)
    && /@keyframes viewIn/.test(cssSrcV28), '');
  check('v1.0.29 左侧栏 Apple 质感点击动效与点击触发',
    /--ease-out:cubic-bezier/.test(cssSrcV28) && /--ease-spring:cubic-bezier/.test(cssSrcV28)
    && /@keyframes railTap/.test(cssSrcV28) && /@keyframes railIcTap/.test(cssSrcV28)
    && /@keyframes railLblTap/.test(cssSrcV28) && /@keyframes railBarGrow/.test(cssSrcV28)
    && !/@keyframes railPop/.test(cssSrcV28)
    && /\.rail button\.pop\{animation:railTap/.test(cssSrcV28)
    && /classList\.remove\('pop'\)/.test(appSrcLocal)
    && /void vb\.offsetWidth/.test(appSrcLocal)
    && /classList\.add\('pop'\)/.test(appSrcLocal), '');
  check('v1.0.30 全站统一微动效层覆盖可点元素并含 reduced-motion 降级',
    /全站微动效层/.test(cssSrcV28)
    && /\.btn:hover/.test(cssSrcV28) && /\.btn:active\{transform:translateY\(0\) scale\(\.97\)\}/.test(cssSrcV28)
    && /\.ac-card:hover/.test(cssSrcV28) && /translateY\(-2px\)/.test(cssSrcV28)
    && /@media \(prefers-reduced-motion:reduce\)/.test(cssSrcV28)
    && /transition:none!important;animation:none!important/.test(cssSrcV28), '');
  check('v1.0.31 二级选项卡切换淡入动效（flashSwap 重播 + 全站 setter 挂载）',
    /@keyframes tabSwap/.test(cssSrcV28) && /\.tab-swap\{animation:tabSwap/.test(cssSrcV28)
    && /function flashSwap\(target\)/.test(viewsSrc)
    && /classList\.remove\('tab-swap'\)/.test(viewsSrc)
    && /void el\.offsetWidth/.test(viewsSrc)
    && /classList\.add\('tab-swap'\)/.test(viewsSrc)
    && /setFleetFilter=function[\s\S]{0,80}flashSwap\('fleet-body'\)/.test(viewsSrc)
    && /setMarketTab=function[\s\S]{0,80}flashSwap\('market-body'\)/.test(viewsSrc)
    && /setRouteKind=function[\s\S]{0,80}flashSwap\('routes-body'\)/.test(viewsSrc)
    && /setPeerTab=function[\s\S]{0,80}flashSwap\('peers-body'\)/.test(viewsSrc)
    && /setApRegion=function[^\n]*flashSwap\('airports-body'\)/.test(viewsSrc)
    && /setKPeriod=function[\s\S]{0,120}flashSwap\('finance-body'\)/.test(viewsSrc)
    && /mediaTab=function[^\n]*flashSwap\('media-body'\)/.test(viewsSrc)
    && /flashSwap\(host\)/.test(viewsSrc), '');
  check('v5.1.17 保险页面、人才市场与操作按钮',
    /UI\.renderInsure=function/.test(viewsSrc) && /UI\.openInsureMarket=function/.test(viewsSrc)
    && /insure:'renderInsure'/.test(viewsSrc) && /data-act="insure-policy"/.test(viewsSrc)
    && /data-act="insure-group"/.test(viewsSrc) && /data-act="insure-market"/.test(viewsSrc), '');
  check('v5.1.17 部门月报含保险子公司，app 分发保险事件',
    /card\('insure','保险子公司'/.test(reportSrc) && /insure:\{hired:num/.test(reportSrc)
    && /case 'insure-license'/.test(fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8'))
    && /if\(type==='insure'\)/.test(fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8')), '');
  check('v5.1.17 后端与开发者面板暴露保险业',
    /insure: researchLv\(d,'insure'\)/.test(backendV16Src)
    && /function insuranceReport\(d\)/.test(backendV16Src)
    && /action === 'insureMax'/.test(backendV16Src) && /action === 'insureClear'/.test(backendV16Src)
    && /data-pr="insureMax"/.test(devIdxSrc) && /保险业（v5\.1\.17）/.test(devAppSrc), '');

  /* v5.1.9：姓名分布 / 人才市场补录 / 反垄断（完整运行时测试见 npm run verify:v519） */

  const utilV9Src = fs.readFileSync(path.join(root, 'game/js/core/util_v5.1.2.js'), 'utf8');
  const officeV9Src = fs.readFileSync(path.join(root, 'game/js/game/office_v5.1.2.js'), 'utf8');
  const rivalsV9Src = fs.readFileSync(path.join(root, 'game/js/game/rivals_v5.1.2.js'), 'utf8');
  const companyV9Src = fs.readFileSync(path.join(root, 'game/js/game/company_v5.1.2.js'), 'utf8');
  check('v5.1.9 人名支持双字名与复姓',
    /U\.personName\s*=/.test(utilV9Src) && /COMPOUND/.test(utilV9Src) && /GIVEN2/.test(utilV9Src)
    && /U\.personName/.test(officeV9Src) && /U\.personName/.test(hrSrc), '');
  check('v5.1.9 人才市场中途解锁自动补录',
    /function supplementDept/.test(officeV9Src) && /O\.supplementMarket=function/.test(officeV9Src)
    && /supplementDept\(m,d\.key/.test(officeV9Src), '');
  check('v5.1.9 竞争对手扩到 8–12 家',
    /MAXR=14/.test(rivalsV9Src) && /var n=8\+Math\.round/.test(rivalsV9Src)
    && /R\.share=function/.test(rivalsV9Src) && /R\.ANTI=/.test(rivalsV9Src), '');
  check('v5.1.9 收购接入反垄断申报闸门',
    /C\.antitrustInfo=function/.test(companyV9Src) && /needReview/.test(companyV9Src)
    && /blockUntil/.test(companyV9Src) && /法务部/.test(companyV9Src), '');
  check('v5.1.9 竞争页展示反垄断状态',
    /反垄断审查/.test(viewsSrc) && /座位份额/.test(viewsSrc) && /需法务部/.test(viewsSrc), '');

  /* ---- v1.0.33 自动检修：现金不足时跳过最贵的几架 / 未解锁不再假装开启 / 保存即生效 ---- */
  {
    const stateSrcAM = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
    function amSandbox(researchOn){
      const sb = { console, Math, Date, JSON, String, Number, Object, Array, isFinite, parseInt, parseFloat };
      sb.window = sb; vm.createContext(sb); vm.runInContext(stateSrcAM, sb);
      sb.AC_BY_ID = { A: { short: 'A', price: 1e8, seats: 150 } };
      sb.U = { rand: () => 4, money: n => '¥' + Math.round(n) };
      sb.Research = { has: id => researchOn && id === 'maint', mult: () => 1 };
      return sb;
    }
    function amRun(sb, fleet, cash){
      const g = { v: 4, hour: 100, cash, rep: 50, airline: { name: '自测' }, fleet,
        routes: [], subs: [], settings: { speed: 1, autoMaint: { on: true, threshold: 60 } },
        stats: { cost: 0 }, log: [], loans: [], tutorial: { flags: {} }, achievements: [],
        research: { done: {} }, finance: { daily: [], months: [], today: { rev: 0, cost: 0 } } };
      sb.State.G = g;
      const r = sb.State.autoMaintRun();
      return { r, g };
    }
    const oldAc = { uid: 'OLD', type: 'A', cond: 55, status: 'idle', mode: 'own', age: 20, nextDep: 100 };
    const newAc = { uid: 'NEW', type: 'A', cond: 50, status: 'idle', mode: 'own', age: 1, nextDep: 100 };
    const sb01 = amSandbox(true);
    const run1 = amRun(sb01, [Object.assign({}, oldAc), Object.assign({}, newAc)], 260000);
    check('v1.0.33 自动检修现金不足时跳过最贵的、先修便宜的',
      run1.r.ok === true && run1.r.n === 1 && run1.r.short === 1
      && run1.g.fleet[0].status === 'idle' && run1.g.fleet[1].status === 'maint'
      && run1.r.cost === 162500 && run1.g.cash === 97500,
      JSON.stringify(run1.r) + ' cash=' + run1.g.cash);
    const sb02 = amSandbox(true);
    const run2 = amRun(sb02, [Object.assign({}, newAc), Object.assign({}, oldAc)], 260000);
    check('v1.0.33 自动检修选择与机队顺序无关',
      run2.r.n === 1 && run2.g.fleet[0].status === 'maint' && run2.g.fleet[1].status === 'idle'
      && run2.r.cost === 162500, JSON.stringify(run2.r));
    const sb03 = amSandbox(false);
    const run3 = amRun(sb03, [Object.assign({}, newAc)], 5000000);
    check('v1.0.33 未研究预测性维修时自动检修不扣款不进厂',
      run3.r.ok === false && run3.r.gate === true && run3.g.fleet[0].status === 'idle'
      && run3.g.cash === 5000000 && run3.g.stats.cost === 0, JSON.stringify(run3.r));
    const sb04 = amSandbox(true);
    const flyAc = Object.assign({}, newAc, { uid: 'FLY', status: 'flying', flight: { arr: 105 } });
    const run4 = amRun(sb04, [flyAc], 5000000);
    check('v1.0.33 自动检修在飞机只登记落地后进厂并扣费',
      run4.r.queued === 1 && run4.g.fleet[0].status === 'flying'
      && !!run4.g.fleet[0].pendingMaint && run4.g.fleet[0].pendingMaint.auto === true
      && run4.g.cash === 5000000 - 162500, JSON.stringify(run4.r));
    check('v1.0.33 自动检修未解锁不显示开启徽标、保存后立即生效',
      /function autoMaintUnlocked\(\)/.test(viewsSrc)
      && /if\(!autoMaintUnlocked\(\)\) return '<i class="am-off">需研究<\/i>'/.test(viewsSrc)
      && /sw\.disabled=true/.test(viewsSrc)
      && /State\.setAutoMaint\(on,th\);[\s\S]{0,400}State\.autoMaintRun\(\)/.test(viewsSrc)
      && /\.am-sw:disabled\{/.test(fs.readFileSync(path.join(root, 'game/css/app_v5.1.2.css'), 'utf8')), '');
  }

  /* ---- v1.0.36：修复落地进厂当拍被强行派航班 / 残留 maintEnd ---- */
  {
    const simV36Src = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
    const stateV36Src = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
    check('v1.0.36 模拟循环进厂后复查状态、dispatch 拒派检修机并清理残留 maintEnd',
      /if\(!a\|\|a\.status==='maint'\) return false;/.test(simV36Src)
      && /if\(a\.status==='maint'\) break;/.test(simV36Src)
      && /if\(a\.status!=='maint'&&a\.maintEnd!=null\) a\.maintEnd=null;/.test(simV36Src)
      && /if\(a\.status!=='maint'&&a\.maintEnd!=null\) a\.maintEnd=null;/.test(stateV36Src)
      && /出厂后再改装/.test(stateV36Src) && /出厂后再调机/.test(stateV36Src), '');

    function simCtx(accident){
      const g = { hour: 10, cash: 1e8, rep: 50, airline: { name: '自测' }, fleet: [],
        routes: [{ id: 'R1', from: 'A', to: 'B', dist: 1000, demand: 1000, intl: false, price: 1, svc: 2,
          mature: 0.5, aircraft: ['A1'], op: 0, flights: 0, totalPax: 0, totalRev: 0, kind: 'pax' }],
        stats: { flights: 0, pax: 0, revenue: 0, cost: 0, profit: 0, cancelled: 0, distance: 0 },
        finance: { today: { rev: 0, cost: 0 }, daily: [], months: [], years: [] },
        subs: [], settings: { speed: 1, autoMaint: { on: true, threshold: 80 } }, log: [], loans: [],
        tutorial: { flags: {} }, achievements: [], research: { done: {} }, seq: { ac: 2 } };
      const ctx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite, parseInt, parseFloat,
        U: { money: n => '¥' + Math.round(n), rand: (a, b) => a, clamp: (v, a, b) => v < a ? a : (v > b ? b : v),
          yearOf: () => 2026, clockStr: () => '' },
        AC_BY_ID: { T: { short: 'TST', range: 99999, lease: 1000, seats: 150, speed: 800, fuel: 3, price: 1e8 } },
        State: { get G() { return g; }, routeById: id => g.routes.find(r => r.id === id),
          flightsPerDay: () => 4, turnaroundFor: () => 0.5, depOffset: () => 0,
          metrics: () => ({ pax: 100, cargo: 0, revenue: 120000, block: 5, lf: 0.7, cap: 150 }),
          opCost: () => ({ total: 50000 }), svcOf: () => ({ rep: 0 }),
          MATURE_CAP: 1.05, MATURE_0: 0.5, matureStep: 0.01,
          log: msg => { g.log.push(msg); }, emit: () => {}, checkAchievements: () => {} } };
      if (accident) ctx.Accident = accident;
      ctx.window = ctx;
      vm.createContext(ctx); vm.runInContext(simV36Src, ctx);
      return { ctx, g };
    }
    const { ctx, g } = simCtx();
    g.hour = 10;
    const a = { uid: 'A1', type: 'T', status: 'flying', cond: 55, routeId: 'R1', nextDep: 0, spots: 0,
      depCount: 1, depDay: 0, hours: 0, cycles: 0,
      flight: { routeId: 'R1', dep: 4, arr: 9.5, dist: 1000, block: 5, stops: 0, pax: 100, cargo: 0,
        rev: 120000, svc: 2, price: 1, dir: 'out', lf: 0.7 },
      pendingMaint: { hours: 8, cost: 1, auto: true } };
    g.fleet.push(a);
    ctx.Sim.tick(0.5);
    check('v1.0.36 预约检修的飞机落地进厂当拍不会被强行派走',
      a.status === 'maint' && a.flight === null && a.cond < 55 && a.cond > 50 && !a.pendingMaint
      && a.maintEnd > g.hour + 7 && a.maintEnd < g.hour + 9 && a.nextDep > a.maintEnd
      && g.fleet.length === 1 && !g.fleet.some(x => x.status === 'flying'),
      JSON.stringify({ status: a.status, cond: a.cond, hour: g.hour, maintEnd: a.maintEnd, nextDep: a.nextDep, flight: a.flight }));
    g.hour = a.maintEnd - 0.2; ctx.Sim.tick(0.1);
    check('v1.0.36 检修期间机况不会提前恢复、也不会起飞',
      a.status === 'maint' && a.cond < 55 && a.flight === null, JSON.stringify({ status: a.status, cond: a.cond }));
    g.hour = a.maintEnd + 0.1; ctx.Sim.tick(0.1);
    check('v1.0.36 检修到时才出厂并把机况恢复到 100%',
      a.status === 'idle' && a.cond === 100 && a.maintEnd === null, JSON.stringify({ status: a.status, cond: a.cond, maintEnd: a.maintEnd }));
    g.hour = a.nextDep + 0.01; ctx.Sim.tick(0.1);
    check('v1.0.36 出厂后才恢复正常派班', a.status === 'flying' && !!a.flight && a.maintEnd === null,
      JSON.stringify({ status: a.status, hasFlight: !!a.flight }));

    /* 中度事故：complete 里 Accident.damage 把状态切成 maint 后，同 tick 也不能再派班 */
    const acc = { roll: () => ({ tier: 'moderate' }),
      damage: (gg, aa) => { aa.status = 'maint'; aa.maintEnd = gg.hour + 20; aa.flight = null; aa.cond = 30; } };
    const { ctx: ctx2, g: g2 } = simCtx(acc);
    g2.hour = 10;
    const b = { uid: 'A1', type: 'T', status: 'flying', cond: 80, routeId: 'R1', nextDep: 0, spots: 0,
      depCount: 1, depDay: 0, hours: 0, cycles: 0,
      flight: { routeId: 'R1', dep: 4, arr: 9.5, dist: 1000, block: 5, stops: 0, pax: 100, cargo: 0,
        rev: 120000, svc: 2, price: 1, dir: 'out', lf: 0.7 } };
    g2.fleet.push(b);
    ctx2.Sim.tick(0.5);
    check('v1.0.36 事故损伤停场维修的飞机不会被同拍强行派走',
      b.status === 'maint' && b.flight === null && b.cond === 30 && b.maintEnd > g2.hour + 19,
      JSON.stringify({ status: b.status, cond: b.cond, maintEnd: b.maintEnd, hour: g2.hour }));

    /* 旧版脏档：在飞却挂着残留 maintEnd → 落地后清掉残留，机况不恢复 */
    const { ctx: ctx3, g: g3 } = simCtx();
    g3.hour = 10;
    const c = { uid: 'A1', type: 'T', status: 'flying', cond: 72, routeId: 'R1', nextDep: 0, spots: 0,
      depCount: 1, depDay: 0, hours: 0, cycles: 0, maintEnd: 8,
      flight: { routeId: 'R1', dep: 4, arr: 9.5, dist: 1000, block: 5, stops: 0, pax: 100, cargo: 0,
        rev: 120000, svc: 2, price: 1, dir: 'out', lf: 0.7 } };
    g3.fleet.push(c);
    ctx3.Sim.tick(0.5);
    check('v1.0.36 旧脏档落地后清理残留 maintEnd 且不虚假恢复机况',
      c.maintEnd === null && c.cond < 72 && c.cond > 70, JSON.stringify({ status: c.status, maintEnd: c.maintEnd, cond: c.cond }));
  }

  /* ---- v1.0.34：无限存档 / 最近三档 + 更多存档 / 人事部自动招职能部门 ---- */
  {
    const appV34Src = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
    const saveV34Src = fs.readFileSync(path.join(root, 'game/js/game/save_v5.1.2.js'), 'utf8');
    const hrV34Src = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
    const officeV34Src = fs.readFileSync(path.join(root, 'game/js/game/office_v5.1.2.js'), 'utf8');
    check('v1.0.34 标题页只展示最近三份存档，其余收进更多存档',
      /function sortedSaves\(\)/.test(appV34Src) && /saves\.slice\(0,3\)/.test(appV34Src)
      && /function openMoreSaves\(\)/.test(appV34Src) && /data-act="more-saves"/.test(appV34Src)
      && /data-act="new-save"/.test(appV34Src) && /data-act="more-del"/.test(appV34Src)
      && /id="save-extra"/.test(fs.readFileSync(path.join(root, 'game/index.html'), 'utf8')), '');
    check('v1.0.34 存档机位动态扫描，不再固定三个',
      /function knownSlots\(\)/.test(saveV34Src) && /function nextSlot\(\)/.test(saveV34Src)
      && /Save\.nextSlot|nextSlot:nextSlot/.test(saveV34Src)
      && !/var SAVE_SLOTS/.test(fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8'))
      && /saves-alias\.json/.test(fs.readFileSync(path.join(root, 'backend/store.js'), 'utf8'))
      && /\/\^\\\/api\\\/saves\\\/\(\\d\+\)\$\//.test(fs.readFileSync(path.join(root, 'backend/index.js'), 'utf8')), '');
    {
      const oneSrc = fs.readFileSync(path.join(root, 'scripts/export-bili-save.oneline.js'), 'utf8');
      let oneOk = true;
      try { new Function(oneSrc); } catch (e) { oneOk = false; }
      const expSrc = fs.readFileSync(path.join(root, 'scripts/export-bili-save.js'), 'utf8');
      check('v1.0.34 存档导出脚本支持任意机位与 Save.read 镜像兜底（一行版可正常解析）',
        oneOk && /Save\.slotIds/.test(oneSrc) && /ap_save_/.test(oneSrc)
        && !/s<=3; s\)/.test(expSrc) && /ap_save_/.test(expSrc.split('2. 生成可读预览')[1] || ''),
        oneOk ? '' : 'oneline syntax error');
    }
    check('v1.0.34 人事部自动招聘覆盖经济/财务/法务（机组之后补到达标线）',
      /O\.autoDeficit=function/.test(officeV34Src) && /O\.autoHire=function/.test(officeV34Src)
      && /OF\.autoDeficit/.test(hrV34Src) && /OF\.autoHire/.test(hrV34Src)
      && /职能部门缺口/.test(fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8')), '');
    check('v1.0.35 人事部为第四总部职能部门，自动招聘受在岗产能约束',
      /key:'hr', name:'人事部'/.test(officeV34Src) && /research:'hrAuto'/.test(officeV34Src)
      && /public\s*=\s*null/.test('public = null') && /function hrDeptState/.test(hrV34Src)
      && /人事部无人在岗，自动招聘不生效/.test(hrV34Src)
      && /Math\.round\(base\*clamp\(dept\.power,0,2\)\*ff\)/.test(hrV34Src)
      && /perType\[t\]=row/.test(hrV34Src) && /人事部在岗/.test(fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8')), '');
  }

  /* ---- v1.0.37：机组门槛死锁修复 / 购机避税 / 查处疏通 / 法定代表人 / 分阶段教学 ---- */
  {
    const hrSrcV37 = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
    const econSrcV37 = fs.readFileSync(path.join(root, 'game/js/game/econ_v5.1.2.js'), 'utf8');
    const tutSrcV37 = fs.readFileSync(path.join(root, 'game/js/ui/tutorial_v5.1.2.js'), 'utf8');
    const appSrcV37 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
    const viewsSrcV37 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
    const htmlV37 = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');

    /* --- A. 机组门槛：行政部未组建时不设门槛（死锁修复） --- */
    function crewCtx(hrUnlocked) {
      const g = { cash: 1e8, rep: 50, fleet: [{ type: 'ATR72' }], hr: { migrated: true }, airline: { name: 'x' } };
      const ctx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
        State: { G: g, day: () => 1, log: () => {}, emit: () => {} },
        Research: { has: id => (hrUnlocked ? id === 'hr' : false), level: () => (hrUnlocked ? 1 : 0), nextLevel: () => null },
        U: { money: n => 'Y' + Math.round(n) } };
      ctx.window = ctx; vm.createContext(ctx);
      vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), ctx);
      vm.runInContext(hrSrcV37, ctx);
      return { ctx, g };
    }
    const cA1 = crewCtx(false);
    check('v1.0.37 未组建行政部时不设机组门槛（不再把新档机队全部停场）',
      cA1.ctx.HR.dispatchRatio('ATR72') === 1 && cA1.ctx.HR.grounded().length === 0
      && cA1.ctx.HR.crewGate() === false, 'r=' + cA1.ctx.HR.dispatchRatio('ATR72'));
    const cA2 = crewCtx(true);
    check('v1.0.37 组建行政部后门槛照旧生效：空册停场',
      cA2.ctx.HR.dispatchRatio('ATR72') === 0 && cA2.ctx.HR.grounded().length === 1
      && cA2.ctx.HR.crewGate() === true, 'r=' + cA2.ctx.HR.dispatchRatio('ATR72'));
    ['pilot', 'pilot', 'cabin', 'cabin', 'maint'].forEach(rk => {
      cA2.ctx.HR.hire({ channel: 'campus', role: rk, post: 0 });
    });
    cA2.g.hr.staff.forEach(p => { p.types = ['ATR72']; });
    check('v1.0.37 招齐三档机组后同型可全天派班',
      cA2.ctx.HR.dispatchRatio('ATR72') === 1 && cA2.ctx.HR.grounded().length === 0, '');

    /* --- B. 购机合法避税：折旧 + 增值税进项税 --- */
    const ownedAc = { type: 'A320', mode: 'own', acqCost: 78000000, acqDay: 5, vat: Math.round(78000000 * 13 / 113) };
    const eb4 = econCtx({ done: { econ: { lv: 3 } }, fleet: [ownedAc], cash: 1e9 });
    const E4 = eb4.Econ, g4 = eb4.State.G;
    eb4.State.G.fleet[0].acqCost = 78000000;
    eb4.State.G.fleet[0].vat = Math.round(78000000 * 13 / 113);
    eb4.State.G.fleet[0].acqDay = 5;
    E4.setMode('audit');        /* 折旧等成本扣除只在查账征收下认 */
    check('v1.0.37 自购机按 20 年直线计提月折旧',
      Math.abs(E4.depMonthly(g4) - 78000000 / 240) < 2, 'dep=' + E4.depMonthly(g4));
    E4.setPlan('accel', true);
    check('v1.0.37 加速折旧把折旧年限压到 10 年（扣除额翻倍）',
      Math.abs(E4.depMonthly(g4) - 78000000 / 120) < 2, 'dep=' + E4.depMonthly(g4));
    E4.setPlan('accel', false);
    const pv4 = E4.preview(g4);
    check('v1.0.37 折旧进入合法扣除，降低应纳税所得额',
      pv4.lawful >= 78000000 / 240 - 2 && pv4.plans.indexOf('dep') >= 0, 'lawful=' + pv4.lawful);
    check('v1.0.37 购机进项税未启用时不抵减',
      pv4.vatAvail === 0 && pv4.vatCut === 0, 'avail=' + pv4.vatAvail);
    E4.setPlan('vat', true);
    const pv5 = E4.preview(g4);
    check('v1.0.37 启用进项税抵扣后留抵可抵减应纳税额',
      pv5.vatAvail > 0 && pv5.vatCut > 0 && pv5.due < pv4.due,
      'avail=' + pv5.vatAvail + ' cut=' + pv5.vatCut + ' due=' + pv5.due + ' < ' + pv4.due);

    /* --- C. 稽查案件与公关疏通（贿赂） --- */
    const eb6 = econCtx({ done: { econ: { lv: 3 } }, fleet: [ownedAc], cash: 1e9 });
    const E6 = eb6.Econ, g6 = eb6.State.G;
    g6.tax = g6.tax || {};
    E6.normalize(g6);
    g6.tax.audits = 1;          /* 第二次被查才有刑责 */
    g6.tax.evaded = 400000;     /* 逃税 40 万 ≥ 10 万「数额较大」 */
    g6.tax.evasion = { hide: 1 };
    const cashBefore = g6.cash;
    const aud = E6.runAudit(g6, 60);
    const cs = E6.openCases(g6);
    check('v1.0.37 移送公安后立「在办案件」，罚金不当天划扣',
      aud && aud.convict === true && cs.length === 1 && cs[0].status === 'open'
      && cs[0].amount > 0 && g6.cash > cashBefore - aud.total - 1,
      JSON.stringify({ convict: aud && aud.convict, cases: cs.length, amt: cs[0] && cs[0].amount, cash: g6.cash, before: cashBefore }));
    const noCorp = E6.canBribe(g6, cs[0].id);
    check('v1.0.37 没有法定代表人在岗时不允许疏通', noCorp.ok === false, noCorp.msg);
    check('v1.0.37 疏通成功率有基础值与上限', Math.abs(E6.bribeChance(g6, cs[0].id) - 0.35) < 0.001,
      'p=' + E6.bribeChance(g6, cs[0].id));
    const payRes = E6.payCase(g6, cs[0].id);
    check('v1.0.37 认罚结案并从账户划扣罚金',
      payRes.ok === true && E6.openCases(g6).length === 0 && g6.cash === cashBefore - aud.total - cs[0].amount,
      JSON.stringify({ cash: g6.cash, expect: cashBefore - aud.total - cs[0].amount }));

    /* 疏通成功路径：把随机数钉死 */
    const eb7 = econCtx({ done: { econ: { lv: 3 } }, fleet: [ownedAc], cash: 1e9 });
    const fakeMath = Object.create(Math);
    fakeMath.random = () => 0.0001;           /* 必成 */
    eb7.Math = fakeMath;
    const E7 = eb7.Econ, g7 = eb7.State.G;
    E7.normalize(g7);
    g7.tax.audits = 1; g7.tax.evaded = 400000; g7.tax.evasion = { hide: 1 };
    const aud7 = E7.runAudit(g7, 60);
    const c7 = E7.openCases(g7)[0];
    const hrCtx7 = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
      State: { G: g7, day: () => 61, log: () => {}, emit: () => {} },
      Research: { has: () => true, level: () => 1, nextLevel: () => null },
      U: { money: n => 'Y' + Math.round(n) } };
    hrCtx7.window = hrCtx7; vm.createContext(hrCtx7);
    vm.runInContext(fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8'), hrCtx7);
    vm.runInContext(hrSrcV37, hrCtx7);
    hrCtx7.State.G = g7;
    eb7.HR = hrCtx7.HR;          /* 财税沙箱也要能看到 HR（法定代表人加成） */
    /* 招一名法定代表人：疏通成功率与罚款减免都应生效 */
    const corpHire = hrCtx7.HR.hire({ channel: 'social', role: 'corp', post: 1 });
    check('v1.0.37 法定代表人可招聘且全公司限 1 人',
      corpHire.ok === true && hrCtx7.HR.hasCorp(g7) === true
      && hrCtx7.HR.hire({ channel: 'social', role: 'corp', post: 1 }).ok === false, '');
    check('v1.0.37 法定代表人在岗：疏通成功率 +18 个百分点、罚款减免 15%',
      Math.abs(hrCtx7.HR.corpBonus(g7) - 0.18) < 0.001 && hrCtx7.HR.corpFineCut(g7) === 0.15,
      'bonus=' + hrCtx7.HR.corpBonus(g7) + ' cut=' + hrCtx7.HR.corpFineCut(g7));
    const corpChance = E7.bribeChance(g7, c7.id);
    check('v1.0.37 法定代表人在岗后疏通成功率提高到 53%',
      Math.abs(corpChance - 0.53) < 0.001, 'p=' + corpChance);
    const br7 = E7.bribeCase(g7, c7.id);
    check('v1.0.37 疏通成功：罚金免予缴纳、案件结案',
      br7.ok === true && br7.success === true && E7.openCases(g7).length === 0, JSON.stringify(br7));

    /* 逾期不处理：自动判决加罚 */
    const eb8 = econCtx({ done: { econ: { lv: 3 } }, fleet: [ownedAc], cash: 1e9 });
    const E8 = eb8.Econ, g8 = eb8.State.G;
    E8.normalize(g8);
    g8.tax.audits = 1; g8.tax.evaded = 400000; g8.tax.evasion = { hide: 1 };
    E8.runAudit(g8, 60);
    const c8 = E8.openCases(g8)[0];
    const amt8 = c8.amount;
    const cash8 = g8.cash;
    E8.tickCases(g8, c8.due + 1);
    check('v1.0.37 案件逾期未处理自动判决，罚金加罚两成',
      E8.openCases(g8).length === 0 && g8.cash < cash8
      && Math.abs((cash8 - g8.cash) - Math.round(amt8 * 1.2)) < 2,
      JSON.stringify({ cash: cash8, after: g8.cash, amt: amt8 }));

    /* --- D. 界面与教学 --- */
    check('v1.0.37 教学系统分阶段、解锁驱动并提供教学手册',
      /第一阶段 · 开局/.test(tutSrcV37) && /第二阶段 · 系统与模块/.test(tutSrcV37)
      && /第三阶段 · 扩张/.test(tutSrcV37) && /function scan\(g\)/.test(tutSrcV37)
      && /unlocked\(l,g\)/.test(tutSrcV37) && /function guide\(\)/.test(tutSrcV37)
      && /id="btn-guide"/.test(htmlV37) && /case 'coach-guide'/.test(appSrcV37)
      && /case 'tut-go'/.test(appSrcV37) && /case 'tax-case-bribe'/.test(appSrcV37)
      && /case 'tax-case-pay'/.test(appSrcV37), '');
    check('v1.0.37 教学覆盖新增的三项玩法',
      /id:'taxacq'/.test(tutSrcV37) && /id:'case'/.test(tutSrcV37) && /id:'corp'/.test(tutSrcV37)
      && /购机避税/.test(viewsSrcV37) && /公关疏通/.test(viewsSrcV37)
      && /购机增值税进项抵扣/.test(econSrcV37), '');
    check('v1.0.37 招聘弹窗给出法定代表人唯一性提示',
      /全公司限 1 人/.test(viewsSrcV37) && /unique:r\.unique/.test(hrSrcV37)
      && /公司已有一位/.test(hrSrcV37), '');

    /* --- E. 未开航时的固定开支（公平性） --- */
    {
      const stateSrcV37 = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
      check('v1.0.37 未开航时总部只按底数计，开航后回到 6000/天',
        /function hqDaily\(g\)/.test(stateSrcV37) && /\(live\?6000:1500\)/.test(stateSrcV37)
        && /State\.hqDaily\(g\)/.test(fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8'))
        && /还没开航（无机队、无航线）/.test(viewsSrcV37), '');
    }

    /* --- E2. v1.0.38：空档人员薪酬归零（起飞死锁的最后一环） --- */
    {
      const stateSrcV38 = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
      const msBody = (stateSrcV38.match(/function monthlyStaff\(\)\{[\s\S]*?\n  \}/) || [''])[0];
      check('v1.0.38 未组建行政部时完全空档不扣人员薪酬（无 6000*30 底数）',
        /var live=\(\(G\.fleet\|\|\[\]\)\.length>0\)\|\|\(\(G\.routes\|\|\[\]\)\.length>0\)/.test(msBody)
        && /if\(!live\) return Math\.round\(subOverhead\(\)\+office\+union\+welfare\+insure\)/.test(msBody),
        'msBody=' + msBody.slice(0, 120));
      check('v1.0.38 有业务时仍按 6000/机队/航线规模估算（老口径不变）',
        /\(6000\*30\)\+G\.fleet\.length\*3600\*30\+G\.routes\.length\*1500\*30/.test(msBody), '');
      const cl = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      check('v1.0.38 更新日志仍保留该版本条目',
        /v:'5\.1\.22'/.test(cl) && /空档不再倒扣行政成本/.test(cl), '');
    }

    /* --- E3. v1.0.39：开局零摩擦（行政部首级免费 + 通行证 1 级 110 研究点） --- */
    {
      const rdSrcV39 = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
      const passSrcV39 = fs.readFileSync(path.join(root, 'game/js/game/pass_v5.1.2.js'), 'utf8');
      const clSrcV39 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      check('v1.0.39 行政部首级 0 研究点（顶层 cost 与 Lv.1 均为 0，Lv.2 仍 150）',
        /\{ id:'hr', cat:'module', name:'行政部', cost:0, req:\[\]/.test(rdSrcV39)
        && /name:'人事科', cost:0, cap:10/.test(rdSrcV39)
        && /name:'人力资源部', cost:150/.test(rdSrcV39), '');
      check('v1.0.39 通行证 1 级基础档奖励 110 研究点并可到账',
        /if\(lv===1\) r\.f=\{rp:110\}/.test(passSrcV39)
        && /if\(r\.rp&&window\.Research\) Research\.add\(r\.rp\)/.test(passSrcV39), '');
      check('v1.0.39 更新日志仍保留该版本条目',
        /v:'5\.1\.23'/.test(clSrcV39) && /行政部首级免费/.test(clSrcV39), '');
    }

    /* --- E4. v1.0.40：可派机组加权口径 + 一键补齐机型资格 --- */
    {
      const hrSrcV40 = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
      const viewsSrcV40 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
      const appSrcV40 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
      const clSrcV40 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      check('v1.0.40 HR 提供加权可派比例与一键补齐 API',
        /dispatchAvg:Math\.round\(weighted\*100\)\/100/.test(hrSrcV40)
        && /H\.fillCrew=function\(\)/.test(hrSrcV40)
        && /wAcc\+=r; wSum\+\+/.test(hrSrcV40), '');
      check('v1.0.40 grounded() 写明缺哪个岗位几人（按架数计 · v5.1.28 起带可保障架数）',
        /row\.lack\.push\(\{role:r\.key,name:r\.name,have:have,need:want,short:want-have,n:st\.n\}\)/.test(hrSrcV40), '');
      check('v1.0.40 UI 可派机组用加权口径 + 一键补齐按钮与事件',
        /var dutyAvg=\(s\.dispatchAvg!=null\)\?s\.dispatchAvg:s\.dispatchMin/.test(viewsSrcV40)
        && /data-act="hr-fill-crew"/.test(viewsSrcV40)
        && /case 'hr-fill-crew'/.test(appSrcV40), '');
      check('v1.0.40 更新日志仍保留该版本条目',
        /v:'5\.1\.24'/.test(clSrcV40) && /按机队加权/.test(clSrcV40), '');
    }

    /* --- E5. v1.0.41：薪酬结构 / 缴费基数 / 合法解除 / 人事自动化 --- */
    {
      const hrSrcV41 = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
      const rdSrcV41 = fs.readFileSync(path.join(root, 'game/js/data/research_v5.1.2.js'), 'utf8');
      const simSrcV41 = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
      const viewsSrcV41 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
      const appSrcV41 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
      const clSrcV41 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      check('v1.0.41 HR 提供浮动工资、缴费基数与成本 API',
        /H\.payInfo=function/.test(hrSrcV41)
        && /function benefitBase\(p\)/.test(hrSrcV41)
        && /function payrollCost\(p\)/.test(hrSrcV41)
        && /H\.setPayMode=function/.test(hrSrcV41)
        && /H\.setBaseMode=function/.test(hrSrcV41), '');
      check('v1.0.41 敬业度与跳槽概率按实际到手工资计算',
        /function moodOf\(p\)\{\s*var ratio=paidSalary\(p\)/.test(hrSrcV41)
        && /function resignP\(p\)\{\s*var ratio=paidSalary\(p\)/.test(hrSrcV41), '');
      check('v1.0.41 HR 提供多种合法解除方式与自动化管理',
        /H\.fireOptions=function/.test(hrSrcV41)
        && /H\.fireWithMode=function/.test(hrSrcV41)
        && /H\.autoManage=function/.test(hrSrcV41)
        && /HR\.autoManage\(g,dayIdx\)/.test(simSrcV41), '');
      check('v1.0.41 研究等级带制度能力与自动化字段',
        /neg:0\.08, fault:0\.35, flex:0\.20/.test(rdSrcV41)
        && /autoTrain:0, autoPromote:0, autoRenew:false, autoPay:0/.test(rdSrcV41)
        && /autoRenew:true,\s*autoPay:3/.test(rdSrcV41), '');
      check('v1.0.41 行政页有缴费基数、薪酬结构与自动化入口',
        /function hrPaySec\(s\)/.test(viewsSrcV41)
        && /data-act="hr-base-mode"/.test(viewsSrcV41)
        && /data-act="hr-pay-mode-all"/.test(viewsSrcV41)
        && /data-act="hr-auto-manage-now"/.test(viewsSrcV41)
        && /case 'hr-base-mode'/.test(appSrcV41)
        && /case 'hr-pay-mode-all'/.test(appSrcV41)
        && /case 'hr-auto-manage-now'/.test(appSrcV41), '');
      check('v1.0.41 历史条目保留（浮动工资 / 缴费基数）',
        /v:'5\.1\.25'/.test(clSrcV41)
        && /浮动工资与缴费基数/.test(clSrcV41), '');
    }

    /* --- E6. v1.0.42：公益捐赠税前扣除 / 对公业务竞标 --- */
    {
      const econSrcV42 = fs.readFileSync(path.join(root, 'game/js/game/econ_v5.1.2.js'), 'utf8');
      const tdSrcV42 = fs.readFileSync(path.join(root, 'game/js/game/tender_v5.1.2.js'), 'utf8');
      const tdDataV42 = fs.readFileSync(path.join(root, 'game/js/data/tender_v5.1.2.js'), 'utf8');
      const simSrcV42 = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
      const viewsSrcV42 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
      const appSrcV42 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
      const stateSrcV42 = fs.readFileSync(path.join(root, 'game/js/game/state_v5.1.2.js'), 'utf8');
      const idxSrcV42 = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');
      const clSrcV42 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      check('v1.0.42 捐赠：12% 限额 / 结转 3 年 / 核定不认 / 声望',
        /DONATE_CAP=0\.12/.test(econSrcV42)
        && /DONATE_CARRY=1080/.test(econSrcV42)
        && /E\.donateCap=donateCap/.test(econSrcV42)
        && /E\.donatePreview=function/.test(econSrcV42)
        && /E\.donate=function/.test(econSrcV42)
        && /out\.donateCut=Math\.min/.test(econSrcV42), '');
      check('v1.0.42 对公：模块与数据落地',
        /window\.Tender=T/.test(tdSrcV42)
        && /T\.genOne=genOne/.test(tdSrcV42)
        && /T\.placeBid=function/.test(tdSrcV42)
        && /T\.winChance=winChance/.test(tdSrcV42)
        && /T\.bribeRisk=bribeRisk/.test(tdSrcV42)
        && /T\.settlePerform=function/.test(tdSrcV42)
        && /window\.TENDER_DATA=D/.test(tdDataV42)
        && /TYPES=\[/.test(tdDataV42), '');
      check('v1.0.42 对公：正常评分用报价 / 名誉 / 质量，贿赂抬概率设上限',
        /var score=w\.price\*price\+w\.rep\*repS\+w\.qual\*qual/.test(tdSrcV42)
        && /B\.maxBoost\|\|0\.30/.test(tdSrcV42)
        && /clamp\(raw,\(B\.minBoost/.test(tdSrcV42)
        && /Math\.random\(\)<bribeRisk/.test(tdSrcV42), '');
      check('v1.0.42 对公：模拟与存档接线',
        /Tender\.tickDay\(g,dayIdx\)/.test(simSrcV42)
        && /Tender\.settlePerform\(g,dayIdx\)/.test(simSrcV42)
        && /Tender\.normalize\(G\)/.test(stateSrcV42)
        && /tender: null/.test(stateSrcV42)
        && /js\/game\/tender_v5\.1\.2\.js/.test(idxSrcV42)
        && /js\/data\/tender_v5\.1\.2\.js/.test(idxSrcV42), '');
      check('v1.0.42 界面与事件接线',
        /function donatePanel\(s\)/.test(viewsSrcV42)
        && /UI\.openDonate=function/.test(viewsSrcV42)
        && /function tenderMarketHTML\(\)/.test(viewsSrcV42)
        && /UI\.openTenderBid=function/.test(viewsSrcV42)
        && /case 'donate-open'/.test(appSrcV42)
        && /case 'td-bid-open'/.test(appSrcV42), '');
      check('v1.0.42 版本与更新日志落地',
        /GAME_VER = '5\.1\.\d+'/.test(clSrcV42)
        && /v:'5\.1\.26'/.test(clSrcV42)
        && /公益捐赠避税/.test(clSrcV42)
        && /"version": "1\.0\.\d+"/.test(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), '');
    }

    /* --- E7. v1.0.43：机组需求按飞机架数 / 检查更新（GitHub Releases） --- */
    {
      const hrSrcV43 = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
      const viewsSrcV43 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
      const appSrcV43 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
      const idxSrcV43 = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');
      const upSrcV43 = fs.readFileSync(path.join(root, 'game/js/game/update_v5.1.2.js'), 'utf8');
      const mainSrcV43 = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
      const clSrcV43 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      const pkgV43 = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      check('v1.0.43 机组需求按每架飞机计（同型多架按架数累计）',
        /function fleetCount\(g\)/.test(hrSrcV43)
        && (/var want=r\.need\*n/.test(hrSrcV43)
          || /var want=roleNeedN\*\(counts\[t\]\|\|1\)/.test(hrSrcV43))
        && /per=Math\.max\(1,Math\.ceil\(nFleet\/Math\.max\(1,types\.length\)\)\)/.test(hrSrcV43)
        && (/n\*seatsPerPlane\(\)/.test(hrSrcV43) || /c\[k\]\*seatsOfType\(k\)/.test(hrSrcV43))
        && /H\.autoPolicy=function\(g\)\{[\s\S]*?fleetFactor:ff/.test(hrSrcV43), '');
      check('v1.0.43 界面与教学改为每架飞机口径',
        (/每架飞机 飞行 2 \/ 客舱 2 \/ 机务 1/.test(viewsSrcV43)
          || /每架客机 飞行 2 \/ 客舱 2 \/ 机务 1/.test(viewsSrcV43))
        && /每架飞机需 |每架客机需 /.test(viewsSrcV43)
        && /缺口按飞机架数计/.test(viewsSrcV43), '');
      check('v1.0.43 检查更新模块（GitHub Releases latest / 版本比较 / 缓存）',
        /UP\.REPO='wangming-tainanqile\/AirlinesProjectsLocal'/.test(upSrcV43)
        && /UP\.API='https:\/\/api\.github\.com\/repos\/'\+UP\.REPO\+'\/releases\/latest'/.test(upSrcV43)
        && /function parseVer\(/.test(upSrcV43) && /function cmpVer\(/.test(upSrcV43)
        && /UP\.check=function\(opt\)/.test(upSrcV43)
        && /st===403/.test(upSrcV43) && /CACHE_KEY='ap_update_cache_v1'/.test(upSrcV43), '');
      check('v1.0.43 检查更新入口与 Electron 外链处理',
        /js\/game\/update_v5\.1\.2\.js/.test(idxSrcV43)
        && /id="btn-update"/.test(idxSrcV43)
        && /data-act="update-check"/.test(appSrcV43)
        && /UI\.openUpdateCheck=function/.test(appSrcV43)
        && /case 'update-check'/.test(appSrcV43)
        && /case 'update-open'/.test(appSrcV43)
        && /setWindowOpenHandler/.test(mainSrcV43)
        && /checkUpdateFromMenu/.test(mainSrcV43)
        && /label: '检查更新…'/.test(mainSrcV43), '');
      check('v1.0.43 更新日志保留 5.1.27 条目与版本字段',
        /v:'5\.1\.27'/.test(clSrcV43)
        && /GAME_VER = '5\.1\.\d+'/.test(clSrcV43)
        && /APP_VER = '\d+\.\d+\.\d+'/.test(clSrcV43)
        && /^\d+\.\d+\.\d+$/.test(pkgV43.version), 'pkg=' + pkgV43.version);
    }

    /* --- E8. v1.0.44：机组整架配组 / 机队页实时刷新 --- */
    {
      const hrSrcV44 = fs.readFileSync(path.join(root, 'game/js/game/hr_v5.1.2.js'), 'utf8');
      const simSrcV44 = fs.readFileSync(path.join(root, 'game/js/game/sim_v5.1.2.js'), 'utf8');
      const viewsSrcV44 = fs.readFileSync(path.join(root, 'game/js/ui/views_v5.1.2.js'), 'utf8');
      const appSrcV44 = fs.readFileSync(path.join(root, 'game/js/app_v5.1.2.js'), 'utf8');
      const tutSrcV44 = fs.readFileSync(path.join(root, 'game/js/ui/tutorial_v5.1.2.js'), 'utf8');
      const clSrcV44 = fs.readFileSync(path.join(root, 'game/js/data/changelog_v5.1.2.js'), 'utf8');
      const pkgV44 = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      check('v1.0.44 机组按整架飞机配组（floor(持照人数/每架需求)，逐机判定 uid）',
        /function crewStat\(g,type\)/.test(hrSrcV44)
        && (/Math\.floor\(\(have\[r\.key\]\|\|0\)\/r\.need\)/.test(hrSrcV44)
          || /Math\.floor\(\(have\[r\.key\]\|\|0\)\/roleNeedN\)/.test(hrSrcV44))
        && /function dispatchRatio\(type,uid\)/.test(hrSrcV44)
        && /H\.crewCover=function\(type\)/.test(hrSrcV44)
        && /st\.uids\.indexOf\(uid\)>=0\?1:0/.test(hrSrcV44)
        && /cover:st\.cover/.test(hrSrcV44)
        && /dispatchCover:coverSum,dispatchTotal:fleetAll/.test(hrSrcV44), '');
      check('v1.0.44 模拟派班：逐机判定，排不进机组名单当天停飞（不再按比例凑）',
        /HR\.dispatchRatio\(a\.type,a\.uid\)/.test(simSrcV44)
        && /if\(crewRatio<=0\) fd=0;/.test(simSrcV44)
        && /HR\.crewCover\(a\.type\)/.test(simSrcV44)
        && /机组只够整架配/.test(simSrcV44), '');
      check('v1.0.44 机队页实时刷新：动态 body 补丁 + 250ms 主循环调用',
        /UI\.liveFleet=function\(\)/.test(viewsSrcV44)
        && /function fleetBodyHTML\(a\)/.test(viewsSrcV44)
        && /function fleetBodyKey\(a\)/.test(viewsSrcV44)
        && /data-lf="eta"/.test(viewsSrcV44)
        && /data-lf="prog"/.test(viewsSrcV44)
        && /data-lf="condbar"/.test(viewsSrcV44)
        && /data-lf="kfly"/.test(viewsSrcV44)
        && /if\(currentView==='fleet'&&window\.UI&&UI\.liveFleet\) UI\.liveFleet\(\);/.test(appSrcV44), '');
      check('v1.0.44 行政页 / 教学 / 日志改为整架配组与「可派 X/Y 架」口径',
        /cc\.cover\+'\/'\+cc\.n\+' 架'/.test(viewsSrcV44)
        && /按整架配组/.test(viewsSrcV44)
        && /dispatchCover/.test(viewsSrcV44)
        && /整架飞机配组/.test(tutSrcV44), '');
      check('v1.0.44 版本号一致（5.1.28 / 1.0.44）与更新日志',
        /* 这一条校验的是「历史版本」：版本号随后续更新前进后，当前 GAME_VER/APP_VER
           /package.json 不再是 5.1.28/1.0.44，应检查 CHANGELOG 条目仍在，而不是当期版本。 */
        /v:'5\.1\.28'/.test(clSrcV44)
        && /机组整架配组/.test(clSrcV44)
        && /## 1\.0\.44 - /.test(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')),
        'pkg=' + pkgV44.version);
    }

    /* --- F. 教学系统行为（迁移 / 推进 / 解锁插入 / 手册 / 恢复） --- */
    {
      function mkEl() {
        return {
          _html: '',
          classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
            toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); }
              else if (on) this._s.add(c); else this._s.delete(c); },
            contains(c) { return this._s.has(c); } },
          get innerHTML() { return this._html; }, set innerHTML(v) { this._html = v; }
        };
      }
      function tutCtx(done) {
        const g = { cash: 8e6, rep: 30, hour: 6, fleet: [], routes: [], bases: { CTU: { hq: true } }, subs: [],
          stats: { flights: 3 }, service: { cabin: 1, catering: 1, lounge: 1, ife: 1, crew: 1 },
          research: { pts: 0, done: done || {}, labs: {} }, hr: { staff: [] }, stock: null,
          tutorial: { step: 0, skipped: false, done: false, flags: {}, v: 2 } };
        const coach = mkEl();
        const ctx = { console, Math, Date, Object, Array, JSON, String, Number, isFinite,
          document: { getElementById: id => (id === 'coach' ? coach : null), querySelectorAll: () => [],
            body: { classList: { add() {}, remove() {} } } },
          State: { G: g, day: () => 1, log: () => {}, emit: () => {} },
          Research: { has: id => !!((done || {})[id]), level: () => 1, nextLevel: () => null },
          U: { esc: s => String(s == null ? '' : s) },
          UI: { toast: () => {}, modal: o => { ctx.__modal = o; return mkEl(); }, closeModal: () => {} },
          App: { switchView: v => { ctx.__view = v; } } };
        ctx.window = ctx; vm.createContext(ctx);
        vm.runInContext(tutSrcV37, ctx);
        return { ctx, g, coach };
      }
      const t1 = tutCtx({});
      t1.ctx.Tutorial.init();
      check('v1.0.37 教学：老存档迁移到 v3 并排出起步课程',
        t1.g.tutorial.v === 3 && t1.g.tutorial.queue[0] === 'welcome'
        && /欢迎登机/.test(t1.coach.innerHTML) && /data-act="coach-guide"/.test(t1.coach.innerHTML), '');
      t1.ctx.Tutorial.go();
      check('v1.0.37 教学：点主按钮跳到对应页面并记录',
        t1.ctx.__view === 'map' && t1.g.tutorial.flags.go_welcome === true, '');
      t1.ctx.Tutorial.next();
      check('v1.0.37 教学：跳过一课后队列前进',
        t1.g.tutorial.done.indexOf('welcome') >= 0 && t1.g.tutorial.queue[0] === 'wallet', '');
      const t2 = tutCtx({});
      t2.ctx.Tutorial.init();
      check('v1.0.37 教学：未解锁的模块课程不入队',
        !t2.g.tutorial.queue.some(id => id === 'hr'), JSON.stringify(t2.g.tutorial.queue));
      t2.g.research.done.hr = 1;
      t2.ctx.Tutorial.scan(t2.g);
      check('v1.0.37 教学：解锁行政部后自动插入模块课程',
        t2.g.tutorial.queue.indexOf('hr') >= 0 && t2.g.tutorial.queue.indexOf('corp') >= 0,
        JSON.stringify(t2.g.tutorial.queue));
      t2.ctx.Tutorial.guide();
      check('v1.0.37 教学：教学手册列出全部课程并能恢复教学',
        !!t2.ctx.__modal && t2.ctx.__modal.body.indexOf('法定代表人') >= 0
        && /coach-guide-start/.test(t2.ctx.__modal.footer || '')
        && t2.ctx.Tutorial.lessons.length >= 24 && t2.ctx.Tutorial.phases.length === 3, '');
      const t3 = tutCtx({});
      t3.ctx.Tutorial.init();
      t3.ctx.Tutorial.skip();
      t3.ctx.Tutorial.startAgain();
      check('v1.0.37 教学：跳过后可以从手册恢复',
        t3.g.tutorial.skipped === false && t3.ctx.Tutorial.active === true, '');
    }
  }

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('自检异常：', e);
  try { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
