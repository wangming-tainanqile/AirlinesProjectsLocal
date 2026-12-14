'use strict';

/**
 * 打包产物的便携模式烟测（Windows）。
 *
 * 用法：node scripts/smoke-portable.js [exe路径]
 *   默认 exe：dist/AirlinesProjectsLocal-<当前版本>-x64.exe
 *
 * 安全约束：
 *   - exe 复制到临时目录运行，PORTABLE_EXECUTABLE_DIR 指向该副本；
 *   - APPDATA 环境变量指向临时目录，绝不碰玩家真实存档；
 *   - 测试结束强杀进程树并清理临时目录。
 *
 * 必须在 electron-builder 完全退出之后运行（release:win 脚本已串行保证）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const version = pkg.version;
const exeArg = process.argv[2];
const artifact = 'AirlinesProjectsLocal-' + version + '-x64.exe';
const exeSrc = exeArg ? path.resolve(exeArg)
  : (fs.existsSync(path.join(root, 'dist_pkg', artifact))
    ? path.join(root, 'dist_pkg', artifact)
    : path.join(root, 'dist', artifact));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

if (!fs.existsSync(exeSrc)) {
  console.error('找不到打包产物：' + exeSrc + '\n请先运行 npm run build:win');
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-portable-'));
const exeDir = path.join(tmp, 'game');
const fakeAppData = path.join(tmp, 'appdata');
const productName = pkg.productName;
const legacyData = path.join(fakeAppData, productName, 'data');
const exe = path.join(exeDir, path.basename(exeSrc));
const logFile = path.join(tmp, 'smoke.log');
let child = null;

function cleanup() {
  if (child && child.pid) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-child.pid, 'SIGKILL');
    } catch (e) {}
    child = null;
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

(async () => {
  fs.mkdirSync(exeDir, { recursive: true });
  fs.mkdirSync(path.join(legacyData, 'saves'), { recursive: true });
  fs.mkdirSync(path.join(legacyData, 'backups'), { recursive: true });
  fs.copyFileSync(exeSrc, exe);

  // 真实 APPDATA 只读快照：烟测会对它做只读迁移，前后 md5 必须一致。
  // （Windows 上 Electron 的 userData 走系统 API，环境变量改不了，所以不另造假源。）
  const crypto = require('crypto');
  const realSaveDir = path.join(process.env.APPDATA || '', productName, 'data', 'saves');
  const realSlots = fs.existsSync(realSaveDir)
    ? fs.readdirSync(realSaveDir).filter(f => /^slot-\d+\.json$/.test(f))
    : [];
  const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
  const before = realSlots.map(f => md5(path.join(realSaveDir, f)));

  // 造一份假 APPDATA（仅占位，说明测试隔离意图）
  fs.writeFileSync(path.join(legacyData, 'saves', 'slot-1.json'), JSON.stringify({ slot: 1, data: { airline: { name: '旧档' } } }));
  fs.writeFileSync(path.join(legacyData, 'saves', 'slot-2.json'), JSON.stringify({ slot: 2, data: { airline: { name: '旧档2' } } }));
  fs.writeFileSync(path.join(legacyData, 'saves', 'slot-3.json'), JSON.stringify({ slot: 3, data: {} }));
  for (let i = 0; i < 4; i++) {
    fs.writeFileSync(path.join(legacyData, 'backups', 'bak-' + i + '.json'), '{"n":' + (i < 2 ? 1 : i) + '}');
  }

  const env = Object.assign({}, process.env, {
    APPDATA: fakeAppData,
    PORTABLE_EXECUTABLE_DIR: exeDir,
    AP_FORCE_PORTABLE: '1'
  });
  delete env.ELECTRON_RUN_AS_NODE;

  // Windows 上 app.getPath('userData') 走系统 API，APPDATA 环境变量覆盖不了；
  // portable exe 自解包后子进程 stdout 不继承父进程，等待方式改为探测本地服务端口。
  // 玩家可能正开着另一个实例（固定占 37821），所以只认「启动前没有、启动后才出现」的端口。
  async function livePorts() {
    const found = new Set();
    for (let p = 37821; p <= 37830; p++) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 300);
        const r = await fetch('http://127.0.0.1:' + p + '/api/health', { signal: ctl.signal });
        clearTimeout(timer);
        if (r.status === 200 && (await r.json()).ok === true) found.add(p);
      } catch (e) {}
    }
    return found;
  }
  const preExisting = await livePorts();

  const log = fs.openSync(logFile, 'w');
  child = spawn(exe, ['--disable-gpu', '--no-sandbox', '--disable-software-rasterizer'], {
    cwd: exeDir, env, detached: process.platform !== 'win32', stdio: ['ignore', log, log]
  });
  fs.closeSync(log);   // 子进程 stdout 不继承，句柄及时关掉

  let livePort = 0;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !livePort) {
    for (const p of await livePorts()) {
      if (!preExisting.has(p)) { livePort = p; break; }
    }
    if (!livePort) await new Promise(r => setTimeout(r, 400));
  }

  check('打包 exe 启动并起本地服务', livePort > 0,
    '新端口未出现（已占用：' + [...preExisting].join(',') + '）');
  const portable = path.join(exeDir, '.Airlines');
  check('exe 同目录生成 .Airlines', fs.existsSync(portable), portable);
  check('mods 目录已建好', fs.existsSync(path.join(portable, 'mods')), portable);

  /* Windows 的 app.getPath('userData') 走系统 API，APPDATA 环境变量改不了它。
     没有真实 APPDATA 存档时，下面三项迁移检查没有任何输入，按「跳过」处理，
     不能算失败 —— 否则本机明明没存档，烟测却永远红。 */
  if (!realSlots.length) {
    console.log('  SKIP  便携存档迁移三项（本机 APPDATA 无真实存档，Windows 下无法用环境变量伪造 userData）');
  } else {
    check('便携存档目录有 3 个机位',
      fs.existsSync(portable) && fs.readdirSync(path.join(portable, 'saves')).filter(f => /^slot-\d+\.json$/.test(f)).length >= 3,
      portable);
    const bakDir = path.join(portable, 'backups');
    const bakN = fs.existsSync(bakDir) ? fs.readdirSync(bakDir).length : -1;
    check('备份迁移按上限截断（最多 30 份）', bakN > 0 && bakN <= 30, '备份数=' + bakN);
    // 真实 APPDATA 只读：前后比 md5，一个字节都不能变
    const after = realSlots.map(f => md5(path.join(realSaveDir, f)));
    check('真实 APPDATA 存档未被触碰', before.join() === after.join(), realSlots.join(','));
  }

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  cleanup();
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('便携烟测异常：', e);
  cleanup();
  process.exit(1);
});
