import { expect, test, type Page } from "@playwright/test";

const staffUrl = process.env.E2E_STAFF_URL ?? "http://localhost:5174";
const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";

async function logIn(page: Page, origin: string, path: string, username: string, password: string) {
  await page.goto(new URL(path, origin).href);
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("an admin records and reverses offline fees and the student receives a PDF receipt", async ({ page, browser }) => {
  await logIn(page, staffUrl, "/staff/", "demo.admin", "InstioraAdminTest!23");
  await page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Fees" }).click();
  await page.getByRole("button", { name: "New fee structure" }).click();
  await page.getByLabel("Structure title").fill("E2E library template");
  await page.getByLabel("Due date").fill("2030-08-01");
  await page.getByLabel("Amount (INR)", { exact: true }).fill("300.00");
  await page.getByRole("button", { name: "Save fee structure" }).click();
  await page.getByRole("row", { name: /E2E library template/ }).getByRole("button", { name: "Use for demand" }).click();
  await page.getByLabel("Student", { exact: true }).selectOption({ label: "Avery Rao (demo.student)" });
  await page.getByLabel("Demand term").selectOption({ index: 1 });
  await expect(page.getByLabel("Due date")).toHaveValue("2030-08-01");
  await expect(page.getByLabel("Amount (INR)", { exact: true })).toHaveValue("300.00");
  await page.getByLabel("Demand title").fill("E2E library deposit");
  await page.getByRole("button", { name: "Save demand" }).click();
  await page.getByRole("link", { name: "E2E library deposit" }).click();
  await page.getByRole("button", { name: "Record payment", exact: true }).click();
  await page.getByLabel("Installment", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("Payment amount (INR)", { exact: true }).fill("160.25");
  // Yesterday is valid even if the browser and institute use different time zones.
  await page.getByLabel("Payment date").fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  await page.getByRole("button", { name: "Record offline payment" }).click();
  await expect(page.getByRole("button", { name: /Receipt \d+ PDF/ })).toHaveCount(1);

  const student = await browser.newContext();
  try {
    const portal = await student.newPage();
    await logIn(portal, studentUrl, "/", "demo.student", "InstioraStudentTest!23");
    await portal.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Fees" }).click();
    await expect(portal.getByRole("heading", { name: "E2E library deposit" })).toBeVisible();
    const download = portal.waitForEvent("download");
    await portal.getByRole("button", { name: /Receipt \d+ PDF/ }).click();
    const receipt = await download;
    expect(receipt.suggestedFilename()).toMatch(/^(fee-)?receipt-\d+\.pdf$/);
    expect(await receipt.failure()).toBeNull();

    await page.getByRole("button", { name: "Reverse payment", exact: true }).click();
    await page.getByLabel("Reversal reason").fill("Deposit was assigned to the wrong fee category");
    await page.getByRole("button", { name: "Confirm reversal" }).click();
    await expect(page.getByRole("button", { name: /Receipt \d+ PDF/ })).toHaveCount(2);
    await portal.reload();
    await expect(portal.getByRole("cell", { name: "Reversal", exact: true })).toBeVisible();
    await expect(portal.getByRole("cell", { name: "Reversed payment", exact: true })).toBeVisible();
  } finally {
    await student.close();
  }
});

test("a publication appears on the student dashboard and its notification opens the notice", async ({ page, browser }) => {
  await logIn(page, staffUrl, "/staff/", "demo.admin", "InstioraAdminTest!23");
  const auth = await page.request.get(new URL("/api/auth/me", staffUrl).href);
  expect(auth.ok(), await auth.text()).toBe(true);
  const { user } = await auth.json();
  const headers = { "X-Instiora-Actor": `${user.id}:${user.role}` };
  const origin = new URL(staffUrl);
  const base = new URL("/api/v1/communication/publications", origin).href;
  const draft = await page.request.post(base, { headers, data: {
    kind: "circular", title: "E2E semester briefing", body: "Read the briefing before orientation.", audience: "students",
  } });
  expect(draft.status(), await draft.text()).toBe(201);
  const { id } = await draft.json();
  const published = await page.request.post(`${base}/${id}/publish`, { headers });
  expect(published.ok(), await published.text()).toBe(true);

  const student = await browser.newContext();
  try {
    const portal = await student.newPage();
    await logIn(portal, studentUrl, "/", "demo.student", "InstioraStudentTest!23");
    await expect(portal.getByRole("link", { name: "E2E semester briefing" })).toBeVisible();
    await portal.getByRole("link", { name: /^Notifications, \d+ unread$/ }).click();
    await portal.getByRole("link", { name: /View details for .*semester briefing/ }).click();
    await expect(portal.getByRole("heading", { name: "E2E semester briefing" })).toBeVisible();
    await expect(portal.getByText("Read the briefing before orientation.")).toBeVisible();
    await portal.getByRole("link", { name: "Profile & settings" }).click();
    const email = portal.getByRole("button", { name: "Email alerts" });
    await expect(email).toHaveAttribute("aria-pressed", "false");
    await email.click();
    await expect(email).toHaveAttribute("aria-pressed", "true");
  } finally {
    await student.close();
  }
});
