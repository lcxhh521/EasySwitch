/**
 * Some clients accept a model ref with exactly one slash. A catalog id
 * `<provider>/<model>` is written with `~` in place of every `/`, and the
 * gateway reads the first `~` back as the provider boundary.
 */
export function flatModelId(id: string): string {
  return id.replaceAll("/", "~");
}

/** Restore the provider slash. Later tildes stay; a catalog lookup owns those. */
export function unflatModelId(id: string): string {
  if (id.includes("/") || !id.includes("~")) return id;
  const at = id.indexOf("~");
  return `${id.slice(0, at)}/${id.slice(at + 1)}`;
}
