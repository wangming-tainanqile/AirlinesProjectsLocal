'use strict';

/**
 * 便携目录首次迁移用的合并工具。
 *
 * 原则（玩家数据安全优先）：
 *   1) 绝不覆盖目标目录里已存在的同名文件 —— 目标多半是玩家在便携端玩出来的新进度；
 *   2) 内容完全相同（sha256 一致）视为重复，跳过，避免每次重建 .Airlines 都把备份灌满；
 *   3) 内容不同则记为冲突并保留目标，原件留在源目录，不删不改名；
 *   4) 可选 limit 只取最近 N 个文件，按 mtime 倒序，防止一次性复制几十份旧备份。
 *
 * 本模块不删除任何文件，也不修改任何源目录。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function hashFile(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (e) {
    return null;
  }
}

/**
 * 把 srcDir 下的文件合并进 dstDir。
 * @param {string} srcDir 源目录（只读）
 * @param {string} dstDir 目标目录
 * @param {{filter?: RegExp|Function, limit?: number}} opts
 * @returns {{copied:number, skipped:number, conflicts:number, limited:number, errors:number, actions:Array}}
 */
function mergeDirectory(srcDir, dstDir, opts) {
  opts = opts || {};
  const out = { copied: 0, skipped: 0, conflicts: 0, limited: 0, errors: 0, actions: [] };
  let names;
  try { names = fs.readdirSync(srcDir); } catch (e) { return out; }

  let entries = names.map((name) => {
    const from = path.join(srcDir, name);
    try { return { name, from, mtime: fs.statSync(from).mtimeMs }; } catch (e) { return null; }
  }).filter(Boolean);

  if (opts.filter) {
    const passes = typeof opts.filter === 'function' ? opts.filter : (n) => opts.filter.test(n);
    entries = entries.filter((e) => passes(e.name));
  }

  if (opts.limit > 0 && entries.length > opts.limit) {
    entries.sort((a, b) => b.mtime - a.mtime);
    out.limited = entries.length - opts.limit;
    entries = entries.slice(0, opts.limit);
  }

  try { fs.mkdirSync(dstDir, { recursive: true }); } catch (e) { return out; }

  // 目标已有文件的哈希集合：一份按名字、一份按内容，兼顾「同名不同内容」与「异名同内容」。
  const dstByName = new Map();
  const dstByHash = new Set();
  try {
    for (const name of fs.readdirSync(dstDir)) {
      const h = hashFile(path.join(dstDir, name));
      dstByName.set(name, h);
      if (h) dstByHash.add(h);
    }
  } catch (e) {}

  for (const e of entries) {
    const to = path.join(dstDir, e.name);
    const srcHash = hashFile(e.from);

    if (fs.existsSync(to)) {
      if (srcHash && srcHash === dstByName.get(e.name)) {
        out.skipped++;
        out.actions.push({ name: e.name, action: 'duplicate' });
      } else {
        // 同名但内容不同：保留目标，绝不覆盖
        out.conflicts++;
        out.actions.push({ name: e.name, action: 'kept-target' });
      }
      continue;
    }

    // 异名同内容（例如备份被复制过两次、时间戳不同）：也跳过
    if (srcHash && dstByHash.has(srcHash)) {
      out.skipped++;
      out.actions.push({ name: e.name, action: 'duplicate' });
      continue;
    }

    try {
      fs.copyFileSync(e.from, to);
      // 保留源文件时间戳，便于下次按 mtime 取最近 N 份
      try { fs.utimesSync(to, e.mtime / 1000, e.mtime / 1000); } catch (err) {}
      if (srcHash) dstByHash.add(srcHash);
      dstByName.set(e.name, srcHash);
      out.copied++;
      out.actions.push({ name: e.name, action: 'copied' });
    } catch (err) {
      out.errors++;
      out.actions.push({ name: e.name, action: 'error', error: err.message });
    }
  }
  return out;
}

module.exports = { hashFile, mergeDirectory };
