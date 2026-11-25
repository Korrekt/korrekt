import { iso } from "./format";

export function commitTimestamp(commit: {
  author: { timestamp?: number };
  committer: { timestamp?: number };
}): number {
  return commit.committer.timestamp ?? commit.author.timestamp ?? 0;
}

export function commitMessage(commit: { summary: string; body: string }): string {
  return commit.body ? `${commit.summary}\n\n${commit.body}` : commit.summary;
}

export function identityJson(identity: { name: string; email: string; timestamp?: number }): {
  name: string;
  email: string;
  date: string;
} {
  return {
    name: identity.name,
    email: identity.email,
    date: iso(identity.timestamp),
  };
}

export function statusOf(change: {
  oldObjectId?: string;
  newObjectId?: string;
}): "added" | "removed" | "modified" {
  if (!change.oldObjectId) return "added";
  if (!change.newObjectId) return "removed";
  return "modified";
}
