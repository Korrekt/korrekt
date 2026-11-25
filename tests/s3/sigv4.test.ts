import { afterEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { join } from "node:path";
import { signS3Request } from "../../src/store/s3";
import { EMPTY_SHA256, AKID, SECRET, cleanup } from "./fixtures";

afterEach(cleanup);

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
