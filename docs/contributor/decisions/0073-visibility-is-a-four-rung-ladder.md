# 0073 — Visibility is a four-rung ladder, not a boolean

- **Status:** Accepted; amended by [0075](0075-the-owner-is-a-member.md) for a repository a
  person owns
- **Date:** 2026-11-23

## Context

A repository record has carried `private: boolean` since the beginning. It answered one
question — "may the owning group read this?" — and `canRead` was three lines: a writer
sees it, a non-private repository is everyone's, and otherwise the group's readers and the
repository's team grants decide.

Two things that answer cannot express are already in the product: a deployment whose
people are all colleagues (internal), and a repository that should not be readable by a
whole group but only by the teams it was granted to (a narrower private than the boolean's).
The UI made the gap visible: the pill said Public or Private, the settings page offered a
checkbox, and `repositoryJson` answered `visibility: "private" | "public"` as a derivative
of the boolean, so the field GitHub uses for the question was a restatement of another one.

## Decision

A repository's visibility is one of four rungs, narrowest last:

| Rung           | Who may read it                                                            |
| -------------- | -------------------------------------------------------------------------- |
| `public`       | Anyone, signed in or not.                                                  |
| `internal`     | Anyone signed in to this instance.                                         |
| `organisation` | Members of the owning group (its readers and writers), plus team grants.   |
| `private`      | Writers of the owning group, and the people the repository was granted to. |

- **`organisation` is what `private: true` meant.** A record written before this decision
  is read through `visibilityOf`, which answers `organisation` for `private: true` and
  `public` for `private: false`. An upgrade changes nobody's access in either direction,
  and a record with neither field is `organisation`: metadata that cannot vouch for a
  repository closes it rather than opens it.
- **The boolean is answered, not stored as truth.** `visibility` is the record. Writes set
  both, with `private` derived (`visibility !== "public"`), so a client — or a rollback to
  the previous release — that reads only the boolean still gets the honest answer.
- **The wire carries both.** `repositoryJson` answers `visibility` with the rung and
  `private` with the boolean. GitHub's own ladder has three rungs; `organisation` is this
  forge's, and a client that validates the enum is reading display data, not asking a
  question that changes access.
- **Requests speak both.** `POST`/`PATCH` accept `visibility`, or `private` for a client
  written before the ladder (`true` is `organisation`). An unknown value is ignored, not
  guessed: a create keeps its default and an edit keeps what the repository has.
- **The filter reads a rung.** `?visibility=` matches the named rung; `all` is every rung
  the caller may read; an unknown value reads as `all` rather than as an empty list.
- **A new repository starts at `organisation`.** It is closed to the street and open to
  the group it belongs to, which is what an unchecked "Private" box used to mean at the
  API and, since the form always sent the boolean explicitly, _not_ what the web form did.
- **An import keeps the source's reach.** GitHub sends `visibility`; when it does not, a
  private source becomes `private`, the rung that grants the fewest people access. An
  import must not widen what the source kept shut, even though Korrekt's `private` reaches
  the group's maintainers rather than a collaborator list it did not import.

## Consequences

- `canRead` is a switch over the ladder instead of an `if (!private) return true`. The
  callers (`visibleGroup`, the shell's scope list, the API's anonymous gate, the hook
  authorizer, GraphQL's `isPrivate`) ask `visibilityOf` once, so there is one place the
  answer is decided.
- `private` survives on the record as a compatibility answer. Nothing new should read it;
  `visibilityOf` is the only reader.
- The pill is one component, `VisibilityPill`: four words, four hues, drawn everywhere a
  repository is listed, so no surface can disagree about what a repository's reach is.
- `tests/access.test.ts` pins the ladder per caller (anonymous, signed in, in the group,
  able to write it) and the legacy mapping. `tests/api.test.ts` pins the wire, the create
  form and the settings round trip.
