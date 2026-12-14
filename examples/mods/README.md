# 模组开发手册

> 适用版本：**v1.0.12 及以后**（新增声明式研究/UI、系统脚本钩子）
> 旧版能力（设施、Worker 脚本、信任门）见 §11–§12，本版在其之上新增 L4/L5。
> 相关代码：`backend/mods.js`（扫描 / 校验 / 合并）、`backend/store.js`（基础层 / mod 层 / 信任表）、`backend/index.js`（API 与静态路由）、`game/js/mod/host_v5.1.2.js`（宿主：注册表 / 效果 / 事件 / 沙箱 / 面板）、`game/bridge/bridge.js`（`applyCatalog` 热更新）

---

## 0. 一句话说清「能做什么、不能做什么」

mod 分五层能力，**逐层加码，也逐层加风险**：

| 层 | 载体 | 能做什么 | 需要信任 |
|---|---|---|---|
| **L1 数据** | `aircraft.json` | 加机型、改参数、改涂装、改分类名 | 不需要 |
| **L2 规则** | `content.json` | 加**设施**（建在机场上、带等级、每天付维护费）、通过六个效果字段改写客流 / 票价 / 成本 / 声望 | 不需要 |
| **L3 脚本** | `script.js` | 订阅每日事件、读写自己的存档数据、弹提示、写日志（Worker 沙箱） | **需要玩家手点「运行脚本」** |
| **L4 声明扩展** | `content.json` | 追加**研究项**、注册**侧栏页面**（纯文本卡片） | 不需要 |
| **L5 系统脚本** | `system.js` | 用同步钩子参与逐日/月结算、修正开线预估、改现金与记账——可实现「经济学」级玩法 | **需要信任，且声明 `system` 权限** |

明确的红线：

| 不能做 |
|---|
| 改存档结构、改内核函数、操作 DOM（L1–L4） |
| 访问网络、读写存档目录以外的文件 |
| 在 L1/L2/L4 里执行任何代码（`content.json` 只认数据） |
| L5 拿不到 `window` / `document` / `fetch`，只能走受控 `api` |

**为什么这样切**：不想写代码的作者只写数据（L1/L2/L4），一行代码不碰，永远不因版本升级坏掉；想做复杂玩法的作者用 L5——它在主线程同步跑、能改游戏数值，但每次钩子调用前拍快照、出错自动回滚，写不死玩家存档。L3 保留给只需事后观察的场景。详见 §13（L4/L5）。

---

## 1. 三分钟上手

### 1.1 找到 mods 目录

| 运行方式 | mods 目录 |
|---|---|
| exe 便携模式（默认） | `<exe 同目录>/.Airlines/mods/` |
| exe 目录不可写（Program Files / 只读盘） | `%APPDATA%\Airlines Projects 本地学习版\data\mods\` |
| 开发模式 `npm start` | 项目 `data/mods/` |
| 设了 `AP_DATA_DIR` | `%AP_DATA_DIR%/mods/` |

不用记路径：游戏菜单 **数据 → 打开 mods 目录** 会直接打开当前生效的那个。

### 1.2 最小可用 mod

```
.Airlines/mods/hello/
  manifest.json
  aircraft.json
```

```json
{
  "schemaVersion": 1,
  "id": "hello",
  "name": "我的第一个机型包",
  "version": "1.0.0",
  "author": "你的名字",
  "description": "加一架虚构支线客机",
  "aircraft": "aircraft.json"
}
```

```json
[
  {
    "id": "HELLO1",
    "name": "Hello HE-1",
    "short": "HE-1",
    "mfr": "Hello Aircraft",
    "cat": "rjet",
    "seats": 96,
    "range": 2600,
    "speed": 820,
    "fuel": 2.8,
    "price": 52000000,
    "lease": 250000,
    "upkeep": 130000,
    "runway": 1700,
    "year": 2027,
    "tier": 0,
    "len": 34.5,
    "dia": 3.1,
    "fin": 10.5,
    "eng": 2,
    "mount": "wing",
    "note": "自制的短跑道支线机。"
  }
]
```

### 1.3 让它生效

1. 放好文件；
2. 菜单 **数据 → 重新扫描 mods**（会弹出清单，写清每个 mod 加载了几个机型、有没有错误）；
3. 游戏端**不用重开**：后端广播 `catalog` 事件，`bridge.applyCatalog()` 重建 `AIRCRAFT / AC_BY_ID / AC_ART / AC_GET`，界面立即刷新。

> 注意：**没有文件监听**。手动往目录里丢文件后必须重扫（或重启），否则看不到 —— 这是为了不把半写状态读进来。

---

## 2. 目录与文件

```
.Airlines/mods/<mod-id>/
  manifest.json        必需。清单。
  aircraft.json        可选。机型数组；文件名可在 manifest.aircraft 里改。
  preview.html         可选。自带预览页，用现成渲染器画侧视图（详见 §6.1）。
  任意图片 / 说明文件   可选。后端把整个目录挂到 /mods/<mod-id>/ 下只读访问。
