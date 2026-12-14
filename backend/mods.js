'use strict';

/**
 * mods 加载器：扫描 <dataDir>/mods/<id>/manifest.json，把机型 / 造型参数 /
 * 分类名合并进机型目录的「运行时视图」。
 *
 * 目录约定
 *   data/mods/<mod-id>/
 *     manifest.json        必需
 *     aircraft.json        可选（manifest.aircraft 指向它时可改名）
 *     preview.png          可选（面板/README 用，不影响游戏）
 *     ...
 *
 * 设计边界（重要，不是随便写的）
 *   1. mod 只承载「数据 + 造型参数 + 文案」，**不执行任何 JS**。
 *      一旦允许 mod 跑代码，存档格式和跨版本兼容就彻底没法保证。
 *   2. mod 机型不写进 catalog.json，只在 getCatalog() 合并时出现。
 *      删掉 mod 目录后，存档里已有的飞机会变成「未知机型」而不是读到半截数据，
 *      面板里能一眼看见，也不会污染玩家存档。
 *   3. 同名机型：mod 覆盖 catalog.json（否则 mod 无法随版本更新自己的机型）；
 *      多个 mod 之间按目录名排序，先者生效，后者记进 conflicts。
 */

const fs = require('fs');
const path = require('path');
const { normalizeAircraft, clone } = require('./catalog');

const MANIFEST = 'manifest.json';
const MAX_MODS = 64;
const MAX_AIRCRAFT_PER_MOD = 200;
const MAX_FACILITIES_PER_MOD = 48;
const MAX_RESEARCH_PER_MOD = 24;
const MAX_UI_PER_MOD = 16;

/* 效果字段（ABI）：mod 只能通过这些已定义的名义改游戏数值。
   每一项都是「加在什么维度上」，而不是「能改什么变量」——
   这样内核永远只读这几个数，mod 也永远改不到存档结构本身。 */
const EFFECT_KEYS = {
  dem: { min: -0.9, max: 3 },        // 需求乘数增量（0.06 = +6% 客流）
  q: { min: -0.3, max: 0.3 },        // 上座率吸引力（绝对值加分）
  fare: { min: -0.5, max: 1 },       // 票价乘数增量
  costMul: { min: -0.5, max: 1 },    // 每班成本乘数增量
  fixedCost: { min: 0, max: 5e8 },   // 每日固定成本（元）
  repPerDay: { min: -3, max: 3 }     // 每日声望增量
};
const PERMISSIONS = ['save:read', 'save:write', 'ui:panel', 'toast', 'log', 'config', 'system'];

/** 目录名 / manifest.id 只允许安全字符，防止拼路径时跑出 mods/ 之外 */
function safeId(v) {
  return String(v == null ? '' : v).trim().replace(/[^A-Za-z0-9_.-]/g, '');
}

function readJSONFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

/** 清理文案里的控制字符并截断，避免 manifest 里塞进超长内容撑爆面板 */
function text(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max || 120);
}

/** mod 目录内的相对文件路径：解析后必须还在 mod 目录里 */
function insideMod(dir, rel) {
  const p = path.resolve(dir, rel);
  const base = path.resolve(dir) + path.sep;
  return p.startsWith(base) ? p : null;
}

function normArt(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  Object.keys(input).forEach(k => {
    const key = String(k).replace(/[^A-Za-z0-9_]/g, '');
    if (!key) return;
    const v = input[k];
    if (v == null) return;
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') out[key] = v;
  });
  return Object.keys(out).length ? out : null;
}

function num(v, def) {
  const n = Number(v);
  return isFinite(n) ? n : def;
}
function clampNum(n, a, b) { return n < a ? a : (n > b ? b : n); }

/** 只保留已定义的效果字段，越界就夹住并记告警 */
function normEffects(input, warn, where) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  Object.keys(input).forEach(k => {
    const rule = EFFECT_KEYS[k];
    if (!rule) { warn.push(where + '：未知效果字段 ' + text(k, 24) + '（已忽略）'); return; }
    const v = Number(input[k]);
    if (!isFinite(v)) { warn.push(where + '：' + k + ' 不是数字（已忽略）'); return; }
    const c = clampNum(v, rule.min, rule.max);
    if (c !== v) warn.push(where + '：' + k + ' 超出 ' + rule.min + '~' + rule.max + '，已夹到 ' + c);
    out[k] = c;
  });
  return out;
}

