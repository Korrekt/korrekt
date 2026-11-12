import { app } from "./app";

const port = Number(process.env.PORT ?? 3000);

/**
 * Bun runs this default export directly. No framework CLI, so no `--bun`
 * prefix footgun (D15).
 *
 * `idleTimeout` is raised from Bun's 10s default because Enroute allows a hook
 * up to `hooks.timeout` (10s by default) before it fails the Git request; a
 * server-side timeout at the same second would turn a slow hook into a mystery.
 */
export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
};

console.log(`korrekt listening on :${port}`);
