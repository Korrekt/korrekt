import type { SessionService } from "../src/auth/session";
import type { Store } from "../src/store/types";

/**
 * A signed-in browser, without a sign-in route.
 *
 * The product has no development sign-in any more (0074): a session starts at a
 * provider, a passkey, or a one-time code. A test that needs "someone is signed in"
 * therefore mints the cookie the way `startSession` does and records the browser row the
 * settings page reads, rather than reproducing a ceremony it is not testing.
 */
export async function signIn(
  input: { session: SessionService; store: Store; now: () => number },
  who: {
    login?: string;
    sub?: string;
    groups?: string[];
    userAgent?: string;
    ip?: string;
  } = {},
): Promise<string> {
  const login = who.login ?? "octocat";
  const sub = who.sub ?? "user-1";
  const groups = who.groups ?? ["korrekt:acme:write"];
  const at = input.now();
  const jti = crypto.randomUUID();
  const token = await input.session.issue({ sub, login, groups, jti }, at);
  if (!token) throw new Error("the session service is not enabled");

  await input.store.sessions.put(
    {
      id: jti,
      version: 1,
      login,
      createdAt: at,
      lastSeenAt: at,
      ...(who.userAgent ? { userAgent: who.userAgent.slice(0, 200) } : {}),
      ...(who.ip ? { ip: who.ip } : {}),
    },
    0,
  );

  return `korrekt_session=${token}`;
}
