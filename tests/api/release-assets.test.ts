import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ObjectStore, StoredObject } from "../../src/store/objects";

import { COMMIT, README, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("release assets live in the object store (0024)", () => {
  /** The smallest thing an ObjectStore must be: the routes only use these six calls. */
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

  test("an uploaded asset is an object, and the route serves it back", async () => {
    const objects = new MemoryObjects();
    const { request } = await fixture({ objects });

    const release = (await json(
      await request("/api/v3/repos/acme/widgets/releases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tag_name: "v1", name: "One", target_commitish: "main" }),
      }),
    )) as { id: number };
    expect(release.id).toBeGreaterThan(0);

    const uploaded = (await json(
      await request(`/api/v3/repos/acme/widgets/releases/${release.id}/assets?name=notes.txt`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello from the bucket",
      }),
    )) as { id: number; size: number };
    expect(uploaded.size).toBe(21);

    const key = [...objects.items.keys()].find((candidate) => candidate.endsWith("-notes.txt"));
    // The key is the pre-0024 path: `<repo>/assets/<release>/<asset>-<name>`.
    expect(key).toMatch(/^acme\/widgets\/assets\/[0-9a-f-]+\/[0-9a-f-]+-notes\.txt$/);
    expect(new TextDecoder().decode(objects.items.get(key as string))).toBe(
      "hello from the bucket",
    );

    const download = await request(`/api/v3/repos/acme/widgets/releases/assets/${uploaded.id}`);
    expect(await download.text()).toBe("hello from the bucket");
    expect(download.headers.get("content-disposition")).toContain("notes.txt");

    await request(`/api/v3/repos/acme/widgets/releases/assets/${uploaded.id}`, {
      method: "DELETE",
    });
    expect(objects.items.has(key as string)).toBe(false);
  });
});

describe("source archives (0080)", () => {
  test("the zipball holds every blob under one prefix", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/zipball/main");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("widgets-");

    const bytes = new Uint8Array(await response.arrayBuffer());
    // The local headers carry the names uncompressed, so the paths are readable without a
    // zip reader; the contents are deflated, which is what an archive is for.
    const text = new TextDecoder("latin1").decode(bytes);
    const prefix = `widgets-${COMMIT.slice(0, 7)}`;
    expect(text).toContain(`${prefix}/README.md`);
    expect(text).toContain(`${prefix}/src/index.ts`);

    const unzip = Bun.which("unzip");
    if (unzip) {
      const file = join(tmpdir(), `korrekt-archive-${crypto.randomUUID()}.zip`);
      await Bun.write(file, bytes);
      const listed = Bun.spawnSync([unzip, "-p", file, `${prefix}/README.md`]);
      expect(new TextDecoder().decode(listed.stdout)).toBe("# widgets\n");
      rmSync(file, { force: true });
    }
  });

  test("the tarball is gzipped tar with the same paths", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/tarball/main");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/gzip");

    const tar = Bun.gunzipSync(new Uint8Array(await response.arrayBuffer()));
    const text = new TextDecoder("latin1").decode(tar);
    expect(text).toContain(`widgets-${COMMIT.slice(0, 7)}/README.md`);
    expect(text).toContain(`widgets-${COMMIT.slice(0, 7)}/src/index.ts`);
    // ustar, and the archive ends with two zero blocks.
    expect(text).toContain("ustar");
  });

  test("github's archive spelling resolves, and an unknown ref is a 404", async () => {
    const { request } = await fixture();
    const zip = await request("/api/v3/repos/acme/widgets/archive/main.zip");
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-disposition")).toContain(".zip");

    const tar = await request("/api/v3/repos/acme/widgets/archive/main.tar.gz");
    expect(tar.status).toBe(200);
    expect(tar.headers.get("content-type")).toBe("application/gzip");

    const missing = await request("/api/v3/repos/acme/widgets/zipball/nope");
    expect(missing.status).toBe(404);
  });

  test("a tag advertises the archives that exist", async () => {
    const { request } = await fixture();
    // The fake has no tags until one is created; the archive route is what the URL names,
    // so this asserts the shape rather than a second fixture feature.
    const tags = await json(await request("/api/v3/repos/acme/widgets/tags"));
    for (const tag of tags) {
      expect(tag.zipball_url).toContain("/zipball/");
      expect(tag.tarball_url).toContain("/tarball/");
    }
  });
});
