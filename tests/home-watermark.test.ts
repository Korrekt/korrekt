import { describe, expect, test } from "bun:test";

import { homeWatermark } from "../src/web/routes/home-live";
import type { WebRuntime } from "../src/web/runtime/chain";

/**
 * The home feed's watermark (0107).
 *
 * Home's revision is the set of the reader's repositories, so the string has to move when
 * any of them moves and stay still when a read cannot answer — a store that fails must not
 * reload a page in front of somebody who changed nothing.
 */
function runtime(revisions: Record<string, { total: number; latest?: number } | undefined>) {
  return {
    deps: {
      deps: {
        store: {
          repositoryRevision: async (key: string) => revisions[key],
        },
      },
    },
  } as unknown as WebRuntime;
}

describe("the home feed's watermark", () => {
  test("it is one marker per repository, in a stable order", async () => {
    const rt = runtime({
      "b/two": { total: 2, latest: 1000 },
      "a/one": { total: 1 },
    });
    const marker = await homeWatermark(rt, ["b/two", "a/one"]);
    expect(marker).toBe("a/one=1:;b/two=2:1970-01-01T00:16:40.000Z");
  });

  test("a read that cannot answer is not a change", async () => {
    const rt = runtime({ "a/one": { total: 1 }, "b/two": undefined });
    expect(await homeWatermark(rt, ["a/one", "b/two"])).toBeUndefined();
  });

  test("no repositories is an empty marker, not a failure", async () => {
    expect(await homeWatermark(runtime({}), [])).toBe("");
  });
});
