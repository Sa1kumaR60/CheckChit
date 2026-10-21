import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 30000,
  use: { baseURL: "http://127.0.0.1:5176", ...devices["Desktop Chrome"], channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: { command: "npm run dev -- --host 127.0.0.1 --port 5176 --strictPort", url: "http://127.0.0.1:5176", reuseExistingServer: !process.env.CI },
});

