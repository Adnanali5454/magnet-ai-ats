import { useState } from "react";
import { cn } from "@/lib/utils";
import { FairnessPanel } from "./FairnessPanel";
import { RubricPanel } from "./RubricPanel";
import { RunPanel } from "./RunPanel";

const PARTS = [
  ["rubric", "Rubric"],
  ["scoring", "Scoring"],
  ["fairness", "Fairness"],
] as const;

/** Job > Screening: the rubric, bulk scoring with the cost estimate, per job switches and the fairness check. */
export function ScreeningTab({
  jobId,
  canManage,
  start,
}: {
  jobId: string;
  canManage: boolean;
  start?: "rubric" | "scoring";
}) {
  const [part, setPart] = useState<(typeof PARTS)[number][0]>(start ?? "rubric");
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Screening sections" className="flex gap-1 overflow-x-auto">
        {PARTS.map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={part === k}
            onClick={() => setPart(k)}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-semibold",
              part === k
                ? "bg-accent text-primary-text"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {l}
          </button>
        ))}
      </div>
      {part === "rubric" && <RubricPanel jobId={jobId} canEdit={canManage} />}
      {part === "scoring" && <RunPanel jobId={jobId} canRun={canManage} />}
      {part === "fairness" && <FairnessPanel jobId={jobId} />}
    </div>
  );
}
