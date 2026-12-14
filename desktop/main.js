'use strict';

/**
 * Electron 主进程：
 *  - 内嵌启动本地后端（127.0.0.1，动态端口）
 *  - 默认只打开游戏端；开发者面板按需从菜单打开（不默认弹窗）
 *  - 两端通过同一个本地 HTTP/SSE 服务同步数据
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { createServer } = require('../backend');
const { mergeDirectory } = require('../backend/migrate-util');

const root = path.resolve(__dirname, '..');
const devMode = !app.isPackaged;

/* ---------------- 数据目录（v1.0.8：便携优先） ----------------
   目标：存档跟着 exe 走 —— exe 同目录下生成 .Airlines/
         .Airlines/saves/slot-N.json    后端快照（权威）
         .Airlines/backups/             每次写入前的轮转备份
         .Airlines/rollback-kept/       回退拦截保留的原件
         .Airlines/profile/             Chromium 的 localStorage / IndexedDB
   4) .Airlines/mods/<id>/manifest.json  机型 mod（只读数据 + 造型，不执行 JS）；
      扫描合并由 backend/mods.js 负责，菜单「数据 → 打开 mods 目录」可直接放文件进去。
   三个必须踩准的点：
   1) target=portable 会把程序解压到 %TEMP% 再跑，path.dirname(process.execPath)
      指向的是临时目录（不是 exe 所在目录），必须用启动器注入的
      PORTABLE_EXECUTABLE_DIR —— 否则会往 Temp 里写，用户根本找不到；
   2) app.setPath('userData', ...) 必须在 app.whenReady() 之前调用，
      否则 Chromium 已经按旧路径把 leveldb 打开了；
   3) exe 放在 Program Files 或只读介质时目录不可写，必须自动退回 %APPDATA%，
      不能硬写（否则启动即崩，而且玩家以为存档丢了）。
   AP_DATA_DIR 仍然最高优先级；AP_FORCE_APPDATA=1 可强制回到旧的 APPDATA 方案。 */
const legacyUserData = app.getPath('userData');   // v1.0.7 及以前的数据位置，迁移时要用
const exeDir = process.env.PORTABLE_EXECUTABLE_DIR ||
  (devMode ? root : path.dirname(process.execPath));

function probeWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, '.probe-' + process.pid);
    fs.writeFileSync(f, '1');
    fs.unlinkSync(f);
    return true;
  } catch (e) { return false; }
}

const portableRoot = path.join(exeDir, '.Airlines');
const forceAppData = String(process.env.AP_FORCE_APPDATA || '') === '1';
const forcePortable = String(process.env.AP_FORCE_PORTABLE || '') === '1';   // 开发时也能验证便携分支
const wantPortable = !forceAppData && (forcePortable || !devMode);

let dataSource = 'appdata';           // 'env' | 'dev' | 'portable' | 'appdata'
let dataDir = '';
let portableOk = false;

if (process.env.AP_DATA_DIR) {
  dataDir = process.env.AP_DATA_DIR;
  dataSource = 'env';
} else if (wantPortable && probeWritable(portableRoot)) {
  portableOk = true;
  dataDir = portableRoot;
  dataSource = 'portable';
  /* Chromium 那半边（localStorage / IndexedDB / Cache）也搬到 exe 旁边，
     这样整个 U 盘拷走就是完整存档。必须在 whenReady 之前。 */
  try {
    app.setPath('userData', path.join(portableRoot, 'profile'));
    try { app.setPath('sessionData', path.join(portableRoot, 'profile')); } catch (e) {}
  } catch (e) { console.log('[data] setPath 失败，浏览器存储仍留在 APPDATA：' + e.message); }
} else if (devMode) {
  dataDir = path.join(root, 'data');
  dataSource = 'dev';
} else {
  dataDir = path.join(legacyUserData, 'data');
  dataSource = 'appdata';
}

