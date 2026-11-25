import { COMPOSE, DrillFailure, NETWORK, ROOT, current } from "./config";

// ── docker ───────────────────────────────────────────────────────────────────

export async function docker(
  args: string[],
  options: { timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(["docker", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 120_000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export async function must(args: string[], timeoutMs?: number): Promise<string> {
  const result = await docker(args, timeoutMs === undefined ? {} : { timeoutMs });
  if (result.code !== 0) {
    throw new Error(
      `docker ${args.slice(0, 4).join(" ")} exited ${result.code}: ${result.stderr.trim().slice(0, 400)}`,
    );
  }
  return result.stdout.trim();
}

export async function containerId(service: string): Promise<string> {
  const id = await must([...COMPOSE, "ps", "-q", service]);
  if (!id) throw new Error(`service ${service} has no container; is the stack up?`);
  return id.split("\n")[0] as string;
}

export async function containerIp(service: string): Promise<string> {
  const id = await containerId(service);
  const address = await must([
    "inspect",
    "-f",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
    id,
  ]);
  const ip = address.split(/\s+/).find((value) => value !== "");
  if (!ip) throw new Error(`${service} has no address on ${NETWORK}`);
  return ip;
}

export async function replicaUrl(service: string): Promise<string> {
  return `http://${await containerIp(service)}:3000`;
}

/** Disables the restart policy first: a killing experiment must not self-heal. */
export async function killReplica(service: string): Promise<void> {
  const id = await containerId(service);
  await must(["update", "--restart=no", id]);
  await must(["kill", id]);
}

export async function expectRunning(name: string): Promise<void> {
  const state = await must(["inspect", "-f", "{{.State.Running}}", name]);
  if (state.trim() !== "true") {
    const logs = await docker(["logs", "--tail", "20", name]);
    throw new DrillFailure(
      current,
      `${name} exited: ${`${logs.stdout}${logs.stderr}`.trim().slice(-400)}`,
    );
  }
}

export async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) {
      throw new DrillFailure(current, `${what} did not happen within ${timeoutMs}ms`);
    }
    await Bun.sleep(intervalMs);
  }
}
