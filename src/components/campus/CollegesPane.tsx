/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";

const TIERS: [string, string][] = [
  ["tier1", "Tier 1"],
  ["tier2", "Tier 2"],
  ["tier3", "Tier 3"],
  ["unknown", "Not set"],
];

export function CollegesPane({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["campus", "colleges"],
    queryFn: () => app<{ colleges: any[] }>("/campus/colleges"),
  });
  const [f, setF] = useState({ name: "", city: "", state: "", tier: "unknown" });
  const create = useMutation({
    mutationFn: () => app<any>("/campus/colleges", { method: "POST", body: f }),
    onSuccess: () => {
      toast("College added");
      setF({ name: "", city: "", state: "", tier: "unknown" });
      qc.invalidateQueries({ queryKey: ["campus"] });
    },
    onError: toastError,
  });
  return (
    <div className="space-y-6" data-testid="campus-colleges">
      {canManage && (
        <section className="surface-card p-4">
          <h2 className="mb-3 font-display text-base font-semibold">Add a college</h2>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Name">
              <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="City">
              <Input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} />
            </Field>
            <Field label="State">
              <Input value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} />
            </Field>
            <Field label="Tier">
              <Select value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value })}>
                {TIERS.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Button
            className="mt-3"
            disabled={f.name.trim().length < 2 || create.isPending}
            onClick={() => create.mutate()}
          >
            Add college
          </Button>
        </section>
      )}
      <ul className="space-y-2">
        {(list.data?.colleges ?? []).length === 0 && (
          <li className="text-sm text-muted-foreground">No colleges yet.</li>
        )}
        {(list.data?.colleges ?? []).map((c) => (
          <li key={c.id} className="surface-card p-3" data-testid="college-row">
            <button
              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              aria-expanded={open === c.id}
              onClick={() => setOpen(open === c.id ? null : c.id)}
            >
              <span>
                <strong>{c.name}</strong>{" "}
                <span className="text-xs text-muted-foreground">
                  {[c.city, c.state].filter(Boolean).join(", ")}
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {c.drives} drives · {c.students} students · {c.selected} selected
                <Badge variant="muted">{TIERS.find(([k]) => k === c.tier)?.[1] ?? c.tier}</Badge>
                {c.mou_status === "signed" && <Badge variant="success">MoU signed</Badge>}
              </span>
            </button>
            {open === c.id && <CollegeDetail id={c.id} canManage={canManage} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CollegeDetail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["campus", "college", id],
    queryFn: () => app<any>(`/campus/colleges/${id}`),
  });
  const [k, setK] = useState({ name: "", email: "", phone: "" });
  const [link, setLink] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () =>
      app<any>(`/campus/colleges/${id}/contacts`, {
        method: "POST",
        body: { ...k, phone: k.phone || undefined },
      }),
    onSuccess: () => {
      toast("Contact added");
      setK({ name: "", email: "", phone: "" });
      qc.invalidateQueries({ queryKey: ["campus", "college", id] });
    },
    onError: toastError,
  });
  const issue = useMutation({
    mutationFn: (contactId: string) =>
      app<any>(`/campus/contacts/${contactId}/portal-link`, { method: "POST", body: {} }),
    onSuccess: (r) => setLink(r.link),
    onError: toastError,
  });
  const c = q.data;
  if (!c) return <p className="mt-3 text-sm text-muted-foreground">Loading...</p>;
  return (
    <div className="mt-4 space-y-4">
      <section>
        <h3 className="mb-1 text-sm font-semibold">Placement officers</h3>
        {c.contacts.length === 0 && (
          <p className="text-sm text-muted-foreground">No contacts yet.</p>
        )}
        <ul className="space-y-1 text-sm">
          {c.contacts.map((p: any) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <strong>{p.name}</strong> <span className="text-muted-foreground">{p.email}</span>
              {canManage && (
                <Button size="sm" variant="outline" onClick={() => issue.mutate(p.id)}>
                  Make portal link
                </Button>
              )}
            </li>
          ))}
        </ul>
        {link && (
          <p className="mt-2 rounded-lg bg-accent/50 p-3 text-sm" role="status">
            Send this link to the placement officer. It is shown once:{" "}
            <code className="break-all">{link}</code>
          </p>
        )}
        {canManage && (
          <div className="mt-3 grid gap-3 sm:grid-cols-4">
            <Field label="Name">
              <Input value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={k.email}
                onChange={(e) => setK({ ...k, email: e.target.value })}
              />
            </Field>
            <Field label="Phone">
              <Input value={k.phone} onChange={(e) => setK({ ...k, phone: e.target.value })} />
            </Field>
            <div className="flex items-end">
              <Button disabled={!k.name || !k.email || add.isPending} onClick={() => add.mutate()}>
                Add contact
              </Button>
            </div>
          </div>
        )}
      </section>
      <section>
        <h3 className="mb-1 text-sm font-semibold">Past drives</h3>
        {c.drives.length === 0 && <p className="text-sm text-muted-foreground">No drives yet.</p>}
        <ul className="space-y-1 text-sm">
          {c.drives.map((d: any) => (
            <li key={d.id}>
              {d.name}: {d.registered} registered, {d.tested} tested, {d.shortlisted} shortlisted,{" "}
              {d.offered} offered
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
