# Status

Written for the question "does the app look like the framework, and if not, where doesn't it".

## The framework

**Complete for every surface the product has today.** `framework.css` plus `framework.js`
cover the shell, page layouts, the console view, the palette, forms, tables, lists, cards,
badges, avatars, timelines, diffs, code panes and the empty/error states. Every component is
demonstrated with its states in `mocks/components.html`.

Deliberately not covered: email templates, print styles, native clients, and Markdown
typography beyond what `components.html` shows — that last one lives in the product's
`app.css` because it renders user content, not product chrome.

## Decisions locked

1. Primary action is **blue**, identity is **yellow** (the K, the current section).
2. Issues and pull requests **default to the console view on wide screens**, page view below
   75rem, and either is reachable by `?view=`.
3. **Dense 36px rows by default**, with a Comfortable 44px setting.
4. **System UI type stack**; no webfont is bundled.
5. White ground in light, `#0E1116` in dark; the masthead is black in both.
6. Square geometry; 4px radius on fields only; pills for badges.
7. Superformula avatars: one generator, five families, one or two carves.

## Product implementation

| Surface                                                        | Framework shape | Where it stands                                                                      |
| -------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------ |
| The stylesheet itself                                          | Yes             | **Adopted**: the product serves `framework.css` and loads it first; `app.css` carries only what the product adds |
| Design tokens, light/dark, squares, black masthead             | Yes             | **Implemented**: tokens come from the framework, and the theme is its `dusk`         |
| Masthead (two rows, context, search, tools)                    | Yes             | **Implemented**: the repository pill beside the logo, and the place's own tabs in the second row |
| Section menu                                                   | Yes             | **Implemented** where there is no narrower context (home, issues, pulls, groups, settings, admin) |
| Generated avatars                                              | Yes             | **Implemented**; five-family superformula, deterministic, two-colour and bound tests |
| Command palette                                                | Yes             | **Implemented**; `Ctrl/⌘ K`, `/`, local filter                                       |
| Issues, console view                                           | Yes             | **Implemented**: `.console-rail`, `.crow`, `.con__sect`; selection in the URL        |
| Pull requests, console view                                    | Yes             | **Implemented**: `console--wide`, the record's sections as `.con__sect`              |
| File browsing, console view                                    | Yes             | **Implemented**; tree, code, blame                                                   |
| Row density (dense / comfortable)                              | Yes             | **Implemented**: cookie + `data-density`; 36px rows, 44px when chosen                |
| Repository overview                                            | Yes             | **Implemented**: page head, commit card, tree list, README card, facts rail          |
| Home / repository list                                         | Yes             | **Implemented**: page head, then one card of rows                                     |
| Issues / pulls, page view                                      | Yes             | **Implemented**: filter desk, segmented state switch, one card of rows               |
| Issue / pull detail pages                                      | Yes             | **Implemented**: record column with a timeline, facts rail, cards for files and diff |
| Documentation site                                             | Yes             | **Implemented**: rail of groups, article card, prose measure and the table skin      |
| Settings (account)                                             | Yes             | **Implemented**: rail, ruled page head, cards, `.field`/`.input` throughout           |
| Settings (repository)                                          | Yes             | **Implemented**: details, record, mirror, protection, webhooks and deletion as cards  |
| Settings (group)                                               | Yes             | **Implemented**: profile, avatar, membership, hooks and deletion as cards             |
| Approval rules, proposals                                      | Yes             | **Implemented**: cards; the rule editors use the framework's field rhythm            |
| Profile                                                        | Yes             | **Implemented**: `.profile` — the person as a column, the work in `profile__main`    |
| Admin console                                                  | Yes             | **Implemented**: the framework's `.stats` strip, tables and cards                     |
| Admin identity                                                 | Yes             | **Implemented**: providers and recovery as cards                                     |
| Search, notifications                                          | Yes             | **Implemented**: three cards of rows each                                            |
| Groups, teams, releases, runs, webhooks, branches    | Yes             | **Implemented**: page head, card, rows, buttons                                      |
| Board tables (audit, runs, admin, group issues, dashboard)     | Yes             | **Implemented**: `.table` in a card; `col-*`/`drop-*` markers now hang off `.table`  |
| Menus (clone, create, account)                                 | No              | **Implemented** on tokens: the framework has no menu, so its row rhythm attached to `<details>` |
| Code browser (tree, blob, blame, diff)              | Yes             | **Implemented**: cards and the framework's code panes                                |
| Creation forms (new issue, repo, pull, release, group, ref) | Yes | **Implemented**: `FormPage` — page head above, card of `.field`s below                |
| Sign-in                                                        | Closed surface  | **Implemented**; the approved original                                               |

So: the system *and* the page layouts are in the app. Every surface listed above is built
from the framework's own components — the shell with a context's tabs in the black strip,
`.desk`/`.rail`/`.card`/`.list`/`.table`/`.facts`/`.form` for the pages, and the framework's
buttons, fields, pills, checks and avatars. What remains below is behaviour the framework
specifies but the product does not yet offer, or a piece that needs a decision, not markup
that has drifted.

## Gaps that matter most

1. **Resizable rails** — specified, not built. Rails collapse by breakpoint today.
2. **Per-pane states** — the console has empty states; loading and error are still page-level.
3. **The unread dot** — `icon-btn__dot` exists in the framework and the mock header shows it,
   but the shell has no unread count: wiring it means fetching one in middleware (like the
   avatar hash) or a decision to leave it off. Not added by guesswork.
4. **`btn--danger`** — the product uses it for destructive row actions, but the framework has
   no danger button: colour is for state, and destructive actions are separated by *place*
   (their own card) instead. Row-level deletes therefore read as ordinary buttons.
5. **Diff panes** — `.diff-view`/`.diff-file` are still the product's. The framework has
   `diffline`/`diffline--add`/`diffline--del` and `diffhead`; moving to them means parsing
   the unified patch into lines, which is a change to what a reader sees, not a restyle, so
   it needs its own pass and its own tests.
6. **One adapter left** — the identity providers list still uses `.simple-list`, whose rules
   now match `.list__row` exactly. It draws correctly; the markup is what has not moved.

## Next step

The remaining work is the list above, plus a visit to each surface against its mock in both
themes after the next round of changes. The framework does not change during that work; if it
has to, the change lands here first, with a mock.
