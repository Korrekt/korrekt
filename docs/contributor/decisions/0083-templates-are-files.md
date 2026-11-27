# 0083 — Templates are the repository's own files at GitHub's paths

- **Status:** Accepted; the "one directory" clause is superseded by
  [0104](./0104-gitlab-template-paths.md)
- **Date:** 2026-11-25

## Context

Neither GitHub nor Forgejo opens a blank form when the repository says otherwise:
`.github/ISSUE_TEMPLATE/*.md` offers a picker, and `.github/PULL_REQUEST_TEMPLATE.md`
prefills the description. A team that migrates arrives with those files and expects them
to keep working; Korrekt read none of them.

Forgejo also knows `.gitea/`, but this forge presents as GitHub Enterprise Server, and
supporting a second directory would mean deciding which wins when both exist for no gain.

## Decision

Read GitHub's paths from the repository's default branch:

- **`.github/ISSUE_TEMPLATE/*.md`** (and `.markdown`) is the picker. `name`, `about`,
  `title` and `labels` are read from the front matter; the file name is the value the
  picker submits, and the body after the front matter prefills the editor.
- **`.github/pull_request_template.md`** (case-insensitive) prefills the pull body. There
  is one, so there is no picker.
- The picker is a **GET form** (`/issues/new?template=<file>`): choosing a template
  reloads the page with its body and costs no write, so the back button works and the
  form can be shared as a link.
- Reading is **best effort**. No templates, an unreadable tree, a store that will not
  answer — all are "no templates". A repository with a huge template file is capped at
  64 KiB; a larger one is skipped rather than half-read.
- The `.gitea/` spelling is not read. A repository migrating from Forgejo copies its
  templates to `.github/` once, or opens blank forms.

## Consequences

- A template's `labels` and `title` arrive prefilled in the form, which is what GitHub's
  own flow does; the author can still change them before submitting.
- Templates are read from the default branch, not the base of a pull, because the form
  exists before the base is chosen.
- Nothing is cached: the tree listing is one read per form open, and it is the same call
  the repository page already makes.
