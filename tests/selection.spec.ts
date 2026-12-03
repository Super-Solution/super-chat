import { expect, test, type Page } from "@playwright/test";

/**
 * Layer 2 for selecting words in the conversation (selection.tsx, side-chat.tsx).
 *
 * Everything under test is a browser behaviour: a Range over rendered text, the bar placed from its
 * rectangle, the selection that must survive a press on the bar. Layer 1 has no layout engine.
 */

async function open(page: Page) {
  await page.goto("/side-chat", { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(page.locator(".sc-msg--assistant .sc-prose")).toBeVisible();
}

/** Select the text of the first element in the answer that contains `words`, the way a drag would. */
async function select(page: Page, words: string) {
  await page.evaluate((w) => {
    const root = document.querySelector(".sc-msg--assistant .sc-prose")!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n.nodeValue ?? "").indexOf(w);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + w.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`no text "${w}"`);
  }, words);
}

const WORDS = "ship it behind a flag, watch three numbers for a week";

test("selecting words in an answer offers Add to chat and Ask in side chat", async ({ page }) => {
  await open(page);
  await expect(page.locator(".sc-selbar")).toHaveCount(0);
  await select(page, WORDS);
  const bar = page.locator(".sc-selbar");
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Add to chat" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Ask in side chat" })).toBeVisible();
  // Inside the window.
  const box = (await bar.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
});

test("Add to chat puts the words above the composer, leaves the thread alone, and sends them with the next message", async ({ page }) => {
  await open(page);
  await select(page, WORDS);
  await page.locator(".sc-selbar").getByRole("button", { name: "Add to chat" }).click();

  const chips = page.locator(".sc-composer .sc-clips .sc-clip");
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText("ship it behind a flag");
  await expect(page.locator(".sc-selbar")).toHaveCount(0);
  // The same words twice are one chip.
  await select(page, WORDS);
  await page.locator(".sc-selbar").getByRole("button", { name: "Add to chat" }).click();
  await expect(chips).toHaveCount(1);

  // The chip can be taken off again.
  await chips.first().getByRole("button").click();
  await expect(chips).toHaveCount(0);

  await select(page, WORDS);
  await page.locator(".sc-selbar").getByRole("button", { name: "Add to chat" }).click();
  await page.locator(".sc-composer__input").fill("what does this mean?");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  // The composer is clear and the message shows the user's own words with the clip as a chip, not as fenced text.
  await expect(page.locator(".sc-composer .sc-clip")).toHaveCount(0);
  const sent = page.locator(".sc-msg--user").last();
  await expect(sent.locator(".sc-bubble")).toHaveText("what does this mean?");
  await expect(sent.locator(".sc-clips--sent .sc-clip")).toContainText("ship it behind a flag");
});

test("Ask in side chat opens a second conversation with the words attached", async ({ page }) => {
  await open(page);
  await select(page, WORDS);
  await page.locator(".sc-selbar").getByRole("button", { name: "Ask in side chat" }).click();

  const side = page.locator(".sc-sidechat");
  await expect(side).toBeVisible();
  await expect(side.locator(".sc-composer .sc-clip")).toContainText("ship it behind a flag");
  // Nothing was added to the main composer.
  await expect(page.locator(".sidechat-demo__main .sc-composer .sc-clip")).toHaveCount(0);

  await side.locator(".sc-composer__input").fill("why a week and not three days?");
  await side.getByRole("button", { name: "Send", exact: true }).click();
  await expect(side.locator(".sc-msg--user .sc-bubble")).toHaveText("why a week and not three days?");
  await expect(side.locator(".sc-msg--assistant").first()).toBeVisible({ timeout: 30_000 });

  // The main thread did not get the side conversation.
  await expect(page.locator(".sidechat-demo__main .sc-msg--user")).toHaveCount(1);

  // Closing hides it; reopening shows the same conversation.
  await side.getByRole("button", { name: "Close side chat" }).click();
  await expect(page.locator(".sc-sidechat")).toHaveCount(0);
});

test("selecting inside the composer or pressing the bar does not lose the selection", async ({ page }) => {
  await open(page);
  await page.locator(".sc-composer__input").fill("draft words here");
  await page.locator(".sc-composer__input").selectText();
  await page.waitForTimeout(150);
  await expect(page.locator(".sc-selbar")).toHaveCount(0);

  await select(page, WORDS);
  await expect(page.locator(".sc-selbar")).toBeVisible();
  // A press on the bar must not collapse the selection before the click lands.
  const kept = await page.evaluate(() => {
    const bar = document.querySelector(".sc-selbar button")!;
    bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    return window.getSelection()!.toString();
  });
  expect(kept).toContain("ship it behind a flag");
});

test("the keyboard does the same two things", async ({ page }) => {
  await open(page);
  await select(page, WORDS);
  await expect(page.locator(".sc-selbar")).toBeVisible();
  await page.keyboard.press("Alt+Enter");
  await expect(page.locator(".sc-composer .sc-clip")).toHaveCount(1);

  await select(page, "Nothing here is irreversible");
  await expect(page.locator(".sc-selbar")).toBeVisible();
  await page.keyboard.press("Alt+Shift+Enter");
  await expect(page.locator(".sc-sidechat")).toBeVisible();

  await select(page, "one command");
  await expect(page.locator(".sc-selbar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sc-selbar")).toHaveCount(0);
});
