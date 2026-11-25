import type { Stage4 } from "./chain";
import { browserClaims } from "../../api/v3/identity";
import { identityFor } from "../../identity/registry";
import { clientIp } from "../../lib/audit";
import { log } from "../../lib/logger";
import type { WebContext } from "./types";

export function sessionRuntime(rt: Stage4) {
  const { deps } = rt;
  /**
   * Issues a session and records the browser it belongs to (D24's jti is the key). The
   * record is what makes "sign out everywhere" possible: without it, a stolen cookie can
   * only be revoked by rotating the signing secret.
   */
  async function startSession(
    c: WebContext,
    claims: {
      sub: string;
      login: string;
      name?: string;
      email?: string;
      groups: string[];
    },
  ): Promise<string | undefined> {
    const jti = crypto.randomUUID();
    const token = await deps.session.issue({ ...claims, jti }, deps.now());
    if (!token) return undefined;

    try {
      await deps.deps.store.sessions.put(
        {
          id: jti,
          version: 1,
          login: claims.login,
          createdAt: deps.now(),
          lastSeenAt: deps.now(),
          ...(c.req.header("user-agent")
            ? { userAgent: c.req.header("user-agent")!.slice(0, 200) }
            : {}),
          ...(clientIp({ get: (name) => c.req.header(name) })
            ? { ip: clientIp({ get: (name) => c.req.header(name) }) }
            : {}),
        },
        0,
      );
    } catch (error) {
      log.warn("could not record the session", { error });
    }
    return token;
  }

  /**
   * The first sign-in is what makes a person exist as a row Korrekt can name: a roster
   * picker, an audit actor and a notification recipient all need one (D36). An existing
   * profile is never touched — the person's own edits win over whatever the IdP says.
   */
  async function notePerson(login: string, name?: string, email?: string): Promise<void> {
    // Some tests mount the web layer without a store; a profile row is never worth a 500.
    const users = deps.deps?.store?.users;
    if (!login || !users || (await users.has(login))) return;
    try {
      await users.put(
        {
          id: login,
          version: 1,
          login,
          ...(name ? { displayName: name.slice(0, 80) } : {}),
          ...(email ? { email: email.slice(0, 200) } : {}),
          updatedAt: deps.now(),
        },
        0,
      );
    } catch (error) {
      // A profile row is a convenience; a duplicate insert must never block a sign-in.
      log.warn("could not record the signed-in person", { login, error });
    }
  }

  // ── Email codes and passkeys (D36) ─────────────────────────────────────────
  // Both ceremonies live in the identity service, so there is exactly one verifier and
  // one set of challenges. They are called here rather than over HTTP because the API
  // router authenticates every path it serves, and `authorize`-signed challenges are for
  // people who have no credential yet.

  const identityService = () => identityFor(deps.deps.store);

  /** A ceremony body, which the browser sends as JSON and a test may send as a form. */
  const readJsonBody = async (c: WebContext): Promise<Record<string, unknown>> => {
    if ((c.req.header("content-type") ?? "").includes("application/json")) {
      try {
        return (await c.req.json()) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    try {
      return (await c.req.parseBody()) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  /** The claims a local sign-in carries: the profile, plus the groups Korrekt owns. */
  async function localClaims(login: string) {
    return await browserClaims(deps.deps, login, `local:${login}`);
  }

  // ── OAuth device flow (D34) ────────────────────────────────────────────────
  // `gh auth login --hostname` speaks exactly these two endpoints, the way it does
  // against a GHES instance. They are unauthenticated by design: the credential is the
  // code, and a token is only handed to a client whose code a signed-in person approved.

  const readDeviceBody = async (c: WebContext): Promise<Record<string, unknown>> => {
    const type = c.req.header("content-type") ?? "";
    if (type.includes("application/json")) {
      try {
        return (await c.req.json()) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    try {
      return (await c.req.parseBody()) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  async function pruneDeviceCodes(): Promise<void> {
    const cutoff = deps.now() - 3_600;
    for (const record of await deps.deps.store.deviceCodes.list()) {
      if (record.expiresAt < cutoff) {
        await deps.deps.store.deviceCodes.delete(record.id, record.version);
      }
    }
  }

  return {
    startSession,
    notePerson,
    identityService,
    readJsonBody,
    localClaims,
    readDeviceBody,
    pruneDeviceCodes,
  };
}

export type SessionRuntime = ReturnType<typeof sessionRuntime>;
