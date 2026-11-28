import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { RepoPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerRepoHome(web: Hono, rt: WebRuntime): void {
  const { apiJson, headChecks, viewer, fail, socialAction, readTreeLevel, avatarsFor } = rt;
  web.get("/:owner/:repo", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The landing page is the repository: refs, the head commit, the tree, then the README.
    // Reading the root listing first means the README is one request instead of three
    // guesses, and the tree comes free with it.
    const [branches, tags, root, contributors] = await Promise.all([
      apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`),
      apiJson<Array<{ name: string }>>(c, `/repos/${key}/tags`),
      // The root listing comes from the tree API for the reason the console reads trees:
      // it is the answer that can say it was truncated.
      readTreeLevel(c, key, repo.default_branch ?? "main"),
      apiJson<Array<{ login: string; contributions: number }>>(
        c,
        `/repos/${key}/contributors?per_page=100`,
      ),
    ]);

    const ref = repo.default_branch ?? "main";
    const refs = branches ?? [];
    const listing = root.ok ? root.entries : [];
    const entries = [...listing].sort((left, right) => {
      const dir = Number(right.type === "dir") - Number(left.type === "dir");
      return dir !== 0 ? dir : left.name.localeCompare(right.name);
    });

    const readmeEntry = entries.find(
      (entry) => entry.type === "file" && /^readme(\.(md|markdown|txt))?$/i.test(entry.name),
    );
    let readme: string | null = null;
    if (readmeEntry) {
      const contents = await apiJson<{ content?: string }>(
        c,
        `/repos/${key}/contents/${readmeEntry.path}`,
      );
      if (contents?.content) {
        readme = new TextDecoder().decode(Uint8Array.fromBase64(contents.content));
      }
    }

    // An empty repository has no commit to show, which is different from a failed read:
    // the API answers 409 there and the page says "empty" rather than "not found".
    const head =
      (
        await apiJson<
          Array<{
            sha: string;
            commit: { message: string; author: { name: string; date: string } };
          }>
        >(c, `/repos/${key}/commits?sha=${encodeURIComponent(ref)}&per_page=1`)
      )?.[0] ?? null;

    // The head commit's checks, which the mock draws beside the branch picker. Without a
    // head there is nothing to run and nothing to say.
    const checks = head ? await headChecks(c, key, head.sha) : undefined;

    // The facts rail carries the latest release when there is one; a repository without
    // releases simply has no block, rather than a block that says "none".
    const latestRelease =
      (
        await apiJson<
          Array<{ name: string | null; tag_name: string; published_at: string | null }>
        >(c, `/repos/${key}/releases?per_page=1`)
      )?.[0] ?? null;

    const icon = (await avatarsFor(c)).get(key);

    return c.render(
      <RepoPage
        repo={icon ? { ...repo, avatar: icon } : repo}
        readme={readme}
        branches={refs}
        tags={tags ?? []}
        entries={entries}
        treeTruncated={root.ok && root.truncated}
        head={head}
        checks={checks}
        latestRelease={latestRelease}
        contributors={contributors ?? []}
        readmeName={readmeEntry?.name ?? null}
      />,
      {
        title: repo.full_name,
        viewer: login ? { login } : null,
      },
    );
  });

  web.post("/:owner/:repo/star", socialAction("star"));
  web.post("/:owner/:repo/unstar", socialAction("unstar"));
  web.post("/:owner/:repo/watch", socialAction("watch"));
  web.post("/:owner/:repo/unwatch", socialAction("unwatch"));
}
