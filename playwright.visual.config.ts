import { defineConfig, devices } from "@playwright/test";

/**
 * Visual regression: screenshots of key playground pages compared with committed baselines.
 *
 *   pnpm test:visual            compare
 *   pnpm test:visual:update     rewrite the baselines (review the PNG diff before committing)
 *
 * Not part of `pnpm verify`: it needs a browser and a dev server, and pixels differ between operating systems
 * (font rasterising), so a baseline is per platform. Playwright puts the platform in the file name
 * (`…-win32.png`, `…-linux.png`); a platform with no baselines yet fails with "missing snapshot" and writes the
 * actual image, which `test:visual:update` turns into its baseline. See tests/visual/README.md.
 *
 * Determinism, in one place: web fonts are blocked (every run uses the same system fallback), animations and
 * transitions are frozen by Playwright, motion is reduced, the clock, time zone and locale are fixed, the
 * playground's memory store is seeded, and the Next dev indicator is hidden.
 */

const PORT = 3317;
process.env.VISUAL_PORT = String(PORT);
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM_PATH;

const base = {
  ...devices["Desktop Chrome"],
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce" as const,
  // One device pixel per CSS pixel keeps the baselines small; the RWD suite covers high-density layout.
  deviceScaleFactor: 1,
};
const desktop = { ...base, viewport: { width: 1280, height: 900 } };
const mobile = { ...base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

export default defineConfig({
  testDir: "./tests/visual",
  globalSetup: "./tests/visual/warm.ts",
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}-{projectName}-{platform}{ext}",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? "line" : [["list"]],
  timeout: 90_000,
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      // Anti-aliasing noise only; a moved or recoloured element is far above this.
      maxDiffPixelRatio: 0.002,
      stylePath: "./tests/visual/screenshot.css",
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    ...(CHROMIUM ? { launchOptions: { executablePath: CHROMIUM } } : {}),
  },
  projects: [
    { name: "desktop-light", use: { ...desktop, colorScheme: "light" } },
    { name: "desktop-dark", use: { ...desktop, colorScheme: "dark" } },
    { name: "mobile-light", use: { ...mobile, colorScheme: "light" } },
    { name: "mobile-dark", use: { ...mobile, colorScheme: "dark" } },
  ],
  webServer: {
    command: `pnpm --filter @superchat/playground dev --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
