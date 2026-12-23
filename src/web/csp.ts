import { BOARD_SCRIPT } from "./console/board-script";
import { CONSOLE_SPLIT_SCRIPT } from "./console/console-script";
import { MARKDOWN_SCRIPT } from "./layout/markdown";
import { MENU_SCRIPT, PALETTE_SCRIPT, THEME_SCRIPT } from "./layout/scripts";
import { LIVE_CONSOLE_SCRIPT } from "./live-script";
import {
  AUTOSUBMIT_SELECT_SCRIPT,
  CONSOLE_RAIL_SCRIPT,
  DEVICE_CODE_SCRIPT,
  LOGIN_PASSKEY_SCRIPT,
  LOGIN_SLOGAN_SCRIPT,
  REPO_REF_SWITCH_SCRIPT,
  SECURITY_PASSKEY_SCRIPT,
} from "./page-scripts";
import { LIVE_RELOAD_SCRIPT } from "./reload";

/**
 * The Content-Security-Policy for every HTML page the web tier serves (issue #24).
 *
 * The header is a second, independent stop behind the HTML escaping: a hole in
 * `renderMarkdown` or in any future sink that forgets to escape becomes a broken image
 * or a dropped element instead of script execution. `script-src` allows only our own
 * bundle and the inline scripts the pages write themselves, each named by the SHA-256
 * of its text, so an injected script has no hash to match and does not run.
 *
 * Every inline script is a constant (the ones in this file's imports, and
 * `page-scripts.ts` for the single-page ones) and listed here once. A script that is
 * added without an entry is blocked in the browser; `tests/web-csp.test.ts` renders the
 * pages and fails when an inline script is not covered by the header.
 */

/** Every inline <script> the web tier writes, and nothing else. */
const INLINE_SCRIPTS: readonly string[] = [
  THEME_SCRIPT,
  PALETTE_SCRIPT,
  MENU_SCRIPT,
  MARKDOWN_SCRIPT,
  LIVE_RELOAD_SCRIPT,
  LIVE_CONSOLE_SCRIPT,
  CONSOLE_SPLIT_SCRIPT,
  BOARD_SCRIPT,
  CONSOLE_RAIL_SCRIPT,
  LOGIN_PASSKEY_SCRIPT,
  LOGIN_SLOGAN_SCRIPT,
  SECURITY_PASSKEY_SCRIPT,
  REPO_REF_SWITCH_SCRIPT,
  DEVICE_CODE_SCRIPT,
  AUTOSUBMIT_SELECT_SCRIPT,
];

/** `'sha256-…'` for one script, as the browser hashes the element's text. */
function inlineHash(script: string): string {
  return `'sha256-${new Bun.CryptoHasher("sha256").update(script).digest("base64")}'`;
}

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' ${INLINE_SCRIPTS.map(inlineHash).join(" ")}`,
  // Inline style attributes place the console panes and the gantt marks, and style is not a
  // script sink; keeping it inline costs nothing an attacker can execute.
  "style-src 'self' 'unsafe-inline'",
  // A Markdown body may show an image from anywhere, and the checkbox tick is a data: URI.
  "img-src 'self' data: https: http:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
