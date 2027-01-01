import { expect, test, type Page } from "@playwright/test";

/**
 * The three product experiences, driven end to end with no key: each one's
 * starter runs a real AgentClient over the scripted transport, what appears
 * on the page is what the run produced, and the Inspect drawer reads it back
 * from the run's events and metering records.
 */

test.setTimeout(120_000);

/** The server's HTML is clickable before React hydrates; retry the press until the run starts. */
async function press(page: Page, name: string | RegExp, started: () => Promise<void>) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(async () => {
    await page.getByRole("button", { name }).first().click({ timeout: 2_000 });
    await started();
  }).toPass({ timeout: 45_000 });
}

async function inspect(page: Page) {
  const drawer = page.getByTestId("inspect-run");
  if ((await drawer.getAttribute("open")) === null) await drawer.locator(":scope > summary").click();
  return drawer.getByLabel("SuperChat run inspector");
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("Counsel: the review fills the findings from the agent's tools, and a quoted clause gets an answer", async ({ page }) => {
  await page.goto("/experiences/legal", { waitUntil: "domcontentloaded" });
  await press(page, "Run review", () => expect(page.getByRole("button", { name: "Reviewing…" })).toBeVisible({ timeout: 1_500 }));
  const findings = page.getByLabel("Contract findings");
  await expect(findings.getByText("Asymmetric liability cap")).toBeVisible({ timeout: 30_000 });
  await expect(findings.getByText("Narrow non-renewal window")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run again" })).toBeVisible({ timeout: 30_000 });

  const panel = await inspect(page);
  await expect(panel).toContainText("contract-review");
  await expect(panel).toContainText("readContract · flagClauses · visualize");
  await expect(panel).toContainText("citations");
  await expect(panel).toContainText("provider calls");
  await page.getByTestId("inspect-run").locator(":scope > summary").click();

  await page.getByRole("button", { name: "Quote this clause in a question" }).click();
  await expect(page.locator(".sc-quote")).toHaveCount(1);
  const input = page.getByRole("textbox", { name: "Ask about a clause or a quote" });
  await input.fill("Can we live with this?");
  await input.press("Enter");
  await expect(page.getByLabel("Counsel's answer")).toContainText("§ 10.1", { timeout: 30_000 });
  await expect(page.locator(".sc-quote")).toHaveCount(0);
  await noSidewaysScroll(page);
});

test("Milo: a check-in recalls memory and draws the registered moment card", async ({ page }) => {
  await page.goto("/experiences/companion", { waitUntil: "domcontentloaded" });
  await press(page, /Keep it quiet/, () => expect(page.getByText("Everything feels loud today.")).toBeVisible({ timeout: 1_500 }));
  await expect(page.getByLabel(/^One quiet breath/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Take as long as you like.")).toBeVisible({ timeout: 30_000 });

  const panel = await inspect(page);
  await expect(panel).toContainText("supportive-companion");
  await expect(panel).toContainText("recallMemory · remember · visualize");
  await expect(panel).toContainText("milo-moment");
  await noSidewaysScroll(page);
});

test("SupWallet: the run waits on the card, and a confirm settles the same card", async ({ page }) => {
  await page.goto("/experiences/defi", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await press(page, /Scallop · lend/, () => expect(page.getByLabel("SupWallet card demos")).toHaveCount(0, { timeout: 1_500 }));

  const run = page.getByRole("button", { name: "Run with agent" });
  await expect(run).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Waiting for your approval")).toBeVisible();
  const waiting = await inspect(page);
  await expect(waiting).toContainText("waiting for you");
  await expect(waiting).not.toContainText("executeAgentAction");
  await page.getByTestId("inspect-run").locator(":scope > summary").click();

  await run.click();
  await expect(page.getByText("Transaction confirmed")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-phase]").filter({ has: page.getByText("Transaction confirmed") })).toHaveCount(1);
  const panel = await inspect(page);
  await expect(panel).toContainText("getPositions · simulateAgentAction · visualize · executeAgentAction");
  await expect(panel).toContainText("supwallet-action");

  // Reloaded, the conversation comes back with the receipt. The card settles before the turn does, and the turn is
  // saved when it ends: wait for that.
  await expect(page.getByLabel("SupWallet agent chat").getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Transaction confirmed")).toBeVisible({ timeout: 30_000 });
  await noSidewaysScroll(page);
});
