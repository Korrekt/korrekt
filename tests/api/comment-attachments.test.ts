import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import type { CommentRecord } from "../../src/store/types";
import { MemoryObjects, NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

/**
 * Files on a comment (0099).
 *
 * A comment is a record, so the ledger is a list on it exactly as an issue's is (0095).
 * What these pin is where it differs: the key is the comment's, the ledger moves with the
 * comment, and the bytes go when the comment — or the issue it belongs to — does.
 */

interface FileJson {
  id: number;
  name: string;
  size: number;
  content_type: string;
  browser_download_url: string;
}

async function withComment() {
  const objects = new MemoryObjects();
  const built = await fixture({ objects });
  const issue = await json<{ number: number }>(
    await built.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "A record with a trace", body: "It breaks." }),
    }),
  );
  const comment = await json<{ id: number }>(
    await built.request(`/api/v3/repos/acme/widgets/issues/${issue.number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Here is the trace." }),
    }),
  );
  const base = `/api/v3/repos/acme/widgets/issues/comments/${comment.id}`;
  const upload = (body: RequestInit["body"], name = "trace.log", init: RequestInit = {}) =>
    built.request(`${base}/attachments?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...(init.headers as Record<string, string>) },
      body,
      ...init,
    });
  return { ...built, objects, number: issue.number, comment: comment.id, base, upload };
}

