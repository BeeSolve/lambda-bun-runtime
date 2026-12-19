export const handler = async (e: any) => {
  const out: Record<string, string> = {};
  const tries: Record<string, () => unknown> = {
    spawn: () => Bun.spawnSync(["echo", "hi"]).stdout.toString(),
    dynamicBun: () => (Bun as any)[e.api ?? "gzipSync"](new Uint8Array(4)).length,
    zlib: () => require("node:zlib").gzipSync("x").length,
    sqlite: () => new (require("bun:sqlite").Database)(":memory:") && "ok",
    crypto: () => require("node:crypto").createHash("sha1").update("a").digest("hex"),
    s3: () => typeof Bun.S3Client,
    evalFn: () => new Function("return 1")(),
    fetchHttps: () => typeof fetch,
  };
  for (const [k, f] of Object.entries(tries)) { try { out[k] = String(f()); } catch (err: any) { out[k] = `ERR ${err.code ?? ""} ${err.message}`.slice(0, 120); } }
  return out;
};
