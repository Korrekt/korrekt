import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createJsonlStore } from "../src/store/store";
import { createWeb } from "../src/web/index";
import { issueTemplates, parseFrontMatter } from "../src/web/templates";

const NOW = 1_700_000_000;
const SHA = "a".repeat(40);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

const BUG = [
  "---",
  "name: Bug report",
  "about: Something is broken",
  'title: "[bug] "',
  "labels: bug",
  "---",
  "",
  "**What happened?**",
  "",
].join("\n");

const FEATURE = [
  "---",
  "name: Feature",
  "about: Something you want",
  "---",
  "",
  "**Why?**",
  "",
].join("\n");

async function fixture(
  options: { files?: Record<string, string>; broken?: boolean; noRefs?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-templates-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );

  const files = options.files ?? {};
  const blobs = new Map(
    Object.entries(files).map(([path, body], index) => [path, `blob-${index}`]),
  );
  const contents = new Map(
    [...blobs.values()].map((id, index) => [id, Object.values(files)[index]!]),
  );

  const enroute = {
    async listRefs() {
      if (options.noRefs) return { refs: [], defaultBranch: "refs/heads/main" };
      return {
        defaultBranch: "refs/heads/main",
        refs: [{ name: "refs/heads/main", objectId: SHA }],
      };
    },
    async listTree() {
      if (options.broken) throw new Error("the tree could not be read");
      return {
        entries: [...blobs.entries()].map(([path, objectId]) => ({
          path,
          kind: "blob" as const,
          objectId,
        })),
        truncated: false,
      };
    },
    async getObject(_key: string, objectId: string) {
      const text = contents.get(objectId);
      if (text === undefined) throw new Error(`no object ${objectId}`);
      return { header: { kind: "blob" }, data: new TextEncoder().encode(text) };
    },
  } as unknown as EnrouteClient;

  const deps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key: string) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  } as ApiDeps;

  const api = {
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (url.pathname === "/repos/acme/widgets") {
        return jsonResponse({
          id: 1,
          name: "widgets",
          full_name: "acme/widgets",
          private: false,
          default_branch: "main",
          permissions: { admin: true, push: true, pull: true },
        });
      }
      if (url.pathname === "/repos/acme/widgets/milestones") return jsonResponse([]);
      if (url.pathname === "/repos/acme/widgets/branches") {
        return jsonResponse([{ name: "main" }, { name: "feature" }]);
      }
      return jsonResponse({ message: "Not Found" }, 404);
    },
  };

  const session = createSessionService({ secret: "session-secret", publicUrl: deps.publicUrl });
  const web = createWeb({
    api: api as never,
    deps,
    session,
    sessionSecret: "session-secret",
    tokenSecret: "test-secret",
    publicUrl: deps.publicUrl,
    now: () => NOW,
  });
  const token = await session.issue(
    { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"] },
    NOW,
  );
  return { web, deps, cookie: `korrekt_session=${token}` };
}

describe("front matter", () => {
  test("reads the documented keys and keeps the body", () => {
    expect(parseFrontMatter(BUG)).toEqual({
      fields: {
        name: "Bug report",
        about: "Something is broken",
        title: "[bug] ",
        labels: "bug",
      },
      body: "\n**What happened?**\n",
    });
  });

  test("a file with no front matter is all body", () => {
    expect(parseFrontMatter("Just text")).toEqual({ fields: {}, body: "Just text" });
  });
});

describe("issue templates (0083)", () => {
  const FILES = {
    ".github/ISSUE_TEMPLATE/bug.md": BUG,
    ".github/ISSUE_TEMPLATE/feature.md": FEATURE,
    ".github/PULL_REQUEST_TEMPLATE.md": "## What\n\n## Why\n",
  };

  test("the form offers each template, and the chosen one prefills", async () => {
    const { web, deps, cookie } = await fixture({ files: FILES });

    const page = await (
      await web.request("/acme/widgets/issues/new", { headers: { cookie } })
    ).text();
    expect(page).toContain("Template");
    expect(page).toContain("Bug report");
    expect(page).toContain("Feature");

    const chosen = await (
      await web.request("/acme/widgets/issues/new?template=bug.md", { headers: { cookie } })
    ).text();
    expect(chosen).toContain('value="[bug] "');
    expect(chosen).toContain('value="bug"');
    expect(chosen).toContain("**What happened?**");
    // The selected template is the one the picker shows.
    const option = /<option[^>]*bug\.md[^>]*>/.exec(chosen)?.[0] ?? "";
    expect(option).toContain("selected");
  });

  test("a repository with no templates opens the form with no picker", async () => {
    const { web, cookie } = await fixture({ files: {} });
    const page = await (
      await web.request("/acme/widgets/issues/new", { headers: { cookie } })
    ).text();
    expect(page).not.toContain("No template");
    expect(page).toContain("Create issue");
  });

  test("an unreadable tree is no templates, not a broken form", async () => {
    const { web, cookie } = await fixture({ broken: true });
    const response = await web.request("/acme/widgets/issues/new", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Create issue");
  });

  test("the pull form prefills from PULL_REQUEST_TEMPLATE.md", async () => {
    const { web, cookie } = await fixture({ files: FILES });
    const page = await (
      await web.request("/acme/widgets/pulls/new", { headers: { cookie } })
    ).text();
    expect(page).toContain("## What");
    expect(page).toContain("## Why");
  });

  test("GitLab's paths are read when GitHub's are absent (0104)", async () => {
    const { web, cookie } = await fixture({
      files: {
        ".gitlab/issue_templates/Bug.md": "**What happened?**\n",
        ".gitlab/issue_templates/Feature.md": "**What should it do?**\n",
        ".gitlab/merge_request_templates/Default.md": "## MR what\n\n## MR why\n",
      },
    });

    const page = await (
      await web.request("/acme/widgets/issues/new", { headers: { cookie } })
    ).text();
    expect(page).toContain("Template");
    expect(page).toContain(">Bug<");
    expect(page).toContain(">Feature<");

    const chosen = await (
      await web.request("/acme/widgets/issues/new?template=Bug.md", { headers: { cookie } })
    ).text();
    expect(chosen).toContain("**What happened?**");

    const pull = await (
      await web.request("/acme/widgets/pulls/new", { headers: { cookie } })
    ).text();
    expect(pull).toContain("## MR what");
    expect(pull).toContain("## MR why");
  });

  test("GitHub's paths win when a repository carries both (0104)", async () => {
    const { web, cookie } = await fixture({
      files: {
        ".github/ISSUE_TEMPLATE/bug.md": BUG,
        ".gitlab/issue_templates/Bug.md": "**GitLab bug**\n",
        ".github/PULL_REQUEST_TEMPLATE.md": "## from GitHub\n",
        ".gitlab/merge_request_templates/Default.md": "## from GitLab\n",
      },
    });

    const page = await (
      await web.request("/acme/widgets/issues/new", { headers: { cookie } })
    ).text();
    // One picker, from one directory: a repository shows the layout it was written for.
    expect(page).toContain("Bug report");
    expect(page).not.toContain("**GitLab bug**");

    const pull = await (
      await web.request("/acme/widgets/pulls/new", { headers: { cookie } })
    ).text();
    expect(pull).toContain("## from GitHub");
    expect(pull).not.toContain("## from GitLab");
  });
});
