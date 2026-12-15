/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The drive microsite and the pre-placement talk material, both generated from the job and the drive (no model needed, so they are exact and free).
 * A person edits the text and publishes. The public page shows only what the job already makes public: salary only when the job shows it.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { E, audit, need, type Actor } from "../ats/ctx";
import { campusDrives, campusStages, colleges, jobs } from "../db/schema";
import { asc } from "drizzle-orm";
import { loadDrive } from "./common";
import { micrositeLink } from "./drive";

export const MicrositeInput = z.object({
  headline: z.string().trim().min(3).max(160).optional(),
  subhead: z.string().trim().max(300).optional(),
  about_role: z.string().trim().max(3000).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  eligibility: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  how_it_works: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  what_to_bring: z.array(z.string().trim().min(1).max(120)).max(15).optional(),
  faq: z
    .array(z.object({ q: z.string().trim().min(1).max(200), a: z.string().trim().min(1).max(600) }))
    .max(12)
    .optional(),
});
export type Microsite = z.infer<typeof MicrositeInput>;

const plain = (t: string) =>
  t
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const when = (d: Date | null, tz: string) =>
  d
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: tz,
      }).format(d)
    : null;

async function context(actor: Pick<Actor, "db">, driveId: string, ws: string) {
  const d = await loadDrive({ db: actor.db, workspaceId: ws }, driveId);
  const [college] = await actor.db.select().from(colleges).where(eq(colleges.id, d.collegeId));
  const [job] = d.jobId ? await actor.db.select().from(jobs).where(eq(jobs.id, d.jobId)) : [];
  const stages = await actor.db
    .select()
    .from(campusStages)
    .where(eq(campusStages.driveId, d.id))
    .orderBy(asc(campusStages.position));
  return { d, college, job, stages };
}

export function buildMicrosite(c: Awaited<ReturnType<typeof context>>): Microsite {
  const { d, college, job, stages } = c;
  const desc =
    job && job.descriptionStatus === "approved" ? plain(job.description).slice(0, 900) : "";
  const place = (job?.locations as { city?: string }[] | undefined)
    ?.map((l) => l.city)
    .filter(Boolean)
    .join(", ");
  return {
    headline: `${job?.title ?? "Campus hiring"} at ${college.name}`,
    subhead: `the company hiring drive${d.startsAt ? ` on ${when(d.startsAt, d.timezone)}` : ""}${d.venue ? `, ${d.venue}` : ""}.`,
    about_role:
      desc ||
      (job
        ? `We are hiring a ${job.title}${job.team ? ` for the ${job.team} team` : ""}${place ? ` in ${place}` : ""}.`
        : "Details will be shared soon."),
    skills: ((job?.skillsMust as string[]) ?? []).slice(0, 12),
    eligibility: [
      "Final year and pass-out students of the college",
      "Register with your own email and phone number",
      ...(d.tpoApproval ? ["Your placement office approves your registration"] : []),
    ],
    how_it_works: stages.map((s) => s.name),
    what_to_bring: [
      "A photo ID or college ID card",
      "A charged phone",
      ...(d.mode === "on_campus" ? ["A printed copy of your resume"] : []),
    ],
    faq: [
      { q: "Do I need to pay anything?", a: "No. Registration and the drive are free." },
      {
        q: "What if I register after the deadline?",
        a: "You will be put on a waiting list. The placement team decides if late students can join.",
      },
      { q: "Can I stop messages?", a: "Yes. Reply STOP to any message and we stop at once." },
    ],
  };
}

export async function generateMicrosite(
  actor: Actor,
  driveId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const c = await context(actor, driveId, actor.workspaceId);
  const site = buildMicrosite(c);
  if (opts.dryRun) return { dry_run: true, microsite: site };
  await actor.db
    .update(campusDrives)
    .set({ microsite: site as any })
    .where(eq(campusDrives.id, c.d.id));
  await audit(actor, "campus.microsite_generated", "campus_drive", c.d.id);
  return { dry_run: false, microsite: site };
}

