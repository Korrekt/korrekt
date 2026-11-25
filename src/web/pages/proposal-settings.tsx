import { repoSettingsItems } from "./approval-rules";
import { SettingsCard, SettingsLayout, StatusMessage } from "./page-layout";
import type { RepoSummary } from "./visibility";

export function ProposalSettingsPage(props: {
  repo: RepoSummary & { full_name: string };
  acceptOutsideContributions: boolean;
  saved?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <SettingsLayout
        title="Settings"
        description="Whether readers without write access may open changes for review, and what happens to the branches they already have."
        active="proposals"
        items={repoSettingsItems(base)}
      >
        <SettingsCard title="Outside contributions">
          {props.saved ? <StatusMessage>Proposal settings saved.</StatusMessage> : null}
          <p class="muted">
            A proposal is a branch under <code>pr/&lt;account&gt;/…</code> belonging to one pull
            request. This switch decides whether people who can read this repository but hold no
            write access may create one.
          </p>
          <form
            method="post"
            action={`/repos/${props.repo.full_name}/proposals/settings`}
            class="stack"
          >
            <label class="check">
              <input
                type="checkbox"
                name="accept_outside_contributions"
                value="1"
                checked={props.acceptOutsideContributions}
              />
              Accept proposals from readers without write access
            </label>
            <p class="hint">
              On by default. Turning it off does not delete existing proposal branches; it stops new
              ones. A private repository's readers are the people it was granted to, so "on" is not
              an invitation to strangers there.
            </p>
            <div class="cluster">
              <button class="btn btn--primary" type="submit">
                Save proposal settings
              </button>
            </div>
          </form>
        </SettingsCard>
      </SettingsLayout>
    </>
  );
}
