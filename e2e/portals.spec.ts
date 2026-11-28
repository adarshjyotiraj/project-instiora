import { expect, test, type Page } from "@playwright/test";

const staffUrl = process.env.E2E_STAFF_URL ?? "http://localhost:5174";
const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const student = {
  identifier: "demo.student",
  password: "InstioraStudentTest!23",
};
const staff = {
  identifier: "demo.admin",
  password: "InstioraAdminTest!23",
};
const teacher = {
  identifier: "demo.teacher",
  password: "InstioraTeacherTest!23",
};
const firstLogin = {
  identifier: "demo.first",
  password: "InstioraFirstTest!23",
};

async function signIn(page: Page, account: typeof student) {
  await page.getByLabel("Username or email").fill(account.identifier);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("student startup reports completed checks on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });

  let releaseSession!: () => void;
  const delaySession = new Promise<void>((resolve) => { releaseSession = resolve; });
  await page.route("**/api/auth/me", async (route) => {
    await delaySession;
    await route.continue();
  });

  try {
    await page.goto("/");
    await expect(page.getByText("Institute check complete")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Portal startup checks" })).toHaveAttribute("value", "1");
    await expect(page.getByText("50%", { exact: true })).toBeVisible();
  } finally {
    releaseSession();
  }

  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("student can sign in, renew a session across tabs, and sign out", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Student portal" })).toBeVisible();
  await signIn(page, student);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  const otherTab = await context.newPage();
  await context.clearCookies({ name: "instiora_access" });
  await Promise.all([page.reload(), otherTab.goto("/")]);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(otherTab.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  await otherTab.reload();
  await expect(otherTab.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("a stale student tab cannot save contact details to another account", async ({ page, context }) => {
  await page.goto("/");
  await signIn(page, student);
  await page.getByRole("link", { name: "Profile & settings" }).click();
  const mobile = page.getByLabel("Mobile", { exact: true });
  await mobile.fill("+91 90000 98765");

  const otherTab = await context.newPage();
  await otherTab.goto("/");
  await otherTab.getByRole("button", { name: "Sign out" }).click();
  await signIn(otherTab, { identifier: "e2e.other-student", password: "InstioraSecondTest!23" });
  await expect(otherTab.getByText("Jamie Das", { exact: true }).first()).toBeVisible();

  const save = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/academics/profile" && response.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Save contact details" }).click();
  expect((await save).status()).toBe(409);
  await expect(page.getByText("Jamie Das", { exact: true }).first()).toBeVisible();
  await expect(mobile).toHaveValue("");
});

test("staff can sign in from the staff base path", async ({ page }) => {
  await page.goto(new URL("/staff/", staffUrl).href);
  await expect(page.getByRole("heading", { name: "Staff portal" })).toBeVisible();
  await signIn(page, staff);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page).toHaveURL(new URL("/staff/", staffUrl).href);
});

test("teacher attendance and marks appear in the enrolled student's portal", async ({ browser, page }) => {
  await page.goto(new URL("/staff/", staffUrl).href);
  await signIn(page, teacher);
  const todaysClasses = page.getByRole("table", { name: "Today’s classes" });
  const classRow = todaysClasses.getByRole("row").filter({ hasText: /Calculus I.*10:00/ });
  await classRow.getByRole("link", { name: /Attendance for/ }).click();
  const attendance = page.getByLabel("Attendance for Avery Rao");
  await expect(attendance).toHaveValue("Absent");
  const classDate = await page.getByLabel("Class date").inputValue();
  await attendance.selectOption("Present");
  await page.getByRole("button", { name: "Save attendance" }).click();
  await expect(page.getByText("Attendance saved.")).toBeVisible();

  await page.getByRole("link", { name: "Classes", exact: true }).click();
  const assigned = page.getByRole("table", { name: "Assigned classes" });
  await assigned.getByRole("row").filter({ hasText: /Calculus I.*10:00/ }).first()
    .getByRole("link", { name: "Marks", exact: true }).click();
  await page.getByLabel("Student", { exact: true }).selectOption({ label: "Avery Rao · 01" });
  await page.getByLabel("Assessment title").fill("Calculus checkpoint");
  await page.getByLabel("Assessment date").fill(classDate);
  await page.getByLabel("Score", { exact: true }).fill("18");
  await page.getByLabel("Maximum score").fill("20");
  await page.getByRole("button", { name: "Save mark" }).click();
  await expect(page.getByText("Mark saved.")).toBeVisible();

  const studentContext = await browser.newContext();
  try {
    const studentPage = await studentContext.newPage();
    await studentPage.goto(studentUrl);
    await signIn(studentPage, student);
    const navigation = studentPage.getByRole("navigation", { name: "Portal navigation" });
    await navigation.getByRole("link", { name: "Day attendance" }).click();
    await expect(studentPage.getByLabel("Choose date")).toHaveValue(classDate);
    const calculus = studentPage.getByRole("listitem").filter({ hasText: /10:00.*Calculus I/ });
    await expect(calculus.getByText("Present", { exact: true })).toBeVisible();
    await expect(calculus.getByText("Anika Mehta")).toBeVisible();
    await navigation.getByRole("link", { name: "Marks", exact: true }).click();
    const checkpoint = studentPage.getByRole("row", { name: /Calculus checkpoint.*18.*20/ });
    await expect(checkpoint).toBeVisible();
    const term = studentPage.getByLabel("Term", { exact: true });
    await expect(term).toHaveValue("");
    await term.selectOption({ label: "Prior demo term" });
    await expect(studentPage.getByText("No marks have been published for this term.")).toBeVisible();
    await term.selectOption({ label: "Current term" });
    await expect(checkpoint).toBeVisible();
    await navigation.getByRole("link", { name: "Attendance", exact: true }).click();
    await expect(studentPage.getByRole("heading", { name: "Attendance", exact: true })).toBeVisible();
    await term.selectOption({ label: "Prior demo term" });
    await expect(studentPage.getByRole("region", { name: "Regular attendance" }).getByText("Prior demo term", { exact: true })).toBeVisible();
    await expect(studentPage.getByRole("region", { name: "Subject attendance" }).getByText("Calculus I", { exact: true })).toBeVisible();
    await expect(studentPage.getByText("Foundations of Computing", { exact: true })).not.toBeVisible();
    await navigation.getByRole("link", { name: "Profile & settings" }).click();
    await expect(studentPage.getByText("DEMO-E001", { exact: true })).toBeVisible();
    await studentPage.getByLabel("Mobile", { exact: true }).fill("+91 90000 12345");
    await studentPage.getByRole("button", { name: "Save contact details" }).click();
    await expect(studentPage.getByText("Contact details saved.")).toBeVisible();
    await studentPage.reload();
    await expect(studentPage.getByLabel("Mobile", { exact: true })).toHaveValue("+91 90000 12345");
  } finally {
    await studentContext.close();
  }
});

test("admin sees batch attendance and can add an academic subject", async ({ page }) => {
  await page.goto(new URL("/staff/", staffUrl).href);
  await signIn(page, staff);
  await expect(page.getByRole("region", { name: "Batch attendance chart" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Batch attendance" }).getByText(/BSc Computer Science/)).toBeVisible();
  await page.getByRole("link", { name: "Manage academics" }).click();
  await page.getByRole("link", { name: "Subjects", exact: true }).click();
  await page.getByRole("button", { name: "Add subject" }).click();
  await page.getByLabel("Subject name").fill("Computer Networks");
  await page.getByLabel("Subject code").fill("E2E-NET101");
  await page.getByLabel("Subject type").selectOption("lab");
  await page.getByRole("button", { name: "Save subject" }).click();
  await expect(page.getByText("Subject saved.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Subjects" }).getByRole("row", { name: /E2E-NET101 Computer Networks Lab/ })).toBeVisible();
});

test("staff access rejects a student account", async ({ page }) => {
  await page.goto(new URL("/staff/", staffUrl).href);
  await signIn(page, student);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("invalid credentials show an error and allow another attempt", async ({ page }) => {
  await page.goto("/");
  await signIn(page, { ...student, password: "wrong-password" });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
});

test("account with a temporary password must change it before access", async ({ page }) => {
  const newPassword = "InstioraChangedTest!24";
  await page.goto("/");
  await signIn(page, firstLogin);
  await expect(page.getByRole("heading", { name: "Change your password" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Change your password" })).toBeVisible();
  await page.getByLabel("Current password").fill(firstLogin.password);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByRole("link", { name: "Attendance", exact: true }).click();
  await expect(page.getByText("No enrolled terms yet.")).toBeVisible();
  await expect(page.getByLabel("Term", { exact: true }).getByRole("option")).toHaveText(["Current term"]);
  await expect(page.getByText("No subject attendance is available for this term.")).toBeVisible();
});

test("password recovery acknowledges a correctly formatted email", async ({ page }) => {
  await page.goto(new URL("/staff/", staffUrl).href);
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL(new URL("/staff/forgot-password", staffUrl).href);
  await page.getByLabel("Email address").fill("example@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText("If an account exists");
});

test("checking login methods keeps password sign-in hidden when it is unavailable", async ({ page }) => {
  const disabled = {
    status: 403,
    json: { error: { code: "PASSWORD_LOGIN_DISABLED", message: "Password sign-in is disabled.", requestId: "test" } },
  };
  let refreshRequests = 0;
  await page.route("**/api/auth/me", (route) => route.fulfill(disabled));
  await page.route("**/api/auth/refresh", (route) => {
    refreshRequests += 1;
    return route.fulfill(disabled);
  });

  let releaseMethods!: () => void;
  const delayMethods = new Promise<void>((resolve) => {
    releaseMethods = resolve;
  });

  await page.route("**/api/v1/identity/options", async (route) => {
    await delayMethods;
    await route.fulfill({
      json: { passwordLoginEnabled: false, googleEnabled: false, microsoftEnabled: false, instituteName: "Instiora" },
    });
  });
  await page.goto("/");
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  const status = page.getByRole("status");
  try {
    await expect(status).toContainText("Checking sign-in availability");
    await expect(submit).toHaveCount(0);
  } finally {
    releaseMethods();
  }
  await expect(status).toContainText("No sign-in methods are currently available");
  await expect(submit).toHaveCount(0);
  expect(refreshRequests).toBe(0);
});

test("sign-in shows disabled status when session refresh is refused", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    json: { error: { code: "UNAUTHENTICATED", message: "Sign in to continue.", requestId: "test" } },
  }));
  await page.route("**/api/auth/refresh", (route) => route.fulfill({
    status: 403,
    json: { error: { code: "PASSWORD_LOGIN_DISABLED", message: "Password sign-in is disabled.", requestId: "test" } },
  }));
  await page.route("**/api/v1/identity/options", (route) => route.fulfill({
    json: { passwordLoginEnabled: false, googleEnabled: false, microsoftEnabled: false, instituteName: "Instiora" },
  }));

  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("No sign-in methods are currently available");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);
});

test("resetting a password from a fragment link clears the current session", async ({ page }) => {
  const token = "a".repeat(43);
  const newPassword = "InstioraResetTest!24";
  let sessionActive = true;
  const signedOut = {
    status: 401,
    json: { error: { code: "UNAUTHENTICATED", message: "Sign in to continue.", requestId: "test" } },
  };
  await page.route("**/api/v1/identity/options", (route) => route.fulfill({
    json: { passwordLoginEnabled: true, googleEnabled: false, microsoftEnabled: false, instituteName: "Instiora" },
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill(sessionActive ? {
    json: { user: { id: "student", displayName: "Demo Student", role: "student", mustChangePassword: false } },
  } : signedOut));
  await page.route("**/api/auth/refresh", (route) => route.fulfill(signedOut));
  await page.route("**/api/auth/reset-password", (route) => {
    expect(route.request().postDataJSON()).toEqual({ token, newPassword });
    sessionActive = false;
    return route.fulfill({ status: 204 });
  });

  await page.goto(`/reset-password#token=${token}`);
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByRole("link", { name: "Attendance", exact: true })).toBeVisible();
  await page.goBack();

  await expect(page.getByLabel("New password")).toBeVisible();
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status")).toContainText("Your password was updated");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("login methods can be retried after an API error", async ({ page }) => {
  const signedOut = { status: 401, json: { error: { code: "UNAUTHENTICATED" } } };
  await page.route("**/api/auth/me", (route) => route.fulfill(signedOut));
  await page.route("**/api/auth/refresh", (route) => route.fulfill(signedOut));
  let optionsAvailable = false;
  const availableOptions = {
    json: { passwordLoginEnabled: true, googleEnabled: false, microsoftEnabled: false, instituteName: "Instiora" },
  };
  const unavailableOptions = {
    status: 503,
    json: { error: { code: "UNAVAILABLE", message: "Unavailable", requestId: "test" } },
  };
  await page.route("**/api/v1/identity/options", (route) =>
    route.fulfill(optionsAvailable ? availableOptions : unavailableOptions),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(submit).toHaveCount(0);
  optionsAvailable = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(submit).toBeEnabled();
});
