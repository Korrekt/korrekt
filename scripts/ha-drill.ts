/**
 * The high-availability drill (docs/admin/operations.md).
 *
 *   bun scripts/ha-drill.ts            # run, then tear the stack down
 *   bun scripts/ha-drill.ts --keep     # leave the stack running for inspection
 *   bun scripts/ha-drill.ts --json     # last line is a machine-readable summary
 *   bun scripts/ha-drill.ts --only webhook,schema   # re-run named steps on a live stack
 *
 * It brings up `compose.ha.yaml` (three app replicas behind one proxy, a three-node
 * store cluster behind the same proxy), then asserts the promises
 * docs/contributor/architecture.md makes:
 *
 *   1. concurrent requests are served by more than one replica;
 *   2. a token and a browser session minted on one replica are accepted by every replica;
 *   3. a merge-queue lease is held by one replica at a time and reclaimed after the TTL
 *      when the holder is killed;
 *   4. a webhook delivery is settled once when its replica is killed mid-flight;
 *   5. a snapshot can be restored into a fresh rqlite node and read back through the API;
 *   6. a replica whose store schema is ahead of its binary refuses to serve;
 *   7. the store's leader can be killed, a new one elected, and writes still land;
 *   8. a write issued during that election is never reported as successful and lost.
 *
 * Every wait is bounded. A failure throws with the step name and what was observed, so a
 * red run says which promise broke rather than "timed out".
 */

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";

const ROOT = new URL("..", import.meta.url).pathname;
const COMPOSE = ["compose", "-f", "compose.yaml", "-f", "compose.ha.yaml"];
const PROJECT = "korrekt-ha";
const NETWORK = `${PROJECT}_default`;
const PROXY = "http://127.0.0.1:18080";
const RECEIVER_PORT = Number(process.env.KORREKT_HA_WEBHOOK_PORT ?? 19_099);
const RECEIVER_URL = `http://host.docker.internal:${RECEIVER_PORT}/hook`;
const SCHEMA_DB_PORT = 14_101;
const RESTORE_DB_PORT = 14_102;
const RESTORE_APP_PORT = 13_000;
const MERGE_TTL_SECONDS = 30;
const DRILL_DIR = join(ROOT, ".ha-drill");
const REPO = "drill/demo";
const ISSUE_TITLE = "HA drill restore probe";
const APP_SERVICES = ["app-1", "app-2", "app-3"] as const;

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const json = args.includes("--json");
/** `--only restore,schema` re-runs named steps against a stack that is already seeded. */
const onlyIndex = args.indexOf("--only");
const only = onlyIndex === -1 ? undefined : (args[onlyIndex + 1] ?? "").split(",").filter(Boolean);

function wanted(name: string): boolean {
  return only === undefined || only.some((needle) => name.includes(needle));
}

interface Step {
  name: string;
  ok: boolean;
  detail: string;
}

class DrillFailure extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
    this.name = "DrillFailure";
  }
}

const steps: Step[] = [];
let current = "start";

function record(name: string, detail: string): void {
  steps.push({ name, ok: true, detail });
  if (!json) console.log(`  ok  ${name} — ${detail}`);
}

function note(message: string): void {
  if (!json) console.log(message);
}

async function step(name: string, run: () => Promise<string>): Promise<void> {
  current = name;
  if (!json) console.log(`\n▸ ${name}`);
  const began = performance.now();
  const detail = await run();
  record(name, `${detail} (${Math.round(performance.now() - began)}ms)`);
}

// ── docker ───────────────────────────────────────────────────────────────────

