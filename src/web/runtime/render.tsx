import type { Stage2 } from "./chain";
import { ErrorPage, TokensPage } from "../pages";
import { returnPath } from "../../lib/return-to";
import { cookieValue } from "./cookies";
import { errorCopy } from "./copy";
import type { SessionClaims } from "../../auth/session";
import type { TokenRegistry } from "../../store/types";
import type { WebContext } from "./types";

export function renderRuntime(rt: Stage2) {
  const { deps, claimsByRequest, refusals } = rt;
  function renderError(
    c: WebContext,
    status: number,
    message: string,
    props: { title?: string; viewer?: { login: string } | null },
  ): Response | Promise<Response> {
    c.status(status as never);
    return c.render(<ErrorPage status={status} message={message} />, props);
  }

  /**
   * A page that says "404" must arrive as a 404. `c.render` writes a 200 for every page
   * a matched route returns, so a "not found" served that way is a success as far as
   * monitoring, `curl -f` and `gh` are concerned.
   *
   * The copy has to agree with the status too. A route asking for "not found" after a
   * failed read is repeating a guess made from `undefined`, so when the API's own answer
   * was a refusal that answer wins — with one deliberate exception. An anonymous visitor
   * is not presenting an identity at all: the API challenges every credential-less
   * request (D31), so there is nothing to tell them that GitHub's 404 does not say more
   * plainly, and public browsing must not turn into "sign in first". A browser that *did*
   * present a session the API refused, or was refused a permission, is a different
   * thing: it is told to sign in, or that it may not, and never that the repository does
   * not exist. A spent budget is the same kind of lie: the repository is there, and the
   * page says the request was refused rather than that the thing is missing.
   */
  function fail(
    c: WebContext,
    status: number,
    message: string,
    props: { title?: string; viewer?: { login: string } | null } = {},
  ): Response | Promise<Response> {
    const refusal = refusals.get(c.req.raw);
    const presented = Boolean(cookieValue(c.req.header("cookie"), "korrekt_session"));
    const refused =
      status === 404 && refusal
        ? refusal.status === 403 || refusal.status === 429 || (refusal.status === 401 && presented)
        : false;
    const page = errorCopy(
      refused && refusal
        ? refusal
        : {
            status,
            message,
            ...(refusal?.permission ? { permission: refusal.permission } : {}),
          },
    );

    // The route asked for a 404 and the reader is getting the refusal instead. The title
    // it passed describes the missing thing, so the tab would still say "Not found" over
    // a page that says otherwise; the status of the page that is actually drawn is the
    // honest title.
    const title = refused ? String(page.status) : props.title;

    return renderError(c, page.status, page.message, { ...props, title });
  }

  // Send the browser back where the button was, but never to another host: an open
  // redirect on a POST route is a phishing primitive.
  //
  // `return_to` is the console's name for the page a write came from (0112), and it is
  // read here so every action route honours it by asking this one question. The same
  // address arrives as `next` in the forms written before that decision, so both are
  // accepted, and both go through `returnPath`: a path on this site or nothing.
  //
  // The address is needed because the referer of a form post is the page the form is on
  // — and the pane is part of that page, so a reply would come back to the record's full
  // page and throw the reader out of the console. Anything that is not a path on this
  // site falls through to the referer, and then to the route's own answer.
  function backTo(c: WebContext, fallback: string, ...candidates: unknown[]): string {
    for (const candidate of [...candidates, c.req.query("return_to")]) {
      const path = returnPath(candidate);
      if (path) return path;
    }
    const referer = c.req.header("referer");
    if (!referer) return fallback;
    try {
      const url = new URL(referer);
      if (url.host !== new URL(deps.publicUrl).host) return fallback;
      return `${url.pathname}${url.search}`;
    } catch {
      return fallback;
    }
  }

  /**
   * The tokens a page can draw (0067). Without a registry an opaque token cannot be
   * checked, so the page says what is missing instead of showing an empty list that looks
   * like "you have no tokens".
   */
  function tokenRegistry(): TokenRegistry | undefined {
    return deps.deps.store.tokens;
  }

  async function renderTokens(
    c: WebContext,
    claims: SessionClaims,
    options: { token?: string; flash?: string } = {},
  ): Promise<Response> {
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const now = deps.now();
    const mine = await registry.listFor(claims.sub);
    const active = mine
      .filter((record) => record.revokedAt === undefined && record.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt);
    const revoked = mine
      .filter((record) => record.revokedAt !== undefined)
      .sort((a, b) => (b.revokedAt ?? 0) - (a.revokedAt ?? 0));

    if (options.token) c.header("cache-control", "no-store");
    return c.render(
      <TokensPage
        tokens={active}
        revoked={revoked}
        {...(options.token ? { token: options.token } : {})}
        {...(options.flash ? { flash: options.flash } : {})}
      />,
      { title: "Access tokens", viewer: { login: claims.login } },
    );
  }

  async function sessionClaims(c: WebContext): Promise<SessionClaims | undefined> {
    if (claimsByRequest.has(c.req.raw)) return claimsByRequest.get(c.req.raw);
    const claims = await deps.session.fromRequest(c.req.raw.headers, deps.now());
    claimsByRequest.set(c.req.raw, claims);
    return claims;
  }

  return { renderError, fail, backTo, tokenRegistry, renderTokens, sessionClaims };
}

export type RenderRuntime = ReturnType<typeof renderRuntime>;
