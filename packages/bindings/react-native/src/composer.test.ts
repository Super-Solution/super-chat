import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ KeyboardAvoidingView: "View", Pressable: "View", Text: "Text", TextInput: "TextInput", View: "View" }));
vi.mock("./theme.js", () => ({ useChatLayout: () => ({}), useChatTheme: () => ({}) }));
const { mentionsIn } = await import("./composer.js");

const items = { "/": [{ id: "weekly-report", label: "Weekly report" }], "@": [{ id: "search", label: "search" }] };

describe("what a draft names", () => {
  it("finds the skills and tools the agent has, and nothing else", () => {
    const draft = "/weekly-report for @search and @nobody, see a/b";
    expect(mentionsIn(draft, items).map((m) => [m.trigger, m.id, draft.slice(m.start, m.end)])).toEqual([
      ["/", "weekly-report", "/weekly-report"],
      ["@", "search", "@search"],
    ]);
    expect(mentionsIn("name@search.com", items)).toEqual([]);
  });
});
