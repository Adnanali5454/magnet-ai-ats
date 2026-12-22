/**
 * What the Anthropic Messages API accepts differs by model generation. Claude 5 and later reject sampling settings and a
 * forced tool call, and always think before answering, so they get the JSON schema through `output_config.format` instead.
 */

/** Model ids that no longer answer, and the current model that replaces them. */
export const RETIRED_MODELS: Record<string, string> = {
  "claude-sonnet-4-5": "claude-sonnet-5-6",
  "claude-sonnet-4-5-20250929": "claude-sonnet-5-6",
  "claude-3-7-sonnet-20250219": "claude-sonnet-5-6",
};

/** Settings saved before a model was retired keep working: the id is swapped when it is read. */
export function currentModel(model: string): string {
  return RETIRED_MODELS[model] ?? model;
}

function generation(model: string): { major: number; minor: number } | undefined {
  const m = /^claude-[a-z]+-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model);
  return m ? { major: Number(m[1]), minor: Number(m[2] ?? 0) } : undefined;
}

/** Claude 5 and later: thinking is part of every answer and a forced tool call is refused. */
export function alwaysThinks(model: string): boolean {
  return (generation(model)?.major ?? 0) >= 5;
}

/** `temperature` is refused from Claude 4.7 on. */
export function acceptsTemperature(model: string): boolean {
  const g = generation(model);
  return !g || g.major < 4 || (g.major === 4 && g.minor < 7);
}

/** Limits that structured outputs do not support. They move into the description; zod still checks them on the answer. */
const LIMITS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
  "pattern",
];

type Schema = Record<string, unknown>;

/** A copy of a JSON schema that structured outputs accept. */
export function structuredOutputSchema(schema: Schema): Schema {
  const out: Schema = {};
  const limits: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (LIMITS.includes(key)) limits.push(`${key}: ${String(value)}`);
    else if (key === "properties" || key === "$defs")
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, Schema>).map(([name, s]) => [
          name,
          structuredOutputSchema(s),
        ]),
      );
    else if (key === "items") out[key] = structuredOutputSchema(value as Schema);
    else if (key === "anyOf" || key === "oneOf" || key === "allOf")
      out[key === "oneOf" ? "anyOf" : key] = (value as Schema[]).map(structuredOutputSchema);
    else out[key] = value;
  }
  if (out.type === "object") out.additionalProperties = false;
  if (limits.length)
    out.description = [out.description, `(${limits.join(", ")})`].filter(Boolean).join(" ");
  return out;
}
