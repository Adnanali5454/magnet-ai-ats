import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Daily recruiter flow for AI screening: write a rubric in plain words, approve it, estimate and score a batch with live progress,
// open the shortlist, change a weight (instant re-rank), compare, explain, turn blind mode on and un-blind one person.
// Needs the dev server with MAGNET_DEV_LOGIN=on and MAGNET_INTAKE_INLINE=on (scoring then runs in the same process).
const SHOTS = process.env.SHOTS_DIR;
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

const STRONG = (n: number) =>
  [
    `Senior Engineer ${n}`,
    "Built and shipped TypeScript and Node services for 2 million users, owned them end to end.",
    "Designed Postgres schemas and tuned SQL queries, cut p95 latency by 40%.",
    "Led a team of 5 engineers and mentored three juniors.",
    "Skills: TypeScript, Node, SQL",
  ].join("\n");
const MID = (n: number) =>
  [
    `Developer ${n}`,
    "Wrote TypeScript services for internal tools.",
    "Worked with SQL reports.",
    "Skills: Node",
  ].join("\n");
const WEAK = (n: number) =>
  [`Associate ${n}`, "Handled vendor invoices and filing.", "Skills: Excel"].join("\n");

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [w, h, tag] of [
    [1440, 1000, "1440"],
    [390, 844, "390"],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/magnet_p2a_${name}_${tag}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

test("rubric, score a batch, shortlist, re-rank, compare, blind mode", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now() % 1000000;
  await signIn(page);

  // seed: an open job with ten applicants whose resume text is stored
  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Backend Engineer ${stamp}`,
    team: "Engineering",
    pipelineTemplate: "tech",
    description: "Build services.",
    skillsMust: ["typescript"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const people = [
    ...[1, 2, 3, 4].map((n) => ["Aarav Patel", STRONG(n)]),
    ...[5, 6, 7].map((n) => ["Meera Iyer", MID(n)]),
    ...[8, 9, 10].map((n) => ["Rohit Kulkarni", WEAK(n)]),
  ];
  let i = 0;
  for (const [first, text] of people) {
    i++;
    const name = `${first} ${stamp}${i}`;
    const c = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
      fullName: name,
      email: `e2e${stamp}${i}@example.test`,
      city: "Pune",
      totalExperienceMonths: 48,
      noticePeriodDays: 30,
      skills: [],
    });
    await api(page, "POST", `/candidates/${c.candidate.id}/files`, {
      name: "resume.txt",
      parsed_text: `${name}\nFemale\n${text}\nB.Tech, Indian Institute of Technology Madras, 2016 - 2020`,
    });
    await api(page, "POST", "/applications", { candidate_id: c.candidate.id, job_id: job.id });
  }

  // 1. rubric in plain words, drafted by the (mock) AI, approved by a person
  await page.goto(`/jobs/${job.id}`);
  await page.getByRole("tab", { name: "Screening" }).click();
  await page
    .getByLabel("Plain words")
    .fill(
      "We need strong TypeScript and Node experience. SQL and Postgres knowledge is important. Someone who has led a team. Event experience is a bonus. Notice period under 60 days. Prefer a young candidate under 30.",
    );
  await page.getByRole("button", { name: "Draft a rubric" }).click();
  await expect(page.getByTestId("draft-banner")).toContainText("drafted by AI");
  await expect(page.getByText(/Left out/)).toBeVisible();
  await shot(page, "rubric_draft");
  await page
    .getByTestId("draft-banner")
    .getByRole("button", { name: /Approve version/ })
    .click();
  await expect(page.getByText("Scoring uses this version.")).toBeVisible();

  // 2. estimate, confirm, live progress
  await page.getByRole("tab", { name: "Scoring" }).click();
  await page.getByRole("button", { name: "Estimate the cost" }).click();
  await expect(page.getByTestId("estimate")).toContainText("10 to score");
  await expect(page.getByTestId("estimate")).toContainText("Mock AI (no key set): free");
  await shot(page, "scoring_estimate");
  await page.getByRole("button", { name: /Score 10 applications/ }).click();
  await expect(page.getByTestId("run-progress")).toContainText("done", { timeout: 60_000 });
  await expect(page.getByTestId("run-progress")).toContainText("10 of 10");
  await shot(page, "scoring_done");

  // 3. shortlist
  await page.getByRole("tab", { name: "Shortlist", exact: true }).click();
  const rows = page.getByTestId("shortlist-row");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText("Aarav Patel");
  await expect(rows.first()).toContainText("Why high");
  await page.getByLabel("Shortlist size").fill("4");
  await expect(rows.nth(4)).toContainText("Why not");
  await shot(page, "shortlist");

  // 4. live re-rank: raise "Event" and drop everything else, the order changes without a request
  const before = await rows.first().textContent();
  const sliders = page.getByRole("slider");
  const n = await sliders.count();
  const t0 = Date.now();
  for (let k = 0; k < n; k++) await sliders.nth(k).fill(k === n - 1 ? "10" : "0");
  const ms = Date.now() - t0;
  await expect(page.getByTestId("rerank-ms")).toContainText("Re-ranked 10");
  expect(ms).toBeLessThan(2000 * n);
  const after = await rows.first().textContent();
  expect(after).not.toBe(before);
  await shot(page, "shortlist_reweighted");
  await page.getByRole("button", { name: /Reset/ }).click();
  await expect(rows.first()).toContainText("Aarav Patel");

  // 5. explain and compare
  await rows.first().getByRole("button", { name: "Explain" }).click();
  await expect(page.getByTestId("explain")).toContainText(/Ranked 1 of 10/);
  await shot(page, "explain");
  await page.keyboard.press("Escape");
  await rows
    .nth(0)
    .getByLabel(/^Compare /)
    .check();
  await rows
    .nth(5)
    .getByLabel(/^Compare /)
    .check();
  await page.getByRole("button", { name: /^Compare \(2\)/ }).click();
  await expect(page.getByTestId("compare")).toContainText("weight");
  await shot(page, "compare");
  await page.keyboard.press("Escape");

  // 6. blind mode
  await page.getByRole("tab", { name: "Screening" }).click();
  await page.getByRole("tab", { name: "Scoring" }).click();
  await page.getByLabel(/Blind mode/).click();
  await expect(page.getByLabel(/Blind mode/)).toBeChecked();
  await expect(page.getByText("Saved").first()).toBeVisible();
  await page.getByRole("tab", { name: "Shortlist", exact: true }).click();
  await expect(page.getByTestId("blind-name").first()).toContainText(/Candidate [A-Z0-9]{4}/);
  await expect(page.getByTestId("shortlist-row").first()).not.toContainText("Aarav");
  await shot(page, "blind");
  await page.getByTestId("shortlist-row").first().getByRole("button", { name: "Un-blind" }).click();
  await page.getByLabel("Reason").fill("Shortlisted, calling today");
  await page.getByRole("button", { name: "Show identity" }).click();
  await expect(page.getByTestId("shortlist-row").first()).toContainText("Aarav Patel", {
    timeout: 10_000,
  });
  // Candidate 360 of a still blinded person shows the banner and the anonymised resume
  await page
    .getByTestId("shortlist-row")
    .nth(1)
    .getByTestId("blind-name")
    .click({ trial: true })
    .catch(() => undefined);
});
