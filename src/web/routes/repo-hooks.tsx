import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage, HookDeliveriesPage } from "../pages";
import type { WebhookDeliverySummary, WebhookSummary } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerRepoHooks(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer } = rt;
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
}
