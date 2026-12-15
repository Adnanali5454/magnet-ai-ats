/** Deterministic mock for the workflow AI step, so workflows run and are tested offline. Labelled "Mock AI" in the UI. */
import type { WorkflowStepOutput } from "./prompts";

export function mockWorkflowStep(i: {
  mode: "summarise" | "classify" | "extract" | "score" | "write_message";
  instruction: string;
  text: string;
  labels: string[];
  fields: string[];
}): WorkflowStepOutput {
  const text = i.text.toLowerCase();
  const sentences = i.text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const empty = { label: null, score: null, fields: [], text: "" } as WorkflowStepOutput;
  switch (i.mode) {
    case "summarise":
      return { ...empty, text: sentences.slice(0, 3).join(" ").slice(0, 400) };
    case "classify": {
      const hit = i.labels.find((l) => text.includes(l.toLowerCase()));
      return { ...empty, label: hit ?? i.labels[0] ?? null };
    }
    case "extract":
      return {
        ...empty,
        fields: i.fields
          .map((f) => {
            const m = new RegExp(
              `${f.replace(/[^a-z0-9 ]/gi, "")}\\s*[:=-]\\s*([^\\n.;]+)`,
              "i",
            ).exec(i.text);
            return m ? { key: f, value: m[1].trim() } : null;
          })
          .filter((x): x is { key: string; value: string } => !!x),
      };
    case "score": {
      const words = (i.instruction.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []).slice(0, 20);
      const hits = words.filter((w) => text.includes(w)).length;
      return {
        ...empty,
        score: words.length ? Math.round((hits / words.length) * 100) : 50,
        text: `${hits} of ${words.length} terms found`,
      };
    }
    case "write_message":
      return {
        ...empty,
        text: `Hi, ${sentences[0] ?? "thanks for your interest"}. We will be in touch soon.`,
      };
  }
}
