import { expect, test, type Page } from "@playwright/test";

const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const accounts = {
  admin: { identifier: "demo.admin", password: "InstioraAdminTest!23" },
  student: { identifier: "demo.student", password: "InstioraStudentTest!23" },
  teacher: { identifier: "demo.teacher", password: "InstioraTeacherTest!23" },
};

async function signIn(page: Page, account: keyof typeof accounts) {
  await page.goto(account === "student" ? studentUrl : staffUrl);
  await page.getByLabel("Username or email").fill(accounts[account].identifier);
  await page.getByLabel("Password", { exact: true }).fill(accounts[account].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

function portalLink(page: Page, name: string) {
  return page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name, exact: true });
}

test("a student can open a published holiday from its notification outside the default calendar range", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const title = `E2E campus holiday ${Date.now()}`;
  const holidayDate = "2020-02-03";
  const details = "The registrar and library were closed for the campus holiday.";

  await signIn(page, "admin");
  await portalLink(page, "Calendar").click();
  await page.getByRole("button", { name: "Manage calendar" }).click();
  await page.getByRole("button", { name: "New draft" }).click();
  await page.getByLabel("Category", { exact: true }).selectOption({ label: "Holiday" });
  await page.getByLabel("Audience").selectOption({ label: "Students only" });
  await page.getByLabel("Start date").fill(holidayDate);
  await page.getByLabel("End date").fill(holidayDate);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Details", { exact: true }).fill("Holiday details to review.");
  await page.getByRole("button", { name: "Save draft" }).click();

  const draft = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await draft.getByRole("button", { name: "Edit draft" }).click();
  await page.getByRole("textbox", { name: "Details", exact: true }).fill(details);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(draft.getByText(details)).toBeVisible();

  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await signIn(student, "student");
    await portalLink(student, "Calendar").click();
    const historicalCalendar = student.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/communication/calendar" && url.searchParams.get("from") === holidayDate;
    });
    await student.getByLabel("From", { exact: true }).fill(holidayDate);
    expect((await historicalCalendar).ok()).toBe(true);
    await expect(student.getByText("Loading calendar…", { exact: true })).toBeHidden();
    await expect(student.getByRole("link", { name: title, exact: true })).toHaveCount(0);

    await draft.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByRole("button", { name: "Confirm publish" }).click();
    await expect(page.getByText("Publication sent to its audience.")).toBeVisible();

    const upcomingCalendar = student.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/communication/calendar" && !url.searchParams.has("from");
    });
    await student.reload();
    expect((await upcomingCalendar).ok()).toBe(true);
    await expect(student.getByText("Loading calendar…", { exact: true })).toBeHidden();
    await expect(student.getByRole("link", { name: title, exact: true })).toHaveCount(0);

    await student.getByRole("navigation", { name: "Portal shortcuts" }).getByRole("link", { name: /^Notifications/ }).click();
    await student.getByRole("link", { name: `View details for ${title}`, exact: true }).click();
    await expect(student).toHaveURL(/\/calendar\?publication=[a-f0-9]{24}$/);
    await expect(student.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(student.getByText(details)).toBeVisible();
    await portalLink(student, "Notices").click();
    await expect(student.getByRole("heading", { name: "Campus notices", exact: true })).toBeVisible();
  } finally {
    await studentContext.close();
  }
});

test("a student sees the teacher's leave decision and calculus syllabus", async ({ browser, page }) => {
  const runId = Date.now();
  const reason = `E2E leave request ${runId}`;
  const review = "Approved. Please catch up on the assigned reading.";
  const title = `E2E Calculus I syllabus ${runId}`;
  const syllabus = "Week 1 covers limits, continuity, and introductory derivatives.";

  await signIn(page, "teacher");
  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await signIn(student, "student");
    await portalLink(student, "Day attendance").click();
    const date = student.getByLabel("Choose date");
    await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    const classDate = await date.inputValue();

    await portalLink(student, "Leave").click();
    await student.getByLabel("Start date").fill(classDate);
    await student.getByLabel("End date").fill(classDate);
    const teacherAndClass = student.getByLabel("Teacher and class");
    const calculus = teacherAndClass.getByRole("option", { name: /^Anika Mehta · Calculus I · Demo Term \d{4}$/ });
    await expect(calculus).toHaveCount(1);
    await teacherAndClass.selectOption({ label: await calculus.innerText() });
    await student.getByLabel("Reason", { exact: true }).fill(reason);
    await student.getByRole("button", { name: "Submit request" }).click();
    await expect(student.getByText("Leave request sent.")).toBeVisible();

    await portalLink(page, "Leave").click();
    const staffRequest = page.getByRole("article").filter({ hasText: reason });
    await expect(staffRequest.getByRole("heading", { name: "Avery Rao" })).toBeVisible();
    await staffRequest.getByLabel("Review note (optional)").fill(review);
    await staffRequest.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("Leave decision saved for Avery Rao.")).toBeVisible();

    await student.reload();
    const studentRequest = student.getByRole("article").filter({ hasText: reason });
    await expect(studentRequest.getByText("Approved", { exact: true })).toBeVisible();
    await expect(studentRequest).toContainText(review);

    await portalLink(page, "Syllabus").click();
    await page.getByRole("button", { name: "New syllabus entry" }).click();
    await page.getByLabel("Batch", { exact: true }).selectOption({ label: "BSc Computer Science (Demo) · Year 1 · Sem 1 · A" });
    await page.getByLabel("Subject", { exact: true }).selectOption({ label: "DEMO-MA101 · Calculus I" });
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Syllabus details").fill(syllabus);
    await page.getByRole("button", { name: "Save syllabus" }).click();
    await expect(page.getByText("Syllabus entry saved.")).toBeVisible();

    await portalLink(student, "Syllabus").click();
    const entry = student.getByRole("article").filter({ has: student.getByRole("heading", { name: title, exact: true }) });
    await expect(entry).toContainText(syllabus);
    await expect(entry).toContainText("DEMO-MA101 · Calculus I");
  } finally {
    await studentContext.close();
  }
});
