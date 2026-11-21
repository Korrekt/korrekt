/**
 * Generated avatars (D50).
 *
 * Every person gets a face without uploading one, and the same login always gives the
 * same face: the product never stores these, so two processes rendering the same login
 * must agree. Two flat colours, no gradient, no image, no network.
 *
 * The composition is a sunflower spiral — `i` steps of the golden angle — which is why
 * consecutive circles never line up and two logins that differ by one character do not
 * produce neighbours. Alternate circles are the *background* colour, so they carve into
 * the ones underneath instead of adding shapes; that is what survives being drawn at
 * 24px in a table.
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

const GOLDEN_ANGLE = 2.399963229728653;

/**
 * An SVG document for one login. Nothing from the login reaches the output except through
 * the seed, so there is no string to escape: the markup is numbers and palette literals.
 */
export function generatedAvatar(login: string): string {
  const random = stream(seedOf(login.toLowerCase()));
  const [background, foreground] = PALETTES[Math.floor(random() * PALETTES.length)]!;

  let shapes = "";

  // Half of them open with a disc running in from an edge: at 32px a shape that touches
  // the border reads as a composition, where a floating blob reads as a smudge.
  if (random() < 0.5) {
    const side = Math.floor(random() * 4);
    const along = 20 + random() * 60;
    const x = side === 0 ? 0 : side === 1 ? 100 : along;
    const y = side === 2 ? 0 : side === 3 ? 100 : along;
    shapes += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(28 + random() * 14).toFixed(1)}" fill="${foreground}"/>`;
  }

  const count = 5 + Math.floor(random() * 4);
  for (let i = 0; i < count; i += 1) {
    const angle = i * GOLDEN_ANGLE + (random() - 0.5) * 0.7;
    const distance = 5 + 26 * Math.sqrt(random());
    const cx = 50 + Math.cos(angle) * distance;
    const cy = 50 + Math.sin(angle) * distance;
    // The carved circles are smaller than the drawn ones, so the foreground still leads
    // and the background is what shows through.
    const r = i % 2 === 0 ? 11 + random() * 15 : 8 + random() * 11;
    shapes += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${i % 2 === 0 ? foreground : background}"/>`;
  }

  const ringAngle = random() * Math.PI * 2;
  const ringX = 50 + Math.cos(ringAngle) * 8;
  const ringY = 50 + Math.sin(ringAngle) * 8;
  shapes += `<circle cx="${ringX.toFixed(1)}" cy="${ringY.toFixed(1)}" r="${(26 + random() * 12).toFixed(1)}" fill="none" stroke="${foreground}" stroke-width="4"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100" role="img" aria-hidden="true" focusable="false"><rect width="100" height="100" fill="${background}"/>${shapes}</svg>`;
}
