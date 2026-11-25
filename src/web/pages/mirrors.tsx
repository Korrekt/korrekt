import { SettingsCard } from "./page-layout";
import { RelativeTime } from "./time";

/** The mirror state the settings card renders; mirrors the API's `mirror` object (D44). */
export interface MirrorSummary {
  upstream: string;
  prefixes: string[];
  interval_seconds: number;
  has_credentials: boolean;
  consecutive_failures: number;
  last_run: {
    started_at: number;
    finished_at: number;
    changes: Array<{ ref: string; change: string }>;
    rejected: Array<{ ref: string; message: string }>;
    error: string | null;
  } | null;
}

/**
 * The pull-mirror card (D44).
 *
 * It says out loud that a mirrored repository is read-only for clients, because the push
 * refusal is the surprising part: without that sentence, "why can I not push here" has no
 * answer on the page that made it true.
 */
export function MirrorCard(props: { repository: string; mirror?: MirrorSummary | null }) {
  const base = `/${props.repository}`;
  const mirror = props.mirror ?? null;
  const run = mirror?.last_run ?? null;
  const defaults = ["refs/heads/", "refs/tags/"];

  return (
    <>
      <SettingsCard title="Mirror">
        <p class="muted">
          A pull mirror copies an upstream repository into this one on a timer, and runs no hooks:
          the fetch is Korrekt acting as an administrator, not a client pushing. While a mirror is
          set this repository is read-only for clients — a push is refused and names the upstream,
          rather than being accepted and then rewound by the next fetch.
        </p>

        {mirror ? (
          <>
            <dl class="fact-list">
              <dt>Upstream</dt>
              <dd>
                <code>{mirror.upstream}</code>
              </dd>
              <dt>Prefixes</dt>
              <dd>
                <code>{mirror.prefixes.join(" ")}</code>
              </dd>
              <dt>Every</dt>
              <dd>{Math.round(mirror.interval_seconds / 60)} minutes</dd>
              <dt>Credentials</dt>
              <dd>
                {mirror.has_credentials
                  ? "configured, never shown again"
                  : "none — anonymous fetch"}
              </dd>
              <dt>Last fetch</dt>
              <dd>
                {run === null ? (
                  "never — the next tick fetches"
                ) : run.error ? (
                  <>
                    Failed <RelativeTime value={new Date(run.finished_at * 1000).toISOString()} />
                    {mirror.consecutive_failures > 1
                      ? ` (${mirror.consecutive_failures} attempts in a row)`
                      : ""}
                    : {run.error}
                  </>
                ) : (
                  <>
                    <RelativeTime value={new Date(run.finished_at * 1000).toISOString()} /> ·{" "}
                    {run.changes.length} ref(s) changed · {run.rejected.length} rejected
                  </>
                )}
              </dd>
            </dl>

            {run && run.rejected.length > 0 ? (
              <ul class="list">
                {run.rejected.map((rejection) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{rejection.ref}</code>
                      </div>
                      <div class="list__meta">{rejection.message}</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            <div class="form__actions">
              <form method="post" action={`${base}/settings/mirror/fetch`}>
                <button class="btn btn--primary" type="submit">
                  Fetch now
                </button>
              </form>
              <a class="btn" href={`${base}/settings/mirror/delete`}>
                Stop mirroring…
              </a>
            </div>
          </>
        ) : (
          <p class="muted">This repository is not mirrored.</p>
        )}
      </SettingsCard>

      <SettingsCard title={mirror ? "Change the mirror" : "Start mirroring"}>
        <form method="post" action={`${base}/settings/mirror`} class="form">
          <label class="field">
            <span class="field__label">Upstream URL</span>
            <input
              class="input"
              name="upstream"
              type="url"
              required
              value={mirror?.upstream ?? ""}
              placeholder="https://github.com/acme/widgets.git"
            />
          </label>
          <label class="field">
            <span class="field__label">Prefixes</span>
            <input
              class="input"
              name="prefixes"
              value={(mirror?.prefixes ?? defaults).join(", ")}
            />
            <span class="field__hint">Which refs the fetch may write.</span>
          </label>
          <label class="field">
            <span class="field__label">Interval (seconds)</span>
            <input
              class="input input--narrow num"
              name="interval_seconds"
              type="number"
              min="60"
              value={mirror?.interval_seconds ?? 900}
            />
          </label>
          <label class="field">
            <span class="field__label">Username</span>
            <input
              class="input"
              name="username"
              autocomplete="off"
              placeholder="any, for a token"
            />
          </label>
          <label class="field">
            <span class="field__label">Password or token</span>
            <input
              class="input"
              name="password"
              type="password"
              autocomplete="new-password"
              aria-describedby="mirror-credentials-hint"
            />
            <span class="field__hint" id="mirror-credentials-hint">
              {mirror?.has_credentials
                ? "Leave both empty to keep the stored credentials."
                : "Optional: a public upstream needs none."}{" "}
              Stored on the data volume and never returned by the API.
            </span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              {mirror ? "Save mirror" : "Start mirroring"}
            </button>
          </div>
        </form>
      </SettingsCard>
    </>
  );
}
