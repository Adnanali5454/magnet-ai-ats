/* eslint-disable @typescript-eslint/no-explicit-any */
/** The public side of a drive: the microsite data and the registration form. No login. Rate limited, with a honeypot, and the answer is the same for a new and a repeat registration. */
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { AtsError } from "../ats/ctx";
import type { Db } from "../db/client";
import { campusDrives, colleges, jobs } from "../db/schema";
import { captchaOk, hit } from "../careers/guards";
import { log } from "../log";
import { writeAudit } from "../services/audit";
import { StudentRow, enrolStudent } from "./students";
import { iso, refOf } from "./common";

const num = (n: string, d: number) => (Number(process.env[n]) > 0 ? Number(process.env[n]) : d);
const WINDOW = 10 * 60_000;
export const registerLimits = () => ({
  /** a college shares one network address, so this is per drive and generous */
  perIp: num("CAMPUS_REGISTER_PER_IP", 800),
  perEmail: num("CAMPUS_REGISTER_PER_EMAIL", 5),
  read: num("CAMPUS_PUBLIC_READ_PER_IP", 300),
  /** all registrations of ONE drive in an hour, whatever the address: stops a spread out flood and tells the team when it happens */
  perDriveHour: num("CAMPUS_REGISTER_PER_DRIVE_HOUR", 1500),
});
const alerted = new Map<string, number>();

async function bySlug(db: Db, slug: string) {
  if (!/^[a-z0-9-]{3,70}$/.test(slug))
    throw new AtsError(404, "not_found", "This drive page is not available.");
  const [d] = await db.select().from(campusDrives).where(eq(campusDrives.slug, slug));
  if (!d || !d.micrositePublished || d.status === "draft")
    throw new AtsError(404, "not_found", "This drive page is not available.");
  return d;
}

export type RegState = "not_open" | "open" | "late" | "closed";
export function registrationState(
  d: Pick<
    typeof campusDrives.$inferSelect,
    "status" | "registrationOpensAt" | "registrationClosesAt"
  >,
  now = new Date(),
): RegState {
  if (["results", "closed"].includes(d.status)) return "closed";
  if (d.registrationOpensAt && now < d.registrationOpensAt) return "not_open";
  if (d.status === "testing") return "late";
  if (d.registrationClosesAt && now > d.registrationClosesAt) return "late";
  return "open";
}

export async function publicDriveInfo(db: Db, slug: string) {
  const d = await bySlug(db, slug);
  const [c] = await db.select().from(colleges).where(eq(colleges.id, d.collegeId));
  const [j] = d.jobId ? await db.select().from(jobs).where(eq(jobs.id, d.jobId)) : [];
  const [n] = await db.execute<{ n: number }>(
    sql`select count(*)::int n from campus_students where drive_id = ${d.id}`,
  );
  const state = registrationState(d);
  return {
    name: d.name,
    college: c?.name ?? "",
    job_title: j?.title ?? null,
    mode: d.mode,
    venue: d.venue,
    timezone: d.timezone,
    starts_at: iso(d.startsAt),
    ends_at: iso(d.endsAt),
    microsite: d.microsite,
    registration: {
      state,
      opens_at: iso(d.registrationOpensAt),
      closes_at: iso(d.registrationClosesAt),
      full: !!d.capacity && n.n >= d.capacity,
      message:
        state === "open"
          ? "Registration is open."
          : state === "late"
            ? "Registration has closed. You can still register: you will be on the waiting list and the placement team will decide."
            : state === "not_open"
              ? "Registration has not opened yet."
              : "Registration is closed.",
    },
  };
}

export const RegisterInput = StudentRow.extend({
  consent: z.literal(true, {
    message: "Please tick the box that lets us consider your application.",
  }),
  whatsapp_ok: z.boolean().optional(),
  /** the answer of the captcha widget, read only when CAREERS_CAPTCHA=on and a verifier is registered */
  captcha_token: z.string().max(4000).optional(),
  /** honeypot: a robot fills every field */
  website: z.string().max(200).optional(),
});

export async function registerPublic(db: Db, slug: string, body: unknown, ip: string | null) {
  const L = registerLimits();
  const d = await bySlug(db, slug);
  if (!hit(`campus:reg:${d.id}:${ip ?? "unknown"}`, L.perIp, WINDOW))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many registrations from this connection. Please wait a few minutes.",
    );
  const parsed = RegisterInput.safeParse(
    body && typeof body === "object"
      ? { ...(body as object), phone: (body as any).phone || undefined }
      : body,
  );
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AtsError(422, "invalid_request", issue?.message ?? "Please check the form.", {
      field: issue?.path.join("."),
    });
  }
  const { whatsapp_ok, website, captcha_token, ...row } = parsed.data;
  if (website && website.trim())
    return {
      ok: true,
      reference: refOf(crypto.randomUUID()),
      status: "registered",
      message: "You are registered.",
    };
  if (!(await captchaOk(captcha_token, ip)))
    throw new AtsError(400, "captcha", "Please complete the check and send again.");
  if (!hit(`campus:reg:hour:${d.id}`, L.perDriveHour, 3_600_000)) {
    // one alert per drive per hour, in the log and in the audit trail
    if (Date.now() - (alerted.get(d.id) ?? 0) > 3_600_000) {
      alerted.set(d.id, Date.now());
      log.warn("campus registration cap reached", { drive_id: d.id, cap: L.perDriveHour });
      await writeAudit(db, {
        workspaceId: d.workspaceId,
        actorLabel: "system:campus",
        action: "campus.registration_cap_reached",
        entityType: "campus_drive",
        entityId: d.id,
        after: { cap_per_hour: L.perDriveHour },
      }).catch(() => undefined);
    }
    throw new AtsError(
      429,
      "rate_limited",
      "Registration is very busy right now. Please try again in a little while.",
    );
  }
  if (!hit(`campus:reg:email:${d.id}:${row.email.toLowerCase()}`, L.perEmail, WINDOW))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many tries with this email address. Please wait a few minutes.",
    );
  let state = registrationState(d);
  // a full drive puts newcomers on the waiting list instead of turning them away
  if (state === "open" && d.capacity) {
    const [n] = await db.execute<{ n: number }>(
      sql`select count(*)::int n from campus_students where drive_id = ${d.id} and late = false and status <> 'withdrawn'`,
    );
    if (n.n >= d.capacity) state = "late";
  }
  if (state === "closed")
    throw new AtsError(410, "closed", "Registration for this drive is closed.");
  if (state === "not_open") throw new AtsError(409, "not_open", "Registration has not opened yet.");
  const r = await enrolStudent(db, d, row, {
    source: "form",
    approved: !d.tpoApproval,
    late: state === "late",
    whatsappOk: whatsapp_ok,
    label: "campus (registration form)",
  });
  return {
    ok: true,
    reference: refOf(r.student_id ?? crypto.randomUUID()),
    status: state === "late" ? "late" : "registered",
    message:
      state === "late"
        ? "You are on the waiting list. The placement team will tell you if you can join."
        : "You are registered. We will send your test details by email.",
  };
}
