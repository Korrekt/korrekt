# Status

Written for the question "does the app look like the framework, and if not, where doesn't it".

## The framework

**Complete for every surface the product has today.** `framework.css`, `icons.js` and
`framework.js` cover the shell, its chrome (skip link, theme toggle, link button), page
layouts, the console view, the palette, menus, forms, tables, lists, cards, badges, avatars,
icons, timelines, diffs, code panes and the empty/error states. Every component is demonstrated with its states in `mocks/components.html`, and the
icon library has its own catalogue at `mocks/icons.html`.

Two components carry their colour, because it is state: a diff's line numbers use
`--diff-gutter` (they sit on the add and delete washes, where `--faint` clears only 4.37:1
and 4.06:1) and a `.bar`'s fill is `--open` — 4.95:1 against its track in light, 9.7:1 in
dusk. Both are shown in `mocks/components.html`; `mocks/console-pull.html` shows the gutter
on both washes.

Deliberately not covered: email templates, print styles, native clients, and Markdown
typography beyond what `components.html` shows — that last one lives in the product's
`app.css` because it renders user content, not product chrome.

## Decisions locked

1. The primary action is **strong yellow**; identity is the same yellow (the K, the current
   section). Links and focus are **strong blue**, because yellow cannot be text on white. A
   toggle that is on (Watch, Star) takes the same yellow through the framework's
   `[aria-pressed]` fill, and its label and filled icon say so; off it is a secondary
   button, as the repository mock draws it.
2. Issues, pull requests and files have **one rendering: the console**. There is no Page
   view and no Page/Console switch, so no browser preference decides how a route looks. The
   selection inside the console is a query parameter so a record can be linked.
3. **Dense 36px rows**, always: there is no comfortable setting to switch on.
4. **System UI type stack**; no webfont is bundled.
5. White ground in light, `#0B0E12` in dark; the masthead is black in both.
6. Square geometry; 4px radius on fields only; pills for badges.
7. Superformula avatars: one generator, five families, one or two carves.
8. Lucide is the interface's one icon library (24px grid, product words as aliases); file and folder types are Material Icon Theme, coloured by the theme.
9. Destructive actions: a quiet, named row action and a solid red confirmation. Red never
   fills a row.
10. State colours are saturated: strong green, red, purple and orange, never a grey tint.
    A label follows the same rule: a solid chip of the repository's own hue, with the ink
    that clears 4.5:1 on it, not a wash of that hue over the surface. A scoped label
    (`Risk::High`) is that same chip in two parts — the scope on the hue at 18% black, the
    value on the hue — and the rail groups its values under the scope.
11. Visibility is a four-rung ladder — **public, internal, organisation, private** — and
    every surface names the rung with the same pill: green, blue, purple, orange, in that
    order, each with an icon. `private` on the record is answered from the ladder, and a
    record written before it reads as `organisation`, so an upgrade changes no one's
    access. Above the ladder, a repository's `private` boolean is true for every rung but
    public.
12. Spacing is one scale — 2px (optical), 4, 8, 12, 16, 24, 32, 48, 64. The 2px step aligns
    a glyph, icon or checkbox; it is never a gap between components (0091).

## Product implementation

