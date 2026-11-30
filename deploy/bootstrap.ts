/**
 * The first way in.
 *
 * Korrekt has no local passwords: an account is created by an administrator or by an
 * identity provider. A fresh instance has neither, so the container mints one
 * administrator token, writes it to the volume and says where it is. It is printed to
 * the volume, not to the log, because container logs are usually shipped somewhere.
 */

import { readFileSync, writeFileSync } from "node:fs";

import type { Logger } from "../src/lib/logger";

export interface BootstrapInput {
  dataDir: string;
  env: Record<string, string | undefined>;
  log: Logger;
}

export function bootstrapTokenPath(dataDir: string): string {
  return `${dataDir}/secrets/admin-token`;
}

export async function mintBootstrapToken(input: BootstrapInput): Promise<void> {
  const path = bootstrapTokenPath(input.dataDir);
  try {
    if (readFileSync(path, "utf8").trim() !== "") {
      input.log.info("administrator token already exists", { path });
      return;
    }
  } catch {
    // Nothing there yet: this is the first boot.
  }

  const minted = Bun.spawnSync(
    [
      "bun",
      "scripts/mint-token.ts",
      "--name",
      "bootstrap",
      "--sub",
      "admin",
      "--login",
      "admin",
      "--groups",
      "korrekt:admin",
      "--days",
      "30",
    ],
    { env: input.env, stdout: "pipe", stderr: "pipe" },
  );

  const token = minted.stdout.toString().trim();
  if (minted.exitCode !== 0 || token === "") {
    // The forge is up; only the convenience of a first token failed. Say so, do not
    // take the instance down for it.
    input.log.warn("could not mint the administrator token", {
      code: minted.exitCode,
      stderr: minted.stderr.toString().trim(),
    });
    return;
  }

  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  const lines = [
    "",
    "Korrekt is up. An administrator token was minted for the first sign-in.",
    `  file      ${path}`,
    `  read it   docker exec <container> cat ${path}`,
    "  use it    Authorization: Bearer <token> against the API,",
    "            or `gh auth login --with-token` with KORREKT_PUBLIC_URL as the host",
    "  expires   in 30 days; create a real account, then revoke this one",
    "",
  ];
  console.log(lines.join("\n"));
  input.log.info("administrator token minted", { path });
}
