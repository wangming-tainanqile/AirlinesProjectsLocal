'use strict';
/* 开发者面板：只通过 /api 与本地后端通信，不直接触碰玩家 localStorage */

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => Math.round(Number(n) || 0).toLocaleString('zh-CN');

const FIELDS = [
  { k: 'id', label: '机型 ID（唯一，大写字母/数字）' },
  { k: 'name', label: '完整名称' },
  { k: 'short', label: '简称' },
  { k: 'mfr', label: '制造商' },
  { k: 'cat', label: '类别', type: 'select', options: [['prop', '涡桨'], ['rjet', '支线喷气'], ['narrow', '窄体'], ['wide', '宽体'], ['jumbo', '巨无霸'], ['cargo', '货机'], ['super', '超音速']] },
  { k: 'seats', label: '座位数', type: 'number' },
  { k: 'range', label: '航程 km', type: 'number' },
  { k: 'speed', label: '巡航速度 km/h', type: 'number' },
  { k: 'fuel', label: '油耗 t/h', type: 'number', step: '0.1' },
  { k: 'price', label: '售价 ¥', type: 'number' },
  { k: 'lease', label: '月租 ¥', type: 'number' },
  { k: 'upkeep', label: '月检修预留 ¥', type: 'number' },
  { k: 'runway', label: '跑道要求 m', type: 'number' },
  { k: 'year', label: '投入年份', type: 'number' },
  { k: 'tier', label: '声望阶 0–3', type: 'number' },
  { k: 'payload', label: '货载 t', type: 'number' },
  { k: 'len', label: '机长 m', type: 'number', step: '0.1' },
  { k: 'dia', label: '机身直径 m', type: 'number', step: '0.01' },
  { k: 'fin', label: '垂尾高 m', type: 'number', step: '0.1' },
  { k: 'eng', label: '发动机数', type: 'number' },
  { k: 'mount', label: '发动机布局', type: 'select', options: [['wing', '翼吊'], ['tail', '尾吊'], ['body', '机身两侧']] },
  { k: 'note', label: '简介', wide: true },
  { k: '_prop', label: '涡桨特征', type: 'check' },
  { k: '_delta', label: '三角翼', type: 'check' },
  { k: '_license', label: '需关注解锁', type: 'check' },
  { k: '_supreme', label: '需至尊通行证', type: 'check' },
  { k: '_market', label: '仅拍卖行出售', type: 'check' },
  { k: 'art_nose', label: '机头造型', type: 'select', options: [['round', '圆头'], ['sharp', '尖头'], ['blunt', '钝头'], ['ogive', '椭圆'], ['prop', '涡桨'], ['needle', '尖锥']] },
  { k: 'art_wingPos', label: '机翼位置 0–1', type: 'number', step: '0.01' },
  { k: '_art_highWing', label: '上单翼', type: 'check' },
  { k: '_art_ttail', label: 'T 尾', type: 'check' },
  { k: '_art_noseDoor', label: '机鼻开门', type: 'check' }
];

const BOOLS = ['prop', 'delta', 'license', 'supreme', 'market'];
let catalog = null, editingId = null;

async function api(path, opt) {
  const r = await fetch('/api' + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opt || {}));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.msg || ('HTTP ' + r.status));
  return j;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
}
function log(msg) {
  const d = document.createElement('div');
  d.textContent = new Date().toLocaleTimeString('zh-CN') + '  ' + msg;
  $('#log').appendChild(d); $('#log').scrollTop = $('#log').scrollHeight;
}

