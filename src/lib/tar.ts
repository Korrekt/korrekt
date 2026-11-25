/**
 * A POSIX tar writer, for `tarball` downloads.
 *
 * The format is 512-byte headers with octal fields and a checksum, and nothing else: no
 * pax extensions, no long-name blocks. A path longer than 100 bytes is refused rather than
 * encoded with an extension this file does not implement, because a repository with such
 * a path is the caller's to report, not this writer's to guess at.
 */
export interface TarEntry {
  name: string;
  data: Uint8Array;
  /** Unix seconds; a stable value keeps two archives of one commit byte-identical. */
  mtime?: number;
}

const BLOCK = 512;

function octal(value: number, width: number): string {
  // width-1 digits and a NUL, which is what a ustar field is.
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function header(entry: TarEntry, mtime: number): Uint8Array {
  const out = new Uint8Array(BLOCK);
  const encoder = new TextEncoder();
  const write = (offset: number, text: string) => {
    out.set(encoder.encode(text), offset);
  };
  write(0, entry.name);
  write(100, octal(0o644, 8)); // mode
  write(108, octal(0, 8)); // uid
  write(116, octal(0, 8)); // gid
  write(124, octal(entry.data.length, 12));
  write(136, octal(mtime, 12));
  out[156] = 0x30; // typeflag: regular file
  write(257, "ustar\0");
  write(263, "00");
  // The checksum is computed with its own field as spaces, then written as six octal
  // digits, a NUL and a space — the shape every reader expects.
  for (let index = 148; index < 156; index++) out[index] = 0x20;
  let checksum = 0;
  for (const byte of out) checksum += byte;
  write(148, `${checksum.toString(8).padStart(6, "0")}\0 `);
  return out;
}

/** The longest name this writer encodes; a longer path is refused. */
export const MAX_TAR_NAME = 100;

/** Every entry is padded to a block boundary and the archive ends with two zero blocks. */
export function createTar(entries: TarEntry[], mtime = 0): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;

  for (const entry of entries) {
    if (new TextEncoder().encode(entry.name).length > MAX_TAR_NAME) {
      throw new Error(`the path ${entry.name} is longer than tar can hold`);
    }
    const head = header(entry, entry.mtime ?? mtime);
    const padding = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    parts.push(head, entry.data, new Uint8Array(padding));
    total += head.length + entry.data.length + padding;
  }

  const end = new Uint8Array(BLOCK * 2);
  parts.push(end);
  total += end.length;

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
