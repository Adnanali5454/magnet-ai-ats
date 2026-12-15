import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  FileSpreadsheet,
  GitMerge,
  ListChecks,
  ShieldAlert,
  Upload,
  BarChart3,
} from "lucide-react";
import { DuplicatesPanel } from "@/components/intake/DuplicatesPanel";
import { FlagList } from "@/components/intake/FlagList";
import { ImportPanel } from "@/components/intake/ImportPanel";
import { QualityPanel } from "@/components/intake/QualityPanel";
import { ReviewPanel } from "@/components/intake/ReviewPanel";
import { SoftEmpty } from "@/components/intake/status";
import { UploadBoard } from "@/components/intake/UploadBoard";
import { PageHeader } from "@/components/shell/PageHeader";
import { app } from "@/lib/app-api";
import type { Flag } from "@/lib/intake-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";

const TABS = [
  { key: "upload", label: "Upload", icon: Upload },
  { key: "import", label: "Import", icon: FileSpreadsheet },
  { key: "review", label: "Review", icon: ListChecks },
  { key: "duplicates", label: "Duplicates", icon: GitMerge },
  { key: "flags", label: "Flags", icon: ShieldAlert },
  { key: "quality", label: "Quality", icon: BarChart3 },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export const Route = createFileRoute("/_app/intake")({
  validateSearch: (s: Record<string, unknown>): { tab?: TabKey; batch?: string } => ({
    tab: TABS.some((t) => t.key === s.tab) ? (s.tab as TabKey) : undefined,
    batch: typeof s.batch === "string" && /^[0-9a-f-]{36}$/i.test(s.batch) ? s.batch : undefined,
  }),
  component: IntakePage,
});

function FlagsPanel() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["intake", "flags"],
    queryFn: () => app<{ flags: Flag[] }>("/intake/flags?status=open"),
  });
  const flags = q.data?.flags ?? [];
  if (!flags.length)
    return (
      <SoftEmpty
        title="No open manipulation flags"
        text="Hidden or injected instructions in resumes and answers are flagged here, with the exact text. You decide what they mean."
      />
    );
  const byCandidate = new Map<string, Flag[]>();
  for (const f of flags)
    byCandidate.set(f.candidate_id ?? f.item_id ?? f.id, [
      ...(byCandidate.get(f.candidate_id ?? f.item_id ?? f.id) ?? []),
      f,
    ]);
  return (
    <div className="space-y-4">
      {[...byCandidate.entries()].map(([k, list]) => (
        <div key={k}>
          <p className="mb-1 text-sm font-semibold">
            {list[0].candidate_name ?? "Person not saved yet"}
          </p>
          <FlagList flags={list} onChanged={() => qc.invalidateQueries({ queryKey: ["intake"] })} />
        </div>
      ))}
    </div>
  );
}

function IntakePage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const allowed =
    can(roles, "candidates.write") &&
    roles.some((r) => ["magnet_admin", "recruiter", "coordinator"].includes(r));
  const search = Route.useSearch();
  const nav = useNavigate({ from: "/intake" });
  const tab: TabKey = search.tab ?? "upload";
  const go = (t: TabKey, batch?: string | null) =>
    nav({
      search: (s) => ({
        ...s,
        tab: t === "upload" ? undefined : t,
        batch: batch === null ? undefined : (batch ?? s.batch),
      }),
    });

  if (!allowed)
    return (
      <>
        <PageHeader title="Intake" description="Bring resumes in, check what was read." />
        <SoftEmpty
          title="This page is for recruiters"
          text="Ask a Magnet admin for the Recruiter role to upload and review resumes."
        />
      </>
    );
  return (
    <>
      <PageHeader
        title="Intake"
        description="Drop resumes or a spreadsheet, watch them being read, and fix what the reader was unsure about."
      />
      <div
        role="tablist"
        aria-label="Intake sections"
        className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-muted/60 p-1"
      >
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => go(t.key)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors",
              tab === t.key ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <t.icon className="size-4" aria-hidden /> {t.label}
          </button>
        ))}
      </div>
      {tab === "upload" && (
        <UploadBoard batchId={search.batch ?? null} onBatch={(id) => go("upload", id)} />
      )}
      {tab === "import" && <ImportPanel onStarted={(id) => go("upload", id)} />}
      {tab === "review" && <ReviewPanel />}
      {tab === "duplicates" && <DuplicatesPanel />}
      {tab === "flags" && <FlagsPanel />}
      {tab === "quality" && <QualityPanel />}
    </>
  );
}
