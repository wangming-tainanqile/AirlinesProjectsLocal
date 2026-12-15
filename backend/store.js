'use strict';

/**
 * 本地文件存储：所有写入都先写临时文件再 rename，落盘前自动留一份时间戳备份。
 * 玩家数据安全规则：任何删除飞机 / 删除机型 / 覆盖存档的操作，都会先备份旧文件。
 */

const fs = require('fs');
const path = require('path');
const { extractBase, normalizeAircraft, clone } = require('./catalog');
const { scanMods, mergeCatalog } = require('./mods');
const { decodeSave } = require('./unpack');

const MAX_BACKUPS = 40;

class Store {
  constructor(dataDir, gameDir) {
    this.dataDir = dataDir;
    this.gameDir = gameDir;
    this.catalogFile = path.join(dataDir, 'catalog.json');
    this.savesDir = path.join(dataDir, 'saves');
    this.backupDir = path.join(dataDir, 'backups');
    this.devFile = path.join(dataDir, 'dev-flags.json');
    this.accountsFile = path.join(dataDir, 'accounts.json');
    this.cloudDir = path.join(dataDir, 'cloud');
    this.modsDir = path.join(dataDir, 'mods');
    this.modsStateFile = path.join(dataDir, 'mods.json');   // 只存「哪些 mod 被手动关掉」
    this.aliasFile = path.join(dataDir, 'saves-alias.json'); // 非 slot-N.json 文件名的稳定机位映射
    this._slotCache = null;
    this.listeners = new Set();
    this.repairs = [];        // 本次运行里自动修复过的存档（给面板/菜单用）
    this._modState = null;    // scanMods() 结果缓存
    this._modAt = 0;
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.savesDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
    fs.mkdirSync(this.cloudDir, { recursive: true });
    fs.mkdirSync(this.modsDir, { recursive: true });
    if (!fs.existsSync(this.catalogFile)) {
      const base = extractBase(this.gameDir);
      this.writeJSON(this.catalogFile, {
        schemaVersion: 1,
        generatedFrom: 'game/js/data/aircraft_v5.1.2.js',
        generatedAt: Date.now(),
        aircraft: base.aircraft,
        art: base.art,
        catName: base.catName,
        tierRep: base.tierRep,
        tierName: base.tierName
      }, false, true);
    }
    /* 启动时先扫一遍存档：万一某个机位被写成了全 0 / 坏 JSON，
       在任何人读它之前就从 backups/ 里自动还原。 */
    try { this.repairAll(); } catch (e) { console.warn('[repair] 启动自检失败：' + e.message); }
    return this;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  broadcast(type, payload) {
    this.listeners.forEach(fn => { try { fn(type, payload); } catch (e) { console.error('[store listener]', e); } });
  }

  readJSON(file, fallback = null) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { return fallback; }
  }

  /* pretty 只给 catalog 用（方便手工查看/编辑）；存档快照一律紧凑写入，
     避免每几秒一次的多余字符串拼接和磁盘 IO —— 地图动画期间这点很敏感。 */
  writeJSON(file, data, backup = true, pretty = false) {
    if (backup && fs.existsSync(file)) this.backup(file);
    const tmp = file + '.tmp';
    const txt = JSON.stringify(data, null, pretty ? 2 : 0);
    /* 先写临时文件 → fsync 刷数据 → 再 rename。
       v1.0.7 踩过的坑：只 writeFileSync + rename 时，进程被强杀 / 系统掉电，
       NTFS 可能已经完成改名、数据块却还没落盘，留下一个「大小正确、内容全是
       0x00」的存档（slot-2.json 259092 字节全 0，JSON.parse 直接失败）。
       加 fsync 之后，rename 一旦可见，内容就一定在盘上。 */
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, txt, 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  }

  backup(file) {
    try {
      const ts = Date.now();
      const name = path.basename(file, path.extname(file));
      const target = path.join(this.backupDir, `${name}.${ts}.json`);
      fs.copyFileSync(file, target);
      const olds = fs.readdirSync(this.backupDir)
        .filter(f => f.startsWith(name + '.') && f.endsWith('.json'))
        .sort();
      while (olds.length > MAX_BACKUPS) {
        fs.unlinkSync(path.join(this.backupDir, olds.shift()));
      }
    } catch (e) { console.warn('[backup failed]', e.message); }
  }

  /* ---------------- catalog ----------------
     分两层看：
       基础层  catalog.json —— 原版提取结果 + 开发者面板改动 + hidden 屏蔽表
       mod 层  data/mods/* —— 每次读取时合并进来，**永不写入 catalog.json**
     这样删掉 mod 文件夹，游戏和存档都不会留下半截数据。 */

  /** 基础层：不含 mod */
  getBaseCatalog() {
    const c = this.readJSON(this.catalogFile);
    if (!c || !Array.isArray(c.aircraft)) {
      const base = extractBase(this.gameDir);
      return { schemaVersion: 1, aircraft: base.aircraft, art: base.art,
        catName: base.catName, tierRep: base.tierRep, tierName: base.tierName, hidden: [] };
    }
    if (!Array.isArray(c.hidden)) c.hidden = [];
    return c;
  }

