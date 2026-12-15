/* eslint-disable @typescript-eslint/no-explicit-any */
/** Add or change a bank question. One form per question type; the server validates the content and the key and answers in plain words. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import { CODE_LANGUAGES, QUESTION_TYPES, TYPE_LABELS, type QuestionType } from "@/lib/assessments";

const letter = (n: number) => String.fromCharCode(97 + n);

export function blank(type: QuestionType): { content: any; key: any } {
  const opts = [
    { id: "a", text: "" },
    { id: "b", text: "" },
    { id: "c", text: "" },
    { id: "d", text: "" },
  ];
  const rubric = [{ label: "", points: 5, description: "" }];
  switch (type) {
    case "mcq_single":
    case "mcq_multiple":
      return { content: { prompt: "", options: opts }, key: { correct: [] } };
    case "situational":
      return {
        content: { scenario: "", prompt: "What would you do?", options: opts.slice(0, 3) },
        key: { scores: { a: 100, b: 50, c: 0 } },
      };
    case "short_answer":
      return { content: { prompt: "", max_chars: 500 }, key: { accepted: [], rubric: [] } };
    case "long_answer":
      return { content: { prompt: "", max_words: 400 }, key: { rubric } };
    case "case_study":
      return { content: { prompt: "", exhibit: "", max_words: 600 }, key: { rubric } };
    case "typing":
      return { content: { passage: "", seconds: 60 }, key: { min_wpm: 30, min_accuracy: 90 } };
    case "coding":
      return {
        content: {
          prompt: "",
          languages: ["python"],
          starter: {},
          samples: [{ input: "", expected: "" }],
          cpu_seconds: 2,
          memory_mb: 128,
        },
        key: { tests: [{ input: "", expected: "", hidden: true }], compare: "trim", rubric: [] },
      };
    case "file_upload":
      return { content: { prompt: "", accept: [], max_mb: 5 }, key: {} };
    case "video_answer":
      return { content: { prompt: "", max_seconds: 120 }, key: { rubric: [] } };
    case "audio_answer":
      return { content: { prompt: "", max_seconds: 90 }, key: { rubric: [] } };
    case "take_home":
      return { content: { prompt: "", deliverable: "both", max_mb: 10 }, key: { rubric } };
    default:
      return { content: { prompt: "" }, key: { rubric } };
  }
}

function Rubric({ value, onChange }: { value: any[]; onChange(v: any[]): void }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">Grading criteria (what a good answer shows)</p>
      {value.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_5rem_auto] gap-2">
          <Input
            aria-label={`Criterion ${i + 1}`}
            placeholder="For example: names the trade-offs"
            value={r.label}
            onChange={(e) =>
              onChange(value.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
            }
          />
          <Input
            aria-label="Points"
            type="number"
            min={0}
            max={100}
            value={r.points}
            onChange={(e) =>
              onChange(
                value.map((x, j) => (j === i ? { ...x, points: Number(e.target.value) } : x)),
              )
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove criterion"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onChange([...value, { label: "", points: 5, description: "" }])}
      >
        <Plus /> Add criterion
      </Button>
    </div>
  );
}

function Options({
  c,
  k,
  onC,
  onK,
  situational,
}: {
  c: any;
  k: any;
  onC(v: any): void;
  onK(v: any): void;
  situational: boolean;
}) {
  const opts: { id: string; text: string }[] = c.options;
  const set = (next: typeof opts) => onC({ ...c, options: next });
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">
        {situational ? "Responses and how well each one scores" : "Options (tick the correct ones)"}
      </p>
      {opts.map((o, i) => (
        <div key={o.id} className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-2">
          {situational ? (
            <span className="w-14 text-xs text-muted-foreground">0 to 100%</span>
          ) : null}
          {!situational && (
            <input
              type="checkbox"
              className="size-5"
              aria-label={`Option ${i + 1} is correct`}
              checked={(k.correct ?? []).includes(o.id)}
              onChange={(e) =>
                onK({
                  ...k,
                  correct: e.target.checked
                    ? [...(k.correct ?? []), o.id]
                    : (k.correct ?? []).filter((x: string) => x !== o.id),
                })
              }
            />
          )}
          <Input
            aria-label={`Option ${i + 1}`}
            value={o.text}
            onChange={(e) =>
              set(opts.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))
            }
          />
          {situational ? (
            <Input
              aria-label={`Score for option ${i + 1}`}
              className="w-20"
              type="number"
              min={0}
              max={100}
              value={k.scores?.[o.id] ?? 0}
              onChange={(e) =>
                onK({ ...k, scores: { ...k.scores, [o.id]: Number(e.target.value) } })
              }
            />
          ) : (
            <span />
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove option"
            disabled={opts.length <= 2}
            onClick={() => set(opts.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      {opts.length < 8 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            const id = letter(opts.length);
            set([...opts, { id, text: "" }]);
            if (situational) onK({ ...k, scores: { ...k.scores, [id]: 0 } });
          }}
        >
          <Plus /> Add option
        </Button>
      )}
      {situational && (
        <p className="text-xs text-muted-foreground">
          One response should score 100. Partial credit for the others.
        </p>
      )}
    </div>
  );
}

function Cases({
  label,
  value,
  onChange,
  hidden,
}: {
  label: string;
  value: any[];
  onChange(v: any[]): void;
  hidden: boolean;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">{label}</p>
      {value.map((t, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <textarea
            className={`${fieldCls} h-auto font-mono`}
            rows={2}
            aria-label={`${label} ${i + 1} input`}
            placeholder="input"
            value={t.input}
            onChange={(e) =>
              onChange(value.map((x, j) => (j === i ? { ...x, input: e.target.value } : x)))
            }
          />
          <textarea
            className={`${fieldCls} h-auto font-mono`}
            rows={2}
            aria-label={`${label} ${i + 1} expected output`}
            placeholder="expected output"
            value={t.expected}
            onChange={(e) =>
              onChange(value.map((x, j) => (j === i ? { ...x, expected: e.target.value } : x)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() =>
          onChange([
            ...value,
            hidden ? { input: "", expected: "", hidden: true } : { input: "", expected: "" },
          ])
        }
      >
        <Plus /> Add
      </Button>
    </div>
  );
}

export function QuestionEditor({
  open,
  onOpenChange,
  question,
}: {
  open: boolean;
  onOpenChange(v: boolean): void;
  question?: any;
}) {
  const qc = useQueryClient();
  const editing = !!question;
  const [type, setType] = useState<QuestionType>(question?.type ?? "mcq_single");
  const [title, setTitle] = useState<string>(question?.title ?? "");
  const [tags, setTags] = useState<string>((question?.tags ?? []).join(", "));
  const [difficulty, setDifficulty] = useState<string>(question?.difficulty ?? "medium");
  const [c, setC] = useState<any>(question?.content ?? blank("mcq_single").content);
  const [k, setK] = useState<any>(question?.answer_key ?? blank("mcq_single").key);
  const pick = (t: QuestionType) => {
    setType(t);
    const b = blank(t);
    setC(b.content);
    setK(b.key);
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title,
        tags: tags
          .split(",")
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean),
        difficulty,
        content: c,
        answer_key: k,
      };
      return editing
        ? app(`/assessments/questions/${question.id}`, { method: "PATCH", body })
        : app("/assessments/questions", { method: "POST", body: { type, ...body } });
    },
    onSuccess: () => {
      toast(editing ? "Question saved" : "Question added");
      void qc.invalidateQueries({ queryKey: ["assessments", "questions"] });
      onOpenChange(false);
    },
    onError: toastError,
  });
  const rubricTypes = [
    "long_answer",
    "case_study",
    "whiteboard",
    "figma_link",
    "take_home",
    "video_answer",
    "audio_answer",
    "coding",
    "short_answer",
  ];
  const hasRubric = rubricTypes.includes(type);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogTitle>{editing ? "Change question" : "New question"}</DialogTitle>
        <DialogDescription>
          {editing
            ? "Changing the content makes a new version. Tests already taken keep what the candidate saw."
            : "Pick a type, write the question and say what a good answer is."}
        </DialogDescription>
        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Type">
              <Select
                value={type}
                disabled={editing}
                onChange={(e) => pick(e.target.value as QuestionType)}
              >
                {QUESTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Difficulty">
              <Select value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </Select>
            </Field>
            <Field label="Tags" hint="Separate with commas">
              <Input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="sql, backend"
              />
            </Field>
          </div>
          <Field label="Short title (for you)">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </Field>
          {type === "situational" ? (
            <>
              <Field label="Scenario">
                <textarea
                  className={`${fieldCls} h-auto`}
                  rows={4}
                  value={c.scenario}
                  onChange={(e) => setC({ ...c, scenario: e.target.value })}
                />
              </Field>
              <Field label="Question">
                <Input value={c.prompt} onChange={(e) => setC({ ...c, prompt: e.target.value })} />
              </Field>
            </>
          ) : type === "typing" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Text to type" className="sm:col-span-3">
                <textarea
                  className={`${fieldCls} h-auto`}
                  rows={4}
                  value={c.passage}
                  onChange={(e) => setC({ ...c, passage: e.target.value })}
                />
              </Field>
              <Field label="Seconds">
                <Input
                  type="number"
                  min={10}
                  max={900}
                  value={c.seconds}
                  onChange={(e) => setC({ ...c, seconds: Number(e.target.value) })}
                />
              </Field>
              <Field label="Pass: words per minute">
                <Input
                  type="number"
                  min={0}
                  value={k.min_wpm}
                  onChange={(e) => setK({ ...k, min_wpm: Number(e.target.value) })}
                />
              </Field>
              <Field label="Pass: accuracy %">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={k.min_accuracy}
                  onChange={(e) => setK({ ...k, min_accuracy: Number(e.target.value) })}
                />
              </Field>
            </div>
          ) : (
            <Field label="Question text">
              <textarea
                className={`${fieldCls} h-auto`}
                rows={4}
                value={c.prompt}
                onChange={(e) => setC({ ...c, prompt: e.target.value })}
              />
            </Field>
          )}
          {type === "case_study" && (
            <Field label="Exhibit (data or background the candidate reads)">
              <textarea
                className={`${fieldCls} h-auto`}
                rows={4}
                value={c.exhibit}
                onChange={(e) => setC({ ...c, exhibit: e.target.value })}
              />
            </Field>
          )}
          {(type === "mcq_single" || type === "mcq_multiple" || type === "situational") && (
            <Options c={c} k={k} onC={setC} onK={setK} situational={type === "situational"} />
          )}
          {type === "short_answer" && (
            <Field
              label="Accepted answers (one per line, matched ignoring case)"
              hint="Leave empty to have AI suggest a grade that a person confirms."
            >
              <textarea
                className={`${fieldCls} h-auto`}
                rows={3}
                value={(k.accepted ?? []).join("\n")}
                onChange={(e) =>
                  setK({
                    ...k,
                    accepted: e.target.value
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          )}
          {type === "coding" && (
            <div className="space-y-4">
              <fieldset>
                <legend className="text-sm font-semibold">Languages the candidate may use</legend>
                <div className="mt-1 flex flex-wrap gap-2">
                  {CODE_LANGUAGES.map((l) => (
                    <label
                      key={l.key}
                      className="flex items-center gap-1 rounded-lg border border-input px-2 py-1 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={c.languages.includes(l.key)}
                        onChange={(e) =>
                          setC({
                            ...c,
                            languages: e.target.checked
                              ? [...c.languages, l.key]
                              : c.languages.filter((x: string) => x !== l.key),
                          })
                        }
                      />
                      {l.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Cases
                label="Examples the candidate sees"
                value={c.samples}
                onChange={(v) => setC({ ...c, samples: v })}
                hidden={false}
              />
              <Cases
                label="Hidden tests (the candidate only sees how many pass)"
                value={k.tests}
                onChange={(v) => setK({ ...k, tests: v })}
                hidden
              />
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Compare output">
                  <Select
                    value={k.compare}
                    onChange={(e) => setK({ ...k, compare: e.target.value })}
                  >
                    <option value="trim">Ignore spaces at line ends</option>
                    <option value="tokens">Ignore all spacing</option>
                    <option value="exact">Exact</option>
                  </Select>
                </Field>
                <Field label="Seconds per test">
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={c.cpu_seconds}
                    onChange={(e) => setC({ ...c, cpu_seconds: Number(e.target.value) })}
                  />
                </Field>
                <Field label="Memory (MB)">
                  <Input
                    type="number"
                    min={16}
                    max={512}
                    value={c.memory_mb}
                    onChange={(e) => setC({ ...c, memory_mb: Number(e.target.value) })}
                  />
                </Field>
              </div>
              <p className="text-xs text-muted-foreground">
                Code runs in a separate Judge0 sandbox. Without it, answers are saved and a person
                reads them.
              </p>
            </div>
          )}
          {type === "take_home" && (
            <Field label="What should they hand in">
              <Select
                value={c.deliverable}
                onChange={(e) => setC({ ...c, deliverable: e.target.value })}
              >
                <option value="both">A file or a link</option>
                <option value="file">A file</option>
                <option value="link">A link</option>
              </Select>
            </Field>
          )}
          {hasRubric && type !== "short_answer" && (
            <Rubric value={k.rubric ?? []} onChange={(v) => setK({ ...k, rubric: v })} />
          )}
          {type === "long_answer" || type === "case_study" ? (
            <Field label="Model answer (optional, helps the AI suggestion)">
              <textarea
                className={`${fieldCls} h-auto`}
                rows={3}
                value={k.model_answer ?? ""}
                onChange={(e) => setK({ ...k, model_answer: e.target.value })}
              />
            </Field>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => save.mutate()}
              disabled={save.isPending || title.trim().length < 2}
            >
              {save.isPending ? "Saving..." : "Save question"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