/* 首次启用便携目录时，把旧 APPDATA 里的存档与浏览器存储搬过来。
   只复制、不删除、目标已有文件一律保留（哪怕源更新）—— 迁出问题最多是多一份副本，不会覆盖玩家进度。
   v1.0.12：备份按 sha256 去重，且只迁最近 MAX_MIGRATED_BACKUPS 份，避免重建 .Airlines 时灌入几十份重复备份。 */
const MAX_MIGRATED_BACKUPS = 30;
let migrationNote = null;
function migrateToPortable() {
  if (!portableOk) return;
  const report = { saves: 0, backups: 0, profile: false, catalog: false, skipped: 0, conflicts: 0, limited: 0 };
  const legacyData = path.join(legacyUserData, 'data');
  try {
    // 存档：只补缺失的机位；目标已有的 slot-N 绝不覆盖（便携端进度优先）
    const s = mergeDirectory(path.join(legacyData, 'saves'), path.join(dataDir, 'saves'), {
      filter: /^slot-\d+\.json$/
    });
    report.saves = s.copied; report.skipped += s.skipped; report.conflicts += s.conflicts;

    // 回退拦截原件：保留全部（体量小、价值高）
    const k = mergeDirectory(path.join(legacyData, 'rollback-kept'), path.join(dataDir, 'rollback-kept'));
    report.skipped += k.skipped; report.conflicts += k.conflicts;

    // 轮转备份：按哈希去重 + 只取最近 N 份
    const b = mergeDirectory(path.join(legacyData, 'backups'), path.join(dataDir, 'backups'), {
      limit: MAX_MIGRATED_BACKUPS
    });
    report.backups = b.copied; report.skipped += b.skipped;
    report.conflicts += b.conflicts; report.limited += b.limited;

    // 目录级小文件：只在目标不存在时复制
    for (const f of ['catalog.json', 'dev-flags.json', 'accounts.json', 'imported-raw.json']) {
      const from = path.join(legacyData, f), to = path.join(dataDir, f);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        try { fs.copyFileSync(from, to); if (f === 'catalog.json') report.catalog = true; } catch (e) {}
      }
    }
    /* 浏览器存储：leveldb 拷贝可能不完整，但游戏端有 restoreLocalSaves() 兜底，
       所以这里失败不影响读档，只是少了「原始 localStorage 键」这层保险。 */
    const profDest = path.join(portableRoot, 'profile');
    for (const sub of ['Local Storage', 'IndexedDB']) {
      const from = path.join(legacyUserData, sub), to = path.join(profDest, sub);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      try { fs.cpSync(from, to, { recursive: true }); report.profile = true; } catch (e) {}
    }
  } catch (e) { console.log('[migrate] 迁移失败（不影响启动）：' + e.message); }
  if (report.saves || report.backups || report.profile || report.skipped) {
    console.log('[migrate] 已从 APPDATA 迁入口袋存档：机位 ' + report.saves + '、备份 ' +
      report.backups + '、浏览器存储 ' + (report.profile ? '已复制' : '跳过') +
      '；去重跳过 ' + report.skipped + '、保留目标 ' + report.conflicts +
      '、旧备份留源 ' + report.limited);
    migrationNote = report;
  }
}

/* ---------------- 孤儿存档找回（v1.0.17） ----------------
   便携模式的存档跟着 exe 走：exe 换一个目录，新的 .Airlines 就是空白的 ——
   玩家看到的就是「存档没了」。把新包解到 dist_pkg、实际还在 dist 里玩，一升级就正好踩这个坑。
   具体扫描/合并逻辑在 desktop/adopt.js（可脱离 Electron 自检），这里只做接线。 */
const adoptLib = require('./adopt');
let orphanNote = null;

function adoptOpts() {
  return { dataDir, portableRoot, exeDir, root, legacyUserData, maxBackups: MAX_MIGRATED_BACKUPS };
}
function candidateSaveDirs() { return adoptLib.candidateSaveDirs(adoptOpts()); }
function scanSaveSet(dir) { return adoptLib.scanSaveSet(dir); }

