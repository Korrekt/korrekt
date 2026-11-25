import { EnrouteError } from "../../../enroute/grpc/status";
import type { TokenClaims } from "../../../enroute/hooks/token";
import { runnerOnlyMessage, runnerProtocolPath, runnerScopeOf } from "../../../auth/runner";
import type { Actor, RepositoryMeta, Visibility } from "../../../store/types";
import { isVisibility } from "../../../store/types";
import { log } from "../../../lib/logger";
import type { EnrouteRepository } from "../../../enroute/api/repository";

import { accessOf, actorFromClaims, branchName, canRead, canWrite } from "./access";
import { type ApiContext, type ApiDeps } from "./deps";
import { forbidden, notFound, unauthorized, upstreamUnavailable } from "./http";

/**
 * The visibility a create or edit asked for. `visibility` is 0073's field; `private` is
 * what a client written before it sends, and it still means what it meant: false is
 * public, true is "the owning group may read it".
 */
export function visibilityFromBody(
  body: Record<string, unknown>,
  fallback: Visibility,
): Visibility {
  if (isVisibility(body.visibility)) return body.visibility;
  if (typeof body.private === "boolean") return body.private ? "organisation" : "public";
  return fallback;
}

export function newRepositoryMeta(input: {
  key: string;
  defaultBranch: string;
  actor: Actor;
  now: number;
  description?: string;
  visibility?: Visibility;
  private?: boolean;
}): RepositoryMeta {
  const visibility = input.visibility ?? (input.private === false ? "public" : "organisation");
  return {
    id: input.key,
    key: input.key,
    description: input.description ?? "",
    homepage: "",
    topics: [],
    // The ladder is the record; `private` is answered from it so a reader written before
    // 0073 — or a rollback — still sees the same reach.
    visibility,
    private: visibility !== "public",
    archived: false,
    defaultBranch: branchName(input.defaultBranch),
    createdAt: input.now,
    updatedAt: input.now,
    createdBy: input.actor,
    version: 1,
  };
}

function synthesizedMeta(
  key: string,
  repo: EnrouteRepository,
  now: number,
  claims: TokenClaims,
  publicUrl: string,
): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    // A repository predating metadata is closed to the owning group until somebody says
    // otherwise. Defaulting to public would disclose it to every token.
    visibility: "organisation",
    private: true,
    archived: false,
    defaultBranch: branchName(repo.defaultBranch),
    createdAt: repo.lastPush ?? now,
    updatedAt: repo.lastPush ?? now,
    createdBy: actorFromClaims(claims, publicUrl),
    version: 1,
  };
}

/** The metadata a route should use, without writing a synthetic record. */
export async function metaFor(
  deps: ApiDeps,
  key: string,
  repo: EnrouteRepository,
  claims: TokenClaims,
): Promise<RepositoryMeta> {
  return (
    (await deps.store.repositories.get(key)) ??
    synthesizedMeta(key, repo, deps.now(), claims, deps.publicUrl)
  );
}

export interface LoadedRepo {
  key: string;
  owner: string;
  name: string;
  meta: RepositoryMeta;
  repo: EnrouteRepository;
  claims: TokenClaims;
}

