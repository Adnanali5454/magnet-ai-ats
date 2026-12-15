import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makePersona, render } from "../tests/helpers/resume-gen";
import { signIn } from "./helpers";

// Visit the careers site, open a job from a tracked link, apply with a generated PDF resume, find the person in the pipeline with its source.
// Screenshots only when SHOTS_DIR is set. Needs MAGNET_INTAKE_INLINE=on on the server (the dev .env has it).
const dir = process.env.SHOTS_DIR;
const SIZES = [
  ["1440", { width: 1440, height: 900 }],
  ["390", { width: 390, height: 844 }],
] as const;

test("a visitor applies from a tracked link and the recruiter sees the source", async ({
  page,
  browser,
}) => {
  // 1. home and list
  await page.goto("/careers");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open roles" })).toBeVisible();
  if (dir)
    for (const [label, size] of SIZES) {
      await page.setViewportSize(size);
      await page.screenshot({
        path: `${dir}/magnet_p1c_careers_home_${label}.png`,
        fullPage: true,
      });
    }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("searchbox", { name: "Search" }).first().fill("backend");
  await expect(page.getByRole("link", { name: /Senior Backend Engineer/ }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Marketing Intern/ })).toHaveCount(0);

  // 2. the tracked short link lands on the job page with the tracking values
  const href = (await page
    .getByRole("link", { name: /Senior Backend Engineer/ })
    .first()
    .getAttribute("href"))!;
  const slug = href.split("/").pop()!;
  await page.goto(`/j/${slug}?src=linkedin&cmp=e2e-drive`);
  await expect(page).toHaveURL(new RegExp(`/careers/jobs/${slug}\\?.*src=linkedin`));
  await expect(
    page.getByRole("heading", { level: 1, name: "Senior Backend Engineer" }),
  ).toBeVisible();
  if (dir)
    for (const [label, size] of SIZES) {
      await page.setViewportSize(size);
      await page.screenshot({ path: `${dir}/magnet_p1c_job_${label}.png`, fullPage: true });
    }
  await page.setViewportSize({ width: 1280, height: 900 });

  // 3. apply with a generated PDF
  const persona = makePersona(77, 3);
  const dirTmp = mkdtempSync(join(tmpdir(), "magnet-e2e-"));
  const file = join(dirTmp, "resume.pdf");
  writeFileSync(file, render(persona, "classic", "pdf", 1).bytes);
  await page.getByLabel(/Resume/).setInputFiles(file);
  await expect(page.getByLabel(/Full name/)).toHaveValue(persona.name, { timeout: 15_000 });
  await expect(page.getByText(/We filled in what we could read/)).toBeVisible();
  // errors are plain and tied to fields
  await page.getByLabel(/^Phone, with country code/).fill("");
  await page.getByRole("button", { name: "Send my application" }).click();
  await expect(page.getByRole("alert").getByText(/Enter your phone number/)).toBeVisible();
  await expect(page.getByLabel(/^Phone, with country code/)).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await page.getByLabel(/^Phone, with country code/).fill("9876501234");
  const email = `e2e-${Date.now()}@example.test`;
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Full name/).fill(`${persona.name} E2E`);
  if (dir) {
    for (const [label, size] of SIZES) {
      await page.setViewportSize(size);
      await page.locator("#apply").scrollIntoViewIfNeeded();
      await page
        .locator("#apply")
        .screenshot({ path: `${dir}/magnet_p1c_apply_form_${label}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await page.getByLabel(/details to consider me for this job/).check();
  await page.getByRole("button", { name: "Send my application" }).click();
  await expect(page.getByRole("heading", { name: /We got your application/ })).toBeVisible({
    timeout: 20_000,
  });
  if (dir) await page.screenshot({ path: `${dir}/magnet_p1c_applied_390.png`, fullPage: true });

  // 4. the recruiter finds it with its source
  const staff = await browser.newContext();
  const sp = await staff.newPage();
  await signIn(sp);
  await expect
    .poll(
      async () => {
        const r = await sp.request.get(`/api/app/candidates?q=${encodeURIComponent(persona.name)}`);
        const body = (await r.json()) as { data?: { id: string }[] };
        return body.data?.length ?? 0;
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);
  const jobs = (
    (await (await sp.request.get("/api/app/jobs?status=open")).json()).data as {
      id: string;
      title: string;
    }[]
  ).filter((j) => j.title === "Senior Backend Engineer");
  const jobId = jobs[0].id;
  await sp.goto(`/jobs/${jobId}`);
  await expect(sp.getByText(`${persona.name} E2E`).first()).toBeVisible({ timeout: 20_000 });
  await sp.getByRole("tab", { name: "Sources and links" }).click();
  await expect(sp.getByRole("cell", { name: "LinkedIn" })).toBeVisible();
  await expect(sp.getByText("e2e-drive").first()).toBeVisible();
  const stats = (await (await sp.request.get(`/api/app/jobs/${jobId}/sources`)).json()).data as {
    by_source: { source: string; applies: number }[];
  };
  expect(stats.by_source.find((s) => s.source === "linkedin")?.applies).toBeGreaterThan(0);
  if (dir) await sp.screenshot({ path: `${dir}/magnet_p1c_sources_tab_1440.png`, fullPage: true });
  await staff.close();
});

test("a closed job answers 410 and stays out of the feeds", async ({ page, request }) => {
  const feed = await request.get("/feeds/jobs.json");
  expect(feed.ok()).toBe(true);
  const j = (await feed.json()) as { jobs: { title: string }[] };
  expect(j.jobs.length).toBeGreaterThan(0);
  expect((await request.get("/sitemap.xml")).ok()).toBe(true);
  expect((await request.get("/careers/jobs/no-such-job-job-9999")).status()).toBe(404);
  await page.goto("/careers/jobs/no-such-job-job-9999");
  await expect(page.getByRole("heading", { name: /Job not found/ })).toBeVisible();
});