/**
 * 设施定义：建在某个枢纽机场上，按等级提供效果。
 * 这是 mod 加「新玩法」的主要载体——不敢给 mod 直接改存档，
 * 就给它们「往指定机场挂一个带等级的东西」这一件事。
 */
function normFacility(raw, modId, warn) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = safeId(raw.id);
  if (!id) { warn.push('设施缺少合法 id，已跳过'); return null; }
  const where = '设施 ' + id;
  const levels = Array.isArray(raw.levels) ? raw.levels : [];
  if (!levels.length) { warn.push(where + '：没有 levels，已跳过'); return null; }
  if (levels.length > 8) { warn.push(where + '：等级超过 8 级，只取前 8 级'); }

  const lv = levels.slice(0, 8).map((l, i) => {
    const o = (l && typeof l === 'object') ? l : {};
    return {
      cost: clampNum(num(o.cost, 0), 0, 5e11),
      upkeep: clampNum(num(o.upkeep, 0), 0, 5e8),
      slots: clampNum(num(o.slots, 0), 0, 20),      // 需要占用的机场时刻
      effects: normEffects(o.effects, warn, where + ' 第 ' + (i + 1) + ' 级')
    };
  });

  return {
    id, mod: modId,
    name: text(raw.name, 40) || id,
    desc: text(raw.desc || raw.description, 200),
    icon: text(raw.icon, 8),
    uniquePerHub: raw.uniquePerHub !== false,       // 默认每个机场只能建一座
    levels: lv
  };
}

/* 研究项效果字段：允许原版的模块解锁标记 + 数值加成。
   数值类夹在温和区间，防止一个 mod 直接把游戏经济改成天文数字。 */
const RESEARCH_EFFECT_KEYS = {
  cargo: { min: 0, max: 1 }, wide: { min: 0, max: 1 }, paint: { min: 0, max: 1 },
  legal: { min: 0, max: 1 }, hr: { min: 0, max: 1 }, econ: { min: 0, max: 1 },
  maint: { min: 0, max: 1 }, wifi: { min: 0, max: 1 },
  dem: { min: -0.9, max: 3 }, q: { min: -0.3, max: 0.3 },
  fare: { min: -0.5, max: 1 }, costMul: { min: -0.5, max: 1 },
  repPerDay: { min: -3, max: 3 }
};

/** 研究项定义（L4 声明式）：追加到研究树，无需信任即可生效 */
function normResearch(raw, modId, warn) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = safeId(raw.id);
  if (!id) { warn.push('研究项缺少合法 id，已跳过'); return null; }
  const where = '研究项 ' + id;
  const eff = {};
  if (raw.eff && typeof raw.eff === 'object' && !Array.isArray(raw.eff)) {
    Object.keys(raw.eff).forEach(k => {
      const rule = RESEARCH_EFFECT_KEYS[k];
      if (!rule) { warn.push(where + '：未知效果 ' + text(k, 24) + '（已忽略）'); return; }
      const v = Number(raw.eff[k]);
      if (!isFinite(v)) return;
      eff[k] = clampNum(v, rule.min, rule.max);
    });
  }
  const levels = Array.isArray(raw.levels) ? raw.levels.slice(0, 8).map((l, i) => {
    const o = (l && typeof l === 'object') ? l : {};
    const lv = { name: text(o.name, 40) || ('Lv.' + (i + 1)), cost: clampNum(num(o.cost, 100), 0, 1e6),
      desc: text(o.desc, 200) };
    if (o.risk && typeof o.risk === 'object' && !Array.isArray(o.risk)) {
      lv.risk = Object.keys(o.risk).reduce((a, k) => { a[safeId(k)] = clampNum(num(o.risk[k], 0), 0, 1); return a; }, {});
    }
    return lv;
  }) : undefined;
  const cat = safeId(raw.cat) || 'module';
  return {
    id, mod: modId, cat,
    name: text(raw.name, 40) || id,
    desc: text(raw.desc || raw.description, 400),
    cost: clampNum(num(raw.cost, 100), 0, 1e6),
    req: (Array.isArray(raw.req) ? raw.req : []).map(x => safeId(x)).filter(Boolean).slice(0, 12),
    icon: text(raw.icon, 16) || 'box',
    tone: text(raw.tone, 12) || 'amber',
    eff, levels
  };
}

