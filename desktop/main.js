'use strict';

/**
 * Electron 主进程：
 *  - 内嵌启动本地后端（127.0.0.1，动态端口）
 *  - 默认只打开游戏端；开发者面板按需从菜单打开（不默认弹窗）
 *  - 两端通过同一个本地 HTTP/SSE 服务同步数据
 */

const path = require('path');
const fs = require('fs');
const https = require('https');
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { createServer } = require('../backend');

const root = path.resolve(__dirname, '..');
const devMode = !app.isPackaged;

/* ---------------- 数据目录（v1.0.27：只读 exe 同目录，不搬档） ----------------
   唯一规则：exe 在哪个文件夹，就读写那个文件夹下的 .Airlines/
         .Airlines/saves/slot-N.json    后端快照（权威）
         .Airlines/backups/             每次写入前的轮转备份
         .Airlines/rollback-kept/       回退拦截保留的原件
         .Airlines/profile/             Chromium 的 localStorage / IndexedDB
         .Airlines/mods/<id>/manifest.json  机型 mod（只读数据 + 造型，不执行 JS）
   里面有什么存档就显示什么存档 —— 不合并、不迁移、不跨目录捡档。
   想换存档：把 slot-N.json 手动拷到新 exe 旁的 .Airlines/saves/ 即可。

   两个必须踩准的点：
   1) target=portable 会把程序解压到 %TEMP% 再跑，path.dirname(process.execPath)
      指向的是临时目录（不是 exe 所在目录），必须用启动器注入的
      PORTABLE_EXECUTABLE_DIR —— 否则会往 Temp 里写，用户根本找不到；
   2) app.setPath('userData', ...) 必须在 app.whenReady() 之前调用，
      否则 Chromium 已经按旧路径把 leveldb 打开了。

   exe 放在 Program Files 或只读介质时目录不可写，只能自动退回 %APPDATA%
   （否则启动即崩）；AP_DATA_DIR 最高优先级可手动指定任意目录。
   v1.0.27 起移除了 APPDATA 迁入与孤儿档跨目录找回 —— 那两套逻辑会让玩家
   误以为「存档跟着 exe 乱跑」，现在存档位置完全由 exe 所在文件夹决定。 */
const legacyUserData = app.getPath('userData');   // 仅 APPDATA 回退分支使用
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

