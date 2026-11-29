const { useState, useEffect } = React;
return function Panel({ settings, draftSettings, setSettings, toast }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sfInput, setSfInput] = useState('');
  const [mmInput, setMmInput] = useState('');

  const cfg = draftSettings || settings || {};
  const editable = typeof setSettings === 'function';
  const set = (k, v) => { if (editable) setSettings({ [k]: v }); };

  const load = async (force = false) => {
    setBusy(true);
    try {
      const r = await call(force ? '/state?force=1' : '/state');
      setData(r);
      if (force) toast('余额已刷新');
    } catch (e) {
      toast('刷新失败：' + e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { load(false); }, []);

  const calibrate = async (provider, rawVal) => {
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num < 0) { toast('请输入有效余额数字'); return; }
    setBusy(true);
    try {
      const r = await call('/calibrate', { provider, balance: num });
      if (r.data) setData(r.data);
      else await load(false);
      if (provider === 'siliconflow') setSfInput('');
      else setMmInput('');
      toast(r.message || '校准成功');
    } catch (e) {
      toast('校准失败：' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const fmt = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? '—' : '¥' + Number(n).toFixed(2));
  const ds = data?.deepseek || {};
  const sf = data?.siliconflow || {};
  const mm = data?.minimax || {};

  return h('div', { className: 'ab-grid' },
    h(ui.Card, {
      title: 'DeepSeek 官方（实时真实余额）',
      right: h(ui.Btn, { small: true, disabled: busy, onClick: () => load(true) }, busy ? '刷新中…' : '↻ 立即刷新'),
      desc: '直接调用 DeepSeek 官方 /user/balance 接口实时查询，并按每日快照统计今日实际花费。',
    },
      h(ui.Row, { label: '当前总余额' },
        h('b', { style: { fontSize: '18px', color: ds.ok && ds.total < (cfg.alertThresholdCny ?? 10) ? '#e04f5f' : 'inherit' } },
          ds.ok ? fmt(ds.total) : (ds.error || '加载中…')),
        ds.ok ? h('span', { className: 'ab-muted', style: { marginLeft: 10 } },
          `充值 ${fmt(ds.toppedUp)} ｜ 赠金 ${fmt(ds.granted)}`) : null),
      h(ui.Row, { label: '今日实际消耗' },
        h('span', { className: 'ab-note' }, ds.todaySpend !== null && ds.todaySpend !== undefined ? fmt(ds.todaySpend) : '今日首次记录中')),
      h(ui.Row, { label: '官方控制台' },
        h('a', { href: ds.consoleUrl || 'https://platform.deepseek.com/usage', target: '_blank', rel: 'noreferrer' }, '打开 DeepSeek 用量账单 ↗'))),

    h(ui.Card, {
      title: '硅基流动（本地精准记账 + 校准估算）',
      desc: sf.apiNote || '国内站已下线余额接口（410 Gone），录入一次官网余额后自动按生图/小模型调用扣减估算。',
    },
      h(ui.Row, { label: '预估剩余余额' },
        h('b', { style: { fontSize: '16px' } }, sf.estBalance !== null && sf.estBalance !== undefined ? fmt(sf.estBalance) : '未校准（请填下方官网余额）'),
        sf.calibrated ? h('small', { className: 'ab-muted', style: { marginLeft: 8 } }, `基准 ${fmt(sf.calibrated.balance)}（${sf.calibrated.date}）`) : null),
      h(ui.Row, { label: '今日 / 本月估耗' },
        h('span', { className: 'ab-note' }, `${fmt(sf.todayCny)} / ${fmt(sf.monthCny)}（今日自拍画图 ${sf.todayImages || 0} 张，分析 ${sf.todayLlmCalls || 0} 次）`)),
      h(ui.Row, { label: '校准官网余额（¥）' },
        h('input', { className: 'ab-input', type: 'number', step: '0.01', placeholder: '输入官网余额', value: sfInput, onChange: e => setSfInput(e.target.value), style: { width: 130 } }),
        h(ui.Btn, { small: true, disabled: busy, onClick: () => calibrate('siliconflow', sfInput) }, '保存校准'),
        h('a', { href: sf.consoleUrl || 'https://cloud.siliconflow.cn/expensebill', target: '_blank', rel: 'noreferrer', style: { marginLeft: 10 } }, '去官网看余额 ↗'))),

    h(ui.Card, {
      title: 'MiniMax 桐乃语音（本地字数计费 + 校准估算）',
      desc: mm.apiNote || '按 speech-2.8-hd 实际合成字数估算，本地 SHA-256 缓存命中记 0 费用。',
    },
      h(ui.Row, { label: '预估剩余余额' },
        h('b', { style: { fontSize: '16px' } }, mm.estBalance !== null && mm.estBalance !== undefined ? fmt(mm.estBalance) : '未校准（请填下方官网余额）'),
        mm.calibrated ? h('small', { className: 'ab-muted', style: { marginLeft: 8 } }, `基准 ${fmt(mm.calibrated.balance)}（${mm.calibrated.date}）`) : null),
      h(ui.Row, { label: '今日 / 本月估耗' },
        h('span', { className: 'ab-note' }, `${fmt(mm.todayCny)} / ${fmt(mm.monthCny)}（今日新合成 ${mm.todayCalls || 0} 条 / ${mm.todayChars || 0} 字，缓存命中省费 ${mm.todayCacheHits || 0} 次）`)),
      h(ui.Row, { label: '校准官网余额（¥）' },
        h('input', { className: 'ab-input', type: 'number', step: '0.01', placeholder: '输入官网余额', value: mmInput, onChange: e => setMmInput(e.target.value), style: { width: 130 } }),
        h(ui.Btn, { small: true, disabled: busy, onClick: () => calibrate('minimax', mmInput) }, '保存校准'),
        h('a', { href: mm.consoleUrl || 'https://platform.minimaxi.com/user-center/payment/balance', target: '_blank', rel: 'noreferrer', style: { marginLeft: 10 } }, '去官网看余额 ↗'))),

    h(ui.Card, {
      title: '低余额私聊提醒 & QQ 快捷指令',
      desc: '余额低于阈值时仅私聊提醒哥哥（每天最多 1 次，绝不发群聊）。手机私聊可随时发「/余额」或「/余额校准 硅基 25.5」。',
    },
      h(ui.Row, { label: '低余额私聊预警' },
        h(ui.Switch, { on: cfg.alertEnabled !== false, disabled: !editable, onChange: v => set('alertEnabled', v) })),
      h(ui.Row, { label: '预警阈值（元）', hint: '修改后点击底部“保存设置”生效' },
        h('input', {
          className: 'ab-input', type: 'number', min: 1, max: 500, step: 1, style: { width: 100 },
          value: cfg.alertThresholdCny ?? 10,
          onChange: e => set('alertThresholdCny', Math.max(1, Number(e.target.value) || 10)),
        }))));
};
