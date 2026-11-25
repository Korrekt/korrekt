import type { Context } from "hono";
import type { EnrouteClient } from "../../../enroute/api/client";
import type { RepositoryRegistry } from "../../../enroute/api/registry";
import type { TokenClaims } from "../../../enroute/hooks/token";
import type { SessionService } from "../../../auth/session";
import type { Store, TokenRegistry, ApiUsageStore } from "../../../store/types";
import { log } from "../../../lib/logger";
import type { WebhookDispatcher } from "../../../webhooks/deliver";
import type { MergeQueueService } from "../../../policy/merge-queue";

export interface ApiDeps {
  enroute: EnrouteClient;
  store: Store;
  registry: RepositoryRegistry;
  publicUrl: string;
  /** Where JSON `url` fields point: `/api/v3` on the public host, or the API host. */
  apiBaseUrl: string;
  ghesVersion: string;
  tokenSecret: string | undefined;
  now: () => number;
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Personal access tokens (0067). Absent where only signed credentials are expected. */
  tokens?: TokenRegistry;
  /** API budgets (0069). Absent on the JSONL double; the router then keeps them in memory. */
  usage?: ApiUsageStore;
  session?: SessionService;
  /** Fan-out for repository webhooks. Absent in API-only tests. */
  webhooks?: WebhookDispatcher;
  /** Serialized merge queue. Absent in API-only tests. */
  mergeQueue?: MergeQueueService;
  /**
   * The approval rule rows. Derived from the store's rqlite endpoint when absent, which is
   * right for a deployment and wrong for a test that owns its own database.
   */
  approvalRules?: import("../../../policy/approval-rules").ApprovalRuleStore;
  /**
   * Whether a provider picture may be fetched from a private address. Off by default:
   * the URL comes from an identity claim, not from configuration (0061).
   */
  allowPrivateAvatars?: boolean;
  /**
   * The store's own health, as its server reports it (rqlite's `/status`). Absent in
   * tests and on the JSONL double, which has no cluster to be unhealthy.
   */
  storeStatus?: () => Promise<Record<string, unknown>>;
  /**
   * Where a newly created group's membership comes from (D36). A deployment with an IdP
   * defaults to `idp`, so creating a group does not quietly change who may administer it;
   * a deployment without one defaults to `korrekt`, because then Korrekt is the identity
   * authority and there is nothing to defer to.
   */
  membershipDefault?: "idp" | "korrekt";
  /**
   * Envelope sender for notification email (D37). Absent means no SMTP is configured, and
   * then nothing is queued: a queue that can never be drained is just a growing log.
   */
  mailFrom?: string;
}

export type ApiEnv = {
  Variables: {
    claims: TokenClaims;
    access?: import("../../../policy/access").Access;
    /** How the caller proved itself (0069); a session is not scope-limited. */
    credential?: import("../../../auth/authenticate").CredentialKind;
    /** A personal access token's scopes. Undefined for a session, a machine or anonymity. */
    scopes?: string[];
  };
};

export type ApiContext = Context<ApiEnv>;
