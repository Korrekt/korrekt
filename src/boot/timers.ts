import { MIRROR_TICK_SECONDS, runDueMirrors } from "../api/v3/mirror";
import { reapAll, retentionFromEnv, runRetention } from "../ci/queue";
import { config } from "../config";
import { log } from "../lib/logger";
import { drainOutbox } from "../mail/outbox";

/**
 * The housekeeping that must not sit on a request path: retention (D7), the reaper (D41),
 * pull mirroring (D44) and the mail drain (D37). Each is one timer, and each guards against
 * overlapping passes itself.
 *
 * `stop` exists for the shutdown handler: clearing the timers first makes the order of a
 * shutdown explicit rather than leaving it to `process.exit`.
 */
export function startTimers(deps: {
  store: Parameters<typeof runRetention>[0];
  now: () => number;
  enroute: Parameters<typeof runDueMirrors>[0]["enroute"];
  smtp: Parameters<typeof drainOutbox>[0]["config"] | undefined;
}): { stop: () => void } {
  /**
   * Retention (D7). A timer beside the mail drain, not a request path: a pruner that throws
   * into a push turns housekeeping into a failed push. The interval is coarse — an hour — so
   * the pass costs nothing measurable and the data volume grows with what is being used, not
   * with everything that has been.
   */
  const { store, now, enroute, smtp } = deps;
  const retention = retentionFromEnv();
  const retentionTimer = setInterval(
    () => void runRetention(store, now(), retention),
    retention.intervalSeconds * 1000,
  );
  retentionTimer.unref?.();

  /**
   * The reaper (D41). A timer for the same reason retention has one: `reapExpired` was only
   * reached from the lease route, so a job nobody leased aged only while a worker was
   * polling. A queue that nobody polls must still expire, or a required check blocks a merge
   * forever with no explanation anywhere.
   */
  const reaperTimer = setInterval(
    () => void reapAll(store, { now: now(), publicUrl: config.publicUrl }),
    60_000,
  );
  reaperTimer.unref?.();

  /**
   * Pull mirroring (D44). The writer's timer, one pass at a time: a fetch is a network call
   * that can outlast the interval, and two of them against one repository would race over the
   * same refs.
   */
  let mirroring = false;
  const mirrorTimer = setInterval(() => {
    if (mirroring) return;
    mirroring = true;
    runDueMirrors({ enroute, store, now })
      .catch((error: unknown) => {
        log.warn("mirror pass failed", { error });
      })
      .finally(() => {
        mirroring = false;
      });
  }, MIRROR_TICK_SECONDS * 1000);
  mirrorTimer.unref?.();

  /**
   * The mail drain (D37). A timer, not a request path: a route must never wait for a relay.
   * Overlapping drains would send the same queued record twice, so the guard is explicit —
   * there is one writer (D7), but a drain is asynchronous and can outlast the interval.
   */
  let draining = false;
  const mailTimer =
    smtp && config.mailInterval > 0
      ? setInterval(() => {
          if (draining) return;
          draining = true;
          drainOutbox({ store, config: smtp, now }, 20)
            .catch((error: unknown) => {
              log.warn("mail drain failed", { error });
            })
            .finally(() => {
              draining = false;
            });
        }, config.mailInterval * 1000)
      : undefined;
  mailTimer?.unref?.();

  return {
    stop() {
      if (mailTimer) clearInterval(mailTimer);
      clearInterval(retentionTimer);
      clearInterval(reaperTimer);
      clearInterval(mirrorTimer);
    },
  };
}
