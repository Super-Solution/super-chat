import { describe, expect, it } from "vitest";
import { formatDelta, formatValue, STABLE_FORMAT } from "./format.js";

const NOON_UTC = Date.UTC(2026, 7, 3, 12);

describe("formatValue options", () => {
  it("renders a datetime in the requested time zone and names it", () => {
    expect(formatValue(NOON_UTC, "datetime", STABLE_FORMAT)).toMatch(/^8\/3\/2026, 12:00:00\sPM UTC$/);
    expect(formatValue(NOON_UTC, "datetime", { locale: "en-US", timeZone: "Asia/Taipei" })).toMatch(/^8\/3\/2026, 8:00:00\sPM /);
  });

  it("uses the requested locale for numbers", () => {
    expect(formatValue(28000, "currency", STABLE_FORMAT)).toBe("$28,000");
    expect(formatValue(28000, "currency", { locale: "de-DE" })).toBe("$28.000");
    expect(formatValue(1234.5, "number", { locale: "de-DE" })).toBe("1.234,5");
    expect(formatValue(6.4, "percent", { locale: "de-DE" })).toBe("6,4%");
  });

  it("passes the options through a delta", () => {
    expect(formatDelta(-6.4, "percent", { locale: "de-DE" })).toBe("−6,4%");
  });
});

describe("a value that rounds to zero", () => {
  it("never carries a sign", () => {
    expect(formatValue(-0.0000001, "number", STABLE_FORMAT)).toBe("0");
    expect(formatValue(-0.000000001, "currency", STABLE_FORMAT)).toBe("$0.00");
    expect(formatValue(-0.001, "percent", STABLE_FORMAT)).toBe("0%");
    for (const delta of [0.001, -0.001, -0]) expect(formatDelta(delta, "percent", STABLE_FORMAT)).toBe("0%");
    expect(formatDelta(-0.000000001, "currency", STABLE_FORMAT)).toBe("$0.00");
  });

  it("keeps the sign of a small value that does show", () => {
    expect(formatValue(-0.04, "percent", STABLE_FORMAT)).toBe("-0.04%");
    expect(formatDelta(0.04, "percent", STABLE_FORMAT)).toBe("+0.04%");
    expect(formatValue(-0.0001, "currency", STABLE_FORMAT)).toBe("$-0.0001");
  });
});

describe("formatValue on values that are not the kind the format needs", () => {
  it("does not turn an empty string, a flag or a list into a number", () => {
    for (const format of ["number", "currency", "percent", "bytes", "duration"] as const) {
      expect(formatValue("", format, STABLE_FORMAT)).toBe("—");
      expect(formatValue("  ", format, STABLE_FORMAT)).toBe("—");
      expect(formatValue(true, format, STABLE_FORMAT)).toBe("true");
      expect(formatValue([5], format, STABLE_FORMAT)).toBe("[5]");
      expect(formatValue({ a: 1 }, format, STABLE_FORMAT)).toBe('{"a":1}');
    }
    expect(formatValue(["x"], "datetime", STABLE_FORMAT)).toBe('["x"]');
    expect(formatValue(true, "datetime", STABLE_FORMAT)).toBe("true");
  });

  it("still reads a number sent as text", () => {
    expect(formatValue("12.5", "percent", STABLE_FORMAT)).toBe("12.5%");
    expect(formatValue(" 1500 ", "currency", STABLE_FORMAT)).toBe("$1,500");
    expect(formatValue("2048", "bytes", STABLE_FORMAT)).toBe("2.0 KB");
  });
});
