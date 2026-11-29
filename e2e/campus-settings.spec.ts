import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;

async function signIn(page: Page, url: string, username: string, password: string) {
  await page.goto(url);
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("campus settings control student module visibility and publish institute contact details", async ({ page: student, browser }) => {
  const adminContext = await browser.newContext();
  try {
    const admin = await adminContext.newPage();
    await Promise.all([
      signIn(admin, staffUrl, "demo.admin", "InstioraAdminTest!23"),
      signIn(student, studentUrl, "demo.student", "InstioraStudentTest!23"),
    ]);
    const navigation = student.getByRole("navigation", { name: "Portal navigation" });
    const transportLink = navigation.getByRole("link", { name: "Transport", exact: true });
    await expect(transportLink).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Campus settings", exact: true })).toHaveCount(0);
    await transportLink.click();
    await admin.getByRole("link", { name: "Campus settings", exact: true }).click();
    const modules = admin.getByRole("region", { name: "Campus modules", exact: true });
    const disable = modules.getByRole("button", { name: "Disable Transport", exact: true });
    const enable = modules.getByRole("button", { name: "Enable Transport", exact: true });
    await disable.click();
    await expect(enable).toBeEnabled();
    try {
      await student.reload();
      await expect(student.getByText("This module is unavailable.", { exact: true })).toBeVisible();
      await expect(transportLink).toHaveCount(0);
    } finally {
      await enable.click();
      await expect(disable).toBeEnabled();
    }

    const editor = admin.getByRole("region", { name: "Institute contact details", exact: true });
    const website = editor.getByLabel("Website", { exact: true });
    const save = editor.getByRole("button", { name: "Save contact details", exact: true });
    await website.fill("http://college.example");
    await save.click();
    await expect(website).toHaveAttribute("aria-invalid", "true");
    await website.fill("https://college.example");
    await editor.getByLabel("Email", { exact: true }).fill("desk@college.example");
    await editor.getByLabel("Help and support", { exact: true }).fill("The help desk is open on weekdays.");
    await editor.getByRole("button", { name: "Add social link", exact: true }).click();
    await editor.getByLabel("Social link label", { exact: true }).fill("Campus updates");
    await editor.getByLabel("Social link URL", { exact: true }).fill("https://social.example/college");
    await save.click();
    await expect(editor.getByText("Contact details saved.", { exact: true })).toBeVisible();

    try {
      await navigation.getByRole("link", { name: "College contact", exact: true }).click();
      await expect(student.getByRole("heading", { name: "College contact", exact: true })).toBeVisible();
      await expect(student.getByRole("link", { name: "desk@college.example", exact: true })).toHaveAttribute("href", "mailto:desk@college.example");
      await expect(student.getByRole("link", { name: "Institute website", exact: true })).toHaveAttribute("href", "https://college.example");
      await expect(student.getByText("The help desk is open on weekdays.", { exact: true })).toBeVisible();
      await expect(student.getByRole("link", { name: "Campus updates", exact: true })).toHaveAttribute("href", "https://social.example/college");
      await navigation.getByRole("link", { name: "Profile & settings", exact: true }).click();
      await expect(student.getByRole("heading", { name: "Profile & settings", exact: true })).toBeVisible();
      const support = student.getByRole("region", { name: "Help and support", exact: true });
      await expect(support.getByText("The help desk is open on weekdays.", { exact: true })).toBeVisible();
      await expect(support.getByRole("link", { name: "Campus updates", exact: true })).toHaveAttribute("href", "https://social.example/college");
    } finally {
      await website.fill("");
      await editor.getByLabel("Email", { exact: true }).fill("");
      await editor.getByLabel("Help and support", { exact: true }).fill("");
      await editor.getByRole("button", { name: "Remove social link 1", exact: true }).click();
      await save.click();
      await expect(editor.getByText("Contact details saved.", { exact: true })).toBeVisible();
    }
  } finally {
    await adminContext.close();
  }
});
