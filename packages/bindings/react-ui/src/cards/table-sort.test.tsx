import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TableCardView } from "./Basic.js";

const render = (rows: Record<string, unknown>[], sortDir: "asc" | "desc") =>
  renderToStaticMarkup(
    <TableCardView
      spec={{ kind: "table", columns: [{ key: "n", label: "N" }, { key: "name", label: "Name" }], rows, sortBy: "n", sortDir } as never}
      card={{} as never}
    />,
  );
const order = (html: string) => [...html.matchAll(/<td[^>]*>([^<]*)<\/td><td/g)].map((m) => m[1]);

describe("table card sort", () => {
  const rows = [
    { n: 5, name: "e" },
    { n: "", name: "empty" },
    { n: 0, name: "zero" },
    { n: null, name: "null" },
    { n: 12, name: "twelve" },
    { name: "missing" },
  ];
  it("puts a missing or empty cell last in either direction, not among the zeros", () => {
    const desc = order(render(rows, "desc"));
    expect(desc.slice(0, 3)).toEqual(["12", "5", "0"]);
    expect(desc.slice(3).sort()).toEqual(["", "—", "—"]);
    const asc = order(render(rows, "asc"));
    expect(asc.slice(0, 3)).toEqual(["0", "5", "12"]);
    expect(asc.slice(3).sort()).toEqual(["", "—", "—"]);
  });

  it("does not throw on a cell that is an object or a flag", () => {
    expect(() => render([{ n: { a: 1 } }, { n: true }, { n: [1] }, { n: "x" }], "asc")).not.toThrow();
  });
});
