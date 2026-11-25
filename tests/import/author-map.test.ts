import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthorMapError, loadAuthorMap } from "../../src/import/authors";
import { dirs } from "./fixtures";

describe("author map", () => {
  async function mapFile(body: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-import-authors-"));
    dirs.push(dir);
    const path = join(dir, "authors.json");
    await writeFile(path, body, "utf8");
    return path;
  }

  test("normalises keys and trims values so a login is matched case-insensitively", async () => {
    const map = await loadAuthorMap(
      await mapFile(JSON.stringify({ " Old-Bob ": " robert ", Alice: "alice" })),
    );
    expect(map.get("old-bob")).toBe("robert");
    expect(map.get("alice")).toBe("alice");
  });

  test("refuses a map that could silently mis-attribute somebody", async () => {
    await expect(loadAuthorMap(await mapFile("[]"))).rejects.toBeInstanceOf(AuthorMapError);
    await expect(
      loadAuthorMap(await mapFile(JSON.stringify({ alice: "" }))),
    ).rejects.toBeInstanceOf(AuthorMapError);
    await expect(
      loadAuthorMap(await mapFile(JSON.stringify({ alice: "../bob" }))),
    ).rejects.toBeInstanceOf(AuthorMapError);
    await expect(loadAuthorMap(await mapFile("not json"))).rejects.toBeInstanceOf(AuthorMapError);
  });
});
