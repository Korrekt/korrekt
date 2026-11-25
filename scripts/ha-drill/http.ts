import { APP_SERVICES, DrillFailure, PROXY, current } from "./config";
import { containerIp, replicaUrl, waitFor } from "./docker";

// ── http ─────────────────────────────────────────────────────────────────────

export interface Answer<T = unknown> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export async function request<T = unknown>(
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

export function expectStatus<T>(answer: Answer<T>, status: number, what: string): T {
  if (answer.status !== status) {
    throw new DrillFailure(
      current,
      `${what} answered ${answer.status}, expected ${status}: ${answer.text.slice(0, 300)}`,
    );
  }
  return answer.body;
}

export async function waitForProxyHealthz(): Promise<number> {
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

export async function ipOwners(): Promise<Map<string, string>> {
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

export async function firstHealthy(): Promise<string> {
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
