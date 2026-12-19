# Contributing

The policy is three lines, and it is the same one the README opens with:

- **It has tests.** The behaviour a change introduces or fixes is covered by a test
  that would fail without it.
- **It was reviewed.** Someone read the diff and the reasoning and will put their name
  on it.
- **It is in scope.** It belongs in a forge. "What it deliberately does not do" in the
  README is a list of decisions, not a list of gaps.

Who wrote the patch does not matter. A human, a machine, or both: the compiler and the
tests do not ask, and neither do we.

Open a pull request against `main`.

## Before you open one

The toolchain is Bun 1.4.5. `bun.lock` is the one lockfile; npm, pnpm, yarn and Node
are not used.

```sh
bun install
bun test            # must pass
bun check           # tsc --noEmit, built in
bun lint            # the 300-line budget and the attribution rule
bun fmt             # must leave no diff
```

Those four commands are what CI runs on every pull request. `docker compose up -d`
brings up the development stack at `http://github.localhost` when you want to try the
change in the product; the tests do not need it.

## Rules that change a patch's shape

- **The decisions are binding.** Read `docs/contributor/decisions/` before changing a
  behaviour one of them covers. Changing a decision means a new numbered record that
  supersedes the old one, never an edit to the old record and never a comment that
  disagrees with it.
- **No tracked text file over 300 lines.** Migrations, `proto/` and the design mocks
  are exempt because their length is their format. Split by responsibility, not by
  line number.
- **Comments explain why.** Not what the code does.
- **No AI credit anywhere.** No co-author, sign-off or generated-with line, no bot
  mention, in a commit message, a comment, a doc or a pull request description. A tool
  is not an author. `.githooks/commit-msg` and `bun lint` refuse it.
- **Design lands in `docs/contributor/design/` first**, as a mock, in the same change
  as the markup that uses it.
- **Conventional commits** (`feat`, `fix`, `docs`, `chore`, `test`), with a body that
  gives the reasoning and the trade-off rather than restating the diff.

`AGENTS.md` and `docs/contributor/development.md` are the long form.

## License

MIT. By opening a pull request you agree your contribution is licensed under it.
