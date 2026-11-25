import { dispatchHook, type DispatchDeps } from "../../src/enroute/hooks/dispatch";
import type { PullRecord } from "../../src/store/types";
import { FIRST, MAIN, NOW, TEXT, fieldsOf, first, text } from "./fixtures";

/** The `post_receive` lines, which are where a proposal announces its pull request. */
export function postMessages(bytes: Uint8Array): string[] {
  const answer = first(fieldsOf(bytes), 3);
  if (!answer) return [];
  return (fieldsOf(answer).bytes.get(1) ?? []).map((line) => TEXT.decode(line));
}

export function judgementsOf(bytes: Uint8Array, refname: string): string {
  const answer = first(fieldsOf(bytes), 2);
  if (!answer) return "none";
  for (const judgement of fieldsOf(answer).bytes.get(1) ?? []) {
    const fields = fieldsOf(judgement);
    if (text(fields, 1) !== refname) continue;
    return (fields.varints.get(2)?.[0] ?? 0) === 1 ? "ALLOW" : "REFUSE";
  }
  return "none";
}

export function preReceive(
  deps: DispatchDeps,
  context: Uint8Array,
  commands: Array<{ refname: string; oldObjectId?: string; newObjectId?: string }>,
) {
  return dispatchHook(
    {
      kind: "pre_receive",
      repoKey: "acme/widgets",
      actor: "user-dana",
      commands: commands.map((command) => ({ ...command, force: false })),
      pushOptions: [],
      context,
    },
    deps,
  );
}

export function postReceive(
  deps: DispatchDeps,
  context: Uint8Array,
  commands: Array<{ refname: string; oldObjectId?: string; newObjectId?: string }>,
) {
  return dispatchHook(
    {
      kind: "post_receive",
      repoKey: "acme/widgets",
      actor: "user-dana",
      commands: commands.map((command) => ({ ...command, force: false })),
      pushOptions: [],
      context,
    },
    deps,
  );
}

export function pull(
  number: number,
  branch: string,
  state: PullRecord["state"] = "open",
): PullRecord {
  const owner = branch.split("/")[1] ?? "dana";
  return {
    id: String(number),
    version: 1,
    number,
    title: branch,
    body: "",
    state,
    draft: true,
    author: { sub: `user-${owner}`, login: owner },
    headRef: branch,
    headSha: FIRST,
    baseRef: "main",
    baseSha: MAIN,
    createdAt: NOW,
    updatedAt: NOW,
    lastPushAt: NOW,
  };
}