async function docker(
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

async function must(args: string[], timeoutMs?: number): Promise<string> {
  const result = await docker(args, timeoutMs === undefined ? {} : { timeoutMs });
  if (result.code !== 0) {
    throw new Error(
      `docker ${args.slice(0, 4).join(" ")} exited ${result.code}: ${result.stderr.trim().slice(0, 400)}`,
    );
  }
  return result.stdout.trim();
}

async function containerId(service: string): Promise<string> {
  const id = await must([...COMPOSE, "ps", "-q", service]);
  if (!id) throw new Error(`service ${service} has no container; is the stack up?`);
  return id.split("\n")[0] as string;
}

async function containerIp(service: string): Promise<string> {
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

async function replicaUrl(service: string): Promise<string> {
  return `http://${await containerIp(service)}:3000`;
}

/** Disables the restart policy first: a killing experiment must not self-heal. */
async function killReplica(service: string): Promise<void> {
  const id = await containerId(service);
  await must(["update", "--restart=no", id]);
  await must(["kill", id]);
}

async function expectRunning(name: string): Promise<void> {
  const state = await must(["inspect", "-f", "{{.State.Running}}", name]);
  if (state.trim() !== "true") {
    const logs = await docker(["logs", "--tail", "20", name]);
    throw new DrillFailure(
      current,
      `${name} exited: ${`${logs.stdout}${logs.stderr}`.trim().slice(-400)}`,
    );
  }
}

async function waitFor(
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

// ── http ─────────────────────────────────────────────────────────────────────

interface Answer<T = unknown> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

async function request<T = unknown>(
  url: string,
  init: RequestInit & { token?: string; cookie?: string; timeoutMs?: number } = {},
): Promise<Answer<T>> {
  const { token, cookie, timeoutMs, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (cookie) headers.set("cookie", cookie);
  const response = await fetch(url, {
    ...rest,
    headers,
    signal: AbortSignal.timeout(timeoutMs ?? 15_000),
  });
  const text = await response.text();
  let body: unknown = undefined;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, body: body as T, text, headers: response.headers };
}

function expectStatus<T>(answer: Answer<T>, status: number, what: string): T {
  if (answer.status !== status) {
    throw new DrillFailure(
      current,
      `${what} answered ${answer.status}, expected ${status}: ${answer.text.slice(0, 300)}`,
    );
  }
  return answer.body;
}

// ── store ────────────────────────────────────────────────────────────────────

interface StoreStatus {
  store?: {
    open?: boolean;
    leader?: { node_id?: string };
    nodes?: Array<{ id: string }>;
  };
}

/** The cluster's address from the host: the proxy container, store site only. */
let storeBase: string | undefined;

async function storeAddress(): Promise<string> {
  storeBase ??= `http://${await containerIp("proxy")}:4001`;
  return storeBase;
}

async function readStoreStatus(base: string): Promise<StoreStatus | undefined> {
  try {
    const answer = await request<StoreStatus>(`${base}/status`, { timeoutMs: 5_000 });
    return answer.status === 200 ? answer.body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the leader from `/status`. Every node reports the same `store.leader`, so the
 * answer does not depend on which node the proxy picked.
 */
async function storeLeader(base: string): Promise<string> {
  const status = await readStoreStatus(base);
  const nodeId = status?.store?.leader?.node_id;
  if (!nodeId) {
    throw new DrillFailure(current, `${base}/status named no leader`);
  }
  return nodeId;
}

/** `rqlite-3` for node id 3: the compose service is the unit the drill can kill. */
function storeService(nodeId: string): string {
  return `rqlite-${nodeId}`;
}

/**
 * Kills a store node without letting Docker put it back. A graceful stop lets the node
 * hand over leadership first, which tests the hand-off but not the loss; SIGKILL is the
 * failure the cluster has to elect its way out of.
 */
async function killStoreNode(service: string): Promise<string> {
  const id = await containerId(service);
  await must(["update", "--restart=no", id]);
  await must(["kill", id]);
  await waitFor(
    `${service} to stop`,
    async () => (await must(["inspect", "-f", "{{.State.Running}}", id])) !== "true",
    10_000,
    100,
  );
  return id;
}

/** Starts the killed container again and waits until it is a working follower. */
async function restartStoreNode(id: string, service: string): Promise<string> {
  await must(["start", id]);
  await waitFor(
    `${service} to rejoin the cluster`,
    async () => {
      try {
        const status = await readStoreStatus(`http://${await containerIp(service)}:4001`);
        return status?.store?.open === true && Boolean(status.store.leader?.node_id);
      } catch {
        return false;
      }
    },
    60_000,
    250,
  );
  return service;
}

/** Polls until a leader other than `previous` is reported, and how long it took. */
async function waitForNewLeader(
  base: string,
  previous: string,
  timeoutMs: number,
): Promise<{ nodeId: string; elapsedMs: number }> {
  const began = performance.now();
  let found: string | undefined;
  await waitFor(
    `the store to elect a leader other than node ${previous}`,
    async () => {
      const status = await readStoreStatus(base);
      const leader = status?.store?.leader?.node_id;
      if (leader && leader !== previous) {
        found = leader;
        return true;
      }
      return false;
    },
    timeoutMs,
    100,
  );
  return { nodeId: found as string, elapsedMs: performance.now() - began };
}

async function waitForProxyHealthz(): Promise<number> {
  const began = performance.now();
  await waitFor(
    "a replica to answer /healthz through the proxy",
    async () => {
      try {
        const answer = await request(`${PROXY}/healthz`, {
          headers: { host: "github.localhost" },
          timeoutMs: 3_000,
        });
        return answer.status === 200;
      } catch {
        return false;
      }
    },
    60_000,
    250,
  );
  return performance.now() - began;
}

// ── steps ────────────────────────────────────────────────────────────────────

async function bringUp(): Promise<string> {
  // Build every run unless the caller knows the image is current. The replicas mount
  // src/docs/scripts, but a one-off container below runs the image's own copy of the
  // scripts — and a stale image there checks an older binary against a newer snapshot,
  // which is exactly the failure a drill must not have. Docker's layer cache makes the
  // no-change case a few seconds; `KORREKT_HA_NO_BUILD=1` is the deliberate opt-out.
  const build = process.env.KORREKT_HA_NO_BUILD === "1" ? "--no-build" : "--build";
  await must([...COMPOSE, "up", "-d", build], 600_000);

  // The replicas wait for the store themselves, but waiting here keeps a cluster that
  // failed to form from being reported as "a replica is unhealthy".
  const base = await storeAddress();
  await waitFor(
    "the store cluster to elect a leader with all three voters",
    async () => {
      const status = await readStoreStatus(base);
      return (
        status?.store?.open === true &&
        Boolean(status.store.leader?.node_id) &&
        (status.store.nodes?.length ?? 0) === 3
      );
    },
    120_000,
    500,
  );

  for (const service of APP_SERVICES) {
    await waitFor(
      `${service} to become healthy`,
      async () => {
        try {
          const id = await containerId(service);
          const status = await must([
            "inspect",
            "-f",
            "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
            id,
          ]);
          return status === "healthy";
        } catch {
          return false;
        }
      },
      120_000,
      1_000,
    );
    // A previous run may have disabled the restart policy on a victim.
    await must(["update", "--restart=on-failure:3", await containerId(service)]);
  }
  await waitFor(
    "the proxy to answer",
    async () => {
      try {
        const answer = await request(`${PROXY}/healthz`, {
          headers: { host: "github.localhost" },
          timeoutMs: 3_000,
        });
        return answer.status === 200;
      } catch {
        return false;
      }
    },
    60_000,
    500,
  );
  return "three replicas behind the proxy on 127.0.0.1:18080 and three store voters behind rqlite.cluster:4001";
}

async function proxySpreads(): Promise<string> {
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const answer = await request<{ instance?: string }>(`${PROXY}/healthz`, {
      headers: { host: "github.localhost" },
    });
    const instance = expectStatus(answer, 200, "GET /healthz through the proxy").instance;
    if (instance) seen.add(instance);
  }
  if (seen.size < 3) {
    throw new DrillFailure(
      current,
      `the proxy answered from ${seen.size} replica(s): ${[...seen].join(", ") || "none"}. ` +
        "Round-robin over three healthy upstreams should name all three.",
    );
  }
  return `12 requests through the proxy were answered by ${[...seen].sort().join(", ")}`;
}

interface Seed {
  token: string;
  issueNumber: number;
}

/** Kept so the restore step reads with the token the seed created, not a new one. */
let drillToken: string | undefined;

async function mintToken(service: string): Promise<string> {
  const output = await must([
    ...COMPOSE,
    "exec",
    "-T",
    service,
    "bun",
    "scripts/mint-token.ts",
    "--sub",
    "drill",
    "--login",
    "drill",
    "--groups",
    "korrekt:drill:write",
    "--name",
    "ha-drill",
  ]);
  const token = output.split("\n").find((line) => line.startsWith("k1_"));
  if (!token) throw new Error(`the token script printed no token: ${output.slice(0, 200)}`);
  return token;
}

async function seed(): Promise<Seed> {
  current = "seed a repository and an issue";
  const source = await firstHealthy();
  const token = await mintToken(source);
  drillToken = token;
  const base = await replicaUrl(source);

  const created = await request(`${base}/api/v3/user/repos`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "demo", private: true }),
  });
  if (created.status !== 201 && created.status !== 422) {
    throw new DrillFailure(
      current,
      `creating ${REPO} answered ${created.status}: ${created.text.slice(0, 300)}`,
    );
  }

  const listed = await request<Array<{ number: number; title: string }>>(
    `${base}/api/v3/repos/${REPO}/issues?state=all&per_page=100`,
    { token },
  );
  const issues = expectStatus(listed, 200, `GET issues for ${REPO}`);
  let issueNumber = issues.find((issue) => issue.title === ISSUE_TITLE)?.number;
  if (issueNumber === undefined) {
    const issue = await request<{ number: number }>(`${base}/api/v3/repos/${REPO}/issues`, {
      method: "POST",
      token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: ISSUE_TITLE, body: "Written before the snapshot." }),
    });
    issueNumber = expectStatus(issue, 201, "creating the probe issue").number;
  }
  if (!keep && !json) note(`  (issue #${issueNumber} in ${REPO})`);
  return { token, issueNumber };
}

