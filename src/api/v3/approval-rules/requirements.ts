import type { Hono } from "hono";

import {
  approvalStoreFor,
  evaluateApprovalRules,
  isEligibleFor,
  loadTeamLookup,
  normalizePath,
  pullChangedPaths,
  type RequirementState,
} from "../../../policy/approval-rules";
import { evaluateApprovals } from "../../../policy/approvals";
import { THREADS_REQUIREMENT } from "../../../policy/merge";
import { loadRepo, sendJson, type ApiEnv } from "../helpers";
import { pullThreads, threadRequirement } from "../pulls/rules";
import {
  findPull,
  legacyRequirement,
  protectionFor,
  pullNumber,
  type ApprovalRuleDeps,
} from "./shared";

export function registerPullRequirementRoutes(api: Hono<ApiEnv>, deps: ApprovalRuleDeps): void {
  /**
   * The requirements of one pull request: what the merge box renders, what the
   * "Approving as" selector offers, and what the merge gate computes. One
   * evaluator, three surfaces (0034).
   */
  api.get("/repos/:owner/:repo/pulls/:number/requirements", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const viewer = loaded.claims.login;
    const store = approvalStoreFor(deps);

    if (!store) {
      // Legacy branch protection still answers, in the same envelope, so a
      // client rendering the merge box does not need two shapes.
      const rule = await protectionFor(repo, `refs/heads/${pull.baseRef}`);
      const legacy = await evaluateApprovals({
        rule,
        pull,
        reviews: await repo.reviews.list(),
        team: (id) => deps.store.teams.get(id),
      });
      const requirements: Array<RequirementState | ReturnType<typeof legacyRequirement>> =
        legacy.requirements.map(legacyRequirement);
      const conversations = await pullThreads(repo, pull, rule);
      if (conversations) requirements.push(threadRequirement(conversations));
      return sendJson(c, {
        configured: false,
        satisfied: legacy.satisfied,
        message: legacy.message,
        floor: rule?.requiredApprovals ?? 0,
        requirements,
        changed_paths: [],
      });
    }

    const rules = await store.loadRules(loaded.key);
    const team = await loadTeamLookup(deps.store, rules);
    const changed = await pullChangedPaths(deps, loaded.key, pull).catch(() => ({
      paths: [] as string[],
      truncated: true,
    }));
    const satisfactions = await store.listSatisfactions(loaded.key, number);
    const rule = await protectionFor(repo, `refs/heads/${pull.baseRef}`);

    const evaluation = evaluateApprovalRules({
      rules,
      changedPaths: changed.paths,
      truncated: changed.truncated,
      satisfactions,
      headSha: pull.headSha,
      dismissStale: rule?.dismissStale ?? true,
      team,
      viewer,
    });

    // 0102: the conversation is a requirement of the merge, not of the reviews, so it is
    // listed beside them and never offered as a capacity a review can choose.
    const requirements = evaluation.requirements.map((requirement) => ({
      ...requirement,
      capacity: requirement.key,
      viewer_can_approve_as:
        requirement.kind === "floor" ? true : isEligibleFor(requirement, viewer, team),
    }));
    const conversations = await pullThreads(repo, pull, rule);
    if (conversations) {
      requirements.push({
        ...threadRequirement(conversations),
        capacity: THREADS_REQUIREMENT,
        viewer_can_approve_as: false,
      });
    }

    return sendJson(c, {
      configured: true,
      satisfied: evaluation.satisfied,
      message: evaluation.message,
      floor: evaluation.floor,
      head_sha: pull.headSha,
      changed_paths: changed.paths.map(normalizePath).sort(),
      requirements,
    });
  });
}
