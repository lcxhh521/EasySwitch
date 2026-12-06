import type { Store } from "./store.ts";

/** Text added to an augmented request. Nothing here is written into an agent directory. */
export function skillBlock(store: Store, harness: string): string {
  const byId = new Map(store.skills().map(item => [item.id, item]));
  const skills = (store.prefs(harness).skillIds ?? []).flatMap(id => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  if (!skills.length) return "";
  const body = skills.map(item => `# ${item.name}\n${item.description}\n\n${item.text.trim()}`).join("\n\n");
  return [
    "EasySwitch skills for this augmented request. Use a skill only when the request matches its description. These skills are not written into the agent's own files.",
    body,
  ].join("\n\n");
}
