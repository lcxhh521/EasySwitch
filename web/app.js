// EasySwitch console. Plain JS, no build step; talks only to the local core.
// Console layout: agent rows, model picker, provider list, sessions, usage chart, and tasks.
"use strict";

const PANEL = new URLSearchParams(location.search).has("panel");
const BRIDGE = window.webkit?.messageHandlers?.easyswitch;
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const HARNESS = {
  codex: { name: "ChatGPT", icon: "openai", protocol: "Responses" },
  claude: { name: "Claude Code", icon: "claudecode-color", protocol: "Anthropic Messages" },
};
const ROUTE = { "responses-native": "原样转发", "anthropic-native": "原样转发", "chat-translate": "先翻译再发", pool: "按池里的顺序" };
const TOOL_NAMES = { "tool:web_search": "网页搜索", "tool:namespace:multi_agent_v1": "子 agent 工具" };

let state = null;
let page = PANEL ? "agents" : (location.hash.slice(1) || "agents");
let usageRange = "7d";
let chartMetric = "tokens"; // "tokens" | "cost"
let usage = null;
globalThis.__usageTest = {
  get usage() { return usage; },
  set usage(value) { usage = value; },
  get state() { return state; },
  set state(value) { state = value; },
};
let openProvider = null;
let addForm = null; // { preset } while the add panel is open
let chatgptInfo = null; // /api/chatgpt: installed, running, enhanced
let chatgptConfirm = null; // "enhance" | "native" while the restart notice is open
/** Which collapsible panels the user opened; the page redraws every few seconds and must not close them. */
const openDetails = new Set();
const keepOpen = id => (openDetails.has(id) ? "open" : "");

let taskList = null; // /api/tasks
const taskOpenIds = new Set(); // task ids whose output is expanded
let taskNote = "";
let agentList = null; // every agent we know of, from /api/agents
let ocxImport = null; // { candidates, chosen:Set } while the opencodex import panel is open
let localImport = null; // same shape; nothing is checked until the user says so
let presets = [];
let popover = null;

// ---------------------------------------------------------------- helpers

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error?.message ?? json.error ?? `HTTP ${res.status}`);
  return json;
}

let monoIcons = null; // Set of single-colour icon names, once icons/manifest.json is loaded

function icon(name, cls = "") {
  if (name.startsWith("letter:")) {
    const letter = name.slice(7);
    // Same letter, same colour; different letters land on different hues.
    const hue = [...letter].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 7);
    return `<span class="ic letter ${cls}" style="--h:${hue}">${esc(letter)}</span>`;
  }
  const src = `icons/${name}.svg`;
  // The manifest (scripts/icon-manifest.mjs) says by content which icons are single-colour.
  const mono = monoIcons ? monoIcons.has(name) : !name.endsWith("-color");
  return mono
    ? `<span class="ic mono ${cls}" style="--src:url(${src})"></span>`
    : `<img class="ic ${cls}" src="${src}" alt="">`;
}

/** Money in the user's chosen currency; USD is what prices are kept in, CNY uses their own rate. */
function money(usd, digits) {
  const d = state?.display ?? { currency: "USD", usdToCny: 7.2 };
  const cny = d.currency === "CNY";
  const v = usd * (cny ? d.usdToCny : 1);
  const sign = cny ? "¥" : "$";
  const places = digits ?? (v >= 100 ? 0 : v >= 1 ? 2 : v > 0 ? 3 : 2);
  return `${sign}${v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}

const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const compact = n => compactFmt.format(n ?? 0);
const thousands = n => (n ?? 0).toLocaleString("en-US");

function ago(at) {
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  if (s < 10) return "刚刚";
  if (s < 60) return `${Math.floor(s)} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

/** "约 3 小时后" for a time ahead of now. */
function inFuture(at) {
  const s = Math.max(0, (new Date(at).getTime() - Date.now()) / 1000);
  if (s < 90) return "1 分钟内";
  if (s < 3600) return `约 ${Math.round(s / 60)} 分钟后`;
  if (s < 86400) return `约 ${Math.round(s / 3600)} 小时后`;
  return `约 ${Math.round(s / 86400)} 天后`;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 2600);
}

/** Name and icon of any agent: the two built-in rows, or an entry of the wider catalog. */
function agentMeta(id) {
  return HARNESS[id] ?? agentList?.find(a => a.id === id) ?? { name: id, icon: `letter:${id[0]?.toUpperCase() ?? "?"}` };
}

const POOL_PROVIDER = { id: "pool", name: "模型池", icon: "letter:池", models: [] };
const providerById = id => (id === "pool" ? POOL_PROVIDER : state.providers.find(p => p.id === id));
const modelsOf = p => (p.models.length ? p.models : p.defaultModel ? [p.defaultModel] : []);
function soleModel() {
  const found = [];
  for (const p of state?.providers ?? []) {
    for (const model of modelsOf(p)) {
      found.push({ providerId: p.id, model });
      if (found.length > 1) return null;
    }
  }
  return found[0] ?? null;
}

function stayForPaste() {
  if ((state.providers ?? []).length) return false;
  const box = document.querySelector("#onboard textarea");
  if (!box) return false;
  box.focus();
  box.scrollIntoView?.({ block: "center" });
  return true;
}
async function openAddSource() {
  page = "providers";
  if (!addForm) addForm = { preset: null };
  ocxImport = null;
  localImport = null;
  if (!PANEL) { try { history.replaceState(null, "", "#providers"); } catch { /* the form still opens */ } }
  render();
  if (!presets.length) {
    presets = await call("GET", "/api/presets").catch(() => []);
    if (page === "providers" && addForm) render();
  }
}

function modelCount() {
  let count = 0;
  for (const provider of state?.providers ?? []) count += modelsOf(provider).length;
  return count;
}
const sessionsOf = h => (state.sessionDetails ?? []).filter(s => s.harness === h).map(s => ({ ...s, recordedCostText: Number.isFinite(s.recordedCostUsd) && s.recordedCostUsd > 0 ? `已记录估算 ${money(s.recordedCostUsd)}` : "已记录估算暂无" }));

function closePopover() {
  popover?.remove();
  popover = null;
}

