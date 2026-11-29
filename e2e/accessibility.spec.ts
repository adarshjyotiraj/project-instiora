import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const credentials = {
  student: { username: "demo.student", password: "InstioraStudentTest!23" },
  admin: { username: "demo.admin", password: "InstioraAdminTest!23" },
  teacher: { username: "demo.teacher", password: "InstioraTeacherTest!23" },
};
const wcagTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectAccessible(page: Page, view: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const result = await new AxeBuilder({ page }).withTags(wcagTags).analyze();
  expect(result.violations.map(({ id, nodes }) => ({
    rule: id,
    elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  })), view).toEqual([]);
}

async function signIn(page: Page, role: keyof typeof credentials) {
  const { username, password } = credentials[role];
  await page.goto(role === "student" ? studentUrl : staffUrl);
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Portal shortcuts" })).toBeVisible();
}

const loginViews = [
  { name: "student", url: studentUrl },
  { name: "staff", url: staffUrl },
];

for (const { name, url } of loginViews) {
  test(`${name} sign-in has no automated WCAG A/AA violations`, async ({ page }) => {
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await expectAccessible(page, `${name} sign-in`);
  });
}

test.describe("mobile student attendance", () => {
  test.use({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

  test("provides keyboard navigation and reflows at 320 pixels", async ({ page }) => {
    await signIn(page, "student");
    await expect(page.getByRole("heading", { name: "Attendance overview" })).toBeVisible();
    await expectAccessible(page, "student home");

    const main = page.getByRole("main");
    const skip = page.getByRole("link", { name: "Skip to content", exact: true });
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(main).toBeFocused();

    const navigation = page.getByRole("navigation", { name: "Portal navigation" });
    const menu = page.getByRole("button", { name: "Open navigation" });
    await menu.press("Enter");
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await expectAccessible(page, "mobile navigation");
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await menu.press("Enter");
    const attendance = navigation.getByRole("link", { name: "Attendance", exact: true });
    await attendance.press("Enter");
    await expect(main).toBeFocused();
    await expect(page.getByRole("heading", { name: "Subject attendance", exact: true })).toBeVisible();
    await expectAccessible(page, "student attendance");

    await menu.press("Enter");
    await expect(attendance).toHaveAttribute("aria-current", "page");
    const day = navigation.getByRole("link", { name: "Day attendance", exact: true });
    await day.press("Enter");
    await expect(main).toBeFocused();
    await expect(page.getByRole("listitem").filter({ hasText: /10:00.*Calculus I/ })).toBeVisible();
    await expectAccessible(page, "student day attendance");
    await menu.press("Enter");
    await expect(day).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth })))
      .toEqual({ viewport: 320, document: 320 });
  });
});

test("tablet users can operate the account menu and reach profile sections by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await signIn(page, "student");
  const rail = page.getByRole("navigation", { name: "Portal navigation" });
  await expect(rail.getByRole("link", { name: "Attendance", exact: true })).toBeVisible();

  const account = page.getByRole("button", { name: /Account menu for/ });
  const shortcuts = page.getByRole("navigation", { name: "Account shortcuts" });
  await account.press("Enter");
  await expect(shortcuts.getByRole("link", { name: "Change password" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(shortcuts.getByRole("link", { name: "Profile & settings" })).toBeFocused();
  await expectAccessible(page, "tablet account menu");
  await page.keyboard.press("Escape");
  await expect(shortcuts).toBeHidden();
  await expect(account).toBeFocused();

  await account.press("Space");
  await shortcuts.getByRole("link", { name: "Notification settings" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Notification settings" })).toBeFocused();
  await expect(shortcuts).toBeHidden();
  await account.press("Enter");
  await shortcuts.getByRole("link", { name: "Linked sign-in methods" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Sign-in methods", exact: true })).toBeFocused();
});

test("admin attendance chart has a named table and an accessible dashboard", async ({ page }) => {
  await signIn(page, "admin");
  await expect(page.getByRole("region", { name: "Batch attendance chart" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Batch attendance" }).getByText(/BSc Computer Science/)).toBeVisible();
  await expectAccessible(page, "staff dashboard");
});

test("academic management keeps keyboard focus when opening and closing a form", async ({ page }) => {
  await signIn(page, "admin");
  await page.getByRole("link", { name: "Manage academics", exact: true }).click();
  await page.getByRole("link", { name: "Subjects", exact: true }).click();
  const add = page.getByRole("button", { name: "Add subject", exact: true });
  await add.press("Enter");
  await expect(page.getByRole("heading", { name: "Add subject", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  const subjectName = page.getByRole("textbox", { name: "Subject name", exact: true });
  await expect(subjectName).toBeFocused();
  const form = page.getByRole("region", { name: "Add subject", exact: true });
  await form.getByRole("button", { name: "Save subject", exact: true }).press("Enter");
  await expect(subjectName).toHaveAttribute("aria-invalid", "true");
  await expect(subjectName).toBeFocused();
  await expectAccessible(page, "academic subject form with validation errors");
  await form.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(add).toBeFocused();
});

test("teacher register has a labelled attendance status for each student", async ({ page }) => {
  await signIn(page, "teacher");
  const maths = page.getByRole("table", { name: "Today’s classes" }).getByRole("row").filter({ hasText: /Calculus I.*10:00/ });
  await maths.getByRole("link", { name: /Attendance for/ }).click();
  const roster = page.getByRole("region", { name: "Attendance register", exact: true });
  await expect(roster.getByLabel("Attendance for Avery Rao")).toBeVisible();
  await expectAccessible(page, "teacher attendance register");
});
