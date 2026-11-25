import { Icon } from "../icons";
import { Empty } from "./markdown";
import { FormPage, PageHeader } from "./page-layout";
import { VisibilityField, VisibilityPill } from "./visibility";

/**
 * "New issue" from anywhere. An issue only exists inside a repository, so the honest thing
 * to do is ask which one — listed only where the viewer may actually open it.
 */
export function PickIssueRepoPage(props: {
  repos: Array<{ full_name: string; visibility?: string | null; private?: boolean }>;
  archived: number;
}) {
  return (
    <>
      <PageHeader
        title="New issue"
        description="Pick the repository the issue belongs to. You can open one wherever you can push."
      />
      {props.repos.length === 0 ? (
        <Empty>
          <p>There is nowhere to open an issue yet.</p>
          <p class="muted">
            Create a repository first, or ask a group administrator for write access to one.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.repos.map((repo) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="book" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${repo.full_name}/issues/new`}>{repo.full_name}</a>
                  </div>
                </div>
                <div class="list__end">
                  <VisibilityPill visibility={repo.visibility} private={repo.private} />
                  <a class="btn btn--sm" href={`/${repo.full_name}/issues/new`}>
                    New issue
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.archived > 0 ? (
        <p class="muted">
          {props.archived} archived {props.archived === 1 ? "repository is" : "repositories are"}{" "}
          left out: an archived repository is read-only.
        </p>
      ) : null}
    </>
  );
}

export function NewRepoPage(props: { viewer: string }) {
  return (
    <FormPage
      title="New repository"
      description="A repository is a set of refs and the policy around them. It belongs to you or to a group."
    >
      <form method="post" action="/new" class="form">
        <label class="field">
          <span class="field__label">Owner</span>
          <input class="input input--narrow" name="owner" value={props.viewer} required />
          <span class="field__hint">Your handle, or a group you can create in.</span>
        </label>
        <label class="field">
          <span class="field__label">Name</span>
          <input class="input input--narrow" name="name" required placeholder="widgets" />
          <span class="field__hint">
            Lowercase letters, digits, dots, dashes and underscores. It becomes the path in every
            clone URL, and it cannot be renamed later.
          </span>
        </label>
        <label class="field">
          <span class="field__label">Description</span>
          <input class="input" name="description" placeholder="What is this for?" />
        </label>
        {/* The field starts at Private, which is what the owner most often wants and what a
            personal repository gets when the API chooses for it (0075). A group's
            repository is a deliberate pick rather than the default, because Organisation
            means "the owning group" and there is none until one is named. */}
        <VisibilityField value="private" />
        <label class="check-row">
          <input type="checkbox" name="auto_init" value="1" checked /> <span>Add a README</span>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create repository
          </button>
        </div>
      </form>
    </FormPage>
  );
}

export function ErrorPage(props: { status: number; message: string }) {
  return (
    <PageHeader
      title={String(props.status)}
      description={props.message}
      actions={
        <a class="btn" href="/">
          Back to repositories
        </a>
      }
    />
  );
}
