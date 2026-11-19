/**
 * A small Prometheus registry. No dependency, no background export: the
 * `/metrics` route renders whatever this process has counted.
 */

interface Counter {
  labels: Record<string, string>;
  value: number;
}

function keyOf(labels: Record<string, string>): string {
  return Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}="${value.replace(/"/g, '\\"')}"`)
    .join(",");
}

export interface MetricsRegistry {
  increment(name: string, labels?: Record<string, string>, by?: number): void;
  observe(name: string, value: number, labels?: Record<string, string>): void;
  render(): string;
}

export function createMetrics(): MetricsRegistry {
  const counters = new Map<string, Map<string, Counter>>();
  const observations = new Map<
    string,
    { labels: Record<string, string>; count: number; sum: number }
  >();

  return {
    increment(name, labels = {}, by = 1) {
      const key = keyOf(labels);
      let series = counters.get(name);
      if (!series) {
        series = new Map();
        counters.set(name, series);
      }
      const existing = series.get(key);
      if (existing) existing.value += by;
      else series.set(key, { labels, value: by });
    },

    observe(name, value, labels = {}) {
      const key = `${name}:${keyOf(labels)}`;
      const existing = observations.get(key);
      if (existing) {
        existing.count++;
        existing.sum += value;
      } else {
        observations.set(key, { labels, count: 1, sum: value });
      }
    },

    render() {
      const lines: string[] = [];

      for (const [name, series] of counters) {
        lines.push(`# HELP ${name} Korrekt counter`);
        lines.push(`# TYPE ${name} counter`);
        for (const counter of series.values()) {
          const labels = Object.entries(counter.labels)
            .map(([key, value]) => `${key}="${value.replace(/"/g, '\\"')}"`)
            .join(",");
          lines.push(`${name}${labels ? `{${labels}}` : ""} ${counter.value}`);
        }
      }

      for (const [key, observation] of observations) {
        const name = key.slice(0, key.indexOf(":"));
        const labels = Object.entries(observation.labels)
          .map(([label, value]) => `${label}="${value.replace(/"/g, '\\"')}"`)
          .join(",");
        const suffix = labels ? `{${labels}}` : "";
        lines.push(`# TYPE ${name}_count counter`);
        lines.push(`${name}_count${suffix} ${observation.count}`);
        lines.push(`# TYPE ${name}_sum counter`);
        lines.push(`${name}_sum${suffix} ${observation.sum}`);
      }

      lines.push("# TYPE korrekt_up gauge");
      lines.push("korrekt_up 1");
      return `${lines.join("\n")}\n`;
    },
  };
}

export const metrics = createMetrics();
