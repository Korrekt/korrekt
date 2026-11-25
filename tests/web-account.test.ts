import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import type { RepositoryMeta } from "../src/store/types";
import { createWeb, type WebDeps } from "../src/web/index";

/**
 * The account surfaces added with 0086 and 0087: the signature badge on a commit, the page
 * that registers the key that makes it appear, and the list of people a person blocked.
 */

const NOW = 1_700_000_000;
const SHA = "a".repeat(40);

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const REPO = {
  id: 1,
  name: "widgets",
  full_name: "acme/widgets",
  private: false,
  default_branch: "main",
  permissions: { admin: true, push: true, pull: true },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function fixture(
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

const SIGNED = {
  verified: true,
  reason: "valid",
  signature: "-----BEGIN PGP SIGNATURE-----\nabc\n-----END PGP SIGNATURE-----",
};

describe("a signature in the web tier (0086)", () => {
  test("a verified commit says so on its page and in the history", async () => {
    const { web, signedIn } = fixture({ verification: SIGNED });
    const cookie = await signedIn();
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie } })
    ).text();
    expect(page).toContain("Verified");

    const history = await (
      await web.request("/acme/widgets/commits/main", { headers: { cookie } })
    ).text();
    expect(history).toContain("Verified");
  });

  test("an unsigned commit carries no badge at all", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie } })
    ).text();
    expect(page).not.toContain("Verified");
    expect(page).not.toContain("Unverified");
  });

  test("a signature that does not verify says so", async () => {
    const { web, signedIn } = fixture({
      verification: { verified: false, reason: "invalid", signature: SIGNED.signature },
    });
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Unverified");
  });
});

describe("the signing keys page (0086)", () => {
  test("lists both formats and offers a form for each", async () => {
    const { web, signedIn } = fixture({
      gpgKeys: [
        {
          id: 11,
          key_id: "C73CF988C014AADE",
          fingerprint: "C6C4CC393B1AA790DF79DCEBC73CF988C014AADE",
          emails: [{ email: "signer@example.com" }],
          created_at: "2023-11-14T00:00:00Z",
        },
      ],
      sshKeys: [
        {
          id: 12,
          key: "ssh-ed25519 AAAA you@host",
          title: "Laptop",
          created_at: "2023-11-14T00:00:00Z",
        },
      ],
    });
    const page = await (
      await web.request("/settings/keys", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("C6C4CC393B1AA790DF79DCEBC73CF988C014AADE");
    expect(page).toContain("signer@example.com");
    expect(page).toContain("Laptop");
    expect(page).toContain('action="/settings/keys/gpg"');
    expect(page).toContain('action="/settings/keys/ssh"');
    expect(page).toContain('action="/settings/keys/gpg/11/delete"');
  });

  test("a posted key reaches the API, and a refusal comes back to the page", async () => {
    const { web, writes, signedIn } = fixture();
    const cookie = await signedIn();
    const form = { cookie, "content-type": "application/x-www-form-urlencoded" };

    const added = await web.request("/settings/keys/ssh", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ key: "ssh-ed25519 AAAA you@host", title: "Laptop" }).toString(),
    });
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/settings/keys?status=added");
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/user/ssh_signing_keys",
        body: { key: "ssh-ed25519 AAAA you@host", title: "Laptop" },
      },
    ]);

    const refused = fixture({ fail: (path, method) => method === "POST" });
    const refusal = await refused.web.request("/settings/keys/gpg", {
      method: "POST",
      headers: {
        cookie: await refused.signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ armored_key: "nope" }).toString(),
    });
    expect(refusal.status).toBe(303);
    expect(refusal.headers.get("location")).toContain("error=That%20key%20is%20not%20a%20key.");
  });
});

describe("blocking in the web tier (0087)", () => {
  test("the settings page lists who is blocked and can unblock", async () => {
    const { web, writes, signedIn } = fixture({
      blocked: ["dana"],
    });
    const cookie = await signedIn();
    const page = await (await web.request("/settings/blocks", { headers: { cookie } })).text();
    expect(page).toContain("@dana");
    expect(page).toContain('action="/settings/blocks/dana/remove"');
    expect(page).toContain('action="/settings/blocks"');

    const unblocked = await web.request("/settings/blocks/dana/remove", {
      method: "POST",
      headers: { cookie },
    });
    expect(unblocked.status).toBe(303);
    expect(writes).toEqual([{ method: "DELETE", path: "/user/blocks/dana", body: undefined }]);
  });

  test("a blocked profile offers Unblock instead of Follow", async () => {
    const { web, signedIn } = fixture({ blocked: ["dana"] });
    const cookie = await signedIn();
    const page = await (await web.request("/users/dana", { headers: { cookie } })).text();
    expect(page).toContain("Unblock");
    expect(page).not.toContain('action="/users/dana/follow"');
  });
});
