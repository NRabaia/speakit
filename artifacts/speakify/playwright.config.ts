import { defineConfig, devices } from "@playwright/test";

// Playwright config for SpeakIt e2e tests. Targets the proxied dev server
// at http://localhost:80/ (path-based artifact routing). Run via:
//   pnpm --filter @workspace/speakify exec playwright test
// (Browsers are not auto-installed; CI/devs must run `playwright install
// chromium` once before invoking the suite.)
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.SPEAKIFY_BASE_URL ?? "http://localhost:80",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
