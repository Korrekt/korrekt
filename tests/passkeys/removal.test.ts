import { describe, expect, test } from "bun:test";

import { es256Credential, register, setup } from "./fixtures";

describe("passkeys: removal", () => {
  test("only the owning account may remove a credential", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const view = await register(service, "alice", fixture);
    expect(await service.removePasskey("bob", view.id)).toBe(false);
    expect(await service.removePasskey("alice", view.id)).toBe(true);
    expect(await service.listPasskeys("alice")).toHaveLength(0);
  });
});
