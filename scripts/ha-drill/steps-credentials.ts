import {
  APP_SERVICES,
  COMPOSE,
  DrillFailure,
  ISSUE_TITLE,
  REPO,
  current,
  json,
  keep,
  note,
  setCurrent,
} from "./config";
import { createSessionService } from "../../src/auth/session";
import { must, replicaUrl } from "./docker";
import { expectStatus, firstHealthy, request } from "./http";

export interface Seed {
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

export async function seed(): Promise<Seed> {
  setCurrent("seed a repository and an issue");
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

export async function everyReplicaAcceptsCredentials(seed: Seed): Promise<string> {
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
  // so a cookie minted by one replica must open every other. There is no development
  // sign-in route to call (0074): a session starts at a provider, a passkey or a
  // one-time code. The drill knows the cluster's session secret, so it mints the cookie
  // the way `startSession` does, rather than reproducing a ceremony it is not testing.
  const session = createSessionService({
    secret: process.env.KORREKT_SESSION_SECRET ?? "ha-drill-not-a-secret",
    publicUrl: process.env.KORREKT_PUBLIC_URL ?? "http://github.localhost:18080",
  });
  const token = await session.issue(
    { sub: "drill", login: "drill", groups: ["korrekt:drill:write"] },
    Math.floor(Date.now() / 1000),
  );
  if (!token) throw new DrillFailure(current, "the session service is not configured");
  const cookie = `korrekt_session=${token}`;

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

export async function seedTokenFromEnvOrMint(source: string): Promise<string> {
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