async function everyReplicaAcceptsCredentials(seed: Seed): Promise<string> {
  const urls = new Map<string, string>();
  for (const service of APP_SERVICES) urls.set(service, await replicaUrl(service));

  for (const [service, base] of urls) {
    const viewer = await request<{ login?: string }>(`${base}/api/v3/user`, { token: seed.token });
    const body = expectStatus(viewer, 200, `${service} reading /user with a token`);
    if (body.login !== "drill") {
      throw new DrillFailure(
        current,
        `${service} answered login ${String(body.login)} for the token`,
      );
    }
  }

  // A browser session is a different credential path: encrypted with the shared secret,
  // so a cookie minted by one replica must open every other.
  const signIn = await request(`${urls.get("app-1")}/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "login=drill&next=/",
    redirect: "manual",
  });
  if (signIn.status !== 303) {
    throw new DrillFailure(
      current,
      `development sign-in answered ${signIn.status}: ${signIn.text.slice(0, 200)}`,
    );
  }
  const setCookie = signIn.headers.getSetCookie().at(0) ?? signIn.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0] ?? "";
  if (!cookie.includes("=")) throw new DrillFailure(current, "sign-in set no session cookie");

  for (const [service, base] of urls) {
    const viewer = await request<{ login?: string }>(`${base}/api/v3/user`, { cookie });
    const body = expectStatus(viewer, 200, `${service} reading /user with app-1's session`);
    if (body.login !== "drill") {
      throw new DrillFailure(
        current,
        `${service} answered login ${String(body.login)} for the session`,
      );
    }
  }

  return `token and app-1's session cookie were accepted by ${[...urls.keys()].join(", ")}`;
}

