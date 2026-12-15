import { expect, test } from "@playwright/test";
import { signInAs } from "./helpers";

test.describe("map, journeys, strip, home", () => {
  test("open the map, open an area, start a journey and see the pill follow", async ({ page }) => {
    await signInAs(page, "magnet_admin");
    await page.getByRole("link", { name: "Open the map" }).first().click();
    await expect(page.getByRole("heading", { name: "Where is everything?" })).toBeVisible();
    await page.getByRole("button", { name: /^Hiring, \d+ actions/ }).click();
    await expect(page.getByTestId("map-open")).toBeVisible();
    await expect(page.locator('[data-feature="jobs"]')).toBeVisible();
    // Esc folds the area back
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("map-radial")).toBeVisible();

    await page.getByRole("tab", { name: "Journeys" }).click();
    await page.getByRole("button", { name: /Start.*Fill a role end to end/ }).click();
    await expect(page).toHaveURL(/\/requisitions/);
    const pill = page.getByTestId("journey-pill");
    await expect(pill).toContainText("Journey: Fill a role end to end, step 1 of 7");
    await pill.getByRole("button", { name: /^Next/ }).click();
    await expect(pill).toContainText("step 2 of 7");
    // a different page of a later step moves the pill by itself
    await page.reload();
    await expect(page.getByTestId("journey-pill")).toContainText("step 2 of 7");
    await page.getByRole("button", { name: "Close the journey pill" }).click();
    await expect(page.getByTestId("journey-pill")).toHaveCount(0);
  });

  test("map search and the phone tree", async ({ page }) => {
    await signInAs(page, "recruiter");
    await page.goto("/map");
    await page.getByLabel("Search the map").fill("book interview");
    await expect(page.locator('[data-feature="interviews"]')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByLabel("Clear search").click();
    await expect(page.getByTestId("map-tree")).toBeVisible();
    await page.getByRole("button", { name: /^Hiring/ }).click();
    await expect(page.locator('[data-feature="jobs"]')).toBeVisible();
  });

  test("the strip shows on the pipeline and calendar pages without breaking them", async ({
    page,
  }) => {
    await signInAs(page, "recruiter");
    for (const path of ["/pipeline", "/interviews", "/inbox"]) {
      await page.goto(path);
      const strip = page.getByTestId("feature-strip");
      await expect(strip).toBeVisible();
      await expect(strip).toContainText("How this works");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `${path} horizontal overflow`).toBe(false);
    }
    // collapse is remembered per feature
    await page.goto("/interviews");
    await page.getByRole("button", { name: /How this works/ }).click();
    await page.reload();
    await expect(page.getByRole("list", { name: /Steps for/ })).toHaveCount(0);
    await page.goto("/pipeline");
    await expect(page.getByRole("list", { name: /Steps for/ })).toBeVisible();
    // Details opens the drawer with the full detail
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByTestId("feature-detail")).toBeVisible();
  });

  test("a detail page opens for a feature", async ({ page }) => {
    await signInAs(page, "magnet_admin");
    await page.goto("/feature/screening");
    await expect(page.getByTestId("feature-detail")).toContainText("Common mistakes");
    await expect(page.getByRole("link", { name: /Try it/ })).toBeVisible();
  });

  for (const [role, label] of [
    ["recruiter", "Recruiter"],
    ["hiring_manager", "Hiring Manager"],
    ["interviewer", "Interviewer"],
    ["coordinator", "Coordinator"],
    ["magnet_admin", "Magnet Admin"],
    ["agency", "Agency"],
    ["viewer", "Viewer"],
  ] as const) {
    test(`Home shows the ${label} journey`, async ({ page }) => {
      await signInAs(page, role);
      await expect(page.getByTestId("role-journey")).toContainText(`Your journey: ${label}`);
      await expect(page.getByText("arrives in Phase")).toHaveCount(0);
      await expect(page.getByRole("link", { name: /Open the map/ }).first()).toBeVisible();
    });
  }

  test("welcome tour shows once, can be skipped and replayed from Help", async ({ page }) => {
    await signInAs(page, "recruiter", { tour: true });
    const tour = page.getByTestId("welcome-tour");
    await expect(tour).toBeVisible({ timeout: 5000 });
    await expect(tour).toContainText("Stop 1 of");
    await tour.getByRole("button", { name: "Next" }).click();
    await expect(tour).toContainText("Stop 2 of");
    await page.keyboard.press("Escape");
    await expect(tour).toHaveCount(0);
    await page.reload();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId("welcome-tour")).toHaveCount(0);
    await page.goto("/hub/help");
    await page.getByRole("button", { name: /Replay tour/ }).click();
    await expect(page.getByTestId("welcome-tour")).toBeVisible({ timeout: 5000 });
  });
});
