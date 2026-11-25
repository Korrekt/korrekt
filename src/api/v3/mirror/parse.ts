import type { MirrorCredentials, MirrorRecord } from "../../../store/types";

import {
  DEFAULT_INTERVAL_SECONDS,
  DEFAULT_PREFIXES,
  MAX_INTERVAL_SECONDS,
  MAX_PREFIXES,
  MIN_INTERVAL_SECONDS,
} from "./types";

export type MirrorInput =
  { mirror: Omit<MirrorRecord, "lastRun" | "consecutiveFailures"> } | { message: string };

/** A check that either produced the value or the sentence explaining the refusal. */
export type Parsed<T> = { value: T } | { error: string };

export function parseUpstream(value: unknown): Parsed<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      error: "An upstream URL is required, for example https://github.com/acme/widgets.git.",
    };
  }
  const raw = value.trim();

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      error:
        "The upstream must be an absolute URL, for example https://github.com/acme/widgets.git.",
    };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { error: "The upstream must be an http(s) URL: Enroute speaks smart HTTP to a remote." };
  }
  if (!url.hostname) return { error: "The upstream URL has no host." };
  // The URL is returned by the API, so a password in it would be a credential we promise
  // never to return. Credentials go in `credentials`, which has its own shape.
  if (url.username || url.password) {
    return {
      error:
        "Put the credentials in the credentials field, not in the upstream URL: " +
        "the URL is returned by the API.",
    };
  }
  return { value: raw };
}

export function parsePrefixes(value: unknown): Parsed<string[]> {
  if (!Array.isArray(value)) {
    return { error: `Prefixes must be a list such as ${DEFAULT_PREFIXES.join(", ")}.` };
  }

  const prefixes: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return { error: "Every prefix must be a string." };
    const prefix = entry.trim().replace(/\s+/g, "");
    // Enroute refuses an empty prefix list and a prefix outside `refs/`, so the same rules
    // hold here: a configuration that can never fetch is refused where it is typed.
    if (!prefix.startsWith("refs/") || prefix.length <= "refs/".length) {
      return { error: `Prefix "${entry}" must start with refs/, for example refs/heads/.` };
    }
    if (prefix.includes("..") || !/^refs\/[A-Za-z0-9._/-]+$/.test(prefix)) {
      return { error: `Prefix "${entry}" is not a valid ref prefix.` };
    }
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }

  if (prefixes.length === 0) {
    return { error: "At least one prefix is required: an empty list would mean every ref." };
  }
  if (prefixes.length > MAX_PREFIXES) return { error: `At most ${MAX_PREFIXES} prefixes.` };
  return { value: prefixes };
}

export function parseInterval(value: unknown): Parsed<number> {
  if (value === undefined) return { value: DEFAULT_INTERVAL_SECONDS };
  const seconds = typeof value === "string" ? Number(value) : value;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || !Number.isInteger(seconds)) {
    return { error: "The interval must be a whole number of seconds." };
  }
  if (seconds < MIN_INTERVAL_SECONDS || seconds > MAX_INTERVAL_SECONDS) {
    return {
      error:
        `The interval must be between ${MIN_INTERVAL_SECONDS} seconds and ` +
        `${MAX_INTERVAL_SECONDS} seconds (seven days).`,
    };
  }
  return { value: seconds };
}

export function parseCredentials(value: unknown): Parsed<MirrorCredentials> {
  if (typeof value !== "object" || value === null) {
    return { error: "Credentials must be an object." };
  }
  const input = value as Record<string, unknown>;

  if (typeof input.token === "string") {
    if (input.token === "") return { error: "A bearer token cannot be empty." };
    return { value: { kind: "bearer", token: input.token } };
  }

  if (typeof input.password === "string") {
    if (input.password === "") return { error: "A password cannot be empty." };
    const username = typeof input.username === "string" ? input.username : "";
    return { value: { kind: "basic", username, password: input.password } };
  }

  return {
    error:
      "Credentials are { username, password } for basic auth, or { token } for a bearer token.",
  };
}
