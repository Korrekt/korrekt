/**
 * Generated avatars (D50, revised in D51).
 *
 * Every person gets a face without uploading one, and the same login always gives the
 * same face: the product never stores these, so two processes rendering the same login
 * must agree. Two flat colours, no gradient, no image, no network.
 *
 * The shape is a mirrored 7×7 field of full-cell blocks — a pixel, not an illustration.
 * Density falls off from the centre, so the face reads as one silhouette rather than as
 * noise, and the cells are large enough to survive being drawn at 16px in a table. The
 * two colours both come from the seed; nothing about the login reaches the markup.
 *
 * The same algorithm is in the design framework's `avatar.js`. Change one, change both.
 */

/** Flat pairs only. Each ships its own foreground, so nothing is ever composed on the fly. */
const PALETTES: ReadonlyArray<readonly [background: string, foreground: string]> = [
  ["#0a0a0a", "#ffe629"],
  ["#ffe629", "#0a0a0a"],
  ["#0b5cad", "#ffffff"],
  ["#ffffff", "#0b5cad"],
  ["#1a7f37", "#e6f6eb"],
  ["#cf222e", "#ffebe9"],
  ["#0a0a0a", "#ffffff"],
  ["#ffffff", "#0a0a0a"],
  ["#6f42c1", "#ffe629"],
  ["#9a6700", "#fff8c5"],
  ["#0f766e", "#ffffff"],
  ["#1f2933", "#5eb1ef"],
];

/** FNV-1a, 32 bit. Small, stable, and it does not depend on any runtime's hash seed. */
function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: the same seed gives the same sequence, in every engine. */
function stream(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cells per side. Odd, so there is a centre column to mirror about. */
const GRID = 7;
const CELL = 100 / GRID;
const MID = (GRID - 1) / 2;

/**
 * An SVG document for one login. Nothing from the login reaches the output except through
 * the seed, so there is no string to escape: the markup is numbers and palette literals.
 */
export function generatedAvatar(login: string): string {
  const random = stream(seedOf(login.toLowerCase()));
  const [background, foreground] = PALETTES[Math.floor(random() * PALETTES.length)]!;

  let shapes = "";
  for (let y = 1; y < GRID - 1; y += 1) {
    for (let x = 0; x <= Math.floor(MID); x += 1) {
      // Distance from the middle decides how likely a block is empty: a solid centre and
      // a ragged edge, which is what makes the shape look drawn rather than random.
      const distance = Math.hypot(x - MID, y - MID) / (GRID * 0.5);
      if (random() < distance * 0.7) continue;
      const left = (x * CELL).toFixed(2);
      const top = (y * CELL).toFixed(2);
      const size = CELL.toFixed(2);
      shapes += `<rect x="${left}" y="${top}" width="${size}" height="${size}" fill="${foreground}"/>`;
      if (x !== GRID - 1 - x) {
        const mirrored = ((GRID - 1 - x) * CELL).toFixed(2);
        shapes += `<rect x="${mirrored}" y="${top}" width="${size}" height="${size}" fill="${foreground}"/>`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100" role="img" aria-hidden="true" focusable="false"><rect width="100" height="100" fill="${background}"/>${shapes}</svg>`;
}
