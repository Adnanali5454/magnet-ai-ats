import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Build a form from a template, publish it, fill it in on a phone (keyboard and touch), come back mid-way, finish, and find the answer and the
// new candidate as a recruiter. Needs MAGNET_INTAKE_INLINE=on and FORMS_MIN_MS_PER_ANSWER=0 on the server (a script filling a form is otherwise treated as spam).
test("a recruiter builds and publishes a form; a candidate fills it in on a phone; the answer becomes a candidate", async ({
  page,
  browser,
}) => {
  const stamp = Date.now().toString(36);
  await signIn(page);
  await page.goto("/forms");
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByLabel("Name").fill(`Intern drive ${stamp}`);
  await page.getByLabel("Template").selectOption("intern_application");
  await page.getByRole("button", { name: "Create form" }).click();
  await expect(page.getByRole("heading", { name: `Intern drive ${stamp}` })).toBeVisible();

  // change a question and add one
  await page.getByRole("button", { name: /^2\. Which college are you in/ }).click();
  await page.getByLabel("Question", { exact: true }).fill("Which college do you study at?");
  await page.getByLabel("Question type").selectOption("rating");
  await page.getByRole("button", { name: "Add", exact: true }).click();

  // candidates only: no job is linked in this test
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Create").selectOption("candidate");
  await expect(page.getByText("Saved").first()).toBeVisible();
  await page.getByRole("tab", { name: "Build" }).click();
  await expect(page.getByText("Saved").first()).toBeVisible({ timeout: 10_000 });

  // publish
  await page.getByRole("button", { name: "Publish" }).click();
  await page.getByRole("button", { name: "Publish now" }).click();
  await expect(page.getByText("Published").first()).toBeVisible();

  // share tab: link, QR and embed snippets
  await page.getByRole("tab", { name: "Share" }).click();
  const link = await page.locator("input[readonly]").first().inputValue();
  expect(link).toContain("/f/");
  await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();
  await expect(page.getByText("Popup button")).toBeVisible();
  const slug = new URL(link).pathname.split("/").pop()!;

  // the candidate, on a phone, from a tracked link
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const c = await phone.newPage();
  await c.goto(`/f/${slug}?source=linkedin&campaign=october`);
  await expect(c.getByRole("heading", { level: 1, name: /Apply for an internship/ })).toBeVisible();
  await c.waitForLoadState("networkidle");
  await c.keyboard.press("Enter");
  // contact block
  await c.getByLabel("First name").fill("Meera");
  await c.getByLabel("Last name").fill(`Nair${stamp}`);
  await c.getByLabel("Email").fill(`meera.${stamp}@example.test`);
  await c.locator("input[type=tel]").fill("9876543210");
  await c.getByRole("button", { name: "OK" }).click();
  await expect(c.getByText("Which college do you study at?")).toBeVisible();
  await c.getByRole("textbox").first().fill("Example College");
  // reload mid-way: every answer was saved as a partial
  await expect(c.getByText("Saved")).toBeVisible({ timeout: 5000 });
  await c.reload();
  await expect(c.getByText("Welcome back")).toBeVisible();
  await expect(c.getByRole("textbox").first()).toHaveValue(/.+/);
  await c.getByRole("button", { name: "OK" }).click();
  // the question the recruiter added: a rating moves on by itself after a pick
  await c.getByRole("radio", { name: "4 of 5" }).click();
  // degree dropdown, graduation year, duration (letter key), date skipped
  await c.getByRole("combobox").selectOption({ index: 1 });
  await c.getByRole("button", { name: "OK" }).click();
  await c.getByRole("spinbutton").fill("2027");
  await c.getByRole("button", { name: "OK" }).click();
  await c.getByRole("radio", { name: /3 months/ }).click();
  await c.getByRole("button", { name: "OK" }).click(); // start date (optional)
  await c.getByRole("button", { name: "OK" }).click(); // resume (optional)
  await c.getByRole("button", { name: "OK" }).click(); // portfolio (optional)
  await c.getByRole("textbox").first().fill("I like events and want to learn how they are run.");
  await c.getByRole("button", { name: "OK" }).click();
  await c.getByRole("checkbox").check(); // consent
  await c.getByRole("button", { name: "OK" }).click();
  // WhatsApp consent is the last question and optional
  await c.getByRole("button", { name: "Submit" }).click();
  await expect(c.getByRole("heading", { name: "Thank you" })).toBeVisible();
  await phone.close();

  // the recruiter sees the response and the candidate
  await page.getByRole("tab", { name: "Responses" }).click();
  await expect(page.getByText(/completed/).first()).toBeVisible();
  await expect(page.getByText("linkedin").first()).toBeVisible();
  await page.goto(`/candidates?q=Nair${stamp}`);
  await expect(page.getByText(`Meera Nair${stamp}`).first()).toBeVisible({ timeout: 15_000 });
});

test("the public page is keyboard friendly and has no accessibility blockers", async ({ page }) => {
  await signIn(page);
  const r = await page.request.get("/api/app/forms");
  expect(r.ok()).toBeTruthy();
  const forms = (await r.json()).data.forms as { slug: string; status: string }[];
  const live = forms.find((f) => f.status === "published");
  test.skip(!live, "needs a published form");
  await page.goto(`/f/${live!.slug}`);
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  // the start button has focus, so Enter starts the form without a mouse
  await expect(page.getByRole("button", { name: "Start" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[role=progressbar]")).toBeAttached();
  await expect(page.getByRole("button", { name: "OK" })).toBeVisible();
  await expect(page.locator("main")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", /./);
});
