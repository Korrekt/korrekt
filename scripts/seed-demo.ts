/**
 * Seed the development instance with a realistic demo repository.
 *
 *   docker compose exec -T app bun scripts/seed-demo.ts
 *
 * It creates and owns `octocat/enroute-041`, mints day-long tokens for octocat, anner,
 * bjorn and dana, and backdates the records so the console does not read "just now"
 * thirty times. Re-running it deletes and recreates that one repository.
 *
 * The instance must be the development stack: this writes to whatever store
 * `KORREKT_STORE_URL` names.
 */

import { main } from "./seed/run";

await main();