/** UI 面板声明（L4 声明式）：在侧栏注册一个新页面，含静态卡片 */
function normUI(raw, modId, warn) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = safeId(raw.id);
  if (!id) { warn.push('UI 页面缺少合法 id，已跳过'); return null; }
  const blocks = Array.isArray(raw.blocks) ? raw.blocks.slice(0, 40).map(b => {
    if (!b || typeof b !== 'object') return null;
    // 只保留纯文本/数字；HTML 一律由前端转义，禁止函数与嵌套对象
    const clean = { kind: text(b.kind, 16) || 'note', title: text(b.title, 60), text: text(b.text, 400) };
    if (typeof b.value === 'number' || typeof b.value === 'string') clean.value = text(b.value, 60);
    clean.key = safeId(b.key);
    return clean;
  }).filter(Boolean) : [];
  return {
    id: modId + '_' + id, mod: modId,
    name: text(raw.name, 20) || id,
    icon: text(raw.icon, 16) || 'box',
    tone: text(raw.tone, 12) || 'amber',
    blocks
  };
}

/** 读取单个 mod 目录 */
function loadMod(modsDir, folder, disabledIds) {
  const dir = path.join(modsDir, folder);
  const info = {
    folder, id: folder, name: folder, version: '', author: '', description: '',
    enabled: true, disabled: false, aircraft: [], art: {}, catName: {},
    facilities: [], modules: [], research: [], ui: [], script: null, system: null,
    permissions: [], depends: [], error: null, warnings: []
  };

  const mf = readJSONFile(path.join(dir, MANIFEST));
  if (!mf || typeof mf !== 'object' || Array.isArray(mf)) {
    info.error = 'manifest.json 缺失或不是合法 JSON';
    return info;
  }

  const id = safeId(mf.id) || safeId(folder);
  info.id = id;
  info.name = text(mf.name, 60) || folder;
  info.version = text(mf.version, 24);
  info.author = text(mf.author, 60);
  info.description = text(mf.description, 240);

  /* 生效状态 = manifest 没说关 且 没在 mods.json 的 disabled 里 */
  const offByManifest = mf.enabled === false;
  const offByUser = disabledIds.indexOf(id) >= 0 || disabledIds.indexOf(folder) >= 0;
  info.disabled = offByUser;
  info.enabled = !offByManifest && !offByUser;
  if (offByManifest) info.warnings.push('manifest 里 enabled=false，默认不加载');

  /* manifest 级造型表：id -> art */
  const mfArt = normArt(mf.art);
  if (mfArt) info.art = Object.assign(info.art, mfArt);

  /* manifest 级分类名覆盖 */
  if (mf.catName && typeof mf.catName === 'object' && !Array.isArray(mf.catName)) {
    Object.keys(mf.catName).forEach(k => {
      const key = safeId(k);
      if (key) info.catName[key] = text(mf.catName[k], 40);
    });
  }

  /* 依赖清单：只做「必须存在且启用」的检查，不做拓扑排序（顺序按目录名） */
  if (Array.isArray(mf.depends)) {
    info.depends = mf.depends.map(d => safeId(d)).filter(Boolean).slice(0, 16);
  }

  /* 脚本：路径必须在 mod 目录内。这里只登记，不读源码 —— 是否执行由
     玩家在面板点「信任」后前端才去 /mods/<id>/<file> 取，后端不参与执行。 */
  if (typeof mf.script === 'string' && mf.script.trim()) {
    const f = insideMod(dir, mf.script);
    if (!f) info.error = 'script 路径不合法：' + text(mf.script, 80);
    else if (!fs.existsSync(f)) info.error = '找不到脚本文件：' + text(mf.script, 80);
    else {
      info.script = {
        file: path.relative(dir, f).split(path.sep).join('/'),
        bytes: fs.statSync(f).size
      };
      if (info.script.bytes > 512 * 1024) {
        info.error = '脚本超过 512 KB，拒绝加载';
      }
    }
  }
  /* 系统脚本（L5）：与 L3 script 不同，它跑在主线程、能同步改内核状态。
     必须同时满足：manifest.system 指向文件、permissions 含 system、玩家点信任。 */
  if (typeof mf.system === 'string' && mf.system.trim()) {
    const f = insideMod(dir, mf.system);
    if (!f) info.error = 'system 路径不合法：' + text(mf.system, 80);
    else if (!fs.existsSync(f)) info.error = '找不到系统脚本：' + text(mf.system, 80);
    else {
      info.system = {
        file: path.relative(dir, f).split(path.sep).join('/'),
        bytes: fs.statSync(f).size
      };
      if (info.system.bytes > 512 * 1024) info.error = '系统脚本超过 512 KB，拒绝加载';
      if (!Array.isArray(mf.permissions) || mf.permissions.indexOf('system') < 0) {
        info.warnings.push('系统脚本未声明 system 权限，将不会运行');
      }
    }
  }
  if (info.error) return info;

  /* 权限声明：未声明的能力一律不授予（默认拒绝） */
  if (Array.isArray(mf.permissions)) {
    mf.permissions.forEach(p => {
      const k = String(p == null ? '' : p).trim();
      if (!k) return;
      if (PERMISSIONS.indexOf(k) < 0) info.warnings.push('未知权限 ' + text(k, 24) + '（已忽略）');
      else if (info.permissions.indexOf(k) < 0) info.permissions.push(k);
    });
  }

  /* 内容包：内联对象 / 指向同目录 json / 默认 content.json */
  let content = null;
  if (mf.content && typeof mf.content === 'object' && !Array.isArray(mf.content)) content = mf.content;
  else if (typeof mf.content === 'string') {
    const f = insideMod(dir, mf.content);
    if (!f) info.error = 'content 路径不合法：' + text(mf.content, 80);
    else if (!fs.existsSync(f)) info.error = '找不到内容文件：' + text(mf.content, 80);
    else content = readJSONFile(f);
  } else if (fs.existsSync(path.join(dir, 'content.json'))) {
    content = readJSONFile(path.join(dir, 'content.json'));
  }
  if (info.error) return info;
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const facs = Array.isArray(content.facilities) ? content.facilities : [];
    if (facs.length > MAX_FACILITIES_PER_MOD) {
      info.warnings.push('设施超过 ' + MAX_FACILITIES_PER_MOD + ' 个，只加载前 ' + MAX_FACILITIES_PER_MOD + ' 个');
    }
    facs.slice(0, MAX_FACILITIES_PER_MOD).forEach(raw => {
      const f = normFacility(raw, id, info.warnings);
      if (!f) return;
      if (info.facilities.some(x => x.id.toLowerCase() === f.id.toLowerCase())) {
        info.warnings.push('设施 ' + f.id + ' 在同一 mod 内重复，保留第一次出现的');
        return;
      }
      info.facilities.push(f);
    });
    const modsList = Array.isArray(content.modules) ? content.modules : [];
    modsList.slice(0, 16).forEach(raw => {
      if (!raw || typeof raw !== 'object') return;
      const mid = safeId(raw.id);
      if (!mid) return;
      info.modules.push({
        id: mid, mod: id,
        name: text(raw.name, 40) || mid,
        desc: text(raw.desc || raw.description, 200),
        defaultOn: raw.defaultOn !== false
      });
    });
    /* L4 声明式研究项 */
    const researchList = Array.isArray(content.research) ? content.research : [];
    if (researchList.length > MAX_RESEARCH_PER_MOD) {
      info.warnings.push('研究项超过 ' + MAX_RESEARCH_PER_MOD + ' 个，只加载前 ' + MAX_RESEARCH_PER_MOD + ' 个');
    }
    researchList.slice(0, MAX_RESEARCH_PER_MOD).forEach(raw => {
      const r = normResearch(raw, id, info.warnings);
      if (!r) return;
      if (info.research.some(x => x.id.toLowerCase() === r.id.toLowerCase())) {
        info.warnings.push('研究项 ' + r.id + ' 在同一 mod 内重复，保留第一次出现的');
        return;
      }
      info.research.push(r);
    });
    /* L4 声明式 UI 页面 */
    const uiList = Array.isArray(content.ui) ? content.ui : [];
    if (uiList.length > MAX_UI_PER_MOD) {
      info.warnings.push('UI 页面超过 ' + MAX_UI_PER_MOD + ' 个，只加载前 ' + MAX_UI_PER_MOD + ' 个');
    }
    uiList.slice(0, MAX_UI_PER_MOD).forEach(raw => {
      const u = normUI(raw, id, info.warnings);
      if (u) info.ui.push(u);
    });
  }
  let list = null;
  if (Array.isArray(mf.aircraft)) list = mf.aircraft;
  else if (typeof mf.aircraft === 'string') {
    const f = insideMod(dir, mf.aircraft);
    if (!f) info.error = 'aircraft 路径不合法：' + text(mf.aircraft, 80);
    else if (!fs.existsSync(f)) info.error = '找不到机型文件：' + text(mf.aircraft, 80);
    else list = readJSONFile(f);
  } else if (fs.existsSync(path.join(dir, 'aircraft.json'))) {
    list = readJSONFile(path.join(dir, 'aircraft.json'));
  }
  if (info.error) return info;
  if (list == null) return info;                                   // 纯造型 / 文案 mod
  if (!Array.isArray(list)) { info.error = '机型清单必须是数组'; return info; }
  if (list.length > MAX_AIRCRAFT_PER_MOD) {
    info.warnings.push('机型超过 ' + MAX_AIRCRAFT_PER_MOD + ' 个，只加载前 ' + MAX_AIRCRAFT_PER_MOD + ' 个');
    list = list.slice(0, MAX_AIRCRAFT_PER_MOD);
  }

  list.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { info.warnings.push('第 ' + (i + 1) + ' 项不是对象，已跳过'); return; }
    let a;
    try {
      /* 单条机型坏掉不能拖垮整个 mod：坏项记 warning，其余照常加载 */
      a = normalizeAircraft(raw);
    } catch (e) {
      info.warnings.push('第 ' + (i + 1) + ' 项无效：' + e.message);
      return;
    }
    a.source = 'mod:' + id;
    /* 机型自带的 art 抽出来进造型表，避免它被写进机型字段里到处复制 */
    if (raw.art) {
      const one = normArt(raw.art);
      if (one) info.art[a.id] = Object.assign(info.art[a.id] || {}, one);
      delete a.art;
    }
    if (info.aircraft.some(x => x.id.toLowerCase() === a.id.toLowerCase())) {
      info.warnings.push('机型 ' + a.id + ' 在同一 mod 内重复，保留第一次出现的');
      return;
    }
    info.aircraft.push(a);
  });

  return info;
}

