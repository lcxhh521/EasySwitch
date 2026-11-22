// No navigation, clipboard reads, persistent storage or links rendered as anchors.
"use strict";
let configLinkOpen = false;
let configLinkPending = "";
let configLinkNotice = "";
let configLinkPreview = null;
let configLinkGeneration = 0;
let previewedLink = "";
const linkProtocolNames = {chat:"OpenAI Chat",responses:"OpenAI Responses",messages:"Anthropic Messages",gemini:"Google Gemini"};

function revokeConfigLink(previewId) {
  if (typeof previewId !== "string") return;
  void call("POST", "/api/config-link/cancel", {previewId}).catch(() => {});
}
function resetConfigLink(open) {
  configLinkGeneration++;
  if (configLinkPending !== "commit") revokeConfigLink(configLinkPreview?.previewId);
  configLinkOpen = open; configLinkPending = ""; configLinkPreview = null; previewedLink = ""; configLinkNotice = "";
}
function preserveConfigLinkInputs(main) {
  if (!configLinkOpen || configLinkPending) return () => {};
  const generation = configLinkGeneration;
  // Temporarily retain the DOM input across unrelated render, never interpolate secrets into HTML.
  const values = ["[data-config-link-value]", "[data-config-link-key]"].map(selector => [selector, main.querySelector(selector)?.value]);
  return () => {
    if (!configLinkOpen || configLinkPending || generation !== configLinkGeneration) return;
    for (const [selector, value] of values) {
      const input = main.querySelector(selector);
      if (input && typeof value === "string") input.value = value;
    }
  };
}
function configLinkCard() {
  if (!configLinkOpen) return "";
  const preview = configLinkPreview;
  return `<section class="card form provider-import-panel" aria-label="粘贴配置链接">
    <p class="hint">直接粘贴 Magpie 的自定义 API 配置链接（也支持其 HTTPS 片段版）。不会打开链接、联系来源或检测模型。只接收不含凭据的 API 基础地址（Key 请单独填写或放在链接的 key 参数中）。预设、头像、自动目录、跨域及不兼容的独立地址不导入。</p>
    ${configLinkNotice ? `<p class="msg" role="status">${esc(configLinkNotice)}</p>` : ""}
    ${preview ? `<form method="post" autocomplete="off" data-config-link-confirm><div class="row"><b>${esc(preview.name)}</b>
      ${preview.endpoints.map(item => `<div class="sub">${esc(linkProtocolNames[item.protocol])} · ${esc(item.url)}</div>`).join("")}
      <div class="hint">模型：${preview.models.length ? preview.models.map(esc).join("、") : "未指定，保存后可手动补充"}。</div>
      ${preview.keyIncluded ? '<p class="hint">链接已附带 API Key，不显示其内容。</p>' : '<label>此链接未附带 API Key，请填写 <input type="password" data-config-link-key maxlength="4096" autocomplete="off" spellcheck="false" required></label>'}
      <p class="hint">保存后仍然关闭，不会绑定客户端或改动现有来源。只有在以后开启并使用时，凭据和请求才会发往相应地址。</p></div>
      ${configLinkPending === "commit" ? '<p class="hint">切换页面不会取消已开始的保存。</p>' : ""}
      <div class="controls"><button class="btn" type="submit" ${configLinkPending ? "disabled" : ""}>${configLinkPending ? "正在保存…" : "确认保存为关闭来源"}</button>
      <button class="btn secondary" type="button" data-config-link-start-over ${configLinkPending ? "disabled" : ""}>重新粘贴</button></div></form>`
      : `<form method="post" autocomplete="off" data-config-link-preview><label>配置链接 <input type="password" data-config-link-value maxlength="16384" autocomplete="off" spellcheck="false" required ${configLinkPending ? "disabled" : ""}></label>
      <button class="btn secondary" type="submit" ${configLinkPending ? "disabled" : ""}>${configLinkPending ? "正在预览…" : "预览链接"}</button></form>`}
    </section>`;
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => {
  if (!configLinkOpen) return;
  for (const selector of ["[data-config-link-value]", "[data-config-link-key]"]) {
    const input = document.querySelector(selector);
    if (input) input.value = "";
  }
  resetConfigLink(true);
  render();
});
document.addEventListener("click", event => {
  if (!event.target.closest?.("[data-config-link-start-over]") || !configLinkOpen || configLinkPending) return;
  event.preventDefault(); event.stopImmediatePropagation();
  resetConfigLink(true); render(); document.querySelector("[data-config-link-value]")?.focus();
});
document.addEventListener("submit", async event => {
  const preview = event.target.matches?.("[data-config-link-preview]");
  const confirm = event.target.matches?.("[data-config-link-confirm]");
  if (!preview && !confirm) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (!configLinkOpen || configLinkPending || (confirm && !configLinkPreview)) return;
  const input = event.target.querySelector(preview ? "[data-config-link-value]" : "[data-config-link-key]");
  if ((preview || !configLinkPreview?.keyIncluded) && !input?.value) return;
  const generation = configLinkGeneration;
  const body = preview ? {link:input.value} : {previewId:configLinkPreview.previewId, link:previewedLink, ...(input ? {apiKey:input.value} : {})};
  if (input) input.value = "";
  configLinkPending = preview ? "preview" : "commit"; configLinkNotice = "";
  if (confirm) previewedLink = "";
  render();
  let saved = false;
  let focus;
  try {
    const result = await call("POST", preview ? "/api/config-link/preview" : "/api/config-link/commit", body);
    if (generation !== configLinkGeneration) { if (preview) revokeConfigLink(result?.previewId); return; }
    if (preview) {
      if (typeof result?.previewId !== "string" || typeof result.name !== "string" || !Array.isArray(result.models) || !Array.isArray(result.endpoints)
          || !result.endpoints.length || !result.endpoints.every(e => e && Object.hasOwn(linkProtocolNames, e.protocol) && typeof e.url === "string")
          || typeof result.keyIncluded !== "boolean") throw new Error("invalid preview");
      configLinkPreview = result; previewedLink = body.link;
      focus = result.keyIncluded ? "[data-config-link-confirm] button[type=submit]" : "[data-config-link-key]";
    } else {
      if (typeof result?.providerId === "string") { configLinkNotice = "已保存为关闭来源。请核对配置后再决定是否开启。"; saved = true; }
      else if (result?.rolledBack === true) configLinkNotice = "保存失败，本次新增已回滚。重新粘贴可重试。";
      else configLinkNotice = "保存或清理结果未确认。请先核对来源列表和钥匙串，再决定是否重试。";
      configLinkPreview = null;
      focus = "[data-config-link-value]";
    }
  } catch (error) {
    if (generation !== configLinkGeneration) return;
    if (confirm) {
      revokeConfigLink(configLinkPreview?.previewId); configLinkPreview = null;
      configLinkNotice = error?.status === 409 ? "预览已经失效，请重新粘贴并预览。" : error?.status === 400 ? "API Key 不支持，请核对后重新粘贴并预览。" : "未确认保存结果。请先核对来源列表和钥匙串，避免重复导入。";
    } else configLinkNotice = error?.status === 400 ? "格式或参数不支持。请核对链接、地址和 API Key 后重新粘贴。" : "暂时无法预览，请稍后重试。";
    focus = "[data-config-link-value]";
  } finally {
    body.link = "";
    if (Object.hasOwn(body, "apiKey")) body.apiKey = "";
    if (generation === configLinkGeneration) {
      configLinkPending = ""; render();
      const target = focus ? document.querySelector(focus) : null;
      target?.focus();
      if (saved) { try { await refresh(true); } catch { /* Saved result already verified. */ } }
    }
  }
});
