import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3ObjectStore, signS3Request } from "../../src/store/s3";

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export const AKID = "AKIDEXAMPLE";
export const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * The published S3 example, checked against an independent implementation.
 *
 * The canonical request below is the one AWS documents for `GET /test.txt` with a Range
 * header; its SHA-256 is the value the documentation prints. Building it by hand here and
 * signing it with `node:crypto` means a mistake has to be made twice, in two languages.
 */
export interface FakeBucket {
  objects: Map<string, Uint8Array>;
  requests: string[];
  uploads: Map<string, Map<number, Uint8Array>>;
}

export function fakeS3(): { endpoint: string; bucket: FakeBucket; stop: () => void } {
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
