export type AccessName = "ACCESS_UNSPECIFIED" | "ACCESS_READ" | "ACCESS_WRITE";

export interface HookHeader {
  name: string;
  value: string;
}

export interface RefCommand {
  refname: string;
  /** Absent means the command creates the ref. */
  oldObjectId?: string;
  /** Absent means the command deletes the ref. */
  newObjectId?: string;
  /**
   * Whether `oldObjectId` is not an ancestor of `newObjectId`.
   *
   * Only ever true for a command that has both ids, so a **delete arrives with
   * `force: false`**. A rule that refuses force-pushes and nothing else leaves
   * every protected ref deletable. Test for absence before testing `force`.
   */
  force: boolean;
}

export interface AuthorizeCall {
  kind: "authorize";
  repoPath: string;
  access: AccessName;
  headers: HookHeader[];
}

export interface VisibleRefsCall {
  kind: "visible_refs";
  repoKey: string;
  actor: string;
  access: AccessName;
  refnames: string[];
  context: Uint8Array;
}

export interface ReceiveCall {
  kind: "pre_receive" | "post_receive";
  repoKey: string;
  actor: string;
  commands: RefCommand[];
  pushOptions: string[];
  context: Uint8Array;
}

export type HookCall = AuthorizeCall | VisibleRefsCall | ReceiveCall | { kind: "unknown" };
