// Every kit package a published .d.ts or .js imports must be in that package's dependencies.
// The workspace hoists them, so only a consumer's install (pnpm, Yarn PnP) shows the gap.
// Run after the build: node scripts/check-dist-imports.mjs
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifests = execFileSync("git", ["ls-files", "packages/**/package.json", "backends/**/package.json"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const problems = [];
let files = 0;
for (const path of manifests) {
  const dir = join(root, dirname(path));
  const pkg = JSON.parse(readFileSync(join(root, path), "utf8"));
  const dist = join(dir, "dist");
  if (pkg.private || !existsSync(dist)) continue;
  const declared = new Set([pkg.name, ...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
  for (const file of readdirSync(dist, { recursive: true }).filter((f) => /\.(js|ts)$/.test(f))) {
    files++;
    const text = readFileSync(join(dist, file), "utf8");
    for (const [, name] of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+)["'](@supersolutions\/[^/"']+)/gm)) {
      if (!declared.has(name)) problems.push(`${pkg.name}: dist/${file} imports ${name}; add it to dependencies`);
    }
  }
}
if (!files) problems.push("no built files found: run `pnpm build` first");
if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}
console.log(`ok: ${files} built files import only declared kit packages`);
