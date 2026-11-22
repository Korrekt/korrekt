/**
 * Avatar uploads and provider pictures (0061).
 *
 * What is stored is always an image this process produced: decoded, resized and encoded
 * to an opaque JPEG. Storing the uploaded bytes would store whatever the uploader chose
 * — EXIF, an animated format, a polyglot that is also HTML — and a forge serves those
 * back to browsers under its own origin.
 *
 * `Bun.Image` does the work, so there is no image dependency and no subprocess.
 */

export const AVATAR_SIZE = 256;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const JPEG_QUALITY = 82;

export class AvatarImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AvatarImageError";
  }
}

/** Decodes, squares and re-encodes. Returns bytes we made, never bytes we received. */
export async function normaliseAvatar(input: Uint8Array): Promise<Uint8Array> {
  if (input.byteLength === 0) throw new AvatarImageError("the file is empty");
  if (input.byteLength > MAX_UPLOAD_BYTES) {
    throw new AvatarImageError("the file is larger than 5 MB");
  }

  const { Image } = Bun as unknown as {
    Image: new (bytes: Uint8Array) => {
      resize(
        width: number,
        height: number,
      ): {
        jpeg(options: { quality: number }): { bytes(): Promise<Uint8Array> };
      };
    };
  };

  let bytes: Uint8Array;
  try {
    // The constructor throws on bytes that are not an image, which is the check that
    // matters: the content type a client sent is a claim, not a fact.
    const image = new Image(input);
    bytes = await image.resize(AVATAR_SIZE, AVATAR_SIZE).jpeg({ quality: JPEG_QUALITY }).bytes();
  } catch (error) {
    if (error instanceof AvatarImageError) throw error;
    throw new AvatarImageError(
      error instanceof Error && /image/i.test(error.message)
        ? "the file is not an image this instance can read"
        : "the avatar could not be processed",
    );
  }

  // A JPEG starts and ends with a marker; anything else means the encoder did not do what
  // was asked, and storing it would be storing an unknown format.
  if (
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[bytes.length - 2] !== 0xff ||
    bytes[bytes.length - 1] !== 0xd9
  ) {
    throw new AvatarImageError("the avatar could not be encoded as a JPEG");
  }
  return bytes;
}

export interface AvatarFetchOptions {
  /** Milliseconds before the fetch is abandoned. */
  timeoutMs?: number;
  /**
   * Refuse loopback, link-local and private ranges. The identity provider is configured
   * by an operator, but the picture URL comes from the provider's claims, so it is
   * attacker-influenced in a way a configured endpoint is not.
   */
  allowPrivate?: boolean;
}

/** Fetches a provider picture and normalises it, with the same guard webhooks use. */
export async function fetchProviderAvatar(
  url: string,
  options: AvatarFetchOptions = {},
): Promise<Uint8Array> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AvatarImageError("the provider sent an avatar URL that cannot be parsed");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AvatarImageError("the provider's avatar URL is not http(s)");
  }
  if (!options.allowPrivate && isPrivateHost(parsed.hostname)) {
    throw new AvatarImageError("the provider's avatar URL points inside the deployment");
  }

  const response = await fetch(parsed, {
    redirect: "follow",
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
  if (!response.ok) throw new AvatarImageError(`the provider answered ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_UPLOAD_BYTES) throw new AvatarImageError("the provider's avatar is too large");
  const bytes = new Uint8Array(await response.arrayBuffer());
  return normaliseAvatar(bytes);
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (
    host === "::1" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return (
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 0
  );
}
