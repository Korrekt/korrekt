import { describe, expect, test } from "bun:test";

import { runImport } from "../../src/import/run";
import {
  apiBaseFrom,
  createSourceClient,
  gitUrlFrom,
  repositoryBaseFrom,
  type FetchLike,
} from "../../src/import/source";
import { KEY, NOW } from "./fixtures";
import { AUTHORS, harness } from "./support";

describe("source client", () => {
  test("resolves the API base each product uses", () => {
    expect(apiBaseFrom("https://git.example.com")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://git.example.com/")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://git.example.com/api/v1")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://github.example.com/api/v3")).toBe(
      "https://github.example.com/api/v3",
    );
    expect(apiBaseFrom("https://github.com/acme/widgets")).toBe("https://api.github.com");
    expect(apiBaseFrom("https://example.com/git")).toBe("https://example.com/git/api/v1");
    expect(gitUrlFrom("https://example.com/git/api/v1", "acme/widgets")).toBe(
      "https://example.com/git/acme/widgets.git",
    );
    expect(gitUrlFrom("https://api.github.com", "acme/widgets")).toBe(
      "https://github.com/acme/widgets.git",
    );
    expect(repositoryBaseFrom("https://git.example.com/api/v1", "acme/widgets")).toBe(
      "https://git.example.com/acme/widgets",
    );
    expect(repositoryBaseFrom("https://api.github.com", "acme/widgets")).toBe(
      "https://github.com/acme/widgets",
    );
  });

  test("follows a Link header when a server pages below the requested size", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async (url) => {
      calls += 1;
      const page = new URL(url).searchParams.get("page");
      if (page === "1") {
        return Response.json([{ id: 1, name: "one", color: "111111" }], {
          headers: {
            link: `<${url}&page=2>; rel="next", <${url}&page=2>; rel="last"`,
          },
        });
      }
      return Response.json([{ id: 2, name: "two", color: "222222" }]);
    };
    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });
    const labels = await client.labels();
    expect(labels.map((label) => label.name)).toEqual(["one", "two"]);
    expect(calls).toBe(2);
  });

  test("the real client and the importer agree on the wire", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        const repo = "/api/v1/repos/acme/widgets";
        if (path === repo) {
          return Response.json({
            full_name: "acme/widgets",
            name: "widgets",
            owner: { login: "acme" },
            description: "Over HTTP",
            private: false,
            default_branch: "main",
            created_at: "2024-01-01T00:00:00Z",
            updated_at: "2024-01-02T00:00:00Z",
          });
        }
        if (path === `${repo}/labels`) {
          return Response.json([{ id: 1, name: "bug", color: "#ff0000", description: "" }]);
        }
        if (path === `${repo}/milestones` || path === `${repo}/pulls`) return Response.json([]);
        if (path === `${repo}/releases`) return Response.json([]);
        if (path === `${repo}/issues`) {
          return Response.json([
            {
              id: 1,
              number: 1,
              title: "From HTTP",
              body: "The source client and importer saw the same thing.",
              state: "open",
              created_at: "2024-01-03T00:00:00Z",
              updated_at: "2024-01-03T00:00:00Z",
              user: { login: "alice" },
              labels: [{ name: "bug" }],
              assignees: [],
            },
          ]);
        }
        if (path === `${repo}/issues/1/comments`) return Response.json([]);
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const h = await harness();
      const source = createSourceClient({
        from: `http://127.0.0.1:${server.port}`,
        token: "secret",
        repository: "acme/widgets",
      });
      const report = await runImport({
        source,
        store: h.store,
        ledger: h.ledger,
        enroute: h.enroute,
        authors: AUTHORS,
        now: () => NOW,
      });

      expect(report.sourceApi).toBe(`http://127.0.0.1:${server.port}/api/v1`);
      expect(report.tallies.label.imported).toBe(1);
      expect(report.tallies.issue.imported).toBe(1);
      const issue = await h.store.repo(KEY).issues.get("1");
      expect(issue).toMatchObject({ title: "From HTTP", labels: ["bug"] });
      expect(await h.store.repo(KEY).labels.get("bug")).toMatchObject({ color: "ff0000" });
    } finally {
      await server.stop(true);
    }
  });
});
