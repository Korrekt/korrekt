/**
 * SigV4 for Korrekt's own bucket (0024).
 *
 * Implemented here rather than through a package: it is a hash over a string this file
 * builds, and the dependency budget is a real constraint (AGENTS.md). The signer is
 * tested against the published AWS example, not against its own output.
 */

export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MIN_PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_MULTIPART_THRESHOLD = 64 * 1024 * 1024;

export function sha256Hex(data: Uint8Array | string): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

/** HMAC-SHA256: `Bun.CryptoHasher` takes the key as its second argument. */
export function hmac(key: Uint8Array | string, data: string): Uint8Array {
  return new Bun.CryptoHasher("sha256", key).update(data).digest();
}

/**
 * RFC 3986, which is what SigV4 signs. `encodeURIComponent` leaves `!*'()` alone and AWS
 * does not, so those four are escaped by hand.
 */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!*'()]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export interface SignInput {
  method: string;
  url: URL;
  /** Headers to sign, any case. `host` is added from the URL when absent. */
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** `20130524T000000Z`. Injected so the published vector is reproducible. */
  amzDate: string;
}

/**
 * The headers that authenticate one request, including `Authorization`.
 *
 * Exported for the test that checks it against AWS's published example; nothing else
 * calls it directly.
 */
export function signS3Request(input: SignInput): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers)) {
    headers[name.toLowerCase()] = value.trim();
  }
  headers.host = headers.host ?? input.url.host;
  headers["x-amz-content-sha256"] = input.payloadHash;
  headers["x-amz-date"] = input.amzDate;

  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = names.join(";");

  const canonicalUri = input.url.pathname
    .split("/")
    .map((segment) => encodeRfc3986(decodeURIComponentSafe(segment)))
    .join("/");
  const canonicalQuery = [...input.url.searchParams.entries()]
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName
        ? leftValue.localeCompare(rightValue)
        : leftName.localeCompare(rightName),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, sha256Hex(canonicalRequest)].join(
    "\n",
  );

  const dateKey = hmac(`AWS4${input.secretKey}`, date);
  const regionKey = hmac(dateKey, input.region);
  const serviceKey = hmac(regionKey, "s3");
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = new Bun.CryptoHasher("sha256", signingKey).update(stringToSign).digest("hex");

  return {
    ...headers,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function amzDate(date: Date): string {
  return `${date.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
}
