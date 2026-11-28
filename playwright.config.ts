import { defineConfig, devices } from "@playwright/test";

const studentUrl = process.env.E2E_STUDENT_URL ?? "http://localhost:5173";
const staffUrl = process.env.E2E_STAFF_URL ?? "http://localhost:5174";
const apiUrl = process.env.E2E_API_URL ?? "http://localhost:4000";

function viteCommand(workspace: string, url: string) {
  const origin = new URL(url);
  const port = origin.port || (origin.protocol === "https:" ? "443" : "80");
  return `pnpm --filter ${workspace} dev --port ${port}`;
}

const servers = [
  {
    command: "pnpm --filter @instiora/api e2e:start",
    url: new URL("/readyz", apiUrl).href,
    timeout: 180_000,
  },
  {
    command: viteCommand("@instiora/student-web", studentUrl),
    url: new URL("/", studentUrl).href,
    env: { VITE_API_PROXY_TARGET: apiUrl },
    timeout: 60_000,
  },
  {
    command: viteCommand("@instiora/staff-web", staffUrl),
    url: new URL("/staff/", staffUrl).href,
    env: { VITE_API_PROXY_TARGET: apiUrl },
    timeout: 60_000,
  },
];

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: studentUrl,
    trace: "retain-on-failure",
  },
  webServer: process.env.E2E_EXTERNAL_SERVERS === "1" ? undefined : servers,
});
