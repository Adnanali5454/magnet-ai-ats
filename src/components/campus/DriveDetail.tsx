/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select, when } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { DRIVE_STATUS_TEXT, Stat, StudentBadge, TabBar } from "./shared";

type Tab = "live" | "students" | "bulk" | "page";
const NEXT: Record<string, [string, string][]> = {
  draft: [["registration_open", "Open registration"]],
  registration_open: [["testing", "Start the test stage"]],
  testing: [["results", "Close the test and go to results"]],
  results: [["closed", "Close the drive"]],
  closed: [],
};

export function DriveDetail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("live");
  const drive = useQuery({
    queryKey: ["campus", "drive", id],
    queryFn: () => app<any>(`/campus/drives/${id}`),
  });
  const move = useMutation({
    mutationFn: (status: string) =>
      app<any>(`/campus/drives/${id}/status`, { method: "POST", body: { status } }),
    onSuccess: (r) => {
      toast(
        r.closed_testing
          ? `Results stage. ${r.closed_testing.scored} scores collected, ${r.closed_testing.no_shows} did not attend.`
          : "Drive moved on",
      );
      qc.invalidateQueries({ queryKey: ["campus"] });
    },
    onError: toastError,
  });
  const walk = useMutation({
    mutationFn: () => app<any>(`/campus/drives/${id}/walk-in/setup`, { method: "POST", body: {} }),
    onSuccess: (r) => {
      toast(`Check-in ready with ${r.slots} slots`);
      setLink(r.checkin_link);
      qc.invalidateQueries({ queryKey: ["campus"] });
    },
    onError: toastError,
  });
  const [link, setLink] = useState<string | null>(null);
  const d = drive.data;
  if (!d) return <p className="mt-3 text-sm text-muted-foreground">Loading...</p>;
  return (
    <div className="mt-4 space-y-4" data-testid="drive-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{DRIVE_STATUS_TEXT[d.status] ?? d.status}</Badge>
        <span className="text-xs text-muted-foreground">
          {d.college} · {d.mode === "online" ? "Online" : "On campus"}
          {d.registration_closes_at
            ? ` · registration closes ${when(d.registration_closes_at)}`
            : ""}
        </span>
        {canManage &&
          (NEXT[d.status] ?? []).map(([s, label]) => (
            <Button key={s} size="sm" disabled={move.isPending} onClick={() => move.mutate(s)}>
              {label}
            </Button>
          ))}
        {canManage && !d.interview_drive_id && d.starts_at && d.ends_at && (
          <Button
            size="sm"
            variant="outline"
            disabled={walk.isPending}
            onClick={() => walk.mutate()}
          >
            Set up QR check-in and queue
          </Button>
        )}
      </div>
      {link && (
        <p className="rounded-lg bg-accent/50 p-3 text-sm" role="status">
          Print this check-in link as a QR code now. It is shown once:{" "}
          <code className="break-all">{link}</code>
        </p>
      )}
      <TabBar
        label="Drive sections"
        value={tab}
        onChange={setTab}
        tabs={[
          ["live", "Live"],
          ["students", "Students"],
          ["bulk", "Bulk tools"],
          ["page", "Drive page and talk"],
        ]}
      />
      {tab === "live" && <Live id={id} />}
      {tab === "students" && <Students id={id} canManage={canManage} />}
      {tab === "bulk" && <Bulk id={id} drive={d} canManage={canManage} />}
      {tab === "page" && <Page id={id} drive={d} canManage={canManage} />}
    </div>
  );
}

