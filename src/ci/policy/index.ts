/**
 * The per-repository CI push policy (0046).
 *
 * A capability may push, but "may push" is not "may push anywhere". The policy is the
 * place a project says "jobs on `main` may publish `pages`; jobs elsewhere may not", and it
 * is consulted by `pre_receive` — so a CI push still meets branch protection first and the
 * policy second. There is no path around either.
 *
 * A repository with no policy is deny-all. That is the only safe default: an empty policy
 * that allowed pushes would make "CI is not configured" indistinguishable from "CI may
 * write anywhere", and the second is exactly what a leaked build credential wants.
 *
 * Storage is the `ci_push_policy` table from migration 0004. The rule list is one small
 * document read as a whole on a push, which is why it is not a second table to join.
 */

export * from "./shared";
export * from "./store";