| Surface                                                     | Framework shape | Where it stands                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The stylesheet itself                                       | Yes             | **Adopted**: the product serves `framework.css` and loads it first; `app.css` carries only what the product adds                                                                                                                                                                    |
| Design tokens, light/dark, squares, black masthead          | Yes             | **Implemented**: tokens come from the framework, and the theme is its `dusk`                                                                                                                                                                                                        |
| Masthead (two rows, context, search, tools)                 | Yes             | **Implemented**: the repository pill beside the logo, and the place's own tabs in the second row                                                                                                                                                                                    |
| Shell chrome (skip link, theme toggle, link button)         | Yes             | **Implemented**: `.skip-link`, `.theme-switch` with its two glyphs, and `.btn--link` come from the framework                                                                                                                                                                        |
| Section menu                                                | Yes             | **Implemented** where there is no narrower context (home, issues, pulls, groups, settings, admin)                                                                                                                                                                                   |
| Generated avatars                                           | Yes             | **Implemented**; five-family superformula, deterministic, two-colour and bound tests                                                                                                                                                                                                |
| Icons (Lucide + Material file types)                        | Yes             | **Implemented**: `src/web/icons/` mirrors `icons.js`; `src/web/file-icons/` mirrors `file-icons.js`                                                                                                                                                                                 |
| Command palette                                             | Yes             | **Implemented**; `Ctrl/⌘ K`, `/`, local filter                                                                                                                                                                                                                                      |
| Issues, console view                                        | Yes             | **Implemented**: `.console-rail`, `.crow`, `.con__sect`; both state counts, title count, ten rows then `Load more`; the record pane's thread, reply, facts and the **Linked** row (0071); the rail behind `Filters` below 1180                                                      |
| Issue schedule and subtasks (0093, 0094)                    | Yes             | **Implemented**: Priority, Dates, Parent and Subtasks rows after Milestone; priority is a word ranked by weight, a date reads as the day, and a parent counts its children (`1 of 2` closed); the new and edit forms carry the same four fields                                     |
| Issue files (0095)                                          | Yes             | **Implemented**: a Files block below the facts, one row per upload with name, size, uploader, date and a remove control; a multipart upload form that works with the script absent                                                                                                  |
| Console change feed (0096)                                  | Yes             | **Implemented**: the page carries `data-live-at`, one SSE stream per tab answers on `/issues/live`, and a moved revision reloads once or reveals the notice when a draft is on screen; the notice never discards typing                                                             |
| Board, backlog, issues and Gantt (0097)                     | Mock            | **Decided, not built**: one switcher over four views of the same list, one filter rail and one record pane; the URL is the state (`?view=board                                                                                                                                      | backlog | issues | gantt`, `issues`default); drawn in`console-views.html`, which the framework classes `.view-switch`, `.view___`, `.gantt_`and`.vrow` come from. A calendar is not one of the four |
| Pull requests, console view                                 | Yes             | **Implemented**: `console--thread` like the issues console (0071 moved both onto the even split), `.con__sect`, both state counts, title count and the same `Load more` footer; the rail behind `Filters` below 1180                                                                |
| File browsing, console view                                 | Yes             | **Implemented**: listing, code, blame or editor in the middle; new file, upload, rename and delete in that view                                                                                                                                                                     |
| Row density                                                 | Dense only      | **Removed**: the switch, its cookie and the `data-density` rules are gone; the framework's 36px rows are the only height                                                                                                                                                            |
| Repository overview                                         | Yes             | **Implemented**: page head, the head commit's checks, commit card, tree list, README card, facts rail                                                                                                                                                                               |
| Home / repository list                                      | Yes             | **Implemented**: page head, then one card of rows, each one line — the description sits on the name's line and ellipsises, so every row is the same height                                                                                                                          |
| Repository visibility                                       | Yes             | **Implemented** (0073, 0075): `VisibilityPill` everywhere a repository is listed, four radios on create and in settings, `visibility` and `private` both answered on the wire; `organisation` is what `private: true` always meant, and the owner is a member of its own repository |
| Issue / pull detail                                         | Yes             | **Implemented** in the console pane — the record, its facts and commands, its thread, the reply. `/issues/:n` and `/pull/:n` are 303s to `?selected=n`: there is no second rendering left to drift                                                                                  |
| Markdown writing                                            | Yes             | **Implemented**: `.md-editor` toolbar + Write/Preview; preview uses the stored-comment renderer                                                                                                                                                                                     |
| Documentation site                                          | Yes             | **Implemented**: rail of groups, article card, prose measure and the table skin                                                                                                                                                                                                     |
| Settings (account)                                          | Yes             | **Implemented**: the Account/Access/Danger rail (a `Filters` disclosure below 900px), ruled page head, cards, `.field`/`.input`; the Delete account page the Danger item opens                                                                                                      |
| Settings (repository)                                       | Yes             | **Implemented**: details, record, mirror, protection, webhooks and deletion as cards                                                                                                                                                                                                |
| Settings (group)                                            | Yes             | **Implemented**: profile, avatar, membership, hooks and deletion as cards                                                                                                                                                                                                           |
| Approval rules, proposals                                   | Yes             | **Implemented**: cards; the rule editors use the framework's field rhythm                                                                                                                                                                                                           |
| Profile                                                     | Yes             | **Implemented**: `.profile` — the person as a column; open pulls and issues, then repositories, in `profile__main`                                                                                                                                                                  |
| Admin console                                               | Yes             | **Implemented**: the framework's `.stats` strip, tables and cards                                                                                                                                                                                                                   |
| Admin identity                                              | Yes             | **Implemented**: providers and recovery as cards                                                                                                                                                                                                                                    |
| Search, notifications                                       | Yes             | **Implemented**: three cards of rows each                                                                                                                                                                                                                                           |
| Groups, teams, releases, runs, webhooks, branches           | Yes             | **Implemented**: page head, card, rows, buttons                                                                                                                                                                                                                                     |
| Board tables (audit, runs, admin, group issues, dashboard)  | Yes             | **Implemented**: `.table` in a card; `col-*`/`drop-*` markers now hang off `.table`                                                                                                                                                                                                 |
| Diffs (commit, pull request, changed files)                 | Yes             | **Implemented**: `parseUnifiedDiff` → `.diffhead` + `.diffline` per line                                                                                                                                                                                                            |
| Per-pane error states                                       | Yes             | **Implemented**: each console pane names what it could not read and offers a retry                                                                                                                                                                                                  |
| Unread dot in the header                                    | Yes             | **Implemented**: one unread read per request beside the avatar hash                                                                                                                                                                                                                 |
| Menus (clone, create, account)                              | Yes             | **Implemented**: one `.menu` `<details>`; the same trigger, panel, 44px items and active row in all three places                                                                                                                                                                    |
| Code browser (tree, blob, blame, diff)                      | Yes             | **Implemented**: extension-coloured file icons and token colours in the code pane                                                                                                                                                                                                   |
| Creation forms (new issue, repo, pull, release, group, ref) | Yes             | **Implemented**: `FormPage` — page head above, card of `.field`s below; file upload adds the `.upload` zone and list                                                                                                                                                                |
| Destructive actions                                         | Yes             | **Implemented**: quiet named row actions; each opens `ConfirmPage` and the POST refuses without `confirm=1`                                                                                                                                                                         |
| Sign-in                                                     | Closed surface  | **Implemented**; the approved original, yellow primary and method glyphs, now with a one-time code form and no development sign-in (0074)                                                                                                                                           |

