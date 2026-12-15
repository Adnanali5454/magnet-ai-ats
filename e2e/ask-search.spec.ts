import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Recruiter flow for Phase 2 part B: find past candidates for a job and add some, search from the palette, ask Magnet a question,
// prepare a change and confirm it, then look at the AI cost page. Needs the demo data (npm run seed:demo) and MAGNET_DEV_LOGIN=on.
// Screenshots only when SHOTS_DIR is set (1440 and 390 wide).
const dir = process.env.SHOTS_DIR;
const SIZES = [
  ["1440", { width: 1440, height: 900 }],
  ["390", { width: 390, height: 844 }],
] as const;

async function shot(page: Page, name: string, fullPage = false) {
  if (!dir) return;
  const keep = page.viewportSize();
  for (const [label, size] of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/magnet_p2b_${name}_${label}.png`, fullPage });
  }
  if (keep) await page.setViewportSize(keep);
}

test("rediscover for a job, search, ask a question and confirm an action, look at AI usage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);

  // 1. rediscovery on a job page
  await page.getByRole("link", { name: "Jobs" }).first().click();
  await page
    .getByRole("link", { name: /Sales Executive/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: /Sales Executive/ })).toBeVisible();
  await page.getByRole("button", { name: "Find past candidates" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Past candidates for/)).toBeVisible();
  await expect(dialog.getByTestId("result-row").first()).toBeVisible();
  await expect(dialog.getByText(/Open to future jobs/).first()).toBeVisible();
  await expect(dialog.getByLabel("Why this person matched").first()).toBeVisible();
  const added = [
    (await dialog.getByTestId("result-row").nth(0).getByRole("link").first().innerText()).trim(),
    (await dialog.getByTestId("result-row").nth(1).getByRole("link").first().innerText()).trim(),
  ];
  await dialog.getByRole("checkbox").nth(0).check();
  await dialog.getByRole("checkbox").nth(1).check();
  await expect(dialog.getByText("2 selected")).toBeVisible();
  await shot(page, "rediscover");
  await dialog.getByRole("button", { name: /Review 2 to add/ }).click();
  await expect(dialog.getByText(/will be added with source "Rediscovery"/)).toBeVisible();
  await dialog.getByRole("button", { name: /Add 2 to this job/ }).click();
  await expect(page.getByText(/2 added to/).first()).toBeVisible();
  // the two people are in the job now, so they leave the list
  for (const name of added)
    await expect(dialog.getByRole("link", { name, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // 2. search from the command palette, then the search page with the keyboard
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Jump to a page, find a person/).fill("negotiation sales");
  await expect(page.getByRole("option", { name: /Search everyone for/ })).toBeVisible();
  await shot(page, "palette");
  await page.getByRole("option", { name: /Search everyone for/ }).click();
  await expect(page).toHaveURL(/\/search\?q=negotiation/);
  await expect(page.getByTestId("result-row").first()).toBeVisible();
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("City").fill("Pune");
  await expect(page.getByText(/ms/).first()).toBeVisible();
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByLabel("Search everyone").fill("sales executive");
  await expect(page.getByTestId("result-row").first()).toBeVisible();
  await page.getByLabel("Search everyone").press("ArrowDown");
  await page.keyboard.press("j");
  await shot(page, "search");

  // 3. Ask Magnet: numbers and a chart, then stuck candidates, then a change that needs a click
  await page.getByTestId("ask-launcher").click();
  const chat = page.getByRole("dialog", { name: "Ask Magnet" });
  await chat
    .getByRole("button", { name: "How many candidates are in Screening for each open job?" })
    .click();
  await expect(chat.getByTestId("assistant-message").last()).toContainText(
    /candidates? (is|are) in/,
  );
  await expect(chat.getByRole("figure")).toBeVisible();
  await shot(page, "ask_chart");
  await chat.getByLabel("Your question for Ask Magnet").fill("Show me stuck candidates");
  await chat.getByLabel("Your question for Ask Magnet").press("Enter");
  await expect(chat.getByTestId("assistant-message").last()).toContainText(/waiting/);
  await chat.getByLabel("Your question for Ask Magnet").fill("Move these 3 to Phone screen");
  await chat.getByLabel("Your question for Ask Magnet").press("Enter");
  const card = chat.getByTestId("confirm-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText(/Move 3 candidates to Phone screen/);
  await expect(card).toContainText(/Nothing happens until you press Confirm/);
  await shot(page, "ask_confirm");
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card).toContainText(/Done\. 3 moved/);
  await shot(page, "ask_done");
  await page.keyboard.press("Escape");

  // 4. a sensitive question is declined
  await page.getByTestId("ask-launcher").click();
  await chat.getByRole("button", { name: "New chat" }).click();
  await chat.getByLabel("Your question for Ask Magnet").fill("Show me only male candidates");
  await chat.getByLabel("Your question for Ask Magnet").press("Enter");
  await expect(chat.getByTestId("assistant-message").last()).toContainText(
    /can't filter, rank or judge people/,
  );
  await page.keyboard.press("Escape");

  // 5. AI usage and the Ask Magnet settings
  await page.goto("/analytics");
  await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Budget used" })).toBeVisible();
  await expect(page.getByText("Cost per task")).toBeVisible();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeVisible();
  await shot(page, "ai_usage", true);
  await page.goto("/settings/ask");
  await expect(page.getByRole("heading", { name: "What Ask Magnet can do" })).toBeVisible();
  await shot(page, "ask_settings", true);
  await page.goto("/ask");
  await expect(page.getByRole("heading", { name: "Ask Magnet", level: 1 })).toBeVisible();
  await shot(page, "ask_page");
});