/* v1.0.27：这里原本有两套自动搬档逻辑 —— 首次启动时从 APPDATA 迁入，
   以及 exe 换目录后从同级的 dist / dist_pkg / APPDATA 把旧档捡回来。
   两者都已移除：存档位置现在完全由 exe 所在文件夹决定，本目录 .Airlines/saves
   有什么就读什么。搬档改为玩家手动复制 slot-N.json，程序绝不代劳、
   也绝不改别的目录 —— 见 README「存档放在哪」。 */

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
  /* v1.0.43：页面里 window.open 的 http(s) 链接一律交给系统默认浏览器，
     不在 Electron 里再开一个没菜单的裸窗口（检查更新/下载/B 站关注都走这里） */
  gameWin.webContents.setWindowOpenHandler(function(d){
    openExternalSafe(d && d.url); return { action: 'deny' };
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
  devWin.webContents.setWindowOpenHandler(function(d){
    openExternalSafe(d && d.url); return { action: 'deny' };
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

/* ---------- v1.0.43：检查更新（GitHub Releases）/ 外链处理 ---------- */
const UPDATE_REPO = 'wangming-tainanqile/AirlinesProjectsLocal';
const UPDATE_RELEASES = 'https://github.com/' + UPDATE_REPO + '/releases';
function openExternalSafe(u){
  try{ if(/^https?:\/\//i.test(String(u||''))) shell.openExternal(String(u)); }catch(e){}
}
function cmpVer(a, b){
  function pv(v){
    const m = String(v == null ? '' : v).trim().match(/(\d+(?:\.\d+){0,3})/);
    return m ? m[1].split('.').map(x => parseInt(x, 10) || 0) : null;
  }
  const x = pv(a), y = pv(b);
  if(!x || !y) return null;
  const n = Math.max(x.length, y.length);
  for(let i = 0; i < n; i++){
    const xa = x[i] || 0, yb = y[i] || 0;
    if(xa > yb) return 1;
    if(xa < yb) return -1;
  }
  return 0;
}
function fetchLatestRelease(){
  return new Promise(function(resolve, reject){
    const req = https.get('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
      headers: {
        'User-Agent': 'AirlinesProjectsLocal/' + app.getVersion(),
        'Accept': 'application/vnd.github+json'
      }, timeout: 12000
    }, function(res){
      const chunks = [];
      let size = 0;
      res.on('data', function(c){
        size += c.length;
        if(size > 512 * 1024){ req.destroy(new Error('响应过大')); return; }
        chunks.push(c);
      });
      res.on('end', function(){
        if(res.statusCode === 403) return reject(new Error('GitHub API 访问受限（匿名请求可能达到每小时 60 次上限）'));
        if(res.statusCode !== 200) return reject(new Error('GitHub 返回 HTTP ' + res.statusCode));
        try{ resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch(e){ reject(new Error('Release 响应解析失败')); }
      });
    });
    req.on('timeout', function(){ req.destroy(new Error('连接 GitHub 超时')); });
    req.on('error', reject);
  });
}
function showMsg(opts){
  const w = anyWindow();
  return w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts);
}
function checkUpdateFromMenu(){
  const cur = app.getVersion();
  fetchLatestRelease().then(function(rel){
    const tag = String((rel && rel.tag_name) || (rel && rel.name) || '');
    const c = cmpVer(tag, cur);
    if(c === null) throw new Error('无法识别最新版本号：' + (tag || '(空)'));
    const latest = tag.replace(/^v/i, '');
    if(c > 0){
      const url = /^https:\/\/github\.com\//i.test(String(rel.html_url || '')) ? rel.html_url : UPDATE_RELEASES;
      const exe = (Array.isArray(rel.assets) ? rel.assets : []).filter(function(a){ return /\.exe$/i.test(a.name || ''); })[0];
      return showMsg({
        type: 'info', title: '发现新版本 v' + latest,
        message: '当前 v' + cur + ' → 最新 v' + latest,
        detail: (rel.name ? rel.name + '\n' : '') +
          (exe ? ('安装包：' + exe.name + '（' + ((+exe.size || 0) / 1048576).toFixed(1) + ' MB）\n') : '') +
          '\n点击「打开发布页」会用系统浏览器打开下载链接，本程序不会自动覆盖安装。',
        buttons: ['打开发布页', '稍后'], defaultId: 0, cancelId: 1
      }).then(function(r){ if(r.response === 0) openExternalSafe(url); });
    }
    return showMsg({
      type: 'info', title: '检查更新',
      message: (c === 0 ? '已是最新版本 v' + cur : '当前版本 v' + cur + ' 不低于 GitHub 最新'),
      detail: 'GitHub Releases 最新为 v' + latest + '。'
    });
  }).catch(function(e){
    return showMsg({
      type: 'warning', title: '检查更新失败',
      message: String((e && e.message) || e),
      detail: '请检查网络连接后重试，或直接打开 Releases 页面查看。',
      buttons: ['打开 Releases 页', '关闭'], defaultId: 1, cancelId: 1
    }).then(function(r){ if(r.response === 0) openExternalSafe(UPDATE_RELEASES); });
  });
}

function buildMenu() {
  const template = [
    {
      label: '航司企划', submenu: [
        { label: '关于本地学习版', click() {
          popup({
            type: 'info', title: '关于',
            message: 'Airlines Projects 本地学习版',
            detail: '程序版本 v' + app.getVersion() + '\n仅用于本地学习与研究。游戏原作版权归原作者所有。\n游戏端与开发者面板通过本机 127.0.0.1 服务同步。\n数据目录：' + dataDir +
              '\n来源：' + DATA_SOURCE_TEXT[dataSource]
          });
        } },
        { label: '检查更新…', click() { checkUpdateFromMenu(); } },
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
            d += '\n\n存档只读 exe 同目录的 .Airlines\\saves，里面有什么机位就显示什么。' +
              '程序不会从 APPDATA 或其它文件夹搬档、捡档。' +
              '\n想换存档：把别的目录的 slot-N.json 手动拷进这个 saves 文件夹。' +
              '\n整个文件夹连同 exe 一起复制到别的电脑/U 盘即可带走存档。';
          } else if (wantPortable && dataSource === 'appdata') {
            d += '\n\nexe 所在目录不可写（Program Files 或只读介质），已自动回退到 APPDATA。' +
              '把 exe 放到普通文件夹（如 D:\\Games\\Airlines）再启动就会读同目录的 .Airlines。';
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
    /* v1.0.27：不再迁移、不再找回 —— 本目录 .Airlines/saves 是什么就是什么 */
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
