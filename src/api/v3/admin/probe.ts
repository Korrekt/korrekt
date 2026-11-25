import { config } from "../../../config";
import type { ApiDeps } from "../helpers";

/**
 * Whether Enroute answers, measured here rather than inferred from the registry: the
 * registry keeps its last good answer through an outage (D10), so a ready registry can
 * be an old one, and "is it reachable right now" is the question this panel asks.
 *
 * One bounded page, not `registry.refresh()`: the point is a round trip, and listing
 * every repository would make the probe cost grow with the deployment.
 */
export async function probeEnroute(deps: ApiDeps): Promise<{
  endpoint: string;
  reachable: boolean;
  latency_ms: number | null;
  error: string | null;
}> {
  const endpoint = config.grpcAddress;
  const started = performance.now();
  try {
    await deps.enroute.listRepositories({ limit: 1 });
    return {
      endpoint,
      reachable: true,
      latency_ms: Math.round(performance.now() - started),
      error: null,
    };
  } catch (failure) {
    return {
      endpoint,
      reachable: false,
      latency_ms: Math.round(performance.now() - started),
      error: (failure as Error).message,
    };
  }
}
