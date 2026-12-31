import { describe, expect, it } from "vitest";
import { defineSuperChat } from "./index.js";

/** Just enough of a custom element registry to define the tag without a DOM. */
function fakeRegistry() {
  const tags = new Map<string, CustomElementConstructor>();
  return {
    get: (name: string) => tags.get(name),
    define: (name: string, constructor: CustomElementConstructor) => void tags.set(name, constructor),
  } as unknown as CustomElementRegistry;
}

class FakeElement {
  isConnected = false;
  getAttribute() {
    return null;
  }
  hasAttribute() {
    return false;
  }
}

const define = (registry = fakeRegistry()) => defineSuperChat({ registry, base: FakeElement as unknown as typeof HTMLElement });

describe("defineSuperChat", () => {
  it("returns the registered class when the tag already exists", () => {
    const registry = fakeRegistry();
    expect(define(registry)).toBe(define(registry));
  });

  it("refuses a client that is not an AgentClient, and says how to set one", () => {
    const element = new (define())() as unknown as { client: unknown };
    expect(() => (element.client = "./agent")).toThrow(/set it as a property/i);
  });

  it("forwards newChat() to the client", () => {
    const element = new (define())() as unknown as { client: unknown; newChat(): void };
    let started = 0;
    element.client = { send() {}, newThread: () => void (started += 1) };
    element.newChat();
    expect(started).toBe(1);
  });

  it("says why it cannot run without a DOM", () => {
    expect(() => defineSuperChat()).toThrow(/needs a DOM/);
  });
});