/**
 * 扫描 mods 目录。
 * 返回 { dir, scans: [...], aircraft: [...], art: {...}, catName: {...}, warnings: [...] }
 * aircraft 已按「目录名排序 + 先者优先」合并好，是最终可用的机型列表。
 */
function scanMods(modsDir, disabledIds) {
  const out = { dir: modsDir, scans: [], aircraft: [], art: {}, catName: {},
    facilities: [], modules: [], research: [], ui: [], conflicts: [], ok: true };
  const disabled = Array.isArray(disabledIds) ? disabledIds.map(String) : [];
  let entries = [];
  try {
    entries = fs.readdirSync(modsDir, { withFileTypes: true });
  } catch (e) {
    out.ok = false;
    out.warn = 'mods 目录读不了：' + e.message;
    return out;
  }

  const folders = entries
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .filter(n => n && n[0] !== '.')                 // 跳过 .git / .DS_Store 之类
    .sort()
    .slice(0, MAX_MODS);

  const seen = new Map();                            // 小写 id -> { owner, id }
  folders.forEach(folder => {
    const m = loadMod(modsDir, folder, disabled);
    /* 同 id 的两个目录：只保留第一个，第二个明确报出来 */
    const key = m.id.toLowerCase();
    if (seen.has(key)) {
      m.error = m.error || ('与 ' + seen.get(key).folder + ' 的 id 重复（' + m.id + '），已忽略');
      m.enabled = false;
      out.scans.push(m);
      return;
    }
    seen.set(key, m);
    out.scans.push(m);
    if (!m.enabled || m.error) return;

    m.aircraft.forEach(a => {
      const low = a.id.toLowerCase();
      const prev = seen.get('#' + low);              // 用 # 前缀区分已并入的机型
      if (prev) {
        out.conflicts.push({ id: a.id, keptBy: prev.owner, ignoredBy: m.id });
        return;
      }
      seen.set('#' + low, { owner: m.id });
      out.aircraft.push(a);
      if (m.art[a.id]) out.art[a.id] = Object.assign(out.art[a.id] || {}, m.art[a.id]);
      const lowArtKey = Object.keys(m.art).find(k => k.toLowerCase() === low);
      if (lowArtKey && lowArtKey !== a.id) out.art[lowArtKey] = m.art[lowArtKey];
    });
    /* 纯造型 mod：manifest.art 里的 key 可能不对应任何新机型，是对既有机型改涂装 */
    Object.keys(m.art).forEach(k => {
      if (!out.art[k]) out.art[k] = clone(m.art[k]);
    });
    Object.keys(m.catName).forEach(k => { if (!out.catName[k]) out.catName[k] = m.catName[k]; });

    /* 设施 / 模块：先到先得，冲突记名 */
    m.facilities.forEach(f => {
      const low = f.id.toLowerCase();
      const prev = seen.get('$$' + low);
      if (prev) { out.conflicts.push({ id: f.id, kind: 'facility', keptBy: prev, ignoredBy: m.id }); return; }
      seen.set('$$' + low, m.id);
      out.facilities.push(f);
    });
    m.modules.forEach(mo => {
      const low = mo.id.toLowerCase();
      const prev = seen.get('%' + low);
      if (prev) { out.conflicts.push({ id: mo.id, kind: 'module', keptBy: prev, ignoredBy: m.id }); return; }
      seen.set('%' + low, m.id);
      out.modules.push(mo);
    });
    /* 研究项 / UI：先到先得，id 冲突记名（用不同前缀避免与其他命名空间撞） */
    m.research.forEach(r => {
      const low = r.id.toLowerCase();
      const prev = seen.get('^' + low);
      if (prev) { out.conflicts.push({ id: r.id, kind: 'research', keptBy: prev, ignoredBy: m.id }); return; }
      seen.set('^' + low, m.id);
      out.research.push(r);
    });
    m.ui.forEach(u => {
      const low = u.id.toLowerCase();
      if (seen.has('&' + low)) { out.conflicts.push({ id: u.id, kind: 'ui', keptBy: seen.get('&' + low), ignoredBy: m.id }); return; }
      seen.set('&' + low, m.id);
      out.ui.push(u);
    });
  });

  return out;
}

