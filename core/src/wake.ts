import { spawn, type ChildProcess } from "node:child_process";

/** Keeps this Mac from idle sleep while EasySwitch is running. Nothing else is started. */
let child: ChildProcess | undefined;

export function wakeRunning(): boolean {
  return Boolean(child && child.exitCode === null && !child.killed);
}

export function syncWake(on: boolean, spec: { command: string; args: string[] } = { command: "/usr/bin/caffeinate", args: ["-i"] }): void {
  if (!on) {
    stopWake();
    return;
  }
  if (wakeRunning()) return;
  try {
    const next = spawn(spec.command, spec.args, { stdio: "ignore" });
    child = next;
    next.on("exit", () => {
      if (child === next) child = undefined;
    });
  } catch {
    child = undefined;
  }
}

export function stopWake(): void {
  const current = child;
  child = undefined;
  if (current && current.exitCode === null) current.kill();
}
