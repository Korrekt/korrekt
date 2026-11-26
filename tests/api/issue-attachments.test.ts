import { describe, expect, test } from "bun:test";

import { config } from "../../src/config";
import { mintToken } from "../../src/enroute/hooks/token";
import type { ObjectStore, StoredObject } from "../../src/store/objects";
import type { IssueRecord } from "../../src/store/types";
import { NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

/** The smallest ObjectStore the routes use, with the bytes kept where a test can see them. */
class MemoryObjects implements ObjectStore {
  readonly items = new Map<string, Uint8Array>();

  async put(key: string, body: Uint8Array | Blob): Promise<void> {
    this.items.set(
      key,
      body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer()),
    );
  }

  async putFile(key: string, path: string): Promise<void> {
    this.items.set(key, new Uint8Array(await Bun.file(path).arrayBuffer()));
  }

  async get(key: string): Promise<StoredObject | undefined> {
    const bytes = this.items.get(key);
    if (!bytes) return undefined;
    return { body: new Response(bytes).body as ReadableStream<Uint8Array>, size: bytes.length };
  }

  async head(key: string): Promise<{ size: number } | undefined> {
    const bytes = this.items.get(key);
    return bytes ? { size: bytes.length } : undefined;
  }

  async delete(key: string): Promise<void> {
    this.items.delete(key);
  }

  async deletePrefix(prefix: string): Promise<void> {
    for (const key of [...this.items.keys()]) {
      if (key.startsWith(prefix)) this.items.delete(key);
    }
  }
}

interface AttachmentJson {
  id: number;
  name: string;
  size: number;
  content_type: string;
  browser_download_url: string;
  created_at: string;
  uploader: { login: string } | null;
}

