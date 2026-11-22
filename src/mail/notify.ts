/**
 * Turning an in-app notification into an email (D37).
 *
 * The rules are deliberately conservative:
 *
 * - Email is off unless the person turned it on, and then off again per reason unless they
 *   opted in. A forge that starts mailing everyone on install is a forge people mute.
 * - The address comes from the profile row written at first sign-in; Korrekt never guesses
 *   one from a login.
 * - One message per recipient per event. Coalescing by subject is a later refinement: a
 *   wrong merge of two different conversations is worse than two messages.
 */

import type { NotificationReason, Store } from "../store/types";
import { enqueueMail } from "./outbox";

const VERBS: Record<NotificationReason, string> = {
  assign: "assigned you",
  author: "wrote",
  comment: "commented on",
  review_requested: "requested your review on",
  mention: "mentioned you in",
  state_change: "changed",
  merge: "merged",
};

export interface EmailCandidate {
  login: string;
  actor: string;
  repo: string;
  subjectType: "issue" | "pull" | "release" | "repository";
  subjectNumber?: number;
  reason: NotificationReason;
  title: string;
  url: string;
}

/**
 * The address notifications go to: the primary verified one on the account, falling back
 * to the address the IdP asserted at sign-in. Nothing unverified is ever used (D37).
 */
export async function notificationAddress(
  store: Store,
  login: string,
): Promise<string | undefined> {
  const record = await store.users.get(login);
  if (!record) return undefined;
  const primary = (record.emails ?? []).find((entry) => entry.primary && entry.verified);
  if (primary) return primary.address;
  const verified = (record.emails ?? []).find((entry) => entry.verified);
  return verified?.address ?? record.email;
}

/** Whether this person wants email for this reason, right now. */
export async function wantsEmail(
  store: Store,
  login: string,
  reason: NotificationReason,
): Promise<boolean> {
  const record = await store.users.get(login);
  if (!record) return false;
  if (!(await notificationAddress(store, login))) return false;
  const prefs = record.notificationPrefs;
  if (!prefs?.email) return false;
  // An explicit false turns a reason off; anything else inherits the master switch.
  return prefs.events?.[reason] !== false;
}

export function composeEmail(
  input: EmailCandidate,
  publicUrl: string,
): {
  subject: string;
  text: string;
} {
  const number = input.subjectNumber !== undefined ? `#${input.subjectNumber}` : input.repo;
  const verb = VERBS[input.reason] ?? "updated";
  const what = input.subjectType === "pull" ? "pull request" : input.subjectType;

  const subject = `[${input.repo}] ${input.title}`;
  const text = [
    `${input.actor} ${verb} ${what} ${number} in ${input.repo}.`,
    "",
    input.title,
    input.url,
    "",
    "—",
    `Email for this kind of event can be turned off at ${publicUrl}/settings/notifications`,
  ].join("\n");

  return { subject, text };
}

export async function queueNotificationEmail(
  store: Store,
  input: EmailCandidate,
  publicUrl: string,
  from: string,
  at: number,
): Promise<boolean> {
  if (!(await wantsEmail(store, input.login, input.reason))) return false;
  const address = await notificationAddress(store, input.login);
  if (!address) return false;

  const { subject, text } = composeEmail(input, publicUrl);
  return (
    (await enqueueMail(store, {
      to: address,
      from,
      subject,
      text,
      about: `${input.repo}${input.subjectNumber !== undefined ? `#${input.subjectNumber}` : ""}`,
      at,
    })) !== undefined
  );
}
