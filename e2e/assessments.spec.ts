import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Daily recruiter flow for assessments: add a question to the bank, build and publish a test, invite an applicant by link, the candidate
// takes it on a phone sized page without logging in (autosave, timer, submit), the recruiter reads the result, confirms the AI
// suggestion for the open answer and sees the test in Candidate 360.
// Needs the dev server with MAGNET_DEV_LOGIN=on and MAGNET_ASSESS_INLINE=on (grading then runs in the same process).
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:4100";
const SHOTS = process.env.SHOTS_DIR;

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
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/magnet_p3b_${name}.png`, fullPage: true });
}

test("question bank, build a test, invite, candidate takes it, grade, Candidate 360", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now() % 1000000;
  await signIn(page);

  // setup: an open job with one applicant, and an open question in the bank made through the API
  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Assessments ${stamp}`,
    team: "Engineering",
    pipelineTemplate: "tech",
    description: "Build services.",
    skillsMust: ["typescript"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const name = `Asha Candidate ${stamp}`;
  const c = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
    fullName: name,
    email: `e2e-assess-${stamp}@example.test`,
    skills: [],
  });
  const app = await api<{ id: string }>(page, "POST", "/applications", {
    candidate_id: c.candidate.id,
    job_id: job.id,
  });
  await api(page, "POST", "/assessments/questions", {
    type: "long_answer",
    title: `Explain an index ${stamp}`,
    tags: ["e2e"],
    difficulty: "hard",
    content: { prompt: "Explain what a database index is and one trade-off.", max_words: 200 },
    answer_key: {
      rubric: [
        { label: "Defines an index", points: 5, description: "speeds up lookups" },
        { label: "Names a trade-off", points: 5, description: "slower writes or storage" },
      ],
    },
  });

  // 1. add a multiple choice question in the bank, in the browser
  await page.goto("/assessments?tab=bank");
  await page.getByRole("button", { name: "New question" }).click();
  await page.getByLabel("Short title (for you)").fill(`Capital of France ${stamp}`);
  await page.getByLabel("Tags").fill("e2e, geo");
  await page.getByLabel("Question text").fill("Which city is the capital of France?");
  await page.getByLabel("Option 1", { exact: true }).fill("Paris");
  await page.getByLabel("Option 2", { exact: true }).fill("Lyon");
  await page.getByLabel("Option 3", { exact: true }).fill("Nice");
  await page.getByLabel("Option 4", { exact: true }).fill("Lille");
  await page.getByLabel("Option 1 is correct").check();
  await page.getByRole("button", { name: "Save question" }).click();
  await expect(page.getByText("Question added")).toBeVisible();
  await page.getByPlaceholder("Search by title").fill(`Capital of France ${stamp}`);
  await expect(page.getByText(`Capital of France ${stamp}`)).toBeVisible();
  await shot(page, "bank");

  // 2. build the test: one section, two bank questions, 20 minutes, pass mark 50
  await page.goto("/assessments");
  await page.getByRole("button", { name: "New test" }).first().click();
  await page.getByLabel("Name").fill(`E2E screening ${stamp}`);
  await page.getByLabel("Job (optional)").selectOption({ label: `E2E Assessments ${stamp}` });
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: `E2E screening ${stamp}` })).toBeVisible();
  await page.getByLabel("Time for the whole test (minutes)").fill("20");
  await page.getByLabel(/Pass mark/).fill("50");
  await page.getByRole("button", { name: "Add section" }).click();
  for (const title of [`Capital of France ${stamp}`, `Explain an index ${stamp}`]) {
    await page.getByRole("button", { name: "Question from the bank" }).click();
    await page.getByRole("dialog").getByLabel("Search").fill(title);
    await page.getByRole("dialog").getByRole("button", { name: "Add" }).click();
  }
  await page.getByRole("button", { name: "Save test" }).click();
  await expect(page.getByText("Test saved")).toBeVisible();
  await shot(page, "builder");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("published", { exact: true }).first()).toBeVisible();

  // 3. invite the applicant, asking for the link
  await page.getByRole("tab", { name: "Invites" }).click();
  await page.getByLabel("Send by").selectOption("link");
  await page
    .getByRole("checkbox", { name: new RegExp("") })
    .first()
    .check();
  await page.getByRole("button", { name: /^Send to 1/ }).click();
  const linkEl = page.locator("code", { hasText: "/t/" }).first();
  await expect(linkEl).toBeVisible();
  const link = (await linkEl.textContent())!.trim();
  expect(link).toContain("/t/");
  const path = new URL(link).pathname;

  // 4. the candidate: a new browser context with no cookies, on a phone
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: BASE });
  const cand = await ctx.newPage();
  await cand.goto(path);
  await expect(
    cand.getByRole("heading", { name: new RegExp(`E2E screening ${stamp}`) }),
  ).toBeVisible();
  await expect(cand.getByText(/The clock runs on our server/)).toBeVisible();
  await shot(cand, "candidate_intro");
  await cand.getByRole("button", { name: "Start the test" }).click();
  await expect(cand.getByRole("timer")).toBeVisible();
  // questions may come in either order (they are shuffled)
  for (let i = 0; i < 2; i++) {
    const paris = cand.getByLabel("Paris");
    if (await paris.count()) await paris.check();
    const box = cand.getByLabel("Your answer");
    if (await box.count())
      await box.fill(
        "An index is a data structure that speeds up lookups on a column. The trade-off is slower writes and more storage.",
      );
    if (i === 0) await cand.getByRole("button", { name: "Next", exact: true }).click();
  }
  await expect(cand.getByText("All saved")).toBeVisible({ timeout: 10_000 });
  await shot(cand, "candidate_question");
  // no sideways scrolling on a phone
  const overflow = await cand.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  // a reload keeps the answers and the clock
  await cand.reload();
  await expect(cand.getByRole("timer")).toBeVisible();
  // the page opens on the first question again; the answers are all still there
  for (let i = 0; i < 2; i++) {
    if (await cand.getByLabel("Your answer").count())
      await expect(cand.getByLabel("Your answer")).toHaveValue(/speeds up lookups/);
    if (await cand.getByLabel("Paris").count())
      await expect(cand.getByLabel("Paris")).toBeChecked();
    if (i === 0) await cand.getByRole("button", { name: "Next", exact: true }).click();
  }
  await cand.getByRole("button", { name: "Review and submit" }).click();
  await expect(cand.getByText(/You answered every question/)).toBeVisible();
  await cand.getByRole("button", { name: "Yes, submit" }).click();
  await expect(cand.getByText("Thank you, your test is submitted")).toBeVisible();
  await ctx.close();

  // 5. the recruiter: results, review, confirm the AI suggestion
  await page.getByRole("tab", { name: "Results" }).click();
  await expect(page.getByText("Need a person")).toBeVisible();
  await expect(page.getByText(/answers? waiting for a person/)).toBeVisible();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByText("AI suggestion (not final)")).toBeVisible();
  await expect(page.getByText("waiting for your score")).toBeVisible();
  await shot(page, "review");
  const open = page.locator("article", { hasText: "AI suggestion (not final)" });
  await open.getByRole("button", { name: /Use AI score/ }).click();
  await open.getByRole("button", { name: "Confirm score" }).click();
  await expect(page.getByText("Score saved")).toBeVisible();
  await expect(open.getByText("scored by a person")).toBeVisible();

  // 6. Candidate 360 shows the test
  await page.goto(`/candidates/${c.candidate.id}`);
  await expect(page.getByLabel("Tests")).toContainText(`E2E screening ${stamp}`);
  void app;
});
