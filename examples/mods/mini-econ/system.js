/* 迷你经济学 · L5 系统脚本
   ------------------------------------------------------------
   这是「函数体」文本：宿主会用 new Function('api', ...) 包起来执行，
   脚本里直接使用注入的 api 注册钩子。拿不到 window/document/网络。

   演示四种钩子：
     api.onCost  每天往固定成本里加一笔（分析师工资）
     api.onDay   逐日结算：按研究等级产出「市场情报」，写进自己的存档格
     api.onRoute 修正开线预估（只改白名单数值）
     api.onMonth 每月出一份简报日志

   研究等级来自 api.level('mecon_analytics')，没研究就是 0，
   此时脚本几乎什么都不做——玩法跟着研究走，和原版经济学一个思路。 */

function intelPerDay(lv) {
  return lv <= 0 ? 0 : lv;          // Lv.1/2/3 → 1/2/3 条情报
}
function estBonus(lv) {
  return lv <= 0 ? 0 : 0.04 * lv;   // 预估利润 +4%/8%/12%
}

/* onCost 的钩子签名：payload = { ctx:{value} }，填额外每日固定成本 */
api.onCost(function (p) {
  var lv = api.level('mecon_analytics');
  if (lv > 0) p.ctx.value = 80000 * lv;   // 每级每月 8 万 → 这里按日折算见下
  p.ctx.value = Math.round(p.ctx.value / 30); // 月薪折到天
});

api.onDay(function (s) {
  var lv = api.level('mecon_analytics');
  if (lv <= 0) return;
  var got = intelPerDay(lv);
  var box = api.data.get() || {};
  box.intel = (box.intel || 0) + got;
  box.lastDay = s.day;
  api.data.set(null, box);
});

api.onRoute(function (p) {
  var lv = api.level('mecon_analytics');
  if (lv <= 0 || !p || !p.out) return;
  var bonus = estBonus(lv);
  if (isFinite(p.out.perDay)) p.out.perDay = Math.round(p.out.perDay * (1 + bonus));
  if (isFinite(p.out.profit)) p.out.profit = Math.round(p.out.profit * (1 + bonus));
});

api.onMonth(function (m) {
  var box = api.data.get() || {};
  if (!box.intel) return;
  api.log('收益分析简报：累计市场情报 ' + box.intel + ' 条，本月已随日结算归档。');
});

api.log('迷你经济学系统脚本已就绪（需在研究页完成「航线收益分析室」后生效）。');