function placePopover(el, anchor) {
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const left = Math.min(Math.max(12, r.right - w), window.innerWidth - w - 12);
  let top = r.bottom + 6;
  if (top + el.offsetHeight > window.innerHeight - 12) top = Math.max(12, r.top - el.offsetHeight - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

// ---------------------------------------------------------------- header

function renderHeader() {
  for (const b of document.querySelectorAll("#nav button")) b.classList.toggle("on", b.dataset.page === page);
  $("#ver").textContent = state ? `v${state.version}` : "";
  const files = state?.native.filter(f => f.exists) ?? [];
  const clean = files.every(f => !f.mentionsEasySwitch);
  const chip = $("#guard-chip");
  chip.className = `chip ${state ? (clean ? "ok" : "bad") : "bad"}`;
  chip.innerHTML = state
    ? `<span class="dot"></span>${clean ? "原生配置未被改动" : "原生配置出现了 EasySwitch 痕迹"}`
    : `<span class="dot"></span>连不上核心服务`;
}

function openGuard(anchor) {
  closePopover();
  const el = document.createElement("div");
  el.className = "popover guard";
  el.innerHTML = `
    <div class="search"><b>原生配置</b><span class="hint">EasySwitch 承诺不碰这些文件；这里是它们的实时指纹</span></div>
    <table class="tbl"><tr><th>客户端</th><th>文件</th><th>指纹</th><th>EasySwitch 痕迹</th></tr>
    ${state.native.map(f => `<tr><td>${esc(f.harness)}</td><td class="mono">${esc(f.path)}</td>
      <td class="mono">${f.exists ? esc(f.sha256.slice(0, 12)) : "不存在"}</td>
      <td>${f.mentionsEasySwitch ? '<span class="chip bad">有</span>' : '<span class="chip ok">无</span>'}</td></tr>`).join("")}
    </table>`;
  document.body.append(el);
  placePopover(el, anchor);
  popover = el;
}

// ---------------------------------------------------------------- agents

const ALL_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
let levelsEditor = null; // "providerId/model" whose levels are being edited

/**
 * An agent's own controls, in the agent's row: thinking level and the other models it runs next to the main one
 * (sub-agent, small tasks), each with a small label above. They do not depend on the main model, which can stay native.
 */
function agentControls(id) {
  const binding = state.bindings?.[id];
  const can0 = (agentList ?? []).find(a => a.id === id)?.can;
  if (!can0) return "";
  const prefs = state.prefs?.[id] ?? {};
  const modelKey = binding ? `${binding.providerId}/${binding.model}` : null;
  const modelHas = modelKey ? state.modelEfforts?.[modelKey] ?? [] : null;
  // With a model of ours the levels are the model's that the agent can say (or all of the model's, for an agent with none of its own); on a native model, the agent's own.
  const own = can0.efforts ?? [];
  const levels = modelKey ? (can0.anyEffort ? modelHas : own.filter(l => modelHas.includes(l))) : own;
  const tierCtl = t => {
    const name = prefs.tiers?.[t.id];
    const slash = name ? name.indexOf("/") : -1;
    const provider = name && providerById(name.slice(0, slash));
    const face = provider
      ? `${icon(provider.icon)}<span class="label">${esc(name.slice(slash + 1))}</span>`
      : `<span class="label">跟随主模型</span>`;
    return `<div class="ctl" title="${esc(t.hint)}"><small>${esc(t.label)}</small><button class="popbtn" data-pick="${esc(id)}@${esc(t.id)}">${face}<span class="caret">▾</span></button></div>`;
  };
  const effort = levels.length
    ? `<div class="ctl"><small>想得多深</small><select data-effort-select="${esc(id)}" title="只对这个 agent 生效">
        ${["", ...levels].map(l => `<option value="${esc(l)}" ${(prefs.effort ?? "") === l ? "selected" : ""}>${l ? `${EFFORT_LABEL[l] ?? l}（${esc(l)}）` : "默认"}</option>`).join("")}</select></div>`
    : modelKey
      // A model EasySwitch knows no levels for: the user can say which it has, so the control does not just disappear.
      ? `<div class="ctl"><small>想得多深</small><button class="btn secondary" data-levels-edit="${esc(modelKey)}" title="${esc(binding.model)} 没有已知的思考档位；告诉 EasySwitch 它有哪些">档位未知，设置</button></div>`
      : "";
  const tierList = can0.tiers ?? [];
  if (!tierList.length) return effort;
  const customCount = tierList.filter(t => prefs.tiers?.[t.id]).length;
  const open = keepOpen(`agent-more-${id}`) || customCount ? " open" : "";
  const summary = customCount ? `其他模型 · ${customCount} 个已单独设置` : "其他模型";
  return effort + `<details class="agent-more" data-keep="agent-more-${esc(id)}"${open}><summary>${summary}</summary>${tierList.map(tierCtl).join("")}</details>`;
}

/** The levels editor for the bound model, shown under the row it was opened from. */
function agentEditor(id) {
  const binding = state.bindings?.[id];
  const modelKey = binding ? `${binding.providerId}/${binding.model}` : null;
  if (!modelKey || levelsEditor !== modelKey) return "";
  const has = state.modelEfforts?.[modelKey] ?? [];
  return `<div class="row settings" style="padding-top:0;gap:10px;flex-wrap:wrap" data-levels-editor="${esc(modelKey)}">
      <span class="grow"></span><span class="hint">${esc(binding.model)} 有哪些档位：</span>
      ${ALL_LEVELS.map(l => `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" value="${l}" ${has.includes(l) ? "checked" : ""}>${esc(EFFORT_LABEL[l] ?? l)}</label>`).join("")}
      <button class="btn" data-levels-save="${esc(modelKey)}">保存</button><button class="btn secondary" data-levels-cancel>取消</button>
    </div>`;
}

function agentRow(harness) {
  const meta = agentMeta(harness);
  const binding = state.bindings?.[harness];
  const provider = binding && providerById(binding.providerId);
  const binary = harness === "codex" ? state.codexPath : state.claudePath;
  const sessions = sessionsOf(harness).length;
  const face = binding && provider
    ? `${icon(provider.icon)}<span class="label" title="${esc(provider.name)}">${esc(binding.model)}</span>`
    : `<span class="ic sm"></span><span class="label" title="不经过 EasySwitch">原来的</span>`;
  const sole = !binding && !(harness === "claude" && state.claudeLogin) ? soleModel() : null;
  const sub = !binary
    ? `没有找到 ${meta.name} 的命令`
    : harness === "claude" && state.claudeLogin ? "保留你的 Claude 登录，/model 里两类模型都在"
    : binding ? "这个窗口用右边的模型" : sole ? `只有 ${sole.model}，点右边就能启动` : (modelCount() ? "点「先选模型」" : "先接上一个来源，再启动");
  return `
    <div class="row agent" data-harness="${harness}">
      <div class="id">${icon(meta.icon, "lg")}
        <div class="grow">
          <div class="title">${meta.name}${sessions ? `<button class="chip accent" data-go="sessions">${sessions} 个开着</button>` : ""}</div>
          <div class="sub">${sub}</div>
        </div>
      </div>
      <div class="ctl"><small>主模型</small><button class="popbtn" data-pick="${harness}" title="这个窗口用哪个模型">${face}<span class="caret">▾</span></button></div>
      ${agentControls(harness)}
      <div class="acts"><button class="btn launch" data-launch="${harness}" title="${!binary ? "没有找到命令" : sole ? "先选上这个模型，再打开" : (binding || (harness === "claude" && state.claudeLogin)) ? "只在这次打开的窗口里用这里选的模型" : (modelCount() ? "点这里选出模型" : "先去添加一个来源")}" ${binary ? "" : "disabled"}>${!binary ? "启动" : sole ? `用 ${esc(sole.model)} 启动` : (binding || (harness === "claude" && state.claudeLogin)) ? "启动" : (modelCount() ? "先选模型" : "先接来源")}</button></div>
    </div>${agentEditor(harness)}`;
}

const SUPPORT_CHIP = {
  ready: `<span class="chip ok"><span class="dot"></span>已接入</span>`,
  planned: `<span class="chip accent">接入中</span>`,
  open: `<span class="chip">只能打开</span>`,
};

/** The ChatGPT desktop app: start it on the EasySwitch gateway, or plainly. A restart closes the running app, so it asks first. */
function chatgptCard() {
  const c = chatgptInfo;
  if (!c?.installed) return "";
  const chip = c.enhanced ? `<span class="chip ok"><span class="dot"></span>桌面端已用 EasySwitch 启动</span>`
    : c.running ? `<span class="chip">桌面端运行中 · 普通启动</span>` : `<span class="chip">桌面端未运行</span>`;
  const notice = chatgptConfirm ? `
    <div class="detail" style="display:block">
      <p class="hint">${chatgptConfirm === "enhance"
        ? `这会<b>关闭并重新打开 ChatGPT</b>${c.running ? "（正在运行的任务会中断，对话记录不受影响）" : ""}，重新打开时保留你原来的启动参数（比如代理）。这一次启动里，它的模型菜单会同时有 ChatGPT 自己的模型和你的外接模型；ChatGPT 自己模型的请求仍带着你的登录原样转发给 ChatGPT。${c.staticCatalog ? "<br>检测到 ~/.codex/config.toml 里有别的工具写的固定模型目录，这一次启动会改用 EasySwitch 生成的目录来盖住它（配置文件本身不动）。" : ""}`
        : `这会<b>关闭并重新打开 ChatGPT</b>，不再经过 EasySwitch，恢复成普通启动。`}</p>
      <div class="controls"><button class="btn" data-chatgpt-go="${chatgptConfirm}">确认，重启 ChatGPT</button><button class="btn secondary" data-chatgpt-cancel>取消</button></div>
    </div>` : "";
  return `
    <div class="row agent">
      <div class="id">${icon("openai", "lg")}
        <div class="grow"><div class="title">ChatGPT 桌面端</div><div class="sub">每次启动单独指向 EasySwitch，不改 ~/.codex；退回只要普通地重新打开</div></div>
      </div>
      <div class="acts">${chip}
      ${c.enhanced ? `<button class="btn secondary" data-chatgpt-ask="native">退回普通启动</button>` : `<button class="btn" data-chatgpt-ask="enhance">用 EasySwitch 启动</button>`}</div>
    </div>${notice}`;
}

/** The wider catalog under the two ready rows: what is installed here, then the rest. */
function genericAgentRow(a) {
  const can = a.installed && a.can && !a.where?.endsWith(".app") ? a.can : null;
  const binding = state.bindings?.[a.id];
  const provider = binding && providerById(binding.providerId);
  const face = binding && provider
    ? `${icon(provider.icon)}<span class="label" title="${esc(provider.name)}">${esc(binding.model)}</span>`
    : `<span class="label">选个模型</span>`;
  return `
  <div class="row agent">
    <div class="id">${icon(a.icon, "lg")}
      <div class="grow"><div class="title">${esc(a.name)} <span class="hint">${esc(a.vendor)}</span>${a.version ? ` <span class="hint">${esc(a.version)}</span>` : ""} ${can?.interactive ? `<span class="chip ok"><span class="dot"></span>可启动</span>` : SUPPORT_CHIP[a.support]}</div><div class="sub" title="${esc(a.note)}">${esc(a.note)}${can && !can.verified ? " · <b>启动方式按官方文档写的，还没在真实程序上实测</b>" : ""}</div></div>
    </div>
    ${can ? `<div class="ctl"><small>主模型</small><button class="popbtn" data-pick="${esc(a.id)}">${face}<span class="caret">▾</span></button></div>` : ""}
    ${can ? agentControls(a.id) : ""}
    <div class="acts">
      ${can?.interactive ? `<button class="btn" data-agent-launch="${esc(a.id)}">${binding ? "启动" : soleModel() ? `用 ${esc(soleModel().model)} 启动` : (modelCount() ? "先选模型" : "先接来源")}</button>` : ""}
      ${a.installed ? `<button class="btn secondary" data-agent-open="${esc(a.id)}">打开</button>` : `<span class="hint">未安装</span>`}
    </div>
  </div>${can ? agentEditor(a.id) : ""}`;
}

/** Every agent except the two with their own rows, split into installed and not. */
function otherAgents() {
  const rest = (agentList ?? []).filter(a => a.id !== "codex" && a.id !== "claude");
  // Those EasySwitch can start come first.
  const rank = a => (a.can?.interactive ? 0 : a.can ? 1 : 2);
  const by = (x, y) => rank(x) - rank(y);
  return { installed: rest.filter(a => a.installed).sort(by), missing: rest.filter(a => !a.installed).sort(by) };
}


const EFFORT_LABEL = { "": "默认", none: "不思考", minimal: "最少", low: "快", medium: "均衡", high: "深", xhigh: "更深", max: "最深", ultra: "极限" };
const taskForm = { agent: "", effort: "", task: "", model: "", cwd: "" };
const TASK_STATUS = { running: ["运行中", "ok"], done: ["完成", "ok"], failed: ["失败", "warn"], stopped: ["已停止", ""], timeout: ["超时", "warn"] };

function renderTasks() {
  const agents = (agentList ?? []).filter(a => a.installed && a.can?.headless && (!a.where?.endsWith(".app") || ["codex", "claude"].includes(a.id)));
  const models = (state.providers ?? []).flatMap(p => modelsOf(p).map(m => `${p.id}/${m}`));
  const list = taskList?.tasks ?? [];
  const nameOf = id => (agentList ?? []).find(a => a.id === id)?.name ?? id;
  const keep = (k, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const chosen = agents.find(a => a.id === (taskForm.agent || keep("es.taskAgent"))) ?? agents[0];
  const levels = chosen?.can?.efforts ?? [];
  const effort = levels.includes(taskForm.effort) ? taskForm.effort : "";
  const bound = state.bindings?.[chosen?.id];
  const autoModel = bound?.providerId && bound.model ? `${bound.providerId}/${bound.model}` : (models[0] ?? "");
  const using = taskForm.model || autoModel;
  const usingName = using.includes("/") ? using.slice(using.lastIndexOf("/") + 1) : using;
  const modelHint = usingName ? `这次用 ${usingName}` : "还没有模型。先到「客户端」页接上来源。";
  const form = agents.length ? `
    <form class="form card" data-task-form style="padding:16px 18px">
      <textarea name="task" rows="3" required style="font-size:15px" placeholder="想让谁做什么？比如：读一下 README，告诉我这个项目是做什么的">${esc(taskForm.task)}</textarea>
      <div class="controls" style="margin-top:10px;flex-wrap:wrap">
        ${agents.map(a => `<button type="button" class="btn ${a.id === chosen.id ? "" : "secondary"}" data-task-agent="${esc(a.id)}">${esc(a.name)}</button>`).join("")}
        <span class="grow"></span>
        <button class="btn" type="submit">派出去</button>
      </div>
      <p class="hint" id="task-model">${esc(modelHint)}</p>
      ${levels.length ? `<div class="controls" style="margin-top:8px;flex-wrap:wrap"><span class="hint">想得多深</span>
        ${["", ...levels].map(l => `<button type="button" class="btn ${l === effort ? "" : "secondary"}" data-task-effort="${esc(l)}" title="${l ? `${esc(chosen.name)} 的「${esc(l)}」档` : "不指定，用它自己的默认"}">${EFFORT_LABEL[l] ?? l}</button>`).join("")}</div>` : ""}
      <details data-keep="task-more" ${keepOpen("task-more")} style="margin-top:10px"><summary class="hint" style="cursor:pointer">更多选项（模型、工作目录）</summary>
        <div class="field"><label>用哪个模型</label><select name="model"><option value="">${usingName ? "用 " + usingName : "还没有模型"}</option>${models.map(m => `<option value="${esc(m)}" ${m === taskForm.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></div>
        <div class="field"><label>在哪个文件夹里干活（绝对路径；不填是一个空的临时文件夹）</label><input type="text" name="cwd" value="${esc(taskForm.cwd)}" placeholder="/Users/你/项目"></div>
      </details>
      ${taskNote ? `<p class="hint" style="color:var(--bad)">${esc(taskNote)}</p>` : ""}
    </form>` : `<div class="card empty">${agentList ? "还没有可以派任务的程序。到「客户端」页看装了哪个。" : "正在检测…"}</div>`;
  const row = t => {
    const [label, tone] = TASK_STATUS[t.status] ?? [t.status, ""];
    const open = taskOpenIds.has(t.id);
    return `
    <div class="row" style="cursor:pointer" data-task-toggle="${esc(t.id)}">
      <div class="grow"><div class="title">${esc(t.task.length > 80 ? t.task.slice(0, 80) + "…" : t.task)}</div>
        <div class="sub">${t.from === "console" ? "你" : esc(nameOf(t.from))} → ${esc(nameOf(t.agent))} · ${esc(t.model)} · ${new Date(t.at).toLocaleTimeString()}${t.ms ? ` · ${(t.ms / 1000).toFixed(1)} 秒` : ""}</div></div>
      <span class="chip ${tone}">${label}</span>
      ${t.status === "running" ? `<button class="btn secondary" data-task-stop="${esc(t.id)}">停止</button>` : ""}
    </div>
    ${open ? `<div style="padding:0 18px 14px">${t.status === "running" ? `<p class="hint">正在做，做完会出现在这里。</p>` : `<pre class="mono" style="white-space:pre-wrap;max-height:360px;overflow:auto;background:var(--pill);padding:10px;border-radius:9px">${esc(t.output || "(没有输出)")}</pre>`}</div>` : ""}`;
  };
  return `
    <div class="section-head"><h2>让它在后台做一件事</h2><span class="aside">选一个已安装的程序，写好要做什么，点「派出去」</span></div>
    ${form}
    <div class="section-head"><h2>任务</h2><span class="aside">${list.length ? `${list.length} 条${taskList.running ? `，${taskList.running} 条在运行` : ""}` : ""} ${list.some(t => t.status !== "running") ? `<button class="btn secondary" data-task-clear>清空已完成</button>` : ""}</span></div>
    <div class="card">${list.map(row).join("") || `<div class="empty">还没有任务。写在上面，点「派出去」。</div>`}</div>
    <p class="hint">它只能读文件和搜索，不会改文件。</p>`;
}

let profileNaming = false;

/** Profiles: every agent's settings saved under a name, to come back to in one click. */
function profileBar() {
  const list = state.profiles ?? [];
  return `
    <div class="card"><div class="row" style="gap:10px;flex-wrap:wrap">
      <div class="grow"><div class="title">方案</div><div class="sub">${list.length ? "把现在每个程序用的模型存下来，之后一键切回" : "设好模型之后，可以存成一个方案，以后一键切回"}</div></div>
      ${list.length ? `<select data-profile-pick>${list.map(p => `<option value="${esc(p.id)}" data-line="${esc(p.line ?? "")}">${esc(p.name)}（${p.agents} 个 agent）</option>`).join("")}</select>
        <button class="btn" data-profile-apply>切换到它</button><button class="btn secondary" data-profile-del>删除</button>` : ""}
      ${list.length ? `<p class="hint" id="profile-line">${esc(list[0]?.line || "切换后，这些 agent 会回到保存时的模型")} </p>` : ""}
      ${profileNaming
        ? `<form data-profile-form style="display:flex;gap:8px"><input type="text" name="name" placeholder="比如 省钱 / 专注" required autofocus><button class="btn" type="submit">保存</button><button class="btn secondary" type="button" data-profile-cancel>取消</button></form>`
        : `<button class="btn secondary" data-profile-new>把现在的设置存成方案</button>`}
    </div></div>`;
}

function renderAgents() {
  if (PANEL) {
    const rows = Object.keys(HARNESS).map(agentRow).join("");
    return `
      <div class="card">${rows}</div>
      <div class="panel-foot">
        <button data-bridge="openConsole">打开控制台</button>
        <span>
          ${BRIDGE ? `<button data-bridge="backToNative">全部回到原来的方式</button><button data-bridge="quit">退出</button>` : ""}
        </span>
      </div>`;
  }
  const others = otherAgents();
  const codexHere = Boolean(state.codexPath);
  const claudeHere = Boolean(state.claudePath);
  const inst = [
    ...(codexHere ? [agentRow("codex"), chatgptCard()] : []),
    ...(claudeHere ? [agentRow("claude")] : []),
    ...others.installed.map(genericAgentRow),
  ];
  const missing = [
    ...(codexHere ? [] : agentList?.filter(a => a.id === "codex").map(genericAgentRow) ?? []),
    ...(claudeHere ? [] : agentList?.filter(a => a.id === "claude").map(genericAgentRow) ?? []),
    ...others.missing.map(genericAgentRow),
  ];
  return `
    ${profileBar()}
    ${importNote ? `<div class="card" id="import-note"><div class="row"><div class="grow"><div class="title">来源已接上</div><div class="sub">${esc(importNote)}</div></div><button class="btn secondary" type="button" data-import-note-dismiss>知道了</button></div></div>` : ""}
    <div class="section-head"><h2>已安装</h2><span class="aside">${inst.length ? `${agentList ? agentList.filter(a => a.installed).length : inst.length} 个` : ""}</span></div>
    <div class="card">${inst.join("") || `<div class="empty">${agentList ? "这台 Mac 上还没检测到 agent" : "正在检测…"}</div>`}</div>
    <p class="hint">平时直接打开的都走原来的方式。点「启动」只在那个窗口里用这里选的模型，不改它们自己的配置。</p>
    ${state.providers.length ? "" : onboarding()}
    ${missing.length ? `<details class="extra" data-keep="agents-missing"${keepOpen("agents-missing") ? " open" : ""}>
      <summary class="section-head"><h2>还没安装的</h2><span class="aside">${missing.length} 个，点开再看</span></summary>
      <p class="hint">装好后会出现在上面。「只能打开」的只检测和打开，不写它的配置。</p>
      <div class="card">${missing.join("")}</div>
    </details>` : ""}`;
}

let autoConfirm = false; // the inline terms notice for auto pick is open

function accountRow(a) {
  const resting = a.resting;
  const state = !a.enabled ? `<span class="chip">已停用</span>`
    : resting ? `<span class="chip warn"><span class="dot"></span>限额中 · ${inFuture(a.restUntil)}恢复</span>`
    : `<span class="chip ok"><span class="dot"></span>可用</span>`;
  return `
    <div class="row" data-account="${esc(a.id)}">
      ${icon(HARNESS[a.harness].icon, "sm")}
      <div class="grow"><div class="title">${esc(a.label)}</div><div class="sub">${a.lastUsedAt ? `上次用：${ago(a.lastUsedAt)}` : "还没用过；第一次启动要在终端里登录一次"}</div></div>
      ${state}
      <button class="btn" data-acc-launch="${esc(a.id)}" data-h="${a.harness}">启动</button>
      <button class="btn secondary" data-acc-rest="${esc(a.id)}" data-on="${resting ? "0" : "1"}">${resting ? "恢复" : "撞限额了"}</button>
      <button class="btn secondary" data-acc-toggle="${esc(a.id)}" data-enabled="${a.enabled ? "0" : "1"}">${a.enabled ? "停用" : "启用"}</button>
      <button class="btn danger" data-acc-del="${esc(a.id)}">移除</button>
    </div>
    <details data-keep="acc-proxy-${esc(a.id)}"${keepOpen(`acc-proxy-${a.id}`) || a.proxy ? " open" : ""}>
      <summary class="hint" style="cursor:pointer;padding:0 18px 8px">${a.proxy ? "这个账号用单独的代理" : "单独的代理，一般不用填"}</summary>
      <form class="controls" data-acc-proxy="${esc(a.id)}" style="padding:0 18px 12px">
        <input type="text" name="proxy" value="${esc(a.proxy ?? "")}" placeholder="http://127.0.0.1:7890" style="flex:1">
        <button class="btn secondary" type="submit">保存代理</button>
      </form>
    </details>`;
}

function renderAccounts() {
  const accounts = state.accounts ?? [];
  const settings = state.accountSettings ?? { autoPick: false };
  const section = h => {
    const mine = accounts.filter(a => a.harness === h);
    return `
      <div class="section-head"><h2>${icon(HARNESS[h].icon, "sm")} ${HARNESS[h].name}</h2>
        <span class="aside">${mine.length} 个账号</span></div>
      <div class="card">
        ${mine.map(accountRow).join("") || `<div class="empty">还没有账号</div>`}
        <form class="form" data-add-account="${h}"><div class="controls">
          <input type="text" name="label" placeholder="给这个账号起个名字，例如：个人 Plus" style="flex:1">
          <button class="btn secondary" type="submit">＋ 添加 ${HARNESS[h].name} 账号</button>
          <button class="btn" type="button" data-acc-auto="${h}" ${settings.autoPick && mine.some(a => a.enabled) ? "" : "disabled"} title="${settings.autoPick ? "挑一个没撞限额、最久没用的" : "先开启自动选号"}">自动选号启动</button>
        </div></form>
      </div>`;
  };
  return `
    <div class="section-head"><h2>订阅账号</h2><span class="aside">同一个程序的多个登录，不改平时的配置</span></div>
    <div class="card"><div class="row">
      <div class="grow"><div class="title">自动选号</div>
        <div class="sub">${settings.autoPick ? "已开启：点「自动选号启动」时，自动挑一个没撞限额、最久没用的账号" : "未开启：每次自己选账号启动"}</div></div>
      <button class="btn secondary" data-acc-autopick="${settings.autoPick ? "off" : "ask"}">${settings.autoPick ? "关闭" : "开启…"}</button>
    </div>
    ${autoConfirm && !settings.autoPick ? `<div class="detail" style="display:block"><p class="hint">请注意：服务商的条款可能限制「为绕开用量限制而在多个账号之间切换」。自动选号只在<b>启动会话时</b>替你挑账号，不转发请求、不接触任何登录令牌，也不会在会话中途换号；是否符合你所用服务的条款，由你自己确认。</p>
      <div class="controls"><button class="btn" data-acc-autopick="on">我已了解，开启</button><button class="btn secondary" data-acc-autopick="cancel">取消</button></div></div>` : ""}
    </div>
    ${section("codex")}${section("claude")}
    <p class="hint">点「启动」会单独开一个终端。第一次要在里面登录一次，不会改 ~/.codex 和 ~/.claude。</p>
    <details class="extra"><summary class="hint" style="cursor:pointer">登录存在哪</summary>
      <p class="hint">每个账号有自己的登录目录，只对这一次启动生效。ChatGPT 用 CODEX_HOME，Claude Code 用 CLAUDE_CONFIG_DIR。可以给这个账号填一个不带账号密码的 http 代理。移除只删这里的记录，登录仍留在 EasySwitch 的数据目录里。</p>
    </details>`;
}

/** First-run onboarding: paste whatever the vendor handed you, everything else is automatic. */
function onboarding() {
  const saved = importFormOpen ? ($("#import-form textarea")?.value ?? "") : "";
  return `
    <div class="card" id="onboard">
      <div class="section-head"><h2>先接上一个来源</h2><span class="aside">把中转站给你的说明整段粘进来</span></div>
      <ol class="steps">
        <li>粘贴地址、Key，或整段使用说明</li>
        <li>点「一键接入」。认出来之后会测一遍，并给还没选模型的 ChatGPT 和 Claude Code 接上</li>
        <li>回到这一页，点「启动」</li>
      </ol>
      <form class="form" id="import-form">
        <textarea name="text" rows="4" placeholder="例如：\nexport ANTHROPIC_BASE_URL=https://api.xxx.com\nexport ANTHROPIC_AUTH_TOKEN=sk-xxxx\n或者直接粘贴教程网址、购买页说明……" style="width:100%;resize:vertical">${esc(saved)}</textarea>
        <div class="controls"><button class="btn" type="submit">一键接入</button>
          <button class="btn secondary" type="button" data-go="providers">从预设里选</button></div>
        <p class="msg${importError ? " bad" : ""}" id="import-msg">${esc(importError)}</p>
      </form>
    </div>`;
}

function openPicker(anchor, target) {
  closePopover();
  const [harness, tier] = target.split("@");
  const main = state.bindings?.[harness];
  const tierName = tier ? main?.tiers?.[tier] : undefined;
  const binding = tier ? (tierName ? { providerId: tierName.slice(0, tierName.indexOf("/")), model: tierName.slice(tierName.indexOf("/") + 1) } : undefined) : main;
  const el = document.createElement("div");
  el.className = "popover";
  el.innerHTML = `
    <div class="search"><span>🔍</span><input placeholder="搜索模型或来源；点☆留在常用" autocomplete="off"></div>
    <div class="body"><div class="rail"></div><div class="list"></div></div>`;
  document.body.append(el);
  popover = el;
  let filter = "";
  let only = null;
  let kb = 0;
  const rail = el.querySelector(".rail");
  rail.innerHTML = `<button data-only="" class="on" title="全部">▦</button>` +
    state.providers.map(p => `<button data-only="${esc(p.id)}" title="${esc(p.name)}">${icon(p.icon)}</button>`).join("");

  const shortlist = () => state.prefs?.[harness]?.shortlist ?? [];
  const options = () => {
    const q = filter.trim().toLowerCase();
    const starred = shortlist();
    const narrowed = starred.length > 0 && !q && !only;
    const out = [];
    if (!only && (!q || "原来的 native 原生".includes(q))) out.push({ native: true });
    for (const p of state.providers) {
      if (only && p.id !== only) continue;
      const route = harness === "codex" ? p.route : harness === "claude" ? p.messagesRoute ?? "chat-translate" : "chat-translate";
      for (const m of modelsOf(p)) {
        if (q && !m.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q)) continue;
        out.push({ provider: p, model: m, route });
      }
    }
    // Pools are models too: they sit at the end of the list.
    if (!only) for (const pool of state.pools ?? []) {
      if (q && !pool.name.toLowerCase().includes(q) && !"模型池 pool".includes(q)) continue;
      out.push({ provider: POOL_PROVIDER, model: pool.id, route: "pool" });
    }
    if (!narrowed) return out;
    return out.filter(item => item.native || starred.includes(item.provider.id + "/" + item.model));
  };

  const draw = () => {
    const opts = options();
    kb = Math.min(kb, Math.max(0, opts.length - 1));
    let lastGroup = null;
    const showAll = shortlist().length > 0 && !filter.trim() && !only;
    el.querySelector(".list").innerHTML = (showAll ? `<div class="hint">只显示常用。搜索，或点左边的图标，能看到全部。</div>` : "") + opts.map((o, i) => {
      if (o.native) {
        const on = !binding;
        return `<button class="opt native ${i === kb ? "kb" : ""}" data-i="${i}">${icon(agentMeta(harness).icon)}
          <span class="name">${tier ? "跟随主模型" : "原来的"}</span><span class="meta">${tier ? "不单独指定，和主模型一样" : `${agentMeta(harness).name} 自带的，不经过 EasySwitch`}</span><span class="tick">${on ? "✓" : ""}</span></button>`;
      }
      const head = o.provider.id !== lastGroup ? `<div class="group">${esc(o.provider.name)}</div>` : "";
      lastGroup = o.provider.id;
      const on = binding && binding.providerId === o.provider.id && binding.model === o.model;
      const key = o.provider.id + "/" + o.model;
      const star = shortlist().includes(key);
      return `${head}<button class="opt ${i === kb ? "kb" : ""}" data-i="${i}">${icon(o.provider.icon)}
        <span class="name">${esc(o.model)}</span><span class="star" data-star="${esc(key)}" title="${star ? "移出常用" : "留在常用"}">${star ? "★" : "☆"}</span><span class="tick">${on ? "✓" : ""}</span></button>`;
    }).join("") || `<div class="empty">没有匹配的模型</div>`;
    el.querySelector(".opt.kb")?.scrollIntoView({ block: "nearest" });
    return opts;
  };

  const choose = async o => {
    closePopover();
    try {
      if (tier) {
        if (o.native) await call("DELETE", `/api/bindings/${harness}/tiers/${tier}`);
        else await call("PUT", `/api/bindings/${harness}/tiers/${tier}`, { providerId: o.provider.id, model: o.model });
        toast(o.native ? "已改为跟随主模型" : `已设为 ${o.model}，下次启动生效`);
      } else if (o.native) {
        await call("DELETE", `/api/bindings/${harness}`);
        toast(`${agentMeta(harness).name}：已改回原来的方式`);
      } else {
        await call("PUT", `/api/bindings/${harness}`, { providerId: o.provider.id, model: o.model });
        toast(`${agentMeta(harness).name} 这次打开会用 ${o.model}`);
      }
    } catch (error) {
      toast(error.message);
    }
    await refresh(true);
  };

  let opts = draw();
  placePopover(el, anchor);
  const input = el.querySelector("input");
  input.focus();
  input.addEventListener("input", () => { filter = input.value; kb = 0; opts = draw(); });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { kb = Math.min(kb + 1, opts.length - 1); opts = draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { kb = Math.max(kb - 1, 0); opts = draw(); e.preventDefault(); }
    else if (e.key === "Enter" && opts[kb]) choose(opts[kb]);
    else if (e.key === "Escape") closePopover();
  });
  rail.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    only = b.dataset.only || null;
    for (const x of rail.children) x.classList.toggle("on", x === b);
    kb = 0;
    opts = draw();
  });
  el.querySelector(".list").addEventListener("click", async e => {
    const star = e.target.closest("[data-star]");
    if (star) {
      e.preventDefault();
      e.stopPropagation();
      const model = star.dataset.star;
      const on = !shortlist().includes(model);
      try {
        state.prefs ??= {};
        state.prefs[harness] = await call("PUT", `/api/agents/${harness}/shortlist`, { model, on });
        opts = draw();
      } catch (error) { toast(error.message); }
      return;
    }
    const b = e.target.closest(".opt");
    if (b) choose(opts[Number(b.dataset.i)]);
  });
}

// ---------------------------------------------------------------- providers

/** How the user pays this provider, and what a model costs: from the table, or the user's own number. */
function billingBlock(p) {
  const s = p.priceSample;
  const sub = p.billing === "subscription";
  const r = s?.rates;
  const own = p.prices?.[s?.model ?? ""];
  const priceText = !s ? "" : r
    ? `${esc(s.model)}：输入 $${r.input} · 输出 $${r.output} · 缓存读 $${r.cacheRead}（每百万 token，${s.source === "user" ? "你填的" : "价格表"}）`
    : `${esc(s.model)}：还没有价格，用量页会显示「—」；可以在下面填`;
  return `
    <div class="section-head"><h3>计费</h3><span class="aside">估算用，不是账单</span></div>
    <div class="controls"><label class="hint">计费方式</label>
      <select class="billing-select"><option value="usage" ${sub ? "" : "selected"}>按量（按 token 估算花费）</option><option value="subscription" ${sub ? "selected" : ""}>包月套餐（不估算单次花费）</option></select></div>
    ${sub ? "" : `<div class="hint">${priceText}</div>
    ${s ? `<form class="controls" data-price-form="${esc(s.model)}">
      <span class="hint">自己填 $/百万 token：</span>
      <input type="number" step="any" min="0" name="input" placeholder="输入" value="${own?.input ?? ""}" style="width:90px">
      <input type="number" step="any" min="0" name="output" placeholder="输出" value="${own?.output ?? ""}" style="width:90px">
      <input type="number" step="any" min="0" name="cacheRead" placeholder="缓存读" value="${own?.cacheRead ?? ""}" style="width:90px">
      <button class="btn secondary" type="submit">保存</button>${own ? `<button class="btn secondary" type="button" data-price-clear="${esc(s.model)}">清除</button>` : ""}
    </form>` : ""}`}
    <form class="controls" data-models-dev="${esc(p.id)}"><span class="hint">models.dev</span><input name="dev" placeholder="${esc(p.id)}" style="width:140px"><button class="btn secondary" type="submit">补全窗口和价格</button></form>`;
}

/** The key pool of one provider: each row is a key (an account); the first enabled one answers next. */
function keyList(p) {
  const keys = p.keys ?? [];
  const rows = keys.map(k => {
    const resting = k.restUntil && new Date(k.restUntil).getTime() > Date.now();
    return `<tr><td>${esc(k.label)}</td>
      <td>${resting ? `<span class="chip warn" title="${esc(k.lastError?.reason ?? "")}"><span class="dot"></span>${esc(k.lastError?.reason ?? "休息中")} · ${inFuture(k.restUntil)}恢复</span>` : k.lastError ? `<span class="chip bad">${esc(k.lastError.reason)}</span>` : `<span class="chip ok"><span class="dot"></span>正常</span>`}</td>
      <td class="num"><button class="btn secondary" data-key-patch="${esc(k.id)}" data-enabled="${k.enabled ? "0" : "1"}">${k.enabled ? "停用" : "启用"}</button>
        <button class="btn danger" data-key-del="${esc(k.id)}">删除</button></td></tr>`;
  }).join("");
  if (!rows) return "";
  return `<table class="tbl"><tr><th>名称</th><th>状态</th><th class="num"></th></tr>${rows}</table>`;
}

function providerRow(p) {
  const models = modelsOf(p);
  const used = p.usedBy.map(h => icon(agentMeta(h).icon, "sm")).join("");
  const open = openProvider === p.id;
  const checks = (p.probe?.checks ?? []).map(c => `
    <div class="check ${c.status}"><b>${esc(c.label)}</b>${esc(c.detail)}${c.latencyMs != null ? ` · ${c.latencyMs}ms` : ""}</div>`).join("");
  const options = models.map(m => `<option ${m === p.defaultModel ? "selected" : ""}>${esc(m)}</option>`).join("");
  const nextRoute = p.route === "chat-translate" ? "responses-native" : "chat-translate";
  const detail = open ? `
    <div class="detail" data-provider="${esc(p.id)}">
      <div class="controls">
        <span class="chip">ChatGPT：${ROUTE[p.route]}${p.routePinned ? "（手动）" : p.probe ? "（自动）" : ""}</span>
        <span class="chip">Claude Code：${ROUTE[p.messagesRoute ?? "chat-translate"]}</span>
        <button class="btn secondary" data-route="${nextRoute}">ChatGPT改为${ROUTE[nextRoute]}</button>
        ${p.routePinned ? `<button class="btn secondary" data-route="auto">恢复自动</button>` : ""}
      </div>
      <div class="controls">
        <label class="hint">用这个模型测</label>
        <select class="probe-model">${options || "<option value=''>（没有可选模型）</option>"}</select>
        <button class="btn" data-probe>测试能不能用</button>
        <span class="hint">${p.probe ? `上次测试：${ago(p.probe.at)}` : "还没测过"}</span>
      </div>
      ${checks ? `<div class="checks">${checks}</div>` : ""}
      <div class="hint">地址：<span class="mono">${esc(p.baseUrl)}</span>${p.anthropicBaseUrl ? ` · Anthropic 地址：<span class="mono">${esc(p.anthropicBaseUrl)}</span>` : ""}</div>
      ${plainHttp(p.baseUrl) ? `<button class="btn secondary" type="button" data-copy-add="${esc(p.id)}">复制添加链接</button>` : ""}
      ${keyList(p)}
      <details data-keep="provider-more-${esc(p.id)}"${keepOpen(`provider-more-${p.id}`) || p.proxy || p.billing === "subscription" || Object.keys(p.prices ?? {}).length ? " open" : ""}>
        <summary class="hint" style="cursor:pointer">${p.proxy ? "这个来源有单独的代理" : p.billing === "subscription" || Object.keys(p.prices ?? {}).length ? "价格已单独设置" : "价格、代理和再加一把 Key"}</summary>
        <form class="controls" data-proxy-form>
          <label class="hint">代理</label>
          <input type="text" name="proxy" value="${esc(p.proxy ?? "")}" placeholder="http://127.0.0.1:7890">
          <button class="btn secondary" type="submit">保存代理</button>
        </form>
        ${billingBlock(p)}
        <form class="form" data-add-key>
          <div class="field"><label>再加一把 Key 的备注</label><input type="text" name="label" placeholder="Key ${(p.keys ?? []).length + 1}"></div>
          <div class="field"><label>Key</label><input type="password" name="apiKey" autocomplete="off" required></div>
          <div class="field"><label>这把 Key 的代理（可选）</label><input type="text" name="proxy" placeholder="http://127.0.0.1:7890"></div>
          <div class="controls"><button class="btn secondary" type="submit">添加 Key</button></div>
        </form>
      </details>
      <div><button class="btn danger" data-remove>删除这个来源</button></div>
    </div>` : "";
  return `
    <div class="row clickable ${open ? "open" : ""}" data-toggle="${esc(p.id)}">
      ${icon(p.icon, "lg")}
      <div class="grow"><div class="title">${esc(p.name)}</div><div class="sub">${esc(hostOf(p.baseUrl))} · ${models.length} 个模型</div></div>
      ${used ? `<span title="正在使用的 agent">${used}</span>` : ""}
      <span class="chip ${p.hasKey ? "ok" : "warn"}"><span class="dot"></span>${p.hasKey ? "Key 在钥匙串" : "未设置 Key"}</span>
      <span class="chev">›</span>
    </div>${detail}`;
}

