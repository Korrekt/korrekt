import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { Hono, type Context } from "hono";
import { jsxRenderer } from "hono/jsx-renderer";

import { canRead, canWrite, type ApiDeps, type ApiEnv } from "../api/v3/helpers";
import { isValidRefName } from "../api/v3/git-data";
import { isGroupAdmin as isGroupAdminAccess } from "../api/v3/teams";
import {
  accessFromClaims,
  canRead as canReadAccess,
  isAdmin as isAdminAccess,
  NO_ACCESS,
  type Access,
} from "../policy/access";
import { ANONYMOUS_CLAIMS } from "../auth/authenticate";
import {
  DEVICE_CODE_INTERVAL_SECONDS,
  DEVICE_CODE_TTL_SECONDS,
  newDeviceCode,
  newUserCode,
  normaliseUserCode,
} from "../auth/device";
import {
  AUDIT_ACTIONS,
  isVisibility,
  type AuditAction,
  type DeviceCodeRecord,
  type TokenRegistry,
  type Visibility,
} from "../store/types";
import { readJobLog } from "../ci/logs";
import { avatarKey } from "../store/objects";
import { issueTemplates, pullRequestBody } from "./templates";
import { visibilityOf } from "../store/types";
import { clientIp, clientUserAgent, recordAudit, selectAudit, auditCsv } from "../lib/audit";
import { matchesSearchQuery, parseSearchQuery, type SearchSubject } from "../lib/search-query";
import { enqueueMail } from "../mail/outbox";
import type { SessionClaims, SessionService } from "../auth/session";
import type { OidcService } from "../auth/oidc";
import { randomUrlSafe } from "../auth/oidc";
import { createSealedStore } from "../auth/sealed";
import { ACCESS_TOKEN_SCOPES, mintAccessToken } from "../auth/access-token";
import { mintToken } from "../enroute/hooks/token";
import { RESERVED_OWNERS, scopeChoices, type ChromeRepo, repoContext, repoTabs } from "./chrome";
import { Icon } from "./icons";
import { Layout } from "./layout";
import { identityFor } from "../identity/registry";
import { IdentityError } from "../identity/service";
import { browserClaims } from "../api/v3/identity";
import { SecuritySettingsPage, type PasskeySummary } from "./security";
import { SigningKeysPage } from "./keys";
import { BlockedUsersPage } from "./blocks";
import { AdminDiagnosticsPage, type DiagnosticsAnswer } from "./admin-diagnostics";
import { AdminIdentityPage, type AdminProvider } from "./admin-identity";
import { AvatarImageError, fetchProviderAvatar, normaliseAvatar } from "../lib/avatar-image";
import { generatedAvatar } from "./avatar";
import { log } from "../lib/logger";
import { renderMarkdown } from "../lib/markdown";
import { sniffImageType } from "../lib/media-type";
import {
  AdminPage,
  type AdminGroups,
  type AdminOverview,
  type AdminRepository,
  type AdminRevocation,
  type AdminUsers,
  AuditLogPage,
  EmailSettingsPage,
  DashboardPage,
  GroupIssuesPage,
  RunPage,
  type GroupDeliverySummary,
  RunsPage,
  SessionsPage,
  type DashboardItem,
  type RunSummary,
  NotificationSettingsPage,
  AppearancePage,
  DevicePage,
  ErrorPage,
  GroupPage,
  GroupsPage,
  GroupSettingsPage,
  GroupTeamsPage,
  HomePage,
  TeamPage,
  type TeamSummary,
  HookDeliveriesPage,
  IssueEditPage,
  LabelsPage,
  LoginPage,
  MergeQueuePage,
  MilestonesPage,
  NewGroupPage,
  NewIssuePage,
  NewPullPage,
  PickIssueRepoPage,
  NewRefPage,
  type BoardColumn,
  GroupProjectBoardPage,
  GroupProjectsPage,
  ProjectBoardPage,
  ProjectsPage,
  NewReleasePage,
  NewRepoPage,
  ComparePage,
  ConfirmPage,
  DeleteAccountPage,
  FormPage,
  DeleteRefPage,
  RefsPage,
  NotificationsPage,
  ProfilePage,
  ReleasesPage,
  PullFilesPage,
  RepoPage,
  RepoSettingsPage,
  RepoSettingsAccessPage,
  ApprovalRulesPage,
  carriedRules,
  ProposalSettingsPage,
  type ApprovalRuleDraftInput,
  type ApprovalRuleRecord,
  type RequirementRow,
  refPath,
  isTextBlob,
  SecurityPage,
  SettingsProfilePage,
  StatusPage,
  TermsPage,
  ExplorePage,
  SearchPage,
  TokensPage,
  type IssueSummary,
  type MirrorSummary,
  type ProfileWork,
  type WebhookDeliverySummary,
  type WebhookSummary,
} from "./pages";
import {
  BlameConsolePage,
  BlobConsolePage,
  CommitConsolePage,
  CommitsConsolePage,
  DirectoryConsolePage,
  EditFileConsolePage,
  IssueConsolePage,
  PullConsolePage,
  pathHref,
  type BlameRange,
  type CheckRow,
  type DependencyRow,
  type LinkedRecord,
  type PullRow,
  type ThreadComment,
  type ThreadItem,
  type TreeEntry,
  type TreeLevel,
} from "./console";
import type { PaneFailure } from "./panes";
import { DocsPage, docPath, loadNavigation, renderDoc } from "./docs";

interface MilestoneJson {
  number: number;
  title: string;
  description: string | null;
  state: string;
  due_on: string | null;
  open_issues: number;
  closed_issues: number;
}

export interface WebDeps {
  api: Hono<ApiEnv>;
  deps: ApiDeps;
  session: SessionService;
  sessionSecret: string | undefined;
  oidc?: OidcService;
  tokenSecret: string | undefined;
  publicUrl: string;
  now: () => number;
  /** Footer destinations an operator may override; the defaults are the product's own. */
  docsUrl?: string;
  contactUrl?: string;
  /**
   * The code being served, read when the page is rendered. A function, not a string: a
   * value captured at boot described the tree the process started from, so an open tab
   * compared itself against a stamp that never moved.
   */
  build?: () => string;
  /** Development only: render the script that reloads an open tab when the build moves. */
  liveReload?: boolean;
}

const OIDC_STATE_COOKIE = "korrekt_oidc_state";
const THEME_COOKIE = "korrekt_theme";

/**
 * Audit an action that only exists in the browser (D36): sign-in, sign-out, token
 * minting, device approval. Everything else is recorded by the API route both UIs share.
 */
