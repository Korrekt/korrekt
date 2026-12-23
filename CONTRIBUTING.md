# Contributing

## The policy

We judge the patch, not the author:

- **It has tests.** The behaviour a change introduces or fixes is covered by a test
  that would fail without it. The hook path is security-critical; it is never exempt.
- **It was reviewed.** Someone read the diff and the reasoning and will put their name
  on it. Review is where judgement enters, and it is the only place it needs to.
- **It is in scope.** It belongs in a forge. "What it deliberately does not do" in the
  README is a list of decisions, not a list of gaps.

Meet those three and it goes in. Every other criterion is a distraction.

A human wrote it, a machine wrote it, a human and a machine argued about it — we do not
ask, because the answer does not change the result. The compiler does not care. The
tests do not care. Your users certainly do not care. What matters is whether the code
is right.

## Before you open one

Open a pull request against `main`.

The toolchain is Bun 1.5.0. `bun.lock` is the one lockfile; npm, pnpm, yarn and Node
are not used.

```sh
bun install
bun test            # must pass
bun check           # tsc --noEmit, built in
bun lint            # the 300-line budget and the attribution rule
bun fmt             # must leave no diff
```

Those commands are what CI runs on every pull request. `docker compose up -d`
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

## Why Korrekt exists

Software has never been cheaper to produce, and it has never been more thoroughly
locked up. These two facts are now incompatible, and something has to give.

### Code is free now

For most of computing history, source code was expensive because writing it
cost human hours. That constraint is gone. A model can produce a working
implementation of a routine that took a week in an afternoon. It can port a
library, write the tests, translate a codebase, or produce five candidate
designs before lunch. Code is becoming effectively infinite and effectively
free.

When a resource becomes infinite, guarding it becomes pointless. You cannot
build a moat out of sand.

### The only race that matters is innovation

If anyone can generate code, then code is not the advantage. What remains is
**the speed at which you turn an idea into something that works**. Whoever
innovates faster wins, and everyone else is renting their position from
someone faster.

That has a hard consequence: every hour spent deciding _who is allowed to
write_ is an hour not spent shipping. Every contribution rejected for its
provenance is time handed to a competitor who does not care. Gatekeeping
authorship is not rigour. It is self-harm at speed.

**This puts us directly against Forgejo.** Forgejo has moved toward asking
contributors to disclose, restrict or forgo AI assistance, treating the tool as
a suspect rather than the work as the evidence. We think that is a category
error, and a fatal one: it optimises for the comfort of the reviewer at the
expense of the thing reviewers exist to produce. A project that distrusts every
fast contribution will be out-innovated by one that merely checks them.

### Free means free

If code is free, then the features built from it should not be rescued behind a
licence key the moment they become useful.

We are against the GitLab model: ship a feature that is plainly part of running
a forge, then make it an "Ultimate" checkbox. Advanced merge-request approval
workflows are not a premium product — they are the difference between a review
process that works and one that pretends. Extensive issue fields, built-in
service-management forms, custom roles and security policies belong in the
product, in every installation, for everyone.

We are against the Grafana model, which puts OIDC group synchronisation behind
an Enterprise licence. Synchronising groups from the identity provider is not a
luxury; it is how you avoid maintaining two sources of truth about who your
colleagues are. Charging for it is charging for not having a security hole.

**Especially security.** There is no honest business case for withholding a
security control from the people who cannot afford it. A paywalled audit log,
approval rule, role model or vulnerability check is not a feature tier. It is a
liability sold to the next customer as an upgrade. If a control exists in
Korrekt, it exists for every installation, in the free build, with no seat
count and no "contact sales".

That business model is not merely outdated. It is unethical, and it depends on
the customer not noticing what it is doing. We are not going to pretend
otherwise to fit in.

### This is a manifesto, not a slogan

Korrekt is a hobby project, built in spare time, on personal hardware, at
personal expense. It is small. It is opinionated. It exists because the
alternative — a forge that distrusts fast work and charges for basic controls —
is a place we do not want to build software in.

The beliefs above are load-bearing. They are why the project exists at all.

## License

MIT. By opening a pull request you agree your contribution is licensed under it.