function Live({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ["campus", "dash", id],
    queryFn: () => app<any>(`/campus/drives/${id}/dashboard`),
    refetchInterval: 5000,
  });
  const x = q.data;
  if (!x) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const by = x.by_status as Record<string, number>;
  const max = Math.max(1, ...x.registrations_per_hour.map((h: any) => h.n));
  return (
    <div className="space-y-4" data-testid="live-dashboard" aria-live="polite">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Registered" value={x.totals.registered} />
        <Stat label="Waiting for approval" value={x.totals.pending_approval} />
        <Stat label="Late" value={x.totals.late} />
        <Stat label="Checked in" value={x.totals.checked_in} />
        <Stat label="Test invited" value={x.test?.invited ?? 0} />
        <Stat label="Test started" value={x.test?.started ?? 0} />
        <Stat label="Test submitted" value={x.test?.submitted ?? 0} />
        <Stat label="Did not attend" value={by.no_show ?? 0} />
        <Stat label="Shortlisted" value={(by.shortlisted ?? 0) + (by.offered ?? 0)} />
        <Stat label="Waitlisted" value={by.waitlisted ?? 0} />
        <Stat label="Not selected" value={by.not_selected ?? 0} />
        <Stat label="Results published" value={x.totals.results_published} />
      </div>
      {x.queue && (
        <section className="surface-card p-3">
          <h3 className="mb-1 text-sm font-semibold">Walk-in queue</h3>
          <p className="text-sm text-muted-foreground">
            {x.queue.registered} registered · {x.queue.checked_in} checked in · {x.queue.waiting}{" "}
            waiting · {x.queue.done} done
          </p>
          {x.queue.next_up.length > 0 && (
            <p className="mt-1 text-sm">
              Next up: {x.queue.next_up.map((n: any) => `#${n.token} ${n.name}`).join(", ")}
            </p>
          )}
        </section>
      )}
      {x.registrations_per_hour.length > 0 && (
        <section className="surface-card p-3">
          <h3 className="mb-2 text-sm font-semibold">Registrations per hour (last day)</h3>
          <ul className="flex h-20 items-end gap-1" aria-label="Registrations per hour">
            {x.registrations_per_hour.map((h: any) => (
              <li
                key={h.hour}
                title={`${when(h.hour)}: ${h.n}`}
                className="w-3 rounded-t bg-primary"
                style={{ height: `${Math.max(6, (h.n / max) * 100)}%` }}
              />
            ))}
          </ul>
        </section>
      )}
      {x.branches.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Branches: {x.branches.map((b: any) => `${b.branch} ${b.n}`).join(" · ")}
        </p>
      )}
    </div>
  );
}

