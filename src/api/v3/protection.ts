import type { Hono } from "hono";

import { approvalStoreFor, type ApprovalRuleStore } from "../../policy/approval-rules";
import type { ProtectionRecord } from "../../store/types";
import {
  apiUrl,
  deleteWithAudit,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
  putWithAudit,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

function branchFromPath(c: ApiContext): string {
  const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}/branches/`;
  const index = c.req.path.indexOf(marker);
  if (index === -1) return "";
  return decodeURIComponent(c.req.path.slice(index + marker.length).replace(/\/protection$/, ""));
}

interface Projection {
  /** The repository floor, when approval rules are the model (0032, 0034). */
  floor?: number;
  /** True when any path or exclusive rule exists, so code-owner review is required. */
  hasPathRules?: boolean;
}

function ruleJson(
  deps: ApiDeps,
  key: string,
  branch: string,
  rule?: ProtectionRecord,
  projection?: Projection,
) {
  const base = apiUrl(deps, `/repos/${key}/branches/${branch}/protection`);

  return {
    url: base,
    required_status_checks: rule?.requiredStatusChecks?.length
      ? {
          url: `${base}/required_status_checks`,
          strict: true,
          contexts: rule.requiredStatusChecks,
          checks: rule.requiredStatusChecks.map((context) => ({ context, app_id: null })),
        }
      : null,
    enforce_admins: { enabled: false, url: `${base}/enforce_admins` },
    required_pull_request_reviews: rule
      ? {
          url: `${base}/required_pull_request_reviews`,
          dismiss_stale_reviews: rule.dismissStale,
          require_code_owner_reviews: projection?.hasPathRules ?? false,
          required_approving_review_count: projection?.floor ?? rule.requiredApprovals,
          require_last_push_approval: false,
          // Korrekt extension (D33): additive team rules, every one of them required.
          approval_rules: (rule.approvalRules ?? []).map((approval) => ({
            teams: approval.teams,
            min_approvals: approval.minApprovals,
          })),
        }
      : null,
    required_signatures: { enabled: false, url: `${base}/required_signatures` },
    restrictions: null,
    required_linear_history: { enabled: true },
    allow_force_pushes: { enabled: rule ? !rule.blockForce : false },
    allow_deletions: { enabled: rule ? !rule.blockDelete : false },
    block_creations: { enabled: false },
    // 0102: GitHub's name for "Require conversation resolution" answers the same fact as
    // the Korrekt spelling the settings form posts.
    required_conversation_resolution: { enabled: rule?.requireThreadResolution ?? false },
    lock_branch: { enabled: false },
    allow_fork_syncing: { enabled: false },
    // A Korrekt extension: whether an ordinary writer may push directly.
    allow_direct_push: rule ? rule.allowDirectPush : false,
  };
}

async function projectionFor(deps: ApiDeps, key: string): Promise<Projection | undefined> {
  const store: ApprovalRuleStore | undefined = approvalStoreFor(deps);
  if (!store) return undefined;
  const rules = await store.loadRules(key);
  return {
    floor: rules.find((rule) => rule.mode === "floor")?.count ?? 0,
    hasPathRules: rules.some((rule) => rule.mode === "path" || rule.mode === "exclusive"),
  };
}

function parseApprovalRules(
  value: unknown,
  existing: ProtectionRecord["approvalRules"],
): ProtectionRecord["approvalRules"] {
  if (!Array.isArray(value)) return existing;
  const rules: NonNullable<ProtectionRecord["approvalRules"]> = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as { teams?: unknown; min_approvals?: unknown };
    const teams = Array.isArray(candidate.teams)
      ? candidate.teams.filter(
          (team): team is string => typeof team === "string" && team.length > 0,
        )
      : [];
    const min = Number(candidate.min_approvals);
    if (teams.length === 0 || !Number.isInteger(min) || min < 1) continue;
    rules.push({ teams, minApprovals: Math.min(10, min) });
  }
  return rules;
}

/**
 * Required checks (D38), accepted in GitHub's shape (`required_status_checks.contexts`)
 * and in ours (`required_status_checks` as a list of names). An empty list clears them.
 */
function parseRequiredChecks(
  body: Record<string, any>,
  existing: string[] | undefined,
): string[] | undefined {
  const raw = body.required_status_checks;
  const names = Array.isArray(raw)
    ? raw
    : raw && Array.isArray(raw.contexts)
      ? raw.contexts
      : undefined;
  if (!names) return existing;
  const clean: string[] = [
    ...new Set<string>(
      (names as unknown[])
        .filter((value: unknown): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter((value) => value !== "" && value.length <= 100),
    ),
  ].sort();
  return clean.length > 0 ? clean : undefined;
}

function applyBody(
  existing: ProtectionRecord | undefined,
  body: Record<string, any>,
): ProtectionRecord {
  const reviews = body.required_pull_request_reviews;
  const force = body.allow_force_pushes;
  const deletions = body.allow_deletions;

  return {
    id: existing?.id ?? "",
    pattern: existing?.pattern ?? "",
    version: (existing?.version ?? 0) + 1,
    allowDirectPush:
      typeof body.allow_direct_push === "boolean"
        ? body.allow_direct_push
        : (existing?.allowDirectPush ?? false),
    blockForce:
      force && typeof force.enabled === "boolean" ? !force.enabled : (existing?.blockForce ?? true),
    blockDelete:
      deletions && typeof deletions.enabled === "boolean"
        ? !deletions.enabled
        : (existing?.blockDelete ?? true),
    requiredApprovals:
      reviews && Number.isInteger(reviews.required_approving_review_count)
        ? Math.max(0, reviews.required_approving_review_count)
        : (existing?.requiredApprovals ?? 0),
    approvalRules: parseApprovalRules(reviews?.approval_rules, existing?.approvalRules),
    requiredStatusChecks: parseRequiredChecks(body, existing?.requiredStatusChecks),
    // Absent means off (0102), so a rule written before this flag existed needs no
    // migration and a form that does not send it leaves the stored answer alone.
    requireThreadResolution:
      typeof body.require_thread_resolution === "boolean"
        ? body.require_thread_resolution
        : (existing?.requireThreadResolution ?? false),
    dismissStale:
      reviews && typeof reviews.dismiss_stale_reviews === "boolean"
        ? reviews.dismiss_stale_reviews
        : (existing?.dismissStale ?? true),
    requireUpToDate: true,
  };
}

export function registerProtectionRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // A Korrekt extension for the settings page: the rules themselves, not the
  // GitHub per-branch shape.
  api.get("/repos/:owner/:repo/protections", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(
      c,
      (await deps.store.repo(loaded.key).protections.list()).map((rule) => ({
        pattern: rule.pattern,
        allow_direct_push: rule.allowDirectPush,
        block_force: rule.blockForce,
        block_delete: rule.blockDelete,
        required_approvals: rule.requiredApprovals,
        dismiss_stale: rule.dismissStale,
        require_up_to_date: rule.requireUpToDate,
        approval_rules: (rule.approvalRules ?? []).map((approval) => ({
          teams: approval.teams,
          min_approvals: approval.minApprovals,
        })),
        required_status_checks: rule.requiredStatusChecks ?? [],
        require_thread_resolution: rule.requireThreadResolution ?? false,
      })),
    );
  });

  api.get("/repos/:owner/:repo/branches/:branch/protection", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const branch = branchFromPath(c);
    const repo = deps.store.repo(loaded.key);
    const refname = `refs/heads/${branch}`;
    const rule = (await repo.protections.list()).find((candidate) =>
      candidate.pattern.endsWith("*")
        ? refname.startsWith(candidate.pattern.slice(0, -1))
        : candidate.pattern === refname,
    );
    const projection = await projectionFor(deps, loaded.key);
    return sendJson(c, ruleJson(deps, loaded.key, branch, rule, projection));
  });

  api.put("/repos/:owner/:repo/branches/:branch/protection", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const branch = branchFromPath(c);
    if (!branch) return unprocessable(c, "A branch is required.");
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const pattern = `refs/heads/${branch}`;
    const existing = await repo.protections.get(pattern);
    const rule = applyBody(existing, body);

    // A rule naming a team that does not exist would block every merge on this branch
    // (evaluateApprovals fails closed), so refuse it at the door instead of at merge time.
    for (const approval of rule.approvalRules ?? []) {
      for (const team of approval.teams) {
        if (!(await deps.store.teams.has(team))) {
          return unprocessable(c, `No team ${team} exists in this installation.`);
        }
      }
    }
    rule.id = pattern;
    rule.pattern = pattern;
    // One transaction (0038): a protection change that cannot be recorded does not
    // happen, because a rule nobody can explain later is worse than a refused request.
    await putWithAudit(c, deps, repo.protections, rule, existing?.version ?? 0, {
      action: "protection.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}:${pattern}`,
      detail: {
        required_approvals: rule.requiredApprovals,
        allow_direct_push: rule.allowDirectPush,
        block_force: rule.blockForce,
        block_delete: rule.blockDelete,
        approval_rules: (rule.approvalRules ?? []).length,
        require_thread_resolution: rule.requireThreadResolution ?? false,
      },
    });
    const projection = await projectionFor(deps, loaded.key);
    return sendJson(c, ruleJson(deps, loaded.key, branch, rule, projection));
  });

  api.delete("/repos/:owner/:repo/branches/:branch/protection", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const branch = branchFromPath(c);
    const pattern = `refs/heads/${branch}`;
    const repo = deps.store.repo(loaded.key);
    const existing = await repo.protections.get(pattern);
    if (existing) {
      await deleteWithAudit(c, deps, repo.protections, existing.id, existing.version, {
        action: "protection.delete",
        claims: loaded.claims,
        scope: loaded.key,
        target: `${loaded.key}:${pattern}`,
      });
    }
    return c.body(null, 204);
  });
}
