import type { AskChartData } from "@/lib/search-types";

/** A small horizontal bar chart in plain SVG: the numbers come from Magnet's data, never from the model. Every bar also has its number written out. */
export function AskChart({ chart }: { chart: AskChartData }) {
  const max = Math.max(1, ...chart.values);
  const rows = chart.labels.slice(0, 12).map((l, i) => ({ label: l, value: chart.values[i] ?? 0 }));
  return (
    <figure className="mt-3 rounded-xl border bg-card p-3" aria-label={chart.title}>
      <figcaption className="mb-2 text-xs font-semibold text-muted-foreground">
        {chart.title}
      </figcaption>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li
            key={r.label}
            className="grid grid-cols-[minmax(0,7.5rem)_1fr_2rem] items-center gap-2 text-xs"
          >
            <span className="truncate" title={r.label}>
              {r.label}
            </span>
            <svg
              viewBox="0 0 100 8"
              preserveAspectRatio="none"
              className="h-2 w-full"
              aria-hidden="true"
            >
              <rect x="0" y="0" width="100" height="8" rx="2" className="fill-muted" />
              <rect
                x="0"
                y="0"
                width={Math.max(r.value ? 2 : 0, (r.value / max) * 100)}
                height="8"
                rx="2"
                className="fill-primary"
              />
            </svg>
            <span className="text-right font-semibold tabular-nums">{r.value}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
