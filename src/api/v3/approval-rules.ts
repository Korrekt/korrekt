/**
 * Approval rules as settings (0032), and the requirements of one pull request.
 *
 * These are Korrekt extensions, not GitHub endpoints: a repository has one rule
 * set, edited here, and every protected branch inherits it (0033). Validation
 * happens on write, so an unknown team, a count below one, a pattern that can
 * never match or an exclusive rule that would leave a path uncovered is refused
 * with a sentence rather than discovered at merge time.
 *
 * `accept` is not used; the routes answer JSON in the same shape they accept.
 */

import type { Hono } from "hono";

import {
  approvalStoreFor,
  evaluateApprovalRules,
  isEligibleFor,
  loadTeamLookup,
  normalizePath,
  pullChangedPaths,
  validateApprovalRuleSet,
  FLOOR_CAPACITY,
  type ApprovalRuleDraft,
  type ApprovalRuleMode,
  type ApprovalRuleStore,
  type ApprovalRuleApprover,
} from "../../policy/approval-rules";
import { evaluateApprovals, type ApprovalRequirement } from "../../policy/approvals";
import type { ProtectionRecord, PullRecord, RepoStore } from "../../store/types";
import {
  apiError,
  apiUrl,
  auditRequest,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/** The deployment may attach the store explicitly; otherwise it is derived (see the policy module). */
export interface ApprovalRuleDeps extends ApiDeps {
  approvalRules?: ApprovalRuleStore;
}

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, any>)
      : undefined;
  } catch {
    return undefined;
  }
}