describe("a file on a comment is the same ledger on another record (0099)", () => {
  test("an upload is an object, and the comment, its list and the download agree", async () => {
    const { request, upload, objects, store, base, comment } = await withComment();

    const created = await upload("the trace the writer pasted");
    expect(created.status).toBe(201);
    const file = await json<FileJson>(created);
    expect(file.name).toBe("trace.log");
    expect(file.content_type).toBe("text/plain");
    expect(file.browser_download_url).toContain(`/issues/comments/${comment}/attachments/`);

    // The comment id is the prefix: one key shape for an issue comment and a pull comment.
    const key = [...objects.items.keys()][0] as string;
    expect(key).toMatch(
      /^acme\/widgets\/comments\/[0-9a-f-]+\/attachments\/[0-9a-f-]+-trace\.log$/,
    );
    expect(new TextDecoder().decode(objects.items.get(key))).toBe("the trace the writer pasted");

    const stored = (await store.repo("acme/widgets").comments.list())[0] as CommentRecord;
    expect(stored.attachments?.[0]?.key).toBe(key);

    const listed = (await json(await request(`${base}/attachments`))) as FileJson[];
    expect(listed.map((row) => row.name)).toEqual(["trace.log"]);

    const download = await request(`${base}/attachments/${file.id}`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("the trace the writer pasted");
    expect(download.headers.get("content-type")).toBe("text/plain");
    expect(download.headers.get("content-disposition")).toContain("trace.log");
  });

  test("the comment document carries its files, so the pane reads them with the words", async () => {
    const { request, upload, number } = await withComment();
    await upload("one", "one.txt");
    await upload("two", "two.txt");

    const comments = (await json(
      await request(`/api/v3/repos/acme/widgets/issues/${number}/comments`),
    )) as Array<{ id: number; attachments: FileJson[] }>;
    expect(comments[0]?.attachments.map((row) => row.name)).toEqual(["one.txt", "two.txt"]);

    // And the issue's own list does not pay for it: a page of issues is not a page of files.
    const rows = (await json(await request("/api/v3/repos/acme/widgets/issues"))) as Array<
      Record<string, unknown>
    >;
    expect(rows[0]).not.toHaveProperty("attachments");
  });

  test("an empty body and an over-long name are refused, and nothing is stored", async () => {
    const { upload, objects } = await withComment();

    const empty = await upload("");
    expect(empty.status).toBe(422);
    expect(((await json(empty)) as { message: string }).message).toContain("empty");

    const long = await upload("small enough", `${"a".repeat(201)}.txt`);
    expect(long.status).toBe(422);
    expect(((await json(long)) as { message: string }).message).toContain("200");

    expect(objects.items.size).toBe(0);
  });

  test("an unknown comment is a 404, not a file on some other record", async () => {
    const { request } = await withComment();
    const missing = await request(
      "/api/v3/repos/acme/widgets/issues/comments/999999/attachments?name=x.txt",
      { method: "POST", headers: { "content-type": "text/plain" }, body: "bytes" },
    );
    expect(missing.status).toBe(404);
  });

  test("delete removes the object and the row, and each change is audited", async () => {
    const { request, upload, objects, store, base } = await withComment();
    const file = (await json(await upload("delete me"))) as FileJson;
    const key = [...objects.items.keys()][0] as string;

    const removed = await request(`${base}/attachments/${file.id}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect(objects.items.has(key)).toBe(false);
    expect((await json(await request(`${base}/attachments`))) as FileJson[]).toEqual([]);

    const audit = (await store.audit.list())
      .filter((row) => row.action === "comment.attachment")
      .map((row) => row.detail?.added);
    expect(audit).toEqual([true, false]);
  });

  test("a reader may list and download but may not upload or delete", async () => {
    const { upload, base, request } = await withComment();
    const file = (await json(await upload("read only"))) as FileJson;
    const reader = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-comment-reader",
      },
      "test-secret",
    );
    const asReader = (path: string, init: RequestInit = {}) =>
      request(path, { ...init, headers: { authorization: `Bearer ${reader}` } });

    expect((await asReader(`${base}/attachments`)).status).toBe(200);
    expect((await asReader(`${base}/attachments/${file.id}`)).status).toBe(200);
    expect(
      (
        await asReader(`${base}/attachments?name=x.txt`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "nope",
        })
      ).status,
    ).toBe(403);
    expect((await asReader(`${base}/attachments/${file.id}`, { method: "DELETE" })).status).toBe(
      403,
    );
  });

  test("deleting the comment takes its bytes with it", async () => {
    const { request, upload, objects, base } = await withComment();
    await upload("goes with the comment");

    const removed = await request(base, { method: "DELETE" });
    expect(removed.status).toBe(204);
    // The ledger went with the row, so the bytes it named go too: a deleted comment must
    // not leave a file nothing can reach.
    expect(objects.items.size).toBe(0);
  });

  test("deleting the issue takes its comments' bytes as well as its own", async () => {
    const { upload, objects, request, number } = await withComment();
    await upload("goes with the issue");
    await request(`/api/v3/repos/acme/widgets/issues/${number}/attachments?name=own.txt`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "on the issue itself",
    });
    expect(objects.items.size).toBe(2);

    const removed = await request(`/api/v3/repos/acme/widgets/issues/${number}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect(objects.items.size).toBe(0);
  });

  test("the pane posts every file chosen, not only the last one", async () => {
    const { app } = await withComment();
    const cookie = await sessionCookie(app);
    const next = "/acme/widgets/issues?selected=1";

    const form = new FormData();
    form.set("body", "Two traces");
    form.set("next", next);
    form.append("file", new File(["first"], "one.log", { type: "text/plain" }));
    form.append("file", new File(["second"], "two.log", { type: "text/plain" }));
    const posted = await app.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(posted.status).toBe(303);

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain("one.log");
    expect(page).toContain("two.log");
  });

  test("the pane posts a reply with a file, and draws the file under the words", async () => {
    const { app } = await withComment();
    const cookie = await sessionCookie(app);
    const next = "/acme/widgets/issues?selected=1";

    const form = new FormData();
    form.set("body", "With the trace attached");
    form.set("next", next);
    form.append("file", new File(["from the pane"], "pane.log", { type: "text/plain" }));
    const posted = await app.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(posted.status).toBe(303);
    expect(posted.headers.get("location")).toBe(next);

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain("pane.log");
    expect(page).toContain("/acme/widgets/issues/comments/");
    // The reply form carries the file input, or nothing above could have been posted from
    // the console at all.
    expect(page).toContain('enctype="multipart/form-data"');
    expect(page).toContain('name="file"');
  });
});
