// Every name a README, llms.txt or skill imports from one of this repository's
// packages must exist in that package's built types. Run after the build.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const ts = createRequire(join(root, "package.json"))("typescript");
const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const packages = new Map();
for (const file of tracked.filter((f) => /(^|\/)package\.json$/.test(f))) {
  const manifest = JSON.parse(readFileSync(join(root, file), "utf8"));
  if (manifest.name) packages.set(manifest.name, { dir: join(root, dirname(file)), manifest });
}

const typesOf = (entry) =>
  typeof entry === "string" ? entry : entry && (typesOf(entry.types) ?? typesOf(entry.import) ?? typesOf(entry.default) ?? typesOf(entry["react-native"]));

/** The exported names of an import path, or null when it is not ours or has no types to read. */
function exportsOf(specifier) {
  const [scope, name, ...rest] = specifier.split("/");
  const found = packages.get(`${scope}/${name}`);
  if (!found?.manifest.exports) return null;
  const key = rest.length ? `./${rest.join("/")}` : ".";
  const target = typesOf(found.manifest.exports[key]);
  if (!target) return Object.keys(found.manifest.exports).some((k) => k.includes("*")) ? null : new Set();
  let file = join(found.dir, target);
  if (!file.endsWith(".d.ts")) file = file.replace(/\.m?js$/, ".d.ts");
  if (!existsSync(file)) {
    if (/\.(css|json)$/.test(target)) return null;
    throw new Error(`${specifier}: ${file} is missing; build first`);
  }
  const program = ts.createProgram([file], { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true, skipLibCheck: true });
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(program.getSourceFile(file));
  return symbol ? new Set(checker.getExportsOfModule(symbol).map((s) => s.name)) : null;
}

const cache = new Map();
let checked = 0;
const wrong = [];
for (const file of tracked.filter((f) => /(^|\/)(README[^/]*\.md|llms\.txt|SKILL\.md)$/.test(f))) {
  const text = readFileSync(join(root, file), "utf8");
  for (const [, names, specifier] of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'](@supersolutions\/[^"']+)["']/g)) {
    if (!cache.has(specifier)) cache.set(specifier, exportsOf(specifier));
    const exported = cache.get(specifier);
    if (!exported) continue;
    for (const raw of names.split(",")) {
      const name = raw.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0];
      if (!name || name.startsWith("//")) continue;
      checked += 1;
      if (!exported.has(name)) wrong.push(`${file}: ${specifier} does not export ${name}`);
    }
  }
}
if (wrong.length) {
  console.error(wrong.join("\n"));
  process.exit(1);
}
console.log(`ok: ${checked} names imported in the docs exist`);
