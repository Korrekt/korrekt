import { sniffImageType } from "../../lib/media-type";

/**
 * Image type from the magic bytes, for avatars. The signature reading is `sniffImageType`'s
 * — one place knows what a PNG starts with — and SVG is refused here on purpose: an avatar
 * served from this origin is a script-execution surface, and sanitising one is a harder
 * problem than refusing it.
 */
export function sniffImage(
  bytes: Uint8Array,
): { contentType: string; extension: string } | undefined {
  return sniffImageType(bytes);
}

/**
 * Pixel size read from the file's own header. A 1×1 image is accepted by every format
 * check and renders as a coloured block at 64px, so the size is the only way to tell an
 * avatar from a placeholder. `undefined` means "could not tell", which is not a refusal.
 */
export function imageSize(
  bytes: Uint8Array,
  contentType: string,
): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (contentType === "image/png") {
    if (bytes.length < 24) return undefined;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }

  if (contentType === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return undefined;
      const marker = bytes[offset + 1] ?? 0;
      // SOF0–SOF15 carry the frame size, except DHT (C4), JPG (C8) and DAC (CC).
      const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (frame) {
        return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      }
      offset += 2 + view.getUint16(offset + 2);
    }
    return undefined;
  }

  if (contentType === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === "VP8X") {
      const read = (at: number) =>
        1 + ((bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16));
      return { width: read(24), height: read(27) };
    }
    if (chunk === "VP8 ") {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    if (chunk === "VP8L") {
      const bits =
        (bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }

  return undefined;
}