async function mergeLeaseReclaimed(): Promise<string> {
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

interface Hop {
  guid: string;
  ip: string;
  outcome: "holding" | "aborted" | "answered";
}

async function webhookSettledOnce(seed: Seed): Promise<string> {
  const hops: Hop[] = [];
  const receiver = Bun.serve({
    port: RECEIVER_PORT,
    hostname: "0.0.0.0",
    idleTimeout: 0,
    async fetch(incoming) {
      const guid = incoming.headers.get("x-github-delivery") ?? "unknown";
      const ip = receiver.requestIP(incoming)?.address ?? "";
      await incoming.arrayBuffer().catch(() => undefined);

      // The first attempt is held open so the replica that owns it can be killed
      // mid-flight. A later attempt for the same GUID is the retry, and it is answered.
      if (hops.some((hop) => hop.guid === guid)) {
        hops.push({ guid, ip, outcome: "answered" });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      const hop: Hop = { guid, ip, outcome: "holding" };
      hops.push(hop);
      await new Promise<void>((resolve) => {
        incoming.signal.addEventListener("abort", () => {
          hop.outcome = "aborted";
          resolve();
        });
        // A holder is never answered; if nothing ever aborts this, the step's timeout
        // reports it rather than hanging the drill.
        setTimeout(resolve, 120_000);
      });
      return new Response("held", { status: 200 });
    },
  });

  try {
    const base = await replicaUrl(await firstHealthy());
    const token = seed.token;

    const hooks = await request<Array<{ id: number; config?: { url?: string } }>>(
      `${base}/api/v3/repos/${REPO}/hooks`,
      { token },
    );
    const existing = expectStatus(hooks, 200, "listing webhooks").find(
      (hook) => hook.config?.url === RECEIVER_URL,
    );
    const hookId =
      existing?.id ??
      expectStatus(
        await request<{ id: number }>(`${base}/api/v3/repos/${REPO}/hooks`, {
          method: "POST",
          token,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            config: { url: RECEIVER_URL, content_type: "json" },
            events: ["issues"],
            active: true,
          }),
        }),
        201,
        "creating the webhook",
      ).id;

    // Creating an issue emits an `issues` event, which is queued and drained by a replica.
    const marker = `HA drill webhook ${Date.now()}`;
    expectStatus(
      await request(`${base}/api/v3/repos/${REPO}/issues`, {
        method: "POST",
        token,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: marker, body: "Its delivery is the experiment." }),
      }),
      201,
      "creating the webhook trigger issue",
    );

    await waitFor("the webhook receiver to be contacted", async () => hops.length > 0, 90_000, 250);

    const holderIp = hops[0]?.ip ?? "";
    const owners = await ipOwners();
    const holder = owners.get(holderIp);
    if (!holder) {
      throw new DrillFailure(
        current,
        `the delivery came from ${holderIp}, which is not one of ${APP_SERVICES.join(", ")}`,
      );
    }

    await killReplica(holder);

    await waitFor(
      "the delivery to be retried and answered",
      async () => hops.some((hop) => hop.outcome === "answered"),
      (MERGE_TTL_SECONDS + 120) * 1_000,
      1_000,
    );
    const guid = hops[0]?.guid ?? "unknown";

    // A second successful settlement would be a duplicate delivery.
    await Bun.sleep(20_000);
    if (hops.filter((hop) => hop.outcome === "answered").length !== 1) {
      throw new DrillFailure(current, `the receiver answered ${hops.length} attempts for ${guid}`);
    }

    const alive = await firstHealthy();
    const log = await request<Array<{ guid: string; attempt?: number; status_code: number }>>(
      `${await replicaUrl(alive)}/api/v3/repos/${REPO}/hooks/${hookId}/deliveries?per_page=100`,
      { token },
    );
    const records = expectStatus(log, 200, "reading the delivery log").filter(
      (record) => record.guid === guid,
    );
    const settled = records.filter((record) => record.status_code === 200);
    if (settled.length !== 1) {
      throw new DrillFailure(
        current,
        `delivery ${guid} has ${settled.length} successful records (${records.length} total); ` +
          "exactly one settlement is the promise",
      );
    }

    return (
      `${holder} was killed holding ${guid}; one retry was answered by another replica ` +
      `(attempt ${String(settled[0]?.attempt)}), and the log holds one success`
    );
  } finally {
    receiver.stop(true);
  }
}

