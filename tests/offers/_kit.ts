/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for Phase 4 tests: people, a job with an application in the Offer stage, the HRIS stand-in, a relay that carries its webhooks into Magnet. */
import { createServer, type Server } from "node:http";
import type { TestDb } from "../helpers/setup-test-db";
import type { Actor } from "../../src/server/ats/ctx";
import {
  startFakeBridge,
  FAKE_KEY,
  FAKE_SECRET,
  type FakeBridge,
} from "../../scripts/fake-hris-bridge";
import { clearBridgeCache } from "../../src/server/hris/bridge";
import { receiveHrisWebhook } from "../../src/server/offers/webhook";
import { and, eq } from "drizzle-orm";
import { connectors } from "../../src/server/db/schema";
import { buildContext } from "../../src/server/connectors/instance";
import * as O from "../../src/server/offers/service";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import { makeActors, newCandidate, openJob } from "../ats/_kit";

export { makeActors, openJob, newCandidate };
export const WEBHOOK_SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLXRoZS1zdGFuZC1pbg==";

export interface Relay {
  url: string;
  server: Server;
  close(): Promise<void>;
}

/** An HTTP door in front of receiveHrisWebhook, so the stand-in delivers real signed requests. */
export async function startRelay(t: TestDb): Promise<Relay> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      const r = await receiveHrisWebhook(
        t.db,
        new Request("http://relay/api/hris/webhook", {
          method: req.method,
          headers: req.headers as any,
          body,
        }),
        "127.0.0.1",
      );
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(await r.text());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  return {
    url: `http://127.0.0.1:${port}/api/hris/webhook`,
    server,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

export async function standIn(
  t: TestDb,
): Promise<{ fb: FakeBridge; relay: Relay; close(): Promise<void> }> {
  const fb = await startFakeBridge({ port: 0 });
  const relay = await startRelay(t);
  process.env.HRIS_URL = fb.url;
  process.env.HRIS_BRIDGE_KEY = FAKE_KEY;
  process.env.HRIS_BRIDGE_SECRET = FAKE_SECRET;
  process.env.HRIS_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.HRIS_BRIDGE_RETRY_DELAY_MS = "5";
  fb.webhook.url = relay.url;
  fb.webhook.secret = WEBHOOK_SECRET;
  clearBridgeCache();
  return {
    fb,
    relay,
    close: async () => {
      await fb.close();
      await relay.close();
    },
  };
}

export const COMP = {
  currency: "INR",
  annual_ctc: 1200000,
  components: [
    { name: "Basic", kind: "earning" as const, annual: 480000 },
    { name: "House rent allowance", kind: "earning" as const, annual: 240000 },
    { name: "Special allowance", kind: "earning" as const, annual: 360000 },
    { name: "Performance bonus", kind: "variable" as const, annual: 120000 },
  ],
};
export const PAY_MARKERS = ["1200000", "1,200,000", "12,00,000", "480000", "240000", "360000"];

export const futureDate = (days = 30) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** A published job and an application sitting in its Offer stage. */
export async function applicantInOfferStage(P: Record<string, Actor>, title = "Backend Engineer") {
  const job = await openJob(P.recruiter, { title });
  const cand = await newCandidate(P.recruiter, { fullName: "Priya Test Candidate" });
  const app = await A.addApplication(P.recruiter, { candidateId: cand.id, jobId: job.id });
  const full = await J.getJob(P.recruiter, job.id);
  const offer = full.stages.find((s: any) => s.kind === "offer")!;
  await A.moveApplication(P.recruiter, app.id, offer.id);
  return { job, cand, app: app as any, offerStage: offer, stages: full.stages as any[] };
}

// ---- more helpers ---------------------------------------------------------------------------------------------------------------------

/** Switch the Microsoft 365 connector on with a Teams webhook URL (the stand-in's /__teams). The connection test is not run. */
export async function enableTeams(t: TestDb, url: string) {
  const ctx = await buildContext(t.db, t.workspaceId, "microsoft_365");
  await ctx.saveCredentials({ teams_webhook_url: url });
  await t.db
    .update(connectors)
    .set({ enabled: true, status: "ok" })
    .where(and(eq(connectors.workspaceId, t.workspaceId), eq(connectors.type, "microsoft_365")));
}

export const NEW_OFFER = (applicationId: string, over: Record<string, unknown> = {}) => ({
  application_id: applicationId,
  joining_date: futureDate(30),
  location: "Mumbai",
  compensation: COMP,
  ...over,
});

/** draft -> submitted -> approved by the admin. Returns the offer view. */
export async function approvedOffer(
  P: Record<string, Actor>,
  applicationId: string,
  over: Record<string, unknown> = {},
) {
  const d: any = await O.createOffer(P.recruiter, NEW_OFFER(applicationId, over) as never);
  await O.submitOffer(P.recruiter, d.id);
  return (await O.decideOffer(P.admin, d.id, "approve", "ok", { human: true, via: "web" })) as any;
}

/** draft -> approved -> sent -> signed (through the stand-in webhook). */
export async function signedOffer(P: Record<string, Actor>, fb: FakeBridge, applicationId: string) {
  const a = await approvedOffer(P, applicationId);
  await O.sendOffer(P.recruiter, a.id, { human: true });
  await fb.signOffer(a.id, "signed");
  return a;
}

let seq = 0;
/** A new candidate + application in the Offer stage of an existing job. */
export async function moreApplicants(
  P: Record<string, Actor>,
  jobId: string,
  name = "Extra Person",
) {
  seq++;
  const cand = await newCandidate(P.recruiter, { fullName: `${name} ${seq}` });
  const app = await A.addApplication(P.recruiter, { candidateId: cand.id, jobId });
  const full = await J.getJob(P.recruiter, jobId);
  const stage = full.stages.find((s: any) => s.kind === "offer")!;
  await A.moveApplication(P.recruiter, app.id, stage.id);
  return { cand, app: app as any };
}
