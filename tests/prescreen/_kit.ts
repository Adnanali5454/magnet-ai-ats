/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for pre-screen tests: a job with an approved rubric, candidates with a phone and WhatsApp consent, the Gupshup hook with its address secret. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TestDb } from "../helpers/setup-test-db";
import type { Actor } from "../../src/server/ats/ctx";
import * as C from "../../src/server/ats/candidates";
import * as A from "../../src/server/ats/applications";
import { handleCommsHook } from "../../src/server/comms/hook";
import { webhookToken } from "../../src/server/comms/webhook-auth";
import { runConnectorAction } from "../../src/server/connectors/actions";
import { approvedRubric } from "../helpers/screening-kit";
import { connect, giveConsent, makeActors, openJob, stubFetch } from "../comms/_kit";

export { makeActors, openJob, giveConsent, stubFetch, approvedRubric };
export const FX = join(__dirname, "..", "fixtures", "prescreen");
export const fx = <T = any>(f: string): T => JSON.parse(readFileSync(join(FX, f), "utf8"));
export const fxText = (f: string) => readFileSync(join(FX, f), "utf8");

let n = 0;
/** A candidate with an application, a phone number (digits after 97000000) and WhatsApp consent. */
export async function applicant(
  t: TestDb,
  a: Actor,
  jobId: string,
  opts: { consent?: boolean } = {},
) {
  n++;
  const phone = `97000${String(10000 + n)}`;
  const r = await C.createCandidate(a, {
    fullName: `Pre Screen ${n}`,
    email: `prescreen${n}-${Date.now()}@example.test`,
    phone,
    totalExperienceMonths: 36,
    noticePeriodDays: 30,
    skills: ["typescript"],
  });
  if (opts.consent !== false) await giveConsent(t, r.candidate.id, "whatsapp");
  const app = await A.addApplication(a, { candidateId: r.candidate.id, jobId });
  return { candidateId: r.candidate.id as string, applicationId: app.id as string, phone };
}

/** Sets up the Gupshup connector without a signing secret and returns the callback function that carries the address secret. */
export async function gupshupHook(t: TestDb, admin: Actor) {
  const f = stubFetch(() => ({ body: { status: "success" } }));
  await connect(
    t,
    admin,
    "gupshup",
    { appName: "MagnetDemo", senderNumber: "919800000000" },
    { api_key: "sk_test_key_prescreen" },
  );
  f.restore();
  const out = (await runConnectorAction(
    t.db,
    t.workspaceId,
    "gupshup",
    "rotate_webhook_token",
    {},
    { dryRun: false, userId: admin.userId },
  )) as { callback_url: string };
  const wt = new URL(out.callback_url).searchParams.get("wt")!;
  return async (payload: unknown) => {
    const res = await handleCommsHook(
      new Request(`http://localhost/hooks/comms/x?wt=${wt}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
      t.workspaceId,
      "gupshup",
      webhookToken(t.workspaceId, "gupshup"),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
}

let ev = 0;
/** A Gupshup inbound text message from a phone number. */
export const inboundText = (phone: string, text: string, id = `in-${++ev}`) => ({
  app: "MagnetDemo",
  timestamp: 1793000200000 + ev,
  version: 2,
  type: "message",
  payload: {
    id,
    source: `91${phone}`,
    type: "text",
    payload: { text },
    sender: { phone: `91${phone}`, name: "Invented Person" },
  },
});
export const inboundVoice = (phone: string, id = `voice-${++ev}`) => {
  const m = fx("gupshup-voice-note.json");
  m.payload.id = id;
  m.payload.source = `91${phone}`;
  m.payload.sender.phone = `91${phone}`;
  return m;
};