So: the system _and_ the page layouts are in the app. Every surface listed above is built
from the framework's own components — the shell with a context's tabs in the black strip,
`.desk`/`.rail`/`.card`/`.list`/`.table`/`.facts`/`.form` for the pages, and the framework's
buttons, fields, pills, checks and avatars. What remains below is behaviour the framework
specifies but the product does not yet offer, or a piece that needs a decision, not markup
that has drifted.

## Gaps that matter most

1. **Icons** — the product's TypeScript mirrors (`src/web/icons/` for Lucide and
   `src/web/file-icons/` for file types) are held to the design libraries by test, so a
   missing or redrawn glyph fails the suite. Every glyph now goes through `Icon`,
   `FileIcon` or `FolderIcon`: the check marks, the merge requirements and the sign-in
   arrows were the last characters pretending to be draws.
2. **The mocks describe more console than the product renders — and no more than the
   substrate can answer.** A structural audit of `mocks/console-*.html` against
   `src/web/console/` found the frame in agreement — bar, tabs, list, foot — and sorted
   the differences into two kinds:
   - **Paid since the audit.** The _Branch / Branches_ rail group (one `ListRefs`), the
     _Blame_ side section (the bounded first-parent walk in `src/api/v3/blame.ts` already
     answers it), the palette's _Issues_ / _Pull requests_ group (records the page already
     holds, moved into the panel so the existing local filter serves them), _Find in
     file_, which is a field at the end of the code tab strip rather than a tab — a tab
     would navigate away from the lines it searches — and the record pane's _Conversation_,
     which is now the thread itself (`console--thread`): body, comments and the reply, in
     the pane, so the record's own page is no longer the only place to read or answer it.
   - **Paid by 0071: _Linked_.** The row was owed because a list drawn from every issue and
     pull body is a scan. It is not drawn that way: a reference (`#42`, `owner/repo#42`) is
     recorded when the body or comment is written, in the same transaction, and the pane
     reads one indexed row set. Editing or deleting the text takes its references with it.
     A reference to a repository the viewer may read is drawn with its title and state pill,
     open included; one they may not read is not answered at all (0090). _Related_ is gone
     from the code and blame side sections: a path is not text, so
     there is nothing to record on write, and a section that can only ever say "nothing
     references this path" is furniture.
   - **Removed, because the substrate cannot answer them.** _Touching this file_ — the
     commits that touched a path — is now _Last touched_, the distinct commits blame
     attributes to the file, newest first. `ListCommits` takes a `commit_id`, a `limit` and
     a `page_token` (`proto/enroute/api/v1alpha1/object.proto`) and has no path filter, so a
     path history means walking the branch and diffing every commit against its parent — the
     code scan the roadmap already names as a weakness. The _Search_ tab on the issues and
     pulls consoles, including the issues console underneath the palette overlay: neither
     list has a search of its own, and issue search scans rather than indexes, so a tab that
     implies an instant filter promises a performance the product cannot keep.
