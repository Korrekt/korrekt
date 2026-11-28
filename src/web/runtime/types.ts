import { Hono } from "hono";
import type { Context } from "hono";
import type { ApiDeps, ApiEnv } from "../../api/v3/helpers";
import type { OidcService } from "../../auth/oidc";
import type { SessionService } from "../../auth/session";
import type { ApprovalRuleRecord } from "../pages";

export interface MilestoneJson {
  number: number;
  title: string;
  description: string | null;
  state: string;
  due_on: string | null;
  open_issues: number;
  closed_issues: number;
}

export interface WebDeps {
  api: Hono<ApiEnv>;
  deps: ApiDeps;
  session: SessionService;
  sessionSecret: string | undefined;
  oidc?: OidcService;
  tokenSecret: string | undefined;
  publicUrl: string;
  now: () => number;
  /** Footer destinations an operator may override; the defaults are the product's own. */
  docsUrl?: string;
  contactUrl?: string;
  /**
   * The code being served, read when the page is rendered. A function, not a string: a
   * value captured at boot described the tree the process started from, so an open tab
   * compared itself against a stamp that never moved.
   */
  build?: () => string;
  /** Development only: render the script that reloads an open tab when the build moves. */
  liveReload?: boolean;
}

export type WebContext = Context;

export interface IssueSummaryJson {
  number: number;
  title: string;
  /** The list serializer serves the same document as the detail route, body included. */
  body?: string;
  state: string;
  user?: { login: string } | null;
  labels: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  milestone?: { number?: number; title: string; due_on?: string | null } | null;
  comments: number;
  updated_at: string;
  closed_at?: string | null;
  /** The stage of work (0114); absent means Untriaged, which the store never names. */
  status?: string | null;
  /** Korrekt's own schedule fields (0094); a view reads them and derives nothing. */
  priority?: string | null;
  start_on?: string | null;
  due_on?: string | null;
  /** GitHub's `reactions` object: a total and one count per content (0081). */
  reactions?: Record<string, number>;
}

export interface RepoJson {
  full_name: string;
  name: string;
  description: string | null;
  visibility?: string;
  private: boolean;
  default_branch: string;
  updated_at: string;
  pushed_at: string;
  stargazers_count?: number;
  archived?: boolean;
  clone_url?: string;
  created_at?: string;
  homepage?: string | null;
  topics?: string[];
  viewer_starred?: boolean;
  viewer_watching?: boolean;
  permissions?: { push?: boolean; admin?: boolean };
}

/** A branch or tag as `/repos/:key/branches` and `/tags` describe it. */
export interface RefJson {
  name: string;
  commit: { sha: string };
  /** Only branches carry this: a protection rule covers the ref. */
  protected?: boolean;
}

/** `/repos/:key/approval-rules` — one rule set per repository (0033). */
export interface ApprovalRulesJson {
  floor: number;
  rules: ApprovalRuleRecord[];
}

/** `/repos/:key/proposals` — the owner and draft state are the fields `gh` cannot give. */
export interface ProposalsJson {
  accept_outside_contributions: boolean;
  quota: { limit: number; used: number; remaining: number };
  proposals: Array<{
    number: number;
    owner: string;
    branch: string;
    draft: boolean;
    state: string;
  }>;
}

/** `/pulls/:number/requirements` — the evaluator's list, floor first (0034). */
export interface RequirementJson {
  key: string;
  kind: "floor" | "rule" | "count" | "team";
  mode?: string;
  label: string;
  path?: string;
  need: number;
  have: number;
  optional?: boolean;
  blocking?: boolean;
  satisfied: boolean;
  approvers?: Array<{ kind: "user" | "team"; subject: string }>;
  satisfiedBy?: string[];
  viewerEligible?: boolean;
  viewer_can_approve_as?: boolean;
}

export interface RequirementsJson {
  configured: boolean;
  satisfied: boolean;
  message: string;
  floor: number;
  requirements: RequirementJson[];
}

/**
 * A failure the page must not paper over.
 *
 * A 5xx means nothing could be checked. Left as `undefined` it reached the route as
 * "there is no such thing", which is how an Enroute outage rendered as "Repository not
 * found". Thrown instead, it reaches `web.onError`, which renders the status it
 * carried.
 */
export class UpstreamAnswer extends Error {
  readonly status: number;

  constructor(answer: { status: number; message?: string }) {
    super(answer.message ?? `the API answered ${answer.status}`);
    this.name = "UpstreamAnswer";
    this.status = answer.status;
  }
}

/**
 * An API answer, with the status it actually carried.
 *
 * The helper used to reduce every failure to `undefined`, so a route could not tell a
 * 404 ("there is no such repository") from a 403 ("not yours") or a 502 ("the forge
 * never answered"). Those are different sentences to a reader, and only one of them is
 * ever true.
 */
export type ApiAnswer<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; message?: string; permission?: string };

export interface AuditJson {
  total_count: number;
  page: number;
  per_page: number;
  audit_log: Array<{
    id: string;
    at: number;
    actor: { sub: string; login: string };
    action: string;
    scope: string;
    target: string;
    ip?: string;
    userAgent?: string;
    detail?: Record<string, string | number | boolean>;
  }>;
}

export interface OrgJson {
  login: string;
  name: string;
  description: string;
}

export interface TeamJson {
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  repositories?: Array<{ repo: string; permission: string }>;
}

export interface ReleaseJson {
  id: number;
  tag_name: string;
  name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  body: string;
  html_url: string;
  assets: Array<{ id: number; name: string; size: number; browser_download_url: string }>;
}
