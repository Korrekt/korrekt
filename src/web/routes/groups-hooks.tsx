import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";

export function registerGroupsHooks(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, loadGroup, formList } = rt;
  web.post("/groups/:group/settings/hooks", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    // `all` is what keeps every ticked `events` box: without it the parser keeps only the
    // last one, and a hook someone asked to see three events for saw one.
    const form = await c.req.parseBody({ all: true });
    const picked = formList(form.events);
    const events = picked.length > 0 ? picked : ["push"];
    const field = (value: unknown): string => {
      const raw = Array.isArray(value) ? value[0] : value;
      return String(raw ?? "").trim();
    };
    const url = field(form.url);
    const secret = field(form.secret);

    const response = await apiCall(c, `/orgs/${group}/hooks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        events,
        active: true,
        config: {
          url,
          content_type: "json",
          ...(secret ? { secret } : {}),
        },
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not add the webhook"}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.get("/groups/:group/settings/hooks/:id/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const id = c.req.param("id") ?? "";
    const org = await loadGroup(c, group);
    const hooks = await apiJson<Array<{ id: number; config: { url: string } }>>(
      c,
      `/orgs/${group}/hooks`,
    );
    const hook = hooks?.find((entry) => String(entry.id) === id);
    if (!org || !hook) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Delete webhook"
        description={`@${group}`}
        meta={hook.config.url}
        consequence="The group stops sending deliveries to this address. Requests already delivered cannot be recalled."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              The delivery log already recorded.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every repository and member in the group.
            </li>
          </ul>
        }
        action={`/groups/${group}/settings/hooks/${id}/delete`}
        fields={[["confirm", "1"]]}
        submit="Delete webhook"
        cancelHref={`/groups/${group}/settings#webhooks`}
        cancelLabel="Keep webhook"
        note="Nothing is deleted until you click."
      />,
      { title: "Delete webhook", viewer: { login } },
    );
  });

  web.post("/groups/:group/settings/hooks/:id/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was deleted.\n", 422);
    }
    const response = await apiCall(c, `/orgs/${group}/hooks/${c.req.param("id")}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      return c.newResponse("Could not delete the webhook\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.post("/groups/:group/settings/hooks/:id/ping", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const response = await apiCall(c, `/orgs/${group}/hooks/${c.req.param("id")}/pings`, {
      method: "POST",
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not send the ping"}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/settings#webhooks`, 303);
  });

  web.post("/groups/:group/settings", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the group\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings`, 303);
  });

  web.post("/groups/:group/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    // The checkbox is the browser's guard; this is the server's, because a form is not a
    // security boundary.
    if (form.confirm !== "1") return c.text("Confirm the deletion first\n", 422);

    const response = await apiCall(c, `/orgs/${group}`, { method: "DELETE" });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.newResponse(
        `${body.message ?? "Could not delete the group"}\n`,
        response.status as never,
      );
    }
    return c.redirect("/groups", 303);
  });
}
