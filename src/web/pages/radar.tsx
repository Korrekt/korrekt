import type { HomeLane, HomeWindow } from "../home/events";
import { LiveNotice, LiveScript, liveAttributes, type ConsoleLive } from "../live-region";
import type { HealthRow } from "../home/health";

/**
 * The home radar (0106).
 *
 * Home answers "what is happening", not "what do I owe": one axis, a lane per repository,
 * a ball per record that appeared. Kind is the only thing colour says — an issue, a pull
 * request, a comment, a review — and a record that involves the reader is *ringed*, so
 * identity is a shape and never competes with the palette.
 *
 * Health is deliberately not here. It is a ribbon in its own column with its own words,
 * because a check that failed is a state the repository was in, not an event that happened
 * at a moment. Reading the two as one thing is the mistake this page is built to avoid.
 */
export interface RadarProps {
  viewer: string;
  window: HomeWindow;
  /** Epoch milliseconds. */
  since: number;
  now: number;
  lanes: HomeLane[];
  health: HealthRow[];
  /** Every event in the window, for the counts. */
  total: number;
  mine: number;
  /** How many repositories were read at all. */
  repositories: number;
  /** The feed this page watches, and the watermark it was drawn from (0107). */
  live?: ConsoleLive;
}

const KIND_CLASS: Record<string, string> = {
  issue: "ball--issue",
  pull: "ball--pull",
  comment: "ball--comment",
  review: "ball--review",
  push: "ball--push",
};

/** The axis: five labels from the start of the window to now. */
function ticks(props: RadarProps): Array<{ at: number; label: string }> {
  const span = props.now - props.since;
  const count = 4;
  const out: Array<{ at: number; label: string }> = [];
  for (let index = 0; index <= count; index += 1) {
    const at = props.since + (span * index) / count;
    out.push({ at, label: index === count ? "now" : clock(at) });
  }
  return out;
}

function clock(at: number): string {
  // Epoch seconds in the store; `Date` takes milliseconds.
  const date = new Date(at * 1000);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Where a ball sits on the lane, left to right, and which fade step it takes. */
function place(at: number, props: RadarProps): { left: number; age: 1 | 2 | 3 } {
  const span = Math.max(1, props.now - props.since);
  const ratio = Math.min(1, Math.max(0, (at - props.since) / span));
  const fraction = (props.now - at) / span;
  const age = fraction < 1 / 3 ? 3 : fraction < 2 / 3 ? 2 : 1;
  return { left: 100 * ratio, age };
}

/** A deterministic vertical offset, so a lane reads as a scatter and never reshuffles. */
function rise(index: number): number {
  return 22 + ((index * 37) % 56);
}

export function RadarHome(props: RadarProps) {
  const windows: HomeWindow[] = ["8h", "24h", "48h", "7d"];
  const label: Record<HomeWindow, string> = {
    "8h": "8 h",
    "24h": "24 h",
    "48h": "48 h",
    "7d": "7 d",
  };

  return (
    <div class="radar" {...liveAttributes(props.live)}>
      <LiveNotice />

      <div class="radar__head">
        <h1>Now</h1>
        <span class="muted small">
          {props.repositories} {props.repositories === 1 ? "repository" : "repositories"} ·{" "}
          <b class="num">{props.total}</b> events · <b class="num">{props.mine}</b> involve you
        </span>
        <span class="radar__windows">
          {windows.map((candidate) => (
            <a
              class="pill"
              href={`/home?window=${candidate}`}
              aria-current={candidate === props.window ? "page" : undefined}
            >
              {label[candidate]}
            </a>
          ))}
        </span>
      </div>

      {props.lanes.length === 0 ? (
        <div class="empty">
          <p>Nothing to read here yet — no repository you can see has any activity.</p>
        </div>
      ) : (
        <div class="radar__body">
          <div class="radar__field">
            <div class="radar__axis">
              <span />
              <div class="radar__ticks">
                {ticks(props).map((tick) => (
                  <a href={`/home?window=${props.window}&until=${Math.round(tick.at)}`}>
                    {tick.label}
                  </a>
                ))}
              </div>
            </div>

            {props.lanes.map((lane) => (
              <div class="radar__lane">
                <a class="radar__name mono" href={`/${lane.repo}/issues`}>
                  {lane.repo}
                  <span class="num">{lane.events.length}</span>
                </a>
                <div class="radar__track">
                  {lane.events.map((event, index) => {
                    const spot = place(event.at, props);
                    return (
                      <a
                        class={`ball ${KIND_CLASS[event.kind] ?? "ball--issue"} age-${spot.age}${
                          event.mine ? " ball--mine" : ""
                        }`}
                        style={`left:${spot.left.toFixed(2)}%; top:${rise(index)}%`}
                        href={`/${event.repo}/${event.kind === "pull" ? "pull" : "issues"}/${event.number}`}
                        title={`${event.kind} · ${event.title}${event.actor ? ` · ${event.actor}` : ""} · ${clock(event.at)}`}
                      />
                    );
                  })}
                </div>
              </div>
            ))}

            <p class="radar__legend">
              <span>
                <i class="ball ball--issue" />
                issue
              </span>
              <span>
                <i class="ball ball--pull" />
                pull request
              </span>
              <span>
                <i class="ball ball--comment" />
                comment
              </span>
              <span>
                <i class="ball ball--review" />
                review
              </span>
              <span>
                <i class="ball ball--push" />
                push
              </span>
              <span>
                <i class="ball ball--issue ball--mine" />
                yours
              </span>
              <span class="muted">dimmer = older</span>
            </p>
          </div>

          <aside class="radar__health">
            <h2>Health · {label[props.window]}</h2>
            {props.health.map((row) => (
              <div class="health">
                <a class="health__name mono" href={`/${row.repo}/runs`}>
                  {row.repo}
                  <em>{row.word}</em>
                </a>
                <div class="health__ribbon">
                  {row.slices.map((slice) => (
                    <i class={`ribbon__slice ribbon--${slice}`} />
                  ))}
                </div>
              </div>
            ))}
            <p class="muted small">
              A check is a state, not an event: green passed, red failed, grey nothing ran. It is
              never drawn as a ball.
            </p>
          </aside>
        </div>
      )}
      <LiveScript />
    </div>
  );
}
