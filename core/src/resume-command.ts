/**
 * A command that starts the same augmented session again.
 * It does not resume a native transcript and never includes a token or key.
 */

const HARNESS = /^[a-z0-9-]{1,40}$/;
const MODEL = /^[A-Za-z0-9._-]{1,40}\/[A-Za-z0-9._:*-]{1,80}$/;

export function resumeCommand(harness: string | undefined, model: string | undefined): string | undefined {
  if (!harness || !model || !HARNESS.test(harness) || !MODEL.test(model)) return undefined;
  return `es ${harness} -m ${model}`;
}