async function auditWeb(
  c: WebContext,
  deps: WebDeps,
  input: {
    action: AuditAction;
    claims?: { sub: string; login: string } | null;
    scope?: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  const header = (name: string) => c.req.header(name);
  const ip = clientIp({ get: header });
  const userAgent = clientUserAgent({ get: header });
  await recordAudit(deps.deps.store, {
    at: deps.now(),
    actor: input.claims ? { sub: input.claims.sub, login: input.claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}

/**
 * Image type from the magic bytes, for avatars. The signature reading is `sniffImageType`'s
 * — one place knows what a PNG starts with — and SVG is refused here on purpose: an avatar
 * served from this origin is a script-execution surface, and sanitising one is a harder
 * problem than refusing it.
 */
function sniffImage(bytes: Uint8Array): { contentType: string; extension: string } | undefined {
  return sniffImageType(bytes);
}

/**
 * Pixel size read from the file's own header. A 1×1 image is accepted by every format
 * check and renders as a coloured block at 64px, so the size is the only way to tell an
 * avatar from a placeholder. `undefined` means "could not tell", which is not a refusal.
 */
function imageSize(
  bytes: Uint8Array,
  contentType: string,
): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (contentType === "image/png") {
    if (bytes.length < 24) return undefined;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }

  if (contentType === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return undefined;
      const marker = bytes[offset + 1] ?? 0;
      // SOF0–SOF15 carry the frame size, except DHT (C4), JPG (C8) and DAC (CC).
      const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (frame) {
        return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      }
      offset += 2 + view.getUint16(offset + 2);
    }
    return undefined;
  }

  if (contentType === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === "VP8X") {
      const read = (at: number) =>
        1 + ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16));
      return { width: read(24), height: read(27) };
    }
    if (chunk === "VP8 ") {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L") {
      const bits =
        (bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }

  return undefined;
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/**
 * A `next` parameter is only a path back to where the person was. Anything that could
 * leave this host — an absolute URL, `//evil.example`, a scheme — becomes the home page,
 * because a 303 to another origin is an open redirect.
 */
function localPath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}

type WebContext = Context;

interface IssueSummaryJson {
  number: number;
  title: string;
  /** The list serializer serves the same document as the detail route, body included. */
  body?: string;
  state: string;
  user?: { login: string } | null;
  labels: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  milestone?: { title: string } | null;
  comments: number;
  updated_at: string;
  /** GitHub's `reactions` object: a total and one count per content (0081). */
  reactions?: Record<string, number>;
}

interface RepoJson {
  full_name: string;
  name: string;
  description: string | null;
  visibility?: string;
  private: boolean;
  default_branch: string;
  updated_at: string;
  pushed_at: string;
  stargazers_count?: number;
  archived?: boolean;
  clone_url?: string;
  created_at?: string;
  homepage?: string | null;
  topics?: string[];
  viewer_starred?: boolean;
  viewer_watching?: boolean;
  permissions?: { push?: boolean; admin?: boolean };
}

/** A branch or tag as `/repos/:key/branches` and `/tags` describe it. */
interface RefJson {
  name: string;
  commit: { sha: string };
  /** Only branches carry this: a protection rule covers the ref. */
  protected?: boolean;
}

/** `/repos/:key/approval-rules` — one rule set per repository (0033). */
interface ApprovalRulesJson {
  floor: number;
  rules: ApprovalRuleRecord[];
}

/** `/repos/:key/proposals` — the owner and draft state are the fields `gh` cannot give. */
interface ProposalsJson {
  accept_outside_contributions: boolean;
  quota: { limit: number; used: number; remaining: number };
  proposals: Array<{
    number: number;
    owner: string;
    branch: string;
    draft: boolean;
    state: string;
  }>;
}

/** `/pulls/:number/requirements` — the evaluator's list, floor first (0034). */
interface RequirementJson {
  key: string;
  kind: "floor" | "rule" | "count" | "team";
  mode?: string;
  label: string;
  path?: string;
  need: number;
  have: number;
  optional?: boolean;
  blocking?: boolean;
  satisfied: boolean;
  approvers?: Array<{ kind: "user" | "team"; subject: string }>;
  satisfiedBy?: string[];
  viewerEligible?: boolean;
  viewer_can_approve_as?: boolean;
}

interface RequirementsJson {
  configured: boolean;
  satisfied: boolean;
  message: string;
  floor: number;
  requirements: RequirementJson[];
}

/**
 * What a reader can act on, in the words the status supports.
 *
 * "Not found" is a claim about the world, and it is false whenever the API refused
 * (401/403 — D31 is explicit that a credential-less request is challenged, not told the
 * repository is missing) or never answered (502). 500 is the other 5xx: Korrekt did get
 * an answer and could not understand it. None of the 5xx copy may suggest the repository
 * does not exist, because none of them knows.
 */
function errorCopy(input: { status: number; message?: string; permission?: string }): {
  status: number;
  message: string;
} {
  const detail = input.message?.trim();

  switch (input.status) {
    case 401:
      return {
        status: 401,
        message:
          "Your session is no longer accepted, so this page cannot be shown. Sign in " +
          "again to continue.",
      };
    case 403: {
      const permission = input.permission
        ? ` This needs the "${input.permission}" permission.`
        : "";
      return {
        status: 403,
        message: `Your account does not have permission to do that.${permission}${
          detail ? ` ${detail}` : ""
        }`,
      };
    }
    case 502:
      return {
        status: 502,
        message:
          "The forge could not be reached, so nothing could be checked. The address may " +
          "well be right — the Git backend behind it did not answer. This is often " +
          "temporary; try again in a moment.",
      };
    case 500:
      return {
        status: 500,
        message:
          "The forge answered, but the answer could not be read. Nothing was changed by " +
          "this request. Try again, and tell an operator if it keeps happening.",
      };
    default:
      return { status: input.status, message: detail || "Not found." };
  }
}

/** How many rows a console list reveals before it asks to load more. */
const LIST_PAGE_SIZE = 10;

export function createWeb(deps: WebDeps): Hono {
  const web = new Hono();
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
    Array<{ key: string; visibility?: Visibility; private?: boolean; updatedAt: number }>
  >();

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
  const cssFile = new URL("./public/app.css", import.meta.url);
  const frameworkFile = new URL("../../docs/contributor/design/framework.css", import.meta.url);
  const consoleScriptFile = new URL("./public/console.js", import.meta.url);

  /** `mtime:size` of the file, hashed: cheap, and it moves on every edit. */
  function assetVersion(file: URL): string | undefined {
    try {
      const stat = statSync(file);
      return new Bun.CryptoHasher("sha256")
        .update(`${stat.mtimeMs}:${stat.size}`)
        .digest("hex")
        .slice(0, 10);
    } catch {
      return undefined;
    }
  }

  function readAsset(file: URL): string | undefined {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  }

  web.use(
    "*",
    jsxRenderer(
      (props, c) => {
        const storedTheme = cookieValue(c.req.header("cookie"), THEME_COOKIE);
        // "dark" was this theme's name before the framework gave it one; a saved
        // preference outlives a rename.
        const theme = storedTheme === "dark" ? "dusk" : storedTheme;
        const url = new URL(c.req.url);
        // Cached by the middleware, where awaiting is legal: a route with no store behind
        // it must still render a page, so a failed read simply means no avatar.
        const viewerAvatar = props.viewer ? avatarByRequest.get(c.req.raw) : undefined;
        // Same rule for the unread dot: absent means "no dot", never a failed page.
        const viewerUnread = props.viewer ? unreadByRequest.get(c.req.raw) === true : false;
        const repo = repoByRequest.get(c.req.raw);
        return (
          <Layout
            {...props}
            theme={theme === "light" || theme === "dusk" ? theme : undefined}
            next={`${url.pathname}${url.search}`}
            viewerAvatar={viewerAvatar}
            viewerUnread={viewerUnread}
            // Only an instance administrator is offered the section, so nobody is shown a
            // door that opens onto a 403.
            admin={isAdminAccess(accessByRequest.get(c.req.raw) ?? NO_ACCESS)}
            current={url.pathname}
            context={repo ? repoContext(repo) : undefined}
            scopes={scopeChoices(
              repositoriesByRequest.get(c.req.raw) ?? [],
              accessByRequest.get(c.req.raw) ?? NO_ACCESS,
              repo?.full_name,
            )}
            tabs={repo ? repoTabs(repo, url.pathname) : undefined}
            cssVersion={assetVersion(cssFile)}
            frameworkVersion={assetVersion(frameworkFile)}
            scriptVersion={assetVersion(consoleScriptFile)}
            build={deps.build?.()}
            liveReload={deps.liveReload}
            docsUrl={deps.docsUrl}
            contactUrl={deps.contactUrl}
          />
        );
      },
      { docType: true },
    ),
  );

  // A page that changes when the code changes must not be cached blind. Assets are
  // versioned by content hash and may be cached forever; everything else revalidates.
  web.use("*", async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/assets/") && !path.startsWith("/avatars/")) {
      c.header("cache-control", "no-cache");
    }
  });

  // Read the session before any route runs, so the shell can answer "who is this, and are
  // they an administrator" without every route passing it down.
  web.use("*", async (c, next) => {
    const claims = await sessionClaims(c);
    // Only a page the shell renders needs these; asset and avatar responses never do.
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/assets/") && !path.startsWith("/avatars/")) {
      try {
        accessByRequest.set(c.req.raw, await accessFromClaims(deps.deps.store, claims));
        // The scope picker's choices. Filtered by the same access answer the page uses, so
        // the header never offers a repository the caller cannot open.
        repositoriesByRequest.set(
          c.req.raw,
          (await deps.deps.store.repositories.list()).map((meta) => ({
            key: meta.key,
            visibility: visibilityOf(meta),
            private: visibilityOf(meta) !== "public",
            updatedAt: meta.updatedAt,
          })),
        );
      } catch {
        // A page must still render when the policy cannot be read; it just shows no door.
      }
      if (claims) {
        const login = claims.login.toLowerCase();
        try {
          const avatar = await deps.deps.store.avatars.get(login);
          if (avatar) avatarByRequest.set(c.req.raw, avatar.hash);
        } catch {
          // The shell showing the generated face is better than a page that will not render.
        }
        try {
          // One read of the projection, not an HTTP round trip: the shell asks this on
          // every page, and a notification list per navigation is a second request per
          // navigation. `some` stops at the first unread thread — the dot needs a fact,
          // not a count.
          const unread = (await deps.deps.store.notifications.list()).some(
            (thread) => thread.login.toLowerCase() === login && thread.unread,
          );
          if (unread) unreadByRequest.set(c.req.raw, true);
        } catch {
          // No dot. A badge is never worth failing the page that carries it.
        }
      }
    }
    await next();
  });

  /**
   * Resolve the repository the page is inside, once, for the shell.
   *
   * The header's second row is the place's own tabs, and the place is only known from the
   * URL. Deciding it here rather than in forty routes means a new repository page cannot
   * forget to draw its navigation in the black strip, and no page can draw a second copy
   * of it on paper.
   */
  web.use("*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const match = /^\/([^/]+)\/([^/]+)(?:\/|$)/.exec(path);
    // `/assets/...` and the like own their first segment; only a two-segment path whose
    // first segment is not a product route can be a repository.
    if (match && !RESERVED_OWNERS.has(match[1]!)) {
      try {
        const repo = await apiJson<ChromeRepo>(c, `/repos/${match[1]}/${match[2]}`);
        if (repo) repoByRequest.set(c.req.raw, repo);
      } catch {
        // The header must not be the reason a page fails to render; without an answer it
        // falls back to the section menu.
      }
    }
    await next();
  });

  // SameSite=Lax plus an Origin check: a cross-site form cannot change state.
  web.use("*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin) {
        try {
          if (new URL(origin).host !== new URL(deps.publicUrl).host) {
            return c.text("cross-origin request refused\n", 403);
          }
        } catch {
          return c.text("cross-origin request refused\n", 403);
        }
      }
    }
    await next();
  });

  /**
   * A sliding session, still without a refresh token (D3): the cookie is the session, so
   * renewal replaces it rather than pairing it with a second credential.
   *
   * Past half its life the response carries a fresh token with a new `jti`, and the old
   * `jti` is revoked — a copy of the old cookie stops working on the very next request.
   * The token carries the first sign-in time, so renewal never extends the absolute
   * ceiling (`ABSOLUTE_MAX_AGE`); at that point the session ends instead.
   *
   * The rotation happens *after* the route runs: a page proxied to the API still sends the
   * cookie it arrived with, and that cookie must still verify. A route that already set or
   * cleared the session cookie itself (sign-in, sign-out, sign-out-everywhere) owns the
   * outcome and is left alone.
   */
  web.use("*", async (c, next) => {
    const now = deps.now();
    const claims = await deps.session.fromRequest(c.req.raw.headers, now);
    const rotate = claims ? deps.session.shouldRenew(claims, now) : false;

    await next();
    if (!claims || !rotate) return;

    const store = deps.deps.store;
    if (!store) return;

    const cookies = c.res.headers.getSetCookie?.() ?? [];
    if (cookies.some((cookie) => cookie.startsWith("korrekt_session="))) return;

    const renewed = await deps.session.renew(claims, now);
    if (!renewed) return;

    try {
      const previous = await store.sessions.get(claims.jti);
      if (previous) {
        await store.sessions.put(
          { ...previous, endedAt: now, version: previous.version + 1 },
          previous.version,
        );
      }
      await store.sessions.put(
        {
          id: renewed.claims.jti,
          version: 1,
          login: claims.login,
          createdAt: renewed.claims.signedInAt,
          lastSeenAt: now,
          ...(previous?.userAgent ? { userAgent: previous.userAgent } : {}),
          ...(previous?.ip ? { ip: previous.ip } : {}),
        },
        0,
      );
      if (!(await store.revocations.has(claims.jti))) {
        await store.revocations.put(
          {
            id: claims.jti,
            sub: claims.sub,
            // The old token cannot verify past its own expiry, so the record need not
            // outlive it.
            exp: claims.exp,
            revokedAt: now,
            reason: "session renewed",
            version: 1,
          },
          0,
        );
      }
    } catch (error) {
      // Without the record the new `jti` is invisible to sign-out-everywhere, so the old
      // cookie stays in place rather than handing out a session that cannot be revoked.
      log.warn("could not rotate the session", { error });
      return;
    }

    c.header("Set-Cookie", deps.session.cookie(renewed.token, renewed.claims.exp - now), {
      append: true,
    });
  });

  /**
   * A failure the page must not paper over.
   *
   * A 5xx means nothing could be checked. Left as `undefined` it reached the route as
   * "there is no such thing", which is how an Enroute outage rendered as "Repository not
   * found". Thrown instead, it reaches `web.onError`, which renders the status it
   * carried.
   */
  class UpstreamAnswer extends Error {
    readonly status: number;

    constructor(answer: { status: number; message?: string }) {
      super(answer.message ?? `the API answered ${answer.status}`);
      this.name = "UpstreamAnswer";
      this.status = answer.status;
    }
  }

  /**
   * An API answer, with the status it actually carried.
   *
   * The helper used to reduce every failure to `undefined`, so a route could not tell a
   * 404 ("there is no such repository") from a 403 ("not yours") or a 502 ("the forge
   * never answered"). Those are different sentences to a reader, and only one of them is
   * ever true.
   */
  type ApiAnswer<T> =
    | { ok: true; status: number; data: T }
    | { ok: false; status: number; message?: string; permission?: string };

  /**
   * The last refusal the API gave this request. `fail` reads it because a route's
   * message is a guess made from `undefined`/`!ok`: "Repository not found." is what a
   * 404 means, and it is a lie when the answer was 401 or 403.
   */
  const refusals = new WeakMap<
    Request,
    { status: number; message?: string; permission?: string }
  >();

  async function apiCall(c: WebContext, path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookie = c.req.header("cookie");
    if (cookie) headers.set("cookie", cookie);

    let response: Response;
    try {
      response = await deps.api.fetch(new Request(`http://internal${path}`, { ...init, headers }));
    } catch (error) {
      // The API is in-process, so a throw here is a call that never answered at all —
      // an outage, not a missing thing. 502 is the honest answer, and it keeps the page
      // from inventing a 404.
      log.error("the API could not be called", { path, error });
      return new Response(JSON.stringify({ message: "The API could not be reached." }), {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    if (!response.ok) {
      // A clone, because the route still gets to read the body; error bodies are small
      // JSON. Keeping them is what lets the page name the permission the API refused on
      // instead of inventing its own explanation.
      const body = (await response
        .clone()
        .json()
        .catch(() => ({}))) as { message?: unknown; permission?: unknown };
      refusals.set(c.req.raw, {
        status: response.status,
        ...(typeof body.message === "string" ? { message: body.message } : {}),
        ...(typeof body.permission === "string" ? { permission: body.permission } : {}),
      });
    }

    return response;
  }

  /**
   * The audit CSV is generated by the API, and the link a person clicks is the page they
   * are looking at. Proxying keeps one implementation and keeps the session cookie — the
   * browser has no token to send to the API host.
   */
  async function csvProxy(c: WebContext, path: string): Promise<Response> {
    const response = await apiCall(c, path);
    if (!response.ok) {
      c.status(response.status as never);
      return c.newResponse("Could not export the audit log.\n", response.status as never);
    }
    return c.body(await response.text(), 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition":
        response.headers.get("content-disposition") ?? 'attachment; filename="audit-log.csv"',
    });
  }

  async function apiAnswer<T>(
    c: WebContext,
    path: string,
    init: RequestInit = {},
  ): Promise<ApiAnswer<T>> {
    const response = await apiCall(c, path, init);

    if (response.ok) {
      // 204 carries no body at all, and an empty one is not a failure.
      if (response.status === 204) {
        return { ok: true, status: response.status, data: undefined as T };
      }
      try {
        return { ok: true, status: response.status, data: (await response.json()) as T };
      } catch {
        // An answer that cannot be parsed is not an answer. Reporting it as a 404 would
        // repeat the bug this shape exists to end.
        return { ok: false, status: 500, message: "the answer was not JSON" };
      }
    }

    const refusal = refusals.get(c.req.raw) ?? { status: response.status };
    return { ok: false, ...refusal };
  }

  /**
   * A page's usual read.
   *
   * A 4xx stays `undefined`: most routes use it for an optional part of a page (a README
   * that is not there, a list the caller may not see) and already know what to render.
   * A 5xx throws, because "the forge could not answer" must never reach a route that
   * would turn it into "not found".
   */
  async function apiJson<T>(c: WebContext, path: string): Promise<T | undefined> {
    const answer = await apiAnswer<T>(c, path);
    if (answer.ok) return answer.data;
    if (answer.status >= 500) throw new UpstreamAnswer(answer);
    return undefined;
  }

  /**
   * The references recorded on one record's text (0071). Read for the selected record and
   * nothing else, the same way its comments are: the fact row decorates that record.
   *
   * A 404 is a store with no link index (the JSONL double), which is "no links" rather than
   * a failure. A 5xx is a read that did not happen, and the row says so instead of showing
   * an empty Linked section that would claim nothing was written.
   */
  async function recordLinks(
    c: WebContext,
    key: string,
    number: number,
  ): Promise<{ links: LinkedRecord[]; failure?: { message?: string } }> {
    const answer = await apiAnswer<
      Array<{
        repository: string;
        number: number;
        kind: "issue" | "pull" | null;
        title: string | null;
        state: string | null;
      }>
    >(c, `/repos/${key}/issues/${number}/links`);
    if (!answer.ok) {
      return answer.status >= 500
        ? { links: [], failure: { message: answer.message } }
        : { links: [] };
    }
    return {
      links: answer.data.map((link) => ({
        repository: link.repository,
        number: link.number,
        ...(link.kind ? { kind: link.kind } : {}),
        ...(link.title ? { title: link.title } : {}),
        ...(link.state ? { state: link.state } : {}),
      })),
    };
  }

  /**
   * The default branch's checks, rolled into the one claim the repository page draws.
   *
   * Checks live per commit, so this reads the head commit's runs and statuses and answers
   * the aggregate: failing beats pending beats passing. No checks at all is no chip — a
   * repository with nothing to run is not "passing", and a green mark nobody earned is the
   * one thing a state colour must not say.
   */
  async function headChecks(
    c: WebContext,
    key: string,
    sha: string,
  ): Promise<{ tone: "open" | "warn" | "fail"; label: string } | undefined> {
    const [runs, statuses] = await Promise.all([
      apiAnswer<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(
        c,
        `/repos/${key}/commits/${sha}/check-runs`,
      ),
      apiAnswer<Array<{ state: string }>>(c, `/repos/${key}/commits/${sha}/statuses`),
    ]);
    const states: string[] = [];
    for (const run of runs.ok ? (runs.data.check_runs ?? []) : []) {
      states.push(
        run.status !== "completed"
          ? "pending"
          : run.conclusion === "success" || run.conclusion === "skipped"
            ? "success"
            : run.conclusion === "neutral"
              ? "neutral"
              : "failure",
      );
    }
    for (const entry of statuses.ok ? (statuses.data ?? []) : []) {
      states.push(
        entry.state === "success" ? "success" : entry.state === "pending" ? "pending" : "failure",
      );
    }
    if (states.length === 0) return undefined;

    const failing = states.filter((state) => state === "failure").length;
    const pending = states.filter((state) => state === "pending").length;
    if (failing > 0) {
      return { tone: "fail", label: `Checks failing · ${failing} of ${states.length}` };
    }
    if (pending > 0) {
      return { tone: "warn", label: `Checks pending · ${pending} of ${states.length}` };
    }
    return { tone: "open", label: `Checks passing · ${states.length}` };
  }

  // The session is the browser's identity, and asking the API (`/user`) on every page
  // turned an anonymous visitor into a 401 per request. Signed-out means null here.
  async function viewer(c: WebContext): Promise<string | null> {
    const claims = await sessionClaims(c);
    return claims?.login ?? null;
  }

  // A return path is a local path or nothing: a login that redirects off-site is a
  // phishing primitive.
  function safeNext(value: string | undefined): string | undefined {
    if (!value || !value.startsWith("/") || value.startsWith("//")) return undefined;
    return value;
  }

  /**
   * The address this page was requested at, without the scheme and host.
   *
   * A pane that failed offers to read again, and it must ask for what the reader asked
   * for: rebuilding the query from parsed parts would silently change the filters a
   * reader put in the URL.
   */
  function selfUrl(c: WebContext): string {
    const url = new URL(c.req.url);
    return `${url.pathname}${url.search}`;
  }

  /** The visible slice: a `limit` in the address, bounded so one link cannot ask for all. */
  function listLimit(c: WebContext, total: number): number {
    const requested = Number(c.req.query("limit"));
    const limit =
      Number.isFinite(requested) && requested > 0
        ? Math.min(Math.floor(requested), 100)
        : LIST_PAGE_SIZE;
    return Math.min(limit, total);
  }

  function loadMoreHref(c: WebContext, limit: number, total: number): string | undefined {
    if (limit >= total) return undefined;
    const url = new URL(c.req.url);
    url.searchParams.set("limit", String(Math.min(limit + LIST_PAGE_SIZE, total)));
    return `${url.pathname}${url.search}`;
  }

  /** A repeated checkbox field, or no field at all, as the list the API expects. */
  function formList(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(String).filter(Boolean);
    if (typeof value === "string" && value !== "") return [value];
    return [];
  }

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
   * not exist.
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
        ? refusal.status === 403 || (refusal.status === 401 && presented)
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

    return renderError(c, page.status, page.message, props);
  }

  // Send the browser back where the button was, but never to another host: an open
  // redirect on a POST route is a phishing primitive.
  //
  // A console pane names its own address in a `next` field, because the referer of a form
  // post is the page the form is on — and the pane is part of that page, so a reply would
  // come back to the record's full page and throw the reader out of the console. Only a
  // path on this site is followed; anything else falls through to the referer.
  function backTo(c: WebContext, fallback: string, next?: unknown): string {
    const wanted = typeof next === "string" ? next.trim() : "";
    if (wanted.startsWith("/") && !wanted.startsWith("//")) return wanted;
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

  web.get("/", async (c) => {
    const login = await viewer(c);
    // A visitor sees the public repositories; a signed-in person sees what they may read.
    const repos =
      (await apiJson<RepoJson[]>(
        c,
        login ? "/user/repos?per_page=100" : "/repositories?per_page=100",
      )) ?? [];
    return c.render(<HomePage repos={repos} viewer={login} />, {
      title: "Repositories",
      viewer: login ? { login } : null,
    });
  });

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

  web.get("/login", async (c) => {
    const next = safeNext(c.req.query("next"));

    // The provider round trip starts only when the page asks for it. Rendering the page
    // by default is what keeps a passkey and a one-time code reachable on a deployment
    // that also offers SSO — a redirect here would hide both behind a provider nobody
    // has to use.
    if (deps.oidc?.enabled && c.req.query("sso") === "1") {
      if (!deps.session.enabled || !oidcState.enabled) {
        return c.text("KORREKT_SESSION_SECRET is not configured\n", 500);
      }

      const state = randomUrlSafe(24);
      const nonce = randomUrlSafe(24);
      const verifier = randomUrlSafe(32);
      const sealed = await oidcState.seal({ state, nonce, verifier, next }, deps.now(), 600);
      if (!sealed) return c.text("sign-in could not start\n", 500);

      let url: string;
      try {
        url = await deps.oidc.authorizationUrl({ state, nonce, verifier });
      } catch {
        return c.render(<LoginPage oidc error="The identity provider is unavailable." />, {
          title: "Sign in",
          viewer: null,
          bare: true,
        });
      }

      c.header("Set-Cookie", stateCookie(sealed, 600));
      return c.redirect(url, 302);
    }

    return c.render(<LoginPage oidc={Boolean(deps.oidc?.enabled)} next={next} passkey />, {
      title: "Sign in",
      viewer: null,
      bare: true,
    });
  });

  web.get("/login/callback", async (c) => {
    if (!deps.oidc?.enabled) return c.notFound();

    const fail = (message: string, status = 400) => {
      c.status(status as 400);
      c.header("Set-Cookie", stateCookie("", 0));
      return c.render(<LoginPage oidc error={message} />, {
        title: "Sign in",
        viewer: null,
        bare: true,
      });
    };

    // `access_denied` is what an identity provider sends when the person pressed Cancel
    // on its own consent screen; saying "refused" would blame them for a decision they
    // made, and "cancelled" is what actually happened.
    const providerError = c.req.query("error");
    if (providerError === "access_denied") return fail("Sign-in was cancelled.");
    if (providerError) return fail("The identity provider refused sign-in.");

    const presented = c.req.query("state");
    const code = c.req.query("code");
    const stored = await oidcState.open(
      cookieValue(c.req.header("cookie"), OIDC_STATE_COOKIE) ?? "",
      deps.now(),
    );
    if (
      typeof stored !== "object" ||
      stored === null ||
      typeof (stored as { state?: unknown }).state !== "string" ||
      typeof (stored as { nonce?: unknown }).nonce !== "string" ||
      typeof (stored as { verifier?: unknown }).verifier !== "string"
    ) {
      return fail("Sign-in expired. Start again.");
    }
    const flow = stored as {
      state: string;
      nonce: string;
      verifier: string;
      next?: string;
    };
    if (!presented || presented !== flow.state) return fail("Sign-in state did not match.");
    if (!code) return fail("The identity provider returned no code.");

    let identity;
    try {
      const idToken = await deps.oidc.exchangeCode({ code, verifier: flow.verifier });
      identity = await deps.oidc.verifyIdToken(idToken, flow.nonce);
    } catch {
      return fail("Sign-in could not be completed.", 502);
    }
    if (!identity) return fail("The identity provider returned an invalid token.");
    // Email is a notification channel, so an address the provider says is unverified is
    // refused here rather than used later: mailing an address nobody proved they own is
    // how a forge becomes a spam relay.
    if (identity.email && identity.emailVerified === false) {
      return fail("The identity provider says your email address is unverified.", 403);
    }

    const token = await startSession(c, {
      sub: identity.sub,
      login: identity.login,
      ...(identity.name ? { name: identity.name } : {}),
      ...(identity.email ? { email: identity.email } : {}),
      groups: identity.groups,
    });
    if (!token) return fail("KORREKT_SESSION_SECRET is not configured.", 500);

    await notePerson(identity.login, identity.name, identity.email);
    await refillAvatarFromProvider(identity.login, identity.picture);
    // The record comes first: with audit fail-closed (0038), a failure here must leave
    // the browser without a session rather than hand out one nothing accounts for.
    await auditWeb(c, deps, {
      action: "session.login",
      claims: { sub: identity.sub, login: identity.login },
      detail: { method: "oidc", groups: identity.groups.length },
    });
    c.header("Set-Cookie", deps.session.cookie(token));
    c.header("Set-Cookie", stateCookie("", 0), { append: true });
    return c.redirect(safeNext(flow.next) ?? "/", 303);
  });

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

  web.post("/login/device/code", async (c) => {
    if (!deps.tokenSecret) {
      return c.json(
        { error: "server_error", error_description: "No token secret is configured." },
        500,
      );
    }

    const body = await readDeviceBody(c);
    await pruneDeviceCodes();

    const now = deps.now();
    const record: DeviceCodeRecord = {
      id: crypto.randomUUID(),
      version: 1,
      deviceCode: newDeviceCode(),
      userCode: newUserCode(),
      clientId: String(body.client_id ?? ""),
      scope: String(body.scope ?? "repo read:org"),
      status: "pending",
      expiresAt: now + DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_CODE_INTERVAL_SECONDS,
      createdAt: now,
    };
    await deps.deps.store.deviceCodes.put(record, 0);

    return c.json({
      device_code: record.deviceCode,
      user_code: record.userCode,
      verification_uri: `${deps.publicUrl}/login/device`,
      expires_in: DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_CODE_INTERVAL_SECONDS,
    });
  });

  web.post("/login/oauth/access_token", async (c) => {
    const body = await readDeviceBody(c);
    if (body.grant_type !== "urn:ietf:params:oauth:grant-type:device_code") {
      return c.json({ error: "unsupported_grant_type" });
    }

    const code = String(body.device_code ?? "");
    const record = (await deps.deps.store.deviceCodes.list()).find(
      (candidate) => candidate.deviceCode === code,
    );
    if (!record) return c.json({ error: "invalid_grant" });
    if (record.expiresAt <= deps.now()) return c.json({ error: "expired_token" });
    if (record.status === "denied") return c.json({ error: "access_denied" });
    if (record.status !== "approved" || !record.token) {
      // The client polls again; `interval` from the code response is the delay.
      return c.json({ error: "authorization_pending" });
    }

    // Idempotent until expiry: a dropped response must not brick the login, and only the
    // client holding the device code can ask.
    return c.json({
      access_token: record.token,
      token_type: "bearer",
      scope: record.scope,
    });
  });

  web.get("/login/device", async (c) => {
    const login = await viewer(c);
    const userCode = normaliseUserCode(c.req.query("user_code") ?? "");
    return c.render(
      <DevicePage
        login={login}
        userCode={userCode}
        next={`/login/device${userCode ? `?user_code=${encodeURIComponent(userCode)}` : ""}`}
      />,
      { title: "Connect a device", viewer: login ? { login } : null },
    );
  });

  web.post("/login/device", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login?next=%2Flogin%2Fdevice", 303);

    const form = await c.req.parseBody();
    // Eight boxes are the form; `user_code` stays accepted for scripts and old links.
    const boxes = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => String(form[`c${index}`] ?? "")).join("");
    const userCode = normaliseUserCode(boxes || String(form.user_code ?? ""));
    const record = (await deps.deps.store.deviceCodes.list()).find(
      (candidate) =>
        candidate.userCode === userCode &&
        candidate.status === "pending" &&
        candidate.expiresAt > deps.now(),
    );

    if (!record) {
      return c.render(
        <DevicePage
          login={claims.login}
          userCode={userCode}
          error="That code is not waiting for approval. Check it and try again."
        />,
        { title: "Connect a device", viewer: { login: claims.login } },
      );
    }

    // A device login ends in the same credential the Access tokens page mints (0067). The
    // plaintext waits on the device-code row, which is the one-time delivery channel and is
    // pruned an hour after expiry; the registry itself keeps only the hash.
    const now = deps.now();
    const registry = tokenRegistry();
    let token: string | undefined;
    let tokenId: string | undefined;
    let tokenName: string | undefined;

    if (registry) {
      const minted = mintAccessToken({
        name: `device: ${record.clientId || "unknown client"}`.slice(0, 80),
        sub: claims.sub,
        login: claims.login,
        groups: claims.groups,
        scopes: ACCESS_TOKEN_SCOPES,
        now,
        expiresAt: now + 90 * 86_400,
      });
      await registry.create(minted.record, minted.hash);
      token = minted.token;
      tokenId = minted.record.id;
      tokenName = minted.record.name;
    } else {
      // A store with no registry has nowhere to keep a row; the signed claim is the only
      // credential such a deployment can issue. Production always has the registry (0067).
      token = deps.tokenSecret
        ? mintToken(
            {
              sub: claims.sub,
              login: claims.login,
              groups: claims.groups,
              exp: now + 90 * 86_400,
              iat: now,
              jti: crypto.randomUUID(),
            },
            deps.tokenSecret,
          )
        : undefined;
    }

    if (!token) {
      return c.render(
        <DevicePage
          login={claims.login}
          error="This installation cannot issue tokens: no token registry and no token secret."
        />,
        { title: "Connect a device", viewer: { login: claims.login } },
      );
    }

    await deps.deps.store.deviceCodes.put(
      {
        ...record,
        status: "approved",
        token,
        login: claims.login,
        version: record.version + 1,
      },
      record.version,
    );

    await auditWeb(c, deps, {
      action: "device.approve",
      claims,
      target: record.clientId || "device",
      detail: {
        client_id: record.clientId,
        ...(tokenId ? { id: tokenId } : {}),
        ...(tokenName ? { name: tokenName } : {}),
      },
    });
    return c.render(<DevicePage login={claims.login} approved />, {
      title: "Device approved",
      viewer: { login: claims.login },
    });
  });

  web.post("/logout", async (c) => {
    const claims = await sessionClaims(c);
    if (claims) {
      await auditWeb(c, deps, {
        action: "session.logout",
        claims,
        detail: { method: deps.oidc?.enabled ? "oidc" : "browser" },
      });
    }
    c.header("Set-Cookie", deps.session.clearCookie());

    // Clearing the browser's cookie is not revocation: a copy of it stays a valid session
    // until it expires. Sign-out writes the `jti` into the same list as "sign out
    // everywhere" (D24), so a copied or rotated cookie stops working on the next request.
    if (claims && deps.deps.store) {
      try {
        const store = deps.deps.store;
        const record = await store.sessions.get(claims.jti);
        if (record && record.endedAt === undefined) {
          await store.sessions.put(
            { ...record, endedAt: deps.now(), version: record.version + 1 },
            record.version,
          );
        }
        if (!(await store.revocations.has(claims.jti))) {
          await store.revocations.put(
            {
              id: claims.jti,
              sub: claims.sub,
              exp: claims.exp,
              revokedAt: deps.now(),
              reason: "signed out",
              version: 1,
            },
            0,
          );
        }
      } catch (error) {
        log.warn("could not revoke the session on sign-out", { error });
      }
    }

    // Signing out of Korrekt while the provider still holds a session means the next
    // visit silently signs back in, which nobody expects from "sign out".
    const logout =
      deps.oidc?.enabled === true
        ? await deps.oidc
            .logoutUrl({ postLogoutRedirectUri: `${deps.publicUrl}/` })
            .catch(() => undefined)
        : undefined;
    return c.redirect(logout ?? "/", 303);
  });

  /**
   * The comment editor's preview. It is the same renderer as the stored comment, so the
   * preview cannot promise Markdown the page will later refuse, and it is sanitized on
   * the same path. Previewing writes nothing, so it needs no session.
   */
  web.post("/markdown/preview", async (c) => {
    const body = await c.req.json<{ text?: string }>().catch(() => ({ text: undefined }));
    return c.html(renderMarkdown(typeof body.text === "string" ? body.text : ""));
  });

  web.get("/settings", (c) => c.redirect("/settings/profile", 303));

  web.get("/settings/profile", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const user = await apiJson<{
      login: string;
      name?: string;
      bio?: string;
      location?: string;
      blog?: string;
      pronouns?: string;
    }>(c, `/users/${login}`);
    const avatar = await deps.deps.store.avatars.get(login);
    return c.render(
      <SettingsProfilePage
        user={user ?? { login }}
        saved={c.req.query("status") === "saved"}
        avatar={avatar ? { version: avatar.hash, updatedAt: avatar.updatedAt } : undefined}
      />,
      { title: "Settings", viewer: { login } },
    );
  });

  web.post("/settings/profile", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: String(form.displayName ?? ""),
        bio: String(form.bio ?? ""),
        pronouns: String(form.pronouns ?? ""),
        location: String(form.location ?? ""),
        website: String(form.website ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the profile\n", response.status as never);
    }
    return c.redirect("/settings/profile?status=saved", 303);
  });

  /**
   * Avatar upload. The type is decided by the bytes, not the filename or the declared
   * type: a browser that says "image/png" for something else is the ordinary case, and an
   * SVG served from this origin would be a script-execution surface, so SVG is refused
   * rather than sanitised.
   */
  /**
   * Stores an uploaded avatar under any key — a login, or a group's key. The bytes are
   * sniffed rather than trusted: an `image/svg+xml` is refused, not sanitised.
   */
  async function storeAvatar(
    owner: string,
    upload: unknown,
  ): Promise<{ ok: true; contentType: string; bytes: number } | { ok: false; message: string }> {
    if (!(upload instanceof File)) return { ok: false, message: "Choose an image to upload." };
    if (upload.size > 1024 * 1024)
      return { ok: false, message: "An avatar must be 1 MiB or smaller." };

    const original = new Uint8Array(await upload.arrayBuffer());

    // 0061: what is stored is an image this process produced — decoded, squared and
    // re-encoded to an opaque JPEG. Storing the upload would store whatever the uploader
    // chose (EXIF, animation, a polyglot that is also HTML) and serve it from our origin.
    let bytes: Uint8Array;
    try {
      bytes = await normaliseAvatar(original);
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof AvatarImageError ? error.message : "That image could not be processed.",
      };
    }

    const contentType = "image/jpeg";
    const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
    const file = `${owner.replace(/[^a-z0-9._-]/gi, "_")}-${hash}.jpg`;
    await deps.deps.store.objects.put(avatarKey(file), bytes, contentType);

    const existing = await deps.deps.store.avatars.get(owner);
    await deps.deps.store.avatars.put(
      {
        id: owner,
        version: (existing?.version ?? 0) + 1,
        login: owner,
        file,
        contentType,
        hash,
        updatedAt: deps.now(),
      },
      existing?.version ?? 0,
    );
    return { ok: true, contentType, bytes: bytes.length };
  }

  web.post("/settings/avatar", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const form = await c.req.parseBody();
    const stored = await storeAvatar(login, form.avatar);
    if (!stored.ok) return c.text(`${stored.message}\n`, 422);

    await auditWeb(c, deps, {
      action: "profile.avatar",
      claims: { sub: login, login },
      target: login,
      detail: { type: stored.contentType, bytes: stored.bytes },
    });
    return c.redirect("/settings/profile?status=saved", 303);
  });

  /**
   * Deleting an avatar is an ordinary preference, not a tombstone: the next SSO sign-in
   * refills it from the provider (0061), which is why it is not labelled "remove
   * permanently".
   */
  web.get("/settings/avatar/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return c.render(
      <ConfirmPage
        title="Remove your avatar"
        description="Profile · avatar"
        consequence="Your profile goes back to the generated mark for your handle. The uploaded image is deleted."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your name, bio and profile links.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account and every repository you can reach.
            </li>
          </ul>
        }
        action="/settings/avatar/delete"
        fields={[["confirm", "1"]]}
        submit="Remove avatar"
        cancelHref="/settings/profile"
        cancelLabel="Keep avatar"
        note="Nothing is removed until you click."
      />,
      { title: "Remove your avatar", viewer: { login } },
    );
  });

  web.post("/settings/avatar/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const existing = await deps.deps.store.avatars.get(login);
    if (existing) {
      await deps.deps.store.avatars.delete(login, existing.version);
      await auditWeb(c, deps, {
        action: "profile.delete",
        claims: { sub: login, login },
        target: login,
        detail: { kind: "avatar" },
      });
    }
    return c.redirect("/settings/profile?status=removed", 303);
  });

  /**
   * "Only if none is set." A person who uploaded a picture or deleted one has made a
   * decision; a provider that keeps sending its own must not undo it.
   */
  async function refillAvatarFromProvider(login: string, picture?: string): Promise<void> {
    if (!login || !picture) return;
    const store = deps.deps?.store;
    if (!store) return;
    try {
      if (await store.avatars.has(login)) return;
      const bytes = await fetchProviderAvatar(picture, {
        allowPrivate: deps.deps.allowPrivateAvatars === true,
      });
      const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
      const file = `${login.replace(/[^a-z0-9._-]/gi, "_")}-${hash}.jpg`;
      await store.objects.put(avatarKey(file), bytes, "image/jpeg");
      await store.avatars.put(
        {
          id: login,
          version: 1,
          login,
          file,
          contentType: "image/jpeg",
          hash,
          updatedAt: deps.now(),
        },
        0,
      );
    } catch (error) {
      // A provider picture is a convenience. A sign-in must not fail because it was
      // unreachable, unreadable, or pointed somewhere the guard refuses.
      log.warn("provider avatar skipped", {
        login,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }
  }

  /** A group's avatar is stored under the group key, which is what `/avatars/:key` reads. */
  web.post("/groups/:group/avatar", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!isGroupAdminClaims(await accessOf(await groupClaims(c)), group)) {
      return c.text("Only a group admin can change the group's avatar.\n", 403);
    }

    const form = await c.req.parseBody();
    const stored = await storeAvatar(group, form.avatar);
    if (!stored.ok) return c.text(`${stored.message}\n`, 422);

    await auditWeb(c, deps, {
      action: "group.update",
      claims: { sub: login, login },
      scope: group,
      target: group,
      detail: { avatar: stored.contentType, bytes: stored.bytes },
    });
    return c.redirect(`/groups/${group}/settings?status=saved`, 303);
  });

  web.get("/settings/appearance", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const stored = cookieValue(c.req.header("cookie"), THEME_COOKIE);
    // "dark" was the old name for the same theme; a stored preference must keep working.
    const theme =
      stored === "light" || stored === "dusk" || stored === "dark"
        ? stored === "dark"
          ? "dusk"
          : stored
        : "system";
    return c.render(<AppearancePage theme={theme} saved={c.req.query("status") === "saved"} />, {
      title: "Appearance",
      viewer: { login },
    });
  });

  web.post("/settings/appearance", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const requested = String(form.theme ?? "");
    const value =
      requested === "light" || requested === "dusk" || requested === "dark"
        ? requested === "dark"
          ? "dusk"
          : requested
        : "";
    // "system" clears the cookie so the media query takes over again.
    c.header(
      "set-cookie",
      `${THEME_COOKIE}=${value}; Path=/; SameSite=Lax; Max-Age=${value ? 31_536_000 : 0}`,
    );
    return c.redirect("/settings/appearance?status=saved", 303);
  });

  /**
   * The header toggle. Kept separate from the settings form because it is available
   * signed out: a display preference should not need an account.
   */
  web.post("/settings/theme", async (c) => {
    const form = await c.req.parseBody();
    const requested = String(form.theme ?? "");
    const value =
      requested === "light" || requested === "dusk" || requested === "dark"
        ? requested === "dark"
          ? "dusk"
          : requested
        : "";
    c.header(
      "set-cookie",
      `${THEME_COOKIE}=${value}; Path=/; SameSite=Lax; Max-Age=${value ? 31_536_000 : 0}`,
    );
    return c.redirect(localPath(String(form.next ?? "")), 303);
  });

  /**
   * Consumes a verification token. The link arrives by mail, so the person clicking it is
   * whoever can read that address — which is the proof.
   */
  web.get("/settings/emails/verify", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const token = c.req.query("token") ?? "";

    const record = await deps.deps.store.users.get(login);
    const emails = (record?.emails ?? []).map((entry) => ({ ...entry }));
    const target = emails.find((entry) => entry.token && entry.token === token);
    if (!record || !target) {
      return fail(c, 400, "That verification link is not valid any more.", {
        title: "Verify email",
        viewer: { login },
      });
    }

    target.verified = true;
    delete target.token;
    if (!emails.some((entry) => entry.primary)) target.primary = true;

    await deps.deps.store.users.put(
      { ...record, emails, version: record.version + 1, updatedAt: deps.now() },
      record.version,
    );
    await auditWeb(c, deps, {
      action: "email.verify",
      claims: { sub: login, login },
      target: target.address,
    });
    return c.redirect("/settings/emails?status=verified", 303);
  });

  /**
   * Everything this person authored, as one JSON file. It is assembled from the store
   * rather than the API so it cannot be truncated by pagination.
   */
  web.get("/settings/export", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const mine = (login: string) => login === claims.login;
    const profile = await deps.deps.store.users.get(claims.login);
    const repositories: Array<Record<string, unknown>> = [];
    const issues: Array<Record<string, unknown>> = [];
    const pulls: Array<Record<string, unknown>> = [];

    for (const meta of await deps.deps.store.repositories.list()) {
      if (meta.createdBy.login === claims.login) {
        repositories.push({
          key: meta.key,
          description: meta.description,
          visibility: visibilityOf(meta),
          private: visibilityOf(meta) !== "public",
        });
      }
      const repo = deps.deps.store.repo(meta.key);
      for (const issue of await repo.issues.list()) {
        if (!mine(issue.author.login)) continue;
        issues.push({
          repo: meta.key,
          number: issue.number,
          title: issue.title,
          body: issue.body,
          state: issue.state,
          createdAt: issue.createdAt,
        });
      }
      for (const pull of await repo.pulls.list()) {
        if (!mine(pull.author.login)) continue;
        pulls.push({
          repo: meta.key,
          number: pull.number,
          title: pull.title,
          body: pull.body,
          state: pull.state,
          createdAt: pull.createdAt,
        });
      }
    }

    const body = JSON.stringify(
      {
        exportedAt: new Date(deps.now() * 1000).toISOString(),
        login: claims.login,
        profile: profile ?? null,
        repositories,
        issues,
        pulls,
      },
      null,
      2,
    );

    return c.body(body, 200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${claims.login}-korrekt-export.json"`,
    });
  });

  /**
   * Deletes the account, not the work. A last admin of a Korrekt-managed group is refused:
   * that group would have nobody who can administer it, which is a trap rather than a
   * control.
   */
  /** The confirmation the Danger rail item lands on; the POST below is the act itself. */
  web.get("/settings/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    return c.render(<DeleteAccountPage login={claims.login} />, {
      title: "Delete account",
      viewer: { login: claims.login },
    });
  });

  web.post("/settings/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== claims.login) {
      return c.text(`Type ${claims.login} to confirm.\n`, 422);
    }

    const blocking = (await deps.deps.store.groups.list()).filter((group) => {
      const source = group.membershipSource === "korrekt";
      return (
        source && (group.admins ?? []).includes(claims.login) && (group.admins ?? []).length === 1
      );
    });
    if (blocking.length > 0) {
      return c.text(
        `Add another admin to ${blocking.map((group) => group.key).join(", ")} first.\n`,
        409,
      );
    }

    const record = await deps.deps.store.users.get(claims.login);
    if (record) await deps.deps.store.users.delete(record.id, record.version);
    for (const edge of await deps.deps.store.follows.list()) {
      if (edge.follower === claims.login || edge.followee === claims.login) {
        await deps.deps.store.follows.delete(edge.id, edge.version);
      }
    }
    const avatar = await deps.deps.store.avatars.get(claims.login);
    if (avatar) await deps.deps.store.avatars.delete(avatar.id, avatar.version);

    for (const session of await deps.deps.store.sessions.list()) {
      if (session.login !== claims.login || session.endedAt !== undefined) continue;
      await deps.deps.store.sessions.put(
        { ...session, endedAt: deps.now(), version: session.version + 1 },
        session.version,
      );
      if (!(await deps.deps.store.revocations.has(session.id))) {
        await deps.deps.store.revocations.put(
          {
            id: session.id,
            sub: claims.sub,
            exp: deps.now() + 60 * 60 * 24 * 30,
            revokedAt: deps.now(),
            reason: "account deleted",
            version: 1,
          },
          0,
        );
      }
    }

    await auditWeb(c, deps, { action: "profile.delete", claims, target: claims.login });
    c.header("Set-Cookie", deps.session.clearCookie());
    return c.redirect("/", 303);
  });

  web.post("/users/:login/follow", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const target = c.req.param("login") ?? "";
    const form = await c.req.parseBody();
    const unfollow = String(form.action ?? "") === "unfollow";
    await apiCall(c, `/user/following/${encodeURIComponent(target)}`, {
      method: unfollow ? "DELETE" : "PUT",
    });
    return c.redirect(`/users/${target}`, 303);
  });

  web.post("/users/:login/block", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const target = c.req.param("login") ?? "";
    const form = await c.req.parseBody();
    const unblock = String(form.action ?? "") === "unblock";
    await apiCall(c, `/user/blocks/${encodeURIComponent(target)}`, {
      method: unblock ? "DELETE" : "PUT",
    });
    return c.redirect(`/users/${target}`, 303);
  });

  /** Blocking (0087): the signed-in person's own list, which nobody else can read. */
  web.get("/settings/blocks", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const summary = await apiJson<{ blocked: string[] }>(c, "/user/blocked_summary");
    const status = c.req.query("status");
    return c.render(
      <BlockedUsersPage
        blocked={summary?.blocked ?? []}
        {...(status === "blocked" ? { flash: "Blocked." } : {})}
        {...(status === "unblocked" ? { flash: "Unblocked." } : {})}
        {...(c.req.query("error") ? { error: c.req.query("error") as string } : {})}
      />,
      { title: "Blocked people", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/blocks", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const login = String(form.login ?? "")
      .trim()
      .toLowerCase();
    const response = await apiCall(c, `/user/blocks/${encodeURIComponent(login)}`, {
      method: "PUT",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/blocks?error=${encodeURIComponent(error.message ?? "That is not a person here.")}`,
        303,
      );
    }
    return c.redirect("/settings/blocks?status=blocked", 303);
  });

  web.post("/settings/blocks/:login/remove", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/blocks/${encodeURIComponent(c.req.param("login"))}`, {
      method: "DELETE",
    });
    return c.redirect("/settings/blocks?status=unblocked", 303);
  });

  web.get("/settings/sessions", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const revoked = new Set((await deps.deps.store.revocations.list()).map((record) => record.id));
    const active = (await deps.deps.store.sessions.list())
      .filter(
        (record) =>
          record.login === claims.login && record.endedAt === undefined && !revoked.has(record.id),
      )
      .sort((left, right) => right.lastSeenAt - left.lastSeenAt);

    return c.render(
      <SessionsPage
        sessions={active.map((record) => ({
          id: record.id,
          createdAt: record.createdAt,
          lastSeenAt: record.lastSeenAt,
          userAgent: record.userAgent,
          ip: record.ip,
          current: record.id === claims.jti,
        }))}
      />,
      { title: "Sessions", viewer: { login: claims.login } },
    );
  });

  /**
   * Signing out everywhere writes every session `jti` into the same revocation list access
   * tokens use (D24), then clears this browser's cookie. Nothing else has to change: the
   * session verifier already refuses a revoked `jti`.
   */
  web.get("/settings/sessions/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    return c.render(
      <ConfirmPage
        title="Sign out everywhere"
        description="Settings · sessions"
        consequence="Every session for this account, including this one, is revoked. You will have to sign in again on every device."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your access tokens; they are separate and still work.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account, profile and repositories.
            </li>
          </ul>
        }
        action="/settings/sessions/revoke"
        fields={[["confirm", "1"]]}
        submit="Sign out everywhere"
        cancelHref="/settings/sessions"
        cancelLabel="Keep sessions"
        note="Nothing changes until you click."
      />,
      { title: "Sign out everywhere", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/sessions/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm that every session should end. Nothing was changed.\n", 422);
    }

    for (const record of await deps.deps.store.sessions.list()) {
      if (record.login !== claims.login || record.endedAt !== undefined) continue;
      try {
        if (!(await deps.deps.store.revocations.has(record.id))) {
          await deps.deps.store.revocations.put(
            {
              id: record.id,
              sub: claims.sub,
              exp: deps.now() + 60 * 60 * 24 * 30,
              revokedAt: deps.now(),
              reason: "signed out everywhere",
              version: 1,
            },
            0,
          );
        }
        await deps.deps.store.sessions.put(
          { ...record, endedAt: deps.now(), version: record.version + 1 },
          record.version,
        );
      } catch (error) {
        log.warn("could not end a session", { error });
      }
    }

    await auditWeb(c, deps, {
      action: "session.revoke",
      claims,
      target: claims.login,
    });
    c.header("Set-Cookie", deps.session.clearCookie());
    return c.redirect("/login", 303);
  });

  web.get("/settings/emails", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const emails =
      (await apiJson<
        Array<{ email: string; primary: boolean; verified: boolean; visibility: string }>
      >(c, "/user/emails")) ?? [];
    return c.render(
      <EmailSettingsPage emails={emails} mailAvailable={Boolean(deps.deps.mailFrom)} />,
      {
        title: "Emails",
        viewer: { login },
      },
    );
  });

  web.post("/settings/emails", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const address = String(form.email ?? "")
      .trim()
      .toLowerCase();

    const added = await apiCall(c, "/user/emails", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address }),
    });
    if (!added.ok) {
      return c.newResponse("That address could not be added.\n", added.status as never);
    }

    // Send the link through the transport from D37. Without a relay the address is added
    // unverified and the page says it cannot be proven here.
    const record = await deps.deps.store.users.get(login);
    const pending = (record?.emails ?? []).find(
      (entry) => entry.address === address && entry.token,
    );
    if (pending?.token && deps.deps.mailFrom) {
      const link = `${deps.publicUrl}/settings/emails/verify?token=${pending.token}`;
      enqueueMail(deps.deps.store, {
        to: address,
        from: deps.deps.mailFrom,
        subject: "Verify your email address",
        text: `Confirm ${address} on Korrekt:\n\n${link}\n`,
        about: "email verification",
        at: deps.now(),
      });
      await auditWeb(c, deps, {
        action: "email.add",
        claims: { sub: login, login },
        target: address,
        detail: { verification_sent: true },
      });
    }

    return c.redirect("/settings/emails?status=added", 303);
  });

  web.post("/settings/emails/primary", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    await apiCall(c, "/user/emails", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: String(form.email ?? ""), primary: true }),
    });
    return c.redirect("/settings/emails", 303);
  });

  web.get("/settings/emails/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const email = (c.req.query("email") ?? "").trim();
    if (!email) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${email}`}
        description="Settings · emails"
        consequence="This address stops being able to receive sign-in codes for this account. If it is your only verified address, you will need another way in."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your other email addresses.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account, tokens and passkeys.
            </li>
          </ul>
        }
        action="/settings/emails/delete"
        fields={[
          ["email", email],
          ["confirm", "1"],
        ]}
        submit={`Remove ${email}`}
        cancelHref="/settings/emails"
        cancelLabel="Keep address"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${email}`, viewer: { login } },
    );
  });

  web.post("/settings/emails/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    await apiCall(c, `/user/emails?email=${encodeURIComponent(String(form.email ?? ""))}`, {
      method: "DELETE",
    });
    return c.redirect("/settings/emails", 303);
  });

  web.get("/settings/notifications", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const prefs = await apiJson<{
      email_available: boolean;
      email: boolean;
      events: Record<string, boolean>;
      address: string | null;
    }>(c, "/user/notification-preferences");
    return c.render(
      <NotificationSettingsPage
        available={prefs?.email_available ?? false}
        email={prefs?.email ?? false}
        events={prefs?.events ?? {}}
        address={prefs?.address ?? null}
        saved={c.req.query("status") === "saved"}
      />,
      { title: "Notifications", viewer: { login } },
    );
  });

  web.post("/settings/notifications", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const email = form.email === "1";
    // The per-reason set is disabled while email is off, so a save in that state must
    // keep the choices instead of reading the absent fields as "nothing opted in". The
    // API's contract says the same: the master switch leaves the per-reason flags alone.
    let events: Record<string, boolean> = {};
    if (email) {
      for (const reason of [
        "assign",
        "review_requested",
        "mention",
        "comment",
        "state_change",
        "merge",
      ]) {
        events[reason] = form[`event_${reason}`] === "1";
      }
    } else {
      const current = await apiJson<{ events: Record<string, boolean> }>(
        c,
        "/user/notification-preferences",
      );
      // Without the stored set there is nothing to preserve, and writing an empty one
      // would be a silent reset of a choice the reader did not make.
      if (!current) {
        return c.text("Could not read the current notification settings\n", 502);
      }
      events = current.events ?? {};
    }
    const response = await apiCall(c, "/user/notification-preferences", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, events }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save notification settings\n", response.status as never);
    }
    return c.redirect("/settings/notifications?status=saved", 303);
  });

  /** Signing keys (0086): register a public key, list it, remove it. */
  web.get("/settings/keys", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const gpg =
      (await apiJson<
        Array<{
          id: number;
          key_id: string;
          fingerprint: string;
          emails: Array<{ email: string }>;
          created_at: string;
        }>
      >(c, "/user/gpg_keys")) ?? [];
    const ssh =
      (await apiJson<Array<{ id: number; key: string; title: string; created_at: string }>>(
        c,
        "/user/ssh_signing_keys",
      )) ?? [];
    const status = c.req.query("status");
    return c.render(
      <SigningKeysPage
        gpgKeys={gpg.map((key) => ({
          id: key.id,
          keyId: key.key_id,
          fingerprint: key.fingerprint,
          emails: key.emails.map((entry) => entry.email),
          createdAt: Math.floor(new Date(key.created_at).getTime() / 1000),
        }))}
        sshKeys={ssh.map((key) => ({
          id: key.id,
          title: key.title,
          key: key.key,
          createdAt: Math.floor(new Date(key.created_at).getTime() / 1000),
        }))}
        {...(status === "added"
          ? { flash: "Key added. Your next signed commit shows as verified." }
          : {})}
        {...(status === "removed" ? { flash: "Key removed." } : {})}
        {...(c.req.query("error") ? { error: c.req.query("error") as string } : {})}
      />,
      { title: "Signing keys", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/keys/gpg", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user/gpg_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ armored_public_key: String(form.armored_key ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/keys?error=${encodeURIComponent(error.message ?? "That key was not added.")}`,
        303,
      );
    }
    return c.redirect("/settings/keys?status=added", 303);
  });

  web.post("/settings/keys/ssh", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: String(form.key ?? ""), title: String(form.title ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/keys?error=${encodeURIComponent(error.message ?? "That key was not added.")}`,
        303,
      );
    }
    return c.redirect("/settings/keys?status=added", 303);
  });

  web.post("/settings/keys/gpg/:id/delete", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/gpg_keys/${c.req.param("id")}`, { method: "DELETE" });
    return c.redirect("/settings/keys?status=removed", 303);
  });

  web.post("/settings/keys/ssh/:id/delete", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/ssh_signing_keys/${c.req.param("id")}`, { method: "DELETE" });
    return c.redirect("/settings/keys?status=removed", 303);
  });

  web.get("/settings/tokens", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const status = c.req.query("status");
    const flash =
      status === "revoked"
        ? "Token revoked."
        : status === "already"
          ? "That token was already revoked."
          : undefined;
    return renderTokens(c, claims, flash ? { flash } : {});
  });

  web.post("/settings/tokens", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const form = await c.req.parseBody();
    const name = String(form.name ?? "").trim();
    if (!name) return c.text("Give the token a name.\n", 422);
    if (name.length > 80) return c.text("Keep the name to 80 characters or fewer.\n", 422);

    const days = Math.min(365, Math.max(1, Math.floor(Number(form.days ?? "90")) || 90));
    const now = deps.now();
    const minted = mintAccessToken({
      name,
      sub: claims.sub,
      login: claims.login,
      groups: claims.groups,
      scopes: ACCESS_TOKEN_SCOPES,
      now,
      expiresAt: now + days * 86_400,
    });
    await registry.create(minted.record, minted.hash);

    // The record's id and label, never the secret or its hash (0067).
    await auditWeb(c, deps, {
      action: "token.create",
      claims,
      target: claims.login,
      detail: { id: minted.record.id, name, days, source: "browser" },
    });

    return renderTokens(c, claims, { token: minted.token });
  });

  web.get("/settings/security", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    const status = c.req.query("status");
    return c.render(
      <SecuritySettingsPage
        passkeys={listed?.passkeys ?? []}
        flash={
          status === "added"
            ? "Passkey added."
            : status === "removed"
              ? "Passkey removed."
              : undefined
        }
        error={
          status === "refused"
            ? "That change could not be saved. Nothing on this account changed."
            : undefined
        }
      />,
      { title: "Settings", viewer: { login: claims.login } },
    );
  });

  /**
   * A code for a device that is not signed in. Rendered, not redirected: a credential in
   * a query string ends up in history and in every log that records the address.
   */
  web.post("/settings/security/sign-in-code", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const minted = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/user/sign-in-codes",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    return c.render(
      <SecuritySettingsPage
        passkeys={listed?.passkeys ?? []}
        {...(minted.ok && minted.data ? { code: minted.data } : {})}
        error={
          minted.ok
            ? undefined
            : (minted.message ?? "The code could not be minted. Nothing on this account changed.")
        }
      />,
      { title: "Settings", viewer: { login: claims.login } },
    );
  });

  /**
   * The WebAuthn ceremony runs in the browser, so these three routes exist to stand in
   * front of the API: the session cookie is host-only on the web origin and is therefore
   * never sent to the API host, and the browser cannot read it to turn it into a bearer
   * token either.
   */
  web.post("/settings/security/passkeys/options", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.json({ message: "Sign in first." }, 401);
    const answer = await apiAnswer<Record<string, unknown>>(c, "/user/passkeys/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (!answer.ok) {
      return c.json(
        { message: answer.message ?? "The passkey could not be started." },
        answer.status as never,
      );
    }
    return c.json(answer.data ?? {});
  });

  web.post("/settings/security/passkeys", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.json({ message: "Sign in first." }, 401);
    const answer = await apiAnswer<PasskeySummary>(c, "/user/passkeys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await c.req.text(),
    });
    if (!answer.ok) {
      return c.json(
        { message: answer.message ?? "The passkey was refused." },
        answer.status as never,
      );
    }
    return c.json(answer.data ?? {}, 201);
  });

  web.get("/settings/security/passkeys/delete", async (c) => {
    // The row action names the passkey; this page states what removing it costs.

    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const id = (c.req.query("id") ?? "").trim();
    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    const passkey = listed?.passkeys.find((entry) => entry.id === id);
    if (!passkey) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${passkey.name}`}
        description="Settings · security"
        consequence="This device can no longer sign in with that passkey. If it was your only way back in, use another passkey, a one-time code from a device that is signed in, or ask an administrator."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your account and every other passkey.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your access tokens and email addresses.
            </li>
          </ul>
        }
        action="/settings/security/passkeys/delete"
        fields={[
          ["id", passkey.id],
          ["confirm", "1"],
        ]}
        submit={`Remove ${passkey.name}`}
        cancelHref="/settings/security"
        cancelLabel="Keep passkey"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${passkey.name}`, viewer: { login: claims.login } },
    );
  });

  web.post("/settings/security/passkeys/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/settings/security", 303);

    const answer = await apiAnswer(c, `/user/passkeys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    // The answer, not the list afterwards, is the evidence: an id that was never there is
    // absent for the same reason a removed one is, and reporting that as success would be
    // a page congratulating itself over someone else's credential.
    return c.redirect(
      `/settings/security${answer.ok ? "?status=removed" : "?status=refused"}`,
      303,
    );
  });

  web.get("/settings/tokens/:id/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const record = await registry.get(c.req.param("id"));
    // Another person's token answers like one that does not exist: a revocation page is
    // not a way to learn which ids are held.
    if (!record || record.sub !== claims.sub) return c.text("No such token.\n", 404);

    return c.render(
      <ConfirmPage
        title={`Revoke token "${record.name}"`}
        description="Settings · access tokens"
        meta={`Expires ${new Date(record.expiresAt * 1000).toISOString().slice(0, 10)}`}
        consequence="The next request with this token is refused. Any client holding it — gh, a script, a CI job — stops working."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Its row in Revoked tokens, with its name and when you revoked it.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every other token you hold, and your browser sessions.
            </li>
          </ul>
        }
        action="/settings/tokens/revoke"
        fields={[
          ["id", record.id],
          ["confirm", "1"],
        ]}
        submit="Revoke token"
        cancelHref="/settings/tokens"
        cancelLabel="Keep token"
        note="Nothing changes until you click."
      />,
      { title: "Revoke token", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/tokens/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the revocation first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/settings/tokens", 303);

    // A token id is not a capability to revoke someone else's credential: the row must be
    // the caller's, and a row that is not theirs is answered like one that does not exist.
    const record = await registry.get(id);
    if (!record || record.sub !== claims.sub) return c.text("No such token.\n", 404);

    const revoked = await registry.revoke(id, deps.now());
    // A second revoke changes nothing, so it records nothing: an audit entry for a
    // mutation that did not happen is worse than none (0038).
    if (revoked) {
      await auditWeb(c, deps, {
        action: "token.revoke",
        claims,
        target: record.login,
        detail: { id: record.id, name: record.name },
      });
    }
    return c.redirect(`/settings/tokens?status=${revoked ? "revoked" : "already"}`, 303);
  });

  // The mark from the sign-in, at 32px. One file, no icon font, no sprite.
  web.get("/assets/favicon.svg", async () => {
    const svg = await Bun.file(new URL("./public/favicon.svg", import.meta.url)).text();
    return new Response(svg, {
      headers: {
        "content-type": "image/svg+xml",
        // Bundled at build time, so the bytes behind the URL change only with a deploy.
        "cache-control": "public, max-age=86400",
      },
    });
  });

  web.get("/assets/framework.css", async () => {
    const css = readAsset(frameworkFile);
    if (!css) return new Response("/* the design framework is missing */", { status: 404 });
    return new Response(css, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(frameworkFile)}"`,
      },
    });
  });

  web.get("/assets/app.css", async () => {
    const css = readAsset(cssFile);
    if (!css) return new Response("/* the stylesheet is missing */", { status: 404 });
    return new Response(css, {
      headers: {
        "content-type": "text/css; charset=utf-8",
        // The query carries the file's version, so this URL can be cached hard; the ETag
        // is here for the pathological case of a request without one.
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(cssFile)}"`,
      },
    });
  });

  // Plain script, one file: the console's progressive enhancement. Same rule as the
  // stylesheets — the query carries the hash, so an edited script is a new URL.
  web.get("/assets/console.js", async () => {
    const script = readAsset(consoleScriptFile);
    if (!script) return new Response("/* the script is missing */", { status: 404 });
    return new Response(script, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=31536000, immutable",
        etag: `"${assetVersion(consoleScriptFile)}"`,
      },
    });
  });

  web.get("/avatars/:login", async (c) => {
    const login = c.req.param("login");
    const stored = await deps.deps.store.avatars.get(login);

    if (stored) {
      const object = await deps.deps.store.objects.get(avatarKey(stored.file));
      if (object) {
        return c.body(object.body, 200, {
          "content-type": stored.contentType,
          // With `?v=<hash>` the bytes behind a URL never change; without it they can, so
          // the browser has to ask again — otherwise removing an avatar leaves the old
          // face on screen for minutes.
          "cache-control": c.req.query("v") ? "public, max-age=31536000, immutable" : "no-cache",
        });
      }
    }

    // No uploaded face: a generated one, the same for a login every time (D50). Nothing
    // from the login is interpolated into the markup, so there is no string to escape.
    const svg = generatedAvatar(login);
    return c.body(svg, 200, {
      "content-type": "image/svg+xml",
      // Same reasoning: the generated tile replaces an uploaded one at the same URL.
      "cache-control": "no-cache",
    });
  });

  web.get("/new/issue", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    // One listing, two answers: what can be written to, and how many were left out
    // because an archived repository is read-only. `/user/repos` answers from the
    // registry, which can list a key this store has no record of; opening an issue
    // there would 404, so the picker only offers repositories the store holds.
    const known = new Set((await deps.deps.store.repositories.list()).map((meta) => meta.key));
    const writable =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.filter(
        (repo) => repo.permissions?.push && known.has(repo.full_name),
      ) ?? [];
    const repos = writable.filter((repo) => !repo.archived);
    const archived = writable.length - repos.length;
    return c.render(
      <PickIssueRepoPage
        repos={repos.map((repo) => ({
          full_name: repo.full_name,
          visibility: repo.visibility,
          private: repo.private,
        }))}
        archived={archived}
      />,
      { title: "New issue", viewer: { login } },
    );
  });

  web.get("/groups/new", async (c) => {
    const login = await viewer(c);
    const canCreate = isAdminClaims(await accessOf(await groupClaims(c)));
    if (!login && !canCreate) return c.redirect("/login", 303);
    return c.render(<NewGroupPage canCreate={canCreate} login={login} />, {
      title: "New group",
      viewer: login ? { login } : null,
    });
  });

  web.get("/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return c.render(<NewRepoPage viewer={login} />, {
      title: "New repository",
      viewer: { login },
    });
  });

  web.post("/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const form = await c.req.parseBody();
    const owner = String(form.owner ?? login).trim() || login;
    const name = String(form.name ?? "").trim();
    if (!name) return c.text("A name is required\n", 422);

    const path = owner === login ? "/user/repos" : `/orgs/${owner}/repos`;
    const response = await apiCall(c, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        description: String(form.description ?? ""),
        visibility: isVisibility(form.visibility) ? form.visibility : "organisation",
        auto_init: form.auto_init === "1",
      }),
    });

    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the repository.", {
        title: "New repository",
        viewer: { login },
      });
    }

    return c.redirect(`/${owner}/${name}`, 303);
  });

  web.get("/search", async (c) => {
    const login = await viewer(c);
    const query = (c.req.query("q") ?? "").trim();
    if (!query) {
      return c.render(<SearchPage query="" repos={[]} issues={[]} viewer={login} />, {
        title: "Search",
        viewer: login ? { login } : null,
      });
    }

    const repos =
      (
        await apiJson<{ items: RepoJson[] }>(
          c,
          `/search/repositories?q=${encodeURIComponent(query)}&per_page=50`,
        )
      )?.items ?? [];
    const issues =
      (
        await apiJson<{
          items: Array<{
            number: number;
            title: string;
            state: string;
            html_url: string;
            repository_url: string;
            user?: { login: string } | null;
            pull_request?: unknown;
          }>;
        }>(c, `/search/issues?q=${encodeURIComponent(query)}&per_page=50`)
      )?.items ?? [];
    const code =
      (
        await apiJson<{
          items: Array<{
            name: string;
            path: string;
            html_url: string;
            repository: { full_name: string };
            text_matches?: Array<{ fragment: string }>;
          }>;
        }>(c, `/search/code?q=${encodeURIComponent(query)}&per_page=50`)
      )?.items ?? [];

    return c.render(
      <SearchPage query={query} repos={repos} issues={issues} code={code} viewer={login} />,
      {
        title: `Search: ${query}`,
        viewer: login ? { login } : null,
      },
    );
  });

  /**
   * The personal dashboards (P14). Read from the store rather than by looping over the
   * REST issue list: the visible repositories come from the API (one access decision per
   * repository), and then a projection read is cheaper and can see comments, which the
   * list endpoint does not include.
   */
  async function dashboard(
    c: WebContext,
    kind: "issues" | "pulls",
    login: string,
  ): Promise<Response | undefined> {
    const repos =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.map((repo) => repo.full_name) ??
      [];
    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const defaultView = kind === "issues" ? "assigned" : "review";
    const view = c.req.query("view") ?? defaultView;
    // The same parser the API uses (src/lib/search-query.ts), so a qualifier means one
    // thing everywhere rather than drifting into a second, weaker dialect here.
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const searching = query.terms.length > 0 || query.clauses.length > 0;

    const items: DashboardItem[] = [];
    const counts: Record<string, number> = {};
    const openOnly = state === "open";
    // `is:`/`state:` in the query decide the state; otherwise the page's toggle does.
    const stateInQuery = query.clauses.some(
      (clause) => clause.qualifier === "is" || clause.qualifier === "state",
    );

    for (const repoKey of repos) {
      const repo = deps.deps.store.repo(repoKey);
      const labels = new Map((await repo.labels.list()).map((label) => [label.name, label.color]));
      const milestones = new Map(
        (await repo.milestones.list()).map((item) => [item.number, item.title]),
      );
      const comments = await repo.comments.list();
      const reviewedBy = new Map<number, string[]>();
      for (const review of await repo.reviews.list()) {
        const logins = reviewedBy.get(review.pullNumber) ?? [];
        logins.push(review.author.login);
        reviewedBy.set(review.pullNumber, logins);
      }
      const reviewComments = new Map<number, Array<{ body: string; login: string }>>();
      for (const comment of await repo.reviewComments.list()) {
        const bodies = reviewComments.get(comment.pullNumber) ?? [];
        bodies.push({ body: comment.body, login: comment.author.login });
        reviewComments.set(comment.pullNumber, bodies);
      }

      const thread = (subjectType: "issue" | "pull", number: number) => {
        const texts: string[] = [];
        const mentions: string[] = [];
        const record = (body: string, author: string) => {
          texts.push(body);
          // Mentioning yourself does not put the issue on your own dashboard.
          if (author.toLowerCase() === login.toLowerCase()) return;
          for (const match of body.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
            if (match[1]) mentions.push(match[1]);
          }
        };

        for (const comment of comments) {
          if (comment.subjectType !== subjectType || comment.subjectNumber !== number) continue;
          record(comment.body, comment.author.login);
        }
        // Review comments are comments on the pull request, so a mention there is a
        // mention here as well.
        if (subjectType === "pull") {
          for (const comment of reviewComments.get(number) ?? [])
            record(comment.body, comment.login);
        }
        return { texts, mentions };
      };

      const entries =
        kind === "issues"
          ? (await repo.issues.list()).map((issue) => {
              const discussion = thread("issue", issue.number);
              const subject: SearchSubject = {
                kind: "issue",
                repo: repoKey,
                title: issue.title,
                body: issue.body,
                comments: discussion.texts,
                state: issue.state,
                author: issue.author.login,
                assignees: issue.assignees,
                labels: issue.labels,
                milestone:
                  issue.milestone === undefined ? "" : (milestones.get(issue.milestone) ?? ""),
                milestoneNumber: issue.milestone ?? 0,
                mentions: discussion.mentions,
                createdAt: issue.createdAt,
                updatedAt: issue.updatedAt,
                commentCount: discussion.texts.length,
              };
              return {
                number: issue.number,
                title: issue.title,
                state: issue.state as string,
                author: issue.author.login,
                assignees: issue.assignees,
                labels: issue.labels.map((name) => ({
                  name,
                  color: labels.get(name) ?? "888888",
                })),
                updatedAt: issue.updatedAt,
                subject,
              };
            })
          : (await repo.pulls.list()).map((pull) => {
              const discussion = thread("pull", pull.number);
              const subject: SearchSubject = {
                kind: "pull",
                repo: repoKey,
                title: pull.title,
                body: pull.body,
                comments: discussion.texts,
                state: pull.state,
                draft: pull.draft,
                author: pull.author.login,
                requestedReviewers: pull.requestedReviewers ?? [],
                reviewedBy: reviewedBy.get(pull.number) ?? [],
                mentions: discussion.mentions,
                createdAt: pull.createdAt,
                updatedAt: pull.updatedAt,
                commentCount: discussion.texts.length,
              };
              return {
                number: pull.number,
                title: pull.title,
                state: pull.state as string,
                author: pull.author.login,
                assignees: pull.requestedReviewers ?? [],
                labels: [] as Array<{ name: string; color: string }>,
                updatedAt: pull.updatedAt,
                subject,
              };
            });

      for (const entry of entries) {
        const matches: Record<string, boolean> = {
          assigned: entry.assignees.some((login_) => login_.toLowerCase() === login.toLowerCase()),
          created: entry.author.toLowerCase() === login.toLowerCase(),
          mentioned: (entry.subject.mentions ?? []).some(
            (login_) => login_.toLowerCase() === login.toLowerCase(),
          ),
        };
        if (kind === "pulls") matches.review = matches.assigned === true;

        // Counts are for the current state filter, so a tab never promises more than it
        // shows.
        for (const [name, hit] of Object.entries(matches)) {
          if (!hit) continue;
          if (openOnly !== (entry.state === "open")) continue;
          counts[name] = (counts[name] ?? 0) + 1;
        }

        if (searching) {
          // The query says whose work you want, so it replaces the tab rather than
          // intersecting with one chosen before you typed.
          if (!matchesSearchQuery(query, entry.subject, { viewer: login })) continue;
          if (!stateInQuery && openOnly !== (entry.state === "open")) continue;
        } else {
          if (!matches[view]) continue;
          if (openOnly !== (entry.state === "open")) continue;
        }

        items.push({
          repo: repoKey,
          number: entry.number,
          title: entry.title,
          state: entry.state,
          kind: kind === "issues" ? "issue" : "pull",
          labels: entry.labels,
          updatedAt: entry.updatedAt,
        });
      }
    }

    items.sort((left, right) => right.updatedAt - left.updatedAt);

    const tabs =
      kind === "issues"
        ? [
            { id: "assigned", label: "Assigned", count: counts.assigned ?? 0 },
            { id: "created", label: "Created", count: counts.created ?? 0 },
            { id: "mentioned", label: "Mentioned", count: counts.mentioned ?? 0 },
          ]
        : [
            { id: "review", label: "Review requested", count: counts.review ?? 0 },
            { id: "created", label: "Created", count: counts.created ?? 0 },
            { id: "mentioned", label: "Mentioned", count: counts.mentioned ?? 0 },
          ];

    const filter = (
      <form
        class="search search--page dashboard-search"
        role="search"
        method="get"
        action={`/${kind}`}
      >
        <input
          type="search"
          name="q"
          value={query.raw}
          placeholder={kind === "issues" ? "Search your issues" : "Search your pull requests"}
          aria-label="Search"
        />
        {view !== defaultView ? <input type="hidden" name="view" value={view} /> : null}
        {state === "closed" ? <input type="hidden" name="state" value="closed" /> : null}
      </form>
    );

    return c.render(
      <DashboardPage
        kind={kind}
        tabs={tabs}
        active={view}
        state={state}
        items={items}
        viewer={login}
        filter={filter}
      />,
      { title: kind === "issues" ? "Your issues" : "Your pull requests", viewer: { login } },
    );
  }

  web.get("/issues", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return (await dashboard(c, "issues", login)) as Response;
  });

  web.get("/pulls", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return (await dashboard(c, "pulls", login)) as Response;
  });

  web.get("/notifications", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const threads =
      (await apiJson<
        Array<{
          id: number;
          unread: boolean;
          reason: string;
          updated_at: string;
          repository: { full_name: string };
          subject: { title: string; type: string; url: string; number?: number };
        }>
      >(c, "/notifications?all=true&per_page=100")) ?? [];
    return c.render(<NotificationsPage threads={threads} />, {
      title: "Notifications",
      viewer: { login },
    });
  });

  web.post("/notifications/read-all", async (c) => {
    await apiCall(c, "/notifications", { method: "PUT" });
    return c.redirect("/notifications", 303);
  });

  web.post("/notifications/:id/read", async (c) => {
    await apiCall(c, `/notifications/threads/${c.req.param("id")}`, {
      method: "PATCH",
    });
    return c.redirect("/notifications", 303);
  });

  // The three pages the footer links to. They are public on purpose: a person deciding
  // whether to trust an instance should not have to sign in to read them.
  // Documentation (0063). Public by design: it describes the software, not the instance,
  // and only `user/` and `admin/` are published (0064).
  web.get("/docs", async (c) => {
    const page = renderDoc("README.md");
    if (!page) return c.notFound();
    const login = await viewer(c);
    return c.render(<DocsPage sections={loadNavigation()} html={page.html} current="/docs" />, {
      title: "Documentation",
      viewer: login ? { login } : null,
    });
  });

  web.get("/docs/:area/:slug", async (c) => {
    const relative = docPath(c.req.param("area"), c.req.param("slug"));
    const page = relative ? renderDoc(relative) : undefined;
    if (!page) return c.notFound();
    const login = await viewer(c);
    return c.render(
      <DocsPage
        sections={loadNavigation()}
        html={page.html}
        current={`/docs/${c.req.param("area")}/${c.req.param("slug")}`}
      />,
      { title: page.title, viewer: login ? { login } : null },
    );
  });

  // Public pages still know who is reading them: the shell carries the same account menu,
  // unread dot and section rail for a visitor and for a signed-in person.
  web.get("/terms", async (c) => {
    const login = await viewer(c);
    return c.render(<TermsPage />, {
      title: "Terms",
      viewer: login ? { login } : null,
    });
  });

  web.get("/security", async (c) => {
    const login = await viewer(c);
    return c.render(
      <SecurityPage
        contactUrl={deps.contactUrl ?? "https://github.com/Korrekt/korrekt/security/advisories/new"}
      />,
      { title: "Security", viewer: login ? { login } : null },
    );
  });

  web.get("/status", async (c) => {
    const login = await viewer(c);
    const ready = deps.deps.registry.ready();
    const error = deps.deps.registry.lastError?.() ?? null;
    return c.render(
      <StatusPage
        ready={ready}
        gitReady={ready}
        // The registry's own words, when it has any; a repository count is an operator's
        // business, not a visitor's.
        detail={error ? error.slice(0, 120) : null}
      />,
      { title: "Status", viewer: login ? { login } : null },
    );
  });

  web.get("/admin", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    // The overview doubles as the guard: the admin namespace answers a non-administrator
    // with a 404, so no report here means "not you" before it means "not now".
    const overview = await apiJson<AdminOverview>(c, "/admin/overview");
    if (!overview) {
      return fail(c, 403, "Admin access is required.", {
        title: "Admin",
        viewer: { login },
      });
    }

    // The tables load alongside each other and each may be missing: a console whose
    // user list timed out is still more use than no console at all.
    const [users, groups, repositories, revocations] = await Promise.all([
      apiJson<AdminUsers>(c, "/admin/users"),
      apiJson<AdminGroups>(c, "/admin/groups"),
      apiJson<AdminRepository[]>(c, "/admin/repositories"),
      apiJson<AdminRevocation[]>(c, "/admin/revocations"),
    ]);

    // The on-demand pass redirects here with what it did, so the console reports an action
    // rather than starting one and going quiet.
    const pass = c.req.query("pass");
    const maintenance = pass
      ? {
          runs: Number(c.req.query("runs") ?? 0),
          jobs: Number(c.req.query("jobs") ?? 0),
          artifacts: Number(c.req.query("artifacts") ?? 0),
          notifications: Number(c.req.query("notifications") ?? 0),
          requeued: Number(c.req.query("requeued") ?? 0),
          failed: Number(c.req.query("failed") ?? 0),
        }
      : undefined;

    return c.render(
      <AdminPage
        overview={overview}
        users={users}
        groups={groups}
        repositories={repositories}
        revocations={revocations}
        {...(maintenance ? { maintenance } : {})}
      />,
      { title: "Admin", viewer: { login } },
    );
  });

  web.post("/admin/maintenance", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const answer = await apiAnswer<{
      retention: { runs: number; jobs: number; artifacts: number; notifications: number };
      reap: { requeued: number; failed: number };
    }>(c, "/admin/maintenance", { method: "POST" });
    if (!answer.ok) {
      return fail(c, 403, "Admin access is required.", { title: "Admin", viewer: { login } });
    }
    const result = answer.data;

    const query = new URLSearchParams({
      pass: "1",
      runs: String(result.retention.runs),
      jobs: String(result.retention.jobs),
      artifacts: String(result.retention.artifacts),
      notifications: String(result.retention.notifications),
      requeued: String(result.reap.requeued),
      failed: String(result.reap.failed),
    });
    return c.redirect(`/admin?${query.toString()}`, 303);
  });

  // Every action the recorder knows, so the filter is a list rather than a guess.
  // The filter offers every action the log can hold. Keeping a second list here is how
  // the identity and mirror actions became unfilterable for as long as nobody looked.
  const auditActions: string[] = [...AUDIT_ACTIONS];

  interface AuditJson {
    total_count: number;
    page: number;
    per_page: number;
    audit_log: Array<{
      id: string;
      at: number;
      actor: { sub: string; login: string };
      action: string;
      scope: string;
      target: string;
      ip?: string;
      userAgent?: string;
      detail?: Record<string, string | number | boolean>;
    }>;
  }

  web.get("/admin/audit", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const params = new URL(c.req.url).searchParams;
    const forwarded = new URLSearchParams();
    for (const key of ["actor", "action", "since", "until", "page"]) {
      const value = params.get(key);
      if (value) forwarded.set(key, value);
    }
    if (params.get("format") === "csv") {
      forwarded.set("format", "csv");
      forwarded.set("per_page", "200");
      return csvProxy(c, `/admin/audit?${forwarded.toString()}`);
    }

    const result = await apiJson<AuditJson>(c, `/admin/audit?${forwarded.toString()}`);
    if (!result) {
      c.status(403);
      return fail(c, 403, "Admin access is required.", {
        title: "Audit log",
        viewer: { login },
      });
    }

    return c.render(
      <AuditLogPage
        title="Audit log"
        description="Every recorded action on this installation, newest first."
        entries={result.audit_log}
        total={result.total_count}
        page={result.page}
        perPage={result.per_page}
        actionPath="/admin/audit"
        filters={{
          ...(params.get("actor") ? { actor: params.get("actor") as string } : {}),
          ...(params.get("action") ? { action: params.get("action") as string } : {}),
          ...(params.get("since") ? { since: params.get("since") as string } : {}),
          ...(params.get("until") ? { until: params.get("until") as string } : {}),
        }}
        actions={auditActions}
        note="Records are append-only and never rewritten. Credentials are never stored: a token appears only as the identifier that was revoked."
      />,
      { title: "Audit log", viewer: { login } },
    );
  });

  /**
   * A source archive, streamed from the API (0080). The browser holds a session on this
   * host and not on the API's, so the download goes through here rather than to a URL the
   * API host would refuse for a private repository.
   */
  web.get("/:owner/:repo/archive/*", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const at = c.req.path.indexOf("/archive/");
    const rest = c.req.path.slice(at + "/archive/".length);
    const response = await apiCall(c, `/repos/${key}/archive/${rest}`);
    if (!response.ok) {
      return fail(c, response.status, "That archive could not be built.", {
        title: "Archive",
        viewer: login ? { login } : null,
      });
    }
    return c.body(await response.arrayBuffer(), 200, {
      "content-type": response.headers.get("content-type") ?? "application/zip",
      "content-disposition":
        response.headers.get("content-disposition") ??
        `attachment; filename="${key.split("/")[1] ?? "archive"}.zip"`,
    });
  });

  /**
   * The store and its queues, rendered from the admin route that has answered since the
   * store grew leases (0025). A non-administrator is refused the way the API refuses:
   * the namespace answers 404, and this page turns that into "you may not".
   */
  web.get("/admin/diagnostics", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const answer = await apiAnswer<DiagnosticsAnswer>(c, "/admin/diagnostics");
    if (!answer.ok) {
      return fail(c, 403, "Admin access is required.", {
        title: "Diagnostics",
        viewer: { login },
      });
    }
    return c.render(<AdminDiagnosticsPage answer={answer.data} />, {
      title: "Diagnostics",
      viewer: { login },
    });
  });

  web.get("/admin/identity", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const answer = await apiAnswer<{ providers: AdminProvider[] }>(c, "/admin/identity/providers");
    // The admin namespace answers a non-administrator with 404, so no answer here means
    // "not you" before it means "not now".
    if (!answer.ok) {
      return fail(c, 403, "Admin access is required.", {
        title: "Identity",
        viewer: { login },
      });
    }

    const status = c.req.query("status");
    const minted =
      status === "minted"
        ? {
            login: c.req.query("login") ?? "",
            code: c.req.query("code") ?? "",
            expiresAt: Number(c.req.query("expires") ?? 0),
          }
        : undefined;

    return c.render(
      <AdminIdentityPage
        providers={answer.data?.providers ?? []}
        {...(minted ? { minted } : {})}
        {...(status === "added" ? { flash: "Provider added." } : {})}
        {...(status === "removed" ? { flash: "Provider removed." } : {})}
      />,
      { title: "Identity", viewer: { login } },
    );
  });

  web.post("/admin/identity/providers", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();

    const answer = await apiAnswer<AdminProvider>(c, "/admin/identity/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? "").trim(),
        issuer: String(form.issuer ?? "").trim(),
        clientId: String(form.clientId ?? "").trim(),
        clientSecret: String(form.clientSecret ?? ""),
        groupsClaim: String(form.groupsClaim ?? "").trim() || undefined,
        unmappedGroups: form.unmappedGroups === "keep" ? "keep" : "drop",
        enabled: form.enabled === "1",
        autoProvision: form.autoProvision === "1",
      }),
    });
    if (!answer.ok) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={answer.message ?? "The provider was refused."}
        />,
        { title: "Identity", viewer: { login } },
      );
    }
    return c.redirect("/admin/identity?status=added", 303);
  });

  web.get("/admin/identity/providers/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const id = (c.req.query("id") ?? "").trim();
    const providers =
      (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))?.providers ??
      [];
    const provider = providers.find((entry) => entry.id === id);
    if (!provider) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${provider.name}`}
        description="Admin · identity"
        meta={provider.issuer}
        consequence="This provider stops offering sign-in. Accounts it created keep working with a passkey or a one-time code from an administrator."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every account and its links to other providers.
            </li>
            <li>
              <Icon name="check" size={18} />
              One-time codes already issued.
            </li>
          </ul>
        }
        action="/admin/identity/providers/delete"
        fields={[
          ["id", provider.id],
          ["confirm", "1"],
        ]}
        submit={`Remove ${provider.name}`}
        cancelHref="/admin/identity"
        cancelLabel="Keep provider"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${provider.name}`, viewer: { login } },
    );
  });

  web.post("/admin/identity/providers/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/admin/identity", 303);

    const answer = await apiCall(c, `/admin/identity/providers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return c.redirect(`/admin/identity${answer.ok ? "?status=removed" : "?status=refused"}`, 303);
  });

  web.post("/admin/identity/sign-in-codes", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();

    const answer = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/admin/identity/sign-in-codes",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          login: String(form.login ?? "").trim(),
          ...(String(form.reason ?? "").trim() ? { reason: String(form.reason) } : {}),
        }),
      },
    );
    if (!answer.ok || !answer.data) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={
            (answer.ok ? undefined : answer.message) ??
            "The code could not be minted for that login."
          }
        />,
        { title: "Identity", viewer: { login } },
      );
    }

    // The code is shown once, in the URL of the redirect the operator lands on. It is not
    // stored anywhere in plaintext, so a page reload loses it — which is the point.
    const query = new URLSearchParams({
      status: "minted",
      login: answer.data.login,
      code: answer.data.code,
      expires: String(answer.data.expiresAt),
    });
    return c.redirect(`/admin/identity?${query.toString()}`, 303);
  });

  /**
   * An administrator creates an account and lands on the page that shows its first
   * sign-in code (0079). The code is in the redirect for the same reason the mint route
   * puts it there: it is shown once, because nothing keeps the plaintext.
   */
  web.post("/admin/identity/accounts", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const answer = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/admin/identity/accounts",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          login: String(form.login ?? "").trim(),
          ...(String(form.displayName ?? "").trim()
            ? { displayName: String(form.displayName).trim() }
            : {}),
        }),
      },
    );
    if (!answer.ok || !answer.data) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={
            (answer.ok ? undefined : answer.message) ??
            "The account could not be created with that login."
          }
        />,
        { title: "Identity", viewer: { login } },
      );
    }
    const query = new URLSearchParams({
      status: "minted",
      login: answer.data.login,
      code: answer.data.code,
      expires: String(answer.data.expiresAt),
    });
    return c.redirect(`/admin/identity?${query.toString()}`, 303);
  });

  web.post("/admin/revocations", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the revocation first. Nothing was changed.\n", 422);
    }
    const jti = String(form.jti ?? "").trim();
    if (!jti) return c.text("A token identifier is required.\n", 422);
    const answer = await apiAnswer(c, "/admin/revocations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jti,
        ...(String(form.sub ?? "").trim() ? { sub: String(form.sub).trim() } : {}),
        ...(String(form.reason ?? "").trim() ? { reason: String(form.reason).trim() } : {}),
      }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "Could not revoke the token.", {
        title: "Admin",
        viewer: { login },
      });
    }
    return c.redirect("/admin", 303);
  });

  web.get("/admin/revocations/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const jti = (c.req.query("jti") ?? "").trim();
    if (!jti) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Un-revoke token"
        description="Admin · revocations"
        meta={jti}
        consequence="This token is accepted again until it expires. Only do this when the revocation was a mistake."
        action="/admin/revocations/delete"
        fields={[
          ["jti", jti],
          ["confirm", "1"],
        ]}
        submit="Un-revoke token"
        cancelHref="/admin"
        cancelLabel="Keep it revoked"
        note="Nothing changes until you click."
      />,
      { title: "Un-revoke token", viewer: { login } },
    );
  });

  web.post("/admin/revocations/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm that this token should work again. Nothing was changed.\n", 422);
    }
    await apiCall(c, `/admin/revocations/${encodeURIComponent(String(form.jti ?? ""))}`, {
      method: "DELETE",
    });
    return c.redirect("/admin", 303);
  });

  interface OrgJson {
    login: string;
    name: string;
    description: string;
  }

  /** Groups are rendered with their avatar version so a new image is not a stale one. */
  const withAvatar = async <T extends { login: string }>(
    group: T,
  ): Promise<T & { avatar?: string }> => {
    const avatar = await deps.deps.store.avatars.get(group.login.toLowerCase());
    return avatar ? { ...group, avatar: avatar.hash } : group;
  };

  interface TeamJson {
    slug: string;
    name: string;
    description: string;
    members: string[];
    maintainers: string[];
    repositories?: Array<{ repo: string; permission: string }>;
  }

  // Access is resolved once per page from the session claims and the store, because a
  // Korrekt-managed group's roster can change while a session is still valid (D36).
  const accessOf = async (claims: { login: string; groups: string[] }): Promise<Access> =>
    accessFromClaims(deps.deps.store, claims);
  const isAdminClaims = (access: Access) => isAdminAccess(access);
  const isGroupAdminClaims = (access: Access, group: string) => isGroupAdminAccess(access, group);

  const groupClaims = async (c: WebContext) => (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;

  const loadGroup = async (c: WebContext, group: string) => {
    const org = await apiJson<OrgJson>(c, `/orgs/${group}`);
    return org ? await withAvatar(org) : org;
  };

  web.get("/groups", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const groups = await Promise.all(
      ((await apiJson<OrgJson[]>(c, "/user/orgs")) ?? []).map(withAvatar),
    );
    return c.render(
      <GroupsPage groups={groups} canCreate={isAdminClaims(await accessOf(claims))} />,
      {
        title: "Groups",
        viewer: login ? { login } : null,
      },
    );
  });

  web.post("/groups", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const key = String(form.key ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(key)) {
      return c.text(
        "A group key must be one path segment: lowercase letters, digits, dots, dashes.\n",
        422,
      );
    }
    const response = await apiCall(c, `/orgs/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the group\n", response.status as never);
    }
    return c.redirect(`/groups/${key}`, 303);
  });

  web.get("/groups/:group", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const teams = (await apiJson<TeamJson[]>(c, `/orgs/${group}/teams`)) ?? [];
    const repos = (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`)) ?? [];
    const source = await apiJson<{
      membership_source: string;
      members: string[];
      admins: string[];
    }>(c, `/orgs/${group}/membership-source`);
    return c.render(
      <GroupPage
        group={org}
        teams={teams}
        repos={repos}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
        membershipSource={source?.membership_source === "korrekt" ? "korrekt" : "idp"}
        memberCount={source ? new Set([...source.members, ...source.admins]).size : undefined}
      />,
      { title: org.name || group, viewer: login ? { login } : null },
    );
  });

  /** An organisation's boards (0088): a list, a board, and the forms that move a card. */
  web.get("/groups/:group/projects", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!(await loadGroup(c, group))) return c.notFound();
    const projects =
      (await apiJson<Array<{ id: number; name: string; body: string; state: string }>>(
        c,
        `/orgs/${group}/projects`,
      )) ?? [];
    return c.render(
      <GroupProjectsPage
        group={{ login: group }}
        projects={projects}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: "Projects", viewer: login ? { login } : null },
    );
  });

  web.get("/groups/:group/projects/:project_id", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!(await loadGroup(c, group))) return c.notFound();
    const board = await apiJson<{
      project: { id: number; name: string; body: string; state: string };
      columns: BoardColumn[];
    }>(c, `/orgs/${group}/projects/${c.req.param("project_id")}/board`);
    if (!board) return c.notFound();
    return c.render(
      <GroupProjectBoardPage
        group={{ login: group }}
        project={board.project}
        columns={board.columns}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: board.project.name, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/projects", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.name, body: form.body }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That board was not created.", {
        title: "Projects",
        viewer: null,
      });
    }
    const created = (await response.json()) as { id: number };
    return c.redirect(`/groups/${group}/projects/${created.id}`, 303);
  });

  web.post("/groups/:group/projects/:project_id/cards", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const projectId = c.req.param("project_id");
    const form = await c.req.parseBody();
    const response = await apiCall(
      c,
      `/orgs/${group}/projects/columns/${String(form.column_id)}/cards`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository: form.repository, number: Number(form.number) }),
      },
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not added.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/groups/${group}/projects/${projectId}`, 303);
  });

  web.post("/groups/:group/projects/:project_id/cards/:card_id", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const projectId = c.req.param("project_id");
    const cardId = c.req.param("card_id");
    const form = await c.req.parseBody();
    const wantRemove = form.remove !== undefined;
    const path = `/orgs/${group}/projects/columns/cards/${cardId}`;
    const response = wantRemove
      ? await apiCall(c, path, { method: "DELETE" })
      : await apiCall(c, path, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ column_id: Number(form.column_id) }),
        });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not moved.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/groups/${group}/projects/${projectId}`, 303);
  });

  /**
   * The group-wide board. Each repository's own list is the source, filtered and merged
   * here: no second index, and the same rows the repository page shows.
   */
  web.get("/groups/:group/issues", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const repoFilter = c.req.query("repo");
    const assignee = c.req.query("assignee")?.trim().toLowerCase();
    const label = c.req.query("label")?.trim();

    const repos = (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`)) ?? [];
    const repoNames = repos.map((repo) => repo.full_name).sort();

    const rows: Array<{
      repo: string;
      number: number;
      title: string;
      state: string;
      labels: Array<{ name: string; color: string }>;
      user?: { login: string } | null;
      assignees: Array<{ login: string }>;
      milestone?: { title: string } | null;
      comments: number;
      updated_at: string;
    }> = [];

    for (const repo of repoNames) {
      if (repoFilter && repo !== repoFilter) continue;
      const issues =
        (await apiJson<
          Array<{
            number: number;
            title: string;
            state: string;
            labels: Array<{ name: string; color: string }>;
            user?: { login: string } | null;
            assignees?: Array<{ login: string }>;
            milestone?: { title: string } | null;
            comments: number;
            updated_at: string;
            pull_request?: unknown;
          }>
        >(c, `/repos/${repo}/issues?state=${state}&per_page=100`)) ?? [];

      for (const issue of issues) {
        // The REST issue list includes pull requests, exactly as GitHub's does.
        if (issue.pull_request) continue;
        if (assignee) {
          const names = (issue.assignees ?? []).map((entry) => entry.login.toLowerCase());
          if (assignee === "none" ? names.length > 0 : !names.includes(assignee)) continue;
        }
        if (label && !issue.labels.some((entry) => entry.name === label)) continue;
        rows.push({
          repo,
          number: issue.number,
          title: issue.title,
          state: issue.state,
          labels: issue.labels,
          user: issue.user ?? null,
          assignees: issue.assignees ?? [],
          milestone: issue.milestone ?? null,
          comments: issue.comments,
          updated_at: issue.updated_at,
        });
      }
    }

    rows.sort((left, right) => right.updated_at.localeCompare(left.updated_at));

    return c.render(
      <GroupIssuesPage
        group={{ login: group, name: org.name || group }}
        repos={repoNames}
        issues={rows}
        state={state}
        filters={{
          ...(repoFilter ? { repo: repoFilter } : {}),
          ...(assignee ? { assignee } : {}),
          ...(label ? { label } : {}),
        }}
        canWrite={isGroupAdminClaims(await accessOf(claims), group)}
        viewer={login}
      />,
      { title: `${org.name || group} issues`, viewer: login ? { login } : null },
    );
  });

  web.get("/groups/:group/teams", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const teams = (await apiJson<TeamJson[]>(c, `/orgs/${group}/teams`)) ?? [];
    return c.render(
      <GroupTeamsPage
        group={org}
        teams={teams}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: `${org.name || group} teams`, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/teams", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/teams`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        slug: String(form.slug ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams`, 303);
  });

  web.get("/groups/:group/teams/:team", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamJson>(c, `/orgs/${group}/teams/${slug}`);
    if (!org || !team) return c.notFound();
    const canManage =
      isGroupAdminClaims(await accessOf(claims), group) || team.maintainers.includes(login ?? "");
    const groupRepos =
      (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`))?.map(
        (repo) => repo.full_name,
      ) ?? [];
    const granted = team.repositories ?? [];

    return c.render(
      <TeamPage
        group={org}
        team={team}
        canManage={canManage}
        repositories={granted}
        available={groupRepos.filter((repo) => !granted.some((grant) => grant.repo === repo))}
      />,
      { title: team.name, viewer: login ? { login } : null },
    );
  });

  web.get("/groups/:group/teams/:team/members/:login/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const handle = c.req.param("login") ?? "";
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamSummary>(c, `/orgs/${group}/teams/${slug}`);
    if (!org || !team || !team.members.includes(handle)) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${handle}`}
        description={`@${group}/${slug}`}
        meta={team.maintainers.includes(handle) ? "Team maintainer" : "Team member"}
        consequence={`${handle} loses access through this team immediately. Their account and membership of other teams are unchanged.`}
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Their open pull requests and comments.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every commit they have already pushed.
            </li>
          </ul>
        }
        action={`/groups/${group}/teams/${slug}/members`}
        fields={[
          ["login", handle],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit={`Remove ${handle}`}
        cancelHref={`/groups/${group}/teams/${slug}`}
        cancelLabel={`Keep ${handle}`}
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${handle}`, viewer: { login } },
    );
  });

  web.get("/groups/:group/teams/:team/repositories/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const repo = (c.req.query("repo") ?? "").trim();
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamSummary>(c, `/orgs/${group}/teams/${slug}`);
    const grant = team?.repositories?.find((entry) => entry.repo === repo);
    if (!org || !team || !grant) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${repo} access`}
        description={`@${group}/${slug}`}
        meta={`${grant.permission} permission`}
        consequence={`Every member of ${team.name} loses their access through this team. Access granted by another team or directly is unchanged.`}
        action={`/groups/${group}/teams/${slug}/repositories`}
        fields={[
          ["repo", repo],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit="Remove access"
        cancelHref={`/groups/${group}/teams/${slug}`}
        cancelLabel="Keep access"
        note="The repository and its history are untouched."
      />,
      { title: `Remove ${repo} access`, viewer: { login } },
    );
  });

  web.post("/groups/:group/teams/:team/repositories", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const repo = String(form.repo ?? "").trim();
    const adding = String(form.action ?? "") === "add";
    if (!adding && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const permission = String(form.permission ?? "read");

    const response = await apiCall(c, `/orgs/${group}/teams/${slug}/repos/${repo}`, {
      method: adding ? "PUT" : "DELETE",
      ...(adding
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ permission }),
          }
        : {}),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.text(
        `${body.message ?? "Could not change team access."}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });

  web.post("/groups/:group/teams/:team/members", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const handle = String(form.login ?? "").trim();
    const adding = String(form.action ?? "") === "add";
    if (!adding && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const role = form.maintainer === "1" ? "?role=maintainer" : "";
    const response = await apiCall(
      c,
      `/orgs/${group}/teams/${slug}/memberships/${encodeURIComponent(handle)}${adding ? role : ""}`,
      { method: adding ? "PUT" : "DELETE" },
    );
    if (!response.ok) {
      return c.newResponse("Could not change the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });

  web.post("/groups/:group/teams/:team/settings", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/teams/${slug}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });

  web.get("/groups/:group/settings", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const source = (await apiJson<{
      membership_source: string;
      members: string[];
      admins: string[];
    }>(c, `/orgs/${group}/membership-source`)) ?? {
      membership_source: "idp",
      members: [],
      admins: [],
    };
    const canAdmin = isGroupAdminClaims(await accessOf(claims), group);

    // The hooks routes answer 403 to anyone but a group admin; an ordinary member sees the
    // page without the section rather than an error.
    interface HookJson {
      id: number;
      config: { url: string };
      events: string[];
      active: boolean;
      last_response?: { code: number | null };
    }
    interface DeliveryJson {
      guid: string;
      event: string;
      status: string;
      status_code: number;
      created_at: string;
      error?: string;
    }

    const hooks = canAdmin ? ((await apiJson<HookJson[]>(c, `/orgs/${group}/hooks`)) ?? []) : [];

    const deliveries: GroupDeliverySummary[] = [];
    for (const hook of hooks.slice(0, 20)) {
      const listed =
        (await apiJson<DeliveryJson[]>(c, `/orgs/${group}/hooks/${hook.id}/deliveries`)) ?? [];
      for (const delivery of listed.slice(0, 5)) {
        deliveries.push({
          hookId: String(hook.id),
          event: delivery.event,
          ok: delivery.status === "OK",
          status: delivery.status_code,
          at: Math.floor(new Date(delivery.created_at).getTime() / 1000),
          ...(delivery.error ? { error: delivery.error } : {}),
        });
      }
    }
    deliveries.sort((left, right) => right.at - left.at);

    return c.render(
      <GroupSettingsPage
        group={org}
        canAdmin={canAdmin}
        membership={{
          source: source.membership_source === "korrekt" ? "korrekt" : "idp",
          members: source.members,
          admins: source.admins,
        }}
        webhooks={hooks.map((hook) => ({
          id: String(hook.id),
          url: hook.config.url,
          events: hook.events,
          active: hook.active,
          ...(typeof hook.last_response?.code === "number"
            ? { lastStatus: hook.last_response.code }
            : {}),
        }))}
        deliveries={deliveries.slice(0, 10)}
      />,
      { title: `${org.name || group} settings`, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/settings/membership", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const source = String(form.membership_source ?? "");
    if (source !== "idp" && source !== "korrekt") {
      return c.text("A membership source is required.\n", 422);
    }
    const response = await apiCall(c, `/orgs/${group}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ membership_source: source }),
    });
    if (!response.ok) {
      return c.newResponse("Could not change the membership source\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings?status=saved`, 303);
  });

  web.get("/groups/:group/members/:login/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const handle = c.req.param("login") ?? "";
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${handle}`}
        description={`@${group}`}
        consequence={`${handle} loses access to every repository this group owns. Their account and access through other groups are unchanged.`}
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Their open pull requests and comments.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every commit they have already pushed.
            </li>
          </ul>
        }
        action={`/groups/${group}/members`}
        fields={[
          ["login", handle],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit={`Remove ${handle}`}
        cancelHref={`/groups/${group}/settings`}
        cancelLabel={`Keep ${handle}`}
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${handle}`, viewer: { login } },
    );
  });

  web.post("/groups/:group/members", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const handle = String(form.login ?? "").trim();
    const action = String(form.action ?? "add");
    if (action === "remove" && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const role = form.role === "admin" ? "admin" : "member";
    const response = await apiCall(c, `/orgs/${group}/memberships/${encodeURIComponent(handle)}`, {
      method: action === "remove" ? "DELETE" : "PUT",
      headers: { "content-type": "application/json" },
      body: action === "remove" ? undefined : JSON.stringify({ role }),
    });
    if (!response.ok) {
      const message =
        response.status === 409 || response.status === 422
          ? await response.text()
          : "Could not change the group's members";
      return c.newResponse(`${message}\n`, response.status as never);
    }
    return c.redirect(`/groups/${group}/settings`, 303);
  });

  web.post("/groups/:group/settings/hooks", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const events =
      form.events === undefined
        ? ["push"]
        : Array.isArray(form.events)
          ? form.events.map(String)
          : [String(form.events)];

    const response = await apiCall(c, `/orgs/${group}/hooks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events,
        active: true,
        config: {
          url: String(form.url ?? "").trim(),
          content_type: "json",
          ...(String(form.secret ?? "") ? { secret: String(form.secret) } : {}),
        },
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not add the webhook"}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.get("/groups/:group/settings/hooks/:id/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const id = c.req.param("id") ?? "";
    const org = await loadGroup(c, group);
    const hooks = await apiJson<Array<{ id: number; config: { url: string } }>>(
      c,
      `/orgs/${group}/hooks`,
    );
    const hook = hooks?.find((entry) => String(entry.id) === id);
    if (!org || !hook) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Delete webhook"
        description={`@${group}`}
        meta={hook.config.url}
        consequence="The group stops sending deliveries to this address. Requests already delivered cannot be recalled."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              The delivery log already recorded.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every repository and member in the group.
            </li>
          </ul>
        }
        action={`/groups/${group}/settings/hooks/${id}/delete`}
        fields={[["confirm", "1"]]}
        submit="Delete webhook"
        cancelHref={`/groups/${group}/settings#webhooks`}
        cancelLabel="Keep webhook"
        note="Nothing is deleted until you click."
      />,
      { title: "Delete webhook", viewer: { login } },
    );
  });

  web.post("/groups/:group/settings/hooks/:id/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was deleted.\n", 422);
    }
    const response = await apiCall(c, `/orgs/${group}/hooks/${c.req.param("id")}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      return c.newResponse("Could not delete the webhook\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.post("/groups/:group/settings/hooks/:id/ping", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const response = await apiCall(c, `/orgs/${group}/hooks/${c.req.param("id")}/pings`, {
      method: "POST",
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not send the ping"}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.post("/groups/:group/settings", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the group\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings`, 303);
  });

  web.post("/groups/:group/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    // The checkbox is the browser's guard; this is the server's, because a form is not a
    // security boundary.
    if (form.confirm !== "1") return c.text("Confirm the deletion first\n", 422);

    const response = await apiCall(c, `/orgs/${group}`, { method: "DELETE" });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not delete the group"}\n`,
        response.status as never,
      );
    }
    return c.redirect("/groups", 303);
  });

  web.get("/groups/:group/audit", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    if (!isGroupAdminClaims(await accessOf(claims), group)) {
      return fail(c, 403, "Only a group admin can read the audit log.", {
        title: "Audit log",
        viewer: login ? { login } : null,
      });
    }

    const params = new URL(c.req.url).searchParams;
    const forwarded = new URLSearchParams();
    for (const key of ["actor", "action", "since", "until", "page"]) {
      const value = params.get(key);
      if (value) forwarded.set(key, value);
    }
    if (params.get("format") === "csv") {
      forwarded.set("format", "csv");
      forwarded.set("per_page", "200");
      return csvProxy(c, `/orgs/${group}/audit-log?${forwarded.toString()}`);
    }

    const result = await apiJson<AuditJson>(c, `/orgs/${group}/audit-log?${forwarded.toString()}`);

    return c.render(
      <AuditLogPage
        title={`${org.name || group} audit log`}
        description={`Actions by this group and in its repositories, newest first.`}
        entries={result?.audit_log ?? []}
        total={result?.total_count ?? 0}
        page={result?.page ?? 1}
        perPage={result?.per_page ?? 50}
        actionPath={`/groups/${group}/audit`}
        filters={{
          ...(params.get("actor") ? { actor: params.get("actor") as string } : {}),
          ...(params.get("action") ? { action: params.get("action") as string } : {}),
          ...(params.get("since") ? { since: params.get("since") as string } : {}),
          ...(params.get("until") ? { until: params.get("until") as string } : {}),
        }}
        actions={auditActions}
        note="Group membership itself stays with the identity provider (D5): adding someone there, not here, is what grants access."
      />,
      { title: "Audit log", viewer: login ? { login } : null },
    );
  });

  const profilePage = async (c: WebContext, target: string) => {
    const viewerLogin = await viewer(c);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    const user = await apiJson<{
      login: string;
      name?: string;
      bio?: string;
      location?: string;
      blog?: string;
      pronouns?: string;
    }>(c, `/users/${target}`);
    if (!user) return c.notFound();
    const repos = (await apiJson<RepoJson[]>(c, `/users/${target}/repos?per_page=100`)) ?? [];

    // Counts and the open work come from the projection: a profile is a view of records
    // Korrekt already owns, not a second index to keep in sync. The walk is the same one
    // the counts already cost, so the cards are free.
    let repositories = 0;
    const openIssues: ProfileWork[] = [];
    const openPulls: ProfileWork[] = [];
    for (const key of deps.deps.registry.keys()) {
      const meta = await deps.deps.store.repositories.get(key);
      if (!meta || !canReadAccess(await accessOf(claims), key, meta)) continue;
      if (key.split("/")[0] === target) repositories += 1;
      const bucket = deps.deps.store.repo(key);
      for (const issue of await bucket.issues.list()) {
        if (issue.author.login !== target || issue.state !== "open") continue;
        openIssues.push({
          repo: key,
          number: issue.number,
          title: issue.title,
          updatedAt: issue.updatedAt,
        });
      }
      for (const pull of await bucket.pulls.list()) {
        if (pull.author.login !== target || pull.state !== "open") continue;
        openPulls.push({
          repo: key,
          number: pull.number,
          title: pull.title,
          updatedAt: pull.updatedAt,
        });
      }
    }
    const newestFirst = (rows: ProfileWork[]) =>
      rows.sort((left, right) => right.updatedAt - left.updatedAt);

    const social = await apiJson<{ followers?: number; following?: number }>(c, `/users/${target}`);
    const follows =
      viewerLogin && viewerLogin !== target
        ? await apiCall(c, `/user/following/${encodeURIComponent(target)}`)
        : undefined;
    const blocked =
      viewerLogin && viewerLogin !== target
        ? (await apiCall(c, `/user/blocks/${encodeURIComponent(target)}`)).status === 204
        : false;
    const profileReadme = await apiJson<{ content?: string; encoding?: string }>(
      c,
      `/repos/${target}/${target}/contents/README.md`,
    );
    const readme =
      profileReadme?.content && profileReadme.encoding === "base64"
        ? new TextDecoder().decode(Uint8Array.fromBase64(profileReadme.content.replace(/\n/g, "")))
        : null;

    return c.render(
      <ProfilePage
        user={user}
        repos={repos}
        viewer={viewerLogin}
        stats={{
          repositories,
          openIssues: openIssues.length,
          openPulls: openPulls.length,
          followers: social?.followers ?? 0,
          following: social?.following ?? 0,
        }}
        following={follows?.status === 204}
        blocked={blocked}
        readme={readme}
        openIssues={newestFirst(openIssues)}
        openPulls={newestFirst(openPulls)}
      />,
      { title: user.name || target, viewer: viewerLogin ? { login: viewerLogin } : null },
    );
  };

  web.get("/users/:login", (c) => profilePage(c, c.req.param("login")));

  /**
   * `/{login}` is the address people type, and for a person it is their profile.
   *
   * A group is not answered here even when the key matches: groups are derived from
   * `korrekt:<key>:*` claims, so an identity and a group can share a name, and a group
   * record would then shadow the person it is named after. Groups live under `/groups`,
   * where every link in the UI already points.
   */
  /**
   * Registered before `/:login`, or the catch-all claims the address and renders a person
   * called "explore". Public repositories only: this page is for anyone, signed in or not.
   */
  web.get("/explore", async (c) => {
    const login = await viewer(c);
    const all = (await apiJson<RepoJson[]>(c, "/repositories?per_page=100")) ?? [];
    const repos = all
      .filter((repo) => repo.visibility === "public")
      .sort((left, right) =>
        (right.pushed_at ?? right.updated_at ?? "").localeCompare(
          left.pushed_at ?? left.updated_at ?? "",
        ),
      );
    return c.render(<ExplorePage repos={repos} viewer={login} />, {
      title: "Explore",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:login", (c) => profilePage(c, c.req.param("login")));

  const issueRepo = async (c: WebContext, key: string) => apiJson<RepoJson>(c, `/repos/${key}`);

  web.get("/:owner/:repo/issues", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const filters = {
      label: c.req.query("labels")?.trim() || undefined,
      assignee: c.req.query("assignee")?.trim() || undefined,
      creator: c.req.query("creator")?.trim() || undefined,
      milestone: c.req.query("milestone")?.trim() || undefined,
      sort: c.req.query("sort")?.trim() || undefined,
    };
    // The console counts both states in its rail, so read the whole set and split it
    // here. A `state=` query would make the closed count a confident zero.
    const query = new URLSearchParams({ state: "all", per_page: "100" });
    if (filters.label) query.set("labels", filters.label);
    if (filters.assignee) query.set("assignee", filters.assignee);
    if (filters.creator) query.set("creator", filters.creator);
    if (filters.milestone) query.set("milestone", filters.milestone);
    if (filters.sort) query.set("sort", filters.sort);

    // A 4xx keeps its old meaning here: an optional list the caller may not see is an
    // empty list. Only a 5xx means nothing was learned, and the console says so.
    const issuesAnswer = await apiAnswer<IssueSummaryJson[]>(
      c,
      `/repos/${key}/issues?${query.toString()}`,
    );
    const allIssues = issuesAnswer.ok ? issuesAnswer.data : [];
    const issues = allIssues.filter((issue) => issue.state === state);
    const counts = {
      open: allIssues.filter((issue) => issue.state === "open").length,
      closed: allIssues.filter((issue) => issue.state === "closed").length,
    };
    const recordsFailure =
      !issuesAnswer.ok && issuesAnswer.status >= 500
        ? { message: issuesAnswer.message }
        : undefined;

    const canWrite = repo.permissions?.push === true;
    // Selection names which record the console shows, not how the page is drawn. The row
    // is the same document the detail route serves — the list serializer includes the
    // body — so reading the record twice would only cost a second pass over the labels,
    // comments and people in the store.
    const wanted = Number(c.req.query("selected"));
    const number = Number.isFinite(wanted) && wanted > 0 ? wanted : issues[0]?.number;
    let selected: (IssueSummary & { body?: string }) | null =
      issues.find((issue) => issue.number === number) ?? null;
    let recordFailure: { message?: string } | undefined;
    // The list row is the record, body included, so the common case costs one read. Only
    // when the list did not yield the row is the record asked for by number — that is
    // what keeps a failed list from blanking the pane it can still fill.
    if (!selected && number) {
      const answer = await apiAnswer<IssueSummary & { body: string }>(
        c,
        `/repos/${key}/issues/${number}`,
      );
      if (answer.ok) selected = answer.data;
      else if (answer.status >= 500) recordFailure = { message: answer.message };
    }

    // The address named a record and there is none: an unknown number is a 404, not a
    // console that says "nothing selected" under a URL that claims a selection.
    if (Number.isFinite(wanted) && wanted > 0 && !selected && !recordFailure) {
      return fail(c, 404, `Issue #${wanted} does not exist in ${key}.`, {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The conversation belongs to the record the pane already selected, so it is read with
    // that record and never for the whole list: one extra call, and only when there is a
    // record to read it for. A failed read leaves the record readable and says so.
    let comments: ThreadComment[] = [];
    let commentsFailure: { message?: string } | undefined;
    if (selected) {
      const answer = await apiAnswer<
        Array<{ id: number; body: string; created_at: string; user?: { login: string } | null }>
      >(c, `/repos/${key}/issues/${selected.number}/comments?per_page=100`);
      if (answer.ok) comments = answer.data;
      else if (answer.status >= 500) commentsFailure = { message: answer.message };
    }

    // References are recorded with the text that made them (0071), so this is a lookup,
    // not a read of every body. It is asked for only when a record is selected.
    if (selected) {
      // One read for the selected record only: the list rows carry no reactions, because
      // a page of them would be a pass over every reaction in the repository (0081).
      const listed = await apiJson<Array<{ content: string }>>(
        c,
        `/repos/${key}/issues/${selected.number}/reactions`,
      );
      if (listed) {
        const counts = { total_count: listed.length } as {
          total_count: number;
          [content: string]: number;
        };
        for (const row of listed) counts[row.content] = (counts[row.content] ?? 0) + 1;
        selected = { ...selected, reactions: counts };
      }
    }

    // What the selected issue waits for, and what waits for it (0082). One read for the
    // selected record; the list rows carry no dependency facts.
    const dependencies = selected
      ? await apiJson<{ blocked_by: DependencyRow[]; blocking: DependencyRow[] }>(
          c,
          `/repos/${key}/issues/${selected.number}/dependencies`,
        )
      : undefined;

    const linked = selected ? await recordLinks(c, key, selected.number) : { links: [] };

    // The pane's label and assignee pickers set the complete set, so they open with the
    // repository's own lists. A reader who cannot write is offered no picker, and is not
    // charged the two reads that would fill one.
    const labels = canWrite
      ? ((await apiJson<Array<{ name: string; color: string }>>(
          c,
          `/repos/${key}/labels?per_page=100`,
        )) ?? [])
      : [];
    const assignees = canWrite
      ? ((await apiJson<Array<{ login: string }>>(c, `/repos/${key}/assignees?per_page=100`)) ?? [])
      : [];

    const limit = listLimit(c, issues.length);

    return c.render(
      <IssueConsolePage
        repo={repo}
        issues={issues}
        state={state}
        label={filters.label}
        assignee={filters.assignee}
        selected={selected}
        reading={Number.isFinite(wanted) && wanted > 0}
        counts={counts}
        limit={limit}
        moreHref={loadMoreHref(c, limit, issues.length)}
        canWrite={canWrite}
        viewer={login}
        comments={comments}
        commentsFailure={commentsFailure}
        href={selfUrl(c)}
        recordsFailure={recordsFailure}
        recordFailure={recordFailure}
        labels={labels}
        assignees={assignees}
        links={linked.links}
        linksFailure={linked.failure}
        {...(dependencies ? { dependencies } : {})}
      />,
      { title: "Issues", viewer: login ? { login } : null, console: true },
    );
  });

  web.get("/:owner/:repo/issues/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const milestones =
      (await apiJson<Array<{ number: number; title: string }>>(
        c,
        `/repos/${key}/milestones?state=open&per_page=100`,
      )) ?? [];
    // Templates are the repository's own files on its default branch (0083); a reading
    // failure is "no templates", because a form that will not open is worse than an
    // empty one.
    const templates = await issueTemplates(deps.deps, key);
    const wanted = c.req.query("template");
    const chosen =
      wanted !== undefined ? templates.find((template) => template.file === wanted) : undefined;
    return c.render(
      <NewIssuePage
        repo={repo}
        milestones={milestones}
        {...(templates.length > 0 ? { templates } : {})}
        {...(chosen ? { chosen } : {})}
      />,
      { title: "New issue", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/issues", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const labels = String(form.labels ?? "")
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean);
    const assignees = String(form.assignees ?? "")
      .split(",")
      .map((assignee) => assignee.trim())
      .filter(Boolean);

    const response = await apiCall(c, `/repos/${key}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        labels,
        assignees,
        ...(Number(form.milestone) ? { milestone: Number(form.milestone) } : {}),
      }),
    });

    if (!response.ok)
      return c.newResponse("Could not create the issue\n", response.status as never);
    const issue = (await response.json()) as { number: number };
    return c.redirect(`/${key}/issues?selected=${issue.number}`, 303);
  });

  web.get("/:owner/:repo/milestones", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const milestones =
      (await apiJson<MilestoneJson[]>(c, `/repos/${key}/milestones?state=${state}&per_page=100`)) ??
      [];
    return c.render(
      <MilestonesPage
        repo={repo}
        milestones={milestones}
        state={state}
        canWrite={repo.permissions?.push === true}
      />,
      { title: "Milestones", viewer: login ? { login } : null },
    );
  });

  web.post("/:owner/:repo/milestones", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/milestones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        description: String(form.description ?? ""),
        due_on: String(form.due_on ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the milestone\n", response.status as never);
    }
    return c.redirect(`/${key}/milestones`, 303);
  });

  for (const [action, state] of [
    ["close", "closed"],
    ["reopen", "open"],
  ] as const) {
    web.post(`/:owner/:repo/milestones/:number/${action}`, async (c) => {
      if (!(await viewer(c))) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
      const number = c.req.param("number");
      const response = await apiCall(c, `/repos/${key}/milestones/${number}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state }),
      });
      if (!response.ok) {
        return c.newResponse("Could not update the milestone\n", response.status as never);
      }
      return c.redirect(`/${key}/milestones`, 303);
    });
  }

  // One rendering per record: the issue is read and answered in the console's own pane.
  // An old link, a `gh`-printed URL or a bookmark lands on the list with that record
  // selected, so nothing has to know two shapes of the same issue.
  web.get("/:owner/:repo/issues/:number", (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    return c.redirect(`/${key}/issues?selected=${encodeURIComponent(number)}`, 303);
  });

  web.post("/:owner/:repo/issues/:number/comments", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/issues/${number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: String(form.body ?? "") }),
    });
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  /**
   * Add or remove the reader's own reaction (0081). One button, one content: the route
   * looks for the reader's row and deletes it if it is there, so a second click on the
   * same emoji is the undo — which is what the menu offers and what the API models.
   */
  const toggleReaction = (subject: "issues" | "pull") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const content = String(form.content ?? "");
    const next = String(form.next ?? `/${key}/${subject}?selected=${number}`);

    const listed = await apiAnswer<
      Array<{ id: number; content: string; user?: { login: string } }>
    >(c, `/repos/${key}/issues/${number}/reactions`);
    if (!listed.ok) {
      return c.newResponse("That reaction could not be read\n", listed.status as never);
    }
    const mine = listed.data?.find((row) => row.content === content && row.user?.login === login);
    const response = mine
      ? await apiCall(c, `/repos/${key}/issues/${number}/reactions/${mine.id}`, {
          method: "DELETE",
        })
      : await apiCall(c, `/repos/${key}/issues/${number}/reactions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content }),
        });
    if (!response.ok) {
      return c.newResponse("That reaction could not be changed\n", response.status as never);
    }
    return c.redirect(backTo(c, next, undefined), 303);
  };

  web.post("/:owner/:repo/issues/:number/react", toggleReaction("issues"));
  web.post("/:owner/:repo/pull/:number/react", toggleReaction("pull"));

  web.post("/:owner/:repo/issues/:number/state", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: String(form.state ?? "open") }),
    });
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.get("/:owner/:repo/issues/:number/edit", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const repo = await issueRepo(c, key);
    const issue = await apiJson<{
      number: number;
      title: string;
      state: string;
      body: string;
      labels: Array<{ name: string; color: string }>;
      assignees: Array<{ login: string }>;
      comments: number;
      updated_at: string;
      milestone?: { number?: number; title: string } | null;
    }>(c, `/repos/${key}/issues/${number}`);
    if (!repo || !issue) return c.notFound();

    const milestones =
      (await apiJson<Array<{ number: number; title: string }>>(
        c,
        `/repos/${key}/milestones?state=open&per_page=100`,
      )) ?? [];
    // A closed milestone is not in the open list; keep it selectable so saving the form
    // does not silently unassign the issue.
    const current = issue.milestone;
    if (current?.number && !milestones.some((item) => item.number === current.number)) {
      milestones.push({ number: current.number, title: current.title });
    }

    return c.render(<IssueEditPage repo={repo} issue={issue} milestones={milestones} />, {
      title: `Edit #${issue.number}`,
      viewer: { login },
    });
  });

  web.post("/:owner/:repo/issues/:number/edit", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const split = (value: unknown) =>
      String(value ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    const milestone = Number(form.milestone);

    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        labels: split(form.labels),
        assignees: split(form.assignees),
        milestone: Number.isInteger(milestone) && milestone > 0 ? milestone : null,
        state: form.state === "closed" ? "closed" : "open",
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update the issue\n", response.status as never);
    }
    return c.redirect(`/${key}/issues?selected=${number}`, 303);
  });

  web.post("/:owner/:repo/issues/:number/labels", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody({ all: true });
    // The picker submits the complete set, so an unchecked box removes the label.
    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: formList(form.labels) }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update labels\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/dependencies", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/issues/${number}/dependencies/blocked_by`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: Number(form.number) }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That dependency was not added.", {
        title: "Issues",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/dependencies/:blocking/remove", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(
      c,
      `/repos/${key}/issues/${number}/dependencies/blocked_by/${c.req.param("blocking")}`,
      { method: "DELETE" },
    );
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/assignees", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody({ all: true });
    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: formList(form.assignees) }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update assignees\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.get("/:owner/:repo/labels", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const labels =
      (await apiJson<Array<{ name: string; color: string; description: string | null }>>(
        c,
        `/repos/${key}/labels?per_page=100`,
      )) ?? [];
    return c.render(
      <LabelsPage repo={repo} labels={labels} canWrite={repo.permissions?.push === true} />,
      { title: "Labels", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/labels/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const name = (c.req.query("name") ?? "").trim();
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const labels =
      (await apiJson<Array<{ name: string; color: string }>>(
        c,
        `/repos/${key}/labels?per_page=100`,
      )) ?? [];
    const label = labels.find((entry) => entry.name === name);
    if (!label) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Delete label "${label.name}"`}
        description={`${key} · labels`}
        meta={`#${label.color}`}
        consequence="The label is removed from every issue and pull request that carries it. The words in those issues are unchanged."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every issue and pull request the label was on.
            </li>
            <li>
              <Icon name="check" size={18} />
              The label's description in this page until you confirm.
            </li>
          </ul>
        }
        action={`/${key}/labels/delete`}
        fields={[
          ["name", label.name],
          ["confirm", "1"],
        ]}
        submit={`Delete ${label.name}`}
        cancelHref={`/${key}/labels`}
        cancelLabel="Keep label"
        note="Nothing is deleted until you click."
      />,
      { title: `Delete ${label.name}`, viewer: { login } },
    );
  });

  web.post("/:owner/:repo/labels", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        color: String(form.color ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });

  // Labels are identified by name, which can contain slashes and spaces, so the web
  // routes take the name in the body instead of the path.
  web.post("/:owner/:repo/labels/update", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const original = String(form.original ?? "");
    const response = await apiCall(c, `/repos/${key}/labels/${encodeURIComponent(original)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        new_name: String(form.name ?? ""),
        color: String(form.color ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });

  web.post("/:owner/:repo/labels/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was deleted.\n", 422);
    }
    const name = String(form.name ?? "");
    const response = await apiCall(c, `/repos/${key}/labels/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      return c.newResponse("Could not delete the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });

  /**
   * A review's verdict as the console stamps it. GitHub's word for each state, so the
   * pane reads like the one on the record's own page.
   */
  function reviewBadge(state: string): { class: string; word: string } {
    if (state === "APPROVED") return { class: "state state--open", word: "approved" };
    if (state === "CHANGES_REQUESTED") {
      return { class: "state state--fail", word: "requested changes" };
    }
    if (state === "DISMISSED") return { class: "state state--shut", word: "dismissed" };
    return { class: "state state--shut", word: "commented" };
  }

  web.get("/:owner/:repo/pulls", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    // Read both states: the rail and the tabs count them side by side.
    const pullsAnswer = await apiAnswer<
      Array<{
        number: number;
        title: string;
        state: string;
        draft: boolean;
        merged?: boolean;
        user?: { login: string } | null;
        head: { ref: string; sha: string };
        base: { ref: string; sha: string };
        created_at: string;
        updated_at: string;
      }>
    >(c, `/repos/${key}/pulls?state=all&per_page=100`);
    // A merged pull arrives as `state: "closed"` with `merged: true`. The one rendering
    // has a word of its own for that, so the list, the tab counts and the record pane all
    // read it as merged rather than as an ordinary close.
    const allPulls = (pullsAnswer.ok ? pullsAnswer.data : []).map((pull) =>
      pull.merged === true ? { ...pull, state: "merged" } : pull,
    );
    const pulls = allPulls.filter((pull) =>
      state === "closed" ? pull.state !== "open" : pull.state === "open",
    );
    const counts = {
      open: allPulls.filter((pull) => pull.state === "open").length,
      closed: allPulls.filter((pull) => pull.state !== "open").length,
    };
    const recordsFailure =
      !pullsAnswer.ok && pullsAnswer.status >= 500 ? { message: pullsAnswer.message } : undefined;

    const wanted = Number(c.req.query("selected"));
    const number = Number.isFinite(wanted) && wanted > 0 ? wanted : pulls[0]?.number;
    let selected: PullRow | null = pulls.find((pull) => pull.number === number) ?? null;
    let recordFailure: { message?: string } | undefined;
    let filesFailure: { message?: string } | undefined;
    if (number) {
      // The detail and its totals are separate reads with nothing in common; one round
      // trip instead of two.
      const [detail, files] = await Promise.all([
        apiAnswer<PullRow>(c, `/repos/${key}/pulls/${number}`),
        apiAnswer<Array<{ additions: number; deletions: number }>>(
          c,
          `/repos/${key}/pulls/${number}/files`,
        ),
      ]);
      if (detail.ok) {
        selected = detail.data.merged === true ? { ...detail.data, state: "merged" } : detail.data;
        // The detail endpoint has no totals; the file list does, so sum it once.
        if (files.ok) {
          selected = {
            ...selected,
            additions: files.data.reduce((sum, file) => sum + file.additions, 0),
            deletions: files.data.reduce((sum, file) => sum + file.deletions, 0),
            changed_files: files.data.length,
          };
        } else if (files.status >= 500) {
          // The pull itself was read; only its diff totals were not. The pane says so
          // rather than reporting the file count as zero.
          filesFailure = { message: files.message };
        }
        // A 4xx from the file list keeps its old meaning: no totals, shown as zero.
      } else if (detail.status >= 500) {
        recordFailure = { message: detail.message };
      }
      // A 4xx from the detail read keeps the row from the list, as it always did.
    }

    // The address named a pull and there is none: 404 rather than a console whose URL
    // claims a selection its pane does not show.
    if (Number.isFinite(wanted) && wanted > 0 && !selected && !recordFailure) {
      return fail(c, 404, `Pull request #${wanted} does not exist in ${key}.`, {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // A pull's conversation is two reads — the verdicts and the line comments — because
    // the API keeps them apart; both are asked for only when a record is selected.
    let thread: ThreadItem[] = [];
    let threadFailure: { message?: string } | undefined;
    let holds: Array<{ id: number; login: string }> = [];
    if (selected) {
      const [reviews, comments] = await Promise.all([
        apiAnswer<
          Array<{
            id: number;
            body: string;
            state: string;
            submitted_at: string;
            user?: { login: string } | null;
          }>
        >(c, `/repos/${key}/pulls/${selected.number}/reviews`),
        apiAnswer<
          Array<{
            body: string;
            path: string;
            line?: number;
            created_at: string;
            user?: { login: string } | null;
          }>
        >(c, `/repos/${key}/pulls/${selected.number}/comments`),
      ]);
      if (reviews.ok) {
        thread = thread.concat(
          reviews.data.map((review) => ({
            login: review.user?.login ?? "unknown",
            when: review.submitted_at,
            body: review.body,
            badge: reviewBadge(review.state),
          })),
        );
        // 0076: a reviewer's newest decisive review is their verdict, and a dismissal ends
        // it. The API lists reviews oldest first and answers a dismissed one as DISMISSED,
        // so the last write per login wins and an earlier approval does not come back.
        const latest = new Map<string, (typeof reviews.data)[number]>();
        for (const review of reviews.data) {
          if (review.state === "COMMENTED") continue;
          latest.set(review.user?.login ?? "unknown", review);
        }
        holds = [...latest.values()]
          .filter((review) => review.state === "CHANGES_REQUESTED")
          .map((review) => ({ id: review.id, login: review.user?.login ?? "unknown" }));
      }
      if (comments.ok) {
        thread = thread.concat(
          comments.data.map((comment) => ({
            login: comment.user?.login ?? "unknown",
            when: comment.created_at,
            body: comment.body,
            ...(comment.path
              ? { path: `${comment.path}${comment.line ? `:${comment.line}` : ""}` }
              : {}),
          })),
        );
      }
      // One answer for the pane: a review read that failed and a comment read that worked
      // still leaves the conversation incomplete, and the pane says which half it has.
      if (!reviews.ok && reviews.status >= 500) threadFailure = { message: reviews.message };
      else if (!comments.ok && comments.status >= 500)
        threadFailure = { message: comments.message };
      thread = thread
        .filter((item) => item.body.trim().length > 0 || item.badge !== undefined)
        .sort((left, right) => left.when.localeCompare(right.when));
    }

    if (selected) {
      // One read for the selected record only: the list rows carry no reactions, because
      // a page of them would be a pass over every reaction in the repository (0081).
      const listed = await apiJson<Array<{ content: string }>>(
        c,
        `/repos/${key}/issues/${selected.number}/reactions`,
      );
      if (listed) {
        const counts = { total_count: listed.length } as {
          total_count: number;
          [content: string]: number;
        };
        for (const row of listed) counts[row.content] = (counts[row.content] ?? 0) + 1;
        selected = { ...selected, reactions: counts };
      }
    }

    // What the selected issue waits for, and what waits for it (0082). One read for the
    // selected record; the list rows carry no dependency facts.
    const dependencies = selected
      ? await apiJson<{ blocked_by: DependencyRow[]; blocking: DependencyRow[] }>(
          c,
          `/repos/${key}/issues/${selected.number}/dependencies`,
        )
      : undefined;

    const linked = selected ? await recordLinks(c, key, selected.number) : { links: [] };

    // What the record's own page offered beside it: the merge gate, the proposal behind
    // the branch, the reviewers, the checks and the queue. Each is read only for the
    // selected record, and only where the control it feeds can exist — an open pull for
    // the gate and the queue, a signed-in reader for the team roster.
    const canWrite = repo.permissions?.push === true;
    let mergeable: boolean | undefined;
    let mergeMessage: string | undefined;
    let requirements: RequirementRow[] = [];
    let proposal: { owner: string; draft: boolean; canManage: boolean } | null = null;
    let teams: Array<{ id: string; name: string }> = [];
    let checks: CheckRow[] = [];
    let queue: { state: string; error?: string | null } | undefined;
    let capacities: Array<{ key: string; label: string }> = [];
    if (selected) {
      const owner = c.req.param("owner") ?? "";
      const open = selected.state === "open";
      const headSha = selected.head.sha;
      // `apiAnswer`, not `apiJson`: every one of these is an optional part of the record,
      // and a 5xx on one of them must not blank the record the reader asked for. The pane
      // draws what it got and says nothing about what it did not.
      async function optional<T>(path?: string): Promise<T | undefined> {
        if (!path) return undefined;
        const answer = await apiAnswer<T>(c, path);
        return answer.ok ? answer.data : undefined;
      }
      const [status, evaluated, checkRuns, statuses, queueEntries, reviewTeams, proposals] =
        await Promise.all([
          optional<{
            mergeable: boolean;
            mergeable_state: string;
            message: string;
            requirements?: RequirementJson[];
          }>(open ? `/repos/${key}/pulls/${selected.number}/merge` : undefined),
          optional<RequirementsJson>(
            open ? `/repos/${key}/pulls/${selected.number}/requirements` : undefined,
          ),
          optional<{
            check_runs: Array<{
              name: string;
              status: string;
              conclusion: string | null;
              details_url: string | null;
            }>;
          }>(headSha ? `/repos/${key}/commits/${headSha}/check-runs` : undefined),
          optional<
            Array<{
              context: string;
              state: string;
              description: string | null;
              target_url: string | null;
            }>
          >(headSha ? `/repos/${key}/commits/${headSha}/statuses` : undefined),
          optional<Array<{ pull_number: number; state: string; error?: string | null }>>(
            open ? `/repos/${key}/merge-queue` : undefined,
          ),
          optional<Array<{ slug: string; name: string }>>(
            open && login ? `/orgs/${owner}/teams` : undefined,
          ),
          // 0050: the owner is in the branch name; the API lifts it out so this pane does
          // not have to parse a ref, and the draft state it returns is the one the control
          // changes.
          optional<ProposalsJson>(
            selected.head.ref.startsWith("pr/") ? `/repos/${key}/proposals` : undefined,
          ),
        ]);

      if (status) {
        mergeable = status.mergeable;
        mergeMessage = status.message;
      }
      // The evaluator's full answer: what the merge box lists, and which capacities this
      // viewer may choose in the review form (0034). Legacy protection still answers in
      // the same envelope, so one shape renders both.
      requirements = (evaluated?.requirements ?? status?.requirements ?? []).map((requirement) => ({
        key: String(requirement.key ?? requirement.label),
        kind: requirement.kind === "floor" || requirement.kind === "count" ? "floor" : "rule",
        ...(requirement.mode ? { mode: requirement.mode } : {}),
        label: requirement.label,
        ...(requirement.path ? { path: requirement.path } : {}),
        need: requirement.need,
        have: requirement.have,
        optional: requirement.optional === true,
        ...(requirement.blocking !== undefined ? { blocking: requirement.blocking } : {}),
        satisfied: requirement.satisfied,
        approvers: requirement.approvers ?? [],
        satisfiedBy: requirement.satisfiedBy ?? [],
        viewerCanApproveAs:
          requirement.viewer_can_approve_as === true || requirement.viewerEligible === true,
      }));
      // A review names the requirement it answers (0030). The floor is not a choice: a
      // review that satisfies a rule counts toward it too (0036).
      capacities = requirements
        .filter((requirement) => requirement.kind !== "floor" && requirement.viewerCanApproveAs)
        .map((requirement) => {
          const repeated =
            requirements.filter(
              (other) =>
                other.kind !== "floor" &&
                other.viewerCanApproveAs &&
                other.label === requirement.label,
            ).length > 1;
          return {
            key: requirement.key,
            label:
              repeated && requirement.path
                ? `${requirement.label} (${requirement.path})`
                : requirement.label,
          };
        });

      teams = (reviewTeams ?? []).map((team) => ({ id: `${owner}/${team.slug}`, name: team.name }));

      const proposalRecord = (proposals?.proposals ?? []).find(
        (candidate) => candidate.number === selected.number,
      );
      const proposalOwner = proposalRecord?.owner ?? selected.head.ref.split("/")[1];
      proposal =
        selected.head.ref.startsWith("pr/") && proposalOwner
          ? {
              owner: proposalOwner,
              draft: proposalRecord?.draft ?? selected.draft === true,
              canManage: login !== null && (login === selected.user?.login || canWrite),
            }
          : null;

      checks = [
        ...(checkRuns?.check_runs ?? []).map((check): CheckRow => ({
          name: check.name,
          state:
            check.status !== "completed"
              ? "pending"
              : check.conclusion === "success" || check.conclusion === "skipped"
                ? "success"
                : check.conclusion === "neutral"
                  ? "neutral"
                  : "failure",
          detail: check.conclusion ?? check.status.replace("_", " "),
          href: check.details_url,
        })),
        ...(statuses ?? []).map((entry): CheckRow => ({
          name: entry.context,
          state:
            entry.state === "success"
              ? "success"
              : entry.state === "pending"
                ? "pending"
                : "failure",
          detail: entry.description ?? entry.state,
          href: entry.target_url,
        })),
      ];

      const entry = (queueEntries ?? []).find((item) => item.pull_number === selected.number);
      queue = entry
        ? { state: entry.state, ...(entry.error ? { error: entry.error } : {}) }
        : undefined;
    }

    const limit = listLimit(c, pulls.length);

    return c.render(
      <PullConsolePage
        repo={repo}
        pulls={pulls}
        state={state}
        selected={selected}
        reading={Number.isFinite(wanted) && wanted > 0}
        counts={counts}
        limit={limit}
        moreHref={loadMoreHref(c, limit, pulls.length)}
        canWrite={canWrite}
        viewer={login}
        thread={thread}
        threadFailure={threadFailure}
        href={selfUrl(c)}
        recordsFailure={recordsFailure}
        recordFailure={recordFailure}
        filesFailure={filesFailure}
        mergeable={mergeable}
        mergeMessage={mergeMessage}
        requirements={requirements}
        proposal={proposal}
        teams={teams}
        checks={checks}
        queue={queue}
        capacities={capacities}
        holds={holds}
        canDismiss={canWrite}
        links={linked.links}
        linksFailure={linked.failure}
      />,
      { title: "Pull requests", viewer: login ? { login } : null, console: true },
    );
  });

  web.get("/:owner/:repo/pulls/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const branches = (await apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`)) ?? [];
    if (!repo) return c.notFound();
    const template = await pullRequestBody(deps.deps, key);
    return c.render(
      <NewPullPage repo={repo} branches={branches} {...(template ? { template } : {})} />,
      { title: "New pull request", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/pulls", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        head: String(form.head ?? ""),
        base: String(form.base ?? ""),
      }),
    });

    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the pull request.", {
        title: "New pull request",
        viewer: null,
      });
    }

    const pull = (await response.json()) as { number: number };
    return c.redirect(`/${key}/pulls?selected=${pull.number}`, 303);
  });

  // One rendering per record: a pull is read and answered in the console's own pane, so
  // this route is a bookmark, a `gh`-printed URL and an old link all landing in one place.
  web.get("/:owner/:repo/pull/:number", (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    return c.redirect(`/${key}/pulls?selected=${encodeURIComponent(number)}`, 303);
  });

  /**
   * The page behind the pull request's "Changed files" link. `gh` reads the same
   * `/pulls/:number/files` resource; this renders the patches it returns.
   */
  web.get("/:owner/:repo/pull/:number/files", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const pull = await apiJson<{ number: number; title: string; state: string }>(
      c,
      `/repos/${key}/pulls/${number}`,
    );
    if (!repo || !pull) {
      return fail(c, 404, "Pull request not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // `undefined` is the API refusing the read (a head in another repository), which is not
    // an empty diff: the page has to say "cannot read" rather than "no changes".
    const answer = await apiJson<
      Array<{
        filename: string;
        status: string;
        additions: number;
        deletions: number;
        patch?: string;
      }>
    >(c, `/repos/${key}/pulls/${number}/files`);

    return c.render(
      <PullFilesPage repo={repo} pull={pull} files={answer ?? []} refused={answer === undefined} />,
      {
        title: `Files in #${number}`,
        viewer: login ? { login } : null,
      },
    );
  });

  web.post("/:owner/:repo/pull/:number/enqueue", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/enqueue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sha: String(form.sha ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not queue the pull request.", {
        title: "Merge queue",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/pull/:number/dequeue", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/enqueue`, {
      method: "DELETE",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(
        c,
        response.status,
        error.message ?? "Could not remove the pull request from the queue.",
        {
          title: "Merge queue",
          viewer: null,
        },
      );
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  const runsList = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const runs = (await apiJson<{ runs: RunSummary[] }>(c, `/repos/${key}/runs`))?.runs ?? [];
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;

    return c.render(
      <RunsPage
        repo={repo}
        runs={runs}
        viewer={login}
        canWrite={canWrite(await accessOf(claims), key)}
        flash={
          c.req.query("status") === "queued"
            ? "Pipeline queued. A runner picks it up when it next polls."
            : undefined
        }
      />,
      { title: `${key} runs`, viewer: login ? { login } : null },
    );
  };

  web.get("/:owner/:repo/runs", runsList);
  // `gh` and editor integrations deep-link `/actions`, and the tab already calls this
  // "Actions"; both URLs answer so neither vocabulary is a 404.
  web.get("/:owner/:repo/actions", runsList);

  const startRun = async (c: WebContext) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const response = await apiCall(c, `/repos/${key}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
        errors?: string[];
      };
      const detail = body.errors?.length ? `\n${body.errors.join("\n")}` : "";
      return c.text(
        `${body.message ?? "Could not start the pipeline."}${detail}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/${key}/runs?status=queued`, 303);
  };

  web.post("/:owner/:repo/runs", startRun);
  web.post("/:owner/:repo/actions", startRun);

  const downloadArtifact = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;

    const response = await apiCall(
      c,
      `/repos/${key}/actions/artifacts/${c.req.param("artifactId")}/zip`,
    );
    if (!response.ok) {
      return c.newResponse("That artifact is not available.\n", response.status as never);
    }
    return c.body(await response.arrayBuffer(), 200, {
      "content-type": "application/zip",
      "content-disposition":
        response.headers.get("content-disposition") ?? 'attachment; filename="artifact.zip"',
    });
  };

  web.get("/:owner/:repo/runs/:number/artifacts/:artifactId", downloadArtifact);
  web.get("/:owner/:repo/actions/:number/artifacts/:artifactId", downloadArtifact);

  const showRun = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const run = await apiJson<RunSummary & { jobs: NonNullable<RunSummary["jobs"]> }>(
      c,
      `/repos/${key}/runs/${c.req.param("number")}`,
    );
    if (!repo || !run) return c.notFound();

    // The log is read straight off the data volume: the API has no streaming endpoint yet,
    // and a tail is what a person looks at first.
    const store = deps.deps.store.repo(key);
    const record = (await store.runs.list()).find((candidate) => candidate.number === run.number);
    let log = "";
    if (record) {
      for (const job of (await store.jobs.list()).filter(
        (candidate) => candidate.runId === record.id,
      )) {
        const body = await readJobLog(store, job);
        if (!body) continue;
        log += `== ${job.name} ==\n${body.slice(-40_000)}\n`;
      }
    }

    interface ArtifactJson {
      id: number;
      name: string;
      size_in_bytes: number;
      expired: boolean;
    }
    const artifacts =
      (
        await apiJson<{ artifacts: ArtifactJson[] }>(
          c,
          `/repos/${key}/actions/runs/${run.number}/artifacts`,
        )
      )?.artifacts ?? [];

    return c.render(
      <RunPage
        repo={repo}
        run={run}
        log={log}
        accent="the runner"
        viewer={login}
        artifacts={artifacts.map((artifact) => ({
          name: artifact.name,
          size: artifact.size_in_bytes,
          href: `/${key}/runs/${run.number}/artifacts/${artifact.id}`,
          expired: artifact.expired,
        }))}
      />,
      { title: `Run #${run.number}`, viewer: login ? { login } : null },
    );
  };

  web.get("/:owner/:repo/runs/:number", showRun);
  web.get("/:owner/:repo/actions/:number", showRun);

  web.get("/:owner/:repo/merge-queue", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const entries =
      (await apiJson<
        Array<{
          pull_number: number;
          state: string;
          head_sha: string;
          enqueued_at: string;
          error?: string | null;
          merge_commit_sha?: string | null;
        }>
      >(c, `/repos/${key}/merge-queue`)) ?? [];
    return c.render(<MergeQueuePage repo={repo} entries={entries} />, {
      title: "Merge queue",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:owner/:repo/projects", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const projects =
      (await apiJson<Array<{ id: number; name: string; body: string; state: string }>>(
        c,
        `/repos/${key}/projects`,
      )) ?? [];
    return c.render(
      <ProjectsPage repo={repo} projects={projects} canWrite={repo.permissions?.push === true} />,
      { title: "Projects", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/projects/:project_id", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const board = await apiJson<{
      project: { id: number; name: string; body: string; state: string };
      columns: Array<{
        id: number;
        name: string;
        cards: Array<{ id: number; number: number; title: string; content_type: string }>;
      }>;
    }>(c, `/repos/${key}/projects/${c.req.param("project_id")}/board`);
    if (!board) return c.notFound();
    return c.render(
      <ProjectBoardPage
        repo={repo}
        project={board.project}
        columns={board.columns}
        canWrite={repo.permissions?.push === true}
      />,
      { title: board.project.name, viewer: login ? { login } : null },
    );
  });

  web.post("/:owner/:repo/projects", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.name, body: form.body }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That board was not created.", {
        title: "Projects",
        viewer: null,
      });
    }
    const created = (await response.json()) as { id: number };
    return c.redirect(`/${key}/projects/${created.id}`, 303);
  });

  web.post("/:owner/:repo/projects/:project_id/cards", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const projectId = c.req.param("project_id");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/projects/columns/${form.column_id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: Number(form.number) }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not added.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/${key}/projects/${projectId}`, 303);
  });

  web.post("/:owner/:repo/projects/:project_id/cards/:card_id", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const projectId = c.req.param("project_id");
    const cardId = c.req.param("card_id");
    const form = await c.req.parseBody();
    const wantRemove = form.remove !== undefined;
    const response = wantRemove
      ? await apiCall(c, `/repos/${key}/projects/columns/cards/${cardId}`, { method: "DELETE" })
      : await apiCall(c, `/repos/${key}/projects/columns/cards/${cardId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ column_id: Number(form.column_id) }),
        });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not moved.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/projects/${projectId}`, form.next), 303);
  });

  web.post("/:owner/:repo/pull/:number/merge", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/merge`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merge_method: "squash" }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not merge.", {
        title: "Merge",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/pull/:number/reviewers", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const reviewers = String(form.reviewers ?? "")
      .split(",")
      .map((login) => login.trim())
      .filter(Boolean);
    const team = String(form.team_reviewer ?? "").trim();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/requested_reviewers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewers, team_reviewers: team ? [team] : [] }),
    });
    if (!response.ok) {
      return c.newResponse("Could not request that review\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/pull/:number/reviews", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const capacity = String(form.capacity ?? "").trim();
    await apiCall(c, `/repos/${key}/pulls/${number}/reviews`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: String(form.event ?? "COMMENT"),
        body: String(form.body ?? ""),
        // 0030: the capacity the reviewer chose. Absent means "the API's default", which
        // is the first unmet requirement they are eligible for.
        ...(capacity ? { capacity } : {}),
      }),
    });
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  /**
   * Lift a `changes_requested` hold (0076). The API requires a message; the field here is
   * required too, so the browser refuses before the round trip that would refuse anyway.
   */
  web.post("/:owner/:repo/pull/:number/reviews/:reviewId/dismiss", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(
      c,
      `/repos/${key}/pulls/${number}/reviews/${c.req.param("reviewId")}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: String(form.message ?? "") }),
      },
    );
    if (!response.ok) {
      return c.newResponse("Could not dismiss that review\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/pull/:number/state", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/pulls/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: String(form.state ?? "closed") }),
    });
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.get("/:owner/:repo/settings", (c) =>
    c.redirect(`/${c.req.param("owner")}/${c.req.param("repo")}/settings/general`, 303),
  );

  /**
   * The mirror card's three actions (D44). Each one is a plain form post that goes through
   * the API and comes back to the settings page, so the page needs no JavaScript and the
   * API stays the only writer.
   */
  const mirrorAction =
    (method: "PUT" | "DELETE" | "POST", suffix: string) => async (c: WebContext) => {
      const login = await viewer(c);
      if (!login) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;

      const form: Record<string, unknown> | undefined =
        method === "PUT" || method === "DELETE" ? await c.req.parseBody() : undefined;
      if (method === "DELETE" && String(form?.confirm ?? "") !== "1") {
        return c.text("Confirm that mirroring should stop. Nothing was changed.\n", 422);
      }
      const prefixes = String(form?.prefixes ?? "")
        .split(",")
        .map((prefix) => prefix.trim())
        .filter(Boolean);
      const password = String(form?.password ?? "");
      const token = String(form?.token ?? "");

      const answer = await apiAnswer(c, `/repos/${key}/mirror${suffix}`, {
        method,
        ...(form
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                upstream: String(form.upstream ?? ""),
                prefixes,
                interval_seconds: Number(form.interval_seconds ?? 0),
                // An empty field means "leave the credential alone"; only a typed one
                // replaces it, because the API never returns the stored value (D44).
                ...(token ? { credentials: { token } } : {}),
                ...(password
                  ? { credentials: { username: String(form.username ?? ""), password } }
                  : {}),
              }),
            }
          : {}),
      });
      if (!answer.ok) {
        return fail(c, answer.status, answer.message ?? "The mirror could not be changed.", {
          title: "Settings",
          viewer: { login },
        });
      }
      return c.redirect(`/${key}/settings/general`, 303);
    };

  web.get("/:owner/:repo/settings/mirror/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Stop mirroring"
        description={`${key} · mirror`}
        consequence="The mirror stops fetching from its upstream. The repository and everything already fetched stay where they are."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every commit and ref already mirrored.
            </li>
            <li>
              <Icon name="check" size={18} />
              The repository's own branches and settings.
            </li>
          </ul>
        }
        action={`/${key}/settings/mirror/delete`}
        fields={[["confirm", "1"]]}
        submit="Stop mirroring"
        cancelHref={`/${key}/settings/general`}
        cancelLabel="Keep mirroring"
        note="Nothing changes until you click."
      />,
      { title: "Stop mirroring", viewer: { login } },
    );
  });

  /**
   * Adding and removing a collaborator. HTML has no PUT or DELETE, so these two forms are
   * those methods against the API; the page it returns to is the same card.
   */
  web.post("/:owner/:repo/settings/access", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: { login },
        },
      );
    }
    const form = await c.req.parseBody();
    const target = String(form.login ?? "").trim();
    const role = String(form.role ?? "write");
    const answer = await apiAnswer(c, `/repos/${key}/collaborators/${encodeURIComponent(target)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: role }),
    });
    if (!answer.ok) {
      return accessSettingsPage(c, key, repo, login, {
        error: answer.message ?? "That collaborator could not be added.",
      });
    }
    return c.redirect(`/${key}/settings/access?status=added`, 303);
  });

  web.post("/:owner/:repo/settings/access/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: { login },
        },
      );
    }
    const form = await c.req.parseBody();
    const target = String(form.login ?? "").trim();
    const answer = await apiAnswer(c, `/repos/${key}/collaborators/${encodeURIComponent(target)}`, {
      method: "DELETE",
    });
    if (!answer.ok) {
      return accessSettingsPage(c, key, repo, login, {
        error: answer.message ?? "That collaborator could not be removed.",
      });
    }
    return c.redirect(`/${key}/settings/access?status=removed`, 303);
  });

  web.post("/:owner/:repo/settings/mirror", mirrorAction("PUT", ""));
  web.post("/:owner/:repo/settings/mirror/delete", mirrorAction("DELETE", ""));
  web.post("/:owner/:repo/settings/mirror/fetch", mirrorAction("POST", "/fetch"));

  /**
   * The collaborators card, rendered from the API (0077). A list that cannot be read is a
   * 500 on the section, not an empty list: "nobody has access" is the opposite fact.
   */
  const accessSettingsPage = async (
    c: WebContext,
    key: string,
    repo: RepoJson,
    login: string | null,
    extra: { saved?: string; error?: string } = {},
  ) => {
    const collaborators = await apiJson<Array<{ login: string; role_name?: string }>>(
      c,
      `/repos/${key}/collaborators`,
    );
    if (!collaborators) {
      return fail(c, 500, "The collaborator list could not be read.", {
        title: "Settings",
        viewer: login ? { login } : null,
      });
    }
    return c.render(
      <RepoSettingsAccessPage
        repo={repo}
        owner={key.split("/")[0] ?? ""}
        collaborators={collaborators.map((row) => ({
          login: row.login,
          role: row.role_name === "admin" ? "admin" : row.role_name === "write" ? "write" : "read",
        }))}
        {...extra}
      />,
      { title: "Settings", viewer: login ? { login } : null },
    );
  };

  web.get("/:owner/:repo/settings/:section", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const section = c.req.param("section") ?? "general";
    if (
      !["general", "access", "branches", "approvals", "proposals", "webhooks", "danger"].includes(
        section,
      )
    ) {
      return c.notFound();
    }
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    // Settings is administration, so the tab is not offered to anyone else and the address
    // answers the same way whether it was typed or followed from a stale link.
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: login ? { login } : null,
        },
      );
    }

    const owner = c.req.param("owner") ?? "";
    const teams =
      (await apiJson<Array<{ slug: string; name: string }>>(c, `/orgs/${owner}/teams`)) ?? [];
    const teamOptions = teams.map((team) => ({
      id: `${owner}/${team.slug}`,
      name: team.name,
    }));

    if (section === "approvals") {
      const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
        floor: 0,
        rules: [],
      };
      return c.render(
        <ApprovalRulesPage
          repo={repo}
          floor={rules.floor}
          rules={rules.rules}
          teams={teamOptions}
          saved={c.req.query("status") === "saved"}
        />,
        { title: "Settings", viewer: login ? { login } : null },
      );
    }

    if (section === "access") {
      const status = c.req.query("status");
      return accessSettingsPage(c, key, repo, login ?? null, {
        ...(status === "added" ? { saved: "Collaborator added." } : {}),
        ...(status === "removed" ? { saved: "Collaborator removed." } : {}),
      });
    }

    if (section === "proposals") {
      const settings = await apiJson<{ accept_outside_contributions: boolean }>(
        c,
        `/repos/${key}/proposals/settings`,
      );
      if (!settings) {
        return fail(c, 500, "The proposal settings could not be read.", {
          title: "Settings",
          viewer: login ? { login } : null,
        });
      }
      return c.render(
        <ProposalSettingsPage
          repo={repo}
          acceptOutsideContributions={settings.accept_outside_contributions}
          saved={c.req.query("status") === "saved"}
        />,
        { title: "Settings", viewer: login ? { login } : null },
      );
    }

    const protections =
      (await apiJson<
        Array<{
          pattern: string;
          allow_direct_push: boolean;
          block_force: boolean;
          block_delete: boolean;
          required_approvals: number;
          dismiss_stale: boolean;
          approval_rules?: Array<{ teams: string[]; min_approvals: number }>;
        }>
      >(c, `/repos/${key}/protections`)) ?? [];

    const webhooks = (await apiJson<WebhookSummary[]>(c, `/repos/${key}/hooks`)) ?? [];

    // A 404 is the API saying "not mirrored", which is a state and not a failure (D44).
    const mirror = await apiJson<MirrorSummary>(c, `/repos/${key}/mirror`);

    return c.render(
      <RepoSettingsPage
        repo={repo}
        protections={protections}
        webhooks={webhooks}
        teams={teamOptions}
        approvalRules={
          protections.find((rule) => rule.pattern === `refs/heads/${repo.default_branch}`)
            ?.approval_rules ?? []
        }
        mirror={mirror ?? null}
        section={section as "general" | "branches" | "webhooks" | "danger"}
      />,
      {
        title: "Settings",
        viewer: login ? { login } : null,
      },
    );
  });

  /**
   * The approval-rule form endpoints. The page lives under `/settings/approvals`, but the
   * forms post to the API's own path (`/repos/…/approval-rules`) so the browser-facing
   * name and the API name cannot drift: HTML has no PUT, so this route is the PUT.
   */
  function parseApproverText(value: string): Array<{ kind: "user" | "team"; subject: string }> {
    return value
      .split(",")
      .map((token) => token.trim().replace(/^@/, ""))
      .filter(Boolean)
      .map((token) =>
        token.includes("/")
          ? { kind: "team" as const, subject: token }
          : { kind: "user" as const, subject: token },
      );
  }

  /** The other rules ride along as JSON; a hand-edited value is dropped, not trusted. */
  function parseCarriedRules(value: unknown): Array<{
    id?: string;
    pattern: string;
    mode: string;
    count: number;
    optional?: boolean;
    label?: string;
    approvers: Array<{ kind: "user" | "team"; subject: string }>;
  }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(value ?? "[]"));
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const rules = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const candidate = entry as Record<string, unknown>;
      const mode = candidate.mode;
      if (mode !== "path" && mode !== "fallback" && mode !== "exclusive") continue;
      if (typeof candidate.pattern !== "string") continue;
      const approvers: Array<{ kind: "user" | "team"; subject: string }> = Array.isArray(
        candidate.approvers,
      )
        ? candidate.approvers.flatMap((approver) => {
            if (typeof approver !== "object" || approver === null) return [];
            const item = approver as { kind?: unknown; subject?: unknown };
            if (item.kind !== "user" && item.kind !== "team") return [];
            if (typeof item.subject !== "string") return [];
            const kind: "user" | "team" = item.kind;
            return [{ kind, subject: item.subject }];
          })
        : [];
      rules.push({
        ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
        pattern: candidate.pattern,
        mode,
        count: Number(candidate.count),
        ...(candidate.optional === true ? { optional: true } : {}),
        ...(typeof candidate.label === "string" && candidate.label !== ""
          ? { label: candidate.label }
          : {}),
        approvers,
      });
    }
    return rules;
  }

  /**
   * Re-render the rules editor with the API's refusal in the form that caused it. The
   * status is 422 because the rule set was refused, and the typed values are kept.
   */
  async function showApprovalRules(
    c: WebContext,
    login: string,
    key: string,
    refused: {
      error?: string;
      errorTarget?: string;
      draft?: ApprovalRuleDraftInput | null;
    } = {},
  ): Promise<Response> {
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
      floor: 0,
      rules: [],
    };
    const owner = key.split("/")[0] ?? "";
    const teams =
      (await apiJson<Array<{ slug: string; name: string }>>(c, `/orgs/${owner}/teams`)) ?? [];
    if (refused.error) c.status(422);
    return c.render(
      <ApprovalRulesPage
        repo={repo}
        floor={rules.floor}
        rules={rules.rules}
        teams={teams.map((team) => ({ id: `${owner}/${team.slug}`, name: team.name }))}
        {...refused}
      />,
      { title: "Settings", viewer: { login } },
    );
  }

  web.get("/:owner/:repo/approval-rules/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = (c.req.query("id") ?? "").trim();
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
      floor: 0,
      rules: [],
    };
    const rule = rules.rules.find((entry) => entry.id === id);
    if (!repo || !rule) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Delete approval rule"
        description={`${key} · approvals`}
        meta={rule.pattern}
        consequence="The rule is removed from this repository. Pull requests that match its pattern stop requiring its approvals immediately."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every other approval rule and the floor.
            </li>
            <li>
              <Icon name="check" size={18} />
              Reviews and approvals already recorded.
            </li>
          </ul>
        }
        action={`/repos/${key}/approval-rules`}
        fields={[
          ["intent", "delete"],
          ["id", rule.id],
          ["floor", String(rules.floor)],
          ["carried", carriedRules(rules.rules, rule.id)],
          ["confirm", "1"],
        ]}
        submit="Delete rule"
        cancelHref={`/${key}/settings/approvals`}
        cancelLabel="Keep rule"
        note="Nothing changes until you click."
      />,
      { title: "Delete approval rule", viewer: { login } },
    );
  });

  web.post("/repos/:owner/:repo/approval-rules", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const intent = String(form.intent ?? "add");
    if (intent === "delete" && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was changed.\n", 422);
    }
    const floor = Number(form.floor ?? 0) || 0;
    const carried = parseCarriedRules(form.carried);
    const editedId = String(form.id ?? "");
    const changed = {
      pattern: String(form.pattern ?? "").trim(),
      mode: String(form.mode ?? "path"),
      count: Number(form.count ?? 0),
      optional: form.optional === "1",
      ...(String(form.label ?? "").trim() ? { label: String(form.label).trim() } : {}),
      approvers: parseApproverText(String(form.approvers ?? "")),
    };
    const rules =
      intent === "add"
        ? [...carried, changed]
        : intent === "save"
          ? [...carried, { ...(editedId ? { id: editedId } : {}), ...changed }]
          : carried;

    const answer = await apiAnswer<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ floor, rules }),
    });
    if (!answer.ok) {
      // Only a refused rule set belongs in the form. A refusal of the caller, or a forge
      // that could not answer, is not something the editor can fix by retyping.
      if (answer.status >= 500 || answer.status === 401 || answer.status === 403) {
        return fail(c, answer.status, answer.message ?? "The approval rules could not be saved.", {
          title: "Settings",
          viewer: { login },
        });
      }
      return showApprovalRules(c, login, key, {
        error: answer.message ?? "The approval rules were refused.",
        errorTarget: intent === "floor" ? "floor" : intent === "save" ? editedId : "add",
        draft:
          intent === "add" || intent === "save"
            ? {
                intent,
                ...(intent === "save" ? { id: editedId } : {}),
                pattern: String(form.pattern ?? ""),
                mode: String(form.mode ?? "path"),
                count: String(form.count ?? ""),
                optional: form.optional === "1",
                label: String(form.label ?? ""),
                approvers: String(form.approvers ?? ""),
              }
            : null,
      });
    }
    return c.redirect(`/${key}/settings/approvals?status=saved`, 303);
  });

  /** 0051: the outside-contributions switch, as a form over the same API endpoint. */
  web.post("/repos/:owner/:repo/proposals/settings", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const answer = await apiAnswer(c, `/repos/${key}/proposals/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accept_outside_contributions: form.accept_outside_contributions === "1",
      }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The proposal settings could not be saved.", {
        title: "Settings",
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/settings/proposals?status=saved`, 303);
  });

  /**
   * 0054: the author or a maintainer moves a proposal between draft and ready. HTML forms
   * cannot PATCH, so the browser posts here and this route issues the PATCH the API
   * declares; the path stays the API's own.
   */
  web.post("/repos/:owner/:repo/proposals/:number", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const answer = await apiAnswer(c, `/repos/${key}/proposals/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: form.draft === "1" }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The draft state could not be changed.", {
        title: "Proposal",
        viewer: { login },
      });
    }
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/settings", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        description: String(form.description ?? ""),
        // The API validates and normalises topics; an empty list clears them, which is
        // what an emptied field means.
        topics: String(form.topics ?? "")
          .split(",")
          .map((topic) => topic.trim())
          .filter(Boolean),
        homepage: String(form.homepage ?? "").trim(),
        // Only an answer the API knows is sent: a form that lost its radios must not
        // silently change the repository's reach.
        ...(isVisibility(form.visibility) ? { visibility: form.visibility } : {}),
        archived: form.archived === "1",
      }),
    });
    if (!response.ok) return c.text("Could not update the repository\n", response.status as never);
    return c.redirect(`/${key}/settings/general`, 303);
  });

  web.post("/:owner/:repo/settings/protection", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const branch = String(form.branch ?? "").trim();
    if (!branch) return c.text("A branch is required\n", 422);
    const response = await apiCall(
      c,
      `/repos/${key}/branches/${encodeURIComponent(branch)}/protection`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          required_pull_request_reviews: {
            required_approving_review_count: Number(form.required_approvals ?? "0") || 0,
            dismiss_stale_reviews: form.dismiss_stale === "1",
            approval_rules: [1, 2, 3]
              .map((row) => ({
                teams: [String(form[`approval_team_${row}`] ?? "")].filter(Boolean),
                min_approvals: Number(form[`approval_count_${row}`] ?? "0") || 0,
              }))
              .filter((rule) => rule.teams.length > 0 && rule.min_approvals > 0),
          },
          allow_force_pushes: { enabled: form.block_force !== "1" },
          allow_deletions: { enabled: form.block_delete !== "1" },
          allow_direct_push: form.allow_direct_push === "1",
        }),
      },
    );
    if (!response.ok) return c.text("Could not save protection\n", response.status as never);
    return c.redirect(`/${key}/settings/branches`, 303);
  });

  web.get("/:owner/:repo/settings/protection/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const pattern = (c.req.query("pattern") ?? "").trim();
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo || !pattern) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Remove protection rule"
        description={`${key} · branch protection`}
        meta={pattern}
        consequence="The rule stops applying immediately. Branches it covered no longer require its approvals, and its restrictions on force-pushes and deletions no longer apply."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              The branches and their commits.
            </li>
            <li>
              <Icon name="check" size={18} />
              Reviews and approvals already recorded.
            </li>
          </ul>
        }
        action={`/${key}/settings/protection/delete`}
        fields={[
          ["pattern", pattern],
          ["confirm", "1"],
        ]}
        submit="Remove rule"
        cancelHref={`/${key}/settings/branches`}
        cancelLabel="Keep rule"
        note="Nothing changes until you click."
      />,
      { title: "Remove protection rule", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/settings/protection/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const pattern = String(form.pattern ?? "");
    const branch = pattern.replace(/^refs\/heads\//, "");
    await apiCall(c, `/repos/${key}/branches/${encodeURIComponent(branch)}/protection`, {
      method: "DELETE",
    });
    return c.redirect(`/${key}/settings/branches`, 303);
  });

  web.post("/:owner/:repo/settings/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "").trim() !== key) {
      return c.text("Type the repository name exactly to delete it.\n", 422);
    }
    const response = await apiCall(c, `/repos/${key}`, { method: "DELETE" });
    if (!response.ok) {
      return c.newResponse("Could not delete the repository\n", response.status as never);
    }
    return c.redirect("/", 303);
  });

  interface ReleaseJson {
    id: number;
    tag_name: string;
    name: string;
    draft: boolean;
    prerelease: boolean;
    published_at: string | null;
    body: string;
    html_url: string;
    assets: Array<{ id: number; name: string; size: number; browser_download_url: string }>;
  }

  web.get("/:owner/:repo/releases", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const releases = (await apiJson<ReleaseJson[]>(c, `/repos/${key}/releases?per_page=100`)) ?? [];
    return c.render(<ReleasesPage repo={repo} releases={releases} />, {
      title: "Releases",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:owner/:repo/releases/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    return c.render(<NewReleasePage repo={repo} />, {
      title: "New release",
      viewer: { login },
    });
  });

  web.post("/:owner/:repo/releases", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/releases`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tag_name: String(form.tag_name ?? ""),
        target_commitish: String(form.target_commitish ?? ""),
        name: String(form.name ?? ""),
        body: String(form.body ?? ""),
        draft: form.draft === "1",
        prerelease: form.prerelease === "1",
      }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the release.", {
        title: "New release",
        viewer: null,
      });
    }
    return c.redirect(`/${key}/releases`, 303);
  });

  web.get("/:owner/:repo/releases/tag/:tag", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const release = await apiJson<ReleaseJson>(
      c,
      `/repos/${key}/releases/tags/${encodeURIComponent(c.req.param("tag"))}`,
    );
    if (!repo || !release) {
      return fail(c, 404, "Release not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }
    return c.render(<ReleasesPage repo={repo} releases={[release]} />, {
      title: release.name || release.tag_name,
      viewer: login ? { login } : null,
    });
  });

  web.get("/:owner/:repo", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The landing page is the repository: refs, the head commit, the tree, then the README.
    // Reading the root listing first means the README is one request instead of three
    // guesses, and the tree comes free with it.
    const [branches, tags, root, contributors] = await Promise.all([
      apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`),
      apiJson<Array<{ name: string }>>(c, `/repos/${key}/tags`),
      // The root listing comes from the tree API for the reason the console reads trees:
      // it is the answer that can say it was truncated.
      readTreeLevel(c, key, repo.default_branch ?? "main"),
      apiJson<Array<{ login: string; contributions: number }>>(
        c,
        `/repos/${key}/contributors?per_page=100`,
      ),
    ]);

    const ref = repo.default_branch ?? "main";
    const refs = branches ?? [];
    const listing = root.ok ? root.entries : [];
    const entries = [...listing].sort((left, right) => {
      const dir = Number(right.type === "dir") - Number(left.type === "dir");
      return dir !== 0 ? dir : left.name.localeCompare(right.name);
    });

    const readmeEntry = entries.find(
      (entry) => entry.type === "file" && /^readme(\.(md|markdown|txt))?$/i.test(entry.name),
    );
    let readme: string | null = null;
    if (readmeEntry) {
      const contents = await apiJson<{ content?: string }>(
        c,
        `/repos/${key}/contents/${readmeEntry.path}`,
      );
      if (contents?.content) {
        readme = new TextDecoder().decode(Uint8Array.fromBase64(contents.content));
      }
    }

    // An empty repository has no commit to show, which is different from a failed read:
    // the API answers 409 there and the page says "empty" rather than "not found".
    const head =
      (
        await apiJson<
          Array<{
            sha: string;
            commit: { message: string; author: { name: string; date: string } };
          }>
        >(c, `/repos/${key}/commits?sha=${encodeURIComponent(ref)}&per_page=1`)
      )?.[0] ?? null;

    // The head commit's checks, which the mock draws beside the branch picker. Without a
    // head there is nothing to run and nothing to say.
    const checks = head ? await headChecks(c, key, head.sha) : undefined;

    // The facts rail carries the latest release when there is one; a repository without
    // releases simply has no block, rather than a block that says "none".
    const latestRelease =
      (
        await apiJson<
          Array<{ name: string | null; tag_name: string; published_at: string | null }>
        >(c, `/repos/${key}/releases?per_page=1`)
      )?.[0] ?? null;

    return c.render(
      <RepoPage
        repo={repo}
        readme={readme}
        branches={refs}
        tags={tags ?? []}
        entries={entries}
        treeTruncated={root.ok && root.truncated}
        head={head}
        checks={checks}
        latestRelease={latestRelease}
        contributors={contributors ?? []}
        readmeName={readmeEntry?.name ?? null}
      />,
      {
        title: repo.full_name,
        viewer: login ? { login } : null,
      },
    );
  });

  // Starring and watching write through the REST routes, so the UI and `gh` cannot
  // disagree about who starred what.
  const socialAction =
    (action: "star" | "unstar" | "watch" | "unwatch") => async (c: WebContext) => {
      const login = await viewer(c);
      if (!login) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
      const watch = action === "watch" || action === "unwatch";
      const add = action === "star" || action === "watch";
      const response = await apiCall(
        c,
        watch ? `/repos/${key}/subscription` : `/user/starred/${key}`,
        {
          method: add ? "PUT" : "DELETE",
          headers: watch && add ? { "content-type": "application/json" } : undefined,
          body: watch && add ? JSON.stringify({ subscribed: true }) : undefined,
        },
      );
      if (!response.ok) return c.text("the repository could not be updated\n", 502);
      return c.redirect(backTo(c, `/${key}`), 303);
    };

  web.post("/:owner/:repo/star", socialAction("star"));
  web.post("/:owner/:repo/unstar", socialAction("unstar"));
  web.post("/:owner/:repo/watch", socialAction("watch"));
  web.post("/:owner/:repo/unwatch", socialAction("unwatch"));

  /**
   * A ref may contain slashes (`edit/octocat-1`) and so may the path after it, so the URL
   * alone cannot say where one ends: the longest prefix of the remainder that names a ref
   * wins. Without this, a branch someone proposed an edit to is unreachable from the
   * console that produced it.
   */
  const refAndPath = async (
    c: WebContext,
    key: string,
    mode: string,
  ): Promise<{ ref: string; path: string }> => {
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const marker = `/${owner}/${name}/${mode}/`;
    const at = c.req.path.indexOf(marker);
    const rest = at === -1 ? "" : c.req.path.slice(at + marker.length);
    const segments = rest
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    if (segments.length === 0) return { ref: "main", path: "" };
    const first = { ref: segments[0]!, path: segments.slice(1).join("/") };
    if (segments.length === 1) return first;

    const refs = await apiJson<Array<{ ref: string }>>(c, `/repos/${key}/git/refs`);
    if (!refs) return first;
    const names = new Set(refs.map((entry) => entry.ref.replace(/^refs\/(?:heads|tags)\//, "")));
    for (let count = segments.length; count >= 1; count -= 1) {
      const candidate = segments.slice(0, count).join("/");
      if (names.has(candidate)) {
        return { ref: candidate, path: segments.slice(count).join("/") };
      }
    }
    return first;
  };

  /**
   * One level of a tree, read from the git tree API.
   *
   * Not `/contents`, which answers a directory as a bare array — GitHub's shape, with
   * nowhere to say that the server stopped listing. Enroute truncates a tree that is too
   * large rather than paginate it, so a listing that cannot carry `truncated` can only lie
   * by omission. The tree API carries it, and carries each entry's sha, which is how the
   * next level is named.
   */
  const readTreeLevel = async (c: WebContext, key: string, treeish: string, prefix = "") => {
    const answer = await apiAnswer<{
      tree: Array<{ path: string; type: string; sha: string }>;
      truncated: boolean;
    }>(c, `/repos/${key}/git/trees/${encodeURIComponent(treeish)}`);
    if (!answer.ok) return { ok: false as const, message: answer.message };
    // A tree's entries are named from the root of *that* tree, so a subtree's answer is
    // relative to it; the console addresses everything from the repository root.
    const absolute = (path: string) => (prefix === "" ? path : `${prefix}/${path}`);
    return {
      ok: true as const,
      entries: answer.data.tree.map((entry) => ({
        name: entry.path.slice(entry.path.lastIndexOf("/") + 1),
        path: absolute(entry.path),
        type: entry.type === "tree" ? ("dir" as const) : ("file" as const),
        sha: entry.sha,
      })),
      truncated: answer.data.truncated,
    };
  };

  /**
   * The rail's tree for one path: one read per level from the ref down, so the rail is
   * expanded exactly along the current path and every row links to what it names. The walk
   * also names the path itself, so a page learns whether it is a directory or a file from
   * the answer that draws its rail rather than from a second question.
   */
  const readTreePath = async (c: WebContext, key: string, ref: string, path: string) => {
    const segments = path.split("/").filter(Boolean);
    const levels: TreeLevel[] = [];
    let treeish = ref;
    let target: TreeEntry | undefined;
    let treeFailure: PaneFailure | undefined;
    let partialTree: string | undefined;

    for (let depth = 0; depth <= segments.length; depth += 1) {
      const answer = await readTreeLevel(c, key, treeish, segments.slice(0, depth).join("/"));
      if (!answer.ok) {
        if (depth === 0) treeFailure = { message: answer.message };
        else partialTree = "A folder above this path could not be read.";
        break;
      }
      levels.push({
        path: segments.slice(0, depth).join("/"),
        entries: answer.entries,
        ...(answer.truncated ? { truncated: true } : {}),
      });
      if (depth === segments.length) break;
      const next = answer.entries.find(
        (entry) => entry.path === segments.slice(0, depth + 1).join("/"),
      );
      if (!next) break;
      target = next;
      if (next.type !== "dir") break;
      treeish = next.sha;
    }

    return { levels, target, treeFailure, partialTree };
  };

  const fileRoute = async (c: WebContext, mode: "tree" | "blob") => {
    const login = await viewer(c);
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const key = `${owner}/${name}`;
    const { ref, path } = await refAndPath(c, key, mode);

    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // One walk answers both questions the page has: what the rail draws, and whether the
    // address names a directory or a file. Nothing here has to guess from an array shape.
    const { levels, target, treeFailure, partialTree } = await readTreePath(c, key, ref, path);
    // The rail's branch list is navigation, not the page's subject: a failed read drops the
    // group instead of the page, and the tree pane already names a read it could not make.
    const branchRead = await apiJson<RefJson[]>(c, `/repos/${key}/branches?per_page=100`);
    const branches = (branchRead ?? []).map((branch) => branch.name);

    if (path !== "" && target?.path !== path) {
      // The tree answered without the path in it. A failure further up is not a 404: it is
      // "cannot check", and saying "not found" would be a verdict we did not reach.
      if (treeFailure || partialTree) {
        return fail(c, 500, partialTree ?? treeFailure?.message ?? "The tree could not be read.", {
          title: "Not readable",
          viewer: login ? { login } : null,
        });
      }
      return fail(c, 404, "Path not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const isDirectory = target === undefined || target.type === "dir";

    if (isDirectory) {
      const level = levels[levels.length - 1];
      if (!level) {
        return fail(c, 500, treeFailure?.message ?? "The tree could not be read.", {
          title: "Not readable",
          viewer: login ? { login } : null,
        });
      }
      return c.render(
        <DirectoryConsolePage
          repo={repo}
          ref={ref}
          path={path}
          entries={level.entries}
          levels={levels}
          href={selfUrl(c)}
          treeFailure={treeFailure}
          partialTree={partialTree}
          branches={branches}
          canWrite={repo.permissions?.push === true}
          truncated={level.truncated === true}
        />,
        {
          title: `${repo.full_name}${path ? `/${path}` : ""}`,
          viewer: login ? { login } : null,
          console: true,
        },
      );
    }

    const file = await apiJson<{ type: string; content: string; path: string }>(
      c,
      `/repos/${key}/contents/${pathHref(path)}?ref=${encodeURIComponent(ref)}`,
    );
    if (!file || file.type !== "file") {
      return fail(c, 404, "Path not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }
    const bytes = Uint8Array.fromBase64(file.content);
    // A blob that is not text is shown for what it is rather than decoded into a pane of
    // U+FFFD. Images are recognised by their bytes, not their name; SVG is not one of them
    // because the raw route answers every blob as `application/octet-stream`, so an <img>
    // would be given no type to trust. Anything else stays a download, never a picture.
    const text = isTextBlob(bytes) ? new TextDecoder().decode(bytes) : null;
    const imageType = text === null ? sniffImage(bytes)?.contentType : undefined;
    // The rail (the ref's tree) and the record pane (the blame) are separate reads, so
    // each may fail on its own. The file itself is not: it is what the address names,
    // and a code pane of nothing would be a page-level lie.
    // The blame endpoint answers `{ ranges: [...] }`, and a 4xx (too large, not found)
    // must leave the pane empty rather than fail the page. It is not read at all for a
    // binary blob: blame is the last commit for each *line*, and the API refuses to blame
    // one anyway, so a read would only turn "no lines" into a pane-level failure.
    const blameAnswer =
      text === null
        ? undefined
        : await apiAnswer<{ ranges: BlameRange[] }>(
            c,
            `/repos/${key}/blame/${encodeURIComponent(ref)}/${pathHref(path)}`,
          );
    const blameFailure =
      blameAnswer && !blameAnswer.ok && blameAnswer.status >= 500
        ? { message: blameAnswer.message }
        : undefined;
    const blame = blameAnswer?.ok ? (blameAnswer.data.ranges ?? []) : [];
    return c.render(
      <BlobConsolePage
        repo={repo}
        ref={ref}
        path={path}
        text={text}
        size={bytes.length}
        imageType={imageType}
        levels={levels}
        blame={blame}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        branches={branches}
        blameFailure={blameFailure}
        canWrite={repo.permissions?.push === true}
      />,
      {
        title: `${repo.full_name}/${path}`,
        viewer: login ? { login } : null,
        console: true,
      },
    );
  };

  web.get("/:owner/:repo/tree/:ref/*", (c) => fileRoute(c, "tree"));
  web.get("/:owner/:repo/blob/:ref/*", (c) => fileRoute(c, "blob"));
  web.get("/:owner/:repo/tree/:ref", (c) => fileRoute(c, "tree"));
  web.get("/:owner/:repo/blob/:ref", (c) => fileRoute(c, "blob"));

  /**
   * Editing one file, in the console (D10). The commit is made by Enroute through Korrekt,
   * never by a Git push, so the policy a push would meet is applied here and in the API
   * before `CreateCommit`: write access, and no direct push on a protected branch.
   */
  /** The ref and path a file action names, after `/edit|new|delete|upload/<action>`. */
  const fileActionTarget = (c: WebContext, key: string, action: string) =>
    refAndPath(c, key, action);

  const editRefusal = async (c: WebContext, key: string, ref: string) => {
    const protections = await deps.deps.store.repo(key).protections.list();
    const refname = `refs/heads/${ref}`;
    return protections.find((candidate) =>
      candidate.pattern.endsWith("*")
        ? refname.startsWith(candidate.pattern.slice(0, -1))
        : candidate.pattern === refname,
    );
  };

  const treeHref = (key: string, ref: string, dir: string) =>
    `/${key}/tree/${refPath(ref)}${dir ? `/${pathHref(dir)}` : ""}`;

  /**
   * A proposal is a real branch: created at the tip of the branch that refused the direct
   * commit, written to, then offered as a pull request. Naming it after the person who
   * made it keeps two proposals from colliding without a lock.
   */
  const proposeBranch = async (
    c: WebContext,
    input: { key: string; ref: string; login: string; prefix: string },
  ): Promise<{ branch?: string; message?: string }> => {
    const tip = await apiJson<{ commit: { sha: string } }>(
      c,
      `/repos/${input.key}/branches/${refPath(input.ref)}`,
    );
    if (!tip) return { message: `The tip of ${input.ref} could not be read.` };
    const branches =
      (await apiJson<RefJson[]>(c, `/repos/${input.key}/branches?per_page=100`)) ?? [];
    const taken = new Set(branches.map((entry) => entry.name));
    let name = "";
    for (let attempt = 1; attempt <= 50 && name === ""; attempt += 1) {
      const candidate = `${input.prefix}/${input.login}-${attempt}`;
      if (!taken.has(candidate)) name = candidate;
    }
    if (name === "") name = `${input.prefix}/${input.login}-${Date.now().toString(36)}`;
    const created = await apiAnswer<unknown>(c, `/repos/${input.key}/git/refs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: `refs/heads/${name}`, sha: tip.commit.sha }),
    });
    if (!created.ok) {
      return { message: created.message ?? "The new branch could not be created." };
    }
    return { branch: name };
  };

  const showEditor = async (c: WebContext, mode: "edit" | "new") => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, mode);
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // A protected branch is not a refusal: GitHub's editor offers to put the commit on a
    // new branch and open a pull request, and that is exactly what D10 asks of us — the
    // commit never lands on the protected ref.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;

    let text = "";
    let sha = "";
    let target = path;
    if (mode === "edit") {
      const contents = await apiJson<{
        type: string;
        content: string;
        path: string;
        sha: string;
      }>(c, `/repos/${key}/contents/${path}?ref=${encodeURIComponent(ref)}`);
      if (!contents || contents.type !== "file") {
        return fail(c, 404, "That file is not there.", {
          title: "Not found",
          viewer: { login },
        });
      }

      const bytes = Uint8Array.fromBase64(contents.content);
      // The editor posts text, and the server commits exactly what it receives. A binary
      // file decoded as text and saved would replace its bytes with U+FFFD, so it is
      // refused before the form is drawn instead of after the damage.
      if (bytes.length > 1024 * 1024) {
        return fail(c, 413, "This file is too large to edit in the browser (limit 1 MiB).", {
          title: "Too large",
          viewer: { login },
        });
      }
      if (!isTextBlob(bytes)) {
        return fail(c, 422, "This file is not text, so it cannot be edited as one.", {
          title: "Not editable",
          viewer: { login },
        });
      }
      text = new TextDecoder().decode(bytes);
      sha = contents.sha;
      target = contents.path;
    }

    const { levels, treeFailure, partialTree } = await readTreePath(c, key, ref, target);
    return c.render(
      <EditFileConsolePage
        repo={repo}
        ref={ref}
        path={target}
        text={text}
        sha={sha}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        propose={propose}
        newFile={mode === "new"}
      />,
      {
        title: mode === "new" ? "New file" : `Editing ${target}`,
        viewer: { login },
        console: true,
      },
    );
  };

  const renderEditorError = async (
    c: WebContext,
    input: {
      repo: RepoJson;
      ref: string;
      key: string;
      path: string;
      text: string;
      sha: string;
      propose: boolean;
      newFile: boolean;
      error: string;
      status: number;
    },
  ) => {
    const { levels, treeFailure, partialTree } = await readTreePath(
      c,
      input.key,
      input.ref,
      input.path,
    );
    c.status(input.status === 409 ? 409 : 422);
    return c.render(
      <EditFileConsolePage
        repo={input.repo}
        ref={input.ref}
        path={input.path}
        text={input.text}
        sha={input.sha}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        propose={input.propose}
        newFile={input.newFile}
        error={input.error}
      />,
      {
        title: input.newFile ? "New file" : `Editing ${input.path}`,
        viewer: null,
        console: true,
      },
    );
  };

  const saveEditor = async (c: WebContext, mode: "edit" | "new") => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: original } = await fileActionTarget(c, key, mode);
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const form = await c.req.parseBody();
    const message = String(form.message ?? "").trim();
    const content = String(form.content ?? "");
    const sha = String(form.sha ?? "");
    // The name is editable: changing it on an existing file is a rename, and on a new file
    // it is the only place the name exists.
    const path = String(form.path ?? "").trim() || (mode === "edit" ? original : "");
    const encoded = new TextEncoder().encode(content).toBase64();
    const rename = mode === "edit" && path !== original;

    const rule = await editRefusal(c, key, ref);
    const propose = String(form.mode ?? "") === "propose" || (rule ? !rule.allowDirectPush : false);

    if (!path) {
      return renderEditorError(c, {
        repo,
        ref,
        key,
        path: original,
        text: content,
        sha,
        propose,
        newFile: mode === "new",
        error: "A file name is required.",
        status: 422,
      });
    }
    if (!message) {
      return renderEditorError(c, {
        repo,
        ref,
        key,
        path,
        text: content,
        sha,
        propose,
        newFile: mode === "new",
        error: "A commit message is required.",
        status: 422,
      });
    }

    let branch = ref;
    let refused = "";
    if (propose) {
      const proposed = await proposeBranch(c, { key, ref, login, prefix: "edit" });
      if (proposed.branch) branch = proposed.branch;
      else refused = proposed.message ?? "The new branch could not be created.";
    }

    const answer = refused
      ? { ok: false as const, status: 422, message: refused }
      : await apiAnswer<unknown>(c, `/repos/${key}/contents/${pathHref(path)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message,
            content: encoded,
            // A file that does not exist yet has no blob to name.
            sha: mode === "new" ? "" : sha,
            branch,
            ...(rename ? { previous_path: original } : {}),
          }),
        });
    if (answer.ok) {
      return c.redirect(
        propose
          ? `/${key}/compare/${refPath(ref)}...${refPath(branch)}`
          : `/${key}/blob/${refPath(ref)}/${pathHref(path)}`,
        303,
      );
    }

    // Nothing is lost: the form carries the submitted text and the API's sentence explains
    // exactly which rule refused it.
    return renderEditorError(c, {
      repo,
      ref,
      key,
      path,
      text: content,
      sha,
      propose,
      newFile: mode === "new",
      error: answer.message ?? "The commit was refused.",
      status: answer.status,
    });
  };

  web.get("/:owner/:repo/edit/:ref", (c) => showEditor(c, "edit"));
  web.get("/:owner/:repo/edit/:ref/*", (c) => showEditor(c, "edit"));
  web.post("/:owner/:repo/edit/:ref", (c) => saveEditor(c, "edit"));
  web.post("/:owner/:repo/edit/:ref/*", (c) => saveEditor(c, "edit"));
  web.get("/:owner/:repo/new/:ref", (c) => showEditor(c, "new"));
  web.get("/:owner/:repo/new/:ref/*", (c) => showEditor(c, "new"));
  web.post("/:owner/:repo/new/:ref", (c) => saveEditor(c, "new"));
  web.post("/:owner/:repo/new/:ref/*", (c) => saveEditor(c, "new"));

  /** Deleting a file: one commit, one confirmation, never a silent row action. */
  const showDeleteFile = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, "delete");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // The same rule the editor follows: a protected branch does not refuse the work, it
    // moves the commit to a branch and opens a pull request.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;
    const contents = await apiJson<{ type: string; path: string; sha: string }>(
      c,
      `/repos/${key}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    );
    if (!contents || contents.type !== "file") {
      return fail(c, 404, "That file is not there.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const blob = `/${key}/blob/${refPath(ref)}/${pathHref(path)}`;
    return c.render(
      <ConfirmPage
        title={`Delete ${path}`}
        description={
          propose
            ? `This proposes a commit that removes the file from ${ref}.`
            : `This removes the file from ${ref} in one commit.`
        }
        consequence={
          propose ? (
            <>
              <code>{path}</code> is removed on a new branch, and a pull request against {ref} opens
              with that change. {ref} keeps the file until the pull request merges.
            </>
          ) : (
            <>
              <code>{path}</code> is removed from {ref}. Anyone using this branch loses the file at
              its tip.
            </>
          )
        }
        stays={<p>Every earlier commit still holds the file; nothing is rewritten.</p>}
        action={`/${key}/delete/${refPath(ref)}/${pathHref(path)}`}
        submit={propose ? "Propose deletion" : "Delete file"}
        cancelHref={blob}
        cancelLabel="Keep the file"
        fields={[
          ["confirm", "1"],
          ["sha", contents.sha],
          ["message", `Delete ${path}`],
          ["propose", propose ? "1" : "0"],
        ]}
        note={`${contents.sha.slice(0, 7)} on ${ref}${propose ? " · protected branch" : ""}`}
      />,
      { title: `Delete ${path}`, viewer: { login } },
    );
  };

  const deleteFile = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, "delete");
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return fail(c, 422, "Confirm the deletion first. Nothing was deleted.", {
        title: "Delete file",
        viewer: { login },
      });
    }

    const propose = String(form.propose ?? "") === "1";
    let branch = ref;
    let refused = "";
    if (propose) {
      const proposed = await proposeBranch(c, {
        key,
        ref,
        login,
        prefix: "delete",
      });
      if (proposed.branch) branch = proposed.branch;
      else refused = proposed.message ?? "The new branch could not be created.";
    }

    const answer = refused
      ? { ok: false as const, status: 422, message: refused }
      : await apiAnswer<unknown>(c, `/repos/${key}/contents/${pathHref(path)}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: String(form.message ?? `Delete ${path}`),
            sha: String(form.sha ?? ""),
            branch,
          }),
        });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The file could not be deleted.", {
        title: "Delete file",
        viewer: { login },
      });
    }
    if (propose) {
      return c.redirect(`/${key}/compare/${refPath(ref)}...${refPath(branch)}`, 303);
    }
    const parent = path.split("/").slice(0, -1).join("/");
    return c.redirect(treeHref(key, ref, parent), 303);
  };

  web.get("/:owner/:repo/delete/:ref/*", showDeleteFile);
  web.post("/:owner/:repo/delete/:ref/*", deleteFile);

  /**
   * Enroute's `CreateCommit` accepts 32 MiB per request, so the console states the same
   * number the API enforces. The zone says it before a file is chosen; the check below
   * makes it true.
   */
  const UPLOAD_LIMIT = 32 * 1024 * 1024;

  /** Uploading files: one form, one commit, all files in it. */
  const showUpload = async (c: WebContext, input: { error?: string; status?: number } = {}) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: dir } = await fileActionTarget(c, key, "upload");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // The same rule as the editor and the delete page: a protected branch receives the
    // work as a proposal rather than a refusal, and the form says so before it is filled.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;
    if (input.error) c.status((input.status ?? 422) as never);
    return c.render(
      <FormPage
        title="Upload files"
        description={
          propose
            ? `They are proposed on a new branch and offered as a pull request against ${ref}.`
            : `They are committed to ${ref} in one commit.`
        }
        actions={
          <a class="btn" href={treeHref(key, ref, dir)}>
            Cancel
          </a>
        }
      >
        {input.error ? (
          <p class="notice notice--fail" role="alert">
            {input.error}
          </p>
        ) : null}
        <form method="post" action={selfUrl(c)} enctype="multipart/form-data" class="form">
          <div class="field">
            <span class="field__label" id="upload-files-label">
              Files
            </span>
            {/* The zone is a label for the input, not a second control: with the script
                absent it still opens the picker, and the form still submits `input.files`. */}
            <div class="upload" data-upload data-upload-limit={UPLOAD_LIMIT}>
              <input
                class="upload__input visually-hidden"
                id="upload-files"
                type="file"
                name="files"
                multiple
                required
                data-upload-input
                aria-labelledby="upload-files-label"
                aria-describedby="upload-files-hint"
              />
              <label class="upload__zone" for="upload-files" data-upload-zone>
                <Icon name="upload" size={24} />
                <span class="upload__lead">
                  Drop files here, or <span class="upload__browse">choose files</span>
                </span>
                <span class="upload__hint" id="upload-files-hint">
                  One commit for the whole selection, up to 32 MiB. A file with an existing name is
                  replaced.
                </span>
              </label>
              {/* Empty on the server: without script there is no count to state, and a
                  count left saying "none" after a native picker choice would be a lie.
                  The script fills this on load and after every change. */}
              <p class="upload__status" data-upload-status aria-live="polite"></p>
              <ul class="upload__list" data-upload-list hidden></ul>
              <p class="notice notice--fail" data-upload-alert role="alert" hidden>
                <Icon name="x" size={20} />
                <span data-upload-alert-text></span>
              </p>
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="upload-message">
              Commit message
            </label>
            <input
              class="input"
              id="upload-message"
              name="message"
              value={`Add files to ${dir || "the repository"}`}
              required
            />
          </div>
          <div class="form__actions">
            <input type="hidden" name="propose" value={propose ? "1" : "0"} />
            <button class="btn btn--primary" type="submit" data-upload-submit>
              {propose ? "Propose files" : "Commit files"}
            </button>
          </div>
        </form>
      </FormPage>,
      { title: "Upload files", viewer: { login } },
    );
  };

  const uploadFiles = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: dir } = await fileActionTarget(c, key, "upload");

    const form = await c.req.parseBody({ all: true });
    const raw = form.files;
    const chosen = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter(
      (value): value is File => value instanceof File && value.size > 0,
    );
    const message = String(form.message ?? "").trim();
    if (chosen.length === 0) {
      return showUpload(c, { error: "Choose at least one file." });
    }
    if (!message) {
      return showUpload(c, { error: "A commit message is required." });
    }

    let total = 0;
    const files: Array<{ path: string; content: string }> = [];
    for (const file of chosen) {
      total += file.size;
      if (total > UPLOAD_LIMIT) {
        return showUpload(c, {
          error: "The selection is larger than the 32 MiB commit limit.",
          status: 413,
        });
      }
      const name = file.name.split("/").pop() ?? file.name;
      files.push({
        path: dir ? `${dir}/${name}` : name,
        content: new Uint8Array(await file.arrayBuffer()).toBase64(),
      });
    }

    let branch = ref;
    if (String(form.propose ?? "") === "1") {
      const proposed = await proposeBranch(c, {
        key,
        ref,
        login,
        prefix: "upload",
      });
      if (!proposed.branch) {
        return showUpload(c, {
          error: proposed.message ?? "The new branch could not be created.",
        });
      }
      branch = proposed.branch;
    }

    const answer = await apiAnswer<unknown>(c, `/repos/${key}/contents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, branch, files }),
    });
    if (answer.ok) {
      if (branch !== ref) {
        return c.redirect(`/${key}/compare/${refPath(ref)}...${refPath(branch)}`, 303);
      }
      return c.redirect(treeHref(key, ref, dir), 303);
    }
    return showUpload(c, {
      error: answer.message ?? "The commit was refused.",
      status: answer.status,
    });
  };

  web.get("/:owner/:repo/upload/:ref", (c) => showUpload(c));
  web.get("/:owner/:repo/upload/:ref/*", (c) => showUpload(c));
  web.post("/:owner/:repo/upload/:ref", uploadFiles);
  web.post("/:owner/:repo/upload/:ref/*", uploadFiles);

  web.get("/:owner/:repo/blame/:ref/*", async (c) => {
    const login = await viewer(c);
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const key = `${owner}/${name}`;
    const { ref, path } = await refAndPath(c, key, "blame");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const blame = await apiJson<{
      lines: Array<{
        line_number: number;
        content: string;
        commit_sha: string;
        commit: { author: { name: string; date: string } };
      }>;
    }>(c, `/repos/${key}/blame/${ref}/${path}`);
    if (!repo || !blame) return c.notFound();
    const { levels, treeFailure, partialTree } = await readTreePath(c, key, ref, path);
    const branchRead = await apiJson<RefJson[]>(c, `/repos/${key}/branches?per_page=100`);
    return c.render(
      <BlameConsolePage
        repo={repo}
        ref={ref}
        path={path}
        lines={blame.lines}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        branches={(branchRead ?? []).map((branch) => branch.name)}
      />,
      { title: `Blame ${path}`, viewer: login ? { login } : null, console: true },
    );
  });

  web.get("/:owner/:repo/raw/:ref/*", async (c) => {
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const { ref, path } = await refAndPath(c, `${owner}/${name}`, "raw");

    const response = await apiCall(
      c,
      `/repos/${owner}/${name}/contents/${path}?ref=${encodeURIComponent(ref)}`,
      { headers: { accept: "application/vnd.github.raw" } },
    );

    if (!response.ok) return c.text("Not Found\n", 404);
    return new Response(response.body, {
      status: 200,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      },
    });
  });

  web.post("/:owner/:repo/settings/hooks", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const url = String(form.url ?? "").trim();
    if (!url) return c.text("A payload URL is required\n", 422);
    const events = String(form.events ?? "push")
      .split(",")
      .map((event) => event.trim())
      .filter(Boolean);
    const secret = String(form.secret ?? "");

    const response = await apiCall(c, `/repos/${key}/hooks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "web",
        active: form.active === "1",
        events,
        config: {
          url,
          content_type: "json",
          ...(secret ? { secret } : {}),
        },
      }),
    });
    if (!response.ok) return c.text("Could not add the webhook\n", response.status as never);
    return c.redirect(`/${key}/settings/webhooks`, 303);
  });

  web.get("/:owner/:repo/settings/hooks/:id/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = c.req.param("id") ?? "";
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const hooks = await apiJson<Array<{ id: number; config: { url: string } }>>(
      c,
      `/repos/${key}/hooks`,
    );
    const hook = hooks?.find((entry) => String(entry.id) === id);
    if (!repo || !hook) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Delete webhook"
        description={`${key} · webhooks`}
        meta={hook.config.url}
        consequence="The repository stops sending deliveries to this address. Requests already delivered cannot be recalled."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              The delivery log already recorded.
            </li>
            <li>
              <Icon name="check" size={18} />
              The repository, its branches and every collaborator.
            </li>
          </ul>
        }
        action={`/${key}/settings/hooks/${id}/delete`}
        fields={[["confirm", "1"]]}
        submit="Delete webhook"
        cancelHref={`/${key}/settings/webhooks`}
        cancelLabel="Keep webhook"
        note="Nothing is deleted until you click."
      />,
      { title: "Delete webhook", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/settings/hooks/:id/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was deleted.\n", 422);
    }
    await apiCall(c, `/repos/${key}/hooks/${c.req.param("id")}`, { method: "DELETE" });
    return c.redirect(`/${key}/settings/webhooks`, 303);
  });

  web.post("/:owner/:repo/settings/hooks/:id/ping", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = c.req.param("id");
    const response = await apiCall(c, `/repos/${key}/hooks/${id}/pings`, { method: "POST" });
    if (!response.ok) return c.text("The ping could not be sent\n", response.status as never);
    return c.redirect(`/${key}/settings/hooks/${id}`, 303);
  });

  web.get("/:owner/:repo/settings/hooks/:id", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = c.req.param("id");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const hook = await apiJson<WebhookSummary>(c, `/repos/${key}/hooks/${id}`);
    if (!repo || !hook) return c.notFound();
    const deliveries =
      (await apiJson<WebhookDeliverySummary[]>(
        c,
        `/repos/${key}/hooks/${id}/deliveries?per_page=50`,
      )) ?? [];

    return c.render(<HookDeliveriesPage repo={repo} hook={hook} deliveries={deliveries} />, {
      title: "Webhook deliveries",
      viewer: login ? { login } : null,
    });
  });

  web.post("/:owner/:repo/settings/hooks/:id/deliveries/:delivery/redeliver", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = c.req.param("id");
    const response = await apiCall(
      c,
      `/repos/${key}/hooks/${id}/deliveries/${c.req.param("delivery")}/attempts`,
      { method: "POST" },
    );
    if (!response.ok)
      return c.text("The delivery could not be retried\n", response.status as never);
    return c.redirect(`/${key}/settings/hooks/${id}`, 303);
  });

  // A history is addressed by a ref and nothing else, so the whole remainder is the ref:
  // `commits/edit/octocat-1` names the branch, not the branch `edit` and a path.
  const showCommits = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref } = await refAndPath(c, key, "commits");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // `undefined` is the API saying the ref does not exist, which is not an empty
    // history: an empty list would be a 200 that claims a branch nobody has.
    const commits = await apiJson<
      Array<{
        sha: string;
        commit: {
          message: string;
          author: { name: string; date: string };
          verification?: { verified: boolean; reason: string; signature: string | null };
        };
      }>
    >(c, `/repos/${key}/commits?sha=${encodeURIComponent(ref)}&per_page=50`);
    if (!commits) {
      return fail(c, 404, "No such branch, tag or commit.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    return c.render(
      <CommitsConsolePage
        repo={repo}
        ref={ref}
        commits={commits.map((commit) => ({
          sha: commit.sha,
          message: commit.commit.message,
          author: commit.commit.author.name,
          date: commit.commit.author.date,
          // Only a commit that carries a signature gets a badge: "unsigned" is the
          // default and not a finding, and a check that could not run says nothing.
          ...(commit.commit.verification?.signature
            ? { signature: { verified: commit.commit.verification.verified, login: null } }
            : {}),
        }))}
      />,
      {
        title: `Commits on ${ref}`,
        viewer: login ? { login } : null,
        console: true,
      },
    );
  };

  web.get("/:owner/:repo/commits/:ref", showCommits);
  web.get("/:owner/:repo/commits/*", showCommits);

  web.get("/:owner/:repo/commit/:sha", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const sha = c.req.param("sha");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const commit = await apiJson<{
      sha: string;
      commit: {
        message: string;
        author: { name: string; email: string; date: string };
        verification?: { verified: boolean; reason: string; signature: string | null };
      };
      files?: Array<{ filename: string; status: string; additions: number; deletions: number }>;
    }>(c, `/repos/${key}/commits/${sha}`);

    if (!repo || !commit) {
      return fail(c, 404, "Commit not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const diffResponse = await apiCall(c, `/repos/${key}/commits/${sha}.diff`);
    const diff = diffResponse.ok ? await diffResponse.text() : "";
    return c.render(
      <CommitConsolePage
        repo={repo}
        sha={commit.sha}
        message={commit.commit.message}
        author={commit.commit.author.name}
        date={commit.commit.author.date}
        files={commit.files ?? []}
        diff={diff}
        {...(commit.commit.verification?.signature
          ? { signature: { verified: commit.commit.verification.verified, login: null } }
          : {})}
      />,
      {
        title: commit.sha.slice(0, 7),
        viewer: login ? { login } : null,
        console: true,
      },
    );
  });

  web.get("/:owner/:repo/branches", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const branches = (await apiJson<RefJson[]>(c, `/repos/${key}/branches`)) ?? [];
    // 0050: a proposal is an ordinary branch, so the list has to say which refs belong to
    // a contributor's proposal rather than letting them read as team branches.
    const proposals = (await apiJson<ProposalsJson>(c, `/repos/${key}/proposals`))?.proposals ?? [];

    if (!repo) return c.notFound();
    return c.render(
      <RefsPage
        repo={repo}
        kind="branch"
        canWrite={repo.permissions?.push === true}
        refs={branches.map((branch) => {
          const proposal = proposals.find((candidate) => candidate.branch === branch.name);
          return {
            name: branch.name,
            sha: branch.commit.sha,
            isDefault: branch.name === repo.default_branch,
            protected: branch.protected === true,
            ...(branch.name.startsWith("pr/")
              ? {
                  proposal: {
                    number: proposal?.number ?? 0,
                    owner: proposal?.owner ?? branch.name.split("/")[1] ?? "unknown",
                    draft: proposal?.draft ?? true,
                  },
                }
              : {}),
          };
        })}
      />,
      { title: "Branches", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/tags", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const tags = (await apiJson<RefJson[]>(c, `/repos/${key}/tags`)) ?? [];

    if (!repo) return c.notFound();
    return c.render(
      <RefsPage
        repo={repo}
        kind="tag"
        canWrite={repo.permissions?.push === true}
        refs={tags.map((tag) => ({
          name: tag.name,
          sha: tag.commit.sha,
        }))}
      />,
      { title: "Tags", viewer: login ? { login } : null },
    );
  });

  // ── creating, comparing and deleting refs ───────────────────────────────
  //
  // A branch or tag name is a path (`feature/widgets`), so the routes that name one take
  // a wildcard and decode it segment by segment. Every write goes to `/api/v3` (D19):
  // the compare view reads `/compare`, the forms post to `/git/refs`, and a refusal is
  // the API's status and sentence rather than a guess made here.

  /** The ref named by the rest of the path after `…/branches/` or `…/tags/`. */
  function refSuffix(c: WebContext, area: "branches" | "tags"): string {
    const marker = `/${c.req.param("owner")}/${c.req.param("repo")}/${area}/`;
    const index = c.req.path.indexOf(marker);
    if (index === -1) return "";
    return c.req.path
      .slice(index + marker.length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
  }

  /** Everything a new ref may start from: the branches and tags the API lists. */
  async function refSources(c: WebContext, key: string) {
    const [branches, tags] = await Promise.all([
      apiJson<RefJson[]>(c, `/repos/${key}/branches`),
      apiJson<RefJson[]>(c, `/repos/${key}/tags`),
    ]);
    return {
      branches: branches ?? [],
      tags: tags ?? [],
      sources: [
        ...(branches ?? []).map((branch) => ({
          name: branch.name,
          sha: branch.commit.sha,
          group: "branch" as const,
        })),
        ...(tags ?? []).map((tag) => ({
          name: tag.name,
          sha: tag.commit.sha,
          group: "tag" as const,
        })),
      ],
    };
  }

  /**
   * Why a name is not a refname, in words a person can act on.
   *
   * `isValidRefName` is the API's authority and the last word below; this only names the
   * rule that was broken first, because the API's own "That ref name is not valid." is
   * the whole answer to a question the reader did not know they were asking.
   */
  function refNameProblem(kind: "branch" | "tag", name: string): string | undefined {
    const noun = kind === "branch" ? "branch" : "tag";
    if (name === "") return `A ${noun} name is required.`;
    if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) {
      return `A ${noun} name may not contain spaces, control characters, or any of ~ ^ : ? * [ \\ .`;
    }
    if (name.includes("..")) return `A ${noun} name may not contain "..".`;
    if (name.includes("@{")) return `A ${noun} name may not contain "@{".`;
    if (name.includes("//")) return `A ${noun} name may not contain "//".`;
    if (name.startsWith("/")) return `A ${noun} name may not start with "/".`;
    if (name.endsWith("/")) return `A ${noun} name may not end with "/".`;
    if (name.endsWith(".")) return `A ${noun} name may not end with ".".`;
    if (name.split("/").some((segment) => segment.endsWith(".lock"))) {
      return `No part of a ${noun} name may end with ".lock".`;
    }
    if (name.split("/").some((segment) => segment.startsWith("."))) {
      return `No part of a ${noun} name may start with ".".`;
    }
    const refname = `refs/${kind === "branch" ? "heads" : "tags"}/${name}`;
    if (!isValidRefName(refname)) return `That is not a valid ${noun} name.`;
    return undefined;
  }

  const showNewRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }
    const { sources } = await refSources(c, key);
    const source = c.req.query("source");
    return c.render(
      <NewRefPage repo={repo} kind={kind} sources={sources} {...(source ? { source } : {})} />,
      { title: `New ${kind}`, viewer: { login } },
    );
  };

  const createRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const form = await c.req.parseBody();
    const name = String(form.name ?? "").trim();
    const source = String(form.source ?? "").trim();
    const { sources } = await refSources(c, key);

    const refuse = (error: string) => {
      // 422, not 500 and not a stack trace: the name was wrong, and the form says how.
      c.status(422);
      return c.render(
        <NewRefPage
          repo={repo}
          kind={kind}
          sources={sources}
          name={name}
          source={source}
          error={error}
        />,
        { title: `New ${kind}`, viewer: { login } },
      );
    };

    const problem = refNameProblem(kind, name);
    if (problem) return refuse(problem);

    const from = sources.find((candidate) => candidate.name === source);
    if (!from) {
      return refuse(`There is no branch or tag called "${source}" in this repository.`);
    }

    const refname = `refs/${kind === "branch" ? "heads" : "tags"}/${name}`;
    const response = await apiCall(c, `/repos/${key}/git/refs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: refname, sha: from.sha }),
    });
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, answer.message ?? `Could not create the ${kind}.`, {
        title: `New ${kind}`,
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/${area}`, 303);
  };

  const showDeleteRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const suffix = refSuffix(c, area);
    const name = suffix.endsWith("/delete") ? suffix.slice(0, -"/delete".length) : "";
    if (name === "") return c.notFound();

    const refs = await refSources(c, key);
    const row = (kind === "branch" ? refs.branches : refs.tags).find(
      (candidate) => candidate.name === name,
    );
    if (!row) {
      return fail(c, 404, `There is no ${kind} called "${name}".`, {
        title: "Not found",
        viewer: { login },
      });
    }

    return c.render(
      <DeleteRefPage
        repo={repo}
        kind={kind}
        ref={{
          name: row.name,
          sha: row.commit.sha,
          isDefault: kind === "branch" && row.name === repo.default_branch,
          protected: row.protected === true,
        }}
      />,
      { title: `Delete ${kind}`, viewer: { login } },
    );
  };

  const deleteRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";

    const suffix = refSuffix(c, area);
    const name = suffix.endsWith("/delete") ? suffix.slice(0, -"/delete".length) : "";
    if (name === "") return c.notFound();

    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      // A delete that arrived without the confirmation is a mistake, not an outage:
      // nothing was attempted, and the status says the request was incomplete.
      return fail(c, 422, "Confirm the deletion first. Nothing was deleted.", {
        title: `Delete ${kind}`,
        viewer: { login },
      });
    }

    // `/git/refs/heads/x`: the API takes the name without the leading `refs/`, exactly as
    // GitHub spells the endpoint, and rebuilds it for Enroute.
    const response = await apiCall(
      c,
      `/repos/${key}/git/refs/${kind === "branch" ? "heads" : "tags"}/${refPath(name)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, answer.message ?? `Could not delete the ${kind}.`, {
        title: `Delete ${kind}`,
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/${area}`, 303);
  };

  for (const kind of ["branch", "tag"] as const) {
    const area = kind === "branch" ? "branches" : "tags";
    web.get(`/:owner/:repo/${area}/new`, showNewRef(kind));
    web.post(`/:owner/:repo/${area}/new`, createRef(kind));
    web.get(`/:owner/:repo/${area}/*`, showDeleteRef(kind));
    web.post(`/:owner/:repo/${area}/*`, deleteRef(kind));
  }

  /**
   * GitHub's bare `/compare` is a ref picker, not a 404. The base defaults to the default
   * branch; the picker posts back here and a chosen head redirects to the `base...head`
   * view, so one URL shape is the one to bookmark.
   */
  web.get("/:owner/:repo/compare", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const base = c.req.query("base")?.trim() || repo.default_branch || "main";
    const head = c.req.query("head")?.trim() ?? "";
    if (head) {
      return c.redirect(`/${key}/compare/${refPath(base)}...${refPath(head)}`, 303);
    }

    const branches = (await apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`)) ?? [];
    return c.render(
      <ComparePage
        repo={repo}
        base={base}
        head=""
        status="pick"
        ahead={0}
        commits={[]}
        files={[]}
        canWrite={repo.permissions?.push === true}
        branches={branches}
      />,
      { title: `Compare ${base}`, viewer: login ? { login } : null },
    );
  });

  /**
   * `base...head`, read through `/repos/:key/compare` — the same resource `gh` uses, so
   * the browser and the CLI cannot disagree about what differs between two refs.
   */
  web.get("/:owner/:repo/compare/*", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const marker = `/${c.req.param("owner")}/${c.req.param("repo")}/compare/`;
    const index = c.req.path.indexOf(marker);
    const spec = (
      index === -1
        ? ""
        : c.req.path
            .slice(index + marker.length)
            .split("/")
            .map((part) => decodeURIComponent(part))
            .join("/")
    ).replace(/\.(diff|patch)$/, "");
    const [base, head] = spec.split("...");
    if (!base || !head) {
      return fail(c, 404, "A comparison needs two refs: base...head.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const comparison = await apiJson<{
      status: string;
      ahead_by: number;
      total_commits: number;
      commits: Array<{
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
      }>;
      files: Array<{ filename: string; status: string }>;
    }>(c, `/repos/${key}/compare/${spec}`);
    if (!comparison) {
      return fail(c, 404, "Could not compare those refs.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The patch, read from the endpoint `gh` already uses (`.diff`), so the compare page
    // and the commit page cannot disagree about how a change is drawn. A failed read is
    // an empty patch the page names rather than a page that quietly loses the diff.
    const diffResponse = await apiCall(c, `/repos/${key}/compare/${spec}.diff`);
    const diff = diffResponse.ok ? await diffResponse.text() : "";

    return c.render(
      <ComparePage
        repo={repo}
        base={base}
        head={head}
        status={comparison.status}
        ahead={comparison.ahead_by ?? comparison.total_commits ?? 0}
        commits={comparison.commits ?? []}
        files={comparison.files ?? []}
        diff={diff}
        canWrite={repo.permissions?.push === true}
      />,
      {
        title: `${base}...${head}`,
        viewer: login ? { login } : null,
      },
    );
  });

  web.notFound(async (c) => {
    const login = await viewer(c);
    return fail(c, 404, "Not found.", {
      title: "Not found",
      viewer: login ? { login } : null,
    });
  });

  web.onError(async (error, c) => {
    const login = await viewer(c);
    if (error instanceof UpstreamAnswer) {
      // A 5xx is an outage, not a bug in this route: the API was asked and could not
      // answer. It is still the operator's business, so it is still logged.
      log.error("the API could not answer", { status: error.status, error });
      return fail(c, error.status, error.message, {
        title: "Unavailable",
        viewer: login ? { login } : null,
      });
    }
    log.error("unhandled web error", { error });
    return renderError(
      c,
      500,
      "Something went wrong on this page. Nothing was changed by this request; try " +
        "again, and tell an operator if it keeps happening.",
      { title: "Server error", viewer: login ? { login } : null },
    );
  });

  return web;
}
