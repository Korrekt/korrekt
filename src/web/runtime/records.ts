import type { Stage10 } from "./chain";
import type { RepoJson, WebContext } from "./types";

export function recordsRuntime(rt: Stage10) {
  const { apiCall, apiAnswer, apiJson, viewer, backTo } = rt;
  const issueRepo = async (c: WebContext, key: string) => apiJson<RepoJson>(c, `/repos/${key}`);

  /**
   * Add or remove the reader's own reaction (0081). One button, one content: the route
   * looks for the reader's row and deletes it if it is there, so a second click on the
   * same emoji is the undo — which is what the menu offers and what the API models.
   */
  const toggleReaction = (subject: "issues" | "pull") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const content = String(form.content ?? "");
    const next = String(form.return_to ?? form.next ?? `/${key}/${subject}?selected=${number}`);

    const listed = await apiAnswer<
      Array<{ id: number; content: string; user?: { login: string } }>
    >(c, `/repos/${key}/issues/${number}/reactions`);
    if (!listed.ok) {
      return c.newResponse("That reaction could not be read\n", listed.status as never);
    }
    const mine = listed.data?.find((row) => row.content === content && row.user?.login === login);
    const response = mine
      ? await apiCall(c, `/repos/${key}/issues/${number}/reactions/${mine.id}`, {
          method: "DELETE",
        })
      : await apiCall(c, `/repos/${key}/issues/${number}/reactions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content }),
        });
    if (!response.ok) {
      return c.newResponse("That reaction could not be changed\n", response.status as never);
    }
    return c.redirect(backTo(c, next, undefined), 303);
  };

  /**
   * A review's verdict as the console stamps it. GitHub's word for each state, so the
   * pane reads like the one on the record's own page.
   */
  function reviewBadge(state: string): { class: string; word: string } {
    if (state === "APPROVED") return { class: "state state--open", word: "approved" };
    if (state === "CHANGES_REQUESTED") {
      return { class: "state state--fail", word: "requested changes" };
    }
    if (state === "DISMISSED") return { class: "state state--shut", word: "dismissed" };
    return { class: "state state--shut", word: "commented" };
  }

  // Starring and watching write through the REST routes, so the UI and `gh` cannot
  // disagree about who starred what.
  const socialAction =
    (action: "star" | "unstar" | "watch" | "unwatch") => async (c: WebContext) => {
      const login = await viewer(c);
      if (!login) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
      const watch = action === "watch" || action === "unwatch";
      const add = action === "star" || action === "watch";
      const response = await apiCall(
        c,
        watch ? `/repos/${key}/subscription` : `/user/starred/${key}`,
        {
          method: add ? "PUT" : "DELETE",
          headers: watch && add ? { "content-type": "application/json" } : undefined,
          body: watch && add ? JSON.stringify({ subscribed: true }) : undefined,
        },
      );
      if (!response.ok) return c.text("the repository could not be updated\n", 502);
      return c.redirect(backTo(c, `/${key}`), 303);
    };

  return { issueRepo, toggleReaction, reviewBadge, socialAction };
}

export type RecordsRuntime = ReturnType<typeof recordsRuntime>;