/* ---------------- 机型配置 ---------------- */
async function loadCatalog() {
  catalog = await api('/catalog');
  $('#cat-count').textContent = catalog.aircraft.length;
  renderCatalog();
  fillTypeSelect();
}
function renderCatalog() {
  const q = $('#cat-search').value.trim().toLowerCase();
  const rows = catalog.aircraft.filter(a => !q || [a.id, a.name, a.short, a.mfr].join(' ').toLowerCase().includes(q));
  $('#cat-body').innerHTML = rows.map(a => `<tr>
    <td><b>${esc(a.id)}</b></td><td>${esc(a.name)}</td><td>${esc(a.cat)}</td>
    <td class="num">${esc(a.seats)}</td><td class="num">${esc(a.range)}</td>
    <td class="num">${money(a.price)}</td><td class="num">${esc(a.tier)}</td>
    <td><div class="row-act"><button data-edit="${esc(a.id)}">编辑</button><button class="danger" data-del="${esc(a.id)}">删除</button></div></td>
  </tr>`).join('');
  $('#cat-body').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openForm(b.dataset.edit));
  $('#cat-body').querySelectorAll('[data-del]').forEach(b => b.onclick = () => removeAircraft(b.dataset.del));
}
function openForm(id) {
  editingId = id || null;
  const a = id ? catalog.aircraft.find(x => x.id === id) : {};
  const art = (id && catalog.art[id]) || {};
  $('#drawer-title').textContent = id ? '编辑机型 · ' + id : '新增机型';
  $('#form').innerHTML = FIELDS.map(f => {
    let v = f.k.startsWith('art_') ? art[f.k.slice(4)] : f.k.startsWith('_') ? a[f.k.slice(1)] : a[f.k];
    if (f.k === 'id' && id) v = id;
    const lab = `<label class="${f.wide ? 'wide' : ''}">${esc(f.label)}`;
    if (f.type === 'check') return lab + `<input type="checkbox" data-k="${f.k}" ${v ? 'checked' : ''}></label>`;
    if (f.type === 'select') return lab + `<select data-k="${f.k}">${f.options.map(o => `<option value="${o[0]}" ${String(v || '') === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></label>`;
    return lab + `<input data-k="${f.k}" type="${f.type || 'text'}" ${f.step ? 'step="' + f.step + '"' : ''} value="${esc(v == null ? '' : v)}" ${f.k === 'id' && id ? 'readonly' : ''}></label>`;
  }).join('');
  $('#drawer').classList.remove('hidden');
}
function closeForm() { $('#drawer').classList.add('hidden'); }
async function saveForm() {
  const body = {}, art = {};
  $('#form').querySelectorAll('[data-k]').forEach(el => {
    const k = el.dataset.k;
    if (k.startsWith('_')) body[k.slice(1)] = el.checked;
    else if (k.startsWith('art_')) art[k.slice(4)] = el.type === 'number' ? Number(el.value) : el.value;
    else if (el.type === 'checkbox') body[k] = el.checked;
    else if (el.type === 'number') body[k] = Number(el.value);
    else body[k] = el.value;
  });
  Object.keys(art).forEach(k => { if (art[k] === '' || art[k] === 0) delete art[k]; });
  try {
    await api('/catalog/aircraft', { method: 'POST', body: JSON.stringify(Object.assign(body, { art })) });
    closeForm(); await loadCatalog(); toast('已保存并热更新到游戏端'); log('保存机型 ' + body.id);
  } catch (e) { toast('保存失败：' + e.message); }
}
async function removeAircraft(id) {
  if (!confirm('确定删除机型 ' + id + ' 吗？\n\n所有存档中该机型的飞机实例及航线分配也会被移除。\n删除前会自动备份存档到 data/backups/。')) return;
  try {
    const r = await api('/catalog/aircraft/' + encodeURIComponent(id), { method: 'DELETE' });
    await loadCatalog(); await loadFleet(); await loadSaves();
    toast('已删除 ' + id + '（清理 ' + r.cleaned.length + ' 个机位）'); log('删除机型 ' + id);
  } catch (e) { toast('删除失败：' + e.message); }
}

/* ---------------- 机队 ---------------- */
function fillTypeSelect() {
  const sel = $('#grant-type'), old = sel.value;
  sel.innerHTML = catalog.aircraft.map(a => `<option value="${esc(a.id)}">${esc(a.short)} · ${esc(a.name)}</option>`).join('');
  if (old) sel.value = old;
}
async function loadFleet() {
  const slot = $('#slot').value;
  const list = await api('/saves');
  const s = list.saves.find(x => x.slot === Number(slot));
  const body = $('#fleet-body');
  if (!s || !s.exists) { body.innerHTML = '<tr><td colspan="8">该机位还没有存档，请先在游戏里新建航空公司。</td></tr>'; return; }
  const pack = await api('/saves/' + slot);
  const d = pack.data;
  const cat = await api('/catalog');
  const nameOf = id => (cat.aircraft.find(a => a.id === id) || {}).short || id;
  const fleet = d.fleet || [];
  body.innerHTML = fleet.length ? fleet.map(a => `<tr>
    <td><b>${esc(a.uid)}</b></td><td>${esc(nameOf(a.type))}</td><td>${esc(a.mode)}</td>
    <td>${esc(a.op || 0)}</td><td class="num">${Math.round(a.cond || 0)}</td>
    <td>${esc(a.status || 'idle')}</td><td>${esc(a.routeId || '—')}</td>
    <td><button class="danger" data-uid="${esc(a.uid)}">移除</button></td></tr>`).join('')
    : '<tr><td colspan="8">机队为空</td></tr>';
  body.querySelectorAll('[data-uid]').forEach(b => b.onclick = async () => {
    if (!confirm('从存档移除飞机 ' + b.dataset.uid + '？会自动备份。')) return;
    try { await api('/fleet/' + encodeURIComponent(b.dataset.uid) + '?slot=' + slot, { method: 'DELETE' });
      await loadFleet(); await loadSaves(); toast('已移除飞机'); log('移除飞机 ' + b.dataset.uid); }
    catch (e) { toast(e.message); }
  });
}

/* ---------------- 存档与日志 ---------------- */
async function loadSaves() {
  const r = await api('/saves');
  $('#save-cards').innerHTML = r.saves.map(s => `<div class="card">
    <h3>机位 ${s.slot} ${s.exists ? '' : '<span style="color:#8ba0b4">(空)</span>'}</h3>
    <p>航司：<b>${esc(s.name || '—')}</b></p>
    <p>天数：<b>${esc(s.day || '—')}</b> · 现金：<b>${money(s.cash)}</b></p>
    <p>机队：<b>${esc(s.fleetN || 0)}</b> 架 · 航线：<b>${esc(s.routesN || 0)}</b> 条</p>
    <p>来源：${esc(s.source || '—')} · ${s.updatedAt ? new Date(s.updatedAt).toLocaleString('zh-CN') : ''}</p>
  </div>`).join('');
  $('#slot-label').textContent = $('#slot').value;
}

/* ---------------- 存档迁移 ---------------- */
let pendingImport = null;
function downloadFile(name, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
$('#import-file').onchange = () => { $('#import-info').textContent = '已选择文件：' + $('#import-file').files[0].name + '，点「预览档案」查看。'; $('#import-list').innerHTML = ''; $('#import-do').classList.add('hidden'); pendingImport = null; };
$('#import-preview').onclick = async () => {
  const f = $('#import-file').files[0];
  if (!f) { toast('请先选择存档文件'); return; }
  try {
    const pkg = JSON.parse(await f.text());
    const raw = pkg.localStorage || pkg.keys || null;
    if (!raw || typeof raw !== 'object') throw new Error('文件里没有 localStorage 存档数据');
    pendingImport = { format: pkg.format || '', localStorage: raw };
    const r = await api('/import/preview', { method: 'POST', body: JSON.stringify(pendingImport) });
    const rows = r.slots.filter(s => s.hasSave);
    if (!rows.length) {
      $('#import-list').innerHTML = '<div class="hint">没有解析出存档。请确认这是从本游戏导出的 ap-save-*.json。</div>';
      $('#import-info').textContent = '预览失败：文件里没有可识别的存档。';
      pendingImport = null; $('#import-do').classList.add('hidden');
      return;
    }
    $('#import-list').innerHTML = r.slots.map(s => `<div class="card">
      <h3>机位 ${s.slot} ${s.hasSave ? (s.broken ? '<span style="color:var(--bad)">损坏</span>' : '') : '<span style="color:var(--muted)">(空)</span>'}</h3>
      ${s.hasSave && !s.broken ? `<p>航司：<b>${esc(s.name || '—')}</b></p>
      <p>天数：<b>${s.day}</b> · 现金：<b>${money(s.cash)}</b></p>
      <p>机队：<b>${s.fleetN}</b> 架 · 航线：<b>${s.routesN}</b> 条</p>
      <p>存档时间：${s.updatedAt ? new Date(s.updatedAt).toLocaleString('zh-CN') : '—'}</p>` : '<p style="color:var(--muted)">此机位无存档</p>'}
    </div>`).join('');
    const n = rows.filter(s => !s.broken).length;
    $('#import-info').innerHTML = `已解析 <b>${n}</b> 个存档机位。点下方按钮确认导入（覆盖对应机位，覆盖前自动备份）。`;
    $('#import-do').classList.remove('hidden');
    log('预览存档文件：' + f.name + '（' + n + ' 个机位）');
  } catch (e) {
    toast('预览失败：' + e.message);
    pendingImport = null; $('#import-do').classList.add('hidden');
  }
};
$('#import-do').onclick = async () => {
  if (!pendingImport) return;
  if (!confirm('确认导入？\n\n对应机位的现有存档会被覆盖（覆盖前自动备份到 data/backups/）。\n正在运行的游戏端会自动重载并恢复存档。')) return;
  try {
    const r = await api('/import', { method: 'POST', body: JSON.stringify(pendingImport) });
    toast('已导入 ' + r.imported.length + ' 个机位');
    $('#import-info').innerHTML = '<b style="color:var(--good)">导入成功。</b> 游戏端将自动重载；如未重载，请在游戏里重新打开存档页。';
    log('导入存档成功：' + r.imported.map(x => '机位' + x.slot + '(' + x.name + ')').join('、'));
    await loadSaves(); await loadFleet();
  } catch (e) { toast('导入失败：' + e.message); }
};
$('#export-all').onclick = async () => {
  try {
    const pkg = await api('/export');
    const hasAny = Object.keys(pkg.localStorage || {}).some(k => k.indexOf('ap_save_') === 0);
    if (!hasAny) { toast('还没有可导出的存档'); return; }
    const d = new Date();
    const stamp = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    downloadFile('ap-save-local-' + stamp + '.json', JSON.stringify(pkg, null, 2));
    toast('已导出本地存档'); log('导出本地存档包');
  } catch (e) { toast('导出失败：' + e.message); }
};

/* ---------------- 本地演练：三连诱导 ---------------- */
let devSanlian = false;
function renderDevSanlian() {
  const btn = $('#demo-toggle');
  btn.textContent = devSanlian ? '关闭三连诱导（恢复原状态）' : '开启三连诱导（升至至尊档）';
  btn.classList.toggle('primary', !devSanlian);
  btn.classList.toggle('danger-outline', devSanlian);
  $('#demo-state').textContent = devSanlian
    ? '当前：已模拟「关注 + 三连」→ 至尊档'
    : '当前：未模拟（按游戏自身检测结果）';
}
async function loadDevSanlian() {
  devSanlian = !!(await api('/dev/sanlian')).sanlian;
  renderDevSanlian();
}
$('#demo-toggle').onclick = async () => {
  const on = !devSanlian;
  if (!confirm(on
    ? '确定模拟「已关注 + 已三连」吗？\n\n游戏端会升至至尊通行证，解锁子公司与旗舰机型购买权。\n开启前的原始解锁标记会自动备份，随时可恢复。'
    : '确定关闭三连诱导吗？\n\n游戏端会恢复到开启前的解锁状态（标记来自备份）。')) return;
  try {
    await api('/dev/sanlian', { method: 'POST', body: JSON.stringify({ on }) });
    devSanlian = on; renderDevSanlian();
    toast(on ? '已开启三连诱导' : '已关闭并恢复原状态');
    log('三连诱导已' + (on ? '开启' : '关闭'));
  } catch (e) { toast('操作失败：' + e.message); }
};

/* ---------------- 本地账号 + 本地云 ---------------- */
function timeText(ts) { return ts ? new Date(ts).toLocaleString('zh-CN') : '—'; }
async function loadAccount() {
  const st = await api('/account');
  const cloud = await api('/cloud/info');
  if (st.current) {
    $('#account-current').innerHTML = `<div class="card">
      <h3>当前登录：<b style="color:var(--good)">${esc(st.current)}</b></h3>
      <p>通行证：<b>至尊</b>（已模拟关注 + 三连） · 云存档：<b>${cloud.loggedIn ? esc(cloud.keyCount) + ' 个键' : '—'}</b></p>
      <p>云占用：<b>${cloud.bytes ? (cloud.bytes / 1024).toFixed(1) + ' KB' : '0 KB'}</b></p>
    </div>`;
    $('#account-name').value = st.current;
  } else {
    $('#account-current').innerHTML = '<div class="card"><h3>当前：<span style="color:var(--muted)">未登录</span></h3><p>登录后游戏端升至至尊档并启用本地云存档。</p></div>';
  }
  $('#account-cloud').innerHTML = cloud.loggedIn
    ? `云存档状态：<b style="color:var(--good)">已连接本地云</b> · 账号 <b>${esc(cloud.name)}</b> · ${esc(cloud.keyCount)} 个键 · ${(cloud.bytes / 1024).toFixed(1)} KB`
    : '云存档状态：<span style="color:var(--muted)">未登录，云端不可用</span>';
  $('#account-body').innerHTML = st.accounts.length ? st.accounts.map(a => `<tr>
    <td><b>${esc(a.name)}</b>${a.name === st.current ? ' <span style="color:var(--good)">(当前)</span>' : ''}</td>
    <td>${timeText(a.createdAt)}</td>
    <td>${timeText(a.lastLogin)}</td>
    <td class="num">${esc(a.keyCount)} 键 / ${(a.bytes / 1024).toFixed(1)} KB</td>
    <td><div class="row-act">
      ${a.name === st.current ? '' : `<button data-login="${esc(a.name)}">登录</button>`}
      <button class="danger" data-del="${esc(a.name)}">删除</button>
    </div></td>
  </tr>`).join('') : '<tr><td colspan="5">还没有账号，输入名称登录即创建。</td></tr>';
  $('#account-body').querySelectorAll('[data-login]').forEach(b => b.onclick = () => doLogin(b.dataset.login));
  $('#account-body').querySelectorAll('[data-del]').forEach(b => b.onclick = () => doDelete(b.dataset.del));
}
async function doLogin(name) {
  name = String(name || '').trim();
  if (!name) { toast('请先输入账号名'); return; }
  try {
    const r = await api('/account/login', { method: 'POST', body: JSON.stringify({ name }) });
    if (!r.ok) throw new Error(r.msg);
    toast('已登录：' + r.name + '，游戏端正在同步');
    log('本地账号登录：' + r.name);
    await loadAccount();
  } catch (e) { toast('登录失败：' + e.message); }
}
async function doDelete(name) {
  if (!confirm('删除本地账号「' + name + '」？\n\n其整个云存档键池会被删除，删除前会自动备份到 data/backups/，可恢复。\n游戏存档（机位数据）不受影响。')) return;
  try {
    await api('/account/delete', { method: 'POST', body: JSON.stringify({ name }) });
    toast('已删除账号：' + name); log('删除本地账号：' + name);
    await loadAccount();
  } catch (e) { toast('删除失败：' + e.message); }
}
$('#account-login').onclick = () => doLogin($('#account-name').value);
$('#account-logout').onclick = async () => {
  if (!confirm('登出本地账号？\n\n游戏端会恢复未登录演练态，至尊档解锁将失效（本地云存档保留，重新登录即可取回）。')) return;
  try {
    await api('/account/logout', { method: 'POST' });
    toast('已登出'); log('本地账号登出');
    await loadAccount();
  } catch (e) { toast(e.message); }
};


/* ---------------- 人力与财税（v5.1.6） ---------------- */
const CONTRACT_TXT = { open:'无固定期限', fixed:'固定期限', dispatch:'派遣协议', none:'无合同' };
async function loadPersonnel(showToast) {
  const slot = Number($('#pr-slot').value) || 1;
  try {
    const r = await api('/dev/personnel?slot=' + slot);
    renderPersonnel(r.report);
    if (showToast) toast('已读取机位 ' + slot);
  } catch (e) {
    $('#pr-cards').innerHTML = '<div class="card"><h3 style="color:var(--bad)">读取失败</h3><p>' + esc(e.message) + '</p></div>';
  }
  try {
    const txt = await fetch('/game/js/data/changelog_v5.1.2.js').then(x => x.text());
    const m = /GAME_VER\s*=\s*'([^']+)'/.exec(txt);
    $('#pr-ver').textContent = '游戏版本：' + (m ? 'v' + m[1] : '未知');
  } catch (e) { $('#pr-ver').textContent = '游戏版本：读取失败'; }
}
function renderPersonnel(rep) {
  const r = rep;
  $('#pr-meta').textContent = '第 ' + r.day + ' 天 · 现金 ' + money(r.cash) + ' · 近 30 天利润 ' + money(r.finance.profit);
  const research = [
    ['行政部', r.research.hr], ['人事部', r.research.hrAuto], ['经济学', r.research.econ],
    ['法务部', r.research.legal], ['劳动关系', r.research.labor], ['保险业', r.research.insure]
  ].map(x => `<tr><td class="lbl">${x[0]}</td><td>${x[1] ? 'Lv.' + x[1] : '未研究'}</td></tr>`).join('');
  $('#pr-cards').innerHTML = `
    <div class="card">
      <h3>研究（决定编制与许可）</h3>
      <table class="mini">${research}</table>
      <p>研究只给编制：经济部 / 财务部 / 法务部要在游戏「行政」页招人，产能才不为 0。</p>
    </div>
    <div class="card">
      <h3>人事部 · 自动招聘（v5.1.16）</h3>
      ${(() => {
        const a = r.autoHire || { unlocked:false, level:0, quota:0, hired:0, lastMonth:-1 };
        const rp = r.reports || { count:0, latest:null };
        return `<table class="mini">
          <tr><td class="lbl">状态</td><td>${a.unlocked ? ('Lv.' + a.level + ' · 每月上限 ' + a.quota + ' 人') : '未研究人事部'}</td></tr>
          <tr><td class="lbl">累计自动招录</td><td>${a.hired} 人</td></tr>
          <tr><td class="lbl">本月已执行</td><td>${a.lastMonth >= 0 ? '是（第 ' + a.lastMonth + ' 月）' : '否'}</td></tr>
          <tr><td class="lbl">部门月报</td><td>${rp.count} 期${rp.latest ? ' · 最新第 ' + rp.latest.m + ' 月 / ' + rp.latest.depts.length + ' 个部门' : ''}</td></tr>
        </table>`;
      })()}
      <p>「重置自动招聘」同时清掉本月招聘与自动化标记，下次结算可再跑一次；「清空月报」只删报告，不影响人员。</p>
    </div>
    <div class="card">
      <h3>薪酬结构与缴费基数（v5.1.25）</h3>
      ${(() => {
        const p = r.payroll || { mode:'full', variable:0, avgRate:0, full:0, benefit:0, saved:0, exposure:0, autoMgmtLastMonth:-1 };
        return `<table class="mini">
          <tr><td class="lbl">缴费基数口径</td><td>${p.mode === 'base' ? '合同基础工资' : '工资总额'}</td></tr>
          <tr><td class="lbl">平均公司费率</td><td>${Number(p.avgRate || 0).toFixed(1)}%</td></tr>
          <tr><td class="lbl">浮动工资</td><td>${p.variable || 0} 人</td></tr>
          <tr><td class="lbl">全额口径险金</td><td>${money(p.full || 0)}</td></tr>
          <tr><td class="lbl">实际险金 / 每月少缴</td><td>${money(p.benefit || 0)} / ${money(p.saved || 0)}</td></tr>
          <tr><td class="lbl">稽核补缴敞口</td><td>${money(p.exposure || 0)}</td></tr>
          <tr><td class="lbl">自动化本月已执行</td><td>${(p.autoMgmtLastMonth || -1) >= 0 ? '是（第 ' + p.autoMgmtLastMonth + ' 月）' : '否'}</td></tr>
        </table>`;
      })()}
      <p>名义总包与到手不因结构变化而改变，敬业度与跳槽不受影响；只有基数低于全额时才产生补缴敞口。</p>
      <p><button class="btn" data-pr="baseModeFull">按工资总额缴费</button>
        <button class="btn" data-pr="baseModeBase">按基础工资缴费</button>
        <button class="btn" data-pr="payShapeVar">全员转浮动</button>
        <button class="btn" data-pr="payShapeFixed">全员转固定</button></p>
    </div>
    <div class="card">
      <h3>保险业（v5.1.17）</h3>
      ${(() => {
        const ins = r.insure || { unlocked:false, licensed:false, company:null };
        const c = ins.company, st = ins.stats || {};
        const modeTxt = m => m === 'self' ? '自保' : (m === 'partner' ? '合作' : '未投保');
        return `<table class="mini">
          <tr><td class="lbl">研究 / 牌照</td><td>${ins.unlocked ? ('Lv.' + ins.level) : '未研究'} · ${ins.licensed ? '已持牌' : '未申请'}</td></tr>
          <tr><td class="lbl">保险子公司</td><td>${c ? (esc(c.name) + ' · ' + c.staff + ' 人 · 月成本 ' + money(c.monthly)) : '未设立'}</td></tr>
          <tr><td class="lbl">人才市场</td><td>${c ? (c.market + ' 份简历') : '—'}</td></tr>
          <tr><td class="lbl">补充险自保</td><td>${ins.group ? '已启用' : '未启用'}</td></tr>
          <tr><td class="lbl">合作保司</td><td>${ins.partner || '未选择'}</td></tr>
          <tr><td class="lbl">保单</td><td>机身 ${modeTxt(ins.policies.hull)} · 员工 ${modeTxt(ins.policies.crew)} · 乘客 ${modeTxt(ins.policies.pax)}</td></tr>
          <tr><td class="lbl">累计保费 / 理赔</td><td>${money(st.premium || 0)} / ${money(st.claimsPaid || 0)}（${st.claimsCount || 0} 次）</td></tr>
          <tr><td class="lbl">对外业务利润 / 自保节省</td><td>${money(st.extProfit || 0)} / ${money(st.groupSaved || 0)}</td></tr>
        </table>`;
      })()}
      <p>「保险业拉满」把研究升到 Lv.5、直接持牌并补一家 8 人的保险子公司；「清空保险数据」只清保险存档，不动研究。</p>
    </div>
    <div class="card">
      <h3>在册人员</h3>
      <table class="mini">
        <tr><td class="lbl">机组</td><td>${r.crew.n} 人 · 月薪与险金 ${money(r.crew.monthly)}</td></tr>
        <tr><td class="lbl">经济部</td><td>${r.office.byDept.econ} 人</td></tr>
        <tr><td class="lbl">财务部</td><td>${r.office.byDept.fin} 人</td></tr>
        <tr><td class="lbl">法务部</td><td>${r.office.byDept.legal} 人</td></tr>
        <tr><td class="lbl">职能部门月成本</td><td>${money(r.office.monthly)}</td></tr>
        <tr><td class="lbl">人才市场</td><td>${r.office.market ? (r.office.market.month || '未刷新') + ' · ' + r.office.market.cands + ' 份简历' : '未生成'}</td></tr>
      </table>
    </div>
    <div class="card">
      <h3>劳动合同</h3>
      <table class="mini">
        <tr><td class="lbl">已到期未续签</td><td style="color:${r.contracts.expired ? 'var(--bad)' : 'inherit'}">${r.contracts.expired} 份</td></tr>
        <tr><td class="lbl">60 天内到期</td><td>${r.contracts.due} 份</td></tr>
        <tr><td class="lbl">试用期中</td><td>${r.contracts.probation} 人</td></tr>
      </table>
      <p>到期超过 30 天未续签，游戏每月按二倍工资差额补发一次；用「续签」一键处理。</p>
    </div>
    <div class="card">
      <h3>财税</h3>
      <table class="mini">
        <tr><td class="lbl">征收方式</td><td>${r.tax.mode === 'audit' ? '查账征收 · 利润 25%' : '核定征收 · 收入 ×1%'}</td></tr>
        <tr><td class="lbl">累计已缴</td><td>${money(r.tax.paid)}</td></tr>
        <tr><td class="lbl">在账逃税额</td><td style="color:${r.tax.evaded ? 'var(--bad)' : 'inherit'}">${money(r.tax.evaded)}</td></tr>
        <tr><td class="lbl">稽查次数</td><td>${r.tax.audits}</td></tr>
        <tr><td class="lbl">整改期</td><td>${r.tax.cooldownLeft ? '还需 ' + r.tax.cooldownLeft + ' 天' : '无'}</td></tr>
        <tr><td class="lbl">在账方案</td><td>${r.tax.plans.concat(r.tax.evasion).join('、') || '无'}</td></tr>
      </table>
      ${(() => {
        const dn = r.tax.donate || { yearAmt:0, cap:0, carry:0, total:0, hist:[] };
        return `<table class="mini" style="margin-top:8px">
          <tr><td class="lbl">公益捐赠 · 本年</td><td>${money(dn.yearAmt)}（累计 ${money(dn.total)}）</td></tr>
          <tr><td class="lbl">可扣限额 / 结转</td><td>${money(dn.cap)} / ${money(dn.carry)}（结转 3 年）</td></tr>
          <tr><td class="lbl">本年声望加成</td><td>+${dn.yearRep || 0}</td></tr>
        </table>`;
      })()}
      <p><button class="btn" data-pr="donate" data-amt="5000000">捐赠 500 万</button>
        <span class="muted">调试捐赠直接记台账，汇算时按 12% 限额扣除。</span></p>
    </div>
    <div class="card">
      <h3>对公业务竞标（v5.1.26）</h3>
      ${(() => {
        const td = r.tender || { open:[], perform:[], wins:0, losses:0 };
        return `<table class="mini">
          <tr><td class="lbl">中标 / 落标被查</td><td>${td.wins} / ${td.losses}</td></tr>
          <tr><td class="lbl">在招标</td><td>${(td.open || []).length} 单</td></tr>
          <tr><td class="lbl">履约中</td><td>${(td.perform || []).length} 单</td></tr>
          <tr><td class="lbl">行贿污点 / 黑名单</td><td style="color:${(td.bribeTag || td.blackLeft) ? 'var(--bad)' : 'inherit'}">${td.bribeTag || 0} / ${td.blackLeft ? ('剩 ' + td.blackLeft + ' 天') : '无'}</td></tr>
        </table>
        <p>${(td.open || []).map(o => `#${o.id} ${esc(o.type)}「${esc(o.project)}」${money(o.budget)}${o.bidded ? (' · 已投 ' + o.myBid.chance + '%') : ''}`).join('、') || '暂无在招标。'}</p>`;
      })()}
      <p><button class="btn" data-pr="tdSpawn" data-type="charter">放标·包机</button>
        <button class="btn" data-pr="tdSpawn" data-type="subsidy">放标·补贴</button>
        <button class="btn" data-pr="tdClearBlack">清黑名单</button></p>
    </div>
    <div class="card">
      <h3>工作环境与员工关怀（v5.1.15）</h3>
      ${(() => {
        const w = r.welfare || { care:0, monthly:0, head:0, items:[] };
        return `<table class="mini">
          <tr><td class="lbl">关怀分</td><td><b>${w.care}</b> / 100 · 敬业度 +${Math.round(w.care*0.14)} · 跳槽 ×${(1-w.care/100*0.38).toFixed(2)}</td></tr>
          <tr><td class="lbl">月运营费</td><td>${money(w.monthly)}（在册 ${w.head} 人）</td></tr>
          ${(w.items || []).map(x => `<tr><td class="lbl">${esc(x.name)}</td><td>Lv.${x.level} · ${money(x.per)}/人/月</td></tr>`).join('')}
        </table>`;
      })()}
      <p>「关怀投入拉满 / 清零」直接改存档，不扣建设费，用于快速验证四大杠杆。</p>
    </div>
    <div class="card">
      <h3>工会与罢工（v5.1.12）</h3>
      ${(() => {
        const u = r.union || { established:false };
        if(!u.established) return `<p>尚未登记工会。登记后所有罢工必须先向工会申请，未经批准不得生效。</p>
          <table class="mini"><tr><td class="lbl">在册职工</td><td>${r.crew.n + r.office.n} 人</td></tr></table>`;
        return `<table class="mini">
          <tr><td class="lbl">工会</td><td>${esc(u.name)} · 第 ${u.foundedDay} 天登记</td></tr>
          <tr><td class="lbl">工会代表</td><td>${u.repN} 人 · 年活动经费 ${money(90000)}（月摊 ${money(u.monthly)}，代表无额外津贴）</td></tr>
          <tr><td class="lbl">待批申请</td><td style="color:${u.pending ? 'var(--bad)' : 'inherit'}">${u.pending} 份</td></tr>
          <tr><td class="lbl">生效中 / 被驳回</td><td>${u.active} / ${u.banned}</td></tr>
          <tr><td class="lbl">程序</td><td>通知 ${u.config.noticeDays} 天 · 表决 ${Math.round(u.config.quorum*100)}% · 必要岗位 ${Math.round(u.config.essentialRatio*100)}%</td></tr>
        </table>
        <p>${(u.requests || []).map(x => esc(x.id) + '（' + esc(x.status) + ' · ' + esc(x.base) + '）').join('、') || '暂无罢工申请。'}</p>`;
      })()}
      <p>「生成调试罢工」会在己方基地造一次停工并向工会报备；批准前它对航班没有影响。</p>
    </div>
    <div class="card" style="grid-column:1/-1">
      <h3>名册抽样（前 14 人）</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>ID</th><th>姓名</th><th>所属</th><th>岗位</th><th>月薪</th><th>合同</th></tr></thead>
        <tbody>${(r.people || []).map(p => `<tr>
          <td><b>${esc(p.id)}</b></td><td>${esc(p.name)}</td><td>${esc(p.kind)}</td>
          <td class="num">${esc(p.post)}</td><td class="num">${money(p.salary)}</td>
          <td>${esc(CONTRACT_TXT[p.contract] || p.contract)}</td></tr>`).join('') ||
          '<tr><td colspan="6">名册为空</td></tr>'}</tbody>
      </table></div>
    </div>`;
}
$('#pr-load').onclick = () => loadPersonnel(true);
$('#pr-slot').onchange = () => loadPersonnel(false);
/* 事件委托：renderPersonnel 会重建卡片，静态绑定会丢按钮 */
document.addEventListener('click', async e => {
  const b = e.target && e.target.closest ? e.target.closest('[data-pr]') : null;
  if (!b) return;
  const action = b.dataset.pr;
  if (action === 'clearOffice' && !confirm('清空职能部门所有人员？\n\n工资与险金会立刻消失，产能归零；存档写入前自动备份。')) return;
  if (action === 'clearStrikes' && !confirm('清空全部罢工与申请记录？\n\n只删记录，不影响人员与现金。')) return;
  if (action === 'rejectAll' && !confirm('驳回全部待批罢工申请？\n\n未获批的停工将不产生运营影响。')) return;
  const slot = Number($('#pr-slot').value) || 1;
  const extra = {};
  if (b.dataset.amt) extra.amt = Number(b.dataset.amt) || 0;
  if (b.dataset.type) extra.type = b.dataset.type;
  try {
    const r = await api('/dev/personnel', { method:'POST', body: JSON.stringify(Object.assign({ slot, action }, extra)) });
    renderPersonnel(r.report);
    toast(r.note || '已完成');
    log('人力财税 · 机位' + slot + ' · ' + (r.note || action));
  } catch (e) { toast('操作失败：' + e.message); }
});

/* ---------------- 连接 ---------------- */
function connect() {
  const es = new EventSource('/api/stream');
  es.onopen = () => { $('#conn').textContent = '已连接本地后端'; $('#dot').parentElement.classList.add('on'); };
  es.onerror = () => { $('#conn').textContent = '连接中断，重连中…'; $('#dot').parentElement.classList.remove('on'); };
  es.addEventListener('catalog', e => { log('事件：机型目录已更新'); loadCatalog(); });
  es.addEventListener('save', e => {
    const d = JSON.parse(e.data || '{}');
    log('事件：机位 ' + d.slot + ' 存档更新（来源 ' + d.source + '）');
    loadSaves(); if (Number($('#slot').value) === d.slot) loadFleet();
  });
  es.addEventListener('import-ready', () => { log('事件：游戏端正在恢复导入的存档并重载'); });
  es.addEventListener('dev-sanlian', e => {
    const d = JSON.parse(e.data || '{}');
    devSanlian = !!d.on; renderDevSanlian();
    log('事件：游戏端三连诱导已' + (devSanlian ? '开启' : '关闭'));
  });
  es.addEventListener('account', e => {
    const d = JSON.parse(e.data || '{}');
    const label = d.event === 'login' ? ('登录：' + d.name) : d.event === 'logout' ? '登出' : ('删除：' + d.name);
    log('事件：本地账号 ' + label + '，游戏端已同步');
    loadAccount();
  });
}

document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + t.dataset.tab));
});
$('#cat-search').oninput = renderCatalog;
$('#new-ac').onclick = () => openForm(null);
$('#drawer-close').onclick = closeForm;
$('#form-cancel').onclick = closeForm;
$('#form-save').onclick = saveForm;
$('#reset-cat').onclick = async () => {
  if (!confirm('恢复原版机型目录？自定义机型与配置修改会丢失（catalog.json 会自动备份）。')) return;
  await api('/catalog/reset', { method: 'POST' }); await loadCatalog(); await loadFleet(); toast('已恢复原版目录');
};
$('#grant').onclick = async () => {
  try {
    const r = await api('/fleet/grant', { method: 'POST', body: JSON.stringify({
      slot: Number($('#slot').value), typeId: $('#grant-type').value,
      mode: $('#grant-mode').value, op: Number($('#grant-op').value)
    }) });
    if (!r.ok) throw new Error(r.msg);
    await loadFleet(); await loadSaves(); toast('已发放 ' + r.ac.uid); log('发放飞机 ' + r.ac.uid + ' ' + r.ac.type);
  } catch (e) { toast(e.message); }
};
$('#slot').onchange = () => { $('#slot-label').textContent = $('#slot').value; loadFleet(); loadSaves(); };
$('#pull').onclick = async () => { await loadSaves(); await loadFleet(); toast('已刷新后端快照'); };
$('#push').onclick = async () => {
  const slot = Number($('#slot').value);
  try {
    const pack = await api('/saves/' + slot);
    await api('/saves/' + slot, { method: 'PUT', body: JSON.stringify({ data: pack.data, source: 'devtools' }) });
    toast('已提示游戏端重新载入该机位'); log('推送机位 ' + slot + ' 到游戏端');
  } catch (e) { toast(e.message); }
};

(async function init() {
  connect();
  try { await loadCatalog(); await loadSaves(); await loadFleet(); await loadDevSanlian(); await loadAccount(); await loadPersonnel(false); log('开发者面板就绪'); }
  catch (e) { $('#conn').textContent = '初始化失败：' + e.message; }
})();
