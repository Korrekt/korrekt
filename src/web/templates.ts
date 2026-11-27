import { listTreeBlobs } from "../enroute/git/tree";
import { resolveRef } from "../api/v3/helpers";
import type { ApiDeps } from "../api/v3/helpers";

/**
 * Issue and pull request templates from the repository (0083, 0104).
 *
 * GitHub's paths first, because this forge presents as GHES and the people migrating carry
 * `.github/ISSUE_TEMPLATE` with them; GitLab's paths are read only when GitHub's are absent
 * (0104), so a repository that has both keeps the layout it was written for. A template is
 * the file's body after its front matter; `name`, `about`, `title` and `labels` are read,
 * and everything else is the author's to copy.
 *
 * Reading is best effort: a repository with no templates, an unreadable tree or a store
 * that does not answer all mean "no templates", never a failed form. A form that refuses
 * to open because a template could not be read is worse than a form with an empty body.
 */

export interface IssueTemplate {
  /** The file name, which is what the picker submits. */
  file: string;
  name: string;
  about: string;
  title?: string;
  labels?: string;
  body: string;
}

/** A template body larger than this is not a template. */
const MAX_TEMPLATE_BYTES = 64 * 1024;

interface FrontMatter {
  fields: Record<string, string>;
  body: string;
}

/** `---\nkey: value\n---\nbody`, which is the only front matter GitHub documents. */
export function parseFrontMatter(text: string): FrontMatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at === -1) continue;
    const key = line.slice(0, at).trim();
    const value = line
      .slice(at + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key) fields[key] = value;
  }
  return { fields, body: text.slice(match[0].length) };
}

async function readTemplate(
  deps: ApiDeps,
  key: string,
  sha: string,
  blobs: Map<string, string>,
  path: string,
): Promise<string | undefined> {
  const objectId = blobs.get(path);
  if (!objectId) return undefined;
  try {
    const object = await deps.enroute.getObject(key, objectId, { maxBytes: MAX_TEMPLATE_BYTES });
    return new TextDecoder().decode(object.data);
  } catch {
    return undefined;
  }
}

/**
 * Every issue template on the default branch, sorted by name so the picker is stable.
 * A directory listing is not recursive beyond what `ListTree` already walked.
 */
export async function issueTemplates(deps: ApiDeps, key: string): Promise<IssueTemplate[]> {
  try {
    const meta = await deps.store.repositories.get(key);
    const branch = meta?.defaultBranch ?? "main";
    const resolved = await resolveRef(deps, key, branch);
    if (!resolved) return [];
    const blobs = await listTreeBlobs(deps.enroute, key, resolved.sha, { maxEntries: 20_000 });
    if (!blobs) return [];

    // GitHub's directory wins outright; GitLab's is read only when there is nothing at
    // GitHub's, so one repository never shows two half-pickers (0104).
    const github = [...blobs.keys()].filter(
      (path) =>
        path.startsWith(".github/ISSUE_TEMPLATE/") &&
        (path.endsWith(".md") || path.endsWith(".markdown")),
    );
    const directory = github.length > 0 ? ".github/ISSUE_TEMPLATE/" : ".gitlab/issue_templates/";
    const files =
      github.length > 0
        ? github.sort()
        : [...blobs.keys()]
            .filter(
              (path) =>
                path.startsWith(directory) && (path.endsWith(".md") || path.endsWith(".markdown")),
            )
            .sort();

    const templates: IssueTemplate[] = [];
    for (const path of files) {
      const raw = await readTemplate(deps, key, resolved.sha, blobs, path);
      if (raw === undefined) continue;
      // A template with no front matter is still a template: GitHub shows its file name.
      const { fields, body } = parseFrontMatter(raw);
      const file = path.slice(directory.length);
      templates.push({
        file,
        name: fields.name || file.replace(/\.(md|markdown)$/, ""),
        about: fields.about ?? "",
        ...(fields.title ? { title: fields.title } : {}),
        ...(fields.labels ? { labels: fields.labels } : {}),
        body,
      });
    }
    return templates;
  } catch {
    return [];
  }
}

/** `PULL_REQUEST_TEMPLATE.md`, which is one body and no picker. */
export async function pullRequestBody(deps: ApiDeps, key: string): Promise<string | undefined> {
  try {
    const meta = await deps.store.repositories.get(key);
    const branch = meta?.defaultBranch ?? "main";
    const resolved = await resolveRef(deps, key, branch);
    if (!resolved) return undefined;
    const blobs = await listTreeBlobs(deps.enroute, key, resolved.sha, { maxEntries: 20_000 });
    if (!blobs) return undefined;
    const path =
      [...blobs.keys()].find((candidate) =>
        /^\.github\/pull_request_template\.(md|markdown)$/i.test(candidate),
      ) ??
      // GitLab keeps one or more merge request templates in a directory and picks the
      // default from project settings Korrekt has no field for; with several, the first in
      // name order is the one that fills the form, which is GitLab's own fallback (0104).
      [...blobs.keys()]
        .filter(
          (candidate) =>
            candidate.startsWith(".gitlab/merge_request_templates/") &&
            /\.(md|markdown)$/i.test(candidate),
        )
        .sort()[0];
    if (!path) return undefined;
    const raw = await readTemplate(deps, key, resolved.sha, blobs, path);
    return raw === undefined ? undefined : parseFrontMatter(raw).body;
  } catch {
    return undefined;
  }
}
