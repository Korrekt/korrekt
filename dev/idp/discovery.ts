import type { IdpContext } from "./types";

export function handleDiscovery(ctx: IdpContext, url: URL): Response | undefined {
  if (url.pathname === "/.well-known/openid-configuration") {
    const issuer = ctx.issuer;
    return Response.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      jwks_uri: `${issuer}/jwks`,
      end_session_endpoint: `${issuer}/logout`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ["openid", "profile", "email"],
      token_endpoint_auth_methods_supported: ctx.clientSecret ? ["client_secret_post"] : ["none"],
      code_challenge_methods_supported: ["S256"],
      claims_supported: [
        "sub",
        "iss",
        "aud",
        "exp",
        "iat",
        "nonce",
        "preferred_username",
        "name",
        "email",
        "email_verified",
        "groups",
      ],
    });
  }

  if (url.pathname === "/jwks") {
    return Response.json({
      keys: [{ ...ctx.publicJwk, kid: ctx.kid, use: "sig", alg: "RS256" }],
    });
  }

  return undefined;
}
