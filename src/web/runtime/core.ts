import { Hono } from "hono";
import type { WebDeps } from "./types";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createSealedStore } from "../../auth/sealed";
import { OIDC_STATE_COOKIE } from "./cookies";
import type { SessionClaims } from "../../auth/session";
import type { Access } from "../../policy/access";
import type { Visibility } from "../../store/types";
import type { ChromeRepo } from "../chrome";

export function coreRuntime(deps: WebDeps, web: Hono) {
  const oidcState = createSealedStore(deps.sessionSecret);
  const secureCookies = deps.publicUrl.startsWith("https://");

  /**
   * The session is read once per request and remembered against the raw Request: the shell
   * needs to know who you are before any route decides what to render, and the route then
   * asks the same question. Keyed on the request, so nothing outlives it.
   */
  const claimsByRequest = new WeakMap<Request, SessionClaims | undefined>();

  /**
   * The viewer's avatar hash, read by the session middleware rather than the renderer.
   * The contract is asynchronous and a JSX renderer is not, so the shell reads what the
   * middleware already fetched instead of querying the store itself.
   */
  const avatarByRequest = new WeakMap<Request, string>();

  /**
   * Whether the viewer has unread notification threads, resolved with the avatar and for
   * the same reason: the header renders synchronously, and a badge must never be the
   * reason a page fails. Present only when true — no entry means no dot.
   */
  const unreadByRequest = new WeakMap<Request, true>();

  /**
   * The resolved access, for the same reason: the shell asks whether the viewer is an
   * administrator, and its renderer cannot await the policy lookup.
   */
  const accessByRequest = new WeakMap<Request, Access>();

  /**
   * The repository the page is inside, if it is inside one. The shell cannot await — it is
   * a JSX renderer — so the middleware resolves it here and the renderer only reads it.
   */
  const repoByRequest = new WeakMap<Request, ChromeRepo>();

  /**
   * The repository projection, read once per page for the scope picker. The header names
   * the place and offers the others on every page, so this is the one read the shell
   * cannot avoid — and it is a projection read, never an HTTP call.
   */
  const repositoriesByRequest = new WeakMap<
    Request,
    Array<{
      key: string;
      visibility?: Visibility;
      private?: boolean;
      updatedAt: number;
      avatar?: string;
    }>
  >();

  /**
   * The avatar versions read for this page, keyed by whatever the image is stored under
   * — a login, a group, or `owner/name` for a repository (0061, 0108). The shell and the
   * page ask about different subjects at once, so the collection is read once per request
   * and both read the answer from here.
   */
  const avatarVersionsByRequest = new WeakMap<Request, Map<string, string>>();

  function stateCookie(value: string, maxAge: number): string {
    return [
      `${OIDC_STATE_COOKIE}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAge}`,
      ...(secureCookies ? ["Secure"] : []),
    ].join("; ");
  }

  // The stylesheet URL has to change whenever the bytes do, and it has to be decided per
  // request: a version computed once at boot keeps the same URL while the file underneath
  // changes, and the browser believes the `immutable` header it was given. That is how a
  // page ends up rendering with yesterday's rules and no way to tell.
  // These paths are relative to this module, which now sits below `src/web/`.
  // The product stylesheet is a directory of ordered parts: CSS has no module system,
  // and one 2,370-line file hides which rule owns which surface. The parts are served
  // concatenated in filename order, so the cascade is exactly the file it replaced.
  const cssDir = new URL("../public/app/", import.meta.url);

  const frameworkFile = new URL("../../../docs/contributor/design/framework.css", import.meta.url);

  const consoleScriptFile = new URL("../public/console.js", import.meta.url);

  /** The `.css` parts of a stylesheet directory, in the order the cascade needs. */
  function stylesheetParts(dir: URL): URL[] {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".css"))
      .sort()
      .map((name) => new URL(name, dir));
  }

  /** `mtime:size` of the file (or of every part), hashed: cheap, and it moves on every edit. */
  function assetVersion(file: URL): string | undefined {
    try {
      const stat = statSync(file);
      const hash = new Bun.CryptoHasher("sha256");
      if (stat.isDirectory()) {
        for (const part of stylesheetParts(file)) {
          const partStat = statSync(part);
          hash.update(`${part.pathname}:${partStat.mtimeMs}:${partStat.size}\n`);
        }
      } else {
        hash.update(`${stat.mtimeMs}:${stat.size}`);
      }
      return hash.digest("hex").slice(0, 10);
    } catch {
      return undefined;
    }
  }

  function readAsset(file: URL): string | undefined {
    try {
      if (statSync(file).isDirectory()) {
        return stylesheetParts(file)
          .map((part) => readFileSync(part, "utf8"))
          .join("");
      }
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }

  return {
    deps,
    oidcState,
    secureCookies,
    claimsByRequest,
    avatarByRequest,
    unreadByRequest,
    accessByRequest,
    repoByRequest,
    repositoriesByRequest,
    avatarVersionsByRequest,
    stateCookie,
    cssDir,
    frameworkFile,
    consoleScriptFile,
    assetVersion,
    readAsset,
  };
}

export type CoreRuntime = ReturnType<typeof coreRuntime>;
