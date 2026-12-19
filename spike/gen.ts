// Generates a compile entry: command/runtime.mts with the dynamic handler import turned into a
// literal-path import(), which the bundler inlines but still evaluates after the awslambda global
// is installed (a hoisted static import would run the handler module first).
// usage: bun spike/gen.ts <handlerFile> <entryOut>
import { resolve } from "node:path";
const [handlerFile, out] = process.argv.slice(2);
const src = await Bun.file(resolve(import.meta.dir, "../command/runtime.mts")).text();
const needle = "const mod = await import(props.modulePath);";
if (!src.includes(needle)) throw new Error("runtime.mts changed, update gen.ts");
await Bun.write(
  out,
  src.replace(needle, `const mod = await import(${JSON.stringify(resolve(handlerFile))});`),
);
