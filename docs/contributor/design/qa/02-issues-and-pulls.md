# 2 — Issues and pull requests

**Time:** about ten minutes. This is the card that catches the most, if you only do one.

**Routes:** `/{owner}/{repo}/issues`, then `?selected=<n>`, then `/{owner}/{repo}/pulls`.

- [ ] **The issues console.** Left rail (state, labels, reporter), 36px rows, the record
      pane on the right: the issue, its facts and actions, its thread, the reply.
      Wrong if: rows are 40px or taller; a row prints a full sentence age instead of `14h`;
      the reply is not in the pane; one pane failing blanks the others.
- [ ] **Open a record (`?selected=<n>`).** The `Linked` facts sit under the record's own
      facts: `#n` in mono, the target's title in muted.
      Wrong if: a reference to a repository the viewer cannot read is drawn at all; a
      readable cross-repository reference is drawn without its title; a linked record's
      state is plain text or missing when open — it is the state pill, open included; the
      record lists a reference to itself.
- [ ] **The pulls console.** Same frame, same even split, plus the review form, the checks
      list and the merge gate.
      Wrong if: the gate sentence is not green or red by state; the record is a page again
      instead of a pane.
- [ ] **A review thread.** A line comment and its replies read as one act, with its anchor
      (`src/hooks/reasons.ts:9-12` for a range) on the first comment only. Resolve it: the
      badge appears, `Reopen` replaces `Resolve`, and the thread stays where it was.
      Wrong if: replies read as separate comments at the top level; a reply repeats the
      anchor; the resolve control sits on a reply instead of the thread; a reader sees the
      control at all.
- [ ] **A branch that requires resolved threads.** Under Settings, Branches, tick _Require
      every review thread resolved_ and save. The pull console's Requirements list carries
      _All review threads resolved_ — `0 of 1 thread resolved` while a thread is open — and
      the Merge fact says `1 review thread is unresolved: src/hooks/reasons.ts:9`. Resolve
      it: the row is met and the merge box turns green.
      Wrong if: the row counts approvals; the sentence does not name an anchor; resolving a
      thread leaves the refusal; a pull with no threads shows an unmet row.

- [ ] **A suggested change.** On a line of the pull's diff, comment with a ```suggestion block.
      The proposal draws under the words inside the thread, numbered from the anchor, with
      `Apply suggestion`; apply it and the file on the head branch holds the replacement as
      one new commit. Sign in as a reader: the proposal is there and no control is.
      Wrong if: the fence is printed as a code block instead of drawn as the proposal; the
      proposal sits outside the thread or above the words; the apply control is offered to a
      reader; a refused apply (a file that is gone, a range past the end) says nothing.

- [ ] **Both consoles, at a glance.** The state counts in the tabs and in the rail agree,
      and the footer says how many of the list are shown.
      Wrong if: the two counts disagree; `Load more` is missing when there are more rows; the
      foot puts a count beside the selected record, which can be a record the list excludes.

- [ ] **Another writer's change.** Open the issues console in two tabs and close an issue in
      one. The other tab reloads itself once. With text typed in its reply box, it raises the
      "out of date" row and keeps the text; the button reloads. The pull console and a board
      carry the same feed (0098), so a stale tab of either says so too.
      Wrong if: a tab sits on a page the server has moved past; a reload throws away a
      draft; one write reloads a tab twice.

- [ ] **A file on a comment.** Reply with a file chosen in the reply's `Files` field. The
      comment appears with the file under its words, the name links to the bytes, and a
      writer has `Remove` beside it. Empty the text and attach a file: the page says the
      body is required rather than posting a comment with nothing to read.
      Wrong if: the file lands in the record's `Files` block instead of the comment; a
      failed upload loses the words; a long file name pushes the remove control out of the
      pane.

The demo data's branches all sit behind their base, so every open pull reads _behind the base
branch_: the red sentence is what you can see out of the box, and the green one needs a branch
that is genuinely ahead.

**Done when** both consoles read and answer in the pane, in both themes.

**Stop here.** Next sitting: [3 — Code and commits](03-code-and-commits.md).
