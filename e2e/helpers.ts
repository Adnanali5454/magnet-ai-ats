import { expect, type Page } from "@playwright/test";

/** Dev sign-in as the default person (Magnet Admin). Needs MAGNET_DEV_LOGIN=on on the server. */
export async function signIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem("magnet.tour.off", "1"));
  await page.goto("/auth");
  await expect(page.locator("form[data-ready=true]")).toBeVisible();
  await page.getByRole("button", { name: /Sign in for development/ }).click();
  await expect(
    page.getByRole("heading", { name: /Good (morning|afternoon|evening)/ }),
  ).toBeVisible();
}

/** Dev sign-in as any role through the API (no form), then open Home. The welcome tour stays off unless `tour` is true. */
export async function signInAs(page: Page, role: string, opts: { tour?: boolean } = {}) {
  if (!opts.tour) await page.addInitScript(() => localStorage.setItem("magnet.tour.off", "1"));
  const base = new URL(
    page.url() === "about:blank"
      ? (process.env.E2E_BASE_URL ?? "http://localhost:4100")
      : page.url(),
  ).origin;
  const res = await page.request.post("/api/dev-login", {
    data: { email: `${role.replace(/_/g, "-")}-ui@example.test`, role },
    headers: { origin: base },
  });
  expect(res.ok()).toBeTruthy();
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Good (morning|afternoon|evening)/ }),
  ).toBeVisible();
}
