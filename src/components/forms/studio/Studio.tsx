/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Eye, Rocket } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { validateDefinition } from "@/lib/forms/logic";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import type { FormDefinition } from "@/lib/forms/types";
import { FormRunner } from "../runner/FormRunner";
import type { RunnerClient } from "../runner/client";
import { BuildTab } from "./BuildTab";
import { DesignTab } from "./DesignTab";
import { InsightsTab } from "./InsightsTab";
import { ResponsesTab } from "./ResponsesTab";
import { SettingsTab } from "./SettingsTab";
import { ShareTab } from "./ShareTab";

export type StudioTab = "build" | "design" | "settings" | "share" | "responses" | "insights";
const TABS: [StudioTab, string][] = [
  ["build", "Build"],
  ["design", "Design"],
  ["settings", "Settings"],
  ["share", "Share"],
  ["responses", "Responses"],
  ["insights", "Insights"],
];

/** The preview never talks to the server: it saves nothing, uploads nothing and sends nothing. */
const previewClient: RunnerClient = {
  async save() {
    return { token: "preview-preview-preview-preview-00" };
  },
  async submit() {
    return { ending: "" };
  },
  async upload(_t, _q, blob, name) {
    return {
      id: crypto.randomUUID(),
      name,
      size: blob.size,
      mime: blob.type || "application/octet-stream",
    };
  },
  async slots() {
    const d = new Date();
    d.setHours(10, 0, 0, 0);
    return [1, 2, 3].flatMap((n) =>
      [0, 1, 2].map((h) => {
        const s = new Date(d.getTime() + n * 86_400_000 + h * 3_600_000);
        return { starts_at: s.toISOString(), ends_at: s.toISOString() };
      }),
    );
  },
};

