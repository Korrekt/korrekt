import { describe, expect, test } from "bun:test";

import { KEY, SOURCE_REPO, releaseFixture } from "./fixtures";
import { assetFile, withReleases } from "./support";
import { harness, run } from "./support";

describe("releases and assets", () => {
  test("a release with two assets imports both, with their bytes and sizes", async () => {
    const h = await harness();
    withReleases(h);

    const report = await run(h);
    expect(report.tallies.release.imported).toBe(1);
    expect(report.tallies.asset.imported).toBe(2);
    expect(report.failures).toEqual([]);

    const releases = await h.store.repo(KEY).releases.list();
    expect(releases).toHaveLength(1);
    const release = releases[0]!;
    expect(release).toMatchObject({
      tagName: "v1.0.0",
      name: "Widgets 1.0",
      body: "First release.",
      draft: false,
      prerelease: true,
      target: "release/1.0",
      author: { login: "alice" },
      createdAt: 1700,
      publishedAt: 1710,
    });
    expect(release.assets.map((asset) => asset.name).sort()).toEqual(["notes.txt", "widget.bin"]);

    const widget = release.assets.find((asset) => asset.name === "widget.bin")!;
    expect(widget).toMatchObject({
      size: 5,
      contentType: "application/octet-stream",
      downloadCount: 7,
      createdAt: 1701,
      path: `${release.id}/${widget.id}-widget.bin`,
    });
    expect(await Bun.file(assetFile(h, release.id, widget.id, "widget.bin")).text()).toBe("hello");

    const notes = release.assets.find((asset) => asset.name === "notes.txt")!;
    expect(notes.size).toBe(8);
    expect(await Bun.file(assetFile(h, release.id, notes.id, "notes.txt")).text()).toBe("notes123");

    const entries = await h.ledger.entries(SOURCE_REPO);
    expect(entries.has("release:9001")).toBe(true);
    expect(entries.has("asset:9101")).toBe(true);
    expect(entries.has("asset:9102")).toBe(true);
  });

  test("a second run fetches no asset again", async () => {
    const h = await harness();
    withReleases(h);
    await run(h);
    expect(h.data.assetDownloads).toEqual(["9101", "9102"]);

    const before = await h.store.repo(KEY).releases.list();
    const second = await run(h);

    expect(h.data.assetDownloads).toEqual(["9101", "9102"]);
    expect(second.tallies.release.existing).toBe(1);
    expect(second.tallies.asset.existing).toBe(2);
    expect(second.tallies.asset.imported).toBe(0);
    expect(second.tallies.release.failed).toBe(0);
    expect(await h.store.repo(KEY).releases.list()).toEqual(before);
  });

  test("an asset interrupted after its bytes landed resumes instead of fetching again", async () => {
    const h = await harness();
    withReleases(h);
    h.data.assetCrashes.add("9102");

    const first = await run(h);
    expect(first.failures).toContainEqual({
      type: "asset",
      id: "9102",
      message: "the import was interrupted after the bytes landed",
    });
    expect((await h.store.repo(KEY).releases.list())[0]?.assets).toHaveLength(1);
    expect(h.data.assetDownloads).toEqual(["9101", "9102"]);

    h.data.assetCrashes.clear();
    const second = await run(h);
    expect(second.tallies.asset.imported).toBe(1);
    // The bytes were already there; a resumed asset is not downloaded a second time.
    expect(h.data.assetDownloads).toEqual(["9101", "9102"]);
    expect(second.notes.some((note) => note.includes("resumed from bytes"))).toBe(true);

    const release = (await h.store.repo(KEY).releases.list())[0]!;
    expect(release.assets.map((asset) => asset.name).sort()).toEqual(["notes.txt", "widget.bin"]);
    const notes = release.assets.find((asset) => asset.name === "notes.txt")!;
    expect(await Bun.file(assetFile(h, release.id, notes.id, "notes.txt")).text()).toBe("notes123");

    const third = await run(h);
    expect(h.data.assetDownloads).toEqual(["9101", "9102"]);
    expect(third.tallies.asset.existing).toBe(2);
  });

  test("a forbidden asset is reported and does not stop the release", async () => {
    const h = await harness();
    withReleases(h);
    h.data.assetFailures.add("9102");

    const report = await run(h);
    expect(report.tallies.release.imported).toBe(1);
    expect(report.tallies.asset.imported).toBe(1);
    expect(report.failures.some((failure) => failure.id === "9102")).toBe(true);
    const release = (await h.store.repo(KEY).releases.list())[0]!;
    expect(release.assets.map((asset) => asset.name)).toEqual(["widget.bin"]);

    // A failed asset is not ledgered, so the next run tries it again rather than
    // pretending the imported release was complete.
    h.data.assetFailures.clear();
    const second = await run(h);
    expect(second.tallies.asset.imported).toBe(1);
    expect(h.data.assetDownloads.filter((id) => id === "9102")).toHaveLength(2);
    expect(
      (await h.store.repo(KEY).releases.list())[0]?.assets.map((asset) => asset.name).sort(),
    ).toEqual(["notes.txt", "widget.bin"]);
  });

  test("a draft stays a draft and carries no publish time", async () => {
    const h = await harness();
    h.data.releases = [releaseFixture({ draft: true })];
    h.data.assetBytes.set("9101", new TextEncoder().encode("hello"));
    h.data.assetBytes.set("9102", new TextEncoder().encode("notes123"));

    const report = await run(h);
    expect(report.tallies.release.imported).toBe(1);
    const release = (await h.store.repo(KEY).releases.list())[0]!;
    expect(release.draft).toBe(true);
    expect(release.publishedAt).toBeUndefined();
  });

  test("a dry run lists releases and assets but fetches no bytes", async () => {
    const h = await harness();
    withReleases(h);

    const report = await run(h, true);
    expect(report.tallies.release.imported).toBe(1);
    expect(report.tallies.asset.imported).toBe(2);
    expect(report.wouldCreate).toContainEqual({
      type: "asset",
      id: "9101",
      label: 'asset "widget.bin" on release v1.0.0',
    });
    expect(h.data.assetDownloads).toEqual([]);
    expect(await h.store.repo(KEY).releases.size()).toBe(0);
    expect(await Bun.file(assetFile(h, "import-release-x", "import-asset-x", "x")).exists()).toBe(
      false,
    );
  });
});
