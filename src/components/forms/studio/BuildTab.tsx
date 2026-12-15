/* eslint-disable @typescript-eslint/no-explicit-any */
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { allQuestions } from "@/lib/forms/logic";
import {
  MAPS_TO,
  QUESTION_LABELS,
  QUESTION_TYPES,
  type Ending,
  type FormDefinition,
  type Question,
  type QuestionType,
} from "@/lib/forms/types";
import { RuleEditor, type RefOption } from "./RuleEditor";

const area = "min-h-20 w-full rounded-lg border border-border bg-card p-2 text-sm";
const CHOICE: QuestionType[] = ["multiple_choice", "picture_choice", "dropdown", "ranking"];
let seq = 0;
const newId = (def: FormDefinition, prefix = "q") => {
  const used = new Set([...allQuestions(def).map((q) => q.id), ...def.endings.map((e) => e.id)]);
  let n = allQuestions(def).length + 1 + seq++;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
};

export function defaultQuestion(def: FormDefinition, type: QuestionType): Question {
  const q: any = {
    id: newId(def),
    type,
    title: type === "statement" ? "A message for the person" : "New question",
    required: false,
    jumps: [],
  };
  if (
    type === "multiple_choice" ||
    type === "picture_choice" ||
    type === "dropdown" ||
    type === "ranking"
  )
    q.options = [1, 2, 3].map((n) => ({ id: `o${n}`, label: `Option ${n}` }));
  if (type === "opinion_scale") q.steps = 5;
  if (type === "rating") q.steps = 5;
  if (type === "matrix") {
    q.rows = [
      { id: "r1", label: "Row 1" },
      { id: "r2", label: "Row 2" },
    ];
    q.columns = [
      { id: "c1", label: "Poor" },
      { id: "c2", label: "Good" },
    ];
  }
  if (type === "legal") {
    q.consent = {
      purpose: "processing",
      text: "I agree that my answers are kept to consider me for this role.",
    };
    q.required = true;
  }
  if (type === "contact") q.parts = ["first_name", "last_name", "email", "phone"];
  if (type === "file_upload") Object.assign(q, { maxMb: 10, maxFiles: 1 });
  if (type === "video_answer" || type === "audio_answer") q.maxSeconds = 60;
  if (type === "booking")
    q.booking = { interviewerIds: [], durationMin: 30, type: "video", daysAhead: 14 };
  if (type === "group") {
    q.title = "A group of questions";
    q.children = [];
  }
  return q;
}

