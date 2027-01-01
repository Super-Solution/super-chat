// Every card the validators accept must render. The specs are generated from each kind's own schema with hostile
// values (wrong types, null, huge numbers, markup, prototype names) and kept when the validator says yes; a throw
// here is a card that would show "couldn't load" to a reader while the model was told it had worked.

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BUILTIN_CARDS } from "@supersolutions/super-harness-core";
import { BUILTIN_RENDERERS } from "./cards/index.js";

let seed = 5;
const r = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const rnd = (n: number) => Math.floor(r() * n);
const pick = <T,>(a: T[]): T => a[rnd(a.length)]!;
const strs = ["", "a", "Revenue", "x".repeat(3000), "<script>alert(1)</script>", '"><img src=x onerror=alert(1)>', "javascript:alert(1)", "data:text/html,<script>1</script>", "https://example.com/a.png", "http://a.b/c?d=<e>", "__proto__", "constructor", "2026-13-45", "2026-03-01", "a\u0000b", "👨‍👩‍👧", "‮RTL", "# H\n\n- a\n- b", "[x](javascript:alert(1))", "1e999", "NaN", "-1", "0", "100%", "$1,234.50"];
function gen(schema: any, depth: number): any {
  if (!schema || typeof schema !== "object") return pick(strs);
  if (r() < 0.04) return pick([null, undefined, 0, -1, 1e308, NaN, true, {}, [], pick(strs)]);
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum)) return pick(schema.enum);
  const alts = schema.anyOf ?? schema.oneOf;
  if (alts) return gen(pick(alts), depth);
  const t = Array.isArray(schema.type) ? pick(schema.type) : schema.type;
  if (t === "object" || schema.properties) {
    const o: any = {};
    for (const [k, v] of Object.entries<any>(schema.properties ?? {})) if ((schema.required ?? []).includes(k) || r() < 0.7) o[k] = gen(v, depth - 1);
    if (r() < 0.05) o[pick(["__proto__", "extra", "constructor"])] = pick(strs);
    return o;
  }
  if (t === "array") { const n = depth <= 0 ? rnd(2) : r() < 0.1 ? rnd(80) : rnd(6); return Array.from({ length: n }, () => gen(schema.items, depth - 1)); }
  if (t === "string") return pick(strs);
  if (t === "number" || t === "integer") return pick([0, 1, -1, 3.14, 42, 1e9, -1e9, 1e308, 0.0000001, 100, 5, 7]);
  if (t === "boolean") return r() < 0.5;
  if (t === "null") return null;
  return pick(strs);
}
it("renders every spec its validator accepts, without scripts or event handlers", () => {
  const stat: Record<string, { valid: number; rendered: number; threw: number }> = {};
  let bad = 0; const classes: Record<string, number> = {};
  for (const def of BUILTIN_CARDS) {
    const R: any = (BUILTIN_RENDERERS as any)[def.kind];
    const s = (stat[def.kind] = { valid: 0, rendered: 0, threw: 0 });
    for (let i = 0; i < 150; i++) {
      const spec = gen(def.schema, 3);
      let ok = false;
      try { ok = def.validate(spec).ok; } catch (e: any) { bad++; console.log("VALIDATE THROW", def.kind, e.message.slice(0, 80), JSON.stringify(spec)?.slice(0, 200)); continue; }
      if (!ok) continue;
      s.valid++;
      for (const placement of ["inline", "panel"] as const) {
        try {
          const html = renderToStaticMarkup(<R spec={spec} card={{ id: "c", spec, createdAt: 0 } as any} placement={placement} partial={i % 5 === 0} />);
          s.rendered++;
          let hit: string | undefined;
          for (const m of html.matchAll(/<([a-zA-Z][^\s>\/]*)([^>]*)>/g)) {
            if (/^(script|iframe|object|embed)$/i.test(m[1]!)) hit = m[0];
            for (const a of (m[2] ?? "").matchAll(/\s([a-zA-Z:-]+)=(?:"([^"]*)"|'([^']*)')/g)) if (/^on/i.test(a[1]!) || (/^(href|xlink:href|action|formaction)$/i.test(a[1]!) && /^\s*(javascript|vbscript|data:text\/html)/i.test(a[2] ?? ""))) hit = m[0];
          }
          if (hit) { bad++; console.log("UNSAFE", def.kind, hit.slice(0, 120), JSON.stringify(spec).slice(0, 150)); }
        } catch (e: any) { s.threw++; bad++; const key = def.kind + "|" + (e.stack || "").split("\n").find((l: string) => l.includes("react-ui/src/cards"))?.trim().replace(/^at /, "").slice(-60) + "|" + e.message.slice(0, 50); classes[key] = (classes[key] ?? 0) + 1; if (false) console.log("RENDER THROW", def.kind, e.message.slice(0, 100), (e.stack || "").split("\n")[1]?.trim(), JSON.stringify(spec)?.slice(0, 220)); }
      }
    }
  }
  expect({ bad, classes }).toEqual({ bad: 0, classes: {} });
  expect(Object.values(stat).every((x) => x.valid > 0)).toBe(true);
});
