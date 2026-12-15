/** Responses, export, deletion, analytics and sharing for staff. Answers are personal data: they need `forms.responses`, and reads of a single response and exports are audited. */
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import QRCode from "qrcode";
import { E, audit, need, uuidOr404, type Actor } from "../ats/ctx";
import { formFiles, formResponses, formVersions, formViews } from "../db/schema";
import { careersBaseUrl } from "../careers/site";
import { getStorage } from "../intake/storage";
import { answerText } from "./wire";
import { loadForm, parseSettings, readDefinition } from "./common";
import { readAnswers } from "./public";
import { allQuestions } from "@/lib/forms/logic";
import { embedSnippets, formLink, prefilledLink, shareTexts } from "@/lib/forms/share";
import type { FormDefinition } from "@/lib/forms/types";

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

async function defOf(actor: Actor, versionId: string): Promise<FormDefinition> {
  const [v] = await actor.db.select().from(formVersions).where(eq(formVersions.id, versionId));
  return readDefinition(v.definition);
}

function shapeRow(r: typeof formResponses.$inferSelect) {
  return {
    id: r.id,
    status: r.status,
    variant: r.variant,
    started_at: r.startedAt.toISOString(),
    completed_at: iso(r.completedAt),
    last_saved_at: r.lastSavedAt.toISOString(),
    duration_sec: r.durationMs == null ? null : Math.round(r.durationMs / 1000),
    answered: r.answeredCount,
    score: r.score == null ? null : Number(r.score),
    max_score: r.maxScore == null ? null : Number(r.maxScore),
    ending: r.endingId,
    knocked_out: (r.knockedOut as string[]).length,
    source: r.source,
    campaign: r.campaign,
    device: r.device,
    candidate_id: r.candidateId,
    application_id: r.applicationId,
    wiring: r.wiring,
    last_question: r.currentQuestion,
    recovery: r.recoveryState,
  };
}

export async function listResponses(
  actor: Actor,
  formId: string,
  f: { status?: string; limit?: number; offset?: number } = {},
) {
  need(actor, "forms.responses");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const where = [eq(formResponses.formId, form.id)];
  if (f.status) where.push(eq(formResponses.status, f.status));
  const rows = await actor.db
    .select()
    .from(formResponses)
    .where(and(...where))
    .orderBy(desc(formResponses.startedAt))
    .limit(Math.min(f.limit ?? 50, 200))
    .offset(f.offset ?? 0);
  // a short preview (name and email) so a person can tell responses apart; the full answers are one call away
  const out = [];
  for (const r of rows) {
    const def = await defOf(actor, r.versionId).catch(() => null);
    const a = def ? readAnswers(r) : {};
    const name = def
      ? allQuestions(def)
          .map((q) =>
            q.type === "contact"
              ? [
                  (a[q.id] as Record<string, string> | undefined)?.first_name,
                  (a[q.id] as Record<string, string> | undefined)?.last_name,
                ]
                  .filter(Boolean)
                  .join(" ")
              : q.mapsTo === "full_name"
                ? String(a[q.id] ?? "")
                : "",
          )
          .find(Boolean)
      : "";
    out.push({ ...shapeRow(r), preview: { name: name || null } });
  }
  return { responses: out };
}

export async function getResponse(actor: Actor, formId: string, responseId: string) {
  need(actor, "forms.responses");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const [r] = await actor.db
    .select()
    .from(formResponses)
    .where(
      and(
        eq(formResponses.id, uuidOr404(responseId, "response")),
        eq(formResponses.formId, form.id),
      ),
    );
  if (!r) throw E.notFound("No such response");
  const def = await defOf(actor, r.versionId);
  const answers = readAnswers(r);
  const files = await actor.db.select().from(formFiles).where(eq(formFiles.responseId, r.id));
  await audit(actor, "forms.response_read", "form_response", r.id);
  return {
    ...shapeRow(r),
    hidden: r.hidden,
    answers: allQuestions(def)
      .filter((q) => answers[q.id] !== undefined)
      .map((q) => ({
        id: q.id,
        type: q.type,
        question: q.title,
        value: answers[q.id],
        text: answerText(q, answers[q.id]),
        knocked_out: (r.knockedOut as string[]).includes(q.id),
      })),
    files: files.map((x) => ({
      id: x.id,
      question_id: x.questionId,
      name: x.name,
      mime: x.mime,
      kind: x.kind,
      size: x.sizeBytes,
      scan: x.scan,
    })),
  };
}

