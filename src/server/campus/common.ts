/** Shared bits of campus and bulk hiring: statuses, the system actor for public forms, slugs, preview hashes. Docs: docs/CAMPUS.md. */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { campusDrives, colleges } from "../db/schema";
import { E, uuidOr404, type Actor } from "../ats/ctx";

export const DRIVE_STATUSES = [
  "draft",
  "registration_open",
  "testing",
  "results",
  "closed",
] as const;
export type DriveStatus = (typeof DRIVE_STATUSES)[number];
export const DRIVE_MODES = ["online", "on_campus"] as const;
export const STAGE_KINDS = ["registration", "test", "gd", "interview", "results"] as const;
export const TIERS = ["tier1", "tier2", "tier3", "unknown"] as const;
export const MOU_STATUSES = ["none", "draft", "signed", "expired"] as const;
export const STUDENT_STATUSES = [
  "registered",
  "late",
  "invited",
  "tested",
  "no_show",
  "shortlisted",
  "waitlisted",
  "not_selected",
  "offered",
  "withdrawn",
] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];
export const RESULT_STATUSES = ["shortlisted", "waitlisted", "not_selected"] as const;

/** The default stages of a drive; a person can rename or remove them before the drive starts. */
export const DEFAULT_STAGES: { kind: (typeof STAGE_KINDS)[number]; name: string }[] = [
  { kind: "registration", name: "Registration" },
  { kind: "test", name: "Online test" },
  { kind: "interview", name: "Interviews" },
  { kind: "results", name: "Results" },
];

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Hash of the people an action will touch (plus the settings that shape it), so a confirm acts on exactly what the person previewed. */
export const previewHash = (kind: string, ids: string[], extra: unknown = {}) =>
  sha(JSON.stringify({ kind, ids: [...ids].sort(), extra }));

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "drive";

/** The acting identity for public forms and portals: it has full rights inside the module, so only code that checked a token builds it. */
export function campusSystemActor(db: Db, workspaceId: string, label: string): Actor {
  return { db, workspaceId, userId: null, email: "", name: label, roles: ["magnet_admin"], label };
}

export const chunk = <T>(a: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export async function loadDrive(actor: Pick<Actor, "db" | "workspaceId">, id: string) {
  const [d] = await actor.db
    .select()
    .from(campusDrives)
    .where(
      and(
        eq(campusDrives.id, uuidOr404(id, "drive")),
        eq(campusDrives.workspaceId, actor.workspaceId),
      ),
    );
  if (!d) throw E.notFound("No such campus drive");
  return d;
}
export async function loadCollege(actor: Pick<Actor, "db" | "workspaceId">, id: string) {
  const [c] = await actor.db
    .select()
    .from(colleges)
    .where(
      and(eq(colleges.id, uuidOr404(id, "college")), eq(colleges.workspaceId, actor.workspaceId)),
    );
  if (!c) throw E.notFound("No such college");
  return c;
}
export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
export const refOf = (id: string) => id.replace(/-/g, "").slice(-8).toUpperCase();

/** A plain word for a student status, shown to the TPO and on the dashboard. */
export const STATUS_LABEL: Record<string, string> = {
  registered: "Registered",
  late: "Registered late",
  invited: "Test invite sent",
  tested: "Test done",
  no_show: "Did not attend",
  shortlisted: "Shortlisted",
  waitlisted: "Waitlisted",
  not_selected: "Not selected",
  offered: "Offer in progress",
  withdrawn: "Withdrawn",
};
