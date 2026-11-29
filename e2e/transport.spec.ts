import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const accounts = {
  student: { username: "demo.student", password: "InstioraStudentTest!23" },
  admin: { username: "demo.admin", password: "InstioraAdminTest!23" },
};

async function openTransport(page: Page, role: keyof typeof accounts) {
  await page.goto(role === "student" ? studentUrl : staffUrl);
  await page.getByLabel("Username or email").fill(accounts[role].username);
  await page.getByLabel("Password", { exact: true }).fill(accounts[role].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Transport", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Transport", exact: true })).toBeVisible();
}

test("transport management assigns a pickup stop that only active service exposes to the student", async ({ page: student, browser }) => {
  const adminContext = await browser.newContext();
  try {
    const admin = await adminContext.newPage();
    await Promise.all([openTransport(admin, "admin"), openTransport(student, "student")]);
    const stamp = Date.now();
    const vehicle = `Cedar Bus ${stamp}`;
    const registration = `DEMO ${stamp}`;
    const route = `Cedar Route ${stamp}`;
    const code = `CEDAR-${stamp}`;
    const stop = `Cedar Park ${stamp}`;

    await admin.getByRole("button", { name: "Add vehicle", exact: true }).click();
    await admin.getByLabel("Vehicle label", { exact: true }).fill(vehicle);
    await admin.getByLabel("Registration number", { exact: true }).fill(registration);
    await admin.getByRole("button", { name: "Save vehicle", exact: true }).click();
    await expect(admin.getByText("Vehicle saved.", { exact: true })).toBeVisible();

    await admin.getByRole("button", { name: "Routes and stops", exact: true }).click();
    await admin.getByRole("button", { name: "Add route", exact: true }).click();
    await admin.getByLabel("Route name", { exact: true }).fill(route);
    await admin.getByLabel("Route code", { exact: true }).fill(code);
    await admin.getByLabel("Vehicle", { exact: true }).selectOption({ label: `${vehicle} · ${registration}` });
    await admin.getByRole("button", { name: "Save route", exact: true }).click();
    await expect(admin.getByText("Route saved.", { exact: true })).toBeVisible();

    await admin.getByRole("button", { name: `Manage stops for ${route}`, exact: true }).click();
    await admin.getByRole("button", { name: "Add stop", exact: true }).click();
    await admin.getByLabel("Stop name", { exact: true }).fill(stop);
    await admin.getByLabel("Pickup time", { exact: true }).fill("07:15");
    await admin.getByLabel("Pickup location", { exact: true }).fill("East entrance");
    await admin.getByRole("button", { name: "Save stop", exact: true }).click();
    await expect(admin.getByText("Stop saved.", { exact: true })).toBeVisible();

    await admin.getByRole("button", { name: "Student assignments", exact: true }).click();
    await admin.getByLabel("Search students by name or username", { exact: true }).fill(accounts.student.username);
    const studentRow = admin.getByRole("listitem").filter({ hasText: accounts.student.username });
    await studentRow.getByRole("button", { name: "Assign stop" }).click();
    await admin.getByLabel("Route", { exact: true }).selectOption({ label: `${route} · ${code}` });
    await admin.getByLabel("Pickup stop", { exact: true }).selectOption({ label: `${stop} · 07:15` });
    await admin.getByRole("button", { name: "Save assignment", exact: true }).click();
    await expect(studentRow.getByText(stop, { exact: true })).toBeVisible();

    await student.reload();
    await expect(student.getByText("Your transport service is inactive. Contact the institute to request access.")).toBeVisible();
    await expect(student.getByText(stop, { exact: true })).toHaveCount(0);

    await admin.getByRole("link", { name: "Campus settings", exact: true }).click();
    const services = admin.getByRole("region", { name: "Student services", exact: true });
    await services.getByLabel("Search students by name or username", { exact: true }).fill(accounts.student.username);
    await services.getByRole("button", { name: "Search", exact: true }).click();
    await services.getByRole("button", { name: "Activate Transport for Avery Rao", exact: true }).click();
    const deactivate = services.getByRole("button", { name: "Deactivate Transport for Avery Rao", exact: true });
    await expect(deactivate).toBeEnabled();
    try {
      await student.reload();
      await expect(student.getByRole("heading", { name: route, exact: true })).toBeVisible();
      await expect(student.getByText(stop, { exact: true })).toBeVisible();
      await expect(student.getByText("07:15", { exact: true })).toBeVisible();
      await expect(student.getByText("East entrance", { exact: true })).toBeVisible();
    } finally {
      await deactivate.click();
      await expect(services.getByRole("button", { name: "Activate Transport for Avery Rao", exact: true })).toBeEnabled();
    }
  } finally {
    await adminContext.close();
  }
});
