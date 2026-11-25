/**
 * The avatar is an image, not a letter bubble: an uploaded face has to appear everywhere
 * the person does. `version` is the content hash, so a new upload is a new URL; without
 * one the server's short cache keeps the window small.
 */
export function Avatar(props: { login: string; size?: number; version?: string }) {
  const size = props.size ?? 24;
  // The framework names the four sizes; the inline pair stays because callers pass any
  // height, and the class lets a rule target the named size without measuring the style.
  const named =
    size === 24 ? " avatar--sm" : size === 56 ? " avatar--lg" : size === 220 ? " avatar--xl" : "";
  return (
    <img
      class={`avatar${named}`}
      src={`/avatars/${encodeURIComponent(props.login)}${props.version ? `?v=${props.version}` : ""}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      style={`width:${size}px;height:${size}px`}
    />
  );
}

/**
 * A label's colour, as the two properties `.lbl` reads. A repository picks its own hue, so
 * it cannot be one of the framework's five presets: the chip is filled with that hue, and
 * the ink is whichever of black and white reads on it. Choosing the ink here rather than
 * in CSS is the point — contrast is a property of the hue, and the same fill has to work in
 * both themes, so the answer cannot be `var(--ink)` and cannot be a tint washed over the
 * surface. A pale hue gets black, a deep one gets white, and the label stays a label.
 */
export function labelStyle(color?: string): string | undefined {
  if (!color) return undefined;
  const hex = color.startsWith("#") ? color : `#${color}`;
  const rgb = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  if (rgb.length !== 3 || rgb.some(Number.isNaN)) return undefined;

  // WCAG relative luminance, then the better of the two inks by contrast ratio. A
  // threshold on luminance alone gets mid tones wrong — `#b26bff` is light enough for
  // black and too dark for white — so the ratio decides.
  const channel = (value: number) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  const luminance = (values: number[]) =>
    0.2126 * channel(values[0]! / 255) +
    0.7152 * channel(values[1]! / 255) +
    0.0722 * channel(values[2]! / 255);
  const contrast = (fill: number[], ink: number[]) => {
    const a = luminance(fill);
    const b = luminance(ink);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const mix = (values: number[], towards: number, amount: number) =>
    values.map((value) => Math.round(value + (towards - value) * amount));

  const BLACK = [11, 15, 20];
  const WHITE = [255, 255, 255];
  const onBlack = contrast(rgb, BLACK);
  const onWhite = contrast(rgb, WHITE);
  const ink = onBlack >= onWhite ? BLACK : WHITE;

  // GitHub's mid red — `d73a4a` — reaches only 4.2:1 with either ink. A label has to stay
  // its own colour, so the fill moves towards the ink it already chose just far enough to
  // clear 4.5:1: the hue survives, the word is readable.
  let fill = rgb;
  for (let step = 0; step < 20 && contrast(fill, ink) < 4.5; step += 1) {
    fill = mix(fill, ink[0] === 255 ? 0 : 255, 0.04);
  }
  const toHex = (values: number[]) =>
    `#${values.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  return [`--lbl-solid: ${toHex(fill)}`, `--lbl-ink: ${toHex(ink)}`].join("; ");
}

/**
 * A label chip, scoped or not.
 *
 * `Risk::High` is one label with a scope in its name, so the chip draws the two parts: the
 * scope on a deeper shade of the label's own fill, the value on the fill. The name itself
 * never changes — the store, the filter and the API keep the `::`, and the separator stays
 * in the markup for a screen reader, which would otherwise hear "RiskHigh".
 */
export function LabelChip(props: { name: string; color?: string }) {
  // Only the first `::` splits: the value may itself contain one, and a name with an empty
  // half (`::High`, `Risk::`) is not scoped — it is just a name with a double colon in it.
  const [scope, ...rest] = props.name.split("::");
  const value = rest.join("::");
  if (!scope || !value) {
    return (
      <span class="lbl" style={labelStyle(props.color)}>
        {props.name}
      </span>
    );
  }
  return (
    <span class="lbl lbl--scoped" style={labelStyle(props.color)}>
      <span class="lbl__scope">{scope}</span>
      <span class="visually-hidden">::</span>
      <span class="lbl__value">{value}</span>
    </span>
  );
}

/**
 * Labels read in one order everywhere: by name, ignoring case, with the scope left in the
 * string so `Area::Hooks` sorts under A and `Risk::High` under R. Sorting by usage told the
 * reader nothing they could not count from the rows; a list you can scan alphabetically is
 * the one thing a set of labels is for.
 */
export function sortLabels<T extends { name: string }>(labels: T[]): T[] {
  return [...labels].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
  );
}
