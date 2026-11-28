import { afterEach, describe, expect, test } from "bun:test";

import { homeEvents, windowMs, readWindow } from "../src/web/home/events";
import { createJsonlStore } from "../src/store/store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The home radar's read (0106).
 *
 * The unit matters more than it looks: the store's clock is epoch *seconds*, and a window
 * computed in milliseconds puts `since` in 1970 and clamps every ball to the right edge.
 * These cases assert the window in the unit the records actually carry.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000;
const HOUR = 3_600;

async function withRepo() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-home-"));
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
  const repo = store.repo("acme/widgets");
  const put = async (number: number, at: number, assignees: string[] = []) =>
    repo.issues.put(
      {
        id: String(number),
        version: 1,
        number,
        title: `Issue ${number}`,
        body: "",
        state: "open",
        author: { sub: `user-${number}`, login: "anner" },
        assignees,
        labels: [],
        createdAt: at,
        updatedAt: at,
      } as never,
      0,
    );
  return { store, put };
}

describe("the home radar's window", () => {
  test("the window is seconds, and a record outside it is not drawn", async () => {
    const { store, put } = await withRepo();
    await put(1, NOW - 60);
    await put(2, NOW - 12 * HOUR);
    await put(3, NOW - 30 * HOUR);

    const { lanes, events } = await homeEvents({
      store,
      repos: ["acme/widgets"],
      now: NOW,
      since: NOW - 24 * HOUR,
      viewer: "octocat",
    });

    // 30 h ago is outside a 24 h window; the other two are inside and near their own times.
    expect(events.map((event) => event.number)).toEqual([2, 1]);
    expect(lanes[0]?.events).toHaveLength(2);
    // The window itself is in seconds, which is what put this test on the right side of the
    // 1970 bug in the first place.
    expect(windowMs("24h")).toBe(24 * HOUR);
    expect(readWindow("nonsense")).toBe("24h");
  });

  test("a record that names the viewer is marked, and one that does not is not", async () => {
    const { store, put } = await withRepo();
    await put(1, NOW - 60, ["octocat"]);
    await put(2, NOW - 120, ["someone-else"]);

    const { events } = await homeEvents({
      store,
      repos: ["acme/widgets"],
      now: NOW,
      since: NOW - 24 * HOUR,
      viewer: "octocat",
    });
    expect(events.filter((event) => event.mine).map((event) => event.number)).toEqual([1]);
  });

  test("branch tips are one ball a minute, not one per branch", async () => {
    const { store } = await withRepo();
    const at = NOW - 300;
    const { events } = await homeEvents({
      store,
      repos: ["acme/widgets"],
      now: NOW,
      since: NOW - 24 * HOUR,
      viewer: "octocat",
      branches: async () => [
        { name: "main", at },
        { name: "release/0.4", at: at + 5 },
        { name: "stale", at: NOW - 40 * HOUR },
      ],
    });

    const pushes = events.filter((event) => event.kind === "push");
    // Two tips inside one minute are one push; the tip outside the window is not drawn.
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.title).toBe("2 branches");
    // A ref carries no author: the substrate keeps the tip, not who moved it.
    expect(pushes[0]?.actor).toBe("");
  });

  test("a repository with nothing in the window keeps its lane", async () => {
    const { store } = await withRepo();
    const { lanes } = await homeEvents({
      store,
      repos: ["acme/widgets"],
      now: NOW,
      since: NOW - 24 * HOUR,
      viewer: "octocat",
    });
    expect(lanes).toHaveLength(1);
    expect(lanes[0]?.events).toEqual([]);
  });
});
