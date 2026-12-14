/* 枢纽与中转 · 脚本层示例
   ------------------------------------------------------------
   这段代码跑在 Worker 沙箱里，不是游戏主线程。你能用到的只有 api：

     api.on(事件名, 处理函数)      订阅游戏事件（day / month 目前可用）
     api.data.get(k) / set(k,v)   你自己的存档命名空间，随存档走
     api.summary()                只读的经营快照（天数/现金/声望/机队/基地）
     api.toast(文本, 类型)         右下角提示
     api.log(文本)                 写进游戏日志
     api.rng()                     [0,1) 随机数

   拿不到 window / document / fetch / 定时器 —— 这是故意的。
   脚本死循环只会卡死自己这个线程，游戏主循环照常跑。 */
/* 第一次运行留个记号：证明 api.data 真的通到了存档命名空间。
   卸载 mod 后这份数据不会被删，装回来还在。 */
api.data.get('born').then(function (v) {
  if (v == null) return api.data.set('born', Date.now());
});

api.on('day', function (info) {
  const s = api.summary();
  if (!s) return;

  /* 每 30 天做一次小结：把中转设施的经营情况记一笔 */
  if (s.day % 30 !== 0) return;

  api.data.get('notes').then(function (list) {
    list = Array.isArray(list) ? list : [];
    list.push({ day: s.day, cash: Math.round(s.cash / 1e8) });
    if (list.length > 24) list = list.slice(-24);
    api.data.set('notes', list);

    /* 现金比三个月前涨了，给玩家一句正反馈；掉了就提醒可能维护费压太狠 */
    const prev = list.length >= 4 ? list[list.length - 4].cash : null;
    if (prev != null) {
      const delta = Math.round(s.cash / 1e8) - prev;
      if (delta >= 3) api.toast('中转网络开始挣钱了：三个月 +' + delta + ' 亿', 'good');
      else if (delta <= -5) api.log('连续三个月现金下降 ' + delta + ' 亿，检查枢纽维护费是否过高');
    }
  });
});