async function ipOwners(): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  for (const service of APP_SERVICES) {
    try {
      owners.set(await containerIp(service), service);
    } catch {
      // A replica that is already gone owns no delivery.
    }
  }
  return owners;
}

async function firstHealthy(): Promise<string> {
  for (const service of APP_SERVICES) {
    try {
      const answer = await request(`${await replicaUrl(service)}/healthz`, { timeoutMs: 3_000 });
      if (answer.status === 200) return service;
    } catch {
      // Try the next replica.
    }
  }
  throw new DrillFailure(current, "no replica is healthy");
}

async function restoreIntoFreshCluster(): Promise<string> {
  const source = await firstHealthy();

  // 1. Snapshot the live store from a replica that is still running.
  const backupStarted = Date.now();
  await must([
    ...COMPOSE,
    "exec",
    "-T",
    source,
    "bun",
    "scripts/backup.ts",
    "--out",
    "/data/ha-drill-snapshot",
  ]);
  const snapshotTakenAt = Date.now();
  rmSync(DRILL_DIR, { recursive: true, force: true });
  // The directory must exist and be ours before `docker cp` fills it: otherwise Docker
  // creates both levels as root, and neither the copy nor this run's cleanup can remove
  // it afterwards. Copying the *contents* keeps every later unlink possible.
  const snapshotDir = join(DRILL_DIR, "snapshot");
  mkdirSync(snapshotDir, { recursive: true });
  const id = await containerId(source);
  await must(["cp", `${id}:/data/ha-drill-snapshot/.`, snapshotDir]);

  // 2. A fresh, empty rqlite node. Published on loopback only, for the drill.
  await must(["rm", "-f", "korrekt-ha-drill-restore-db"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-restore-db",
    "--network",
    NETWORK,
    "--network-alias",
    "drill-restore",
    "-p",
    `127.0.0.1:${RESTORE_DB_PORT}:4001`,
    // No `rqlited` and no data directory: the image's entrypoint supplies both, and a
    // positional path would be read as a second argument to it.
    "rqlite/rqlite:10.7.4",
    "-node-id",
    "1",
    "-http-addr",
    "0.0.0.0:4001",
    "-raft-addr",
    "0.0.0.0:4002",
  ]);
  await expectRunning("korrekt-ha-drill-restore-db");
  await waitForLeader(`http://127.0.0.1:${RESTORE_DB_PORT}`);

  // 3. Verify and load the snapshot into it.
  const restored = await docker(
    [
      "run",
      "--rm",
      "--network",
      NETWORK,
      "-v",
      `${snapshotDir}:/snapshot:ro`,
      // The replicas run the checkout; these one-offs must too, or they measure the
      // image's baked copy of the code instead of the tree under test.
      "-v",
      `${ROOT}src:/app/src:ro`,
      "-v",
      `${ROOT}scripts:/app/scripts:ro`,
      "korrekt-ha-app:0.1",
      "bun",
      "scripts/restore.ts",
      "--from",
      "/snapshot",
      "--load",
      `http://drill-restore:4001`,
    ],
    { timeoutMs: 180_000 },
  );
  if (restored.code !== 0) {
    const logs = await docker(["logs", "--tail", "30", "korrekt-ha-drill-restore-db"]);
    throw new DrillFailure(
      current,
      `restore refused or failed: ${restored.stdout.slice(-400)}${restored.stderr.slice(-400)}` +
        `\n--- rqlite log ---\n${`${logs.stdout}${logs.stderr}`.trim().slice(-1200)}`,
    );
  }

  // 4. An app over the restored store, read back through the API.
  await must(["rm", "-f", "korrekt-ha-drill-restore-app"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-restore-app",
    "--network",
    NETWORK,
    "-p",
    `127.0.0.1:${RESTORE_APP_PORT}:3000`,
    "-e",
    "KORREKT_INSTANCE=restore",
    "-e",
    "KORREKT_STORE_URL=http://drill-restore:4001",
    "-e",
    "KORREKT_TOKEN_SECRET=ha-drill-not-a-secret",
    "-e",
    "KORREKT_SESSION_SECRET=ha-drill-not-a-secret",
    "-e",
    "KORREKT_DATA_DIR=/data",
    "-e",
    "KORREKT_PUBLIC_URL=http://github.localhost:18080",
    "-e",
    "KORREKT_API_HOST=api.github.localhost",
    "-e",
    "ENROUTE_GRPC=enroute:50051",
    "-e",
    "ENROUTE_HOOKS_URL=http://proxy/api/enroute/hooks",
    "-e",
    "ENROUTE_HOOK_PUBKEY=/keys/hooks-signing-key.pub.pem",
    "-v",
    `${ROOT}src:/app/src:ro`,
    "-v",
    `${ROOT}scripts:/app/scripts:ro`,
    "-v",
    `${ROOT}docs:/app/docs:ro`,
    "korrekt-ha-app:0.1",
    "bun",
    "src/index.ts",
  ]);
  await expectRunning("korrekt-ha-drill-restore-app");

  const base = `http://127.0.0.1:${RESTORE_APP_PORT}`;
  await waitFor(
    "the restored app to answer /healthz",
    async () => {
      try {
        return (await request(`${base}/healthz`, { timeoutMs: 3_000 })).status === 200;
      } catch {
        return false;
      }
    },
    90_000,
    1_000,
  );

  const token = await seedTokenFromEnvOrMint(source);
  const repo = expectStatus(
    await request<{ full_name?: string }>(`${base}/api/v3/repos/${REPO}`, { token }),
    200,
    `reading ${REPO} from the restored store`,
  );
  if (repo.full_name !== REPO) {
    throw new DrillFailure(current, `the restored store answered ${String(repo.full_name)}`);
  }
  const issues = expectStatus(
    await request<Array<{ title: string }>>(
      `${base}/api/v3/repos/${REPO}/issues?state=all&per_page=100`,
      { token },
    ),
    200,
    "reading issues from the restored store",
  );
  const probe = issues.find((issue) => issue.title === ISSUE_TITLE);
  if (!probe) {
    throw new DrillFailure(current, `the restored store does not contain "${ISSUE_TITLE}"`);
  }

  const restoreMs = Date.now() - snapshotTakenAt;
  return (
    `${REPO} and "${ISSUE_TITLE}" were read back from a fresh rqlite node; ` +
    `snapshot to serving in ${(restoreMs / 1000).toFixed(1)}s`
  );
}

