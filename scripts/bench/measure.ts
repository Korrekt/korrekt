import { createApp } from "../../src/app";
import { mintToken } from "../../src/enroute/hooks/token";
import { windowStart } from "../../src/store/api-usage";
import type { ApiUsageStore } from "../../src/store/types";

import { NOW } from "./constants";
import { type Options } from "./options";

// ---------------------------------------------------------------------------
// Measurement

export interface Scenario {
  name: string;
  /** A request path, or a function for a read that is not an HTTP route. */
  run: () => Promise<{ status: number; detail: string }>;
  /** One sample only: the read is cold by definition and cannot be repeated. */
  cold?: boolean;
}

/** A usage store that allows every request, so the harness measures routes, not budgets. */
export function unlimitedUsage(): ApiUsageStore {
  const answered = (input: { limit: number; now: number; windowSeconds: number }, used: number) => {
    const start = windowStart(input.now, input.windowSeconds);
    return {
      limit: input.limit,
      used,
      remaining: input.limit - used,
      reset: start + input.windowSeconds,
      windowStart: start,
      allowed: true,
    };
  };
  return {
    async charge(input) {
      return answered(input, 1);
    },
    async peek(input) {
      return answered(input, 0);
    },
  };
}

export const TOKEN_SECRET = "bench-secret";

const TOKEN = mintToken(
  {
    sub: "user-1",
    login: "octocat",
    name: "Octo Cat",
    groups: ["korrekt:bench:write"],
    exp: NOW + 86_400,
    iat: NOW,
    jti: "bench-token",
  },
  TOKEN_SECRET,
);

export function request(
  app: ReturnType<typeof createApp>,
  path: string,
): () => Promise<{ status: number; detail: string }> {
  return async () => {
    const response = await app.request(path, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const text = await response.text();
    let detail = "";
    if (response.ok) {
      try {
        const body = JSON.parse(text) as { total_count?: number; items?: unknown[] };
        if (typeof body.total_count === "number") detail = `${body.total_count} matched`;
        else if (Array.isArray(body.items)) detail = `${body.items.length} items`;
        else if (Array.isArray(body)) detail = `${body.length} items`;
      } catch {
        detail = `${text.length} bytes`;
      }
    }
    return { status: response.status, detail };
  };
}

function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((left, right) => left - right);
  if (sorted.length === 1) return sorted[0] as number;
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  const value =
    (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (rank - low);
  return value;
}

export interface Result {
  name: string;
  samples: number[];
  limited: boolean;
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  detail: string;
  cold: boolean;
}

export async function measure(scenario: Scenario, options: Options): Promise<Result> {
  const samples: number[] = [];
  let detail = "";
  let limited = false;
  const total = scenario.cold ? 1 : options.iterations;
  const warmup = scenario.cold ? 0 : options.warmup;

  for (let index = 0; index < warmup; index += 1) {
    const at = performance.now();
    const answer = await scenario.run();
    if (answer.status !== 200) throw new Error(`${scenario.name}: ${answer.status}`);
    // A slow route costs minutes per call. A second warmup would double the run and
    // tell a reader nothing; one is enough to include the first-read cost honestly.
    if (performance.now() - at > options.maxSampleMs / 2) break;
  }

  const started = performance.now();
  for (let index = 0; index < total; index += 1) {
    const at = performance.now();
    const answer = await scenario.run();
    const elapsed = performance.now() - at;
    if (answer.status !== 200) throw new Error(`${scenario.name}: HTTP ${answer.status}`);
    detail = answer.detail;
    samples.push(elapsed);
    // One request this slow is the finding. Five would take an hour and change no
    // decision; `n` in the table says how many samples back the percentiles.
    if (!scenario.cold && elapsed > options.maxSampleMs) {
      limited = true;
      break;
    }
    if (!scenario.cold && samples.length >= 5 && performance.now() - started > options.budgetMs) {
      limited = true;
      break;
    }
  }

  return {
    name: scenario.name,
    samples,
    limited,
    n: samples.length,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: Math.max(...samples),
    detail,
    cold: scenario.cold === true,
  };
}

export function round(value: number): number {
  return Math.round(value * 10) / 10;
}
