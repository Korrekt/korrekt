import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { AdminDiagnosticsPage } from "../admin-diagnostics";
import { AdminPage, AuditLogPage } from "../pages";
import type { DiagnosticsAnswer } from "../admin-diagnostics";
import type {
  AdminGroups,
  AdminOverview,
  AdminRepository,
  AdminRevocation,
  AdminUsers,
} from "../pages";
import type { AuditJson } from "../runtime/types";

export function registerAdmin(web: Hono, rt: WebRuntime): void {
  const { apiCall, csvProxy, apiAnswer, apiJson, viewer, fail, auditActions } = rt;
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
}