let presetQuery = "";

/** Presets grouped by category, filtered by the search box. */
function presetGroups() {
  const q = presetQuery.trim().toLowerCase();
  const preset = addForm?.preset;
  const button = x => `<button class="preset ${preset?.id === x.id ? "on" : ""}" data-preset="${esc(x.id)}" title="${esc(x.note ?? x.baseUrl)}">${icon(x.icon, "lg")}<span>${esc(x.name)}</span></button>`;
  if (!q) {
    const shown = presets.filter(x => x.id === "relay" || x.id === preset?.id);
    return `<div id="preset-groups">${shown.length ? `<div class="presets">${shown.map(button).join("")}</div>` : ""}<p class="hint">要官方来源或已知中转站，在上面输入名字，例如 DeepSeek、Kimi。</p></div>`;
  }
  const hit = x => `${x.name} ${x.id} ${x.note ?? ""} ${x.baseUrl}`.toLowerCase().includes(q);
  const order = [...new Set(presets.map(x => x.category ?? "其他"))];
  const html = order.map(cat => {
    const items = presets.filter(x => (x.category ?? "其他") === cat && hit(x));
    return items.length ? `
      <div class="hint" style="margin:10px 0 4px">${esc(cat)}</div>
      <div class="presets">${items.map(button).join("")}</div>` : "";
  }).join("");
  return `<div id="preset-groups">${html || `<div class="empty">没有匹配的预设；可以选「自定义中转站」手动填</div>`}</div>`;
}

