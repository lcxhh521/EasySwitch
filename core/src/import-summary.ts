export function describeImport(input: {
  name: string;
  models: string[];
  hasKey: boolean;
  probe: "pass" | "fail" | "none";
  attached: Array<"codex" | "claude">;
}): string {
  const names = input.attached.map(id => id === "codex" ? "ChatGPT" : "Claude Code");
  const only = input.models.length === 1 ? input.models[0] : "";
  const added = `已添加「${input.name}」` + (input.models.length ? `，读到 ${input.models.length} 个模型` : "，还没读到模型");
  const probe = !input.hasKey ? "没有 Key，还没测试" : input.probe === "pass" ? "测试通过" : input.probe === "fail" ? "测试有没过的项，到来源页看" : "";
  const next = names.length && only
    ? `${names.join("和")} 会用 ${only}。回到 Agent 页点启动`
    : names.length
      ? `${names.join("和")} 已经接上。回到 Agent 页选个模型再启动`
      : only
        ? `回到 Agent 页，点「用 ${only} 启动」`
        : input.models.length
          ? "回到 Agent 页选一个模型再启动"
          : "到来源页确认地址和 Key";
  return [added, probe, next].filter(Boolean).join("。") + "。";
}
