// Read-only monthly source activity for the public console.
"use strict";
function renderOverview() {
  const providers = state?.providers ?? [];
  const groups = usage?.byProvider && typeof usage.byProvider === "object" ? usage.byProvider : null;
  const rows = groups ? Object.entries(groups).flatMap(([id, value]) => {
    const calls = value?.calls;
    if (!Number.isSafeInteger(calls) || calls <= 0) return [];
    const matches = providers.filter(provider => provider.id === id);
    return [{ name: matches.length === 1 ? matches[0].name : "历史来源", calls, subscription: matches.length === 1 && Boolean(matches[0].plan) }];
  }).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)) : [];
  const total = rows.reduce((sum, row) => sum + row.calls, 0);
  const all = usage?.totals?.calls;
  const note = Number.isSafeInteger(all) && total <= all
    ? total + " 次可归到来源" + (all > total ? "，另有 " + (all - total) + " 次未归到来源" : "") + "。"
    : "来源归属不完整，以下只显示能够确认的记录。";
  const body = !groups ? '<div class="empty">用量记录暂不可用，不能据此判断各来源没有调用。</div>'
    : rows.length ? rows.slice(0, 6).map(row => '<div class="overview-source"><div class="grow"><b>' + esc(row.name) + '</b><div class="sub">本月已记录 ' + row.calls + ' 次调用' + (row.subscription ? "" : " · 暂无余额或额度接口") + '</div></div></div>').join("")
    : '<div class="empty">本月还没有可归到来源的调用记录。</div>';
  return '<section class="card overview-section"><div class="section-head"><h2>已记录调用</h2></div><p class="hint">' + esc(note) + '没有余额或额度接口的来源也保留调用记录；这不是供应商余额或完整账单。</p>' + body + (rows.length > 6 ? '<p class="hint">还有 ' + (rows.length - 6) + ' 个有记录的来源，请到用量页查看。</p>' : "") + '</section>';
}
