import { test } from "@playwright/test";
import { signInAs } from "./helpers";

// Screenshots for review: SHOTS_DIR=/path PW_CHANNEL=chrome npx playwright test e2e/journeys-shots.spec.ts
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "set SHOTS_DIR to take screenshots");
const out = (n: string) => `${dir}/magnet_ui_b_${n}.png`;

test("map and detail", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, "magnet_admin");
  await page.goto("/map");
  await page.getByTestId("map-radial").waitFor();
  await page.screenshot({ path: out("map_collapsed") });
  await page.getByRole("button", { name: /^Hiring, \d+ actions/ }).click();
  await page.getByTestId("map-open").waitFor();
  await page.locator('[data-feature="jobs"] a').first().hover();
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("map_expanded") });
  await page.goto("/map?tab=journeys");
  await page.getByRole("button", { name: /Start.*Fill a role end to end/ }).waitFor();
  await page.screenshot({ path: out("map_journeys") });
  await page.getByRole("button", { name: /Start.*Fill a role end to end/ }).click();
  await page.getByTestId("journey-pill").waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: out("feature_strip_pill") });
  await page.goto("/pipeline");
  await page.getByTestId("feature-strip").waitFor();
  await page.screenshot({ path: out("pipeline_strip") });
  await page.goto("/interviews");
  await page.getByTestId("feature-strip").waitFor();
  await page.screenshot({ path: out("interviews_strip") });
  await page.goto("/feature/screening");
  await page.getByTestId("feature-detail").waitFor();
  await page.screenshot({ path: out("detail_page"), fullPage: true });
  await page.goto("/hub/help");
  await page.screenshot({ path: out("help"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/map");
  await page.getByTestId("map-tree").waitFor();
  await page.screenshot({ path: out("map_phone") });
  await page.getByRole("button", { name: /^Hiring/ }).click();
  await page.screenshot({ path: out("map_phone_open") });
  await page.goto("/jobs");
  await page.getByTestId("feature-strip").waitFor();
  await page.screenshot({ path: out("jobs_strip_phone") });
});

for (const role of ["recruiter", "magnet_admin", "interviewer"]) {
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`home ${role} ${w}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await signInAs(page, role);
      await page.waitForTimeout(800);
      await page.screenshot({ path: out(`home_${role}_${w}`), fullPage: true });
    });
  }
}

test("welcome tour", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, "recruiter", { tour: true });
  await page.getByTestId("welcome-tour").waitFor();
  await page.screenshot({ path: out("tour_1") });
  await page.getByTestId("welcome-tour").getByRole("button", { name: "Next" }).click();
  await page.getByTestId("welcome-tour").getByRole("button", { name: "Next" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("tour_3") });
});
