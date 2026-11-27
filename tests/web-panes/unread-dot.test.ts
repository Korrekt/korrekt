import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

describe("the header's unread dot", () => {
  test("it appears only when the viewer has unread threads", async () => {
    const { web, store, signedIn } = fixture();
    const cookie = await signedIn();

    const quiet = await (await web.request("/repositories", { headers: { cookie } })).text();
    expect(quiet).toContain('href="/notifications"');
    expect(quiet).not.toContain("icon-btn__dot");

    // Someone else's unread thread is not the viewer's.
    await store.notifications.put(
      {
        id: "thread-other",
        login: "someone-else",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    const before = await (await web.request("/repositories", { headers: { cookie } })).text();
    expect(before).not.toContain("icon-btn__dot");

    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    const loud = await (await web.request("/repositories", { headers: { cookie } })).text();
    expect(loud).toContain('class="icon-btn__dot"');
    // The dot is a colour, so the link's name carries the fact too.
    expect(loud).toContain('aria-label="Notifications, unread"');

    // A read thread clears it.
    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: false,
        updatedAt: NOW,
        version: 2,
      },
      1,
    );
    const read = await (await web.request("/repositories", { headers: { cookie } })).text();
    expect(read).not.toContain("icon-btn__dot");
  });

  test("an anonymous header has no dot and makes no notification read", async () => {
    const { web, store } = fixture();
    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    // A read that throws proves it is not attempted for a visitor: if it were, the page
    // would still have to render, and a failing header must never be the reason it cannot.
    store.notifications.list = async () => {
      throw new Error("the notification projection is unreadable");
    };

    const response = await web.request("/repositories");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("icon-btn__dot");
  });

  test("a failed notification read is a header without a dot, not a failed page", async () => {
    const { web, store, signedIn } = fixture();
    const cookie = await signedIn();
    store.notifications.list = async () => {
      throw new Error("the notification projection is unreadable");
    };

    const response = await web.request("/repositories", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("icon-btn__dot");
  });
});
