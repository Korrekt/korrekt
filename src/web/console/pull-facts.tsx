import { Icon } from "../icons";
import { Avatar, type RepoSummary, type RequirementRow } from "../pages";
import type { PaneFailure } from "../panes";
import { CheckList, type CheckRow } from "./checks";
import { LinkedFact, type LinkedRecord } from "./linked";
import { MergeRequirements } from "./merge-requirements";
import type { PullRow } from "./pull";

/** The pull's facts: proposal, reviewers, checks, files, the merge gate and its queue. */
export function PullFacts(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  href: string;
  selected: PullRow;
  viewer?: string | null;
  proposal?: { owner: string; draft: boolean; canManage: boolean } | null;
  teams?: Array<{ id: string; name: string }>;
  checks?: CheckRow[];
  filesFailure?: PaneFailure;
  mergeable?: boolean;
  mergeMessage?: string;
  requirements?: RequirementRow[];
  queue?: { state: string; error?: string | null };
  links?: LinkedRecord[];
  linksFailure?: PaneFailure;
}) {
  const base = props.base;
  const selected = props.selected;
  const checks = props.checks ?? [];
  const merged = selected.state === "merged";
  return (
    <>
      {/* What the record's own page put in its facts rail, at this pane's rhythm:
      label/value rows and one row of commands, never a card. */}
      <dl class="con__facts">
        {props.proposal ? (
          <div class="con__fact">
            <dt>Proposal</dt>
            <dd>
              <a href={`/users/${props.proposal.owner}`}>@{props.proposal.owner}</a> owns{" "}
              <code>{selected.head.ref}</code>
              {" · "}
              {props.proposal.draft ? "draft, asks nobody for review" : "ready for review"}
            </dd>
          </div>
        ) : null}
        <div class="con__fact">
          <dt>Reviewers</dt>
          <dd class="cluster" style="gap: var(--s2)">
            {(selected.requested_reviewers ?? []).length === 0 &&
            (selected.requested_teams ?? []).length === 0 ? (
              <span class="muted">none requested</span>
            ) : null}
            {(selected.requested_reviewers ?? []).map((reviewer) => (
              <a href={`/users/${reviewer.login}`} class="person">
                <Avatar login={reviewer.login} size={16} />
                {reviewer.login}
              </a>
            ))}
            {(selected.requested_teams ?? []).map((team) => (
              <a href={team.html_url}>{team.name}</a>
            ))}
            {props.viewer && selected.state === "open" ? (
              <details class="facts-picker">
                <summary aria-label="Request reviewers" title="Request reviewers">
                  <Icon name="gear" size={14} />
                </summary>
                <form
                  class="facts-panel"
                  method="post"
                  action={`${base}/pull/${selected.number}/reviewers`}
                >
                  <input type="hidden" name="return_to" value={props.href} />
                  <div class="facts-panel__list">
                    <label class="field">
                      <span class="field__label">People</span>
                      <input class="input" name="reviewers" placeholder="octocat, hubot" />
                    </label>
                    {(props.teams ?? []).length > 0 ? (
                      <label class="field">
                        <span class="field__label">Team</span>
                        <select class="select" name="team_reviewer">
                          <option value="">—</option>
                          {(props.teams ?? []).map((team) => (
                            <option value={team.id}>{team.name}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <div class="facts-panel__actions">
                    <button class="btn btn--sm btn--primary" type="submit">
                      Request review
                    </button>
                  </div>
                </form>
              </details>
            ) : null}
          </dd>
        </div>
        {checks.length > 0 ? (
          <div class="con__fact">
            <dt>Checks</dt>
            <dd>
              <CheckList checks={checks} />
            </dd>
          </div>
        ) : null}
        {/* A fact, not an action: the quiet button this replaces wrapped onto its
        own line under the action buttons, where it read as a heading with
        nothing beneath it, and the head printed the same numbers. */}
        <div class="con__fact">
          <dt>Files</dt>
          <dd>
            {props.filesFailure ? (
              <a href={`${base}/pull/${selected.number}/files`}>Files changed</a>
            ) : (
              <>
                <a class="con__file-link" href={`${base}/pull/${selected.number}/files`}>
                  {selected.changed_files ?? 0}
                  {selected.changed_files === 1 ? " file changed" : " files changed"}
                  <Icon name="arrow-right" size={14} />
                </a>
                {" · "}
                <b style="color: var(--open)">+{selected.additions ?? 0}</b>{" "}
                <b style="color: var(--fail)">−{selected.deletions ?? 0}</b>
              </>
            )}
          </dd>
        </div>
        <div class="con__fact">
          <dt>Merge</dt>
          <dd>
            {merged ? (
              <>
                Merged as <code>{selected.merge_commit_sha?.slice(0, 7) ?? "unknown"}</code>
                {selected.merged_by ? ` by ${selected.merged_by.login}` : ""}.
              </>
            ) : selected.state !== "open" ? (
              "This pull request is closed."
            ) : !props.viewer ? (
              <>
                <a href="/login">Sign in</a> to merge.
              </>
            ) : props.mergeable === undefined ? (
              "The merge gate could not be read."
            ) : (
              <span class={props.mergeable ? "merge-ready" : "merge-blocked"}>
                {props.mergeMessage}
              </span>
            )}
          </dd>
        </div>
        {props.requirements && props.requirements.length > 0 ? (
          <div class="con__fact">
            <dt>Requirements</dt>
            <dd>
              <MergeRequirements requirements={props.requirements} teams={props.teams} />
            </dd>
          </div>
        ) : null}
        {props.queue ? (
          <div class="con__fact">
            <dt>Queue</dt>
            <dd>
              {props.queue.state}
              {props.queue.error ? ` · ${props.queue.error}` : ""}
            </dd>
          </div>
        ) : null}
        <LinkedFact
          repo={props.repo.full_name}
          base={base}
          links={props.links}
          failure={props.linksFailure}
        />
      </dl>
    </>
  );
}