function adoptOrphanSaves() {
  if (!portableOk) return;
  const r = adoptLib.adopt(adoptOpts());
  if (!r) return;
  orphanNote = r;
  console.log('[adopt] 已找回存档：' + r.from + ' → ' + dataDir +
    '（机位 ' + r.saves + '、备份 ' + r.backups + '、航司 ' + r.airline + '）');
}

/* mods 目录先建好：把 <id>/manifest.json 丢进去，重扫即在游戏里生效。
   扫描/校验/合并都在 backend/mods.js，这里只负责保证目录存在。 */
const modsDir = path.join(dataDir, 'mods');
try { fs.mkdirSync(modsDir, { recursive: true }); } catch (e) {}

/* 往 mods/ 放一张速查卡：玩家打开目录就知道该放什么格式。
   已存在就跳过 —— 留给玩家自己改，别每次启动覆盖。 */
const MODS_QUICKSTART = [
  '# 机型 mod 速查',
  '',
  '每个 mod 一个子目录，结构：',
  '',
  '    mods/<mod-id>/',
  '      manifest.json    必需',
  '      aircraft.json    机型数组（也可把数组直接写进 manifest.aircraft）',
  '      preview.html     可选，自带预览页',
  '',
  '最小 manifest.json：',
  '',
  '    {',
  '      "schemaVersion": 1,',
  '      "id": "hello",',
  '      "name": "我的机型包",',
  '      "version": "1.0.0",',
  '      "author": "你的名字",',
  '      "aircraft": "aircraft.json"',
  '    }',
  '',
  '机型字段（与开发者面板一致，缺省项自动补齐）：',
  '  id / name / short / mfr / cat / seats / range / speed / fuel / price /',
  '  lease / upkeep / runway / year / tier / len / dia / fin / eng / mount / note / art',
  '',
  '  cat 只能是 rjet | prop | narrow | wide | jumbo | cargo | super',
  '  tier 0-3，对应声望门槛 [0, 12, 32, 58]',
  '  art 写造型参数，例如 { "nose": "round", "wingPos": 0.35, "highWing": true }',
  '',
  '放好之后：菜单「数据 → 重新扫描 mods」，游戏里立刻出现，不用重开。',
  '',
  '注意：mod 只承载数据 + 造型 + 文案，不执行任何 JS。',
  '卸载 = 删掉整个 mod 文件夹；存档里的飞机不会丢，只会显示为未知机型。',
  '',
  '完整开发手册见项目内 examples/mods/README.md。',
  ''
].join('\n');
try {
  const quick = path.join(modsDir, 'README.md');
  /* 开发模式不写：项目 data/ 里的文件会进版本库，仓库本身已有完整手册 */
  if (!devMode && !fs.existsSync(quick)) fs.writeFileSync(quick, MODS_QUICKSTART, 'utf8');
} catch (e) { console.log('[mods] 速查卡写入失败（不影响启动）：' + e.message); }

const DATA_SOURCE_TEXT = {
  env: '环境变量 AP_DATA_DIR 指定',
  dev: '开发模式（项目内 data/）',
  portable: '便携模式（exe 同目录 .Airlines/）',
  appdata: forceAppData ? 'APPDATA（AP_FORCE_APPDATA=1 强制）'
    : (wantPortable ? 'APPDATA（exe 目录不可写，已自动回退）' : 'APPDATA（旧方案）')
};