export async function loadRepo(
  c: ApiContext,
  deps: ApiDeps,
  access: "read" | "write",
): Promise<LoadedRepo | Response> {
  const owner = c.req.param("owner") ?? "";
  const name = c.req.param("repo") ?? "";
  const key = `${owner}/${name}`;
  const claims = c.get("claims");
  const scope = runnerScopeOf(claims);

  if (scope.kind === "invalid") {
    // A claim we cannot read is not a person and not a scoped worker. Nothing widens.
    log.warn("request carried an unreadable runner claim", { key });
    return notFound(c, "Not Found");
  }

  if (scope.kind === "runner") {
    // D43: one repository, so every other key answers 404 — the same answer a repository
    // that does not exist gets, because a worker must not be able to map the forge by
    // watching 403s turn into 404s.
    if (scope.repo !== key) return notFound(c, "Not Found");

    // Its own repository, but a person's route: authenticated and not allowed, which is
    // what 403 says. Guessing at a 404 here would hide a repository the caller has just
    // named and can already read over Git. The allowed shapes are the runner protocol
    // (D41) and nothing else, and they are the same list `runnerRefusal` enforces, so a
    // route cannot widen the scope by forgetting to say what it is.
    if (!runnerProtocolPath(c.req.method, c.req.path, scope.repo)) {
      return forbidden(c, runnerOnlyMessage(scope.repo), "runner");
    }
  }

  let repo: EnrouteRepository;
  try {
    repo = await deps.enroute.getRepository(key);
  } catch (error) {
    if (error instanceof EnrouteError) {
      if (error.code === 5) {
        deps.registry.noteDeleted(key);
        return notFound(c, "Not Found");
      }
      // UNAVAILABLE/DEADLINE_EXCEEDED mean Enroute never answered. That is "I cannot
      // check", and answering it as 404 is how a forge outage becomes "repository not
      // found" on every page. 502 says the request was fine and the thing behind Korrekt
      // was not, which is the only claim this path can actually support.
      if (error.code === 14 || error.code === 4) {
        log.error("the Git backend could not be reached", { key, error });
        return upstreamUnavailable(c);
      }
    }
    throw error;
  }

  const meta = await metaFor(deps, key, repo, claims);

  // A runner credential is granted by its claim, not by a group roster it does not have
  // (D43). Reaching here means the claim names this repository and the route is the
  // runner protocol, so neither the read nor the write check applies — including the
  // lease, which needs a write on the *job*, not on the repository.
  if (scope.kind === "runner") return { key, owner, name, meta, repo, claims };

  if (!canRead(await accessOf(c), key, meta)) {
    // A private repository the caller may not read is indistinguishable from
    // one that does not exist, which is what GitHub does too.
    return notFound(c, "Not Found");
  }

  if (access === "write" && !canWrite(await accessOf(c), key)) {
    // The permission travels as data as well as prose so a client that renders the
    // refusal (the web tier does) can name it without parsing an English sentence.
    return forbidden(c, "You do not have write access to this repository.", "push");
  }

  return { key, owner, name, meta, repo, claims };
}

/**
 * The refusal a runner credential meets on any route that is not the runner protocol (D43).
 *
 * `loadRepo` covers every repository route, but not every route is about a repository:
 * `/user`, `/search`, `/notifications` and `/admin` never call it, and a worker must not
 * reach them either. This is the one check they all pass through, mounted once by the
 * router, so no route has to know a worker exists.
 */
/**
 * The `owner/name` a `/repos/{owner}/{repo}/…` path addresses, when it addresses one. Used
 * only to decide whether a refusal may admit the repository exists.
 */
function repositoryInPath(path: string): string | undefined {
  const bare = path.replace(/^\/api\/v3(?=\/|$)/, "");
  const match = /^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/.exec(bare);
  if (!match) return undefined;
  try {
    return `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}`;
  } catch {
    return undefined;
  }
}

export function runnerRefusal(c: ApiContext): Response | undefined {
  const scope = runnerScopeOf(c.get("claims"));
  if (scope.kind === "person") return undefined;
  if (scope.kind === "invalid") return unauthorized(c);
  if (runnerProtocolPath(c.req.method, c.req.path, scope.repo)) return undefined;
  // A repository route for another repository answers exactly what it answers to anyone
  // without access: not found. Saying "forbidden" would confirm the repository exists to a
  // credential that has no business knowing.
  const addressed = repositoryInPath(c.req.path);
  if (addressed && addressed !== scope.repo) return c.json({ message: "Not Found" }, 404);
  return forbidden(c, runnerOnlyMessage(scope.repo), "runner");
}
