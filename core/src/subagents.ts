import type { Store } from "./store.ts";

/** Role text added to an augmented request. Nothing here is written into an agent directory. */
export function subagentBlock(store: Store, harness: string): string {
  const byId = new Map(store.subagents().map(item => [item.id, item]));
  const agents = (store.prefs(harness).subagentIds ?? []).flatMap(id => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  if (!agents.length) return "";
  const body = agents.map(item => `# ${item.name}\n${item.description}\n\n${item.text.trim()}`).join("\n\n");
  return [
    "EasySwitch subagents for this augmented request. Follow one only when the request matches its description. These roles are not written into the agent's own files.",
    body,
  ].join("\n\n");
}
