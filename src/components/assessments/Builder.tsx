/* eslint-disable @typescript-eslint/no-explicit-any */
/** Test builder: settings, sections of fixed questions and random draws, timers, pass mark, stage rule and the owner's move-forward switch. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app, appPage, qs } from "@/lib/app-api";
import { QUESTION_TYPES, TYPE_LABELS } from "@/lib/assessments";

const Check = ({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange(v: boolean): void;
  hint?: string;
}) => (
  <label className="flex items-start gap-2 text-sm">
    <input
      type="checkbox"
      className="mt-0.5 size-4"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
    <span>
      <span className="font-semibold">{label}</span>
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </span>
  </label>
);

export function Builder({ id, canAdmin }: { id: string; canAdmin: boolean }) {
  const qc = useQueryClient();
  const a = useQuery({
    queryKey: ["assessments", id],
    queryFn: () => app<any>(`/assessments/${id}`),
  });
  const jobs = useQuery({ queryKey: ["jobs", "pick"], queryFn: () => appPage<any>("/jobs") });
  const job = useQuery({
    queryKey: ["jobs", a.data?.job_id],
    queryFn: () => app<any>(`/jobs/${a.data.job_id}`),
    enabled: !!a.data?.job_id,
  });
  const [f, setF] = useState<any>(null);
  useEffect(() => {
    if (a.data) setF(structuredClone(a.data));
  }, [a.data]);
  const [picker, setPicker] = useState<number | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const fixedIds: string[] = (f?.sections ?? []).flatMap((s: any) =>
    s.items.filter((i: any) => i.kind === "fixed").map((i: any) => i.question_id),
  );
  useEffect(() => {
    for (const qid of fixedIds)
      if (!titles[qid])
        app<any>(`/assessments/questions/${qid}`)
          .then((q) => setTitles((t) => ({ ...t, [qid]: q.title })))
          .catch(() => setTitles((t) => ({ ...t, [qid]: "A question you cannot see" })));
  }, [fixedIds.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () =>
      app(`/assessments/${id}`, {
        method: "PATCH",
        body: {
          name: f.name,
          description: f.description ?? "",
          job_id: f.job_id || null,
          mode: f.mode,
          sections: f.sections,
          time_limit_min: f.mode === "timed" ? f.time_limit_min || null : null,
          negative_marking: Number(f.negative_marking),
          pass_percent:
            f.pass_percent === "" || f.pass_percent == null ? null : Number(f.pass_percent),
          extra_time_pct: Number(f.extra_time_pct),
          shuffle_questions: f.shuffle_questions,
          shuffle_options: f.shuffle_options,
          integrity_enabled: f.integrity_enabled,
          webcam_enabled: f.integrity_enabled && f.webcam_enabled,
          match_weight: Number(f.match_weight),
          take_home_days: Number(f.take_home_days),
        },
      }),
    onSuccess: () => {
      toast("Test saved");
      void qc.invalidateQueries({ queryKey: ["assessments"] });
    },
    onError: toastError,
  });
  if (!f) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const set = (patch: any) => setF({ ...f, ...patch });
  const setSection = (i: number, patch: any) =>
    set({ sections: f.sections.map((s: any, j: number) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, d: number) => {
    const next = [...f.sections];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set({ sections: next });
  };
  const addSection = () =>
    set({
      sections: [
        ...f.sections,
        {
          id: `s${Date.now().toString(36).slice(-5)}`,
          title: `Section ${f.sections.length + 1}`,
          time_limit_min: null,
          items: [],
        },
      ],
    });
  const stages: any[] = job.data?.stages ?? [];
  return (
    <div className="space-y-6">
      {a.data?.problems?.length > 0 && (
        <div role="status" className="rounded-lg border border-warning bg-warning/15 p-3 text-sm">
          <p className="font-semibold">Before this test can be published</p>
          <ul className="list-disc pl-5">
            {a.data.problems.map((p: string) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <section className="surface-card space-y-4 p-5" aria-label="Settings">
        <h2 className="text-base">Settings</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <Input value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Job">
            <Select value={f.job_id ?? ""} onChange={(e) => set({ job_id: e.target.value })}>
              <option value="">Not tied to a job</option>
              {(jobs.data?.data ?? []).map((j: any) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Description (candidates see this)" className="sm:col-span-2">
            <textarea
              className="min-h-16 w-full rounded-lg border border-input bg-card p-2 text-sm"
              value={f.description ?? ""}
              onChange={(e) => set({ description: e.target.value })}
            />
          </Field>
          <Field label="Kind">
            <Select value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
              <option value="timed">Timed test (taken in one sitting)</option>
              <option value="take_home">Take-home (deadline in days)</option>
            </Select>
          </Field>
          {f.mode === "timed" ? (
            <Field
              label="Time for the whole test (minutes)"
              hint="Or give each section its own timer below."
            >
              <Input
                type="number"
                min={1}
                max={600}
                value={f.time_limit_min ?? ""}
                onChange={(e) =>
                  set({ time_limit_min: e.target.value ? Number(e.target.value) : null })
                }
              />
            </Field>
          ) : (
            <Field label="Days to finish">
              <Input
                type="number"
                min={1}
                max={30}
                value={f.take_home_days}
                onChange={(e) => set({ take_home_days: Number(e.target.value) })}
              />
            </Field>
          )}
          <Field
            label="Pass mark (percent)"
            hint="Shown to you as pass or not yet. It never rejects anyone."
          >
            <Input
              type="number"
              min={0}
              max={100}
              value={f.pass_percent ?? ""}
              onChange={(e) => set({ pass_percent: e.target.value })}
            />
          </Field>
          <Field
            label="Wrong answer takes off"
            hint="0 = off. 0.25 = a quarter of the question's points."
          >
            <Input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={f.negative_marking}
              onChange={(e) => set({ negative_marking: e.target.value })}
            />
          </Field>
          <Field
            label="Extra time setting for accessibility (percent)"
            hint="Used as the suggested value when you invite someone."
          >
            <Input
              type="number"
              min={0}
              max={300}
              value={f.extra_time_pct}
              onChange={(e) => set({ extra_time_pct: e.target.value })}
            />
          </Field>
          <Field
            label="Weight in the Match score (0 = not used)"
            hint="Adds this test as one more criterion next to the rubric."
          >
            <Input
              type="number"
              min={0}
              max={10}
              value={f.match_weight}
              onChange={(e) => set({ match_weight: e.target.value })}
            />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Check
            label="Shuffle questions for each candidate"
            checked={f.shuffle_questions}
            onChange={(v) => set({ shuffle_questions: v })}
          />
          <Check
            label="Shuffle answer options"
            checked={f.shuffle_options}
            onChange={(v) => set({ shuffle_options: v })}
          />
          <Check
            label="Show integrity signals"
            hint="Tab switches, pasted text, timing and similarity are shown next to the result as signals. The candidate sees a notice and agrees first. Nobody is failed by a signal."
            checked={f.integrity_enabled}
            onChange={(v) => set({ integrity_enabled: v })}
          />
          <Check
            label="Ask for optional camera pictures"
            hint="One small picture a minute, only if the candidate agrees, deleted after 30 days."
            checked={f.integrity_enabled && f.webcam_enabled}
            onChange={(v) => set({ webcam_enabled: v })}
          />
        </div>
      </section>

      <section className="space-y-3" aria-label="Sections">
        <div className="flex items-center justify-between">
          <h2 className="text-base">Sections and questions</h2>
          <Button size="sm" variant="outline" onClick={addSection}>
            <Plus /> Add section
          </Button>
        </div>
        {f.sections.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Add a section, then add questions from the bank or a random draw.
          </p>
        )}
        {f.sections.map((s: any, i: number) => (
          <div key={s.id} className="surface-card space-y-3 p-4">
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Section title" className="min-w-48 flex-1">
                <Input value={s.title} onChange={(e) => setSection(i, { title: e.target.value })} />
              </Field>
              <Field label="Timer (minutes)" className="w-32">
                <Input
                  type="number"
                  min={1}
                  placeholder="none"
                  value={s.time_limit_min ?? ""}
                  onChange={(e) =>
                    setSection(i, {
                      time_limit_min: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </Field>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Move down"
                disabled={i === f.sections.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove section"
                onClick={() => set({ sections: f.sections.filter((_: any, j: number) => j !== i) })}
              >
                <Trash2 />
              </Button>
            </div>
            <ul className="space-y-2">
              {s.items.map((it: any, n: number) => (
                <li
                  key={n}
                  className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm"
                >
                  {it.kind === "fixed" ? (
                    <span className="min-w-40 flex-1 font-semibold">
                      {titles[it.question_id] ?? "Loading..."}
                    </span>
                  ) : (
                    <DrawRow
                      it={it}
                      onChange={(next) =>
                        setSection(i, {
                          items: s.items.map((x: any, j: number) => (j === n ? next : x)),
                        })
                      }
                    />
                  )}
                  <label className="flex items-center gap-1">
                    Points
                    <Input
                      className="h-8 w-16"
                      type="number"
                      min={0}
                      max={100}
                      value={it.points}
                      onChange={(e) =>
                        setSection(i, {
                          items: s.items.map((x: any, j: number) =>
                            j === n ? { ...x, points: Number(e.target.value) } : x,
                          ),
                        })
                      }
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove"
                    onClick={() =>
                      setSection(i, { items: s.items.filter((_: any, j: number) => j !== n) })
                    }
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setPicker(i)}>
                <Plus /> Question from the bank
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setSection(i, {
                    items: [
                      ...s.items,
                      { kind: "draw", count: 3, tags: [], difficulty: [], types: [], points: 1 },
                    ],
                  })
                }
              >
                <Plus /> Random draw
              </Button>
            </div>
          </div>
        ))}
      </section>

      <div className="flex justify-end">
        <Button onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending ? "Saving..." : "Save test"}
        </Button>
      </div>

      <StageRule id={id} a={a.data} stages={stages} canAdmin={canAdmin} />
      {picker != null && (
        <Picker
          onClose={() => setPicker(null)}
          onPick={(q) => {
            setTitles((t) => ({ ...t, [q.id]: q.title }));
            setSection(picker, {
              items: [...f.sections[picker].items, { kind: "fixed", question_id: q.id, points: 1 }],
            });
            setPicker(null);
          }}
        />
      )}
    </div>
  );
}

function DrawRow({ it, onChange }: { it: any; onChange(v: any): void }) {
  return (
    <div className="flex min-w-60 flex-1 flex-wrap items-center gap-2">
      <span className="font-semibold">Random</span>
      <Input
        aria-label="How many"
        className="h-8 w-16"
        type="number"
        min={1}
        max={100}
        value={it.count}
        onChange={(e) => onChange({ ...it, count: Number(e.target.value) })}
      />
      <Input
        aria-label="Tags"
        className="h-8 w-36"
        placeholder="tags: sql, logic"
        value={(it.tags ?? []).join(", ")}
        onChange={(e) =>
          onChange({
            ...it,
            tags: e.target.value
              .split(",")
              .map((x: string) => x.trim().toLowerCase())
              .filter(Boolean),
          })
        }
      />
      <Select
        aria-label="Difficulty"
        className="h-8 w-32 py-0"
        value={it.difficulty?.[0] ?? ""}
        onChange={(e) => onChange({ ...it, difficulty: e.target.value ? [e.target.value] : [] })}
      >
        <option value="">Any level</option>
        <option value="easy">Easy</option>
        <option value="medium">Medium</option>
        <option value="hard">Hard</option>
      </Select>
      <Select
        aria-label="Type"
        className="h-8 w-44 py-0"
        value={it.types?.[0] ?? ""}
        onChange={(e) => onChange({ ...it, types: e.target.value ? [e.target.value] : [] })}
      >
        <option value="">Any type</option>
        {QUESTION_TYPES.map((t) => (
          <option key={t} value={t}>
            {TYPE_LABELS[t]}
          </option>
        ))}
      </Select>
    </div>
  );
}

function Picker({ onClose, onPick }: { onClose(): void; onPick(q: any): void }) {
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const list = useQuery({
    queryKey: ["assessments", "pick", q, tag],
    queryFn: () => app<any>(`/assessments/questions${qs({ q, tag, limit: 50 })}`),
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogTitle>Pick a question</DialogTitle>
        <DialogDescription>Only approved questions can go in a test.</DialogDescription>
        <div className="mt-3 flex gap-2">
          <Input
            aria-label="Search"
            placeholder="Search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Input
            aria-label="Tag"
            className="w-32"
            placeholder="Tag"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
          />
        </div>
        <ul className="mt-3 divide-y divide-border">
          {(list.data?.data ?? []).map((r: any) => (
            <li key={r.id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{r.title}</p>
                <p className="text-xs text-muted-foreground">
                  {TYPE_LABELS[r.type as keyof typeof TYPE_LABELS]} · {r.difficulty}
                  {(r.tags ?? []).length ? ` · ${(r.tags as string[]).join(", ")}` : ""}
                </p>
              </div>
              <Button size="sm" onClick={() => onPick(r)}>
                Add
              </Button>
            </li>
          ))}
        </ul>
        {list.data && list.data.data.length === 0 && (
          <p className="mt-3 text-sm text-muted-foreground">No questions match.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function StageRule({
  id,
  a,
  stages,
  canAdmin,
}: {
  id: string;
  a: any;
  stages: any[];
  canAdmin: boolean;
}) {
  const qc = useQueryClient();
  const rule = a?.stage_rule ?? {};
  const aa = a?.auto_advance ?? {};
  const [r, setR] = useState<any>({
    stage_id: "",
    invite_on_enter: true,
    require_before_leaving: false,
    channel: "email",
  });
  const [adv, setAdv] = useState<any>({ enabled: false, min_percent: 70, to_stage_id: "" });
  useEffect(() => {
    setR({
      stage_id: rule.stage_id ?? "",
      invite_on_enter: rule.invite_on_enter ?? true,
      require_before_leaving: rule.require_before_leaving ?? false,
      channel: rule.channel ?? "email",
    });
    setAdv({
      enabled: !!aa.enabled,
      min_percent: aa.min_percent ?? 70,
      to_stage_id: aa.to_stage_id ?? "",
    });
  }, [a?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveRule = useMutation({
    mutationFn: () =>
      app(`/assessments/${id}/stage-rule`, {
        method: "PUT",
        body: { ...r, stage_id: r.stage_id || null },
      }),
    onSuccess: () => (
      toast("Stage rule saved"),
      qc.invalidateQueries({ queryKey: ["assessments"] })
    ),
    onError: toastError,
  });
  const saveAdv = useMutation({
    mutationFn: () =>
      app(`/assessments/${id}/auto-advance`, {
        method: "PUT",
        body: adv.enabled
          ? { enabled: true, min_percent: Number(adv.min_percent), to_stage_id: adv.to_stage_id }
          : { enabled: false },
      }),
    onSuccess: () => (toast("Saved"), qc.invalidateQueries({ queryKey: ["assessments"] })),
    onError: toastError,
  });
  if (!a?.job_id)
    return (
      <section className="surface-card p-5 text-sm text-muted-foreground">
        Connect the test to a job (Settings above) to attach it to a stage of that job.
      </section>
    );
  return (
    <section className="surface-card space-y-4 p-5" aria-label="Stage rule">
      <h2 className="text-base">Attach to a stage</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Stage">
          <Select value={r.stage_id} onChange={(e) => setR({ ...r, stage_id: e.target.value })}>
            <option value="">Not attached</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Send the invite by">
          <Select value={r.channel} onChange={(e) => setR({ ...r, channel: e.target.value })}>
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="link">Link only (you share it)</option>
          </Select>
        </Field>
        <Check
          label="Invite automatically when someone enters the stage"
          checked={r.invite_on_enter}
          onChange={(v) => setR({ ...r, invite_on_enter: v })}
        />
        <Check
          label="Finish the test before moving on"
          hint="A Magnet Admin can override with a reason. Nobody is rejected by it."
          checked={r.require_before_leaving}
          onChange={(v) => setR({ ...r, require_before_leaving: v })}
        />
      </div>
      <Button size="sm" onClick={() => saveRule.mutate()} disabled={saveRule.isPending}>
        Save stage rule
      </Button>
      {canAdmin && (
        <div className="space-y-3 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">
            Move forward on score (owner switch, off by default)
          </h3>
          <p className="text-xs text-muted-foreground">
            When on, a candidate who reaches the percent is moved forward to the stage you choose.
            It never rejects anyone, and a person can always move them back.
          </p>
          <Check
            label="Move candidates forward when they reach the score"
            checked={adv.enabled}
            onChange={(v) => setAdv({ ...adv, enabled: v })}
          />
          {adv.enabled && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="At or above (percent)">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={adv.min_percent}
                  onChange={(e) => setAdv({ ...adv, min_percent: e.target.value })}
                />
              </Field>
              <Field label="Move to">
                <Select
                  value={adv.to_stage_id}
                  onChange={(e) => setAdv({ ...adv, to_stage_id: e.target.value })}
                >
                  <option value="">Choose a stage</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => saveAdv.mutate()}
            disabled={saveAdv.isPending}
          >
            Save this switch
          </Button>
        </div>
      )}
    </section>
  );
}
