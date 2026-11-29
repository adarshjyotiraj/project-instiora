import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const adminPassword = "InstioraAdminTest!23";

test("an admin verifies their sign-in to change a staff account role", async ({ page }) => {
  const username = `role.staff.${randomUUID().slice(0, 8)}`;
  await page.goto(staffUrl);
  await page.getByLabel("Username or email").fill("demo.admin");
  await page.getByLabel("Password", { exact: true }).fill(adminPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const identityLink = page.getByRole("link", { name: "Identity", exact: true });
  await identityLink.click();

  await page.getByRole("button", { name: "CSV registration" }).click();
  await page.getByLabel("CSV data").fill(`username,displayName,role\n${username},Role Test Staff,staff`);
  await page.getByLabel("Credentials").selectOption("temporary_password");
  await page.getByRole("button", { name: "Register accounts" }).click();
  await expect(page.getByLabel("Temporary password")).toBeVisible();

  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const manage = page.getByRole("button", { name: `Manage ${username}`, exact: true });
  await page.getByLabel("Search by name, username, or email").fill(username);
  await manage.click();
  const editor = page.getByRole("region", { name: `Manage ${username}`, exact: true });
  const role = editor.getByLabel("Account role", { exact: true });
  const save = editor.getByRole("button", { name: "Save role", exact: true });
  await expect(role).toBeDisabled();
  await expect(save).toBeDisabled();

  await editor.getByRole("link", { name: "Verify your sign-in in Profile & settings to change roles" }).click();
  await page.getByLabel("Verify with your password").fill(adminPassword);
  await page.getByRole("button", { name: "Verify password" }).click();
  await expect(page.getByText("Your sign-in was verified.")).toBeVisible();

  await identityLink.click();
  await page.getByLabel("Search by name, username, or email").fill(username);
  await manage.click();
  await expect(role).toBeEnabled();
  await expect(role).toHaveValue("staff");
  await expect(save).toBeDisabled();
  await editor.getByRole("button", { name: "Issue invitation", exact: true }).click();
  const invite = editor.getByLabel("Invite link", { exact: true });
  await expect(invite).toBeVisible();
  await role.selectOption("teacher");
  await save.click();

  await expect(editor.getByText("Account role updated.")).toBeVisible();
  await expect(invite).toHaveCount(0);
  await expect(editor.getByText(`${username} · Teacher`, { exact: true })).toBeVisible();
  await expect(manage.locator("xpath=ancestor::tr").getByRole("cell", { name: "Teacher", exact: true })).toBeVisible();
  await expect(save).toBeDisabled();

  await page.getByRole("button", { name: "Invitations", exact: true }).click();
  const invitations = page.getByRole("table", { name: "Identity invitations" });
  const invitationRow = invitations.getByRole("row").filter({ has: page.getByRole("cell", { name: username, exact: true }) });
  await expect(invitationRow.getByRole("cell", { name: "Revoked", exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Audit log", exact: true }).click();
  await page.getByLabel("Event type", { exact: true }).selectOption("identity_role_changed");
  const audit = page.getByRole("table", { name: "Audit log entries" });
  await expect(audit.getByRole("cell", { name: "Staff to Teacher", exact: true }).first()).toBeVisible();
});
