import { OpenPgpError } from "./types";

/** Armor decoding: the base64 between the headers and the CRC line. */
export function dearmor(armored: string): Uint8Array {
  const lines = armored.replace(/\r\n/g, "\n").split("\n");
  const body: string[] = [];
  let inBody = false;
  for (const line of lines) {
    const text = line.trim();
    if (!text) {
      // The blank line ends the armor headers and starts the data.
      if (!inBody && body.length === 0) continue;
      if (!inBody) inBody = true;
      continue;
    }
    if (text.startsWith("-----")) {
      if (inBody) break;
      inBody = true;
      continue;
    }
    if (!inBody) continue;
    // The CRC24 line is `=abcd`; the base64 body never starts with `=`.
    if (text.startsWith("=")) break;
    body.push(text);
  }
  if (body.length === 0) throw new OpenPgpError("the armored block has no data");
  try {
    return Uint8Array.fromBase64(body.join(""));
  } catch {
    throw new OpenPgpError("the armored block is not base64");
  }
}
