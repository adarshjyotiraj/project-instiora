/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";

const staffUrl = new URL("/staff/", process.env.E2E_STAFF_URL ?? "http://localhost:5174").href;
const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";

async function signIn(page: Page, role: "student" | "teacher") {
  const teacher = role === "teacher";
  await page.goto(teacher ? staffUrl : studentUrl);
  await page.getByLabel("Username or email").fill("demo." + role);
  await page.getByLabel("Password", { exact: true }).fill(teacher ? "InstioraTeacherTest!23" : "InstioraStudentTest!23");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("a student scans a rotating attendance code from the camera", async ({ browser, page: teacher }) => {
  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await Promise.all([signIn(teacher, "teacher"), signIn(student, "student")]);
    await Promise.all([teacher, student].map((page) =>
      page.getByRole("navigation", { name: "Portal navigation" }).getByRole("link", { name: "QR attendance" }).click(),
    ));
    await expect(student.getByRole("heading", { name: "Attendance scanner" })).toBeVisible();
    const classes = teacher.getByLabel("Class", { exact: true });
    const option = classes.locator("option").filter({ hasText: /10:00 · DEMO-MA101 · Calculus I/ });
    await expect(option).toHaveCount(1);
    const slotId = (await option.getAttribute("value"))!;
    await classes.selectOption(slotId);

    await teacher.getByRole("button", { name: "Start QR session", exact: true }).click();
    const qr = teacher.getByRole("img", { name: "Attendance QR code" });
    await expect(qr).toBeVisible();
    const png = await qr.screenshot();
    await student.bringToFront();
    await student.evaluate(({ imageBytes }) => {
      const streams: MediaStream[] = [];
      let requests = 0;
      let staleRequestFinished = false;
      Object.defineProperty(window, "attendanceTestStreams", { value: streams });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const request = ++requests;
          if (request === 1) {
            // Let a replacement camera attach first when development StrictMode restarts the effect.
            const deadline = performance.now() + 750;
            while (performance.now() < deadline && !document.querySelector("video")?.srcObject) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          }
          const image = await createImageBitmap(new Blob([new Uint8Array(imageBytes)], { type: "image/png" }));
          const camera = document.createElement("canvas");
          camera.width = image.width;
          camera.height = image.height;
          const context = camera.getContext("2d")!;
          const stream = camera.captureStream(0);
          streams.push(stream);
          if (request === 1) staleRequestFinished = true;
          const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
          function frame() {
            if (track.readyState !== "live") {
              image.close();
              return;
            }
            if (staleRequestFinished) context.drawImage(image, 0, 0);
            track.requestFrame();
            requestAnimationFrame(frame);
          }
          frame();
          return stream;
        },
      });
    }, { imageBytes: [...png] });

    await student.getByRole("button", { name: "Open camera", exact: true }).click();
    await expect(student.getByText(/Marked present for Calculus I on/)).toBeVisible();
    const released = await student.evaluate(() => {
      const testWindow = window as typeof window & { attendanceTestStreams: MediaStream[] };
      return testWindow.attendanceTestStreams.every((stream) => !stream.active);
    });
    expect(released).toBe(true);
    await teacher.getByRole("button", { name: "End QR session", exact: true }).click();
    await expect(teacher.getByText("No QR session is open for this class.")).toBeVisible();
    await expect(qr).toHaveCount(0);
  } finally {
    await studentContext.close();
  }
});