let server = null, port = 0;
let gameWin = null, devWin = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  /* 旧实例还在跑：新进程拿不到锁。必须在这里把话说清楚，
     否则双击新 exe 会「什么都没发生」，用户以为更新没生效。 */
  app.whenReady().then(() => {
    try {
      dialog.showMessageBoxSync({
        type: 'info', title: '已有实例在运行',
        message: '已经有一个「航司企划」在运行了。',
        detail: '请先在任务管理器里结束旧的「Airlines Projects 本地学习版」进程，' +
          '再双击这次的新版本，否则运行的仍然是旧代码（看起来就像「更新没生效」）。'
      });
    } catch (e) {}
    app.quit();
  });
} else {
  app.on('second-instance', () => {
    if (gameWin) { if (gameWin.isMinimized()) gameWin.restore(); gameWin.focus(); }
    /* 常见误解：双击了新的 exe，但旧实例还占着单实例锁，新进程直接退出，
       看到的其实还是旧窗口、旧版本。这里明确提示一句。 */
    popup({
      type: 'info', title: '已有一个实例在运行',
      message: '已在运行中，已为你切换到现有窗口。',
      detail: '如果你刚换了新版 exe，请先在任务管理器里结束旧的「Airlines Projects 本地学习版」进程，' +
        '再启动新版本，否则运行的仍然是旧的代码。'
    });
  });
}

function url(p) { return `http://127.0.0.1:${port}${p}`; }

/* 游戏端：启动时唯一的窗口 */
function createGameWindow() {
  if (gameWin) {
    if (gameWin.isMinimized()) gameWin.restore();
    gameWin.focus();
    return gameWin;
  }
  gameWin = new BrowserWindow({
    title: '航司企划 Airlines Projects · 本地学习版',
    width: 1320, height: 860, minWidth: 900, minHeight: 620,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: false }
  });
  gameWin.loadURL(url('/game/index.html'));
  gameWin.on('closed', () => { gameWin = null; });
  return gameWin;
}

/* 开发者面板：不再随启动打开。
   需要改机型、导存档、看账户时，从菜单「视图 → 开发者面板」打开，
   也可以通过 Ctrl+Shift+D 唤起。 */
function createDevWindow() {
  if (devWin) {
    if (devWin.isMinimized()) devWin.restore();
    devWin.focus();
    return devWin;
  }
  devWin = new BrowserWindow({
    title: '开发者面板 · 航司企划',
    width: 1120, height: 820, x: 90, y: 60,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: false }
  });
  devWin.loadURL(url('/devtools/index.html'));
  devWin.on('closed', () => { devWin = null; });
  return devWin;
}

/* 弹窗需要一个父窗口；两个窗口都可能没开，这时用无父窗口的写法 */
function anyWindow() { return gameWin || devWin || null; }
function popup(opts) {
  const w = anyWindow();
  return w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts);
}

