import { expect, test, type Page } from "@playwright/test";

/**
 * Screenshot baselines for the pages a styling change is most likely to break: the card renderers, a run with
 * its thread and composer, and the memory panel. Each project in playwright.visual.config.ts (desktop and
 * mobile, light and dark) has its own baselines in __screenshots__/.
 *
 * Everything on screen must be the same on every run: no web fonts, a fixed clock, seeded storage, scripted
 * replies (the playground's demo transport), and nothing captured until the page has settled.
 */

/** A fixed moment, so "updated 3 min ago" and dates read the same on every run. */
const NOW = new Date("2026-06-01T09:30:00Z");

/** What the playground's memory panel lists: its local store's own format (key → entry). */
const MEMORY = {
  "preferred-language": { key: "preferred-language", value: "Traditional Chinese, short answers", updatedAt: NOW.getTime() - 5 * 60_000, source: "user" },
  "team-size": { key: "team-size", value: "Twelve people across two time zones", updatedAt: NOW.getTime() - 2 * 3_600_000, source: "model" },
  "billing-plan": { key: "billing-plan", value: "Annual, invoiced in TWD", updatedAt: NOW.getTime() - 3 * 86_400_000, source: "model" },
};

test.beforeEach(async ({ page }) => {
  // Web fonts are fetched from Google at run time: their timing and version are not ours to pin.
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((memory) => {
    // Only on the first load of a test: a reload must see what the page itself wrote.
    if (sessionStorage.getItem("visual:seeded")) return;
    localStorage.clear();
    localStorage.setItem("superchat:playground:memory", JSON.stringify(memory));
    sessionStorage.setItem("visual:seeded", "1");
  }, MEMORY);
});

async function open(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => {});
  await settle(page);
}

/** Fonts resolved, images decoded, two frames painted. */
async function settle(page: Page) {
  await page.evaluate(async () => {
    // Bounded: a lazy image below the fold never loads, and must not hold the capture forever.
    const within = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(r, 3_000))]);
    await within(document.fonts.ready);
    await within(Promise.all([...document.images].filter((img) => img.loading !== "lazy").map((img) => img.decode().catch(() => null))));
    await within(new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  });
}

/** The server's HTML is clickable before React hydrates: retry until the click has an effect. */
async function clickUntil(page: Page, click: () => Promise<void>, effect: () => Promise<void>) {
  await expect(async () => {
    await click();
    await effect();
  }).toPass({ timeout: 45_000 });
}

test.describe("cards", () => {
  // One section per family: data, chart, prose, status, and an interactive card waiting on the person.
  for (const kind of ["table", "stats", "chart", "callout", "checklist", "confirm"]) {
    test(kind, async ({ page }) => {
      await open(page, "/cards");
      // The page is CardCatalog: one entry per kind, `#card-<kind>` (its default idPrefix).
      const section = page.locator(`#card-${kind}`);
      await section.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(section).toHaveScreenshot(`cards-${kind}.png`);
    });
  }
});

test.describe("run", () => {
  test("empty run page", async ({ page }) => {
    await open(page, "/run");
    await expect(page.locator(".sc-composer__input")).toBeVisible();
    await expect(page).toHaveScreenshot("run-empty.png");
  });

  test("a finished turn with a card", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, "/run");
    const input = page.locator(".sc-composer__input");
    const send = page.getByRole("button", { name: "Send", exact: true });
    const log = page.getByRole("log", { name: "Conversation" });
    await clickUntil(
      page,
      async () => {
        await input.fill("Build a table of the vendor shortlist.");
        await send.click({ timeout: 2_000 });
      },
      () => expect(log.locator(".sc-msg--user")).toHaveCount(1, { timeout: 2_000 }),
    );
    // Committed: the answer is in the log, nothing is streaming, and Send is back.
    await expect(log.locator(".sc-msg--assistant .sc-table").first()).toBeVisible({ timeout: 30_000 });
    await expect(log.locator(".sc-msg--assistant[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
    await expect(send).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await expect(log).toHaveScreenshot("run-turn.png", {
      // Timing and token counts are measured, not scripted.
      mask: [log.locator(".sc-msgmeta__facts")],
    });
  });
});

test.describe("memory panel", () => {
  test("seeded facts", async ({ page }) => {
    await open(page, "/run");
    const button = page.locator(".dev__memorybtn");
    const dialog = page.getByRole("dialog");
    await clickUntil(page, () => button.click({ timeout: 2_000 }), () => expect(dialog).toBeVisible({ timeout: 2_000 }));
    await expect(dialog.getByText("Twelve people across two time zones")).toBeVisible();
    await settle(page);
    await expect(dialog).toHaveScreenshot("memory-panel.png");
  });
});
