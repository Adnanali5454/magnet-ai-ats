import { useQuery } from "@tanstack/react-query";
import { EyeOff } from "lucide-react";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { Input } from "@/components/ui/input";

/** Candidate 360 while blind mode is on: explains it, shows the anonymised resume, and lets a person un-blind with a reason (audited). */
export function BlindBanner({
  blind,
  canUnblind,
  onDone,
}: {
  blind: { application_id: string; alias: string };
  canUnblind: boolean;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const text = useQuery({
    queryKey: ["anonymised", blind.application_id],
    queryFn: () =>
      app<{ lines: string[] }>(`/applications/${blind.application_id}/anonymised-resume`),
  });
  async function go() {
    try {
      await app(`/applications/${blind.application_id}/unblind`, {
        method: "POST",
        body: { reason },
      });
      toast("Identity shown. This was written to the audit log.");
      onDone();
    } catch (e) {
      toastError(e);
    }
  }
  return (
    <div className="space-y-2" data-testid="blind-banner">
      <p className="flex items-center gap-2 rounded-lg bg-accent/60 p-3 text-sm">
        <EyeOff className="size-4 shrink-0" />
        <span>
          Blind mode is on for this job. Name, photo, college, address and contact details are
          hidden until you un-blind. You are looking at {blind.alias}.
        </span>
      </p>
      {canUnblind &&
        (asking ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void go();
            }}
          >
            <Input
              aria-label="Why are you un-blinding"
              placeholder="Why? For example: shortlisted, calling now"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={3}
            />
            <Button type="submit" size="sm">
              Show identity
            </Button>
          </form>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
            Un-blind this person
          </Button>
        ))}
      <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
        Anonymised resume
      </p>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 p-3 text-xs">
        {text.data ? text.data.lines.join("\n") : "Loading..."}
      </pre>
    </div>
  );
}
