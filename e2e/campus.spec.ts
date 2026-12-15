import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// The daily campus flow: a recruiter adds a college and its placement officer, makes a drive, writes and publishes the drive page; students register
// without logging in (a repeat changes nothing); the recruiter sends test invites, students take the test, the drive moves to results (scores collected,
// no-shows settled), the recruiter previews and publishes the shortlist; the placement officer opens the magic link and sees only their college.
// Needs the dev server with MAGNET_DEV_LOGIN=on and MAGNET_ASSESS_INLINE=on (grading then runs in the same process).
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

test("a campus drive from college to published shortlist, and the placement officer sees only their college", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now() % 1000000;
  await signIn(page);

  // setup through the API: an open job and a published one-question test
  const job = await api<{ id: string }>(page, "POST", "/jobs", {
    title: `E2E Campus Role ${stamp}`,
    team: "Engineering",
    pipelineTemplate: "tech",
    description: "Build services and learn fast.",
    skillsMust: ["typescript"],
  });
  await api(page, "POST", `/jobs/${job.id}/approve-description`, {});
  await api(page, "POST", `/jobs/${job.id}/actions`, { action: "publish" });
  const q = await api<{ id: string }>(page, "POST", "/assessments/questions", {
    type: "mcq_single",
    title: `Campus question ${stamp}`,
    tags: ["e2e"],
    content: {
      prompt: "Which one is a number?",
      options: [
        { id: "a", text: "7" },
        { id: "b", text: "seven" },
      ],
    },
    answer_key: { correct: ["a"] },
  });
  const test_ = await api<{ id: string }>(page, "POST", "/assessments", {
    name: `Campus test ${stamp}`,
    job_id: job.id,
    sections: [
      {
        id: "a",
        title: "Basics",
        time_limit_min: null,
        items: [{ kind: "fixed", question_id: q.id, points: 10 }],
      },
    ],
  });
  await api(page, "POST", `/assessments/${test_.id}/status`, { status: "published" });

  // 1. a college and its placement officer, in the browser
  await page.goto("/campus");
  await expect(page.getByRole("heading", { name: "Campus", level: 1 })).toBeVisible();
  await page.getByRole("tab", { name: "Colleges" }).click();
  const collegeName = `E2E College ${stamp}`;
  await page.getByLabel("Name").first().fill(collegeName);
  await page.getByLabel("City").fill("Pune");
  await page.getByRole("button", { name: "Add college" }).click();
  await page.getByRole("button", { name: new RegExp(collegeName) }).click();
  const row = page.getByTestId("college-row").filter({ hasText: collegeName });
  await expect(row.getByText("Placement officers")).toBeVisible();
  await row.getByLabel("Name").fill("Priya Placement");
  await row.getByLabel("Email").fill(`tpo.${stamp}@example.test`);
  await row.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByText("Priya Placement").first()).toBeVisible();
  await page.getByRole("button", { name: "Make portal link" }).click();
  const link = (await page
    .getByText(/\/tpo\//)
    .first()
    .textContent())!.match(/https?:\/\/\S+\/tpo\/\S+/)![0];

  // 2. a drive for the college
  await page.getByRole("tab", { name: "Drives" }).click();
  await page.getByLabel("College").selectOption({ label: collegeName });
  await page.getByLabel("Name").first().fill(`Drive ${stamp}`);
  await page.getByLabel("Job").selectOption({ label: `E2E Campus Role ${stamp}` });
  await page.getByLabel("Online test (published)").selectOption({ label: `Campus test ${stamp}` });
  await page.getByRole("button", { name: "Create drive" }).click();
  await expect(page.getByTestId("drive-detail")).toBeVisible();

  // 3. write the drive page from the job, publish it, open registration
  await page.getByRole("tab", { name: "Drive page and talk" }).click();
  await page.getByRole("button", { name: "Write the text from the job" }).click();
  await page.getByRole("button", { name: "Publish the page" }).click();
  await expect(page.getByText(/Live at /)).toBeVisible();
  const driveLink = (await page.getByText(/Live at /).textContent())!.match(
    /https?:\/\/\S+\/drive\/\S+/,
  )![0];
  await expect(page.getByText("Welcome to").first()).toBeVisible(); // the pre-placement talk
  await page.getByRole("button", { name: "Open registration" }).click();

  // 4. students register without logging in; a repeat gives the same reference
  const anon = await browser.newContext();
  const stu = await anon.newPage();
  const refs: string[] = [];
  const register = async (i: number) => {
    await stu.goto(driveLink);
    await expect(stu.getByTestId("drive-headline")).toContainText(`E2E Campus Role ${stamp}`);
    await stu.getByLabel("Full name").fill(`Student ${i} E2E ${stamp}`);
    await stu.getByLabel("Email").fill(`stu${i}.${stamp}@example.test`);
    await stu
      .getByLabel("Phone (WhatsApp if you can)")
      .fill(`98${String(10000000 + i + stamp).slice(-8)}`);
    await stu.getByLabel("Branch").fill("CSE");
    await stu.getByLabel(/I agree that our company may use these details/).check();
    await stu.getByRole("button", { name: "Register" }).click();
    await expect(stu.getByTestId("registered")).toBeVisible();
    refs.push((await stu.getByTestId("registered").locator("strong").textContent())!);
  };
  for (const i of [1, 2, 3]) await register(i);
  await register(1); // a repeat
  expect(refs[3]).toBe(refs[0]);

  // 5. the recruiter sees three students (not four), sends invites by link and the students take the test
  await page.getByRole("tab", { name: "Students" }).click();
  await expect(page.getByText("3 students")).toBeVisible();
  await page.getByRole("tab", { name: "Bulk tools" }).click();
  await page.getByLabel("Send by").selectOption("link");
  await page.getByRole("button", { name: "Preview invites" }).click();
  await expect(page.getByText(/3 students will get the test/)).toBeVisible();
  const confirmed = page.waitForResponse((r) => r.url().includes("/invites/confirm"));
  await page.getByRole("button", { name: "Send 3 invites" }).click();
  const links = ((await (await confirmed).json()) as { data: { links: string[] } }).data.links;
  expect(links).toHaveLength(3);
  await page.getByRole("button", { name: "Start the test stage" }).click();
  await expect(
    page.getByRole("button", { name: "Close the test and go to results" }),
  ).toBeVisible();
  // two take it (one right, one wrong); the third never shows up
  for (const [n, answer] of [
    [0, "a"],
    [1, "b"],
  ] as const) {
    const token = links[n].split("/t/")[1];
    const call = (method: string, path: string, data?: unknown) =>
      stu.request.fetch(`${BASE}/api/t/${token}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        data: data === undefined ? undefined : JSON.stringify(data),
      });
    expect((await call("POST", "/start", {})).ok()).toBe(true);
    expect((await call("PUT", `/answers/${q.id}`, { answer: { selected: [answer] } })).ok()).toBe(
      true,
    );
    expect((await call("POST", "/submit")).ok()).toBe(true);
  }

  // 6. close the test: scores collected, the no-show settled, and the live dashboard says so
  await page.getByRole("button", { name: "Close the test and go to results" }).click();
  await page.getByRole("tab", { name: "Live" }).click();
  const live = page.getByTestId("live-dashboard");
  await expect(
    live.getByText("Did not attend", { exact: true }).locator("xpath=following-sibling::div"),
  ).toHaveText("1");
  await expect(
    live.getByText("Test submitted", { exact: true }).locator("xpath=following-sibling::div"),
  ).toHaveText("2");

  // 7. preview the shortlist, then publish it
  await page.getByRole("tab", { name: "Bulk tools" }).click();
  await page.getByLabel("Cut-off (percent)").fill("50");
  await page.getByRole("button", { name: "Preview the shortlist" }).click();
  await expect(page.getByTestId("results-preview")).toContainText(
    "Shortlisted 1, waitlisted 0, not selected 1",
  );
  await page.getByRole("button", { name: "Publish results" }).click();
  await expect(page.getByText(/Results published for 2 students/)).toBeVisible();

  // 8. the placement officer opens the magic link: their college only, results now visible, no contact details
  const officer = await browser.newContext();
  const tpo = await officer.newPage();
  await tpo.goto(link);
  await expect(tpo.getByTestId("tpo-college")).toHaveText(collegeName);
  await tpo.getByRole("button", { name: new RegExp(`Drive ${stamp}`) }).click();
  await expect(tpo.getByTestId("tpo-student")).toHaveCount(3);
  await expect(tpo.getByText("shortlisted (100%)")).toBeVisible();
  await expect(tpo.getByText("not selected (0%)")).toBeVisible();
  expect(await tpo.content()).not.toContain("@example.test");
  // the drive moved on to results, so new students are no longer taken
  await tpo
    .getByLabel("Student list")
    .fill(`New Pupil ${stamp}, newpupil.${stamp}@example.test, 9877777777, R9, ECE`);
  await tpo.getByRole("button", { name: "Add these students" }).click();
  await expect(tpo.getByRole("alert")).toContainText("no longer takes students");

  await anon.close();
  await officer.close();
});
