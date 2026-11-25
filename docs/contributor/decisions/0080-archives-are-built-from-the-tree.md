# 0080 — Source archives are built from the tree, with a cap

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

Both Forgejo and GitHub serve a source archive at `zipball`/`tarball` (and at
`archive/<ref>.zip`), and Korrekt answered `null` for both URLs. Editors, bootstrap
scripts and "download this instead of cloning" all reach for that path.

Enroute owns objects and refs and does not build archives. The substrate it does expose is
enough: `ListTree` gives every blob path in a commit, and `GetObject` gives the bytes.

## Decision

Korrekt builds the archive itself from those two calls:

- `GET /repos/{owner}/{repo}/zipball/{ref}`, `/tarball/{ref}`, and
  `/archive/{ref}.zip` / `.tar.gz`, where a ref is a branch, a tag or a full commit id.
- Every path is prefixed with `<repo>-<short sha>/`, so unpacking gives one directory and
  two downloads of one commit hold the same paths.
- Zip entries are deflated; the tarball is ustar and gzipped. A path longer than ustar's
  100 bytes is refused with a sentence saying to use the zipball, rather than encoding a
  pax extension this writer does not implement.
- The archive is built in memory, so it is capped at 50,000 entries and 128 MiB. Past
  either, the answer is `413` and "clone instead" — a process killed by an archive build
  is worse than one that refuses legibly.
- The browser download goes through the app (`/<owner>/<repo>/archive/<ref>.zip`), because
  a session cookie on the pages host is not sent to the API host, and a private
  repository's archive must not need a token.

## Consequences

- `gh api repos/{owner}/{repo}/zipball/{ref}` and the tag payload's `zipball_url` both work.
- The zip writer grew a `deflate` option; the run-log zip keeps storing, because its text
  is small and a stored entry needs no codec.
- The repository page's Clone menu gains **Download ZIP**.
- A very large repository has no archive here. That is a limit of building in memory, and
  the refusal names it; streaming a zip from a walk is a later change if anyone needs it.
