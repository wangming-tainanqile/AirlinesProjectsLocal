'use strict';

/**
 * 孤儿存档找回（便携模式专用）。
 *
 * 便携版的存档跟着 exe 走：exe 换了目录，新生成的 .Airlines/ 就是空白的，
 * 玩家看到的就是「存档没了」——实际文件还在旧目录里躺着。
 * 这里只做一件事：本目录没有真档时，去 exe 同级的其它目录、项目根、旧 APPDATA
 * 找一套最新的，**只复制、不覆盖、不删除源文件**。
 *
 * 独立成模块是为了能脱离 Electron 直接自检（scripts/verify.js）。
 */

const fs = require('fs');
const path = require('path');
const { mergeDirectory } = require('../backend/migrate-util');

const SLOT_RE = /^slot-\d+\.json$/;

/* 一个机位文件算「真档」的标准：能解析、有 airline.name。
   空机位（新建后没开局的 173 字节文件）不算，否则永远认为「已经有档」。 */
function readSlotMeta(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const d = j && (j.data || j);
    if (!d || typeof d !== 'object' || !d.airline || !d.airline.name) return null;
    return {
      at: Number(j.updatedAt || d.updatedAt || 0) || fs.statSync(file).mtimeMs,
      data: d
    };
  } catch (e) { return null; }
}

function scanSaveSet(dir) {
  const sd = path.join(dir, 'saves');
  let names = [];
  try { names = fs.readdirSync(sd).filter(n => SLOT_RE.test(n)); } catch (e) { return null; }
  let best = 0, count = 0, airline = '';
  for (const n of names) {
    const m = readSlotMeta(path.join(sd, n));
    if (!m) continue;
    count++;
    if (m.at > best) { best = m.at; airline = m.data.airline.name || ''; }
  }
  return count ? { dir: path.resolve(dir), at: best, count, airline } : null;
}

function candidateSaveDirs(opt) {
  const o = opt || {};
  const out = [], seen = new Set();
  const add = (d) => {
    if (!d) return;
    const k = path.resolve(d).toLowerCase();
    if (seen.has(k)) return;
    seen.add(k); out.push(path.resolve(d));
  };
  add(o.dataDir);
  add(o.portableRoot);
  /* 同级目录里的 .Airlines：升级时新 exe 解在 dist_pkg、进度还在 dist 的典型情况 */
  try {
    const parent = path.dirname(o.exeDir);
    for (const name of fs.readdirSync(parent)) {
      const p = path.join(parent, name);
      try { if (fs.statSync(p).isDirectory()) add(path.join(p, '.Airlines')); } catch (e) {}
    }
  } catch (e) {}
  add(path.join(o.root || '', '.Airlines'));
  add(o.legacyUserData ? path.join(o.legacyUserData, 'data') : '');
  return out;
}

/**
 * @returns {null | {from,airline,at,count,saves,backups,profile,skipped,conflicts,limited}}
 *          返回 null 表示本目录已有真档、或一个候选都没有（调用方据此决定是否提示）
 */
function adopt(opt) {
  const o = opt || {};
  if (!o.dataDir) return null;
  if (scanSaveSet(o.dataDir)) return null;              // 已有进度：绝不再掺别的档
  let best = null;
  for (const d of candidateSaveDirs(o)) {
    if (d === path.resolve(o.dataDir)) continue;
    const s = scanSaveSet(d);
    if (s && (!best || s.at > best.at)) best = s;
  }
  if (!best) return null;

  const report = {
    from: best.dir, airline: best.airline, at: best.at, count: best.count,
    saves: 0, backups: 0, profile: false, skipped: 0, conflicts: 0, limited: 0
  };
  try {
    const s = mergeDirectory(path.join(best.dir, 'saves'), path.join(o.dataDir, 'saves'), { filter: SLOT_RE });
    report.saves = s.copied; report.skipped += s.skipped; report.conflicts += s.conflicts;

    const k = mergeDirectory(path.join(best.dir, 'rollback-kept'), path.join(o.dataDir, 'rollback-kept'));
    report.skipped += k.skipped;

    const b = mergeDirectory(path.join(best.dir, 'backups'), path.join(o.dataDir, 'backups'), {
      limit: Number(o.maxBackups) || 30
    });
    report.backups = b.copied; report.skipped += b.skipped; report.limited += b.limited;

    for (const f of ['catalog.json', 'dev-flags.json', 'accounts.json', 'imported-raw.json']) {
      const from = path.join(best.dir, f), to = path.join(o.dataDir, f);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        try { fs.copyFileSync(from, to); } catch (e) {}
      }
    }
    /* 浏览器存储只在目标还没有时补，避免盖掉新目录里已写进去的键 */
    const profDest = path.join(o.portableRoot || o.dataDir, 'profile');
    for (const sub of ['Local Storage', 'IndexedDB']) {
      const from = path.join(best.dir, 'profile', sub), to = path.join(profDest, sub);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      try { fs.cpSync(from, to, { recursive: true }); report.profile = true; } catch (e) {}
    }
  } catch (e) {
    report.error = e.message;
  }
  return report.saves ? report : null;
}

module.exports = { readSlotMeta, scanSaveSet, candidateSaveDirs, adopt };
