import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.browser.spec.mjs",
  workers: 1,
  outputDir: ".amp-dev/playwright-results",
  reporter: [["list"], ["html", { outputFolder: ".amp-dev/playwright-report", open: "never" }]],
  use: { trace: "retain-on-failure" },
});
