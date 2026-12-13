export function describeImport(input: {
  name: string;
  models: string[];
  hasKey: boolean;
  probe: "pass" | "fail" | "none";
  attached: Array<"codex" | "claude">;
  boundModel?: string;
}): string {
  const names = input.attached.map(id => id === "codex" ? "ChatGPT" : "Claude Code");
  const chosen = input.boundModel || (input.models.length === 1 ? input.models[0] : "");
  const added = `已添加「${input.name}」` + (input.models.length ? `，读到 ${input.models.length} 个模型` : "，还没读到模型");
  const probe = !input.hasKey ? "没有 Key，还没测试" : input.probe === "pass" ? "测试通过" : input.probe === "fail" ? "测试有没过的项，到来源页看" : "";
  const next = names.length
    ? `${names.join("和")} 会用 ${chosen || "刚才接上的模型"}。点这一页的「启动」`
    : chosen
      ? `点「用 ${chosen} 启动」`
      : input.models.length
        ? "选一个模型，再点「启动」"
        : "到来源页确认地址和 Key";
  return [added, probe, next].filter(Boolean).join("。") + "。";
}
