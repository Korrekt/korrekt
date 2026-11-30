/**
 * One container, four processes, and the one thing a container has to get right:
 * a signal that stops all of them.
 *
 * A child that exits on its own is restarted with a backoff, because a single crash
 * while the volume settles should not take the forge down. A service that keeps
 * failing stops the container instead, so the orchestrator sees it and the last logs
 * are the reason, rather than a loop nobody is told about.
 */

import type { Logger } from "../src/lib/logger";

export interface Service {
  name: string;
  cmd: string[];
  env: Record<string, string | undefined>;
}

interface Entry {
  service: Service;
  proc?: Bun.Subprocess;
  restarts: number[];
  timer?: ReturnType<typeof setTimeout>;
}

export interface Supervisor {
  start(service: Service): void;
  stop(): Promise<void>;
  /** Resolves with the code the container should exit with. */
  done: Promise<number>;
}

export function createSupervisor(options: {
  log: Logger;
  restartLimit?: number;
  restartWindowMs?: number;
  graceMs?: number;
}): Supervisor {
  const log = options.log;
  const restartLimit = options.restartLimit ?? 5;
  const restartWindowMs = options.restartWindowMs ?? 10 * 60_000;
  const graceMs = options.graceMs ?? 8_000;

  const entries: Entry[] = [];
  let stopping = false;
  let exitCode = 0;
  let finish: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  function launch(entry: Entry): void {
    const { name, cmd, env } = entry.service;
    const proc = Bun.spawn(cmd, {
      env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    entry.proc = proc;
    log.info("started", { service: name, pid: proc.pid });
    proc.exited.then(
      (code) => exited(entry, code),
      (error: unknown) => exited(entry, -1, error),
    );
  }

  function exited(entry: Entry, code: number, error?: unknown): void {
    entry.proc = undefined;
    if (stopping) return;

    log.error("service exited", {
      service: entry.service.name,
      code,
      ...(error === undefined ? {} : { error: String(error) }),
    });

    const now = Date.now();
    entry.restarts = entry.restarts.filter((at) => now - at < restartWindowMs);
    entry.restarts.push(now);
    if (entry.restarts.length > restartLimit) {
      log.error("a service keeps failing; stopping the container", {
        service: entry.service.name,
        restarts: entry.restarts.length,
        windowMinutes: Math.round(restartWindowMs / 60_000),
      });
      void shutdown(code === 0 ? 1 : code);
      return;
    }

    const delayMs = Math.min(30_000, 1000 * 2 ** (entry.restarts.length - 1));
    log.warn("restarting the service", { service: entry.service.name, delayMs });
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (!stopping) launch(entry);
    }, delayMs);
  }

  async function shutdown(code: number): Promise<void> {
    if (stopping) return;
    stopping = true;
    exitCode = code;

    for (const entry of entries) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = undefined;
    }

    const procs = entries
      .map((entry) => entry.proc)
      .filter((proc): proc is Bun.Subprocess => proc !== undefined);

    log.info("stopping", { services: procs.length });
    for (const proc of procs) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Already gone; the exit handler has run or is about to.
      }
    }

    const force = setTimeout(() => {
      for (const proc of procs) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Nothing left to kill.
        }
      }
    }, graceMs);

    await Promise.all(procs.map((proc) => proc.exited.catch(() => 0)));
    clearTimeout(force);
    log.info("stopped", { code: exitCode });
    finish(exitCode);
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void shutdown(0));
  }

  return {
    start(service) {
      const entry: Entry = { service, restarts: [] };
      entries.push(entry);
      launch(entry);
    },
    stop: () => shutdown(0),
    done,
  };
}