function pullNumber(c: ApiContext): number | undefined {
  const value = Number(c.req.param("number"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

async function findPull(
  repo: RepoStore,
  number: number,
): Promise<PullRecord | undefined> {
  return await repo.pulls.get(String(number));
}

async function protectionFor(
  repo: RepoStore,
  refname: string,
): Promise<ProtectionRecord | undefined> {
  return (await repo.protections.list()).find((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

function ruleJson(rule: {
  id: string;
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional: boolean;
  label?: string;
  approvers: ApprovalRuleApprover[];
}) {
  return {
    id: rule.id,
    pattern: rule.pattern,
    mode: rule.mode,
    count: rule.count,
    optional: rule.optional,
    ...(rule.label ? { label: rule.label } : {}),
    approvers: rule.approvers.map((approver) => ({
      kind: approver.kind,
      subject: approver.subject,
    })),
    capacity: `rule:${rule.id}`,
  };
}

/** Accepts `{kind, subject}` and the shorter `user:login` / `team:group/slug`. */
function parseApprovers(value: unknown): ApprovalRuleApprover[] {
  if (!Array.isArray(value)) return [];
  const approvers: ApprovalRuleApprover[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const match = /^(user|team):(.+)$/.exec(entry.trim());
      if (match?.[1] === "user" || match?.[1] === "team") {
        approvers.push({ kind: match[1], subject: (match[2] ?? "").trim() });
      }
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as { kind?: unknown; subject?: unknown };
    if (candidate.kind !== "user" && candidate.kind !== "team") continue;
    if (typeof candidate.subject !== "string") continue;
    approvers.push({ kind: candidate.kind, subject: candidate.subject.trim() });
  }
  return approvers;
}

function parseRules(value: unknown): ApprovalRuleDraft[] {
  if (!Array.isArray(value)) return [];
  const drafts: ApprovalRuleDraft[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as Record<string, any>;
    const mode = candidate.mode;
    if (mode !== "path" && mode !== "fallback" && mode !== "exclusive" && mode !== "floor") {
      continue;
    }
    drafts.push({
      ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
      pattern: typeof candidate.pattern === "string" ? candidate.pattern : "",
      mode,
      count: Number(candidate.count),
      ...(typeof candidate.optional === "boolean" ? { optional: candidate.optional } : {}),
      ...(typeof candidate.label === "string" ? { label: candidate.label } : {}),
      approvers: parseApprovers(candidate.approvers),
    });
  }
  return drafts;
}

function floorFrom(body: Record<string, any>): number {
  const value = body.floor ?? body.required_approving_review_count ?? 0;
  return Number(value);
}

export function registerApprovalRuleRoutes(
  api: Hono<ApiEnv>,
  deps: ApprovalRuleDeps,
): void {
  const storeOf = (): ApprovalRuleStore | undefined => approvalStoreFor(deps);
  const missing = (c: ApiContext) =>
    apiError(c, 500, "Approval rules are not available in this deployment.");

  api.get("/repos/:owner/:repo/approval-rules", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const store = storeOf();
    if (!store) return sendJson(c, { floor: 0, rules: [] });

    const rules = await store.loadRules(loaded.key);
    const floor = rules.find((rule) => rule.mode === "floor")?.count ?? 0;
    return sendJson(c, {
      floor,
      required_approving_review_count: floor,
      require_code_owner_reviews: rules.some(
        (rule) => rule.mode === "path" || rule.mode === "exclusive",
      ),
      rules: rules.filter((rule) => rule.mode !== "floor").map(ruleJson),
      url: apiUrl(deps, `/repos/${loaded.key}/approval-rules`),
    });
  });

  api.put("/repos/:owner/:repo/approval-rules", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const store = storeOf();
    if (!store) return missing(c);

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const floor = floorFrom(body);
    const drafts = parseRules(body.rules);

    const refusals = await validateApprovalRuleSet(
      { floor, rules: drafts },
      {
        userExists: (login) => deps.store.users.has(login),
        teamExists: (id) => deps.store.teams.has(id),
        teamMembers: async (id) => (await deps.store.teams.get(id))?.members,
      },
    );
    if (refusals.length > 0) return unprocessable(c, refusals.join(" "));

    const rules = await store.replaceRules(loaded.key, { floor, rules: drafts });
    await auditRequest(c, deps, {
      action: "approval_rules.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}:approval-rules`,
      detail: {
        floor,
        rules: rules.filter((rule) => rule.mode !== "floor").length,
        exclusive: rules.filter((rule) => rule.mode === "exclusive").length,
      },
    });
    return sendJson(c, {
      floor,
      required_approving_review_count: floor,
      require_code_owner_reviews: rules.some(
        (rule) => rule.mode === "path" || rule.mode === "exclusive",
      ),
      rules: rules.filter((rule) => rule.mode !== "floor").map(ruleJson),
      url: apiUrl(deps, `/repos/${loaded.key}/approval-rules`),
    });
  });

  api.delete("/repos/:owner/:repo/approval-rules", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const store = storeOf();
    if (!store) return missing(c);

    await store.deleteRules(loaded.key);
    await auditRequest(c, deps, {
      action: "approval_rules.delete",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}:approval-rules`,
    });
    return c.body(null, 204);
  });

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
    const store = storeOf();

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
      return sendJson(c, {
        configured: false,
        satisfied: legacy.satisfied,
        message: legacy.message,
        floor: rule?.requiredApprovals ?? 0,
        requirements: legacy.requirements.map(legacyRequirement),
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

    const evaluation = evaluateApprovalRules({
      rules,
      changedPaths: changed.paths,
      truncated: changed.truncated,
      satisfactions,
      headSha: pull.headSha,
      dismissStale: (await protectionFor(repo, `refs/heads/${pull.baseRef}`))?.dismissStale ?? true,
      team,
      viewer,
    });

    return sendJson(c, {
      configured: true,
      satisfied: evaluation.satisfied,
      message: evaluation.message,
      floor: evaluation.floor,
      head_sha: pull.headSha,
      changed_paths: changed.paths.map(normalizePath).sort(),
      requirements: evaluation.requirements.map((requirement) => ({
        ...requirement,
        capacity: requirement.key,
        viewer_can_approve_as:
          requirement.kind === "floor"
            ? true
            : isEligibleFor(requirement, viewer, team),
      })),
    });
  });
}

function legacyRequirement(requirement: ApprovalRequirement) {
  return {
    key: requirement.kind === "count" ? FLOOR_CAPACITY : `legacy:${requirement.label}`,
    kind: requirement.kind === "count" ? "floor" : "rule",
    mode: requirement.kind === "count" ? "floor" : "path",
    label: requirement.label,
    need: requirement.need,
    have: requirement.have,
    optional: false,
    blocking: true,
    satisfied: requirement.satisfied,
    approvers: [],
    satisfiedBy: [],
    viewerEligible: true,
  };
}
