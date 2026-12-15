import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import type { AiConfig } from "@/server/ai/config";

export const Route = createFileRoute("/_app/settings_/ai")({ component: AiSettingsPage });

interface AiSettingsResponse {
  config: AiConfig;
  tasks: string[];
  defaults: Record<"openai" | "anthropic", Record<string, string>>;
  provider: { label: string; mock: boolean; keySet: boolean };
  usage: {
    spentUsd: number;
    budgetUsd: number;
    percent: number | null;
    byTask: {
      task: string;
      calls: number;
      costUsd: number;
      cacheHits: number;
      avgLatencyMs: number;
    }[];
  };
}
interface TestResponse {
  output: { summary: string; highlights: string[] };
  meta: { providerLabel: string; model: string; costUsd: number; latencyMs: number; mock: boolean };
}

const TASK_LABELS: Record<string, string> = {
  parse_resume: "Read a resume",
  score_match: "Score a match",
  summarise: "Summarise",
  write_message: "Write a message",
  jd_write: "Write a job description",
  chat: "Chat",
  embed: "Find similar (embeddings)",
  transcribe: "Transcribe audio",
};

function AiSettingsPage() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const allowed = !!session?.user && can(session.user.roles, "settings.manage");
  const q = useQuery({
    queryKey: ["ai-settings"],
    queryFn: () => api<AiSettingsResponse>("/ai/settings"),
    enabled: allowed,
  });
  const [draft, setDraft] = useState<AiConfig | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.config);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (c: AiConfig) => api("/ai/settings", { method: "PUT", body: c }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ai-settings"] }),
  });
  const test = useMutation({
    mutationFn: () => api<TestResponse>("/ai/test", { method: "POST", body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ai-settings"] }),
  });

  const d = q.data;
  return (
    <>
      <PageHeader
        title="AI settings"
        description="Which AI Magnet uses for each job, how much it may spend a month, and what it has used so far."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Settings", to: "/settings" },
          { label: "AI" },
        ]}
      />
      {!allowed ? (
        <p className="text-sm text-muted-foreground">Only a Magnet admin can see this page.</p>
      ) : !d || !draft ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="surface-card p-5 lg:col-span-2">
            <h2 className="text-lg">Provider</h2>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
              <Badge variant={d.provider.mock ? "warning" : "success"}>{d.provider.label}</Badge>
              {d.provider.mock && (
                <span className="text-muted-foreground">
                  No key is set on the server, so Magnet uses made-up answers. Ask your tech team to
                  set OPENAI_API_KEY.
                </span>
              )}
            </div>
            <label className="mt-4 block text-sm font-semibold" htmlFor="provider">
              Preferred provider
            </label>
            <select
              id="provider"
              className="mt-1 h-10 rounded-lg border border-input bg-card px-3 text-sm"
              value={draft.provider}
              onChange={(e) => {
                const provider = e.target.value as "openai" | "anthropic";
                setDraft({
                  ...draft,
                  provider,
                  models: { ...d.defaults[provider] } as AiConfig["models"],
                });
              }}
            >
              <option value="openai">OpenAI (default)</option>
              <option value="anthropic">Anthropic</option>
            </select>
          </section>

          <section className="surface-card p-5">
            <h2 className="text-lg">Model for each job</h2>
            <div className="mt-3 space-y-2">
              {d.tasks.map((t) => (
                <div key={t} className="grid grid-cols-[1fr_1fr] items-center gap-3 text-sm">
                  <label htmlFor={`m-${t}`}>{TASK_LABELS[t] ?? t}</label>
                  <Input
                    id={`m-${t}`}
                    value={draft.models[t as keyof typeof draft.models] ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        models: { ...draft.models, [t]: e.target.value } as AiConfig["models"],
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          <div className="space-y-5">
            <section className="surface-card p-5">
              <h2 className="text-lg">Monthly budget</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Magnet warns at 80% and 100%, then stops AI calls until you raise the budget. 0
                means no limit.
              </p>
              <div className="mt-3 flex items-center gap-2">
                <span className="text-sm">US dollars</span>
                <Input
                  type="number"
                  min={0}
                  className="w-32"
                  value={draft.budgetUsdMonth}
                  onChange={(e) => setDraft({ ...draft, budgetUsdMonth: Number(e.target.value) })}
                />
              </div>
              <p className="mt-3 text-sm">
                Used this month: <strong>${d.usage.spentUsd.toFixed(2)}</strong>
                {d.usage.percent !== null && (
                  <>
                    {" "}
                    ({d.usage.percent}% of ${d.usage.budgetUsd})
                  </>
                )}
              </p>
              <div className="mt-4 flex items-center gap-3">
                <Button disabled={save.isPending} onClick={() => save.mutate(draft)}>
                  Save settings
                </Button>
                {save.isSuccess && <span className="text-sm text-success-text">Saved</span>}
                {save.isError && (
                  <span className="text-sm text-pole-text">{(save.error as Error).message}</span>
                )}
              </div>
            </section>

            <section className="surface-card p-5">
              <h2 className="text-lg">Try it</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Sends one short sample to the AI to check the setup.{" "}
                {d.provider.mock
                  ? "It uses the mock, so no key is needed."
                  : "It costs a fraction of a cent."}
              </p>
              <Button
                className="mt-3"
                variant="outline"
                disabled={test.isPending}
                onClick={() => test.mutate()}
              >
                Run a test call
              </Button>
              {test.data && (
                <div className="mt-3 rounded-lg bg-muted p-3 text-sm">
                  <p>{test.data.output.summary}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {test.data.meta.providerLabel}, model {test.data.meta.model},{" "}
                    {test.data.meta.latencyMs} ms, ${test.data.meta.costUsd.toFixed(5)}
                  </p>
                </div>
              )}
              {test.isError && (
                <p className="mt-3 text-sm text-pole-text">{(test.error as Error).message}</p>
              )}
            </section>
          </div>

          <section className="surface-card p-5 lg:col-span-2">
            <h2 className="text-lg">Usage this month</h2>
            {d.usage.byTask.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">No AI calls yet this month.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1.5">Job</th>
                      <th>Calls</th>
                      <th>Cache hits</th>
                      <th>Average time</th>
                      <th>Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {d.usage.byTask.map((r) => (
                      <tr key={r.task}>
                        <td className="py-1.5">{TASK_LABELS[r.task] ?? r.task}</td>
                        <td>{r.calls}</td>
                        <td>{r.cacheHits}</td>
                        <td>{r.avgLatencyMs} ms</td>
                        <td>${r.costUsd.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