function buildMenu() {
  const template = [
    {
      label: '航司企划', submenu: [
        { label: '关于本地学习版', click() {
          popup({
            type: 'info', title: '关于',
            message: 'Airlines Projects 本地学习版',
            detail: '仅用于本地学习与研究。游戏原作版权归原作者所有。\n游戏端与开发者面板通过本机 127.0.0.1 服务同步。\n数据目录：' + dataDir +
              '\n来源：' + DATA_SOURCE_TEXT[dataSource]
          });
        } },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '视图', submenu: [
        { label: '游戏端', accelerator: 'CmdOrCtrl+1', click() { createGameWindow(); } },
        { label: '开发者面板', accelerator: 'CmdOrCtrl+Shift+D', click() { createDevWindow(); } },
        { type: 'separator' },
        { label: '重新载入游戏', accelerator: 'CmdOrCtrl+R', click() { if (gameWin) gameWin.reload(); } },
        { label: '重新载入面板', click() { if (devWin) devWin.reload(); } }
      ]
    },
    {
      label: '数据', submenu: [
        { label: '打开数据目录', click() { shell.openPath(dataDir); } },
        { label: '找回旧目录存档…', click() {
          /* 手动再扫一遍：比如把旧 exe 目录又拷回来了，不想重开游戏 */
          if (!portableOk) {
            return popup({ type: 'info', title: '找回存档', message: '当前不是便携模式',
              detail: '存档在 ' + dataDir + '，不需要找回。' });
          }
          const before = scanSaveSet(dataDir);
          if (before) {
            return popup({ type: 'info', title: '找回存档', message: '本目录已有存档',
              detail: '航司：' + before.airline + '（' + before.count + ' 个机位）\n' +
                '为避免覆盖进度，不会从别处再导入。想合并请手动复制 slot-N.json。' });
          }
          orphanNote = null;
          adoptOrphanSaves();
          if (!orphanNote) {
            return popup({ type: 'warning', title: '找回存档', message: '没有找到可用的旧存档',
              detail: '已扫描：' + candidateSaveDirs().join('\n') });
          }
          popup({ type: 'info', title: '找回存档', message: '已找回',
            detail: '来源：' + orphanNote.from + '\n航司：' + orphanNote.airline +
              '（机位 ' + orphanNote.count + ' 个）\n\n请点「重新载入游戏」或重开程序。' });
        } },
        { label: '打开 mods 目录', click() { shell.openPath(modsDir); } },
        { label: '重新扫描 mods', click() {
          /* 放完文件不用重开游戏：重扫后后端会广播 catalog 事件，游戏端热更新 */
          if (!server) return;
          try {
            const info = server.store.reloadMods();
            const on = info.mods.filter(m => m.enabled).length;
            const bad = info.mods.filter(m => m.error);
            popup({
              type: bad.length ? 'warning' : 'info',
              title: 'mods 重新扫描',
              message: '已启用 ' + on + ' 个 mod',
              detail: (info.mods.length ? info.mods.map(m =>
                (m.enabled ? '· ' : '× ') + m.name + (m.version ? ' ' + m.version : '') +
                ' — 机型 ' + m.aircraftN + (m.error ? '  【错误】' + m.error : '')
              ).join('\n') : '目录里还没有 mod。') +
                (info.conflicts.length ? '\n\n冲突：' + info.conflicts.map(c =>
                  c.id + '（保留 ' + c.keptBy + '，忽略 ' + c.ignoredBy + '）').join('、') : '')
            });
          } catch (e) { popup({ type: 'error', title: 'mods 重新扫描失败', message: e.message }); }
        } },
        { label: '数据目录说明…', click() {
          let d = '当前数据目录：\n' + dataDir + '\n\n来源：' + DATA_SOURCE_TEXT[dataSource];
          if (portableOk) {
            d += '\n\n便携模式：存档、备份、浏览器存储都在 exe 同目录的 .Airlines 里。' +
              '整个文件夹连同 exe 一起复制到别的电脑/U 盘即可带走存档。';
            if (migrationNote) {
              d += '\n本次启动已从 APPDATA 迁入：机位 ' + migrationNote.saves + ' 个、备份 ' +
                migrationNote.backups + ' 份' + (migrationNote.profile ? '、浏览器存储已复制' : '') +
                '（原件未删除）。';
              if (migrationNote.skipped || migrationNote.conflicts || migrationNote.limited) {
                d += '\n去重跳过 ' + migrationNote.skipped + ' 份、同名冲突保留便携端 ' +
                  migrationNote.conflicts + ' 份、较早备份留在源目录 ' + migrationNote.limited + ' 份。';
              }
            }
            if (orphanNote) {
              d += '\n本次启动从旧目录找回：' + orphanNote.from + ' → 本目录，机位 ' + orphanNote.saves +
                ' 个、备份 ' + orphanNote.backups + ' 份，航司 ' + orphanNote.airline + '（源文件未删除）。';
            }
          } else if (wantPortable && dataSource === 'appdata') {
            d += '\n\nexe 所在目录不可写（Program Files 或只读介质），已自动回退到 APPDATA。' +
              '把 exe 放到普通文件夹（如 D:\\Games\\Airlines）再启动就会启用便携模式。';
          }
          d += '\n\n想强制使用 APPDATA：设环境变量 AP_FORCE_APPDATA=1\n' +
               '想指定任意目录：设环境变量 AP_DATA_DIR=<目录>';
          popup({ type: 'info', title: '数据目录', message: portableOk ? '便携模式' : 'APPDATA 模式', detail: d });
        } },
        { label: '复制本地服务地址', click() {
          const { clipboard } = require('electron'); clipboard.writeText(url('/'));
          popup({ type: 'info', message: '已复制：' + url('/') });
        } }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function start() {
  try {
    migrateToPortable();   // 便携模式首次启动：先补齐旧存档，再开服务
    adoptOrphanSaves();    // 换了 exe 目录导致本目录空档：从旁边目录只读复制回来
    server = createServer({ root, dataDir, gameDir: path.join(root, 'game'), devtoolsDir: path.join(root, 'devtools') });
    /* 端口必须尽量固定！
       游戏端的 localStorage 是按 origin（协议+主机+端口）隔离的，
       以前用 listen(0) 每次随机端口 —— 等于每次启动换一个「新浏览器」，
       上一次玩出来的存档键全都读不到，玩家看到的就是「存档没了」。
       这里从 37821 起顺序抢占，全被占用才退回随机端口。 */
    const PREFERRED = [37821, 37822, 37823, 37824, 37825, 37826, 37827, 37828, 37829, 37830];
    let bound = 0;
    for (const p of PREFERRED) {
      const ok = await new Promise((resolve) => {
        const onErr = () => { server.removeListener('listening', onOk); resolve(false); };
        const onOk = () => { server.removeListener('error', onErr); resolve(true); };
        server.once('error', onErr);
        server.once('listening', onOk);
        try { server.listen(p, '127.0.0.1'); } catch (e) { server.removeListener('listening', onOk); resolve(false); }
      });
      if (ok) { bound = p; break; }
    }
    if (!bound) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      bound = server.address().port;
      console.log('[local server] 常用端口全被占用，临时使用 ' + bound + '（本次存档键与上次不共享）');
    }
    port = bound;
    console.log('[local server] ' + url('/') + '  dataDir=' + dataDir + '  [' + DATA_SOURCE_TEXT[dataSource] + ']');
    /* 启动时把 mod 情况打进日志：加载失败一律留痕，不静默吞掉 */
    try {
      const mi = server.store.modsInfo();
      const on = mi.mods.filter(m => m.enabled);
      console.log('[mods] ' + modsDir + '  已启用 ' + on.length + ' / 共 ' + mi.mods.length +
        '，新增机型 ' + on.reduce((n, m) => n + m.aircraftN, 0));
      mi.mods.forEach(m => {
        if (m.error) console.warn('[mods] ' + m.folder + ' 加载失败：' + m.error);
        else if (m.warnings && m.warnings.length) console.warn('[mods] ' + m.folder + '：' + m.warnings.join('；'));
        else if (!m.enabled) console.log('[mods] ' + m.folder + ' 已禁用');
      });
    } catch (e) { console.warn('[mods] 扫描失败：' + e.message); }
    buildMenu();
    createGameWindow();
    /* 找回存档要说清楚，不能静默：不然玩家仍以为档丢了，或者以为程序乱搬文件 */
    if (orphanNote) {
      popup({
        type: 'info', title: '已找回存档',
        message: '这个目录里没有存档，已从旁边目录自动找回',
        detail: '来源：' + orphanNote.from + '\n目标：' + dataDir +
          '\n航司：' + orphanNote.airline + '（机位 ' + orphanNote.count + ' 个，最近一次 ' +
          new Date(orphanNote.at).toLocaleString('zh-CN') + '）' +
          '\n\n源目录文件一份都没删，只是复制过来。' +
          '\n以后固定用同一个文件夹里的 exe，就不会再出现「存档没了」。'
      });
    }
  } catch (e) {
    dialog.showErrorBox('启动失败', String(e && e.stack || e));
    app.quit();
  }
}

app.whenReady().then(start);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!gameWin) createGameWindow(); });
app.on('before-quit', () => {
  /* 便携模式下数据在 U 盘/移动硬盘：退出前把 localStorage / IndexedDB 的
     写盘缓冲刷掉，避免拔盘时最后一段存档键还没落盘。 */
  try { require('electron').session.defaultSession.flushStorageData(); } catch (e) {}
  if (server) { try { server.close(); } catch (e) {} }
});
