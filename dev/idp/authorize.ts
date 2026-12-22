import { allowedRedirect, identityForm, redirectWith } from "./views";
import type { AuthCode, IdpContext } from "./types";

export async function handleAuthorize(
  ctx: IdpContext,
  url: URL,
  request: Request,
): Promise<Response | undefined> {
  if (url.pathname === "/authorize" && request.method === "GET") {
    const params = url.searchParams;
    if (params.get("client_id") !== ctx.clientId) {
      return new Response("unknown client", { status: 400 });
    }
    const redirectUri = allowedRedirect(params.get("redirect_uri") ?? "", ctx.allowedOrigins);
    if (!redirectUri) return new Response("redirect_uri is not allowed", { status: 400 });

    // A silent renew asks the IdP to answer without a UI. With no session that is
    // `login_required`, which is the failure the relying party has to handle.
    if (params.get("prompt") === "none") {
      const session = ctx.sessions.get(
        request.headers.get("cookie")?.match(/idp_session=([^;]+)/)?.[1] ?? "",
      );
      if (!session)
        return redirectWith(redirectUri, {
          error: "login_required",
          state: params.get("state") ?? "",
        });
      const code = crypto.randomUUID();
      ctx.codes.set(code, {
        code,
        redirectUri,
        clientId: ctx.clientId,
        nonce: params.get("nonce") ?? undefined,
        codeChallenge: params.get("code_challenge") ?? undefined,
        identity: session.identity,
        expiresAt: Math.floor(Date.now() / 1000) + 120,
      });
      return redirectWith(redirectUri, { code, state: params.get("state") ?? "" });
    }

    return identityForm(ctx.identities, params);
  }

  if (url.pathname === "/authorize" && request.method === "POST") {
    const form = new URLSearchParams(await request.text());
    const redirectUri = allowedRedirect(form.get("redirect_uri") ?? "", ctx.allowedOrigins);
    if (!redirectUri) return new Response("redirect_uri is not allowed", { status: 400 });

    const login = form.get("login") ?? "";
    const base = ctx.identities.find((identity) => identity.login === login);
    if (!base) return redirectWith(redirectUri, { error: "access_denied" });

    const override = (form.get("groups") ?? "").trim();
    const identity = {
      ...base,
      groups: override
        ? override
            .split(",")
            .map((group) => group.trim())
            .filter(Boolean)
        : base.groups,
    };

    const code = crypto.randomUUID();
    const authorization: AuthCode = {
      code,
      redirectUri,
      clientId: ctx.clientId,
      nonce: form.get("nonce") ?? undefined,
      codeChallenge: form.get("code_challenge") ?? undefined,
      identity,
      expiresAt: Math.floor(Date.now() / 1000) + 120,
    };
    ctx.codes.set(code, authorization);

    // A session cookie is what makes `prompt=none` succeed later.
    const sessionId = crypto.randomUUID();
    const tokens = await ctx.issueTokens(identity, form.get("nonce") ?? undefined, true);
    ctx.sessions.set(sessionId, {
      id: sessionId,
      identity,
      idToken: tokens.idToken,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    const response = redirectWith(redirectUri, {
      code,
      state: form.get("state") ?? "",
    });
    response.headers.append(
      "set-cookie",
      `idp_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax`,
    );
    return response;
  }

  return undefined;
}
