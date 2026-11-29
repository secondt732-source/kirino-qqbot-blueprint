const { useState, useEffect } = React;
return function Panel({ settings, draftSettings, setSettings, toast }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);

  const cfg = draftSettings || settings || {};
  const editable = typeof setSettings === 'function';
  const set = (k, v) => { if (editable) setSettings({ [k]: v }); };

  const load = async () => {
    try { setSt(await call('/state')); }
    catch (e) { toast('加载失败：' + e.message); }
  };
  useEffect(() => { load(); }, []);

  const act = async (path, body, msgOk) => {
    setBusy(true);
    try {
      const r = await call(path, body);
      if (r?.message) toast(r.message);
      else if (msgOk) toast(msgOk);
      await load();
    } catch (e) {
      toast('操作失败：' + e.message);
    } finally {
      setBusy(false);
    }
  };

  const copyJson = async () => {
    if (!st?.exportJson) return;
    try {
      await navigator.clipboard.writeText(st.exportJson);
      toast('已复制 0 隐私脱敏 JSON 到剪贴板');
    } catch {
      toast('复制失败，请手动选中下方文本复制');
    }
  };

  const consent = st?.consent || 'unset';
  const batch = st?.pendingBatch;
  const items = batch?.items || {};
  const pack = st?.packMeta || {};

  const renderCategory = (cat, title, renderRow) => {
    const list = Array.isArray(items[cat]) ? items[cat] : [];
    if (!list.length) return null;
    return h('div', { style: { marginTop: 10 } },
      h('b', null, `${title}（${list.length} 条）`),
      list.map((it, idx) => h('div', {
        key: idx,
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', marginTop: 4, background: 'rgba(127,127,127,0.08)', borderRadius: 6 },
      },
        h('span', { className: 'ab-note', style: { flex: 1, marginRight: 8 } }, renderRow(it)),
        h(ui.Btn, { small: true, disabled: busy, onClick: () => act('/remove-item', { category: cat, index: idx }, '已移除该条') }, '删掉'))));
  };

  return h('div', { className: 'ab-grid' },
    // Card 1: 首次邀请与每次询问授权
    h(ui.Card, {
      title: '🌸 桐乃灵魂共创计划（自愿 · 0 隐私）',
      desc: '是否愿意把本地脱敏蒸馏后的「防套路新样本 / 高还原语感 / OOC病例」共享回社区？即使同意，以后每次上传前也都会先询问你并由你逐条预览确认，绝不自动后台上传、绝不包含 QQ 号/群号/私聊正文。',
    },
      h(ui.Row, { label: '当前共创意愿' },
        h('b', null,
          consent === 'ask_each_time' ? '✅ 已同意（每次上传前先问我）'
            : consent === 'declined' ? '⏸️ 暂不参与上传（仅同步社区进化包）'
            : '❓ 尚未选择 — 请决定是否参与')),
      h('div', { className: 'ab-flex', style: { marginTop: 8, gap: 8 } },
        h(ui.Btn, {
          disabled: busy || consent === 'ask_each_time',
          onClick: () => act('/consent', { consent: 'ask_each_time' }),
        }, '同意共创（每次上传前先问我）'),
        h(ui.Btn, {
          disabled: busy || consent === 'declined',
          onClick: () => act('/consent', { consent: 'declined' }),
        }, '暂不上传'))),

    // Card 2: 本地脱敏蒸馏与逐条审核投稿（方案 A）
    h(ui.Card, {
      title: '本地脱敏蒸馏 & 逐条预览投稿（方案 A）',
      right: h(ui.Btn, { small: true, disabled: busy, onClick: () => act('/distill', {}, '本地脱敏蒸馏完成，请在下方逐条预览') }, busy ? '处理中…' : '✨ 立即本地蒸馏'),
      desc: '先在你的服务器本地提取并做严格 PII 清洗（剔除所有数字账号、链接、密钥与私聊），经你检查无误后再手动打开 GitHub 投稿页提交。',
    },
      !batch
        ? h('p', { className: 'ab-muted' }, '当前没有待审阅样本。点击右上角「立即本地蒸馏」可随时生成预览；开启共创后每周会自动整理一次并私聊询问你是否上传。')
        : h('div', null,
            h('p', { className: 'ab-note' }, `批次 ${batch.id} ｜ 纯数值统计：近 ${batch.telemetry?.sampledDays || 5} 天群聊回复 ${batch.telemetry?.groupBotReplies || 0} 条，均长 ${batch.telemetry?.avgReplyChars || 0} 字`),
            renderCategory('antiExploit', '防占便宜/谐音新套路', (x) => `[${x.pattern}] ${x.example}`),
            renderCategory('kirinoLines', '高保真桐乃语感范例', (x) => `[${x.tier}·${x.scene}] ${x.reply}`),
            renderCategory('oocCases', 'OOC / AI味病例', (x) => `[${x.category}] ${x.snippet}`),
            renderCategory('consultArcs', '原著风日常/人生咨询点子', (x) => String(x)),
            h('div', { className: 'ab-flex', style: { marginTop: 12, gap: 8, flexWrap: 'wrap' } },
              st?.exportUrl ? h('a', {
                href: st.exportUrl,
                target: '_blank',
                rel: 'noreferrer',
                onClick: () => act('/mark-exported', {}),
                style: { padding: '6px 12px', borderRadius: 6, background: '#e05d86', color: '#fff', textDecoration: 'none', fontWeight: 600 },
              }, '🚀 确认无隐私，一键打开 GitHub 投稿 ↗') : null,
              h(ui.Btn, { small: true, onClick: copyJson }, '📋 复制脱敏 JSON'),
              h(ui.Btn, { small: true, disabled: busy, onClick: () => act('/discard', {}) }, '丢弃本次不上传')))),

    // Card 3: 社区进化包自动同步（方案 C）
    h(ui.Card, {
      title: '社区进化包自动同步（方案 C）',
      right: h(ui.Btn, { small: true, disabled: busy, onClick: () => act('/sync-pack', {}, '已检查社区进化包更新') }, '↻ 立即检查更新'),
      desc: '无论是否参与上传，都可以免费同步 GitHub 主库审核发布的最新防套路提示、语感范例与人生咨询新剧本。',
    },
      h(ui.Row, { label: '自动每日同步' },
        h(ui.Switch, { on: cfg.autoSyncPack !== false, disabled: !editable, onChange: v => set('autoSyncPack', v) })),
      h(ui.Row, { label: '当前本地进化包' },
        h('span', { className: 'ab-note' },
          pack.version
            ? `v${pack.version}（${pack.updatedAt || '未知日期'}）｜人生咨询 +${pack.counts?.consultArcs || 0}、语感 +${pack.counts?.kirinoLines || 0}、防套路 +${pack.counts?.exploitPatterns || 0}`
            : (pack.lastError ? `同步异常：${pack.lastError}` : '尚未同步，点右上角立即拉取'))),
      pack.changelog ? h('p', { className: 'ab-muted', style: { marginTop: 6 } }, '更新说明：' + pack.changelog) : null));
};
