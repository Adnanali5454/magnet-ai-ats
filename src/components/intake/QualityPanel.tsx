import { useQuery } from "@tanstack/react-query";
import { app } from "@/lib/app-api";
import type { Quality } from "@/lib/intake-types";
import { pct } from "./status";

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <span className="block font-display text-2xl font-extrabold">{value}</span>
      <span className="text-xs font-semibold text-muted-foreground">{label}</span>
      {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}
function Bars({ title, rows }: { title: string; rows: { label: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.label} className="text-sm">
              <div className="flex justify-between gap-2">
                <span className="truncate">{r.label}</span>
                <span className="font-semibold">{r.count}</span>
              </div>
              <div className="h-1.5 rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${(r.count / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function QualityPanel() {
  const q = useQuery({
    queryKey: ["intake", "quality"],
    queryFn: () => app<Quality>("/intake/quality?days=30"),
  });
  const d = q.data;
  if (!d)
    return <section className="surface-card p-6 text-sm text-muted-foreground">Loading...</section>;
  const mock = Object.keys(d.extraction_method).some((k) => k.includes("mock"));
  return (
    <section className="surface-card space-y-5 p-5" aria-label="Parsing quality">
      <div>
        <h2 className="font-display text-lg font-bold">
          Parsing quality, last {d.window_days} days
        </h2>
        <p className="text-sm text-muted-foreground">
          How well Magnet reads the files it receives. Lower numbers mean more people to check by
          hand.
        </p>
        {mock && (
          <p className="mt-2 rounded-lg bg-warning/15 p-2 text-sm">
            These numbers come from the built-in test reader (no AI key set). A real model reads
            messy files better.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Files received" value={String(d.items)} />
        <Tile label="Average confidence" value={pct(d.average_quality)} />
        <Tile label="Need review" value={String(d.needs_review)} />
        <Tile label="Failed" value={String(d.failed)} />
        <Tile label="Duplicates joined" value={String(d.duplicates)} />
        <Tile label="Read with OCR" value={pct(d.ocr_share)} />
        <Tile
          label="Average read time"
          value={d.average_parse_ms == null ? "-" : `${d.average_parse_ms} ms`}
        />
        <Tile label="Manipulation flags" value={String(d.manipulation_flags)} />
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        <Bars title="Fields most often unsure" rows={d.fields_most_often_unsure} />
        <Bars title="Why files failed" rows={d.top_failure_reasons} />
        <Bars
          title="Readers used"
          rows={Object.entries(d.by_parser).map(([label, v]) => ({
            label: `${label}${v.avg_quality != null ? ` (${pct(v.avg_quality)})` : ""}`,
            count: v.n,
          }))}
        />
      </div>
    </section>
  );
}