function plainHttp(value) {
  const text = String(value ?? "").trim();
  if (!/^https?:\/\//i.test(text) || text.length > 300 || /\s/.test(text)) return "";
  return text;
}

/** A website can open `/?add=1&name=&base=&key=`. Nothing is saved until the user confirms. */
function applyAddLink() {
  if (PANEL) return;
  let params;
  try { params = new URLSearchParams(location.search); } catch { return; }
  if (params.get("add") !== "1") return;
  const name = String(params.get("name") ?? "").trim().slice(0, 80);
  const baseUrl = plainHttp(params.get("base") ?? params.get("url") ?? "");
  const anthropicBaseUrl = plainHttp(params.get("anthropic") ?? "");
  const draftKey = String(params.get("key") ?? "").trim().slice(0, 500);
  if (!name && !baseUrl && !anthropicBaseUrl && !draftKey) return;
  page = "providers";
  addForm = { preset: { id: "link", name, baseUrl, anthropicBaseUrl }, draftKey };
  try {
    const clean = new URLSearchParams(location.search);
    for (const key of ["add", "name", "base", "url", "anthropic", "key"]) clean.delete(key);
    const search = clean.toString();
    history.replaceState(null, "", `${location.pathname || "/"}${search ? `?${search}` : ""}#providers`);
  } catch { /* the form is already filled; the address bar is left unchanged when history is unavailable */ }
}

/** A link another computer can open. The key stays in the keychain and is not included. */
function addLinkFor(p) {
  const base = plainHttp(p?.baseUrl);
  const name = String(p?.name ?? "").trim().slice(0, 80);
  if (!base || !name) return "";
  const params = new URLSearchParams({ add: "1", name, base });
  const anthropic = plainHttp(p?.anthropicBaseUrl);
  if (anthropic) params.set("anthropic", anthropic);
  const origin = location.origin || "http://127.0.0.1";
  const path = location.pathname || "/";
  return `${origin}${path}?${params.toString()}#providers`;
}

function renderAddForm() {
  const preset = addForm.preset;
  return `
    <div class="field"><input type="search" id="preset-search" style="width:100%" placeholder="搜索 ${presets.length} 个预设：DeepSeek、Kimi、中转站、本地……" value="${esc(presetQuery)}" autocomplete="off"></div>
    ${presetGroups()}
    <form class="form" id="add-form">
      <div class="field"><label>名称</label><input type="text" name="name" required value="${esc(preset && preset.id !== "relay" ? preset.name : "")}" placeholder="例如：我的中转站"></div>
      ${(preset?.urlParams ?? []).map(x => `
      <div class="field"><label>${esc(x.label)}（填进地址里的 {${esc(x.key)}}）</label><input type="text" name="param:${esc(x.key)}" required autocomplete="off" placeholder="${esc(x.example ?? "")}"></div>`).join("")}
      <div class="field"><label>地址</label><input type="text" name="baseUrl" required value="${esc(preset?.baseUrl ?? "")}" placeholder="https://relay.example.com/v1"></div>
      <div class="field"><label>Key${preset?.keyUrl ? ` · <a href="${esc(preset.keyUrl)}" target="_blank" rel="noopener">去哪里拿 Key</a>` : ""}</label><input type="password" name="apiKey" value="${esc(addForm.draftKey ?? "")}" autocomplete="off"></div>
      <p class="hint">Key 只存在这台 Mac 的钥匙串里。</p>
      ${addForm.preset?.id === "link" ? `<p class="hint">这是从链接带进来的，点「添加并测试」后才会保存。</p>` : ""}
      <details data-keep="add-more"${keepOpen("add-more") || preset?.anthropicBaseUrl ? " open" : ""}>
        <summary class="hint" style="cursor:pointer">Anthropic 地址和代理，普通中转站不用填</summary>
        <div class="field"><label>Anthropic 地址（可选，给 Claude Code 原样转发用）</label><input type="text" name="anthropicBaseUrl" value="${esc(preset?.anthropicBaseUrl ?? "")}" placeholder="不填就用上面的地址"></div>
        <div class="field"><label>代理（可选，http://，不要写账号密码）</label><input type="text" name="proxy" placeholder="http://127.0.0.1:7890"></div>
      </details>
      <div class="controls"><button class="btn" type="submit">添加并测试</button><button class="btn secondary" type="button" data-cancel-add>取消</button></div>
      <p class="msg" id="add-msg"></p>
    </form>`;
}

function renderOcxImport() {
  const cands = ocxImport.candidates;
  const usable = cands.filter(c => !c.skipReason);
  return `
    <div class="detail" style="display:block">
      <div class="controls"><b>从 OpenCodex 配置导入</b><span class="hint">只读 ~/.opencodex/config.json。勾选后 Key 才进钥匙串，原文件不动</span></div>
      ${cands.length ? usable.map(c => `
        <label class="row" style="cursor:pointer">
          <input type="checkbox" data-ocx="${esc(c.sourceId)}" ${ocxImport.chosen.has(c.sourceId) ? "checked" : ""}>
          ${icon(c.icon ?? "newapi-color", "sm")}
          <div class="grow"><div class="title">${esc(c.name)}</div><div class="sub">${esc(c.baseUrl)} · ${c.keys} 把 Key · ${c.models.length} 个模型</div></div>
        </label>`).join("") : ""}
        ${cands.filter(c => c.skipReason).map(c => `<div class="hint">· ${esc(c.name)}：${esc(c.skipReason)}</div>`).join("")}
      <div class="controls"><button class="btn" data-ocx-go ${usable.length ? "" : "disabled"}>导入选中的来源</button>
        <button class="btn secondary" data-ocx-cancel>取消</button></div>
    </div>`;
}

function renderLocalImport() {
  const cands = localImport.candidates;
  const usable = cands.filter(c => !c.skipReason);
  return `
    <div class="detail" style="display:block">
      <div class="controls"><b>从本机已有配置导入</b><span class="hint">只读 Claude Code、Codex 和 CC Switch。默认不导入，勾选后 Key 才进钥匙串，原文件不动</span></div>
      ${cands.length ? usable.map(c => `
        <label class="row" style="cursor:pointer">
          <input type="checkbox" data-local="${esc(c.id)}" ${localImport.chosen.has(c.id) ? "checked" : ""}>
          ${icon(c.icon ?? "newapi-color", "sm")}
          <div class="grow"><div class="title">${esc(c.name)}</div><div class="sub">${esc(c.baseUrl)}</div></div>
        </label>`).join("") : `<div class="hint">没有找到可以导入的来源</div>`}
        ${cands.filter(c => c.skipReason).map(c => `<div class="hint">· ${esc(c.name || c.id)}：${esc(c.skipReason)}</div>`).join("")}
      <div class="controls"><button class="btn" data-local-go ${localImport.chosen.size ? "" : "disabled"}>导入选中的来源</button>
        <button class="btn secondary" data-local-cancel>取消</button></div>
    </div>`;
}

let planInfo = null; // /api/plan
let planConfirmOut = null; // account id whose sign-out is waiting for a second click

/** "Continue with ChatGPT": use the ChatGPT plan as a model source (OpenAI's sign-in for local open-source tools). */
function planCard() {
  const accounts = planInfo?.accounts ?? [];
  const si = planInfo?.signIn;
  const row = a => `
    <div class="row">
      ${icon(a.kind === "copilot" ? "github-copilot-color" : "openai", "lg")}
      <div class="grow"><div class="title">${esc(a.kind === "copilot" ? "GitHub Copilot · " : "")}${esc(a.label)}${a.email && a.email !== a.label ? ` <span class="hint">${esc(a.email)}</span>` : ""}</div>
        <div class="sub">${a.needsSignIn ? "登录失效了，需要重新登录" : !a.planUsage ? "已登录，但还没有允许使用订阅额度" : "已接入：它的模型出现在下面的来源里，所有 agent 都能选"}</div></div>
      ${a.needsSignIn || !a.planUsage ? `<span class="chip warn">${a.needsSignIn ? "需要重新登录" : "未授权额度"}</span>` : `<span class="chip ok"><span class="dot"></span>可用</span>`}
      <button class="btn secondary" data-plan-signin-again="${esc(a.id)}" data-plan-kind="${esc(a.kind ?? "open")}">${a.needsSignIn || !a.planUsage ? "重新登录" : "重新登录一次"}</button>
      ${a.planUsage && !a.needsSignIn ? `<button class="btn secondary" data-plan-models="${esc(a.id)}">刷新模型</button>` : ""}
      <button class="btn secondary" data-plan-signout="${esc(a.id)}">${planConfirmOut === a.id ? "再点一次退出登录" : "退出登录"}</button>
    </div>`;
  return `
    <div class="section-head"><h2>用你的订阅</h2><span class="aside">登录只在这台电脑上，令牌存在钥匙串里</span></div>
    <div class="card">
      ${accounts.map(row).join("")}
      ${si?.status === "waiting" ? `<div class="row"><div class="grow"><div class="title">${si.userCode ? `在浏览器打开的页面里输入这个码：<span class="mono" style="font-size:20px;letter-spacing:2px">${esc(si.userCode)}</span>` : "已在浏览器里打开登录页"}</div><div class="sub">登录并确认后会自动完成，不用回到这里点什么。没有自动打开的话，<a href="${esc(si.url)}" target="_blank" rel="noopener">点这里打开</a>。</div></div><button class="btn secondary" data-plan-cancel>取消</button></div>` : ""}
      ${si?.status === "error" ? `<div class="row"><div class="grow"><div class="title">没有登录成功</div><div class="sub">${esc(si.message ?? "")}</div></div></div>` : ""}
      ${si?.status === "done" && si.message ? `<div class="row"><div class="grow"><div class="sub">${esc(si.message)}</div></div></div>` : ""}
      <button class="add-row" data-plan-signin>${icon("openai", "sm")} 用 ChatGPT 订阅登录</button>
      <button class="add-row" data-plan-signin data-plan-mode="copilot">${icon("github-copilot-color", "sm")} 用 GitHub Copilot 订阅</button>
    </div>
    <p class="hint">额度和你的 ChatGPT 或 Copilot 订阅共用。Claude 的订阅不在这里用。</p>
    <details class="extra"><summary class="hint" style="cursor:pointer">这个登录方式要注意什么</summary>
      <p class="hint">ChatGPT 用的是 Codex 的登录身份，不是 OpenAI 给第三方工具的官方登记方式，以后可能调整。GitHub Copilot 用的是 VS Code 插件的登录身份，在官方客户端之外高频调用可能被限流。</p>
    </details>`;
}

let poolForm = null; // { id?, name, strategy, members: [] } while the pool form is open
let poolConfirmDel = null;

/** Model pools: one name for several places to get a model from; a failing member is skipped. */

function poolHint() {
  const pools = state.pools ?? [];
  if (pools.length) return pools.length + " 个。一个挂了就换下一个";
  const seen = new Map();
  for (const provider of state.providers ?? []) {
    for (const model of modelsOf(provider)) seen.set(model.toLowerCase(), (seen.get(model.toLowerCase()) ?? 0) + 1);
  }
  if ([...seen.values()].some(count => count >= 2)) return "有同名模型，打开可以合成";
  return "多个来源合成一个名字，一般不用打开";
}

function poolsCard() {
  const pools = state.pools ?? [];
  // The same model offered by several sources: a pool is the obvious thing to make of it.
  const seen = new Map();
  for (const p of state.providers) for (const m of modelsOf(p)) { const k = m.toLowerCase(); (seen.get(k) ?? seen.set(k, []).get(k)).push(`${p.id}/${m}`); }
  const taken = new Set(pools.map(p => p.name.toLowerCase()));
  const suggestions = [...seen.entries()].filter(([name, list]) => list.length >= 2 && !taken.has(name)).slice(0, 4);
  const nameOf = key => { const i = key.indexOf("/"); const p = providerById(key.slice(0, i)); return `${key.slice(i + 1)}${p ? `（${p.name}）` : ""}`; };
  const row = p => `
    <div class="row">
      <span class="ic lg" style="display:grid;place-items:center;background:var(--pill);border-radius:10px;width:34px;height:34px">▦</span>
      <div class="grow"><div class="title">${esc(p.name)} <span class="hint">pool/${esc(p.id)}</span> <span class="chip">${p.strategy === "rotate" ? "轮流用" : p.strategy === "fastest" ? "按速度" : p.strategy === "usage" ? "按用量" : p.strategy === "week" ? "按本周" : p.strategy === "pace" ? "按节奏" : p.strategy === "weight" ? "按权重" : "按顺序，前面的挂了再用后面的"}</span>${p.pin === "strict" ? `<span class="chip">会话固定</span>` : ""}</div>
        <div class="sub">${p.members.map(m => esc(nameOf(m))).join(" → ")}${p.intent?.rules?.length ? " · 按意图" : ""}${p.live.length < p.members.length ? " · <b>有来源已经不存在了</b>" : ""}</div></div>
      <button class="btn secondary" data-pool-edit="${esc(p.id)}">编辑</button>
      <button class="btn secondary" data-pool-del="${esc(p.id)}">${poolConfirmDel === p.id ? "再点一次删除" : "删除"}</button>
    </div>`;
  const options = state.providers.map(p => `
    <div class="field"><label>${esc(p.name)}</label>
      <div class="controls">${modelsOf(p).map(m => `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" name="members" value="${esc(`${p.id}/${m}`)}" ${poolForm?.members.includes(`${p.id}/${m}`) ? "checked" : ""}>${esc(m)}<input type="number" name="w:${esc(`${p.id}/${m}`)}" value="${poolForm?.weights?.[`${p.id}/${m}`] ?? 1}" min="1" max="100" step="1" style="width:4.2em" title="权重"><input type="number" name="p:${esc(`${p.id}/${m}`)}" value="${poolForm?.pace?.[`${p.id}/${m}`] ?? ""}" min="1" step="1" style="width:6.4em" title="本周 token 额度" placeholder="本周额度"></label>`).join("") || `<span class="hint">还没有模型</span>`}</div></div>`).join("");
  const poolOptions = (state.pools ?? []).filter(p => p.id !== poolForm?.id).map(p => `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" name="members" value="${esc(`pool/${p.id}`)}" ${poolForm?.members.includes(`pool/${p.id}`) ? "checked" : ""}>${esc(p.name)}</label>`).join("");
  const optionsWithPools = options + (poolOptions ? `<div class="field"><label>其他模型池</label><div class="controls">${poolOptions}</div></div>` : "");
  const form = poolForm ? `
    <form class="form" data-pool-form>
      <div class="field"><label>名字</label><input type="text" name="name" value="${esc(poolForm.name)}" required placeholder="比如 sonnet"></div>
      <div class="field"><label>怎么选</label><select name="strategy"><option value="order" ${poolForm.strategy === "order" ? "selected" : ""}>按顺序</option><option value="rotate" ${poolForm.strategy === "rotate" ? "selected" : ""}>轮流</option><option value="fastest" ${poolForm.strategy === "fastest" ? "selected" : ""}>按速度</option><option value="usage" ${poolForm.strategy === "usage" ? "selected" : ""}>按用量</option><option value="week" ${poolForm.strategy === "week" ? "selected" : ""}>按本周</option><option value="pace" ${poolForm.strategy === "pace" ? "selected" : ""}>按节奏</option><option value="weight" ${poolForm.strategy === "weight" ? "selected" : ""}>按权重</option></select><p class="hint">${({ order: "先用勾在前面的，它挂了再用后面的", rotate: "大家轮着来，分摊额度", fastest: "最近成功更快的先用", usage: "最近用得少的先用", week: "这周记下的用量少的先用。重启后从零开始", pace: "按你填的本周额度，剩下更多的先用。这是记下的用量，不是厂商额度", weight: "数字大的先用，不填按 1" })[poolForm.strategy] ?? ""}</p></div>
      <details data-keep="pool-more"${keepOpen("pool-more") || poolForm.pattern || poolForm.wild || poolForm.exclusive || poolForm.intentJudge || poolForm.intentRules || poolForm.pin === "strict" ? " open" : ""}>
        <summary class="hint" style="cursor:pointer">通配、独占和意图，一般不用填</summary>
        <div class="field"><label>模型名通配（可选，只能有一个 *）</label><input type="text" name="pattern" value="${esc(poolForm.pattern ?? "")}" placeholder="比如 claude-*"></div>
        <div class="field"><label>通配来源（可选，写成 来源id/*）</label><input type="text" name="wild" value="${esc(poolForm.wild ?? "")}" placeholder="比如 relay/*"></div>
        <div class="field"><label>独占模型（可选，这些名字只进这个池）</label><input type="text" name="exclusive" value="${esc(poolForm.exclusive ?? "")}" placeholder="比如 claude-opus claude-opus-*"></div>
        <div class="field"><label>意图判断模型（可选，写成 来源/模型）</label><input type="text" name="intentJudge" value="${esc(poolForm.intentJudge ?? "")}" placeholder="比如 relay/small"></div>
        <div class="field"><label>意图规则（可选，一行一条：描述 | 来源/模型）</label><textarea name="intentRules" rows="3" placeholder="写测试 | relay/strong">${esc(poolForm.intentRules ?? "")}</textarea></div>
      </details>
      <label class="hint"><input type="checkbox" name="pin" ${poolForm.pin === "strict" ? "checked" : ""}> 这个会话一旦成功，就固定这个来源，失败也不换</label>
      ${optionsWithPools}
      <div class="controls"><button class="btn" type="submit">保存</button><button class="btn secondary" type="button" data-pool-cancel>取消</button></div>
      ${poolForm.error ? `<p class="hint" style="color:var(--bad)">${esc(poolForm.error)}</p>` : ""}
    </form>` : "";
  return `
    <div class="card">
      ${pools.map(row).join("")}
      ${suggestions.map(([name, list]) => `<div class="row"><div class="grow"><div class="title">${esc(name)}</div><div class="sub">在 ${list.length} 个来源里都有：可以合成一个池</div></div><button class="btn secondary" data-pool-merge="${esc(name)}">合成一个池</button></div>`).join("")}
      ${form}
      ${poolForm ? "" : `<button class="add-row" data-pool-new>＋ 新建模型池</button>`}
    </div>`;
}

let shownClientToken = "";
function clientCard() {
  const items = state.clients ?? [];
  const rows = items.map(item => {
    const bits = [`今天 ${item.tokens ?? 0}${item.dailyTokens !== undefined ? "/" + item.dailyTokens : ""}`];
    if (item.weeklyTokens !== undefined) bits.push(`本周 ${item.weekTokens ?? 0}/${item.weeklyTokens}`);
    if (item.monthlyTokens !== undefined) bits.push(`本月 ${item.monthTokens ?? 0}/${item.monthlyTokens}`);
    return `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(bits.join(" · "))} token</div></div><button class="btn secondary" type="button" data-client-del="${esc(item.id)}">删除</button></div>`;
  }).join("");
  return `<div class="section-head"><h2>客户端额度</h2><span class="aside">带上这个令牌的请求计入该客户端。每周从周一开始，每月从 1 日开始。不带令牌的本机请求不变。令牌只在创建时显示一次</span></div>
    <div class="card" style="padding:16px 18px">
      <form class="form" data-client-form>
        <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
        <div class="field"><label>每天 token 上限，可空</label><input type="number" name="dailyTokens" min="0" step="1"></div>
        <div class="field"><label>每天花费上限（美元），可空</label><input type="number" name="dailyUsd" min="0" step="0.01"></div>
        <div class="field"><label>每周 token 上限，可空</label><input type="number" name="weeklyTokens" min="0" step="1"></div>
        <div class="field"><label>每周花费上限（美元），可空</label><input type="number" name="weeklyUsd" min="0" step="0.01"></div>
        <div class="field"><label>每月 token 上限，可空</label><input type="number" name="monthlyTokens" min="0" step="1"></div>
        <div class="field"><label>每月花费上限（美元），可空</label><input type="number" name="monthlyUsd" min="0" step="0.01"></div>
        <div class="controls"><button class="btn secondary" type="submit">创建客户端</button></div>
      </form>
      ${shownClientToken ? `<p class="hint">新令牌：<code>${esc(shownClientToken)}</code> <button class="btn secondary" type="button" data-client-hide>我已复制</button></p>` : ""}
      ${rows}
    </div>`;
}

function wakeCard() {
  const on = state.settings?.keepAwake === true;
  return `<div class="section-head"><h2>保持唤醒</h2><span class="aside">打开后，EasySwitch 运行期间用系统的 caffeinate 防止这台 Mac 因空闲休眠。关掉 EasySwitch 就停止。不改其他程序</span></div>
    <div class="card" style="padding:16px 18px"><div class="row"><div class="grow"><div class="title">${on ? "已开启" : "未开启"}</div><div class="sub">只在 macOS 上有效</div></div><button class="btn secondary" type="button" data-wake="${on ? "off" : "on"}">${on ? "关闭" : "开启"}</button></div></div>`;
}

function searchCard() {
  const on = state.settings?.webSearch === true;
  const saved = state.settings?.webSearchKeySet === true;
  return `<div class="section-head"><h2>网页搜索</h2><span class="aside">开启后，这次打开的窗口可以搜索公开网页，或读取一条公网链接。Key 只进钥匙串，搜索词和链接不写入设置或调用记录</span></div>
    <form class="card form" data-search-form style="padding:16px 18px">
      <div class="row"><div class="grow"><div class="title">${on ? "已开启" : "未开启"}</div><div class="sub">${saved ? "Key 已保存在钥匙串" : "还没有 Key"}</div></div><button class="btn secondary" type="button" data-search="${on ? "off" : "on"}">${on ? "关闭" : "开启"}</button></div>
      <div class="field"><label>Tavily API Key</label><input type="password" name="key" autocomplete="off" placeholder="${saved ? "已保存，留空则不改" : "tvly-…"}"></div>
      <div class="controls"><button class="btn secondary" type="submit">保存 Key</button>${saved ? `<button class="btn secondary" type="submit" data-clear-key="1">清除 Key</button>` : ""}</div>
    </form>`;
}

function imageCard() {
  const on = state.settings?.imageGen === true;
  const model = state.settings?.imageModel ?? "";
  return `<div class="section-head"><h2>生图</h2><span class="aside">开启后，这次打开的窗口可以用已经添加的来源生成一张 PNG。不另存 Key。提示词不写入设置或调用记录，图片放在 EasySwitch 自己的数据目录</span></div>
    <form class="card form" data-image-form style="padding:16px 18px">
      <div class="row"><div class="grow"><div class="title">${on ? "已开启" : "未开启"}</div><div class="sub">${model ? esc(model) : "还没有选择模型"}</div></div><button class="btn secondary" type="button" data-image="${on ? "off" : "on"}">${on ? "关闭" : "开启"}</button></div>
      <div class="field"><label>来源/模型</label><input type="text" name="model" value="${esc(model)}" placeholder="openai/gpt-image-1" autocomplete="off"></div>
      <div class="controls"><button class="btn secondary" type="submit">保存生图模型</button></div>
    </form>`;
}

function visionCard() {
  const model = state.settings?.visionModel ?? "";
  const lines = (state.settings?.blindModels ?? []).join("\n");
  return `<div class="section-head"><h2>看图说明</h2><span class="aside">只有写在下面的模型会先把图片说成文字。能看图的模型，以及没写在这里的，都保持原样</span></div>
    <form class="card form" data-vision-form style="padding:16px 18px">
      <div class="field"><label>能看图的来源/模型</label><input type="text" name="model" value="${esc(model)}" placeholder="relay/gpt-4o" autocomplete="off"></div>
      <div class="field"><label>哪些模型看不见图，一行一个</label><textarea name="blind" rows="3" placeholder="relay/deepseek-chat">${esc(lines)}</textarea></div>
      <div class="controls"><button class="btn secondary" type="submit">保存看图说明</button></div>
    </form>`;
}

function otlpCard() {
  const url = state.settings?.otlpUrl ?? "";
  return `<div class="section-head"><h2>用量导出</h2><span class="aside">每次调用结束后把模型、状态和 token 发到这个地址。不发送提示词、密钥和工具名</span></div>
    <form class="card form" data-otlp-form style="padding:16px 18px">
      <div class="field"><label>OTLP 地址，留空表示关闭</label><input type="text" name="url" value="${esc(url)}" placeholder="http://127.0.0.1:4318/v1/logs"></div>
      <div class="controls"><button class="btn secondary" type="submit">保存导出地址</button></div>
    </form>`;
}

let backupNote = "";
function backupCard() {
  return `<div class="section-head"><h2>备份</h2><span class="aside">加密下载当前设置。钥匙串里的 Key 不在备份里。恢复会覆盖这台电脑上的设置。</span></div>
    <form class="card form" data-backup-form style="padding:16px 18px">
      <div class="field"><label>口令（至少 8 个字符）</label><input type="password" name="passphrase" autocomplete="off" required minlength="8"></div>
      <div class="field"><label>恢复用的备份文件</label><input type="file" name="file" accept="application/json"></div>
      <div class="controls"><button class="btn secondary" type="submit">下载加密备份</button><button class="btn secondary" type="submit" data-preview="1">先看会改什么</button><button class="btn secondary" type="submit" data-restore="1">从所选文件恢复</button></div>
      ${backupNote ? `<p class="hint">${esc(backupNote)}</p>` : ""}
    </form>`;
}

function instructionCard() {
  const items = state.instructions ?? [];
  const select = (id, label) => {
    const current = state.prefs?.[id]?.instructionId ?? "";
    const marked = items.map(item => `<option value="${esc(item.id)}" ${item.id === current ? "selected" : ""}>${esc(item.name)}</option>`).join("");
    return `<label class="hint">${esc(label)} <select data-instruction="${esc(id)}"><option value="">不附加</option>${marked}</select></label>`;
  };
  const rows = items.map(item => `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(item.text.slice(0, 80))}</div></div><button class="btn secondary" type="button" data-instruction-del="${esc(item.id)}">删除</button></div>`).join("");
  return `<div class="section-head"><h2>指令</h2><span class="aside">只加在这个 agent 经过 EasySwitch 的请求前面，不改它原来的配置</span></div>
    <form class="card form" data-instruction-form style="padding:16px 18px">
      <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
      <div class="field"><label>正文</label><textarea name="text" rows="3" required></textarea></div>
      <div class="controls">${select("codex", "ChatGPT")}${select("claude", "Claude Code")}<button class="btn secondary" type="submit">保存一条指令</button></div>
      ${rows}
    </form>`;
}

function subagentCard() {
  const items = state.subagents ?? [];
  const checks = (id, label) => {
    if (!items.length) return "";
    const on = new Set(state.prefs?.[id]?.subagentIds ?? []);
    const boxes = items.map(item => `<label class="hint"><input type="checkbox" data-subagent="${esc(id)}" value="${esc(item.id)}" ${on.has(item.id) ? "checked" : ""}> ${esc(item.name)}</label>`).join(" ");
    return `<div class="hint">${esc(label)}：${boxes}</div>`;
  };
  const rows = items.map(item => `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(item.description)} · ${esc(item.text.slice(0, 80))}</div></div><button class="btn secondary" type="button" data-subagent-del="${esc(item.id)}">删除</button></div>`).join("");
  return `<div class="section-head"><h2>子代理</h2><span class="aside">只是加在发往外接来源的增强请求里的角色说明，不写入 agent 自己的目录</span></div>
    <div class="card" style="padding:16px 18px">
      <form class="form" data-subagent-form>
        <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
        <div class="field"><label>什么时候用</label><input type="text" name="description" required maxlength="200"></div>
        <div class="field"><label>角色说明</label><textarea name="text" rows="4" required></textarea></div>
        <div class="controls"><button class="btn secondary" type="submit">保存一个子代理</button></div>
      </form>
      ${checks("codex", "ChatGPT")}${checks("claude", "Claude Code")}
      ${rows}
    </div>`;
}

function hookCard() {
  const items = state.hooks ?? [];
  const checks = (id, label) => {
    if (!items.length) return "";
    const on = new Set(state.prefs?.[id]?.hookIds ?? []);
    const boxes = items.map(item => `<label class="hint"><input type="checkbox" data-hook="${esc(id)}" value="${esc(item.id)}" ${on.has(item.id) ? "checked" : ""}> ${esc(item.name)}</label>`).join(" ");
    return `<div class="hint">${esc(label)}：${boxes}</div>`;
  };
  const rows = items.map(item => `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(item.action === "block" ? "拦住" : "加说明")} · ${esc(item.match)}</div></div><button class="btn secondary" type="button" data-hook-del="${esc(item.id)}">删除</button></div>`).join("");
  return `<div class="section-head"><h2>钩子</h2><span class="aside">只看用户原文。命中后拦住，或在发往外接来源的请求前加说明。不写 agent 的配置，原生原样转发不经过这里</span></div>
    <div class="card" style="padding:16px 18px">
      <form class="form" data-hook-form>
        <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
        <div class="field"><label>用户原文包含</label><input type="text" name="match" required minlength="2" maxlength="80"></div>
        <div class="field"><label>怎么做</label><select name="action"><option value="note">加一句说明</option><option value="block">拦住，不发出</option></select></div>
        <div class="field"><label>说明</label><textarea name="note" rows="2"></textarea></div>
        <div class="controls"><button class="btn secondary" type="submit">保存一个钩子</button></div>
      </form>
      ${checks("codex", "ChatGPT")}${checks("claude", "Claude Code")}
      ${rows}
    </div>`;
}

function skillCard() {
  const items = state.skills ?? [];
  const checks = (id, label) => {
    if (!items.length) return "";
    const on = new Set(state.prefs?.[id]?.skillIds ?? []);
    const boxes = items.map(item => `<label class="hint"><input type="checkbox" data-skill="${esc(id)}" value="${esc(item.id)}" ${on.has(item.id) ? "checked" : ""}> ${esc(item.name)}</label>`).join(" ");
    return `<div class="hint">${esc(label)}：${boxes}</div>`;
  };
  const rows = items.map(item => `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(item.description)} · ${esc(item.text.slice(0, 80))}</div></div><button class="btn secondary" type="button" data-skill-del="${esc(item.id)}">删除</button></div>`).join("");
  return `<div class="section-head"><h2>技能</h2><span class="aside">只加在发往外接来源的增强请求里，原样转发的原生请求不动，也不写入 agent 自己的文件</span></div>
    <div class="card" style="padding:16px 18px">
      <form class="form" data-skill-form>
        <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
        <div class="field"><label>什么时候用</label><input type="text" name="description" required maxlength="200"></div>
        <div class="field"><label>正文</label><textarea name="text" rows="4" required></textarea></div>
        <div class="controls"><button class="btn secondary" type="submit">保存一个技能</button></div>
      </form>
      ${checks("codex", "ChatGPT")}${checks("claude", "Claude Code")}
      ${rows}
    </div>`;
}

function modelMapCard() {
  const lines = (state.settings?.modelMap ?? []).map(item => `${item.from} -> ${item.to}`).join("\n");
  return `<div class="section-head"><h2>模型映射</h2><span class="aside">左边是客户端请求的名字，右边是已经添加的来源模型或模型池。发出去的是右边，回复里仍是左边的名字</span></div>
    <form class="card form" data-model-map-form style="padding:16px 18px">
      <textarea name="maps" rows="4" placeholder="fast -> relay/gpt-4o-mini">${esc(lines)}</textarea>
      <div class="controls"><button class="btn secondary" type="submit">保存模型映射</button></div>
    </form>`;
}

function thinkCard() {
  const current = state.settings?.think ?? "keep";
  const option = (value, label) => `<option value="${value}" ${current === value ? "selected" : ""}>${label}</option>`;
  return `<div class="section-head"><h2>思考标签</h2><span class="aside">只处理 Chat 回复和经过协议转换的回复。原样转发的原生回复不动</span></div>
    <div class="card" style="padding:16px 18px"><label class="hint">回复里的思考 <select data-think>${option("keep", "保持原样")}${option("strip", "去掉思考标签")}${option("show", "把思考放进回复")}</select></label></div>`;
}

function mcpCard() {
  const items = state.mcpServers ?? [];
  const checks = (id, label) => {
    if (!items.length) return "";
    const on = new Set(state.prefs?.[id]?.mcpIds ?? []);
    const boxes = items.map(item => `<label class="hint"><input type="checkbox" data-mcp="${esc(id)}" value="${esc(item.id)}" ${on.has(item.id) ? "checked" : ""}> ${esc(item.name)}</label>`).join(" ");
    return `<div class="hint">${esc(label)}：${boxes}</div>`;
  };
  const rows = items.map(item => `<div class="row"><div class="grow"><div class="title">${esc(item.name)}</div><div class="sub">${esc(item.transport === "http" ? (item.url ?? "") : (item.command ?? ""))}</div></div><button class="btn secondary" type="button" data-mcp-del="${esc(item.id)}">删除</button></div>`).join("");
  return `<div class="section-head"><h2>MCP</h2><span class="aside">只加在这次 ChatGPT 或 Claude Code 增强启动的参数里，不写它们的配置文件。这里不保存请求头和环境变量</span></div>
    <div class="card" style="padding:16px 18px">
      <form class="form" data-mcp-form>
        <div class="field"><label>名称</label><input type="text" name="name" required maxlength="40"></div>
        <div class="field"><label>类型</label><select name="transport"><option value="http">HTTP</option><option value="stdio">本地命令</option></select></div>
        <div class="field"><label>HTTP 地址</label><input type="text" name="url" placeholder="http://127.0.0.1:9/mcp"></div>
        <div class="field"><label>命令</label><input type="text" name="command" placeholder="docs-mcp"></div>
        <div class="field"><label>参数</label><input type="text" name="args" placeholder="--stdio"></div>
        <div class="controls"><button class="btn secondary" type="submit">保存一个 MCP 服务器</button></div>
      </form>
      ${checks("codex", "ChatGPT")}${checks("claude", "Claude Code")}
      ${rows}
    </div>`;
}

function contextCard() {
  const lines = Object.entries(state.settings?.contextWindows ?? {}).map(([model, tokens]) => model + " " + tokens).join("\n");
  return `<div class="section-head"><h2>上下文窗口</h2><span class="aside">一行一个：来源/模型，空格，token 数。有输入 token 时，会话说明会显示大约用了百分之多少。留空表示清除</span></div>
    <form class="card form" data-context-form style="padding:16px 18px">
      <textarea name="windows" rows="4" placeholder="relay/coder 128000">${esc(lines)}</textarea>
      <div class="controls"><button class="btn secondary" type="submit">保存上下文窗口</button></div>
    </form>`;
}

function paramCard() {
  const lines = (state.settings?.paramRules ?? []).map(rule => rule.op === "delete" ? `delete ${rule.path}` : `set ${rule.path} ${rule.value}`).join("\n");
  return `<div class="section-head"><h2>参数改写</h2><span class="aside">发出到外接来源之前改请求正文。一行一条：delete 字段，或 set 字段 值。不能改鉴权字段。原样转发的原生请求不动</span></div>
    <form class="card form" data-param-form style="padding:16px 18px">
      <textarea name="rules" rows="4" placeholder="delete temperature\nset user marked">${esc(lines)}</textarea>
      <div class="controls"><button class="btn secondary" type="submit">保存参数规则</button></div>
    </form>`;
}

function maskCard() {
  const lines = (state.settings?.mask ?? []).map(rule => (rule.block ? "!" : rule.redact ? "*" : "") + rule.find).join("\n");
  return `<div class="section-head"><h2>脱敏</h2><span class="aside">请求离开发送前替换这些原文，成功的回复再还原。失败记录里仍是替换后的文本。行首加 ! 拦住不发出。行首加 * 换成 ***，回复里也不还原。</span></div>
    <form class="card form" data-mask-form style="padding:16px 18px">
      <textarea name="rules" rows="4" placeholder="每行一条，至少 4 个字符">${esc(lines)}</textarea>
      <div class="controls"><button class="btn secondary" type="submit">保存脱敏规则</button></div>
    </form>`;
}

function renderProviders() {
  return `
    ${planCard()}
    <div class="section-head"><h2>模型来源</h2><span class="aside">中转站、官方 API、本地模型都可以；加进来先自动测一遍</span></div>
    <div class="card">
      ${state.providers.map(providerRow).join("") || `<div class="empty">还没有模型来源</div>`}
      ${ocxImport ? renderOcxImport() : ""}
      ${localImport ? renderLocalImport() : ""}
      ${addForm ? renderAddForm() : `<button class="add-row" data-add>＋ 添加模型来源</button>
      <details class="extra" data-keep="provider-import"${keepOpen("provider-import") ? " open" : ""}>
        <summary class="hint" style="cursor:pointer">从已有配置导入</summary>
        <button class="add-row" data-local-open>从本机的 Claude、Codex、CC Switch 导入</button>
        <button class="add-row" data-ocx-open>从 OpenCodex 配置导入</button>
      </details>`}
    </div>
    ${state.providers.length ? `<details class="extra" data-keep="provider-pools"${keepOpen("provider-pools") || poolForm ? " open" : ""}>
      <summary class="section-head"><h2>模型池</h2><span class="aside">${poolHint()}</span></summary>
      ${poolsCard()}
    </details>` : ""}
    ${extraCards()}`;
}

/** What is already configured, so a closed section does not look empty. */
function extraSummary() {
  const settings = state.settings ?? {};
  const bits = [];
  if ((state.instructions ?? []).length) bits.push(`指令 ${state.instructions.length}`);
  if ((state.skills ?? []).length) bits.push(`技能 ${state.skills.length}`);
  if ((state.subagents ?? []).length) bits.push(`子代理 ${state.subagents.length}`);
  if ((state.hooks ?? []).length) bits.push(`钩子 ${state.hooks.length}`);
  if ((settings.modelMap ?? []).length) bits.push("模型映射");
  if (settings.think && settings.think !== "keep") bits.push("思考标签");
  if ((state.mcpServers ?? []).length) bits.push(`MCP ${state.mcpServers.length}`);
  if ((settings.paramRules ?? []).length) bits.push("参数改写");
  if (Object.keys(settings.contextWindows ?? {}).length) bits.push("上下文窗口");
  if ((settings.mask ?? []).length) bits.push("脱敏");
  if ((state.clients ?? []).length) bits.push(`客户端 ${state.clients.length}`);
  if (settings.otlpUrl) bits.push("用量导出");
  if (settings.webSearch) bits.push("网页搜索");
  if (settings.imageGen) bits.push("生图");
  if (settings.visionModel || (settings.blindModels ?? []).length) bits.push("看图说明");
  if (settings.keepAwake) bits.push("保持唤醒");
  return bits.length ? `已打开：${bits.join("、")}` : "指令、技能、映射、脱敏这些不常用的都在这里";
}

function sourceAddedNote(name, model, count) {
  if (model) return `已添加「${name}」。点这一页的「启动」。`;
  if (count) return `已添加「${name}」，读到 ${count} 个模型。选一个，再点「启动」。`;
  return `已添加「${name}」。到来源页确认地址和 Key。`;
}

function extraCards() {
  const open = keepOpen("provider-more") || shownClientToken || backupNote ? " open" : "";
  return `<details class="extra" data-keep="provider-more"${open}>
    <summary class="section-head"><h2>更多功能</h2><span class="aside">${esc(extraSummary())}</span></summary>
    ${instructionCard()}
    ${skillCard()}
    ${subagentCard()}
    ${hookCard()}
    ${modelMapCard()}
    ${thinkCard()}
    ${mcpCard()}
    ${paramCard()}
    ${contextCard()}
    ${maskCard()}
    ${clientCard()}
    ${otlpCard()}
    ${searchCard()}
    ${imageCard()}
    ${visionCard()}
    ${wakeCard()}
    ${backupCard()}
  </details>`;
}

async function submitAdd(form) {
  const data = Object.fromEntries(new FormData(form));
  // Placeholder values travel as their own object; the preset (not the page) decides the wire details.
  data.urlParams = Object.fromEntries(Object.entries(data).filter(([k]) => k.startsWith("param:")).map(([k, v]) => [k.slice(6), v]));
  for (const k of Object.keys(data)) if (k.startsWith("param:")) delete data[k];
  if (addForm.preset) data.presetId = addForm.preset.id;
  const msg = $("#add-msg");
  msg.className = "msg";
  msg.textContent = "正在添加并读取模型列表…";
  try {
    const p = await call("POST", "/api/providers", data);
    const want = addForm.preset?.defaultModel;
    const model = want && p.models.includes(want) ? want : p.models.length === 1 ? p.models[0] : null;
    const first = (state.providers ?? []).length === 0;
    const note = sourceAddedNote(p.name, model, p.models.length);
    addForm = null;
    openProvider = p.id;
    if (first) {
      importNote = note;
      if (!PANEL) {
        page = "agents";
        history.replaceState(null, "", "#agents");
      }
    } else {
      toast(model ? `已添加「${p.name}」` : `已添加「${p.name}」，读到 ${p.models.length} 个模型`);
    }
    if (model) {
      await call("POST", `/api/providers/${p.id}/probe`, { model });
    }
  } catch (error) {
    msg.className = "msg bad";
    msg.textContent = error.message;
    return;
  }
  await refresh(true);
}

// ---------------------------------------------------------------- sessions

function explain(e) {
  // Any agent can be in the log, not just the two with their own rows.
  const harness = HARNESS[e.harness ?? "codex"] ?? { ...agentMeta(e.harness), protocol: "Chat" };
  const provider = providerById(e.providerId ?? e.model.split("/")[0]);
  const pname = provider?.name ?? e.providerId ?? "未知来源";
  const model = e.model.split("/").slice(1).join("/") || e.model;
  const parts = [];
  if (e.pool) {
    const failed = e.status >= 400;
    const hasPlace = Number.isFinite(e.attempt) && Number.isFinite(e.attempts);
    const movedOn = failed && hasPlace && e.attempt < e.attempts;
    const exhausted = failed && hasPlace && e.attempt >= e.attempts;
    parts.push(movedOn
      ? `模型池「${e.pool}」的第 ${e.attempt} 个来源没答上，已经换下一个`
      : exhausted
        ? `模型池「${e.pool}」的来源都试过了，最后一个也没答上`
      : `模型池「${e.pool}」用的是第 ${e.attempt} 个来源${e.poolReason ? `，${e.poolReason}` : ""}`);
  }
  if (e.keyNote) parts.push(e.keyNote);
  parts.push(e.route === "chat-translate"
    ? `${harness.name} 用的协议这个来源不收，所以先翻译成 Chat 再发出`
    : "请求没有改写，直接发给这个来源");
  if (e.dropped?.length) parts.push(`没带上${e.dropped.map(d => TOOL_NAMES[d] ?? d.replace(/^tool:/, "")).join("、")}`);
  if (e.note) parts.push(e.note);
  if (e.inputTokens != null || e.outputTokens != null) {
    parts.push(`上下文 ${thousands(e.inputTokens)}，输出 ${thousands(e.outputTokens)}${e.cachedTokens ? `，缓存 ${thousands(e.cachedTokens)}` : ""}${e.contextPercent != null ? `，大约用了上下文的 ${e.contextPercent}%` : ""}`);
  }
  const ok = e.status < 400;
  return {
    title: `${harness.name} → ${esc(pname)}<span class="mono" style="margin-left:6px">${esc(model)}</span> ${ok ? "" : `<span class="chip bad">失败 ${e.status}</span>`}`,
    why: `${parts.map(part => String(part).replace(/[。．.]+$/u, "")).join("。")}。耗时 ${e.ms}ms。`,
  };
}

function renderSessions() {
  const now = Date.now();
  const recent = state.log.filter(e => now - new Date(e.at).getTime() < 120_000);
  const live = state.log.filter(e => now - new Date(e.at).getTime() < 30_000);
  const agentActive = h => sessionsOf(h).length > 0 || live.some(e => (e.harness ?? "codex") === h);
  // The two with their own rows, plus any other agent that has made a request lately.
  const flowAgents = [...new Set([...Object.keys(HARNESS), ...recent.map(e => e.harness).filter(h => h && h !== "chat")])];
  const providerIds = [...new Set([
    ...Object.values(state.bindings ?? {}).filter(Boolean).map(b => b.providerId),
    ...recent.map(e => e.providerId ?? e.model.split("/")[0]),
  ])].filter(id => providerById(id));
  const providerNode = id => {
    const p = providerById(id);
    const last = state.log.find(e => (e.providerId ?? e.model.split("/")[0]) === id);
    const isLive = live.some(e => (e.providerId ?? e.model.split("/")[0]) === id);
    const status = !last ? "还没有请求" : last.status >= 400 ? `失败 · ${ago(last.at)}` : `${ago(last.at)}回答过`;
    return `<div class="node ${isLive ? "active" : "idle"}" data-node="p:${esc(id)}">${icon(p.icon, "lg")}
      <div><div class="t">${esc(p.name)}</div><div class="s">${esc(status)}</div></div></div>`;
  };
  const running = state.sessionDetails ?? [];
  const contextRows = running.flatMap(session => session.recordedModels ?? []);
  const contextCalls = contextRows.reduce((sum, row) => sum + (row.calls ?? 0), 0);
  const contextErrors = contextRows.reduce((sum, row) => sum + (row.errors ?? 0), 0);
  const contextInput = contextRows.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0);
  const contextOutput = contextRows.reduce((sum, row) => sum + (row.outputTokens ?? 0), 0);
  const contextCached = contextRows.reduce((sum, row) => sum + (row.cachedTokens ?? 0), 0);
  const contextCost = contextRows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
  const contextSuccesses = Math.max(0, contextCalls - contextErrors);
  const contextSummary = contextRows.length
    ? `一共 ${contextCalls} 次，成功 ${contextSuccesses}，失败 ${contextErrors}${contextCost > 0 ? `，估算 ${money(contextCost)}` : ""}。上下文 ${compact(contextInput)}，输出 ${compact(contextOutput)}，缓存 ${compact(contextCached)}。`
    : "还没有记下这次会话的上下文。";
  return `
    <div class="section-head"><h2>会话</h2><span class="aside"><span class="chip ok"><span class="dot"></span>实时</span></span></div>
    <div class="card"><div class="flow" id="flow">
      <svg id="flow-lines"></svg>
      <div class="col">${flowAgents.map(h => `
        <div class="node ${agentActive(h) ? "active" : "idle"}" data-node="a:${esc(h)}">${icon(agentMeta(h).icon, "lg")}
          <div><div class="t">${esc(agentMeta(h).name)}</div><div class="s">${sessionsOf(h).length ? `${sessionsOf(h).length} 个开着 · ${sessionsOf(h)[0].recordedCostText}` : agentActive(h) ? "正在用 EasySwitch" : "原来的方式"}</div></div></div>`).join("")}
      </div>
      <div class="col"><div class="node hub" data-node="hub"><span class="logo">⇄</span><div class="t">EasySwitch</div><div class="s">只在这台电脑上</div></div></div>
      <div class="col">${providerIds.map(providerNode).join("") || `<div class="hint">还没有用到任何模型来源</div>`}</div>
    </div></div>

    <div class="section-head"><h2>现在开着的</h2></div>
    <p class="hint">${contextSummary}</p>
    <div class="section-head"><button class="btn secondary" data-session-context-export ${running.length ? "" : "disabled"}>导出会话上下文 CSV</button>
      <button class="btn secondary" data-session-call-export ${running.length ? "" : "disabled"}>导出调用明细 CSV</button></div>
    <div class="card">${running.length ? `<table class="tbl"><tr><th>客户端</th><th>模型</th><th>再开一次</th><th>启动于</th><th>进程</th><th></th></tr>
      ${running.map(s => `<tr><td>${icon(agentMeta(s.harness).icon, "sm")} ${esc(agentMeta(s.harness).name)}</td><td class="mono">${esc(s.model ?? "")}</td>
        <td class="mono">${s.resumeCommand ? esc(s.resumeCommand) : "—"}</td>
        <td>${s.startedAt ? ago(s.startedAt) : "—"}</td><td class="mono">${s.pid}</td>
        <td class="num">${s.resumeCommand ? `<button class="btn secondary" type="button" data-copy-command="${esc(s.resumeCommand)}">复制命令</button> ` : ""}<button class="btn secondary" data-stop="${s.pid}">结束</button></td></tr>
        ${(s.recordedModels ?? []).map(row => {
          const cached = row.cachedTokens ?? 0, input = row.inputTokens ?? 0;
          const output = row.outputTokens ?? 0;
          const errors = row.errors ?? 0;
          const successes = Math.max(0, (row.calls ?? 0) - errors);
          return `<tr><td></td><td colspan="5" class="hint">${esc(row.model)} · ${row.calls} 次 · 成功 ${successes} · 失败 ${errors} · 上下文 ${compact(input)} · 输出 ${compact(output)} · 缓存 ${compact(cached)}${row.costUsd > 0 ? ` · 估算 ${money(row.costUsd)}` : ""}</td></tr>`;
        }).join("")}`).join("")}</table>`
      : `<div class="empty">现在没有。平时直接打开的程序，仍走原来的方式。</div>`}</div>

    <div class="section-head"><h2>最近的请求</h2></div>
    <div class="card events">${state.log.length ? state.log.slice(0, 30).map(e => {
      const x = explain(e);
      return `<div class="event"><div class="when">${new Date(e.at).toLocaleTimeString()}</div><div class="what"><div>${x.title}</div><div class="why">${x.why}</div></div></div>`;
    }).join("") : `<div class="empty">${(state.providers ?? []).length ? "还没有请求。到「客户端」页点「启动」。" : "还没有请求。先接上一个来源。"}</div>`}</div>`;
}

function drawFlowLines() {
  const flow = $("#flow");
  const svg = $("#flow-lines");
  if (!flow || !svg) return;
  const box = flow.getBoundingClientRect();
  const at = (sel, side) => {
    const r = flow.querySelector(`[data-node="${sel}"]`)?.getBoundingClientRect();
    return r ? { x: (side === "right" ? r.right : r.left) - box.left, y: r.top + r.height / 2 - box.top } : null;
  };
  const curve = (a, b, live) => a && b
    ? `<path class="${live ? "live" : ""}" d="M${a.x},${a.y} C${(a.x + b.x) / 2},${a.y} ${(a.x + b.x) / 2},${b.y} ${b.x},${b.y}"/>` : "";
  const now = Date.now();
  const isLive = e => now - new Date(e.at).getTime() < 30_000;
  let paths = "";
  for (const h of [...new Set([...Object.keys(HARNESS), ...state.log.map(e => e.harness).filter(x => x && x !== "chat")])]) {
    const live = sessionsOf(h).length > 0 || state.log.some(e => (e.harness ?? "codex") === h && isLive(e));
    if (live || state.bindings?.[h]) paths += curve(at(`a:${h}`, "right"), at("hub", "left"), live);
  }
  for (const node of flow.querySelectorAll('[data-node^="p:"]')) {
    const id = node.dataset.node.slice(2);
    const live = state.log.some(e => (e.providerId ?? e.model.split("/")[0]) === id && isLive(e));
    paths += curve(at("hub", "right"), at(`p:${id}`, "left"), live);
  }
  svg.setAttribute("viewBox", `0 0 ${box.width} ${box.height}`);
  svg.innerHTML = paths;
}

// ---------------------------------------------------------------- usage

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v);
}

