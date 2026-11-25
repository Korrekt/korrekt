import { describe, expect, test } from "bun:test";

import { KEY } from "./fixtures";
import { harness, run } from "./support";

describe("repository metadata", () => {
  test("carries homepage, topics and archived from the source", async () => {
    const h = await harness();
    h.data.repository.homepage = "https://widgets.example";
    h.data.repository.topics = ["Widgets", "Tools"];
    h.data.repository.archived = true;

    await run(h);
    expect(await h.store.repositories.get(KEY)).toMatchObject({
      homepage: "https://widgets.example",
      topics: ["tools", "widgets"],
      archived: true,
    });
  });

  test("an existing repository is used as-is, metadata included", async () => {
    const h = await harness();
    await h.store.repositories.put(
      {
        id: KEY,
        key: KEY,
        description: "Written here, not imported",
        homepage: "https://local.example",
        topics: ["kept"],
        private: false,
        archived: true,
        defaultBranch: "main",
        createdAt: 500,
        updatedAt: 600,
        createdBy: { sub: "local", login: "carol" },
        version: 1,
      },
      0,
    );

    const report = await run(h);
    expect(report.repository).toBe("exists");
    expect(await h.store.repositories.get(KEY)).toMatchObject({
      description: "Written here, not imported",
      homepage: "https://local.example",
      topics: ["kept"],
      archived: true,
      updatedAt: 600,
    });
  });
});