/** A short lived link to one uploaded file of a response, for a person with access. */
export async function responseFileUrl(actor: Actor, formId: string, fileId: string) {
  need(actor, "forms.responses");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const [x] = await actor.db
    .select()
    .from(formFiles)
    .where(and(eq(formFiles.id, uuidOr404(fileId, "file")), eq(formFiles.formId, form.id)));
  if (!x) throw E.notFound("No such file");
  await audit(actor, "forms.file_read", "form_file", x.id);
  return {
    url: await getStorage().presignGet(x.storageKey, {
      expiresInSeconds: 300,
      filename: x.name,
      contentType: x.mime,
    }),
    name: x.name,
    mime: x.mime,
  };
}

export async function deleteResponse(
  actor: Actor,
  formId: string,
  responseId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  need(actor, "forms.responses");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const [r] = await actor.db
    .select()
    .from(formResponses)
    .where(
      and(
        eq(formResponses.id, uuidOr404(responseId, "response")),
        eq(formResponses.formId, form.id),
      ),
    );
  if (!r) throw E.notFound("No such response");
  if (r.candidateId)
    throw E.conflict(
      "This response created a candidate. Delete or anonymise the candidate to remove the data.",
    );
  if (opts.dryRun) return { dry_run: true, would: "delete the response and its files" };
  const files = await actor.db.select().from(formFiles).where(eq(formFiles.responseId, r.id));
  for (const x of files)
    await getStorage()
      .delete(x.storageKey)
      .catch(() => undefined);
  await actor.db.delete(formResponses).where(eq(formResponses.id, r.id));
  await audit(actor, "forms.response_deleted", "form_response", r.id, {
    status: r.status,
    files: files.length,
  });
  return { deleted: true };
}

