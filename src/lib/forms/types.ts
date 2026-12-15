/**
 * Magnet Forms: the form definition (plan 7.4). One JSON document per form version, shared by the builder, the public page and the server.
 * Browser safe (no server imports). Everything a candidate types is untrusted data; the server re-validates and re-computes all of it.
 */
import { z } from "zod";
import { MAPS_TO, OPS, QUESTION_TYPES, THEME_PRESETS, type Op } from "./consts";

export * from "./consts";

export const ID = /^[a-z][a-z0-9_]{0,31}$/;
const id = z.string().regex(ID, "Use lower case letters, digits and underscores");
const text = (max: number) => z.string().max(max);

// ---- conditions -----------------------------------------------------------------------------------------------------------------
export interface LeafCondition {
  /** a question id, `hidden.<name>`, `var.<name>` or `score` */
  ref: string;
  op: Op;
  value?: string | number | boolean | (string | number)[] | null;
}
export type Condition =
  LeafCondition | { all: Condition[] } | { any: Condition[] } | { not: Condition };

const Leaf: z.ZodType<LeafCondition> = z.object({
  ref: z.string().min(1).max(80),
  op: z.enum(OPS),
  value: z
    .union([
      z.string().max(500),
      z.number(),
      z.boolean(),
      z.array(z.union([z.string().max(200), z.number()])).max(50),
      z.null(),
    ])
    .optional(),
});
export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    Leaf,
    z.object({ all: z.array(ConditionSchema).max(20) }),
    z.object({ any: z.array(ConditionSchema).max(20) }),
    z.object({ not: ConditionSchema }),
  ]),
);

// ---- questions ------------------------------------------------------------------------------------------------------------------
export const OptionSchema = z.object({
  id,
  label: text(200),
  /** picture choice: an https image or a data:image URL (kept small) */
  image: text(200_000).optional(),
  /** points added to the score when this option is picked */
  score: z.number().min(-1000).max(1000).optional(),
  /** quiz: a correct option earns the question's `points` */
  correct: z.boolean().optional(),
});
export type Option = z.infer<typeof OptionSchema>;

export const KnockoutSchema = z.object({
  /** the answer that passes. A different answer FLAGS the application for a person; it never rejects anyone. */
  op: z.enum(["equals", "in", "gte", "lte", "between", "not_empty", "contains"]),
  value: z
    .union([
      z.string().max(300),
      z.number(),
      z.array(z.union([z.string().max(200), z.number()])).max(50),
    ])
    .optional(),
  note: text(300).optional(),
});
export type Knockout = z.infer<typeof KnockoutSchema>;

