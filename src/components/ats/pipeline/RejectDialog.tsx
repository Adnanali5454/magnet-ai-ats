import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MESSAGE_TEMPLATES } from "@/lib/ats";
import { Field, Select } from "../ui";
import { useReasons } from "./usePipeline";

/** One reason is required (it feeds learning later). The message is a stub that is stored, not sent: sending arrives with the communication hub. */
export function RejectDialog({
  count,
  name,
  open,
  onOpenChange,
  onConfirm,
  busy,
}: {
  count: number;
  name?: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onConfirm: (v: { reasonId: string; note: string; template: string }) => void;
  busy?: boolean;
}) {
  const reasons = useReasons("reject");
  const [reasonId, setReasonId] = useState("");
  const [note, setNote] = useState("");
  const [template, setTemplate] = useState("none");
  const tpl = MESSAGE_TEMPLATES.find((t) => t.key === template);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="text-lg">
          {count === 1 ? `Reject ${name ?? "this candidate"}` : `Reject ${count} candidates`}
        </DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Pick the main reason. It helps us see why people leave the process. You can reopen later.
        </DialogDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (reasonId) onConfirm({ reasonId, note, template });
          }}
        >
          <Field label="Reason">
            <Select
              value={reasonId}
              onChange={(e) => setReasonId(e.target.value)}
              required
              autoFocus
            >
              <option value="">Choose a reason</option>
              {reasons.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note for your team (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          </Field>
          <Field
            label="Message to the candidate"
            hint="Saved as a draft on the record. Nothing is sent from here yet."
          >
            <Select value={template} onChange={(e) => setTemplate(e.target.value)}>
              {MESSAGE_TEMPLATES.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          {tpl && tpl.body && (
            <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">{tpl.body}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="pole" disabled={!reasonId || busy}>
              {busy ? "Rejecting..." : "Reject"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
