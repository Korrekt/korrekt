import { Icon } from "../icons";
import { MarkdownEditor } from "../markdown-editor";
import { Empty, Markdown } from "./markdown";
import { FormPage, PageHeader } from "./page-layout";
import type { RepoSummary } from "./visibility";

export interface ReleaseSummary {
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

export function ReleasesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  releases: ReleaseSummary[];
}) {
  return (
    <>
      <PageHeader
        title="Releases"
        description="Tagged versions with notes and binary assets."
        actions={
          <a class="btn btn--primary" href={`/${props.repo.full_name}/releases/new`}>
            New release
          </a>
        }
      />
      {props.releases.length === 0 ? (
        <Empty>No releases yet.</Empty>
      ) : (
        props.releases.map((release) => (
          <section class="card">
            <div class="card__head">
              <div class="cluster">
                <h2 class="card__title">
                  <a
                    href={`/${props.repo.full_name}/releases/tag/${encodeURIComponent(release.tag_name)}`}
                  >
                    {release.name || release.tag_name}
                  </a>
                </h2>
                <span class="pill">{release.tag_name}</span>
                {release.prerelease ? <span class="pill pill--warn">Pre-release</span> : null}
                {release.draft ? <span class="pill pill--draft">Draft</span> : null}
              </div>
            </div>
            <div class="card__body">
              <Markdown source={release.body} />
            </div>
            {release.assets.length > 0 ? (
              <ul class="list">
                {release.assets.map((asset) => (
                  <li class="list__row">
                    <span class="list__icon">
                      <Icon name="file" size={19} />
                    </span>
                    <div class="list__main">
                      <div class="list__title">
                        <a href={asset.browser_download_url}>{asset.name}</a>
                      </div>
                      <div class="list__meta">{asset.size} bytes</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ))
      )}
    </>
  );
}

export function NewReleasePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
}) {
  return (
    <FormPage
      title="New release"
      description={`A tag plus notes, kept for ${props.repo.full_name}. Assets can be attached once it exists.`}
    >
      <form method="post" action={`/${props.repo.full_name}/releases`} class="form">
        <div class="field-row">
          <label class="field">
            <span class="field__label">Tag</span>
            <input class="input mono" name="tag_name" required placeholder="v1.0.0" />
            <span class="field__hint">Created at the target if it does not exist.</span>
          </label>
          <label class="field">
            <span class="field__label">Target</span>
            <input class="input mono" name="target_commitish" value={props.repo.default_branch} />
          </label>
        </div>
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="name" placeholder="Version 1.0.0" />
        </label>
        <div class="field">
          <label class="field__label" for="release-body">
            Notes
          </label>
          <MarkdownEditor
            id="release-body"
            name="body"
            rows={10}
            placeholder="What changed?"
            hint="Markdown, shown on the release page."
          />
        </div>
        <label class="check-row">
          <input type="checkbox" name="draft" value="1" /> <span>Draft — not listed yet</span>
        </label>
        <label class="check-row">
          <input type="checkbox" name="prerelease" value="1" /> <span>Pre-release</span>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create release
          </button>
        </div>
      </form>
    </FormPage>
  );
}
