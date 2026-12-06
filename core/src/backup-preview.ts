function names(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const name = (item as { name?: unknown }).name;
    return typeof name === "string" && name ? [name] : [];
  });
}

function count(list: unknown): number {
  return Array.isArray(list) ? list.length : 0;
}

/** Names and counts only. No addresses, rules, hashes, or token text. */
export function previewBackup(current: Record<string, unknown>, next: Record<string, unknown>) {
  const currentNames = names(current.providers);
  const nextNames = names(next.providers);
  const currentSet = new Set(currentNames);
  const nextSet = new Set(nextNames);
  const pair = (key: string): [number, number] => [count(current[key]), count(next[key])];
  return {
    providers: {
      added: nextNames.filter(name => !currentSet.has(name)),
      removed: currentNames.filter(name => !nextSet.has(name)),
    },
    counts: {
      bindings: pair("bindings"),
      instructions: pair("instructions"),
      skills: pair("skills"),
      subagents: pair("subagents"),
      mcpServers: pair("mcpServers"),
      clients: pair("clients"),
      pools: pair("pools"),
    },
  };
}
