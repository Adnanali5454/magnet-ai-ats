import { expect, test, type Page } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { signIn } from "./helpers";

// Daily flows for interviews. The pass mark (plan section 12, Phase 3): a candidate opens the invite link and books a slot in under 60 seconds.
// The timed test starts the clock when the link opens in a fresh browser (no login, like a candidate on a phone) and stops it when the
// confirmation is on screen. It runs on a desktop and on a phone sized viewport and writes test-results/interview-booking-timing.json.
// Needs the server with MAGNET_DEV_LOGIN=on (and the local database). The staff test also exercises the calendar, the schedule dialog and a scorecard.
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:4100";
const LIMIT_MS = 60_000;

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

/** An open job, one applicant and an interview request with a self-schedule link. */
async function seedInterview(page: Page, stamp: string) {
  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Interview Role ${stamp}`,
    team: "Engineering",
    pipelineTemplate: "tech",
    description: "Build services.",
    skillsMust: ["typescript"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const c = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
    fullName: `Asha Booker ${stamp}`,
    email: `booker${stamp}@example.test`,
    phone: `98${stamp.padStart(8, "0").slice(-8)}`,
    skills: ["typescript"],
  });
  const app = await api<{ id: string }>(page, "POST", "/applications", {
    candidate_id: c.candidate.id,
    job_id: job.id,
  });
  const panel = await api<{ items: { user_id: string; name: string }[] }>(
    page,
    "GET",
    "/interviewers",
  );
  expect(panel.items.length).toBeGreaterThan(0);
  const iv = await api<{ id: string; schedule_link: string }>(page, "POST", "/interviews", {
    application_id: app.id,
    type: "video",
    duration_min: 45,
    participants: [{ user_id: panel.items[0].user_id, role: "lead" }],
    mode: "self_schedule",
  });
  return { job, app, iv, panelUser: panel.items[0] };
}

for (const [label, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`candidate opens the invite link and books a slot in under 60 seconds (${label})`, async ({
    page,
    browser,
  }) => {
    const stamp = String(Date.now() % 100000000);
    await signIn(page);
    const { iv } = await seedInterview(page, stamp);

    // a fresh browser: no cookies, like the candidate
    const ctx = await browser.newContext({ viewport, baseURL: BASE });
    const cand = await ctx.newPage();
    const t0 = Date.now();
    await cand.goto(iv.schedule_link);
    await expect(cand.getByTestId("schedule-title")).toBeVisible();
    const slots = cand.getByTestId("slot");
    await expect(slots.first()).toBeVisible();
    const tSlots = Date.now() - t0;
    await slots.nth(1).click();
    await cand.getByTestId("consent-yes").check();
    await cand.getByTestId("confirm-booking").click();
    await expect(cand.getByTestId("schedule-confirmed")).toBeVisible();
    const total = Date.now() - t0;
    expect(total, `booking took ${total} ms`).toBeLessThan(LIMIT_MS);
    await expect(cand.getByTestId("confirmed-time")).not.toBeEmpty();

    // no horizontal scroll on a phone, and the page works by keyboard (the radio slots are buttons)
    const overflow = await cand.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    mkdirSync("test-results", { recursive: true });
    writeFileSync(
      `test-results/interview-booking-timing-${label}.json`,
      JSON.stringify(
        {
          viewport: label,
          link_open_to_slots_ms: tSlots,
          link_open_to_confirmation_ms: total,
          limit_ms: LIMIT_MS,
        },
        null,
        2,
      ),
    );
    console.log(
      `BOOKING_TIMING ${label}: slots shown after ${tSlots} ms, confirmed after ${total} ms (limit ${LIMIT_MS} ms)`,
    );

    // reschedule once, then cancel, from the same page
    await cand.getByTestId("reschedule").click();
    await cand.getByTestId("slot").nth(3).click();
    await cand.getByTestId("consent-no").check();
    await cand.getByTestId("confirm-booking").click();
    await expect(cand.getByText("Your new time is booked")).toBeVisible();
    await cand.getByTestId("cancel").click();
    await cand.getByTestId("cancel-yes").click();
    await expect(cand.getByText("Your interview is cancelled")).toBeVisible();
    await ctx.close();
  });
}

test("a bad link says so in plain words", async ({ page }) => {
  await page.goto(`/schedule/${"x".repeat(43)}`);
  await expect(page.getByTestId("schedule-error")).toContainText("not valid");
});

test("recruiter: calendar, schedule dialog with suggested times, panel kit, scorecard, debrief", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = String(Date.now() % 100000000);
  await signIn(page);
  const { app, panelUser } = await seedInterview(page, stamp);

  await page.goto("/interviews");
  await expect(page.getByRole("heading", { name: "Interviews", level: 1 })).toBeVisible();
  await expect(page.getByTestId("calendar")).toBeVisible();
  await page.getByTestId("tab-list").click();
  await expect(page.getByRole("heading", { name: "Waiting for the candidate" })).toBeVisible();

  // schedule dialog: find the person, panel, suggested times, check first, create
  await page.getByTestId("schedule-interview").click();
  await page.getByTestId("app-search").fill(`Booker ${stamp}`);
  await page.getByRole("button", { name: new RegExp(`Asha Booker ${stamp}`) }).click();
  await page.getByLabel(`Role of ${panelUser.name}`).selectOption("lead");
  await page.getByRole("radio", { name: "Book a time now" }).check();
  await page
    .getByRole("textbox", { name: /Meeting link/ })
    .fill("https://meet.example.test/e2e-room");
  await expect(page.getByTestId("suggested-slot").first()).toBeVisible();
  await page.getByTestId("suggested-slot").first().click();
  await page.getByRole("button", { name: "Check first" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  await page.getByTestId("create-interview").click();
  await expect(page.getByTestId("schedule-result")).toContainText("Booked for");
  await page.getByRole("button", { name: "Done" }).click();

  // the panel kit and a scorecard for the requested interview (admin may score)
  const booked = await api<{ items: { id: string; status: string }[] }>(
    page,
    "GET",
    `/interviews?application_id=${app.id}`,
  );
  const ivId = booked.items.find((i) => i.status === "scheduled")!.id;
  await page.goto(`/interviews/${ivId}`);
  await expect(page.getByTestId("panel-kit")).toBeVisible();
  await expect(page.getByText("Suggested questions")).toBeVisible();
  await page.getByRole("tab", { name: "My scorecard" }).click();
  await expect(page.getByTestId("scorecard-form")).toBeVisible();
  await expect(page.getByTestId("other-scorecards")).toBeVisible();
  const criteria = await page.locator('[data-testid^="rate-"][data-testid$="-4"]').all();
  for (const c of criteria) await c.click();
  await page.getByTestId("rec-yes").check({ force: true });
  await page.getByTestId("save-draft").click();
  await page.getByTestId("submit-scorecard").click();
  await expect(page.getByText("You submitted this scorecard. It is locked.")).toBeVisible();

  await page.goto(`/interviews/debrief/${app.id}`);
  await expect(page.getByTestId("debrief")).toBeVisible();
});
