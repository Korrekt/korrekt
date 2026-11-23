/**
 * Author mapping for an import (0068).
 *
 * A source login becomes a Korrekt login only when the operator's map says so. There is
 * deliberately no fallback by login, email or display name: a same-looking login can be
 * a different person, and the source APIs usually hide the address. An unmapped author
 * is reported, and the record is not imported.
 */

import { readFile } from "node:fs/promises";

import type { Actor } from "../store/types";

export class AuthorMapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorMapError";
  }
}

export type AuthorMap = Map<string, string>;

/** A Korrekt login as the rest of the product writes it. A slash here becomes a broken URL. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `{ "source-login": "korrekt-login" }`, keys matched case-insensitively. */
export async function loadAuthorMap(path: string): Promise<AuthorMap> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    throw new AuthorMapError(
      `--users ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AuthorMapError(`--users ${path} is not JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AuthorMapError(`--users ${path} must be an object of source login to Korrekt login`);
  }

  const map: AuthorMap = new Map();
  for (const [from, to] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof to !== "string" || to.trim() === "") {
      throw new AuthorMapError(`--users ${path}: "${from}" must map to a non-empty login`);
    }
    const login = to.trim();
    if (!LOGIN.test(login)) {
      throw new AuthorMapError(
        `--users ${path}: "${from}" maps to "${login}", which is not a login`,
      );
    }
    map.set(from.trim().toLowerCase(), login);
  }
  return map;
}

/**
 * The actor an imported record carries.
 *
 * The subject is namespaced by the source so it is visibly not the subject this
 * deployment's identity provider issues. The review gate compares logins, so the mapped
 * login is what matters for authorship and self-review.
 */
export function importedActor(sourceBase: string, sourceLogin: string, login: string): Actor {
  return { sub: `import:${sourceBase}:${sourceLogin}`, login };
}
