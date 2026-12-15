import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Code2,
  Database,
  Keyboard,
  Lightbulb,
  Lock,
  Play,
  Route,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  canSee,
  detailOf,
  featureById,
  hubById,
  journeysOfFeature,
  relatedFor,
  roleNamesWhoCan,
  type Feature,
} from "@/lib/hubs";
import { splitWhere } from "@/lib/go";
import { startJourney } from "@/lib/journey-progress";
import { useSession } from "@/lib/session";

function Block({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Lightbulb;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="surface-card p-4 sm:p-5">
      <h2 className="mb-3 flex items-center gap-2 font-display text-base font-bold">
        <Icon className="size-4 text-primary-text" aria-hidden="true" /> {title}
      </h2>
      {children}
    </section>
  );
}

const Bullets = ({ items }: { items: string[] }) => (
  <ul className="space-y-2 text-sm">
    {items.map((t) => (
      <li key={t} className="flex gap-2.5">
        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        <span>{t}</span>
      </li>
    ))}
  </ul>
);

/**
 * Everything about one feature, generated from the registry (src/lib/hubs.ts + src/lib/hubs-data). Used by the page /feature/$id and
 * by the drawer opened from the journey strip (`compact`).
 */
export function FeatureDetailBody({ feature, compact }: { feature: Feature; compact?: boolean }) {
  const { data: session } = useSession();
  const navigate = useNavigate();
  const d = detailOf(feature.id);
  const hub = hubById(feature.hub);
  const roles = roleNamesWhoCan(feature);
  const open = session ? canSee(feature, session) : true;
  const related = session ? relatedFor(feature, session) : [];
  const journeys = journeysOfFeature(feature.id);
  const isPublic = feature.kind === "public";
  const tryable = !isPublic && !feature.route.includes("$") && feature.status === "live" && open;

  const go = (where: string) => navigate(splitWhere(where));

  return (
    <div className="space-y-4" data-testid="feature-detail">
      <div className="surface-card flex flex-wrap items-start gap-4 p-4 sm:p-5">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-accent text-primary-text">
          <feature.icon className="size-6" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm">{feature.description}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {hub && <Badge variant="muted">{hub.label}</Badge>}
            <Badge variant="muted">{feature.section}</Badge>
            {feature.status === "soon" && (
              <Badge>Coming in {feature.phase ?? "a later phase"}</Badge>
            )}
            {isPublic && <Badge variant="muted">Public page, no sign-in</Badge>}
            {feature.minutes && (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-3.5" aria-hidden="true" /> About {feature.minutes} min
              </span>
            )}
          </div>
          {feature.where && (
            <p className="mt-2 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">Find it:</span> {feature.where}
            </p>
          )}
        </div>
        {tryable && (
          <Link
            to={feature.route}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:brightness-95"
          >
            <Play className="size-4" aria-hidden="true" /> Try it
          </Link>
        )}
        {!open && !isPublic && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Lock className="size-4" aria-hidden="true" /> Your role cannot open this page.
          </p>
        )}
      </div>

      <Block icon={Users} title="Who uses it">
        <p className="text-sm">{d?.who ?? feature.description}</p>
        {!isPublic && (
          <p className="mt-3 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Roles that can open it:</span>{" "}
            {roles.length ? roles.join(", ") : "none yet"}
          </p>
        )}
      </Block>

      <Block icon={Route} title="Step by step">
        <ol className="space-y-3">
          {feature.journey.map((s, i) => (
            <li key={s.title} className="flex gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold">{s.title}</h3>
                  {!s.where.includes("$") && open && feature.status === "live" && !isPublic && (
                    <button
                      type="button"
                      onClick={() => go(s.where)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold hover:bg-muted"
                      aria-label={`Go: ${s.title}`}
                    >
                      Go <ArrowRight className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{s.what}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">Tip:</span> {s.tip}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </Block>

      {d && (
        <div className={compact ? "space-y-4" : "grid gap-4 lg:grid-cols-2"}>
          <Block icon={Lightbulb} title="Tips">
            <Bullets items={d.tips} />
          </Block>
          <Block icon={AlertTriangle} title="Common mistakes">
            <Bullets items={d.mistakes} />
          </Block>
        </div>
      )}

      {d?.shortcuts && d.shortcuts.length > 0 && (
        <Block icon={Keyboard} title="Keyboard shortcuts">
          <ul className="space-y-1.5 text-sm">
            {d.shortcuts.map((k) => (
              <li key={k.keys} className="flex items-center gap-3">
                <kbd className="rounded border bg-muted px-1.5 py-0.5 text-xs">{k.keys}</kbd>
                <span>{k.what}</span>
              </li>
            ))}
          </ul>
        </Block>
      )}

      {d && (
        <div className={compact ? "space-y-4" : "grid gap-4 lg:grid-cols-2"}>
          <Block icon={Database} title="Data it creates">
            <Bullets items={d.creates} />
          </Block>
          <Block icon={Database} title="Data it reads">
            <Bullets items={d.reads} />
          </Block>
        </div>
      )}

      {(feature.tools.rest.length > 0 || feature.tools.mcp.length > 0 || feature.tools.doc) && (
        <Block icon={Code2} title="For developers and assistants">
          <dl className="space-y-2 text-sm">
            {feature.tools.rest.length > 0 && (
              <div>
                <dt className="text-xs font-semibold text-muted-foreground">REST resources</dt>
                <dd className="flex flex-wrap gap-1.5">
                  {feature.tools.rest.map((r) => (
                    <code key={r} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {r}
                    </code>
                  ))}
                </dd>
              </div>
            )}
            {feature.tools.mcp.length > 0 && (
              <div>
                <dt className="text-xs font-semibold text-muted-foreground">MCP tools</dt>
                <dd className="flex flex-wrap gap-1.5">
                  {feature.tools.mcp.map((r) => (
                    <code key={r} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {r}
                    </code>
                  ))}
                </dd>
              </div>
            )}
            {feature.tools.doc && (
              <div>
                <dt className="text-xs font-semibold text-muted-foreground">Read more</dt>
                <dd>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    {feature.tools.doc}
                  </code>
                </dd>
              </div>
            )}
          </dl>
        </Block>
      )}

      {related.length > 0 && (
        <Block icon={ArrowRight} title="Related">
          <ul className="grid gap-2 sm:grid-cols-2">
            {related.map((r) => (
              <li key={r.id}>
                <Link
                  to="/feature/$id"
                  params={{ id: r.id }}
                  className="flex items-start gap-2.5 rounded-xl border p-3 text-sm hover:bg-muted"
                >
                  <r.icon className="mt-0.5 size-4 shrink-0 text-primary-text" aria-hidden="true" />
                  <span>
                    <span className="block font-semibold">{r.verb}</span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {r.description}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Block>
      )}

      {journeys.length > 0 && (
        <Block icon={Route} title="Journeys this is part of">
          <ul className="space-y-2">
            {journeys.map((j) => {
              const at = j.steps.findIndex((s) => s.feature === feature.id) + 1;
              return (
                <li
                  key={j.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm"
                >
                  <j.icon className="size-4 text-primary-text" aria-hidden="true" />
                  <span className="font-semibold">{j.title}</span>
                  <span className="text-xs text-muted-foreground">
                    step {at} of {j.steps.length}
                  </span>
                  {session && (
                    <button
                      type="button"
                      onClick={() => {
                        const to = startJourney(session.user.id, j.id);
                        if (to) go(to);
                      }}
                      className="ml-auto inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground hover:brightness-95"
                    >
                      Start this journey
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Block>
      )}
    </div>
  );
}

export { featureById };
