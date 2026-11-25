import { Icon } from "../icons";
import type { Child } from "hono/jsx";
import { Empty } from "./markdown";
import { FormPage, PageHeader, StatusMessage } from "./page-layout";
import type { RepoSummary } from "./visibility";

/**
 * A branch or tag name is a path, not a segment: `feature/widgets` has to survive a URL
 * and a form action unchanged, and every page that links to one builds it this way.
 */
export function refPath(name: string): string {
  return name.split("/").map(encodeURIComponent).join("/");
}

export interface RefRow {
  name: string;
  sha: string;
  /** The repository's default branch, which cannot be deleted while it holds the title. */
  isDefault?: boolean;
  /** A protection rule covers this ref; the delete page says what that means for it. */
  protected?: boolean;
  /** A `pr/<owner>/…` branch, with the pull request it belongs to (0050, 0054). */
  proposal?: { number: number; owner: string; draft: boolean };
}

/**
 * Branches and tags, with the labels a reader needs *before* acting: which one is the
 * default (so which one this repository promises to keep) and which are protected. The
 * actions are plain links and forms, so the page works with JavaScript off (D22).
 */
export function RefsPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  refs: RefRow[];
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const defaultBranch = props.repo.default_branch ?? "main";
  // 0050: proposal branches are ordinary refs under `pr/<owner>/…`, so the list has to
  // separate them or they read as branches the write team made.
  const proposalRefs =
    props.kind === "branch" ? props.refs.filter((ref) => ref.name.startsWith("pr/")) : [];
  const otherRefs = props.refs.filter((ref) => !proposalRefs.includes(ref));

  const row = (ref: RefRow) => (
    <li class="list__row">
      <span class="list__icon">
        <Icon name={props.kind === "branch" ? "branch" : "tag"} size={19} />
      </span>
      <div class="list__main">
        <div class="list__title">
          <a href={`${base}/tree/${refPath(ref.name)}`}>{ref.name}</a>
        </div>
        <div class="list__meta">
          {ref.isDefault ? <span class="pill">Default</span> : null}
          {ref.protected ? <span class="pill pill--warn">Protected</span> : null}
          {ref.proposal ? (
            <>
              {ref.proposal.number > 0 ? (
                <span class={`pill ${ref.proposal.draft ? "pill--draft" : "pill--open"}`}>
                  {ref.proposal.draft ? "Draft" : "Ready"}
                </span>
              ) : null}
              <span>owned by @{ref.proposal.owner}</span>
            </>
          ) : null}
          <code>{ref.sha.slice(0, 7)}</code>
        </div>
      </div>
      <div class="list__end">
        {ref.proposal ? (
          ref.proposal.number > 0 ? (
            <a class="btn btn--sm" href={`${base}/pulls?selected=${ref.proposal.number}`}>
              Pull request #{ref.proposal.number}
            </a>
          ) : (
            <span>no open pull request</span>
          )
        ) : null}
        {props.kind === "branch" && !ref.isDefault ? (
          <a
            class="btn btn--sm"
            href={`${base}/compare/${refPath(defaultBranch)}...${refPath(ref.name)}`}
          >
            Compare
          </a>
        ) : null}
        {props.canWrite && !ref.isDefault ? (
          // The row's destructive action names its object: "Delete" eighteen times on one
          // page says nothing, and a bordered button there competes with "New branch".
          <a class="btn btn--sm btn--quiet" href={`${base}/${area}/${refPath(ref.name)}/delete`}>
            Delete {ref.name}…
          </a>
        ) : null}
      </div>
    </li>
  );

  const card = (rows: Child) => (
    <section class="card">
      <ul class="list">{rows}</ul>
    </section>
  );

  return (
    <>
      <PageHeader
        title={props.kind === "branch" ? "Branches" : "Tags"}
        description={
          props.kind === "branch"
            ? `The default branch is ${defaultBranch}, and it cannot be deleted. Deleting ` +
              "another branch removes the ref; the commits stay in the repository."
            : "A tag is a fixed name for a commit. Deleting one leaves the commit — and any " +
              "release pointing at it — untouched."
        }
        actions={
          props.canWrite ? (
            <a class="btn btn--primary" href={`${base}/${area}/new`}>
              New {noun}
            </a>
          ) : null
        }
      />
      {proposalRefs.length > 0 ? (
        <>
          <h2 class="section-heading">Proposal branches</h2>
          <p class="muted">
            Branches under <code>pr/</code> come from contributors outside the write team. Each one
            belongs to one account and one pull request, and is an ordinary branch otherwise: fetch
            and check it out like any other.
          </p>
          {card(proposalRefs.map(row))}
        </>
      ) : null}
      {otherRefs.length === 0 ? (
        proposalRefs.length > 0 ? null : (
          <Empty>Nothing here yet.</Empty>
        )
      ) : proposalRefs.length > 0 ? (
        <>
          <h2 class="section-heading">{props.kind === "branch" ? "Other branches" : "Tags"}</h2>
          {card(otherRefs.map(row))}
        </>
      ) : (
        card(otherRefs.map(row))
      )}
    </>
  );
}

