/* 不启动 Electron，直接用浏览器验证前后端：node scripts/dev.js [端口] */
'use strict';
const path = require('path');
const { createServer } = require('../backend');
const root = path.resolve(__dirname, '..');
const port = Number(process.argv[2]) || 37821;
const server = createServer({ root, dataDir: path.join(root, 'data'), gameDir: path.join(root, 'game'), devtoolsDir: path.join(root, 'devtools') });
server.listen(port, '127.0.0.1', () => {
  console.log('本地后端已启动： http://127.0.0.1:' + port);
  console.log('游戏端：        http://127.0.0.1:' + port + '/game/index.html');
  console.log('开发者面板：    http://127.0.0.1:' + port + '/devtools/index.html');
  console.log('数据目录：      ' + path.join(root, 'data'));
  console.log('按 Ctrl+C 停止');
});
server.on('error', e => { console.error('启动失败：', e.message); process.exit(1); });