export function Studio({ formId, tab }: { formId: string; tab: StudioTab }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canManage = can(roles, "forms.manage");
  const canResp = can(roles, "forms.responses");
  const q = useQuery({ queryKey: ["forms", formId], queryFn: () => app<any>(`/forms/${formId}`) });
  const people = useQuery({
    queryKey: ["forms", "people"],
    enabled: canManage,
    queryFn: () => app<{ id: string; name: string }[]>("/users").catch(() => []),
  });
  const [variant, setVariant] = useState<"A" | "B">("A");
  const [def, setDefState] = useState<FormDefinition | null>(null);
  const [dirty, setDirty] = useState(false);
  const [cssRemoved, setCssRemoved] = useState<string[]>([]);
  const [preview, setPreview] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const loaded = useRef("");
  useEffect(() => {
    const d = q.data?.variants?.[variant]?.draft;
    if (d && loaded.current !== `${d.id}:${d.updated_at}` && !dirty) {
      loaded.current = `${d.id}:${d.updated_at}`;
      setDefState(d.definition);
    }
  }, [q.data, variant, dirty]);
  const setDef = useCallback((fn: (d: FormDefinition) => void) => {
    setDefState((cur) => {
      if (!cur) return cur;
      const n = structuredClone(cur);
      fn(n);
      return n;
    });
    setDirty(true);
  }, []);
  const save = useMutation({
    mutationFn: (d: FormDefinition) =>
      app<any>(`/forms/${formId}/draft`, { method: "PUT", body: { definition: d, variant } }),
    onSuccess: (r) => {
      setDirty(false);
      setCssRemoved(r.css_removed ?? []);
      loaded.current = "";
      void qc.invalidateQueries({ queryKey: ["forms", formId] });
    },
    onError: toastError,
  });
  const saveRef = useRef(save.mutate);
  saveRef.current = save.mutate;
  useEffect(() => {
    if (!dirty || !def || !canManage) return;
    const id = setTimeout(() => saveRef.current(def), 2500);
    return () => clearTimeout(id);
  }, [def, dirty, canManage]);
  const act = useMutation({
    mutationFn: (p: { path: string; body?: any }) =>
      app<any>(`/forms/${formId}/${p.path}`, { method: "POST", body: p.body ?? {} }),
    onSuccess: (_r, p) => {
      toast(p.path === "publish" ? "Published" : "Done");
      setPublishing(false);
      void qc.invalidateQueries({ queryKey: ["forms"] });
    },
    onError: toastError,
  });
  const issues = useMemo(
    () => (def ? validateDefinition(def, { wiring: q.data?.wiring, linkedinEnabled: true }) : []),
    [def, q.data?.wiring],
  );
  const errs = issues.filter((i) => i.level === "error");
  if (q.isPending || !def) return <Skeleton className="h-64" />;
  if (q.isError) return <p role="alert">{(q.error as Error).message}</p>;
  const f = q.data;
  const hasB = !!f.variants.B;
  const go = (t: StudioTab) =>
    nav({ to: "/forms/$formId", params: { formId }, search: { tab: t } });
  return (
    <div>
      <PageHeader
        title={f.name}
        crumbs={[{ label: "Forms", to: "/forms" }, { label: f.name }]}
        description={
          f.status === "published" ? `Live at ${f.url}` : "Not live yet. Publish when it is ready."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={f.status === "published" ? "success" : "muted"}>{f.status}</Badge>
            {dirty ? (
              <span className="text-sm text-muted-foreground" role="status">
                Saving
              </span>
            ) : (
              <span className="text-sm text-muted-foreground" role="status">
                Saved
              </span>
            )}
            <Button variant="outline" onClick={() => setPreview(true)}>
              <Eye /> Preview
            </Button>
            {canManage && f.status === "published" && (
              <Button variant="outline" onClick={() => act.mutate({ path: "close" })}>
                Close
              </Button>
            )}
            {canManage && f.status === "closed" && (
              <Button variant="outline" onClick={() => act.mutate({ path: "reopen" })}>
                Reopen
              </Button>
            )}
            {canManage && f.status !== "archived" && (
              <Button variant="outline" onClick={() => act.mutate({ path: "duplicate" })}>
                Duplicate
              </Button>
            )}
            {canManage && (
              <Button
                onClick={() => {
                  if (dirty) save.mutate(def);
                  setPublishing(true);
                }}
              >
                <Rocket /> {f.status === "published" ? "Publish changes" : "Publish"}
              </Button>
            )}
          </div>
        }
      />
      {f.ai_drafted && !f.reviewed && (
        <div
          className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
          role="status"
        >
          This form was drafted by AI. Read every question, then confirm your review. It cannot be
          published until you do.{" "}
          {canManage && (
            <Button size="sm" onClick={() => act.mutate({ path: "review" })}>
              I have reviewed it
            </Button>
          )}
        </div>
      )}
      <div
        role="tablist"
        aria-label="Form studio"
        className="mb-5 flex flex-wrap gap-1 border-b border-border"
      >
        {TABS.filter(([k]) => k !== "responses" || canResp).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${tab === k ? "border-primary text-primary-text" : "border-transparent text-muted-foreground"}`}
            onClick={() => go(k)}
          >
            {label}
          </button>
        ))}
      </div>
      {(tab === "build" || tab === "design") && hasB && (
        <div
          className="mb-3 flex items-center gap-2 text-sm"
          role="group"
          aria-label="Version being edited"
        >
          Editing version{" "}
          {(["A", "B"] as const).map((v) => (
            <Button
              key={v}
              size="sm"
              variant={variant === v ? "default" : "outline"}
              onClick={() => {
                if (dirty) save.mutate(def);
                loaded.current = "";
                setDirty(false);
                setVariant(v);
              }}
            >
              {v}
            </Button>
          ))}
        </div>
      )}
      {errs.length > 0 && tab === "build" && (
        <p className="mb-3 text-sm text-red-700" role="alert">
          {errs.length} problem(s) to fix before publishing. First: {errs[0].message}
        </p>
      )}
      {tab === "build" && <BuildTab def={def} setDef={setDef} interviewers={people.data ?? []} />}
      {tab === "design" && <DesignTab def={def} setDef={setDef} cssRemoved={cssRemoved} />}
      {tab === "settings" && <SettingsTab form={f} canManage={canManage} />}
      {tab === "share" && <ShareTab formId={formId} />}
      {tab === "responses" && canResp && (
        <ResponsesTab formId={formId} def={def} canManage={canManage} />
      )}
      {tab === "insights" && <InsightsTab formId={formId} />}
      {preview && (
        <Dialog open onOpenChange={(o) => !o && setPreview(false)}>
          <DialogContent className="max-h-[92vh] w-[min(96vw,900px)] max-w-none overflow-auto p-0">
            <DialogTitle className="sr-only">Preview</DialogTitle>
            <DialogDescription className="sr-only">
              A preview of the form. Nothing is saved.
            </DialogDescription>
            <FormRunner
              key={JSON.stringify(def).length + def.layout}
              def={def}
              client={previewClient}
              slug="preview"
              hidden={{}}
              preview
              embed
              linkedinImport
            />
          </DialogContent>
        </Dialog>
      )}
      {publishing && (
        <Dialog open onOpenChange={(o) => !o && setPublishing(false)}>
          <DialogContent>
            <DialogTitle>Publish this form?</DialogTitle>
            <DialogDescription>
              People with the link will see this version. Earlier answers stay with the version they
              used.
            </DialogDescription>
            {issues.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {issues.map((i, n) => (
                  <li key={n} className={i.level === "error" ? "text-red-700" : "text-amber-700"}>
                    {i.level === "error" ? "Fix: " : "Check: "}
                    {i.message}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Button
                disabled={errs.length > 0 || act.isPending || (f.ai_drafted && !f.reviewed)}
                onClick={() => act.mutate({ path: "publish" })}
              >
                Publish now
              </Button>
              <Button variant="outline" onClick={() => setPublishing(false)}>
                Not yet
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <p className="mt-6 text-xs text-muted-foreground">
        Back to{" "}
        <Link to="/forms" className="underline">
          all forms
        </Link>
        .
      </p>
    </div>
  );
}