/**
 * The create form. `error` is a sentence the route derived from the API's rule, not a
 * thrown exception: a refused name comes back to the same form with the reason attached.
 */
export function NewRefPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  sources: Array<{ name: string; group: "branch" | "tag" }>;
  name?: string;
  source?: string;
  error?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const chosen = props.source ?? props.repo.default_branch;

  return (
    <FormPage
      title={`New ${noun}`}
      description={
        props.kind === "branch"
          ? "A branch starts at an existing commit. Pick the branch or tag to start from."
          : "A tag names a commit for good. Pick the branch or tag whose tip to tag."
      }
    >
      {props.error ? (
        <StatusMessage tone="fail">
          <span role="alert">{props.error}</span>
        </StatusMessage>
      ) : null}
      <form method="post" action={`${base}/${area}/new`} class="form">
        <label class="field">
          <span class="field__label">{noun === "branch" ? "Branch name" : "Tag name"}</span>
          <input
            class="input input--narrow mono"
            name="name"
            value={props.name ?? ""}
            required
            autocomplete="off"
            placeholder={props.kind === "branch" ? "feature/widgets" : "v1.0.0"}
          />
        </label>
        <label class="field">
          <span class="field__label">Source</span>
          <select class="select select--narrow" name="source">
            {(["branch", "tag"] as const).map((group) => (
              <optgroup label={group === "branch" ? "Branches" : "Tags"}>
                {props.sources
                  .filter((source) => source.group === group)
                  .map((source) => (
                    <option value={source.name} selected={source.name === chosen}>
                      {source.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create {noun}
          </button>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * The confirmation before a ref disappears. A delete is reachable by a GET link, so the
 * GET must not delete: this page states what the delete will do, and the form is what
 * actually writes.
 */
export function DeleteRefPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  ref: RefRow;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const refname = `refs/${props.kind === "branch" ? "heads" : "tags"}/${props.ref.name}`;

  return (
    <FormPage
      title={`Delete ${noun}`}
      description={`This deletes ${refname} at ${props.ref.sha.slice(0, 7)}. The commits stay in the repository, but nothing points at them until another branch or tag does.`}
    >
      {props.ref.isDefault ? (
        <StatusMessage tone="fail">
          <span role="alert">
            This is the default branch. It cannot be deleted while it is the default: choose another
            default branch first.
          </span>
        </StatusMessage>
      ) : null}
      {props.ref.protected && !props.ref.isDefault ? (
        <p class="muted">
          A protection rule covers this {noun}. If it blocks deletions, the API will refuse and this
          page will say so — nothing is deleted quietly.
        </p>
      ) : null}
      <form method="post" action={`${base}/${area}/${refPath(props.ref.name)}/delete`} class="form">
        <label class="check-row">
          <input type="checkbox" name="confirm" value="1" required />
          <span>I understand this deletes the {noun}</span>
        </label>
        <div class="form__actions">
          <button class="btn" type="submit">
            Delete {noun}
          </button>
          <a class="btn btn--quiet" href={`${base}/${area}`}>
            Cancel
          </a>
        </div>
      </form>
    </FormPage>
  );
}
