/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { ROLE_DEFINITIONS, can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/settings_/hiring")({ component: HiringSettings });

function Card({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: React.ReactNode;
}) {
  return (
    <section className="surface-card mb-5 space-y-3 p-5">
      <div>
        <h2 className="text-base">{title}</h2>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {children}
    </section>
  );
}

function HiringSettings() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const admin = can(roles, "settings.manage");
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ["offer-settings"],
    queryFn: () => app<any>("/offers/settings"),
  });
  const templates = useQuery({
    queryKey: ["offer-templates"],
    queryFn: () => app<{ templates: any[] }>("/offers/templates"),
  });
  const lists = useQuery({
    queryKey: ["checklists"],
    queryFn: () => app<{ checklists: any[] }>("/checklists"),
  });
  const rules = useQuery({
    queryKey: ["referral-rules"],
    queryFn: () => app<any>("/referrals/rules"),
  });
  const [chain, setChain] = useState<any[] | null>(null);
  const [rows, setRows] = useState<any[] | null>(null);
  const cur = settings.data;
  const steps = chain ?? cur?.chain ?? [];
  const bonus = rows ?? rules.data?.rules ?? [];
  const save = useMutation({
    mutationFn: (v: { path: string; method?: string; body: any }) =>
      app<any>(v.path, { method: v.method ?? "PUT", body: v.body }),
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries();
    },
    onError: toastError,
  });
  if (!admin)
    return (
      <div>
        <PageHeader title="Hiring settings" description="Only a Magnet Admin can change these." />
      </div>
    );
  return (
    <div>
      <PageHeader
        title="Hiring settings"
        description="How offers are approved and sent, which documents candidates upload, and the referral bonus rules."
      />
      {cur && (
        <Card
          title="Offers"
          text="HR approves every offer. Add more approvers after HR if you want."
        >
          <ol className="space-y-2">
            {steps.map((s: any, i: number) => (
              <li key={i} className="grid grid-cols-[1fr_12rem_2.5rem] items-center gap-2">
                <input
                  aria-label="Step name"
                  className={fieldCls}
                  value={s.label}
                  onChange={(e) =>
                    setChain(
                      steps.map((x: any, j: number) =>
                        j === i
                          ? {
                              ...x,
                              label: e.target.value,
                              key:
                                e.target.value
                                  .toLowerCase()
                                  .replace(/[^a-z0-9]+/g, "_")
                                  .slice(0, 30) || x.key,
                            }
                          : x,
                      ),
                    )
                  }
                />
                <Select
                  aria-label="Role that approves"
                  value={s.role}
                  onChange={(e) =>
                    setChain(
                      steps.map((x: any, j: number) =>
                        j === i ? { ...x, role: e.target.value } : x,
                      ),
                    )
                  }
                >
                  {ROLE_DEFINITIONS.filter((r) => !r.external).map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.name}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Remove step"
                  disabled={steps.length < 2}
                  onClick={() => setChain(steps.filter((_: any, j: number) => j !== i))}
                >
                  x
                </Button>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setChain([
                  ...steps,
                  {
                    key: `step_${steps.length + 1}`,
                    label: "Hiring manager",
                    role: "hiring_manager",
                  },
                ])
              }
            >
              Add an approver
            </Button>
            <Button
              size="sm"
              disabled={!chain || save.isPending}
              onClick={() => save.mutate({ path: "/offers/settings", body: { chain } })}
            >
              Save approvers
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Offer valid for (days)">
              <input
                type="number"
                className={fieldCls}
                defaultValue={cur.expiry_days}
                onBlur={(e) =>
                  Number(e.target.value) !== cur.expiry_days &&
                  save.mutate({
                    path: "/offers/settings",
                    body: { expiry_days: Number(e.target.value) },
                  })
                }
              />
            </Field>
            <Field label="Teams link works for (hours)">
              <input
                type="number"
                className={fieldCls}
                defaultValue={cur.decision_link_hours}
                onBlur={(e) =>
                  Number(e.target.value) !== cur.decision_link_hours &&
                  save.mutate({
                    path: "/offers/settings",
                    body: { decision_link_hours: Number(e.target.value) },
                  })
                }
              />
            </Field>
            <Field label="Company name in letters">
              <input
                className={fieldCls}
                defaultValue={cur.company_name}
                onBlur={(e) =>
                  e.target.value &&
                  e.target.value !== cur.company_name &&
                  save.mutate({ path: "/offers/settings", body: { company_name: e.target.value } })
                }
              />
            </Field>
          </div>
          <label className="flex items-start gap-2 rounded-lg bg-warning/15 p-3 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={cur.auto_hire_on_signed}
              onChange={(e) =>
                save.mutate({
                  path: "/offers/settings",
                  body: { auto_hire_on_signed: e.target.checked },
                })
              }
            />
            <span>
              <b>Owner switch: mark a candidate Hired as soon as the letter is signed.</b> Off by
              default. Magnet never hires without a person unless you turn this on. Each use is
              logged as an automation.
            </span>
          </label>
        </Card>
      )}
      <Card
        title="Letter templates"
        text="The default uses the HRIS's built-in Offer letter. The text here is Magnet's preview."
      >
        <ul className="space-y-1 text-sm">
          {(templates.data?.templates ?? []).map((t: any) => (
            <li key={t.id} className="flex items-center gap-2">
              <span className="font-semibold">{t.name}</span>
              {t.is_default && <Badge>default</Badge>}
              <span className="text-xs text-muted-foreground">
                HRIS template: {t.hris_template}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          More templates can be added through the API (POST /api/v1/offers/templates) or the MCP
          tools.
        </p>
      </Card>
      <Card
        title="Document checklists"
        text="Which documents candidates upload in their portal. Turn on the verification gate per job on the job's page."
      >
        <ul className="space-y-1 text-sm">
          {(lists.data?.checklists ?? []).map((c: any) => (
            <li key={c.id}>
              <span className="font-semibold">{c.name}</span>{" "}
              {c.is_default && <Badge>default</Badge>}
              <span className="ml-2 text-xs text-muted-foreground">
                {c.items.map((i: any) => i.label).join(", ")}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card
        title="Referral bonus rules"
        text="Shown to every employee on the Referrals page. HR marks each bonus paid."
      >
        <div className="space-y-2">
          {bonus.map((r: any, i: number) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_8rem_2fr_2.5rem]">
              <input
                aria-label="Rule name"
                className={fieldCls}
                value={r.label}
                onChange={(e) =>
                  setRows(
                    bonus.map((x: any, j: number) =>
                      j === i ? { ...x, label: e.target.value } : x,
                    ),
                  )
                }
              />
              <input
                aria-label="Amount"
                type="number"
                className={fieldCls}
                value={r.amount ?? ""}
                placeholder="Amount"
                onChange={(e) =>
                  setRows(
                    bonus.map((x: any, j: number) =>
                      j === i
                        ? { ...x, amount: e.target.value === "" ? null : Number(e.target.value) }
                        : x,
                    ),
                  )
                }
              />
              <input
                aria-label="Condition"
                className={fieldCls}
                value={r.condition}
                onChange={(e) =>
                  setRows(
                    bonus.map((x: any, j: number) =>
                      j === i ? { ...x, condition: e.target.value } : x,
                    ),
                  )
                }
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label="Remove rule"
                onClick={() => setRows(bonus.filter((_: any, j: number) => j !== i))}
              >
                x
              </Button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setRows([...bonus, { label: "", amount: null, currency: "INR", condition: "" }])
            }
          >
            Add a rule
          </Button>
          <Button
            size="sm"
            disabled={!rows || save.isPending}
            onClick={() =>
              save.mutate({
                path: "/referrals/rules",
                body: { intro: rules.data?.intro, rules: rows },
              })
            }
          >
            Save rules
          </Button>
        </div>
      </Card>
      <Card
        title="Background check vendor"
        text="Switch the practice vendor on or off, and add a real one later."
      >
        <Button asChild variant="outline" size="sm">
          <Link to="/integrations">Open Integrations</Link>
        </Button>
      </Card>
    </div>
  );
}
