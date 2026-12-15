import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Daily recruiter flow for the capture channels: open Capture, see every channel's health, paste a stack of people (preview, confirm
// consent, save), paste LinkedIn comments and approve nothing until a person clicks, and find the drafted welcome reply.
// No provider is called: the paste channel needs none.
test("capture: health, paste a stack, LinkedIn comments, drafted reply waits for a person", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now() % 1_000_000;
  await signIn(page);

  await page.goto("/capture");
  await expect(page.getByRole("heading", { name: "Capture", exact: true })).toBeVisible();
  await expect(page.getByText("No lead is waiting or lost")).toBeVisible();
  for (const label of [
    "Jobs mailbox",
    "Meta Lead Ads",
    "WhatsApp CVs",
    "LinkedIn",
    "Paste capture",
  ])
    await expect(page.getByRole("list").getByText(label, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Set up the connector in Integrations.").first()).toBeVisible();

  // paste a stack of people, preview, confirm, save
  await page.getByRole("tab", { name: "Paste" }).click();
  await page
    .getByLabel(/Paste a profile, a resume, or many lines/)
    .fill(
      `E2E Asha ${stamp}, e2e.asha.${stamp}@example.test, +91 98765 ${String(10000 + (stamp % 80000))}\nE2E Bala ${stamp}, e2e.bala.${stamp}@example.test`,
    );
  await page.getByRole("button", { name: "Preview what Magnet reads" }).click();
  await expect(page.getByText("2 entries found")).toBeVisible();
  await expect(page.getByRole("button", { name: /Save 2 through intake/ })).toBeDisabled();
  await page.getByLabel(/These people agreed to be contacted/).check();
  await page.getByRole("button", { name: /Save 2 through intake/ }).click();
  await expect(page.getByText(/Saved 2\./)).toBeVisible();

  // LinkedIn comments pasted from a personal post: the welcome is drafted, not sent
  await page
    .getByLabel(/Paste a profile, a resume, or many lines/)
    .fill(`E2E Rhea ${stamp} e2e.rhea.${stamp}@example.test`);
  await page.getByLabel("What is it?").selectOption("linkedin_comment");
  await page.getByRole("button", { name: "Preview what Magnet reads" }).click();
  await expect(page.getByText("1 entry found")).toBeVisible();
  await page.getByLabel(/These people agreed to be contacted/).check();
  await page.getByRole("button", { name: /Save 1 through intake/ }).click();
  await expect(page.getByText(/Saved 1\./)).toBeVisible();

  await page.getByRole("tab", { name: "Drafted replies" }).click();
  const card = page.getByRole("listitem").filter({ hasText: "Email to e***@example.test" }).first();
  await expect(card).toBeVisible();
  await expect(card).toContainText("reply STOP");
  await card.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByText("Discarded").first()).toBeVisible();

  // nothing is stuck
  await page.getByRole("tab", { name: "Retries and dead letters" }).click();
  await expect(page.getByText("Nothing is stuck. No lead has been lost.")).toBeVisible();

  // channel setup shows the address to paste into Gupshup
  await page.getByRole("tab", { name: "Channels" }).click();
  await page.getByRole("tab", { name: "WhatsApp CVs" }).click();
  await expect(page.getByText(/\/api\/hooks\/capture\/whatsapp\?token=/)).toBeVisible();
});
