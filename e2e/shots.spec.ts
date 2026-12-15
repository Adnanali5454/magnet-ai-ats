import { test } from "@playwright/test";
import { signIn } from "./helpers";

// Screenshots for design review. Runs only when SHOTS_DIR is set: SHOTS_DIR=/some/dir npx playwright test e2e/shots.spec.ts
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "set SHOTS_DIR to take screenshots");

for (const [label, size] of [
  ["1440", { width: 1440, height: 900 }],
  ["390", { width: 390, height: 844 }],
] as const) {
  test(`screens at ${label}`, async ({ page }) => {
    await page.setViewportSize(size);
    if (process.env.E2E_SESSION_COOKIE)
      await page.context().addCookies([
        {
          name: "magnet_session",
          value: process.env.E2E_SESSION_COOKIE,
          url: process.env.E2E_BASE_URL!,
        },
      ]);
    else await signIn(page);
    const jobs = (
      (await (await page.request.get("/api/app/jobs?status=open")).json()).data as {
        id: string;
        title: string;
      }[]
    ).filter((j) => j.title === "Senior Backend Engineer");
    const jobId = jobs[0].id;
    const cards = (
      await (await page.request.get(`/api/app/applications?job_id=${jobId}&limit=100`)).json()
    ).data as { candidate_id: string; match_score?: number; stage_id: string }[];
    const scored = cards.find((c) => c.match_score != null) ?? cards[0];

    await page.goto("/");
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${dir}/magnet_p1a_home_${label}.png`, fullPage: true });
    await page.goto("/jobs");
    await page.getByTestId("jobs-list").waitFor();
    await page.screenshot({ path: `${dir}/magnet_p1a_jobs_${label}.png`, fullPage: true });
    await page.goto(`/jobs/${jobId}`);
    await page.locator("[data-card-id]").first().waitFor();
    await page.screenshot({ path: `${dir}/magnet_p1a_board_${label}.png` });
    await page.getByRole("button", { name: "Table" }).click();
    await page.getByTestId("table-view").waitFor();
    await page.screenshot({ path: `${dir}/magnet_p1a_table_${label}.png` });
    await page.goto(`/candidates/${scored.candidate_id}`);
    await page.getByLabel("Timeline").waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${dir}/magnet_p1a_c360_${label}.png`, fullPage: true });
    await page.goto(`/jobs/${jobId}`);
    await page.getByRole("tab", { name: "Details" }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${dir}/magnet_p1a_details_${label}.png`, fullPage: true });
  });
}
