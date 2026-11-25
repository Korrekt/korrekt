import { COMPOSE, DrillFailure, MERGE_TTL_SECONDS, REPO, ROOT, current } from "./config";
import { docker, killReplica } from "./docker";

export async function mergeLeaseReclaimed(): Promise<string> {
  const pullNumber = 1;
  const holdArgs = [
    ...COMPOSE,
    "exec",
    "-T",
    "app-1",
    "bun",
    "scripts/ha-lease-holder.ts",
    "--key",
    REPO,
    "--pull",
    String(pullNumber),
    "--owner",
    "replica-a",
    "--ttl",
    String(MERGE_TTL_SECONDS),
    "--hold",
  ];

  const holder = Bun.spawn(["docker", ...holdArgs], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const holderReader = holder.stdout.getReader();
  const held = await readJsonLine(holderReader, 60_000);
  if (held?.claimed !== true) {
    holder.kill("SIGKILL");
    throw new DrillFailure(current, `app-1 did not claim the merge lease: ${JSON.stringify(held)}`);
  }

  const contenderArgs = withService(
    holdArgs.filter((argument) => argument !== "--hold"),
    "app-1",
    "app-2",
  );
  const contender = await docker(contenderArgs, { timeoutMs: 60_000 });
  const refused = parseJsonLine(contender.stdout);
  if (contender.code !== 0 || refused?.claimed !== false) {
    holder.kill("SIGKILL");
    throw new DrillFailure(
      current,
      `app-2 claimed a lease app-1 was holding: ${contender.stdout}${contender.stderr}`,
    );
  }

  // The holder dies with its replica. Its lease is not released, which is the point.
  await killReplica("app-1");
  await holder.exited.catch(() => 0);
  holderReader.releaseLock();

  await Bun.sleep((MERGE_TTL_SECONDS + 3) * 1_000);

  const reclaim = await docker(withService(contenderArgs, "app-2", "app-3"), {
    timeoutMs: 60_000,
  });
  const claimed = parseJsonLine(reclaim.stdout);
  const expectedAttempt = Number(held.attempts) + 1;
  if (
    reclaim.code !== 0 ||
    claimed?.claimed !== true ||
    claimed?.id !== held.id ||
    claimed?.attempts !== expectedAttempt
  ) {
    throw new DrillFailure(
      current,
      `app-3 did not reclaim app-1's expired lease (expected ${String(held.id)} attempt ` +
        `${expectedAttempt}): ${reclaim.stdout}${reclaim.stderr}`,
    );
  }

  return (
    `app-1 held ${String(held.id)}, app-2 was refused, app-1 was killed, app-3 ` +
    `reclaimed the same row at attempt ${expectedAttempt} after the ${MERGE_TTL_SECONDS}s TTL`
  );
}

/** `docker compose exec` names its service twice in an argument list; swap exactly one. */
function withService(args: string[], from: string, to: string): string[] {
  let replaced = false;
  return args.map((value) => {
    if (replaced || value !== from) return value;
    replaced = true;
    return to;
  });
}

function parseJsonLine(text: string): Record<string, unknown> | undefined {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // A container start-up line; keep looking.
    }
  }
  return undefined;
}

async function readJsonLine(
  reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> },
  timeoutMs: number,
): Promise<Record<string, unknown> | undefined> {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const next = await Promise.race([
      reader.read(),
      Bun.sleep(deadline - Date.now()).then(() => ({ done: true as const, value: undefined })),
    ]);
    if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
    const parsed = parseJsonLine(buffer);
    if (parsed) return parsed;
  }
  return undefined;
}
