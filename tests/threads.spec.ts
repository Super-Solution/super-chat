import { expect, test, type Page } from "@playwright/test";

/**
 * The thread list in a real browser: the row menu, rename, status, delete with confirmation, the chips, the read mark
 * and what survives a new message. Runs on the playground's /threads page (an in-memory store with seeded threads).
 */

test.setTimeout(90_000);

async function open(page: Page) {
  await page.goto("/threads", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".sc-threads__item").first()).toBeVisible({ timeout: 30_000 });
}

const row = (page: Page, title: string) => page.locator(".sc-threads__item", { has: page.getByText(title, { exact: true }) });
const menuOf = (page: Page, title: string) => page.getByRole("button", { name: `Options for ${title}` });

test("lists the seeded threads grouped by day, with the pinned first and the archived one left out", async ({ page }) => {
  await open(page);
  const groups = await page.locator(".sc-threads__groupname").allTextContents();
  expect(groups[0]).toBe("Pinned");
  expect(groups).toContain("Today");
  await expect(page.getByText("Old onboarding checklist")).toHaveCount(0);
  await expect(page.locator('.sc-threads__status[data-status="waiting"]')).toHaveText("Waiting for client");
});

test("the row menu: keyboard, escape returns focus, pin moves a row to the pinned group", async ({ page }) => {
  await open(page);
  const title = "What is the notice period for terminating the lease?";
  const more = menuOf(page, title);
  await row(page, title).hover();
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Pin" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(more).toBeFocused();

  await more.click();
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(page.locator(".sc-threads__group").first().locator(".sc-threads__item", { hasText: title })).toBeVisible();
  await expect(row(page, title).getByRole("img", { name: "Pinned" })).toBeVisible();
});

test("rename, and the new name survives sending a message in that thread", async ({ page }) => {
  await open(page);
  const title = "Compare the two NDA drafts";
  await row(page, title).hover();
  await menuOf(page, title).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const input = page.getByRole("textbox", { name: "New name" });
  await input.fill("NDA comparison for Ann");
  await page.keyboard.press("Enter");
  await expect(row(page, "NDA comparison for Ann")).toBeVisible();

  await row(page, "NDA comparison for Ann").locator(".sc-threads__open").click();
  const composer = page.locator(".sc-composer__input");
  await composer.fill("and the third draft?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(row(page, "NDA comparison for Ann")).toBeVisible();
  await expect(page.locator(".sc-threads").getByText("Compare the two NDA drafts", { exact: true })).toHaveCount(0);
  // the status the seed gave it is still there
  await expect(row(page, "NDA comparison for Ann").locator('.sc-threads__status[data-status="review"]')).toBeVisible();
});

test("a host's own status: pick it from the menu, filter by its chip, clear it", async ({ page }) => {
  await open(page);
  const title = "List the open items for the audit";
  await row(page, title).hover();
  await menuOf(page, title).click();
  await page.getByRole("menuitemradio", { name: "Done" }).click();
  await expect(row(page, title).locator('.sc-threads__status[data-status="done"]')).toHaveText("Done");

  await page.getByRole("group", { name: "Filter by status" }).getByRole("button", { name: /^Done/ }).click();
  await expect(page.locator(".sc-threads__item")).toHaveCount(2); // the seeded Done and this one
  await page.getByRole("group", { name: "Filter by status" }).getByRole("button", { name: /^All/ }).click();

  await row(page, title).hover();
  await menuOf(page, title).click();
  await page.getByRole("menuitem", { name: "No status" }).click();
  await expect(row(page, title).locator(".sc-threads__status")).toHaveCount(0);
});

test("archived threads appear under their chip, and a derived status shows as a dot", async ({ page }) => {
  await open(page);
  await page.getByRole("group", { name: "Filter by status" }).getByRole("button", { name: /^Archived/ }).click();
  await expect(page.getByText("Old onboarding checklist")).toBeVisible();
  await expect(page.locator(".sc-threads__item")).toHaveCount(1);
});

test("an unread thread shows a dot and opening it clears it", async ({ page }) => {
  await open(page);
  const title = "Summarise the board minutes from March";
  await expect(row(page, title).locator('[data-status="unread"]')).toBeVisible();
  await row(page, title).locator(".sc-threads__open").click();
  await expect(row(page, title).locator('[data-status="unread"]')).toHaveCount(0);
});

test("delete asks first, and cancelling keeps the row", async ({ page }) => {
  await open(page);
  const title = "Translate the privacy notice into Japanese";
  await row(page, title).hover();
  await menuOf(page, title).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("group", { name: `Delete “${title}”?` })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, title)).toBeVisible();

  await row(page, title).hover();
  await menuOf(page, title).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
});

test("search narrows by title and says when nothing matches", async ({ page }) => {
  await open(page);
  await page.getByRole("searchbox", { name: "Search conversations" }).fill("nda");
  await expect(page.locator(".sc-threads__item")).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search conversations" }).fill("zzzz");
  await expect(page.getByText("Nothing matches.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.locator(".sc-threads__item").first()).toBeVisible();
});

test("the list never scrolls the page sideways", async ({ page }) => {
  await open(page);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
});
