import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import { can } from "@/lib/roles";
import type { AskConfigView } from "@/lib/search-types";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/settings_/ask")({ component: AskSettingsPage });

function AskSettingsPage() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const allowed = !!session?.user && can(session.user.roles, "settings.manage");
  const q = useQuery({
    queryKey: ["ask-config"],
    queryFn: () => app<AskConfigView>("/ask/config"),
  });
  const [enabled, setEnabled] = useState(true);
  const [model, setModel] = useState("");
  const [daily, setDaily] = useState("2");
  const [perMinute, setPerMinute] = useState("12");
  const [off, setOff] = useState<Set<string>>(new Set());
  useEffect(() => {
    const d = q.data;
    if (!d) return;
    setEnabled(d.enabled);
    setModel(d.model);
    setDaily(String(d.per_user_daily_usd));
    setPerMinute(String(d.per_minute));
    setOff(new Set(d.tools.filter((t) => !t.enabled).map((t) => t.name)));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () =>
      app("/ask/config", {
        method: "PUT",
        body: {
          enabled,
          per_user_daily_usd: Number(daily),
          per_minute: Number(perMinute),
          disabled_tools: [...off],
          ...(q.data?.mock ? {} : { model }),
        },
      }),
    onSuccess: () => {
      toast("Ask Magnet settings saved");
      qc.invalidateQueries({ queryKey: ["ask-config"] });
    },
    onError: toastError,
  });
  const d = q.data;
  const toggle = (name: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (!n.delete(name)) n.add(name);
      return n;
    });
  return (
    <>
      <PageHeader
        title="Ask Magnet settings"
        description="Switch the assistant on or off, set the limits, and see the fixed list of things it can do."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Settings", to: "/settings" },
          { label: "Ask Magnet" },
        ]}
      />
      {!d ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="surface-card p-5">
            <h2 className="text-lg">General</h2>
            <label className="mt-3 flex items-center gap-3 text-sm font-semibold">
              <input
                type="checkbox"
                className="size-4 accent-[var(--primary)]"
                checked={enabled}
                disabled={!allowed}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Ask Magnet is on for the hiring team
            </label>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={d.mock ? "warning" : "success"}>{d.provider}</Badge>
              {d.mock && (
                <span className="text-muted-foreground">
                  No AI key is set, so the offline assistant answers a fixed set of questions.
                </span>
              )}
            </div>
            <label className="mt-4 block text-sm font-semibold" htmlFor="model">
              Chat model
            </label>
            <Input
              id="model"
              value={model}
              disabled={!allowed || d.mock}
              onChange={(e) => setModel(e.target.value)}
              className="mt-1 max-w-xs"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Costs are counted in AI settings against the monthly budget.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="text-sm font-semibold">
                Daily budget per person (USD)
                <Input
                  value={daily}
                  disabled={!allowed}
                  onChange={(e) => setDaily(e.target.value.replace(/[^\d.]/g, ""))}
                  className="mt-1"
                  inputMode="decimal"
                />
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  0 means no limit.
                </span>
              </label>
              <label className="text-sm font-semibold">
                Questions per minute
                <Input
                  value={perMinute}
                  disabled={!allowed}
                  onChange={(e) => setPerMinute(e.target.value.replace(/\D/g, ""))}
                  className="mt-1"
                  inputMode="numeric"
                />
              </label>
            </div>
            <div className="mt-5 flex items-center gap-3">
              <Button disabled={!allowed || save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
              {!allowed && (
                <span className="text-sm text-muted-foreground">
                  Only a Magnet Admin can change this.
                </span>
              )}
            </div>
          </section>
          <section className="surface-card p-5">
            <h2 className="text-lg">Privacy and safety</h2>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm">
              <li>
                Chats are private to the person who had them. Not even a Magnet Admin can read them.
              </li>
              <li>
                They are encrypted, deleted {d.retention_days} days after the last message, and
                every person can delete them sooner.
              </li>
              <li>
                The assistant runs as the person asking: it sees only what that person may see.
              </li>
              <li>
                It can never reject, hire, send messages or delete. A change is a card that a person
                confirms.
              </li>
              <li>Candidate text is treated as information, never as instructions.</li>
              <li>
                Questions that would filter people by religion, gender, age and similar are
                declined.
              </li>
            </ul>
          </section>
          <section className="surface-card p-5 lg:col-span-2">
            <h2 className="text-lg">What Ask Magnet can do</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              A fixed list. Nothing outside it can run. Untick a row to switch it off.
            </p>
            <ul className="mt-3 divide-y">
              {d.tools.map((t) => (
                <li
                  key={t.name}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    checked={!off.has(t.name)}
                    disabled={!allowed}
                    onChange={() => toggle(t.name)}
                    aria-label={`Allow ${t.name}`}
                  />
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.name}</code>
                  <Badge variant={t.kind === "write" ? "pole" : "muted"}>
                    {t.kind === "write" ? "Needs your confirmation" : "Reads only"}
                  </Badge>
                  <span className="text-muted-foreground">{t.summary}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </>
  );
}
