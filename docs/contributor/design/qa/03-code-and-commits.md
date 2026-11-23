# 3 — Code and commits

**Time:** about ten minutes. **Routes:** one repository's `/blob/main/<file>`,
`/tree/main` (then a directory), `/commits/main`, `/commit/<sha>`, `/blame/main/<file>`.

- [ ] **A file (`/blob`).** The code pane, the gutter, line numbers, the file's icon in its
      type colour.
      Wrong if: line numbers vanish on the add/delete washes; a file icon takes the page's
      colour instead of its type's.
- [ ] **The tree (`/tree`).** The rail tree, `.crow--file` rows, New file and Upload only
      when you have write access.
      Wrong if: the tree repeats the repository name from the masthead; Upload appears without
      a push permission.
- [ ] **Commits (`/commits/main`).** Dense rows, the ref rail.
      Wrong if: a row wraps; the sha is not mono.
- [ ] **One commit (`/commit/<sha>`).** The changed-file list in the rail, the diff in the
      middle, `+n`/`−n` counts.
      Wrong if: the counts are not state colours; the diff has no gutter.
- [ ] **Blame (`/blame`).** The blame column, the code, author grouping.
      Wrong if: the blame column jitters between lines.

**Done when** all five addresses look right in both themes.

**Stop here.** Next sitting: [4 — Writing files](04-writing-files.md).