async function withIssue() {
  const objects = new MemoryObjects();
  const built = await fixture({ objects });
  const created = await built.request("/api/v3/repos/acme/widgets/issues", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "A record with files", body: "It breaks." }),
  });
  const issue = await json<{ number: number }>(created);
  const base = `/api/v3/repos/acme/widgets/issues/${issue.number}/attachments`;
  const upload = (body: RequestInit["body"], name = "notes.txt", init: RequestInit = {}) =>
    built.request(`${base}?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...(init.headers as Record<string, string>) },
      body,
      ...init,
    });
  return { ...built, objects, number: issue.number, base, upload };
}

describe("a file on an issue is stored like a release asset (0095)", () => {
  test("an upload is an object, and list and download answer the same bytes", async () => {
    const { request, upload, objects, base, store } = await withIssue();

    const uploaded = (await json(await upload("hello from the issue"))) as AttachmentJson;
    expect(uploaded.size).toBe(20);
    expect(uploaded.name).toBe("notes.txt");
    expect(uploaded.content_type).toBe("text/plain");
    expect(uploaded.uploader?.login).toBe("octocat");
    expect(uploaded.browser_download_url).toContain("/issues/1/attachments/");

    const key = [...objects.items.keys()][0] as string;
    expect(key).toMatch(/^acme\/widgets\/issues\/1\/attachments\/[0-9a-f-]+-notes\.txt$/);
    expect(new TextDecoder().decode(objects.items.get(key))).toBe("hello from the issue");

    const ledger = (await store.repo("acme/widgets").issues.get("1")) as IssueRecord;
    expect(ledger.attachments?.[0]?.key).toBe(key);

    const listed = (await json(await request(base))) as AttachmentJson[];
    expect(listed.map((row) => row.name)).toEqual(["notes.txt"]);

    const download = await request(`${base}/${uploaded.id}`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("hello from the issue");
    expect(download.headers.get("content-type")).toBe("text/plain");
    expect(download.headers.get("content-disposition")).toContain("notes.txt");
  });

  test("a name with a quote, a newline and a non-ASCII letter still downloads", async () => {
    const { request, upload, base } = await withIssue();
    const name = 'odd"name\ncafé.txt';
    const uploaded = (await json(
      await upload("bytes under a hostile name", name),
    )) as AttachmentJson;

    const download = await request(`${base}/${uploaded.id}`);
    expect(download.status).toBe(200);
    const header = download.headers.get("content-disposition") ?? "";
    // The quote is escaped inside the quoted parameter, the newline is gone, and the
    // non-ASCII name rides in `filename*` where it cannot break the header (0095).
    expect(header).toContain('filename="odd\\"namecaf_.txt"');
    expect(header).toContain("filename*=UTF-8''odd%22namecaf%C3%A9.txt");
    expect(header).not.toMatch(/[\r\n]/);
    expect(await download.text()).toBe("bytes under a hostile name");
  });

  test("a name longer than 200 characters is refused before the body is read", async () => {
    const { upload, objects } = await withIssue();
    const refused = await upload("small enough", `${"a".repeat(201)}.txt`);
    expect(refused.status).toBe(422);
    expect(((await json(refused)) as { message: string }).message).toContain("200");
    expect(objects.items.size).toBe(0);
  });

  test("an empty body is refused and nothing is stored", async () => {
    const { upload, objects } = await withIssue();
    const refused = await upload("");
    expect(refused.status).toBe(422);
    expect(objects.items.size).toBe(0);
  });

  test("a body larger than the configured limit is refused after it arrives", async () => {
    const { upload, objects } = await withIssue();
    // `config` is read-only at the type level, which is the point; a limit test has to
    // reach past it and put the value back, or every later test inherits four bytes.
    const mutable = config as unknown as { maxAssetBytes: number };
    const limit = mutable.maxAssetBytes;
    mutable.maxAssetBytes = 4;
    try {
      const refused = await upload("more than four bytes");
      expect(refused.status).toBe(422);
      expect(objects.items.size).toBe(0);
    } finally {
      mutable.maxAssetBytes = limit;
    }
  });

  test("delete removes the object and the row, and each change is audited", async () => {
    const { request, upload, objects, base, store } = await withIssue();
    const uploaded = (await json(await upload("delete me"))) as AttachmentJson;
    const key = [...objects.items.keys()][0] as string;

    const removed = await request(`${base}/${uploaded.id}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect(objects.items.has(key)).toBe(false);

    const ledger = (await store.repo("acme/widgets").issues.get("1")) as IssueRecord;
    expect(ledger.attachments ?? []).toHaveLength(0);

    const listed = (await json(await request(base))) as AttachmentJson[];
    expect(listed).toEqual([]);

    const audit = (await store.audit.list())
      .filter((row) => row.action === "issue.attachment")
      .map((row) => row.detail?.added);
    expect(audit).toEqual([true, false]);
  });

  test("a reader may list and download but may not upload or delete", async () => {
    const { upload, base, request } = await withIssue();
    const uploaded = (await json(await upload("read only"))) as AttachmentJson;
    const reader = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-reader",
      },
      "test-secret",
    );
    const asReader = (path: string, init: RequestInit = {}) =>
      request(path, { ...init, headers: { authorization: `Bearer ${reader}` } });

    expect((await asReader(base)).status).toBe(200);
    expect((await asReader(`${base}/${uploaded.id}`)).status).toBe(200);

    const refusedUpload = await asReader(`${base}?name=x.txt`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "nope",
    });
    expect(refusedUpload.status).toBe(403);

    const refusedDelete = await asReader(`${base}/${uploaded.id}`, { method: "DELETE" });
    expect(refusedDelete.status).toBe(403);
  });

  test("the pane draws the Files block, and the issue list does not carry it", async () => {
    const { app, upload, request } = await withIssue();
    const uploaded = (await json(await upload("seen in the pane"))) as AttachmentJson;
    const cookie = await sessionCookie(app);

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain("<dt>Files</dt>");
    expect(page).toContain("notes.txt");
    expect(page).toContain(`/acme/widgets/issues/1/attachments/${uploaded.id}`);
    expect(page).toContain('enctype="multipart/form-data"');

    // The list is what a page of issues reads: a ledger per row would be a read per row.
    const rows = (await json(await request("/api/v3/repos/acme/widgets/issues"))) as Array<
      Record<string, unknown>
    >;
    expect(rows[0]).not.toHaveProperty("attachments");
  });

  test("the console uploads, downloads and removes through the same ledger", async () => {
    const { app, number, base } = await withIssue();
    const cookie = await sessionCookie(app);
    const next = `/acme/widgets/issues?selected=${number}`;

    const form = new FormData();
    form.set("file", new File(["from the console"], "pane.txt", { type: "text/plain" }));
    form.set("next", next);
    const uploaded = await app.request(`/acme/widgets/issues/${number}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(uploaded.status).toBe(303);
    expect(uploaded.headers.get("location")).toBe(next);

    const [row] = (await json(
      await app.request(base, { headers: { cookie } }),
    )) as AttachmentJson[];
    expect(row?.name).toBe("pane.txt");

    const download = await app.request(`/acme/widgets/issues/${number}/attachments/${row?.id}`, {
      headers: { cookie },
    });
    expect(await download.text()).toBe("from the console");
    expect(download.headers.get("content-disposition")).toContain("pane.txt");

    const removed = await app.request(
      `/acme/widgets/issues/${number}/attachments/${row?.id}/delete`,
      {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ next }).toString(),
      },
    );
    expect(removed.status).toBe(303);
    const left = (await json(await app.request(base, { headers: { cookie } }))) as AttachmentJson[];
    expect(left).toEqual([]);
  });
});
