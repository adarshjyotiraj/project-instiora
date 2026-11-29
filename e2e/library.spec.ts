import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const accounts = {
  student: { username: "demo.student", password: "InstioraStudentTest!23" },
  admin: { username: "demo.admin", password: "InstioraAdminTest!23" },
};

async function signIn(page: Page, role: keyof typeof accounts) {
  await page.goto(role === "student" ? studentUrl : staffUrl);
  await page.getByLabel("Username or email").fill(accounts[role].username);
  await page.getByLabel("Password", { exact: true }).fill(accounts[role].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function openLibrary(page: Page) {
  await page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
}

async function getSession(page: Page, url: string) {
  const session = await page.request.get(new URL("/api/auth/me", url).href);
  expect(session.ok(), await session.text()).toBe(true);
  const { user } = await session.json();
  return user;
}

test("library staff can release a returned copy for other students", async ({ page: student, browser }) => {
  const adminContext = await browser.newContext();
  let restoreStudentService: (() => Promise<void>) | undefined;
  try {
    const admin = await adminContext.newPage();
    const stamp = Date.now();
    const title = `Engineering Field Guide ${stamp}`;
    const code = `ENG-${stamp}`;

    await Promise.all([signIn(admin, "admin"), signIn(student, "student")]);
    const [adminUser, studentUser] = await Promise.all([getSession(admin, staffUrl), getSession(student, studentUrl)]);
    const serviceUrl = new URL(`/api/v1/campus/services/${studentUser.id}/library`, staffUrl).href;
    async function setServiceActive(active: boolean) {
      const response = await admin.request.put(serviceUrl, {
        headers: { "X-Instiora-Actor": `${adminUser.id}:${adminUser.role}` }, data: { active },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
    await openLibrary(student);
    await expect(student.getByText("Your library service is inactive. Contact the library for help.")).toBeVisible();
    await setServiceActive(true);
    restoreStudentService = () => setServiceActive(false);

    await openLibrary(admin);
    await admin.getByRole("button", { name: "Add book", exact: true }).click();
    await admin.getByLabel("Book title", { exact: true }).fill(title);
    await admin.getByLabel("Author", { exact: true }).fill("Alex Nguyen");
    await admin.getByLabel("Catalog code", { exact: true }).fill(code);
    await admin.getByLabel("Total copies", { exact: true }).fill("1");
    await admin.getByLabel("Shelf location", { exact: true }).fill("Engineering A-1");
    await admin.getByRole("button", { name: "Save book", exact: true }).click();
    await expect(admin.getByText("Book saved.", { exact: true })).toBeVisible();

    await student.reload();
    const catalog = student.getByRole("region", { name: "Catalog", exact: true });
    await catalog.getByLabel("Search catalog").fill(code);
    await catalog.getByRole("button", { name: "Search", exact: true }).click();
    const result = catalog.getByRole("listitem").filter({ hasText: title });
    await expect(result.getByText("1 of 1 copies available", { exact: true })).toBeVisible();
    await result.getByRole("button", { name: "Reserve", exact: true }).click();
    await expect(result.getByText("0 of 1 copies available", { exact: true })).toBeVisible();
    const held = student.getByRole("region", { name: "My reservations", exact: true })
      .getByRole("listitem").filter({ hasText: title });
    await expect(held.getByText("Reserved", { exact: true })).toBeVisible();

    await admin.reload();
    const managed = admin.getByRole("region", { name: "Reservations", exact: true })
      .getByRole("listitem").filter({ hasText: title });
    await expect(managed.getByText("Avery Rao", { exact: true })).toBeVisible();
    await managed.getByRole("button", { name: "Mark collected", exact: true }).click();
    await expect(managed.getByText("Collected", { exact: true })).toBeVisible();
    await managed.getByRole("button", { name: "Mark returned", exact: true }).click();
    await expect(managed.getByText("Returned", { exact: true })).toBeVisible();
    await student.reload();
    await expect(held.getByText("Returned", { exact: true })).toBeVisible();
    await catalog.getByLabel("Search catalog").fill(code);
    await catalog.getByRole("button", { name: "Search", exact: true }).click();
    await expect(result.getByText("1 of 1 copies available", { exact: true })).toBeVisible();
  } finally {
    try {
      await restoreStudentService?.();
    } finally {
      await adminContext.close();
    }
  }
});
