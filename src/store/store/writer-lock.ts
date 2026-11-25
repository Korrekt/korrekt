import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class WriterLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriterLockError";
  }
}

/**
 * One process, one writer (D7). A second process would interleave appends and
 * corrupt the projection, so refuse to start rather than discover it later.
 */
export function processStart(pid: number): string | undefined {
  // Linux exposes the start time as field 22 of /proc/<pid>/stat. A PID is
  // reused across container restarts, so the PID alone is not a liveness
  // proof; the pair is.
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close === -1) return undefined;
    return stat.slice(close + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

export function acquireWriterLock(dataDir: string): () => void {
  const file = join(dataDir, "LOCK");
  const start = processStart(process.pid) ?? "unknown";
  const identity = `${process.pid}:${start}`;

  if (existsSync(file)) {
    const existing = readFileSync(file, "utf8").trim();
    const [rawPid, rawStart] = existing.split(":");
    const pid = Number(rawPid);
    let alive = false;

    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        alive = processStart(pid) === rawStart;
      } catch (failure) {
        // EPERM means the process exists but belongs to someone else.
        alive =
          (failure as NodeJS.ErrnoException).code === "EPERM"
            ? processStart(pid) === rawStart
            : false;
      }
    }

    if (alive) {
      throw new WriterLockError(
        `${file} belongs to live process ${existing}; Korrekt allows exactly one writer`,
      );
    }

    // A stale lock from a crash or a previous container. The identity is gone.
    unlinkSync(file);
  }

  writeFileSync(file, `${identity}\n`);

  return () => {
    try {
      if (readFileSync(file, "utf8").trim() === identity) unlinkSync(file);
    } catch {
      // Already gone. Nothing to do.
    }
  };
}
