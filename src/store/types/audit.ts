/** The audit log (D36) and the mail outbox (D37). */

import type { Versioned } from "./core";

/**
 * Everything the audit log (D36) records. A closed set on purpose: a typo in an action
 * name would make a record unfindable, so the compiler checks every call site instead.
 */
export const AUDIT_ACTIONS = [
  "session.login",
  "session.logout",
  "session.revoke",
  "session.settings",
  "device.approve",
  "token.create",
  "token.revoke",
  "profile.avatar",
  "profile.delete",
  "profile.home",
  "email.add",
  "email.verify",
  "user.follow",
  "user.block",
  "passkey.register",
  "passkey.delete",
  "signing_key.add",
  "signing_key.remove",
  "identity.link",
  "identity.provider",
  "identity.settings",
  "identity.email_code",
  "identity.recovery",
  "identity.sign_in_code",
  "account.create",
  "repo.create",
  "repo.update",
  "repo.delete",
  "repo.icon",
  "protection.update",
  "protection.delete",
  "approval_rules.update",
  "approval_rules.delete",
  "pull.merge",
  "review.submit",
  "review.dismiss",
  "review.thread",
  "review.suggestion",
  "issue.delete",
  "issue.lock",
  "issue.status",
  "issue.dependency",
  "issue.attachment",
  "comment.attachment",
  "issue.parent",
  "project.create",
  "project.update",
  "project.delete",
  "project.card",
  "reaction.add",
  "reaction.remove",
  "issue.close",
  "group.create",
  "group.update",
  "group.membership",
  "group.delete",
  "team.create",
  "team.update",
  "team.delete",
  "team.membership",
  "team.repositories",
  "collaborator.update",
  "collaborator.delete",
  "webhook.create",
  "webhook.update",
  "webhook.delete",
  "webhook.redeliver",
  "mirror.update",
  "mirror.fetch",
  "mirror.push",
  "run.create",
  "run.cancel",
  "admin.revoke",
  "import.repository",
  "import.record",
] as const;

/**
 * Every action the log can hold.
 *
 * Derived from the list rather than written twice: the audit page offers these as filters,
 * and a hardcoded second copy is how half the actions end up unfilterable.
 */
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
/**
 * One audit record. Immutable, append-only, never rewritten: `version` is always 1.
 *
 * `detail` holds primitives only and never a credential — `recordAudit` drops any key
 * that looks like one, because an audit log that leaks a token is worse than none.
 */
export interface AuditRecord extends Versioned {
  version: 1;
  at: number;
  actor: { sub: string; login: string };
  action: AuditAction;
  /** Repository or group key; empty for instance-wide actions. */
  scope: string;
  /** What was acted on, in a form a person can read: `octocat/korrekt#12`. */
  target: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, string | number | boolean>;
}

/**
 * One queued message (D37). The queue is drained by the single writer, so an attempt has
 * no concurrency to reason about; `nextAttemptAt` is what makes a backoff observable.
 */
export interface OutboxRecord extends Versioned {
  to: string;
  from: string;
  subject: string;
  text: string;
  html?: string;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  status: "queued" | "sent" | "failed";
  lastError?: string;
  sentAt?: number;
  /** What this message is about, so the delivery log reads like a sentence. */
  about?: string;
}