3. **Mocks corrected against the product, and the one debt paid.** A whole-product audit
   found three surface mocks drawing what Korrekt cannot answer.
   - `repo.html` no longer prints a last-commit message and an age on every tree row —
     `ListCommits` has no path filter, the same reason STATUS removed _Touching this file_ —
     and its **Languages** block is gone: a language mix needs a scan the product does not
     run. Topics stay, because they are stored and rendered.
   - `profile.html` no longer draws **Pinned** or **contribution activity**. A pinned set is
     a per-person preference and a contribution graph is an aggregate over every actor's
     history; neither is state the product keeps. The person's fields (bio, location, site,
     pronouns), the follow action and their open work stay.
   - `settings.html` **kept** its Active tokens table and its page-head **Create token** as
     owed product work rather than mock drift, and that debt is now paid (0067). A personal
     access token is an opaque registry row with a name, scopes, an expiry and a last-used
     stamp, so the page draws the table the mock asked for, revokes a single row, and puts
     the one primary in the head. The plaintext is shown once, at creation; the store keeps
     only its hash. The mock's **Revoked tokens** table is drawn from the same rows.
4. **Visual QA** — the structural half is the table below; the half that needs eyes is
   [`QA.md`](QA.md), a card per sitting, both themes, exact addresses. A mismatch found there is a
   product bug unless it needs a new component; a new component lands in the framework
   first, with a mock. Verified so far in light and dusk: the palette (places, the page's
   own records group, filtering that hides an emptied group), the code pane with find
   (match wash, current-match rule, the `n of m` count), menus, label chips, the upload
   zone and the binary/image blob notice, the diff gutter on both washes, and a
   milestone's progress bar. Not verified by the audit: anything that needs a rendered
   pixel — see `QA.md`.

One thing is deliberately outside the framework and is not drift: the **sign-in**
(`mocks/login.html` carries its own stylesheet — STATUS calls it a closed surface). The
header and clone menus are now the framework's `.menu`, demonstrated in
`mocks/components.html` and `mocks/menu.html`.

## The page-by-page audit

Every page route in `src/web` against its mock, or — where there is no mock — against
`components.html`. "Agrees" means the shell, the page head, the cards, the rails, the
console frame, the empty states and the class names are the framework's. A **fixed** row
names which side moved: the product where the mock asked for state the substrate can
answer, the mock where it asked for state nothing keeps.

