/* ============================================================================
   Airlines Projects · B 站存档导出脚本（浏览器控制台用）
   ----------------------------------------------------------------------------
   作用：把当前游戏页面 localStorage 里的全部存档，导出成一个 .json 文件下载。
        导出的文件可直接用本地学习版「开发者面板 → 存档迁移」导入。

   使用方法（电脑浏览器）：
     1. 在 B 站打开游戏，等标题页/机队页确认存档已经读出来。
        · 网页版玩的：存档就在本页 localStorage，直接下一步。
        · 若本机是空的（换设备/清过缓存）：先在标题页点「云端存档」→ 恢复，
          等存档落到本机后再导出。
     2. 按 F12 打开开发者工具 → Console（控制台）。
        · 如果提示「当前页面没有存档」，看控制台下拉框是不是选到了
          bilibili.com 外层页面 —— 存档在内层游戏 iframe 里，
          请切换到游戏 iframe 的上下文，或直接新标签页打开：
          https://www.bilibilitoy.com/toy/Airlines-Projects/index.html
     3. 把本文件全部内容复制粘贴进控制台，回车。
     4. 浏览器会下载一个 ap-save-日期.json，妥善保存，这就是你的存档备份。

   说明：脚本只读取 localStorage、只生成下载，不会修改或删除任何存档。
   ============================================================================ */
