import { expect, test } from "@playwright/test";

const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;

test("an admin can review and filter the institute audit log", async ({ page }) => {
  await page.goto(staffUrl);
  await page.getByLabel("Username or email").fill("demo.admin");
  await page.getByLabel("Password", { exact: true }).fill("InstioraAdminTest!23");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: "Audit log", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();

  await page.getByLabel("Event type", { exact: true }).selectOption("login");
  const table = page.getByRole("table", { name: "Audit log entries" });
  await expect(table.getByRole("cell", { name: "Signed in", exact: true }).first()).toBeVisible();

  await page.getByLabel("Event type", { exact: true }).selectOption("refresh_reuse");
  await expect(page.getByText("No audit entries match this event type.", { exact: true })).toBeVisible();
});
