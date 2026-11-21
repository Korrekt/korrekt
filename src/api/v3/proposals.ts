/**
 * Proposals over REST, as extensions rather than GitHub shapes (0049–0057).
 *
 * A proposal is an ordinary pull request: `gh pr list`, `gh pr view` and every other
 * command already see it, and none of those shapes change here. What they cannot say is
 * who owns the branch, how much of the quota is gone, and whether this repository accepts
 * outside contributions at all — the three facts a UI needs and `gh` does not. They are
 * additive fields on routes of their own, so an existing client cannot be confused by
 * them and a future GitHub field cannot collide with them.
 */

import type { Hono } from "hono";

import {
  PROPOSAL_QUOTA,
  acceptsContributions,
  isProposalRef,
  listProposals,
  openProposalCount,
  proposalOwner,
  proposalRef,
} from "../../policy/proposals";
import type { PullRecord } from "../../store/types";
import {
  accessOf,
  apiError,
  auditRequest,
  canWrite,
  forbidden,
  htmlUrl,
  iso,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import { log } from "../../lib/logger";

async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function proposalOf(pulls: PullRecord[], number: number): PullRecord | undefined {
  return pulls.find(
    (pull) => pull.number === number && isProposalRef(proposalRef(pull.headRef)),
  );
}

export function registerProposalRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * The proposals of one repository, with the quota of whoever is asking.
   *
   * Registered before the `/proposals/:number` route: Hono takes the first match, and
   * "settings" would otherwise be read as a pull request number.
   */
  api.get("/repos/:owner/:repo/proposals", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const pulls = await deps.store.repo(loaded.key).pulls.list();
    const login = loaded.claims.login;
    const used = login === "" ? 0 : openProposalCount(pulls, login);

    return sendJson(c, {
      // 0051/0052: the switch a UI toggles, and the flag the hook path reads.
      accept_outside_contributions: acceptsContributions(loaded.meta),
      // 0053: the cap is a constant, the use is a count, and a client that shows one
      // without the other shows a number nobody can act on.
      quota: {
        limit: PROPOSAL_QUOTA,
        used,
        remaining: Math.max(PROPOSAL_QUOTA - used, 0),
      },
      proposals: listProposals(pulls).map((proposal) => ({
        number: proposal.number,
        owner: proposal.owner,
        branch: proposal.branch,
        draft: proposal.draft,
        state: proposal.state,
        head_sha: proposal.headSha,
        created_at: iso(proposal.createdAt),
        last_push_at: proposal.lastPushAt !== undefined ? iso(proposal.lastPushAt) : null,
        pull_request_url: htmlUrl(deps, `/${loaded.key}/pull/${proposal.number}`),
      })),
    });
  });

  api.get("/repos/:owner/:repo/proposals/settings", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(c, {
      accept_outside_contributions: acceptsContributions(loaded.meta),
    });
  });

  /**
   * The per-repository switch (0051). Turning it off stops new proposal branches and
   * leaves the existing ones alone, which is why nothing here touches a ref.
   */
  api.put("/repos/:owner/:repo/proposals/settings", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const value = body.accept_outside_contributions;
    if (typeof value !== "boolean") {
      return unprocessable(c, "accept_outside_contributions must be true or false.");
    }

    const stored = await deps.store.repositories.has(loaded.key);
    const updated = {
      ...loaded.meta,
      acceptOutsideContributions: value,
      updatedAt: deps.now(),
      version: loaded.meta.version + 1,
    };
    await deps.store.repositories.put(updated, stored ? loaded.meta.version : 0);

    await auditRequest(c, deps, {
      action: "repo.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: { accept_outside_contributions: value },
    });

    return sendJson(c, { accept_outside_contributions: value });
  });

  /**
   * 0054: the author or a maintainer marks the draft ready, and a maintainer may put it
   * back. The ordinary `PATCH /pulls/:number` route demands write on the repository,
   * which a contributor's proposal deliberately does not have, so promotion needs a route
   * of its own rather than a widened rule on the GitHub one.
   */
  api.patch("/repos/:owner/:repo/proposals/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0) return apiError(c, 404, "Not Found");

    const repo = deps.store.repo(loaded.key);
    const current = proposalOf(await repo.pulls.list(), number);
    if (!current) return apiError(c, 404, "Not Found");

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    if (typeof body.draft !== "boolean") {
      return unprocessable(c, "draft must be true or false.");
    }

    const author = current.author.login;
    const mine = loaded.claims.login !== "" && author === loaded.claims.login;
    if (!mine && !canWrite(await accessOf(c), loaded.key)) {
      return forbidden(
        c,
        "Only the contributor who opened this proposal or a maintainer may change its draft state.",
        "push",
      );
    }

    const now = deps.now();
    const updated: PullRecord = {
      ...current,
      draft: body.draft,
      updatedAt: now,
      version: current.version + 1,
    };
    try {
      await repo.pulls.put(updated, current.version);
    } catch (error) {
      // A draft toggle racing a push loses to whoever wrote first; the caller may retry
      // and read the state that won.
      log.warn("could not change a proposal's draft state", { repo: loaded.key, number, error });
      return apiError(c, 409, "Conflict");
    }

    return sendJson(c, {
      number: updated.number,
      owner: proposalOwner(proposalRef(updated.headRef)) ?? updated.author.login,
      draft: updated.draft,
      state: updated.state,
    });
  });
}
