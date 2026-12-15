/**
 * Drop-off recovery: a person started a form, gave an email and stopped. After the delay a form owner chose, ONE message with a link to
 * carry on is queued through the candidate messaging abstraction. Rules: the message text was approved word for word by a person in the web
 * app (changing it removes the approval), nothing is sent for a form without that approval, one message per response, WhatsApp only when the
 * person ticked the WhatsApp consent on the form, and responses older than a week are left alone.
 */
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { blindIndex } from "../ats/pii";
import type { Db } from "../db/client";
import { formResponses, formVersions, forms } from "../db/schema";
import { careersBaseUrl } from "../careers/site";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { emit } from "../webhooks/outbound";
import { log } from "../log";
import { writeAudit } from "../services/audit";
import { allQuestions } from "@/lib/forms/logic";
import { formLink } from "@/lib/forms/share";
import { parseSettings, readDefinition, resumeToken } from "./common";
import { emailOf, readAnswers } from "./public";

const WEEK = 7 * 86_400_000;
const DAY = 86_400_000;
/** Messages one email address or one phone number may get from forms in a day. The address is typed by a visitor, so it is not proof of who they are. */
const perDay = () =>
  Number(process.env.FORMS_RECOVERY_PER_CONTACT_DAY) > 0
    ? Number(process.env.FORMS_RECOVERY_PER_CONTACT_DAY)
    : 2;
const fill = (t: string, v: Record<string, string>) =>
  t.replace(/\{\{\s*(name|link|form)\s*\}\}/g, (_m, k: string) => v[k] ?? "");

export async function recoverySweep(db: Db, now = new Date()) {
  const live = await db.select().from(forms).where(eq(forms.status, "published"));
  let sent = 0;
  let skipped = 0;
  for (const f of live) {
    const s = parseSettings(f.settings);
    if (!s.recovery.enabled || !s.recovery.approvedBy) continue;
    const before = new Date(now.getTime() - s.recovery.afterHours * 3_600_000);
    const rows = await db
      .select()
      .from(formResponses)
      .where(
        and(
          eq(formResponses.formId, f.id),
          eq(formResponses.status, "partial"),
          isNull(formResponses.recoveryState),
          lt(formResponses.lastSavedAt, before),
          gt(formResponses.lastSavedAt, new Date(now.getTime() - WEEK)),
          sql`${formResponses.answeredCount} > 0`,
        ),
      )
      .limit(200);
    for (const r of rows) {
      const [v] = await db.select().from(formVersions).where(eq(formVersions.id, r.versionId));
      const def = readDefinition(v.definition);
      const a = readAnswers(r);
      const email = emailOf(def, a);
      if (!email) {
        await db
          .update(formResponses)
          .set({ recoveryState: "skipped" })
          .where(eq(formResponses.id, r.id));
        skipped++;
        continue;
      }
      const link = formLink(careersBaseUrl(), f.slug, { r: resumeToken(r.id) });
      // the name a visitor typed is never put into a message sent to the address they typed: neutral wording only
      const vars = { name: "there", link, form: f.name };
      const skip = async () => {
        await db
          .update(formResponses)
          .set({ recoveryState: "skipped" })
          .where(eq(formResponses.id, r.id));
        skipped++;
      };
      const since = new Date(now.getTime() - DAY);
      const [mailed] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(formResponses)
        .where(
          and(
            eq(formResponses.emailIdx, r.emailIdx ?? blindIndex("email", email)),
            gt(formResponses.recoverySentAt, since),
          ),
        );
      if ((mailed?.n ?? 0) >= perDay()) {
        await skip();
        continue;
      }
      // the person already finished this form with that address: nothing to carry on
      const [done] = await db
        .select({ id: formResponses.id })
        .from(formResponses)
        .where(
          and(
            eq(formResponses.formId, f.id),
            eq(formResponses.emailIdx, r.emailIdx ?? blindIndex("email", email)),
            eq(formResponses.status, "completed"),
          ),
        )
        .limit(1);
      if (done) {
        await skip();
        continue;
      }
      let phoneIdx: string | null = null;
      try {
        await sendCandidateMessage({
          workspaceId: f.workspaceId,
          channel: "email",
          to: email,
          subject: fill(s.recovery.subject, vars),
          body: fill(s.recovery.body, vars),
          template: "form_recovery",
        });
        const wa = allQuestions(def).find(
          (q) => q.type === "legal" && q.consent?.purpose === "whatsapp",
        );
        const phone = allQuestions(def)
          .map((q) =>
            q.type === "phone" || q.mapsTo === "phone"
              ? a[q.id]
              : q.type === "contact"
                ? (a[q.id] as Record<string, string> | undefined)?.phone
                : undefined,
          )
          .find((x) => typeof x === "string") as string | undefined;
        // WhatsApp only with the consent tick on the form and at most a few messages a day to one number
        if (wa && a[wa.id] === true && phone) {
          const pIdx = blindIndex("phone", phone);
          const [texted] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(formResponses)
            .where(
              and(
                eq(formResponses.recoveryPhoneIdx, pIdx),
                gt(formResponses.recoverySentAt, since),
              ),
            );
          if ((texted?.n ?? 0) < perDay()) {
            await sendCandidateMessage({
              workspaceId: f.workspaceId,
              channel: "whatsapp",
              to: phone,
              body: fill(s.recovery.body, vars),
              template: "form_recovery",
            });
            phoneIdx = pIdx;
          }
        }
        await db
          .update(formResponses)
          .set({ recoveryState: "sent", recoverySentAt: now, recoveryPhoneIdx: phoneIdx })
          .where(eq(formResponses.id, r.id));
        sent++;
        await emit(db, f.workspaceId, "form.recovery_sent", {
          form_id: f.id,
          slug: f.slug,
          response_id: r.id,
        }).catch(() => undefined);
      } catch (e) {
        log.warn("form recovery message failed", { form: f.slug, error: String(e) });
        await db
          .update(formResponses)
          .set({ recoveryState: "skipped" })
          .where(eq(formResponses.id, r.id));
        skipped++;
      }
    }
    if (rows.length)
      await writeAudit(db, {
        workspaceId: f.workspaceId,
        actorLabel: "forms recovery",
        action: "forms.recovery_sweep",
        entityType: "form",
        entityId: f.id,
        after: { checked: rows.length, sent, skipped },
      });
  }
  return { sent, skipped };
}
