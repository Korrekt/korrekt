import { describe, expect, test } from "bun:test";
import { createSealedStore } from "../../src/auth/sealed";
import { NOW } from "./fixtures";

describe("sealed state", () => {
  test("round-trips and refuses tampering or expiry", async () => {
    const sealed = createSealedStore("secret");
    const token = await sealed.seal({ state: "s" }, NOW, 60);
    expect(await sealed.open(token ?? "", NOW + 1)).toEqual({ state: "s" });
    expect(await sealed.open(`${token}x`, NOW + 1)).toBeUndefined();
    expect(await sealed.open(token ?? "", NOW + 61)).toBeUndefined();
  });
});
