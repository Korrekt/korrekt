import type { Hono } from "hono";

import {
  approvalStoreFor,
  validateApprovalRuleSet,
  type ApprovalRuleStore,
} from "../../../policy/approval-rules";
import {
  apiError,
  apiUrl,
  auditRequest,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiEnv,
} from "../helpers";
import { floorFrom, parseRules, readJson, ruleJson, type ApprovalRuleDeps } from "./shared";

export function registerApprovalRuleSettings(api: Hono<ApiEnv>, deps: ApprovalRuleDeps): void {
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
}
