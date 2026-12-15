import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, ExternalLink, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, fieldCls } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { IntakeItem, Profile, ReviewField, ReviewItem } from "@/lib/intake-types";
import { cn } from "@/lib/utils";
import { FlagList } from "./FlagList";
import { ConfidenceChip, SoftEmpty, StatusBadge, pct } from "./status";

type Edit = Record<string, unknown>;
const FIELD_TO_KEY: Record<string, string[]> = {
  fullName: ["fullName"],
  email: ["email"],
  phone: ["phone"],
  location: ["location"],
  links: [],
  education: ["education"],
  experience: ["experience"],
  skills: ["skills"],
  certifications: ["certifications"],
  languages: ["languages"],
  noticePeriod: ["noticePeriodDays"],
  ctc: ["currentCtc", "expectedCtc"],
  totalExperience: ["totalExperienceMonths"],
};

export function ReviewPanel() {
  const qc = useQueryClient();
  const [sel, setSel] = useState<string | null>(null);
  const queue = useQuery({
    queryKey: ["intake", "review"],
    queryFn: () =>
      app<{ items: (IntakeItem & { review_fields: ReviewField[] })[] }>("/intake/review?limit=100"),
    refetchInterval: 15_000,
  });
  const items = useMemo(() => queue.data?.items ?? [], [queue.data]);
  useEffect(() => {
    if (!sel && items.length) setSel(items[0].id);
    if (
      sel &&
      items.length &&
      !items.some((i) => i.id === sel) &&
      !qc.getQueryData(["intake", "item", sel])
    )
      setSel(items[0].id);
  }, [items, sel, qc]);

  return (
    <div className="grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <section className="surface-card p-3" aria-label="Waiting for review">
        <h2 className="px-2 pb-2 pt-1 font-display text-base font-bold">
          Waiting for you ({items.length})
        </h2>
        {queue.isLoading ? (
          <p className="p-3 text-sm text-muted-foreground">Loading...</p>
        ) : items.length === 0 ? (
          <SoftEmpty
            title="All clear"
            text="Nothing needs a look. New uploads that are unsure about a field will show up here."
          />
        ) : (
          <ul className="max-h-[70vh] space-y-1 overflow-auto">
            {items.map((i) => (
              <li key={i.id}>
                <button
                  onClick={() => setSel(i.id)}
                  className={cn(
                    "w-full rounded-xl px-3 py-2 text-left",
                    sel === i.id ? "bg-accent" : "hover:bg-accent/40",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">{i.name ?? i.filename}</span>
                    <span className="text-xs text-muted-foreground">{pct(i.quality)}</span>
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1">
                    {i.security_flags > 0 && (
                      <Badge variant="pole">
                        <ShieldAlert className="size-3" /> Manipulation
                      </Badge>
                    )}
                    {i.review_fields.slice(0, 3).map((f) => (
                      <Badge key={f.field} variant={f.critical ? "pole" : "warning"}>
                        {f.label}
                      </Badge>
                    ))}
                  </span>
                  {i.reason && (
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {i.reason}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {sel ? (
        <ReviewDetail id={sel} onDone={() => setSel(null)} />
      ) : (
        <SoftEmpty
          title="Pick someone on the left"
          text="You will see the fields the reader was unsure about, next to the text it read."
        />
      )}
    </div>
  );
}

function ReviewDetail({ id, onDone }: { id: string; onDone: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["intake", "item", id],
    queryFn: () => app<ReviewItem>(`/intake/items/${id}`),
  });
  const it = q.data;
  const [edit, setEdit] = useState<Edit>({});
  useEffect(() => setEdit({}), [id, it?.updated_at]);
  const p: Profile | undefined = it?.profile;
  const val = <K extends keyof Profile>(k: K): Profile[K] =>
    ((k in edit ? edit[k] : p?.[k]) as Profile[K]) ?? (undefined as never);
  const dirty = Object.keys(edit).length > 0;
  const low = useMemo(
    () => new Map<string, ReviewField>((it?.review_fields ?? []).map((f) => [f.field, f])),
    [it],
  );
  const unsure = (...keys: string[]) =>
    [...low.values()].some((f) => (FIELD_TO_KEY[f.field] ?? []).some((k) => keys.includes(k)));
  const conf = (field: string) => it?.profile.fieldConfidence?.[field] ?? 0;

  const save = useMutation({
    mutationFn: () =>
      app<{ item: ReviewItem }>(`/intake/items/${id}`, { method: "PATCH", body: edit }),
    onSuccess: () => {
      toast("Saved");
      qc.invalidateQueries({ queryKey: ["intake"] });
      setEdit({});
    },
    onError: toastError,
  });
  const approve = useMutation({
    mutationFn: async () => {
      if (dirty) await app(`/intake/items/${id}`, { method: "PATCH", body: edit });
      return app(`/intake/items/${id}/approve`, { method: "POST", body: {} });
    },
    onSuccess: () => {
      toast("Marked as checked");
      qc.invalidateQueries({ queryKey: ["intake"] });
      onDone();
    },
    onError: toastError,
  });

  if (q.isLoading || !it || !p)
    return <section className="surface-card p-6 text-sm text-muted-foreground">Loading...</section>;
  const set = (k: string, v: unknown) => setEdit((e) => ({ ...e, [k]: v }));
  const text = (
    k: keyof Profile,
    label: string,
    field: string,
    props: { type?: string; hint?: string } = {},
  ) => (
    <Field label={label} hint={props.hint}>
      <div className="flex items-center gap-2">
        <input
          type={props.type ?? "text"}
          className={cn(fieldCls, unsure(k as string) && "ring-2 ring-warning/60")}
          value={(val(k) as string | number | null) ?? ""}
          onChange={(e) =>
            set(
              k as string,
              props.type === "number"
                ? e.target.value === ""
                  ? null
                  : Number(e.target.value)
                : e.target.value || null,
            )
          }
          aria-label={label}
        />
        <ConfidenceChip value={k in edit ? 1 : conf(field)} />
      </div>
    </Field>
  );
  const exp = (edit.experience as Profile["experience"] | undefined) ?? p.experience;
  const edu = (edit.education as Profile["education"] | undefined) ?? p.education;
  const needsSave = !it.candidate_id;

  return (
    <section className="space-y-4" aria-label="Review">
      <div className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold">{p.fullName ?? it.filename}</h2>
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <StatusBadge status={it.status} /> {it.filename} · read by{" "}
              {(it.parse_info?.parser as string) ?? "the reader"} · overall {pct(p.confidence)}
            </p>
            {it.reason && <p className="mt-1 text-sm">{it.reason}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {it.file_url && (
              <Button asChild variant="outline" size="sm">
                <a href={it.file_url} target="_blank" rel="noreferrer">
                  <ExternalLink /> Original file
                </a>
              </Button>
            )}
            {it.candidate_id && (
              <Button asChild variant="outline" size="sm">
                <Link to="/candidates/$candidateId" params={{ candidateId: it.candidate_id }}>
                  Open profile
                </Link>
              </Button>
            )}
          </div>
        </div>

        {it.flags.length > 0 && (
          <FlagList
            flags={it.flags}
            onChanged={() => qc.invalidateQueries({ queryKey: ["intake"] })}
          />
        )}

        {needsSave && (
          <p className="rounded-xl bg-warning/15 p-3 text-sm">
            This person is not saved yet. Fill in a name and an email or phone, then save.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {text("fullName", "Name", "fullName")}
          {text("email", "Email", "email")}
          {text("phone", "Phone", "phone", {
            hint: "With country code. +91 is added when missing.",
          })}
          {text("location", "Location", "location")}
          {text("headline", "Headline", "fullName")}
          {text("totalExperienceMonths", "Total experience (months)", "totalExperience", {
            type: "number",
          })}
          {text("noticePeriodDays", "Notice period (days)", "noticePeriod", { type: "number" })}
          <Field label="Skills" hint="Separate with commas" className="sm:col-span-2">
            <div className="flex items-center gap-2">
              <input
                className={cn(fieldCls, unsure("skills") && "ring-2 ring-warning/60")}
                value={((val("skills") as string[]) ?? []).join(", ")}
                onChange={(e) =>
                  set(
                    "skills",
                    e.target.value
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  )
                }
                aria-label="Skills"
              />
              <ConfidenceChip value={"skills" in edit ? 1 : conf("skills")} />
            </div>
          </Field>
        </div>

        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            Experience <ConfidenceChip value={"experience" in edit ? 1 : conf("experience")} />
          </p>
          <div className="space-y-2">
            {exp.length === 0 && (
              <p className="text-sm text-muted-foreground">No roles were found.</p>
            )}
            {exp.map((e, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_7rem_7rem]">
                {(["company", "title", "start", "end"] as const).map((k) => (
                  <input
                    key={k}
                    className={cn(fieldCls, "h-9")}
                    aria-label={`${k} of role ${i + 1}`}
                    placeholder={k === "start" || k === "end" ? "YYYY-MM" : k}
                    value={(e[k] as string | null) ?? ""}
                    onChange={(ev) =>
                      set(
                        "experience",
                        exp.map((x, j) =>
                          j === i
                            ? {
                                ...x,
                                [k]: ev.target.value || null,
                                current: k === "end" ? !ev.target.value : x.current,
                              }
                            : x,
                        ),
                      )
                    }
                  />
                ))}
              </div>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            Education <ConfidenceChip value={"education" in edit ? 1 : conf("education")} />
          </p>
          <div className="space-y-2">
            {edu.length === 0 && (
              <p className="text-sm text-muted-foreground">No education was found.</p>
            )}
            {edu.map((e, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_6rem]">
                {(["institution", "degree", "year"] as const).map((k) => (
                  <input
                    key={k}
                    className={cn(fieldCls, "h-9")}
                    aria-label={`${k} of education ${i + 1}`}
                    placeholder={k}
                    value={(e[k] as string | number | null) ?? ""}
                    onChange={(ev) =>
                      set(
                        "education",
                        edu.map((x, j) =>
                          j === i
                            ? {
                                ...x,
                                [k]:
                                  k === "year"
                                    ? ev.target.value
                                      ? Number(ev.target.value)
                                      : null
                                    : ev.target.value || null,
                              }
                            : x,
                        ),
                      )
                    }
                  />
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
            {needsSave ? "Save person" : "Save changes"}
          </Button>
          <Button
            variant="outline"
            onClick={() => approve.mutate()}
            disabled={approve.isPending || (needsSave && !dirty)}
          >
            <CheckCircle2 /> Looks right
          </Button>
          {dirty && (
            <button className="text-sm underline" onClick={() => setEdit({})}>
              Undo my edits
            </button>
          )}
        </div>
      </div>

      <details className="surface-card p-5" open={false}>
        <summary className="cursor-pointer font-display text-base font-bold">
          What the reader saw
        </summary>
        <p className="mt-2 text-xs text-muted-foreground">
          Visible text only. Text a person cannot see on the page is never shown to the AI.
        </p>
        <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded-xl bg-muted/50 p-3 text-xs">
          {it.text ?? "The text is shown once the person is saved."}
        </pre>
      </details>
    </section>
  );
}
