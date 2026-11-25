import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { AuditLogPage } from "../pages";
import type { AuditJson } from "../runtime/types";

export function registerGroupsAudit(web: Hono, rt: WebRuntime): void {
  const {
    csvProxy,
    apiJson,
    viewer,
    fail,
    auditActions,
    accessOf,
    isGroupAdminClaims,
    groupClaims,
    loadGroup,
  } = rt;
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
}
