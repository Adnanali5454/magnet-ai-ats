import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import {
  KNOCKOUT_TYPES,
  keyOf,
  type RubricCriterion,
  type RubricKnockout,
  type RubricRedFlag,
} from "@/lib/screening";
import type { RubricState } from "@/lib/screening-types";
import { when } from "../ats/ui";

interface Draft {
  criteria: RubricCriterion[];
  knockouts: RubricKnockout[];
  redFlags: RubricRedFlag[];
  evidenceRules: string;
}

function paramInput(k: RubricKnockout, set: (p: Record<string, unknown>) => void) {
  const p = k.params;
  switch (k.type) {
    case "location":
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Cities"
            placeholder="Pune, Mumbai"
            value={((p.cities as string[]) ?? []).join(", ")}
            onChange={(e) =>
              set({
                ...p,
                cities: e.target.value
                  .split(",")
                  .map((c) => c.trim())
                  .filter(Boolean),
              })
            }
          />
          <label className="flex items-center gap-1 whitespace-nowrap text-xs">
            <input
              type="checkbox"
              checked={!!p.remote_ok}
              onChange={(e) => set({ ...p, remote_ok: e.target.checked })}
            />{" "}
            remote is fine
          </label>
        </div>
      );
    case "notice_period":
      return (
        <Input
          aria-label="Longest notice period in days"
          type="number"
          min={0}
          max={365}
          value={String(p.max_days ?? 60)}
          onChange={(e) => set({ max_days: Number(e.target.value) })}
        />
      );
    case "min_experience":
      return (
        <Input
          aria-label="Minimum years of experience"
          type="number"
          min={0}
          max={50}
          step={0.5}
          value={String(Number(p.min_months ?? 0) / 12)}
          onChange={(e) => set({ min_months: Math.round(Number(e.target.value) * 12) })}
        />
      );
    case "skill":
      return (
        <Input
          aria-label="Skill"
          placeholder="For example Kubernetes"
          value={String(p.skill ?? "")}
          onChange={(e) => set({ skill: e.target.value })}
        />
      );
    default:
      return (
        <span className="text-xs text-muted-foreground">
          Read from the application form answer about the right to work.
        </span>
      );
  }
}

