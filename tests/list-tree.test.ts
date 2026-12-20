import { describe, expect, test } from "bun:test";

import { concat, lengthDelimited, objectId, text, varintField } from "./proto";

import {
  collectListTree,
  decodeListTreeResponse,
  encodeListTreeRequest,
  type ListTreePage,
} from "../src/enroute/api/objects/tree";
import { Reader } from "../src/enroute/hooks/wire";

const ID = "9f2c1b7e4a8d3c5f6b0e2a1d4c7f8b3e5a6d9c0f";

/** A `TreeEntry`: path=1, kind=2 (3 is a blob), object_id=3. */
function entry(path: string): Uint8Array {
  return concat(text(1, path), varintField(2, 3), objectId(3, ID));
}

describe("ListTree over the wire", () => {
  test("a page names the next one", () => {
    const page = decodeListTreeResponse(
      concat(lengthDelimited(1, entry("README.md")), text(3, "page-2"), varintField(2, 1)),
    );

    expect(page.nextPageToken).toBe("page-2");
    expect(page.entries).toEqual([{ path: "README.md", kind: "blob", objectId: ID }]);
  });

  test("the last page carries no token", () => {
    const page = decodeListTreeResponse(concat(lengthDelimited(1, entry("src/app.ts"))));

    expect(page.nextPageToken).toBe("");
  });

  test("a request carries the token in page_token (field 7)", () => {
    const bytes = encodeListTreeRequest("acme/widgets", ID, "page-2");
    const reader = new Reader(bytes);
    const fields: number[] = [];

    while (!reader.done) {
      const { field, wire } = reader.tag();
      fields.push(field);
      if (field === 7) expect(reader.string()).toBe("page-2");
      else reader.skip(wire);
    }

    expect(fields).toContain(7);
  });

  test("a first request sends no token", () => {
    const reader = new Reader(encodeListTreeRequest("acme/widgets", ID));
    const fields: number[] = [];

    while (!reader.done) {
      const { field, wire } = reader.tag();
      fields.push(field);
      reader.skip(wire);
    }

    expect(fields).toEqual([1, 2]);
  });
});

describe("collectListTree", () => {
  const pages: Record<string, ListTreePage> = {
    "": {
      entries: [{ path: "a", kind: "blob", objectId: ID }],
      nextPageToken: "p2",
    },
    p2: {
      entries: [{ path: "b", kind: "blob", objectId: ID }],
      nextPageToken: "",
    },
  };

  const emptyPage: ListTreePage = { entries: [], nextPageToken: "" };

  test("walks every page before calling the listing complete", async () => {
    const asked: string[] = [];
    const result = await collectListTree(async (token) => {
      asked.push(token);
      return pages[token] ?? emptyPage;
    }, 10);

    expect(asked).toEqual(["", "p2"]);
    expect(result.entries.map((item) => item.path)).toEqual(["a", "b"]);
    expect(result.truncated).toBe(false);
  });

  test("stopping at the ceiling means the answer is a prefix", async () => {
    const result = await collectListTree(async (token) => pages[token] ?? emptyPage, 1);

    expect(result.entries).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  test("a token that comes back a second time ends the walk", async () => {
    let asked = 0;
    const result = await collectListTree(async () => {
      asked += 1;
      return { entries: [{ path: "a", kind: "blob", objectId: ID }], nextPageToken: "p1" };
    }, 10);

    expect(asked).toBe(2);
    expect(result.truncated).toBe(true);
  });
});
