import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Bookmark, Plus, Tag, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Avatar, Field, Select } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type { Pool, TagRow } from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/pools")({ component: PoolsPage });

const KINDS = ["manual", "skill", "city", "college", "batch", "silver_medalist"];

function PoolsPage() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "pools.manage");
  const qc = useQueryClient();
  const [tab, setTab] = useState<"pools" | "tags">("pools");
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("manual");
  const [tagName, setTagName] = useState("");
  const pools = useQuery({ queryKey: ["pools"], queryFn: () => app<Pool[]>("/pools") });
  const tags = useQuery({ queryKey: ["tags"], queryFn: () => app<TagRow[]>("/tags") });
  const detail = useQuery({
    queryKey: ["pool", open],
    enabled: !!open,
    queryFn: () =>
      app<{
        id: string;
        name: string;
        members: {
          candidate_id: string;
          full_name: string;
          headline: string | null;
          city: string | null;
        }[];
      }>(`/pools/${open}`),
  });
  const create = useMutation({
    mutationFn: () => app("/pools", { method: "POST", body: { name: name.trim(), kind } }),
    onSuccess: () => {
      setName("");
      toast("Pool created");
      qc.invalidateQueries({ queryKey: ["pools"] });
    },
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: (v: { pool: string; cand: string }) =>
      app(`/pools/${v.pool}/members/${v.cand}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pool", open] });
      qc.invalidateQueries({ queryKey: ["pools"] });
    },
    onError: toastError,
  });
  const addTag = useMutation({
    mutationFn: () => app("/tags", { method: "POST", body: { name: tagName } }),
    onSuccess: () => {
      setTagName("");
      qc.invalidateQueries({ queryKey: ["tags"] });
    },
    onError: toastError,
  });
  const delTag = useMutation({
    mutationFn: (id: string) => app(`/tags/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tags"] }),
    onError: toastError,
  });

  return (
    <>
      <PageHeader title="Talent pools" description="Keep good people close for the next role." />
      <div
        role="tablist"
        aria-label="Pools or tags"
        className="mb-4 flex w-fit gap-1 rounded-xl bg-muted p-1"
      >
        {(
          [
            ["pools", "Pools", Bookmark],
            ["tags", "Tags", Tag],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-sm font-semibold",
              tab === k ? "bg-card shadow-sm" : "text-muted-foreground",
            )}
          >
            <Icon className="size-4" /> {label}
          </button>
        ))}
      </div>
      {tab === "pools" ? (
        <div className="grid gap-5 lg:grid-cols-[1fr_24rem]">
          <div>
            {canManage && (
              <form
                className="surface-card mb-4 flex flex-wrap items-end gap-3 p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim().length > 1) create.mutate();
                }}
              >
                <Field label="New pool" className="min-w-48 flex-1">
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Pune designers"
                  />
                </Field>
                <Field label="Kind">
                  <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {labelOf(k)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button type="submit" disabled={name.trim().length < 2 || create.isPending}>
                  <Plus /> Create
                </Button>
              </form>
            )}
            {pools.isPending ? (
              <Skeleton className="h-32" />
            ) : (pools.data ?? []).length === 0 ? (
              <EmptyState
                icon={Users}
                title="No pools yet"
                feature="pools"
                description="A pool is a list of people you may want later: silver medalists, a college batch, designers in Pune. Add people from their profile."
              />
            ) : (
              <ul className="space-y-2">
                {pools.data!.map((p) => (
                  <li key={p.id}>
                    <button
                      onClick={() => setOpen(p.id)}
                      className={cn(
                        "surface-card flex w-full items-center gap-3 px-4 py-3 text-left",
                        open === p.id && "border-primary",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-bold">{p.name}</span>
                        <span className="text-xs text-muted-foreground">{labelOf(p.kind)}</span>
                      </span>
                      <Badge>
                        {p.members} {p.members === 1 ? "person" : "people"}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <aside className="surface-card h-fit p-5" aria-label="Pool members">
            {!open ? (
              <p className="text-sm text-muted-foreground">Choose a pool to see who is in it.</p>
            ) : detail.isPending ? (
              <Skeleton className="h-24" />
            ) : (
              <>
                <h2 className="text-lg">{detail.data?.name}</h2>
                {detail.data?.members.length === 0 && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    Empty. Add people from a candidate profile.
                  </p>
                )}
                <ul className="mt-3 space-y-2">
                  {detail.data?.members.map((m) => (
                    <li key={m.candidate_id} className="flex items-center gap-2 text-sm">
                      <Avatar name={m.full_name} className="size-8" />
                      <Link
                        to="/candidates/$candidateId"
                        params={{ candidateId: m.candidate_id }}
                        className="min-w-0 flex-1 truncate font-semibold hover:underline"
                      >
                        {m.full_name}
                        <span className="block truncate text-xs font-normal text-muted-foreground">
                          {m.headline ?? m.city}
                        </span>
                      </Link>
                      {canManage && (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-8"
                          aria-label={`Remove ${m.full_name}`}
                          onClick={() => remove.mutate({ pool: open, cand: m.candidate_id })}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        </div>
      ) : (
        <div className="max-w-2xl">
          <form
            className="surface-card mb-4 flex items-end gap-3 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (tagName.trim()) addTag.mutate();
            }}
          >
            <Field label="New tag" className="flex-1">
              <Input
                value={tagName}
                onChange={(e) => setTagName(e.target.value)}
                placeholder="silver medalist"
              />
            </Field>
            <Button type="submit" disabled={!tagName.trim()}>
              <Plus /> Create
            </Button>
          </form>
          {(tags.data ?? []).length === 0 ? (
            <EmptyState
              icon={Tag}
              title="No tags yet"
              description="Tags are quick labels like referral or strong communicator. Add them from a candidate profile."
            />
          ) : (
            <ul className="space-y-2">
              {tags.data!.map((t) => (
                <li key={t.id} className="surface-card flex items-center gap-3 px-4 py-3">
                  <Badge>{t.name}</Badge>
                  <Link
                    to="/candidates"
                    search={{}}
                    className="flex-1 text-sm text-muted-foreground hover:underline"
                  >
                    {t.candidates} {t.candidates === 1 ? "candidate" : "candidates"}
                  </Link>
                  {canManage && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      aria-label={`Delete tag ${t.name}`}
                      onClick={() => delTag.mutate(t.id)}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