function barPath(x, y, w, h) {
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}


function chartTip(day) {
  const parts = [`${thousands((day.inputTokens ?? 0) + (day.outputTokens ?? 0))} token`, `${day.calls ?? 0} 次`];
  if (day.cachedTokens) parts.push(`缓存 ${thousands(day.cachedTokens)}`);
  if (day.errors) parts.push(`失败 ${day.errors}`);
  if (day.unmetered) parts.push(`${day.unmetered} 次没记下 token`);
  if (day.subscription) parts.push(`${day.subscription} 次在套餐里`);
  if (day.unpriced) parts.push(`${day.unpriced} 次没有价格`);
  return `<b>${day.day}</b><br>${parts.join("，")}${day.costUsd ? `<br>估算 ${money(day.costUsd)}` : ""}`;
}
globalThis.chartTip = chartTip;

function drawChart() {
  const host = $("#chart");
  if (!host || !usage) return;
  const days = usage.days;
  const cost = chartMetric === "cost";
  const values = days.map(d => cost ? d.costUsd : d.inputTokens + d.outputTokens);
  const fmt = v => cost ? money(v, v >= 1 ? 0 : 2) : compact(v);
  const W = host.clientWidth - 36, H = 200, left = 46, bottom = 22, top = 8;
  const plotW = W - left, plotH = H - bottom - top;
  const max = niceMax(Math.max(...values, 0));
  const slot = plotW / Math.max(days.length, 1);
  const bw = Math.min(24, slot * 0.62);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => max * f);
  const y = v => top + plotH - (v / max) * plotH;
  const labelEvery = Math.max(1, Math.ceil(days.length / 7));
  const svg = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${cost ? "每日估算花费柱状图" : "每日 token 用量柱状图"}">
      <g class="grid">${ticks.map(t => `<line x1="${left}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/>`).join("")}</g>
      <g class="axis">${ticks.map(t => `<text x="${left - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join("")}
        ${days.map((d, i) => i % labelEvery === 0 ? `<text x="${left + slot * i + slot / 2}" y="${H - 4}" text-anchor="middle">${d.day.slice(5).replace("-", "/")}</text>` : "").join("")}</g>
      ${values.map((v, i) => v > 0 ? `<path class="bar" d="${barPath(left + slot * i + (slot - bw) / 2, y(v), bw, top + plotH - y(v))}"/>` : "").join("")}
      ${days.map((d, i) => `<rect class="bar-hit" data-i="${i}" x="${left + slot * i}" y="${top}" width="${slot}" height="${plotH}"/>`).join("")}
    </svg>`;
  host.innerHTML = `${svg}${values.every(v => v === 0) ? `<div class="empty" style="position:absolute;inset:0;display:grid;place-items:center">${cost ? "这段时间没有可估价的用量" : "这段时间还没有用量"}</div>` : ""}`;
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  host.append(tip);
  host.querySelector("svg").addEventListener("mousemove", e => {
    const hit = e.target.closest(".bar-hit");
    if (!hit) { tip.hidden = true; return; }
    const d = days[Number(hit.dataset.i)];
    tip.innerHTML = chartTip(d);
    const hb = host.getBoundingClientRect();
    tip.style.left = `${e.clientX - hb.left}px`;
    tip.style.top = `${e.clientY - hb.top - 10}px`;
    tip.hidden = false;
  });
  host.querySelector("svg").addEventListener("mouseleave", () => { tip.hidden = true; });
}

/** One table cell of money: a subscription says so, an unpriced model says "—", never a false zero. */
function costCell(v, provider) {
  if (provider?.billing === "subscription" || (v.subscription && !v.costUsd)) return `<span class="hint">包月</span>`;
  if (!v.costUsd) return v.unpriced ? `<span class="hint" title="这个模型没有价格，可以在模型来源里自己填">—</span>` : "—";
  return `${money(v.costUsd)}${v.unpriced ? `<span class="hint" title="另有 ${v.unpriced} 次没有价格，没有计入"> +</span>` : ""}`;
}

function renderUsage() {
  if (!usage) return `<div class="card empty">正在读取用量…</div>`;
  const t = usage.totals;
  const hit = usage.cacheHitRate == null ? "—" : `${Math.round(usage.cacheHitRate * 100)}%`;
  const ranges = { today: "今天", "7d": "7 天", "30d": "30 天", all: "全部" };
  const providerRows = Object.entries(usage.byProvider).sort((a, b) => b[1].calls - a[1].calls).map(([id, v]) => {
    const p = providerById(id);
    const details = (usage.modelDays ?? []).filter(row => row.provider === id && row.calls > 0).sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
    const detailRows = details.map(row => `<tr><td></td><td colspan="7" class="hint">${esc(row.day)} · ${esc(row.model)} · ${thousands(row.calls)} 次 · 输入 ${compact(row.inputTokens)} · 输出 ${compact(row.outputTokens)} · 缓存 ${compact(row.cachedTokens ?? 0)}</td></tr>`).join("");
    return `<tr><td>${p ? icon(p.icon, "sm") : ""} ${esc(p?.name ?? id)}</td><td class="num">${thousands(v.calls)}</td><td class="num">${thousands(Math.max(0, v.calls - (v.errors ?? 0)))}</td><td class="num">${thousands(v.errors ?? 0)}</td>
      <td class="num">${compact(v.inputTokens)}</td><td class="num">${compact(v.outputTokens)}</td><td class="num">${compact(v.cachedTokens ?? 0)}</td>
      <td class="num">${costCell(v, p)}</td></tr>${detailRows}`;
  }).join("");
  const harnessRows = Object.entries(usage.byHarness).map(([h, v]) => `
    <tr><td>${icon(HARNESS[h]?.icon ?? "newapi-color", "sm")} ${HARNESS[h]?.name ?? esc(h)}</td><td class="num">${thousands(v.calls)}</td><td class="num">${thousands(Math.max(0, v.calls - (v.errors ?? 0)))}</td><td class="num">${thousands(v.errors ?? 0)}</td>
      <td class="num">${compact(v.inputTokens)}</td><td class="num">${compact(v.outputTokens)}</td><td class="num">${compact(v.cachedTokens ?? 0)}</td>
      <td class="num">${costCell(v)}</td></tr>`).join("");
  const costTile = t.subscription && !t.costUsd
    ? `<div class="tile"><div class="v">包月</div><div class="l">估算花费</div><div class="d">${t.subscription} 次调用在套餐内</div></div>`
    : `<div class="tile"><div class="v">${t.costUsd || !t.unpriced ? money(t.costUsd) : "—"}</div><div class="l">估算花费</div><div class="d">${[t.unpriced ? `${t.unpriced} 次没有价格` : "", t.subscription ? `${t.subscription} 次在套餐内` : ""].filter(Boolean).join(" · ") || "按各家公开的按量价格估算"}</div></div>`;
  const historyRows = usage.sessionModels ? historicalSessionRows(usage).map(row => `<tr><td class="mono">${esc(row.session)}</td><td class="mono">${esc(row.model)}</td><td class="num">${thousands(row.calls)}</td><td class="num">${compact(row.input)}</td><td class="num">${compact(row.output)}</td><td class="num">${compact(row.cached)}</td><td class="num">${row.errors}</td><td class="num">${row.cost > 0 ? money(row.cost) : "暂无"}</td><td class="mono">${row.command ? esc(row.command) : "—"}${row.command ? ` <button class="btn secondary" type="button" data-copy-command="${esc(row.command)}">复制</button>` : ""}</td></tr>`).join("") : "";
  const recentRows = (usage.recentCalls ?? []).map(call => {
    const client = call.harness ? agentMeta(call.harness).name : "—";
    const when = new Date(call.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const cost = call.pricing === "subscription" ? "套餐内" : call.pricing === "unpriced" ? "没有价格" : call.costUsd > 0 ? money(call.costUsd) : "暂无";
    return "<tr><td>" + esc(when) + "</td><td>" + esc(client) + "</td><td class=\"mono\">" + esc(call.model) + "</td><td class=\"num\">" + call.status + "</td><td class=\"num\">" + call.ms + "</td><td class=\"num\">" + (call.inputTokens ?? "—") + "</td><td class=\"num\">" + (call.outputTokens ?? "—") + "</td><td class=\"num\">" + (call.cachedTokens ?? "—") + "</td><td class=\"num\">" + esc(cost) + "</td></tr>";
  }).join("");
  const keyRows = usage.byKey ? keyUsageRows(usage, state?.providers).map(row => `<tr><td>${esc(row.source)}</td><td>${esc(row.label)}</td><td class="num">${thousands(row.calls)}</td><td class="num">${compact(row.input)}</td><td class="num">${compact(row.output)}</td><td class="num">${compact(row.cached)}</td><td class="num">${row.errors}</td></tr>`).join("") : "";
  return `
    <div class="section-head"><h2>用量</h2>
      <span style="display:flex;gap:10px;align-items:center">
        <nav class="seg" id="currency"><button data-currency="CNY" class="${state.display?.currency !== "USD" ? "on" : ""}">¥</button><button data-currency="USD" class="${state.display?.currency === "USD" ? "on" : ""}">$</button></nav>
        <nav class="seg" id="range">${Object.entries(ranges).map(([k, v]) => `<button data-range="${k}" class="${usageRange === k ? "on" : ""}">${v}</button>`).join("")}</nav></span>
    </div>
    <details class="extra" data-keep="usage-export"${keepOpen("usage-export") ? " open" : ""}>
      <summary class="section-head"><h2>导出</h2><span class="aside">来源、每日、客户端、合计、模型、Key、会话和调用</span></summary>
      <div class="controls">
      <button class="btn secondary" data-source-usage-export ${usage ? "" : "disabled"}>导出来源 CSV</button>
      <button class="btn secondary" data-daily-usage-export ${usage ? "" : "disabled"}>导出每日 CSV</button>
      <button class="btn secondary" data-client-usage-export ${usage ? "" : "disabled"}>导出客户端 CSV</button>
      <button class="btn secondary" data-total-usage-export ${usage ? "" : "disabled"}>导出合计 CSV</button>
      <button class="btn secondary" data-model-day-export ${usage ? "" : "disabled"}>导出模型明细 CSV</button>
      <button class="btn secondary" data-key-usage-export ${usage ? "" : "disabled"}>导出 Key CSV</button>
      <button class="btn secondary" data-session-usage-export ${usage ? "" : "disabled"}>导出历史会话 CSV</button>
      <button class="btn secondary" data-recorded-calls-export ${usage ? "" : "disabled"}>导出范围内调用 CSV</button>
      </div>
    </details>
    ${usage.spendAlert ? `<p class="hint">${usage.spendAlert.over ? "已达到" : "未达到"}今天的估算提醒线：已记录 ${money(usage.spendAlert.todayUsd)}，提醒线 ${money(usage.spendAlert.limit)}。这是 EasySwitch 记下的估算，不是厂商账单或剩余额度。</p>` : ""}
    <form class="controls" data-spend-alert style="margin:0 0 12px">
      <label class="hint">每天估算提醒（美元，留空关闭）</label>
      <input type="number" name="usd" min="0" step="0.01" value="${state.settings?.spendAlertUsd ?? ""}" style="width:140px">
      <button class="btn secondary" type="submit">保存提醒线</button>
    </form>
    <div class="card tiles">
      <div class="tile"><div class="v">${compact(t.inputTokens + t.outputTokens)}</div><div class="l">Token</div><div class="d">输入 ${compact(t.inputTokens)} · 输出 ${compact(t.outputTokens)}</div></div>
      <div class="tile"><div class="v">${compact(t.cachedTokens)}</div><div class="l">缓存读取</div><div class="d">命中率 ${hit}</div></div>
      <div class="tile"><div class="v">${thousands(t.calls)}</div><div class="l">调用次数</div><div class="d">${[t.calls ? `成功 ${Math.max(0, t.calls - (t.errors ?? 0))}` : "", t.unmetered ? `${t.unmetered} 次没记下 token` : "", t.calls && t.durationMs ? `平均 ${Math.round(t.durationMs / t.calls)} 毫秒` : "", t.translated ? `${t.translated} 次先翻译再发出` : ""].filter(Boolean).join("，") || "这个范围里还没有调用"}</div></div>
      ${costTile}
      <div class="tile"><div class="v">${thousands(t.errors)}</div><div class="l">失败</div><div class="d">${t.calls ? `占 ${Math.round((t.errors / t.calls) * 100)}%` : "—"}</div></div>
    </div>
    <div class="card"><div class="section-head" style="padding:12px 18px 0"><span class="hint">每日</span>
        <nav class="seg" id="metric"><button data-metric="tokens" class="${chartMetric === "tokens" ? "on" : ""}">Token</button><button data-metric="cost" class="${chartMetric === "cost" ? "on" : ""}">花费</button></nav></div>
      <div class="chart" id="chart"></div>
      <details data-keep="usage-days" ${keepOpen("usage-days")} style="padding:0 18px 12px"><summary class="hint">查看每日数据表</summary>
        <table class="tbl"><tr><th>日期</th><th class="num">调用</th><th class="num">失败</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">估算</th></tr>
        ${usage.days.map(d => `<tr><td>${d.day}</td><td class="num">${d.calls}</td><td class="num">${d.errors}</td><td class="num">${thousands(d.inputTokens)}</td><td class="num">${thousands(d.outputTokens)}</td><td class="num">${thousands(d.cachedTokens)}</td><td class="num">${d.costUsd ? money(d.costUsd) : "—"}</td></tr>`).join("")}</table>
      </details>
    </div>
    <div class="section-head"><h2>按模型来源</h2></div>
    <div class="card">${providerRows ? `<table class="tbl"><tr><th>来源</th><th class="num">调用</th><th class="num">成功</th><th class="num">失败</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">估算</th></tr>${providerRows}</table>` : `<div class="empty">还没有用量</div>`}</div>
    <div class="section-head"><h2>按客户端</h2></div>
    <div class="card">${harnessRows ? `<table class="tbl"><tr><th>客户端</th><th class="num">调用</th><th class="num">成功</th><th class="num">失败</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">估算</th></tr>${harnessRows}</table>` : `<div class="empty">还没有用量</div>`}</div>
    <div class="section-head"><h2>按 Key</h2></div>
    <div class="card">${keyRows ? `<table class="tbl"><tr><th>来源</th><th>Key</th><th class="num">调用</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">失败</th></tr>${keyRows}</table>` : `<div class="empty">还没有按 Key 分开的用量</div>`}</div>
    <div class="section-head"><h2>历史会话</h2></div>
    <div class="card">${historyRows ? `<table class="tbl"><tr><th>会话</th><th>模型</th><th class="num">调用</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">失败</th><th class="num">估算花费</th><th>再开一次</th></tr>${historyRows}</table>` : `<div class="empty">这个范围里还没有历史会话用量</div>`}</div>
    <div class="section-head"><h2>最近的调用</h2></div>
    <p class="hint">没有余额接口的来源也列出每一次调用。页面只显示最近 30 次，完整名单在「导出范围内调用 CSV」里。</p>
    <div class="card">${recentRows ? `<table class="tbl"><tr><th>时间</th><th>客户端</th><th>模型</th><th class="num">状态</th><th class="num">耗时</th><th class="num">输入</th><th class="num">输出</th><th class="num">缓存</th><th class="num">估算</th></tr>${recentRows}</table>` : `<div class="empty">这个范围里还没有调用</div>`}</div>`;
}

async function loadUsage() {
  try { usage = await call("GET", `/api/usage?range=${usageRange}`); } catch { usage = null; }
}


function keyUsageRows(summary, providers) {
  const groups = summary?.byKey;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("Invalid key usage");
  return Object.entries(groups).flatMap(([id, value]) => {
    const calls = value?.calls, input = value?.inputTokens, output = value?.outputTokens, cached = value?.cachedTokens, errors = value?.errors, unmetered = value?.unmetered, subscription = value?.subscription, unpriced = value?.unpriced, duration = value?.durationMs, translated = value?.translated, passthrough = value?.passthrough, retries = value?.retries, dropped = value?.dropped;
    if (!Number.isSafeInteger(calls) || calls < 0 || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(errors) || errors < 0 || !Number.isSafeInteger(unmetered) || unmetered < 0 || !Number.isSafeInteger(subscription) || subscription < 0 || !Number.isSafeInteger(unpriced) || unpriced < 0 || !Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(translated) || translated < 0 || !Number.isSafeInteger(passthrough) || passthrough < 0 || !Number.isSafeInteger(retries) || retries < 0 || !Number.isSafeInteger(dropped) || dropped < 0) throw new Error("Invalid key usage");
    if (!calls && !input && !output) return [];
    const split = String(id).indexOf("#");
    const providerId = split >= 0 ? String(id).slice(0, split) : "";
    const keyId = split >= 0 ? String(id).slice(split + 1) : "";
    const matches = (providers ?? []).filter(provider => provider?.id === providerId);
    const source = matches.length === 1 && typeof matches[0].name === "string" ? matches[0].name : "历史来源";
    const keys = matches.length === 1 && Array.isArray(matches[0].keys) ? matches[0].keys : [];
    const keyMatches = keys.filter(key => key?.id === keyId);
    const label = keyMatches.length === 1 && typeof keyMatches[0].label === "string" && keyMatches[0].label ? keyMatches[0].label : "历史 Key";
    return [{ source, label, calls, input, output, cached, errors, unmetered, subscription, unpriced, duration, translated, passthrough, retries, dropped }];
  }).sort((a, b) => b.calls - a.calls || a.source.localeCompare(b.source) || a.label.localeCompare(b.label));
}

function keyUsageCsv(summary, providers) {
  const rows = keyUsageRows(summary, providers).map(row => [row.source, row.label, row.calls, row.input, row.output, row.cached, row.errors, row.unmetered, row.subscription, row.unpriced, row.duration, row.translated, row.passthrough, row.retries, row.dropped]);
  return "\uFEFF" + [["来源", "Key", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.keyUsageCsv = keyUsageCsv;

function downloadKeyUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([keyUsageCsv(usage, state?.providers)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-key-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载 Key 用量 CSV。");
  } catch {
    toast("未能导出 Key 用量。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}



function recordedCallsCsv(calls, names) {
  if (!Array.isArray(calls)) throw new Error("Invalid recorded calls");
  const rows = calls.map(call => {
    if (typeof call?.at !== "string" || typeof call?.model !== "string" || !Number.isSafeInteger(call.status) || !Number.isFinite(call.ms) || call.ms < 0) throw new Error("Invalid recorded calls");
    for (const value of [call.inputTokens, call.outputTokens, call.cachedTokens, call.costUsd]) {
      if (value != null && (!Number.isFinite(value) || value < 0)) throw new Error("Invalid recorded calls");
    }
    const client = typeof names?.[call.harness]?.name === "string" ? names[call.harness].name : call.harness ? "历史客户端" : "";
    const route = call.route === "translate" ? "翻译" : "原样";
    const pricing = call.pricing === "subscription" ? "套餐内" : call.pricing === "unpriced" ? "没有价格" : call.pricing === "estimated" ? "已估算" : "";
    return [call.at, client, call.sessionId ?? "", call.model, call.status, call.ms, call.inputTokens ?? "", call.outputTokens ?? "", call.cachedTokens ?? "", call.costUsd ?? "", route, pricing, call.attempt ?? "", call.attempts ?? "", call.dropped ?? 0];
  });
  return "\uFEFF" + [["请求时间", "客户端", "会话", "模型", "状态", "耗时", "已记录输入 Token", "已记录输出 Token", "已记录缓存 Token", "已记录估算费用", "路由", "费用说明", "尝试序号", "尝试总数", "丢弃数量"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.recordedCallsCsv = recordedCallsCsv;

async function downloadRecordedCallsCsv() {
  if (!usage) return;
  let url, link;
  try {
    const data = await call("GET", `/api/usage/calls?range=${usageRange}`);
    url = URL.createObjectURL(new Blob([recordedCallsCsv(data.calls, { ...HARNESS, ...(agentList ? Object.fromEntries(agentList.map(agent => [agent.id, agent])) : {}) })], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-recorded-calls.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载范围内调用 CSV。");
  } catch {
    toast("未能导出范围内调用。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function historicalSessionRows(summary) {
  const groups = summary?.sessionModels;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("Invalid session usage");
  return Object.entries(groups).flatMap(([session, models]) => {
    if (!Array.isArray(models)) throw new Error("Invalid session usage");
    return models.flatMap(row => {
      const calls = row?.calls, cost = row?.costUsd ?? 0, input = row?.inputTokens, output = row?.outputTokens, cached = row?.cachedTokens, errors = row?.errors, unmetered = row?.unmetered;
      if (typeof row?.model !== "string" || !Number.isSafeInteger(calls) || calls < 0 || !Number.isFinite(cost) || cost < 0 || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(errors) || errors < 0 || !Number.isSafeInteger(unmetered) || unmetered < 0) throw new Error("Invalid session usage");
      if (!calls && !cost) return [];
      const command = typeof row.resumeCommand === "string" && /^es [a-z0-9-]+ -m \S+$/.test(row.resumeCommand) ? row.resumeCommand : "";
      return [{ session, model: row.model, calls, input, output, cached, errors, unmetered, cost, command }];
    });
  }).sort((a, b) => b.cost - a.cost || b.calls - a.calls || a.session.localeCompare(b.session) || a.model.localeCompare(b.model));
}

function historicalSessionCsv(summary) {
  const rows = historicalSessionRows(summary).map(row => [row.session, row.model, row.calls, row.input, row.output, row.cached, row.errors, row.unmetered, row.cost, row.command]);
  return "\uFEFF" + [["会话", "模型", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "已记录估算费用", "再开一次"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.historicalSessionCsv = historicalSessionCsv;

function downloadHistoricalSessionCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([historicalSessionCsv(usage)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-session-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载历史会话 CSV。");
  } catch {
    toast("未能导出历史会话。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function sourceUsageCsv(summary, providers) {
  const groups = summary?.byProvider;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("Invalid source usage");
  const rows = Object.entries(groups).flatMap(([id, value]) => {
    const calls = value?.calls, input = value?.inputTokens, output = value?.outputTokens, cached = value?.cachedTokens, errors = value?.errors, unmetered = value?.unmetered, subscription = value?.subscription, unpriced = value?.unpriced, duration = value?.durationMs, translated = value?.translated, passthrough = value?.passthrough, retries = value?.retries, dropped = value?.dropped;
    if (!Number.isSafeInteger(calls) || calls < 0 || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(errors) || errors < 0 || !Number.isSafeInteger(unmetered) || unmetered < 0 || !Number.isSafeInteger(subscription) || subscription < 0 || !Number.isSafeInteger(unpriced) || unpriced < 0 || !Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(translated) || translated < 0 || !Number.isSafeInteger(passthrough) || passthrough < 0 || !Number.isSafeInteger(retries) || retries < 0 || !Number.isSafeInteger(dropped) || dropped < 0) throw new Error("Invalid source usage");
    if (!calls && !input && !output) return [];
    const matches = (providers ?? []).filter(provider => provider?.id === id);
    const name = matches.length === 1 && typeof matches[0].name === "string" ? matches[0].name : "历史来源";
    return [[name, calls, input, output, cached, errors, unmetered, subscription, unpriced, duration, translated, passthrough, retries, dropped]];
  }).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const table = [["来源", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ...rows];
  return "\uFEFF" + table.map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.sourceUsageCsv = sourceUsageCsv;

function dailyUsageCsv(summary) {
  const days = summary?.days;
  if (!Array.isArray(days)) throw new Error("Invalid daily usage");
  const rows = days.map(day => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day?.day ?? "") || !Number.isSafeInteger(day.calls) || day.calls < 0 || !Number.isFinite(day.inputTokens) || day.inputTokens < 0 || !Number.isFinite(day.outputTokens) || day.outputTokens < 0 || !Number.isFinite(day.cachedTokens) || day.cachedTokens < 0 || !Number.isSafeInteger(day.errors) || day.errors < 0 || !Number.isSafeInteger(day.unmetered) || day.unmetered < 0 || !Number.isSafeInteger(day.subscription) || day.subscription < 0 || !Number.isSafeInteger(day.unpriced) || day.unpriced < 0 || !Number.isFinite(day.durationMs) || day.durationMs < 0 || !Number.isSafeInteger(day.translated) || day.translated < 0 || !Number.isSafeInteger(day.passthrough) || day.passthrough < 0 || !Number.isSafeInteger(day.retries) || day.retries < 0 || !Number.isSafeInteger(day.dropped) || day.dropped < 0) throw new Error("Invalid daily usage");
    return [day.day, day.calls, day.inputTokens, day.outputTokens, day.cachedTokens, day.errors, day.unmetered, day.subscription, day.unpriced, day.durationMs, day.calls > 0 ? Math.round(day.durationMs / day.calls) : "", day.translated, day.passthrough, day.retries, day.dropped];
  });
  return "\uFEFF" + [["日期", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "平均耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.dailyUsageCsv = dailyUsageCsv;

function clientUsageCsv(summary, names) {
  const groups = summary?.byHarness;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("Invalid client usage");
  const rows = Object.entries(groups).flatMap(([id, value]) => {
    const calls = value?.calls, input = value?.inputTokens, output = value?.outputTokens, cached = value?.cachedTokens, errors = value?.errors, unmetered = value?.unmetered, subscription = value?.subscription, unpriced = value?.unpriced, duration = value?.durationMs, translated = value?.translated, passthrough = value?.passthrough, retries = value?.retries, dropped = value?.dropped;
    if (!Number.isSafeInteger(calls) || calls < 0 || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(errors) || errors < 0 || !Number.isSafeInteger(unmetered) || unmetered < 0 || !Number.isSafeInteger(subscription) || subscription < 0 || !Number.isSafeInteger(unpriced) || unpriced < 0 || !Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(translated) || translated < 0 || !Number.isSafeInteger(passthrough) || passthrough < 0 || !Number.isSafeInteger(retries) || retries < 0 || !Number.isSafeInteger(dropped) || dropped < 0) throw new Error("Invalid client usage");
    if (!calls && !input && !output) return [];
    const name = typeof names?.[id]?.name === "string" ? names[id].name : "历史客户端";
    return [[name, calls, input, output, cached, errors, unmetered, subscription, unpriced, duration, translated, passthrough, retries, dropped]];
  }).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  return "\uFEFF" + [["客户端", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.clientUsageCsv = clientUsageCsv;

function totalUsageCsv(summary) {
  const totals = summary?.totals;
  const calls = totals?.calls, input = totals?.inputTokens, output = totals?.outputTokens, cached = totals?.cachedTokens, errors = totals?.errors, unmetered = totals?.unmetered, subscription = totals?.subscription, unpriced = totals?.unpriced, duration = totals?.durationMs, translated = totals?.translated, passthrough = totals?.passthrough, retries = totals?.retries, dropped = totals?.dropped;
  if (!Number.isSafeInteger(calls) || calls < 0 || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(errors) || errors < 0 || !Number.isSafeInteger(unmetered) || unmetered < 0 || !Number.isSafeInteger(subscription) || subscription < 0 || !Number.isSafeInteger(unpriced) || unpriced < 0 || !Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(translated) || translated < 0 || !Number.isSafeInteger(passthrough) || passthrough < 0 || !Number.isSafeInteger(retries) || retries < 0 || !Number.isSafeInteger(dropped) || dropped < 0) throw new Error("Invalid usage totals");
  return "\uFEFF" + [["范围", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ["当前范围", calls, input, output, cached, errors, unmetered, subscription, unpriced, duration, translated, passthrough, retries, dropped]].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.totalUsageCsv = totalUsageCsv;

function modelDayUsageCsv(summary, providers) {
  if (!Array.isArray(summary?.modelDays)) throw new Error("Invalid model usage");
  const rows = summary.modelDays.flatMap(row => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row?.day ?? "") || typeof row.provider !== "string" || typeof row.model !== "string" || !Number.isSafeInteger(row.calls) || row.calls < 0 || !Number.isFinite(row.inputTokens) || row.inputTokens < 0 || !Number.isFinite(row.outputTokens) || row.outputTokens < 0 || !Number.isFinite(row.cachedTokens) || row.cachedTokens < 0 || !Number.isSafeInteger(row.errors) || row.errors < 0 || !Number.isSafeInteger(row.unmetered) || row.unmetered < 0 || !Number.isSafeInteger(row.subscription) || row.subscription < 0 || !Number.isSafeInteger(row.unpriced) || row.unpriced < 0 || !Number.isFinite(row.durationMs) || row.durationMs < 0 || !Number.isSafeInteger(row.translated) || row.translated < 0 || !Number.isSafeInteger(row.passthrough) || row.passthrough < 0 || !Number.isSafeInteger(row.retries) || row.retries < 0 || !Number.isSafeInteger(row.dropped) || row.dropped < 0) throw new Error("Invalid model usage");
    if (!row.calls && !row.inputTokens && !row.outputTokens) return [];
    const matches = (providers ?? []).filter(provider => provider?.id === row.provider);
    const source = matches.length === 1 && typeof matches[0].name === "string" ? matches[0].name : "历史来源";
    return [[row.day, source, row.model, row.calls, row.inputTokens, row.outputTokens, row.cachedTokens, row.errors, row.unmetered, row.subscription, row.unpriced, row.durationMs, row.translated, row.passthrough, row.retries, row.dropped]];
  }).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || b[3] - a[3] || String(a[2]).localeCompare(String(b[2])));
  return "\uFEFF" + [["日期", "来源", "模型", "调用次数", "输入 Token", "输出 Token", "缓存 Token", "失败次数", "未计量次数", "套餐内次数", "没有价格次数", "总耗时", "翻译次数", "原样次数", "重试次数", "有丢弃次数"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.modelDayUsageCsv = modelDayUsageCsv;

function downloadModelDayUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([modelDayUsageCsv(usage, state?.providers)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-model-day-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载模型明细 CSV。");
  } catch {
    toast("未能导出模型明细。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function sessionContextCsv(sessions) {
  if (!Array.isArray(sessions)) throw new Error("Invalid session context");
  const rows = sessions.flatMap(session => (session.recordedModels ?? []).map(row => {
    const startedAt = typeof session.startedAt === "string" && Number.isFinite(Date.parse(session.startedAt)) ? new Date(session.startedAt).toISOString() : "";
    const input = row.inputTokens ?? 0, cached = row.cachedTokens ?? 0;
    if (!Number.isFinite(input) || input < 0 || !Number.isFinite(cached) || cached < 0 || !Number.isSafeInteger(row.calls) || row.calls < 0) throw new Error("Invalid session context");
    const output = row.outputTokens ?? 0;
    if (!Number.isFinite(output) || output < 0) throw new Error("Invalid session context");
    const lastAt = typeof row.lastAt === "string" && Number.isFinite(Date.parse(row.lastAt)) ? new Date(row.lastAt).toISOString() : "";
    const successes = Math.max(0, (row.calls ?? 0) - (row.errors ?? 0));
    const cost = row.costUsd ?? 0;
    if (!Number.isFinite(cost) || cost < 0) throw new Error("Invalid session context");
    const duration = row.durationMs ?? 0;
    if (!Number.isFinite(duration) || duration < 0) throw new Error("Invalid session context");
    const retries = row.retries ?? 0;
    if (!Number.isSafeInteger(retries) || retries < 0) throw new Error("Invalid session context");
    const subscription = row.subscription ?? 0;
    const unpriced = row.unpriced ?? 0;
    if (!Number.isSafeInteger(subscription) || subscription < 0 || !Number.isSafeInteger(unpriced) || unpriced < 0) throw new Error("Invalid session context");
    const dropped = row.dropped ?? 0;
    if (!Number.isSafeInteger(dropped) || dropped < 0) throw new Error("Invalid session context");
    const translated = row.translated ?? 0;
    const passthrough = row.passthrough ?? 0;
    if (!Number.isSafeInteger(translated) || translated < 0 || !Number.isSafeInteger(passthrough) || passthrough < 0) throw new Error("Invalid session context");
    const providers = row.providers ?? 0;
    if (!Number.isSafeInteger(providers) || providers < 0) throw new Error("Invalid session context");
    const statuses = row.statuses ?? 0;
    if (!Number.isSafeInteger(statuses) || statuses < 0) throw new Error("Invalid session context");
    const unmetered = row.unmetered ?? 0;
    return [session.pid, startedAt, row.model, row.calls, successes, row.calls > 0 ? Math.round((successes / row.calls) * 100) : "", row.errors ?? 0, row.calls > 0 ? Math.round(((row.errors ?? 0) / row.calls) * 100) : "", unmetered, row.calls > 0 ? Math.round((unmetered / row.calls) * 100) : "", input, row.calls > 0 ? Math.round(input / row.calls) : "", output, row.calls > 0 ? Math.round(output / row.calls) : "", cached, row.calls > 0 ? Math.round(cached / row.calls) : "", input > 0 ? Math.round((output / input) * 100) : "", input > 0 ? Math.round((cached / input) * 100) : "", cost, duration, row.calls > 0 ? Math.round(duration / row.calls) : "", retries, row.calls > 0 ? Math.round((retries / row.calls) * 100) : "", subscription, row.calls > 0 ? Math.round((subscription / row.calls) * 100) : "", unpriced, row.calls > 0 ? Math.round((unpriced / row.calls) * 100) : "", dropped, row.calls > 0 ? Math.round((dropped / row.calls) * 100) : "", translated, row.calls > 0 ? Math.round((translated / row.calls) * 100) : "", passthrough, row.calls > 0 ? Math.round((passthrough / row.calls) * 100) : "", providers, statuses, lastAt];
  }));
  return "\uFEFF" + [["会话", "启动时间", "模型", "调用次数", "成功次数", "成功占比", "失败次数", "失败占比", "未计量次数", "未计量占比", "已记录输入 Token", "平均已记录输入 Token", "已记录输出 Token", "平均已记录输出 Token", "已记录缓存 Token", "平均已记录缓存 Token", "输出占比", "缓存占比", "已记录估算费用", "总耗时", "平均耗时", "重试次数", "重试占比", "套餐内次数", "套餐内占比", "没有价格次数", "没有价格占比", "有丢弃次数", "有丢弃占比", "翻译次数", "翻译占比", "原样次数", "原样占比", "来源数量", "状态种类", "最近请求时间"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.sessionContextCsv = sessionContextCsv;

function downloadSessionContextCsv() {
  const sessions = state?.sessionDetails ?? [];
  if (!sessions.length) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([sessionContextCsv(sessions)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-session-context.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载会话上下文 CSV。");
  } catch {
    toast("未能导出会话上下文。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function sessionCallCsv(sessions, entries) {
  if (!Array.isArray(sessions) || !Array.isArray(entries)) throw new Error("Invalid session calls");
  const known = new Map(sessions.map(session => [String(session.pid), session]));
  const rows = entries.flatMap(entry => {
    const session = known.get(String(entry.sessionId ?? ""));
    if (!session) return [];
    const startedAt = typeof session.startedAt === "string" && Number.isFinite(Date.parse(session.startedAt)) ? new Date(session.startedAt).toISOString() : "";
    const at = typeof entry.at === "string" && Number.isFinite(Date.parse(entry.at)) ? new Date(entry.at).toISOString() : "";
    const input = entry.inputTokens ?? "";
    const output = entry.outputTokens ?? "";
    const cached = entry.cachedTokens ?? "";
    for (const value of [input, output, cached]) {
      if (value !== "" && (!Number.isFinite(value) || value < 0)) throw new Error("Invalid session calls");
    }
    if (!Number.isSafeInteger(entry.status) || !Number.isFinite(entry.ms) || entry.ms < 0) throw new Error("Invalid session calls");
    const cost = entry.costUsd ?? "";
    if (cost !== "" && (!Number.isFinite(cost) || cost < 0)) throw new Error("Invalid session calls");
    const route = entry.route === "chat-translate" ? "翻译" : "原样";
    const retry = (entry.attempt ?? 1) > 1 ? "是" : "否";
    const unmetered = entry.inputTokens === undefined && entry.outputTokens === undefined ? "是" : "否";
    const pricing = entry.costNote === "subscription" ? "套餐内" : entry.costNote === "unpriced" ? "没有价格" : cost === "" ? "" : "已估算";
    const dropped = Array.isArray(entry.dropped) ? entry.dropped.length : 0;
    const client = HARNESS[session.harness]?.name ?? "历史客户端";
    const attempt = entry.attempt ?? "";
    const attempts = entry.attempts ?? "";
    if (attempt !== "" && (!Number.isSafeInteger(attempt) || attempt < 1)) throw new Error("Invalid session calls");
    if (attempts !== "" && (!Number.isSafeInteger(attempts) || attempts < 1)) throw new Error("Invalid session calls");
    return [[session.pid, startedAt, at, entry.model ?? "", entry.status, entry.ms, input, output, cached, cost, route, retry, unmetered, pricing, dropped, client, attempt, attempts]];
  });
  return "\uFEFF" + [["会话", "启动时间", "请求时间", "模型", "状态", "耗时", "已记录输入 Token", "已记录输出 Token", "已记录缓存 Token", "已记录估算费用", "路由", "重试", "未计量", "费用说明", "丢弃数量", "客户端", "尝试序号", "尝试总数"], ...rows].map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}
globalThis.sessionCallCsv = sessionCallCsv;

function downloadSessionCallCsv() {
  const sessions = state?.sessionDetails ?? [];
  if (!sessions.length) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([sessionCallCsv(sessions, state?.log ?? [])], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-session-calls.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载调用明细 CSV。");
  } catch {
    toast("未能导出调用明细。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function downloadTotalUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([totalUsageCsv(usage)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-total-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载合计用量 CSV。");
  } catch {
    toast("未能导出合计用量。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function downloadClientUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([clientUsageCsv(usage, HARNESS)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-client-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载客户端用量 CSV。");
  } catch {
    toast("未能导出客户端用量。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function downloadDailyUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([dailyUsageCsv(usage)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-daily-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载每日用量 CSV。");
  } catch {
    toast("未能导出每日用量。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function downloadSourceUsageCsv() {
  if (!usage) return;
  let url, link;
  try {
    url = URL.createObjectURL(new Blob([sourceUsageCsv(usage, state?.providers)], { type: "text/csv;charset=utf-8" }));
    link = document.createElement("a");
    link.href = url;
    link.download = "easyswitch-source-usage.csv";
    link.hidden = true;
    document.body.append(link);
    link.click();
    toast("已请求下载来源用量 CSV。");
  } catch {
    toast("未能导出来源用量。");
  } finally {
    link?.remove();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

// ---------------------------------------------------------------- render loop

function render() {
  renderHeader();
  const main = $("#page");
  if (!state) {
    main.innerHTML = `<div class="card empty">连不上 EasySwitch 核心服务。从菜单栏启动它，或在终端运行 <code>node core/src/main.ts</code>。</div>`;
    return;
  }
  const views = { overview: renderOverview, agents: renderAgents, tasks: renderTasks, providers: renderProviders, accounts: renderAccounts, sessions: renderSessions, usage: renderUsage };
  main.innerHTML = (views[page] ?? renderAgents)();
  if (page === "sessions") requestAnimationFrame(drawFlowLines);
  if (page === "usage") requestAnimationFrame(drawChart);
}

/** Re-render unless the user is in the middle of something we would wipe out. */
function busy() {
  return popover || addForm || ocxImport || localImport || importFormOpen || poolForm || profileNaming || document.activeElement?.matches("input, select, textarea");
}
/** Typing survives a re-render: copy what is in the task form into taskForm first. */
function syncTaskForm() {
  const f = document.querySelector("form[data-task-form]");
  if (!f) return;
  taskForm.task = f.elements.task?.value ?? "";
  taskForm.model = f.elements.model?.value ?? "";
  taskForm.cwd = f.elements.cwd?.value ?? "";
}
document.addEventListener("input", e => { if (e.target.closest?.("form[data-task-form]")) syncTaskForm(); });
document.addEventListener("change", async e => {
  const pick = e.target.closest?.("[data-profile-pick]");
  if (pick) {
    const line = pick.selectedOptions?.[0]?.dataset.line ?? "";
    const hint = document.querySelector("#profile-line");
    if (hint) hint.textContent = line;
    return;
  }
  const mcp = e.target.closest?.("[data-mcp]");
  if (mcp) {
    const agent = mcp.dataset.mcp;
    const ids = [...document.querySelectorAll(`[data-mcp="${agent}"]:checked`)].map(el => el.value);
    try {
      await call("PUT", `/api/bindings/${agent}/mcp`, { ids });
      toast(ids.length ? "这些 MCP 会加在这个 agent 的增强启动参数里" : "已不再附加 MCP");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const think = e.target.closest?.("[data-think]");
  if (think) {
    try {
      await call("PUT", "/api/settings", { think: think.value });
      toast(think.value === "strip" ? "回复里不再显示思考标签" : think.value === "show" ? "思考内容会放进回复" : "思考标签保持原样");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const hook = e.target.closest?.("[data-hook]");
  if (hook) {
    const agent = hook.dataset.hook;
    const ids = [...document.querySelectorAll(`[data-hook="${agent}"]:checked`)].map(el => el.value);
    try {
      await call("PUT", `/api/bindings/${agent}/hooks`, { ids });
      toast(ids.length ? "这些钩子会检查这个 agent 发往外接来源的请求" : "已不再使用钩子");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const subagent = e.target.closest?.("[data-subagent]");
  if (subagent) {
    const agent = subagent.dataset.subagent;
    const ids = [...document.querySelectorAll(`[data-subagent="${agent}"]:checked`)].map(el => el.value);
    try {
      await call("PUT", `/api/bindings/${agent}/subagents`, { ids });
      toast(ids.length ? "这些角色说明会加在这个 agent 发往外接来源的请求里" : "已不再附加子代理");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const skill = e.target.closest?.("[data-skill]");
  if (skill) {
    const agent = skill.dataset.skill;
    const ids = [...document.querySelectorAll(`[data-skill="${agent}"]:checked`)].map(el => el.value);
    try {
      await call("PUT", `/api/bindings/${agent}/skills`, { ids });
      toast(ids.length ? "这些技能会加在这个 agent 发往外接来源的请求里" : "已不再附加技能");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const instruction = e.target.closest?.("[data-instruction]");
  if (instruction) {
    try {
      await call("PUT", `/api/bindings/${instruction.dataset.instruction}/instruction`, { id: instruction.value });
      toast(instruction.value ? "这条指令会加在这个 agent 的增强请求前面" : "已不再附加指令");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const sel = e.target.closest?.("[data-effort-select]");
  if (!sel) return;
  try {
    await call("PUT", `/api/bindings/${sel.dataset.effortSelect}/effort`, { effort: sel.value });
    toast(sel.value ? `推理档位设为 ${sel.value}，下次启动生效` : "推理档位恢复为它自己的默认");
  } catch (error) { toast(error.message); }
  await refresh(true);
});
/** The onboarding card keeps its state between renders (the user is typing into it). */
let importFormOpen = false;
let importNote = "";
let importError = "";

async function refresh(force = false) {
  try {
    state = await call("GET", "/api/state");
  } catch {
    state = null;
  }
  if (page === "providers") planInfo = await call("GET", "/api/plan").catch(() => planInfo);
  if (page === "agents" && !PANEL) chatgptInfo = await call("GET", "/api/chatgpt").catch(() => chatgptInfo);
  if (page === "tasks") {
    taskList = await call("GET", "/api/tasks").catch(() => taskList);
    if (!agentList) agentList = await call("GET", "/api/agents").then(r => r.agents).catch(() => null);
  }
  if (page === "agents" && !PANEL && !agentList) {
    agentList = await call("GET", "/api/agents").then(r => r.agents).catch(() => null);
    if (agentList) force = true;
  }
  if (page === "usage" && (force || !usage)) await loadUsage();
  if (page === "overview" && (force || !usage)) await loadUsage();
  if (force || !busy()) render();
  else renderHeader();
}

// ---------------------------------------------------------------- events

document.addEventListener("click", async e => {
  const t = e.target;
  const copyCmd = t.closest("[data-copy-command]");
  if (copyCmd) {
    const command = copyCmd.dataset.copyCommand ?? "";
    try { await navigator.clipboard.writeText(command); toast("已复制启动命令"); }
    catch { toast(command); }
    return;
  }
  const copyAdd = t.closest("[data-copy-add]");
  if (copyAdd) {
    const link = addLinkFor(providerById(copyAdd.dataset.copyAdd));
    if (!link) { toast("这个地址不能做成添加链接"); return; }
    try { await navigator.clipboard.writeText(link); toast("已复制添加链接，里面没有 Key"); }
    catch { toast("没能复制添加链接"); }
    return;
  }
  const wake = t.closest("[data-wake]");
  if (wake) {
    try { await call("PUT", "/api/settings", { keepAwake: wake.dataset.wake === "on" }); toast(wake.dataset.wake === "on" ? "已开启保持唤醒" : "已关闭保持唤醒"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const searchToggle = t.closest("[data-search]");
  if (searchToggle) {
    try { await call("PUT", "/api/settings", { webSearch: searchToggle.dataset.search === "on" }); toast(searchToggle.dataset.search === "on" ? "已开启网页搜索" : "已关闭网页搜索"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-client-hide]")) { shownClientToken = ""; render(); return; }
  const imageToggle = t.closest("[data-image]");
  if (imageToggle) {
    try { await call("PUT", "/api/settings", { imageGen: imageToggle.dataset.image === "on" }); toast(imageToggle.dataset.image === "on" ? "已开启生图" : "已关闭生图"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const clientDel = t.closest("[data-client-del]");
  if (clientDel) {
    try { await call("DELETE", `/api/clients/${clientDel.dataset.clientDel}`); toast("已删除客户端"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const mcpDel = t.closest("[data-mcp-del]");
  if (mcpDel) {
    const servers = (state.mcpServers ?? []).filter(item => item.id !== mcpDel.dataset.mcpDel);
    try { await call("PUT", "/api/mcp-servers", { servers }); toast("已删除 MCP 服务器"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const hookDel = t.closest("[data-hook-del]");
  if (hookDel) {
    const hooks = (state.hooks ?? []).filter(item => item.id !== hookDel.dataset.hookDel);
    try { await call("PUT", "/api/hooks", { hooks }); toast("已删除钩子"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const subagentDel = t.closest("[data-subagent-del]");
  if (subagentDel) {
    const subagents = (state.subagents ?? []).filter(item => item.id !== subagentDel.dataset.subagentDel);
    try { await call("PUT", "/api/subagents", { subagents }); toast("已删除子代理"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const skillDel = t.closest("[data-skill-del]");
  if (skillDel) {
    const skills = (state.skills ?? []).filter(item => item.id !== skillDel.dataset.skillDel);
    try { await call("PUT", "/api/skills", { skills }); toast("已删除技能"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const instructionDel = t.closest("[data-instruction-del]");
  if (instructionDel) {
    const instructions = (state.instructions ?? []).filter(item => item.id !== instructionDel.dataset.instructionDel);
    try { await call("PUT", "/api/instructions", { instructions }); toast("已删除指令"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (popover && !popover.contains(t) && !t.closest("[data-pick], #guard-chip")) closePopover();

  const nav = t.closest("#nav button, [data-go]");
  if (nav) {
    page = nav.dataset.page ?? nav.dataset.go;
    if (!PANEL) history.replaceState(null, "", `#${page}`);
    closePopover();
    if (page === "usage") await loadUsage();
    render();
    return;
  }
  if (t.closest("#refresh")) { await refresh(true); toast("已刷新"); return; }
  if (t.closest("[data-source-usage-export]")) { downloadSourceUsageCsv(); return; }
  if (t.closest("[data-daily-usage-export]")) { downloadDailyUsageCsv(); return; }
  if (t.closest("[data-client-usage-export]")) { downloadClientUsageCsv(); return; }
  if (t.closest("[data-total-usage-export]")) { downloadTotalUsageCsv(); return; }
  if (t.closest("[data-model-day-export]")) { downloadModelDayUsageCsv(); return; }
  if (t.closest("[data-key-usage-export]")) { downloadKeyUsageCsv(); return; }
  if (t.closest("[data-session-usage-export]")) { downloadHistoricalSessionCsv(); return; }
  if (t.closest("[data-recorded-calls-export]")) { await downloadRecordedCallsCsv(); return; }
  if (t.closest("[data-session-context-export]")) { downloadSessionContextCsv(); return; }
  if (t.closest("[data-session-call-export]")) { downloadSessionCallCsv(); return; }
  if (t.closest("#guard-chip")) { if (popover) closePopover(); else if (state) openGuard($("#guard-chip")); return; }

  const pick = t.closest("[data-pick]");
  if (pick) { if (popover) closePopover(); else openPicker(pick, pick.dataset.pick); return; }

  if (t.closest("[data-import-note-dismiss]")) { importNote = ""; render(); return; }

  const launch = t.closest("[data-launch]");
  if (launch) {
    const picked = launch.dataset.launch;
    if (!state.bindings?.[picked] && !(picked === "claude" && state.claudeLogin) && !soleModel()) {
      if (!modelCount()) { if (!stayForPaste()) openAddSource(); return; }
      const choice = launch.closest(".row")?.querySelector("[data-pick]");
      if (choice) openPicker(choice, choice.dataset.pick);
      return;
    }
    launch.disabled = true;
    try {
      const harness = launch.dataset.launch;
      if (!state.bindings?.[harness] && !(harness === "claude" && state.claudeLogin)) {
        const sole = soleModel();
        if (sole) await call("PUT", `/api/bindings/${harness}`, sole);
      }
      const { model } = await call("POST", `/api/launch/${launch.dataset.launch}`);
      importNote = "";
      toast(`已在终端里打开 ${HARNESS[launch.dataset.launch].name}（${model}）`);
    } catch (error) { toast(error.message); }
    setTimeout(() => refresh(true), 1500);
    return;
  }

  const bridge = t.closest("[data-bridge]");
  if (bridge) {
    if (BRIDGE) BRIDGE.postMessage(bridge.dataset.bridge);
    else if (bridge.dataset.bridge === "openConsole") window.open("/", "_blank");
    return;
  }

  const accLaunch = t.closest("[data-acc-launch]");
  if (accLaunch) {
    try { const r = await call("POST", "/api/accounts/launch", { harness: accLaunch.dataset.h, accountId: accLaunch.dataset.accLaunch }); toast(`已在终端里打开「${r.account.label}」`); } catch (error) { toast(error.message); }
    setTimeout(() => refresh(true), 800);
    return;
  }
  const accAuto = t.closest("[data-acc-auto]");
  if (accAuto) {
    try { const r = await call("POST", "/api/accounts/launch", { harness: accAuto.dataset.accAuto }); toast(`自动选了「${r.account.label}」${r.note ? `（${r.note}）` : ""}`); } catch (error) { toast(error.message); }
    setTimeout(() => refresh(true), 800);
    return;
  }
  const accRest = t.closest("[data-acc-rest]");
  if (accRest) {
    try { await call("PATCH", `/api/accounts/${accRest.dataset.accRest}`, { rest: accRest.dataset.on === "1" }); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const accToggle = t.closest("[data-acc-toggle]");
  if (accToggle) {
    try { await call("PATCH", `/api/accounts/${accToggle.dataset.accToggle}`, { enabled: accToggle.dataset.enabled === "1" }); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const accDel = t.closest("[data-acc-del]");
  if (accDel) {
    try { const r = await call("DELETE", `/api/accounts/${accDel.dataset.accDel}`); toast("已移除；登录目录仍保留在 " + r.keptDirectory); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const accAutoPick = t.closest("[data-acc-autopick]");
  if (accAutoPick) {
    const mode = accAutoPick.dataset.accAutopick;
    if (mode === "ask") { autoConfirm = true; render(); return; }
    if (mode === "cancel") { autoConfirm = false; render(); return; }
    autoConfirm = false;
    try { await call("PUT", "/api/accounts/settings", { autoPick: mode === "on" }); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }

  const gAsk = t.closest("[data-chatgpt-ask]");
  if (gAsk) { chatgptConfirm = gAsk.dataset.chatgptAsk; render(); return; }
  if (t.closest("[data-chatgpt-cancel]")) { chatgptConfirm = null; render(); return; }
  const gGo = t.closest("[data-chatgpt-go]");
  if (gGo) {
    const mode = gGo.dataset.chatgptGo;
    chatgptConfirm = null;
    gGo.disabled = true;
    toast("正在重启 ChatGPT…");
    try {
      const r = await call("POST", `/api/chatgpt/${mode}`, { restart: true });
      toast(mode === "enhance" ? "ChatGPT 已用 EasySwitch 启动：打开模型菜单就能看到外接模型" : "ChatGPT 已恢复普通启动");
      void r;
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }

  const agentLaunch = t.closest("[data-agent-launch]");
  if (agentLaunch) {
    const launchId = agentLaunch.dataset.agentLaunch;
    if (!state.bindings?.[launchId] && !soleModel()) {
      if (!modelCount()) { if (!stayForPaste()) openAddSource(); return; }
      const choice = agentLaunch.closest(".row")?.querySelector("[data-pick]");
      if (choice) openPicker(choice, choice.dataset.pick);
      return;
    }
    try {
      const id = agentLaunch.dataset.agentLaunch;
      if (!state.bindings?.[id]) {
        const sole = soleModel();
        if (sole) await call("PUT", `/api/bindings/${id}`, sole);
      }
      const r = await call("POST", `/api/agents/${id}/launch`, {});
      importNote = "";
      toast(`已在终端里启动（${r.model}）`);
    } catch (error) { toast(error.message); }
    return;
  }
  const pickAgent = t.closest("[data-task-agent]");
  if (pickAgent) { syncTaskForm(); taskForm.agent = pickAgent.dataset.taskAgent; taskForm.effort = ""; try { localStorage.setItem("es.taskAgent", taskForm.agent); } catch {} render(); return; }
  const pickEffort = t.closest("[data-task-effort]");
  if (pickEffort) { syncTaskForm(); taskForm.effort = pickEffort.dataset.taskEffort; render(); return; }
  const taskToggle = t.closest("[data-task-toggle]");
  if (taskToggle) { const id = taskToggle.dataset.taskToggle; if (taskOpenIds.has(id)) taskOpenIds.delete(id); else taskOpenIds.add(id); render(); return; }
  const taskStop = t.closest("[data-task-stop]");
  if (taskStop) { await call("POST", `/api/tasks/${taskStop.dataset.taskStop}/stop`).catch(() => {}); await refresh(true); return; }
  if (t.closest("[data-task-clear]")) { await call("DELETE", "/api/tasks").catch(() => {}); await refresh(true); return; }

  if (t.closest("[data-plan-signin]") || t.closest("[data-plan-signin-again]")) {
    const againBtn = t.closest("[data-plan-signin-again]");
    // A Codex-identity account just signs in again the same way; one made with OpenAI's own route signs in again with its own client.
    const again = againBtn && againBtn.dataset.planKind !== "codex" ? againBtn.dataset.planSigninAgain : undefined;
    const mode = againBtn?.dataset.planKind === "copilot" ? "copilot" : t.closest("[data-plan-mode]")?.dataset.planMode;
    try { await call("POST", "/api/plan/signin", again ? { accountId: again, mode: "open" } : mode ? { mode } : {}); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-plan-cancel]")) { await call("POST", "/api/plan/signin", { cancelOnly: true }).catch(() => {}); await refresh(true); return; }
  const planModels = t.closest("[data-plan-models]");
  if (planModels) {
    try { const r = await call("POST", `/api/plan/${planModels.dataset.planModels}/models`); toast(`模型已更新：${r.models.length} 个`); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const planOut = t.closest("[data-plan-signout]");
  if (planOut) {
    const id = planOut.dataset.planSignout;
    if (planConfirmOut !== id) { planConfirmOut = id; render(); return; }
    planConfirmOut = null;
    try { await call("DELETE", `/api/plan/${id}`); toast("已退出登录，并在 OpenAI 那边撤销了这次登录"); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-profile-new]")) { profileNaming = true; render(); return; }
  if (t.closest("[data-profile-cancel]")) { profileNaming = false; render(); return; }
  if (t.closest("[data-profile-apply]")) {
    const id = document.querySelector("[data-profile-pick]")?.value;
    try { const r = await call("POST", `/api/profiles/${id}/apply`); toast(`已切换到「${r.name}」：下次启动的会话就用这套设置`); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-profile-del]")) {
    const id = document.querySelector("[data-profile-pick]")?.value;
    try { await call("DELETE", `/api/profiles/${id}`); toast("已删除这个方案"); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-pool-new]")) { poolForm = { name: "", strategy: "order", members: [] }; render(); return; }
  if (t.closest("[data-pool-cancel]")) { poolForm = null; render(); return; }
  const poolEdit = t.closest("[data-pool-edit]");
  if (poolEdit) { const p = (state.pools ?? []).find(x => x.id === poolEdit.dataset.poolEdit); if (p) { poolForm = { id: p.id, name: p.name, strategy: p.strategy, pin: p.pin, pattern: p.pattern ?? "", exclusive: (p.exclusive ?? []).join(" "), wild: p.members.filter(m => m.endsWith("/*")).join(" "), members: [...p.members], weights: { ...(p.weights ?? {}) }, pace: { ...(p.pace ?? {}) }, intentJudge: p.intent?.judge ?? "", intentRules: (p.intent?.rules ?? []).map(rule => rule.text + " | " + rule.member).join("\n") }; render(); } return; }
  const poolMerge = t.closest("[data-pool-merge]");
  if (poolMerge) {
    const name = poolMerge.dataset.poolMerge;
    const members = state.providers.flatMap(p => modelsOf(p).filter(m => m.toLowerCase() === name).map(m => `${p.id}/${m}`));
    try { await call("POST", "/api/pools", { name, strategy: "order", members }); toast(`已合成 pool/${name}，顺序是来源列表的顺序，可以再编辑`); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const poolDel = t.closest("[data-pool-del]");
  if (poolDel) {
    const id = poolDel.dataset.poolDel;
    if (poolConfirmDel !== id) { poolConfirmDel = id; render(); return; }
    poolConfirmDel = null;
    try { await call("DELETE", `/api/pools/${id}`); toast("已删除模型池。用过它的客户端回到原来的方式"); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const lvEdit = t.closest("[data-levels-edit]");
  if (lvEdit) { levelsEditor = lvEdit.dataset.levelsEdit; render(); return; }
  if (t.closest("[data-levels-cancel]")) { levelsEditor = null; render(); return; }
  const lvSave = t.closest("[data-levels-save]");
  if (lvSave) {
    const key = lvSave.dataset.levelsSave;
    const slash = key.indexOf("/");
    const levels = [...document.querySelectorAll(`[data-levels-editor="${CSS.escape(key)}"] input[type=checkbox]:checked`)].map(i => i.value);
    try { await call("PUT", `/api/providers/${key.slice(0, slash)}/model-efforts`, { model: key.slice(slash + 1), levels }); toast(levels.length ? "已记下这个模型的档位" : "已清除这个模型的档位"); } catch (error) { toast(error.message); }
    levelsEditor = null;
    await refresh(true);
    return;
  }
  const agentOpen = t.closest("[data-agent-open]");
  if (agentOpen) {
    try { await call("POST", `/api/agents/${agentOpen.dataset.agentOpen}/open`); toast("已打开"); } catch (error) { toast(error.message); }
    return;
  }

  const currency = t.closest("[data-currency]");
  if (currency) { try { await call("PUT", "/api/display", { currency: currency.dataset.currency }); } catch (error) { toast(error.message); } await refresh(true); return; }
  const metric = t.closest("[data-metric]");
  if (metric) { chartMetric = metric.dataset.metric; render(); return; }

  const range = t.closest("[data-range]");
  if (range) { usageRange = range.dataset.range; await loadUsage(); render(); return; }

  const stop = t.closest("[data-stop]");
  if (stop) {
    try { await call("POST", `/api/sessions/${stop.dataset.stop}/stop`); toast("已结束这个窗口"); } catch (error) { toast(error.message); }
    setTimeout(() => refresh(true), 800);
    return;
  }

  if (t.closest("[data-add]")) {
    if (!presets.length) presets = await call("GET", "/api/presets").catch(() => []);
    addForm = { preset: null };
    ocxImport = null;
    render();
    return;
  }
  if (t.closest("[data-ocx-open]")) {
    try {
      const { candidates } = await call("GET", "/api/import/opencodex");
      ocxImport = { candidates: candidates ?? [], chosen: new Set((candidates ?? []).filter(c => !c.skipReason).map(c => c.sourceId)) };
    } catch (error) {
      ocxImport = { candidates: [], chosen: new Set() };
      toast(error.message);
    }
    addForm = null;
    render();
    return;
  }
  if (t.closest("[data-local-open]")) {
    try {
      const { candidates } = await call("GET", "/api/import/local");
      localImport = { candidates: candidates ?? [], chosen: new Set() };
    } catch (error) {
      localImport = { candidates: [], chosen: new Set() };
      toast(error.message);
    }
    addForm = null;
    ocxImport = null;
    render();
    return;
  }
  if (t.closest("[data-local-cancel]")) { localImport = null; render(); return; }
  const localBox = t.closest("[data-local]");
  if (localBox && localImport) {
    localImport.chosen.has(localBox.dataset.local) ? localImport.chosen.delete(localBox.dataset.local) : localImport.chosen.add(localBox.dataset.local);
    render();
    return;
  }
  if (t.closest("[data-local-go]")) {
    try {
      const result = await call("POST", "/api/import/local", { chosen: [...localImport.chosen] });
      const ok = result.imported.length;
      const bad = result.failed.map(f => f.id + ": " + f.reason).join("；");
      toast(ok ? "已导入 " + ok + " 个来源" + (bad ? "；没导入的：" + bad : "") : "没有导入：" + bad);
      localImport = null;
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (t.closest("[data-ocx-cancel]")) { ocxImport = null; render(); return; }
  const ocxBox = t.closest('[data-ocx]');
  if (ocxBox) {
    ocxImport.chosen.has(ocxBox.dataset.ocx) ? ocxImport.chosen.delete(ocxBox.dataset.ocx) : ocxImport.chosen.add(ocxBox.dataset.ocx);
    return;
  }
  if (t.closest("[data-ocx-go]")) {
    try {
      const result = await call("POST", "/api/import/opencodex", { chosen: [...ocxImport.chosen] });
      const ok = result.imported.length;
      const bad = result.failed.map(f => `${f.sourceId}: ${f.reason}`).join("；");
      toast(ok ? `已导入 ${ok} 个来源${bad ? `；失败的：${bad}` : ""}` : `导入失败：${bad}`);
      ocxImport = null;
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const preset = t.closest("[data-preset]");
  if (preset) { addForm = { preset: presets.find(x => x.id === preset.dataset.preset) }; render(); return; }
  if (t.closest("[data-cancel-add]")) { addForm = null; render(); return; }

  const detail = t.closest(".detail");
  if (detail) {
    const id = detail.dataset.provider;
    const priceClear = t.closest("[data-price-clear]");
    if (priceClear) {
      try { await call("PUT", `/api/providers/${id}/prices`, { model: priceClear.dataset.priceClear, rates: null }); toast("已清除，改用价格表"); } catch (error) { toast(error.message); }
      await refresh(true);
      return;
    }
    const keyPatch = t.closest("[data-key-patch]");
    if (keyPatch) {
      try { await call("PATCH", `/api/providers/${id}/keys/${keyPatch.dataset.keyPatch}`, { enabled: keyPatch.dataset.enabled === "1" }); } catch (error) { toast(error.message); }
      await refresh(true);
      return;
    }
    const keyDel = t.closest("[data-key-del]");
    if (keyDel) {
      try { await call("DELETE", `/api/providers/${id}/keys/${keyDel.dataset.keyDel}`); toast("已删除这把 Key"); } catch (error) { toast(error.message); }
      await refresh(true);
      return;
    }
    const button = t.closest("button");
    if (!button) return;
    button.disabled = true;
    try {
      if (button.hasAttribute("data-probe")) {
        button.textContent = "测试中…";
        await call("POST", `/api/providers/${id}/probe`, { model: detail.querySelector(".probe-model").value });
      } else if (button.dataset.route) {
        await call("POST", `/api/providers/${id}/route`, { route: button.dataset.route === "auto" ? null : button.dataset.route });
      } else if (button.hasAttribute("data-remove")) {
        if (!window.confirm("删除这个模型来源？钥匙串里的 Key 也会一起删除。")) { button.disabled = false; return; }
        await call("DELETE", `/api/providers/${id}`);
        openProvider = null;
      }
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }

  const toggle = t.closest("[data-toggle]");
  if (toggle) { openProvider = openProvider === toggle.dataset.toggle ? null : toggle.dataset.toggle; render(); }
});

document.addEventListener("change", async e => {
  if (!e.target.matches(".billing-select")) return;
  const id = e.target.closest(".detail")?.dataset.provider;
  try { await call("PUT", `/api/providers/${id}/billing`, { billing: e.target.value }); toast(e.target.value === "subscription" ? "已改为包月套餐" : "已改为按量计费"); } catch (error) { toast(error.message); }
  await refresh(true);
});

document.addEventListener("input", e => {
  if (e.target.matches("#import-form textarea")) importFormOpen = true;
  if (e.target.id === "preset-search") {
    presetQuery = e.target.value;
    const box = $("#preset-groups");
    if (box) box.outerHTML = presetGroups();
  }
});
document.addEventListener("submit", async e => {
  const clientForm = e.target.closest?.("form[data-client-form]");
  if (clientForm) {
    e.preventDefault();
    const data = new FormData(clientForm);
    const body = { name: String(data.get("name") ?? "") };
    for (const key of ["dailyTokens", "dailyUsd", "weeklyTokens", "weeklyUsd", "monthlyTokens", "monthlyUsd"]) {
      const value = String(data.get(key) ?? "").trim();
      if (value) body[key] = Number(value);
    }
    try {
      const created = await call("POST", "/api/clients", body);
      shownClientToken = created.token ?? "";
      toast("已创建客户端");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const spendForm = e.target.closest?.("form[data-spend-alert]");
  if (spendForm) {
    e.preventDefault();
    const raw = String(new FormData(spendForm).get("usd") ?? "").trim();
    try {
      await call("PUT", "/api/settings", { spendAlertUsd: raw === "" ? "" : Number(raw) });
      toast(raw === "" ? "已关闭估算提醒" : "已保存估算提醒线");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const otlpForm = e.target.closest?.("form[data-otlp-form]");
  if (otlpForm) {
    e.preventDefault();
    try { await call("PUT", "/api/settings", { otlpUrl: String(new FormData(otlpForm).get("url") ?? "") }); toast("已保存用量导出地址"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const searchForm = e.target.closest?.("form[data-search-form]");
  if (searchForm) {
    e.preventDefault();
    const clearing = e.submitter?.dataset?.clearKey === "1";
    const key = String(new FormData(searchForm).get("key") ?? "").trim();
    if (!clearing && !key) { toast("请粘贴 Key，或点清除"); return; }
    try {
      await call("PUT", "/api/settings", clearing ? { clearWebSearchKey: true } : { webSearchKey: key });
      toast(clearing ? "已清除搜索 Key" : "已保存搜索 Key");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const contextForm = e.target.closest?.("form[data-context-form]");
  const imageForm = e.target.closest?.("form[data-image-form]");
  if (imageForm) {
    e.preventDefault();
    try { await call("PUT", "/api/settings", { imageModel: String(new FormData(imageForm).get("model") ?? "").trim() }); toast("已保存生图模型"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const visionForm = e.target.closest?.("form[data-vision-form]");
  if (visionForm) {
    e.preventDefault();
    const data = new FormData(visionForm);
    const blindModels = String(data.get("blind") ?? "").split(/\n/).map(line => line.trim()).filter(Boolean);
    try {
      await call("PUT", "/api/settings", { visionModel: String(data.get("model") ?? "").trim(), blindModels });
      toast("已保存看图说明");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (contextForm) {
    e.preventDefault();
    const contextWindows = {};
    for (const line of String(new FormData(contextForm).get("windows") ?? "").split(/\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      contextWindows[parts[0]] = Number(parts[1]);
    }
    try { await call("PUT", "/api/settings", { contextWindows }); toast("已保存上下文窗口"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const paramForm = e.target.closest?.("form[data-param-form]");
  if (paramForm) {
    e.preventDefault();
    const paramRules = String(new FormData(paramForm).get("rules") ?? "").split(/\n/).map(line => line.trim()).filter(Boolean).map(line => {
      const [op, path, ...rest] = line.split(/\s+/);
      if (op === "delete") return { path, op };
      const raw = rest.join(" ");
      const value = raw === "true" ? true : raw === "false" ? false : raw === "null" ? null : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
      return { path, op: "set", value };
    });
    try { await call("PUT", "/api/settings", { paramRules }); toast("已保存参数规则"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const mcpForm = e.target.closest?.("form[data-mcp-form]");
  if (mcpForm) {
    e.preventDefault();
    const data = new FormData(mcpForm);
    const transport = String(data.get("transport") ?? "http");
    const server = { id: "m" + Date.now().toString(36), name: String(data.get("name") ?? ""), transport, ...(transport === "http" ? { url: String(data.get("url") ?? "") } : { command: String(data.get("command") ?? ""), args: String(data.get("args") ?? "").split(/\s+/).filter(Boolean) }) };
    const servers = [...(state.mcpServers ?? []), server];
    try { await call("PUT", "/api/mcp-servers", { servers }); toast("已保存 MCP 服务器"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const modelMapForm = e.target.closest?.("form[data-model-map-form]");
  if (modelMapForm) {
    e.preventDefault();
    const maps = String(new FormData(modelMapForm).get("maps") ?? "").split(/\n+/).map(line => line.trim()).filter(Boolean).map(line => {
      const parts = line.split(/\s*(?:->|=>)\s*/);
      return { from: parts[0] ?? "", to: parts[1] ?? "" };
    });
    try { await call("PUT", "/api/model-map", { maps }); toast(maps.length ? "模型映射已保存" : "已清空模型映射"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const hookForm = e.target.closest?.("form[data-hook-form]");
  if (hookForm) {
    e.preventDefault();
    const data = new FormData(hookForm);
    const hooks = [...(state.hooks ?? []), { id: "h" + Date.now().toString(36), name: String(data.get("name") ?? ""), match: String(data.get("match") ?? ""), action: String(data.get("action") ?? "note") === "block" ? "block" : "note", note: String(data.get("note") ?? "") }];
    try { await call("PUT", "/api/hooks", { hooks }); toast("已保存钩子"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const subagentForm = e.target.closest?.("form[data-subagent-form]");
  if (subagentForm) {
    e.preventDefault();
    const data = new FormData(subagentForm);
    const subagents = [...(state.subagents ?? []), { id: "a" + Date.now().toString(36), name: String(data.get("name") ?? ""), description: String(data.get("description") ?? ""), text: String(data.get("text") ?? "") }];
    try { await call("PUT", "/api/subagents", { subagents }); toast("已保存子代理"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const skillForm = e.target.closest?.("form[data-skill-form]");
  if (skillForm) {
    e.preventDefault();
    const data = new FormData(skillForm);
    const skills = [...(state.skills ?? []), { id: "s" + Date.now().toString(36), name: String(data.get("name") ?? ""), description: String(data.get("description") ?? ""), text: String(data.get("text") ?? "") }];
    try { await call("PUT", "/api/skills", { skills }); toast("已保存技能"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const instructionForm = e.target.closest?.("form[data-instruction-form]");
  if (instructionForm) {
    e.preventDefault();
    const data = new FormData(instructionForm);
    const instructions = [...(state.instructions ?? []), { id: "i" + Date.now().toString(36), name: String(data.get("name") ?? ""), text: String(data.get("text") ?? "") }];
    try { await call("PUT", "/api/instructions", { instructions }); toast("已保存指令"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (e.target.id === "add-form") { e.preventDefault(); submitAdd(e.target); return; }
  if (e.target.id === "import-form") {
    e.preventDefault();
    const msg = $("#import-msg");
    if (msg) {
      msg.className = "msg";
      msg.textContent = "正在识别、添加并测试…";
    }
    importError = "";
    try {
      const text = new FormData(e.target).get("text");
      const out = await call("POST", "/api/import", { text });
      importNote = out.summary || "已接上。点这一页的「启动」。";
      importFormOpen = false;
      e.target.querySelector("textarea").value = "";
    } catch (error) {
      importError = error.message;
      importFormOpen = true;
    }
    await refresh(true);
    return;
  }
  const profileFormEl = e.target.closest("form[data-profile-form]");
  if (profileFormEl) {
    e.preventDefault();
    try { await call("POST", "/api/profiles", { name: new FormData(profileFormEl).get("name") }); toast("方案已保存"); profileNaming = false; } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const poolFormEl = e.target.closest("form[data-pool-form]");
  if (poolFormEl) {
    e.preventDefault();
    const f = new FormData(poolFormEl);
    const members = [...f.getAll("members"), ...String(f.get("wild") ?? "").split(/[\s,]+/).filter(Boolean)];
    const weights = {};
    for (const member of members) {
      const raw = Number(f.get("w:" + member));
      if (Number.isFinite(raw) && raw > 0) weights[member] = raw;
    }
    const pace = {};
    for (const member of members) {
      const raw = Number(f.get("p:" + member));
      if (Number.isFinite(raw) && raw > 0) pace[member] = raw;
    }
    const intentLines = String(f.get("intentRules") ?? "").split(/\n/).map(line => {
      const cut = line.indexOf("|");
      if (cut < 0) return null;
      const text = line.slice(0, cut).trim();
      const member = line.slice(cut + 1).trim();
      return text || member ? { text, member } : null;
    }).filter(Boolean);
    const intentJudge = String(f.get("intentJudge") ?? "").trim();
    const intent = intentJudge || intentLines.length ? { judge: intentJudge, rules: intentLines } : null;
    const body = { name: f.get("name"), strategy: f.get("strategy"), pin: f.get("pin") ? "strict" : undefined, members, weights, pace, pattern: String(f.get("pattern") ?? "").trim(), exclusive: String(f.get("exclusive") ?? "").trim(), intent };
    try {
      await call(poolForm?.id ? "PUT" : "POST", poolForm?.id ? `/api/pools/${poolForm.id}` : "/api/pools", body);
      poolForm = null;
      toast("模型池已保存");
    } catch (error) {
      poolForm = { ...poolForm, name: body.name, strategy: body.strategy, pin: body.pin, pattern: body.pattern, exclusive: body.exclusive, wild: String(f.get("wild") ?? ""), members: body.members, weights: body.weights, pace: body.pace, intentJudge: String(f.get("intentJudge") ?? ""), intentRules: String(f.get("intentRules") ?? ""), error: error.message };
    }
    await refresh(true);
    return;
  }
  const runForm = e.target.closest("form[data-task-form]");
  if (runForm) {
    e.preventDefault();
    const f = new FormData(runForm);
    taskNote = "";
    try {
      const agent = taskForm.agent || (() => { try { return localStorage.getItem("es.taskAgent"); } catch { return null; } })() || runForm.querySelector("[data-task-agent]")?.dataset.taskAgent;
      const body = { agent, task: f.get("task"), ...(taskForm.effort ? { effort: taskForm.effort } : {}), ...(f.get("model") ? { model: f.get("model") } : {}), ...(f.get("cwd") ? { cwd: f.get("cwd") } : {}) };
      const r = await call("POST", "/api/tasks", body);
      taskOpenIds.add(r.task.id);
      taskForm.task = "";
    } catch (error) {
      taskNote = `没有派出去：${error.message}`;
    }
    await refresh(true);
    return;
  }
  const modelsDevForm = e.target.closest("form[data-models-dev]");
  if (modelsDevForm) {
    e.preventDefault();
    const dev = String(new FormData(modelsDevForm).get("dev") ?? "").trim();
    try {
      const out = await call("POST", `/api/providers/${modelsDevForm.dataset.modelsDev}/models-dev`, dev ? { dev } : {});
      toast(out.filled?.length ? `已补全 ${out.filled.length} 个模型` : "没有可补的空白项");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const priceForm = e.target.closest("form[data-price-form]");
  if (priceForm) {
    e.preventDefault();
    const f = new FormData(priceForm);
    const num = k => Number(f.get(k) || 0);
    const id = priceForm.closest(".detail")?.dataset.provider;
    try { await call("PUT", `/api/providers/${id}/prices`, { model: priceForm.dataset.priceForm, rates: { input: num("input"), output: num("output"), cacheRead: num("cacheRead"), cacheWrite: 0 } }); toast("已保存价格"); } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const accForm = e.target.closest("form[data-add-account]");
  if (accForm) {
    e.preventDefault();
    try {
      await call("POST", "/api/accounts", { harness: accForm.dataset.addAccount, label: new FormData(accForm).get("label") });
      toast("已添加；点「启动」，第一次在终端里登录一次");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
      const backupForm = e.target.closest("form[data-backup-form]");
  const accProxy = e.target.closest("form[data-acc-proxy]");
  if (accProxy) {
    e.preventDefault();
    try { await call("PATCH", `/api/accounts/${accProxy.dataset.accProxy}`, { proxy: String(new FormData(accProxy).get("proxy") ?? "") }); toast("已保存这个账号的代理"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  if (backupForm) {
    e.preventDefault();
    const passphrase = String(new FormData(backupForm).get("passphrase") ?? "");
    const restore = e.submitter?.dataset?.restore === "1";
    const previewing = e.submitter?.dataset?.preview === "1";
    try {
      if (restore || previewing) {
        const file = backupForm.querySelector("input[name=file]")?.files?.[0];
        if (!file) { toast("先选择备份文件"); return; }
        const backup = JSON.parse(await file.text());
        const out = await call("POST", "/api/backup/restore", { passphrase, backup, ...(previewing ? { preview: true } : {}) });
        const added = out.preview?.providers?.added?.slice(0, 8).join("、") || "没有";
        const removed = out.preview?.providers?.removed?.slice(0, 8).join("、") || "没有";
        const counts = out.preview?.counts ?? {};
        const change = (label, pair) => `${label} ${pair?.[0] ?? 0} → ${pair?.[1] ?? 0}`;
        backupNote = `来源新增：${added}。移除：${removed}。${change("绑定", counts.bindings)}，${change("指令", counts.instructions)}，${change("技能", counts.skills)}，${change("子代理", counts.subagents)}，${change("MCP", counts.mcpServers)}，${change("客户端", counts.clients)}，${change("模型池", counts.pools)}。`;
        toast(previewing ? "这是预览，设置还没改" : "已恢复设置");
        if (!previewing) backupNote += "已经恢复。";
      } else {
        const data = await call("POST", "/api/backup", { passphrase });
        const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "easyswitch-backup.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast("已请求下载备份");
      }
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
const maskForm = e.target.closest("form[data-mask-form]");
  if (maskForm) {
    e.preventDefault();
    const rules = String(new FormData(maskForm).get("rules") ?? "").split(/\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
      const block = line.startsWith("!");
      const redact = !block && line.startsWith("*");
      const find = (block || redact ? line.slice(1) : line).trim();
      return { id: String(index + 1), find, ...(block ? { block: true } : {}), ...(redact ? { redact: true } : {}) };
    });
    try { await call("PUT", "/api/settings", { mask: rules }); toast("已保存脱敏规则"); }
    catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
const proxyForm = e.target.closest("form[data-proxy-form]");
  if (proxyForm) {
    e.preventDefault();
    const id = proxyForm.closest(".detail")?.dataset.provider;
    try {
      await call("PUT", `/api/providers/${id}/proxy`, { proxy: new FormData(proxyForm).get("proxy") });
      toast("已保存代理");
    } catch (error) { toast(error.message); }
    await refresh(true);
    return;
  }
  const form = e.target.closest("form[data-add-key]");
  if (!form) return;
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const id = form.closest(".detail")?.dataset.provider;
  try {
    await call("POST", `/api/providers/${id}/keys`, data);
    toast("已添加 Key，下一次请求开始使用");
  } catch (error) { toast(error.message); }
  await refresh(true);
});
document.addEventListener("keydown", e => { if (e.key === "Escape") closePopover(); });
// "toggle" does not bubble, so listen in the capture phase.
document.addEventListener("toggle", e => {
  const id = e.target?.dataset?.keep;
  if (!id) return;
  if (e.target.open) openDetails.add(id); else openDetails.delete(id);
}, true);
window.addEventListener("resize", () => { if (page === "sessions") drawFlowLines(); if (page === "usage") drawChart(); });

if (PANEL) document.body.classList.add("panel");
if (PANEL) {
  $("#nav").remove();
  $("#refresh").remove();
}
fetch("icons/manifest.json").then(r => r.json()).then(m => { monoIcons = new Set(m.mono); if (state) render(); }).catch(() => {});
applyAddLink();
refresh(true);
setInterval(() => refresh(), 3000);
