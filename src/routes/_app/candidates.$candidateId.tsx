import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  FileText,
  ListChecks,
  Paperclip,
  Plus,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { ResumeViewer } from "@/components/ats/ResumeViewer";
import { BlindBanner } from "@/components/screening/BlindBanner";
import { MatchView } from "@/components/screening/MatchView";
import { CandidateAssessments } from "@/components/assessments/CandidateAssessments";
import { OfferPanel } from "@/components/offers/OfferPanel";
import { StaffMessages } from "@/components/verification/StaffMessages";
import { VerificationPanel } from "@/components/verification/VerificationPanel";
import type { PanelMatch } from "@/lib/screening-types";
import { CandidateIntakeNotes } from "@/components/intake/CandidateIntakeNotes";
import { UndoHireDialog } from "@/components/ats/pipeline/HireDialogs";
import { RejectDialog } from "@/components/ats/pipeline/RejectDialog";
import { toast, toastError } from "@/components/ats/toast";
import {
  Avatar,
  Field,
  ScoreChip,
  Select,
  daysSince,
  fieldCls,
  money,
  months,
  statusVariant,
  when,
} from "@/components/ats/ui";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage, qs } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type {
  AiPanel,
  CandidateDetail,
  JobDetail,
  JobRow,
  Note,
  Pool,
  StaffUser,
  TaskRow,
  TimelineEvent,
} from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/candidates/$candidateId")({ component: Candidate360 });

const EVENT_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  candidate_created: () => "Added to Magnet",
  applied_again: () => "Applied again (new file added)",
  merged: (d) => `Merged with ${d.merged_name ?? "another record"}`,
  merge_undone: () => "A merge was undone",
  application_created: (d) => `Applied${d.job_title ? ` to ${d.job_title}` : ""}`,
  stage_changed: (d) => `Moved from ${d.from ?? "start"} to ${d.to ?? d.stage}`,
  rejected: (d) => `Rejected at ${d.stage}: ${d.reason}`,
  withdrawn: (d) => `Withdrew at ${d.stage}: ${d.reason}`,
  reopened: (d) => `Reopened at ${d.stage}`,
  scorecard_submitted: (d) =>
    d.recommendation
      ? `Scorecard for ${d.stage}: ${String(d.recommendation).replace("_", " ")}`
      : `Scorecard submitted for ${d.stage}`,
  scored: (d) => `Match score ${d.score} (${d.model})`,
  offer_signed: () => "Offer letter signed",
  tag_added: (d) => `Tagged ${d.tag}`,
  pool_added: (d) => `Added to pool ${d.pool}`,
  file_added: (d) => `File added: ${d.name}`,
  assigned: () => "Interviewer assigned",
  unassigned: () => "Interviewer unassigned",
};