  /** mod 扫描结果，1.5s TTL 缓存；force=true 强制重扫 */
  getModState(force) {
    const now = Date.now();
    if (!force && this._modState && now - this._modAt < 1500) return this._modState;
    const saved = this.readJSON(this.modsStateFile, { disabled: [] }) || {};
    this._modState = scanMods(this.modsDir, Array.isArray(saved.disabled) ? saved.disabled : []);
    this._modAt = now;
    return this._modState;
  }

  /** 运行时视图：基础层 + 已启用 mod（hidden 里的机型一律不出现） */
  getCatalog() {
    const base = this.getBaseCatalog();
    const st = this.getModState();
    const hasModContent = st && (
      (st.aircraft && st.aircraft.length) ||
      (st.facilities && st.facilities.length) ||
      (st.modules && st.modules.length));
    if (!hasModContent) {
      /* 没有 mod 时保持原样返回，避免白做一次深拷贝（大目录 getCatalog 很频繁） */
      if (!base.hidden || !base.hidden.length) return base;
      return mergeCatalog(base, { aircraft: [], art: {}, catName: {}, scans: [] }, base.hidden).catalog;
    }
    const cat = mergeCatalog(base, st, base.hidden || []).catalog;
    /* 信任状态存在 mods.json，扫描层不认识它，这里补进下发给前端的 mod 元数据：
       缺了这个字段，前端就永远判成「未信任」，脚本永远不启动。 */
    const saved = this.readJSON(this.modsStateFile, null) || {};
    const trusted = (Array.isArray(saved.trusted) ? saved.trusted : []).map(String);
    if (Array.isArray(cat.mods)) {
      cat.mods.forEach(m => { m.trusted = trusted.indexOf(m.id) >= 0; });
    }
    return cat;
  }

  /** 重扫 mods 并广播，游戏端靠 SSE 的 catalog 事件热更新，不用重开 */
  reloadMods() {
    const st = this.getModState(true);
    const info = this.modsInfo();
    this.broadcast('catalog', {
      at: Date.now(), source: 'mods',
      mods: info.mods.filter(m => m.enabled).length,
      aircraft: info.mods.reduce((n, m) => n + (m.enabled ? m.aircraftN : 0), 0)
    });
    return info;
  }

  /** 给面板 / 菜单看的 mod 清单（含错误与警告，不静默失败） */
  modsInfo() {
    const st = this.getModState(true);
    const saved = this.readJSON(this.modsStateFile, null) || {};
    const trusted = Array.isArray(saved.trusted) ? saved.trusted.map(String) : [];
    return {
      ok: true,
      dir: this.modsDir,
      disabled: Array.isArray(saved.disabled) ? saved.disabled : [],
      trusted,
      conflicts: st.conflicts || [],
      warn: st.warn || null,
      mods: (st.scans || []).map(m => ({
        id: m.id, folder: m.folder, name: m.name, version: m.version,
        author: m.author, description: m.description,
        enabled: m.enabled, disabled: m.disabled,
        aircraftN: m.aircraft.length, aircraft: m.aircraft.map(a => a.id),
        artN: Object.keys(m.art).length,
        facilitiesN: m.facilities.length,
        modulesN: m.modules.length,
        /* 脚本信息必须报给前端：没有它就没法弹权限确认 */
        script: m.script,
        system: m.system,
        researchN: m.research.length,
        uiN: m.ui.length,
        permissions: m.permissions.slice(),
        depends: m.depends.slice(),
        trusted: trusted.indexOf(m.id) >= 0 || trusted.indexOf(m.folder) >= 0,
        error: m.error, warnings: m.warnings
      }))
    };
  }

  /**
   * 标记 / 取消「信任此 mod 的脚本」。默认拒绝：没写在 trusted 里的 mod
   * 即使带 script 也不会被执行（前端看到 trusted=false 就不启动 Worker）。
   */
  setModTrusted(id, on) {
    const key = String(id == null ? '' : id);
    const st = this.getModState(true);
    const hit = (st.scans || []).find(m => m.id === key || m.folder === key);
    if (!hit) return { ok: false, msg: '没有这个 mod：' + key };
    /* L3 Worker 脚本与 L5 系统脚本都需要信任后才能运行 */
    if (!hit.script && !hit.system) return { ok: false, msg: '这个 mod 没有脚本，不需要信任' };
    const saved = this.readJSON(this.modsStateFile, {}) || {};
    const set = new Set((saved.trusted || []).map(String));
    if (on) set.add(hit.id); else set.delete(hit.id);
    this.writeJSON(this.modsStateFile, {
      disabled: Array.isArray(saved.disabled) ? saved.disabled : [],
      trusted: Array.from(set), updatedAt: Date.now()
    }, true, true);
    /* modsInfo() 里也有个 trusted，但它是「全部已信任 id 的数组」。
       不能直接 Object.assign 覆盖，否则调用方拿到的 trusted 从布尔变成数组。 */
    const info = this.modsInfo();
    return {
      ok: true, id: hit.id, trusted: !!on,
      trustList: info.trusted, trustedIds: info.trusted,
      mods: info.mods, conflicts: info.conflicts
    };
  }

