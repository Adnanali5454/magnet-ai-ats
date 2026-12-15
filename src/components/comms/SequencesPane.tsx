/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Play, Plus, Trash2, Workflow } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { CHANNEL_LABEL } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { ChannelIcon } from "./shared";

const TONE: Record<string, "default" | "muted" | "success" | "warning"> = {
  draft: "muted",
  active: "success",
  paused: "warning",
  archived: "muted",
};

export function SequencesPane() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "comms.manage");
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ["comms", "sequences"],
    queryFn: () => app<{ sequences: any[] }>("/comms/sequences"),
  });
  const templates = useQuery({
    queryKey: ["comms", "templates", "all"],
    queryFn: () => app<{ templates: any[] }>("/comms/templates"),
  });
  const status = useMutation({
    mutationFn: (p: { id: string; status: string }) =>
      app(`/comms/sequences/${p.id}/status`, { method: "POST", body: { status: p.status } }),
    onSuccess: () => {
      toast("Updated");
      void qc.invalidateQueries({ queryKey: ["comms", "sequences"] });
    },
    onError: toastError,
  });
  return (
    <div>
      <div className="mb-4 flex justify-end">
        {canManage && (
          <Button onClick={() => setCreating(true)}>
            <Plus /> New sequence
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <p role="alert" className="text-sm text-pole-text">
          {(q.error as Error).message}
        </p>
      ) : !q.data.sequences.length ? (
        <EmptyState
          icon={Workflow}
          title="No sequences yet"
          feature="sequences"
          description="A sequence sends a few messages over days: email now, WhatsApp in two days, SMS after four. It stops when the person replies."
          bullets={[
            "Every step uses an approved template",
            "Stops on a reply, a stage change or an opt-out",
            "Quiet hours and rate caps apply",
          ]}
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {q.data.sequences.map((s: any) => (
            <li key={s.id} className="surface-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{s.name}</h3>
                <Badge variant={TONE[s.status] ?? "muted"}>{s.status}</Badge>
              </div>
              <ol className="mt-2 space-y-1 text-sm">
                {s.steps.map((st: any, i: number) => (
                  <li key={i} className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {i === 0 && !st.delay_hours ? "Right away" : `After ${st.delay_hours} h`}
                    </span>
                    <ChannelIcon channel={st.channel} className="size-4" />
                    <span className="truncate">
                      {templates.data?.templates.find((t: any) => t.id === st.template_id)?.name ??
                        "template"}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-muted-foreground">
                {s.stop_on_reply ? "Stops on a reply. " : ""}
                {s.stop_on_stage_change ? "Stops on a stage change. " : ""}
                {s.trigger?.stage_name || s.trigger?.stage_kind
                  ? `Starts when someone enters ${s.trigger.stage_name ?? s.trigger.stage_kind}. `
                  : ""}
                {Object.entries(s.enrollments ?? {})
                  .map(([k, n]) => `${n} ${k}`)
                  .join(", ")}
              </p>
              {canManage && (
                <div className="mt-3 flex gap-2">
                  {s.status !== "active" && s.status !== "archived" && (
                    <Button size="sm" onClick={() => status.mutate({ id: s.id, status: "active" })}>
                      <Play /> Switch on
                    </Button>
                  )}
                  {s.status === "active" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => status.mutate({ id: s.id, status: "paused" })}
                    >
                      <Pause /> Pause
                    </Button>
                  )}
                  {s.status !== "archived" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => status.mutate({ id: s.id, status: "archived" })}
                    >
                      Archive
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <NewSequence
          templates={templates.data?.templates ?? []}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}

function NewSequence({ templates, onClose }: { templates: any[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<any[]>([
    { channel: "email", template_id: "", delay_hours: 0 },
  ]);
  const [stopReply, setStopReply] = useState(true);
  const [stopStage, setStopStage] = useState(true);
  const [stage, setStage] = useState("");
  const save = useMutation({
    mutationFn: () =>
      app("/comms/sequences", {
        method: "POST",
        body: {
          name,
          steps,
          stop_on_reply: stopReply,
          stop_on_stage_change: stopStage,
          trigger: stage.trim() ? { stage_name: stage.trim() } : {},
        },
      }),
    onSuccess: () => {
      toast("Sequence saved as a draft. Switch it on when you are ready.");
      void qc.invalidateQueries({ queryKey: ["comms", "sequences"] });
      onClose();
    },
    onError: toastError,
  });
  const upd = (i: number, p: any) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogTitle>New sequence</DialogTitle>
        <DialogDescription>
          Pick a template for each step. Only approved templates can run once it is switched on.
        </DialogDescription>
        <Field label="Name" className="mt-3">
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <ol className="mt-3 space-y-2">
          {steps.map((s, i) => (
            <li key={i} className="grid grid-cols-[1fr_1fr_90px_auto] items-end gap-2">
              <Field label={`Step ${i + 1} channel`}>
                <Select
                  value={s.channel}
                  onChange={(e) => upd(i, { channel: e.target.value, template_id: "" })}
                >
                  {["email", "whatsapp", "sms"].map((c) => (
                    <option key={c} value={c}>
                      {CHANNEL_LABEL[c]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Template">
                <Select
                  value={s.template_id}
                  onChange={(e) => upd(i, { template_id: e.target.value })}
                >
                  <option value="">Choose</option>
                  {templates
                    .filter((t) => t.channel === s.channel)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.status})
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Wait (hours)">
                <input
                  type="number"
                  min={0}
                  className={fieldCls}
                  value={s.delay_hours}
                  onChange={(e) => upd(i, { delay_hours: Number(e.target.value) })}
                />
              </Field>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove step ${i + 1}`}
                disabled={steps.length === 1}
                onClick={() => setSteps(steps.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ol>
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={steps.length >= 10}
          onClick={() =>
            setSteps([...steps, { channel: "email", template_id: "", delay_hours: 48 }])
          }
        >
          <Plus /> Add a step
        </Button>
        <div className="mt-4 space-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={stopReply}
              onChange={(e) => setStopReply(e.target.checked)}
            />{" "}
            Stop when the person replies
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={stopStage}
              onChange={(e) => setStopStage(e.target.checked)}
            />{" "}
            Stop when the candidate moves to another stage
          </label>
          <Field
            label="Start automatically when someone enters this stage (optional)"
            hint="For example Screening. Leave empty to enrol people yourself."
          >
            <input className={fieldCls} value={stage} onChange={(e) => setStage(e.target.value)} />
          </Field>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending || name.trim().length < 2 || steps.some((s) => !s.template_id)}
            onClick={() => save.mutate()}
          >
            Save draft
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