function Candidate360() {
  const { candidateId: id } = Route.useParams();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const qc = useQueryClient();
  const internal = roles.some((r) => !["interviewer", "agency"].includes(r));
  const canWrite = can(roles, "candidates.write");
  const canNote = can(roles, "notes.write");
  const canMove = can(roles, "pipeline.move");
  const canAi = can(roles, "ai.use");
  const canPool = can(roles, "pools.manage");

  const cand = useQuery({
    queryKey: ["candidate", id],
    queryFn: () => app<CandidateDetail>(`/candidates/${id}`),
  });
  const notes = useQuery({
    queryKey: ["candidate", id, "notes"],
    queryFn: () => app<Note[]>(`/candidates/${id}/notes`),
    enabled: cand.isSuccess,
  });
  const timeline = useQuery({
    queryKey: ["candidate", id, "timeline"],
    queryFn: () => app<TimelineEvent[]>(`/candidates/${id}/timeline`),
    enabled: cand.isSuccess,
  });
  const tasks = useQuery({
    queryKey: ["candidate", id, "tasks"],
    queryFn: () => app<TaskRow[]>(`/tasks${qs({ candidate_id: id, mine: false })}`),
    enabled: cand.isSuccess && internal,
  });
  const similar = useQuery({
    queryKey: ["candidate", id, "similar"],
    queryFn: () =>
      app<{ id: string; full_name: string; headline: string | null; shared_skills: number }[]>(
        `/candidates/${id}/similar`,
      ),
    enabled: cand.isSuccess && internal,
  });
  const staff = useQuery({
    queryKey: ["staff"],
    queryFn: () => appPage<StaffUser>("/users?limit=100"),
    staleTime: 300_000,
    enabled: canNote,
  });
  const pools = useQuery({
    queryKey: ["pools"],
    queryFn: () => app<Pool[]>("/pools"),
    enabled: canPool,
  });
  const openJobs = useQuery({
    queryKey: ["jobs", "open-list"],
    queryFn: () => app<JobRow[]>("/jobs?status=open"),
    enabled: canWrite,
  });

  const [appId, setAppId] = useState<string | null>(null);
  const c = cand.data;
  const apps = c?.applications ?? [];
  const current =
    apps.find((a) => a.id === appId) ?? apps.find((a) => a.status === "active") ?? apps[0];
  const ai = useQuery({
    queryKey: ["application", current?.id, "ai"],
    queryFn: () => app<AiPanel>(`/applications/${current!.id}/ai`),
    enabled: !!current && internal,
    retry: false,
  });
  const jobDetail = useQuery({
    queryKey: ["job", current?.job_id],
    queryFn: () => app<JobDetail>(`/jobs/${current!.job_id}`),
    enabled: !!current && canMove,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["candidate", id] });
    qc.invalidateQueries({ queryKey: ["application"] });
    qc.invalidateQueries({ queryKey: ["pipeline"] });
  };
  const call = (path: string, method = "POST", body: unknown = {}) =>
    app(path, { method, body: method === "DELETE" ? undefined : body });
  const score = useMutation({
    mutationFn: () => call(`/applications/${current!.id}/ai/score`),
    onSuccess: () => {
      toast("Match score updated");
      refresh();
    },
    onError: toastError,
  });
  const move = useMutation({
    mutationFn: (stage_id: string) =>
      call(`/applications/${current!.id}/move`, "POST", { stage_id }),
    onSuccess: () => {
      toast("Moved");
      refresh();
    },
    onError: toastError,
  });
  const reject = useMutation({
    mutationFn: (v: { reasonId: string; note: string; template: string }) =>
      call(`/applications/${current!.id}/reject`, "POST", {
        reason_id: v.reasonId,
        note: v.note || undefined,
        template: v.template,
      }),
    onSuccess: () => {
      toast("Rejected");
      setRejecting(false);
      refresh();
    },
    onError: toastError,
  });
  const [undoingHire, setUndoingHire] = useState(false);
  const reopen = useMutation({
    mutationFn: (reason?: string) =>
      call(`/applications/${current!.id}/reopen`, "POST", { reason }),
    onSuccess: () => {
      setUndoingHire(false);
      toast("Reopened");
      refresh();
    },
    onError: toastError,
  });
  const addToJob = useMutation({
    mutationFn: (job_id: string) => call("/applications", "POST", { candidate_id: id, job_id }),
    onSuccess: () => {
      toast("Added to the job");
      refresh();
    },
    onError: toastError,
  });
  const addTag = useMutation({
    mutationFn: (name: string) => call(`/candidates/${id}/tags`, "POST", { name }),
    onSuccess: () => {
      setTag("");
      refresh();
      qc.invalidateQueries({ queryKey: ["tags"] });
    },
    onError: toastError,
  });
  const delTag = useMutation({
    mutationFn: (name: string) =>
      call(`/candidates/${id}/tags/${encodeURIComponent(name)}`, "DELETE"),
    onSuccess: refresh,
    onError: toastError,
  });
  const addPool = useMutation({
    mutationFn: (pid: string) => call(`/pools/${pid}/members`, "POST", { candidate_id: id }),
    onSuccess: () => {
      toast("Added to the pool");
      refresh();
      qc.invalidateQueries({ queryKey: ["pools"] });
    },
    onError: toastError,
  });
  const addNote = useMutation({
    mutationFn: () =>
      call(`/candidates/${id}/notes`, "POST", {
        body: noteText,
        isPrivate,
        mentions: mentions.filter((m) => noteText.includes(`@${m.name}`)).map((m) => m.id),
      }),
    onSuccess: () => {
      setNoteText("");
      setMentions([]);
      setIsPrivate(false);
      qc.invalidateQueries({ queryKey: ["candidate", id] });
    },
    onError: toastError,
  });
  const addTask = useMutation({
    mutationFn: () =>
      call("/tasks", "POST", {
        title: taskTitle,
        candidate_id: id,
        due_at: taskDue ? new Date(taskDue + "T18:00:00+05:30").toISOString() : undefined,
      }),
    onSuccess: () => {
      setTaskTitle("");
      setTaskDue("");
      qc.invalidateQueries({ queryKey: ["candidate", id, "tasks"] });
      qc.invalidateQueries({ queryKey: ["home"] });
    },
    onError: toastError,
  });
  const doneTask = useMutation({
    mutationFn: (t: string) => call(`/tasks/${t}/complete`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["candidate", id, "tasks"] });
      qc.invalidateQueries({ queryKey: ["home"] });
    },
    onError: toastError,
  });
  const consent = useMutation({
    mutationFn: (v: { purpose: string; given: boolean }) =>
      call(`/candidates/${id}/consents`, "POST", v),
    onSuccess: refresh,
    onError: toastError,
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const attach = useMutation({
    mutationFn: async (file: File) => {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return call(`/candidates/${id}/files`, "POST", {
        name: file.name,
        mime: file.type || undefined,
        content_base64: btoa(bin),
      });
    },
    onSuccess: () => {
      toast("File added");
      refresh();
    },
    onError: toastError,
  });

  const [noteText, setNoteText] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [mentions, setMentions] = useState<{ id: string; name: string }[]>([]);
  const [tag, setTag] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [showViewer, setShowViewer] = useState(true);

  const mentionQuery = /@([\w ]{0,20})$/.exec(noteText)?.[1];
  const mentionOptions =
    mentionQuery !== undefined
      ? (staff.data?.data ?? [])
          .filter((u) => u.active && u.name.toLowerCase().includes(mentionQuery.toLowerCase()))
          .slice(0, 5)
      : [];

  const feed = useMemo(() => {
    const items: { at: string; key: string; node: React.ReactNode }[] = [];
    for (const n of notes.data ?? [])
      items.push({
        at: n.created_at,
        key: "n" + n.id,
        node: (
          <div className="rounded-xl bg-accent/40 p-3 text-sm">
            <p className="whitespace-pre-wrap">{n.body}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {n.author}
              {n.is_private ? " · private note" : ""} · {when(n.created_at)}
            </p>
          </div>
        ),
      });
    for (const e of timeline.data ?? []) {
      if (e.type === "note_added") continue;
      const text =
        EVENT_TEXT[e.type]?.((e.data ?? {}) as Record<string, unknown>) ?? labelOf(e.type);
      items.push({
        at: e.at,
        key: "e" + e.id,
        node: (
          <p className="text-sm">
            {text}
            <span className="block text-xs text-muted-foreground">
              {[e.actor, when(e.at)].filter(Boolean).join(" · ")}
            </span>
          </p>
        ),
      });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [notes.data, timeline.data]);

  if (cand.isPending)
    return (
      <div className="grid gap-4 xl:grid-cols-3">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    );
  if (cand.isError || !c)
    return (
      <>
        <PageHeader
          title="Candidate"
          crumbs={[
            { label: "Home", to: "/" },
            { label: "Candidates", to: "/candidates" },
            { label: "Not found" },
          ]}
        />
        <p className="surface-card p-6 text-sm" role="alert">
          We could not open this candidate. They may not exist, or they are not shared with you.
        </p>
      </>
    );

  const resume = c.files.find((f) => f.kind === "resume" && f.is_current) ?? c.files[0];
  const stages = jobDetail.data?.stages ?? [];
  const blind = (c as unknown as { blind?: { on: boolean; application_id: string; alias: string } })
    .blind;
  const consentFor = (p: string) => c.consents.find((x) => x.purpose === p);
  const processing = consentFor("processing");

  return (
    <>
      <PageHeader
        title={c.full_name}
        description={
          [c.headline ?? c.current_title, c.current_company, c.city].filter(Boolean).join(" · ") ||
          "No headline yet"
        }
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Candidates", to: "/candidates" },
          { label: c.full_name },
        ]}
        actions={
          canWrite &&
          (openJobs.data?.length ?? 0) > 0 && (
            <Select
              aria-label="Add to a job"
              className="w-48"
              value=""
              onChange={(e) => e.target.value && addToJob.mutate(e.target.value)}
            >
              <option value="">Add to a job...</option>
              {openJobs
                .data!.filter((j) => !apps.some((a) => a.job_id === j.id))
                .map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.title}
                  </option>
                ))}
            </Select>
          )
        }
      />
      {internal && <CandidateIntakeNotes candidateId={id} canDecide={canWrite} />}
      <div className="grid gap-5 xl:grid-cols-[20rem_minmax(0,1fr)_22rem]">
        {/* LEFT: profile and resume */}
        <div className="space-y-5">
          <section className="surface-card space-y-3 p-5" aria-label="Profile">
            <div className="flex items-center gap-3">
              <Avatar name={c.full_name} className="size-12 text-sm" />
              <div className="min-w-0">
                <p className="truncate font-display text-lg font-bold">{c.full_name}</p>
                <p className="text-xs text-muted-foreground">
                  {[
                    months(c.total_experience_months),
                    c.status !== "active" ? c.status.replace("_", " ") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            <dl className="space-y-1.5 text-sm">
              {"email" in c && c.email && (
                <div>
                  <dt className="inline text-muted-foreground">Email </dt>
                  <dd className="inline break-all">{c.email}</dd>
                </div>
              )}
              {"phone" in c && c.phone && (
                <div>
                  <dt className="inline text-muted-foreground">Phone </dt>
                  <dd className="inline">{c.phone}</dd>
                </div>
              )}
              {c.identities
                .filter((i) => i.kind === "link")
                .map((i) => (
                  <div key={i.value}>
                    <dt className="inline text-muted-foreground">{i.label} </dt>
                    <dd className="inline break-all">{i.value}</dd>
                  </div>
                ))}
              {c.notice_period_days != null && (
                <div>
                  <dt className="inline text-muted-foreground">Notice </dt>
                  <dd className="inline">{c.notice_period_days} days</dd>
                </div>
              )}
              {"current_ctc" in c && c.current_ctc != null && (
                <div>
                  <dt className="inline text-muted-foreground">Current pay </dt>
                  <dd className="inline">{money(c.current_ctc)}</dd>
                </div>
              )}
              {"expected_ctc" in c && c.expected_ctc != null && (
                <div>
                  <dt className="inline text-muted-foreground">Expects </dt>
                  <dd className="inline">{money(c.expected_ctc)}</dd>
                </div>
              )}
              {c.source_name && (
                <div>
                  <dt className="inline text-muted-foreground">Source </dt>
                  <dd className="inline">{c.source_name}</dd>
                </div>
              )}
            </dl>
            {c.skills.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {c.skills.map((s) => (
                  <Badge key={s}>{s}</Badge>
                ))}
              </div>
            )}
          </section>

          <section className="surface-card space-y-3 p-5" aria-label="Applications">
            <h2 className="flex items-center gap-2 text-base">
              <Briefcase className="size-4" /> Applications
            </h2>
            {apps.length === 0 ? (
              <p className="text-sm text-muted-foreground">Not in any job yet.</p>
            ) : (
              <ul className="space-y-2">
                {apps.map((a) => (
                  <li key={a.id}>
                    <button
                      onClick={() => setAppId(a.id)}
                      className={cn(
                        "w-full rounded-xl border p-3 text-left text-sm",
                        current?.id === a.id ? "border-primary bg-accent/40" : "border-border",
                      )}
                    >
                      <span className="font-semibold">{a.job_title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <Badge variant={statusVariant(a.status)}>
                          {a.status === "active" ? (a.stage_name ?? "Active") : labelOf(a.status)}
                        </Badge>
                        {daysSince(a.applied_at)}d ago
                      </span>
                    </button>
                    <Link
                      to="/jobs/$jobId"
                      params={{ jobId: a.job_id }}
                      className="ml-1 text-xs text-primary-text underline"
                    >
                      Open the job
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="surface-card space-y-3 p-5" aria-label="Resume and files">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base">
                <FileText className="size-4" /> Resume
              </h2>
              {canWrite && (
                <>
                  <input
                    ref={fileInput}
                    type="file"
                    className="sr-only"
                    aria-label="Attach a file"
                    onChange={(e) => e.target.files?.[0] && attach.mutate(e.target.files[0])}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => fileInput.current?.click()}
                    disabled={attach.isPending}
                  >
                    <Paperclip /> Attach
                  </Button>
                </>
              )}
            </div>
            {blind ? (
              <BlindBanner
                blind={blind}
                canUnblind={can(roles, "screening.manage")}
                onDone={refresh}
              />
            ) : resume ? (
              <>
                <p className="text-sm">
                  {resume.name}{" "}
                  <span className="text-xs text-muted-foreground">({resume.parse_status})</span>
                </p>
                {showViewer ? (
                  <ResumeViewer fileId={resume.id} mime={resume.mime} name={resume.name} />
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setShowViewer(true)}>
                    Show the resume
                  </Button>
                )}
              </>
            ) : (
              <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
                No resume yet. Attach one, or it will arrive with bulk upload.
              </p>
            )}
            {c.files.length > 1 && (
              <ul className="space-y-1 text-xs text-muted-foreground">
                {c.files.map((f) => (
                  <li key={f.id}>
                    {f.name} · {labelOf(f.kind)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* CENTRE: notes and timeline */}
        <div className="space-y-5">
          {canNote && (
            <section className="surface-card p-5" aria-label="Add a note">
              <h2 className="text-base">Notes</h2>
              <div className="relative mt-3">
                <textarea
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  rows={3}
                  className={fieldCls + " h-auto py-2"}
                  placeholder="Write a note. Type @ to mention a teammate."
                  aria-label="New note"
                />
                {mentionOptions.length > 0 && (
                  <ul
                    className="absolute z-10 mt-1 w-64 rounded-xl border border-border bg-popover p-1 shadow-lg"
                    role="listbox"
                    aria-label="People to mention"
                  >
                    {mentionOptions.map((u) => (
                      <li key={u.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected="false"
                          className="w-full rounded-lg px-3 py-1.5 text-left text-sm hover:bg-accent"
                          onClick={() => {
                            setNoteText((t) => t.replace(/@[\w ]{0,20}$/, `@${u.name} `));
                            setMentions((m) => [...m, { id: u.id, name: u.name }]);
                          }}
                        >
                          {u.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <Button
                  size="sm"
                  onClick={() => addNote.mutate()}
                  disabled={!noteText.trim() || addNote.isPending}
                >
                  Add note
                </Button>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={isPrivate}
                    onChange={(e) => setIsPrivate(e.target.checked)}
                    className="size-4 accent-[var(--primary)]"
                  />{" "}
                  Private (only you and Magnet Admin)
                </label>
              </div>
            </section>
          )}
          <section className="surface-card p-5" aria-label="Timeline">
            <h2 className="text-base">Timeline</h2>
            {feed.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">Nothing yet.</p>
            ) : (
              <ol className="mt-3 space-y-3 border-l-2 border-border pl-4" data-testid="timeline">
                {feed.map((f) => (
                  <li
                    key={f.key}
                    className="relative before:absolute before:-left-[1.3rem] before:top-1.5 before:size-2 before:rounded-full before:bg-primary"
                  >
                    {f.node}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        {/* RIGHT: AI panel, actions, tasks, tags, pools, consent */}
        <div className="space-y-5">
          {internal && (
            <section className="surface-card space-y-3 p-5" aria-label="AI panel">
              <h2 className="flex items-center gap-2 text-base">
                <Sparkles className="size-4 text-primary-text" /> AI panel
              </h2>
              {!current ? (
                <p className="text-sm text-muted-foreground">
                  Add this person to a job to see how they match.
                </p>
              ) : ai.isPending ? (
                <Skeleton className="h-24" />
              ) : ai.data ? (
                <>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                      Match for {current.job_title}
                    </p>
                    {ai.data.match ? (
                      <MatchView
                        m={ai.data.match as unknown as PanelMatch}
                        jobTitle={current.job_title}
                      />
                    ) : (
                      <p className="mt-1 text-sm text-muted-foreground">No score yet.</p>
                    )}
                    {canAi && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-2"
                        onClick={() => score.mutate()}
                        disabled={score.isPending}
                      >
                        {score.isPending
                          ? "Scoring..."
                          : ai.data.match
                            ? "Score again"
                            : "Run match score"}
                      </Button>
                    )}
                  </div>
                  <div className="rounded-lg border border-dashed border-border p-3 text-sm">
                    <span className="font-semibold">Fit prediction: </span>
                    <Badge variant="muted">Early signal</Badge>
                    <p className="mt-1 text-muted-foreground">{ai.data.fit.note}</p>
                  </div>
                  <div className="rounded-lg bg-accent/50 p-3 text-sm">
                    <p className="font-semibold">Suggested next step</p>
                    <p>{ai.data.next_action.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {ai.data.next_action.reason} A person decides.
                    </p>
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  The AI panel is not available for this application.
                </p>
              )}
            </section>
          )}

          {current && internal && can(roles, "assessments.view") && (
            <CandidateAssessments
              applicationId={current.id}
              jobId={current.job_id}
              canInvite={can(roles, "assessments.manage")}
            />
          )}

          {current && internal && can(roles, "offers.view") && (
            <OfferPanel
              applicationId={current.id}
              canManage={can(roles, "offers.manage")}
              jobDefaults={{ designation: current.job_title }}
            />
          )}

          {current && internal && can(roles, "verification.view") && (
            <VerificationPanel
              applicationId={current.id}
              canManage={can(roles, "verification.manage")}
              isSession
            />
          )}

          {current && internal && can(roles, "portal.message") && (
            <StaffMessages applicationId={current.id} canSend />
          )}

          {current && canMove && (
            <section className="surface-card space-y-3 p-5" aria-label="Decide">
              <h2 className="text-base">{current.job_title}</h2>
              {current.status === "active" ? (
                <>
                  <Field label="Stage">
                    <Select
                      value={current.stage_id ?? ""}
                      onChange={(e) => move.mutate(e.target.value)}
                      disabled={move.isPending}
                    >
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button variant="outline" size="sm" onClick={() => setRejecting(true)}>
                    Reject...
                  </Button>
                </>
              ) : current.status === "hired" ? (
                <>
                  <Badge variant="success">
                    <CheckCircle2 className="mr-1 size-3" /> Hired
                  </Badge>
                  <Button variant="outline" size="sm" onClick={() => setUndoingHire(true)}>
                    Undo hire...
                  </Button>
                  <UndoHireDialog
                    open={undoingHire}
                    onOpenChange={setUndoingHire}
                    busy={reopen.isPending}
                    onConfirm={(reason) => reopen.mutate(reason)}
                  />
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => reopen.mutate(undefined)}
                  disabled={reopen.isPending}
                >
                  Reopen this application
                </Button>
              )}
              {"match_score" in current && (
                <div className="text-xs text-muted-foreground">
                  Score <ScoreChip score={current.match_score} />
                </div>
              )}
            </section>
          )}

          {internal && (
            <section className="surface-card space-y-3 p-5" aria-label="Tags and pools">
              <h2 className="text-base">Tags</h2>
              <div className="flex flex-wrap gap-1.5">
                {c.tags.map((t) => (
                  <Badge key={t.id}>
                    {t.name}
                    {canNote && (
                      <button
                        aria-label={`Remove tag ${t.name}`}
                        className="ml-1"
                        onClick={() => delTag.mutate(t.name)}
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </Badge>
                ))}
                {c.tags.length === 0 && (
                  <span className="text-sm text-muted-foreground">No tags.</span>
                )}
              </div>
              {canNote && (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (tag.trim()) addTag.mutate(tag.trim());
                  }}
                >
                  <Input
                    value={tag}
                    onChange={(e) => setTag(e.target.value)}
                    placeholder="Add a tag"
                    className="h-9"
                    aria-label="New tag"
                  />
                  <Button size="sm" variant="outline" type="submit">
                    <Plus />
                  </Button>
                </form>
              )}
              <h2 className="flex items-center gap-2 pt-2 text-base">
                <Users className="size-4" /> Talent pools
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {c.pools.map((p) => (
                  <Badge key={p.id} variant="muted">
                    {p.name}
                  </Badge>
                ))}
                {c.pools.length === 0 && (
                  <span className="text-sm text-muted-foreground">Not in a pool.</span>
                )}
              </div>
              {canPool && (pools.data?.length ?? 0) > 0 && (
                <Select
                  aria-label="Add to a pool"
                  value=""
                  onChange={(e) => e.target.value && addPool.mutate(e.target.value)}
                >
                  <option value="">Add to a pool...</option>
                  {pools
                    .data!.filter((p) => !c.pools.some((x) => x.id === p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </Select>
              )}
            </section>
          )}

          {internal && (
            <section className="surface-card space-y-3 p-5" aria-label="Tasks">
              <h2 className="flex items-center gap-2 text-base">
                <ListChecks className="size-4" /> Tasks
              </h2>
              <ul className="space-y-1.5">
                {(tasks.data ?? [])
                  .filter((t) => t.status === "open")
                  .map((t) => (
                    <li key={t.id} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        aria-label={`Mark done: ${t.title}`}
                        onChange={() => doneTask.mutate(t.id)}
                        className="mt-1 size-4 accent-[var(--primary)]"
                      />
                      <span>
                        {t.title}
                        {t.due_at && (
                          <span className="block text-xs text-muted-foreground">
                            Due {when(t.due_at)}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                {(tasks.data ?? []).every((t) => t.status !== "open") && (
                  <li className="text-sm text-muted-foreground">Nothing to do.</li>
                )}
              </ul>
              {canNote && (
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (taskTitle.trim()) addTask.mutate();
                  }}
                >
                  <Input
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="Add a task"
                    className="h-9"
                    aria-label="New task"
                  />
                  <div className="flex gap-2">
                    <Input
                      type="date"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                      className="h-9"
                      aria-label="Due date"
                    />
                    <Button size="sm" variant="outline" type="submit" disabled={!taskTitle.trim()}>
                      Add
                    </Button>
                  </div>
                </form>
              )}
            </section>
          )}

          {internal && (
            <section
              className="surface-card space-y-2 p-5 text-sm"
              aria-label="Consent, duplicates and similar people"
            >
              <h2 className="flex items-center gap-2 text-base">
                <ShieldCheck className="size-4" /> Consent
              </h2>
              {processing ? (
                <p>
                  {processing.given ? (
                    <Badge variant="success">Consent given</Badge>
                  ) : (
                    <Badge variant="pole">Consent withdrawn</Badge>
                  )}{" "}
                  <span className="text-xs text-muted-foreground">
                    via {processing.channel ?? "unknown"}
                    {processing.text_version ? `, text ${processing.text_version}` : ""}
                  </span>
                </p>
              ) : (
                <p>
                  <Badge variant="warning">No consent recorded</Badge>
                </p>
              )}
              {canWrite && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    consent.mutate({ purpose: "processing", given: !processing?.given })
                  }
                >
                  {processing?.given ? "Record withdrawal" : "Record consent"}
                </Button>
              )}
              <h2 className="flex items-center gap-2 pt-3 text-base">
                <AlertTriangle className="size-4" /> Possible duplicates
              </h2>
              {c.duplicates.length === 0 ? (
                <p className="text-muted-foreground">No one else shares this email or phone.</p>
              ) : (
                <ul className="space-y-1">
                  {c.duplicates.map((d, i) => (
                    <li key={i}>
                      {d.candidate_id ? (
                        <Link
                          to="/candidates/$candidateId"
                          params={{ candidateId: d.candidate_id }}
                          className="font-semibold underline"
                        >
                          {d.full_name}
                        </Link>
                      ) : (
                        "A person you cannot see"
                      )}{" "}
                      <span className="text-muted-foreground">
                        same {d.matched_on.join(" and ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <h2 className="pt-3 text-base">Similar candidates</h2>
              {(similar.data ?? []).length === 0 ? (
                <p className="text-muted-foreground">No one with overlapping skills yet.</p>
              ) : (
                <ul className="space-y-1">
                  {similar.data!.map((s) => (
                    <li key={s.id}>
                      <Link
                        to="/candidates/$candidateId"
                        params={{ candidateId: s.id }}
                        className="font-semibold underline"
                      >
                        {s.full_name}
                      </Link>{" "}
                      <span className="text-muted-foreground">{s.shared_skills} shared skills</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
      {rejecting && current && (
        <RejectDialog
          open
          count={1}
          name={c.full_name}
          busy={reject.isPending}
          onOpenChange={(v) => !v && setRejecting(false)}
          onConfirm={(v) => reject.mutate(v)}
        />
      )}
    </>
  );
}