export function BuildTab({
  def,
  setDef,
  interviewers,
}: {
  def: FormDefinition;
  setDef(fn: (d: FormDefinition) => void): void;
  interviewers: { id: string; name: string }[];
}) {
  const [sel, setSel] = useState<string>(def.questions[0]?.id ?? "");
  const [adding, setAdding] = useState<QuestionType>("short_text");
  const top = def.questions;
  const all = useMemo(() => allQuestions(def), [def]);
  const cur = all.find((q) => q.id === sel);
  const parent = top.find((q) => q.children?.some((c) => c.id === sel));
  const list = parent ? parent.children! : top;
  const at = list.findIndex((q) => q.id === sel);
  const mut = (fn: (q: any) => void) =>
    setDef((d) => {
      const q = allQuestions(d).find((x) => x.id === sel);
      if (q) fn(q);
    });
  const move = (dir: number) =>
    setDef((d) => {
      const l =
        d.questions.find((x) => x.children?.some((c) => c.id === sel))?.children ?? d.questions;
      const i = l.findIndex((q) => q.id === sel);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= l.length) return;
      [l[i], l[j]] = [l[j], l[i]];
    });
  const remove = () => {
    setDef((d) => {
      const l =
        d.questions.find((x) => x.children?.some((c) => c.id === sel))?.children ?? d.questions;
      const i = l.findIndex((q) => q.id === sel);
      if (i >= 0 && (l !== d.questions || l.length > 1)) l.splice(i, 1);
    });
    setSel(top.find((q) => q.id !== sel)?.id ?? "");
  };
  const dup = () =>
    setDef((d) => {
      const l =
        d.questions.find((x) => x.children?.some((c) => c.id === sel))?.children ?? d.questions;
      const i = l.findIndex((q) => q.id === sel);
      if (i < 0) return;
      const c = structuredClone(l[i]);
      c.id = newId(d);
      c.jumps = [];
      l.splice(i + 1, 0, c);
      setSel(c.id);
    });
  const add = () =>
    setDef((d) => {
      const q = defaultQuestion(d, adding);
      if (parent) d.questions.find((x) => x.id === parent.id)!.children!.push(q);
      else d.questions.splice(Math.max(0, at + 1) || d.questions.length, 0, q);
      setSel(q.id);
    });
  const before = (id: string): RefOption[] => {
    const i = top.findIndex((q) => q.id === id || q.children?.some((c) => c.id === id));
    const qs = all.filter((q) => {
      const ti = top.findIndex((t) => t.id === q.id || t.children?.some((c) => c.id === q.id));
      return ti <= i && q.id !== id && q.type !== "statement" && q.type !== "group";
    });
    return [
      ...qs.map((q) => ({ value: q.id, label: q.title.slice(0, 40) || q.id })),
      { value: "score", label: "Score" },
      { value: "knockouts", label: "Knock-out flags" },
      ...def.hiddenFields.map((h) => ({ value: `hidden.${h}`, label: `URL: ${h}` })),
      ...def.variables.map((v) => ({ value: `var.${v.id}`, label: `Variable: ${v.name}` })),
    ];
  };
  const allRefs: RefOption[] = [
    ...all
      .filter((q) => q.type !== "statement" && q.type !== "group")
      .map((q) => ({ value: q.id, label: q.title.slice(0, 40) || q.id })),
    { value: "score", label: "Score" },
    { value: "knockouts", label: "Knock-out flags" },
    ...def.hiddenFields.map((h) => ({ value: `hidden.${h}`, label: `URL: ${h}` })),
    ...def.variables.map((v) => ({ value: `var.${v.id}`, label: `Variable: ${v.name}` })),
  ];
  const optText = (cur?.options ?? [])
    .map(
      (o) =>
        `${o.label}${o.score !== undefined ? ` | ${o.score}` : ""}${o.correct ? " | correct" : ""}`,
    )
    .join("\n");
  const parseOpts = (s: string) =>
    s
      .split("\n")
      .filter((l) => l.trim())
      .map((l, i) => {
        const [label, ...rest] = l.split("|").map((x) => x.trim());
        const score = rest.find((r) => r !== "" && Number.isFinite(Number(r)));
        return {
          id: cur?.options?.[i]?.id ?? `o${i + 1}`,
          label,
          ...(score !== undefined ? { score: Number(score) } : {}),
          ...(rest.includes("correct") ? { correct: true } : {}),
          ...(cur?.options?.[i]?.image ? { image: cur.options[i].image } : {}),
        };
      });
  const jumpTargets = [
    ...top
      .slice(top.findIndex((q) => q.id === (parent?.id ?? sel)) + 1)
      .map((q) => ({ value: q.id, label: q.title.slice(0, 40) || q.id })),
    ...def.endings.map((e) => ({ value: `end:${e.id}`, label: `Ending: ${e.title}` })),
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
      <aside aria-label="Questions" className="space-y-2">
        <div className="rounded-xl border border-border bg-card p-2">
          <button
            type="button"
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${sel === "__welcome" ? "bg-accent font-semibold" : ""}`}
            onClick={() => setSel("__welcome")}
          >
            Welcome screen
          </button>
          <ol className="my-1">
            {top.map((q, i) => (
              <li key={q.id}>
                <button
                  type="button"
                  aria-current={sel === q.id}
                  className={`block w-full truncate rounded-lg px-3 py-2 text-left text-sm ${sel === q.id ? "bg-accent font-semibold" : "hover:bg-accent/50"}`}
                  onClick={() => setSel(q.id)}
                >
                  {i + 1}. {q.title || QUESTION_LABELS[q.type]}{" "}
                  <span className="text-xs text-muted-foreground">({QUESTION_LABELS[q.type]})</span>
                </button>
                {q.children?.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-current={sel === c.id}
                    className={`ml-5 block w-[calc(100%-1.25rem)] truncate rounded-lg px-3 py-1.5 text-left text-xs ${sel === c.id ? "bg-accent font-semibold" : "hover:bg-accent/50"}`}
                    onClick={() => setSel(c.id)}
                  >
                    {c.title || QUESTION_LABELS[c.type]}
                  </button>
                ))}
              </li>
            ))}
          </ol>
          {def.endings.map((e) => (
            <button
              key={e.id}
              type="button"
              className={`block w-full truncate rounded-lg px-3 py-2 text-left text-sm ${sel === `end:${e.id}` ? "bg-accent font-semibold" : "hover:bg-accent/50"}`}
              onClick={() => setSel(`end:${e.id}`)}
            >
              Ending: {e.title}
            </button>
          ))}
          <button
            type="button"
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${sel === "__logic" ? "bg-accent font-semibold" : "hover:bg-accent/50"}`}
            onClick={() => setSel("__logic")}
          >
            Variables and calculator
          </button>
        </div>
        <div className="flex gap-2">
          <Select
            aria-label="Question type"
            value={adding}
            onChange={(e) => setAdding(e.target.value as QuestionType)}
          >
            {QUESTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {QUESTION_LABELS[t]}
              </option>
            ))}
          </Select>
          <Button onClick={add}>
            <Plus /> Add
          </Button>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            setDef((d) => {
              const e: Ending = {
                id: newId(d, "end"),
                title: "New ending",
                message: "",
                kind: "normal",
              } as Ending;
              d.endings.push(e);
              setSel(`end:${e.id}`);
            })
          }
        >
          Add an ending
        </Button>
      </aside>
      <section className="space-y-4 rounded-xl border border-border bg-card p-4" aria-label="Edit">
        {sel === "__welcome" && (
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">Welcome screen</h2>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={def.welcome.enabled}
                onChange={(e) =>
                  setDef((d) => {
                    d.welcome.enabled = e.target.checked;
                  })
                }
              />{" "}
              Show a welcome screen
            </label>
            <Field label="Title">
              <Input
                value={def.welcome.title}
                onChange={(e) =>
                  setDef((d) => {
                    d.welcome.title = e.target.value;
                  })
                }
              />
            </Field>
            <Field label="Message">
              <textarea
                className={area}
                value={def.welcome.message}
                onChange={(e) =>
                  setDef((d) => {
                    d.welcome.message = e.target.value;
                  })
                }
              />
            </Field>
            <Field label="Button">
              <Input
                value={def.welcome.buttonLabel}
                onChange={(e) =>
                  setDef((d) => {
                    d.welcome.buttonLabel = e.target.value;
                  })
                }
              />
            </Field>
            <Field label="Privacy note under the form">
              <Input
                value={def.privacyNote ?? ""}
                onChange={(e) =>
                  setDef((d) => {
                    d.privacyNote = e.target.value || undefined;
                  })
                }
              />
            </Field>
            <p className="text-sm text-muted-foreground">
              Use {"{{name}}"}, {"{{hidden.source}}"} or a question id like {"{{q1}}"} in any text
              to recall an earlier answer.
            </p>
          </div>
        )}
        {sel.startsWith("end:") &&
          (() => {
            const e = def.endings.find((x) => `end:${x.id}` === sel);
            if (!e) return null;
            const set = (fn: (e: any) => void) =>
              setDef((d) => fn(d.endings.find((x) => x.id === e.id)));
            return (
              <div className="space-y-3">
                <h2 className="text-lg font-semibold">Ending</h2>
                <Field label="Title">
                  <Input
                    value={e.title}
                    onChange={(x) =>
                      set((v) => {
                        v.title = x.target.value;
                      })
                    }
                  />
                </Field>
                <Field label="Message">
                  <textarea
                    className={area}
                    value={e.message}
                    onChange={(x) =>
                      set((v) => {
                        v.message = x.target.value;
                      })
                    }
                  />
                </Field>
                <Field label="Button text (when a link is set)">
                  <Input
                    value={e.buttonLabel ?? ""}
                    onChange={(x) =>
                      set((v) => {
                        v.buttonLabel = x.target.value || undefined;
                      })
                    }
                  />
                </Field>
                <Field label="Link to open after (https)">
                  <Input
                    value={e.redirectUrl ?? ""}
                    onChange={(x) =>
                      set((v) => {
                        v.redirectUrl = x.target.value || undefined;
                      })
                    }
                  />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={!!e.showScore}
                    onChange={(x) =>
                      set((v) => {
                        v.showScore = x.target.checked;
                      })
                    }
                  />{" "}
                  Show the score on this ending
                </label>
                <Field label="Type">
                  <Select
                    value={e.kind}
                    onChange={(x) =>
                      set((v) => {
                        v.kind = x.target.value;
                      })
                    }
                  >
                    <option value="normal">Normal</option>
                    <option value="quiz">Quiz result</option>
                    <option value="knockout">
                      Knock-out (only flags; never tell the person they failed)
                    </option>
                  </Select>
                </Field>
                <div>
                  <p className="mb-1 text-sm font-semibold">
                    Show this ending when (empty = default ending)
                  </p>
                  <RuleEditor
                    value={e.when}
                    onChange={(c) =>
                      set((v) => {
                        v.when = c;
                      })
                    }
                    refs={allRefs}
                  />
                </div>
                {def.endings.length > 1 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setDef((d) => {
                        d.endings = d.endings.filter((x) => x.id !== e.id);
                      });
                      setSel(top[0]?.id ?? "");
                    }}
                  >
                    <Trash2 /> Delete ending
                  </Button>
                )}
              </div>
            );
          })()}
        {sel === "__logic" && (
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">Variables and calculator</h2>
            <p className="text-sm text-muted-foreground">
              Every option score, quiz point and number weight adds to <strong>Score</strong>.
              Variables are extra numbers you change with steps, for example +2 when an answer
              matches.
            </p>
            {def.variables.map((v, i) => (
              <div key={v.id} className="flex items-center gap-2">
                <Input
                  value={v.name}
                  onChange={(e) =>
                    setDef((d) => {
                      d.variables[i].name = e.target.value;
                    })
                  }
                />
                <Input
                  type="number"
                  className="w-24"
                  value={v.initial}
                  onChange={(e) =>
                    setDef((d) => {
                      d.variables[i].initial = Number(e.target.value);
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setDef((d) => {
                      d.variables.splice(i, 1);
                    })
                  }
                >
                  Remove
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setDef((d) => {
                  d.variables.push({ id: newId(d, "v"), name: "Variable", initial: 0 });
                })
              }
            >
              Add a variable
            </Button>
            {def.calc.map((c, i) => (
              <div key={i} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm">After</span>
                  <Select
                    aria-label="After question"
                    value={c.after ?? ""}
                    onChange={(e) =>
                      setDef((d) => {
                        d.calc[i].after = e.target.value || undefined;
                      })
                    }
                  >
                    <option value="">-</option>
                    {all.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.title.slice(0, 40) || q.id}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Variable"
                    value={c.variable}
                    onChange={(e) =>
                      setDef((d) => {
                        d.calc[i].variable = e.target.value;
                      })
                    }
                  >
                    {def.variables.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Operation"
                    value={c.op}
                    onChange={(e) =>
                      setDef((d) => {
                        d.calc[i].op = e.target.value as never;
                      })
                    }
                  >
                    <option value="set">set to</option>
                    <option value="add">add</option>
                    <option value="subtract">subtract</option>
                    <option value="multiply">multiply by</option>
                  </Select>
                  <Input
                    type="number"
                    className="w-24"
                    aria-label="Amount"
                    value={typeof c.value === "number" ? c.value : 0}
                    onChange={(e) =>
                      setDef((d) => {
                        d.calc[i].value = Number(e.target.value);
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setDef((d) => {
                        d.calc.splice(i, 1);
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
                <RuleEditor
                  label="Only when"
                  value={c.when}
                  onChange={(w) =>
                    setDef((d) => {
                      d.calc[i].when = w;
                    })
                  }
                  refs={allRefs}
                />
              </div>
            ))}
            {!!def.variables.length && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setDef((d) => {
                    d.calc.push({
                      after: all[0]?.id,
                      variable: d.variables[0].id,
                      op: "add",
                      value: 1,
                    });
                  })
                }
              >
                Add a calculator step
              </Button>
            )}
          </div>
        )}
        {cur && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{QUESTION_LABELS[cur.type]}</h2>
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Move up"
                  disabled={at <= 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Move down"
                  disabled={at >= list.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowDown />
                </Button>
                <Button variant="ghost" size="sm" aria-label="Duplicate" onClick={dup}>
                  <Copy />
                </Button>
                <Button variant="ghost" size="sm" aria-label="Delete" onClick={remove}>
                  <Trash2 />
                </Button>
              </div>
            </div>
            <Field label="Question">
              <Input
                value={cur.title}
                onChange={(e) =>
                  mut((q) => {
                    q.title = e.target.value;
                  })
                }
              />
            </Field>
            <Field label="Help text (optional)">
              <Input
                value={cur.description ?? ""}
                onChange={(e) =>
                  mut((q) => {
                    q.description = e.target.value || undefined;
                  })
                }
              />
            </Field>
            {cur.type !== "statement" && cur.type !== "group" && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={cur.required}
                  onChange={(e) =>
                    mut((q) => {
                      q.required = e.target.checked;
                    })
                  }
                />{" "}
                Required
              </label>
            )}
            {CHOICE.includes(cur.type) && (
              <Field label="Options, one per line. Add | score and | correct if you want them scored.">
                <textarea
                  className={area}
                  value={optText}
                  onChange={(e) =>
                    mut((q) => {
                      q.options = parseOpts(e.target.value);
                    })
                  }
                />
              </Field>
            )}
            {cur.type === "picture_choice" && (
              <Field label="Picture addresses (https), one per line in the same order">
                <textarea
                  className={area}
                  value={(cur.options ?? []).map((o) => o.image ?? "").join("\n")}
                  onChange={(e) =>
                    mut((q) => {
                      const urls = e.target.value.split("\n");
                      q.options = (q.options ?? []).map((o: any, i: number) => ({
                        ...o,
                        image: urls[i]?.trim() || undefined,
                      }));
                    })
                  }
                />
              </Field>
            )}
            {(cur.type === "multiple_choice" || cur.type === "picture_choice") && (
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  Pick up to{" "}
                  <Input
                    type="number"
                    className="w-20"
                    min={1}
                    value={cur.maxChoices ?? 1}
                    onChange={(e) =>
                      mut((q) => {
                        q.maxChoices = Math.max(1, Number(e.target.value));
                      })
                    }
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!cur.allowOther}
                    onChange={(e) =>
                      mut((q) => {
                        q.allowOther = e.target.checked;
                      })
                    }
                  />{" "}
                  Allow "Other"
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!cur.randomize}
                    onChange={(e) =>
                      mut((q) => {
                        q.randomize = e.target.checked;
                      })
                    }
                  />{" "}
                  Shuffle options
                </label>
              </div>
            )}
            {cur.type === "yes_no" && (
              <p className="text-sm text-muted-foreground">
                Score yes or no with the knock-out and scoring sections below.
              </p>
            )}
            {(cur.type === "opinion_scale" || cur.type === "rating") && (
              <div className="flex flex-wrap gap-3">
                <Field label="Steps">
                  <Input
                    type="number"
                    className="w-24"
                    min={3}
                    max={cur.type === "rating" ? 10 : 11}
                    value={cur.steps ?? 5}
                    onChange={(e) =>
                      mut((q) => {
                        q.steps = Number(e.target.value);
                      })
                    }
                  />
                </Field>
                {cur.type === "opinion_scale" && (
                  <label className="flex items-center gap-2 self-end text-sm">
                    <input
                      type="checkbox"
                      checked={cur.startAtOne !== false}
                      onChange={(e) =>
                        mut((q) => {
                          q.startAtOne = e.target.checked;
                        })
                      }
                    />{" "}
                    Start at 1 (not 0)
                  </label>
                )}
              </div>
            )}
            {(cur.type === "opinion_scale" || cur.type === "nps") && (
              <div className="grid grid-cols-3 gap-2">
                {(["left", "center", "right"] as const).map((k) => (
                  <Field key={k} label={`Label ${k}`}>
                    <Input
                      value={cur.labels?.[k] ?? ""}
                      onChange={(e) =>
                        mut((q) => {
                          q.labels = { ...(q.labels ?? {}), [k]: e.target.value || undefined };
                        })
                      }
                    />
                  </Field>
                ))}
              </div>
            )}
            {cur.type === "matrix" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Rows, one per line">
                  <textarea
                    className={area}
                    value={(cur.rows ?? []).map((r) => r.label).join("\n")}
                    onChange={(e) =>
                      mut((q) => {
                        q.rows = e.target.value
                          .split("\n")
                          .filter((l) => l.trim())
                          .map((label, i) => ({ id: q.rows?.[i]?.id ?? `r${i + 1}`, label }));
                      })
                    }
                  />
                </Field>
                <Field label="Columns, one per line">
                  <textarea
                    className={area}
                    value={(cur.columns ?? []).map((r) => r.label).join("\n")}
                    onChange={(e) =>
                      mut((q) => {
                        q.columns = e.target.value
                          .split("\n")
                          .filter((l) => l.trim())
                          .map((label, i) => ({ id: q.columns?.[i]?.id ?? `c${i + 1}`, label }));
                      })
                    }
                  />
                </Field>
              </div>
            )}
            {cur.type === "number" && (
              <div className="flex gap-3">
                <Field label="Smallest">
                  <Input
                    type="number"
                    className="w-28"
                    value={cur.min ?? ""}
                    onChange={(e) =>
                      mut((q) => {
                        q.min = e.target.value === "" ? undefined : Number(e.target.value);
                      })
                    }
                  />
                </Field>
                <Field label="Largest">
                  <Input
                    type="number"
                    className="w-28"
                    value={cur.max ?? ""}
                    onChange={(e) =>
                      mut((q) => {
                        q.max = e.target.value === "" ? undefined : Number(e.target.value);
                      })
                    }
                  />
                </Field>
              </div>
            )}
            {cur.type === "file_upload" && (
              <div className="flex flex-wrap gap-3">
                <Field label="Allowed types, comma separated">
                  <Input
                    value={(cur.accept ?? []).join(", ")}
                    onChange={(e) =>
                      mut((q) => {
                        q.accept = e.target.value
                          .split(",")
                          .map((x: string) => x.trim())
                          .filter(Boolean);
                      })
                    }
                    placeholder="pdf, docx, image"
                  />
                </Field>
                <Field label="Largest file (MB)">
                  <Input
                    type="number"
                    className="w-24"
                    value={cur.maxMb ?? 10}
                    onChange={(e) =>
                      mut((q) => {
                        q.maxMb = Number(e.target.value);
                      })
                    }
                  />
                </Field>
                <Field label="How many files">
                  <Input
                    type="number"
                    className="w-24"
                    value={cur.maxFiles ?? 1}
                    onChange={(e) =>
                      mut((q) => {
                        q.maxFiles = Number(e.target.value);
                      })
                    }
                  />
                </Field>
              </div>
            )}
            {(cur.type === "video_answer" || cur.type === "audio_answer") && (
              <Field label="Longest recording (seconds)">
                <Input
                  type="number"
                  className="w-28"
                  value={cur.maxSeconds ?? 60}
                  onChange={(e) =>
                    mut((q) => {
                      q.maxSeconds = Number(e.target.value);
                    })
                  }
                />
              </Field>
            )}
            {cur.type === "legal" && (
              <div className="space-y-3">
                <Field label="What the tick means">
                  <textarea
                    className={area}
                    value={cur.consent?.text ?? ""}
                    onChange={(e) =>
                      mut((q) => {
                        q.consent = {
                          ...(q.consent ?? { purpose: "processing" }),
                          text: e.target.value,
                        };
                      })
                    }
                  />
                </Field>
                <Field label="Purpose">
                  <Select
                    value={cur.consent?.purpose ?? "processing"}
                    onChange={(e) =>
                      mut((q) => {
                        q.consent = { ...(q.consent ?? { text: "" }), purpose: e.target.value };
                      })
                    }
                  >
                    <option value="processing">
                      Keep my details for this role (needed to create a candidate)
                    </option>
                    <option value="talent_pool">Keep me in the talent pool</option>
                    <option value="whatsapp">WhatsApp updates</option>
                    <option value="terms">Terms</option>
                  </Select>
                </Field>
              </div>
            )}
            {cur.type === "contact" && (
              <Field label="Parts to ask">
                <div className="flex flex-wrap gap-3 text-sm">
                  {["first_name", "last_name", "email", "phone", "company"].map((p) => (
                    <label key={p} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={(cur.parts ?? []).includes(p)}
                        onChange={(e) =>
                          mut((q) => {
                            const s = new Set(q.parts ?? []);
                            if (e.target.checked) s.add(p);
                            else s.delete(p);
                            q.parts = [
                              "first_name",
                              "last_name",
                              "email",
                              "phone",
                              "company",
                            ].filter((x) => s.has(x));
                          })
                        }
                      />{" "}
                      {p.replace("_", " ")}
                    </label>
                  ))}
                </div>
              </Field>
            )}
            {cur.type === "booking" && cur.booking && (
              <div className="space-y-3">
                <Field label="Who takes the call">
                  <div className="flex flex-wrap gap-3 text-sm">
                    {interviewers.map((u) => (
                      <label key={u.id} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={cur.booking!.interviewerIds.includes(u.id)}
                          onChange={(e) =>
                            mut((q) => {
                              const s = new Set(q.booking.interviewerIds);
                              if (e.target.checked) s.add(u.id);
                              else s.delete(u.id);
                              q.booking.interviewerIds = [...s];
                            })
                          }
                        />{" "}
                        {u.name}
                      </label>
                    ))}
                  </div>
                </Field>
                <div className="flex gap-3">
                  <Field label="Minutes">
                    <Input
                      type="number"
                      className="w-24"
                      value={cur.booking.durationMin}
                      onChange={(e) =>
                        mut((q) => {
                          q.booking.durationMin = Number(e.target.value);
                        })
                      }
                    />
                  </Field>
                  <Field label="Days ahead">
                    <Input
                      type="number"
                      className="w-24"
                      value={cur.booking.daysAhead}
                      onChange={(e) =>
                        mut((q) => {
                          q.booking.daysAhead = Number(e.target.value);
                        })
                      }
                    />
                  </Field>
                </div>
                <p className="text-sm text-muted-foreground">
                  Times come from the interview slot engine: only free times, never who is free.
                </p>
              </div>
            )}
            {cur.type === "statement" && (
              <Field label="Button text">
                <Input
                  value={cur.buttonLabel ?? ""}
                  onChange={(e) =>
                    mut((q) => {
                      q.buttonLabel = e.target.value || undefined;
                    })
                  }
                />
              </Field>
            )}
            {cur.type === "linkedin_import" && (
              <p className="text-sm text-muted-foreground">
                Asks for a LinkedIn profile link. Needs FORMS_LINKEDIN_IMPORT=on on the server.
                Nothing is scraped.
              </p>
            )}
            {cur.type !== "statement" && cur.type !== "group" && (
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-sm font-semibold">
                  Where the answer goes, scoring and knock-out
                </summary>
                <div className="mt-3 space-y-3">
                  <Field label="Fills this candidate field">
                    <Select
                      value={cur.mapsTo ?? ""}
                      onChange={(e) =>
                        mut((q) => {
                          q.mapsTo = e.target.value || undefined;
                        })
                      }
                    >
                      <option value="">Keep with the answers only</option>
                      {MAPS_TO.map((m) => (
                        <option key={m} value={m}>
                          {m.replace(/_/g, " ")}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="flex gap-3">
                    <Field label="Quiz points when correct">
                      <Input
                        type="number"
                        className="w-28"
                        value={cur.points ?? ""}
                        onChange={(e) =>
                          mut((q) => {
                            q.points = e.target.value === "" ? undefined : Number(e.target.value);
                          })
                        }
                      />
                    </Field>
                    <Field label="Weight of a number answer">
                      <Input
                        type="number"
                        className="w-28"
                        value={cur.weight ?? ""}
                        onChange={(e) =>
                          mut((q) => {
                            q.weight = e.target.value === "" ? undefined : Number(e.target.value);
                          })
                        }
                      />
                    </Field>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={!!cur.knockout}
                      onChange={(e) =>
                        mut((q) => {
                          q.knockout = e.target.checked
                            ? {
                                op: q.type === "number" ? "gte" : "equals",
                                value: q.type === "yes_no" ? "yes" : "",
                              }
                            : undefined;
                        })
                      }
                    />{" "}
                    Knock-out question: flag the application when the answer is not as expected
                  </label>
                  {cur.knockout && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        aria-label="Knock-out test"
                        value={cur.knockout.op}
                        onChange={(e) =>
                          mut((q) => {
                            q.knockout.op = e.target.value;
                          })
                        }
                      >
                        <option value="equals">passes when equal to</option>
                        <option value="in">passes when one of</option>
                        <option value="gte">passes when at least</option>
                        <option value="lte">passes when at most</option>
                        <option value="contains">passes when it contains</option>
                        <option value="not_empty">passes when answered</option>
                      </Select>
                      <Input
                        aria-label="Expected"
                        className="w-40"
                        value={
                          Array.isArray(cur.knockout.value)
                            ? cur.knockout.value.join(", ")
                            : String(cur.knockout.value ?? "")
                        }
                        onChange={(e) =>
                          mut((q) => {
                            const v = e.target.value;
                            q.knockout.value =
                              q.knockout.op === "in"
                                ? v.split(",").map((x: string) => x.trim())
                                : ["gte", "lte"].includes(q.knockout.op)
                                  ? Number(v)
                                  : v;
                          })
                        }
                      />
                      <p className="w-full text-sm text-muted-foreground">
                        Flags only. A person decides; the candidate is never told pass or fail. For
                        choices use the option id (o1, o2) or yes / no.
                      </p>
                    </div>
                  )}
                </div>
              </details>
            )}
            <details className="rounded-lg border border-border p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Logic: show or hide, required rule, jumps
              </summary>
              <div className="mt-3 space-y-4">
                <div>
                  <p className="mb-1 text-sm font-semibold">Show only when (empty = always)</p>
                  <RuleEditor
                    value={cur.showIf}
                    onChange={(c) =>
                      mut((q) => {
                        q.showIf = c;
                      })
                    }
                    refs={before(cur.id)}
                  />
                </div>
                <div>
                  <p className="mb-1 text-sm font-semibold">Required when</p>
                  <RuleEditor
                    value={cur.requiredIf}
                    onChange={(c) =>
                      mut((q) => {
                        q.requiredIf = c;
                      })
                    }
                    refs={before(cur.id)}
                  />
                </div>
                {!parent && (
                  <div>
                    <p className="mb-1 text-sm font-semibold">
                      After this question, jump to (first rule that matches wins; jumps go forward
                      only)
                    </p>
                    {(cur.jumps ?? []).map((j, i) => (
                      <div key={i} className="mb-3 space-y-2 rounded-lg border border-border p-2">
                        <RuleEditor
                          value={j.when}
                          onChange={(c) =>
                            mut((q) => {
                              if (c) q.jumps[i].when = c;
                              else q.jumps.splice(i, 1);
                            })
                          }
                          refs={[...before(cur.id), { value: cur.id, label: "This question" }]}
                          label="When"
                        />
                        <Select
                          aria-label="Jump to"
                          value={j.to}
                          onChange={(e) =>
                            mut((q) => {
                              q.jumps[i].to = e.target.value;
                            })
                          }
                        >
                          {jumpTargets.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </Select>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            mut((q) => {
                              q.jumps.splice(i, 1);
                            })
                          }
                        >
                          Remove jump
                        </Button>
                      </div>
                    ))}
                    {jumpTargets.length > 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          mut((q) => {
                            q.jumps.push({
                              when: { ref: cur.id, op: "not_empty" },
                              to: jumpTargets[0].value,
                            });
                          })
                        }
                      >
                        Add a jump
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </details>
          </div>
        )}
      </section>
    </div>
  );
}
