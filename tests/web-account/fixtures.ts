import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";
import { createWeb, type WebDeps } from "../../src/web/index";

/**
 * The account surfaces added with 0086 and 0087: the signature badge on a commit, the page
 * that registers the key that makes it appear, and the list of people a person blocked.
 */

export const NOW = 1_700_000_000;
export const SHA = "a".repeat(40);

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const REPO = {
  id: 1,
  name: "widgets",
  full_name: "acme/widgets",
  private: false,
  default_branch: "main",
  permissions: { admin: true, push: true, pull: true },
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function fixture(
  options: {
    verification?: { verified: boolean; reason: string; signature: string | null };
    gpgKeys?: Array<Record<string, unknown>>;
    sshKeys?: Array<Record<string, unknown>>;
    /** Logins the viewer has blocked (0087). */
    blocked?: string[];
    fail?: (path: string, method: string) => boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-keys-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  const meta: RepositoryMeta = {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "",
    homepage: "",
    topics: [],
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  store.repositories.put(meta, 0);

  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  const deps: ApiDeps = {
    enroute: {} as EnrouteClient,
    store,
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const verification = options.verification ?? {
    verified: false,
    reason: "unsigned",
    signature: null,
  };

  const api = {
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (options.fail?.(url.pathname, request.method)) {
        return jsonResponse({ message: "That key is not a key." }, 422);
      }
      if (request.method !== "GET") {
        writes.push({
          method: request.method,
          path: url.pathname,
          body: request.body ? await request.json().catch(() => undefined) : undefined,
        });
        return jsonResponse({ id: 7 }, request.method === "DELETE" ? 204 : 201);
      }
      if (url.pathname === "/repos/acme/widgets") return jsonResponse(REPO);
      if (url.pathname === "/user/gpg_keys") return jsonResponse(options.gpgKeys ?? []);
      if (url.pathname === "/user/blocked_summary") {
        return jsonResponse({ blocked: options.blocked ?? [], blocked_by: [] });
      }
      if (url.pathname.startsWith("/user/blocks/")) {
        return (options.blocked ?? []).includes(url.pathname.split("/").pop() ?? "")
          ? new Response(null, { status: 204 })
          : jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.pathname === "/users/dana") {
        return jsonResponse({ login: "dana", name: "Dana", followers: 0, following: 0 });
      }
      if (url.pathname === "/users/dana/repos") return jsonResponse([]);
      if (url.pathname === "/user/ssh_signing_keys") return jsonResponse(options.sshKeys ?? []);
      if (url.pathname === `/repos/acme/widgets/commits/${SHA}`) {
        return jsonResponse({
          sha: SHA,
          commit: {
            message: "A signed commit\n",
            author: {
              name: "Octo Cat",
              email: "octocat@example.com",
              date: "2023-11-14T00:00:00Z",
            },
            verification,
          },
          files: [],
        });
      }
      if (url.pathname === `/repos/acme/widgets/commits/${SHA}.diff`) {
        return new Response("", { status: 200 });
      }
      if (url.pathname === "/repos/acme/widgets/commits") {
        return jsonResponse([
          {
            sha: SHA,
            commit: {
              message: "A signed commit\n",
              author: {
                name: "Octo Cat",
                email: "octocat@example.com",
                date: "2023-11-14T00:00:00Z",
              },
              verification,
            },
          },
        ]);
      }
      if (url.pathname === "/repos/acme/widgets/branches") {
        return jsonResponse([{ name: "main", commit: { sha: SHA } }]);
      }
      return jsonResponse({ message: "Not Found" }, 404);
    },
  } as unknown as WebDeps["api"];

  const web = createWeb({
    api,
    deps,
    session,
    sessionSecret: "session-secret",
    tokenSecret: "test-secret",
    publicUrl: "http://github.localhost",
    now: () => NOW,
  });

  async function signedIn(): Promise<string> {
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"] },
      NOW,
    );
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  return { web, writes, signedIn };
}

export const SIGNED = {
  verified: true,
  reason: "valid",
  signature: "-----BEGIN PGP SIGNATURE-----\nabc\n-----END PGP SIGNATURE-----",
};
