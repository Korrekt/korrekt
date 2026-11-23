# 2 — Issues and pull requests

**Time:** about ten minutes. This is the card that catches the most, if you only do one.

**Routes:** `/{owner}/{repo}/issues`, then `?selected=<n>`, then `/{owner}/{repo}/pulls`.

- [ ] **The issues console.** Left rail (state, labels, reporter), 36px rows, the record
      pane on the right: the issue, its thread, the reply, the facts.
      Wrong if: rows are 40px or taller; the reply is not in the pane; one pane failing blanks
      the others.
- [ ] **Open a record (`?selected=<n>`).** The `Linked` facts sit under the record's own
      facts: `#n` in mono, the target's title in muted.
      Wrong if: a reference to another repository is drawn as a link with a title this
      repository never read; the record lists a reference to itself.
- [ ] **The pulls console.** Same frame, a wider record pane, the checks list, the merge
      gate.
      Wrong if: the gate sentence is not green or red by state; the record is a page again
      instead of a pane.
- [ ] **Both consoles, at a glance.** The state counts in the tabs and in the rail agree,
      and the footer says how many of the list are shown.
      Wrong if: the two counts disagree, or `Load more` is missing when there are more rows.

**Done when** both consoles read and answer in the pane, in both themes.

**Stop here.** Next sitting: [3 — Code and commits](03-code-and-commits.md).
