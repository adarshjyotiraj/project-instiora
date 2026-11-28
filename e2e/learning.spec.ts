import { expect, test, type Locator, type Page } from "@playwright/test";

const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";

async function signIn(page: Page, teacher: boolean) {
  await page.goto(teacher ? staffUrl : studentUrl);
  await page.getByLabel("Username or email").fill(teacher ? "demo.teacher" : "demo.student");
  await page.getByLabel("Password", { exact: true }).fill(teacher ? "InstioraTeacherTest!23" : "InstioraStudentTest!23");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

function learningLink(page: Page) {
  return page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Learning", exact: true });
}

async function selectCalculus(classes: Locator) {
  const option = classes.getByRole("option", { name: /DEMO-MA101.*Calculus I/ });
  await expect(option).toHaveCount(1);
  const value = await option.getAttribute("value");
  expect(value).toBeTruthy();
  await classes.selectOption(value!);
}

test("teacher posts an assignment and grades the student's submission", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await signIn(student, false);
    await student.getByRole("link", { name: "Day attendance", exact: true }).click();
    const date = student.getByLabel("Choose date");
    await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    const today = await date.inputValue();

    await signIn(page, true);
    await learningLink(page).click();
    await page.getByRole("button", { name: "New assignment" }).click();
    const classes = page.getByRole("combobox", { name: "Class", exact: true });
    await selectCalculus(classes);
    const title = `Assignment ${Date.now()}`;
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Instructions", { exact: true }).fill("Write down the definition and show one example.");
    await page.getByLabel("Due date").fill(today);
    await page.getByLabel("Maximum score").fill("25");
    await page.getByRole("button", { name: "Save assignment" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    await learningLink(student).click();
    await student.getByLabel("Search assignments").fill(title);
    await student.getByLabel("Due month").fill(today.slice(0, 7));
    await student.getByRole("link", { name: title, exact: true }).click();
    await student.getByLabel("Your work").fill("A limit describes the value a function approaches.");
    await student.getByRole("button", { name: "Save submission" }).click();
    await expect(student.getByText("Submission saved.")).toBeVisible();

    await page.getByRole("link", { name: "Pending submissions", exact: true }).click();
    await page.getByRole("link", { name: `${title} · Avery Rao`, exact: true }).click();
    await page.getByLabel("Score", { exact: true }).fill("23");
    await page.getByLabel("Feedback", { exact: true }).fill("A clear definition. Include the example next time.");
    await page.getByRole("button", { name: "Save grade" }).click();
    await expect(page.getByText("Grade saved.")).toBeVisible();

    await student.reload();
    await expect(student.getByText("23 / 25")).toBeVisible();
    await expect(student.getByText("A clear definition. Include the example next time.")).toBeVisible();
  } finally {
    await studentContext.close();
  }
});

test("teacher uploads study material and the student downloads it from private storage", async ({ browser, page }) => {
  test.skip(!process.env.S3_BUCKET, "An S3-compatible browser endpoint is required.");
  const contents = "Calculus notes for the enrolled class.";
  await signIn(page, true);
  await learningLink(page).click();
  await page.getByRole("link", { name: "Study material", exact: true }).click();
  await page.getByRole("button", { name: "New study material" }).click();
  const classes = page.getByRole("combobox", { name: "Class", exact: true });
  await selectCalculus(classes);
  const title = `Lecture notes ${Date.now()}`;
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Attachments (up to 25 MB each)").setInputFiles({
    name: "calculus-notes.txt", mimeType: "text/plain", buffer: Buffer.from(contents),
  });
  await page.getByRole("button", { name: "Save study material" }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();

  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await signIn(student, false);
    await learningLink(student).click();
    await student.getByRole("link", { name: "Study material", exact: true }).click();
    await student.getByLabel("Search study material").fill(title);
    const download = student.waitForEvent("download");
    await student.getByRole("button", { name: "Download calculus-notes.txt" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("calculus-notes.txt");
    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString("utf8")).toBe(contents);
  } finally {
    await studentContext.close();
  }
});
