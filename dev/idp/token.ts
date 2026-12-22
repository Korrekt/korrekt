import { b64url, verifierMatches } from "./crypto";
import { allowedRedirect } from "./views";
import type { IdpContext } from "./types";

export async function handleToken(
  ctx: IdpContext,
  url: URL,
  request: Request,
): Promise<Response | undefined> {
  if (url.pathname !== "/token" || request.method !== "POST") return undefined;

  const form = new URLSearchParams(await request.text());
  const grant = form.get("grant_type");

  if (ctx.clientSecret && form.get("client_secret") !== ctx.clientSecret) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }

  if (grant === "refresh_token") {
    const session = [...ctx.sessions.values()].find((candidate) => candidate.idToken);
    if (!session) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const tokens = await ctx.issueTokens(session.identity, undefined, true);
    return Response.json({
      access_token: tokens.accessToken,
      token_type: "Bearer",
      expires_in: ctx.ttl,
      id_token: tokens.idToken,
      ...(tokens.refreshToken ? { refresh_token: tokens.refreshToken } : {}),
    });
  }

  if (grant !== "authorization_code") {
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }

  const code = ctx.codes.get(form.get("code") ?? "");
  if (!code) return Response.json({ error: "invalid_grant" }, { status: 400 });
  if (code.expiresAt < Math.floor(Date.now() / 1000)) {
    ctx.codes.delete(code.code);
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (code.redirectUri !== form.get("redirect_uri")) {
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (!verifierMatches(code, form.get("code_verifier") ?? undefined)) {
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }

  ctx.codes.delete(code.code);

  const accessToken = b64url(crypto.getRandomValues(new Uint8Array(24)));
  ctx.sessions.set(`at-${accessToken}`, {
    id: `at-${accessToken}`,
    identity: code.identity,
    idToken: "",
    expiresAt: Math.floor(Date.now() / 1000) + ctx.ttl,
  });
  const tokens = await ctx.issueTokens(code.identity, code.nonce, true);

  return Response.json({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ctx.ttl,
    scope: "openid profile email",
    id_token: tokens.idToken,
    refresh_token: tokens.refreshToken,
  });
}

export function handleUserinfo(ctx: IdpContext, url: URL, request: Request): Response | undefined {
  if (url.pathname !== "/userinfo") return undefined;

  const token = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const session = token ? ctx.sessions.get(`at-${token}`) : undefined;
  if (!session) return new Response("unauthorized", { status: 401 });
  const { identity } = session;
  return Response.json({
    sub: identity.sub,
    preferred_username: identity.login,
    ...(identity.name ? { name: identity.name } : {}),
    ...(identity.email ? { email: identity.email } : {}),
    ...(identity.email ? { email_verified: identity.emailVerified ?? true } : {}),
    groups: identity.groups,
  });
}

export function handleLogout(ctx: IdpContext, url: URL, request: Request): Response | undefined {
  if (url.pathname !== "/logout") return undefined;

  const requested = url.searchParams.get("post_logout_redirect_uri");
  const target = requested === null ? "/" : allowedRedirect(requested, ctx.allowedOrigins);
  if (!target) return new Response("post_logout_redirect_uri is not allowed", { status: 400 });
  const sessionId = request.headers.get("cookie")?.match(/idp_session=([^;]+)/)?.[1];
  if (sessionId) ctx.sessions.delete(sessionId);
  const response = Response.redirect(target, 302);
  response.headers.append("set-cookie", "idp_session=; Path=/; Max-Age=0");
  return response;
}
