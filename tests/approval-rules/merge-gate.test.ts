import { describe, expect, test } from "bun:test";

import { approvalRefusal } from "../../src/policy/merge";
import { evaluate, rule } from "./fixtures";

describe("the merge gate's shared refusal", () => {
  test("an unmet evaluation becomes the same 405 sentence everywhere", () => {
    const evaluation = evaluate(
      [
        rule({
          id: "backend",
          pattern: "tofu/backend/**",
          mode: "path",
          approvers: [{ kind: "team", subject: "acme/backend" }],
        }),
      ],
      ["tofu/backend/main.go"],
      [],
    );
    const refusal = approvalRefusal(evaluation);
    expect(refusal?.status).toBe(405);
    expect(refusal?.message).toBe(evaluation.message);
    expect(approvalRefusal({ satisfied: true, message: "Ready" })).toBeUndefined();
    expect(approvalRefusal(undefined)).toBeUndefined();
  });
});