const Base = z.object({
  id,
  type: z.enum(QUESTION_TYPES),
  title: text(500),
  description: text(1000).optional(),
  required: z.boolean().default(false),
  /** shown only when true. Hidden questions are skipped and their answers are dropped. */
  showIf: ConditionSchema.optional(),
  /** makes the question required when true (a "required rule") */
  requiredIf: ConditionSchema.optional(),
  /** after this question is answered, the first matching jump decides the next step. Jumps only go forward or to an ending. */
  jumps: z
    .array(z.object({ when: ConditionSchema, to: z.string().min(1).max(60) }))
    .max(20)
    .default([]),
  mapsTo: z.enum(MAPS_TO).optional(),
  knockout: KnockoutSchema.optional(),
  /** quiz: points for a correct answer */
  points: z.number().min(0).max(1000).optional(),
  /** numeric answers add `answer * weight` to the score */
  weight: z.number().min(-1000).max(1000).optional(),
  options: z.array(OptionSchema).max(100).optional(),
  allowOther: z.boolean().optional(),
  /** multiple choice: how many may be picked (1 = single) */
  maxChoices: z.number().int().min(1).max(100).optional(),
  randomize: z.boolean().optional(),
  placeholder: text(200).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  maxLength: z.number().int().min(1).max(20_000).optional(),
  /** opinion scale: steps 5, 7 or 10; rating: stars 3 to 10 */
  steps: z.number().int().min(3).max(11).optional(),
  startAtOne: z.boolean().optional(),
  labels: z
    .object({ left: text(60).optional(), center: text(60).optional(), right: text(60).optional() })
    .optional(),
  rows: z
    .array(z.object({ id, label: text(200) }))
    .max(30)
    .optional(),
  columns: z
    .array(z.object({ id, label: text(200) }))
    .max(12)
    .optional(),
  multiple: z.boolean().optional(),
  accept: z.array(z.string().max(20)).max(12).optional(),
  maxMb: z.number().min(0.1).max(100).optional(),
  maxFiles: z.number().int().min(1).max(10).optional(),
  maxSeconds: z.number().int().min(5).max(600).optional(),
  /** contact block: which parts are asked */
  parts: z.array(z.string().max(30)).max(10).optional(),
  /** legal consent: what the tick means */
  consent: z
    .object({
      purpose: z.enum(["processing", "talent_pool", "whatsapp", "terms"]),
      text: text(1500),
    })
    .optional(),
  /** calendar booking through the interview slot engine */
  booking: z
    .object({
      interviewerIds: z.array(z.string().uuid()).max(10).default([]),
      durationMin: z.number().int().min(10).max(240).default(30),
      type: z.enum(["phone", "video", "onsite"]).default("video"),
      daysAhead: z.number().int().min(1).max(30).default(14),
    })
    .optional(),
  /** a button the statement shows, for example "Start" */
  buttonLabel: text(40).optional(),
});
export type Question = z.infer<typeof Base> & { children?: Question[] };
export const QuestionSchema: z.ZodType<Question> = Base.extend({
  children: z.lazy(() => z.array(QuestionSchema).max(30)).optional(),
}) as never;

// ---- theme, welcome, endings -----------------------------------------------------------------------------------------------------
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const httpsUrl = z
  .string()
  .max(500)
  .regex(/^https:\/\//i, "Use an https address");
export const ThemeSchema = z.object({
  preset: z.enum(THEME_PRESETS).default("magnet"),
  primary: color.optional(),
  background: color.optional(),
  text: color.optional(),
  font: z.enum(["system", "serif", "rounded", "mono"]).default("system"),
  radius: z.number().int().min(0).max(24).default(10),
  logoUrl: httpsUrl.optional(),
  backgroundImage: httpsUrl.optional(),
  backgroundVideo: httpsUrl.optional(),
  customCss: z.string().max(20_000).optional(),
});
export type Theme = z.infer<typeof ThemeSchema>;

export const WelcomeSchema = z.object({
  enabled: z.boolean().default(true),
  title: text(200).default("Welcome"),
  message: text(2000).default(""),
  buttonLabel: text(40).default("Start"),
  image: httpsUrl.optional(),
  /** minutes shown as "Takes about N minutes"; empty means worked out from the question count */
  minutes: z.number().int().min(1).max(120).optional(),
});

export const EndingSchema = z.object({
  id,
  title: text(200),
  message: text(2000).default(""),
  buttonLabel: text(40).optional(),
  /** only https; opened after the message */
  redirectUrl: httpsUrl.optional(),
  /** the first ending whose condition holds is shown; an ending with no condition is the default */
  when: ConditionSchema.optional(),
  /** show the calendar booking question's chosen time, the score or nothing extra */
  showScore: z.boolean().optional(),
  kind: z.enum(["normal", "knockout", "quiz"]).default("normal"),
});
export type Ending = z.infer<typeof EndingSchema>;

export const VariableSchema = z.object({
  id,
  name: text(60),
  initial: z.number().default(0),
});
/** Calculator step: runs after the question is answered (and visible). */
export const CalcSchema = z.object({
  after: id.optional(),
  when: ConditionSchema.optional(),
  variable: z.string().min(1).max(40),
  op: z.enum(["set", "add", "subtract", "multiply"]),
  value: z.union([z.number(), z.object({ ref: z.string().min(1).max(60) })]),
});

export const LayoutSchema = z.enum(["one_per_page", "all_on_one"]);
export const FormDefinitionSchema = z.object({
  schema: z.literal(1).default(1),
  title: text(200),
  layout: LayoutSchema.default("one_per_page"),
  progressBar: z.boolean().default(true),
  welcome: WelcomeSchema.default({
    enabled: true,
    title: "Welcome",
    message: "",
    buttonLabel: "Start",
  }),
  questions: z.array(QuestionSchema).min(1).max(200),
  endings: z.array(EndingSchema).min(1).max(20),
  /** names of the URL parameters kept as hidden fields: source, campaign, job, referrer and any you add */
  hiddenFields: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,29}$/))
    .max(20)
    .default(["source", "campaign", "job", "referrer"]),
  variables: z.array(VariableSchema).max(20).default([]),
  calc: z.array(CalcSchema).max(100).default([]),
  theme: ThemeSchema.default({ preset: "magnet", font: "system", radius: 10 }),
  languages: z
    .array(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/))
    .max(12)
    .default(["en"]),
  defaultLanguage: z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/)
    .default("en"),
  /** translations[lang]["q_name.title"] = text; keys are listed in translationKeys() */
  translations: z.record(z.string(), z.record(z.string(), z.string().max(2000))).default({}),
  /** shown under the last question for forms that collect personal data */
  privacyNote: text(600).optional(),
});
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;

