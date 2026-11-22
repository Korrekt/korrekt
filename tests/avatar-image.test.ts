import { describe, expect, test } from "bun:test";

import {
  AVATAR_SIZE,
  AvatarImageError,
  fetchProviderAvatar,
  normaliseAvatar,
} from "../src/lib/avatar-image";

/** A real 1×1 PNG, because the point of the module is to decode a real image. */
const PNG_1X1 = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

describe("avatar images", () => {
  test("re-encodes to an opaque JPEG at the standard size", async () => {
    const out = await normaliseAvatar(PNG_1X1);
    // JPEG markers, start and end: what is stored is a format we chose.
    expect([out[0], out[1]]).toEqual([0xff, 0xd8]);
    expect([out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd9]);
    expect(out.byteLength).toBeGreaterThan(0);
    expect(AVATAR_SIZE).toBe(256);
  });

  test("refuses bytes that are not an image", async () => {
    await expect(
      normaliseAvatar(new TextEncoder().encode("<html>nope</html>")),
    ).rejects.toBeInstanceOf(AvatarImageError);
  });

  test("refuses an empty file", async () => {
    await expect(normaliseAvatar(new Uint8Array(0))).rejects.toThrow("empty");
  });
});

describe("provider avatars", () => {
  test("refuses a URL inside the deployment before making a request", async () => {
    for (const url of [
      "http://localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://10.0.0.5/a.png",
      "http://192.168.1.10/a.png",
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
    ]) {
      await expect(fetchProviderAvatar(url)).rejects.toBeInstanceOf(AvatarImageError);
    }
  });

  test("a provider that answers HTML is not an avatar", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("<html>hi</html>", { headers: { "content-type": "text/html" } }),
    });
    try {
      // `allowPrivate` because the test server is on loopback; the guard has its own test.
      await expect(
        fetchProviderAvatar(`http://127.0.0.1:${server.port}/a.png`, { allowPrivate: true }),
      ).rejects.toBeInstanceOf(AvatarImageError);
    } finally {
      server.stop(true);
    }
  });

  test("a provider image is normalised like an upload", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(PNG_1X1, { headers: { "content-type": "image/png" } }),
    });
    try {
      const out = await fetchProviderAvatar(`http://127.0.0.1:${server.port}/a.png`, {
        allowPrivate: true,
      });
      expect([out[0], out[1]]).toEqual([0xff, 0xd8]);
    } finally {
      server.stop(true);
    }
  });
});
