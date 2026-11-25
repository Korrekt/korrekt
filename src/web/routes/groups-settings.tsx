import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage, GroupSettingsPage } from "../pages";
import type { GroupDeliverySummary } from "../pages";

export function registerGroupsSettings(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, accessOf, isGroupAdminClaims, groupClaims, loadGroup } = rt;
  web.get("/groups/:group/settings", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const source = (await apiJson<{
      membership_source: string;
      members: string[];
      admins: string[];
    }>(c, `/orgs/${group}/membership-source`)) ?? {
      membership_source: "idp",
      members: [],
      admins: [],
    };
    const canAdmin = isGroupAdminClaims(await accessOf(claims), group);

    // The hooks routes answer 403 to anyone but a group admin; an ordinary member sees the
    // page without the section rather than an error.
    interface HookJson {
      id: number;
      config: { url: string };
      events: string[];
      active: boolean;
      last_response?: { code: number | null };
    }
    interface DeliveryJson {
      guid: string;
      event: string;
      status: string;
      status_code: number;
      created_at: string;
      error?: string;
    }

    const hooks = canAdmin ? ((await apiJson<HookJson[]>(c, `/orgs/${group}/hooks`)) ?? []) : [];

    const deliveries: GroupDeliverySummary[] = [];
    for (const hook of hooks.slice(0, 20)) {
      const listed =
        (await apiJson<DeliveryJson[]>(c, `/orgs/${group}/hooks/${hook.id}/deliveries`)) ?? [];
      for (const delivery of listed.slice(0, 5)) {
        deliveries.push({
          hookId: String(hook.id),
          event: delivery.event,
          ok: delivery.status === "OK",
          status: delivery.status_code,
          at: Math.floor(new Date(delivery.created_at).getTime() / 1000),
          ...(delivery.error ? { error: delivery.error } : {}),
        });
      }
    }
    deliveries.sort((left, right) => right.at - left.at);

    return c.render(
      <GroupSettingsPage
        group={org}
        canAdmin={canAdmin}
        membership={{
          source: source.membership_source === "korrekt" ? "korrekt" : "idp",
          members: source.members,
          admins: source.admins,
        }}
        webhooks={hooks.map((hook) => ({
          id: String(hook.id),
          url: hook.config.url,
          events: hook.events,
          active: hook.active,
          ...(typeof hook.last_response?.code === "number"
            ? { lastStatus: hook.last_response.code }
            : {}),
        }))}
        deliveries={deliveries.slice(0, 10)}
      />,
      { title: `${org.name || group} settings`, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/settings/membership", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const source = String(form.membership_source ?? "");
    if (source !== "idp" && source !== "korrekt") {
      return c.text("A membership source is required.\n", 422);
    }
    const response = await apiCall(c, `/orgs/${group}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ membership_source: source }),
    });
    if (!response.ok) {
      return c.newResponse("Could not change the membership source\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/settings?status=saved`, 303);
  });

  web.get("/groups/:group/members/:login/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const handle = c.req.param("login") ?? "";
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${handle}`}
        description={`@${group}`}
        consequence={`${handle} loses access to every repository this group owns. Their account and access through other groups are unchanged.`}
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Their open pull requests and comments.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every commit they have already pushed.
            </li>
          </ul>
        }
        action={`/groups/${group}/members`}
        fields={[
          ["login", handle],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit={`Remove ${handle}`}
        cancelHref={`/groups/${group}/settings`}
        cancelLabel={`Keep ${handle}`}
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${handle}`, viewer: { login } },
    );
  });

  web.post("/groups/:group/members", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const handle = String(form.login ?? "").trim();
    const action = String(form.action ?? "add");
    if (action === "remove" && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const role = form.role === "admin" ? "admin" : "member";
    const response = await apiCall(c, `/orgs/${group}/memberships/${encodeURIComponent(handle)}`, {
      method: action === "remove" ? "DELETE" : "PUT",
      headers: { "content-type": "application/json" },
      body: action === "remove" ? undefined : JSON.stringify({ role }),
    });
    if (!response.ok) {
      const message =
        response.status === 409 || response.status === 422
          ? await response.text()
          : "Could not change the group's members";
      return c.newResponse(`${message}\n`, response.status as never);
    }
    return c.redirect(`/groups/${group}/settings`, 303);
  });
}