/**
 * 把 mod 合并进 catalog 的运行时视图。
 *   base   —— catalog.json 的内容（原版 + 面板改动）
 *   state  —— scanMods() 的返回值
 *   hidden —— 面板里删过的机型 id（含 mod 机型），这些一律不出现
 * 返回 { catalog, report }，report 里是 added / overridden / hidden 明细，给面板和日志看。
 */
function mergeCatalog(base, state, hidden) {
  const cat = clone(base || {});
  const list = Array.isArray(cat.aircraft) ? cat.aircraft : [];
  const art = Object.assign({}, cat.art || {});
  const catName = Object.assign({}, cat.catName || {});
  const hide = new Set((hidden || []).map(x => String(x).toLowerCase()));
  const byId = new Map();
  list.forEach((a, i) => byId.set(String(a.id).toLowerCase(), i));

  const report = { added: [], overridden: [], hidden: [] };

  (state && state.aircraft || []).forEach(a => {
    const low = a.id.toLowerCase();
    if (hide.has(low)) { report.hidden.push(a.id); return; }
    const i = byId.get(low);
    if (i == null) {
      byId.set(low, list.length);
      list.push(a);
      report.added.push(a.id);
    } else {
      /* 保留 catalog 里的原 id 写法（大小写），只换内容，跟面板 upsert 的规则一致 */
      const keepId = list[i].id;
      list[i] = Object.assign({}, a, { id: keepId });
      report.overridden.push(keepId);
    }
  });

  Object.keys(state && state.art || {}).forEach(k => {
    if (hide.has(k.toLowerCase())) return;
    art[k] = Object.assign({}, art[k] || {}, state.art[k]);
  });
  Object.keys(state && state.catName || {}).forEach(k => {
    if (!hide.has(k.toLowerCase())) catName[k] = state.catName[k];
  });

  /* 面板删除的机型（无论来自原版还是 mod）都不出现在视图里 */
  cat.aircraft = list.filter(a => !hide.has(String(a.id).toLowerCase()));
  cat.art = art;
  cat.catName = catName;
  cat.mods = (state && state.scans || [])
    .filter(m => m.enabled && !m.error)
    .map(m => ({
      id: m.id, name: m.name, version: m.version, author: m.author,
      description: m.description,
      aircraft: m.aircraft.length,
      facilities: m.facilities.length,
      modules: m.modules.length,
      script: m.script ? m.script.file : null,
      scriptBytes: m.script ? m.script.bytes : 0,
      system: m.system ? m.system.file : null,
      systemBytes: m.system ? m.system.bytes : 0,
      permissions: m.permissions.slice(),
      depends: m.depends.slice()
    }));
  /* 设施与模块的完整定义跟着目录一起下发：前端要拿它算效果、画面板。
     这些是「数据」，不是代码，所以不需要信任弹窗。 */
  cat.facilities = (state && state.facilities || []).map(f => clone(f));
  cat.modules = (state && state.modules || []).map(m => clone(m));
  cat.research = (state && state.research || []).map(r => clone(r));
  cat.ui = (state && state.ui || []).map(u => clone(u));
  cat.modReport = report;
  return { catalog: cat, report };
}

module.exports = { scanMods, mergeCatalog, loadMod, safeId, MAX_MODS };
