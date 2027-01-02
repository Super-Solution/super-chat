// The first `new AgentClient` block of each framework README type-checks as written, under strict.
// A stranger copies it before anything else. Run after the build.
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = join(root, "node_modules/.readme-types");
mkdirSync(dir, { recursive: true });
const files = ["web", "element", "vue", "svelte", "solid"].map((binding) => {
  const readme = readFileSync(join(root, `packages/bindings/${binding}/README.md`), "utf8");
  const block = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.includes("new AgentClient({"));
  if (!block) throw new Error(`${binding}/README.md: no \`new AgentClient\` example found`);
  const file = join(dir, `${binding}.ts`);
  writeFileSync(file, `${block}\nexport {};\n`);
  return file;
});
const program = ts.createProgram(files, {
  strict: true, noEmit: true, skipLibCheck: true, types: [],
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  baseUrl: root,
  paths: {
    "@supersolutions/super-chat-client": ["packages/client/dist/index.d.ts"],
    "@supersolutions/super-harness-core": ["packages/client/node_modules/@supersolutions/super-harness-core/dist/index.d.ts"],
    "@supersolutions/super-chat-web": ["packages/bindings/web/dist/index.d.ts"],
    "@supersolutions/super-chat-element": ["packages/bindings/element/dist/index.d.ts"],
  },
});
const errors = ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.slice(dir.length + 1) ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
rmSync(dir, { recursive: true, force: true });
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`ok: ${files.length} README client examples type-check`);
