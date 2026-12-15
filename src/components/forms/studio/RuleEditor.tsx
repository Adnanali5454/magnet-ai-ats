import { OPS, type Condition, type LeafCondition } from "@/lib/forms/types";
import { Select } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";

const OP_LABEL: Record<string, string> = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  between: "is between",
  in: "is one of",
  is_empty: "is empty",
  not_empty: "is not empty",
};

export interface RefOption {
  value: string;
  label: string;
}

/** Edits "all of / any of these rules". A single rule is stored as a plain leaf; several as {all} or {any}. */
export function RuleEditor({
  value,
  onChange,
  refs,
  label = "Rules",
}: {
  value: Condition | undefined;
  onChange(c: Condition | undefined): void;
  refs: RefOption[];
  label?: string;
}) {
  const mode: "all" | "any" = value && "any" in value ? "any" : "all";
  const leaves: LeafCondition[] = !value
    ? []
    : "all" in value
      ? (value.all as LeafCondition[])
      : "any" in value
        ? (value.any as LeafCondition[])
        : "not" in value
          ? []
          : [value];
  const commit = (next: LeafCondition[], m = mode) =>
    onChange(
      !next.length
        ? undefined
        : next.length === 1 && m === "all"
          ? next[0]
          : m === "any"
            ? { any: next }
            : { all: next },
    );
  const setLeaf = (i: number, patch: Partial<LeafCondition>) =>
    commit(leaves.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const valText = (l: LeafCondition) =>
    Array.isArray(l.value)
      ? l.value.join(", ")
      : l.value === undefined || l.value === null
        ? ""
        : String(l.value);
  const parse = (l: LeafCondition, s: string): LeafCondition["value"] => {
    if (l.op === "in" || l.op === "between")
      return s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => (x !== "" && Number.isFinite(Number(x)) ? Number(x) : x));
    return s !== "" &&
      Number.isFinite(Number(s)) &&
      ["gt", "gte", "lt", "lte", "equals", "not_equals"].includes(l.op)
      ? Number(s)
      : s;
  };
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      {leaves.length > 1 && (
        <Select
          aria-label="Match"
          value={mode}
          onChange={(e) => commit(leaves, e.target.value as "all" | "any")}
        >
          <option value="all">All of these</option>
          <option value="any">Any of these</option>
        </Select>
      )}
      {leaves.map((l, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Question"
            value={l.ref}
            onChange={(e) => setLeaf(i, { ref: e.target.value })}
          >
            {!refs.some((r) => r.value === l.ref) && <option value={l.ref}>{l.ref}</option>}
            {refs.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Test"
            value={l.op}
            onChange={(e) => setLeaf(i, { op: e.target.value as never })}
          >
            {OPS.map((o) => (
              <option key={o} value={o}>
                {OP_LABEL[o]}
              </option>
            ))}
          </Select>
          {l.op !== "is_empty" && l.op !== "not_empty" && (
            <input
              aria-label="Value"
              className="h-9 w-40 rounded-lg border border-border bg-card px-2 text-sm"
              value={valText(l)}
              placeholder={l.op === "in" || l.op === "between" ? "a, b" : "value"}
              onChange={(e) => setLeaf(i, { value: parse(l, e.target.value) })}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => commit(leaves.filter((_, k) => k !== i))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          commit([...leaves, { ref: refs[0]?.value ?? "score", op: "equals", value: "" }])
        }
      >
        Add a rule
      </Button>
    </div>
  );
}
