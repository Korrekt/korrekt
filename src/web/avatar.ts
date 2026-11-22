/**
 * Generated avatars (D50).
 *
 * Every person gets a face without uploading one, and the same login always gives the
 * same face: the product never stores these, so two processes rendering the same login
 * must agree. Two flat colours, no gradient, no image, no network.
 *
 * The shape is one closed Gielis superformula curve. The seed picks one of five parameter
 * families — plain carve, many petals, sharp, soft lobes, double carve — so the field has
 * range without any of them collapsing into a disc. Each face is the curve, then one or
 * two rotated copies in the background colour cut into it. No core, no ring: the carves
 * are the whole composition.
 *
 * Nothing about the login reaches the markup: it only ever becomes a seed.
 * The same algorithm is in the design framework's `mocks/avatars/avatar-systems.js`;
 * change one, change both.
 */

/** Flat pairs only. Each ships its own foreground, so nothing is composed on the fly. */
const PALETTES: ReadonlyArray<readonly [background: string, foreground: string]> = [
  ["#ffe629", "#0b0f14"],
  ["#0b0f14", "#ffe629"],
  ["#00e676", "#04120a"],
  ["#04120a", "#00e676"],
  ["#0b4dff", "#ffffff"],
  ["#ffffff", "#0b4dff"],
  ["#ff1744", "#fff0f2"],
  ["#fff0f2", "#ff1744"],
  ["#a21caf", "#fff0ff"],
  ["#fff0ff", "#a21caf"],
  ["#00e5ff", "#001416"],
  ["#001416", "#00e5ff"],
];

interface Family {
  /** Inclusive range for the lobe count. */
  petals: [number, number];
  /** Range for the exponent that decides round versus spiky. */
  round: [number, number];
  /** Range for the exponent that decides the arms' width. */
  width: [number, number];
  /** Range for the two axis scale factors. */
  axis: [number, number];
  /** Accepted radial spread: below is a disc, above is a spider. */
  spread: [number, number];
  /** How far the shape may be pushed off centre. */
  shift: number;
  /** Scale of each carved copy, as a fraction of the outer curve. */
  carves: number[];
}

const FAMILIES: readonly Family[] = [
  {
    petals: [5, 12],
    round: [0.2, 1.1],
    width: [0.3, 3.5],
    axis: [0.7, 1.6],
    spread: [0.22, 0.62],
    shift: 3,
    carves: [0.64],
  },
  {
    petals: [10, 17],
    round: [0.5, 1.2],
    width: [0.4, 2.0],
    axis: [0.8, 1.4],
    spread: [0.18, 0.5],
    shift: 2,
    carves: [0.62],
  },
  {
    petals: [5, 10],
    round: [0.15, 0.45],
    width: [1.8, 3.8],
    axis: [0.7, 1.3],
    spread: [0.24, 0.7],
    shift: 2,
    carves: [0.66],
  },
  {
    petals: [4, 9],
    round: [1.0, 1.9],
    width: [0.3, 1.1],
    axis: [0.6, 1.7],
    spread: [0.16, 0.42],
    shift: 4,
    carves: [0.6],
  },
  {
    petals: [6, 13],
    round: [0.3, 1.0],
    width: [0.4, 2.6],
    axis: [0.7, 1.5],
    spread: [0.2, 0.55],
    shift: 3,
    carves: [0.7, 0.42],
  },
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

const TAU = Math.PI * 2;
const between = (random: () => number, [low, high]: [number, number]) =>
  low + random() * (high - low);

/**
 * An SVG document for one login. Nothing from the login reaches the output except through
 * the seed, so there is no string to escape: the markup is numbers and palette literals.
 */
export function generatedAvatar(login: string): string {
  const random = stream(seedOf(login.toLowerCase()));
  const [background, foreground] = PALETTES[Math.floor(random() * PALETTES.length)]!;
  const family = FAMILIES[Math.floor(random() * FAMILIES.length)]!;

  let radii: number[] = [];
  let max = 0;

  // Re-roll until the curve sits between "disc" and "spider legs" for this family.
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const petals = Math.floor(between(random, family.petals));
    const round = between(random, family.round);
    const width = between(random, family.width);
    const axisA = between(random, family.axis);
    const axisB = between(random, family.axis);
    radii = [];
    max = 0;
    for (let i = 0; i < 240; i += 1) {
      const t = (i / 240) * TAU;
      const first = Math.pow(Math.abs(Math.cos((petals * t) / 4) / axisA), width);
      const second = Math.pow(Math.abs(Math.sin((petals * t) / 4) / axisB), width);
      const r = Math.pow(first + second, -1 / round);
      const value = Number.isFinite(r) ? r : 0;
      radii.push(value);
      if (value > max) max = value;
    }
    const mean = radii.reduce((sum, value) => sum + value, 0) / radii.length;
    const variance =
      radii.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / radii.length;
    const spread = Math.sqrt(variance) / mean;
    if (max > 0 && spread > family.spread[0] && spread < family.spread[1] && mean > max * 0.2) {
      break;
    }
  }

  const path = (scale: number): string => {
    let d = "";
    for (let j = 0; j <= 240; j += 1) {
      const r = Math.max(Math.min((radii[j % radii.length]! / max) * scale, 58), scale * 0.18);
      const t = (j / 240) * TAU;
      d += `${j ? "L" : "M"}${(50 + Math.cos(t) * r).toFixed(1)} ${(50 + Math.sin(t) * r).toFixed(1)}`;
    }
    return `${d}Z`;
  };

  const dx = ((random() * 2 - 1) * family.shift).toFixed(1);
  const dy = ((random() * 2 - 1) * family.shift).toFixed(1);
  let shapes = `<path d="${path(44)}" fill="${foreground}" transform="translate(${dx} ${dy})"/>`;
  for (const carve of family.carves) {
    shapes += `<path d="${path(44 * carve)}" fill="${background}" transform="rotate(${(random() * 360).toFixed(0)} 50 50)"/>`;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100" role="img" aria-hidden="true" focusable="false">` +
    `<rect width="100" height="100" fill="${background}"/>${shapes}</svg>`
  );
}