| Surface                                                                   | Mock                                                     | Verdict   | What changed                                                                                                                                                                                               |
| ------------------------------------------------------------------------- | -------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home, repository list                                                     | none                                                     | agrees    | Page head and one card of rows                                                                                                                                                                             |
| Explore, search, notifications                                            | none                                                     | agrees    | Three cards of rows; `.page__head`, `.list`, `.table`                                                                                                                                                      |
| Sign-in                                                                   | `login.html`                                             | closed    | Both: the emailed-code method and the development form are gone (0074); the page leads with the passkey, then the one-time code form. Its own stylesheet is still the approved original for chrome         |
| Repository overview                                                       | `repo.html`                                              | **fixed** | Product: the head commit's checks chip. Mock: no Fork (0049), no duplicate latest-release pill. Both: the facts follow the content once the desk is one column (1180 for `desk--two`, 900 for a rail desk) |
| Ref list, compare                                                         | none                                                     | agrees    | Table or diff in a card                                                                                                                                                                                    |
| Issues console                                                            | `console-issues.html`                                    | **fixed** | Product: the `Linked` fact row (0071), drawing only what the viewer may read (0090). Both: the rail's `Filters` disclosure below 1180. Mock: the row's real markup, so the two cannot drift                |
| Pulls console                                                             | `console-pulls.html`                                     | **fixed** | Framework: `.merge-ready`/`.merge-blocked` moved in from `app.css`; the mock already used them. Both: the `Filters` rail disclosure below 1180                                                             |
| Pull record pane                                                          | `console-pull.html`                                      | **fixed** | Mock: its older `con__sect` sections became the `dl.con__facts` both record panes share, `Linked` included                                                                                                 |
| Blob, blame                                                               | `console-code.html`, `console-blame.html`                | **fixed** | Mock: the always-empty `Related` section removed — a path is not text, so there is nothing to record                                                                                                       |
| Directory                                                                 | `console-files.html`                                     | agrees    | Rail tree, `.crow--file`, New file/Upload behind write access                                                                                                                                              |
| Commits, commit                                                           | `console-commits.html`, `console-commit.html`            | **fixed** | Framework: `.diff-add`/`.diff-del` moved in from `app.css`; the mock already used them; the mock now carries the 0086 signature badge beside the sha                                                       |
| Edit file                                                                 | `console-edit.html`                                      | agrees    | File/message fields and Actions; the mock edits YAML and draws the code textarea, and a Markdown file gets the framework's `.md-editor` — the writing surface belongs to the format that has one           |
| Upload                                                                    | `console-upload.html`                                    | **fixed** | Both: dead `.upload__alert` class dropped. Framework: `.form-page` moved in from `app.css` — the mock drew it and the framework never named it                                                             |
| Command palette                                                           | `console-palette.html`                                   | **fixed** | Mock: the pane behind the overlay is marked illustrative (console-issues owns it); `Linked` aligned                                                                                                        |
| Creation forms                                                            | none                                                     | agrees    | `FormPage`: page head above, one card of `.field`s below                                                                                                                                                   |
| Labels, milestones                                                        | none                                                     | **fixed** | Dead `.filters-bar` class removed; `.cluster` was doing the work                                                                                                                                           |
| Merge queue, releases, runs                                               | none                                                     | agrees    | `.page__head`, tables and cards                                                                                                                                                                            |
| Repository settings, hooks, mirror, protection                            | `settings.html` shape, `settings-repository-access.html` | agrees    | Cards under one rail; destructive actions in their own card                                                                                                                                                |
| Destructive confirmations                                                 | `confirm.html`, `danger.html`                            | agrees    | Quiet row action, solid red confirmation, quiet way back                                                                                                                                                   |
| Profile                                                                   | `profile.html`                                           | **fixed** | Product: open pulls and issues cards. Mock: no Sponsor, no `profile__reach` (nothing stores either)                                                                                                        |
| Signing keys                                                              | `settings-keys.html`                                     | new       | Two cards, one per format: an armored block is a textarea, an SSH key is one line plus a title (0086)                                                                                                      |
| Blocked people                                                            | `settings.html` shape                                    | agrees    | One card of rows plus an add form, and a quiet Unblock per row (0087); the profile carries Block beside Follow                                                                                             |
| Account settings                                                          | `settings.html`                                          | **fixed** | Product: the Account/Access/Danger rail, and a Delete account page. Mock: no SSH keys or Applications (0019, no app registry), quiet Revoke                                                                |
| Group list, group, teams, team, group settings, group issues, group audit | none                                                     | agrees    | Page head, cards, rails, `.table`                                                                                                                                                                          |
| Dependencies on an issue                                                  | `console-issues.html`                                    | agrees    | Blocked by/Blocking as fact rows, add and remove beside the list; the add form is one + until it is opened                                                                                                 |
| Reactions on a record                                                     | `console-issues.html`, `console-pulls.html`              | agrees    | One chip per content with its count; the chip toggles the reader's own, and comments keep counts only (0089)                                                                                               |
| Projects list, project board                                              | `board.html`                                             | new       | The lane strip and its cards are the framework's `.board`, added with the mock; a card's move and remove are one plain form, so the board works without JavaScript                                         |
| Organisation boards                                                       | `board.html`                                             | agrees    | The same two pages with the owner changed: a card prints its repository and the add form asks for one (0088)                                                                                               |
| Admin, admin identity, diagnostics, audit, revocations, maintenance       | none                                                     | **fixed** | Framework: `.table-scroll` moved in from `app.css` — the product used a wrapper the framework never named                                                                                                  |
| Documentation site                                                        | none                                                     | **fixed** | Product: the `Contents` disclosure that keeps the rail reachable below 900px (0063 shape)                                                                                                                  |
| Status, terms, security, errors                                           | none                                                     | agrees    | `.page`, `.notice`, `.confirm`, `.empty`                                                                                                                                                                   |

