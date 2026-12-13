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
    ? "一共记下 " + all + " 次。其中 " + total + " 次能对上来源" + (all > total ? "，还有 " + (all - total) + " 次对不上来源" : "") + "。"
    : "有些调用对不上来源，下面只列出能确认的。";
  const body = !groups ? '<div class="empty">用量还没读到，不能据此说各个来源没有调用。</div>'
    : rows.length ? rows.slice(0, 6).map(row => '<div class="overview-source"><div class="grow"><b>' + esc(row.name) + '</b><div class="sub">本月 ' + row.calls + ' 次' + (row.subscription ? " · 订阅额度" : "") + '</div></div></div>').join("")
    : '<div class="empty">本月还没有能对上来源的调用。</div>';
  const start = providers.length ? "" : '<p class="hint">还没有来源。到「客户端」页，把说明粘进去，然后点「启动」。</p>';
  const ready = providers.length && groups && rows.length === 0 ? '<p class="hint">来源已经有了。到「客户端」页点「启动」。</p>' : "";
  return '<section class="card overview-section"><div class="section-head"><h2>已记录调用</h2></div>' + start + ready + '<p class="hint">' + esc(note) + '这是记下的调用，不是厂商账单。</p>' + body + (rows.length > 6 ? '<p class="hint">还有 ' + (rows.length - 6) + ' 个来源，到用量页看全部。</p>' : "") + '</section>';
}
