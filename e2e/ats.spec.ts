import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Daily recruiter flow: create a job, add candidates, move them through stages (button and keyboard), meet the scorecard rule, reject.
// Needs the dev server with MAGNET_DEV_LOGIN=on and a migrated database (npm run setup).
test("create a job, add a candidate, move through stages", async ({ page }) => {
  const stamp = Date.now();
  const title = `E2E Brand Designer ${stamp}`;
  await signIn(page);

  await page.getByRole("link", { name: "Jobs" }).first().click();
  await expect(page.getByRole("heading", { name: "Jobs", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New job" }).click();
  await page.getByLabel("Job title").fill(title);
  await page.getByLabel("Hiring steps").selectOption("design");
  await page.getByRole("button", { name: "Create job" }).click();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();

  // a draft cannot be published until the description is approved
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByLabel("Job description").fill("Design brand work for live events.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved").first()).toBeVisible();
  await page.getByRole("button", { name: "Approve description" }).click();
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Open", { exact: true }).first()).toBeVisible();

  // the AI helper works without a key (mock)
  await page.getByLabel("Notes for the AI helper").fill("brand and print, 3 years, Mumbai");
  await page.getByRole("button", { name: "Draft with AI" }).click();
  await expect(page.getByText(/Mock AI \(no key set\)/).first()).toBeVisible();

  // add two candidates
  await page.getByRole("tab", { name: "Pipeline" }).click();
  for (const name of ["Priya Pillai", "Sameer Sethi"]) {
    await page.getByRole("button", { name: "Add candidate" }).click();
    await page.getByLabel("Full name").fill(`${name} ${stamp}`);
    await page
      .getByLabel("Email")
      .fill(`${name.split(" ")[0].toLowerCase()}.${stamp}@example.test`);
    await page
      .getByRole("button", { name: /^Add candidate$/ })
      .last()
      .click();
    await expect(page.getByText(`${name} ${stamp}`).first()).toBeVisible();
  }
  const applied = page.locator('[data-column="Applied"]');
  await expect(applied.locator("[data-card-id]")).toHaveCount(2);

  // move one with the bulk bar: select, choose a stage
  await page.getByLabel(`Select Priya Pillai ${stamp}`).check();
  await page.getByLabel("Move selected to").selectOption({ label: "Portfolio review" });
  await expect(page.locator('[data-column="Portfolio review"] [data-card-id]')).toHaveCount(1);

  // move the other with the keyboard: J to focus, E to advance
  await applied.locator("[data-card-id]").first().click();
  await page.keyboard.press("e");
  await expect(page.locator('[data-column="Portfolio review"] [data-card-id]')).toHaveCount(2);

  // walk Priya to Panel round, then hit the scorecard rule
  for (const stage of ["Design task", "Panel round"]) {
    await page.getByLabel(`Select Priya Pillai ${stamp}`).check();
    await page.getByLabel("Move selected to").selectOption({ label: stage });
    await expect(page.locator(`[data-column="${stage}"] [data-card-id]`)).toHaveCount(1);
  }
  await page.getByLabel(`Select Priya Pillai ${stamp}`).check();
  await page.getByLabel("Move selected to").selectOption({ label: "Offer" });
  await expect(page.getByText(/scorecard is needed for Panel round/i).first()).toBeVisible();
  await expect(page.locator('[data-column="Panel round"] [data-card-id]')).toHaveCount(1); // rolled back

  // reject with a reason using R
  await page.locator('[data-column="Portfolio review"] [data-card-id]').first().click();
  await page.keyboard.press("r");
  await page.getByLabel("Reason").selectOption({ label: "Position filled" });
  await page.getByRole("button", { name: /^Reject$/ }).click();
  await expect(page.locator('[data-column="Portfolio review"] [data-card-id]')).toHaveCount(0);

  // table view shows the rest, with filters
  await page.getByRole("button", { name: "Table" }).click();
  await expect(page.getByTestId("table-view")).toBeVisible();
  await page.getByLabel("Filter by stage").selectOption("Panel round");
  await expect(page.getByText(`Priya Pillai ${stamp}`)).toBeVisible();

  // Candidate 360
  await page.getByRole("link", { name: "Candidates" }).first().click();
  await page.getByPlaceholder(/Search by name/).fill(`Priya Pillai ${stamp}`);
  await page.getByRole("link", { name: new RegExp(`Priya Pillai ${stamp}`) }).click();
  await expect(
    page.getByRole("heading", { name: `Priya Pillai ${stamp}`, level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Timeline")).toContainText("Moved from");
  await page.getByLabel("New note").fill("Great portfolio");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("Great portfolio")).toBeVisible();
});
