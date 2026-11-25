import { afterEach, describe, expect, test } from "bun:test";
import { findReferences, MAX_REFERENCES_PER_BODY } from "../../src/store/links";
import { cleanup } from "./fixtures";

afterEach(cleanup);

describe("references written in a body", () => {
  test("a number and an owner/repo number are both references", () => {
    expect(findReferences("blocks #2 and acme/widgets#7")).toEqual([
      { number: 2 },
      { scope: "acme/widgets", number: 7 },
    ]);
  });

  test("the same reference twice is recorded once, in the order written", () => {
    expect(findReferences("#4 then #2 then #4 again")).toEqual([{ number: 4 }, { number: 2 }]);
  });

  test("code, headings, entities and URL fragments are not references", () => {
    const body = [
      "## 4 not a reference",
      "`#5` inline code",
      "```",
      "#6 in a fence",
      "```",
      "a &#39; entity",
      "https://example.test/page#8",
    ].join("\n");
    expect(findReferences(body)).toEqual([]);
  });

  test("#0 is not a record, and a body with no references answers nothing", () => {
    expect(findReferences("#0")).toEqual([]);
    expect(findReferences("")).toEqual([]);
  });

  test("one body cannot record without bound", () => {
    const body = Array.from({ length: MAX_REFERENCES_PER_BODY + 10 }, (_, i) => `#${i + 1}`).join(
      " ",
    );
    expect(findReferences(body)).toHaveLength(MAX_REFERENCES_PER_BODY);
  });
});
