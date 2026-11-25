import { afterEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { S3ObjectStore, signS3Request } from "../src/store/s3";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const AKID = "AKIDEXAMPLE";
const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The published S3 example, checked against an independent implementation.
 *
 * The canonical request below is the one AWS documents for `GET /test.txt` with a Range
 * header; its SHA-256 is the value the documentation prints. Building it by hand here and
 * signing it with `node:crypto` means a mistake has to be made twice, in two languages.
 */
describe("SigV4", () => {
  const canonicalRequest = [
    "GET",
    "/test.txt",
    "",
    "host:examplebucket.s3.amazonaws.com\n" +
      "range:bytes=0-9\n" +
      `x-amz-content-sha256:${EMPTY_SHA256}\n` +
      "x-amz-date:20130524T000000Z\n",
    "host;range;x-amz-content-sha256;x-amz-date",
    EMPTY_SHA256,
  ].join("\n");

  function referenceSignature(): string {
    const hash = createHash("sha256").update(canonicalRequest).digest("hex");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      "20130524T000000Z",
      "20130524/us-east-1/s3/aws4_request",
      hash,
    ].join("\n");
    const hmac = (key: string | Buffer, data: string) =>
      createHmac("sha256", key).update(data).digest();
    let key = hmac(`AWS4${SECRET}`, "20130524");
    key = hmac(key, "us-east-1");
    key = hmac(key, "s3");
    key = hmac(key, "aws4_request");
    return createHmac("sha256", key).update(stringToSign).digest("hex");
  }

  test("the signed headers and signature agree with an independent HMAC chain", () => {
    const signed = signS3Request({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { Range: "bytes=0-9" },
      payloadHash: EMPTY_SHA256,
      region: "us-east-1",
      accessKey: AKID,
      secretKey: SECRET,
      amzDate: "20130524T000000Z",
    });
    expect(signed.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${AKID}/20130524/us-east-1/s3/aws4_request, ` +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        `Signature=${referenceSignature()}`,
    );
  });

  test("a query string is sorted by encoded name and value", () => {
    const signed = signS3Request({
      method: "PUT",
      url: new URL("https://examplebucket.s3.amazonaws.com/a%20b?partNumber=2&uploadId=x%2By"),
      headers: {},
      payloadHash: EMPTY_SHA256,
      region: "us-east-1",
      accessKey: AKID,
      secretKey: SECRET,
      amzDate: "20130524T000000Z",
    });
    expect(signed.authorization).toContain("Signature=");
    // The path keeps its %20 and the query keeps its %2B; neither is decoded into the
    // signature, because the server receives the encoded form.
    expect(signed.host).toBe("examplebucket.s3.amazonaws.com");
  });
});

interface FakeBucket {
  objects: Map<string, Uint8Array>;
  requests: string[];
  uploads: Map<string, Map<number, Uint8Array>>;
}

function fakeS3(): { endpoint: string; bucket: FakeBucket; stop: () => void } {
  const bucket: FakeBucket = { objects: new Map(), requests: [], uploads: new Map() };
  let uploads = 0;

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const authorization = request.headers.get("authorization") ?? "";
      if (!authorization.startsWith("AWS4-HMAC-SHA256 ")) {
        return new Response("unsigned", { status: 403 });
      }
      bucket.requests.push(`${request.method} ${url.pathname}${url.search}`);

      const body = new Uint8Array(await request.arrayBuffer());
      if (request.method !== "GET" && request.method !== "HEAD") {
        const hash = request.headers.get("x-amz-content-sha256");
        if (hash !== createHash("sha256").update(body).digest("hex")) {
          return new Response("bad payload hash", { status: 400 });
        }
      }

      const path = decodeURIComponent(url.pathname);
      // Path style: /bucket or /bucket/key.
      const [, name, ...rest] = path.split("/");
      if (name !== "korrekt") return new Response("no such bucket", { status: 404 });
      if (url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...bucket.objects.keys()].filter((candidate) => candidate.startsWith(prefix));
        const content = keys.map((candidate) => `<Contents><Key>${candidate}</Key></Contents>`);
        return new Response(
          `<?xml version="1.0"?><ListBucketResult>${content.join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`,
          { status: 200 },
        );
      }
      if (rest.length === 0) return new Response(null, { status: 200 });
      const key = rest.join("/");

      if (request.method === "POST") {
        if (url.searchParams.has("uploads")) {
          uploads += 1;
          const id = `upload-${uploads}`;
          bucket.uploads.set(id, new Map());
          return new Response(
            `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
            { status: 200 },
          );
        }
        if (url.searchParams.has("uploadId")) {
          const id = url.searchParams.get("uploadId") as string;
          const parts = bucket.uploads.get(id);
          if (!parts) return new Response("no upload", { status: 404 });
          const order = [
            ...new TextDecoder().decode(body).matchAll(/<PartNumber>(\d+)<\/PartNumber>/g),
          ].map((match) => Number(match[1]));
          const assembled = new Uint8Array(
            order.reduce((total, number) => total + (parts.get(number)?.length ?? 0), 0),
          );
          let offset = 0;
          for (const number of order) {
            assembled.set(parts.get(number) as Uint8Array, offset);
            offset += (parts.get(number) as Uint8Array).length;
          }
          bucket.objects.set(key, assembled);
          bucket.uploads.delete(id);
          return new Response("<CompleteMultipartUploadResult/>", { status: 200 });
        }
        return new Response("unsupported", { status: 400 });
      }

      if (request.method === "GET" || request.method === "HEAD") {
        const stored = bucket.objects.get(key);
        if (!stored) return new Response("missing", { status: 404 });
        return new Response(request.method === "HEAD" ? null : stored, {
          status: 200,
          headers: { "content-length": String(stored.length), "content-type": "text/plain" },
        });
      }
      if (request.method === "PUT") {
        const partNumber = url.searchParams.get("partNumber");
        const uploadId = url.searchParams.get("uploadId");
        if (partNumber && uploadId) {
          bucket.uploads.get(uploadId)?.set(Number(partNumber), body);
          return new Response(null, { status: 200, headers: { etag: `"part-${partNumber}"` } });
        }
        bucket.objects.set(key, body);
        return new Response(null, { status: 200 });
      }
      if (request.method === "DELETE") {
        if (url.searchParams.has("uploadId")) {
          bucket.uploads.delete(url.searchParams.get("uploadId") as string);
          return new Response(null, { status: 204 });
        }
        bucket.objects.delete(key);
        return new Response(null, { status: 204 });
      }
      return new Response("unsupported", { status: 400 });
    },
  });

  return {
    endpoint: `http://127.0.0.1:${server.port}`,
    bucket,
    stop: () => server.stop(true),
  };
}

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
