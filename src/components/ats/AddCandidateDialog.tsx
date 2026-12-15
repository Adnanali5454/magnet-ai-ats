import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import { ApiError } from "@/lib/api";
import { Field } from "./ui";
import { toast, toastError } from "./toast";

interface Dup {
  candidate_id: string | null;
  full_name: string | null;
  matched_on: string[];
}

/** Adds a person (optionally straight into a job). If the email or phone already exists, shows the match instead of creating a twin. */
export function AddCandidateDialog({
  open,
  onOpenChange,
  jobId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  jobId?: string;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    fullName: "",
    email: "",
    phone: "",
    city: "",
    headline: "",
    skills: "",
  });
  const [dups, setDups] = useState<Dup[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  const done = () => {
    qc.invalidateQueries({ queryKey: ["pipeline"] });
    qc.invalidateQueries({ queryKey: ["candidates"] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
    onDone?.();
    onOpenChange(false);
    setF({ fullName: "", email: "", phone: "", city: "", headline: "", skills: "" });
    setDups([]);
  };
  const create = useMutation({
    mutationFn: () =>
      app("/candidates", {
        method: "POST",
        body: {
          fullName: f.fullName.trim(),
          email: f.email.trim() || undefined,
          phone: f.phone.trim() || undefined,
          city: f.city.trim() || undefined,
          headline: f.headline.trim() || undefined,
          skills: f.skills
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          jobId,
          consent: { purpose: "processing", given: true, channel: "manual" },
        },
      }),
    onSuccess: () => {
      toast(`${f.fullName} added`);
      done();
    },
    onError: (e) => {
      const d = (e as ApiError & { details?: { duplicates?: Dup[] } }).details;
      if (e instanceof ApiError && e.status === 409 && d?.duplicates) setDups(d.duplicates);
      else toastError(e);
    },
  });
  const addExisting = useMutation({
    mutationFn: (candidateId: string) =>
      app("/applications", { method: "POST", body: { candidate_id: candidateId, job_id: jobId } }),
    onSuccess: () => {
      toast("Added to this job");
      done();
    },
    onError: toastError,
  });
  const valid = f.fullName.trim().length >= 2 && (f.email.trim() || f.phone.trim());

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setDups([]);
      }}
    >
      <DialogContent className="max-h-[88vh] overflow-y-auto">
        <DialogTitle className="text-lg">Add a candidate</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          {jobId
            ? "They land in the first stage of this job."
            : "Add a person to Magnet. You can put them in a job later."}
        </DialogDescription>
        {dups.length > 0 && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm"
          >
            <p className="font-semibold">This person may already be in Magnet.</p>
            <ul className="mt-2 space-y-1">
              {dups.map((d, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  {d.candidate_id ? (
                    <>
                      <Link
                        to="/candidates/$candidateId"
                        params={{ candidateId: d.candidate_id }}
                        className="font-semibold underline"
                        onClick={() => onOpenChange(false)}
                      >
                        {d.full_name}
                      </Link>
                      <span className="text-muted-foreground">
                        same {d.matched_on.join(" and ")}
                      </span>
                      {jobId && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={addExisting.isPending}
                          onClick={() => addExisting.mutate(d.candidate_id!)}
                        >
                          Add them to this job
                        </Button>
                      )}
                    </>
                  ) : (
                    <span>
                      Someone else already submitted this person (same {d.matched_on.join(" and ")}
                      ).
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) create.mutate();
          }}
        >
          <Field label="Full name">
            <Input value={f.fullName} onChange={set("fullName")} autoFocus />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Email">
              <Input type="email" value={f.email} onChange={set("email")} />
            </Field>
            <Field label="Phone">
              <Input value={f.phone} onChange={set("phone")} inputMode="tel" />
            </Field>
          </div>
          <Field label="Headline">
            <Input
              value={f.headline}
              onChange={set("headline")}
              placeholder="Backend engineer, 4 years"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="City">
              <Input value={f.city} onChange={set("city")} />
            </Field>
            <Field label="Skills" hint="Separate with commas.">
              <Input value={f.skills} onChange={set("skills")} />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || create.isPending}>
              {create.isPending ? "Adding..." : "Add candidate"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
