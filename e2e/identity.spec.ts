import { expect, test, type Page } from "@playwright/test";

const staffUrl = process.env.E2E_STAFF_URL ?? "http://localhost:5174";
const options = { instituteName: "Instiora", passwordLoginEnabled: true, googleEnabled: true, microsoftEnabled: false };

async function mockSession(page: Page, role: "student" | "admin") {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    json: { user: { id: role, displayName: `Test ${role}`, role, mustChangePassword: false } },
  }));
}

test.beforeEach(async ({ page }) => {
  const signedOut = { status: 401, json: { error: { code: "UNAUTHENTICATED" } } };
  await page.route("**/api/auth/me", (route) => route.fulfill(signedOut));
  await page.route("**/api/auth/refresh", (route) => route.fulfill(signedOut));
  await page.route("**/api/v1/identity/options", (route) => route.fulfill({ json: options }));
});

test("invited students can start sign-in with an enabled provider", async ({ page }) => {
  await page.route("**/api/v1/identity/options", (route) => route.fulfill({
    json: { ...options, passwordLoginEnabled: false },
  }));
  await page.route("**/api/v1/identity/oidc/google/start", (route) => route.fulfill({
    json: { authorizationUrl: new URL("/oidc-test-provider", route.request().url()).href },
  }));
  await page.route("**/oidc-test-provider", (route) => route.fulfill({
    contentType: "text/html", body: "<h1>Provider sign-in</h1>",
  }));

  await page.goto("/#invite=test-invite-code");
  await expect(page.getByLabel("Invite code")).toHaveValue("test-invite-code");
  await expect(page).not.toHaveURL(/invite=/);
  await expect(page.getByLabel("Username or email")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue with Microsoft" })).toHaveCount(0);

  const started = page.waitForRequest("**/api/v1/identity/oidc/google/start");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  expect((await started).postDataJSON()).toEqual({ portal: "student", inviteCode: "test-invite-code" });
  await expect(page.getByRole("heading", { name: "Provider sign-in" })).toBeVisible();
});

test("a failed provider sign-in returns staff to their sign-in options", async ({ page }) => {
  await page.route("**/api/v1/identity/options", (route) => route.fulfill({
    json: { ...options, googleEnabled: false, microsoftEnabled: true },
  }));

  await page.goto(new URL("/staff/login?oidc=failed", staffUrl).href);
  await expect(page.getByRole("alert")).toContainText("Not registered. Contact your admin or use your invite link.");
  await expect(page.getByRole("button", { name: "Continue with Microsoft" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Invite code")).toHaveCount(0);
  await page.getByRole("button", { name: "I have an invite" }).click();
  await expect(page.getByLabel("Invite code")).toBeVisible();
});

test("a student verifies their sign-in before removing a linked method", async ({ page }) => {
  let reauthenticated = false;
  let googleLinked = true;
  await mockSession(page, "student");
  await page.route("**/api/academics/profile", (route) => route.fulfill({
    json: { displayName: "Test Student", username: "teststudent", role: "student" },
  }));
  await page.route("**/api/v1/identity/methods", (route) => route.fulfill({
    json: { methods: [{ provider: "password", enabled: true }, ...(googleLinked ? [
      { provider: "google", email: "student@example.test", enabled: true },
    ] : [])], reauthenticated },
  }));
  await page.route("**/api/v1/identity/reauth/password", (route) => {
    expect(route.request().headers()["x-instiora-actor"]).toBe("student:student");
    expect(route.request().postDataJSON()).toEqual({ password: "currentPassword" });
    reauthenticated = true;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/v1/identity/methods/google", (route) => {
    expect(reauthenticated).toBe(true);
    expect(route.request().method()).toBe("DELETE");
    googleLinked = false;
    return route.fulfill({ status: 204 });
  });

  await page.goto("/profile");
  const remove = page.getByRole("button", { name: "Remove Google" });
  await expect(remove).toBeDisabled();
  await page.getByLabel("Verify with your password").fill("currentPassword");
  await page.getByRole("button", { name: "Verify password" }).click();
  await remove.click();
  await page.getByRole("button", { name: "Confirm removal" }).click();
  await expect(page.getByText("Sign-in method removed.")).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Link Google" })).toBeEnabled();
});

test("an admin can issue a printable invite without email and inspect CSV registration results", async ({ page }) => {
  const account = { id: "student-id", username: "noreply", displayName: "New Student", role: "student", active: true };
  const inviteUrl = new URL("/#invite=printable-code", staffUrl).href;
  await mockSession(page, "admin");
  await page.route("**/api/v1/identity/policy", (route) => route.fulfill({ json: {
    passwordLoginEnabled: true, google: { enabled: true }, microsoft: { enabled: false, allowedTenantIds: [] },
    allowedEmailDomains: [], personalEmailRoles: ["student"], inviteTtlDays: 7,
  } }));
  await page.route("**/api/v1/identity/admin/users?*", (route) => route.fulfill({ json: { items: [account], total: 1, page: 1, limit: 25 } }));
  await page.route("**/api/v1/identity/admin/users/student-id/methods", (route) => route.fulfill({ json: { methods: [], reauthenticated: false } }));
  await page.route("**/api/v1/identity/admin/invites", (route) => {
    expect(route.request().headers()["x-instiora-actor"]).toBe("admin:admin");
    expect(route.request().postDataJSON()).toEqual({ userId: "student-id", provider: "any", delivery: "print" });
    return route.fulfill({ status: 201, json: { delivery: { channel: "print", status: "ready", code: "printable-code", url: inviteUrl } } });
  });
  await page.route("**/api/v1/identity/admin/registration/csv", (route) => {
    expect(route.request().postDataJSON()).toEqual({ csv: "username,displayName\nnew.student,New Student\nbad,Bad Row", credentials: "temporary_password" });
    return route.fulfill({ json: { results: [
      { row: 2, status: "registered", username: "new.student", temporaryPassword: "one-time-password" },
      { row: 3, status: "failed", error: { message: "The username is already in use." } },
    ] } });
  });

  await page.goto(new URL("/staff/identity", staffUrl).href);
  await page.getByRole("button", { name: "Manage noreply" }).click();
  await expect(page.getByLabel("Invite delivery").getByRole("option", { name: "Email", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Issue invitation", exact: true }).click();
  await expect(page.getByLabel("Invite link")).toHaveValue(inviteUrl);
  await page.getByRole("button", { name: "CSV registration" }).click();
  await page.getByLabel("CSV data").fill("username,displayName\nnew.student,New Student\nbad,Bad Row");
  await page.getByLabel("Credentials").selectOption("temporary_password");
  await page.getByRole("button", { name: "Register accounts" }).click();
  await expect(page.getByRole("status")).toContainText("1 registered. 1 failed.");
  await expect(page.getByLabel("Temporary password")).toHaveValue("one-time-password");
  await expect(page.getByRole("alert")).toContainText("The username is already in use.");
});