function Students({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const list = useQuery({
    queryKey: ["campus", "students", id, status, q],
    queryFn: () => app<any>(`/campus/drives/${id}/students${qs({ status, q, limit: 200 })}`),
  });
  const approve = useMutation({
    mutationFn: (b: any) =>
      app<any>(`/campus/drives/${id}/students/approve`, { method: "POST", body: b }),
    onSuccess: (r) => {
      toast(`${r.approved} students let in`);
      qc.invalidateQueries({ queryKey: ["campus"] });
    },
    onError: toastError,
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Show">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Everyone</option>
            {[
              "registered",
              "late",
              "invited",
              "tested",
              "no_show",
              "shortlisted",
              "waitlisted",
              "not_selected",
              "offered",
            ].map((s) => (
              <option key={s} value={s}>
                {s.replace("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Search name or roll number">
          <Input value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
        {canManage && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => approve.mutate({ all_pending: true })}
            >
              Approve everyone waiting
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => approve.mutate({ all_pending: true, include_late: true })}
            >
              Let late students in
            </Button>
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{list.data?.total ?? 0} students</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Name</th>
              <th className="pr-3">Roll no</th>
              <th className="pr-3">Branch</th>
              <th className="pr-3">Status</th>
              <th className="pr-3">Test %</th>
              <th>Approved</th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.students ?? []).map((s: any) => (
              <tr key={s.id} className="border-t" data-testid="student-row">
                <td className="py-1 pr-3 font-semibold">{s.name}</td>
                <td className="pr-3">{s.roll_no}</td>
                <td className="pr-3">{s.branch}</td>
                <td className="pr-3">
                  <StudentBadge status={s.status} />
                </td>
                <td className="pr-3">{s.test_percent ?? ""}</td>
                <td>{s.approved ? "Yes" : "Waiting"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Preview({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="surface-card space-y-3 p-4">
      <h3 className="font-display text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Bulk({ id, drive, canManage }: { id: string; drive: any; canManage: boolean }) {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["campus"] });
  // invites
  const [channel, setChannel] = useState("email");
  const [inv, setInv] = useState<any>(null);
  const invPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/invites/preview`, { method: "POST", body: { channel } }),
    onSuccess: setInv,
    onError: toastError,
  });
  const invConfirm = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/invites/confirm`, {
        method: "POST",
        body: { batch_id: inv.batch_id, preview_hash: inv.preview_hash },
      }),
    onSuccess: (r) => {
      toast(`${r.invited} test invites sent`);
      setInv(null);
      done();
    },
    onError: toastError,
  });
  // results
  const [cutoff, setCutoff] = useState("50");
  const [res, setRes] = useState<any>(null);
  const resPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/results/preview`, {
        method: "POST",
        body: { cutoff_percent: Number(cutoff) },
      }),
    onSuccess: setRes,
    onError: toastError,
  });
  const resConfirm = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/results/confirm`, {
        method: "POST",
        body: { batch_id: res.batch_id, preview_hash: res.preview_hash },
      }),
    onSuccess: (r) => {
      toast(`Results published for ${r.published} students`);
      setRes(null);
      done();
    },
    onError: toastError,
  });
  // messages
  const templates = useQuery({
    queryKey: ["comms", "templates", "approved"],
    queryFn: () => app<{ templates: any[] }>("/comms/templates?status=approved"),
    enabled: can(roles, "comms.view"),
  });
  const [msg, setMsg] = useState({ status: "shortlisted", channel: "email", template_id: "" });
  const [bulkOut, setBulkOut] = useState<any>(null);
  const msgPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/messages/preview`, { method: "POST", body: msg }),
    onSuccess: setBulkOut,
    onError: toastError,
  });
  // offers
  const [offer, setOffer] = useState({
    designation: "",
    location: "",
    joining_date: "",
    annual_ctc: "",
  });
  const [off, setOff] = useState<any>(null);
  const offBody = () => ({
    designation: offer.designation,
    location: offer.location,
    joining_date: offer.joining_date,
    compensation: {
      annual_ctc: Number(offer.annual_ctc),
      components: [{ name: "Fixed", kind: "earning", annual: Number(offer.annual_ctc) }],
    },
  });
  const offPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/offers/preview`, { method: "POST", body: offBody() }),
    onSuccess: setOff,
    onError: toastError,
  });
  const offConfirm = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/offers/confirm`, {
        method: "POST",
        body: { batch_id: off.batch_id, preview_hash: off.preview_hash },
      }),
    onSuccess: (r) => {
      toast(`${r.created} offers sent to the approval chain`);
      setOff(null);
      done();
    },
    onError: toastError,
  });
  // interviews across panels and rooms
  const people = useQuery({
    queryKey: ["interviewers"],
    queryFn: () => app<{ items: any[] }>("/interviewers"),
    enabled: can(roles, "interviews.manage"),
  });
  const [sched, setSched] = useState<any>({ start: "", slot_minutes: 20, override: false });
  const [panels, setPanels] = useState<{ name: string; room: string; user_ids: string[] }[]>([
    { name: "Panel A", room: "Room 1", user_ids: [] },
  ]);
  const [plan, setPlan] = useState<any>(null);
  const schedBody = () => ({
    start: new Date(sched.start).toISOString(),
    slot_minutes: Number(sched.slot_minutes) || 20,
    override: !!sched.override,
    panels: panels.map((p) => ({ name: p.name, room: p.room || undefined, user_ids: p.user_ids })),
  });
  const schedPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/schedule/preview`, { method: "POST", body: schedBody() }),
    onSuccess: setPlan,
    onError: toastError,
  });
  const schedConfirm = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/schedule/confirm`, {
        method: "POST",
        body: { batch_id: plan.batch_id, preview_hash: plan.preview_hash },
      }),
    onSuccess: (r) => {
      toast(
        `${r.scheduled} interviews booked${r.failed.length ? `, ${r.failed.length} need a look` : ""}`,
      );
      setPlan(null);
      done();
    },
    onError: toastError,
  });
  // status letters
  const [letters, setLetters] = useState<Record<string, string>>({});
  const [lettersOut, setLettersOut] = useState<any>(null);
  const lettersPreview = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/letters/preview`, {
        method: "POST",
        body: {
          channel: "email",
          templates: Object.fromEntries(Object.entries(letters).filter(([, v]) => v)),
        },
      }),
    onSuccess: setLettersOut,
    onError: toastError,
  });
  if (!canManage) return <p className="text-sm text-muted-foreground">You can look, not change.</p>;
  return (
    <div className="space-y-4">
      <Preview title="1. Test invites">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Send by">
            <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="link">Links only</option>
            </Select>
          </Field>
          <Button
            variant="outline"
            onClick={() => invPreview.mutate()}
            disabled={!drive.assessment_id}
          >
            Preview invites
          </Button>
        </div>
        {!drive.assessment_id && (
          <p className="text-xs text-muted-foreground">
            Link a published test to this drive first.
          </p>
        )}
        {inv && (
          <div role="status" className="rounded-lg bg-accent/50 p-3 text-sm">
            <p>
              {inv.would_invite} students will get the test. Held back: {inv.skipped.late} late,{" "}
              {inv.skipped.awaiting_approval} waiting for approval.
            </p>
            <Button
              className="mt-2"
              onClick={() => invConfirm.mutate()}
              disabled={invConfirm.isPending}
            >
              Send {inv.would_invite} invites
            </Button>
          </div>
        )}
      </Preview>
      <Preview title="2. Results and shortlist">
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label="Cut-off (percent)"
            hint="A proposal only. Nothing is published until you confirm."
          >
            <Input
              type="number"
              min={0}
              max={100}
              value={cutoff}
              onChange={(e) => setCutoff(e.target.value)}
            />
          </Field>
          <Button variant="outline" onClick={() => resPreview.mutate()}>
            Preview the shortlist
          </Button>
        </div>
        {res && (
          <div
            role="status"
            className="rounded-lg bg-accent/50 p-3 text-sm"
            data-testid="results-preview"
          >
            <p>
              Shortlisted {res.counts.shortlisted}, waitlisted {res.counts.waitlisted}, not selected{" "}
              {res.counts.not_selected}. Not scored yet: {res.skipped.no_score}. Waiting for
              grading: {res.awaiting_grading}.
            </p>
            <p className="text-xs text-muted-foreground">
              Publishing does not reject anyone in the pipeline. The college and the students see
              the result.
            </p>
            <Button
              className="mt-2"
              onClick={() => resConfirm.mutate()}
              disabled={resConfirm.isPending}
            >
              Publish results
            </Button>
          </div>
        )}
      </Preview>
      <Preview title="3. Message a stage">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Students who are">
            <Select value={msg.status} onChange={(e) => setMsg({ ...msg, status: e.target.value })}>
              {[
                "registered",
                "late",
                "invited",
                "tested",
                "no_show",
                "shortlisted",
                "waitlisted",
                "not_selected",
              ].map((s) => (
                <option key={s} value={s}>
                  {s.replace("_", " ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Channel">
            <Select
              value={msg.channel}
              onChange={(e) => setMsg({ ...msg, channel: e.target.value })}
            >
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="sms">SMS</option>
            </Select>
          </Field>
          <Field label="Approved template">
            <Select
              value={msg.template_id}
              onChange={(e) => setMsg({ ...msg, template_id: e.target.value })}
            >
              <option value="">Choose</option>
              {(templates.data?.templates ?? [])
                .filter((t) => t.channel === msg.channel)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Button variant="outline" disabled={!msg.template_id} onClick={() => msgPreview.mutate()}>
            Prepare the bulk send
          </Button>
        </div>
        {bulkOut && (
          <p role="status" className="rounded-lg bg-accent/50 p-3 text-sm">
            {bulkOut.bulk_send.preview.will_send} of {bulkOut.students} students can be messaged.
            Confirm it in Inbox, Bulk sends: opt-outs and consent are applied there.
          </p>
        )}
      </Preview>
      <Preview title="4. Interviews across panels and rooms">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="First interview starts">
            <Input
              type="datetime-local"
              value={sched.start}
              onChange={(e) => setSched({ ...sched, start: e.target.value })}
            />
          </Field>
          <Field label="Minutes per student">
            <Input
              type="number"
              min={10}
              value={sched.slot_minutes}
              onChange={(e) => setSched({ ...sched, slot_minutes: e.target.value })}
            />
          </Field>
        </div>
        {panels.map((p, n) => (
          <div key={n} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3">
            <Field label="Panel name">
              <Input
                value={p.name}
                onChange={(e) =>
                  setPanels(panels.map((x, i) => (i === n ? { ...x, name: e.target.value } : x)))
                }
              />
            </Field>
            <Field label="Room">
              <Input
                value={p.room}
                onChange={(e) =>
                  setPanels(panels.map((x, i) => (i === n ? { ...x, room: e.target.value } : x)))
                }
              />
            </Field>
            <Field label="Interviewers" hint="Hold Ctrl or Cmd to pick more than one">
              <select
                multiple
                className="h-24 w-full rounded-lg border border-input bg-card px-2 text-sm"
                value={p.user_ids}
                onChange={(e) =>
                  setPanels(
                    panels.map((x, i) =>
                      i === n
                        ? { ...x, user_ids: [...e.target.selectedOptions].map((o) => o.value) }
                        : x,
                    ),
                  )
                }
              >
                {(people.data?.items ?? []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              setPanels([
                ...panels,
                {
                  name: `Panel ${String.fromCharCode(65 + panels.length)}`,
                  room: `Room ${panels.length + 1}`,
                  user_ids: [],
                },
              ])
            }
          >
            Add a panel
          </Button>
          <Button
            variant="outline"
            disabled={!sched.start || panels.some((p) => !p.user_ids.length)}
            onClick={() => schedPreview.mutate()}
          >
            Preview the schedule
          </Button>
        </div>
        {plan && (
          <div role="status" className="rounded-lg bg-accent/50 p-3 text-sm">
            <p>{plan.would_schedule} shortlisted students will be booked:</p>
            <ul className="list-disc pl-5">
              {plan.panels.map((p: any) => (
                <li key={p.panel}>
                  {p.panel}
                  {p.room ? ` (${p.room})` : ""}: {p.students} students
                  {p.first ? `, ${when(p.first)} to ${when(p.last)}` : ""}
                </li>
              ))}
            </ul>
            <Button
              className="mt-2"
              onClick={() => schedConfirm.mutate()}
              disabled={schedConfirm.isPending}
            >
              Book {plan.would_schedule} interviews
            </Button>
          </div>
        )}
      </Preview>
      <Preview title="5. Status letters">
        <div className="grid gap-3 sm:grid-cols-3">
          {(["shortlisted", "waitlisted", "not_selected"] as const).map((k) => (
            <Field key={k} label={`Letter for ${k.replace("_", " ")}`}>
              <Select
                value={letters[k] ?? ""}
                onChange={(e) => setLetters({ ...letters, [k]: e.target.value })}
              >
                <option value="">None</option>
                {(templates.data?.templates ?? [])
                  .filter((t) => t.channel === "email")
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </Select>
            </Field>
          ))}
        </div>
        <Button
          variant="outline"
          disabled={!Object.values(letters).some(Boolean)}
          onClick={() => lettersPreview.mutate()}
        >
          Prepare the letters
        </Button>
        {lettersOut && (
          <p role="status" className="rounded-lg bg-accent/50 p-3 text-sm">
            {lettersOut.letters
              .map((l: any) => `${l.result.replace("_", " ")}: ${l.students}`)
              .join(" · ")}
            . Confirm each in Inbox, Bulk sends.
          </p>
        )}
      </Preview>
      <Preview title="6. Offers">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Designation">
            <Input
              value={offer.designation}
              onChange={(e) => setOffer({ ...offer, designation: e.target.value })}
            />
          </Field>
          <Field label="Location">
            <Input
              value={offer.location}
              onChange={(e) => setOffer({ ...offer, location: e.target.value })}
            />
          </Field>
          <Field label="Joining date">
            <Input
              type="date"
              value={offer.joining_date}
              onChange={(e) => setOffer({ ...offer, joining_date: e.target.value })}
            />
          </Field>
          <Field label="Annual pay (INR)">
            <Input
              type="number"
              min={0}
              value={offer.annual_ctc}
              onChange={(e) => setOffer({ ...offer, annual_ctc: e.target.value })}
            />
          </Field>
        </div>
        <Button
          variant="outline"
          disabled={
            !can(roles, "offers.manage") ||
            !offer.designation ||
            !offer.location ||
            !offer.joining_date ||
            !offer.annual_ctc
          }
          onClick={() => offPreview.mutate()}
        >
          Preview offers for the shortlist
        </Button>
        {off && (
          <div role="status" className="rounded-lg bg-accent/50 p-3 text-sm">
            <p>
              {off.would_create} offers will be drafted and sent to the approval chain.{" "}
              {off.already_have_open_offer} already have one. HR approves each offer; a person sends
              it.
            </p>
            <Button
              className="mt-2"
              onClick={() => offConfirm.mutate()}
              disabled={offConfirm.isPending}
            >
              Create {off.would_create} offers
            </Button>
          </div>
        )}
      </Preview>
    </div>
  );
}

function Page({ id, drive, canManage }: { id: string; drive: any; canManage: boolean }) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["campus"] });
  const gen = useMutation({
    mutationFn: () =>
      app<any>(`/campus/drives/${id}/microsite/generate`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Drive page text written from the job");
      done();
    },
    onError: toastError,
  });
  const pub = useMutation({
    mutationFn: (published: boolean) =>
      app<any>(`/campus/drives/${id}/microsite/publish`, { method: "POST", body: { published } }),
    onSuccess: (r) => {
      toast(r.published ? "Drive page is live" : "Drive page taken down");
      done();
    },
    onError: toastError,
  });
  const talk = useQuery({
    queryKey: ["campus", "talk", id],
    queryFn: () => app<any>(`/campus/drives/${id}/talk`),
  });
  const site = drive.microsite ?? {};
  return (
    <div className="space-y-4">
      <section className="surface-card space-y-2 p-4">
        <h3 className="font-display text-base font-semibold">Drive page</h3>
        <p className="text-sm text-muted-foreground">
          {drive.microsite_published
            ? `Live at ${drive.microsite_link}`
            : "Not published. Write the text from the job, check it, then publish."}
        </p>
        {site.headline && <p className="text-sm font-semibold">{site.headline}</p>}
        {canManage && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => gen.mutate()}>
              Write the text from the job
            </Button>
            <Button size="sm" onClick={() => pub.mutate(!drive.microsite_published)}>
              {drive.microsite_published ? "Take the page down" : "Publish the page"}
            </Button>
          </div>
        )}
      </section>
      <section className="surface-card space-y-2 p-4">
        <h3 className="font-display text-base font-semibold">Pre-placement talk</h3>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {(talk.data?.slides ?? []).map((s: any) => (
            <li key={s.title}>
              <strong>{s.title}</strong>
              <ul className="list-disc pl-5 text-muted-foreground">
                {s.bullets.map((b: string) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
              <p className="text-xs italic text-muted-foreground">Notes: {s.notes}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
