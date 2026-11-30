/**
 * Readiness gates between the container's processes.
 *
 * A child that is running is not a child that is ready. The store elects, Enroute opens
 * its listeners, the app migrates before it answers. Each gate here is the small,
 * honest version of that wait: poll a URL that only answers when the work is done.
 */

export async function waitForHttp(input: {
  url: string;
  label: string;
  timeoutMs: number;
  intervalMs?: number;
}): Promise<void> {
  const deadline = Date.now() + input.timeoutMs;
  let last = "no answer";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(input.url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(input.intervalMs ?? 250);
  }
  const seconds = Math.round(input.timeoutMs / 1000);
  throw new Error(`${input.label} did not answer within ${seconds}s (${input.url}: ${last})`);
}
