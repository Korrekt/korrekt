import type { Actor, MirrorCredentials, MirrorRecord } from "../../../store/types";

import {
  parseCredentials,
  parseInterval,
  parsePrefixes,
  parseUpstream,
  type MirrorInput,
} from "./parse";
import { DEFAULT_PREFIXES } from "./types";

/**
 * What a request asked for, checked. An omitted field keeps what is configured; `null`
 * clears it. That distinction is what lets an operator change the interval without retyping
 * a token nobody can read back.
 */
export function parseMirrorInput(
  body: Record<string, unknown>,
  existing: MirrorRecord | undefined,
  actor: Actor,
  now: number,
): MirrorInput {
  if (existing?.direction === "push") {
    return {
      message:
        "This repository has a push mirror. Remove it before configuring a pull mirror: " +
        "changing direction in place would invert which side is the source of truth.",
    };
  }
  if (body.direction !== undefined && body.direction !== "pull") {
    return { message: 'direction must be "pull" or "push".' };
  }
  if (body.refs !== undefined) {
    return {
      message:
        "refs describes a push mirror. Set direction to push, or omit refs: a pull " +
        "mirror names prefixes.",
    };
  }
  if (body.force !== undefined) {
    return {
      message:
        "force describes a push mirror. A pull mirror never overwrites the upstream, so " +
        "the setting would do nothing.",
    };
  }

  const upstream = parseUpstream(body.upstream === undefined ? existing?.upstream : body.upstream);
  if ("error" in upstream) return { message: upstream.error };

  const prefixes = parsePrefixes(
    body.prefixes === undefined ? (existing?.prefixes ?? DEFAULT_PREFIXES) : body.prefixes,
  );
  if ("error" in prefixes) return { message: prefixes.error };

  const interval = parseInterval(
    body.interval_seconds === undefined ? existing?.intervalSeconds : body.interval_seconds,
  );
  if ("error" in interval) return { message: interval.error };

  let credentials: MirrorCredentials | undefined = existing?.credentials;
  if (body.credentials !== undefined) {
    if (body.credentials === null) {
      credentials = undefined;
    } else {
      const parsed = parseCredentials(body.credentials);
      if ("error" in parsed) return { message: parsed.error };
      credentials = parsed.value;
    }
  }

  return {
    mirror: {
      upstream: upstream.value,
      prefixes: prefixes.value,
      intervalSeconds: interval.value,
      ...(credentials ? { credentials } : {}),
      createdBy: existing?.createdBy ?? actor,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
  };
}
