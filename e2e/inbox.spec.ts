import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// The daily flow of the communication hub: a candidate replies by email, the recruiter reads it, asks for an AI draft, edits it and sends it after a
// confirm, writes an internal note, builds and approves a template, and then the candidate writes "unsubscribe": the page shows the opt-out and
// refuses to send. Providers are not called: nothing here needs a connector, and the console provider only logs.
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

test("a recruiter reads a reply, sends an AI draft after reading it, and an unsubscribe stops everything", async ({
  page,
}) => {
  const stamp = Date.now().toString(36);
  const email = `inbox.${stamp}@example.test`;
  await signIn(page);
  const created = await api<{ candidate: { id: string } }>(page, "POST", "/candidates", {
    fullName: `Kavya Inbox ${stamp}`,
    email,
    phone: `9${String(Date.now()).slice(-9)}`,
  });
  const addresses = await api<{ addresses: { provider: string; url: string }[] }>(
    page,
    "GET",
    "/comms/webhook-addresses",
  );
  const hook = addresses.addresses.find((a) => a.provider === "email")!.url;

  // the candidate replies by email (the mailbox flow posts it to Magnet)
  const inbound = await page.request.post(hook, {
    data: {
      id: `mail-${stamp}`,
      from: `Kavya <${email}>`,
      subject: "Re: Your interview",
      text: "Hello, can we talk on Friday afternoon?\n\nOn Tue, 3 Nov 2026 at 10:00, Rohan wrote:\n> Hi, are you free this week?",
    },
  });
  expect(inbound.ok()).toBe(true);

  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await page.getByPlaceholder("Search name or message").fill(`Kavya Inbox ${stamp}`);
  await page
    .getByRole("button", { name: new RegExp(`Kavya Inbox ${stamp}`) })
    .first()
    .click();
  const messages = page.getByTestId("messages");
  await expect(messages.getByText("Hello, can we talk on Friday afternoon?")).toBeVisible();
  await expect(messages.getByText("are you free this week")).toHaveCount(0); // the quoted history was cut

  // ask for an AI draft: it lands in the box, marked as a draft, and nothing is sent
  await page.getByRole("button", { name: "Draft with AI" }).click();
  await expect(messages.getByText("AI draft. Read it before you send it.")).toBeVisible();
  const box = page.getByPlaceholder("Write a reply");
  await expect(box).not.toHaveValue("");
  await box.fill("Hi Kavya, Friday at 3 pm works. I will send a calendar invite.");
  await page.getByPlaceholder("Subject").fill("Re: Your interview");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("started as an AI draft")).toBeVisible();
  await page.getByRole("button", { name: "Yes, send it" }).click();
  await expect(messages.getByText("Hi Kavya, Friday at 3 pm works.")).toBeVisible();
  await expect(messages.getByText(/Waiting to send|Sent/).first()).toBeVisible();

  // an internal note is shown to the team, never sent
  await page.getByRole("tab", { name: "Internal note" }).click();
  await page
    .getByPlaceholder("Only your team sees this")
    .fill("Prefers afternoons. Call if no answer.");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(messages.getByText("Prefers afternoons. Call if no answer.")).toBeVisible();

  // a template: write, submit, approve
  await page.getByRole("tab", { name: "Templates" }).click();
  await page.getByRole("button", { name: "New template" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("textbox", { name: /^Key/ }).fill(`welcome-${stamp}`);
  await dlg.getByLabel("Name", { exact: true }).fill(`Welcome ${stamp}`);
  await dlg.getByLabel("Channel").selectOption("email");
  await dlg.getByLabel("Subject").fill("Welcome, {{candidate.first_name}}");
  await page
    .getByLabel("Message")
    .fill("Hi {{candidate.first_name}}, thanks for applying for {{job.title}}.");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`Welcome ${stamp}`) }).click();
  await dlg.getByRole("button", { name: "Submit for approval" }).click();
  await page.getByRole("button", { name: new RegExp(`Welcome ${stamp}`) }).click();
  await dlg.getByRole("button", { name: "Approve" }).click();
  await page.getByRole("button", { name: new RegExp(`Welcome ${stamp}`) }).click();
  await expect(dlg.getByText("Approved. Sequences and bulk sends can use it.")).toBeVisible();
  await page.keyboard.press("Escape");

  // the candidate writes "unsubscribe"
  const stop = await page.request.post(hook, {
    data: { id: `stop-${stamp}`, from: email, subject: "Re: Your interview", text: "Unsubscribe" },
  });
  expect(stop.ok()).toBe(true);
  await page.getByRole("tab", { name: "Conversations" }).click();
  await page.getByPlaceholder("Search name or message").fill(`Kavya Inbox ${stamp}`);
  await page
    .getByRole("button", { name: new RegExp(`Kavya Inbox ${stamp}`) })
    .first()
    .click();
  await expect(
    page.getByText("This person opted out of messages. Nothing can be sent to them."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Draft with AI" })).toBeDisabled();

  // the opt-out is on the list and in the person's record
  await page.getByRole("tab", { name: "Delivery and opt-outs" }).click();
  await expect(page.getByText("All channels").first()).toBeVisible();
  const state = await api<{
    channels: Record<string, { opted_out: boolean }>;
    ledger: { kind: string; keyword: string }[];
  }>(page, "GET", `/comms/consent/${created.candidate.id}`);
  expect(
    state.channels.whatsapp.opted_out &&
      state.channels.sms.opted_out &&
      state.channels.email.opted_out,
  ).toBe(true);
  expect(state.ledger[0]).toMatchObject({ kind: "opt_out", keyword: "unsubscribe" });
});

test("routing lives in the Control Center, and the inbox fits a phone", async ({ page }) => {
  await signIn(page);
  await page.goto("/integrations");
  await expect(page.getByTestId("routing-panel")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Message routing" })).toBeVisible();
  await expect(page.getByText("Gupshup").first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
