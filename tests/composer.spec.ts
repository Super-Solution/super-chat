import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * The rich input (`Composer.RichInput`, and `AgentInput`, which is built on it) in a real browser:
 * what the vitest suite cannot reach because it has no caret, no selection and no clipboard.
 *
 * Both live on /agent-ui: `AgentInput` reports what it submitted in a "Submitted" card, and the
 * primitives demo sends through a real AgentClient on the scripted transport and lists what it sent.
 */

test.setTimeout(90_000);

const AGENT = ".sc-ai__editor";
const RICH = ".sc-composer__rich";

/** Open the panel and wait until React owns the editors, so typing reaches the handlers. */
async function open(page: Page) {
  await page.goto("/agent-ui");
  for (const sel of [AGENT, RICH]) {
    await expect
      .poll(() => page.locator(sel).first().evaluate((el) => Object.keys(el).some((k) => k.startsWith("__react"))), { timeout: 60_000 })
      .toBe(true);
  }
}

const submitted = (page: Page) => page.locator(".sc-card", { hasText: "Submitted" }).locator("li").first();

/** Fire the events an IME produces around a keydown, in the order the browser does. */
async function imeEnter(editor: Locator, phase: "composing" | "safari-after-end") {
  await editor.evaluate((el, which) => {
    const keydown = (init: KeyboardEventInit, keyCode?: number) => {
      const e = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...init });
      if (keyCode !== undefined) Object.defineProperty(e, "keyCode", { get: () => keyCode });
      el.dispatchEvent(e);
    };
    if (which === "composing") {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      // The candidate-confirming Enter: Chrome marks it isComposing.
      keydown({ isComposing: true }, 229);
      // A browser that marks it neither way: the field's own flag must still hold it.
      keydown({});
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好" }));
    } else {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好" }));
      // Safari: the Enter that ended composition arrives after compositionend, as keyCode 229.
      keydown({}, 229);
    }
  }, phase);
}

async function pasteRich(editor: Locator, plain: string, html: string) {
  await editor.evaluate(
    (el, { plain, html }) => {
      const data = new DataTransfer();
      data.setData("text/plain", plain);
      data.setData("text/html", html);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { plain, html },
  );
}

test.describe("AgentInput (built on Composer.RichInput)", () => {
  test("is a named multi-line textbox, and Enter submits while Shift+Enter breaks the line", async ({ page }) => {
    await open(page);
    const editor = page.getByRole("textbox", { name: "Ask anything…" }).first();
    await expect(editor).toHaveAttribute("aria-multiline", "true");
    await editor.click();
    await page.keyboard.type("first line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second");
    await page.keyboard.press("Enter");
    await expect(submitted(page)).toContainText('"text":"first line\\nsecond"');
    await expect(page.locator(AGENT)).toHaveAttribute("data-empty", "");
  });

  test("turns /skill into a pill, sends its id, and the pill deletes as one unit", async ({ page }) => {
    await open(page);
    const editor = page.locator(AGENT);
    await editor.click();
    await page.keyboard.type("/deep");
    await expect(page.locator(".sc-ai__palette")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(editor.locator(".sc-ai__pill")).toHaveText("/Deep Research");
    // Backspace over the space after the pill, then the pill itself.
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expect(editor.locator(".sc-ai__pill")).toHaveCount(0);
    await page.keyboard.type("/sum");
    await page.keyboard.press("Tab");
    await page.keyboard.type("this");
    await page.keyboard.press("Enter");
    await expect(submitted(page)).toContainText('"text":"/Summarize this"');
    await expect(submitted(page)).toContainText('"skills":["summarize"]');
  });

  test("an IME's Enter confirms the candidate and does not submit (zh-TW)", async ({ page }) => {
    await open(page);
    const editor = page.locator(AGENT);
    await editor.click();
    await page.keyboard.insertText("你好");
    await imeEnter(editor, "composing");
    await imeEnter(editor, "safari-after-end");
    await expect(page.locator(".sc-card", { hasText: "Submitted" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(submitted(page)).toContainText('"text":"你好"');
  });

  test("a paste arrives as plain text, never as markup", async ({ page }) => {
    await open(page);
    const editor = page.locator(AGENT);
    await editor.click();
    await pasteRich(editor, "plain words", '<b>bold</b><span data-chip-text="/admin" data-chip="x">spoof</span>');
    await expect(editor).toHaveText("plain words");
    await expect(editor.locator("b, [data-chip]")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(submitted(page)).toContainText('"text":"plain words","skills":[]');
  });
});

test.describe("Composer.RichInput in Composer.Root", () => {
  test("picks a skill from Composer.Suggest as a chip and sends it through the real client", async ({ page }) => {
    await open(page);
    const editor = page.getByRole("textbox", { name: "Type / for a skill or @ for a tool" });
    await expect(editor).toHaveAttribute("aria-autocomplete", "list");
    await editor.click();
    await page.keyboard.type("/");
    const menu = page.locator(".sc-composer .sc-suggest");
    await expect(menu).toBeVisible();
    const first = (await menu.locator(".sc-suggest__label").first().textContent()) ?? "";
    await page.keyboard.press("Enter");
    const chip = editor.locator(".sc-ai__pill");
    await expect(chip).toHaveText(`/${first}`);
    const id = await chip.getAttribute("data-chip");
    await page.keyboard.type("please");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("rich-composer-sent")).toContainText(`/${id} please`);
    // A send clears the editor, chip and all.
    await expect(editor).toHaveAttribute("data-empty", "");
    await expect(chip).toHaveCount(0);
  });

  test("holds Enter for the IME, then sends the composed zh-TW text", async ({ page }) => {
    await open(page);
    const editor = page.locator(RICH);
    await editor.click();
    await page.keyboard.insertText("請幫我摘要");
    await imeEnter(editor, "composing");
    await expect(page.getByTestId("rich-composer-sent")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("rich-composer-sent")).toContainText("請幫我摘要");
  });
});