export async function updateMicrosite(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof MicrositeInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const patch = parseIn(MicrositeInput, raw);
  if (opts.dryRun)
    return { dry_run: true, would: `change ${Object.keys(patch).join(", ") || "nothing"}` };
  const next = { ...(d.microsite as object), ...patch };
  await actor.db
    .update(campusDrives)
    .set({ microsite: next as any })
    .where(eq(campusDrives.id, d.id));
  await audit(actor, "campus.microsite_edited", "campus_drive", d.id);
  return { dry_run: false, microsite: next };
}

export async function publishMicrosite(
  actor: Actor,
  driveId: string,
  on: boolean,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const c = await context(actor, driveId, actor.workspaceId);
  if (on && c.job && c.job.status !== "open")
    throw E.conflict("Open the job before you publish its drive page");
  if (opts.dryRun)
    return { dry_run: true, would: on ? "publish the drive page" : "take the drive page down" };
  const has = Object.keys(c.d.microsite as object).length > 0;
  const site = has ? c.d.microsite : buildMicrosite(c);
  await actor.db
    .update(campusDrives)
    .set({ micrositePublished: on, microsite: site as any })
    .where(eq(campusDrives.id, c.d.id));
  await audit(
    actor,
    on ? "campus.microsite_published" : "campus.microsite_unpublished",
    "campus_drive",
    c.d.id,
  );
  return { dry_run: false, published: on, link: on ? micrositeLink(c.d.slug) : null };
}

/** Pre-placement talk material: slides with speaker notes and a one page handout, from the job and the drive. */
export async function talkMaterial(actor: Actor, driveId: string) {
  need(actor, "campus.view");
  const c = await context(actor, driveId, actor.workspaceId);
  const s = buildMicrosite(c);
  const j = c.job;
  const slides = [
    {
      title: `Welcome to ${c.college.name}`,
      bullets: ["Who we are: the company", `Why we are here: ${s.headline}`],
      notes: "Keep this to two minutes. Say who you are and why you came.",
    },
    {
      title: "The role",
      bullets: [
        s.about_role!.slice(0, 220),
        ...(j
          ? [`Type: ${j.employmentType.replace("_", " ")}`, `Team: ${j.team ?? "to be shared"}`]
          : []),
      ],
      notes: "Tell a real story of someone doing this work.",
    },
    {
      title: "Skills we look for",
      bullets: s.skills!.length ? s.skills! : ["We will share the skill list soon"],
      notes: "Say what a strong beginner looks like. Do not promise outcomes.",
    },
    {
      title: "How the drive works",
      bullets: s.how_it_works!.map((x, n) => `${n + 1}. ${x}`),
      notes: "Walk through each stage and how long it takes.",
    },
    {
      title: "How to register",
      bullets: [
        `Open the drive page: ${micrositeLink(c.d.slug)}`,
        "Use your own email and phone number",
        ...(c.d.registrationClosesAt
          ? [`Register before ${when(c.d.registrationClosesAt, c.d.timezone)}`]
          : []),
      ],
      notes: "Show the QR code of the drive page on this slide.",
    },
    { title: "What to bring", bullets: s.what_to_bring!, notes: "Remind them about ID cards." },
    {
      title: "Questions",
      bullets: s.faq!.map((f) => f.q),
      notes: "Answer from the FAQ. For anything about pay, say HR will share details in the offer.",
    },
  ];
  const handout = [
    `# ${s.headline}`,
    "",
    s.subhead,
    "",
    "## How it works",
    ...s.how_it_works!.map((x, n) => `${n + 1}. ${x}`),
    "",
    "## Bring",
    ...s.what_to_bring!.map((x) => `- ${x}`),
    "",
    `Register: ${micrositeLink(c.d.slug)}`,
  ].join("\n");
  return {
    title: s.headline,
    slides,
    handout_markdown: handout,
    note: "Company values and policies are not copied here. Add them from HRIS when the bridge is connected.",
  };
}