```

约定：

- `<mod-id>` 建议与 `manifest.id` 一致（不一致时以 `manifest.id` 为准，目录名只用于排序）。
- 目录内文件名建议全 ASCII；中文名能读，但某些解压工具下容易乱码。
- 以 `.` 开头的目录会被跳过（`.git`、`.DS_Store` 之类）。

---

## 3. `manifest.json` 完整字段

| 字段 | 类型 | 必需 | 默认 | 说明 |
|---|---|---|---|---|
| `schemaVersion` | number | — | `1` | 清单格式版本，当前只有 1 |
| `id` | string | **是** | 目录名 | mod 唯一标识，只允许 `A-Za-z0-9_.-`；重复时**先扫到的生效**，后者报错 |
| `name` | string | — | `id` | 显示名，≤60 字 |
| `version` | string | — | `''` | 语义化版本，仅展示 |
| `author` | string | — | `''` | 作者 |
| `description` | string | — | `''` | 一句话说明，≤240 字 |
| `enabled` | boolean | — | `true` | `false` = 作者默认不启用（玩家仍可手动开） |
| `gameVersion` | string | — | `''` | 目标游戏版本，如 `"5.1.2"`；仅提示，不做强制校验 |
| `aircraft` | string \| array | — | 自动找 `aircraft.json` | 机型来源：同目录内的文件名，或直接内联数组 |
| `art` | object | — | — | 造型覆盖表：`{ "机型id": { ...造型参数 } }` |
| `catName` | object | — | — | 分类名覆盖：`{ "narrow": "窄体干线" }` |

几个容易踩的点：

- `aircraft` 写成文件名时**不能**跑出 mod 目录（`../catalog.json` 会被拒绝并报错）；
- 两个 mod 的 `id` 重复时，第二个整个不加载；
- `art` 既可以放 manifest 级（按 id 批量给），也可以写在每个机型对象里；两处都写时**机型对象里的优先**。

---

## 4. 机型字段参考

字段与开发者面板「机型配置」完全一致；缺省字段由 `FIELD_DEFAULTS` 补齐（`backend/catalog.js`）。

### 4.1 身份与文案

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `id` | string | **必需** | `A-Za-z0-9_-`，**保留大小写**；建议全大写或与原版一致（`A320ceo` 这种混写也行） |
| `name` | string | `id` | 全名，如 `COMAC C929` |
| `short` | string | `id` | 简称，列表/下拉框显示 |
| `label` | string | `short` | 后端派生，不用手写 |
| `mfr` | string | `自制` | 制造商 |
| `year` | number | `2026` | 投入运营年份，参与机龄显示 |
| `note` | string | — | 详情页描述，一两句话为宜 |

### 4.2 经济与性能（数值请贴近原版量级）

| 字段 | 单位 | 默认 | 影响 |
|---|---|---|---|
| `price` | 元 | `8e7` | 购机价。原版区间：支线 0.6–1.2 亿、窄体 3–6 亿、宽体 6–10 亿 |
| `lease` | 元/天 | `4e5` | 日租金；押金 = `lease × 3`，租买对比也按它折算。经验比例 `price / lease ≈ 200 天` |
| `upkeep` | 元/月 | `1.5e5` | 维护费，模拟里按 `upkeep / 30` 逐日扣 |
| `fuel` | 系数 | `3` | 油耗系数（相对值），航段油费 ≈ `距离 × fuel × 基准价 × 油价指数`。支线 2.4–3.0，窄体 3.0–3.6，宽体 4.2–5.4 |
| `speed` | km/h | `830` | 巡航速度，决定轮挡时间 `距离/speed + 0.55h`。涡桨 480–560，窄体 800–850，宽体 880–920 |
| `range` | km | `4000` | 航程上限，超过的航线开不了 |
| `runway` | m | `2400` | 最短跑道要求 |
| `tier` | 0–3 | `0` | 解锁档位：需声望 ≥ `TIER_REP[tier]`（当前 `[0, 12, 32, 58]`）。大于 3 会被夹到 3 |

### 4.3 载运与外形

| 字段 | 单位 | 默认 | 说明 |
|---|---|---|---|
| `seats` | 座 | `150` | 客机座位数 |
| `payload` | 吨 | `0` | **货机专用**：`seats` 设 0 时按吨位算运力（内部按 `payload × 100` 折算座位当量） |
| `cat` | 枚举 | `narrow` | `rjet` 支线喷气 / `prop` 涡桨支线 / `narrow` 窄体干线 / `wide` 宽体洲际 / `jumbo` 巨无霸 / `cargo` 货机 / `super` 超音速。**必须是这七个之一**，否则界面分类名会显示成 `undefined` |
| `eng` | 台 | `2` | 发动机数量；≥4 会画四发 / 六发排布 |
| `mount` | 枚举 | `wing` | `wing` 翼吊 / `tail` 尾吊 / `tri` 三发 |
| `len` | m | `34` | 机身长度，渲染比例的主要来源 |
| `dia` | m | `3.2` | 机身直径，决定粗细 |
| `fin` | m | `10` | 垂尾高度 |

> `cat` 是最容易错的一个：它不是自由文本。写错不报错，但列表里会出现 `undefined` 字样 —— 这是 v1.0.4 修过的历史 bug，别再踩。

### 4.4 造型参数 `art`

造型分两层：

1. **原版机型**（62 架）外形写在渲染器的 `MODEL` 表里，按 id 硬编码；`art` 只微调少数键（`wingPos`、`noseDoor`），**改不动机头 / 尾翼 / 发动机形态**。
2. **新增机型**（你的 mod 提供的 id）不在 `MODEL` 表里，此时 `art` 里的造型参数**全部生效** —— 这是 v1.0.10 起的行为，目的就是让自制机型不至于全长一个样。

| 键 | 取值 | 作用 |
|---|---|---|
| `nose` | `airbus` / `boeing` / `ejet` / `crj` / `ogive` / `wide` / `jumbo` / `blunt` / `needle` / `prop` / `md`；友好别名 `round`（≈airbus）、`sharp`（≈boeing） | 机头剖面：圆头、尖头、长椭圆、针刺、钝头、涡桨 |
| `highWing` | `true` | 上单翼（涡桨支线、运输机） |
| `ttail` | `true` | T 型尾翼 |
| `tip` | `winglet` / `none` / … | 翼梢装置 |
| `gear` | `n2` / `w4` | 起落架：双轮 / 四轮小车 |
| `delta` | `true` | 三角翼（超音速） |
| `twin` | `true` | 双垂尾 |
| `dorsal` | 数值 | 背鳍高度 |
| `sweepK` / `dropK` / `chordK` / `tailK` | 数值 | 后掠、下垂、翼根弦长、尾段长度的倍率，常见 2.2–4.6，越大越夸张 |
| `wingPos` | 0–1 | 机翼纵向位置，0.30 靠前、0.40 靠后 |
| `noseDoor` | `true` | 机头货舱门（货机用） |

涡桨注意：`nose: "prop"` 会画出机头桨盘；机翼上的桨叶还要**在机型对象上**加 `"prop": true`（这是机型级字段，不是 `art` 里的键）。

---

## 5. 加载与合并规则

### 5.1 判定顺序

```
catalog.json（原版 62 架 + 面板改动 + hidden 屏蔽表）
   ↑ 基础层：唯一会写盘的一层