  /** 开关某个 mod：只改 mods.json，不动 mod 目录本身，随时可恢复 */
  setModEnabled(id, on) {
    const st = this.getModState(true);
    const key = String(id == null ? '' : id);
    const hit = (st.scans || []).find(m => m.id === key || m.folder === key);
    if (!hit) return { ok: false, msg: '没有这个 mod：' + key };
    const saved = this.readJSON(this.modsStateFile, { disabled: [] }) || {};
    const set = new Set((saved.disabled || []).map(String));
    if (on) set.delete(hit.id); else set.add(hit.id);
    /* trusted 必须原样带走：关一次 mod 不该顺手把信任也清掉 */
    this.writeJSON(this.modsStateFile, {
      disabled: Array.from(set),
      trusted: Array.isArray(saved.trusted) ? saved.trusted : [],
      updatedAt: Date.now()
    }, true, true);
    const info = this.reloadMods();
    return Object.assign({ ok: true, id: hit.id, enabled: !!on }, info);
  }

  saveCatalog(cat) {
    const next = {
      schemaVersion: 1,
      generatedFrom: 'game/js/data/aircraft_v5.1.2.js',
      generatedAt: (cat && cat.generatedAt) || Date.now(),
      updatedAt: Date.now(),
      /* 双保险：即使调用方误把合并视图传进来，mod 机型也不会落到磁盘上 */
      aircraft: (cat.aircraft || [])
        .filter(a => !/^mod:/.test(String((a && a.source) || '')))
        .map(normalizeAircraft),
      art: cat.art || {},
      catName: cat.catName || {},
      tierRep: cat.tierRep || [0, 12, 32, 58],
      tierName: cat.tierName || ['创业期', '成长期', '扩张期', '全球网络'],
      hidden: (cat.hidden || []).slice()
    };
    this.writeJSON(this.catalogFile, next, true, true);
    this.broadcast('catalog', { aircraft: next.aircraft.length, updatedAt: next.updatedAt });
    return next;
  }

  upsertAircraft(input) {
    const cat = this.getBaseCatalog();
    const a = normalizeAircraft(input);
    /* 大小写不敏感查重：编辑已有机型时沿用原来的 id 写法，不要悄悄改名 */
    const key = a.id.toLowerCase();
    const i = cat.aircraft.findIndex(x => String(x.id).toLowerCase() === key);
    if (i >= 0) { a.id = cat.aircraft[i].id; cat.aircraft[i] = a; } else cat.aircraft.push(a);
    if (input.art && typeof input.art === 'object') cat.art[a.id] = input.art;
    else if (!cat.art[a.id]) cat.art[a.id] = { nose: 'round' };
    /* 重新加回一个之前删掉的机型，就把它从屏蔽表里摘掉 */
    cat.hidden = (cat.hidden || []).filter(x => String(x).toLowerCase() !== key);
    this.saveCatalog(cat);
    /* 同一个 id 正被 mod 覆盖时，面板这次改动不会生效 —— 明确回报，别让人以为没保存 */
    const shadow = (this.getModState().aircraft || []).find(x => String(x.id).toLowerCase() === key);
    return shadow ? Object.assign({}, a, { modShadow: shadow.source }) : a;
  }

  /** 删机型时清掉所有存档里的机队与航线引用（每个存档都会先备份） */
  _cleanSavesByAircraft(key) {
    const cleaned = [];
    for (const slot of this.listSaves()) {
      if (!slot.exists || slot.broken) continue;
      const full = this.readSave(slot.slot);
      if (!full || !full.data) continue;
      const d = full.data;
      const removed = (d.fleet || []).filter(a => a && String(a.type).toLowerCase() === key).map(a => a.uid);
      d.fleet = (d.fleet || []).filter(a => !a || String(a.type).toLowerCase() !== key);
      (d.routes || []).forEach(r => {
        if (Array.isArray(r.aircraft)) r.aircraft = r.aircraft.filter(uid => !removed.includes(uid));
      });
      if (removed.length) {
        this.writeSave(slot.slot, d, 'devtools-cleanup');
        cleaned.push({ slot: slot.slot, removed: removed.length });
      }
    }
    return cleaned;
  }

  /**
   * 删除机型。同步清理所有存档中引用该机型的飞机实例和航线引用。
   * 清理前每个存档都会自动备份。
   * mod 机型不能从磁盘删（那是 mod 的文件），改为写进 catalog.json 的 hidden 屏蔽表。
   */
  deleteAircraft(id) {
    const cat = this.getBaseCatalog();
    const key = String(id).toLowerCase();
    const hit = cat.aircraft.find(a => String(a.id).toLowerCase() === key);
    if (!hit) {
      const modHit = (this.getModState().aircraft || []).find(a => String(a.id).toLowerCase() === key);
      if (!modHit) return { ok: false, msg: '没有这个机型' };
      cat.hidden = (cat.hidden || [])
        .filter(x => String(x).toLowerCase() !== key).concat(modHit.id);
      this.saveCatalog(cat);
      return { ok: true, modId: modHit.source || modHit.id, hidden: true, cleaned: this._cleanSavesByAircraft(key) };
    }
    const realId = hit.id;
    cat.aircraft = cat.aircraft.filter(a => a !== hit);
    delete cat.art[realId];
    /* 同一 id 若还有 mod 在提供，删了会立刻被 mod 顶回来 —— 一并屏蔽 */
    if ((this.getModState().aircraft || []).some(a => a.id.toLowerCase() === key) &&
      !(cat.hidden || []).some(x => String(x).toLowerCase() === key)) {
      cat.hidden = (cat.hidden || []).concat(realId);
    }
    this.saveCatalog(cat);
    return { ok: true, cleaned: this._cleanSavesByAircraft(key) };
  }

