/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LANGUAGE_NAMES, translationKeys } from "@/lib/forms/i18n";
import { PRESETS, resolveTheme, themeWarnings } from "@/lib/forms/theme";
import { THEME_PRESETS, type FormDefinition } from "@/lib/forms/types";

const area = "min-h-24 w-full rounded-lg border border-border bg-card p-2 font-mono text-xs";

export function DesignTab({
  def,
  setDef,
  cssRemoved,
}: {
  def: FormDefinition;
  setDef(fn: (d: FormDefinition) => void): void;
  cssRemoved: string[];
}) {
  const t = def.theme;
  const r = resolveTheme(t);
  const warn = themeWarnings(t);
  const [lang, setLang] = useState(def.languages.find((l) => l !== def.defaultLanguage) ?? "");
  const keys = translationKeys(def);
  const addLang = (l: string) =>
    setDef((d) => {
      if (!d.languages.includes(l)) d.languages.push(l);
      d.translations[l] ??= {};
    });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">Look</h2>
        <Field label="Layout">
          <Select
            value={def.layout}
            onChange={(e) =>
              setDef((d) => {
                d.layout = e.target.value as never;
              })
            }
          >
            <option value="one_per_page">One question at a time</option>
            <option value="all_on_one">All questions on one page</option>
          </Select>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={def.progressBar}
            onChange={(e) =>
              setDef((d) => {
                d.progressBar = e.target.checked;
              })
            }
          />{" "}
          Progress bar
        </label>
        <Field label="Theme">
          <Select
            value={t.preset}
            onChange={(e) =>
              setDef((d) => {
                d.theme = {
                  ...d.theme,
                  preset: e.target.value as never,
                  primary: undefined,
                  background: undefined,
                  text: undefined,
                };
              })
            }
          >
            {THEME_PRESETS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          {(
            [
              ["primary", "Button colour"],
              ["background", "Background"],
              ["text", "Text"],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <input
                type="color"
                aria-label={label}
                className="h-10 w-full rounded border border-border"
                value={(t as any)[k] ?? (PRESETS[t.preset] as any)[k]}
                onChange={(e) =>
                  setDef((d) => {
                    (d.theme as any)[k] = e.target.value;
                  })
                }
              />
            </Field>
          ))}
        </div>
        {warn.map((w) => (
          <p key={w} className="text-sm text-amber-700" role="alert">
            {w}
          </p>
        ))}
        {!warn.length && (
          <p className="text-sm text-muted-foreground">
            These colours pass WCAG AA (text {r.text} on {r.background}).
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Font">
            <Select
              value={t.font}
              onChange={(e) =>
                setDef((d) => {
                  d.theme.font = e.target.value as never;
                })
              }
            >
              <option value="system">System</option>
              <option value="serif">Serif</option>
              <option value="rounded">Rounded</option>
              <option value="mono">Mono</option>
            </Select>
          </Field>
          <Field label="Corner radius">
            <Input
              type="number"
              min={0}
              max={24}
              value={t.radius}
              onChange={(e) =>
                setDef((d) => {
                  d.theme.radius = Number(e.target.value);
                })
              }
            />
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          Fonts are system fonts, so the page loads fast and sends nothing to third parties.
        </p>
        {(
          [
            ["logoUrl", "Logo (https address)"],
            ["backgroundImage", "Background image (https)"],
            ["backgroundVideo", "Background video (https, muted loop)"],
          ] as const
        ).map(([k, label]) => (
          <Field key={k} label={label}>
            <Input
              value={(t as any)[k] ?? ""}
              onChange={(e) =>
                setDef((d) => {
                  (d.theme as any)[k] = e.target.value || undefined;
                })
              }
              placeholder="https://"
            />
          </Field>
        ))}
        <Field label="Custom CSS (sandboxed: only styles the form; no images, fonts or imports)">
          <textarea
            className={area}
            value={t.customCss ?? ""}
            onChange={(e) =>
              setDef((d) => {
                d.theme.customCss = e.target.value || undefined;
              })
            }
            placeholder=".mf-title { letter-spacing: .01em; }"
          />
        </Field>
        {cssRemoved.length > 0 && (
          <p className="text-sm text-amber-700">Removed for safety: {cssRemoved.join(", ")}</p>
        )}
      </section>
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">URL values kept as hidden fields</h2>
        <Input
          aria-label="Hidden fields"
          value={def.hiddenFields.join(", ")}
          onChange={(e) =>
            setDef((d) => {
              d.hiddenFields = e.target.value
                .split(",")
                .map((x) => x.trim().toLowerCase())
                .filter((x) => /^[a-z][a-z0-9_]{0,29}$/.test(x));
            })
          }
        />
        <p className="text-sm text-muted-foreground">
          source, campaign, job and referrer set where the candidate came from. Add your own names;
          use them in rules and as {"{{hidden.name}}"}.
        </p>
        <h2 className="pt-2 text-lg font-semibold">Languages</h2>
        <div className="flex flex-wrap gap-2">
          {Object.entries(LANGUAGE_NAMES)
            .filter(([l]) => !def.languages.includes(l))
            .map(([l, n]) => (
              <Button
                key={l}
                variant="outline"
                size="sm"
                onClick={() => {
                  addLang(l);
                  setLang(l);
                }}
              >
                + {n}
              </Button>
            ))}
        </div>
        <Field label="Default language">
          <Select
            value={def.defaultLanguage}
            onChange={(e) =>
              setDef((d) => {
                d.defaultLanguage = e.target.value;
              })
            }
          >
            {def.languages.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_NAMES[l] ?? l}
              </option>
            ))}
          </Select>
        </Field>
        <p className="text-sm text-muted-foreground">
          Visitors get the language of their browser when you have it, or they can switch. Button
          words come built in for English and Hindi.
        </p>
        {def.languages.length > 1 && (
          <>
            <Field label="Translate into">
              <Select value={lang} onChange={(e) => setLang(e.target.value)}>
                {def.languages
                  .filter((l) => l !== def.defaultLanguage)
                  .map((l) => (
                    <option key={l} value={l}>
                      {LANGUAGE_NAMES[l] ?? l}
                    </option>
                  ))}
              </Select>
            </Field>
            {lang && (
              <div className="max-h-96 space-y-3 overflow-auto pr-1">
                {keys.map((k) => (
                  <label key={k.key} className="block text-sm">
                    <span className="text-muted-foreground">{k.source}</span>
                    <Input
                      value={def.translations[lang]?.[k.key] ?? ""}
                      onChange={(e) =>
                        setDef((d) => {
                          d.translations[lang] ??= {};
                          if (e.target.value) d.translations[lang][k.key] = e.target.value;
                          else delete d.translations[lang][k.key];
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