/** The rubric editor: plain words to a draft, weighted criteria, must-haves, red flags, evidence rules, versions, approval. */
export function RubricPanel({ jobId, canEdit }: { jobId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: ["rubric", jobId],
    queryFn: () => app<RubricState>(`/jobs/${jobId}/rubric`),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [words, setWords] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [check, setCheck] = useState<{ reason?: string; widens_gap?: boolean } | null>(null);

  const s = state.data;
  const base = s?.latest ?? s?.active ?? null;
  useEffect(() => {
    if (!s) return;
    const b = s.latest ?? s.active;
    if (b)
      setDraft({
        criteria: b.criteria,
        knockouts: b.knockouts,
        redFlags: b.red_flags,
        evidenceRules: b.evidence_rules,
      });
    else if (s.default_rubric)
      setDraft({
        criteria: s.default_rubric.criteria,
        knockouts: s.default_rubric.knockouts,
        redFlags: [],
        evidenceRules: "",
      });
    else setDraft({ criteria: [], knockouts: [], redFlags: [], evidenceRules: "" });
  }, [s?.latest?.version, s?.active?.version, s?.default_rubric]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["rubric", jobId] });
    void qc.invalidateQueries({ queryKey: ["shortlist", jobId] });
  };
  const body = () => ({
    criteria: draft!.criteria.map((c) => ({
      key: c.key,
      label: c.label,
      description: c.description,
      weight: c.weight,
      tier: c.tier,
      keywords: c.keywords,
    })),
    knockouts: draft!.knockouts.map((k) => ({
      key: k.key,
      type: k.type,
      label: k.label,
      params: k.params,
    })),
    redFlags: draft!.redFlags.map((f) => ({
      key: f.key,
      label: f.label,
      description: f.description,
    })),
    evidenceRules: draft!.evidenceRules,
    changeNote: note || undefined,
  });
  const save = useMutation({
    mutationFn: async (approve: boolean) => {
      const saved = await app<{ version: number }>(`/jobs/${jobId}/rubric`, {
        method: "PUT",
        body: body(),
      });
      if (!approve) return { saved, approved: null };
      const approved = await app<{
        fairness: { reason?: string; widens_gap?: boolean };
        rescored: { reweighed?: number; stale?: boolean; message?: string };
      }>(`/jobs/${jobId}/rubric/${saved.version}/approve`, { method: "POST", body: {} });
      return { saved, approved };
    },
    onSuccess: ({ saved, approved }) => {
      if (approved) {
        toast(`Rubric version ${saved.version} is active`);
        setCheck(approved.fairness);
        if (approved.rescored?.reweighed)
          toast(`${approved.rescored.reweighed} scores recalculated from the stored evidence`);
        else if (approved.rescored?.stale)
          toast("Criteria changed: earlier scores are out of date. Re-score on the Scoring tab.");
      } else toast(`Draft version ${saved.version} saved. It is not used until you approve it.`);
      setNote("");
      refresh();
    },
    onError: toastError,
  });
  const approveLatest = useMutation({
    mutationFn: () =>
      app<{ fairness: { reason?: string; widens_gap?: boolean } }>(
        `/jobs/${jobId}/rubric/${s!.latest!.version}/approve`,
        { method: "POST", body: {} },
      ),
    onSuccess: (r) => {
      toast("Rubric approved and active");
      setCheck(r.fairness);
      refresh();
    },
    onError: toastError,
  });
  const ai = useMutation({
    mutationFn: () =>
      app<{ open_questions: string[]; mock: boolean }>(`/jobs/${jobId}/rubric/draft`, {
        method: "POST",
        body: { text: words },
      }),
    onSuccess: (r) => {
      setOpen(r.open_questions);
      toast(
        r.mock
          ? "Draft made by the mock AI (no key set). Review it below."
          : "Draft made. Review it below.",
      );
      refresh();
    },
    onError: toastError,
  });

  if (state.isPending || !draft) return <Skeleton className="h-64" />;
  if (state.isError)
    return (
      <p className="surface-card p-5 text-sm" role="alert">
        {(state.error as Error).message}
      </p>
    );
  const total = draft.criteria.reduce((t, c) => t + c.weight, 0) || 1;
  const patchC = (i: number, p: Partial<RubricCriterion>) =>
    setDraft({ ...draft, criteria: draft.criteria.map((c, n) => (n === i ? { ...c, ...p } : c)) });
  const patchK = (i: number, p: Partial<RubricKnockout>) =>
    setDraft({
      ...draft,
      knockouts: draft.knockouts.map((c, n) => (n === i ? { ...c, ...p } : c)),
    });

  return (
    <div className="space-y-5">
      <section className="surface-card space-y-2 p-5" aria-label="Rubric status">
        {s!.active ? (
          <p className="text-sm">
            <Badge variant="success">Active</Badge> Version {s!.active.version}, approved{" "}
            {when(s!.active.approved_at)}. Scoring uses this version.
          </p>
        ) : (
          <p className="text-sm">
            <Badge variant="warning">No approved rubric</Badge> Scoring only starts after a person
            approves a rubric.
          </p>
        )}
        {s!.latest && (
          <div className="rounded-lg bg-warning/15 p-3 text-sm" data-testid="draft-banner">
            <p className="font-semibold">
              Draft version {s!.latest.version}
              {s!.latest.ai_origin ? " (drafted by AI)" : ""} is waiting for approval.
            </p>
            <p className="text-xs text-muted-foreground">
              {s!.latest.change_note ?? "Nothing uses a draft until you approve it."}
            </p>
            {canEdit && (
              <Button
                size="sm"
                className="mt-2"
                onClick={() => approveLatest.mutate()}
                disabled={approveLatest.isPending}
              >
                Approve version {s!.latest.version}
              </Button>
            )}
          </div>
        )}
        {check && (
          <p
            className={`rounded-lg p-3 text-sm ${check.widens_gap ? "bg-warning/15" : "bg-accent/50"}`}
            role="status"
          >
            Fairness check: {check.reason}
          </p>
        )}
      </section>

      {canEdit && (
        <section className="surface-card space-y-3 p-5" aria-label="Describe in your own words">
          <h2 className="flex items-center gap-2 text-base">
            <Sparkles className="size-4 text-primary-text" /> Describe who you are looking for
          </h2>
          <p className="text-sm text-muted-foreground">
            Write it the way you would tell a colleague. Magnet turns it into criteria, must-haves
            and red flags. You review and approve it. Nothing is used until you do.
          </p>
          <textarea
            className={`${fieldCls} h-28 py-2`}
            aria-label="Plain words"
            placeholder="Example: We need someone with 3+ years of TypeScript who has led a small team. Must be in Pune or Bengaluru and able to join within 45 days. Event experience is a bonus."
            value={words}
            onChange={(e) => setWords(e.target.value)}
          />
          <Button onClick={() => ai.mutate()} disabled={ai.isPending || words.trim().length < 5}>
            {ai.isPending ? "Drafting..." : "Draft a rubric"}
          </Button>
          {open.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {open.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="surface-card space-y-3 p-5" aria-label="Criteria">
        <h2 className="text-base">What good looks like</h2>
        <p className="text-sm text-muted-foreground">
          Higher weight means it counts more in the Match number. Use evidence from work, never age,
          gender, religion, caste, marital status, nationality or college prestige.
        </p>
        <ul className="space-y-2">
          {draft.criteria.map((c, i) => (
            <li
              key={c.key + i}
              className="grid gap-2 rounded-lg bg-muted/50 p-2 sm:grid-cols-[1fr_6rem_7rem_2.5rem]"
            >
              <Input
                aria-label={`Criterion ${i + 1}`}
                value={c.label}
                disabled={!canEdit}
                onChange={(e) => patchC(i, { label: e.target.value })}
              />
              <label className="flex items-center gap-1 text-xs">
                <span className="sr-only">Weight of {c.label}</span>
                <Input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={String(c.weight)}
                  disabled={!canEdit}
                  onChange={(e) => patchC(i, { weight: Number(e.target.value) })}
                />
              </label>
              <Select
                aria-label={`Kind of ${c.label}`}
                value={c.tier ?? "core"}
                disabled={!canEdit}
                onChange={(e) => patchC(i, { tier: e.target.value as "core" | "nice" })}
              >
                <option value="core">Core</option>
                <option value="nice">Nice to have</option>
              </Select>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${c.label}`}
                  onClick={() =>
                    setDraft({ ...draft, criteria: draft.criteria.filter((_, n) => n !== i) })
                  }
                >
                  <Trash2 />
                </Button>
              )}
              <p className="text-xs text-muted-foreground sm:col-span-4">
                {Math.round((c.weight / total) * 100)}% of the Match
              </p>
            </li>
          ))}
        </ul>
        {canEdit && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setDraft({
                ...draft,
                criteria: [
                  ...draft.criteria,
                  {
                    key: keyOf(
                      "new criterion",
                      draft.criteria.map((c) => c.key),
                    ),
                    label: "",
                    weight: 5,
                    tier: "core",
                  },
                ],
              })
            }
          >
            <Plus /> Add a criterion
          </Button>
        )}
      </section>

      <section className="surface-card space-y-3 p-5" aria-label="Must-haves">
        <h2 className="text-base">Must-haves</h2>
        <p className="text-sm text-muted-foreground">
          Checked from the profile and form answers. A miss is flagged for a person. Magnet never
          rejects. A missing fact shows as "to verify".
        </p>
        <ul className="space-y-2">
          {draft.knockouts.map((k, i) => (
            <li
              key={k.key + i}
              className="grid gap-2 rounded-lg bg-muted/50 p-2 sm:grid-cols-[10rem_1fr_1fr_2.5rem]"
            >
              <Select
                aria-label="Kind of must-have"
                value={k.type}
                disabled={!canEdit}
                onChange={(e) =>
                  patchK(i, { type: e.target.value as RubricKnockout["type"], params: {} })
                }
              >
                {KNOCKOUT_TYPES.map((t) => (
                  <option key={t.type} value={t.type}>
                    {t.label}
                  </option>
                ))}
              </Select>
              <Input
                aria-label="Label"
                value={k.label}
                disabled={!canEdit}
                onChange={(e) => patchK(i, { label: e.target.value })}
              />
              {canEdit ? paramInput(k, (params) => patchK(i, { params })) : <span />}
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${k.label}`}
                  onClick={() =>
                    setDraft({ ...draft, knockouts: draft.knockouts.filter((_, n) => n !== i) })
                  }
                >
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
        {canEdit && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setDraft({
                ...draft,
                knockouts: [
                  ...draft.knockouts,
                  {
                    key: `ko_${draft.knockouts.length + 1}`,
                    type: "notice_period",
                    label: "Can join soon",
                    params: { max_days: 60 },
                  },
                ],
              })
            }
          >
            <Plus /> Add a must-have
          </Button>
        )}
      </section>

      <section className="surface-card space-y-3 p-5" aria-label="Red flags and evidence rules">
        <h2 className="text-base">Red flags and evidence rules</h2>
        <Field
          label="Red flags to point out (one per line)"
          hint="Shown to you with the quote that triggered them. They do not change the Match."
        >
          <textarea
            className={`${fieldCls} h-20 py-2`}
            disabled={!canEdit}
            value={draft.redFlags.map((f) => f.label).join("\n")}
            onChange={(e) =>
              setDraft({
                ...draft,
                redFlags: e.target.value
                  .split("\n")
                  .filter((l) => l.trim())
                  .map((label, i) => ({ key: draft.redFlags[i]?.key ?? keyOf(label), label })),
              })
            }
          />
        </Field>
        <Field
          label="Evidence rules"
          hint="For example: count a skill only when the resume describes work done with it."
        >
          <textarea
            className={`${fieldCls} h-16 py-2`}
            disabled={!canEdit}
            value={draft.evidenceRules}
            onChange={(e) => setDraft({ ...draft, evidenceRules: e.target.value })}
          />
        </Field>
        {canEdit && (
          <>
            <Field label="What changed (optional)">
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="For example: raised the SQL weight"
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => save.mutate(false)}
                disabled={save.isPending || !draft.criteria.length}
              >
                Save as draft
              </Button>
              <Button
                onClick={() => save.mutate(true)}
                disabled={
                  save.isPending ||
                  !draft.criteria.length ||
                  draft.criteria.some((c) => c.label.trim().length < 2)
                }
              >
                Save and approve
              </Button>
            </div>
            {base?.ai_origin && (
              <p className="text-xs text-muted-foreground">
                This rubric started as an AI draft. Approving it here is your sign-off.
              </p>
            )}
          </>
        )}
      </section>

      <section className="surface-card p-5" aria-label="Versions">
        <h2 className="text-base">Versions</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {s!.versions.map((v) => (
            <li key={v.version}>
              <span className="font-semibold">v{v.version}</span>{" "}
              {v.status === "approved" ? "approved" : "draft"}
              {v.ai_origin ? " (AI drafted)" : ""} · {when(v.created_at)}{" "}
              {v.change_note ? `· ${v.change_note}` : ""}
            </li>
          ))}
          {!s!.versions.length && <li className="text-muted-foreground">No versions yet.</li>}
        </ul>
      </section>
    </div>
  );
}