  /* ---------------- saves ----------------
     v1.0.34：不再限制存档数量，也不再要求文件名必须是 slot-N.json。
     玩家往 .Airlines/saves 里放进来的任意 *.json：
       · 内容是 {data:{airline...}} 快照，或直接是 {airline:...} 存档本体，都认；
       · slot-N.json 优先占用 N 号机位；其它文件名按稳定映射分配空闲机位号
         （记在 dataDir/saves-alias.json；内部 slot 空闲就沿用，冲突则取最小空号）；
       · 写回 / 删除 / 修坏档都指回原文件，避免同一份存档出现两条记录。 */
  _saveFiles() {
    let names = [];
    try {
      names = fs.readdirSync(this.savesDir, { withFileTypes: true })
        .filter(d => d.isFile() && /\.json$/i.test(d.name) && !d.name.startsWith('.') && !/\.tmp$/i.test(d.name))
        .map(d => d.name).sort();
    } catch (e) { return []; }
    return names.map(name => {
      const file = path.join(this.savesDir, name);
      let st = null; try { st = fs.statSync(file); } catch (e) {}
      return { name, file, size: st ? st.size : 0, mtime: st ? Math.floor(st.mtimeMs) : 0 };
    });
  }

  _slotEntries() {
    const files = this._saveFiles();
    const key = files.map(f => f.name + ':' + f.size + ':' + f.mtime).join('|');
    if (this._slotCache && this._slotCache.key === key) return this._slotCache;
    const used = new Set(), entries = [], names = new Set(files.map(f => f.name));
    for (const f of files) {
      const m = /^slot-(\d+)\.json$/i.exec(f.name);
      if (!m) continue;
      const slot = Number(m[1]);
      if (!(slot >= 1) || !Number.isFinite(slot) || used.has(slot)) continue;
      used.add(slot);
      entries.push({ slot, file: f.file, name: f.name, canonical: true });
    }
    let aliases = this.readJSON(this.aliasFile, null);
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) aliases = {};
    let dirty = false;
    Object.keys(aliases).forEach(k => {
      if (!names.has(k) || /^slot-\d+\.json$/i.test(k)) { delete aliases[k]; dirty = true; }
    });
    const claimed = new Set(entries.map(e => e.name));
    for (const f of files) {
      if (claimed.has(f.name)) continue;
      let slot = Number(aliases[f.name]);
      if (!(Number.isInteger(slot) && slot >= 1) || used.has(slot)) {
        let pref = 0;
        try {
          const raw = JSON.parse(fs.readFileSync(f.file, 'utf8'));
          const dd = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw;
          const cand = Number((raw && raw.slot) || (dd && dd.slot));
          if (Number.isInteger(cand) && cand >= 1) pref = cand;
        } catch (e) {}
        slot = 0;
        if (pref >= 1 && !used.has(pref)) slot = pref;
        if (!slot) { let cand = 1; while (used.has(cand)) cand++; slot = cand; }
        aliases[f.name] = slot; dirty = true;
      }
      used.add(slot);
      entries.push({ slot, file: f.file, name: f.name, canonical: false });
    }
    if (dirty) {
      try { this.writeJSON(this.aliasFile, aliases, false, true); } catch (e) {}
    }
    entries.sort((a, b) => a.slot - b.slot);
    const bySlot = new Map(entries.map(e => [e.slot, e]));
    this._slotCache = { key, entries, bySlot };
    return this._slotCache;
  }

  /** 任意内容的存档文件 → 统一快照壳 {slot,updatedAt,source,data}；不写盘 */
  _normalizeSave(raw, slot, file) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.data && typeof raw.data === 'object') {
      if (!raw.data.airline || typeof raw.data.airline !== 'object') return null;
      return raw;
    }
    if (raw.airline && typeof raw.airline === 'object') {
      let mt = 0; try { mt = Math.floor(fs.statSync(file).mtimeMs); } catch (e) {}
      return { slot: Number(slot) || 1, updatedAt: Number(raw.updatedAt) || mt || Date.now(),
        source: 'file', data: raw };
    }
    return null;
  }

  saveFile(slot) {
    const n = Number(slot);
    if (Number.isInteger(n) && n >= 1) {
      const hit = this._slotEntries().bySlot.get(n);
      if (hit) return hit.file;
      return path.join(this.savesDir, `slot-${n}.json`);
    }
    return path.join(this.savesDir, `slot-${Number(slot) || 1}.json`);
  }

  /* ---------------- 存档自愈 ----------------
     writeJSON 现在带 fsync，但历史文件、外部拷贝、掉电都可能留下坏档。
     规则：坏档改名留进 rollback-kept/（绝不直接删），然后用 backups/ 里
     最新的「可解析」副本原地还原；一个都找不到就保持原样，等人处理。 */
  repairSave(slot) {
    const f = this.saveFile(slot);
    if (!fs.existsSync(f)) return null;
    let cur = null;
    try { cur = this._normalizeSave(JSON.parse(fs.readFileSync(f, 'utf8')), slot, f); } catch (e) {}
    if (cur && cur.data && cur.data.airline) return null;      // 正常档，不动
    const base = path.basename(f, path.extname(f));
    let names = [];
    try {
      names = fs.readdirSync(this.backupDir)
        .filter(n => n.endsWith('.json') && !n.includes('.deleted.') &&
          (n.startsWith(base + '.') || n.startsWith(`slot-${slot}.`)))
        .sort().reverse();
    } catch (e) { return null; }
    for (const n of names) {
      const bp = path.join(this.backupDir, n);
      let c = null;
      try { c = this._normalizeSave(JSON.parse(fs.readFileSync(bp, 'utf8')), slot, bp); } catch (e) {}
      if (!c || !c.data || !c.data.airline) continue;
      try {
        const size = fs.statSync(f).size;
        const keepDir = path.join(this.dataDir, 'rollback-kept');
        fs.mkdirSync(keepDir, { recursive: true });
        const keep = path.join(keepDir, `slot-${slot}.corrupt.${Date.now()}.json`);
        fs.copyFileSync(f, keep);                              // 先留坏档
        fs.copyFileSync(bp, f);                                // 再还原
        const info = {
          slot: Number(slot), backup: n, corruptSize: size,
          day: Math.floor((c.data.hour || 0) / 24) + 1,
          fleet: Array.isArray(c.data.fleet) ? c.data.fleet.length : 0,
          cash: c.data.cash || 0,
          kept: path.basename(keep), at: Date.now()
        };
        this.repairs.push(info);
        console.log('[repair] slot-' + slot + ' 存档损坏（' + size + 'B），已从 ' + n +
          ' 还原到第 ' + info.day + ' 天；坏档留档 ' + info.kept);
        this.broadcast('save-repaired', info);
        return info;
      } catch (e) { console.warn('[repair] slot-' + slot + ' 还原失败：' + e.message); }
    }
    console.warn('[repair] slot-' + slot + ' 损坏但 backups/ 里没有可解析副本，保持原样等人处理');
    return null;
  }

  repairAll() {
    for (const ent of this._slotEntries().entries) this.repairSave(ent.slot);
    return this.repairs;
  }

  listSaves() {
    const out = [];
    const entries = this._slotEntries().entries;
    const bySlot = new Map(entries.map(e => [e.slot, e]));
    const extraSlots = entries.map(e => e.slot).filter(s => s > 3).sort((a, b) => a - b);
    for (const s of [1, 2, 3].concat(extraSlots)) {
      const ent = bySlot.get(s);
      if (!ent) { out.push({ slot: s, exists: false }); continue; }
      const f = ent.file;
      let raw = null;
      try { raw = this._normalizeSave(JSON.parse(fs.readFileSync(f, 'utf8')), s, f); } catch (e) { raw = null; }
      if (!raw) {
        const rep = this.repairSave(s);
        if (rep) { try { raw = this._normalizeSave(JSON.parse(fs.readFileSync(f, 'utf8')), s, f); } catch (e2) { raw = null; } }
        if (!raw) { out.push({ slot: s, exists: true, broken: true, canRepair: !rep, file: ent.name }); continue; }
      }
      const d = raw.data || {};
      const rep = this.repairs.find(r => r.slot === s);
      out.push({
        slot: s, exists: true, updatedAt: raw.updatedAt || 0, source: raw.source || 'unknown',
        file: ent.name,
        name: (d.airline && d.airline.name) || '未命名航司',
        day: Math.floor((d.hour || 0) / 24) + 1,
        cash: d.cash || 0,
        fleetN: Array.isArray(d.fleet) ? d.fleet.length : 0,
        routesN: Array.isArray(d.routes) ? d.routes.length : 0,
        repairedFrom: rep ? { backup: rep.backup, day: rep.day, kept: rep.kept } : undefined
      });
    }
    return out;
  }

  readSave(slot) {
    const f = this.saveFile(slot);
    if (!fs.existsSync(f)) return null;
    let v = null;
    try { v = this._normalizeSave(JSON.parse(fs.readFileSync(f, 'utf8')), slot, f); } catch (e) {}
    if (v) return v;
    /* 读到坏档：就地自愈一次再读（坏原件已留档在 rollback-kept/） */
    if (this.repairSave(slot)) {
      try { return this._normalizeSave(JSON.parse(fs.readFileSync(f, 'utf8')), slot, f); } catch (e) { return null; }
    }
    return null;
  }

  writeSave(slot, data, source = 'devtools') {
    const n = Number(slot);
    if (!(Number.isInteger(n) && n >= 1)) return null;

    /* ---- 存档回退检测 ----
       同一个机位、同一份存档（createdAt 相同）突然被写入一个「更早」的状态，
       说明游戏端读到了一份旧快照（旧窗口、旧 localStorage、找回存档等）。
       旧状态照样写进去，但先把它覆盖掉的这份原件原封不动留进 rollback-kept/ ——
       那个目录不参与滚动清理，不会被后面几十次自动保存挤掉。 */
    try {
      const prev = this.readSave(n);
      const pd = prev && prev.data;
      if (pd && pd.airline && data && data.airline && source === 'game' &&
          pd.createdAt && data.createdAt && String(pd.createdAt) === String(data.createdAt)) {
        const back = (Number(pd.hour) || 0) - (Number(data.hour) || 0);
        if (back > 24) {
          const keepDir = path.join(this.dataDir, 'rollback-kept');
          fs.mkdirSync(keepDir, { recursive: true });
          const keepFile = path.join(keepDir, `slot-${n}.${prev.updatedAt || Date.now()}.json`);
          if (!fs.existsSync(keepFile)) fs.copyFileSync(this.saveFile(n), keepFile);
          this.broadcast('save-rollback', {
            slot: n,
            fromDay: Math.floor((pd.hour || 0) / 24) + 1,
            toDay: Math.floor((data.hour || 0) / 24) + 1,
            hours: Math.round(back),
            fleet: Array.isArray(pd.fleet) ? pd.fleet.length : 0,
            cash: pd.cash || 0,
            kept: path.basename(keepFile)
          });
        }
      }
    } catch (e) {}

    const payload = { slot: n, updatedAt: Date.now(), source, data };
    this.writeJSON(this.saveFile(n), payload, true);
    this.broadcast('save', { slot: n, source, updatedAt: payload.updatedAt });
    return payload;
  }

  /**
   * 删除某个机位。删之前先留一份进 backups/，删完广播 save-deleted——
   * 游戏端删档时必须走这里，否则下次启动「后端补档」会把它又救回来。
   */
  deleteSave(slot) {
    const f = this.saveFile(slot);
    if (!fs.existsSync(f)) return { ok: false, msg: '该机位没有存档' };
    try {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      const bf = path.join(this.backupDir, `slot-${slot}.deleted.${Date.now()}.json`);
      this.writeJSON(bf, raw, false, false);
    } catch (e) {}
    fs.unlinkSync(f);
    this.broadcast('save-deleted', { slot: Number(slot), source: 'game' });
    return { ok: true };
  }

  /** 直接给某个存档发放一架飞机实例，字段与 State.makeAc 完全一致 */
  grantAircraft(slot, typeId, mode = 'own', op = 0) {
    const cat = this.getCatalog();
    const t = cat.aircraft.find(a => a.id === typeId);
    if (!t) return { ok: false, msg: '机型不存在：' + typeId };
    const raw = this.readSave(slot);
    if (!raw || !raw.data) return { ok: false, msg: '该机位还没有存档，请先在游戏里新建公司' };
    const d = raw.data;
    d.seq = d.seq || {};
    d.seq.ac = Number(d.seq.ac) || 1;
    const a = {
      uid: 'A' + (d.seq.ac++),
      type: t.id, mode: mode === 'lease' ? 'lease' : 'own', op: Math.max(0, Number(op) || 0),
      paint: null,
      cond: mode === 'lease' ? 100 : 92,
      hours: 0, cycles: 0, status: 'idle', routeId: null, flight: null,
      nextDep: (d.hour || 0) + 1.5,
      lease: mode === 'lease' ? t.lease : 0,
      age: 0, maintLeft: 100, engine: 100, delivered: Math.floor((d.hour || 0) / 24) + 1, spots: 0
    };
    d.fleet = Array.isArray(d.fleet) ? d.fleet : [];
    d.fleet.push(a);
    this.writeSave(slot, d, 'devtools-grant');
    return { ok: true, ac: a };
  }

  /** 删除飞机实例，并把它从航线分配中摘掉 */
  removeAircraft(slot, uid) {
    const raw = this.readSave(slot);
    if (!raw || !raw.data) return { ok: false, msg: '该机位还没有存档' };
    const d = raw.data;
    const before = (d.fleet || []).length;
    d.fleet = (d.fleet || []).filter(a => !a || a.uid !== uid);
    if ((d.fleet || []).length === before) return { ok: false, msg: '没有这架飞机：' + uid };
    (d.routes || []).forEach(r => {
      if (Array.isArray(r.aircraft)) r.aircraft = r.aircraft.filter(x => x !== uid);
    });
    this.writeSave(slot, d, 'devtools-remove');
    return { ok: true };
  }

  /**
   * 从 B 站导出的存档包导入。raw 是浏览器导出的 localStorage 键值对字典
   * （键名形如 ap_save_1 / ap_save_1_bak1 / ap_meta_1 / ap_saves_index）。
   * 只读取、解码 ap_save_N 主档，写出后端快照；原样保存整份 raw 供游戏端
   * 走原生存档路径恢复（备份、meta、索引一并还原）。写入前自动备份。
   */
  importBundle(raw, source = 'import') {
    if (!raw || typeof raw !== 'object') return { ok: false, msg: '存档包格式不对' };
    const imported = [];
    const allKeys = Object.keys(raw).filter(k => /^ap_/.test(k));
    if (!allKeys.length) return { ok: false, msg: '存档包里没有 ap_ 开头的存档键' };

    const slots = Object.keys(raw)
      .map(k => { const m = /^ap_save_(\d+)$/.exec(k); return m ? Number(m[1]) : 0; })
      .filter(n => Number.isInteger(n) && n >= 1)
      .sort((a, b) => a - b);
    for (const slot of slots) {
      const main = raw['ap_save_' + slot];
      if (main == null) continue;
      const data = decodeSave(main);
      const meta = (() => { try { return JSON.parse(raw['ap_meta_' + slot] || 'null'); } catch (e) { return null; } })();
      if (!data || !data.airline || typeof data.airline !== 'object') continue;
      /* 写入前备份现有快照；writeSave 内部会 broadcast('save')，
         游戏端收到后不会自动覆盖 localStorage（见 bridge 的 source 判断）。 */
      const out = this.writeSave(slot, data, source);
      imported.push({
        slot,
        name: data.airline.name || (meta && meta.name) || '',
        day: Math.floor((data.hour || 0) / 24) + 1,
        cash: data.cash || 0,
        fleetN: Array.isArray(data.fleet) ? data.fleet.length : 0,
        routesN: Array.isArray(data.routes) ? data.routes.length : 0,
        updatedAt: out.updatedAt
      });
    }
    if (!imported.length) return { ok: false, msg: '没有解析出任何有效存档（存档可能损坏或不是本游戏的）' };

    /* 把浏览器原始键值单独落一份，供游戏端走原生存档路径恢复 */
    this.writeJSON(path.join(this.dataDir, 'imported-raw.json'), {
      importedAt: Date.now(), source, keys: allKeys.length, localStorage: raw
    }, true);

    return { ok: true, imported, rawKeys: allKeys };
  }

  /** 导出后端现有存档为浏览器可导入的 JSON 包（本地版之间迁移用） */
  exportBundle() {
    const localStorage = {};
    for (const ent of this._slotEntries().entries) {
      const slot = ent.slot;
      const full = this.readSave(slot);
      if (!full || !full.data || !full.data.airline) continue;
      const d = full.data;
      localStorage['ap_save_' + slot] = JSON.stringify(d);
      localStorage['ap_meta_' + slot] = JSON.stringify({
        name: d.airline.name, code: d.airline.code, hq: d.airline.hq,
        livery: d.airline.livery, cash: d.cash,
        day: Math.floor((d.hour || 0) / 24) + 1,
        fleet: (d.fleet || []).length, routes: (d.routes || []).length,
        updatedAt: full.updatedAt || Date.now()
      });
    }
    return {
      format: 'airlines-projects-save-export', version: 1,
      exportedAt: Date.now(), source: { origin: 'local-backend' },
      slots: this.listSaves(), localStorage
    };
  }

  resetCatalog() {
    const base = extractBase(this.gameDir);
    const cat = {
      schemaVersion: 1, generatedFrom: 'game/js/data/aircraft_v5.1.2.js',
      generatedAt: Date.now(), updatedAt: Date.now(),
      aircraft: base.aircraft, art: base.art, catName: base.catName,
      tierRep: base.tierRep, tierName: base.tierName,
      hidden: []      /* 重置也清掉屏蔽表：面板删过的 mod 机型会重新出现 */
    };
    this.writeJSON(this.catalogFile, cat, true, true);
    this.broadcast('catalog', { aircraft: cat.aircraft.length, updatedAt: cat.updatedAt, reset: true });
    return cat;
  }

  /* ---------------- 本地演练开关：三连诱导 ----------------
     只持久化一个布尔状态，真正的解锁键由游戏窗口在自身 localStorage 里
     写入/回滚（见 bridge.js）。后端不碰玩家存档数据。 */
  getDevFlags() {
    const d = this.readJSON(this.devFile, null);
    return { sanlian: !!(d && d.sanlian), updatedAt: (d && d.updatedAt) || 0 };
  }

  setDevSanlian(on) {
    const next = { sanlian: !!on, updatedAt: Date.now() };
    this.writeJSON(this.devFile, next, false);
    this.broadcast('dev-sanlian', { on: next.sanlian, updatedAt: next.updatedAt });
    return next;
  }

  /* ---------------- 本地账号 + 本地云 ----------------
     账号只是「身份名 + 一个隔离的云键池」，不接 B 站、不校验密码、
     不联网。登录后游戏端的本地 toy 垫片把所有关注/三连检测与云存档
     读写都指向这里；每个账号一个独立键池，互不串档。
     删除账号会先备份键池与账号表，符合玩家数据可回滚的要求。 */
  readAccounts() {
    const a = this.readJSON(this.accountsFile, null);
    if (!a || typeof a !== 'object') return { version: 1, current: '', accounts: {} };
    a.accounts = (a.accounts && typeof a.accounts === 'object') ? a.accounts : {};
    a.current = typeof a.current === 'string' ? a.current : '';
    return a;
  }

  /** 账号名 → 安全文件名（小写十六进制哈希），避免路径穿越和非法字符 */
  cloudFile(name) {
    const crypto = require('crypto');
    const h = crypto.createHash('sha256').update(String(name)).digest('hex').slice(0, 24);
    return path.join(this.cloudDir, 'cloud-' + h + '.json');
  }

  listAccounts() {
    const a = this.readAccounts();
    return {
      current: a.current,
      accounts: Object.keys(a.accounts).map(name => {
        const f = this.cloudFile(name);
        const pool = fs.existsSync(f) ? this.readJSON(f, {}) : {};
        const keys = Object.keys(pool || {});
        return {
          name,
          createdAt: a.accounts[name].createdAt || 0,
          lastLogin: a.accounts[name].lastLogin || 0,
          keyCount: keys.length,
          bytes: keys.reduce((s, k) => s + String(pool[k] || '').length, 0)
        };
      }).sort((x, y) => (y.lastLogin || 0) - (x.lastLogin || 0))
    };
  }

  login(name) {
    name = String(name == null ? '' : name).trim();
    if (!name) return { ok: false, msg: '账号名不能为空' };
    if (name.length > 40) return { ok: false, msg: '账号名最多 40 个字符' };
    if (/[\\/:*?"<>|\r\n]/.test(name)) return { ok: false, msg: '账号名含有非法字符' };
    const a = this.readAccounts();
    if (!a.accounts[name]) a.accounts[name] = { createdAt: Date.now(), lastLogin: 0 };
    a.accounts[name].lastLogin = Date.now();
    a.current = name;
    /* 账号表很敏感：切换登录会改 current，先留备份 */
    this.writeJSON(this.accountsFile, a, true);
    /* 确保键池文件存在 */
    const f = this.cloudFile(name);
    if (!fs.existsSync(f)) this.writeJSON(f, {}, false);
    this.broadcast('account', { event: 'login', name, updatedAt: Date.now() });
    return { ok: true, name, accounts: this.listAccounts() };
  }

  logout() {
    const a = this.readAccounts();
    const prev = a.current;
    a.current = '';
    this.writeJSON(this.accountsFile, a, false);
    this.broadcast('account', { event: 'logout', name: prev, updatedAt: Date.now() });
    return { ok: true };
  }

  deleteAccount(name) {
    name = String(name == null ? '' : name).trim();
    const a = this.readAccounts();
    if (!a.accounts[name]) return { ok: false, msg: '没有这个账号' };
    /* 删除前备份账号表与该账号的整个云键池 */
    if (fs.existsSync(this.accountsFile)) this.backup(this.accountsFile);
    const f = this.cloudFile(name);
    if (fs.existsSync(f)) {
      const ts = Date.now();
      const target = path.join(this.backupDir, `cloud-${name.replace(/[^\w\u4e00-\u9fa5-]/g, '_')}.${ts}.json`);
      try { fs.copyFileSync(f, target); } catch (e) { console.warn('[cloud backup failed]', e.message); }
      fs.unlinkSync(f);
    }
    delete a.accounts[name];
    if (a.current === name) a.current = '';
    this.writeJSON(this.accountsFile, a, false);
    this.broadcast('account', { event: 'delete', name, updatedAt: Date.now() });
    return { ok: true, name };
  }

  cloudPool() {
    const a = this.readAccounts();
    if (!a.current || !a.accounts[a.current]) return null;
    return { name: a.current, file: this.cloudFile(a.current) };
  }

  /** 读取云键（对应 toy.getCloudStorage）。未登录返回 null。 */
  cloudGet(keys) {
    const pool = this.cloudPool();
    if (!pool) return null;
    const all = fs.existsSync(pool.file) ? (this.readJSON(pool.file, {}) || {}) : {};
    if (!Array.isArray(keys)) return all;
    const out = {};
    keys.forEach(k => { if (Object.prototype.hasOwnProperty.call(all, k)) out[k] = all[k]; });
    return out;
  }

  /** 写入云键（对应 toy.setCloudStorage）。写入前备份键池。 */
  cloudSet(items) {
    const pool = this.cloudPool();
    if (!pool) return { ok: false, err: '未登录本地账号' };
    if (!items || typeof items !== 'object' || Array.isArray(items)) return { ok: false, err: '参数错误' };
    const all = fs.existsSync(pool.file) ? (this.readJSON(pool.file, {}) || {}) : {};
    let n = 0;
    Object.keys(items).forEach(k => {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(k) || k.indexOf('__') === 0) return;
      all[k] = String(items[k]); n++;
    });
    this.writeJSON(pool.file, all, true);
    return { ok: true, written: n, total: Object.keys(all).length };
  }

  /** 删除云键（对应 toy.removeCloudStorage）。删除前备份键池。 */
  cloudDel(keys) {
    const pool = this.cloudPool();
    if (!pool) return { ok: false, err: '未登录本地账号' };
    if (!Array.isArray(keys) || !keys.length) return { ok: true, removed: 0 };
    const all = fs.existsSync(pool.file) ? (this.readJSON(pool.file, {}) || {}) : {};
    let n = 0;
    keys.forEach(k => { if (Object.prototype.hasOwnProperty.call(all, k)) { delete all[k]; n++; } });
    if (n) this.writeJSON(pool.file, all, true);
    return { ok: true, removed: n, total: Object.keys(all).length };
  }

  cloudInfo() {
    const pool = this.cloudPool();
    if (!pool) return { loggedIn: false, name: '' };
    const all = fs.existsSync(pool.file) ? (this.readJSON(pool.file, {}) || {}) : {};
    const keys = Object.keys(all);
    return {
      loggedIn: true, name: pool.name, keyCount: keys.length,
      bytes: keys.reduce((s, k) => s + String(all[k] || '').length, 0),
      keys: keys.slice(0, 200)
    };
  }
}

module.exports = { Store, clone };