// ---- settings kept next to the form (not part of a version) ---------------------------------------------------------------------
export const FormSettingsSchema = z.object({
  jobId: z.string().uuid().nullable().default(null),
  poolId: z.string().uuid().nullable().default(null),
  /** a walk-in or campus drive */
  driveId: z.string().uuid().nullable().default(null),
  campaign: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/)
    .nullable()
    .default(null),
  /** application: candidate + application (needs a job); candidate: candidate only; none: answers only */
  wiring: z.enum(["application", "candidate", "none"]).default("none"),
  dedupe: z.enum(["email", "none"]).default("email"),
  responseLimit: z.number().int().min(1).max(1_000_000).nullable().default(null),
  opensAt: z.string().datetime({ offset: true }).nullable().default(null),
  closeAt: z.string().datetime({ offset: true }).nullable().default(null),
  closedMessage: text(500).default("This form is closed and no longer takes answers."),
  captcha: z.boolean().default(false),
  /** A/B: weights per variant; absent means everyone sees A */
  ab: z
    .object({ enabled: z.boolean(), weightB: z.number().int().min(0).max(100).default(50) })
    .default({ enabled: false, weightB: 50 }),
  /** drop-off recovery: a human approves the text; nothing is sent without it and without the person's consent */
  recovery: z
    .object({
      enabled: z.boolean().default(false),
      afterHours: z.number().int().min(1).max(168).default(24),
      subject: text(150).default("Finish your application"),
      body: text(1500).default(
        "Hi {{name}}, you started our form and did not finish. You can pick up where you left off: {{link}}",
      ),
      approvedBy: z.string().uuid().nullable().default(null),
      approvedAt: z.string().nullable().default(null),
    })
    .default({
      enabled: false,
      afterHours: 24,
      subject: "Finish your application",
      body: "Hi {{name}}, you started our form and did not finish. You can pick up where you left off: {{link}}",
      approvedBy: null,
      approvedAt: null,
    }),
});
export type FormSettings = z.infer<typeof FormSettingsSchema>;
export const defaultSettings = (): FormSettings => FormSettingsSchema.parse({});

/** The answer map: question id to value. Values are strings, numbers, booleans, arrays or small objects (matrix, contact, address, files). */
export type AnswerValue = unknown;
export type Answers = Record<string, AnswerValue>;

export interface FileRef {
  id: string;
  name: string;
  size: number;
  mime: string;
}
