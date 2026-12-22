import type { Hono } from "hono";
import { matchesSearchQuery, parseSearchQuery, queryTokens } from "../../lib/search-query";
import { Board, boardCards, boardGroup, repositoryGroups } from "../console";
import { hasFacet, setFacet } from "../console/scope-query";
import { readCrossScope, REPOSITORY_CAP } from "../runtime/cross-scope";
import type { WebRuntime } from "../runtime/chain";
import type { WebContext } from "../runtime/types";

/**
 * `/board` — the wall every issue the reader can read sits on, as a page of its own (0114).
 *
 * This is not the console: a console draws the same wall in its records pane beside the rail
 * and the record (`?view=board`), and both read the same rows through the same builder. What
 * this page adds is the wall edge to edge, for a reader who wants the whole state of the work
 * and no pane — so it keeps the one switch a wall has, `group=repo`, a query parameter so a
 * grouped board is a link somebody can send.
 *
 * A card is moved by writing its issue's `status` through that issue's own repository
 * route, with this page as `return_to`; there is no board JSON and no second record.
 */
export function registerBoard(web: Hono, rt: WebRuntime): void {
  web.get("/board", boardPage(rt));
}

/** The standalone wall's handler, split out so the route table stays one line per surface. */
export function boardPage(rt: WebRuntime) {
  const { deps, viewer, selfUrl } = rt;

  return async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const raw = c.req.query("q") ?? "";
    const grouped = c.req.query("group") === "repo";
    const parsed = parseSearchQuery(raw);
    // Bodies and comments are read only when the query can ask about them, the same
    // bargain `/issues` makes: no free text, no pass over every comment.
    const wantsComments =
      parsed.terms.length > 0 || parsed.clauses.some((clause) => clause.qualifier === "mentions");
    const { repositories, entries } = await readCrossScope(c, rt, {
      wantsComments,
      withPositions: true,
    });

    const writable = new Set(
      repositories.filter((repo) => repo.permissions?.push === true).map((repo) => repo.full_name),
    );
    // The cards come from the one builder both pages use, so a column, an order and a
    // write permission cannot differ between the wall on a page and the wall in a console.
    const positions = new Map(
      entries.map((entry) => [`${entry.row.repo}#${entry.row.number}`, entry.position]),
    );
    const cards = boardCards(
      entries
        .filter((entry) => matchesSearchQuery(parsed, entry.subject, { viewer: login }))
        .map((entry) => entry.row),
      {
        viewer: login,
        href: (row) => `/${row.repo}/issues?selected=${row.number}`,
        position: (row) => positions.get(`${row.repo}#${row.number}`),
        writable: (row) => writable.has(row.repo ?? ""),
      },
    );

    const address = (next: { q?: string; group?: boolean }) => {
      const params = new URLSearchParams();
      const query = (next.q ?? raw).trim();
      if (query) params.set("q", query);
      if (next.group ?? grouped) params.set("group", "repo");
      const text = params.toString();
      return text ? `/board?${text}` : "/board";
    };

    const tokens = queryTokens(raw);
    const mine = hasFacet(raw, "assignee", "@me");

    return c.render(
      <div class="edge">
        <h1 class="visually-hidden">Board</h1>
        <div class="edge__bar">
          <form class="edge__search" method="get" action="/board">
            <label class="visually-hidden" for="board-q">
              Filter
            </label>
            <input
              class="input"
              id="board-q"
              name="q"
              value={raw}
              placeholder="repo: label: assignee:@me is:open"
            />
            {grouped ? <input type="hidden" name="group" value="repo" /> : null}
            <button class="btn btn--sm btn--quiet" type="submit">
              Filter
            </button>
          </form>
          <div class="cluster">
            {tokens.map((token, index) => (
              <a
                class="pill"
                href={address({
                  q: tokens
                    .filter((_, position) => position !== index)
                    .map((kept) => kept.text)
                    .join(" "),
                })}
                title="Remove this filter"
              >
                <span class="mono">{token.text}</span>
                <span aria-hidden="true">×</span>
              </a>
            ))}
            <a
              class="btn btn--sm"
              href={address({ q: setFacet(raw, "assignee", mine ? undefined : "@me") })}
              aria-current={mine ? "page" : undefined}
            >
              Mine
            </a>
            <a
              class="btn btn--sm"
              href={address({ group: !grouped })}
              aria-current={grouped ? "page" : undefined}
              data-group-by-repository
            >
              Group by repository
            </a>
            <a class="btn btn--sm btn--quiet" href="/issues">
              List
            </a>
          </div>
          {/* How far the filter reaches. On the bar rather than under it: a board is read
              edge to edge, and a line of prose above the first column buys nothing. */}
          <span class="edge__scope" title="Repositories read for this board">
            {repositories.length >= REPOSITORY_CAP ? "first " : ""}
            {repositories.length} {repositories.length === 1 ? "repo" : "repos"}
          </span>
        </div>

        {cards.length === 0 && raw.trim() ? (
          <p class="edge__note" role="status">
            No issue matches <code>{raw.trim()}</code>.
          </p>
        ) : null}

        <Board
          groups={grouped ? repositoryGroups(cards) : [boardGroup(cards)]}
          now={deps.now()}
          returnTo={selfUrl(c)}
          canWrite={cards.some((card) => card.writable)}
          showRepo={!grouped}
          page
        />
      </div>,
      { title: "Board", viewer: { login }, console: true },
    );
  };
}
