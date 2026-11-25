import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { NOW, target, startTarget, stopTarget, cleanup, fixture } from "./fixtures";

beforeAll(startTarget);
afterAll(stopTarget);
afterEach(cleanup);

describe("delivery timestamps", () => {
  test("are recorded in seconds, which is what every projection assumes", async () => {
    const { store, webhooks } = await fixture({ allowPrivate: true });
    const hook = {
      id: "321",
      url: `http://127.0.0.1:${target.port}/hook`,
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    };
    await store.repo("acme/widgets").webhooks.put(hook, 0);

    const delivery = await webhooks.deliver({
      repo: "acme/widgets",
      webhook: hook,
      event: "push",
    });
    // A millisecond clock here renders as the year 58857 in every delivery list.
    expect(delivery.createdAt).toBe(NOW);
  });
});
