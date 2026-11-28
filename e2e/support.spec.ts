import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const accounts = {
  student: { username: "demo.student", password: "InstioraStudentTest!23" },
  admin: { username: "demo.admin", password: "InstioraAdminTest!23" },
  teacher: { username: "demo.teacher", password: "InstioraTeacherTest!23" },
};

async function signIn(page: Page, role: keyof typeof accounts) {
  await page.goto(role === "student" ? studentUrl : staffUrl);
  await page.getByLabel("Username or email").fill(accounts[role].username);
  await page.getByLabel("Password", { exact: true }).fill(accounts[role].password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

function shortcut(page: Page, name: string | RegExp) {
  return page.getByRole("navigation", { name: "Portal shortcuts" }).getByRole("link", { name, exact: typeof name === "string" });
}

function received(page: Page, subject: string, event: string) {
  return page.getByRole("region", { name: "Received items" }).getByRole("listitem").filter({
    has: page.getByRole("link", { name: subject, exact: true }), hasText: event,
  });
}

test("a student submits a grievance, an admin assigns it, and the teacher reply arrives in Inbox", async ({ browser, page: student }) => {
  const adminContext = await browser.newContext();
  const teacherContext = await browser.newContext();
  try {
    const admin = await adminContext.newPage();
    const teacher = await teacherContext.newPage();
    const subject = `E2E grievance ${Date.now()}`;
    const body = "Could someone check the study room reservation for my class?";
    const response = "Your class reservation has been updated. Check the calendar tomorrow.";

    await signIn(student, "student");
    await shortcut(student, "Help desk").click();
    await student.getByRole("link", { name: "New grievance" }).click();
    await student.getByLabel("Subject", { exact: true }).fill(subject);
    await student.getByLabel("Message", { exact: true }).fill(body);
    await student.getByRole("button", { name: "Submit grievance" }).click();
    await expect(student.getByRole("heading", { name: subject, exact: true })).toBeVisible();

    await signIn(admin, "admin");
    await shortcut(admin, "Help desk").click();
    await admin.getByRole("link", { name: subject, exact: true }).click();
    await expect(admin.getByText(body, { exact: true })).toBeVisible();
    await admin.getByLabel("Status", { exact: true }).selectOption({ label: "In progress" });
    await admin.getByLabel("Assigned teacher", { exact: true }).selectOption({ label: "Anika Mehta · teacher" });
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText("Assigned to Anika Mehta", { exact: true })).toBeVisible();

    await signIn(teacher, "teacher");
    await shortcut(teacher, /^Inbox, \d+ unread$/).click();
    const assignment = received(teacher, subject, "Grievance assignment");
    await expect(assignment.getByText("Unread", { exact: true })).toBeVisible();
    await assignment.getByRole("link", { name: subject, exact: true }).click();
    await expect(teacher.getByRole("heading", { name: subject, exact: true })).toBeVisible();
    await teacher.getByLabel("Reply", { exact: true }).fill(response);
    await teacher.getByRole("button", { name: "Send reply" }).click();
    await expect(teacher.getByText(response, { exact: true })).toBeVisible();

    await student.reload();
    const inbox = shortcut(student, /^Inbox, \d+ unread$/);
    await inbox.click();
    const unreadLabel = await inbox.getAttribute("aria-label");
    const unreadCount = Number(unreadLabel?.match(/\d+/)?.[0]);
    expect(unreadCount).toBeGreaterThanOrEqual(2);
    const reply = received(student, subject, "New reply");
    await expect(reply.getByText("Unread", { exact: true })).toBeVisible();
    await reply.getByRole("link", { name: subject, exact: true }).click();
    await expect(student.getByText(response, { exact: true })).toBeVisible();
    const remainingInbox = shortcut(student, `Inbox, ${unreadCount - 1} unread`);
    await expect(remainingInbox).toBeVisible();
    await remainingInbox.click();
    await expect(received(student, subject, "New reply").getByText("Unread", { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all([adminContext.close(), teacherContext.close()]);
  }
});

test("a teacher can send a private message to a student and receive their reply", async ({ browser, page: teacher }) => {
  const studentContext = await browser.newContext();
  const adminContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    const admin = await adminContext.newPage();
    const subject = `E2E direct message ${Date.now()}`;
    const message = "Please bring your project outline to our next lab.";
    const response = "I have the outline ready. Thanks for checking in.";

    await signIn(teacher, "teacher");
    await shortcut(teacher, /^Inbox/).click();
    await teacher.getByRole("link", { name: "New message" }).click();
    await teacher.getByLabel("Search recipient by name").fill("Avery Rao");
    await teacher.getByLabel("Recipient", { exact: true }).selectOption({ label: "Avery Rao · student" });
    await teacher.getByLabel("Subject", { exact: true }).fill(subject);
    await teacher.getByLabel("Message", { exact: true }).fill(message);
    await teacher.getByRole("button", { name: "Send message" }).click();
    await expect(teacher.getByRole("heading", { name: subject, exact: true })).toBeVisible();
    const search = new URL(teacher.url()).search;

    await signIn(student, "student");
    await shortcut(student, /^Inbox, \d+ unread$/).click();
    await received(student, subject, "New message").getByRole("link", { name: subject, exact: true }).click();
    await expect(student.getByText(message, { exact: true })).toBeVisible();
    await student.getByLabel("Reply", { exact: true }).fill(response);
    await student.getByRole("button", { name: "Send reply" }).click();
    await expect(student.getByText(response, { exact: true })).toBeVisible();

    await teacher.reload();
    await expect(teacher.getByText(response, { exact: true })).toBeVisible();
    await signIn(admin, "admin");
    await admin.goto(new URL(`inbox${search}`, staffUrl).href);
    await expect(admin.getByRole("alert").getByText("Conversation was not found.")).toBeVisible();
    await expect(admin.getByText(message, { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all([studentContext.close(), adminContext.close()]);
  }
});
