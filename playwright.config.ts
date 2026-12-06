import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    trace: "on-first-retry"
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, grepInvert: /@perf|@observation/ },
    // Timing tests run alone (`npm run test:e2e:perf`): other workers' load would move their numbers.
    ...(process.env.VELLYM_E2E_PERF ? [{ name: "perf", use: { ...devices["Desktop Chrome"] }, grep: /@perf/ }] : []),
    ...(process.env.VELLYM_E2E_OBSERVATION ? [{ name: "observation", use: { ...devices["Desktop Chrome"] }, grep: /@observation/ }] : [])
  ]
});
