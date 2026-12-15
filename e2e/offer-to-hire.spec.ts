import { expect, test, type Page } from "@playwright/test";
import { startFakeBridge, type FakeBridge } from "../scripts/fake-hris-bridge";
import { signIn } from "./helpers";

// Daily recruiter flow: candidate in the Offer stage -> Make an offer -> ask HR -> approve -> send -> the candidate opens the portal ->
// signs in the stand-in HRIS -> the offer turns Signed -> start onboarding. HRIS is the local stand-in on port 4199.
// Run the dev server with the stand-in settings:
//   E2E_STANDIN=on npx playwright test e2e/offer-to-hire.spec.ts
// (playwright.config.ts then starts the server with HRIS_URL=http://127.0.0.1:4199, the key pair and HRIS_WEBHOOK_SECRET set.)
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:4100";
const SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLXRoZS1zdGFuZC1pbg==";

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.request.fetch(`${BASE}/api/app${path}`, {
    method,
    headers: { origin: BASE, "content-type": "application/json" },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { data: T; error?: { message: string } };
  if (!res.ok()) throw new Error(`${method} ${path}: ${json.error?.message}`);
  return json.data;
}

test.skip(
  process.env.E2E_STANDIN !== "on",
  "needs E2E_STANDIN=on so the server talks to the stand-in",
);

let fb: FakeBridge;
test.beforeAll(async () => {
  fb = await startFakeBridge({ port: 4199 });
  fb.webhook.url = `${BASE}/api/hris/webhook`;
  fb.webhook.secret = SECRET;
});
test.afterAll(async () => fb?.close());

test("offer to hire: build, approve, send, candidate portal, signature, onboarding", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now() % 1000000;
  await signIn(page);

  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Offer ${stamp}`,
    team: "Engineering",
    pipelineTemplate: "tech",
    description: "Build.",
    skillsMust: ["typescript"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const email = `e2e-offer-${stamp}@example.test`;
  const c = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
    fullName: `Priya Offer ${stamp}`,
    email,
    skills: [],
  });
  const app = await api<{ id: string }>(page, "POST", "/applications", {
    candidate_id: c.candidate.id,
    job_id: job.id,
  });
  const full = await api<{ stages: { id: string; kind: string }[] }>(
    page,
    "GET",
    `/jobs/${job.id}`,
  );
  await api(page, "POST", `/applications/${app.id}/move`, {
    stage_id: full.stages.find((s) => s.kind === "offer")!.id,
  });

  // the recruiter (same person here, a Magnet Admin) makes the offer in the browser
  await page.goto(`/candidates/${c.candidate.id}`);
  await page.getByRole("button", { name: "Make an offer" }).click();
  await page.getByLabel("Joining date").fill("2027-01-15");
  await page.getByLabel("Location").fill("Mumbai");
  await page.getByLabel("Annual CTC").fill("1200000");
  await page.getByRole("button", { name: "Suggest a split" }).click();
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("heading", { name: /Offer OFR-/ })).toBeVisible();
  await page.getByRole("button", { name: "Ask HR to approve" }).click();
  await expect(page.getByText("Waiting for approval").first()).toBeVisible();

  // a Magnet Admin may not approve their own request: the e2e person asked, so a second admin decides through the API session helper
  const id = page.url().split("/offers/")[1];
  const approver = await page.context().browser()!.newContext();
  const p2 = await approver.newPage();
  await p2.goto(`${BASE}/auth`);
  await p2.request.post(`${BASE}/api/dev-login`, {
    headers: { origin: BASE, "content-type": "application/json" },
    data: JSON.stringify({ email: `second.admin.${stamp}@example.test`, role: "magnet_admin" }),
  });
  const dec = await p2.request.post(`${BASE}/api/app/offers/${id}/decision`, {
    headers: { origin: BASE, "content-type": "application/json" },
    data: JSON.stringify({ decision: "approve" }),
  });
  expect(dec.ok()).toBe(true);
  await approver.close();

  await page.reload();
  await page.getByRole("button", { name: "Send to the candidate" }).click();
  await page.getByRole("button", { name: "Send now" }).click();
  await expect(page.getByText("Sent to candidate").first()).toBeVisible();

  // the candidate's portal on a phone sized page: the sign-in form (the code goes to the candidate's email; it is covered by the API tests)
  const portal = await page
    .context()
    .browser()!
    .newContext({ viewport: { width: 390, height: 800 } });
  const cp = await portal.newPage();
  await cp.goto(`${BASE}/me`);
  await expect(cp.getByRole("heading", { name: "Your application" })).toBeVisible();
  await expect(cp.getByLabel("Your email")).toBeVisible();
  await cp.getByLabel("Your email").fill(email);
  await cp.getByRole("button", { name: "Send me a link" }).click();
  await expect(cp.getByText(/we sent a link and a code/)).toBeVisible();

  // the signer signs in HRIS (stand-in): the staff page updates without a reload by the user
  await fb.signOffer(id, "signed");
  await page.reload();
  await expect(page.getByText("Signed").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Start onboarding in HRIS" }).click();
  await page.getByLabel(/even if joining documents are still missing/).check();
  await page.getByRole("button", { name: "Start onboarding" }).click();
  await expect(page.getByText("Employee:").or(page.getByText("Onboarding:"))).toBeVisible();
  await fb.onboardingDecision(id, "approved");
  await page.reload();
  await expect(page.getByText(/Employee: HR-EMP/)).toBeVisible();
  await portal.close();
});
