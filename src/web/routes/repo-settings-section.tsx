import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ApprovalRulesPage, ProposalSettingsPage, RepoSettingsPage } from "../pages";
import type { MirrorSummary, WebhookSummary } from "../pages";
import type { ApprovalRulesJson, RepoJson } from "../runtime/types";

export function registerRepoSettingsSection(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer, fail, accessSettingsPage, avatarsFor } = rt;
  web.get("/:owner/:repo/settings/:section", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const section = c.req.param("section") ?? "general";
    if (
      !["general", "access", "branches", "approvals", "proposals", "webhooks", "danger"].includes(
        section,
      )
    ) {
      return c.notFound();
    }
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    // Settings is administration, so the tab is not offered to anyone else and the address
    // answers the same way whether it was typed or followed from a stale link.
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: login ? { login } : null,
        },
      );
    }

    const owner = c.req.param("owner") ?? "";
    const teams =
      (await apiJson<Array<{ slug: string; name: string }>>(c, `/orgs/${owner}/teams`)) ?? [];
    const teamOptions = teams.map((team) => ({
      id: `${owner}/${team.slug}`,
      name: team.name,
    }));

    if (section === "approvals") {
      const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
        floor: 0,
        rules: [],
      };
      return c.render(
        <ApprovalRulesPage
          repo={repo}
          floor={rules.floor}
          rules={rules.rules}
          teams={teamOptions}
          saved={c.req.query("status") === "saved"}
        />,
        { title: "Settings", viewer: login ? { login } : null },
      );
    }

    if (section === "access") {
      const status = c.req.query("status");
      return accessSettingsPage(c, key, repo, login ?? null, {
        ...(status === "added" ? { saved: "Collaborator added." } : {}),
        ...(status === "removed" ? { saved: "Collaborator removed." } : {}),
      });
    }

    if (section === "proposals") {
      const settings = await apiJson<{ accept_outside_contributions: boolean }>(
        c,
        `/repos/${key}/proposals/settings`,
      );
      if (!settings) {
        return fail(c, 500, "The proposal settings could not be read.", {
          title: "Settings",
          viewer: login ? { login } : null,
        });
      }
      return c.render(
        <ProposalSettingsPage
          repo={repo}
          acceptOutsideContributions={settings.accept_outside_contributions}
          saved={c.req.query("status") === "saved"}
        />,
        { title: "Settings", viewer: login ? { login } : null },
      );
    }

    const protections =
      (await apiJson<
        Array<{
          pattern: string;
          allow_direct_push: boolean;
          block_force: boolean;
          block_delete: boolean;
          required_approvals: number;
          dismiss_stale: boolean;
          require_thread_resolution: boolean;
          approval_rules?: Array<{ teams: string[]; min_approvals: number }>;
        }>
      >(c, `/repos/${key}/protections`)) ?? [];

    const webhooks = (await apiJson<WebhookSummary[]>(c, `/repos/${key}/hooks`)) ?? [];

    // The icon's version rides with the record, so the card draws the image without a
    // second read and a re-upload is a new URL (0061, 0108).
    const icon = (await avatarsFor(c)).get(key);
    const status = c.req.query("status");

    // A 404 is the API saying "not mirrored", which is a state and not a failure (D44).
    const mirror = await apiJson<MirrorSummary>(c, `/repos/${key}/mirror`);

    return c.render(
      <RepoSettingsPage
        repo={icon ? { ...repo, avatar: icon } : repo}
        iconStatus={status === "saved" || status === "removed" ? status : undefined}
        protections={protections}
        webhooks={webhooks}
        teams={teamOptions}
        approvalRules={
          protections.find((rule) => rule.pattern === `refs/heads/${repo.default_branch}`)
            ?.approval_rules ?? []
        }
        mirror={mirror ?? null}
        section={section as "general" | "branches" | "webhooks" | "danger"}
      />,
      {
        title: "Settings",
        viewer: login ? { login } : null,
      },
    );
  });
}