async function seedTokenFromEnvOrMint(source: string): Promise<string> {
  if (drillToken) return drillToken;
  const output = await must([
    ...COMPOSE,
    "exec",
    "-T",
    source,
    "bun",
    "scripts/mint-token.ts",
    "--sub",
    "drill",
    "--login",
    "drill",
    "--groups",
    "korrekt:drill:write",
    "--name",
    "ha-drill-restore",
  ]);
  const token = output.split("\n").find((line) => line.startsWith("k1_"));
  if (!token) throw new DrillFailure(current, "could not mint a token for the restore read");
  return token;
}

async function waitForLeader(base: string): Promise<void> {
  await waitFor(
    `rqlite at ${base} to elect a leader`,
    async () => {
      try {
        const answer = await fetch(`${base}/db/execute`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify([["CREATE TABLE IF NOT EXISTS drill_probe (id INTEGER)"]]),
          signal: AbortSignal.timeout(3_000),
        });
        const body = (await answer.json()) as {
          results?: Array<{ error?: string }>;
          error?: string;
        };
        // An empty result list is `{"results":[],"error":"store not open"}` or a node that
        // is still electing. Only a statement that actually ran means the store is ready.
        return (
          answer.ok &&
          body.error === undefined &&
          Array.isArray(body.results) &&
          body.results.length === 1 &&
          body.results[0]?.error === undefined
        );
      } catch {
        return false;
      }
    },
    90_000,
    500,
  );
}

