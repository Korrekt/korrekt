/**
 * What a blob is, as a media type.
 *
 * Two answers have to agree, which is why they live here rather than beside each caller:
 * the bytes decide when they say something (a PNG is a PNG whatever it is called), and the
 * name decides only when they do not (a `.ts` file has no signature). Neither is a security
 * decision — a served type is a hint, not a permission — but a wrong hint is why an image
 * renders as a download and a text file renders as a binary.
 *
 * SVG is deliberately absent from the signatures. Its type comes from the name, and a
 * caller that renders one inline has to decide about script for itself; this module does
 * not make that decision by accident.
 */

/** The image formats whose own header names them, content type and extension. */
export function sniffImageType(
  bytes: Uint8Array,
): { contentType: string; extension: string } | undefined {
  const starts = (...signature: number[]) =>
    signature.every((byte, index) => bytes[index] === byte);

  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return { contentType: "image/png", extension: "png" };
  }
  if (starts(0xff, 0xd8, 0xff)) {
    return { contentType: "image/jpeg", extension: "jpg" };
  }
  // GIF87a / GIF89a
  if (starts(0x47, 0x49, 0x46, 0x38)) {
    return { contentType: "image/gif", extension: "gif" };
  }
  // RIFF....WEBP
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { contentType: "image/webp", extension: "webp" };
  }
  return undefined;
}

/** Types that are text, so a client may show them as a document rather than a download. */
const BY_EXTENSION: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  jsonl: "application/x-ndjson",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  ini: "text/plain",
  csv: "text/csv",
  ts: "text/plain",
  tsx: "text/plain",
  js: "text/plain",
  jsx: "text/plain",
  mjs: "text/plain",
  cjs: "text/plain",
  css: "text/css",
  html: "text/html",
  htm: "text/html",
  sh: "text/x-shellscript",
  py: "text/x-python",
  rs: "text/rust",
  go: "text/x-go",
  sql: "application/sql",
  xml: "application/xml",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  diff: "text/x-diff",
  patch: "text/x-diff",
};

/**
 * The media type for a blob: the bytes first, then the name, then `application/octet-stream`
 * — which is the honest answer for a file nothing here recognises.
 */
export function mediaTypeFor(path: string, bytes: Uint8Array): string {
  const image = sniffImageType(bytes);
  if (image) return image.contentType;
  const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  // An SVG is only an image if its bytes are SVG: a `.svg` holding something else is not.
  if (extension === "svg" && !looksLikeSvg(bytes)) return "application/octet-stream";
  return BY_EXTENSION[extension] ?? "application/octet-stream";
}

/** Whether the bytes open like SVG — an XML declaration or the root element, after space. */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 512))
    .trimStart();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}
