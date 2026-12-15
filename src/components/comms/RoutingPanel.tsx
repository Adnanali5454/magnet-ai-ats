/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { CHANNEL_LABEL } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

const CHANNELS = ["whatsapp", "sms", "email"] as const;

/** Message routing in the Control Center: failover order per channel, quiet hours, rate caps and the webhook addresses to give each provider. */
export function RoutingPanel() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const isAdmin = can(roles, "comms.admin");
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["comms", "settings"],
    queryFn: () => app<any>("/comms/settings"),
    enabled: can(roles, "comms.view"),
  });
  const hooks = useQuery({
    queryKey: ["comms", "hooks"],
    queryFn: () => app<any>("/comms/webhook-addresses"),
    enabled: isAdmin,
  });
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    if (q.data)
      setD({
        failover: q.data.failover,
        quiet: q.data.quiet_hours,
        caps: q.data.rate_caps,
        prices: q.data.prices,
      });
  }, [q.data]);
  const save = useMutation({
    mutationFn: () =>
      app("/comms/settings", {
        method: "PUT",
        body: { failover: d.failover, quiet_hours: d.quiet, rate_caps: d.caps, prices: d.prices },
      }),
    onSuccess: () => {
      toast("Routing saved");
      void qc.invalidateQueries({ queryKey: ["comms", "settings"] });
    },
    onError: toastError,
  });
  if (!can(roles, "comms.view")) return null;
  if (q.isPending || !d) return <Skeleton className="mb-8 h-32" />;
  if (q.isError) return null;
  const providers: any[] = q.data.providers;
  const move = (ch: string, i: number, by: number) => {
    const a = [...d.failover[ch]];
    [a[i], a[i + by]] = [a[i + by], a[i]];
    setD({ ...d, failover: { ...d.failover, [ch]: a } });
  };
  return (
    <section
      aria-labelledby="routing"
      className="mb-8 surface-card p-4"
      data-testid="routing-panel"
    >
      <h2 id="routing" className="text-base font-semibold">
        Message routing
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">
        If the first provider refuses a message, the next one is tried. A provider that is switched
        off is skipped. Switch providers on or off on their own page below.
      </p>
      <div className="grid gap-4 lg:grid-cols-3">
        {CHANNELS.map((ch) => (
          <div key={ch}>
            <h3 className="mb-1 text-sm font-semibold">{CHANNEL_LABEL[ch]}</h3>
            <ol className="space-y-1">
              {d.failover[ch].map((id: string, i: number) => {
                const p = providers.find((x) => x.id === id);
                return (
                  <li
                    key={id}
                    className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
                  >
                    <span className="w-4 text-xs text-muted-foreground">{i + 1}</span>
                    <Link
                      to="/integrations/$type"
                      params={{ type: id }}
                      className="min-w-0 flex-1 truncate font-semibold hover:underline"
                    >
                      {p?.name ?? id}
                    </Link>
                    <Badge variant={p?.enabled ? "success" : "muted"}>
                      {p?.enabled ? "on" : "off"}
                    </Badge>
                    {isAdmin && (
                      <>
                        <button
                          aria-label={`Move ${p?.name ?? id} up`}
                          disabled={i === 0}
                          onClick={() => move(ch, i, -1)}
                          className="disabled:opacity-30"
                        >
                          <ArrowUp className="size-4" />
                        </button>
                        <button
                          aria-label={`Move ${p?.name ?? id} down`}
                          disabled={i === d.failover[ch].length - 1}
                          onClick={() => move(ch, i, 1)}
                          className="disabled:opacity-30"
                        >
                          <ArrowDown className="size-4" />
                        </button>
                        <button
                          aria-label={`Remove ${p?.name ?? id}`}
                          onClick={() =>
                            setD({
                              ...d,
                              failover: {
                                ...d.failover,
                                [ch]: d.failover[ch].filter((x: string) => x !== id),
                              },
                            })
                          }
                        >
                          <X className="size-4" />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ol>
            {isAdmin && (
              <Select
                aria-label={`Add a provider for ${CHANNEL_LABEL[ch]}`}
                className="mt-1 h-8 text-xs"
                value=""
                onChange={(e) =>
                  e.target.value &&
                  setD({
                    ...d,
                    failover: { ...d.failover, [ch]: [...d.failover[ch], e.target.value] },
                  })
                }
              >
                <option value="">Add a provider</option>
                {providers
                  .filter((p) => p.channels.includes(ch) && !d.failover[ch].includes(p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            )}
          </div>
        ))}
      </div>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <fieldset disabled={!isAdmin} className="text-sm">
          <legend className="mb-1 font-semibold">Quiet hours</legend>
          <label className="mb-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!d.quiet.enabled}
              onChange={(e) => setD({ ...d, quiet: { ...d.quiet, enabled: e.target.checked } })}
            />{" "}
            Hold outreach during quiet hours
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label>
              <span className="text-xs">From</span>
              <input
                type="time"
                className={fieldCls}
                value={d.quiet.start}
                onChange={(e) => setD({ ...d, quiet: { ...d.quiet, start: e.target.value } })}
              />
            </label>
            <label>
              <span className="text-xs">Until</span>
              <input
                type="time"
                className={fieldCls}
                value={d.quiet.end}
                onChange={(e) => setD({ ...d, quiet: { ...d.quiet, end: e.target.value } })}
              />
            </label>
            <label>
              <span className="text-xs">Time zone</span>
              <input
                className={fieldCls}
                value={d.quiet.timezone}
                onChange={(e) => setD({ ...d, quiet: { ...d.quiet, timezone: e.target.value } })}
              />
            </label>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Replies to people who just wrote are never held.
          </p>
        </fieldset>
        <fieldset disabled={!isAdmin} className="text-sm">
          <legend className="mb-1 font-semibold">Rate caps per provider</legend>
          <ul className="space-y-1">
            {Object.entries(d.caps)
              .filter(([id]) => providers.some((p) => p.id === id))
              .map(([id, c]: [string, any]) => (
                <li key={id} className="grid grid-cols-[1fr_90px_90px] items-center gap-2">
                  <span className="truncate">{providers.find((p) => p.id === id)?.name}</span>
                  <input
                    aria-label={`${id} per minute`}
                    type="number"
                    min={1}
                    className={`${fieldCls} h-8`}
                    value={c.perMinute}
                    onChange={(e) =>
                      setD({
                        ...d,
                        caps: { ...d.caps, [id]: { ...c, perMinute: Number(e.target.value) } },
                      })
                    }
                  />
                  <input
                    aria-label={`${id} per day`}
                    type="number"
                    min={1}
                    className={`${fieldCls} h-8`}
                    value={c.perDay}
                    onChange={(e) =>
                      setD({
                        ...d,
                        caps: { ...d.caps, [id]: { ...c, perDay: Number(e.target.value) } },
                      })
                    }
                  />
                </li>
              ))}
          </ul>
          <p className="mt-1 text-xs text-muted-foreground">
            Per minute, then per day. Over the cap, messages wait or move to the next provider.
          </p>
        </fieldset>
      </div>
      {isAdmin && (
        <div className="mt-4 flex justify-end">
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            Save routing
          </Button>
        </div>
      )}
      {isAdmin && hooks.data && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-semibold">
            Webhook addresses for delivery status and replies
          </summary>
          <p className="my-2 text-xs text-muted-foreground">
            {hooks.data.note} Keep these private: the address is the key.
          </p>
          <ul className="space-y-1">
            {hooks.data.addresses.map((a: any) => (
              <li key={a.provider} className="flex items-center gap-2">
                <span className="w-40 shrink-0 font-semibold">{a.name}</span>
                <input
                  readOnly
                  aria-label={`${a.name} webhook address`}
                  className={`${fieldCls} h-8 font-mono text-xs`}
                  value={a.url}
                />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Copy ${a.name} address`}
                  onClick={() =>
                    void navigator.clipboard.writeText(a.url).then(() => toast("Copied"))
                  }
                >
                  <Copy />
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
