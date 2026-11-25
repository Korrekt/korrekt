import type { Actor, MirrorRecord, MirrorRefSpec } from "../../../store/types";

import {
  parseCredentials,
  parseInterval,
  parseUpstream,
  type MirrorInput,
  type Parsed,
} from "./parse";
import { MAX_PUSH_REFS } from "./types";

/**
 * A push mirror's configuration (0048).
 *
 * Sealing is asynchronous, so this parser is too. Everything destructive is refused
 * rather than accepted and normalised: a direction change in place, a ref list that is
 * absent or names a wildcard, a source that would delete a remote ref, and `force`
 * without an explicit acknowledgement.
 */
export async function parsePushMirrorInput(
  body: Record<string, unknown>,
  existing: MirrorRecord | undefined,
  actor: Actor,
  now: number,
  seal?: (plaintext: string) => Promise<string | undefined>,
): Promise<MirrorInput> {
  if (existing && (existing.direction ?? "pull") !== "push") {
    return {
      message:
        "This repository already has a pull mirror. Remove it before configuring a push " +
        "mirror: changing direction in place would silently invert which side is the " +
        "source of truth.",
    };
  }
  if (body.direction !== undefined && body.direction !== "push") {
    return { message: 'direction must be "push" for this configuration.' };
  }
  if (
    body.prefixes !== undefined &&
    body.prefixes !== null &&
    !(Array.isArray(body.prefixes) && body.prefixes.length === 0)
  ) {
    return {
      message:
        "A push mirror names refs, not prefixes: prefixes would select a moving set of " +
        "refs, and what leaves this repository must be explicit.",
    };
  }

  const upstream = parseUpstream(body.upstream === undefined ? existing?.upstream : body.upstream);
  if ("error" in upstream) return { message: upstream.error };

  const refs = parsePushRefs(body.refs === undefined ? existing?.refs : body.refs);
  if ("error" in refs) return { message: refs.error };

  const interval = parseInterval(
    body.interval_seconds === undefined ? existing?.intervalSeconds : body.interval_seconds,
  );
  if ("error" in interval) return { message: interval.error };

  let force = existing?.force === true;
  if (body.force !== undefined) {
    if (typeof body.force !== "boolean") {
      return { message: "force must be true or false." };
    }
    force = body.force;
    // Turning force on discards whatever only the remote holds. A field that is easy to
    // send by accident must not be the only thing standing between a mirror and that.
    if (force && body.acknowledge_force !== true) {
      return {
        message:
          "force discards commits the remote holds and this repository does not. Send " +
          "acknowledge_force: true with force: true to confirm.",
      };
    }
  }

  let credentialsCiphertext: string | undefined = existing?.credentialsCiphertext;
  if (body.credentials !== undefined) {
    if (body.credentials === null) {
      credentialsCiphertext = undefined;
    } else {
      const parsed = parseCredentials(body.credentials);
      if ("error" in parsed) return { message: parsed.error };
      if (!seal) {
        return {
          message:
            "Credential encryption is not configured, so a push-mirror credential " +
            "cannot be stored. Refusing rather than keeping it in plaintext.",
        };
      }
      const sealed = await seal(JSON.stringify(parsed.value));
      if (!sealed) {
        return {
          message:
            "Credential encryption is not configured, so a push-mirror credential " +
            "cannot be stored. Refusing rather than keeping it in plaintext.",
        };
      }
      credentialsCiphertext = sealed;
    }
  }

  return {
    mirror: {
      upstream: upstream.value,
      direction: "push",
      prefixes: [],
      refs: refs.value,
      force,
      intervalSeconds: interval.value,
      ...(credentialsCiphertext ? { credentialsCiphertext } : {}),
      createdBy: existing?.createdBy ?? actor,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
  };
}

function parsePushRefs(value: unknown): Parsed<MirrorRefSpec[]> {
  if (!Array.isArray(value)) {
    return {
      error: 'A push mirror needs an explicit refs list, for example ["refs/heads/main"].',
    };
  }

  const refs: MirrorRefSpec[] = [];
  const destinations = new Set<string>();

  for (const entry of value) {
    let source: unknown;
    let destination: unknown;
    if (typeof entry === "string") {
      source = entry;
    } else if (typeof entry === "object" && entry !== null) {
      const record = entry as Record<string, unknown>;
      source = record.source;
      destination = record.destination;
    } else {
      return { error: "Every ref must be a name or { source, destination }." };
    }

    if (typeof source !== "string" || source.trim() === "") {
      // An empty source is the contract's delete form. A mirror pushes content.
      return {
        error:
          "A ref needs a source. An empty source would delete a ref on the remote, " +
          "which a mirror configuration may not do.",
      };
    }
    const checkedSource = checkRefName(source, "source");
    if ("error" in checkedSource) return { error: checkedSource.error };

    let checkedDestination = checkedSource.value;
    if (destination !== undefined) {
      if (typeof destination !== "string") {
        return { error: "A destination must be a ref name." };
      }
      const checked = checkRefName(destination, "destination");
      if ("error" in checked) return { error: checked.error };
      checkedDestination = checked.value;
    }

    if (destinations.has(checkedDestination)) {
      return {
        error: `Two refs would move ${checkedDestination}; a destination may appear once.`,
      };
    }
    destinations.add(checkedDestination);
    refs.push({
      source: checkedSource.value,
      ...(checkedDestination !== checkedSource.value ? { destination: checkedDestination } : {}),
    });
  }

  if (refs.length === 0) {
    return { error: "A push mirror needs at least one ref; an empty list pushes nothing." };
  }
  if (refs.length > MAX_PUSH_REFS) {
    return { error: `At most ${MAX_PUSH_REFS} refs.` };
  }
  return { value: refs };
}

function checkRefName(value: string, role: string): Parsed<string> {
  const ref = value.trim();
  if (!ref.startsWith("refs/") || ref.length <= "refs/".length) {
    return {
      error: `The ${role} "${value}" must be fully qualified, for example refs/heads/main.`,
    };
  }
  if (ref.includes("*") || ref.includes("..") || !/^refs\/[A-Za-z0-9._/-]+$/.test(ref)) {
    return { error: `The ${role} "${value}" is not a valid ref name.` };
  }
  return { value: ref };
}
