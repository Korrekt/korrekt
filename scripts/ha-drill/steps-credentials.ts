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
