/*
 * Lucide v0.468.0 — https://lucide.dev — ISC licensed.
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
 * All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 * Generated from docs/contributor/design/icons.js. Change the library there first;
 * this file is the product's typed mirror, not a second drawing. It is split by where a
 * glyph is drawn — the chrome in `paths/chrome`, the content in `paths/content` — because
 * the union of names is what keeps the two halves exhaustive.
 */

import type { Child } from "hono/jsx";

import type { IconName } from "./names";
import { INTERFACE_PATHS } from "./paths/chrome";
import { CONTENT_PATHS } from "./paths/content";

export type { ContentIconName, IconName, InterfaceIconName } from "./names";

// The two halves are typed against disjoint name sets, so their spread is exhaustive over
// `IconName` even though TypeScript cannot see that on its own.
const PATHS = { ...INTERFACE_PATHS, ...CONTENT_PATHS } as Record<IconName, Child>;

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  const size = props.size ?? 18;
  return (
    <svg
      class={props.class ? `icon ${props.class}` : "icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[props.name]}
    </svg>
  );
}
