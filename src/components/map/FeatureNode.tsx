import { Link } from "@tanstack/react-router";
import { ArrowRight, Clock, Lock } from "lucide-react";
import { detailOf, hubById, type Feature } from "@/lib/hubs";
import type { MapFeature } from "@/lib/map-model";
import { cn } from "@/lib/utils";

const firstSentence = (t: string) => t.split(/(?<=\.)\s/)[0] ?? t;

/**
 * One feature on the map: icon and name, and a hover or focus card that says what it does, who it is for, how long it takes and where
 * it lives. A plain link, so Ctrl or Cmd click opens it in a new tab. Greyed (not a link) when the person cannot open it.
 */
export function FeatureNode({
  item,
  colour,
  align = "left",
}: {
  item: MapFeature;
  colour: string;
  align?: "left" | "right";
}) {
  const f: Feature = item.feature;
  const d = detailOf(f.id);
  const hub = hubById(f.hub);
  const Icon = f.icon;
  const body = (
    <>
      <span
        className="grid size-8 shrink-0 place-items-center rounded-lg"
        style={{ background: `color-mix(in oklch, ${colour} 16%, var(--card))`, color: colour }}
      >
        {item.accessible ? (
          <Icon className="size-4" aria-hidden="true" />
        ) : (
          <Lock className="size-4" aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{f.label}</span>
      {f.status === "soon" && (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[0.6rem] font-bold uppercase text-muted-foreground">
          Soon
        </span>
      )}
    </>
  );
  const cls = cn(
    "flex w-full items-center gap-2.5 rounded-xl border bg-card px-2.5 py-1.5 text-left outline-none motion-safe:transition-colors",
    "focus-visible:ring-2 focus-visible:ring-ring",
    item.accessible ? "hover:bg-muted" : "border-dashed opacity-60",
  );
  return (
    <div className="group relative" data-feature={f.id}>
      {item.accessible ? (
        <Link to={f.route} className={cls} style={{ borderLeft: `3px solid ${colour}` }}>
          {body}
        </Link>
      ) : (
        <button type="button" className={cls} style={{ borderLeft: `3px solid ${colour}` }}>
          {body}
        </button>
      )}
      <div
        role="tooltip"
        className={cn(
          "invisible absolute top-full z-30 w-72 pt-1.5 opacity-0 motion-safe:transition-opacity",
          "group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100",
          align === "right" ? "right-0" : "left-0",
        )}
      >
        <div className="rounded-xl border bg-popover p-3 text-xs shadow-xl">
          <div className="text-sm font-bold">{f.verb}</div>
          <p className="mt-1 text-muted-foreground">{f.description}</p>
          <dl className="mt-2 space-y-1">
            <div>
              <dt className="inline font-semibold">For: </dt>
              <dd className="inline text-muted-foreground">
                {d ? firstSentence(d.who) : item.whoCan.join(", ")}
              </dd>
            </div>
            {!item.accessible && (
              <div className="text-pole-text">
                <dt className="inline font-semibold">Who can open it: </dt>
                <dd className="inline">{item.whoCan.join(", ") || "nobody yet"}</dd>
              </div>
            )}
            {f.minutes && (
              <div className="flex items-center gap-1 text-muted-foreground">
                <Clock className="size-3" aria-hidden="true" /> About {f.minutes} min
              </div>
            )}
            <div>
              <dt className="inline font-semibold">Where: </dt>
              <dd className="inline text-muted-foreground">
                {hub?.label} / {f.section}
                {f.where ? `. ${f.where}` : ""}
              </dd>
            </div>
          </dl>
          <Link
            to="/feature/$id"
            params={{ id: f.id }}
            className="mt-2 inline-flex items-center gap-1 font-bold text-primary-text hover:underline"
          >
            Details <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  );
}
