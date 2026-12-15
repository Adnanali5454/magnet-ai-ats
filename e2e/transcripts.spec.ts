import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Daily flow for transcripts and AI notes: the candidate agrees to recording on the booking page, a phone recording is uploaded (the mock speech to
// text reads a text script), the recruiter reads the transcript, opens the AI notes, copies the AI DRAFT into their own scorecard and submits it.
// Needs the server with MAGNET_DEV_LOGIN=on and MAGNET_INTAKE_INLINE=on (the AI notes are then written in the same process).
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:4100";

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

async function bookedInterview(
  page: Page,
  browser: import("@playwright/test").Browser,
  consent: boolean,
) {
  const stamp = String(Date.now() % 100000000) + (consent ? "1" : "0");
  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Transcript Role ${stamp}`,
    team: "Design",
    pipelineTemplate: "tech",
    description: "Design things.",
    skillsMust: ["figma"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const c = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
    fullName: `Priya Nair ${stamp}`,
    email: `priya${stamp}@example.test`,
    skills: ["figma"],
  });
  const app = await api<{ id: string }>(page, "POST", "/applications", {
    candidate_id: c.candidate.id,
    job_id: job.id,
  });
  const panel = await api<{ items: { user_id: string }[] }>(page, "GET", "/interviewers");
  const iv = await api<{ id: string; schedule_link: string }>(page, "POST", "/interviews", {
    application_id: app.id,
    type: "phone_screen",
    participants: [{ user_id: panel.items[0].user_id, role: "lead" }],
    mode: "self_schedule",
  });
  const ctx = await browser.newContext({ baseURL: BASE });
  const cand = await ctx.newPage();
  await cand.goto(iv.schedule_link);
  await cand.getByTestId("slot").nth(1).click();
  await cand.getByTestId(consent ? "consent-yes" : "consent-no").check();
  await cand.getByTestId("confirm-booking").click();
  await expect(cand.getByTestId("schedule-confirmed")).toBeVisible();
  await ctx.close();
  return { id: iv.id, stamp };
}

const SCRIPT = [
  "Ivan Interviewer: Tell me about a recent project where you led the design work?",
  "Priya Nair: I led the redesign of our checkout flow. I built interactive prototypes in Figma and ran five usability sessions. Conversion improved by 18% after launch.",
  "Ivan Interviewer: How do you decide when a prototype is good enough to test with users?",
  "Priya Nair: I start with low fidelity prototypes, test the main flow first and share findings with engineering every week. I communicate early so decisions are clear.",
  "Ivan Interviewer: What would you like to ask us?",
  "Priya Nair: How does the design team work with engineering during delivery?",
].join("\n");

test("consent, upload, transcript, AI notes, AI draft into my own scorecard", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  const { id } = await bookedInterview(page, browser, true);

  await page.goto(`/interviews/${id}?tab=transcript`);
  await expect(page.getByTestId("consent-line")).toContainText("the candidate agreed");
  await page
    .getByTestId("upload-input")
    .setInputFiles({ name: "call.txt", mimeType: "text/plain", buffer: Buffer.from(SCRIPT) });
  await expect(page.getByRole("list", { name: "Transcript" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("checkout flow").first()).toBeVisible();
  await page.getByLabel("Find in this transcript").fill("Figma");
  await expect(page.locator("mark").first()).toContainText(/figma/i);

  await page.getByRole("tab", { name: "AI notes" }).click();
  await expect(page.getByTestId("insights-panel")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("not a score and not a decision")).toBeVisible();
  await expect(page.getByTestId("talk-time")).toBeVisible();
  await expect(page.getByTestId("coverage")).toBeVisible();

  await page.getByRole("tab", { name: "My scorecard" }).click();
  await expect(page.getByTestId("use-ai-draft")).toBeVisible();
  await page.getByTestId("use-ai-draft").click();
  // the form is still the interviewer's: fill what the draft left empty, choose a recommendation, submit
  for (const key of ["role_skills", "problem_solving", "communication", "ownership"]) {
    const rated = await page.getByTestId(`rate-${key}-4`).getAttribute("aria-checked");
    const any = await page.locator(`[data-testid^="rate-${key}-"][aria-checked="true"]`).count();
    if (!any) await page.getByTestId(`rate-${key}-3`).click();
    void rated;
  }
  await page.getByTestId("rec-yes").check({ force: true });
  await page.getByTestId("submit-scorecard").click();
  await expect(page.getByText("You submitted this scorecard. It is locked.")).toBeVisible();
});

test("no consent: the page says so and offers nothing to upload", async ({ page, browser }) => {
  await signIn(page);
  const { id } = await bookedInterview(page, browser, false);
  await page.goto(`/interviews/${id}?tab=transcript`);
  await expect(page.getByTestId("consent-line")).toContainText("has not agreed to recording");
  await expect(page.getByTestId("upload-input")).toBeDisabled();
});

test("search across transcripts finds the interview", async ({ page }) => {
  await signIn(page);
  await page.goto("/interviews");
  await page.getByTestId("tab-search").click();
  await page.getByLabel("Search what candidates said").fill("Figma prototypes usability");
  await page.getByTestId("transcript-search").getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("link", { name: /Open at/ }).first()).toBeVisible({
    timeout: 15_000,
  });
});
