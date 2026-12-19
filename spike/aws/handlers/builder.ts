// Runs `bun build` on arm64 Lambda to see which --aot variants can be built natively on arm64.
import { mkdirSync, statSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
export const handler = async (event: { entry: string; variants: Record<string, string[]> }) => {
  mkdirSync("/tmp/b", { recursive: true });
  writeFileSync("/tmp/b/entry.mts", event.entry); writeFileSync("/tmp/b/handler.ts", (event as any).handler);
  const results: Record<string, unknown> = {};
  for (const [name, args] of Object.entries(event.variants)) {
    const t = Date.now();
    const p = Bun.spawnSync(["/opt/bun", "build", "/tmp/b/entry.mts", "--target=bun", ...args, "--outfile", `/tmp/b/${name}`], { env: { ...process.env, HOME: "/tmp" } });
    const files = readdirSync("/tmp/b").map((f) => [f, statSync(`/tmp/b/${f}`).size]);
    results[name] = { code: p.exitCode, ms: Date.now() - t, out: p.stdout.toString().slice(-400), err: p.stderr.toString().slice(-600), files };
    const put = (event as any).put?.[name];
    if (put && p.exitCode === 0) {
      const r = await fetch(put, { method: "PUT", body: Bun.file(`/tmp/b/${name}`) });
      (results[name] as any).put = r.status;
    }
    if (false && name === "aotnort" && p.exitCode === 0) {
      results.aotnortGz = Buffer.from(Bun.gzipSync(readFileSync(`/tmp/b/${name}`))).toString("base64");
    }
  }
  return results;
};