(function () {
  'use strict';

  /* ---------- 内嵌 LZW 解压（取自游戏 pack_v5.1.2.js，仅用来生成可读预览） ---------- */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var R64 = {};
  for (var i = 0; i < B64.length; i++) R64[B64.charAt(i)] = i;

  function fromB64(s) {
    var out = [], buf = 0, bits = 0, v;
    for (var i = 0; i < s.length; i++) {
      v = R64[s.charAt(i)];
      if (v === undefined) continue;
      buf = (buf << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xFF); }
    }
    return out;
  }
  function readVar(a, p) {
    var n = 0, sh = 0, b;
    do { b = a[p.i++]; n |= (b & 0x7F) << sh; sh += 7; } while (b & 0x80);
    return n;
  }
  var _dp = null, _db = null;
  function lzwDec(codes) {
    var n = codes.length;
    if (!n || codes[0] > 255) return [];
    if (!_dp || _dp.length < (1 << 16)) {
      _dp = new Int32Array(1 << 16); _db = new Uint8Array(1 << 16);
    }
    var pre = _dp, byt = _db, i;
    for (i = 0; i < 256; i++) { pre[i] = -1; byt[i] = i; }
    var next = 256, prev = codes[0], out = [codes[0]];
    var buf = new Uint8Array(1 << 16);
    for (i = 1; i < n; i++) {
      var c = codes[i], cnt = 0, p, firstByte;
      if (c < next || c === next) {
        p = (c < next) ? c : prev;
        while (p !== -1) { buf[cnt++] = byt[p]; p = pre[p]; if (cnt >= 65536) return []; }
        firstByte = buf[cnt - 1];
        if (c < next) {
          while (cnt > 0) out.push(buf[--cnt]);
        } else {
          var total = cnt;
          for (var q = 0; q < total; q++) out.push(buf[total - 1 - q]);
          out.push(firstByte);
        }
        if (next < (1 << 16)) { pre[next] = prev; byt[next] = firstByte; next++; }
      } else return [];
      prev = c;
    }
    return out;
  }
  function bytesToUtf8(a) {
    var s = '', i = 0, c;
    while (i < a.length) {
      c = a[i++];
      if (c < 0x80) s += String.fromCharCode(c);
      else if (c < 0xE0) s += String.fromCharCode(((c & 31) << 6) | (a[i++] & 63));
      else if (c < 0xF0) s += String.fromCharCode(((c & 15) << 12) | ((a[i++] & 63) << 6) | (a[i++] & 63));
      else {
        var cp = ((c & 7) << 18) | ((a[i++] & 63) << 12) | ((a[i++] & 63) << 6) | (a[i++] & 63);
        cp -= 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
      }
    }
    return s;
  }
  function unzip(b64) {
    try {
      var a = fromB64(String(b64 || '')), p = { i: 0 }, codes = [];
      while (p.i < a.length) codes.push(readVar(a, p));
      return bytesToUtf8(lzwDec(codes));
    } catch (e) { return null; }
  }
  function decode(raw) {
    if (raw == null) return null;
    var v;
    try { v = (typeof raw === 'string') ? JSON.parse(raw) : raw; } catch (e) { return null; }
    if (!v || typeof v !== 'object') return null;
    if (v.__z === 1 && typeof v.s === 'string') {
      var txt = unzip(v.s);
      if (!txt) return null;
      try { v = JSON.parse(txt); } catch (e) { return null; }
    }
    return v;
  }

  /* ---------- 1. 读取所有 ap_ 前缀的 localStorage 键（原样保留） ---------- */
  var raw = {}, keys = [];
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf('ap_') === 0) { keys.push(k); raw[k] = localStorage.getItem(k); }
    }
  } catch (e) {
    console.error('[存档导出] 读取 localStorage 失败：', e);
    return;
  }
  keys.sort();

  /* ---------- 1b. 兜底：localStorage 为空时走游戏自己的 Save 接口 ----------
     游戏除了 localStorage 还有一层 IndexedDB 镜像（防平台清缓存）。
     实测：部分环境下 localStorage 被平台清空、存档只从镜像恢复进内存，
     这时直接读 localStorage 会拿到 0 个键。Save.read(slot) 是游戏自己的读档
     入口，能自动处理镜像与解压，因此这里用它补齐。 */
  if (!keys.length && window.Save && typeof Save.read === 'function') {
    try {
      var ids = [];
      try { ids = (typeof Save.slotIds === 'function' ? Save.slotIds() : []) || []; } catch (eS) {}
      if (!ids.length) ids = [1, 2, 3];
      ids.slice().sort(function (a, b) { return a - b; }).forEach(function (s0) {
        var rr = null;
        try { rr = Save.read(s0); } catch (eR) {}
        if (rr && rr.data) {
          var kk = 'ap_save_' + s0;
          raw[kk] = JSON.stringify(rr.data);
          keys.push(kk);
        }
      });
      keys.sort();
      if (keys.length) console.log('[存档导出] localStorage 为空，已通过 Save.read() 从镜像读出 ' + keys.length + ' 个机位');
    } catch (e2) {
      console.warn('[存档导出] Save.read 兜底失败：' + e2.message);
    }
  }

  if (!keys.length) {
    console.warn('[存档导出] 当前页面没有找到 ap_ 开头的存档键。');
    console.warn('[存档导出] 游戏存档在内层 iframe（bilibilitoy.com）。请把控制台上下文切到游戏 iframe，');
    console.warn('[存档导出] 或新标签页打开 https://www.bilibilitoy.com/toy/Airlines-Projects/index.html 后重试。');
    return;
  }

  /* ---------- 2. 生成可读预览（解压成功才写，失败留空不影响导出） ---------- */
  var slots = [], seen = {};
  Object.keys(raw).forEach(function (k) {
    var mm = /^ap_save_(\d+)$/.exec(k);
    if (!mm) return;
    var s = +mm[1];
    if (seen[s]) return;
    seen[s] = 1;
    var rawMain = raw[k];
    if (rawMain == null) { slots.push({ slot: s, hasSave: false }); return; }
    var d = decode(rawMain);
    if (!d || !d.airline) {
      slots.push({ slot: s, hasSave: true, broken: true });
      return;
    }
    var meta = null;
    try { meta = JSON.parse(raw['ap_meta_' + s] || 'null'); } catch (e) {}
    slots.push({
      slot: s, hasSave: true,
      name: d.airline.name || (meta && meta.name) || '',
      code: d.airline.code || (meta && meta.code) || '',
      day: Math.floor((d.hour || 0) / 24) + 1,
      cash: d.cash || 0,
      fleetN: (d.fleet || []).length,
      routesN: (d.routes || []).length,
      updatedAt: d.updatedAt || (meta && meta.updatedAt) || 0
    });
  });
  slots.sort(function (a, b) { return a.slot - b.slot; });

  /* ---------- 3. 组装导出包 ---------- */
  var pkg = {
    format: 'airlines-projects-save-export',
    version: 1,
    exportedAt: Date.now(),
    source: {
      origin: location.origin,
      href: location.href,
      ua: navigator.userAgent
    },
    slots: slots,
    localStorage: raw
  };

  /* ---------- 4. 下载为 JSON 文件 ---------- */
  function stamp() {
    var d = new Date(), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  try {
    var text = JSON.stringify(pkg, null, 2);
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'ap-save-' + stamp() + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try {
        if (a.parentNode) a.parentNode.removeChild(a);
        else if (typeof a.remove === 'function') a.remove();
      } catch (e) {}
    }, 1000);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    window.__AP_SAVE_EXPORT__ = pkg;
    console.log('[存档导出] 完成，已下载 ap-save-' + stamp() + '.json');
    slots.forEach(function (x) {
      if (!x.hasSave) return;
      console.log('[存档导出] 机位 ' + x.slot + '：' +
        (x.broken ? '存档无法解析' : (x.name + ' · 第' + x.day + '天 · 机队' + x.fleetN + '架')));
    });
  } catch (e) {
    console.error('[存档导出] 生成下载失败：', e);
    console.log('[存档导出] 可手动复制下面对象的 JSON：window.__AP_SAVE_EXPORT__');
    window.__AP_SAVE_EXPORT__ = pkg;
  }
})();
