import { cpus, totalmem, type } from "node:os";

import { round, type Result } from "./measure";
import { type Options } from "./options";

export function printTable(
  results: Result[],
  fixture: string,
  sqliteVersion: string,
  options: Options,
): void {
  const cpu = cpus()[0];
  console.log("");
  console.log("Korrekt volume benchmark");
  console.log(
    `machine: ${type()} ${process.arch} ${cpu?.model ?? "unknown CPU"} ` +
      `${cpus().length} CPU, ${(totalmem() / 1024 ** 3).toFixed(1)} GiB`,
  );
  console.log(`runtime: bun ${Bun.version}, sqlite ${sqliteVersion} (bun:sqlite, in process)`);
  console.log(`fixture: ${fixture}`);
  console.log(
    `samples: ${options.iterations} per scenario, ${options.warmup} warmup, ` +
      `${options.budgetMs} ms budget (minimum 5)`,
  );
  console.log("");
  console.log("scenario             n     p50 ms   p95 ms   p99 ms    max ms  result");
  console.log("-------------------  ---  --------  -------  --------  -------  ----------------");
  for (const result of results) {
    const name = result.cold ? `${result.name}*` : result.limited ? `${result.name}!` : result.name;
    console.log(
      `${name.padEnd(19)}  ${String(result.n).padStart(3)}  ` +
        `${round(result.p50).toFixed(1).padStart(8)}  ` +
        `${round(result.p95).toFixed(1).padStart(7)}  ` +
        `${round(result.p99).toFixed(1).padStart(8)}  ` +
        `${round(result.max).toFixed(1).padStart(7)}  ${result.detail}`,
    );
  }
  if (results.some((result) => result.cold)) {
    console.log("");
    console.log(
      "* cold: a single first read, never repeated; see docs/contributor/performance.md.",
    );
  }
}
