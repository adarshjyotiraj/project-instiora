import { expect, test, type Page } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQzfn6HwAExgKGDHhfagAAAABJRU5ErkJggg==", "base64");

async function signIn(page: Page, role: "admin" | "student") {
  const admin = role === "admin";
  await page.goto(admin ? staffUrl : studentUrl);
  await page.getByLabel("Username or email").fill(admin ? "demo.admin" : "demo.student");
  await page.getByLabel("Password", { exact: true }).fill(admin ? "InstioraAdminTest!23" : "InstioraStudentTest!23");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function openGallery(page: Page) {
  await page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "Gallery", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Gallery", exact: true })).toBeVisible();
}

async function waitForAlbums(page: Page) {
  await expect(page.getByRole("list", { name: "Gallery albums" }).or(page.getByText("There are no albums to show."))).toBeVisible();
}

async function newAlbum(page: Page, title: string) {
  await page.getByRole("button", { name: "New album", exact: true }).click();
  await page.getByLabel("Album title", { exact: true }).fill(title);
  await page.getByLabel("Description", { exact: true }).fill("Photos from the college open day.");
  await page.getByRole("button", { name: "Save album", exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("There are no photos in this album.")).toBeVisible();
}

async function publish(page: Page, published: boolean) {
  await page.getByRole("button", { name: "Edit album", exact: true }).click();
  await page.getByLabel("Published", { exact: true }).setChecked(published);
  await page.getByRole("button", { name: "Save album", exact: true }).click();
  await expect(page.getByText(published ? "Published" : "Draft", { exact: true })).toBeVisible();
}

test("a student sees a gallery album only while it is published", async ({ browser, page: student }) => {
  const context = await browser.newContext();
  try {
    const admin = await context.newPage();
    const title = `Open day ${Date.now()}`;
    await Promise.all([signIn(admin, "admin"), signIn(student, "student")]);
    await Promise.all([openGallery(admin), openGallery(student)]);
    await newAlbum(admin, title);
    await student.reload();
    await waitForAlbums(student);
    const album = student.getByRole("button", { name: `View album ${title}`, exact: true });
    await expect(album).toHaveCount(0);
    await expect(student.getByRole("button", { name: "New album", exact: true })).toHaveCount(0);

    await publish(admin, true);
    await student.reload();
    await album.click();
    await expect(student.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(student.getByText("There are no photos in this album.")).toBeVisible();

    await publish(admin, false);
    await student.reload();
    await waitForAlbums(student);
    await expect(album).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("an admin uploads and removes a private gallery photo", async ({ browser, page: student }) => {
  test.skip(!process.env.S3_BUCKET, "An S3-compatible browser endpoint is required.");
  const context = await browser.newContext();
  try {
    const admin = await context.newPage();
    const title = `Photo collection ${Date.now()}`;
    const alt = "Open day preview";
    await Promise.all([signIn(admin, "admin"), signIn(student, "student")]);
    await Promise.all([openGallery(admin), openGallery(student)]);
    await newAlbum(admin, title);
    await admin.getByLabel("Photo file", { exact: true }).setInputFiles({ name: "open-day.png", mimeType: "image/png", buffer: png });
    await admin.getByLabel("Photo description (alt text)", { exact: true }).fill(alt);
    await admin.getByRole("button", { name: "Upload photo", exact: true }).click();
    await expect(admin.getByText("Photo uploaded.", { exact: true })).toBeVisible();
    await publish(admin, true);
    await student.reload();
    const album = student.getByRole("button", { name: `View album ${title}`, exact: true });
    await album.click();
    const image = student.getByRole("img", { name: alt, exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
    const source = new URL((await image.getAttribute("src"))!);
    expect(source.searchParams.get("X-Amz-Expires")).toBe("60");

    await admin.getByRole("button", { name: `Remove photo ${alt}`, exact: true }).click();
    await admin.getByRole("button", { name: "Confirm removal", exact: true }).click();
    await expect(admin.getByText("Photo removed.", { exact: true })).toBeVisible();
    await student.reload();
    await album.click();
    await expect(student.getByText("There are no photos in this album.")).toBeVisible();
    await publish(admin, false);
  } finally {
    await context.close();
  }
});
