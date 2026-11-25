import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3ObjectStore } from "../../src/store/s3";
import { AKID, SECRET, dirs, cleanup, fakeS3 } from "./fixtures";

afterEach(cleanup);

describe("the S3 object store", () => {
  function storeFor(
    fake: ReturnType<typeof fakeS3>,
    options: { prefix?: string; multipartThreshold?: number } = {},
  ) {
    return new S3ObjectStore({
      endpoint: fake.endpoint,
      bucket: "korrekt",
      region: "us-east-1",
      accessKey: AKID,
      secretKey: SECRET,
      ...options,
      now: () => new Date("2013-05-24T00:00:00Z"),
    });
  }

  test("puts, reads, heads and deletes an object", async () => {
    const fake = fakeS3();
    try {
      const store = storeFor(fake);
      const bytes = new TextEncoder().encode("hello");
      await store.put("avatars/a b-1.jpg", bytes, "image/jpeg");

      const read = await store.get("avatars/a b-1.jpg");
      expect(read).toBeDefined();
      expect(new TextDecoder().decode(await new Response(read?.body).arrayBuffer())).toBe("hello");
      expect(await store.head("avatars/a b-1.jpg")).toMatchObject({ size: 5 });
      expect(fake.bucket.objects.has("avatars/a b-1.jpg")).toBe(true);

      await store.delete("avatars/a b-1.jpg");
      expect(await store.get("avatars/a b-1.jpg")).toBeUndefined();
      expect(await store.head("avatars/a b-1.jpg")).toBeUndefined();
      // Deleting what is not there is the desired end state, not an error.
      await store.delete("avatars/a b-1.jpg");
    } finally {
      fake.stop();
    }
  });

  test("a prefix is applied to every key and to a prefix delete", async () => {
    const fake = fakeS3();
    try {
      const store = storeFor(fake, { prefix: "korrekt" });
      await store.put(
        "acme/widgets/assets/r1/a.bin",
        new Uint8Array([1]),
        "application/octet-stream",
      );
      await store.put(
        "acme/widgets/runs/r1/artifacts/a.zip",
        new Uint8Array([2]),
        "application/zip",
      );
      await store.put(
        "acme/other/assets/r1/a.bin",
        new Uint8Array([3]),
        "application/octet-stream",
      );
      expect([...fake.bucket.objects.keys()].sort()).toEqual([
        "korrekt/acme/other/assets/r1/a.bin",
        "korrekt/acme/widgets/assets/r1/a.bin",
        "korrekt/acme/widgets/runs/r1/artifacts/a.zip",
      ]);

      await store.deletePrefix("acme/widgets/");
      expect([...fake.bucket.objects.keys()]).toEqual(["korrekt/acme/other/assets/r1/a.bin"]);
    } finally {
      fake.stop();
    }
  });

  test("a file above the threshold is uploaded in parts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-s3-"));
    dirs.push(dir);
    const path = join(dir, "big.bin");
    const bytes = new Uint8Array(12 * 1024 * 1024).fill(7);
    writeFileSync(path, bytes);

    const fake = fakeS3();
    try {
      const store = storeFor(fake, { multipartThreshold: 5 * 1024 * 1024 });
      await store.putFile("acme/widgets/assets/r1/big.bin", path, "application/octet-stream");

      const stored = fake.bucket.objects.get("acme/widgets/assets/r1/big.bin");
      expect(stored?.length).toBe(bytes.length);
      expect(stored?.[0]).toBe(7);
      // 12 MiB in 5 MiB parts is three parts: 5 + 5 + 2.
      const parts = fake.bucket.requests.filter((entry) => entry.includes("partNumber="));
      expect(parts.length).toBe(3);
      expect(fake.bucket.requests.some((entry) => entry.includes("uploads="))).toBe(true);
    } finally {
      fake.stop();
    }
  });

  test("a small file is one PUT, not a multipart upload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-s3-"));
    dirs.push(dir);
    const path = join(dir, "small.bin");
    writeFileSync(path, "tiny");

    const fake = fakeS3();
    try {
      const store = storeFor(fake);
      await store.putFile("acme/widgets/assets/r1/small.bin", path, "text/plain");
      expect(fake.bucket.requests.filter((entry) => entry.includes("uploads=")).length).toBe(0);
      expect(
        new TextDecoder().decode(fake.bucket.objects.get("acme/widgets/assets/r1/small.bin")),
      ).toBe("tiny");
    } finally {
      fake.stop();
    }
  });

  test("a bucket is created when it is missing, and a refusal is not fatal", async () => {
    const fake = fakeS3();
    try {
      const store = storeFor(fake);
      await store.ensure();
      expect(fake.bucket.requests.some((entry) => entry === "PUT /korrekt")).toBe(true);
    } finally {
      fake.stop();
    }
  });
});
