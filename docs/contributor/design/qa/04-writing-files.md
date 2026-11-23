# 4 — Writing files

**Time:** about five minutes. **Routes:** `/{owner}/{repo}/edit/main/<file>` and
`/{owner}/{repo}/new/main` (upload). Use a repository you can write to.

- [ ] **Edit.** The file name and message fields above the editor; a Markdown file opens in
      the Markdown editor, with its toolbar and Write/Preview pair; any other file is the
      plain code textarea.
      Wrong if: a `.md` file is a bare textarea; a `.ts` file grows a bold button.
- [ ] **Upload.** The dashed zone is a label for the file picker; the chosen files are a
      list; an over-limit file warns in red.
      Wrong if: the zone is decoration you cannot click; the file list is drawn as a table; the
      over-limit warning is not red.

**Done when** both pages can be used without guessing, in both themes.

**Stop here.** Next sitting: [5 — Palette and people](05-palette-and-people.md).