async function schemaAheadRefuses(): Promise<string> {
  await must(["rm", "-f", "korrekt-ha-drill-schema-db"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-schema-db",
    "--network",
    NETWORK,
    "--network-alias",
    "drill-schema",
    "-p",
    `127.0.0.1:${SCHEMA_DB_PORT}:4001`,
    // No `rqlited` and no data directory: the image's entrypoint supplies both, and a
    // positional path would be read as a second argument to it.
    "rqlite/rqlite:10.7.4",
    "-node-id",
    "1",
    "-http-addr",
    "0.0.0.0:4001",
    "-raft-addr",
    "0.0.0.0:4002",
  ]);
  await expectRunning("korrekt-ha-drill-schema-db");
  const base = `http://127.0.0.1:${SCHEMA_DB_PORT}`;
  await waitForLeader(base);

  // The version that is ahead of the binary is derived, not typed: a hardcoded 7 made
  // this step pass only while the tree was at schema 6, and then fail as a table error
  // instead of the mismatch it is meant to prove.
  const future = EXPECTED_SCHEMA_VERSION + 1;
  const written = await fetch(`${base}/db/execute`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([
      [
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)",
      ],
      [
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${future}, 'from-the-future', 0)`,
      ],
    ]),
    signal: AbortSignal.timeout(10_000),
  });
  if (!written.ok)
    throw new DrillFailure(current, `could not write the future schema: ${written.status}`);

  const app = await docker(
    [
      "run",
      "--rm",
      "--name",
      "korrekt-ha-drill-schema-app",
      "--network",
      NETWORK,
      "-e",
      "KORREKT_STORE_URL=http://drill-schema:4001",
      "-e",
      "KORREKT_DATA_DIR=/data",
      "-v",
      `${ROOT}src:/app/src:ro`,
      "korrekt-ha-app:0.1",
      "bun",
      "src/index.ts",
    ],
    { timeoutMs: 60_000 },
  );

  const output = `${app.stdout}\n${app.stderr}`;
  if (app.code === 0) {
    throw new DrillFailure(current, "a replica ahead of the store exited successfully");
  }
  if (!/refusing to serve/i.test(output) || !new RegExp(`"found":${future}`).test(output)) {
    throw new DrillFailure(
      current,
      `the schema mismatch was not reported as expected: ${output.slice(-400)}`,
    );
  }
  if (/listening/.test(output)) {
    throw new DrillFailure(current, "the replica opened its listener before refusing");
  }
  return `a binary speaking schema ${EXPECTED_SCHEMA_VERSION} against a schema-${future} store exited ${app.code} without listening`;
}

// ── store failover ───────────────────────────────────────────────────────────

/**
 * The statuses that tell a client "the write did not happen, ask again". The app answers
 * 500 for an unhandled store error (`api.onError`), and the proxy can answer 502/504 when
 * a dead upstream never produced a response; all of them are failures the client sees.
 * The promise being checked is not "this is always 503" but "this is never a 2xx for a
 * row that does not exist".
 */
const RETRYABLE_STORE_STATUSES: ReadonlyArray<number> = [500, 502, 503, 504];

async function createIssue(
  token: string,
  title: string,
): Promise<Answer<{ number?: number; title?: string }>> {
  return request(`${PROXY}/api/v3/repos/${REPO}/issues`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json", host: "github.localhost" },
    body: JSON.stringify({ title, body: "Written by the store failover drill." }),
  });
}

async function issuesThroughProxy(
  token: string,
): Promise<Array<{ number: number; title: string }>> {
  return expectStatus(
    await request(`${PROXY}/api/v3/repos/${REPO}/issues?state=all&per_page=100`, {
      token,
      headers: { host: "github.localhost" },
    }),
    200,
    "reading issues through the proxy",
  );
}

/**
 * Issue lists are a weak read: any voter may answer, and a follower can lag the write by
 * an election or a few milliseconds. The drill's assertion is "the row is there", not
 * "this one node had it already", so the read is bounded and repeated rather than a
 * single sample that would make a working cluster look broken.
 */
async function waitForIssues(
  token: string,
  predicate: (rows: Array<{ number: number; title: string }>) => boolean,
  what: string,
): Promise<Array<{ number: number; title: string }>> {
  let latest: Array<{ number: number; title: string }> = [];
  await waitFor(
    what,
    async () => {
      latest = await issuesThroughProxy(token).catch(() => []);
      return predicate(latest);
    },
    30_000,
    250,
  );
  return latest;
}

async function storeLeaderFailover(seed: Seed): Promise<string> {
  const base = await storeAddress();
  const previous = await storeLeader(base);
  const service = storeService(previous);
  const id = await killStoreNode(service);

  // Both promises start at the kill: the election and the app's liveness are the two
  // things a lost leader is allowed to interrupt, and both must recover without a restart.
  const election = waitForNewLeader(base, previous, 30_000);
  const health = waitForProxyHealthz();
  const [{ nodeId: elected, elapsedMs: electionMs }, healthMs] = await Promise.all([
    election,
    health,
  ]);

  const title = `HA drill failover probe ${Date.now()}`;
  const created = await createIssue(seed.token, title);
  const issue = expectStatus(created, 201, "creating an issue after the failover");
  if (typeof issue.number !== "number") {
    throw new DrillFailure(
      current,
      `the created issue carried no number: ${created.text.slice(0, 200)}`,
    );
  }
  await waitForIssues(
    seed.token,
    (rows) => rows.some((row) => row.number === issue.number && row.title === title),
    `issue #${issue.number} to be readable through the proxy`,
  );

  await restartStoreNode(id, service);

  return (
    `node ${previous} was killed; node ${elected} was leader ${Math.round(electionMs)}ms later; ` +
    `the proxy answered /healthz within ${Math.round(healthMs)}ms; issue #${issue.number} was ` +
    `written through the new leader and read back; ${service} rejoined as a follower`
  );
}

async function writeDuringElection(seed: Seed): Promise<string> {
  const base = await storeAddress();
  const previous = await storeLeader(base);
  const service = storeService(previous);
  const id = await killStoreNode(service);

  // The attempt is issued in the window between the kill and the new leader, so it cannot
  // be a write that merely happened to arrive after the cluster healed.
  const title = `HA drill election-window probe ${Date.now()}`;
  const attemptBegan = performance.now();
  const attempt = createIssue(seed.token, title);
  attempt.catch(() => undefined);
  const { nodeId: elected, elapsedMs: electionMs } = await waitForNewLeader(base, previous, 30_000);
  const answered = await attempt;
  const attemptMs = Math.round(performance.now() - attemptBegan);

  const succeeded = answered.status === 201;
  if (!succeeded && !RETRYABLE_STORE_STATUSES.includes(answered.status)) {
    throw new DrillFailure(
      current,
      `a write during the election answered ${answered.status}, which a client cannot tell is ` +
        `retryable: ${answered.text.slice(0, 200)}`,
    );
  }

  const present = (
    succeeded
      ? await waitForIssues(
          seed.token,
          (rows) => rows.some((row) => row.title === title),
          "the write that answered 201 to become readable",
        )
      : await issuesThroughProxy(seed.token)
  ).filter((row) => row.title === title);

  const retried = await createIssue(seed.token, title);
  const retryIssue = expectStatus(retried, 201, "retrying the issue through the new leader");
  const after = await waitForIssues(
    seed.token,
    (rows) => rows.some((row) => row.number === retryIssue.number),
    `the retried issue #${retryIssue.number} to be readable`,
  );
  if (!after.some((row) => row.number === retryIssue.number)) {
    throw new DrillFailure(current, `the retried issue #${retryIssue.number} is not readable`);
  }
  const carrying = after.filter((row) => row.title === title).length;

  await restartStoreNode(id, service);

  const outcome = succeeded
    ? "answered 201 and the row was readable"
    : `answered ${answered.status} after ${attemptMs}ms, so the failure was visible` +
      (present.length > 0 ? " (and the row landed anyway, which is at-least-once)" : "");

  return (
    `node ${previous} was killed; the attempt issued immediately after ${outcome}; node ` +
    `${elected} was leader ${Math.round(electionMs)}ms later; the retry answered 201 and ` +
    `${carrying} row(s) carry the title`
  );
}

// ── teardown ─────────────────────────────────────────────────────────────────

async function cleanUp(): Promise<void> {
  for (const name of [
    "korrekt-ha-drill-restore-app",
    "korrekt-ha-drill-restore-db",
    "korrekt-ha-drill-schema-app",
    "korrekt-ha-drill-schema-db",
  ]) {
    await docker(["rm", "-f", name], { timeoutMs: 60_000 });
  }
  rmSync(DRILL_DIR, { recursive: true, force: true });
  if (!keep) await docker([...COMPOSE, "down", "-v", "--remove-orphans"], { timeoutMs: 180_000 });
}

async function main(): Promise<void> {
  const began = performance.now();
  let failure: unknown;
  try {
    await step("bring up the HA stack", bringUp);
    if (wanted("concurrent requests")) {
      await step("concurrent requests reach more than one replica", proxySpreads);
    }
    const seedData = await seed();
    if (wanted("every replica")) {
      await step("every replica accepts the token and the session", () =>
        everyReplicaAcceptsCredentials(seedData),
      );
    }
    if (wanted("merge lease")) {
      await step("a dead holder's merge lease is reclaimed", mergeLeaseReclaimed);
    }
    if (wanted("webhook")) {
      await step("a killed replica's webhook is settled exactly once", () =>
        webhookSettledOnce(seedData),
      );
    }
    if (wanted("snapshot restores")) {
      await step("a snapshot restores into a fresh cluster", restoreIntoFreshCluster);
    }
    if (wanted("schema")) {
      await step("a replica behind the store schema refuses to serve", schemaAheadRefuses);
    }
    // Last, because a store node is restarted and put back: earlier steps deserve a whole
    // cluster, and a broken failover is easier to read when nothing after it can confuse it.
    if (wanted("failover")) {
      await step("the store's leader is lost and writes continue", () =>
        storeLeaderFailover(seedData),
      );
      await step("a write during the election is not silently lost", () =>
        writeDuringElection(seedData),
      );
    }
  } catch (error) {
    failure = error;
  } finally {
    try {
      await cleanUp();
    } catch (error) {
      if (!failure) failure = error;
    }
  }

  const elapsed = Math.round(performance.now() - began);
  if (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    steps.push({ name: current, ok: false, detail: message });
    if (json) {
      console.log(JSON.stringify({ ok: false, elapsedMs: elapsed, steps }));
    } else {
      console.error(`\n✗ ${current}\n  ${message}`);
    }
    process.exit(1);
  }

  if (json) {
    console.log(JSON.stringify({ ok: true, elapsedMs: elapsed, steps }));
  } else {
    console.log(`\n✓ HA drill passed in ${(elapsed / 1000).toFixed(1)}s`);
  }
}

await main();
