import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage, carriedRules } from "../pages";
import type { ApprovalRulesJson, RepoJson } from "../runtime/types";

export function registerRepoApprovals(web: Hono, rt: WebRuntime): void {
  const {
    apiAnswer,
    apiJson,
    viewer,
    fail,
    backTo,
    parseApproverText,
    parseCarriedRules,
    showApprovalRules,
  } = rt;
  web.get("/:owner/:repo/approval-rules/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const id = (c.req.query("id") ?? "").trim();
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
      floor: 0,
      rules: [],
    };
    const rule = rules.rules.find((entry) => entry.id === id);
    if (!repo || !rule) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Delete approval rule"
        description={`${key} · approvals`}
        meta={rule.pattern}
        consequence="The rule is removed from this repository. Pull requests that match its pattern stop requiring its approvals immediately."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every other approval rule and the floor.
            </li>
            <li>
              <Icon name="check" size={18} />
              Reviews and approvals already recorded.
            </li>
          </ul>
        }
        action={`/repos/${key}/approval-rules`}
        fields={[
          ["intent", "delete"],
          ["id", rule.id],
          ["floor", String(rules.floor)],
          ["carried", carriedRules(rules.rules, rule.id)],
          ["confirm", "1"],
        ]}
        submit="Delete rule"
        cancelHref={`/${key}/settings/approvals`}
        cancelLabel="Keep rule"
        note="Nothing changes until you click."
      />,
      { title: "Delete approval rule", viewer: { login } },
    );
  });

  web.post("/repos/:owner/:repo/approval-rules", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const intent = String(form.intent ?? "add");
    if (intent === "delete" && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was changed.\n", 422);
    }
    const floor = Number(form.floor ?? 0) || 0;
    const carried = parseCarriedRules(form.carried);
    const editedId = String(form.id ?? "");
    const changed = {
      pattern: String(form.pattern ?? "").trim(),
      mode: String(form.mode ?? "path"),
      count: Number(form.count ?? 0),
      optional: form.optional === "1",
      ...(String(form.label ?? "").trim() ? { label: String(form.label).trim() } : {}),
      approvers: parseApproverText(String(form.approvers ?? "")),
    };
    const rules =
      intent === "add"
        ? [...carried, changed]
        : intent === "save"
          ? [...carried, { ...(editedId ? { id: editedId } : {}), ...changed }]
          : carried;

    const answer = await apiAnswer<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ floor, rules }),
    });
    if (!answer.ok) {
      // Only a refused rule set belongs in the form. A refusal of the caller, or a forge
      // that could not answer, is not something the editor can fix by retyping.
      if (answer.status >= 500 || answer.status === 401 || answer.status === 403) {
        return fail(c, answer.status, answer.message ?? "The approval rules could not be saved.", {
          title: "Settings",
          viewer: { login },
        });
      }
      return showApprovalRules(c, login, key, {
        error: answer.message ?? "The approval rules were refused.",
        errorTarget: intent === "floor" ? "floor" : intent === "save" ? editedId : "add",
        draft:
          intent === "add" || intent === "save"
            ? {
                intent,
                ...(intent === "save" ? { id: editedId } : {}),
                pattern: String(form.pattern ?? ""),
                mode: String(form.mode ?? "path"),
                count: String(form.count ?? ""),
                optional: form.optional === "1",
                label: String(form.label ?? ""),
                approvers: String(form.approvers ?? ""),
              }
            : null,
      });
    }
    return c.redirect(`/${key}/settings/approvals?status=saved`, 303);
  });

  /** 0051: the outside-contributions switch, as a form over the same API endpoint. */
  web.post("/repos/:owner/:repo/proposals/settings", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const answer = await apiAnswer(c, `/repos/${key}/proposals/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accept_outside_contributions: form.accept_outside_contributions === "1",
      }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The proposal settings could not be saved.", {
        title: "Settings",
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/settings/proposals?status=saved`, 303);
  });

  /**
   * 0054: the author or a maintainer moves a proposal between draft and ready. HTML forms
   * cannot PATCH, so the browser posts here and this route issues the PATCH the API
   * declares; the path stays the API's own.
   */
  web.post("/repos/:owner/:repo/proposals/:number", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const answer = await apiAnswer(c, `/repos/${key}/proposals/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: form.draft === "1" }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The draft state could not be changed.", {
        title: "Proposal",
        viewer: { login },
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });
}
