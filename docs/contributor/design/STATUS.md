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
| Masthead (two rows, context, search, tools, section menu)      | Yes             | **Implemented** in the framework's own markup, including the yellow current marker    |
| Generated avatars                                              | Yes             | **Implemented**; five-family superformula, deterministic, two-colour and bound tests |
| Command palette                                                | Yes             | **Implemented**; `Ctrl/⌘ K`, `/`, local filter                                       |
| Issues, console view                                           | Yes             | **Implemented**; `?view=console`, selection in the URL                               |
| Pull requests, console view                                    | Yes             | **Implemented**                                                                      |
| File browsing, console view                                    | Yes             | **Implemented**; tree, code, blame                                                   |
| Issues / pulls, page view                                      | Yes             | **Partially**: shares tokens but keeps the older board table and stacked nav bars    |
| Repository overview                                            | Yes             | **Implemented**: page head, commit card, tree list, README card, facts rail          |
| Home / repository list                                         | Yes             | **Implemented**: page head, then one card of rows                                     |
| Issues / pulls, page view                                      | Yes             | **Implemented**: filter desk, segmented state switch, one card of rows               |
| Issue / pull detail pages                                      | Yes             | **Implemented**: record column with a timeline, facts rail, cards for files and diff |
| Settings                                                       | Yes             | **Implemented**: rail, ruled page head, cards; fields and buttons are the framework's |
| Profile                                                        | Yes             | **Implemented**: one column of cards, preview above the fields it previews           |
| Admin console                                                  | Yes             | **Implemented**: the framework's `.stats` strip, tables and cards                    |
| Search, notifications                                | Yes             | **Implemented**: three cards of rows each                                             |
| Groups, teams, releases, runs, webhooks, branches    | Yes             | **Implemented**: page head, card, rows, buttons                                      |
| Code browser (tree, blob, blame, diff)              | Yes             | **Implemented**: cards and the framework's code panes                                |
| Forms (new issue, new repo, settings, protection)    | Yes             | **Implemented** in behaviour; fields and buttons are the framework's by adapter      |
| Sign-in                                                        | Closed surface  | **Implemented**; the approved original                                               |

So: the _system_ is in the app — colour, type, spacing, square geometry, black header,
palette, avatars, and the console on the three page types it was proved on. The _page
layouts_ for the remaining screens are still the previous generation, which is why the app
does not yet read as the mock gallery as a whole.

## Gaps that matter most

1. **Density setting** — the framework specifies dense and comfortable; the app ships dense.
2. **Resizable rails** — specified, not built. Rails collapse by breakpoint today.
3. **Per-pane states** — the console has empty states; loading and error are still page-level.
4. **Form markup** — several forms still use `<label>text<input></label>` with the adapter
   rules rather than `.field`/`.field__label`. They draw correctly; the markup is not the
   mock's.

## Next step

Implement the framework into the app surface by surface, in the order above, with a screenshot
comparison against the corresponding mock for each one. The framework does not change during
that work; if it has to, the change lands here first, with a mock.
