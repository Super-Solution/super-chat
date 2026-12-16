// Every manifest in the workspace states the same minimum Node, the root's.
//
// Why 20: the published packages need global `fetch`, `Response`, web streams and `AbortSignal.timeout` (Node 18),
// and the router mints idempotency keys with the global `crypto.randomUUID()`, which Node 18 only has behind a
// flag; the repository's own tooling needs 20 (`@playwright/test` declares `node >= 20`). CI builds on 22 and
// publishes on 24. Newer APIs (`AbortSignal.any`, `Uint8Array.fromBase64`) are feature-detected, not required.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const read = (dir: string) => JSON.parse(readFileSync(join(repoRoot, dir, "package.json"), "utf8")) as { name: string; engines?: { node?: string } };

/** Folders matching a `pnpm-workspace.yaml` glob made of plain names and `*` segments, as this repository's are. */
function expand(glob: string): string[] {
  let dirs = [""];
  for (const seg of glob.split("/")) {
    dirs = dirs.flatMap((d) =>
      seg === "*"
        ? readdirSync(join(repoRoot, d), { withFileTypes: true })
            .filter((e) => e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith("."))
            .map((e) => (d ? `${d}/${e.name}` : e.name))
        : [d ? `${d}/${seg}` : seg],
    );
  }
  return dirs.filter((d) => existsSync(join(repoRoot, d, "package.json")));
}

function manifestDirs(): string[] {
  const yaml = readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const globs = [...yaml.matchAll(/^\s*-\s*["']?([^"'\n]+?)["']?\s*$/gm)].map((m) => m[1]!);
  // The examples are installed on their own, but they are copied as starting points, so they say it too.
  return [...new Set([...globs, "examples/*"].flatMap(expand))];
}

describe("engines", () => {
  const root = read(".");

  it("the root states a minimum Node", () => {
    expect(root.engines?.node).toBe(">=20");
  });

  it("every workspace package states the same one", () => {
    const dirs = manifestDirs();
    expect(dirs).toEqual(expect.arrayContaining(["packages/core", "packages/bindings/react-ui", "backends/typescript/server", "apps/playground", "examples/full-stack"]));
    const off = dirs.map((d) => ({ d, node: read(d).engines?.node })).filter((m) => m.node !== root.engines?.node);
    expect(off).toEqual([]);
  });
});