## Narrow widths

Reasoned from the framework's own media queries and checked in the rendered routes, not
looked at in a browser. The human pass is `QA.md`.

| Width | What the framework does                                                                                                                                                                                                                  | What the audit changed                                                                                                                                                                                                                                                                                                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1280  | Everything shows: 248/244 rail, fluid middle, 300/380 facts and record                                                                                                                                                                   | Nothing                                                                                                                                                                                                                                                                                                                                                                                             |
| 1180  | A three-column `.desk` keeps its rail and loses its facts; a two-column desk is one column, so its facts follow the content; a console's record pane collapses, and `console--thread` keeps list and record by dropping the rail instead | Framework + product: the thread rail vanished with the filters on it. It is now the bar's `Filters` disclosure (the desk's checkbox and label), and the rail returns as wrapped rows of links in a capped strip under the bar, above the list, without taking the record's column. The bar wraps by its own rule, because its column is half the window. `.desk--two`'s facts return at this width. |
| 900   | Desks are one column and their facts follow the content; a filter desk's rail becomes the `Filters`/`Contents` disclosure; a console with a selected record shows the record and the back link                                           | Product: the disclosure was missing from settings and docs, so the rail vanished with the navigation on it. Framework: `.desk > .desk__facts` stopped being `display: none` here.                                                                                                                                                                                                                   |
| 720   | Masthead narrows: the wordmark becomes the K, the scope pill truncates, search folds into the palette; a repository's facts sit below the content                                                                                        | Nothing in this pass; the console rule that lived here never applied (a media query adds no specificity, so it lost to the component it meant to change)                                                                                                                                                                                                                                            |
| 640   | The console bar grows and wraps; a row drops its byline; the footer drops the slice and the repository                                                                                                                                   | Framework + product: `.console-bar__repo`, `.crow-byline` and `.console-foot__extra` exist so a narrow rule can drop exactly the part that costs room                                                                                                                                                                                                                                               |
| 480   | The scope keeps the leaf and drops the owner and its slash; the palette button goes; a page head's actions sit under the title                                                                                                           | Framework: `.context__sep`/`.context__name` hide together, `.context__leaf` ellipsizes, `.scope` gets a max-width, `.btn--count` stops reserving 7.25rem                                                                                                                                                                                                                                            |
| 375   | Card tables scroll inside the card instead of being clipped; the console rail is behind `Filters` and the repository's facts sit below the README                                                                                        | Framework: `.card__body--tight` gains `overflow-x: auto`, and `.table-scroll` is the framework's                                                                                                                                                                                                                                                                                                    |

Nothing in the sweep hides a control without another way to reach its content: a hidden rail
has the disclosure (the console thread's rail included), a hidden list has the back link, a
hidden facts column returns in the one-column stack, a clipped table scrolls, and a hidden
search has the palette button (which itself goes only where there is no keyboard).

The 640 and 480 rules were added after a human pass measured the console and masthead at
375×800: the bar's cluster stacked into three lines, the row's byline left the title ten
characters, the footer pushed `Load more` past its overflow, and the scope collapsed to a
lone slash. `QA.md` names the four checks; the pixels there are re-measured by hand.

## Next step

The audit is closed; what remains is the human half — [`QA.md`](QA.md). If it finds a
mismatch that needs a new component, the component lands here first, with a mock, and the
page follows.
