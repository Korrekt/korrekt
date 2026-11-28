# 0104 — GitLab's template paths are read when GitHub's are absent

- **Status:** Accepted
- **Date:** 2026-11-27
- **Supersedes:** the "one directory" clause of [0083](./0083-templates-are-files.md)

## Context

[0083](./0083-templates-are-files.md) reads `.github/ISSUE_TEMPLATE/*.md` and
`.github/pull_request_template.md`, and refused `.gitea/` with a reason that was true at the
time: a second directory means deciding which wins when both exist, for no gain.

The gain has since changed for one case. A GitLab team arrives with
`.gitlab/issue_templates/*.md` and `.gitlab/merge_request_templates/*.md`; those files are
GitLab's own equivalent of the two GitHub paths, and a migration that has to move them is a
migration with a step nobody documented. The roadmap lists "GitLab-style issue/MR templates"
among the reasons a team is not ready to replace GitLab, so it is worth one paragraph of
precedence rather than a surprise.

## Decision

- **GitHub's paths are read first, and win outright.** A repository that has
  `.github/ISSUE_TEMPLATE/*` shows that picker and nothing else; a repository with
  `.github/pull_request_template.md` prefills from it and nothing else. One repository never
  shows a picker assembled from two directories.
- **GitLab's paths are read only when GitHub's are absent**:
  `.gitlab/issue_templates/*.md|.markdown` for the issue picker, and the first template in
  name order from `.gitlab/merge_request_templates/` for the pull body. The picker, the
  front matter and the 64 KiB cap are 0083's, unchanged — a GitLab template is read by the
  same code that reads a GitHub one.
- **GitLab's front matter is ignored, not errored over.** GitLab templates are usually
  plain Markdown with no `---` block; `parseFrontMatter` already treats such a file as all
  body, and a file that does carry front matter has its `name`/`about`/`title`/`labels` read
  the same way.
- **`.gitea/` is still not read.** The reasoning stands: Forgejo repositories are imported
  by the one-way importer ([0068](./0068-import-is-one-way-and-resumable.md)), which carries their
  templates with the rest.

## Consequences

- A GitLab repository's templates work the day it is pushed, with no edit and no setting.
- The precedence is one sentence in `issueTemplates` and one in `pullRequestBody`, which is
  what makes it checkable: both are covered by a test that gives a repository both layouts
  and asserts the GitHub one wins.
- A team that keeps both layouts and wants the GitLab one deletes the GitHub one. Nothing
  guesses from a setting, because there is no setting to guess from.
- The roadmap's GitLab gap for templates closes; what is left in that list is decisions
  (SSH, LFS, forks, squash-only) rather than missing code.
