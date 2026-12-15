import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "../ui";

/** Moving a card to Hired is a big step: ask first. The server also checks that a seat is still free. */
export function ConfirmHireDialog({
  count,
  open,
  onOpenChange,
  onConfirm,
}: {
  count: number;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="text-lg">
          {count === 1 ? "Mark as hired?" : `Mark ${count} people as hired?`}
        </DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          This uses up an open position and starts the hand-off. You can undo a hire later, with a
          reason. Magnet never hires anyone by itself.
        </DialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Not yet
          </Button>
          <Button onClick={onConfirm}>Yes, mark as hired</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Undo a hire: a recruiter or admin, with a written reason that goes to the audit log. */
export function UndoHireDialog({
  open,
  onOpenChange,
  onConfirm,
  busy,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onConfirm: (reason: string) => void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="text-lg">Undo this hire</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          The person goes back to the last step before Hired and the position opens up again.
        </DialogDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) onConfirm(reason.trim());
          }}
        >
          <Field label="Why is the hire being undone?">
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              required
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !reason.trim()}>
              Undo hire
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
