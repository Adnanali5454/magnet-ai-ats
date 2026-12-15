/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * STAND-IN for the HRIS bridge (dev and tests). A tiny local HTTP server on port 4199 that answers the four routes
 *   GET /api/magnet/v1/health | org | access?email= | policies?q=
 * with invented people and roles, and checks `Authorization: token <key>:<secret>` like the real one.
 *   npx tsx scripts/fake-hris-bridge.ts            (then set HRIS_URL=http://localhost:4199 HRIS_BRIDGE_KEY=fake-key HRIS_BRIDGE_SECRET=fake-secret)
 * Phase 4 adds the write routes (POST applicants, offers, onboarding with Idempotency-Key, GET offers/status), a signing simulator that
 * delivers Standard Webhooks events to Magnet (`fb.signOffer`, `fb.onboardingDecision`, or POST /__sim/signature and /__sim/onboarding),
 * and a Teams incoming webhook at POST /__teams that records the cards it receives. Everything is in memory and invented.
 * Never used in production. Only invented people on example.test.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import { signStandardWebhook } from "../src/server/webhooks/signing";

export const FAKE_KEY = "fake-key";
export const FAKE_SECRET = "fake-secret";

interface Person {
  name: string;
  roles: string[];
  department: string | null;
  employee: string | null;
  reports_to: string | null;
  reports_to_email: string | null;
}

export const FAKE_PEOPLE: Record<string, Person> = {
  "asha.admin@example.test": {
    name: "Asha Admin",
    roles: ["system_manager", "hr_manager", "employee"],
    department: "People",
    employee: "EMP-0001",
    reports_to: null,
    reports_to_email: null,
  },
  "rohan.recruiter@example.test": {
    name: "Rohan Recruiter",
    roles: ["recruiter", "employee"],
    department: "People",
    employee: "EMP-0002",
    reports_to: "EMP-0001",
    reports_to_email: "asha.admin@example.test",
  },
  "ira.interviewer@example.test": {
    name: "Ira Interviewer",
    roles: ["interviewer", "employee"],
    department: "Engineering",
    employee: "EMP-0003",
    reports_to: "EMP-0004",
    reports_to_email: "mira.manager@example.test",
  },
  "mira.manager@example.test": {
    name: "Mira Manager",
    roles: ["hiring_manager", "employee"],
    department: "Engineering",
    employee: "EMP-0004",
    reports_to: null,
    reports_to_email: null,
  },
  "hari.hr@example.test": {
    name: "Hari HR",
    roles: ["hr_user", "employee"],
    department: "People",
    employee: "EMP-0005",
    reports_to: "EMP-0001",
    reports_to_email: "asha.admin@example.test",
  },
  "eve.employee@example.test": {
    name: "Eve Employee",
    roles: ["employee"],
    department: "Sales",
    employee: "EMP-0006",
    reports_to: null,
    reports_to_email: null,
  },
};

export const FAKE_ORG = {
  companies: [
    { id: "Example Events", name: "Example Events", abbr: "EE", country: "India", currency: "INR" },
  ],
  departments: [
    { id: "People", name: "People", parent: null, company: "Example Events", is_group: false },
    {
      id: "Engineering",
      name: "Engineering",
      parent: null,
      company: "Example Events",
      is_group: false,
    },
    { id: "Sales", name: "Sales", parent: null, company: "Example Events", is_group: false },
  ],
  designations: [
    { id: "Recruiter", name: "Recruiter", description: "" },
    { id: "Software Engineer", name: "Software Engineer", description: "" },
  ],
  grades: [
    { id: "G1", name: "G1" },
    { id: "G2", name: "G2" },
  ],
  branches: [{ id: "Mumbai", name: "Mumbai" }],
  staffing_plans: [
    {
      id: "SP-0001",
      company: "Example Events",
      department: "Engineering",
      from_date: "2026-04-01",
      to_date: "2027-03-31",
      positions: [
        { designation: "Software Engineer", planned: 6, vacancies: 2, current: 4, open_jobs: 1 },
      ],
    },
  ],
};

export const FAKE_POLICIES = [
  {
    id: "code-of-conduct",
    title: "Code of Conduct",
    category: "Values",
    version: "1.0",
    effective_date: "2026-04-01",
    summary: "How we treat each other.",
    headings: ["Respect", "Honesty"],
    excerpt: "We are honest and kind.",
  },
  {
    id: "hiring-fairness",
    title: "Fair Hiring Policy",
    category: "People",
    version: "2.1",
    effective_date: "2026-06-01",
    summary: "Everyone gets a fair look.",
    headings: ["Fairness"],
    excerpt: "Decisions are made by people.",
  },
];

export interface FakeBridgeOptions {
  port?: number;
  key?: string;
  secret?: string;
}

export interface FakeOffer {
  id: string;
  magnetOfferId: string;
  signatureRequest: string;
  applicant: string;
  status: "sent" | "viewed" | "signed" | "declined" | "expired" | "voided";
  body: Record<string, unknown>;
  signedAt: string | null;
}
export interface FakeState {
  openings: Map<string, { id: string; title: string }>;
  applicants: Map<string, { id: string; email: string; name: string; opening: string }>;
  offers: Map<string, FakeOffer>;
  onboardings: Map<string, { id: string; employee: string | null; status: string; offer: string }>;
  /** Idempotency-Key -> request hash and stored answer */
  idem: Map<string, { hash: string; status: number; body: unknown }>;
  /** every accepted POST, including replays (replayed = true) */
  posts: { route: string; key: string; replayed: boolean }[];
  /** cards received on /__teams */
  teamsCards: Record<string, unknown>[];
  /** webhook deliveries made to Magnet: type, http status, ms */
  deliveries: { type: string; id: string; status: number; ms: number }[];
}

export interface FakeBridge {
  server: Server;
  url: string;
  state: FakeState;
  /** where signed webhooks go, and the secret that signs them */
  webhook: { url: string | null; secret: string | null };
  /** simulate the signer: viewed | signed | declined | expired. Delivers the webhook and returns Magnet's HTTP status (0 when no URL). */
  signOffer(
    magnetOfferId: string,
    event: "viewed" | "signed" | "declined" | "expired",
  ): Promise<number>;
  /** simulate HR deciding the onboarding: approved creates an employee. */
  onboardingDecision(magnetOfferId: string, decision: "approved" | "rejected"): Promise<number>;
  /** send an arbitrary event (replays, tampering tests) */
  deliver(
    type: string,
    data: Record<string, unknown>,
    opts?: { id?: string; secret?: string; body?: string },
  ): Promise<number>;
  calls: { path: string; email?: string }[];
  /** "down" answers 503, "slow" waits `slowMs` before answering, "ok" is normal; `failFirst` fails the next N calls with 503. */
  mode: "ok" | "down" | "slow" | "forbidden";
  slowMs: number;
  failFirst: number;
  close(): Promise<void>;
}

export async function startFakeBridge(opts: FakeBridgeOptions = {}): Promise<FakeBridge> {
  const key = opts.key ?? FAKE_KEY;
  const secret = opts.secret ?? FAKE_SECRET;
  const calls: FakeBridge["calls"] = [];
  const state = { mode: "ok" as FakeBridge["mode"], slowMs: 0, failFirst: 0 };

  const st: FakeState = {
    openings: new Map(),
    applicants: new Map(),
    offers: new Map(),
    onboardings: new Map(),
    idem: new Map(),
    posts: [],
    teamsCards: [],
    deliveries: [],
  };
  const webhook: FakeBridge["webhook"] = { url: null, secret: null };
  let seq = 0;
  const nextId = (p: string) => `${p}-${String(++seq).padStart(4, "0")}`;

  async function deliver(
    type: string,
    data: Record<string, unknown>,
    opts: { id?: string; secret?: string; body?: string } = {},
  ): Promise<number> {
    if (!webhook.url || !(opts.secret ?? webhook.secret)) return 0;
    const id = opts.id ?? `msg_${Date.now().toString(36)}${(++seq).toString(36)}`;
    const body =
      opts.body ?? JSON.stringify({ id, type, occurred_at: new Date().toISOString(), data });
    const ts = Math.floor(Date.now() / 1000);
    const headers = signStandardWebhook((opts.secret ?? webhook.secret)!, id, ts, body);
    const t0 = Date.now();
    const res = await fetch(webhook.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
    st.deliveries.push({ type, id, status: res.status, ms: Date.now() - t0 });
    return res.status;
  }
  const offerData = (o: FakeOffer) => ({
    magnet_offer_id: o.magnetOfferId,
    job_offer: o.id,
    signature_request: o.signatureRequest,
    job_applicant: o.applicant,
    status: o.status,
    signed_at: o.signedAt,
  });
  async function signOffer(
    magnetOfferId: string,
    event: "viewed" | "signed" | "declined" | "expired",
  ) {
    const o = st.offers.get(magnetOfferId);
    if (!o) throw new Error(`No offer ${magnetOfferId} in the stand-in`);
    o.status = event;
    if (event === "signed") o.signedAt = new Date().toISOString();
    const type = event === "signed" ? "signature.signed" : `signature.${event}`;
    const code = await deliver(type, offerData(o));
    if (event === "signed") await deliver("signature.completed", offerData(o));
    return code;
  }
  async function onboardingDecision(magnetOfferId: string, decision: "approved" | "rejected") {
    const ob = st.onboardings.get(magnetOfferId);
    if (!ob) throw new Error(`No onboarding for ${magnetOfferId} in the stand-in`);
    ob.status = decision;
    if (decision === "approved") ob.employee = ob.employee ?? nextId("HR-EMP");
    const data = {
      magnet_offer_id: magnetOfferId,
      onboarding: ob.id,
      employee: ob.employee,
      job_offer: ob.offer,
    };
    const code = await deliver(`onboarding.${decision}`, data);
    if (decision === "approved") await deliver("employee.created", data);
    return code;
  }

  const readBody = (req: import("node:http").IncomingMessage) =>
    new Promise<string>((resolve) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => resolve(b));
    });

  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown, extra: Record<string, string> = {}) => {
      res.writeHead(status, {
        "content-type": "application/json",
        ...(status === 200 && req.method === "GET"
          ? { "cache-control": "private, max-age=300" }
          : {}),
        ...extra,
      });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/__teams" && req.method === "POST") {
      // Teams incoming webhook / Workflows: accepts any JSON, answers 202 like Workflows does
      try {
        st.teamsCards.push(JSON.parse(await readBody(req)));
      } catch {
        return send(400, { error: "not json" });
      }
      return send(202, {});
    }
    if (req.headers.authorization !== `token ${key}:${secret}`)
      return send(401, { error: "Not authorised" });
    if (state.mode === "forbidden") return send(403, { error: "Forbidden" });
    if (state.mode === "down") return send(503, { error: "Down" });
    if (state.failFirst > 0) {
      state.failFirst--;
      return send(503, { error: "Down" });
    }
    if (state.mode === "slow") await new Promise((r) => setTimeout(r, state.slowMs));
    const wrap = (data: unknown) => send(200, { data, messages: [] });
    if (req.method === "POST") {
      const raw = await readBody(req);
      let body: Record<string, any> = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return send(400, { error: "Body must be JSON" });
      }
      if (url.pathname === "/__sim/signature") {
        const code = await signOffer(String(body.magnet_offer_id), body.event);
        return send(200, { delivered: code });
      }
      if (url.pathname === "/__sim/onboarding") {
        const code = await onboardingDecision(String(body.magnet_offer_id), body.decision);
        return send(200, { delivered: code });
      }
      const route = url.pathname.replace("/api/magnet/v1/", "");
      if (!["applicants", "offers", "onboarding"].includes(route))
        return send(404, { error: "Not found" });
      const key = String(req.headers["idempotency-key"] ?? "");
      if (!key) return send(400, { error: "Idempotency-Key header is required" });
      const hash = createHash("sha256")
        .update(route + raw)
        .digest("hex");
      const seen = st.idem.get(key);
      if (seen) {
        if (seen.hash !== hash)
          return send(422, { error: "This Idempotency-Key was used with a different request" });
        st.posts.push({ route, key, replayed: true });
        return send(seen.status, seen.body, { "idempotent-replayed": "true" });
      }
      const answer = (status: number, data: unknown) => {
        const out = status === 200 ? { data, messages: [] } : data;
        st.idem.set(key, { hash, status, body: out });
        st.posts.push({ route, key, replayed: false });
        return send(status, out);
      };
      if (route === "applicants") {
        const email = String(body.applicant?.email ?? "").toLowerCase();
        const jobId = String(body.job?.magnet_job_id ?? "");
        if (!email || !jobId)
          return answer(422, { error: "applicant.email and job.magnet_job_id are required" });
        let opening = st.openings.get(jobId);
        if (!opening) {
          opening = { id: nextId("HR-OPEN"), title: String(body.job?.title ?? "") };
          st.openings.set(jobId, opening);
        }
        let ap = st.applicants.get(`${jobId}|${email}`);
        const created = !ap;
        if (!ap) {
          ap = {
            id: nextId("HR-APP"),
            email,
            name: String(body.applicant?.name ?? ""),
            opening: opening.id,
          };
          st.applicants.set(`${jobId}|${email}`, ap);
        }
        return answer(200, { job_opening: opening.id, job_applicant: ap.id, created });
      }
      if (route === "offers") {
        const mid = String(body.magnet_offer_id ?? "");
        if (!mid) return answer(422, { error: "magnet_offer_id is required" });
        if (body.action === "void") {
          const o = st.offers.get(mid);
          if (!o) return answer(404, { error: "No such offer" });
          o.status = "voided";
          return answer(200, {
            job_offer: o.id,
            signature_request: o.signatureRequest,
            status: "voided",
          });
        }
        if (!body.job_applicant) return answer(422, { error: "job_applicant is required" });
        let o = st.offers.get(mid);
        const created = !o;
        if (!o) {
          o = {
            id: nextId("HR-OFFER"),
            magnetOfferId: mid,
            signatureRequest: nextId("SIG"),
            applicant: String(body.job_applicant),
            status: "sent",
            body,
            signedAt: null,
          };
          st.offers.set(mid, o);
        }
        return answer(200, {
          job_offer: o.id,
          signature_request: o.signatureRequest,
          signing_url: `${fb.url}/sign/${o.signatureRequest}`,
          status: o.status,
          created,
        });
      }
      // onboarding
      const mid = String(body.magnet_offer_id ?? "");
      const o = st.offers.get(mid);
      if (!o) return answer(422, { error: "Unknown magnet_offer_id" });
      if (o.status !== "signed")
        return answer(422, { error: "The offer letter is not signed yet" });
      let ob = st.onboardings.get(mid);
      const created = !ob;
      if (!ob) {
        const direct = body.mode === "direct_employee";
        ob = {
          id: nextId("HR-ONB"),
          employee: direct ? nextId("HR-EMP") : null,
          status: "pending",
          offer: o.id,
        };
        st.onboardings.set(mid, ob);
      }
      return answer(200, { onboarding: ob.id, employee: ob.employee, status: ob.status, created });
    }
    switch (url.pathname) {
      case "/api/magnet/v1/offers/status": {
        calls.push({ path: "offers/status" });
        const o = st.offers.get(url.searchParams.get("magnet_offer_id") ?? "");
        if (!o) return send(404, { error: "No such offer" });
        const ob = st.onboardings.get(o.magnetOfferId);
        return wrap({
          job_offer: o.id,
          signature_request: o.signatureRequest,
          status: o.status,
          signed_at: o.signedAt,
          onboarding_status: ob?.status ?? null,
          employee: ob?.employee ?? null,
        });
      }
      case "/api/magnet/v1/health":
        calls.push({ path: "health" });
        return wrap({ status: "ok", bridge_version: "1", service_user: "Magnet Service" });
      case "/api/magnet/v1/org":
        calls.push({ path: "org" });
        return wrap(FAKE_ORG);
      case "/api/magnet/v1/access": {
        const email = (url.searchParams.get("email") ?? "").trim().toLowerCase();
        calls.push({ path: "access", email });
        const p = FAKE_PEOPLE[email];
        // unknown, disabled and wrong-domain addresses all look the same (no oracle), like the real bridge
        if (!p)
          return wrap({
            found: false,
            email,
            name: null,
            roles: [],
            department: null,
            employee: null,
            reports_to: null,
            reports_to_email: null,
          });
        return wrap({ found: true, email, ...p });
      }
      case "/api/magnet/v1/policies": {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        calls.push({ path: "policies" });
        const hits = FAKE_POLICIES.filter((p) =>
          `${p.title} ${p.summary} ${p.category}`.toLowerCase().includes(q),
        );
        return wrap({ q, total_matches: hits.length, policies: hits });
      }
      default:
        return send(404, { error: "Not found" });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 4199, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : (opts.port ?? 4199);
  const fb: FakeBridge = {
    server,
    url: `http://127.0.0.1:${port}`,
    state: st,
    webhook,
    signOffer,
    onboardingDecision,
    deliver,
    calls,
    get mode() {
      return state.mode;
    },
    set mode(v) {
      state.mode = v;
    },
    get slowMs() {
      return state.slowMs;
    },
    set slowMs(v) {
      state.slowMs = v;
    },
    get failFirst() {
      return state.failFirst;
    },
    set failFirst(v) {
      state.failFirst = v;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
  return fb;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startFakeBridge().then((b) => {
    console.log(`Fake HRIS bridge on ${b.url}`);
    console.log(
      `Set: HRIS_URL=${b.url} HRIS_BRIDGE_KEY=${FAKE_KEY} HRIS_BRIDGE_SECRET=${FAKE_SECRET}`,
    );
    console.log(`People: ${Object.keys(FAKE_PEOPLE).join(", ")}`);
  });
}
