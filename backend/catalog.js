'use strict';

/**
 * 机型目录（catalog）读写。
 *
 * 首次启动时直接从原游戏脚本 game/js/data/aircraft_v5.1.2.js 中提取
 * window.AIRCRAFT / window.AC_ART / window.CAT_NAME，生成 data/catalog.json。
 * 之后所有增删配置都只改 catalog.json —— 原版脚本永远保持不动，
 * 游戏端由 bridge 在运行时覆盖全局变量，不污染玩家存档之外的任何东西。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

/** 从原版 JS 中安全提取全局数据（只给 sandbox 一个 window，不接触真实环境） */
function extractBase(gameDir) {
  const file = path.join(gameDir, 'js', 'data', 'aircraft_v5.1.2.js');
  const code = fs.readFileSync(file, 'utf8');
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: file });
  const w = sandbox.window;
  return {
    aircraft: clone(w.AIRCRAFT || []),
    art: clone(w.AC_ART || {}),
    catName: clone(w.CAT_NAME || {}),
    tierRep: clone(w.TIER_REP || [0, 12, 32, 58]),
    tierName: clone(w.TIER_NAME || ['创业期', '成长期', '扩张期', '全球网络'])
  };
}

/** 新增机型时的最小字段集合，缺失字段用原版同 category 的机型做参考填充 */
const FIELD_DEFAULTS = {
  name: '', short: '', mfr: '自制', cat: 'narrow', seats: 150, range: 4000,
  speed: 830, fuel: 3, price: 80000000, lease: 400000, upkeep: 150000,
  runway: 2400, year: 2026, tier: 0, len: 34, dia: 3.2, fin: 10, eng: 2,
  mount: 'wing', payload: 0, note: '本地开发者面板新增的机型。'
};

function normalizeAircraft(input) {
  const a = clone(input || {});
  if (!a.id || typeof a.id !== 'string') throw new Error('id 必须是非空字符串');
  /* 保留 id 原本的大小写：原版机型是 A320ceo / B73G 这种混合写法，
     存档里的 fleet[].type 也用同一写法。之前统一转大写，
     导致 catalog 里是 A320CEO、存档里是 A320ceo，两边永远对不上。 */
  a.id = String(a.id).trim().replace(/[^A-Za-z0-9_-]/g, '');
  if (!a.id) throw new Error('id 只能包含字母、数字、下划线和连字符');
  const out = {};
  Object.keys(FIELD_DEFAULTS).forEach(k => { out[k] = FIELD_DEFAULTS[k]; });
  Object.keys(a).forEach(k => { out[k] = a[k]; });
  if (!out.short) out.short = out.id;
  if (!out.name) out.name = out.id;
  out.label = out.short;
  out.payload = Number(out.payload) || 0;
  ['seats', 'range', 'speed', 'fuel', 'price', 'lease', 'upkeep', 'runway', 'year',
    'tier', 'len', 'dia', 'fin', 'eng'].forEach(k => {
    const n = Number(out[k]);
    out[k] = Number.isFinite(n) ? n : FIELD_DEFAULTS[k];
  });
  out.tier = Math.max(0, Math.min(3, Math.round(out.tier)));
  out.id = out.id;
  return out;
}

module.exports = { extractBase, normalizeAircraft, clone };
