import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { IdentityError } from "../../identity/service";
import { LoginPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";

export function registerLoginCredentials(web: Hono, rt: WebRuntime): void {
  const { deps, safeNext, startSession, notePerson, identityService, readJsonBody, localClaims } =
    rt;
  web.post("/login/passkey/options", async (c) => {
    const body = await readJsonBody(c);
    const login = typeof body.login === "string" ? body.login.trim().slice(0, 80) : "";
    try {
      const result = await identityService().beginPasskeyAssertion(login || undefined);
      return c.json(result);
    } catch (error) {
      if (error instanceof IdentityError) {
        return c.json({ message: "The passkey could not be started." }, 400);
      }
      throw error;
    }
  });

  web.post("/login/passkey", async (c) => {
    const body = await readJsonBody(c);
    const challengeId = typeof body.challengeId === "string" ? body.challengeId : "";
    const credential = body.credential;
    if (!challengeId || !credential) {
      return c.json({ message: "challengeId and credential are required." }, 422);
    }
    try {
      const result = await identityService().finishPasskeyAssertion({
        challengeId,
        credential: credential as never,
      });
      const claims = await localClaims(result.login);
      const token = await startSession(c, claims);
      if (!token) return c.json({ message: "Sessions are not configured." }, 500);
      await notePerson(result.login);
      // Ordered before the cookie, as the API's version is: a sign-in that cannot be
      // recorded leaves the browser signed out (0038).
      await auditWeb(c, deps, {
        action: "session.login",
        claims,
        detail: { method: "passkey" },
      });
      c.header("Set-Cookie", deps.session.cookie(token));
      return c.json({ login: result.login });
    } catch (error) {
      if (error instanceof IdentityError) {
        return c.json({ message: "That passkey was not accepted." }, 401);
      }
      throw error;
    }
  });

  /**
   * Redeem a one-time code. The code was minted by a device that is already signed in
   * (short lifetime) or by an administrator (a day), and it is spent by this call. No
   * code is ever sent by mail, so there is no "request one" step: a person without a
   * code asks a device or an administrator for one.
   */
  web.post("/login/code", async (c) => {
    const form = await c.req.parseBody();
    const login = String(form.login ?? "").trim();
    const code = String(form.code ?? "").trim();
    const next = safeNext(String(form.next ?? ""));

    const retry = (error: string) =>
      c.render(<LoginPage passkey codeLogin={login} error={error} next={next} />, {
        title: "Sign in",
        viewer: null,
        bare: true,
      });

    if (!login || !code) return retry("A login and a one-time code are required.");

    let who: string;
    let method: "admin" | "device";
    try {
      const redeemed = await identityService().redeemSignInCode({ login, code });
      who = redeemed.login;
      method = redeemed.method;
    } catch (error) {
      if (!(error instanceof IdentityError)) throw error;
      return retry("That code is wrong, has expired, or was already used.");
    }

    const claims = await localClaims(who);
    const token = await startSession(c, claims);
    if (!token) return retry("Sessions are not configured on this instance.");
    await notePerson(who);
    await auditWeb(c, deps, {
      action: "session.login",
      claims,
      detail: { method: `sign_in_code_${method}` },
    });
    c.header("Set-Cookie", deps.session.cookie(token));
    return c.redirect(next ?? "/", 303);
  });
}
