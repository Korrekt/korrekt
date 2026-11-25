import type { TokenRegistry } from "../../../store/types";

export interface AuthorizeDeps {
  /** HMAC secret for signed machine credentials. Without it, every signed one is refused. */
  tokenSecret: string | undefined;
  /**
   * Personal access tokens (0067). Absent means only signed machine credentials can push;
   * an opaque token is then refused rather than guessed at.
   */
  tokens?: TokenRegistry;
  /**
   * Whether this repository exists.
   *
   * D10 says a push may not create a repository, so this is the answer the
   * registry cache provides. A cache that has never loaded must not answer;
   * `registryReady` is how the route knows to fail closed instead.
   */
  repoExists?: (repoKey: string) => boolean;
  /** False until the registry has loaded at least once. */
  registryReady?: () => boolean;
  /** Revoked `jti`s (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Whether the repository is public, which makes reads anonymous (D31). */
  isPublic?: (repoKey: string) => boolean | Promise<boolean>;
  /**
   * The upstream a repository mirrors, when it mirrors one (D44).
   *
   * A mirrored repository is read-only for clients: the upstream is the source of truth,
   * and the next fetch would rewind a branch a push had moved. Answering here rather than
   * letting the push land is the difference between a refusal and a silently deleted
   * commit.
   */
  mirrorUpstream?: (repoKey: string) => string | undefined | Promise<string | undefined>;
  /**
   * Resolves a token's claims into group roles (D36). Without it this falls back to the
   * claims alone, which is what a hook-only test wants and what a Korrekt-managed group
   * must not rely on: its roster lives in the store.
   */
  accessFor?: (claims: {
    login: string;
    groups: string[];
  }) =>
    | { writes: Set<string>; reads: Set<string>; admin: boolean }
    | undefined
    | Promise<{ writes: Set<string>; reads: Set<string>; admin: boolean } | undefined>;
  /**
   * Whether the repository accepts proposal branches from accounts that can read but not
   * write (0051).
   *
   * Absent means no. It is the one input that turns "can read" into "may push", and a
   * deployment that has not answered the question has not enabled outside contributions —
   * the same direction every other missing input here fails in.
   */
  acceptsContributions?: (repoKey: string) => boolean | Promise<boolean>;
}
