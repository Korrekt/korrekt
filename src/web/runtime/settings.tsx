import type { Stage12 } from "./chain";
import { ApprovalRulesPage, RepoSettingsAccessPage } from "../pages";
import type { ApprovalRuleDraftInput } from "../pages";
import type { ApprovalRulesJson, RepoJson, WebContext } from "./types";

export function settingsRuntime(rt: Stage12) {
  const { apiAnswer, apiJson, viewer, fail } = rt;
  /**
   * The mirror card's three actions (D44). Each one is a plain form post that goes through
   * the API and comes back to the settings page, so the page needs no JavaScript and the
   * API stays the only writer.
   */
  const mirrorAction =
    (method: "PUT" | "DELETE" | "POST", suffix: string) => async (c: WebContext) => {
      const login = await viewer(c);
      if (!login) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;

      const form: Record<string, unknown> | undefined =
        method === "PUT" || method === "DELETE" ? await c.req.parseBody() : undefined;
      if (method === "DELETE" && String(form?.confirm ?? "") !== "1") {
        return c.text("Confirm that mirroring should stop. Nothing was changed.\n", 422);
      }
      const prefixes = String(form?.prefixes ?? "")
        .split(",")
        .map((prefix) => prefix.trim())
        .filter(Boolean);
      const password = String(form?.password ?? "");
      const token = String(form?.token ?? "");

      const answer = await apiAnswer(c, `/repos/${key}/mirror${suffix}`, {
        method,
        ...(form
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                upstream: String(form.upstream ?? ""),
                prefixes,
                interval_seconds: Number(form.interval_seconds ?? 0),
                // An empty field means "leave the credential alone"; only a typed one
                // replaces it, because the API never returns the stored value (D44).
                ...(token ? { credentials: { token } } : {}),
                ...(password
                  ? { credentials: { username: String(form.username ?? ""), password } }
                  : {}),
              }),
            }
          : {}),
      });
      if (!answer.ok) {
        return fail(c, answer.status, answer.message ?? "The mirror could not be changed.", {
          title: "Settings",
          viewer: { login },
        });
      }
      return c.redirect(`/${key}/settings/general`, 303);
    };

  /**
   * The collaborators card, rendered from the API (0077). A list that cannot be read is a
   * 500 on the section, not an empty list: "nobody has access" is the opposite fact.
   */
  const accessSettingsPage = async (
    c: WebContext,
    key: string,
    repo: RepoJson,
    login: string | null,
    extra: { saved?: string; error?: string } = {},
  ) => {
    const collaborators = await apiJson<Array<{ login: string; role_name?: string }>>(
      c,
      `/repos/${key}/collaborators`,
    );
    if (!collaborators) {
      return fail(c, 500, "The collaborator list could not be read.", {
        title: "Settings",
        viewer: login ? { login } : null,
      });
    }
    return c.render(
      <RepoSettingsAccessPage
        repo={repo}
        owner={key.split("/")[0] ?? ""}
        collaborators={collaborators.map((row) => ({
          login: row.login,
          role: row.role_name === "admin" ? "admin" : row.role_name === "write" ? "write" : "read",
        }))}
        {...extra}
      />,
      { title: "Settings", viewer: login ? { login } : null },
    );
  };

  /**
   * The approval-rule form endpoints. The page lives under `/settings/approvals`, but the
   * forms post to the API's own path (`/repos/…/approval-rules`) so the browser-facing
   * name and the API name cannot drift: HTML has no PUT, so this route is the PUT.
   */
  function parseApproverText(value: string): Array<{ kind: "user" | "team"; subject: string }> {
    return value
      .split(",")
      .map((token) => token.trim().replace(/^@/, ""))
      .filter(Boolean)
      .map((token) =>
        token.includes("/")
          ? { kind: "team" as const, subject: token }
          : { kind: "user" as const, subject: token },
      );
  }

  /** The other rules ride along as JSON; a hand-edited value is dropped, not trusted. */
  function parseCarriedRules(value: unknown): Array<{
    id?: string;
    pattern: string;
    mode: string;
    count: number;
    optional?: boolean;
    label?: string;
    approvers: Array<{ kind: "user" | "team"; subject: string }>;
  }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(value ?? "[]"));
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const rules = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const candidate = entry as Record<string, unknown>;
      const mode = candidate.mode;
      if (mode !== "path" && mode !== "fallback" && mode !== "exclusive") continue;
      if (typeof candidate.pattern !== "string") continue;
      const approvers: Array<{ kind: "user" | "team"; subject: string }> = Array.isArray(
        candidate.approvers,
      )
        ? candidate.approvers.flatMap((approver) => {
            if (typeof approver !== "object" || approver === null) return [];
            const item = approver as { kind?: unknown; subject?: unknown };
            if (item.kind !== "user" && item.kind !== "team") return [];
            if (typeof item.subject !== "string") return [];
            const kind: "user" | "team" = item.kind;
            return [{ kind, subject: item.subject }];
          })
        : [];
      rules.push({
        ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
        pattern: candidate.pattern,
        mode,
        count: Number(candidate.count),
        ...(candidate.optional === true ? { optional: true } : {}),
        ...(typeof candidate.label === "string" && candidate.label !== ""
          ? { label: candidate.label }
          : {}),
        approvers,
      });
    }
    return rules;
  }

  /**
   * Re-render the rules editor with the API's refusal in the form that caused it. The
   * status is 422 because the rule set was refused, and the typed values are kept.
   */
  async function showApprovalRules(
    c: WebContext,
    login: string,
    key: string,
    refused: {
      error?: string;
      errorTarget?: string;
      draft?: ApprovalRuleDraftInput | null;
    } = {},
  ): Promise<Response> {
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const rules = (await apiJson<ApprovalRulesJson>(c, `/repos/${key}/approval-rules`)) ?? {
      floor: 0,
      rules: [],
    };
    const owner = key.split("/")[0] ?? "";
    const teams =
      (await apiJson<Array<{ slug: string; name: string }>>(c, `/orgs/${owner}/teams`)) ?? [];
    if (refused.error) c.status(422);
    return c.render(
      <ApprovalRulesPage
        repo={repo}
        floor={rules.floor}
        rules={rules.rules}
        teams={teams.map((team) => ({ id: `${owner}/${team.slug}`, name: team.name }))}
        {...refused}
      />,
      { title: "Settings", viewer: { login } },
    );
  }

  return {
    mirrorAction,
    accessSettingsPage,
    parseApproverText,
    parseCarriedRules,
    showApprovalRules,
  };
}

export type SettingsRuntime = ReturnType<typeof settingsRuntime>;