mods/*/manifest.json
   ↑ mod 层：每次读取时合并，永不落盘
= GET /api/catalog 的运行时视图
```

### 5.2 冲突与删除

| 情况 | 行为 |
|---|---|
| mod 机型 id 与原版 / 面板机型同名 | **mod 覆盖**（否则 mod 无法随版本更新自己的机型）；`/api/mods` 的 `conflicts`、面板的 `modShadow` 会标出来 |
| 两个 mod 用同一个机型 id | 按**目录名排序**，先者生效，后者不生效并记进 `conflicts` |
| 在面板里删掉一个 mod 机型 | 不删 mod 文件，而是写入 `catalog.json` 的 `hidden[]` 屏蔽；视图里消失，存档里已有的飞机按「未知机型」保底显示 |
| 面板重新加回同一 id | 自动解除屏蔽 |
| 「重置目录」 | 恢复原版 62 架，并**清空屏蔽表** |
| 删掉整个 mod 目录 | 干净卸载：机型从视图消失，`catalog.json` 从未被污染，存档不受影响 |

### 5.3 存档怎么受影响

存档里 `fleet[].type` 存的是机型 **id 字符串**，不是对象。所以：

- 装 mod 前买的飞机，装 mod 后不受影响；
- 装了 mod 买的飞机，**卸载 mod 后仍在存档里**，只是界面显示为未知机型、不能开新航线（回滚：装回 mod，或删掉那几架）；
- mod 机型 id 大小写与原版写法不同也没关系，匹配全程大小写不敏感（`AC_GET` / `AC_BY_ID` 小写别名 + 渲染器 `art()` 兜底）。

---

## 6. 调试

### 6.1 自带预览页（强烈推荐）

mod 里放一个 `preview.html`，作者和玩家都能直接看造型对不对：

```html
<script src="/game/js/core/util_v5.1.2.js"></script>
<script src="/game/js/data/aircraft_v5.1.2.js"></script>
<script src="/game/js/render/aircraft_v5.1.2.js"></script>
<script src="/game/js/render/livery_v5.1.2.js"></script>
<script>
  const cat = await (await fetch('/api/catalog')).json();
  window.AIRCRAFT = cat.aircraft; window.AC_ART = cat.art || {};
  if (window.AC_ALIAS) AC_ALIAS();
  const lv = Livery.base(); lv.title = ''; lv.showTitle = false;
  document.body.innerHTML = ACRender.render('HELLO1', lv, {});
</script>
```

访问 `http://127.0.0.1:37821/mods/<mod-id>/preview.html`。`examples/mods/c929-pack/preview.html` 是可用的完整版本。

### 6.2 接口速查

| 接口 | 用途 |
|---|---|
| `GET /api/mods` | 清单：每个 mod 的 `enabled / aircraft / warnings / error / conflicts / dir` |
| `POST /api/mods/reload` | 强制重扫并广播（等同菜单项） |
| `POST /api/mods/toggle` | `{ "id": "hello", "enabled": false }` 关闭 / 打开某个 mod |
| `GET /api/catalog` | 运行时视图；mod 机型的 `source` 为 `mod:<id>`，另有 `mods` / `modReport` 明细 |
| `GET /mods/<id>/...` | 读 mod 目录里的文件（限定目录内，拒绝 `..`） |

命令行验证（端口以启动日志为准）：

```bash
curl -s http://127.0.0.1:37821/api/mods
curl -s http://127.0.0.1:37821/api/catalog \
  | node -e "let b='';process.stdin.on('data',d=>b+=d).on('end',()=>{const j=JSON.parse(b);console.log(j.aircraft.filter(a=>/^mod:/.test(a.source||'')).map(a=>a.id))})"
```

### 6.3 启动日志

```
[mods] <mods 目录>  已启用 1 / 共 1，新增机型 2
[mods] hello 加载失败：manifest.json 缺失或不是合法 JSON
[mods] hello：第 2 项无效：id 必须是非空字符串
```

启动时打印一次；之后重扫看弹窗与 `GET /api/mods`。

### 6.4 常见错误对照表

| 现象 | 原因 | 处理 |
|---|---|---|
| 机型根本不出现 | 没重扫；或 `manifest.aircraft` 指向的文件不存在 | 点「重新扫描 mods」，看弹窗里的 `error` |
| `GET /api/mods` 里 `error` 有值 | manifest 不是合法 JSON / `id` 含非法字符 / aircraft 路径越界 | 按提示改；JSON 用编辑器校验一次 |
| 机型出现了但分类显示 `undefined` | `cat` 不在七个枚举里 | 改成 `rjet/prop/narrow/wide/jumbo/cargo/super` |
| 机型出现了但字段是 `NaN` / `—` | `seats/range/price` 等写成了字符串或 null | 数值字段一律用数字；后端会把非法值退回默认值 |
| 造型跟预期不一样 | 该 id 已经存在于原版 `MODEL` 表（覆盖原版机型时造型以原版为准） | 换一个自己的 id，或只调 `wingPos/noseDoor` |
| 面板改了参数但不生效 | 同一个 id 正被 mod 覆盖（`modShadow`） | 改 mod 里的 `aircraft.json`，或先关掉该 mod |
| 面板删了 mod 机型，想让回来 | 已写入 `hidden[]` 屏蔽表 | 面板重新添加同 id，或「重置目录」 |
| 游戏里出现一批未知机型 | 卸载了 mod，存档里还有它的飞机 | 装回 mod，或删掉那几架 |

---

## 7. 兼容与限制

| 项 | 限制 |
|---|---|
| mod 数量 | 最多 64 个目录 |
| 单 mod 机型 | 最多 200 架（超出只加载前 200，并记 warning） |
| 单条机型非法 | 只跳过该条并记 `warnings`，同 mod 其余照常加载 |
| 整体 mod 非法 | manifest 坏 / id 重复 / 路径越界 → 整个 mod 不加载并报错 |
| 内容限制 | L1/L2 不执行任何 JS；L3 脚本跑在 Worker 里，无 DOM / 无网络 / 无定时器 |
| 版本 | `schemaVersion` 当前固定 1；`gameVersion` 仅提示，不做拦截 |

**存档安全**：加载器只读 `catalog.json` 与 `mods/`，从不写存档；`backups/`、`rollback-kept/` 行为不受影响。唯一会写 `catalog.json` 的是面板操作与「重置目录」。

---

## 8. 发布与分享

把整个 mod 目录压成 zip 即可，玩家解压到 `mods/` 下 —— 最终结构必须是 `mods/<id>/manifest.json`，**不要多套一层目录**。

建议包含：

```
hello/
  manifest.json      ← id / name / version / author / description 写全
  aircraft.json
  preview.html       ← 有它，玩家装完能自己验证
  README.md          ← 改了什么、数值依据、已知问题
```

不要包含：`.exe`、`.dll`、来路不明的 `.js`（只有 manifest 里 `script` 指向的那一个会被执行）、别人的美术资源、真实航司商标。

---

## 9. FAQ

**Q：能给 mod 加新航司 / 新机场 / 新事件吗？**
A：当前不支持。加载器只覆盖机型目录（外加 `catName` 分类文案）。机场、航司、事件都写死在游戏脚本里，动它们要改代码，不在 mod 边界内。

**Q：能改原版机型的数值吗？**
A：能，但有前提：该 id 只要还存在于 `catalog.json`，mod 覆盖就生效；之后面板再改同一个 id 会被 mod 挡住（`modShadow`）。想长期维护「原版数值补丁」，建议在 mod 说明里写清它和面板编辑互斥。

**Q：改了 mod 版本号，存档会不认吗？**
A：不会。版本号只用于展示，机型靠 `id` 匹配。

**Q：卸载 mod 后存档会不会崩？**
A：不会崩。飞机实例还在，只是变成未知机型；装回 mod 就恢复。

**Q：为什么我给原版机型写 `nose: "needle"` 没变化？**
A：原版 62 架的造型以渲染器 `MODEL` 表为准（保证原版观感不被 mod 改坏），`art` 只对**新 id** 完全生效。想试机头，用一个新的 id。

---

## 10. 参考实现

- `examples/mods/c929-pack/` —— 两架机型 + 自带预览页，最小完整示例。
- `backend/mods.js` —— 扫描、校验、合并的全部逻辑（约 300 行，读得完）。
- 根目录 `README.md` §13.3 —— 加载器设计取舍与实测记录。

---

## 11. L2：设施与效果（加玩法，不写代码）

设施是「往某个机场挂一个带等级的东西」。它是在**不执行代码**的前提下，mod 能给游戏增加实质玩法的主要手段。

### 11.1 最小设施 mod

`manifest.json` 加一行 `content`：

```json
{
  "schemaVersion": 2,
  "id": "my-hub",
  "name": "我的枢纽包",
  "version": "1.0.0",
  "content": "content.json"
}
```

`content.json`：

```json
{
  "facilities": [
    {
      "id": "transferHall",
      "name": "中转厅",
      "desc": "一句玩家看得懂的话，会显示在卡片上。",
      "uniquePerHub": true,
      "levels": [
        { "cost": 320000000, "upkeep": 600000, "effects": { "dem": 0.06 } },
        { "cost": 650000000, "upkeep": 950000, "effects": { "dem": 0.13, "q": 0.01 } }
      ]
    }
  ]
}
```

放进去 → 菜单「数据 → 重新扫描 mods」→ 进「机场」页，底部出现「枢纽设施」区块。

### 11.2 字段表

**设施**

| 字段 | 类型 | 必需 | 说明 |
|---|---|---|---|
| `id` | string | ✅ | 只允许 `A-Za-z0-9_.-`，全局唯一（多 mod 撞了按目录名先到先得） |
| `name` | string | | 卡片标题，默认用 id |
| `desc` | string | | 一句话说明 |
| `uniquePerHub` | bool | | 默认 `true`：每个机场只能建一座 |
| `levels` | array | ✅ | 1–8 级，**每级写的是“到这个等级时的总效果”，不是增量** |

**等级**

| 字段 | 说明 |
|---|---|
| `cost` | 建造 / 升到这一级要花的钱（元）。建议 1e8–2e9 量级，比一架飞机略便宜 |
| `upkeep` | 建成后每天扣的维护费（元）。原版单机日维护约 15 万，别超过它的 10 倍 |
| `effects` | 见下表 |

**效果字段（只有这六个，多写会被忽略并记警告）**

| 字段 | 含义 | 合理范围 |
|---|---|---|
| `dem` | 客流乘数增量。`0.06` = 从该机场出发的航线客流 +6% | -0.9 ~ 3 |
| `q` | 上座率吸引力，直接加分（绝对值） | -0.3 ~ 0.3 |
| `fare` | 票价乘数增量 | -0.5 ~ 1 |
| `costMul` | 每班成本乘数增量 | -0.5 ~ 1 |
| `fixedCost` | 每日固定成本（元），与 `upkeep` 二选一 | 0 ~ 5e8 |
| `repPerDay` | 每日声望增减 | -3 ~ 3 |

超出范围会被夹到边界并在面板里报出，不会静默生效。

### 11.3 效果是怎么生效的

- 只影响**从该机场出发**的航线（`metrics()` 里的 `o.from`）。
- 计算是同步查表 + 按机场缓存，所以航线预览、地图、机队页那一帧几百次调用也不掉帧。
- 买 / 升级后会立刻清缓存，数值即时变化。
- 维护费进 `daily()` 的固定成本，和员工工资、租金并列。

### 11.4 存档与卸载

- 拥有关系存在 `save.modData.fac[机场代码]["modId:设施id"] = 等级`。
- **卸载 mod 不清数据**：装回来等级还在。
- 设施定义不在了就静默跳过，不会报错、不会把存档判坏。

---

## 12. L3：脚本层

### 12.1 默认不运行

带 `script` 的 mod，加载后状态是 `untrusted`。玩家必须在「机场」页看到提示条、把权限看完、点「运行脚本」，才会启动。信任记录写在 `mods.json`，关掉 mod 不会清掉它。

### 12.2 manifest 声明

```json
{
  "script": "script.js",
  "permissions": ["save:read", "save:write", "log", "toast"]
}
```

| 权限 | 允许的事 |
|---|---|
| `save:read` | `api.data.get()` |
| `save:write` | `api.data.set()` |
| `log` | `api.log()` 写游戏日志 |
| `toast` | `api.toast()` 弹提示 |

没声明的能力调用会被拒绝并返回错误，**不会静默失败**。

### 12.3 可用 API

```js
api.mod                    // 自己的 mod id
api.on(事件名, fn)          // 订阅事件
api.data.get(k)            // Promise；不带参数返回整个命名空间
api.data.set(k, v)         // Promise；值会 JSON 序列化
api.summary()              // Promise：{day, cash, rep, fleet, routes, bases, hq}，只读
api.toast(文本, 'good')     // Promise
api.log(文本)               // Promise
api.rng()                  // Promise<[0,1)>，别用 Math.random，以后要做可复现
```

**事件**：`day`（每日结算后，`{day, fixed, modCost}`）、`month`。事件只带只读数据，要改局面必须走 API。

### 12.4 沙箱边界

- 跑在独立 Worker 线程，拿不到 `window` / `document` / DOM。
- `fetch` / `XMLHttpRequest` / `WebSocket` / `importScripts` 都被遮成 `undefined`。
- 死循环只会卡死自己那条线程，游戏主循环照跑。
- 启动时机是**进入游戏之后**（存档已就位），不是加载目录时。

### 12.5 一个能跑的例子

`examples/mods/hub-transfer/script.js`：

```js
api.data.get('born').then(function (v) {
  if (v == null) return api.data.set('born', Date.now());
});

api.on('day', function (info) {
  const s = api.summary();
  if (!s || s.day % 30 !== 0) return;
  api.data.get('notes').then(function (list) {
    list = Array.isArray(list) ? list : [];
    list.push({ day: s.day, cash: Math.round(s.cash / 1e8) });
    if (list.length > 24) list = list.slice(-24);
    api.data.set('notes', list);
  });
});
```

注意：`api.*` 全是 Promise，**不要在 `metrics` 那种同步链路里指望脚本改数值**。要改客流就用 L2 的 `effects`，脚本只负责“事件驱动 + 状态记录 + 提示”。

---

## 13. L4 声明扩展 + L5 系统脚本（经济学级玩法）

L1–L3 的共同短板：脚本在 Worker 里**异步**跑，只能在事后读事件、写自己的小格子，进不了同步主循环。所以像「经济学」那种**带状态、逐日结算、影响现金流和开线预估**的玩法，用 L1–L3 做不了。L4/L5 就是为此准备的。

完整可运行范例见 [`mini-econ/`](mini-econ/)（含 manifest / content / system.js / preview）。

### 13.1 L4 声明扩展（无需信任）

在 `content.json`（或 manifest 的内联 `content`）里加 `research[]` 和 `ui[]`：

```json
{
  "research": [
    {
      "id": "mecon_analytics", "cat": "econ", "name": "航线收益分析室",
      "cost": 120, "icon": "chart", "tone": "blue",
      "desc": "解锁逐日情报与开线预估修正。",
      "req": [], "eff": { "econ": 1 },
      "levels": [
        { "name": "数据分析组", "cost": 120, "desc": "情报 +1 / 日，预估 +4%" },
        { "name": "收益管理室", "cost": 180, "desc": "情报 +2 / 日，预估 +8%" }
      ]
    }
  ],
  "ui": [
    {
      "id": "miniecon", "name": "收益分析", "icon": "chart", "tone": "blue",
      "blocks": [
        { "kind": "title", "title": "我的研究页" },
        { "kind": "note", "title": "说明", "text": "纯文本卡片，不含 HTML。" },
        { "kind": "value", "key": "intel", "title": "情报", "value": "动态值由脚本写" }
      ]
    }
  ]
}
```

- **研究项**：注入到游戏研究树，`Research.has/level/eff` 立即认得它；`eff` 支持原版模块标记（cargo/wide/hr/legal/econ…）和数值字段（dem/q/fare/costMul/repPerDay）。`levels[]` 提供可升级研究（和法务部一样）。每个 mod 最多 24 项。
- **UI 页**：在左侧栏注册一个新按钮和页面，页面里只能放**转义后的纯文本块**（title/note/value），没有 HTML、没有脚本，因此升级游戏也不会画崩。每个 mod 最多 16 页、每页 40 块。
- 这两类都**不需要信任**，没有执行代码。id 冲突时按目录名排序先到先得，冲突记进 `conflicts`。

### 13.2 L5 系统脚本（需信任 + system 权限）

manifest 里声明系统脚本入口和权限：

```json
{
  "system": "system.js",
  "permissions": ["system", "save:read", "save:write", "log", "config"]
}
```

`system.js` 是**函数体文本**：宿主用 `new Function('api', ...)` 在主线程执行，脚本直接用注入的 `api` 注册钩子。拿不到 `window` / `document` / `fetch` / `WebSocket`。

```js
api.onCost(function (p) {
  // 每天往固定成本里加钱；p.ctx.value = 金额（元）
  var lv = api.level('mecon_analytics');
  p.ctx.value = lv > 0 ? Math.round(80000 * lv / 30) : 0;
});
api.onDay(function (s) {          // 逐日结算后触发
  var lv = api.level('mecon_analytics');
  if (lv <= 0) return;
  var box = api.data.get() || {};  // 读写自己的存档命名空间
  box.intel = (box.intel || 0) + lv;
  api.data.set(null, box);         // null = 整体替换
});
api.onRoute(function (p) {        // 开线预估修正
  var lv = api.level('mecon_analytics');
  if (lv <= 0) return;
  var bonus = 0.04 * lv;
  if (isFinite(p.out.perDay)) p.out.perDay = Math.round(p.out.perDay * (1 + bonus));
});
api.onMonth(function (m) { api.log('月度简报'); });
```

**四类钩子**：

| 钩子 | 触发点 | payload | 能做什么 |
|---|---|---|---|
| `onCost` | 每日固定成本结算 | `{ ctx: { value } }` | 填 `ctx.value` 加一笔每日成本 |
| `onDay` | 当天各玩法结算后 | `{ day, fixed, modCost }` | 读状态、写自己的数据、`api.spend/earn` 改现金 |
| `onRoute` | 每次开线预估 | `{ route, out }` | 改 `out` 的 pax/lf/revenue/cost/profit/perDay（仅有限数值被接受） |
| `onMonth` | 每月结算 | `{ day }` | 月度结算、日志 |

**受控 API**（全部同步，无 Promise，这是与 L3 的关键区别）：

| 接口 | 说明 |
|---|---|
| `api.state()` | 读受控状态快照（day/cash/rep/fleet/routes/bases/hq/research），只读 |
| `api.level(id)` / `api.has(id)` | 查研究等级 / 是否完成 |
| `api.data.get(k)` / `set(k,v)` | 读写自己的存档格；`get()` 不带参数取整个命名空间，`set(null,v)` 整体替换 |
| `api.spend(n, why)` / `api.earn(n, why)` | 受控改现金，同时记账到当日收支与日志 |
| `api.toast(s)` / `api.log(s)` | 弹提示 / 写事件日志 |
| `api.rng()` | 取可复现随机数（不给 Math.random） |

### 13.3 L5 的安全边界

- **默认不运行**：必须在面板点「运行脚本」信任，且 manifest 声明了 `system` 权限；信任表与 L3 共用。
- **出错自动回滚**：每次钩子调用前对 `cash / rep / 当日收支 / 自己的数据格` 拍快照，脚本抛错就回滚这几个字段、记一条错误，其他 mod 与游戏主循环不受影响。
- **改不了存档结构**：只能写 `modData.mods[自己的 id]`，碰不到原版 `State.G` 的字段结构（改现金只走 `spend/earn`）。
- **卸载安全**：删掉 mod 后研究项与 UI 页一并消失，`modData` 里的数据保留，重装回来进度还在。
- **不是恶意代码沙箱**：这是单机 + 玩家自己点信任的模型，目标是「写错不死档」，不是「防黑客」。只信任你了解的作者。

### 13.4 验证

```bash
npm run verify        # 含 L4/L5 接线静态检查
npm run verify:mods   # L4/L5 运行时测试：注入、钩子、回滚、命名空间读写（8 项）
```

---

## 14. 什么时候该用哪一层

| 你想做的 | 用哪层 | 为什么 |
|---|---|---|
| 加飞机、改参数 | L1 | 零风险 |
| 加建筑 / 设施 / 升级树 | L2 | 效果是数据，卸载安全 |
| 加一条经济规则（税、补贴、油价冲击） | L2 的 `effects` 组合 + L3 事件提示 | 规则能声明就别写代码 |
| 做成就、档案、按天推进的剧情 | L3 | 需要状态与事件 |
| 追加研究项、给侧栏加说明页 | L4 | 纯数据，免信任 |
| 做带逐日结算、影响现金流/预估的玩法（如经济学） | L5 | 同步钩子 + 出错回滚，能进主循环 |
| 改航线算法、改存档格式 | 都不行 | 这是内核边界 |