const csvCell = (v: unknown) => {
  let s = v === undefined || v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export async function exportResponses(actor: Actor, formId: string) {
  need(actor, "forms.responses");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const rows = await actor.db
    .select()
    .from(formResponses)
    .where(and(eq(formResponses.formId, form.id), eq(formResponses.status, "completed")))
    .orderBy(desc(formResponses.completedAt))
    .limit(10_000);
  const defs = new Map<string, FormDefinition>();
  const cols = new Map<string, string>();
  for (const r of rows) {
    if (!defs.has(r.versionId)) defs.set(r.versionId, await defOf(actor, r.versionId));
    for (const q of allQuestions(defs.get(r.versionId)!))
      if (q.type !== "group" && q.type !== "statement" && !cols.has(q.id)) cols.set(q.id, q.title);
  }
  const head = [
    "response",
    "completed_at",
    "variant",
    "score",
    "ending",
    "knocked_out",
    "source",
    "campaign",
    ...[...cols.values()],
  ];
  const lines = [head.map(csvCell).join(",")];
  for (const r of rows) {
    const a = readAnswers(r);
    const def = defs.get(r.versionId)!;
    const by = new Map(allQuestions(def).map((q) => [q.id, q]));
    lines.push(
      [
        r.id,
        iso(r.completedAt),
        r.variant,
        r.score,
        r.endingId,
        (r.knockedOut as string[]).length,
        r.source,
        r.campaign,
        ...[...cols.keys()].map((id) =>
          by.get(id) && a[id] !== undefined ? answerText(by.get(id)!, a[id]) : "",
        ),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  await audit(actor, "forms.exported", "form", form.id, undefined, { rows: rows.length });
  return { filename: `${form.slug}-responses.csv`, csv: lines.join("\n"), rows: rows.length };
}

// ---- analytics ------------------------------------------------------------------------------------------------------------------
const rate = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
/** Two-sided z test of two completion rates; only meaningful with enough starts. */
export function compareRates(a: { n: number; k: number }, b: { n: number; k: number }) {
  if (a.n < 30 || b.n < 30)
    return {
      significant: false,
      leader: null as null | "A" | "B",
      note: "Wait for at least 30 starts on each side.",
    };
  const p1 = a.k / a.n;
  const p2 = b.k / b.n;
  const p = (a.k + b.k) / (a.n + b.n);
  const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  if (se === 0) return { significant: false, leader: null, note: "No difference yet." };
  const z = (p2 - p1) / se;
  const sig = Math.abs(z) >= 1.96;
  return {
    significant: sig,
    leader: sig ? (p2 > p1 ? ("B" as const) : ("A" as const)) : null,
    note: sig
      ? "The difference is unlikely to be chance (95%)."
      : "Not enough difference to call a winner yet.",
  };
}

export async function formAnalytics(actor: Actor, formId: string, range: { days?: number } = {}) {
  need(actor, "forms.view");
  const form = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const days = Math.min(Math.max(range.days ?? 30, 1), 365);
  const since = new Date(Date.now() - days * 86_400_000);
  const sinceDay = since.toISOString().slice(0, 10);
  const views = await actor.db
    .select({
      variant: formViews.variant,
      device: formViews.device,
      n: sql<number>`sum(${formViews.views})::int`,
    })
    .from(formViews)
    .where(and(eq(formViews.formId, form.id), sql`${formViews.day} >= ${sinceDay}`))
    .groupBy(formViews.variant, formViews.device);
  const rows = await actor.db
    .select({
      id: formResponses.id,
      versionId: formResponses.versionId,
      variant: formResponses.variant,
      status: formResponses.status,
      visited: formResponses.visited,
      device: formResponses.device,
      source: formResponses.source,
      score: formResponses.score,
      knocked: formResponses.knockedOut,
      started: formResponses.startedAt,
      completed: formResponses.completedAt,
      last: formResponses.lastSavedAt,
      duration: formResponses.durationMs,
    })
    .from(formResponses)
    .where(
      and(
        eq(formResponses.formId, form.id),
        sql`${formResponses.status} <> 'spam'`,
        gte(formResponses.startedAt, since),
      ),
    )
    .orderBy(desc(formResponses.startedAt))
    .limit(50_000);
  const totalViews = views.reduce((a, v) => a + v.n, 0);
  const completed = rows.filter((r) => r.status === "completed");
  const abandonedBefore = Date.now() - 30 * 60_000;
  const [live] = await actor.db
    .select()
    .from(formVersions)
    .where(
      and(
        eq(formVersions.formId, form.id),
        eq(formVersions.variant, "A"),
        eq(formVersions.status, "published"),
      ),
    );
  const [draft] = await actor.db
    .select()
    .from(formVersions)
    .where(
      and(
        eq(formVersions.formId, form.id),
        eq(formVersions.variant, "A"),
        eq(formVersions.status, "draft"),
      ),
    );
  const def = readDefinition((live ?? draft).definition);
  const per = new Map<string, { reached: number; dropped: number }>();
  for (const q of def.questions) per.set(q.id, { reached: 0, dropped: 0 });
  for (const r of rows) {
    const visited = (r.visited as string[]) ?? [];
    for (const id of visited) {
      const c = per.get(id);
      if (c) c.reached++;
    }
    if (r.status === "partial" && r.last.getTime() < abandonedBefore) {
      const lastTop = [...visited].reverse().find((id) => per.has(id)) ?? def.questions[0]?.id;
      const c = lastTop ? per.get(lastTop) : undefined;
      if (c) c.dropped++;
    }
  }
  const group = <K extends string>(keyOf: (r: (typeof rows)[number]) => K | null) => {
    const m = new Map<string, { starts: number; completed: number }>();
    for (const r of rows) {
      const k = keyOf(r) ?? "unknown";
      const c = m.get(k) ?? { starts: 0, completed: 0 };
      c.starts++;
      if (r.status === "completed") c.completed++;
      m.set(k, c);
    }
    return [...m.entries()]
      .map(([key, v]) => ({ key, ...v, rate: rate(v.completed, v.starts) }))
      .sort((a, b) => b.starts - a.starts);
  };
  const byDay = new Map<string, { starts: number; completed: number }>();
  for (const r of rows) {
    const d = r.started.toISOString().slice(0, 10);
    const c = byDay.get(d) ?? { starts: 0, completed: 0 };
    c.starts++;
    if (r.status === "completed") c.completed++;
    byDay.set(d, c);
  }
  const variants = ["A", "B"].map((v) => {
    const s = rows.filter((r) => r.variant === v);
    const c = s.filter((r) => r.status === "completed");
    const vw = views.filter((x) => x.variant === v).reduce((a, x) => a + x.n, 0);
    return {
      variant: v,
      views: vw,
      starts: s.length,
      completed: c.length,
      completion_rate: rate(c.length, s.length),
      view_to_complete: rate(c.length, vw),
    };
  });
  const durs = completed.map((r) => r.duration).filter((x): x is number => typeof x === "number");
  const scores = completed
    .map((r) => (r.score == null ? null : Number(r.score)))
    .filter((x): x is number => x !== null);
  return {
    days,
    views: totalViews,
    starts: rows.length,
    completed: completed.length,
    completion_rate: rate(completed.length, rows.length),
    view_to_start: rate(rows.length, totalViews),
    avg_duration_sec: durs.length
      ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length / 1000)
      : null,
    avg_score: scores.length
      ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
      : null,
    knocked_out: completed.filter((r) => (r.knocked as string[]).length > 0).length,
    questions: def.questions.map((q) => {
      const c = per.get(q.id)!;
      return {
        id: q.id,
        title: q.title.slice(0, 120),
        type: q.type,
        reached: c.reached,
        dropped: c.dropped,
        drop_rate: rate(c.dropped, c.reached),
      };
    }),
    devices: group((r) => r.device),
    sources: group((r) => r.source),
    variants,
    ab: compareRates(
      { n: variants[0].starts, k: variants[0].completed },
      { n: variants[1].starts, k: variants[1].completed },
    ),
    timeline: [...byDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, v]) => ({ day, ...v })),
  };
}

// ---- sharing --------------------------------------------------------------------------------------------------------------------
export async function shareInfo(
  actor: Actor,
  formId: string,
  params: { source?: string; campaign?: string } = {},
) {
  need(actor, "forms.view");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const s = parseSettings(f.settings);
  const base = careersBaseUrl();
  const link = formLink(base, f.slug, {
    source: params.source,
    campaign: params.campaign ?? s.campaign ?? undefined,
  });
  const qr = await QRCode.toString(link, {
    type: "svg",
    margin: 1,
    width: 240,
    errorCorrectionLevel: "M",
  });
  return {
    status: f.status,
    live: f.status === "published",
    link,
    prefilled_example: prefilledLink(base, f.slug, {
      source: "linkedin",
      campaign: params.campaign ?? s.campaign ?? "launch",
      job: "JOB-0001",
    }),
    qr_svg: qr,
    embeds: embedSnippets(base, f.slug),
    share: shareTexts(f.name, link),
    hidden_fields:
      "Add ?source=linkedin&campaign=october&job=JOB-0001&referrer=example.com to any link. Answers can be pre-filled with a.<question id>=value.",
  };
}

export async function purgeStalePartials(db: import("../db/client").Db, olderThanDays = 90) {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000);
  const stale = await db
    .select({ id: formResponses.id })
    .from(formResponses)
    .where(
      and(
        inArray(formResponses.status, ["partial", "spam"]),
        lt(formResponses.lastSavedAt, cutoff),
      ),
    )
    .limit(2000);
  if (!stale.length) return { purged: 0 };
  const ids = stale.map((x) => x.id);
  const files = await db.select().from(formFiles).where(inArray(formFiles.responseId, ids));
  for (const x of files)
    await getStorage()
      .delete(x.storageKey)
      .catch(() => undefined);
  await db.delete(formResponses).where(inArray(formResponses.id, ids));
  return { purged: ids.length };
}
