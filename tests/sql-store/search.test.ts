import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, harness, issue } from "./fixtures";

afterEach(cleanup);

describe("search", () => {
  test("the record, the search row and the FTS index move together", async () => {
    const { store, driver } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(
      issue("1", 1, 1, { title: "Widget explodes", body: "the widget exploded" }),
      0,
    );
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["explodes"]),
    ).toEqual([{ title: "Widget explodes" }]);
    expect(
      await driver.query("SELECT id FROM search WHERE kind = ? AND scope = ?", [
        "issues",
        "acme/widgets",
      ]),
    ).toEqual([{ id: "1" }]);

    await issues.put(issue("1", 1, 2, { title: "Widget fixed", body: "repaired and calm" }), 1);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["explodes"]),
    ).toEqual([]);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["fixed"]),
    ).toEqual([{ title: "Widget fixed" }]);

    await issues.delete("1", 2);
    expect(await driver.query("SELECT id FROM search WHERE id = ?", ["1"])).toEqual([]);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["fixed"]),
    ).toEqual([]);
  });
});
