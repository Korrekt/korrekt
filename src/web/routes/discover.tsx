import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { DocsPage, docPath, loadNavigation, renderDoc } from "../docs";
import { NotificationsPage, SecurityPage, StatusPage, TermsPage } from "../pages";

export function registerDiscover(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer, dashboard } = rt;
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
}
